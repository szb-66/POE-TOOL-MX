#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""流放助手 Python 自动化脚本共享底座。

统一封装：
- 标准输出/错误 UTF-8 重配置（避免 Windows GBK 编码崩溃）
- 完整 64 位 argtypes/restype 声明的 Win32 ctypes API 封装
- Per-Monitor V2 DPI 感知
- 游戏窗口标题/进程名热更新匹配与前台状态查询（单次轮询不重复读标题）
- 结构化 EVENT 行输出
- ParentWatchdog（父进程退出 / 管道 EOF 守护，防止僵尸常驻进程）
- 安全 mss 截图上下文管理（消除 GDI 句柄泄漏）
- 做装/洗图共享的剪贴板、通货文本解析、管道解析客户端与仓库页切换助手（自动清理临时文件）
"""

from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import io
import json
import math
import os
import queue
import re
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from pathlib import Path

try:
    import msvcrt
except ImportError:  # pragma: no cover - non-Windows
    msvcrt = None


GAME_WINDOW_TITLES = ("流放之路", "Path of Exile", "流亡黯道")
GAME_WINDOW_PROCESS_NAMES = (
    "PathOfExile.exe",
    "PathOfExile_x64.exe",
    "PathOfExileSteam.exe",
    "PathOfExile_x64Steam.exe",
    "PathOfExileEGS.exe",
    "PathOfExile_x64EGS.exe",
    "PathOfExile_x64Tencent.exe",
    "PathOfExileTencent.exe",
    "PathOfExile_KG.exe",
    "PathOfExile_x64_KG.exe",
    "PathOfExile_x64KG.exe",
    "PathOfExile_x64Garena.exe",
    "PathOfExileGarena.exe",
    "PathOfExileTW.exe",
    "PathOfExile_x64TW.exe",
)
_EXCLUDED_POE2_WINDOW_TITLE_PATTERNS = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
_EXCLUDED_POE2_PROCESS_NAME_RE = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)

CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"

CURRENCY_NAMES = {
    "alteration": "改造石",
    "augmentation": "增幅石",
    "regal": "富豪石",
    "chaos": "混沌石",
    "exalted": "崇高石",
    "alchemy": "点金石",
    "scouring": "重铸石",
    "transmutation": "蜕变石",
    "jewellers": "工匠石",
    "fusing": "链结石",
    "chromic": "幻色石",
    "vaal": "瓦尔宝珠",
    "wisdom": "知识卷轴",
    "lesser-eldritch-ember": "次级古灵余烬",
    "greater-eldritch-ember": "高级古灵余烬",
    "grand-eldritch-ember": "上级古灵余烬",
    "exceptional-eldritch-ember": "卓越古灵余烬",
    "lesser-eldritch-ichor": "次级古灵溶液",
    "greater-eldritch-ichor": "高级古灵溶液",
    "grand-eldritch-ichor": "上级古灵溶液",
    "exceptional-eldritch-ichor": "卓越古灵溶液",
}

_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_TH32CS_SNAPPROCESS = 0x00000002
_INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
_SYNCHRONIZE = 0x00100000
_TOKEN_QUERY = 0x0008
_TOKEN_ELEVATION = 20
_ERROR_ACCESS_DENIED = 5
_ERROR_INVALID_PARAMETER = 87
_FILE_TYPE_PIPE = 3
_INFINITE = 0xFFFFFFFF

_STACK_SIZE_RE = re.compile(r"(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)")
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200d\ufeff]")
_SQUARE_TAG_RE = re.compile(r"\[[^\[\]]*\]")
_LEADING_PAREN_RE = re.compile(r"^[（(]([^（）()]*)[）)]\s*")
_TRAILING_PAREN_RE = re.compile(r"[（(]([^（）()]*)[）)]$")
_LEADING_FULLWIDTH_TAG_RE = re.compile(r"^【[^【】]*】\s*")
_TRAILING_FULLWIDTH_TAG_RE = re.compile(r"【[^【】]*】$")
_PRICE_UNIT_PATTERN = (
    r"(?:divine|exalted|mirror|chaos|fusing|chisel|regret|chrom|scour|regal|alch|fuse|vaal|"
    r"alt|alc|div|gcp|jew|mir|rmb|ex|[cdemr]|"
    r"混沌|神圣|神聖|崇高|魔镜|魔鏡|镜|鏡|瓦尔|瓦爾|点金|點金|改造|链结|鏈結|元|块|塊)"
)
_PRICE_NUM_PATTERN = r"\d+(?:\.\d+)?[kKwW万萬]?"
_PRICE_PER_UNIT_PATTERN = r"(?:\s*(?!\s)[/／]\s*(?!\s)(?:个|個|颗|顆|组|組|张|張|把|件|瓶|枚|each|stack|ea))?"
_PRICE_BODY_PATTERN = (
    r"(?:[¥￥$]\s*(?!\s)\d+(?:\.\d+)?(?:\s*(?!\s)[-~～]\s*(?!\s)(?:[¥￥$]\s*(?!\s))?\d+(?:\.\d+)?)?(?:\s*(?!\s)(?:元|块|塊|rmb|r))?|"
    + _PRICE_NUM_PATTERN
    + r"(?:(?:\s*(?!\s)(?:"
    + _PRICE_UNIT_PATTERN
    + r"))?\s*(?!\s)[-~～]\s*(?!\s)"
    + _PRICE_NUM_PATTERN
    + r")?\s*(?!\s)"
    + _PRICE_UNIT_PATTERN
    + r")"
    + _PRICE_PER_UNIT_PATTERN
)
_PRICE_COMPARE_PATTERN = r"(?:<=|>=|＜＝|＞＝|[<>＜＞≤≥])"
_TRAILING_PRICE_PREFIX_PATTERN = (
    r"(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s))?|"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)"
)
_PAREN_PRICE_PREFIX_PATTERN = (
    r"(?:[=＝≈~～]\s*(?!\s)(?:(?:约|約)\s*(?!\s)(?:"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s))?|"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s)(?:(?:约|約)\s*(?!\s))?)?|"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s)(?:(?:约|約)\s*(?!\s))?|(?:约|約)\s*(?!\s)(?:"
    + _PRICE_COMPARE_PATTERN
    + r"\s*(?!\s))?)?"
)
_TRAILING_DELIMITED_PRICE_RE = re.compile(
    _TRAILING_PRICE_PREFIX_PATTERN + _PRICE_BODY_PATTERN + r"$",
    re.IGNORECASE,
)
_LEADING_PRICE_PAREN_RE = re.compile(
    r"^[（(]\s*(?!\s)" + _PAREN_PRICE_PREFIX_PATTERN + _PRICE_BODY_PATTERN + r"\s*(?!\s)[）)]\s*",
    re.IGNORECASE,
)
_TRAILING_PRICE_PAREN_RE = re.compile(
    r"[（(]\s*(?!\s)" + _PAREN_PRICE_PREFIX_PATTERN + _PRICE_BODY_PATTERN + r"\s*(?!\s)[）)]$",
    re.IGNORECASE,
)
_LEADING_SINGLE_CORNER_RE = re.compile(r"^「([^「」]*)」\s*")
_TRAILING_SINGLE_CORNER_RE = re.compile(r"「([^「」]*)」$")
_LEADING_DOUBLE_CORNER_RE = re.compile(r"^『([^『』]*)』\s*")
_TRAILING_DOUBLE_CORNER_RE = re.compile(r"『([^『』]*)』$")
_PRICE_ANNOTATION_CONTENT_RE = re.compile(
    r"^" + _PAREN_PRICE_PREFIX_PATTERN + _PRICE_BODY_PATTERN + r"$",
    re.IGNORECASE,
)
_EXTRA_DECORATION_CHARS = frozenset("*※•·‧・")
_EDGE_VARIATION_CHARS = frozenset("\ufe0e\ufe0f")
_POE_RICH_TEXT_TAG_RE = re.compile(r"<[A-Za-z][A-Za-z0-9_:-]{0,31}>\{([^{}]*)\}")
DEFAULT_DECORATION_RULES = {
    "extraDecorationChars": "*※•·‧・",
    "edgeVariationChars": "\ufe0e\ufe0f",
    "stripSquareTags": True,
    "stripDecoratedParens": True,
    "stripFullwidthBracketsForCurrency": True,
    "stripPrivateUseArea": True,
    "stripPriceAnnotations": True,
    "extraLeadingLiterals": (),
    "extraTrailingLiterals": (),
}


def _resolve_decoration_rules(decoration_rules=None):
    if not isinstance(decoration_rules, dict):
        return (
            _EXTRA_DECORATION_CHARS,
            _EDGE_VARIATION_CHARS,
            True,
            True,
            True,
            True,
            True,
            (),
            (),
        )
    extra_raw = decoration_rules.get("extraDecorationChars")
    extra_chars = (
        frozenset(extra_raw[:128])
        if isinstance(extra_raw, str)
        else _EXTRA_DECORATION_CHARS
    )
    edge_raw = decoration_rules.get("edgeVariationChars")
    edge_chars = (
        frozenset(edge_raw[:64])
        if isinstance(edge_raw, str)
        else _EDGE_VARIATION_CHARS
    )
    strip_square = decoration_rules.get("stripSquareTags", True)
    strip_square = strip_square if isinstance(strip_square, bool) else True
    strip_parens = decoration_rules.get("stripDecoratedParens", True)
    strip_parens = strip_parens if isinstance(strip_parens, bool) else True
    strip_fw_currency = decoration_rules.get("stripFullwidthBracketsForCurrency", True)
    strip_fw_currency = strip_fw_currency if isinstance(strip_fw_currency, bool) else True
    strip_pua = decoration_rules.get("stripPrivateUseArea", True)
    strip_pua = strip_pua if isinstance(strip_pua, bool) else True
    strip_price = decoration_rules.get("stripPriceAnnotations", True)
    strip_price = strip_price if isinstance(strip_price, bool) else True

    def _clean_literals(raw):
        if not isinstance(raw, (list, tuple)):
            return ()
        out = []
        for item in raw[:64]:
            if isinstance(item, str):
                cleaned = _ZERO_WIDTH_RE.sub("", item)[:64]
                if cleaned:
                    out.append(cleaned)
        return tuple(out)

    return (
        extra_chars,
        edge_chars,
        strip_square,
        strip_parens,
        strip_fw_currency,
        strip_pua,
        strip_price,
        _clean_literals(decoration_rules.get("extraLeadingLiterals")),
        _clean_literals(decoration_rules.get("extraTrailingLiterals")),
    )


def _is_decoration_symbol(ch, extra_chars=_EXTRA_DECORATION_CHARS, strip_pua=True):
    if ch in ("<", ">"):
        return False
    if ch in extra_chars:
        return True
    cat = unicodedata.category(ch)
    if cat.startswith("S"):
        return True
    if strip_pua and cat == "Co":
        return True
    return False


def _is_edge_decoration(ch, extra_chars=_EXTRA_DECORATION_CHARS, edge_chars=_EDGE_VARIATION_CHARS, strip_pua=True):
    return ch.isspace() or ch in edge_chars or _is_decoration_symbol(ch, extra_chars, strip_pua)


def ensure_utf8_stdio():
    """强制将 stdout/stderr 配置为 UTF-8，防止 Windows GBK 控制台编码异常。"""
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is None:
            continue
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
            elif sys.platform == "win32" and hasattr(stream, "buffer"):
                setattr(
                    sys,
                    stream_name,
                    io.TextIOWrapper(stream.buffer, encoding="utf-8", errors="replace"),
                )
        except Exception:
            pass


_EMIT_LOCK = threading.Lock()


def emit(event, **payload):
    """输出统一格式的结构化 EVENT 行（线程安全单次原子写入）。"""
    line = "EVENT " + json.dumps({"event": event, **payload}, ensure_ascii=False) + "\n"
    with _EMIT_LOCK:
        sys.stdout.write(line)
        sys.stdout.flush()


_INPUT_MOUSE = 0
_MOUSEEVENTF_MOVE = 0x0001
_MOUSEEVENTF_VIRTUALDESK = 0x4000
_MOUSEEVENTF_ABSOLUTE = 0x8000
SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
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


class _PROCESSENTRY32W(ctypes.Structure):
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


class _Win32Api:
    """延迟初始化且完整声明 64 位 argtypes/restype 的 Win32 API 集合。"""

    def __init__(self):
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        try:
            self.shcore = ctypes.WinDLL("shcore", use_last_error=True)
        except Exception:
            self.shcore = None
        self._configure_signatures()

    def _configure_signatures(self):
        u = self.user32
        k = self.kernel32
        a = self.advapi32

        u.GetForegroundWindow.argtypes = []
        u.GetForegroundWindow.restype = wintypes.HWND
        u.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        u.GetWindowTextLengthW.restype = ctypes.c_int
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        u.GetWindowRect.restype = wintypes.BOOL
        u.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        u.GetClientRect.restype = wintypes.BOOL
        u.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
        u.ClientToScreen.restype = wintypes.BOOL
        if hasattr(u, "IsIconic"):
            u.IsIconic.argtypes = [wintypes.HWND]
            u.IsIconic.restype = wintypes.BOOL
        if hasattr(u, "IsWindowVisible"):
            u.IsWindowVisible.argtypes = [wintypes.HWND]
            u.IsWindowVisible.restype = wintypes.BOOL
        if hasattr(u, "IsWindow"):
            u.IsWindow.argtypes = [wintypes.HWND]
            u.IsWindow.restype = wintypes.BOOL
        if hasattr(u, "GetDpiForWindow"):
            u.GetDpiForWindow.argtypes = [wintypes.HWND]
            u.GetDpiForWindow.restype = wintypes.UINT
        if hasattr(u, "GetThreadDpiAwarenessContext"):
            u.GetThreadDpiAwarenessContext.argtypes = []
            u.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        if hasattr(u, "SetThreadDpiAwarenessContext"):
            u.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        if hasattr(u, "GetAwarenessFromDpiAwarenessContext"):
            u.GetAwarenessFromDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.GetAwarenessFromDpiAwarenessContext.restype = ctypes.c_int
        u.GetAsyncKeyState.argtypes = [ctypes.c_int]
        u.GetAsyncKeyState.restype = ctypes.c_short
        u.VkKeyScanW.argtypes = [wintypes.WCHAR]
        u.VkKeyScanW.restype = ctypes.c_short
        u.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        u.MapVirtualKeyW.restype = wintypes.UINT
        u.keybd_event.argtypes = [wintypes.BYTE, wintypes.BYTE, wintypes.DWORD, ctypes.c_size_t]
        u.keybd_event.restype = None
        u.mouse_event.argtypes = [
            wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_size_t,
        ]
        u.mouse_event.restype = None
        if hasattr(u, "SendInput"):
            u.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
            u.SendInput.restype = wintypes.UINT
        if hasattr(u, "GetSystemMetrics"):
            u.GetSystemMetrics.argtypes = [ctypes.c_int]
            u.GetSystemMetrics.restype = ctypes.c_int
        u.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        u.SetCursorPos.restype = wintypes.BOOL
        u.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
        u.GetCursorPos.restype = wintypes.BOOL
        u.GetClipboardSequenceNumber.argtypes = []
        u.GetClipboardSequenceNumber.restype = wintypes.DWORD
        if hasattr(u, "SetProcessDpiAwarenessContext"):
            u.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            u.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        if hasattr(u, "SetProcessDPIAware"):
            u.SetProcessDPIAware.argtypes = []
            u.SetProcessDPIAware.restype = wintypes.BOOL

        k.GetCurrentProcess.argtypes = []
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k.SetPriorityClass.restype = wintypes.BOOL
        k.GetPriorityClass.argtypes = [wintypes.HANDLE]
        k.GetPriorityClass.restype = wintypes.DWORD
        k.GetCurrentThreadId.argtypes = []
        k.GetCurrentThreadId.restype = wintypes.DWORD
        k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k.OpenProcess.restype = wintypes.HANDLE
        k.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
        ]
        k.QueryFullProcessImageNameW.restype = wintypes.BOOL
        k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
        k.Process32FirstW.restype = wintypes.BOOL
        k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
        k.Process32NextW.restype = wintypes.BOOL
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CloseHandle.restype = wintypes.BOOL
        k.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k.WaitForSingleObject.restype = wintypes.DWORD
        k.GetFileType.argtypes = [wintypes.HANDLE]
        k.GetFileType.restype = wintypes.DWORD
        if hasattr(k, "GetProcessTimes"):
            k.GetProcessTimes.argtypes = [
                wintypes.HANDLE,
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
                ctypes.POINTER(wintypes.FILETIME),
            ]
            k.GetProcessTimes.restype = wintypes.BOOL

        a.OpenProcessToken.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE),
        ]
        a.OpenProcessToken.restype = wintypes.BOOL
        a.GetTokenInformation.argtypes = [
            wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD),
        ]
        a.GetTokenInformation.restype = wintypes.BOOL

        if self.shcore is not None and hasattr(self.shcore, "SetProcessDpiAwareness"):
            self.shcore.SetProcessDpiAwareness.argtypes = [ctypes.c_int]
            self.shcore.SetProcessDpiAwareness.restype = ctypes.c_long


_win32_api = None


def get_win32_api():
    """获取已配置 64 位签名的 Win32 API 单例（非 Windows 返回 None）。"""
    global _win32_api
    if sys.platform != "win32":
        return None
    if _win32_api is None:
        _win32_api = _Win32Api()
    return _win32_api


_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = ctypes.c_void_p(-4)
_DPI_AWARENESS_PER_MONITOR_AWARE = 2


def get_thread_dpi_awareness():
    """查询当前线程的 DPI 感知等级（2=Per-Monitor Aware，1=System，0=Unaware，-1=未知）。"""
    api = get_win32_api()
    if api is None:
        return -1
    try:
        if hasattr(api.user32, "GetThreadDpiAwarenessContext") and hasattr(
            api.user32, "GetAwarenessFromDpiAwarenessContext"
        ):
            ctx = api.user32.GetThreadDpiAwarenessContext()
            if ctx:
                return int(api.user32.GetAwarenessFromDpiAwarenessContext(ctx))
    except Exception:
        pass
    return -1


def ensure_thread_pmv2_dpi_awareness():
    """确保当前线程上下文处于 PMv2 物理像素坐标系（严格核实实际线程 awareness==2，杜绝假阳性）。"""
    api = get_win32_api()
    if api is None:
        return False
    try:
        if hasattr(api.user32, "SetThreadDpiAwarenessContext"):
            api.user32.SetThreadDpiAwarenessContext(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
    except Exception:
        pass
    return get_thread_dpi_awareness() == _DPI_AWARENESS_PER_MONITOR_AWARE


def enable_per_monitor_dpi_awareness():
    """让 Windows API 坐标始终按虚拟桌面的物理像素解释（初始化 PMv2 并核实当前线程上下文）。"""
    api = get_win32_api()
    if api is None:
        return False
    enabled = False
    try:
        if hasattr(api.user32, "SetProcessDpiAwarenessContext"):
            if api.user32.SetProcessDpiAwarenessContext(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2):
                enabled = True
    except Exception:
        pass
    if not enabled:
        try:
            if api.shcore is not None and api.shcore.SetProcessDpiAwareness(2) == 0:
                enabled = True
        except Exception:
            pass
    if not enabled:
        try:
            enabled = bool(api.user32.SetProcessDPIAware())
        except Exception:
            enabled = False
    if get_thread_dpi_awareness() != _DPI_AWARENESS_PER_MONITOR_AWARE:
        if ensure_thread_pmv2_dpi_awareness():
            enabled = True
    return enabled


def get_window_dpi_strict(hwnd):
    """严格读取指定窗口所在显示器的物理 DPI；读取失败返回 None（绝不静默伪造 96）。"""
    api = get_win32_api()
    if api is None or not hwnd:
        return None
    try:
        if hasattr(api.user32, "GetDpiForWindow"):
            dpi = int(api.user32.GetDpiForWindow(hwnd))
            if dpi > 0:
                return dpi
    except Exception:
        pass
    return None


def get_window_dpi(hwnd):
    """获取指定窗口所在显示器的物理 DPI（仅保留兼容旧调用；需严格区分缺失时请用 get_window_dpi_strict）。"""
    dpi = get_window_dpi_strict(hwnd)
    return int(dpi) if dpi is not None else 96


def get_process_creation_time(pid):
    """读取指定进程的创建时间戳（Win32 FILETIME 64-bit 100ns），用于防止 PID 复用；失败返回 None。"""
    if sys.platform != "win32" or not pid:
        return None
    api = get_win32_api()
    if api is None or not hasattr(api.kernel32, "GetProcessTimes"):
        return None
    hproc = api.kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not hproc:
        return None
    try:
        creation = wintypes.FILETIME()
        exit_t = wintypes.FILETIME()
        kernel_t = wintypes.FILETIME()
        user_t = wintypes.FILETIME()
        if not api.kernel32.GetProcessTimes(
            hproc,
            ctypes.byref(creation),
            ctypes.byref(exit_t),
            ctypes.byref(kernel_t),
            ctypes.byref(user_t),
        ):
            return None
        created_val = (int(creation.dwHighDateTime) << 32) | int(creation.dwLowDateTime)
        return created_val if created_val > 0 else None
    except Exception:
        return None
    finally:
        api.kernel32.CloseHandle(hproc)


def is_process_elevated(process_id):
    """检测指定 PID 是否以管理员提权运行。

    返回：
    - True：已提权（或普通权限进程访问时返回 ERROR_ACCESS_DENIED=5）
    - False：确认普通权限
    - None：无法确认（例如进程已退出或非 Windows）
    """
    if sys.platform != "win32" or not process_id:
        return None
    api = get_win32_api()
    if api is None:
        return None
    ctypes.set_last_error(0)
    hproc = api.kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(process_id))
    if not hproc:
        if ctypes.get_last_error() == _ERROR_ACCESS_DENIED:
            return True
        return None
    token = wintypes.HANDLE()
    try:
        ctypes.set_last_error(0)
        if not api.advapi32.OpenProcessToken(hproc, _TOKEN_QUERY, ctypes.byref(token)):
            if ctypes.get_last_error() == _ERROR_ACCESS_DENIED:
                return True
            return None
        elevated = wintypes.DWORD()
        needed = wintypes.DWORD()
        ok = api.advapi32.GetTokenInformation(
            token,
            _TOKEN_ELEVATION,
            ctypes.byref(elevated),
            ctypes.sizeof(elevated),
            ctypes.byref(needed),
        )
        return bool(elevated.value) if ok else None
    finally:
        if token and token.value:
            api.kernel32.CloseHandle(token)
        api.kernel32.CloseHandle(hproc)


def vk_key_scan(char):
    """使用显式 c_short 返回值的 VkKeyScanW 将单字符映射为虚拟键码；不可映射返回 -1。"""
    if sys.platform != "win32" or not isinstance(char, str) or len(char) != 1:
        return -1
    api = get_win32_api()
    if api is None:
        return -1
    code = int(api.user32.VkKeyScanW(char))
    if code == -1:
        return -1
    return code


def get_clipboard_sequence_number():
    """读取系统剪贴板序列号；不可用时返回 None。"""
    api = get_win32_api()
    if api is None:
        return None
    try:
        return int(api.user32.GetClipboardSequenceNumber())
    except Exception:
        return None


def get_cursor_pos():
    """通过 Win32 API 获取当前鼠标物理像素坐标。"""
    api = get_win32_api()
    if api is None:
        return None
    point = wintypes.POINT()
    if api.user32.GetCursorPos(ctypes.byref(point)):
        return int(point.x), int(point.y)
    return None


def set_cursor_pos(x, y):
    """通过 Win32 API 设置鼠标物理像素坐标。"""
    api = get_win32_api()
    if api is None:
        return False
    return bool(api.user32.SetCursorPos(int(x), int(y)))


def normalize_virtual_desktop_coords(x, y, vx, vy, vw, vh):
    """将屏幕物理像素坐标按虚拟桌面像素中心公式归一化至 [0, 65535] 绝对坐标（单/多屏/负坐标副屏 0px 往返误差）。"""
    width = int(vw)
    height = int(vh)
    if width <= 0 or height <= 0:
        return None
    ax = max(0, min(65535, int(math.floor(((int(x) - int(vx)) + 0.5) * 65536.0 / float(width)))))
    ay = max(0, min(65535, int(math.floor(((int(y) - int(vy)) + 0.5) * 65536.0 / float(height)))))
    return ax, ay


def nudge_mouse_hover(x=None, y=None):
    """发送虚拟桌面绝对坐标 MOVE 事件（MOVE|ABSOLUTE|VIRTUALDESK），真实触发 WM_MOUSEMOVE/WH_MOUSE_LL 刷新 PoE UI 悬停命中。"""
    api = get_win32_api()
    if api is None:
        return False
    if x is not None and y is not None:
        tx, ty = int(x), int(y)
    else:
        pos = get_cursor_pos()
        if pos is None:
            return False
        tx, ty = int(pos[0]), int(pos[1])

    abs_coords = None
    try:
        if hasattr(api.user32, "GetSystemMetrics"):
            vx = int(api.user32.GetSystemMetrics(SM_XVIRTUALSCREEN))
            vy = int(api.user32.GetSystemMetrics(SM_YVIRTUALSCREEN))
            vw = int(api.user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
            vh = int(api.user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
            abs_coords = normalize_virtual_desktop_coords(tx, ty, vx, vy, vw, vh)
    except Exception:
        abs_coords = None

    sent = False
    if abs_coords is not None:
        ax, ay = abs_coords
        flags = _MOUSEEVENTF_MOVE | _MOUSEEVENTF_ABSOLUTE | _MOUSEEVENTF_VIRTUALDESK
        try:
            if hasattr(api.user32, "SendInput"):
                event = _INPUT(type=_INPUT_MOUSE)
                event.union.mi = _MOUSEINPUT(
                    dx=ax,
                    dy=ay,
                    mouseData=0,
                    dwFlags=flags,
                    time=0,
                    dwExtraInfo=0,
                )
                if int(api.user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT))) == 1:
                    sent = True
        except Exception:
            sent = False
        if not sent:
            try:
                api.user32.mouse_event(flags, ax, ay, 0, 0)
                sent = True
            except Exception:
                sent = False
    else:
        # 极端环境下 GetSystemMetrics 不可用时的最后兜底
        try:
            if hasattr(api.user32, "SendInput"):
                event = _INPUT(type=_INPUT_MOUSE)
                event.union.mi = _MOUSEINPUT(
                    dx=0,
                    dy=0,
                    mouseData=0,
                    dwFlags=_MOUSEEVENTF_MOVE,
                    time=0,
                    dwExtraInfo=0,
                )
                if int(api.user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT))) == 1:
                    sent = True
        except Exception:
            sent = False
        if not sent:
            try:
                api.user32.mouse_event(_MOUSEEVENTF_MOVE, 0, 0, 0, 0)
                sent = True
            except Exception:
                sent = False

    if sent:
        try:
            actual = get_cursor_pos()
            if actual is not None and (int(actual[0]) != tx or int(actual[1]) != ty):
                api.user32.SetCursorPos(tx, ty)
        except Exception:
            pass
    return sent


# --- 游戏窗口标题与进程名热更新匹配 ---

_targets_cache_key = None
_targets_titles_cache = GAME_WINDOW_TITLES
_targets_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_process_name_cache = {}
_PROCESS_NAME_CACHE_LIMIT = 64


def load_game_window_targets():
    """热加载 POE_GAME_WINDOW_TITLES_FILE，单次读取同时返回 (titles, process_names)。"""
    global _targets_cache_key, _targets_titles_cache, _targets_process_names_cache
    config_path = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")
    if not config_path:
        return GAME_WINDOW_TITLES, GAME_WINDOW_PROCESS_NAMES
    try:
        mtime_ns = os.stat(config_path).st_mtime_ns
        key = (config_path, mtime_ns)
        if key != _targets_cache_key:
            with open(config_path, "r", encoding="utf-8") as stream:
                payload = json.load(stream)

            raw_titles = payload.get("titles") if isinstance(payload, dict) else payload
            titles = tuple(str(v).strip() for v in raw_titles) if isinstance(raw_titles, list) else ()
            if not titles or any(not t for t in titles) or len({t.casefold() for t in titles}) != len(titles):
                titles = GAME_WINDOW_TITLES

            raw_pnames = payload.get("processNames") if isinstance(payload, dict) else None
            pnames = (
                tuple(str(v).strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1] for v in raw_pnames)
                if isinstance(raw_pnames, list)
                else ()
            )
            if not pnames or any(not n for n in pnames) or len({n.casefold() for n in pnames}) != len(pnames):
                pnames = GAME_WINDOW_PROCESS_NAMES

            _targets_titles_cache = titles
            _targets_process_names_cache = pnames
            _targets_cache_key = key
        return _targets_titles_cache, _targets_process_names_cache
    except Exception:
        _targets_titles_cache = GAME_WINDOW_TITLES
        _targets_process_names_cache = GAME_WINDOW_PROCESS_NAMES
        _targets_cache_key = None
        return GAME_WINDOW_TITLES, GAME_WINDOW_PROCESS_NAMES


def game_window_titles():
    return load_game_window_targets()[0]


def game_window_process_names():
    return load_game_window_targets()[1]


def is_excluded_poe2_window_title(title):
    text = str(title or "").strip()
    if not text:
        return False
    return any(pattern.search(text) for pattern in _EXCLUDED_POE2_WINDOW_TITLE_PATTERNS)


def is_excluded_poe2_process_name(process_name):
    name = str(process_name or "").strip().rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
    if not name:
        return False
    return bool(_EXCLUDED_POE2_PROCESS_NAME_RE.match(name))


def game_window_title_priority(title, titles=None):
    raw_title = str(title or "").strip()
    if not raw_title or is_excluded_poe2_window_title(raw_title):
        return -1
    folded = raw_title.casefold()
    candidates = game_window_titles() if titles is None else titles
    return next(
        (priority for priority, expected in enumerate(candidates) if expected.casefold() in folded),
        -1,
    )


def window_title(hwnd):
    """读取窗口标题文本。"""
    api = get_win32_api()
    if api is None or not hwnd:
        return ""
    try:
        length = api.user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return ""
        buf = ctypes.create_unicode_buffer(length + 1)
        api.user32.GetWindowTextW(hwnd, buf, length + 1)
        return buf.value.strip()
    except Exception:
        return ""


def window_process_id(hwnd):
    """读取窗口所属进程 PID。"""
    api = get_win32_api()
    if api is None or not hwnd:
        return 0
    try:
        pid = wintypes.DWORD()
        api.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return int(pid.value)
    except Exception:
        return 0


def query_process_name_via_toolhelp(pid, api=None):
    """通过 CreateToolhelp32Snapshot 免句柄按 PID 查找进程文件名（小写）。"""
    resolved_api = get_win32_api() if api is None else api
    if resolved_api is None or not pid:
        return ""
    target_pid = int(pid)
    snapshot = None
    try:
        snapshot = resolved_api.kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
        if not snapshot or snapshot == _INVALID_HANDLE_VALUE:
            return ""
        entry = _PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
        if resolved_api.kernel32.Process32FirstW(snapshot, ctypes.byref(entry)):
            while True:
                if int(entry.th32ProcessID) == target_pid:
                    return str(entry.szExeFile or "").rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold()
                if not resolved_api.kernel32.Process32NextW(snapshot, ctypes.byref(entry)):
                    break
    except Exception:
        return ""
    finally:
        if snapshot and snapshot != _INVALID_HANDLE_VALUE:
            try:
                resolved_api.kernel32.CloseHandle(snapshot)
            except Exception:
                pass
    return ""


def query_process_image_name(pid):
    """查询指定 PID 的可执行文件基础名（小写），句柄受限时自动降级 Toolhelp32 快照。"""
    api = get_win32_api()
    if api is None or not pid:
        return ""
    try:
        handle = api.kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if handle:
            try:
                size = wintypes.DWORD(32768)
                buf = ctypes.create_unicode_buffer(size.value)
                if api.kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                    name = buf.value.rsplit("\\", 1)[-1].rsplit("/", 1)[-1].casefold()
                    if name:
                        return name
            finally:
                api.kernel32.CloseHandle(handle)
    except Exception:
        pass
    return query_process_name_via_toolhelp(pid, api=api)


def window_process_name(hwnd):
    """获取窗口所属进程名（小写，带小型缓存）。"""
    if sys.platform != "win32" or not hwnd:
        return ""
    pid = window_process_id(hwnd)
    if not pid:
        return ""
    cache_key = (int(hwnd), pid)
    cached = _process_name_cache.get(cache_key)
    if cached:
        return cached
    name = query_process_image_name(pid)
    if name:
        if len(_process_name_cache) >= _PROCESS_NAME_CACHE_LIMIT:
            _process_name_cache.clear()
        _process_name_cache[cache_key] = name
    return name


def window_bounds(hwnd):
    """获取窗口屏幕矩形 bounds，无效返回 None。"""
    api = get_win32_api()
    if api is None or not hwnd:
        return None
    try:
        rect = wintypes.RECT()
        if not api.user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return None
        if rect.right <= rect.left or rect.bottom <= rect.top:
            return None
        return {
            "left": int(rect.left),
            "top": int(rect.top),
            "right": int(rect.right),
            "bottom": int(rect.bottom),
        }
    except Exception:
        return None


def window_client_bounds(hwnd):
    """获取窗口物理客户区矩形（GetClientRect + ClientToScreen，右下排他，允许副屏负坐标，排除隐形边框与最小化）。

    若当前线程支持 DPI Awareness API 但核实未处于 PMv2，则 fail-closed 返回 None，防止逻辑/虚拟坐标污染物理点击。
    """
    api = get_win32_api()
    if api is None or not hwnd:
        return None
    try:
        pmv2_ok = ensure_thread_pmv2_dpi_awareness()
        has_dpi_ctx_api = (
            hasattr(api.user32, "SetThreadDpiAwarenessContext")
            or hasattr(api.user32, "GetThreadDpiAwarenessContext")
        )
        if has_dpi_ctx_api and not pmv2_ok:
            return None
        if hasattr(api.user32, "IsWindow") and not api.user32.IsWindow(hwnd):
            return None
        if hasattr(api.user32, "IsIconic") and api.user32.IsIconic(hwnd):
            return None
        if hasattr(api.user32, "IsWindowVisible") and not api.user32.IsWindowVisible(hwnd):
            return None
        rect = wintypes.RECT()
        if not api.user32.GetClientRect(hwnd, ctypes.byref(rect)):
            return None
        width = int(rect.right) - int(rect.left)
        height = int(rect.bottom) - int(rect.top)
        if width <= 0 or height <= 0:
            return None
        origin = wintypes.POINT(0, 0)
        if not api.user32.ClientToScreen(hwnd, ctypes.byref(origin)):
            return None
        left = int(origin.x)
        top = int(origin.y)
        return {
            "left": left,
            "top": top,
            "right": left + width,
            "bottom": top + height,
        }
    except Exception:
        return None


def window_generation_snapshot(hwnd, *, pid=0, bounds=None):
    """构建窗口代际快照（HWND / PID / 进程创建时刻 / 物理客户区原点与尺寸 / DPI），明确标注缺失与降级风险。"""
    if not hwnd:
        return None
    pmv2_verified = ensure_thread_pmv2_dpi_awareness()
    client_bounds = bounds if isinstance(bounds, dict) else window_client_bounds(hwnd)
    if not client_bounds:
        return None
    left = int(client_bounds["left"])
    top = int(client_bounds["top"])
    width = max(0, int(client_bounds["right"]) - left)
    height = max(0, int(client_bounds["bottom"]) - top)
    if width <= 0 or height <= 0:
        return None
    resolved_pid = int(pid or 0) or int(window_process_id(hwnd) or 0)
    created_at = get_process_creation_time(resolved_pid) if resolved_pid else None
    strict_dpi = get_window_dpi_strict(hwnd)
    degraded_reasons = []
    if not pmv2_verified:
        degraded_reasons.append("pmv2_unverified")
    if strict_dpi is None:
        degraded_reasons.append("dpi_unavailable")
    if not resolved_pid or created_at is None:
        degraded_reasons.append("process_creation_time_unavailable")
    return {
        "hwnd": int(hwnd),
        "pid": resolved_pid,
        "processCreatedAt": created_at,
        "processCreatedAtAvailable": created_at is not None,
        "clientLeft": left,
        "clientTop": top,
        "clientWidth": width,
        "clientHeight": height,
        "dpi": int(strict_dpi) if strict_dpi is not None else None,
        "dpiAvailable": strict_dpi is not None,
        "pmv2Verified": bool(pmv2_verified),
        "degraded": bool(degraded_reasons),
        "degradedReasons": degraded_reasons,
    }


def foreground_game_client_state():
    """读取当前前台游戏物理客户区状态及窗口代际快照：(matched, title, reason, process_name, client_bounds, generation)。"""
    api = get_win32_api()
    if api is None:
        return False, "", "unsupported-platform", "", None, None
    hwnd = api.user32.GetForegroundWindow()
    if not hwnd:
        return False, "", "no-foreground-window", "", None, None
    matched, title, reason, process_name, pid = inspect_window_match(hwnd)
    if not matched:
        return False, title, reason, process_name, None, None
    bounds = window_client_bounds(hwnd)
    if not bounds:
        return False, title, "window-minimized-or-hidden", process_name, None, None
    generation = window_generation_snapshot(hwnd, pid=pid, bounds=bounds)
    return True, title, reason, process_name, bounds, generation


def inspect_window_match(hwnd):
    """单次读取窗口标题与进程名并返回 (matched, title, reason, process_name, pid)。"""
    if not hwnd:
        return False, "", "no-foreground-window", "", 0
    titles, process_names = load_game_window_targets()
    title = window_title(hwnd)
    if game_window_title_priority(title, titles) < 0:
        return False, title, "window-title-mismatch", "", 0
    pid = window_process_id(hwnd)
    process_name = window_process_name(hwnd) if pid else ""
    if is_excluded_poe2_process_name(process_name) or process_name not in {name.casefold() for name in process_names}:
        return False, title, "process-name-mismatch", process_name, pid
    return True, title, "game-foreground", process_name, pid


def window_matches_game(hwnd):
    matched, _, _, _, _ = inspect_window_match(hwnd)
    return matched


def foreground_game_state():
    """读取当前前台游戏状态，单次轮询只读一次窗口标题。"""
    api = get_win32_api()
    if api is None:
        return False, "", "unsupported-platform", "", None
    hwnd = api.user32.GetForegroundWindow()
    if not hwnd:
        return False, "", "no-foreground-window", "", None
    matched, title, reason, process_name, _ = inspect_window_match(hwnd)
    return matched, title, reason, process_name, window_bounds(hwnd) if matched else None


def foreground_game_state_with_pid():
    """读取当前前台游戏状态并附带前台游戏进程 PID（非游戏前台时 PID 为 0）。"""
    api = get_win32_api()
    if api is None:
        return False, "", "unsupported-platform", "", None, 0
    hwnd = api.user32.GetForegroundWindow()
    if not hwnd:
        return False, "", "no-foreground-window", "", None, 0
    matched, title, reason, process_name, pid = inspect_window_match(hwnd)
    return (
        matched,
        title,
        reason,
        process_name,
        window_bounds(hwnd) if matched else None,
        int(pid or 0) if matched else 0,
    )


def is_game_foreground():
    api = get_win32_api()
    if api is None:
        return False
    hwnd = api.user32.GetForegroundWindow()
    return window_matches_game(hwnd)


def require_game_foreground():
    if not is_game_foreground():
        raise RuntimeError("game-not-foreground")


# --- 父进程退出 / stdin EOF 守护 ---


def _stdin_is_pipe():
    """判断 sys.stdin 是否连接到真实管道（排除 NUL/DEVNULL、终端和常规文件）。"""
    stream = sys.stdin
    if stream is None or getattr(stream, "closed", False):
        return False
    try:
        fd = stream.fileno()
    except Exception:
        return False
    if sys.platform == "win32" and msvcrt is not None:
        api = get_win32_api()
        if api is None:
            return False
        try:
            handle = msvcrt.get_osfhandle(fd)
            return int(api.kernel32.GetFileType(wintypes.HANDLE(handle))) == _FILE_TYPE_PIPE
        except Exception:
            return False
    try:
        return stat.S_ISFIFO(os.fstat(fd).st_mode)
    except Exception:
        return False


class ParentWatchdog:
    """守护常驻脚本生命周期：父进程退出或 stdin 管道 EOF 时立即安全退出。"""

    def __init__(
        self,
        *,
        parent_pid=None,
        on_exit=None,
        watch_parent_pid=True,
        watch_stdin=False,
        force_exit_code=0,
        grace_seconds=0.3,
    ):
        self.parent_pid = int(parent_pid) if parent_pid else int(os.getppid())
        self.on_exit = on_exit
        self.watch_parent_pid = bool(watch_parent_pid)
        self.watch_stdin = bool(watch_stdin)
        self.force_exit_code = int(force_exit_code)
        self.grace_seconds = max(0.0, float(grace_seconds))
        self._stopped = threading.Event()
        self._triggered = threading.Event()
        self._threads = []

    def _trigger(self, reason):
        if self._stopped.is_set() or self._triggered.is_set():
            return
        self._triggered.set()
        if callable(self.on_exit):
            try:
                self.on_exit(reason)
            except TypeError:
                try:
                    self.on_exit()
                except Exception:
                    pass
            except Exception:
                pass
        if self.grace_seconds > 0:
            self._stopped.wait(timeout=self.grace_seconds)
        if not self._stopped.is_set():
            os._exit(self.force_exit_code)

    def _watch_parent_win32(self):
        api = get_win32_api()
        if api is None or self.parent_pid <= 0:
            return
        ctypes.set_last_error(0)
        handle = api.kernel32.OpenProcess(_SYNCHRONIZE, False, self.parent_pid)
        if not handle:
            err = ctypes.get_last_error()
            # ERROR_INVALID_PARAMETER 表示父进程已不存在
            if err == _ERROR_INVALID_PARAMETER:
                self._trigger("parent-exited")
            return
        try:
            wait_result = api.kernel32.WaitForSingleObject(handle, _INFINITE)
            if wait_result == 0:
                self._trigger("parent-exited")
        finally:
            api.kernel32.CloseHandle(handle)

    def _watch_parent_posix(self):
        initial_ppid = self.parent_pid
        while not self._stopped.is_set():
            if os.getppid() != initial_ppid:
                self._trigger("parent-exited")
                return
            self._stopped.wait(timeout=0.5)

    def _watch_stdin_eof(self):
        stream = getattr(sys.stdin, "buffer", None) or sys.stdin
        try:
            while not self._stopped.is_set():
                chunk = stream.read(1)
                if not chunk:
                    self._trigger("stdin-eof")
                    return
        except Exception:
            self._trigger("stdin-eof")

    def start(self):
        if self.watch_parent_pid and self.parent_pid > 0:
            target = self._watch_parent_win32 if sys.platform == "win32" else self._watch_parent_posix
            thread = threading.Thread(target=target, name="poe-parent-watchdog", daemon=True)
            thread.start()
            self._threads.append(thread)
        if self.watch_stdin and _stdin_is_pipe():
            thread = threading.Thread(target=self._watch_stdin_eof, name="poe-stdin-watchdog", daemon=True)
            thread.start()
            self._threads.append(thread)
        return self

    def stop(self):
        self._stopped.set()


# --- 安全纯 SRCCOPY 截屏上下文封装（禁用 CAPTUREBLT，消除 Windows DWM 硬件光标闪动） ---

WIN32_SRCCOPY = 0x00CC0020
_DIB_RGB_COLORS = 0


class _GdiBitmapInfoHeader(ctypes.Structure):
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


class _GdiBitmapInfo(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _GdiBitmapInfoHeader),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class _Win32MonitorInfo(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


_MONITOR_ENUM_PROC = getattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE)(
    wintypes.BOOL,
    wintypes.HMONITOR,
    wintypes.HDC,
    ctypes.POINTER(wintypes.RECT),
    wintypes.LPARAM,
)
_MONITORINFOF_PRIMARY = 0x00000001
_SM_XVIRTUALSCREEN = 76
_SM_YVIRTUALSCREEN = 77
_SM_CXVIRTUALSCREEN = 78
_SM_CYVIRTUALSCREEN = 79


class GdiScreenShot:
    """兼容 mss ScreenShot 接口（.bgra/.width/.height 与 numpy.array(shot)）的截图对象。"""

    __slots__ = ("bgra", "left", "top", "width", "height")

    def __init__(self, bgra, left, top, width, height):
        self.bgra = bgra
        self.left = int(left)
        self.top = int(top)
        self.width = int(width)
        self.height = int(height)

    @property
    def size(self):
        return (self.width, self.height)

    def __array__(self, dtype=None, copy=None):
        import numpy as np
        arr = np.frombuffer(self.bgra, dtype=np.uint8).reshape(self.height, self.width, 4)
        if dtype is not None:
            return arr.astype(dtype, copy=True if copy is None else bool(copy))
        return arr.copy() if copy else arr


class Win32SrcCopyCapturer:
    """Windows 纯 SRCCOPY（不含 CAPTUREBLT）GDI 截屏器。

    - 仅使用 SRCCOPY (0x00CC0020)，避免 mss 默认 SRCCOPY|CAPTUREBLT 反复干预 DWM 光标层导致游戏鼠标闪动；
    - 复用屏幕 DC 与按尺寸缓存的 top-down 32bpp DIBSection，退出或重建时严格归还 GDI 句柄。
    """

    ROP = WIN32_SRCCOPY
    _MAX_DIB_CACHE = 4

    def __init__(self, *, user32=None, gdi32=None):
        if sys.platform != "win32" and (user32 is None or gdi32 is None):
            raise RuntimeError("Win32SrcCopyCapturer 仅支持 Windows")
        self._user32 = user32 or ctypes.WinDLL("user32", use_last_error=True)
        self._gdi32 = gdi32 or ctypes.WinDLL("gdi32", use_last_error=True)
        if user32 is None and gdi32 is None:
            self._configure_signatures()
        self._srcdc = None
        self._memdc = None
        self._dib = None
        self._old_obj = None
        self._dib_bits = None
        self._dib_array = None
        self._region_size = None
        self._dib_cache = {}
        self._bmi = _GdiBitmapInfo()
        self._bmi.bmiHeader.biSize = ctypes.sizeof(_GdiBitmapInfoHeader)
        self._bmi.bmiHeader.biPlanes = 1
        self._bmi.bmiHeader.biBitCount = 32
        self._bmi.bmiHeader.biCompression = 0

    def _configure_signatures(self):
        u = self._user32
        g = self._gdi32
        u.GetDC.argtypes = [wintypes.HWND]
        u.GetDC.restype = wintypes.HDC
        u.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
        u.ReleaseDC.restype = ctypes.c_int
        if hasattr(u, "EnumDisplayMonitors"):
            u.EnumDisplayMonitors.argtypes = [
                wintypes.HDC,
                ctypes.POINTER(wintypes.RECT),
                _MONITOR_ENUM_PROC,
                wintypes.LPARAM,
            ]
            u.EnumDisplayMonitors.restype = wintypes.BOOL
        if hasattr(u, "GetMonitorInfoW"):
            u.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_Win32MonitorInfo)]
            u.GetMonitorInfoW.restype = wintypes.BOOL
        if hasattr(u, "GetSystemMetrics"):
            u.GetSystemMetrics.argtypes = [ctypes.c_int]
            u.GetSystemMetrics.restype = ctypes.c_int
        g.CreateCompatibleDC.argtypes = [wintypes.HDC]
        g.CreateCompatibleDC.restype = wintypes.HDC
        g.DeleteDC.argtypes = [wintypes.HDC]
        g.DeleteDC.restype = wintypes.BOOL
        g.CreateDIBSection.argtypes = [
            wintypes.HDC,
            ctypes.POINTER(_GdiBitmapInfo),
            wintypes.UINT,
            ctypes.POINTER(ctypes.c_void_p),
            wintypes.HANDLE,
            wintypes.DWORD,
        ]
        g.CreateDIBSection.restype = wintypes.HBITMAP
        g.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
        g.SelectObject.restype = wintypes.HGDIOBJ
        g.DeleteObject.argtypes = [wintypes.HGDIOBJ]
        g.DeleteObject.restype = wintypes.BOOL
        g.BitBlt.argtypes = [
            wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
        ]
        g.BitBlt.restype = wintypes.BOOL
        g.GdiFlush.argtypes = []
        g.GdiFlush.restype = wintypes.BOOL

    @property
    def monitors(self):
        """暴露与 mss 兼容的显示器物理矩形列表：[虚拟桌面, 显示器1, 显示器2, ...]。"""
        u = self._user32
        primary = []
        secondary = []
        enum_fn = getattr(u, "EnumDisplayMonitors", None)
        get_info_fn = getattr(u, "GetMonitorInfoW", None)
        if callable(enum_fn):
            def _on_monitor(hmon, _hdc, lprc, _lparam):
                rect = None
                is_primary = False
                if callable(get_info_fn):
                    info = _Win32MonitorInfo()
                    info.cbSize = ctypes.sizeof(_Win32MonitorInfo)
                    try:
                        if get_info_fn(hmon, ctypes.byref(info)):
                            rect = info.rcMonitor
                            is_primary = bool(info.dwFlags & _MONITORINFOF_PRIMARY)
                    except Exception:
                        rect = None
                if rect is None and lprc:
                    try:
                        rect = lprc.contents
                    except Exception:
                        rect = None
                if rect is not None:
                    left = int(rect.left)
                    top = int(rect.top)
                    width = int(rect.right) - left
                    height = int(rect.bottom) - top
                    if width > 0 and height > 0:
                        entry = {"left": left, "top": top, "width": width, "height": height}
                        if is_primary:
                            primary.append(entry)
                        else:
                            secondary.append(entry)
                return 1

            try:
                cb = _MONITOR_ENUM_PROC(_on_monitor)
                enum_fn(0, None, cb, 0)
            except Exception:
                pass

        physical = primary + secondary
        if physical:
            min_left = min(m["left"] for m in physical)
            min_top = min(m["top"] for m in physical)
            max_right = max(m["left"] + m["width"] for m in physical)
            max_bottom = max(m["top"] + m["height"] for m in physical)
            virtual = {
                "left": min_left,
                "top": min_top,
                "width": max_right - min_left,
                "height": max_bottom - min_top,
            }
            return [virtual, *physical]

        get_metrics = getattr(u, "GetSystemMetrics", None)
        if callable(get_metrics):
            try:
                vx = int(get_metrics(_SM_XVIRTUALSCREEN))
                vy = int(get_metrics(_SM_YVIRTUALSCREEN))
                vw = int(get_metrics(_SM_CXVIRTUALSCREEN))
                vh = int(get_metrics(_SM_CYVIRTUALSCREEN))
                if vw > 0 and vh > 0:
                    entry = {"left": vx, "top": vy, "width": vw, "height": vh}
                    return [entry, dict(entry)]
            except Exception:
                pass
        return []

    def _ensure_dc(self):
        if self._srcdc and self._memdc:
            return
        self.close()
        srcdc = self._user32.GetDC(0)
        if not srcdc:
            raise OSError("GetDC(0) 失败")
        memdc = self._gdi32.CreateCompatibleDC(srcdc)
        if not memdc:
            self._user32.ReleaseDC(0, srcdc)
            raise OSError("CreateCompatibleDC 失败")
        self._srcdc = srcdc
        self._memdc = memdc

    def _release_dib(self):
        if self._memdc and self._old_obj:
            try:
                self._gdi32.SelectObject(self._memdc, self._old_obj)
            except Exception:
                pass
            self._old_obj = None
        released = set()
        for entry in list(self._dib_cache.values()):
            dib_handle = entry[0]
            if dib_handle and dib_handle not in released:
                released.add(dib_handle)
                try:
                    self._gdi32.DeleteObject(dib_handle)
                except Exception:
                    pass
        self._dib_cache.clear()
        if self._dib and self._dib not in released:
            try:
                self._gdi32.DeleteObject(self._dib)
            except Exception:
                pass
        self._dib = None
        self._dib_bits = None
        self._dib_array = None
        self._region_size = None

    def _ensure_dib(self, width, height):
        size_key = (int(width), int(height))
        if self._region_size == size_key and self._dib and self._dib_array is not None:
            return
        cached = self._dib_cache.get(size_key)
        if cached is not None:
            dib, bits, dib_array = cached
            if not self._gdi32.SelectObject(self._memdc, dib):
                raise OSError("SelectObject 失败")
            # 移至缓存末尾维持 LRU 顺序
            self._dib_cache.pop(size_key, None)
            self._dib_cache[size_key] = cached
            self._dib = dib
            self._dib_bits = bits
            self._dib_array = dib_array
            self._region_size = size_key
            return

        if len(self._dib_cache) >= self._MAX_DIB_CACHE:
            evict_key = next(iter(self._dib_cache))
            evict_dib, _, _ = self._dib_cache.pop(evict_key)
            if evict_dib == self._dib and self._memdc and self._old_obj:
                try:
                    self._gdi32.SelectObject(self._memdc, self._old_obj)
                except Exception:
                    pass
            try:
                self._gdi32.DeleteObject(evict_dib)
            except Exception:
                pass

        self._bmi.bmiHeader.biWidth = int(width)
        self._bmi.bmiHeader.biHeight = -int(height)
        bits = ctypes.c_void_p()
        dib = self._gdi32.CreateDIBSection(
            self._memdc,
            ctypes.byref(self._bmi),
            _DIB_RGB_COLORS,
            ctypes.byref(bits),
            None,
            0,
        )
        if not dib or not bits.value:
            if dib:
                try:
                    self._gdi32.DeleteObject(dib)
                except Exception:
                    pass
            raise OSError(f"CreateDIBSection({width}x{height}) 失败")
        prev_obj = self._gdi32.SelectObject(self._memdc, dib)
        if not prev_obj:
            try:
                self._gdi32.DeleteObject(dib)
            except Exception:
                pass
            raise OSError("SelectObject 失败")
        if not self._old_obj:
            self._old_obj = prev_obj
        size = int(width) * int(height) * 4
        array_type = ctypes.c_char * size
        dib_array = ctypes.cast(bits, ctypes.POINTER(array_type)).contents
        self._dib_cache[size_key] = (dib, bits, dib_array)
        self._dib = dib
        self._dib_bits = bits
        self._dib_array = dib_array
        self._region_size = size_key

    def grab(self, rect):
        if not isinstance(rect, dict):
            raise TypeError("rect 必须为字典")
        left = int(rect.get("left", 0))
        top = int(rect.get("top", 0))
        if "width" in rect and "height" in rect:
            width = int(rect["width"])
            height = int(rect["height"])
        else:
            width = int(rect.get("right", 0)) - left
            height = int(rect.get("bottom", 0)) - top
        if width <= 0 or height <= 0:
            raise ValueError(f"无效截屏区域: {width}x{height}")

        for attempt in range(2):
            self._ensure_dc()
            self._ensure_dib(width, height)
            ok = self._gdi32.BitBlt(
                self._memdc, 0, 0, width, height,
                self._srcdc, left, top, self.ROP,
            )
            if ok:
                self._gdi32.GdiFlush()
                return GdiScreenShot(bytearray(self._dib_array), left, top, width, height)
            self.close()
            if attempt == 1:
                raise OSError(f"BitBlt(SRCCOPY) 失败: ({left},{top},{width}x{height})")
        raise OSError("BitBlt(SRCCOPY) 失败")

    def grab_bgr(self, rect):
        """零冗余拷贝直接输出连续 BGR numpy 数组（跳过 33MB bytearray 复制与慢速切片复制）。"""
        import cv2
        import numpy as np

        if not isinstance(rect, dict):
            raise TypeError("rect 必须为字典")
        left = int(rect.get("left", 0))
        top = int(rect.get("top", 0))
        if "width" in rect and "height" in rect:
            width = int(rect["width"])
            height = int(rect["height"])
        else:
            width = int(rect.get("right", 0)) - left
            height = int(rect.get("bottom", 0)) - top
        if width <= 0 or height <= 0:
            raise ValueError(f"无效截屏区域: {width}x{height}")

        for attempt in range(2):
            self._ensure_dc()
            self._ensure_dib(width, height)
            ok = self._gdi32.BitBlt(
                self._memdc, 0, 0, width, height,
                self._srcdc, left, top, self.ROP,
            )
            if ok:
                self._gdi32.GdiFlush()
                bgra_view = np.frombuffer(self._dib_array, dtype=np.uint8).reshape(height, width, 4)
                return cv2.cvtColor(bgra_view, cv2.COLOR_BGRA2BGR)
            self.close()
            if attempt == 1:
                raise OSError(f"BitBlt(SRCCOPY) 失败: ({left},{top},{width}x{height})")
        raise OSError("BitBlt(SRCCOPY) 失败")

    def grab_gray(self, rect):
        """零冗余拷贝直接输出连续单通道灰度 numpy 数组（跳过 bytearray 与 BGRA 中间副本）。"""
        import cv2
        import numpy as np

        if not isinstance(rect, dict):
            raise TypeError("rect 必须为字典")
        left = int(rect.get("left", 0))
        top = int(rect.get("top", 0))
        if "width" in rect and "height" in rect:
            width = int(rect["width"])
            height = int(rect["height"])
        else:
            width = int(rect.get("right", 0)) - left
            height = int(rect.get("bottom", 0)) - top
        if width <= 0 or height <= 0:
            raise ValueError(f"无效截屏区域: {width}x{height}")

        for attempt in range(2):
            self._ensure_dc()
            self._ensure_dib(width, height)
            ok = self._gdi32.BitBlt(
                self._memdc, 0, 0, width, height,
                self._srcdc, left, top, self.ROP,
            )
            if ok:
                self._gdi32.GdiFlush()
                bgra_view = np.frombuffer(self._dib_array, dtype=np.uint8).reshape(height, width, 4)
                return cv2.cvtColor(bgra_view, cv2.COLOR_BGRA2GRAY)
            self.close()
            if attempt == 1:
                raise OSError(f"BitBlt(SRCCOPY) 失败: ({left},{top},{width}x{height})")
        raise OSError("BitBlt(SRCCOPY) 失败")

    def close(self):
        self._release_dib()
        if self._memdc:
            try:
                self._gdi32.DeleteDC(self._memdc)
            except Exception:
                pass
            self._memdc = None
        if self._srcdc:
            try:
                self._user32.ReleaseDC(0, self._srcdc)
            except Exception:
                pass
            self._srcdc = None

    def __enter__(self):
        return self

    def __exit__(self, _exc_type, _exc, _tb):
        self.close()
        return False

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass


def create_screen_capturer():
    """创建平台默认截屏器：Windows 下使用纯 SRCCOPY GDI 截屏器避免光标闪烁，其他平台回退 mss。"""
    if sys.platform == "win32":
        return Win32SrcCopyCapturer()
    import mss
    return mss.mss()


@contextmanager
def mss_capture_context(grabber=None):
    """安全管理截屏器生命周期，Windows 默认走纯 SRCCOPY GDI 截屏并确保退出时释放 GDI 句柄。"""
    if grabber is not None:
        yield grabber
        return
    with create_screen_capturer() as source:
        yield source


def capture_region_bgr(rect, grabber=None):
    """截取指定区域并返回连续 BGR numpy 数组，未传 grabber 时自动释放 GDI 句柄。"""
    import numpy as np
    with mss_capture_context(grabber) as source:
        grab_bgr_fn = getattr(source, "grab_bgr", None)
        if callable(grab_bgr_fn):
            return grab_bgr_fn(rect)
        shot = source.grab(rect)
        if hasattr(shot, "bgra") and hasattr(shot, "height") and hasattr(shot, "width"):
            frame = np.frombuffer(shot.bgra, dtype=np.uint8).reshape(shot.height, shot.width, 4)
            return np.ascontiguousarray(frame[:, :, :3])
        return np.ascontiguousarray(np.asarray(shot)[:, :, :3])


# --- 做装 / 洗图共享工具：提示音、通货文本、剪贴板、管道解析、仓库页切换 ---


def play_windows_beep(kind="ok"):
    """播放 Windows 系统提示音（静默忽略非 Windows 或缺少 winsound）。"""
    if sys.platform != "win32":
        return False
    try:
        import winsound
        flag = winsound.MB_OK if kind == "ok" else winsound.MB_ICONHAND
        winsound.MessageBeep(flag)
        return True
    except Exception:
        return False


def parse_currency_stack_size(clipboard_text):
    """解析 POE 通货复制文本中的堆叠数量，未找到返回 None。"""
    if not clipboard_text:
        return None
    match = _STACK_SIZE_RE.search(str(clipboard_text))
    if not match:
        return None
    try:
        return max(0, int(match.group(1).replace(",", "")))
    except Exception:
        return None


def copied_item_header(text):
    """提取 POE 复制物品文本的头部行（第一条分隔线之前）。"""
    lines = []
    for raw_line in str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw_line.strip()
        if len(line) >= 4 and set(line) == {"-"}:
            break
        if line:
            lines.append(line)
    return lines


def _unwrap_poe_rich_text_tags(value):
    if not isinstance(value, str) or not value:
        return ""
    current = value
    for _ in range(8):
        next_val = _POE_RICH_TEXT_TAG_RE.sub(r"\1", current)
        if next_val == current:
            break
        current = next_val
    return current


def _is_header_item_name_line(line):
    if not isinstance(line, str) or not line:
        return False
    unwrapped = _unwrap_poe_rich_text_tags(line)
    return ":" not in unwrapped and "：" not in unwrapped


def detected_item_name(header_lines):
    """从物品头部行中提取物品名（先拆 PoE 富文本标签壳，再跳过包含冒号的元数据行）。"""
    candidates = [line for line in header_lines if _is_header_item_name_line(line)]
    return candidates[-1] if candidates else "未检测到物品"


def normalized_copied_item_name(actual, strip_fullwidth_brackets=False, decoration_rules=None):
    original = _ZERO_WIDTH_RE.sub("", str(actual or "")).strip()
    if not original:
        return ""
    (
        extra_chars,
        edge_chars,
        strip_square,
        strip_parens,
        strip_fw_currency,
        strip_pua,
        strip_price,
        leading_literals,
        trailing_literals,
    ) = _resolve_decoration_rules(decoration_rules)
    allow_fullwidth = bool(strip_fullwidth_brackets) and strip_fw_currency
    current = original
    for _ in range(8):
        next_val = _unwrap_poe_rich_text_tags(current).strip()
        if strip_square:
            next_val = _SQUARE_TAG_RE.sub("", next_val).strip()
        if strip_parens:
            lead_paren = _LEADING_PAREN_RE.match(next_val)
            if lead_paren and any(_is_decoration_symbol(ch, extra_chars, strip_pua) for ch in lead_paren.group(1)):
                next_val = next_val[lead_paren.end():]
            trail_paren = _TRAILING_PAREN_RE.search(next_val)
            if trail_paren and any(_is_decoration_symbol(ch, extra_chars, strip_pua) for ch in trail_paren.group(1)):
                next_val = next_val[:trail_paren.start()].rstrip()
        if allow_fullwidth:
            next_val = _LEADING_FULLWIDTH_TAG_RE.sub("", next_val)
            next_val = _TRAILING_FULLWIDTH_TAG_RE.sub("", next_val).rstrip()
        if strip_price:
            next_val = _LEADING_PRICE_PAREN_RE.sub("", next_val)
            next_val = _TRAILING_PRICE_PAREN_RE.sub("", next_val).rstrip()
            lead_single = _LEADING_SINGLE_CORNER_RE.match(next_val)
            if lead_single and _PRICE_ANNOTATION_CONTENT_RE.match(lead_single.group(1).strip()):
                next_val = next_val[lead_single.end():]
            lead_double = _LEADING_DOUBLE_CORNER_RE.match(next_val)
            if lead_double and _PRICE_ANNOTATION_CONTENT_RE.match(lead_double.group(1).strip()):
                next_val = next_val[lead_double.end():]
            trail_single = _TRAILING_SINGLE_CORNER_RE.search(next_val)
            if trail_single and _PRICE_ANNOTATION_CONTENT_RE.match(trail_single.group(1).strip()):
                next_val = next_val[:trail_single.start()].rstrip()
            trail_double = _TRAILING_DOUBLE_CORNER_RE.search(next_val)
            if trail_double and _PRICE_ANNOTATION_CONTENT_RE.match(trail_double.group(1).strip()):
                next_val = next_val[:trail_double.start()].rstrip()
            next_val = _TRAILING_DELIMITED_PRICE_RE.sub("", next_val).rstrip()
        for literal in leading_literals:
            if next_val.startswith(literal):
                next_val = next_val[len(literal):].lstrip()
        for literal in trailing_literals:
            if next_val.endswith(literal):
                next_val = next_val[:-len(literal)].rstrip()
        start = 0
        end = len(next_val)
        while start < end and _is_edge_decoration(next_val[start], extra_chars, edge_chars, strip_pua):
            start += 1
        while end > start and _is_edge_decoration(next_val[end - 1], extra_chars, edge_chars, strip_pua):
            end -= 1
        next_val = next_val[start:end].strip()
        if next_val == current:
            break
        current = next_val
    return current or original


def _collect_allowed_currency_names(currency, currency_expected_names, currency_names=CURRENCY_NAMES, custom_aliases=None):
    allowed = set()

    def _add(value):
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed:
                allowed.add(trimmed)
        elif isinstance(value, (list, tuple, set)):
            for item in value:
                if isinstance(item, str):
                    trimmed = item.strip()
                    if trimmed:
                        allowed.add(trimmed)

    if isinstance(currency_expected_names, dict):
        _add(currency_expected_names.get(currency))
    else:
        _add(currency_expected_names)
    if isinstance(currency_names, dict):
        _add(currency_names.get(currency))
    if isinstance(custom_aliases, dict):
        _add(custom_aliases.get(currency))
    return allowed


def currency_identity_matches(
    currency,
    actual,
    currency_expected_names,
    currency_names=CURRENCY_NAMES,
    decoration_rules=None,
    custom_aliases=None,
):
    allowed = _collect_allowed_currency_names(
        currency,
        currency_expected_names,
        currency_names=currency_names,
        custom_aliases=custom_aliases,
    )
    name = normalized_copied_item_name(actual, strip_fullwidth_brackets=True, decoration_rules=decoration_rules)
    return bool(allowed) and bool(name) and name in allowed


def evaluate_currency_identity_local(
    clipboard_text,
    currency,
    *,
    currency_expected_names=None,
    currency_names=CURRENCY_NAMES,
    python_rules=None,
):
    header = copied_item_header(clipboard_text)
    name_candidates = [line for line in header if _is_header_item_name_line(line)]
    has_name = bool(name_candidates)
    raw_name = name_candidates[-1] if has_name else "未检测到物品"
    rules = python_rules if isinstance(python_rules, dict) else {}
    decoration_rules = rules.get("decoration") if isinstance(rules.get("decoration"), dict) else None
    custom_aliases = rules.get("currencyAliases") if isinstance(rules.get("currencyAliases"), dict) else None
    normalized_name = (
        normalized_copied_item_name(raw_name, strip_fullwidth_brackets=True, decoration_rules=decoration_rules)
        if has_name
        else ""
    )
    stack_size = parse_currency_stack_size(clipboard_text)
    allowed = _collect_allowed_currency_names(
        currency,
        currency_expected_names,
        currency_names=currency_names,
        custom_aliases=custom_aliases,
    )
    matched = bool(currency) and has_name and bool(normalized_name) and normalized_name in allowed
    return {
        "matched": matched,
        "currency": str(currency or ""),
        "rawName": raw_name,
        "normalizedName": normalized_name,
        "stackSize": stack_size,
    }


def evaluate_essence_identity_local(
    clipboard_text,
    *,
    item_language="zh-CN",
    expected_name="",
    canonical_essence_names=None,
    essence_names=None,
    python_rules=None,
):
    header = copied_item_header(clipboard_text)
    name_candidates = [line for line in header if _is_header_item_name_line(line)]
    has_name = bool(name_candidates)
    raw_name = name_candidates[-1] if has_name else "未检测到物品"
    rules = python_rules if isinstance(python_rules, dict) else {}
    decoration_rules = rules.get("decoration") if isinstance(rules.get("decoration"), dict) else None
    normalized_name = (
        normalized_copied_item_name(raw_name, strip_fullwidth_brackets=True, decoration_rules=decoration_rules)
        if has_name
        else ""
    )
    stack_size = parse_currency_stack_size(clipboard_text)
    if not has_name or not normalized_name:
        return {
            "matched": False,
            "rawName": raw_name,
            "normalizedName": normalized_name,
            "stackSize": stack_size,
        }

    expected_str = str(expected_name or "").strip()
    if expected_str:
        normalized_expected = normalized_copied_item_name(
            expected_str,
            strip_fullwidth_brackets=True,
            decoration_rules=decoration_rules,
        )
        matched = bool(normalized_expected) and normalized_name == normalized_expected
    elif str(item_language or "") == "en":
        canonical_set = {
            str(name).strip().casefold()
            for name in (canonical_essence_names or [])
            if str(name or "").strip()
        }
        alias_set = {
            str(name).strip()
            for name in (essence_names or [])
            if str(name or "").strip()
        }
        matched = normalized_name.casefold() in canonical_set or normalized_name in alias_set
    else:
        matched = "精华" in normalized_name

    return {
        "matched": matched,
        "rawName": raw_name,
        "normalizedName": normalized_name,
        "stackSize": stack_size,
    }


def currency_expected_label(currency, currency_expected_names, currency_names=CURRENCY_NAMES):
    primary = currency_names.get(currency, currency)
    names = (currency_expected_names or {}).get(currency)
    names = names if isinstance(names, (list, tuple)) else [names]
    alternatives = [str(name) for name in names if name and str(name) != primary][:3]
    return f"{primary}（{' / '.join(alternatives)}）" if alternatives else primary


class PipeParseReader:
    """共享 stdin PARSE_RES 管道读取器。"""

    def __init__(self):
        self._queue = None
        self._started = False
        self._lock = threading.Lock()

    def ensure_started(self):
        with self._lock:
            if self._started:
                return self._queue
            self._queue = queue.Queue()
            self._started = True

            def _reader():
                try:
                    while True:
                        line = sys.stdin.readline()
                        if not line:
                            self._queue.put({"__eof__": True})
                            break
                        text = line.strip()
                        if text.startswith("PARSE_RES "):
                            try:
                                self._queue.put(json.loads(text[10:]))
                            except Exception as exc:
                                self._queue.put({"error": f"管道 JSON 解析失败: {exc}"})
                except Exception as exc:
                    self._queue.put({"__eof__": True, "error": str(exc)})

            threading.Thread(target=_reader, name="poe-parse-pipe-reader", daemon=True).start()
            return self._queue


def wait_for_pipe_parse_result(reader_queue, expected_request_id, is_running_fn, timeout_seconds=10.0, timeout_error="等待超时，未收到解析结果"):
    """从共享管道队列等待指定 requestId 的解析响应。"""
    deadline = time.monotonic() + float(timeout_seconds)
    while is_running_fn():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return {"error": timeout_error}
        try:
            result = reader_queue.get(timeout=min(0.05, remaining))
        except queue.Empty:
            continue
        if not isinstance(result, dict):
            continue
        if result.get("__eof__"):
            return {"error": "解析管道已断开"}
        if expected_request_id is not None and result.get("requestId") != expected_request_id:
            continue
        return result
    return {"error": "循环已停止"}


_LOCAL_PIPE_REQUEST_SEQ = 0
_LOCAL_PIPE_REQUEST_LOCK = threading.Lock()


def _fallback_next_request_id():
    global _LOCAL_PIPE_REQUEST_SEQ
    with _LOCAL_PIPE_REQUEST_LOCK:
        _LOCAL_PIPE_REQUEST_SEQ += 1
        return _LOCAL_PIPE_REQUEST_SEQ


def evaluate_currency_identity_via_pipe(
    clipboard_text,
    currency,
    *,
    currency_expected_names=None,
    currency_names=CURRENCY_NAMES,
    python_rules=None,
    pipe_reader=None,
    next_request_id_fn=None,
    is_running_fn=None,
    timeout_seconds=2.0,
):
    """优先通过主进程 PARSE_REQ/PARSE_RES 管道使用云端热更规则校验通货身份；无管道或异常时平滑回退本地规则。"""
    if os.environ.get("POE_PARSE_TRANSPORT") == "pipe" and pipe_reader is not None:
        try:
            response_queue = pipe_reader.ensure_started()
            request_id = next_request_id_fn() if callable(next_request_id_fn) else _fallback_next_request_id()
            expected_entry = (
                currency_expected_names.get(currency)
                if isinstance(currency_expected_names, dict)
                else currency_expected_names
            )
            if isinstance(expected_entry, str):
                expected_list = [expected_entry]
            elif isinstance(expected_entry, (list, tuple, set)):
                expected_list = [str(item) for item in expected_entry if item]
            else:
                expected_list = None
            payload = {
                "kind": "currency_identity",
                "requestId": request_id,
                "currency": str(currency or ""),
                "clipboard": str(clipboard_text or ""),
                "expectedNames": expected_list,
            }
            print("PARSE_REQ " + json.dumps(payload, ensure_ascii=False), flush=True)
            result = wait_for_pipe_parse_result(
                response_queue,
                request_id,
                is_running_fn or (lambda: True),
                timeout_seconds=timeout_seconds,
                timeout_error="通货身份管道解析超时",
            )
            if isinstance(result, dict) and "error" not in result and isinstance(result.get("matched"), bool):
                return {
                    "matched": bool(result["matched"]),
                    "currency": str(result.get("currency") or currency or ""),
                    "rawName": str(result.get("rawName") or ""),
                    "normalizedName": str(result.get("normalizedName") or ""),
                    "stackSize": result.get("stackSize"),
                }
        except Exception:
            pass
    return evaluate_currency_identity_local(
        clipboard_text,
        currency,
        currency_expected_names=currency_expected_names,
        currency_names=currency_names,
        python_rules=python_rules,
    )


def evaluate_essence_identity_via_pipe(
    clipboard_text,
    *,
    item_language="zh-CN",
    expected_name="",
    canonical_essence_names=None,
    essence_names=None,
    python_rules=None,
    pipe_reader=None,
    next_request_id_fn=None,
    is_running_fn=None,
    timeout_seconds=2.0,
):
    """优先通过主进程 PARSE_REQ/PARSE_RES 管道使用云端热更规则校验精华身份；无管道或异常时平滑回退本地规则。"""
    if os.environ.get("POE_PARSE_TRANSPORT") == "pipe" and pipe_reader is not None:
        try:
            response_queue = pipe_reader.ensure_started()
            request_id = next_request_id_fn() if callable(next_request_id_fn) else _fallback_next_request_id()
            payload = {
                "kind": "essence_identity",
                "requestId": request_id,
                "clipboard": str(clipboard_text or ""),
                "itemLanguage": str(item_language or "zh-CN"),
                "expectedName": str(expected_name or ""),
                "canonicalEssenceNames": list(canonical_essence_names or []),
                "essenceNames": list(essence_names or []),
            }
            print("PARSE_REQ " + json.dumps(payload, ensure_ascii=False), flush=True)
            result = wait_for_pipe_parse_result(
                response_queue,
                request_id,
                is_running_fn or (lambda: True),
                timeout_seconds=timeout_seconds,
                timeout_error="精华身份管道解析超时",
            )
            if isinstance(result, dict) and "error" not in result and isinstance(result.get("matched"), bool):
                return {
                    "matched": bool(result["matched"]),
                    "rawName": str(result.get("rawName") or ""),
                    "normalizedName": str(result.get("normalizedName") or ""),
                    "stackSize": result.get("stackSize"),
                }
        except Exception:
            pass
    return evaluate_essence_identity_local(
        clipboard_text,
        item_language=item_language,
        expected_name=expected_name,
        canonical_essence_names=canonical_essence_names,
        essence_names=essence_names,
        python_rules=python_rules,
    )


def check_clipboard_changed(before_seq, before_text, pyperclip_module, get_seq_fn=None, allow_unchanged_text=False):
    """检查剪贴板是否产生新内容（以序列号变化作为同文本重试证据）。"""
    seq_changed = False
    if get_seq_fn is not None and before_seq is not None:
        try:
            if get_seq_fn() == before_seq:
                return None
            seq_changed = True
        except Exception:
            pass
    current_text = str(pyperclip_module.paste() or "")
    if not current_text.strip():
        return None
    if allow_unchanged_text and seq_changed:
        return current_text
    if current_text != before_text:
        return current_text
    if seq_changed:
        return CLIPBOARD_TEXT_UNCHANGED
    return None


ADAPTIVE_CLIPBOARD_POLL_STEP_SECONDS = 0.0015
ADAPTIVE_FRAME_POLL_STEP_SECONDS = 0.015


def _clamp_float(value, low, high):
    return max(low, min(high, float(value)))


def resolve_automation_timing_mode(config, default="manual"):
    """解析全局自动化节奏模式：'auto'（自动适配）或 'manual'（自定义固定）。"""
    if not isinstance(config, dict):
        return default
    raw = config.get("automation_timing_mode")
    if raw is None and isinstance(config.get("timing"), dict):
        raw = config["timing"].get("timingMode")
    if raw == "auto":
        return "auto"
    if raw == "manual":
        return "manual"
    return default


def resolve_adaptive_profile(config):
    """从顶层或 timing 子结构中提取本机速度画像与环境键。"""
    if not isinstance(config, dict):
        return "default", None
    timing = config.get("timing") if isinstance(config.get("timing"), dict) else {}
    env_key = str(config.get("environment_key") or timing.get("environmentKey") or "default")
    profile = config.get("adaptive_profile")
    if not isinstance(profile, dict):
        profile = timing.get("adaptiveProfile")
    return env_key, (profile if isinstance(profile, dict) else None)


class AdaptiveHoverController:
    """跨模块共享的 AIMD 悬停与剪贴板自适应控制器。

    特点：
    - 正常连续稳定时缓慢探底（加法递减）至安全下限；
    - 遇剪贴板超时、悬停未刷新、重试或残余异常时立即乘法抬升（宁可退避也不丢键/误点）；
    - 低配机/异常时物理输入脉宽自动回到保守安全值，避免跨帧丢键；
    - 与制作/洗图的通货 RTT 单调退避闭环严格解耦，不压缩服务端等待。
    """

    def __init__(
        self,
        operation_delay_ms=40.0,
        clipboard_confirm_ms=10.0,
        adaptive_profile=None,
        *,
        min_move_delay_ms=10.0,
        default_start_move_delay_ms=24.0,
        stable_streak_step=8,
        additive_decrease_ms=2.0,
        backoff_factor=1.35,
        backoff_offset_ms=4.0,
        conservative_physical=True,
    ):
        try:
            op_delay = max(0.0, float(operation_delay_ms))
            if not math.isfinite(op_delay):
                op_delay = 40.0
        except (TypeError, ValueError):
            op_delay = 40.0
        self.operation_delay_ms = op_delay
        min_floor = max(0.0, float(min_move_delay_ms))
        self.min_move_delay_ms = min_floor
        self.session_min_move_delay_ms = float(min_floor)
        self.max_move_delay_ms = max(self.min_move_delay_ms, op_delay, 120.0)
        try:
            cb_ms = float(clipboard_confirm_ms)
            if not math.isfinite(cb_ms) or cb_ms <= 0:
                cb_ms = 10.0
        except (TypeError, ValueError):
            cb_ms = 10.0
        self.clipboard_confirm_ms = max(1.0, cb_ms)
        self.stable_streak_step = max(2, int(stable_streak_step))
        self.additive_decrease_ms = max(0.5, float(additive_decrease_ms))
        self.backoff_factor = max(1.05, float(backoff_factor))
        self.backoff_offset_ms = max(1.0, float(backoff_offset_ms))
        self.conservative_physical = bool(conservative_physical)

        profile = adaptive_profile if isinstance(adaptive_profile, dict) else {}
        profile_move = profile.get("stableMoveDelayMs")
        profile_copy = profile.get("emaCopyMs")
        if isinstance(profile_move, (int, float)) and math.isfinite(profile_move):
            start_move = _clamp_float(float(profile_move) * 1.15, self.min_move_delay_ms, self.max_move_delay_ms)
        else:
            start_move = _clamp_float(
                float(default_start_move_delay_ms),
                self.min_move_delay_ms,
                self.max_move_delay_ms,
            )
        self.move_delay_ms = float(start_move)
        if isinstance(profile_copy, (int, float)) and math.isfinite(profile_copy) and profile_copy > 0:
            self.ema_copy_ms = float(_clamp_float(profile_copy, 2.0, 150.0))
        else:
            self.ema_copy_ms = 12.0
        self.success_streak = 0
        self.copy_samples = []
        self.anomaly_count = 0
        self.clipboard_timeout_backoff_ms = 0.0

    def move_delay_seconds(self):
        return max(0.0, self.move_delay_ms / 1000.0)

    def clipboard_timeout_seconds(
        self,
        expected_non_empty=False,
        floor_ms=None,
        ceiling_ms=None,
        slot_expected_non_empty=None,
    ):
        if slot_expected_non_empty is not None:
            expected_non_empty = bool(slot_expected_non_empty)
        upper = (
            float(ceiling_ms)
            if ceiling_ms is not None
            else max(560.0 if expected_non_empty else 180.0, self.clipboard_confirm_ms * 4.0)
        )
        floor = float(floor_ms) if floor_ms is not None else (80.0 if expected_non_empty else 40.0)
        backoff = self.clipboard_timeout_backoff_ms if expected_non_empty else (self.clipboard_timeout_backoff_ms * 0.5)
        dynamic = _clamp_float(self.ema_copy_ms * 3.0 + 30.0 + backoff, floor, max(floor, upper))
        return dynamic / 1000.0

    def physical_timing_seconds(
        self,
        modifier_settle=0.02,
        key_hold=0.015,
        button_hold=0.015,
        release_settle=0.01,
    ):
        """返回自动模式下稳健的物理输入时序；零异常时保持高速，触发异常后按级阶梯拉长跨过低帧单帧窗口。"""
        mod_val = max(0.0, float(modifier_settle))
        key_val = max(0.0, float(key_hold))
        btn_val = max(0.0, float(button_hold))
        rel_val = max(0.0, float(release_settle))
        if self.anomaly_count >= 3:
            return (
                max(0.040, mod_val),
                max(0.044, key_val),
                max(0.044, btn_val),
                max(0.032, rel_val),
            )
        if self.anomaly_count == 2:
            return (
                max(0.032, mod_val),
                max(0.034, key_val),
                max(0.034, btn_val),
                max(0.026, rel_val),
            )
        if self.anomaly_count == 1:
            return (
                max(0.025, mod_val),
                max(0.024, key_val),
                max(0.024, btn_val),
                max(0.020, rel_val),
            )
        if not self.conservative_physical:
            return (
                mod_val,
                min(key_val, 0.008),
                min(btn_val, 0.008),
                min(rel_val, 0.005),
            )
        return (
            _clamp_float(mod_val, 0.015, 0.02),
            _clamp_float(key_val, 0.012, 0.015),
            _clamp_float(btn_val, 0.012, 0.015),
            _clamp_float(rel_val, 0.008, 0.01),
        )

    def key_hold_seconds(self, base_seconds=0.015):
        return self.physical_timing_seconds(key_hold=base_seconds)[1]

    def button_hold_seconds(self, base_seconds=0.015):
        return self.physical_timing_seconds(button_hold=base_seconds)[2]

    def release_settle_seconds(self, base_seconds=0.01):
        return self.physical_timing_seconds(release_settle=base_seconds)[3]

    def modifier_settle_seconds(self, base_seconds=0.02):
        return self.physical_timing_seconds(modifier_settle=base_seconds)[0]

    def record_copy_success(self, copy_latency_ms, had_retry=False):
        latency = max(0.5, float(copy_latency_ms))
        self.copy_samples.append(latency)
        self.ema_copy_ms = self.ema_copy_ms * 0.75 + latency * 0.25
        if had_retry or latency > 25.0:
            self.success_streak = 0
            return
        if self.clipboard_timeout_backoff_ms > 0.0:
            self.clipboard_timeout_backoff_ms = max(0.0, self.clipboard_timeout_backoff_ms - 10.0)
        self.success_streak += 1
        if self.success_streak >= self.stable_streak_step:
            effective_floor = max(self.min_move_delay_ms, self.session_min_move_delay_ms)
            self.move_delay_ms = max(effective_floor, self.move_delay_ms - self.additive_decrease_ms)
            self.success_streak = 0

    def record_anomaly(self, _reason=""):
        pre_anomaly_move_delay = float(self.move_delay_ms)
        self.anomaly_count += 1
        self.success_streak = 0
        self.session_min_move_delay_ms = min(
            self.max_move_delay_ms,
            max(self.session_min_move_delay_ms, pre_anomaly_move_delay + 4.0),
        )
        self.move_delay_ms = min(
            self.max_move_delay_ms,
            max(
                self.session_min_move_delay_ms,
                pre_anomaly_move_delay * self.backoff_factor + self.backoff_offset_ms,
            ),
        )
        self.clipboard_timeout_backoff_ms = min(
            500.0,
            max(self.clipboard_timeout_backoff_ms * 1.5 + 40.0, 80.0),
        )
        return self.move_delay_ms

    def summary(self, environment_key="default", slot_count=0, **extra):
        if not self.copy_samples and self.anomaly_count == 0 and int(slot_count or 0) <= 0:
            return None
        p95_copy_ms = None
        if self.copy_samples:
            ordered = sorted(self.copy_samples)
            idx = min(len(ordered) - 1, int(math.ceil(len(ordered) * 0.95)) - 1)
            p95_copy_ms = round(float(ordered[idx]), 1)
        payload = {
            "environmentKey": str(environment_key or "default"),
            "convergedMoveDelayMs": round(float(self.move_delay_ms), 1),
            "p95CopyMs": p95_copy_ms,
            "slotCount": int(slot_count or len(self.copy_samples)),
            "anomalyCount": int(self.anomaly_count),
        }
        payload.update(extra)
        return payload


_CLIPBOARD_LOCK_BACKOFF_SCHEDULE = (0.004, 0.008, 0.012, 0.016)
_CLIPBOARD_LOCK_MAX_RETRIES = 30


def wait_for_clipboard_sequence_change(
    before_seq,
    before_text,
    pyperclip_module,
    *,
    get_seq_fn=None,
    timeout_seconds=0.12,
    allow_unchanged_text=False,
    is_running_fn=None,
    is_foreground_fn=None,
    poll_step_seconds=ADAPTIVE_CLIPBOARD_POLL_STEP_SECONDS,
    adaptive_controller=None,
    had_retry=False,
    record_sample=True,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
    failure_info=None,
):
    """事件驱动剪贴板等待：以短步进轮询序列号变化，变化即刻读取并返回，超时返回 None。"""
    timeout = max(0.0, float(timeout_seconds))
    step = max(0.0005, float(poll_step_seconds))
    if get_seq_fn is None or before_seq is None:
        if timeout > 0:
            sleep_fn(timeout)
        if is_running_fn is not None and not is_running_fn():
            if isinstance(failure_info, dict):
                failure_info["reason"] = "stopped"
            return None
        return check_clipboard_changed(
            before_seq, before_text, pyperclip_module, get_seq_fn=get_seq_fn, allow_unchanged_text=allow_unchanged_text
        )

    started = clock_fn()
    deadline = started + timeout
    paste_error_count = 0
    last_paste_error = ""
    seq_changed_seen = False
    while True:
        if is_running_fn is not None and not is_running_fn():
            if isinstance(failure_info, dict):
                failure_info["reason"] = "stopped"
            return None
        if is_foreground_fn is not None and not is_foreground_fn():
            if isinstance(failure_info, dict):
                failure_info["reason"] = "not-foreground"
            return None
        try:
            current_seq = get_seq_fn()
        except (TypeError, AttributeError, NameError):
            raise
        except Exception:
            current_seq = None
        if current_seq is not None and current_seq != before_seq:
            seq_changed_seen = True
            try:
                result = check_clipboard_changed(
                    before_seq,
                    before_text,
                    pyperclip_module,
                    get_seq_fn=lambda: current_seq,
                    allow_unchanged_text=allow_unchanged_text,
                )
            except (TypeError, AttributeError, NameError):
                raise
            except Exception as paste_err:
                paste_error_count += 1
                last_paste_error = str(paste_err)
                remaining = deadline - clock_fn()
                if paste_error_count > _CLIPBOARD_LOCK_MAX_RETRIES or remaining <= 0:
                    if isinstance(failure_info, dict):
                        failure_info.update({
                            "reason": "clipboard-locked",
                            "pasteErrors": paste_error_count,
                            "lastError": last_paste_error,
                            "seqChanged": True,
                        })
                    return None
                backoff_idx = min(paste_error_count - 1, len(_CLIPBOARD_LOCK_BACKOFF_SCHEDULE) - 1)
                backoff_wait = max(step, _CLIPBOARD_LOCK_BACKOFF_SCHEDULE[backoff_idx])
                sleep_fn(min(backoff_wait, remaining))
                continue
            if result is None:
                # Windows EmptyClipboard() 会先于 SetClipboardData() 递增剪贴板序列号，
                # 高频轮询若恰好读到空剪贴板窗口，必须继续等待至 deadline 而非立刻提前返回 None。
                remaining = deadline - clock_fn()
                if remaining <= 0:
                    if isinstance(failure_info, dict):
                        failure_info.update({
                            "reason": "clipboard-locked" if paste_error_count > 0 else "clipboard-empty",
                            "pasteErrors": paste_error_count,
                            "lastError": last_paste_error,
                            "seqChanged": True,
                        })
                    return None
                sleep_fn(min(max(step, 0.004), remaining))
                continue
            elapsed_ms = max(0.5, (clock_fn() - started) * 1000.0)
            if result != CLIPBOARD_TEXT_UNCHANGED and record_sample and adaptive_controller is not None:
                adaptive_controller.record_copy_success(elapsed_ms, had_retry=had_retry)
            return result
        remaining = deadline - clock_fn()
        if remaining <= 0:
            if isinstance(failure_info, dict):
                failure_info.update({
                    "reason": "clipboard-locked" if paste_error_count > 0 else ("clipboard-empty" if seq_changed_seen else "sequence-unchanged"),
                    "pasteErrors": paste_error_count,
                    "lastError": last_paste_error,
                    "seqChanged": seq_changed_seen,
                })
            return None
        sleep_fn(min(step, remaining))


def wait_for_frame_change_poll(
    check_changed_fn,
    *,
    timeout_seconds=0.18,
    poll_step_seconds=ADAPTIVE_FRAME_POLL_STEP_SECONDS,
    initial_wait_seconds=ADAPTIVE_FRAME_POLL_STEP_SECONDS,
    is_running_fn=None,
    sleep_fn=time.sleep,
    clock_fn=time.monotonic,
):
    """短步进画面变化确认：画面一变即刻放行，慢渲染/4K 机型最多等到 timeout_seconds。"""
    timeout = max(0.0, float(timeout_seconds))
    step = max(0.005, float(poll_step_seconds))
    started = clock_fn()
    deadline = started + timeout
    first_wait = min(max(0.0, float(initial_wait_seconds)), timeout)
    if first_wait > 0:
        sleep_fn(first_wait)
    while True:
        if is_running_fn is not None and not is_running_fn():
            return False
        if check_changed_fn():
            return True
        remaining = deadline - clock_fn()
        if remaining <= 0:
            return False
        sleep_fn(min(step, remaining))


def run_stash_tab_selector_subprocess(
    *,
    mode,
    stash_tab_selection,
    selector_script_path,
    is_running_fn,
    poll_interval_seconds=0.05,
    timeout_seconds=None,
):
    """受控执行 stash_tab_selector.py，使用临时目录并在退出时自动清理配置与日志。"""
    if timeout_seconds is None:
        timeout_seconds = 120.0 if stash_tab_selection.get("hasScrollbar") else 30.0
    process = None
    try:
        with tempfile.TemporaryDirectory(prefix=f"stash_tab_selector_{mode}_") as work_dir:
            config_path = os.path.join(work_dir, f"stash_tab_selector_{mode}.json")
            selector_output_path = os.path.join(work_dir, f"stash_tab_selector_{mode}.log")
            config = dict(stash_tab_selection)
            config["targetName"] = str((config.get("names") or {}).get("currency") or "")
            with open(config_path, "w", encoding="utf-8") as handle:
                json.dump(config, handle, ensure_ascii=False)
            timed_out = False
            with open(selector_output_path, "w+", encoding="utf-8", errors="replace") as selector_output:
                selector_env = dict(os.environ)
                for _thread_key in (
                    "OPENBLAS_NUM_THREADS",
                    "OMP_NUM_THREADS",
                    "MKL_NUM_THREADS",
                    "NUMEXPR_NUM_THREADS",
                ):
                    if not selector_env.get(_thread_key):
                        selector_env[_thread_key] = "1"
                process = subprocess.Popen(
                    [sys.executable, str(selector_script_path), "--mode", "select", "--config", config_path],
                    stdout=selector_output,
                    stderr=subprocess.STDOUT,
                    env=selector_env,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                deadline = time.monotonic() + float(timeout_seconds)
                while is_running_fn() and process.poll() is None:
                    if time.monotonic() >= deadline:
                        timed_out = True
                        break
                    time.sleep(poll_interval_seconds)
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=1)
                    except Exception:
                        process.kill()
                        process.wait(timeout=1)
                selector_output.flush()
                selector_output.seek(0)
                selector_output_text = selector_output.read()
            diagnostic = "\n".join(selector_output_text.splitlines()[-8:]).strip()
            if len(diagnostic) > 1200:
                diagnostic = diagnostic[-1200:]
            if timed_out:
                payload = {
                    "success": False,
                    "code": "selector-timeout",
                    "reason": f"仓库页识别超过 {timeout_seconds:.0f} 秒，已停止；请检查框选区域和滚动条设置",
                    "timedOut": True,
                }
                if diagnostic:
                    payload["diagnostic"] = diagnostic
                return payload
            line = next((item for item in reversed(selector_output_text.splitlines()) if item.startswith("RESULT ")), "")
            if line:
                response = json.loads(line[7:])
                response.setdefault("timedOut", False)
                return response
            return {
                "success": False,
                "reason": diagnostic or "识别器没有返回结果",
                "timedOut": False,
            }
    except Exception as error:
        return {
            "success": False,
            "reason": f"仓库页识别器启动失败：{error}",
            "code": "selector-startup-failed",
            "timedOut": False,
        }


def resolve_sibling_script(current_file, filename):
    """定位与当前脚本同目录下的内置辅助脚本。"""
    return str(Path(current_file).resolve().parent / filename)


# --- 物品占位（Footprint）统一解析与前缀剥离 ---

FOOTPRINT_MAP_CATEGORY_KEYS = frozenset({
    "map",
    "maps",
    "地图",
    "异界地图",
    "地圖",
    "異界地圖",
})

FOOTPRINT_ATLAS_MAP_CATEGORY_PATTERN = re.compile(
    r"^(?:maps?|地图|异界地图|地圖|異界地圖)(?:\s*[（(][^）)]+[）)]|\s+(?:low|mid|top|uber))?$",
    re.IGNORECASE,
)

FOOTPRINT_VISCERA_CATEGORY_KEYS = frozenset({"viscera", "内脏", "脏器", "臟器"})
FOOTPRINT_VISCERA_GRADE_PREFIXES = ("Greater ", "Lesser ", "高级 ", "次级 ", "高階 ", "低階 ")

FOOTPRINT_NAME_PREFIX_GROUPS = (
    ("quality", False, ("superior ", "精良的 ", "精良的")),
    ("fated", False, ("fated ", "命定的 ", "命定的", "命運的 ", "命運的", "命運 ", "命运 ")),
    ("synthesised", True, ("synthesised ", "忆境 ", "忆境", "憶境 ", "憶境", "追憶之 ", "追憶之", "追忆之 ", "追忆之")),
    ("vestigial", False, ("vestigial ", "退化的 ", "退化的", "退化 ", "退化", "殘存的 ", "殘存的", "殘存 ", "残存的 ", "残存的", "残存 ")),
    ("foulborn", False, ("foulborn ", "秽生的 ", "秽生 ", "秽生", "穢生的 ", "穢生 ", "穢生")),
    ("fractured", False, ("fractured ", "分裂的 ", "分裂的", "破裂的 ", "破裂的", "破碎的 ", "破碎的")),
    ("blighted", False, (
        "blight-ravaged ", "blighted ",
        "菌潮灭绝 ", "菌潮灭绝", "菌潮 ", "菌潮",
        "枯疫灭绝 ", "枯疫灭绝", "枯疫 ", "枯疫",
        "凋落蔓延的 ", "凋落蔓延的", "凋落的 ", "凋落的",
    )),
)

FOOTPRINT_CATEGORY_ALIAS_GROUPS = (
    ("靴子", "鞋子", "boots"),
    ("头部", "头盔", "頭部", "頭盔", "helmet", "helmets"),
    ("手套", "gloves"),
    ("胸甲", "身体护甲", "身體護甲", "body armour", "body armours", "bodyarmour"),
    ("戒指", "ring", "rings"),
    ("项链", "护身符", "護身符", "項鍊", "amulet", "amulets"),
    ("腰带", "腰帶", "belt", "belts"),
    ("珠宝", "珠寶", "星团珠宝", "星團珠寶", "jewel", "jewels", "cluster jewel", "cluster jewels"),
    ("深渊珠宝", "深淵珠寶", "abyss jewel", "abyss jewels", "abyssjewel"),
    (
        "药剂", "藥劑", "生命药剂", "生命藥劑", "魔力药剂", "魔力藥劑",
        "复合药剂", "複合藥劑", "混合药剂", "混合藥劑", "功能药剂", "功能藥劑",
        "暴击药剂", "暴擊藥劑", "flask", "flasks",
        "life flask", "life flasks", "lifeflask",
        "mana flask", "mana flasks", "manaflask",
        "hybrid flask", "hybrid flasks", "hybridflask",
        "utility flask", "utility flasks", "utilityflask",
        "critical utility flask", "critical utility flasks", "utilityflaskcritical",
    ),
    ("酊剂", "酊劑", "萃取物", "tincture", "tinctures"),
    ("技能宝石", "技能寶石", "主动技能宝石", "主動技能寶石", "active skill gem", "active skill gems", "skill gem", "skill gems"),
    ("辅助宝石", "輔助寶石", "support skill gem", "support skill gems", "support gem", "support gems"),
    ("命运卡", "命運卡", "divination card", "divination cards", "divinationcard"),
    ("地图", "异界地图", "地圖", "異界地圖", "map", "maps", "map key", "mapkey"),
    ("海图", "海圖", "chart", "charts", "deepwater chart", "deepwater charts", "deepwaterchart"),
    ("裂痕石", "裂隙石", "裂隙之石", "breachstone", "breachstones"),
    ("探险日志", "先祖秘藏日志", "探險日誌", "远征日志", "expedition logbook", "expedition logbooks", "expeditionlogbook"),
    ("契约书", "契约", "契約", "契約書", "contract", "contracts", "heist contract", "heist contracts", "heistcontract"),
    ("蓝图", "宏图", "藍圖", "blueprint", "blueprints", "heist blueprint", "heist blueprints", "heistblueprint"),
    ("饰品", "飾品", "trinket", "trinkets"),
    ("劫盗胸针", "赏金猎人胸针", "賞金獵人胸針", "劫盜胸針", "heist brooch", "heist brooches", "heist equipment reward", "heistequipmentreward"),
    ("劫盗工具", "赏金猎人工具", "賞金獵人工具", "劫盜工具", "heist tool", "heist tools", "heist equipment tool", "heistequipmenttool"),
    ("劫盗披风", "赏金猎人披风", "賞金獵人披風", "劫盜披風", "heist cloak", "heist cloaks", "heist equipment utility", "heistequipmentutility"),
    ("劫盗装备", "赏金猎人装备", "賞金獵人裝備", "劫盜裝備", "heist gear", "heist equipment weapon", "heistequipmentweapon"),
    ("培育器", "孕育石", "incubator", "incubators", "incubator stackable", "incubatorstackable"),
    ("遗钥", "宝库钥匙", "寶庫鑰匙", "遺鑰", "vault key", "vault keys", "vaultkey"),
    ("异界迷宫物品", "迷宫地图", "迷宮地圖", "異界迷宮物品", "labyrinth map item", "labyrinth map items", "labyrinthmapitem"),
    ("联盟石", "赛季石", "賽季石", "聯盟石", "leaguestone", "leaguestones"),
    ("不灭之火余烬", "不灭余烬", "不滅之火餘燼", "ember of the allflame", "embers of the allflame", "necropolis pack", "necropolispack"),
    ("胎赠", "孕育赠礼", "胎贈", "wombgift", "wombgifts", "brequel fruit", "brequelfruit"),
    ("圣域研究", "禁域研究", "聖域研究", "sanctum research", "itemised sanctum", "itemisedsanctum"),
    ("记忆", "回忆", "回憶", "記憶", "memory line", "memory lines", "memoryline"),
    ("匕首", "dagger", "daggers"),
    ("符纹匕首", "符文匕首", "符紋匕首", "rune dagger", "rune daggers", "runedagger"),
    ("法杖", "wand", "wands"),
    ("细剑", "細劍", "thrusting one hand sword", "thrusting one hand swords", "thrustingonehandsword"),
    ("钓竿", "鱼竿", "钓鱼竿", "釣魚竿", "釣竿", "魚竿", "fishing rod", "fishing rods", "fishingrod"),
    ("爪", "claw", "claws"),
    ("箭袋", "quiver", "quivers"),
    ("双手锤", "雙手錘", "雙手鎚", "two hand mace", "two hand maces", "twohandmace"),
    ("双手斧", "雙手斧", "two hand axe", "two hand axes", "twohandaxe"),
    ("征战长杖", "战杖", "戰杖", "征戰長杖", "warstaff", "warstaves"),
    ("尸体", "灵柩", "靈柩", "屍體", "corpse", "corpses", "itemised corpse", "itemised corpses", "itemisedcorpse"),
    ("内脏", "脏器", "臟器", "viscera"),
    # 以下为可变占位类别：仅用于同类底材索引隔离，不会向 catalog.categories 注入任何固定尺寸兜底。
    ("盾", "盾牌", "shield", "shields"),
    ("单手剑", "單手劍", "one hand sword", "one hand swords", "onehandsword"),
    ("双手剑", "雙手劍", "two hand sword", "two hand swords", "twohandsword"),
    ("单手斧", "單手斧", "one hand axe", "one hand axes", "onehandaxe"),
    ("单手锤", "單手錘", "單手鎚", "one hand mace", "one hand maces", "onehandmace"),
    ("权杖", "權杖", "短杖", "sceptre", "sceptres"),
    ("弓", "bow", "bows"),
    ("长杖", "長杖", "staff", "staves"),
    ("地图碎片", "地圖碎片", "map fragment", "map fragments", "mapfragment"),
    ("通货", "通貨", "可堆叠通货", "可堆疊通貨", "currency", "stackable currency", "stackablecurrency"),
    ("地心探索可堆叠可插入通货", "掘獄可堆疊有插槽通貨", "delve stackable socketable currency", "delvestackablesocketablecurrency", "delvesocketablecurrency"),
    ("遗物", "遺物", "圣物", "聖物", "relic", "relics"),
    ("雕像", "魔偶", "idol", "idols", "atlas relic", "atlas relics", "atlasrelic", "atlasrelics"),
    ("移植物", "接肢", "graft", "grafts"),
    ("雾隐物品", "壟罩物品", "enshrouded item", "enshrouded items", "cocooned item", "cocooneditem"),
)


def normalize_footprint_text(value):
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).strip().casefold().split())


def footprint_key(category, name):
    normalized_name = normalize_footprint_text(name)
    if not normalized_name:
        return ""
    return "{}\x1f{}".format(normalize_footprint_text(category) or "*", normalized_name)


def valid_footprint(value, max_width=12, max_height=12):
    if not isinstance(value, dict):
        return None
    width, height = value.get("width"), value.get("height")
    if isinstance(width, bool) or isinstance(height, bool):
        return None
    if not isinstance(width, int) or not isinstance(height, int):
        return None
    return {"width": width, "height": height} if 1 <= width <= max_width and 1 <= height <= max_height else None


FOOTPRINT_CATEGORY_EQUIVALENTS = {}
for _group in FOOTPRINT_CATEGORY_ALIAS_GROUPS:
    _normalized_group = tuple(dict.fromkeys(normalize_footprint_text(alias) for alias in _group if normalize_footprint_text(alias)))
    for _key in _normalized_group:
        FOOTPRINT_CATEGORY_EQUIVALENTS[_key] = _normalized_group


def allowed_footprint_categories(normalized_category):
    if not normalized_category:
        return ()
    equivalents = FOOTPRINT_CATEGORY_EQUIVALENTS.get(normalized_category)
    if equivalents:
        return equivalents
    if FOOTPRINT_ATLAS_MAP_CATEGORY_PATTERN.fullmatch(normalized_category):
        return FOOTPRINT_CATEGORY_EQUIVALENTS.get("地图", ("map", "maps", "地图", "异界地图"))
    return (normalized_category,)


def strip_viscera_grade_prefix(value):
    text = " ".join(str(value or "").split()).strip()
    if not text:
        return ""
    lowered = text.casefold()
    for prefix in FOOTPRINT_VISCERA_GRADE_PREFIXES:
        if lowered.startswith(prefix.casefold()):
            stripped = text[len(prefix):].strip()
            if stripped:
                return stripped
    return ""


def strip_footprint_name_prefixes_preserve_case(value, *, is_map=False):
    """剥离显示修饰前缀并保留原始大小写，返回按剥离层数递增的候选列表。"""
    original = " ".join(unicodedata.normalize("NFKC", str(value or "")).strip().split())
    if not original:
        return []
    candidates = []
    seen = {original.casefold()}
    current = original
    used_groups = set()
    for _ in range(4):
        current_folded = current.casefold()
        matched = False
        for group_id, skip_if_map, prefixes in FOOTPRINT_NAME_PREFIX_GROUPS:
            if group_id in used_groups:
                continue
            for prefix in prefixes:
                if not current_folded.startswith(prefix):
                    continue
                inner = current[len(prefix):].strip()
                inner_folded = inner.casefold()
                if not inner:
                    continue
                if skip_if_map and (is_map or inner_folded in ("map", "地图", "地圖")):
                    continue
                used_groups.add(group_id)
                current = inner
                if inner_folded not in seen:
                    seen.add(inner_folded)
                    candidates.append(inner)
                matched = True
                break
            if matched:
                break
        if not matched:
            break
    return candidates


def strip_footprint_name_prefixes(value, *, is_map=False):
    """剥离显示修饰前缀（精良的/命定的/忆境/退化/秽生/分裂的/菌潮等），返回归一化小写候选列表。"""
    return [candidate.casefold() for candidate in strip_footprint_name_prefixes_preserve_case(value, is_map=is_map)]


def is_map_footprint_category(normalized_category):
    return bool(
        normalized_category
        and (
            normalized_category in FOOTPRINT_MAP_CATEGORY_KEYS
            or FOOTPRINT_ATLAS_MAP_CATEGORY_PATTERN.fullmatch(normalized_category)
        )
    )


def resolve_category_footprint(category, categories, *, max_width=12, max_height=12):
    if not isinstance(categories, dict) or not categories:
        return None
    normalized_category = normalize_footprint_text(category)
    if not normalized_category:
        return None
    direct = valid_footprint(categories.get(normalized_category), max_width=max_width, max_height=max_height)
    if direct:
        return direct
    for alias in allowed_footprint_categories(normalized_category):
        footprint = valid_footprint(categories.get(alias), max_width=max_width, max_height=max_height)
        if footprint:
            return footprint
    return None


def magic_english_head_candidates(search_name):
    """剥离英文魔法名中的 ' of ...' 后缀，仅返回前缀+底材段候选，避免后缀词反杀底材。"""
    idx = search_name.find(" of ")
    if idx > 0:
        head = search_name[:idx].strip()
        return [head] if head else []
    return [search_name] if search_name else []


def _match_magic_catalog_footprint(item, catalog, normalized_category, *, max_width=12, max_height=12):
    """仅对单行魔法物品在同类别底材集合中做词尾对齐的无歧义底材匹配，禁止跨类匹配命运卡/宝石/灵柩。"""
    if item.get("ambiguousBase"):
        return None
    items = catalog.get("items", {})
    if not isinstance(items, dict) or not items or not normalized_category:
        return None
    raw_name = str(item.get("name") or "").strip()
    raw_base = str(item.get("baseName") or "").strip()
    # 仅处理单行物品（已鉴定稀有/传奇两行物品第二行已是完整底材名，不做后缀/魔法匹配）。
    if raw_base and raw_name and normalize_footprint_text(raw_base) != normalize_footprint_text(raw_name):
        return None
    rarity = "".join(str(item.get("rarity") or "").split()).casefold()
    # 仅允许魔法或未标明稀有度（如直调）进入；明确为稀有/传奇/普通/通货等绝不走魔法匹配。
    if rarity not in ("", "magic", "魔法"):
        return None
    base_candidate = raw_base or raw_name
    if not base_candidate:
        return None
    is_map = is_map_footprint_category(normalized_category)
    stripped_list = strip_footprint_name_prefixes(base_candidate, is_map=is_map)
    search_name = stripped_list[-1] if stripped_list else normalize_footprint_text(base_candidate)
    if not search_name:
        return None
    strict_known = bool(catalog.get("strictKnownItems"))
    allowed_categories = set(allowed_footprint_categories(normalized_category))
    has_categorized_items = any(
        isinstance(key, str) and "\x1f" in key and not key.startswith("*\x1f")
        for key in items
    )

    scoped_entries = []
    for key, raw_fp in items.items():
        if not isinstance(key, str) or "\x1f" not in key:
            continue
        key_category, key_name = key.split("\x1f", 1)
        if not key_name:
            continue
        if has_categorized_items:
            if key_category not in allowed_categories:
                continue
        elif key_category != "*" and key_category not in allowed_categories:
            continue
        fp = valid_footprint(raw_fp, max_width=max_width, max_height=max_height)
        if fp:
            scoped_entries.append((key_name, fp))
    if not scoped_entries:
        return None

    # 1. CJK 魔法装备：优先匹配词尾底材（单前/单后/一前一片/双前缀，紧邻前缀结尾为空格/的/之），
    #    未命中时再匹配双后缀实验底材（MagicNameSuffixSuffix: "{0} {1} {2}"）的头部空白边界。
    if any("\u3400" <= ch <= "\u9fff" for ch in search_name):
        if strict_known:
            return None
        matches = []
        for key_name, fp in scoped_entries:
            if len(key_name) < 2 or not any("\u3400" <= ch <= "\u9fff" for ch in key_name):
                continue
            if search_name == key_name:
                matches.append((len(key_name), fp))
            elif search_name.endswith(key_name) and len(search_name) > len(key_name):
                preceding = search_name[len(search_name) - len(key_name) - 1]
                if preceding in (" ", "的", "之"):
                    matches.append((len(key_name), fp))
        if not matches and has_categorized_items:
            for key_name, fp in scoped_entries:
                if len(key_name) < 2 or not any("\u3400" <= ch <= "\u9fff" for ch in key_name):
                    continue
                if (
                    search_name.startswith(key_name)
                    and len(search_name) > len(key_name)
                    and search_name[len(key_name)].isspace()
                    and search_name[len(key_name):].strip()
                ):
                    matches.append((len(key_name), fp))
        if matches:
            longest = max(length for length, _ in matches)
            dims = {(fp["width"], fp["height"]) for length, fp in matches if length == longest}
            if len(dims) == 1:
                width, height = next(iter(dims))
                return {"width": width, "height": height}
        return None

    # 2. 英文魔法装备：先剥离 trailing ' of ...' 后缀，再仅允许同类别词尾空格边界对齐匹配
    for head in magic_english_head_candidates(search_name):
        matches = []
        for key_name, fp in scoped_entries:
            if any("\u3400" <= ch <= "\u9fff" for ch in key_name):
                continue
            if is_map and strict_known and key_name == "map" and head != "map":
                continue
            if head == key_name or (head.endswith(key_name) and len(head) > len(key_name) and head[len(head) - len(key_name) - 1] == " "):
                matches.append((len(key_name), fp))
        if matches:
            longest = max(length for length, _ in matches)
            dims = {(fp["width"], fp["height"]) for length, fp in matches if length == longest}
            if len(dims) == 1:
                width, height = next(iter(dims))
                return {"width": width, "height": height}
            return None
    return None


def resolve_item_footprint_common(item, catalog, *, allow_map_item_fallback=False, max_width=12, max_height=12):
    if not isinstance(item, dict) or not isinstance(catalog, dict) or catalog.get("schemaVersion") != 1:
        return None
    if item.get("ambiguousBase"):
        return None
    items = catalog.get("items", {})
    categories = catalog.get("categories", {})
    if not isinstance(items, dict) or not isinstance(categories, dict):
        return None
    category = item.get("category", "")
    normalized_category = normalize_footprint_text(category)
    is_map = is_map_footprint_category(normalized_category)
    category_aliases = allowed_footprint_categories(normalized_category)
    allowed_set = set(category_aliases)
    has_categorized_items = any(
        isinstance(key, str) and "\x1f" in key and not key.startswith("*\x1f")
        for key in items
    )
    is_magic_alias_guess = bool(item.get("magicAliasMatch"))
    raw_names = [item.get("baseName", ""), item.get("name", "")]

    def _lookup_exact(candidate_name, *, require_category_match=False):
        norm_candidate = normalize_footprint_text(candidate_name)
        if not norm_candidate:
            return None
        for cat_alias in category_aliases:
            footprint = valid_footprint(items.get(footprint_key(cat_alias, norm_candidate)), max_width=max_width, max_height=max_height)
            if footprint:
                return footprint
        if require_category_match and has_categorized_items and allowed_set:
            return None
        return valid_footprint(items.get(footprint_key("", norm_candidate)), max_width=max_width, max_height=max_height)

    # 1. 原始底材/名称直接精确命中（最高优先级，避免误剥离真实底材名；若 baseName 来自无类别魔法别名推测则必须同类别匹配）
    for idx, raw_name in enumerate(raw_names):
        footprint = _lookup_exact(raw_name, require_category_match=(idx == 0 and is_magic_alias_guess))
        if footprint:
            return footprint

    # 2. 内脏等阶前缀剥离（高级/次级/Greater/Lesser）
    if not normalized_category or normalized_category in FOOTPRINT_VISCERA_CATEGORY_KEYS:
        for raw_name in raw_names:
            stripped = strip_viscera_grade_prefix(raw_name)
            if stripped:
                footprint = _lookup_exact(stripped)
                if footprint:
                    return footprint

    # 3. 通用显示/修饰前缀剥离（精良的/命定的/忆境/退化/秽生/分裂的等，支持多层叠加与未鉴定单行装备）
    for raw_name in raw_names:
        for stripped in strip_footprint_name_prefixes(raw_name, is_map=is_map):
            footprint = _lookup_exact(stripped)
            if footprint:
                return footprint

    # 4. 固定占位类别兜底（仅查目录中确认统一占位的类别及其官方同义别名；空目录与 strictKnownItems 不盲猜）
    category_footprint = resolve_category_footprint(category, categories, max_width=max_width, max_height=max_height)
    if category_footprint:
        return category_footprint

    # 5. 同类别单行魔法物品词尾对齐无歧义底材匹配
    magic_footprint = _match_magic_catalog_footprint(
        item, catalog, normalized_category, max_width=max_width, max_height=max_height
    )
    if magic_footprint:
        return magic_footprint

    # 6. 国际服/汉化地图 1x1 目录确认兜底
    if allow_map_item_fallback and is_map:
        for map_key in (footprint_key("", "map"), footprint_key("", "地图")):
            if valid_footprint(items.get(map_key), max_width=max_width, max_height=max_height) == {"width": 1, "height": 1}:
                return {"width": 1, "height": 1}
        for map_cat in ("map", "地图", "异界地图"):
            if valid_footprint(categories.get(map_cat), max_width=max_width, max_height=max_height) == {"width": 1, "height": 1}:
                return {"width": 1, "height": 1}
    return None
