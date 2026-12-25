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
INVENTORY_CREST_1080P = (368.0, 292.0, 6.0, 50.0)
INVENTORY_CREST_MARGIN_1080P = 14.0
INVENTORY_CREST_REF_HEIGHT = 2036.0
INVENTORY_CREST_MATCH_THRESHOLD = 0.74
MAX_CONSECUTIVE_UNCONFIRMED = 2

VK_CONTROL = 0x11
VK_LCONTROL = 0xA2
VK_RCONTROL = 0xA3
_KEYEVENTF_EXTENDEDKEY = 0x0001
_KEYEVENTF_KEYUP = 0x0002
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004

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
                half = 72
                c_left, c_top, c_right, c_bottom = cx - half, cy - half, cx + half, cy + half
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


def inventory_slot_box(inv_geom, col, row, margin_ratio=0.16):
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


def card_frame_changed(before_bgr, after_bgr, *, mean_diff_threshold=4.5, changed_ratio_threshold=0.05):
    """比较 Ctrl+左键前后魔物卡片区画面，确认服务端已完成封印（魔物消失/列表上移）并吸附魔物球到光标。"""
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
    return mean_diff >= float(mean_diff_threshold) or changed_ratio >= float(changed_ratio_threshold)


def is_blank_parchment_patch(patch_bgr):
    """检测魔物卡片执行区是否已为空白羊皮纸底色（无魔物图像与名称框）。"""
    if patch_bgr is None:
        return False
    arr = np.asarray(patch_bgr, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] < 16 or arr.shape[1] < 16 or arr.shape[2] < 3:
        return False
    b, g, r = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    gray = 0.114 * b + 0.587 * g + 0.299 * r
    gray_mean = float(gray.mean())
    gray_std = float(gray.std())
    gx = float(np.abs(np.diff(gray, axis=1)).mean()) if gray.shape[1] > 1 else 0.0
    gy = float(np.abs(np.diff(gray, axis=0)).mean()) if gray.shape[0] > 1 else 0.0
    grad = gx + gy
    # 魔物列表空白羊皮纸均值约 130~210、标准差极低(<12)且几乎无边缘梯度(<5.0)
    return gray_mean >= 105.0 and gray_std < 13.0 and grad < 5.5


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
    """魔物园专用轻量键鼠驱动：严格保证异常/中断时释放 Ctrl 与鼠标左键。"""

    def __init__(self, *, foreground_check=None, sleep_fn=time.sleep):
        self._foreground_check = foreground_check or bag.is_game_foreground
        self._sleep = sleep_fn
        self._ctrl_held = False
        self._left_held = False
        self._user32 = None
        if sys.platform == "win32":
            u = ctypes.WinDLL("user32", use_last_error=True)
            u.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
            u.SetCursorPos.restype = wintypes.BOOL
            u.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
            u.MapVirtualKeyW.restype = wintypes.UINT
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

    def move(self, x, y, delay_seconds=0.0):
        if not is_running or not self._foreground_check():
            return False
        if self._user32 is not None:
            self._user32.SetCursorPos(int(round(x)), int(round(y)))
        if delay_seconds > 0:
            self._sleep(float(delay_seconds))
        return is_running and bool(self._foreground_check())

    def press_ctrl(self, settle_seconds=0.02):
        if not is_running or not self._foreground_check():
            return False
        if not self._ctrl_held:
            if self._user32 is not None:
                self._user32.keybd_event(VK_LCONTROL, self._scancode(VK_LCONTROL), 0, 0)
            self._ctrl_held = True
        if settle_seconds > 0:
            self._sleep(float(settle_seconds))
        return is_running and bool(self._foreground_check())

    def release_ctrl(self, settle_seconds=0.01):
        if self._user32 is not None:
            for vk in (VK_LCONTROL, VK_CONTROL, VK_RCONTROL):
                try:
                    pressed = self._ctrl_held or bool(self._user32.GetAsyncKeyState(vk) & 0x8000)
                except Exception:
                    pressed = self._ctrl_held
                if not pressed:
                    continue
                flags = _KEYEVENTF_KEYUP | (_KEYEVENTF_EXTENDEDKEY if vk == VK_RCONTROL else 0)
                try:
                    self._user32.keybd_event(vk, self._scancode(vk), flags, 0)
                except Exception:
                    pass
        self._ctrl_held = False
        if settle_seconds > 0:
            self._sleep(float(settle_seconds))

    def left_click(self, hold_seconds=0.015, release_settle=0.01):
        if not is_running or not self._foreground_check():
            return False
        if self._user32 is not None:
            self._user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        self._left_held = True
        try:
            if hold_seconds > 0:
                self._sleep(float(hold_seconds))
        finally:
            if self._user32 is not None:
                self._user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
            self._left_held = False
        if release_settle > 0:
            self._sleep(float(release_settle))
        return is_running and bool(self._foreground_check())

    def ctrl_left_click(self, *, modifier_settle=0.02, button_hold=0.015, release_settle=0.01):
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
            try:
                self._user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
            except Exception:
                pass
        self._left_held = False
        self.release_ctrl(0.0)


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
    modifier_settle = float(fixed.get("modifier_settle_ms", 20)) / 1000.0
    button_hold = float(fixed.get("button_hold_ms", 15)) / 1000.0
    release_settle = float(fixed.get("release_settle_ms", 10)) / 1000.0
    automation_timing_mode = resolve_automation_timing_mode(config, default="auto")
    env_key, adaptive_profile = resolve_adaptive_profile(config)
    adaptive = None
    if automation_timing_mode == "auto":
        adaptive = AdaptiveHoverController(
            operation_delay_ms=op_delay_ms,
            clipboard_confirm_ms=float(fixed.get("clipboard_confirm_ms", 10)),
            adaptive_profile=adaptive_profile,
            min_move_delay_ms=10.0,
            default_start_move_delay_ms=max(24.0, min(op_delay_ms, 45.0)),
            stable_streak_step=6,
            additive_decrease_ms=2.0,
            backoff_factor=1.35,
            backoff_offset_ms=6.0,
            conservative_physical=True,
        )
    return {
        "automation_timing_mode": automation_timing_mode,
        "op_delay_seconds": op_delay_ms / 1000.0,
        "modifier_settle": modifier_settle,
        "button_hold": button_hold,
        "release_settle": release_settle,
        "env_key": env_key,
        "adaptive": adaptive,
    }


def _emit_stop_or_complete(event, reason, *, withdrawn, total_empty, remaining, adaptive=None, env_key="default", extra=None):
    payload = {
        "reason": reason,
        "withdrawnCount": int(withdrawn),
        "emptySlotsCount": int(total_empty),
        "remainingSlots": int(max(0, remaining)),
    }
    if adaptive is not None:
        summary = adaptive.summary(env_key, slot_count=withdrawn, operationType="bestiary")
        if summary:
            payload["speedProfileSummary"] = summary
    if extra:
        payload.update(extra)
    emit(event, **payload)


def run_bestiary_withdraw(
    config,
    *,
    driver=None,
    capturer=None,
    foreground_check=None,
    inventory_open_check=None,
    empty_slots_collector=None,
    game_bounds=None,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
):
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

        slot_index = 0
        consecutive_unconfirmed = 0
        holding_orb = False
        pending_before_slot = None
        seal_timeout_base = max(0.45, float(config.get("seal_confirm_timeout_ms", 600)) / 1000.0)
        place_timeout_base = max(0.55, float(config.get("place_confirm_timeout_ms", 600)) / 1000.0)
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

            move_delay = adaptive.move_delay_seconds() if adaptive is not None else timing["op_delay_seconds"]
            if adaptive is not None:
                mod_settle, _kh, btn_hold, rel_settle = adaptive.physical_timing_seconds(
                    modifier_settle=timing["modifier_settle"],
                    button_hold=timing["button_hold"],
                    release_settle=timing["release_settle"],
                )
            else:
                mod_settle = timing["modifier_settle"]
                btn_hold = timing["button_hold"]
                rel_settle = timing["release_settle"]

            step_started = clock_fn()
            if not holding_orb:
                before_slot = _grab_bgr(screen_capturer, slot_box)
                # 1. 移至魔物执行坐标悬停稳定后截取卡片基线，再 Ctrl+左键封印并事件驱动轮询确认卡片变化（兼容国际服 150~350ms RTT）
                if not input_driver.move(click_point[0], click_point[1], move_delay):
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                before_card = _grab_bgr(screen_capturer, card_box) if card_box is not None else None
                if (
                    before_card is not None
                    and withdrawn > 0
                    and str(config.get("click_point_mode") or "default") != "custom"
                    and is_blank_parchment_patch(before_card)
                ):
                    _emit_stop_or_complete(
                        "completed", "list-empty",
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"],
                    )
                    return 0
                if not input_driver.ctrl_left_click(
                    modifier_settle=mod_settle,
                    button_hold=btn_hold,
                    release_settle=rel_settle,
                ):
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                # 事件驱动等待服务端回包：卡片区一变即刻放行（国服 20~50ms），国际服高 RTT 最多稳健等待 600~750ms
                seal_timeout = seal_timeout_base * (1.25 if consecutive_unconfirmed > 0 else 1.0)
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

                if not is_running or not check_fg():
                    reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                    _emit_stop_or_complete(
                        "aborted", reason,
                        withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                        adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                    )
                    return 2

                if not sealed:
                    # 卡片区未变化：说明列表已取空或不在魔物园导致封印未生效，绝不空点背包也不产生光标粘球
                    if card_box is not None and str(config.get("click_point_mode") or "default") != "custom":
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
                    consecutive_unconfirmed += 1
                    if adaptive is not None:
                        adaptive.record_anomaly("bestiary-seal-unconfirmed")
                    if consecutive_unconfirmed >= MAX_CONSECUTIVE_UNCONFIRMED:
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
                    continue

                # 服务端已确认封印并将魔物球吸附到光标，进入持球状态
                holding_orb = True
                pending_before_slot = before_slot
            else:
                # 持球重试路径：先核查目标格是否已因高 RTT 延迟落包，若已落包则直接记成功（绝不重复左键把球再吸回鼠标）
                before_slot = pending_before_slot if pending_before_slot is not None else _grab_bgr(screen_capturer, slot_box)
                if slot_frame_changed(before_slot, _grab_bgr(screen_capturer, slot_box)):
                    holding_orb = False
                    pending_before_slot = None
                    withdrawn += 1
                    slot_index += 1
                    consecutive_unconfirmed = 0
                    emit(
                        "progress",
                        withdrawnCount=withdrawn,
                        emptySlotsCount=total_empty,
                        remainingSlots=total_empty - slot_index,
                        slot={"column": col, "row": row},
                    )
                    continue

            # 2. 持球状态：移至目标背包空位中心并左键单击放入背包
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

            # 3. 移回魔物执行点（准备下一轮，同时移开光标避免遮挡目标背包格校验）
            if not input_driver.move(click_point[0], click_point[1], 0.0):
                reason = stop_reason or ("game-not-foreground" if not check_fg() else "user-stopped")
                _emit_stop_or_complete(
                    "aborted", reason,
                    withdrawn=withdrawn, total_empty=total_empty, remaining=total_empty - slot_index,
                    adaptive=adaptive, env_key=timing["env_key"], extra=_failure_details(reason),
                )
                return 2

            # 4. 事件驱动确认目标背包格已落入魔物球（超时覆盖 600~800ms，兼顾国际服高 RTT + 渲染帧延迟）
            place_timeout = place_timeout_base * (1.35 if consecutive_unconfirmed > 0 else 1.0)
            placed = wait_for_frame_change_poll(
                lambda: slot_frame_changed(before_slot, _grab_bgr(screen_capturer, slot_box)),
                timeout_seconds=place_timeout,
                poll_step_seconds=0.015,
                initial_wait_seconds=0.02,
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
                elapsed_ms = max(1.0, (clock_fn() - step_started) * 1000.0)
                if adaptive is not None:
                    adaptive.record_copy_success(min(elapsed_ms * 0.2, 24.0), had_retry=consecutive_unconfirmed > 0)
                holding_orb = False
                pending_before_slot = None
                withdrawn += 1
                slot_index += 1
                consecutive_unconfirmed = 0
                emit(
                    "progress",
                    withdrawnCount=withdrawn,
                    emptySlotsCount=total_empty,
                    remainingSlots=total_empty - slot_index,
                    slot={"column": col, "row": row},
                )
                continue

            # 持球放包未确认：保持 holding_orb=True（下一轮优先对同一目标空格复查/补点放包，绝不顶着粘球回点猎魔笔记）
            consecutive_unconfirmed += 1
            if adaptive is not None:
                adaptive.record_anomaly("bestiary-place-unconfirmed")
            if consecutive_unconfirmed >= MAX_CONSECUTIVE_UNCONFIRMED:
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
    args = parser.parse_args()
    try:
        config = load_json(args.config)
        if not isinstance(config, dict):
            raise RuntimeError("config-invalid")
        return run_bestiary_withdraw(config)
    except Exception as exc:
        reason = str(exc) or "bestiary-unknown-error"
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        emit("error", reason=reason, **_failure_details(reason))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
