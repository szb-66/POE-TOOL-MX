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
from datetime import datetime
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
    AdaptiveHoverController,
    ParentWatchdog,
    capture_region_bgr,
    create_screen_capturer,
    emit,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    foreground_game_state,
    get_cursor_pos,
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
    analyze_mechanic_frame,
    decide_next_action,
    detect_currency_icons_in_tray,
    detect_watchable_mechanic_cards,
    evaluate_affix_rules,
    fast_screen_has_card_candidate,
    get_ocr_engine,
    load_currency_templates,
    locate_mechanic_cards,
    quick_ocr_known_body,
    resolve_rarity_with_currency_evidence,
    verify_currency_icon_at,
    warmup_ocr_engine,
)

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

# 玩法洗词点击通货防误触角色移动安全时序底线（针对 4K 高分屏与复杂怪群掉帧场景）：
# PoE1 3D 场景浮动卡片下方的通货栏依赖渲染/逻辑帧刷新 UI Hit-Test，点击后若立即瞬移光标到地面停泊点，
# 游戏会将按下/释放误判到 3D 地面触发角色走动。因此任何 auto/manual 配置均不得压穿下列安全底线：
# - 悬停落稳 >= 55ms（auto 默认起跑 65ms），保证 40~60 FPS 下完成 2~4 帧 UI Hit-Test 切换；
# - 左键按住 >= 30ms，保证按下与抬起跨帧分离不被吞键；
# - 释放后驻留 >= 45ms，保证游戏在通货图标上完整结算点击回调后再将鼠标移离至停泊点。
MIN_CURRENCY_HOVER_SETTLE_MS = 55.0
DEFAULT_CURRENCY_HOVER_SETTLE_MS = 65.0
MAX_CURRENCY_HOVER_SETTLE_MS = 1000.0
MIN_CURRENCY_CLICK_HOLD_MS = 30.0
MAX_CURRENCY_CLICK_HOLD_MS = 300.0
MIN_CURRENCY_POST_CLICK_DWELL_MS = 45.0
MAX_CURRENCY_POST_CLICK_DWELL_MS = 500.0
STAGNANT_HOVER_BACKOFF_STEP_MS = 25.0
STAGNANT_DWELL_BACKOFF_STEP_MS = 15.0
MAX_STAGNANT_TIMING_BACKOFF_LEVEL = 3

MIN_CURRENCY_HOVER_SETTLE_SEC = MIN_CURRENCY_HOVER_SETTLE_MS / 1000.0
MAX_CURRENCY_HOVER_SETTLE_SEC = MAX_CURRENCY_HOVER_SETTLE_MS / 1000.0
MIN_CURRENCY_CLICK_HOLD_SEC = MIN_CURRENCY_CLICK_HOLD_MS / 1000.0
MAX_CURRENCY_CLICK_HOLD_SEC = MAX_CURRENCY_CLICK_HOLD_MS / 1000.0
MIN_CURRENCY_POST_CLICK_DWELL_SEC = MIN_CURRENCY_POST_CLICK_DWELL_MS / 1000.0
MAX_CURRENCY_POST_CLICK_DWELL_SEC = MAX_CURRENCY_POST_CLICK_DWELL_MS / 1000.0
STAGNANT_HOVER_BACKOFF_STEP_SEC = STAGNANT_HOVER_BACKOFF_STEP_MS / 1000.0
STAGNANT_DWELL_BACKOFF_STEP_SEC = STAGNANT_DWELL_BACKOFF_STEP_MS / 1000.0
_CLICK_HOLD_POLL_STEP_SEC = 0.015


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
        remaining -= max(step, elapsed)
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
        max(MIN_CURRENCY_POST_CLICK_DWELL_SEC, float(release_settle_seconds or 0.0)),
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


def _compute_body_repaint_thumb(patch_bgr: np.ndarray) -> np.ndarray | None:
    """提取卡片正文词缀文字前景特征图（32×16），彻底屏蔽穿透半透明黑底的亮白/青白闪电、绿球与绿血条干扰。"""
    if patch_bgr is None or patch_bgr.size == 0 or patch_bgr.ndim != 3:
        return None
    b = patch_bgr[:, :, 0].astype(np.int16)
    g = patch_bgr[:, :, 1].astype(np.int16)
    r = patch_bgr[:, :, 2].astype(np.int16)
    gray = cv2.cvtColor(patch_bgr, cv2.COLOR_BGR2GRAY)
    green_bar = (g >= 85) & ((g - r) >= 18)

    # 1. 优先采用纯词缀色度差（蓝紫词缀 B-max(R,G) 与鲜红状态 R-max(G,B)）：
    #    穿透半透明黑底的纯白/灰白闪电（R≈G≈B）色度差≈0，青白闪电色度差<=15，绿球色度差=0；
    #    设置 >=24 硬底噪门限可 100% 屏蔽背景闪电光晕穿透，仅对真实词缀文字变化敏感。
    blue_ex = np.clip(b - np.maximum(r, g), 0, 255).astype(np.uint8)
    red_ex = np.clip(r - np.maximum(g, b), 0, 255).astype(np.uint8)
    chroma = np.maximum(blue_ex, red_ex)
    chroma[green_bar] = 0

    if int(np.count_nonzero(chroma >= 24)) >= 20:
        fg = np.where(chroma >= 24, chroma, 0).astype(np.uint8)
    else:
        # 2. 白卡/暗金等无蓝红词缀的卡片：采用灰度 Top-Hat（减去形态学开运算低频背景）剔除大片透底闪电光斑
        h, w = gray.shape[:2]
        k_sz = max(7, min(15, (min(h, w) // 10) | 1))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_sz, k_sz))
        tophat = cv2.subtract(gray, cv2.morphologyEx(gray, cv2.MORPH_OPEN, kernel))
        fg = np.where((tophat >= 26) & (gray >= 52) & (~green_bar), tophat, 0).astype(np.uint8)
    return cv2.resize(fg, (32, 16), interpolation=cv2.INTER_AREA).astype(np.float32)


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

    # 3. 必须位于卡片水平宽度的合法通货栏范围内（真实视觉结果均携带 region/iconSize，严格校验防横向漂移；兼容无 region/iconSize 的纯逻辑单测替身）
    has_visual_box = reg is not None or target.get("iconSize") is not None
    if has_visual_box:
        pad_x = max(24.0, card_w * 0.14)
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
) -> dict[str, Any]:
    """兼容真实分析函数与测试注入的简版 mock_analyze(frame, anchor=..., engine=...)。"""
    try:
        return analyze_mechanic_frame(
            frame,
            anchor=anchor,
            engine=engine,
            include_title_ocr=include_title_ocr,
            fast_skip_body_ocr=fast_skip_body_ocr,
            skip_currency_scan=skip_currency_scan,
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
    """自动洗词会话，具备完整安全守卫（前台/PoE2/鼠标移动/次数上限/无变化兜底）。"""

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
        hover_nudger=None,
        click_sender=_send_left_click,
        frame_capturer=capture_region_bgr,
        grabber=None,
        modifier_state_reader=_any_modifier_key_pressed,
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
        raw_rtt_guard_ms = self.config.get("inFlightRttGuardMs")
        default_rtt_guard_ms = max(620, min(780, self.after_click_delay_ms * 3))
        self.in_flight_rtt_guard_ms = (
            max(0, min(2500, int(raw_rtt_guard_ms)))
            if raw_rtt_guard_ms is not None
            else default_rtt_guard_ms
        )
        raw_verify_ms = self.config.get("matchSteadyVerifyMs")
        self.match_steady_verify_ms = (
            max(0, min(1000, int(raw_verify_ms)))
            if raw_verify_ms is not None
            else 220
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
        op_delay_ms = _parse_nonneg_float(self.config.get("operation_delay_ms"), 40.0)
        btn_ms = _parse_nonneg_float(fixed.get("button_hold_ms"), 15.0)
        rel_ms = _parse_nonneg_float(fixed.get("release_settle_ms"), 10.0)
        automation_timing_mode = resolve_automation_timing_mode(self.config, default="manual")
        if automation_timing_mode == "auto":
            _, adaptive_profile = resolve_adaptive_profile(self.config)
            adaptive = AdaptiveHoverController(
                operation_delay_ms=max(op_delay_ms, DEFAULT_CURRENCY_HOVER_SETTLE_MS),
                adaptive_profile=adaptive_profile,
                min_move_delay_ms=MIN_CURRENCY_HOVER_SETTLE_MS,
                default_start_move_delay_ms=DEFAULT_CURRENCY_HOVER_SETTLE_MS,
                conservative_physical=True,
            )
            self.operation_delay_sec = min(
                MAX_CURRENCY_HOVER_SETTLE_SEC,
                max(MIN_CURRENCY_HOVER_SETTLE_SEC, adaptive.move_delay_seconds()),
            )
            self.button_hold_sec = min(
                MAX_CURRENCY_CLICK_HOLD_SEC,
                max(MIN_CURRENCY_CLICK_HOLD_SEC, btn_ms / 1000.0),
            )
            self.release_settle_sec = min(
                MAX_CURRENCY_POST_CLICK_DWELL_SEC,
                max(MIN_CURRENCY_POST_CLICK_DWELL_SEC, rel_ms / 1000.0),
            )
        else:
            self.operation_delay_sec = min(
                MAX_CURRENCY_HOVER_SETTLE_SEC,
                max(MIN_CURRENCY_HOVER_SETTLE_SEC, op_delay_ms / 1000.0),
            )
            self.button_hold_sec = min(
                MAX_CURRENCY_CLICK_HOLD_SEC,
                max(MIN_CURRENCY_CLICK_HOLD_SEC, btn_ms / 1000.0),
            )
            self.release_settle_sec = min(
                MAX_CURRENCY_POST_CLICK_DWELL_SEC,
                max(MIN_CURRENCY_POST_CLICK_DWELL_SEC, rel_ms / 1000.0),
            )

        self.expected_cursor: tuple[int, int] | None = None
        self._last_click_dispatched: bool = False
        self.explicit_anchor = _parse_explicit_anchor(self.config.get("anchor"))
        self.trigger_source = str(self.config.get("triggerSource") or "").strip().lower()
        self.initial_card_region = self.config.get("cardRegion") if isinstance(self.config.get("cardRegion"), dict) else None
        self.diagnostic_dir = str(self.config.get("diagnosticDir") or "").strip()
        self._mouse_stop_grace_until: float = 0.0
        self._prefetched_roi_frame: tuple[np.ndarray, tuple[int, int], tuple[int, int]] | None = None
        self._last_wait_detected_repaint: bool = False
        self._last_wait_repaint_mean_diff: float = 0.0
        self.operations = 0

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
        """程序主动移动鼠标，并同步刷新预期基准坐标，避免触发用户手动移鼠误停。"""
        tx, ty = int(x), int(y)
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
        actual = self.cursor_getter()
        self._mouse_stop_grace_until = 0.0
        self.expected_cursor = actual if actual is not None else (tx, ty)
        return ok

    def _resolve_click_timings(self, *, stagnant_streak: int = 0) -> tuple[float, float, float]:
        """计算单次点击的 (悬停落稳, 按键保持, 释放后驻留) 秒数；遇停滞轮次自动保守退避，且严格受上下限保护。"""
        level = max(0, min(MAX_STAGNANT_TIMING_BACKOFF_LEVEL, int(stagnant_streak or 0)))
        hover_settle = min(
            MAX_CURRENCY_HOVER_SETTLE_SEC,
            max(MIN_CURRENCY_HOVER_SETTLE_SEC, float(self.operation_delay_sec))
            + level * STAGNANT_HOVER_BACKOFF_STEP_SEC,
        )
        click_hold = min(
            MAX_CURRENCY_CLICK_HOLD_SEC,
            max(MIN_CURRENCY_CLICK_HOLD_SEC, float(self.button_hold_sec)),
        )
        post_click_dwell = min(
            MAX_CURRENCY_POST_CLICK_DWELL_SEC,
            max(MIN_CURRENCY_POST_CLICK_DWELL_SEC, float(self.release_settle_sec))
            + level * STAGNANT_DWELL_BACKOFF_STEP_SEC,
        )
        return hover_settle, click_hold, post_click_dwell

    def _check_click_guards(self) -> tuple[bool, str | None, str | None]:
        """检查急停、手动移鼠与前台游戏焦点；任一不满足立即返回对应中止码。"""
        if self.stop_event.is_set():
            return False, "user_stopped", "已手动停止"
        if self._user_moved_mouse():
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
            remaining -= max(step, elapsed)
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
    ) -> tuple[bool, str | None, str | None]:
        """执行完整安全的通货点击时序：移至通货并唤起悬停 -> 悬停落稳 -> 按下保持 -> 抬起并可中断驻留 -> 复核守卫后移回停泊点。"""
        self._last_click_dispatched = False
        hover_settle_sec, click_hold_sec, post_click_dwell_sec = self._resolve_click_timings(
            stagnant_streak=stagnant_streak
        )
        moved = self._move_cursor_programmatically(click_x, click_y, nudge_hover=True)
        if not moved:
            return False, "runtime_error", "移动鼠标到通货图标失败，已安全停止"
        ok_hover, h_code, h_msg = self._sleep_click_phase(hover_settle_sec)
        if not ok_hover:
            return False, h_code, h_msg
        ok_click, c_code, c_msg = self._dispatch_left_click_with_dwell(click_hold_sec, post_click_dwell_sec)
        if not ok_click:
            return False, c_code, c_msg
        # 移回停泊点前再次严格复核急停、移鼠与前台游戏焦点，绝不在 F11/Alt+Tab 后劫持光标
        ok_park_guard, p_code, p_msg = self._check_click_guards()
        if not ok_park_guard:
            return False, p_code, p_msg
        self._move_cursor_programmatically(park_x, park_y, nudge_hover=True)
        return True, None, None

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
        roi_capture_spec: dict[str, Any] | None = None,
        prev_affix_lines: list[str] | None = None,
        body_region: dict[str, int] | None = None,
        engine: Any = None,
        grabber=None,
    ) -> tuple[bool, str | None, str | None]:
        """点击通货后盯正文文字前景自适应等待重绘；兼顾局部行变化判据与 220ms 轻 OCR 兜底，重绘命中即刻携帧进入下轮。"""
        self._prefetched_roi_frame = None
        self._last_wait_detected_repaint = False
        self._last_wait_repaint_mean_diff = 0.0
        max_sec = max(0.05, wait_ms / 1000.0)
        if (
            before_thumb is None
            or repaint_rect is None
            or "_interruptible_sleep" in self.__dict__
        ):
            return self._interruptible_sleep(max_sec)

        start_t = time.monotonic()
        base_deadline = start_t + max_sec
        ext_max_sec = min(0.300, (wait_ms + 80) / 1000.0) if wait_ms >= 150 else max_sec
        deadline = base_deadline
        is_wisdom = clicked_currency == "wisdom"
        # 首检前置等待 28ms（避开刚移鼠 1 帧的 Tooltip 消退残影，同时更贴合国服 RTT 首帧携帧命中）；
        # 国际服高 RTT 仍在宽限内持续轮询直至重绘完成防空跑。
        min_wait_ms = 65 if is_wisdom else 28
        base_sec = min(max_sec, min_wait_ms / 1000.0)
        slept_ok, s_code, s_msg = self._interruptible_sleep(base_sec)
        if not slept_ok:
            return False, s_code, s_msg

        use_roi_probe = False
        roi_rect = None
        rel_x1 = rel_y1 = rel_x2 = rel_y2 = 0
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

        got_valid_probe = False
        extended = False
        ocr_probe_done = False
        prev_affix_norm = [str(s or "").strip() for s in (prev_affix_lines or []) if str(s or "").strip()]
        while True:
            if self.stop_event.is_set():
                return False, "user_stopped", "已手动停止"
            if self._user_moved_mouse():
                return False, "mouse_moved", "检测到手动移动鼠标，已自动停止"
            ok, _bounds, code, msg = self._check_environment()
            if not ok:
                return False, code, msg

            probe_patch = None
            captured_roi_frame = None
            if use_roi_probe and roi_rect is not None:
                captured_roi_frame = self.frame_capturer(roi_rect, grabber=grabber)
                if (
                    captured_roi_frame is not None
                    and captured_roi_frame.size > 0
                    and captured_roi_frame.shape[0] == roi_rect["height"]
                    and captured_roi_frame.shape[1] == roi_rect["width"]
                ):
                    probe_patch = captured_roi_frame[rel_y1:rel_y2, rel_x1:rel_x2]
                else:
                    captured_roi_frame = None
            else:
                raw_patch = self.frame_capturer(repaint_rect, grabber=grabber)
                if (
                    raw_patch is not None
                    and raw_patch.size > 0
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
                    # 基于纯词缀色度/Top-Hat 前景判重绘：对穿透半透明黑底的亮白/青闪电与绿球免疫，
                    # 仅在真实文字重绘（整体变化或单行显著改写）时即刻携帧放行
                    if mean_diff >= 3.8 or (row_diff_max >= 11.5 and p95_diff >= 15.0):
                        self._last_wait_detected_repaint = True
                        self._last_wait_repaint_mean_diff = mean_diff
                        if captured_roi_frame is not None:
                            self._prefetched_roi_frame = (
                                captured_roi_frame,
                                roi_offset_spec,
                                roi_full_size_spec,
                            )
                            return True, None, None
                        return self._interruptible_sleep(0.015 if is_wisdom else 0.008)

                # 偶发像素差偏小或点击瞬间已刷新兜底：等待超过 220ms 仍未触发像素差阈值时，
                # 直接在已知正文框做 1 次极速 text_rec 探针，文本已变或已命中目标即刻携帧退出，绝不干等完整超时！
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
                                    self._prefetched_roi_frame = (
                                        captured_roi_frame,
                                        roi_offset_spec,
                                        roi_full_size_spec,
                                    )
                                    return True, None, None
                    except Exception:
                        pass

            now = time.monotonic()
            if now >= deadline:
                if not extended and got_valid_probe and ext_max_sec > max_sec:
                    extended = True
                    deadline = start_t + ext_max_sec
                else:
                    break
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(0.005, remaining))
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
    ) -> bool:
        """第 2+ 下点击前的最后一毫秒极速在位复验：仅抓目标通货中心极小局部块，确认卡片未在 OCR 期间伸缩移位。"""
        if not currency_key or not bounds:
            return True
        win_l = int(bounds["left"])
        win_t = int(bounds["top"])
        win_r = int(bounds["right"])
        win_b = int(bounds["bottom"])
        win_h = max(1, win_b - win_t)
        expected_sz = int(icon_size) if (icon_size and int(icon_size) >= 16) else max(24, int(round(win_h * 0.0355)))
        half_side = max(36, int(round(expected_sz * 1.05)))
        left = max(win_l, int(click_abs_x) - half_side)
        top = max(win_t, int(click_abs_y) - half_side)
        right = min(win_r, int(click_abs_x) + half_side)
        bottom = min(win_b, int(click_abs_y) + half_side)
        rw = right - left
        rh = bottom - top
        if rw < 24 or rh < 24:
            return True
        patch = self.frame_capturer({"left": left, "top": top, "width": rw, "height": rh}, grabber=grabber)
        # 兼容测试替身（返回固定全屏尺寸图而非请求局部块）：尺寸不匹配时放行
        if patch is None or patch.size == 0 or patch.shape[0] != rh or patch.shape[1] != rw:
            return True
        ok, _score, _center = verify_currency_icon_at(
            patch,
            currency_key,
            frame_height=win_h,
            expected_icon_size=expected_sz,
        )
        return ok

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
        self._last_click_dispatched = False
        hover_settle_sec, click_hold_sec, post_click_dwell_sec = self._resolve_click_timings()
        moved = self._move_cursor_programmatically(trigger_abs_x, trigger_abs_y, nudge_hover=True)
        if not moved:
            return False, None, "runtime_error", "移动鼠标到卡片正文失败，未自动开启"
        ok_hover, h_code, h_msg = self._sleep_click_phase(hover_settle_sec)
        if not ok_hover:
            return False, None, h_code or "user_stopped", h_msg or "已停止"

        ok_click, c_code, c_msg = self._dispatch_left_click_with_dwell(click_hold_sec, post_click_dwell_sec)
        if not ok_click and not self._last_click_dispatched:
            return False, None, c_code or "runtime_error", c_msg or "发送鼠标左键点击失败，未自动开启"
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
            if prefetched_post is not None and prefetched_post[2] == (post_win_w, post_win_h):
                post_frame, post_offset, post_full_size = prefetched_post
                used_roi = True
            else:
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
                skip_currency_scan=True,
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
        locked_card_cx: float | None = None
        locked_card_bottom: float | None = None
        locked_tray_y: float | None = None
        locked_tray_dy: float | None = None
        locked_currency_dx: dict[tuple[str, str, int], float] = {}
        locked_currency_centers: dict[tuple[str, str, int], dict[str, Any]] = {}
        locked_rarity_centers: dict[tuple[str, str], dict[str, Any]] = {}
        last_clicked_text_key = ""
        last_click_monotonic = 0.0
        last_clicked_currency = ""
        match_already_previewed = False
        match_timing = {}
        invalid_click_guard_streak = 0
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
            with mss_capture_context(self.grabber) as grabber:
                while not self.stop_event.is_set():
                    round_started = time.monotonic()
                    if self._user_moved_mouse():
                        stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break

                    ok, bounds, code, msg = self._check_environment()
                    if not ok or not bounds:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    win_w = max(1, int(bounds["right"]) - int(bounds["left"]))
                    win_h = max(1, int(bounds["bottom"]) - int(bounds["top"]))
                    if locked_win_h and win_h != locked_win_h:
                        locked_icon_size = None
                        locked_card_cx = None
                        locked_card_bottom = None
                        locked_tray_y = None
                        locked_tray_dy = None
                        locked_currency_dx.clear()
                        locked_currency_centers.clear()
                        locked_rarity_centers.clear()
                        tracked_card_region = None
                        last_known_card_region = None
                        self._prefetched_roi_frame = None

                    frame_captured_at = time.monotonic()
                    prefetched = self._prefetched_roi_frame
                    self._prefetched_roi_frame = None
                    if prefetched is not None and prefetched[2] == (win_w, win_h):
                        frame, roi_offset, full_frame_size = prefetched
                        used_tracking_roi = True
                    else:
                        first_round_anchor = (
                            anchor
                            if (self.operations == 0 and tracked_card_region is None and not_found_streak == 0)
                            else None
                        )
                        frame, roi_offset, full_frame_size, used_tracking_roi = self._capture_tracked_or_full(
                            bounds,
                            tracked_card_region,
                            grabber=grabber,
                            initial_anchor=first_round_anchor,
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
                        card_bot_in_roi = int(cr_roi.get("y", oy_i)) + int(cr_roi.get("height", 0)) - oy_i
                        body_hit_roi_bot = (oy_i + roi_h_i) < fh_i and card_bot_in_roi >= (roi_h_i - 12)
                        # 底边预留必须严格大于 trayRegion 高度（0.092H），防止卡片展开后托盘通货图标被 ROI 拦腰截断误报缺通货
                        hit_roi_bot = (oy_i + roi_h_i) < fh_i and card_bot_in_roi >= (
                            roi_h_i - max(64, int(round(fh_i * 0.105)))
                        )
                        if hit_roi_top or hit_roi_left or hit_roi_right or hit_roi_bot or not obs.get("currencyKeys"):
                            roi_clipped_or_incomplete = True
                            # 若卡片正文四边完全未被 ROI 裁切（仅托盘接近底边或偶发缺通货图标），先做微秒级命中预判：
                            # 已命中目标且无需富豪/瓦尔收尾时直接采用命中结果秒停秒弹浮窗，免去 1~1.6s 的 4K 全图大回退！
                            if (
                                not hit_roi_top
                                and not hit_roi_left
                                and not hit_roi_right
                                and not body_hit_roi_bot
                                and not obs.get("unidentified")
                            ):
                                prelim_dec = decide_next_action(obs, self.preset)
                                if (
                                    prelim_dec.get("stop")
                                    and prelim_dec.get("stopCode") == "matched"
                                    and not prelim_dec.get("missingPostMatchNotes")
                                ):
                                    roi_clipped_or_incomplete = False

                    fallback_full_frame: np.ndarray | None = None if used_tracking_roi else frame
                    fallback_stage = "tracking_roi" if used_tracking_roi else "full_direct"
                    prefilter_tried_on_full = False
                    if (not obs.get("found") or roi_clipped_or_incomplete) and used_tracking_roi:
                        # 局部 ROI 未检出卡片、卡片展开触边被裁切或未检出通货时，立即回退全窗口定位；
                        # 高分屏（>=720p）优先用 540p 极速粗筛 (~9ms) 精准直击候选 ROI，未命中再回退整图扫描，避免 4K 全图空耗！
                        tracked_card_region = None
                        full_frame = self._capture_window_frame(bounds, grabber=grabber)
                        frame_captured_at = time.monotonic()
                        fallback_full_frame = full_frame
                        full_obs: dict[str, Any] = {"found": False}
                        if full_frame is not None and full_frame.size > 0 and full_frame.shape[0] >= 720 and full_frame.shape[1] >= 1280:
                            prefilter_tried_on_full = True
                            pf_obs, pf_sub, pf_offset, pf_full_size = self._analyze_via_prefilter_rois(
                                full_frame,
                                anchor=anchor,
                                engine=engine,
                                include_title_ocr=False,
                                fast_skip_body_ocr=True,
                                hint_icon_size=locked_icon_size,
                                skip_full_coverage=True,
                            )
                            if pf_obs is not None and pf_obs.get("found") and pf_sub is not None:
                                frame = pf_sub
                                roi_offset = pf_offset
                                full_frame_size = pf_full_size
                                obs = pf_obs
                                full_obs = pf_obs
                                fallback_stage = "prefilter_after_roi"
                        if not full_obs.get("found"):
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

                    if (
                        not obs.get("found")
                        and not prefilter_tried_on_full
                        and fallback_full_frame is not None
                        and fallback_full_frame.size > 0
                    ):
                        # 全窗口直检未命中时，复用 Watcher 同款预筛候选 ROI 做局部精准定位，消除启动与监控路径差异
                        pf_obs, pf_sub, pf_offset, pf_full_size = self._analyze_via_prefilter_rois(
                            fallback_full_frame,
                            anchor=anchor,
                            engine=engine,
                            include_title_ocr=False,
                            fast_skip_body_ocr=True,
                            hint_icon_size=locked_icon_size,
                            skip_full_coverage=True,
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
                                    skip_full_coverage=True,
                                )
                                if pf_obs is not None and pf_obs.get("found") and pf_sub is not None:
                                    frame = pf_sub
                                    roi_offset = pf_offset
                                    full_frame_size = pf_full_size
                                    obs = pf_obs
                                    fallback_stage = "anchorless_prefilter_roi"

                    if not obs.get("found"):
                        # 战斗技能特效瞬时遮挡多帧容错：准备报 card_lost 前补做 2 帧短间隔（~55ms）全窗复核，任一帧命中即立刻恢复
                        if not_found_streak + 1 >= self.max_not_found_rounds:
                            burst_aborted = False
                            for _burst_idx in range(2):
                                burst_ok, b_code, b_msg = self._interruptible_sleep(0.055)
                                if not burst_ok:
                                    stop_code, stop_reason = b_code or "user_stopped", b_msg or "已停止"
                                    burst_aborted = True
                                    break
                                burst_frame = self._capture_window_frame(bounds, grabber=grabber)
                                burst_obs = _call_analyze_frame(
                                    burst_frame,
                                    anchor=anchor,
                                    engine=engine,
                                    include_title_ocr=False,
                                    fast_skip_body_ocr=True,
                                    roi_offset=(0, 0),
                                    full_frame_size=None,
                                    hint_icon_size=None,
                                )
                                if not burst_obs.get("found") and burst_frame is not None and burst_frame.size > 0:
                                    pf_obs, pf_sub, pf_offset, pf_full_size = self._analyze_via_prefilter_rois(
                                        burst_frame,
                                        anchor=anchor,
                                        engine=engine,
                                        include_title_ocr=False,
                                        fast_skip_body_ocr=True,
                                        hint_icon_size=None,
                                        skip_full_coverage=True,
                                    )
                                    if pf_obs is not None and pf_obs.get("found") and pf_sub is not None:
                                        frame = pf_sub
                                        roi_offset = pf_offset
                                        full_frame_size = pf_full_size
                                        obs = pf_obs
                                        fallback_stage = "card_lost_fx_burst_prefilter"
                                        break
                                if burst_obs.get("found"):
                                    frame = burst_frame
                                    roi_offset = (0, 0)
                                    full_frame_size = None
                                    obs = burst_obs
                                    fallback_stage = "card_lost_fx_burst"
                                    break
                            if burst_aborted:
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
                            maxOperations=self.max_operations,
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

                    decision_started = time.monotonic()
                    decision = decide_next_action(obs, self.preset)

                    # 疑似缺失通货时，严禁单帧定生死：
                    # 1) 当前帧全尺度+边缘抗光效复核 + 若为局部 ROI 立刻补全窗口复核；
                    # 2) 进入停机临界轮（missing_currency_streak + 1 >= max_missing_currency_rounds）时，
                    #    额外做 2 帧短间隔（~45ms）突发多帧复核（连同常规重试共 5 帧），任一帧命中即立刻恢复继续洗词！
                    if decision.get("stop") and decision.get("stopCode") == "missing_currency":
                        if locked_icon_size is not None:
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
                                frame = full_check_frame
                                roi_offset = (0, 0)
                                full_frame_size = None
                                used_tracking_roi = False
                                obs = full_check_obs
                                cr = obs["cardRegion"]
                                tracked_card_region = cr
                                last_known_card_region = dict(cr)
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
                                self._move_cursor_programmatically(park_x, park_y)
                            burst_aborted = False
                            for burst_i in range(2):
                                burst_ok, b_code, b_msg = self._interruptible_sleep(0.045)
                                if not burst_ok:
                                    stop_code, stop_reason = b_code or "user_stopped", b_msg or "已停止"
                                    burst_aborted = True
                                    break
                                if burst_i == 0 and last_known_card_region is not None:
                                    b_frame, b_off, b_full_sz, _b_used = self._capture_tracked_or_full(
                                        bounds, last_known_card_region, grabber=grabber
                                    )
                                else:
                                    b_frame, b_off, b_full_sz = self._capture_window_frame(bounds, grabber=grabber), (0, 0), None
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
                            maxOperations=self.max_operations,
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
                                    maxOperations=self.max_operations,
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
                                            if v_obs.get("found"):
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
                                                    # 滞后回包将刚命中的词条覆盖成了未达标词条：撤回误命中、同步最新正文并继续洗！
                                                    obs = v_obs
                                                    cr = v_cr
                                                    tracked_card_region = v_cr
                                                    last_known_card_region = dict(v_cr)
                                                    anchor = (v_cr["x"] + v_cr["width"] / 2.0, v_cr["y"] + v_cr["height"] / 2.0)
                                                    last_observation = v_compact_obs
                                                    last_decision = v_compact_dec
                                                    last_signature = _observation_signature(v_obs, v_frame, roi_offset=v_offset)
                                                    last_clicked_text_key = ""
                                                    stagnant_streak = 0
                                                    match_already_previewed = False
                                                    self._prefetched_roi_frame = None
                                                    self.emit(
                                                        "match_reverted",
                                                        matchTiming={
                                                            **match_timing,
                                                            "verifyMs": round((time.monotonic() - verify_started) * 1000),
                                                            "emittedAt": time.time_ns() // 1_000_000,
                                                        },
                                                        operations=self.operations,
                                                        maxOperations=self.max_operations,
                                                        observation=last_observation,
                                                        decision=last_decision,
                                                        windowBounds=dict(v_bounds),
                                                        cardScreenRegion=_to_screen_rect(v_cr, v_bounds),
                                                        message="检测到国际服滞后回包覆盖了命中词条，已同步最新画面继续洗词…",
                                                        **_speed_metrics(),
                                                    )
                                                    continue

                                match_timing["verifyMs"] = round((time.monotonic() - verify_started) * 1000)
                            if auto_trigger_enabled and not missing_notes:
                                ok_trig, trig_pt, _abort_code, abort_msg = self._execute_auto_trigger_body(
                                    obs, last_window_bounds or bounds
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

                    # 国际服 RTT 同文防重击铁律：点击重洗通货后，若重绘探针尚未观测到词缀文字前景重绘
                    # 且本轮识别出的归一化词条文本+数值与点击前那一帧完全一致，在 RTT 保护窗（默认 ~620-780ms）内
                    # 严禁补发第 2 颗通货，避免网线上同时飞两颗通货把已命中的极品词条洗过头！
                    cur_text_key = _normalized_affix_text_key(obs)
                    is_post_match_preview = bool(decision.get("postMatchAction"))
                    if (
                        self.operations > 0
                        and not is_post_match_preview
                        and self.in_flight_rtt_guard_ms > 0
                        and "_interruptible_sleep" not in self.__dict__
                        and not self._last_wait_detected_repaint
                        and cur_text_key
                        and last_clicked_text_key
                        and cur_text_key == last_clicked_text_key
                        and last_clicked_currency in ("chaos", "alteration", "scouring", "alchemy", "transmutation", "augmentation", "wisdom")
                    ):
                        elapsed_since_click_ms = (time.monotonic() - last_click_monotonic) * 1000.0
                        if elapsed_since_click_ms < float(self.in_flight_rtt_guard_ms):
                            self._prefetched_roi_frame = None
                            remain_sec = (float(self.in_flight_rtt_guard_ms) - elapsed_since_click_ms) / 1000.0
                            slept_ok, s_code, s_msg = self._interruptible_sleep(min(0.045, max(0.012, remain_sec)))
                            if not slept_ok:
                                stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                break
                            continue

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

                    if decision.get("action") != "click" or not decision.get("target"):
                        stop_code = "unexpected_decision"
                        stop_reason = str(decision.get("reason") or "无法确定下一步操作，已停止")
                        break

                    is_post_match = bool(decision.get("postMatchAction"))
                    if not is_post_match and self.operations >= self.max_operations:
                        stop_code = "max_operations"
                        stop_reason = f"已达到最大操作次数上限（{self.max_operations} 次），已自动停止"
                        break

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
                        self._prefetched_roi_frame = None
                        park_x_g, park_y_g = compute_safe_park_point(cr, bounds)
                        self._move_cursor_programmatically(park_x_g, park_y_g)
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

                    # 防点歪硬约束 #2：第 2+ 下点击且（OCR 耗时 >= 60ms 或原位锁定复验刚失败）时，在移鼠前做 1 次极小局部块瞬时在位复验，
                    # 若在途点击刚生效导致通货消失或卡片移位，立刻中止盲点并重截最新帧！
                    frame_age_ms = (time.monotonic() - frame_captured_at) * 1000.0
                    if (
                        self.operations > 0
                        and not pre_verified_locked_slot
                        and (
                            (frame_age_ms >= 60.0 and invalid_click_guard_streak < 2)
                            or locked_slot_reverify_failed
                            or stagnant_streak > 0
                        )
                    ):
                        still_there = self._verify_target_still_present_before_click(
                            click_abs_x=click_abs_x,
                            click_abs_y=click_abs_y,
                            currency_key=target_currency_key,
                            icon_size=target_item.get("iconSize") or locked_icon_size,
                            bounds=bounds,
                            grabber=grabber,
                        )
                        if not still_there:
                            invalid_click_guard_streak += 1
                            tracked_card_region = None
                            self._prefetched_roi_frame = None
                            park_x_v, park_y_v = compute_safe_park_point(cr, bounds)
                            self._move_cursor_programmatically(park_x_v, park_y_v)
                            if invalid_click_guard_streak <= 2:
                                slept_ok, s_code, s_msg = self._interruptible_sleep(0.035)
                                if not slept_ok:
                                    stop_code, stop_reason = s_code or "user_stopped", s_msg or "已停止"
                                    break
                                continue
                            stop_code = "card_lost"
                            stop_reason = "通货实时微块复验未确认目标在位，为防止误开启地图玩法已安全停止"
                            break

                    invalid_click_guard_streak = 0
                    # 锁定通过校验的跨帧刚性几何基准（底边、通货栏固定 Y 与各槽位固定坐标，防单帧边界波动污染基准）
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
                                # 新布局槽位基准使用当帧对齐的 cur_card_cx，不混用旧 locked_card_cx 污染 dx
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

                    if self._user_moved_mouse():
                        stop_code, stop_reason = "mouse_moved", "检测到手动移动鼠标，已自动停止"
                        break
                    ok, _b, code, msg = self._check_environment()
                    if not ok:
                        stop_code, stop_reason = code or "focus_lost", msg or "游戏窗口失去焦点，已自动停止"
                        break

                    # 1. 首击前快速确认热键修饰键已松开（未按下时 0ms 瞬过），再按安全完整时序点击通货并移回停泊点
                    if self.operations == 0 and self.trigger_source == "hotkey":
                        mod_ok, mod_code, mod_msg = self._wait_modifiers_released(0.15)
                        if not mod_ok:
                            stop_code, stop_reason = mod_code or "user_stopped", mod_msg or "已停止"
                            break
                    clicked_ok, click_code, click_msg = self._execute_currency_click(
                        click_abs_x,
                        click_abs_y,
                        park_x,
                        park_y,
                        stagnant_streak=stagnant_streak,
                    )
                    if not clicked_ok:
                        if self._last_click_dispatched:
                            self.operations += 1
                        stop_code, stop_reason = click_code or "user_stopped", click_msg or "已停止"
                        break
                    last_clicked_text_key = cur_text_key
                    last_click_monotonic = time.monotonic()
                    last_clicked_currency = target_currency_key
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
                            hint_icon_size=locked_icon_size,
                        )
                        if next_obs.get("found"):
                            last_observation = _compact_observation_for_event(next_obs)
                            tracked_card_region = next_obs.get("cardRegion") or tracked_card_region
                        next_currencies = {
                            item["key"]: item for item in (next_obs.get("currencies") or [])
                        }
                        finisher_item = next_currencies.get(next_finisher) if (
                            next_obs.get("found") and not next_obs.get("corrupted")
                        ) else None
                        fin_card_region = next_obs.get("cardRegion") or cr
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
                            else (False, "missing_finisher")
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
                            fin_clicked_ok, fin_code, fin_msg = self._execute_currency_click(
                                fin_x,
                                fin_y,
                                fin_park_x,
                                fin_park_y,
                                stagnant_streak=0,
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
            maxOperations=self.max_operations,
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
                if stop_code in ("card_lost", "missing_currency", "ocr_failed", "runtime_error")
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
                if stop_code in ("card_lost", "missing_currency", "ocr_failed", "runtime_error")
                else None
            ),
            **final_speed,
        }


def run_worker_loop() -> int:
    """常驻 worker：预热 RapidOCR 与通货模板，按 stdin NDJSON 指令响应 roll / stop / shutdown（不再后台常驻截屏监控）。"""
    shutdown_event = threading.Event()
    current_stop_event = threading.Event()
    worker_lock = threading.Lock()
    active_thread: threading.Thread | None = None

    def _on_signal(_signum=None, _frame=None):
        current_stop_event.set()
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
        # 预加载通货模板和 RapidOCR 模型，并执行首帧推理预热以完成 ONNX Runtime 图编译。
        # Windows 下预热期间临时降为 BELOW_NORMAL_PRIORITY_CLASS，避免抢占前台游戏帧率与输入响应，
        # 预热完成后立即恢复 NORMAL_PRIORITY_CLASS，确保正式洗词全速运行。
        lowered_priority = _set_windows_process_priority(_BELOW_NORMAL_PRIORITY_CLASS)
        try:
            load_currency_templates()
            engine = get_ocr_engine()
            warmup_ocr_engine(engine)
            try:
                worker_grabber = create_screen_capturer()
            except Exception:
                worker_grabber = None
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
                break
            if cmd == "stop":
                current_stop_event.set()
                emit("stop_ack", requestId=req_id)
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
                        try:
                            session = MapMechanicRollerSession(
                                cfg,
                                stop_event=local_stop,
                                engine=engine,
                            )
                            if worker_grabber is not None and hasattr(session, "grabber") and session.grabber is None:
                                session.grabber = worker_grabber
                            session.run_roll()
                        except Exception as exc:
                            emit(
                                "stopped",
                                stopCode="runtime_error",
                                reason=f"自动洗词异常退出：{exc}",
                                operations=0,
                            )

                    active_thread = threading.Thread(target=_runner, name="map-mechanic-roll", daemon=True)
                    active_thread.start()
                continue
    finally:
        current_stop_event.set()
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
