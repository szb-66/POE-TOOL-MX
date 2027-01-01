#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Python 公共底座与 P0/P1 修复回归测试。"""

import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import time
from unittest import mock

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = PROJECT_ROOT / "src" / "assets" / "scripts"
HOST_DIR = PROJECT_ROOT / "src" / "assets" / "elevated-automation-host"
sys.path.insert(0, str(SCRIPTS_DIR))

import poe_runtime_common as common  # noqa: E402
import price_copy_helper  # noqa: E402
import combat_assist_template  # noqa: E402
import foreground_watcher  # noqa: E402
import crafting_template  # noqa: E402
import map_rolling_template  # noqa: E402


def test_win32_ctypes_signatures():
    if sys.platform != "win32":
        return
    api = common.get_win32_api()
    assert api.user32.GetForegroundWindow.restype is wintypes.HWND
    assert api.user32.VkKeyScanW.restype is ctypes.c_short
    assert api.user32.GetAsyncKeyState.restype is ctypes.c_short
    assert api.kernel32.OpenProcess.restype is wintypes.HANDLE
    assert api.kernel32.OpenProcess.argtypes == [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    assert api.advapi32.OpenProcessToken.restype is wintypes.BOOL
    assert api.advapi32.GetTokenInformation.restype is wintypes.BOOL
    assert api.user32.GetWindowRect.restype is wintypes.BOOL


def test_price_copy_helper_access_denied_returns_24():
    if sys.platform == "win32":
        # 验证 is_process_elevated 在 OpenProcess 返回 NULL 且 LastError=5 时返回 True
        api = common.get_win32_api()
        with mock.patch.object(api.kernel32, "OpenProcess", return_value=0):
            with mock.patch.object(ctypes, "get_last_error", return_value=5):
                assert common.is_process_elevated(99999) is True
            with mock.patch.object(ctypes, "get_last_error", return_value=87):
                assert common.is_process_elevated(99999) is None

    # 验证 check_foreground_status 在标题匹配且目标提权（即使无法读取进程名）时返回 24
    code = price_copy_helper.check_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 12345,
        get_title=lambda _hwnd: "Path of Exile",
        get_pid=lambda _hwnd: 4321,
        get_process_name=lambda _pid: "",
        check_elevated=lambda _pid: True,
        get_targets=lambda: (("Path of Exile",), ("PathOfExile_x64.exe",)),
    )
    assert code == 24, f"expected 24 on elevated target with empty proc_name, got {code}"

    # 进程名非游戏进程时应返回 23
    code_other = price_copy_helper.check_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 12345,
        get_title=lambda _hwnd: "Path of Exile Wiki - Chrome",
        get_pid=lambda _hwnd: 4321,
        get_process_name=lambda _pid: "chrome.exe",
        check_elevated=lambda _pid: True,
        get_targets=lambda: (("Path of Exile",), ("PathOfExile_x64.exe",)),
    )
    assert code_other == 23, f"expected 23 for non-game process, got {code_other}"


def test_combat_vk_key_scan_rejects_unmappable():
    if sys.platform != "win32":
        return
    assert combat_assist_template.key_to_virtual_code("a") == ord("A")
    assert combat_assist_template.key_to_virtual_code("1") == ord("1")
    assert combat_assist_template.key_to_virtual_code("f2") == 0x71
    expected_special = {
        "End": 0x23,
        "Home": 0x24,
        "Insert": 0x2D,
        "Delete": 0x2E,
        "PageUp": 0x21,
        "PageDown": 0x22,
        "Backspace": 0x08,
        "Spacebar": 0x20,
        "ArrowUp": 0x26,
        "ArrowDown": 0x28,
        "ArrowLeft": 0x25,
        "ArrowRight": 0x27,
        "Numpad0": 0x60,
        "num9": 0x69,
        "NumpadDivide": 0x6F,
        "NumLock": 0x90,
        "PrintScreen": 0x2C,
    }
    for key_name, expected_vk in expected_special.items():
        assert combat_assist_template.key_to_virtual_code(key_name) == expected_vk, key_name
    for ext_vk in (0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x6F, 0x90):
        assert ext_vk in combat_assist_template._EXTENDED_VIRTUAL_CODES, hex(ext_vk)
    try:
        combat_assist_template.key_to_virtual_code("中")
        raise AssertionError("expected ValueError for unmappable character")
    except ValueError:
        pass


def test_foreground_watcher_reads_title_once_per_poll():
    if sys.platform != "win32":
        return
    calls = []
    api = common.get_win32_api()
    with mock.patch.object(api.user32, "GetForegroundWindow", return_value=1001):
        with mock.patch.object(common, "window_title", side_effect=lambda h: (calls.append(h), "流放之路")[1]):
            with mock.patch.object(common, "window_process_id", return_value=777):
                with mock.patch.object(common, "window_process_name", return_value="pathofexile_x64.exe"):
                    with mock.patch.object(common, "window_bounds", return_value={"left": 0, "top": 0, "right": 1920, "bottom": 1080}):
                        game, title, reason, pname, bounds = foreground_watcher.foreground_game_state()
    assert game is True and title == "流放之路" and reason == "game-foreground" and pname == "pathofexile_x64.exe"
    assert len(calls) == 1, f"expected window_title called once, got {len(calls)}"


def test_stash_pickup_mss_context_closes():
    import stash_pickup_template
    import numpy as np

    events = []

    class FakeMss:
        def __enter__(self):
            events.append("enter")
            return self

        def __exit__(self, *args):
            events.append("exit")

        def grab(self, rect):
            events.append("grab")
            return np.zeros((4, 4, 4), dtype=np.uint8)

    with mock.patch.object(stash_pickup_template.mss, "mss", return_value=FakeMss()):
        img = stash_pickup_template.capture({"left": 0, "top": 0, "width": 4, "height": 4})
    assert img.shape == (4, 4, 3)
    assert events == ["enter", "grab", "exit"], f"mss context not properly closed: {events}"


def test_no_placeholders_or_bare_excepts_and_no_forbidden_tokens():
    forbidden = re.compile(r"def (?:find_game_window|focus_game_window|activate_game_window)|\b(?:SetForegroundWindow|BringWindowToTop|AttachThreadInput)\b|activateGameWindow")
    for path in sorted(SCRIPTS_DIR.glob("*.py")):
        text = path.read_text(encoding="utf-8")
        assert not forbidden.search(text), f"forbidden window-activation token in {path.name}"
        for lineno, line in enumerate(text.splitlines(), 1):
            assert not re.match(r"^\s*except\s*:", line), f"bare except at {path.name}:{lineno}"
        if path.name in ("crafting_template.py", "map_rolling_template.py"):
            assert not re.search(r"\{\{[A-Z0-9_]+\}\}", text), f"remaining placeholder in {path.name}"


def test_crafting_and_map_rolling_apply_runtime_config():
    crafting_template.apply_runtime_config({
        "schemaVersion": 1,
        "mode": "items",
        "serverId": "cn",
        "language": "zh-CN",
        "craftingKind": "general",
        "dpiScaleFactor": 1.5,
        "filePaths": {"itemInfoFile": "a.txt", "itemInfoResultFile": "b.json"},
        "timing": {"operationDelayMs": 60, "fixedTiming": {"modifierSettleMs": 30, "keyHoldMs": 20}},
        "shortcuts": {"stop": "Alt+3", "pynputStop": "<alt>+3"},
        "positions": {"currencies": {"alteration": {"x": 10, "y": 20}}, "item": {"x": 100, "y": 200}, "action": {"x": 0, "y": 0}},
        "requiredCurrencyTypes": ["alteration"],
        "currencyExpectedNames": {"alteration": ["改造石", "Orb of Alteration"]},
        "localizationSnapshot": {},
        "stashTabSelection": {"enabled": False},
        "batchConfig": {"enabled": False, "mode": "snapshot", "targets": [], "affixItemLevelRequirements": []},
        "crafting": {
            "checkInitialItem": True,
            "affix": {"enabled": True, "mode": "alteration", "enableAugmentation": True, "enableRegal": False, "enableExalted": False},
            "socket": {"enabled": False, "socket": {"enabled": False, "count": 0}, "link": {"enabled": False, "count": 0}, "color": {"enabled": False, "red": 0, "green": 0, "blue": 0}},
            "eldritch": {"enabled": False, "currency": ""},
        },
    })
    assert crafting_template.dpi_scale_factor == 1.5
    assert crafting_template.mouse_move_delay == 0.06
    assert crafting_template.stop_shortcut == "Alt+3"
    assert crafting_template._affix_enabled() is True
    assert crafting_template._socket_enabled() is False

    map_rolling_template.apply_runtime_config({
        "schemaVersion": 1,
        "mode": "map",
        "serverId": "international",
        "language": "en",
        "dpiScaleFactor": 1.25,
        "filePaths": {"itemInfoFile": "m.txt", "itemInfoResultFile": "mr.json"},
        "timing": {"operationDelayMs": 50, "fixedTiming": {"stashSettleMs": 90}},
        "shortcuts": {"stop": "F4", "pynputStop": "<f4>"},
        "positions": {"currencies": {"alchemy": {"x": 30, "y": 40}}},
        "requiredCurrencyTypes": ["alchemy"],
        "currencyExpectedNames": {"alchemy": ["点金石", "Orb of Alchemy"]},
        "localizationSnapshot": {},
        "stashTabSelection": {"enabled": False},
        "gridConfig": {"rows": 5, "cols": 12, "startX": 1, "startY": 2, "offsetX": 50, "offsetY": 50, "emptySlotThreshold": 5},
        "mapConfig": {"targetKind": "atlas", "match": {"blacklist": [], "whitelist": [], "termExpansions": {}}},
        "recoveryConfig": {},
    })
    assert map_rolling_template.dpi_scale_factor == 1.25
    assert map_rolling_template.grid_config["emptySlotThreshold"] == 5
    assert map_rolling_template.STASH_SETTLE_SECONDS == 0.09


def test_stash_tab_selector_temp_cleanup():
    with tempfile.TemporaryDirectory(prefix="selector-test-") as root:
        fake_selector = Path(root) / "fake_selector.py"
        fake_selector.write_text(
            'import json\nprint("RESULT " + json.dumps({"success": True, "targetName": "通货", "scrollStep": 1}, ensure_ascii=False), flush=True)\n',
            encoding="utf-8",
        )
        before_temp = set(os.listdir(tempfile.gettempdir()))
        res = common.run_stash_tab_selector_subprocess(
            mode="items",
            stash_tab_selection={"enabled": True, "names": {"currency": "通货"}},
            selector_script_path=str(fake_selector),
            is_running_fn=lambda: True,
            timeout_seconds=10.0,
        )
        after_temp = set(os.listdir(tempfile.gettempdir()))
        assert res["success"] is True and res["targetName"] == "通货"
        leftovers = [name for name in (after_temp - before_temp) if name.startswith("stash_tab_selector_")]
        assert not leftovers, f"leftover temp selector dirs/files: {leftovers}"

        # 超时分支应保留子进程已输出的尾部诊断信息并清理临时目录
        slow_selector = Path(root) / "slow_selector.py"
        slow_selector.write_text(
            'import sys, time\n'
            'print("STAGE: rapidocr-init-start", file=sys.stderr, flush=True)\n'
            'time.sleep(5)\n',
            encoding="utf-8",
        )
        timeout_res = common.run_stash_tab_selector_subprocess(
            mode="map",
            stash_tab_selection={"enabled": True, "names": {"currency": "通货"}},
            selector_script_path=str(slow_selector),
            is_running_fn=lambda: True,
            timeout_seconds=0.3,
        )
        assert timeout_res["success"] is False and timeout_res["code"] == "selector-timeout"
        assert timeout_res["timedOut"] is True
        assert "STAGE: rapidocr-init-start" in timeout_res.get("diagnostic", "")
        after_timeout_temp = set(os.listdir(tempfile.gettempdir()))
        leftovers_after_timeout = [name for name in (after_timeout_temp - before_temp) if name.startswith("stash_tab_selector_")]
        assert not leftovers_after_timeout, f"leftover temp dirs after timeout: {leftovers_after_timeout}"


def test_parent_watchdog_triggers_on_child_parent_exit():
    # 启动一个短命中间父进程，由它启动子进程；中间父进程立即退出，验证孙进程在 2 秒内自动退出
    child_code = (
        f"import sys, time; sys.path.insert(0, {str(SCRIPTS_DIR)!r}); "
        "from poe_runtime_common import ParentWatchdog; "
        "wd = ParentWatchdog(watch_parent_pid=True, watch_stdin=False, grace_seconds=0.05).start(); "
        "print('READY', flush=True); "
        "time.sleep(10)"
    )
    # 使用独立进程模拟父进程退出
    parent = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(0.2)"])
    child = subprocess.Popen(
        [sys.executable, "-c", (
            f"import sys, time; sys.path.insert(0, {str(SCRIPTS_DIR)!r}); "
            "from poe_runtime_common import ParentWatchdog; "
            f"ParentWatchdog(parent_pid={parent.pid}, watch_parent_pid=True, watch_stdin=False, grace_seconds=0.05).start(); "
            "time.sleep(10)"
        )],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    started = time.monotonic()
    exit_code = child.wait(timeout=3.0)
    elapsed = time.monotonic() - started
    parent.wait(timeout=1.0)
    assert exit_code == 0, f"expected watchdog exit 0, got {exit_code}"
    assert elapsed < 2.5, f"watchdog took too long: {elapsed:.2f}s"


def test_sanctum_calibration_webp():
    try:
        import cv2
        import numpy as np
        import sanctum_calibration_collection as scc
    except ImportError:
        return
    ref1 = scc.reference_image(1)
    ref2 = scc.reference_image(2)
    assert ref1.shape[1] == 2048 and ref2.shape[1] == 2048
    r1 = scc.analyze_calibration(ref1)["candidates"]
    r2 = scc.analyze_calibration(ref2[33:])["candidates"]
    keys = {item["key"] for item in r1 + r2}
    for expected in ("sanctum-map", "mapRegion", "roomSize", "coinsRegion", "sanctum-map-hud", "mapResourcesRegion", "mapEffectIconsRegion", "sanctum-map-entry"):
        assert expected in keys, f"missing expected calibration key {expected}, got {sorted(keys)}"


def test_win32_srccopy_capturer_excludes_captureblt_and_releases_handles():
    import numpy as np

    assert common.WIN32_SRCCOPY == 0x00CC0020
    assert common.Win32SrcCopyCapturer.ROP == 0x00CC0020
    assert (common.Win32SrcCopyCapturer.ROP & 0x40000000) == 0, "不得包含 CAPTUREBLT"

    events = []
    buffers = []
    state = {
        "next_dib": 100,
        "fail_once": False,
        "bitblt_rops": [],
        "current_buf": None,
    }

    class FakeUser32:
        def GetDC(self, hwnd):
            events.append(("GetDC", hwnd))
            return 11

        def ReleaseDC(self, hwnd, hdc):
            events.append(("ReleaseDC", hwnd, hdc))
            return 1

    class FakeGdi32:
        def CreateCompatibleDC(self, hdc):
            events.append(("CreateCompatibleDC", hdc))
            return 22

        def DeleteDC(self, hdc):
            events.append(("DeleteDC", hdc))
            return 1

        def CreateDIBSection(self, hdc, bmi_ptr, usage, bits_ptr, section, offset):
            header = bmi_ptr._obj.bmiHeader
            width = int(header.biWidth)
            height = abs(int(header.biHeight))
            assert header.biHeight < 0, "DIB 应为 top-down（负 biHeight）"
            buf = (ctypes.c_ubyte * (width * height * 4))()
            for idx in range(0, len(buf), 4):
                buf[idx] = 10      # B
                buf[idx + 1] = 20  # G
                buf[idx + 2] = 30  # R
                buf[idx + 3] = 255
            buffers.append(buf)
            state["current_buf"] = buf
            bits_ptr._obj.value = ctypes.addressof(buf)
            state["next_dib"] += 1
            dib = state["next_dib"]
            events.append(("CreateDIBSection", width, height, dib))
            return dib

        def SelectObject(self, hdc, obj):
            events.append(("SelectObject", hdc, obj))
            return 999 if obj != 999 else obj

        def DeleteObject(self, obj):
            events.append(("DeleteObject", obj))
            return 1

        def BitBlt(self, dst_dc, dst_x, dst_y, width, height, src_dc, src_x, src_y, rop):
            state["bitblt_rops"].append(rop)
            events.append(("BitBlt", width, height, src_x, src_y, rop))
            if state["fail_once"]:
                state["fail_once"] = False
                return 0
            return 1

        def GdiFlush(self):
            events.append(("GdiFlush",))
            return 1

    cap = common.Win32SrcCopyCapturer(user32=FakeUser32(), gdi32=FakeGdi32())
    with common.mss_capture_context(cap) as source:
        shot1 = source.grab({"left": 10, "top": 20, "width": 4, "height": 3})
        assert shot1.size == (4, 3)
        arr1 = np.array(shot1)
        assert arr1.shape == (3, 4, 4)
        assert tuple(arr1[0, 0]) == (10, 20, 30, 255)

        # 同尺寸第二次抓取应复用 DIB，不重新 CreateDIBSection
        bgr = common.capture_region_bgr({"left": 10, "top": 20, "width": 4, "height": 3}, grabber=source)
        assert bgr.shape == (3, 4, 3)
        assert tuple(bgr[0, 0]) == (10, 20, 30)
        gray = source.grab_gray({"left": 10, "top": 20, "width": 4, "height": 3})
        assert gray.shape == (3, 4)
        assert gray.dtype == np.uint8
        assert int(gray[0, 0]) == 22, f"unexpected gray value: {gray[0, 0]}"
        assert sum(1 for e in events if e[0] == "CreateDIBSection") == 1

        # 改变尺寸在 LRU 缓存容量内保留旧 DIB，超容量时淘汰最久未用 DIB，退出时恢复 old_obj 并全部释放
        shot2 = source.grab({"left": 0, "top": 0, "right": 6, "bottom": 2})
        assert shot2.size == (6, 2)
        for extra_w in (7, 8, 9):
            shot_extra = source.grab({"left": 0, "top": 0, "width": extra_w, "height": 2})
            assert shot_extra.size == (extra_w, 2)
        assert ("DeleteObject", 101) in events

        # BitBlt 失败一次时应自动重建 DC 并重试成功
        state["fail_once"] = True
        shot3 = source.grab({"left": 0, "top": 0, "width": 6, "height": 2})
        assert shot3.size == (6, 2)

    cap.close()
    assert ("SelectObject", 22, 999) in events
    assert all(rop == 0x00CC0020 for rop in state["bitblt_rops"]), f"unexpected rops: {state['bitblt_rops']}"
    assert ("GdiFlush",) in events
    assert ("DeleteDC", 22) in events
    assert ("ReleaseDC", 0, 11) in events

    # 验证 Windows 下默认工厂与 bag_auto_stash_template 使用纯 SRCCOPY 截屏器
    bag_source = (SCRIPTS_DIR / "bag_auto_stash_template.py").read_text(encoding="utf-8")
    assert "mss.MSS(" not in bag_source, "bag_auto_stash_template.py 不得继续直接实例化 mss.MSS()"
    if sys.platform == "win32":
        with common.mss_capture_context() as default_src:
            assert isinstance(default_src, common.Win32SrcCopyCapturer)
        import bag_auto_stash_template
        matcher = bag_auto_stash_template.InterfaceMatcher({})
        try:
            screen = matcher._get_screen()
            assert isinstance(screen, common.Win32SrcCopyCapturer)
        finally:
            matcher.close()


def test_price_copy_helper_hold_ms_and_scan_codes():
    assert price_copy_helper.DEFAULT_KEY_HOLD_MS == 10
    assert price_copy_helper.normalize_hold_ms(None) == 10
    assert price_copy_helper.normalize_hold_ms("invalid") == 10
    assert price_copy_helper.normalize_hold_ms(True) == 10
    assert price_copy_helper.normalize_hold_ms(16) == 16
    assert price_copy_helper.normalize_hold_ms("16") == 16
    assert price_copy_helper.normalize_hold_ms(1) == price_copy_helper.MIN_KEY_HOLD_MS
    assert price_copy_helper.normalize_hold_ms(999) == price_copy_helper.MAX_KEY_HOLD_MS

    events = []
    sleeps = []

    class FakeUser32:
        def MapVirtualKeyW(self, vk, mode):
            return {0x11: 0x1D, 0x43: 0x2E, 0x12: 0x38}.get(vk, 0)

        def GetAsyncKeyState(self, vk):
            return 0x8000 if vk == 0x12 else 0

        def keybd_event(self, vk, scan, flags, extra):
            events.append((vk, scan, flags))

    held_default = price_copy_helper.send_copy_keys(FakeUser32(), sleep_fn=sleeps.append)
    assert held_default == 10
    assert sleeps == [0.002, 0.01]
    assert events == [
        (0x12, 0x38, 2),
        (0x11, 0x1D, 0),
        (0x43, 0x2E, 0),
        (0x43, 0x2E, 2),
        (0x11, 0x1D, 2),
    ]

    events.clear()
    sleeps.clear()
    held_retry = price_copy_helper.send_copy_keys(FakeUser32(), hold_ms=16, sleep_fn=sleeps.append)
    assert held_retry == 16
    assert sleeps == [0.002, 0.016]


def test_price_copy_helper_extended_modifier_release_flags():
    events = []

    class FakeExtendedUser32:
        def MapVirtualKeyW(self, vk, mode):
            return {
                0xA3: 0x1D,  # VK_RCONTROL
                0xA4: 0x38,  # VK_LMENU
                0xA5: 0x38,  # VK_RMENU
                0x5B: 0x5B,  # VK_LWIN
                0x5C: 0x5C,  # VK_RWIN
                0xA0: 0x2A,  # VK_LSHIFT
                0x43: 0x2E,  # VK_C
            }.get(vk, 0)

        def GetAsyncKeyState(self, vk):
            return 0x8000 if vk in (0xA3, 0xA4, 0xA5, 0x5B, 0x5C, 0xA0, 0x43) else 0

        def keybd_event(self, vk, scan, flags, extra):
            events.append((vk, scan, flags))

    released = price_copy_helper.release_conflicting_modifiers(FakeExtendedUser32())
    assert released is True
    flags_by_vk = {vk: flags for vk, _scan, flags in events}
    # 扩展键（右 Ctrl、右 Alt、左/右 Win）必须同时携带 KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP (0x0003)
    for ext_vk in (0xA3, 0xA5, 0x5B, 0x5C):
        assert flags_by_vk.get(ext_vk) == 0x0003, f"expected extended keyup 0x0003 for vk=0x{ext_vk:02X}, got {flags_by_vk.get(ext_vk)}"
    # 非扩展键（左 Shift、左 Alt、C）仅携带 KEYEVENTF_KEYUP (0x0002)
    for normal_vk in (0xA0, 0xA4, 0x43):
        assert flags_by_vk.get(normal_vk) == 0x0002, f"expected standard keyup 0x0002 for vk=0x{normal_vk:02X}, got {flags_by_vk.get(normal_vk)}"


def test_price_copy_helper_foreground_diagnostics_sanitized():
    # 1. 无前台窗口
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 0,
    )
    assert code == 23
    assert diag == {"branch": "no_foreground_window", "windowKind": "unknown"}

    # 2. 助手浮窗占据前台 -> helper_overlay，不暴露标题
    for overlay_title in ("流放助手 - 查价悬浮窗", "流放助手 - 屏幕选取", "流放助手 - 圣所路线悬浮窗"):
        code, diag = price_copy_helper.inspect_foreground_status(
            current_elevated=False,
            get_foreground_hwnd=lambda: 1001,
            get_title=lambda _hwnd, t=overlay_title: t,
            get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
        )
        assert code == 23
        assert diag == {"branch": "title_mismatch", "windowKind": "helper_overlay"}
        assert "流放助手" not in json.dumps(diag, ensure_ascii=False)

    # 3. 标题为空 -> unknown
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1002,
        get_title=lambda _hwnd: "   ",
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "title_mismatch", "windowKind": "unknown"}

    # 4. 其他外部窗口 -> other，绝不泄露窗口标题或路径
    secret_title = "绝密文档 - C:\\Users\\Alice\\secret.docx"
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1003,
        get_title=lambda _hwnd: secret_title,
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "title_mismatch", "windowKind": "other"}
    assert "Alice" not in json.dumps(diag, ensure_ascii=False)
    assert "secret" not in json.dumps(diag, ensure_ascii=False)

    # 5. 标题匹配但无 PID -> no_pid / unknown
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1004,
        get_title=lambda _hwnd: "流放之路",
        get_pid=lambda _hwnd: 0,
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "no_pid", "windowKind": "unknown"}

    # 6. POE2 进程被排除 -> poe2_process_excluded / other，不泄露进程名
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1005,
        get_title=lambda _hwnd: "流放之路",
        get_pid=lambda _hwnd: 4001,
        get_process_name=lambda _pid: "PathOfExile2_x64.exe",
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "poe2_process_excluded", "windowKind": "other"}
    assert "PathOfExile2" not in json.dumps(diag)

    # 7. 同标题其他进程（例如浏览器页面）-> process_name_mismatch / other，不泄露进程名
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1006,
        get_title=lambda _hwnd: "流放之路官网",
        get_pid=lambda _hwnd: 4002,
        get_process_name=lambda _pid: "chrome.exe",
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "process_name_mismatch", "windowKind": "other"}
    assert "chrome" not in json.dumps(diag)

    # 8. 进程名查询为空 -> process_name_empty / unknown
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=True,
        get_foreground_hwnd=lambda: 1007,
        get_title=lambda _hwnd: "流放之路",
        get_pid=lambda _hwnd: 4003,
        get_process_name=lambda _pid: "",
        check_elevated=lambda _pid: False,
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 23
    assert diag == {"branch": "process_name_empty", "windowKind": "unknown"}

    # 9. 需提权 -> 24 / elevation_required / game
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=False,
        get_foreground_hwnd=lambda: 1008,
        get_title=lambda _hwnd: "流放之路",
        get_pid=lambda _hwnd: 4004,
        get_process_name=lambda _pid: "PathOfExile_x64Tencent.exe",
        check_elevated=lambda _pid: True,
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 24
    assert diag == {"branch": "elevation_required", "windowKind": "game"}

    # 10. 正常匹配 -> 0 / matched / game
    code, diag = price_copy_helper.inspect_foreground_status(
        current_elevated=True,
        get_foreground_hwnd=lambda: 1009,
        get_title=lambda _hwnd: "流放之路",
        get_pid=lambda _hwnd: 4005,
        get_process_name=lambda _pid: "PathOfExile_x64Tencent.exe",
        check_elevated=lambda _pid: True,
        get_targets=lambda: (("流放之路",), ("PathOfExile_x64Tencent.exe",)),
    )
    assert code == 0
    assert diag == {"branch": "matched", "windowKind": "game"}
    assert set(diag.keys()) == {"branch", "windowKind"}


def main():
    test_win32_ctypes_signatures()
    test_price_copy_helper_access_denied_returns_24()
    test_price_copy_helper_hold_ms_and_scan_codes()
    test_price_copy_helper_extended_modifier_release_flags()
    test_price_copy_helper_foreground_diagnostics_sanitized()
    test_combat_vk_key_scan_rejects_unmappable()
    test_foreground_watcher_reads_title_once_per_poll()
    test_stash_pickup_mss_context_closes()
    test_win32_srccopy_capturer_excludes_captureblt_and_releases_handles()
    test_no_placeholders_or_bare_excepts_and_no_forbidden_tokens()
    test_crafting_and_map_rolling_apply_runtime_config()
    test_stash_tab_selector_temp_cleanup()
    test_parent_watchdog_triggers_on_child_parent_exit()
    test_sanctum_calibration_webp()
    print("poe_runtime_common_checks: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
