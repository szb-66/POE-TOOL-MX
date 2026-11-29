#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# Purpose: 自动合成/制作流程脚本，驱动鼠标键盘按配置执行，输出中间日志。
# Inputs: 前端模板填充的坐标/延迟/策略配置，游戏窗口坐标；pynput、winsound 等依赖。
# Outputs: 控制鼠标键盘完成制作步骤，写入结果文件（如有），打印日志；可播放提示音。
# Preconditions: 前端已生成配置并传入模板；游戏窗口在预期位置；依赖已安装且具备权限。
# Edge cases: Windows API 不可用时回退到 pynput；依赖缺失会提前退出；部分 I/O/操作失败当前策略仅告警。
# 生成时间: {{GEN_DATE}}

# 立即输出启动信息（在任何导入之前）
print("=" * 60)
print("[启动] Python脚本开始执行")
print("=" * 60)

import sys
import io


{{DPI_AWARENESS}}

# 设置标准输出为UTF-8编码，避免Windows GBK编码问题
# 强制所有平台使用UTF-8，确保一致性
try:
    if sys.version_info >= (3, 7):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    elif sys.platform == 'win32':
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')
except Exception as e:
    # 如果设置失败，打印警告但不中断执行
    print(f"[警告] 设置UTF-8编码失败: {e}")

# 立即刷新输出
sys.stdout.flush()
sys.stderr.flush()

print("[启动] 正在导入依赖包...")

# 尝试导入必要的包
try:
    import time
    import json
    import os
    import signal
    import unicodedata
    print("[启动] 基础模块导入成功")
except ImportError as e:
    print(f"[错误] 基础模块导入失败: {e}")
    sys.exit(1)

try:
    from pynput import mouse, keyboard
    from pynput.mouse import Button
    from pynput.keyboard import Key
    print("[启动] pynput模块导入成功")
except ImportError as e:
    print(f"[错误] pynput模块导入失败: {e}")
    print("[提示] 请运行: pip install pynput")
    sys.exit(1)

try:
    import pyperclip
    print("[启动] pyperclip模块导入成功")
except ImportError as e:
    print(f"[错误] pyperclip模块导入失败: {e}")
    print("[提示] 请运行: pip install pyperclip")
    sys.exit(1)

# 导入winsound模块用于播放提示音（仅限Windows）
try:
    if sys.platform == 'win32':
        import winsound
        print("[启动] winsound模块导入成功")
except ImportError:
    print("[警告] 无法导入winsound模块，提示音功能将不可用")

print("[启动] 所有依赖包导入成功")
sys.stdout.flush()

# 全局变量
is_running = False

# 播放提示音函数
def play_success_sound():
    """播放制作完成提示音"""
    try:
        if sys.platform == 'win32' and 'winsound' in sys.modules:
            # 播放系统默认提示音
            winsound.MessageBeep(winsound.MB_OK)
            # 或者播放指定频率的声音（如果系统声音不可用）
            # winsound.Beep(1000, 200) # 1000Hz, 200ms
            print("[提示] 播放完成提示音")
    except Exception as e:
        print(f"[警告] 播放提示音失败: {e}")

error_sound_played = False

def play_error_sound():
    """预检失败时只播放一次系统警告音。"""
    global error_sound_played
    if error_sound_played:
        return
    error_sound_played = True
    try:
        if sys.platform == 'win32' and 'winsound' in sys.modules:
            winsound.MessageBeep(winsound.MB_ICONHAND)
    except Exception as e:
        print(f"[警告] 播放错误提示音失败: {e}")

# Windows API鼠标控制（用于解决DPI缩放问题）
use_windows_api = False
dpi_scale_factor = {{DPI_SCALE_FACTOR}}
GetClipboardSequenceNumber = None
try:
    if sys.platform == 'win32':
        import ctypes
        from ctypes import wintypes
        
        # Windows API函数
        user32 = ctypes.windll.user32
        SetCursorPos = user32.SetCursorPos
        SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        SetCursorPos.restype = wintypes.BOOL
        
        GetCursorPos = user32.GetCursorPos
        # 使用wintypes.POINT避免与pynput内部的POINT类冲突
        # 如果wintypes没有POINT，则创建自定义结构
        try:
            WinCursorPoint = wintypes.POINT
        except AttributeError:
            class WinCursorPoint(ctypes.Structure):
                _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]
        GetCursorPos.argtypes = [ctypes.POINTER(WinCursorPoint)]
        GetCursorPos.restype = wintypes.BOOL

        try:
            GetClipboardSequenceNumber = user32.GetClipboardSequenceNumber
            GetClipboardSequenceNumber.restype = ctypes.c_uint
            GetClipboardSequenceNumber.argtypes = []
            print("[Windows API] 已启用GetClipboardSequenceNumber")
        except Exception as e:
            print(f"[警告] 无法初始化GetClipboardSequenceNumber: {e}")
            GetClipboardSequenceNumber = None
        
        # Windows API 主路径使用物理像素；该倍率仅供 pynput 回退路径换算。
        try:
            print(f"[DPI] 当前有效缩放: {dpi_scale_factor * 100:.0f}%")
            
            use_windows_api = True
            print("[Windows API] 已启用Windows API鼠标控制")
        except Exception as e:
            print(f"[警告] 无法初始化Windows API: {e}")
            print("[Windows API] 将使用pynput进行鼠标控制")
            use_windows_api = False
    else:
        print("[Windows API] 非Windows系统，使用pynput进行鼠标控制")
except Exception as e:
    print(f"[警告] Windows API初始化失败: {e}")
    print("[Windows API] 将使用pynput进行鼠标控制")
    use_windows_api = False

# 信号处理函数，用于优雅退出
def signal_handler(signum, frame):
    global is_running
    print("\n[停止] 收到终止信号，正在停止脚本...")
    is_running = False
    sys.exit(0)

# 注册信号处理器（Windows 上可能不支持，但尝试注册）
try:
    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)
except:
    # Windows 上可能不支持某些信号
    pass

item_info_file = r"{{ITEM_INFO_FILE}}"
item_info_result_file = r"{{ITEM_INFO_RESULT_FILE}}"
parse_request_sequence = 0
pending_parse_request_id = None
_pipe_response_queue = None
_pipe_reader_started = False


def _ensure_pipe_reader():
    global _pipe_response_queue, _pipe_reader_started
    if _pipe_reader_started:
        return _pipe_response_queue
    import queue
    import threading
    _pipe_response_queue = queue.Queue()
    _pipe_reader_started = True

    def _reader():
        try:
            while True:
                line = sys.stdin.readline()
                if not line:
                    _pipe_response_queue.put({"__eof__": True})
                    break
                text = line.strip()
                if text.startswith("PARSE_RES "):
                    try:
                        _pipe_response_queue.put(json.loads(text[10:]))
                    except Exception as exc:
                        _pipe_response_queue.put({"error": f"管道 JSON 解析失败: {exc}"})
        except Exception as exc:
            _pipe_response_queue.put({"__eof__": True, "error": str(exc)})

    thread = threading.Thread(target=_reader, daemon=True)
    thread.start()
    return _pipe_response_queue


def _use_pipe_parse():
    return os.environ.get("POE_PARSE_TRANSPORT") == "pipe"

# 自动操作等待（生成脚本时已将毫秒转换为秒）
mouse_move_delay = {{DELAY_MOUSE_MOVE}}

# 固定时序（生成脚本时填充）
MODIFIER_SETTLE_SECONDS = float({{MODIFIER_SETTLE_MS}}) / 1000.0
KEY_HOLD_SECONDS = float({{KEY_HOLD_MS}}) / 1000.0
BUTTON_HOLD_SECONDS = float({{BUTTON_HOLD_MS}}) / 1000.0
RELEASE_SETTLE_SECONDS = float({{RELEASE_SETTLE_MS}}) / 1000.0
CLIPBOARD_RESPONSE_MIN_SECONDS = float({{CLIPBOARD_CONFIRM_MS}}) / 1000.0
STASH_TAB_SETTLE_SECONDS = float({{STASH_TAB_SETTLE_MS}}) / 1000.0
STASH_SETTLE_SECONDS = float({{STASH_SETTLE_MS}}) / 1000.0

# 复制成功（有序列号证据）但文本未变化的哨兵：区别于"没有复制到内容"
CLIPBOARD_TEXT_UNCHANGED = "__CLIPBOARD_TEXT_UNCHANGED__"
POST_CURRENCY_SETTLE_MIN_SECONDS = 0.08
POST_CURRENCY_SETTLE_MAX_SECONDS = 0.20
POST_CURRENCY_SETTLE_STEP_SECONDS = 0.03
ACTION_RETRY_BACKOFF_SECONDS = 0.12
MAX_CONSECUTIVE_ACTION_FAILURES = 5
_post_currency_settle_seconds = None
FOCUS_ACTIVATION_MIN_SECONDS = 0.2
FOREGROUND_POLL_INTERVAL_SECONDS = 0.05
SELECTOR_PROCESS_POLL_INTERVAL_SECONDS = 0.05

# 通货坐标（确保坐标值为整数）
currency_positions = {{CURRENCY_POSITIONS}}
required_currency_types = {{REQUIRED_CURRENCY_TYPES}}
localization_snapshot = json.loads({{LOCALIZATION_SNAPSHOT_JSON}})
currency_expected_names = {{CURRENCY_EXPECTED_NAMES}}
verified_currency_types = set()
currency_remaining_counts = {}
last_currency_error = None
_last_accepted_item_text = None
_consecutive_identical_item_reads = 0
specialized_essence_remaining = None
specialized_essence_name = ""
fatal_error_reason = None
foreground_failure_emitted = False
crafting_operation_session_id = f"items-{os.getpid()}-{time.time_ns()}"
stash_tab_selection = json.loads({{STASH_TAB_SELECTION_JSON}})
batch_config = json.loads({{BATCH_CONFIG_JSON}})
affix_item_level_requirements = list(batch_config.get("affixItemLevelRequirements") or [])
batch_completed_ids = list(dict.fromkeys(batch_config.get("completedIds") or []))
batch_skipped_ids = list(dict.fromkeys(batch_config.get("skippedIds") or []))
batch_skipped_items = []
batch_auto_scan_total = 0
batch_current_target = None
last_item_skip_info = None
stash_tab_selector_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "stash_tab_selector.py")
GAME_WINDOW_TITLES = ("流放之路", "Path of Exile")
_game_window_titles_cache = GAME_WINDOW_TITLES
_game_window_titles_mtime_ns = None
GAME_WINDOW_PROCESS_NAMES = ("PathOfExile.exe", "PathOfExile_x64.exe", "PathOfExileSteam.exe", "PathOfExile_x64Steam.exe", "PathOfExileEGS.exe", "PathOfExile_x64EGS.exe")
_game_window_process_names_cache = GAME_WINDOW_PROCESS_NAMES
_game_window_process_names_mtime_ns = None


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
    return window_process_name(hwnd) in {name.casefold() for name in game_window_process_names()}

# 物品位置坐标（确保坐标值为整数）
item_position = {{ITEM_POSITION}}
action_position = {{ACTION_POSITION}}
crafting_kind = "{{CRAFTING_KIND}}"

# 创建鼠标和键盘控制器
mouse_controller = mouse.Controller()
keyboard_controller = keyboard.Controller()

def is_game_foreground():
    if sys.platform != "win32":
        return False
    try:
        return window_matches_game(user32.GetForegroundWindow())
    except Exception:
        return False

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
    "boots": {"鞋子", "长靴", "鞋", "長靴"},
    "shield": {"盾", "盾牌"},
    "oneHandWeapon": {"爪", "匕首", "符文匕首", "符紋匕首", "法杖", "单手剑", "單手劍", "细剑", "細劍", "单手斧", "單手斧", "单手锤", "單手錘", "短杖", "权杖", "權杖"},
    "twoHandWeapon": {"双手剑", "雙手劍", "双手斧", "雙手斧", "双手锤", "雙手錘", "长杖", "長杖", "战杖", "戰杖", "征戰長杖"},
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
    global item_position, batch_current_target, batch_auto_scan_total, last_item_skip_info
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

    occupied = set()
    batch_auto_scan_total = 0
    for col in range(12):
        for row in range(5):
            if not is_running:
                return False
            if (col, row) in occupied:
                continue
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
            copied = capture_clipboard_text(allow_unchanged_text=True)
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
        return bool(batch_config.get("categoryIds"))
    handled = set(batch_completed_ids) | set(batch_skipped_ids)
    targets = [
        target for target in list(batch_config.get("targets") or [])
        if target.get("id") not in handled
    ]
    if not targets:
        return fail_batch_preflight(None, "当前批次没有可制作物品", "BATCH_EMPTY")
    return True

# 主函数
def start_crafting():
    # 开始制作
    global is_running, fatal_error_reason, item_position, batch_current_target, last_item_skip_info, _post_currency_settle_seconds, last_currency_error, _last_accepted_item_text, _consecutive_identical_item_reads, specialized_essence_remaining, specialized_essence_name
    is_running = True
    _post_currency_settle_seconds = None
    last_currency_error = None
    _last_accepted_item_text = None
    _consecutive_identical_item_reads = 0
    specialized_essence_remaining = None
    specialized_essence_name = ""
    if "verified_currency_types" in globals():
        verified_currency_types.clear()
    if "currency_remaining_counts" in globals():
        currency_remaining_counts.clear()
    
    # 注册停止快捷键监听
    try:
        # 停止快捷键回调
        def on_stop_hotkey():
            global is_running
            print("\n[快捷键] 监测到停止快捷键 ({{STOP_SHORTCUT}})")
            print("EVENT " + json.dumps({
                "event": "crafting-manual-stopped", "mode": "items",
                "craftingKind": globals().get("crafting_kind", "general"),
                "termination": "manual", "reason": "用户主动停止制作"
            }, ensure_ascii=False), flush=True)
            is_running = False
            # 强制释放所有键
            release_all_keys()
            
        # 启动监听 (后台线程)
        hotkey_listener = keyboard.GlobalHotKeys({
            '{{PYNPUT_STOP_SHORTCUT}}': on_stop_hotkey
        })
        hotkey_listener.start()
        print(f"[启动] 停止快捷键监听已启动: {{STOP_SHORTCUT}}")
    except Exception as e:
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
            "termination": "abnormal", "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        return False
    
    # 检查物品位置是否配置（批量模式下由各格坐标决定）
    if not batch_config.get("enabled") and item_position['x'] == 0 and item_position['y'] == 0:
        print("[错误] 物品位置未配置，请先在设置中配置物品位置坐标")
        is_running = False
        return
    
    if not batch_config.get("enabled") and (item_position['x'] > 5000 or item_position['y'] > 5000):
        print(f"[警告] 物品位置坐标异常: ({item_position['x']}, {item_position['y']})")
        print("[提示] 请检查坐标配置是否正确")
    
    # 检查是否有启用的模块
    affix_enabled = {{ENABLE_AFFIX}}
    socket_enabled = {{ENABLE_SOCKET}}
    eldritch_enabled = {{ENABLE_ELDRITCH}}
    
    print(f"[配置] 词缀匹配模块: {'启用' if affix_enabled else '禁用'}")
    print(f"[配置] 插槽制作模块: {'启用' if socket_enabled else '禁用'}")
    print(f"[配置] 古灵隐式模块: {'启用' if eldritch_enabled else '禁用'}")
    
    if not affix_enabled and not socket_enabled and not eldritch_enabled:
        print("[错误] 请至少启用一个制作模块")
        is_running = False
        return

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
    print("EVENT " + json.dumps({
        "event": "crafting-completed", "mode": "items", "craftingKind": crafting_kind, "termination": "completed"
    }, ensure_ascii=False), flush=True)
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
        # 高阶点金等词缀操作会改变插槽，不能沿用制作前的达标状态。
        latest_result = read_current_item(allow_unchanged_text=True)
        if not isinstance(latest_result, dict) or latest_result.get("error"):
            reason = latest_result.get("error") if isinstance(latest_result, dict) else "无效解析结果"
            code = latest_result.get("errorCode") if isinstance(latest_result, dict) else None
            return fail_item_runtime(f"插槽制作前无法读取当前物品：{reason}", code or "ITEM_READ_FAILED")
        initial_item_result = latest_result
    if socket_enabled and not craft_sockets(initial_item_result):
        return False
    return True

{{AFFIX_CRAFTING_FUNC}}

{{SPECIALIZED_CRAFTING_FUNC}}

{{ELDRITCH_CRAFTING_FUNC}}

{{SOCKET_CRAFTING_FUNC}}

# 辅助函数
def get_cursor_pos_windows_api():
    # 使用Windows API获取鼠标位置
    global use_windows_api
    try:
        if not use_windows_api:
            return None
        # 检查必要变量是否定义
        if 'WinCursorPoint' not in globals() or 'GetCursorPos' not in globals():
            return None
        
        point = WinCursorPoint()
        result = GetCursorPos(ctypes.byref(point))
        
        if result:
            return (point.x, point.y)
        
        return None
    except Exception as e:
        # 如果Windows API失败，禁用Windows API并回退到pynput
        print(f"[警告] Windows API获取鼠标位置失败: {e}")
        print("[Windows API] 将禁用Windows API，回退到pynput")
        use_windows_api = False
        return None

def set_cursor_pos_windows_api(x, y):
    # 使用Windows API设置鼠标位置
    global use_windows_api
    try:
        if not use_windows_api:
            return False
        # 检查必要变量是否定义
        if 'SetCursorPos' not in globals():
            return False
            
        result = SetCursorPos(int(x), int(y))
        return bool(result)
    except Exception as e:
        # 如果Windows API失败，禁用Windows API并回退到pynput
        print(f"[警告] Windows API设置鼠标位置失败: {e}")
        print("[Windows API] 将禁用Windows API，回退到pynput")
        use_windows_api = False
        return False

# 当前持有的通货类型
current_currency_type = None
# Shift键状态
is_shift_held = False

def release_all_keys():
    # 释放所有可能的修饰键
    try:
        keyboard_controller.release(Key.shift)
        keyboard_controller.release(Key.ctrl)
        keyboard_controller.release(Key.alt)
        keyboard_controller.release(Key.shift_l)
        keyboard_controller.release(Key.shift_r)
        keyboard_controller.release(Key.ctrl_l)
        keyboard_controller.release(Key.ctrl_r)
        keyboard_controller.release(Key.alt_l)
        keyboard_controller.release(Key.alt_r)
    except:
        pass

def release_shift_if_held():
    # 如果Shift被按下，则释放
    global is_shift_held
    release_all_keys()
    is_shift_held = False
    time.sleep(RELEASE_SETTLE_SECONDS)

def parse_currency_stack_size(clipboard_text, _stack_re_cache={}):
    """从剪贴板通货文本中解析当前堆叠数量（支持简中/繁中/英文及千分位逗号）。"""
    if not clipboard_text:
        return None
    if not _stack_re_cache:
        import re
        _stack_re_cache["re"] = re.compile(r"(?:堆叠数量|堆疊數量|Stack Size)\s*[:：]\s*([\d,]+)")
    match = _stack_re_cache["re"].search(str(clipboard_text))
    if not match:
        return None
    try:
        return max(0, int(match.group(1).replace(",", "")))
    except Exception:
        return None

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
    if not currency or GetClipboardSequenceNumber is None:
        return {"available": True, "depleted": False, "uncertain": True}
    pos = currency_positions.get(currency)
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
        currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0}
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            currency_remaining_counts[currency] = 0
            return {"available": False, "depleted": True, "remaining": 0}
    except Exception:
        return {"available": True, "depleted": False, "uncertain": True}
    actual = detected_item_name(copied_item_header(clipboard_text))
    if not currency_identity_matches(currency, actual):
        currency_remaining_counts[currency] = 0
        return {"available": False, "depleted": True, "remaining": 0, "actual": actual}
    remaining = parse_currency_stack_size(clipboard_text)
    if remaining is not None:
        currency_remaining_counts[currency] = remaining
        if remaining <= 0:
            return {"available": False, "depleted": True, "remaining": 0}
    return {"available": True, "depleted": False, "remaining": remaining}

def ensure_currency_available(currency):
    """第一层拦截：仅在内存追踪库存归零时实时复核通货格，正常有库存时 O(1) 零开销放行。"""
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

def check_identical_read_depletion(currency, threshold=3):
    """插槽/古灵等允许同文本的流程：连续多次读取到完全相同物品文本时反查通货格，真耗尽则停机，仅随机撞同则刷新库存继续。"""
    global _consecutive_identical_item_reads
    if _consecutive_identical_item_reads < max(1, int(threshold)):
        return False
    _consecutive_identical_item_reads = 0
    return bool(detect_depleted_currency([currency]))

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
    actual = normalized_copied_item_name(detected_item_name(copied_item_header(clipboard_text)))
    expected_name = str(globals().get("specialized_essence_name") or "").strip()
    if expected_name and actual != expected_name:
        specialized_essence_remaining = 0
        return {"available": False, "depleted": True, "remaining": 0, "actual": actual}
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
    clipboard_text = send_copy_command(sequence_before, before_text, allow_unchanged_text=True)
    if not clipboard_text:
        return False
    try:
        if GetClipboardSequenceNumber() == sequence_before:
            return False
    except Exception:
        return False
    actual = detected_item_name(copied_item_header(clipboard_text))
    if currency_identity_matches(currency, actual):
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
    process = None
    config_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"stash_tab_selector_{mode}.json")
    selector_output_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"stash_tab_selector_{mode}.log")
    selector_timeout_seconds = 120.0 if stash_tab_selection.get("hasScrollbar") else 30.0
    try:
        import subprocess
        config = dict(stash_tab_selection)
        config["targetName"] = str((config.get("names") or {}).get("currency") or "")
        with open(config_path, "w", encoding="utf-8") as handle:
            json.dump(config, handle, ensure_ascii=False)
        timed_out = False
        with open(selector_output_path, "w+", encoding="utf-8", errors="replace") as selector_output:
            process = subprocess.Popen(
                [sys.executable, stash_tab_selector_path, "--mode", "select", "--config", config_path],
                stdout=selector_output, stderr=subprocess.STDOUT,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            )
            deadline = time.monotonic() + selector_timeout_seconds
            while is_running and process.poll() is None:
                if time.monotonic() >= deadline:
                    timed_out = True
                    break
                time.sleep(SELECTOR_PROCESS_POLL_INTERVAL_SECONDS)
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
        if timed_out:
            response = {
                "success": False, "code": "selector-timeout",
                "reason": f"仓库页识别超过 {selector_timeout_seconds:.0f} 秒，已停止；请检查框选区域和滚动条设置"
            }
        else:
            line = next((line for line in reversed(selector_output_text.splitlines()) if line.startswith("RESULT ")), "")
            diagnostic = "\n".join(selector_output_text.splitlines()[-8:]).strip()
            response = json.loads(line[7:]) if line else {
                "success": False, "reason": diagnostic or "识别器没有返回结果"
            }
        if not is_running and not timed_out:
            release_all_keys()
            return False
    except Exception as error:
        response = {"success": False, "reason": f"仓库页识别器启动失败：{error}", "code": "selector-startup-failed"}
    if not response.get("success"):
        fatal_error_reason = response.get("reason") or "仓库页自动选择失败"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "stash-tab-selection-failed", "mode": mode,
            "craftingKind": globals().get("crafting_kind", "general"),
            "termination": "abnormal",
            "code": response.get("code", "selection-failed"), "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        play_error_sound()
        return False
    print("EVENT " + json.dumps({
        "event": "stash-tab-selection-succeeded", "mode": mode,
        "craftingKind": globals().get("crafting_kind", "general"),
        "targetName": response.get("targetName"), "scrollStep": response.get("scrollStep", 0)
    }, ensure_ascii=False), flush=True)
    return True

CURRENCY_NAMES = {
    "alteration": "改造石",
    "augmentation": "增幅石",
    "regal": "富豪石",
    "chaos": "混沌石",
    "exalted": "崇高石",
    "alchemy": "点金石",
    "binding": "高阶点金石",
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
    "exceptional-eldritch-ichor": "卓越古灵溶液"
}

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

def copied_item_header(text):
    lines = []
    for raw_line in str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw_line.strip()
        if len(line) >= 4 and set(line) == {"-"}:
            break
        if line:
            lines.append(line)
    return lines

def detected_item_name(header_lines):
    candidates = [
        line for line in header_lines
        if ":" not in line and "：" not in line
    ]
    return candidates[-1] if candidates else "未检测到物品"

def normalized_copied_item_name(actual):
    import re
    return re.sub(r'(?:\s*(?:\[[^\]]*\]|\([^()]*★[^()]*\)))+\s*$', '', str(actual)).strip()


def currency_identity_matches(currency, actual):
    expected = globals().get("currency_expected_names", {}).get(currency, CURRENCY_NAMES.get(currency))
    name = normalized_copied_item_name(actual)
    return bool(expected) and name in (expected if isinstance(expected, list) else [expected])

def currency_expected_label(currency):
    primary = CURRENCY_NAMES.get(currency, currency)
    names = globals().get("currency_expected_names", {}).get(currency)
    names = names if isinstance(names, (list, tuple)) else [names]
    alternatives = [str(name) for name in names if name and str(name) != primary][:3]
    return f"{primary}（{' / '.join(alternatives)}）" if alternatives else primary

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
        "failureCode": failure_code,
        "configurationIssueId": f"currency.{currency}",
        "reason": reason
    }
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
        clipboard_text = send_copy_command(
            sequence_before,
            before_text,
            allow_unchanged_text=True
        )
        if not clipboard_text:
            return fail_currency_preflight(currency, f"无法复制{expected}位置的物品信息", failure_code="CURRENCY_NOT_FOUND")
        try:
            sequence_after = GetClipboardSequenceNumber()
        except Exception:
            return fail_currency_preflight(
                currency,
                f"无法读取{expected}复制后的剪贴板序列号，已停止制作",
                failure_code="CLIPBOARD_UNAVAILABLE"
            )
        if sequence_after == sequence_before:
            return fail_currency_preflight(
                currency,
                f"{expected}坐标下没有可复制物品，请确认已切换到正确仓库页",
                failure_code="CURRENCY_NOT_FOUND"
            )

        header = copied_item_header(clipboard_text)
        actual = detected_item_name(header)
        if not currency_identity_matches(currency, actual):
            return fail_currency_preflight(
                currency,
                f"通货位置错误：需要{currency_expected_label(currency)}，实际检测到{actual}",
                actual,
                failure_code="CURRENCY_TYPE_MISMATCH"
            )
        verified_currency_types.add(currency)
        recorder = globals().get("record_currency_stack_size")
        if callable(recorder):
            recorder(currency, clipboard_text)
        print(f"[预检] {expected}验证通过")

    print("EVENT " + json.dumps({
        "event": "currency-preflight-succeeded",
        "mode": "items",
        "craftingKind": globals().get("crafting_kind", "general"),
        "currencies": required_currency_types
    }, ensure_ascii=False), flush=True)
    print("[预检] 固定通货全部验证通过，开始正式制作")
    return True

def current_post_currency_settle_seconds():
    """返回本次制作会话的通货生效等待时长（单调不降，避免运行中节拍突然加快）。"""
    global _post_currency_settle_seconds
    base = max(
        float(globals().get("POST_CURRENCY_SETTLE_MIN_SECONDS", 0.08)),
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

def record_stale_copy_recheck_update():
    """复核确认首次复制早于游戏刷新时，单调上调本会话的通货生效等待并保持恒定。"""
    global _post_currency_settle_seconds
    current = current_post_currency_settle_seconds()
    cap = max(
        float(globals().get("POST_CURRENCY_SETTLE_MAX_SECONDS", 0.20)),
        float(globals().get("mouse_move_delay", 0.04) or 0.0)
    )
    step = float(globals().get("POST_CURRENCY_SETTLE_STEP_SECONDS", 0.03))
    updated = min(cap, round(current + step, 3))
    if updated > current:
        _post_currency_settle_seconds = updated
        print(f"[节拍] 检测到通货刷新慢于当前等待，已将生效等待稳定调整至 {int(round(updated * 1000))}ms")
    return _post_currency_settle_seconds

def wait_before_action_retry():
    """鼠标移动或点击失败重试前做短退避，避免 0 等待空转狂飙。"""
    delay = max(
        float(globals().get("ACTION_RETRY_BACKOFF_SECONDS", 0.12)),
        current_post_currency_settle_seconds()
    )
    if delay > 0:
        time.sleep(delay)

def apply_currency(currency_type):
    # 应用通货到物品上（每次重新获取通货，不使用Shift）
    currency_name = CURRENCY_NAMES.get(currency_type, currency_type)
    emit_crafting_operation("input", currency_type, "started", summary=f"准备使用{currency_name}")
    try:
        # 验证物品位置
        if item_position['x'] == 0 and item_position['y'] == 0:
            print("[错误] 物品位置未配置")
            emit_crafting_operation("input", currency_type, "failed", "ITEM_POSITION_MISSING", f"{currency_name}未使用：物品位置未配置")
            return False
            
        # 0. 仅当曾按下 Shift 时释放，避免每次点通货都执行 9 次无用按键释放与等待
        if globals().get("is_shift_held"):
            release_shift_if_held()
        
        # 1. 移动到通货位置并右键点击 (Pick)
        # print(f"[操作] 获取通货: {currency_type}")
        if not right_click_currency(currency_type):
            if not globals().get("last_currency_error"):
                emit_crafting_operation("input", currency_type, "failed", "CURRENCY_PICK_FAILED", f"未能取得{currency_name}")
            return False
            
        # 2. 移动到物品位置
        target_x = int(item_position['x'])
        target_y = int(item_position['y'])
        
        # 移动鼠标
        if not move_mouse(target_x, target_y):
            emit_crafting_operation("input", currency_type, "failed", "ITEM_MOVE_FAILED", "未能移动到目标物品")
            return False
        
        # 3. 左键点击应用 (Apply)
        # 不需要按下Shift
        if not click_mouse("left"):
            emit_crafting_operation("input", currency_type, "failed", "ITEM_CLICK_FAILED", f"{currency_name}目标点击失败")
            return False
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

def move_mouse(x, y):
    # 移动鼠标
    try:
        if not require_game_foreground():
            return False
        # 验证坐标类型和有效性
        # print(f"[调试] move_mouse 接收到的参数: x={x} (类型: {type(x)}), y={y} (类型: {type(y)})")
        
        # 确保坐标是整数
        x = int(x)
        y = int(y)
        # print(f"[调试] 转换后的坐标: x={x}, y={y}")
        
        if abs(x) > 10000 or abs(y) > 10000:
            print(f"[警告] 坐标值异常大: ({x}, {y})，可能配置错误")
        
        # 执行移动（优先使用Windows API）
        if use_windows_api:
            success = set_cursor_pos_windows_api(x, y)
            if not success:
                mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))
        else:
            mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))
        
        time.sleep(mouse_move_delay)
        
        # 验证鼠标位置（使用Windows API和pynput对比）
        if use_windows_api:
            actual_pos_win = get_cursor_pos_windows_api()
            # actual_pos_pynput = mouse_controller.position
            # print(f"[移动] 移动后实际位置 (Windows API): {actual_pos_win}")
            # print(f"[移动] 移动后实际位置 (pynput): ({actual_pos_pynput[0]}, {actual_pos_pynput[1]})")
            
            # 使用Windows API的位置作为真实位置
            if actual_pos_win:
                actual_pos = actual_pos_win
                dx = abs(actual_pos[0] - x)
                dy = abs(actual_pos[1] - y)
                # print(f"[移动] 位置偏差 (Windows API): dx={dx}, dy={dy}")
                
                if dx > 5 or dy > 5:
                    # print(f"[警告] 鼠标位置不匹配！目标: ({x}, {y}), 实际: ({actual_pos[0]}, {actual_pos[1]})")
                    # 如果使用Windows API设置失败，偏差可能是DPI问题
                    # print(f"[调试] DPI缩放系数: {dpi_scale_factor}")
                    return False
            else:
                pass
                # 如果Windows API获取失败，忽略验证
        else:
            # pynput模式下，验证也需要考虑DPI
            actual_pos_raw = mouse_controller.position
            actual_pos = (int(actual_pos_raw[0] * dpi_scale_factor), int(actual_pos_raw[1] * dpi_scale_factor))
            dx = abs(actual_pos[0] - x)
            dy = abs(actual_pos[1] - y)
            # print(f"[移动] 移动后实际位置: ({actual_pos[0]}, {actual_pos[1]}) (原始: {actual_pos_raw})")
            # print(f"[移动] 位置偏差: dx={dx}, dy={dy}")
            
            if dx > 10 or dy > 10:
                # print(f"[警告] 鼠标位置不匹配！目标: ({x}, {y}), 实际: ({actual_pos[0]}, {actual_pos[1]})")
                # print(f"[警告] 偏差超过10像素，可能存在问题")
                return False
        
        # print(f"[移动] 鼠标移动成功，位置匹配")
        return True
    except Exception as e:
        print(f"[警告] 移动鼠标出错: {e}")
        return False

def click_mouse(button="left"):
    # 点击鼠标
    if not require_game_foreground():
        return False
    if button == "left":
        mouse_controller.press(Button.left)
        time.sleep(BUTTON_HOLD_SECONDS)
        mouse_controller.release(Button.left)
    elif button == "right":
        mouse_controller.press(Button.right)
        time.sleep(BUTTON_HOLD_SECONDS)
        mouse_controller.release(Button.right)
    time.sleep(RELEASE_SETTLE_SECONDS)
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
    
    # 详细输出坐标读取信息
    # print(f"[调试] 读取通货 {currency_name} ({currency}) 的坐标配置")
    # print(f"[调试] 坐标字典内容: {pos}")
    # print(f"[调试] 坐标类型检查 - x类型: {type(pos.get('x'))}, y类型: {type(pos.get('y'))}")
    # print(f"[调试] 坐标值 - x: {pos.get('x')}, y: {pos.get('y')}")
    
    # 验证坐标
    if pos['x'] == 0 and pos['y'] == 0:
        print(f"[错误] 通货 {currency_name} 的坐标未配置: ({pos['x']}, {pos['y']})")
        return False
    
    # 确保坐标是整数
    target_x = int(pos['x'])
    target_y = int(pos['y'])
    # print(f"[操作] 右键点击 {currency_name} 位置: ({target_x}, {target_y})")
    # print(f"[调试] 准备移动鼠标到坐标: x={target_x}, y={target_y}")
    
    if not move_mouse(target_x, target_y):
        print(f"[错误] 移动到 {currency_name} 失败")
        return False
        
    return click_mouse("right")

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
    return click_mouse("left")

def send_copy_command(before_seq=None, before_text="", allow_unchanged_text=False):
    # 发送 Ctrl+C 并返回本次复制确认过的文本；固定与自适应模式都不得按等待时间猜测成功。
    ctrl_pressed = False
    try:
        if not require_game_foreground():
            return False
        keyboard_controller.press(Key.ctrl)
        ctrl_pressed = True
        time.sleep(MODIFIER_SETTLE_SECONDS)
        if not require_game_foreground():
            return False
        keyboard_controller.press('c')
        time.sleep(KEY_HOLD_SECONDS)
        keyboard_controller.release('c')
        time.sleep(RELEASE_SETTLE_SECONDS)
        keyboard_controller.release(Key.ctrl)
        ctrl_pressed = False
        time.sleep(RELEASE_SETTLE_SECONDS)
        return wait_for_clipboard_change(before_seq, before_text, CLIPBOARD_RESPONSE_MIN_SECONDS, allow_unchanged_text)
    except Exception as e:
        print(f"[错误] 发送复制命令失败: {e}")
        return False
    finally:
        if ctrl_pressed:
            try:
                keyboard_controller.release(Key.ctrl)
            except:
                pass

def clipboard_changed(before_seq, before_text, allow_unchanged_text=False):
    # 返回同一次轮询中确认过的文本，避免确认后再次读取剪贴板产生竞态。
    # 重试允许同文本，但必须有剪贴板序列号变化作为本次 Ctrl+C 的证据。
    seq_changed = False
    if GetClipboardSequenceNumber is not None and before_seq is not None:
        try:
            if GetClipboardSequenceNumber() == before_seq:
                return None
            seq_changed = True
        except Exception:
            pass
    current_text = str(pyperclip.paste() or "")
    if not current_text.strip():
        return None
    if allow_unchanged_text and seq_changed:
        return current_text
    if current_text != before_text:
        return current_text
    if seq_changed:
        return CLIPBOARD_TEXT_UNCHANGED
    return None


def wait_for_clipboard_change(before_seq, before_text, timeout_seconds, allow_unchanged_text=False):
    time.sleep(max(0.0, timeout_seconds))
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
        import queue
        response_queue = _ensure_pipe_reader()
        deadline = time.monotonic() + 10.0
        while is_running:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {"error": "等待超时，未收到解析结果"}
            try:
                result = response_queue.get(timeout=min(0.05, remaining))
            except queue.Empty:
                continue
            if not isinstance(result, dict):
                continue
            if result.get("__eof__"):
                return {"error": "解析管道已断开"}
            if expected_request_id is not None and result.get("requestId") != expected_request_id:
                continue
            if result.get("error"):
                print(f"[错误] 解析错误: {result.get('error')}")
            return result
        return {"error": "循环已停止"}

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

def read_current_item(attempts=3, allow_unchanged_text=False, verify_freshness=None):
    """复制并解析当前装备；补读只重复复制，不重复使用通货。"""
    operation_logger = globals().get("emit_crafting_operation")
    if operation_logger:
        operation_logger("confirmation", "read-current-item", "started", summary="开始读取目标物品")
    if verify_freshness is None:
        verify_freshness = not allow_unchanged_text
    last_error = "无法读取当前物品"
    last_error_code = ""
    last_dispatched = False
    for attempt in range(max(1, int(attempts))):
        if not is_running:
            return {"error": "循环已停止"}
        # 同文本重发仅用于解析分发后的补发；复制阶段未取得新文本时不得接受旧 tooltip。
        request_id = read_clipboard_to_file(
            allow_unchanged_text=allow_unchanged_text or (attempt > 0 and last_dispatched),
            verify_freshness=verify_freshness
        )
        if request_id == "unchanged":
            last_dispatched = False
            last_error = "剪贴板文本未变化"
            last_error_code = ""
        elif request_id:
            last_dispatched = True
            result = wait_for_parse_result(request_id)
            if isinstance(result, dict) and not result.get("error"):
                rarity = "".join(str(result.get("rarity") or "").split())
                socket_count = result.get("socketsCount")
                socket_only_result = (
                    not ({{ENABLE_AFFIX}} or {{ENABLE_ELDRITCH}})
                    and isinstance(socket_count, int) and not isinstance(socket_count, bool)
                    and 1 <= socket_count <= 6
                )
                if rarity not in ("普通", "魔法", "稀有", "传奇") and not socket_only_result:
                    result = {"error": "解析结果缺少有效物品品质", "errorCode": "ITEM_PARSE_INCOMPLETE"}
            if isinstance(result, dict) and not result.get("error"):
                if ({{ENABLE_AFFIX}} or {{ENABLE_ELDRITCH}}) and result.get("affixFormatUnsupported"):
                    fail_item_runtime(
                        "检测到未适配的词缀补丁格式，无法识别词缀，已停止制作。请更新软件或反馈适配",
                        "AFFIX_PATCH_UNSUPPORTED"
                    )
                    return {"error": "检测到未适配的词缀补丁格式", "errorCode": "AFFIX_PATCH_UNSUPPORTED"}
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary="目标物品读取并解析成功")
                return result
            last_error = result.get("error") if isinstance(result, dict) else "无效解析结果"
            last_error_code = str(result.get("errorCode") or "") if isinstance(result, dict) else ""
            if last_error_code.startswith("LOCALIZATION_"):
                last_error = f"当前物品汉化解析失败：{last_error}"
                break
        else:
            last_dispatched = False
            last_error = fatal_error_reason or "读取物品信息失败"
            last_error_code = ""
        if attempt + 1 < attempts and is_running:
            print(f"[重试] {last_error}，重新复制当前物品（不重复使用通货）")
    if last_error == "剪贴板文本未变化":
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "confirmed", summary="目标物品状态未变化")
        return {"unchanged": True}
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
    if not move_mouse(item_position['x'], item_position['y']):
        return fail_item_preparation("无法移动到待制作物品位置", "ITEM_POSITION_FAILED")
    # 剪贴板可能残留用户手动复制的同一物品文本；最多读取三次且不使用通货。
    result = read_current_item(allow_unchanged_text=True)
    if result.get("error"):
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
        return fail_item_preparation(
            f"鉴定后无法重新读取物品：{result.get('error')}",
            result.get("errorCode") or "ITEM_IDENTIFY_READ_FAILED"
        )
    if result.get("isUnidentified", False):
        return fail_item_preparation("使用知识卷轴后物品仍为未鉴定状态", "ITEM_STILL_UNIDENTIFIED")

    print("[准备] 物品鉴定完成")
    return result

# 自动启动制作
if __name__ == "__main__":
    try:
        # 立即刷新输出，确保启动信息显示
        sys.stdout.flush()
        sys.stderr.flush()
        
        print("[启动] 准备调用start_crafting()函数...")
        start_crafting()
        
        # 脚本结束时，确保释放所有按键
        release_shift_if_held()
        
        if fatal_error_reason:
            sys.exit(2)
        print("[系统] start_crafting()函数执行结束")
    except KeyboardInterrupt:
        print("\n[停止] 收到中断信号，正在退出...")
        is_running = False
        release_shift_if_held()
        sys.exit(0)
    except ImportError as e:
        print(f"\n[错误] 模块导入错误: {e}")
        print("[错误] 请检查是否安装了所有必要的依赖包")
        import traceback
        traceback.print_exc()
        sys.exit(1)
    except Exception as e:
        print(f"\n[错误] 脚本执行出错: {type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)
