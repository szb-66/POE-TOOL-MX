#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# Purpose: 自动化批量洗图流程，读取结构化 JSON 配置驱动鼠标键盘、读取解析结果、按配置匹配并存仓。
# Inputs: --config <json-file> 结构化运行配置；外部解析管道或结果文件。
# Outputs: 统计信息与结构化 EVENT 行输出；控制鼠标键盘完成洗图、存仓。

import argparse
import json
import os
from pathlib import Path
import re
import signal
import sys
import time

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
    Win32SrcCopyCapturer,
    check_clipboard_changed,
    copied_item_header,
    currency_expected_label as _common_currency_expected_label,
    currency_identity_matches as _common_currency_identity_matches,
    detected_item_name,
    enable_per_monitor_dpi_awareness,
    ensure_utf8_stdio,
    evaluate_currency_identity_via_pipe,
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

# 全局变量
is_running = False
error_sound_played = False


def play_success_sound():
    play_windows_beep("ok")


def play_error_sound():
    global error_sound_played
    if error_sound_played:
        return
    error_sound_played = True
    play_windows_beep("error")


# Windows API 鼠标与剪贴板控制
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


# 延迟与固定时序配置（由 apply_runtime_config 注入）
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
STASH_SETTLE_SECONDS = 0.01

POST_CURRENCY_SETTLE_MIN_SECONDS = 0.08
POST_CURRENCY_SETTLE_MAX_SECONDS = 0.20
INTL_POST_CURRENCY_SETTLE_MIN_SECONDS = 0.11
INTL_POST_CURRENCY_SETTLE_MAX_SECONDS = 0.32
POST_CURRENCY_SETTLE_STEP_SECONDS = 0.03
SCOUR_FRAME_DISPATCH_RESERVE_SECONDS = 0.025
SCOUR_MIN_POST_CLICK_SETTLE_SECONDS = 0.035
ACTION_RETRY_BACKOFF_SECONDS = 0.12
MAP_APPLY_MOVE_MAX_ATTEMPTS = 3
_post_currency_settle_seconds = None
# 自动模式单帧边界保护底线（60Hz 单帧 ~16.7ms，4K 场景偶发 20~33ms 帧抖动）：
# 防止悬停/按键保持/点击释放后移鼠压穿单帧边界导致点击延迟结算、通货粘在光标或 Ctrl+C 丢键。
MAP_AUTO_MIN_MOVE_DELAY_MS = 22.0
MAP_AUTO_DEFAULT_START_MOVE_DELAY_MS = 28.0
MAP_AUTO_MIN_MODIFIER_SETTLE_SECONDS = 0.018
MAP_AUTO_MIN_KEY_HOLD_SECONDS = 0.018
MAP_AUTO_MIN_BUTTON_HOLD_SECONDS = 0.018
MAP_AUTO_MIN_CLICK_RELEASE_SETTLE_SECONDS = 0.018
# 右键拾取通货一旦在 4K 帧抖动中被吞，后续左键会以空光标直接把地图拾起到鼠标上；
# 为右键保持/释放结算设置略高于单帧的保护底线（可覆盖至 ~41fps），兼顾流畅度与不漏拾。
MAP_AUTO_MIN_RIGHT_CLICK_HOLD_SECONDS = 0.024
MAP_AUTO_MIN_RIGHT_CLICK_SETTLE_SECONDS = 0.022
MAP_AUTO_MIN_KEY_RELEASE_SETTLE_SECONDS = 0.012
FILE_SYNC_POLL_INTERVAL_SECONDS = 0.01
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
conditional_currency_preflight_issues = {}
last_currency_error = None
fatal_error_reason = None
manual_stopped = False
foreground_failure_emitted = False
crafting_operation_session_id = f"map-{os.getpid()}-{time.time_ns()}"
stash_tab_selection = {"enabled": False}
stash_tab_selector_path = resolve_sibling_script(__file__, "stash_tab_selector.py")
grid_config = {"rows": 5, "cols": 12, "startX": 0, "startY": 0, "offsetX": 0, "offsetY": 0, "emptySlotThreshold": 5}
map_config = {}
recovery_config = {}
current_recovery_checkpoint = None

# 创建控制器
mouse_controller = mouse.Controller() if mouse is not None else None
keyboard_controller = keyboard.Controller() if keyboard is not None else None
current_currency_type = None
is_shift_held = False
_cursor_currency_uncertain = False


def apply_runtime_config(config):
    """根据结构化 JSON 配置初始化洗图运行参数。"""
    global server_id, item_language, dpi_scale_factor, item_info_file, item_info_result_file
    global automation_timing_mode, _timing_environment_key, _adaptive_hover_controller
    global mouse_move_delay, MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS
    global RELEASE_SETTLE_SECONDS, CLIPBOARD_RESPONSE_MIN_SECONDS, STASH_SETTLE_SECONDS
    global stop_shortcut, pynput_stop_shortcut
    global currency_positions, required_currency_types, localization_snapshot, python_rules, currency_expected_names
    global stash_tab_selection, grid_config, map_config, recovery_config

    cfg = config if isinstance(config, dict) else {}
    server_id = str(cfg.get("serverId") or "cn")
    item_language = str(cfg.get("language") or "zh-CN")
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
    STASH_SETTLE_SECONDS = float(fixed.get("stashSettleMs", 10)) / 1000.0
    if automation_timing_mode == "auto":
        _adaptive_hover_controller = AdaptiveHoverController(
            operation_delay_ms=op_delay_ms,
            clipboard_confirm_ms=cb_confirm_ms,
            adaptive_profile=adaptive_profile,
            min_move_delay_ms=MAP_AUTO_MIN_MOVE_DELAY_MS,
            default_start_move_delay_ms=MAP_AUTO_DEFAULT_START_MOVE_DELAY_MS,
            conservative_physical=True,
        )
    else:
        _adaptive_hover_controller = None

    shortcuts = cfg.get("shortcuts") or {}
    stop_shortcut = str(shortcuts.get("stop") or "F4")
    pynput_stop_shortcut = str(shortcuts.get("pynputStop") or "<f4>")

    positions = cfg.get("positions") or {}
    currency_positions = dict(positions.get("currencies") or {})
    required_currency_types = list(cfg.get("requiredCurrencyTypes") or [])
    currency_expected_names = dict(cfg.get("currencyExpectedNames") or {})
    localization_snapshot = dict(cfg.get("localizationSnapshot") or {})
    raw_py_rules = cfg.get("pythonRules") or (
        localization_snapshot.get("pythonRules") if isinstance(localization_snapshot, dict) else None
    )
    python_rules = dict(raw_py_rules) if isinstance(raw_py_rules, dict) else {}
    stash_tab_selection = dict(cfg.get("stashTabSelection") or {"enabled": False})

    grid_config = dict(cfg.get("gridConfig") or {"rows": 5, "cols": 12, "startX": 0, "startY": 0, "offsetX": 0, "offsetY": 0, "emptySlotThreshold": 5})
    map_config = dict(cfg.get("mapConfig") or {})
    recovery_config = dict(cfg.get("recoveryConfig") or {})
    conditional_currency_preflight_issues.clear()


def _is_conditional_map_currency(currency):
    """混沌石模式下，重铸石仅用于预处理魔法（蓝）图、点金石仅用于预处理普通（白）/魔法（蓝）图；
    常规洗稀有（黄）图仅消耗混沌石，这两项在启动预检时缺失或耗尽不应阻断启动。"""
    method = str((globals().get("map_config") or {}).get("method") or "")
    return method == "chaos" and currency in ("scouring", "alchemy")


def get_cursor_pos_windows_api():
    global use_windows_api
    try:
        if not use_windows_api:
            return None
        return get_cursor_pos()
    except Exception:
        use_windows_api = False
        return None


def set_cursor_pos_windows_api(x, y):
    global use_windows_api
    try:
        if not use_windows_api:
            return False
        return set_cursor_pos(int(x), int(y))
    except Exception:
        use_windows_api = False
        return False

def _map_auto_physical_timings(adaptive_ctrl):
    """返回自动模式下守住 60Hz 单帧边界的物理输入时序：(mod_settle, key_hold, btn_hold, click_rel, key_rel)。"""
    mod_settle, key_hold, btn_hold, rel_settle = adaptive_ctrl.physical_timing_seconds(
        MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
    )
    return (
        max(mod_settle, float(globals().get("MAP_AUTO_MIN_MODIFIER_SETTLE_SECONDS", 0.018))),
        max(key_hold, float(globals().get("MAP_AUTO_MIN_KEY_HOLD_SECONDS", 0.018))),
        max(btn_hold, float(globals().get("MAP_AUTO_MIN_BUTTON_HOLD_SECONDS", 0.018))),
        max(rel_settle, float(globals().get("MAP_AUTO_MIN_CLICK_RELEASE_SETTLE_SECONDS", 0.018))),
        max(rel_settle, float(globals().get("MAP_AUTO_MIN_KEY_RELEASE_SETTLE_SECONDS", 0.012))),
    )


def _is_sustained_user_mouse_move(x, y):
    """仅在全部移鼠重试耗尽且曾发生「SetCursorPos 返回成功但悬停后坐标偏离」时做 1 次瞬时落位复核：
    若立即 SetCursorPos 能落位到目标 5px 内，证明进程具备完整移鼠权限，系持续手动移鼠/外部抢鼠；
    否则为系统权限/UIPI/窗口裁剪拦截，归类 ITEM_MOVE_FAILED。"""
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
    globals()["_last_move_drift_after_set_ok"] = False
    try:
        if not require_game_foreground():
            return False
        x, y = int(x), int(y)

        def _perform_move(apply_force_hover):
            adaptive_ctrl = globals().get("_adaptive_hover_controller")
            hover_wait = adaptive_ctrl.move_delay_seconds() if adaptive_ctrl is not None else mouse_move_delay
            set_succeeded = False
            if use_windows_api:
                # 光标已在目标格（误差 <= 2px）且未要求强制刷新悬停时免除冗余移动与悬停空等，避免每步重复白等 mouse_move_delay。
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
            if use_windows_api:
                actual_pos = get_cursor_pos_windows_api()
                if actual_pos and (abs(actual_pos[0] - x) > 5 or abs(actual_pos[1] - y) > 5):
                    if set_succeeded:
                        globals()["_last_move_drift_after_set_ok"] = True
                    return False
            else:
                actual_pos_raw = mouse_controller.position
                actual_pos = (int(actual_pos_raw[0] * dpi_scale_factor), int(actual_pos_raw[1] * dpi_scale_factor))
                if abs(actual_pos[0] - x) > 10 or abs(actual_pos[1] - y) > 10:
                    return False
            globals()["_last_move_drift_after_set_ok"] = False
            return True

        if _perform_move(force_hover):
            return True
        # 启动瞬间手微动鼠标或窗口刚切前景导致瞬态偏离时，自动短退避并重试定位 1 次
        if not is_running or not require_game_foreground():
            return False
        time.sleep(0.02)
        if not is_running or not require_game_foreground():
            return False
        return _perform_move(True)
    except Exception:
        return False

def click_mouse(button="left"):
    if not require_game_foreground():
        return False
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    if adaptive_ctrl is not None:
        timing_fn = globals().get("_map_auto_physical_timings")
        if callable(timing_fn):
            _, _, btn_hold, rel_settle, _ = timing_fn(adaptive_ctrl)
        else:
            _, _, btn_hold, rel_settle = adaptive_ctrl.physical_timing_seconds(
                MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
            )
    else:
        btn_hold, rel_settle = BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
    if adaptive_ctrl is not None and button == "right":
        btn_hold = max(btn_hold, float(globals().get("MAP_AUTO_MIN_RIGHT_CLICK_HOLD_SECONDS", 0.024)))
        rel_settle = max(rel_settle, float(globals().get("MAP_AUTO_MIN_RIGHT_CLICK_SETTLE_SECONDS", 0.022)))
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

_DEFAULT_CLICK_MOUSE = click_mouse

def release_all_keys():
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
    global is_shift_held
    release_all_keys()
    is_shift_held = False
    time.sleep(RELEASE_SETTLE_SECONDS)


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
    """点击通货或目标格前确保无残留 Ctrl/Shift/Alt；正常无卡键零等待，仅异常卡键时释放并跨帧结算。"""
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


def record_currency_stack_size(currency, clipboard_text):
    if not currency:
        return None
    count = parse_currency_stack_size(clipboard_text)
    if count is not None:
        currency_remaining_counts[currency] = count
    return count

def verify_currency_available(currency, update_counts=True, retry_profile=False):
    """按需实时核验通货坐标下是否仍有可用目标通货；有剩余时同步刷新库存计数。"""
    if not currency or GetClipboardSequenceNumber is None:
        return {"available": True, "depleted": False, "uncertain": True}
    pos = currency_positions.get(currency)
    if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
        return {"available": True, "depleted": False, "uncertain": True}
    if retry_profile:
        try:
            moved = move_mouse(int(pos["x"]), int(pos["y"]), force_hover=True)
        except TypeError:
            moved = move_mouse(int(pos["x"]), int(pos["y"]))
    else:
        moved = move_mouse(int(pos["x"]), int(pos["y"]))
    if not moved:
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        sequence_before = GetClipboardSequenceNumber()
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    try:
        before_text = str(pyperclip.paste() or "")
    except Exception:
        before_text = ""
    _prev_probe = globals().get("_clipboard_copy_probe_mode", False)
    _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
    _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
    _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
    globals()["_clipboard_copy_probe_mode"] = True
    globals()["_clipboard_copy_expected_non_empty"] = False
    if retry_profile:
        globals()["_clipboard_copy_min_timeout_seconds"] = 0.24
        globals()["_clipboard_copy_had_retry"] = True
    globals()["_last_clipboard_failure_info"] = None
    try:
        clipboard_text = send_copy_command(sequence_before, before_text, allow_unchanged_text=True)
    finally:
        globals()["_clipboard_copy_probe_mode"] = _prev_probe
        globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
        globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
        globals()["_clipboard_copy_had_retry"] = _prev_had_retry
    if not is_running:
        return {"available": True, "depleted": False, "uncertain": True}
    if clipboard_text is None:
        return {"available": True, "depleted": False, "uncertain": True, "copyError": True}
    if not clipboard_text:
        fail_info = globals().get("_last_clipboard_failure_info")
        if isinstance(fail_info, dict) and fail_info.get("reason") == "clipboard-locked":
            return {"available": True, "depleted": False, "uncertain": True, "copyError": True}
        if update_counts:
            currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": False, "emptyCopy": True}
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            if update_counts:
                currency_remaining_counts[currency] = 0
            return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": False, "emptyCopy": True}
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    evaluator = globals().get("evaluate_currency_clipboard")
    if callable(evaluator):
        identity = evaluator(currency, clipboard_text)
        actual = identity.get("rawName") or detected_item_name(copied_item_header(clipboard_text))
        matched = bool(identity.get("matched"))
        remaining = identity.get("stackSize")
    else:
        actual = detected_item_name(copied_item_header(clipboard_text))
        matched = currency_identity_matches(currency, actual)
        remaining = None
    if not matched:
        if update_counts:
            currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0, "actual": actual, "clipboardAlive": True, "mismatched": True}
    if remaining is None:
        remaining = parse_currency_stack_size(clipboard_text)
    if remaining is not None:
        if update_counts:
            currency_remaining_counts[currency] = remaining
        if remaining <= 0:
            return {"available": False, "depleted": True, "remaining": 0, "clipboardAlive": True}
    return {"available": True, "depleted": False, "remaining": remaining, "clipboardAlive": True}

def ensure_currency_available(currency):
    """第一层拦截：仅在内存追踪库存归零时实时复核通货格，正常有库存时 O(1) 零开销放行。"""
    global last_currency_error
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
    if isinstance(status, dict) and status.get("depleted"):
        cname = CURRENCY_NAMES.get(currency, currency) if "CURRENCY_NAMES" in globals() else currency
        reason = f"{cname}已用完，已自动停止地图制作"
        last_currency_error = {"code": "CURRENCY_DEPLETED", "reason": reason, "currency": currency}
        emit_fn = globals().get("emit_crafting_operation")
        if callable(emit_fn):
            emit_fn("input", currency, "failed", "CURRENCY_DEPLETED", reason)
        print(f"  > [停止] {reason}")
        return False
    return True

def detect_depleted_currency(currencies, require_clipboard_liveness=False):
    """第二层兜底：当通货使用后物品无变化或连续复制失败时，核验涉及的通货格是否已耗尽。

    require_clipboard_liveness=True 用于目标格连续复制失败（not copied_any）场景：
    先在不修改库存的前提下探查候选通货；仅当存在明确剪贴板存活证据（至少一格读出有效文本，
    或明确读出 mismatched / remaining <= 0）时才确认空复制格为 CURRENCY_DEPLETED 并清零对应库存；
    若目标格与所有被探查通货格均为空复制/超时/异常，则视为全局复制链路故障，返回 None 且不污染库存。
    """
    global last_currency_error
    globals()["_last_depletion_probe_clipboard_alive"] = False
    verifier = globals().get("verify_currency_available")
    if not callable(verifier):
        return None

    def _emit_depleted(currency):
        global last_currency_error
        cname = CURRENCY_NAMES.get(currency, currency) if "CURRENCY_NAMES" in globals() else currency
        reason = f"{cname}已用完，已自动停止地图制作"
        last_currency_error = {"code": "CURRENCY_DEPLETED", "reason": reason, "currency": currency}
        emit_fn = globals().get("emit_crafting_operation")
        if callable(emit_fn):
            emit_fn("input", currency, "failed", "CURRENCY_DEPLETED", reason)
        print(f"  > [停止] {reason}")
        return {"error": reason, "errorCode": "CURRENCY_DEPLETED", "currency": currency}

    if not require_clipboard_liveness:
        for currency in currencies:
            if not currency:
                continue
            status = verifier(currency)
            if isinstance(status, dict) and status.get("depleted"):
                return _emit_depleted(currency)
        return None

    def _probe_readonly(currency):
        try:
            return verifier(currency, update_counts=False, retry_profile=True)
        except TypeError:
            try:
                return verifier(currency, update_counts=False)
            except TypeError:
                return verifier(currency)

    ordered_candidates = []
    for currency in currencies:
        if currency and currency not in ordered_candidates:
            ordered_candidates.append(currency)
    if not ordered_candidates:
        return None

    probed = set()
    clipboard_alive = False
    confirmed_depleted = []
    empty_depleted = []
    observed_remaining = {}

    for currency in ordered_candidates:
        if not is_running:
            return None
        probed.add(currency)
        status = _probe_readonly(currency)
        if not isinstance(status, dict) or status.get("uncertain"):
            continue
        if status.get("depleted"):
            if status.get("clipboardAlive") is True or status.get("mismatched"):
                clipboard_alive = True
                confirmed_depleted.append(currency)
                break
            empty_depleted.append(currency)
        else:
            clipboard_alive = True
            rem = status.get("remaining")
            if rem is not None:
                observed_remaining[currency] = rem

    if not is_running:
        return None

    # 若候选均为空复制且尚无剪贴板存活证据（如混沌模式仅 1 种候选通货），借用 1 个其他已定位且预计有库存的通货格做存活探针
    if not confirmed_depleted and empty_depleted and not clipboard_alive:
        positions = globals().get("currency_positions") or {}
        counts = globals().get("currency_remaining_counts") or {}
        conditional_issues = globals().get("conditional_currency_preflight_issues") or {}
        extra_pool = []
        for source in (
            globals().get("required_currency_types") or (),
            globals().get("verified_currency_types") or (),
            positions.keys(),
        ):
            for other in source:
                if not other or other in probed or other in extra_pool:
                    continue
                pos = positions.get(other)
                if not isinstance(pos, dict) or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
                    continue
                if counts.get(other) == 0 or other in conditional_issues:
                    continue
                extra_pool.append(other)

        for probe_currency in extra_pool:
            if not is_running:
                return None
            probed.add(probe_currency)
            probe_status = _probe_readonly(probe_currency)
            if not isinstance(probe_status, dict) or probe_status.get("uncertain"):
                continue
            if probe_status.get("clipboardAlive") is True or probe_status.get("mismatched") or not probe_status.get("depleted"):
                clipboard_alive = True
                rem = probe_status.get("remaining")
                if not probe_status.get("depleted") and rem is not None:
                    observed_remaining[probe_currency] = rem
            # 完成 1 次有效（非 uncertain）探针即停止，避免全局故障时逐格遍历拖慢停止
            break

    counts_map = globals().get("currency_remaining_counts")
    if isinstance(counts_map, dict):
        for cur, rem in observed_remaining.items():
            counts_map[cur] = rem

    globals()["_last_depletion_probe_clipboard_alive"] = bool(clipboard_alive)

    depleted_currency = None
    if confirmed_depleted:
        depleted_currency = confirmed_depleted[0]
    elif empty_depleted and clipboard_alive:
        depleted_currency = empty_depleted[0]

    if depleted_currency:
        if isinstance(counts_map, dict):
            counts_map[depleted_currency] = 0
        return _emit_depleted(depleted_currency)

    return None

def _quick_probe_currency_at_position(currency):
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
    probe_currency = next(
        (c for c in required_currency_types if not _is_conditional_map_currency(c)),
        required_currency_types[0] if required_currency_types else None
    )
    if probe_currency and _quick_probe_currency_at_position(probe_currency):
        print(f"[预检] 首通货 {CURRENCY_NAMES.get(probe_currency, probe_currency)} 已命中，跳过仓库页 OCR 切页")
        print("EVENT " + json.dumps({
            "event": "stash-tab-selection-succeeded", "mode": mode,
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
            "termination": "abnormal", "recovery": globals().get("current_recovery_checkpoint"),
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
        "targetName": response.get("targetName"), "scrollStep": response.get("scrollStep", 0)
    }, ensure_ascii=False), flush=True)
    return True


def emit_crafting_operation(phase, action, outcome, code="", summary=""):
    """Purpose: publish one sanitized map-operation event.
    Inputs: phase/action/outcome plus optional stable code and safe summary; values are stringified.
    Outputs: writes one flushed ``EVENT`` JSON line to stdout and returns ``None``.
    Edge cases: empty optional values remain empty; the renderer applies field-length limits.
    Errors: JSON serialization and stdout write failures propagate to the caller.
    """
    print("EVENT " + json.dumps({
        "event": "crafting-operation",
        "mode": "map",
        "sessionId": globals().get("crafting_operation_session_id", "map-test-session"),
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
    print("EVENT " + json.dumps({
        "event": "crafting-currency-used",
        "mode": "map",
        "currency": currency,
        "amount": 1
    }, ensure_ascii=False), flush=True)
    emit_crafting_operation(
        "input", currency, "dispatched",
        summary=f"已对当前格使用{CURRENCY_NAMES.get(currency, currency)}"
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
        "mode": "map",
        "termination": "abnormal",
        "recovery": globals().get("current_recovery_checkpoint"),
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
    preverified = set(verified_currency_types) if globals().get("stash_tab_selection", {}).get("enabled") else set()
    verified_currency_types.clear()
    verified_currency_types.update(preverified)
    if "conditional_currency_preflight_issues" in globals():
        conditional_currency_preflight_issues.clear()
    print(f"[预检] 开始验证固定通货: {required_currency_types}")
    if required_currency_types and GetClipboardSequenceNumber is None:
        return fail_currency_preflight(
            required_currency_types[0],
            "无法读取剪贴板序列号，已停止地图制作以避免误操作",
            failure_code="CLIPBOARD_UNAVAILABLE"
        )

    def _record_conditional_unavailable(currency, failure_code, reason, actual="未检测到物品", mark_depleted=False):
        issues_map = globals().get("conditional_currency_preflight_issues")
        if isinstance(issues_map, dict):
            issues_map[currency] = {
                "failureCode": failure_code,
                "actual": actual,
                "reason": reason,
            }
        verified_currency_types.discard(currency)
        if mark_depleted and "currency_remaining_counts" in globals():
            currency_remaining_counts[currency] = 0
        expected_name = CURRENCY_NAMES.get(currency, currency)
        print(f"[预检] 混沌石模式下{expected_name}暂不可用（{reason}），已跳过启动阻断，仅在遇到需要预处理的非稀有地图时校验")

    for currency in required_currency_types:
        if not is_running:
            return False
        expected = CURRENCY_NAMES.get(currency, currency)
        is_conditional = _is_conditional_map_currency(currency)
        if currency in verified_currency_types:
            print(f"[预检] {expected}已在快速探测中验证通过")
            continue
        pos = currency_positions.get(currency)
        if not pos or (int(pos.get("x", 0)) == 0 and int(pos.get("y", 0)) == 0):
            if is_conditional:
                _record_conditional_unavailable(
                    currency,
                    "CONFIGURATION_MISSING",
                    f"未配置{expected}坐标",
                    actual="未配置坐标",
                )
                continue
            return fail_currency_preflight(
                currency,
                f"未配置{expected}坐标，无法完成启动预检"
            )
        if not move_mouse(int(pos["x"]), int(pos["y"])):
            if not is_running:
                return False
            if is_conditional:
                _record_conditional_unavailable(
                    currency,
                    "CONFIGURATION_MISSING",
                    f"无法移动到{expected}坐标",
                )
                continue
            return fail_currency_preflight(
                currency,
                f"无法移动到{expected}坐标，已停止地图制作"
            )

        try:
            sequence_before = GetClipboardSequenceNumber()
        except Exception:
            return fail_currency_preflight(
                currency,
                f"无法读取{expected}复制前的剪贴板序列号，已停止地图制作",
                failure_code="CLIPBOARD_UNAVAILABLE"
            )
        try:
            before_text = str(pyperclip.paste() or "")
        except Exception:
            before_text = ""
        globals()["_last_clipboard_failure_info"] = None
        if is_conditional:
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
                # 刚切前景或首次悬停 tooltip 尚未弹出时，自动退避并 force_hover 补读 1 次，避免误判缺通货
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
                                f"无法读取{expected}复制前的剪贴板序列号，已停止地图制作",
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
            if is_conditional:
                _record_conditional_unavailable(
                    currency,
                    "CURRENCY_NOT_FOUND",
                    f"{expected}坐标下未检测到物品（可能已用完）",
                    mark_depleted=True,
                )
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
                f"无法读取{expected}复制后的剪贴板序列号，已停止地图制作",
                failure_code="CLIPBOARD_UNAVAILABLE"
            )
        if not is_running:
            return False
        if sequence_after == sequence_before:
            if is_conditional:
                _record_conditional_unavailable(
                    currency,
                    "CURRENCY_NOT_FOUND",
                    f"{expected}坐标下没有可复制物品（可能已用完）",
                    mark_depleted=True,
                )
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
            if is_conditional:
                _record_conditional_unavailable(
                    currency,
                    "CURRENCY_TYPE_MISMATCH",
                    f"通货位置错误：需要{currency_expected_label(currency)}，实际检测到{actual}",
                    actual=actual,
                )
                continue
            return fail_currency_preflight(
                currency,
                f"通货位置错误：需要{currency_expected_label(currency)}，实际检测到{actual}",
                actual,
                failure_code="CURRENCY_TYPE_MISMATCH"
            )
        verified_currency_types.add(currency)
        recorder = globals().get("record_currency_stack_size")
        remaining = recorder(currency, clipboard_text) if callable(recorder) else None
        if is_conditional and remaining is not None and remaining <= 0:
            _record_conditional_unavailable(
                currency,
                "CURRENCY_NOT_FOUND",
                f"{expected}库存为 0",
                mark_depleted=True,
            )
            continue
        if remaining is not None:
            print(f"[预检] {expected}验证通过（库存 {remaining}）")
        else:
            print(f"[预检] {expected}验证通过")

    if not is_running:
        return False
    print("EVENT " + json.dumps({
        "event": "currency-preflight-succeeded",
        "mode": "map",
        "currencies": [c for c in required_currency_types if c in verified_currency_types]
    }, ensure_ascii=False), flush=True)
    print("[预检] 固定通货全部验证通过，开始正式地图制作")
    return True

def require_game_foreground():
    global is_running, fatal_error_reason, foreground_failure_emitted
    if is_game_foreground():
        return True
    is_running = False
    fatal_error_reason = "游戏窗口运行中失去前台，地图洗练已安全停止"
    release_all_keys()
    if not foreground_failure_emitted:
        foreground_failure_emitted = True
        print("EVENT " + json.dumps({
            "event": "crafting-runtime-stopped", "mode": "map",
            "termination": "abnormal", "code": "GAME_NOT_FOREGROUND",
            "reason": fatal_error_reason, "recovery": globals().get("current_recovery_checkpoint")
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
    return False

def right_click_currency(currency):
    global last_currency_error
    currency_name = CURRENCY_NAMES.get(currency, currency)
    if currency not in verified_currency_types:
        return fail_currency_preflight(
            currency,
            f"{currency_name}未经过本次启动预检，已在点击前停止地图制作"
        )
    
    if currency not in currency_positions:
        print(f"[错误] 未配置通货坐标: {currency}")
        last_currency_error = {
            "code": "CONFIGURATION_MISSING",
            "reason": f"未配置{currency_name}坐标",
            "currency": currency,
        }
        return False
        
    pos = currency_positions[currency]
    if not move_mouse(int(pos['x']), int(pos['y'])):
        return False
        
    return click_mouse("right")

def current_post_currency_settle_seconds():
    """返回本次洗图会话的通货生效等待时长（单调不降，避免运行中节拍突然加快；国际服起跑与上限更稳健）。"""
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

def _clear_residual_currency_on_target(target_x, target_y):
    """在已校验的目标格上原位右键清理可能未消费的残留通货，防止随后在下一通货格上的右键把残留通货「取消」成空光标并拾起地图。

    对地图/裂隙石/契约蓝图/海图本身右键无任何消耗或副作用；若光标已偏离目标格，先安全归位，绝不对随机坐标发送右键。
    """
    if not globals().get("is_running"):
        return False
    fg_fn = globals().get("require_game_foreground")
    if callable(fg_fn) and not fg_fn():
        return False
    click_fn = globals().get("click_mouse")
    if not callable(click_fn):
        return True
    if click_fn is globals().get("_DEFAULT_CLICK_MOUSE") and globals().get("mouse_controller") is None:
        return True
    tx, ty = int(target_x), int(target_y)
    need_move = False
    if globals().get("use_windows_api"):
        get_pos_fn = globals().get("get_cursor_pos_windows_api")
        cur_pos = get_pos_fn() if callable(get_pos_fn) else None
        if cur_pos is None or abs(cur_pos[0] - tx) > 5 or abs(cur_pos[1] - ty) > 5:
            need_move = True
    if need_move:
        move_fn = globals().get("move_mouse")
        if callable(move_fn) and not move_fn(tx, ty):
            return False
    return bool(click_fn("right"))

_DEFAULT_CLEAR_RESIDUAL_CURRENCY_ON_TARGET = _clear_residual_currency_on_target

def apply_currency(currency_type, target_x, target_y, wait_after_apply=True):
    global last_currency_error
    last_currency_error = None
    currency_name = CURRENCY_NAMES.get(currency_type, currency_type)
    ensure_fn = globals().get("ensure_currency_available")
    if callable(ensure_fn) and not ensure_fn(currency_type):
        return False
    emit_crafting_operation("input", currency_type, "started", summary=f"准备使用{currency_name}")
    max_attempts = max(1, int(globals().get("MAP_APPLY_MOVE_MAX_ATTEMPTS", 3) or 1))
    retry_backoff = max(0.0, float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12) or 0.0))
    _time_mod = globals().get("time")
    try:
        guard_fn = globals().get("_ensure_modifiers_released_before_currency")
        if callable(guard_fn):
            guard_fn()
        elif globals().get("is_shift_held"):
            release_shift_if_held()
        if globals().get("_cursor_currency_uncertain"):
            clear_residual_fn = globals().get("_clear_residual_currency_on_target")
            if not (callable(clear_residual_fn) and clear_residual_fn(target_x, target_y)):
                emit_crafting_operation("input", currency_type, "failed", "CURRENCY_CURSOR_UNCERTAIN", f"{currency_name}未使用：未能安全清理残留光标状态")
                if globals().get("is_running") and not globals().get("fatal_error_reason") and not last_currency_error:
                    last_currency_error = {
                        "code": "CURRENCY_CURSOR_UNCERTAIN",
                        "reason": f"使用{currency_name}前未能安全清理残留光标状态，已停止避免误拾目标",
                        "currency": currency_type,
                    }
                return False
            globals()["_cursor_currency_uncertain"] = False
        picked = False
        for attempt in range(max_attempts):
            globals()["_last_move_drift_after_set_ok"] = False
            if right_click_currency(currency_type):
                picked = True
                break
            if not globals().get("is_running") or globals().get("fatal_error_reason") or last_currency_error:
                break
            if attempt + 1 < max_attempts:
                print(f"  > [重试] 未能移动到{currency_name}位置 ({attempt + 1}/{max_attempts})，短退避后重试")
                if _time_mod is not None and retry_backoff > 0:
                    _time_mod.sleep(retry_backoff)
                if not globals().get("is_running") or globals().get("fatal_error_reason"):
                    break
        if not picked:
            cur_pos = (globals().get("currency_positions") or {}).get(currency_type) or {}
            user_moved_pick = bool(
                cur_pos and _is_sustained_user_mouse_move(cur_pos.get("x", 0), cur_pos.get("y", 0))
            )
            pick_code = "USER_MOUSE_MOVED" if user_moved_pick else "CURRENCY_PICK_FAILED"
            emit_crafting_operation("input", currency_type, "failed", pick_code, f"未能取得{currency_name}")
            if globals().get("is_running") and not globals().get("fatal_error_reason") and not last_currency_error:
                last_currency_error = {
                    "code": pick_code,
                    "reason": (
                        f"检测到洗图过程中鼠标持续移动，未能移动到{currency_name}位置，已安全停止（如需继续请勿移动鼠标）"
                        if user_moved_pick
                        else f"未能移动到{currency_name}位置（请勿在洗图时移动鼠标，或检查窗口权限与坐标）"
                    ),
                    "currency": currency_type,
                }
            return False
        # 右键取通货已成功（通货已在光标上），若移往目标格因瞬态鼠标偏移失败，仅重试移往目标格，绝不重复右键通货以免取消挂载。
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
                print(f"  > [重试] 使用{currency_name}时未能移动到当前格 ({attempt + 1}/{max_attempts})，短退避后重试")
                if _time_mod is not None and retry_backoff > 0:
                    _time_mod.sleep(retry_backoff)
                if not globals().get("is_running") or globals().get("fatal_error_reason"):
                    break
        if not moved_to_target:
            globals()["_cursor_currency_uncertain"] = True
            user_moved_target = _is_sustained_user_mouse_move(target_x, target_y)
            move_code = "USER_MOUSE_MOVED" if user_moved_target else "ITEM_MOVE_FAILED"
            emit_crafting_operation("input", currency_type, "failed", move_code, "未能移动到当前格")
            if globals().get("is_running") and not globals().get("fatal_error_reason") and not last_currency_error:
                last_currency_error = {
                    "code": move_code,
                    "reason": (
                        f"检测到洗图过程中鼠标持续移动，使用{currency_name}时未能移动到当前目标格，已安全停止（如需继续请勿移动鼠标）"
                        if user_moved_target
                        else f"使用{currency_name}时未能移动到当前目标格（请勿在洗图时移动鼠标，或检查窗口权限）"
                    ),
                    "currency": currency_type,
                }
            return False
        if not click_mouse("left"):
            globals()["_cursor_currency_uncertain"] = True
            emit_crafting_operation("input", currency_type, "failed", "ITEM_CLICK_FAILED", f"{currency_name}目标点击失败")
            if globals().get("is_running") and not globals().get("fatal_error_reason") and not last_currency_error:
                last_currency_error = {
                    "code": "ITEM_CLICK_FAILED",
                    "reason": f"使用{currency_name}时目标点击失败",
                    "currency": currency_type,
                }
            return False
        globals()["_cursor_currency_uncertain"] = False
        record_currency_usage(currency_type)
        counts = globals().get("currency_remaining_counts")
        if isinstance(counts, dict) and counts.get(currency_type) is not None:
            counts[currency_type] = max(0, int(counts[currency_type]) - 1)
        if wait_after_apply:
            wait_fn = globals().get("wait_after_currency_apply")
            if wait_fn:
                wait_fn()
        return True
    except Exception as e:
        print(f"[错误] 应用通货失败: {e}")
        emit_crafting_operation("input", currency_type, "failed", "CURRENCY_APPLY_FAILED", f"使用{currency_name}时发生异常")
        if not globals().get("fatal_error_reason") and not last_currency_error:
            last_currency_error = {
                "code": "CURRENCY_APPLY_FAILED",
                "reason": f"使用{currency_name}时发生异常（{type(e).__name__}）",
                "currency": currency_type,
            }
        release_shift_if_held()
        return False

_DEFAULT_APPLY_CURRENCY = apply_currency

def send_copy_command(before_seq=None, before_text="", result_timeout=None, allow_unchanged_text=False):
    # 返回本次复制确认过的文本；False=超时未变化，None=复制指令执行失败。
    ctrl_pressed = False
    try:
        if not require_game_foreground():
            return None
        adaptive_ctrl = globals().get("_adaptive_hover_controller")
        if adaptive_ctrl is not None:
            timing_fn = globals().get("_map_auto_physical_timings")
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
            return None
        keyboard_controller.press('c')
        time.sleep(key_hold)
        keyboard_controller.release('c')
        time.sleep(rel_settle)
        keyboard_controller.release(Key.ctrl)
        ctrl_pressed = False
        time.sleep(rel_settle)
        if result_timeout is not None:
            return wait_for_clipboard_change(before_seq, before_text, result_timeout, allow_unchanged_text)
        return wait_for_clipboard_change(before_seq, before_text, CLIPBOARD_RESPONSE_MIN_SECONDS, allow_unchanged_text)
    except (TypeError, AttributeError, NameError):
        raise
    except Exception:
        return None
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
    failure_info = {}
    globals()["_last_clipboard_failure_info"] = failure_info
    if GetClipboardSequenceNumber is not None and before_seq is not None:
        if adaptive_ctrl is not None:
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
        try:
            clipboard_text = wait_for_clipboard_sequence_change(
                before_seq,
                before_text,
                pyperclip,
                get_seq_fn=GetClipboardSequenceNumber,
                timeout_seconds=dynamic_timeout,
                allow_unchanged_text=allow_unchanged_text,
                is_running_fn=lambda: is_running,
                is_foreground_fn=require_game_foreground,
                adaptive_controller=adaptive_ctrl,
                had_retry=had_retry,
                record_sample=not probe_mode,
                sleep_fn=time.sleep,
                clock_fn=time.monotonic,
                failure_info=failure_info,
            )
        except TypeError:
            clipboard_text = wait_for_clipboard_sequence_change(
                before_seq,
                before_text,
                pyperclip,
                get_seq_fn=GetClipboardSequenceNumber,
                timeout_seconds=dynamic_timeout,
                allow_unchanged_text=allow_unchanged_text,
                is_running_fn=lambda: is_running,
                is_foreground_fn=require_game_foreground,
                adaptive_controller=adaptive_ctrl,
                had_retry=had_retry,
                sleep_fn=time.sleep,
                clock_fn=time.monotonic,
            )
        if clipboard_text is None:
            if adaptive_ctrl is not None and expected_non_empty and not probe_mode and is_running:
                adaptive_ctrl.record_anomaly("clipboard-timeout")
            return False
        return clipboard_text
    time.sleep(max(0.0, effective_timeout))
    if not is_running:
        return False
    clipboard_text = clipboard_changed(before_seq, before_text, allow_unchanged_text)
    return clipboard_text if clipboard_text is not None else False

def read_clipboard_to_file(allow_unchanged_text=False, verify_freshness=False):
    global parse_request_sequence, pending_parse_request_id
    try:
        clipboard_text = capture_clipboard_text(allow_unchanged_text)
        if not clipboard_text: return False
        if verify_freshness and (clipboard_text == CLIPBOARD_TEXT_UNCHANGED or clipboard_text in seen_item_texts):
            print("[验证] 复制结果疑似过期（未变化或命中历史文本），退避复核")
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
        if clipboard_text == CLIPBOARD_TEXT_UNCHANGED: return "unchanged"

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
    except Exception:
        return False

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
    return send_copy_command(before_seq, before_text, allow_unchanged_text=allow_unchanged_text)

def wait_for_parse_result(request_id=None):
    expected_request_id = pending_parse_request_id if request_id is None else request_id
    if os.environ.get("POE_PARSE_TRANSPORT") == "pipe":
        response_queue = _ensure_pipe_reader()
        return wait_for_pipe_parse_result(
            response_queue,
            expected_request_id,
            lambda: is_running,
            timeout_seconds=10.0,
            timeout_error="等待超时",
        )

    parse_result_poll_interval_seconds = 0.02
    max_wait = 100
    wait_count = 0
        
    while is_running:
        if os.path.exists(item_info_result_file):
            try:
                with open(item_info_result_file, 'r', encoding='utf-8') as f:
                    content = f.read().strip()
                if not content:
                    time.sleep(parse_result_poll_interval_seconds)
                    wait_count += 1
                    if wait_count > max_wait:
                        return {"error": "等待超时，结果文件为空"}
                    continue
                result = json.loads(content)
                if expected_request_id is not None and result.get("requestId") != expected_request_id:
                    time.sleep(parse_result_poll_interval_seconds)
                    wait_count += 1
                    if wait_count > max_wait:
                        return {"error": "等待超时"}
                    continue
                return result
            except Exception:
                time.sleep(parse_result_poll_interval_seconds)
        
        time.sleep(parse_result_poll_interval_seconds)
        wait_count += 1
        if wait_count > max_wait:
            return {"error": "等待超时"}
    return {"error": "循环已停止"}

def get_slot_position(col, row):
    # 列优先遍历
    # col: 0-11, row: 0-4
    # 存在原始 region 时按浮点比例直接插值每格中心，消除整数步长跨 12 列的累积漂移
    cols = max(1, int(grid_config.get("cols", 12) or 12))
    rows = max(1, int(grid_config.get("rows", 5) or 5))
    region = grid_config.get("region")
    if isinstance(region, dict):
        try:
            left = float(region["left"])
            top = float(region["top"])
            right = float(region["right"])
            bottom = float(region["bottom"])
            if right > left and bottom > top:
                x = round(left + (col + 0.5) * (right - left) / cols)
                y = round(top + (row + 0.5) * (bottom - top) / rows)
                return int(x), int(y)
        except (KeyError, TypeError, ValueError):
            pass
    # 无 region 的存量旧配置无缝回退原 startPos + col * slotSize 计算
    x = grid_config['startX'] + col * grid_config['offsetX']
    y = grid_config['startY'] + row * grid_config['offsetY']
    return int(x), int(y)

def stash_item(x, y):
    # Ctrl+Click 存仓，并结合生效等待与一次迟到复核确认格子已清空
    ctrl_pressed = False
    try:
        settle_fn = globals().get("current_post_currency_settle_seconds")
        confirm_timeout = max(STASH_SETTLE_SECONDS, settle_fn() if settle_fn else 0.08)
        backoff_seconds = float(globals().get("STALE_COPY_BACKOFF_SECONDS", 0.2))
        for attempt in range(2):
            if not move_mouse(x, y):
                return False
            if not require_game_foreground():
                return False
            adaptive_ctrl = globals().get("_adaptive_hover_controller")
            if adaptive_ctrl is not None:
                timing_fn = globals().get("_map_auto_physical_timings")
                if callable(timing_fn):
                    mod_settle, _, _, _, key_rel = timing_fn(adaptive_ctrl)
                else:
                    mod_settle, _, _, key_rel = adaptive_ctrl.physical_timing_seconds(
                        MODIFIER_SETTLE_SECONDS, KEY_HOLD_SECONDS, BUTTON_HOLD_SECONDS, RELEASE_SETTLE_SECONDS
                    )
            else:
                mod_settle, key_rel = MODIFIER_SETTLE_SECONDS, RELEASE_SETTLE_SECONDS
            keyboard_controller.press(Key.ctrl)
            ctrl_pressed = True
            time.sleep(mod_settle)
            click_mouse("left")
            time.sleep(key_rel)
            keyboard_controller.release(Key.ctrl)
            ctrl_pressed = False
            time.sleep(key_rel)
            before_seq = GetClipboardSequenceNumber() if GetClipboardSequenceNumber is not None else None
            before_text = str(pyperclip.paste() or "")
            _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
            globals()["_clipboard_copy_expected_non_empty"] = False
            try:
                item_still_present = send_copy_command(before_seq, before_text, confirm_timeout, allow_unchanged_text=True)
            finally:
                globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
            if item_still_present is None:
                return False
            if not item_still_present:
                return True
            if not is_running:
                return False
            # 服务端延迟可能导致存仓刚生效，退避复核一次再决定是否重发 Ctrl+Click
            time.sleep(backoff_seconds)
            if not is_running:
                return False
            recheck_seq = GetClipboardSequenceNumber() if GetClipboardSequenceNumber is not None else None
            recheck_text = str(pyperclip.paste() or "")
            _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
            globals()["_clipboard_copy_expected_non_empty"] = False
            try:
                still_there = send_copy_command(recheck_seq, recheck_text, STASH_SETTLE_SECONDS, allow_unchanged_text=True)
            finally:
                globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
            if still_there is None:
                return False
            if not still_there:
                return True
            if attempt == 0:
                print("  > [重试] 存仓后该格仍有物品，重试 Ctrl+点击存仓")
        return False
    except Exception:
        return False
    finally:
        if ctrl_pressed:
            try:
                keyboard_controller.release(Key.ctrl)
            except Exception:
                pass


def update_map_stats(processed_count, qualified_count, blacklist_stats, whitelist_stats):
    # 管道模式下直接通过结构化事件推送统计，避免磁盘读/写/fsync/sleep 延迟
    try:
        if os.environ.get("POE_PARSE_TRANSPORT") == "pipe":
            print("EVENT " + json.dumps({
                "event": "map-stats-updated",
                "processed_count": processed_count,
                "qualified_count": qualified_count,
                "blacklist_stats": blacklist_stats.copy(),
                "whitelist_stats": whitelist_stats.copy()
            }, ensure_ascii=False), flush=True)
            return
        current_result = {}
        if os.path.exists(item_info_result_file):
            try:
                with open(item_info_result_file, 'r', encoding='utf-8') as f:
                    content = f.read().strip()
                    if content:
                        current_result = json.loads(content)
            except Exception:
                pass  # 如果读取失败，使用空字典
        
        # 更新统计信息
        current_result['processed_count'] = processed_count
        current_result['qualified_count'] = qualified_count
        current_result['blacklist_stats'] = blacklist_stats.copy()  # 复制字典
        current_result['whitelist_stats'] = whitelist_stats.copy()  # 复制字典
        
        # 写入文件并立即刷新，确保文件监听器能够捕获到变化
        json_str = json.dumps(current_result)
        with open(item_info_result_file, 'w', encoding='utf-8') as f:
            f.write(json_str)
            f.flush()  # 立即刷新到磁盘
            os.fsync(f.fileno())  # 确保数据写入磁盘
        # 额外的小延迟，确保文件系统完全同步
        time.sleep(FILE_SYNC_POLL_INTERVAL_SECONDS)
    except Exception as e:
        # 静默失败，不影响主流程
        pass

def rolling_target_label():
    return "契约蓝图" if map_config.get("targetKind") == "heist" else "航海海图" if map_config.get("targetKind") == "chart" else "地图"

def item_matches_rolling_target(item_data):
    category = str((item_data or {}).get("category") or (item_data or {}).get("itemClass") or "")
    if map_config.get("targetKind") == "heist":
        return category in ("契约", "蓝图", "契約", "契約書", "藍圖")
    if map_config.get("targetKind") == "chart":
        return category in ("海图", "海圖")
    if category not in ("异界地图", "地图", "裂隙之石", "異界地圖", "地圖", "裂痕石"):
        category = globals().get("localization_snapshot", {}).get("structureAliases", {}).get(category, category)
    return category in ("异界地图", "地图", "裂隙之石", "異界地圖", "地圖", "裂痕石", "Maps", "Maps (Low)", "Maps (Mid)", "Maps (Top)", "Maps (Uber)") and not (item_data or {}).get("isQuestItem")

def rolling_item_level_label(item_data):
    if ((item_data or {}).get("category") or (item_data or {}).get("itemClass")) in ("裂隙之石", "裂痕石"):
        return f"物品等级 {int((item_data or {}).get('level', 0))}"
    if map_config.get("targetKind") in ("chart", "heist"):
        return f"区域等级 {int((item_data or {}).get('areaLevel', 0))}"
    tier = (item_data or {}).get("itemTier")
    if isinstance(tier, int) and not isinstance(tier, bool) and tier > 0:
        return f"物品阶级 {tier}"
    return f"物品等级 {int((item_data or {}).get('level', 0))}"

def completed_map_result(qualified=False):
    return {
        "status": "completed-qualified" if qualified else "completed-unqualified",
        "qualified": bool(qualified)
    }

def failed_map_result(reason, code="MAP_PROCESSING_FAILED"):
    return {"status": "failed", "reason": reason, "code": code}

def fail_map_runtime(reason, code="MAP_PROCESSING_FAILED", configuration_issue_id=None):
    global is_running, fatal_error_reason, current_recovery_checkpoint
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    payload = {
        "event": "crafting-runtime-stopped",
        "mode": "map",
        "termination": "abnormal",
        "code": code,
        "failureCode": code,
        "reason": reason,
        "recovery": current_recovery_checkpoint
    }
    if configuration_issue_id:
        payload["configurationIssueId"] = str(configuration_issue_id)
    print("EVENT " + json.dumps(payload, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return False

def _resolve_hover_excursion_pos(x, y, currencies_to_verify=None):
    """寻找一个远离当前目标格（>40px）的已配置通货格坐标，用于无点击跨面板移出再移回以强制触发 MouseLeave->MouseEnter。"""
    positions = globals().get("currency_positions")
    if not isinstance(positions, dict) or not positions:
        return None
    tx, ty = int(x), int(y)
    ordered = []
    for source in (
        currencies_to_verify or (),
        globals().get("required_currency_types") or (),
        positions.keys(),
    ):
        for cur in source:
            if cur and cur not in ordered:
                ordered.append(cur)
    for cur in ordered:
        pos = positions.get(cur)
        if not isinstance(pos, dict):
            continue
        cx, cy = int(pos.get("x", 0)), int(pos.get("y", 0))
        if cx == 0 and cy == 0:
            continue
        if abs(cx - tx) > 40 or abs(cy - ty) > 40:
            return (cx, cy)
    return None

def clear_stuck_currency_cursor(x, y, excursion_currencies=None, hold_seconds=0.036, post_click_min_settle=0.045):
    """在已校验的目标格上发送跨帧右键取消可能残留的光标通货，并通过无点击跨面板移出触发真实 MouseLeave->MouseEnter。

    仅在刚对已确认目标（地图/裂隙石/契约蓝图）使用过通货且连续复制无响应时调用；
    对这些目标物品本身右键无任何消耗或副作用，若有通货粘在光标上则会立即取消挂载。
    """
    if not is_running or not require_game_foreground():
        return False
    click_fn = globals().get("click_mouse")
    if not callable(click_fn):
        return False
    release_fn = globals().get("release_all_keys")
    if callable(release_fn):
        stuck_fn = globals().get("_has_stuck_modifier_keys")
        was_stuck = bool(stuck_fn()) if callable(stuck_fn) else False
        release_fn()
        if was_stuck:
            time.sleep(0.022)
    if not move_mouse(x, y):
        return False
    print("  > [恢复] 连续复制无响应，尝试右键取消可能残留的光标通货并跨格刷新悬停")
    _prev_recovery_hold = globals().get("_recovery_click_min_hold_seconds")
    globals()["_recovery_click_min_hold_seconds"] = max(0.036, float(hold_seconds or 0.036))
    try:
        clicked = click_fn("right")
    finally:
        globals()["_recovery_click_min_hold_seconds"] = _prev_recovery_hold
    if not clicked:
        return False
    settle = float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.01)
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    hover_wait = (
        adaptive_ctrl.move_delay_seconds()
        if adaptive_ctrl is not None
        else float(globals().get("mouse_move_delay", 0.04) or 0.0)
    )
    min_settle = max(0.045, float(post_click_min_settle or 0.045))
    time.sleep(max(min_settle, settle, min(float(hover_wait or 0.0), 0.08)))
    if not is_running or not require_game_foreground():
        return False
    excursion_resolver = globals().get("_resolve_hover_excursion_pos")
    excursion_pos = excursion_resolver(x, y, excursion_currencies) if callable(excursion_resolver) else None
    if excursion_pos is not None:
        # 仅移至远处已校验通货格而不点击，让 PoE 收到真实 MouseLeave；随后 read_and_parse(x, y, force_hover=True) 再完整移回触发 MouseEnter。
        move_mouse(excursion_pos[0], excursion_pos[1])
    return True

def _resolve_target_slot_capture_rect(x, y):
    """基于当前 grid_config 计算目标格 1x1 物理截图矩形；网格尺寸未知或越界时返回 None（安全拒判）。"""
    cfg = globals().get("grid_config")
    if not isinstance(cfg, dict):
        return None
    slot_w = 0.0
    slot_h = 0.0
    region = cfg.get("region")
    cols = max(1, int(cfg.get("cols", 12) or 12))
    rows = max(1, int(cfg.get("rows", 5) or 5))
    if isinstance(region, dict):
        try:
            left = float(region["left"])
            top = float(region["top"])
            right = float(region["right"])
            bottom = float(region["bottom"])
            if right > left and bottom > top:
                slot_w = (right - left) / cols
                slot_h = (bottom - top) / rows
        except (KeyError, TypeError, ValueError):
            slot_w = 0.0
            slot_h = 0.0
    if slot_w <= 0.0 or slot_h <= 0.0:
        try:
            slot_w = abs(float(cfg.get("offsetX", 0) or 0))
            slot_h = abs(float(cfg.get("offsetY", 0) or 0))
        except (TypeError, ValueError):
            slot_w = 0.0
            slot_h = 0.0
    if not (24.0 <= slot_w <= 220.0 and 24.0 <= slot_h <= 220.0):
        return None
    w = max(24, int(round(slot_w * 0.92)))
    h = max(24, int(round(slot_h * 0.92)))
    return {
        "left": int(x) - (w // 2),
        "top": int(y) - (h // 2),
        "width": w,
        "height": h,
    }

def _capture_slot_bgra(rect):
    """使用纯 SRCCOPY（不含 CAPTUREBLT，无光标闪烁）抓取单格 BGRA 像素；仅在兜底自愈分支调用。"""
    if sys.platform != "win32" or not isinstance(rect, dict):
        return None
    capturer_cls = globals().get("Win32SrcCopyCapturer")
    if capturer_cls is None:
        return None
    try:
        with capturer_cls() as cap:
            shot = cap.grab(rect)
            return bytes(shot.bgra), int(shot.width), int(shot.height)
    except Exception:
        return None

def _analyze_picked_up_slot_pair(away_bgra, hover_bgra, width, height):
    """严格五重差分判据：确认「光标移离时目标格为空暗槽、移回时四角亮起 PoE 放置绿框且中心重新出现跟随图标」。

    仅当五项条件同时成立时返回 confirmed=True；任何静止物品、未拾起、关闭背包或画面卡死均严格拒判。
    """
    w = int(width)
    h = int(height)
    expected_len = w * h * 4
    if w < 16 or h < 16 or len(away_bgra) < expected_len or len(hover_bgra) < expected_len:
        return {"confirmed": False, "reason": "invalid-buffer"}
    cx = (w - 1) * 0.5
    cy = (h - 1) * 0.5
    stride = 2 if (w >= 40 and h >= 40) else 1
    ring_total = 0
    away_green = 0
    hover_green = 0
    core_total = 0
    away_lum_sum = 0.0
    hover_lum_sum = 0.0
    core_diff_sum = 0.0
    for py in range(0, h, stride):
        ny = abs(py - cy) / max(1.0, cy)
        row_off = py * w * 4
        for px in range(0, w, stride):
            nx = abs(px - cx) / max(1.0, cx)
            d = nx if nx >= ny else ny
            idx = row_off + px * 4
            ab, ag, ar = away_bgra[idx], away_bgra[idx + 1], away_bgra[idx + 2]
            hb, hg, hr = hover_bgra[idx], hover_bgra[idx + 1], hover_bgra[idx + 2]
            if 0.58 <= d <= 0.96:
                ring_total += 1
                if ag >= 28 and (ag - (ar if ar >= ab else ab)) >= 6:
                    away_green += 1
                if hg >= 28 and (hg - (hr if hr >= hb else hb)) >= 6:
                    hover_green += 1
            elif d <= 0.52:
                core_total += 1
                away_lum_sum += 0.299 * ar + 0.587 * ag + 0.114 * ab
                hover_lum_sum += 0.299 * hr + 0.587 * hg + 0.114 * hb
                core_diff_sum += (abs(hr - ar) + abs(hg - ag) + abs(hb - ab)) / 3.0
    if ring_total <= 0 or core_total <= 0:
        return {"confirmed": False, "reason": "empty-region"}
    away_green_ratio = away_green / float(ring_total)
    hover_green_ratio = hover_green / float(ring_total)
    green_delta = hover_green_ratio - away_green_ratio
    away_core_lum = away_lum_sum / float(core_total)
    hover_core_lum = hover_lum_sum / float(core_total)
    core_lum_delta = hover_core_lum - away_core_lum
    core_mean_abs_diff = core_diff_sum / float(core_total)
    confirmed = bool(
        away_green_ratio <= 0.06
        and hover_green_ratio >= 0.12
        and green_delta >= 0.10
        and away_core_lum <= 34.0
        and core_mean_abs_diff >= 12.0
        and core_lum_delta >= 10.0
    )
    return {
        "confirmed": confirmed,
        "awayGreenRatio": round(away_green_ratio, 4),
        "hoverGreenRatio": round(hover_green_ratio, 4),
        "greenDelta": round(green_delta, 4),
        "awayCoreLum": round(away_core_lum, 2),
        "hoverCoreLum": round(hover_core_lum, 2),
        "coreLumDelta": round(core_lum_delta, 2),
        "coreMeanAbsDiff": round(core_mean_abs_diff, 2),
    }

def recover_picked_up_rolling_target(x, y, excursion_currencies=None):
    """兜底自愈：仅在全部常规读取、2 次右键清通货与通货格探活均无响应后，通过双帧差分严格证实目标被拾起到鼠标上，
    方才在目标原位执行 1 次跨帧左键安全放回；任何不确定场景一律返回 False（绝不盲目左键）。
    """
    if not globals().get("is_running") or globals().get("fatal_error_reason"):
        return False
    fg_fn = globals().get("require_game_foreground")
    if callable(fg_fn) and not fg_fn():
        return False
    rect_resolver = globals().get("_resolve_target_slot_capture_rect")
    rect = rect_resolver(x, y) if callable(rect_resolver) else None
    if not isinstance(rect, dict):
        return False
    excursion_resolver = globals().get("_resolve_hover_excursion_pos")
    excursion_pos = excursion_resolver(x, y, excursion_currencies) if callable(excursion_resolver) else None
    if excursion_pos is None:
        return False
    capture_fn = globals().get("_capture_slot_bgra")
    if not callable(capture_fn):
        return False
    tx, ty = int(x), int(y)
    # 1. 先移离到远处通货格抓空槽参考帧（此时若目标粘在鼠标上，目标格为空暗槽且无绿框）
    if not move_mouse(excursion_pos[0], excursion_pos[1]):
        return False
    time.sleep(0.055)
    if not globals().get("is_running") or (callable(fg_fn) and not fg_fn()):
        return False
    if globals().get("use_windows_api"):
        get_pos_fn = globals().get("get_cursor_pos_windows_api")
        away_pos = get_pos_fn() if callable(get_pos_fn) else None
        if away_pos is None or (abs(away_pos[0] - tx) <= 30 and abs(away_pos[1] - ty) <= 30):
            return False
    away_snap = capture_fn(rect)
    if not away_snap:
        return False
    away_bgra, away_w, away_h = away_snap
    # 2. 移回目标格原位抓悬停帧（若目标粘在鼠标上，目标格亮起放置绿框且中心出现跟随图标）
    try:
        moved_back = move_mouse(tx, ty, force_hover=True)
    except TypeError:
        moved_back = move_mouse(tx, ty)
    if not moved_back:
        return False
    time.sleep(0.065)
    if not globals().get("is_running") or (callable(fg_fn) and not fg_fn()):
        return False
    if globals().get("use_windows_api"):
        get_pos_fn = globals().get("get_cursor_pos_windows_api")
        back_pos = get_pos_fn() if callable(get_pos_fn) else None
        if back_pos is None or abs(back_pos[0] - tx) > 5 or abs(back_pos[1] - ty) > 5:
            return False
    hover_snap = capture_fn(rect)
    if not hover_snap:
        return False
    hover_bgra, hover_w, hover_h = hover_snap
    if hover_w != away_w or hover_h != away_h:
        return False
    analyzer = globals().get("_analyze_picked_up_slot_pair")
    analysis = analyzer(away_bgra, hover_bgra, hover_w, hover_h) if callable(analyzer) else {"confirmed": False}
    if not (isinstance(analysis, dict) and analysis.get("confirmed")):
        return False
    # 3. 临点击前再次确认无残留修饰键、游戏仍在前景且光标仍在目标格 5px 内，执行 1 次跨帧左键放回原格
    guard_fn = globals().get("_ensure_modifiers_released_before_currency")
    if callable(guard_fn):
        guard_fn()
    if not globals().get("is_running") or (callable(fg_fn) and not fg_fn()):
        return False
    if globals().get("use_windows_api"):
        get_pos_fn = globals().get("get_cursor_pos_windows_api")
        click_pos = get_pos_fn() if callable(get_pos_fn) else None
        if click_pos is None or abs(click_pos[0] - tx) > 5 or abs(click_pos[1] - ty) > 5:
            return False
    click_fn = globals().get("click_mouse")
    if not callable(click_fn):
        return False
    print(
        f"  > [恢复] 检测到当前{rolling_target_label()}被拾起到鼠标光标上"
        f"（空槽绿框={analysis.get('awayGreenRatio')}->{analysis.get('hoverGreenRatio')}，"
        f"中心亮度={analysis.get('awayCoreLum')}->{analysis.get('hoverCoreLum')}），原位左键安全放回"
    )
    op_logger = globals().get("emit_crafting_operation")
    if callable(op_logger):
        op_logger("recovery", "place-back-target", "started", summary=f"检测到当前{rolling_target_label()}粘在鼠标上，尝试原位放回")
    _prev_recovery_hold = globals().get("_recovery_click_min_hold_seconds")
    globals()["_recovery_click_min_hold_seconds"] = 0.045
    try:
        placed = bool(click_fn("left"))
    finally:
        globals()["_recovery_click_min_hold_seconds"] = _prev_recovery_hold
    if not placed:
        return False
    time.sleep(0.080)
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    if adaptive_ctrl is not None:
        adaptive_ctrl.record_anomaly("map-picked-up-recovered")
    return True

def read_current_rolling_target(x, y, attempts=4, allow_unchanged_text=False, empty_on_copy_failure=False, verify_freshness=None, currencies_to_verify=None):
    operation_logger = globals().get("emit_crafting_operation")
    if operation_logger:
        operation_logger("confirmation", "read-current-item", "started", summary=f"开始读取当前{rolling_target_label()}")
    if verify_freshness is None:
        verify_freshness = not allow_unchanged_text
    last_error = "无法读取当前目标"
    last_error_code = ""
    copied_any = False
    saw_unchanged = False
    last_dispatched = False
    last_copy_failed = False
    last_target_mismatch = False
    saw_copy_failure = False
    saw_target_mismatch = False
    cursor_cleared_once = False
    mismatch_excursion_done = False
    saw_clipboard_locked = False
    last_copy_failure_reason = ""
    for attempt in range(attempts):
        if not is_running:
            break
        retry_force_hover = attempt > 0 and (last_copy_failed or last_target_mismatch)
        retry_timeout = None
        if retry_force_hover and not empty_on_copy_failure:
            if attempt == 1:
                retry_backoff = 0.08
                retry_timeout = 0.26
            elif attempt == 2:
                retry_backoff = 0.16
                retry_timeout = 0.42
            else:
                retry_backoff = 0.26
                retry_timeout = 0.60
            _time_mod = globals().get("time")
            if _time_mod is not None and retry_backoff > 0:
                _time_mod.sleep(retry_backoff)
                if not is_running:
                    break
            if last_target_mismatch or last_copy_failure_reason in ("", "sequence-unchanged"):
                release_fn = globals().get("release_all_keys")
                if callable(release_fn):
                    release_fn()
            if (
                attempt >= 2
                and last_copy_failed
                and currencies_to_verify
                and not copied_any
                and not cursor_cleared_once
                and last_copy_failure_reason in ("", "sequence-unchanged")
            ):
                cursor_cleared_once = True
                clear_fn = globals().get("clear_stuck_currency_cursor")
                if callable(clear_fn):
                    try:
                        clear_fn(x, y, excursion_currencies=currencies_to_verify)
                    except TypeError:
                        clear_fn(x, y)
                    if not is_running:
                        break
            elif (
                attempt >= 2
                and last_target_mismatch
                and not mismatch_excursion_done
            ):
                # 连续读到错类（如通货格悬停 tooltip 残留）时，无点击移出至远处通货格再配合紧随其后的
                # force_hover=True 回位强制触发 MouseLeave->MouseEnter，绝不右键点击。
                mismatch_excursion_done = True
                excursion_resolver = globals().get("_resolve_hover_excursion_pos")
                excursion_pos = (
                    excursion_resolver(x, y, currencies_to_verify=currencies_to_verify)
                    if callable(excursion_resolver)
                    else None
                )
                if excursion_pos is not None:
                    move_mouse(excursion_pos[0], excursion_pos[1])
                    if not is_running:
                        break
        # 同文本重发仅用于解析分发后的补发；复制未取得新文本时不得接受旧 tooltip。
        _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
        _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
        _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
        globals()["_clipboard_copy_expected_non_empty"] = not bool(empty_on_copy_failure)
        globals()["_clipboard_copy_had_retry"] = bool(attempt > 0)
        globals()["_last_clipboard_failure_info"] = None
        if retry_timeout is not None:
            globals()["_clipboard_copy_min_timeout_seconds"] = retry_timeout
        try:
            allow_unchanged = allow_unchanged_text or (attempt > 0 and last_dispatched)
            if retry_force_hover:
                try:
                    request_id = read_and_parse(
                        x, y,
                        allow_unchanged_text=allow_unchanged,
                        verify_freshness=verify_freshness,
                        force_hover=True,
                    )
                except TypeError:
                    request_id = read_and_parse(
                        x, y,
                        allow_unchanged_text=allow_unchanged,
                        verify_freshness=verify_freshness,
                    )
            else:
                request_id = read_and_parse(
                    x, y,
                    allow_unchanged_text=allow_unchanged,
                    verify_freshness=verify_freshness,
                )
        finally:
            globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
            globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
            globals()["_clipboard_copy_had_retry"] = _prev_had_retry
        if request_id == "unchanged":
            globals()["_cursor_currency_uncertain"] = False
            last_dispatched = False
            last_copy_failed = False
            if last_target_mismatch and not empty_on_copy_failure:
                last_error = f"解析类别不是当前目标 {rolling_target_label()}"
                last_error_code = ""
            else:
                last_target_mismatch = False
                saw_unchanged = True
                last_error = "剪贴板文本未变化"
                last_error_code = ""
        elif request_id:
            globals()["_cursor_currency_uncertain"] = False
            copied_any = True
            last_dispatched = True
            last_copy_failed = False
            result = wait_for_parse_result(request_id)
            if not isinstance(result, dict):
                result = {"error": "无效解析结果"}
            last_error_code = str(result.get("errorCode") or "")
            if result.get("error") and last_error_code.startswith("LOCALIZATION_"):
                last_target_mismatch = False
                last_error = f"当前{rolling_target_label()}汉化解析失败：{result.get('error')}"
                break
            if not result.get("error") and item_matches_rolling_target(result):
                if (saw_copy_failure or saw_target_mismatch) and currencies_to_verify:
                    bump = globals().get("record_stale_copy_recheck_update")
                    if callable(bump):
                        try:
                            bump(notify_hover_anomaly=False)
                        except TypeError:
                            bump()
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}读取并解析成功")
                return result
            if empty_on_copy_failure and not result.get("error") and map_config.get("targetKind") == "heist" and result.get("category") and not item_matches_rolling_target(result):
                return {"skip": True, "category": result.get("category")}
            if result.get("isLegendary"):
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary="当前目标为传奇物品")
                return result
            if not result.get("error") and not empty_on_copy_failure:
                last_target_mismatch = True
                saw_target_mismatch = True
                last_dispatched = False
            else:
                last_target_mismatch = False
            last_error = result.get("error") or f"解析类别不是当前目标 {rolling_target_label()}"
        else:
            last_dispatched = False
            last_copy_failed = True
            last_target_mismatch = False
            saw_copy_failure = True
            fail_info = globals().get("_last_clipboard_failure_info")
            current_fail_reason = str(fail_info.get("reason") or "") if isinstance(fail_info, dict) else ""
            last_copy_failure_reason = current_fail_reason
            if current_fail_reason == "clipboard-locked":
                saw_clipboard_locked = True
            last_error = fatal_error_reason or "复制当前目标失败"
            last_error_code = ""
        if attempt + 1 < attempts and is_running:
            detail_hint = f"（{last_copy_failure_reason}）" if (last_copy_failed and last_copy_failure_reason) else ""
            print(f"  > [重试] {last_error}{detail_hint}，重新复制当前格（不重复使用通货）")
    if saw_unchanged and not copied_any:
        if saw_copy_failure and currencies_to_verify:
            bump = globals().get("record_stale_copy_recheck_update")
            if callable(bump):
                try:
                    bump(notify_hover_anomaly=False)
                except TypeError:
                    bump()
        # 文本未变化说明状态未推进：按无新信息处理，由调用方继续洗练
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}状态未变化")
        return {"unchanged": True}
    if empty_on_copy_failure and not copied_any:
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "failed", "ROLLING_TARGET_EMPTY", "当前格没有可读取目标")
        return {"empty": True}
    if (
        not empty_on_copy_failure
        and copied_any
        and last_copy_failed
        and last_copy_failure_reason == "move-failed"
        and is_running
        and not fatal_error_reason
        and not last_error_code
    ):
        if _is_sustained_user_mouse_move(x, y):
            last_error_code = "USER_MOUSE_MOVED"
            last_error = "检测到洗图过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）"
        else:
            last_error_code = "ITEM_MOVE_FAILED"
            last_error = "重新读取当前目标时未能移动到当前目标格（请勿在洗图时移动鼠标，或检查窗口权限）"
    if not empty_on_copy_failure and not copied_any and is_running and not fatal_error_reason and not last_error_code:
        if last_copy_failure_reason == "move-failed":
            if _is_sustained_user_mouse_move(x, y):
                last_error_code = "USER_MOUSE_MOVED"
                last_error = "检测到洗图过程中鼠标持续移动，已安全停止（如需继续请勿移动鼠标）"
            else:
                last_error_code = "ITEM_MOVE_FAILED"
                last_error = "重新读取当前目标时未能移动到当前目标格（请勿在洗图时移动鼠标，或检查窗口权限）"
        elif saw_clipboard_locked or last_copy_failure_reason == "clipboard-locked":
            last_error_code = "CLIPBOARD_LOCKED"
            last_error = "复制当前目标失败（系统剪贴板持续被其他软件占用，请暂时关闭剪贴板同步/历史工具后重试）"
        else:
            detector = globals().get("detect_depleted_currency")
            probe_confirmed_alive = False
            if callable(detector):
                if currencies_to_verify:
                    candidate_currencies = tuple(c for c in currencies_to_verify if c)
                else:
                    ordered = []
                    method = (globals().get("map_config") or {}).get("method")
                    if method == "alchemy":
                        ordered.extend(["scouring", "alchemy"])
                    elif method == "chaos":
                        ordered.append("chaos")
                    for cur in (globals().get("required_currency_types") or []):
                        if cur and cur not in ordered and not _is_conditional_map_currency(cur):
                            ordered.append(cur)
                    candidate_currencies = tuple(ordered)
                if candidate_currencies:
                    globals()["_last_depletion_probe_clipboard_alive"] = False
                    try:
                        depleted = detector(candidate_currencies, require_clipboard_liveness=True)
                    except TypeError:
                        depleted = detector(candidate_currencies)
                    if isinstance(depleted, dict) and depleted.get("error"):
                        if operation_logger:
                            operation_logger(
                                "confirmation",
                                "read-current-item",
                                "failed",
                                depleted.get("errorCode") or "CURRENCY_DEPLETED",
                                depleted["error"],
                            )
                        return depleted
                    probe_confirmed_alive = bool(globals().get("_last_depletion_probe_clipboard_alive"))
            if (
                not probe_confirmed_alive
                and currencies_to_verify
                and last_copy_failure_reason == "sequence-unchanged"
                and is_running
                and not fatal_error_reason
            ):
                # 探活全部通货格亦无剪贴板响应时，可能是第 3 轮右键清光标恰好遭遇低帧/卡顿被吞导致通货仍粘滞光标；
                # 补发最后 1 次加长跨帧右键（50ms hold / 80ms settle）+ 跨格刷新并回跳目标格兜底重读；
                # 若仍失败则二次探活通货耗尽（解开粘滞后即可精准归因 CURRENCY_DEPLETED）。
                clear_fn = globals().get("clear_stuck_currency_cursor")
                if callable(clear_fn):
                    try:
                        cleared_second = clear_fn(
                            x, y,
                            excursion_currencies=currencies_to_verify,
                            hold_seconds=0.050,
                            post_click_min_settle=0.080,
                        )
                    except TypeError:
                        try:
                            cleared_second = clear_fn(x, y, excursion_currencies=currencies_to_verify)
                        except TypeError:
                            cleared_second = clear_fn(x, y)
                    if cleared_second and is_running and not fatal_error_reason:
                        _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
                        _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
                        _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
                        globals()["_clipboard_copy_expected_non_empty"] = True
                        globals()["_clipboard_copy_min_timeout_seconds"] = 0.60
                        globals()["_clipboard_copy_had_retry"] = True
                        globals()["_last_clipboard_failure_info"] = None
                        try:
                            try:
                                retry_clear_req_id = read_and_parse(
                                    x, y,
                                    allow_unchanged_text=allow_unchanged_text,
                                    verify_freshness=verify_freshness,
                                    force_hover=True,
                                )
                            except TypeError:
                                retry_clear_req_id = read_and_parse(
                                    x, y,
                                    allow_unchanged_text=allow_unchanged_text,
                                    verify_freshness=verify_freshness,
                                )
                        finally:
                            globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
                            globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
                            globals()["_clipboard_copy_had_retry"] = _prev_had_retry
                        if retry_clear_req_id == "unchanged":
                            bump = globals().get("record_stale_copy_recheck_update")
                            if callable(bump):
                                try:
                                    bump(notify_hover_anomaly=False)
                                except TypeError:
                                    bump()
                            if operation_logger:
                                operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}状态未变化")
                            return {"unchanged": True}
                        if retry_clear_req_id:
                            retry_clear_res = wait_for_parse_result(retry_clear_req_id)
                            if isinstance(retry_clear_res, dict) and retry_clear_res.get("error") and str(retry_clear_res.get("errorCode") or "").startswith("LOCALIZATION_"):
                                last_error_code = str(retry_clear_res.get("errorCode") or "")
                                last_error = f"当前{rolling_target_label()}汉化解析失败：{retry_clear_res.get('error')}"
                            elif isinstance(retry_clear_res, dict) and not retry_clear_res.get("error") and (item_matches_rolling_target(retry_clear_res) or retry_clear_res.get("isLegendary")):
                                bump = globals().get("record_stale_copy_recheck_update")
                                if callable(bump):
                                    try:
                                        bump(notify_hover_anomaly=False)
                                    except TypeError:
                                        bump()
                                if operation_logger:
                                    operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}读取并解析成功")
                                return retry_clear_res
                        elif callable(detector) and candidate_currencies and is_running and not fatal_error_reason:
                            globals()["_last_depletion_probe_clipboard_alive"] = False
                            try:
                                depleted_after_clear = detector(candidate_currencies, require_clipboard_liveness=True)
                            except TypeError:
                                depleted_after_clear = detector(candidate_currencies)
                            if isinstance(depleted_after_clear, dict) and depleted_after_clear.get("error"):
                                if operation_logger:
                                    operation_logger(
                                        "confirmation",
                                        "read-current-item",
                                        "failed",
                                        depleted_after_clear.get("errorCode") or "CURRENCY_DEPLETED",
                                        depleted_after_clear["error"],
                                    )
                                return depleted_after_clear
                            probe_confirmed_alive = bool(globals().get("_last_depletion_probe_clipboard_alive"))
            if (
                not probe_confirmed_alive
                and not last_error_code
                and currencies_to_verify
                and last_copy_failure_reason == "sequence-unchanged"
                and is_running
                and not fatal_error_reason
            ):
                # 两次加长右键清通货与通货格探活均无响应时，可能是右键拾取通货在帧抖动中被吞导致左键将目标拾起到鼠标上；
                # 仅在双帧差分严格证实目标格呈现「移离为空暗槽、移回为放置绿框+图标」时原位左键安全放回并重读。
                recover_picked_fn = globals().get("recover_picked_up_rolling_target")
                if callable(recover_picked_fn) and recover_picked_fn(x, y, excursion_currencies=currencies_to_verify):
                    if is_running and not fatal_error_reason:
                        _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
                        _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
                        _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
                        globals()["_clipboard_copy_expected_non_empty"] = True
                        globals()["_clipboard_copy_min_timeout_seconds"] = 0.60
                        globals()["_clipboard_copy_had_retry"] = True
                        globals()["_last_clipboard_failure_info"] = None
                        try:
                            try:
                                placed_req_id = read_and_parse(
                                    x, y,
                                    allow_unchanged_text=allow_unchanged_text,
                                    verify_freshness=verify_freshness,
                                    force_hover=True,
                                )
                            except TypeError:
                                placed_req_id = read_and_parse(
                                    x, y,
                                    allow_unchanged_text=allow_unchanged_text,
                                    verify_freshness=verify_freshness,
                                )
                        finally:
                            globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
                            globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
                            globals()["_clipboard_copy_had_retry"] = _prev_had_retry
                        if placed_req_id == "unchanged":
                            bump = globals().get("record_stale_copy_recheck_update")
                            if callable(bump):
                                try:
                                    bump(notify_hover_anomaly=False)
                                except TypeError:
                                    bump()
                            if operation_logger:
                                operation_logger("recovery", "place-back-target", "recovered", summary=f"已将粘在鼠标上的{rolling_target_label()}安全放回原格")
                                operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}状态未变化")
                            return {"unchanged": True}
                        if placed_req_id:
                            placed_res = wait_for_parse_result(placed_req_id)
                            if isinstance(placed_res, dict) and placed_res.get("error") and str(placed_res.get("errorCode") or "").startswith("LOCALIZATION_"):
                                last_error_code = str(placed_res.get("errorCode") or "")
                                last_error = f"当前{rolling_target_label()}汉化解析失败：{placed_res.get('error')}"
                            elif isinstance(placed_res, dict) and not placed_res.get("error") and (item_matches_rolling_target(placed_res) or placed_res.get("isLegendary")):
                                bump = globals().get("record_stale_copy_recheck_update")
                                if callable(bump):
                                    try:
                                        bump(notify_hover_anomaly=False)
                                    except TypeError:
                                        bump()
                                if operation_logger:
                                    operation_logger("recovery", "place-back-target", "recovered", summary=f"已将粘在鼠标上的{rolling_target_label()}安全放回原格并恢复读取")
                                    operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}读取并解析成功")
                                return placed_res
            if (
                probe_confirmed_alive
                and not last_error_code
                and last_copy_failure_reason == "sequence-unchanged"
                and is_running
                and not fatal_error_reason
            ):
                # 刚从通货仓库格探活证实剪贴板与游戏响应正常且鼠标已离格，回跳目标格做最后 1 次兜底读取，拦截长卡顿刚恢复/悬停失步。
                _prev_expected = globals().get("_clipboard_copy_expected_non_empty", True)
                _prev_min_timeout = globals().get("_clipboard_copy_min_timeout_seconds")
                _prev_had_retry = globals().get("_clipboard_copy_had_retry", False)
                globals()["_clipboard_copy_expected_non_empty"] = True
                globals()["_clipboard_copy_min_timeout_seconds"] = 0.60
                globals()["_clipboard_copy_had_retry"] = True
                globals()["_last_clipboard_failure_info"] = None
                try:
                    try:
                        final_req_id = read_and_parse(
                            x, y,
                            allow_unchanged_text=allow_unchanged_text,
                            verify_freshness=verify_freshness,
                            force_hover=True,
                        )
                    except TypeError:
                        final_req_id = read_and_parse(
                            x, y,
                            allow_unchanged_text=allow_unchanged_text,
                            verify_freshness=verify_freshness,
                        )
                finally:
                    globals()["_clipboard_copy_expected_non_empty"] = _prev_expected
                    globals()["_clipboard_copy_min_timeout_seconds"] = _prev_min_timeout
                    globals()["_clipboard_copy_had_retry"] = _prev_had_retry
                if final_req_id == "unchanged":
                    if currencies_to_verify:
                        bump = globals().get("record_stale_copy_recheck_update")
                        if callable(bump):
                            try:
                                bump(notify_hover_anomaly=False)
                            except TypeError:
                                bump()
                    if operation_logger:
                        operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}状态未变化")
                    return {"unchanged": True}
                if final_req_id:
                    final_res = wait_for_parse_result(final_req_id)
                    if isinstance(final_res, dict) and final_res.get("error") and str(final_res.get("errorCode") or "").startswith("LOCALIZATION_"):
                        last_error_code = str(final_res.get("errorCode") or "")
                        last_error = f"当前{rolling_target_label()}汉化解析失败：{final_res.get('error')}"
                    elif isinstance(final_res, dict) and not final_res.get("error") and (item_matches_rolling_target(final_res) or final_res.get("isLegendary")):
                        if currencies_to_verify:
                            bump = globals().get("record_stale_copy_recheck_update")
                            if callable(bump):
                                try:
                                    bump(notify_hover_anomaly=False)
                                except TypeError:
                                    bump()
                        if operation_logger:
                            operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}读取并解析成功")
                        return final_res
            if not last_error_code:
                if last_copy_failure_reason == "clipboard-empty":
                    last_error_code = "CLIPBOARD_COPY_FAILED"
                    last_error = "复制当前目标失败（剪贴板写入为空，请确认游戏未卡顿或关闭剪贴板监控工具后重试）"
                elif last_copy_failure_reason == "sequence-unchanged":
                    last_error = "复制当前目标失败（多次重试后游戏仍未响应 Ctrl+C，请检查目标位置、背包/仓库界面是否关闭，或通货/地图是否粘在鼠标上）"
    if operation_logger:
        operation_logger("confirmation", "read-current-item", "failed", last_error_code or "ROLLING_TARGET_READ_FAILED", last_error)
    return {"error": last_error, **({"errorCode": last_error_code} if last_error_code else {})}

def update_map_recovery_checkpoint(current_col, current_row, processed_count, qualified_count, blacklist_stats, whitelist_stats):
    global current_recovery_checkpoint
    current_recovery_checkpoint = {
        "targetKind": map_config.get("targetKind", "atlas"),
        "col": int(current_col),
        "row": int(current_row),
        "processedCount": int(processed_count),
        "qualifiedCount": int(qualified_count),
        "blacklistStats": dict(blacklist_stats),
        "whitelistStats": dict(whitelist_stats)
    }
    print("EVENT " + json.dumps({
        "event": "crafting-recovery-checkpoint", "mode": "map",
        "recovery": current_recovery_checkpoint
    }, ensure_ascii=False), flush=True)
    return current_recovery_checkpoint

def apply_currency_and_read(currency_type, x, y):
    if not apply_currency(currency_type, x, y):
        err = globals().get("last_currency_error")
        if isinstance(err, dict) and err.get("reason"):
            return {"error": err["reason"], "errorCode": err.get("code") or "MAP_CURRENCY_FAILED"}
        return {"error": f"使用{CURRENCY_NAMES.get(currency_type, currency_type)}失败", "errorCode": "MAP_CURRENCY_FAILED"}
    try:
        return read_current_rolling_target(x, y, currencies_to_verify=(currency_type,))
    except TypeError:
        return read_current_rolling_target(x, y)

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


def start_map_rolling():
    try:
        return _run_map_rolling()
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


def _run_map_rolling():
    """Purpose: 主控循环，按网格遍历地图、读取解析结果、套用策略并更新统计。
    Inputs: grid_config 坐标与行列，map_config 洗图策略，GetClipboardSequenceNumber 等外部依赖。
    Outputs: 写入 item_info_file/item_info_result_file；日志输出；可选存仓动作。
    Preconditions: 游戏窗口前置且坐标正确；前端文件监听正常；pynput 可用。
    Edge cases: 剪贴板序列号不可用时拒绝同文本补读；快捷键注册失败仅告警；读取/解析三次失败后安全停止。
    """
    global is_running, fatal_error_reason, manual_stopped, _post_currency_settle_seconds, last_currency_error, _cursor_currency_uncertain
    is_running = True
    manual_stopped = False
    _post_currency_settle_seconds = None
    last_currency_error = None
    _cursor_currency_uncertain = False
    if "verified_currency_types" in globals():
        verified_currency_types.clear()
    if "currency_remaining_counts" in globals():
        currency_remaining_counts.clear()
    if "conditional_currency_preflight_issues" in globals():
        conditional_currency_preflight_issues.clear()
    target_kind = map_config.get("targetKind")
    target_label = "契约蓝图" if target_kind == "heist" else "航海海图" if target_kind == "chart" else "地图"

    def scan_item_level_label(item_data):
        return rolling_item_level_label(item_data)
    
    print(f"[启动] 开始执行地图洗练脚本")
    if "emit_crafting_operation" in globals():
        emit_crafting_operation("session", "start", "started", summary=f"{target_label}洗练会话开始")
    print(f"[配置] 网格配置: {grid_config}")
    print(f"[配置] 地图配置: {map_config}")
    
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
            def on_stop():
                global is_running, manual_stopped
                manual_stopped = True
                print("\n[快捷键] 停止脚本")
                stop_payload = {
                    "event": "crafting-manual-stopped", "mode": "map",
                    "termination": "manual", "reason": "用户主动停止地图或海图洗练"
                }
                adaptive_ctrl = globals().get("_adaptive_hover_controller")
                if adaptive_ctrl is not None:
                    summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="map")
                    if summary:
                        stop_payload["speedProfileSummary"] = summary
                        globals()["_speed_profile_summary_emitted"] = True
                print("EVENT " + json.dumps(stop_payload, ensure_ascii=False), flush=True)
                is_running = False
                release_all_keys()

            prev_listener = globals().get("_active_hotkey_listener")
            globals()["_active_hotkey_listener"] = None
            if prev_listener is not None:
                prev_stop = getattr(prev_listener, "stop", None)
                if callable(prev_stop):
                    try:
                        prev_stop()
                    except Exception:
                        pass
            listener = keyboard.GlobalHotKeys({pynput_stop_shortcut: on_stop})
            globals()["_active_hotkey_listener"] = listener
            listener.start()
            print(f"[快捷键] 停止快捷键已注册: {pynput_stop_shortcut}")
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
            print(f"[警告] 快捷键注册失败: {e}")

    config_validator = globals().get("validate_map_base_selection_config")
    config_error = config_validator() if callable(config_validator) else None
    if config_error:
        fatal_error_reason = config_error
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "map",
            "termination": "abnormal", "reason": fatal_error_reason,
            "recovery": current_recovery_checkpoint
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        return False

    if not is_game_foreground():
        fatal_error_reason = "无法激活游戏窗口，请确认《流放之路》已启动且窗口可见"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "map",
            "termination": "abnormal", "code": "GAME_NOT_FOREGROUND",
            "reason": fatal_error_reason,
            "recovery": current_recovery_checkpoint
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        return False

    if not select_currency_stash_tab("map"):
        return False

    if not preflight_required_currencies():
        return False

    print("EVENT " + json.dumps({
        "event": "crafting-startup-succeeded", "mode": "map"
    }, ensure_ascii=False), flush=True)

    print(f"[开始] {target_label}洗练流程")
    
    processed_count = int(recovery_config.get("processedCount", 0)) if recovery_config else 0
    qualified_count = int(recovery_config.get("qualifiedCount", 0)) if recovery_config else 0
    blacklist_stats = dict(recovery_config.get("blacklistStats", {})) if recovery_config else {}
    whitelist_stats = dict(recovery_config.get("whitelistStats", {})) if recovery_config else {}
    current_col = int(recovery_config.get("col", 0)) if recovery_config else 0
    current_row = int(recovery_config.get("row", 0)) if recovery_config else 0
    consecutive_empty_slots = 0
    empty_slot_threshold = max(1, min(60, int(grid_config.get('emptySlotThreshold', 5))))
    
    # 从第一个格子开始，按列优先顺序处理
    while is_running and current_col < grid_config['cols']:
        update_map_recovery_checkpoint(
            current_col, current_row, processed_count, qualified_count,
            blacklist_stats, whitelist_stats
        )
        # 计算当前格子坐标
        slot_x, slot_y = get_slot_position(current_col, current_row)
        print(f"[进度] 正在处理第 {current_col+1} 列, 第 {current_row+1} 行 (坐标: {slot_x}, {slot_y})")
        
        # 1. 移动鼠标到当前格子
        if not move_mouse(slot_x, slot_y):
            print("[错误] 鼠标移动失败，跳过")
            consecutive_empty_slots = 0
            # 移动到下一个格子
            current_row += 1
            if current_row >= grid_config['rows']:
                current_row = 0
                current_col += 1
            continue
        # 2. 最多三次复制并解析当前格；补读不移动到下一格。
        print(f"[操作] 复制并解析物品信息 (Ctrl+C)")
        result = read_current_rolling_target(
            slot_x, slot_y, attempts=3,
            allow_unchanged_text=True,
            empty_on_copy_failure=True
        )
        if result.get("empty"):
            consecutive_empty_slots += 1
            print(f"[提示] 三次均未复制到物品，连续空格候选 {consecutive_empty_slots}/{empty_slot_threshold}")
            if consecutive_empty_slots >= empty_slot_threshold:
                print(f"[完成] 连续空格达到配置阈值 {empty_slot_threshold}，流程结束")
                break
            current_row += 1
            if current_row >= grid_config['rows']:
                current_row = 0
                current_col += 1
            continue

        if result.get("skip"):
            consecutive_empty_slots = 0
            print(f"[跳过] 非当前目标物品：{result.get('category')}")
            current_row += 1
            if current_row >= grid_config['rows']:
                current_row = 0
                current_col += 1
            continue

        # 已复制到内容，解析失败不是空格，必须停留当前格等待恢复。
        consecutive_empty_slots = 0
        if result.get("error"):
            if globals().get("manual_stopped") or not is_running:
                break
            if result.get("isLegendary"):
                print("[提示] 检测到传奇地图，跳过")
            else:
                error_text = str(result.get("error") or "")
                error_code = str(result.get("errorCode") or "MAP_PARSE_FAILED")
                is_localization_error = error_code.startswith("LOCALIZATION_")
                if is_localization_error:
                    reason = error_text if error_text.startswith(f"当前{target_label}") else f"当前{target_label}解析失败：{error_text}"
                    fail_map_runtime(reason, error_code)
                else:
                    base_reason = error_text if error_text.startswith(f"当前{target_label}") else f"当前{target_label}解析失败：{error_text}"
                    reason = f"{base_reason}（可能是背包网格位置偏移或格内放入了非{target_label}物品，请核对后重新定位背包网格）"
                    try:
                        fail_map_runtime(reason, error_code, configuration_issue_id="inventory.grid")
                    except TypeError:
                        fail_map_runtime(reason, error_code)
                break
            if result.get("error"):
                current_row += 1
                if current_row >= grid_config['rows']:
                    current_row = 0
                    current_col += 1
                continue
        
        # 3. 处理该地图或海图
        print(f"[处理] 开始处理{target_label}: {result.get('name', '未知')} {scan_item_level_label(result)}")
        # 统计当前地图的黑白名单词缀
        map_blacklist_stats, map_whitelist_stats = count_affix_stats(result)
        map_result = process_single_map(result, slot_x, slot_y)
        if map_result.get("status") == "failed":
            if not fatal_error_reason and not globals().get("manual_stopped") and is_running:
                fail_map_runtime(
                    map_result.get("reason") or f"当前{target_label}处理失败",
                    map_result.get("code") or "MAP_PROCESSING_FAILED"
                )
            break
        # 只有当前格进入完成终态后才提交该格统计，失败恢复不会重复累计。
        for affix, count in map_blacklist_stats.items():
            blacklist_stats[affix] = blacklist_stats.get(affix, 0) + count
        for affix, count in map_whitelist_stats.items():
            whitelist_stats[affix] = whitelist_stats.get(affix, 0) + count
        processed_count += 1
        if map_result.get("qualified"):
            qualified_count += 1
        update_map_stats(processed_count, qualified_count, blacklist_stats, whitelist_stats)
        print(f"[完成] {target_label}处理完成，移动到下一个格子")
        
        # 8. 移动到下一个格子（列优先：先向下，到底部后移到下一列顶部）
        current_row += 1
        if current_row >= grid_config['rows']:
            current_row = 0
            current_col += 1
                
    if fatal_error_reason or globals().get("manual_stopped") or not is_running:
        return False

    if is_running and processed_count == 0:
        empty_reason = (
            f"未在背包中找到可处理的{target_label}，请确认已打开右侧原生 12×5 背包并放入待洗{target_label}；"
            "若已放入仍未识别，可能是背包网格坐标已偏移，请重新定位背包网格"
        )
        fail_fn = globals().get("fail_map_runtime")
        if callable(fail_fn):
            try:
                fail_fn(empty_reason, "MAP_NOT_FOUND_IN_INVENTORY", configuration_issue_id="inventory.grid")
            except TypeError:
                fail_fn(empty_reason, "MAP_NOT_FOUND_IN_INVENTORY")
        else:
            fatal_error_reason = empty_reason
            is_running = False
            release_all_keys()
            print("EVENT " + json.dumps({
                "event": "crafting-runtime-stopped",
                "mode": "map",
                "termination": "abnormal",
                "code": "MAP_NOT_FOUND_IN_INVENTORY",
                "failureCode": "MAP_NOT_FOUND_IN_INVENTORY",
                "configurationIssueId": "inventory.grid",
                "reason": empty_reason,
                "recovery": current_recovery_checkpoint
            }, ensure_ascii=False), flush=True)
            print(f"[停止] {empty_reason}")
            err_sound = globals().get("play_error_sound")
            if callable(err_sound):
                err_sound()
        return False

    print(f"[完成] {target_label}洗练结束，共处理 {processed_count} 张")
    adaptive_ctrl = globals().get("_adaptive_hover_controller")
    speed_summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="map") if adaptive_ctrl is not None else None
    completed_payload = {
        "event": "crafting-completed", "mode": "map", "termination": "completed"
    }
    if speed_summary:
        completed_payload["speedProfileSummary"] = speed_summary
        globals()["_speed_profile_summary_emitted"] = True
    print("EVENT " + json.dumps(completed_payload, ensure_ascii=False), flush=True)
    play_success_sound()
    time.sleep(0.15)
    is_running = False
    return True

def _explicit_affix_count(result):
    if not isinstance(result, dict) or result.get("affixFormatUnsupported"):
        return None
    detailed = result.get("detailedMods")
    modifiers = result.get("modifiers")
    extra_slotted = 0
    if isinstance(modifiers, list) and modifiers:
        extra_slotted = sum(
            1 for modifier in modifiers
            if isinstance(modifier, dict)
            and modifier.get("type") not in ("prefix", "suffix", "explicit", "implicit", "base", "enchant", "unique")
            and modifier.get("affixType") in ("prefix", "suffix")
        )
    if isinstance(detailed, list) and detailed:
        base_count = sum(1 for modifier in detailed if isinstance(modifier, dict) and modifier.get("type") in ("prefix", "suffix", "explicit"))
        return base_count + extra_slotted
    if extra_slotted > 0:
        return extra_slotted
    explicit = result.get("explicitMods")
    if isinstance(explicit, list) and len(explicit) == 0:
        return 0
    return None

def fill_rare_map_affixes(result, slot_x, slot_y):
    if not map_config.get("exalted", {}).get("enabled") or str(result.get("rarity", "")).replace(" ", "") != "稀有":
        return {"ok": True, "result": result}
    current = result
    while is_running:
        count = _explicit_affix_count(current)
        if count is None:
            return {"ok": False, "reason": "无法可靠确认稀有地图的显式词缀数量", "code": "MAP_EXALTED_AFFIX_COUNT_UNAVAILABLE"}
        if count < 0 or count > 6:
            return {"ok": False, "reason": "稀有地图的显式词缀数量超出合法范围", "code": "MAP_EXALTED_AFFIX_COUNT_INVALID"}
        if count == 6:
            return {"ok": True, "result": current}
        next_result = apply_currency_and_read("exalted", slot_x, slot_y)
        if not isinstance(next_result, dict):
            return {"ok": False, "reason": "崇高石使用后未返回可确认的物品结果", "code": "MAP_EXALTED_READ_FAILED"}
        if next_result.get("unchanged"):
            # 客户端/服务端回包偏慢时可能返回 unchanged（无 rarity 字段），退避复读一次确认真实状态，避免误报稀有度变化。
            reader = globals().get("read_current_rolling_target")
            if reader:
                backoff = float(globals().get("STALE_COPY_BACKOFF_SECONDS", 0.2))
                if backoff > 0 and "time" in globals():
                    time.sleep(backoff)
                bump = globals().get("record_stale_copy_recheck_update")
                if bump:
                    bump()
                try:
                    rechecked = reader(
                        slot_x, slot_y, attempts=4,
                        allow_unchanged_text=True, verify_freshness=False,
                        currencies_to_verify=("exalted",)
                    )
                except TypeError:
                    rechecked = reader(
                        slot_x, slot_y, attempts=4,
                        allow_unchanged_text=True, verify_freshness=False
                    )
                if isinstance(rechecked, dict) and not rechecked.get("unchanged"):
                    next_result = rechecked
            if isinstance(next_result, dict) and next_result.get("unchanged"):
                detector = globals().get("detect_depleted_currency")
                depleted = detector(["exalted"]) if callable(detector) else None
                if isinstance(depleted, dict):
                    return {"ok": False, "reason": depleted["error"], "code": depleted.get("errorCode", "CURRENCY_DEPLETED")}
                return {
                    "ok": False,
                    "reason": "崇高石使用后物品未变化，请确认崇高石是否足够或当前地图词缀已达上限",
                    "code": "MAP_EXALTED_AFFIX_COUNT_NOT_INCREASED"
                }
        if next_result.get("error"):
            return {"ok": False, "reason": next_result.get("error"), "code": next_result.get("errorCode") or next_result.get("code", "MAP_EXALTED_READ_FAILED")}
        actual_rarity = str(next_result.get("rarity", "")).replace(" ", "")
        if actual_rarity != "稀有":
            print(f"  > [错误] 崇高石使用后稀有度异常: actual_rarity={actual_rarity!r}, keys={list(next_result.keys())}")
            return {"ok": False, "reason": "崇高石使用后物品不再是稀有品质", "code": "MAP_EXALTED_RARITY_CHANGED"}
        next_count = _explicit_affix_count(next_result)
        if next_count is None:
            return {"ok": False, "reason": "崇高石使用后无法可靠确认显式词缀数量", "code": "MAP_EXALTED_AFFIX_COUNT_UNAVAILABLE"}
        if next_count < 0 or next_count > 6:
            return {"ok": False, "reason": "崇高石使用后的显式词缀数量超出合法范围", "code": "MAP_EXALTED_AFFIX_COUNT_INVALID"}
        if next_count <= count:
            detector = globals().get("detect_depleted_currency")
            depleted = detector(["exalted"]) if callable(detector) else None
            if isinstance(depleted, dict):
                return {"ok": False, "reason": depleted["error"], "code": depleted.get("errorCode", "CURRENCY_DEPLETED")}
            return {"ok": False, "reason": "崇高石使用后显式词缀数量未增加", "code": "MAP_EXALTED_AFFIX_COUNT_NOT_INCREASED"}
        current = next_result
    return {"ok": False, "reason": fatal_error_reason or "崇高石补满已停止", "code": "MAP_RUNTIME_STOPPED"}

def process_single_map(initial_result, slot_x, slot_y):
    """Purpose: 针对单个格子的地图进行状态机式洗图/鉴定/腐化/存仓。
    Inputs: initial_result(解析结果 dict)、slot_x/slot_y(像素坐标)；使用全局 map_config、apply_currency、read_and_parse。
    Outputs: 返回结构化终态（合格、不合格或失败）；可能触发鼠标键盘操作与文件写入。
    Preconditions: 鼠标可定位到 slot 坐标；通货坐标正确；map_config 配置完备。
    Edge cases: 传奇地图直接跳过；通过通货耗尽与连续无变化检测防止死循环。
    """
    config_validator = globals().get("validate_map_base_selection_config")
    config_error = config_validator() if callable(config_validator) else None
    if config_error:
        return failed_map_result(config_error, "MAP_SELECTION_COUNT_INVALID")

    globals()["_cursor_currency_uncertain"] = False
    current_result = initial_result
    def invalid_affix_count(candidate):
        # 3.30 九词仅限瓦尔后的地图；普通洗练和崇高补满仍为六词。
        if map_config.get("serverId") != "international" or map_config.get("targetKind", "atlas") != "atlas":
            return False
        if candidate.get("affixFormatUnsupported"):
            return True
        detailed = candidate.get("detailedMods")
        if not isinstance(detailed, list) or not detailed:
            return False
        count = sum(1 for mod in detailed if isinstance(mod, dict) and mod.get("type") in ("prefix", "suffix"))
        return count > (9 if candidate.get("isCorrupted") else 6)
    unchanged_streak = 0

    def evaluate_item(candidate):
        evaluator = globals().get("evaluate_map_requirements")
        if evaluator:
            return evaluator(candidate)
        passed = bool(check_map_base(candidate) and check_map_mods(candidate))
        return {"passed": passed, "viaWhitelist": False, "reason": "all" if passed else "unmatched"}

    def _finalize_transition(res, currency_label, used_currencies=(), default_error_code="MAP_REREAD_FAILED"):
        nonlocal unchanged_streak
        if not isinstance(res, dict):
            return {"error": f"使用{currency_label}后未返回可确认的物品结果", "errorCode": default_error_code}
        if res.get("unchanged"):
            reader = globals().get("read_current_rolling_target")
            if reader:
                backoff = float(globals().get("STALE_COPY_BACKOFF_SECONDS", 0.2))
                if backoff > 0 and "time" in globals():
                    time.sleep(backoff)
                bump = globals().get("record_stale_copy_recheck_update")
                if bump:
                    bump()
                try:
                    rechecked = reader(
                        slot_x, slot_y, attempts=4,
                        allow_unchanged_text=True, verify_freshness=False,
                        currencies_to_verify=used_currencies or None
                    )
                except TypeError:
                    rechecked = reader(slot_x, slot_y, attempts=4, allow_unchanged_text=True, verify_freshness=False)
                if isinstance(rechecked, dict) and not rechecked.get("unchanged") and not rechecked.get("error"):
                    unchanged_streak = 0
                    return rechecked
            # 第二层智能检测：复读仍无变化时立即核验本次涉及的通货格，确认已用完则第一时间停止。
            detector = globals().get("detect_depleted_currency")
            depleted = detector(used_currencies) if (callable(detector) and used_currencies) else None
            if isinstance(depleted, dict):
                return depleted
            unchanged_streak += 1
            if unchanged_streak >= 3:
                return {"error": f"{currency_label}连续使用后物品未变化，请检查通货数量或坐标", "errorCode": "MAP_CURRENCY_NO_EFFECT"}
            print(f"  > [重试] 通货使用后物品文本未变化 ({unchanged_streak}/3)，保留当前状态重试")
            return current_result
        unchanged_streak = 0
        return res

    def _currency_failure_payload(fallback_reason, default_error_code="MAP_REREAD_FAILED"):
        err = globals().get("last_currency_error")
        if isinstance(err, dict) and err.get("reason"):
            return {"error": err["reason"], "errorCode": err.get("code") or default_error_code}
        return {"error": fallback_reason, "errorCode": default_error_code}

    def _check_conditional_preprocessing_currencies(currencies, rarity_label, requirement_desc):
        """混沌石模式下遇到白/蓝图需要预处理时，先核验条件通货是否已通过预检；
        未识别/耗尽或配置异常时零点击安全停止并给出明确提示。"""
        issues_map = globals().get("conditional_currency_preflight_issues")
        if not isinstance(issues_map, dict) or not issues_map:
            return None
        verified = globals().get("verified_currency_types") or set()
        target_name = rolling_target_label()
        for currency in currencies:
            if currency in verified:
                continue
            issue = issues_map.get(currency)
            if not isinstance(issue, dict):
                continue
            cname = CURRENCY_NAMES.get(currency, currency)
            failure_code = str(issue.get("failureCode") or "CURRENCY_NOT_FOUND")
            actual = str(issue.get("actual") or "未检测到物品")
            if failure_code == "CONFIGURATION_MISSING":
                reason = (
                    f"遇到{rarity_label}{target_name}，{requirement_desc}；"
                    f"尚未配置{cname}坐标，请先定位{cname}或手动将其转为稀有后再启动"
                )
                fail_currency_preflight(currency, reason, actual=actual, failure_code="CONFIGURATION_MISSING")
                return failed_map_result(reason, "CONFIGURATION_MISSING")
            if failure_code == "CURRENCY_TYPE_MISMATCH":
                detail = str(issue.get("reason") or f"通货位置错误：需要{currency_expected_label(currency)}")
                reason = (
                    f"遇到{rarity_label}{target_name}，{requirement_desc}；"
                    f"{detail}，请重新定位{cname}或手动将其转为稀有后再启动"
                )
                fail_currency_preflight(currency, reason, actual=actual, failure_code="CURRENCY_TYPE_MISMATCH")
                return failed_map_result(reason, "CURRENCY_TYPE_MISMATCH")
            reason = (
                f"遇到{rarity_label}{target_name}，{requirement_desc}；"
                f"当前{cname}未识别或已用完，请补充{cname}或手动将其转为稀有后再启动"
            )
            emit_fn = globals().get("emit_crafting_operation")
            if callable(emit_fn):
                emit_fn("input", currency, "failed", "CURRENCY_DEPLETED", reason)
            return failed_map_result(reason, "CURRENCY_DEPLETED")
        return None

    def transition_currency(currency_type, default_error_code="MAP_REREAD_FAILED"):
        cname = CURRENCY_NAMES.get(currency_type, currency_type) if "CURRENCY_NAMES" in globals() else currency_type
        return _finalize_transition(apply_currency_and_read(currency_type, slot_x, slot_y), cname, (currency_type,), default_error_code)

    def transition_scour_and_alchemy(target_alchemy_currency):
        # 流水线：重铸后跳过无意义的普通白图 Ctrl+C 与解析，将重铸生效窗口与前往拿点金石的鼠标行程重叠，点金后再统一读取一次。
        apply_fn = globals().get("apply_currency")
        reader_fn = globals().get("read_current_rolling_target")
        if not (callable(apply_fn) and callable(reader_fn)):
            return transition_currency("scouring")
        # 若点金石或重铸石库存已归零，提前核验并拦截，避免点金石用完时先把稀有图洗成白图。
        ensure_fn = globals().get("ensure_currency_available")
        if callable(ensure_fn):
            if not ensure_fn("scouring"):
                return _currency_failure_payload("重铸石已用完，已自动停止地图制作", "CURRENCY_DEPLETED")
            if not ensure_fn(target_alchemy_currency):
                cname = CURRENCY_NAMES.get(target_alchemy_currency, target_alchemy_currency) if "CURRENCY_NAMES" in globals() else target_alchemy_currency
                return _currency_failure_payload(f"{cname}已用完，已自动停止地图制作", "CURRENCY_DEPLETED")
        if not apply_fn("scouring", slot_x, slot_y, wait_after_apply=False):
            return _currency_failure_payload("使用重铸石失败", "MAP_CURRENCY_FAILED")
        settle_fn = globals().get("current_post_currency_settle_seconds")
        needed_settle = float(settle_fn()) if callable(settle_fn) else float(globals().get("POST_CURRENCY_SETTLE_MIN_SECONDS", 0.08))
        # 下一步在「点金石右键」到达前仅经历移向点金石的单程悬停（不能把右键后回跳地图也算进提前重叠）：
        # 1) 若重铸左键尚未在客户端/服务端结算就移去右键点金，PoE 会把点金格右键当成「取消重铸」而非拾取点金，
        #    使光标变空并在随后左键点击目标时直接把地图拾起到鼠标上；
        # 2) 在移离目标格前先满足最小帧结算底线，并在目标格原位补发 1 次安全右键清理可能未消费的残留重铸石
        #    （对已校验地图/契约/蓝图/裂隙石无任何副作用），其耗时完全重叠在 needed_settle 等待窗口内。
        adaptive_ctrl = globals().get("_adaptive_hover_controller")
        if adaptive_ctrl is not None:
            eff_move = float(adaptive_ctrl.move_delay_seconds())
            timing_fn = globals().get("_map_auto_physical_timings")
            if callable(timing_fn):
                _, _, eff_btn, eff_rel, _ = timing_fn(adaptive_ctrl)
            else:
                _, _, eff_btn, eff_rel = adaptive_ctrl.physical_timing_seconds(
                    float(globals().get("MODIFIER_SETTLE_SECONDS", 0.02) or 0.0),
                    float(globals().get("KEY_HOLD_SECONDS", 0.015) or 0.0),
                    float(globals().get("BUTTON_HOLD_SECONDS", 0.015) or 0.0),
                    float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.0),
                )
            eff_rbtn = max(eff_btn, float(globals().get("MAP_AUTO_MIN_RIGHT_CLICK_HOLD_SECONDS", 0.024)))
            eff_rrel = max(eff_rel, float(globals().get("MAP_AUTO_MIN_RIGHT_CLICK_SETTLE_SECONDS", 0.022)))
        else:
            eff_move = float(globals().get("mouse_move_delay", 0.04) or 0.0)
            eff_rbtn = float(globals().get("BUTTON_HOLD_SECONDS", 0.015) or 0.0)
            eff_rrel = float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.0)
        guard_fn = globals().get("_clear_residual_currency_on_target")
        default_apply = globals().get("_DEFAULT_APPLY_CURRENCY")
        default_guard = globals().get("_DEFAULT_CLEAR_RESIDUAL_CURRENCY_ON_TARGET")
        use_guard = callable(guard_fn) and (
            guard_fn is not default_guard
            or (
                apply_fn is default_apply
                and (
                    globals().get("click_mouse") is not globals().get("_DEFAULT_CLICK_MOUSE")
                    or globals().get("mouse_controller") is not None
                )
            )
        )
        frame_reserve = float(globals().get("SCOUR_FRAME_DISPATCH_RESERVE_SECONDS", 0.025))
        min_post_click_settle = float(globals().get("SCOUR_MIN_POST_CLICK_SETTLE_SECONDS", 0.035))
        guard_cost = (eff_rbtn + eff_rrel) if use_guard else 0.0
        effective_overlap = max(0.0, eff_move - frame_reserve)
        extra_wait = max(
            min_post_click_settle,
            round(needed_settle - guard_cost - effective_overlap, 6),
        )
        if extra_wait > 0 and "time" in globals():
            time.sleep(extra_wait)
        if use_guard and not guard_fn(slot_x, slot_y):
            return _currency_failure_payload("使用重铸石后清理光标状态失败", "MAP_CURRENCY_FAILED")
        if not apply_fn(target_alchemy_currency, slot_x, slot_y, wait_after_apply=True):
            cname = CURRENCY_NAMES.get(target_alchemy_currency, target_alchemy_currency) if "CURRENCY_NAMES" in globals() else target_alchemy_currency
            return _currency_failure_payload(f"使用{cname}失败", "MAP_CURRENCY_FAILED")
        cname = CURRENCY_NAMES.get(target_alchemy_currency, target_alchemy_currency) if "CURRENCY_NAMES" in globals() else target_alchemy_currency
        try:
            read_res = reader_fn(slot_x, slot_y, currencies_to_verify=("scouring", target_alchemy_currency))
        except TypeError:
            read_res = reader_fn(slot_x, slot_y)
        return _finalize_transition(read_res, f"重铸+{cname}", ("scouring", target_alchemy_currency), "MAP_REREAD_FAILED")

    iteration = 0
    
    while is_running:
        iteration += 1

        if not item_matches_rolling_target(current_result):
            print(f"  > [停止单件] 重新读取后的类别不是当前目标 {rolling_target_label()}，未继续使用通货")
            return failed_map_result(f"解析类别不是当前目标 {rolling_target_label()}", "MAP_TARGET_MISMATCH")
        if invalid_affix_count(current_result):
            return failed_map_result("地图词缀无法可靠识别或数量超出当前版本上限", "MAP_AFFIX_COUNT_INVALID")
        
        # 基本信息提取
        is_corrupted = current_result.get("isCorrupted", False)
        is_unmodifiable = current_result.get("isUnmodifiable", False)
        rarity = current_result.get("rarity", "普通").replace(" ", "")
        quality = int(current_result.get("quality", 0))
        is_legendary = current_result.get("isLegendary", False) or rarity == "传奇"
        
        print(f"  > [状态] {rolling_item_level_label(current_result)} {rarity} 品质:{quality}% 腐化:{is_corrupted} 传奇:{is_legendary}")

        if map_config.get('targetKind') == 'heist':
            if current_result.get('isQuestItem') or rarity == '任务':
                print("  > [跳过] 任务契约")
                return completed_map_result()
            if not current_result.get('isUnidentified') and rarity in ('魔法', '稀有') and not is_legendary and not is_unmodifiable:
                missing = heist_unreadable_stats(current_result)
                if missing:
                    return failed_map_result("契约蓝图属性无法读取：" + ", ".join(missing), "HEIST_STATS_UNREADABLE")

        # 0. 传奇地图跳过
        if is_legendary:
            print("  > [跳过] 传奇地图")
            return completed_map_result()

        if is_unmodifiable:
            print("  > [跳过] 地图不可改变，无法使用通货")
            return completed_map_result()

        # 0.2 检查是否已腐化且不满足要求 (无法修改)
        # 如果是瓦尔后检查阶段，这个逻辑会在后面处理
        if is_corrupted:
            auto_stash = map_config.get('autoStash', True)  # 默认启用
            corrupted_eval = evaluate_item(current_result)
            if corrupted_eval["passed"]:
                if auto_stash:
                    print("  > [成功] 已腐化但满足条件，存仓")
                    if stash_item(slot_x, slot_y) is False:
                        return failed_map_result(f"当前{rolling_target_label()}自动存仓未确认完成，请检查仓库空间或切页状态", "MAP_STASH_FAILED")
                else:
                    print("  > [成功] 已腐化且满足条件，但未启用自动存仓，跳过")
                return completed_map_result(True)
            else:
                print("  > [跳过] 已腐化且不满足条件")
                return completed_map_result()

        method = map_config['method'] # alchemy or chaos
        exalted_cfg = map_config.get("exalted") or {}
        exalted_enabled = bool(exalted_cfg.get("enabled"))
        exalted_timing = "beforeBase" if exalted_cfg.get("timing") == "beforeBase" else "afterMatch"
        
        # 打印当前地图状态（用于调试）
        print(f"  > [{rolling_target_label()}状态] {rolling_item_level_label(current_result)}, 稀有度: {rarity}, 品质: {quality}%, 腐化: {is_corrupted}, 方法: {method}")

        # 0.5 检查是否未鉴定，如果未鉴定则先鉴定
        is_unidentified = current_result.get("isUnidentified", False)
        if is_unidentified:
            print("  > [未鉴定] 检测到未鉴定地图，使用知识卷轴鉴定")
            current_result = transition_currency("wisdom", "MAP_IDENTIFY_READ_FAILED")
            if current_result.get("error"):
                err_code = current_result.get("errorCode") or "MAP_IDENTIFY_READ_FAILED"
                err_msg = str(current_result.get("error") or "")
                if err_code == "MAP_IDENTIFY_READ_FAILED" and not err_msg.startswith("鉴定后读取失败"):
                    err_msg = f"鉴定后读取失败：{err_msg}"
                return failed_map_result(err_msg, err_code)
            # 更新状态
            rarity = current_result.get("rarity", "普通").replace(" ", "")
            quality = int(current_result.get("quality", 0))
            is_corrupted = current_result.get("isCorrupted", False)
            print(f"  > [鉴定完成] 鉴定后状态: {rolling_item_level_label(current_result)} {rarity} 品质:{quality}% 腐化:{is_corrupted}")

            # 若鉴定后仍处于未鉴定状态（例如网络抖动返回 unchanged），严禁跌落至条件判定或洗练分支。
            if current_result.get("isUnidentified", False):
                continue

            if map_config.get('targetKind') == 'heist':
                continue

        # 1. 预处理与洗练前检查：
        # 1.1 普通物品先点金变成稀有
        if rarity == '普通':
            if method == 'chaos':
                target_name = rolling_target_label()
                req_desc = (
                    "混沌石无法直接洗白图，需要点金石先升级为稀有图"
                    if target_name == "地图"
                    else f"混沌石无法直接洗普通{target_name}，需要点金石先升级为稀有"
                )
                precheck_err = _check_conditional_preprocessing_currencies(("alchemy",), "普通（白）", req_desc)
                if precheck_err is not None:
                    return precheck_err
            print("  > [操作] 使用点金石")
            current_result = transition_currency("alchemy")
            if current_result.get("error"):
                return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
            continue

        # 1.2 混沌模式下的魔法物品先重铸再点金变稀有（流水线一步完成，省去中间白图读取）
        if method == 'chaos' and rarity == '魔法':
            target_name = rolling_target_label()
            req_desc = (
                "混沌石无法直接洗蓝图，需要重铸石+点金石先转为稀有图"
                if target_name == "地图"
                else f"混沌石无法直接洗魔法{target_name}，需要重铸石+点金石先转为稀有"
            )
            precheck_err = _check_conditional_preprocessing_currencies(("scouring", "alchemy"), "魔法（蓝）", req_desc)
            if precheck_err is not None:
                return precheck_err
            print("  > [预处理] 魔法物品，重铸并点金")
            current_result = transition_scour_and_alchemy("alchemy")
            if current_result.get("error"):
                return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
            continue

        # 1.3 崇高石「补满冲基底」模式：绝不对黑名单图或必出词缀未达标的图消耗崇高石
        if rarity == '稀有' and exalted_enabled and exalted_timing == 'beforeBase':
            before_base_fn = globals().get("should_fill_exalted_before_base")
            if before_base_fn is None or before_base_fn(current_result):
                filled = fill_rare_map_affixes(current_result, slot_x, slot_y)
                if not filled.get("ok"):
                    return failed_map_result(filled.get("reason"), filled.get("code", "MAP_EXALTED_READ_FAILED"))
                current_result = filled["result"]
                rarity = current_result.get("rarity", "普通").replace(" ", "")

        # 2. 统一条件判定（按 listPriority 决定的黑白名单优先级 + 基底 + 必出词缀）
        eval_result = evaluate_item(current_result)
        if not eval_result["passed"]:
            reason = eval_result.get("reason", "unmatched")
            print(f"  > [检查] 条件未满足 ({reason})，继续洗练")
            if method == 'alchemy':
                if rarity in ['魔法', '稀有']:
                    print(f"  > [操作] 状态{rarity}且不满足条件，重铸并点金石")
                    current_result = transition_scour_and_alchemy("alchemy")
                    if current_result.get("error"):
                        return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
                    continue
            elif method == 'chaos':
                if rarity == '稀有':
                    print("  > [操作] 条件不满足，使用混沌石")
                    current_result = transition_currency("chaos")
                    if current_result.get("error"):
                        return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
                    continue
            return failed_map_result(f"当前物品稀有度不支持继续洗练：{rarity or '未知'}", "MAP_RARITY_UNSUPPORTED")

        # 3. 崇高石「达标后补满（默认）」模式：词缀与基底达标（或白名单放行）后再补满 6 词
        if rarity == '稀有' and exalted_enabled and exalted_timing == 'afterMatch':
            filled = fill_rare_map_affixes(current_result, slot_x, slot_y)
            if not filled.get("ok"):
                return failed_map_result(filled.get("reason"), filled.get("code", "MAP_EXALTED_READ_FAILED"))
            current_result = filled["result"]
            rarity = current_result.get("rarity", "普通").replace(" ", "")
            # 补满后复检：若补出的新词缀触发有效黑名单则重新洗练
            eval_result = evaluate_item(current_result)
            if not eval_result["passed"]:
                print(f"  > [检查] 崇高石补满后条件不再满足 ({eval_result.get('reason')})，继续洗练")
                if method == 'alchemy':
                    current_result = transition_scour_and_alchemy("alchemy")
                else:
                    current_result = transition_currency("chaos")
                if current_result.get("error"):
                    return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
                continue

        # 6. 基底和词缀都满足，进行后续处理
        via_whitelist = bool(eval_result.get("viaWhitelist"))
        if via_whitelist:
            print("  > [满足] 命中白名单词缀直接通过")
        else:
            print("  > [满足] 地图基底和词缀都符合要求")
        
        # 检查是否启用自动存仓
        auto_stash = map_config.get('autoStash', True)  # 默认启用
        
        # 7. 瓦尔宝珠逻辑（白名单直接放行时跳过瓦尔宝珠，避免瓦坏稀有词缀）
        if map_config['vaal']['enabled'] and not via_whitelist:
            print("  > [操作] 使用瓦尔宝珠")
            current_result = apply_currency_and_read("vaal", slot_x, slot_y)
            if not isinstance(current_result, dict) or current_result.get("error"):
                return failed_map_result(
                    current_result.get("error") if isinstance(current_result, dict) else "瓦尔后读取结果无效",
                    (current_result.get("errorCode") if isinstance(current_result, dict) else None) or "MAP_VAAL_READ_FAILED"
                )
            if current_result.get("unchanged"):
                detector = globals().get("detect_depleted_currency")
                depleted = detector(["vaal"]) if callable(detector) else None
                if isinstance(depleted, dict):
                    return failed_map_result(depleted["error"], depleted.get("errorCode", "CURRENCY_DEPLETED"))
                return failed_map_result(
                    f"瓦尔后未能确认当前{rolling_target_label()}状态，已安全停止避免误判",
                    "MAP_VAAL_READ_FAILED"
                )
            if not item_matches_rolling_target(current_result):
                return failed_map_result(
                    f"瓦尔后未能确认当前{rolling_target_label()}状态，已安全停止避免误判",
                    "MAP_VAAL_READ_FAILED"
                )
            if invalid_affix_count(current_result):
                return failed_map_result("瓦尔后地图词缀无法可靠识别或超过九条", "MAP_AFFIX_COUNT_INVALID")
            
            # 瓦尔后按同一套规则复检是否符合条件
            vaal_eval = evaluate_item(current_result)
            
            if vaal_eval["passed"]:
                print("  > [检查] 瓦尔后仍满足条件")
                if auto_stash:
                    print("  > [成功] 存仓")
                    if stash_item(slot_x, slot_y) is False:
                        return failed_map_result(f"当前{rolling_target_label()}自动存仓未确认完成，请检查仓库空间或切页状态", "MAP_STASH_FAILED")
                else:
                    print("  > [完成] 未启用自动存仓，不存仓")
                return completed_map_result(True)
            else:
                print(f"  > [检查] 瓦尔后不满足条件 ({vaal_eval.get('reason')})，跳过")
                return completed_map_result()
        else:
            if map_config['vaal']['enabled'] and via_whitelist:
                print("  > [白名单] 命中白名单词缀，跳过瓦尔宝珠直接保留")
            # 不瓦尔，直接存仓（如果启用自动存仓）
            if auto_stash:
                print("  > [成功] 制作完成，存仓")
                if stash_item(slot_x, slot_y) is False:
                    return failed_map_result(f"当前{rolling_target_label()}自动存仓未确认完成，请检查仓库空间或切页状态", "MAP_STASH_FAILED")
            else:
                print("  > [成功] 制作完成，但未启用自动存仓，跳过")
            return completed_map_result(True)
            
    if not is_running and fatal_error_reason:
        return failed_map_result(fatal_error_reason, "MAP_RUNTIME_STOPPED")
    return failed_map_result("地图洗练已停止", "MAP_RUNTIME_STOPPED")

def read_and_parse(x, y, allow_unchanged_text=False, verify_freshness=None, force_hover=False):
    # 辅助函数：移动鼠标，复制，等待解析
    globals()["_last_move_drift_after_set_ok"] = False
    if force_hover:
        try:
            moved = move_mouse(x, y, force_hover=True)
        except TypeError:
            moved = move_mouse(x, y)
    else:
        moved = move_mouse(x, y)
    if not moved:
        if globals().get("is_running") and not globals().get("fatal_error_reason"):
            globals()["_last_clipboard_failure_info"] = {"reason": "move-failed"}
        return False
    if verify_freshness is None:
        verify_freshness = not allow_unchanged_text
    return read_clipboard_to_file(allow_unchanged_text, verify_freshness=verify_freshness)

def check_map_base(item_data):
    """Purpose: 使用统一六项配置校验地图基底。
    Inputs: item_data(解析结果); 依赖 map_config.match 的 mandatoryStats/optionalStats。
    Outputs: bool -> 是否通过；同时打印调试信息。
    Edge cases: 缺失属性按零处理；必选与挑选冲突时取较大值且不重复计数。
    """
    match_config = map_config['match']
    if map_config.get('targetKind') == 'heist' and heist_unreadable_stats(item_data):
        return False
    valid_keys = (
        heist_valid_stat_keys()
        if map_config.get('targetKind') == 'heist' else
        ('quantity', 'rarity', 'packSize', 'deadmanSulphur')
        if map_config.get('targetKind') == 'chart'
        else ('quantity', 'rarity', 'packSize', 'atlasDrops', 'moreMaps', 'moreScarabs', 'moreThreads', 'moreCurrency')
    )
    mandatory = {
        key: dict(value) for key, value in match_config.get('mandatoryStats', {}).items()
        if key in valid_keys
    }
    optional = {
        key: dict(value) for key, value in match_config.get('optionalStats', {}).items()
        if key in valid_keys
    }
    
    # 解决冲突：如果必选和挑选有相同key，取最大值作为必选，并从挑选移除
    conflict_keys = set(mandatory.keys()) & set(optional.keys())
    for key in conflict_keys:
        if mandatory[key].get('enabled') and optional[key].get('enabled'):
            val_m = mandatory[key].get('value', 0)
            val_o = optional[key].get('value', 0)
            final_val = max(val_m, val_o)
            mandatory[key]['value'] = final_val
            # 禁用optional中的该项，避免重复计算
            optional[key]['enabled'] = False
            
    for key, config in mandatory.items():
        if not config.get('enabled'):
            continue
        target_val = config.get('value', 0)
        current_val = get_stat_value(item_data, key)
        print(f"  > [基底检查] {key}: 当前值={current_val}, 要求值={target_val}, enabled={config.get('enabled')}")
        if current_val < target_val:
            print(f"  > [基底检查] {key} 不满足要求")
            return False
                
    # 检查挑选基底
    selected_count = match_config.get('selectedCount', 1)
    match_count = 0
    
    active_options = [k for k, v in optional.items() if v.get('enabled')]
    
    if active_options:
        for key in active_options:
            config = optional[key]
            # 再次确认enabled状态（虽然active_options已经过滤了，但为了安全）
            if not config.get('enabled'):
                continue
            target_val = config.get('value', 0)
            current_val = get_stat_value(item_data, key)
            print(f"  > [基底检查] {key}: 当前值={current_val}, 要求值={target_val}, enabled={config.get('enabled')}")
            if current_val >= target_val:
                match_count += 1
                print(f"  > [基底检查] {key} 满足要求 (已匹配: {match_count}/{selected_count})")
        
        if match_count < selected_count:
            print(f"  > [基底检查] 挑选基底不满足要求 (已匹配: {match_count}/{selected_count})")
            return False
            
    return True

def validate_map_base_selection_config():
    """Purpose: 运行前与单图洗练前的配置自检，防止挑选基底包含数超过可用属性数或旧 quantity 清空后误洗空烧通货。
    Outputs: str | None -> 存在不可达/异常配置时返回中文错误说明，合法时返回 None。
    """
    match_config = (map_config or {}).get('match') or {}
    target_kind = (map_config or {}).get('targetKind')
    valid_keys = (
        heist_valid_stat_keys()
        if target_kind == 'heist' else
        ('quantity', 'rarity', 'packSize', 'deadmanSulphur')
        if target_kind == 'chart'
        else ('quantity', 'rarity', 'packSize', 'atlasDrops', 'moreMaps', 'moreScarabs', 'moreThreads', 'moreCurrency')
    )
    mandatory = {
        key: dict(value) for key, value in (match_config.get('mandatoryStats') or {}).items()
        if key in valid_keys and isinstance(value, dict)
    }
    optional = {
        key: dict(value) for key, value in (match_config.get('optionalStats') or {}).items()
        if key in valid_keys and isinstance(value, dict)
    }
    for key in set(mandatory.keys()) & set(optional.keys()):
        if mandatory[key].get('enabled') and optional[key].get('enabled'):
            optional[key]['enabled'] = False
    active_options = [k for k, v in optional.items() if v.get('enabled')]
    try:
        selected_count = int(match_config.get('selectedCount', 1) or 1)
    except Exception:
        selected_count = 1
    if active_options and selected_count > len(active_options):
        return (
            f"挑选基底包含数（{selected_count}）大于当前可用挑选属性数（{len(active_options)}），"
            "无法达标，已安全停止避免浪费通货"
        )
    if (map_config or {}).get('legacyQuantityCleared'):
        has_mandatory = any(v.get('enabled') for v in mandatory.values())
        has_terms = any(
            isinstance(term, str) and term.strip()
            for field in ('blacklist', 'requiredMods', 'whitelist')
            for term in (match_config.get(field) or [])
        )
        if not has_mandatory and not active_options and not has_terms:
            return "当前契约蓝图预设原仅配置了 3.30 已移除的物品数量，请重新配置筛选条件后再启动"
    return None

def map_term_matches(mod, term, aliases=None, _regex_cache={}):
    if aliases:
        return any(map_term_matches(value, term) for value in [mod] + list(aliases))
    if not term:
        return False
    if '#' not in term:
        return term in mod
    if not _regex_cache:
        import re
        _regex_cache["range"] = re.compile(r'([+-]?\d+(?:\.\d+)?)\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)')
        _regex_cache["neg_range"] = re.compile(r'\(-(\d+(?:\.\d+)?)\s*[—–-]\s*-(\d+(?:\.\d+)?)\)')
        _regex_cache["pos_range"] = re.compile(r'\(\+(\d+(?:\.\d+)?)\s*[—–-]\s*\+(\d+(?:\.\d+)?)\)')
        _regex_cache["num"] = re.compile(r'\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?')
        _regex_cache["unsigned_hash"] = re.compile(r'(?<![+-])#')
        _regex_cache["token_split"] = re.compile(r'([+-]?#)')
        _regex_cache["term_regex"] = {}
    range_re = _regex_cache["range"]
    neg_range_re = _regex_cache["neg_range"]
    pos_range_re = _regex_cache["pos_range"]
    num_re = _regex_cache["num"]
    def shape(value):
        value = ' '.join(str(value).split())
        value = range_re.sub(r'\1', value)
        value = neg_range_re.sub('-#', value)
        value = pos_range_re.sub('+#', value)
        return num_re.sub('#', value)
    mod_shape = shape(mod)
    term_shape = shape(term)
    if mod_shape == term_shape:
        return True
    if not _regex_cache["unsigned_hash"].search(term_shape):
        return False
    term_regex_cache = _regex_cache["term_regex"]
    compiled = term_regex_cache.get(term_shape)
    if compiled is None:
        import re
        parts = _regex_cache["token_split"].split(term_shape)
        pattern = ''.join('[+-]?#' if part == '#' else re.escape(part) for part in parts)
        compiled = re.compile(f'^{pattern}$')
        if len(term_regex_cache) >= 512:
            term_regex_cache.clear()
        term_regex_cache[term_shape] = compiled
    return bool(compiled.match(mod_shape))

def expanded_map_terms(term):
    if not term:
        return []
    expansions = (map_config.get('match') or {}).get('termExpansions') or {}
    candidates = expansions.get(term)
    if isinstance(candidates, list) and candidates:
        return [item for item in candidates if item]
    return [term]

def map_rule_matches(mod, term, aliases=None):
    return any(map_term_matches(mod, candidate, aliases) for candidate in expanded_map_terms(term))

def _map_term_matches_any(item_data, raw_term):
    if not isinstance(raw_term, str) or not raw_term.strip():
        return False
    explicit_mods = item_data.get('explicitMods', [])
    aliases_map = item_data.get('modTextAliases') or {}
    for mod in explicit_mods:
        if map_rule_matches(mod, raw_term, aliases_map.get(mod)):
            return True
    return False

def has_map_whitelist_match(item_data):
    match_config = map_config.get('match') or {}
    whitelist = match_config.get('whitelist') or []
    return any(_map_term_matches_any(item_data, term) for term in whitelist)

def has_map_blacklist_match(item_data):
    match_config = map_config.get('match') or {}
    blacklist = match_config.get('blacklist') or []
    return any(_map_term_matches_any(item_data, term) for term in blacklist)

def check_map_required_mods(item_data):
    match_config = map_config.get('match') or {}
    raw_required = match_config.get('requiredMods') or []
    seen = []
    for term in raw_required:
        if isinstance(term, str) and term.strip() and term not in seen:
            seen.append(term)
    if not seen:
        return True
    mode = 'atLeast' if match_config.get('requiredMode') == 'atLeast' else 'all'
    matched = sum(1 for term in seen if _map_term_matches_any(item_data, term))
    if mode == 'atLeast':
        try:
            count = int(match_config.get('requiredCount') or 1)
        except Exception:
            count = 1
        needed = min(max(1, count), len(seen))
    else:
        needed = len(seen)
    return matched >= needed

def should_fill_exalted_before_base(item_data):
    """Purpose: 崇高石「补满冲基底」模式下的前置保护：
    绝不对有效黑名单图或必出词缀未达标的图消耗崇高石；命中有效白名单或（无黑名单且必出词缀已出）时允许补满。
    """
    match_config = map_config.get('match') or {}
    list_priority = 'blacklist' if match_config.get('listPriority') == 'blacklist' else 'whitelist'
    wl = has_map_whitelist_match(item_data)
    bl = has_map_blacklist_match(item_data)
    if list_priority == 'blacklist':
        if bl:
            return False
        if wl:
            return True
    else:
        if wl:
            return True
        if bl:
            return False
    return check_map_required_mods(item_data)

def check_map_mods(item_data):
    """Purpose: 按 listPriority 校验黑白名单与必出词缀。
    Inputs: item_data.explicitMods；map_config.match.listPriority / blacklist / whitelist / requiredMods。
    Outputs: bool -> 词缀侧是否通过。
    """
    match_config = map_config.get('match') or {}
    list_priority = 'blacklist' if match_config.get('listPriority') == 'blacklist' else 'whitelist'
    wl = has_map_whitelist_match(item_data)
    bl = has_map_blacklist_match(item_data)

    if list_priority == 'blacklist':
        if bl:
            return False
        if wl:
            print("  > [匹配] 命中白名单词缀")
            return True
    else:
        if wl:
            print("  > [匹配] 命中白名单词缀")
            return True
        if bl:
            return False

    return check_map_required_mods(item_data)

def evaluate_map_requirements(item_data):
    """Purpose: 统一评估地图/契约蓝图/海图是否满足要求，区分白名单放行与常规达标。"""
    match_config = map_config.get('match') or {}
    list_priority = 'blacklist' if match_config.get('listPriority') == 'blacklist' else 'whitelist'
    wl = has_map_whitelist_match(item_data)
    bl = has_map_blacklist_match(item_data)

    if list_priority == 'blacklist':
        if bl:
            return {"passed": False, "viaWhitelist": False, "reason": "blacklist"}
        if wl:
            return {"passed": True, "viaWhitelist": True, "reason": "whitelist"}
    else:
        if wl:
            return {"passed": True, "viaWhitelist": True, "reason": "whitelist"}
        if bl:
            return {"passed": False, "viaWhitelist": False, "reason": "blacklist"}

    if not check_map_base(item_data):
        return {"passed": False, "viaWhitelist": False, "reason": "base"}
    if not check_map_mods(item_data):
        return {"passed": False, "viaWhitelist": False, "reason": "mods"}
    return {"passed": True, "viaWhitelist": False, "reason": "all"}

def count_affix_stats(item_data):
    # 统计黑白名单词缀出现次数
    match_config = map_config.get('match') or {}
    explicit_mods = item_data.get('explicitMods', [])
    
    blacklist_stats = {}
    whitelist_stats = {}
    
    # 统计黑名单词缀拦截次数
    blacklist = match_config.get('blacklist', [])
    for mod in explicit_mods:
        for black_term in blacklist:
            if black_term and map_rule_matches(mod, black_term, item_data.get('modTextAliases', {}).get(mod)):
                blacklist_stats[black_term] = blacklist_stats.get(black_term, 0) + 1
                break  # 每个词缀只统计一次
    
    # 统计白名单词缀通过次数
    whitelist = match_config.get('whitelist', [])
    if whitelist:
        for mod in explicit_mods:
            for white_term in whitelist:
                if white_term and map_rule_matches(mod, white_term, item_data.get('modTextAliases', {}).get(mod)):
                    whitelist_stats[white_term] = whitelist_stats.get(white_term, 0) + 1
                    break  # 每个词缀只统计一次
    
    return blacklist_stats, whitelist_stats

def check_map_requirements(item_data):
    return evaluate_map_requirements(item_data)["passed"]

def heist_valid_stat_keys():
    # PoE 3.30 双服契约蓝图统一移除物品数量属性，保留四项有效属性。
    return ('rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements')

def heist_unreadable_stats(item_data):
    keys = heist_valid_stat_keys()
    stats = item_data.get('heistStats') or {}
    match = map_config.get('match', {})
    return [key for key in keys if any(match.get(group, {}).get(key, {}).get('enabled') for group in ('mandatoryStats', 'optionalStats')) and (not isinstance(stats.get(key), (int, float)) or isinstance(stats.get(key), bool))]

def get_stat_value(item_data, key):
    if map_config.get('targetKind') == 'heist':
        return (item_data.get('heistStats') or {}).get(key, 0)

    # 从item_data中提取属性值
    # key映射: quantity -> itemQuantity, rarity -> itemRarity, packSize -> monsterPackSize
    val = 0
    # 尝试直接从顶层属性获取 (解析器可能已经解析好)
    if key in item_data and isinstance(item_data[key], (int, float)):
        return int(item_data[key])
        
    if key == 'quantity':
        val = int(item_data.get('itemQuantity', 0))
        # 兼容旧的解析字段名
        if val == 0: val = int(item_data.get('quantity', 0))
    elif key == 'rarity':
        val = int(item_data.get('itemRarity', 0))
        if val == 0: val = int(item_data.get('rarity_val', 0)) # rarity通常是字符串，但也可能解析了数值
    elif key == 'packSize':
        val = int(item_data.get('monsterPackSize', 0))
        if val == 0: val = int(item_data.get('packSize', 0))
    elif key == 'deadmanSulphur':
        val = int(item_data.get('deadmanSulphur', 0))
    elif key == 'moreMaps':
        val = int(item_data.get('moreMaps', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if ('地图' in mod or '地圖' in mod) and '掉落' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreScarabs':
        val = int(item_data.get('moreScarabs', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '圣甲虫' in mod or '聖甲蟲' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreThreads':
        val = int(item_data.get('moreThreads', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '丝线' in mod or '絲線' in mod or '綢帶' in mod or '绸带' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'atlasDrops':
        val = int(item_data.get('atlasDrops', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '异界掉落' in mod or '异界图鉴掉落' in mod or '異界掉落' in mod or '輿圖掉落' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreCurrency':
        val = int(item_data.get('moreCurrency', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '通货' in mod or '通貨' in mod:
                    val = max(val, extract_number(mod))
                
    return val

def extract_number(text):
    import re
    nums = re.findall(r'\d+', text)
    if nums:
        return int(nums[0])
    return 0

def main(argv=None):
    global is_running
    parser = argparse.ArgumentParser(description="流放助手地图/海图/契约洗练自动化脚本")
    parser.add_argument("--config", required=True, help="结构化 JSON 运行配置文件路径")
    args = parser.parse_args(argv)

    print("=" * 60)
    print("[启动] Python洗图脚本开始执行")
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
        print("[启动] 准备调用start_map_rolling()...")
        start_map_rolling()
        if fatal_error_reason:
            return 2
        print("[系统] 脚本执行结束")
        return 0
    except KeyboardInterrupt:
        print("\n[停止] 用户中断")
        is_running = False
        return 0
    except Exception as e:
        print(f"\n[错误] 执行出错: {e}")
        import traceback
        traceback.print_exc()
        return 1
    finally:
        if not globals().get("_speed_profile_summary_emitted"):
            adaptive_ctrl = globals().get("_adaptive_hover_controller")
            if adaptive_ctrl is not None:
                summary = adaptive_ctrl.summary(globals().get("_timing_environment_key", "default"), operationType="map")
                if summary:
                    globals()["_speed_profile_summary_emitted"] = True
                    print("EVENT " + json.dumps({
                        "event": "automation-speed-profile-summary",
                        "mode": "map",
                        "speedProfileSummary": summary,
                    }, ensure_ascii=False), flush=True)
        _stop_pynput_stop_hotkey()
        watchdog.stop()
        release_shift_if_held()


if __name__ == "__main__":
    raise SystemExit(main())
