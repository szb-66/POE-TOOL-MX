#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""国服商城配方取件：按计划坐标复制、Ctrl+点击并比较原位复制文本。"""

import argparse
import ctypes
from ctypes import wintypes
import json
import math
import os
import re
import signal
import sys
import time
import traceback
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

try:
    from poe_runtime_common import (  # noqa: E402
        AdaptiveHoverController,
        get_clipboard_sequence_number,
        resolve_adaptive_profile,
        resolve_automation_timing_mode,
        wait_for_clipboard_sequence_change,
    )
except ImportError:  # pragma: no cover
    AdaptiveHoverController = None
    get_clipboard_sequence_number = lambda: None  # noqa: E731
    resolve_adaptive_profile = lambda _cfg: ("default", None)  # noqa: E731
    resolve_automation_timing_mode = lambda _cfg, default="manual": default  # noqa: E731
    wait_for_clipboard_sequence_change = None


def enable_dpi_awareness():
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            pass


enable_dpi_awareness()
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

try:
    import pyperclip
    from pynput import keyboard, mouse
    from pynput.keyboard import Key
    from pynput.mouse import Button
    DEPENDENCY_ERROR = ""
except ImportError as exc:
    pyperclip = keyboard = mouse = Key = Button = None
    DEPENDENCY_ERROR = str(exc)

GAME_WINDOW_TITLES = ("流放之路", "Path of Exile", "流亡黯道")
_game_window_titles_cache = GAME_WINDOW_TITLES
_game_window_titles_mtime_ns = None
GAME_WINDOW_PROCESS_NAMES = ("PathOfExile.exe", "PathOfExile_x64.exe", "PathOfExileSteam.exe", "PathOfExile_x64Steam.exe", "PathOfExileEGS.exe", "PathOfExile_x64EGS.exe", "PathOfExile_x64Tencent.exe", "PathOfExileTencent.exe", "PathOfExile_KG.exe", "PathOfExile_x64_KG.exe", "PathOfExile_x64KG.exe", "PathOfExile_x64Garena.exe", "PathOfExileGarena.exe", "PathOfExileTW.exe", "PathOfExile_x64TW.exe")
_game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_game_window_process_names_mtime_ns = None
TRANSFER_ATTEMPTS = 2
MODIFIER_SETTLE_SECONDS = 0.02
KEY_HOLD_SECONDS = 0.015
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01
CLIPBOARD_RESPONSE_MIN_SECONDS = 0.01
STASH_SETTLE_SECONDS = 0.01
RUNNING = True
CONTROLLER = None
FOCUS_ACTIVATION_MIN_SECONDS = 0.2
FOREGROUND_POLL_INTERVAL_SECONDS = 0.05


def apply_fixed_timing(config):
    global MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS
    global RELEASE_SETTLE_SECONDS, CLIPBOARD_RESPONSE_MIN_SECONDS, STASH_SETTLE_SECONDS
    timing = config.get("fixed_timing", {}) if isinstance(config, dict) else {}
    MODIFIER_SETTLE_SECONDS = float(timing.get("modifier_settle_ms", 20)) / 1000.0
    KEY_HOLD_SECONDS = float(timing.get("key_hold_ms", 15)) / 1000.0
    BUTTON_HOLD_SECONDS = float(timing.get("button_hold_ms", 15)) / 1000.0
    RELEASE_SETTLE_SECONDS = float(timing.get("release_settle_ms", 10)) / 1000.0
    CLIPBOARD_RESPONSE_MIN_SECONDS = float(timing.get("clipboard_confirm_ms", 10)) / 1000.0
    STASH_SETTLE_SECONDS = float(timing.get("stash_settle_ms", 10)) / 1000.0


class GameNotForegroundError(RuntimeError):
    pass


def game_window_titles():
    global _game_window_titles_cache, _game_window_titles_mtime_ns
    config_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if not config_path:
        return GAME_WINDOW_TITLES
    try:
        mtime_ns = os.stat(config_path).st_mtime_ns
        if mtime_ns != _game_window_titles_mtime_ns:
            with open(config_path, "r", encoding="utf-8") as stream:
                payload = json.load(stream)
            values = payload.get("titles") if isinstance(payload, dict) else payload
            titles = tuple(str(value).strip() for value in values) if isinstance(values, list) else ()
            if not titles or any(not title for title in titles) or len({title.casefold() for title in titles}) != len(titles):
                raise ValueError("invalid game window titles")
            _game_window_titles_cache = titles
            _game_window_titles_mtime_ns = mtime_ns
        return _game_window_titles_cache
    except Exception:
        _game_window_titles_cache = GAME_WINDOW_TITLES
        _game_window_titles_mtime_ns = None
        return GAME_WINDOW_TITLES


_EXCLUDED_POE2_WINDOW_TITLE_PATTERNS = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
_EXCLUDED_POE2_PROCESS_NAME_RE = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)


def game_window_title_priority(title):
    raw = str(title or "").strip()
    if not raw or any(pattern.search(raw) for pattern in _EXCLUDED_POE2_WINDOW_TITLE_PATTERNS):
        return -1
    folded = raw.casefold()
    return next((priority for priority, expected_title in enumerate(game_window_titles()) if expected_title.casefold() in folded), -1)


def game_window_process_names():
    global _game_window_process_names_cache, _game_window_process_names_mtime_ns
    config_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if not config_path:
        return GAME_WINDOW_PROCESS_NAMES
    try:
        mtime_ns = os.stat(config_path).st_mtime_ns
        if mtime_ns != _game_window_process_names_mtime_ns:
            with open(config_path, "r", encoding="utf-8") as stream:
                payload = json.load(stream)
            values = payload.get("processNames") if isinstance(payload, dict) else None
            process_names = tuple(str(value).strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1] for value in values) if isinstance(values, list) else ()
            if not process_names or any(not name for name in process_names) or len({name.casefold() for name in process_names}) != len(process_names):
                raise ValueError("invalid game window process names")
            _game_window_process_names_cache = process_names
            _game_window_process_names_mtime_ns = mtime_ns
        return _game_window_process_names_cache
    except Exception:
        _game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
        _game_window_process_names_mtime_ns = None
        return GAME_WINDOW_PROCESS_NAMES


def window_process_name(hwnd):
    if sys.platform != "win32" or not hwnd:
        return ""
    try:
        user32 = ctypes.windll.user32
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(0x1000, False, pid.value)
        if not handle:
            return ""
        try:
            size = wintypes.DWORD(32768)
            buffer = ctypes.create_unicode_buffer(size.value)
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return buffer.value.rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold()
        finally:
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle(handle)
    except Exception:
        return ""
    return ""


def window_matches_game(hwnd):
    if not hwnd:
        return False
    user32 = ctypes.windll.user32
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextLengthW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    length = user32.GetWindowTextLengthW(hwnd)
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, length + 1)
    title = buffer.value.strip()
    if game_window_title_priority(title) < 0:
        return False
    proc = window_process_name(hwnd)
    return bool(proc) and not _EXCLUDED_POE2_PROCESS_NAME_RE.match(proc) and proc in {name.casefold() for name in game_window_process_names()}


def emit(event, **payload):
    print("EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def stop_handler(_signum, _frame):
    global RUNNING
    RUNNING = False
    if CONTROLLER:
        CONTROLLER.release_all()


signal.signal(signal.SIGINT, stop_handler)
signal.signal(signal.SIGTERM, stop_handler)


def is_game_foreground():
    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    return window_matches_game(user32.GetForegroundWindow())


def require_game_foreground():
    if not is_game_foreground():
        raise GameNotForegroundError("游戏窗口运行中失去前台")


class InputController:
    def __init__(self, config):
        if not isinstance(config, dict):
            config = {"operation_delay_ms": config}
        try:
            delay = float(config.get("operation_delay_ms", 40))
        except (TypeError, ValueError):
            delay = 40
        if not math.isfinite(delay):
            delay = 40
        self.delay = max(0.0, delay / 1000)
        self.clipboard_timeout = CLIPBOARD_RESPONSE_MIN_SECONDS
        self.mouse = mouse.Controller()
        self.keyboard = keyboard.Controller()
        self.automation_timing_mode = resolve_automation_timing_mode(config, default="manual")
        self.environment_key, adaptive_profile = resolve_adaptive_profile(config)
        self.adaptive = None
        if self.automation_timing_mode == "auto" and AdaptiveHoverController is not None:
            fixed_cfg = config.get("fixed_timing") if isinstance(config.get("fixed_timing"), dict) else {}
            self.adaptive = AdaptiveHoverController(
                operation_delay_ms=delay,
                clipboard_confirm_ms=float(fixed_cfg.get("clipboard_confirm_ms", 10)),
                adaptive_profile=adaptive_profile,
                min_move_delay_ms=8.0,
                conservative_physical=True,
            )

    def release_all(self):
        for key in (Key.ctrl, Key.alt, Key.shift):
            try:
                self.keyboard.release(key)
            except Exception:
                pass
        try:
            self.mouse.release(Button.left)
        except Exception:
            pass

    def move(self, x, y):
        require_game_foreground()
        self.last_move_pos = (int(x), int(y))
        if sys.platform == "win32":
            if not ctypes.windll.user32.SetCursorPos(int(x), int(y)):
                return False
        else:
            self.mouse.position = (int(x), int(y))
        override = getattr(self, "_next_move_delay_seconds", None)
        if override is not None:
            self._next_move_delay_seconds = None
            wait_s = max(0.0, float(override))
        elif self.adaptive is not None:
            wait_s = self.adaptive.move_delay_seconds()
        else:
            wait_s = self.delay
        if wait_s > 0:
            time.sleep(wait_s)
        return True

    def move_with_delay(self, x, y, delay_seconds):
        self._next_move_delay_seconds = max(0.0, float(delay_seconds))
        try:
            return self.move(x, y)
        finally:
            self._next_move_delay_seconds = None

    def copy_item(self):
        require_game_foreground()
        return self._copy_item_impl()

    def copy_item_with_options(self, expected_non_empty=False, had_retry=False):
        require_game_foreground()
        return self._copy_item_impl(expected_non_empty=expected_non_empty, had_retry=had_retry)

    def _copy_item_impl(self, expected_non_empty=False, had_retry=False):
        if wait_for_clipboard_sequence_change is not None:
            before_seq = get_clipboard_sequence_number()
            if before_seq is not None:
                if self.adaptive is not None:
                    mod_s, key_s, _btn_s, rel_s = self.adaptive.physical_timing_seconds(
                        MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
                    )
                    timeout_s = self.adaptive.clipboard_timeout_seconds(
                        expected_non_empty=expected_non_empty, floor_ms=55.0, ceiling_ms=220.0
                    )
                else:
                    mod_s, key_s, rel_s = MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
                    manual_floor = 0.12 if expected_non_empty else 0.06
                    timeout_s = max(max(0.0, float(self.clipboard_timeout)), manual_floor)
                ctrl_pressed = False
                try:
                    require_game_foreground()
                    self.keyboard.press(Key.ctrl)
                    ctrl_pressed = True
                    time.sleep(mod_s)
                    require_game_foreground()
                    self.keyboard.press("c")
                    time.sleep(key_s)
                    self.keyboard.release("c")
                    time.sleep(rel_s)
                    self.keyboard.release(Key.ctrl)
                    ctrl_pressed = False
                    time.sleep(rel_s)
                finally:
                    if ctrl_pressed:
                        try:
                            self.keyboard.release(Key.ctrl)
                        except Exception:
                            pass
                copied = wait_for_clipboard_sequence_change(
                    before_seq,
                    "",
                    pyperclip,
                    get_seq_fn=get_clipboard_sequence_number,
                    timeout_seconds=timeout_s,
                    allow_unchanged_text=True,
                    is_running_fn=lambda: RUNNING,
                    is_foreground_fn=is_game_foreground,
                    adaptive_controller=self.adaptive,
                    had_retry=had_retry,
                )
                if not RUNNING:
                    return ""
                require_game_foreground()
                return str(copied or "").strip()
        try:
            pyperclip.copy("")
        except Exception:
            return ""
        require_game_foreground()
        self.keyboard.press(Key.ctrl)
        time.sleep(MODIFIER_SETTLE_SECONDS)
        require_game_foreground()
        self.keyboard.press("c")
        time.sleep(KEY_HOLD_SECONDS)
        self.keyboard.release("c")
        time.sleep(RELEASE_SETTLE_SECONDS)
        self.keyboard.release(Key.ctrl)
        time.sleep(RELEASE_SETTLE_SECONDS)
        time.sleep(self.clipboard_timeout)
        if not RUNNING:
            return ""
        try:
            require_game_foreground()
            return str(pyperclip.paste() or "").strip()
        except Exception:
            return ""

    def ctrl_click(self):
        require_game_foreground()
        if self.adaptive is not None:
            mod_s, _key_s, btn_s, rel_s = self.adaptive.physical_timing_seconds(
                MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
            )
            self.keyboard.press(Key.ctrl)
            time.sleep(mod_s)
            require_game_foreground()
            self.mouse.press(Button.left)
            time.sleep(btn_s)
            self.mouse.release(Button.left)
            time.sleep(rel_s)
            self.keyboard.release(Key.ctrl)
            time.sleep(rel_s)
            return
        self.keyboard.press(Key.ctrl)
        time.sleep(MODIFIER_SETTLE_SECONDS)
        require_game_foreground()
        self.mouse.press(Button.left)
        time.sleep(BUTTON_HOLD_SECONDS)
        self.mouse.release(Button.left)
        time.sleep(RELEASE_SETTLE_SECONDS)
        self.keyboard.release(Key.ctrl)
        time.sleep(RELEASE_SETTLE_SECONDS)


def transfer_item(controller):
    adaptive = getattr(controller, "adaptive", None)
    last_pos = getattr(controller, "last_move_pos", None)
    copy_with_opts = getattr(controller, "copy_item_with_options", None)
    before = copy_with_opts(expected_non_empty=True) if callable(copy_with_opts) else controller.copy_item()
    if not before and adaptive is not None and last_pos is not None:
        adaptive.record_anomaly("chaos-copy-miss")
        if controller.move_with_delay(last_pos[0], last_pos[1], adaptive.move_delay_seconds()):
            before = controller.copy_item_with_options(expected_non_empty=True, had_retry=True)
    if not before:
        return False, ("ITEM_MISMATCH", "目标位置没有可复制的物品")
    for attempt in range(TRANSFER_ATTEMPTS):
        if not RUNNING:
            return False, ("USER_STOPPED", "用户停止")
        controller.ctrl_click()
        settle = max(STASH_SETTLE_SECONDS, 0.06 if attempt == 0 else 0.10) if adaptive is not None else STASH_SETTLE_SECONDS
        time.sleep(settle)
        after = controller.copy_item_with_options(expected_non_empty=(attempt > 0), had_retry=(attempt > 0)) if adaptive is not None else controller.copy_item()
        if not RUNNING:
            return False, ("USER_STOPPED", "用户停止")
        if adaptive is not None:
            require_game_foreground()
        if after != before:
            return True, None
        if adaptive is not None:
            adaptive.record_anomaly("chaos-transfer-retry")
    return False, ("INVENTORY_FULL", "背包空间不足，请清空背包后继续")


def run(config):
    global CONTROLLER
    apply_fixed_timing(config)
    CONTROLLER = InputController(config)
    try:
        if not is_game_foreground():
            emit("aborted", code="GAME_NOT_FOREGROUND", reason="未找到或无法激活游戏窗口")
            return 1
        for index, expected in enumerate(config.get("items", [])):
            if not RUNNING:
                emit("aborted", code="USER_STOPPED", reason="用户停止", index=index)
                return 1
            screen = expected.get("screen", {})
            click_x, click_y = screen.get("clickX", 0), screen.get("clickY", 0)
            if not CONTROLLER.move(click_x, click_y):
                emit("aborted", code="ITEM_MISMATCH", reason="无法移动到目标物品", index=index)
                return 1
            transferred, error = transfer_item(CONTROLLER)
            if not transferred:
                emit("aborted", code=error[0], reason=error[1], index=index)
                return 2 if error[0] == "INVENTORY_FULL" else 1
            emit("item-picked", index=index, itemId=expected.get("id"), setId=expected.get("setId"))
        adaptive = getattr(CONTROLLER, "adaptive", None)
        summary = adaptive.summary(CONTROLLER.environment_key, slot_count=len(config.get("items", [])), operationType="chaos-recipe") if adaptive is not None else None
        extra_done = {"speedProfileSummary": summary} if summary else {}
        emit("completed", **extra_done)
        return 0
    except GameNotForegroundError as error:
        emit("aborted", code="GAME_NOT_FOREGROUND", reason=str(error))
        return 1
    finally:
        CONTROLLER.release_all()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    if DEPENDENCY_ERROR:
        emit("error", code="DEPENDENCY_MISSING", reason=f"Python 依赖缺失: {DEPENDENCY_ERROR}")
        return 2
    try:
        with open(args.config, "r", encoding="utf-8") as source:
            return run(json.load(source))
    except Exception as exc:
        emit("error", code="SCRIPT_ERROR", reason=str(exc))
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
