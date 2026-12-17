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

TH32CS_SNAPPROCESS = 0x00000002
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

POE2_TITLE_PATTERNS = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
POE2_PROCESS_PATTERN = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)
DEFAULT_DIAGNOSTIC_TITLE_HINTS = ("流放之路", "path of exile", "流亡黯道")
IGNORED_NON_GAME_PROCESSES = frozenset({
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "vivaldi.exe",
    "qqbrowser.exe",
    "360se.exe",
    "360chrome.exe",
    "360chromex.exe",
    "sogouexplorer.exe",
    "ucbrowser.exe",
    "liebao.exe",
    "maxthon.exe",
    "quark.exe",
    "2345explorer.exe",
    "iexplore.exe",
    "bilibili.exe",
    "potplayermini64.exe",
    "potplayermini.exe",
    "vlc.exe",
    "mpv.exe",
    "douyu.exe",
    "huya.exe",
    "obs64.exe",
    "obs32.exe",
    "wechat.exe",
    "qq.exe",
    "discord.exe",
    "explorer.exe",
    "electron.exe",
    "poe-cn-helper.exe",
    "流放助手.exe",
})


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


def is_poe2_title(title):
    text = str(title or "").strip()
    return bool(text) and any(pattern.search(text) for pattern in POE2_TITLE_PATTERNS)


def is_poe2_process(name):
    base = os.path.basename(str(name or "").strip())
    return bool(base and POE2_PROCESS_PATTERN.match(base))


def is_ignored_non_game_process(name):
    base = os.path.basename(str(name or "").strip()).casefold()
    return bool(base and base in IGNORED_NON_GAME_PROCESSES)


def resolve_process_identity_with_fallback(pid, open_and_query, toolhelp_lookup):
    """优先使用 OpenProcess+QueryFullProcessImageNameW，失败或为空时降级 Toolhelp32 免句柄查找。"""
    if not pid:
        return ("", "")
    executable_path, process_name = open_and_query(pid)
    if process_name:
        return (executable_path, process_name)
    fallback_name = str(toolhelp_lookup(pid) or "").strip()
    if fallback_name:
        return (executable_path, os.path.basename(fallback_name))
    return (executable_path, "")


def select_candidate_or_failure_code(
    visible_windows,
    titles,
    process_names,
    current_elevated,
    is_elevated_fn,
):
    """纯函数窗口筛选与提权判定（便于单元测试覆盖 ACCESS_DENIED + Toolhelp32 降级路径）。"""
    normalized_titles = tuple(str(v).strip() for v in titles if str(v).strip())
    normalized_processes = tuple(os.path.basename(str(v).strip()).casefold() for v in process_names if str(v).strip())

    def title_priority(title):
        if is_poe2_title(title):
            return len(normalized_titles)
        folded = str(title or "").casefold()
        for index, value in enumerate(normalized_titles):
            if value.casefold() in folded:
                return index
        return len(normalized_titles)

    candidates = []
    poe2_matches = []
    for item in visible_windows:
        title = str(item.get("title") or "").strip()
        process_name = os.path.basename(str(item.get("processName") or "").strip())
        pid = int(item.get("pid") or 0)
        minimized = bool(item.get("minimized"))
        foreground = bool(item.get("foreground"))
        area = max(0, int(item.get("area") or 0))
        hwnd_value = int(item.get("hwnd") or 0)

        if is_poe2_process(process_name) or (is_poe2_title(title) and not is_ignored_non_game_process(process_name)):
            poe2_matches.append((minimized, not foreground, -area, title, process_name))
            continue

        prio = title_priority(title)
        if prio >= len(normalized_titles) or process_name.casefold() not in normalized_processes:
            continue
        candidates.append((prio, minimized, not foreground, -area, hwnd_value, title, process_name, pid))

    if not candidates:
        if poe2_matches:
            poe2_matches.sort(key=lambda entry: entry[:3])
            _, _, _, poe2_title, poe2_proc = poe2_matches[0]
            return (27, None, {"reason": "poe2-unsupported", "windowTitle": poe2_title, "processName": poe2_proc})
        return (23, None, None)

    candidates.sort(key=lambda entry: entry[:5])
    selected = candidates[0]
    selected_pid = selected[7]
    selected_elevated = is_elevated_fn(selected_pid)
    if current_elevated is False and selected_elevated is not False:
        return (24, None, None)
    return (0, selected, {"elevated": selected_elevated})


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
    diagnostic_title_hints = tuple({*(t.casefold() for t in titles if t), *DEFAULT_DIAGNOSTIC_TITLE_HINTS})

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
    k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    k.Process32FirstW.restype = wintypes.BOOL
    k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    k.Process32NextW.restype = wintypes.BOOL
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    k.CloseHandle.restype = wintypes.BOOL

    a.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    a.OpenProcessToken.restype = wintypes.BOOL
    a.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    a.GetTokenInformation.restype = wintypes.BOOL

    toolhelp_cache = {"loaded": False, "map": {}}

    def lookup_toolhelp_process_name(target_pid):
        if not toolhelp_cache["loaded"]:
            toolhelp_cache["loaded"] = True
            snap = k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
            if snap and snap != INVALID_HANDLE_VALUE:
                try:
                    entry = PROCESSENTRY32W()
                    entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
                    if k.Process32FirstW(snap, ctypes.byref(entry)):
                        while True:
                            exe_name = os.path.basename(str(entry.szExeFile or "").strip())
                            if exe_name:
                                toolhelp_cache["map"][int(entry.th32ProcessID)] = exe_name
                            if not k.Process32NextW(snap, ctypes.byref(entry)):
                                break
                finally:
                    k.CloseHandle(snap)
        return toolhelp_cache["map"].get(int(target_pid), "")

    def open_and_query_process(target_pid):
        executable_path = ""
        process_name = ""
        handle = k.OpenProcess(0x1000, False, target_pid) if target_pid else None
        if handle:
            try:
                size = wintypes.DWORD(32768)
                process_buffer = ctypes.create_unicode_buffer(size.value)
                if k.QueryFullProcessImageNameW(handle, 0, process_buffer, ctypes.byref(size)):
                    executable_path = process_buffer.value
                    process_name = os.path.basename(executable_path)
            finally:
                k.CloseHandle(handle)
        return (executable_path, process_name)

    def identity(hwnd):
        if not hwnd or not u.IsWindow(hwnd):
            return ("", "", "", 0)
        length = u.GetWindowTextLengthW(hwnd)
        title_buffer = ctypes.create_unicode_buffer(length + 1)
        u.GetWindowTextW(hwnd, title_buffer, length + 1)
        pid = wintypes.DWORD()
        u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        executable_path, process_name = resolve_process_identity_with_fallback(
            pid.value, open_and_query_process, lookup_toolhelp_process_name
        )
        return (title_buffer.value, process_name, executable_path, pid.value)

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
        fg_title, fg_process, _, fg_pid = identity(foreground)
        if title_priority(fg_title) < len(titles) and not is_poe2_process(fg_process) and fg_process.casefold() in process_names:
            fg_elevated = is_elevated(fg_pid)
            if current_elevated is False and fg_elevated is not False:
                return 24
            print(json.dumps({"title": fg_title, "processName": fg_process, "elevated": fg_elevated}, ensure_ascii=False))
            return 0

    candidates = []
    diagnostic_candidates = []
    poe2_candidates = []

    def is_diagnostic_relevant(title, process_name):
        if is_poe2_process(process_name) or is_poe2_title(title):
            return True
        if process_name and process_name.casefold() in process_names:
            return True
        folded = title.casefold()
        return any(hint in folded for hint in diagnostic_title_hints)

    def visit(hwnd, _lparam):
        if not u.IsWindowVisible(hwnd):
            return True
        title, process_name, executable_path, pid = identity(hwnd)
        stripped_title = title.strip()
        if not stripped_title and not process_name:
            return True
        rect = wintypes.RECT()
        area = 0
        if u.GetWindowRect(hwnd, ctypes.byref(rect)):
            area = max(0, rect.right - rect.left) * max(0, rect.bottom - rect.top)
        minimized = bool(u.IsIconic(hwnd))
        is_fg = hwnd == foreground

        if is_diagnostic_relevant(stripped_title, process_name):
            diagnostic_candidates.append({
                "title": stripped_title,
                "processName": process_name,
                "executablePath": executable_path,
                "foreground": is_fg,
                "minimized": minimized,
                "area": area,
            })

        if is_poe2_process(process_name) or (is_poe2_title(stripped_title) and not is_ignored_non_game_process(process_name)):
            poe2_candidates.append((minimized, not is_fg, -area, stripped_title, process_name))
            return True

        if title_priority(title) >= len(titles) or is_poe2_process(process_name) or process_name.casefold() not in process_names:
            return True
        candidates.append((title_priority(title), minimized, hwnd != foreground, -area, int(hwnd), title, process_name, pid))
        return True

    u.EnumWindows(callback_type(visit), 0)
    if not candidates:
        payload = {"candidates": diagnostic_candidates}
        if poe2_candidates:
            poe2_candidates.sort(key=lambda item: item[:3])
            _, _, _, poe2_title, poe2_proc = poe2_candidates[0]
            payload.update({
                "reason": "poe2-unsupported",
                "windowTitle": poe2_title,
                "processName": poe2_proc,
            })
            print(json.dumps(payload, ensure_ascii=False))
            return 27
        print(json.dumps(payload, ensure_ascii=False))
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
    actual_title, actual_process, _, _ = identity(hwnd)
    if title_priority(actual_title) >= len(titles) or actual_process.casefold() not in process_names:
        return 26
    print(json.dumps({"title": actual_title or selected_title, "processName": actual_process or selected_process, "elevated": selected_elevated}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
