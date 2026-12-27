#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""背包安全入库：双界面检测、剪贴板识别、黑名单与安全停止。"""

import argparse
import ctypes
from ctypes import wintypes
import hashlib
import io
import json
import math
import os
import re
import signal
import sys
import time
import traceback
import queue
import threading
import unicodedata
import uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from poe_runtime_common import (  # noqa: E402
    FOOTPRINT_VISCERA_CATEGORY_KEYS as VISCERA_FOOTPRINT_CATEGORIES,
    FOOTPRINT_VISCERA_GRADE_PREFIXES as VISCERA_GRADE_PREFIXES,
    allowed_footprint_categories,
    create_screen_capturer,
    footprint_key,
    is_excluded_poe2_process_name,
    is_excluded_poe2_window_title,
    is_map_footprint_category,
    magic_english_head_candidates,
    mss_capture_context,
    normalize_footprint_text,
    normalized_copied_item_name,
    resolve_item_footprint_common,
    strip_footprint_name_prefixes,
    strip_footprint_name_prefixes_preserve_case,
    strip_viscera_grade_prefix,
    valid_footprint,
)


def enable_per_monitor_dpi_awareness():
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

try:
    if sys.version_info >= (3, 7):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    elif sys.platform == "win32":
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8", errors="replace")
except Exception:
    pass

import faulthandler

faulthandler.enable()

cv2 = mss = np = keyboard = mouse = Key = Button = None
try:
    import pyperclip
except ImportError:
    pyperclip = None
DEPENDENCY_ERROR = ""


def ensure_scan_vision_dependencies():
    global mss, np, DEPENDENCY_ERROR
    if mss is not None and np is not None:
        return True
    try:
        if mss is None:
            import mss as _mss
            mss = _mss
        if np is None:
            import numpy as _np
            np = _np
        return True
    except ImportError as exc:
        DEPENDENCY_ERROR = str(exc)
        return False


def ensure_vision_dependencies():
    global cv2, mss, np, DEPENDENCY_ERROR
    if cv2 is not None and mss is not None and np is not None:
        return True
    try:
        if cv2 is None:
            import cv2 as _cv2
            try:
                _cv2.setNumThreads(1)
            except Exception:
                pass
            cv2 = _cv2
        return ensure_scan_vision_dependencies()
    except ImportError as exc:
        DEPENDENCY_ERROR = str(exc)
        return False


def ensure_input_dependencies():
    global pyperclip, keyboard, mouse, Key, Button, DEPENDENCY_ERROR
    if (pyperclip is not None and keyboard is not None and mouse is not None
            and Key is not None and Button is not None):
        return True
    try:
        if pyperclip is None:
            import pyperclip as _pyperclip
            pyperclip = _pyperclip
        if keyboard is None or mouse is None or Key is None or Button is None:
            from pynput import keyboard as _keyboard, mouse as _mouse
            from pynput.keyboard import Key as _Key
            from pynput.mouse import Button as _Button
            if keyboard is None:
                keyboard = _keyboard
            if mouse is None:
                mouse = _mouse
            if Key is None:
                Key = _Key
            if Button is None:
                Button = _Button
        return True
    except ImportError as exc:
        DEPENDENCY_ERROR = str(exc)
        return False


GAME_WINDOW_TITLES = ("流放之路", "Path of Exile", "流亡黯道")
_game_window_titles_cache = GAME_WINDOW_TITLES
_game_window_titles_mtime_ns = None
GAME_WINDOW_PROCESS_NAMES = ("PathOfExile.exe", "PathOfExile_x64.exe", "PathOfExileSteam.exe", "PathOfExile_x64Steam.exe", "PathOfExileEGS.exe", "PathOfExile_x64EGS.exe", "PathOfExile_x64Tencent.exe", "PathOfExileTencent.exe", "PathOfExile_KG.exe", "PathOfExile_x64_KG.exe", "PathOfExile_x64KG.exe", "PathOfExile_x64Garena.exe", "PathOfExileGarena.exe", "PathOfExileTW.exe", "PathOfExile_x64TW.exe")
_game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_game_window_process_names_mtime_ns = None
VALID_BLACKLIST_FIELDS = ("name", "baseName", "category")
VALID_BLACKLIST_MATCH_MODES = ("contains", "exact")
OPERATION_DELAY_DEFAULT_MS = 40
COPY_ATTEMPTS = 1
MODIFIER_SETTLE_SECONDS = 0.02
KEY_HOLD_SECONDS = 0.015
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01
CLIPBOARD_RESPONSE_MIN_SECONDS = 0.01
STASH_SETTLE_SECONDS = 0.01
UNIQUE_TRANSFER_INITIAL_SETTLE_SECONDS = 0.08
UNIQUE_TRANSFER_CONFIRM_POLL_SECONDS = 0.06
UNIQUE_TRANSFER_CONFIRM_ATTEMPTS = 4
UNIQUE_TRANSFER_COPY_TIMEOUT_SECONDS = 0.055
VK_SHIFT = 0x10
VK_CONTROL = 0x11
VK_C = 0x43
EXTRA_INVENTORY_MAX_COLUMNS = 6
ADAPTIVE_MIN_MOVE_DELAY_MS = 6.0
ADAPTIVE_DEFAULT_START_MOVE_DELAY_MS = 24.0
ADAPTIVE_STABLE_STREAK_STEP = 8
ADAPTIVE_DIRECT_STABLE_STREAK_STEP = 10
ADAPTIVE_ADDITIVE_DECREASE_MS = 2.0
ADAPTIVE_DIRECT_ADDITIVE_DECREASE_MS = 1.5
ADAPTIVE_BACKOFF_FACTOR = 1.35
ADAPTIVE_BACKOFF_OFFSET_MS = 4.0
CLIPBOARD_POLL_INTERVAL_SECONDS = 0.0015
RATE_LIMIT_MIN_INTERVAL_MS = 28.0
RATE_LIMIT_BURST_CAPACITY = 18.0
RATE_LIMIT_REFILL_PER_SEC = 26.0
DIRECT_CLICK_TAIL_SETTLE_MIN_SECONDS = 0.055
MULTISLOT_RESCAN_SETTLE_SECONDS = 0.015
CURSOR_PARK_SETTLE_SECONDS = 0.02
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


def is_ctrl_pressed():
    if sys.platform != "win32":
        return True
    try:
        return bool(ctypes.windll.user32.GetAsyncKeyState(VK_CONTROL) & 0x8000)
    except Exception:
        return False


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
    raw = str(title or "").strip()
    if not raw or is_excluded_poe2_window_title(raw):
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


_hwnd_match_cache = {}
HWND_MATCH_CACHE_TTL_SECONDS = 2.0


def _window_title(hwnd):
    user32 = ctypes.windll.user32
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextLengthW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value.strip()


def window_matches_game(hwnd):
    if not hwnd:
        return False
    title = _window_title(hwnd)
    if game_window_title_priority(title) < 0:
        return False
    process_names = tuple(name.casefold() for name in game_window_process_names())
    now = time.monotonic()
    cached = _hwnd_match_cache.get(int(hwnd))
    if cached and cached[0] == title and cached[1] == process_names and (now - cached[3]) < HWND_MATCH_CACHE_TTL_SECONDS:
        return cached[2]
    proc = window_process_name(hwnd)
    matched = not is_excluded_poe2_process_name(proc) and proc in set(process_names)
    if len(_hwnd_match_cache) > 64:
        _hwnd_match_cache.clear()
    _hwnd_match_cache[int(hwnd)] = (title, process_names, matched, now)
    return matched
is_running = True
runtime_stop_reason = ""
_current_run_id = ""
_emit_lock = threading.Lock()


def emit(event, **payload):
    body = {"event": event, **payload}
    if _current_run_id and "runId" not in body:
        body["runId"] = _current_run_id
    with _emit_lock:
        print("EVENT " + json.dumps(body, ensure_ascii=False), flush=True)


def error_event(mode):
    if mode == "detect":
        return "detection-error"
    return "inventory-scan-error" if mode == "scan" else "stash-error"


def normalize_operation_delay(value=None):
    try:
        delay = float(OPERATION_DELAY_DEFAULT_MS if value is None else value)
        if not math.isfinite(delay) or delay < 0:
            delay = OPERATION_DELAY_DEFAULT_MS
    except (TypeError, ValueError):
        delay = OPERATION_DELAY_DEFAULT_MS
    return delay


def advance_empty_streak(current, copy_status):
    return current + 1 if copy_status == "empty" else 0


def signal_handler(_signum, _frame):
    global is_running
    is_running = False


signal.signal(signal.SIGINT, signal_handler)
signal.signal(signal.SIGTERM, signal_handler)


def parse_viscera_header(lines, category, runtime):
    # Viscera has one base name, one body-slot line and no rarity field.
    if len(lines) < 7 or (lines[2], lines[4], lines[6]) != ("--------",) * 3:
        return None
    if lines[3] not in ("Head", "Torso", "Upper Limb", "Lower Limb", "头部", "頭", "躯干", "軀幹", "上肢", "下肢"):
        return None
    item_level = re.fullmatch(r"(?:##\s+)?(?:Item Level|物品等级|物品等級)\s*[:：]\s*([0-9]{1,3})", lines[5])
    if not item_level or int(item_level.group(1)) < 1:
        return None
    raw_name = lines[1]
    clean_name = re.sub(r"\[[^\[\]]*\]", "", raw_name).strip()
    if not clean_name or re.search(r"[{}:：]", clean_name):
        return None
    international = runtime.get("serverId") == "international"
    graded_names = set()
    for template in runtime.get("visceraNameTemplates", []):
        for locale in ("en", "cn", "tw"):
            prefix, placeholder, suffix = template.get(locale, "").partition("{0}")
            if placeholder and (prefix or suffix) and clean_name.startswith(prefix) and clean_name.endswith(suffix):
                base = clean_name[len(prefix):len(clean_name) - len(suffix)].strip()
                if base:
                    graded_names.add((base, template["en"]))
    if len(graded_names) > 1:
        return None
    raw_base, english_name = next(iter(graded_names), (clean_name, "{0}"))
    base_name = runtime.get("nameAliases", {}).get(raw_base, raw_base)
    if international and re.search(r"[\u3400-\u9fff]", base_name):
        return None
    return {
        "category": "Viscera" if international else category,
        "rarity": "",
        "name": english_name.replace("{0}", base_name) if international else clean_name,
        "baseName": base_name,
        "itemLevel": int(item_level.group(1)),
        "originalHeader": {"category": category, "name": raw_name, "baseName": raw_base}
    }


def resolve_prefixed_item_name(name, templates, resolve_inner, used=None):
    used = set() if used is None else used
    results = set()
    for template in templates or ():
        template_id = template.get("id")
        english = template.get("en", "")
        if not template_id or template_id in used or "{0}" not in english:
            continue
        seen_inner = set()
        for locale in ("cn", "tw"):
            pattern = template.get(locale, "")
            prefix, placeholder, suffix = pattern.partition("{0}")
            if not placeholder or not (prefix or suffix):
                continue
            if not name.startswith(prefix) or not name.endswith(suffix):
                continue
            inner = name[len(prefix):len(name) - len(suffix) if suffix else None].strip()
            if not inner or inner in seen_inner:
                continue
            seen_inner.add(inner)
            direct = resolve_inner(inner)
            if direct:
                results.add(english.replace("{0}", direct, 1))
                continue
            nested = resolve_prefixed_item_name(inner, templates, resolve_inner, used | {template_id})
            if nested:
                results.add(english.replace("{0}", nested, 1))
    return next(iter(results)) if len(results) == 1 else None


RARITY_VALUE_ALIASES = {
    "普通": "Normal",
    "魔法": "Magic",
    "稀有": "Rare",
    "传奇": "Unique",
    "傳奇": "Unique",
    "通货": "Currency",
    "通貨": "Currency",
    "宝石": "Gem",
    "寶石": "Gem",
    "命运卡": "Divination Card",
    "命運卡": "Divination Card",
    "任务": "Quest",
    "任務": "Quest",
    "使命": "Quest",
}

INTERNATIONAL_CURRENCY_FALLBACK_ALIASES = {
    "開創者的崇高石": "Originator's Exalted Orb",
    "起源者的崇高石": "Originator's Exalted Orb",
    "遠古崇高石": "Primordial Exalted Orb",
    "远古崇高石": "Primordial Exalted Orb",
}


localization_snapshot = {}


def apply_runtime_localization_snapshot(config):
    global localization_snapshot
    cfg = config if isinstance(config, dict) else {}
    raw_snapshot = cfg.get("localizationSnapshot")
    snapshot = dict(raw_snapshot) if isinstance(raw_snapshot, dict) else {}
    raw_python_rules = cfg.get("pythonRules")
    if isinstance(raw_python_rules, dict) and not isinstance(snapshot.get("pythonRules"), dict):
        snapshot["pythonRules"] = dict(raw_python_rules)
    localization_snapshot = snapshot
    return localization_snapshot


def parse_item_header(text):
    runtime = globals().get("localization_snapshot", {})
    python_rules = runtime.get("pythonRules") if isinstance(runtime, dict) else None
    decoration_rules = python_rules.get("decoration") if isinstance(python_rules, dict) else None
    clean_item_name = globals().get("normalized_copied_item_name")
    default_intl_currency_aliases = globals().get("INTERNATIONAL_CURRENCY_FALLBACK_ALIASES", {})
    extra_intl_currency_aliases = (
        python_rules.get("internationalCurrencyFallbackAliases")
        if isinstance(python_rules, dict)
        else None
    )
    intl_currency_fallback_aliases = (
        {**default_intl_currency_aliases, **extra_intl_currency_aliases}
        if isinstance(extra_intl_currency_aliases, dict) and extra_intl_currency_aliases
        else default_intl_currency_aliases
    )
    lines = [line.strip() for line in str(text or "").splitlines() if line.strip()]
    lines = ["--------" if re.fullmatch(r"-{3,}", line) else line for line in lines]
    if lines:
        viscera = re.fullmatch(r"(?:Item Class|物品类别|物品种类|物品種類|物品類別)\s*[:：]\s*(Viscera|内脏|臟器)", lines[0])
        if viscera:
            return parse_viscera_header(lines, viscera.group(1), runtime)
    original_header = None
    unresolved_localized_name = False
    if runtime.get("serverId") == "international":
        structure = runtime.get("structureAliases", {})
        names = runtime.get("nameAliases", {})
        converted = []
        in_header = True
        rarity = ""
        category = ""
        raw_names = []
        canonical_names = []
        original_fields = {}
        map_prefixes = {"菌潮": "Blighted ", "菌潮灭绝": "Blight-ravaged ", "菌潮滅絕": "Blight-ravaged ",
                        "凋落的": "Blighted ", "凋落蔓延的": "Blight-ravaged "}
        for line in lines:
            if line == "--------":
                in_header = False
            field = re.match(r"^(?:##\s+)?([^:：]+)[:：]\s*(.*)$", line)
            raw_label = field.group(1).strip() if field else ""
            label = structure.get(raw_label.replace(" ", ""), raw_label)
            if field and (not in_header or label in ("Item Class", "Rarity")):
                raw_value = field.group(2)
                if in_header and label == "Rarity":
                    value = RARITY_VALUE_ALIASES.get(raw_value, structure.get(raw_value, raw_value))
                    rarity = value
                    original_fields["rarity"] = raw_value
                else:
                    value = structure.get(raw_value, raw_value)
                    if in_header and label == "Item Class":
                        category = value
                        original_fields["category"] = raw_value
                line = label + ": " + value
            elif in_header and rarity:
                if not re.sub(r"\[[^\[\]]*\]", "", line).strip():
                    continue
                is_currency_item = category == "Stackable Currency" or rarity == "Currency"
                clean_name = (
                    clean_item_name(
                        line,
                        strip_fullwidth_brackets=is_currency_item,
                        decoration_rules=decoration_rules,
                    )
                    if callable(clean_item_name)
                    else re.sub(r"\[[^\[\]]*\]", "", line).strip()
                )
                if not clean_name:
                    continue
                if field and clean_name not in names:
                    heist_prefix = {"Contracts": "Contract:", "Blueprints": "Blueprint:"}.get(category)
                    if not heist_prefix or not clean_name.startswith(heist_prefix) or not field.group(2):
                        continue
                raw_names.append(line)
                canonical = names.get(clean_name, clean_name)
                if canonical == clean_name and category == "Stackable Currency" and rarity == "Currency":
                    canonical = intl_currency_fallback_aliases.get(clean_name, canonical)
                def resolve_tiered_map(candidate):
                    if category != "Maps":
                        return None
                    tiered_map = re.fullmatch(
                        r"(菌潮灭绝|菌潮滅絕|菌潮|凋落蔓延的|凋落的)?\s*(?:地图|地圖)\s*[（(]\s*(?:(?:阶级|階級)\s*([1-9][0-9]?)|([1-9][0-9]?)\s*[阶階])\s*[）)]",
                        candidate)
                    if not tiered_map:
                        return None
                    prefix = map_prefixes.get(tiered_map.group(1), "")
                    tier = tiered_map.group(2) or tiered_map.group(3)
                    return f"{prefix}Map (Tier {tier})"
                if canonical == clean_name:
                    canonical = resolve_tiered_map(clean_name) or canonical
                if canonical == clean_name and re.search(r"[\u3400-\u9fff]", clean_name):
                    prefixed = resolve_prefixed_item_name(
                        clean_name,
                        runtime.get("itemNamePrefixTemplates", []),
                        lambda inner: resolve_tiered_map(inner) or (names.get(inner) if inner in names else None)
                    )
                    if prefixed:
                        canonical = prefixed
                if rarity == "Magic" and canonical == clean_name:
                    matches = [(alias, en) for alias, en in names.items() if alias and alias in clean_name]
                    longest = max((len(alias) for alias, _ in matches), default=0)
                    candidates = {en for alias, en in matches if len(alias) == longest}
                    if len(candidates) == 1:
                        canonical = next(iter(candidates))
                line = canonical
                canonical_names.append(canonical)
            converted.append(line)
        # A rare random name may remain Chinese; a base identity may not,
        # except uncataloged stackable currency which is checked against blacklist risk before stashing.
        if canonical_names and re.search(r"[\u3400-\u9fff]", canonical_names[-1]):
            if category == "Stackable Currency" and rarity == "Currency" and len(canonical_names) == 1:
                unresolved_localized_name = True
            else:
                return None
        original_header = {**original_fields, "name": raw_names[0] if raw_names else "", "baseName": raw_names[-1] if len(raw_names) > 1 else ""}
        lines = converted
    category_pattern = re.compile(r"^(?:物品类别|物品种类|物品種類|物品類別|Item Class)\s*[:：]\s*(.*)$")
    rarity_pattern = re.compile(r"^(?:稀\s*有\s*度|Rarity)\s*[:：]\s*(.*)$")
    category_match = next(((i, m) for i, line in enumerate(lines)
                           if (m := category_pattern.match(line))), None)
    rarity_match = next(((i, m) for i, line in enumerate(lines)
                         if (m := rarity_pattern.match(line))), None)
    if category_match is None or rarity_match is None:
        return None
    category_index, category_re = category_match
    rarity_index, rarity_re = rarity_match
    category = category_re.group(1).strip()
    rarity_value = rarity_re.group(1).strip()
    rarity_key = "".join(rarity_value.split()).casefold()
    rarity = "unique" if rarity_key in ("传奇", "傳奇", "unique") else rarity_value
    header = canonical_names if original_header is not None else []
    if original_header is None:
        is_currency_item = (
            rarity_key in ("通货", "通貨", "currency")
            or category.casefold() in ("可堆叠通货", "可堆疊通貨", "stackable currency")
        )
        raw_header = []
        for line in lines[rarity_index + 1:]:
            if line == "--------":
                break
            if ":" not in line:
                cleaned = (
                    clean_item_name(
                        line,
                        strip_fullwidth_brackets=is_currency_item,
                        decoration_rules=decoration_rules,
                    )
                    if callable(clean_item_name)
                    else line
                )
                header.append(cleaned or line)
                raw_header.append(line)
        if raw_header and header != raw_header:
            original_header = {
                "category": category,
                "name": raw_header[0],
                "baseName": raw_header[1] if len(raw_header) > 1 else "",
            }
    if not category or not header:
        return None
    item_level = 0
    item_tier = None
    is_corrupted = False
    is_mirrored = False
    is_unmodifiable = False
    is_unidentified = False
    for line in lines:
        plain_line = re.sub(r"^##\s+", "", line)
        tier_match = re.fullmatch(r"(?:Item Tier|物品阶级|物品階級)\s*[：:]\s*([0-9]+)\s*", plain_line)
        if tier_match:
            value = int(tier_match.group(1))
            if 0 < value <= 9007199254740991:
                item_tier = value
        level_match = re.match(r"^(?:Item Level|物品等级|物品等級)\s*[：:]\s*([0-9]+)\b", plain_line)
        if level_match:
            try:
                item_level = int(level_match.group(1))
            except (TypeError, ValueError):
                item_level = 0
        elif plain_line in ("已腐化", "已汙染", "已污染", "二次腐化", "二次汙染", "二次污染", "Corrupted", "Twice Corrupted"):
            is_corrupted = True
        elif plain_line in ("已复制", "已複製", "镜像复制", "鏡像複製", "Mirrored"):
            is_mirrored = True
        elif plain_line in ("不可修改", "不可改变", "不可改變", "無法改變", "不可調整的", "不可调整的", "Unmodifiable", "Cannot be modified"):
            is_unmodifiable = True
        elif plain_line in ("未鉴定", "未鑑定", "Unidentified") or re.fullmatch(
            r"(?:未鉴定|未鑑定|Unidentified)\s*[（(]\s*(?:(?:Tier|阶级|階級|等阶|等階|位阶|位階|階層|T)\s*[:：]?\s*[1-9]\d{0,2}|[1-9]\d{0,2}\s*[阶階])\s*[）)]",
            plain_line,
            re.IGNORECASE,
        ):
            is_unidentified = True
    return {
        "category": category,
        "rarity": rarity,
        "name": header[0],
        "baseName": header[1] if len(header) > 1 else "",
        **({"originalHeader": original_header} if original_header else {}),
        **({"unresolvedLocalizedName": True} if unresolved_localized_name else {}),
        "itemLevel": item_level,
        **({"isCorrupted": True} if is_corrupted else {}),
        **({"isMirrored": True} if is_mirrored else {}),
        **({"isUnmodifiable": True} if is_unmodifiable else {}),
        **({"isUnidentified": True} if is_unidentified else {}),
        **({"itemTier": item_tier} if item_tier is not None else {})
    }


BATCH_CATEGORY_ALIASES = {
    "Helmets": ("helmet", "头盔"), "头部": ("helmet", "头盔"),
    "Body Armours": ("bodyArmour", "胸甲"), "Gloves": ("gloves", "手套"),
    "Boots": ("boots", "鞋子"), "Shields": ("shield", "盾牌"),
    "One Hand Swords": ("oneHandWeapon", "单手武器"),
    "Thrusting One Hand Swords": ("oneHandWeapon", "单手武器"), "细剑": ("oneHandWeapon", "单手武器"),
    "One Hand Axes": ("oneHandWeapon", "单手武器"), "One Hand Maces": ("oneHandWeapon", "单手武器"),
    "Daggers": ("oneHandWeapon", "单手武器"), "Rune Daggers": ("oneHandWeapon", "单手武器"),
    "Claws": ("oneHandWeapon", "单手武器"), "Wands": ("oneHandWeapon", "单手武器"),
    "Sceptres": ("oneHandWeapon", "单手武器"), "权杖": ("oneHandWeapon", "单手武器"),
    "Two Hand Swords": ("twoHandWeapon", "双手武器"), "Two Hand Axes": ("twoHandWeapon", "双手武器"),
    "Two Hand Maces": ("twoHandWeapon", "双手武器"), "Staves": ("twoHandWeapon", "双手武器"),
    "Warstaves": ("twoHandWeapon", "双手武器"), "Bows": ("bow", "弓"), "Quivers": ("quiver", "箭袋"),
    "Rings": ("ring", "戒指"), "Amulets": ("amulet", "项链"), "护身符": ("amulet", "项链"),
    "Belts": ("belt", "腰带"), "Jewels": ("jewel", "珠宝"), "Abyss Jewels": ("jewel", "珠宝"),
    "Cluster Jewels": ("jewel", "珠宝"), "Life Flasks": ("flask", "药剂"),
    "Mana Flasks": ("flask", "药剂"), "Hybrid Flasks": ("flask", "药剂"),
    "Utility Flasks": ("flask", "药剂"), "Critical Utility Flasks": ("flask", "药剂"),
    "头盔": ("helmet", "头盔"), "頭盔": ("helmet", "头盔"), "頭部": ("helmet", "头盔"),
    "身体护甲": ("bodyArmour", "胸甲"), "身體護甲": ("bodyArmour", "胸甲"), "胸甲": ("bodyArmour", "胸甲"),
    "手套": ("gloves", "手套"), "鞋子": ("boots", "鞋子"), "靴子": ("boots", "鞋子"), "长靴": ("boots", "鞋子"), "長靴": ("boots", "鞋子"), "鞋": ("boots", "鞋子"),
    "盾": ("shield", "盾牌"), "盾牌": ("shield", "盾牌"),
    "单手剑": ("oneHandWeapon", "单手武器"), "單手劍": ("oneHandWeapon", "单手武器"), "細劍": ("oneHandWeapon", "单手武器"),
    "单手斧": ("oneHandWeapon", "单手武器"), "單手斧": ("oneHandWeapon", "单手武器"),
    "单手锤": ("oneHandWeapon", "单手武器"), "單手錘": ("oneHandWeapon", "单手武器"), "單手鎚": ("oneHandWeapon", "单手武器"), "匕首": ("oneHandWeapon", "单手武器"),
    "符文匕首": ("oneHandWeapon", "单手武器"), "符纹匕首": ("oneHandWeapon", "单手武器"), "符紋匕首": ("oneHandWeapon", "单手武器"), "爪": ("oneHandWeapon", "单手武器"),
    "法杖": ("oneHandWeapon", "单手武器"), "短杖": ("oneHandWeapon", "单手武器"), "權杖": ("oneHandWeapon", "单手武器"),
    "双手剑": ("twoHandWeapon", "双手武器"), "雙手劍": ("twoHandWeapon", "双手武器"), "双手斧": ("twoHandWeapon", "双手武器"), "雙手斧": ("twoHandWeapon", "双手武器"),
    "双手锤": ("twoHandWeapon", "双手武器"), "雙手錘": ("twoHandWeapon", "双手武器"), "雙手鎚": ("twoHandWeapon", "双手武器"), "长杖": ("twoHandWeapon", "双手武器"), "長杖": ("twoHandWeapon", "双手武器"),
    "战杖": ("twoHandWeapon", "双手武器"), "戰杖": ("twoHandWeapon", "双手武器"), "征战长杖": ("twoHandWeapon", "双手武器"), "征戰長杖": ("twoHandWeapon", "双手武器"), "弓": ("bow", "弓"),
    "箭袋": ("quiver", "箭袋"), "戒指": ("ring", "戒指"),
    "项链": ("amulet", "项链"), "項鍊": ("amulet", "项链"), "護身符": ("amulet", "项链"), "腰带": ("belt", "腰带"), "腰帶": ("belt", "腰带"),
    "珠宝": ("jewel", "珠宝"), "珠寶": ("jewel", "珠宝"), "深渊珠宝": ("jewel", "珠宝"), "深淵珠寶": ("jewel", "珠宝"),
    "星团珠宝": ("jewel", "珠宝"), "星團珠寶": ("jewel", "珠宝"), "生命药剂": ("flask", "药剂"), "生命藥劑": ("flask", "药剂"),
    "魔力药剂": ("flask", "药剂"), "魔力藥劑": ("flask", "药剂"), "复合药剂": ("flask", "药剂"), "複合藥劑": ("flask", "药剂"),
    "混合药剂": ("flask", "药剂"), "混合藥劑": ("flask", "药剂"), "功能药剂": ("flask", "药剂"), "功能藥劑": ("flask", "药剂"),
    "暴击药剂": ("flask", "药剂"), "暴擊藥劑": ("flask", "药剂")
}


def resolve_batch_category(category):
    return BATCH_CATEGORY_ALIASES.get(str(category or "").strip(), ("", "不支持"))


def clipboard_fingerprint(text):
    normalized = unicodedata.normalize("NFKC", str(text or "")).replace("\r\n", "\n").strip()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:20]


def resolve_item_footprint(item, catalog):
    return resolve_item_footprint_common(item, catalog, allow_map_item_fallback=False)


def resolve_catalog_base_type(item, catalog):
    explicit_base = str((item or {}).get("baseName") or "").strip()
    display_name = str((item or {}).get("name") or "").strip()
    if not isinstance(catalog, dict) or catalog.get("schemaVersion") != 1:
        return explicit_base or display_name
    items = catalog.get("items", {})
    if not isinstance(items, dict):
        return explicit_base or display_name
    category = (item or {}).get("category", "")
    normalized_category = normalize_footprint_text(category)
    allowed_fn = globals().get("allowed_footprint_categories")
    allowed_categories = set(allowed_fn(normalized_category)) if callable(allowed_fn) and normalized_category else (
        {normalized_category} if normalized_category else set()
    )
    strip_preserve = globals().get("strip_footprint_name_prefixes_preserve_case")
    is_map_fn = globals().get("is_map_footprint_category")
    key_fn = globals().get("footprint_key")
    valid_fn = globals().get("valid_footprint")
    is_map = bool(is_map_fn(normalized_category)) if callable(is_map_fn) else False

    def _has_exact(candidate):
        norm_candidate = normalize_footprint_text(candidate)
        if not norm_candidate:
            return False
        for cat_alias in allowed_categories:
            lookup_key = key_fn(cat_alias, candidate) if callable(key_fn) else f"{cat_alias}\x1f{norm_candidate}"
            entry = items.get(lookup_key)
            if (valid_fn(entry) if callable(valid_fn) else bool(entry)):
                return True
        wildcard_key = key_fn("", candidate) if callable(key_fn) else f"*\x1f{norm_candidate}"
        entry = items.get(wildcard_key)
        return bool(valid_fn(entry) if callable(valid_fn) else entry)

    if explicit_base:
        stripped = strip_preserve(explicit_base, is_map=is_map) if callable(strip_preserve) else []
        for candidate in [explicit_base, *stripped]:
            if _has_exact(candidate):
                return candidate
        return explicit_base

    normalized_name = normalize_footprint_text(display_name)
    if not normalized_name:
        return display_name
    stripped_display = strip_preserve(display_name, is_map=is_map) if callable(strip_preserve) else []
    for candidate in [display_name, *stripped_display]:
        if _has_exact(candidate):
            return candidate

    rarity_key = "".join(str((item or {}).get("rarity") or "").split()).casefold()
    if rarity_key not in ("", "magic", "魔法"):
        return display_name

    search_name = normalize_footprint_text(stripped_display[-1]) if stripped_display else normalized_name
    strict_known = bool(catalog.get("strictKnownItems"))
    has_categorized_items = any(
        isinstance(key, str) and "\x1f" in key and not key.startswith("*\x1f")
        for key in items
    )
    scoped_names = []
    for key in items:
        if not isinstance(key, str) or "\x1f" not in key:
            continue
        key_category, key_name = key.split("\x1f", 1)
        if not key_name:
            continue
        if has_categorized_items:
            if not allowed_categories or key_category not in allowed_categories:
                continue
        elif key_category != "*" and key_category not in allowed_categories:
            continue
        scoped_names.append(key_name)
    if not scoped_names:
        return display_name

    if any("\u3400" <= ch <= "\u9fff" for ch in search_name):
        if strict_known:
            return display_name
        candidates = [
            key_name for key_name in scoped_names
            if len(key_name) >= 2 and any("\u3400" <= ch <= "\u9fff" for ch in key_name)
            and (
                search_name == key_name
                or (
                    search_name.endswith(key_name)
                    and len(search_name) > len(key_name)
                    and search_name[len(search_name) - len(key_name) - 1] in (" ", "的", "之")
                )
            )
        ]
        if not candidates and has_categorized_items:
            candidates = [
                key_name for key_name in scoped_names
                if len(key_name) >= 2 and any("\u3400" <= ch <= "\u9fff" for ch in key_name)
                and search_name.startswith(key_name)
                and len(search_name) > len(key_name)
                and search_name[len(key_name)].isspace()
                and search_name[len(key_name):].strip()
            ]
        longest = max((len(value) for value in candidates), default=0)
        values = {value for value in candidates if len(value) == longest}
        return next(iter(values)) if len(values) == 1 else display_name

    head_fn = globals().get("magic_english_head_candidates")
    if callable(head_fn):
        heads = head_fn(search_name)
    else:
        idx = search_name.find(" of ")
        head = search_name[:idx].strip() if idx > 0 else search_name
        heads = [head] if head else []
    for head in heads:
        candidates = [
            key_name for key_name in scoped_names
            if not any("\u3400" <= ch <= "\u9fff" for ch in key_name)
            and not (is_map and strict_known and key_name == "map" and head != "map")
            and (
                head == key_name
                or (head.endswith(key_name) and len(head) > len(key_name) and head[len(head) - len(key_name) - 1] == " ")
            )
        ]
        if candidates:
            longest = max(len(value) for value in candidates)
            values = {value for value in candidates if len(value) == longest}
            return next(iter(values)) if len(values) == 1 else display_name
    return display_name


def resolved_footprint_slots(target, footprint, phase, ambiguous_slots):
    if not footprint:
        return set()
    column, row = target["column"], target["row"]
    phase_slots = {(entry["column"], entry["row"]) for entry in phase}
    rectangle = {
        (column + column_offset, row + row_offset)
        for column_offset in range(footprint["width"])
        for row_offset in range(footprint["height"])
    }
    if not rectangle.issubset(phase_slots):
        return set()
    possible_predecessors = {
        (candidate_column, candidate_row)
        for candidate_column in range(column - footprint["width"] + 1, column + 1)
        for candidate_row in range(row - footprint["height"] + 1, row + 1)
        if candidate_column < column or (candidate_column == column and candidate_row < row)
    }
    if possible_predecessors.intersection(ambiguous_slots):
        return set()
    return rectangle


def normalize_blacklist(rules):
    normalized = []
    if not isinstance(rules, list):
        return normalized
    for rule in rules:
        field = str(rule.get("field", "")) if isinstance(rule, dict) else ""
        keyword = str(rule.get("keyword", "")).strip() if isinstance(rule, dict) else ""
        match_mode = str(rule.get("matchMode", "")) if isinstance(rule, dict) else ""
        enabled = rule.get("enabled") is not False if isinstance(rule, dict) else True
        if match_mode not in VALID_BLACKLIST_MATCH_MODES:
            match_mode = "contains"
        if field in VALID_BLACKLIST_FIELDS and keyword:
            normalized.append({
                "field": field,
                "keyword": keyword,
                "matchMode": match_mode,
                "enabled": enabled
            })
    return normalized


def find_blacklist_match(item, rules):
    for rule in normalize_blacklist(rules):
        if not rule["enabled"]:
            continue
        values = [str(item.get(rule["field"], "")).strip().casefold(), str(item.get("originalHeader", {}).get(rule["field"], "")).strip().casefold()]
        keyword = rule["keyword"].casefold()
        matched = any(value and (value == keyword if rule["matchMode"] == "exact" else keyword in value) for value in values)
        if matched:
            return rule
    return None


def has_unresolved_name_blacklist_risk(rules):
    for rule in normalize_blacklist(rules):
        if not rule["enabled"]:
            continue
        if rule["field"] in ("name", "baseName") and not re.search(r"[\u3400-\u9fff]", rule["keyword"]):
            return True
    return False


DETECTION_CONFIRM_MATCH_FRAMES = 2
DETECTION_CONFIRM_MISS_FRAMES = 2
DETECTION_POLL_BACKGROUND_SECONDS = 0.35
DETECTION_POLL_IDLE_SECONDS = 0.2
DETECTION_POLL_ACTIVE_SECONDS = 0.1


def advance_detection_state(ready, matched_count, missed_count, matched):
    changed = False
    if matched:
        matched_count += 1
        missed_count = 0
        if not ready and matched_count >= DETECTION_CONFIRM_MATCH_FRAMES:
            ready = True
            changed = True
    else:
        missed_count += 1
        matched_count = 0
        if ready and missed_count >= DETECTION_CONFIRM_MISS_FRAMES:
            ready = False
            changed = True
    return ready, matched_count, missed_count, changed


def compute_detection_poll_interval(
    foreground,
    *,
    ready_states=(),
    pending_match_counts=(),
    active_interfaces=None,
):
    if not foreground:
        return DETECTION_POLL_BACKGROUND_SECONDS
    if any(bool(ready) for ready in ready_states):
        return DETECTION_POLL_ACTIVE_SECONDS
    if any(int(count or 0) > 0 for count in pending_match_counts):
        return DETECTION_POLL_ACTIVE_SECONDS
    if isinstance(active_interfaces, dict) and any(
        isinstance(entry, dict) and entry.get("matched") is True
        for entry in active_interfaces.values()
    ):
        return DETECTION_POLL_ACTIVE_SECONDS
    return DETECTION_POLL_IDLE_SECONDS


def is_game_foreground():
    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    user32.GetForegroundWindow.restype = wintypes.HWND
    return window_matches_game(user32.GetForegroundWindow())


def stop_for_foreground_loss(controller=None):
    global is_running, runtime_stop_reason
    is_running = False
    runtime_stop_reason = "game-not-foreground"
    if controller is not None:
        controller.release_all()
    return False


def _client_bounds_for_hwnd(hwnd):
    if sys.platform != "win32" or not hwnd:
        return None
    user32 = ctypes.windll.user32
    user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.GetClientRect.restype = wintypes.BOOL
    user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
    user32.ClientToScreen.restype = wintypes.BOOL
    rect = wintypes.RECT()
    origin = wintypes.POINT(0, 0)
    if not user32.GetClientRect(hwnd, ctypes.byref(rect)):
        return None
    if not user32.ClientToScreen(hwnd, ctypes.byref(origin)):
        return None
    width = max(0, int(rect.right - rect.left))
    height = max(0, int(rect.bottom - rect.top))
    if not (width and height):
        return None
    dpi = 96
    try:
        user32.GetDpiForWindow.argtypes = [wintypes.HWND]
        user32.GetDpiForWindow.restype = wintypes.UINT
        window_dpi = int(user32.GetDpiForWindow(hwnd))
        if window_dpi > 0:
            dpi = window_dpi
    except Exception:
        dpi = 96
    return {
        "left": int(origin.x),
        "top": int(origin.y),
        "right": int(origin.x + width),
        "bottom": int(origin.y + height),
        "width": width,
        "height": height,
        "dpi": dpi
    }


def get_game_client_bounds():
    if sys.platform != "win32":
        return None
    user32 = ctypes.windll.user32
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    foreground = user32.GetForegroundWindow()
    if foreground and user32.IsWindowVisible(foreground) and window_matches_game(foreground):
        bounds = _client_bounds_for_hwnd(foreground)
        if bounds is not None:
            return bounds
    candidates = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    @callback_type
    def visit(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        title = _window_title(hwnd)
        if not title:
            return True
        priority = game_window_title_priority(title)
        if priority < 0 or not window_matches_game(hwnd):
            return True
        bounds = _client_bounds_for_hwnd(hwnd)
        if bounds is not None:
            candidates.append((priority, hwnd == foreground, bounds["width"] * bounds["height"], bounds))
        return True

    user32.EnumWindows(visit, 0)
    if not candidates:
        return None
    candidates.sort(key=lambda entry: (entry[0], -int(entry[1]), -entry[2]))
    return candidates[0][3]


def clipboard_sequence_number():
    if sys.platform != "win32":
        return None
    try:
        return int(ctypes.windll.user32.GetClipboardSequenceNumber())
    except Exception:
        return None


def load_grayscale_image(image_path):
    """Load an image without relying on OpenCV's Windows path handling."""
    ensure_vision_dependencies()
    try:
        encoded = np.fromfile(image_path, dtype=np.uint8)
        if not encoded.size:
            return None
        image = cv2.imdecode(encoded, cv2.IMREAD_GRAYSCALE)
        return image if image is not None and image.size else None
    except (OSError, ValueError, cv2.error):
        return None


def _normalize_rect_box(rect):
    if not isinstance(rect, dict):
        return None
    try:
        left = int(round(float(rect.get("left", rect.get("x", 0)))))
        top = int(round(float(rect.get("top", rect.get("y", 0)))))
        if "right" in rect and rect.get("right") is not None:
            right = int(round(float(rect.get("right"))))
        elif "width" in rect and rect.get("width") is not None:
            right = left + int(round(float(rect.get("width"))))
        else:
            return None
        if "bottom" in rect and rect.get("bottom") is not None:
            bottom = int(round(float(rect.get("bottom"))))
        elif "height" in rect and rect.get("height") is not None:
            bottom = top + int(round(float(rect.get("height"))))
        else:
            return None
    except (TypeError, ValueError):
        return None
    width = right - left
    height = bottom - top
    if width <= 0 or height <= 0:
        return None
    return {
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
        "width": width,
        "height": height,
    }


def _rect_within_bounds(region, bounds):
    norm_region = _normalize_rect_box(region)
    norm_bounds = _normalize_rect_box(bounds)
    if norm_region is None or norm_bounds is None:
        return False
    return (
        norm_region["left"] >= norm_bounds["left"] - 24
        and norm_region["top"] >= norm_bounds["top"] - 24
        and norm_region["right"] <= norm_bounds["right"] + 24
        and norm_region["bottom"] <= norm_bounds["bottom"] + 24
    )


def _rect_contains(outer, inner):
    norm_outer = _normalize_rect_box(outer)
    norm_inner = _normalize_rect_box(inner)
    if norm_outer is None or norm_inner is None:
        return False
    return (
        norm_outer["left"] <= norm_inner["left"]
        and norm_outer["top"] <= norm_inner["top"]
        and norm_outer["right"] >= norm_inner["right"]
        and norm_outer["bottom"] >= norm_inner["bottom"]
    )


class InterfaceMatcher:
    FALLBACK_SEARCH_INTERVAL_SECONDS = 0.5
    LOCKED_FALLBACK_SEARCH_INTERVAL_SECONDS = 2.8
    TRACKED_SEARCH_MARGIN_PX = 16
    MIN_SCALED_TEMPLATE_DIM_PX = 8
    MIN_TEMPLATE_STD = 5.0
    TARGET_CONFIG_PREFIX = {
        "stash": "stash",
        "inventory": "inventory",
        "reward": "junfeng_reward",
        "allflame_receiver": "allflame_receiver",
        "bestiary": "bestiary_bookmark",
        "faustus": "faustus_merchant",
    }
    BESTIARY_BOOKMARK_1080P = (592.0, 639.0, 637.0, 699.0)
    BESTIARY_BOOKMARK_SEARCH_MARGIN_1080P = 18.0
    BESTIARY_BUILTIN_REF_HEIGHT = 2036.0
    BESTIARY_ORANGE_RATIO_MIN = 0.35
    BESTIARY_ORANGE_SAT_MIN = 105
    BESTIARY_ORANGE_VAL_MIN = 115
    BESTIARY_INVENTORY_CREST_1080P = (368.0, 292.0, 6.0, 50.0)  # (left_from_right, right_from_right, top, bottom)
    BESTIARY_INVENTORY_CREST_MARGIN_1080P = 14.0
    BESTIARY_INVENTORY_GRID_1080P = (648.0, 18.0, 588.0, 850.5)  # (left_from_right, right_from_right, top, bottom)
    FAUSTUS_INFO_ICON_1080P = (21.0, 55.0, 58.0, 92.0)
    FAUSTUS_LOG_ICON_1080P = (631.0, 8.0, 659.0, 43.0)
    FAUSTUS_ICON_SEARCH_MARGIN_1080P = 16.0
    FAUSTUS_BUILTIN_REF_HEIGHT = 1060.0
    FAUSTUS_INFO_ORANGE_RATIO_MIN = 0.16
    FAUSTUS_INFO_ORANGE_SAT_MIN = 100
    FAUSTUS_INFO_ORANGE_VAL_MIN = 100

    def __init__(self, config):
        ensure_vision_dependencies()
        self.config = config
        self.templates = {}
        self._sct = None
        self._game_bounds = None
        self._tracked_anchors = {}
        self._resized_templates = {}
        self._last_fallback_at = {}
        self._last_fallback_bounds = {}
        self._last_translation_hint = None
        self._active_targets = self._resolve_active_targets(config)
        self._load_templates()

    def set_game_bounds(self, game_bounds):
        self._game_bounds = _normalize_rect_box(game_bounds)

    @staticmethod
    def _resolve_active_targets(config):
        raw = config.get("active_targets")
        if isinstance(raw, (list, tuple, set)):
            return set(str(item) for item in raw)
        return None

    def _is_target_active(self, name):
        if self._active_targets is None:
            return True
        return name in self._active_targets

    def _load_templates(self):
        templates_cfg = self.config.get("templates", {}) if isinstance(self.config, dict) else {}
        definitions = {
            "stash": templates_cfg.get("stash_title", ""),
            "inventory": templates_cfg.get("inventory_title", ""),
            "reward": templates_cfg.get("junfeng_reward_title", ""),
            "allflame_receiver": templates_cfg.get("allflame_receiver_title", ""),
        }
        bestiary_use_builtin = bool(templates_cfg.get("bestiary_use_builtin"))
        bestiary_custom_path = str(templates_cfg.get("bestiary_bookmark_title", "") or "")
        bestiary_builtin_path = str(templates_cfg.get("bestiary_builtin_template", "") or "")
        bestiary_inv_builtin_path = str(templates_cfg.get("bestiary_inventory_builtin_template", "") or "")
        self._bestiary_builtin_active = False
        if self._is_target_active("bestiary"):
            if not bestiary_use_builtin and bestiary_custom_path and os.path.exists(bestiary_custom_path):
                definitions["bestiary"] = bestiary_custom_path
            elif bestiary_builtin_path and os.path.exists(bestiary_builtin_path):
                definitions["bestiary"] = bestiary_builtin_path
                self._bestiary_builtin_active = True
            elif bestiary_custom_path and os.path.exists(bestiary_custom_path):
                definitions["bestiary"] = bestiary_custom_path
            if bestiary_inv_builtin_path and os.path.exists(bestiary_inv_builtin_path):
                inv_crest = load_grayscale_image(bestiary_inv_builtin_path)
                if inv_crest is not None:
                    self.templates["bestiary_inventory"] = inv_crest
        faustus_use_builtin = bool(templates_cfg.get("faustus_use_builtin"))
        faustus_custom_path = str(templates_cfg.get("faustus_merchant_title", "") or "")
        faustus_info_builtin_path = str(templates_cfg.get("faustus_info_builtin_template", "") or "")
        faustus_log_builtin_path = str(templates_cfg.get("faustus_log_builtin_template", "") or "")
        self._faustus_builtin_active = False
        if self._is_target_active("faustus"):
            if not faustus_use_builtin and faustus_custom_path and os.path.exists(faustus_custom_path):
                definitions["faustus"] = faustus_custom_path
            elif (
                faustus_info_builtin_path and os.path.exists(faustus_info_builtin_path)
                and faustus_log_builtin_path and os.path.exists(faustus_log_builtin_path)
            ):
                info_img = load_grayscale_image(faustus_info_builtin_path)
                log_img = load_grayscale_image(faustus_log_builtin_path)
                if info_img is not None and log_img is not None:
                    self.templates["faustus_info"] = info_img
                    self.templates["faustus_log"] = log_img
                    self._faustus_builtin_active = True
            elif faustus_custom_path and os.path.exists(faustus_custom_path):
                definitions["faustus"] = faustus_custom_path
        for name, image_path in definitions.items():
            if not self._is_target_active(name):
                continue
            if image_path and os.path.exists(image_path):
                image = load_grayscale_image(image_path)
                if image is not None:
                    self.templates[name] = image

    def close(self):
        if self._sct is not None:
            try:
                self._sct.close()
            except Exception:
                pass
            self._sct = None

    @property
    def valid(self):
        return (
            bool(self.config.get("interface_titles"))
            or "bestiary" in self.templates
            or "faustus" in self.templates
            or getattr(self, "_faustus_builtin_active", False)
            or (
                "inventory" in self.templates
                and (
                    self.config.get("inventory_only") is True
                    or any(name in self.templates for name in ("stash", "reward", "allflame_receiver"))
                )
            )
        )

    def _get_screen(self):
        if self._sct is None:
            self._sct = create_screen_capturer()
        return self._sct

    def _capture_color(self, region):
        width = int(region.get("right", 0)) - int(region.get("left", 0))
        height = int(region.get("bottom", 0)) - int(region.get("top", 0))
        if width <= 0 or height <= 0:
            return None
        monitor = {
            "left": int(region.get("left", 0)),
            "top": int(region.get("top", 0)),
            "width": width,
            "height": height
        }
        for attempt in range(2):
            try:
                shot = self._get_screen().grab(monitor)
                if hasattr(shot, "bgra") and hasattr(shot, "height") and hasattr(shot, "width"):
                    bgra_view = np.frombuffer(shot.bgra, dtype=np.uint8).reshape(shot.height, shot.width, 4)
                    return cv2.cvtColor(bgra_view, cv2.COLOR_BGRA2BGR)
                frame = np.asarray(shot)
                if frame.ndim == 3 and frame.shape[2] == 3:
                    return frame
                return cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)
            except Exception:
                self.close()
                if attempt == 1:
                    raise
        return None

    def _capture(self, region):
        width = int(region.get("right", 0)) - int(region.get("left", 0))
        height = int(region.get("bottom", 0)) - int(region.get("top", 0))
        if width <= 0 or height <= 0:
            return None
        monitor = {
            "left": int(region.get("left", 0)),
            "top": int(region.get("top", 0)),
            "width": width,
            "height": height
        }
        for attempt in range(2):
            try:
                screen = self._get_screen()
                grab_gray = getattr(screen, "grab_gray", None)
                if callable(grab_gray):
                    return grab_gray(monitor)
                shot = screen.grab(monitor)
                if hasattr(shot, "bgra") and hasattr(shot, "height") and hasattr(shot, "width"):
                    bgra_view = np.frombuffer(shot.bgra, dtype=np.uint8).reshape(shot.height, shot.width, 4)
                    return cv2.cvtColor(bgra_view, cv2.COLOR_BGRA2GRAY)
                frame = np.asarray(shot)
                if frame.ndim == 2:
                    return frame
                if frame.ndim == 3 and frame.shape[2] == 3:
                    return cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                return cv2.cvtColor(frame, cv2.COLOR_BGRA2GRAY)
            except Exception:
                self.close()
                if attempt == 1:
                    raise
        return None

    @classmethod
    def _is_valid_match_template(cls, template):
        if template is None or getattr(template, "ndim", 0) < 2:
            return False
        th, tw = int(template.shape[0]), int(template.shape[1])
        if th < cls.MIN_SCALED_TEMPLATE_DIM_PX or tw < cls.MIN_SCALED_TEMPLATE_DIM_PX:
            return False
        return float(np.std(template)) >= float(cls.MIN_TEMPLATE_STD)

    def _template_for_scale(self, name, scale):
        template = self.templates.get(name)
        if template is None:
            return None
        if abs(float(scale) - 1.0) <= 0.008:
            return template
        target_w = int(round(template.shape[1] * float(scale)))
        target_h = int(round(template.shape[0] * float(scale)))
        if target_w < self.MIN_SCALED_TEMPLATE_DIM_PX or target_h < self.MIN_SCALED_TEMPLATE_DIM_PX:
            return None
        cache = getattr(self, "_resized_templates", None)
        if cache is None:
            cache = {}
            self._resized_templates = cache
        key = (name, target_w, target_h)
        cached = cache.get(key)
        if cached is not None:
            return cached
        interpolation = cv2.INTER_AREA if float(scale) < 1.0 else cv2.INTER_LINEAR
        resized = cv2.resize(template, (target_w, target_h), interpolation=interpolation)
        if not self._is_valid_match_template(resized):
            return None
        if len(cache) >= 32:
            cache.clear()
        cache[key] = resized
        return resized

    @staticmethod
    def _anchor_edge(name, box, bounds):
        if name == "inventory":
            return "right"
        if name == "stash":
            return "left"
        norm_box = _normalize_rect_box(box)
        norm_bounds = _normalize_rect_box(bounds)
        if norm_box and norm_bounds:
            box_center_x = (norm_box["left"] + norm_box["right"]) / 2.0
            bounds_center_x = (norm_bounds["left"] + norm_bounds["right"]) / 2.0
            if box_center_x >= bounds_center_x:
                return "right"
        return "left"

    def _capture_anchor_from_config(self, name, region):
        template = self.templates.get(name)
        norm_region = _normalize_rect_box(region)
        if template is None or norm_region is None:
            return None
        prefix = self.TARGET_CONFIG_PREFIX.get(name, name)
        templates_cfg = self.config.get("templates", {}) if isinstance(self.config, dict) else {}
        cap_bounds = _normalize_rect_box(templates_cfg.get(f"{prefix}_capture_game_bounds"))
        if cap_bounds is None:
            return None
        th, tw = int(template.shape[0]), int(template.shape[1])
        box_left = int(round((norm_region["left"] + norm_region["right"] - tw) / 2.0))
        box_top = int(round((norm_region["top"] + norm_region["bottom"] - th) / 2.0))
        box = {
            "left": box_left,
            "top": box_top,
            "right": box_left + tw,
            "bottom": box_top + th,
        }
        edge = self._anchor_edge(name, box, cap_bounds)
        offset_x = (cap_bounds["right"] - box["right"]) if edge == "right" else (box["left"] - cap_bounds["left"])
        offset_y = box["top"] - cap_bounds["top"]
        return {
            "edge": edge,
            "offset_x": float(offset_x),
            "offset_y": float(offset_y),
            "game_height": int(cap_bounds["height"]),
            "scale": 1.0,
            "tpl_w": tw,
            "tpl_h": th,
        }

    def _project_anchor(self, anchor, bounds):
        scale_ratio = float(bounds["height"]) / float(max(1, anchor["game_height"]))
        if not (0.4 <= scale_ratio <= 2.5):
            scale_ratio = 1.0
        effective_scale = float(anchor["scale"]) * scale_ratio
        tpl_w = max(8, int(round(anchor["tpl_w"] * scale_ratio)))
        tpl_h = max(8, int(round(anchor["tpl_h"] * scale_ratio)))
        margin = self.TRACKED_SEARCH_MARGIN_PX
        if anchor["edge"] == "right":
            right = int(round(bounds["right"] - anchor["offset_x"] * scale_ratio))
            left = right - tpl_w
        else:
            left = int(round(bounds["left"] + anchor["offset_x"] * scale_ratio))
            right = left + tpl_w
        top = int(round(bounds["top"] + anchor["offset_y"] * scale_ratio))
        bottom = top + tpl_h
        search_left = max(bounds["left"], left - margin)
        search_top = max(bounds["top"], top - margin)
        search_right = min(bounds["right"], right + margin)
        search_bottom = min(bounds["bottom"], bottom + margin)
        if search_right - search_left < tpl_w:
            search_left = max(bounds["left"], min(left, bounds["right"] - tpl_w))
            search_right = min(bounds["right"], search_left + tpl_w)
        if search_bottom - search_top < tpl_h:
            search_top = max(bounds["top"], min(top, bounds["bottom"] - tpl_h))
            search_bottom = min(bounds["bottom"], search_top + tpl_h)
        if search_right <= search_left or search_bottom <= search_top:
            return None, effective_scale
        return {
            "left": int(search_left),
            "top": int(search_top),
            "right": int(search_right),
            "bottom": int(search_bottom),
        }, effective_scale

    def _record_matched_anchor(self, name, matched_box, bounds, scale, config_region):
        if matched_box is None or bounds is None:
            return
        tracked = getattr(self, "_tracked_anchors", None)
        if tracked is None:
            tracked = {}
            self._tracked_anchors = tracked
        edge = self._anchor_edge(name, matched_box, bounds)
        offset_x = (bounds["right"] - matched_box["right"]) if edge == "right" else (matched_box["left"] - bounds["left"])
        offset_y = matched_box["top"] - bounds["top"]
        tw = matched_box["right"] - matched_box["left"]
        th = matched_box["bottom"] - matched_box["top"]
        tracked[name] = {
            "edge": edge,
            "offset_x": float(offset_x),
            "offset_y": float(offset_y),
            "game_height": int(bounds["height"]),
            "scale": float(scale),
            "tpl_w": int(tw),
            "tpl_h": int(th),
            "bounds": dict(bounds),
        }
        # 当前 bounds 已实测命中，同步刷新大条带回退时钟与窗口记录，避免关闭瞬间误触发大条带全扫。
        last_fallback_at = getattr(self, "_last_fallback_at", None)
        if last_fallback_at is None:
            last_fallback_at = {}
            self._last_fallback_at = last_fallback_at
        last_fallback_bounds = getattr(self, "_last_fallback_bounds", None)
        if last_fallback_bounds is None:
            last_fallback_bounds = {}
            self._last_fallback_bounds = last_fallback_bounds
        last_fallback_at[name] = time.monotonic()
        last_fallback_bounds[name] = dict(bounds)
        norm_region = _normalize_rect_box(config_region)
        if norm_region is not None and abs(float(scale) - 1.0) <= 0.008:
            expected_left = (norm_region["left"] + norm_region["right"] - tw) / 2.0
            expected_top = (norm_region["top"] + norm_region["bottom"] - th) / 2.0
            self._last_translation_hint = {
                "bounds": dict(bounds),
                "dx": int(round(matched_box["left"] - expected_left)),
                "dy": int(round(matched_box["top"] - expected_top)),
            }

    def _fallback_region_for_target(self, name, bounds, template):
        gl, gt, gr, gb = bounds["left"], bounds["top"], bounds["right"], bounds["bottom"]
        gh = bounds["height"]
        th, tw = int(template.shape[0]), int(template.shape[1])
        if name == "inventory":
            left = max(gl, int(round(gr - max(0.65 * gh, tw + 96))))
            right = gr
            top = gt
            bottom = min(gb, int(round(gt + max(0.22 * gh, th + 96))))
        elif name == "stash":
            left = gl
            right = min(gr, int(round(gl + max(0.65 * gh, tw + 96))))
            top = gt
            bottom = min(gb, int(round(gt + max(0.22 * gh, th + 96))))
        else:
            left = gl
            right = gr
            top = gt
            bottom = min(gb, int(round(gt + max(0.30 * gh, th + 128))))
        if right - left < tw or bottom - top < th:
            return None
        return {
            "left": int(left),
            "top": int(top),
            "right": int(right),
            "bottom": int(bottom),
        }

    def _containing_monitor_height(self, bounds):
        sct = getattr(self, "_sct", None)
        monitors = getattr(sct, "monitors", None) if sct is not None else None
        if not monitors or len(monitors) < 2:
            return 0
        cx = (bounds["left"] + bounds["right"]) / 2.0
        cy = (bounds["top"] + bounds["bottom"]) / 2.0
        for mon in monitors[1:]:
            ml = int(mon.get("left", 0))
            mt = int(mon.get("top", 0))
            mw = int(mon.get("width", 0))
            mh = int(mon.get("height", 0))
            if ml <= cx < ml + mw and mt <= cy < mt + mh and mh > 0:
                return mh
        return 0

    def _fallback_scale_candidates(self, bounds, base_score):
        candidates = []
        mon_h = self._containing_monitor_height(bounds)
        if mon_h > 0:
            ratio_down = float(bounds["height"]) / float(mon_h)
            if 0.40 <= ratio_down <= 0.985:
                candidates.append(ratio_down)
            elif abs(bounds["height"] - mon_h) <= 4 and base_score >= 0.55:
                candidates.append(1.06)
        return candidates

    def _match_in_image(self, image, region, template):
        if image is None or template is None or template.shape[0] > image.shape[0] or template.shape[1] > image.shape[1]:
            return 0.0, None
        if not self._is_valid_match_template(template):
            return 0.0, None
        result = cv2.matchTemplate(image, template, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)
        left = int(region.get("left", 0)) + int(max_loc[0])
        top = int(region.get("top", 0)) + int(max_loc[1])
        matched_box = {
            "left": left,
            "top": top,
            "right": left + int(template.shape[1]),
            "bottom": top + int(template.shape[0]),
        }
        return float(max_val), matched_box

    def _match_region_once(self, region, template):
        if not region or template is None:
            return 0.0, None
        image = self._capture(region)
        return self._match_in_image(image, region, template)

    def _match(self, name, region):
        if not self._is_target_active(name):
            return False, 0.0
        template = self.templates.get(name)
        if template is None:
            return False, 0.0
        threshold = float(self.config.get("match_threshold", 0.8))
        bounds = getattr(self, "_game_bounds", None)
        tracked_anchors = getattr(self, "_tracked_anchors", None)
        if tracked_anchors is None:
            tracked_anchors = {}
            self._tracked_anchors = tracked_anchors

        primary_region = region
        primary_scale = 1.0
        used_derived_primary = False
        if bounds is not None:
            anchor = tracked_anchors.get(name) or self._capture_anchor_from_config(name, region)
            if anchor is not None:
                projected, projected_scale = self._project_anchor(anchor, bounds)
                if projected is not None:
                    primary_region = projected
                    primary_scale = projected_scale
                    used_derived_primary = True
            else:
                hint = getattr(self, "_last_translation_hint", None)
                norm_region = _normalize_rect_box(region)
                if hint and norm_region is not None and hint.get("bounds") == bounds and (hint.get("dx") or hint.get("dy")):
                    primary_region = {
                        "left": norm_region["left"] + int(hint["dx"]),
                        "top": norm_region["top"] + int(hint["dy"]),
                        "right": norm_region["right"] + int(hint["dx"]),
                        "bottom": norm_region["bottom"] + int(hint["dy"]),
                    }
                    used_derived_primary = True

        primary_tpl = self._template_for_scale(name, primary_scale)
        best_score, matched_box = self._match_region_once(primary_region, primary_tpl)
        if best_score >= threshold:
            if bounds is not None:
                self._record_matched_anchor(name, matched_box, bounds, primary_scale, region)
            return True, best_score

        if bounds is None:
            return False, best_score

        same_scale_as_raw = abs(float(primary_scale) - 1.0) <= 0.008
        raw_covered_by_primary = same_scale_as_raw and _rect_contains(primary_region, region)
        if used_derived_primary and _rect_within_bounds(region, bounds) and not raw_covered_by_primary:
            raw_score, raw_box = self._match_region_once(region, template)
            if raw_score > best_score:
                best_score = raw_score
            if raw_score >= threshold:
                self._record_matched_anchor(name, raw_box, bounds, 1.0, region)
                return True, raw_score

        last_fallback_at = getattr(self, "_last_fallback_at", None)
        if last_fallback_at is None:
            last_fallback_at = {}
            self._last_fallback_at = last_fallback_at
        last_fallback_bounds = getattr(self, "_last_fallback_bounds", None)
        if last_fallback_bounds is None:
            last_fallback_bounds = {}
            self._last_fallback_bounds = last_fallback_bounds

        now = time.monotonic()
        bounds_changed = last_fallback_bounds.get(name) != bounds
        tracked_anchor = tracked_anchors.get(name)
        anchor_locked_for_bounds = bool(
            tracked_anchor is not None
            and (tracked_anchor.get("bounds") is None or tracked_anchor.get("bounds") == bounds)
        )
        fallback_interval = (
            self.LOCKED_FALLBACK_SEARCH_INTERVAL_SECONDS
            if anchor_locked_for_bounds
            else self.FALLBACK_SEARCH_INTERVAL_SECONDS
        )
        if not bounds_changed and (now - last_fallback_at.get(name, -1e9)) < fallback_interval:
            return False, best_score

        last_fallback_at[name] = now
        last_fallback_bounds[name] = dict(bounds)
        fallback_region = self._fallback_region_for_target(name, bounds, template)
        if fallback_region is None:
            return False, best_score

        strip = self._capture(fallback_region)
        if strip is None:
            return False, best_score

        fb_score, fb_box = self._match_in_image(strip, fallback_region, template)
        if fb_score > best_score:
            best_score = fb_score
        if fb_score >= threshold:
            self._record_matched_anchor(name, fb_box, bounds, 1.0, region)
            return True, fb_score

        for cand_scale in self._fallback_scale_candidates(bounds, fb_score):
            cand_tpl = self._template_for_scale(name, cand_scale)
            cand_score, cand_box = self._match_in_image(strip, fallback_region, cand_tpl)
            if cand_score > best_score:
                best_score = cand_score
            if cand_score >= threshold:
                self._record_matched_anchor(name, cand_box, bounds, cand_scale, region)
                return True, cand_score

        return False, best_score

    def _match_bestiary_builtin(self):
        if not self._is_target_active("bestiary"):
            return False, 0.0
        template = self.templates.get("bestiary")
        bounds = getattr(self, "_game_bounds", None)
        if template is None or bounds is None:
            return False, 0.0
        gh = int(bounds.get("height", 0))
        if gh < 360:
            return False, 0.0
        hud_scale = float(gh) / 1080.0
        tpl_scale = float(gh) / self.BESTIARY_BUILTIN_REF_HEIGHT
        scaled_tpl = self._template_for_scale("bestiary", tpl_scale)
        if scaled_tpl is None:
            return False, 0.0
        bl, bt, br, bb = self.BESTIARY_BOOKMARK_1080P
        margin = self.BESTIARY_BOOKMARK_SEARCH_MARGIN_1080P * hud_scale
        region = {
            "left": max(bounds["left"], int(round(bounds["left"] + bl * hud_scale - margin))),
            "top": max(bounds["top"], int(round(bounds["top"] + bt * hud_scale - margin))),
            "right": min(bounds["right"], int(round(bounds["left"] + br * hud_scale + margin))),
            "bottom": min(bounds["bottom"], int(round(bounds["top"] + bb * hud_scale + margin))),
        }
        bgr = self._capture_color(region)
        if bgr is None:
            return False, 0.0
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        score, matched_box = self._match_in_image(gray, region, scaled_tpl)
        threshold = min(float(self.config.get("match_threshold", 0.8)), 0.78)
        if score < threshold or matched_box is None:
            return False, score
        local_x = max(0, matched_box["left"] - region["left"])
        local_y = max(0, matched_box["top"] - region["top"])
        th, tw = int(scaled_tpl.shape[0]), int(scaled_tpl.shape[1])
        patch = bgr[local_y:local_y + th, local_x:local_x + tw]
        if patch.size == 0:
            return False, score
        hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
        orange_mask = (
            (hsv[:, :, 0] >= 8)
            & (hsv[:, :, 0] <= 28)
            & (hsv[:, :, 1] >= self.BESTIARY_ORANGE_SAT_MIN)
            & (hsv[:, :, 2] >= self.BESTIARY_ORANGE_VAL_MIN)
        )
        orange_ratio = float(orange_mask.mean())
        if orange_ratio < self.BESTIARY_ORANGE_RATIO_MIN:
            return False, score * 0.5
        return True, score

    @staticmethod
    def _has_inventory_grid_lines_gray(gray):
        """真双通道第二路：校验右侧 12×5 背包内部 11×4 周期性暗沟+亮棱格线结构，拦住外观特效页签与暗屏/黑屏。"""
        if gray is None or gray.ndim != 2 or gray.shape[0] < 40 or gray.shape[1] < 96:
            return False
        arr = gray.astype(np.float32)
        h, w = arr.shape
        sw, sh = w / 12.0, h / 5.0
        band_r = max(2, int(round(min(sw, sh) * 0.08)))
        col_p = arr.mean(axis=0)
        row_p = arr.mean(axis=1)
        v_contrasts, v_stds, v_darks = [], [], []
        for c in range(1, 12):
            x = int(round(c * sw))
            lo, hi = max(0, x - band_r), min(w, x + band_r + 1)
            seg = col_p[lo:hi]
            if seg.size < 2:
                return False
            v_contrasts.append(float(seg.max() - seg.min()))
            dark_col = lo + int(np.argmin(seg))
            v_stds.append(float(arr[:, dark_col].std()))
            v_darks.append(float(seg.min()))
        h_contrasts, h_stds, h_darks = [], [], []
        for r in range(1, 5):
            y = int(round(r * sh))
            lo, hi = max(0, y - band_r), min(h, y + band_r + 1)
            seg = row_p[lo:hi]
            if seg.size < 2:
                return False
            h_contrasts.append(float(seg.max() - seg.min()))
            dark_row = lo + int(np.argmin(seg))
            h_stds.append(float(arr[dark_row, :].std()))
            h_darks.append(float(seg.min()))
        v_hits = sum(1 for v in v_contrasts if v >= 10.0)
        h_hits = sum(1 for v in h_contrasts if v >= 10.0)
        return (
            v_hits >= 8
            and h_hits >= 3
            and float(np.median(v_contrasts)) >= 12.0
            and float(np.median(h_contrasts)) >= 12.0
            and float(np.median(v_stds)) <= 18.0
            and float(np.median(h_stds)) <= 18.0
            and float(np.median(v_darks)) <= 45.0
            and float(np.median(h_darks)) <= 45.0
        )

    def _match_bestiary_inventory_builtin(self):
        template = self.templates.get("bestiary_inventory")
        bounds = getattr(self, "_game_bounds", None)
        if template is None or bounds is None:
            return False, 0.0
        gh = int(bounds.get("height", 0))
        if gh < 360:
            return False, 0.0
        hud_scale = float(gh) / 1080.0
        tpl_scale = float(gh) / self.BESTIARY_BUILTIN_REF_HEIGHT
        scaled_tpl = self._template_for_scale("bestiary_inventory", tpl_scale)
        if scaled_tpl is None:
            return False, 0.0
        l_from_r, r_from_r, top_ref, bottom_ref = self.BESTIARY_INVENTORY_CREST_1080P
        margin = self.BESTIARY_INVENTORY_CREST_MARGIN_1080P * hud_scale
        region = {
            "left": max(bounds["left"], int(round(bounds["right"] - l_from_r * hud_scale - margin))),
            "top": max(bounds["top"], int(round(bounds["top"] + top_ref * hud_scale - margin))),
            "right": min(bounds["right"], int(round(bounds["right"] - r_from_r * hud_scale + margin))),
            "bottom": min(bounds["bottom"], int(round(bounds["top"] + bottom_ref * hud_scale + margin))),
        }
        gray = self._capture(region)
        if gray is None:
            return False, 0.0
        score, _matched_box = self._match_in_image(gray, region, scaled_tpl)
        threshold = min(float(self.config.get("match_threshold", 0.8)), 0.76)
        if score < threshold:
            return False, score
        # 真双通道联合校验：命中盾徽后必须同时校验下方 12×5 背包格线结构（防止切至“外观特效”页签误放行）
        gl_from_r, gr_from_r, g_top, g_bottom = self.BESTIARY_INVENTORY_GRID_1080P
        grid_region = {
            "left": max(bounds["left"], int(round(bounds["right"] - gl_from_r * hud_scale))),
            "top": max(bounds["top"], int(round(bounds["top"] + g_top * hud_scale))),
            "right": min(bounds["right"], int(round(bounds["right"] - gr_from_r * hud_scale))),
            "bottom": min(bounds["bottom"], int(round(bounds["top"] + g_bottom * hud_scale))),
        }
        grid_gray = self._capture(grid_region)
        if not self._has_inventory_grid_lines_gray(grid_gray):
            return False, score * 0.5
        return True, score

    def _match_faustus_builtin(self):
        """跨语言双锚点校验浮士德「商人」面板：左上角橙色 (i) 帮助图标（含暖橙色域校验）+ 右上角羽毛笔交易日志图标，与普通「仓库」零撞脸。"""
        if not self._is_target_active("faustus"):
            return False, 0.0
        info_tpl = self.templates.get("faustus_info")
        log_tpl = self.templates.get("faustus_log")
        bounds = getattr(self, "_game_bounds", None)
        if info_tpl is None or log_tpl is None or bounds is None:
            return False, 0.0
        gh = int(bounds.get("height", 0))
        if gh < 360:
            return False, 0.0
        hud_scale = float(gh) / 1080.0
        tpl_scale = float(gh) / self.FAUSTUS_BUILTIN_REF_HEIGHT
        scaled_info = self._template_for_scale("faustus_info", tpl_scale)
        scaled_log = self._template_for_scale("faustus_log", tpl_scale)
        if scaled_info is None or scaled_log is None:
            return False, 0.0
        margin = self.FAUSTUS_ICON_SEARCH_MARGIN_1080P * hud_scale
        il, it, ir, ib = self.FAUSTUS_INFO_ICON_1080P
        info_region = {
            "left": max(bounds["left"], int(round(bounds["left"] + il * hud_scale - margin))),
            "top": max(bounds["top"], int(round(bounds["top"] + it * hud_scale - margin))),
            "right": min(bounds["right"], int(round(bounds["left"] + ir * hud_scale + margin))),
            "bottom": min(bounds["bottom"], int(round(bounds["top"] + ib * hud_scale + margin))),
        }
        info_bgr = self._capture_color(info_region)
        if info_bgr is None:
            return False, 0.0
        info_gray = cv2.cvtColor(info_bgr, cv2.COLOR_BGR2GRAY)
        info_score, info_box = self._match_in_image(info_gray, info_region, scaled_info)
        info_threshold = min(float(self.config.get("match_threshold", 0.8)), 0.78)
        if info_score < info_threshold or info_box is None:
            return False, info_score
        local_x = max(0, info_box["left"] - info_region["left"])
        local_y = max(0, info_box["top"] - info_region["top"])
        th, tw = int(scaled_info.shape[0]), int(scaled_info.shape[1])
        patch = info_bgr[local_y:local_y + th, local_x:local_x + tw]
        if patch.size == 0:
            return False, info_score * 0.5
        hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
        orange_mask = (
            (hsv[:, :, 0] >= 6)
            & (hsv[:, :, 0] <= 28)
            & (hsv[:, :, 1] >= self.FAUSTUS_INFO_ORANGE_SAT_MIN)
            & (hsv[:, :, 2] >= self.FAUSTUS_INFO_ORANGE_VAL_MIN)
        )
        if float(orange_mask.mean()) < self.FAUSTUS_INFO_ORANGE_RATIO_MIN:
            return False, info_score * 0.5

        ll, lt, lr, lb = self.FAUSTUS_LOG_ICON_1080P
        log_region = {
            "left": max(bounds["left"], int(round(bounds["left"] + ll * hud_scale - margin))),
            "top": max(bounds["top"], int(round(bounds["top"] + lt * hud_scale - margin))),
            "right": min(bounds["right"], int(round(bounds["left"] + lr * hud_scale + margin))),
            "bottom": min(bounds["bottom"], int(round(bounds["top"] + lb * hud_scale + margin))),
        }
        log_gray = self._capture(log_region)
        if log_gray is None:
            return False, 0.0
        log_score, _log_box = self._match_in_image(log_gray, log_region, scaled_log)
        log_threshold = min(float(self.config.get("match_threshold", 0.8)), 0.76)
        if log_score < log_threshold:
            return False, min(info_score, log_score) * 0.5
        return True, min(info_score, log_score)

    def check_interface(self):
        templates = self.config.get("templates", {})
        inventory_ok, inventory_score = self._match("inventory", templates.get("inventory_region", {}))
        # 仓库与永火接收舱入库均要求背包同时打开；背包未打开时直接短路跳过对应截屏。
        if inventory_ok:
            stash_ok, stash_score = self._match("stash", templates.get("stash_region", {}))
            allflame_receiver_ok, allflame_receiver_score = self._match(
                "allflame_receiver", templates.get("allflame_receiver_region", {}))
        else:
            stash_ok, stash_score = False, 0.0
            allflame_receiver_ok, allflame_receiver_score = False, 0.0
        # 君锋镇奖励标题与猎魔笔记兽骨书签需要独立信号以控制浮窗显隐，不随背包短路。
        reward_ok, reward_score = self._match("reward", templates.get("junfeng_reward_region", {}))
        if getattr(self, "_bestiary_builtin_active", False):
            bestiary_ok, bestiary_score = self._match_bestiary_builtin()
        else:
            bestiary_ok, bestiary_score = self._match("bestiary", templates.get("bestiary_bookmark_region", {}))
        # 魔物园取件同时校验右侧道具背包是否开启：已命中用户背包标题直接复用，否则使用内置无文字背包盾徽短路校验。
        if bestiary_ok:
            if inventory_ok:
                bestiary_inv_ok, bestiary_inv_score = True, inventory_score
            elif "bestiary_inventory" in self.templates:
                bestiary_inv_ok, bestiary_inv_score = self._match_bestiary_inventory_builtin()
            else:
                bestiary_inv_ok, bestiary_inv_score = False, 0.0
        else:
            bestiary_inv_ok, bestiary_inv_score = False, 0.0
        if getattr(self, "_faustus_builtin_active", False):
            faustus_ok, faustus_score = self._match_faustus_builtin()
        else:
            faustus_ok, faustus_score = self._match("faustus", templates.get("faustus_merchant_region", {}))
        return {
            "stashMatched": stash_ok and inventory_ok,
            "rewardMatched": reward_ok,
            "inventoryMatched": inventory_ok,
            "allflameReceiverMatched": allflame_receiver_ok and inventory_ok,
            "bestiaryMatched": bestiary_ok,
            "bestiaryInventoryMatched": bestiary_inv_ok,
            "faustusMatched": faustus_ok,
        }, {
            "stashScore": stash_score,
            "inventoryScore": inventory_score,
            "rewardScore": reward_score,
            "allflameReceiverScore": allflame_receiver_score,
            "bestiaryScore": bestiary_score,
            "bestiaryInventoryScore": bestiary_inv_score,
            "faustusScore": faustus_score,
        }

    def check_titles(self, bounds):
        self.title_issues = {}
        if not self.config.get('interface_titles') or not bounds:
            return {}
        from interface_titles import decoded_title, title_region, match_titles
        result = {}
        for key, entry in self.config['interface_titles'].items():
            try:
                if any(entry.get('environment', {}).get(k) != bounds.get(k) for k in ('width', 'height', 'dpi')):
                    self.title_issues[key] = '分辨率或 DPI 与框选时不一致，请重新框选'
                    continue
                raw = entry.get('png', '')
                if not isinstance(raw, str) or len(raw) > 1400000:
                    raise ValueError('标题模板无效')
                template = decoded_title(raw)
                if template is None:
                    raise ValueError('标题模板无效')
                r = title_region(entry, template)
                x, y = max(0, r['x']-8), max(0, r['y']-8)
                right = min(bounds['width'], r['x']+r['width']+8)
                bottom = min(bounds['height'], r['y']+r['height']+8)
                image = self._capture({'left': bounds['left']+x, 'top': bounds['top']+y,
                                       'right': bounds['left']+right, 'bottom': bounds['top']+bottom})
                if image is not None:
                    result.update(match_titles(image, {key: entry}, bounds,
                        float(self.config.get('match_threshold', .8)), anchored=True,
                        issues=self.title_issues, origin=(x, y), report_unmatched=True))
            except (ValueError, TypeError, KeyError, AttributeError, cv2.error):
                self.title_issues[key] = '标题模板或框选区域无效，请重新框选'
        return result

    def check_ready(self, mode):
        if getattr(self, "_game_bounds", None) is None:
            self.set_game_bounds(get_game_client_bounds())
        templates = self.config.get("templates", {})
        inventory_ok, _inventory_score = self._match("inventory", templates.get("inventory_region", {}))
        if mode == "reward":
            expected_ok, _expected_score = self._match("reward", templates.get("junfeng_reward_region", {}))
        else:
            expected_ok, _expected_score = self._match("stash", templates.get("stash_region", {}))
        return expected_ok and inventory_ok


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


class _Win32NativeInput:
    """Windows 原生 SendInput 封装，降低键鼠模拟开销并触发悬停命中刷新。"""

    INPUT_MOUSE = 0
    INPUT_KEYBOARD = 1
    MOUSEEVENTF_MOVE = 0x0001
    MOUSEEVENTF_LEFTDOWN = 0x0002
    MOUSEEVENTF_LEFTUP = 0x0004
    KEYEVENTF_KEYUP = 0x0002

    def __init__(self):
        self.user32 = ctypes.windll.user32
        self.user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
        self.user32.SendInput.restype = wintypes.UINT
        self.user32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        self.user32.MapVirtualKeyW.restype = wintypes.UINT
        self.user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
        self.user32.GetCursorPos.restype = wintypes.BOOL

    def _send(self, event):
        return self.user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(_INPUT)) == 1

    def resolve_vk(self, key):
        if Key is not None:
            if key == Key.ctrl:
                return VK_CONTROL
            if key == Key.shift:
                return VK_SHIFT
        if isinstance(key, str) and len(key) == 1 and key.lower() == "c":
            return VK_C
        return None

    def send_key(self, key, down=True):
        vk = self.resolve_vk(key)
        if vk is None:
            return False
        scan = int(self.user32.MapVirtualKeyW(vk, 0))
        flags = 0 if down else self.KEYEVENTF_KEYUP
        event = _INPUT(type=self.INPUT_KEYBOARD)
        event.union.ki = _KEYBDINPUT(wVk=vk, wScan=scan, dwFlags=flags, time=0, dwExtraInfo=0)
        return self._send(event)

    def send_mouse_button(self, button, down=True):
        if Button is not None and button != Button.left:
            return False
        flags = self.MOUSEEVENTF_LEFTDOWN if down else self.MOUSEEVENTF_LEFTUP
        event = _INPUT(type=self.INPUT_MOUSE)
        event.union.mi = _MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)
        return self._send(event)

    def nudge_mouse_hover(self):
        event = _INPUT(type=self.INPUT_MOUSE)
        event.union.mi = _MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=self.MOUSEEVENTF_MOVE, time=0, dwExtraInfo=0)
        return self._send(event)

    def get_cursor_pos(self):
        point = wintypes.POINT()
        if not self.user32.GetCursorPos(ctypes.byref(point)):
            return None
        return int(point.x), int(point.y)


def _create_native_input_if_real():
    if sys.platform != "win32" or os.environ.get("POE_DISABLE_NATIVE_SENDINPUT") == "1":
        return None
    if not (getattr(keyboard, "__name__", "").startswith("pynput") and getattr(mouse, "__name__", "").startswith("pynput")):
        return None
    try:
        return _Win32NativeInput()
    except Exception:
        return None


def _clamp(value, low, high):
    return max(low, min(high, value))


class AdaptiveSpeedController:
    """背包入库专用 AIMD 机型自适应调速控制器。"""

    def __init__(self, operation_delay_ms=OPERATION_DELAY_DEFAULT_MS, clipboard_confirm_ms=10.0, adaptive_profile=None):
        op_delay = max(0.0, float(operation_delay_ms))
        self.min_move_delay_ms = min(ADAPTIVE_MIN_MOVE_DELAY_MS, op_delay) if op_delay < ADAPTIVE_MIN_MOVE_DELAY_MS else ADAPTIVE_MIN_MOVE_DELAY_MS
        self.max_move_delay_ms = max(op_delay, 80.0)
        self.clipboard_confirm_ms = max(1.0, float(clipboard_confirm_ms))
        profile = adaptive_profile if isinstance(adaptive_profile, dict) else {}
        profile_move = profile.get("stableMoveDelayMs")
        profile_copy = profile.get("emaCopyMs")
        if isinstance(profile_move, (int, float)) and math.isfinite(profile_move):
            start_move = _clamp(float(profile_move) * 1.15, self.min_move_delay_ms, self.max_move_delay_ms)
        else:
            start_move = _clamp(min(op_delay, ADAPTIVE_DEFAULT_START_MOVE_DELAY_MS), self.min_move_delay_ms, self.max_move_delay_ms)
        self.move_delay_ms = float(start_move)
        if isinstance(profile_copy, (int, float)) and math.isfinite(profile_copy) and profile_copy > 0:
            self.ema_copy_ms = float(_clamp(profile_copy, 2.0, 150.0))
        else:
            self.ema_copy_ms = 12.0
        self.success_streak = 0
        self.copy_samples = []
        self.anomaly_count = 0

    def move_delay_seconds(self):
        return max(0.0, self.move_delay_ms / 1000.0)

    def clipboard_timeout_seconds(self, slot_expected_non_empty=False):
        upper = max(120.0, self.clipboard_confirm_ms * 4.0)
        floor = 55.0 if slot_expected_non_empty else 40.0
        dynamic = _clamp(self.ema_copy_ms * 3.0 + 30.0, floor, upper)
        return dynamic / 1000.0

    def key_hold_seconds(self):
        return min(KEY_HOLD_SECONDS, 0.008)

    def button_hold_seconds(self):
        return min(BUTTON_HOLD_SECONDS, 0.008)

    def release_settle_seconds(self):
        return min(RELEASE_SETTLE_SECONDS, 0.005)

    def record_copy_success(self, copy_latency_ms, had_retry=False):
        latency = max(0.5, float(copy_latency_ms))
        self.copy_samples.append(latency)
        self.ema_copy_ms = self.ema_copy_ms * 0.75 + latency * 0.25
        if had_retry or latency > 25.0:
            self.success_streak = 0
            return
        self.success_streak += 1
        if self.success_streak >= ADAPTIVE_STABLE_STREAK_STEP:
            self.move_delay_ms = max(self.min_move_delay_ms, self.move_delay_ms - ADAPTIVE_ADDITIVE_DECREASE_MS)
            self.success_streak = 0

    def record_direct_click_success(self):
        self.success_streak += 1
        if self.success_streak >= ADAPTIVE_DIRECT_STABLE_STREAK_STEP:
            self.move_delay_ms = max(self.min_move_delay_ms, self.move_delay_ms - ADAPTIVE_DIRECT_ADDITIVE_DECREASE_MS)
            self.success_streak = 0

    def record_anomaly(self, _reason=""):
        self.anomaly_count += 1
        self.success_streak = 0
        self.move_delay_ms = min(
            self.max_move_delay_ms,
            self.move_delay_ms * ADAPTIVE_BACKOFF_FACTOR + ADAPTIVE_BACKOFF_OFFSET_MS,
        )
        return self.move_delay_ms

    def summary(self, environment_key="default", slot_count=0, direct_click_used=False, tail_retries=0):
        p95_copy_ms = None
        if self.copy_samples:
            ordered = sorted(self.copy_samples)
            idx = min(len(ordered) - 1, int(math.ceil(len(ordered) * 0.95)) - 1)
            p95_copy_ms = round(float(ordered[idx]), 1)
        return {
            "environmentKey": str(environment_key or "default"),
            "convergedMoveDelayMs": round(float(self.move_delay_ms), 1),
            "p95CopyMs": p95_copy_ms,
            "directClickUsed": bool(direct_click_used),
            "tailRetries": int(tail_retries),
            "slotCount": int(slot_count),
            "anomalyCount": int(self.anomaly_count),
        }


class TransferRateLimiter:
    """PoE 服务端防踢线速率保护：最小点击间隔 + 滑动窗口令牌桶。"""

    def __init__(
        self,
        min_interval_ms=RATE_LIMIT_MIN_INTERVAL_MS,
        burst_capacity=RATE_LIMIT_BURST_CAPACITY,
        refill_per_sec=RATE_LIMIT_REFILL_PER_SEC,
        clock=None,
        sleeper=None,
    ):
        self.min_interval_s = max(0.0, float(min_interval_ms) / 1000.0)
        self.capacity = max(1.0, float(burst_capacity))
        self.refill_per_sec = max(1.0, float(refill_per_sec))
        self._clock = clock or time.monotonic
        self._sleep = sleeper or time.sleep
        self.tokens = self.capacity
        self.last_refill_at = None
        self.last_click_at = None

    def _refill(self, now):
        if self.last_refill_at is None:
            self.last_refill_at = now
            return
        elapsed = max(0.0, now - self.last_refill_at)
        self.tokens = min(self.capacity, self.tokens + elapsed * self.refill_per_sec)
        self.last_refill_at = now

    def acquire(self, is_running_fn=None, is_foreground_fn=None):
        while True:
            if is_running_fn is not None and not is_running_fn():
                return False
            if is_foreground_fn is not None and not is_foreground_fn():
                return False
            now = self._clock()
            self._refill(now)
            wait_interval = 0.0
            if self.last_click_at is not None:
                wait_interval = max(0.0, (self.last_click_at + self.min_interval_s) - now)
            wait_token = 0.0 if self.tokens >= 1.0 else (1.0 - self.tokens) / self.refill_per_sec
            wait_needed = max(wait_interval, wait_token)
            if wait_needed <= 0.0005:
                self.tokens = max(0.0, self.tokens - 1.0)
                self.last_click_at = now
                return True
            self._sleep(min(wait_needed, 0.01))


class InputController:
    def __init__(self, config):
        ensure_input_dependencies()
        self.config = config
        self.mouse = mouse.Controller()
        self.keyboard = keyboard.Controller()
        operation_delay = normalize_operation_delay(config.get("operation_delay_ms")) / 1000.0
        self.mouse_move_delay = operation_delay
        self.clipboard_delay = CLIPBOARD_RESPONSE_MIN_SECONDS
        self.release_settle = RELEASE_SETTLE_SECONDS
        self.ctrl_release_delay = self.release_settle
        self.pressed_keys = set()
        self.pressed_buttons = set()
        self._initialized = True
        self.ctrl_session_held = False
        self.adaptive_controller = None
        self.rate_limiter = None
        self._native_input = _create_native_input_if_real()

    def press_key(self, key):
        native = getattr(self, "_native_input", None)
        if native is None or not native.send_key(key, down=True):
            self.keyboard.press(key)
        self.pressed_keys.add(key)

    def release_key(self, key):
        if key not in self.pressed_keys:
            return
        try:
            native = getattr(self, "_native_input", None)
            if native is None or not native.send_key(key, down=False):
                self.keyboard.release(key)
        finally:
            self.pressed_keys.discard(key)

    def press_button(self, button):
        native = getattr(self, "_native_input", None)
        if native is None or not native.send_mouse_button(button, down=True):
            self.mouse.press(button)
        self.pressed_buttons.add(button)

    def release_button(self, button):
        if button not in self.pressed_buttons:
            return
        try:
            native = getattr(self, "_native_input", None)
            if native is None or not native.send_mouse_button(button, down=False):
                self.mouse.release(button)
        finally:
            self.pressed_buttons.discard(button)

    def release_all(self):
        if Key is None or Button is None:
            ensure_input_dependencies()
        self.ctrl_session_held = False
        released = False
        for button in tuple(self.pressed_buttons):
            try:
                self.release_button(button)
                released = True
            except Exception:
                pass
        ordered_keys = []
        for key in (Key.shift, Key.ctrl):
            if key in self.pressed_keys:
                ordered_keys.append(key)
        ordered_keys[0:0] = [
            key for key in tuple(self.pressed_keys)
            if key not in (Key.shift, Key.ctrl)
        ]
        for key in ordered_keys:
            try:
                self.release_key(key)
                released = True
            except Exception:
                pass
        if released:
            time.sleep(self.release_settle)

    def hold_ctrl_session(self):
        if not self.begin_ctrl():
            return False
        self.ctrl_session_held = True
        return True

    def release_ctrl_session(self):
        self.ctrl_session_held = False
        self.release_all()

    def begin_ctrl(self):
        if Key is None or Button is None:
            ensure_input_dependencies()
        try:
            if not is_game_foreground():
                return stop_for_foreground_loss(self)
            if Key.ctrl not in self.pressed_keys:
                self.press_key(Key.ctrl)
                time.sleep(MODIFIER_SETTLE_SECONDS)
            if not is_game_foreground():
                return stop_for_foreground_loss(self)
            if not is_ctrl_pressed():
                if getattr(self, "ctrl_session_held", False):
                    self.pressed_keys.discard(Key.ctrl)
                    self.press_key(Key.ctrl)
                    time.sleep(MODIFIER_SETTLE_SECONDS)
                    if not is_game_foreground():
                        return stop_for_foreground_loss(self)
                    if is_ctrl_pressed():
                        return True
                self.release_all()
                return False
            return True
        except Exception:
            self.release_all()
            return False

    def move(self, x, y):
        if not is_game_foreground():
            return stop_for_foreground_loss(self)
        if sys.platform == "win32":
            if not ctypes.windll.user32.SetCursorPos(int(x), int(y)):
                return False
            native = getattr(self, "_native_input", None)
            if native is not None:
                native.nudge_mouse_hover()
        else:
            self.mouse.position = (int(x), int(y))
        override = getattr(self, "_next_move_delay_seconds", None)
        if override is not None:
            self._next_move_delay_seconds = None
            wait = max(0.0, float(override))
        else:
            adaptive = getattr(self, "adaptive_controller", None)
            wait = adaptive.move_delay_seconds() if adaptive is not None else self.mouse_move_delay
        if wait > 0:
            time.sleep(wait)
        return True

    def move_with_delay(self, x, y, delay_seconds):
        self._next_move_delay_seconds = max(0.0, float(delay_seconds))
        try:
            return self.move(x, y)
        finally:
            self._next_move_delay_seconds = None

    def _send_copy(self, ctrl_held=False):
        try:
            if not self.begin_ctrl():
                return False
            adaptive = getattr(self, "adaptive_controller", None)
            key_hold = adaptive.key_hold_seconds() if adaptive is not None else KEY_HOLD_SECONDS
            rel_settle = adaptive.release_settle_seconds() if adaptive is not None else RELEASE_SETTLE_SECONDS
            self.press_key("c")
            time.sleep(key_hold)
            self.release_key("c")
            time.sleep(rel_settle)
            keep_ctrl = bool(ctrl_held) or bool(getattr(self, "ctrl_session_held", False))
            if not keep_ctrl:
                self.release_key(Key.ctrl)
                time.sleep(RELEASE_SETTLE_SECONDS)
            return True
        except Exception:
            self.release_all()
            return False

    def _copy_item_text_once(self, ctrl_held=False, clear_first=False, slot_expected_non_empty=False, had_retry=False):
        try:
            if not is_game_foreground():
                stop_for_foreground_loss(self)
                return "unreadable", ""
            if clear_first:
                try:
                    pyperclip.copy("")
                except Exception:
                    return "unreadable", ""
            adaptive = getattr(self, "adaptive_controller", None)
            before_seq = clipboard_sequence_number()
            if before_seq is not None:
                if adaptive is None and not clear_first:
                    str(pyperclip.paste() or "")
                effective_ctrl_held = bool(ctrl_held) or bool(getattr(self, "ctrl_session_held", False))
                if not self._send_copy(effective_ctrl_held):
                    return "unreadable", ""
                sent_at = time.monotonic()
                if adaptive is not None:
                    timeout_s = adaptive.clipboard_timeout_seconds(slot_expected_non_empty=slot_expected_non_empty)
                else:
                    manual_floor = (
                        UNIQUE_TRANSFER_COPY_TIMEOUT_SECONDS
                        if (clear_first and slot_expected_non_empty)
                        else (0.12 if slot_expected_non_empty else 0.06)
                    )
                    timeout_s = max(max(0.0, float(self.clipboard_delay)), manual_floor)
                deadline = sent_at + timeout_s
                while True:
                    if not is_running:
                        return "no-response", ""
                    if not is_game_foreground():
                        stop_for_foreground_loss(self)
                        return "unreadable", ""
                    current_seq = clipboard_sequence_number()
                    if current_seq is not None and current_seq != before_seq:
                        elapsed_ms = (time.monotonic() - sent_at) * 1000.0
                        current_text = str(pyperclip.paste() or "")
                        if current_text.strip():
                            if adaptive is not None and not clear_first:
                                adaptive.record_copy_success(elapsed_ms, had_retry=had_retry)
                            return "copied", current_text
                        return "empty", ""
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        return "no-response", ""
                    time.sleep(min(CLIPBOARD_POLL_INTERVAL_SECONDS, remaining))

            before_text = str(pyperclip.paste() or "")
            sent_at = time.monotonic()
            if not self._send_copy(ctrl_held):
                return "unreadable", ""
            time.sleep(self.clipboard_delay)
            if not is_running:
                return "no-response", ""
            current_seq = clipboard_sequence_number()
            current_text = str(pyperclip.paste() or "")
            if (clear_first and slot_expected_non_empty and not current_text.strip()
                    and before_seq is not None and current_seq == before_seq):
                deadline = sent_at + max(float(self.clipboard_delay), UNIQUE_TRANSFER_COPY_TIMEOUT_SECONDS)
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    time.sleep(min(CLIPBOARD_POLL_INTERVAL_SECONDS, remaining))
                    if not is_running:
                        return "no-response", ""
                    if not is_game_foreground():
                        stop_for_foreground_loss(self)
                        return "unreadable", ""
                    current_seq = clipboard_sequence_number()
                    if current_seq is not None and current_seq != before_seq:
                        current_text = str(pyperclip.paste() or "")
                        break
            if current_text.strip():
                if clear_first or current_text != before_text:
                    return "copied", current_text
                if before_seq is not None and current_seq is not None and current_seq != before_seq:
                    return "copied", current_text
            elif clear_first:
                return "empty", ""
            elif before_seq is not None and current_seq is not None:
                if current_seq != before_seq:
                    return "empty", ""
            elif current_text != before_text:
                return "empty", ""
            return "no-response", ""
        except (TypeError, AttributeError, NameError):
            self.release_all()
            raise
        except Exception:
            self.release_all()
            return "unreadable", ""

    def copy_item_text(self, ctrl_held=False, empty_on_no_response=True, clear_first=False, slot_expected_non_empty=False, had_retry=False):
        """复制物品文本；剪贴板无响应一次即判空格，不重复确认以提升空格扫描速度。"""
        for _attempt in range(COPY_ATTEMPTS):
            if slot_expected_non_empty or had_retry:
                status, text = self._copy_item_text_once(
                    ctrl_held, clear_first,
                    slot_expected_non_empty=slot_expected_non_empty,
                    had_retry=had_retry,
                )
            else:
                status, text = self._copy_item_text_once(ctrl_held, clear_first)
            if status != "no-response":
                return status, text
        return ("empty", "") if empty_on_no_response else ("no-response", "")

    def click_with_ctrl(self):
        if Key is None or Button is None:
            ensure_input_dependencies()
        try:
            limiter = getattr(self, "rate_limiter", None)
            if limiter is not None:
                if not limiter.acquire(lambda: is_running, is_game_foreground):
                    if is_running and not is_game_foreground():
                        stop_for_foreground_loss(self)
                    return False
            if not self.begin_ctrl():
                return False
            adaptive = getattr(self, "adaptive_controller", None)
            btn_hold = adaptive.button_hold_seconds() if adaptive is not None else BUTTON_HOLD_SECONDS
            rel_delay = adaptive.release_settle_seconds() if adaptive is not None else self.ctrl_release_delay
            self.press_button(Button.left)
            time.sleep(btn_hold)
            self.release_button(Button.left)
            time.sleep(rel_delay)
            return True
        except Exception:
            self.release_all()
            return False

    def ctrl_click(self):
        try:
            if not self.click_with_ctrl():
                return False
            self.release_key(Key.ctrl)
            time.sleep(self.release_settle)
            return True
        except Exception:
            self.release_all()
            return False

    def ctrl_shift_click(self, keep_ctrl=False):
        if Key is None or Button is None:
            ensure_input_dependencies()
        try:
            limiter = getattr(self, "rate_limiter", None)
            if limiter is not None:
                if not limiter.acquire(lambda: is_running, is_game_foreground):
                    if is_running and not is_game_foreground():
                        stop_for_foreground_loss(self)
                    return False
            if not self.begin_ctrl():
                return False
            self.press_key(Key.shift)
            time.sleep(MODIFIER_SETTLE_SECONDS)
            if not is_game_foreground():
                return stop_for_foreground_loss(self)
            self.press_button(Button.left)
            time.sleep(BUTTON_HOLD_SECONDS)
            self.release_button(Button.left)
            time.sleep(self.ctrl_release_delay)
            self.release_key(Key.shift)
            if not keep_ctrl:
                self.release_key(Key.ctrl)
            time.sleep(self.release_settle)
            return True
        except Exception:
            self.release_all()
            return False


def transfer_item_once(controller):
    """对已在点击前确认存在的物品只发送一次 Ctrl+左键。"""
    try:
        if not controller.ctrl_click():
            return False, runtime_stop_reason or "transfer-unconfirmed"
        time.sleep(STASH_SETTLE_SECONDS)
        return True, ""
    except Exception:
        return False, runtime_stop_reason or "transfer-unconfirmed"
    finally:
        controller.release_all()


def is_unique_item(item):
    """判定是否为任意类别的传奇品质物品（包括装备、药剂、珠宝、地图等）。"""
    if not isinstance(item, dict):
        return False
    rarity = "".join(str(item.get("rarity") or "").split()).casefold()
    return rarity in ("unique", "传奇", "傳奇")


def transfer_stash_item(controller, item, force_unique_stash=False):
    """普通入库单击一次；开启传奇强入时，所有传奇品质物品先正常入库并确认仍存在后，才追加一次 Ctrl+Shift+左键。"""
    keep_ctrl = bool(getattr(controller, "ctrl_session_held", False)) and hasattr(controller, "click_with_ctrl")
    succeeded = False
    try:
        force_unique = force_unique_stash and is_unique_item(item)
        click = controller.click_with_ctrl if (force_unique or keep_ctrl) else controller.ctrl_click
        if not click():
            return False, runtime_stop_reason or "transfer-unconfirmed"
        if not force_unique:
            if getattr(controller, "adaptive_controller", None) is None:
                time.sleep(STASH_SETTLE_SECONDS)
            succeeded = True
            return True, ""
        # 传奇正常入库需要等待游戏服务端完成转移（含仓库亲和性），避免过早判仍在原格而直接触发 Shift 强入。
        time.sleep(max(STASH_SETTLE_SECONDS, UNIQUE_TRANSFER_INITIAL_SETTLE_SECONDS))
        identity_fields = ("category", "rarity", "name", "baseName")
        attempts = max(1, int(UNIQUE_TRANSFER_CONFIRM_ATTEMPTS))
        for attempt in range(attempts):
            if not is_running:
                return False, runtime_stop_reason or "user-stopped"
            try:
                copy_status, copied_text = controller.copy_item_text(
                    ctrl_held=True, clear_first=True, slot_expected_non_empty=True)
            except TypeError:
                copy_status, copied_text = controller.copy_item_text(
                    ctrl_held=True, clear_first=True)
            if not is_running:
                return False, runtime_stop_reason or "user-stopped"
            if copy_status == "empty":
                succeeded = True
                return True, ""
            if copy_status != "copied":
                return False, runtime_stop_reason or "transfer-unconfirmed"
            copied_item = parse_item_header(copied_text)
            if copied_item is None:
                return False, runtime_stop_reason or "transfer-unconfirmed"
            if any(copied_item.get(field) != item.get(field) for field in identity_fields):
                succeeded = True
                return True, ""
            if attempt + 1 < attempts:
                time.sleep(UNIQUE_TRANSFER_CONFIRM_POLL_SECONDS)
        if keep_ctrl:
            try:
                forced = controller.ctrl_shift_click(keep_ctrl=True)
            except TypeError:
                forced = controller.ctrl_shift_click()
        else:
            forced = controller.ctrl_shift_click()
        if not forced:
            return False, runtime_stop_reason or "transfer-unconfirmed"
        succeeded = True
        return True, ""
    except Exception:
        return False, runtime_stop_reason or "transfer-unconfirmed"
    finally:
        if not (keep_ctrl and succeeded):
            controller.release_all()


def transfer_pickup_item(controller):
    """取件后清空剪贴板原地复制确认，物品仍在时最多重试到第三次。"""
    adaptive = getattr(controller, "adaptive_controller", None)
    try:
        if not controller.begin_ctrl():
            return False, runtime_stop_reason or "transfer-unconfirmed"
        for _attempt in range(3):
            if not controller.click_with_ctrl():
                return False, runtime_stop_reason or "transfer-unconfirmed"
            settle = max(STASH_SETTLE_SECONDS, 0.05 if _attempt == 0 else 0.09) if adaptive is not None else STASH_SETTLE_SECONDS
            time.sleep(settle)
            if adaptive is not None:
                copy_fn = controller.copy_item_text
                copy_code = getattr(copy_fn, "__code__", None)
                supports_adaptive_kwargs = bool(
                    copy_code is not None and "slot_expected_non_empty" in getattr(copy_code, "co_varnames", ())
                )
                if supports_adaptive_kwargs:
                    copy_status, _text = copy_fn(
                        ctrl_held=True,
                        clear_first=True,
                        slot_expected_non_empty=(_attempt > 0),
                        had_retry=(_attempt > 0),
                    )
                else:
                    copy_status, _text = copy_fn(ctrl_held=True, clear_first=True)
            else:
                copy_status, _text = controller.copy_item_text(ctrl_held=True, clear_first=True)
            if copy_status == "empty":
                return True, ""
            if copy_status != "copied":
                if adaptive is not None:
                    adaptive.record_anomaly("pickup-confirm-unreadable")
                return False, runtime_stop_reason or "transfer-unconfirmed"
            if adaptive is not None:
                adaptive.record_anomaly("pickup-transfer-retry")
        return False, "inventory-full"
    except (TypeError, AttributeError, NameError):
        raise
    except Exception:
        return False, runtime_stop_reason or "transfer-unconfirmed"
    finally:
        controller.release_all()


def empty_stats():
    return {
        "scannedSlots": 0,
        "stashedSlots": 0,
        "skippedOccupiedSlots": 0,
        "blacklistedSlots": 0,
        "emptySlots": 0,
        "unreadableSlots": 0,
        "progress": 0
    }


def emit_progress(stats, total_slots=60):
    stats["progress"] = 100 if total_slots <= 0 else min(
        100, int(stats["scannedSlots"] * 100 / total_slots))
    emit("stash-progress", **stats)


def build_scan_phases(inventory):
    layout = inventory.get("layout", {}) if isinstance(inventory, dict) else {}
    extra_enabled = bool(layout.get("extraEnabled", False))
    try:
        extra_columns = max(1, min(
            EXTRA_INVENTORY_MAX_COLUMNS, int(layout.get("extraColumns", 1))))
    except (TypeError, ValueError):
        extra_columns = 1
    excluded = set()
    raw_excluded = layout.get("excludedSlots", [])
    if isinstance(raw_excluded, list):
        for slot in raw_excluded:
            if not isinstance(slot, dict):
                continue
            column, row = slot.get("column"), slot.get("row")
            if isinstance(column, int) and not isinstance(column, bool) and \
                    isinstance(row, int) and not isinstance(row, bool) and \
                    ((0 <= column < 12) or
                     (-EXTRA_INVENTORY_MAX_COLUMNS <= column <= -1)) and 0 <= row < 5:
                excluded.add((column, row))

    native = [{"column": column, "row": row, "excluded": (column, row) in excluded}
              for column in range(12) for row in range(5)]
    phases = [native]
    if extra_enabled:
        phases.append([
            {"column": column, "row": row, "excluded": (column, row) in excluded}
            for column in range(-extra_columns, 0) for row in range(5)
        ])
    return phases


def run_detection(config):
    matcher = InterfaceMatcher(config)
    if not matcher.valid:
        templates = config.get("templates", {})
        if "inventory" not in matcher.templates:
            issue_id = "template.inventory-title"
        elif templates.get("stash_title") and "stash" not in matcher.templates:
            issue_id = "template.stash-title"
        elif templates.get("allflame_receiver_title") and "allflame_receiver" not in matcher.templates:
            issue_id = "template.allflame-receiver-title"
        elif templates.get("faustus_merchant_title") and "faustus" not in matcher.templates:
            issue_id = "template.faustus-merchant-title"
        else:
            issue_id = "template.junfeng-reward-title"
        emit("detection-error", reason="界面标题模板无法加载",
             failureCode="TEMPLATE_INVALID", configurationIssueId=issue_id)
        if hasattr(matcher, "close"):
            matcher.close()
        return 2
    stash_ready = False
    allflame_receiver_ready = False
    reward_detected = False
    bestiary_detected = False
    bestiary_inventory_ready = False
    faustus_detected = False
    last_foreground = is_game_foreground()
    last_game_bounds = get_game_client_bounds()
    last_bg_bounds_check = time.monotonic()
    last_inventory_matched = False
    stash_matched_count = stash_missed_count = 0
    allflame_receiver_matched_count = allflame_receiver_missed_count = 0
    reward_matched_count = reward_missed_count = 0
    bestiary_matched_count = bestiary_missed_count = 0
    bestiary_inv_matched_count = bestiary_inv_missed_count = 0
    faustus_matched_count = faustus_missed_count = 0
    emit("detection-state", ready=False, inventoryReady=False, stashReady=False, rewardDetected=False,
         junfengReady=False, allflameReceiverReady=False, bestiaryDetected=False, bestiaryInventoryReady=False,
         faustusDetected=False, foreground=last_foreground, gameBounds=last_game_bounds)
    try:
        while is_running:
            try:
                foreground = is_game_foreground()
                if not foreground:
                    now = time.monotonic()
                    if last_foreground or (now - last_bg_bounds_check) >= 2.0:
                        game_bounds = get_game_client_bounds()
                        last_bg_bounds_check = now
                    else:
                        game_bounds = last_game_bounds
                    changed = stash_ready or allflame_receiver_ready or reward_detected or bestiary_detected or bestiary_inventory_ready or faustus_detected or foreground != last_foreground or game_bounds != last_game_bounds
                    stash_ready = allflame_receiver_ready = reward_detected = bestiary_detected = bestiary_inventory_ready = faustus_detected = False
                    stash_matched_count = stash_missed_count = 0
                    allflame_receiver_matched_count = allflame_receiver_missed_count = 0
                    reward_matched_count = reward_missed_count = 0
                    bestiary_matched_count = bestiary_missed_count = 0
                    bestiary_inv_matched_count = bestiary_inv_missed_count = 0
                    faustus_matched_count = faustus_missed_count = 0
                    last_inventory_matched = False
                    if changed:
                        emit("detection-state", ready=False, inventoryReady=False, stashReady=False, rewardDetected=False,
                             junfengReady=False, allflameReceiverReady=False, bestiaryDetected=False, bestiaryInventoryReady=False,
                             faustusDetected=False, foreground=False, gameBounds=game_bounds)
                    last_foreground = foreground
                    last_game_bounds = game_bounds
                    time.sleep(DETECTION_POLL_BACKGROUND_SECONDS)
                    continue

                game_bounds = get_game_client_bounds()
                if hasattr(matcher, "set_game_bounds"):
                    matcher.set_game_bounds(game_bounds)
                matches, scores = matcher.check_interface()
                if isinstance(matches, bool):
                    matches = {"stashMatched": matches, "rewardMatched": False,
                               "inventoryMatched": matches, "allflameReceiverMatched": False,
                               "bestiaryMatched": False, "bestiaryInventoryMatched": False,
                               "faustusMatched": False}
                stash_ready, stash_matched_count, stash_missed_count, stash_changed = advance_detection_state(
                    stash_ready, stash_matched_count, stash_missed_count, matches["stashMatched"])
                reward_detected, reward_matched_count, reward_missed_count, reward_changed = advance_detection_state(
                    reward_detected, reward_matched_count, reward_missed_count, matches["rewardMatched"])
                allflame_receiver_ready, allflame_receiver_matched_count, allflame_receiver_missed_count, allflame_receiver_changed = advance_detection_state(
                    allflame_receiver_ready, allflame_receiver_matched_count, allflame_receiver_missed_count,
                    matches.get("allflameReceiverMatched", False))
                bestiary_detected, bestiary_matched_count, bestiary_missed_count, bestiary_changed = advance_detection_state(
                    bestiary_detected, bestiary_matched_count, bestiary_missed_count,
                    matches.get("bestiaryMatched", False))
                bestiary_inventory_ready, bestiary_inv_matched_count, bestiary_inv_missed_count, bestiary_inv_changed = advance_detection_state(
                    bestiary_inventory_ready, bestiary_inv_matched_count, bestiary_inv_missed_count,
                    matches.get("bestiaryInventoryMatched", False))
                faustus_detected, faustus_matched_count, faustus_missed_count, faustus_changed = advance_detection_state(
                    faustus_detected, faustus_matched_count, faustus_missed_count,
                    matches.get("faustusMatched", False))
                junfeng_ready = reward_detected and matches["inventoryMatched"]
                inventory_changed = matches["inventoryMatched"] != last_inventory_matched
                interfaces = matcher.check_titles(game_bounds) if config.get("interface_titles") else {}
                if config.get("interface_titles") or stash_changed or reward_changed or allflame_receiver_changed or bestiary_changed or bestiary_inv_changed or faustus_changed or inventory_changed or foreground != last_foreground or game_bounds != last_game_bounds:
                    emit("detection-state", ready=stash_ready, inventoryReady=matches["inventoryMatched"], stashReady=stash_ready,
                         rewardDetected=reward_detected, junfengReady=junfeng_ready,
                         allflameReceiverReady=allflame_receiver_ready,
                         bestiaryDetected=bestiary_detected,
                         bestiaryInventoryReady=bestiary_inventory_ready,
                         faustusDetected=faustus_detected,
                         foreground=foreground, gameBounds=game_bounds,
                         interfaces=interfaces,
                         titleIssues=getattr(matcher, 'title_issues', {}), **scores)
                last_foreground = foreground
                last_game_bounds = game_bounds
                last_inventory_matched = matches["inventoryMatched"]
                time.sleep(compute_detection_poll_interval(
                    foreground,
                    ready_states=(stash_ready, reward_detected, allflame_receiver_ready, bestiary_detected, bestiary_inventory_ready, faustus_detected),
                    pending_match_counts=(stash_matched_count, reward_matched_count, allflame_receiver_matched_count, bestiary_matched_count, bestiary_inv_matched_count, faustus_matched_count),
                    active_interfaces=interfaces,
                ))
            except Exception as exc:
                print(traceback.format_exc(), file=sys.stderr, flush=True)
                emit("detection-error", reason=str(exc))
                time.sleep(1)
    finally:
        if hasattr(matcher, "close"):
            matcher.close()
    return 0


def abort(reason, stats):
    emit("stash-aborted", reason=reason, **stats)
    return 1


def _has_enabled_blacklist_rules(rules):
    return any(rule["enabled"] for rule in normalize_blacklist(rules))


def _is_visual_occupancy_enabled(config):
    if not isinstance(config, dict):
        return False
    return bool(config.get("visual_occupancy_enabled") or config.get("visualOccupancyEnabled"))


def _resolve_requested_extra_columns(inventory):
    layout = inventory.get("layout", {}) if isinstance(inventory, dict) else {}
    if not bool(layout.get("extraEnabled", False)):
        return 0
    try:
        return max(1, min(EXTRA_INVENTORY_MAX_COLUMNS, int(layout.get("extraColumns", 1))))
    except (TypeError, ValueError):
        return 1


def resolve_bag_speed_mode(config):
    if not isinstance(config, dict):
        return "fixed"
    raw_timing_mode = config.get("automation_timing_mode")
    if raw_timing_mode == "manual":
        return "fixed"
    if raw_timing_mode == "auto":
        return "adaptive"
    raw_speed_mode = config.get("speed_mode")
    if raw_speed_mode == "adaptive":
        return "adaptive"
    return "fixed"


def can_use_direct_click(config, pre_screen_summary):
    if not isinstance(config, dict) or not isinstance(pre_screen_summary, dict):
        return False
    visual_occupancy = _is_visual_occupancy_enabled(config)
    mode = pre_screen_summary.get("mode")
    if visual_occupancy:
        if mode not in ("model", "heuristic"):
            return False
    else:
        if resolve_bag_speed_mode(config) != "adaptive":
            return False
        if mode != "model":
            return False
    if bool(config.get("force_unique_stash", False)):
        return False
    if bool(config.get("statistics_collection_active", False)):
        return False
    if _has_enabled_blacklist_rules(config.get("blacklist", [])):
        return False
    return True


NATIVE_INVENTORY_COLUMNS = 12
NATIVE_INVENTORY_ROWS = 5
DEFAULT_EMPTY_SLOT_THRESHOLD = 0.98
DEFAULT_TAIL_EMPTY_SLOT_THRESHOLD = 0.85
# 12×5 背包判空格芯内缩比例（14%）：避开行间金属格线与顶/底厚金属外框入侵，同时在 12,791 个真实物品样本上零额外漏存。
INVENTORY_EMPTY_MARGIN_RATIO = 0.14


def _normalize_inventory_region(region):
    if isinstance(region, (tuple, list)) and len(region) == 4:
        try:
            raw_left, raw_top, raw_right, raw_bottom = [float(v) for v in region]
        except (TypeError, ValueError):
            return None
        left, right = (raw_left, raw_right) if raw_left <= raw_right else (raw_right, raw_left)
        top, bottom = (raw_top, raw_bottom) if raw_top <= raw_bottom else (raw_bottom, raw_top)
        if all(math.isfinite(v) for v in (left, top, right, bottom)) and right > left and bottom > top:
            return (left, top, right, bottom)
        return None
    if not isinstance(region, dict):
        return None
    try:
        if all(key in region for key in ("left", "top", "right", "bottom")):
            raw_left = float(region["left"])
            raw_top = float(region["top"])
            raw_right = float(region["right"])
            raw_bottom = float(region["bottom"])
            left, right = (raw_left, raw_right) if raw_left <= raw_right else (raw_right, raw_left)
            top, bottom = (raw_top, raw_bottom) if raw_top <= raw_bottom else (raw_bottom, raw_top)
        elif all(key in region for key in ("x", "y", "width", "height")):
            left = float(region["x"])
            top = float(region["y"])
            right = left + float(region["width"])
            bottom = top + float(region["height"])
        else:
            return None
        if all(math.isfinite(v) for v in (left, top, right, bottom)) and right > left and bottom > top:
            return (left, top, right, bottom)
    except (KeyError, TypeError, ValueError):
        return None
    return None


def _resolve_inventory_grid(inventory):
    inv = inventory if isinstance(inventory, dict) else {}
    start = inv.get("startPos") if isinstance(inv.get("startPos"), dict) else {}
    slot = inv.get("slotSize") if isinstance(inv.get("slotSize"), dict) else {}
    try:
        start_x = int(start.get("x", 0))
    except (TypeError, ValueError):
        start_x = 0
    try:
        start_y = int(start.get("y", 0))
    except (TypeError, ValueError):
        start_y = 0
    try:
        slot_w = int(slot.get("w", 0))
    except (TypeError, ValueError):
        slot_w = 0
    try:
        slot_h = int(slot.get("h", 0))
    except (TypeError, ValueError):
        slot_h = 0
    region = _normalize_inventory_region(inv.get("region"))
    if region is not None:
        left, top, right, bottom = region
        cell_w = (right - left) / float(NATIVE_INVENTORY_COLUMNS)
        cell_h = (bottom - top) / float(NATIVE_INVENTORY_ROWS)
        if slot_w <= 0:
            slot_w = max(1, int(round(cell_w)))
        if slot_h <= 0:
            slot_h = max(1, int(round(cell_h)))
        if start_x == 0 and start_y == 0:
            start_x = int(round(left + cell_w * 0.5))
            start_y = int(round(top + cell_h * 0.5))
    aligned_region = _normalize_inventory_region(inv.get("_alignedBounds"))
    aligned_bounds = (
        tuple(int(round(v)) for v in aligned_region)
        if aligned_region is not None
        else None
    )
    prescan_region = _normalize_inventory_region(inv.get("_prescanAlignedBounds"))
    prescan_aligned_bounds = (
        tuple(int(round(v)) for v in prescan_region)
        if prescan_region is not None
        else None
    )
    return {
        "start_x": start_x,
        "start_y": start_y,
        "slot_w": slot_w,
        "slot_h": slot_h,
        "region": region,
        "aligned_bounds": aligned_bounds,
        "prescan_aligned_bounds": prescan_aligned_bounds,
    }


def _compute_inventory_slot_center(grid, column, row):
    region = grid.get("region") if isinstance(grid, dict) else None
    if region is not None:
        left, top, right, bottom = region
        x = int(round(left + (float(column) + 0.5) * (right - left) / float(NATIVE_INVENTORY_COLUMNS)))
        y = int(round(top + (float(row) + 0.5) * (bottom - top) / float(NATIVE_INVENTORY_ROWS)))
        return x, y
    return (
        int(grid["start_x"] + column * grid["slot_w"]),
        int(grid["start_y"] + row * grid["slot_h"]),
    )


def _resolve_inventory_bounds(start_x, start_y, slot_width, slot_height, region=None):
    normalized = _normalize_inventory_region(region)
    if normalized is not None:
        r_left, r_top, r_right, r_bottom = normalized
        return (
            int(round(r_left)),
            int(round(r_top)),
            int(round(r_right)),
            int(round(r_bottom)),
        )
    if slot_width <= 0 or slot_height <= 0:
        return None
    left = int(round(start_x - slot_width / 2.0))
    top = int(round(start_y - slot_height / 2.0))
    right = int(round(left + slot_width * NATIVE_INVENTORY_COLUMNS))
    bottom = int(round(top + slot_height * NATIVE_INVENTORY_ROWS))
    return (left, top, right, bottom)


def _resolve_strict_empty_threshold(config):
    model_config = config.get("emptySlotModel", {}) if isinstance(config, dict) else {}
    raw = model_config.get("threshold")
    if raw is not None:
        try:
            value = float(raw)
            if math.isfinite(value) and 0.0 < value <= 1.0:
                return value
        except (TypeError, ValueError):
            pass
    return DEFAULT_EMPTY_SLOT_THRESHOLD


def _resolve_tail_empty_threshold(config):
    model_config = config.get("emptySlotModel", {}) if isinstance(config, dict) else {}
    raw = model_config.get("tailThreshold", model_config.get("tail_threshold"))
    if raw is not None:
        try:
            value = float(raw)
            if math.isfinite(value) and 0.0 < value <= 1.0:
                return value
        except (TypeError, ValueError):
            pass
    return DEFAULT_TAIL_EMPTY_SLOT_THRESHOLD


def compute_inventory_park_position(start_x, start_y, width, height, region=None):
    bounds = _resolve_inventory_bounds(start_x, start_y, width, height, region=region)
    if bounds is None:
        return None
    left, top, right, bottom = bounds
    grid_w = right - left
    grid_h = bottom - top
    if grid_w <= 0 or grid_h <= 0:
        return None
    cell_w = grid_w / float(NATIVE_INVENTORY_COLUMNS)
    cell_h = grid_h / float(NATIVE_INVENTORY_ROWS)
    gap_y = max(24, int(round(cell_h * 0.9)))
    # 优先停靠在原生 12×5 背包上方偏右的空白装饰区（避开左侧扩充背包与中上方 5 瓶药剂槽），
    # 同时严格留在当前显示器水平区间 [left, right] 内，避免负坐标副屏误甩回主屏。
    park_x = int(round(right - max(12.0, cell_w * 0.75)))
    park_x = max(left, min(right, park_x))
    has_top_space = (top < 0) or (top >= max(32, gap_y + 8))
    if has_top_space:
        park_y = int(round(top - gap_y))
    else:
        park_y = int(round(bottom + gap_y))
    return (park_x, park_y)


def _resolve_visible_screen_bounds(screen, native_bounds):
    """根据 mss.monitors 推导包含原生背包的屏幕可视边界；无 monitors 时按坐标原点保守校验。"""
    n_left, n_top, n_right, n_bottom = native_bounds
    monitors = getattr(screen, "monitors", None) if screen is not None else None
    if isinstance(monitors, (list, tuple)) and monitors:
        cx = (n_left + n_right) / 2.0
        cy = (n_top + n_bottom) / 2.0
        candidates = monitors[1:] if len(monitors) > 1 else monitors
        for mon in candidates:
            if not isinstance(mon, dict):
                continue
            ml = int(mon.get("left", 0))
            mt = int(mon.get("top", 0))
            mw = int(mon.get("width", 0))
            mh = int(mon.get("height", 0))
            if mw > 0 and mh > 0 and ml <= cx < ml + mw and mt <= cy < mt + mh:
                return (ml, mt, ml + mw, mt + mh)
        virtual = monitors[0]
        if isinstance(virtual, dict):
            vl = int(virtual.get("left", 0))
            vt = int(virtual.get("top", 0))
            vw = int(virtual.get("width", 0))
            vh = int(virtual.get("height", 0))
            if vw > 0 and vh > 0:
                return (vl, vt, vl + vw, vt + vh)
    if n_left >= 0 and n_top >= 0:
        return (0, 0, None, None)
    return None


def _resolve_inventory_capture_bounds(
    start_x,
    start_y,
    slot_width,
    slot_height,
    region=None,
    extra_columns=0,
    visible_bounds=None,
):
    native_bounds = _resolve_inventory_bounds(start_x, start_y, slot_width, slot_height, region=region)
    if native_bounds is None:
        return None, 0
    n_left, n_top, n_right, n_bottom = native_bounds
    grid_w = n_right - n_left
    grid_h = n_bottom - n_top
    if grid_w <= 0 or grid_h <= 0:
        return None, 0
    req_extra = max(0, min(EXTRA_INVENTORY_MAX_COLUMNS, int(extra_columns or 0)))
    if req_extra <= 0:
        return native_bounds, 0
    cell_w = grid_w / float(NATIVE_INVENTORY_COLUMNS)
    valid_extra = 0
    for count in range(1, req_extra + 1):
        cand_left = int(round(n_left - count * cell_w))
        if visible_bounds is not None:
            v_left = visible_bounds[0]
            if v_left is not None and cand_left < v_left:
                break
        valid_extra = count
    capture_left = int(round(n_left - valid_extra * cell_w)) if valid_extra > 0 else n_left
    return (capture_left, n_top, n_right, n_bottom), valid_extra


def _resolve_inventory_subgrid_bounds(grid, min_col, min_row, max_col, max_row):
    aligned = grid.get("aligned_bounds") if isinstance(grid, dict) else None
    native_bounds = (
        aligned
        if aligned is not None
        else _resolve_inventory_bounds(
            grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"], region=grid.get("region")
        )
    )
    if native_bounds is None:
        return None
    n_left, n_top, n_right, n_bottom = native_bounds
    grid_w = n_right - n_left
    grid_h = n_bottom - n_top
    if grid_w <= 0 or grid_h <= 0:
        return None
    cell_w = grid_w / float(NATIVE_INVENTORY_COLUMNS)
    cell_h = grid_h / float(NATIVE_INVENTORY_ROWS)
    sub_left = int(round(n_left + min_col * cell_w))
    sub_right = int(round(n_left + (max_col + 1) * cell_w))
    sub_top = int(round(n_top + min_row * cell_h))
    sub_bottom = int(round(n_top + (max_row + 1) * cell_h))
    if sub_right <= sub_left or sub_bottom <= sub_top:
        return None
    return (sub_left, sub_top, sub_right, sub_bottom)


def _park_cursor_outside_inventory(start_x, start_y, width, height, controller=None, region=None, extra_columns=0):
    bounds = _resolve_inventory_bounds(start_x, start_y, width, height, region=region)
    if bounds is None:
        return False
    left, top, right, bottom = bounds
    grid_w = right - left
    grid_h = bottom - top
    if grid_w <= 0 or grid_h <= 0:
        return False
    cell_w = grid_w / float(NATIVE_INVENTORY_COLUMNS)
    cell_h = grid_h / float(NATIVE_INVENTORY_ROWS)
    margin_x = max(12, int(round(cell_w / 2.0)))
    margin_y = max(12, int(round(cell_h / 2.0)))
    extra_guard_cols = max(2.2, float(max(0, int(extra_columns or 0))) + 0.5)
    left_guard = left - max(margin_x, int(round(cell_w * extra_guard_cols)))
    current = None
    native = getattr(controller, "_native_input", None)
    if native is not None:
        current = native.get_cursor_pos()
    elif sys.platform == "win32":
        try:
            pt = wintypes.POINT()
            if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
                current = (int(pt.x), int(pt.y))
        except Exception:
            current = None
    if current is not None:
        cx, cy = current
        inside = left_guard <= cx <= (right + margin_x) and (top - margin_y) <= cy <= (bottom + margin_y)
        if not inside:
            return False
    park_pos = compute_inventory_park_position(start_x, start_y, width, height, region=region)
    if park_pos is None:
        return False
    park_x, park_y = park_pos
    if sys.platform == "win32":
        if not is_game_foreground():
            return False
        ctypes.windll.user32.SetCursorPos(int(park_x), int(park_y))
        if native is not None:
            native.nudge_mouse_hover()
    elif controller is not None and hasattr(controller, "move"):
        try:
            controller.move(park_x, park_y, delay_seconds=0.0)
        except TypeError:
            controller.move(park_x, park_y)
    time.sleep(CURSOR_PARK_SETTLE_SECONDS)
    return True


def _is_unique_fingerprint_suspicious(previous_text, current_text, item):
    if not previous_text or previous_text != current_text or not isinstance(item, dict):
        return False
    # 可堆叠通货/地图碎片/圣甲虫等允许相邻两格文本完全相同；不可堆叠装备重复高度疑似悬停未刷新。
    if re.search(r"(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]", current_text):
        return False
    rarity = str(item.get("rarity") or "").casefold()
    return rarity in ("rare", "稀有", "unique", "传奇", "傳奇")


def _move_slot(controller, x, y, delay_seconds=None):
    if delay_seconds is not None and hasattr(controller, "move_with_delay"):
        return controller.move_with_delay(x, y, delay_seconds)
    return controller.move(x, y)


def _copy_slot(controller, ctrl_held=False, slot_expected_non_empty=False, had_retry=False):
    if ctrl_held or slot_expected_non_empty or had_retry:
        try:
            return controller.copy_item_text(
                ctrl_held=ctrl_held,
                slot_expected_non_empty=slot_expected_non_empty,
                had_retry=had_retry,
            )
        except TypeError:
            return controller.copy_item_text()
    return controller.copy_item_text()


def _find_potential_multislot_neighbors(
    col,
    row,
    remaining_targets,
    phase_col_min,
    phase_col_max,
    excluded_slots=None,
    empty_slots=None,
):
    """仅当 (col, row) 在 2×4 范围内存在紧邻连通的右侧或下方已占用格时，返回同一连通块内的后续待点格。"""
    excluded = set(excluded_slots or ())
    empties = empty_slots or ()
    non_empty_excluded = {slot for slot in excluded if slot not in empties}
    bridge_slots = set(remaining_targets) | non_empty_excluded
    if not bridge_slots:
        return []

    has_excluded_above = (col, row - 1) in non_empty_excluded
    direct_adjacent = (
        (col + 1 <= phase_col_max and (col + 1, row) in bridge_slots)
        or (row + 1 < NATIVE_INVENTORY_ROWS and (col, row + 1) in bridge_slots)
        or has_excluded_above
    )
    if not direct_adjacent:
        return []

    col_max = min(phase_col_max, col + 1)
    row_min = max(0, row - 3) if has_excluded_above else row
    row_max = min(NATIVE_INVENTORY_ROWS - 1, row + 3)

    visited = {(col, row)}
    stack = [(col, row)]
    neighbors = []
    while stack:
        cur_c, cur_r = stack.pop()
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nc, nr = cur_c + dc, cur_r + dr
            if nc < col or nc > col_max or nr < row_min or nr > row_max:
                continue
            if (nc, nr) in visited or (nc, nr) not in bridge_slots:
                continue
            visited.add((nc, nr))
            stack.append((nc, nr))
            if (nc, nr) in remaining_targets:
                neighbors.append((nc, nr))
    neighbors.sort()
    return neighbors


def _rescan_cleared_multislot_neighbors(
    config,
    clicked_slot,
    remaining_targets,
    phase_col_min,
    phase_col_max,
    excluded_slots=None,
    empty_slots=None,
    aligned_bounds=None,
):
    """点击某有物品格后，若存在 2×4 连通邻格则做局部复扫：仅当原格在严格阈值下确认已变空时，才跳过同步变空的连通邻格。"""
    col, row = clicked_slot
    neighbors = _find_potential_multislot_neighbors(
        col,
        row,
        remaining_targets,
        phase_col_min,
        phase_col_max,
        excluded_slots=excluded_slots,
        empty_slots=empty_slots,
    )
    if not neighbors:
        return set()
    if not is_running or not is_game_foreground():
        return set()
    time.sleep(MULTISLOT_RESCAN_SETTLE_SECONDS)
    if not is_running or not is_game_foreground():
        return set()
    strict_threshold = _resolve_strict_empty_threshold(config)
    probe_slots = [clicked_slot] + neighbors
    neighbor_set = set(neighbors)
    rescan_config = config
    if aligned_bounds is not None and isinstance(config, dict):
        inv_copy = dict(config.get("inventory") or {})
        inv_copy["_alignedBounds"] = aligned_bounds
        rescan_config = {**config, "inventory": inv_copy}
    if classify_inventory_subgrid_empty_slots is not _DEFAULT_CLASSIFY_INVENTORY_SUBGRID_EMPTY_SLOTS:
        empty, summary = classify_inventory_subgrid_empty_slots(
            rescan_config, probe_slots, threshold_override=strict_threshold
        )
    elif classify_inventory_empty_slots is not _DEFAULT_CLASSIFY_INVENTORY_EMPTY_SLOTS:
        rescan_model_cfg = dict(rescan_config.get("emptySlotModel") or {})
        rescan_model_cfg["threshold"] = strict_threshold
        rescan_cfg = {**rescan_config, "emptySlotModel": rescan_model_cfg}
        empty, summary = classify_inventory_empty_slots(rescan_cfg)
    else:
        empty, summary = classify_inventory_subgrid_empty_slots(
            rescan_config, probe_slots, threshold_override=strict_threshold
        )
    if summary.get("mode") not in ("model", "heuristic"):
        return set()
    # 原格变空前置硬门控：若刚点击的原格尚未确认变空（如满仓或国际服高 RTT 仍弹着暗色 Tooltip 遮挡邻格），严禁跳过任何邻格。
    if clicked_slot not in empty:
        return set()
    return empty & neighbor_set


def _is_extra_slot_out_of_bounds(column, phase_index, pre_screen_summary):
    if phase_index <= 0 or column >= 0:
        return False
    classified_extra = pre_screen_summary.get("extraColumnsClassified") if isinstance(pre_screen_summary, dict) else None
    if classified_extra is None:
        return False
    return column < -int(classified_extra)


def _run_visual_direct_click_all_phases(
    config,
    controller,
    scan_phases,
    start_x,
    start_y,
    width,
    height,
    empty_slots,
    pre_screen_summary,
    total_slots,
    stats,
    adaptive,
    region=None,
    requested_extra=0,
):
    grid = {
        "start_x": start_x,
        "start_y": start_y,
        "slot_w": width,
        "slot_h": height,
        "region": _normalize_inventory_region(region),
    }
    clicked_slots = []
    skipped_by_rescan_slots = []
    tail_retries = 0
    for phase_index, phase in enumerate(scan_phases):
        if not phase:
            continue
        phase_col_min = min(entry["column"] for entry in phase)
        phase_col_max = max(entry["column"] for entry in phase)
        excluded_set = {(entry["column"], entry["row"]) for entry in phase if entry["excluded"]}
        phase_targets = []
        skipped_empty_in_phase = 0
        skipped_oob_in_phase = 0
        for target in phase:
            if target["excluded"]:
                continue
            column, row = target["column"], target["row"]
            if _is_extra_slot_out_of_bounds(column, phase_index, pre_screen_summary):
                skipped_oob_in_phase += 1
                continue
            if (column, row) in empty_slots:
                skipped_empty_in_phase += 1
                continue
            phase_targets.append((column, row))
        if skipped_empty_in_phase > 0 or skipped_oob_in_phase > 0:
            stats["emptySlots"] += skipped_empty_in_phase
            stats["scannedSlots"] += skipped_empty_in_phase + skipped_oob_in_phase
            emit_progress(stats, total_slots)

        remaining_targets = set(phase_targets)
        visited_or_skipped = set()
        for column, row in phase_targets:
            if (column, row) in visited_or_skipped:
                continue
            if not is_running:
                return False, runtime_stop_reason or "user-stopped", tail_retries
            if not is_game_foreground():
                return False, "game-not-foreground", tail_retries
            visited_or_skipped.add((column, row))
            remaining_targets.discard((column, row))
            x, y = _compute_inventory_slot_center(grid, column, row)
            if not _move_slot(controller, x, y):
                if not is_running:
                    return False, runtime_stop_reason or "user-stopped", tail_retries
                stats["unreadableSlots"] += 1
                stats["scannedSlots"] += 1
                emit_progress(stats, total_slots)
                continue
            click_fn = controller.click_with_ctrl if (getattr(controller, "ctrl_session_held", False) and hasattr(controller, "click_with_ctrl")) else controller.ctrl_click
            if not click_fn():
                stats["scannedSlots"] += 1
                emit_progress(stats, total_slots)
                return False, runtime_stop_reason or "transfer-unconfirmed", tail_retries
            if adaptive is None:
                time.sleep(STASH_SETTLE_SECONDS)
            clicked_slots.append((column, row))
            stats["stashedSlots"] += 1
            stats["scannedSlots"] += 1
            if adaptive is not None:
                adaptive.record_direct_click_success()
            emit_progress(stats, total_slots)

            if remaining_targets:
                cleared = _rescan_cleared_multislot_neighbors(
                    config,
                    (column, row),
                    remaining_targets,
                    phase_col_min,
                    phase_col_max,
                    excluded_slots=excluded_set,
                    empty_slots=empty_slots,
                    aligned_bounds=pre_screen_summary.get("alignedBounds") if isinstance(pre_screen_summary, dict) else None,
                )
                if cleared:
                    for cleared_slot in sorted(cleared):
                        visited_or_skipped.add(cleared_slot)
                        remaining_targets.discard(cleared_slot)
                        skipped_by_rescan_slots.append(cleared_slot)
                    stats["skippedOccupiedSlots"] += len(cleared)
                    stats["scannedSlots"] += len(cleared)
                    emit_progress(stats, total_slots)

    # 尾帧 1 轮无遮挡兜底复核（覆盖已点击格与主循环因局部复扫跳过的格子，确保 0% 漏存）
    tail_check_slots = list(dict.fromkeys(clicked_slots + skipped_by_rescan_slots))
    skipped_by_rescan_set = set(skipped_by_rescan_slots)
    if tail_check_slots:
        if not is_running:
            return False, runtime_stop_reason or "user-stopped", tail_retries
        if not is_game_foreground():
            return False, "game-not-foreground", tail_retries
        _park_cursor_outside_inventory(
            start_x, start_y, width, height, controller,
            region=grid["region"], extra_columns=requested_extra,
        )
        time.sleep(max(DIRECT_CLICK_TAIL_SETTLE_MIN_SECONDS, STASH_SETTLE_SECONDS * 3.0))
        if not is_running:
            return False, runtime_stop_reason or "user-stopped", tail_retries
        if not is_game_foreground():
            return False, "game-not-foreground", tail_retries
        tail_threshold = _resolve_tail_empty_threshold(config)
        tail_model_config = dict(config.get("emptySlotModel") or {})
        tail_model_config["threshold"] = tail_threshold
        prescan_aligned = pre_screen_summary.get("alignedBounds") if isinstance(pre_screen_summary, dict) else None
        if prescan_aligned is not None:
            tail_inventory = dict(config.get("inventory") or {})
            tail_inventory["_prescanAlignedBounds"] = prescan_aligned
            tail_config = {**config, "emptySlotModel": tail_model_config, "inventory": tail_inventory}
        else:
            tail_config = {**config, "emptySlotModel": tail_model_config}
        tail_empty, tail_summary = classify_inventory_empty_slots(tail_config)
        if tail_summary.get("mode") in ("model", "heuristic"):
            residual = [slot for slot in tail_check_slots if slot not in tail_empty]
            if residual:
                if adaptive is not None:
                    adaptive.record_anomaly("tail-residual")
                retry_delay = adaptive.move_delay_seconds() if adaptive is not None else None
                tail_retries = len(residual)
                for column, row in residual:
                    if not is_running:
                        return False, runtime_stop_reason or "user-stopped", tail_retries
                    if not is_game_foreground():
                        return False, "game-not-foreground", tail_retries
                    x, y = _compute_inventory_slot_center(grid, column, row)
                    if not _move_slot(controller, x, y, delay_seconds=retry_delay):
                        if not is_running:
                            return False, runtime_stop_reason or "user-stopped", tail_retries
                        continue
                    click_fn = controller.click_with_ctrl if (getattr(controller, "ctrl_session_held", False) and hasattr(controller, "click_with_ctrl")) else controller.ctrl_click
                    if not click_fn():
                        return False, runtime_stop_reason or "transfer-unconfirmed", tail_retries
                    if (column, row) in skipped_by_rescan_set:
                        stats["stashedSlots"] += 1
                        stats["skippedOccupiedSlots"] = max(0, stats["skippedOccupiedSlots"] - 1)
                    if adaptive is None:
                        time.sleep(STASH_SETTLE_SECONDS)
    return True, "", tail_retries


def _run_direct_click_native_phase(
    config,
    controller,
    phase,
    start_x,
    start_y,
    width,
    height,
    empty_slots,
    empty_slot_threshold,
    total_slots,
    stats,
    adaptive,
    region=None,
    pre_screen_summary=None,
):
    grid = {
        "start_x": start_x,
        "start_y": start_y,
        "slot_w": width,
        "slot_h": height,
        "region": _normalize_inventory_region(region),
    }
    clicked_slots = []
    consecutive_empty_slots = 0
    early_stopped = False
    tail_retries = 0
    for target in phase:
        if target["excluded"]:
            stats["emptySlots"] += consecutive_empty_slots
            consecutive_empty_slots = 0
            continue
        if not is_running:
            return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
        if not is_game_foreground():
            return False, "game-not-foreground", early_stopped, tail_retries, consecutive_empty_slots
        column, row = target["column"], target["row"]
        if (column, row) in empty_slots:
            consecutive_empty_slots += 1
            stats["scannedSlots"] += 1
            if consecutive_empty_slots >= empty_slot_threshold:
                stats["emptySlots"] += consecutive_empty_slots
                consecutive_empty_slots = 0
                early_stopped = True
                emit_progress(stats, total_slots)
                break
            emit_progress(stats, total_slots)
            continue
        stats["emptySlots"] += consecutive_empty_slots
        consecutive_empty_slots = 0
        x, y = _compute_inventory_slot_center(grid, column, row)
        if not _move_slot(controller, x, y):
            if not is_running:
                return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
            stats["unreadableSlots"] += 1
            stats["scannedSlots"] += 1
            emit_progress(stats, total_slots)
            continue
        click_fn = controller.click_with_ctrl if (getattr(controller, "ctrl_session_held", False) and hasattr(controller, "click_with_ctrl")) else controller.ctrl_click
        if not click_fn():
            stats["scannedSlots"] += 1
            emit_progress(stats, total_slots)
            return False, runtime_stop_reason or "transfer-unconfirmed", early_stopped, tail_retries, consecutive_empty_slots
        clicked_slots.append((column, row))
        stats["stashedSlots"] += 1
        stats["scannedSlots"] += 1
        if adaptive is not None:
            adaptive.record_direct_click_success()
        emit_progress(stats, total_slots)

    # 尾帧截屏复核：采用独立容错阈值（默认 0.85 且 argmax == empty），如发现此前应被点走的格子仍有残留，触发 AIMD 退避并至多补点 1 轮。
    if clicked_slots:
        if not is_running:
            return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
        if not is_game_foreground():
            return False, "game-not-foreground", early_stopped, tail_retries, consecutive_empty_slots
        _park_cursor_outside_inventory(start_x, start_y, width, height, controller, region=grid["region"])
        time.sleep(max(DIRECT_CLICK_TAIL_SETTLE_MIN_SECONDS, STASH_SETTLE_SECONDS * 3.0))
        if not is_running:
            return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
        if not is_game_foreground():
            return False, "game-not-foreground", early_stopped, tail_retries, consecutive_empty_slots
        tail_threshold = _resolve_tail_empty_threshold(config)
        tail_model_config = dict(config.get("emptySlotModel") or {})
        tail_model_config["threshold"] = tail_threshold
        prescan_aligned = pre_screen_summary.get("alignedBounds") if isinstance(pre_screen_summary, dict) else None
        if prescan_aligned is not None:
            tail_inventory = dict(config.get("inventory") or {})
            tail_inventory["_prescanAlignedBounds"] = prescan_aligned
            tail_config = {**config, "emptySlotModel": tail_model_config, "inventory": tail_inventory}
        else:
            tail_config = {**config, "emptySlotModel": tail_model_config}
        tail_empty, tail_summary = classify_inventory_empty_slots(tail_config)
        if tail_summary.get("mode") == "model":
            residual = [slot for slot in clicked_slots if slot not in tail_empty]
            if residual:
                if adaptive is not None:
                    adaptive.record_anomaly("tail-residual")
                retry_delay = adaptive.move_delay_seconds() if adaptive is not None else None
                tail_retries = len(residual)
                for column, row in residual:
                    if not is_running:
                        return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
                    if not is_game_foreground():
                        return False, "game-not-foreground", early_stopped, tail_retries, consecutive_empty_slots
                    x, y = _compute_inventory_slot_center(grid, column, row)
                    if not _move_slot(controller, x, y, delay_seconds=retry_delay):
                        if not is_running:
                            return False, runtime_stop_reason or "user-stopped", early_stopped, tail_retries, consecutive_empty_slots
                        continue
                    click_fn = controller.click_with_ctrl if (getattr(controller, "ctrl_session_held", False) and hasattr(controller, "click_with_ctrl")) else controller.ctrl_click
                    if not click_fn():
                        return False, runtime_stop_reason or "transfer-unconfirmed", early_stopped, tail_retries, consecutive_empty_slots
    stats["emptySlots"] += consecutive_empty_slots
    consecutive_empty_slots = 0
    return True, "", early_stopped, tail_retries, consecutive_empty_slots


def run_stash(config):
    apply_runtime_localization_snapshot(config)
    global runtime_stop_reason
    runtime_stop_reason = ""
    stats = empty_stats()
    apply_fixed_timing(config)
    if not is_game_foreground():
        return abort("game-not-foreground", stats)
    controller = InputController(config)
    speed_mode = resolve_bag_speed_mode(config)
    visual_occupancy_enabled = _is_visual_occupancy_enabled(config)
    adaptive = None
    if speed_mode == "adaptive" and getattr(controller, "_initialized", False):
        adaptive = AdaptiveSpeedController(
            operation_delay_ms=normalize_operation_delay(config.get("operation_delay_ms")),
            clipboard_confirm_ms=CLIPBOARD_RESPONSE_MIN_SECONDS * 1000.0,
            adaptive_profile=config.get("adaptive_profile"),
        )
        controller.adaptive_controller = adaptive
        controller.rate_limiter = TransferRateLimiter()
    inventory = config.get("inventory", {})
    grid = _resolve_inventory_grid(inventory)
    start_x, start_y = grid["start_x"], grid["start_y"]
    width, height = grid["slot_w"], grid["slot_h"]
    requested_extra = _resolve_requested_extra_columns(inventory)
    rules = config.get("blacklist", [])
    force_unique_stash = bool(config.get("force_unique_stash", False))
    item_footprints = inventory.get("itemFootprints", {})
    scan_phases = build_scan_phases(inventory)
    total_slots = sum(1 for phase in scan_phases for target in phase if not target["excluded"])
    empty_slot_threshold = max(1, min(60, int(inventory.get("emptySlotThreshold", 5))))
    consecutive_empty_slots = 0
    direct_click_used = False
    tail_retries = 0
    model_empty_slots = set()
    pre_screen_summary = {"mode": "fallback"}
    try:
        weights_path = str((config.get("emptySlotModel") or {}).get("weightsPath") or "")
        has_valid_grid = (grid["region"] is not None) or (width > 0 and height > 0)
        should_prescreen = has_valid_grid and (visual_occupancy_enabled or (speed_mode == "adaptive" and bool(weights_path)))
        if should_prescreen:
            _park_cursor_outside_inventory(
                start_x, start_y, width, height, controller,
                region=grid["region"], extra_columns=requested_extra if visual_occupancy_enabled else 0,
            )
            if not is_running:
                return abort(runtime_stop_reason or "user-stopped", stats)
            if not is_game_foreground():
                return abort("game-not-foreground", stats)
            model_empty_slots, pre_screen_summary = classify_inventory_empty_slots(config)

        visual_prescreen_ok = pre_screen_summary.get("mode") in ("model", "heuristic")
        use_direct_click = can_use_direct_click(config, pre_screen_summary)

        # 视觉判空开启且全盘识别为 0 个非保护有物品格：无需按 Ctrl 或移动点击，直接快速结束本轮入库。
        if visual_occupancy_enabled and visual_prescreen_ok:
            visual_target_count = 0
            visual_empty_count = 0
            for phase_index, phase in enumerate(scan_phases):
                for target in phase:
                    if target["excluded"]:
                        continue
                    column, row = target["column"], target["row"]
                    if _is_extra_slot_out_of_bounds(column, phase_index, pre_screen_summary):
                        continue
                    if (column, row) in model_empty_slots:
                        visual_empty_count += 1
                    else:
                        visual_target_count += 1
            if visual_target_count == 0:
                stats["emptySlots"] = visual_empty_count
                stats["scannedSlots"] = total_slots
                stats["progress"] = 100
                emit_progress(stats, total_slots)
                emit("stash-completed", **stats)
                return 0

        # 整轮持续持有 Ctrl（仅对真实初始化的 InputController 生效，保持旧单测 mock 兼容）
        if getattr(controller, "_initialized", False) and hasattr(controller, "hold_ctrl_session"):
            if not controller.hold_ctrl_session():
                return abort(runtime_stop_reason or "transfer-unconfirmed", stats)

        if visual_occupancy_enabled and use_direct_click:
            direct_click_used = True
            ok, reason, tail_retries = _run_visual_direct_click_all_phases(
                config, controller, scan_phases, start_x, start_y, width, height,
                model_empty_slots, pre_screen_summary, total_slots, stats, adaptive,
                region=grid["region"], requested_extra=requested_extra,
            )
            if not ok:
                return abort(reason, stats)
            stats["progress"] = 100
            extra = {"speedProfileSummary": adaptive.summary(config.get("environment_key"), stats["scannedSlots"], direct_click_used=True, tail_retries=tail_retries)} if adaptive is not None else {}
            emit("stash-completed", **stats, **extra)
            return 0

        last_copied_text = ""

        prescreened_empty_streak = 0
        copy_empty_streak = 0

        def _flush_interrupted_empty_streak():
            nonlocal consecutive_empty_slots, prescreened_empty_streak, copy_empty_streak
            if prescreened_empty_streak > 0:
                stats["emptySlots"] += prescreened_empty_streak
            if copy_empty_streak > 0:
                stats["unreadableSlots"] += copy_empty_streak
            prescreened_empty_streak = 0
            copy_empty_streak = 0
            consecutive_empty_slots = 0

        for phase_index, phase in enumerate(scan_phases):
            if phase_index == 0 and use_direct_click:
                direct_click_used = True
                ok, reason, early_stopped, tail_retries, consecutive_empty_slots = _run_direct_click_native_phase(
                    config, controller, phase, start_x, start_y, width, height,
                    model_empty_slots, empty_slot_threshold, total_slots, stats, adaptive,
                    region=grid["region"],
                    pre_screen_summary=pre_screen_summary,
                )
                if not ok:
                    return abort(reason, stats)
                if early_stopped:
                    extra = {"speedProfileSummary": adaptive.summary(config.get("environment_key"), stats["scannedSlots"], direct_click_used=True, tail_retries=tail_retries)} if adaptive is not None else {}
                    emit("stash-completed", reason="consecutive-empty-threshold", **stats, **extra)
                    return 0
                continue

            resolved_slots = set()
            ambiguous_slots = {
                (entry["column"], entry["row"]) for entry in phase if entry["excluded"]
            }
            phase_visually_classified = (
                visual_prescreen_ok if visual_occupancy_enabled else (phase_index == 0 and pre_screen_summary.get("mode") == "model")
            )
            phase_col_min = min((entry["column"] for entry in phase), default=0)
            phase_col_max = max((entry["column"] for entry in phase), default=0)
            excluded_set = set(ambiguous_slots)
            remaining_targets = {
                (entry["column"], entry["row"])
                for entry in phase
                if (
                    not entry["excluded"]
                    and not (visual_occupancy_enabled and _is_extra_slot_out_of_bounds(entry["column"], phase_index, pre_screen_summary))
                    and not (phase_visually_classified and (entry["column"], entry["row"]) in model_empty_slots)
                )
            }
            if phase_index > 0:
                _flush_interrupted_empty_streak()
            for target in phase:
                if target["excluded"]:
                    if not visual_occupancy_enabled:
                        _flush_interrupted_empty_streak()
                    continue
                if not is_running:
                    return abort(runtime_stop_reason or "user-stopped", stats)
                if not is_game_foreground():
                    return abort("game-not-foreground", stats)
                column, row = target["column"], target["row"]
                if visual_occupancy_enabled and _is_extra_slot_out_of_bounds(column, phase_index, pre_screen_summary):
                    stats["scannedSlots"] += 1
                    emit_progress(stats, total_slots)
                    continue
                if (column, row) in resolved_slots:
                    remaining_targets.discard((column, row))
                    if not visual_occupancy_enabled:
                        _flush_interrupted_empty_streak()
                    stats["skippedOccupiedSlots"] += 1
                    stats["scannedSlots"] += 1
                    emit_progress(stats, total_slots)
                    continue
                if phase_visually_classified and (column, row) in model_empty_slots:
                    if visual_occupancy_enabled:
                        stats["emptySlots"] += 1
                        stats["scannedSlots"] += 1
                        emit_progress(stats, total_slots)
                        continue
                    prescreened_empty_streak += 1
                    consecutive_empty_slots = prescreened_empty_streak + copy_empty_streak
                    stats["scannedSlots"] += 1
                    if consecutive_empty_slots >= empty_slot_threshold:
                        stats["emptySlots"] += consecutive_empty_slots
                        prescreened_empty_streak = 0
                        copy_empty_streak = 0
                        consecutive_empty_slots = 0
                        emit_progress(stats, total_slots)
                        extra = {"speedProfileSummary": adaptive.summary(config.get("environment_key"), stats["scannedSlots"], direct_click_used=direct_click_used, tail_retries=tail_retries)} if adaptive is not None else {}
                        emit("stash-completed", reason="consecutive-empty-threshold", **stats, **extra)
                        return 0
                    emit_progress(stats, total_slots)
                    continue

                remaining_targets.discard((column, row))
                x, y = _compute_inventory_slot_center(grid, column, row)
                copy_status = "unreadable"
                handled_item = None
                item_transferred = False
                slot_expected_non_empty = (phase_visually_classified and (column, row) not in model_empty_slots)
                ctrl_held = bool(getattr(controller, "ctrl_session_held", False))
                if not _move_slot(controller, x, y):
                    stats["unreadableSlots"] += 1
                    ambiguous_slots.add((column, row))
                else:
                    copy_status, text = _copy_slot(
                        controller,
                        ctrl_held=ctrl_held,
                        slot_expected_non_empty=slot_expected_non_empty,
                    )
                    if adaptive is not None and slot_expected_non_empty and copy_status == "empty":
                        # 预筛非空格首次复制无响应：判定当前悬停等待过快，触发 AIMD 退避并重试一次。
                        adaptive.record_anomaly("prescreened-copy-miss")
                        if is_running and is_game_foreground():
                            if _move_slot(controller, x, y, delay_seconds=adaptive.move_delay_seconds()):
                                copy_status, text = _copy_slot(
                                    controller,
                                    ctrl_held=ctrl_held,
                                    slot_expected_non_empty=True,
                                    had_retry=True,
                                )
                    if copy_status == "empty":
                        pass
                    elif copy_status != "copied":
                        stats["unreadableSlots"] += 1
                        ambiguous_slots.add((column, row))
                    else:
                        item = parse_item_header(text)
                        if adaptive is not None and item is not None and _is_unique_fingerprint_suspicious(last_copied_text, text, item):
                            adaptive.record_anomaly("stale-hover-duplicate")
                            if not is_running:
                                return abort(runtime_stop_reason or "user-stopped", stats)
                            if not is_game_foreground():
                                return abort("game-not-foreground", stats)
                            if _move_slot(controller, x, y, delay_seconds=adaptive.move_delay_seconds()):
                                retry_status, retry_text = _copy_slot(
                                    controller,
                                    ctrl_held=ctrl_held,
                                    slot_expected_non_empty=True,
                                    had_retry=True,
                                )
                                if retry_status == "copied":
                                    text = retry_text
                                    item = parse_item_header(text)
                                elif retry_status == "empty":
                                    copy_status = "empty"
                                    item = None
                                else:
                                    copy_status = "unreadable"
                                    item = None
                            else:
                                copy_status = "unreadable"
                                item = None
                        if copy_status == "empty":
                            pass
                        elif item is None:
                            stats["unreadableSlots"] += 1
                            ambiguous_slots.add((column, row))
                        elif find_blacklist_match(item, rules):
                            stats["blacklistedSlots"] += 1
                            last_copied_text = text
                            handled_item = item
                        elif item.get("unresolvedLocalizedName") and has_unresolved_name_blacklist_risk(rules):
                            stats["unreadableSlots"] += 1
                            ambiguous_slots.add((column, row))
                        else:
                            last_copied_text = text
                            transferred, reason = transfer_stash_item(
                                controller, item, force_unique_stash)
                            if not transferred:
                                stats["scannedSlots"] += 1
                                emit_progress(stats, total_slots)
                                return abort(reason, stats)
                            stats["stashedSlots"] += 1
                            quantity_match = re.search(r"(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)", text)
                            tracked_item = dict(item)
                            tracked_item.pop("unresolvedLocalizedName", None)
                            tracked_item["quantity"] = int(quantity_match.group(1).replace(",", "")) if quantity_match else 1
                            map_tier_match = re.search(r"(?:地图阶级|地圖階級|Map Tier)\s*[:：]\s*(\d+)", text)
                            if map_tier_match:
                                tracked_item["mapTier"] = int(map_tier_match.group(1))
                            gem_level_match = re.search(r"(?:^|\n)\s*(?:等级|等級|Level)\s*[:：]\s*(\d+)", text)
                            if gem_level_match and ("Gem" in str(item.get("category") or "") or "宝石" in str(item.get("category") or "") or "寶石" in str(item.get("category") or "")):
                                tracked_item["gemLevel"] = int(gem_level_match.group(1))
                            quality_match = re.search(r"(?:^|\n)\s*(?:品质|品質|Quality)\s*[:：]\s*\+?(\d+)%", text)
                            if quality_match:
                                tracked_item["gemQuality"] = int(quality_match.group(1))
                            sockets_match = re.search(r"(?:^|\n)\s*(?:插槽|Sockets)\s*[:：]\s*([^\r\n]+)", text)
                            if sockets_match:
                                link_groups = [len(group.split("-")) for group in sockets_match.group(1).strip().split() if group]
                                if link_groups:
                                    tracked_item["maxLinks"] = max(link_groups)
                            if isinstance(item.get("originalHeader"), dict) and item["originalHeader"].get("name"):
                                tracked_item["zhName"] = item["originalHeader"]["name"]
                            emit("stash-item-transferred", item=tracked_item)
                            handled_item = item
                            item_transferred = True
                if not is_running:
                    return abort(runtime_stop_reason or "user-stopped", stats)
                if handled_item:
                    footprint = resolve_item_footprint(handled_item, item_footprints)
                    resolved = resolved_footprint_slots(target, footprint, phase, ambiguous_slots)
                    resolved_slots.update(resolved)
                    remaining_targets.difference_update(resolved)
                    if (
                        visual_occupancy_enabled
                        and item_transferred
                        and phase_visually_classified
                        and remaining_targets
                        and not resolved
                        and not (footprint and footprint.get("width") == 1 and footprint.get("height") == 1)
                    ):
                        cleared = _rescan_cleared_multislot_neighbors(
                            config,
                            (column, row),
                            remaining_targets,
                            phase_col_min,
                            phase_col_max,
                            excluded_slots=excluded_set,
                            empty_slots=model_empty_slots,
                            aligned_bounds=pre_screen_summary.get("alignedBounds") if isinstance(pre_screen_summary, dict) else None,
                        )
                        if cleared:
                            resolved_slots.update(cleared)
                            remaining_targets.difference_update(cleared)
                if visual_occupancy_enabled:
                    if copy_status == "empty":
                        stats["emptySlots"] += 1
                    stats["scannedSlots"] += 1
                    emit_progress(stats, total_slots)
                    continue
                if copy_status == "empty":
                    copy_empty_streak += 1
                    consecutive_empty_slots = prescreened_empty_streak + copy_empty_streak
                else:
                    _flush_interrupted_empty_streak()
                stats["scannedSlots"] += 1
                if consecutive_empty_slots >= empty_slot_threshold:
                    stats["emptySlots"] += consecutive_empty_slots
                    prescreened_empty_streak = 0
                    copy_empty_streak = 0
                    consecutive_empty_slots = 0
                    emit_progress(stats, total_slots)
                    extra = {"speedProfileSummary": adaptive.summary(config.get("environment_key"), stats["scannedSlots"], direct_click_used=direct_click_used, tail_retries=tail_retries)} if adaptive is not None else {}
                    emit("stash-completed", reason="consecutive-empty-threshold", **stats, **extra)
                    return 0
                emit_progress(stats, total_slots)
        stats["emptySlots"] += consecutive_empty_slots
        stats["progress"] = 100
        extra = {"speedProfileSummary": adaptive.summary(config.get("environment_key"), stats["scannedSlots"], direct_click_used=direct_click_used, tail_retries=tail_retries)} if adaptive is not None else {}
        emit("stash-completed", **stats, **extra)
        return 0
    except Exception as exc:
        emit("stash-error", reason=str(exc), **stats)
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        return 2
    finally:
        if hasattr(controller, "release_ctrl_session"):
            controller.release_ctrl_session()
        else:
            controller.release_all()


def _scan_item(target, parsed, fingerprint, catalog, footprint=None, selectable=True, issue_code="", issue=""):
    category_id, category_label = resolve_batch_category(parsed.get("category"))
    width = int((footprint or {}).get("width", 1))
    height = int((footprint or {}).get("height", 1))
    if not category_id:
        selectable = False
        issue_code = issue_code or "UNSUPPORTED_CATEGORY"
        issue = issue or "该物品类别不支持批量制作"
    return {
        "id": "",
        "categoryId": category_id,
        "categoryLabel": category_label,
        "categoryRaw": parsed.get("category", ""),
        "rarity": parsed.get("rarity", ""),
        "name": parsed.get("name") or parsed.get("baseName") or "未知物品",
        "displayName": parsed.get("name") or parsed.get("baseName") or "未知物品",
        "baseType": resolve_catalog_base_type(parsed, catalog),
        "itemLevel": int(parsed.get("itemLevel") or 0),
        "isCorrupted": bool(parsed.get("isCorrupted")),
        "isMirrored": bool(parsed.get("isMirrored")),
        "isUnmodifiable": bool(parsed.get("isUnmodifiable")),
        "isUnidentified": bool(parsed.get("isUnidentified")),
        **({"itemTier": parsed["itemTier"]} if "itemTier" in parsed else {}),
        "x": int(target["column"]), "y": int(target["row"]),
        "width": width, "height": height,
        "footprintSource": "catalog" if footprint else "inferred-single",
        "selectable": bool(selectable),
        "issueCode": issue_code, "issue": issue,
        "identityFingerprint": fingerprint
    }


EMPTY_SLOT_MODEL_LABELS = ("highlighted", "dimmed", "empty")


def _capture_inventory_box(bounds, screen=None):
    ensure_scan_vision_dependencies()
    if bounds is None:
        raise RuntimeError("inventory-capture-invalid")
    left, top, right, bottom = bounds
    capture_width = int(right - left)
    capture_height = int(bottom - top)
    if capture_width <= 0 or capture_height <= 0:
        raise RuntimeError("inventory-capture-invalid")
    if screen is not None:
        shot = screen.grab({
            "left": int(left), "top": int(top),
            "width": capture_width, "height": capture_height
        })
    else:
        with mss_capture_context() as active_screen:
            shot = active_screen.grab({
                "left": int(left), "top": int(top),
                "width": capture_width, "height": capture_height
            })
    frame = np.frombuffer(shot.bgra, dtype=np.uint8).reshape(shot.height, shot.width, 4)
    image = np.ascontiguousarray(frame[:, :, :3])
    if image is None or not image.size:
        raise RuntimeError("inventory-capture-empty")
    return image


def _capture_inventory_grid(start_x, start_y, slot_width, slot_height, region=None):
    ensure_scan_vision_dependencies()
    bounds = _resolve_inventory_bounds(start_x, start_y, slot_width, slot_height, region=region)
    return _capture_inventory_box(bounds)


def _capture_inventory_grid_extended(start_x, start_y, slot_width, slot_height, region=None, extra_columns=0):
    ensure_scan_vision_dependencies()
    native_bounds = _resolve_inventory_bounds(start_x, start_y, slot_width, slot_height, region=region)
    if native_bounds is None:
        raise RuntimeError("inventory-capture-invalid")
    if int(extra_columns or 0) <= 0:
        return _capture_inventory_box(native_bounds), 0
    with mss_capture_context() as screen:
        visible_bounds = _resolve_visible_screen_bounds(screen, native_bounds)
        capture_bounds, valid_extra = _resolve_inventory_capture_bounds(
            start_x, start_y, slot_width, slot_height,
            region=region, extra_columns=extra_columns, visible_bounds=visible_bounds,
        )
        image = _capture_inventory_box(capture_bounds, screen=screen)
    return image, valid_extra


def _extract_grid_tiles_safe(image, columns, rows, margin_ratio=0.08, order="column-major"):
    try:
        from slot_highlight_classifier import extract_grid_tiles
        return extract_grid_tiles(image, columns, rows, margin_ratio=margin_ratio, order=order)
    except Exception:
        pass
    height, width = int(image.shape[0]), int(image.shape[1])
    coords = (
        ((column, row) for column in range(columns) for row in range(rows))
        if order == "column-major"
        else ((column, row) for row in range(rows) for column in range(columns))
    )
    tiles = []
    for column, row in coords:
        x0 = int(round(column * width / columns))
        x1 = int(round((column + 1) * width / columns))
        y0 = int(round(row * height / rows))
        y1 = int(round((row + 1) * height / rows))
        cell_w = max(1, x1 - x0)
        cell_h = max(1, y1 - y0)
        margin_x = max(1, int(round(cell_w * margin_ratio))) if cell_w > 2 else 0
        margin_y = max(1, int(round(cell_h * margin_ratio))) if cell_h > 2 else 0
        ix0 = min(x1 - 1, x0 + margin_x) if x1 > x0 else x0
        ix1 = max(ix0 + 1, x1 - margin_x) if x1 > x0 else x1
        iy0 = min(y1 - 1, y0 + margin_y) if y1 > y0 else y0
        iy1 = max(iy0 + 1, y1 - margin_y) if y1 > y0 else y1
        tile = image[iy0:iy1, ix0:ix1, :3]
        if tile.size == 0:
            raise RuntimeError("grid-tile-empty")
        tiles.append({"column": column, "row": row, "bounds": (x0, y0, x1, y1), "image": tile})
    return tiles


def _detect_inventory_vertical_alignment(native_bgr, nominal_cell_w):
    """基于 PoE 1 原生 12×5 背包低彩度暗金属横/纵格线与连续顶/底外框的纯 NumPy 纵向自对齐。

    安全门控：
    1) 正方形格高硬锚：以 nominal_cell_w 为基准锁紧 cell_h ∈ [0.970, 1.015] * nominal_cell_w，杜绝高度畸变；
    2) 低彩度中低亮度暗底金属细脊签名（luma 16..100, chroma <= 28, 上下暗邻域 <= 42），屏蔽高光/彩色装备插画与非背包纹理；
    3) 顶/底外框连续性硬校验（移入画面内的外框必须存在无断口金属边）与相对 dy=0 的显著边际增益门控，满包大件遮挡时保守不误漂移；
    4) 纵向列分隔线复核 + 暗底占比门控，拦截非背包画面（如圣所祭坛/周期地砖）与平色/噪声帧。
    """
    if native_bgr is None or getattr(native_bgr, "ndim", 0) != 3 or native_bgr.shape[2] < 3:
        return None
    h, w = int(native_bgr.shape[0]), int(native_bgr.shape[1])
    nominal_cell_h = h / float(NATIVE_INVENTORY_ROWS)
    cell_w_f = float(nominal_cell_w)
    if h < 100 or w < 200 or nominal_cell_h < 20.0 or cell_w_f < 20.0:
        return None

    x0 = max(1, int(round(w * 0.05)))
    x1 = min(w - 1, int(round(w * 0.95)))
    span_x = x1 - x0
    if span_x < 60:
        return None
    stride = 3 if span_x >= 600 else (2 if span_x >= 300 else 1)
    sub = native_bgr[:, x0:x1:stride, :3].astype(np.float32)
    b, g, r = sub[:, :, 0], sub[:, :, 1], sub[:, :, 2]
    luma = 0.114 * b + 0.587 * g + 0.299 * r
    chroma = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)

    # 非背包高亮/亮色地砖防护：PoE 1 背包即便满格也有 >=20% 暗黑格底/格边像素
    if float((luma <= 45.0).mean()) < 0.20:
        return None

    d = max(2, min(6, int(round(cell_w_f * 0.045))))
    if h <= 2 * d + 2:
        return None
    above = luma[:-2 * d, :]
    mid = luma[d:-d, :]
    below = luma[2 * d:, :]
    mid_chroma = chroma[d:-d, :]
    p_ridge = np.minimum(mid - above, mid - below)
    is_grid_px = (
        (mid >= 16.0)
        & (mid <= 100.0)
        & (mid_chroma <= 28.0)
        & (above <= 42.0)
        & (below <= 42.0)
        & (np.minimum(above, below) <= 30.0)
        & (p_ridge >= 8.0)
    )
    px_score = np.where(is_grid_px, np.clip((p_ridge - 6.0) / 22.0, 0.0, 1.0), 0.0)
    ridge_cov = np.zeros(h, dtype=np.float32)
    internal_raw = np.zeros(h, dtype=np.float32)
    ridge_cov[d:-d] = is_grid_px.mean(axis=1)
    internal_raw[d:-d] = np.where(ridge_cov[d:-d] >= 0.14, px_score.mean(axis=1), 0.0)
    internal = np.maximum.reduce([internal_raw, np.roll(internal_raw, 1), np.roll(internal_raw, -1)])
    internal[0] = 0.0
    internal[-1] = 0.0

    # 顶/底外框暗沟 + 连续低彩度金属外框条校验
    dark_cov = (luma <= 16.0).mean(axis=1)
    trench3 = np.maximum.reduce([dark_cov, np.roll(dark_cov, 1), np.roll(dark_cov, -1)])
    low_chroma_luma = np.where(chroma <= 32.0, luma, 0.0)
    row_metal_med = np.median(low_chroma_luma, axis=1)
    row_metal_p05 = np.percentile(low_chroma_luma, 5, axis=1)
    row_metal_p35 = np.percentile(low_chroma_luma, 35, axis=1)
    row_chroma_med = np.median(chroma, axis=1)
    metal_bright_cov = ((luma >= 20.0) & (luma <= 115.0) & (chroma <= 32.0)).mean(axis=1)

    outer_span = max(3, min(14, int(round(cell_w_f * 0.12))))
    top_edge = np.zeros(h, dtype=np.float32)
    bot_edge = np.zeros(h, dtype=np.float32)
    for y in range(outer_span, h - outer_span):
        tr = float(trench3[y])
        if tr < 0.55:
            continue
        ab_lo, ab_hi = max(0, y - outer_span), max(1, y - 1)
        bl_lo, bl_hi = min(h - 1, y + 2), min(h, y + outer_span + 1)
        ab_y = ab_lo + int(np.argmax(row_metal_med[ab_lo:ab_hi]))
        bl_y = bl_lo + int(np.argmax(row_metal_med[bl_lo:bl_hi]))
        ab_max = float(row_metal_med[ab_y])
        bl_max = float(row_metal_med[bl_y])
        if (
            24.0 <= ab_max <= 115.0
            and float(row_chroma_med[ab_y]) <= 28.0
            and float(row_metal_p35[ab_y]) >= 20.0
            and float(metal_bright_cov[ab_y]) >= 0.70
        ):
            top_edge[y] = tr * min(1.0, (ab_max - 15.0) / 35.0)
        if (
            24.0 <= bl_max <= 115.0
            and float(row_chroma_med[bl_y]) <= 28.0
            and float(row_metal_p05[bl_y]) >= 18.0
            and float(metal_bright_cov[bl_y]) >= 0.92
        ):
            bot_edge[y] = tr * min(1.0, (bl_max - 15.0) / 35.0)

    # 严格正方形格高窄区间搜索（锚定 nominal_cell_w）与 |dy_top| <= 0.42 * cell_w 防跨行约束
    max_dy = int(round(cell_w_f * 0.42))
    h_lo = max(18.0, cell_w_f * 0.970)
    h_hi = cell_w_f * 1.015
    ch_vals = np.linspace(h_lo, h_hi, max(7, int(round((h_hi - h_lo) * 2)) + 1)).astype(np.float32)
    dy_vals = np.arange(-max_dy, max_dy + 1, dtype=np.int32)

    ch_2d = ch_vals[:, None]
    dy_2d = dy_vals[None, :]
    total_int = np.zeros((len(ch_vals), len(dy_vals)), dtype=np.float32)
    strong_int_cnt = np.zeros((len(ch_vals), len(dy_vals)), dtype=np.int32)
    for k in range(1, NATIVE_INVENTORY_ROWS):
        yk = np.rint(dy_2d + k * ch_2d).astype(np.int32)
        inb = (yk >= d) & (yk < h - d)
        sc = np.where(inb, internal[np.clip(yk, 0, h - 1)], 0.0)
        total_int += sc
        strong_int_cnt += (inb & (sc >= 0.12)).astype(np.int32)

    y0 = dy_2d
    y5 = np.rint(dy_2d + float(NATIVE_INVENTORY_ROWS) * ch_2d).astype(np.int32)
    inb0 = (y0 >= outer_span) & (y0 < h - outer_span)
    inb5 = (y5 >= outer_span) & (y5 < h - outer_span)
    s_top = np.where(inb0, top_edge[np.clip(y0, 0, h - 1)], 0.0)
    s_bot = np.where(inb5, bot_edge[np.clip(y5, 0, h - 1)], 0.0)

    # 移入画面内的顶/底外缘必须真实命中连续金属外框，防止内部装备横纹伪造大偏移
    need_top_edge = y0 >= (outer_span + 3)
    need_bot_edge = y5 <= (h - outer_span - 3)
    outer_ok = (~need_top_edge | (s_top >= 0.40)) & (~need_bot_edge | (s_bot >= 0.40))

    prior = (
        -0.35 * np.abs(ch_2d - cell_w_f) / max(1.0, cell_w_f)
        - 0.03 * np.abs(dy_2d) / max(1.0, cell_w_f)
    )
    score = total_int + 0.85 * (s_top + s_bot) + prior

    # 相对零偏移基线的显著边际增益门控：信噪比不足时保守保持 dy=0
    zero_mask = (np.abs(dy_2d) <= 2) & (np.abs(y5 - h) <= 3)
    zero_scores = np.where(zero_mask, total_int + 0.85 * (s_top + s_bot), -1e9)
    best_zero_raw = float(np.max(zero_scores)) if np.any(zero_mask) else 0.0

    valid = (
        ((strong_int_cnt >= 3) | ((strong_int_cnt >= 2) & ((s_top >= 0.55) | (s_bot >= 0.55))))
        & outer_ok
    )
    masked_score = np.where(valid, score, -1e9)
    best_flat = int(np.argmax(masked_score))
    best_score = float(masked_score.reshape(-1)[best_flat])
    if best_score < 1.05:
        return None
    ci, di = divmod(best_flat, len(dy_vals))
    best_ch = float(ch_vals[ci])
    best_dy = int(dy_vals[di])
    aligned_h = int(round(float(NATIVE_INVENTORY_ROWS) * best_ch))

    is_shifted = abs(best_dy) > 2 or abs((best_dy + aligned_h) - h) > 2
    if is_shifted and best_zero_raw > 0.0:
        best_raw = float(total_int[ci, di] + 0.85 * (s_top[0, di] + s_bot[ci, di]))
        if (best_raw - best_zero_raw) < max(0.35, best_zero_raw * 0.25):
            return None

    # 纵向 12 列分隔线复核：确保画面确实是 12 列背包网格而非单向横纹/地砖
    sub_full = native_bgr[max(0, best_dy):min(h, best_dy + aligned_h), :, :3].astype(np.float32)
    sh_f, sw_f = sub_full.shape[:2]
    if sh_f >= 40 and sw_f >= 200:
        y_st = 3 if sh_f >= 300 else 2
        sf = sub_full[::y_st, :, :]
        vluma = 0.114 * sf[:, :, 0] + 0.587 * sf[:, :, 1] + 0.299 * sf[:, :, 2]
        vchr = np.maximum(np.maximum(sf[:, :, 2], sf[:, :, 1]), sf[:, :, 0]) - np.minimum(
            np.minimum(sf[:, :, 2], sf[:, :, 1]), sf[:, :, 0]
        )
        vd = max(2, min(5, int(round(cell_w_f * 0.04))))
        if sw_f > 2 * vd + 2:
            v_l = vluma[:, :-2 * vd]
            v_m = vluma[:, vd:-vd]
            v_r = vluma[:, 2 * vd:]
            v_mc = vchr[:, vd:-vd]
            v_pr = np.minimum(v_m - v_l, v_m - v_r)
            v_px = (
                (v_m >= 14.0)
                & (v_m <= 105.0)
                & (v_mc <= 30.0)
                & (v_l <= 45.0)
                & (v_r <= 45.0)
                & (v_pr >= 6.0)
            )
            v_col_cov = np.zeros(sw_f, dtype=np.float32)
            v_col_cov[vd:-vd] = v_px.mean(axis=0)
            v_rad = max(3, int(round(cell_w_f * 0.10)))
            v_hits = 0
            for c_idx in range(1, NATIVE_INVENTORY_COLUMNS):
                xc = int(round(c_idx * sw_f / float(NATIVE_INVENTORY_COLUMNS)))
                seg = v_col_cov[max(0, xc - v_rad):min(sw_f, xc + v_rad + 1)]
                if seg.size and float(seg.max()) >= 0.15:
                    v_hits += 1
            if v_hits < 4:
                return None

    return best_dy, aligned_h, best_score


def _align_inventory_capture_vertical(
    image,
    native_bounds,
    capture_bounds,
    valid_extra,
    screen=None,
    visible_bounds=None,
):
    """对已截取的背包图像做纵向格线自对齐；仅在偏差 >= 3px 时做内存裁剪或单次重截。"""
    if image is None or getattr(image, "ndim", 0) != 3 or native_bounds is None or capture_bounds is None:
        return image, native_bounds, False
    n_left, n_top, n_right, n_bottom = native_bounds
    c_left, c_top, c_right, _c_bottom = capture_bounds
    img_h, img_w = int(image.shape[0]), int(image.shape[1])
    total_cols = NATIVE_INVENTORY_COLUMNS + max(0, int(valid_extra))
    extra_px = int(round(max(0, int(valid_extra)) * img_w / float(total_cols))) if valid_extra > 0 else 0
    native_slice = image[:, extra_px:, :3]
    nominal_cell_w = native_slice.shape[1] / float(NATIVE_INVENTORY_COLUMNS)
    detected = _detect_inventory_vertical_alignment(native_slice, nominal_cell_w)
    if detected is None:
        return image, native_bounds, False
    dy_top, aligned_h, _score = detected
    dy_bot = (dy_top + aligned_h) - img_h
    if abs(dy_top) <= 2 and abs(dy_bot) <= 2:
        return image, native_bounds, False

    aligned_top = c_top + dy_top
    aligned_bottom = aligned_top + aligned_h
    if visible_bounds is not None:
        v_top, v_bottom = visible_bounds[1], visible_bounds[3]
        if v_top is not None and aligned_top < v_top:
            return image, native_bounds, False
        if v_bottom is not None and aligned_bottom > v_bottom:
            return image, native_bounds, False
    elif aligned_top < 0:
        return image, native_bounds, False

    aligned_native = (n_left, aligned_top, n_right, aligned_bottom)
    if dy_top >= 0 and (dy_top + aligned_h) <= img_h:
        cropped = np.ascontiguousarray(image[dy_top:dy_top + aligned_h, :, :3])
        if cropped.shape[0] == aligned_h and cropped.size > 0:
            return cropped, aligned_native, True
        return image, native_bounds, False

    if screen is not None:
        try:
            re_bounds = (c_left, aligned_top, c_right, aligned_bottom)
            re_img = _capture_inventory_box(re_bounds, screen=screen)
            if re_img.shape[0] == aligned_h and re_img.shape[1] == img_w:
                return re_img, aligned_native, True
        except Exception:
            pass
    return image, native_bounds, False


def _capture_and_align_inventory_grid(grid, requested_extra=0):
    ensure_scan_vision_dependencies()
    prescan_aligned = grid.get("prescan_aligned_bounds") if isinstance(grid, dict) else None
    native_bounds = (
        prescan_aligned
        if prescan_aligned is not None
        else _resolve_inventory_bounds(
            grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"], region=grid.get("region")
        )
    )
    if native_bounds is None:
        raise RuntimeError("inventory-capture-invalid")
    with mss_capture_context() as screen:
        visible_bounds = _resolve_visible_screen_bounds(screen, native_bounds)
        if int(requested_extra or 0) > 0:
            capture_bounds, valid_extra = _resolve_inventory_capture_bounds(
                grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"],
                region=native_bounds, extra_columns=requested_extra, visible_bounds=visible_bounds,
            )
        else:
            capture_bounds, valid_extra = native_bounds, 0
        image = _capture_inventory_box(capture_bounds, screen=screen)
        if prescan_aligned is not None:
            # 预筛已锁定高置信对齐框时，尾帧复核直接稳定复用该基准锚点，避免满仓二次漂移或与预筛分叉。
            return image, valid_extra, prescan_aligned, True
        image, aligned_native, aligned_changed = _align_inventory_capture_vertical(
            image,
            native_bounds,
            capture_bounds,
            valid_extra,
            screen=screen,
            visible_bounds=visible_bounds,
        )
    return image, valid_extra, aligned_native, aligned_changed


def _classify_empty_slots_heuristic(
    image,
    columns,
    rows,
    col_offset=0,
    row_offset=0,
    margin_ratio=INVENTORY_EMPTY_MARGIN_RATIO,
):
    """模型权重异常缺失时的保守视觉像素启发式判空：仅将极暗、无彩度、无纹理的纯空格判空，不确定一律视作非空。"""
    tiles = _extract_grid_tiles_safe(image, columns, rows, margin_ratio=margin_ratio, order="column-major")
    empty_slots = set()
    for tile in tiles:
        arr = np.asarray(tile["image"], dtype=np.float32) * (1.0 / 255.0)
        if arr.ndim != 3 or arr.shape[2] < 3 or arr.shape[0] <= 0 or arr.shape[1] <= 0:
            continue
        if arr.shape[0] > 4 and arr.shape[1] > 4:
            arr = arr[1:-1, 1:-1, :3]
        else:
            arr = arr[:, :, :3]
        b, g, r = arr[..., 0], arr[..., 1], arr[..., 2]
        cmax = np.maximum(np.maximum(r, g), b)
        cmin = np.minimum(np.minimum(r, g), b)
        chroma = cmax - cmin
        luma = 0.114 * b + 0.587 * g + 0.299 * r
        l_flat = luma.reshape(-1)
        c_flat = chroma.reshape(-1)
        l_mean = float(l_flat.mean())
        l_std = float(l_flat.std())
        l_q90 = float(np.percentile(l_flat, 90))
        c_q90 = float(np.percentile(c_flat, 90))
        gx = float(np.abs(np.diff(luma, axis=1)).mean()) if luma.shape[1] > 1 else 0.0
        gy = float(np.abs(np.diff(luma, axis=0)).mean()) if luma.shape[0] > 1 else 0.0
        if l_mean < 0.085 and l_q90 < 0.14 and c_q90 < 0.06 and l_std < 0.035 and (gx + gy) < 0.045:
            empty_slots.add((int(tile["column"]) + col_offset, int(tile["row"]) + row_offset))
    return empty_slots


def select_high_confidence_empty_slots(probabilities, threshold):
    skipped = set()
    for index, values in enumerate(np.asarray(probabilities, dtype=np.float32)):
        if values.shape[0] != len(EMPTY_SLOT_MODEL_LABELS):
            raise RuntimeError("model-output-invalid")
        label_index = int(np.argmax(values))
        if label_index == 2 and float(values[label_index]) >= float(threshold):
            skipped.add((index // 5, index % 5))
    return skipped


def classify_inventory_empty_slots(config, capture_image=None, classifier_factory=None, threshold_override=None):
    ensure_scan_vision_dependencies()
    visual_occupancy = _is_visual_occupancy_enabled(config)
    inventory = config.get("inventory", {}) if isinstance(config, dict) else {}
    requested_extra = _resolve_requested_extra_columns(inventory) if visual_occupancy else 0
    model_config = config.get("emptySlotModel", {}) if isinstance(config, dict) else {}
    threshold = float(
        threshold_override
        if threshold_override is not None
        else model_config.get("threshold", DEFAULT_EMPTY_SLOT_THRESHOLD)
    )
    summary = {
        "mode": "fallback", "modelVersion": "", "threshold": threshold,
        "skippedModelEmpty": 0, "skippedOccupied": 0,
        "fallbackReason": "model-config-missing"
    }
    weights_path = str(model_config.get("weightsPath") or model_config.get("modelPath") or "")
    if visual_occupancy and not weights_path:
        try:
            from slot_highlight_classifier import default_weights_path
            candidate = default_weights_path()
            if candidate and os.path.isfile(candidate):
                weights_path = candidate
        except Exception:
            pass
    try:
        classifier = None
        model_fallback_reason = ""
        if not weights_path:
            model_fallback_reason = "model-config-missing"
            if not visual_occupancy:
                return set(), summary
        elif not os.path.isfile(weights_path):
            model_fallback_reason = "model-file-missing"
            if not visual_occupancy:
                summary["fallbackReason"] = model_fallback_reason
                return set(), summary
        else:
            try:
                from slot_highlight_classifier import classify_empty_slots, load_classifier
                classifier = (classifier_factory or load_classifier)(weights_path)
                summary["modelVersion"] = str(getattr(classifier, "version", "") or "")
            except Exception as model_exc:
                reason = str(model_exc)
                if "weights-contract" in reason:
                    model_fallback_reason = "model-contract-invalid"
                elif "weights-file-missing" in reason:
                    model_fallback_reason = "model-file-missing"
                else:
                    model_fallback_reason = "model-inference-failed"
                if not visual_occupancy:
                    summary["fallbackReason"] = model_fallback_reason
                    return set(), summary

        grid = _resolve_inventory_grid(inventory)
        valid_extra = 0
        aligned_native = None
        aligned_changed = False
        if capture_image is None:
            image, valid_extra, aligned_native, aligned_changed = _capture_and_align_inventory_grid(
                grid, requested_extra=requested_extra
            )
        else:
            captured = None
            if requested_extra > 0:
                try:
                    captured = capture_image(
                        grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"],
                        region=grid["region"], extra_columns=requested_extra,
                    )
                except TypeError:
                    captured = None
            if captured is None:
                try:
                    captured = capture_image(
                        grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"],
                        region=grid["region"],
                    )
                except TypeError:
                    captured = capture_image(
                        grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"],
                    )
            if isinstance(captured, tuple) and len(captured) == 2:
                image, valid_extra = captured[0], int(captured[1])
            else:
                image = captured
                valid_extra = requested_extra
            native_bounds = _resolve_inventory_bounds(
                grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"], region=grid.get("region")
            )
            if native_bounds is not None:
                c_left = int(round(native_bounds[0] - max(0, int(valid_extra)) * (native_bounds[2] - native_bounds[0]) / float(NATIVE_INVENTORY_COLUMNS)))
                capture_bounds = (c_left, native_bounds[1], native_bounds[2], native_bounds[3])
                image, aligned_native, aligned_changed = _align_inventory_capture_vertical(
                    image, native_bounds, capture_bounds, valid_extra, screen=None, visible_bounds=None
                )

        total_columns = NATIVE_INVENTORY_COLUMNS + max(0, int(valid_extra))
        if classifier is not None:
            from slot_highlight_classifier import classify_empty_slots
            _probabilities, raw_skipped = classify_empty_slots(
                image, total_columns, NATIVE_INVENTORY_ROWS, classifier,
                empty_threshold=threshold, order="column-major",
                margin_ratio=INVENTORY_EMPTY_MARGIN_RATIO,
            )
            skipped = {(col - valid_extra, row) for col, row in raw_skipped}
            summary.update({
                "mode": "model",
                "skippedModelEmpty": len(skipped),
                "fallbackReason": "",
                **({"alignedBounds": list(aligned_native)} if aligned_changed and aligned_native is not None else {}),
                **({"extraColumnsRequested": requested_extra, "extraColumnsClassified": valid_extra} if requested_extra > 0 else {}),
            })
            return skipped, summary

        skipped = _classify_empty_slots_heuristic(
            image, total_columns, NATIVE_INVENTORY_ROWS, col_offset=-valid_extra,
            margin_ratio=INVENTORY_EMPTY_MARGIN_RATIO,
        )
        summary.update({
            "mode": "heuristic",
            "skippedModelEmpty": len(skipped),
            "fallbackReason": model_fallback_reason or "model-file-missing",
            **({"alignedBounds": list(aligned_native)} if aligned_changed and aligned_native is not None else {}),
            **({"extraColumnsRequested": requested_extra, "extraColumnsClassified": valid_extra} if requested_extra > 0 else {}),
        })
        return skipped, summary
    except Exception as exc:
        reason = str(exc)
        if reason.startswith("inventory-capture") or reason.startswith("grid-"):
            summary["fallbackReason"] = "model-capture-failed"
        elif "weights-contract" in reason:
            summary["fallbackReason"] = "model-contract-invalid"
        elif "weights-file-missing" in reason:
            summary["fallbackReason"] = "model-file-missing"
        else:
            summary["fallbackReason"] = "model-inference-failed"
        return set(), summary


def classify_inventory_subgrid_empty_slots(
    config,
    slots,
    capture_box=None,
    classifier_factory=None,
    threshold_override=None,
):
    """仅截取待复核相邻格子的最小包围盒（至多 2×4），极快刷新局部判空状态。"""
    slot_set = {(int(c), int(r)) for c, r in (slots or ())}
    if not slot_set:
        return set(), {"mode": "fallback", "fallbackReason": "no-slots"}
    ensure_scan_vision_dependencies()
    inventory = config.get("inventory", {}) if isinstance(config, dict) else {}
    grid = _resolve_inventory_grid(inventory)
    min_c = min(c for c, _ in slot_set)
    max_c = max(c for c, _ in slot_set)
    min_r = min(r for _, r in slot_set)
    max_r = max(r for _, r in slot_set)
    cols = max_c - min_c + 1
    rows = max_r - min_r + 1
    sub_bounds = _resolve_inventory_subgrid_bounds(grid, min_c, min_r, max_c, max_r)
    if sub_bounds is None:
        return set(), {"mode": "fallback", "fallbackReason": "model-capture-failed"}
    threshold = float(
        threshold_override if threshold_override is not None else _resolve_strict_empty_threshold(config)
    )
    model_config = config.get("emptySlotModel", {}) if isinstance(config, dict) else {}
    weights_path = str(model_config.get("weightsPath") or model_config.get("modelPath") or "")
    classifier = None
    if not weights_path:
        try:
            from slot_highlight_classifier import default_weights_path
            candidate = default_weights_path()
            if candidate and os.path.isfile(candidate):
                weights_path = candidate
        except Exception:
            pass
    if weights_path and (classifier_factory is not None or os.path.isfile(weights_path)):
        try:
            from slot_highlight_classifier import load_classifier
            classifier = (classifier_factory or load_classifier)(weights_path)
        except Exception:
            classifier = None
    try:
        if capture_box is not None:
            image = capture_box(sub_bounds)
        else:
            with mss_capture_context() as screen:
                native_bounds = _resolve_inventory_bounds(
                    grid["start_x"], grid["start_y"], grid["slot_w"], grid["slot_h"], region=grid.get("region")
                )
                visible = _resolve_visible_screen_bounds(screen, native_bounds) if native_bounds else None
                if visible is not None and min_c < 0:
                    v_left = visible[0]
                    if v_left is not None and sub_bounds[0] < v_left:
                        return set(), {"mode": "fallback", "fallbackReason": "subgrid-out-of-bounds"}
                image = _capture_inventory_box(sub_bounds, screen=screen)
        if classifier is not None:
            from slot_highlight_classifier import classify_empty_slots
            _probs, raw_empty = classify_empty_slots(
                image, cols, rows, classifier, empty_threshold=threshold, order="column-major",
                margin_ratio=INVENTORY_EMPTY_MARGIN_RATIO,
            )
            empty = {(c + min_c, r + min_r) for c, r in raw_empty} & slot_set
            return empty, {"mode": "model", "skippedModelEmpty": len(empty)}
        empty = _classify_empty_slots_heuristic(
            image, cols, rows, col_offset=min_c, row_offset=min_r,
            margin_ratio=INVENTORY_EMPTY_MARGIN_RATIO,
        ) & slot_set
        return empty, {"mode": "heuristic", "skippedModelEmpty": len(empty)}
    except Exception:
        return set(), {"mode": "fallback", "fallbackReason": "subgrid-rescan-failed"}


_DEFAULT_CLASSIFY_INVENTORY_EMPTY_SLOTS = classify_inventory_empty_slots
_DEFAULT_CLASSIFY_INVENTORY_SUBGRID_EMPTY_SLOTS = classify_inventory_subgrid_empty_slots


def _unknown_components(items):
    by_cell = {(item["x"], item["y"]): item for item in items}
    visited = set()
    components = []
    for cell, item in by_cell.items():
        if cell in visited:
            continue
        stack = [cell]
        component = []
        visited.add(cell)
        while stack:
            current = stack.pop()
            current_item = by_cell[current]
            component.append(current_item)
            x, y = current
            for neighbor in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                neighbor_item = by_cell.get(neighbor)
                if neighbor in visited or not neighbor_item:
                    continue
                if neighbor_item["identityFingerprint"] != item["identityFingerprint"]:
                    continue
                visited.add(neighbor)
                stack.append(neighbor)
        components.append(component)
    return components


def run_inventory_scan(config):
    apply_runtime_localization_snapshot(config)
    """只读扫描原生 12x5 背包；不发送开包键、不打开仓库且不点击页签。"""
    global runtime_stop_reason
    runtime_stop_reason = ""
    apply_fixed_timing(config)
    if not is_game_foreground():
        emit("inventory-scan-error", code="GAME_NOT_FOREGROUND", reason="无法聚焦游戏窗口")
        return 1
    inventory = config.get("inventory", {})
    grid = _resolve_inventory_grid(inventory)
    start_x, start_y = grid["start_x"], grid["start_y"]
    width, height = grid["slot_w"], grid["slot_h"]
    if grid["region"] is None and min(start_x, start_y, width, height) <= 0:
        emit("inventory-scan-error", code="INVENTORY_GRID_INVALID", reason="请先配置背包网格")
        return 1
    scan_id = str(uuid.uuid4())
    controller = InputController(config)
    catalog = inventory.get("itemFootprints", {})
    model_empty_slots, scan_optimization = classify_inventory_empty_slots(config)
    occupied = set()
    known_items = []
    unknown_items = []
    issues = []
    scanned = 0
    skipped = 0
    skipped_model_empty = 0
    original_clipboard = ""
    try:
        original_clipboard = str(pyperclip.paste() or "")
    except Exception:
        original_clipboard = ""
    try:
        for column in range(12):
            for row in range(5):
                if not is_running:
                    emit("inventory-scan-stopped", code="USER_STOPPED", reason=runtime_stop_reason or "扫描已停止")
                    return 1
                if not is_game_foreground():
                    emit("inventory-scan-error", code="GAME_NOT_FOREGROUND", reason="扫描期间游戏失去前台")
                    return 1
                if (column, row) in occupied:
                    skipped += 1
                    scanned += 1
                    emit("inventory-scan-progress", scanned=scanned, total=60,
                         skippedOccupied=skipped, skippedModelEmpty=skipped_model_empty)
                    continue
                if (column, row) in model_empty_slots:
                    skipped_model_empty += 1
                    scanned += 1
                    emit("inventory-scan-progress", scanned=scanned, total=60,
                         skippedOccupied=skipped, skippedModelEmpty=skipped_model_empty)
                    continue
                target = {"column": column, "row": row}
                slot_x, slot_y = _compute_inventory_slot_center(grid, column, row)
                if not controller.move(slot_x, slot_y):
                    emit("inventory-scan-error", code="POINTER_MOVE_FAILED", reason=f"无法定位第 {column + 1} 列第 {row + 1} 行")
                    return 1
                copy_status, text = controller.copy_item_text(clear_first=True)
                scanned += 1
                if copy_status == "copied":
                    parsed = parse_item_header(text)
                    if not parsed:
                        issues.append({"code": "ITEM_UNREADABLE", "x": column, "y": row, "message": "复制文本无法解析"})
                    else:
                        fingerprint = clipboard_fingerprint(text)
                        footprint = resolve_item_footprint(parsed, catalog)
                        if footprint:
                            rectangle = {
                                (column + dx, row + dy)
                                for dx in range(int(footprint["width"]))
                                for dy in range(int(footprint["height"]))
                            }
                            if any(x < 0 or x >= 12 or y < 0 or y >= 5 for x, y in rectangle):
                                known_items.append(_scan_item(
                                    target, parsed, fingerprint, catalog, footprint, False,
                                    "FOOTPRINT_OUT_OF_BOUNDS", "物品尺寸超出原生背包范围"))
                                issues.append({"code": "FOOTPRINT_OUT_OF_BOUNDS", "x": column, "y": row, "message": "物品尺寸超出原生背包范围"})
                            elif rectangle.intersection(occupied):
                                known_items.append(_scan_item(
                                    target, parsed, fingerprint, catalog, footprint, False,
                                    "FOOTPRINT_OVERLAP", "物品占位与已识别物品重叠"))
                                issues.append({"code": "FOOTPRINT_OVERLAP", "x": column, "y": row, "message": "物品占位发生重叠"})
                            else:
                                occupied.update(rectangle)
                                known_items.append(_scan_item(target, parsed, fingerprint, catalog, footprint))
                        else:
                            unknown_items.append(_scan_item(target, parsed, fingerprint, catalog))
                elif copy_status not in ("empty", "no-response"):
                    issues.append({"code": "ITEM_UNREADABLE", "x": column, "y": row, "message": "该格无法复制识别"})
                emit("inventory-scan-progress", scanned=scanned, total=60,
                     skippedOccupied=skipped, skippedModelEmpty=skipped_model_empty)

        items = list(known_items)
        for component in _unknown_components(unknown_items):
            if len(component) == 1:
                item = component[0]
                if catalog.get("strictKnownItems", False):
                    item = {**item, "selectable": False, "issueCode": "UNKNOWN_FOOTPRINT",
                            "issue": "缺少该服已验证尺寸，请先读取含该物品的仓库后重新扫描"}
                    issues.append({"code": "UNKNOWN_FOOTPRINT", "x": item["x"], "y": item["y"], "message": item["issue"]})
                items.append(item)
                continue
            first = component[0]
            min_x = min(item["x"] for item in component)
            max_x = max(item["x"] for item in component)
            min_y = min(item["y"] for item in component)
            max_y = max(item["y"] for item in component)
            ambiguous = {
                **first,
                "x": min_x, "y": min_y,
                "width": max_x - min_x + 1, "height": max_y - min_y + 1,
                "footprintSource": "ambiguous",
                "selectable": False,
                "issueCode": "AMBIGUOUS_FOOTPRINT",
                "issue": "无法区分多格物品和相邻的相同单格物品，请移开后重新扫描"
            }
            items.append(ambiguous)
            issues.append({"code": "AMBIGUOUS_FOOTPRINT", "x": min_x, "y": min_y, "message": ambiguous["issue"]})

        items.sort(key=lambda item: (item["x"], item["y"], item["displayName"]))
        category_counts = {}
        for item in items:
            item["id"] = f"{scan_id}:{item['x']}:{item['y']}"
            item.pop("identityFingerprint", None)
            if item["categoryId"] and item["selectable"]:
                key = (item["categoryId"], item["categoryLabel"])
                category_counts[key] = category_counts.get(key, 0) + 1
        categories = [
            {"id": key[0], "label": key[1], "count": count}
            for key, count in sorted(category_counts.items(), key=lambda entry: entry[0][1])
        ]
        scan_optimization.update({
            "skippedModelEmpty": skipped_model_empty,
            "skippedOccupied": skipped
        })
        emit("inventory-scan-completed", snapshot={
            "scanId": scan_id,
            "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "columns": 12, "rows": 5, "layout": {"columns": 12, "rows": 5},
            "items": items, "categories": categories, "issues": issues,
            "scanOptimization": scan_optimization
        })
        return 0
    except Exception as exc:
        emit("inventory-scan-error", code="SCAN_FAILED", reason=str(exc))
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        return 2
    finally:
        controller.release_all()
        try:
            pyperclip.copy(original_clipboard)
        except Exception:
            pass


def load_config(path):
    with open(path, "r", encoding="utf-8") as file:
        return json.load(file)


def run_worker(preload_weights_path=""):
    """常驻预热入库 Worker：预加载输入与空格模型，通过 stdin NDJSON 接收每轮入库任务。"""
    global is_running, runtime_stop_reason, _current_run_id
    ensure_input_dependencies()
    model_preloaded = False
    try:
        if ensure_scan_vision_dependencies():
            from slot_highlight_classifier import default_weights_path, load_classifier
            weights = str(preload_weights_path or default_weights_path())
            if weights and os.path.isfile(weights):
                load_classifier(weights)
                model_preloaded = True
    except Exception:
        model_preloaded = False

    commands = queue.Queue()
    state_lock = threading.Lock()
    cancelled_run_ids = {}
    shutting_down = False

    def _read_stdin():
        nonlocal shutting_down
        global is_running, runtime_stop_reason
        try:
            for raw_line in sys.stdin:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                if not isinstance(msg, dict):
                    continue
                cmd = msg.get("cmd")
                if cmd == "cancel":
                    target_id = str(msg.get("runId") or "")
                    reason = str(msg.get("reason") or "user-stopped")
                    with state_lock:
                        if target_id:
                            cancelled_run_ids[target_id] = reason
                        if not target_id or target_id == _current_run_id:
                            runtime_stop_reason = reason
                            is_running = False
                    continue
                if cmd == "shutdown":
                    with state_lock:
                        shutting_down = True
                        runtime_stop_reason = "shutdown"
                        is_running = False
                    commands.put(msg)
                    break
                commands.put(msg)
        finally:
            with state_lock:
                shutting_down = True
                runtime_stop_reason = runtime_stop_reason or "shutdown"
                is_running = False
            commands.put({"cmd": "shutdown"})

    reader = threading.Thread(target=_read_stdin, daemon=True)
    reader.start()
    emit("worker-ready", modelPreloaded=model_preloaded)

    while True:
        msg = commands.get()
        cmd = msg.get("cmd")
        if cmd == "shutdown":
            break
        if cmd == "ping":
            emit("worker-pong")
            continue
        if cmd == "run-stash":
            run_id = str(msg.get("runId") or "")
            config = msg.get("config")
            config_path = msg.get("configPath")
            with state_lock:
                pre_cancel_reason = cancelled_run_ids.pop(run_id, None) if run_id else None
                if shutting_down or pre_cancel_reason is not None:
                    _current_run_id = run_id
                    emit("stash-aborted", reason=pre_cancel_reason or "shutdown", **empty_stats())
                    _current_run_id = ""
                    continue
                _current_run_id = run_id
                is_running = True
                runtime_stop_reason = ""
            try:
                if config is None and config_path:
                    config = load_config(config_path)
                if not isinstance(config, dict):
                    emit("stash-error", reason="缺少有效的入库配置")
                else:
                    run_stash(config)
            except Exception as exc:
                print(traceback.format_exc(), file=sys.stderr, flush=True)
                emit("stash-error", reason=str(exc))
            finally:
                with state_lock:
                    _current_run_id = ""
                    if not shutting_down:
                        is_running = True
                        runtime_stop_reason = ""
    return 0


def main():
    parser = argparse.ArgumentParser(description="背包安全入库")
    parser.add_argument("--config", default="")
    parser.add_argument("--weights", default="")
    parser.add_argument("--mode", choices=("detect", "stash", "scan", "worker"), required=True)
    args = parser.parse_args()
    if args.mode == "worker":
        if not ensure_input_dependencies() or DEPENDENCY_ERROR:
            emit("worker-error", reason=f"Python 依赖缺失: {DEPENDENCY_ERROR}")
            return 2
        return run_worker(args.weights)
    if not args.config:
        emit(error_event(args.mode), reason="缺少 --config 参数")
        return 2
    if args.mode == "detect":
        emit("detection-starting", stage="loading-vision")
    deps_ok = (
        ensure_vision_dependencies() if args.mode == "detect"
        else ensure_input_dependencies() if args.mode == "stash"
        else (ensure_scan_vision_dependencies() and ensure_input_dependencies())
    )
    if not deps_ok or DEPENDENCY_ERROR:
        emit(error_event(args.mode), reason=f"Python 依赖缺失: {DEPENDENCY_ERROR}")
        return 2
    try:
        config = load_config(args.config)
        if args.mode == "detect":
            return run_detection(config)
        return run_inventory_scan(config) if args.mode == "scan" else run_stash(config)
    except Exception as exc:
        print(traceback.format_exc(), file=sys.stderr, flush=True)
        emit(error_event(args.mode), reason=str(exc))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
