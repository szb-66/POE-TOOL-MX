"""流放助手战斗辅助：自动喝药、像素采样和一键回城。"""

import argparse
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import json
import math
import os
from pathlib import Path
import signal
import sys
import time

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    AdaptiveHoverController,
    GAME_WINDOW_PROCESS_NAMES,
    GAME_WINDOW_TITLES,
    ParentWatchdog,
    Win32SrcCopyCapturer,
    emit,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    foreground_game_client_state,
    game_window_process_names,
    game_window_title_priority,
    game_window_titles,
    get_win32_api,
    is_game_foreground,
    resolve_adaptive_profile,
    resolve_automation_timing_mode,
    vk_key_scan,
    window_matches_game,
    window_process_name,
)

_DEFAULT_IS_GAME_FOREGROUND = is_game_foreground
_DEFAULT_FOREGROUND_CLIENT_STATE = foreground_game_client_state

ensure_utf8_stdio()
enable_per_monitor_dpi_awareness()

OPERATION_DELAY_SECONDS = 0.04
KEY_HOLD_SECONDS = 0.015
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01

_SRCCOPY = 0x00CC0020
_SM_XVIRTUALSCREEN = 76
_SM_YVIRTUALSCREEN = 77
_SM_CXVIRTUALSCREEN = 78
_SM_CYVIRTUALSCREEN = 79
_INPUT_KEYBOARD = 1
_KEYEVENTF_EXTENDEDKEY = 0x0001
_KEYEVENTF_KEYUP = 0x0002
_EXTENDED_VIRTUAL_CODES = frozenset({
    0x21, 0x22, 0x23, 0x24,
    0x25, 0x26, 0x27, 0x28,
    0x2C, 0x2D, 0x2E, 0x6F, 0x90,
})
_ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32
_process_name_cache = {}
_PROCESS_NAME_CACHE_LIMIT = 64


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", _MOUSEINPUT),
        ("ki", _KEYBDINPUT),
        ("hi", _HARDWAREINPUT),
    ]


class _INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]


@contextmanager
def _high_resolution_timer():
    """在 Windows 下请求 1ms 多媒体定时器精度，降低短间隔 sleep 的 15.6ms 抖动。"""
    if sys.platform != "win32":
        yield
        return
    enabled = False
    try:
        winmm = ctypes.windll.winmm
        winmm.timeBeginPeriod.argtypes = [wintypes.UINT]
        winmm.timeBeginPeriod.restype = wintypes.UINT
        winmm.timeEndPeriod.argtypes = [wintypes.UINT]
        winmm.timeEndPeriod.restype = wintypes.UINT
        enabled = winmm.timeBeginPeriod(1) == 0
    except Exception:
        enabled = False
    try:
        yield
    finally:
        if enabled:
            try:
                ctypes.windll.winmm.timeEndPeriod(1)
            except Exception:
                pass


def apply_input_timing(config):
    global OPERATION_DELAY_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
    op_delay_ms = max(0.0, float(config.get("operation_delay_ms", 40)))
    timing = config.get("fixed_timing", {}) if isinstance(config, dict) else {}
    raw_key = max(0.0, float(timing.get("key_hold_ms", 15))) / 1000.0
    raw_btn = max(0.0, float(timing.get("button_hold_ms", 15))) / 1000.0
    raw_rel = max(0.0, float(timing.get("release_settle_ms", 10))) / 1000.0
    mode = resolve_automation_timing_mode(config, default="manual")
    if mode == "auto":
        _, adaptive_profile = resolve_adaptive_profile(config)
        adaptive = AdaptiveHoverController(
            operation_delay_ms=op_delay_ms,
            adaptive_profile=adaptive_profile,
            min_move_delay_ms=12.0,
            default_start_move_delay_ms=24.0,
            conservative_physical=True,
        )
        OPERATION_DELAY_SECONDS = adaptive.move_delay_seconds()
        # 战斗辅助无剪贴板反馈闭环，物理脉宽保持保守安全值以防 30FPS/低配机丢键
        KEY_HOLD_SECONDS = max(0.015, raw_key)
        BUTTON_HOLD_SECONDS = max(0.015, raw_btn)
        RELEASE_SETTLE_SECONDS = max(0.01, raw_rel)
    else:
        OPERATION_DELAY_SECONDS = op_delay_ms / 1000.0
        KEY_HOLD_SECONDS = raw_key
        BUTTON_HOLD_SECONDS = raw_btn
        RELEASE_SETTLE_SECONDS = raw_rel


running = True


def should_trigger(value, threshold, now_ms, last_trigger_ms, mode, recovery_ms, instant_ms):
    if value >= threshold:
        return False
    interval = instant_ms if mode == "instant" else recovery_ms
    return last_trigger_ms <= 0 or now_ms - last_trigger_ms >= max(1, interval)


class RateLimiter:
    def __init__(self, maximum, cooldown_ms):
        self.maximum = max(1, int(maximum))
        self.cooldown_ms = max(1, int(cooldown_ms))
        self.recent = []
        self.protected_until = 0

    def configure(self, maximum, cooldown_ms):
        self.maximum = max(1, int(maximum))
        self.cooldown_ms = max(1, int(cooldown_ms))

    def check(self, now_ms):
        if now_ms < self.protected_until:
            return False, "protected"
        self.recent = [stamp for stamp in self.recent if now_ms - stamp < 1000]
        if len(self.recent) >= self.maximum:
            self.protected_until = now_ms + self.cooldown_ms
            self.recent = []
            return False, "limit"
        return True, "ok"

    def record(self, now_ms):
        self.recent = [stamp for stamp in self.recent if now_ms - stamp < 1000]
        self.recent.append(now_ms)

    def allow(self, now_ms):
        allowed, reason = self.check(now_ms)
        if allowed:
            self.record(now_ms)
        return allowed, reason


def _configure_gdi_signatures():
    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.GetDC.restype = wintypes.HDC
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    user32.ReleaseDC.restype = ctypes.c_int
    user32.GetSystemMetrics.argtypes = [ctypes.c_int]
    user32.GetSystemMetrics.restype = ctypes.c_int
    gdi32.GetPixel.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
    gdi32.GetPixel.restype = ctypes.c_uint32
    gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
    gdi32.CreateCompatibleDC.restype = wintypes.HDC
    gdi32.DeleteDC.argtypes = [wintypes.HDC]
    gdi32.DeleteDC.restype = wintypes.BOOL
    gdi32.CreateDIBSection.argtypes = [
        wintypes.HDC, ctypes.POINTER(_BITMAPINFO), wintypes.UINT,
        ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD
    ]
    gdi32.CreateDIBSection.restype = wintypes.HBITMAP
    gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
    gdi32.SelectObject.restype = wintypes.HGDIOBJ
    gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
    gdi32.DeleteObject.restype = wintypes.BOOL
    gdi32.BitBlt.argtypes = [
        wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD
    ]
    gdi32.BitBlt.restype = wintypes.BOOL
    gdi32.GdiFlush.argtypes = []
    gdi32.GdiFlush.restype = wintypes.BOOL
    return user32, gdi32


def _read_pixel_gdi(point):
    if sys.platform != "win32":
        raise RuntimeError("像素采样仅支持 Windows")
    x, y = int(point.get("x", 0)), int(point.get("y", 0))
    user32, gdi32 = _configure_gdi_signatures()
    device_context = user32.GetDC(0)
    if not device_context:
        raise RuntimeError("无法获取屏幕设备上下文")
    try:
        color = gdi32.GetPixel(device_context, x, y)
        if color == 0xFFFFFFFF:
            raise RuntimeError(f"无法读取屏幕坐标 ({x}, {y})")
        return {
            "r": color & 0xFF,
            "g": (color >> 8) & 0xFF,
            "b": (color >> 16) & 0xFF
        }
    finally:
        user32.ReleaseDC(0, device_context)


class _FastPixelReader:
    """复用屏幕 DC 与 1x1 DIBSection 的高速像素读取器，避免 GetPixel 在 DWM/DirectX 下阻塞。"""

    def __init__(self):
        self.user32 = None
        self.gdi32 = None
        self.screen_dc = None
        self.mem_dc = None
        self.dib = None
        self.old_obj = None
        self.pixel_buf = None
        self._init_resources()

    def _init_resources(self):
        if sys.platform != "win32":
            return
        self.close()
        user32, gdi32 = _configure_gdi_signatures()
        screen_dc = user32.GetDC(0)
        if not screen_dc:
            return
        mem_dc = gdi32.CreateCompatibleDC(screen_dc)
        if not mem_dc:
            user32.ReleaseDC(0, screen_dc)
            return
        bmi = _BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = 1
        bmi.bmiHeader.biHeight = -1
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = 0
        bits = ctypes.c_void_p()
        dib = gdi32.CreateDIBSection(mem_dc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
        if not dib or not bits.value:
            if dib:
                gdi32.DeleteObject(dib)
            gdi32.DeleteDC(mem_dc)
            user32.ReleaseDC(0, screen_dc)
            return
        old_obj = gdi32.SelectObject(mem_dc, dib)
        self.user32 = user32
        self.gdi32 = gdi32
        self.screen_dc = screen_dc
        self.mem_dc = mem_dc
        self.dib = dib
        self.old_obj = old_obj
        self.pixel_buf = (ctypes.c_ubyte * 4).from_address(bits.value)

    def _in_virtual_screen(self, x, y):
        if not self.user32:
            return True
        vx = self.user32.GetSystemMetrics(_SM_XVIRTUALSCREEN)
        vy = self.user32.GetSystemMetrics(_SM_YVIRTUALSCREEN)
        vw = self.user32.GetSystemMetrics(_SM_CXVIRTUALSCREEN)
        vh = self.user32.GetSystemMetrics(_SM_CYVIRTUALSCREEN)
        if vw <= 0 or vh <= 0:
            return True
        return vx <= x < vx + vw and vy <= y < vy + vh

    def read(self, point):
        if sys.platform != "win32":
            raise RuntimeError("像素采样仅支持 Windows")
        x, y = int(point.get("x", 0)), int(point.get("y", 0))
        if not self._in_virtual_screen(x, y):
            raise RuntimeError(f"无法读取屏幕坐标 ({x}, {y})")
        for attempt in range(2):
            if self.mem_dc and self.screen_dc and self.pixel_buf is not None:
                if self.gdi32.BitBlt(self.mem_dc, 0, 0, 1, 1, self.screen_dc, x, y, _SRCCOPY):
                    self.gdi32.GdiFlush()
                    return {
                        "r": int(self.pixel_buf[2]),
                        "g": int(self.pixel_buf[1]),
                        "b": int(self.pixel_buf[0]),
                    }
            if attempt == 0:
                self._init_resources()
        return _read_pixel_gdi(point)

    def close(self):
        if self.gdi32 and self.mem_dc and self.old_obj:
            try:
                self.gdi32.SelectObject(self.mem_dc, self.old_obj)
            except Exception:
                pass
        if self.gdi32 and self.dib:
            try:
                self.gdi32.DeleteObject(self.dib)
            except Exception:
                pass
        if self.gdi32 and self.mem_dc:
            try:
                self.gdi32.DeleteDC(self.mem_dc)
            except Exception:
                pass
        if self.user32 and self.screen_dc:
            try:
                self.user32.ReleaseDC(0, self.screen_dc)
            except Exception:
                pass
        self.screen_dc = None
        self.mem_dc = None
        self.dib = None
        self.old_obj = None
        self.pixel_buf = None


def read_pixel(point):
    return _read_pixel_gdi(point)


_DEFAULT_READ_PIXEL = read_pixel


def key_to_virtual_code(name):
    value = str(name).strip()
    lower = value.lower()
    aliases = {
        "ctrl": 0x11, "control": 0x11, "alt": 0x12, "shift": 0x10,
        "enter": 0x0D, "return": 0x0D, "numpadenter": 0x0D,
        "esc": 0x1B, "escape": 0x1B,
        "space": 0x20, "spacebar": 0x20, "tab": 0x09,
        "backspace": 0x08, "back": 0x08,
        "pageup": 0x21, "pgup": 0x21, "prior": 0x21,
        "pagedown": 0x22, "pgdn": 0x22, "next": 0x22,
        "end": 0x23, "home": 0x24,
        "left": 0x25, "arrowleft": 0x25,
        "up": 0x26, "arrowup": 0x26,
        "right": 0x27, "arrowright": 0x27,
        "down": 0x28, "arrowdown": 0x28,
        "insert": 0x2D, "ins": 0x2D,
        "delete": 0x2E, "del": 0x2E,
        "capslock": 0x14, "numlock": 0x90, "scrolllock": 0x91,
        "pause": 0x13, "printscreen": 0x2C, "prtsc": 0x2C,
        "numpadmultiply": 0x6A, "nummult": 0x6A,
        "numpadadd": 0x6B, "numadd": 0x6B,
        "numpadsubtract": 0x6D, "numsub": 0x6D,
        "numpaddecimal": 0x6E, "numdec": 0x6E,
        "numpaddivide": 0x6F, "numdiv": 0x6F,
    }
    if lower in aliases:
        return aliases[lower]
    if lower.startswith("f") and lower[1:].isdigit():
        number = int(lower[1:])
        if 1 <= number <= 24:
            return 0x70 + number - 1
    if lower.startswith("numpad") and lower[6:].isdigit():
        number = int(lower[6:])
        if 0 <= number <= 9:
            return 0x60 + number
    if lower.startswith("num") and lower[3:].isdigit():
        number = int(lower[3:])
        if 0 <= number <= 9:
            return 0x60 + number
    if len(value) == 1:
        virtual_code = vk_key_scan(value)
        if virtual_code != -1:
            return virtual_code & 0xFF
    raise ValueError(f"不支持的按键: {name}")


def _virtual_code_to_scan_code(virtual_code):
    if sys.platform != "win32":
        return 0
    try:
        user32 = ctypes.windll.user32
        user32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        user32.MapVirtualKeyW.restype = wintypes.UINT
        return int(user32.MapVirtualKeyW(int(virtual_code), 0)) & 0xFF
    except Exception:
        return 0


def _send_native_key_event(virtual_code, scan_code, flags, extra):
    user32 = ctypes.windll.user32
    effective_scan = int(scan_code) if scan_code else _virtual_code_to_scan_code(virtual_code)
    effective_flags = int(flags)
    if int(virtual_code) in _EXTENDED_VIRTUAL_CODES:
        effective_flags |= _KEYEVENTF_EXTENDEDKEY
    try:
        user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
        user32.SendInput.restype = wintypes.UINT
        event = _INPUT(type=_INPUT_KEYBOARD)
        event.union.ki = _KEYBDINPUT(
            wVk=int(virtual_code),
            wScan=effective_scan,
            dwFlags=effective_flags,
            time=0,
            dwExtraInfo=int(extra or 0),
        )
        if user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT)) == 1:
            return
    except Exception:
        pass
    user32.keybd_event(int(virtual_code), effective_scan, effective_flags, int(extra or 0))


# 按住 Alt / Ctrl / Win 时暂缓自动战斗发键，避免与游戏内 Alt 看地、Ctrl 快捷操作或全局/系统组合键冲突；
# 不拦截 Shift，避免按住 Shift 原地攻击时影响自动喝药和循环。
BLOCKING_MODIFIER_VIRTUAL_CODES = (
    0x12, 0xA4, 0xA5,
    0x11, 0xA2, 0xA3,
    0x5B, 0x5C,
)


def is_blocking_modifier_pressed(key_state_reader=None):
    if key_state_reader is None:
        if sys.platform != "win32":
            return False
        user32 = ctypes.windll.user32
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        read_state = user32.GetAsyncKeyState
    else:
        read_state = key_state_reader
    try:
        return any(bool(read_state(vk) & 0x8000) for vk in BLOCKING_MODIFIER_VIRTUAL_CODES)
    except Exception:
        return False


def send_sequence(keys, foreground_check=None, key_event_sender=None, modifier_check=None, abort_state=None):
    check_foreground = foreground_check or is_game_foreground
    send_key_event = key_event_sender or _send_native_key_event
    check_modifier = modifier_check or is_blocking_modifier_pressed
    sent_count = 0
    for name in keys:
        if not check_foreground():
            if isinstance(abort_state, dict):
                abort_state["reason"] = "focus"
            break
        if check_modifier():
            if isinstance(abort_state, dict):
                abort_state["reason"] = "modifier"
            break
        virtual_code = key_to_virtual_code(name)
        scan_code = _virtual_code_to_scan_code(virtual_code)
        send_key_event(virtual_code, scan_code, 0, 0)
        time.sleep(KEY_HOLD_SECONDS)
        send_key_event(virtual_code, scan_code, _KEYEVENTF_KEYUP, 0)
        time.sleep(RELEASE_SETTLE_SECONDS)
        sent_count += 1
    return sent_count


def click_point(point, foreground_check=None, cursor_setter=None, mouse_event_sender=None):
    check_foreground = foreground_check or is_game_foreground
    user32 = None if cursor_setter and mouse_event_sender else ctypes.windll.user32
    set_cursor = cursor_setter or user32.SetCursorPos
    send_mouse_event = mouse_event_sender or user32.mouse_event
    if not check_foreground():
        return False
    set_cursor(int(point.get("x", 0)), int(point.get("y", 0)))
    time.sleep(OPERATION_DELAY_SECONDS)
    if not check_foreground():
        return False
    send_mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(BUTTON_HOLD_SECONDS)
    send_mouse_event(0x0004, 0, 0, 0, 0)
    time.sleep(RELEASE_SETTLE_SECONDS)
    return True


def stop_running(_signum=None, _frame=None):
    global running
    running = False


class RuntimeConfig:
    def __init__(self, path, initial):
        self.path = path
        self.cached = initial
        self.mtime_ns = None
        self.size = None
        self.revision = self._extract_revision(initial)
        if path:
            try:
                stat_result = os.stat(path)
                self.mtime_ns = stat_result.st_mtime_ns
                self.size = stat_result.st_size
            except OSError:
                pass

    @staticmethod
    def _extract_revision(data):
        if not isinstance(data, dict):
            return None
        raw = data.get("_revision")
        try:
            return int(raw) if raw is not None else None
        except (TypeError, ValueError):
            return None

    def load(self):
        if not self.path:
            return self.cached
        try:
            stat_result = os.stat(self.path)
            mtime_ns = stat_result.st_mtime_ns
            size = stat_result.st_size
            if mtime_ns == self.mtime_ns and size == self.size:
                return self.cached
            candidate = load_config(self.path)
            if not isinstance(candidate, dict):
                raise ValueError("invalid combat runtime config")
            if not (
                isinstance(candidate.get("potion"), dict)
                or isinstance(candidate.get("autoFlask"), dict)
                or isinstance(candidate.get("loop"), dict)
            ):
                raise ValueError("invalid combat runtime config")
            candidate_revision = self._extract_revision(candidate)
            if (
                self.revision is not None
                and candidate_revision is not None
                and candidate_revision < self.revision
            ):
                self.mtime_ns = mtime_ns
                self.size = size
                return self.cached
            self.cached = candidate
            self.mtime_ns = mtime_ns
            self.size = size
            if candidate_revision is not None:
                self.revision = candidate_revision
        except Exception:
            return self.cached
        return self.cached


def _sleep_remaining(loop_started, interval_ms):
    remaining = (loop_started + interval_ms / 1000.0) - time.monotonic()
    if remaining > 0:
        time.sleep(remaining)


# --- 药剂进度条视觉自动喝药（5 槽归一化几何、暖黄检测、HUD 守卫、聊天防误触、A/B 编组轮换与空按退避） ---

POE_HUD_REFERENCE_HEIGHT = 1080.0
MIN_GAME_CLIENT_WIDTH = 640
MIN_GAME_CLIENT_HEIGHT = 360
FLASK_SLOT_COUNT = 5
FLASK_BAR_MIN_HEIGHT = 3.0
FLASK_BAR_MAX_HEIGHT = 16.0
FLASK_SLOT_MIN_WIDTH = 14.0
FLASK_SLOT_MAX_WIDTH = 65.0
FLASK_SLOT_START_RATIOS = (0.0, 0.2135, 0.427, 0.6405, 0.854)
FLASK_SLOT_WIDTH_RATIO = 0.146
FLASK_CORE_X_RANGE = (0.02, 0.20)
FLASK_BAR_DEFAULTS = {
    "cn": {
        "barLeft": 313.0,
        "barWidth": 217.0,
        "barTopFromBottom": 9.2,
        "barBottomFromBottom": 3.0,
    },
    "international": {
        "barLeft": 255.0,
        "barWidth": 217.0,
        "barTopFromBottom": 9.2,
        "barBottomFromBottom": 3.0,
    },
}

_CHAT_TYPING_VKS = tuple(
    [0x08, 0x20]
    + list(range(0x30, 0x3A))
    + list(range(0x41, 0x5B))
    + list(range(0xBA, 0xC1))
    + list(range(0xDB, 0xE0))
)


def _normalize_flask_slot_rect(raw):
    if not isinstance(raw, dict):
        return None
    try:
        left = float(raw.get("left"))
        width = float(raw.get("width"))
        top_from_bottom = float(raw.get("topFromBottom"))
        bottom_from_bottom = float(raw.get("bottomFromBottom"))
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in (left, width, top_from_bottom, bottom_from_bottom)):
        return None
    if left < 40.0 or left > 1400.0:
        return None
    if width < FLASK_SLOT_MIN_WIDTH or width > FLASK_SLOT_MAX_WIDTH:
        return None
    if bottom_from_bottom < 0.0 or bottom_from_bottom > 220.0:
        return None
    height = top_from_bottom - bottom_from_bottom
    if height < FLASK_BAR_MIN_HEIGHT or height > FLASK_BAR_MAX_HEIGHT or top_from_bottom > 260.0:
        return None
    return {
        "left": round(left, 2),
        "width": round(width, 2),
        "topFromBottom": round(top_from_bottom, 2),
        "bottomFromBottom": round(bottom_from_bottom, 2),
    }


def normalize_flask_bar_calibration(raw):
    if not isinstance(raw, dict):
        return None

    raw_slot_rects = raw.get("slotRects")
    normalized_slot_rects = None
    has_any_slot_override = False
    if raw_slot_rects is not None:
        if not isinstance(raw_slot_rects, list) or len(raw_slot_rects) != FLASK_SLOT_COUNT:
            return None
        normalized_slot_rects = []
        for entry in raw_slot_rects:
            if entry is None:
                normalized_slot_rects.append(None)
            else:
                norm_slot = _normalize_flask_slot_rect(entry)
                if norm_slot is None:
                    return None
                normalized_slot_rects.append(norm_slot)
                has_any_slot_override = True

    all_slots_present = bool(has_any_slot_override and all(s is not None for s in normalized_slot_rects))
    if all_slots_present:
        bar_left = min(s["left"] for s in normalized_slot_rects)
        bar_width = max(s["left"] + s["width"] for s in normalized_slot_rects) - bar_left
        bar_top = max(s["topFromBottom"] for s in normalized_slot_rects)
        bar_bottom = min(s["bottomFromBottom"] for s in normalized_slot_rects)
    else:
        try:
            bar_left = float(raw.get("barLeft"))
            bar_width = float(raw.get("barWidth"))
            bar_top = float(raw.get("barTopFromBottom"))
            bar_bottom = float(raw.get("barBottomFromBottom"))
        except (TypeError, ValueError):
            return None
        if not all(math.isfinite(v) for v in (bar_left, bar_width, bar_top, bar_bottom)):
            return None
        bar_height = bar_top - bar_bottom
        if bar_height < FLASK_BAR_MIN_HEIGHT or bar_height > FLASK_BAR_MAX_HEIGHT or bar_top > 260.0:
            return None

    if bar_left < 40.0 or bar_left > 1200.0:
        return None
    if all_slots_present:
        if bar_width < 120.0 or bar_width > 360.0:
            return None
        env_height = bar_top - bar_bottom
        if env_height < FLASK_BAR_MIN_HEIGHT or env_height > 40.0 or bar_bottom < 0.0 or bar_bottom > 220.0 or bar_top > 260.0:
            return None
    else:
        if bar_width < 150.0 or bar_width > 320.0:
            return None
        if bar_bottom < 0.0 or bar_bottom > 220.0:
            return None

    if has_any_slot_override and not all_slots_present:
        resolved = []
        for idx, entry in enumerate(normalized_slot_rects):
            if entry is not None:
                resolved.append(entry)
            else:
                resolved.append({
                    "left": round(bar_left + bar_width * FLASK_SLOT_START_RATIOS[idx], 2),
                    "width": round(bar_width * FLASK_SLOT_WIDTH_RATIO, 2),
                    "topFromBottom": round(bar_top, 2),
                    "bottomFromBottom": round(bar_bottom, 2),
                })
        bar_left = min(s["left"] for s in resolved)
        bar_width = max(s["left"] + s["width"] for s in resolved) - bar_left
        bar_top = max(s["topFromBottom"] for s in resolved)
        bar_bottom = min(s["bottomFromBottom"] for s in resolved)

    result = {
        "barLeft": round(bar_left, 2),
        "barWidth": round(bar_width, 2),
        "barTopFromBottom": round(bar_top, 2),
        "barBottomFromBottom": round(bar_bottom, 2),
    }
    if has_any_slot_override:
        result["slotRects"] = normalized_slot_rects
    return result


def _round_js(value):
    return int(math.floor(float(value) + 0.5))


def _clamp_box(left, top, right, bottom, client_left, client_top, client_right, client_bottom):
    l_val = max(client_left, min(client_right - 1, _round_js(left)))
    t_val = max(client_top, min(client_bottom - 1, _round_js(top)))
    r_val = max(l_val + 1, min(client_right, _round_js(right)))
    b_val = max(t_val + 1, min(client_bottom, _round_js(bottom)))
    return l_val, t_val, r_val, b_val


def _resolve_auto_flask_calibration(auto_flask_cfg, server_id="cn"):
    if not isinstance(auto_flask_cfg, dict):
        return None
    by_server = auto_flask_cfg.get("calibrationsByServer")
    if isinstance(by_server, dict):
        server_key = "international" if str(server_id or "").strip().lower() == "international" else "cn"
        return by_server.get(server_key)
    return auto_flask_cfg.get("calibration")


def compute_flask_bar_layout(client_bounds, server_id="cn", calibration=None):
    if not isinstance(client_bounds, dict):
        return None
    try:
        c_left = int(round(float(client_bounds.get("left", client_bounds.get("x", 0)))))
        c_top = int(round(float(client_bounds.get("top", client_bounds.get("y", 0)))))
        if "right" in client_bounds:
            c_right = int(round(float(client_bounds["right"])))
        else:
            c_right = c_left + int(round(float(client_bounds.get("width", 0))))
        if "bottom" in client_bounds:
            c_bottom = int(round(float(client_bounds["bottom"])))
        else:
            c_bottom = c_top + int(round(float(client_bounds.get("height", 0))))
    except (TypeError, ValueError):
        return None
    c_width = c_right - c_left
    c_height = c_bottom - c_top
    if c_width < MIN_GAME_CLIENT_WIDTH or c_height < MIN_GAME_CLIENT_HEIGHT:
        return None

    scale = c_height / POE_HUD_REFERENCE_HEIGHT
    server_key = "international" if str(server_id or "").strip().lower() == "international" else "cn"
    custom = normalize_flask_bar_calibration(calibration)
    active = custom or FLASK_BAR_DEFAULTS[server_key]
    slot_overrides = custom.get("slotRects") if isinstance(custom, dict) else None
    has_slot_overrides = bool(slot_overrides and any(s is not None for s in slot_overrides))

    base_bar_l, base_bar_t, base_bar_r, base_bar_b = _clamp_box(
        c_left + active["barLeft"] * scale,
        c_bottom - active["barTopFromBottom"] * scale,
        c_left + (active["barLeft"] + active["barWidth"]) * scale,
        c_bottom - active["barBottomFromBottom"] * scale,
        c_left, c_top, c_right, c_bottom,
    )
    base_bar_w = max(1, base_bar_r - base_bar_l)

    core_start, core_end = FLASK_CORE_X_RANGE
    abs_slot_boxes = []
    abs_core_boxes = []
    for idx, start_ratio in enumerate(FLASK_SLOT_START_RATIOS):
        override = slot_overrides[idx] if has_slot_overrides else None
        if override is not None:
            sl_abs, st_abs, sr_abs, sb_abs = _clamp_box(
                c_left + override["left"] * scale,
                c_bottom - override["topFromBottom"] * scale,
                c_left + (override["left"] + override["width"]) * scale,
                c_bottom - override["bottomFromBottom"] * scale,
                c_left, c_top, c_right, c_bottom,
            )
        else:
            sl_abs, st_abs, sr_abs, sb_abs = _clamp_box(
                base_bar_l + base_bar_w * start_ratio,
                base_bar_t,
                base_bar_l + base_bar_w * (start_ratio + FLASK_SLOT_WIDTH_RATIO),
                base_bar_b,
                c_left, c_top, c_right, c_bottom,
            )
        abs_slot_boxes.append((sl_abs, st_abs, sr_abs, sb_abs))

        sw_abs = max(1, sr_abs - sl_abs)
        cl_abs, ct_abs, cr_abs, cb_abs = _clamp_box(
            sl_abs + sw_abs * core_start,
            st_abs,
            sl_abs + sw_abs * core_end,
            sb_abs,
            c_left, c_top, c_right, c_bottom,
        )
        abs_core_boxes.append((cl_abs, ct_abs, cr_abs, cb_abs))

    if has_slot_overrides:
        bar_l, bar_t, bar_r, bar_b = _clamp_box(
            min(b[0] for b in abs_slot_boxes),
            min(b[1] for b in abs_slot_boxes),
            max(b[2] for b in abs_slot_boxes),
            max(b[3] for b in abs_slot_boxes),
            c_left, c_top, c_right, c_bottom,
        )
    else:
        bar_l, bar_t, bar_r, bar_b = base_bar_l, base_bar_t, base_bar_r, base_bar_b

    ref_band_h = max(12, _round_js(22.0 * scale))
    ref_gap = max(2, _round_js(3.0 * scale))
    cap_l, cap_t, cap_r, cap_b = _clamp_box(
        bar_l,
        bar_t - ref_band_h,
        bar_r,
        min(c_bottom, bar_b + max(3, _round_js(5.0 * scale))),
        c_left, c_top, c_right, c_bottom,
    )
    cap_w = max(1, cap_r - cap_l)
    cap_h = max(1, cap_b - cap_t)

    ref_rel_b = max(4, min(cap_h, (bar_t - ref_gap) - cap_t))
    hud_ref_box = (0, 0, cap_w, ref_rel_b)

    slot_boxes = []
    core_boxes = []
    for (sl_abs, st_abs, sr_abs, sb_abs), (cl_abs, ct_abs, cr_abs, cb_abs) in zip(abs_slot_boxes, abs_core_boxes):
        sl = max(0, min(cap_w - 1, sl_abs - cap_l))
        sr = max(sl + 1, min(cap_w, sr_abs - cap_l))
        st = max(0, min(cap_h - 1, st_abs - cap_t))
        sb = max(st + 1, min(cap_h, sb_abs - cap_t))
        slot_boxes.append((sl, st, sr, sb))

        cl = max(sl, min(sr - 1, cl_abs - cap_l))
        cr = max(cl + 1, min(sr, cr_abs - cap_l))
        ct = max(st, min(sb - 1, ct_abs - cap_t))
        cb = max(ct + 1, min(sb, cb_abs - cap_t))
        core_boxes.append((cl, ct, cr, cb))

    return {
        "server_id": server_key,
        "scale": scale,
        "capture_region": {
            "left": cap_l,
            "top": cap_t,
            "right": cap_r,
            "bottom": cap_b,
            "width": cap_w,
            "height": cap_h,
        },
        "hud_ref_box": hud_ref_box,
        "slot_boxes": slot_boxes,
        "core_boxes": core_boxes,
    }


def detect_warm_yellow_bar(bgr_patch, scale=1.0):
    """检测药剂槽最左侧末端触发区是否存在暖黄高亮持续进度条（兼容 #F9D799、跨 1080p/2K/4K 与轻微盒高留白）。"""
    import numpy as np

    if bgr_patch is None or getattr(bgr_patch, "size", 0) == 0:
        return False, {"pixel_ratio": 0.0, "max_run_ratio": 0.0, "max_run_cols": 0, "connected_rows": 0}
    if bgr_patch.ndim != 3 or bgr_patch.shape[2] < 3:
        return False, {"pixel_ratio": 0.0, "max_run_ratio": 0.0, "max_run_cols": 0, "connected_rows": 0}

    b = bgr_patch[:, :, 0].astype(np.int16)
    g = bgr_patch[:, :, 1].astype(np.int16)
    r = bgr_patch[:, :, 2].astype(np.int16)

    # 暖黄高亮判定（覆盖 #F9D799 RGB(249,215,153) 与抗锯齿/压缩容差）：
    # - 高亮度暖黄 R>=165, G>=135, B in [55, 215]
    # - 严格单调 R > G > B 且 R - B >= 45（排除白色数字与灰色高光）
    # - 色相角落在暖金/米黄区间：R - G <= 68 且 2*(G - B) >= (R - G)（排除纯红与偏绿）
    mask = (
        (r >= 165)
        & (g >= 135)
        & (b >= 55)
        & (b <= 215)
        & (r > g)
        & (g > b)
        & ((r - b) >= 45)
        & ((r - g) <= 68)
        & (((g - b) * 2) >= (r - g))
    )

    h, w = mask.shape[:2]
    eff_scale = max(0.5, float(scale or 1.0))
    # 垂直连续暖黄像素数：1080p 需 >=2 行，2K >=3 行，4K >=4 行；整块较矮时按 45% 高度合理钳制
    raw_min_col_rows = max(2, _round_js(2.0 * eff_scale))
    height_cap_rows = max(1, int(math.ceil(h * 0.45))) if h >= 3 else max(1, h)
    min_col_rows = min(h, min(raw_min_col_rows, max(2, height_cap_rows))) if h >= 2 else 1

    # 末端最长连续命中列阈值：1080p 需 >=2 列（剩 <=1px 触发），4K 需 >=4 列（剩 <=3px 触发）
    min_active_cols = min(w, max(2, _round_js(1.8 * eff_scale))) if w >= 2 else 1

    pixel_ratio = float(mask.mean())

    # 计算每列的最长纵向连续暖黄行数（抗上下额外留白）
    col_best_run = np.zeros(w, dtype=np.int16)
    col_cur_run = np.zeros(w, dtype=np.int16)
    for y in range(h):
        row_mask = mask[y]
        col_cur_run = np.where(row_mask, col_cur_run + 1, 0)
        col_best_run = np.maximum(col_best_run, col_cur_run)

    col_hits = col_best_run >= min_col_rows
    max_run = 0
    best_start = 0
    best_end = 0
    cur_run = 0
    cur_start = 0
    for idx, hit in enumerate(col_hits):
        if bool(hit):
            if cur_run == 0:
                cur_start = idx
            cur_run += 1
            if cur_run > max_run:
                max_run = cur_run
                best_start = cur_start
                best_end = idx + 1
        else:
            cur_run = 0

    # 二维连通性抗噪校验：在最长命中列段内，必须存在至少 min_col_rows 个纵向连续行各自满足横向命中 >= min_active_cols
    connected_rows = 0
    if max_run >= min_active_cols and best_end > best_start:
        sub_mask = mask[:, best_start:best_end]
        cur_conn = 0
        for y in range(h):
            row = sub_mask[y]
            row_best = 0
            row_cur = 0
            for val in row:
                if bool(val):
                    row_cur += 1
                    if row_cur > row_best:
                        row_best = row_cur
                else:
                    row_cur = 0
            if row_best >= min_active_cols:
                cur_conn += 1
                if cur_conn > connected_rows:
                    connected_rows = cur_conn
            else:
                cur_conn = 0

    max_run_ratio = float(max_run) / float(max(1, w))
    active = bool(max_run >= min_active_cols and connected_rows >= min_col_rows)
    return active, {
        "pixel_ratio": pixel_ratio,
        "max_run_ratio": max_run_ratio,
        "max_run_cols": int(max_run),
        "connected_rows": int(connected_rows),
        "min_active_cols": int(min_active_cols),
        "min_col_rows": int(min_col_rows),
    }


def is_flask_hud_visible(bgr_roi, layout, slot_actives=None):
    """HUD 存在性守卫：过滤纯黑加载屏、ESC 压暗遮罩与全屏天赋树/舆图，防止误判“5 瓶全灭”。"""
    import numpy as np

    if slot_actives and any(bool(flag) for flag in slot_actives):
        return True
    if bgr_roi is None or getattr(bgr_roi, "size", 0) == 0 or not isinstance(layout, dict):
        return False
    h, w = bgr_roi.shape[:2]
    if h < 8 or w < 20:
        return False

    rx0, ry0, rx1, ry1 = layout.get("hud_ref_box", (0, 0, w, max(4, h // 2)))
    rx0, ry0 = max(0, min(w - 1, rx0)), max(0, min(h - 1, ry0))
    rx1, ry1 = max(rx0 + 1, min(w, rx1)), max(ry0 + 1, min(h, ry1))
    ref_patch = bgr_roi[ry0:ry1, rx0:rx1]
    if ref_patch.size == 0:
        return False

    ref_gray = (
        0.114 * ref_patch[:, :, 0].astype(np.float32)
        + 0.587 * ref_patch[:, :, 1].astype(np.float32)
        + 0.299 * ref_patch[:, :, 2].astype(np.float32)
    )
    ref_p5 = float(np.percentile(ref_gray, 5))
    ref_p95 = float(np.percentile(ref_gray, 95))
    ref_std = float(ref_gray.std())
    if ref_p95 < 62.0 or (ref_p95 - ref_p5) < 28.0 or ref_std < 16.0:
        return False

    # 校验底部 5 槽处于正常暗槽态且与上方金属底座/键位数字存在明显结构反差
    trough_samples = []
    for sx0, sy0, sx1, sy1 in layout.get("slot_boxes", []):
        sx0, sy0 = max(0, min(w - 1, sx0)), max(0, min(h - 1, sy0))
        sx1, sy1 = max(sx0 + 1, min(w, sx1)), max(sy0 + 1, min(h, sy1))
        patch = bgr_roi[sy0:sy1, sx0:sx1]
        if patch.size > 0:
            gray = (
                0.114 * patch[:, :, 0].astype(np.float32)
                + 0.587 * patch[:, :, 1].astype(np.float32)
                + 0.299 * patch[:, :, 2].astype(np.float32)
            )
            trough_samples.append(gray.reshape(-1))
    if not trough_samples:
        return False
    trough_all = np.concatenate(trough_samples)
    trough_p50 = float(np.percentile(trough_all, 50))
    if trough_p50 > 90.0:
        return False
    if (ref_p95 - trough_p50) < 26.0:
        return False
    return True


def inspect_flask_bar_frame(bgr_roi, layout):
    """单帧解析 5 槽黄色进度条激活态及 HUD 可见性。"""
    if bgr_roi is None or not isinstance(layout, dict):
        return False, [False] * FLASK_SLOT_COUNT
    h, w = bgr_roi.shape[:2]
    scale = float(layout.get("scale", 1.0) or 1.0)
    actives = []
    for cx0, cy0, cx1, cy1 in layout.get("core_boxes", []):
        cx0 = max(0, min(w - 1, cx0))
        cy0 = max(0, min(h - 1, cy0))
        cx1 = max(cx0 + 1, min(w, cx1))
        cy1 = max(cy0 + 1, min(h, cy1))
        active, _metrics = detect_warm_yellow_bar(bgr_roi[cy0:cy1, cx0:cx1], scale=scale)
        actives.append(active)
    while len(actives) < FLASK_SLOT_COUNT:
        actives.append(False)
    visible = is_flask_hud_visible(bgr_roi, layout, slot_actives=actives)
    return visible, actives[:FLASK_SLOT_COUNT]


class ChatInputGuard:
    """聊天框打字防误触守卫：Enter 边沿切换，Esc/鼠标点击/失焦/超时自动自恢复，杜绝永久锁死。"""

    def __init__(self, *, idle_timeout_ms=3500, max_duration_ms=15000):
        self.idle_timeout_ms = max(500, int(idle_timeout_ms))
        self.max_duration_ms = max(self.idle_timeout_ms, int(max_duration_ms))
        self.chat_active = False
        self.entered_ms = 0
        self.last_activity_ms = 0
        self._prev_enter_down = False
        self._prev_esc_down = False

    def reset(self):
        self.chat_active = False
        self.entered_ms = 0
        self.last_activity_ms = 0
        self._prev_enter_down = False
        self._prev_esc_down = False

    @staticmethod
    def _default_key_reader():
        if sys.platform != "win32":
            return None
        user32 = ctypes.windll.user32
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        return user32.GetAsyncKeyState

    def update(self, now_ms, *, focused=True, paused=False, key_state_reader=None):
        if not focused or paused:
            self.reset()
            return False

        reader = key_state_reader if key_state_reader is not None else self._default_key_reader()
        if reader is None:
            return self.chat_active

        try:
            enter_down = bool(reader(0x0D) & 0x8000)
            esc_down = bool(reader(0x1B) & 0x8000)
            mouse_clicked = bool((reader(0x01) & 0x8000) or (reader(0x02) & 0x8000))
        except Exception:
            return self.chat_active

        enter_edge = enter_down and not self._prev_enter_down
        esc_edge = esc_down and not self._prev_esc_down
        self._prev_enter_down = enter_down
        self._prev_esc_down = esc_down

        if enter_edge:
            if self.chat_active:
                self.chat_active = False
                self.entered_ms = 0
                self.last_activity_ms = 0
            else:
                self.chat_active = True
                self.entered_ms = now_ms
                self.last_activity_ms = now_ms
            return self.chat_active

        if not self.chat_active:
            return False

        if esc_edge or mouse_clicked:
            self.chat_active = False
            self.entered_ms = 0
            self.last_activity_ms = 0
            return False

        try:
            if any(bool(reader(vk) & 0x8000) for vk in _CHAT_TYPING_VKS):
                self.last_activity_ms = now_ms
        except Exception:
            pass

        if (now_ms - self.last_activity_ms >= self.idle_timeout_ms) or (
            now_ms - self.entered_ms >= self.max_duration_ms
        ):
            self.chat_active = False
            self.entered_ms = 0
            self.last_activity_ms = 0
            return False

        return True


class _AutoFlaskSlotState:
    def __init__(self):
        self.inactive_frames = 0
        self.last_trigger_ms = 0
        self.pending_verify_deadline = 0
        self.consecutive_unverified = 0
        self.backoff_active = False


class AutoFlaskController:
    """5 槽视觉自动喝药状态机：连续帧消失防抖、A/B 编组无缝轮换、组内防连发与充能耗尽退避。"""

    def __init__(
        self,
        *,
        debounce_frames=2,
        base_cooldown_ms=800,
        backoff_cooldown_ms=2000,
        verify_window_ms=1000,
        unverified_threshold=2,
        group_guard_ms=700,
    ):
        self.debounce_frames = max(1, int(debounce_frames))
        self.base_cooldown_ms = max(100, int(base_cooldown_ms))
        self.backoff_cooldown_ms = max(self.base_cooldown_ms, int(backoff_cooldown_ms))
        self.verify_window_ms = max(200, int(verify_window_ms))
        self.unverified_threshold = max(1, int(unverified_threshold))
        self.group_guard_ms = max(100, int(group_guard_ms))
        self.slots = [_AutoFlaskSlotState() for _ in range(FLASK_SLOT_COUNT)]
        self.group_cursor = {"A": 0, "B": 0}
        self.group_last_trigger_ms = {"A": 0, "B": 0}

    def reset_debounce(self):
        for state in self.slots:
            state.inactive_frames = 0

    def _effective_cooldown_ms(self, state):
        return self.backoff_cooldown_ms if state.backoff_active else self.base_cooldown_ms

    def _slot_ready(self, state, now_ms):
        if state.last_trigger_ms <= 0:
            return True
        return (now_ms - state.last_trigger_ms) >= self._effective_cooldown_ms(state)

    def _normalize_slots(self, slot_configs):
        normalized = []
        raw_list = slot_configs if isinstance(slot_configs, list) else []
        by_index = {}
        for pos, item in enumerate(raw_list):
            if not isinstance(item, dict):
                continue
            try:
                idx = int(item.get("index", pos))
            except (TypeError, ValueError):
                idx = pos
            if 0 <= idx < FLASK_SLOT_COUNT and idx not in by_index:
                by_index[idx] = item
        for idx in range(FLASK_SLOT_COUNT):
            item = by_index.get(idx) or {}
            group = item.get("group", "independent")
            if group not in ("A", "B"):
                group = "independent"
            normalized.append({
                "index": idx,
                "enabled": bool(item.get("enabled", False)),
                "key": str(item.get("key", "")).strip(),
                "group": group,
            })
        return normalized

    def evaluate(self, slot_configs, slot_actives, now_ms):
        configs = self._normalize_slots(slot_configs)
        actives = [bool(slot_actives[i]) if i < len(slot_actives) else False for i in range(FLASK_SLOT_COUNT)]

        # 1. 更新每个槽位的观察态、消失帧计数与空按验证结果
        for idx in range(FLASK_SLOT_COUNT):
            state = self.slots[idx]
            if actives[idx]:
                state.inactive_frames = 0
                state.pending_verify_deadline = 0
                state.consecutive_unverified = 0
                state.backoff_active = False
            else:
                state.inactive_frames += 1
                if state.pending_verify_deadline > 0 and now_ms >= state.pending_verify_deadline:
                    state.pending_verify_deadline = 0
                    state.consecutive_unverified += 1
                    if state.consecutive_unverified >= self.unverified_threshold:
                        state.backoff_active = True

        triggers = []

        # 2. 独立续杯槽位：独立判定，互不干扰
        for cfg in configs:
            if not cfg["enabled"] or not cfg["key"] or cfg["group"] != "independent":
                continue
            idx = cfg["index"]
            state = self.slots[idx]
            if state.inactive_frames < self.debounce_frames:
                continue
            if not self._slot_ready(state, now_ms):
                continue
            triggers.append((idx, cfg["key"], "independent"))

        # 3. A/B 编组轮换：组内任一已启用槽位活跃或未确认消失、或仍在组保护窗内，均不触发；
        #    仅当整组均已确认消失且组保护窗已过，按游标顺次挑选下一个可用槽位触发 1 瓶。
        for group_name in ("A", "B"):
            members = [c for c in configs if c["enabled"] and c["key"] and c["group"] == group_name]
            if not members:
                continue
            last_group_ms = self.group_last_trigger_ms[group_name]
            if last_group_ms > 0 and (now_ms - last_group_ms) < self.group_guard_ms:
                continue
            if any(actives[m["index"]] or self.slots[m["index"]].inactive_frames < self.debounce_frames for m in members):
                continue
            count = len(members)
            cursor = self.group_cursor[group_name] % count
            for offset in range(count):
                member = members[(cursor + offset) % count]
                idx = member["index"]
                if self._slot_ready(self.slots[idx], now_ms):
                    triggers.append((idx, member["key"], group_name))
                    break

        return triggers

    def record_triggered(self, slot_index, group_name, triggered_ms, slot_configs=None):
        if not (0 <= slot_index < FLASK_SLOT_COUNT):
            return
        state = self.slots[slot_index]
        # 若上一次触发尚在等待黄条验证期内就再次触发（例如冷却 800ms < 验证窗 1000ms 且一直未亮），
        # 结算上一次为空按未验证，确保连续 2 次空按后可靠进入 2000ms 退避。
        if state.pending_verify_deadline > 0:
            state.consecutive_unverified += 1
            if state.consecutive_unverified >= self.unverified_threshold:
                state.backoff_active = True
        state.last_trigger_ms = triggered_ms
        state.pending_verify_deadline = triggered_ms + self.verify_window_ms
        state.inactive_frames = 0

        if group_name in ("A", "B"):
            self.group_last_trigger_ms[group_name] = triggered_ms
            if slot_configs is not None:
                configs = self._normalize_slots(slot_configs)
                members = [c for c in configs if c["enabled"] and c["key"] and c["group"] == group_name]
                if members:
                    member_indices = [m["index"] for m in members]
                    if slot_index in member_indices:
                        pos = member_indices.index(slot_index)
                        self.group_cursor[group_name] = (pos + 1) % len(members)
                    else:
                        self.group_cursor[group_name] = (self.group_cursor[group_name] + 1) % len(members)
            else:
                self.group_cursor[group_name] = self.group_cursor[group_name] + 1


def _create_flask_capturer():
    if sys.platform != "win32":
        return None
    return Win32SrcCopyCapturer()


def _has_enabled_auto_flask(config):
    auto_flask = config.get("autoFlask") if isinstance(config, dict) else None
    if not isinstance(auto_flask, dict):
        return False
    slots = auto_flask.get("slots")
    if not isinstance(slots, list):
        return False
    return any(bool(s.get("enabled")) and str(s.get("key", "")).strip() for s in slots if isinstance(s, dict))


def _resolve_foreground_state():
    """读取前台游戏状态与物理客户区矩形，同时兼容旧单测仅 monkeypatch is_game_foreground。"""
    if is_game_foreground is not _DEFAULT_IS_GAME_FOREGROUND and foreground_game_client_state is _DEFAULT_FOREGROUND_CLIENT_STATE:
        return bool(is_game_foreground()), None
    matched, _title, _reason, _proc, bounds, _gen = foreground_game_client_state()
    return bool(matched), bounds


def run_potion(config, config_path=None):
    global running
    running = True
    signal.signal(signal.SIGTERM, stop_running)
    signal.signal(signal.SIGINT, stop_running)
    watchdog = ParentWatchdog(on_exit=lambda _reason=None: stop_running(), watch_parent_pid=True, watch_stdin=False).start()

    runtime_config = RuntimeConfig(config_path, config)
    potion = runtime_config.load().get("potion", {})
    max_triggers = potion.get("maxTriggersPerSecond", 10)
    protection_cooldown = potion.get("protectionCooldownMs", 300)
    # 生命与魔力各自独立限流，避免高频喝蓝触发频率保护并锁死救命血药；
    # 自动喝药（药剂进度条视觉检测）独立运行，绝不与被动喝药共享限流器。
    limiters = {
        "health": RateLimiter(max_triggers, protection_cooldown),
        "mana": RateLimiter(max_triggers, protection_cooldown),
    }
    last_trigger = {"health": 0, "mana": 0}
    last_focus = None
    last_area_paused = None
    pixel_reader = _FastPixelReader() if (sys.platform == "win32" and read_pixel is _DEFAULT_READ_PIXEL) else None
    flask_capturer = None
    auto_flask_controller = AutoFlaskController()
    chat_guard = ChatInputGuard()
    last_death_probe_ms = 0
    emit("started")

    try:
        with _high_resolution_timer():
            while running:
                loop_started = time.monotonic()
                config = runtime_config.load()
                apply_input_timing(config)
                potion = config.get("potion", {})
                auto_flask_cfg = config.get("autoFlask", {}) if isinstance(config.get("autoFlask"), dict) else {}
                auto_flask_enabled = _has_enabled_auto_flask(config)
                passive_enabled = bool(
                    potion.get("health", {}).get("enabled", False)
                    or potion.get("mana", {}).get("enabled", False)
                )
                passive_interval = max(10, int(potion.get("scanIntervalMs", 20)))
                auto_interval = max(15, int(auto_flask_cfg.get("scanIntervalMs", 25)))
                if passive_enabled and auto_flask_enabled:
                    scan_interval = min(passive_interval, auto_interval)
                elif auto_flask_enabled:
                    scan_interval = auto_interval
                else:
                    scan_interval = passive_interval
                max_triggers = potion.get("maxTriggersPerSecond", 10)
                protection_cooldown = potion.get("protectionCooldownMs", 300)
                for limiter in limiters.values():
                    limiter.configure(max_triggers, protection_cooldown)
                paused_by_area = bool(config.get("paused_by_area", False))
                paused_by_death = bool(config.get("paused_by_death", False))
                if paused_by_area != last_area_paused:
                    emit("area_pause", paused=paused_by_area)
                    last_area_paused = paused_by_area

                focused, client_bounds = _resolve_foreground_state()
                if focused != last_focus:
                    emit("focus", active=focused)
                    last_focus = focused

                now_ms = int(time.monotonic() * 1000)

                if not focused:
                    auto_flask_controller.reset_debounce()
                    chat_guard.reset()
                    _sleep_remaining(loop_started, min(scan_interval, 50))
                    continue

                if paused_by_area:
                    auto_flask_controller.reset_debounce()
                    chat_guard.reset()
                    # 仅因角色死亡暂停时，低频只读扫描药剂栏；复活后一旦任意进度条重新亮起即上报恢复
                    if paused_by_death and client_bounds and (now_ms - last_death_probe_ms >= 120):
                        last_death_probe_ms = now_ms
                        layout = compute_flask_bar_layout(
                            client_bounds,
                            server_id=config.get("server_id", "cn"),
                            calibration=_resolve_auto_flask_calibration(auto_flask_cfg, config.get("server_id", "cn")),
                        )
                        if layout:
                            try:
                                if flask_capturer is None:
                                    flask_capturer = _create_flask_capturer()
                                if flask_capturer is not None:
                                    roi = flask_capturer.grab_bgr(layout["capture_region"])
                                    _vis, actives = inspect_flask_bar_frame(roi, layout)
                                    for idx, is_active in enumerate(actives):
                                        if is_active:
                                            emit("flask_bar_active", slot=idx)
                                            break
                            except Exception:
                                pass
                    _sleep_remaining(loop_started, min(scan_interval, 50))
                    continue

                if is_blocking_modifier_pressed():
                    _sleep_remaining(loop_started, min(scan_interval, 15))
                    continue

                # 1. 被动喝药（血/蓝球像素检测，独立限流，优先级最高，绝不因自动喝药或聊天守卫阻塞救命血药）
                use_fast_reader = pixel_reader is not None and read_pixel is _DEFAULT_READ_PIXEL
                for name, component in (("health", "r"), ("mana", "b")):
                    resource = potion.get(name, {})
                    if not resource.get("enabled", False):
                        continue
                    try:
                        point = resource.get("point", {})
                        color = pixel_reader.read(point) if use_fast_reader else read_pixel(point)
                    except Exception as error:
                        emit("error", error=str(error), failureCode="DISPLAY_ENVIRONMENT_CHANGED",
                             configurationIssueId=f"combat.potion.{name}.position")
                        return 2
                    now_ms = int(time.monotonic() * 1000)
                    value = color[component]
                    if not should_trigger(
                        value,
                        int(resource.get("threshold", 0)),
                        now_ms,
                        last_trigger[name],
                        resource.get("recoveryMode", "duration"),
                        int(resource.get("recoveryCooldownMs", 300)),
                        int(resource.get("instantIntervalMs", 50))
                    ):
                        continue

                    if is_blocking_modifier_pressed():
                        break

                    limiter = limiters[name]
                    allowed, reason = limiter.check(now_ms)
                    if not allowed:
                        if reason == "limit":
                            emit("protected", resource=name, until=limiter.protected_until)
                        continue

                    if not is_game_foreground():
                        if last_focus is not False:
                            emit("focus", active=False)
                            last_focus = False
                        break

                    keys = resource.get("keys", [])
                    abort_state = {}
                    sent_count = send_sequence(keys, abort_state=abort_state)
                    aborted_by_modifier = abort_state.get("reason") == "modifier" or is_blocking_modifier_pressed()
                    if sent_count < len(keys) and not aborted_by_modifier and last_focus is not False:
                        emit("focus", active=False)
                        last_focus = False
                    if sent_count <= 0:
                        break

                    triggered_ms = int(time.monotonic() * 1000)
                    limiter.record(triggered_ms)
                    last_trigger[name] = triggered_ms
                    emit("triggered", resource=name, value=value, color=color, keysSent=sent_count)
                    if sent_count < len(keys):
                        if aborted_by_modifier:
                            break
                        if is_game_foreground():
                            emit("error", error="药剂按键序列无法发送", failureCode="KEY_SEQUENCE_INVALID",
                                 configurationIssueId=f"combat.potion.{name}.keys")
                            return 2
                        break

                # 2. 自动喝药（药剂进度条视觉检测，单次 SRCCOPY 窄条 ROI，与被动喝药限流完全独立）
                if auto_flask_enabled and client_bounds:
                    now_ms = int(time.monotonic() * 1000)
                    if chat_guard.update(now_ms, focused=True, paused=False):
                        auto_flask_controller.reset_debounce()
                    elif not is_blocking_modifier_pressed():
                        layout = compute_flask_bar_layout(
                            client_bounds,
                            server_id=config.get("server_id", "cn"),
                            calibration=_resolve_auto_flask_calibration(auto_flask_cfg, config.get("server_id", "cn")),
                        )
                        if layout:
                            try:
                                if flask_capturer is None:
                                    flask_capturer = _create_flask_capturer()
                                roi = flask_capturer.grab_bgr(layout["capture_region"]) if flask_capturer is not None else None
                            except Exception:
                                roi = None
                            if roi is not None:
                                hud_visible, slot_actives = inspect_flask_bar_frame(roi, layout)
                                if not hud_visible:
                                    auto_flask_controller.reset_debounce()
                                else:
                                    slot_configs = auto_flask_cfg.get("slots", [])
                                    pending_triggers = auto_flask_controller.evaluate(slot_configs, slot_actives, now_ms)
                                    for slot_idx, key, group_name in pending_triggers:
                                        if is_blocking_modifier_pressed():
                                            break
                                        if chat_guard.update(int(time.monotonic() * 1000), focused=True, paused=False):
                                            auto_flask_controller.reset_debounce()
                                            break
                                        if not is_game_foreground():
                                            if last_focus is not False:
                                                emit("focus", active=False)
                                                last_focus = False
                                            break
                                        abort_state = {}
                                        sent_count = send_sequence([key], abort_state=abort_state)
                                        if sent_count == 1:
                                            triggered_ms = int(time.monotonic() * 1000)
                                            auto_flask_controller.record_triggered(
                                                slot_idx,
                                                group_name,
                                                triggered_ms,
                                                slot_configs=slot_configs,
                                            )
                                            emit(
                                                "triggered",
                                                resource="auto_flask",
                                                slot=slot_idx,
                                                key=key,
                                                group=group_name,
                                                keysSent=1,
                                            )
                                        elif abort_state.get("reason") == "modifier" or is_blocking_modifier_pressed():
                                            break
                                        else:
                                            if last_focus is not False:
                                                emit("focus", active=False)
                                                last_focus = False
                                            break

                _sleep_remaining(loop_started, scan_interval)
    finally:
        watchdog.stop()
        if pixel_reader is not None:
            pixel_reader.close()
        if flask_capturer is not None:
            try:
                flask_capturer.close()
            except Exception:
                pass

    emit("stopped")
    return 0


def run_loop(config, config_path=None):
    global running
    running = True
    signal.signal(signal.SIGTERM, stop_running)
    signal.signal(signal.SIGINT, stop_running)
    watchdog = ParentWatchdog(on_exit=lambda _reason=None: stop_running(), watch_parent_pid=True, watch_stdin=False).start()

    runtime_config = RuntimeConfig(config_path, config)
    last_press = {}
    last_focus = None
    last_area_paused = None
    emit("started")

    try:
        with _high_resolution_timer():
            while running:
                loop_started = time.monotonic()
                config = runtime_config.load()
                apply_input_timing(config)
                loop_config = config.get("loop", {})
                tick_ms = max(10, int(loop_config.get("tickMs", 50)))
                paused_by_area = bool(config.get("paused_by_area", False))
                if paused_by_area != last_area_paused:
                    emit("area_pause", paused=paused_by_area)
                    last_area_paused = paused_by_area
                focused = is_game_foreground()
                if focused != last_focus:
                    emit("focus", active=focused)
                    last_focus = focused
                if paused_by_area or not focused:
                    _sleep_remaining(loop_started, min(tick_ms, 50))
                    continue
                if is_blocking_modifier_pressed():
                    _sleep_remaining(loop_started, min(tick_ms, 15))
                    continue

                for item in loop_config.get("items", []):
                    if not item.get("enabled", False):
                        continue
                    key = str(item.get("key", "")).strip()
                    if not key:
                        continue
                    item_id = str(item.get("id") or key)
                    interval_ms = max(1, int(item.get("intervalMs", 1000)))
                    now_ms = int(time.monotonic() * 1000)
                    if last_press.get(item_id, 0) > 0 and now_ms - last_press[item_id] < interval_ms:
                        continue
                    if is_blocking_modifier_pressed():
                        break
                    if not is_game_foreground():
                        if last_focus is not False:
                            emit("focus", active=False)
                            last_focus = False
                        break
                    abort_state = {}
                    if send_sequence([key], abort_state=abort_state) != 1:
                        if abort_state.get("reason") == "modifier" or is_blocking_modifier_pressed():
                            break
                        if is_game_foreground():
                            emit("error", error="循环按键无法发送", failureCode="KEY_SEQUENCE_INVALID",
                                 configurationIssueId="combat.loop.items")
                            return 2
                        if last_focus is not False:
                            emit("focus", active=False)
                            last_focus = False
                        break
                    last_press[item_id] = int(time.monotonic() * 1000)
                    emit("triggered", resource="loop", key=key, intervalMs=interval_ms)

                _sleep_remaining(loop_started, tick_ms)
    finally:
        watchdog.stop()

    emit("stopped")
    return 0


def run_sample(config):
    point = config.get("point", {})
    print(json.dumps({"success": True, "color": read_pixel(point)}, ensure_ascii=False), flush=True)


def run_portal(config):
    apply_input_timing(config)
    portal = config.get("portal", config)
    open_key = str(portal.get("openKey", "")).strip()
    point = portal.get("clickPoint", {})
    try:
        point_x = float(point.get("x", 0))
        point_y = float(point.get("y", 0))
    except (TypeError, ValueError):
        point_x = point_y = 0
    if not open_key:
        print(json.dumps({"success": False, "error": "回城按键未配置",
                          "failureCode": "CONFIGURATION_MISSING",
                          "configurationIssueId": "combat.portal.key"}, ensure_ascii=False), flush=True)
        return 2
    if point_x == 0 and point_y == 0:
        print(json.dumps({"success": False, "error": "回城点击坐标未配置",
                          "failureCode": "CONFIGURATION_MISSING",
                          "configurationIssueId": "combat.portal.position"}, ensure_ascii=False), flush=True)
        return 2
    if not is_game_foreground():
        print(json.dumps({"success": False, "error": "游戏窗口当前不在前台",
                          "failureCode": "GAME_NOT_FOREGROUND"}, ensure_ascii=False), flush=True)
        return 2

    if send_sequence([open_key], modifier_check=lambda: False) != 1:
        print(json.dumps({"success": False, "error": "游戏窗口当前不在前台",
                          "failureCode": "GAME_NOT_FOREGROUND"}, ensure_ascii=False), flush=True)
        return 2
    time.sleep(max(0, int(portal.get("waitMs", 500))) / 1000)
    if not is_game_foreground():
        print(json.dumps({"success": False, "error": "游戏窗口当前不在前台",
                          "failureCode": "GAME_NOT_FOREGROUND"}, ensure_ascii=False), flush=True)
        return 2
    if not click_point(point):
        print(json.dumps({"success": False, "error": "游戏窗口当前不在前台",
                          "failureCode": "GAME_NOT_FOREGROUND"}, ensure_ascii=False), flush=True)
        return 2
    print(json.dumps({"success": True}, ensure_ascii=False), flush=True)
    return 0


def load_config(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("potion", "loop", "sample", "portal"), required=True)
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    config = load_config(args.config)
    if args.mode == "potion":
        return run_potion(config, args.config)
    if args.mode == "loop":
        return run_loop(config, args.config)
    if args.mode == "sample":
        run_sample(config)
        return 0
    return run_portal(config)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({"success": False, "error": str(error)}, ensure_ascii=False), flush=True)
        raise
