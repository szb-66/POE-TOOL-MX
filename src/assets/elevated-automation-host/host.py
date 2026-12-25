#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""薄高权限自动化 Host：仅接受固定操作白名单并通过单连接命名管道受控执行。"""

import base64
import codecs
import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections import deque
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
    "combat.mechanic-roll": OperationSpec("map_mechanic_roller.py", use_script_dir_cwd=True, releases_modifiers_on_stop=True),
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
        trace_stdout=request["operationId"] == "combat.mechanic-roll",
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


class AutomationHostSession:
    """管理单个 UI 命名管道会话内的受管高权限进程与原生热键监听。"""

    def __init__(self, resource_root, *, worker_factory=spawn_managed_worker, hotkey_api=None):
        self.resource_root = Path(resource_root)
        self.worker_factory = worker_factory
        self.channel = None
        self.condition = threading.Condition(threading.RLock())
        self.active = {}
        self.used_request_ids = set()
        self.closed = False
        self.hotkey_controller = ElevatedHotkeyController(self._on_hotkey_triggered, api=hotkey_api)

    def serve(self, channel):
        self.channel = channel
        channel.send({
            "type": "hello",
            "protocolVersion": 1,
            "hostProcessId": os.getpid(),
            "capabilities": ["hotkey-bridge"],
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
            self.close_hotkeys()
            self.stop_all()
            self.wait_for_idle(5.0)

    def _on_hotkey_triggered(self, key, accelerator):
        self._safe_send({
            "type": "hotkey-triggered",
            "key": str(key or ""),
            "accelerator": str(accelerator or ""),
        })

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
        pipe_api.watch_parent_exit(
            descriptor["parentProcessId"],
            lambda: (session.close_hotkeys(), session.stop_all(), os._exit(0)),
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
