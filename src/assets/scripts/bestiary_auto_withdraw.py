#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""魔物园自动取件：猎魔笔记批量封印取出入包。

流程：
1. 校验游戏前台状态与 12×5 背包区域校准，安全停泊光标后视觉识别背包可用空位（自动排除保护/锁定格）；
2. 逐个空位循环：移至魔物执行点 → Ctrl+左键将魔物转化为 1×1 魔物球吸附到鼠标 → 移至目标空位中心 → 左键单击放入背包；
3. 每次放入后通过轻量视觉帧变化校验确认魔物入包，结合羊皮纸空白检测与连续失败门禁，防止列表取空或不在魔物园时一路空点；
4. 接入共享 AdaptiveHoverController（operation_type='bestiary'），严格在 finally 中释放 Ctrl 与鼠标键，杜绝卡键。
"""

import argparse
import ctypes
from ctypes import wintypes
import json
import math
import os
import signal
import sys
import time
import traceback

SCRIPT_DIRECTORY = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIRECTORY not in sys.path:
    sys.path.insert(0, SCRIPT_DIRECTORY)

from poe_runtime_common import (  # noqa: E402
    AdaptiveHoverController,
    create_screen_capturer,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    get_cursor_pos,
    nudge_mouse_hover,
    resolve_adaptive_profile,
    resolve_automation_timing_mode,
    wait_for_frame_change_poll,
)

enable_per_monitor_dpi_awareness()
ensure_utf8_stdio()

import numpy as np  # noqa: E402

import bag_auto_stash_template as bag  # noqa: E402

NATIVE_INVENTORY_COLUMNS = 12
NATIVE_INVENTORY_ROWS = 5
BESTIARY_FIRST_CARD_1080P = (52.0, 211.0, 226.0, 401.0)
BESTIARY_FIRST_CARD_CENTER_1080P = (139.0, 306.0)
BESTIARY_CARD_HALF_W_1080P = (BESTIARY_FIRST_CARD_1080P[2] - BESTIARY_FIRST_CARD_1080P[0]) / 2.0
BESTIARY_CARD_HALF_H_1080P = (BESTIARY_FIRST_CARD_1080P[3] - BESTIARY_FIRST_CARD_1080P[1]) / 2.0
BESTIARY_CARD_NAME_TOP_RATIO = 0.70
BESTIARY_CARD_NAME_BOTTOM_RATIO = 0.98
BESTIARY_CARD_NAME_SIDE_MARGIN_RATIO = 0.04
INVENTORY_CREST_1080P = (368.0, 292.0, 6.0, 50.0)
INVENTORY_CREST_MARGIN_1080P = 14.0
INVENTORY_CREST_REF_HEIGHT = 2036.0
INVENTORY_CREST_MATCH_THRESHOLD = 0.74
MAX_CONSECUTIVE_UNCONFIRMED = 2

# 60fps 单帧边界 (16.67ms) 安全时序下限与放包确认参数
MIN_MODIFIER_SETTLE_SECONDS = 0.022
MIN_BUTTON_HOLD_SECONDS = 0.022
MIN_RELEASE_SETTLE_SECONDS = 0.020
MIN_MOVE_DELAY_MS = 22.0
PLACE_LEAVE_SETTLE_SECONDS = 0.022
PLACE_DEBOUNCE_SECONDS = 0.020
DEFAULT_PLACE_TIMEOUT_MS = 750.0
RETRY_PLACE_TIMEOUT_SECONDS = 1.05
SLOT_OCCUPIED_MAX_EMPTY_PROB = 0.25
BESTIARY_MODE_WITHDRAW = "withdraw"
BESTIARY_MODE_DROP_ALL = "drop-all"
DROP_ALL_DEFAULT_CLICK_GAP_MS = 36.0
DROP_ALL_MIN_CLICK_GAP_MS = 16.0
DROP_ALL_EMPTY_RECHECK_MS = 75.0
DROP_ALL_MOUSE_MOVE_THRESHOLD_PX = 18.0
_UNSET = object()

VK_CONTROL = 0x11
VK_LCONTROL = 0xA2
VK_RCONTROL = 0xA3
VK_MENU = 0x12
VK_LMENU = 0xA4
VK_RMENU = 0xA5
_INPUT_MOUSE = 0
_INPUT_KEYBOARD = 1
_KEYEVENTF_EXTENDEDKEY = 0x0001
_KEYEVENTF_KEYUP = 0x0002
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004


def normalize_bestiary_mode(mode):
    return BESTIARY_MODE_DROP_ALL if str(mode or "").strip().lower() == BESTIARY_MODE_DROP_ALL else BESTIARY_MODE_WITHDRAW


def _parse_single_shortcut_combo(shortcut_text):
    text = str(shortcut_text or "").strip()
    if not text:
        return None
    parts = [p.strip().lower() for p in text.split("+") if p.strip()]
    if not parts:
        return None
    require_alt = any(p in ("alt", "option") for p in parts[:-1])
    key = parts[-1]
    vk = None
    if len(key) == 1 and "0" <= key <= "9":
        vk = ord(key)
    elif len(key) == 1 and "a" <= key <= "z":
        vk = ord(key.upper())
    elif key.startswith("f") and key[1:].isdigit():
        num = int(key[1:])
        if 1 <= num <= 24:
            vk = 0x70 + (num - 1)
    elif key in ("esc", "escape"):
        vk = 0x1B
    if vk is None:
        return None
    return (require_alt, vk)


def _resolve_emergency_stop_combos(config):
    # 默认同时支持 Alt+2（魔物园丢弃急停约定）与 Alt+3（全仓默认急停），并兼容用户自定义 end 快捷键
    combos = [(True, 0x32), (True, 0x33)]
    configured = _parse_single_shortcut_combo(config.get("emergency_stop_shortcut"))
    if configured is not None and configured not in combos:
        combos.append(configured)
    return combos


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", _MOUSEINPUT),
        ("ki", _KEYBDINPUT),
        ("hi", _HARDWAREINPUT),
    ]


class _INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]

is_running = True
stop_reason = ""


def _handle_stop_signal(_signum, _frame):
    global is_running, stop_reason
    is_running = False
    if not stop_reason:
        stop_reason = "user-stopped"


signal.signal(signal.SIGTERM, _handle_stop_signal)
signal.signal(signal.SIGINT, _handle_stop_signal)


def emit(event, **payload):
    print("EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def _failure_details(reason):
    text = str(reason or "")
    if text == "game-not-foreground":
        return {"failureCode": "GAME_NOT_FOREGROUND"}
    if text in ("inventory-not-calibrated", "inventory-grid-invalid"):
        return {"failureCode": "CONFIGURATION_MISSING", "configurationIssueId": "inventory.grid"}
    if text == "click-point-unavailable":
        return {"failureCode": "CONFIGURATION_MISSING", "configurationIssueId": "bestiary.click-point"}
    return {}


def compute_bestiary_click_point(config, game_bounds=None):
    """根据配置与当前游戏客户区计算物理执行点击点及首张卡片参考框（兼容负坐标多屏）。"""
    bounds = game_bounds if isinstance(game_bounds, dict) else bag.get_game_client_bounds()
    norm_bounds = None
    if isinstance(bounds, dict):
        bl = int(round(float(bounds.get("left", 0))))
        bt = int(round(float(bounds.get("top", 0))))
        br = int(round(float(bounds.get("right", bl + float(bounds.get("width", 0))))))
        bb = int(round(float(bounds.get("bottom", bt + float(bounds.get("height", 0))))))
        if (br - bl) >= 640 and (bb - bt) >= 360:
            norm_bounds = {"left": bl, "top": bt, "right": br, "bottom": bb, "width": br - bl, "height": bb - bt}

    click_mode = str(config.get("click_point_mode") or "default").strip().lower()
    custom = config.get("custom_click_point")
    if click_mode == "custom" and isinstance(custom, dict):
        try:
            cx = int(round(float(custom.get("x"))))
            cy = int(round(float(custom.get("y"))))
            if cx != 0 or cy != 0:
                scale = (float(norm_bounds["height"]) / 1080.0) if norm_bounds is not None else 1.0
                half_w = max(24, int(round(BESTIARY_CARD_HALF_W_1080P * scale)))
                half_h = max(24, int(round(BESTIARY_CARD_HALF_H_1080P * scale)))
                c_left, c_top, c_right, c_bottom = cx - half_w, cy - half_h, cx + half_w, cy + half_h
                if norm_bounds is not None and norm_bounds["left"] <= cx < norm_bounds["right"] and norm_bounds["top"] <= cy < norm_bounds["bottom"]:
                    c_left = max(norm_bounds["left"], c_left)
                    c_top = max(norm_bounds["top"], c_top)
                    c_right = min(norm_bounds["right"], c_right)
                    c_bottom = min(norm_bounds["bottom"], c_bottom)
                card_box = {
                    "left": c_left,
                    "top": c_top,
                    "right": max(c_left + 16, c_right),
                    "bottom": max(c_top + 16, c_bottom),
                }
                return (cx, cy), card_box
        except (TypeError, ValueError):
            pass

    if norm_bounds is None:
        return None, None
    left, top, right, bottom, height = norm_bounds["left"], norm_bounds["top"], norm_bounds["right"], norm_bounds["bottom"], norm_bounds["height"]
    scale = float(height) / 1080.0
    cx = max(left, min(right - 1, int(round(left + BESTIARY_FIRST_CARD_CENTER_1080P[0] * scale))))
    cy = max(top, min(bottom - 1, int(round(top + BESTIARY_FIRST_CARD_CENTER_1080P[1] * scale))))
    cl, ct, cr, cb = BESTIARY_FIRST_CARD_1080P
    card_box = {
        "left": max(left, int(round(left + cl * scale))),
        "top": max(top, int(round(top + ct * scale))),
        "right": min(right, int(round(left + cr * scale))),
        "bottom": min(bottom, int(round(top + cb * scale))),
    }
    return (cx, cy), card_box


def _resolve_excluded_slots(config):
    excluded = set()
    inventory = config.get("inventory") if isinstance(config.get("inventory"), dict) else {}
    layout = inventory.get("layout") if isinstance(inventory.get("layout"), dict) else {}
    raw_list = layout.get("excludedSlots")
    if not isinstance(raw_list, list):
        raw_list = config.get("excluded_slots") if isinstance(config.get("excluded_slots"), list) else []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        try:
            col = int(item.get("column"))
            row = int(item.get("row"))
        except (TypeError, ValueError):
            continue
        if 0 <= col < NATIVE_INVENTORY_COLUMNS and 0 <= row < NATIVE_INVENTORY_ROWS:
            excluded.add((col, row))
    return excluded


def resolve_inventory_geometry(config):
    inventory = config.get("inventory") if isinstance(config.get("inventory"), dict) else {}
    grid = bag._resolve_inventory_grid(inventory)
    bounds = bag._resolve_inventory_bounds(
        grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"], region=grid.get("region")
    )
    if bounds is None:
        raise RuntimeError("inventory-not-calibrated")
    left, top, right, bottom = [int(round(v)) for v in bounds]
    width = right - left
    height = bottom - top
    if width < 96 or height < 40:
        raise RuntimeError("inventory-grid-invalid")
    return {
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
        "width": width,
        "height": height,
        "slot_w": float(width) / float(NATIVE_INVENTORY_COLUMNS),
        "slot_h": float(height) / float(NATIVE_INVENTORY_ROWS),
    }


def inventory_slot_center(inv_geom, col, row):
    x = int(round(inv_geom["left"] + (col + 0.5) * inv_geom["slot_w"]))
    y = int(round(inv_geom["top"] + (row + 0.5) * inv_geom["slot_h"]))
    return x, y


def bestiary_card_name_box(card_box):
    """按卡片框等比推算底部魔物名称条高敏子区（用于同模型不同名魔物快速变化检测）。"""
    if not isinstance(card_box, dict):
        return None
    left = int(card_box["left"])
    top = int(card_box["top"])
    right = int(card_box["right"])
    bottom = int(card_box["bottom"])
    w = right - left
    h = bottom - top
    if w < 16 or h < 16:
        return None
    mx = int(round(w * BESTIARY_CARD_NAME_SIDE_MARGIN_RATIO))
    nt = top + int(round(h * BESTIARY_CARD_NAME_TOP_RATIO))
    nb = top + int(round(h * BESTIARY_CARD_NAME_BOTTOM_RATIO))
    return {
        "left": left + mx,
        "top": nt,
        "right": max(left + mx + 8, right - mx),
        "bottom": max(nt + 6, nb),
    }


def inventory_slot_box(inv_geom, col, row, margin_ratio=0.14):
    x1 = inv_geom["left"] + col * inv_geom["slot_w"]
    y1 = inv_geom["top"] + row * inv_geom["slot_h"]
    x2 = inv_geom["left"] + (col + 1) * inv_geom["slot_w"]
    y2 = inv_geom["top"] + (row + 1) * inv_geom["slot_h"]
    mx = (x2 - x1) * float(margin_ratio)
    my = (y2 - y1) * float(margin_ratio)
    left = int(round(x1 + mx))
    top = int(round(y1 + my))
    right = max(left + 4, int(round(x2 - mx)))
    bottom = max(top + 4, int(round(y2 - my)))
    return {"left": left, "top": top, "right": right, "bottom": bottom}


def collect_target_empty_slots(
    config,
    *,
    capture_image=None,
    classifier_factory=None,
):
    """识别 12×5 原生背包空位并过滤锁定/排除格，按列优先有序返回 [(col, row), ...]。"""
    bag.ensure_scan_vision_dependencies()
    scan_config = {
        **config,
        "visual_occupancy_enabled": True,
        "inventory": {
            **(config.get("inventory") if isinstance(config.get("inventory"), dict) else {}),
            "layout": {
                **((config.get("inventory") or {}).get("layout") or {}),
                "extraEnabled": False,
                "extraColumns": 0,
            },
        },
    }
    empty_set, summary = bag.classify_inventory_empty_slots(
        scan_config,
        capture_image=capture_image,
        classifier_factory=classifier_factory,
    )
    excluded = _resolve_excluded_slots(config)
    ordered = sorted(
        (
            (int(col), int(row))
            for col, row in empty_set
            if 0 <= int(col) < NATIVE_INVENTORY_COLUMNS
            and 0 <= int(row) < NATIVE_INVENTORY_ROWS
            and (int(col), int(row)) not in excluded
        ),
        key=lambda item: (item[0], item[1]),
    )
    return ordered, summary


def slot_frame_changed(before_bgr, after_bgr, *, mean_diff_threshold=6.0, changed_ratio_threshold=0.08):
    """比较目标背包格放入前后的局部画面，确认 1×1 魔物球是否已落入空格。"""
    if before_bgr is None or after_bgr is None:
        return False
    a = np.asarray(before_bgr, dtype=np.float32)
    b = np.asarray(after_bgr, dtype=np.float32)
    if a.size == 0 or a.shape != b.shape:
        return False
    diff = np.abs(a - b)
    mean_diff = float(diff.mean())
    pixel_max_diff = diff.max(axis=2) if diff.ndim == 3 else diff
    changed_ratio = float((pixel_max_diff >= 18.0).mean())
    return mean_diff >= float(mean_diff_threshold) or changed_ratio >= float(changed_ratio_threshold)


def _resolve_slot_classifier(config, classifier_factory=None):
    """优先复用已缓存的 slot_highlight_classifier 轻量 CNN 分类器（单格推理 <0.5ms）；无权重或异常时返回 None。"""
    model_config = config.get("emptySlotModel") if isinstance(config.get("emptySlotModel"), dict) else {}
    weights_path = str(model_config.get("weightsPath") or model_config.get("modelPath") or "").strip()
    if not weights_path:
        try:
            from slot_highlight_classifier import default_weights_path
            candidate = default_weights_path()
            if candidate and os.path.isfile(candidate):
                weights_path = candidate
        except Exception:
            weights_path = ""
    if not weights_path or not os.path.isfile(weights_path):
        return None
    try:
        from slot_highlight_classifier import load_classifier
        return (classifier_factory or load_classifier)(weights_path)
    except Exception:
        return None


def slot_is_occupied(slot_bgr, classifier=None, *, empty_prob_threshold=SLOT_OCCUPIED_MAX_EMPTY_PROB):
    """判定目标背包格是否真实被物品占用（非空）：
    - 优先复用已缓存的 slot_highlight_classifier 轻量 CNN（P(empty) < 0.25）；
    - 无权重或推理异常时保守回退 bag._classify_empty_slots_heuristic 取反。
    """
    if slot_bgr is None:
        return False
    arr = np.asarray(slot_bgr)
    if arr.ndim != 3 or arr.shape[0] < 4 or arr.shape[1] < 4 or arr.shape[2] < 3:
        return False
    bgr = arr[:, :, :3]
    if classifier is not None:
        try:
            probs = classifier.predict_proba([bgr])
            if probs is not None and len(probs) == 1 and len(probs[0]) >= 3:
                p_empty = float(probs[0][2])
                return math.isfinite(p_empty) and p_empty < float(empty_prob_threshold)
        except Exception:
            pass
    try:
        bag.ensure_scan_vision_dependencies()
        empty_set = bag._classify_empty_slots_heuristic(bgr, 1, 1, margin_ratio=0.0)
        return (0, 0) not in empty_set
    except Exception:
        return False


def _check_slot_occupied_debounced(
    screen_capturer,
    slot_box,
    before_slot,
    *,
    classifier=None,
    debounce_seconds=PLACE_DEBOUNCE_SECONDS,
    is_running_fn=None,
    sleep_fn=time.sleep,
):
    """单次两帧防抖真占用复查（用于补点前核查高 RTT 晚到落包，避免重复点击吸起已落包魔物球）。"""
    if is_running_fn is not None and not is_running_fn():
        return False
    frame1 = _grab_bgr(screen_capturer, slot_box)
    if not (slot_is_occupied(frame1, classifier) and (before_slot is None or slot_frame_changed(before_slot, frame1))):
        return False
    if debounce_seconds > 0:
        sleep_fn(float(debounce_seconds))
    if is_running_fn is not None and not is_running_fn():
        return False
    frame2 = _grab_bgr(screen_capturer, slot_box)
    return bool(slot_is_occupied(frame2, classifier) and (before_slot is None or slot_frame_changed(before_slot, frame2)))


def confirm_slot_placed(
    screen_capturer,
    slot_box,
    before_slot,
    *,
    classifier=None,
    timeout_seconds=0.75,
    poll_step_seconds=0.015,
    initial_wait_seconds=0.0,
    debounce_seconds=PLACE_DEBOUNCE_SECONDS,
    is_running_fn=None,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
):
    """事件驱动确认目标背包格已真实落入魔物球：
    须同时满足 slot_frame_changed AND slot_is_occupied（CNN P(empty) < 0.25 或启发式非空）
    AND 隔 18~20ms 两帧防抖复核仍非空。返回 (confirmed: bool, first_hit_ms: float | None)。
    """
    timeout = max(0.0, float(timeout_seconds))
    step = max(0.005, float(poll_step_seconds))
    debounce = max(0.0, float(debounce_seconds))
    started = clock_fn()
    deadline = started + timeout
    first_wait = min(max(0.0, float(initial_wait_seconds)), timeout)
    if first_wait > 0:
        sleep_fn(first_wait)
    while True:
        if is_running_fn is not None and not is_running_fn():
            return False, None
        frame1 = _grab_bgr(screen_capturer, slot_box)
        if slot_frame_changed(before_slot, frame1) and slot_is_occupied(frame1, classifier):
            first_hit_ms = max(0.5, (clock_fn() - started) * 1000.0)
            if debounce > 0:
                sleep_fn(debounce)
            if is_running_fn is not None and not is_running_fn():
                return False, None
            frame2 = _grab_bgr(screen_capturer, slot_box)
            if slot_frame_changed(before_slot, frame2) and slot_is_occupied(frame2, classifier):
                return True, first_hit_ms
        remaining = deadline - clock_fn()
        if remaining <= 0:
            return False, None
        sleep_fn(min(step, remaining))


def card_frame_changed(
    before_bgr,
    after_bgr,
    *,
    mean_diff_threshold=4.5,
    changed_ratio_threshold=0.05,
    name_mean_diff_threshold=2.2,
    name_changed_ratio_threshold=0.018,
):
    """比较 Ctrl+左键前后魔物卡片区与底部名称条高敏子区画面，确认服务端已完成封印。"""
    if before_bgr is None or after_bgr is None:
        return False
    a = np.asarray(before_bgr, dtype=np.float32)
    b = np.asarray(after_bgr, dtype=np.float32)
    if a.size == 0 or a.shape != b.shape:
        return False
    diff = np.abs(a - b)
    mean_diff = float(diff.mean())
    pixel_max_diff = diff.max(axis=2) if diff.ndim == 3 else diff
    changed_ratio = float((pixel_max_diff >= 16.0).mean())
    if mean_diff >= float(mean_diff_threshold) or changed_ratio >= float(changed_ratio_threshold):
        return True
    # 底部名称条高敏子区：捕获同模型不同名魔物切换（20~80ms 事件驱动快路径）
    h, w = a.shape[0], a.shape[1]
    if h >= 24 and w >= 24:
        y0 = int(round(h * BESTIARY_CARD_NAME_TOP_RATIO))
        y1 = max(y0 + 4, int(round(h * BESTIARY_CARD_NAME_BOTTOM_RATIO)))
        x0 = int(round(w * BESTIARY_CARD_NAME_SIDE_MARGIN_RATIO))
        x1 = max(x0 + 4, w - x0)
        name_diff = diff[y0:y1, x0:x1]
        name_pixel_max = pixel_max_diff[y0:y1, x0:x1]
        if name_diff.size > 0:
            name_mean = float(name_diff.mean())
            name_ratio = float((name_pixel_max >= 18.0).mean())
            if name_mean >= float(name_mean_diff_threshold) or name_ratio >= float(name_changed_ratio_threshold):
                return True
    return False


def _is_uniform_parchment(arr, *, min_mean=100.0, min_right_mean=115.0):
    """判定局部区域是否为无文字/无魔物轮廓的空白羊皮纸：
    通过去除 1D 平滑光照渐变兼容第 1 列左侧书页装订暗角阴影，并联合去趋势残差标准差、
    平均梯度、95 分位边缘强度与低饱和暖灰特征过滤魔物卡片与非羊皮纸画面。
    """
    if arr is None or arr.ndim != 3 or arr.shape[0] < 4 or arr.shape[1] < 4 or arr.shape[2] < 3:
        return False
    b, g, r = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.114 * b + 0.587 * g + 0.299 * r
    gray_mean = float(gray.mean())
    right_half = gray[:, gray.shape[1] // 2:]
    right_mean = float(right_half.mean()) if right_half.size > 0 else gray_mean
    if gray_mean < float(min_mean) or right_mean < float(min_right_mean):
        return False

    # 羊皮纸呈低饱和暖灰特征（R 略高于 B，整体彩度低），过滤高饱和/偏冷非羊皮纸界面
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    if float((cmax - cmin).mean()) > 55.0 or float((r - b).mean()) < -6.0:
        return False

    # 去除 1D 平滑光照渐变（行/列均值去趋势），保留 2D 文字笔画/边框/魔物轮廓
    residual = gray - gray.mean(axis=0, keepdims=True) - gray.mean(axis=1, keepdims=True) + gray_mean
    detrend_std = float(residual.std())
    gx = np.abs(np.diff(gray, axis=1))
    gy = np.abs(np.diff(gray, axis=0))
    grad = (float(gx.mean()) if gx.size > 0 else 0.0) + (float(gy.mean()) if gy.size > 0 else 0.0)
    edge_mag = np.zeros_like(gray)
    if gx.size > 0:
        edge_mag[:, :-1] += gx
    if gy.size > 0:
        edge_mag[:-1, :] += gy
    edge_p95 = float(np.percentile(edge_mag, 95))
    return detrend_std < 8.0 and grad < 5.5 and edge_p95 < 16.0


def is_blank_parchment_patch(patch_bgr):
    """检测魔物卡片执行区是否已为空白羊皮纸底色（无魔物图像与底部名称框）。"""
    if patch_bgr is None:
        return False
    arr = np.asarray(patch_bgr, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] < 16 or arr.shape[1] < 16 or arr.shape[2] < 3:
        return False
    h, w = arr.shape[0], arr.shape[1]
    if h >= 32 and w >= 32:
        ny0 = int(round(h * BESTIARY_CARD_NAME_TOP_RATIO))
        ny1 = max(ny0 + 4, int(round(h * BESTIARY_CARD_NAME_BOTTOM_RATIO)))
        nx0 = int(round(w * BESTIARY_CARD_NAME_SIDE_MARGIN_RATIO))
        nx1 = max(nx0 + 4, w - nx0)
        if not _is_uniform_parchment(arr[ny0:ny1, nx0:nx1]):
            return False
        if _is_uniform_parchment(arr):
            return True
        top_y0 = int(round(h * 0.04))
        top_y1 = max(top_y0 + 4, int(round(h * 0.28)))
        left_x1 = max(nx0 + 4, int(round(w * 0.26)))
        right_x0 = min(nx1 - 4, int(round(w * 0.74)))
        return (
            _is_uniform_parchment(arr[top_y0:top_y1, nx0:nx1])
            and _is_uniform_parchment(arr[top_y0:ny0, nx0:left_x1], min_mean=78.0, min_right_mean=78.0)
            and _is_uniform_parchment(arr[top_y0:ny0, right_x0:nx1])
        )
    return _is_uniform_parchment(arr)


def is_card_perimeter_suspect_blank(patch_bgr):
    """在光标正压住卡片中心且吸附魔物球时，检测不被光标球遮挡的底部名称条与外围边缘是否疑似为空白羊皮纸。"""
    if patch_bgr is None:
        return False
    arr = np.asarray(patch_bgr, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] < 16 or arr.shape[1] < 16 or arr.shape[2] < 3:
        return False
    h, w = arr.shape[0], arr.shape[1]
    if h < 32 or w < 32:
        return _is_uniform_parchment(arr)
    ny0 = int(round(h * 0.72))
    ny1 = max(ny0 + 4, int(round(h * BESTIARY_CARD_NAME_BOTTOM_RATIO)))
    nx0 = int(round(w * 0.05))
    nx1 = max(nx0 + 4, w - nx0)
    if not _is_uniform_parchment(arr[ny0:ny1, nx0:nx1]):
        return False
    top_y0 = int(round(h * 0.04))
    top_y1 = max(top_y0 + 4, int(round(h * 0.20)))
    left_x1 = max(nx0 + 4, int(round(w * 0.18)))
    right_x0 = min(nx1 - 4, int(round(w * 0.82)))
    top_blank = _is_uniform_parchment(arr[top_y0:top_y1, nx0:nx1])
    sides_blank = (
        _is_uniform_parchment(arr[top_y0:ny0, nx0:left_x1], min_mean=78.0, min_right_mean=78.0)
        and _is_uniform_parchment(arr[top_y0:ny0, right_x0:nx1])
    )
    return bool(top_blank or sides_blank)


def is_full_card_blank_parchment(patch_bgr):
    """光标移出卡片区后的整卡严格复核：须整卡（含中心区）均为均匀空白羊皮纸。"""
    if patch_bgr is None:
        return False
    arr = np.asarray(patch_bgr, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] < 16 or arr.shape[1] < 16 or arr.shape[2] < 3:
        return False
    return bool(_is_uniform_parchment(arr) and is_blank_parchment_patch(arr))


def compute_drop_all_peek_point(click_point, card_box, game_bounds=None):
    """计算全部丢弃模式复核空卡时的安全微移坐标：
    将鼠标与吸附的 1×1 魔物球完整移出 card_box，且保持在猎魔笔记左栏安全区内。
    """
    if click_point is None or not isinstance(card_box, dict):
        return None
    cx, cy = int(round(click_point[0])), int(round(click_point[1]))
    cl, ct, cr, cb = int(card_box["left"]), int(card_box["top"]), int(card_box["right"]), int(card_box["bottom"])
    norm = None
    if isinstance(game_bounds, dict):
        bl = int(round(float(game_bounds.get("left", 0))))
        bt = int(round(float(game_bounds.get("top", 0))))
        br = int(round(float(game_bounds.get("right", bl + float(game_bounds.get("width", 0))))))
        bb = int(round(float(game_bounds.get("bottom", bt + float(game_bounds.get("height", 0))))))
        if (br - bl) >= 640 and (bb - bt) >= 360:
            norm = {"left": bl, "top": bt, "right": br, "bottom": bb, "height": bb - bt}
    scale = (float(norm["height"]) / 1080.0) if norm is not None else 1.0
    pad = max(44, int(round(48.0 * scale)))

    if norm is not None and norm["left"] <= cx < norm["right"] and norm["top"] <= cy < norm["bottom"]:
        # 猎魔笔记左栏安全区（1080p 约 x:[20, 580], y:[96, 860]）
        safe_left = norm["left"] + int(round(20.0 * scale))
        safe_right = min(norm["right"] - 8, norm["left"] + int(round(580.0 * scale)))
        safe_top = norm["top"] + int(round(96.0 * scale))
        safe_bottom = min(norm["bottom"] - 8, norm["top"] + int(round(860.0 * scale)))
        candidates = [
            (cr + pad, max(safe_top, min(safe_bottom, cy))),
            (max(safe_left, min(safe_right, cx)), ct - pad),
            (max(safe_left, min(safe_right, cx)), cb + pad),
            (cl - pad, max(safe_top, min(safe_bottom, cy))),
        ]
        for px, py in candidates:
            if safe_left <= px <= safe_right and safe_top <= py <= safe_bottom:
                return int(round(px)), int(round(py))
        # 若 custom 坐标超出左栏，退回整窗安全边界内且远离 card_box 的点
        for px, py in (
            (cr + pad, cy),
            (cl - pad, cy),
            (cx, ct - pad),
            (cx, cb + pad),
        ):
            if norm["left"] + 8 <= px <= norm["right"] - 8 and norm["top"] + 8 <= py <= norm["bottom"] - 8:
                return int(round(px)), int(round(py))
    return int(round(cr + pad)), cy


def _load_gray_template_cached(template_path, _cache={}):
    key = str(template_path or "")
    if not key or not os.path.isfile(key):
        return None
    if key in _cache:
        return _cache[key]
    bag.ensure_vision_dependencies()
    img = bag.load_grayscale_image(key)
    if img is not None:
        _cache[key] = img
    return img


def is_inventory_grid_lines_present(inv_crop_bgr):
    """基于 12×5 背包内部 11 条竖线与 4 条横线的「暗沟+亮棱」周期性对比度结构，校验右侧背包网格真实可见。

    拒绝纯黑屏、暗色噪点地面、亮游戏场景及右侧“外观特效”页签等无 12×5 网格的界面。
    """
    if inv_crop_bgr is None:
        return False
    arr = np.asarray(inv_crop_bgr, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] < 40 or arr.shape[1] < 96 or arr.shape[2] < 3:
        return False
    gray = 0.114 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.299 * arr[:, :, 2]
    h, w = gray.shape
    sw, sh = w / float(NATIVE_INVENTORY_COLUMNS), h / float(NATIVE_INVENTORY_ROWS)
    band_r = max(2, int(round(min(sw, sh) * 0.08)))
    col_p = gray.mean(axis=0)
    row_p = gray.mean(axis=1)
    v_contrasts, v_stds, v_darks = [], [], []
    for c in range(1, NATIVE_INVENTORY_COLUMNS):
        x = int(round(c * sw))
        lo, hi = max(0, x - band_r), min(w, x + band_r + 1)
        seg = col_p[lo:hi]
        if seg.size < 2:
            return False
        v_contrasts.append(float(seg.max() - seg.min()))
        dark_col = lo + int(np.argmin(seg))
        v_stds.append(float(gray[:, dark_col].std()))
        v_darks.append(float(seg.min()))
    h_contrasts, h_stds, h_darks = [], [], []
    for r in range(1, NATIVE_INVENTORY_ROWS):
        y = int(round(r * sh))
        lo, hi = max(0, y - band_r), min(h, y + band_r + 1)
        seg = row_p[lo:hi]
        if seg.size < 2:
            return False
        h_contrasts.append(float(seg.max() - seg.min()))
        dark_row = lo + int(np.argmin(seg))
        h_stds.append(float(gray[dark_row, :].std()))
        h_darks.append(float(seg.min()))
    v_hits = sum(1 for v in v_contrasts if v >= 10.0)
    h_hits = sum(1 for v in h_contrasts if v >= 10.0)
    return (
        v_hits >= 8
        and h_hits >= 3
        and float(np.median(v_contrasts)) >= 12.0
        and float(np.median(h_contrasts)) >= 12.0
        and float(np.median(v_stds)) <= 18.0
        and float(np.median(h_stds)) <= 18.0
        and float(np.median(v_darks)) <= 45.0
        and float(np.median(h_darks)) <= 45.0
    )


def verify_inventory_panel_open(capturer, inv_geom, *, game_bounds=None, crest_template_path=""):
    """真双通道校验右侧道具背包是否开启：
    - 若有盾徽模板且 game_bounds 有效：必须同时命中顶部交叉战斧盾徽 AND 下方 12×5 背包格线结构
      （防止切至共享盾徽的“外观特效”页签误放行）；
    - 无盾徽模板时使用改进后的周期性 12×5 格线结构校验（拒绝黑屏与暗色地面）。
    """
    inv_box = {
        "left": inv_geom["left"],
        "top": inv_geom["top"],
        "right": inv_geom["right"],
        "bottom": inv_geom["bottom"],
    }
    inv_crop = _grab_bgr(capturer, inv_box)
    if not is_inventory_grid_lines_present(inv_crop):
        return False

    tpl = _load_gray_template_cached(crest_template_path)
    if tpl is not None and isinstance(game_bounds, dict):
        left = int(round(float(game_bounds.get("left", 0))))
        top = int(round(float(game_bounds.get("top", 0))))
        right = int(round(float(game_bounds.get("right", left + float(game_bounds.get("width", 0))))))
        bottom = int(round(float(game_bounds.get("bottom", top + float(game_bounds.get("height", 0))))))
        gh = bottom - top
        if gh >= 360 and right > left:
            bag.ensure_vision_dependencies()
            import cv2 as _cv2
            hud_scale = float(gh) / 1080.0
            tpl_scale = float(gh) / INVENTORY_CREST_REF_HEIGHT
            tw = max(8, int(round(tpl.shape[1] * tpl_scale)))
            th = max(8, int(round(tpl.shape[0] * tpl_scale)))
            scaled = _cv2.resize(tpl, (tw, th), interpolation=_cv2.INTER_AREA if tpl_scale < 1.0 else _cv2.INTER_LINEAR)
            l_from_r, r_from_r, top_ref, bottom_ref = INVENTORY_CREST_1080P
            margin = INVENTORY_CREST_MARGIN_1080P * hud_scale
            box = {
                "left": max(left, int(round(right - l_from_r * hud_scale - margin))),
                "top": max(top, int(round(top + top_ref * hud_scale - margin))),
                "right": min(right, int(round(right - r_from_r * hud_scale + margin))),
                "bottom": min(bottom, int(round(top + bottom_ref * hud_scale + margin))),
            }
            patch = _grab_bgr(capturer, box)
            if patch is None or patch.shape[0] < th or patch.shape[1] < tw:
                return False
            gray = _cv2.cvtColor(patch, _cv2.COLOR_BGR2GRAY)
            res = _cv2.matchTemplate(gray, scaled, _cv2.TM_CCOEFF_NORMED)
            _, max_val, _, _ = _cv2.minMaxLoc(res)
            return float(max_val) >= INVENTORY_CREST_MATCH_THRESHOLD

    return True


def park_cursor_safely(inv_geom, card_box=None, game_bounds=None):
    """选择一个既不遮挡背包也不遮挡魔物卡片的安全光标停泊坐标。"""
    if isinstance(game_bounds, dict):
        left = int(round(float(game_bounds.get("left", 0))))
        top = int(round(float(game_bounds.get("top", 0))))
        right = int(round(float(game_bounds.get("right", left + float(game_bounds.get("width", 0))))))
        bottom = int(round(float(game_bounds.get("bottom", top + float(game_bounds.get("height", 0))))))
        if right > left + 100 and bottom > top + 100:
            # 游戏顶部中间位置避开左右面板
            return (left + right) // 2, top + 24
    return max(12, inv_geom["left"] - 48), max(12, inv_geom["top"] - 48)


class BestiaryInputDriver:
    """魔物园专用轻量键鼠驱动：优先 SendInput + 悬停刷新，严格保证异常/中断时释放 Ctrl 与鼠标左键。"""

    def __init__(self, *, foreground_check=None, sleep_fn=time.sleep, nudge_hover_fn=None):
        self._foreground_check = foreground_check or bag.is_game_foreground
        self._sleep = sleep_fn
        self._nudge_hover = nudge_hover_fn
        self._ctrl_held = False
        self._left_held = False
        self._user32 = None
        if sys.platform == "win32":
            u = ctypes.WinDLL("user32", use_last_error=True)
            u.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
            u.SetCursorPos.restype = wintypes.BOOL
            u.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
            u.MapVirtualKeyW.restype = wintypes.UINT
            if hasattr(u, "SendInput"):
                u.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
                u.SendInput.restype = wintypes.UINT
            u.keybd_event.argtypes = [wintypes.BYTE, wintypes.BYTE, wintypes.DWORD, ctypes.c_size_t]
            u.keybd_event.restype = None
            u.mouse_event.argtypes = [
                wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_size_t,
            ]
            u.mouse_event.restype = None
            u.GetAsyncKeyState.argtypes = [ctypes.c_int]
            u.GetAsyncKeyState.restype = ctypes.c_short
            self._user32 = u

    def _scancode(self, vk):
        if self._user32 is None:
            return 0
        try:
            return int(self._user32.MapVirtualKeyW(vk, 0)) & 0xFF
        except Exception:
            return 0

    def _send_key(self, vk, down=True, extended=False):
        if self._user32 is None:
            return False
        scan = self._scancode(vk)
        flags = (0 if down else _KEYEVENTF_KEYUP) | (_KEYEVENTF_EXTENDEDKEY if extended else 0)
        sent = False
        if hasattr(self._user32, "SendInput"):
            try:
                event = _INPUT(type=_INPUT_KEYBOARD)
                event.union.ki = _KEYBDINPUT(wVk=int(vk), wScan=int(scan), dwFlags=int(flags), time=0, dwExtraInfo=0)
                sent = int(self._user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT))) == 1
            except Exception:
                sent = False
        if not sent:
            try:
                self._user32.keybd_event(vk, scan, flags, 0)
                sent = True
            except Exception:
                sent = False
        return sent

    def _send_mouse_button(self, down=True):
        if self._user32 is None:
            return False
        flags = _MOUSEEVENTF_LEFTDOWN if down else _MOUSEEVENTF_LEFTUP
        sent = False
        if hasattr(self._user32, "SendInput"):
            try:
                event = _INPUT(type=_INPUT_MOUSE)
                event.union.mi = _MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=int(flags), time=0, dwExtraInfo=0)
                sent = int(self._user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT))) == 1
            except Exception:
                sent = False
        if not sent:
            try:
                self._user32.mouse_event(flags, 0, 0, 0, 0)
                sent = True
            except Exception:
                sent = False
        return sent

    def move(self, x, y, delay_seconds=0.0):
        if not is_running or not self._foreground_check():
            return False
        tx, ty = int(round(x)), int(round(y))
        if self._user32 is not None:
            self._user32.SetCursorPos(tx, ty)
            try:
                (self._nudge_hover or nudge_mouse_hover)(tx, ty)
            except Exception:
                pass
        if delay_seconds > 0:
            self._sleep(float(delay_seconds))
        return is_running and bool(self._foreground_check())

    def press_ctrl(self, settle_seconds=MIN_MODIFIER_SETTLE_SECONDS):
        if not is_running or not self._foreground_check():
            return False
        if not self._ctrl_held:
            if self._user32 is not None:
                self._send_key(VK_LCONTROL, down=True)
            self._ctrl_held = True
        if settle_seconds > 0:
            self._sleep(float(settle_seconds))
        return is_running and bool(self._foreground_check())

    def release_ctrl(self, settle_seconds=MIN_RELEASE_SETTLE_SECONDS):
        if self._user32 is not None:
            for vk in (VK_LCONTROL, VK_CONTROL, VK_RCONTROL):
                try:
                    pressed = self._ctrl_held or bool(self._user32.GetAsyncKeyState(vk) & 0x8000)
                except Exception:
                    pressed = self._ctrl_held
                if not pressed:
                    continue
                self._send_key(vk, down=False, extended=(vk == VK_RCONTROL))
        self._ctrl_held = False
        if settle_seconds > 0:
            self._sleep(float(settle_seconds))

    def left_click(self, hold_seconds=MIN_BUTTON_HOLD_SECONDS, release_settle=MIN_RELEASE_SETTLE_SECONDS):
        if not is_running or not self._foreground_check():
            return False
        if self._user32 is not None:
            self._send_mouse_button(down=True)
        self._left_held = True
        try:
            if hold_seconds > 0:
                self._sleep(float(hold_seconds))
        finally:
            if self._user32 is not None:
                self._send_mouse_button(down=False)
            self._left_held = False
        if release_settle > 0:
            self._sleep(float(release_settle))
        return is_running and bool(self._foreground_check())

    def ctrl_left_click(
        self,
        *,
        modifier_settle=MIN_MODIFIER_SETTLE_SECONDS,
        button_hold=MIN_BUTTON_HOLD_SECONDS,
        release_settle=MIN_RELEASE_SETTLE_SECONDS,
    ):
        try:
            if not self.press_ctrl(modifier_settle):
                return False
            if not self.left_click(button_hold, release_settle):
                return False
            return True
        finally:
            self.release_ctrl(release_settle)

    def release_all(self):
        if self._left_held and self._user32 is not None:
            self._send_mouse_button(down=False)
        self._left_held = False
        self.release_ctrl(0.0)

    def is_emergency_hotkey_pressed(self, combos):
        """在按住 Ctrl 期间也能实时检测 Alt+2 / Alt+3 等急停热键（忽略脚本自身按住的 Ctrl）。"""
        if self._user32 is None or not combos:
            return False
        try:
            alt_down = bool(
                (self._user32.GetAsyncKeyState(VK_MENU) & 0x8000)
                or (self._user32.GetAsyncKeyState(VK_LMENU) & 0x8000)
                or (self._user32.GetAsyncKeyState(VK_RMENU) & 0x8000)
            )
            for require_alt, vk in combos:
                if require_alt and not alt_down:
                    continue
                if self._user32.GetAsyncKeyState(int(vk)) & 0x8000:
                    return True
        except Exception:
            return False
        return False


def _grab_bgr(capturer, box):
    width = int(box["right"]) - int(box["left"])
    height = int(box["bottom"]) - int(box["top"])
    if width <= 0 or height <= 0:
        return None
    shot = capturer.grab({
        "left": int(box["left"]),
        "top": int(box["top"]),
        "width": width,
        "height": height,
    })
    arr = np.asarray(shot)
    if arr.ndim == 3 and arr.shape[2] >= 3:
        return arr[:, :, :3].copy()
    return None


def _build_timing(config):
    op_delay_ms = bag.normalize_operation_delay(config.get("operation_delay_ms"))
    fixed = config.get("fixed_timing") if isinstance(config.get("fixed_timing"), dict) else {}
    modifier_settle = max(MIN_MODIFIER_SETTLE_SECONDS, float(fixed.get("modifier_settle_ms", 22)) / 1000.0)
    button_hold = max(MIN_BUTTON_HOLD_SECONDS, float(fixed.get("button_hold_ms", 22)) / 1000.0)
    release_settle = max(MIN_RELEASE_SETTLE_SECONDS, float(fixed.get("release_settle_ms", 20)) / 1000.0)
    automation_timing_mode = resolve_automation_timing_mode(config, default="auto")
    env_key, adaptive_profile = resolve_adaptive_profile(config)
    adaptive = None
    if automation_timing_mode == "auto":
        adaptive = AdaptiveHoverController(
            operation_delay_ms=op_delay_ms,
            clipboard_confirm_ms=float(fixed.get("clipboard_confirm_ms", 10)),
            adaptive_profile=adaptive_profile,
            min_move_delay_ms=MIN_MOVE_DELAY_MS,
            default_start_move_delay_ms=max(26.0, min(op_delay_ms, 45.0)),
            stable_streak_step=6,
            additive_decrease_ms=2.0,
            backoff_factor=1.35,
            backoff_offset_ms=6.0,
            conservative_physical=True,
        )
    return {
        "automation_timing_mode": automation_timing_mode,
        "op_delay_seconds": max(MIN_MOVE_DELAY_MS / 1000.0, op_delay_ms / 1000.0),
        "modifier_settle": modifier_settle,
        "button_hold": button_hold,
        "release_settle": release_settle,
        "env_key": env_key,
        "adaptive": adaptive,
    }


def _emit_stop_or_complete(
    event,
    reason,
    *,
    withdrawn,
    total_empty,
    remaining,
    mode=BESTIARY_MODE_WITHDRAW,
    dropped=None,
    adaptive=None,
    env_key="default",
    extra=None,
):
    payload = {
        "mode": normalize_bestiary_mode(mode),
        "reason": reason,
        "withdrawnCount": int(withdrawn),
        "droppedCount": int(withdrawn if dropped is None and normalize_bestiary_mode(mode) == BESTIARY_MODE_DROP_ALL else (dropped or 0)),
        "emptySlotsCount": int(total_empty),
        "remainingSlots": int(max(0, remaining)),
    }
    if adaptive is not None and normalize_bestiary_mode(mode) != BESTIARY_MODE_DROP_ALL:
        summary = adaptive.summary(env_key, slot_count=withdrawn, operationType="bestiary")
        if summary:
            payload["speedProfileSummary"] = summary
    if extra:
        payload.update(extra)
    emit(event, **payload)


def run_bestiary_drop_all(
    config,
    *,
    driver=None,
    capturer=None,
    foreground_check=None,
    cursor_getter=None,
    emergency_stop_check=None,
    game_bounds=None,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
):
    """魔物园「全部丢地上」一键丢弃模式：
    - 不依赖背包校准、不扫描背包空位、不要求打开背包；
    - 仅复用首张魔物卡片坐标（default 与 custom 共用）；
    - 按住 Ctrl 不放持续左键连点，每次左键将手上旧魔物丢到地上并拿起新魔物；
    - 光标在卡片中心时检测不被光标球遮挡的底部名称条/边缘，疑似为空时在不松 Ctrl、不点击且不触发移鼠误停的前提下微移出卡片区，双帧复核整卡空白羊皮纸后立即停机并释放 Ctrl，将最后 1 只魔物保留在鼠标上由用户手动丢弃；
    - 任何正常/异常/急停/移鼠/失焦路径 100% 在 finally 中释放 Ctrl 与鼠标左键。
    """
    global is_running, stop_reason
    check_fg = foreground_check or bag.is_game_foreground
    if not check_fg():
        _emit_stop_or_complete(
            "aborted",
            "game-not-foreground",
            withdrawn=0,
            dropped=0,
            total_empty=0,
            remaining=0,
            mode=BESTIARY_MODE_DROP_ALL,
            extra=_failure_details("game-not-foreground"),
        )
        return 2

    resolved_bounds = game_bounds if isinstance(game_bounds, dict) else bag.get_game_client_bounds()
    click_point, card_box = compute_bestiary_click_point(config, game_bounds=resolved_bounds)
    if click_point is None:
        _emit_stop_or_complete(
            "aborted",
            "click-point-unavailable",
            withdrawn=0,
            dropped=0,
            total_empty=0,
            remaining=0,
            mode=BESTIARY_MODE_DROP_ALL,
            extra=_failure_details("click-point-unavailable"),
        )
        return 2

    timing = _build_timing(config)
    input_driver = driver or BestiaryInputDriver(foreground_check=check_fg, sleep_fn=sleep_fn)
    owns_capturer = capturer is None
    screen_capturer = capturer or create_screen_capturer()
    read_cursor = cursor_getter or get_cursor_pos
    stop_combos = _resolve_emergency_stop_combos(config)
    check_emergency = emergency_stop_check or (
        lambda: bool(
            hasattr(input_driver, "is_emergency_hotkey_pressed")
            and input_driver.is_emergency_hotkey_pressed(stop_combos)
        )
    )

    mod_settle = max(MIN_MODIFIER_SETTLE_SECONDS, timing["modifier_settle"])
    btn_hold = max(MIN_BUTTON_HOLD_SECONDS, timing["button_hold"])
    rel_settle = max(MIN_RELEASE_SETTLE_SECONDS, timing["release_settle"])
    move_delay = max(MIN_MOVE_DELAY_MS / 1000.0, min(timing["op_delay_seconds"], 0.045))
    raw_gap_ms = config.get("drop_click_interval_ms")
    if raw_gap_ms is None:
        click_gap_ms = max(DROP_ALL_MIN_CLICK_GAP_MS, min(55.0, float(bag.normalize_operation_delay(config.get("operation_delay_ms")))))
        click_gap_ms = max(DROP_ALL_DEFAULT_CLICK_GAP_MS, click_gap_ms) if config.get("operation_delay_ms") is None else click_gap_ms
    else:
        click_gap_ms = max(DROP_ALL_MIN_CLICK_GAP_MS, float(raw_gap_ms))
    click_gap_seconds = click_gap_ms / 1000.0
    recheck_interval = max(0.025, float(config.get("drop_empty_recheck_ms", DROP_ALL_EMPTY_RECHECK_MS)) / 1000.0)
    mouse_threshold_px = max(8.0, float(config.get("mouse_move_threshold_px", DROP_ALL_MOUSE_MOVE_THRESHOLD_PX)))
    peek_point = compute_drop_all_peek_point(click_point, card_box, game_bounds=resolved_bounds)

    expected_cursor = [None]
    cursor_ever_readable = [False]
    clicked_count = 0

    def _sync_expected_cursor(fallback_pos):
        target = (int(round(fallback_pos[0])), int(round(fallback_pos[1])))
        pos = None
        try:
            pos = read_cursor()
        except Exception:
            pos = None
        if pos is not None:
            cursor_ever_readable[0] = True
            actual = (int(pos[0]), int(pos[1]))
            # 若程序移鼠后实际落点与目标仅差几个像素（DPI 取整误差），以实际落点为基准防误报；
            # 若偏离超过阈值，说明用户在移鼠期间抢鼠，保留目标点以触发 mouse-moved 中止。
            if math.hypot(float(actual[0] - target[0]), float(actual[1] - target[1])) <= mouse_threshold_px:
                expected_cursor[0] = actual
            else:
                expected_cursor[0] = target
        else:
            expected_cursor[0] = target

    def _user_moved_mouse():
        if expected_cursor[0] is None:
            return False
        try:
            actual = read_cursor()
        except Exception:
            actual = None
        if actual is None:
            return bool(cursor_ever_readable[0])
        cursor_ever_readable[0] = True
        dist = math.hypot(float(actual[0]) - float(expected_cursor[0][0]), float(actual[1]) - float(expected_cursor[0][1]))
        return dist > mouse_threshold_px

    def _check_abort():
        if not is_running:
            return stop_reason or "user-stopped"
        if not check_fg():
            return "game-not-foreground"
        if check_emergency():
            return "shortcut"
        if _user_moved_mouse():
            return "mouse-moved"
        return ""

    def _sleep_interruptible(seconds):
        total = max(0.0, float(seconds))
        if total <= 0.0:
            return _check_abort()
        deadline = clock_fn() + total
        slept = 0.0
        while True:
            reason = _check_abort()
            if reason:
                return reason
            remaining = min(deadline - clock_fn(), total - slept)
            if remaining <= 0.0:
                return ""
            step = min(0.015, remaining)
            sleep_fn(step)
            slept += max(0.001, step)

    def _programmatic_move(tx, ty, delay_seconds):
        reason = _check_abort()
        if reason:
            return False, reason
        ok = input_driver.move(tx, ty, delay_seconds)
        _sync_expected_cursor((tx, ty))
        if not ok:
            fallback_reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
            return False, fallback_reason
        reason = _check_abort()
        if reason:
            return False, reason
        return True, ""

    def _recheck_blank_card_by_peek():
        """在不松开 Ctrl、不点击且不触发移鼠误停的前提下，微移出卡片区双帧复核整卡空白羊皮纸。"""
        if card_box is None:
            return False, ""
        if peek_point is not None:
            ok, reason = _programmatic_move(peek_point[0], peek_point[1], max(MIN_MOVE_DELAY_MS / 1000.0, move_delay))
            if not ok:
                return False, reason
        frame1 = _grab_bgr(screen_capturer, card_box)
        if not is_full_card_blank_parchment(frame1):
            return False, ""
        reason = _sleep_interruptible(recheck_interval)
        if reason:
            return False, reason
        frame2 = _grab_bgr(screen_capturer, card_box)
        return bool(is_full_card_blank_parchment(frame2)), ""

    def _abort_with(reason):
        _emit_stop_or_complete(
            "aborted",
            reason,
            withdrawn=clicked_count,
            dropped=clicked_count,
            total_empty=0,
            remaining=0,
            mode=BESTIARY_MODE_DROP_ALL,
            extra=_failure_details(reason),
        )
        return 2

    try:
        # 1. 启动前移至左上角首卡（带 nudge_mouse_hover）
        ok, reason = _programmatic_move(click_point[0], click_point[1], move_delay)
        if not ok:
            return _abort_with(reason)

        # 2. 启动前检查是否本来就是空列表（疑似空白时微移复核，避免空列表下白按 Ctrl 或空点）
        if card_box is not None:
            initial_patch = _grab_bgr(screen_capturer, card_box)
            if is_card_perimeter_suspect_blank(initial_patch):
                empty_confirmed, abort_reason = _recheck_blank_card_by_peek()
                if abort_reason:
                    return _abort_with(abort_reason)
                if empty_confirmed:
                    return _abort_with("drop-failed-or-empty")
                ok, reason = _programmatic_move(click_point[0], click_point[1], move_delay)
                if not ok:
                    return _abort_with(reason)

        emit(
            "started",
            mode=BESTIARY_MODE_DROP_ALL,
            withdrawnCount=0,
            droppedCount=0,
            emptySlotsCount=0,
            remainingSlots=0,
            clickPoint={"x": click_point[0], "y": click_point[1]},
        )

        # 3. 按住 Ctrl 不放（press_ctrl），此后全程在 Ctrl 按住状态下左键连点，退出必由 finally 释放
        if not input_driver.press_ctrl(mod_settle):
            reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
            return _abort_with(reason)

        reason = _check_abort()
        if reason:
            return _abort_with(reason)

        while True:
            reason = _check_abort()
            if reason:
                return _abort_with(reason)

            # 4. 检测卡片不被光标球遮挡的底部名称条/边缘，疑似为空时微移出卡片区双帧复核整卡
            if card_box is not None:
                card_patch = _grab_bgr(screen_capturer, card_box)
                if is_card_perimeter_suspect_blank(card_patch):
                    empty_confirmed, abort_reason = _recheck_blank_card_by_peek()
                    if abort_reason:
                        return _abort_with(abort_reason)
                    if empty_confirmed:
                        if clicked_count > 0:
                            _emit_stop_or_complete(
                                "completed",
                                "list-empty-drop-all",
                                withdrawn=clicked_count,
                                dropped=clicked_count,
                                total_empty=0,
                                remaining=0,
                                mode=BESTIARY_MODE_DROP_ALL,
                            )
                            return 0
                        return _abort_with("drop-failed-or-empty")
                    # 非空（RTT 波动）：在不松 Ctrl 的前提下移回首卡继续丢弃
                    ok, reason = _programmatic_move(click_point[0], click_point[1], move_delay)
                    if not ok:
                        return _abort_with(reason)

            # 5. 按住 Ctrl 状态下左键单击（跨 60fps 帧界安全脉宽 button_hold >= 22ms, release_settle >= 20ms）
            if not input_driver.left_click(hold_seconds=btn_hold, release_settle=rel_settle):
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                return _abort_with(reason)

            clicked_count += 1
            emit(
                "progress",
                mode=BESTIARY_MODE_DROP_ALL,
                withdrawnCount=clicked_count,
                droppedCount=clicked_count,
                emptySlotsCount=0,
                remainingSlots=0,
            )

            # 6. 合理连点间隔（切片等待，实时响应急停/移鼠/失焦）
            reason = _sleep_interruptible(click_gap_seconds)
            if reason:
                return _abort_with(reason)
    finally:
        input_driver.release_all()
        if owns_capturer and screen_capturer is not None:
            try:
                screen_capturer.close()
            except Exception:
                pass


def run_bestiary_withdraw(
    config,
    *,
    driver=None,
    capturer=None,
    foreground_check=None,
    inventory_open_check=None,
    empty_slots_collector=None,
    slot_classifier=_UNSET,
    cursor_getter=None,
    emergency_stop_check=None,
    game_bounds=None,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
):
    if normalize_bestiary_mode(config.get("mode")) == BESTIARY_MODE_DROP_ALL:
        return run_bestiary_drop_all(
            config,
            driver=driver,
            capturer=capturer,
            foreground_check=foreground_check,
            cursor_getter=cursor_getter,
            emergency_stop_check=emergency_stop_check,
            game_bounds=game_bounds,
            sleep_fn=sleep_fn,
            clock_fn=clock_fn,
        )
    global is_running, stop_reason
    check_fg = foreground_check or bag.is_game_foreground
    if not check_fg():
        emit("aborted", reason="game-not-foreground", withdrawnCount=0, emptySlotsCount=0, remainingSlots=0, **_failure_details("game-not-foreground"))
        return 2

    inv_geom = resolve_inventory_geometry(config)
    resolved_bounds = game_bounds if isinstance(game_bounds, dict) else bag.get_game_client_bounds()
    click_point, card_box = compute_bestiary_click_point(config, game_bounds=resolved_bounds)
    if click_point is None:
        emit("aborted", reason="click-point-unavailable", withdrawnCount=0, emptySlotsCount=0, remainingSlots=0, **_failure_details("click-point-unavailable"))
        return 2

    timing = _build_timing(config)
    adaptive = timing["adaptive"]
    input_driver = driver or BestiaryInputDriver(foreground_check=check_fg, sleep_fn=sleep_fn)
    owns_capturer = capturer is None
    screen_capturer = capturer or create_screen_capturer()

    withdrawn = 0
    total_empty = 0
    crest_template_path = str(config.get("inventory_crest_template") or "")
    check_inv_open = inventory_open_check or (
        lambda: verify_inventory_panel_open(
            screen_capturer,
            inv_geom,
            game_bounds=resolved_bounds,
            crest_template_path=crest_template_path,
        )
    )
    try:
        # 先校验右侧道具背包是否真正开启（背包非默认开启，未开时绝不执行点击避免误扔地上）
        if not check_inv_open():
            _emit_stop_or_complete("aborted", "inventory-not-open", withdrawn=0, total_empty=0, remaining=0)
            return 2

        # 先停泊光标，避免鼠标悬浮提示遮挡背包空位检测
        park_x, park_y = park_cursor_safely(inv_geom, card_box=card_box, game_bounds=resolved_bounds)
        if not input_driver.move(park_x, park_y, max(0.04, timing["op_delay_seconds"])):
            reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
            _emit_stop_or_complete("aborted", reason, withdrawn=0, total_empty=0, remaining=0, extra=_failure_details(reason))
            return 2

        if empty_slots_collector is not None:
            target_slots, scan_summary = empty_slots_collector(config)
        else:
            target_slots, scan_summary = collect_target_empty_slots(config)

        # P2-5: 若空位扫描完成了垂直网格微对齐，同步更新放包点击与帧对比坐标几何
        aligned = scan_summary.get("alignedBounds") if isinstance(scan_summary, dict) else None
        aligned_vals = None
        if isinstance(aligned, (list, tuple)) and len(aligned) == 4:
            aligned_vals = [int(round(float(v))) for v in aligned]
        elif isinstance(aligned, dict) and all(k in aligned for k in ("left", "top", "right", "bottom")):
            aligned_vals = [int(round(float(aligned[k]))) for k in ("left", "top", "right", "bottom")]
        if aligned_vals is not None:
            al, at, ar, ab = aligned_vals
            if (ar - al) >= 96 and (ab - at) >= 40:
                inv_geom = {
                    "left": al,
                    "top": at,
                    "right": ar,
                    "bottom": ab,
                    "width": ar - al,
                    "height": ab - at,
                    "slot_w": float(ar - al) / float(NATIVE_INVENTORY_COLUMNS),
                    "slot_h": float(ab - at) / float(NATIVE_INVENTORY_ROWS),
                }

        total_empty = len(target_slots)
        if total_empty == 0:
            _emit_stop_or_complete(
                "completed",
                "no-empty-slots",
                withdrawn=0,
                total_empty=0,
                remaining=0,
                extra={"emptyScanMode": scan_summary.get("mode", "") if isinstance(scan_summary, dict) else ""},
            )
            return 0

        emit(
            "started",
            withdrawnCount=0,
            emptySlotsCount=total_empty,
            remainingSlots=total_empty,
            clickPoint={"x": click_point[0], "y": click_point[1]},
            emptyScanMode=scan_summary.get("mode", "") if isinstance(scan_summary, dict) else "",
        )

        resolved_slot_classifier = (
            _resolve_slot_classifier(config)
            if slot_classifier is _UNSET
            else slot_classifier
        )

        slot_index = 0
        seal_unconfirmed_count = 0
        place_retry_count = 0
        holding_orb = False
        pending_before_slot = None
        last_seal_confirm_ms = 0.0
        step_had_retry = False
        seal_timeout_base = max(0.45, float(config.get("seal_confirm_timeout_ms", 600)) / 1000.0)
        place_timeout_base = max(
            DEFAULT_PLACE_TIMEOUT_MS / 1000.0,
            float(config.get("place_confirm_timeout_ms", DEFAULT_PLACE_TIMEOUT_MS)) / 1000.0,
        )
        while slot_index < total_empty:
            if not is_running:
                reason = stop_reason or "user-stopped"
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"],
                )
                return 2
            if not check_fg():
                _emit_stop_or_complete(
                    "aborted", "game-not-foreground",
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details("game-not-foreground"),
                )
                return 2
            if not check_inv_open():
                _emit_stop_or_complete(
                    "aborted", "inventory-not-open",
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"],
                )
                return 2

            col, row = target_slots[slot_index]
            slot_x, slot_y = inventory_slot_center(inv_geom, col, row)
            slot_box = inventory_slot_box(inv_geom, col, row)

            move_delay = max(
                MIN_MOVE_DELAY_MS / 1000.0,
                adaptive.move_delay_seconds() if adaptive is not None else timing["op_delay_seconds"],
            )
            if adaptive is not None:
                raw_mod, _kh, raw_btn, raw_rel = adaptive.physical_timing_seconds(
                    modifier_settle=timing["modifier_settle"],
                    button_hold=timing["button_hold"],
                    release_settle=timing["release_settle"],
                )
                mod_settle = max(MIN_MODIFIER_SETTLE_SECONDS, raw_mod)
                btn_hold = max(MIN_BUTTON_HOLD_SECONDS, raw_btn)
                rel_settle = max(MIN_RELEASE_SETTLE_SECONDS, raw_rel)
            else:
                mod_settle = max(MIN_MODIFIER_SETTLE_SECONDS, timing["modifier_settle"])
                btn_hold = max(MIN_BUTTON_HOLD_SECONDS, timing["button_hold"])
                rel_settle = max(MIN_RELEASE_SETTLE_SECONDS, timing["release_settle"])

            if not holding_orb:
                # 1. 先移至魔物执行坐标并刷新悬停稳定（确保上一格右侧背包 Tooltip 已消退），再采样目标格与卡片基线
                if not input_driver.move(click_point[0], click_point[1], move_delay):
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                before_slot = _grab_bgr(screen_capturer, slot_box)
                before_card = _grab_bgr(screen_capturer, card_box) if card_box is not None else None
                if (
                    before_card is not None
                    and withdrawn > 0
                    and is_blank_parchment_patch(before_card)
                ):
                    _emit_stop_or_complete(
                        "completed", "list-empty",
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"],
                    )
                    return 0

                seal_mod = max(mod_settle, 0.028) if seal_unconfirmed_count > 0 else mod_settle
                seal_hold = max(btn_hold, 0.030) if seal_unconfirmed_count > 0 else btn_hold
                seal_rel = max(rel_settle, 0.026) if seal_unconfirmed_count > 0 else rel_settle
                if not input_driver.ctrl_left_click(
                    modifier_settle=seal_mod,
                    button_hold=seal_hold,
                    release_settle=seal_rel,
                ):
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                # 事件驱动等待服务端回包：卡片区或底部名称条一变即刻放行（20~80ms 快路径），高 RTT 稳健等待
                seal_timeout = seal_timeout_base * (1.25 if seal_unconfirmed_count > 0 else 1.0)
                seal_poll_started = clock_fn()
                if before_card is not None:
                    sealed = wait_for_frame_change_poll(
                        lambda: card_frame_changed(before_card, _grab_bgr(screen_capturer, card_box)),
                        timeout_seconds=seal_timeout,
                        poll_step_seconds=0.015,
                        initial_wait_seconds=0.02,
                        is_running_fn=lambda: is_running and bool(check_fg()),
                        sleep_fn=sleep_fn,
                        clock_fn=clock_fn,
                    )
                else:
                    sleep_fn(max(0.06, move_delay * 1.5))
                    sealed = True
                last_seal_confirm_ms = max(1.0, (clock_fn() - seal_poll_started) * 1000.0)

                if not is_running or not check_fg():
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                if not sealed:
                    # 仅当空白羊皮纸检测明确通过时才允许上报 list-empty（default 与 custom 模式均启用）
                    if card_box is not None:
                        card_patch = _grab_bgr(screen_capturer, card_box)
                        if is_blank_parchment_patch(card_patch):
                            if withdrawn > 0:
                                _emit_stop_or_complete(
                                    "completed", "list-empty",
                                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                                    adaptive=adaptive, env_key=timing["env_key"],
                                )
                                return 0
                            _emit_stop_or_complete(
                                "aborted", "seal-failed-or-empty",
                                withdrawn=0, total_empty=total_empty, remaining=total_empty,
                                adaptive=adaptive, env_key=timing["env_key"],
                            )
                            return 2

                    # 卡片非空白却未检测到卡片变化：严禁直接发第二次 Ctrl+左键挤球！
                    # 改为移到当前目标空背包格无害左键试放并用真占用确认：
                    # - 若手上有球则安全落包继续（零掉落）；
                    # - 若仍为空则确认空手后安全重试 1 次，仍失败报 aborted: seal-unconfirmed。
                    if not input_driver.move(slot_x, slot_y, move_delay):
                        reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                        _emit_stop_or_complete(
                            "aborted", reason,
                            withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                            adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                        )
                        return 2
                    if not input_driver.left_click(hold_seconds=btn_hold, release_settle=rel_settle):
                        reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                        _emit_stop_or_complete(
                            "aborted", reason,
                            withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                            adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                        )
                        return 2
                    if not input_driver.move(click_point[0], click_point[1], PLACE_LEAVE_SETTLE_SECONDS):
                        reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                        _emit_stop_or_complete(
                            "aborted", reason,
                            withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                            adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                        )
                        return 2

                    probe_placed, probe_hit_ms = confirm_slot_placed(
                        screen_capturer,
                        slot_box,
                        before_slot,
                        classifier=resolved_slot_classifier,
                        timeout_seconds=place_timeout_base,
                        poll_step_seconds=0.015,
                        initial_wait_seconds=0.0,
                        debounce_seconds=PLACE_DEBOUNCE_SECONDS,
                        is_running_fn=lambda: is_running and bool(check_fg()),
                        sleep_fn=sleep_fn,
                        clock_fn=clock_fn,
                    )
                    if not is_running or not check_fg():
                        reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                        _emit_stop_or_complete(
                            "aborted", reason,
                            withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                            adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                        )
                        return 2

                    if probe_placed:
                        if adaptive is not None:
                            adaptive.record_copy_success(
                                max(1.0, last_seal_confirm_ms, float(probe_hit_ms or 0.0)),
                                had_retry=True,
                            )
                        holding_orb = False
                        pending_before_slot = None
                        seal_unconfirmed_count = 0
                        place_retry_count = 0
                        step_had_retry = False
                        withdrawn += 1
                        slot_index += 1
                        emit(
                            "progress",
                            withdrawnCount=withdrawn,
                            emptySlotsCount=total_empty,
                            remainingSlots=total_empty - slot_index,
                            slot={"column": col, "row": row},
                        )
                        continue

                    seal_unconfirmed_count += 1
                    step_had_retry = True
                    if adaptive is not None:
                        adaptive.record_anomaly("bestiary-seal-unconfirmed")
                    if seal_unconfirmed_count >= MAX_CONSECUTIVE_UNCONFIRMED:
                        _emit_stop_or_complete(
                            "aborted", "seal-unconfirmed",
                            withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                            adaptive=adaptive, env_key=timing["env_key"],
                        )
                        return 2
                    continue

                # 服务端已确认封印并将魔物球吸附到光标，进入持球状态
                holding_orb = True
                pending_before_slot = before_slot
                seal_unconfirmed_count = 0
            else:
                # 持球重试路径：短暂退避后先做两帧防抖真占用复查，防止高 RTT 晚到落包后再次点击把球重新吸起
                sleep_fn(max(0.04, move_delay))
                if not is_running or not check_fg():
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2
                before_slot = pending_before_slot if pending_before_slot is not None else _grab_bgr(screen_capturer, slot_box)
                late_placed = _check_slot_occupied_debounced(
                    screen_capturer,
                    slot_box,
                    before_slot,
                    classifier=resolved_slot_classifier,
                    debounce_seconds=PLACE_DEBOUNCE_SECONDS,
                    is_running_fn=lambda: is_running and bool(check_fg()),
                    sleep_fn=sleep_fn,
                )
                if not is_running or not check_fg():
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2
                if late_placed:
                    holding_orb = False
                    pending_before_slot = None
                    place_retry_count = 0
                    seal_unconfirmed_count = 0
                    step_had_retry = False
                    withdrawn += 1
                    slot_index += 1
                    emit(
                        "progress",
                        withdrawnCount=withdrawn,
                        emptySlotsCount=total_empty,
                        remainingSlots=total_empty - slot_index,
                        slot={"column": col, "row": row},
                    )
                    continue

            # 2. 持球状态：移至目标背包空位中心并左键单击放入背包（重试时放宽脉宽与超时）
            is_place_retry = place_retry_count > 0
            place_move_delay = max(move_delay, 0.032) if is_place_retry else move_delay
            place_btn_hold = max(btn_hold, 0.032) if is_place_retry else btn_hold
            place_rel_settle = max(rel_settle, 0.028) if is_place_retry else rel_settle
            if not input_driver.move(slot_x, slot_y, place_move_delay):
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                )
                return 2

            if not input_driver.left_click(hold_seconds=place_btn_hold, release_settle=place_rel_settle):
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                )
                return 2

            # 3. 移回魔物执行点并刷新悬停，稳等 >=22ms 离格渲染后再开始截帧校验目标格
            if not input_driver.move(click_point[0], click_point[1], PLACE_LEAVE_SETTLE_SECONDS):
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                )
                return 2

            # 4. 事件驱动双条件+两帧防抖确认目标格真占用（默认 750ms，重试 1050ms）
            place_timeout = (
                max(RETRY_PLACE_TIMEOUT_SECONDS, place_timeout_base * 1.4)
                if is_place_retry
                else place_timeout_base
            )
            placed, place_hit_ms = confirm_slot_placed(
                screen_capturer,
                slot_box,
                before_slot,
                classifier=resolved_slot_classifier,
                timeout_seconds=place_timeout,
                poll_step_seconds=0.015,
                initial_wait_seconds=0.0,
                debounce_seconds=PLACE_DEBOUNCE_SECONDS,
                is_running_fn=lambda: is_running and bool(check_fg()),
                sleep_fn=sleep_fn,
                clock_fn=clock_fn,
            )

            if not is_running or not check_fg():
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                )
                return 2

            if placed:
                confirm_latency_ms = max(1.0, float(last_seal_confirm_ms), float(place_hit_ms or 0.0))
                if adaptive is not None:
                    adaptive.record_copy_success(
                        confirm_latency_ms,
                        had_retry=bool(step_had_retry or is_place_retry),
                    )
                holding_orb = False
                pending_before_slot = None
                place_retry_count = 0
                seal_unconfirmed_count = 0
                step_had_retry = False
                withdrawn += 1
                slot_index += 1
                emit(
                    "progress",
                    withdrawnCount=withdrawn,
                    emptySlotsCount=total_empty,
                    remainingSlots=total_empty - slot_index,
                    slot={"column": col, "row": row},
                )
                continue

            # 持球放包未确认真占用：绝不递增 slot_index、绝不清 holding_orb；补点 1 次失败则安全停机
            place_retry_count += 1
            step_had_retry = True
            if adaptive is not None:
                adaptive.record_anomaly("bestiary-place-unconfirmed")
            if place_retry_count >= MAX_CONSECUTIVE_UNCONFIRMED:
                _emit_stop_or_complete(
                    "aborted", "place-unconfirmed",
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"],
                )
                return 2

        _emit_stop_or_complete(
            "completed", "inventory-full",
            withdrawn=withdrawn, total_empty=total_empty, remaining=0,
            adaptive=adaptive, env_key=timing["env_key"],
        )
        return 0
    finally:
        input_driver.release_all()
        if owns_capturer and screen_capturer is not None:
            try:
                screen_capturer.close()
            except Exception:
                pass


def load_json(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--mode", choices=[BESTIARY_MODE_WITHDRAW, BESTIARY_MODE_DROP_ALL], default=None)
    args = parser.parse_args()
    try:
        config = load_json(args.config)
        if not isinstance(config, dict):
            raise RuntimeError("config-invalid")
        if args.mode:
            config["mode"] = args.mode
        return run_bestiary_withdraw(config)
    except Exception as exc:
        reason = str(exc) or "bestiary-unknown-error"
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        emit("error", reason=reason, **_failure_details(reason))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
