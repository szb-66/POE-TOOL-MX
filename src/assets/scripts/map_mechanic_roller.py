#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""地图内特殊玩法（保险箱、花园根须等）自动洗词条常驻工作进程与运行入口。

支持：
- --mode worker : 常驻 NDJSON 守护进程，预热 RapidOCR 引擎避免冷启动卡顿
- --mode roll   : 执行自动洗词循环（--config <json>）
- --offline-image <path> : 离线单图分析与决策输出（用于回归验证与调试）
"""

from __future__ import annotations

import argparse
import ctypes
from dataclasses import dataclass, field
from datetime import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import queue
import re
import signal
import sys
import threading
import time
from typing import Any, Callable
import uuid

os.environ.setdefault("OC_DISABLE_DOT_ACCESS_WARNING", "1")

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from poe_runtime_common import (  # noqa: E402
    AdaptiveHoverController,
    ParentWatchdog,
    capture_region_bgr,
    create_screen_capturer,
    emit,
    enable_per_monitor_dpi_awareness,
    ensure_thread_pmv2_dpi_awareness,
    ensure_utf8_stdio,
    foreground_game_client_state,
    foreground_game_state,
    get_cursor_pos,
    is_process_elevated,
    resolve_adaptive_profile,
    resolve_automation_timing_mode,
    get_win32_api,
    mss_capture_context,
    nudge_mouse_hover,
    play_windows_beep,
    set_cursor_pos,
    window_process_name,
    window_title,
)
from map_mechanic_vision import (  # noqa: E402
    _compute_solid_green_bar_mask,
    analyze_mechanic_frame,
    decide_next_action,
    detect_currency_icons_in_tray,
    detect_watchable_mechanic_cards,
    evaluate_affix_rules,
    extract_numbers,
    fast_screen_has_card_candidate,
    get_ocr_engine,
    load_currency_templates,
    locate_mechanic_card_near_cursor,
    locate_mechanic_cards,
    locate_unique_mechanic_card_full_client,
    predict_and_verify_steady_card,
    quick_ocr_known_body,
    refresh_vision_language_state,
    resolve_rarity_with_currency_evidence,
    verify_currency_icon_at,
    warmup_ocr_engine,
)

_ORIG_ANALYZE_MECHANIC_FRAME = analyze_mechanic_frame

ensure_utf8_stdio()
enable_per_monitor_dpi_awareness()

_POE2_TITLE_MARKERS = ("path of exile 2", "流放之路2", "流放之路 2", "流放之路：降临", "流放之路:降临")
_POE2_PROCESS_MARKERS = ("pathofexile2", "poe2")

_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_VK_SHIFT = 0x10
_VK_CONTROL = 0x11
_VK_MENU = 0x12
_MODIFIER_VKS = (_VK_MENU, _VK_CONTROL, _VK_SHIFT)
_BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
_NORMAL_PRIORITY_CLASS = 0x00000020

# 玩法洗词点击通货可靠时序底线（彻底消除 60Hz 帧边界双向竞态导致人物往左上角避让点行走）：
# - 点前悬停：发生移位（含从左上角避让点移回通货槽，move_dist > 6px）>= 65ms；确实未移位（<= 6px）>= 36ms；
# - 左键按住 >= 30ms，保证按下与抬起跨帧分离不被吞键；
# - 点后驻留：在调用任何 park 避让移鼠前强制 >= 50ms（覆盖 3 个完整 60Hz 帧），无避让移鼠 >= 25ms；
# - 若偶发停滞（stagnant_streak > 0）再自动保守退避加时。
CURRENCY_MOVE_HOVER_DIST_THRESHOLD_PX = 6.0
MIN_CURRENCY_HOVER_STATIONARY_MS = 36.0
MIN_CURRENCY_HOVER_MOVED_MS = 65.0
MIN_CURRENCY_HOVER_SETTLE_MS = MIN_CURRENCY_HOVER_MOVED_MS
DEFAULT_CURRENCY_HOVER_SETTLE_MS = 65.0
MAX_CURRENCY_HOVER_SETTLE_MS = 1000.0
MIN_CURRENCY_CLICK_HOLD_MS = 30.0
MAX_CURRENCY_CLICK_HOLD_MS = 300.0
MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_MS = 25.0
MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_MS = 50.0
MIN_CURRENCY_POST_CLICK_DWELL_MS = MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_MS
MAX_CURRENCY_POST_CLICK_DWELL_MS = 500.0
STAGNANT_HOVER_BACKOFF_STEP_MS = 25.0
STAGNANT_DWELL_BACKOFF_STEP_MS = 15.0
MAX_STAGNANT_TIMING_BACKOFF_LEVEL = 3

MIN_CURRENCY_HOVER_STATIONARY_SEC = MIN_CURRENCY_HOVER_STATIONARY_MS / 1000.0
MIN_CURRENCY_HOVER_MOVED_SEC = MIN_CURRENCY_HOVER_MOVED_MS / 1000.0
MIN_CURRENCY_HOVER_SETTLE_SEC = MIN_CURRENCY_HOVER_SETTLE_MS / 1000.0
MAX_CURRENCY_HOVER_SETTLE_SEC = MAX_CURRENCY_HOVER_SETTLE_MS / 1000.0
MIN_CURRENCY_CLICK_HOLD_SEC = MIN_CURRENCY_CLICK_HOLD_MS / 1000.0
MAX_CURRENCY_CLICK_HOLD_SEC = MAX_CURRENCY_CLICK_HOLD_MS / 1000.0
MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC = MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_MS / 1000.0
MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_SEC = MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_MS / 1000.0
MIN_CURRENCY_POST_CLICK_DWELL_SEC = MIN_CURRENCY_POST_CLICK_DWELL_MS / 1000.0
MAX_CURRENCY_POST_CLICK_DWELL_SEC = MAX_CURRENCY_POST_CLICK_DWELL_MS / 1000.0
STAGNANT_HOVER_BACKOFF_STEP_SEC = STAGNANT_HOVER_BACKOFF_STEP_MS / 1000.0
STAGNANT_DWELL_BACKOFF_STEP_SEC = STAGNANT_DWELL_BACKOFF_STEP_MS / 1000.0
_CLICK_HOLD_POLL_STEP_SEC = 0.008


def _any_modifier_key_pressed() -> bool:
    """检查 Windows 下 Alt/Ctrl/Shift 修饰键是否仍处于按下状态（0ms 瞬时查询）。"""
    api = get_win32_api()
    if api is None:
        return False
    try:
        for vk in _MODIFIER_VKS:
            if int(api.user32.GetAsyncKeyState(vk)) & 0x8000:
                return True
    except Exception:
        return False
    return False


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


def _sleep_short_steps(duration_sec: float, *, stop_event: threading.Event | None = None) -> bool:
    """短步（<=15ms）可中断等待：用于左键按住/释放驻留，遇 stop_event 立即返回 False 避免阻塞至强杀。"""
    remaining = max(0.0, float(duration_sec or 0.0))
    while remaining > 0.0:
        if stop_event is not None and stop_event.is_set():
            return False
        step = min(_CLICK_HOLD_POLL_STEP_SEC, remaining)
        t0 = time.monotonic()
        time.sleep(step)
        elapsed = max(0.0, time.monotonic() - t0)
        remaining -= elapsed if elapsed > 0.0 else step
    return not (stop_event is not None and stop_event.is_set())


def _send_left_click(
    hold_seconds: float,
    release_settle_seconds: float,
    *,
    stop_event: threading.Event | None = None,
    skip_release_settle: bool = False,
) -> bool:
    api = get_win32_api()
    if api is None:
        return False
    hold_sec = min(MAX_CURRENCY_CLICK_HOLD_SEC, max(MIN_CURRENCY_CLICK_HOLD_SEC, float(hold_seconds or 0.0)))
    dwell_sec = min(
        MAX_CURRENCY_POST_CLICK_DWELL_SEC,
        max(MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC, float(release_settle_seconds or 0.0)),
    )
    api.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    try:
        _sleep_short_steps(hold_sec, stop_event=stop_event)
    finally:
        api.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    if not skip_release_settle:
        _sleep_short_steps(dwell_sec, stop_event=stop_event)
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


def _normalized_affix_text_key(obs: dict[str, Any] | None) -> str:
    """提取用于国际服 RTT 同文防重击与稳态复核的归一化词条文本+数值指纹（忽略空白与标点噪声）。"""
    if not isinstance(obs, dict) or not obs.get("found"):
        return ""
    norm_affixes = [
        "".join(str(line or "").split()).casefold()
        for line in (obs.get("affixLines") or [])
        if "".join(str(line or "").split())
    ]
    norm_status = [
        "".join(str(line or "").split()).casefold()
        for line in (obs.get("statusLines") or [])
        if "".join(str(line or "").split())
    ]
    payload = {
        "rarity": str(obs.get("rarity") or "").strip().casefold(),
        "unidentified": bool(obs.get("unidentified")),
        "corrupted": bool(obs.get("corrupted")),
        "affixes": norm_affixes,
        "status": norm_status,
    }
    return json.dumps(payload, ensure_ascii=False, sort_keys=True)


# ---------- 四态生效确认常量、全色域底对齐重绘探针、单步可取消执行接口与自适应匀速节拍器 ----------

CONFIRM_STATE_IDLE = "idle"
CONFIRM_STATE_DISPATCHED = "dispatched"
CONFIRM_STATE_SUSPECTED_REPAINT = "suspected_repaint"
CONFIRM_STATE_CONFIRMED = "confirmed"
CONFIRM_STATE_UNKNOWN = "unknown"

STEP_STATE_NOT_DISPATCHED = "not_dispatched"
STEP_STATE_PRESSED = "pressed"
STEP_STATE_RELEASED = "released"
STEP_STATE_PARKED = "parked"
STEP_STATE_CANCELLED = "cancelled"
STEP_STATE_UNKNOWN = "unknown"
MECHANIC_STEP_PROTOCOL_VERSION = 1
_WORKER_OCR_INIT_COUNT = 0

DEFAULT_FRAME_TTL_MS = 1200.0
FIRST_CLICK_FRAME_TTL_MS = 2200.0
DEFAULT_PACER_INITIAL_BEAT_MS = 320.0
DEFAULT_PACER_MIN_BEAT_MS = 220.0
DEFAULT_PACER_MAX_BEAT_MS = 900.0
DEFAULT_PACER_SCHEDULE_MARGIN_MS = 15.0
DEFAULT_PACER_WINDOW_SIZE = 8


def _is_black_or_invalid_frame(frame: np.ndarray | None) -> bool:
    """识别黑帧、空帧或异常损坏帧（全黑/零对比度画面直接作废，不误判空卡或驱动点击）。"""
    if frame is None or not isinstance(frame, np.ndarray) or frame.size == 0:
        return True
    if frame.ndim < 2 or frame.shape[0] < 8 or frame.shape[1] < 8:
        return True
    sample = frame[:: max(1, frame.shape[0] // 32), :: max(1, frame.shape[1] // 32)]
    if sample.size == 0:
        return True
    return int(sample.max()) <= 3


def _window_generations_equal(gen_a: dict[str, Any] | None, gen_b: dict[str, Any] | None) -> bool:
    """严格比对两个窗口代际快照（HWND / PID / 进程创建时刻 / 物理客户区原点与尺寸 / DPI）。"""
    if not isinstance(gen_a, dict) or not isinstance(gen_b, dict):
        return False
    keys = ("hwnd", "pid", "processCreatedAt", "clientLeft", "clientTop", "clientWidth", "clientHeight", "dpi")
    return all(gen_a.get(k) == gen_b.get(k) for k in keys)


def _window_identity_changed(gen_a: dict[str, Any] | None, gen_b: dict[str, Any] | None) -> bool:
    """判断窗口身份（HWND / PID / 进程创建时刻）是否发生切换。"""
    if not isinstance(gen_a, dict) or not isinstance(gen_b, dict):
        return False
    for k in ("hwnd", "pid", "processCreatedAt"):
        if gen_a.get(k) != gen_b.get(k):
            return True
    return False


def _synthesize_window_generation(bounds: dict[str, int] | None) -> dict[str, Any] | None:
    """兼容仅返回 5 元组的旧测试 foreground_reader：从 bounds 派生稳定客户区代际。"""
    if not isinstance(bounds, dict):
        return None
    try:
        left = int(bounds["left"])
        top = int(bounds["top"])
        width = max(0, int(bounds["right"]) - left)
        height = max(0, int(bounds["bottom"]) - top)
    except (KeyError, TypeError, ValueError):
        return None
    if width <= 0 or height <= 0:
        return None
    return {
        "hwnd": 0,
        "pid": 0,
        "processCreatedAt": None,
        "clientLeft": left,
        "clientTop": top,
        "clientWidth": width,
        "clientHeight": height,
        "dpi": 96,
    }


def _compute_body_repaint_thumb(patch_bgr: np.ndarray) -> np.ndarray | None:
    """提取卡片正文全色域词缀前景特征图（32×16）：分通道覆盖蓝/红/金橙/Top-Hat亮白字，并屏蔽绿/青/真红血条与贯穿长线。"""
    if patch_bgr is None or patch_bgr.size == 0 or patch_bgr.ndim != 3:
        return None
    b = patch_bgr[:, :, 0].astype(np.int16)
    g = patch_bgr[:, :, 1].astype(np.int16)
    r = patch_bgr[:, :, 2].astype(np.int16)
    gray = cv2.cvtColor(patch_bgr, cv2.COLOR_BGR2GRAY)

    # 屏蔽细长实心召唤物绿血条与真敌方低绿实心红血条（非血条绿字/庄园绿地透底不涂黑，正常参与重绘探针）
    green_raw = (g >= 85) & ((g - r) >= 18) & ((g - b) >= 6)
    green_bar = _compute_solid_green_bar_mask(green_raw)
    red_seed = (r >= 105) & ((r - g) >= 42) & ((r - b) >= 42) & ((g - b) <= 30) & ((g * 100) <= (r * 58))
    if np.any(red_seed):
        solid_red_bar = (
            cv2.morphologyEx(
                red_seed.view(np.uint8) * 255,
                cv2.MORPH_OPEN,
                cv2.getStructuringElement(cv2.MORPH_RECT, (14, 3)),
            )
            > 0
        )
    else:
        solid_red_bar = np.zeros_like(red_seed)
    bar_mask = green_bar | solid_red_bar

    # 1. 全色域词缀通道：蓝紫(B-max(R,G))、鲜红(低绿红字)、金橙(min(R,G)-B 且 R>=G-15)、非血条绿字
    blue_ex = np.clip(b - np.maximum(r, g), 0, 255).astype(np.uint8)
    red_ex = np.where(red_seed & (~solid_red_bar), np.clip(r - np.maximum(g, b), 0, 255), 0).astype(np.uint8)
    gold_ex = np.where(
        (r >= 110) & (g >= 65) & (r >= g - 15),
        np.clip(np.minimum(r, g) - b, 0, 255),
        0,
    ).astype(np.uint8)
    green_ex = np.where(green_raw & (~green_bar), np.clip(g - np.maximum(r, b), 0, 255), 0).astype(np.uint8)
    chroma = np.maximum(np.maximum(blue_ex, red_ex), np.maximum(gold_ex, green_ex))
    chroma[bar_mask] = 0

    # 2. Top-Hat 亮白字通道（剥离透底闪电光晕，并过滤极细长水平/竖直线）
    h, w = gray.shape[:2]
    k_sz = max(7, min(15, (min(h, w) // 10) | 1))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_sz, k_sz))
    tophat = cv2.subtract(gray, cv2.morphologyEx(gray, cv2.MORPH_OPEN, kernel))
    # 屏蔽贯穿半宽以上的细水平分隔线或长线
    if w >= 40:
        long_h = cv2.morphologyEx(
            np.uint8(tophat >= 24) * 255,
            cv2.MORPH_OPEN,
            cv2.getStructuringElement(cv2.MORPH_RECT, (max(28, w // 3), 1)),
        ) > 0
    else:
        long_h = np.zeros_like(bar_mask)
    white_fg = np.where((tophat >= 26) & (gray >= 52) & (~bar_mask) & (~long_h), tophat, 0).astype(np.uint8)

    if int(np.count_nonzero(chroma >= 24)) >= 16:
        fg = np.maximum(np.where(chroma >= 24, chroma, 0).astype(np.uint8), (white_fg // 2).astype(np.uint8))
    else:
        fg = white_fg
    return cv2.resize(fg, (32, 16), interpolation=cv2.INTER_AREA).astype(np.float32)


def _compute_surround_luma_thumb(patch_bgr: np.ndarray) -> np.ndarray | None:
    """提取外围背景参考特征（16×8 灰度），用于对火墙/闪电/传送门等外围同变降权。"""
    if patch_bgr is None or patch_bgr.size == 0 or patch_bgr.ndim != 3:
        return None
    gray = cv2.cvtColor(patch_bgr, cv2.COLOR_BGR2GRAY)
    return cv2.resize(gray, (16, 8), interpolation=cv2.INTER_AREA).astype(np.float32)


def _char_edit_distance_bounded(a: str, b: str, limit: int = 4) -> int:
    """有界编辑距离：用于区分真实词条变化与单字 OCR 抖动。"""
    if a == b:
        return 0
    la, lb = len(a), len(b)
    if abs(la - lb) > limit:
        return limit + 1
    prev = list(range(lb + 1))
    for i, ca in enumerate(a, 1):
        curr = [i] + [0] * lb
        row_min = i
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            val = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
            curr[j] = val
            if val < row_min:
                row_min = val
        if row_min > limit:
            return limit + 1
        prev = curr
    return prev[lb]


_CONFIRM_NUM_STRIP_RE = re.compile(r"[+-]?\d+(?:\.\d+)?[%％]?")


def _affix_line_stem(line: str) -> str:
    compact = "".join(str(line or "").split()).casefold()
    return _CONFIRM_NUM_STRIP_RE.sub("#", compact)


def _classify_post_click_effect(
    prev_obs: dict[str, Any] | None,
    cur_obs: dict[str, Any] | None,
    clicked_currency: str,
) -> tuple[str, str]:
    """四态生效确认核心判据：按本轮动作严格校验合法状态转移，绝不凭单帧单数字抖动或漏行直接放行。

    返回 (verdict, detail)：
    - 'confirmed': 确认生效（本轮动作对应的合法状态转移，或多行不同词条模板完整变化）
    - 'ambiguous_jitter': 单帧疑似变化/单数字抖动/漏行/非法跳变，必须经跨两次独立采集稳定复读确认
    - 'unchanged': 同文未变（无法区分未生效，严禁重发，继续观察直至独立安全期限）
    """
    if not isinstance(prev_obs, dict) or not isinstance(cur_obs, dict):
        return "unchanged", "missing_obs"

    action = str(clicked_currency or "").strip().lower()
    prev_rarity = str(prev_obs.get("rarity") or "").strip().lower()
    cur_rarity = str(cur_obs.get("rarity") or "").strip().lower()
    prev_unid = bool(prev_obs.get("unidentified"))
    cur_unid = bool(cur_obs.get("unidentified"))
    prev_corr = bool(prev_obs.get("corrupted"))
    cur_corr = bool(cur_obs.get("corrupted"))

    prev_keys = {str(k).strip().lower() for k in (prev_obs.get("currencyKeys") or []) if k}
    cur_keys = {str(k).strip().lower() for k in (cur_obs.get("currencyKeys") or []) if k}

    prev_lines = ["".join(str(x or "").split()).casefold() for x in (prev_obs.get("affixLines") or []) if "".join(str(x or "").split())]
    cur_lines = ["".join(str(x or "").split()).casefold() for x in (cur_obs.get("affixLines") or []) if "".join(str(x or "").split())]

    # 1. 按本轮动作严格校验合法状态转移（严禁非法换色或无状态转移时仅凭通货槽缺失放行）
    if action == "wisdom":
        if prev_unid and not cur_unid:
            return "confirmed", "identified_transition"
        if not prev_lines and cur_lines and not cur_unid:
            return "confirmed", "identified_affixes_appeared"
        return "unchanged", "wisdom_not_identified"

    if action == "scouring":
        # 重铸石必须把卡片洗成普通白卡（cur_rarity == 'normal'），仍为 rare 只丢 chaos 绝不可确认！
        if cur_rarity == "normal" and not cur_unid and not cur_corr:
            return "confirmed", "scoured_to_normal"
        return "unchanged", "scouring_not_normal"

    if action == "alchemy":
        # 点金石必须把白卡升为稀有黄卡且出现词条或稀有通货
        if cur_rarity == "rare" and (prev_rarity == "normal" or (not prev_lines and cur_lines)):
            return "confirmed", "alchemy_to_rare"
        return "unchanged", "alchemy_not_rare"

    if action == "transmutation":
        if cur_rarity == "magic" and (prev_rarity == "normal" or (not prev_lines and cur_lines)):
            return "confirmed", "transmutation_to_magic"
        return "unchanged", "transmutation_not_magic"

    if action == "regal":
        if cur_rarity == "rare" and prev_rarity == "magic" and not cur_corr:
            return "confirmed", "regal_to_rare"
        return "unchanged", "regal_not_rare"

    if action == "vaal":
        if not prev_corr and cur_corr:
            return "confirmed", "vaal_corrupted"
        return "unchanged", "vaal_not_corrupted"

    if action == "chaos":
        # 混沌石绝不会把稀有黄卡变成蓝卡或白卡！异常换色一律拒作确认
        if cur_rarity and cur_rarity != "rare":
            return "unchanged", f"illegal_chaos_rarity:{cur_rarity}"
        if cur_unid or cur_corr:
            return "unchanged", "illegal_chaos_status"
    elif action in ("alteration", "augmentation"):
        # 改造/增幅绝不会把魔法蓝卡变成黄卡或白卡！
        if cur_rarity and cur_rarity != "magic":
            return "unchanged", f"illegal_{action}_rarity:{cur_rarity}"
        if cur_unid or cur_corr:
            return "unchanged", f"illegal_{action}_status"
    else:
        # 其他通用状态转移（兼容未指定动作的调用方）
        if prev_unid and not cur_unid:
            return "confirmed", "identified_transition"
        if not prev_corr and cur_corr:
            return "confirmed", "corrupted_transition"
        if prev_rarity and cur_rarity and prev_rarity != cur_rarity:
            return "confirmed", f"rarity_transition:{prev_rarity}->{cur_rarity}"

    # 2. 同稀有度洗词（混沌 / 改造 / 增幅）词条与数值比对
    if prev_lines == cur_lines:
        return "unchanged", "same_affix_lines"

    if not prev_lines and cur_lines:
        return "confirmed", "affixes_appeared"

    # 增幅石仅允许词缀增加且不丢失原词缀；行数减少一律视为漏行抖动
    if action == "augmentation":
        if len(cur_lines) <= len(prev_lines):
            return "ambiguous_jitter", "augment_line_not_increased"
        # 新行增幅也需稳定复核或明确多出完整新词
        return "ambiguous_jitter", "augment_line_added_recheck"

    # 行数减少极可能是单帧漏行/遮挡（严禁单帧漏行直接确认放行！）
    if len(cur_lines) < len(prev_lines):
        return "ambiguous_jitter", f"line_count_dropped:{len(prev_lines)}->{len(cur_lines)}"

    prev_stems = [_affix_line_stem(line) for line in (prev_obs.get("affixLines") or []) if "".join(str(line or "").split())]
    cur_stems = [_affix_line_stem(line) for line in (cur_obs.get("affixLines") or []) if "".join(str(line or "").split())]

    # 行数增加（例如混沌 3 行变 5 行）：若保留的旧行模板全部完全不同且 >= 2 条新模板才直接确认，否则需跨帧复核
    if len(cur_lines) > len(prev_lines):
        prev_stem_set = set(prev_stems)
        new_stems = [st for st in cur_stems if st not in prev_stem_set]
        if len(new_stems) >= 2 and len(cur_stems) >= 2 and len(prev_stems) >= 2:
            return "confirmed", "multi_affix_templates_changed"
        return "ambiguous_jitter", f"line_count_increased_recheck:{len(prev_lines)}->{len(cur_lines)}"

    # 行数相同：检查是否仅数字微变/单行变化（例如 20% -> 28% 单数字 OCR 误读），一律要求跨两次独立采集稳定复读确认！
    changed_stems = 0
    total_edit = 0
    for ps, cs, pl, cl in zip(prev_stems, cur_stems, prev_lines, cur_lines):
        if ps != cs:
            changed_stems += 1
        if pl != cl:
            total_edit += _char_edit_distance_bounded(pl, cl, limit=6)

    if len(cur_lines) >= 2 and changed_stems >= 2 and total_edit >= 6:
        return "confirmed", "multi_full_lines_changed"
    # 其余所有单行/同模板数字变化（含 20% -> 28% 误读）均须经过第二次独立采集稳定复读确认！
    return "ambiguous_jitter", f"single_or_numeric_recheck:stems={changed_stems},edit={total_edit}"


_ALLOWED_STEP_ACTIONS = frozenset({"click_currency", "park_cursor", "trigger_body"})


def _is_valid_window_generation(win_gen: Any) -> bool:
    if not isinstance(win_gen, dict) or not win_gen:
        return False
    for key in ("clientLeft", "clientTop", "clientWidth", "clientHeight"):
        val = win_gen.get(key)
        if not isinstance(val, (int, float)) or isinstance(val, bool) or not math.isfinite(float(val)):
            return False
    if int(win_gen["clientWidth"]) <= 0 or int(win_gen["clientHeight"]) <= 0:
        return False
    return True


def _point_in_client_gen(x: int, y: int, win_gen: dict[str, Any]) -> bool:
    left = int(win_gen["clientLeft"])
    top = int(win_gen["clientTop"])
    right = left + int(win_gen["clientWidth"])
    bottom = top + int(win_gen["clientHeight"])
    return left <= int(x) < right and top <= int(y) < bottom


@dataclass(frozen=True)
class ActionStepRequest:
    """单步可取消动作请求协议（与第二批 host.py 专用执行线程协议一一对齐）。"""

    session_id: str
    generation: int
    seq: int
    action_type: str  # 'click_currency' | 'park_cursor' | 'trigger_body'
    target_x: int
    target_y: int
    window_gen: dict[str, Any]
    frame_captured_at: float
    frame_deadline_mono: float
    currency_key: str = ""
    park_x: int | None = None
    park_y: int | None = None
    allowed_bounds: tuple[int, int, int, int] | None = None
    hover_settle_sec: float = MIN_CURRENCY_HOVER_SETTLE_SEC
    click_hold_sec: float = MIN_CURRENCY_CLICK_HOLD_SEC
    post_click_dwell_sec: float = MIN_CURRENCY_POST_CLICK_DWELL_SEC
    nudge_hover: bool = True
    pre_press_verifier: Callable[[], tuple[bool, str, str]] | None = None


@dataclass
class ActionStepReceipt:
    """单步动作执行回执（明确区分未派发/已按下/已释放/已停泊/未知，带单调时间戳与幂等标记）。"""

    seq: int
    state: str = STEP_STATE_NOT_DISPATCHED
    pressed_at: float | None = None
    released_at: float | None = None
    parked_at: float | None = None
    final_cursor: tuple[int, int] | None = None
    error_code: str = ""
    error_message: str = ""
    cancelled: bool = False
    idempotent_replay: bool = False

    @property
    def ok(self) -> bool:
        return self.state in (STEP_STATE_RELEASED, STEP_STATE_PARKED) and not self.error_code and not self.cancelled

    @property
    def dispatched_press(self) -> bool:
        return self.pressed_at is not None or self.state in (
            STEP_STATE_PRESSED,
            STEP_STATE_RELEASED,
        )


def _validate_step_request_contract(req: ActionStepRequest) -> tuple[bool, str, str]:
    """本地与远端执行器共享的严格单步动作契约校验。"""
    if not isinstance(req, ActionStepRequest):
        return False, "invalid_request", "执行请求对象无效"
    if str(req.action_type or "") not in _ALLOWED_STEP_ACTIONS:
        return False, "invalid_action", f"不支持的动作类型：{req.action_type}"
    if not str(req.session_id or "").strip():
        return False, "invalid_request", "缺少会话标识 session_id"
    if int(req.generation) < 1 or int(req.seq) < 1:
        return False, "invalid_request", "会话代际或动作序号必须为正整数"
    if not _is_valid_window_generation(req.window_gen):
        return False, "invalid_window_gen", "缺少有效的窗口客户区代际信息，拒绝执行"
    if not _point_in_client_gen(req.target_x, req.target_y, req.window_gen):
        return False, "target_out_of_bounds", "目标坐标超出当前游戏客户区边界，拒绝执行"
    if req.allowed_bounds is not None:
        ax1, ay1, ax2, ay2 = (int(v) for v in req.allowed_bounds)
        if ax1 > ax2 or ay1 > ay2:
            return False, "target_out_of_bounds", "合法槽位边界上下界无效，拒绝执行"
        if not (ax1 <= int(req.target_x) <= ax2 and ay1 <= int(req.target_y) <= ay2):
            return False, "target_out_of_bounds", "目标坐标超出合法卡片/槽位范围，拒绝执行"
    if req.park_x is not None or req.park_y is not None:
        if req.park_x is None or req.park_y is None or not _point_in_client_gen(req.park_x, req.park_y, req.window_gen):
            return False, "target_out_of_bounds", "停泊坐标超出当前游戏客户区边界，拒绝执行"
    return True, "", ""


def _clamp_bounds_to_client_gen(
    bounds: tuple[int, int, int, int] | None,
    win_gen: dict[str, Any],
) -> tuple[int, int, int, int]:
    cl = int(win_gen["clientLeft"])
    ct = int(win_gen["clientTop"])
    cr = cl + int(win_gen["clientWidth"])
    cb = ct + int(win_gen["clientHeight"])
    if bounds is None:
        return (cl, ct, max(cl, cr - 1), max(ct, cb - 1))
    bx1, by1, bx2, by2 = (int(v) for v in bounds)
    x1 = max(cl, min(cr, bx1))
    y1 = max(ct, min(cb, by1))
    x2 = max(x1, min(cr, bx2))
    y2 = max(y1, min(cb, by2))
    return (x1, y1, x2, y2)


class LocalCancellableStepExecutor:
    """受限本地单步可取消执行器：动作/坐标/代际/单会话/递增序号强校验、取消与 LEFTDOWN 同临界区串行化、已按下必释放。"""

    def __init__(
        self,
        *,
        stop_event: threading.Event,
        cursor_getter: Callable[[], tuple[int, int] | None],
        cursor_setter: Callable[[int, int], bool],
        hover_nudger: Callable[..., Any] | None,
        click_sender: Callable[..., bool],
        guard_checker: Callable[[], tuple[bool, str | None, str | None]],
        move_helper: Callable[[int, int, bool], tuple[bool, str | None, str | None]],
        window_gen_reader: Callable[[], dict[str, Any] | None],
    ):
        self.stop_event = stop_event
        self.cursor_getter = cursor_getter
        self.cursor_setter = cursor_setter
        self.hover_nudger = hover_nudger
        self.click_sender = click_sender
        self.guard_checker = guard_checker
        self.move_helper = move_helper
        self.window_gen_reader = window_gen_reader

        self._lock = threading.Lock()
        self._in_flight = False
        self._button_down = False
        self._cancelled = False
        self._active_session_id: str | None = None
        self._active_generation: int = 0
        self._last_seq: int = 0
        self._receipt_cache: dict[tuple[str, int, int], ActionStepReceipt] = {}

    def cancel(self) -> None:
        """线程安全即时置取消：与实际 LEFTDOWN 按下共享同一临界区，返回后绝不再产生任何新的 LEFTDOWN。"""
        with self._lock:
            self._cancelled = True
        self.stop_event.set()

    def is_cancelled(self) -> bool:
        with self._lock:
            return self._cancelled or self.stop_event.is_set()

    def is_input_idle(self) -> bool:
        """查询执行器是否确认无在途注入且所有按键均已释放（用于 stop_ack 真实释放确认）。"""
        with self._lock:
            return (not self._in_flight) and (not self._button_down)

    def _sleep_guard_phase(self, duration_sec: float) -> tuple[bool, str, str]:
        remaining = max(0.0, float(duration_sec or 0.0))
        while remaining > 0.0:
            if self.is_cancelled():
                return False, "user_stopped", "已手动停止"
            ok_g, g_code, g_msg = self.guard_checker()
            if not ok_g:
                return False, g_code or "focus_lost", g_msg or "执行守卫中断"
            step = min(_CLICK_HOLD_POLL_STEP_SEC, remaining)
            t0 = time.monotonic()
            time.sleep(step)
            elapsed = max(0.0, time.monotonic() - t0)
            remaining -= elapsed if elapsed > 0.0 else step
        if self.is_cancelled():
            return False, "user_stopped", "已手动停止"
        ok_g, g_code, g_msg = self.guard_checker()
        if not ok_g:
            return False, g_code or "focus_lost", g_msg or "执行守卫中断"
        return True, "", ""

    def _validate_request_contract(self, req: ActionStepRequest) -> tuple[bool, str, str]:
        return _validate_step_request_contract(req)

    def execute_step(self, req: ActionStepRequest) -> ActionStepReceipt:
        valid_req, v_code, v_msg = self._validate_request_contract(req)
        if not valid_req:
            return ActionStepReceipt(
                seq=int(getattr(req, "seq", 0) or 0),
                state=STEP_STATE_NOT_DISPATCHED,
                error_code=v_code,
                error_message=v_msg,
            )

        session_id = str(req.session_id).strip()
        gen = int(req.generation)
        seq = int(req.seq)
        cache_key = (session_id, gen, seq)
        with self._lock:
            cached = self._receipt_cache.get(cache_key)
            if cached is not None:
                return ActionStepReceipt(
                    seq=cached.seq,
                    state=cached.state,
                    pressed_at=cached.pressed_at,
                    released_at=cached.released_at,
                    parked_at=cached.parked_at,
                    final_cursor=cached.final_cursor,
                    error_code=cached.error_code,
                    error_message=cached.error_message,
                    cancelled=cached.cancelled,
                    idempotent_replay=True,
                )
            if self._active_session_id is not None and self._active_session_id != session_id:
                return ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_NOT_DISPATCHED,
                    error_code="session_mismatch",
                    error_message="执行器仅允许单活跃会话，拒绝串会话请求",
                )
            if self._active_session_id is not None:
                if gen < self._active_generation or (gen == self._active_generation and seq <= self._last_seq):
                    return ActionStepReceipt(
                        seq=seq,
                        state=STEP_STATE_NOT_DISPATCHED,
                        error_code="seq_out_of_order",
                        error_message="动作代际或序号非严格递增，拒绝乱序请求",
                    )
            if self._in_flight:
                return ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_NOT_DISPATCHED,
                    error_code="step_in_flight",
                    error_message="存在未完成的在途输入动作，拒绝并发派发",
                )
            if self._cancelled or self.stop_event.is_set():
                receipt = ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_NOT_DISPATCHED,
                    cancelled=True,
                    error_code="user_stopped",
                    error_message="已手动停止",
                )
                self._receipt_cache[cache_key] = receipt
                return receipt
            self._active_session_id = session_id
            self._active_generation = gen
            self._last_seq = seq
            self._in_flight = True

        receipt = ActionStepReceipt(seq=seq, state=STEP_STATE_NOT_DISPATCHED)
        try:
            # 1. 入场帧硬截止与窗口代际校验
            if time.monotonic() > float(req.frame_deadline_mono):
                receipt.error_code = "frame_expired"
                receipt.error_message = "当前帧已过期，取消派发点击并重新采集"
                return receipt
            live_gen = self.window_gen_reader()
            if live_gen is not None and not _window_generations_equal(live_gen, req.window_gen):
                receipt.error_code = "window_changed"
                receipt.error_message = "游戏窗口位置、尺寸或 DPI 发生变化，已作废在途动作"
                return receipt

            ok_g, g_code, g_msg = self.guard_checker()
            if not ok_g:
                receipt.error_code = g_code or "focus_lost"
                receipt.error_message = g_msg or "安全守卫中止"
                receipt.cancelled = receipt.error_code == "user_stopped"
                return receipt

            # 仅移动停泊动作（park_cursor）
            if req.action_type == "park_cursor":
                moved_ok, m_code, m_msg = self.move_helper(req.target_x, req.target_y, req.nudge_hover)
                if not moved_ok:
                    receipt.error_code = m_code or "runtime_error"
                    receipt.error_message = m_msg or "移动鼠标至停泊点失败"
                    return receipt
                receipt.state = STEP_STATE_PARKED
                receipt.parked_at = time.monotonic()
                receipt.final_cursor = self.cursor_getter()
                return receipt

            # 2. 移入目标坐标并执行悬停落稳（分段监控急停/移鼠/失焦；按实际移位距离强制保护 hover 底线）
            pre_move_cur = self.cursor_getter()
            move_dist_px = (
                math.hypot(int(req.target_x) - int(pre_move_cur[0]), int(req.target_y) - int(pre_move_cur[1]))
                if pre_move_cur is not None
                else float("inf")
            )
            min_hover_sec = (
                MIN_CURRENCY_HOVER_MOVED_SEC
                if move_dist_px > CURRENCY_MOVE_HOVER_DIST_THRESHOLD_PX
                else MIN_CURRENCY_HOVER_STATIONARY_SEC
            )
            effective_hover_sec = min(
                MAX_CURRENCY_HOVER_SETTLE_SEC,
                max(min_hover_sec, float(req.hover_settle_sec or 0.0)),
            )
            has_park = req.park_x is not None and req.park_y is not None
            min_dwell_sec = (
                MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_SEC
                if has_park
                else MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC
            )
            effective_dwell_sec = min(
                MAX_CURRENCY_POST_CLICK_DWELL_SEC,
                max(min_dwell_sec, float(req.post_click_dwell_sec or 0.0)),
            )
            effective_hold_sec = min(
                MAX_CURRENCY_CLICK_HOLD_SEC,
                max(MIN_CURRENCY_CLICK_HOLD_SEC, float(req.click_hold_sec or 0.0)),
            )
            moved_ok, m_code, m_msg = self.move_helper(req.target_x, req.target_y, req.nudge_hover)
            if not moved_ok:
                receipt.error_code = m_code or "runtime_error"
                receipt.error_message = m_msg or "移动鼠标到目标失败，已安全停止"
                return receipt

            ok_h, h_code, h_msg = self._sleep_guard_phase(effective_hover_sec)
            if not ok_h:
                receipt.error_code = h_code
                receipt.error_message = h_msg
                receipt.cancelled = h_code == "user_stopped"
                return receipt

            # 3. 悬停到位后、临按下前全量再验：帧硬截止 + 实时指针/守卫 + 窗口代际 + 实时槽位复验回调
            if time.monotonic() > float(req.frame_deadline_mono):
                receipt.error_code = "frame_expired"
                receipt.error_message = "悬停后当前帧已超硬截止期限，已拒绝点击"
                return receipt

            ok_g_pre, gp_code, gp_msg = self.guard_checker()
            if not ok_g_pre:
                receipt.error_code = gp_code or "focus_lost"
                receipt.error_message = gp_msg or "临按下前安全守卫中止"
                receipt.cancelled = receipt.error_code == "user_stopped"
                return receipt

            if callable(req.pre_press_verifier):
                v_ok, v_code, v_msg = req.pre_press_verifier()
                if not v_ok:
                    receipt.error_code = v_code or "pre_press_verify_failed"
                    receipt.error_message = v_msg or "临按下前复验未通过，已拒绝点击"
                    receipt.cancelled = receipt.error_code == "user_stopped"
                    return receipt

            # 回调完成后再次确认指针未移走、窗口未变、帧未过期
            if time.monotonic() > float(req.frame_deadline_mono):
                receipt.error_code = "frame_expired"
                receipt.error_message = "临按下前帧已超硬截止期限，已拒绝点击"
                return receipt
            ok_g_post_v, gpv_code, gpv_msg = self.guard_checker()
            if not ok_g_post_v:
                receipt.error_code = gpv_code or "focus_lost"
                receipt.error_message = gpv_msg or "临按下前指针或焦点校验未通过，已拒绝点击"
                receipt.cancelled = receipt.error_code == "user_stopped"
                return receipt

            live_gen2 = self.window_gen_reader()
            if live_gen2 is not None and not _window_generations_equal(live_gen2, req.window_gen):
                receipt.error_code = "window_changed"
                receipt.error_message = "临按下前窗口状态变化，已拒绝点击"
                return receipt

            # 4. 原子取消检查 + 实际 LEFTDOWN 按下（同一互斥临界区，确保 cancel() 返回后绝不再产生新 LEFTDOWN；已按下必释放）
            if self.click_sender is _send_left_click:
                api = get_win32_api()
                if api is None:
                    receipt.error_code = "runtime_error"
                    receipt.error_message = "发送鼠标左键点击失败（Win32 API 不可用），已安全停止"
                    return receipt
                hold_sec = effective_hold_sec
                with self._lock:
                    if self._cancelled or self.stop_event.is_set():
                        receipt.cancelled = True
                        receipt.error_code = "user_stopped"
                        receipt.error_message = "已手动停止"
                        return receipt
                    if time.monotonic() > float(req.frame_deadline_mono):
                        receipt.error_code = "frame_expired"
                        receipt.error_message = "临按下前帧已过期，已拒绝点击"
                        return receipt
                    api.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
                    self._button_down = True
                    receipt.state = STEP_STATE_PRESSED
                    receipt.pressed_at = time.monotonic()
                try:
                    _sleep_short_steps(hold_sec, stop_event=self.stop_event)
                finally:
                    api.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
                    with self._lock:
                        self._button_down = False
                    receipt.released_at = time.monotonic()
                receipt.state = STEP_STATE_RELEASED
                # 若已在按下期间取消，只保证释放，不再驻留、不再移回停泊点
                if self.is_cancelled():
                    receipt.cancelled = True
                    receipt.error_code = "user_stopped"
                    receipt.error_message = "已手动停止"
                    receipt.final_cursor = self.cursor_getter()
                    return receipt
                ok_d, d_code, d_msg = self._sleep_guard_phase(effective_dwell_sec)
                if not ok_d:
                    receipt.error_code = d_code
                    receipt.error_message = d_msg
                    receipt.cancelled = d_code == "user_stopped"
                    receipt.final_cursor = self.cursor_getter()
                    return receipt
            else:
                with self._lock:
                    if self._cancelled or self.stop_event.is_set():
                        receipt.cancelled = True
                        receipt.error_code = "user_stopped"
                        receipt.error_message = "已手动停止"
                        return receipt
                    if time.monotonic() > float(req.frame_deadline_mono):
                        receipt.error_code = "frame_expired"
                        receipt.error_message = "临按下前帧已过期，已拒绝点击"
                        return receipt
                    self._button_down = True
                    receipt.state = STEP_STATE_PRESSED
                    receipt.pressed_at = time.monotonic()
                try:
                    click_ok = self.click_sender(effective_hold_sec, effective_dwell_sec)
                finally:
                    with self._lock:
                        self._button_down = False
                    receipt.released_at = time.monotonic()
                if click_ok is False:
                    receipt.error_code = "runtime_error"
                    receipt.error_message = "发送鼠标左键点击失败，已安全停止"
                    return receipt
                receipt.state = STEP_STATE_RELEASED
                ok_g2, g2_code, g2_msg = self.guard_checker()
                if not ok_g2:
                    receipt.error_code = g2_code or "focus_lost"
                    receipt.error_message = g2_msg or "点击后安全守卫中止"
                    receipt.cancelled = receipt.error_code == "user_stopped"
                    receipt.final_cursor = self.cursor_getter()
                    return receipt

            # 5. 若配置了停泊点且未取消，移回停泊点（trigger_body 保留在正文不回移）
            if req.park_x is not None and req.park_y is not None:
                ok_pg, pg_code, pg_msg = self.guard_checker()
                if not ok_pg:
                    receipt.error_code = pg_code or "focus_lost"
                    receipt.error_message = pg_msg or "移回停泊点前安全守卫中止"
                    receipt.cancelled = receipt.error_code == "user_stopped"
                    receipt.final_cursor = self.cursor_getter()
                    return receipt
                moved_park, pk_code, pk_msg = self.move_helper(req.park_x, req.park_y, req.nudge_hover)
                if not moved_park:
                    receipt.error_code = pk_code or "runtime_error"
                    receipt.error_message = pk_msg or "移回停泊点失败"
                    receipt.final_cursor = self.cursor_getter()
                    return receipt
                receipt.state = STEP_STATE_PARKED
                receipt.parked_at = time.monotonic()

            receipt.final_cursor = self.cursor_getter()
            return receipt
        finally:
            with self._lock:
                self._in_flight = False
                self._receipt_cache[cache_key] = receipt
                if len(self._receipt_cache) > 64:
                    oldest_key = next(iter(self._receipt_cache))
                    self._receipt_cache.pop(oldest_key, None)


class RemoteHostStepTransport:
    """经由 stdout/stdin JSON 桥接 Electron 主进程 <-> broker.js <-> host.py 的玩法单步传输层。"""

    def __init__(self, emit_fn: Callable[..., Any], *, run_id: str = ""):
        self._emit = emit_fn
        self._run_id = str(run_id or "")
        self._lock = threading.Lock()
        self._pending_events: dict[str, threading.Event] = {}
        self._pending_receipts: dict[str, dict[str, Any]] = {}
        self._cancel_event = threading.Event()
        self._cancelled = False
        self._disconnected = False
        self._disconnect_reason = ""

    def deliver_receipt(self, step_request_id: str, receipt: dict[str, Any]) -> bool:
        key = str(step_request_id or "")
        if not key or not isinstance(receipt, dict):
            return False
        with self._lock:
            ev = self._pending_events.get(key)
            if ev is None:
                return False
            self._pending_receipts[key] = dict(receipt)
            ev.set()
            return True

    def mark_disconnected(self, reason: str = "高权限输入通道连接已断开") -> None:
        with self._lock:
            self._disconnected = True
            self._disconnect_reason = str(reason or "高权限输入通道连接已断开")
            for key, ev in list(self._pending_events.items()):
                self._pending_receipts.setdefault(
                    key,
                    {
                        "state": STEP_STATE_UNKNOWN,
                        "dispatchedPress": False,
                        "cancelled": True,
                        "errorCode": "HOST_DISCONNECTED",
                        "errorMessage": self._disconnect_reason,
                    },
                )
                ev.set()

    def cancel(self, *, session_id: str = "", generation: int | None = None, reason: str = "cancel") -> None:
        with self._lock:
            self._cancelled = True
            self._cancel_event.set()
        try:
            payload: dict[str, Any] = {
                "sessionId": str(session_id or ""),
                "reason": str(reason or "cancel"),
            }
            if generation is not None and int(generation) >= 1:
                payload["generation"] = int(generation)
            if self._run_id:
                payload["runId"] = self._run_id
            self._emit("mechanic_step_cancel", **payload)
        except Exception:
            pass

    def execute(
        self,
        step_request_id: str,
        wire_request: dict[str, Any],
        *,
        timeout_sec: float = 4.0,
        cancel_grace_sec: float = 0.45,
    ) -> dict[str, Any]:
        key = str(step_request_id or "")
        ev = threading.Event()
        with self._lock:
            if self._disconnected:
                return {
                    "state": STEP_STATE_UNKNOWN,
                    "dispatchedPress": False,
                    "cancelled": True,
                    "errorCode": "HOST_DISCONNECTED",
                    "errorMessage": self._disconnect_reason or "高权限输入通道已断开",
                }
            if self._cancelled or self._cancel_event.is_set():
                return {
                    "state": STEP_STATE_CANCELLED,
                    "dispatchedPress": False,
                    "cancelled": True,
                    "errorCode": "user_stopped",
                    "errorMessage": "已手动停止",
                }
            self._pending_events[key] = ev
        try:
            req_fields: dict[str, Any] = {
                "stepRequestId": key,
                "request": wire_request,
            }
            if self._run_id:
                req_fields["runId"] = self._run_id
            self._emit("mechanic_step_request", **req_fields)

            deadline = time.monotonic() + max(0.05, float(timeout_sec))
            cancelled_sent = False
            while True:
                if ev.is_set():
                    break
                now = time.monotonic()
                if now >= deadline:
                    break
                if self._cancel_event.is_set() and not cancelled_sent:
                    cancelled_sent = True
                    deadline = min(deadline, now + max(0.05, float(cancel_grace_sec)))
                ev.wait(timeout=min(0.02, max(0.001, deadline - now)))

            with self._lock:
                receipt = self._pending_receipts.pop(key, None)
            if receipt is not None:
                return receipt

            # 回执丢失或超时：发撤销通知 Host 并上报 unknown 停机，绝不静默重试！
            self.cancel(
                session_id=str(wire_request.get("sessionId") or ""),
                generation=int(wire_request.get("generation") or 0) or None,
                reason="receipt_timeout" if not cancelled_sent else "cancel_receipt_lost",
            )
            return {
                "state": STEP_STATE_UNKNOWN,
                "dispatchedPress": False,
                "cancelled": bool(cancelled_sent),
                "errorCode": "receipt_lost" if cancelled_sent else "receipt_timeout",
                "errorMessage": "高权限单步回执丢失或超时，结果未知，已安全停机（禁止重试）",
            }
        finally:
            with self._lock:
                self._pending_events.pop(key, None)
                self._pending_receipts.pop(key, None)


class RemoteHostStepExecutor:
    """远端高权限 Host 代理执行器：与 LocalCancellableStepExecutor 严格共享 ActionStepRequest/ActionStepReceipt 契约。

    职责边界：
    - 视觉/OCR 进程保持普通权限，绝不直接向管理员游戏发鼠标点击；
    - 本执行器在派发前执行本地守卫、人工抢鼠基线核对与 pre_press_verifier 实时微块复验，
      再将版本化单步请求经主进程委托给 host.py 专用串行执行线程；
    - 仅传递相对剩余有效期 frameRemainingMs（不跨进程混减时钟），回执返回后校核 finalCursor 并交接移鼠基线；
    - 管道断连、回执丢失、超时均上报 unknown 停机，绝不静默重试、绝不自动切回本地执行。
    """

    def __init__(
        self,
        *,
        stop_event: threading.Event,
        transport: Any,
        cursor_getter: Callable[[], tuple[int, int] | None],
        guard_checker: Callable[[], tuple[bool, str | None, str | None]],
        window_gen_reader: Callable[[], dict[str, Any] | None],
        expected_cursor_getter: Callable[[], tuple[int, int] | None],
        expected_cursor_setter: Callable[[tuple[int, int] | None], None],
        stop_on_mouse_move: bool = True,
        mouse_move_threshold_px: float = 28.0,
        receipt_timeout_margin_sec: float = 1.5,
    ):
        self.stop_event = stop_event
        self.transport = transport
        self.cursor_getter = cursor_getter
        self.guard_checker = guard_checker
        self.window_gen_reader = window_gen_reader
        self.expected_cursor_getter = expected_cursor_getter
        self.expected_cursor_setter = expected_cursor_setter
        self.stop_on_mouse_move = bool(stop_on_mouse_move)
        self.mouse_move_threshold_px = max(12.0, min(200.0, float(mouse_move_threshold_px)))
        self.receipt_timeout_margin_sec = max(0.2, float(receipt_timeout_margin_sec))

        self._lock = threading.Lock()
        self._in_flight = False
        self._cancelled = False
        self._active_session_id: str | None = None
        self._active_generation: int = 0
        self._last_seq: int = 0
        self._receipt_cache: dict[tuple[str, int, int], ActionStepReceipt] = {}

    def cancel(self) -> None:
        with self._lock:
            self._cancelled = True
            sid = self._active_session_id or ""
            gen = self._active_generation if self._active_generation >= 1 else None
        self.stop_event.set()
        if self.transport is not None and hasattr(self.transport, "cancel"):
            try:
                self.transport.cancel(session_id=sid, generation=gen, reason="user_stopped")
            except Exception:
                pass

    def is_cancelled(self) -> bool:
        with self._lock:
            return self._cancelled or self.stop_event.is_set()

    def is_input_idle(self) -> bool:
        with self._lock:
            return not self._in_flight

    def execute_step(self, req: ActionStepRequest) -> ActionStepReceipt:
        valid_req, v_code, v_msg = _validate_step_request_contract(req)
        if not valid_req:
            return ActionStepReceipt(
                seq=int(getattr(req, "seq", 0) or 0),
                state=STEP_STATE_NOT_DISPATCHED,
                error_code=v_code,
                error_message=v_msg,
            )

        session_id = str(req.session_id).strip()
        gen = int(req.generation)
        seq = int(req.seq)
        cache_key = (session_id, gen, seq)

        with self._lock:
            cached = self._receipt_cache.get(cache_key)
            if cached is not None:
                return ActionStepReceipt(
                    seq=cached.seq,
                    state=cached.state,
                    pressed_at=cached.pressed_at,
                    released_at=cached.released_at,
                    parked_at=cached.parked_at,
                    final_cursor=cached.final_cursor,
                    error_code=cached.error_code,
                    error_message=cached.error_message,
                    cancelled=cached.cancelled,
                    idempotent_replay=True,
                )
            if self._active_session_id is not None and self._active_session_id != session_id:
                return ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_NOT_DISPATCHED,
                    error_code="session_mismatch",
                    error_message="远端执行器仅允许单活跃会话，拒绝串会话请求",
                )
            if self._active_session_id is not None:
                if gen < self._active_generation or (gen == self._active_generation and seq <= self._last_seq):
                    return ActionStepReceipt(
                        seq=seq,
                        state=STEP_STATE_NOT_DISPATCHED,
                        error_code="seq_out_of_order",
                        error_message="动作代际或序号非严格递增，拒绝乱序请求",
                    )
            if self._in_flight:
                return ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_NOT_DISPATCHED,
                    error_code="step_in_flight",
                    error_message="存在未完成的远端在途动作，拒绝并发派发",
                )
            if self._cancelled or self.stop_event.is_set():
                receipt = ActionStepReceipt(
                    seq=seq,
                    state=STEP_STATE_CANCELLED,
                    cancelled=True,
                    error_code="user_stopped",
                    error_message="已手动停止",
                )
                self._receipt_cache[cache_key] = receipt
                return receipt
            self._active_session_id = session_id
            self._active_generation = gen
            self._last_seq = seq
            self._in_flight = True

        receipt = ActionStepReceipt(seq=seq, state=STEP_STATE_NOT_DISPATCHED)
        try:
            if time.monotonic() > float(req.frame_deadline_mono):
                receipt.error_code = "frame_expired"
                receipt.error_message = "当前帧已过期，取消派发远端动作并重新采集"
                return receipt

            live_gen = self.window_gen_reader()
            if live_gen is not None and not _window_generations_equal(live_gen, req.window_gen):
                receipt.error_code = "window_changed"
                receipt.error_message = "游戏窗口位置、尺寸或 DPI 发生变化，已作废在途动作"
                return receipt

            ok_g, g_code, g_msg = self.guard_checker()
            if not ok_g:
                receipt.error_code = g_code or "focus_lost"
                receipt.error_message = g_msg or "派发前安全守卫中止"
                receipt.cancelled = receipt.error_code == "user_stopped"
                if receipt.cancelled:
                    receipt.state = STEP_STATE_CANCELLED
                return receipt

            # 远端派发前执行本地实时微块槽位复验（确保最新画面在位且未过期）
            if callable(req.pre_press_verifier):
                v_ok, pv_code, pv_msg = req.pre_press_verifier()
                if not v_ok:
                    receipt.error_code = pv_code or "pre_press_verify_failed"
                    receipt.error_message = pv_msg or "派发前实时槽位复验未通过，已拒绝派发"
                    receipt.cancelled = receipt.error_code == "user_stopped"
                    if receipt.cancelled:
                        receipt.state = STEP_STATE_CANCELLED
                    return receipt

            if self.is_cancelled():
                receipt.state = STEP_STATE_CANCELLED
                receipt.cancelled = True
                receipt.error_code = "user_stopped"
                receipt.error_message = "已手动停止"
                return receipt

            now = time.monotonic()
            frame_remaining_ms = (float(req.frame_deadline_mono) - now) * 1000.0
            if frame_remaining_ms <= 0.0:
                receipt.error_code = "frame_expired"
                receipt.error_message = "复验后当前帧已超硬截止期限，已拒绝派发"
                return receipt

            ok_g2, g2_code, g2_msg = self.guard_checker()
            if not ok_g2:
                receipt.error_code = g2_code or "focus_lost"
                receipt.error_message = g2_msg or "复验后安全守卫中止"
                receipt.cancelled = receipt.error_code == "user_stopped"
                if receipt.cancelled:
                    receipt.state = STEP_STATE_CANCELLED
                return receipt

            wgen = req.window_gen
            hwnd = int(wgen.get("hwnd") or 0)
            pid = int(wgen.get("pid") or 0)
            dpi = int(wgen.get("dpi") or 0)
            if hwnd <= 0 or pid <= 0 or dpi <= 0:
                receipt.error_code = "invalid_window_gen"
                receipt.error_message = "窗口代际缺少有效的 HWND/PID/DPI，拒绝派发至高权限 Host"
                return receipt

            clamped_bounds = _clamp_bounds_to_client_gen(req.allowed_bounds, wgen)
            if not (
                clamped_bounds[0] <= int(req.target_x) <= clamped_bounds[2]
                and clamped_bounds[1] <= int(req.target_y) <= clamped_bounds[3]
            ):
                receipt.error_code = "target_out_of_bounds"
                receipt.error_message = "目标坐标超出裁剪后的合法槽位边界，拒绝派发"
                return receipt

            expected_cur = self.expected_cursor_getter()
            pre_move_cur = self.cursor_getter() or expected_cur
            move_dist_px = (
                math.hypot(int(req.target_x) - int(pre_move_cur[0]), int(req.target_y) - int(pre_move_cur[1]))
                if pre_move_cur is not None
                else float("inf")
            )
            min_hover_ms = (
                MIN_CURRENCY_HOVER_MOVED_MS
                if move_dist_px > CURRENCY_MOVE_HOVER_DIST_THRESHOLD_PX
                else MIN_CURRENCY_HOVER_STATIONARY_MS
            )
            has_park = req.action_type == "click_currency" and req.park_x is not None and req.park_y is not None
            min_dwell_ms = (
                MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_MS
                if has_park
                else MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_MS
            )
            hover_ms = (
                min(MAX_CURRENCY_HOVER_SETTLE_MS, max(min_hover_ms, float(req.hover_settle_sec) * 1000.0))
                if req.action_type in ("click_currency", "trigger_body")
                else 0.0
            )
            hold_ms = (
                min(MAX_CURRENCY_CLICK_HOLD_MS, max(MIN_CURRENCY_CLICK_HOLD_MS, float(req.click_hold_sec) * 1000.0))
                if req.action_type in ("click_currency", "trigger_body")
                else 0.0
            )
            dwell_ms = (
                min(MAX_CURRENCY_POST_CLICK_DWELL_MS, max(min_dwell_ms, float(req.post_click_dwell_sec) * 1000.0))
                if req.action_type in ("click_currency", "trigger_body")
                else 0.0
            )
            raw_created = wgen.get("processCreatedAt")
            try:
                created_int = (
                    int(raw_created)
                    if (raw_created is not None and not isinstance(raw_created, bool))
                    else 0
                )
            except (TypeError, ValueError):
                created_int = 0
            has_created = created_int > 0
            wire_request = {
                "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                "sessionId": session_id,
                "generation": gen,
                "seq": seq,
                "action": req.action_type,
                "currencyKey": str(req.currency_key or ""),
                "target": {"x": int(req.target_x), "y": int(req.target_y)},
                "park": (
                    {"x": int(req.park_x), "y": int(req.park_y)}
                    if (req.action_type == "click_currency" and req.park_x is not None and req.park_y is not None)
                    else None
                ),
                "allowedBounds": [int(v) for v in clamped_bounds],
                "windowGen": {
                    "hwnd": hwnd,
                    "pid": pid,
                    # Win32 FILETIME 为 64 位 100ns 时间戳（~1.34e17 > JS Number.MAX_SAFE_INTEGER 9.007e15），
                    # 经 Electron/Node JSON.parse 透传数字会丢失低位精度导致 host.py 误报进程创建时间不匹配，必须以十进制字符串无损传输。
                    "processCreatedAt": str(created_int) if has_created else None,
                    "processCreatedAtAvailable": has_created,
                    "clientRect": {
                        "left": int(wgen["clientLeft"]),
                        "top": int(wgen["clientTop"]),
                        "width": int(wgen["clientWidth"]),
                        "height": int(wgen["clientHeight"]),
                    },
                    "dpi": dpi,
                },
                "frameRemainingMs": round(min(5000.0, frame_remaining_ms), 2),
                "timing": {
                    "hoverSettleMs": round(hover_ms, 2),
                    "clickHoldMs": round(hold_ms, 2),
                    "postClickDwellMs": round(dwell_ms, 2),
                },
                "stopOnMouseMove": bool(self.stop_on_mouse_move),
                "mouseMoveThresholdPx": float(self.mouse_move_threshold_px),
                "expectedCursor": (
                    {"x": int(expected_cur[0]), "y": int(expected_cur[1])}
                    if expected_cur is not None
                    else None
                ),
                "nudgeHover": bool(req.nudge_hover),
            }

            with self._lock:
                if self._cancelled or self.stop_event.is_set():
                    receipt.state = STEP_STATE_CANCELLED
                    receipt.cancelled = True
                    receipt.error_code = "user_stopped"
                    receipt.error_message = "已手动停止"
                    return receipt

            dispatch_mono = time.monotonic()
            step_req_id = str(uuid.uuid4())
            timeout_sec = max(
                1.0,
                (frame_remaining_ms + hover_ms + hold_ms + dwell_ms) / 1000.0 + self.receipt_timeout_margin_sec,
            )
            raw_resp = self.transport.execute(step_req_id, wire_request, timeout_sec=timeout_sec)
            if not isinstance(raw_resp, dict):
                receipt.state = STEP_STATE_UNKNOWN
                receipt.error_code = "result_unknown"
                receipt.error_message = "高权限单步回执为空，结果未知，已安全停机（禁止重试）"
                return receipt

            raw_state = str(raw_resp.get("state") or STEP_STATE_UNKNOWN)
            receipt.state = raw_state
            receipt.cancelled = bool(raw_resp.get("cancelled"))
            receipt.idempotent_replay = bool(raw_resp.get("idempotentReplay"))
            receipt.error_code = str(raw_resp.get("errorCode") or "")
            receipt.error_message = str(raw_resp.get("errorMessage") or "")

            # 仅以本进程单调时钟 + Host 相对耗时换算时间戳，绝不跨进程混减绝对时间戳！
            if isinstance(raw_resp.get("pressedOffsetMs"), (int, float)):
                receipt.pressed_at = dispatch_mono + max(0.0, float(raw_resp["pressedOffsetMs"])) / 1000.0
            elif bool(raw_resp.get("dispatchedPress")) or raw_state in (STEP_STATE_PRESSED, STEP_STATE_RELEASED):
                receipt.pressed_at = dispatch_mono
            if isinstance(raw_resp.get("releasedOffsetMs"), (int, float)):
                receipt.released_at = dispatch_mono + max(0.0, float(raw_resp["releasedOffsetMs"])) / 1000.0
            if isinstance(raw_resp.get("parkedOffsetMs"), (int, float)):
                receipt.parked_at = dispatch_mono + max(0.0, float(raw_resp["parkedOffsetMs"])) / 1000.0

            raw_final_cur = raw_resp.get("finalCursor")
            if isinstance(raw_final_cur, dict) and "x" in raw_final_cur and "y" in raw_final_cur:
                try:
                    receipt.final_cursor = (int(raw_final_cur["x"]), int(raw_final_cur["y"]))
                except (TypeError, ValueError):
                    receipt.final_cursor = None

            if raw_state == STEP_STATE_UNKNOWN:
                if not receipt.error_code:
                    receipt.error_code = "result_unknown"
                if not receipt.error_message:
                    receipt.error_message = "高权限输入结果未知，已安全停机（禁止重试）"
                return receipt

            # 完成回执交接校核：校验交接间隙未发生人工抢鼠，并以实际落点刷新下一轮移鼠基准（避免 DPI/微偏累计误报）
            if receipt.ok:
                expected_final = (
                    (int(req.park_x), int(req.park_y))
                    if (receipt.state == STEP_STATE_PARKED and req.park_x is not None and req.park_y is not None)
                    else (int(req.target_x), int(req.target_y))
                )
                handover_anchor = receipt.final_cursor or expected_final
                if self.stop_on_mouse_move:
                    if receipt.final_cursor is None:
                        receipt.error_code = "cursor_read_failed"
                        receipt.error_message = "高权限回执缺少最终鼠标坐标，无法完成交接校核，已安全停止"
                        return receipt
                    if (
                        math.hypot(
                            receipt.final_cursor[0] - expected_final[0],
                            receipt.final_cursor[1] - expected_final[1],
                        )
                        > self.mouse_move_threshold_px
                    ):
                        receipt.error_code = "mouse_moved"
                        receipt.error_message = "高权限回执最终坐标偏离预期（人工抢鼠），已自动停止"
                        return receipt
                    live_cur = self.cursor_getter()
                    if live_cur is None:
                        receipt.error_code = "cursor_read_failed"
                        receipt.error_message = "回执交接后本端读取鼠标位置失败（GetCursorPos 失败），已安全停止"
                        return receipt
                    if (
                        math.hypot(
                            live_cur[0] - receipt.final_cursor[0],
                            live_cur[1] - receipt.final_cursor[1],
                        )
                        > self.mouse_move_threshold_px
                    ):
                        receipt.error_code = "mouse_moved"
                        receipt.error_message = "回执交接间隙检测到人工移动鼠标，已自动停止"
                        return receipt
                    handover_anchor = live_cur
                # 以程序自身移鼠后的实际落点刷新基准点，杜绝后续等待间隙因 4K DPI 偏差误报 mouse_moved
                self.expected_cursor_setter(handover_anchor)
            return receipt
        finally:
            with self._lock:
                self._in_flight = False
                self._receipt_cache[cache_key] = receipt
                if len(self._receipt_cache) > 64:
                    oldest_key = next(iter(self._receipt_cache))
                    self._receipt_cache.pop(oldest_key, None)


class AdaptiveSteadyPacer:
    """自适应匀速节拍器（按上次按下 -> 下次按下定义一拍，永不追拍，命中/急停 0ms 跳过补时）。"""

    def __init__(
        self,
        *,
        enabled: bool = True,
        initial_beat_ms: float = DEFAULT_PACER_INITIAL_BEAT_MS,
        min_beat_ms: float = DEFAULT_PACER_MIN_BEAT_MS,
        max_beat_ms: float = DEFAULT_PACER_MAX_BEAT_MS,
        schedule_margin_ms: float = DEFAULT_PACER_SCHEDULE_MARGIN_MS,
        window_size: int = DEFAULT_PACER_WINDOW_SIZE,
    ):
        self.enabled = bool(enabled)
        self.min_beat_ms = max(140.0, float(min_beat_ms))
        self.max_beat_ms = max(self.min_beat_ms + 60.0, float(max_beat_ms))
        self.schedule_margin_ms = max(5.0, float(schedule_margin_ms))
        self.window_size = max(4, int(window_size))
        self._phase_targets: dict[str, float] = {}
        self._phase_samples: dict[str, list[float]] = {}
        self._phase_slow_streak: dict[str, int] = {}
        self._phase_fast_streak: dict[str, int] = {}
        self._phase_slow_buf: dict[str, list[float]] = {}
        self._phase_fast_buf: dict[str, list[float]] = {}
        self.initial_beat_ms = min(self.max_beat_ms, max(self.min_beat_ms, float(initial_beat_ms)))
        self.last_pressed_at: float | None = None
        self.last_measured_beat_ms: float = 0.0
        self.active_target_beat_ms: float = self.initial_beat_ms if self.enabled else 0.0
        self.beat_intervals_ms: list[float] = []

    def _clamp_target(self, val: float) -> float:
        return min(self.max_beat_ms, max(self.min_beat_ms, float(val)))

    def get_target_beat_ms(self, phase: str = "default") -> float:
        if not self.enabled:
            return 0.0
        return float(self._phase_targets.get(phase, self.initial_beat_ms))

    def record_press(self, pressed_at: float) -> float | None:
        """按实际按下时刻重新定基准并记录实测拍间隔（绝不追拍）。"""
        interval_ms: float | None = None
        if self.last_pressed_at is not None and pressed_at >= self.last_pressed_at:
            interval_ms = (pressed_at - self.last_pressed_at) * 1000.0
            self.last_measured_beat_ms = round(interval_ms, 1)
            self.beat_intervals_ms.append(interval_ms)
            if len(self.beat_intervals_ms) > 64:
                self.beat_intervals_ms.pop(0)
        self.last_pressed_at = float(pressed_at)
        return interval_ms

    def observe_valid_work(
        self,
        *,
        work_ms: float,
        phase: str = "default",
        is_first_frame: bool = False,
        had_timeout: bool = False,
        had_rescan: bool = False,
        had_det_fallback: bool = False,
        had_backoff: bool = False,
    ) -> float:
        """仅采样有效非异常样本（扣除主动补时、包含下一次悬停准备成本），更新目标节拍。"""
        cur_target = self._phase_targets.get(phase, self.initial_beat_ms)
        if not self.enabled:
            self.active_target_beat_ms = 0.0
            return 0.0
        if is_first_frame or had_timeout or had_rescan or had_det_fallback or had_backoff:
            self.active_target_beat_ms = cur_target
            return cur_target
        if not math.isfinite(work_ms) or work_ms <= 0.0:
            self.active_target_beat_ms = cur_target
            return cur_target

        desired = self._clamp_target(work_ms + self.schedule_margin_ms)
        samples = self._phase_samples.setdefault(phase, [])

        # 检测连续 3 次变慢 -> 按最近 3 次中位平滑重置；孤立慢帧仅延后当前拍，不污染窗口
        if desired > cur_target + 25.0 and len(samples) >= 3:
            slow_buf = self._phase_slow_buf.setdefault(phase, [])
            slow_buf.append(desired)
            self._phase_slow_streak[phase] = len(slow_buf)
            self._phase_fast_streak[phase] = 0
            self._phase_fast_buf[phase] = []
            if len(slow_buf) >= 3:
                new_target = self._clamp_target(float(np.median(slow_buf[-3:])))
                self._phase_targets[phase] = new_target
                self._phase_samples[phase] = list(slow_buf[-3:])
                self._phase_slow_buf[phase] = []
                self._phase_slow_streak[phase] = 0
                self.active_target_beat_ms = new_target
                return new_target
            self.active_target_beat_ms = cur_target
            return cur_target

        self._phase_slow_streak[phase] = 0
        self._phase_slow_buf[phase] = []

        # 检测连续 3 次恢复变快 -> 快速下调目标节拍
        if desired < cur_target - 25.0 and len(samples) >= 3:
            fast_buf = self._phase_fast_buf.setdefault(phase, [])
            fast_buf.append(desired)
            self._phase_fast_streak[phase] = len(fast_buf)
            if len(fast_buf) >= 3:
                new_target = self._clamp_target(float(np.median(fast_buf[-3:])))
                self._phase_targets[phase] = new_target
                self._phase_samples[phase] = list(fast_buf[-3:])
                self._phase_fast_buf[phase] = []
                self._phase_fast_streak[phase] = 0
                self.active_target_beat_ms = new_target
                return new_target
        else:
            self._phase_fast_streak[phase] = 0
            self._phase_fast_buf[phase] = []

        samples.append(desired)
        if len(samples) > self.window_size:
            samples.pop(0)
        p75 = float(np.percentile(samples, 75))
        cand_target = self._clamp_target(p75)
        # 常规稳态单轮缓步限幅 ±15ms，保持丝滑匀速
        if len(samples) >= 2:
            delta = max(-15.0, min(15.0, cand_target - cur_target))
            next_target = self._clamp_target(cur_target + delta)
        else:
            next_target = cand_target
        self._phase_targets[phase] = next_target
        self.active_target_beat_ms = next_target
        return next_target

    def compute_pad_wait_sec(
        self,
        *,
        now: float,
        next_hover_prep_sec: float,
        phase: str = "default",
    ) -> float:
        """计算到下一拍按下前的可中断补时秒数（提前排程下一次悬停准备，超期返回 0.0 永不追拍）。"""
        if not self.enabled or self.last_pressed_at is None:
            return 0.0
        target_sec = self.get_target_beat_ms(phase) / 1000.0
        # 下次按下时刻 = now + pad + next_hover_prep_sec >= last_pressed_at + target_sec
        desired_dispatch_at = self.last_pressed_at + target_sec - max(0.0, float(next_hover_prep_sec))
        remain = desired_dispatch_at - float(now)
        return max(0.0, remain)

    def snapshot(self) -> dict[str, Any]:
        return {
            "pacingMode": "auto" if self.enabled else "manual",
            "targetBeatMs": round(self.active_target_beat_ms, 1) if self.enabled else 0.0,
            "measuredBeatMs": round(self.last_measured_beat_ms, 1),
        }


def _compute_initial_anchor_roi(
    anchor: tuple[float, float] | None,
    win_w: int,
    win_h: int,
) -> tuple[int, int, int, int] | None:
    """首帧无追踪卡片时，基于光标锚点计算高分屏局部初始 ROI（4K 下仅截取约 24% 像素，显著压低首帧 BitBlt 耗时）。"""
    if anchor is None or win_w < 960 or win_h < 600:
        return None
    try:
        ax = float(anchor[0])
        ay = float(anchor[1])
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(ax) and math.isfinite(ay)):
        return None
    if ax < 0.0 or ax > float(win_w) or ay < 0.0 or ay > float(win_h):
        return None

    # 玩家按热键时鼠标常停在卡片下半部、底边或下方通货栏附近；
    # 4K 下 5~6 词满词长卡高度可达 0.26~0.32H，up_h=0.38H 确保鼠标在通货栏也能完整包住整张卡片不裁顶回退全图！
    half_w = max(280, int(round(win_w * 0.23)))
    up_h = max(320, int(round(win_h * 0.38)))
    dn_h = max(280, int(round(win_h * 0.26)))

    rx1 = (max(0, int(round(ax - half_w))) // 4) * 4
    ry1 = (max(0, int(round(ay - up_h))) // 4) * 4
    rx2 = min(win_w, ((int(round(ax + half_w)) + 3) // 4) * 4)
    ry2 = min(win_h, ((int(round(ay + dn_h)) + 3) // 4) * 4)
    rw = rx2 - rx1
    rh = ry2 - ry1
    if rw < 320 or rh < 260:
        return None
    if rw * rh >= int(win_w * win_h * 0.72):
        return None
    return rx1, ry1, rw, rh


def _compute_tracking_roi(
    card_region: dict[str, int] | None,
    win_w: int,
    win_h: int,
) -> tuple[int, int, int, int] | None:
    """基于「卡片底边与下方通货栏固定不动、顶部随词条行数向上伸缩」的真实物理规律计算局部追踪 ROI。"""
    if not card_region or win_w <= 0 or win_h <= 0:
        return None
    card_x = int(card_region.get("x", 0))
    card_y = int(card_region.get("y", 0))
    card_w = max(1, int(card_region.get("width", 0)))
    card_h = max(1, int(card_region.get("height", 0)))
    card_b = card_y + card_h

    # 左右留足窄卡展开成宽词缀长卡的横向空间
    pad_x = max(130, int(card_w * 0.38), int(win_w * 0.065))
    # 角色站立洗词期间卡片底边 card_b 与通货栏完全固定不动，词条变多时卡片向上长高：
    # - 上边界以固定底边 card_b 为下锚点向上预留 >= 0.38H（足以容纳 6~8 行满词正文 + 双行稀有标题栏 + 顶部安全边），
    #   且始终保证当前 card_y 上方至少留有 0.16H 伸展余量，彻底杜绝短卡洗成长卡时顶部冲出 ROI 被截断！
    # - 下边界紧致包住固定通货栏（0.092H）及安全边（0.135H），无需向下过度扩张。
    up_from_bottom = max(card_h + max(160, int(round(win_h * 0.16))), int(round(win_h * 0.38)))
    pad_bottom = max(140, int(round(win_h * 0.135)))

    rx1 = (max(0, card_x - pad_x) // 4) * 4
    ry1 = (max(0, card_b - up_from_bottom) // 4) * 4
    rx2 = min(win_w, ((card_x + card_w + pad_x + 3) // 4) * 4)
    ry2 = min(win_h, ((card_b + pad_bottom + 3) // 4) * 4)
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


def _validate_currency_click_target(
    target: dict[str, Any] | None,
    card_region: dict[str, int] | None,
    *,
    win_w: int,
    win_h: int,
    currency_key: str = "",
    tray_count: int = 0,
    slot_key: Any = None,
    locked_icon_size: int | None = None,
    locked_card_cx: float | None = None,
    locked_currency_dx: dict[Any, float] | None = None,
    locked_slot_x: float | None = None,
    locked_slot_verified: bool = False,
    locked_slot_reverify_failed: bool = False,
    locked_tray_dy: float | None = None,
    locked_card_bottom: float | None = None,
    locked_tray_y: float | None = None,
) -> tuple[bool, str]:
    """校验待点击通货坐标的绝对几何合法性与跨帧刚性一致性，杜绝点进卡片正文或下方 3D 玩法实体误开玩法。"""
    if not isinstance(target, dict) or not isinstance(card_region, dict):
        return False, "missing_target_or_card"
    center = target.get("center")
    if not isinstance(center, dict):
        return False, "missing_center"
    try:
        cx = float(center["x"])
        cy = float(center["y"])
        card_l = float(card_region["x"])
        card_t = float(card_region["y"])
        card_w = float(card_region["width"])
        card_h = float(card_region["height"])
    except (KeyError, TypeError, ValueError):
        return False, "invalid_geometry"
    if card_w <= 0 or card_h <= 0:
        return False, "invalid_card_size"

    card_r = card_l + card_w
    card_b = card_t + card_h
    card_cx = card_l + card_w / 2.0
    reg = target.get("region") if isinstance(target.get("region"), dict) else None
    icon_h = float(
        target.get("iconSize")
        or (reg.get("height") if reg else 0)
        or locked_icon_size
        or max(20, int(round(win_h * 0.0355)))
    )

    # 1. 严禁点击落入卡片标题/正文内部（落入卡片正文将直接开启地图玩法！）
    if cy <= card_b + max(2.0, icon_h * 0.12):
        return False, "click_inside_card_body"
    if reg is not None:
        try:
            reg_top = float(reg["y"])
            if reg_top < card_b - max(8.0, win_h * 0.008):
                return False, "icon_overlaps_card_body"
        except (KeyError, TypeError, ValueError):
            pass

    # 2. 必须位于卡片底边下方合法通货条带内（防止点到下方 3D 玩法实体）
    max_dy = max(56.0, win_h * 0.095)
    dy = cy - card_b
    if dy > max_dy:
        return False, "click_below_tray_band"

    # 3. 必须位于卡片水平宽度的合法通货栏范围内（真实视觉结果均携带 region/iconSize，严格校验防横向漂移；
    #    仅对窄于 5 槽居中通货栏固定物理半宽的卡片按缺口定向补偿，正常/宽卡保持紧凑容差防双卡紧邻串槽；兼容无 region/iconSize 的纯逻辑单测替身）
    has_visual_box = reg is not None or target.get("iconSize") is not None
    if has_visual_box:
        pad_x = max(24.0, icon_h * 0.45, min(icon_h * 0.95, max(0.0, icon_h * 2.95 - card_w / 2.0)))
        if cx < card_l - pad_x or cx > card_r + pad_x:
            return False, "click_outside_card_x"

    # 4. 跨帧刚性一致性校验
    if locked_card_cx is not None:
        max_cx_shift = max(48.0, win_w * 0.05)
        if abs(card_cx - float(locked_card_cx)) > max_cx_shift:
            return False, "card_cx_jump"

    # 4b. 底部与通货栏水平带锚定校验：角色静止洗词期间卡片底边与通货栏 Y 轴恒定不动，
    #     哪怕切换不同通货槽位（如蜕变->改造->富豪），点击 Y 也严禁跳离固定通货栏水平带！
    bottom_stable = (
        locked_card_bottom is None
        or abs(card_b - float(locked_card_bottom)) <= max(18.0, icon_h * 0.50)
    )
    if locked_tray_y is not None:
        if bottom_stable and abs(cy - float(locked_tray_y)) > max(16.0, icon_h * 0.45):
            return False, "tray_y_jump"

    raw_icon_sz = target.get("iconSize") or (reg.get("height") if reg else None)
    if locked_icon_size is not None and raw_icon_sz is not None:
        try:
            sz_val = float(raw_icon_sz)
            if sz_val > 0 and abs(sz_val - float(locked_icon_size)) > max(6.0, float(locked_icon_size) * 0.28):
                return False, "icon_size_mismatch"
        except (TypeError, ValueError):
            pass

    cur_dx = cx - card_cx
    tol_dx = max(28.0, icon_h * 0.90)
    expected_dx = None
    if locked_currency_dx:
        if slot_key is not None:
            expected_dx = locked_currency_dx.get(slot_key)
        if expected_dx is None and currency_key and tray_count > 0:
            expected_dx = locked_currency_dx.get((currency_key, int(tray_count)))

    anchor_abs_x: float | None = None
    if locked_slot_x is not None:
        anchor_abs_x = float(locked_slot_x)
    elif locked_card_cx is not None and expected_dx is not None:
        anchor_abs_x = float(locked_card_cx) + float(expected_dx)

    # 4c. 若已锁定该槽位的固定绝对 X 坐标且卡片底边未动，图标绝对 X 跳变超过 tol_dx 必为真实跳变，严格拦截
    if locked_slot_x is not None and bottom_stable and abs(cx - float(locked_slot_x)) > tol_dx:
        return False, "currency_dx_jump"

    # 4d. 相对卡片中心的 dx 跳变校验：若卡片底边未动、未经历原位复验失败且图标绝对 X 仍紧贴已锁定原位，
    #     说明偏移仅源于卡片词缀宽窄/边框波动（card_cx 在 96px 容差内轻微波动），不得误杀合法点击；
    #     未复验态容差收紧至亚像素阈值（<=max(6, 0.18h)），绝不比已复验态更宽；
    #     一旦原位复验已失败（locked_slot_reverify_failed=True）或图标绝对坐标同步偏离/底边不稳，强制拦截 currency_dx_jump。
    if expected_dx is not None and abs(cur_dx - float(expected_dx)) > tol_dx:
        if locked_slot_reverify_failed:
            return False, "currency_dx_jump"
        abs_anchor_tol = max(6.0, icon_h * 0.20) if locked_slot_verified else max(6.0, icon_h * 0.18)
        anchored_in_place = (
            bottom_stable
            and anchor_abs_x is not None
            and abs(cx - anchor_abs_x) <= abs_anchor_tol
        )
        if not anchored_in_place:
            return False, "currency_dx_jump"

    if target.get("fxMatched") and locked_tray_dy is not None:
        conf = float(target.get("confidence") or 0.0)
        if conf < 0.85 and abs(dy - float(locked_tray_dy)) > max(16.0, icon_h * 0.45):
            return False, "fx_tray_dy_jump"

    return True, "ok"


def _call_analyze_frame(
    frame: np.ndarray,
    *,
    anchor: tuple[float, float] | None = None,
    engine: Any = None,
    include_title_ocr: bool = True,
    fast_skip_body_ocr: bool = False,
    skip_currency_scan: bool = False,
    roi_offset: tuple[int, int] = (0, 0),
    full_frame_size: tuple[int, int] | None = None,
    hint_icon_size: int | None = None,
    prelocated_card: dict[str, Any] | None = None,
    preverified_currencies: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """兼容真实分析函数与测试注入的简版 mock_analyze(frame, anchor=..., engine=...)。"""
    kwargs: dict[str, Any] = {
        "anchor": anchor,
        "engine": engine,
        "include_title_ocr": include_title_ocr,
        "fast_skip_body_ocr": fast_skip_body_ocr,
        "skip_currency_scan": skip_currency_scan,
        "roi_offset": roi_offset,
        "full_frame_size": full_frame_size,
        "hint_icon_size": hint_icon_size,
    }
    if prelocated_card is not None:
        kwargs["prelocated_card"] = prelocated_card
    if preverified_currencies is not None:
        kwargs["preverified_currencies"] = preverified_currencies
    try:
        return analyze_mechanic_frame(frame, **kwargs)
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


GREEN_MASK_STREAK_THRESHOLD = 3
GREEN_MASK_MIN_PIXELS = 80
GREEN_MASK_MAX_EFFECTIVE_AFFIXES = 1


def evaluate_green_mask_streak(
    prev_streak: int,
    obs: dict[str, Any] | None,
    *,
    already_emitted: bool = False,
) -> tuple[int, dict[str, Any] | None]:
    """检测卡片正文是否连续多帧因大量绿色像素被绿血条掩膜抑制而有效词缀极少/为空。"""
    if not isinstance(obs, dict) or not obs.get("found"):
        return prev_streak, None
    if obs.get("unidentified") or obs.get("skippedBodyOcr") or obs.get("rarity") == "normal":
        return 0, None
    suppressed = bool(obs.get("healthbarSuppressed"))
    green_px = int(obs.get("greenBarPixels") or 0)
    affixes = obs.get("affixLines") or []
    effective_count = len([line for line in affixes if str(line or "").strip()])
    if suppressed and green_px >= GREEN_MASK_MIN_PIXELS and effective_count <= GREEN_MASK_MAX_EFFECTIVE_AFFIXES:
        next_streak = prev_streak + 1
        if next_streak >= GREEN_MASK_STREAK_THRESHOLD and not already_emitted:
            return next_streak, {
                "code": "green_color_mask",
                "consecutiveFrames": next_streak,
                "greenPixels": green_px,
                "effectiveAffixCount": effective_count,
                "message": "连续检测到绿色文字特征被血条过滤屏蔽，可能受词缀颜色修改影响。",
            }
        return next_streak, None
    return 0, None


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
    """自动洗词会话，具备完整安全守卫（前台/PoE2/鼠标移动/缺通货/无变化兜底）。"""

    def __init__(
        self,
        config: dict[str, Any],
        *,
        stop_event: threading.Event,
        engine: Any = None,
        emit_fn=emit,
        foreground_reader=foreground_game_client_state,
        poe2_checker=is_poe2_foreground,
        cursor_getter=get_cursor_pos,
        cursor_setter=set_cursor_pos,
        hover_nudger=None,
        click_sender=_send_left_click,
        frame_capturer=capture_region_bgr,
        grabber=None,
        modifier_state_reader=_any_modifier_key_pressed,
        step_executor=None,
        input_mode: str = "",
        remote_step_transport=None,
    ):
        self.config = config or {}
        self.stop_event = stop_event
        self.engine = engine
        self.emit = emit_fn
        self.foreground_reader = foreground_reader
        self.poe2_checker = poe2_checker
        self.cursor_getter = cursor_getter
        self.cursor_setter = cursor_setter
        if hover_nudger is not None:
            self.hover_nudger = hover_nudger
        elif cursor_setter is set_cursor_pos:
            self.hover_nudger = nudge_mouse_hover
        else:
            self.hover_nudger = None
        self.click_sender = click_sender
        self.frame_capturer = frame_capturer
        self.grabber = grabber
        self.modifier_state_reader = modifier_state_reader

        preset = self.config.get("preset") or {}
        self.preset = preset
        self.stop_on_mouse_move = bool(self.config.get("stopOnMouseMove", True))
        self.mouse_move_threshold_px = max(12.0, float(self.config.get("mouseMoveThresholdPx", 28) or 28))
        self.after_click_delay_ms = max(80, min(1500, int(self.config.get("afterClickDelayMs", 150) or 150)))
        self.max_not_found_rounds = max(1, min(10, int(self.config.get("maxNotFoundRounds", 3) or 3)))
        self.max_missing_currency_rounds = max(1, min(10, int(self.config.get("maxMissingCurrencyRounds", 3) or 3)))
        default_missing_retry_ms = max(120, min(200, self.after_click_delay_ms))
        raw_retry_ms = self.config.get("missingCurrencyRetryDelayMs")
        self.missing_currency_retry_delay_ms = (
            max(10, min(1000, int(raw_retry_ms)))
            if raw_retry_ms is not None
            else default_missing_retry_ms
        )
        self.max_stagnant_rounds = max(2, min(10, int(self.config.get("maxStagnantRounds", 4) or 4)))
        raw_rtt_guard_ms = self.config.get("inFlightRttGuardMs")
        default_rtt_guard_ms = 260
        self.in_flight_rtt_guard_ms = (
            max(0, min(2500, int(raw_rtt_guard_ms)))
            if raw_rtt_guard_ms is not None
            else default_rtt_guard_ms
        )
        raw_verify_ms = self.config.get("matchSteadyVerifyMs")
        # 默认命中即刻停手（0ms 冗余复验），彻底消灭动辄 1~2 秒的 verifyMs 黑洞；仅当外部显式配置 >0 时启用轻复核
        self.match_steady_verify_ms = (
            max(0, min(1000, int(raw_verify_ms)))
            if raw_verify_ms is not None
            else 0
        )
        self.play_sound = bool(self.config.get("playSoundOnStop", True))

        def _parse_nonneg_float(raw, default_val):
            if raw is None or (isinstance(raw, str) and not raw.strip()):
                return float(default_val)
            try:
                val = float(raw)
                if not math.isfinite(val):
                    return float(default_val)
                return max(0.0, val)
            except (TypeError, ValueError):
                return float(default_val)

        fixed = self.config.get("fixed_timing") or {}
        op_delay_ms = _parse_nonneg_float(self.config.get("operation_delay_ms"), DEFAULT_CURRENCY_HOVER_SETTLE_MS)
        btn_ms = _parse_nonneg_float(fixed.get("button_hold_ms"), MIN_CURRENCY_CLICK_HOLD_MS)
        rel_ms = _parse_nonneg_float(fixed.get("release_settle_ms"), MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_MS)
        automation_timing_mode = resolve_automation_timing_mode(self.config, default="manual")
        self._is_auto_timing_mode = automation_timing_mode == "auto"
        if self._is_auto_timing_mode:
            self.operation_delay_sec = min(
                MAX_CURRENCY_HOVER_SETTLE_SEC,
                max(MIN_CURRENCY_HOVER_MOVED_SEC, DEFAULT_CURRENCY_HOVER_SETTLE_MS / 1000.0),
            )
            self.button_hold_sec = min(
                MAX_CURRENCY_CLICK_HOLD_SEC,
                max(MIN_CURRENCY_CLICK_HOLD_SEC, btn_ms / 1000.0),
            )
            self.release_settle_sec = min(
                MAX_CURRENCY_POST_CLICK_DWELL_SEC,
                max(MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_SEC, rel_ms / 1000.0),
            )
        else:
            self.operation_delay_sec = min(
                MAX_CURRENCY_HOVER_SETTLE_SEC,
                max(MIN_CURRENCY_HOVER_STATIONARY_SEC, op_delay_ms / 1000.0),
            )
            self.button_hold_sec = min(
                MAX_CURRENCY_CLICK_HOLD_SEC,
                max(MIN_CURRENCY_CLICK_HOLD_SEC, btn_ms / 1000.0),
            )
            self.release_settle_sec = min(
                MAX_CURRENCY_POST_CLICK_DWELL_SEC,
                max(MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC, rel_ms / 1000.0),
            )

        self.expected_cursor: tuple[int, int] | None = None
        self._cursor_read_failed: bool = False
        self._last_click_dispatched: bool = False
        self._last_press_monotonic: float | None = None
        self.explicit_anchor = _parse_explicit_anchor(self.config.get("anchor"))
        self.trigger_source = str(self.config.get("triggerSource") or "").strip().lower()
        self.initial_card_region = self.config.get("cardRegion") if isinstance(self.config.get("cardRegion"), dict) else None
        self.diagnostic_dir = str(self.config.get("diagnosticDir") or "").strip()
        self._mouse_stop_grace_until: float = 0.0
        self._prefetched_roi_frame: dict[str, Any] | None = None
        self._last_wait_detected_repaint: bool = False
        self._last_wait_repaint_mean_diff: float = 0.0
        self._last_wait_timed_out: bool = False
        self.operations = 0
        self.completed_rounds = 0

        # 会话身份、窗口代际、四态生效确认与独立安全期限
        self.session_id = str(self.config.get("sessionId") or uuid.uuid4().hex[:12])
        self.session_generation = int(self.config.get("sessionGeneration") or 1)
        self._step_seq = 0
        self.locked_window_generation: dict[str, Any] | None = None
        self.current_window_generation: dict[str, Any] | None = None
        self.confirm_state: str = CONFIRM_STATE_IDLE
        raw_effect_deadline = self.config.get("effectConfirmDeadlineMs")
        if raw_effect_deadline is not None:
            self.effect_confirm_deadline_ms = max(0, min(6000, int(raw_effect_deadline)))
        else:
            # 独立安全期限（不受成功样本压低）：默认 >= 1200ms 且不低于 in_flight_rtt_guard_ms
            self.effect_confirm_deadline_ms = max(1200, int(self.in_flight_rtt_guard_ms), self.after_click_delay_ms * 4)

        # 默认开启自适应匀速节拍器；高级手动模式保留 afterClickDelayMs 作为刷新观察基准（不叠加固定死等）
        raw_pacing_mode = str(self.config.get("pacingMode") or "auto").strip().lower()
        self.pacing_mode = "manual" if raw_pacing_mode == "manual" else "auto"
        raw_initial_beat = self.config.get("pacerInitialBeatMs")
        initial_beat_ms = float(raw_initial_beat) if raw_initial_beat is not None else DEFAULT_PACER_INITIAL_BEAT_MS
        self.pacer = AdaptiveSteadyPacer(
            enabled=self.pacing_mode == "auto",
            initial_beat_ms=initial_beat_ms,
        )

        self.input_mode = str(input_mode or self.config.get("inputMode") or "local").strip().lower()
        if step_executor is not None:
            self.step_executor = step_executor
        elif self.input_mode == "elevated_host":
            if remote_step_transport is None:
                raise ValueError("elevated_host 模式缺少 remote_step_transport，拒绝回退本地执行器")
            self.step_executor = RemoteHostStepExecutor(
                stop_event=self.stop_event,
                transport=remote_step_transport,
                cursor_getter=self.cursor_getter,
                guard_checker=self._check_click_guards,
                window_gen_reader=lambda: self.current_window_generation,
                expected_cursor_getter=lambda: self.expected_cursor,
                expected_cursor_setter=self._set_expected_cursor_handover,
                stop_on_mouse_move=self.stop_on_mouse_move,
                mouse_move_threshold_px=self.mouse_move_threshold_px,
            )
        else:
            self.step_executor = LocalCancellableStepExecutor(
                stop_event=self.stop_event,
                cursor_getter=self.cursor_getter,
                cursor_setter=self.cursor_setter,
                hover_nudger=self.hover_nudger,
                click_sender=self.click_sender,
                guard_checker=self._check_click_guards,
                move_helper=self._move_cursor_step_checked,
                window_gen_reader=lambda: self.current_window_generation,
            )

    def _set_expected_cursor_handover(self, pos: tuple[int, int] | None) -> None:
        self._mouse_stop_grace_until = 0.0
        self.expected_cursor = (int(pos[0]), int(pos[1])) if pos is not None else None

    def _save_failure_roi_snapshot(
        self,
        frame: np.ndarray | None,
        *,
        stop_code: str,
        roi_offset: tuple[int, int] = (0, 0),
        card_region: dict[str, int] | None = None,
        tray_region: dict[str, int] | None = None,
        anchor: tuple[float, float] | None = None,
        operations: int = 0,
    ) -> str | None:
        """在 card_lost / missing_currency 停机时自动保存裁剪后的失败帧 ROI（限量 20 张、带时间戳、自动清理旧文件）。"""
        if not self.diagnostic_dir or frame is None or frame.size == 0:
            return None
        try:
            out_dir = Path(self.diagnostic_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            fh, fw = frame.shape[:2]
            ox, oy = int(roi_offset[0]), int(roi_offset[1])

            # 计算包含卡片 + 通货托盘 + 周围特效上下文的紧凑 ROI
            boxes: list[tuple[int, int, int, int]] = []
            for reg in (card_region, tray_region):
                if isinstance(reg, dict) and int(reg.get("width", 0)) > 0 and int(reg.get("height", 0)) > 0:
                    lx = int(reg["x"]) - ox
                    ly = int(reg["y"]) - oy
                    boxes.append((lx, ly, lx + int(reg["width"]), ly + int(reg["height"])))
            if boxes:
                pad_x = max(120, int(round(fw * 0.08)))
                pad_top = max(80, int(round(fh * 0.06)))
                pad_bot = max(180, int(round(fh * 0.14)))
                cx1 = max(0, min(b[0] for b in boxes) - pad_x)
                cy1 = max(0, min(b[1] for b in boxes) - pad_top)
                cx2 = min(fw, max(b[2] for b in boxes) + pad_x)
                cy2 = min(fh, max(b[3] for b in boxes) + pad_bot)
            elif anchor is not None:
                ax, ay = int(round(anchor[0])) - ox, int(round(anchor[1])) - oy
                half_w = min(fw // 2, 560)
                half_h = min(fh // 2, 420)
                cx1 = max(0, ax - half_w)
                cy1 = max(0, ay - half_h)
                cx2 = min(fw, ax + half_w)
                cy2 = min(fh, ay + half_h)
            else:
                cx1, cy1, cx2, cy2 = 0, 0, fw, fh

            crop = frame[cy1:cy2, cx1:cx2] if (cx2 - cx1 >= 64 and cy2 - cy1 >= 64) else frame
            ch, cw = crop.shape[:2]
            max_w, max_h = 1280, 960
            if cw > max_w or ch > max_h:
                scale = min(max_w / float(cw), max_h / float(ch))
                crop = cv2.resize(
                    crop,
                    (max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))),
                    interpolation=cv2.INTER_AREA,
                )

            stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
            safe_code = "".join(ch for ch in str(stop_code or "fail") if ch.isalnum() or ch in ("_", "-")) or "fail"
            file_path = out_dir / f"{stamp}_{safe_code}_op{int(operations)}.jpg"
            ok, encoded = cv2.imencode(".jpg", crop, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
            if not ok:
                return None
            file_path.write_bytes(encoded.tobytes())

            # 自动清理超出限量的旧失败快照，默认最多保留最近 20 张
            max_keep = 20
            existing = sorted(
                (p for p in out_dir.glob("*.jpg") if p.is_file()),
                key=lambda p: (p.stat().st_mtime_ns, p.name),
                reverse=True,
            )
            for stale in existing[max_keep:]:
                try:
                    stale.unlink(missing_ok=True)
                except Exception:
                    pass
            return str(file_path)
        except Exception:
            return None

    def _move_cursor_programmatically(self, x: int, y: int, *, nudge_hover: bool = False) -> bool:
        """程序主动移动鼠标：移鼠完成后立即以实际落点刷新最新基准点，杜绝自移鼠误报 mouse_moved。"""
        tx, ty = int(x), int(y)
        prev_cur = self.cursor_getter()
        ok = bool(self.cursor_setter(tx, ty))
        if ok and nudge_hover and callable(self.hover_nudger):
            try:
                self.hover_nudger(tx, ty)
            except TypeError:
                try:
                    self.hover_nudger()
                except Exception:
                    pass
            except Exception:
                pass
        self._mouse_stop_grace_until = 0.0
        if not ok:
            self.expected_cursor = (tx, ty)
            return False
        actual = self.cursor_getter()
        if self.stop_on_mouse_move:
            if actual is None:
                self._cursor_read_failed = True
                self.expected_cursor = (tx, ty)
                return False
            if math.hypot(actual[0] - tx, actual[1] - ty) > self.mouse_move_threshold_px:
                if prev_cur is not None and math.hypot(actual[0] - prev_cur[0], actual[1] - prev_cur[1]) <= 4.0:
                    self.cursor_setter(tx, ty)
                    actual = self.cursor_getter()
                    if actual is None:
                        self._cursor_read_failed = True
                        self.expected_cursor = (tx, ty)
                        return False
                if math.hypot(actual[0] - tx, actual[1] - ty) > self.mouse_move_threshold_px:
                    self.expected_cursor = (tx, ty)
                    return False
        self.expected_cursor = (int(actual[0]), int(actual[1])) if actual is not None else (tx, ty)
        return True

    def _move_cursor_step_checked(
        self, x: int, y: int, nudge_hover: bool = False
    ) -> tuple[bool, str | None, str | None]:
        """带抢鼠/指针读取失败原因区分的移动辅助：仅在移鼠前检查人工移鼠，自移鼠完成后立即以实际落点刷新最新基准点。"""
        tx, ty = int(x), int(y)
        if self._user_moved_mouse():
            if self._cursor_read_failed:
                return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
            return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
        prev_cur = self.cursor_getter()
        ok = bool(self.cursor_setter(tx, ty))
        if ok and nudge_hover and callable(self.hover_nudger):
            try:
                self.hover_nudger(tx, ty)
            except TypeError:
                try:
                    self.hover_nudger()
                except Exception:
                    pass
            except Exception:
                pass
        self._mouse_stop_grace_until = 0.0
        if not ok:
            self.expected_cursor = (tx, ty)
            return False, "runtime_error", "移动鼠标失败，已安全停止"
        actual = self.cursor_getter()
        if self.stop_on_mouse_move:
            if actual is None:
                self._cursor_read_failed = True
                self.expected_cursor = (tx, ty)
                return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
            if math.hypot(actual[0] - tx, actual[1] - ty) > self.mouse_move_threshold_px:
                if prev_cur is not None and math.hypot(actual[0] - prev_cur[0], actual[1] - prev_cur[1]) <= 4.0:
                    self.cursor_setter(tx, ty)
                    actual = self.cursor_getter()
                    if actual is None:
                        self._cursor_read_failed = True
                        self.expected_cursor = (tx, ty)
                        return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                if math.hypot(actual[0] - tx, actual[1] - ty) > self.mouse_move_threshold_px:
                    self.expected_cursor = (tx, ty)
                    return False, "mouse_moved", "检测到手动移动鼠标（抢鼠保护），已自动停止"
        self.expected_cursor = (int(actual[0]), int(actual[1])) if actual is not None else (tx, ty)
        return True, None, None

    def _next_step_seq(self) -> int:
        self._step_seq += 1
        return self._step_seq

    def cancel_active_step(self) -> None:
        """急停/撤销当前在途单步动作，取消生效后零新增按下。"""
        self.step_executor.cancel()

    def _resolve_click_timings(
        self,
        *,
        stagnant_streak: int = 0,
        move_dist_px: float | None = None,
        will_park: bool = True,
    ) -> tuple[float, float, float]:
        """计算单次点击的 (悬停落稳, 按键保持, 释放后驻留) 秒数；按移位距离与是否避让移鼠严格守底线，遇停滞轮次自动保守退避。"""
        level = max(0, min(MAX_STAGNANT_TIMING_BACKOFF_LEVEL, int(stagnant_streak or 0)))
        stationary = move_dist_px is not None and float(move_dist_px) <= CURRENCY_MOVE_HOVER_DIST_THRESHOLD_PX
        min_hover = MIN_CURRENCY_HOVER_STATIONARY_SEC if stationary else MIN_CURRENCY_HOVER_MOVED_SEC
        base_hover = (
            MIN_CURRENCY_HOVER_STATIONARY_SEC
            if (stationary and self._is_auto_timing_mode)
            else float(self.operation_delay_sec)
        )
        hover_settle = min(
            MAX_CURRENCY_HOVER_SETTLE_SEC,
            max(min_hover, base_hover) + level * STAGNANT_HOVER_BACKOFF_STEP_SEC,
        )
        click_hold = min(
            MAX_CURRENCY_CLICK_HOLD_SEC,
            max(MIN_CURRENCY_CLICK_HOLD_SEC, float(self.button_hold_sec)),
        )
        min_dwell = (
            MIN_CURRENCY_POST_CLICK_DWELL_BEFORE_PARK_SEC
            if will_park
            else MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC
        )
        base_dwell = (
            MIN_CURRENCY_POST_CLICK_DWELL_NO_PARK_SEC
            if ((not will_park) and self._is_auto_timing_mode)
            else float(self.release_settle_sec)
        )
        post_click_dwell = min(
            MAX_CURRENCY_POST_CLICK_DWELL_SEC,
            max(min_dwell, base_dwell) + level * STAGNANT_DWELL_BACKOFF_STEP_SEC,
        )
        return hover_settle, click_hold, post_click_dwell

    def _check_click_guards(self) -> tuple[bool, str | None, str | None]:
        """检查急停、手动移鼠（含读取失败）与前台游戏焦点及窗口代际；任一不满足立即返回对应中止码。"""
        if self.stop_event.is_set():
            return False, "user_stopped", "已手动停止"
        if self._user_moved_mouse():
            if self._cursor_read_failed:
                return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
            return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
        ok, _bounds, code, msg = self._check_environment()
        if not ok:
            return False, code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
        return True, None, None

    def _sleep_click_phase(self, duration_sec: float) -> tuple[bool, str | None, str | None]:
        """悬停落稳/释放驻留阶段的可中断短步等待：实时响应急停、移鼠与失焦，不干扰外部对 _interruptible_sleep 的桩钩子。"""
        remaining = max(0.0, float(duration_sec))
        while remaining > 0.0:
            ok_guard, g_code, g_msg = self._check_click_guards()
            if not ok_guard:
                return False, g_code, g_msg
            step = min(_CLICK_HOLD_POLL_STEP_SEC, remaining)
            t0 = time.monotonic()
            time.sleep(step)
            elapsed = max(0.0, time.monotonic() - t0)
            remaining -= elapsed if elapsed > 0.0 else step
        return self._check_click_guards()

    def _dispatch_left_click_with_dwell(
        self,
        click_hold_sec: float,
        post_click_dwell_sec: float,
    ) -> tuple[bool, str | None, str | None]:
        """派发左键点击并在释放后执行可中断驻留（兼容自定义 click_sender 契约）；设置 _last_click_dispatched 标记。"""
        if self.click_sender is _send_left_click:
            click_ok = _send_left_click(
                click_hold_sec,
                post_click_dwell_sec,
                stop_event=self.stop_event,
                skip_release_settle=True,
            )
            if click_ok is False:
                return False, "runtime_error", "发送鼠标左键点击失败，已安全停止"
            self._last_click_dispatched = True
            return self._sleep_click_phase(post_click_dwell_sec)

        click_ok = self.click_sender(click_hold_sec, post_click_dwell_sec)
        if click_ok is False:
            return False, "runtime_error", "发送鼠标左键点击失败，已安全停止"
        self._last_click_dispatched = True
        return self._check_click_guards()

    def _execute_currency_click(
        self,
        click_x: int,
        click_y: int,
        park_x: int,
        park_y: int,
        *,
        stagnant_streak: int = 0,
        currency_key: str = "",
        frame_captured_at: float | None = None,
        frame_ttl_ms: float | None = None,
        pre_press_verifier: Callable[[], tuple[bool, str, str]] | None = None,
        allowed_bounds: tuple[int, int, int, int] | None = None,
    ) -> tuple[bool, str | None, str | None]:
        """经由单步可取消执行接口执行完整安全的通货点击时序（严格原始帧硬截止不续期、临按下前复验、取消优先、必释放）。"""
        self._last_click_dispatched = False
        self._last_press_monotonic = None
        cur_before_click = self.cursor_getter()
        move_dist_px = (
            math.hypot(int(click_x) - int(cur_before_click[0]), int(click_y) - int(cur_before_click[1]))
            if cur_before_click is not None
            else None
        )
        hover_settle_sec, click_hold_sec, post_click_dwell_sec = self._resolve_click_timings(
            stagnant_streak=stagnant_streak,
            move_dist_px=move_dist_px,
            will_park=True,
        )
        now = time.monotonic()
        cap_at = float(frame_captured_at) if frame_captured_at is not None else now
        eff_ttl_ms = (
            float(frame_ttl_ms)
            if frame_ttl_ms is not None
            else (FIRST_CLICK_FRAME_TTL_MS if self.operations == 0 else DEFAULT_FRAME_TTL_MS)
        )
        # 严格保留原始采集帧硬截止 TTL（绝不按 now 取 max 续期陈旧帧！）
        deadline = cap_at + max(0.05, eff_ttl_ms / 1000.0)
        if not self.current_window_generation:
            ok_env, _b_env, env_code, env_msg = self._check_environment()
            if not ok_env:
                return False, env_code or "focus_lost", env_msg or "游戏窗口失去焦点，已自动停止"
        win_gen = dict(self.current_window_generation or {})
        clamped_bounds = (
            _clamp_bounds_to_client_gen(allowed_bounds, win_gen)
            if (allowed_bounds is not None and _is_valid_window_generation(win_gen))
            else allowed_bounds
        )
        req = ActionStepRequest(
            session_id=self.session_id,
            generation=self.session_generation,
            seq=self._next_step_seq(),
            action_type="click_currency",
            currency_key=str(currency_key or ""),
            target_x=int(click_x),
            target_y=int(click_y),
            park_x=int(park_x),
            park_y=int(park_y),
            allowed_bounds=clamped_bounds,
            window_gen=win_gen,
            frame_captured_at=cap_at,
            frame_deadline_mono=deadline,
            hover_settle_sec=hover_settle_sec,
            click_hold_sec=click_hold_sec,
            post_click_dwell_sec=post_click_dwell_sec,
            nudge_hover=True,
            pre_press_verifier=pre_press_verifier,
        )
        receipt = self.step_executor.execute_step(req)
        self._last_click_dispatched = receipt.dispatched_press
        self._last_press_monotonic = receipt.pressed_at
        if receipt.ok:
            return True, None, None
        if receipt.state == STEP_STATE_UNKNOWN:
            return False, "result_unknown", receipt.error_message or "高权限输入结果未知，已安全停机（禁止重试）"
        return False, receipt.error_code or "user_stopped", receipt.error_message or "已停止"

    def _execute_park_cursor(
        self,
        park_x: int,
        park_y: int,
        *,
        frame_captured_at: float | None = None,
        frame_ttl_ms: float = DEFAULT_FRAME_TTL_MS,
    ) -> tuple[bool, str, str]:
        """经由统一单步执行器移开遮挡/停泊鼠标（同时覆盖本地与高权限 Host 路径，绝不绕过执行器直写光标）。"""
        if not self.current_window_generation:
            ok_env, _b_env, env_code, env_msg = self._check_environment()
            if not ok_env:
                return False, env_code or "focus_lost", env_msg or "游戏窗口失去焦点，已自动停止"
        win_gen = dict(self.current_window_generation or {})
        now = time.monotonic()
        cap_at = float(frame_captured_at) if frame_captured_at is not None else now
        deadline = cap_at + max(0.15, float(frame_ttl_ms) / 1000.0)
        allowed_bounds = (
            _clamp_bounds_to_client_gen(None, win_gen)
            if _is_valid_window_generation(win_gen)
            else None
        )
        req = ActionStepRequest(
            session_id=self.session_id,
            generation=self.session_generation,
            seq=self._next_step_seq(),
            action_type="park_cursor",
            target_x=int(park_x),
            target_y=int(park_y),
            park_x=None,
            park_y=None,
            allowed_bounds=allowed_bounds,
            window_gen=win_gen,
            frame_captured_at=cap_at,
            frame_deadline_mono=deadline,
            hover_settle_sec=0.0,
            click_hold_sec=0.0,
            post_click_dwell_sec=0.0,
            nudge_hover=False,
        )
        receipt = self.step_executor.execute_step(req)
        if receipt.ok:
            return True, "", ""
        if receipt.state == STEP_STATE_UNKNOWN:
            return False, "result_unknown", receipt.error_message or "高权限移鼠停泊结果未知，已安全停机"
        return False, receipt.error_code or "runtime_error", receipt.error_message or "移动鼠标至安全停泊点失败，已安全停止"

    def _user_moved_mouse(self) -> bool:
        if not self.stop_on_mouse_move:
            return False
        if self._mouse_stop_grace_until > 0.0:
            if time.monotonic() < self._mouse_stop_grace_until:
                return False
            self._mouse_stop_grace_until = 0.0
            actual_g = self.cursor_getter()
            if actual_g is None:
                self._cursor_read_failed = True
                return True
            self.expected_cursor = actual_g
            return False
        if self.expected_cursor is None:
            return False
        actual = self.cursor_getter()
        if actual is None:
            # GetCursorPos 读取失败一律 fail-closed 停机，绝不视作未移动！
            self._cursor_read_failed = True
            return True
        dist = math.hypot(actual[0] - self.expected_cursor[0], actual[1] - self.expected_cursor[1])
        return dist > self.mouse_move_threshold_px

    def _check_environment(self) -> tuple[bool, dict[str, Any] | None, str | None, str | None]:
        poe2, poe2_title = self.poe2_checker()
        if poe2:
            return False, None, "poe2_blocked", f"检测到 PoE2 窗口（{poe2_title}），玩法洗词仅支持 PoE1，已安全停止"
        fg = self.foreground_reader()
        if isinstance(fg, tuple) and len(fg) >= 6:
            matched, _title, _reason, _pname, bounds, win_gen = fg[:6]
        else:
            matched, _title, _reason, _pname, bounds = fg[:5]
            win_gen = _synthesize_window_generation(bounds) if matched and bounds else None
        if not matched or not bounds:
            return False, None, "focus_lost", "流放之路1游戏窗口未处于前台，已自动停止"
        if win_gen is None:
            win_gen = _synthesize_window_generation(bounds)
        self.current_window_generation = win_gen
        if (
            self.locked_window_generation is not None
            and win_gen is not None
            and not _window_generations_equal(self.locked_window_generation, win_gen)
        ):
            self._prefetched_roi_frame = None
            return False, None, "window_changed", "目标游戏窗口实例、位置、尺寸或 DPI 发生变化，已安全停止"
        return True, bounds, None, None

    def _interruptible_sleep(self, duration_sec: float) -> tuple[bool, str | None, str | None]:
        deadline = time.monotonic() + max(0.0, duration_sec)
        while time.monotonic() < deadline:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                if self._cursor_read_failed:
                    return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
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

    def _wait_modifiers_released(self, max_wait_sec: float = 0.15) -> tuple[bool, str | None, str | None]:
        """首击前毫秒级检查热键修饰键（Alt/Ctrl/Shift）是否已抬起；未按下时 0ms 直接放行，避免组合键点击失效。"""
        reader = self.modifier_state_reader
        if not callable(reader):
            return True, None, None
        try:
            if not reader():
                return True, None, None
        except Exception:
            return True, None, None
        deadline = time.monotonic() + max(0.0, float(max_wait_sec))
        while time.monotonic() < deadline:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                if self._cursor_read_failed:
                    return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            try:
                if not reader():
                    return True, None, None
            except Exception:
                return True, None, None
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.008, remaining))
        return True, None, None

    def _capture_tracked_or_full(
        self,
        bounds: dict[str, int],
        tracked_card_region: dict[str, int] | None,
        grabber=None,
        *,
        initial_anchor: tuple[float, float] | None = None,
    ) -> tuple[np.ndarray, tuple[int, int], tuple[int, int] | None, bool]:
        win_l = int(bounds["left"])
        win_t = int(bounds["top"])
        win_w = max(1, int(bounds["right"]) - win_l)
        win_h = max(1, int(bounds["bottom"]) - win_t)
        roi = _compute_tracking_roi(tracked_card_region, win_w, win_h)
        if roi is None and tracked_card_region is None and initial_anchor is not None:
            roi = _compute_initial_anchor_roi(initial_anchor, win_w, win_h)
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
        skip_full_coverage: bool = False,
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

        if skip_full_coverage:
            full_area = float(max(1, fw * fh))
            cand_rois = [
                roi
                for roi in cand_rois
                if (max(0, roi[2] - roi[0]) * max(0, roi[3] - roi[1])) / full_area < 0.72
            ]
            if not cand_rois:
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
        """以固定 card_bottom 为下锚点截取底对齐固定尺寸监测带（屏蔽托盘与外部地面），同时缓存外围参考带与顶边基准供同变降权。"""
        self._last_probe_surround_thumb: np.ndarray | None = None
        self._last_probe_surround_rect: dict[str, int] | None = None
        self._last_probe_top_thumb: np.ndarray | None = None
        self._last_probe_top_rect: dict[str, int] | None = None
        br = obs.get("bodyRegion")
        if not br or frame is None or frame.size == 0:
            return None, None
        bw = int(br.get("width", 0))
        bh = int(br.get("height", 0))
        if bw < 16 or bh < 12:
            return None, None
        win_h = max(1, int(bounds["bottom"]) - int(bounds["top"]))
        # 底对齐固定尺寸监测带：词缀行数增减时从 card_bottom 向上伸展，固定下锚点截取固定高度避免整框缩放错位
        fixed_band_h = min(bh, max(44, int(round(win_h * 0.14))))
        inset_x = min(max(6, int(round(bw * 0.06))), max(0, (bw - 16) // 2))
        inset_y = min(max(3, int(round(fixed_band_h * 0.05))), max(0, (fixed_band_h - 12) // 2))
        body_bot = int(br["y"]) + bh
        x1 = int(br["x"]) + inset_x
        x2 = int(br["x"]) + bw - inset_x
        y2 = body_bot - inset_y
        y1 = max(int(br["y"]) + inset_y, body_bot - fixed_band_h + inset_y)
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
        # 采集卡片顶边外沿参考带（用于检测火墙/闪电/传送门等外围同变降权与卡片高度变化）
        cr = obs.get("cardRegion") or br
        top_ly2 = max(0, int(cr["y"]) - oy - 2)
        top_ly1 = max(0, top_ly2 - max(18, int(round(win_h * 0.025))))
        if top_ly2 - top_ly1 >= 12 and lx2 - lx1 >= 24:
            sur_patch = frame[top_ly1:top_ly2, lx1:lx2]
            sur_thumb = _compute_surround_luma_thumb(sur_patch)
            if sur_thumb is not None:
                self._last_probe_surround_thumb = sur_thumb
                self._last_probe_surround_rect = {
                    "left": int(bounds["left"]) + ox + lx1,
                    "top": int(bounds["top"]) + oy + top_ly1,
                    "width": lx2 - lx1,
                    "height": top_ly2 - top_ly1,
                }
        return thumb, screen_rect

    def _wait_after_click(
        self,
        *,
        wait_ms: int,
        clicked_currency: str,
        before_thumb: np.ndarray | None,
        repaint_rect: dict[str, int] | None,
        roi_capture_spec: dict[str, Any] | None = None,
        prev_affix_lines: list[str] | None = None,
        body_region: dict[str, int] | None = None,
        engine: Any = None,
        grabber=None,
        card_identity: dict[str, Any] | None = None,
    ) -> tuple[bool, str | None, str | None]:
        """重绘观察探针：仅负责唤醒新鲜帧识别（推进至 SUSPECTED_REPAINT），绝不绕过同文保护或直接当作生效确认。"""
        self._prefetched_roi_frame = None
        self._last_wait_detected_repaint = False
        self._last_wait_repaint_mean_diff = 0.0
        self._last_wait_timed_out = False
        max_sec = max(0.05, wait_ms / 1000.0)
        if (
            before_thumb is None
            or repaint_rect is None
            or "_interruptible_sleep" in self.__dict__
        ):
            return self._interruptible_sleep(max_sec)

        start_t = time.monotonic()
        base_deadline = start_t + max_sec
        ext_max_sec = min(0.280, (wait_ms + 90) / 1000.0) if wait_ms >= 150 else max_sec
        deadline = base_deadline
        is_wisdom = clicked_currency == "wisdom"
        min_wait_ms = 45 if is_wisdom else 18
        base_sec = min(max_sec, min_wait_ms / 1000.0)
        slept_ok, s_code, s_msg = self._interruptible_sleep(base_sec)
        if not slept_ok:
            return False, s_code, s_msg

        use_roi_probe = False
        roi_rect = None
        rel_x1 = rel_y1 = rel_x2 = rel_y2 = 0
        sur_rel_box: tuple[int, int, int, int] | None = None
        roi_offset_spec = (0, 0)
        roi_full_size_spec = (0, 0)
        if (
            not is_wisdom
            and isinstance(roi_capture_spec, dict)
            and isinstance(roi_capture_spec.get("rect"), dict)
        ):
            cand_rect = roi_capture_spec["rect"]
            rx1 = int(repaint_rect["left"]) - int(cand_rect["left"])
            ry1 = int(repaint_rect["top"]) - int(cand_rect["top"])
            rx2 = rx1 + int(repaint_rect["width"])
            ry2 = ry1 + int(repaint_rect["height"])
            if 0 <= rx1 < rx2 <= int(cand_rect["width"]) and 0 <= ry1 < ry2 <= int(cand_rect["height"]):
                use_roi_probe = True
                roi_rect = cand_rect
                rel_x1, rel_y1, rel_x2, rel_y2 = rx1, ry1, rx2, ry2
                roi_offset_spec = tuple(roi_capture_spec["roiOffset"])
                roi_full_size_spec = tuple(roi_capture_spec["fullSize"])
                srect = getattr(self, "_last_probe_surround_rect", None)
                if isinstance(srect, dict):
                    sx1 = int(srect["left"]) - int(cand_rect["left"])
                    sy1 = int(srect["top"]) - int(cand_rect["top"])
                    sx2 = sx1 + int(srect["width"])
                    sy2 = sy1 + int(srect["height"])
                    if 0 <= sx1 < sx2 <= int(cand_rect["width"]) and 0 <= sy1 < sy2 <= int(cand_rect["height"]):
                        sur_rel_box = (sx1, sy1, sx2, sy2)

        before_sur_thumb = getattr(self, "_last_probe_surround_thumb", None)
        got_valid_probe = False
        extended = False
        ocr_probe_done = False
        prev_affix_norm = [str(s or "").strip() for s in (prev_affix_lines or []) if str(s or "").strip()]
        while True:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                if self._cursor_read_failed:
                    return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            ok, _bounds, code, msg = self._check_environment()
            if not ok:
                return False, code, msg
            probe_win_gen = dict(self.current_window_generation or {})

            probe_patch = None
            captured_roi_frame = None
            captured_at = time.monotonic()
            if use_roi_probe and roi_rect is not None:
                captured_roi_frame = self.frame_capturer(roi_rect, grabber=grabber)
                captured_at = time.monotonic()
                if (
                    captured_roi_frame is not None
                    and not _is_black_or_invalid_frame(captured_roi_frame)
                    and captured_roi_frame.shape[0] == roi_rect["height"]
                    and captured_roi_frame.shape[1] == roi_rect["width"]
                ):
                    probe_patch = captured_roi_frame[rel_y1:rel_y2, rel_x1:rel_x2]
                else:
                    captured_roi_frame = None
            else:
                raw_patch = self.frame_capturer(repaint_rect, grabber=grabber)
                captured_at = time.monotonic()
                if (
                    raw_patch is not None
                    and not _is_black_or_invalid_frame(raw_patch)
                    and raw_patch.shape[0] == repaint_rect["height"]
                    and raw_patch.shape[1] == repaint_rect["width"]
                ):
                    probe_patch = raw_patch

            if probe_patch is not None and probe_patch.size > 0:
                got_valid_probe = True
                cur_thumb = _compute_body_repaint_thumb(probe_patch)
                if cur_thumb is not None:
                    abs_diff = np.abs(cur_thumb - before_thumb)
                    mean_diff = float(np.mean(abs_diff))
                    p95_diff = float(np.percentile(abs_diff, 95))
                    row_diff_max = float(np.max(np.mean(abs_diff, axis=1)))
                    # 外围同变降权：若卡片外围背景同步剧烈闪变（火墙/闪电/传送门），抬高唤醒门槛抑制特效假唤醒
                    mean_thr = 3.8
                    row_thr = 11.5
                    p95_thr = 15.0
                    if (
                        before_sur_thumb is not None
                        and captured_roi_frame is not None
                        and sur_rel_box is not None
                    ):
                        sx1, sy1, sx2, sy2 = sur_rel_box
                        cur_sur = _compute_surround_luma_thumb(captured_roi_frame[sy1:sy2, sx1:sx2])
                        if cur_sur is not None:
                            sur_diff = float(np.mean(np.abs(cur_sur - before_sur_thumb)))
                            if sur_diff >= 14.0:
                                mean_thr = 7.2
                                row_thr = 18.0
                                p95_thr = 24.0
                    if mean_diff >= mean_thr or (row_diff_max >= row_thr and p95_diff >= p95_thr):
                        self._last_wait_detected_repaint = True
                        self._last_wait_repaint_mean_diff = mean_diff
                        self.confirm_state = CONFIRM_STATE_SUSPECTED_REPAINT
                        if captured_roi_frame is not None:
                            self._prefetched_roi_frame = {
                                "frame": captured_roi_frame,
                                "roiOffset": roi_offset_spec,
                                "fullSize": roi_full_size_spec,
                                "capturedAt": captured_at,
                                "windowGen": probe_win_gen,
                                "cardIdentity": dict(card_identity) if isinstance(card_identity, dict) else None,
                            }
                            return True, None, None
                        return self._interruptible_sleep(0.015 if is_wisdom else 0.008)

                elapsed_ms = (time.monotonic() - start_t) * 1000.0
                if (
                    not ocr_probe_done
                    and elapsed_ms >= 220.0
                    and engine is not None
                    and body_region is not None
                    and captured_roi_frame is not None
                ):
                    ocr_probe_done = True
                    try:
                        ox_s, oy_s = int(roi_offset_spec[0]), int(roi_offset_spec[1])
                        fh_s = int(roi_full_size_spec[1]) if roi_full_size_spec[1] > 0 else captured_roi_frame.shape[0]
                        bx1 = max(0, int(body_region["x"]) - ox_s)
                        by1 = max(0, int(body_region["y"]) - oy_s)
                        bx2 = min(captured_roi_frame.shape[1], bx1 + int(body_region["width"]))
                        by2 = min(captured_roi_frame.shape[0], by1 + int(body_region["height"]))
                        if bx2 - bx1 >= 32 and by2 - by1 >= 16:
                            quick_lines = quick_ocr_known_body(
                                captured_roi_frame[by1:by2, bx1:bx2],
                                frame_height=fh_s,
                                engine=engine,
                            )
                            if quick_lines is not None:
                                cur_norm = [str(s or "").strip() for s in quick_lines if str(s or "").strip()]
                                text_changed = bool(cur_norm and prev_affix_norm and cur_norm != prev_affix_norm)
                                quick_hit = False
                                if cur_norm:
                                    ev_q = evaluate_affix_rules(cur_norm, self.preset, rarity="rare", unidentified=False)
                                    quick_hit = bool(ev_q.get("satisfied"))
                                if text_changed or quick_hit:
                                    self.confirm_state = CONFIRM_STATE_SUSPECTED_REPAINT
                                    self._prefetched_roi_frame = {
                                        "frame": captured_roi_frame,
                                        "roiOffset": roi_offset_spec,
                                        "fullSize": roi_full_size_spec,
                                        "capturedAt": captured_at,
                                        "windowGen": probe_win_gen,
                                        "cardIdentity": dict(card_identity) if isinstance(card_identity, dict) else None,
                                    }
                                    return True, None, None
                    except Exception:
                        pass

            now = time.monotonic()
            if now >= deadline:
                if not extended and got_valid_probe and ext_max_sec > max_sec:
                    extended = True
                    deadline = start_t + ext_max_sec
                else:
                    self._last_wait_timed_out = True
                    break
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.015, remaining))
        return True, None, None

    def _verify_target_still_present_before_click(
        self,
        *,
        click_abs_x: int,
        click_abs_y: int,
        currency_key: str,
        icon_size: int | None,
        bounds: dict[str, int],
        grabber=None,
        card_bottom: float | None = None,
        card_region: dict[str, int] | None = None,
    ) -> bool:
        """fail-closed 实时微块在位复验（含首击与已锁槽）：强制核实卡底真实边界、通货槽框结构与目标中心，孤立图标必拒。"""
        if not currency_key or not isinstance(bounds, dict):
            return False
        if icon_size is None or int(icon_size) < 16 or card_bottom is None:
            return False
        try:
            win_l = int(bounds["left"])
            win_t = int(bounds["top"])
            win_r = int(bounds["right"])
            win_b = int(bounds["bottom"])
            rel_card_bot = float(card_bottom)
        except (KeyError, TypeError, ValueError):
            return False
        win_h = win_b - win_t
        win_w = win_r - win_l
        if win_h <= 0 or win_w <= 0 or not math.isfinite(rel_card_bot):
            return False

        expected_sz = int(icon_size)
        abs_card_bot = win_t + int(round(rel_card_bot))
        dy_target = float(int(click_abs_y) - abs_card_bot)
        if dy_target <= max(4.0, float(expected_sz) * 0.20) or dy_target > max(68.0, float(win_h) * 0.098):
            return False

        # 以点击目标为中心抓局部微块（宽度 >= 3.3x 图标宽、上沿覆盖卡底之上 >= max(16, 0.55*icon)），
        # 若调用方提供当前卡片几何区域，在窄卡外侧通货槽位（如 5 槽魔法卡最左改造石 / 最右瓦尔宝珠）
        # 将卡底水平边框实测窗口向卡片内部对齐，避免对称裁切近半越出卡片左右边界把卡片外亮地图算入卡底梯度导致误拒；
        # 同时硬性要求卡片内有效底边实测宽度 >= max(64, 2.2*icon)，确保孤立粘贴图标（含单槽框）仍 100% 拒认！
        half_icon = max(36, int(round(expected_sz * 1.05)))
        half_w = max(half_icon, int(round(expected_sz * 1.65)))
        top_pad = max(24, int(round(expected_sz * 0.72)))
        half_h = min(max(half_icon, int(round(dy_target)) + top_pad), max(half_icon, int(round(win_h * 0.14))))
        left = max(win_l, int(click_abs_x) - half_w)
        right = min(win_r, int(click_abs_x) + half_w)
        border_abs_l = left
        border_abs_r = right
        min_border_span = max(64, int(round(expected_sz * 2.2)))
        if isinstance(card_region, dict):
            try:
                c_rel_x = float(card_region["x"])
                c_rel_w = float(card_region["width"])
            except (KeyError, TypeError, ValueError):
                c_rel_x, c_rel_w = 0.0, 0.0
            if math.isfinite(c_rel_x) and math.isfinite(c_rel_w) and c_rel_w > 0:
                abs_card_l = max(win_l, win_l + int(round(c_rel_x)) + 4)
                abs_card_r = min(win_r, win_l + int(round(c_rel_x + c_rel_w)) - 4)
                card_inner_w = abs_card_r - abs_card_l
                if card_inner_w >= min_border_span:
                    desired_span = min(card_inner_w, max(half_w * 2, int(round(expected_sz * 3.3))))
                    b_l = int(click_abs_x) - desired_span // 2
                    b_r = b_l + desired_span
                    if b_l < abs_card_l:
                        b_l = abs_card_l
                        b_r = min(abs_card_r, b_l + desired_span)
                    elif b_r > abs_card_r:
                        b_r = abs_card_r
                        b_l = max(abs_card_l, b_r - desired_span)
                    if b_r - b_l >= min_border_span:
                        border_abs_l = b_l
                        border_abs_r = b_r
                        left = max(win_l, min(int(click_abs_x) - half_icon, border_abs_l))
                        right = min(win_r, max(int(click_abs_x) + half_icon, border_abs_r))
        top = max(win_t, int(click_abs_y) - half_h)
        bottom = min(win_b, int(click_abs_y) + half_h)
        rw = right - left
        rh = bottom - top
        if rw < 32 or rh < 32:
            return False

        strip = self.frame_capturer({"left": left, "top": top, "width": rw, "height": rh}, grabber=grabber)
        # 严格 fail-closed：空帧、黑帧或截屏返回尺寸与请求局部块不符一律返回 False！
        if (
            strip is None
            or not isinstance(strip, np.ndarray)
            or strip.size == 0
            or strip.shape[0] != rh
            or strip.shape[1] != rw
            or _is_black_or_invalid_frame(strip)
        ):
            return False

        # 1. 在实时微块中定位并校验通货图标
        ic_lx1 = max(0, int(click_abs_x) - half_icon - left)
        ic_ly1 = max(0, int(click_abs_y) - half_icon - top)
        ic_lx2 = min(rw, int(click_abs_x) + half_icon - left)
        ic_ly2 = min(rh, int(click_abs_y) + half_icon - top)
        if ic_lx2 - ic_lx1 < 24 or ic_ly2 - ic_ly1 < 24:
            return False
        icon_patch = strip[ic_ly1:ic_ly2, ic_lx1:ic_lx2]
        ok, _score, verified_center = verify_currency_icon_at(
            icon_patch,
            currency_key,
            frame_height=win_h,
            expected_icon_size=expected_sz,
        )
        if not ok or verified_center is None:
            return False

        abs_vcx = left + ic_lx1 + int(verified_center[0])
        abs_vcy = top + ic_ly1 + int(verified_center[1])
        max_center_drift = max(12.0, float(expected_sz) * 0.42)
        if math.hypot(abs_vcx - int(click_abs_x), abs_vcy - int(click_abs_y)) > max_center_drift:
            return False
        rel_vcy = float(abs_vcy - win_t)
        dy_verified = rel_vcy - rel_card_bot
        if dy_verified <= max(4.0, float(expected_sz) * 0.20) or dy_verified > max(68.0, float(win_h) * 0.098):
            return False

        # 2. 实时核实宽卡底水平边框 + 上方正文暗底：
        #    搜索区间限定在 [card_bottom - pad, 槽顶之前]，既兼容紧贴文字底边的短卡与高分屏微小偏移，
        #    又严格止步于图标顶边之上，确保孤立图标（带或不带单槽框，宽仅 ~35%）100% 返回 False！
        strip_gray = cv2.cvtColor(strip, cv2.COLOR_BGR2GRAY)
        gy_abs = np.abs(cv2.Sobel(strip_gray, cv2.CV_32F, 0, 1, ksize=3))
        local_bot_y = abs_card_bot - top
        slot_top_local = (int(click_abs_y) - max(6, int(round(expected_sz * 0.52)))) - top
        bot_search_pad = max(10, int(round(expected_sz * 0.28)))
        b_lo = max(2, local_bot_y - bot_search_pad)
        b_hi = min(rh - 2, max(local_bot_y + bot_search_pad + 1, slot_top_local + 1), slot_top_local + 2)
        if b_hi <= b_lo:
            return False
        b_x1 = max(0, border_abs_l - left)
        b_x2 = min(rw, border_abs_r - left)
        if b_x2 - b_x1 < min(rw, min_border_span):
            b_x1, b_x2 = 0, rw
        bot_band_gy = gy_abs[b_lo:b_hi, b_x1:b_x2]
        row_med_gy = np.median(bot_band_gy, axis=1)
        row_cov_gy = np.mean(bot_band_gy >= 14.0, axis=1)
        above_span = max(8, int(round(expected_sz * 0.30)))

        # 严禁盲取单一 argmax(row_med_gy) 后一票否决：国服密集中文末行词缀梯度（200~300+）常远高于
        # 暗地图上无亮边框卡片真实底边或单槽金属顶边（14~65），盲取 argmax 会跳入末行文字导致上方暗底占比 <0.45 误判 card_lost！
        # 遍历全部满足水平梯度门槛的候选行，优先贴近 card_bottom 且位于 card_bottom - 3 以下的真实底边行，
        # 只要存在合法底边行且其紧上方为暗底正文即放行。
        cand_rows = [
            idx
            for idx in range(len(row_med_gy))
            if float(row_med_gy[idx]) >= 14.0 and float(row_cov_gy[idx]) >= 0.55
        ]
        cand_rows.sort(
            key=lambda idx: (
                0 if (b_lo + idx) >= (local_bot_y - 3) else 1,
                abs((b_lo + idx) - local_bot_y),
                -float(row_med_gy[idx]),
            )
        )
        for cand_r in cand_rows:
            actual_bot_local = b_lo + cand_r
            above_y1 = max(0, actual_bot_local - above_span)
            above_y2 = max(above_y1 + 2, actual_bot_local - 1)
            above_max = np.max(strip[above_y1:above_y2, b_x1:b_x2], axis=2)
            if above_max.size > 0 and float(np.mean(above_max <= 64)) >= 0.45:
                return True

        # 暗地图无亮边兜底（仅常规底边梯度全部未通过时触发，正常亮地/常规卡 0ms 零触达）：
        # PoE1 保险箱正文为无亮底框的纯黑半透明矩形，极暗石板/阴影单槽场景下底边跃变可能弱于 14；
        # 同时要求卡底紧上方宽带为纯黑正文留白 + 其正上方严格位于槽顶之上存在宽幅高对比度词缀/状态文字笔画，
        # 确保纯黑背景孤立图标（带或不带单槽框、即使伪造 card_region）仍 100% 返回 False！
        border_w = b_x2 - b_x1
        if border_w >= min_border_span and 4 <= local_bot_y <= slot_top_local + 2:
            pad_bot_y1 = max(0, local_bot_y - max(6, int(round(expected_sz * 0.18))))
            pad_bot_y2 = min(rh, max(pad_bot_y1 + 2, local_bot_y))
            bot_pad_max = np.max(strip[pad_bot_y1:pad_bot_y2, b_x1:b_x2], axis=2)
            if bot_pad_max.size > 0 and float(np.mean(bot_pad_max <= 24)) >= 0.65:
                text_y2 = min(local_bot_y - 2, slot_top_local - max(6, int(round(expected_sz * 0.20))))
                text_y1 = max(0, local_bot_y - max(22, int(round(expected_sz * 0.72))))
                if text_y2 - text_y1 >= 6:
                    text_max = np.max(strip[text_y1:text_y2, b_x1:b_x2], axis=2)
                    text_gy = gy_abs[text_y1:text_y2, b_x1:b_x2]
                    bright_cols = np.any(text_max >= 85, axis=0)
                    bright_col_idxs = np.flatnonzero(bright_cols)
                    bright_span = (
                        int(bright_col_idxs[-1] - bright_col_idxs[0] + 1)
                        if bright_col_idxs.size >= 2
                        else 0
                    )
                    max_p75_gy = float(np.max(np.percentile(text_gy, 75, axis=1)))
                    dark_in_text = float(np.mean(text_max <= 36))
                    if (
                        max_p75_gy >= 40.0
                        and int(bright_col_idxs.size) >= max(16, int(round(border_w * 0.14)))
                        and bright_span >= max(32, int(round(border_w * 0.32)))
                        and dark_in_text >= 0.35
                    ):
                        return True
        return False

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
        raw_icons = detect_currency_icons_in_tray(
            tray_bgr, frame_height=full_h, hint_icon_size=None, fx_fallback=True
        )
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
        *,
        frame_captured_at: float | None = None,
        frame_window_gen: dict[str, Any] | None = None,
    ) -> tuple[bool, dict[str, int] | None, str | None, str | None]:
        """在同等安全守卫下左键点击卡片 Body 区域触发玩法：校验实时窗口与帧代际一致、禁止窗口漂移点旧坐标、统一读鼠失败停机。"""
        if self.stop_event.is_set():
            return False, None, "user_stopped", "已手动停止"
        if self._user_moved_mouse():
            if self._cursor_read_failed:
                return False, None, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
            return False, None, "mouse_moved", "检测到手动移动鼠标，已自动停止"
        ok, live_bounds, code, msg = self._check_environment()
        if not ok or not live_bounds:
            return False, None, code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"

        # 严禁使用过期/漂移前的旧 window_bounds 计算点击坐标并绑定新代际放行！
        if isinstance(window_bounds, dict):
            for k in ("left", "top", "right", "bottom"):
                if int(live_bounds.get(k, -1)) != int(window_bounds.get(k, -2)):
                    return False, None, "window_changed", "游戏窗口位置或尺寸已漂移，为防误点已取消自动开启"
        expected_gen = frame_window_gen or self.locked_window_generation
        if expected_gen is not None and not _window_generations_equal(expected_gen, self.current_window_generation):
            return False, None, "window_changed", "窗口代际发生变化，已取消自动开启"

        point = compute_body_trigger_point(obs, live_bounds)
        if point is None:
            return False, None, "no_region", "未定位到卡片正文，未自动开启"

        trigger_abs_x, trigger_abs_y = point
        self._last_click_dispatched = False
        cur_before_trig = self.cursor_getter()
        trig_move_dist = (
            math.hypot(int(trigger_abs_x) - int(cur_before_trig[0]), int(trigger_abs_y) - int(cur_before_trig[1]))
            if cur_before_trig is not None
            else None
        )
        hover_settle_sec, click_hold_sec, post_click_dwell_sec = self._resolve_click_timings(
            move_dist_px=trig_move_dist,
            will_park=False,
        )
        now = time.monotonic()
        cap_at = float(frame_captured_at) if frame_captured_at is not None else now
        deadline = cap_at + max(0.25, DEFAULT_FRAME_TTL_MS / 1000.0)
        cur_gen_snap = dict(self.current_window_generation or _synthesize_window_generation(live_bounds) or {})
        body_reg = (obs or {}).get("bodyRegion") or (obs or {}).get("cardRegion") or {}
        allowed_box = None
        if isinstance(body_reg, dict) and int(body_reg.get("width", 0)) > 0 and int(body_reg.get("height", 0)) > 0:
            bx1 = int(live_bounds["left"]) + int(body_reg["x"])
            by1 = int(live_bounds["top"]) + int(body_reg["y"])
            allowed_box = (bx1, by1, bx1 + int(body_reg["width"]), by1 + int(body_reg["height"]))

        def _pre_trigger_recheck() -> tuple[bool, str, str]:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                if self._cursor_read_failed:
                    return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            ok_e, lb_e, e_code, e_msg = self._check_environment()
            if not ok_e or not lb_e:
                return False, e_code or "focus_lost", e_msg or "游戏窗口失去焦点"
            if not _window_generations_equal(cur_gen_snap, self.current_window_generation):
                return False, "window_changed", "临按下前窗口状态变化，已取消自动开启"
            return True, "", ""

        req = ActionStepRequest(
            session_id=self.session_id,
            generation=self.session_generation,
            seq=self._next_step_seq(),
            action_type="trigger_body",
            target_x=int(trigger_abs_x),
            target_y=int(trigger_abs_y),
            park_x=None,
            park_y=None,
            allowed_bounds=allowed_box,
            window_gen=cur_gen_snap,
            frame_captured_at=cap_at,
            frame_deadline_mono=deadline,
            hover_settle_sec=hover_settle_sec,
            click_hold_sec=click_hold_sec,
            post_click_dwell_sec=post_click_dwell_sec,
            nudge_hover=True,
            pre_press_verifier=_pre_trigger_recheck,
        )
        receipt = self.step_executor.execute_step(req)
        self._last_click_dispatched = receipt.dispatched_press
        if receipt.state == STEP_STATE_UNKNOWN:
            return False, None, "result_unknown", receipt.error_message or "高权限自动开启结果未知，已安全停止"
        if not receipt.ok and not receipt.dispatched_press:
            return False, None, receipt.error_code or "runtime_error", receipt.error_message or "发送鼠标左键点击失败，未自动开启"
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
        before_thumb: np.ndarray | None = None,
        repaint_rect: dict[str, int] | None = None,
        roi_capture_spec: dict[str, Any] | None = None,
        clicked_currency: str = "",
    ) -> dict[str, Any]:
        """达标收尾通货（富豪/瓦尔）点击完成后，用重绘探针极速等待画面刷新并跳过无用通货扫描，秒出最终高亮与停机。"""
        attempts = 2 if retry_on_not_found else 1
        last_bounds: dict[str, int] | None = None
        for attempt in range(attempts):
            if attempt == 0 and before_thumb is not None and repaint_rect is not None:
                slept_ok, s_code, s_msg = self._wait_after_click(
                    wait_ms=self.after_click_delay_ms,
                    clicked_currency=clicked_currency or "regal",
                    before_thumb=before_thumb,
                    repaint_rect=repaint_rect,
                    roi_capture_spec=roi_capture_spec,
                    engine=engine,
                    grabber=grabber,
                )
            else:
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
            post_win_w = max(1, int(post_bounds["right"]) - int(post_bounds["left"]))
            post_win_h = max(1, int(post_bounds["bottom"]) - int(post_bounds["top"]))
            prefetched_post = self._prefetched_roi_frame if attempt == 0 else None
            self._prefetched_roi_frame = None
            post_win_gen = self.current_window_generation
            if (
                isinstance(prefetched_post, dict)
                and prefetched_post.get("fullSize") == (post_win_w, post_win_h)
                and _window_generations_equal(prefetched_post.get("windowGen"), post_win_gen)
                and (time.monotonic() - float(prefetched_post.get("capturedAt") or 0.0)) <= 0.25
            ):
                post_frame = prefetched_post["frame"]
                post_offset = prefetched_post["roiOffset"]
                post_full_size = prefetched_post["fullSize"]
                post_captured_at = float(prefetched_post.get("capturedAt") or time.monotonic())
                used_roi = True
            else:
                use_roi_region = tracked_card_region if attempt == 0 else None
                post_frame, post_offset, post_full_size, used_roi = self._capture_tracked_or_full(
                    post_bounds, use_roi_region, grabber=grabber
                )
                post_captured_at = time.monotonic()
            post_obs = _call_analyze_frame(
                post_frame,
                anchor=anchor if attempt == 0 else None,
                engine=engine,
                include_title_ocr=False,
                fast_skip_body_ocr=False,
                skip_currency_scan=True,
                roi_offset=post_offset,
                full_frame_size=post_full_size,
                hint_icon_size=None,
            )
            if not post_obs.get("found") and used_roi:
                post_frame = self._capture_window_frame(post_bounds, grabber=grabber)
                post_captured_at = time.monotonic()
                post_obs = _call_analyze_frame(
                    post_frame,
                    anchor=anchor,
                    engine=engine,
                    include_title_ocr=False,
                    fast_skip_body_ocr=False,
                    skip_currency_scan=True,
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
                    "screenClipped": bool(post_obs.get("screenClipped")),
                    "clipReason": str(post_obs.get("clipReason") or ""),
                    "occlusionConflict": bool(post_obs.get("occlusionConflict")),
                    "capturedAt": post_captured_at,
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
            "screenClipped": False,
            "clipReason": "",
            "occlusionConflict": False,
            "capturedAt": None,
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

    def _try_steady_single_point_currencies(
        self,
        frame: np.ndarray,
        steady_card: dict[str, Any],
        prior_currencies: list[dict[str, Any]],
        *,
        prior_rarity: str,
        roi_offset: tuple[int, int],
        full_h: int,
        locked_icon_size: int | None,
    ) -> list[dict[str, Any]] | None:
        """稳态托盘先验极速按槽复验：校验当前策略所需关键通货（及启用的收尾通货）在位，单槽 <1ms；缺槽或换色时回退整条托盘复扫。"""
        strategy = str(self.preset.get("strategy") or "chaos").strip().lower()
        cur_rarity = str(steady_card.get("rarity") or "").strip().lower()
        if not prior_currencies or not cur_rarity or cur_rarity != str(prior_rarity or "").strip().lower():
            return None
        if steady_card.get("unidentified") or steady_card.get("corrupted"):
            return None
        if strategy == "chaos" and cur_rarity == "rare":
            required_keys = ["chaos"]
        elif strategy == "alteration" and cur_rarity == "magic":
            required_keys = ["alteration"]
            if bool(self.preset.get("smartAugment", True)):
                required_keys.append("augmentation")
        elif strategy == "scour_alch" and cur_rarity == "rare":
            required_keys = ["scouring"]
        elif strategy == "scour_alch" and cur_rarity == "normal":
            required_keys = ["alchemy"]
        else:
            return None

        if bool(self.preset.get("applyRegalOnMatch")) and cur_rarity == "magic":
            required_keys.append("regal")
        if bool(self.preset.get("applyVaalOnMatch")):
            required_keys.append("vaal")

        by_key = {str(c.get("key") or "").strip().lower(): c for c in prior_currencies if isinstance(c, dict)}
        primary_key = required_keys[0]
        if primary_key not in by_key:
            return None

        ox, oy = int(roi_offset[0]), int(roi_offset[1])
        fh, fw = frame.shape[:2]
        tray = steady_card.get("trayRegion") or {}
        if not tray:
            return None
        tx1, ty1 = int(tray["x"]), int(tray["y"])
        tx2, ty2 = tx1 + int(tray["width"]), ty1 + int(tray["height"])

        # 只核验本策略当前用到的关键槽位与已启用的收尾槽位，其余无关槽位不再强制拖慢或触发全托盘重扫
        keys_to_check = [k for k in dict.fromkeys(required_keys) if k in by_key]
        verified_out: list[dict[str, Any]] = []
        for rk in keys_to_check:
            item = by_key[rk]
            center = item.get("center") or {}
            cx, cy = int(center.get("x", -1)), int(center.get("y", -1))
            if not (tx1 <= cx <= tx2 and ty1 <= cy <= ty2):
                if rk == primary_key:
                    return None
                continue
            exp_sz = int(item.get("iconSize") or locked_icon_size or max(24, int(round(full_h * 0.0355))))
            half_s = max(32, int(round(exp_sz * 1.05)))
            lx1 = max(0, cx - ox - half_s)
            ly1 = max(0, cy - oy - half_s)
            lx2 = min(fw, cx - ox + half_s)
            ly2 = min(fh, cy - oy + half_s)
            if lx2 - lx1 < 24 or ly2 - ly1 < 24:
                if rk == primary_key:
                    return None
                continue
            patch = frame[ly1:ly2, lx1:lx2]
            ok, score, v_center = verify_currency_icon_at(
                patch, rk, frame_height=full_h, expected_icon_size=exp_sz
            )
            if not ok or v_center is None:
                # 关键主通货或启用的收尾通货消失/变动 -> 立即触发整条托盘复扫，绝不透传幽灵图标！
                return None
            vcx = ox + lx1 + int(v_center[0])
            vcy = oy + ly1 + int(v_center[1])
            if math.hypot(vcx - cx, vcy - cy) > max(12.0, float(exp_sz) * 0.42):
                return None
            reg = item.get("region") or {}
            rw = int(reg.get("width") or exp_sz)
            rh = int(reg.get("height") or exp_sz)
            verified_out.append(
                {
                    **item,
                    "confidence": round(float(score), 4),
                    "center": {"x": vcx, "y": vcy},
                    "region": {
                        "x": int(round(vcx - rw / 2.0)),
                        "y": int(round(vcy - rh / 2.0)),
                        "width": rw,
                        "height": rh,
                    },
                }
            )
        return verified_out if verified_out else None

    def _scan_tray_currencies_for_card(
        self,
        frame: np.ndarray,
        card: dict[str, Any],
        *,
        roi_offset: tuple[int, int],
        full_h: int,
        hint_icon_size: int | None,
    ) -> list[dict[str, Any]]:
        tray = card.get("trayRegion")
        if not isinstance(tray, dict) or frame is None or frame.size == 0:
            return []
        ox, oy = int(roi_offset[0]), int(roi_offset[1])
        fh, fw = frame.shape[:2]
        lx1 = max(0, int(tray["x"]) - ox)
        ly1 = max(0, int(tray["y"]) - oy)
        lx2 = min(fw, lx1 + int(tray["width"]))
        ly2 = min(fh, ly1 + int(tray["height"]))
        if lx2 - lx1 < 20 or ly2 - ly1 < 16:
            return []
        tray_bgr = frame[ly1:ly2, lx1:lx2]
        raw_icons = detect_currency_icons_in_tray(
            tray_bgr, frame_height=full_h, hint_icon_size=hint_icon_size, fx_fallback=True
        )
        icons: list[dict[str, Any]] = []
        for item in raw_icons:
            ir = item["region"]
            abs_x = ox + lx1 + int(ir["x"])
            abs_y = oy + ly1 + int(ir["y"])
            icons.append(
                {
                    **item,
                    "region": {"x": abs_x, "y": abs_y, "width": int(ir["width"]), "height": int(ir["height"])},
                    "center": {
                        "x": int(round(abs_x + ir["width"] / 2.0)),
                        "y": int(round(abs_y + ir["height"] / 2.0)),
                    },
                }
            )
        return icons

    def run_roll(self) -> dict[str, Any]:
        """执行地图内特殊玩法自动洗词条主循环（无鼠标全图唯一选卡 + 四态独立确认 + 自适应匀速节拍）。"""
        try:
            ensure_thread_pmv2_dpi_awareness()
        except Exception:
            pass

        ok, bounds, code, msg = self._check_environment()
        if not ok or not bounds:
            self.emit("stopped", stopCode=code, reason=msg, operations=0)
            return {"success": False, "stopCode": code, "reason": msg, "operations": 0}

        # 锁定会话窗口代际（HWND / PID / 进程创建时刻 / 物理客户区 / DPI）
        self.locked_window_generation = dict(self.current_window_generation or _synthesize_window_generation(bounds))
        last_frame_window_gen = dict(self.locked_window_generation)

        start_cursor = self.cursor_getter()
        # 仅限明确显式浮钮来源（triggerSource == 'card-overlay' 且带显式锚点）才允许走浮钮选卡并豁免首 240ms 移鼠守卫；
        # 普通热键或任意非 card-overlay 来源携带 anchor 一律按无鼠标全图唯一选卡处理，绝不跳过移鼠基线与守卫！
        from_card_overlay = (self.trigger_source == "card-overlay") and (self.explicit_anchor is not None)
        explicit_rel_anchor: tuple[float, float] | None = None
        if from_card_overlay and self.explicit_anchor is not None:
            explicit_rel_anchor = (
                self.explicit_anchor[0] - int(bounds["left"]),
                self.explicit_anchor[1] - int(bounds["top"]),
            )
        # 计算鼠标相对窗口物理坐标：作为 L1 鼠标近邻极速定位与 L2 多卡最近选卡的参考锚点
        start_rel_cursor: tuple[float, float] | None = None
        if start_cursor is not None:
            rcx = float(start_cursor[0]) - int(bounds["left"])
            rcy = float(start_cursor[1]) - int(bounds["top"])
            bw_init = max(1, int(bounds["right"]) - int(bounds["left"]))
            bh_init = max(1, int(bounds["bottom"]) - int(bounds["top"]))
            if 0.0 <= rcx <= float(bw_init) and 0.0 <= rcy <= float(bh_init):
                start_rel_cursor = (rcx, rcy)
        # 普通热键启动：不限制鼠标位置，记录起始光标作为移鼠停机基线
        if from_card_overlay:
            self.expected_cursor = None
            self._mouse_stop_grace_until = time.monotonic() + 0.24
        else:
            if self.stop_on_mouse_move and start_cursor is None:
                self._cursor_read_failed = True
                self.emit(
                    "stopped",
                    stopCode="cursor_read_failed",
                    reason="无法读取鼠标位置（GetCursorPos 失败），已安全停止",
                    operations=0,
                )
                return {
                    "success": False,
                    "stopCode": "cursor_read_failed",
                    "reason": "无法读取鼠标位置（GetCursorPos 失败），已安全停止",
                    "operations": 0,
                }
            self.expected_cursor = start_cursor
            self._mouse_stop_grace_until = 0.0

        anchor: tuple[float, float] | None = explicit_rel_anchor
        initial_screen_anchor: dict[str, int] | None = None
        if from_card_overlay and self.explicit_anchor is not None:
            initial_screen_anchor = {
                "x": int(round(self.explicit_anchor[0])),
                "y": int(round(self.explicit_anchor[1])),
            }

        using_real_vision = analyze_mechanic_frame is _ORIG_ANALYZE_MECHANIC_FRAME

        self.emit(
            "started",
            strategy=self.preset.get("strategy", "chaos"),
            triggerSource=self.trigger_source or "hotkey",
            windowBounds=dict(bounds),
            anchor=initial_screen_anchor,
            pacingMode=self.pacing_mode,
        )
        engine = self.engine

        not_found_streak = 0
        missing_currency_streak = 0
        stagnant_streak = 0
        last_signature = ""
        last_observation: dict[str, Any] | None = None
        last_decision: dict[str, Any] | None = None
        initial_window_card_region = (
            _screen_rect_to_window_card_region(self.initial_card_region, bounds)
            if (from_card_overlay and not using_real_vision)
            else None
        )
        tracked_card_region: dict[str, int] | None = dict(initial_window_card_region) if initial_window_card_region else None
        last_known_card_region: dict[str, int] | None = dict(initial_window_card_region) if initial_window_card_region else None
        used_initial_roi = tracked_card_region is not None
        last_round_diag: dict[str, Any] = {
            "triggerSource": self.trigger_source or "hotkey",
            "usedInitialRoi": used_initial_roi,
            "hadExplicitAnchor": self.explicit_anchor is not None,
            "fullScreenLocate": bool(using_real_vision and not from_card_overlay),
        }
        locked_icon_size: int | None = None
        locked_win_h = 0
        locked_card_cx: float | None = None
        locked_card_bottom: float | None = None
        locked_tray_y: float | None = None
        locked_tray_dy: float | None = None
        locked_currency_dx: dict[tuple[str, str, int], float] = {}
        locked_currency_centers: dict[tuple[str, str, int], dict[str, Any]] = {}
        locked_rarity_centers: dict[tuple[str, str], dict[str, Any]] = {}
        locked_card_identity: dict[str, Any] | None = None
        locked_title_lines: list[str] = []
        steady_prior: dict[str, Any] | None = None
        last_clicked_text_key = ""
        last_clicked_obs: dict[str, Any] | None = None
        last_click_monotonic = 0.0
        last_clicked_currency = ""
        last_pad_wait_ms = 0.0
        click_cycle_had_rescan = False
        click_cycle_had_det_fallback = False
        pending_jitter_key: tuple[str, str, bool] | None = None
        match_already_previewed = False
        match_timing = {}
        invalid_click_guard_streak = 0
        frame_expired_retry_streak = 0
        green_mask_empty_streak = 0
        green_patch_hint_emitted = False
        matched_screen_regions: list[dict[str, Any]] = []
        card_screen_region: dict[str, int] | None = None
        last_window_bounds: dict[str, int] | None = None
        auto_triggered = False
        triggered_point: dict[str, int] | None = None
        auto_trigger_enabled = bool(self.preset.get("autoTriggerOnMatch", False))
        stop_code = "user_stopped"
        stop_reason = "已停止"
        roll_started_at = time.monotonic()

        def _pacer_phase_for(strategy_name: str, clicked_curr: str, next_curr: str = "") -> str:
            st = str(strategy_name or "chaos").strip().lower()
            ck = str(clicked_curr or "").strip().lower()
            nk = str(next_curr or "").strip().lower()
            if st == "scour_alch":
                return f"scour_alch:{ck or nk or 'default'}"
            return ck or nk or "default"

        def _move_park_or_abort(px: int, py: int) -> tuple[bool, str, str]:
            return self._execute_park_cursor(px, py)

        def _card_matches_locked_identity(card_obj: dict[str, Any] | None, win_w_cur: int, win_h_cur: int) -> bool:
            if locked_card_identity is None or not isinstance(card_obj, dict):
                return True
            cr_chk = card_obj.get("cardRegion")
            if not isinstance(cr_chk, dict):
                return False
            c_cx = float(cr_chk.get("x", 0)) + float(cr_chk.get("width", 0)) / 2.0
            c_bot = float(cr_chk.get("y", 0)) + float(cr_chk.get("height", 0))
            return (
                abs(c_cx - float(locked_card_identity["cardCx"])) <= max(72.0, win_w_cur * 0.065)
                and abs(c_bot - float(locked_card_identity["cardBottom"])) <= max(32.0, win_h_cur * 0.035)
            )

        def _prefetched_identity_valid(pref: dict[str, Any]) -> bool:
            if locked_card_identity is None:
                return True
            p_id = pref.get("cardIdentity")
            if not isinstance(p_id, dict):
                return False
            if not _window_generations_equal(p_id.get("windowGen"), locked_card_identity.get("windowGen")):
                return False
            try:
                return (
                    abs(float(p_id["cardCx"]) - float(locked_card_identity["cardCx"])) <= 24.0
                    and abs(float(p_id["cardBottom"]) - float(locked_card_identity["cardBottom"])) <= 24.0
                )
            except (KeyError, TypeError, ValueError):
                return False

        def _reset_geometry_locks() -> None:
            nonlocal locked_icon_size, locked_win_h, locked_card_cx, locked_card_bottom
            nonlocal locked_tray_y, locked_tray_dy, tracked_card_region, last_known_card_region
            nonlocal locked_card_identity, locked_title_lines, steady_prior
            locked_icon_size = None
            locked_win_h = 0
            locked_card_cx = None
            locked_card_bottom = None
            locked_tray_y = None
            locked_tray_dy = None
            locked_currency_dx.clear()
            locked_currency_centers.clear()
            locked_rarity_centers.clear()
            tracked_card_region = None
            last_known_card_region = None
            locked_card_identity = None
            locked_title_lines = []
            steady_prior = None
            self._prefetched_roi_frame = None

        def _speed_metrics() -> dict[str, Any]:
            elapsed_sec = max(0.0, time.monotonic() - roll_started_at)
            if self.operations >= 2 and elapsed_sec >= 0.05:
                rps = round(self.operations / elapsed_sec, 1)
                avg_ms = round((elapsed_sec * 1000.0) / self.operations, 1)
            else:
                rps = 0.0
                avg_ms = 0.0
            pacer_snap = self.pacer.snapshot()
            return {
                "rollsPerSecond": rps,
                "avgRoundMs": avg_ms,
                "elapsedMs": round(elapsed_sec * 1000.0, 1),
                "completedRounds": int(self.completed_rounds),
                **pacer_snap,
            }

        try:
            if engine is None:
                try:
                    engine = get_ocr_engine()
                except Exception as error:
                    raise MechanicOcrError(f"OCR 引擎初始化失败：{error}") from error
            with mss_capture_context(self.grabber) as grabber:
                while not self.stop_event.is_set():
                    round_started = time.monotonic()
                    if self._user_moved_mouse():
                        if self._cursor_read_failed:
                            stop_code, stop_reason = "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                        else:
                            stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break

                    ok, bounds, code, msg = self._check_environment()
                    if not ok or not bounds:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    cur_win_gen = dict(self.current_window_generation or _synthesize_window_generation(bounds))
                    win_w = max(1, int(bounds["right"]) - int(bounds["left"]))
                    win_h = max(1, int(bounds["bottom"]) - int(bounds["top"]))
                    # 锁卡后窗口移动、缩放或 DPI 变化一律直接安全停机 window_changed，严禁清锁重走全图选卡静默换卡！
                    if not _window_generations_equal(last_frame_window_gen, cur_win_gen) or (locked_win_h and win_h != locked_win_h):
                        self._prefetched_roi_frame = None
                        stop_code = "window_changed"
                        stop_reason = "游戏窗口位置、尺寸或 DPI 发生变化，为防止换卡误洗已安全停止"
                        break

                    frame_captured_at = time.monotonic()
                    prefetched = self._prefetched_roi_frame
                    self._prefetched_roi_frame = None
                    frame: np.ndarray | None = None
                    roi_offset: tuple[int, int] = (0, 0)
                    full_frame_size: tuple[int, int] | None = None
                    used_tracking_roi = False
                    fallback_full_frame: np.ndarray | None = None
                    fallback_stage = "full_direct"
                    obs: dict[str, Any] = {"found": False}

                    if (
                        isinstance(prefetched, dict)
                        and prefetched.get("frame") is not None
                        and not _is_black_or_invalid_frame(prefetched["frame"])
                        and prefetched.get("fullSize") == (win_w, win_h)
                        and _window_generations_equal(prefetched.get("windowGen"), cur_win_gen)
                        and _prefetched_identity_valid(prefetched)
                        and (time.monotonic() - float(prefetched.get("capturedAt") or 0.0)) <= 0.25
                    ):
                        frame = prefetched["frame"]
                        roi_offset = tuple(prefetched["roiOffset"])
                        full_frame_size = tuple(prefetched["fullSize"])
                        frame_captured_at = float(prefetched["capturedAt"])
                        used_tracking_roi = True

                    if using_real_vision:
                        if locked_card_identity is None:
                            loc: dict[str, Any] = {"status": "not_found", "card": None}
                            used_l1_cursor = False
                            # L1 鼠标近邻极速快轨：仅截取鼠标邻域紧凑 ROI 并毫秒级定位（双卡同屏时鼠标指哪张就瞬间洗哪张，零全图扫描！）
                            if not from_card_overlay and start_rel_cursor is not None:
                                l1_roi = _compute_initial_anchor_roi(start_rel_cursor, win_w, win_h)
                                if l1_roi is not None:
                                    l1_ox, l1_oy, l1_rw, l1_rh = l1_roi
                                    l1_rect = {
                                        "left": int(bounds["left"]) + l1_ox,
                                        "top": int(bounds["top"]) + l1_oy,
                                        "width": l1_rw,
                                        "height": l1_rh,
                                    }
                                    l1_frame = self.frame_capturer(l1_rect, grabber=grabber)
                                    l1_cap_at = time.monotonic()
                                    if (
                                        l1_frame is not None
                                        and not _is_black_or_invalid_frame(l1_frame)
                                    ):
                                        l1_is_cropped = (l1_frame.shape[0] == l1_rh and l1_frame.shape[1] == l1_rw)
                                        l1_off = (l1_ox, l1_oy) if l1_is_cropped else (0, 0)
                                        l1_full_sz = (win_w, win_h) if l1_is_cropped else None
                                        loc = locate_mechanic_card_near_cursor(
                                            l1_frame,
                                            start_rel_cursor,
                                            hint_icon_size=locked_icon_size,
                                            engine=engine,
                                            roi_offset=l1_off,
                                            full_frame_size=l1_full_sz,
                                        )
                                        if loc.get("status") == "unique" and isinstance(loc.get("card"), dict):
                                            frame = l1_frame
                                            frame_captured_at = l1_cap_at
                                            roi_offset = l1_off
                                            full_frame_size = l1_full_sz
                                            used_tracking_roi = l1_is_cropped
                                            fallback_full_frame = None if l1_is_cropped else l1_frame
                                            fallback_stage = "l1_cursor_roi"
                                            used_l1_cursor = True

                            # L2 全屏兜底：L1 未命中或显式浮钮触发时走全屏定位（单卡免移鼠，多卡自动选离鼠标最近合法卡，绝不报多卡停机！）
                            if not used_l1_cursor:
                                frame = self._capture_window_frame(bounds, grabber=grabber)
                                frame_captured_at = time.monotonic()
                                if _is_black_or_invalid_frame(frame):
                                    frame = self._capture_window_frame(bounds, grabber=grabber)
                                    frame_captured_at = time.monotonic()
                                roi_offset = (0, 0)
                                full_frame_size = None
                                used_tracking_roi = False
                                fallback_full_frame = frame
                                fallback_stage = "l2_full_locate"
                                if _is_black_or_invalid_frame(frame):
                                    obs = {"found": False, "metrics": {"invalidFrame": True}}
                                    loc = {"status": "not_found", "card": None}
                                else:
                                    loc = locate_unique_mechanic_card_full_client(
                                        frame,
                                        explicit_anchor=explicit_rel_anchor if from_card_overlay else None,
                                        cursor_anchor=start_rel_cursor,
                                        hint_icon_size=locked_icon_size,
                                        engine=engine,
                                    )

                            if frame is not None and not _is_black_or_invalid_frame(frame):
                                loc_status = str(loc.get("status") or "not_found")
                                if loc_status == "empty_tray_candidate" and isinstance(loc.get("card"), dict):
                                    empty_card = loc["card"]
                                    if empty_card.get("screenClipped"):
                                        stop_code = "screen_clipped"
                                        stop_reason = (
                                            f"卡片贴近屏幕边界导致文字裁切（{empty_card.get('clipReason') or 'clipped'}），"
                                            "为防止漏读词条已安全停止"
                                        )
                                        break
                                    obs = _call_analyze_frame(
                                        frame,
                                        anchor=None,
                                        engine=engine,
                                        include_title_ocr=False,
                                        fast_skip_body_ocr=True,
                                        roi_offset=roi_offset,
                                        full_frame_size=full_frame_size,
                                        hint_icon_size=locked_icon_size,
                                        prelocated_card=empty_card,
                                        preverified_currencies=[],
                                    )
                                elif loc_status == "unique" and isinstance(loc.get("card"), dict):
                                    loc_card = loc["card"]
                                    if loc_card.get("screenClipped"):
                                        stop_code = "screen_clipped"
                                        stop_reason = (
                                            f"卡片贴近屏幕边界导致文字裁切（{loc_card.get('clipReason') or 'clipped'}），"
                                            "为防止漏读词条已安全停止"
                                        )
                                        break
                                    obs = _call_analyze_frame(
                                        frame,
                                        anchor=None,
                                        engine=engine,
                                        include_title_ocr=False,
                                        fast_skip_body_ocr=True,
                                        roi_offset=roi_offset,
                                        full_frame_size=full_frame_size,
                                        hint_icon_size=locked_icon_size,
                                        prelocated_card=loc_card,
                                        preverified_currencies=loc_card.get("currencies"),
                                    )
                                    if obs.get("found"):
                                        cr0 = obs["cardRegion"]
                                        tray0 = obs.get("trayRegion") or {}
                                        currs0 = list(obs.get("currencies") or [])
                                        tray_y0 = (
                                            float(np.median([float((c.get("center") or {}).get("y", 0)) for c in currs0 if isinstance(c.get("center"), dict)]))
                                            if currs0
                                            else (float(tray0.get("y", cr0["y"] + cr0["height"])) + float(tray0.get("height", 40)) * 0.45)
                                        )
                                        ic_sz0 = _extract_locked_icon_size(obs) or locked_icon_size or max(20, int(round(win_h * 0.0355)))
                                        locked_card_identity = {
                                            "cardCx": float(cr0["x"]) + float(cr0["width"]) / 2.0,
                                            "cardBottom": float(cr0["y"]) + float(cr0["height"]),
                                            "trayY": tray_y0,
                                            "iconSize": int(ic_sz0),
                                            "rarity": str(obs.get("rarity") or ""),
                                            "windowGen": dict(cur_win_gen),
                                        }
                                        steady_prior = {
                                            "cardCx": float(cr0["x"]) + float(cr0["width"]) / 2.0,
                                            "cardBottom": float(cr0["y"]) + float(cr0["height"]),
                                            "trayY": tray_y0,
                                            "iconSize": int(ic_sz0),
                                            "cardRegion": dict(cr0),
                                            "bodyRegion": dict(obs.get("bodyRegion") or cr0),
                                            "trayRegion": dict(tray0),
                                            "currencies": currs0,
                                            "rarity": str(obs.get("rarity") or ""),
                                        }
                                else:
                                    obs = {"found": False, "metrics": loc.get("metrics") or {}}
                        else:
                            if frame is None:
                                frame, roi_offset, full_frame_size, used_tracking_roi = self._capture_tracked_or_full(
                                    bounds,
                                    tracked_card_region,
                                    grabber=grabber,
                                    initial_anchor=None,
                                )
                                frame_captured_at = time.monotonic()
                            if _is_black_or_invalid_frame(frame):
                                frame = self._capture_window_frame(bounds, grabber=grabber)
                                frame_captured_at = time.monotonic()
                                roi_offset = (0, 0)
                                full_frame_size = None
                                used_tracking_roi = False
                            fallback_full_frame = None if used_tracking_roi else frame
                            steady_res = (
                                predict_and_verify_steady_card(
                                    frame,
                                    steady_prior,
                                    roi_offset=roi_offset,
                                    full_frame_size=full_frame_size or (win_w, win_h),
                                )
                                if (steady_prior and not _is_black_or_invalid_frame(frame))
                                else None
                            )
                            if isinstance(steady_res, dict) and steady_res.get("status") == "need_expand_roi" and used_tracking_roi:
                                full_frame = self._capture_window_frame(bounds, grabber=grabber)
                                frame_captured_at = time.monotonic()
                                if not _is_black_or_invalid_frame(full_frame):
                                    frame = full_frame
                                    roi_offset = (0, 0)
                                    full_frame_size = None
                                    used_tracking_roi = False
                                    fallback_full_frame = full_frame
                                    steady_res = predict_and_verify_steady_card(
                                        frame,
                                        steady_prior,
                                        roi_offset=(0, 0),
                                        full_frame_size=(win_w, win_h),
                                    )
                            if isinstance(steady_res, dict) and steady_res.get("status") == "screen_clipped":
                                stop_code = "screen_clipped"
                                stop_reason = (
                                    f"卡片贴近屏幕边界导致文字裁切（{steady_res.get('clipReason') or 'clipped'}），"
                                    "为防止漏读词条已安全停止"
                                )
                                break
                            if isinstance(steady_res, dict) and steady_res.get("status") == "ok" and isinstance(steady_res.get("card"), dict):
                                steady_card_obj = steady_res["card"]
                                fallback_stage = "steady_local_predict"
                                verified_currs = self._try_steady_single_point_currencies(
                                    frame,
                                    steady_card_obj,
                                    list((steady_prior or {}).get("currencies") or []),
                                    prior_rarity=str((steady_prior or {}).get("rarity") or ""),
                                    roi_offset=roi_offset,
                                    full_h=win_h,
                                    locked_icon_size=locked_icon_size,
                                )
                                if verified_currs is None:
                                    verified_currs = self._scan_tray_currencies_for_card(
                                        frame,
                                        steady_card_obj,
                                        roi_offset=roi_offset,
                                        full_h=win_h,
                                        hint_icon_size=locked_icon_size,
                                    )
                                obs = _call_analyze_frame(
                                    frame,
                                    anchor=None,
                                    engine=engine,
                                    include_title_ocr=False,
                                    fast_skip_body_ocr=True,
                                    roi_offset=roi_offset,
                                    full_frame_size=full_frame_size,
                                    hint_icon_size=locked_icon_size,
                                    prelocated_card=steady_card_obj,
                                    preverified_currencies=verified_currs,
                                )
                                if obs.get("found"):
                                    cr_s = obs["cardRegion"]
                                    tray_s = obs.get("trayRegion") or {}
                                    currs_s = list(obs.get("currencies") or [])
                                    tray_ys = (
                                        float(np.median([float((c.get("center") or {}).get("y", 0)) for c in currs_s if isinstance(c.get("center"), dict)]))
                                        if currs_s
                                        else float((steady_prior or {}).get("trayY") or (cr_s["y"] + cr_s["height"] + 24))
                                    )
                                    steady_prior = {
                                        "cardCx": float(cr_s["x"]) + float(cr_s["width"]) / 2.0,
                                        "cardBottom": float(cr_s["y"]) + float(cr_s["height"]),
                                        "trayY": tray_ys,
                                        "iconSize": int(_extract_locked_icon_size(obs) or locked_icon_size or (steady_prior or {}).get("iconSize") or 32),
                                        "cardRegion": dict(cr_s),
                                        "bodyRegion": dict(obs.get("bodyRegion") or cr_s),
                                        "trayRegion": dict(tray_s),
                                        "currencies": currs_s,
                                        "rarity": str(obs.get("rarity") or ""),
                                    }
                            else:
                                # 稳态局部预测偶发未过时：先在当前紧凑 tracking_roi 内以锁定卡片中心就近快找（~30~60ms），
                                # 绝不直接跳回 4K 全图全量慢扫导致单帧飙升 1286ms！
                                locked_center_pt = (
                                    float(locked_card_identity["cardCx"]),
                                    max(0.0, float(locked_card_identity["cardBottom"]) - 60.0),
                                )
                                recovered_local = False
                                if not _is_black_or_invalid_frame(frame):
                                    loc_t2 = locate_mechanic_card_near_cursor(
                                        frame,
                                        locked_center_pt,
                                        hint_icon_size=locked_icon_size,
                                        engine=engine,
                                        roi_offset=roi_offset,
                                        full_frame_size=full_frame_size or (win_w, win_h),
                                    )
                                    if (
                                        loc_t2.get("status") == "unique"
                                        and isinstance(loc_t2.get("card"), dict)
                                        and _card_matches_locked_identity(loc_t2["card"], win_w, win_h)
                                    ):
                                        t2_card = loc_t2["card"]
                                        if t2_card.get("screenClipped"):
                                            stop_code = "screen_clipped"
                                            stop_reason = "卡片贴近屏幕边界导致文字裁切，为防止漏读词条已安全停止"
                                            break
                                        fallback_stage = "steady_local_anchor_recover"
                                        obs = _call_analyze_frame(
                                            frame,
                                            anchor=None,
                                            engine=engine,
                                            include_title_ocr=False,
                                            fast_skip_body_ocr=True,
                                            roi_offset=roi_offset,
                                            full_frame_size=full_frame_size,
                                            hint_icon_size=locked_icon_size,
                                            prelocated_card=t2_card,
                                            preverified_currencies=t2_card.get("currencies"),
                                        )
                                        if obs.get("found"):
                                            recovered_local = True
                                            cr_f = obs["cardRegion"]
                                            tray_f = obs.get("trayRegion") or {}
                                            currs_f = list(obs.get("currencies") or [])
                                            tray_yf = (
                                                float(np.median([float((c.get("center") or {}).get("y", 0)) for c in currs_f if isinstance(c.get("center"), dict)]))
                                                if currs_f
                                                else float((steady_prior or {}).get("trayY") or (cr_f["y"] + cr_f["height"] + 24))
                                            )
                                            steady_prior = {
                                                "cardCx": float(cr_f["x"]) + float(cr_f["width"]) / 2.0,
                                                "cardBottom": float(cr_f["y"]) + float(cr_f["height"]),
                                                "trayY": tray_yf,
                                                "iconSize": int(_extract_locked_icon_size(obs) or locked_icon_size or 32),
                                                "cardRegion": dict(cr_f),
                                                "bodyRegion": dict(obs.get("bodyRegion") or cr_f),
                                                "trayRegion": dict(tray_f),
                                                "currencies": currs_f,
                                                "rarity": str(obs.get("rarity") or ""),
                                            }
                                if not recovered_local:
                                    click_cycle_had_rescan = True
                                    fallback_stage = "steady_fallback_full_anchor"
                                    full_frame = fallback_full_frame if fallback_full_frame is not None else self._capture_window_frame(bounds, grabber=grabber)
                                    frame_captured_at = time.monotonic()
                                    fallback_full_frame = full_frame
                                    frame = full_frame
                                    roi_offset = (0, 0)
                                    full_frame_size = None
                                    used_tracking_roi = False
                                    if not _is_black_or_invalid_frame(full_frame):
                                        loc = locate_unique_mechanic_card_full_client(
                                            full_frame,
                                            explicit_anchor=None,
                                            cursor_anchor=locked_center_pt,
                                            hint_icon_size=locked_icon_size,
                                            engine=engine,
                                        )
                                        loc_status = str(loc.get("status") or "not_found")
                                        if loc_status == "unique" and isinstance(loc.get("card"), dict):
                                            loc_card = loc["card"]
                                            if not _card_matches_locked_identity(loc_card, win_w, win_h):
                                                # 双卡同屏且锁定卡被瞬时特效遮挡时，全屏重扫可能只看见另一张合法卡：
                                                # 严禁静默换卡，同时不因单帧错检另一张卡直接零重试停机，交由标准 not_found_streak + fx_burst 复检！
                                                fallback_stage = "steady_fallback_identity_mismatch"
                                            elif loc_card.get("screenClipped"):
                                                stop_code = "screen_clipped"
                                                stop_reason = "卡片贴近屏幕边界导致文字裁切，为防止漏读词条已安全停止"
                                                break
                                            else:
                                                obs = _call_analyze_frame(
                                                    full_frame,
                                                    anchor=None,
                                                    engine=engine,
                                                    include_title_ocr=False,
                                                    fast_skip_body_ocr=True,
                                                    roi_offset=(0, 0),
                                                    full_frame_size=None,
                                                    hint_icon_size=locked_icon_size,
                                                    prelocated_card=loc_card,
                                                    preverified_currencies=loc_card.get("currencies"),
                                                )
                                                if obs.get("found"):
                                                    cr_f = obs["cardRegion"]
                                                    tray_f = obs.get("trayRegion") or {}
                                                    currs_f = list(obs.get("currencies") or [])
                                                    tray_yf = (
                                                        float(np.median([float((c.get("center") or {}).get("y", 0)) for c in currs_f if isinstance(c.get("center"), dict)]))
                                                        if currs_f
                                                        else float((steady_prior or {}).get("trayY") or (cr_f["y"] + cr_f["height"] + 24))
                                                    )
                                                    steady_prior = {
                                                        "cardCx": float(cr_f["x"]) + float(cr_f["width"]) / 2.0,
                                                        "cardBottom": float(cr_f["y"]) + float(cr_f["height"]),
                                                        "trayY": tray_yf,
                                                        "iconSize": int(_extract_locked_icon_size(obs) or locked_icon_size or 32),
                                                        "cardRegion": dict(cr_f),
                                                        "bodyRegion": dict(obs.get("bodyRegion") or cr_f),
                                                        "trayRegion": dict(tray_f),
                                                        "currencies": currs_f,
                                                        "rarity": str(obs.get("rarity") or ""),
                                                    }
                    else:
                        if frame is None:
                            frame, roi_offset, full_frame_size, used_tracking_roi = self._capture_tracked_or_full(
                                bounds,
                                tracked_card_region,
                                grabber=grabber,
                                initial_anchor=None,
                            )
                            frame_captured_at = time.monotonic()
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
                        fallback_full_frame = None if used_tracking_roi else frame
                        fallback_stage = "tracking_roi" if used_tracking_roi else "full_direct"
                        if not obs.get("found") and used_tracking_roi:
                            tracked_card_region = None
                            full_frame = self._capture_window_frame(bounds, grabber=grabber)
                            frame_captured_at = time.monotonic()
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

                    # 顶层 fastBodyOcr=False（且未跳过正文 OCR）时才记入 Det 回退样本排除标志（避免错读 metrics.fastBodyOcr）
                    if obs.get("found") and obs.get("fastBodyOcr") is False and not obs.get("skippedBodyOcr"):
                        click_cycle_had_det_fallback = True

                    if obs.get("found") and obs.get("screenClipped"):
                        stop_code = "screen_clipped"
                        stop_reason = (
                            f"卡片贴近屏幕边界导致文字裁切（{obs.get('clipReason') or 'clipped'}），"
                            "为防止漏读词条已安全停止"
                        )
                        break

                    if not obs.get("found"):
                        if not_found_streak + 1 >= self.max_not_found_rounds:
                            burst_aborted = False
                            for _burst_idx in range(2):
                                burst_ok, b_code, b_msg = self._interruptible_sleep(0.055)
                                if not burst_ok:
                                    stop_code, stop_reason = b_code or "user_stopped", b_msg or "已停止"
                                    burst_aborted = True
                                    break
                                burst_frame = self._capture_window_frame(bounds, grabber=grabber)
                                frame_captured_at = time.monotonic()
                                if using_real_vision and not _is_black_or_invalid_frame(burst_frame):
                                    b_ref_pt = (
                                        (float(locked_card_identity["cardCx"]), max(0.0, float(locked_card_identity["cardBottom"]) - 60.0))
                                        if locked_card_identity is not None
                                        else start_rel_cursor
                                    )
                                    b_loc = locate_unique_mechanic_card_full_client(
                                        burst_frame,
                                        explicit_anchor=explicit_rel_anchor if (from_card_overlay and locked_card_identity is None) else None,
                                        cursor_anchor=b_ref_pt,
                                        hint_icon_size=None,
                                        engine=engine,
                                    )
                                    b_status = str(b_loc.get("status") or "not_found")
                                    if b_status == "unique" and isinstance(b_loc.get("card"), dict):
                                        b_card = b_loc["card"]
                                        if not _card_matches_locked_identity(b_card, win_w, win_h):
                                            continue
                                        if b_card.get("screenClipped"):
                                            stop_code = "screen_clipped"
                                            stop_reason = (
                                                f"卡片贴近屏幕边界导致文字裁切（{b_card.get('clipReason') or 'clipped'}），"
                                                "为防止漏读词条已安全停止"
                                            )
                                            burst_aborted = True
                                            break
                                        burst_obs = _call_analyze_frame(
                                            burst_frame,
                                            anchor=None,
                                            engine=engine,
                                            include_title_ocr=False,
                                            fast_skip_body_ocr=True,
                                            roi_offset=(0, 0),
                                            full_frame_size=None,
                                            hint_icon_size=None,
                                            prelocated_card=b_card,
                                            preverified_currencies=b_card.get("currencies"),
                                        )
                                        if burst_obs.get("found"):
                                            frame = burst_frame
                                            roi_offset = (0, 0)
                                            full_frame_size = None
                                            obs = burst_obs
                                            fallback_stage = "card_lost_fx_burst"
                                            break
                                elif not using_real_vision:
                                    burst_obs = _call_analyze_frame(
                                        burst_frame,
                                        anchor=None,
                                        engine=engine,
                                        include_title_ocr=False,
                                        fast_skip_body_ocr=True,
                                        roi_offset=(0, 0),
                                        full_frame_size=None,
                                        hint_icon_size=None,
                                    )
                                    if burst_obs.get("found"):
                                        frame = burst_frame
                                        roi_offset = (0, 0)
                                        full_frame_size = None
                                        obs = burst_obs
                                        fallback_stage = "card_lost_fx_burst"
                                        break
                            if burst_aborted:
                                break
                            if obs.get("found") and obs.get("screenClipped"):
                                stop_code = "screen_clipped"
                                stop_reason = (
                                    f"卡片贴近屏幕边界导致文字裁切（{obs.get('clipReason') or 'clipped'}），"
                                    "为防止漏读词条已安全停止"
                                )
                                break

                    if not obs.get("found"):
                        not_found_streak += 1
                        # 连续 2 帧以内的瞬时特效遮挡保留最近一次已知卡片局部 ROI，连续 3 轮以上未命中才放开全窗口重搜
                        tracked_card_region = (
                            dict(last_known_card_region)
                            if (not_found_streak <= 2 and last_known_card_region is not None)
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
                            observation={"found": False, "metrics": obs.get("metrics") or {}},
                            diagnostic=last_round_diag,
                            message=f"暂未检测到卡片（第 {not_found_streak}/{self.max_not_found_rounds} 次）",
                        )
                        if not_found_streak >= self.max_not_found_rounds:
                            snap_frame = fallback_full_frame if fallback_full_frame is not None else frame
                            snap_offset = (0, 0) if fallback_full_frame is not None else roi_offset
                            snap_path = self._save_failure_roi_snapshot(
                                snap_frame,
                                stop_code="card_lost",
                                roi_offset=snap_offset,
                                card_region=last_known_card_region,
                                anchor=anchor,
                                operations=self.operations,
                            )
                            if snap_path:
                                last_round_diag["failureSnapshotPath"] = snap_path
                            stop_code, stop_reason = "card_lost", "目标卡片连续多轮未检测到，已自动停止"
                            break
                        slept_ok, s_code, s_msg = self._interruptible_sleep(0.18)
                        if not slept_ok:
                            stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                            break
                        continue

                    not_found_streak = 0
                    obs_titles = [str(t).strip() for t in (obs.get("titleLines") or []) if str(t or "").strip()]
                    if obs_titles:
                        locked_title_lines = obs_titles
                    elif locked_title_lines:
                        obs["titleLines"] = list(locked_title_lines)
                    cr = obs["cardRegion"]
                    tracked_card_region = cr
                    last_known_card_region = dict(cr)
                    if locked_card_identity is None:
                        locked_card_identity = {
                            "cardCx": float(cr["x"]) + float(cr["width"]) / 2.0,
                            "cardBottom": float(cr["y"]) + float(cr["height"]),
                            "rarity": str(obs.get("rarity") or ""),
                            "windowGen": dict(cur_win_gen),
                        }
                    if not using_real_vision:
                        anchor = (cr["x"] + cr["width"] / 2.0, cr["y"] + cr["height"] / 2.0)

                    if locked_icon_size is None:
                        detected_sz = _extract_locked_icon_size(obs)
                        if detected_sz is not None:
                            locked_icon_size = detected_sz
                            locked_win_h = win_h

                    decision_started = time.monotonic()
                    decision = decide_next_action(obs, self.preset)

                    if decision.get("stop") and decision.get("stopCode") == "missing_currency":
                        click_cycle_had_rescan = True
                        if locked_icon_size is not None and frame is not None:
                            rescanned_obs = self._rescan_tray_full_scale(
                                frame, obs, roi_offset=roi_offset, full_h=win_h
                            )
                            if rescanned_obs is not None:
                                obs = rescanned_obs
                                new_sz = _extract_locked_icon_size(obs)
                                locked_icon_size = new_sz
                                if new_sz is not None:
                                    locked_win_h = win_h
                                decision = decide_next_action(obs, self.preset)
                        if (
                            decision.get("stop")
                            and decision.get("stopCode") == "missing_currency"
                            and used_tracking_roi
                        ):
                            full_check_frame = self._capture_window_frame(bounds, grabber=grabber)
                            frame_captured_at = time.monotonic()
                            full_check_obs: dict[str, Any] = {"found": False}
                            if using_real_vision:
                                if not _is_black_or_invalid_frame(full_check_frame):
                                    fc_ref_pt = (
                                        (float(locked_card_identity["cardCx"]), max(0.0, float(locked_card_identity["cardBottom"]) - 60.0))
                                        if locked_card_identity is not None
                                        else start_rel_cursor
                                    )
                                    fc_loc = locate_unique_mechanic_card_full_client(
                                        full_check_frame,
                                        explicit_anchor=explicit_rel_anchor if (from_card_overlay and locked_card_identity is None) else None,
                                        cursor_anchor=fc_ref_pt,
                                        hint_icon_size=None,
                                        engine=engine,
                                    )
                                    fc_status = str(fc_loc.get("status") or "not_found")
                                    if fc_status == "unique" and isinstance(fc_loc.get("card"), dict):
                                        fc_card = fc_loc["card"]
                                        if not _card_matches_locked_identity(fc_card, win_w, win_h):
                                            # 严禁静默换卡，也避免单帧遮挡误把屏幕另一张卡当作锁定卡移位立刻停机；交由多帧复核继续校验
                                            full_check_obs = {"found": False}
                                        elif fc_card.get("screenClipped"):
                                            stop_code = "screen_clipped"
                                            stop_reason = "卡片贴近屏幕边界导致文字裁切，为防止漏读词条已安全停止"
                                            break
                                        else:
                                            full_check_obs = _call_analyze_frame(
                                                full_check_frame,
                                                anchor=None,
                                                engine=engine,
                                                include_title_ocr=False,
                                                fast_skip_body_ocr=True,
                                                roi_offset=(0, 0),
                                                full_frame_size=None,
                                                hint_icon_size=None,
                                                prelocated_card=fc_card,
                                                preverified_currencies=fc_card.get("currencies"),
                                            )
                            else:
                                full_check_obs = _call_analyze_frame(
                                    full_check_frame,
                                    anchor=anchor,
                                    engine=engine,
                                    include_title_ocr=False,
                                    fast_skip_body_ocr=True,
                                    roi_offset=(0, 0),
                                    full_frame_size=None,
                                    hint_icon_size=None,
                                )
                            if full_check_obs.get("found"):
                                if full_check_obs.get("screenClipped"):
                                    stop_code = "screen_clipped"
                                    stop_reason = "卡片贴近屏幕边界导致文字裁切，已安全停止"
                                    break
                                frame = full_check_frame
                                roi_offset = (0, 0)
                                full_frame_size = None
                                used_tracking_roi = False
                                obs = full_check_obs
                                cr = obs["cardRegion"]
                                tracked_card_region = cr
                                last_known_card_region = dict(cr)
                                if not using_real_vision:
                                    anchor = (cr["x"] + cr["width"] / 2.0, cr["y"] + cr["height"] / 2.0)
                                locked_icon_size = _extract_locked_icon_size(obs)
                                if locked_icon_size is not None:
                                    locked_win_h = win_h
                                decision = decide_next_action(obs, self.preset)
                        if (
                            decision.get("stop")
                            and decision.get("stopCode") == "missing_currency"
                            and missing_currency_streak + 1 >= self.max_missing_currency_rounds
                        ):
                            current_cursor = self.cursor_getter()
                            if _is_cursor_near_card_or_tray(current_cursor, cr, bounds):
                                park_x, park_y = compute_safe_park_point(cr, bounds)
                                pk_ok, pk_c, pk_m = _move_park_or_abort(park_x, park_y)
                                if not pk_ok:
                                    stop_code, stop_reason = pk_c, pk_m
                                    break
                            burst_aborted = False
                            for burst_i in range(2):
                                burst_ok, b_code, b_msg = self._interruptible_sleep(0.045)
                                if not burst_ok:
                                    stop_code, stop_reason = b_code or "user_stopped", b_msg or "已停止"
                                    burst_aborted = True
                                    break
                                if burst_i == 0 and last_known_card_region is not None and not using_real_vision:
                                    b_frame, b_off, b_full_sz, _b_used = self._capture_tracked_or_full(
                                        bounds, last_known_card_region, grabber=grabber
                                    )
                                else:
                                    b_frame, b_off, b_full_sz = self._capture_window_frame(bounds, grabber=grabber), (0, 0), None
                                frame_captured_at = time.monotonic()
                                b_obs: dict[str, Any] = {"found": False}
                                if using_real_vision:
                                    if not _is_black_or_invalid_frame(b_frame):
                                        b_ref_pt2 = (
                                            (float(locked_card_identity["cardCx"]), max(0.0, float(locked_card_identity["cardBottom"]) - 60.0))
                                            if locked_card_identity is not None
                                            else start_rel_cursor
                                        )
                                        b_loc = locate_unique_mechanic_card_full_client(
                                            b_frame,
                                            explicit_anchor=explicit_rel_anchor if (from_card_overlay and locked_card_identity is None) else None,
                                            cursor_anchor=b_ref_pt2,
                                            hint_icon_size=None,
                                            engine=engine,
                                        )
                                        b_st = str(b_loc.get("status") or "not_found")
                                        if b_st == "unique" and isinstance(b_loc.get("card"), dict):
                                            b_card = b_loc["card"]
                                            if b_card.get("screenClipped"):
                                                stop_code = "screen_clipped"
                                                stop_reason = "卡片贴近屏幕边界导致文字裁切，为防止漏读词条已安全停止"
                                                burst_aborted = True
                                                break
                                            if not _card_matches_locked_identity(b_card, win_w, win_h):
                                                continue
                                            b_obs = _call_analyze_frame(
                                                b_frame,
                                                anchor=None,
                                                engine=engine,
                                                include_title_ocr=False,
                                                fast_skip_body_ocr=True,
                                                roi_offset=(0, 0),
                                                full_frame_size=None,
                                                hint_icon_size=None,
                                                prelocated_card=b_card,
                                                preverified_currencies=b_card.get("currencies"),
                                            )
                                else:
                                    b_obs = _call_analyze_frame(
                                        b_frame,
                                        anchor=anchor,
                                        engine=engine,
                                        include_title_ocr=False,
                                        fast_skip_body_ocr=True,
                                        roi_offset=b_off,
                                        full_frame_size=b_full_sz,
                                        hint_icon_size=None,
                                    )
                                if not b_obs.get("found"):
                                    continue
                                if b_obs.get("screenClipped"):
                                    stop_code = "screen_clipped"
                                    stop_reason = "卡片贴近屏幕边界导致文字裁切，已安全停止"
                                    burst_aborted = True
                                    break
                                b_dec = decide_next_action(b_obs, self.preset)
                                if not (b_dec.get("stop") and b_dec.get("stopCode") == "missing_currency"):
                                    frame = b_frame
                                    roi_offset = b_off
                                    full_frame_size = b_full_sz
                                    used_tracking_roi = b_full_sz is not None
                                    obs = b_obs
                                    cr = obs["cardRegion"]
                                    tracked_card_region = cr
                                    last_known_card_region = dict(cr)
                                    if not using_real_vision:
                                        anchor = (cr["x"] + cr["width"] / 2.0, cr["y"] + cr["height"] / 2.0)
                                    locked_icon_size = _extract_locked_icon_size(obs)
                                    if locked_icon_size is not None:
                                        locked_win_h = win_h
                                    decision = b_dec
                                    break
                            if burst_aborted:
                                break

                    if decision.get("stopCode") == "matched" or decision.get("postMatchAction"):
                        match_timing = {
                            "decidedAt": time.time_ns() // 1_000_000,
                            "recognitionMs": round((decision_started - round_started) * 1000),
                            "decisionAndRetryMs": round((time.monotonic() - decision_started) * 1000),
                            "postMatch": bool(decision.get("postMatchAction")),
                        }
                    last_observation = _compact_observation_for_event(obs)
                    compact_decision = _compact_decision_for_event(decision)
                    last_decision = compact_decision
                    green_mask_empty_streak, green_patch_hint = evaluate_green_mask_streak(
                        green_mask_empty_streak,
                        obs,
                        already_emitted=green_patch_hint_emitted,
                    )
                    if green_patch_hint is not None:
                        green_patch_hint_emitted = True
                        self.emit("affix_patch_hint", **green_patch_hint)

                    # 缺少通货采用多帧防抖复核：先安全移鼠排除光标/悬停框/Tooltip 遮挡，清空局部 ROI 与锁尺度确保全画面全尺度复核
                    if decision.get("stop") and decision.get("stopCode") == "missing_currency":
                        missing_currency_streak += 1
                        tracked_card_region = None
                        locked_icon_size = None
                        self._prefetched_roi_frame = None
                        last_round_diag = {
                            "triggerSource": self.trigger_source or "hotkey",
                            "missingCurrency": decision.get("missingCurrency") or "",
                            "detectedCurrencies": [
                                {
                                    "key": c.get("key"),
                                    "confidence": c.get("confidence"),
                                    "iconSize": c.get("iconSize"),
                                }
                                for c in (obs.get("currencies") or [])
                            ],
                            "cardRegion": obs.get("cardRegion"),
                            "trayRegion": obs.get("trayRegion"),
                            "rarity": obs.get("rarity"),
                            "unidentified": bool(obs.get("unidentified")),
                            "usedTrackingRoi": used_tracking_roi,
                            "missingCurrencyStreak": missing_currency_streak,
                            "operations": self.operations,
                            "windowBounds": dict(bounds),
                        }
                        if missing_currency_streak < self.max_missing_currency_rounds:
                            current_cursor = self.cursor_getter()
                            if (self.operations == 0 and missing_currency_streak == 1) or _is_cursor_near_card_or_tray(
                                current_cursor, cr, bounds
                            ):
                                park_x, park_y = compute_safe_park_point(cr, bounds)
                                pk_ok, pk_c, pk_m = _move_park_or_abort(park_x, park_y)
                                if not pk_ok:
                                    stop_code, stop_reason = pk_c, pk_m
                                    break
                            self.emit(
                                "progress",
                                operations=self.operations,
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

                        snap_path = self._save_failure_roi_snapshot(
                            frame,
                            stop_code="missing_currency",
                            roi_offset=roi_offset,
                            card_region=obs.get("cardRegion"),
                            tray_region=obs.get("trayRegion"),
                            anchor=anchor,
                            operations=self.operations,
                        )
                        if snap_path:
                            last_round_diag["failureSnapshotPath"] = snap_path
                        self.emit(
                            "progress",
                            operations=self.operations,
                            observation=last_observation,
                            decision=compact_decision,
                        )
                        stop_code = "missing_currency"
                        stop_reason = str(decision.get("reason") or "缺少对应通货")
                        break

                    missing_currency_streak = 0

                    # 命中停机极速快路径：
                    # 1) 命中瞬间 0ms 先发 match_preview 秒弹命中浮窗并停止一切点击；
                    # 2) 若本次会话发过通货点击（operations > 0），静默等待 ~220ms 复截稳态校验，
                    #    杜绝国际服极端滞后回包覆盖画面造成「屏幕词条 vs 浮窗/界面正文不一致」；
                    #    若稳态未变则零额外 OCR 直接平滑收口；若发生滞后跳变且仍命中则刷新正文与高亮；若已不命中则撤回并继续洗！
                    if decision.get("stop"):
                        stop_code = str(decision.get("stopCode") or "completed")
                        stop_reason = str(decision.get("reason") or "已完成")
                        if stop_code == "matched":
                            if self.operations > 0 and self.confirm_state in (
                                CONFIRM_STATE_DISPATCHED,
                                CONFIRM_STATE_SUSPECTED_REPAINT,
                            ):
                                self.confirm_state = CONFIRM_STATE_CONFIRMED
                                self.completed_rounds += 1
                            last_window_bounds = dict(bounds)
                            card_screen_region = _to_screen_rect(cr, bounds)
                            matched_screen_regions = _to_screen_regions(decision.get("matchedRegions") or [], bounds)
                            missing_notes = list(decision.get("missingPostMatchNotes") or [])
                            need_steady_verify = (
                                self.operations > 0
                                and self.match_steady_verify_ms > 0
                                and "_interruptible_sleep" not in self.__dict__
                            )
                            if need_steady_verify:
                                # 第 0ms 立即推送 match_preview，秒弹命中浮窗与绿框高亮，不拖慢首帧体验
                                self.emit(
                                    "match_preview",
                                    matchTiming={**match_timing, "emittedAt": time.time_ns() // 1_000_000},
                                    stopCode="matched",
                                    reason=stop_reason,
                                    operations=self.operations,
                                    observation=last_observation,
                                    decision=compact_decision,
                                    windowBounds=last_window_bounds,
                                    cardScreenRegion=card_screen_region,
                                    matchedScreenRegions=matched_screen_regions,
                                    **_speed_metrics(),
                                )
                                match_already_previewed = True
                                verify_started = time.monotonic()
                                preview_thumb, preview_rect = self._extract_repaint_probe(frame, obs, bounds, roi_offset)
                                preview_text_key = _normalized_affix_text_key(obs)

                                # 静默等待 200~240ms（期间不因用户看弹窗动鼠标而误取消命中，仅响应急停与失焦）
                                verify_deadline = time.monotonic() + (self.match_steady_verify_ms / 1000.0)
                                verify_aborted = False
                                while time.monotonic() < verify_deadline:
                                    if self.stop_event.is_set():
                                        verify_aborted = True
                                        break
                                    v_ok, _v_b, _v_c, _v_m = self._check_environment()
                                    if not v_ok:
                                        verify_aborted = True
                                        break
                                    rem = verify_deadline - time.monotonic()
                                    if rem > 0:
                                        time.sleep(min(0.025, rem))

                                if not verify_aborted:
                                    v_ok, v_bounds, _v_c, _v_m = self._check_environment()
                                    if v_ok and v_bounds:
                                        v_frame, v_offset, v_full_size, v_used_roi = self._capture_tracked_or_full(
                                            v_bounds, tracked_card_region, grabber=grabber
                                        )
                                        pixel_changed = True
                                        if (
                                            preview_thumb is not None
                                            and preview_rect is not None
                                            and v_frame is not None
                                            and v_frame.size > 0
                                        ):
                                            v_ox, v_oy = int(v_offset[0]), int(v_offset[1])
                                            plx1 = int(preview_rect["left"]) - int(v_bounds["left"]) - v_ox
                                            ply1 = int(preview_rect["top"]) - int(v_bounds["top"]) - v_oy
                                            plx2 = plx1 + int(preview_rect["width"])
                                            ply2 = ply1 + int(preview_rect["height"])
                                            if (
                                                0 <= plx1 < plx2 <= v_frame.shape[1]
                                                and 0 <= ply1 < ply2 <= v_frame.shape[0]
                                            ):
                                                after_thumb = _compute_body_repaint_thumb(v_frame[ply1:ply2, plx1:plx2])
                                                if after_thumb is not None:
                                                    v_diff = np.abs(after_thumb - preview_thumb)
                                                    if (
                                                        float(np.mean(v_diff)) < 2.2
                                                        and float(np.max(np.mean(v_diff, axis=1))) < 7.0
                                                        and float(np.percentile(v_diff, 95)) < 12.0
                                                    ):
                                                        pixel_changed = False

                                        if pixel_changed:
                                            v_obs: dict[str, Any] = {"found": False}
                                            v_captured_at = time.monotonic()
                                            if using_real_vision:
                                                # 仅在紧凑稳态 ROI 内轻量复核，严禁命中后跑 4K 全图慢扫拖出 2266ms 黑洞！
                                                v_sr = (
                                                    predict_and_verify_steady_card(
                                                        v_frame,
                                                        steady_prior,
                                                        roi_offset=v_offset,
                                                        full_frame_size=v_full_size or (win_w, win_h),
                                                    )
                                                    if (steady_prior and not _is_black_or_invalid_frame(v_frame))
                                                    else None
                                                )
                                                if isinstance(v_sr, dict) and v_sr.get("status") == "ok" and isinstance(v_sr.get("card"), dict):
                                                    v_card = v_sr["card"]
                                                    v_obs = _call_analyze_frame(
                                                        v_frame,
                                                        anchor=None,
                                                        engine=engine,
                                                        include_title_ocr=False,
                                                        fast_skip_body_ocr=True,
                                                        skip_currency_scan=True,
                                                        roi_offset=v_offset,
                                                        full_frame_size=v_full_size,
                                                        hint_icon_size=locked_icon_size,
                                                        prelocated_card=v_card,
                                                        preverified_currencies=[],
                                                    )
                                            else:
                                                v_obs = _call_analyze_frame(
                                                    v_frame,
                                                    anchor=anchor,
                                                    engine=engine,
                                                    include_title_ocr=False,
                                                    fast_skip_body_ocr=True,
                                                    roi_offset=v_offset,
                                                    full_frame_size=v_full_size,
                                                    hint_icon_size=locked_icon_size,
                                                )
                                                if not v_obs.get("found") and v_used_roi:
                                                    v_full_frame = self._capture_window_frame(v_bounds, grabber=grabber)
                                                    v_captured_at = time.monotonic()
                                                    v_obs = _call_analyze_frame(
                                                        v_full_frame,
                                                        anchor=anchor,
                                                        engine=engine,
                                                        include_title_ocr=False,
                                                        fast_skip_body_ocr=True,
                                                        roi_offset=(0, 0),
                                                        full_frame_size=None,
                                                        hint_icon_size=locked_icon_size,
                                                    )
                                                    if v_obs.get("found"):
                                                        v_frame = v_full_frame
                                                        v_offset = (0, 0)
                                                        v_full_size = None
                                            if v_obs.get("found") and not v_obs.get("screenClipped"):
                                                v_dec = decide_next_action(v_obs, self.preset)
                                                v_compact_obs = _compact_observation_for_event(v_obs)
                                                v_compact_dec = _compact_decision_for_event(v_dec)
                                                v_cr = v_obs["cardRegion"]
                                                if v_dec.get("stop") and str(v_dec.get("stopCode") or "") == "matched":
                                                    v_text_key = _normalized_affix_text_key(v_obs)
                                                    if v_text_key != preview_text_key:
                                                        # 滞后回包带来了另一组仍达标的词条：立即用最新帧刷新正文、高亮与理由
                                                        obs = v_obs
                                                        cr = v_cr
                                                        decision = v_dec
                                                        frame_captured_at = v_captured_at
                                                        last_observation = v_compact_obs
                                                        last_decision = v_compact_dec
                                                        last_window_bounds = dict(v_bounds)
                                                        card_screen_region = _to_screen_rect(v_cr, v_bounds)
                                                        matched_screen_regions = _to_screen_regions(
                                                            v_dec.get("matchedRegions") or [], v_bounds
                                                        )
                                                        missing_notes = list(v_dec.get("missingPostMatchNotes") or [])
                                                        stop_reason = str(v_dec.get("reason") or "已洗出目标词条")
                                                        match_already_previewed = False
                                                else:
                                                    # 命中即冻结输入原则：一旦判定命中绝不允许静默清除上击并恢复继续洗！
                                                    # 检测到滞后回包覆盖成未命中词条时，撤回误命中浮窗、同步最新画面并以 result_unknown 安全停机，零新增点击！
                                                    obs = v_obs
                                                    cr = v_cr
                                                    last_observation = v_compact_obs
                                                    last_decision = v_compact_dec
                                                    match_already_previewed = False
                                                    self._prefetched_roi_frame = None
                                                    self.confirm_state = CONFIRM_STATE_UNKNOWN
                                                    self.emit(
                                                        "match_reverted",
                                                        matchTiming={
                                                            **match_timing,
                                                            "verifyMs": round((time.monotonic() - verify_started) * 1000),
                                                            "emittedAt": time.time_ns() // 1_000_000,
                                                        },
                                                        operations=self.operations,
                                                        observation=last_observation,
                                                        decision=last_decision,
                                                        windowBounds=dict(v_bounds),
                                                        cardScreenRegion=_to_screen_rect(v_cr, v_bounds),
                                                        message="命中冻结后检测到滞后回包覆盖，已安全停机（零新增点击，请核对当前词条后决定是否继续）",
                                                        **_speed_metrics(),
                                                    )
                                                    stop_code = "result_unknown"
                                                    stop_reason = "命中冻结后检测到滞后回包覆盖词条，为防止过洗已安全停机（零新增点击）"
                                                    matched_screen_regions = []
                                                    auto_trigger_enabled = False
                                                    break

                                match_timing["verifyMs"] = round((time.monotonic() - verify_started) * 1000)
                            else:
                                match_timing["verifyMs"] = 0
                            if stop_code == "matched" and auto_trigger_enabled and not missing_notes:
                                ok_trig, trig_pt, _abort_code, abort_msg = self._execute_auto_trigger_body(
                                    obs,
                                    last_window_bounds or bounds,
                                    frame_captured_at=frame_captured_at,
                                    frame_window_gen=cur_win_gen,
                                )
                                match_already_previewed = False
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

                    # === 轻量高速刷新确认（去除了拖速的抖动二次复读与 6 秒 result_unknown 停机）===
                    # 仅词条/稀有度实际变化才立即放行（0ms 额外等待）；
                    # 若词条与点击前完全一致（same_as_clicked），绝不因重绘探针假唤醒短路 RTT 保护或清零 stagnant_streak，
                    # 连续同文/卡顿时 RTT 保护从 260ms 温和退避至 420ms，防止回包未到即抢点过洗。
                    cur_text_key = _normalized_affix_text_key(obs)
                    is_post_match_preview = bool(decision.get("postMatchAction"))
                    same_as_clicked_after_roll = False
                    if (
                        self.operations > 0
                        and not is_post_match_preview
                        and self.confirm_state in (CONFIRM_STATE_DISPATCHED, CONFIRM_STATE_SUSPECTED_REPAINT)
                    ):
                        same_as_clicked = bool(cur_text_key and last_clicked_text_key and cur_text_key == last_clicked_text_key)
                        if (
                            same_as_clicked
                            and self.in_flight_rtt_guard_ms > 0
                            and "_interruptible_sleep" not in self.__dict__
                            and last_clicked_currency
                            in ("chaos", "alteration", "scouring", "alchemy", "transmutation", "augmentation", "wisdom")
                        ):
                            base_rtt_ms = float(self.in_flight_rtt_guard_ms)
                            effective_rtt_guard_ms = (
                                min(420.0, base_rtt_ms + min(2, max(0, stagnant_streak)) * 80.0)
                                if base_rtt_ms < 420.0
                                else base_rtt_ms
                            )
                            elapsed_since_click_ms = (time.monotonic() - last_click_monotonic) * 1000.0
                            if elapsed_since_click_ms < effective_rtt_guard_ms:
                                self._prefetched_roi_frame = None
                                remain_sec = (effective_rtt_guard_ms - elapsed_since_click_ms) / 1000.0
                                slept_ok, s_code, s_msg = self._interruptible_sleep(
                                    min(0.030, max(0.012, remain_sec))
                                )
                                if not slept_ok:
                                    stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                    break
                                continue
                        self.confirm_state = CONFIRM_STATE_CONFIRMED
                        pending_jitter_key = None
                        same_as_clicked_after_roll = same_as_clicked
                        if not same_as_clicked:
                            stagnant_streak = 0
                            strategy_key = str(self.preset.get("strategy") or "chaos").strip().lower()
                            if strategy_key == "scour_alch":
                                if last_clicked_currency == "alchemy":
                                    self.completed_rounds += 1
                            elif last_clicked_currency in ("chaos", "alteration", "augmentation", "transmutation"):
                                self.completed_rounds += 1

                    sig = _observation_signature(obs, frame, roi_offset=roi_offset)
                    if self.operations > 0 and (sig == last_signature or same_as_clicked_after_roll):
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
                        observation=last_observation,
                        decision=compact_decision,
                        windowBounds=dict(bounds),
                        cardScreenRegion=live_card_screen,
                        trayScreenRegion=live_tray_screen,
                        currencyBottomScreenY=live_currency_bottom_y,
                        **_speed_metrics(),
                    )

                    if decision.get("action") != "click" or not decision.get("target"):
                        stop_code = "unexpected_decision"
                        stop_reason = str(decision.get("reason") or "无法确定下一步操作，已停止")
                        break

                    is_post_match = bool(decision.get("postMatchAction"))

                    # 防点歪硬约束 #1：底部与通货坐标锚定防漂移 + 绝对几何边界校验，绝不盲点正文或下方 3D 玩法实体！
                    target_item = decision["target"]
                    target_currency_key = str(decision.get("currency") or "").strip().lower()
                    cur_rarity_key = str(obs.get("rarity") or "").strip().lower() or "unknown"
                    tray_items = obs.get("currencies") or []
                    cur_tray_count = len(tray_items)
                    cur_card_b = float(cr["y"]) + float(cr["height"])
                    icon_h_est = float(
                        target_item.get("iconSize")
                        or (target_item.get("region") or {}).get("height")
                        or locked_icon_size
                        or max(20, int(round(win_h * 0.0355)))
                    )
                    # 双层锚定键：
                    # 1) layout_slot_key = (currency_key, rarity, tray_count) 隔离同稀有度下不同槽位数布局
                    #    （如魔法蓝卡 1词<->2词 5<->4 槽增幅石显隐、稀有黄卡 <6词<->6词 4<->3 槽崇高石显隐）；
                    # 2) rarity_slot_key = (currency_key, rarity) 保留同稀有度最近原位绝对锚点，
                    #    用于识别「偶发漏检其他槽位导致 tray_count 变化但目标图标仍在原位」与「真实异常跳变」。
                    layout_slot_key = (
                        (target_currency_key, cur_rarity_key, cur_tray_count)
                        if (target_currency_key and cur_tray_count > 0)
                        else None
                    )
                    rarity_slot_key = (target_currency_key, cur_rarity_key) if target_currency_key else None
                    locked_slot = (
                        locked_currency_centers.get(layout_slot_key)
                        if layout_slot_key is not None
                        else None
                    )
                    rarity_anchor = (
                        locked_rarity_centers.get(rarity_slot_key)
                        if rarity_slot_key is not None
                        else None
                    )
                    pre_verified_locked_slot = False
                    locked_slot_reverify_failed = False
                    reverify_window_miss = False
                    reused_rarity_in_place = False
                    new_layout_transition_verified = False
                    validate_slot_key = layout_slot_key
                    validate_locked_slot_x: float | None = float(locked_slot["x"]) if locked_slot is not None else None
                    subpixel_tol = max(6.0, icon_h_est * 0.18)
                    reverify_win_radius = max(10.0, icon_h_est * 0.42)
                    bottom_unchanged = (
                        locked_card_bottom is None
                        or abs(cur_card_b - float(locked_card_bottom)) <= max(16.0, icon_h_est * 0.45)
                    )

                    if locked_slot is not None and isinstance(target_item.get("center"), dict):
                        if bottom_unchanged:
                            raw_cx = float(target_item["center"]["x"])
                            raw_cy = float(target_item["center"]["y"])
                            lock_x = int(locked_slot["x"])
                            lock_y = int(locked_slot["y"])
                            drift = math.hypot(raw_cx - lock_x, raw_cy - lock_y)
                            if drift <= subpixel_tol:
                                # 底边未动且偏移在亚像素级：直接沿用已锁定的固定通货坐标，连点零抖动
                                target_item = {
                                    **target_item,
                                    "center": {"x": lock_x, "y": lock_y},
                                }
                            else:
                                # 本帧视觉结果相对已锁定固定坐标明显跑偏（常见于旁边闪电/骷髅特效伪峰值）：
                                # 严禁跟随伪峰值拉偏鼠标！立刻在原锁定固定坐标做微块复验，图标仍在原位则死锁原坐标！
                                still_at_locked = self._verify_target_still_present_before_click(
                                    click_abs_x=int(bounds["left"]) + lock_x,
                                    click_abs_y=int(bounds["top"]) + lock_y,
                                    currency_key=target_currency_key,
                                    icon_size=locked_slot.get("iconSize") or locked_icon_size,
                                    bounds=bounds,
                                    grabber=grabber,
                                    card_bottom=cur_card_b,
                                    card_region=cr,
                                )
                                if still_at_locked:
                                    pre_verified_locked_slot = True
                                    slot_reg = target_item.get("region")
                                    if isinstance(slot_reg, dict):
                                        rw_s = int(slot_reg.get("width") or icon_h_est)
                                        rh_s = int(slot_reg.get("height") or icon_h_est)
                                        corrected_reg = {
                                            "x": int(round(lock_x - rw_s / 2.0)),
                                            "y": int(round(lock_y - rh_s / 2.0)),
                                            "width": rw_s,
                                            "height": rh_s,
                                        }
                                    else:
                                        corrected_reg = slot_reg
                                    target_item = {
                                        **target_item,
                                        "center": {"x": lock_x, "y": lock_y},
                                        **({"region": corrected_reg} if corrected_reg is not None else {}),
                                    }
                                else:
                                    locked_slot_reverify_failed = True
                                    # F3 安全防线：若漂移目标就在 verify_currency_icon_at 刚实时复验失败的窗口内，
                                    # 说明该邻域内已证实无目标通货，严禁继续放行或覆写锁点！
                                    if drift <= reverify_win_radius:
                                        reverify_window_miss = True
                    elif rarity_anchor is not None and isinstance(target_item.get("center"), dict):
                        if bottom_unchanged:
                            raw_cx = float(target_item["center"]["x"])
                            raw_cy = float(target_item["center"]["y"])
                            old_x = int(rarity_anchor["x"])
                            old_y = int(rarity_anchor["y"])
                            old_tray_count = int(rarity_anchor.get("trayCount") or 0)
                            old_layout_key = (
                                (target_currency_key, cur_rarity_key, old_tray_count)
                                if (target_currency_key and old_tray_count > 0)
                                else None
                            )
                            drift_r = math.hypot(raw_cx - old_x, raw_cy - old_y)
                            if drift_r <= subpixel_tol:
                                # 偶发视觉漏检其他槽位导致 len(tray_items) 变化，但目标通货本身原位纹丝未动：
                                # 直接复用原位绝对坐标，并沿用旧布局键参与防漂移校验，零误杀。
                                reused_rarity_in_place = True
                                target_item = {
                                    **target_item,
                                    "center": {"x": old_x, "y": old_y},
                                }
                                validate_slot_key = old_layout_key
                                validate_locked_slot_x = float(old_x)
                            else:
                                # 目标相对同稀有度原位锚点发生明显位移：先在原位复验是否其实仍在原位
                                still_at_old = self._verify_target_still_present_before_click(
                                    click_abs_x=int(bounds["left"]) + old_x,
                                    click_abs_y=int(bounds["top"]) + old_y,
                                    currency_key=target_currency_key,
                                    icon_size=rarity_anchor.get("iconSize") or locked_icon_size,
                                    bounds=bounds,
                                    grabber=grabber,
                                    card_bottom=cur_card_b,
                                    card_region=cr,
                                )
                                if still_at_old:
                                    reused_rarity_in_place = True
                                    pre_verified_locked_slot = True
                                    slot_reg = target_item.get("region")
                                    if isinstance(slot_reg, dict):
                                        rw_s = int(slot_reg.get("width") or icon_h_est)
                                        rh_s = int(slot_reg.get("height") or icon_h_est)
                                        corrected_reg = {
                                            "x": int(round(old_x - rw_s / 2.0)),
                                            "y": int(round(old_y - rh_s / 2.0)),
                                            "width": rw_s,
                                            "height": rh_s,
                                        }
                                    else:
                                        corrected_reg = slot_reg
                                    target_item = {
                                        **target_item,
                                        "center": {"x": old_x, "y": old_y},
                                        **({"region": corrected_reg} if corrected_reg is not None else {}),
                                    }
                                    validate_slot_key = old_layout_key
                                    validate_locked_slot_x = float(old_x)
                                else:
                                    locked_slot_reverify_failed = True
                                    if drift_r <= reverify_win_radius:
                                        reverify_window_miss = True
                                    else:
                                        # 检查是否为同稀有度合法结构槽位数变化（如蓝卡 5<->4、黄卡 4<->3 居中平移）：
                                        # 必须同时满足：高置信度、Y 紧贴固定通货水平带、平移量在 1~2 槽合理范围内，
                                        # 且对新坐标的实时微块复验必须通过！
                                        tray_y_aligned = (
                                            locked_tray_y is None
                                            or abs(raw_cy - float(locked_tray_y)) <= max(12.0, icon_h_est * 0.35)
                                        )
                                        max_layout_shift = max(85.0, icon_h_est * 2.25)
                                        is_high_conf = (
                                            not target_item.get("fxMatched")
                                            and float(target_item.get("confidence") or 0.0) >= 0.85
                                        )
                                        if (
                                            tray_y_aligned
                                            and is_high_conf
                                            and abs(raw_cx - old_x) <= max_layout_shift
                                        ):
                                            still_at_new = self._verify_target_still_present_before_click(
                                                click_abs_x=int(bounds["left"]) + int(round(raw_cx)),
                                                click_abs_y=int(bounds["top"]) + int(round(raw_cy)),
                                                currency_key=target_currency_key,
                                                icon_size=target_item.get("iconSize") or locked_icon_size,
                                                bounds=bounds,
                                                grabber=grabber,
                                                card_bottom=cur_card_b,
                                                card_region=cr,
                                            )
                                            if still_at_new:
                                                new_layout_transition_verified = True
                                                pre_verified_locked_slot = True
                                                locked_slot_reverify_failed = False
                                                validate_slot_key = layout_slot_key
                                                validate_locked_slot_x = None
                                            else:
                                                validate_slot_key = old_layout_key
                                                validate_locked_slot_x = float(old_x)
                                        else:
                                            validate_slot_key = old_layout_key
                                            validate_locked_slot_x = float(old_x)

                    if reverify_window_miss:
                        valid_target, invalid_reason = False, "reverify_missing_at_locked"
                    else:
                        valid_target, invalid_reason = _validate_currency_click_target(
                            target_item,
                            cr,
                            win_w=win_w,
                            win_h=win_h,
                            currency_key=target_currency_key,
                            tray_count=cur_tray_count,
                            slot_key=validate_slot_key,
                            locked_icon_size=locked_icon_size,
                            locked_card_cx=locked_card_cx,
                            locked_currency_dx=locked_currency_dx,
                            locked_slot_x=validate_locked_slot_x,
                            locked_slot_verified=pre_verified_locked_slot,
                            locked_slot_reverify_failed=locked_slot_reverify_failed,
                            locked_tray_dy=locked_tray_dy,
                            locked_card_bottom=locked_card_bottom,
                            locked_tray_y=locked_tray_y,
                        )
                    if not valid_target:
                        invalid_click_guard_streak += 1
                        tracked_card_region = None
                        steady_prior = None
                        self._prefetched_roi_frame = None
                        park_x_g, park_y_g = compute_safe_park_point(cr, bounds)
                        pk_ok, pk_c, pk_m = _move_park_or_abort(park_x_g, park_y_g)
                        if not pk_ok:
                            stop_code, stop_reason = pk_c, pk_m
                            break
                        if invalid_click_guard_streak <= 2:
                            slept_ok, s_code, s_msg = self._interruptible_sleep(0.045)
                            if not slept_ok:
                                stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                break
                            continue
                        stop_code = "card_lost"
                        stop_reason = f"通货坐标几何校验异常（{invalid_reason}），为防止误开启地图玩法已安全停止"
                        break

                    # 点击前提取轻量正文文字前景特征用于自适应等待重绘（不包含托盘与外部地面）
                    before_thumb, repaint_rect = self._extract_repaint_probe(frame, obs, bounds, roi_offset)

                    # 计算屏幕物理坐标的通货点击中心 + 防 Tooltip 遮挡的安全停泊点
                    target_center = target_item["center"]
                    click_abs_x = int(bounds["left"]) + int(target_center["x"])
                    click_abs_y = int(bounds["top"]) + int(target_center["y"])
                    park_x, park_y = compute_safe_park_point(cr, bounds)

                    # 默认高速模式取消人为锁拍死等（出结果立刻下一发，彻底消除慢速节拍拖延）
                    last_pad_wait_ms = 0.0

                    # 防点歪硬约束 #2：取消首击与已锁槽跳过复验！统一在移鼠悬停到位后、临按下前的 _pre_press_recheck
                    # 执行实时微块在位复验（fail-closed），既覆盖悬停期漂移/抢鼠/窗口变动，又避免单击重复抓帧。
                    target_icon_sz = target_item.get("iconSize") or locked_icon_size or int(round(icon_h_est))

                    if self._user_moved_mouse():
                        if self._cursor_read_failed:
                            stop_code, stop_reason = "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                        else:
                            stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break
                    ok, _b, code, msg = self._check_environment()
                    if not ok:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    if self.operations == 0 and self.trigger_source == "hotkey":
                        mod_ok, mod_code, mod_msg = self._wait_modifiers_released(0.15)
                        if not mod_ok:
                            stop_code, stop_reason = mod_code or "user_stopped", mod_msg or "已停止"
                            break

                    def _pre_press_recheck() -> tuple[bool, str, str]:
                        if self.stop_event.is_set():
                            return False, "user_stopped", "已手动停止"
                        if self._user_moved_mouse():
                            if self._cursor_read_failed:
                                return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                            return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        ok_e, live_b, e_code, e_msg = self._check_environment()
                        if not ok_e or not live_b:
                            return False, e_code or "focus_lost", e_msg or "窗口失去焦点"
                        if not _window_generations_equal(cur_win_gen, self.current_window_generation):
                            return False, "window_changed", "点击前窗口尺寸或位置已变化，已安全停止"
                        # 悬停到位后临按下前再次核验实时图像槽位与卡底边界
                        if not self._verify_target_still_present_before_click(
                            click_abs_x=click_abs_x,
                            click_abs_y=click_abs_y,
                            currency_key=target_currency_key,
                            icon_size=target_icon_sz,
                            bounds=live_b,
                            grabber=grabber,
                            card_bottom=cur_card_b,
                            card_region=cr,
                        ):
                            return False, "card_lost", "通货实时微块复验未确认目标在位，为防止误开启地图玩法已安全停止"
                        return True, "", ""

                    tray_reg_now = obs.get("trayRegion") or {}
                    allowed_slot_box = None
                    if isinstance(tray_reg_now, dict) and int(tray_reg_now.get("width", 0)) > 0 and int(tray_reg_now.get("height", 0)) > 0:
                        tx_a1 = int(bounds["left"]) + int(tray_reg_now["x"]) - 12
                        ty_a1 = int(bounds["top"]) + int(tray_reg_now["y"]) - 12
                        allowed_slot_box = (
                            tx_a1,
                            ty_a1,
                            tx_a1 + int(tray_reg_now["width"]) + 24,
                            ty_a1 + int(tray_reg_now["height"]) + 24,
                        )

                    click_frame_ttl_ms = FIRST_CLICK_FRAME_TTL_MS if self.operations == 0 else DEFAULT_FRAME_TTL_MS
                    clicked_ok, click_code, click_msg = self._execute_currency_click(
                        click_abs_x,
                        click_abs_y,
                        park_x,
                        park_y,
                        stagnant_streak=stagnant_streak,
                        currency_key=target_currency_key,
                        frame_captured_at=frame_captured_at,
                        frame_ttl_ms=click_frame_ttl_ms,
                        pre_press_verifier=_pre_press_recheck,
                        allowed_bounds=allowed_slot_box,
                    )
                    if not clicked_ok:
                        if self._last_click_dispatched:
                            self.operations += 1
                            stop_code, stop_reason = click_code or "user_stopped", click_msg or "已停止"
                            break
                        if click_code == "frame_expired":
                            # 尚未按下且帧因 OCR/重扫或瞬时抖动超过硬截止：允许有限次（<=2）丢弃旧帧重新采集新鲜帧重试。
                            # 第 1 次重试保留已知卡片 tracked_card_region，走紧凑 ROI 极速复采避免误退全屏放大耗时；
                            # 仅第 2 次仍超期时才清空 tracked_card_region 退回全窗口兜底。
                            frame_expired_retry_streak += 1
                            self._prefetched_roi_frame = None
                            if frame_expired_retry_streak >= 2:
                                tracked_card_region = None
                            if frame_expired_retry_streak <= 2:
                                continue
                            stop_code, stop_reason = click_code, click_msg or "连续多帧超过有效期限，已安全停止"
                            break
                        if click_code == "card_lost":
                            invalid_click_guard_streak += 1
                            tracked_card_region = None
                            steady_prior = None
                            self._prefetched_roi_frame = None
                            park_x_v, park_y_v = compute_safe_park_point(cr, bounds)
                            pk_ok, pk_c, pk_m = _move_park_or_abort(park_x_v, park_y_v)
                            if not pk_ok:
                                stop_code, stop_reason = pk_c, pk_m
                                break
                            if invalid_click_guard_streak <= 2:
                                slept_ok, s_code, s_msg = self._interruptible_sleep(0.035)
                                if not slept_ok:
                                    stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                    break
                                continue
                        stop_code, stop_reason = click_code or "user_stopped", click_msg or "已停止"
                        break

                    invalid_click_guard_streak = 0
                    frame_expired_retry_streak = 0
                    # 锁定通过实时复验并成功点击的跨帧刚性几何基准（底边、通货栏固定 Y 与各槽位固定坐标，防单帧边界波动污染基准）
                    if (
                        not target_item.get("fxMatched")
                        and float(target_item.get("confidence") or 1.0) >= 0.85
                        and not locked_slot_reverify_failed
                    ):
                        cur_card_cx = float(cr["x"]) + float(cr["width"]) / 2.0
                        if locked_card_cx is None:
                            locked_card_cx = cur_card_cx
                        if locked_card_bottom is None:
                            locked_card_bottom = cur_card_b
                        if locked_tray_y is None:
                            locked_tray_y = float(target_center["y"])
                        if locked_tray_dy is None:
                            locked_tray_dy = float(target_center["y"]) - cur_card_b
                        if layout_slot_key is not None and not reused_rarity_in_place:
                            if layout_slot_key not in locked_currency_centers:
                                locked_currency_dx[layout_slot_key] = float(target_center["x"]) - cur_card_cx
                                locked_currency_centers[layout_slot_key] = {
                                    "x": int(target_center["x"]),
                                    "y": int(target_center["y"]),
                                    "iconSize": target_item.get("iconSize") or locked_icon_size,
                                    "cardBottom": cur_card_b,
                                    "cardCx": cur_card_cx,
                                    "trayCount": cur_tray_count,
                                }
                        if rarity_slot_key is not None and (
                            rarity_slot_key not in locked_rarity_centers
                            or new_layout_transition_verified
                        ):
                            locked_rarity_centers[rarity_slot_key] = {
                                "x": int(target_center["x"]),
                                "y": int(target_center["y"]),
                                "iconSize": target_item.get("iconSize") or locked_icon_size,
                                "cardBottom": cur_card_b,
                                "cardCx": cur_card_cx,
                                "trayCount": cur_tray_count,
                            }
                    pressed_mono = self._last_press_monotonic or time.monotonic()
                    self.pacer.record_press(pressed_mono)
                    last_clicked_text_key = cur_text_key
                    last_clicked_obs = dict(obs)
                    last_click_monotonic = pressed_mono
                    last_clicked_currency = target_currency_key
                    pending_jitter_key = None
                    click_cycle_had_rescan = False
                    click_cycle_had_det_fallback = False
                    self.confirm_state = CONFIRM_STATE_DISPATCHED
                    self.operations += 1

                    self.emit(
                        "clicked",
                        operations=self.operations,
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
                            post_roi_spec = None
                            if tracked_card_region is not None:
                                p_roi = _compute_tracking_roi(tracked_card_region, win_w, win_h)
                                if p_roi is not None:
                                    p_ox, p_oy, p_rw, p_rh = p_roi
                                    post_roi_spec = {
                                        "rect": {
                                            "left": int(fallback_win_bounds["left"]) + p_ox,
                                            "top": int(fallback_win_bounds["top"]) + p_oy,
                                            "width": p_rw,
                                            "height": p_rh,
                                        },
                                        "roiOffset": (p_ox, p_oy),
                                        "fullSize": (win_w, win_h),
                                    }
                            refresh = self._refresh_post_match_state(
                                tracked_card_region=tracked_card_region,
                                anchor=anchor,
                                engine=engine,
                                grabber=grabber,
                                retry_on_not_found=allow_trigger,
                                before_thumb=before_thumb,
                                repaint_rect=repaint_rect,
                                roi_capture_spec=post_roi_spec,
                                clicked_currency="vaal" if used_vaal else "regal",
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
                            if refresh.get("screenClipped"):
                                matched_screen_regions = []
                                stop_reason = f"{base_done_reason}（检测到卡片边界裁切，未自动开启）"
                                return
                            if not refresh["satisfied"]:
                                matched_screen_regions = []
                                if used_vaal:
                                    stop_reason = f"{base_done_reason}（瓦尔腐化后词条已变更，未自动开启）"
                                else:
                                    stop_reason = f"{base_done_reason}（收尾后词条已变更，未自动开启）"
                                return

                            ok_trig, trig_pt, _abort_code, abort_msg = self._execute_auto_trigger_body(
                                refresh["rawObs"],
                                last_window_bounds,
                                frame_captured_at=refresh.get("capturedAt"),
                                frame_window_gen=dict(self.current_window_generation or cur_win_gen),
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

                        # 改造洗同时开启「达标后补富豪」+「达标后补瓦尔」：
                        # 严格走同等四态确认：等待并确认同卡由 magic -> rare（未腐化、无遮挡/裁切、身份一致），
                        # 再传入原始采集时间、通货名与临按下前实时复验后执行瓦尔，绝不固定等待盲点！
                        regal_before_obs = dict(obs)
                        regal_deadline_ms = max(float(self.effect_confirm_deadline_ms or 0.0), float(self.after_click_delay_ms) * 2.5, 600.0)
                        regal_confirmed = False
                        regal_aborted = False
                        next_obs: dict[str, Any] = {"found": False}
                        next_frame = None
                        next_offset = (0, 0)
                        next_frame_captured_at = time.monotonic()
                        next_win_gen = dict(cur_win_gen)

                        regal_roi_spec = None
                        if tracked_card_region is not None:
                            r_roi = _compute_tracking_roi(tracked_card_region, win_w, win_h)
                            if r_roi is not None:
                                r_ox, r_oy, r_rw, r_rh = r_roi
                                regal_roi_spec = {
                                    "rect": {
                                        "left": int(bounds["left"]) + r_ox,
                                        "top": int(bounds["top"]) + r_oy,
                                        "width": r_rw,
                                        "height": r_rh,
                                    },
                                    "roiOffset": (r_ox, r_oy),
                                    "fullSize": (win_w, win_h),
                                }

                        slept_ok, s_code, s_msg = self._wait_after_click(
                            wait_ms=self.after_click_delay_ms,
                            before_thumb=before_thumb,
                            repaint_rect=repaint_rect,
                            grabber=grabber,
                            roi_capture_spec=regal_roi_spec,
                            clicked_currency="regal",
                            engine=engine,
                            body_region=obs.get("bodyRegion"),
                            prev_affix_lines=obs.get("affixLines"),
                            card_identity=locked_card_identity,
                        )
                        if not slept_ok:
                            stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                            break

                        regal_attempt = 0
                        while not self.stop_event.is_set():
                            regal_attempt += 1
                            ok, bounds, code, msg = self._check_environment()
                            if not ok or not bounds:
                                stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                                regal_aborted = True
                                break
                            next_win_gen = dict(self.current_window_generation or _synthesize_window_generation(bounds) or {})
                            if not _window_generations_equal(cur_win_gen, next_win_gen):
                                stop_code, stop_reason = "window_changed", "富豪石收尾期间窗口发生变化，已安全停止"
                                regal_aborted = True
                                break

                            if using_real_vision:
                                next_frame = self._capture_window_frame(bounds, grabber=grabber)
                                next_frame_captured_at = time.monotonic()
                                next_offset = (0, 0)
                                next_full_size = None
                                if not _is_black_or_invalid_frame(next_frame):
                                    r_ref_pt = (
                                        (float(locked_card_identity["cardCx"]), max(0.0, float(locked_card_identity["cardBottom"]) - 60.0))
                                        if locked_card_identity is not None
                                        else start_rel_cursor
                                    )
                                    r_loc = locate_unique_mechanic_card_full_client(
                                        next_frame,
                                        explicit_anchor=None,
                                        cursor_anchor=r_ref_pt,
                                        hint_icon_size=locked_icon_size,
                                        engine=engine,
                                    )
                                    r_st = str(r_loc.get("status") or "not_found")
                                    if r_st == "unique" and isinstance(r_loc.get("card"), dict):
                                        r_card = r_loc["card"]
                                        if not _card_matches_locked_identity(r_card, win_w, win_h):
                                            # 富豪收尾轮询中若单帧遮挡导致仅见屏幕另一张卡，严禁采纳且允许剩余轮询窗口等待锁定卡恢复
                                            next_obs = {"found": False}
                                        elif r_card.get("screenClipped"):
                                            stop_code, stop_reason = "screen_clipped", "富豪石收尾后卡片贴边裁切，已安全停止"
                                            regal_aborted = True
                                            break
                                        else:
                                            next_obs = _call_analyze_frame(
                                                next_frame,
                                                anchor=None,
                                                engine=engine,
                                                include_title_ocr=False,
                                                fast_skip_body_ocr=False,
                                                roi_offset=(0, 0),
                                                full_frame_size=None,
                                                hint_icon_size=locked_icon_size,
                                                prelocated_card=r_card,
                                                preverified_currencies=r_card.get("currencies"),
                                            )
                            else:
                                next_frame, next_offset, next_full_size, _used_roi = self._capture_tracked_or_full(
                                    bounds, tracked_card_region, grabber=grabber
                                )
                                next_frame_captured_at = time.monotonic()
                                next_obs = _call_analyze_frame(
                                    next_frame,
                                    anchor=anchor,
                                    engine=engine,
                                    include_title_ocr=False,
                                    fast_skip_body_ocr=False,
                                    roi_offset=next_offset,
                                    full_frame_size=next_full_size,
                                    hint_icon_size=locked_icon_size,
                                )

                            if next_obs.get("found"):
                                if next_obs.get("screenClipped"):
                                    stop_code, stop_reason = "screen_clipped", "富豪石收尾后卡片裁切，未执行瓦尔宝珠"
                                    regal_aborted = True
                                    break
                                last_observation = _compact_observation_for_event(next_obs)
                                tracked_card_region = next_obs.get("cardRegion") or tracked_card_region
                                regal_verdict, _regal_detail = _classify_post_click_effect(
                                    regal_before_obs, next_obs, "regal"
                                )
                                if regal_verdict == "confirmed" and str(next_obs.get("rarity") or "").strip().lower() == "rare":
                                    regal_confirmed = True
                                    break
                                if next_obs.get("corrupted"):
                                    break

                            elapsed_regal_ms = (time.monotonic() - last_click_monotonic) * 1000.0
                            if elapsed_regal_ms >= regal_deadline_ms or regal_attempt >= 8:
                                break
                            slept_r, sr_code, sr_msg = self._interruptible_sleep(
                                min(0.045, max(0.015, (regal_deadline_ms - elapsed_regal_ms) / 1000.0))
                            )
                            if not slept_r:
                                stop_code, stop_reason = sr_code or "user_stopped", sr_msg or "已停止"
                                regal_aborted = True
                                break

                        if regal_aborted:
                            break

                        next_currencies = {
                            item["key"]: item for item in (next_obs.get("currencies") or [])
                        }
                        finisher_item = next_currencies.get(next_finisher) if (
                            regal_confirmed and next_obs.get("found") and not next_obs.get("corrupted")
                        ) else None
                        fin_card_region = next_obs.get("cardRegion") or cr
                        fin_card_bottom = float(fin_card_region["y"]) + float(fin_card_region["height"])
                        fin_icon_sz = (
                            (finisher_item or {}).get("iconSize")
                            or ((finisher_item or {}).get("region") or {}).get("height")
                            or locked_icon_size
                            or int(round(icon_h_est))
                        )
                        fin_valid, _fin_invalid_reason = (
                            _validate_currency_click_target(
                                finisher_item,
                                fin_card_region,
                                win_w=win_w,
                                win_h=win_h,
                                currency_key=next_finisher,
                                tray_count=len(next_obs.get("currencies") or []),
                                locked_icon_size=locked_icon_size,
                                locked_card_cx=locked_card_cx,
                            )
                            if finisher_item is not None
                            else (False, "missing_finisher" if regal_confirmed else "regal_not_confirmed")
                        )
                        if finisher_item is not None and fin_valid:
                            before_thumb, repaint_rect = self._extract_repaint_probe(
                                next_frame, next_obs, bounds, next_offset
                            )
                            fin_center = finisher_item["center"]
                            fin_x = int(bounds["left"]) + int(fin_center["x"])
                            fin_y = int(bounds["top"]) + int(fin_center["y"])
                            fin_park_x, fin_park_y = compute_safe_park_point(
                                next_obs.get("cardRegion") or cr, bounds
                            )

                            def _fin_pre_press_recheck() -> tuple[bool, str, str]:
                                if self.stop_event.is_set():
                                    return False, "user_stopped", "已手动停止"
                                if self._user_moved_mouse():
                                    if self._cursor_read_failed:
                                        return False, "cursor_read_failed", "无法读取鼠标位置（GetCursorPos 失败），已安全停止"
                                    return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
                                ok_fe, live_fb, fe_code, fe_msg = self._check_environment()
                                if not ok_fe or not live_fb:
                                    return False, fe_code or "focus_lost", fe_msg or "窗口失去焦点"
                                if not _window_generations_equal(next_win_gen, self.current_window_generation):
                                    return False, "window_changed", "瓦尔收尾点击前窗口已变化，已安全停止"
                                if not self._verify_target_still_present_before_click(
                                    click_abs_x=fin_x,
                                    click_abs_y=fin_y,
                                    currency_key=next_finisher,
                                    icon_size=fin_icon_sz,
                                    bounds=live_fb,
                                    grabber=grabber,
                                    card_bottom=fin_card_bottom,
                                    card_region=fin_card_region,
                                ):
                                    return False, "card_lost", "瓦尔收尾临按下前实时槽位复验未通过，已拒绝点击"
                                return True, "", ""

                            fin_tray_reg = next_obs.get("trayRegion") or {}
                            fin_allowed_box = None
                            if isinstance(fin_tray_reg, dict) and int(fin_tray_reg.get("width", 0)) > 0 and int(fin_tray_reg.get("height", 0)) > 0:
                                ftx1 = int(bounds["left"]) + int(fin_tray_reg["x"]) - 12
                                fty1 = int(bounds["top"]) + int(fin_tray_reg["y"]) - 12
                                fin_allowed_box = (
                                    ftx1,
                                    fty1,
                                    ftx1 + int(fin_tray_reg["width"]) + 24,
                                    fty1 + int(fin_tray_reg["height"]) + 24,
                                )

                            fin_clicked_ok, fin_code, fin_msg = self._execute_currency_click(
                                fin_x,
                                fin_y,
                                fin_park_x,
                                fin_park_y,
                                stagnant_streak=0,
                                currency_key=next_finisher,
                                frame_captured_at=next_frame_captured_at,
                                pre_press_verifier=_fin_pre_press_recheck,
                                allowed_bounds=fin_allowed_box,
                            )
                            if not fin_clicked_ok:
                                if self._last_click_dispatched:
                                    self.operations += 1
                                stop_code, stop_reason = fin_code or "user_stopped", fin_msg or "已停止"
                                break
                            self.operations += 1
                            fin_name = str(finisher_item.get("name") or next_finisher)
                            self.emit(
                                "clicked",
                                operations=self.operations,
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
                            if not regal_confirmed:
                                stop_reason = (
                                    f"{done_reason}（富豪石生效未确认，未执行瓦尔宝珠且未自动开启）"
                                    if auto_trigger_enabled
                                    else f"{done_reason}（富豪石生效未确认，未执行瓦尔宝珠）"
                                )
                            else:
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
                    # 知识卷轴鉴定后卡片会从矮变高并切换通货栏，上限不低于 280ms；常规通货直接复用追踪 ROI 截屏并在重绘后携帧进入下轮
                    clicked_currency = str(decision.get("currency") or "").strip().lower()
                    wait_ms = max(self.after_click_delay_ms, 280) if clicked_currency == "wisdom" else self.after_click_delay_ms
                    roi_probe_spec = None
                    if clicked_currency != "wisdom" and tracked_card_region is not None:
                        next_roi = _compute_tracking_roi(tracked_card_region, win_w, win_h)
                        if next_roi is not None:
                            n_ox, n_oy, n_rw, n_rh = next_roi
                            roi_probe_spec = {
                                "rect": {
                                    "left": int(bounds["left"]) + n_ox,
                                    "top": int(bounds["top"]) + n_oy,
                                    "width": n_rw,
                                    "height": n_rh,
                                },
                                "roiOffset": (n_ox, n_oy),
                                "fullSize": (win_w, win_h),
                            }
                    slept_ok, s_code, s_msg = self._wait_after_click(
                        wait_ms=wait_ms,
                        clicked_currency=clicked_currency,
                        before_thumb=before_thumb,
                        repaint_rect=repaint_rect,
                        roi_capture_spec=roi_probe_spec,
                        prev_affix_lines=list(obs.get("affixLines") or []),
                        body_region=obs.get("bodyRegion"),
                        engine=engine,
                        grabber=grabber,
                        card_identity=locked_card_identity,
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

        final_speed = _speed_metrics()
        # 命中/停机瞬间第一时间输出 stopped 事件并 flush，绝不让系统提示音阻塞命中浮窗弹出！
        self.emit(
            "stopped",
            stopCode=stop_code,
            reason=stop_reason,
            operations=self.operations,
            observation=last_observation,
            decision=last_decision,
            windowBounds=last_window_bounds,
            cardScreenRegion=card_screen_region,
            matchedScreenRegions=matched_screen_regions if stop_code == "matched" else [],
            autoTriggered=auto_triggered,
            triggeredPoint=triggered_point,
            alreadyPreviewed=bool(match_already_previewed and stop_code == "matched"),
            **({"matchTiming": {**match_timing, "emittedAt": time.time_ns() // 1_000_000}} if stop_code == "matched" else {}),
            diagnostic=(
                last_round_diag
                if stop_code in ("card_lost", "missing_currency", "ambiguous_cards", "result_unknown", "ocr_failed", "runtime_error")
                else None
            ),
            **final_speed,
        )
        if self.play_sound:
            play_windows_beep("ok" if stop_code == "matched" else "error")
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
            "diagnostic": (
                last_round_diag
                if stop_code in ("card_lost", "missing_currency", "ambiguous_cards", "result_unknown", "ocr_failed", "runtime_error")
                else None
            ),
            **final_speed,
        }


def run_worker_loop() -> int:
    """常驻 worker：预热 RapidOCR 与通货模板（单所有者串行安全 + 分段计时与非空自检），支持 roll / stop / refresh_language / shutdown。"""
    try:
        ensure_thread_pmv2_dpi_awareness()
    except Exception:
        pass
    shutdown_event = threading.Event()
    current_stop_event = threading.Event()
    worker_lock = threading.Lock()
    active_thread: threading.Thread | None = None
    active_session_ref: list[MapMechanicRollerSession | None] = [None]
    active_transport_ref: list[RemoteHostStepTransport | None] = [None]
    language_state: dict[str, Any] = {"language": "zh"}

    def _cancel_active() -> None:
        current_stop_event.set()
        sess = active_session_ref[0]
        if sess is not None:
            try:
                sess.cancel_active_step()
            except Exception:
                pass

    def _on_signal(_signum=None, _frame=None):
        _cancel_active()
        shutdown_event.set()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    watchdog = ParentWatchdog(
        on_exit=lambda _reason=None: _on_signal(),
        watch_parent_pid=True,
        watch_stdin=False,
    ).start()

    worker_grabber = None
    try:
        lowered_priority = _set_windows_process_priority(_BELOW_NORMAL_PRIORITY_CLASS)
        warmup_t0 = time.monotonic()
        try:
            t_tpl0 = time.monotonic()
            load_currency_templates()
            tpl_ms = round((time.monotonic() - t_tpl0) * 1000.0, 2)

            t_eng0 = time.monotonic()
            engine = get_ocr_engine()
            eng_ms = round((time.monotonic() - t_eng0) * 1000.0, 2)

            raw_self_check = warmup_ocr_engine(engine)
            self_check = (
                raw_self_check
                if isinstance(raw_self_check, dict)
                else {
                    "recWarmupMs": 0.0,
                    "detWarmupMs": 0.0,
                    "recSelfCheckOk": True,
                    "detSelfCheckOk": True,
                }
            )

            t_cap0 = time.monotonic()
            try:
                worker_grabber = create_screen_capturer()
            except Exception:
                worker_grabber = None
            cap_ms = round((time.monotonic() - t_cap0) * 1000.0, 2)
        except Exception as warmup_err:
            emit("error", error=f"OCR 模型预热自检失败：{warmup_err}", errorCode="WARMUP_FAILED")
            return 1
        finally:
            if lowered_priority:
                _set_windows_process_priority(_NORMAL_PRIORITY_CLASS)

        global _WORKER_OCR_INIT_COUNT
        _WORKER_OCR_INIT_COUNT += 1
        total_warmup_ms = round((time.monotonic() - warmup_t0) * 1000.0, 2)
        proc_elevated = is_process_elevated(os.getpid())
        emit(
            "ready",
            pid=os.getpid(),
            ocrInitCount=_WORKER_OCR_INIT_COUNT,
            processElevated=bool(proc_elevated) if proc_elevated is not None else None,
            timings={
                "templatesMs": tpl_ms,
                "engineInitMs": eng_ms,
                "recWarmupMs": self_check.get("recWarmupMs", 0.0),
                "detWarmupMs": self_check.get("detWarmupMs", 0.0),
                "capturerMs": cap_ms,
                "totalMs": total_warmup_ms,
            },
            readiness={
                "recReady": bool(self_check.get("recSelfCheckOk")),
                "detReady": bool(self_check.get("detSelfCheckOk")),
            },
            selfCheck=self_check,
        )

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
                _cancel_active()
                shutdown_event.set()
                break
            if cmd == "mechanic_step_receipt":
                transport_now = active_transport_ref[0]
                if transport_now is not None:
                    transport_now.deliver_receipt(
                        str(cmd_msg.get("stepRequestId") or ""),
                        cmd_msg.get("receipt") if isinstance(cmd_msg.get("receipt"), dict) else {},
                    )
                continue
            if cmd == "host_disconnected":
                transport_now = active_transport_ref[0]
                if transport_now is not None:
                    transport_now.mark_disconnected(str(cmd_msg.get("reason") or "高权限输入通道连接已断开"))
                _cancel_active()
                continue
            if cmd == "stop":
                _cancel_active()
                # 等待本地执行端确认不再注入且所有按键均已释放（最多 200ms）；
                # 远端 elevated_host 模式由主进程直接等待 Host 撤销确认，不阻塞 stdin 线程以便立即投递迟到回执。
                input_released = True
                sess_now = active_session_ref[0]
                if sess_now is not None and hasattr(sess_now, "step_executor"):
                    if isinstance(sess_now.step_executor, RemoteHostStepExecutor):
                        input_released = bool(sess_now.step_executor.is_input_idle())
                    else:
                        input_released = False
                        ack_deadline = time.monotonic() + 0.20
                        while time.monotonic() < ack_deadline:
                            if sess_now.step_executor.is_input_idle():
                                input_released = True
                                break
                            time.sleep(0.005)
                        if not input_released:
                            input_released = bool(sess_now.step_executor.is_input_idle())
                emit(
                    "stop_ack",
                    requestId=req_id,
                    inputFrozen=True,
                    inputReleased=bool(input_released),
                )
                continue
            if cmd == "refresh_language":
                target_lang = str(cmd_msg.get("language") or language_state["language"] or "zh")
                vision_lang = refresh_vision_language_state(target_lang)
                language_state["language"] = vision_lang["language"]
                language_state["revision"] = vision_lang["revision"]
                language_state["recordCount"] = vision_lang["recordCount"]
                language_state["updatedAt"] = time.time_ns() // 1_000_000
                emit(
                    "language_refreshed",
                    requestId=req_id,
                    language=language_state["language"],
                    revision=language_state["revision"],
                    recordCount=language_state["recordCount"],
                )
                continue
            if cmd == "roll":
                with worker_lock:
                    if active_thread is not None and active_thread.is_alive():
                        emit("error", requestId=req_id, error="自动洗词已在运行中")
                        continue
                    current_stop_event = threading.Event()
                    local_stop = current_stop_event
                    cfg = dict(cmd_msg.get("config") or {})
                    run_id = str(cmd_msg.get("runId") or req_id or "")
                    input_mode = str(cmd_msg.get("inputMode") or cfg.get("inputMode") or "local").strip().lower()
                    if cmd_msg.get("sessionId") and not cfg.get("sessionId"):
                        cfg["sessionId"] = cmd_msg.get("sessionId")
                    if cmd_msg.get("sessionGeneration") and not cfg.get("sessionGeneration"):
                        cfg["sessionGeneration"] = cmd_msg.get("sessionGeneration")
                    cfg["inputMode"] = input_mode

                    def _emit_run_event(ev_name: str, **ev_fields: Any) -> None:
                        if run_id and "runId" not in ev_fields:
                            ev_fields["runId"] = run_id
                        emit(ev_name, **ev_fields)

                    remote_transport = (
                        RemoteHostStepTransport(_emit_run_event, run_id=run_id)
                        if input_mode == "elevated_host"
                        else None
                    )
                    active_transport_ref[0] = remote_transport

                    def _runner():
                        try:
                            if input_mode == "elevated_host":
                                session = MapMechanicRollerSession(
                                    cfg,
                                    stop_event=local_stop,
                                    engine=engine,
                                    emit_fn=_emit_run_event if run_id else emit,
                                    input_mode=input_mode,
                                    remote_step_transport=remote_transport,
                                )
                            else:
                                session = MapMechanicRollerSession(
                                    cfg,
                                    stop_event=local_stop,
                                    engine=engine,
                                )
                                if run_id and hasattr(session, "emit"):
                                    session.emit = _emit_run_event
                            active_session_ref[0] = session
                            if worker_grabber is not None and hasattr(session, "grabber") and session.grabber is None:
                                session.grabber = worker_grabber
                            session.run_roll()
                        except Exception as exc:
                            _emit_run_event(
                                "stopped",
                                stopCode="runtime_error",
                                reason=f"自动洗词异常退出：{exc}",
                                operations=0,
                            )
                        finally:
                            active_session_ref[0] = None
                            if active_transport_ref[0] is remote_transport:
                                active_transport_ref[0] = None

                    active_thread = threading.Thread(target=_runner, name="map-mechanic-roll", daemon=True)
                    active_thread.start()
                continue
    finally:
        _cancel_active()
        if active_thread is not None and active_thread.is_alive():
            active_thread.join(timeout=2.0)
        if worker_grabber is not None:
            try:
                worker_grabber.close()
            except Exception:
                pass
            worker_grabber = None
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
    parser.add_argument("--mode", choices=("worker", "roll", "offline"), default="worker")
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
    result = session.run_roll()
    return 0 if result.get("success") else 0


if __name__ == "__main__":
    raise SystemExit(main())
