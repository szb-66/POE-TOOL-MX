#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""轻量 Win32 进程探测与修饰键释放辅助脚本（纯标准库，零 PowerShell/CLR 启动）。

模式：
- --mode sessions          : 列出所有 PathOfExile* 进程 PID 与创建时间（UTC ISO-8601），JSON 输出。
- --mode exists --pid <id> : 判断指定 PID 是否存活，JSON 输出 {"exists": true|false}。
- --mode release-modifiers : 释放当前仍处于按下状态的 Ctrl/Shift/Alt 修饰键，JSON 输出 {"released": [...]}。
- --mode worker            : 常驻 NDJSON 协议模式，复用单一轻量 Python 进程避免高频进程派生。
"""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import json
import os
import sys
import threading
import time


TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SYNCHRONIZE = 0x00100000
WAIT_OBJECT_0 = 0x00000000
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
FILETIME_EPOCH_DIFF_100NS = 116444736000000000

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002

MODIFIER_VIRTUAL_KEYS = (
    0xA2,  # VK_LCONTROL
    0xA3,  # VK_RCONTROL
    0x11,  # VK_CONTROL
    0xA0,  # VK_LSHIFT
    0xA1,  # VK_RSHIFT
    0x10,  # VK_SHIFT
    0xA4,  # VK_LMENU
    0xA5,  # VK_RMENU
    0x12,  # VK_MENU
)
EXTENDED_MODIFIER_VKS = frozenset({0xA3, 0xA5})


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_void_p),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


class FILETIME(ctypes.Structure):
    _fields_ = [
        ("dwLowDateTime", wintypes.DWORD),
        ("dwHighDateTime", wintypes.DWORD),
    ]


_KERNEL32 = None
_USER32 = None


def _get_kernel32():
    global _KERNEL32
    if _KERNEL32 is None:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        k32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32FirstW.restype = wintypes.BOOL
        k32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32NextW.restype = wintypes.BOOL
        k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k32.OpenProcess.restype = wintypes.HANDLE
        k32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.LPWSTR,
            ctypes.POINTER(wintypes.DWORD),
        ]
        k32.QueryFullProcessImageNameW.restype = wintypes.BOOL
        k32.GetProcessTimes.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(FILETIME),
            ctypes.POINTER(FILETIME),
            ctypes.POINTER(FILETIME),
            ctypes.POINTER(FILETIME),
        ]
        k32.GetProcessTimes.restype = wintypes.BOOL
        k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.WaitForSingleObject.restype = wintypes.DWORD
        k32.CloseHandle.argtypes = [wintypes.HANDLE]
        k32.CloseHandle.restype = wintypes.BOOL
        _KERNEL32 = k32
    return _KERNEL32


def _get_user32():
    global _USER32
    if _USER32 is None:
        u32 = ctypes.WinDLL("user32", use_last_error=True)
        u32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        u32.GetAsyncKeyState.restype = ctypes.c_short
        u32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        u32.MapVirtualKeyW.restype = wintypes.UINT
        u32.keybd_event.argtypes = [wintypes.BYTE, wintypes.BYTE, wintypes.DWORD, ctypes.c_void_p]
        u32.keybd_event.restype = None
        _USER32 = u32
    return _USER32


def _filetime_to_iso_utc(ft: FILETIME) -> str | None:
    ticks = (int(ft.dwHighDateTime) << 32) | int(ft.dwLowDateTime)
    if ticks <= FILETIME_EPOCH_DIFF_100NS:
        return None
    microseconds = (ticks - FILETIME_EPOCH_DIFF_100NS) // 10
    try:
        dt = datetime.fromtimestamp(microseconds / 1_000_000.0, tz=timezone.utc)
        return dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    except (OSError, OverflowError, ValueError):
        return None


def _is_target_poe_exe(exe_name: str) -> bool:
    folded = str(exe_name or "").strip().casefold()
    if not folded.startswith("pathofexile"):
        return False
    # 排除流放之路 2 客户端进程，避免误绑定
    if folded.startswith("pathofexile2") or "pathofexile_2" in folded:
        return False
    return True


def _iter_snapshot_processes(kernel32=None):
    k32 = kernel32 or _get_kernel32()
    snapshot = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snapshot or snapshot == INVALID_HANDLE_VALUE:
        raise OSError(ctypes.get_last_error(), "CreateToolhelp32Snapshot failed")
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        if not k32.Process32FirstW(snapshot, ctypes.byref(entry)):
            return
        while True:
            yield int(entry.th32ProcessID), str(entry.szExeFile or "")
            if not k32.Process32NextW(snapshot, ctypes.byref(entry)):
                break
    finally:
        k32.CloseHandle(snapshot)


def _query_process_start_time_and_name(pid: int, kernel32=None) -> tuple[str | None, str | None]:
    k32 = kernel32 or _get_kernel32()
    # 仅申请最低权限 PROCESS_QUERY_LIMITED_INFORMATION (0x1000)，绝不碰 PROCESS_VM_READ
    handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return None, None
    try:
        image_name = None
        buf_len = wintypes.DWORD(1024)
        buf = ctypes.create_unicode_buffer(buf_len.value)
        if k32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(buf_len)):
            raw_path = buf.value
            if raw_path:
                image_name = raw_path.rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
        creation = FILETIME()
        exit_time = FILETIME()
        kernel_time = FILETIME()
        user_time = FILETIME()
        started_at = None
        if k32.GetProcessTimes(
            handle,
            ctypes.byref(creation),
            ctypes.byref(exit_time),
            ctypes.byref(kernel_time),
            ctypes.byref(user_time),
        ):
            started_at = _filetime_to_iso_utc(creation)
        return started_at, image_name
    finally:
        k32.CloseHandle(handle)


def list_client_process_sessions(kernel32=None) -> list[dict[str, object]]:
    if os.name != "nt" and kernel32 is None:
        return []
    sessions: list[dict[str, object]] = []
    for pid, exe_name in _iter_snapshot_processes(kernel32=kernel32):
        if pid <= 0 or not _is_target_poe_exe(exe_name):
            continue
        started_at, queried_name = _query_process_start_time_and_name(pid, kernel32=kernel32)
        if queried_name and not _is_target_poe_exe(queried_name):
            continue
        sessions.append({"id": pid, "startedAt": started_at})
    return sessions


def check_process_exists(target_pid: int, kernel32=None) -> dict[str, bool]:
    if os.name != "nt" and kernel32 is None:
        return {"exists": False}
    pid_int = int(target_pid)
    if pid_int <= 0:
        return {"exists": False}
    for pid, _exe_name in _iter_snapshot_processes(kernel32=kernel32):
        if pid == pid_int:
            return {"exists": True}
    return {"exists": False}


def release_stuck_modifier_keys(user32=None) -> list[int]:
    if os.name != "nt" and user32 is None:
        return []
    u32 = user32 or _get_user32()
    released: list[int] = []
    for vk in MODIFIER_VIRTUAL_KEYS:
        try:
            state = int(u32.GetAsyncKeyState(vk))
        except Exception:
            continue
        if not (state & 0x8000):
            continue
        scancode = 0
        try:
            scancode = int(u32.MapVirtualKeyW(vk, 0)) & 0xFF
        except Exception:
            scancode = 0
        flags = KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_MODIFIER_VKS else 0)
        try:
            u32.keybd_event(vk, scancode, flags, 0)
            released.append(vk)
        except Exception:
            continue
    return released


def _start_parent_watchdog(parent_pid: int) -> None:
    if os.name != "nt" or parent_pid <= 0:
        return

    def _watch():
        try:
            k32 = _get_kernel32()
            handle = k32.OpenProcess(SYNCHRONIZE, False, int(parent_pid))
            if not handle:
                # 无法打开父进程句柄时回退轻量快照轮询
                while True:
                    time.sleep(2.0)
                    if not check_process_exists(parent_pid).get("exists", False):
                        os._exit(0)
            try:
                k32.WaitForSingleObject(handle, 0xFFFFFFFF)
                os._exit(0)
            finally:
                k32.CloseHandle(handle)
        except Exception:
            return

    threading.Thread(target=_watch, name="client-probe-parent-watchdog", daemon=True).start()


def _run_worker(parent_pid: int = 0) -> int:
    if parent_pid > 0:
        _start_parent_watchdog(parent_pid)
    stdin = sys.stdin
    stdout = sys.stdout
    for raw_line in stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("invalid request")
            req_id = request.get("id")
            cmd = request.get("cmd")
            if cmd == "shutdown":
                stdout.write(json.dumps({"id": req_id, "ok": True, "data": {"stopped": True}}, separators=(",", ":")) + "\n")
                stdout.flush()
                return 0
            if cmd == "sessions":
                data = list_client_process_sessions()
            elif cmd == "exists":
                pid = int(request.get("pid", 0))
                data = check_process_exists(pid)
            elif cmd == "release-modifiers":
                data = {"released": release_stuck_modifier_keys()}
            else:
                raise ValueError(f"unknown command: {cmd}")
            stdout.write(json.dumps({"id": req_id, "ok": True, "data": data}, separators=(",", ":")) + "\n")
            stdout.flush()
        except Exception as error:
            stdout.write(
                json.dumps(
                    {"id": req_id, "ok": False, "error": str(error)[:240]},
                    ensure_ascii=False,
                    separators=(",", ":"),
                ) + "\n"
            )
            stdout.flush()
    return 0


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(sys.stdin, "reconfigure"):
        try:
            sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="流放助手轻量 Win32 进程探测辅助程序")
    parser.add_argument("--mode", choices=("sessions", "exists", "release-modifiers", "worker"), required=True)
    parser.add_argument("--pid", type=int, default=0)
    parser.add_argument("--parent-pid", type=int, default=0)
    args = parser.parse_args(argv)

    if args.mode == "worker":
        return _run_worker(parent_pid=args.parent_pid)
    if args.mode == "sessions":
        sys.stdout.write(json.dumps(list_client_process_sessions(), separators=(",", ":")) + "\n")
        sys.stdout.flush()
        return 0
    if args.mode == "exists":
        sys.stdout.write(json.dumps(check_process_exists(args.pid), separators=(",", ":")) + "\n")
        sys.stdout.flush()
        return 0
    if args.mode == "release-modifiers":
        sys.stdout.write(json.dumps({"released": release_stuck_modifier_keys()}, separators=(",", ":")) + "\n")
        sys.stdout.flush()
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
