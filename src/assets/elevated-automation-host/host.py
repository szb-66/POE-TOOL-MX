#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""薄高权限自动化 Host：仅接受固定操作白名单并通过单连接命名管道受控执行。"""

import base64
import codecs
import ctypes
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections import OrderedDict, deque
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path


PIPE_NAME_RE = re.compile(r"^\\\\\.\\pipe\\PoECNHelper\.ElevatedAutomation\.[A-Za-z0-9._-]{8,128}$")
MAX_MESSAGE_BYTES = 32 * 1024 * 1024
MAX_STDOUT_CHUNK = 64 * 1024
CONNECT_TIMEOUT_SECONDS = 30.0
ALLOWED_ENV_KEYS = frozenset({
    "POE_GAME_WINDOW_TITLES_FILE",
    "POE_PARSE_TRANSPORT",
    "POE_ENABLE_PYNPUT_HOTKEY",
    "FAUSTUS_TIMING",
    "OC_DISABLE_DOT_ACCESS_WARNING",
    "OPENBLAS_NUM_THREADS",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "PYTHONUNBUFFERED",
    "PYTHONIOENCODING",
    "PYTHONUTF8",
})
DEFAULT_NATIVE_THREAD_ENV_KEYS = (
    "OPENBLAS_NUM_THREADS",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
)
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
_EXTENDED_MODIFIER_VKS = frozenset({0xA3, 0xA5})
_KEYEVENTF_EXTENDEDKEY = 0x0001
_KEYEVENTF_KEYUP = 0x0002
_MODIFIER_USER32 = None


def _get_modifier_user32():
    global _MODIFIER_USER32
    if _MODIFIER_USER32 is None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        user32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        user32.MapVirtualKeyW.restype = wintypes.UINT
        user32.keybd_event.argtypes = [wintypes.BYTE, wintypes.BYTE, wintypes.DWORD, ctypes.c_void_p]
        user32.keybd_event.restype = None
        _MODIFIER_USER32 = user32
    return _MODIFIER_USER32


def release_stuck_modifier_keys(user32=None):
    """检查并释放当前仍处于按下状态的 Ctrl/Shift/Alt 修饰键，防止强杀自动化子进程后 OS 级卡键。"""
    if os.name != "nt" and user32 is None:
        return []
    released = []
    try:
        u32 = user32 if user32 is not None else _get_modifier_user32()
    except Exception:
        return released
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
        flags = _KEYEVENTF_KEYUP | (_KEYEVENTF_EXTENDEDKEY if vk in _EXTENDED_MODIFIER_VKS else 0)
        try:
            u32.keybd_event(vk, scancode, flags, 0)
            released.append(vk)
        except Exception:
            continue
    return released


@dataclass(frozen=True)
class OperationSpec:
    script: str
    kind: str = "bundled"  # "bundled" or "configured-template"
    use_script_dir_cwd: bool = False
    releases_modifiers_on_stop: bool = False


OPERATION_SPECS = {
    "window.activate-game": OperationSpec("activate_game_window.py"),
    "price.copy-item": OperationSpec("price_copy_helper.py", releases_modifiers_on_stop=True),
    "crafting.items": OperationSpec("crafting_template.py", kind="configured-template", use_script_dir_cwd=True, releases_modifiers_on_stop=True),
    "crafting.maps": OperationSpec("map_rolling_template.py", kind="configured-template", use_script_dir_cwd=True, releases_modifiers_on_stop=True),
    "combat.assist": OperationSpec("combat_assist_template.py", releases_modifiers_on_stop=True),
    "bag.auto-stash": OperationSpec("bag_auto_stash_template.py", releases_modifiers_on_stop=True),
    "chaos-recipe.pickup": OperationSpec("chaos_recipe_pick_template.py", releases_modifiers_on_stop=True),
    "stash-tabs.select": OperationSpec("stash_tab_selector.py"),
    "stash-pickup.run": OperationSpec("junfeng_highlight_pickup.py", releases_modifiers_on_stop=True),
    "junfeng.pickup": OperationSpec("junfeng_highlight_pickup.py", releases_modifiers_on_stop=True),
    "bestiary.pickup": OperationSpec("bestiary_auto_withdraw.py", releases_modifiers_on_stop=True),
    "puzzle.analyze": OperationSpec("puzzle_analyzer.py", use_script_dir_cwd=True),
    "puzzle.chart-mods": OperationSpec("chart_mods_probe.py", use_script_dir_cwd=True),
    "puzzle.auto-place": OperationSpec("puzzle_auto_place.py", use_script_dir_cwd=True, releases_modifiers_on_stop=True),
    "faustus.repricing": OperationSpec("faustus_market_repricing.py", releases_modifiers_on_stop=True),
    "sanctum.native": OperationSpec("sanctum_native.py"),
}


class HostBoundaryError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _plain_object(value):
    return type(value) is dict


def _json_no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise HostBoundaryError("INVALID_MESSAGE", "消息包含重复字段")
        result[key] = value
    return result


def _validate_uuid4(value):
    try:
        parsed = uuid.UUID(value)
    except (AttributeError, TypeError, ValueError) as error:
        raise HostBoundaryError("INVALID_REQUEST_ID", "请求标识无效") from error
    if parsed.version != 4 or str(parsed) != value.lower():
        raise HostBoundaryError("INVALID_REQUEST_ID", "请求标识无效")
    return value.lower()


def decode_descriptor(encoded):
    if type(encoded) is not str or not encoded or len(encoded) > 64 * 1024:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 启动描述无效")
    try:
        raw = base64.b64decode(encoded.encode("ascii"), validate=True)
        descriptor = json.loads(raw.decode("utf-8", "strict"), object_pairs_hook=_json_no_duplicates)
    except HostBoundaryError:
        raise
    except (UnicodeEncodeError, UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 启动描述无效") from error
    if not _plain_object(descriptor) or set(descriptor) != {
        "schemaVersion", "pipeName", "parentProcessId", "resourceRoot"
    }:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 启动描述字段无效")
    if descriptor["schemaVersion"] != 1 or not PIPE_NAME_RE.fullmatch(descriptor["pipeName"]):
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 启动描述无效")
    parent_pid = descriptor["parentProcessId"]
    if type(parent_pid) is not int or not (1 <= parent_pid <= 0xFFFFFFFF):
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 父进程标识无效")
    root_value = descriptor["resourceRoot"]
    if type(root_value) is not str or not root_value or "\0" in root_value:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 资源根无效")
    if not Path(root_value).is_absolute():
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 资源根必须是绝对路径")
    try:
        root = Path(root_value).resolve(strict=True)
        stat = root.stat()
    except OSError as error:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 资源根不存在") from error
    if not root.is_dir() or root.is_symlink() or getattr(stat, "st_file_attributes", 0) & 0x400:
        raise HostBoundaryError("INVALID_DESCRIPTOR", "Host 资源根无效")
    return {
        "schemaVersion": 1,
        "pipeName": descriptor["pipeName"],
        "parentProcessId": parent_pid,
        "resourceRoot": str(root),
    }


def _safe_file_under_root(root, relative_parts):
    resolved_root = Path(root).resolve(strict=True)
    candidate = resolved_root.joinpath(*relative_parts)
    if not candidate.exists():
        return None
    resolved = candidate.resolve(strict=True)
    try:
        resolved.relative_to(resolved_root)
    except ValueError:
        return None
    stat = resolved.stat()
    if not resolved.is_file() or resolved.is_symlink() or getattr(stat, "st_file_attributes", 0) & 0x400:
        return None
    return resolved


def resolve_bundled_script(resource_root, filename):
    if type(filename) is not str or not filename or "/" in filename or "\\" in filename or ".." in filename or "\0" in filename:
        raise HostBoundaryError("RESOURCE_INVALID", "固定脚本名称无效")
    host_dir = Path(__file__).resolve().parent
    direct_helper = _safe_file_under_root(host_dir, (filename,))
    if direct_helper is not None:
        return direct_helper
    candidates = (
        (filename,),
        ("elevated-automation-host", filename),
        ("app.asar.unpacked", "src", "assets", "scripts", filename),
        ("src", "assets", "scripts", filename),
    )
    for parts in candidates:
        resolved = _safe_file_under_root(resource_root, parts)
        if resolved is not None:
            return resolved
    raise HostBoundaryError("RESOURCE_NOT_FOUND", f"固定脚本不存在：{filename}")


def validate_spawn_message(message, specs=OPERATION_SPECS):
    if not _plain_object(message) or message.get("type") != "spawn":
        raise HostBoundaryError("INVALID_SPAWN", "启动消息无效")
    if "scriptContent" in message or "copyStashTabSelector" in message:
        raise HostBoundaryError("FORBIDDEN_SCRIPT_CONTENT", "高权限 Host 禁止执行任意动态脚本内容")
    allowed_keys = {
        "type", "requestId", "operationId", "args", "env", "stdin", "config", "resident",
    }
    if not set(message).issubset(allowed_keys):
        raise HostBoundaryError("INVALID_SPAWN", "启动消息包含未授权字段")
    resident = message.get("resident", False)
    if type(resident) is not bool:
        raise HostBoundaryError("INVALID_SPAWN", "resident 标识必须是布尔值")
    operation_id = message.get("operationId")
    if type(operation_id) is not str or operation_id not in specs:
        raise HostBoundaryError("UNKNOWN_OPERATION", "请求不在固定高权限操作白名单中")
    spec = specs[operation_id]
    request_id = _validate_uuid4(message.get("requestId"))
    args = message.get("args", [])
    if type(args) is not list or len(args) > 64 or any(type(item) is not str or "\0" in item for item in args):
        raise HostBoundaryError("INVALID_ARGS", "操作参数无效")
    env = message.get("env", {})
    if not _plain_object(env):
        raise HostBoundaryError("INVALID_ENV", "环境变量必须是对象")
    filtered_env = {}
    for key, value in env.items():
        if type(key) is not str or key not in ALLOWED_ENV_KEYS:
            raise HostBoundaryError("FORBIDDEN_ENV_KEY", f"不允许的环境变量：{key}")
        if value is not None:
            if type(value) is not str or "\0" in value:
                raise HostBoundaryError("INVALID_ENV", f"环境变量值无效：{key}")
            filtered_env[key] = value
    stdin_mode = message.get("stdin", "ignore")
    if stdin_mode not in ("ignore", "pipe"):
        raise HostBoundaryError("INVALID_STDIN_MODE", "stdin 模式无效")
    config = message.get("config")
    if spec.kind == "configured-template":
        if not _plain_object(config) or not config:
            raise HostBoundaryError("INVALID_CONFIG", "缺少有效的结构化制作配置")
        try:
            serialized = json.dumps(config, ensure_ascii=False)
        except (TypeError, ValueError) as error:
            raise HostBoundaryError("INVALID_CONFIG", "制作配置无法序列化为 JSON") from error
        if "\0" in serialized or len(serialized.encode("utf-8")) > MAX_MESSAGE_BYTES:
            raise HostBoundaryError("INVALID_CONFIG", "制作配置内容无效或超限")
        if args:
            raise HostBoundaryError("INVALID_ARGS", "制作操作不允许附带命令行参数")
    else:
        if config is not None:
            raise HostBoundaryError("FORBIDDEN_CONFIG", "固定脚本操作禁止传入运行配置")
    return {
        "requestId": request_id,
        "operationId": operation_id,
        "spec": spec,
        "args": list(args),
        "env": filtered_env,
        "stdin": stdin_mode,
        "config": config,
        "resident": resident,
    }


def _is_current_process_elevated():
    if os.name != "nt":
        return False
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        kernel32.GetCurrentProcess.argtypes = []
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        advapi32.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
        advapi32.OpenProcessToken.restype = wintypes.BOOL
        advapi32.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
        advapi32.GetTokenInformation.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        token = wintypes.HANDLE()
        if not advapi32.OpenProcessToken(kernel32.GetCurrentProcess(), 0x0008, ctypes.byref(token)):
            return False
        try:
            elevated = wintypes.DWORD()
            needed = wintypes.DWORD()
            ok = advapi32.GetTokenInformation(token, 20, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))
            return bool(ok and elevated.value)
        finally:
            kernel32.CloseHandle(token)
    except Exception:
        return False


def _create_private_temp_dir():
    """在系统临时目录下创建私有配置目录；高权限运行时必须成功加锁为仅管理员与 SYSTEM 可访问，否则拒绝执行。"""
    base = tempfile.mkdtemp(prefix="poe-elevated-")
    if os.name == "nt" and _is_current_process_elevated():
        try:
            advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
                wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.DWORD),
            ]
            advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.restype = wintypes.BOOL
            advapi32.SetFileSecurityW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_void_p]
            advapi32.SetFileSecurityW.restype = wintypes.BOOL
            kernel32.LocalFree.argtypes = [ctypes.c_void_p]
            kernel32.LocalFree.restype = ctypes.c_void_p
            descriptor = ctypes.c_void_p()
            # 仅允许内置 Administrators 与 LocalSystem 完全控制，防止普通用户篡改临时配置文件
            ctypes.set_last_error(0)
            if not advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                "D:P(A;OICI;GA;;;BA)(A;OICI;GA;;;SY)", 1, ctypes.byref(descriptor), None
            ):
                err = ctypes.get_last_error()
                raise HostBoundaryError("TEMP_DIR_ACL_FAILED", f"无法构建私有临时目录安全描述符（Win32 {err}）")
            try:
                # DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION
                ctypes.set_last_error(0)
                if not advapi32.SetFileSecurityW(base, 0x00000004 | 0x80000000, descriptor):
                    err = ctypes.get_last_error()
                    raise HostBoundaryError("TEMP_DIR_ACL_FAILED", f"无法锁定私有临时目录 ACL（Win32 {err}）")
            finally:
                kernel32.LocalFree(descriptor)
        except HostBoundaryError:
            shutil.rmtree(base, ignore_errors=True)
            raise
        except Exception as error:
            shutil.rmtree(base, ignore_errors=True)
            raise HostBoundaryError("TEMP_DIR_ACL_FAILED", f"无法锁定私有临时目录权限：{error}") from error
    return Path(base)


class WindowsJob:
    """为每个受管子进程绑定 KILL_ON_JOB_CLOSE Job Object，确保 Host 退出时无孤儿高权限进程。"""

    def __init__(self, process):
        self.handle = None
        self.kernel32 = None
        if os.name != "nt":
            return
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        kernel32.SetInformationJobObject.restype = wintypes.BOOL
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
        kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        kernel32.TerminateJobObject.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL

        class BasicLimit(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_longlong), ("PerJobUserTimeLimit", ctypes.c_longlong),
                ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                ("SchedulingClass", wintypes.DWORD),
            ]

        class IoCounters(ctypes.Structure):
            _fields_ = [(name, ctypes.c_ulonglong) for name in (
                "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
                "ReadTransferCount", "WriteTransferCount", "OtherTransferCount",
            )]

        class ExtendedLimit(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", BasicLimit), ("IoInfo", IoCounters),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        handle = kernel32.CreateJobObjectW(None, None)
        if not handle:
            raise OSError(ctypes.get_last_error(), "CreateJobObjectW failed")
        limits = ExtendedLimit()
        limits.BasicLimitInformation.LimitFlags = 0x00002000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel32.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            kernel32.CloseHandle(handle)
            raise OSError(ctypes.get_last_error(), "SetInformationJobObject failed")
        process_handle = wintypes.HANDLE(int(getattr(process, "_handle")))
        if not kernel32.AssignProcessToJobObject(handle, process_handle):
            kernel32.CloseHandle(handle)
            raise OSError(ctypes.get_last_error(), "AssignProcessToJobObject failed")
        self.kernel32 = kernel32
        self.handle = handle

    def terminate(self):
        if self.handle and self.kernel32:
            self.kernel32.TerminateJobObject(self.handle, 1)

    def close(self):
        if self.handle and self.kernel32:
            self.kernel32.CloseHandle(self.handle)
            self.handle = None


class _SerialInbox:
    """单消费者有界队列。主管道只入队，绝不等待子进程读取或热键线程回执。"""

    def __init__(self, name, consume, on_close=None):
        self.condition = threading.Condition()
        self.pending = deque()
        self.size = 0
        self.closed = False
        self.consume = consume
        self.on_close = on_close
        threading.Thread(target=self._run, name=name, daemon=True).start()

    def submit(self, item, size):
        with self.condition:
            if self.closed or len(self.pending) >= 1024 or self.size + size > MAX_MESSAGE_BYTES:
                return False
            self.pending.append((item, size))
            self.size += size
            self.condition.notify()
            return True

    def close(self, *, discard=False):
        with self.condition:
            self.closed = True
            if discard:
                self.pending.clear()
                self.size = 0
            self.condition.notify()

    def _run(self):
        try:
            while True:
                with self.condition:
                    self.condition.wait_for(lambda: self.pending or self.closed)
                    if not self.pending:
                        return
                    item, size = self.pending.popleft()
                    self.size -= size
                self.consume(item)
                del item  # 常驻线程空闲时不持有上次的大块输入
        finally:
            self.close(discard=True)
            if self.on_close:
                self.on_close()


class ManagedWorker:
    """运行单个受管 Python 子进程并双向桥接 stdin/stdout/stderr。"""

    def __init__(
        self,
        request_id,
        process,
        job,
        temp_dir,
        on_event,
        on_done,
        *,
        resident=False,
        trace_stdout=False,
        releases_modifiers_on_stop=False,
    ):
        self.request_id = request_id
        self.trace_stdout = trace_stdout
        self.process = process
        self.job = job
        self.temp_dir = temp_dir
        self.on_event = on_event
        self.on_done = on_done
        self.resident = bool(resident)
        self.releases_modifiers_on_stop = bool(releases_modifiers_on_stop)
        self.stdin_inbox = _SerialInbox(
            "elevated-stdin-" + request_id[:8], self._write_input, self._close_input
        ) if process.stdin is not None else None
        self.lock = threading.RLock()
        self.cleaned = False
        self.stopped = False
        self._modifiers_released = False
        self._stop_reaper_started = False
        self.stdout_thread = threading.Thread(target=self._pump_stream, args=(process.stdout, "stdout"), daemon=True)
        self.stderr_thread = threading.Thread(target=self._pump_stream, args=(process.stderr, "stderr"), daemon=True)
        self.wait_thread = threading.Thread(target=self._wait_exit, daemon=True)
        self.stdout_thread.start()
        self.stderr_thread.start()
        self.wait_thread.start()

    @property
    def process_id(self):
        return int(self.process.pid)

    def _write_input(self, data):
        try:
            self.process.stdin.write(data)
            self.process.stdin.flush()
        except (OSError, ValueError):
            self.stdin_inbox.close(discard=True)

    def _close_input(self):
        try:
            self.process.stdin.close()
        except (OSError, ValueError):
            pass

    def write_stdin(self, text):
        if not self.stdin_inbox or self.stdin_inbox.closed:
            return False
        data = text.encode("utf-8")
        if self.stdin_inbox.submit(data, len(data)):
            return True
        # 不允许丢弃部分自动化命令后继续运行。
        if not self.stdin_inbox.closed:
            self.stop()
        return False

    def close_stdin(self, *, discard=False):
        if self.stdin_inbox:
            self.stdin_inbox.close(discard=discard)

    def _reap_after_stop(self):
        try:
            self.process.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            try:
                self.process.kill()
            except OSError:
                pass
        except Exception:
            pass

    def _release_modifiers_once(self):
        with self.lock:
            if not self.releases_modifiers_on_stop or self._modifiers_released:
                return []
            self._modifiers_released = True
        return release_stuck_modifier_keys()

    def stop(self):
        should_spawn_reaper = False
        with self.lock:
            self.stopped = True
            if not self._stop_reaper_started:
                self._stop_reaper_started = True
                should_spawn_reaper = True
        self.close_stdin(discard=True)
        try:
            self.job.terminate()
        except Exception:
            pass
        if self.process.poll() is None:
            try:
                self.process.terminate()
            except OSError:
                pass
            if should_spawn_reaper and self.process.poll() is None:
                threading.Thread(
                    target=self._reap_after_stop,
                    name=f"elevated-worker-reap-{self.request_id[:8]}",
                    daemon=True,
                ).start()
        return True

    def _pump_stream(self, stream, kind):
        if stream is None:
            return
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        try:
            while True:
                chunk = stream.read1(MAX_STDOUT_CHUNK) if hasattr(stream, "read1") else stream.read(MAX_STDOUT_CHUNK)
                if not chunk:
                    break
                text = decoder.decode(chunk, final=False)
                if text:
                    self.on_event({
                        "type": kind,
                        "requestId": self.request_id,
                        "data": text,
                        **({"hostReadAt": time.time_ns() // 1_000_000} if self.trace_stdout and kind == "stdout" else {}),
                    })
            tail = decoder.decode(b"", final=True)
            if tail:
                self.on_event({
                    "type": kind,
                    "requestId": self.request_id,
                    "data": tail,
                })
        except Exception:
            pass
        finally:
            try:
                stream.close()
            except OSError:
                pass

    def _wait_exit(self):
        exit_code = 1
        try:
            exit_code = int(self.process.wait())
        except Exception:
            exit_code = 1
        finally:
            if self.stopped and not self.resident and self.releases_modifiers_on_stop:
                self._release_modifiers_once()
            self.stdout_thread.join(timeout=2.0)
            self.stderr_thread.join(timeout=2.0)
            self.cleanup()
            try:
                self.on_event({
                    "type": "exited",
                    "requestId": self.request_id,
                    "exitCode": exit_code,
                })
            finally:
                self.on_done(self.request_id)

    def cleanup(self):
        with self.lock:
            if self.cleaned:
                return
            self.cleaned = True
        self.close_stdin(discard=True)
        for stream in (self.process.stdout, self.process.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except OSError:
                    pass
        self.job.close()
        if self.temp_dir is not None:
            shutil.rmtree(self.temp_dir, ignore_errors=True)


def spawn_managed_worker(resource_root, request, on_event, on_done):
    spec = request["spec"]
    temp_dir = None
    cwd = None
    script_path = resolve_bundled_script(resource_root, spec.script)
    if spec.kind == "configured-template":
        temp_dir = _create_private_temp_dir()
        config_path = temp_dir / "runtime_config.json"
        config_path.write_text(json.dumps(request["config"], ensure_ascii=False), encoding="utf-8")
        spawn_args = ["--config", str(config_path)]
        cwd = str(script_path.parent)
    else:
        spawn_args = list(request["args"])
        if spec.use_script_dir_cwd:
            cwd = str(script_path.parent)

    env = dict(os.environ)
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    for thread_key in DEFAULT_NATIVE_THREAD_ENV_KEYS:
        if not env.get(thread_key):
            env[thread_key] = "1"
    env.update(request["env"])

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    stdin_pipe = subprocess.PIPE if request["stdin"] == "pipe" else subprocess.DEVNULL
    process = None
    try:
        process = subprocess.Popen(
            [sys.executable, str(script_path), *spawn_args],
            stdin=stdin_pipe,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=env,
            creationflags=creation_flags,
        )
        job = WindowsJob(process)
    except Exception:
        if process is not None:
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream is not None and not stream.closed:
                    try:
                        stream.close()
                    except OSError:
                        pass
            if process.poll() is None:
                try:
                    process.terminate()
                    process.wait(timeout=1.0)
                except Exception:
                    try:
                        process.kill()
                        process.wait(timeout=1.0)
                    except Exception:
                        pass
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)
        raise

    return ManagedWorker(
        request["requestId"],
        process,
        job,
        temp_dir,
        on_event,
        on_done,
        resident=bool(request.get("resident", False)),
        trace_stdout=False,
        releases_modifiers_on_stop=bool(spec.releases_modifiers_on_stop),
    )


class PipeChannel:
    """单连接、有界 NDJSON 命名管道通道。"""

    def __init__(self, api, handle):
        self.api = api
        self.handle = handle
        self.buffer = bytearray()
        self.write_lock = threading.Lock()
        self.closed = False

    def receive(self):
        idle_sleep = 0.002
        max_idle_sleep = 0.01
        while True:
            newline = self.buffer.find(b"\n")
            if newline >= 0:
                raw = bytes(self.buffer[:newline])
                del self.buffer[:newline + 1]
                if raw.endswith(b"\r"):
                    raw = raw[:-1]
                if not raw or len(raw) > MAX_MESSAGE_BYTES:
                    raise HostBoundaryError("INVALID_MESSAGE", "命名管道消息无效")
                try:
                    message = json.loads(raw.decode("utf-8", "strict"), object_pairs_hook=_json_no_duplicates)
                except HostBoundaryError:
                    raise
                except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
                    raise HostBoundaryError("INVALID_MESSAGE", "命名管道消息不是有效 JSON") from error
                if not _plain_object(message):
                    raise HostBoundaryError("INVALID_MESSAGE", "命名管道消息必须是对象")
                return message
            if len(self.buffer) > MAX_MESSAGE_BYTES:
                raise HostBoundaryError("MESSAGE_TOO_LARGE", "命名管道消息超限")
            chunk = self.api.read_pipe(self.handle, 64 * 1024)
            if chunk is None:
                time.sleep(idle_sleep)
                idle_sleep = min(max_idle_sleep, idle_sleep * 1.5)
                continue
            if not chunk:
                return None
            idle_sleep = 0.002
            self.buffer.extend(chunk)

    def send(self, message):
        if self.closed or not _plain_object(message):
            return False
        def encode(payload):
            body = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
            if len(body) > MAX_MESSAGE_BYTES:
                raise HostBoundaryError("MESSAGE_TOO_LARGE", "命名管道消息超限")
            return body

        body = None if "hostReadAt" in message else encode(message)
        with self.write_lock:
            if self.closed:
                return False
            if body is None:
                body = encode({**message, "hostSendAt": time.time_ns() // 1_000_000})
            self.api.write_pipe(self.handle, body)
            return True

    def close(self):
        with self.write_lock:
            if self.closed:
                return False
            self.closed = True
            self.api.close_pipe(self.handle)
            return True


MAX_HOTKEY_ENTRIES = 64
WM_QUIT = 0x0012
WM_HOTKEY = 0x0312
WM_APP_HOTKEY_SYNC = 0x8001
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

_MODIFIER_MAP = {
    "ctrl": ("ctrl", MOD_CONTROL),
    "control": ("ctrl", MOD_CONTROL),
    "commandorcontrol": ("ctrl", MOD_CONTROL),
    "cmdorctrl": ("ctrl", MOD_CONTROL),
    "alt": ("alt", MOD_ALT),
    "shift": ("shift", MOD_SHIFT),
    "super": ("meta", MOD_WIN),
    "meta": ("meta", MOD_WIN),
}

_SPECIAL_VK_MAP = {
    "space": 0x20,
    "spacebar": 0x20,
    "enter": 0x0D,
    "return": 0x0D,
    "esc": 0x1B,
    "escape": 0x1B,
    "tab": 0x09,
    "up": 0x26,
    "arrowup": 0x26,
    "down": 0x28,
    "arrowdown": 0x28,
    "left": 0x25,
    "arrowleft": 0x25,
    "right": 0x27,
    "arrowright": 0x27,
    "pageup": 0x21,
    "pagedown": 0x22,
    "home": 0x24,
    "end": 0x23,
    "insert": 0x2D,
}


def parse_accelerator_to_win32(accelerator):
    """将 Electron 规范化快捷键解析为 Win32 RegisterHotKey 所需的 (fsModifiers, vk)。"""
    if type(accelerator) is not str:
        return None
    text = accelerator.strip()
    if not text:
        return None
    parts = [part.strip() for part in text.split("+")]
    if not parts or any(not part for part in parts):
        return None
    modifiers = 0
    seen_groups = set()
    vk = None
    for index, part in enumerate(parts):
        lower = part.lower()
        is_last = index == len(parts) - 1
        if lower in _MODIFIER_MAP:
            if is_last:
                return None
            group, flag = _MODIFIER_MAP[lower]
            if group in seen_groups:
                return None
            seen_groups.add(group)
            modifiers |= flag
            continue
        if not is_last:
            return None
        if len(lower) == 1 and ("a" <= lower <= "z" or "0" <= lower <= "9"):
            vk = ord(lower.upper())
        elif re.fullmatch(r"f(?:[1-9]|1[0-9]|2[0-4])", lower):
            vk = 0x70 + (int(lower[1:]) - 1)
        elif re.fullmatch(r"num(?:pad)?[0-9]", lower):
            vk = 0x60 + int(lower[-1])
        elif lower in _SPECIAL_VK_MAP:
            vk = _SPECIAL_VK_MAP[lower]
        else:
            return None
    if vk is None:
        return None
    return (modifiers | MOD_NOREPEAT, vk)


def validate_hotkey_sync_message(message):
    if not _plain_object(message) or message.get("type") != "hotkey-sync":
        raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键同步消息无效")
    if not set(message).issubset({"type", "requestId", "shortcuts", "forceReregister"}):
        raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键同步消息包含未授权字段")
    request_id = _validate_uuid4(message.get("requestId"))
    force_reregister = message.get("forceReregister", False)
    if type(force_reregister) is not bool:
        raise HostBoundaryError("INVALID_HOTKEY_SYNC", "forceReregister 字段无效")
    shortcuts = message.get("shortcuts", [])
    if type(shortcuts) is not list or len(shortcuts) > MAX_HOTKEY_ENTRIES:
        raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键列表无效或超限")
    entries = []
    for item in shortcuts:
        if not _plain_object(item):
            raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键条目必须是对象")
        if not set(item).issubset({"key", "accelerator"}):
            raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键条目包含未授权字段")
        key = item.get("key", "")
        accelerator = item.get("accelerator", "")
        if type(key) is not str or type(accelerator) is not str or "\0" in key or "\0" in accelerator:
            raise HostBoundaryError("INVALID_HOTKEY_SYNC", "热键条目字段无效")
        acc_clean = accelerator.strip()
        if not acc_clean:
            continue
        entries.append({"key": key.strip(), "accelerator": acc_clean})
    return {"requestId": request_id, "shortcuts": entries, "forceReregister": force_reregister}


class _Win32Msg(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM),
        ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD),
        ("pt", wintypes.POINT),
    ]


class Win32HotkeyApi:
    """最小 Win32 原生 RegisterHotKey 消息泵封装（纯注册热键消息循环，不使用低级键盘钩子）。"""

    def __init__(self):
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.user32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
        self.user32.RegisterHotKey.restype = wintypes.BOOL
        self.user32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
        self.user32.UnregisterHotKey.restype = wintypes.BOOL
        self.user32.PeekMessageW.argtypes = [
            ctypes.POINTER(_Win32Msg), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT,
        ]
        self.user32.PeekMessageW.restype = wintypes.BOOL
        self.user32.GetMessageW.argtypes = [
            ctypes.POINTER(_Win32Msg), wintypes.HWND, wintypes.UINT, wintypes.UINT,
        ]
        self.user32.GetMessageW.restype = ctypes.c_int
        self.user32.PostThreadMessageW.argtypes = [
            wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
        ]
        self.user32.PostThreadMessageW.restype = wintypes.BOOL
        self.kernel32.GetCurrentThreadId.argtypes = []
        self.kernel32.GetCurrentThreadId.restype = wintypes.DWORD

    def init_thread_queue(self):
        msg = _Win32Msg()
        self.user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)
        return int(self.kernel32.GetCurrentThreadId())

    def register_hotkey(self, hotkey_id, modifiers, vk):
        ctypes.set_last_error(0)
        ok = bool(self.user32.RegisterHotKey(None, int(hotkey_id), int(modifiers), int(vk)))
        if ok:
            return True, 0
        err = int(ctypes.get_last_error())
        if err == 87 and (modifiers & MOD_NOREPEAT):
            ctypes.set_last_error(0)
            ok2 = bool(self.user32.RegisterHotKey(None, int(hotkey_id), int(modifiers & ~MOD_NOREPEAT), int(vk)))
            return ok2, 0 if ok2 else int(ctypes.get_last_error())
        return False, err

    def unregister_hotkey(self, hotkey_id):
        try:
            return bool(self.user32.UnregisterHotKey(None, int(hotkey_id)))
        except Exception:
            return False

    def get_message(self):
        msg = _Win32Msg()
        ret = int(self.user32.GetMessageW(ctypes.byref(msg), None, 0, 0))
        if ret <= 0:
            return None
        return int(msg.message), int(msg.wParam)

    def post_thread_message(self, thread_id, message, wparam=0, lparam=0):
        return bool(self.user32.PostThreadMessageW(int(thread_id), int(message), int(wparam), int(lparam)))


class ElevatedHotkeyController:
    """在高权限 Host 专属线程中托管原生 Win32 RegisterHotKey，绕过普通权限 UIPI 拦截。"""

    def __init__(self, on_triggered, *, api=None):
        self._on_triggered = on_triggered
        self._api = api
        self._lock = threading.RLock()
        self._thread = None
        self._thread_id = None
        self._ready = threading.Event()
        self._pending = []
        self._closed = False
        self._next_id = 1
        self._registered_by_acc = {}
        self._id_to_entry = {}

    def _ensure_api(self):
        if self._api is None:
            if os.name != "nt":
                return None
            self._api = Win32HotkeyApi()
        return self._api

    def _ensure_started(self):
        with self._lock:
            if self._closed:
                return False
            api = self._ensure_api()
            if api is None:
                return False
            if self._thread is not None and self._thread.is_alive():
                return True
            self._ready.clear()
            self._thread_id = None
            self._thread = threading.Thread(target=self._run_loop, name="elevated-hotkey-loop", daemon=True)
            self._thread.start()
        return self._ready.wait(timeout=3.0) and self._thread_id is not None

    def _apply_entries_on_loop_thread(self, entries, *, force_reregister=False):
        api = self._api
        desired = {}
        failed_details = []
        for item in entries:
            acc = item["accelerator"]
            key = item["key"]
            if acc in desired:
                continue
            parsed = parse_accelerator_to_win32(acc)
            if parsed is None:
                failed_details.append({"key": key, "accelerator": acc, "reason": "invalid"})
                continue
            modifiers, vk = parsed
            desired[acc] = {"key": key, "accelerator": acc, "modifiers": modifiers, "vk": vk}

        for acc in list(self._registered_by_acc.keys()):
            current = self._registered_by_acc[acc]
            target = desired.get(acc)
            if (
                force_reregister
                or target is None
                or target["modifiers"] != current["modifiers"]
                or target["vk"] != current["vk"]
            ):
                api.unregister_hotkey(current["id"])
                self._registered_by_acc.pop(acc, None)
                self._id_to_entry.pop(current["id"], None)

        for acc, target in desired.items():
            existing = self._registered_by_acc.get(acc)
            if existing is not None:
                existing["key"] = target["key"]
                continue
            hotkey_id = self._next_id
            self._next_id += 1
            if self._next_id >= 0xBFF0:
                self._next_id = 1
            ok, win_err = api.register_hotkey(hotkey_id, target["modifiers"], target["vk"])
            if ok:
                record = {
                    "id": hotkey_id,
                    "key": target["key"],
                    "accelerator": acc,
                    "modifiers": target["modifiers"],
                    "vk": target["vk"],
                }
                self._registered_by_acc[acc] = record
                self._id_to_entry[hotkey_id] = record
            else:
                failed_details.append({
                    "key": target["key"],
                    "accelerator": acc,
                    "reason": "occupied",
                    "winError": win_err,
                })

        return {
            "registered": list(self._registered_by_acc.keys()),
            "failed": [item["accelerator"] for item in failed_details],
            "failedDetails": failed_details,
        }

    def _drain_pending_on_loop_thread(self):
        with self._lock:
            batch = self._pending[:]
            self._pending.clear()
        if not batch:
            return
        latest = batch[-1]
        force_reregister = any(bool(req.get("force_reregister")) for req in batch)
        result = self._apply_entries_on_loop_thread(
            latest["entries"],
            force_reregister=force_reregister,
        )
        for req in batch:
            req["result"] = result
            req["done"].set()

    def _run_loop(self):
        api = self._api
        try:
            self._thread_id = api.init_thread_queue()
            self._ready.set()
            self._drain_pending_on_loop_thread()
            while True:
                item = api.get_message()
                if item is None:
                    break
                msg_id, wparam = item
                if msg_id == WM_APP_HOTKEY_SYNC:
                    self._drain_pending_on_loop_thread()
                elif msg_id == WM_HOTKEY:
                    entry = self._id_to_entry.get(wparam)
                    if entry is not None:
                        try:
                            self._on_triggered(entry["key"], entry["accelerator"])
                        except Exception:
                            pass
        finally:
            for record in list(self._registered_by_acc.values()):
                try:
                    api.unregister_hotkey(record["id"])
                except Exception:
                    pass
            self._registered_by_acc.clear()
            self._id_to_entry.clear()
            with self._lock:
                batch = self._pending[:]
                self._pending.clear()
            for req in batch:
                if req["result"] is None:
                    req["result"] = {"registered": [], "failed": [], "failedDetails": []}
                req["done"].set()
            self._ready.set()

    def sync_hotkeys(self, entries, timeout_seconds=3.0, *, force_reregister=False):
        with self._lock:
            if self._closed:
                return {"registered": [], "failed": [], "failedDetails": []}
            if not entries and (self._thread is None or not self._thread.is_alive()):
                return {"registered": [], "failed": [], "failedDetails": []}
        if not self._ensure_started():
            failed_details = [
                {"key": item["key"], "accelerator": item["accelerator"], "reason": "unavailable"}
                for item in entries
            ]
            return {
                "registered": [],
                "failed": [item["accelerator"] for item in failed_details],
                "failedDetails": failed_details,
            }
        done = threading.Event()
        req = {
            "entries": list(entries),
            "force_reregister": bool(force_reregister),
            "done": done,
            "result": None,
        }
        with self._lock:
            if self._closed:
                return {"registered": [], "failed": [], "failedDetails": []}
            self._pending.append(req)
            thread_id = self._thread_id
        if thread_id is not None:
            self._api.post_thread_message(thread_id, WM_APP_HOTKEY_SYNC, 0, 0)
        if not done.wait(timeout=max(0.5, float(timeout_seconds))):
            return {
                "registered": list(self._registered_by_acc.keys()),
                "failed": [item["accelerator"] for item in entries if item["accelerator"] not in self._registered_by_acc],
                "failedDetails": [
                    {"key": item["key"], "accelerator": item["accelerator"], "reason": "timeout"}
                    for item in entries if item["accelerator"] not in self._registered_by_acc
                ],
            }
        return req["result"] or {"registered": [], "failed": [], "failedDetails": []}

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            thread = self._thread
            thread_id = self._thread_id
            api = self._api
        if thread is not None and thread.is_alive():
            if api is not None and thread_id is not None:
                try:
                    api.post_thread_message(thread_id, WM_QUIT, 0, 0)
                except Exception:
                    pass
            thread.join(timeout=1.5)


MECHANIC_STEP_PROTOCOL_VERSION = 1
MECHANIC_ALLOWED_ACTIONS = frozenset({"click_currency", "park_cursor", "trigger_body"})
MECHANIC_ALLOWED_CURRENCIES = frozenset({
    "", "wisdom", "transmutation", "augmentation", "alteration",
    "alchemy", "scouring", "chaos", "regal", "vaal", "exalted",
    "annul", "divine", "chance",
})
MECHANIC_MOVE_HOVER_DIST_THRESHOLD_PX = 6.0
MECHANIC_MIN_HOVER_STATIONARY_MS = 36.0
MECHANIC_MIN_HOVER_MOVED_MS = 65.0
MECHANIC_MIN_HOVER_MS = MECHANIC_MIN_HOVER_STATIONARY_MS
MECHANIC_MAX_HOVER_MS = 1000.0
MECHANIC_MIN_HOLD_MS = 30.0
MECHANIC_MAX_HOLD_MS = 300.0
MECHANIC_MIN_DWELL_NO_PARK_MS = 25.0
MECHANIC_MIN_DWELL_BEFORE_PARK_MS = 50.0
MECHANIC_MIN_DWELL_MS = MECHANIC_MIN_DWELL_NO_PARK_MS
MECHANIC_MAX_DWELL_MS = 500.0
MECHANIC_MAX_FRAME_REMAINING_MS = 5000.0
MECHANIC_MIN_LEASE_MS = 200.0
MECHANIC_MAX_LEASE_MS = 4000.0
MECHANIC_MIN_MOUSE_THRESHOLD_PX = 12.0
MECHANIC_MAX_MOUSE_THRESHOLD_PX = 200.0
MECHANIC_RECEIPT_CACHE_MAX = 128
MECHANIC_RETIRED_SESSIONS_MAX = 128
MECHANIC_POLL_SLICE_SEC = 0.008

_DEFAULT_POE1_TITLES = ("流放之路", "Path of Exile", "流亡黯道")
_DEFAULT_POE1_PROCESS_NAMES = frozenset({
    "pathofexile.exe", "pathofexile_x64.exe", "pathofexilesteam.exe", "pathofexile_x64steam.exe",
    "pathofexileegs.exe", "pathofexile_x64egs.exe", "pathofexile_x64tencent.exe", "pathofexiletencent.exe",
    "pathofexile_kg.exe", "pathofexile_x64_kg.exe", "pathofexile_x64kg.exe",
    "pathofexile_x64garena.exe", "pathofexilegarena.exe", "pathofexiletw.exe", "pathofexile_x64tw.exe",
})
_POE2_TITLE_PATTERNS = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.I),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
_POE2_PROCESS_RE = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.I)

_MOUSEEVENTF_MOVE = 0x0001
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_MOUSEEVENTF_VIRTUALDESK = 0x4000
_MOUSEEVENTF_ABSOLUTE = 0x8000
_INPUT_MOUSE = 0
_SM_XVIRTUALSCREEN = 76
_SM_YVIRTUALSCREEN = 77
_SM_CXVIRTUALSCREEN = 78
_SM_CYVIRTUALSCREEN = 79
_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = ctypes.c_void_p(-4)
_DPI_AWARENESS_PER_MONITOR_AWARE = 2
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_TH32CS_SNAPPROCESS = 0x00000002
_INVALID_HANDLE_VAL = ctypes.c_void_p(-1).value


class _MouseInput(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _InputUnion(ctypes.Union):
    _fields_ = [("mi", _MouseInput)]


class _Win32Input(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _InputUnion),
    ]


class _ProcessEntry32W(ctypes.Structure):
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


def _load_poe1_window_targets():
    titles = _DEFAULT_POE1_TITLES
    process_names = _DEFAULT_POE1_PROCESS_NAMES
    cfg_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if cfg_path:
        try:
            with open(cfg_path, "r", encoding="utf-8") as fp:
                data = json.load(fp)
            raw_titles = data.get("titles") if isinstance(data, dict) else data
            raw_pnames = data.get("processNames") if isinstance(data, dict) else None
            if isinstance(raw_titles, list) and raw_titles:
                cleaned = tuple(str(v).strip() for v in raw_titles if str(v).strip())
                if cleaned:
                    titles = cleaned
            if isinstance(raw_pnames, list) and raw_pnames:
                cleaned_p = frozenset(
                    os.path.basename(str(v).strip()).casefold()
                    for v in raw_pnames
                    if str(v).strip() and not _POE2_PROCESS_RE.match(os.path.basename(str(v).strip()))
                )
                if cleaned_p:
                    process_names = cleaned_p
        except Exception:
            pass
    return titles, process_names


def _is_poe1_window_identity(title, process_name, *, targets=None):
    raw_title = str(title or "").strip()
    pname = os.path.basename(str(process_name or "").strip()).casefold()
    if not raw_title or not pname:
        return False
    if any(pat.search(raw_title) for pat in _POE2_TITLE_PATTERNS):
        return False
    if _POE2_PROCESS_RE.match(pname):
        return False
    if targets is not None:
        titles, process_names = targets
    else:
        titles, process_names = _load_poe1_window_targets()
    title_low = raw_title.casefold()
    if not any(t.casefold() in title_low for t in titles):
        return False
    return pname in process_names


def validate_game_window_targets_sync_message(message):
    if not _plain_object(message) or message.get("type") != "game-window-targets-sync":
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏窗口配置同步消息无效")
    allowed_keys = {"type", "requestId", "titles", "processNames"}
    if not set(message).issubset(allowed_keys):
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏窗口配置同步消息包含未授权字段")
    request_id = _validate_uuid4(message.get("requestId"))

    raw_titles = message.get("titles")
    if type(raw_titles) is not list or not (1 <= len(raw_titles) <= 64):
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏窗口标题列表无效或超限")
    cleaned_titles = []
    seen_titles = set()
    for item in raw_titles:
        if type(item) is not str or "\0" in item:
            raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏窗口标题条目无效")
        text = item.strip()
        if not text or len(text) > 128:
            raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏窗口标题长度无效")
        if any(pat.search(text) for pat in _POE2_TITLE_PATTERNS):
            continue
        folded = text.casefold()
        if folded not in seen_titles:
            seen_titles.add(folded)
            cleaned_titles.append(text)
    if not cleaned_titles:
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "未包含有效的 PoE1 游戏窗口标题")

    raw_pnames = message.get("processNames")
    if type(raw_pnames) is not list or not (1 <= len(raw_pnames) <= 64):
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏进程名列表无效或超限")
    cleaned_pnames = []
    seen_pnames = set()
    for item in raw_pnames:
        if type(item) is not str or "\0" in item or "/" in item or "\\" in item or ".." in item:
            raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏进程名条目无效")
        text = item.strip()
        if not text or len(text) > 128:
            raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "游戏进程名长度无效")
        folded = text.casefold()
        if _POE2_PROCESS_RE.match(folded):
            continue
        if folded not in seen_pnames:
            seen_pnames.add(folded)
            cleaned_pnames.append(folded)
    if not cleaned_pnames:
        raise HostBoundaryError("INVALID_WINDOW_TARGETS_SYNC", "未包含有效的 PoE1 游戏进程名")

    return {
        "requestId": request_id,
        "titles": tuple(cleaned_titles),
        "processNames": frozenset(cleaned_pnames),
    }


_POSITIVE_DECIMAL_INT_RE = re.compile(r"^[1-9][0-9]{0,19}$")


def _strict_int(value, code, message, *, min_value=-32768, max_value=32767):
    if type(value) is not int or not (min_value <= value <= max_value):
        raise HostBoundaryError(code, message)
    return value


def _strict_number(value, code, message, *, min_value=None, max_value=None):
    if type(value) not in (int, float) or not math.isfinite(float(value)):
        raise HostBoundaryError(code, message)
    num = float(value)
    if min_value is not None and num < min_value:
        raise HostBoundaryError(code, message)
    if max_value is not None and num > max_value:
        raise HostBoundaryError(code, message)
    return num


def _point_in_client_rect(x, y, client_rect):
    left = int(client_rect["left"])
    top = int(client_rect["top"])
    right = left + int(client_rect["width"])
    bottom = top + int(client_rect["height"])
    return left <= int(x) < right and top <= int(y) < bottom


def _point_in_bounds(x, y, bounds):
    x1, y1, x2, y2 = bounds
    return x1 <= int(x) <= x2 and y1 <= int(y) <= y2


def _normalize_virtual_desktop_coords(x, y, vx, vy, vw, vh):
    width = int(vw)
    height = int(vh)
    if width <= 0 or height <= 0:
        return None
    ax = max(0, min(65535, int(math.floor(((int(x) - int(vx)) + 0.5) * 65536.0 / float(width)))))
    ay = max(0, min(65535, int(math.floor(((int(y) - int(vy)) + 0.5) * 65536.0 / float(height)))))
    return ax, ay


def validate_mechanic_step_execute_message(message):
    if not _plain_object(message) or message.get("type") != "mechanic-step-execute":
        raise HostBoundaryError("INVALID_MECHANIC_STEP", "玩法单步执行消息无效")
    allowed_keys = {
        "type", "requestId", "protocolVersion", "sessionId", "generation", "seq",
        "action", "currencyKey", "target", "park", "allowedBounds", "windowGen",
        "frameRemainingMs", "leaseMs", "timing", "stopOnMouseMove",
        "mouseMoveThresholdPx", "expectedCursor", "nudgeHover",
    }
    if not set(message).issubset(allowed_keys):
        raise HostBoundaryError("INVALID_MECHANIC_STEP", "玩法单步执行消息包含未授权字段")

    request_id = _validate_uuid4(message.get("requestId"))
    proto_ver = message.get("protocolVersion")
    if type(proto_ver) is not int or proto_ver != MECHANIC_STEP_PROTOCOL_VERSION:
        raise HostBoundaryError("UNSUPPORTED_PROTOCOL_VERSION", f"不支持的玩法单步协议版本：{proto_ver}")

    session_id = message.get("sessionId")
    if type(session_id) is not str or not session_id.strip() or len(session_id) > 128 or "\0" in session_id:
        raise HostBoundaryError("INVALID_SESSION_ID", "玩法会话标识 sessionId 无效")
    session_id = session_id.strip()

    generation = _strict_int(message.get("generation"), "INVALID_GENERATION", "generation 必须为正整数", min_value=1, max_value=0x7FFFFFFF)
    seq = _strict_int(message.get("seq"), "INVALID_SEQ", "seq 必须为正整数", min_value=1, max_value=0x7FFFFFFF)

    action = message.get("action")
    if type(action) is not str or action not in MECHANIC_ALLOWED_ACTIONS:
        raise HostBoundaryError("INVALID_ACTION", f"不允许的玩法动作类型：{action}")

    currency_key = message.get("currencyKey", "")
    if type(currency_key) is not str or currency_key.strip().lower() not in MECHANIC_ALLOWED_CURRENCIES:
        raise HostBoundaryError("INVALID_CURRENCY", f"不支持的通货标识：{currency_key}")
    currency_key = currency_key.strip().lower()

    raw_target = message.get("target")
    if not _plain_object(raw_target) or set(raw_target) != {"x", "y"}:
        raise HostBoundaryError("INVALID_TARGET", "target 坐标格式无效")
    target = {
        "x": _strict_int(raw_target["x"], "INVALID_TARGET", "target.x 必须为有效整数"),
        "y": _strict_int(raw_target["y"], "INVALID_TARGET", "target.y 必须为有效整数"),
    }

    raw_park = message.get("park")
    park = None
    if raw_park is not None:
        if action != "click_currency":
            raise HostBoundaryError("INVALID_PARK", "仅通货点击动作允许附带停泊点坐标")
        if not _plain_object(raw_park) or set(raw_park) != {"x", "y"}:
            raise HostBoundaryError("INVALID_PARK", "park 坐标格式无效")
        park = {
            "x": _strict_int(raw_park["x"], "INVALID_PARK", "park.x 必须为有效整数"),
            "y": _strict_int(raw_park["y"], "INVALID_PARK", "park.y 必须为有效整数"),
        }

    raw_win = message.get("windowGen")
    if not _plain_object(raw_win):
        raise HostBoundaryError("INVALID_WINDOW_GEN", "缺少目标游戏窗口代际信息 windowGen")
    allowed_win_keys = {
        "hwnd", "pid", "processCreatedAt", "processCreatedAtAvailable",
        "clientRect", "dpi",
    }
    if not set(raw_win).issubset(allowed_win_keys):
        raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen 包含未授权字段")
    if "processCreatedAt" not in raw_win:
        raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen 缺少 processCreatedAt 字段")

    hwnd = _strict_int(raw_win.get("hwnd"), "INVALID_WINDOW_GEN", "windowGen.hwnd 无效", min_value=1, max_value=0xFFFFFFFFFFFFFFFF)
    pid = _strict_int(raw_win.get("pid"), "INVALID_WINDOW_GEN", "windowGen.pid 无效", min_value=1, max_value=0xFFFFFFFF)
    raw_created = raw_win.get("processCreatedAt")
    raw_created_avail = raw_win.get("processCreatedAtAvailable")
    if raw_created_avail is not None and type(raw_created_avail) is not bool:
        raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.processCreatedAtAvailable 必须为布尔值")
    if raw_created is None:
        if raw_created_avail is not False:
            raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.processCreatedAt 缺失且未标注不可用")
        process_created_at = None
    else:
        if raw_created_avail is False:
            raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.processCreatedAt 与 processCreatedAtAvailable 状态冲突")
        if type(raw_created) is str:
            if not _POSITIVE_DECIMAL_INT_RE.fullmatch(raw_created):
                raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.processCreatedAt 必须为正整数")
            parsed_created = int(raw_created)
            if not (1 <= parsed_created <= (1 << 63) - 1):
                raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.processCreatedAt 超出有效范围")
            process_created_at = parsed_created
        else:
            process_created_at = _strict_int(
                raw_created, "INVALID_WINDOW_GEN", "windowGen.processCreatedAt 必须为正整数",
                min_value=1, max_value=(1 << 63) - 1,
            )

    raw_rect = raw_win.get("clientRect")
    if not _plain_object(raw_rect) or set(raw_rect) != {"left", "top", "width", "height"}:
        raise HostBoundaryError("INVALID_WINDOW_GEN", "windowGen.clientRect 格式无效")
    client_rect = {
        "left": _strict_int(raw_rect["left"], "INVALID_WINDOW_GEN", "clientRect.left 无效"),
        "top": _strict_int(raw_rect["top"], "INVALID_WINDOW_GEN", "clientRect.top 无效"),
        "width": _strict_int(raw_rect["width"], "INVALID_WINDOW_GEN", "clientRect.width 必须为正整数", min_value=1, max_value=32768),
        "height": _strict_int(raw_rect["height"], "INVALID_WINDOW_GEN", "clientRect.height 必须为正整数", min_value=1, max_value=32768),
    }
    dpi = _strict_int(raw_win.get("dpi"), "INVALID_WINDOW_GEN", "windowGen.dpi 无效", min_value=48, max_value=960)
    window_gen = {
        "hwnd": hwnd,
        "pid": pid,
        "processCreatedAt": process_created_at,
        "clientRect": client_rect,
        "dpi": dpi,
    }

    raw_bounds = message.get("allowedBounds")
    if type(raw_bounds) is not list or len(raw_bounds) != 4:
        raise HostBoundaryError("INVALID_ALLOWED_BOUNDS", "allowedBounds 必须为 4 元整数边界 [x1, y1, x2, y2]")
    bx1 = _strict_int(raw_bounds[0], "INVALID_ALLOWED_BOUNDS", "allowedBounds[0] 无效")
    by1 = _strict_int(raw_bounds[1], "INVALID_ALLOWED_BOUNDS", "allowedBounds[1] 无效")
    bx2 = _strict_int(raw_bounds[2], "INVALID_ALLOWED_BOUNDS", "allowedBounds[2] 无效")
    by2 = _strict_int(raw_bounds[3], "INVALID_ALLOWED_BOUNDS", "allowedBounds[3] 无效")
    if bx1 > bx2 or by1 > by2:
        raise HostBoundaryError("INVALID_ALLOWED_BOUNDS", "allowedBounds 上下界非法")
    allowed_bounds = (bx1, by1, bx2, by2)

    cl, ct = client_rect["left"], client_rect["top"]
    cr_r, cr_b = cl + client_rect["width"], ct + client_rect["height"]
    if bx1 < cl or by1 < ct or bx2 > cr_r or by2 > cr_b:
        raise HostBoundaryError("TARGET_OUT_OF_BOUNDS", "allowedBounds 超出游戏物理客户区边界")
    if not _point_in_client_rect(target["x"], target["y"], client_rect):
        raise HostBoundaryError("TARGET_OUT_OF_BOUNDS", "目标坐标超出游戏物理客户区边界")
    if not _point_in_bounds(target["x"], target["y"], allowed_bounds):
        raise HostBoundaryError("TARGET_OUT_OF_BOUNDS", "目标坐标超出允许的槽位/卡片范围 allowedBounds")
    if park is not None and not _point_in_client_rect(park["x"], park["y"], client_rect):
        raise HostBoundaryError("TARGET_OUT_OF_BOUNDS", "停泊点坐标超出游戏物理客户区边界")

    frame_remaining_ms = _strict_number(
        message.get("frameRemainingMs"),
        "INVALID_FRAME_TTL",
        "frameRemainingMs 必须为有限数值且不超过上限",
        max_value=MECHANIC_MAX_FRAME_REMAINING_MS,
    )

    raw_timing = message.get("timing", {})
    if not _plain_object(raw_timing) or not set(raw_timing).issubset({"hoverSettleMs", "clickHoldMs", "postClickDwellMs"}):
        raise HostBoundaryError("INVALID_TIMING", "timing 字段无效")
    if action in ("click_currency", "trigger_body"):
        hover_ms = _strict_number(
            raw_timing.get("hoverSettleMs"), "INVALID_TIMING",
            f"hoverSettleMs 必须在 [{MECHANIC_MIN_HOVER_MS}, {MECHANIC_MAX_HOVER_MS}] 毫秒内",
            min_value=MECHANIC_MIN_HOVER_MS, max_value=MECHANIC_MAX_HOVER_MS,
        )
        hold_ms = _strict_number(
            raw_timing.get("clickHoldMs"), "INVALID_TIMING",
            f"clickHoldMs 必须在 [{MECHANIC_MIN_HOLD_MS}, {MECHANIC_MAX_HOLD_MS}] 毫秒内",
            min_value=MECHANIC_MIN_HOLD_MS, max_value=MECHANIC_MAX_HOLD_MS,
        )
        dwell_ms = _strict_number(
            raw_timing.get("postClickDwellMs"), "INVALID_TIMING",
            f"postClickDwellMs 必须在 [{MECHANIC_MIN_DWELL_MS}, {MECHANIC_MAX_DWELL_MS}] 毫秒内",
            min_value=MECHANIC_MIN_DWELL_MS, max_value=MECHANIC_MAX_DWELL_MS,
        )
    else:
        hover_ms = _strict_number(
            raw_timing.get("hoverSettleMs", 0.0), "INVALID_TIMING",
            "park_cursor hoverSettleMs 超出范围", min_value=0.0, max_value=MECHANIC_MAX_HOVER_MS,
        )
        hold_ms = _strict_number(
            raw_timing.get("clickHoldMs", 0.0), "INVALID_TIMING",
            "park_cursor clickHoldMs 超出范围", min_value=0.0, max_value=MECHANIC_MAX_HOLD_MS,
        )
        dwell_ms = _strict_number(
            raw_timing.get("postClickDwellMs", 0.0), "INVALID_TIMING",
            "park_cursor postClickDwellMs 超出范围", min_value=0.0, max_value=MECHANIC_MAX_DWELL_MS,
        )

    raw_lease = message.get("leaseMs")
    if raw_lease is None:
        effective_hover_budget = (
            max(hover_ms, MECHANIC_MIN_HOVER_MOVED_MS)
            if action in ("click_currency", "trigger_body")
            else hover_ms
        )
        effective_dwell_budget = (
            max(
                dwell_ms,
                MECHANIC_MIN_DWELL_BEFORE_PARK_MS if park is not None else MECHANIC_MIN_DWELL_NO_PARK_MS,
            )
            if action in ("click_currency", "trigger_body")
            else dwell_ms
        )
        budget_ms = max(0.0, frame_remaining_ms) + effective_hover_budget + hold_ms + effective_dwell_budget + 300.0
        lease_ms = min(MECHANIC_MAX_LEASE_MS, max(MECHANIC_MIN_LEASE_MS, budget_ms))
    else:
        lease_ms = _strict_number(
            raw_lease, "INVALID_LEASE",
            f"leaseMs 必须在 [{MECHANIC_MIN_LEASE_MS}, {MECHANIC_MAX_LEASE_MS}] 毫秒内",
            min_value=MECHANIC_MIN_LEASE_MS, max_value=MECHANIC_MAX_LEASE_MS,
        )

    stop_on_mouse_move = message.get("stopOnMouseMove", True)
    if type(stop_on_mouse_move) is not bool:
        raise HostBoundaryError("INVALID_MECHANIC_STEP", "stopOnMouseMove 必须是布尔值")

    mouse_threshold_px = _strict_number(
        message.get("mouseMoveThresholdPx", 28.0),
        "INVALID_MECHANIC_STEP",
        "mouseMoveThresholdPx 超出合法范围",
        min_value=MECHANIC_MIN_MOUSE_THRESHOLD_PX,
        max_value=MECHANIC_MAX_MOUSE_THRESHOLD_PX,
    )

    raw_expected_cursor = message.get("expectedCursor")
    expected_cursor = None
    if raw_expected_cursor is not None:
        if not _plain_object(raw_expected_cursor) or set(raw_expected_cursor) != {"x", "y"}:
            raise HostBoundaryError("INVALID_MECHANIC_STEP", "expectedCursor 格式无效")
        expected_cursor = (
            _strict_int(raw_expected_cursor["x"], "INVALID_MECHANIC_STEP", "expectedCursor.x 无效"),
            _strict_int(raw_expected_cursor["y"], "INVALID_MECHANIC_STEP", "expectedCursor.y 无效"),
        )

    nudge_hover = message.get("nudgeHover", True)
    if type(nudge_hover) is not bool:
        raise HostBoundaryError("INVALID_MECHANIC_STEP", "nudgeHover 必须是布尔值")

    return {
        "requestId": request_id,
        "protocolVersion": proto_ver,
        "sessionId": session_id,
        "generation": generation,
        "seq": seq,
        "action": action,
        "currencyKey": currency_key,
        "target": target,
        "park": park,
        "allowedBounds": allowed_bounds,
        "windowGen": window_gen,
        "frameRemainingMs": frame_remaining_ms,
        "leaseMs": lease_ms,
        "timing": {
            "hoverSettleMs": hover_ms,
            "clickHoldMs": hold_ms,
            "postClickDwellMs": dwell_ms,
        },
        "stopOnMouseMove": stop_on_mouse_move,
        "mouseMoveThresholdPx": mouse_threshold_px,
        "expectedCursor": expected_cursor,
        "nudgeHover": nudge_hover,
    }


def validate_mechanic_step_cancel_message(message):
    if not _plain_object(message) or message.get("type") != "mechanic-step-cancel":
        raise HostBoundaryError("INVALID_MECHANIC_CANCEL", "玩法单步取消消息无效")
    allowed_keys = {"type", "requestId", "protocolVersion", "sessionId", "generation", "reason"}
    if not set(message).issubset(allowed_keys):
        raise HostBoundaryError("INVALID_MECHANIC_CANCEL", "玩法单步取消消息包含未授权字段")
    request_id = _validate_uuid4(message.get("requestId"))
    proto_ver = message.get("protocolVersion", MECHANIC_STEP_PROTOCOL_VERSION)
    if type(proto_ver) is not int or proto_ver != MECHANIC_STEP_PROTOCOL_VERSION:
        raise HostBoundaryError("UNSUPPORTED_PROTOCOL_VERSION", f"不支持的玩法单步协议版本：{proto_ver}")
    session_id = message.get("sessionId")
    if session_id is not None:
        if type(session_id) is not str or len(session_id) > 128 or "\0" in session_id:
            raise HostBoundaryError("INVALID_SESSION_ID", "取消消息 sessionId 无效")
        session_id = session_id.strip() or None
    generation = message.get("generation")
    if generation is not None:
        generation = _strict_int(generation, "INVALID_GENERATION", "取消消息 generation 无效", min_value=1, max_value=0x7FFFFFFF)
    reason = message.get("reason", "cancel")
    if type(reason) is not str or len(reason) > 128 or "\0" in reason:
        raise HostBoundaryError("INVALID_MECHANIC_CANCEL", "取消消息 reason 无效")
    return {
        "requestId": request_id,
        "protocolVersion": proto_ver,
        "sessionId": session_id,
        "generation": generation,
        "reason": reason.strip() or "cancel",
    }


class Win32MechanicInputApi:
    """高权限 Host 原生 Win32 玩法单步验证与输入后端（PMv2 物理客户区 + 无低级钩子 + 无读游戏内存）。"""

    def __init__(self, *, targets_getter=None):
        if os.name != "nt":
            raise HostBoundaryError("WINDOWS_REQUIRED", "高权限单步输入仅支持 Windows")
        self._targets_getter = targets_getter
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._configure_signatures()

    def _configure_signatures(self):
        u = self.user32
        k = self.kernel32
        u.GetForegroundWindow.argtypes = []
        u.GetForegroundWindow.restype = wintypes.HWND
        u.IsWindow.argtypes = [wintypes.HWND]
        u.IsWindow.restype = wintypes.BOOL
        u.IsIconic.argtypes = [wintypes.HWND]
        u.IsIconic.restype = wintypes.BOOL
        u.IsWindowVisible.argtypes = [wintypes.HWND]
        u.IsWindowVisible.restype = wintypes.BOOL
        u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        u.GetWindowTextLengthW.restype = ctypes.c_int
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        u.GetClientRect.restype = wintypes.BOOL
        u.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
        u.ClientToScreen.restype = wintypes.BOOL
        u.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
        u.GetCursorPos.restype = wintypes.BOOL
        u.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        u.SetCursorPos.restype = wintypes.BOOL
        u.mouse_event.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_size_t]
        u.mouse_event.restype = None
        if hasattr(u, "SendInput"):
            u.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_Win32Input), ctypes.c_int]
            u.SendInput.restype = wintypes.UINT
        if hasattr(u, "GetSystemMetrics"):
            u.GetSystemMetrics.argtypes = [ctypes.c_int]
            u.GetSystemMetrics.restype = ctypes.c_int
        if hasattr(u, "GetDpiForWindow"):
            u.GetDpiForWindow.argtypes = [wintypes.HWND]
            u.GetDpiForWindow.restype = wintypes.UINT
        if hasattr(u, "SetProcessDpiAwarenessContext"):
            u.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        if hasattr(u, "SetThreadDpiAwarenessContext"):
            u.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        if hasattr(u, "GetThreadDpiAwarenessContext"):
            u.GetThreadDpiAwarenessContext.argtypes = []
            u.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        if hasattr(u, "AreDpiAwarenessContextsEqual"):
            u.AreDpiAwarenessContextsEqual.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            u.AreDpiAwarenessContextsEqual.restype = wintypes.BOOL
        if hasattr(u, "GetAwarenessFromDpiAwarenessContext"):
            u.GetAwarenessFromDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.GetAwarenessFromDpiAwarenessContext.restype = ctypes.c_int

        k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k.OpenProcess.restype = wintypes.HANDLE
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CloseHandle.restype = wintypes.BOOL
        k.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
        ]
        k.QueryFullProcessImageNameW.restype = wintypes.BOOL
        if hasattr(k, "GetProcessTimes"):
            k.GetProcessTimes.argtypes = [
                wintypes.HANDLE,
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
            ]
            k.GetProcessTimes.restype = wintypes.BOOL
        k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessEntry32W)]
        k.Process32FirstW.restype = wintypes.BOOL
        k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_ProcessEntry32W)]
        k.Process32NextW.restype = wintypes.BOOL

    def ensure_thread_pmv2(self):
        u = self.user32
        try:
            if hasattr(u, "SetProcessDpiAwarenessContext"):
                u.SetProcessDpiAwarenessContext(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
        except Exception:
            pass
        try:
            if hasattr(u, "SetThreadDpiAwarenessContext"):
                u.SetThreadDpiAwarenessContext(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
        except Exception:
            pass
        # 严格 fail-closed：缺失线程 DPI 上下文查询 API 时绝不谎报通过
        if not hasattr(u, "GetThreadDpiAwarenessContext"):
            return False
        try:
            ctx = u.GetThreadDpiAwarenessContext()
            if not ctx:
                return False
            # 优先使用 AreDpiAwarenessContextsEqual 严格区分 PMv2 与 PMv1
            if hasattr(u, "AreDpiAwarenessContextsEqual"):
                return bool(u.AreDpiAwarenessContextsEqual(ctx, _DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
            if hasattr(u, "GetAwarenessFromDpiAwarenessContext"):
                return int(u.GetAwarenessFromDpiAwarenessContext(ctx)) == _DPI_AWARENESS_PER_MONITOR_AWARE
            return False
        except Exception:
            return False

    def _query_process_info(self, pid):
        pname = ""
        created_at = None
        hproc = self.kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if hproc:
            try:
                size = wintypes.DWORD(32768)
                buf = ctypes.create_unicode_buffer(size.value)
                if self.kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(size)):
                    pname = os.path.basename(buf.value).casefold()
                if hasattr(self.kernel32, "GetProcessTimes"):
                    ct = wintypes.FILETIME()
                    et = wintypes.FILETIME()
                    kt = wintypes.FILETIME()
                    ut = wintypes.FILETIME()
                    if self.kernel32.GetProcessTimes(
                        hproc, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)
                    ):
                        created_val = (int(ct.dwHighDateTime) << 32) | int(ct.dwLowDateTime)
                        created_at = created_val if created_val > 0 else None
            finally:
                self.kernel32.CloseHandle(hproc)
        if not pname:
            snap = self.kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
            if snap and snap != _INVALID_HANDLE_VAL:
                try:
                    entry = _ProcessEntry32W()
                    entry.dwSize = ctypes.sizeof(_ProcessEntry32W)
                    if self.kernel32.Process32FirstW(snap, ctypes.byref(entry)):
                        while True:
                            if int(entry.th32ProcessID) == int(pid):
                                pname = os.path.basename(str(entry.szExeFile or "")).casefold()
                                break
                            if not self.kernel32.Process32NextW(snap, ctypes.byref(entry)):
                                break
                finally:
                    self.kernel32.CloseHandle(snap)
        return pname, created_at

    def inspect_foreground_window(self):
        if not self.ensure_thread_pmv2():
            return {"ok": False, "errorCode": "pmv2_unverified", "errorMessage": "Host 线程未通过 PMv2 DPI 上下文核验"}
        u = self.user32
        hwnd = int(u.GetForegroundWindow() or 0)
        if not hwnd or not u.IsWindow(hwnd) or u.IsIconic(hwnd) or not u.IsWindowVisible(hwnd):
            return {"ok": False, "errorCode": "focus_lost", "errorMessage": "目标游戏窗口未在前台、最小化或不可见"}
        length = int(u.GetWindowTextLengthW(hwnd))
        title = ""
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            u.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value.strip()
        pid_val = wintypes.DWORD()
        u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_val))
        pid = int(pid_val.value)
        if pid <= 0:
            return {"ok": False, "errorCode": "focus_lost", "errorMessage": "无法获取前台窗口进程 PID"}
        pname, created_at = self._query_process_info(pid)
        resolved_targets = self._targets_getter() if callable(self._targets_getter) else None
        if not _is_poe1_window_identity(title, pname, targets=resolved_targets):
            return {"ok": False, "errorCode": "focus_lost", "errorMessage": "前台窗口不是受支持的 PoE1 游戏窗口"}
        rect = wintypes.RECT()
        if not u.GetClientRect(hwnd, ctypes.byref(rect)):
            return {"ok": False, "errorCode": "window_changed", "errorMessage": "读取游戏物理客户区尺寸失败"}
        width = int(rect.right) - int(rect.left)
        height = int(rect.bottom) - int(rect.top)
        if width <= 0 or height <= 0:
            return {"ok": False, "errorCode": "window_changed", "errorMessage": "游戏客户区尺寸无效"}
        origin = wintypes.POINT(0, 0)
        if not u.ClientToScreen(hwnd, ctypes.byref(origin)):
            return {"ok": False, "errorCode": "window_changed", "errorMessage": "转换游戏客户区屏幕物理坐标失败"}
        dpi = 0
        if hasattr(u, "GetDpiForWindow"):
            try:
                dpi = int(u.GetDpiForWindow(hwnd) or 0)
            except Exception:
                dpi = 0
        if dpi <= 0:
            return {"ok": False, "errorCode": "window_changed", "errorMessage": "无法获取游戏窗口物理 DPI"}
        return {
            "ok": True,
            "hwnd": hwnd,
            "pid": pid,
            "processCreatedAt": created_at,
            "title": title,
            "processName": pname,
            "isGameWindow": True,
            "clientRect": {
                "left": int(origin.x),
                "top": int(origin.y),
                "width": width,
                "height": height,
            },
            "dpi": dpi,
        }

    def get_cursor_pos(self):
        pt = wintypes.POINT()
        if self.user32.GetCursorPos(ctypes.byref(pt)):
            return int(pt.x), int(pt.y)
        return None

    def set_cursor_pos(self, x, y):
        return bool(self.user32.SetCursorPos(int(x), int(y)))

    def nudge_mouse_hover(self, x, y):
        u = self.user32
        tx, ty = int(x), int(y)
        abs_coords = None
        try:
            if hasattr(u, "GetSystemMetrics"):
                vx = int(u.GetSystemMetrics(_SM_XVIRTUALSCREEN))
                vy = int(u.GetSystemMetrics(_SM_YVIRTUALSCREEN))
                vw = int(u.GetSystemMetrics(_SM_CXVIRTUALSCREEN))
                vh = int(u.GetSystemMetrics(_SM_CYVIRTUALSCREEN))
                abs_coords = _normalize_virtual_desktop_coords(tx, ty, vx, vy, vw, vh)
        except Exception:
            abs_coords = None
        sent = False
        if abs_coords is not None:
            ax, ay = abs_coords
            flags = _MOUSEEVENTF_MOVE | _MOUSEEVENTF_ABSOLUTE | _MOUSEEVENTF_VIRTUALDESK
            try:
                if hasattr(u, "SendInput"):
                    ev = _Win32Input(type=_INPUT_MOUSE)
                    ev.union.mi = _MouseInput(dx=ax, dy=ay, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)
                    sent = int(u.SendInput(1, ctypes.byref(ev), ctypes.sizeof(_Win32Input))) == 1
            except Exception:
                sent = False
            if not sent:
                try:
                    u.mouse_event(flags, ax, ay, 0, 0)
                    sent = True
                except Exception:
                    sent = False
        if sent:
            actual = self.get_cursor_pos()
            if actual is not None and (actual[0] != tx or actual[1] != ty):
                self.set_cursor_pos(tx, ty)
        return sent

    def mouse_left_down(self):
        self.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)

    def mouse_left_up(self):
        self.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)


class MechanicStepExecutor:
    """高权限 Host 玩法专用单步事务执行器：独立串行线程 + 原子取消/按下临界区 + 幂等去重 + 必释放兜底。"""

    def __init__(self, on_receipt, *, api=None, clock=time.monotonic, poll_slice_sec=MECHANIC_POLL_SLICE_SEC, targets_getter=None):
        self._on_receipt = on_receipt
        self._api = api
        self._targets_getter = targets_getter
        self._clock = clock
        self._poll_slice_sec = max(0.002, min(0.02, float(poll_slice_sec)))
        self._state_lock = threading.RLock()
        self._press_lock = threading.Lock()
        self._work_cond = threading.Condition(self._state_lock)
        self._idle_cond = threading.Condition(self._state_lock)
        self._cancel_event = threading.Event()
        self._closed = False
        self._thread = None

        self._pending_task = None
        self._active_task = None
        self._active_task_cancelled = False
        self._button_down = False
        self._in_flight = False

        self._active_session_id = None
        self._active_generation = 0
        self._last_seq = 0
        self._retired_sessions = OrderedDict()
        self._cancelled_generations = OrderedDict()
        self._pinned_process_created_at = {}
        self._receipt_cache = OrderedDict()

    def _ensure_api(self):
        if self._api is None:
            self._api = Win32MechanicInputApi(targets_getter=self._targets_getter)
        return self._api

    def _ensure_started_locked(self):
        if self._closed:
            return False
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(
                target=self._worker_loop,
                name="elevated-mechanic-step-executor",
                daemon=True,
            )
            self._thread.start()
        return True

    def _build_receipt(
        self,
        *,
        request_id,
        session_id="",
        generation=0,
        seq=0,
        state="not_dispatched",
        dispatched_press=False,
        cancelled=False,
        idempotent_replay=False,
        elapsed_ms=0.0,
        pressed_offset_ms=None,
        released_offset_ms=None,
        parked_offset_ms=None,
        final_cursor=None,
        error_code="",
        error_message="",
    ):
        payload = {
            "type": "mechanic-step-receipt",
            "requestId": request_id,
            "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
            "sessionId": session_id,
            "generation": int(generation),
            "seq": int(seq),
            "state": state,
            "dispatchedPress": bool(dispatched_press),
            "cancelled": bool(cancelled),
            "idempotentReplay": bool(idempotent_replay),
            "elapsedMs": round(max(0.0, float(elapsed_ms)), 2),
            "errorCode": str(error_code or ""),
            "errorMessage": str(error_message or ""),
        }
        if pressed_offset_ms is not None:
            payload["pressedOffsetMs"] = round(max(0.0, float(pressed_offset_ms)), 2)
        if released_offset_ms is not None:
            payload["releasedOffsetMs"] = round(max(0.0, float(released_offset_ms)), 2)
        if parked_offset_ms is not None:
            payload["parkedOffsetMs"] = round(max(0.0, float(parked_offset_ms)), 2)
        if final_cursor is not None:
            payload["finalCursor"] = {"x": int(final_cursor[0]), "y": int(final_cursor[1])}
        return payload

    def _remember_receipt_locked(self, cache_key, receipt):
        self._receipt_cache[cache_key] = dict(receipt)
        self._receipt_cache.move_to_end(cache_key)
        while len(self._receipt_cache) > MECHANIC_RECEIPT_CACHE_MAX:
            self._receipt_cache.popitem(last=False)

    def _is_generation_cancelled_locked(self, session_id, generation):
        if (session_id, None) in self._cancelled_generations:
            return True
        if (session_id, int(generation)) in self._cancelled_generations:
            return True
        return False

    def _mark_generation_cancelled_locked(self, session_id, generation):
        if not session_id:
            return
        key = (session_id, None if generation is None else int(generation))
        self._cancelled_generations[key] = True
        self._cancelled_generations.move_to_end(key)
        while len(self._cancelled_generations) > MECHANIC_RETIRED_SESSIONS_MAX:
            self._cancelled_generations.popitem(last=False)

    def submit(self, request):
        """非阻塞提交单步请求：主管道读取线程立即返回，绝不等待点击/悬停。"""
        request_id = request["requestId"]
        session_id = request["sessionId"]
        generation = int(request["generation"])
        seq = int(request["seq"])
        cache_key = (session_id, generation, seq)
        received_mono = self._clock()

        immediate_receipt = None
        with self._state_lock:
            cached = self._receipt_cache.get(cache_key)
            if cached is not None:
                immediate_receipt = {
                    **cached,
                    "requestId": request_id,
                    "idempotentReplay": True,
                }
            elif self._closed:
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="not_dispatched", error_code="HOST_SESSION_CLOSED", error_message="Host 会话已关闭",
                )
            elif self._in_flight:
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="not_dispatched", error_code="step_in_flight", error_message="存在未完成的在途玩法动作，拒绝并发执行",
                )
            elif session_id in self._retired_sessions:
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="not_dispatched", error_code="session_mismatch", error_message="已过期的历史玩法会话，拒绝执行",
                )
            elif self._is_generation_cancelled_locked(session_id, generation):
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="cancelled", cancelled=True, error_code="user_stopped", error_message="该玩法会话代际已撤销",
                )
                self._remember_receipt_locked(cache_key, immediate_receipt)
            elif float(request["frameRemainingMs"]) <= 0.0:
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="not_dispatched", error_code="frame_expired", error_message="帧剩余有效期已耗尽，拒绝派发点击",
                )
                self._remember_receipt_locked(cache_key, immediate_receipt)
            elif self._active_session_id == session_id and (
                generation < self._active_generation
                or (generation == self._active_generation and seq <= self._last_seq)
            ):
                immediate_receipt = self._build_receipt(
                    request_id=request_id, session_id=session_id, generation=generation, seq=seq,
                    state="not_dispatched", error_code="seq_out_of_order", error_message="玩法动作代际或序号非严格单调递增，拒绝乱序执行",
                )
            else:
                if self._active_session_id is not None and self._active_session_id != session_id:
                    self._retired_sessions[self._active_session_id] = True
                    self._retired_sessions.move_to_end(self._active_session_id)
                    while len(self._retired_sessions) > MECHANIC_RETIRED_SESSIONS_MAX:
                        self._retired_sessions.popitem(last=False)
                self._active_session_id = session_id
                self._active_generation = generation
                self._last_seq = seq
                self._in_flight = True
                with self._press_lock:
                    self._active_task_cancelled = False
                    self._cancel_event.clear()
                task = {
                    "request": request,
                    "cacheKey": cache_key,
                    "receivedMono": received_mono,
                    "frameDeadlineMono": received_mono + float(request["frameRemainingMs"]) / 1000.0,
                    "leaseDeadlineMono": received_mono + float(request["leaseMs"]) / 1000.0,
                }
                self._pending_task = task
                self._ensure_started_locked()
                self._work_cond.notify()

        if immediate_receipt is not None:
            self._on_receipt(immediate_receipt)
            return False
        return True

    def cancel(self, *, session_id=None, generation=None, reason="cancel", wait_release_sec=0.25):
        """取消在途玩法单步：与 LEFTDOWN 共享同一互斥锁，确保取消生效后零新增按下且已按下必释放。"""
        had_active = False
        cancelled_pending_receipt = None
        target_sid = session_id.strip() if isinstance(session_id, str) and session_id.strip() else None
        target_gen = int(generation) if generation is not None else None

        with self._state_lock:
            if target_sid is not None:
                self._mark_generation_cancelled_locked(target_sid, target_gen)
            elif self._active_session_id is not None:
                self._mark_generation_cancelled_locked(self._active_session_id, None)

            def _matches(task_obj):
                if task_obj is None:
                    return False
                req = task_obj["request"]
                if target_sid is not None and req["sessionId"] != target_sid:
                    return False
                if target_gen is not None and int(req["generation"]) != target_gen:
                    return False
                return True

            if _matches(self._pending_task):
                had_active = True
                pending = self._pending_task
                self._pending_task = None
                self._in_flight = False
                req = pending["request"]
                cancelled_pending_receipt = self._build_receipt(
                    request_id=req["requestId"],
                    session_id=req["sessionId"],
                    generation=req["generation"],
                    seq=req["seq"],
                    state="cancelled",
                    dispatched_press=False,
                    cancelled=True,
                    elapsed_ms=(self._clock() - pending["receivedMono"]) * 1000.0,
                    error_code="user_stopped",
                    error_message=f"已取消在途玩法步骤（{reason}）",
                )
                self._remember_receipt_locked(pending["cacheKey"], cancelled_pending_receipt)
                self._idle_cond.notify_all()
            elif _matches(self._active_task):
                had_active = True
                with self._press_lock:
                    self._active_task_cancelled = True
                    self._cancel_event.set()

        if cancelled_pending_receipt is not None:
            self._on_receipt(cancelled_pending_receipt)

        if had_active and wait_release_sec > 0:
            deadline = self._clock() + float(wait_release_sec)
            with self._state_lock:
                while self._in_flight:
                    with self._press_lock:
                        still_down = self._button_down
                    if not still_down and self._active_task is None:
                        break
                    remain = deadline - self._clock()
                    if remain <= 0:
                        break
                    self._idle_cond.wait(min(0.02, remain))

        if had_active:
            self.force_release_if_pressed()
        with self._press_lock:
            released = not self._button_down
        return {
            "cancelled": True,
            "hadActiveStep": had_active,
            "inputReleased": released,
            "reason": str(reason or "cancel"),
        }

    def cancel_all(self, *, reason="stop_all", wait_release_sec=0.25):
        return self.cancel(session_id=None, generation=None, reason=reason, wait_release_sec=wait_release_sec)

    def force_release_if_pressed(self):
        """若鼠标左键仍处于按下态，在临界区内强制补发 LEFTUP；仅释放调用无异常时才清零按下标记。"""
        with self._press_lock:
            if not self._button_down:
                return False
            api = self._api
            if api is None:
                return False
            try:
                api.mouse_left_up()
            except Exception:
                return False
            self._button_down = False
            return True

    def is_button_down(self):
        with self._press_lock:
            return bool(self._button_down)

    def close(self, *, reason="close", wait_release_sec=0.25):
        with self._state_lock:
            self._closed = True
            self._work_cond.notify_all()
        result = self.cancel_all(reason=reason, wait_release_sec=wait_release_sec)
        thread = self._thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=max(0.15, float(wait_release_sec)))
        self.force_release_if_pressed()
        return result

    def _is_task_cancelled(self):
        with self._press_lock:
            return bool(self._active_task_cancelled or self._closed or self._cancel_event.is_set())

    def _verify_live_window(self, api, req):
        snap = api.inspect_foreground_window()
        if not isinstance(snap, dict) or not snap.get("ok"):
            return (
                False,
                str((snap or {}).get("errorCode") or "focus_lost"),
                str((snap or {}).get("errorMessage") or "目标游戏窗口未在前台或状态无效"),
            )
        wgen = req["windowGen"]
        if int(snap.get("hwnd") or 0) != int(wgen["hwnd"]):
            return False, "focus_lost", "前台窗口 HWND 与目标游戏不一致，拒绝执行"
        if int(snap.get("pid") or 0) != int(wgen["pid"]):
            return False, "window_changed", "目标游戏进程 PID 已变更，拒绝执行"
        live_created = snap.get("processCreatedAt")
        expected_created = wgen.get("processCreatedAt")
        pin_key = (req["sessionId"], int(req["generation"]), int(wgen["hwnd"]), int(wgen["pid"]))
        if expected_created is not None:
            if live_created is None or int(live_created) != int(expected_created):
                return False, "window_changed", "目标游戏进程创建时间不匹配（防 PID 复用），拒绝执行"
        else:
            pinned = self._pinned_process_created_at.get(pin_key)
            if live_created is None:
                if pinned is not None:
                    return False, "window_changed", "目标游戏进程创建时间读取异常，拒绝执行"
            elif pinned is None:
                self._pinned_process_created_at[pin_key] = int(live_created)
                if len(self._pinned_process_created_at) > 64:
                    self._pinned_process_created_at.pop(next(iter(self._pinned_process_created_at)), None)
            elif int(live_created) != int(pinned):
                return False, "window_changed", "目标游戏进程创建时间发生变化，拒绝执行"

        live_rect = snap.get("clientRect") or {}
        exp_rect = wgen["clientRect"]
        if (
            int(live_rect.get("left", 0)) != int(exp_rect["left"])
            or int(live_rect.get("top", 0)) != int(exp_rect["top"])
            or int(live_rect.get("width", 0)) != int(exp_rect["width"])
            or int(live_rect.get("height", 0)) != int(exp_rect["height"])
        ):
            return False, "window_changed", "游戏物理客户区位置或尺寸已变化，拒绝执行"
        if int(snap.get("dpi") or 0) != int(wgen["dpi"]):
            return False, "window_changed", "游戏窗口 DPI 已变化，拒绝执行"
        if not _point_in_client_rect(req["target"]["x"], req["target"]["y"], live_rect):
            return False, "target_out_of_bounds", "目标坐标超出实时游戏客户区，拒绝执行"
        if not _point_in_bounds(req["target"]["x"], req["target"]["y"], req["allowedBounds"]):
            return False, "target_out_of_bounds", "目标坐标超出允许槽位边界，拒绝执行"
        if req["park"] is not None and not _point_in_client_rect(req["park"]["x"], req["park"]["y"], live_rect):
            return False, "target_out_of_bounds", "停泊坐标超出实时游戏客户区，拒绝执行"
        return True, "", ""

    def _check_cursor_guard(self, api, expected_pos, *, stop_on_move, threshold_px):
        if not stop_on_move:
            return True, "", ""
        actual = api.get_cursor_pos()
        if actual is None:
            return False, "cursor_read_failed", "Host 读取鼠标坐标失败（GetCursorPos 失败），已安全中止"
        if expected_pos is not None:
            dist = math.hypot(int(actual[0]) - int(expected_pos[0]), int(actual[1]) - int(expected_pos[1]))
            if dist > float(threshold_px):
                return False, "mouse_moved", "Host 检测到人工移动鼠标（抢鼠保护），已自动中止"
        return True, "", ""

    def _sleep_guarded_phase(self, api, req, duration_sec, expected_pos, *, check_frame_deadline=None, lease_deadline=None):
        remaining = max(0.0, float(duration_sec or 0.0))
        while remaining > 0.0:
            if self._is_task_cancelled():
                return False, "user_stopped", "已手动停止", True
            now = self._clock()
            if check_frame_deadline is not None and now > check_frame_deadline:
                return False, "frame_expired", "悬停阶段帧已超硬截止期限，已拒绝点击", False
            if lease_deadline is not None and now > lease_deadline:
                return False, "lease_expired", "单步执行租约超时，已安全中止", False
            ok_c, c_code, c_msg = self._check_cursor_guard(
                api, expected_pos,
                stop_on_move=req["stopOnMouseMove"],
                threshold_px=req["mouseMoveThresholdPx"],
            )
            if not ok_c:
                return False, c_code, c_msg, False
            ok_w, w_code, w_msg = self._verify_live_window(api, req)
            if not ok_w:
                return False, w_code, w_msg, False
            step = min(self._poll_slice_sec, remaining)
            t0 = self._clock()
            self._cancel_event.wait(timeout=step)
            elapsed = max(0.0, self._clock() - t0)
            remaining -= elapsed if elapsed > 0.0 else step
        if self._is_task_cancelled():
            return False, "user_stopped", "已手动停止", True
        now = self._clock()
        if check_frame_deadline is not None and now > check_frame_deadline:
            return False, "frame_expired", "悬停后帧已超硬截止期限，已拒绝点击", False
        if lease_deadline is not None and now > lease_deadline:
            return False, "lease_expired", "单步执行租约超时，已安全中止", False
        ok_c, c_code, c_msg = self._check_cursor_guard(
            api, expected_pos,
            stop_on_move=req["stopOnMouseMove"],
            threshold_px=req["mouseMoveThresholdPx"],
        )
        if not ok_c:
            return False, c_code, c_msg, False
        ok_w, w_code, w_msg = self._verify_live_window(api, req)
        if not ok_w:
            return False, w_code, w_msg, False
        return True, "", "", False

    def _execute_task(self, task):
        req = task["request"]
        t_start = task["receivedMono"]
        frame_deadline = task["frameDeadlineMono"]
        lease_deadline = task["leaseDeadlineMono"]
        req_id = req["requestId"]
        sid = req["sessionId"]
        gen = req["generation"]
        seq = req["seq"]
        action = req["action"]
        tx, ty = int(req["target"]["x"]), int(req["target"]["y"])

        def _finish(state, *, dispatched=False, cancelled=False, pressed=None, released=None, parked=None, final_cur=None, code="", msg=""):
            return self._build_receipt(
                request_id=req_id,
                session_id=sid,
                generation=gen,
                seq=seq,
                state=state,
                dispatched_press=dispatched,
                cancelled=cancelled,
                elapsed_ms=(self._clock() - t_start) * 1000.0,
                pressed_offset_ms=((pressed - t_start) * 1000.0 if pressed is not None else None),
                released_offset_ms=((released - t_start) * 1000.0 if released is not None else None),
                parked_offset_ms=((parked - t_start) * 1000.0 if parked is not None else None),
                final_cursor=final_cur,
                error_code=code,
                error_message=msg,
            )

        try:
            api = self._ensure_api()
        except Exception as err:
            return _finish("not_dispatched", code="runtime_error", msg=f"Host 输入后端初始化失败：{err}")

        if self._is_task_cancelled():
            return _finish("cancelled", cancelled=True, code="user_stopped", msg="已手动停止")
        now = self._clock()
        if now > frame_deadline:
            return _finish("not_dispatched", code="frame_expired", msg="当前帧已超硬截止期限，已拒绝执行")
        if now > lease_deadline:
            return _finish("not_dispatched", code="lease_expired", msg="单步执行租约超时，已拒绝执行")

        ok_w, w_code, w_msg = self._verify_live_window(api, req)
        if not ok_w:
            return _finish("not_dispatched", code=w_code, msg=w_msg)

        # 交接前核对 Worker 移交的鼠标基线（仅在提供了 expectedCursor 时校验，防止派发间隙发生人工抢鼠）
        if req["stopOnMouseMove"]:
            ok_pre_c, pc_code, pc_msg = self._check_cursor_guard(
                api, req["expectedCursor"],
                stop_on_move=True,
                threshold_px=req["mouseMoveThresholdPx"],
            )
            if not ok_pre_c:
                return _finish("not_dispatched", code=pc_code, msg=pc_msg)

        # 移入目标坐标：程序自身移鼠绝不因异步 SendInput/SetCursorPos 滞后或 4K DPI 细微落点偏差误报 mouse_moved；
        # 落稳后立即以实际落点刷新后续等待基准，仅检测移鼠外的人工抢鼠。
        pre_move_cur = api.get_cursor_pos()
        move_dist_px = (
            math.hypot(tx - int(pre_move_cur[0]), ty - int(pre_move_cur[1]))
            if pre_move_cur is not None
            else float("inf")
        )
        if not api.set_cursor_pos(tx, ty):
            return _finish("not_dispatched", code="runtime_error", msg="Host 移动鼠标失败，已安全中止")
        if req["nudgeHover"]:
            try:
                api.nudge_mouse_hover(tx, ty)
            except Exception:
                pass
        landed_target = api.get_cursor_pos()
        if req["stopOnMouseMove"]:
            if landed_target is None:
                return _finish("not_dispatched", code="cursor_read_failed", msg="Host 移动后读取鼠标坐标失败，已安全中止")
            dist_to_target = math.hypot(int(landed_target[0]) - tx, int(landed_target[1]) - ty)
            if dist_to_target > float(req["mouseMoveThresholdPx"]):
                # 若 OS 队列滞后导致坐标仍停留在移鼠前原位，先微等 2ms 复读，仍未到位再补发一次 SetCursorPos 校准，避免自移鼠误报
                if pre_move_cur is not None and math.hypot(int(landed_target[0]) - int(pre_move_cur[0]), int(landed_target[1]) - int(pre_move_cur[1])) <= 4.0:
                    self._cancel_event.wait(0.002)
                    landed_target = api.get_cursor_pos()
                    if landed_target is None:
                        return _finish("not_dispatched", code="cursor_read_failed", msg="Host 校准移动后读取鼠标失败，已安全中止")
                    dist_to_target = math.hypot(int(landed_target[0]) - tx, int(landed_target[1]) - ty)
                    if dist_to_target > float(req["mouseMoveThresholdPx"]) and math.hypot(int(landed_target[0]) - int(pre_move_cur[0]), int(landed_target[1]) - int(pre_move_cur[1])) <= 4.0:
                        api.set_cursor_pos(tx, ty)
                        self._cancel_event.wait(0.002)
                        landed_target = api.get_cursor_pos()
                        if landed_target is None:
                            return _finish("not_dispatched", code="cursor_read_failed", msg="Host 校准移动后读取鼠标失败，已安全中止")
                        dist_to_target = math.hypot(int(landed_target[0]) - tx, int(landed_target[1]) - ty)
                if dist_to_target > float(req["mouseMoveThresholdPx"]):
                    return _finish("not_dispatched", final_cur=landed_target, code="mouse_moved", msg="Host 检测到人工移动鼠标（抢鼠保护），已自动中止")
        target_anchor = landed_target if landed_target is not None else (tx, ty)

        if action == "park_cursor":
            parked_mono = self._clock()
            final_cur = landed_target if landed_target is not None else api.get_cursor_pos()
            if req["stopOnMouseMove"] and final_cur is None:
                return _finish("not_dispatched", code="cursor_read_failed", msg="Host 停泊后读取鼠标失败")
            return _finish("parked", parked=parked_mono, final_cur=final_cur)

        # 悬停落稳分段监控（以实际落点 target_anchor 为基准，随时响应急停/真人工移鼠/失焦/超时；
        # 发生移位含从左上角避让点移回 >6px 时强制 >=65ms，未移位 <=6px 时强制 >=36ms，防帧边界竞态）
        min_hover_ms = (
            MECHANIC_MIN_HOVER_MOVED_MS
            if move_dist_px > MECHANIC_MOVE_HOVER_DIST_THRESHOLD_PX
            else MECHANIC_MIN_HOVER_STATIONARY_MS
        )
        hover_sec = min(MECHANIC_MAX_HOVER_MS, max(float(req["timing"]["hoverSettleMs"]), min_hover_ms)) / 1000.0
        ok_h, h_code, h_msg, h_cancelled = self._sleep_guarded_phase(
            api, req, hover_sec, target_anchor,
            check_frame_deadline=frame_deadline,
            lease_deadline=lease_deadline,
        )
        if not ok_h:
            return _finish(
                "cancelled" if h_cancelled else "not_dispatched",
                cancelled=h_cancelled,
                final_cur=api.get_cursor_pos(),
                code=h_code,
                msg=h_msg,
            )

        # 临按下前终检（窗口/进程/客户区/DPI/坐标/鼠标/有效期）+ 原子取消/LEFTDOWN 临界区
        ok_w2, w2_code, w2_msg = self._verify_live_window(api, req)
        if not ok_w2:
            return _finish("not_dispatched", final_cur=api.get_cursor_pos(), code=w2_code, msg=w2_msg)
        ok_c2, c2_code, c2_msg = self._check_cursor_guard(
            api, target_anchor,
            stop_on_move=req["stopOnMouseMove"],
            threshold_px=req["mouseMoveThresholdPx"],
        )
        if not ok_c2:
            return _finish("not_dispatched", final_cur=api.get_cursor_pos(), code=c2_code, msg=c2_msg)

        with self._press_lock:
            if self._active_task_cancelled or self._closed or self._cancel_event.is_set():
                return _finish("cancelled", cancelled=True, final_cur=api.get_cursor_pos(), code="user_stopped", msg="已手动停止")
            now_press = self._clock()
            if now_press > frame_deadline:
                return _finish("not_dispatched", final_cur=api.get_cursor_pos(), code="frame_expired", msg="临按下前帧已过期，已拒绝点击")
            if now_press > lease_deadline:
                return _finish("not_dispatched", final_cur=api.get_cursor_pos(), code="lease_expired", msg="临按下前租约已过期，已拒绝点击")
            api.mouse_left_down()
            self._button_down = True
            pressed_mono = self._clock()

        # 已按下必保证 LEFTUP 释放（即使取消或异常也不卡键）
        released_mono = None
        hold_sec = min(MECHANIC_MAX_HOLD_MS, max(float(req["timing"]["clickHoldMs"]), MECHANIC_MIN_HOLD_MS)) / 1000.0
        try:
            rem_hold = hold_sec
            while rem_hold > 0.0:
                if self._is_task_cancelled():
                    break
                step = min(self._poll_slice_sec, rem_hold)
                ht0 = self._clock()
                self._cancel_event.wait(timeout=step)
                h_elapsed = max(0.0, self._clock() - ht0)
                rem_hold -= h_elapsed if h_elapsed > 0.0 else step
        finally:
            with self._press_lock:
                if self._button_down:
                    try:
                        api.mouse_left_up()
                    finally:
                        self._button_down = False
                released_mono = self._clock()

        # 取消生效后只保证释放，绝不再驻留、绝不再移回停泊点、绝不补击
        if self._is_task_cancelled():
            return _finish(
                "released",
                dispatched=True,
                cancelled=True,
                pressed=pressed_mono,
                released=released_mono,
                final_cur=api.get_cursor_pos(),
                code="user_stopped",
                msg="已手动停止（左键已安全释放）",
            )

        # 释放后驻留（以实际落点 target_anchor 为基准，保护 PoE1 UI Hit-Test 完整结算；
        # 凡后续需避让移鼠回左上角 park，强制 >=50ms 覆盖 3 个 60Hz 帧，严防左键在左上角地面结算行走）
        park = req["park"]
        min_dwell_ms = (
            MECHANIC_MIN_DWELL_BEFORE_PARK_MS
            if park is not None
            else MECHANIC_MIN_DWELL_NO_PARK_MS
        )
        dwell_sec = min(MECHANIC_MAX_DWELL_MS, max(float(req["timing"]["postClickDwellMs"]), min_dwell_ms)) / 1000.0
        ok_d, d_code, d_msg, d_cancelled = self._sleep_guarded_phase(
            api, req, dwell_sec, target_anchor,
            check_frame_deadline=None,
            lease_deadline=lease_deadline,
        )
        if not ok_d:
            return _finish(
                "released",
                dispatched=True,
                cancelled=d_cancelled,
                pressed=pressed_mono,
                released=released_mono,
                final_cur=api.get_cursor_pos(),
                code=d_code,
                msg=d_msg,
            )

        # 若带停泊点且未取消，移回安全停泊点并回传实际落点供 Worker 刷新最新基准
        if park is not None:
            px, py = int(park["x"]), int(park["y"])
            if self._is_task_cancelled():
                return _finish(
                    "released",
                    dispatched=True,
                    cancelled=True,
                    pressed=pressed_mono,
                    released=released_mono,
                    final_cur=api.get_cursor_pos(),
                    code="user_stopped",
                    msg="已手动停止",
                )
            pre_park_cur = api.get_cursor_pos()
            if not api.set_cursor_pos(px, py):
                return _finish(
                    "released",
                    dispatched=True,
                    pressed=pressed_mono,
                    released=released_mono,
                    final_cur=api.get_cursor_pos(),
                    code="runtime_error",
                    msg="点击后移回停泊点失败",
                )
            if req["nudgeHover"]:
                try:
                    api.nudge_mouse_hover(px, py)
                except Exception:
                    pass
            final_cur = api.get_cursor_pos()
            if req["stopOnMouseMove"]:
                if final_cur is None:
                    return _finish(
                        "released",
                        dispatched=True,
                        pressed=pressed_mono,
                        released=released_mono,
                        code="cursor_read_failed",
                        msg="Host 停泊后读取鼠标坐标失败",
                    )
                dist_pk = math.hypot(int(final_cur[0]) - px, int(final_cur[1]) - py)
                if dist_pk > float(req["mouseMoveThresholdPx"]):
                    if pre_park_cur is not None and math.hypot(int(final_cur[0]) - int(pre_park_cur[0]), int(final_cur[1]) - int(pre_park_cur[1])) <= 4.0:
                        self._cancel_event.wait(0.002)
                        final_cur = api.get_cursor_pos()
                        if final_cur is not None:
                            dist_pk = math.hypot(int(final_cur[0]) - px, int(final_cur[1]) - py)
                        if final_cur is not None and dist_pk > float(req["mouseMoveThresholdPx"]) and math.hypot(int(final_cur[0]) - int(pre_park_cur[0]), int(final_cur[1]) - int(pre_park_cur[1])) <= 4.0:
                            api.set_cursor_pos(px, py)
                            self._cancel_event.wait(0.002)
                            final_cur = api.get_cursor_pos()
                            if final_cur is not None:
                                dist_pk = math.hypot(int(final_cur[0]) - px, int(final_cur[1]) - py)
                    if final_cur is None:
                        return _finish(
                            "released",
                            dispatched=True,
                            pressed=pressed_mono,
                            released=released_mono,
                            code="cursor_read_failed",
                            msg="Host 停泊校准后读取鼠标失败",
                        )
                    if dist_pk > float(req["mouseMoveThresholdPx"]):
                        return _finish(
                            "released",
                            dispatched=True,
                            pressed=pressed_mono,
                            released=released_mono,
                            final_cur=final_cur,
                            code="mouse_moved",
                            msg="Host 检测到人工移动鼠标（抢鼠保护），已自动中止",
                        )
            return _finish(
                "parked",
                dispatched=True,
                pressed=pressed_mono,
                released=released_mono,
                parked=self._clock(),
                final_cur=final_cur,
            )

        final_cur = api.get_cursor_pos()
        if req["stopOnMouseMove"] and final_cur is None:
            return _finish(
                "released",
                dispatched=True,
                pressed=pressed_mono,
                released=released_mono,
                code="cursor_read_failed",
                msg="点击完成后读取鼠标坐标失败",
            )
        return _finish(
            "released",
            dispatched=True,
            pressed=pressed_mono,
            released=released_mono,
            final_cur=final_cur,
        )

    def _worker_loop(self):
        while True:
            with self._state_lock:
                while self._pending_task is None and not self._closed:
                    self._work_cond.wait()
                if self._pending_task is None and self._closed:
                    return
                task = self._pending_task
                self._pending_task = None
                self._active_task = task
            receipt = None
            try:
                receipt = self._execute_task(task)
            except Exception as exc:
                req = task["request"]
                receipt = self._build_receipt(
                    request_id=req["requestId"],
                    session_id=req["sessionId"],
                    generation=req["generation"],
                    seq=req["seq"],
                    state="unknown",
                    elapsed_ms=(self._clock() - task["receivedMono"]) * 1000.0,
                    error_code="runtime_error",
                    error_message=f"Host 执行单步异常：{exc}",
                )
            finally:
                self.force_release_if_pressed()
                with self._state_lock:
                    if receipt is not None:
                        self._remember_receipt_locked(task["cacheKey"], receipt)
                    self._active_task = None
                    self._in_flight = False
                    self._idle_cond.notify_all()
            if receipt is not None:
                self._on_receipt(receipt)


class AutomationHostSession:
    """管理单个 UI 命名管道会话内的受管高权限进程、原生热键监听与玩法单步执行线程。"""

    def __init__(self, resource_root, *, worker_factory=spawn_managed_worker, hotkey_api=None, mechanic_input_api=None):
        self.resource_root = Path(resource_root)
        self.worker_factory = worker_factory
        self.channel = None
        self.condition = threading.Condition(threading.RLock())
        self.active = {}
        self.used_request_ids = set()
        self.closed = False
        self._synced_game_window_targets = None
        self.hotkey_controller = ElevatedHotkeyController(self._on_hotkey_triggered, api=hotkey_api)
        self.mechanic_executor = MechanicStepExecutor(
            self._safe_send,
            api=mechanic_input_api,
            targets_getter=self.get_game_window_targets,
        )

    def get_game_window_targets(self):
        with self.condition:
            synced = self._synced_game_window_targets
        if synced is not None:
            return synced
        return _load_poe1_window_targets()

    def serve(self, channel):
        self.channel = channel
        channel.send({
            "type": "hello",
            "protocolVersion": 1,
            "hostProcessId": os.getpid(),
            "capabilities": ["hotkey-bridge", "mechanic-step-v1"],
        })
        shutdown_requested = False
        sync_inbox = _SerialInbox("elevated-hotkey-sync", self._handle_hotkey_sync)
        try:
            while not shutdown_requested:
                message = channel.receive()
                if message is None:
                    break
                kind = message.get("type")
                if kind == "spawn":
                    self._handle_spawn(message)
                elif kind == "stdin":
                    self._handle_stdin(message)
                elif kind == "stdin-end":
                    self._handle_stdin_end(message)
                elif kind == "stop":
                    self.stop(message.get("requestId"))
                elif kind == "stop-all":
                    include_resident = message.get("includeResident", True)
                    self.stop_all(include_resident=True if include_resident is None else bool(include_resident))
                elif kind == "mechanic-step-execute":
                    self._handle_mechanic_step_execute(message)
                elif kind == "mechanic-step-cancel":
                    self._handle_mechanic_step_cancel(message)
                elif kind == "game-window-targets-sync":
                    self._handle_game_window_targets_sync(message)
                elif kind == "hotkey-sync":
                    size = len(json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
                    if not sync_inbox.submit(message, size):
                        shortcuts = message.get("shortcuts")
                        failed = [
                            item["accelerator"] for item in shortcuts[:MAX_HOTKEY_ENTRIES]
                            if _plain_object(item) and type(item.get("accelerator")) is str
                        ] if type(shortcuts) is list else []
                        self._safe_send({
                            "type": "hotkey-sync-result", "requestId": message.get("requestId"),
                            "registered": [], "failed": failed, "failedDetails": [],
                            "error": "HOTKEY_SYNC_QUEUE_FULL",
                        })
                elif kind == "shutdown":
                    shutdown_requested = True
                else:
                    raise HostBoundaryError("INVALID_CONTROL", "未知控制消息")
            return shutdown_requested
        finally:
            sync_inbox.close(discard=True)
            with self.condition:
                self.closed = True
            self.mechanic_executor.close(reason="session_closed")
            self.close_hotkeys()
            self.stop_all()
            self.wait_for_idle(5.0)

    def _handle_game_window_targets_sync(self, message):
        request_id = message.get("requestId") if _plain_object(message) else None
        try:
            synced = validate_game_window_targets_sync_message(message)
            request_id = synced["requestId"]
            with self.condition:
                self._synced_game_window_targets = (synced["titles"], synced["processNames"])
            self._safe_send({
                "type": "game-window-targets-sync-result",
                "requestId": request_id,
                "success": True,
                "titlesCount": len(synced["titles"]),
                "processNamesCount": len(synced["processNames"]),
            })
        except HostBoundaryError as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "game-window-targets-sync-result",
                    "requestId": request_id,
                    "success": False,
                    "code": error.code,
                    "error": error.message,
                })
        except Exception as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "game-window-targets-sync-result",
                    "requestId": request_id,
                    "success": False,
                    "code": "WINDOW_TARGETS_SYNC_FAILED",
                    "error": str(error)[:240] or "游戏窗口配置同步失败",
                })

    def _handle_mechanic_step_execute(self, message):
        request_id = message.get("requestId") if _plain_object(message) else None
        try:
            request = validate_mechanic_step_execute_message(message)
            self.mechanic_executor.submit(request)
        except HostBoundaryError as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "mechanic-step-receipt",
                    "requestId": request_id,
                    "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                    "sessionId": str(message.get("sessionId") or "") if _plain_object(message) else "",
                    "generation": int(message.get("generation") or 0) if _plain_object(message) and type(message.get("generation")) is int else 0,
                    "seq": int(message.get("seq") or 0) if _plain_object(message) and type(message.get("seq")) is int else 0,
                    "state": "not_dispatched",
                    "dispatchedPress": False,
                    "cancelled": False,
                    "idempotentReplay": False,
                    "elapsedMs": 0.0,
                    "errorCode": error.code,
                    "errorMessage": error.message,
                })
        except Exception as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "mechanic-step-receipt",
                    "requestId": request_id,
                    "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                    "sessionId": str(message.get("sessionId") or "") if _plain_object(message) else "",
                    "generation": 0,
                    "seq": 0,
                    "state": "not_dispatched",
                    "dispatchedPress": False,
                    "cancelled": False,
                    "idempotentReplay": False,
                    "elapsedMs": 0.0,
                    "errorCode": "MECHANIC_STEP_FAILED",
                    "errorMessage": str(error)[:240] or "玩法单步执行校验失败",
                })

    def _handle_mechanic_step_cancel(self, message):
        request_id = message.get("requestId") if _plain_object(message) else None
        try:
            request = validate_mechanic_step_cancel_message(message)
            request_id = request["requestId"]
            result = self.mechanic_executor.cancel(
                session_id=request["sessionId"],
                generation=request["generation"],
                reason=request["reason"],
            )
            self._safe_send({
                "type": "mechanic-step-cancel-result",
                "requestId": request_id,
                "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                **result,
            })
        except HostBoundaryError as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "mechanic-step-cancel-result",
                    "requestId": request_id,
                    "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                    "cancelled": False,
                    "hadActiveStep": False,
                    "inputReleased": not self.mechanic_executor.is_button_down(),
                    "errorCode": error.code,
                    "errorMessage": error.message,
                })
        except Exception as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "mechanic-step-cancel-result",
                    "requestId": request_id,
                    "protocolVersion": MECHANIC_STEP_PROTOCOL_VERSION,
                    "cancelled": False,
                    "hadActiveStep": False,
                    "inputReleased": not self.mechanic_executor.is_button_down(),
                    "errorCode": "MECHANIC_CANCEL_FAILED",
                    "errorMessage": str(error)[:240] or "取消玩法单步失败",
                })

    def _on_hotkey_triggered(self, key, accelerator):
        # 收到全局急停热键（如 Alt+3，对应 key='end'）时，第一时间在 Host 内部同步取消在途玩法单步并释放按键，再上报主进程！
        if str(key or "").strip().lower() == "end":
            try:
                self.mechanic_executor.cancel_all(reason="emergency_hotkey", wait_release_sec=0.25)
            except Exception:
                pass
        self._safe_send({
            "type": "hotkey-triggered",
            "key": str(key or ""),
            "accelerator": str(accelerator or ""),
        })

    def emergency_close_on_parent_exit(self):
        """父进程退出兜底：先撤销在途玩法步骤并确保已按下左键/修饰键全部释放，再关闭热键与全部受管进程。"""
        try:
            self.mechanic_executor.close(reason="parent_exit", wait_release_sec=0.25)
        except Exception:
            pass
        try:
            release_stuck_modifier_keys()
        except Exception:
            pass
        self.close_hotkeys()
        self.stop_all(include_resident=True)

    def _handle_hotkey_sync(self, message):
        request_id = message.get("requestId") if _plain_object(message) else None
        try:
            request = validate_hotkey_sync_message(message)
            request_id = request["requestId"]
            result = self.hotkey_controller.sync_hotkeys(
                request["shortcuts"],
                force_reregister=request["forceReregister"],
            )
            self._safe_send({
                "type": "hotkey-sync-result",
                "requestId": request_id,
                "registered": result.get("registered", []),
                "failed": result.get("failed", []),
                "failedDetails": result.get("failedDetails", []),
            })
        except HostBoundaryError as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "hotkey-sync-result",
                    "requestId": request_id,
                    "registered": [],
                    "failed": [],
                    "failedDetails": [],
                    "error": error.message,
                    "code": error.code,
                })
        except Exception as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "hotkey-sync-result",
                    "requestId": request_id,
                    "registered": [],
                    "failed": [],
                    "failedDetails": [],
                    "error": str(error)[:240] or "高权限热键同步失败",
                    "code": "HOTKEY_SYNC_FAILED",
                })

    def close_hotkeys(self):
        try:
            self.hotkey_controller.close()
        except Exception:
            pass

    def _safe_send(self, payload):
        try:
            if self.channel is not None:
                self.channel.send(payload)
        except Exception:
            pass

    def _on_worker_done(self, request_id):
        with self.condition:
            self.active.pop(request_id, None)
            self.condition.notify_all()

    def _handle_spawn(self, message):
        request_id = message.get("requestId") if _plain_object(message) else None
        try:
            request = validate_spawn_message(message)
            request_id = request["requestId"]
            with self.condition:
                if self.closed:
                    raise HostBoundaryError("HOST_SESSION_CLOSED", "Host 会话已关闭")
                if request_id in self.used_request_ids:
                    raise HostBoundaryError("DUPLICATE_REQUEST_ID", "requestId 已使用")
                self.used_request_ids.add(request_id)
            worker = self.worker_factory(
                self.resource_root,
                request,
                self._safe_send,
                self._on_worker_done,
            )
            with self.condition:
                if self.closed:
                    worker.stop()
                    return
                self.active[request_id] = worker
            self._safe_send({
                "type": "started",
                "requestId": request_id,
                "processId": worker.process_id,
            })
        except HostBoundaryError as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "error",
                    "requestId": request_id,
                    "code": error.code,
                    "message": error.message,
                })
        except Exception as error:
            if type(request_id) is str:
                self._safe_send({
                    "type": "error",
                    "requestId": request_id,
                    "code": "WORKER_SPAWN_FAILED",
                    "message": str(error)[:240] or "高权限工作进程启动失败",
                })

    def _handle_stdin(self, message):
        request_id = message.get("requestId")
        data = message.get("data")
        if type(request_id) is not str or type(data) is not str:
            return
        with self.condition:
            worker = self.active.get(request_id)
        if worker is not None:
            worker.write_stdin(data)

    def _handle_stdin_end(self, message):
        request_id = message.get("requestId")
        if type(request_id) is not str:
            return
        with self.condition:
            worker = self.active.get(request_id)
        if worker is not None:
            worker.close_stdin()

    def stop(self, request_id):
        if type(request_id) is not str:
            return False
        with self.condition:
            worker = self.active.get(request_id)
        if worker is None:
            return False
        return bool(worker.stop())

    def stop_all(self, *, include_resident=True):
        # 无论 include_resident 为何值，均同步撤销 Host 执行线程内的在途玩法单步并确保按键释放！
        try:
            self.mechanic_executor.cancel_all(reason="stop_all", wait_release_sec=0.25)
        except Exception:
            pass
        with self.condition:
            workers = [
                worker for worker in self.active.values()
                if include_resident or not getattr(worker, "resident", False)
            ]
        ok = True
        for worker in workers:
            try:
                ok = bool(worker.stop()) and ok
            except Exception:
                ok = False
        return ok

    def wait_for_idle(self, timeout_seconds):
        deadline = time.monotonic() + max(0.0, timeout_seconds)
        with self.condition:
            while self.active:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self.condition.wait(remaining)
            return True


def verify_pipe_client(api, pipe_handle, expected_process_id):
    actual = api.get_client_process_id(pipe_handle)
    if actual != expected_process_id:
        raise HostBoundaryError("CLIENT_PID_MISMATCH", "命名管道客户端进程不匹配")
    return True


class _Overlapped(ctypes.Structure):
    _fields_ = [
        ("Internal", ctypes.c_void_p),
        ("InternalHigh", ctypes.c_void_p),
        ("Offset", wintypes.DWORD),
        ("OffsetHigh", wintypes.DWORD),
        ("hEvent", wintypes.HANDLE),
    ]


class WindowsPipeApi:
    """最小 Win32 命名管道服务端（Overlapped 全双工阻塞等待，DACL 仅授权当前登录用户）。"""

    _INVALID_HANDLE = ctypes.c_void_p(-1).value
    _ERROR_BROKEN_PIPE = 109
    _ERROR_NO_DATA = 232
    _ERROR_PIPE_CONNECTED = 535
    _ERROR_OPERATION_ABORTED = 995
    _ERROR_IO_PENDING = 997
    _WAIT_OBJECT_0 = 0
    _INFINITE = 0xFFFFFFFF

    def __init__(self):
        if os.name != "nt":
            raise HostBoundaryError("WINDOWS_REQUIRED", "高权限 Host 仅支持 Windows")
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        self._pipe_states = {}
        self._state_lock = threading.Lock()
        self._configure_signatures()

    def _configure_signatures(self):
        self.kernel32.GetCurrentProcess.argtypes = []
        self.kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        self.kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.kernel32.OpenProcess.restype = wintypes.HANDLE
        self.kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        self.kernel32.WaitForSingleObject.restype = wintypes.DWORD
        self.kernel32.WaitForMultipleObjects.argtypes = [
            wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE), wintypes.BOOL, wintypes.DWORD,
        ]
        self.kernel32.WaitForMultipleObjects.restype = wintypes.DWORD
        self.kernel32.CreateEventW.argtypes = [
            ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR,
        ]
        self.kernel32.CreateEventW.restype = wintypes.HANDLE
        self.kernel32.SetEvent.argtypes = [wintypes.HANDLE]
        self.kernel32.SetEvent.restype = wintypes.BOOL
        self.kernel32.ResetEvent.argtypes = [wintypes.HANDLE]
        self.kernel32.ResetEvent.restype = wintypes.BOOL
        self.kernel32.GetOverlappedResult.argtypes = [
            wintypes.HANDLE, ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD), wintypes.BOOL,
        ]
        self.kernel32.GetOverlappedResult.restype = wintypes.BOOL
        self.kernel32.CancelIoEx.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
        self.kernel32.CancelIoEx.restype = wintypes.BOOL
        self.kernel32.CreateNamedPipeW.argtypes = [
            wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
            wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        ]
        self.kernel32.CreateNamedPipeW.restype = wintypes.HANDLE
        self.kernel32.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
        self.kernel32.ConnectNamedPipe.restype = wintypes.BOOL
        self.kernel32.DisconnectNamedPipe.argtypes = [wintypes.HANDLE]
        self.kernel32.DisconnectNamedPipe.restype = wintypes.BOOL
        self.kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        self.kernel32.CloseHandle.restype = wintypes.BOOL
        self.kernel32.LocalFree.argtypes = [ctypes.c_void_p]
        self.kernel32.LocalFree.restype = ctypes.c_void_p
        self.kernel32.GetNamedPipeClientProcessId.argtypes = [
            wintypes.HANDLE, ctypes.POINTER(wintypes.ULONG),
        ]
        self.kernel32.GetNamedPipeClientProcessId.restype = wintypes.BOOL
        self.kernel32.ReadFile.argtypes = [
            wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
        ]
        self.kernel32.ReadFile.restype = wintypes.BOOL
        self.kernel32.WriteFile.argtypes = [
            wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
        ]
        self.kernel32.WriteFile.restype = wintypes.BOOL
        self.kernel32.PeekNamedPipe.argtypes = [
            wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD),
            ctypes.POINTER(wintypes.DWORD),
        ]
        self.kernel32.PeekNamedPipe.restype = wintypes.BOOL
        self.advapi32.OpenProcessToken.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE),
        ]
        self.advapi32.OpenProcessToken.restype = wintypes.BOOL
        self.advapi32.GetTokenInformation.argtypes = [
            wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD),
        ]
        self.advapi32.GetTokenInformation.restype = wintypes.BOOL
        self.advapi32.ConvertSidToStringSidW.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR),
        ]
        self.advapi32.ConvertSidToStringSidW.restype = wintypes.BOOL
        self.advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
            wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p),
            ctypes.POINTER(wintypes.DWORD),
        ]
        self.advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.restype = wintypes.BOOL

    def _create_manual_event(self):
        event = self.kernel32.CreateEventW(None, True, False, None)
        if not event:
            self._raise_last("PIPE_EVENT_FAILED", "无法创建命名管道同步事件")
        return event

    def _get_pipe_state(self, handle):
        with self._state_lock:
            return self._pipe_states.get(handle)

    def _wait_overlapped(self, handle, overlapped, io_event, close_event, transferred):
        handles = (wintypes.HANDLE * 2)(io_event, close_event)
        wait_result = self.kernel32.WaitForMultipleObjects(2, handles, False, self._INFINITE)
        if wait_result == self._WAIT_OBJECT_0:
            ok = self.kernel32.GetOverlappedResult(handle, ctypes.byref(overlapped), ctypes.byref(transferred), False)
            return ok, 0 if ok else ctypes.get_last_error()
        # 关闭信号触发：取消挂起 IO 并等待内核释放缓冲区引用
        self.kernel32.CancelIoEx(handle, ctypes.byref(overlapped))
        self.kernel32.GetOverlappedResult(handle, ctypes.byref(overlapped), ctypes.byref(transferred), True)
        return False, self._ERROR_OPERATION_ABORTED

    def _raise_last(self, code, message):
        raise HostBoundaryError(code, f"{message}（Win32 {ctypes.get_last_error()}）")

    def _current_user_sid(self):
        class SidAndAttributes(ctypes.Structure):
            _fields_ = [("Sid", ctypes.c_void_p), ("Attributes", wintypes.DWORD)]

        class TokenUser(ctypes.Structure):
            _fields_ = [("User", SidAndAttributes)]

        token = wintypes.HANDLE()
        if not self.advapi32.OpenProcessToken(self.kernel32.GetCurrentProcess(), 0x0008, ctypes.byref(token)):
            self._raise_last("PIPE_SECURITY_FAILED", "无法读取当前用户身份")
        try:
            needed = wintypes.DWORD()
            self.advapi32.GetTokenInformation(token, 1, None, 0, ctypes.byref(needed))
            if needed.value <= 0:
                self._raise_last("PIPE_SECURITY_FAILED", "无法读取用户令牌大小")
            buffer = ctypes.create_string_buffer(needed.value)
            if not self.advapi32.GetTokenInformation(token, 1, buffer, needed.value, ctypes.byref(needed)):
                self._raise_last("PIPE_SECURITY_FAILED", "无法读取用户 SID")
            token_user = ctypes.cast(buffer, ctypes.POINTER(TokenUser)).contents
            sid_text = wintypes.LPWSTR()
            if not self.advapi32.ConvertSidToStringSidW(token_user.User.Sid, ctypes.byref(sid_text)):
                self._raise_last("PIPE_SECURITY_FAILED", "无法转换用户 SID")
            try:
                return str(sid_text.value)
            finally:
                self.kernel32.LocalFree(sid_text)
        finally:
            self.kernel32.CloseHandle(token)

    def create_server(self, pipe_name):
        class SecurityAttributes(ctypes.Structure):
            _fields_ = [
                ("nLength", wintypes.DWORD),
                ("lpSecurityDescriptor", ctypes.c_void_p),
                ("bInheritHandle", wintypes.BOOL),
            ]

        sid = self._current_user_sid()
        descriptor = ctypes.c_void_p()
        sddl = f"D:P(A;;GA;;;{sid})"
        if not self.advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl, 1, ctypes.byref(descriptor), None
        ):
            self._raise_last("PIPE_SECURITY_FAILED", "无法建立命名管道 ACL")
        attributes = SecurityAttributes(ctypes.sizeof(SecurityAttributes), descriptor, False)
        try:
            handle = self.kernel32.CreateNamedPipeW(
                pipe_name,
                0x00000003 | 0x00080000 | 0x40000000,  # PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED
                0x00000000 | 0x00000008,  # PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS
                1,
                64 * 1024,
                64 * 1024,
                0,
                ctypes.byref(attributes),
            )
        finally:
            self.kernel32.LocalFree(descriptor)
        if handle in (None, 0, self._INVALID_HANDLE):
            self._raise_last("PIPE_CREATE_FAILED", "无法创建命名管道")
        read_event = None
        write_event = None
        close_event = None
        try:
            read_event = self._create_manual_event()
            write_event = self._create_manual_event()
            close_event = self._create_manual_event()
        except Exception:
            for ev in (read_event, write_event, close_event):
                if ev:
                    self.kernel32.CloseHandle(ev)
            self.kernel32.CloseHandle(handle)
            raise
        with self._state_lock:
            self._pipe_states[handle] = {
                "read_event": read_event,
                "write_event": write_event,
                "close_event": close_event,
                "closed": False,
            }
        return handle

    def connect(self, handle):
        state = self._get_pipe_state(handle)
        if state is None:
            if self.kernel32.ConnectNamedPipe(handle, None):
                return True
            if ctypes.get_last_error() == self._ERROR_PIPE_CONNECTED:
                return True
            self._raise_last("PIPE_CONNECT_FAILED", "命名管道连接失败")
        self.kernel32.ResetEvent(state["read_event"])
        ov = _Overlapped(hEvent=state["read_event"])
        if self.kernel32.ConnectNamedPipe(handle, ctypes.byref(ov)):
            return True
        error = ctypes.get_last_error()
        if error == self._ERROR_PIPE_CONNECTED:
            return True
        if error == self._ERROR_IO_PENDING:
            transferred = wintypes.DWORD()
            ok, wait_error = self._wait_overlapped(handle, ov, state["read_event"], state["close_event"], transferred)
            if ok:
                return True
            raise HostBoundaryError("PIPE_CONNECT_FAILED", f"命名管道连接失败（Win32 {wait_error}）")
        self._raise_last("PIPE_CONNECT_FAILED", "命名管道连接失败")

    def get_client_process_id(self, handle):
        process_id = wintypes.ULONG()
        if not self.kernel32.GetNamedPipeClientProcessId(handle, ctypes.byref(process_id)):
            self._raise_last("PIPE_CLIENT_QUERY_FAILED", "无法校验管道客户端")
        return int(process_id.value)

    def read_pipe(self, handle, maximum):
        state = self._get_pipe_state(handle)
        if state is None or state["closed"]:
            return b""
        self.kernel32.ResetEvent(state["read_event"])
        ov = _Overlapped(hEvent=state["read_event"])
        buffer = ctypes.create_string_buffer(maximum)
        read = wintypes.DWORD()
        if self.kernel32.ReadFile(handle, buffer, maximum, ctypes.byref(read), ctypes.byref(ov)):
            return bytes(buffer.raw[:read.value])
        error = ctypes.get_last_error()
        if error in (self._ERROR_BROKEN_PIPE, self._ERROR_NO_DATA, self._ERROR_OPERATION_ABORTED):
            return b""
        if error == self._ERROR_IO_PENDING:
            ok, wait_error = self._wait_overlapped(handle, ov, state["read_event"], state["close_event"], read)
            if ok:
                return bytes(buffer.raw[:read.value])
            if wait_error in (self._ERROR_BROKEN_PIPE, self._ERROR_NO_DATA, self._ERROR_OPERATION_ABORTED):
                return b""
            raise HostBoundaryError("PIPE_READ_FAILED", f"命名管道读取失败（Win32 {wait_error}）")
        self._raise_last("PIPE_READ_FAILED", "命名管道读取失败")

    def write_pipe(self, handle, body):
        state = self._get_pipe_state(handle)
        if state is None or state["closed"]:
            raise HostBoundaryError("PIPE_WRITE_FAILED", "命名管道已关闭")
        offset = 0
        while offset < len(body):
            chunk = body[offset:offset + 64 * 1024]
            buffer = ctypes.create_string_buffer(chunk, len(chunk))
            written = wintypes.DWORD()
            self.kernel32.ResetEvent(state["write_event"])
            ov = _Overlapped(hEvent=state["write_event"])
            ok = self.kernel32.WriteFile(handle, buffer, len(chunk), ctypes.byref(written), ctypes.byref(ov))
            if not ok:
                error = ctypes.get_last_error()
                if error == self._ERROR_IO_PENDING:
                    ok, wait_error = self._wait_overlapped(
                        handle, ov, state["write_event"], state["close_event"], written
                    )
                    if not ok:
                        raise HostBoundaryError("PIPE_WRITE_FAILED", f"命名管道写入失败（Win32 {wait_error}）")
                else:
                    self._raise_last("PIPE_WRITE_FAILED", "命名管道写入失败")
            if written.value <= 0:
                self._raise_last("PIPE_WRITE_FAILED", "命名管道写入失败")
            offset += written.value
        return offset

    def close_pipe(self, handle):
        if handle in (None, 0, self._INVALID_HANDLE):
            return
        with self._state_lock:
            state = self._pipe_states.pop(handle, None)
        if state is not None:
            state["closed"] = True
            self.kernel32.SetEvent(state["close_event"])
            try:
                self.kernel32.CancelIoEx(handle, None)
            except Exception:
                pass
        try:
            self.kernel32.DisconnectNamedPipe(handle)
        finally:
            self.kernel32.CloseHandle(handle)
            if state is not None:
                for key in ("read_event", "write_event", "close_event"):
                    ev = state.get(key)
                    if ev:
                        self.kernel32.CloseHandle(ev)

    def watch_parent_exit(self, parent_pid, on_exit):
        handle = self.kernel32.OpenProcess(0x00100000, False, parent_pid)  # SYNCHRONIZE
        if not handle:
            return

        def monitor():
            try:
                self.kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
                on_exit()
            finally:
                self.kernel32.CloseHandle(handle)

        threading.Thread(target=monitor, name="elevated-host-parent-watch", daemon=True).start()


def run_host(encoded_descriptor, *, api=None):
    descriptor = decode_descriptor(encoded_descriptor)
    pipe_api = api or WindowsPipeApi()
    handle = pipe_api.create_server(descriptor["pipeName"])
    channel = None
    connected = threading.Event()
    session = AutomationHostSession(descriptor["resourceRoot"])

    def expire_unconnected_host():
        if not connected.wait(CONNECT_TIMEOUT_SECONDS):
            os._exit(1)

    threading.Thread(target=expire_unconnected_host, name="elevated-host-connect-timeout", daemon=True).start()
    if hasattr(pipe_api, "watch_parent_exit"):
        def _on_parent_exit():
            try:
                session.emergency_close_on_parent_exit()
            finally:
                os._exit(0)

        pipe_api.watch_parent_exit(
            descriptor["parentProcessId"],
            _on_parent_exit,
        )

    try:
        pipe_api.connect(handle)
        verify_pipe_client(pipe_api, handle, descriptor["parentProcessId"])
        connected.set()
        channel = PipeChannel(pipe_api, handle)
        handle = None
        session.serve(channel)
        return 0
    finally:
        connected.set()
        if channel is not None:
            channel.close()
        elif handle is not None:
            pipe_api.close_pipe(handle)


def main(argv=None):
    # 进程级尽早启用 Per-Monitor V2，确保所有线程（含热键与单步执行）统一在真实物理像素坐标系运行
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
            user32.SetProcessDpiAwarenessContext(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
    except Exception:
        pass
    for stream in (sys.stdout, sys.stderr):
        try:
            if stream is not None and hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    arguments = list(sys.argv[1:] if argv is None else argv)
    if len(arguments) != 2 or arguments[0] != "--descriptor-base64":
        return 2
    try:
        return run_host(arguments[1])
    except (HostBoundaryError, OSError, ValueError):
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
