#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""高权限自动化 Host 原生 Win32 ShellExecuteExW("runas") 启动器。

说明：
- 纯明文脚本，不调用 PowerShell 或编码混淆命令，优先使用带官方签名的 pythonw.exe；
- 启动前检查目标文件是否存在，调用后通过 Win32 错误码与 80ms 快速探活精确区分
  用户取消 UAC（1223）与安全软件拦截/隔离/强杀；
- 统一向标准输出打印单行 UTF-8 JSON 结果供主进程解析。
"""

import argparse
import ctypes
import json
import os
import sys
from ctypes import wintypes

SEE_MASK_NOCLOSEPROCESS = 0x00000040
SEE_MASK_NOASYNC = 0x00000100
SEE_MASK_FLAG_NO_UI = 0x00000400

SW_HIDE = 0
SW_SHOWNORMAL = 1

ERROR_CANCELLED = 1223
AV_BLOCKED_WIN_ERRORS = frozenset({2, 3, 5, 225, 226, 577, 1260})

WAIT_OBJECT_0 = 0x00000000
EARLY_EXIT_PROBE_MS = 80


class SHELLEXECUTEINFOW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("fMask", wintypes.ULONG),
        ("hwnd", wintypes.HWND),
        ("lpVerb", wintypes.LPCWSTR),
        ("lpFile", wintypes.LPCWSTR),
        ("lpParameters", wintypes.LPCWSTR),
        ("lpDirectory", wintypes.LPCWSTR),
        ("nShow", ctypes.c_int),
        ("hInstApp", wintypes.HINSTANCE),
        ("lpIDList", ctypes.c_void_p),
        ("lpClass", wintypes.LPCWSTR),
        ("hkeyClass", wintypes.HKEY),
        ("dwHotKey", wintypes.DWORD),
        ("hIconOrMonitor", wintypes.HANDLE),
        ("hProcess", wintypes.HANDLE),
    ]


def _configure_stdio():
    for stream in (sys.stdout, sys.stderr):
        try:
            if stream is not None and hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def select_target_executable(python_path, *, is_file=os.path.isfile):
    """优先选取与 python_path 同目录的 pythonw.exe（GUI 子系统，无隐藏窗口特征）。"""
    normalized = os.path.normpath(str(python_path or ""))
    if not normalized:
        return "", SW_HIDE
    if os.path.basename(normalized).casefold() == "pythonw.exe":
        return normalized, SW_SHOWNORMAL
    sibling_pythonw = os.path.join(os.path.dirname(normalized), "pythonw.exe")
    if is_file(sibling_pythonw):
        return sibling_pythonw, SW_SHOWNORMAL
    return normalized, SW_HIDE


def build_host_parameters(host_path, descriptor_b64):
    return f'-I "{host_path}" --descriptor-base64 "{descriptor_b64}"'


def _load_win32_apis():
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    shell32.ShellExecuteExW.argtypes = [ctypes.POINTER(SHELLEXECUTEINFOW)]
    shell32.ShellExecuteExW.restype = wintypes.BOOL

    kernel32.GetProcessId.argtypes = [wintypes.HANDLE]
    kernel32.GetProcessId.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    return shell32, kernel32


def launch_elevated_host(
    python_path,
    host_path,
    descriptor_b64,
    *,
    verb="runas",
    is_file=os.path.isfile,
    shell32=None,
    kernel32=None,
    get_last_error=ctypes.get_last_error,
    set_last_error=ctypes.set_last_error,
    probe_ms=EARLY_EXIT_PROBE_MS,
):
    target_exe, n_show = select_target_executable(python_path, is_file=is_file)
    if not target_exe or not is_file(target_exe):
        return {
            "ok": False,
            "reason": "FILE_MISSING",
            "missingPath": target_exe or str(python_path or ""),
        }
    if not host_path or not is_file(host_path):
        return {
            "ok": False,
            "reason": "FILE_MISSING",
            "missingPath": str(host_path or ""),
        }

    if shell32 is None or kernel32 is None:
        if os.name != "nt":
            return {"ok": False, "reason": "UNSUPPORTED_PLATFORM", "winError": 0}
        shell32, kernel32 = _load_win32_apis()

    sei = SHELLEXECUTEINFOW()
    sei.cbSize = ctypes.sizeof(SHELLEXECUTEINFOW)
    sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI
    sei.lpVerb = verb
    sei.lpFile = target_exe
    sei.lpParameters = build_host_parameters(host_path, descriptor_b64)
    sei.lpDirectory = os.path.dirname(host_path)
    sei.nShow = n_show

    set_last_error(0)
    ok = bool(shell32.ShellExecuteExW(ctypes.byref(sei)))
    if not ok:
        win_error = int(get_last_error() or 0)
        if win_error == ERROR_CANCELLED:
            return {"ok": False, "reason": "USER_CANCELLED", "winError": ERROR_CANCELLED}
        if win_error in AV_BLOCKED_WIN_ERRORS:
            return {"ok": False, "reason": "AV_BLOCKED", "winError": win_error}
        return {"ok": False, "reason": "SHELL_EXECUTE_FAILED", "winError": win_error}

    h_process = sei.hProcess
    if not h_process:
        return {"ok": False, "reason": "HOST_PID_UNAVAILABLE", "winError": 0}

    try:
        pid = int(kernel32.GetProcessId(h_process))
        if pid <= 0:
            return {"ok": False, "reason": "HOST_PID_UNAVAILABLE", "winError": 0}
        wait_result = int(kernel32.WaitForSingleObject(h_process, int(probe_ms)))
        if wait_result == WAIT_OBJECT_0:
            exit_code = wintypes.DWORD(0)
            got_code = bool(kernel32.GetExitCodeProcess(h_process, ctypes.byref(exit_code)))
            code_value = int(exit_code.value) if got_code else 1
            if code_value != 0:
                return {
                    "ok": False,
                    "reason": "PROCESS_KILLED_EARLY",
                    "winError": 0,
                    "exitCode": code_value,
                    "processId": pid,
                }
        return {"ok": True, "processId": pid}
    finally:
        kernel32.CloseHandle(h_process)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Launch elevated PoE automation host via Win32 ShellExecuteExW")
    parser.add_argument("--python-path", required=True)
    parser.add_argument("--host-path", required=True)
    parser.add_argument("--descriptor-base64", required=True)
    return parser.parse_args(argv)


def main(argv=None):
    _configure_stdio()
    args = parse_args(argv)
    result = launch_elevated_host(args.python_path, args.host_path, args.descriptor_base64)
    print(json.dumps(result, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
