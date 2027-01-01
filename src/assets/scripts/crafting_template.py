#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# Purpose: 自动合成/制作流程脚本，读取结构化 JSON 配置驱动鼠标键盘执行，输出结构化 EVENT 与日志。
# Inputs: --config <json-file> 结构化运行配置；游戏窗口坐标；pynput、pyperclip 等依赖。
# Outputs: 控制鼠标键盘完成制作步骤，通过管道或文件交互解析物品，打印日志与 EVENT 行。

import argparse
import json
import os
from pathlib import Path
import signal
import sys
import time
import unicodedata

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from poe_runtime_common import (  # noqa: E402
    CLIPBOARD_TEXT_UNCHANGED,
    CURRENCY_NAMES,
    GAME_WINDOW_PROCESS_NAMES,
    GAME_WINDOW_TITLES,
    AdaptiveHoverController,
    ParentWatchdog,
    PipeParseReader,
    check_clipboard_changed,
    copied_item_header,
    currency_expected_label as _common_currency_expected_label,
    currency_identity_matches as _common_currency_identity_matches,
    detected_item_name,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    evaluate_currency_identity_via_pipe,
    evaluate_essence_identity_via_pipe,
    game_window_process_names,
    game_window_title_priority,
    game_window_titles,
    get_clipboard_sequence_number,
    get_cursor_pos,
    get_win32_api,
    is_game_foreground,
    normalized_copied_item_name,
    nudge_mouse_hover,
    parse_currency_stack_size,
    play_windows_beep,
    resolve_adaptive_profile,
    resolve_automation_timing_mode,
    resolve_sibling_script,
    run_stash_tab_selector_subprocess,
    set_cursor_pos,
    wait_for_clipboard_sequence_change,
    wait_for_pipe_parse_result,
    window_matches_game,
    window_process_name,
)

ensure_utf8_stdio()
enable_per_monitor_dpi_awareness()

try:
    from pynput import mouse, keyboard
    from pynput.mouse import Button
    from pynput.keyboard import Key
except ImportError:
    mouse = None
    keyboard = None
    Button = None
    Key = None

try:
    import pyperclip
except ImportError:
    pyperclip = None

# 全局运行状态
is_running = False
error_sound_played = False


def play_success_sound():
    """播放制作完成提示音。"""
    if play_windows_beep("ok"):
        print("[提示] 播放完成提示音")


def play_error_sound():
    """预检失败时只播放一次系统警告音。"""
    global error_sound_played
    if error_sound_played:
        return
    error_sound_played = True
    play_windows_beep("error")


# Windows API 鼠标与剪贴板控制（物理像素坐标主路径；pynput 回退路径使用 dpi_scale_factor）
use_windows_api = sys.platform == "win32" and get_win32_api() is not None
dpi_scale_factor = 1.0
GetClipboardSequenceNumber = get_clipboard_sequence_number if use_windows_api else None


def signal_handler(signum, frame):
    global is_running
    print("\n[停止] 收到终止信号，正在停止脚本...")
    is_running = False
    release_all_keys()
    sys.exit(0)


try:
    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)
except Exception:
    pass


item_info_file = "temp/item_info.txt"
item_info_result_file = "temp/item_info_result.json"
parse_request_sequence = 0
pending_parse_request_id = None
_pipe_reader = PipeParseReader()


def _ensure_pipe_reader():
    return _pipe_reader.ensure_started()


def _next_parse_request_id():
    global parse_request_sequence
    parse_request_sequence += 1
    return parse_request_sequence


def _use_pipe_parse():
    return os.environ.get("POE_PARSE_TRANSPORT") == "pipe"


# 自动操作等待与固定时序（由 apply_runtime_config 注入）
automation_timing_mode = "manual"
_timing_environment_key = "default"
_adaptive_hover_controller = None
mouse_move_delay = 0.04
MODIFIER_SETTLE_SECONDS = 0.02
KEY_HOLD_SECONDS = 0.015
BUTTON_HOLD_SECONDS = 0.015
RELEASE_SETTLE_SECONDS = 0.01
CLIPBOARD_RESPONSE_MIN_SECONDS = 0.01
QUICK_PROBE_CLIPBOARD_MAX_WAIT_SECONDS = 0.38
QUICK_PROBE_POLL_STEP_SECONDS = 0.03

POST_CURRENCY_SETTLE_MIN_SECONDS = 0.08
POST_CURRENCY_SETTLE_MAX_SECONDS = 0.20
INTL_POST_CURRENCY_SETTLE_MIN_SECONDS = 0.11
INTL_POST_CURRENCY_SETTLE_MAX_SECONDS = 0.32
POST_CURRENCY_SETTLE_STEP_SECONDS = 0.03
ACTION_RETRY_BACKOFF_SECONDS = 0.12
CRAFT_APPLY_MOVE_MAX_ATTEMPTS = 3
MAX_CONSECUTIVE_ACTION_FAILURES = 5
MAX_CONSECUTIVE_UNCHANGED_READS = 3
SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS = 2
_post_currency_settle_seconds = None
# 自动模式单帧边界保护底线（60Hz 单帧 ~16.7ms，4K/低帧场景偶发 20~33ms 帧抖动）：
# 防止悬停/按键保持/点击释放后移鼠压穿单帧边界导致点击延迟结算、通货粘在光标或 Ctrl+C 丢键。
CRAFT_AUTO_MIN_MOVE_DELAY_MS = 22.0
CRAFT_AUTO_DEFAULT_START_MOVE_DELAY_MS = 28.0
CRAFT_AUTO_MIN_MODIFIER_SETTLE_SECONDS = 0.018
CRAFT_AUTO_MIN_KEY_HOLD_SECONDS = 0.018
CRAFT_AUTO_MIN_BUTTON_HOLD_SECONDS = 0.018
CRAFT_AUTO_MIN_CLICK_RELEASE_SETTLE_SECONDS = 0.018
# 右键拾取通货一旦在 4K 帧抖动中被吞，后续左键会以空光标直接把目标装备拾起到鼠标上；
# 为右键保持/释放结算设置略高于单帧的保护底线（可覆盖至 ~41fps），兼顾流畅度与不漏拾。
CRAFT_AUTO_MIN_RIGHT_CLICK_HOLD_SECONDS = 0.024
CRAFT_AUTO_MIN_RIGHT_CLICK_SETTLE_SECONDS = 0.022
CRAFT_AUTO_MIN_KEY_RELEASE_SETTLE_SECONDS = 0.012
FOCUS_ACTIVATION_MIN_SECONDS = 0.2
FOREGROUND_POLL_INTERVAL_SECONDS = 0.05
SELECTOR_PROCESS_POLL_INTERVAL_SECONDS = 0.05

# 运行配置状态（由 apply_runtime_config 注入）
server_id = "cn"
item_language = "zh-CN"
stop_shortcut = "F4"
pynput_stop_shortcut = "<f4>"
currency_positions = {}
required_currency_types = []
localization_snapshot = {}
python_rules = {}
currency_expected_names = {}
verified_currency_types = set()
currency_remaining_counts = {}
smart_exalted_unavailable_reason = ""
last_currency_error = None
last_applied_currency_pos = None
_cursor_currency_uncertain = False
_last_clipboard_failure_info = None
_last_accepted_item_text = None
_consecutive_identical_item_reads = 0
specialized_essence_remaining = None
specialized_essence_name = ""
fatal_error_reason = None
foreground_failure_emitted = False
crafting_operation_session_id = f"items-{os.getpid()}-{time.time_ns()}"
stash_tab_selection = {"enabled": False}
batch_config = {"enabled": False, "mode": "snapshot", "targets": []}
affix_item_level_requirements = []
batch_completed_ids = []
batch_skipped_ids = []
batch_skipped_items = []
batch_auto_scan_total = 0
batch_current_target = None
last_item_skip_info = None
stash_tab_selector_path = resolve_sibling_script(__file__, "stash_tab_selector.py")

item_position = {"x": 0, "y": 0}
action_position = {"x": 0, "y": 0}
crafting_kind = "general"
crafting_options = {
    "checkInitialItem": True,
    "affix": {
        "enabled": False,
        "mode": "alteration",
        "enableAugmentation": False,
        "enableRegal": False,
        "enableExalted": False,
        "enableAlterationExalted": False,
        "enableAlchemyExalted": False,
    },
    "socket": {"enabled": False, "socket": {"enabled": False, "count": 0}, "link": {"enabled": False, "count": 0}, "color": {"enabled": False, "red": 0, "green": 0, "blue": 0}},
    "eldritch": {"enabled": False, "currency": ""},
}

mouse_controller = mouse.Controller() if mouse is not None else None
keyboard_controller = keyboard.Controller() if keyboard is not None else None


def apply_runtime_config(config):
    """根据结构化 JSON 配置初始化全部运行参数。"""
    global server_id, item_language, dpi_scale_factor, item_info_file, item_info_result_file
    global automation_timing_mode, _timing_environment_key, _adaptive_hover_controller
    global mouse_move_delay, MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS
    global RELEASE_SETTLE_SECONDS, CLIPBOARD_RESPONSE_MIN_SECONDS
    global stop_shortcut, pynput_stop_shortcut
    global currency_positions, required_currency_types, localization_snapshot, python_rules, currency_expected_names
    global stash_tab_selection, batch_config, affix_item_level_requirements, batch_completed_ids, batch_skipped_ids
    global item_position, action_position, crafting_kind, crafting_options, smart_exalted_unavailable_reason
    global last_applied_currency_pos, _cursor_currency_uncertain, _last_clipboard_failure_info

    cfg = config if isinstance(config, dict) else {}
    server_id = str(cfg.get("serverId") or "cn")
    item_language = str(cfg.get("language") or "zh-CN")
    crafting_kind = str(cfg.get("craftingKind") or "general")
    dpi_scale_factor = min(3.0, max(1.0, float(cfg.get("dpiScaleFactor") or 1.0)))

    file_paths = cfg.get("filePaths") or {}
    item_info_file = str(file_paths.get("itemInfoFile") or "temp/item_info.txt")
    item_info_result_file = str(file_paths.get("itemInfoResultFile") or "temp/item_info_result.json")

    timing = cfg.get("timing") or {}
    fixed = timing.get("fixedTiming") or {}
    automation_timing_mode = resolve_automation_timing_mode(cfg, default="manual")
    _timing_environment_key, adaptive_profile = resolve_adaptive_profile(cfg)
    op_delay_ms = max(0.0, float(timing.get("operationDelayMs", 40)))
    mouse_move_delay = op_delay_ms / 1000.0
    MODIFIER_SETTLE_SECONDS = float(fixed.get("modifierSettleMs", 20)) / 1000.0
    KEY_HOLD_SECONDS = float(fixed.get("keyHoldMs", 15)) / 1000.0
    BUTTON_HOLD_SECONDS = float(fixed.get("buttonHoldMs", 15)) / 1000.0
    RELEASE_SETTLE_SECONDS = float(fixed.get("releaseSettleMs", 10)) / 1000.0
    cb_confirm_ms = float(fixed.get("clipboardConfirmMs", 10))
    CLIPBOARD_RESPONSE_MIN_SECONDS = cb_confirm_ms / 1000.0
    if automation_timing_mode == "auto":
        _adaptive_hover_controller = AdaptiveHoverController(
            operation_delay_ms=op_delay_ms,
            clipboard_confirm_ms=cb_confirm_ms,
            adaptive_profile=adaptive_profile,
            min_move_delay_ms=CRAFT_AUTO_MIN_MOVE_DELAY_MS,
            default_start_move_delay_ms=CRAFT_AUTO_DEFAULT_START_MOVE_DELAY_MS,
            conservative_physical=True,
        )
    else:
        _adaptive_hover_controller = None
    last_applied_currency_pos = None
    _cursor_currency_uncertain = False
    _last_clipboard_failure_info = None

    shortcuts = cfg.get("shortcuts") or {}
    stop_shortcut = str(shortcuts.get("stop") or "F4")
    pynput_stop_shortcut = str(shortcuts.get("pynputStop") or "<f4>")

    positions = cfg.get("positions") or {}
    currency_positions = dict(positions.get("currencies") or {})
    item_position = dict(positions.get("item") or {"x": 0, "y": 0})
    action_position = dict(positions.get("action") or {"x": 0, "y": 0})

    required_currency_types = list(cfg.get("requiredCurrencyTypes") or [])
    currency_expected_names = dict(cfg.get("currencyExpectedNames") or {})
    localization_snapshot = dict(cfg.get("localizationSnapshot") or {})
    raw_py_rules = cfg.get("pythonRules") or (
        localization_snapshot.get("pythonRules") if isinstance(localization_snapshot, dict) else None
    )
    python_rules = dict(raw_py_rules) if isinstance(raw_py_rules, dict) else {}
    stash_tab_selection = dict(cfg.get("stashTabSelection") or {"enabled": False})

    batch_config = dict(cfg.get("batchConfig") or {"enabled": False, "mode": "snapshot", "targets": []})
    affix_item_level_requirements = list(batch_config.get("affixItemLevelRequirements") or [])
    batch_completed_ids = list(dict.fromkeys(batch_config.get("completedIds") or []))
    batch_skipped_ids = list(dict.fromkeys(batch_config.get("skippedIds") or []))

    raw_crafting = cfg.get("crafting") or {}
    raw_affix = raw_crafting.get("affix") or {}
    raw_socket = raw_crafting.get("socket") or {}
    raw_eldritch = raw_crafting.get("eldritch") or {}
    smart_exalted_unavailable_reason = ""
    crafting_options = {
        "checkInitialItem": raw_crafting.get("checkInitialItem", True) is not False,
        "affix": {
            "enabled": bool(raw_affix.get("enabled", False)),
            "mode": str(raw_affix.get("mode") or "alteration"),
            "enableAugmentation": bool(raw_affix.get("enableAugmentation", False)),
            "enableRegal": bool(raw_affix.get("enableRegal", False)),
            "enableExalted": bool(raw_affix.get("enableExalted", False)),
            "enableAlterationExalted": bool(raw_affix.get("enableAlterationExalted", False)),
            "enableAlchemyExalted": bool(raw_affix.get("enableAlchemyExalted", False)),
        },
        "socket": {
            "enabled": bool(raw_socket.get("enabled", False)),
            "socket": {
                "enabled": bool((raw_socket.get("socket") or {}).get("enabled", False)),
                "count": int((raw_socket.get("socket") or {}).get("count", 0)),
            },
            "link": {
                "enabled": bool((raw_socket.get("link") or {}).get("enabled", False)),
                "count": int((raw_socket.get("link") or {}).get("count", 0)),
            },
            "color": {
                "enabled": bool((raw_socket.get("color") or {}).get("enabled", False)),
                "red": int((raw_socket.get("color") or {}).get("red", 0)),
                "green": int((raw_socket.get("color") or {}).get("green", 0)),
                "blue": int((raw_socket.get("color") or {}).get("blue", 0)),
            },
        },
        "eldritch": {
            "enabled": bool(raw_eldritch.get("enabled", False)),
            "currency": str(raw_eldritch.get("currency") or ""),
        },
    }


def _affix_enabled():
    return bool(crafting_options.get("affix", {}).get("enabled", False))


def _socket_enabled():
    return bool(crafting_options.get("socket", {}).get("enabled", False))


def _eldritch_enabled():
    return bool(crafting_options.get("eldritch", {}).get("enabled", False))


def _smart_exalted_enabled():
    affix_cfg = crafting_options.get("affix", {})
    if not affix_cfg.get("enabled", False):
        return False
    mode = str(affix_cfg.get("mode") or "alteration")
    if mode == "alteration":
        return bool(affix_cfg.get("enableAlterationExalted", False))
    if mode == "alchemy":
        return bool(affix_cfg.get("enableAlchemyExalted", False))
    return False


def _is_optional_smart_exalted_currency(currency):
    return currency == "exalted" and _smart_exalted_enabled()


def _disable_smart_exalted(reason, code="EXALTED_UNAVAILABLE_FALLBACK", phase="input"):
    global smart_exalted_unavailable_reason
    if smart_exalted_unavailable_reason:
        return
    smart_exalted_unavailable_reason = str(reason or "崇高石不可用")
    verified = globals().get("verified_currency_types")
    if isinstance(verified, set):
        verified.discard("exalted")
    print(f"[提示] {smart_exalted_unavailable_reason}，本次制作将跳过智能补崇高并继续原流程")
    emit_fn = globals().get("emit_crafting_operation")
    if callable(emit_fn):
        emit_fn(phase, "exalted", "skipped", code, f"{smart_exalted_unavailable_reason}，已跳过智能补崇高")


def require_game_foreground():
    global is_running, fatal_error_reason, foreground_failure_emitted
    if is_game_foreground():
        return True
    is_running = False
    fatal_error_reason = "游戏窗口运行中失去前台，制作已安全停止"
    release_all_keys()
    if not foreground_failure_emitted:
        foreground_failure_emitted = True
        print("EVENT " + json.dumps({
            "event": "crafting-runtime-stopped", "mode": "items",
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal", "code": "GAME_NOT_FOREGROUND", "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
    return False

BATCH_CATEGORY_NAMES = {
    "helmet": {"头盔", "头部", "頭盔", "頭部"},
    "bodyArmour": {"胸甲", "身体护甲", "身體護甲"},
    "gloves": {"手套"},
    "boots": {"鞋子", "靴子", "长靴", "鞋", "長靴"},
    "shield": {"盾", "盾牌"},
    "oneHandWeapon": {"爪", "匕首", "符文匕首", "符紋匕首", "法杖", "单手剑", "單手劍", "细剑", "細劍", "单手斧", "單手斧", "单手锤", "單手錘", "單手鎚", "短杖", "权杖", "權杖"},
    "twoHandWeapon": {"双手剑", "雙手劍", "双手斧", "雙手斧", "双手锤", "雙手錘", "雙手鎚", "长杖", "長杖", "战杖", "戰杖", "征戰長杖"},
    "bow": {"弓"},
    "quiver": {"箭袋"},
    "ring": {"戒指"},
    "amulet": {"项链", "护身符", "項鍊", "護身符"},
    "belt": {"腰带", "腰帶"},
    "jewel": {"珠宝", "深渊珠宝", "星团珠宝", "珠寶", "深淵珠寶", "星團珠寶", "jewels", "abyss jewels", "cluster jewels"},
    "flask": {"生命药剂", "魔力药剂", "复合药剂", "混合药剂", "功能药剂", "暴击药剂", "生命藥劑", "魔力藥劑", "複合藥劑", "混合藥劑", "功能藥劑", "暴擊藥劑", "life flasks", "mana flasks", "hybrid flasks", "utility flasks", "critical utility flasks"}
}

BATCH_CANONICAL_CATEGORY_MAP = {
    "helmets": "helmet",
    "body armours": "bodyArmour",
    "gloves": "gloves",
    "boots": "boots",
    "shields": "shield",
    "claws": "oneHandWeapon",
    "daggers": "oneHandWeapon",
    "rune daggers": "oneHandWeapon",
    "wands": "oneHandWeapon",
    "one hand swords": "oneHandWeapon",
    "thrusting one hand swords": "oneHandWeapon",
    "one hand axes": "oneHandWeapon",
    "one hand maces": "oneHandWeapon",
    "sceptres": "oneHandWeapon",
    "two hand swords": "twoHandWeapon",
    "two hand axes": "twoHandWeapon",
    "two hand maces": "twoHandWeapon",
    "staves": "twoHandWeapon",
    "warstaves": "twoHandWeapon",
    "bows": "bow",
    "quivers": "quiver",
    "rings": "ring",
    "amulets": "amulet",
    "belts": "belt",
    "jewels": "jewel",
    "abyss jewels": "jewel",
    "cluster jewels": "jewel",
    "life flasks": "flask",
    "mana flasks": "flask",
    "hybrid flasks": "flask",
    "utility flasks": "flask",
    "critical utility flasks": "flask"
}

def normalized_identity_text(value):
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).strip().casefold().split())

def batch_base_type_matches(expected_base, parsed_base, parsed_name):
    expected = normalized_identity_text(expected_base)
    actual_base = normalized_identity_text(parsed_base)
    if not expected:
        return False
    if actual_base:
        return actual_base == expected
    actual_name = normalized_identity_text(parsed_name)
    return actual_name == expected or actual_name.endswith(expected)

def emit_batch_event(event, target=None, reason="", code=""):
    if not batch_config.get("enabled"):
        return
    is_auto_scan = batch_config.get("mode") == "auto-scan"
    targets = list(batch_config.get("targets") or [])
    current = target or batch_current_target
    total = batch_auto_scan_total if is_auto_scan else len(targets)
    handled_ids = set(batch_completed_ids) | set(batch_skipped_ids)
    remaining = 0 if is_auto_scan else max(0, len(targets) - len([item for item in targets if item.get("id") in handled_ids]))
    payload = {
        "event": event, "mode": "items", "craftingKind": globals().get("crafting_kind", "general"),
        "batchId": batch_config.get("batchId", ""),
        "batchMode": "auto-scan" if is_auto_scan else "snapshot",
        "total": total,
        "completed": len(batch_completed_ids),
        "skipped": len(batch_skipped_ids),
        "remaining": remaining,
        "currentItem": current,
        "skippedItems": list(batch_skipped_items[-60:]),
        "reason": reason,
        "code": code
    }
    print("EVENT " + json.dumps(payload, ensure_ascii=False), flush=True)


def record_batch_skip(target, reason, code="BATCH_ITEM_SKIPPED"):
    global batch_current_target, last_item_skip_info
    last_item_skip_info = None
    batch_current_target = target
    target_id = str((target or {}).get("id") or "")
    if target_id and target_id not in batch_skipped_ids:
        batch_skipped_ids.append(target_id)
    entry = {
        "id": target_id,
        "displayName": str((target or {}).get("displayName") or (target or {}).get("baseType") or "未知物品"),
        "x": int((target or {}).get("x", 0)),
        "y": int((target or {}).get("y", 0)),
        "reason": str(reason or "单件异常已跳过"),
        "code": str(code or "BATCH_ITEM_SKIPPED")
    }
    if not any(existing.get("id") == entry["id"] and entry["id"] for existing in batch_skipped_items):
        batch_skipped_items.append(entry)
    print(f"[跳过] {entry['displayName']} ({entry['x'] + 1}, {entry['y'] + 1})：{entry['reason']}")
    emit_batch_event("crafting-batch-item-skipped", target, entry["reason"], entry["code"])


def fail_or_skip_item(reason, code="ITEM_CRAFT_FAILED", skippable=False):
    global last_item_skip_info
    if batch_config.get("enabled") and skippable:
        last_item_skip_info = {"reason": str(reason or "单件不可制作"), "code": str(code or "BATCH_ITEM_SKIPPED")}
        print(f"[跳过] {last_item_skip_info['reason']}")
        return False
    return fail_item_runtime(reason, code)


def fail_batch_preflight(target, reason, code="BATCH_IDENTITY_MISMATCH"):
    global is_running, fatal_error_reason, batch_current_target
    batch_current_target = target
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    emit_batch_event("crafting-batch-preflight-failed", target, reason, code)
    print(f"[停止] {reason}")
    play_error_sound()
    return False

def affix_item_level_issue(result, prefix=""):
    requirements = globals().get("affix_item_level_requirements", [])
    if not requirements or not isinstance(result, dict):
        return None
    try:
        item_level = int(result.get("level"))
    except (TypeError, ValueError):
        return None
    insufficient = [
        requirement for requirement in requirements
        if item_level < int(requirement.get("level", 0))
    ]
    if not insufficient:
        return None
    details = "、".join(
        f"{requirement.get('name') or '未命名组合'} 需要 {int(requirement.get('level', 0))}"
        for requirement in insufficient
    )
    subject = f"{prefix} " if prefix else ""
    return f"{subject}物品等级 {item_level} 不足：{details}"

def validate_affix_item_level(result, prefix=""):
    issue = affix_item_level_issue(result, prefix)
    if not issue:
        return True
    if globals().get("batch_config", {}).get("enabled") and "fail_or_skip_item" in globals():
        return fail_or_skip_item(f"{issue}，已跳过", "AFFIX_ITEM_LEVEL_INSUFFICIENT", skippable=True)
    return fail_item_runtime(f"{issue}，已停止制作", "AFFIX_ITEM_LEVEL_INSUFFICIENT")

def batch_category_matches(category_id, actual_category):
    normalized = normalized_identity_text(actual_category)
    return normalized in {normalized_identity_text(value) for value in BATCH_CATEGORY_NAMES.get(category_id, set())}


def resolve_batch_category_id(actual_category):
    raw = str(actual_category or "").strip()
    normalized = normalized_identity_text(raw)
    if not normalized:
        return ""
    for category_id, names in BATCH_CATEGORY_NAMES.items():
        if normalized in {normalized_identity_text(value) for value in names}:
            return category_id
    if normalized in BATCH_CANONICAL_CATEGORY_MAP:
        return BATCH_CANONICAL_CATEGORY_MAP[normalized]
    aliases = (globals().get("localization_snapshot") or {}).get("structureAliases") or {}
    mapped = normalized_identity_text(aliases.get(raw, ""))
    if mapped in BATCH_CANONICAL_CATEGORY_MAP:
        return BATCH_CANONICAL_CATEGORY_MAP[mapped]
    return ""


def extract_copied_item_category(clipboard_text):
    for raw_line in str(clipboard_text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw_line.strip()
        if len(line) >= 4 and set(line) == {"-"}:
            break
        if not line:
            continue
        for sep in (":", "："):
            if sep in line:
                label, value = line.split(sep, 1)
                if "".join(label.split()) in ("物品类别", "物品种类", "物品種類", "物品類別", "ItemClass"):
                    return value.strip()
                break
    return ""

def batch_target_identity_issue(target, result, prefix):
    if not isinstance(result, dict) or result.get("error") or result.get("unchanged"):
        detail = result.get("error", "未复制到物品") if isinstance(result, dict) else "未复制到物品"
        return {
            "reason": f"{prefix} 物品缺失或无法读取：{detail}",
            "code": "BATCH_ITEM_MISSING"
        }
    if not batch_category_matches(target.get("categoryId"), result.get("category")):
        return {
            "reason": f"{prefix} 类别不符：需要 {target.get('categoryId')}，实际 {result.get('category') or '未知'}",
            "code": "BATCH_CATEGORY_MISMATCH"
        }
    if not batch_base_type_matches(target.get("baseType"), result.get("baseName"), result.get("name")):
        return {
            "reason": f"{prefix} 底材不符：需要 {target.get('baseType')}，实际 {result.get('baseName') or result.get('name') or '未知'}",
            "code": "BATCH_BASE_TYPE_MISMATCH"
        }
    footprint = result.get("footprint") if isinstance(result.get("footprint"), dict) else {}
    footprint_source = target.get("footprintSource", "")
    footprint_mismatch = (
        int(footprint.get("width", 0)) != int(target.get("width", 0)) or
        int(footprint.get("height", 0)) != int(target.get("height", 0))
    )
    if footprint_source == "inferred-single" and not footprint:
        footprint_mismatch = False
    if footprint_mismatch:
        return {
            "reason": f"{prefix} 尺寸不符：需要 {target.get('width')}x{target.get('height')}，实际 {footprint.get('width', '?')}x{footprint.get('height', '?')}",
            "code": "BATCH_SIZE_MISMATCH"
        }
    return None

def read_batch_preflight_target(target, prefix):
    global last_applied_currency_pos, _cursor_currency_uncertain
    last_applied_currency_pos = None
    _cursor_currency_uncertain = False
    position = dict(target.get("position") or {})
    if not move_mouse(position.get("x", 0), position.get("y", 0)):
        return None, {"reason": f"{prefix} 无法定位", "code": "BATCH_POSITION_FAILED"}
    try:
        # 每次读取新格前建立空白边界，避免沿用上一件剪贴板残留。
        pyperclip.copy("")
    except Exception:
        return None, {
            "reason": f"{prefix} 无法清空剪贴板以核对当前物品",
            "code": "BATCH_ITEM_MISSING"
        }
    result = read_current_item(allow_unchanged_text=True, verify_freshness=False)
    return result, batch_target_identity_issue(target, result, prefix)


def is_fatal_item_error(result):
    if not isinstance(result, dict):
        return False
    code = str(result.get("errorCode") or "")
    return code.startswith("LOCALIZATION_") or code == "AFFIX_PATCH_UNSUPPORTED"


def prepare_batch_target_just_in_time(target, eldritch_enabled=False):
    """按件即时核对：单次移动+复制同时完成身份校验、物等校验与未鉴定处理，返回可复用结果。"""
    grid = f"({int(target.get('x', 0)) + 1}, {int(target.get('y', 0)) + 1})"
    prefix = f"背包格 {grid}"
    result, issue = read_batch_preflight_target(target, prefix)
    if not is_running:
        return None, "fatal"
    if is_fatal_item_error(result):
        fail_item_runtime(f"{prefix} 解析异常：{result.get('error')}", result.get("errorCode"))
        return None, "fatal"
    if isinstance(result, dict) and result.get("isLegendary") and result.get("isCorrupted"):
        record_batch_skip(target, f"{prefix} 为腐化传奇物品，已跳过", "ITEM_CORRUPTED")
        return None, "skipped"
    if issue:
        record_batch_skip(target, issue["reason"], issue["code"])
        return None, "skipped"
    level_issue = affix_item_level_issue(result, prefix)
    if level_issue:
        record_batch_skip(target, level_issue, "AFFIX_ITEM_LEVEL_INSUFFICIENT")
        return None, "skipped"
    if result.get("isUnidentified", False):
        if eldritch_enabled:
            record_batch_skip(target, f"{prefix} 未鉴定，古灵隐式制作已跳过", "ITEM_UNIDENTIFIED")
            return None, "skipped"
        print(f"[准备] {prefix} 未鉴定，使用知识卷轴")
        if not apply_currency("wisdom"):
            if not is_running or globals().get("last_currency_error"):
                return None, "fatal"
            fail_item_runtime("使用知识卷轴鉴定物品失败", "ITEM_IDENTIFY_FAILED")
            return None, "fatal"
        result = read_current_item()
        if not is_running:
            return None, "fatal"
        if isinstance(result, dict) and (result.get("unchanged") or result.get("isUnidentified", False)):
            detector = globals().get("detect_depleted_currency")
            if callable(detector) and detector(["wisdom"]):
                return None, "fatal"
        if not isinstance(result, dict) or result.get("error"):
            if is_fatal_item_error(result):
                fail_item_runtime(f"{prefix} 鉴定后解析失败：{result.get('error')}", result.get("errorCode"))
                return None, "fatal"
            record_batch_skip(target, f"{prefix} 鉴定后无法读取物品", "ITEM_IDENTIFY_READ_FAILED")
            return None, "skipped"
        if result.get("isUnidentified", False):
            record_batch_skip(target, f"{prefix} 鉴定后仍为未鉴定状态", "ITEM_STILL_UNIDENTIFIED")
            return None, "skipped"
    return result, "ok"


def run_auto_scan_batch(affix_enabled, socket_enabled, eldritch_enabled):
    """免切回直跑模式：在游戏内按列扫描原生 12x5 背包，命中预设类别当场制作并标记占格。"""
    global item_position, batch_current_target, batch_auto_scan_total, last_item_skip_info, last_applied_currency_pos, _cursor_currency_uncertain
    inventory = batch_config.get("inventory") or {}
    start = inventory.get("startPos") or {}
    slot = inventory.get("slotSize") or {}
    start_x = int(start.get("x", 0))
    start_y = int(start.get("y", 0))
    slot_w = int(slot.get("w", 0))
    slot_h = int(slot.get("h", 0))
    selected_categories = set(str(cat) for cat in (batch_config.get("categoryIds") or []) if cat)
    if min(start_x, start_y, slot_w, slot_h) <= 0 or not selected_categories:
        return fail_item_runtime("自动扫包批量制作缺少有效的背包网格或目标类别", "BATCH_CONFIG_INVALID")

    region = inventory.get("region") if isinstance(inventory.get("region"), dict) else None
    region_box = None
    if region is not None:
        try:
            r_left = float(region["left"])
            r_top = float(region["top"])
            r_right = float(region["right"])
            r_bottom = float(region["bottom"])
            if r_right > r_left and r_bottom > r_top:
                region_box = (r_left, r_top, r_right, r_bottom)
        except (KeyError, TypeError, ValueError):
            region_box = None

    occupied = set()
    batch_auto_scan_total = 0
    for col in range(12):
        for row in range(5):
            if not is_running:
                return False
            if (col, row) in occupied:
                continue
            last_applied_currency_pos = None
            _cursor_currency_uncertain = False
            if region_box is not None:
                r_left, r_top, r_right, r_bottom = region_box
                pos_x = int(round(r_left + (col + 0.5) * (r_right - r_left) / 12.0))
                pos_y = int(round(r_top + (row + 0.5) * (r_bottom - r_top) / 5.0))
            else:
                pos_x = start_x + col * slot_w
                pos_y = start_y + row * slot_h
            item_position = {"x": pos_x, "y": pos_y}
            if not move_mouse(pos_x, pos_y):
                if not is_running:
                    return False
                continue
            try:
                pyperclip.copy("")
            except Exception:
                return fail_item_runtime("无法清空剪贴板以扫描背包格", "CLIPBOARD_UNAVAILABLE")
            _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
            globals()["_clipboard_copy_expected_non_empty"] = False
            try:
                copied = capture_clipboard_text(allow_unchanged_text=True)
            finally:
                globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
            if not is_running:
                return False
            if not copied or copied == CLIPBOARD_TEXT_UNCHANGED:
                continue
            req_id = _dispatch_clipboard_parse(copied)
            if not req_id:
                if not is_running:
                    return False
                continue
            result = wait_for_parse_result(req_id)
            if not is_running:
                return False
            if is_fatal_item_error(result):
                error_code = str(result.get("errorCode") or "")
                raw_category = extract_copied_item_category(copied)
                raw_cat_id = resolve_batch_category_id(raw_category)
                if error_code != "LOCALIZATION_CHANGED" and raw_category and (not raw_cat_id or raw_cat_id not in selected_categories):
                    print(f"[跳过] 背包格 ({col + 1}, {row + 1}) 非目标类别 ({raw_category})，跳过解析异常")
                    continue
                return fail_item_runtime(f"背包格 ({col + 1}, {row + 1}) 解析异常：{result.get('error')}", result.get("errorCode"))
            if not isinstance(result, dict) or result.get("error"):
                if isinstance(result, dict) and result.get("isLegendary") and result.get("isCorrupted"):
                    continue
                continue
            fp = result.get("footprint") if isinstance(result.get("footprint"), dict) else {}
            w = max(1, int(fp.get("width") or 1))
            h = max(1, int(fp.get("height") or 1))
            for dx in range(w):
                for dy in range(h):
                    if 0 <= col + dx < 12 and 0 <= row + dy < 5:
                        occupied.add((col + dx, row + dy))
            cat_id = resolve_batch_category_id(result.get("category"))
            if not cat_id or cat_id not in selected_categories:
                continue
            target = {
                "id": f"auto:{col}:{row}",
                "categoryId": cat_id,
                "baseType": str(result.get("baseName") or result.get("name") or ""),
                "displayName": str(result.get("name") or result.get("baseName") or f"格({col + 1},{row + 1})"),
                "x": col, "y": row, "width": w, "height": h,
                "position": {"x": pos_x, "y": pos_y}
            }
            batch_auto_scan_total += 1
            batch_current_target = target
            emit_batch_event("crafting-batch-item-started", target)
            prefix = f"背包格 ({col + 1}, {row + 1})"
            level_issue = affix_item_level_issue(result, prefix)
            if level_issue:
                record_batch_skip(target, level_issue, "AFFIX_ITEM_LEVEL_INSUFFICIENT")
                continue
            if result.get("isUnidentified", False):
                if eldritch_enabled:
                    record_batch_skip(target, f"{prefix} 未鉴定，古灵隐式制作已跳过", "ITEM_UNIDENTIFIED")
                    continue
                if not apply_currency("wisdom"):
                    if not is_running or globals().get("last_currency_error"):
                        return False
                    return fail_item_runtime("使用知识卷轴鉴定物品失败", "ITEM_IDENTIFY_FAILED")
                result = read_current_item()
                if not is_running:
                    return False
                if isinstance(result, dict) and (result.get("unchanged") or result.get("isUnidentified", False)):
                    detector = globals().get("detect_depleted_currency")
                    if callable(detector) and detector(["wisdom"]):
                        return False
                if is_fatal_item_error(result):
                    return fail_item_runtime(f"{prefix} 鉴定后解析失败：{result.get('error')}", result.get("errorCode"))
                if not isinstance(result, dict) or result.get("error") or result.get("isUnidentified", False):
                    record_batch_skip(target, f"{prefix} 鉴定后无法读取或仍未鉴定", "ITEM_IDENTIFY_READ_FAILED")
                    continue
            last_item_skip_info = None
            if craft_one_item(result, affix_enabled, socket_enabled, eldritch_enabled):
                if target["id"] not in batch_completed_ids:
                    batch_completed_ids.append(target["id"])
                emit_batch_event("crafting-batch-item-completed", target)
            elif last_item_skip_info:
                record_batch_skip(target, last_item_skip_info["reason"], last_item_skip_info["code"])
            else:
                return False
    return True


def preflight_batch_targets():
    """保留兼容入口：按件即时核对模式下仅校验非空批次，不在启动前全批空扫。"""
    if not batch_config.get("enabled"):
        return True
    if batch_config.get("mode") == "auto-scan":
        if not batch_config.get("categoryIds"):
            return fail_batch_preflight(None, "自动扫包批量制作至少需要选择一个目标类别", "BATCH_CONFIG_INVALID")
        return True
    handled = set(batch_completed_ids) | set(batch_skipped_ids)
    targets = [
        target for target in list(batch_config.get("targets") or [])
        if target.get("id") not in handled
    ]
    if not targets:
        return fail_batch_preflight(None, "当前批次没有可制作物品", "BATCH_EMPTY")
    return True

# 主函数
_active_hotkey_listener = None


def _should_enable_pynput_stop_hotkey():
    """受管模式（POE_PARSE_TRANSPORT=pipe）下主进程/提权宿主 RegisterHotKey 已接管急停，默认不挂载冗余 WH_KEYBOARD_LL 钩子。"""
    if os.environ.get("POE_ENABLE_PYNPUT_HOTKEY") == "1":
        return True
    return os.environ.get("POE_PARSE_TRANSPORT") != "pipe"


def _stop_pynput_stop_hotkey():
    global _active_hotkey_listener
    listener = globals().get("_active_hotkey_listener")
    _active_hotkey_listener = None
    if listener is not None:
        stop_fn = getattr(listener, "stop", None)
        if callable(stop_fn):
            try:
                stop_fn()
            except Exception:
                pass


def start_crafting():
    try:
        return _run_crafting()
    finally:
        stop_hotkey = globals().get("_stop_pynput_stop_hotkey")
        if callable(stop_hotkey):
            stop_hotkey()
        else:
            listener = globals().get("_active_hotkey_listener")
            globals()["_active_hotkey_listener"] = None
            if listener is not None:
                stop_fn = getattr(listener, "stop", None)
                if callable(stop_fn):
                    try:
                        stop_fn()
                    except Exception:
                        pass


def _run_crafting():
    # 开始制作
    global is_running, fatal_error_reason, item_position, batch_current_target, last_item_skip_info, _post_currency_settle_seconds, last_currency_error, _last_accepted_item_text, _consecutive_identical_item_reads, specialized_essence_remaining, specialized_essence_name, smart_exalted_unavailable_reason, last_applied_currency_pos, _cursor_currency_uncertain, _last_clipboard_failure_info
    is_running = True
    _post_currency_settle_seconds = None
    last_currency_error = None
    last_applied_currency_pos = None
    _cursor_currency_uncertain = False
    _last_clipboard_failure_info = None
    smart_exalted_unavailable_reason = ""
    _last_accepted_item_text = None
    _consecutive_identical_item_reads = 0
    specialized_essence_remaining = None
    specialized_essence_name = ""
    if "verified_currency_types" in globals():
        verified_currency_types.clear()
    if "currency_remaining_counts" in globals():
        currency_remaining_counts.clear()
    
    # 受管模式下由主进程与提权宿主原生 RegisterHotKey 接管急停，仅在独立命令行模式按需挂载并在 finally 中显式释放
    _should_enable_fn = globals().get("_should_enable_pynput_stop_hotkey")
    if callable(_should_enable_fn):
        _enable_pynput_hotkey = bool(_should_enable_fn())
    else:
        import os as _os
        _enable_pynput_hotkey = (
            _os.environ.get("POE_ENABLE_PYNPUT_HOTKEY") == "1"
            or _os.environ.get("POE_PARSE_TRANSPORT") != "pipe"
        )
    if _enable_pynput_hotkey:
        try:
            # 停止快捷键回调
            def on_stop_hotkey():
                global is_running
                print(f"\n[快捷键] 监测到停止快捷键 ({stop_shortcut})")
                stop_payload = {
                    "event": "crafting-manual-stopped", "mode": "items",
                    "craftingKind": globals().get("crafting_kind", "general"),
                    "termination": "manual", "reason": "用户主动停止制作"
                }
                adaptive_ctrl = globals().get("_adaptive_hover_controller")
                if adaptive_ctrl is not None:
                    summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="crafting")
                    if summary:
                        stop_payload["speedProfileSummary"] = summary
                        globals()["_speed_profile_summary_emitted"] = True
                print("EVENT " + json.dumps(stop_payload, ensure_ascii=False), flush=True)
                is_running = False
                # 强制释放所有键
                release_all_keys()

            # 启动监听 (后台线程)
            prev_listener = globals().get("_active_hotkey_listener")
            globals()["_active_hotkey_listener"] = None
            if prev_listener is not None:
                prev_stop = getattr(prev_listener, "stop", None)
                if callable(prev_stop):
                    try:
                        prev_stop()
                    except Exception:
                        pass
            hotkey_listener = keyboard.GlobalHotKeys({
                pynput_stop_shortcut: on_stop_hotkey
            })
            globals()["_active_hotkey_listener"] = hotkey_listener
            hotkey_listener.start()
            print(f"[启动] 停止快捷键监听已启动: {stop_shortcut}")
        except Exception as e:
            stop_hotkey = globals().get("_stop_pynput_stop_hotkey")
            if callable(stop_hotkey):
                stop_hotkey()
            else:
                failed_listener = globals().get("_active_hotkey_listener")
                globals()["_active_hotkey_listener"] = None
                if failed_listener is not None:
                    stop_fn = getattr(failed_listener, "stop", None)
                    if callable(stop_fn):
                        try:
                            stop_fn()
                        except Exception:
                            pass
            print(f"[警告] 无法注册停止快捷键监听: {e}")

    # 立即输出启动信息，验证输出管道
    print("=" * 50)
    print("[启动] Python脚本已启动")
    # 简化启动信息
    # print(f"[启动] Python版本: {sys.version}")
    print(f"[启动] 当前时间: {time.strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 50)

    print("[开始] 制作流程")
    if "emit_crafting_operation" in globals():
        emit_crafting_operation("session", "start", "started", summary="装备制作会话开始")

    if not is_game_foreground():
        fatal_error_reason = "无法激活游戏窗口，请确认《流放之路》已启动且窗口可见"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "items",
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal", "code": "GAME_NOT_FOREGROUND",
            "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        return False

    # 检查物品位置是否配置（批量模式下由各格坐标决定）
    if not batch_config.get("enabled") and item_position['x'] == 0 and item_position['y'] == 0:
        fatal_error_reason = "物品位置未配置，请先在设置中配置物品位置坐标"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "items",
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal", "code": "CONFIGURATION_MISSING",
            "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[错误] {fatal_error_reason}")
        return False

    if not batch_config.get("enabled") and (item_position['x'] > 5000 or item_position['y'] > 5000):
        print(f"[警告] 物品位置坐标异常: ({item_position['x']}, {item_position['y']})")
        print("[提示] 请检查坐标配置是否正确")

    # 检查是否有启用的模块
    affix_enabled = _affix_enabled()
    socket_enabled = _socket_enabled()
    eldritch_enabled = _eldritch_enabled()
    
    print(f"[配置] 词缀匹配模块: {'启用' if affix_enabled else '禁用'}")
    print(f"[配置] 插槽制作模块: {'启用' if socket_enabled else '禁用'}")
    print(f"[配置] 古灵隐式模块: {'启用' if eldritch_enabled else '禁用'}")
    
    if not affix_enabled and not socket_enabled and not eldritch_enabled:
        fatal_error_reason = "请至少启用一个制作模块"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "items",
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal", "code": "CONFIGURATION_MISSING",
            "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[错误] {fatal_error_reason}")
        return False

    if crafting_kind == "general":
        if not preflight_batch_targets():
            return False
        if not select_currency_stash_tab("items"):
            return False
        if not preflight_required_currencies():
            return False

    if batch_config.get("enabled"):
        print("EVENT " + json.dumps({
            "event": "crafting-startup-succeeded", "mode": "items", "craftingKind": crafting_kind
        }, ensure_ascii=False), flush=True)

        if batch_config.get("mode") == "auto-scan":
            if not run_auto_scan_batch(affix_enabled, socket_enabled, eldritch_enabled):
                is_running = False
                return False
        else:
            handled = set(batch_completed_ids) | set(batch_skipped_ids)
            pending_targets = [target for target in list(batch_config.get("targets") or []) if target.get("id") not in handled]
            for target in pending_targets:
                if not is_running:
                    return False
                batch_current_target = target
                item_position = dict(target.get("position") or item_position)
                emit_batch_event("crafting-batch-item-started", target)
                initial_item_result, prep_status = prepare_batch_target_just_in_time(target, eldritch_enabled=eldritch_enabled)
                if prep_status == "fatal":
                    is_running = False
                    return False
                if prep_status == "skipped":
                    continue
                last_item_skip_info = None
                if craft_one_item(initial_item_result, affix_enabled, socket_enabled, eldritch_enabled):
                    if target.get("id") not in batch_completed_ids:
                        batch_completed_ids.append(target.get("id"))
                    emit_batch_event("crafting-batch-item-completed", target)
                elif last_item_skip_info:
                    record_batch_skip(target, last_item_skip_info["reason"], last_item_skip_info["code"])
                else:
                    is_running = False
                    return False

        batch_current_target = None
        emit_batch_event("crafting-batch-completed")
    else:
        initial_item_result = prepare_item_for_crafting(identify_unidentified=not eldritch_enabled)
        if initial_item_result is None:
            return False

        print("EVENT " + json.dumps({
            "event": "crafting-startup-succeeded", "mode": "items", "craftingKind": crafting_kind
        }, ensure_ascii=False), flush=True)

        if not craft_one_item(initial_item_result, affix_enabled, socket_enabled, eldritch_enabled):
            is_running = False
            return False

    print("[完成] 所有制作流程完成！")
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    speed_summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="crafting") if adaptive_ctrl is not None else None
    completed_payload = {
        "event": "crafting-completed", "mode": "items", "craftingKind": crafting_kind, "termination": "completed"
    }
    if speed_summary:
        completed_payload["speedProfileSummary"] = speed_summary
        globals()["_speed_profile_summary_emitted"] = True
    print("EVENT " + json.dumps(completed_payload, ensure_ascii=False), flush=True)
    play_success_sound()
    time.sleep(0.15)
    is_running = False
    return True

def craft_one_item(initial_item_result, affix_enabled, socket_enabled, eldritch_enabled):
    if crafting_kind != "general":
        return craft_specialized(initial_item_result)
    if eldritch_enabled and not craft_eldritch_implicits(initial_item_result):
        return False
    if affix_enabled and not craft_affixes(initial_item_result):
        return False
    if socket_enabled and affix_enabled:
        # 词缀操作可能改变插槽状态，不能沿用制作前的达标状态。
        latest_result = read_current_item(allow_unchanged_text=True)
        if not isinstance(latest_result, dict) or latest_result.get("error"):
            reason = latest_result.get("error") if isinstance(latest_result, dict) else "无效解析结果"
            code = latest_result.get("errorCode") if isinstance(latest_result, dict) else None
            return fail_item_runtime(f"插槽制作前无法读取当前物品：{reason}", code or "ITEM_READ_FAILED")
        initial_item_result = latest_result
    if socket_enabled and not craft_sockets(initial_item_result):
        return False
    return True

# --- 结构化配置驱动的词缀 / 精华 / 花园 / 古灵 / 插槽制作逻辑 ---


def has_fractured_affix(result):
    if not isinstance(result, dict):
        return False
    if result.get("isFractured", False):
        return True
    return fractured_affix_count(result) > 0


def fractured_affix_count(result):
    if not isinstance(result, dict):
        return 0
    modifiers = result.get("modifiers", [])
    if isinstance(modifiers, list):
        return sum(
            1 for modifier in modifiers
            if isinstance(modifier, dict) and modifier.get("type") == "fractured"
        )
    return 0


def ensure_scouring_preprocessable(result):
    if not has_fractured_affix(result):
        return True
    affix_mode = str(crafting_options.get("affix", {}).get("mode") or "alteration")
    if affix_mode == "alteration" and fractured_affix_count(result) == 1 and result.get("rarity", "").replace(" ", "") == "稀有":
        return True
    if "fail_or_skip_item" in globals():
        return fail_or_skip_item(
            "检测到破碎词缀，破碎物品无法通过重铸石预处理为普通物品",
            "FRACTURED_ITEM_PREPARATION_UNSUPPORTED",
            skippable=True
        )
    return fail_item_runtime(
        "检测到破碎词缀，破碎物品无法通过重铸石预处理为普通物品，已停止制作",
        "FRACTURED_ITEM_PREPARATION_UNSUPPORTED"
    )


def explicit_affix_count(result):
    modifiers = result.get("modifiers", []) if isinstance(result, dict) else []
    if isinstance(modifiers, list) and modifiers:
        counted_types = {"prefix", "suffix", "explicit", "fractured", "crafted"}
        structured = [
            modifier for modifier in modifiers
            if isinstance(modifier, dict) and modifier.get("type") in counted_types
        ]
        if structured:
            return len(structured)

    detailed_mods = result.get("detailedMods", []) if isinstance(result, dict) else []
    if isinstance(detailed_mods, list) and detailed_mods:
        return len(detailed_mods)

    explicit_mods = result.get("explicitMods", []) if isinstance(result, dict) else []
    if isinstance(explicit_mods, list) and len(explicit_mods) == 1:
        return 1
    return None


def augment_single_affix_if_needed(result):
    affix_cfg = crafting_options.get("affix", {})
    if not (affix_cfg.get("mode") == "alteration" and affix_cfg.get("enableAugmentation")):
        return True, result
    if not isinstance(result, dict) or result.get("rarity", "").replace(" ", "") != "魔法":
        return True, result
    if result.get("affixMatch", False):
        return True, result
    alteration_plan = result.get("alterationPlan")
    if isinstance(alteration_plan, dict) and "shouldAugment" in alteration_plan:
        plan_decision = alteration_plan.get("shouldAugment")
        if plan_decision is False:
            if explicit_affix_count(result) == 1:
                skip_reason = alteration_plan.get("skipAugmentReason") or "当前词缀经增幅后无法达标，跳过增幅"
                print(f"[跳过增幅] {skip_reason}")
            return True, result
        if plan_decision is None:
            fail_item_runtime("无法从结构化解析结果确认显式词缀数量，已停止以避免错误跳过增幅石", "AFFIX_COUNT_UNAVAILABLE")
            return False, result
    else:
        affix_count = explicit_affix_count(result)
        if affix_count is None:
            fail_item_runtime("无法从结构化解析结果确认显式词缀数量，已停止以避免错误跳过增幅石", "AFFIX_COUNT_UNAVAILABLE")
            return False, result
        if affix_count != 1:
            return True, result

    print(f"[提示] 检测到单词缀且存在达标可能，先使用增幅石（explicitMods: {len(result.get('explicitMods') or [])}, detailedMods: {len(result.get('detailedMods') or [])}）...")
    if not apply_currency("augmentation"):
        if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
            fail_item_runtime("使用增幅石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
        else:
            print("[错误] 使用增幅石失败")
        return False, result

    refreshed_result = read_current_item()
    if not isinstance(refreshed_result, dict) or refreshed_result.get("error"):
        if not is_running or fatal_error_reason:
            return False, result
        error_msg = refreshed_result.get("error") if isinstance(refreshed_result, dict) else "无效结果"
        error_code = refreshed_result.get("errorCode") if isinstance(refreshed_result, dict) else None
        fail_item_runtime(f"增幅后读取物品信息失败：{error_msg}", error_code or "ITEM_READ_FAILED")
        return False, result
    if refreshed_result.get("unchanged"):
        detector = globals().get("detect_depleted_currency")
        if callable(detector) and detector(["augmentation"]):
            return False, result
        print("[提示] 增幅后文本未变化，沿用增幅前读取结果")
        return True, result
    return True, refreshed_result


def regal_magic_item_if_needed(result):
    affix_cfg = crafting_options.get("affix", {})
    if not (affix_cfg.get("mode") == "alteration" and affix_cfg.get("enableRegal")):
        return True, result
    if not isinstance(result, dict) or result.get("rarity", "").replace(" ", "") != "魔法":
        return True, result
    if result.get("affixMatch", False):
        return True, result
    alteration_plan = result.get("alterationPlan")
    exalted_plan = result.get("exaltedPlan")
    should_regal = isinstance(alteration_plan, dict) and bool(alteration_plan.get("shouldRegal"))
    should_regal_bridge = (
        not should_regal
        and bool(affix_cfg.get("enableAlterationExalted", False))
        and not globals().get("smart_exalted_unavailable_reason")
        and isinstance(exalted_plan, dict)
        and bool(exalted_plan.get("shouldRegalBridge"))
    )
    if should_regal_bridge:
        if not _check_smart_exalted_stock_before_apply():
            if not is_running:
                return False, result
            should_regal_bridge = False
    if not should_regal and not should_regal_bridge:
        skip_reason = alteration_plan.get("skipRegalReason") if isinstance(alteration_plan, dict) else ""
        if skip_reason:
            print(f"[跳过富豪] {skip_reason}")
        return True, result

    if should_regal_bridge:
        bridge_reason = exalted_plan.get("actionReason") or "当前魔法底材已达魔法上限进度，先使用富豪石升级为稀有以便后续补崇高"
        print(f"[提示] {bridge_reason}")
    else:
        print("[提示] 当前魔法物品距离达标仅差 1 条词缀，使用富豪石尝试达标...")
    if not apply_currency("regal"):
        if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
            fail_item_runtime("使用富豪石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
        else:
            print("[错误] 使用富豪石失败")
        return False, result

    refreshed_result = read_current_item()
    if not isinstance(refreshed_result, dict) or refreshed_result.get("error"):
        if not is_running or fatal_error_reason:
            return False, result
        error_msg = refreshed_result.get("error") if isinstance(refreshed_result, dict) else "无效结果"
        error_code = refreshed_result.get("errorCode") if isinstance(refreshed_result, dict) else None
        fail_item_runtime(f"富豪后读取物品信息失败：{error_msg}", error_code or "ITEM_READ_FAILED")
        return False, result
    if refreshed_result.get("unchanged"):
        detector = globals().get("detect_depleted_currency")
        if callable(detector) and detector(["regal"]):
            return False, result
        print("[提示] 富豪后文本未变化，沿用富豪前读取结果")
        return True, result
    return True, refreshed_result


MAX_EXALTED_SLAMS_PER_RARE = 3


def _check_smart_exalted_stock_before_apply():
    """检查智能补崇高可用库存：缺货时优雅降级跳过而不中断改造/点金主流程。"""
    if not is_running:
        return False
    if globals().get("smart_exalted_unavailable_reason"):
        return False
    counts = globals().get("currency_remaining_counts")
    if isinstance(counts, dict) and "exalted" in counts:
        remaining = counts.get("exalted")
        if remaining is not None and remaining <= 0:
            verifier = globals().get("verify_currency_available")
            if callable(verifier):
                status = verifier("exalted")
                if not is_running:
                    return False
                if isinstance(status, dict) and status.get("depleted"):
                    _disable_smart_exalted("崇高石已用完", "EXALTED_DEPLETED_FALLBACK", phase="input")
                    return False
    return True


def exalted_rare_item_if_needed(result):
    if not _smart_exalted_enabled():
        return True, result
    if not isinstance(result, dict):
        return True, result
    if result.get("affixMatch", False):
        return True, result
    if result.get("rarity", "").replace(" ", "") != "稀有":
        return True, result

    for _ in range(MAX_EXALTED_SLAMS_PER_RARE):
        if not is_running:
            return False, result
        if result.get("affixMatch", False):
            return True, result
        if result.get("rarity", "").replace(" ", "") != "稀有":
            break
        if globals().get("smart_exalted_unavailable_reason"):
            break

        exalted_plan = result.get("exaltedPlan")
        if not isinstance(exalted_plan, dict) or not exalted_plan.get("shouldExalted"):
            if isinstance(exalted_plan, dict):
                skip_reason = exalted_plan.get("skipExaltedReason") or ""
                reason_code = str(exalted_plan.get("reason") or "")
                if skip_reason and reason_code not in ("disabled", "not_rare", "already_matched"):
                    print(f"[跳过崇高] {skip_reason}")
            break

        if not _check_smart_exalted_stock_before_apply():
            if not is_running:
                return False, result
            break

        action_reason = exalted_plan.get("actionReason") or "已命中部分目标且仅差 1 词达标，使用崇高石尝试补齐"
        print(f"[操作] 智能补崇高：{action_reason}")
        if not apply_currency("exalted"):
            if not is_running:
                return False, result
            if globals().get("smart_exalted_unavailable_reason") and not globals().get("last_currency_error"):
                break
            if globals().get("last_currency_error"):
                return False, result
            if is_running and not fatal_error_reason:
                fail_item_runtime("使用崇高石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
            else:
                print("[错误] 使用崇高石失败")
            return False, result

        refreshed_result = read_current_item()
        if not isinstance(refreshed_result, dict) or refreshed_result.get("error"):
            if not is_running or fatal_error_reason:
                return False, result
            error_msg = refreshed_result.get("error") if isinstance(refreshed_result, dict) else "无效结果"
            error_code = refreshed_result.get("errorCode") if isinstance(refreshed_result, dict) else None
            fail_item_runtime(f"崇高后读取物品信息失败：{error_msg}", error_code or "ITEM_READ_FAILED")
            return False, result
        if refreshed_result.get("unchanged"):
            verifier = globals().get("verify_currency_available")
            status = verifier("exalted") if callable(verifier) else None
            if not is_running:
                return False, result
            if isinstance(status, dict) and status.get("depleted"):
                _disable_smart_exalted("崇高石已用完", "EXALTED_DEPLETED_FALLBACK", phase="input")
            else:
                print("[提示] 崇高后物品文本未变化，结束本轮补崇高并继续原流程")
            break
        result = refreshed_result
        if result.get("affixMatch", False):
            return True, result

    return True, result


def advance_magic_affix_state(result):
    if not isinstance(result, dict):
        return False, result
    if result.get("affixMatch", False):
        return True, result
    augment_success, result = augment_single_affix_if_needed(result)
    if not augment_success:
        return False, result
    if result.get("affixMatch", False):
        return True, result
    regal_success, result = regal_magic_item_if_needed(result)
    if not regal_success:
        return False, result
    if result.get("affixMatch", False):
        return True, result
    exalted_success, result = exalted_rare_item_if_needed(result)
    if not exalted_success:
        return False, result
    return True, result


def finish_affix_match(result, iteration=0):
    affix_cfg = crafting_options.get("affix", {})
    matched_group_name = result.get("matchedGroupName", "")
    group_suffix = f" · {matched_group_name}" if matched_group_name else ""
    stage = "首次识别" if iteration == 0 else f"第 {iteration} 次"
    print(f"[成功] 词缀匹配成功{group_suffix}！（{stage}）")
    if affix_cfg.get("mode") == "chaos" and affix_cfg.get("enableExalted"):
        print("[操作] 使用崇高石")
        if not apply_currency("exalted"):
            if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
                return fail_item_runtime("使用崇高石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
            print("[错误] 使用崇高石失败")
            return False
    print("[完成] 词缀制作完成！")
    return True


def craft_affixes(initial_result=None):
    if crafting_kind != "general" or not _affix_enabled():
        return True
    affix_cfg = crafting_options.get("affix", {})
    mode = str(affix_cfg.get("mode") or "alteration")
    check_initial = crafting_options.get("checkInitialItem", True) is not False

    try:
        print("[开始] 词缀匹配流程")
        if not isinstance(initial_result, dict):
            return fail_item_runtime("缺少制作前物品读取结果", "ITEM_PREPARATION_MISSING")
        result = initial_result

        if result.get("isLegendary", False):
            if "fail_or_skip_item" in globals():
                return fail_or_skip_item("检测到传奇物品，无法制作", "ITEM_LEGENDARY", skippable=True)
            print("[停止] 检测到传奇物品，无法制作")
            return False
        if result.get("isCorrupted", False):
            if "fail_or_skip_item" in globals():
                return fail_or_skip_item("检测到已腐化物品，无法制作", "ITEM_CORRUPTED", skippable=True)
            print("[停止] 检测到已腐化物品，无法制作")
            return False
        if result.get("isMirrored", False) or result.get("isUnmodifiable", False):
            if "fail_or_skip_item" in globals():
                return fail_or_skip_item("检测到镜像或不可修改物品，无法制作", "ITEM_UNMODIFIABLE", skippable=True)
            print("[停止] 检测到镜像或不可修改物品，无法制作")
            return False

        if check_initial:
            advance_success, result = advance_magic_affix_state(result)
            if not advance_success:
                return False
            if result.get("affixMatch", False):
                return finish_affix_match(result, 0)

        preprocess_limit = 10
        preprocess_count = 0
        while preprocess_count < preprocess_limit:
            rarity = result.get("rarity", "").replace(" ", "")
            is_ready = False
            action_needed = None
            if mode == "alteration":
                if rarity == "魔法":
                    is_ready = True
                elif rarity == "普通":
                    action_needed = "transmutation"
                else:
                    action_needed = "scouring"
            elif mode == "chaos":
                if rarity == "稀有":
                    is_ready = True
                elif rarity == "普通":
                    action_needed = "alchemy"
                else:
                    action_needed = "scouring"
            elif mode == "alchemy":
                if rarity == "普通":
                    is_ready = True
                else:
                    action_needed = "scouring"

            if is_ready:
                break

            print(f"[预处理] 当前状态: {rarity}，执行操作: {action_needed}")
            if action_needed == "transmutation":
                print("[预处理] 普通物品 -> 使用蜕变石")
                if not apply_currency("transmutation"):
                    if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
                        return fail_item_runtime("预处理使用蜕变石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
                    print("[错误] 使用蜕变石失败")
                    return False
            elif action_needed == "alchemy":
                print("[预处理] 普通物品 -> 使用点金石")
                if not apply_currency("alchemy"):
                    if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
                        return fail_item_runtime("预处理使用点金石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
                    print("[错误] 使用点金石失败")
                    return False
            elif action_needed == "scouring":
                if not ensure_scouring_preprocessable(result):
                    return False
                ensure_fn = globals().get("ensure_currency_available")
                if mode == "alchemy" and callable(ensure_fn) and (not ensure_fn("scouring") or not ensure_fn("alchemy")):
                    return False
                if mode == "chaos" and callable(ensure_fn) and (not ensure_fn("scouring") or not ensure_fn("alchemy")):
                    return False
                print(f"[预处理] {rarity}物品 -> 使用重铸石")
                if not apply_currency("scouring"):
                    if is_running and not fatal_error_reason and not globals().get("last_currency_error"):
                        return fail_item_runtime("预处理使用重铸石失败，请检查通货坐标或游戏窗口状态", "CURRENCY_APPLY_FAILED")
                    print("[错误] 使用重铸石失败")
                    return False

            read_result = read_current_item()
            if not isinstance(read_result, dict) or read_result.get("error"):
                error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                print(f"[错误] 读取物品信息失败: {error_msg}")
                error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                return fail_item_runtime(f"读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
            if read_result.get("unchanged"):
                detector = globals().get("detect_depleted_currency")
                if callable(detector) and detector([action_needed]):
                    return False
                print("[预处理] 物品文本未变化，沿用上次读取结果")
            else:
                result = read_result
            preprocess_count += 1

        if preprocess_count >= preprocess_limit:
            print("[警告] 预处理超时，尝试直接开始...")

        if mode == "alteration" and preprocess_count > 0 and result.get("rarity", "").replace(" ", "") == "魔法":
            advance_success, result = advance_magic_affix_state(result)
            if not advance_success:
                return False
            if result.get("affixMatch", False):
                return finish_affix_match(result, 0)

        iteration = 0
        consecutive_action_failures = 0
        unchanged_streak = 0

        def handle_action_failure(message):
            nonlocal consecutive_action_failures
            if not is_running or globals().get("last_currency_error"):
                return False
            consecutive_action_failures += 1
            print(message)
            limit = int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5))
            if consecutive_action_failures >= limit:
                return fail_item_runtime(
                    f"连续 {consecutive_action_failures} 次执行通货操作失败，请检查鼠标移动或游戏窗口状态",
                    "ACTION_RETRY_LIMIT_EXCEEDED"
                )
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            return True

        def handle_unchanged_read(checked_currencies, action_label):
            nonlocal unchanged_streak
            if not is_running:
                return False
            detector = globals().get("detect_depleted_currency")
            if callable(detector) and detector(checked_currencies):
                return False
            unchanged_streak += 1
            unchanged_limit = max(1, int(globals().get("MAX_CONSECUTIVE_UNCHANGED_READS", 3)))
            if unchanged_streak >= unchanged_limit:
                return fail_item_runtime(
                    f"连续 {unchanged_streak} 次操作物品未发生变化，请检查通货数量、物品坐标或游戏窗口状态，已安全停止",
                    "CRAFT_ITEM_UNCHANGED"
                )
            print(f"[检查] 第 {iteration} 次 - {action_label}后文本未变化 ({unchanged_streak}/{unchanged_limit})，继续...")
            return True

        print("[开始] 制作循环")
        while is_running:
            iteration += 1
            if iteration % 10 == 0 or iteration == 1:
                print(f"[进度] 第 {iteration} 次")
            if not is_running:
                print("[停止] 收到停止信号")
                return False

            if mode == "alteration":
                current_rarity = result.get("rarity", "").replace(" ", "")
                if current_rarity == "魔法":
                    print(f"[操作] 第 {iteration} 次 - 使用改造石")
                    if not apply_currency("alteration"):
                        if not handle_action_failure("[错误] 使用改造石失败，重试..."):
                            return False
                        continue
                    consecutive_action_failures = 0
                    read_result = read_current_item()
                    if not isinstance(read_result, dict) or read_result.get("error"):
                        error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                        print(f"[错误] 读取当前物品失败: {error_msg}")
                        error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                        return fail_item_runtime(f"读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
                    if read_result.get("unchanged"):
                        if not handle_unchanged_read(["alteration"], "使用改造石"):
                            return False
                        continue
                    unchanged_streak = 0
                    result = read_result
                else:
                    if current_rarity != "普通":
                        if not ensure_scouring_preprocessable(result):
                            return False
                        print(f"[操作] 第 {iteration} 次 - 物品为{current_rarity}，使用重铸石")
                        if not apply_currency("scouring"):
                            if not handle_action_failure("[错误] 使用重铸石失败，跳过本次循环"):
                                return False
                            continue
                        consecutive_action_failures = 0
                        read_result = read_current_item()
                        if not isinstance(read_result, dict) or read_result.get("error"):
                            error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                            error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                            return fail_item_runtime(f"重铸后读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
                        if read_result.get("unchanged"):
                            if not handle_unchanged_read(["scouring"], "重铸"):
                                return False
                            continue
                        unchanged_streak = 0
                        result = read_result
                        current_rarity = result.get("rarity", "").replace(" ", "")
                        if current_rarity == "稀有":
                            if "fail_or_skip_item" in globals():
                                return fail_or_skip_item(
                                    "重铸后物品仍为稀有（可能包含多条破碎词缀），无法回到魔法品质继续改造",
                                    "FRACTURED_ITEM_PREPARATION_UNSUPPORTED",
                                    skippable=True
                                )
                            return fail_item_runtime(
                                "重铸后物品仍为稀有（可能包含多条破碎词缀），无法回到魔法品质继续改造，已停止制作",
                                "FRACTURED_ITEM_PREPARATION_UNSUPPORTED"
                            )
                    if current_rarity == "普通":
                        print(f"[操作] 第 {iteration} 次 - 使用蜕变石")
                        if not apply_currency("transmutation"):
                            if not handle_action_failure("[错误] 使用蜕变石失败，跳过本次循环"):
                                return False
                            continue
                        consecutive_action_failures = 0
                        read_result = read_current_item()
                        if not isinstance(read_result, dict) or read_result.get("error"):
                            error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                            error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                            return fail_item_runtime(f"蜕变后读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
                        if read_result.get("unchanged"):
                            if not handle_unchanged_read(["transmutation"], "蜕变"):
                                return False
                            continue
                        unchanged_streak = 0
                        result = read_result
            elif mode == "chaos":
                print(f"[操作] 第 {iteration} 次 - 使用混沌石")
                if not apply_currency("chaos"):
                    if not handle_action_failure("[错误] 使用混沌石失败，跳过本次循环"):
                        return False
                    continue
                consecutive_action_failures = 0
                read_result = read_current_item()
                if not isinstance(read_result, dict) or read_result.get("error"):
                    error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                    print(f"[错误] 读取当前物品失败: {error_msg}")
                    error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                    return fail_item_runtime(f"读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
                if read_result.get("unchanged"):
                    if not handle_unchanged_read(["chaos"], "使用混沌石"):
                        return False
                    continue
                unchanged_streak = 0
                result = read_result
            elif mode == "alchemy":
                current_rarity = result.get("rarity", "").replace(" ", "")
                used_scouring = False
                if current_rarity != "普通":
                    if not ensure_scouring_preprocessable(result):
                        return False
                    ensure_fn = globals().get("ensure_currency_available")
                    if callable(ensure_fn):
                        if not ensure_fn("scouring") or not ensure_fn("alchemy"):
                            return False
                    print(f"[操作] 第 {iteration} 次 - 物品非普通 ({current_rarity})，使用重铸石")
                    if not apply_currency("scouring"):
                        if not handle_action_failure("[错误] 使用重铸石失败，跳过"):
                            return False
                        continue
                    used_scouring = True
                    consecutive_action_failures = 0

                print(f"[操作] 第 {iteration} 次 - 使用点金石")
                if not apply_currency("alchemy"):
                    if used_scouring:
                        # 重铸石已成功将物品洗为普通，点金失败重试时绝不得对普通物品重复使用重铸石（会导致重铸石粘滞光标），并清空旧词缀态。
                        result = {
                            **result,
                            "rarity": "普通",
                            "affixMatch": False,
                            "explicitMods": [],
                            "detailedMods": [],
                            "modifiers": [],
                            "exaltedPlan": None,
                        }
                    if not handle_action_failure("[错误] 使用点金石失败，跳过本次循环"):
                        return False
                    continue
                consecutive_action_failures = 0
                read_result = read_current_item()
                if not isinstance(read_result, dict) or read_result.get("error"):
                    error_msg = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
                    print(f"[错误] 读取当前物品失败: {error_msg}")
                    error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
                    return fail_item_runtime(f"读取当前物品失败：{error_msg}", error_code or "ITEM_READ_FAILED")
                if read_result.get("unchanged"):
                    checked_currencies = ["scouring", "alchemy"] if used_scouring else ["alchemy"]
                    if not handle_unchanged_read(checked_currencies, "使用点金石"):
                        return False
                    continue
                unchanged_streak = 0
                result = read_result

            if result.get("isLegendary", False):
                if "fail_or_skip_item" in globals():
                    return fail_or_skip_item("检测到传奇物品，无法制作", "ITEM_LEGENDARY", skippable=True)
                print("[停止] 检测到传奇物品，停止制作")
                return False

            advance_success, result = advance_magic_affix_state(result)
            if not advance_success:
                return False

            affix_match = result.get("affixMatch", False)
            required_all_matched = result.get("requiredAllMatched", False)
            matched_selected_count = result.get("matchedSelectedCount", 0)
            matched_group_name = result.get("matchedGroupName", "")
            explicit_mods = result.get("explicitMods", [])
            detailed_mods = result.get("detailedMods", [])
            print(f"[调试] 第 {iteration} 次 - 词缀匹配检查:")
            print(f"  - affixMatch: {affix_match}")
            print(f"  - requiredAllMatched: {required_all_matched}")
            print(f"  - matchedSelectedCount: {matched_selected_count}")
            if matched_group_name:
                print(f"  - 命中组合: {matched_group_name}")
            print(f"  - explicitMods数量: {len(explicit_mods) if explicit_mods else 0}")
            if explicit_mods:
                print(f"  - explicitMods: {explicit_mods[:3]}...")
            if detailed_mods:
                print(f"  - detailedMods数量: {len(detailed_mods)}")
            if affix_match:
                return finish_affix_match(result, iteration)

            if iteration % 10 == 0:
                print(f"[检查] 第 {iteration} 次 - 未匹配，继续...")
            continue
    except Exception as e:
        print(f"词缀制作过程出错: {type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()
        return fail_item_runtime(f"词缀制作过程异常：{type(e).__name__}: {e}", "CRAFT_AFFIX_EXCEPTION")


def preflight_specialized_action():
    if crafting_kind != "essence":
        return True
    if GetClipboardSequenceNumber is None:
        return fail_item_runtime("无法验证目标精华位置", "CLIPBOARD_UNAVAILABLE")
    ax, ay = int(action_position["x"]), int(action_position["y"])
    if not _retry_move_mouse(ax, ay, retry_label="目标精华位置"):
        if not is_running or fatal_error_reason:
            return False
        if _is_sustained_user_mouse_move(ax, ay):
            return fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
        return fail_item_runtime("无法移动到目标精华位置", "ESSENCE_POSITION_FAILED")
    started_running = bool(is_running)
    before_seq = GetClipboardSequenceNumber()
    before_text = str(pyperclip.paste() or "")
    globals()["_last_clipboard_failure_info"] = None
    clipboard_text = send_copy_command(before_seq, before_text, allow_unchanged_text=True)
    if clipboard_text is False and is_running:
        time.sleep(0.06)
        if is_running:
            try:
                retry_moved = move_mouse(int(action_position["x"]), int(action_position["y"]), force_hover=True)
            except TypeError:
                retry_moved = move_mouse(int(action_position["x"]), int(action_position["y"]))
            if retry_moved and is_running:
                before_seq = GetClipboardSequenceNumber()
                before_text = str(pyperclip.paste() or "")
                globals()["_last_clipboard_failure_info"] = None
                _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
                _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
                globals()["_clipboard_copy_min_timeout_seconds"] = 0.24
                globals()["_clipboard_copy_had_retry"] = True
                try:
                    clipboard_text = send_copy_command(before_seq, before_text, allow_unchanged_text=True)
                finally:
                    globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
                    globals()["_clipboard_copy_had_retry"] = _prev_had_retry
    if started_running and not is_running:
        return False
    if not clipboard_text or GetClipboardSequenceNumber() == before_seq:
        copy_fail = globals().get("_last_clipboard_failure_info")
        copy_fail_reason = str(copy_fail.get("reason") or "") if isinstance(copy_fail, dict) else ""
        if copy_fail_reason == "clipboard-locked":
            return fail_item_runtime(
                "系统剪贴板持续被其他软件占用，无法验证目标精华位置，请暂时关闭剪贴板同步/历史工具后重试",
                "CLIPBOARD_LOCKED",
            )
        if copy_fail_reason == "clipboard-empty":
            return fail_item_runtime(
                "验证目标精华位置时剪贴板写入为空，请确认游戏未卡顿或关闭剪贴板监控工具后重试",
                "CLIPBOARD_COPY_FAILED",
            )
        return fail_item_runtime("目标精华位置没有可复制物品", "ESSENCE_NOT_FOUND")
    identity = evaluate_essence_clipboard(clipboard_text)
    actual = identity.get("normalizedName") or identity.get("rawName") or ""
    if not identity.get("matched"):
        return fail_item_runtime(f"目标位置不是精华：{actual or '未识别'}", "ESSENCE_TYPE_MISMATCH")
    globals()["specialized_essence_name"] = actual or "目标精华"
    stack_size = identity.get("stackSize")
    if stack_size is not None:
        globals()["specialized_essence_remaining"] = stack_size
    else:
        stack_parser = globals().get("parse_currency_stack_size")
        if callable(stack_parser):
            globals()["specialized_essence_remaining"] = stack_parser(clipboard_text)
    print(f"[预检] 目标精华验证通过：{actual}")
    return True


def craft_specialized(initial_result=None):
    if crafting_kind == "general":
        return True
    is_essence = crafting_kind == "essence"
    label = "精华制作" if is_essence else "花园工艺"
    check_initial = crafting_options.get("checkInitialItem", True) is not False

    if not isinstance(initial_result, dict) or initial_result.get("error"):
        return fail_item_runtime("缺少有效的制作前物品结果", "ITEM_READ_FAILED")
    result = initial_result
    if result.get("isLegendary", False):
        return fail_item_runtime(f"传奇物品无法进行{label}", "ITEM_UNMODIFIABLE")
    if not preflight_specialized_action():
        return False
    if check_initial and result.get("affixMatch", False):
        print(f"[完成] 首次识别已满足词缀目标，未执行{label}")
        return True
    def _is_unchanged_read(res, before_text, before_identical):
        if isinstance(res, dict) and res.get("unchanged"):
            return True
        if (
            before_text is not None
            and globals().get("_last_accepted_item_text") == before_text
            and int(globals().get("_consecutive_identical_item_reads", 0)) > before_identical
        ):
            return True
        return False

    iteration = 0
    unchanged_streak = 0
    unchanged_limit = max(1, int(globals().get("SPECIALIZED_MAX_CONSECUTIVE_UNCHANGED_READS", 2)))
    while is_running:
        iteration += 1
        if not is_running:
            return False
        print(f"[操作] {label}第 {iteration} 次")
        guard_fn = globals().get("_ensure_modifiers_released_before_currency")
        if callable(guard_fn):
            guard_fn()
        retry_click = unchanged_streak > 0
        if retry_click:
            release_fn = globals().get("release_all_keys")
            if callable(release_fn):
                release_fn()
        _prev_recovery_hold = globals().get("_recovery_click_min_hold_seconds")
        if retry_click:
            globals()["_recovery_click_min_hold_seconds"] = 0.036
        try:
            ax, ay = int(action_position["x"]), int(action_position["y"])
            ix, iy = int(item_position["x"]), int(item_position["y"])
            if is_essence:
                ensure_essence = globals().get("ensure_specialized_essence_available")
                if callable(ensure_essence) and not ensure_essence():
                    return False
                moved_action = _retry_move_mouse(
                    int(action_position["x"]), int(action_position["y"]), force_hover_first=retry_click, retry_label="目标精华位置"
                )
                if not moved_action:
                    if not is_running or fatal_error_reason:
                        return False
                    if _is_sustained_user_mouse_move(ax, ay):
                        return fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                    return fail_item_runtime("无法取得目标精华", "SPECIALIZED_ACTION_FAILED")
                if not click_mouse("right"):
                    if not is_running or fatal_error_reason:
                        return False
                    return fail_item_runtime("无法取得目标精华", "SPECIALIZED_ACTION_FAILED")
                globals()["last_applied_currency_pos"] = {
                    "x": ax,
                    "y": ay,
                    "currency": "essence",
                }
                # 右键取得精华已成功（精华已在光标上），移往目标物品失败时仅重试 move_mouse，绝不重复右键精华以免取消挂载
                moved_item = _retry_move_mouse(
                    int(item_position["x"]), int(item_position["y"]), force_hover_first=retry_click, retry_label="目标物品位置"
                )
                if not moved_item:
                    globals()["_cursor_currency_uncertain"] = True
                    if not is_running or fatal_error_reason:
                        return False
                    if _is_sustained_user_mouse_move(ix, iy):
                        return fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                    return fail_item_runtime("无法将精华用于目标物品", "SPECIALIZED_ACTION_FAILED")
                if not click_mouse("left"):
                    globals()["_cursor_currency_uncertain"] = True
                    if not is_running or fatal_error_reason:
                        return False
                    return fail_item_runtime("无法将精华用于目标物品", "SPECIALIZED_ACTION_FAILED")
                globals()["_cursor_currency_uncertain"] = False
                record_essence = globals().get("record_specialized_essence_usage")
                if callable(record_essence):
                    record_essence()
            else:
                globals()["last_applied_currency_pos"] = None
                moved_action = _retry_move_mouse(
                    int(action_position["x"]), int(action_position["y"]), force_hover_first=retry_click, retry_label="花园工艺按钮"
                )
                if not moved_action:
                    if not is_running or fatal_error_reason:
                        return False
                    if _is_sustained_user_mouse_move(ax, ay):
                        return fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                    return fail_item_runtime("无法点击花园工艺按钮", "SPECIALIZED_ACTION_FAILED")
                if not click_mouse("left"):
                    if not is_running or fatal_error_reason:
                        return False
                    return fail_item_runtime("无法点击花园工艺按钮", "SPECIALIZED_ACTION_FAILED")
                moved_item = _retry_move_mouse(int(item_position["x"]), int(item_position["y"]), force_hover_first=retry_click, retry_label="花园工艺物品")
                if not moved_item:
                    if not is_running or fatal_error_reason:
                        return False
                    if _is_sustained_user_mouse_move(ix, iy):
                        return fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                    return fail_item_runtime("无法移动到花园工艺物品", "ITEM_POSITION_FAILED")
        finally:
            if retry_click:
                globals()["_recovery_click_min_hold_seconds"] = _prev_recovery_hold
        wait_fn = globals().get("wait_after_currency_apply")
        if wait_fn:
            wait_fn()
        prev_item_text = globals().get("_last_accepted_item_text")
        prev_identical_reads = int(globals().get("_consecutive_identical_item_reads", 0))
        read_result = read_current_item(verify_freshness=True)
        if not isinstance(read_result, dict) or read_result.get("error"):
            if not is_running or fatal_error_reason:
                return False
            reason = read_result.get("error") if isinstance(read_result, dict) else "无效解析结果"
            error_code = read_result.get("errorCode") if isinstance(read_result, dict) else None
            return fail_item_runtime(f"{label}后无法读取物品：{reason}", error_code or "ITEM_READ_FAILED")
        if _is_unchanged_read(read_result, prev_item_text, prev_identical_reads):
            bump = globals().get("record_stale_copy_recheck_update")
            if callable(bump):
                bump()
            if unchanged_streak + 1 < unchanged_limit:
                # 先在物品格退避复读 1 次（此时剪贴板未被精华格覆盖）：若慢 RTT 回包即直接采用新文本，
                # 既不重复消耗命能/精华，也不会在最后一颗精华慢回包时误报 CURRENCY_DEPLETED。
                backoff = float(globals().get("STALE_COPY_BACKOFF_SECONDS", 0.2))
                if backoff > 0 and "time" in globals():
                    time.sleep(backoff)
                if not is_running:
                    return False
                recheck_prev_text = globals().get("_last_accepted_item_text")
                recheck_prev_identical = int(globals().get("_consecutive_identical_item_reads", 0))
                try:
                    rechecked = read_current_item(verify_freshness=False, allow_unchanged_text=False)
                except TypeError:
                    rechecked = read_current_item(verify_freshness=False)
                if not isinstance(rechecked, dict) or rechecked.get("error"):
                    if not is_running or fatal_error_reason:
                        return False
                    reason = rechecked.get("error") if isinstance(rechecked, dict) else "无效解析结果"
                    error_code = rechecked.get("errorCode") if isinstance(rechecked, dict) else None
                    return fail_item_runtime(f"{label}后无法读取物品：{reason}", error_code or "ITEM_READ_FAILED")
                if not _is_unchanged_read(rechecked, recheck_prev_text, recheck_prev_identical):
                    unchanged_streak = 0
                    read_result = rechecked
                else:
                    if is_essence:
                        detect_essence = globals().get("detect_depleted_specialized_essence")
                        if callable(detect_essence) and detect_essence():
                            return False
                    unchanged_streak += 1
                    print(f"[重试] {label}后物品文本未变化 ({unchanged_streak}/{unchanged_limit})，跨帧重悬停重试点击")
                    continue
            else:
                if is_essence:
                    detect_essence = globals().get("detect_depleted_specialized_essence")
                    if callable(detect_essence) and detect_essence():
                        return False
                    return fail_item_runtime("使用精华后物品文本未变化，请检查物品/精华坐标与精华堆叠数量", "SPECIALIZED_ITEM_UNCHANGED")
                return fail_item_runtime("点击工艺按钮后物品文本未变化，请检查物品/按钮坐标与工艺可用性", "SPECIALIZED_ITEM_UNCHANGED")
        else:
            unchanged_streak = 0
        result = read_result
        if result.get("affixMatch", False):
            group_name = result.get("matchedGroupName") or "目标组合"
            print(f"[完成] {label}命中：{group_name}（第 {iteration} 次）")
            return True
    return False


def fail_eldritch_crafting(reason, code="ELDRITCH_CRAFTING_FAILED", skippable=False):
    if skippable and "fail_or_skip_item" in globals() and globals().get("batch_config", {}).get("enabled"):
        return fail_or_skip_item(reason, code, skippable=True)
    global is_running, fatal_error_reason
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    print("EVENT " + json.dumps({
        "event": "crafting-runtime-stopped", "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "termination": "abnormal", "code": code, "reason": reason
    }, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return False


ELDRITCH_COMPATIBLE_INFLUENCES = frozenset({"searing-exarch", "eater-of-worlds"})
ELDRITCH_SUPPORTED_CATEGORIES = frozenset({"头部", "頭部", "头盔", "頭盔", "手套", "鞋子", "靴子", "胸甲", "身体护甲", "身體護甲"})


def _incompatible_eldritch_influences(influences):
    if not influences:
        return []
    values = [influences] if isinstance(influences, str) else influences
    incompatible = []
    for entry in values:
        normalized = str(entry or "").strip().lower()
        if normalized and normalized not in ELDRITCH_COMPATIBLE_INFLUENCES:
            incompatible.append(normalized)
    return incompatible


def craft_eldritch_implicits(initial_result=None):
    eldritch_cfg = crafting_options.get("eldritch", {})
    if not eldritch_cfg.get("enabled"):
        return True
    currency = str(eldritch_cfg.get("currency") or "")
    check_initial = crafting_options.get("checkInitialItem", True) is not False
    try:
        if not isinstance(initial_result, dict):
            return fail_eldritch_crafting("缺少制作前物品读取结果", "ITEM_PREPARATION_MISSING")
        result = initial_result

        category = str(result.get("category") or "").replace(" ", "")
        if result.get("isLegendary"):
            return fail_eldritch_crafting("传奇物品不能使用古灵直接通货", "ELDRITCH_UNSUPPORTED_RARITY", skippable=True)
        if result.get("isCorrupted"):
            return fail_eldritch_crafting("已腐化物品不能使用古灵直接通货", "ELDRITCH_CORRUPTED", skippable=True)
        if result.get("isMirrored") or result.get("isUnmodifiable"):
            return fail_eldritch_crafting("不可改变或镜像物品不能进行古灵制作", "ELDRITCH_UNMODIFIABLE", skippable=True)
        if category not in ELDRITCH_SUPPORTED_CATEGORIES:
            return fail_eldritch_crafting("古灵直接通货只能用于头盔、手套、鞋子或胸甲", "ELDRITCH_UNSUPPORTED_BASE", skippable=True)
        if _incompatible_eldritch_influences(result.get("influences")):
            return fail_eldritch_crafting("势力或忆境物品不能使用古灵直接通货", "ELDRITCH_INFLUENCED", skippable=True)

        if check_initial and result.get("eldritchImplicitMatch"):
            target = result.get("matchedEldritchTargetName") or "目标隐式"
            print(f"[完成] 当前装备已经命中：{target}，未消耗通货")
            return True

        reset_identical = globals().get("reset_identical_read_counter")
        if callable(reset_identical):
            reset_identical()
        iteration = 0
        while is_running:
            iteration += 1
            if not is_running:
                return False

            print(f"[操作] 第 {iteration} 次 - 使用 {currency}")
            if not apply_currency(currency):
                if not is_running or globals().get("last_currency_error"):
                    return False
                return fail_eldritch_crafting("使用古灵通货失败", "ELDRITCH_CURRENCY_FAILED")
            result = read_current_item(allow_unchanged_text=True, verify_freshness=True)
            if result.get("error"):
                return fail_eldritch_crafting(f"使用通货后无法读取装备：{result.get('error')}", result.get("errorCode") or "ITEM_READ_FAILED")
            if result.get("unchanged"):
                globals()["_consecutive_identical_item_reads"] = int(globals().get("_consecutive_identical_item_reads", 0)) + 1
            if result.get("eldritchImplicitMatch"):
                target = result.get("matchedEldritchTargetName") or "目标隐式"
                print(f"[成功] 古灵隐式命中：{target}（第 {iteration} 次）")
                return True
            identical_check = globals().get("check_identical_read_depletion")
            if callable(identical_check) and identical_check(currency, fail_fn=fail_eldritch_crafting, unchanged_code="ELDRITCH_ITEM_UNCHANGED"):
                return False

        return False
    except Exception as error:
        return fail_eldritch_crafting(f"古灵隐式制作异常：{type(error).__name__}: {error}")


def craft_sockets(initial_result=None):
    socket_cfg = crafting_options.get("socket", {})
    if not socket_cfg.get("enabled"):
        return True
    check_initial = crafting_options.get("checkInitialItem", True) is not False
    if check_initial and isinstance(initial_result, dict) and initial_result.get("socketMatch", False):
        print("[完成] 当前物品插槽、连接和颜色已经满足全部目标，未消耗通货")
        return True

    sock = socket_cfg.get("socket") or {}
    link = socket_cfg.get("link") or {}
    color = socket_cfg.get("color") or {}

    if sock.get("enabled") and int(sock.get("count", 0)) > 0:
        if not craft_socket_count(int(sock["count"])):
            return False

    if link.get("enabled") and int(link.get("count", 0)) > 0:
        if not craft_links(int(link["count"])):
            return False

    red = int(color.get("red", 0))
    green = int(color.get("green", 0))
    blue = int(color.get("blue", 0))
    if color.get("enabled") and (red > 0 or green > 0 or blue > 0):
        if not craft_colors(red, green, blue):
            return False

    print("[完成] 插槽制作完成！")
    return True


def craft_socket_count(target_count):
    print(f"[开始] 开孔流程 (目标: {target_count} 孔)")
    reset_identical = globals().get("reset_identical_read_counter")
    if callable(reset_identical):
        reset_identical()
    iteration = 0
    consecutive_action_failures = 0

    while is_running:
        iteration += 1
        if not is_running:
            print("[停止] 收到停止信号")
            return False

        print(f"[操作] 第 {iteration} 次 - 使用工匠石")
        if not right_click_currency("jewellers"):
            if not is_running or globals().get("last_currency_error"):
                return False
            consecutive_action_failures += 1
            print("[错误] 右键点击工匠石失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次使用工匠石失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        clicked_item = left_click_item()
        if not clicked_item and is_running:
            # 工匠石已右键挂在光标上，先在原地仅重试左键目标物品，避免回到循环头二次右键取消挂载。
            extra_tries = max(0, int(globals().get("CRAFT_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1) - 1)
            backoff = max(0.0, float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0))
            for retry_idx in range(extra_tries):
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if backoff > 0:
                    time.sleep(backoff * (retry_idx + 1))
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if left_click_item():
                    clicked_item = True
                    break
        if not clicked_item:
            if not is_running or globals().get("last_currency_error"):
                return False
            globals()["_cursor_currency_uncertain"] = True
            consecutive_action_failures += 1
            print("[错误] 左键点击物品失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次点击物品失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        consecutive_action_failures = 0
        record_currency_usage("jewellers")
        wait_fn = globals().get("wait_after_currency_apply")
        if wait_fn:
            wait_fn()

        result = read_current_item(allow_unchanged_text=True, verify_freshness=True)
        if result.get("error"):
            return fail_item_runtime(f"开孔后读取当前物品失败：{result.get('error')}", result.get("errorCode") or "ITEM_READ_FAILED")
        if result.get("unchanged"):
            globals()["_consecutive_identical_item_reads"] = int(globals().get("_consecutive_identical_item_reads", 0)) + 1

        current_count = result.get("socketsCount", 0)
        if current_count >= target_count:
            print(f"[成功] 插槽数量达到目标 ({current_count}/{target_count})")
            return True
        identical_check = globals().get("check_identical_read_depletion")
        if callable(identical_check) and identical_check("jewellers"):
            return False
        if iteration % 20 == 0:
            print(f"[进度] 第 {iteration} 次 - 当前 {current_count}/{target_count} 孔")
    return False


def craft_links(target_links):
    print(f"[开始] 链接流程 (目标: {target_links} 连)")
    reset_identical = globals().get("reset_identical_read_counter")
    if callable(reset_identical):
        reset_identical()
    iteration = 0
    consecutive_action_failures = 0

    while is_running:
        iteration += 1
        if not is_running:
            print("[停止] 收到停止信号")
            return False

        print(f"[操作] 第 {iteration} 次 - 使用链结石")
        if not right_click_currency("fusing"):
            if not is_running or globals().get("last_currency_error"):
                return False
            consecutive_action_failures += 1
            print("[错误] 右键点击链结石失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次使用链结石失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        clicked_item = left_click_item()
        if not clicked_item and is_running:
            extra_tries = max(0, int(globals().get("CRAFT_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1) - 1)
            backoff = max(0.0, float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0))
            for retry_idx in range(extra_tries):
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if backoff > 0:
                    time.sleep(backoff * (retry_idx + 1))
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if left_click_item():
                    clicked_item = True
                    break
        if not clicked_item:
            if not is_running or globals().get("last_currency_error"):
                return False
            globals()["_cursor_currency_uncertain"] = True
            consecutive_action_failures += 1
            print("[错误] 左键点击物品失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次点击物品失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        consecutive_action_failures = 0
        record_currency_usage("fusing")
        wait_fn = globals().get("wait_after_currency_apply")
        if wait_fn:
            wait_fn()

        result = read_current_item(allow_unchanged_text=True, verify_freshness=True)
        if result.get("error"):
            return fail_item_runtime(f"链接后读取当前物品失败：{result.get('error')}", result.get("errorCode") or "ITEM_READ_FAILED")
        if result.get("unchanged"):
            globals()["_consecutive_identical_item_reads"] = int(globals().get("_consecutive_identical_item_reads", 0)) + 1

        current_links = result.get("links", 0)
        if current_links >= target_links:
            print(f"[成功] 链接数量达到目标 ({current_links}/{target_links})")
            return True
        identical_check = globals().get("check_identical_read_depletion")
        if callable(identical_check) and identical_check("fusing"):
            return False
        if iteration % 20 == 0:
            print(f"[进度] 第 {iteration} 次 - 当前 {current_links}/{target_links} 连")
    return False


def craft_colors(target_red, target_green, target_blue):
    print(f"[开始] 颜色流程 (目标: 红{target_red} 绿{target_green} 蓝{target_blue})")
    reset_identical = globals().get("reset_identical_read_counter")
    if callable(reset_identical):
        reset_identical()
    iteration = 0
    consecutive_action_failures = 0

    while is_running:
        iteration += 1
        if not is_running:
            print("[停止] 收到停止信号")
            return False

        print(f"[操作] 第 {iteration} 次 - 使用幻色石")
        if not right_click_currency("chromic"):
            if not is_running or globals().get("last_currency_error"):
                return False
            consecutive_action_failures += 1
            print("[错误] 右键点击幻色石失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次使用幻色石失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        clicked_item = left_click_item()
        if not clicked_item and is_running:
            extra_tries = max(0, int(globals().get("CRAFT_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1) - 1)
            backoff = max(0.0, float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0))
            for retry_idx in range(extra_tries):
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if backoff > 0:
                    time.sleep(backoff * (retry_idx + 1))
                if not is_running or globals().get("fatal_error_reason"):
                    break
                if left_click_item():
                    clicked_item = True
                    break
        if not clicked_item:
            if not is_running or globals().get("last_currency_error"):
                return False
            globals()["_cursor_currency_uncertain"] = True
            consecutive_action_failures += 1
            print("[错误] 左键点击物品失败，重试...")
            if consecutive_action_failures >= int(globals().get("MAX_CONSECUTIVE_ACTION_FAILURES", 5)):
                return fail_item_runtime(f"连续 {consecutive_action_failures} 次点击物品失败，请检查鼠标移动或游戏窗口状态", "ACTION_RETRY_LIMIT_EXCEEDED")
            retry_wait = globals().get("wait_before_action_retry")
            if retry_wait:
                try:
                    retry_wait(consecutive_action_failures)
                except TypeError:
                    retry_wait()
            continue
        consecutive_action_failures = 0
        record_currency_usage("chromic")
        wait_fn = globals().get("wait_after_currency_apply")
        if wait_fn:
            wait_fn()

        result = read_current_item(allow_unchanged_text=True, verify_freshness=True)
        if result.get("error"):
            return fail_item_runtime(f"染色后读取当前物品失败：{result.get('error')}", result.get("errorCode") or "ITEM_READ_FAILED")
        if result.get("unchanged"):
            globals()["_consecutive_identical_item_reads"] = int(globals().get("_consecutive_identical_item_reads", 0)) + 1

        colors = result.get("socketsColors", {})
        current_red = colors.get("red", 0)
        current_green = colors.get("green", 0)
        current_blue = colors.get("blue", 0)

        if current_red >= target_red and current_green >= target_green and current_blue >= target_blue:
            print(f"[成功] 颜色达到目标 (红{current_red} 绿{current_green} 蓝{current_blue})")
            return True
        identical_check = globals().get("check_identical_read_depletion")
        if callable(identical_check) and identical_check("chromic"):
            return False
        if iteration % 20 == 0:
            print(f"[进度] 第 {iteration} 次 - 当前 红{current_red}/{target_red} 绿{current_green}/{target_green} 蓝{current_blue}/{target_blue}")
    return False


# 辅助函数
def get_cursor_pos_windows_api():
    global use_windows_api
    try:
        if not use_windows_api:
            return None
        return get_cursor_pos()
    except Exception as e:
        print(f"[警告] Windows API获取鼠标位置失败: {e}")
        use_windows_api = False
        return None


def set_cursor_pos_windows_api(x, y):
    global use_windows_api
    try:
        if not use_windows_api:
            return False
        return set_cursor_pos(int(x), int(y))
    except Exception as e:
        print(f"[警告] Windows API设置鼠标位置失败: {e}")
        use_windows_api = False
        return False


# 当前持有的通货类型
current_currency_type = None
# Shift键状态
is_shift_held = False


def release_all_keys():
    # 释放所有可能的修饰键
    if keyboard_controller is None or Key is None:
        return
    for key in (
        Key.shift, Key.ctrl, Key.alt,
        Key.shift_l, Key.shift_r, Key.ctrl_l, Key.ctrl_r, Key.alt_l, Key.alt_r,
    ):
        try:
            keyboard_controller.release(key)
        except Exception:
            pass


def release_shift_if_held():
    # 如果Shift被按下，则释放
    global is_shift_held
    release_all_keys()
    is_shift_held = False
    time.sleep(RELEASE_SETTLE_SECONDS)


def record_currency_stack_size(currency, clipboard_text):
    if not currency:
        return None
    count = parse_currency_stack_size(clipboard_text)
    if count is not None:
        currency_remaining_counts[currency] = count
    return count

def reset_identical_read_counter():
    global _consecutive_identical_item_reads
    _consecutive_identical_item_reads = 0

def fail_currency_depleted(currency, custom_label=None):
    global is_running, fatal_error_reason, last_currency_error
    cname = custom_label or (CURRENCY_NAMES.get(currency, currency) if "CURRENCY_NAMES" in globals() else str(currency or "通货"))
    reason = f"{cname}已用完，已自动停止制作"
    last_currency_error = {"code": "CURRENCY_DEPLETED", "reason": reason, "currency": currency or "essence"}
    emit_fn = globals().get("emit_crafting_operation")
    if callable(emit_fn):
        emit_fn("input", currency or "essence", "failed", "CURRENCY_DEPLETED", reason)
    fail_fn = globals().get("fail_item_runtime")
    if callable(fail_fn):
        return fail_fn(reason, "CURRENCY_DEPLETED")
    fatal_error_reason = reason
    is_running = False
    print(f"[停止] {reason}")
    return False

def verify_currency_available(currency):
    """按需实时核验通货坐标下是否仍有可用目标通货；有剩余时同步刷新库存计数。"""
    if not is_running:
        return {"available": False, "depleted": False, "uncertain": True, "aborted": True}
    if not currency or GetClipboardSequenceNumber is None:
        return {"available": True, "depleted": False, "uncertain": True}
    pos = currency_positions.get(currency)
    if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
        return {"available": True, "depleted": False, "uncertain": True}
    if not move_mouse(int(pos["x"]), int(pos["y"])):
        if not is_running:
            return {"available": False, "depleted": False, "uncertain": True, "aborted": True}
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        sequence_before = GetClipboardSequenceNumber()
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        before_text = str(pyperclip.paste() or "")
    except Exception:
        before_text = ""
    _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
    globals()["_clipboard_copy_expected_non_empty"] = False
    try:
        clipboard_text = send_copy_command(sequence_before, before_text, allow_unchanged_text=True)
    finally:
        globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
    if not is_running:
        return {"available": False, "depleted": False, "uncertain": True, "aborted": True}
    if not clipboard_text:
        currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0}
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            currency_remaining_counts[currency] = 0
            return {"available": False, "depleted": True, "remaining": 0}
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    identity = evaluate_currency_clipboard(currency, clipboard_text)
    actual = identity.get("rawName") or detected_item_name(copied_item_header(clipboard_text))
    if not identity.get("matched"):
        currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0, "actual": actual}
    remaining = identity.get("stackSize")
    if remaining is None:
        remaining = parse_currency_stack_size(clipboard_text)
    if remaining is not None:
        currency_remaining_counts[currency] = remaining
        if remaining <= 0:
            return {"available": False, "depleted": True, "remaining": 0}
    return {"available": True, "depleted": False, "remaining": remaining}

def ensure_currency_available(currency):
    """第一层拦截：仅在内存追踪库存归零时实时复核通货格，正常有库存时 O(1) 零开销放行。"""
    if not is_running:
        return False
    counts = globals().get("currency_remaining_counts")
    if not isinstance(counts, dict) or currency not in counts:
        return True
    remaining = counts.get(currency)
    if remaining is None or remaining > 0:
        return True
    verifier = globals().get("verify_currency_available")
    if not callable(verifier):
        return True
    status = verifier(currency)
    if not is_running:
        return False
    if isinstance(status, dict) and status.get("depleted"):
        if _is_optional_smart_exalted_currency(currency):
            _disable_smart_exalted("崇高石已用完", "EXALTED_DEPLETED_FALLBACK", phase="input")
            return False
        fail_currency_depleted(currency)
        return False
    return True

def detect_depleted_currency(currencies):
    """第二层兜底：当通货使用后物品无变化时，按顺序实时核验涉及的通货格是否已耗尽。"""
    verifier = globals().get("verify_currency_available")
    if not callable(verifier):
        return None
    for currency in currencies:
        if not currency:
            continue
        status = verifier(currency)
        if isinstance(status, dict) and status.get("depleted"):
            fail_currency_depleted(currency)
            return dict(globals().get("last_currency_error") or {"errorCode": "CURRENCY_DEPLETED", "currency": currency})
    return None

def check_identical_read_depletion(currency, threshold=None, fail_fn=None, unchanged_code="CRAFT_ITEM_UNCHANGED"):
    """插槽/古灵流程：连续多次读取到完全相同物品文本时先反查通货格，耗尽报通货用完，未耗尽也安全停机防无限空转。"""
    global _consecutive_identical_item_reads
    if not is_running:
        return True
    limit = max(1, int(threshold if threshold is not None else globals().get("MAX_CONSECUTIVE_UNCHANGED_READS", 3)))
    if _consecutive_identical_item_reads < limit:
        return False
    _consecutive_identical_item_reads = 0
    if detect_depleted_currency([currency]):
        return True
    if not is_running:
        return True
    cname = CURRENCY_NAMES.get(currency, currency) if "CURRENCY_NAMES" in globals() else str(currency or "通货")
    handler = fail_fn if callable(fail_fn) else fail_item_runtime
    handler(
        f"连续 {limit} 次使用{cname}后物品未发生变化，请检查目标设置、物品坐标或游戏窗口状态，已安全停止",
        unchanged_code
    )
    return True

def verify_specialized_essence_available():
    """按需实时核验精华制作的目标精华格是否仍有剩余精华。"""
    global specialized_essence_remaining
    if GetClipboardSequenceNumber is None:
        return {"available": True, "depleted": False, "uncertain": True}
    pos = globals().get("action_position") or {}
    if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
        return {"available": True, "depleted": False, "uncertain": True}
    if not move_mouse(int(pos["x"]), int(pos["y"])):
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        sequence_before = GetClipboardSequenceNumber()
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        before_text = str(pyperclip.paste() or "")
    except Exception:
        before_text = ""
    clipboard_text = send_copy_command(sequence_before, before_text, allow_unchanged_text=True)
    if not is_running:
        return {"available": True, "depleted": False, "uncertain": True}
    if not clipboard_text:
        specialized_essence_remaining = 0
        return {"available": False, "depleted": True, "remaining": 0}
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            specialized_essence_remaining = 0
            return {"available": False, "depleted": True, "remaining": 0}
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    expected_name = str(globals().get("specialized_essence_name") or "").strip()
    identity = evaluate_essence_clipboard(clipboard_text, expected_name=expected_name)
    actual = identity.get("normalizedName") or identity.get("rawName") or ""
    if expected_name and not identity.get("matched"):
        specialized_essence_remaining = 0
        return {"available": False, "depleted": True, "remaining": 0, "actual": actual}
    remaining = identity.get("stackSize")
    if remaining is None:
        remaining = parse_currency_stack_size(clipboard_text)
    if remaining is not None:
        specialized_essence_remaining = remaining
        if remaining <= 0:
            return {"available": False, "depleted": True, "remaining": 0}
    return {"available": True, "depleted": False, "remaining": remaining}

def record_specialized_essence_usage():
    global specialized_essence_remaining
    if specialized_essence_remaining is not None:
        specialized_essence_remaining = max(0, int(specialized_essence_remaining) - 1)

def ensure_specialized_essence_available():
    remaining = globals().get("specialized_essence_remaining")
    if remaining is None or remaining > 0:
        return True
    verifier = globals().get("verify_specialized_essence_available")
    if not callable(verifier):
        return True
    status = verifier()
    if isinstance(status, dict) and status.get("depleted"):
        fail_currency_depleted("essence", custom_label=str(globals().get("specialized_essence_name") or "目标精华"))
        return False
    return True

def detect_depleted_specialized_essence():
    verifier = globals().get("verify_specialized_essence_available")
    if not callable(verifier):
        return False
    status = verifier()
    if isinstance(status, dict) and status.get("depleted"):
        fail_currency_depleted("essence", custom_label=str(globals().get("specialized_essence_name") or "目标精华"))
        return True
    return False

def _quick_probe_currency_at_position(currency):
    """快速探测单个通货坐标是否已处于通货页；命中返回 True 并记录已验，不触发失败事件。"""
    if not currency or GetClipboardSequenceNumber is None:
        return False
    pos = currency_positions.get(currency)
    if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
        return False
    if not move_mouse(int(pos["x"]), int(pos["y"])):
        return False
    try:
        sequence_before = GetClipboardSequenceNumber()
    except Exception:
        return False
    try:
        before_text = str(pyperclip.paste() or "")
    except Exception:
        before_text = ""
    _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
    globals()["_clipboard_copy_expected_non_empty"] = False
    try:
        clipboard_text = send_copy_command(sequence_before, before_text, allow_unchanged_text=True)
    finally:
        globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
    if clipboard_text is False and is_running:
        extra_wait = max(0.0, QUICK_PROBE_CLIPBOARD_MAX_WAIT_SECONDS - CLIPBOARD_RESPONSE_MIN_SECONDS)
        poll_deadline = time.monotonic() + extra_wait
        while is_running and time.monotonic() < poll_deadline:
            remaining = poll_deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(QUICK_PROBE_POLL_STEP_SECONDS, remaining))
            if not is_running or not require_game_foreground():
                break
            polled = clipboard_changed(sequence_before, before_text, allow_unchanged_text=True)
            if polled:
                clipboard_text = polled
                break
    if not clipboard_text:
        return False
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            return False
    except Exception:
        return False
    identity = evaluate_currency_clipboard(currency, clipboard_text)
    if identity.get("matched"):
        verified_currency_types.add(currency)
        recorder = globals().get("record_currency_stack_size")
        if callable(recorder):
            recorder(currency, clipboard_text)
        return True
    return False


def select_currency_stash_tab(mode):
    """在任何通货/物品点击前调用独立选择器，并转发统一结构化事件；已在通货页时跳过 OCR。"""
    global is_running, fatal_error_reason
    if not stash_tab_selection.get("enabled"):
        return True
    if required_currency_types and _quick_probe_currency_at_position(required_currency_types[0]):
        print(f"[预检] 首通货 {CURRENCY_NAMES.get(required_currency_types[0], required_currency_types[0])} 已命中，跳过仓库页 OCR 切页")
        print("EVENT " + json.dumps({
            "event": "stash-tab-selection-succeeded", "mode": mode,
            "craftingKind": globals().get("crafting_kind", "general"),
            "targetName": str((stash_tab_selection.get("names") or {}).get("currency") or ""),
            "scrollStep": 0,
            "skippedOcr": True
        }, ensure_ascii=False), flush=True)
        return True
    if not is_running:
        release_all_keys()
        return False
    selector_timeout_seconds = 120.0 if stash_tab_selection.get("hasScrollbar") else 30.0
    response = run_stash_tab_selector_subprocess(
        mode=mode,
        stash_tab_selection=stash_tab_selection,
        selector_script_path=stash_tab_selector_path,
        is_running_fn=lambda: is_running,
        poll_interval_seconds=SELECTOR_PROCESS_POLL_INTERVAL_SECONDS,
        timeout_seconds=selector_timeout_seconds,
    )
    if not is_running and not response.get("timedOut"):
        release_all_keys()
        return False
    if not response.get("success"):
        fatal_error_reason = response.get("reason") or "仓库页自动选择失败"
        if response.get("diagnostic"):
            print(f"[仓库页识别诊断] {response['diagnostic']}", file=sys.stderr, flush=True)
        is_running = False
        release_all_keys()
        failure_code = str(response.get("code") or "selection-failed")
        event_payload = {
            "event": "stash-tab-selection-failed", "mode": mode,
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal",
            "code": failure_code, "failureCode": failure_code, "reason": fatal_error_reason
        }
        if failure_code in (
            "target-not-found",
            "target-name-empty",
            "target-not-unique",
            "display-environment-changed",
            "dpi-environment-changed",
        ):
            event_payload["configurationIssueId"] = "stash-tab.currency"
        print("EVENT " + json.dumps(event_payload, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        play_error_sound()
        return False
    print("EVENT " + json.dumps({
        "event": "stash-tab-selection-succeeded", "mode": mode,
        "craftingKind": globals().get("crafting_kind", "general"),
        "targetName": response.get("targetName"), "scrollStep": response.get("scrollStep", 0)
    }, ensure_ascii=False), flush=True)
    return True


def emit_crafting_operation(phase, action, outcome, code="", summary=""):
    """Purpose: publish one sanitized equipment-operation event.
    Inputs: phase/action/outcome plus optional stable code and safe summary; values are stringified.
    Outputs: writes one flushed ``EVENT`` JSON line to stdout and returns ``None``.
    Edge cases: empty optional values remain empty; the renderer applies field-length limits.
    Errors: JSON serialization and stdout write failures propagate to the caller.
    """
    print("EVENT " + json.dumps({
        "event": "crafting-operation",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "sessionId": globals().get("crafting_operation_session_id", "items-test-session"),
        "timestamp": int(__import__("time").time() * 1000),
        "phase": str(phase),
        "action": str(action),
        "outcome": str(outcome),
        "code": str(code or ""),
        "summary": str(summary or "")
    }, ensure_ascii=False), flush=True)

def record_currency_usage(currency):
    if currency not in CURRENCY_NAMES:
        return False
    counts = globals().get("currency_remaining_counts")
    if isinstance(counts, dict) and currency in counts and counts[currency] is not None:
        counts[currency] = max(0, int(counts[currency]) - 1)
    print("EVENT " + json.dumps({
        "event": "crafting-currency-used",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "currency": currency,
        "amount": 1
    }, ensure_ascii=False), flush=True)
    emit_crafting_operation(
        "input", currency, "dispatched",
        summary=f"已对目标使用{CURRENCY_NAMES.get(currency, currency)}"
    )
    return True

def currency_identity_matches(currency, actual):
    rules = globals().get("python_rules")
    return _common_currency_identity_matches(
        currency,
        actual,
        globals().get("currency_expected_names", {}),
        CURRENCY_NAMES,
        decoration_rules=rules.get("decoration") if isinstance(rules, dict) else None,
        custom_aliases=rules.get("currencyAliases") if isinstance(rules, dict) else None,
    )


def evaluate_currency_clipboard(currency, clipboard_text):
    return evaluate_currency_identity_via_pipe(
        clipboard_text,
        currency,
        currency_expected_names=globals().get("currency_expected_names", {}),
        currency_names=CURRENCY_NAMES,
        python_rules=globals().get("python_rules"),
        pipe_reader=_pipe_reader,
        next_request_id_fn=_next_parse_request_id,
        is_running_fn=lambda: is_running,
    )


def evaluate_essence_clipboard(clipboard_text, expected_name=""):
    snapshot = globals().get("localization_snapshot", {})
    return evaluate_essence_identity_via_pipe(
        clipboard_text,
        item_language=globals().get("item_language", "zh-CN"),
        expected_name=expected_name,
        canonical_essence_names=snapshot.get("canonicalEssenceNames", []) if isinstance(snapshot, dict) else [],
        essence_names=snapshot.get("essenceNames", []) if isinstance(snapshot, dict) else [],
        python_rules=globals().get("python_rules"),
        pipe_reader=_pipe_reader,
        next_request_id_fn=_next_parse_request_id,
        is_running_fn=lambda: is_running,
    )


def currency_expected_label(currency):
    return _common_currency_expected_label(currency, globals().get("currency_expected_names", {}), CURRENCY_NAMES)

_CONFIGURABLE_PREFLIGHT_FAILURE_CODES = (
    "CONFIGURATION_MISSING",
    "CURRENCY_NOT_FOUND",
    "CURRENCY_TYPE_MISMATCH",
)


def fail_currency_preflight(currency, reason, actual="未检测到物品", failure_code="CONFIGURATION_MISSING"):
    global is_running, fatal_error_reason
    expected = currency_expected_label(currency)
    pos = currency_positions.get(currency) or {}
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    payload = {
        "event": "currency-preflight-failed",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "termination": "abnormal",
        "currency": currency,
        "expected": expected,
        "actual": actual,
        "position": {"x": int(pos.get("x", 0)), "y": int(pos.get("y", 0))},
        "code": failure_code,
        "failureCode": failure_code,
        "reason": reason
    }
    if failure_code in _CONFIGURABLE_PREFLIGHT_FAILURE_CODES:
        payload["configurationIssueId"] = f"currency.{currency}"
    print("EVENT " + json.dumps(payload, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return False

def preflight_required_currencies():
    # 保留快速通货页探测已验证过的通货，避免重复移动和复制。
    preverified = set(verified_currency_types) if globals().get("stash_tab_selection", {}).get("enabled") else set()
    verified_currency_types.clear()
    verified_currency_types.update(preverified)
    print(f"[预检] 开始验证固定通货: {required_currency_types}")
    if required_currency_types and GetClipboardSequenceNumber is None:
        return fail_currency_preflight(
            required_currency_types[0],
            "无法读取剪贴板序列号，已停止制作以避免误操作",
            failure_code="CLIPBOARD_UNAVAILABLE"
        )

    for currency in required_currency_types:
        if not is_running:
            return False
        expected = CURRENCY_NAMES.get(currency, currency)
        if currency in verified_currency_types:
            print(f"[预检] {expected}已在快速探测中验证通过")
            continue
        pos = currency_positions.get(currency)
        if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
            return fail_currency_preflight(
                currency,
                f"未配置{expected}坐标，无法完成启动预检"
            )
        if not move_mouse(int(pos["x"]), int(pos["y"])):
            if not is_running:
                return False
            return fail_currency_preflight(
                currency,
                f"无法移动到{expected}坐标，已停止制作"
            )

        try:
            sequence_before = GetClipboardSequenceNumber()
        except Exception:
            return fail_currency_preflight(
                currency,
                f"无法读取{expected}复制前的剪贴板序列号，已停止制作",
                failure_code="CLIPBOARD_UNAVAILABLE"
            )
        try:
            before_text = str(pyperclip.paste() or "")
        except Exception:
            before_text = ""
        is_optional_exalted = _is_optional_smart_exalted_currency(currency)
        globals()["_last_clipboard_failure_info"] = None
        if is_optional_exalted:
            _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
            globals()["_clipboard_copy_expected_non_empty"] = False
            try:
                clipboard_text = send_copy_command(
                    sequence_before,
                    before_text,
                    allow_unchanged_text=True
                )
            finally:
                globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
        else:
            clipboard_text = send_copy_command(
                sequence_before,
                before_text,
                allow_unchanged_text=True
            )
            if clipboard_text is False and is_running:
                time.sleep(0.06)
                if is_running:
                    try:
                        retry_moved = move_mouse(int(pos["x"]), int(pos["y"]), force_hover=True)
                    except TypeError:
                        retry_moved = move_mouse(int(pos["x"]), int(pos["y"]))
                    if retry_moved and is_running:
                        try:
                            sequence_before = GetClipboardSequenceNumber()
                        except Exception:
                            return fail_currency_preflight(
                                currency,
                                f"无法读取{expected}复制前的剪贴板序列号，已停止制作",
                                failure_code="CLIPBOARD_UNAVAILABLE"
                            )
                        try:
                            before_text = str(pyperclip.paste() or "")
                        except Exception:
                            before_text = ""
                        globals()["_last_clipboard_failure_info"] = None
                        _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
                        _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
                        globals()["_clipboard_copy_min_timeout_seconds"] = 0.24
                        globals()["_clipboard_copy_had_retry"] = True
                        try:
                            clipboard_text = send_copy_command(
                                sequence_before,
                                before_text,
                                allow_unchanged_text=True
                            )
                        finally:
                            globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
                            globals()["_clipboard_copy_had_retry"] = _prev_had_retry
        if not is_running:
            return False
        if not clipboard_text:
            copy_fail = globals().get("_last_clipboard_failure_info")
            copy_fail_reason = str(copy_fail.get("reason") or "") if isinstance(copy_fail, dict) else ""
            if copy_fail_reason == "clipboard-locked":
                return fail_currency_preflight(
                    currency,
                    f"系统剪贴板持续被其他软件占用，无法验证{expected}位置，请暂时关闭剪贴板同步/历史工具后重试",
                    actual="剪贴板被占用",
                    failure_code="CLIPBOARD_LOCKED",
                )
            if copy_fail_reason == "clipboard-empty":
                return fail_currency_preflight(
                    currency,
                    f"验证{expected}位置时剪贴板写入为空，请确认游戏未卡顿或关闭剪贴板监控工具后重试",
                    actual="剪贴板为空",
                    failure_code="CLIPBOARD_COPY_FAILED",
                )
            if is_optional_exalted:
                _disable_smart_exalted("仓库中暂无崇高石", "EXALTED_MISSING_FALLBACK", phase="preflight")
                continue
            return fail_currency_preflight(
                currency,
                f"{expected}位置未检测到物品（可能已用完或未切到通货仓库页）",
                failure_code="CURRENCY_NOT_FOUND",
            )
        try:
            sequence_after = GetClipboardSequenceNumber()
        except Exception:
            return fail_currency_preflight(
                currency,
                f"无法读取{expected}复制后的剪贴板序列号，已停止制作",
                failure_code="CLIPBOARD_UNAVAILABLE"
            )
        if not is_running:
            return False
        if sequence_after == sequence_before:
            if is_optional_exalted:
                _disable_smart_exalted("仓库中暂无崇高石", "EXALTED_MISSING_FALLBACK", phase="preflight")
                continue
            return fail_currency_preflight(
                currency,
                f"{expected}坐标下没有可复制物品，请确认已切换到正确仓库页",
                failure_code="CURRENCY_NOT_FOUND"
            )

        header = copied_item_header(clipboard_text)
        identity = evaluate_currency_clipboard(currency, clipboard_text)
        actual = identity.get("rawName") or detected_item_name(header)
        if not identity.get("matched"):
            return fail_currency_preflight(
                currency,
                f"通货位置错误：需要{currency_expected_label(currency)}，实际检测到{actual}",
                actual,
                failure_code="CURRENCY_TYPE_MISMATCH"
            )
        verified_currency_types.add(currency)
        recorder = globals().get("record_currency_stack_size")
        if callable(recorder):
            stack_count = recorder(currency, clipboard_text)
            if is_optional_exalted and stack_count is not None and stack_count <= 0:
                verified_currency_types.discard(currency)
                _disable_smart_exalted("仓库中暂无崇高石", "EXALTED_MISSING_FALLBACK", phase="preflight")
                continue
        print(f"[预检] {expected}验证通过")

    if not is_running:
        return False
    print("EVENT " + json.dumps({
        "event": "currency-preflight-succeeded",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "currencies": required_currency_types
    }, ensure_ascii=False), flush=True)
    print("[预检] 固定通货全部验证通过，开始正式制作")
    return True

def _craft_auto_physical_timings(adaptive_ctrl):
    """返回自动模式下守住 60Hz 单帧边界并叠加异常阶梯放宽的物理输入时序：(mod_settle, key_hold, btn_hold, click_rel, key_rel)。"""
    mod_settle, key_hold, btn_hold, rel_settle = adaptive_ctrl.physical_timing_seconds(
        MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
    )
    return (
        max(mod_settle, float(globals().get("CRAFT_AUTO_MIN_MODIFIER_SETTLE_SECONDS", 0.018))),
        max(key_hold, float(globals().get("CRAFT_AUTO_MIN_KEY_HOLD_SECONDS", 0.018))),
        max(btn_hold, float(globals().get("CRAFT_AUTO_MIN_BUTTON_HOLD_SECONDS", 0.018))),
        max(rel_settle, float(globals().get("CRAFT_AUTO_MIN_CLICK_RELEASE_SETTLE_SECONDS", 0.018))),
        max(rel_settle, float(globals().get("CRAFT_AUTO_MIN_KEY_RELEASE_SETTLE_SECONDS", 0.012))),
    )

def current_post_currency_settle_seconds():
    """返回本次制作会话的通货生效等待时长（单调不降，避免运行中节拍突然加快；国际服起跑与上限更稳健）。"""
    global _post_currency_settle_seconds
    is_intl = str(globals().get("server_id") or "cn") == "international"
    default_min = float(globals().get(
        "INTL_POST_CURRENCY_SETTLE_MIN_SECONDS" if is_intl else "POST_CURRENCY_SETTLE_MIN_SECONDS",
        0.11 if is_intl else 0.08,
    ))
    base = max(
        default_min,
        float(globals().get("mouse_move_delay", 0.04) or 0.0)
    )
    current = globals().get("_post_currency_settle_seconds")
    if current is None or current < base:
        _post_currency_settle_seconds = base
        return base
    return float(current)

def wait_after_currency_apply():
    """通货点击后留出服务端回包与客户端 tooltip 刷新窗口，保持每步频率稳定。"""
    delay = current_post_currency_settle_seconds()
    if delay > 0:
        time.sleep(delay)

def record_stale_copy_recheck_update(notify_hover_anomaly=True):
    """复核确认首次复制早于游戏刷新时，单调上调本会话的通货生效等待；按需同步通知悬停控制器退避。"""
    global _post_currency_settle_seconds
    if notify_hover_anomaly:
        adaptive_ctrl = globals().get("_adaptive_hover_controller")
        if adaptive_ctrl is not None:
            adaptive_ctrl.record_anomaly("stale-copy-recheck")
    current = current_post_currency_settle_seconds()
    is_intl = str(globals().get("server_id") or "cn") == "international"
    default_cap = float(globals().get(
        "INTL_POST_CURRENCY_SETTLE_MAX_SECONDS" if is_intl else "POST_CURRENCY_SETTLE_MAX_SECONDS",
        0.32 if is_intl else 0.20,
    ))
    cap = max(
        default_cap,
        float(globals().get("mouse_move_delay", 0.04) or 0.0)
    )
    step = float(globals().get("POST_CURRENCY_SETTLE_STEP_SECONDS", 0.03))
    updated = min(cap, round(current + step, 3))
    if updated > current:
        _post_currency_settle_seconds = updated
        print(f"[节拍] 检测到通货刷新慢于当前等待，已将生效等待稳定调整至 {int(round(updated * 1000))}ms")
    return _post_currency_settle_seconds

def wait_before_action_retry(attempt=1):
    """鼠标移动或点击失败重试前释放残留修饰键、通知自适应控制器并递增退避，避免瞬态抖动快速打满连续失败上限。"""
    release_fn = globals().get("release_all_keys")
    if callable(release_fn):
        release_fn()
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    if adaptive_ctrl is not None and is_running:
        adaptive_ctrl.record_anomaly("action-retry")
    step = max(1, int(attempt or 1))
    base = max(
        float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12)),
        current_post_currency_settle_seconds()
    )
    delay = min(0.50, round(base * step, 3))
    if delay > 0:
        time.sleep(delay)

def _resolve_uncertain_currency_cursor():
    """在光标可能粘滞通货时探活安全脱困：仅确认 cursor-clean / cursor-cleared 才清标志并放行；未确认时保留标志并拦截后续点击。"""
    if not globals().get("_cursor_currency_uncertain"):
        return True
    prev_pos = globals().get("last_applied_currency_pos")
    probe_fn = globals().get("_probe_and_clear_stuck_currency_cursor")
    has_valid_pos = (
        isinstance(prev_pos, dict)
        and (int(prev_pos.get("x", 0)) != 0 or int(prev_pos.get("y", 0)) != 0)
    )
    if not has_valid_pos or not callable(probe_fn):
        globals()["_cursor_currency_uncertain"] = False
        return True
    try:
        probe_status = probe_fn(prev_pos)
    except Exception as err:
        print(f"[保护] 探活粘滞通货光标发生异常（{type(err).__name__}），保持拦截不执行后续点击")
        return False
    if not globals().get("is_running"):
        return False
    if probe_status in ("cursor-clean", "cursor-cleared"):
        globals()["_cursor_currency_uncertain"] = False
        return True
    print(f"[保护] 光标粘滞通货尚未确认清理（{probe_status or 'unknown'}），保持拦截并交由退避重试")
    return False

_MODIFIER_VK_CODES = (0x11, 0xA2, 0xA3, 0x10, 0xA0, 0xA1, 0x12, 0xA4, 0xA5)


def _has_stuck_modifier_keys():
    """通过 Win32 GetAsyncKeyState 瞬时检测 Ctrl/Shift/Alt 是否处于按下态（快路径约 2us、零 sleep）。"""
    if not globals().get("use_windows_api"):
        return False
    api_getter = globals().get("get_win32_api")
    if not callable(api_getter):
        return False
    try:
        api = api_getter()
        if api is None:
            return False
        get_state = api.user32.GetAsyncKeyState
        for vk in _MODIFIER_VK_CODES:
            if int(get_state(vk)) & 0x8000:
                return True
    except Exception:
        return False
    return False


def _ensure_modifiers_released_before_currency():
    """点击通货或目标装备前确保无残留 Ctrl/Shift/Alt；正常无卡键零等待，仅异常卡键时释放并跨帧结算。"""
    global is_shift_held
    stuck_fn = globals().get("_has_stuck_modifier_keys")
    has_stuck = bool(stuck_fn()) if callable(stuck_fn) else False
    if not globals().get("is_shift_held") and not has_stuck:
        return False
    release_fn = globals().get("release_all_keys")
    if callable(release_fn):
        release_fn()
    is_shift_held = False
    settle = max(0.022, float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.01))
    _time_mod = globals().get("time")
    if _time_mod is not None and settle > 0:
        _time_mod.sleep(settle)
    return True


def apply_currency(currency_type):
    # 应用通货到物品上（每次重新获取通货，不使用Shift）
    currency_name = CURRENCY_NAMES.get(currency_type, currency_type)
    emit_crafting_operation("input", currency_type, "started", summary=f"准备使用{currency_name}")
    max_attempts = max(1, int(globals().get("CRAFT_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1))
    retry_backoff = max(0.0, float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0))
    _time_mod = globals().get("time")
    try:
        # 验证物品位置
        if item_position['x'] == 0 and item_position['y'] == 0:
            print("[错误] 物品位置未配置")
            emit_crafting_operation("input", currency_type, "failed", "ITEM_POSITION_MISSING", f"{currency_name}未使用：物品位置未配置")
            return False

        # 若上一轮在右键取到通货后因目标移鼠/左键失败而中止，仅当探活明确返回 cursor-clean/cursor-cleared 才清除不确定标志并放行。
        if globals().get("_cursor_currency_uncertain"):
            resolver = globals().get("_resolve_uncertain_currency_cursor")
            cleared = resolver() if callable(resolver) else False
            if not cleared:
                if globals().get("is_running") and not globals().get("last_currency_error"):
                    emit_crafting_operation("input", currency_type, "failed", "CURRENCY_CURSOR_UNCERTAIN", f"{currency_name}未使用：光标粘滞状态尚未确认清理")
                return False

        # 0. 点击通货前确认无残留 Ctrl/Shift/Alt（正常无卡键零等待，仅异常卡键/曾按 Shift 时释放）
        guard_fn = globals().get("_ensure_modifiers_released_before_currency")
        if callable(guard_fn):
            guard_fn()
        elif globals().get("is_shift_held"):
            release_shift_if_held()

        # 1. 移动到通货位置并右键点击 (Pick)；仅失败时短退避重试，正常首中零额外开销
        picked = False
        for attempt in range(max_attempts):
            globals()["_last_move_drift_after_set_ok"] = False
            if right_click_currency(currency_type):
                picked = True
                break
            if (
                not globals().get("is_running")
                or globals().get("fatal_error_reason")
                or globals().get("last_currency_error")
                or (_is_optional_smart_exalted_currency(currency_type) and globals().get("smart_exalted_unavailable_reason"))
            ):
                break
            if attempt + 1 < max_attempts:
                release_fn = globals().get("release_all_keys")
                if callable(release_fn):
                    release_fn()
                print(f"[重试] 未能移动到{currency_name}位置 ({attempt + 1}/{max_attempts})，短退避后重试")
                if _time_mod is not None and retry_backoff > 0:
                    _time_mod.sleep(retry_backoff * (attempt + 1))
                if not globals().get("is_running") or globals().get("fatal_error_reason"):
                    break
        if not picked:
            cur_pos_fail = (globals().get("currency_positions") or {}).get(currency_type)
            user_moved_pick = bool(
                globals().get("is_running")
                and not globals().get("fatal_error_reason")
                and not globals().get("last_currency_error")
                and isinstance(cur_pos_fail, dict)
                and _is_sustained_user_mouse_move(cur_pos_fail.get("x", 0), cur_pos_fail.get("y", 0))
            )
            if user_moved_pick:
                emit_crafting_operation("input", currency_type, "failed", "USER_MOUSE_MOVED", f"检测到制作过程中鼠标持续移动，未能移动到{currency_name}位置")
                fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                return False
            if not globals().get("last_currency_error"):
                emit_crafting_operation("input", currency_type, "failed", "CURRENCY_PICK_FAILED", f"未能取得{currency_name}")
            return False
        cur_pos = (globals().get("currency_positions") or {}).get(currency_type)
        if isinstance(cur_pos, dict) and (int(cur_pos.get("x", 0)) != 0 or int(cur_pos.get("y", 0)) != 0):
            globals()["last_applied_currency_pos"] = {
                "x": int(cur_pos["x"]),
                "y": int(cur_pos["y"]),
                "currency": currency_type,
            }

        # 2. 右键取通货已成功（通货已在光标上），移往目标物品若瞬态失败仅重试 move_mouse，绝不重复右键通货以免取消挂载
        target_x = int(item_position['x'])
        target_y = int(item_position['y'])
        moved_to_target = False
        for attempt in range(max_attempts):
            globals()["_last_move_drift_after_set_ok"] = False
            if attempt == 0:
                moved_to_target = bool(move_mouse(target_x, target_y))
            else:
                try:
                    moved_to_target = bool(move_mouse(target_x, target_y, force_hover=True))
                except TypeError:
                    moved_to_target = bool(move_mouse(target_x, target_y))
            if moved_to_target:
                break
            if not globals().get("is_running") or globals().get("fatal_error_reason"):
                break
            if attempt + 1 < max_attempts:
                print(f"[重试] 使用{currency_name}时未能移动到目标物品 ({attempt + 1}/{max_attempts})，短退避后重试")
                if _time_mod is not None and retry_backoff > 0:
                    _time_mod.sleep(retry_backoff * (attempt + 1))
                if not globals().get("is_running") or globals().get("fatal_error_reason"):
                    break
        if not moved_to_target:
            globals()["_cursor_currency_uncertain"] = True
            user_moved_target = bool(
                globals().get("is_running")
                and not globals().get("fatal_error_reason")
                and _is_sustained_user_mouse_move(target_x, target_y)
            )
            if user_moved_target:
                emit_crafting_operation("input", currency_type, "failed", "USER_MOUSE_MOVED", "检测到制作过程中鼠标持续移动，未能移动到目标物品")
                fail_item_runtime("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
                return False
            emit_crafting_operation("input", currency_type, "failed", "ITEM_MOVE_FAILED", "未能移动到目标物品")
            return False

        # 3. 左键点击应用 (Apply)
        if not click_mouse("left"):
            globals()["_cursor_currency_uncertain"] = True
            emit_crafting_operation("input", currency_type, "failed", "ITEM_CLICK_FAILED", f"{currency_name}目标点击失败")
            return False
        globals()["_cursor_currency_uncertain"] = False
        record_currency_usage(currency_type)
        wait_fn = globals().get("wait_after_currency_apply")
        if wait_fn:
            wait_fn()
        return True

    except Exception as e:
        print(f"[错误] 应用通货失败: {e}")
        emit_crafting_operation("input", currency_type, "failed", "CURRENCY_APPLY_FAILED", f"使用{currency_name}时发生异常")
        import traceback
        traceback.print_exc()
        release_shift_if_held() # 发生错误时释放
        return False

def _is_sustained_user_mouse_move(x, y):
    """仅在全部移鼠重试耗尽且曾发生「SetCursorPos 返回成功但悬停后坐标偏离」时做 1 次瞬时落位复核。"""
    if not globals().get("_last_move_drift_after_set_ok"):
        return False
    if not globals().get("use_windows_api") or not globals().get("is_running"):
        return False
    set_fn = globals().get("set_cursor_pos_windows_api")
    get_fn = globals().get("get_cursor_pos_windows_api")
    if not (callable(set_fn) and callable(get_fn)):
        return False
    try:
        tx, ty = int(x), int(y)
        if not set_fn(tx, ty):
            return False
        pos = get_fn()
        return bool(pos and abs(pos[0] - tx) <= 5 and abs(pos[1] - ty) <= 5)
    except Exception:
        return False


def move_mouse(x, y, force_hover=False):
    # 移动鼠标（支持 force_hover 格内 2px 微移唤醒悬停；非 force_hover 且已在目标 2px 内零等待短路）
    globals()["_last_move_drift_after_set_ok"] = False
    try:
        if not require_game_foreground():
            return False
        x = int(x)
        y = int(y)

        if abs(x) > 10000 or abs(y) > 10000:
            print(f"[警告] 坐标值异常大: ({x}, {y})，可能配置错误")

        def _perform_move(apply_force_hover):
            adaptive_ctrl = globals().get("_adaptive_hover_controller")
            hover_wait = adaptive_ctrl.move_delay_seconds() if adaptive_ctrl is not None else mouse_move_delay
            set_succeeded = False
            # 执行移动（优先使用Windows API）
            if use_windows_api:
                current_pos = get_cursor_pos_windows_api()
                in_target_vicinity = bool(current_pos and abs(current_pos[0] - x) <= 2 and abs(current_pos[1] - y) <= 2)
                if not apply_force_hover and in_target_vicinity:
                    globals()["_last_move_drift_after_set_ok"] = False
                    return True
                if apply_force_hover and in_target_vicinity:
                    # 光标已在目标格原位时，零位移 SetCursorPos/nudge 可能被 PoE 忽略；
                    # 在格内先微移 2px 并跨过 60Hz 单帧边界（>=22ms，随 hover_wait 自适应拉长至最多 45ms）再回中心，
                    # 防止同帧合并导致 PoE 看不到真实像素位移而未唤醒悬停；正常快路径（force_hover=False）零额外开销。
                    jiggle_x = x - 2 if x >= 2 else x + 2
                    if set_cursor_pos_windows_api(jiggle_x, y):
                        nudge_fn = globals().get("nudge_mouse_hover")
                        if callable(nudge_fn):
                            try:
                                nudge_fn(jiggle_x, y)
                            except Exception:
                                pass
                        jiggle_wait = max(0.022, min(float(hover_wait or 0.0), 0.045))
                        time.sleep(jiggle_wait)
                success = set_cursor_pos_windows_api(x, y)
                set_succeeded = bool(success)
                if success:
                    nudge_fn = globals().get("nudge_mouse_hover")
                    if callable(nudge_fn):
                        try:
                            nudge_fn(x, y)
                        except Exception:
                            pass
                else:
                    mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))
            else:
                mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))

            time.sleep(hover_wait)

            # 验证鼠标位置（使用Windows API和pynput对比）
            if use_windows_api:
                actual_pos_win = get_cursor_pos_windows_api()
                if actual_pos_win:
                    actual_pos = actual_pos_win
                    dx = abs(actual_pos[0] - x)
                    dy = abs(actual_pos[1] - y)
                    if dx > 5 or dy > 5:
                        if set_succeeded:
                            globals()["_last_move_drift_after_set_ok"] = True
                        return False
            else:
                actual_pos_raw = mouse_controller.position
                actual_pos = (int(actual_pos_raw[0] * dpi_scale_factor), int(actual_pos_raw[1] * dpi_scale_factor))
                dx = abs(actual_pos[0] - x)
                dy = abs(actual_pos[1] - y)
                if dx > 10 or dy > 10:
                    return False

            globals()["_last_move_drift_after_set_ok"] = False
            return True

        if _perform_move(force_hover):
            return True
        if not is_running or not require_game_foreground():
            return False
        time.sleep(0.02)
        if not is_running or not require_game_foreground():
            return False
        return _perform_move(True)
    except Exception as e:
        print(f"[警告] 移动鼠标出错: {e}")
        return False

def click_mouse(button="left"):
    # 点击鼠标
    if not require_game_foreground():
        return False
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    if adaptive_ctrl is not None:
        timing_fn = globals().get("_craft_auto_physical_timings")
        if callable(timing_fn):
            _, _, btn_hold, rel_settle, _ = timing_fn(adaptive_ctrl)
        else:
            _, _, btn_hold, rel_settle = adaptive_ctrl.physical_timing_seconds(
                MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
            )
    else:
        btn_hold, rel_settle = BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
    if adaptive_ctrl is not None and button == "right":
        btn_hold = max(btn_hold, float(globals().get("CRAFT_AUTO_MIN_RIGHT_CLICK_HOLD_SECONDS", 0.024)))
        rel_settle = max(rel_settle, float(globals().get("CRAFT_AUTO_MIN_RIGHT_CLICK_SETTLE_SECONDS", 0.022)))
    recovery_hold = globals().get("_recovery_click_min_hold_seconds")
    if isinstance(recovery_hold, (int, float)) and recovery_hold > 0:
        btn_hold = max(btn_hold, float(recovery_hold))
        rel_settle = max(rel_settle, 0.022)
    if button == "left":
        mouse_controller.press(Button.left)
        time.sleep(btn_hold)
        mouse_controller.release(Button.left)
    elif button == "right":
        mouse_controller.press(Button.right)
        time.sleep(btn_hold)
        mouse_controller.release(Button.right)
    time.sleep(rel_settle)
    return True

def right_click_currency(currency):
    # 右键点击通货
    currency_name = CURRENCY_NAMES.get(currency, currency)

    if currency not in verified_currency_types:
        return fail_currency_preflight(
            currency,
            f"{currency_name}未经过本次启动预检，已在点击前停止制作"
        )

    ensure_fn = globals().get("ensure_currency_available")
    if callable(ensure_fn) and not ensure_fn(currency):
        return False

    if currency not in currency_positions:
        print(f"[错误] 未配置通货坐标: {currency}")
        return False

    pos = currency_positions[currency]

    # 验证坐标
    if pos['x'] == 0 and pos['y'] == 0:
        print(f"[错误] 通货 {currency_name} 的坐标未配置: ({pos['x']}, {pos['y']})")
        return False

    # 确保坐标是整数
    target_x = int(pos['x'])
    target_y = int(pos['y'])

    if globals().get("_cursor_currency_uncertain"):
        resolver = globals().get("_resolve_uncertain_currency_cursor")
        if not (callable(resolver) and resolver()):
            return False

    if not move_mouse(target_x, target_y):
        print(f"[错误] 移动到 {currency_name} 失败")
        return False

    if not click_mouse("right"):
        return False
    globals()["last_applied_currency_pos"] = {
        "x": target_x,
        "y": target_y,
        "currency": currency,
    }
    return True

def left_click_item():
    # 左键点击物品
    # 详细输出坐标读取信息
    # print(f"[调试] 读取物品位置坐标")
    # print(f"[调试] 坐标字典内容: {item_position}")
    # print(f"[调试] 坐标类型检查 - x类型: {type(item_position.get('x'))}, y类型: {type(item_position.get('y'))}")
    # print(f"[调试] 坐标值 - x: {item_position.get('x')}, y: {item_position.get('y')}")
    
    if item_position['x'] == 0 and item_position['y'] == 0:
        print("[错误] 物品位置未配置！")
        return False
    
    # 确保坐标是整数
    target_x = int(item_position['x'])
    target_y = int(item_position['y'])
    # print(f"[操作] 左键点击物品位置: ({target_x}, {target_y})")
    # print(f"[调试] 准备移动鼠标到坐标: x={target_x}, y={target_y}")
    
    if not move_mouse(target_x, target_y):
        print("[错误] 移动到物品位置失败")
        return False
    clicked = click_mouse("left")
    if clicked:
        globals()["_cursor_currency_uncertain"] = False
    return clicked

def send_copy_command(before_seq=None, before_text="", allow_unchanged_text=False):
    # 发送 Ctrl+C 并返回本次复制确认过的文本；固定与自动适配模式都不得按等待时间猜测成功。
    ctrl_pressed = False
    try:
        if not require_game_foreground():
            return False
        adaptive_ctrl = globals().get("_adaptive_hover_controller")
        if adaptive_ctrl is not None:
            timing_fn = globals().get("_craft_auto_physical_timings")
            if callable(timing_fn):
                mod_settle, key_hold, _, _, rel_settle = timing_fn(adaptive_ctrl)
            else:
                mod_settle, key_hold, _, rel_settle = adaptive_ctrl.physical_timing_seconds(
                    MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
                )
        else:
            mod_settle, key_hold, rel_settle = MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
        # 仅在重试分支放宽按键脉宽至跨 30fps 单帧边界，正常首读（_clipboard_copy_had_retry=False）零额外等待。
        if globals().get("_clipboard_copy_had_retry"):
            mod_settle = max(mod_settle, 0.032)
            key_hold = max(key_hold, 0.036)
            rel_settle = max(rel_settle, 0.020)
        keyboard_controller.press(Key.ctrl)
        ctrl_pressed = True
        time.sleep(mod_settle)
        if not require_game_foreground():
            return False
        keyboard_controller.press('c')
        time.sleep(key_hold)
        keyboard_controller.release('c')
        time.sleep(rel_settle)
        keyboard_controller.release(Key.ctrl)
        ctrl_pressed = False
        time.sleep(rel_settle)
        return wait_for_clipboard_change(
            before_seq,
            before_text,
            CLIPBOARD_RESPONSE_MIN_SECONDS,
            allow_unchanged_text,
        )
    except (TypeError, AttributeError, NameError):
        raise
    except Exception as e:
        print(f"[错误] 发送复制命令失败: {e}")
        return False
    finally:
        if ctrl_pressed:
            try:
                keyboard_controller.release(Key.ctrl)
            except Exception:
                pass


def clipboard_changed(before_seq, before_text, allow_unchanged_text=False):
    return check_clipboard_changed(
        before_seq,
        before_text,
        pyperclip,
        get_seq_fn=GetClipboardSequenceNumber,
        allow_unchanged_text=allow_unchanged_text,
    )


def wait_for_clipboard_change(before_seq, before_text, timeout_seconds, allow_unchanged_text=False):
    expected_non_empty = bool(globals().get("_clipboard_copy_expected_non_empty", True))
    had_retry = bool(globals().get("_clipboard_copy_had_retry", False))
    probe_mode = bool(globals().get("_clipboard_copy_probe_mode", False))
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    effective_timeout = max(0.0, float(timeout_seconds))
    min_timeout_override = globals().get("_clipboard_copy_min_timeout_seconds")
    if isinstance(min_timeout_override, (int, float)) and min_timeout_override > 0:
        effective_timeout = max(effective_timeout, float(min_timeout_override))
    globals()["_last_clipboard_failure_info"] = None
    if GetClipboardSequenceNumber is not None and before_seq is not None:
        if probe_mode:
            dynamic_timeout = effective_timeout
        elif adaptive_ctrl is not None:
            dynamic_timeout = max(
                effective_timeout,
                adaptive_ctrl.clipboard_timeout_seconds(
                    expected_non_empty=expected_non_empty,
                    floor_ms=80.0 if expected_non_empty else 40.0,
                    ceiling_ms=560.0 if expected_non_empty else 180.0,
                ),
            )
        else:
            manual_floor = 0.12 if expected_non_empty else 0.06
            dynamic_timeout = max(effective_timeout, manual_floor)
        failure_info = {}
        clipboard_text = wait_for_clipboard_sequence_change(
            before_seq,
            before_text,
            pyperclip,
            get_seq_fn=GetClipboardSequenceNumber,
            timeout_seconds=dynamic_timeout,
            allow_unchanged_text=allow_unchanged_text,
            is_running_fn=lambda: is_running,
            is_foreground_fn=require_game_foreground,
            adaptive_controller=None if probe_mode else adaptive_ctrl,
            had_retry=had_retry,
            record_sample=not probe_mode,
            sleep_fn=time.sleep,
            clock_fn=time.monotonic,
            failure_info=failure_info,
        )
        if clipboard_text is None:
            if failure_info:
                globals()["_last_clipboard_failure_info"] = failure_info
            if not probe_mode and adaptive_ctrl is not None and expected_non_empty and is_running:
                adaptive_ctrl.record_anomaly(failure_info.get("reason") or "clipboard-timeout")
            return False
        return clipboard_text
    time.sleep(max(0.0, effective_timeout))
    if not is_running:
        return False
    clipboard_text = clipboard_changed(before_seq, before_text, allow_unchanged_text)
    return clipboard_text if clipboard_text is not None else False

def read_clipboard_to_file(allow_unchanged_text=False, verify_freshness=False):
    # 读取剪切板并发送解析请求（优先 stdin/stdout 管道，兼容文件回退）。
    global parse_request_sequence, pending_parse_request_id
    try:
        clipboard_text = capture_clipboard_text(allow_unchanged_text)
        if not clipboard_text:
            return False
        if verify_freshness and (clipboard_text == CLIPBOARD_TEXT_UNCHANGED or clipboard_text in seen_item_texts):
            print("[验证] 复制结果疑似过期（未变化或命中历史文本），退避复核...")
            time.sleep(STALE_COPY_BACKOFF_SECONDS)
            if not is_running:
                return False
            recheck_text = capture_clipboard_text(False)
            if recheck_text and recheck_text != CLIPBOARD_TEXT_UNCHANGED and recheck_text != clipboard_text:
                print("[验证] 复核取得较新文本，丢弃首次结果")
                bump = globals().get("record_stale_copy_recheck_update")
                if bump:
                    bump()
                clipboard_text = recheck_text
        if clipboard_text == CLIPBOARD_TEXT_UNCHANGED:
            return "unchanged"

        return _dispatch_clipboard_parse(clipboard_text)
    except Exception as e:
        print(f"[错误] 读取剪切板失败: {e}")
        return False


def _dispatch_clipboard_parse(clipboard_text):
    global parse_request_sequence, pending_parse_request_id, _last_accepted_item_text, _consecutive_identical_item_reads
    if clipboard_text == globals().get("_last_accepted_item_text"):
        _consecutive_identical_item_reads = int(globals().get("_consecutive_identical_item_reads", 0)) + 1
    else:
        _last_accepted_item_text = clipboard_text
        _consecutive_identical_item_reads = 0
    parse_request_sequence += 1
    pending_parse_request_id = parse_request_sequence
    payload = {
        "clipboard": clipboard_text,
        "requestId": pending_parse_request_id
    }
    if os.environ.get("POE_PARSE_TRANSPORT") == "pipe":
        _ensure_pipe_reader()
        print("PARSE_REQ " + json.dumps(payload, ensure_ascii=False), flush=True)
    else:
        with open(item_info_result_file, 'w', encoding='utf-8'):
            pass
        with open(item_info_file, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False)
    remember_accepted_text(clipboard_text)
    return pending_parse_request_id

# 复制新鲜度验证：识别跨轮过期文本（未变化或命中历史记录），退避复核后才分发解析。
# 说明：helpers 定义在使用方之后属模板结构约束（测试片段以函数定义为界截取）。
SEEN_TEXT_CAPACITY = 8
STALE_COPY_BACKOFF_SECONDS = 0.2
seen_item_texts = {}

def remember_accepted_text(text):
    # 记录已接受分发的文本；容量有限 FIFO 淘汰，防止长会话增长。
    seen_item_texts.pop(text, None)
    seen_item_texts[text] = True
    while len(seen_item_texts) > SEEN_TEXT_CAPACITY:
        seen_item_texts.pop(next(iter(seen_item_texts)))

def capture_clipboard_text(allow_unchanged_text=False):
    # 单次复制：读取前置序列号与文本，发送 Ctrl+C 并等待变化。
    before_seq = None
    before_text = ""
    if GetClipboardSequenceNumber is not None:
        try:
            before_seq = GetClipboardSequenceNumber()
        except Exception:
            before_seq = None
    try:
        before_text = str(pyperclip.paste() or "")
    except Exception:
        before_text = ""
    return send_copy_command(before_seq, before_text, allow_unchanged_text)

def wait_for_parse_result(request_id=None):
    # 等待解析结果：优先走 stdin/stdout 管道（事件驱动 <2ms），否则回退到结果文件轮询
    expected_request_id = pending_parse_request_id if request_id is None else request_id
    if os.environ.get("POE_PARSE_TRANSPORT") == "pipe":
        response_queue = _ensure_pipe_reader()
        result = wait_for_pipe_parse_result(
            response_queue,
            expected_request_id,
            lambda: is_running,
            timeout_seconds=10.0,
            timeout_error="等待超时，未收到解析结果",
        )
        if isinstance(result, dict) and result.get("error"):
            print(f"[错误] 解析错误: {result.get('error')}")
        return result

    parse_result_poll_interval_seconds = 0.02
    max_wait = 100  # 增加到10秒
    wait_count = 0
    
    # 检查输入文件是否存在
    if not os.path.exists(item_info_file):
        print(f"[错误] 输入文件不存在: {item_info_file}")
        return {"error": "输入文件不存在"}
    
    while is_running:
        if os.path.exists(item_info_result_file):
            try:
                with open(item_info_result_file, 'r', encoding='utf-8') as f:
                    content = f.read().strip()
                
                if not content:
                    time.sleep(parse_result_poll_interval_seconds)
                    wait_count += 1
                    if wait_count > max_wait:
                        return {"error": "结果文件为空"}
                    continue
                
                result = json.loads(content)

                if expected_request_id is not None and result.get("requestId") != expected_request_id:
                    time.sleep(parse_result_poll_interval_seconds)
                    wait_count += 1
                    if wait_count > max_wait:
                        return {"error": "等待超时，未收到解析结果"}
                    continue
                
                # 检查是否有错误
                if result.get("error"):
                    print(f"[错误] 解析错误: {result.get('error')}")
                    return result
                
                return result
            except json.JSONDecodeError as e:
                print(f"[错误] JSON解析错误: {e}")
                time.sleep(parse_result_poll_interval_seconds)
                wait_count += 1
                if wait_count > max_wait:
                    return {"error": f"JSON解析失败: {e}"}
                continue
            except Exception as e:
                print(f"[错误] 读取结果文件错误: {e}")
                time.sleep(parse_result_poll_interval_seconds)
                wait_count += 1
                if wait_count > max_wait:
                    return {"error": f"读取结果失败: {e}"}
                continue
        
        # 每2秒输出一次等待信息
        if wait_count > 0 and wait_count % 20 == 0:
            print(f"[等待] 等待解析结果... ({wait_count * 0.1:.1f}秒)")
        
        time.sleep(parse_result_poll_interval_seconds)
        wait_count += 1
        if wait_count > max_wait:
            print(f"[错误] 等待超时 ({max_wait * 0.1:.1f}秒)，未收到解析结果")
            print(f"[调试] 检查文件: {item_info_file} 和 {item_info_result_file}")
            return {"error": "等待超时，未收到解析结果"}
            
    return {"error": "循环已停止"}

def fail_item_runtime(reason, code="ITEM_READ_FAILED"):
    global is_running, fatal_error_reason
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    print("EVENT " + json.dumps({
        "event": "crafting-runtime-stopped", "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "termination": "abnormal", "code": code, "reason": reason,
    }, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return False

def _move_mouse_compat(x, y, force_hover=False):
    """兼容仅接受 (x, y) 的测试 stub 与支持 force_hover 的正式 move_mouse。"""
    move_fn = globals().get("move_mouse")
    if not callable(move_fn):
        return True
    if force_hover:
        try:
            return bool(move_fn(x, y, force_hover=True))
        except TypeError:
            return bool(move_fn(x, y))
    return bool(move_fn(x, y))


def _retry_move_mouse(x, y, force_hover_first=False, max_attempts=None, retry_backoff=None, retry_label=""):
    """仅在首次移鼠失败且仍在运行时做有限短退避重试；正常首中零额外等待与开销。"""
    tx, ty = int(x), int(y)
    attempts = max(1, int(max_attempts if max_attempts is not None else (globals().get("CRAFT_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1)))
    backoff = max(0.0, float(retry_backoff if retry_backoff is not None else (globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0)))
    _time_mod = globals().get("time")
    for attempt in range(attempts):
        globals()["_last_move_drift_after_set_ok"] = False
        use_force = bool(force_hover_first) if attempt == 0 else True
        if _move_mouse_compat(tx, ty, force_hover=use_force):
            return True
        if not globals().get("is_running") or globals().get("fatal_error_reason"):
            return False
        if attempt + 1 < attempts:
            if retry_label:
                print(f"[重试] 未能移动到{retry_label} ({attempt + 1}/{attempts})，短退避后重试")
            if _time_mod is not None and backoff > 0:
                _time_mod.sleep(backoff * (attempt + 1))
            if not globals().get("is_running") or globals().get("fatal_error_reason"):
                return False
    return False


def _probe_and_clear_stuck_currency_cursor(currency_pos):
    """通货格探活安全脱困：仅在通货格严格无剪贴板序列号响应（sequence-unchanged）时，在通货格原位右键取消粘滞光标。

    返回状态：
    - 'cursor-clean'：通货格复制出内容，实锤光标无粘通货，绝不右键装备格或通货格；
    - 'cursor-cleared'：通货格亦为 sequence-unchanged 且游戏在前台，已在通货格原位右键安全取消粘滞光标；
    - 'clipboard-locked'：检测到系统剪贴板被其他软件占用，不执行右键；
    - 'clipboard-empty' / 'probe-uncertain' / 'aborted' / 'skipped' / 'move-failed'：未满足严格白名单，禁止右键。
    """
    if not is_running or not require_game_foreground():
        return "aborted"
    if not isinstance(currency_pos, dict):
        return "skipped"
    cx = int(currency_pos.get("x", 0))
    cy = int(currency_pos.get("y", 0))
    if cx == 0 and cy == 0:
        return "skipped"
    if not _move_mouse_compat(cx, cy, force_hover=True):
        return "move-failed"
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    probe_timeout = 0.26
    if adaptive_ctrl is not None:
        try:
            probe_timeout = max(0.26, float(adaptive_ctrl.clipboard_timeout_seconds(expected_non_empty=True)))
        except Exception:
            probe_timeout = 0.26
    _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
    _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
    _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
    _prev_probe_mode = globals().get("_clipboard_copy_probe_mode", False)
    globals()["_clipboard_copy_expected_non_empty"] = False
    globals()["_clipboard_copy_min_timeout_seconds"] = probe_timeout
    globals()["_clipboard_copy_had_retry"] = True
    globals()["_clipboard_copy_probe_mode"] = True
    try:
        probe_text = capture_clipboard_text(allow_unchanged_text=True)
    finally:
        globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
        globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
        globals()["_clipboard_copy_had_retry"] = _prev_had_retry
        globals()["_clipboard_copy_probe_mode"] = _prev_probe_mode
    if not is_running:
        return "aborted"
    if probe_text:
        print("[恢复] 探活通货格成功，确认光标未粘滞通货，跳过右键直接回到目标装备重读")
        return "cursor-clean"
    if not require_game_foreground():
        return "aborted"
    probe_fail = globals().get("_last_clipboard_failure_info")
    probe_reason = probe_fail.get("reason") if isinstance(probe_fail, dict) else ""
    if probe_reason == "clipboard-locked":
        print("[恢复] 探活通货格时检测到剪贴板被其他软件占用，不执行右键脱困")
        return "clipboard-locked"
    if probe_reason != "sequence-unchanged":
        print(f"[恢复] 探活通货格未确认粘滞原因（{probe_reason or 'unknown'}），跳过右键以防误抓通货")
        return probe_reason or "probe-uncertain"
    click_fn = globals().get("click_mouse")
    if not callable(click_fn):
        return "skipped"
    print("[恢复] 探活通货格亦无剪贴板响应，疑似光标粘滞通货，在通货格原位右键安全取消")
    _prev_recovery_hold = globals().get("_recovery_click_min_hold_seconds")
    globals()["_recovery_click_min_hold_seconds"] = 0.036
    try:
        clicked = click_fn("right")
    finally:
        globals()["_recovery_click_min_hold_seconds"] = _prev_recovery_hold
    if not clicked:
        return "aborted"
    settle = max(0.04, float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.01))
    time.sleep(settle)
    return "cursor-cleared"


def read_current_item(attempts=4, allow_unchanged_text=False, verify_freshness=None, target_pos=None):
    """复制并解析当前装备（4 级自适应恢复闭环）；补读只重复复制，不重复使用通货。"""
    operation_logger = globals().get("emit_crafting_operation")
    if operation_logger:
        operation_logger("confirmation", "read-current-item", "started", summary="开始读取目标物品")
    if verify_freshness is None:
        verify_freshness = not allow_unchanged_text
    pos = target_pos if isinstance(target_pos, dict) else globals().get("item_position")
    target_x = int(pos.get("x", 0)) if isinstance(pos, dict) else 0
    target_y = int(pos.get("y", 0)) if isinstance(pos, dict) else 0
    has_valid_target = target_x != 0 or target_y != 0
    is_post_action_read = bool(verify_freshness) or (globals().get("last_applied_currency_pos") is not None)

    total_attempts = max(1, int(attempts))
    last_error = "无法读取当前物品"
    last_error_code = ""
    last_dispatched = False
    last_copy_failed = False
    last_parse_incomplete = False
    saw_copy_failure = False
    copied_any = False
    cursor_probe_done = False
    saw_clipboard_locked = False
    last_copy_failure_reason = ""

    for attempt in range(total_attempts):
        if not is_running:
            return {"error": "循环已停止"}
        retry_timeout = None
        had_retry = False
        if attempt == 0:
            # 高配零额外开销：仅在鼠标实际漂移出 2px 容差时才回位，已在容差内直接原地 Ctrl+C。
            if has_valid_target and globals().get("use_windows_api", False):
                get_pos_fn = globals().get("get_cursor_pos_windows_api")
                current_pos = get_pos_fn() if callable(get_pos_fn) else None
                if current_pos is not None and (
                    abs(current_pos[0] - target_x) > 2 or abs(current_pos[1] - target_y) > 2
                ):
                    globals()["_last_move_drift_after_set_ok"] = False
                    moved = _move_mouse_compat(target_x, target_y, force_hover=False)
                    if not is_running:
                        return {"error": "循环已停止"}
                    if not moved:
                        last_dispatched = False
                        last_copy_failed = True
                        last_parse_incomplete = False
                        saw_copy_failure = True
                        last_copy_failure_reason = "move-failed"
                        last_error = fatal_error_reason or "无法移动到目标物品位置"
                        last_error_code = ""
                        if attempt + 1 < total_attempts and is_running:
                            print(f"[重试] {last_error}，重新复制当前物品（不重复使用通货）")
                        continue
        elif last_copy_failed or last_parse_incomplete:
            had_retry = True
            if attempt == 1:
                retry_backoff = 0.08
                retry_timeout = 0.26
            elif attempt == 2:
                retry_backoff = 0.16
                retry_timeout = 0.42
            else:
                retry_backoff = 0.26
                retry_timeout = 0.60
            time.sleep(retry_backoff)
            if not is_running:
                return {"error": "循环已停止"}
            if last_copy_failed and last_copy_failure_reason in ("", "sequence-unchanged"):
                release_fn = globals().get("release_all_keys")
                if callable(release_fn):
                    release_fn()
            if last_copy_failed and attempt == 2 and not copied_any and not cursor_probe_done:
                cursor_probe_done = True
                currency_pos = globals().get("last_applied_currency_pos")
                if (
                    isinstance(currency_pos, dict)
                    and (int(currency_pos.get("x", 0)) != 0 or int(currency_pos.get("y", 0)) != 0)
                    and last_copy_failure_reason == "sequence-unchanged"
                ):
                    probe_status = _probe_and_clear_stuck_currency_cursor(currency_pos)
                    if probe_status == "clipboard-locked":
                        saw_clipboard_locked = True
                        last_copy_failure_reason = "clipboard-locked"
                    if not is_running:
                        return {"error": "循环已停止"}
                elif (
                    last_copy_failure_reason == "sequence-unchanged"
                    and has_valid_target
                    and globals().get("crafting_kind") == "harvest"
                ):
                    # 花园工艺不使用通货（last_applied_currency_pos=None），连续 2 次无响应时借工艺按钮坐标做一次
                    # 无点击跨格移出，配合紧随其后的 force_hover=True 回位强制触发 MouseLeave->MouseEnter。
                    action_pos = globals().get("action_position")
                    if isinstance(action_pos, dict):
                        ax = int(action_pos.get("x", 0))
                        ay = int(action_pos.get("y", 0))
                        if (ax != 0 or ay != 0) and (abs(ax - target_x) > 40 or abs(ay - target_y) > 40):
                            _move_mouse_compat(ax, ay, force_hover=False)
                            if not is_running:
                                return {"error": "循环已停止"}
            if has_valid_target:
                globals()["_last_move_drift_after_set_ok"] = False
                moved = _move_mouse_compat(target_x, target_y, force_hover=True)
                if not is_running:
                    return {"error": "循环已停止"}
                if not moved:
                    last_dispatched = False
                    last_copy_failed = True
                    last_parse_incomplete = False
                    saw_copy_failure = True
                    last_copy_failure_reason = "move-failed"
                    last_error = fatal_error_reason or "无法移动到目标物品位置"
                    last_error_code = ""
                    if attempt + 1 < total_attempts and is_running:
                        print(f"[重试] {last_error}，重新复制当前物品（不重复使用通货）")
                    continue

        _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
        _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
        globals()["_clipboard_copy_had_retry"] = bool(had_retry)
        if retry_timeout is not None:
            globals()["_clipboard_copy_min_timeout_seconds"] = retry_timeout
        try:
            # 同文本重发仅用于解析分发后的补发；复制阶段未取得新文本时不得接受旧 tooltip。
            request_id = read_clipboard_to_file(
                allow_unchanged_text=allow_unchanged_text or (attempt > 0 and last_dispatched),
                verify_freshness=verify_freshness,
            )
        finally:
            globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
            globals()["_clipboard_copy_had_retry"] = _prev_had_retry

        if request_id == "unchanged":
            last_dispatched = False
            last_copy_failed = False
            last_parse_incomplete = False
            last_error = "剪贴板文本未变化"
            last_error_code = ""
        elif request_id:
            copied_any = True
            last_dispatched = True
            last_copy_failed = False
            result = wait_for_parse_result(request_id)
            if isinstance(result, dict) and not result.get("error"):
                rarity = "".join(str(result.get("rarity") or "").split())
                socket_count = result.get("socketsCount")
                socket_only_result = (
                    not (_affix_enabled() or _eldritch_enabled())
                    and isinstance(socket_count, int) and not isinstance(socket_count, bool)
                    and 1 <= socket_count <= 6
                )
                if rarity not in ("普通", "魔法", "稀有", "传奇") and not socket_only_result:
                    result = {"error": "解析结果缺少有效物品品质", "errorCode": "ITEM_PARSE_INCOMPLETE"}
            if isinstance(result, dict) and not result.get("error"):
                if (_affix_enabled() or _eldritch_enabled()) and result.get("affixFormatUnsupported"):
                    fail_item_runtime(
                        "检测到未适配的词缀补丁格式，无法识别词缀，已停止制作。请更新软件或反馈适配",
                        "AFFIX_PATCH_UNSUPPORTED"
                    )
                    return {"error": "检测到未适配的词缀补丁格式", "errorCode": "AFFIX_PATCH_UNSUPPORTED"}
                if saw_copy_failure and is_post_action_read:
                    bump = globals().get("record_stale_copy_recheck_update")
                    if callable(bump):
                        try:
                            bump(notify_hover_anomaly=False)
                        except TypeError:
                            bump()
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary="目标物品读取并解析成功")
                return result
            last_error = result.get("error") if isinstance(result, dict) else "无效解析结果"
            last_error_code = str(result.get("errorCode") or "") if isinstance(result, dict) else ""
            last_parse_incomplete = last_error_code == "ITEM_PARSE_INCOMPLETE"
            if last_error_code.startswith("LOCALIZATION_"):
                last_error = f"当前物品汉化解析失败：{last_error}"
                break
        else:
            last_dispatched = False
            last_copy_failed = True
            last_parse_incomplete = False
            saw_copy_failure = True
            fail_info = globals().get("_last_clipboard_failure_info")
            if isinstance(fail_info, dict) and fail_info.get("reason"):
                last_copy_failure_reason = str(fail_info["reason"])
                if last_copy_failure_reason == "clipboard-locked":
                    saw_clipboard_locked = True
            last_error = fatal_error_reason or "读取物品信息失败"
            last_error_code = ""
        if attempt + 1 < total_attempts and is_running:
            print(f"[重试] {last_error}，重新复制当前物品（不重复使用通货）")

    if last_error == "剪贴板文本未变化":
        if saw_copy_failure and is_post_action_read:
            bump = globals().get("record_stale_copy_recheck_update")
            if callable(bump):
                try:
                    bump(notify_hover_anomaly=False)
                except TypeError:
                    bump()
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "confirmed", summary="目标物品状态未变化")
        return {"unchanged": True}

    if not copied_any and not fatal_error_reason and not last_error_code:
        if last_copy_failure_reason == "move-failed":
            if has_valid_target and _is_sustained_user_mouse_move(target_x, target_y):
                last_error = "检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）"
                last_error_code = "USER_MOUSE_MOVED"
            else:
                last_error = "无法移动到目标物品位置，请检查游戏窗口与鼠标状态"
                last_error_code = "ITEM_MOVE_FAILED"
        elif saw_clipboard_locked or last_copy_failure_reason == "clipboard-locked":
            last_error = "读取物品信息失败（系统剪贴板持续被其他软件占用，请暂时关闭剪贴板同步/历史工具后重试）"
        elif last_copy_failure_reason == "clipboard-empty":
            last_error = "读取物品信息失败（剪贴板写入为空，请确认鼠标悬停在目标物品上且游戏未卡顿）"
        elif last_copy_failure_reason == "sequence-unchanged":
            last_error = "读取物品信息失败（多次重试后游戏仍未响应 Ctrl+C，请检查物品位置、窗口遮挡或通货是否粘滞）"

    if operation_logger:
        operation_logger("confirmation", "read-current-item", "failed", last_error_code or "ITEM_READ_FAILED", last_error)
    return {"error": last_error, **({"errorCode": last_error_code} if last_error_code else {})}

def fail_item_preparation(reason, code="ITEM_PREPARATION_FAILED"):
    global is_running, fatal_error_reason
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    print("EVENT " + json.dumps({
        "event": "crafting-startup-failed",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "termination": "abnormal",
        "code": code,
        "reason": reason
    }, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return None

def prepare_item_for_crafting(identify_unidentified=True):
    """读取目标物品；需要时鉴定一次，并返回最终解析结果。"""
    global last_applied_currency_pos, _cursor_currency_uncertain
    last_applied_currency_pos = None
    _cursor_currency_uncertain = False
    ix, iy = int(item_position['x']), int(item_position['y'])
    if not _retry_move_mouse(ix, iy, retry_label="待制作物品位置"):
        if not is_running or fatal_error_reason:
            return None
        if _is_sustained_user_mouse_move(ix, iy):
            return fail_item_preparation("检测到制作过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）", "USER_MOUSE_MOVED")
        return fail_item_preparation("无法移动到待制作物品位置", "ITEM_POSITION_FAILED")
    # 剪贴板可能残留用户手动复制的同一物品文本；最多读取三次且不使用通货。
    result = read_current_item(allow_unchanged_text=True)
    if result.get("error"):
        if not is_running or fatal_error_reason:
            return None
        return fail_item_preparation(
            f"无法读取待制作物品：{result.get('error')}",
            result.get("errorCode") or "ITEM_READ_FAILED"
        )
    if "validate_affix_item_level" in globals() and not validate_affix_item_level(result):
        return None

    if not result.get("isUnidentified", False):
        print("[准备] 目标物品已经鉴定")
        return result

    if not identify_unidentified:
        return fail_item_preparation(
            "检测到未鉴定装备，请先鉴定后再开始古灵隐式制作",
            "ITEM_UNIDENTIFIED"
        )

    print("[准备] 检测到未鉴定物品，使用知识卷轴")
    if not apply_currency("wisdom"):
        if not is_running or globals().get("last_currency_error"):
            return None
        return fail_item_preparation("使用知识卷轴鉴定物品失败", "ITEM_IDENTIFY_FAILED")

    result = read_current_item()
    if isinstance(result, dict) and (result.get("unchanged") or result.get("isUnidentified", False)):
        detector = globals().get("detect_depleted_currency")
        if callable(detector) and detector(["wisdom"]):
            return None
    if result.get("error"):
        if not is_running or fatal_error_reason:
            return None
        return fail_item_preparation(
            f"鉴定后无法重新读取物品：{result.get('error')}",
            result.get("errorCode") or "ITEM_IDENTIFY_READ_FAILED"
        )
    if result.get("isUnidentified", False):
        return fail_item_preparation("使用知识卷轴后物品仍为未鉴定状态", "ITEM_STILL_UNIDENTIFIED")

    print("[准备] 物品鉴定完成")
    return result

def main(argv=None):
    global is_running
    parser = argparse.ArgumentParser(description="流放助手装备制作自动化脚本")
    parser.add_argument("--config", required=True, help="结构化 JSON 运行配置文件路径")
    args = parser.parse_args(argv)

    print("=" * 60)
    print("[启动] Python脚本开始执行")
    print("=" * 60)
    if mouse is None or keyboard is None:
        print("[错误] pynput模块导入失败，请安装 pynput")
        return 1
    if pyperclip is None:
        print("[错误] pyperclip模块导入失败，请安装 pyperclip")
        return 1

    with open(args.config, "r", encoding="utf-8") as handle:
        config = json.load(handle)
    apply_runtime_config(config)

    def _on_parent_exit(_reason=None):
        global is_running
        is_running = False
        release_all_keys()

    watchdog = ParentWatchdog(on_exit=_on_parent_exit, watch_parent_pid=True, watch_stdin=False).start()
    try:
        sys.stdout.flush()
        sys.stderr.flush()
        print("[启动] 准备调用start_crafting()函数...")
        start_crafting()
        if fatal_error_reason:
            return 2
        print("[系统] start_crafting()函数执行结束")
        return 0
    except KeyboardInterrupt:
        print("\n[停止] 收到中断信号，正在退出...")
        is_running = False
        return 0
    except Exception as e:
        print(f"\n[错误] 脚本执行出错: {type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()
        return 1
    finally:
        if not globals().get("_speed_profile_summary_emitted"):
            adaptive_ctrl = globals().get("_adaptive_hover_controller")
            if adaptive_ctrl is not None:
                summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="crafting")
                if summary:
                    globals()["_speed_profile_summary_emitted"] = True
                    print("EVENT " + json.dumps({
                        "event": "automation-speed-profile-summary",
                        "mode": "items",
                        "speedProfileSummary": summary,
                    }, ensure_ascii=False), flush=True)
        _stop_pynput_stop_hotkey()
        watchdog.stop()
        release_shift_if_held()


if __name__ == "__main__":
    raise SystemExit(main())
