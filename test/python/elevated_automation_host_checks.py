#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""高权限薄 Python Host 边界、ACL 失败拒绝、Job 失败清理与会话自检。"""

import base64
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import threading
import uuid
from pathlib import Path
from unittest import mock

PROJECT_ROOT = Path(__file__).resolve().parents[2]
HOST_DIR = PROJECT_ROOT / "src" / "assets" / "elevated-automation-host"
SCRIPTS_DIR = PROJECT_ROOT / "src" / "assets" / "scripts"
sys.path.insert(0, str(HOST_DIR))

import host  # noqa: E402
import launch_elevated_host  # noqa: E402


class InMemoryChannel:
    def __init__(self, incoming, wait_for_exit=False):
        self.incoming = list(incoming)
        self.wait_for_exit = wait_for_exit
        self.exited_event = threading.Event()
        self.sent = []
        self.closed = False
        self._lock = threading.Lock()

    def receive(self):
        if self.incoming:
            return self.incoming.pop(0)
        if self.wait_for_exit:
            self.exited_event.wait(timeout=5.0)
        return None

    def send(self, message):
        with self._lock:
            self.sent.append(message)
            if message.get("type") in ("exited", "error"):
                self.exited_event.set()
            return True

    def close(self):
        self.closed = True
        return True


def expect_boundary_error(fn, expected_code):
    try:
        fn()
    except host.HostBoundaryError as error:
        assert error.code == expected_code, f"expected {expected_code}, got {error.code}: {error.message}"
        return
    raise AssertionError(f"expected HostBoundaryError({expected_code})")


def test_descriptor_and_chinese_path():
    with tempfile.TemporaryDirectory(prefix="流放助手-host-") as temp_dir:
        payload = {
            "schemaVersion": 1,
            "pipeName": r"\\.\pipe\PoECNHelper.ElevatedAutomation.abc12345",
            "parentProcessId": os.getpid(),
            "resourceRoot": temp_dir,
        }
        encoded = base64.b64encode(json.dumps(payload, ensure_ascii=False).encode("utf-8")).decode("ascii")
        decoded = host.decode_descriptor(encoded)
        assert decoded["parentProcessId"] == os.getpid()
        assert Path(decoded["resourceRoot"]) == Path(temp_dir).resolve()

    bad = base64.b64encode(json.dumps({
        "schemaVersion": 1,
        "pipeName": r"\\.\pipe\WrongPrefix.12345678",
        "parentProcessId": 123,
        "resourceRoot": str(SCRIPTS_DIR),
    }).encode("utf-8")).decode("ascii")
    expect_boundary_error(lambda: host.decode_descriptor(bad), "INVALID_DESCRIPTOR")


def test_allowlist_and_env_guard():
    for op_id, spec in host.OPERATION_SPECS.items():
        assert spec.kind in ("bundled", "configured-template"), f"unexpected kind for {op_id}: {spec.kind}"
        resolved = host.resolve_bundled_script(SCRIPTS_DIR, spec.script)
        assert resolved.is_file(), f"missing bundled script for {op_id}: {spec.script}"
    assert host.OPERATION_SPECS["stash-pickup.run"].script == "junfeng_highlight_pickup.py"
    assert host.OPERATION_SPECS["crafting.items"].script == "crafting_template.py"
    assert host.OPERATION_SPECS["crafting.maps"].script == "map_rolling_template.py"

    expect_boundary_error(
        lambda: host.resolve_bundled_script(SCRIPTS_DIR, "../package.json"),
        "RESOURCE_INVALID",
    )

    req_id = str(uuid.uuid4())
    expect_boundary_error(
        lambda: host.validate_spawn_message({
            "type": "spawn", "requestId": req_id, "operationId": "shell.exec", "args": [],
        }),
        "UNKNOWN_OPERATION",
    )
    expect_boundary_error(
        lambda: host.validate_spawn_message({
            "type": "spawn", "requestId": req_id, "operationId": "bag.auto-stash",
            "args": [], "env": {"PYTHONPATH": "C:\\evil"},
        }),
        "FORBIDDEN_ENV_KEY",
    )
    # 任意脚本内容在所有操作（含 crafting.items / crafting.maps）均必须拒绝
    for op_id in ("bag.auto-stash", "crafting.items", "crafting.maps"):
        expect_boundary_error(
            lambda oid=op_id: host.validate_spawn_message({
                "type": "spawn", "requestId": req_id, "operationId": oid,
                "args": [], "scriptContent": "print(1)",
            }),
            "FORBIDDEN_SCRIPT_CONTENT",
        )
    expect_boundary_error(
        lambda: host.validate_spawn_message({
            "type": "spawn", "requestId": req_id, "operationId": "crafting.items",
            "args": [], "copyStashTabSelector": True,
        }),
        "FORBIDDEN_SCRIPT_CONTENT",
    )
    expect_boundary_error(
        lambda: host.validate_spawn_message({
            "type": "spawn", "requestId": req_id, "operationId": "bag.auto-stash",
            "args": [], "config": {"a": 1},
        }),
        "FORBIDDEN_CONFIG",
    )
    expect_boundary_error(
        lambda: host.validate_spawn_message({
            "type": "spawn", "requestId": req_id, "operationId": "crafting.items",
            "args": ["--evil"], "config": {"mode": "items"},
        }),
        "INVALID_ARGS",
    )
    valid_crafting = host.validate_spawn_message({
        "type": "spawn", "requestId": req_id, "operationId": "crafting.items",
        "args": [], "env": {"POE_PARSE_TRANSPORT": "pipe"}, "stdin": "pipe",
        "config": {"schemaVersion": 1, "mode": "items"},
    })
    assert valid_crafting["operationId"] == "crafting.items"
    assert valid_crafting["config"]["mode"] == "items"


def test_private_temp_dir_acl_failure_raises():
    if os.name != "nt":
        return

    class FakeAdvapi:
        class _Fn:
            def __init__(self, ret):
                self._ret = ret
                self.argtypes = None
                self.restype = None

            def __call__(self, *args):
                return self._ret

        def __init__(self):
            self.ConvertStringSecurityDescriptorToSecurityDescriptorW = self._Fn(1)
            self.SetFileSecurityW = self._Fn(0)

    class FakeKernel:
        class _Fn:
            argtypes = None
            restype = None

            def __call__(self, *args):
                return 0

        LocalFree = _Fn()

    def fake_windll(name, use_last_error=False):
        return FakeAdvapi() if name == "advapi32" else FakeKernel()

    with mock.patch.object(host, "_is_current_process_elevated", return_value=True):
        with mock.patch.object(ctypes, "WinDLL", side_effect=fake_windll):
            expect_boundary_error(host._create_private_temp_dir, "TEMP_DIR_ACL_FAILED")


def test_windows_job_failure_kills_process():
    killed = []

    class FakeProcess:
        stdin = None
        stdout = None
        stderr = None

        def poll(self):
            return None

        def terminate(self):
            killed.append("terminate")
            raise OSError("term failed")

        def kill(self):
            killed.append("kill")

        def wait(self, timeout=None):
            return 1

    req = host.validate_spawn_message({
        "type": "spawn",
        "requestId": str(uuid.uuid4()),
        "operationId": "crafting.items",
        "args": [],
        "stdin": "pipe",
        "config": {"schemaVersion": 1, "mode": "items"},
    })
    with mock.patch.object(subprocess, "Popen", return_value=FakeProcess()):
        with mock.patch.object(host, "WindowsJob", side_effect=OSError(5, "AssignProcessToJobObject failed")):
            try:
                host.spawn_managed_worker(SCRIPTS_DIR, req, lambda _e: None, lambda _id: None)
                raise AssertionError("expected OSError from WindowsJob")
            except OSError:
                pass
    assert killed == ["terminate", "kill"], f"process must be killed on WindowsJob failure, got {killed}"


def test_verify_pipe_client():
    class FakeApi:
        def get_client_process_id(self, _handle):
            return 2222

    assert host.verify_pipe_client(FakeApi(), 1, 2222) is True
    expect_boundary_error(lambda: host.verify_pipe_client(FakeApi(), 1, 3333), "CLIENT_PID_MISMATCH")


def test_session_spawn_stdin_stdout_and_shutdown():
    req_id = str(uuid.uuid4())
    session = host.AutomationHostSession(SCRIPTS_DIR)
    channel = InMemoryChannel([
        {
            "type": "spawn",
            "requestId": req_id,
            "operationId": "price.copy-item",
            "args": ["resident"],
            "env": {},
            "stdin": "pipe",
        },
        {"type": "stdin", "requestId": req_id, "data": '{"id":"q1","action":"quit"}\n'},
        {"type": "stdin-end", "requestId": req_id},
    ], wait_for_exit=True)
    session.serve(channel)
    types = [m["type"] for m in channel.sent]
    assert types[0] == "hello"
    assert "started" in types
    exited = [m for m in channel.sent if m["type"] == "exited"]
    assert exited and exited[0]["exitCode"] == 0, f"unexpected exit messages: {channel.sent}"


def test_launch_elevated_host_selection_and_error_classification():
    # 优先选取同目录 pythonw.exe 并使用 SW_SHOWNORMAL
    exe, n_show = launch_elevated_host.select_target_executable(
        r"C:\App\resources\python-runtime\python.exe",
        is_file=lambda p: p.lower().endswith("pythonw.exe"),
    )
    assert exe.lower().endswith("pythonw.exe")
    assert n_show == launch_elevated_host.SW_SHOWNORMAL

    # 无 pythonw.exe 时回退 pythonPath 并使用 SW_HIDE
    exe_fb, n_show_fb = launch_elevated_host.select_target_executable(
        r"C:\App\resources\python-runtime\python.exe",
        is_file=lambda p: p.lower().endswith("python.exe"),
    )
    assert exe_fb.lower().endswith("python.exe")
    assert n_show_fb == launch_elevated_host.SW_HIDE

    # 目标文件缺失（已被隔离）
    missing_res = launch_elevated_host.launch_elevated_host(
        r"C:\App\python.exe",
        r"C:\App\host.py",
        "eyJ0ZXN0IjoxfQ==",
        is_file=lambda p: p.lower().endswith("python.exe"),
    )
    assert missing_res["ok"] is False
    assert missing_res["reason"] == "FILE_MISSING"
    assert missing_res["missingPath"] == r"C:\App\host.py"

    captured_sei = {}

    class FakeShell32:
        def __init__(self, ok, h_process=0):
            self.ok = ok
            self.h_process = h_process

        def ShellExecuteExW(self, sei_ptr):
            sei = sei_ptr._obj
            captured_sei["lpVerb"] = sei.lpVerb
            captured_sei["lpFile"] = sei.lpFile
            captured_sei["lpParameters"] = sei.lpParameters
            captured_sei["lpDirectory"] = sei.lpDirectory
            captured_sei["fMask"] = sei.fMask
            captured_sei["nShow"] = sei.nShow
            sei.hProcess = self.h_process
            return 1 if self.ok else 0

    class FakeKernel32:
        def __init__(self, pid=4321, wait_result=258, exit_code=0):
            self.pid = pid
            self.wait_result = wait_result
            self.exit_code = exit_code
            self.closed = []

        def GetProcessId(self, _handle):
            return self.pid

        def WaitForSingleObject(self, _handle, _ms):
            return self.wait_result

        def GetExitCodeProcess(self, _handle, code_ptr):
            code_ptr._obj.value = self.exit_code
            return 1

        def CloseHandle(self, handle):
            self.closed.append(handle)
            return 1

    # 1223 用户取消 UAC
    cancelled = launch_elevated_host.launch_elevated_host(
        r"C:\App\python.exe",
        r"C:\App\host.py",
        "YWJj",
        is_file=lambda _p: True,
        shell32=FakeShell32(False),
        kernel32=FakeKernel32(),
        get_last_error=lambda: 1223,
        set_last_error=lambda _e: None,
    )
    assert cancelled == {"ok": False, "reason": "USER_CANCELLED", "winError": 1223}
    assert captured_sei["lpVerb"] == "runas"
    assert captured_sei["lpFile"].lower().endswith("pythonw.exe")
    assert captured_sei["nShow"] == launch_elevated_host.SW_SHOWNORMAL
    assert captured_sei["fMask"] == (
        launch_elevated_host.SEE_MASK_NOCLOSEPROCESS
        | launch_elevated_host.SEE_MASK_NOASYNC
        | launch_elevated_host.SEE_MASK_FLAG_NO_UI
    )

    # Win32 5 / 225 杀软拦截
    for code in (5, 225, 226, 577, 1260, 2, 3):
        blocked = launch_elevated_host.launch_elevated_host(
            r"C:\App\python.exe",
            r"C:\App\host.py",
            "YWJj",
            is_file=lambda _p: True,
            shell32=FakeShell32(False),
            kernel32=FakeKernel32(),
            get_last_error=lambda c=code: c,
            set_last_error=lambda _e: None,
        )
        assert blocked == {"ok": False, "reason": "AV_BLOCKED", "winError": code}

    # 80ms 内被杀软强杀退出
    fk_killed = FakeKernel32(pid=7788, wait_result=0, exit_code=0xC0000005)
    killed = launch_elevated_host.launch_elevated_host(
        r"C:\App\python.exe",
        r"C:\App\host.py",
        "YWJj",
        is_file=lambda _p: True,
        shell32=FakeShell32(True, h_process=999),
        kernel32=fk_killed,
        get_last_error=lambda: 0,
        set_last_error=lambda _e: None,
        probe_ms=80,
    )
    assert killed == {
        "ok": False,
        "reason": "PROCESS_KILLED_EARLY",
        "winError": 0,
        "exitCode": 0xC0000005,
        "processId": 7788,
    }
    assert fk_killed.closed == [999]

    # 正常存活返回 processId 并关闭句柄
    fk_ok = FakeKernel32(pid=8899, wait_result=258)
    ok_res = launch_elevated_host.launch_elevated_host(
        r"C:\App\python.exe",
        r"C:\App\host.py",
        "YWJj",
        is_file=lambda _p: True,
        shell32=FakeShell32(True, h_process=1001),
        kernel32=fk_ok,
        get_last_error=lambda: 0,
        set_last_error=lambda _e: None,
        probe_ms=80,
    )
    assert ok_res == {"ok": True, "processId": 8899}
    assert fk_ok.closed == [1001]


def test_blocked_sync_and_stdin_do_not_block_portal_or_stop():
    import queue
    incoming = queue.Queue()
    channel = InMemoryChannel([])
    channel.receive = incoming.get
    syncing, writing, released, stopped = (threading.Event() for _ in range(4))
    session = host.AutomationHostSession(SCRIPTS_DIR)
    proc = mock.Mock()
    proc.stdout = proc.stderr = None
    proc.stdin.closed = False
    proc.stdin.write.side_effect = lambda data: (writing.set(), released.wait(5))
    proc.wait.side_effect = lambda: int(released.wait(5))
    proc.poll.return_value = None
    proc.terminate.side_effect = stopped.set
    worker = host.ManagedWorker("resident", proc, mock.Mock(), None, channel.send,
                                session._on_worker_done, resident=True)
    session.active["resident"] = worker

    def sync(*args, **kwargs):
        syncing.set()
        released.wait(5)
        return {}

    session.hotkey_controller.sync_hotkeys = sync
    portal = threading.Event()
    session._handle_spawn = lambda msg: portal.set()
    thread = threading.Thread(target=session.serve, args=(channel,), daemon=True)
    thread.start()
    try:
        incoming.put({"type": "hotkey-sync", "requestId": str(uuid.uuid4()), "shortcuts": []})
        assert syncing.wait(1)
        incoming.put({"type": "stdin", "requestId": "resident", "data": "first"})
        assert writing.wait(1), "hotkey sync blocked resident input"
        incoming.put({"type": "spawn", "operationId": "window.activate-game"})
        assert portal.wait(1), "resident input blocked portal"
        incoming.put({"type": "stop", "requestId": "resident"})
        assert stopped.wait(1), "stop waited for stdin"
    finally:
        released.set()
        incoming.put(None)
        thread.join(3)
    assert not thread.is_alive()


def test_mechanic_pipe_timing_does_not_change_unicode_payload():
    import io
    api = mock.Mock()
    channel = host.PipeChannel(api, 1)
    worker = object.__new__(host.ManagedWorker)
    worker.request_id = "mechanic"
    worker.trace_stdout = True
    worker.on_event = channel.send
    line = 'EVENT {"event":"match_preview","reason":"已命中"}\n'
    with mock.patch.object(host.time, "time_ns", side_effect=[1000000, 8000000]):
        worker._pump_stream(io.BytesIO(line.encode("utf-8")), "stdout")
    payload = json.loads(api.write_pipe.call_args.args[1])
    assert payload["data"] == line
    assert (payload["hostReadAt"], payload["hostSendAt"]) == (1, 8)


def main():
    test_mechanic_pipe_timing_does_not_change_unicode_payload()
    test_blocked_sync_and_stdin_do_not_block_portal_or_stop()
    test_descriptor_and_chinese_path()
    test_allowlist_and_env_guard()
    test_private_temp_dir_acl_failure_raises()
    test_windows_job_failure_kills_process()
    test_verify_pipe_client()
    test_session_spawn_stdin_stdout_and_shutdown()
    test_launch_elevated_host_selection_and_error_classification()
    print("elevated_automation_host_checks: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
