#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""固定游戏窗口激活脚本：校验标题与进程白名单，并将可信游戏窗口切到前台。"""

import ctypes
import json
import os
import re
import sys
import time
from ctypes import wintypes


def _configure_stdio():
    for stream in (sys.stdout, sys.stderr):
        try:
            if stream is not None and hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def main():
    _configure_stdio()
    if sys.platform != "win32":
        return 0
    if len(sys.argv) < 3:
        return 1

    u = ctypes.WinDLL("user32", use_last_error=True)
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    a = ctypes.WinDLL("advapi32", use_last_error=True)
    titles = tuple(str(v).strip() for v in json.loads(sys.argv[1]) if str(v).strip())
    process_names = tuple(os.path.basename(str(v).strip()).casefold() for v in json.loads(sys.argv[2]) if str(v).strip())

    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    u.GetForegroundWindow.argtypes = []
    u.GetForegroundWindow.restype = wintypes.HWND
    u.IsWindow.argtypes = [wintypes.HWND]
    u.IsWindow.restype = wintypes.BOOL
    u.IsWindowVisible.argtypes = [wintypes.HWND]
    u.IsWindowVisible.restype = wintypes.BOOL
    u.IsIconic.argtypes = [wintypes.HWND]
    u.IsIconic.restype = wintypes.BOOL
    u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u.GetWindowTextLengthW.restype = ctypes.c_int
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowTextW.restype = ctypes.c_int
    u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    u.GetWindowThreadProcessId.restype = wintypes.DWORD
    u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u.GetWindowRect.restype = wintypes.BOOL
    u.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    u.EnumWindows.restype = wintypes.BOOL
    u.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    u.AttachThreadInput.restype = wintypes.BOOL
    u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u.ShowWindow.restype = wintypes.BOOL
    u.BringWindowToTop.argtypes = [wintypes.HWND]
    u.BringWindowToTop.restype = wintypes.BOOL
    u.SetForegroundWindow.argtypes = [wintypes.HWND]
    u.SetForegroundWindow.restype = wintypes.BOOL
    u.SetFocus.argtypes = [wintypes.HWND]
    u.SetFocus.restype = wintypes.HWND

    k.GetCurrentThreadId.argtypes = []
    k.GetCurrentThreadId.restype = wintypes.DWORD
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.OpenProcess.restype = wintypes.HANDLE
    k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    k.QueryFullProcessImageNameW.restype = wintypes.BOOL
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    k.CloseHandle.restype = wintypes.BOOL

    a.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    a.OpenProcessToken.restype = wintypes.BOOL
    a.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    a.GetTokenInformation.restype = wintypes.BOOL

    def identity(hwnd):
        if not hwnd or not u.IsWindow(hwnd):
            return ("", "", 0)
        length = u.GetWindowTextLengthW(hwnd)
        title_buffer = ctypes.create_unicode_buffer(length + 1)
        u.GetWindowTextW(hwnd, title_buffer, length + 1)
        pid = wintypes.DWORD()
        u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        process_name = ""
        handle = k.OpenProcess(0x1000, False, pid.value) if pid.value else None
        if handle:
            try:
                size = wintypes.DWORD(32768)
                process_buffer = ctypes.create_unicode_buffer(size.value)
                if k.QueryFullProcessImageNameW(handle, 0, process_buffer, ctypes.byref(size)):
                    process_name = os.path.basename(process_buffer.value)
            finally:
                k.CloseHandle(handle)
        return (title_buffer.value, process_name, pid.value)

    poe2_title_patterns = (
        re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
        re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
        re.compile(r"流放之路\s*2(?=$|[^\d])"),
        re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
    )
    poe2_process_pattern = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)

    def is_poe2_title(title):
        text = str(title or "").strip()
        return bool(text) and any(pattern.search(text) for pattern in poe2_title_patterns)

    def is_poe2_process(name):
        base = os.path.basename(str(name or "").strip())
        return bool(base and poe2_process_pattern.match(base))

    def title_priority(title):
        if is_poe2_title(title):
            return len(titles)
        folded = title.casefold()
        for index, value in enumerate(titles):
            if value.casefold() in folded:
                return index
        return len(titles)

    token_elevation = 20

    def is_elevated(pid):
        if not pid:
            return None
        ctypes.set_last_error(0)
        process = k.OpenProcess(0x1000, False, pid)
        if not process:
            if ctypes.get_last_error() == 5:
                return True
            return None
        token = wintypes.HANDLE()
        try:
            ctypes.set_last_error(0)
            if not a.OpenProcessToken(process, 0x0008, ctypes.byref(token)):
                # 普通权限进程访问高权限进程令牌会返回 ERROR_ACCESS_DENIED (5)
                if ctypes.get_last_error() == 5:
                    return True
                return None
            elevated = wintypes.DWORD()
            needed = wintypes.DWORD()
            ok = a.GetTokenInformation(token, token_elevation, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))
            return bool(elevated.value) if ok else None
        finally:
            if token and token.value:
                k.CloseHandle(token)
            k.CloseHandle(process)

    current_elevated = is_elevated(os.getpid())
    foreground = u.GetForegroundWindow()
    if foreground and u.IsWindowVisible(foreground) and not u.IsIconic(foreground):
        fg_title, fg_process, fg_pid = identity(foreground)
        if title_priority(fg_title) < len(titles) and not is_poe2_process(fg_process) and fg_process.casefold() in process_names:
            fg_elevated = is_elevated(fg_pid)
            if current_elevated is False and fg_elevated is not False:
                return 24
            print(json.dumps({"title": fg_title, "processName": fg_process, "elevated": fg_elevated}, ensure_ascii=False))
            return 0

    candidates = []

    def visit(hwnd, _lparam):
        if not u.IsWindowVisible(hwnd):
            return True
        title, process_name, pid = identity(hwnd)
        if title_priority(title) >= len(titles) or is_poe2_process(process_name) or process_name.casefold() not in process_names:
            return True
        rect = wintypes.RECT()
        area = 0
        if u.GetWindowRect(hwnd, ctypes.byref(rect)):
            area = max(0, rect.right - rect.left) * max(0, rect.bottom - rect.top)
        candidates.append((title_priority(title), bool(u.IsIconic(hwnd)), hwnd != foreground, -area, int(hwnd), title, process_name, pid))
        return True

    u.EnumWindows(callback_type(visit), 0)
    if not candidates:
        return 23
    candidates.sort(key=lambda item: item[:5])
    _, _, _, _, hwnd_value, selected_title, selected_process, selected_pid = candidates[0]
    hwnd = wintypes.HWND(hwnd_value)
    selected_elevated = is_elevated(selected_pid)
    if current_elevated is False and selected_elevated is not False:
        return 24

    current_thread = k.GetCurrentThreadId()
    foreground_thread = u.GetWindowThreadProcessId(foreground, None) if foreground else 0
    target_thread = u.GetWindowThreadProcessId(hwnd, None)
    attached_foreground = bool(foreground_thread and foreground_thread != current_thread and u.AttachThreadInput(current_thread, foreground_thread, True))
    attached_target = bool(target_thread and target_thread != current_thread and target_thread != foreground_thread and u.AttachThreadInput(current_thread, target_thread, True))
    try:
        if u.IsIconic(hwnd):
            u.ShowWindow(hwnd, 9)
        u.BringWindowToTop(hwnd)
        u.SetForegroundWindow(hwnd)
        u.SetFocus(hwnd)
    finally:
        if attached_target:
            u.AttachThreadInput(current_thread, target_thread, False)
        if attached_foreground:
            u.AttachThreadInput(current_thread, foreground_thread, False)

    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline and u.GetForegroundWindow() != hwnd_value:
        time.sleep(0.05)
    if u.GetForegroundWindow() != hwnd_value:
        return 25
    actual_title, actual_process, _ = identity(hwnd)
    if title_priority(actual_title) >= len(titles) or actual_process.casefold() not in process_names:
        return 26
    print(json.dumps({"title": actual_title or selected_title, "processName": actual_process or selected_process, "elevated": selected_elevated}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
