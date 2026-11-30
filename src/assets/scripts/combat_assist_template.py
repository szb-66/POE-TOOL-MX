"""流放助手战斗辅助：自动喝药、像素采样和一键回城。"""

import argparse
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import json
import os
import signal
import sys
import time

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
    0x2D, 0x2E, 0x6F, 0x90,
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
    OPERATION_DELAY_SECONDS = max(0.0, float(config.get("operation_delay_ms", 40))) / 1000.0
    timing = config.get("fixed_timing", {}) if isinstance(config, dict) else {}
    KEY_HOLD_SECONDS = max(0.0, float(timing.get("key_hold_ms", 15))) / 1000.0
    BUTTON_HOLD_SECONDS = max(0.0, float(timing.get("button_hold_ms", 15))) / 1000.0
    RELEASE_SETTLE_SECONDS = max(0.0, float(timing.get("release_settle_ms", 10))) / 1000.0


def enable_per_monitor_dpi_awareness():
    """让 Windows API 坐标始终按虚拟桌面的物理像素解释。"""
    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return True
    except Exception:
        pass
    try:
        return ctypes.windll.shcore.SetProcessDpiAwareness(2) == 0
    except Exception:
        try:
            return bool(user32.SetProcessDPIAware())
        except Exception:
            return False


enable_per_monitor_dpi_awareness()


GAME_WINDOW_TITLES = ("流放之路", "Path of Exile")
_game_window_titles_cache = GAME_WINDOW_TITLES
_game_window_titles_mtime_ns = None
GAME_WINDOW_PROCESS_NAMES = ("PathOfExile.exe", "PathOfExile_x64.exe", "PathOfExileSteam.exe", "PathOfExile_x64Steam.exe", "PathOfExileEGS.exe", "PathOfExile_x64EGS.exe")
_game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_game_window_process_names_mtime_ns = None
running = True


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


def game_window_title_priority(title):
    folded = str(title or "").casefold()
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
        cache_key = (int(hwnd), int(pid.value))
        cached = _process_name_cache.get(cache_key)
        if cached:
            return cached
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
                name = buffer.value.rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold()
                if name:
                    if len(_process_name_cache) >= _PROCESS_NAME_CACHE_LIMIT:
                        _process_name_cache.clear()
                    _process_name_cache[cache_key] = name
                return name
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
    return window_process_name(hwnd) in {name.casefold() for name in game_window_process_names()}


def emit(event, **payload):
    print("EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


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


def is_game_foreground():
    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    user32.GetForegroundWindow.restype = wintypes.HWND
    return window_matches_game(user32.GetForegroundWindow())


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
        "enter": 0x0D, "return": 0x0D, "esc": 0x1B, "escape": 0x1B,
        "space": 0x20, "tab": 0x09, "up": 0x26, "down": 0x28,
        "left": 0x25, "right": 0x27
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
    if len(value) == 1:
        virtual_code = ctypes.windll.user32.VkKeyScanW(ord(value))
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
        if path:
            try:
                self.mtime_ns = os.stat(path).st_mtime_ns
            except OSError:
                pass

    def load(self):
        if not self.path:
            return self.cached
        try:
            mtime_ns = os.stat(self.path).st_mtime_ns
            if mtime_ns == self.mtime_ns:
                return self.cached
            candidate = load_config(self.path)
            if not isinstance(candidate, dict):
                raise ValueError("invalid combat runtime config")
            if not (isinstance(candidate.get("potion"), dict) or isinstance(candidate.get("loop"), dict)):
                raise ValueError("invalid combat runtime config")
            self.cached = candidate
            self.mtime_ns = mtime_ns
        except Exception:
            return self.cached
        return self.cached


def _sleep_remaining(loop_started, interval_ms):
    remaining = (loop_started + interval_ms / 1000.0) - time.monotonic()
    if remaining > 0:
        time.sleep(remaining)


def run_potion(config, config_path=None):
    global running
    running = True
    signal.signal(signal.SIGTERM, stop_running)
    signal.signal(signal.SIGINT, stop_running)

    runtime_config = RuntimeConfig(config_path, config)
    potion = runtime_config.load().get("potion", {})
    max_triggers = potion.get("maxTriggersPerSecond", 10)
    protection_cooldown = potion.get("protectionCooldownMs", 300)
    # 生命与魔力各自独立限流，避免高频喝蓝触发频率保护并锁死救命血药。
    limiters = {
        "health": RateLimiter(max_triggers, protection_cooldown),
        "mana": RateLimiter(max_triggers, protection_cooldown),
    }
    last_trigger = {"health": 0, "mana": 0}
    last_focus = None
    last_area_paused = None
    pixel_reader = _FastPixelReader() if (sys.platform == "win32" and read_pixel is _DEFAULT_READ_PIXEL) else None
    emit("started")

    try:
        with _high_resolution_timer():
            while running:
                loop_started = time.monotonic()
                config = runtime_config.load()
                apply_input_timing(config)
                potion = config.get("potion", {})
                scan_interval = max(10, int(potion.get("scanIntervalMs", 20)))
                max_triggers = potion.get("maxTriggersPerSecond", 10)
                protection_cooldown = potion.get("protectionCooldownMs", 300)
                for limiter in limiters.values():
                    limiter.configure(max_triggers, protection_cooldown)
                paused_by_area = bool(config.get("paused_by_area", False))
                if paused_by_area != last_area_paused:
                    emit("area_pause", paused=paused_by_area)
                    last_area_paused = paused_by_area
                focused = is_game_foreground()
                if focused != last_focus:
                    emit("focus", active=focused)
                    last_focus = focused
                if paused_by_area or not focused:
                    _sleep_remaining(loop_started, min(scan_interval, 50))
                    continue
                if is_blocking_modifier_pressed():
                    _sleep_remaining(loop_started, min(scan_interval, 15))
                    continue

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

                _sleep_remaining(loop_started, scan_interval)
    finally:
        if pixel_reader is not None:
            pixel_reader.close()

    emit("stopped")
    return 0


def run_loop(config, config_path=None):
    global running
    running = True
    signal.signal(signal.SIGTERM, stop_running)
    signal.signal(signal.SIGINT, stop_running)

    runtime_config = RuntimeConfig(config_path, config)
    last_press = {}
    last_focus = None
    last_area_paused = None
    emit("started")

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
