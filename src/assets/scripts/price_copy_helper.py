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
    api = get_win32_api()
    if get_foreground_hwnd is None:
        if api is None:
            return 0
        get_foreground_hwnd = api.user32.GetForegroundWindow
    hwnd = get_foreground_hwnd()
    if not hwnd:
        return 23

    titles, process_names = (get_targets or load_game_window_targets)()
    normalized_pnames = {str(name).strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold() for name in process_names if str(name).strip()}

    title = (get_title or window_title)(hwnd)
    if game_window_title_priority(title, titles) < 0:
        return 23

    pid = (get_pid or window_process_id)(hwnd)
    if not pid:
        return 23

    proc_name = (get_process_name or query_process_image_name)(pid)
    if proc_name and (is_excluded_poe2_process_name(proc_name) or proc_name.casefold() not in normalized_pnames):
        return 23

    target_elevated = (check_elevated or is_process_elevated)(pid)
    if current_elevated is False and target_elevated is True:
        return 24

    if not proc_name or is_excluded_poe2_process_name(proc_name) or proc_name.casefold() not in normalized_pnames:
        return 23
    return 0


def main():
    ensure_utf8_stdio()
    if sys.platform != "win32":
        return 0
    mode = sys.argv[1] if len(sys.argv) > 1 else "resident"

    api = get_win32_api()
    user32 = api.user32
    current_elevated = is_process_elevated(os.getpid())

    def check_foreground():
        return check_foreground_status(current_elevated=current_elevated)

    def _scan_code(vk):
        try:
            return int(user32.MapVirtualKeyW(vk, 0)) & 0xFF
        except Exception:
            return 0

    def release_conflicting_modifiers():
        released = False
        for vk in (0xA0, 0xA1, 0x10, 0xA4, 0xA5, 0x12, 0x5B, 0x5C, 0x43):
            if user32.GetAsyncKeyState(vk) & 0x8000:
                user32.keybd_event(vk, _scan_code(vk), 2, 0)
                released = True
        return released

    def send_copy():
        code = check_foreground()
        if code:
            return code
        released_conflict = release_conflicting_modifiers()
        if released_conflict:
            time.sleep(0.002)
        scan_ctrl = _scan_code(0x11)
        scan_c = _scan_code(0x43)
        user32.keybd_event(0x11, scan_ctrl, 0, 0)
        user32.keybd_event(0x43, scan_c, 0, 0)
        time.sleep(0.005)
        user32.keybd_event(0x43, scan_c, 2, 0)
        user32.keybd_event(0x11, scan_ctrl, 2, 0)
        return 0

    if mode == "check":
        return check_foreground()
    if mode == "copy":
        return send_copy()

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
            code = check_foreground() if action == "check" else (send_copy() if action == "copy" else 1)
            print(json.dumps({"id": req_id, "ok": code == 0, "code": code}), flush=True)
    finally:
        watchdog.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
