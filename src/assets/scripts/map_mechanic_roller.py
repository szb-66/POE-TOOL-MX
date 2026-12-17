#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""地图内特殊玩法（保险箱、花园根须等）自动洗词条常驻工作进程与运行入口。

支持：
- --mode worker : 常驻 NDJSON 守护进程，预热 RapidOCR 引擎避免冷启动卡顿
- --mode roll   : 单次执行自动洗词循环（--config <json>）
- --mode probe  : 单次识别当前卡片并回显 OCR/稀有度/通货（不点击）
- --offline-image <path> : 离线单图分析与决策输出（用于回归验证与调试）
"""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import math
import os
from pathlib import Path
import queue
import signal
import sys
import threading
import time
from typing import Any

os.environ.setdefault("OC_DISABLE_DOT_ACCESS_WARNING", "1")

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from poe_runtime_common import (  # noqa: E402
    ParentWatchdog,
    capture_region_bgr,
    emit,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    foreground_game_state,
    get_cursor_pos,
    get_win32_api,
    mss_capture_context,
    play_windows_beep,
    set_cursor_pos,
    window_process_name,
    window_title,
)
from map_mechanic_vision import (  # noqa: E402
    analyze_mechanic_frame,
    decide_next_action,
    detect_currency_icons_in_tray,
    detect_watchable_mechanic_cards,
    evaluate_affix_rules,
    fast_screen_has_card_candidate,
    get_ocr_engine,
    load_currency_templates,
    locate_mechanic_cards,
    resolve_rarity_with_currency_evidence,
    warmup_ocr_engine,
)

ensure_utf8_stdio()
enable_per_monitor_dpi_awareness()

_POE2_TITLE_MARKERS = ("path of exile 2", "流放之路2", "流放之路 2", "流放之路：降临", "流放之路:降临")
_POE2_PROCESS_MARKERS = ("pathofexile2", "poe2")

_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
_NORMAL_PRIORITY_CLASS = 0x00000020


def _set_windows_process_priority(priority_class: int) -> bool:
    """在 Windows 下调整当前进程优先级（用于后台预热降权与预热后恢复）。"""
    api = get_win32_api()
    if api is None:
        return False
    try:
        handle = api.kernel32.GetCurrentProcess()
        return bool(api.kernel32.SetPriorityClass(handle, int(priority_class)))
    except Exception:
        return False


def is_poe2_foreground() -> tuple[bool, str]:
    """检测当前前台窗口是否为 PoE2，避免误操作。"""
    api = get_win32_api()
    if api is None:
        return False, ""
    hwnd = api.user32.GetForegroundWindow()
    if not hwnd:
        return False, ""
    title = window_title(hwnd)
    pname = window_process_name(hwnd)
    title_low = title.casefold()
    pname_low = pname.casefold()
    if any(m in title_low for m in _POE2_TITLE_MARKERS) or any(m in pname_low for m in _POE2_PROCESS_MARKERS):
        return True, title or pname
    return False, ""


def compute_safe_park_point(
    card_region: dict[str, int],
    window_bounds: dict[str, int],
) -> tuple[int, int]:
    """计算卡片外的安全鼠标停泊点，预留充足横向裕度以兼容未鉴定窄卡展开变宽并避免 Tooltip 遮挡。"""
    win_l = int(window_bounds["left"])
    win_t = int(window_bounds["top"])
    win_r = int(window_bounds["right"])
    win_b = int(window_bounds["bottom"])
    win_w = max(1, win_r - win_l)
    win_h = max(1, win_b - win_t)

    # card_region 为相对窗口截图的坐标
    card_abs_l = win_l + int(card_region["x"])
    card_abs_t = win_t + int(card_region["y"])
    card_w = int(card_region["width"])
    card_h = int(card_region["height"])

    margin_x = max(120, int(round(card_w * 0.50)), int(round(win_w * 0.09)))
    safe_min_x = win_l + int(round(win_w * 0.06))
    safe_max_x = win_l + int(round(win_w * 0.84))
    safe_min_y = win_t + int(round(win_h * 0.16))
    safe_max_y = win_t + int(round(win_h * 0.72))

    # 优先停在卡片左侧外缘；若左侧贴边则停在右侧外缘；两端均受限时择距卡片中心更远一侧
    left_candidate = card_abs_l - margin_x
    right_candidate = card_abs_l + card_w + margin_x
    if left_candidate >= safe_min_x:
        park_x = left_candidate
    elif right_candidate <= safe_max_x:
        park_x = right_candidate
    else:
        card_center_x = card_abs_l + card_w / 2.0
        park_x = safe_min_x if abs(safe_min_x - card_center_x) >= abs(safe_max_x - card_center_x) else safe_max_x

    park_y = max(safe_min_y, min(safe_max_y, card_abs_t + card_h // 2))
    return int(park_x), int(park_y)


def compute_body_trigger_point(
    obs: dict[str, Any] | None,
    window_bounds: dict[str, int] | None,
) -> tuple[int, int] | None:
    """计算点击触发地图玩法的卡片正文（Body）屏幕物理坐标，精准落在正文区域内避开顶栏与底部通货栏。"""
    if not isinstance(obs, dict) or not window_bounds:
        return None
    try:
        win_l = int(window_bounds["left"])
        win_t = int(window_bounds["top"])
    except (KeyError, TypeError, ValueError):
        return None

    br = obs.get("bodyRegion")
    if isinstance(br, dict):
        try:
            bx = int(br["x"])
            by = int(br["y"])
            bw = int(br["width"])
            bh = int(br["height"])
            if bw > 0 and bh > 0:
                rel_x = bx + bw * 0.5
                margin = min(4.0, bh / 2.0)
                rel_y = max(by + margin, min(by + bh - margin, by + bh * 0.45))
                return int(round(win_l + rel_x)), int(round(win_t + rel_y))
        except (KeyError, TypeError, ValueError):
            pass

    cr = obs.get("cardRegion")
    if isinstance(cr, dict):
        try:
            cx = int(cr["x"])
            cy = int(cr["y"])
            cw = int(cr["width"])
            ch = int(cr["height"])
            if cw > 0 and ch > 0:
                rel_x = cx + cw * 0.5
                rel_y = cy + ch * 0.58
                return int(round(win_l + rel_x)), int(round(win_t + rel_y))
        except (KeyError, TypeError, ValueError):
            pass
    return None


def _append_auto_trigger_note(reason: str) -> str:
    base = str(reason or "已洗出目标词条").rstrip()
    for suffix in ("并停止", "后停止"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    return f"{base}，并已自动点击开启"


def _is_cursor_near_card_or_tray(
    cursor: tuple[int, int] | None,
    card_region: dict[str, int] | None,
    window_bounds: dict[str, int],
) -> bool:
    """判断鼠标当前是否位于卡片正文或下方通货托盘附近（可能带来指针/悬停亮框/Tooltip 遮挡）。"""
    if cursor is None or not card_region:
        return False
    win_l = int(window_bounds["left"])
    win_t = int(window_bounds["top"])
    win_h = max(1, int(window_bounds["bottom"]) - win_t)
    cx, cy = int(cursor[0]), int(cursor[1])
    pad_x = max(72, int(round(int(card_region["width"]) * 0.25)))
    pad_top = max(48, int(round(win_h * 0.045)))
    pad_bottom = max(110, int(round(win_h * 0.12)))
    left = win_l + int(card_region["x"]) - pad_x
    right = win_l + int(card_region["x"]) + int(card_region["width"]) + pad_x
    top = win_t + int(card_region["y"]) - pad_top
    bottom = win_t + int(card_region["y"]) + int(card_region["height"]) + pad_bottom
    return left <= cx <= right and top <= cy <= bottom


def _send_left_click(hold_seconds: float, release_settle_seconds: float) -> bool:
    api = get_win32_api()
    if api is None:
        return False
    api.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    time.sleep(max(0.008, hold_seconds))
    api.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    time.sleep(max(0.008, release_settle_seconds))
    return True


def _observation_signature(
    obs: dict[str, Any],
    image_bgr: np.ndarray | None = None,
    *,
    roi_offset: tuple[int, int] = (0, 0),
) -> str:
    """生成用于检测“点击后画面/词条是否无变化”的稳定指纹。"""
    payload = {
        "rarity": obs.get("rarity"),
        "unidentified": bool(obs.get("unidentified")),
        "corrupted": bool(obs.get("corrupted")),
        "title": obs.get("titleLines") or [],
        "affixes": obs.get("affixLines") or [],
        "status": obs.get("statusLines") or [],
        "currencies": obs.get("currencyKeys") or [],
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]
    if image_bgr is not None and obs.get("bodyRegion"):
        br = obs["bodyRegion"]
        ox, oy = int(roi_offset[0]), int(roi_offset[1])
        lx = max(0, int(br["x"]) - ox)
        ly = max(0, int(br["y"]) - oy)
        patch = image_bgr[ly : ly + int(br["height"]), lx : lx + int(br["width"])]
        if patch.size > 0:
            thumb = cv2.resize(cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY), (24, 12), interpolation=cv2.INTER_AREA)
            mean_v = float(thumb.mean())
            bits = "".join("1" if float(v) >= mean_v else "0" for v in thumb.flatten())
            return f"{digest}:{bits[:48]}"
    return digest


def _compute_body_repaint_thumb(patch_bgr: np.ndarray) -> np.ndarray | None:
    """提取卡片正文文字前景特征图（32×16），屏蔽暗背景粒子浮动与路过绿血条干扰。"""
    if patch_bgr is None or patch_bgr.size == 0 or patch_bgr.ndim != 3:
        return None
    g = patch_bgr[:, :, 1].astype(np.int16)
    r = patch_bgr[:, :, 2].astype(np.int16)
    gray = cv2.cvtColor(patch_bgr, cv2.COLOR_BGR2GRAY)
    green_bar = (g >= 85) & ((g - r) >= 18)
    fg = np.where((gray >= 52) & (~green_bar), gray, 0).astype(np.uint8)
    return cv2.resize(fg, (32, 16), interpolation=cv2.INTER_AREA).astype(np.float32)


def _compute_tracking_roi(
    card_region: dict[str, int] | None,
    win_w: int,
    win_h: int,
) -> tuple[int, int, int, int] | None:
    """基于上一帧卡片位置计算局部追踪 ROI，兼顾未鉴定展开变宽、词条增减伸缩与下方通货栏。"""
    if not card_region or win_w <= 0 or win_h <= 0:
        return None
    card_x = int(card_region.get("x", 0))
    card_y = int(card_region.get("y", 0))
    card_w = max(1, int(card_region.get("width", 0)))
    card_h = max(1, int(card_region.get("height", 0)))

    pad_x = max(160, int(card_w * 0.55), int(win_w * 0.08))
    pad_top = max(210, int(win_h * 0.22))
    pad_bottom = max(210, int(win_h * 0.19))

    rx1 = (max(0, card_x - pad_x) // 4) * 4
    ry1 = (max(0, card_y - pad_top) // 4) * 4
    rx2 = min(win_w, ((card_x + card_w + pad_x + 3) // 4) * 4)
    ry2 = min(win_h, ((card_y + card_h + pad_bottom + 3) // 4) * 4)
    rw = rx2 - rx1
    rh = ry2 - ry1
    if rw < 120 or rh < 120:
        return None
    if rw * rh >= int(win_w * win_h * 0.80):
        return None
    return rx1, ry1, rw, rh


def _extract_locked_icon_size(obs: dict[str, Any]) -> int | None:
    """从高置信度通货检出结果中提取同分辨率下的稳定图标尺寸。"""
    sizes = []
    for item in obs.get("currencies") or []:
        if float(item.get("confidence") or 0.0) < 0.88:
            continue
        sz = item.get("iconSize") or (item.get("region") or {}).get("height")
        if sz and int(sz) >= 16:
            sizes.append(int(sz))
    if not sizes:
        return None
    return int(round(float(np.median(sizes))))


def _compute_currency_bottom_screen_y(
    obs: dict[str, Any] | None,
    window_bounds: dict[str, int] | None,
) -> int | None:
    if not isinstance(obs, dict) or not window_bounds:
        return None
    try:
        win_t = int(window_bounds["top"])
    except (KeyError, TypeError, ValueError):
        return None
    bottoms: list[int] = []
    for item in obs.get("currencies") or []:
        reg = item.get("region")
        if isinstance(reg, dict):
            try:
                rh = int(reg["height"])
                if rh > 0:
                    bottoms.append(win_t + int(reg["y"]) + rh)
            except (KeyError, TypeError, ValueError):
                pass
    if bottoms:
        return max(bottoms)
    tray = obs.get("trayRegion")
    if isinstance(tray, dict):
        try:
            th = int(tray["height"])
            if th > 0:
                return win_t + int(tray["y"]) + th
        except (KeyError, TypeError, ValueError):
            pass
    cr = obs.get("cardRegion")
    if isinstance(cr, dict):
        try:
            return win_t + int(cr["y"]) + int(cr["height"])
        except (KeyError, TypeError, ValueError):
            pass
    return None


def _parse_explicit_anchor(raw: Any) -> tuple[float, float] | None:
    if isinstance(raw, dict):
        try:
            x = float(raw["x"])
            y = float(raw["y"])
            if math.isfinite(x) and math.isfinite(y):
                return (x, y)
        except (KeyError, TypeError, ValueError):
            return None
    if isinstance(raw, (list, tuple)) and len(raw) == 2:
        try:
            x = float(raw[0])
            y = float(raw[1])
            if math.isfinite(x) and math.isfinite(y):
                return (x, y)
        except (TypeError, ValueError):
            return None
    return None


def _to_screen_rect(region: dict[str, Any] | None, window_bounds: dict[str, int] | None) -> dict[str, int] | None:
    if not region or not window_bounds:
        return None
    try:
        rw = int(region["width"])
        rh = int(region["height"])
        if rw <= 0 or rh <= 0:
            return None
        return {
            "left": int(window_bounds["left"]) + int(region["x"]),
            "top": int(window_bounds["top"]) + int(region["y"]),
            "width": rw,
            "height": rh,
        }
    except (KeyError, TypeError, ValueError):
        return None


def _screen_rect_to_window_card_region(
    region: dict[str, Any] | None,
    window_bounds: dict[str, int] | None,
) -> dict[str, int] | None:
    """将屏幕物理坐标卡片框（{left, top, width, height}）转换为窗口内相对卡片框（{x, y, width, height}）。"""
    if not isinstance(region, dict) or not window_bounds:
        return None
    try:
        win_l = int(window_bounds["left"])
        win_t = int(window_bounds["top"])
        win_w = max(1, int(window_bounds["right"]) - win_l)
        win_h = max(1, int(window_bounds["bottom"]) - win_t)
        rw = int(round(float(region["width"])))
        rh = int(round(float(region["height"])))
        if rw <= 0 or rh <= 0:
            return None
        if "left" in region and "top" in region:
            rx = int(round(float(region["left"]))) - win_l
            ry = int(round(float(region["top"]))) - win_t
        elif "x" in region and "y" in region:
            rx = int(round(float(region["x"])))
            ry = int(round(float(region["y"])))
        else:
            return None
    except (KeyError, TypeError, ValueError):
        return None

    x1 = max(0, min(win_w - 1, rx))
    y1 = max(0, min(win_h - 1, ry))
    x2 = max(x1 + 1, min(win_w, rx + rw))
    y2 = max(y1 + 1, min(win_h, ry + rh))
    cw = x2 - x1
    ch = y2 - y1
    if cw < 24 or ch < 16:
        return None
    return {"x": x1, "y": y1, "width": cw, "height": ch}


def _to_screen_regions(
    matched_regions: list[dict[str, Any]] | None,
    window_bounds: dict[str, int] | None,
) -> list[dict[str, Any]]:
    if not matched_regions or not window_bounds:
        return []
    win_l = int(window_bounds["left"])
    win_t = int(window_bounds["top"])
    out: list[dict[str, Any]] = []
    for item in matched_regions:
        try:
            rw = int(item["width"])
            rh = int(item["height"])
            if rw <= 0 or rh <= 0:
                continue
            out.append(
                {
                    "left": win_l + int(item["x"]),
                    "top": win_t + int(item["y"]),
                    "width": rw,
                    "height": rh,
                    "text": str(item.get("text") or ""),
                    "keyword": str(item.get("keyword") or ""),
                }
            )
        except (KeyError, TypeError, ValueError):
            continue
    return out


class MechanicOcrError(RuntimeError):
    """OCR 引擎初始化或卡片文字识别阶段抛出的异常。"""


def _call_analyze_frame(
    frame: np.ndarray,
    *,
    anchor: tuple[float, float] | None = None,
    engine: Any = None,
    include_title_ocr: bool = True,
    fast_skip_body_ocr: bool = False,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    hint_icon_size: int | None = None,
) -> dict[str, Any]:
    """兼容真实分析函数与测试注入的简版 mock_analyze(frame, anchor=..., engine=...)。"""
    try:
        return analyze_mechanic_frame(
            frame,
            anchor=anchor,
            engine=engine,
            include_title_ocr=include_title_ocr,
            fast_skip_body_ocr=fast_skip_body_ocr,
            roi_offset=roi_offset,
            full_frame_size=full_frame_size,
            hint_icon_size=hint_icon_size,
        )
    except TypeError:
        try:
            return analyze_mechanic_frame(frame, anchor=anchor, engine=engine)
        except Exception as error:
            raise MechanicOcrError(f"文字识别失败：{error}") from error
    except Exception as error:
        raise MechanicOcrError(f"文字识别失败：{error}") from error


def _compact_decision_for_event(decision: dict[str, Any]) -> dict[str, Any]:
    evaluation = decision.get("evaluation") or {}
    return {
        "action": decision.get("action"),
        "stop": bool(decision.get("stop")),
        "stopCode": decision.get("stopCode") or "",
        "missingCurrency": decision.get("missingCurrency") or "",
        "postMatchAction": bool(decision.get("postMatchAction")),
        "stopAfterClick": bool(decision.get("stopAfterClick")),
        "autoTriggerOnMatch": bool(decision.get("autoTriggerOnMatch")),
        "autoTriggerBody": bool(decision.get("autoTriggerBody")),
        "currency": decision.get("currency") or "",
        "currencyName": decision.get("currencyName") or "",
        "reason": decision.get("reason") or "",
        "matchedGroupId": decision.get("matchedGroupId") or evaluation.get("matchedGroupId") or "",
        "matchedGroupName": decision.get("matchedGroupName") or evaluation.get("matchedGroupName") or "",
        "matchedTargets": decision.get("matchedTargets") or evaluation.get("matchedTargets") or [],
        "matchedGroups": decision.get("matchedGroups") or evaluation.get("matchedGroups") or [],
        "matchedRegions": decision.get("matchedRegions") or evaluation.get("matchedRegions") or [],
        "matchedBlacklist": decision.get("matchedBlacklist") or evaluation.get("matchedBlacklist") or [],
    }


def _compact_observation_for_event(obs: dict[str, Any]) -> dict[str, Any]:
    if not obs.get("found"):
        return {"found": False, "metrics": obs.get("metrics") or {}}
    return {
        "found": True,
        "rarity": obs.get("rarity"),
        "unidentified": bool(obs.get("unidentified")),
        "corrupted": bool(obs.get("corrupted")),
        "detectedLanguage": obs.get("detectedLanguage") or "unknown",
        "titleLines": obs.get("titleLines") or [],
        "guardLines": obs.get("guardLines") or [],
        "statusLines": obs.get("statusLines") or [],
        "affixLines": obs.get("affixLines") or [],
        "currencies": [
            {
                "key": item["key"],
                "name": item["name"],
                "confidence": item["confidence"],
                "center": item["center"],
            }
            for item in (obs.get("currencies") or [])
        ],
        "cardRegion": obs.get("cardRegion"),
        "bodyRegion": obs.get("bodyRegion"),
        "metrics": obs.get("metrics") or {},
    }


class MapMechanicRollerSession:
    """单次自动洗词或单次识别会话，具备完整安全守卫（前台/PoE2/鼠标移动/次数上限/无变化兜底）。"""

    def __init__(
        self,
        config: dict[str, Any],
        *,
        stop_event: threading.Event,
        engine: Any = None,
        emit_fn=emit,
        foreground_reader=foreground_game_state,
        poe2_checker=is_poe2_foreground,
        cursor_getter=get_cursor_pos,
        cursor_setter=set_cursor_pos,
        click_sender=_send_left_click,
        frame_capturer=capture_region_bgr,
    ):
        self.config = config or {}
        self.stop_event = stop_event
        self.engine = engine
        self.emit = emit_fn
        self.foreground_reader = foreground_reader
        self.poe2_checker = poe2_checker
        self.cursor_getter = cursor_getter
        self.cursor_setter = cursor_setter
        self.click_sender = click_sender
        self.frame_capturer = frame_capturer

        preset = self.config.get("preset") or {}
        self.preset = preset
        self.max_operations = max(1, min(5000, int(self.config.get("maxOperations", 100) or 100)))
        self.stop_on_mouse_move = bool(self.config.get("stopOnMouseMove", True))
        self.mouse_move_threshold_px = max(12.0, float(self.config.get("mouseMoveThresholdPx", 28) or 28))
        self.after_click_delay_ms = max(80, min(1500, int(self.config.get("afterClickDelayMs", 190) or 190)))
        self.max_not_found_rounds = max(1, min(10, int(self.config.get("maxNotFoundRounds", 3) or 3)))
        self.max_missing_currency_rounds = max(1, min(10, int(self.config.get("maxMissingCurrencyRounds", 3) or 3)))
        default_missing_retry_ms = max(180, min(240, self.after_click_delay_ms))
        raw_retry_ms = self.config.get("missingCurrencyRetryDelayMs")
        self.missing_currency_retry_delay_ms = (
            max(10, min(1000, int(raw_retry_ms)))
            if raw_retry_ms is not None
            else default_missing_retry_ms
        )
        self.max_stagnant_rounds = max(2, min(10, int(self.config.get("maxStagnantRounds", 4) or 4)))
        self.play_sound = bool(self.config.get("playSoundOnStop", True))

        self.operation_delay_sec = max(0.015, float(self.config.get("operation_delay_ms", 40) or 40) / 1000.0)
        fixed = self.config.get("fixed_timing") or {}
        self.button_hold_sec = max(0.01, float(fixed.get("button_hold_ms", 15) or 15) / 1000.0)
        self.release_settle_sec = max(0.01, float(fixed.get("release_settle_ms", 12) or 12) / 1000.0)

        self.expected_cursor: tuple[int, int] | None = None
        self.explicit_anchor = _parse_explicit_anchor(self.config.get("anchor"))
        self.trigger_source = str(self.config.get("triggerSource") or "").strip().lower()
        self.initial_card_region = self.config.get("cardRegion") if isinstance(self.config.get("cardRegion"), dict) else None
        self._mouse_stop_grace_until: float = 0.0
        self.operations = 0

    def _move_cursor_programmatically(self, x: int, y: int) -> bool:
        """程序主动移动鼠标，并同步刷新预期基准坐标，避免触发用户手动移鼠误停。"""
        tx, ty = int(x), int(y)
        ok = bool(self.cursor_setter(tx, ty))
        actual = self.cursor_getter()
        self._mouse_stop_grace_until = 0.0
        self.expected_cursor = actual if actual is not None else (tx, ty)
        return ok

    def _user_moved_mouse(self) -> bool:
        if not self.stop_on_mouse_move:
            return False
        if self._mouse_stop_grace_until > 0.0:
            if time.monotonic() < self._mouse_stop_grace_until:
                return False
            self._mouse_stop_grace_until = 0.0
            self.expected_cursor = self.cursor_getter()
            return False
        if self.expected_cursor is None:
            return False
        actual = self.cursor_getter()
        if actual is None:
            return False
        dist = math.hypot(actual[0] - self.expected_cursor[0], actual[1] - self.expected_cursor[1])
        return dist > self.mouse_move_threshold_px

    def _check_environment(self) -> tuple[bool, dict[str, Any] | None, str | None, str | None]:
        poe2, poe2_title = self.poe2_checker()
        if poe2:
            return False, None, "poe2_blocked", f"检测到 PoE2 窗口（{poe2_title}），玩法洗词仅支持 PoE1，已安全停止"
        matched, _title, _reason, _pname, bounds = self.foreground_reader()
        if not matched or not bounds:
            return False, None, "focus_lost", "流放之路1游戏窗口未处于前台，已自动停止"
        return True, bounds, None, None

    def _interruptible_sleep(self, duration_sec: float) -> tuple[bool, str | None, str | None]:
        deadline = time.monotonic() + max(0.0, duration_sec)
        while time.monotonic() < deadline:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            ok, _bounds, code, msg = self._check_environment()
            if not ok:
                return False, code, msg
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.025, remaining))
        return True, None, None

    def _capture_window_frame(self, bounds: dict[str, int], grabber=None) -> np.ndarray:
        rect = {
            "left": int(bounds["left"]),
            "top": int(bounds["top"]),
            "width": max(1, int(bounds["right"]) - int(bounds["left"])),
            "height": max(1, int(bounds["bottom"]) - int(bounds["top"])),
        }
        return self.frame_capturer(rect, grabber=grabber)

    def _capture_tracked_or_full(
        self,
        bounds: dict[str, int],
        tracked_card_region: dict[str, int] | None,
        grabber=None,
    ) -> tuple[np.ndarray, tuple[int, int], tuple[int, int] | None, bool]:
        win_l = int(bounds["left"])
        win_t = int(bounds["top"])
        win_w = max(1, int(bounds["right"]) - win_l)
        win_h = max(1, int(bounds["bottom"]) - win_t)
        roi = _compute_tracking_roi(tracked_card_region, win_w, win_h)
        if roi is not None:
            ox, oy, rw, rh = roi
            rect = {"left": win_l + ox, "top": win_t + oy, "width": rw, "height": rh}
            frame = self.frame_capturer(rect, grabber=grabber)
            # 兼容返回固定全屏尺寸图像的测试替身：仅当实际返回尺寸与请求 ROI 匹配时启用偏移换算
            if frame is not None and frame.shape[0] == rh and frame.shape[1] == rw:
                return frame, (ox, oy), (win_w, win_h), True
            return frame, (0, 0), None, False
        frame = self._capture_window_frame(bounds, grabber=grabber)
        return frame, (0, 0), None, False

    def _analyze_via_prefilter_rois(
        self,
        full_frame: np.ndarray,
        *,
        anchor: tuple[float, float] | None,
        engine: Any,
        include_title_ocr: bool,
        fast_skip_body_ocr: bool,
        hint_icon_size: int | None,
    ) -> tuple[dict[str, Any] | None, np.ndarray | None, tuple[int, int], tuple[int, int] | None]:
        """全窗口直检未命中时，复用 Watcher 同款 540p 预筛候选 ROI 逐一局部定位（消除 Watcher 与洗词启动差异）。"""
        if full_frame is None or full_frame.size == 0:
            return None, None, (0, 0), None
        fh, fw = full_frame.shape[:2]
        if fh < 120 or fw < 160:
            return None, None, (0, 0), None
        try:
            has_cand, cand_rois = fast_screen_has_card_candidate(full_frame, full_frame_size=(fw, fh))
        except Exception:
            return None, None, (0, 0), None
        if not has_cand or not cand_rois:
            return None, None, (0, 0), None

        if anchor is not None:
            ax, ay = float(anchor[0]), float(anchor[1])
            def _roi_anchor_dist(roi: tuple[int, int, int, int]) -> float:
                rx1, ry1, rx2, ry2 = roi
                dx = max(0.0, rx1 - ax, ax - rx2)
                dy = max(0.0, ry1 - ay, ay - ry2)
                return math.hypot(dx, dy)
            ordered_rois = sorted(cand_rois, key=_roi_anchor_dist)
        else:
            ordered_rois = list(cand_rois)

        for rx1, ry1, rx2, ry2 in ordered_rois:
            sub = full_frame[ry1:ry2, rx1:rx2]
            if sub.size == 0:
                continue
            cand_obs = _call_analyze_frame(
                sub,
                anchor=anchor,
                engine=engine,
                include_title_ocr=include_title_ocr,
                fast_skip_body_ocr=fast_skip_body_ocr,
                roi_offset=(rx1, ry1),
                full_frame_size=(fw, fh),
                hint_icon_size=hint_icon_size,
            )
            if cand_obs.get("found"):
                return cand_obs, sub, (rx1, ry1), (fw, fh)
        return None, None, (0, 0), None

    def _extract_repaint_probe(
        self,
        frame: np.ndarray,
        obs: dict[str, Any],
        bounds: dict[str, int],
        roi_offset: tuple[int, int],
    ) -> tuple[np.ndarray | None, dict[str, int] | None]:
        """仅提取卡片纯黑正文盒内缩区的文字前景特征（严禁包含下方通货托盘与外部动态地面）。"""
        br = obs.get("bodyRegion")
        if not br or frame is None or frame.size == 0:
            return None, None
        bw = int(br.get("width", 0))
        bh = int(br.get("height", 0))
        if bw < 16 or bh < 12:
            return None, None
        inset_x = min(max(6, int(round(bw * 0.06))), max(0, (bw - 16) // 2))
        inset_y = min(max(3, int(round(bh * 0.05))), max(0, (bh - 12) // 2))
        x1 = int(br["x"]) + inset_x
        y1 = int(br["y"]) + inset_y
        x2 = int(br["x"]) + bw - inset_x
        y2 = int(br["y"]) + bh - inset_y
        ox, oy = int(roi_offset[0]), int(roi_offset[1])
        fh, fw = frame.shape[:2]
        lx1 = max(0, x1 - ox)
        ly1 = max(0, y1 - oy)
        lx2 = min(fw, x2 - ox)
        ly2 = min(fh, y2 - oy)
        if lx2 - lx1 < 16 or ly2 - ly1 < 12:
            return None, None
        patch = frame[ly1:ly2, lx1:lx2]
        thumb = _compute_body_repaint_thumb(patch)
        if thumb is None:
            return None, None
        screen_rect = {
            "left": int(bounds["left"]) + ox + lx1,
            "top": int(bounds["top"]) + oy + ly1,
            "width": lx2 - lx1,
            "height": ly2 - ly1,
        }
        return thumb, screen_rect

    def _wait_after_click(
        self,
        *,
        wait_ms: int,
        clicked_currency: str,
        before_thumb: np.ndarray | None,
        repaint_rect: dict[str, int] | None,
        grabber=None,
    ) -> tuple[bool, str | None, str | None]:
        """点击通货后仅盯正文文字前景自适应等待重绘，兼顾国服极速响应与国际服 RTT 顺延防空跑。"""
        max_sec = max(0.05, wait_ms / 1000.0)
        if (
            before_thumb is None
            or repaint_rect is None
            or "_interruptible_sleep" in self.__dict__
        ):
            return self._interruptible_sleep(max_sec)

        start_t = time.monotonic()
        base_deadline = start_t + max_sec
        ext_max_sec = min(0.320, (wait_ms + 90) / 1000.0) if wait_ms >= 150 else max_sec
        deadline = base_deadline
        min_wait_ms = 85 if clicked_currency == "wisdom" else 45
        base_sec = min(max_sec, min_wait_ms / 1000.0)
        slept_ok, s_code, s_msg = self._interruptible_sleep(base_sec)
        if not slept_ok:
            return False, s_code, s_msg

        got_valid_probe = False
        extended = False
        while True:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            ok, _bounds, code, msg = self._check_environment()
            if not ok:
                return False, code, msg

            probe_patch = self.frame_capturer(repaint_rect, grabber=grabber)
            if (
                probe_patch is not None
                and probe_patch.size > 0
                and probe_patch.shape[0] == repaint_rect["height"]
                and probe_patch.shape[1] == repaint_rect["width"]
            ):
                got_valid_probe = True
                cur_thumb = _compute_body_repaint_thumb(probe_patch)
                if cur_thumb is not None:
                    mean_diff = float(np.mean(np.abs(cur_thumb - before_thumb)))
                    if mean_diff >= 2.5:
                        return self._interruptible_sleep(0.012)

            now = time.monotonic()
            if now >= deadline:
                if not extended and got_valid_probe and ext_max_sec > max_sec:
                    extended = True
                    deadline = start_t + ext_max_sec
                else:
                    break
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.013, remaining))
        return True, None, None

    def _rescan_tray_full_scale(
        self,
        frame: np.ndarray,
        obs: dict[str, Any],
        *,
        roi_offset: tuple[int, int],
        full_h: int,
    ) -> dict[str, Any] | None:
        """窄尺度匹配疑似缺失通货时，在当前帧托盘区域补做一次全尺度扫描确认，杜绝误报缺通货。"""
        tray = obs.get("trayRegion")
        if not tray or frame is None or frame.size == 0:
            return None
        ox, oy = int(roi_offset[0]), int(roi_offset[1])
        lx = max(0, int(tray["x"]) - ox)
        ly = max(0, int(tray["y"]) - oy)
        tray_bgr = frame[ly : ly + int(tray["height"]), lx : lx + int(tray["width"])]
        if tray_bgr.size == 0:
            return None
        raw_icons = detect_currency_icons_in_tray(tray_bgr, frame_height=full_h, hint_icon_size=None)
        icons: list[dict[str, Any]] = []
        for item in raw_icons:
            ir = item["region"]
            abs_x = int(tray["x"]) + ir["x"]
            abs_y = int(tray["y"]) + ir["y"]
            icons.append(
                {
                    **item,
                    "region": {"x": abs_x, "y": abs_y, "width": ir["width"], "height": ir["height"]},
                    "center": {"x": int(round(abs_x + ir["width"] / 2.0)), "y": int(round(abs_y + ir["height"] / 2.0))},
                }
            )
        icon_keys = {item["key"] for item in icons}
        updated_rarity = resolve_rarity_with_currency_evidence(
            str(obs.get("rarity") or "normal"),
            obs.get("rarityScores"),
            icon_keys,
            unidentified=bool(obs.get("unidentified")),
            corrupted=bool(obs.get("corrupted")),
        )
        return {
            **obs,
            "rarity": updated_rarity,
            "currencies": icons,
            "currencyKeys": [item["key"] for item in icons],
        }

    def _execute_auto_trigger_body(
        self,
        obs: dict[str, Any] | None,
        window_bounds: dict[str, int] | None,
    ) -> tuple[bool, dict[str, int] | None, str | None, str | None]:
        """在完整安全守卫下左键点击卡片 Body 区域触发玩法，点击后保留光标在正文位置不回移停泊点。"""
        point = compute_body_trigger_point(obs, window_bounds)
        if point is None:
            return False, None, "no_region", "未定位到卡片正文，未自动开启"
        if self.stop_event.is_set():
            return False, None, "user_stopped", "已手动停止"
        if self._user_moved_mouse():
            return False, None, "mouse_moved", "检测到手动移动鼠标，已自动停止"
        ok, _live_bounds, code, msg = self._check_environment()
        if not ok:
            return False, None, code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"

        trigger_abs_x, trigger_abs_y = point
        self._move_cursor_programmatically(trigger_abs_x, trigger_abs_y)
        time.sleep(self.operation_delay_sec)
        if self.stop_event.is_set():
            return False, None, "user_stopped", "已手动停止"
        if self._user_moved_mouse():
            return False, None, "mouse_moved", "检测到手动移动鼠标，已自动停止"
        ok, _live_bounds, code, msg = self._check_environment()
        if not ok:
            return False, None, code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"

        self.click_sender(self.button_hold_sec, self.release_settle_sec)
        point_dict = {"x": trigger_abs_x, "y": trigger_abs_y}
        self.emit("triggered", point=point_dict, operations=self.operations)
        return True, point_dict, None, None

    def _refresh_post_match_state(
        self,
        *,
        tracked_card_region: dict[str, int] | None,
        anchor: tuple[float, float] | None,
        engine: Any,
        grabber=None,
        retry_on_not_found: bool = False,
    ) -> dict[str, Any]:
        """达标收尾通货（富豪/瓦尔）点击完成后，等待画面刷新并重定位卡片与最终命中词缀评估。"""
        attempts = 2 if retry_on_not_found else 1
        last_bounds: dict[str, int] | None = None
        for attempt in range(attempts):
            slept_ok, s_code, s_msg = self._interruptible_sleep(self.after_click_delay_ms / 1000.0)
            if not slept_ok:
                return {
                    "interrupted": True,
                    "stopCode": s_code or "user_stopped",
                    "stopReason": s_msg or "已停止",
                    "found": False,
                    "satisfied": False,
                    "regions": [],
                    "cardScreen": None,
                    "bounds": last_bounds,
                    "rawObs": None,
                    "compactObs": None,
                }
            ok, post_bounds, code, msg = self._check_environment()
            if not ok or not post_bounds:
                return {
                    "interrupted": True,
                    "stopCode": code or "focus_lost",
                    "stopReason": msg or "游戏窗口失去焦点，已自动停止",
                    "found": False,
                    "satisfied": False,
                    "regions": [],
                    "cardScreen": None,
                    "bounds": last_bounds,
                    "rawObs": None,
                    "compactObs": None,
                }
            last_bounds = dict(post_bounds)
            use_roi_region = tracked_card_region if attempt == 0 else None
            post_frame, post_offset, post_full_size, used_roi = self._capture_tracked_or_full(
                post_bounds, use_roi_region, grabber=grabber
            )
            post_obs = _call_analyze_frame(
                post_frame,
                anchor=anchor if attempt == 0 else None,
                engine=engine,
                include_title_ocr=False,
                fast_skip_body_ocr=False,
                roi_offset=post_offset,
                full_frame_size=post_full_size,
                hint_icon_size=None,
            )
            if not post_obs.get("found") and used_roi:
                post_frame = self._capture_window_frame(post_bounds, grabber=grabber)
                post_obs = _call_analyze_frame(
                    post_frame,
                    anchor=anchor,
                    engine=engine,
                    include_title_ocr=False,
                    fast_skip_body_ocr=False,
                    roi_offset=(0, 0),
                    full_frame_size=None,
                    hint_icon_size=None,
                )
            if post_obs.get("found"):
                compact_obs = _compact_observation_for_event(post_obs)
                final_eval = evaluate_affix_rules(
                    list(post_obs.get("affixLines") or []),
                    self.preset,
                    rarity=str(post_obs.get("rarity") or "rare"),
                    unidentified=bool(post_obs.get("unidentified")),
                    affix_line_items=post_obs.get("affixLineItems"),
                )
                card_screen = _to_screen_rect(post_obs.get("cardRegion"), post_bounds)
                satisfied = bool(final_eval.get("satisfied"))
                # 瓦尔腐化改变了卡片导致不再匹配原规则时不画错位框，仅保留顶部完成横幅
                regions = (
                    _to_screen_regions(final_eval.get("matchedRegions") or [], post_bounds)
                    if satisfied
                    else []
                )
                return {
                    "interrupted": False,
                    "stopCode": None,
                    "stopReason": None,
                    "found": True,
                    "satisfied": satisfied,
                    "regions": regions,
                    "cardScreen": card_screen,
                    "bounds": dict(post_bounds),
                    "rawObs": post_obs,
                    "compactObs": compact_obs,
                }
        return {
            "interrupted": False,
            "stopCode": None,
            "stopReason": None,
            "found": False,
            "satisfied": False,
            "regions": [],
            "cardScreen": None,
            "bounds": last_bounds,
            "rawObs": None,
            "compactObs": None,
        }

    def _refresh_post_match_highlights(
        self,
        *,
        tracked_card_region: dict[str, int] | None,
        anchor: tuple[float, float] | None,
        engine: Any,
        grabber=None,
    ) -> tuple[list[dict[str, Any]], dict[str, int] | None, dict[str, int] | None, dict[str, Any] | None]:
        """兼容旧调用签名：返回刷新后的高亮框、卡片区域、窗口范围与精简观测。"""
        state = self._refresh_post_match_state(
            tracked_card_region=tracked_card_region,
            anchor=anchor,
            engine=engine,
            grabber=grabber,
            retry_on_not_found=False,
        )
        return state["regions"], state["cardScreen"], state["bounds"], state["compactObs"]

    def run_probe(self) -> dict[str, Any]:
        """单次识别当前鼠标附近卡片并回显结果（绝不产生鼠标点击）。"""
        ok, bounds, code, msg = self._check_environment()
        if not ok or not bounds:
            return {"success": False, "stopCode": code, "error": msg}

        cursor = self.cursor_getter()
        anchor = None
        if cursor is not None:
            anchor = (cursor[0] - int(bounds["left"]), cursor[1] - int(bounds["top"]))

        with mss_capture_context() as grabber:
            frame = self._capture_window_frame(bounds, grabber=grabber)

        try:
            engine = self.engine if self.engine is not None else get_ocr_engine()
            obs = _call_analyze_frame(frame, anchor=anchor, engine=engine)
            if not obs.get("found") and anchor is not None:
                # 局部锚点未命中时回退一次全画面搜索，方便用户测试
                obs = _call_analyze_frame(frame, anchor=None, engine=engine)
        except Exception as error:
            return {"success": False, "errorCode": "OCR_FAILED", "error": str(error) or "文字识别失败"}
        decision = decide_next_action(obs, self.preset)
        compact = _compact_observation_for_event(obs)
        return {
            "success": True,
            "observation": compact,
            "decision": _compact_decision_for_event(decision),
        }

    def run_roll(self) -> dict[str, Any]:
        """执行地图内特殊玩法自动洗词条主循环。"""
        ok, bounds, code, msg = self._check_environment()
        if not ok or not bounds:
            self.emit("stopped", stopCode=code, reason=msg, operations=0)
            return {"success": False, "stopCode": code, "reason": msg, "operations": 0}

        start_cursor = self.cursor_getter()
        anchor: tuple[float, float] | None = None
        from_card_overlay = self.trigger_source == "card-overlay" or self.explicit_anchor is not None
        if self.explicit_anchor is not None:
            anchor = (
                self.explicit_anchor[0] - int(bounds["left"]),
                self.explicit_anchor[1] - int(bounds["top"]),
            )
        elif start_cursor is not None:
            anchor = (start_cursor[0] - int(bounds["left"]), start_cursor[1] - int(bounds["top"]))

        if from_card_overlay:
            # 从游戏内悬浮按钮点击开洗时，给用户松开左键的微移留出约 240ms 过渡期；
            # 一旦程序主动移动光标点击首个通货图标即立刻锁定 expected_cursor 恢复灵敏移鼠急停。
            self.expected_cursor = None
            self._mouse_stop_grace_until = time.monotonic() + 0.24
        else:
            self.expected_cursor = start_cursor
            self._mouse_stop_grace_until = 0.0

        initial_screen_anchor: dict[str, int] | None = None
        if self.explicit_anchor is not None:
            initial_screen_anchor = {
                "x": int(round(self.explicit_anchor[0])),
                "y": int(round(self.explicit_anchor[1])),
            }
        elif start_cursor is not None:
            initial_screen_anchor = {
                "x": int(round(start_cursor[0])),
                "y": int(round(start_cursor[1])),
            }

        self.emit(
            "started",
            maxOperations=self.max_operations,
            strategy=self.preset.get("strategy", "chaos"),
            triggerSource=self.trigger_source or "hotkey",
            windowBounds=dict(bounds),
            anchor=initial_screen_anchor,
        )
        engine = self.engine

        not_found_streak = 0
        missing_currency_streak = 0
        stagnant_streak = 0
        last_signature = ""
        last_observation: dict[str, Any] | None = None
        last_decision: dict[str, Any] | None = None
        initial_window_card_region = _screen_rect_to_window_card_region(self.initial_card_region, bounds)
        tracked_card_region: dict[str, int] | None = dict(initial_window_card_region) if initial_window_card_region else None
        last_known_card_region: dict[str, int] | None = dict(initial_window_card_region) if initial_window_card_region else None
        used_initial_roi = tracked_card_region is not None
        last_round_diag: dict[str, Any] = {
            "triggerSource": self.trigger_source or "hotkey",
            "usedInitialRoi": used_initial_roi,
            "hadExplicitAnchor": self.explicit_anchor is not None,
        }
        locked_icon_size: int | None = None
        locked_win_h = 0
        matched_screen_regions: list[dict[str, Any]] = []
        card_screen_region: dict[str, int] | None = None
        last_window_bounds: dict[str, int] | None = None
        auto_triggered = False
        triggered_point: dict[str, int] | None = None
        auto_trigger_enabled = bool(self.preset.get("autoTriggerOnMatch", False))
        stop_code = "user_stopped"
        stop_reason = "已停止"
        roll_started_at = time.monotonic()

        def _speed_metrics() -> dict[str, float]:
            elapsed_sec = max(0.0, time.monotonic() - roll_started_at)
            if self.operations >= 2 and elapsed_sec >= 0.05:
                rps = round(self.operations / elapsed_sec, 1)
                avg_ms = round((elapsed_sec * 1000.0) / self.operations, 1)
            else:
                rps = 0.0
                avg_ms = 0.0
            return {
                "rollsPerSecond": rps,
                "avgRoundMs": avg_ms,
                "elapsedMs": round(elapsed_sec * 1000.0, 1),
            }

        try:
            if engine is None:
                try:
                    engine = get_ocr_engine()
                except Exception as error:
                    raise MechanicOcrError(f"OCR 引擎初始化失败：{error}") from error
            with mss_capture_context() as grabber:
                while not self.stop_event.is_set():
                    if self._user_moved_mouse():
                        stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break

                    ok, bounds, code, msg = self._check_environment()
                    if not ok or not bounds:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    win_h = max(1, int(bounds["bottom"]) - int(bounds["top"]))
                    if locked_win_h and win_h != locked_win_h:
                        locked_icon_size = None
                        tracked_card_region = None
                        last_known_card_region = None

                    frame, roi_offset, full_frame_size, used_tracking_roi = self._capture_tracked_or_full(
                        bounds, tracked_card_region, grabber=grabber
                    )
                    obs = _call_analyze_frame(
                        frame,
                        anchor=anchor,
                        engine=engine,
                        include_title_ocr=False,
                        fast_skip_body_ocr=True,
                        roi_offset=roi_offset,
                        full_frame_size=full_frame_size,
                        hint_icon_size=locked_icon_size,
                    )
                    roi_clipped_or_incomplete = False
                    if obs.get("found") and used_tracking_roi and full_frame_size is not None:
                        cr_roi = obs.get("cardRegion") or {}
                        ox_i, oy_i = int(roi_offset[0]), int(roi_offset[1])
                        roi_h_i, roi_w_i = frame.shape[:2]
                        fw_i, fh_i = int(full_frame_size[0]), int(full_frame_size[1])
                        hit_roi_top = oy_i > 0 and (int(cr_roi.get("y", oy_i)) - oy_i) <= 12
                        hit_roi_left = ox_i > 0 and (int(cr_roi.get("x", ox_i)) - ox_i) <= 12
                        hit_roi_right = (ox_i + roi_w_i) < fw_i and (
                            int(cr_roi.get("x", ox_i)) + int(cr_roi.get("width", 0)) - ox_i
                        ) >= (roi_w_i - 12)
                        hit_roi_bot = (oy_i + roi_h_i) < fh_i and (
                            int(cr_roi.get("y", oy_i)) + int(cr_roi.get("height", 0)) - oy_i
                        ) >= (roi_h_i - max(40, int(round(fh_i * 0.05))))
                        if hit_roi_top or hit_roi_left or hit_roi_right or hit_roi_bot or not obs.get("currencyKeys"):
                            roi_clipped_or_incomplete = True

                    fallback_full_frame: np.ndarray | None = None if used_tracking_roi else frame
                    fallback_stage = "tracking_roi" if used_tracking_roi else "full_direct"
                    if (not obs.get("found") or roi_clipped_or_incomplete) and used_tracking_roi:
                        # 局部 ROI 未检出卡片、卡片展开触边被裁切或未检出通货时，立即回退一次全窗口定位
                        tracked_card_region = None
                        full_frame = self._capture_window_frame(bounds, grabber=grabber)
                        fallback_full_frame = full_frame
                        full_obs = _call_analyze_frame(
                            full_frame,
                            anchor=anchor,
                            engine=engine,
                            include_title_ocr=False,
                            fast_skip_body_ocr=True,
                            roi_offset=(0, 0),
                            full_frame_size=None,
                            hint_icon_size=locked_icon_size,
                        )
                        if full_obs.get("found") or not obs.get("found"):
                            frame = full_frame
                            roi_offset = (0, 0)
                            full_frame_size = None
                            obs = full_obs
                            fallback_stage = "full_after_roi"

                    if not obs.get("found") and fallback_full_frame is not None and fallback_full_frame.size > 0:
                        # 全窗口直检未命中时，复用 Watcher 同款预筛候选 ROI 做局部精准定位，消除启动与监控路径差异
                        pf_obs, pf_sub, pf_offset, pf_full_size = self._analyze_via_prefilter_rois(
                            fallback_full_frame,
                            anchor=anchor,
                            engine=engine,
                            include_title_ocr=False,
                            fast_skip_body_ocr=True,
                            hint_icon_size=locked_icon_size,
                        )
                        if pf_obs is not None and pf_obs.get("found") and pf_sub is not None:
                            frame = pf_sub
                            roi_offset = pf_offset
                            full_frame_size = pf_full_size
                            obs = pf_obs
                            fallback_stage = "prefilter_roi"

                    if not obs.get("found") and anchor is not None and (
                        self.operations == 0 or not_found_streak >= self.max_not_found_rounds - 1
                    ):
                        # 首帧光标略偏或连续丢卡最后一次重试时回退全图定位（仍严格排除右上 HUD）；
                        # 若由悬浮按钮显式锁卡（explicit_anchor 非空），仅当全图恰好存在 1 张卡片时允许放宽锚点，避免双卡串卡。
                        search_frame = fallback_full_frame if fallback_full_frame is not None else frame
                        allow_anchorless = self.explicit_anchor is None
                        if not allow_anchorless and search_frame is not None and search_frame.size > 0:
                            try:
                                full_cards = locate_mechanic_cards(search_frame, anchor=None, max_cards=2)
                                if not full_cards:
                                    full_cards = detect_watchable_mechanic_cards(search_frame, max_cards=2)
                                allow_anchorless = len(full_cards) == 1
                            except Exception:
                                allow_anchorless = False
                        if allow_anchorless and search_frame is not None and search_frame.size > 0:
                            obs = _call_analyze_frame(
                                search_frame,
                                anchor=None,
                                engine=engine,
                                include_title_ocr=False,
                                fast_skip_body_ocr=True,
                                roi_offset=(0, 0),
                                full_frame_size=None,
                                hint_icon_size=locked_icon_size,
                            )
                            if obs.get("found"):
                                frame = search_frame
                                roi_offset = (0, 0)
                                full_frame_size = None
                                fallback_stage = "anchorless_full"
                            else:
                                pf_obs, pf_sub, pf_offset, pf_full_size = self._analyze_via_prefilter_rois(
                                    search_frame,
                                    anchor=None,
                                    engine=engine,
                                    include_title_ocr=False,
                                    fast_skip_body_ocr=True,
                                    hint_icon_size=locked_icon_size,
                                )
                                if pf_obs is not None and pf_obs.get("found") and pf_sub is not None:
                                    frame = pf_sub
                                    roi_offset = pf_offset
                                    full_frame_size = pf_full_size
                                    obs = pf_obs
                                    fallback_stage = "anchorless_prefilter_roi"

                    if not obs.get("found"):
                        not_found_streak += 1
                        # 单帧偶发遮挡/重绘 miss 保留最近一次已知卡片局部 ROI，连续 2 轮以上未命中才彻底放开全窗口重搜
                        tracked_card_region = (
                            dict(last_known_card_region)
                            if (not_found_streak == 1 and last_known_card_region is not None)
                            else None
                        )
                        last_round_diag = {
                            "triggerSource": self.trigger_source or "hotkey",
                            "usedInitialRoi": used_initial_roi,
                            "usedTrackingRoi": used_tracking_roi,
                            "fallbackStage": fallback_stage,
                            "notFoundStreak": not_found_streak,
                            "operations": self.operations,
                            "windowBounds": dict(bounds),
                            "anchor": (
                                {"x": int(round(anchor[0])), "y": int(round(anchor[1]))}
                                if anchor is not None
                                else None
                            ),
                            "frameShape": list(frame.shape[:2]) if frame is not None and frame.size > 0 else [],
                            "locateMs": (obs.get("metrics") or {}).get("locateMs"),
                        }
                        self.emit(
                            "progress",
                            operations=self.operations,
                            maxOperations=self.max_operations,
                            observation={"found": False, "metrics": obs.get("metrics") or {}},
                            diagnostic=last_round_diag,
                            message=f"暂未检测到卡片（第 {not_found_streak}/{self.max_not_found_rounds} 次）",
                        )
                        if not_found_streak >= self.max_not_found_rounds:
                            stop_code, stop_reason = "card_lost", "目标卡片连续多轮未检测到，已自动停止"
                            break
                        slept_ok, s_code, s_msg = self._interruptible_sleep(0.18)
                        if not slept_ok:
                            stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                            break
                        continue

                    not_found_streak = 0
                    cr = obs["cardRegion"]
                    tracked_card_region = cr
                    last_known_card_region = dict(cr)
                    # 动态更新卡片追踪锚点（适应词条增减引起的卡片高度上下位移）
                    anchor = (cr["x"] + cr["width"] / 2.0, cr["y"] + cr["height"] / 2.0)

                    if locked_icon_size is None:
                        detected_sz = _extract_locked_icon_size(obs)
                        if detected_sz is not None:
                            locked_icon_size = detected_sz
                            locked_win_h = win_h

                    decision = decide_next_action(obs, self.preset)

                    # 窄尺度快速扫描疑似缺失通货时，立即回退一次全尺度托盘扫描确认，绝不误报缺通货
                    if (
                        locked_icon_size is not None
                        and decision.get("stop")
                        and decision.get("stopCode") == "missing_currency"
                    ):
                        rescanned_obs = self._rescan_tray_full_scale(
                            frame, obs, roi_offset=roi_offset, full_h=win_h
                        )
                        if rescanned_obs is not None:
                            obs = rescanned_obs
                            new_sz = _extract_locked_icon_size(obs)
                            if new_sz is not None:
                                locked_icon_size = new_sz
                                locked_win_h = win_h
                            decision = decide_next_action(obs, self.preset)

                    last_observation = _compact_observation_for_event(obs)
                    compact_decision = _compact_decision_for_event(decision)
                    last_decision = compact_decision

                    # 缺少通货采用多帧防抖复核：先安全移鼠排除光标/悬停框/Tooltip 遮挡，连续多轮确认缺失才停机
                    if decision.get("stop") and decision.get("stopCode") == "missing_currency":
                        missing_currency_streak += 1
                        if missing_currency_streak < self.max_missing_currency_rounds:
                            current_cursor = self.cursor_getter()
                            if (self.operations == 0 and missing_currency_streak == 1) or _is_cursor_near_card_or_tray(
                                current_cursor, cr, bounds
                            ):
                                park_x, park_y = compute_safe_park_point(cr, bounds)
                                self._move_cursor_programmatically(park_x, park_y)
                            self.emit(
                                "progress",
                                operations=self.operations,
                                maxOperations=self.max_operations,
                                observation=last_observation,
                                decision=compact_decision,
                                message=(
                                    f"{decision.get('reason') or '暂未检测到目标通货'}，"
                                    f"正在复核（第 {missing_currency_streak}/{self.max_missing_currency_rounds} 次）"
                                ),
                            )
                            slept_ok, s_code, s_msg = self._interruptible_sleep(
                                self.missing_currency_retry_delay_ms / 1000.0
                            )
                            if not slept_ok:
                                stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                break
                            continue

                        self.emit(
                            "progress",
                            operations=self.operations,
                            maxOperations=self.max_operations,
                            observation=last_observation,
                            decision=compact_decision,
                        )
                        stop_code = "missing_currency"
                        stop_reason = str(decision.get("reason") or "缺少对应通货")
                        break

                    missing_currency_streak = 0

                    # 若已点击过通货，检查卡片内容是否实际发生了变化
                    sig = _observation_signature(obs, frame, roi_offset=roi_offset)
                    if self.operations > 0 and sig == last_signature:
                        stagnant_streak += 1
                        if stagnant_streak >= self.max_stagnant_rounds:
                            stop_code = "stagnant"
                            stop_reason = "连续多轮词条无变化，可能点击未生效、距离过远或通货耗尽，已自动停止"
                            break
                    else:
                        stagnant_streak = 0
                    last_signature = sig

                    live_card_screen = _to_screen_rect(cr, bounds)
                    live_tray_screen = _to_screen_rect(obs.get("trayRegion"), bounds)
                    live_currency_bottom_y = _compute_currency_bottom_screen_y(obs, bounds)
                    self.emit(
                        "progress",
                        operations=self.operations,
                        maxOperations=self.max_operations,
                        observation=last_observation,
                        decision=compact_decision,
                        windowBounds=dict(bounds),
                        cardScreenRegion=live_card_screen,
                        trayScreenRegion=live_tray_screen,
                        currencyBottomScreenY=live_currency_bottom_y,
                        **_speed_metrics(),
                    )

                    if decision.get("stop"):
                        stop_code = str(decision.get("stopCode") or "completed")
                        stop_reason = str(decision.get("reason") or "已完成")
                        if stop_code == "matched":
                            last_window_bounds = dict(bounds)
                            card_screen_region = _to_screen_rect(cr, bounds)
                            matched_screen_regions = _to_screen_regions(decision.get("matchedRegions") or [], bounds)
                            missing_notes = list(decision.get("missingPostMatchNotes") or [])
                            if auto_trigger_enabled and not missing_notes:
                                ok_trig, trig_pt, _abort_code, abort_msg = self._execute_auto_trigger_body(obs, bounds)
                                if ok_trig:
                                    auto_triggered = True
                                    triggered_point = trig_pt
                                    matched_screen_regions = []
                                    stop_reason = _append_auto_trigger_note(stop_reason)
                                else:
                                    note = (
                                        abort_msg
                                        if abort_msg and "未自动开启" in abort_msg
                                        else f"{abort_msg or '已取消'}，未自动开启"
                                    )
                                    stop_reason = f"{stop_reason}（{note}）"
                        break

                    if decision.get("action") != "click" or not decision.get("target"):
                        stop_code = "unexpected_decision"
                        stop_reason = str(decision.get("reason") or "无法确定下一步操作，已停止")
                        break

                    is_post_match = bool(decision.get("postMatchAction"))
                    if not is_post_match and self.operations >= self.max_operations:
                        stop_code = "max_operations"
                        stop_reason = f"已达到最大操作次数上限（{self.max_operations} 次），已自动停止"
                        break

                    # 点击前提取轻量正文文字前景特征用于自适应等待重绘（不包含托盘与外部地面）
                    before_thumb, repaint_rect = self._extract_repaint_probe(frame, obs, bounds, roi_offset)

                    # 计算屏幕物理坐标的通货点击中心 + 防 Tooltip 遮挡的安全停泊点
                    target_center = decision["target"]["center"]
                    click_abs_x = int(bounds["left"]) + int(target_center["x"])
                    click_abs_y = int(bounds["top"]) + int(target_center["y"])
                    park_x, park_y = compute_safe_park_point(cr, bounds)

                    if self._user_moved_mouse():
                        stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break
                    ok, _b, code, msg = self._check_environment()
                    if not ok:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    # 1. 移动到通货图标中心并点击
                    self._move_cursor_programmatically(click_abs_x, click_abs_y)
                    time.sleep(self.operation_delay_sec)
                    if self.stop_event.is_set():
                        stop_code, stop_reason = "user_stopped", "已手动停止"
                        break
                    ok, _b, code, msg = self._check_environment()
                    if not ok:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break
                    self.click_sender(self.button_hold_sec, self.release_settle_sec)

                    # 2. 立即移到卡片外安全停泊点，防止通货 Tooltip 浮窗遮挡卡片词缀！
                    self._move_cursor_programmatically(park_x, park_y)
                    self.operations += 1

                    self.emit(
                        "clicked",
                        operations=self.operations,
                        maxOperations=self.max_operations,
                        currency=decision.get("currency"),
                        currencyName=decision.get("currencyName"),
                        postMatchAction=is_post_match,
                        point={"x": click_abs_x, "y": click_abs_y},
                        parkPoint={"x": park_x, "y": park_y},
                        windowBounds=dict(bounds),
                        cardScreenRegion=live_card_screen,
                        trayScreenRegion=live_tray_screen,
                        currencyBottomScreenY=live_currency_bottom_y,
                        **_speed_metrics(),
                    )

                    # 2b. 达标后收尾通货（富豪/瓦尔）单次点击语义：完成后刷新最终画面高亮坐标，必要时再安全自动点击 Body 开启
                    if is_post_match:
                        next_finisher = str(decision.get("nextPostMatchCurrency") or "").strip().lower()
                        done_reason = str(
                            decision.get("postMatchDoneReason")
                            or decision.get("reason")
                            or "已洗出目标词条并完成收尾"
                        )
                        missing_notes = list(decision.get("missingPostMatchNotes") or [])

                        def _finalize_post_match(
                            base_done_reason: str,
                            *,
                            used_vaal: bool,
                            allow_trigger: bool,
                            fallback_card_region: dict[str, int] | None,
                            fallback_win_bounds: dict[str, int],
                        ) -> None:
                            nonlocal stop_code, stop_reason, matched_screen_regions
                            nonlocal card_screen_region, last_window_bounds, last_observation
                            nonlocal auto_triggered, triggered_point
                            stop_code = "matched"
                            refresh = self._refresh_post_match_state(
                                tracked_card_region=tracked_card_region,
                                anchor=anchor,
                                engine=engine,
                                grabber=grabber,
                                retry_on_not_found=allow_trigger,
                            )
                            card_screen_region = refresh["cardScreen"] or _to_screen_rect(
                                fallback_card_region, fallback_win_bounds
                            )
                            last_window_bounds = refresh["bounds"] or dict(fallback_win_bounds)
                            if refresh["compactObs"] is not None:
                                last_observation = refresh["compactObs"]
                            matched_screen_regions = refresh["regions"]
                            stop_reason = base_done_reason

                            if not allow_trigger:
                                if auto_trigger_enabled and missing_notes and "未自动开启" not in stop_reason:
                                    stop_reason = f"{stop_reason}（未自动开启）"
                                return

                            if refresh["interrupted"]:
                                matched_screen_regions = []
                                stop_reason = f"{base_done_reason}（{refresh['stopReason']}，未自动开启）"
                                return
                            if not refresh["found"]:
                                matched_screen_regions = []
                                stop_reason = f"{base_done_reason}（未定位到卡片正文，未自动开启）"
                                return
                            if not refresh["satisfied"]:
                                matched_screen_regions = []
                                if used_vaal:
                                    stop_reason = f"{base_done_reason}（瓦尔腐化后词条已变更，未自动开启）"
                                else:
                                    stop_reason = f"{base_done_reason}（收尾后词条已变更，未自动开启）"
                                return

                            ok_trig, trig_pt, _abort_code, abort_msg = self._execute_auto_trigger_body(
                                refresh["rawObs"], last_window_bounds
                            )
                            if ok_trig:
                                auto_triggered = True
                                triggered_point = trig_pt
                                matched_screen_regions = []
                                stop_reason = _append_auto_trigger_note(base_done_reason)
                            else:
                                note = (
                                    abort_msg
                                    if abort_msg and "未自动开启" in abort_msg
                                    else f"{abort_msg or '已取消'}，未自动开启"
                                )
                                stop_reason = f"{base_done_reason}（{note}）"

                        if decision.get("stopAfterClick", True) or not next_finisher:
                            _finalize_post_match(
                                done_reason,
                                used_vaal=str(decision.get("currency") or "").strip().lower() == "vaal",
                                allow_trigger=auto_trigger_enabled and not missing_notes,
                                fallback_card_region=cr,
                                fallback_win_bounds=bounds,
                            )
                            break

                        # 改造洗同时开启「达标后补富豪」+「达标后补瓦尔」：等待富豪生效后仅补点一次瓦尔即停机
                        slept_ok, s_code, s_msg = self._interruptible_sleep(self.after_click_delay_ms / 1000.0)
                        if not slept_ok:
                            stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                            break
                        ok, bounds, code, msg = self._check_environment()
                        if not ok or not bounds:
                            stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                            break
                        next_frame, next_offset, next_full_size, _used_roi = self._capture_tracked_or_full(
                            bounds, tracked_card_region, grabber=grabber
                        )
                        next_obs = _call_analyze_frame(
                            next_frame,
                            anchor=anchor,
                            engine=engine,
                            include_title_ocr=False,
                            fast_skip_body_ocr=False,
                            roi_offset=next_offset,
                            full_frame_size=next_full_size,
                            hint_icon_size=None,
                        )
                        if next_obs.get("found"):
                            last_observation = _compact_observation_for_event(next_obs)
                            tracked_card_region = next_obs.get("cardRegion") or tracked_card_region
                        next_currencies = {
                            item["key"]: item for item in (next_obs.get("currencies") or [])
                        }
                        if (
                            next_obs.get("found")
                            and not next_obs.get("corrupted")
                            and next_finisher in next_currencies
                        ):
                            finisher_item = next_currencies[next_finisher]
                            fin_center = finisher_item["center"]
                            fin_x = int(bounds["left"]) + int(fin_center["x"])
                            fin_y = int(bounds["top"]) + int(fin_center["y"])
                            fin_park_x, fin_park_y = compute_safe_park_point(
                                next_obs.get("cardRegion") or cr, bounds
                            )
                            self._move_cursor_programmatically(fin_x, fin_y)
                            time.sleep(self.operation_delay_sec)
                            if self.stop_event.is_set():
                                stop_code, stop_reason = "user_stopped", "已手动停止"
                                break
                            ok, _b, code, msg = self._check_environment()
                            if not ok:
                                stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                                break
                            self.click_sender(self.button_hold_sec, self.release_settle_sec)
                            self._move_cursor_programmatically(fin_park_x, fin_park_y)
                            self.operations += 1
                            fin_name = str(finisher_item.get("name") or next_finisher)
                            self.emit(
                                "clicked",
                                operations=self.operations,
                                maxOperations=self.max_operations,
                                currency=next_finisher,
                                currencyName=fin_name,
                                postMatchAction=True,
                                point={"x": fin_x, "y": fin_y},
                                parkPoint={"x": fin_park_x, "y": fin_park_y},
                                **_speed_metrics(),
                            )
                            done_vaal_reason = f"{done_reason.removesuffix('并停止')}，并已使用{fin_name}腐化后停止"
                            _finalize_post_match(
                                done_vaal_reason,
                                used_vaal=next_finisher == "vaal",
                                allow_trigger=auto_trigger_enabled,
                                fallback_card_region=tracked_card_region or cr,
                                fallback_win_bounds=bounds,
                            )
                        else:
                            stop_code = "matched"
                            stop_reason = (
                                f"{done_reason}（未找到瓦尔宝珠，未自动开启）"
                                if auto_trigger_enabled
                                else f"{done_reason}（未找到瓦尔宝珠）"
                            )
                            if next_obs.get("found"):
                                fin_eval = evaluate_affix_rules(
                                    list(next_obs.get("affixLines") or []),
                                    self.preset,
                                    rarity=str(next_obs.get("rarity") or "rare"),
                                    unidentified=bool(next_obs.get("unidentified")),
                                    affix_line_items=next_obs.get("affixLineItems"),
                                )
                                if fin_eval.get("satisfied"):
                                    matched_screen_regions = _to_screen_regions(
                                        fin_eval.get("matchedRegions") or [], bounds
                                    )
                                card_screen_region = _to_screen_rect(next_obs.get("cardRegion") or cr, bounds)
                                last_window_bounds = dict(bounds)
                        break

                    # 3. 点击后自适应等待画面重绘，期间持续监控急停、失焦和用户移鼠
                    # 知识卷轴鉴定后卡片会从矮变高并切换通货栏，上限不低于 280ms
                    clicked_currency = str(decision.get("currency") or "").strip().lower()
                    wait_ms = max(self.after_click_delay_ms, 280) if clicked_currency == "wisdom" else self.after_click_delay_ms
                    slept_ok, s_code, s_msg = self._wait_after_click(
                        wait_ms=wait_ms,
                        clicked_currency=clicked_currency,
                        before_thumb=before_thumb,
                        repaint_rect=repaint_rect,
                        grabber=grabber,
                    )
                    if not slept_ok:
                        stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                        break
        except MechanicOcrError as error:
            stop_code = "ocr_failed"
            stop_reason = f"自动洗词异常：{error}"
            self.emit(
                "error",
                error=stop_reason,
                stopCode=stop_code,
                errorCode="OCR_FAILED",
                operations=self.operations,
            )
        except Exception as error:
            stop_code = "runtime_error"
            stop_reason = f"自动洗词异常：{error}"
            self.emit(
                "error",
                error=stop_reason,
                stopCode=stop_code,
                errorCode="RUNTIME_ERROR",
                operations=self.operations,
            )

        if self.play_sound:
            play_windows_beep("ok" if stop_code == "matched" else "error")

        final_speed = _speed_metrics()
        self.emit(
            "stopped",
            stopCode=stop_code,
            reason=stop_reason,
            operations=self.operations,
            maxOperations=self.max_operations,
            observation=last_observation,
            decision=last_decision,
            windowBounds=last_window_bounds,
            cardScreenRegion=card_screen_region,
            matchedScreenRegions=matched_screen_regions if stop_code == "matched" else [],
            autoTriggered=auto_triggered,
            triggeredPoint=triggered_point,
            diagnostic=last_round_diag if stop_code in ("card_lost", "ocr_failed", "runtime_error") else None,
            **final_speed,
        )
        return {
            "success": stop_code in ("matched", "user_stopped"),
            "stopCode": stop_code,
            "reason": stop_reason,
            "operations": self.operations,
            "observation": last_observation,
            "windowBounds": last_window_bounds,
            "cardScreenRegion": card_screen_region,
            "matchedScreenRegions": matched_screen_regions if stop_code == "matched" else [],
            "autoTriggered": auto_triggered,
            "triggeredPoint": triggered_point,
            "diagnostic": last_round_diag if stop_code in ("card_lost", "ocr_failed", "runtime_error") else None,
            **final_speed,
        }


def _watch_card_to_screen_payload(
    card: dict[str, Any],
    window_bounds: dict[str, int],
    track_id: int,
) -> dict[str, Any]:
    win_l = int(window_bounds["left"])
    win_t = int(window_bounds["top"])
    cr = card["cardRegion"]
    center = card.get("center") or {
        "x": int(round(cr["x"] + cr["width"] / 2.0)),
        "y": int(round(cr["y"] + cr["height"] / 2.0)),
    }
    return {
        "trackId": int(track_id),
        "cardScreenRegion": _to_screen_rect(cr, window_bounds),
        "bodyScreenRegion": _to_screen_rect(card.get("bodyRegion"), window_bounds),
        "trayScreenRegion": _to_screen_rect(card.get("trayRegion"), window_bounds),
        "currencyBottomScreenY": win_t + int(card["currencyBottomY"]),
        "anchor": {
            "x": win_l + int(center["x"]),
            "y": win_t + int(center["y"]),
        },
        "rarity": str(card.get("rarity") or "normal"),
        "currencyCount": int(card.get("currencyCount") or 0),
    }


def _merge_watch_rois(
    rois: list[tuple[int, int, int, int]],
    *,
    gap_px: int = 36,
) -> list[tuple[int, int, int, int]]:
    if not rois:
        return []
    merged: list[list[int]] = []
    for x1, y1, x2, y2 in sorted(rois, key=lambda r: (r[0], r[1])):
        hit = False
        for cur in merged:
            if (
                x1 <= cur[2] + gap_px
                and x2 >= cur[0] - gap_px
                and y1 <= cur[3] + gap_px
                and y2 >= cur[1] - gap_px
            ):
                cur[0] = min(cur[0], x1)
                cur[1] = min(cur[1], y1)
                cur[2] = max(cur[2], x2)
                cur[3] = max(cur[3], y2)
                hit = True
                break
        if not hit:
            merged.append([x1, y1, x2, y2])
    return [(r[0], r[1], r[2], r[3]) for r in merged]


def _is_cursor_near_watch_card(
    cursor: tuple[int, int] | None,
    card: dict[str, Any] | None,
    window_bounds: dict[str, int] | None,
) -> bool:
    """判断鼠标是否位于玩法卡片、通货托盘或下方洗词按钮附近（用于冻结显示与位置，避免悬停导致按钮消失或抖动）。"""
    if cursor is None or not isinstance(card, dict) or not window_bounds:
        return False
    cr = card.get("cardRegion")
    if not isinstance(cr, dict):
        return False
    try:
        win_l = int(window_bounds["left"])
        win_t = int(window_bounds["top"])
        win_h = max(1, int(window_bounds["bottom"]) - win_t)
        cx, cy = int(cursor[0]), int(cursor[1])
        card_x = int(cr["x"])
        card_y = int(cr["y"])
        card_w = max(1, int(cr["width"]))
        card_h = max(1, int(cr["height"]))
        currency_bottom_y = int(card.get("currencyBottomY") or (card_y + card_h))
    except (KeyError, TypeError, ValueError):
        return False

    pad_x = max(72, int(round(card_w * 0.25)))
    pad_top = max(48, int(round(win_h * 0.045)))
    base_bottom = max(card_y + card_h, currency_bottom_y)
    pad_bottom = max(130, int(round(win_h * 0.11)))

    left = win_l + card_x - pad_x
    right = win_l + card_x + card_w + pad_x
    top = win_t + card_y - pad_top
    bottom = win_t + base_bottom + pad_bottom
    return left <= cx <= right and top <= cy <= bottom


def _cards_within_position_tolerance(
    card_a: dict[str, Any],
    card_b: dict[str, Any],
    limit_px: int,
) -> bool:
    try:
        ax = float(card_a["center"]["x"])
        ay = float(card_a["center"]["y"])
        bx = float(card_b["center"]["x"])
        by = float(card_b["center"]["y"])
        ab = float(card_a["currencyBottomY"])
        bb = float(card_b["currencyBottomY"])
    except (KeyError, TypeError, ValueError):
        return False
    return abs(ax - bx) < limit_px and abs(ay - by) < limit_px and abs(ab - bb) < limit_px


class MechanicCardWatcher:
    """复用常驻 worker 进程的三档自适应后台卡片感知器（全程零 OCR、最多跟踪 2 张卡）。

    - 档位 0（非游戏前台或 PoE2）：立即通知隐藏，休眠 350ms（0% CPU）
    - 档位 1（前台无锁定卡）：540p 步进零拷贝粗筛，无卡 < 8ms 短路，每 360ms 扫描一次
    - 档位 2（前台已锁定 1~2 张卡）：仅截取卡片局部 ROI，每 135ms 跟踪一次；单卡时每 900ms 补扫全图发现第 2 张卡
    """

    def __init__(
        self,
        *,
        emit_fn=emit,
        foreground_reader=foreground_game_state,
        poe2_checker=is_poe2_foreground,
        frame_capturer=capture_region_bgr,
        card_detector=detect_watchable_mechanic_cards,
        cursor_getter=get_cursor_pos,
        max_cards: int = 2,
        show_confirm_frames: int = 3,
        miss_hide_threshold: int = 5,
        max_cursor_freeze_misses: int = 18,
        move_confirm_frames: int = 2,
        position_deadzone_ratio: float = 0.011,
        idle_interval_sec: float = 0.36,
        confirm_interval_sec: float = 0.11,
        background_interval_sec: float = 0.35,
        track_interval_sec: float = 0.135,
        second_card_rescan_sec: float = 0.90,
    ):
        self.emit = emit_fn
        self.foreground_reader = foreground_reader
        self.poe2_checker = poe2_checker
        self.frame_capturer = frame_capturer
        self.card_detector = card_detector
        self.cursor_getter = cursor_getter
        self.max_cards = max(1, int(max_cards))
        self.show_confirm_frames = max(1, int(show_confirm_frames))
        self.miss_hide_threshold = max(1, int(miss_hide_threshold))
        self.max_cursor_freeze_misses = max(self.miss_hide_threshold, int(max_cursor_freeze_misses))
        self.move_confirm_frames = max(1, int(move_confirm_frames))
        self.position_deadzone_ratio = max(0.0, float(position_deadzone_ratio))
        self.idle_interval_sec = max(0.1, float(idle_interval_sec))
        self.confirm_interval_sec = max(0.05, float(confirm_interval_sec))
        self.background_interval_sec = max(0.1, float(background_interval_sec))
        self.track_interval_sec = max(0.05, float(track_interval_sec))
        self.second_card_rescan_sec = max(0.3, float(second_card_rescan_sec))

        self._state_lock = threading.Lock()
        self._step_lock = threading.Lock()
        self._wakeup = threading.Event()
        self._shutdown = threading.Event()
        self._thread: threading.Thread | None = None

        self._enabled = False
        self._pause_count = 0
        self._cooldown_until = 0.0

        self.tracks: list[dict[str, Any]] = []
        self._pending_tracks: list[dict[str, Any]] = []
        self._next_track_id = 1
        self._locked_icon_size: int | None = None
        self._locked_win_h = 0
        self._last_full_scan_at = 0.0
        self._last_emitted_sig: str = ""
        self._last_emitted_non_empty = False

    def _ensure_thread_locked(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run_loop, name="map-mechanic-watch", daemon=True)
        self._thread.start()

    def set_enabled(self, enabled: bool, *, reset: bool = False) -> None:
        next_enabled = bool(enabled)
        with self._state_lock:
            if next_enabled and not self._shutdown.is_set():
                self._ensure_thread_locked()
            self._enabled = next_enabled
            self._wakeup.set()
        if reset or not next_enabled:
            should_emit_clear = False
            # 先等待在途 step() 结束，再清理共享 tracks 与签名状态，避免并发读写竞态或迟到残影事件
            with self._step_lock:
                with self._state_lock:
                    self.tracks.clear()
                    self._pending_tracks.clear()
                    self._locked_icon_size = None
                    self._locked_win_h = 0
                    self._last_full_scan_at = 0.0
                    self._last_emitted_sig = ""
                    if not self._enabled and self._last_emitted_non_empty:
                        should_emit_clear = True
                        self._last_emitted_non_empty = False
                    elif reset:
                        self._last_emitted_non_empty = False
            if should_emit_clear:
                self.emit("cards_detected", cards=[], windowBounds=None, foreground=False)

    def pause(self) -> None:
        with self._state_lock:
            self._pause_count += 1
            self._wakeup.set()
        # 等待正在进行中的单帧感知安全退出，避免与 roll/probe 争抢截图资源
        with self._step_lock:
            pass

    def resume(self, *, clear_tracks: bool = False, cooldown_sec: float = 0.0) -> None:
        with self._state_lock:
            self._pause_count = max(0, self._pause_count - 1)
            # 无条件清空去重签名，确保洗词/探测恢复监控后的首帧必向主进程补发全部可见卡片（恢复双卡另一侧按钮）
            self._last_emitted_sig = ""
            if clear_tracks:
                self.tracks.clear()
                self._pending_tracks.clear()
                self._last_full_scan_at = 0.0
                self._last_emitted_non_empty = False
            if cooldown_sec > 0.0:
                self._cooldown_until = max(self._cooldown_until, time.monotonic() + float(cooldown_sec))
            self._wakeup.set()

    def stop(self) -> None:
        with self._state_lock:
            self._enabled = False
            self._shutdown.set()
            self._wakeup.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=1.5)

    def _emit_cards_if_changed(
        self,
        screen_cards: list[dict[str, Any]],
        window_bounds: dict[str, int] | None,
        *,
        foreground: bool,
        force: bool = False,
    ) -> None:
        # 量化坐标到 3px 步长计算签名，避免 1~2px 抖动产生无效 IPC
        sig_items = []
        for item in screen_cards:
            cr = item.get("cardScreenRegion") or {}
            sig_items.append(
                (
                    int(item.get("trackId") or 0),
                    int(cr.get("left") or 0) // 3,
                    int(cr.get("top") or 0) // 3,
                    int(cr.get("width") or 0) // 3,
                    int(cr.get("height") or 0) // 3,
                    int(item.get("currencyBottomScreenY") or 0) // 3,
                )
            )
        sig = json.dumps({"fg": foreground, "cards": sig_items}, separators=(",", ":"))
        non_empty = len(screen_cards) > 0
        if not force and not non_empty and not self._last_emitted_non_empty:
            return
        if not force and sig == self._last_emitted_sig:
            return
        self._last_emitted_sig = sig
        self._last_emitted_non_empty = non_empty
        self.emit(
            "cards_detected",
            cards=screen_cards,
            windowBounds=dict(window_bounds) if window_bounds else None,
            foreground=foreground,
        )

    def _clear_and_hide(self, *, foreground: bool) -> None:
        had_tracks = bool(self.tracks)
        self.tracks.clear()
        self._pending_tracks.clear()
        self._locked_icon_size = None
        self._locked_win_h = 0
        self._last_full_scan_at = 0.0
        if had_tracks or self._last_emitted_non_empty:
            self._emit_cards_if_changed([], None, foreground=foreground, force=True)

    def _capture_rect(self, rect: dict[str, int], grabber=None) -> np.ndarray | None:
        try:
            return self.frame_capturer(rect, grabber=grabber)
        except Exception:
            return None

    def _update_tracks(
        self,
        detected: list[dict[str, Any]],
        win_w: int,
        win_h: int,
        *,
        cursor: tuple[int, int] | None = None,
        window_bounds: dict[str, int] | None = None,
    ) -> None:
        diag = math.hypot(max(1, win_w), max(1, win_h))
        match_dist_limit = max(180.0, diag * 0.14)
        deadzone_px = max(14, int(round(win_h * self.position_deadzone_ratio)))
        confirm_tol_px = max(deadzone_px * 2, int(round(win_h * 0.025)))

        unmatched_tracks = list(range(len(self.tracks)))
        unmatched_dets = list(range(len(detected)))
        pairs: list[tuple[float, int, int]] = []
        for ti in unmatched_tracks:
            tc = self.tracks[ti]["card"]["center"]
            for di in unmatched_dets:
                dc = detected[di]["center"]
                dist = math.hypot(dc["x"] - tc["x"], dc["y"] - tc["y"])
                if dist <= match_dist_limit:
                    pairs.append((dist, ti, di))
        pairs.sort(key=lambda item: item[0])

        matched_t: set[int] = set()
        matched_d: set[int] = set()
        for _dist, ti, di in pairs:
            if ti in matched_t or di in matched_d:
                continue
            matched_t.add(ti)
            matched_d.add(di)
            track = self.tracks[ti]
            det = detected[di]
            track["missStreak"] = 0
            track["cursorMissStreak"] = 0
            frozen = _is_cursor_near_watch_card(cursor, track["card"], window_bounds)
            if frozen or _cards_within_position_tolerance(det, track["card"], deadzone_px):
                # 鼠标靠近卡片/按钮，或位移落在锁定位移死区内：冻结按钮几何位置，仅刷新无坐标副作用的元数据
                track["pendingMove"] = None
                track["pendingStreak"] = 0
                if det.get("iconSize"):
                    track["card"]["iconSize"] = det["iconSize"]
                if det.get("currencyKeys"):
                    track["card"]["currencyKeys"] = det["currencyKeys"]
                continue

            if self.move_confirm_frames <= 1:
                track["card"] = det
                track["pendingMove"] = None
                track["pendingStreak"] = 0
                continue

            pending = track.get("pendingMove")
            if pending is not None and _cards_within_position_tolerance(det, pending, confirm_tol_px):
                streak = int(track.get("pendingStreak", 1)) + 1
                track["pendingMove"] = det
                track["pendingStreak"] = streak
                if streak >= self.move_confirm_frames:
                    track["card"] = det
                    track["pendingMove"] = None
                    track["pendingStreak"] = 0
            else:
                track["pendingMove"] = det
                track["pendingStreak"] = 1

        surviving: list[dict[str, Any]] = []
        for ti, track in enumerate(self.tracks):
            if ti in matched_t:
                surviving.append(track)
                continue
            track["pendingMove"] = None
            track["pendingStreak"] = 0
            if _is_cursor_near_watch_card(cursor, track["card"], window_bounds):
                # 鼠标位于卡片/通货托盘/按钮热区内（悬停高亮或通货 Tooltip 遮挡）：冻结显示与位置，
                # 但附带上限防止卡片早已关闭/走远时按钮永久滞留
                c_miss = int(track.get("cursorMissStreak", 0)) + 1
                track["cursorMissStreak"] = c_miss
                if c_miss <= self.max_cursor_freeze_misses:
                    surviving.append(track)
                    continue
            else:
                track["cursorMissStreak"] = 0
            track["missStreak"] = int(track.get("missStreak", 0)) + 1
            if track["missStreak"] < self.miss_hide_threshold:
                surviving.append(track)

        # 新候选必须连续 show_confirm_frames 帧在同一位置稳定检出才晋升显示，杜绝单帧偶发误检弹按钮
        next_pending: list[dict[str, Any]] = []
        used_pending: set[int] = set()
        for di, det in enumerate(detected):
            if di in matched_d:
                continue
            if self.show_confirm_frames <= 1:
                if len(surviving) >= self.max_cards:
                    break
                tid = self._next_track_id
                self._next_track_id += 1
                surviving.append(
                    {
                        "trackId": tid,
                        "card": det,
                        "missStreak": 0,
                        "cursorMissStreak": 0,
                        "pendingMove": None,
                        "pendingStreak": 0,
                    }
                )
                continue

            best_pi = -1
            best_dist = float("inf")
            for pi, ptrack in enumerate(self._pending_tracks):
                if pi in used_pending:
                    continue
                if not _cards_within_position_tolerance(det, ptrack["card"], confirm_tol_px):
                    continue
                pc = ptrack["card"]["center"]
                dc = det["center"]
                dist = math.hypot(dc["x"] - pc["x"], dc["y"] - pc["y"])
                if dist < best_dist:
                    best_dist = dist
                    best_pi = pi

            if best_pi >= 0:
                used_pending.add(best_pi)
                seen_streak = int(self._pending_tracks[best_pi].get("seenStreak", 1)) + 1
            else:
                seen_streak = 1

            if seen_streak >= self.show_confirm_frames:
                if len(surviving) < self.max_cards:
                    tid = self._next_track_id
                    self._next_track_id += 1
                    surviving.append(
                        {
                            "trackId": tid,
                            "card": det,
                            "missStreak": 0,
                            "cursorMissStreak": 0,
                            "pendingMove": None,
                            "pendingStreak": 0,
                        }
                    )
            else:
                next_pending.append({"card": det, "seenStreak": seen_streak})

        self._pending_tracks = next_pending[: self.max_cards * 2]
        self.tracks = surviving[: self.max_cards]
        sizes = [
            int(t["card"]["iconSize"])
            for t in self.tracks
            if t["card"].get("iconSize") and int(t["card"]["iconSize"]) >= 16
        ]
        if sizes:
            self._locked_icon_size = int(round(float(np.median(sizes))))

    def step(self, grabber=None, *, _require_enabled: bool = False) -> float:
        """执行一轮三档轻量检测并返回下一轮建议等待秒数。"""
        with self._state_lock:
            started_enabled = self._enabled
            if self._pause_count > 0 or self._shutdown.is_set() or (_require_enabled and not self._enabled):
                return self.idle_interval_sec

        def _should_abort_emit() -> bool:
            with self._state_lock:
                return (
                    self._pause_count > 0
                    or self._shutdown.is_set()
                    or ((_require_enabled or started_enabled) and not self._enabled)
                )

        poe2, _poe2_title = self.poe2_checker()
        if poe2:
            if _should_abort_emit():
                return self.idle_interval_sec
            self._clear_and_hide(foreground=False)
            return self.background_interval_sec

        matched, _title, _reason, _pname, bounds = self.foreground_reader()
        if not matched or not bounds:
            if _should_abort_emit():
                return self.idle_interval_sec
            self._clear_and_hide(foreground=False)
            return self.background_interval_sec

        win_l = int(bounds["left"])
        win_t = int(bounds["top"])
        win_w = max(1, int(bounds["right"]) - win_l)
        win_h = max(1, int(bounds["bottom"]) - win_t)
        if self._locked_win_h and self._locked_win_h != win_h:
            self._locked_icon_size = None
            self.tracks.clear()
            self._pending_tracks.clear()
        self._locked_win_h = win_h

        now = time.monotonic()
        detected: list[dict[str, Any]] = []

        # 档位 1：当前无跟踪卡 -> 全视野 540p 零拷贝粗筛（无卡 < 8ms 短路）
        # 或档位 2 单卡每 900ms 补扫一次全图以发现第 2 张卡片（如花园左右双根须）
        need_full_scan = (
            len(self.tracks) == 0
            or (
                len(self.tracks) < self.max_cards
                and (now - self._last_full_scan_at) >= self.second_card_rescan_sec
            )
        )
        if need_full_scan:
            full_rect = {"left": win_l, "top": win_t, "width": win_w, "height": win_h}
            frame = self._capture_rect(full_rect, grabber=grabber)
            self._last_full_scan_at = now
            if frame is not None and frame.size > 0:
                detected = self.card_detector(
                    frame,
                    roi_offset=(0, 0),
                    full_frame_size=None,
                    max_cards=self.max_cards,
                    hint_icon_size=self._locked_icon_size,
                    use_fast_prefilter=True,
                )
        else:
            # 档位 2：仅截取已跟踪卡片的扩展局部 ROI，高速平滑跟随
            raw_rois: list[tuple[int, int, int, int]] = []
            hint_keys: list[str] = []
            for track in self.tracks:
                cr = track["card"]["cardRegion"]
                roi = _compute_tracking_roi(cr, win_w, win_h)
                if roi is not None:
                    rx, ry, rw, rh = roi
                    raw_rois.append((rx, ry, rx + rw, ry + rh))
                for k in track["card"].get("currencyKeys") or []:
                    if k not in hint_keys:
                        hint_keys.append(k)
            merged_rois = _merge_watch_rois(raw_rois)
            if not merged_rois:
                full_rect = {"left": win_l, "top": win_t, "width": win_w, "height": win_h}
                frame = self._capture_rect(full_rect, grabber=grabber)
                if frame is not None and frame.size > 0:
                    detected = self.card_detector(
                        frame,
                        roi_offset=(0, 0),
                        full_frame_size=None,
                        max_cards=self.max_cards,
                        hint_icon_size=self._locked_icon_size,
                        hint_currency_keys=hint_keys or None,
                        use_fast_prefilter=True,
                    )
            else:
                for rx1, ry1, rx2, ry2 in merged_rois:
                    rw = rx2 - rx1
                    rh = ry2 - ry1
                    rect = {"left": win_l + rx1, "top": win_t + ry1, "width": rw, "height": rh}
                    sub = self._capture_rect(rect, grabber=grabber)
                    if sub is None or sub.size == 0:
                        continue
                    if sub.shape[0] == rh and sub.shape[1] == rw:
                        sub_cards = self.card_detector(
                            sub,
                            roi_offset=(rx1, ry1),
                            full_frame_size=(win_w, win_h),
                            max_cards=self.max_cards,
                            hint_icon_size=self._locked_icon_size,
                            hint_currency_keys=hint_keys or None,
                            use_fast_prefilter=False,
                        )
                    else:
                        sub_cards = self.card_detector(
                            sub,
                            roi_offset=(0, 0),
                            full_frame_size=None,
                            max_cards=self.max_cards,
                            hint_icon_size=self._locked_icon_size,
                            hint_currency_keys=hint_keys or None,
                            use_fast_prefilter=True,
                        )
                    detected.extend(sub_cards)

        if _should_abort_emit():
            return self.idle_interval_sec

        try:
            cursor = self.cursor_getter() if callable(self.cursor_getter) else None
        except Exception:
            cursor = None
        self._update_tracks(detected, win_w, win_h, cursor=cursor, window_bounds=bounds)
        screen_cards = [
            _watch_card_to_screen_payload(track["card"], bounds, track["trackId"])
            for track in self.tracks
        ]
        if _should_abort_emit():
            return self.idle_interval_sec
        self._emit_cards_if_changed(screen_cards, bounds, foreground=True)
        if self.tracks:
            return self.track_interval_sec
        if self._pending_tracks:
            return self.confirm_interval_sec
        return self.idle_interval_sec

    def _run_loop(self) -> None:
        with mss_capture_context() as grabber:
            while not self._shutdown.is_set():
                with self._state_lock:
                    active = self._enabled and self._pause_count == 0
                    cooldown_left = max(0.0, self._cooldown_until - time.monotonic())
                    self._wakeup.clear()
                if not active:
                    self._wakeup.wait(timeout=0.5)
                    continue
                if cooldown_left > 0.0:
                    self._wakeup.wait(timeout=min(0.25, cooldown_left))
                    continue
                sleep_sec = self.idle_interval_sec
                with self._step_lock:
                    with self._state_lock:
                        still_active = self._enabled and self._pause_count == 0 and not self._shutdown.is_set()
                    if still_active:
                        try:
                            sleep_sec = self.step(grabber=grabber, _require_enabled=True)
                        except Exception:
                            sleep_sec = self.idle_interval_sec
                if not self._shutdown.is_set():
                    self._wakeup.wait(timeout=sleep_sec)


def run_worker_loop() -> int:
    """常驻 worker：预热 RapidOCR 与通货模板，按 stdin NDJSON 指令响应 roll / probe / set_watch / stop / shutdown。"""
    shutdown_event = threading.Event()
    current_stop_event = threading.Event()
    worker_lock = threading.Lock()
    active_thread: threading.Thread | None = None
    card_watcher = MechanicCardWatcher()

    def _on_signal(_signum=None, _frame=None):
        current_stop_event.set()
        shutdown_event.set()
        card_watcher.stop()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    watchdog = ParentWatchdog(
        on_exit=lambda _reason=None: _on_signal(),
        watch_parent_pid=True,
        watch_stdin=False,
    ).start()

    try:
        # 预加载通货模板和 RapidOCR 模型，并执行首帧推理预热以完成 ONNX Runtime 图编译。
        # Windows 下预热期间临时降为 BELOW_NORMAL_PRIORITY_CLASS，避免抢占前台游戏帧率与输入响应，
        # 预热完成后立即恢复 NORMAL_PRIORITY_CLASS，确保正式洗词全速运行。
        lowered_priority = _set_windows_process_priority(_BELOW_NORMAL_PRIORITY_CLASS)
        try:
            load_currency_templates()
            engine = get_ocr_engine()
            warmup_ocr_engine(engine)
        finally:
            if lowered_priority:
                _set_windows_process_priority(_NORMAL_PRIORITY_CLASS)
        emit("ready")

        for raw_line in sys.stdin:
            if shutdown_event.is_set():
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                cmd_msg = json.loads(line)
            except Exception as error:
                emit("error", error=f"无效指令 JSON：{error}")
                continue
            if not isinstance(cmd_msg, dict):
                continue
            cmd = str(cmd_msg.get("cmd") or "").strip().lower()
            req_id = cmd_msg.get("requestId")

            if cmd == "shutdown":
                current_stop_event.set()
                shutdown_event.set()
                card_watcher.stop()
                break
            if cmd == "set_watch":
                card_watcher.set_enabled(
                    bool(cmd_msg.get("enabled")),
                    reset=bool(cmd_msg.get("reset", False)),
                )
                emit("watch_ack", requestId=req_id, enabled=bool(cmd_msg.get("enabled")))
                continue
            if cmd == "stop":
                current_stop_event.set()
                emit("stop_ack", requestId=req_id)
                continue
            if cmd == "probe":
                with worker_lock:
                    if active_thread is not None and active_thread.is_alive():
                        emit("probe_result", requestId=req_id, success=False, error="自动洗词正在运行中，请先停止后再调试")
                        continue
                card_watcher.pause()
                try:
                    session = MapMechanicRollerSession(cmd_msg.get("config") or {}, stop_event=threading.Event(), engine=engine)
                    result = session.run_probe()
                    if isinstance(result, dict):
                        emit("probe_result", requestId=req_id, **result)
                    else:
                        emit("probe_result", requestId=req_id, success=False, error="单次识别返回结果格式无效")
                except Exception as exc:
                    emit("probe_result", requestId=req_id, success=False, error=str(exc) or exc.__class__.__name__)
                finally:
                    card_watcher.resume()
                continue
            if cmd == "roll":
                with worker_lock:
                    if active_thread is not None and active_thread.is_alive():
                        emit("error", requestId=req_id, error="自动洗词已在运行中")
                        continue
                    current_stop_event = threading.Event()
                    local_stop = current_stop_event
                    cfg = cmd_msg.get("config") or {}

                    def _runner():
                        card_watcher.pause()
                        auto_trig = False
                        try:
                            session = MapMechanicRollerSession(cfg, stop_event=local_stop, engine=engine)
                            res = session.run_roll()
                            auto_trig = bool(isinstance(res, dict) and res.get("autoTriggered"))
                        except Exception as exc:
                            emit(
                                "stopped",
                                stopCode="runtime_error",
                                reason=f"自动洗词异常退出：{exc}",
                                operations=0,
                            )
                        finally:
                            card_watcher.resume(
                                clear_tracks=auto_trig,
                                cooldown_sec=0.38 if auto_trig else 0.08,
                            )

                    active_thread = threading.Thread(target=_runner, name="map-mechanic-roll", daemon=True)
                    active_thread.start()
                continue
    finally:
        current_stop_event.set()
        card_watcher.stop()
        if active_thread is not None and active_thread.is_alive():
            active_thread.join(timeout=2.0)
        watchdog.stop()
    return 0


def run_offline_image(image_path: str, config_path: str | None = None, anchor_str: str | None = None) -> int:
    img = cv2.imdecode(np.fromfile(image_path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        print(json.dumps({"success": False, "error": f"无法读取图片：{image_path}"}, ensure_ascii=False))
        return 2
    preset = {}
    if config_path:
        cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
        preset = cfg.get("preset", cfg)
    anchor = None
    if anchor_str and "," in anchor_str:
        parts = anchor_str.split(",", 1)
        anchor = (float(parts[0]), float(parts[1]))
    obs = analyze_mechanic_frame(img, anchor=anchor)
    decision = decide_next_action(obs, preset) if preset else None
    print(json.dumps({"success": True, "observation": obs, "decision": decision}, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("worker", "roll", "probe", "offline"), default="worker")
    parser.add_argument("--config", default="")
    parser.add_argument("--offline-image", default="")
    parser.add_argument("--anchor", default="")
    args = parser.parse_args()

    if args.mode == "offline" or args.offline_image:
        return run_offline_image(args.offline_image, args.config or None, args.anchor or None)
    if args.mode == "worker":
        return run_worker_loop()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8")) if args.config else {}
    stop_event = threading.Event()

    def _on_signal(_signum=None, _frame=None):
        stop_event.set()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    session = MapMechanicRollerSession(cfg, stop_event=stop_event)
    if args.mode == "probe":
        result = session.run_probe()
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return 0 if result.get("success") else 2
    result = session.run_roll()
    return 0 if result.get("success") else 0


if __name__ == "__main__":
    raise SystemExit(main())
