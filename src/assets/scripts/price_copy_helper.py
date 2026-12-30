#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""固定查价复制助手：校验游戏前台与权限边界，并向游戏发送 Ctrl+C。"""

import json
import os
import sys
import time
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    GAME_WINDOW_PROCESS_NAMES,
    GAME_WINDOW_TITLES,
    ParentWatchdog,
    ensure_utf8_stdio,
    game_window_title_priority,
    get_win32_api,
    is_excluded_poe2_process_name,
    is_process_elevated,
    load_game_window_targets,
    query_process_image_name,
    window_process_id,
    window_title,
)

DEFAULT_TITLES = GAME_WINDOW_TITLES
DEFAULT_PROCESS_NAMES = tuple(name.casefold() for name in GAME_WINDOW_PROCESS_NAMES)
DEFAULT_KEY_HOLD_MS = 10
MIN_KEY_HOLD_MS = 5
MAX_KEY_HOLD_MS = 100

HELPER_OVERLAY_TITLES = frozenset({
    "流放助手 - 查价悬浮窗",
    "流放助手 - 剧情悬浮窗",
    "流放助手 - 制作悬浮窗",
    "流放助手 - 背包入库悬浮窗",
    "流放助手 - 调试悬浮窗",
    "流放助手 - 屏幕选取",
    "流放助手 - 背包网格预览悬浮窗",
    "流放助手 - 地图追踪悬浮窗",
    "流放助手 - 商城配方高亮悬浮窗",
    "流放助手 - 仓库控制悬浮窗",
    "流放助手 - 加载提示悬浮窗",
    "流放助手 - 识别反馈悬浮窗",
    "流放助手 - 浮士德识别反馈悬浮窗",
    "流放助手 - 玩法洗词状态悬浮窗",
    "流放助手 - 圣所路线悬浮窗",
    "流放助手 - 圣所控制悬浮窗",
})


def _is_helper_overlay_title(title):
    raw = str(title or "").strip()
    if not raw:
        return False
    if raw in HELPER_OVERLAY_TITLES:
        return True
    return raw.startswith("流放助手 - ") and (raw.endswith("悬浮窗") or raw == "流放助手 - 屏幕选取")


def _classify_title_mismatch_window_kind(title):
    """仅根据内存中的标题分类窗口类别（不输出任何标题、路径或进程名）。"""
    raw = str(title or "").strip()
    if not raw:
        return "unknown"
    if _is_helper_overlay_title(raw):
        return "helper_overlay"
    return "other"


def normalize_hold_ms(value, default=DEFAULT_KEY_HOLD_MS):
    """规范化 Ctrl+C 按下保持时长（毫秒），缺省或非法时回退默认值。"""
    if value is None or isinstance(value, bool):
        return default
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if numeric != numeric or numeric <= 0 or numeric == float("inf"):
        return default
    return max(MIN_KEY_HOLD_MS, min(MAX_KEY_HOLD_MS, numeric))


def inspect_foreground_status(
    *,
    current_elevated=None,
    get_foreground_hwnd=None,
    get_title=None,
    get_pid=None,
    get_process_name=None,
    check_elevated=None,
    get_targets=None,
):
    """校验前台窗口是否匹配游戏及权限边界，并返回 (code, 最小脱敏诊断)。

    code: 0=通过，23=非游戏前台，24=需提权。
    诊断仅包含受控枚举 branch 与 windowKind（game/helper_overlay/other/unknown），
    绝不返回窗口标题、路径、进程名、PID 或截图。
    """
    api = get_win32_api()
    if get_foreground_hwnd is None:
        if api is None:
            return 0, {"branch": "matched", "windowKind": "game"}
        get_foreground_hwnd = api.user32.GetForegroundWindow
    hwnd = get_foreground_hwnd()
    if not hwnd:
        return 23, {"branch": "no_foreground_window", "windowKind": "unknown"}

    titles, process_names = (get_targets or load_game_window_targets)()
    normalized_pnames = {str(name).strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold() for name in process_names if str(name).strip()}

    title = (get_title or window_title)(hwnd)
    if game_window_title_priority(title, titles) < 0:
        return 23, {"branch": "title_mismatch", "windowKind": _classify_title_mismatch_window_kind(title)}

    pid = (get_pid or window_process_id)(hwnd)
    if not pid:
        return 23, {"branch": "no_pid", "windowKind": "unknown"}

    proc_name = (get_process_name or query_process_image_name)(pid)
    if proc_name:
        if is_excluded_poe2_process_name(proc_name):
            return 23, {"branch": "poe2_process_excluded", "windowKind": "other"}
        if proc_name.casefold() not in normalized_pnames:
            return 23, {"branch": "process_name_mismatch", "windowKind": "other"}

    target_elevated = (check_elevated or is_process_elevated)(pid)
    if current_elevated is False and target_elevated is not False:
        return 24, {"branch": "elevation_required", "windowKind": "game" if proc_name else "unknown"}

    if not proc_name:
        return 23, {"branch": "process_name_empty", "windowKind": "unknown"}
    if is_excluded_poe2_process_name(proc_name):
        return 23, {"branch": "poe2_process_excluded", "windowKind": "other"}
    if proc_name.casefold() not in normalized_pnames:
        return 23, {"branch": "process_name_mismatch", "windowKind": "other"}
    return 0, {"branch": "matched", "windowKind": "game"}


def check_foreground_status(
    *,
    current_elevated=None,
    get_foreground_hwnd=None,
    get_title=None,
    get_pid=None,
    get_process_name=None,
    check_elevated=None,
    get_targets=None,
):
    """校验前台窗口是否匹配游戏及权限边界：0=通过，23=非游戏前台，24=需提权。"""
    code, _ = inspect_foreground_status(
        current_elevated=current_elevated,
        get_foreground_hwnd=get_foreground_hwnd,
        get_title=get_title,
        get_pid=get_pid,
        get_process_name=get_process_name,
        check_elevated=check_elevated,
        get_targets=get_targets,
    )
    return code


def main():
    ensure_utf8_stdio()
    if sys.platform != "win32":
        return 0
    mode = sys.argv[1] if len(sys.argv) > 1 else "resident"

    api = get_win32_api()
    user32 = api.user32
    current_elevated = is_process_elevated(os.getpid())

    def check_foreground():
        return inspect_foreground_status(current_elevated=current_elevated)

    def send_copy(hold_ms=None):
        code, diag = check_foreground()
        if code:
            return code, diag
        send_copy_keys(user32, hold_ms=hold_ms)
        return 0, diag

    def send_chat_paste():
        code, diag = check_foreground()
        if code:
            return code, diag
        send_chat_paste_keys(user32)
        return 0, diag

    def emit_oneshot_diag(code, diag):
        if code == 23 and isinstance(diag, dict):
            print(json.dumps({
                "code": code,
                "foregroundBranch": diag.get("branch", "unknown"),
                "foregroundWindowKind": diag.get("windowKind", "unknown"),
            }), flush=True)

    if mode == "check":
        code, diag = check_foreground()
        emit_oneshot_diag(code, diag)
        return code
    if mode == "copy":
        cli_hold_ms = sys.argv[2] if len(sys.argv) > 2 else None
        code, diag = send_copy(hold_ms=cli_hold_ms)
        emit_oneshot_diag(code, diag)
        return code
    if mode == "chat-paste":
        code, diag = send_chat_paste()
        emit_oneshot_diag(code, diag)
        return code

    watchdog = ParentWatchdog(watch_parent_pid=True, watch_stdin=False).start()
    try:
        for raw in sys.stdin:
            raw = raw.strip()
            if not raw:
                continue
            try:
                payload = json.loads(raw)
            except Exception:
                continue
            req_id = payload.get("id")
            action = payload.get("action")
            if action == "quit":
                break
            diag = None
            if action == "check":
                code, diag = check_foreground()
            elif action == "copy":
                code, diag = send_copy(hold_ms=payload.get("holdMs"))
            elif action == "chat-paste":
                code, diag = send_chat_paste()
            else:
                code = 1
            response = {"id": req_id, "ok": code == 0, "code": code}
            if code == 23 and isinstance(diag, dict):
                response["foregroundBranch"] = diag.get("branch", "unknown")
                response["foregroundWindowKind"] = diag.get("windowKind", "unknown")
            print(json.dumps(response), flush=True)
    finally:
        watchdog.stop()
    return 0


def _scan_code(user32, vk):
    try:
        return int(user32.MapVirtualKeyW(vk, 0)) & 0xFF
    except Exception:
        return 0


_KEYEVENTF_EXTENDEDKEY = 0x0001
_KEYEVENTF_KEYUP = 0x0002
_EXTENDED_MODIFIER_VKS = frozenset({0xA3, 0xA5, 0x5B, 0x5C})
_CONFLICTING_MODIFIER_VKS = (0xA3, 0xA0, 0xA1, 0x10, 0xA4, 0xA5, 0x12, 0x5B, 0x5C, 0x43)
_CHAT_CONFLICTING_VKS = (0x11, 0xA2, 0xA3, 0xA0, 0xA1, 0x10, 0xA4, 0xA5, 0x12, 0x5B, 0x5C, 0x0D, 0x56)
VK_RETURN = 0x0D
VK_CONTROL = 0x11
VK_V = 0x56
DEFAULT_CHAT_KEY_HOLD_MS = 25
DEFAULT_CHAT_OPEN_WAIT_MS = 90
DEFAULT_CHAT_PASTE_WAIT_MS = 85
DEFAULT_CHAT_SUBMIT_WAIT_MS = 35


def release_conflicting_modifiers(user32, vks=_CONFLICTING_MODIFIER_VKS):
    released = False
    for vk in vks:
        if user32.GetAsyncKeyState(vk) & 0x8000:
            flags = _KEYEVENTF_KEYUP | (_KEYEVENTF_EXTENDEDKEY if vk in _EXTENDED_MODIFIER_VKS else 0)
            user32.keybd_event(vk, _scan_code(user32, vk), flags, 0)
            released = True
    return released


def send_copy_keys(user32, hold_ms=DEFAULT_KEY_HOLD_MS, sleep_fn=time.sleep):
    """向当前前台游戏窗口发送带扫描码的 Ctrl+C 按键脉冲。"""
    effective_hold_ms = normalize_hold_ms(hold_ms)
    if release_conflicting_modifiers(user32):
        sleep_fn(0.002)
    scan_ctrl = _scan_code(user32, 0x11)
    scan_c = _scan_code(user32, 0x43)
    user32.keybd_event(0x11, scan_ctrl, 0, 0)
    user32.keybd_event(0x43, scan_c, 0, 0)
    sleep_fn(effective_hold_ms / 1000.0)
    user32.keybd_event(0x43, scan_c, 2, 0)
    user32.keybd_event(0x11, scan_ctrl, 2, 0)
    return effective_hold_ms


def send_chat_paste_keys(
    user32,
    *,
    key_hold_ms=DEFAULT_CHAT_KEY_HOLD_MS,
    open_wait_ms=DEFAULT_CHAT_OPEN_WAIT_MS,
    paste_wait_ms=DEFAULT_CHAT_PASTE_WAIT_MS,
    submit_wait_ms=DEFAULT_CHAT_SUBMIT_WAIT_MS,
    sleep_fn=time.sleep,
):
    """严格按「回车开聊 → Ctrl+V 粘贴 → 回车发送」三步向已聚焦的游戏窗口发送聊天指令。"""
    if release_conflicting_modifiers(user32, _CHAT_CONFLICTING_VKS):
        sleep_fn(0.025)

    hold_sec = max(0.01, float(key_hold_ms) / 1000.0)
    open_wait_sec = max(0.03, float(open_wait_ms) / 1000.0)
    paste_wait_sec = max(0.03, float(paste_wait_ms) / 1000.0)
    submit_wait_sec = max(0.01, float(submit_wait_ms) / 1000.0)

    scan_enter = _scan_code(user32, VK_RETURN)
    scan_ctrl = _scan_code(user32, VK_CONTROL)
    scan_v = _scan_code(user32, VK_V)

    # 1. 按回车打开游戏聊天框
    user32.keybd_event(VK_RETURN, scan_enter, 0, 0)
    sleep_fn(hold_sec)
    user32.keybd_event(VK_RETURN, scan_enter, _KEYEVENTF_KEYUP, 0)
    sleep_fn(open_wait_sec)

    # 2. 按 Ctrl+V 粘贴已写入剪贴板的指令（如 /atlaspassives）
    user32.keybd_event(VK_CONTROL, scan_ctrl, 0, 0)
    sleep_fn(0.015)
    user32.keybd_event(VK_V, scan_v, 0, 0)
    sleep_fn(hold_sec)
    user32.keybd_event(VK_V, scan_v, _KEYEVENTF_KEYUP, 0)
    sleep_fn(0.015)
    user32.keybd_event(VK_CONTROL, scan_ctrl, _KEYEVENTF_KEYUP, 0)
    sleep_fn(paste_wait_sec)

    # 3. 再次按回车发送聊天指令
    user32.keybd_event(VK_RETURN, scan_enter, 0, 0)
    sleep_fn(hold_sec)
    user32.keybd_event(VK_RETURN, scan_enter, _KEYEVENTF_KEYUP, 0)
    sleep_fn(submit_wait_sec)
    return True


if __name__ == "__main__":
    raise SystemExit(main())
