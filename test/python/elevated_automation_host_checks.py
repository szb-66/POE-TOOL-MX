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


def main():
    test_descriptor_and_chinese_path()
    test_allowlist_and_env_guard()
    test_private_temp_dir_acl_failure_raises()
    test_windows_job_failure_kills_process()
    test_verify_pipe_client()
    test_session_spawn_stdin_stdout_and_shutdown()
    print("elevated_automation_host_checks: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
