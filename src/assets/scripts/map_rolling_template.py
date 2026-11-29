#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# Purpose: 自动化批量洗图流程，驱动鼠标键盘、读取解析结果、按配置匹配并存仓。
# Inputs: 前端模板填充的配置项（延迟、坐标、match 条件、通货策略、快捷键）；外部解析结果文件 `item_info_result_file`。
# Outputs: 统计信息写入 `item_info_result_file`；控制鼠标键盘完成洗图、存仓；打印日志给调用方。
# Preconditions: 渲染端已生成配置并传入模板；前端监听 `item_info_result_file` 变化；游戏窗口与坐标配置正确。
# Edge cases: 剪贴板/Windows API 不可用时回退；快捷键注册失败仅告警；部分 I/O 失败当前策略为继续尝试或提前退出。
# 生成时间: {{GEN_DATE}}

print("=" * 60)
print("[启动] Python洗图脚本开始执行")
print("=" * 60)

import sys
import io


{{DPI_AWARENESS}}

try:
    if sys.version_info >= (3, 7):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    elif sys.platform == 'win32':
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')
except Exception as e:
    print(f"[警告] 设置UTF-8编码失败: {e}")

sys.stdout.flush()
sys.stderr.flush()

print("[启动] 正在导入依赖包...")

try:
    import time
    import json
    import os
    import signal
    import re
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
    sys.exit(1)

try:
    import pyperclip
    print("[启动] pyperclip模块导入成功")
except ImportError as e:
    print(f"[错误] pyperclip模块导入失败: {e}")
    sys.exit(1)

try:
    if sys.platform == 'win32':
        import winsound
        print("[启动] winsound模块导入成功")
except ImportError:
    pass

print("[启动] 所有依赖包导入成功")
sys.stdout.flush()

# 全局变量
is_running = False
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

# 播放提示音函数
def play_success_sound():
    try:
        if sys.platform == 'win32' and 'winsound' in sys.modules:
            winsound.MessageBeep(winsound.MB_OK)
    except Exception:
        pass

error_sound_played = False

def play_error_sound():
    global error_sound_played
    if error_sound_played:
        return
    error_sound_played = True
    try:
        if sys.platform == 'win32' and 'winsound' in sys.modules:
            winsound.MessageBeep(winsound.MB_ICONHAND)
    except Exception:
        pass

# Windows API鼠标控制
use_windows_api = False
dpi_scale_factor = {{DPI_SCALE_FACTOR}}
GetClipboardSequenceNumber = None
try:
    if sys.platform == 'win32':
        import ctypes
        from ctypes import wintypes
        user32 = ctypes.windll.user32
        SetCursorPos = user32.SetCursorPos
        SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        SetCursorPos.restype = wintypes.BOOL
        GetCursorPos = user32.GetCursorPos
        try:
            WinCursorPoint = wintypes.POINT
        except AttributeError:
            class WinCursorPoint(ctypes.Structure):
                _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]
        GetCursorPos.argtypes = [ctypes.POINTER(WinCursorPoint)]
        GetCursorPos.restype = wintypes.BOOL
        
        # 获取剪切板序列号函数
        try:
            GetClipboardSequenceNumber = user32.GetClipboardSequenceNumber
            GetClipboardSequenceNumber.restype = ctypes.c_uint
            GetClipboardSequenceNumber.argtypes = []
            print("[Windows API] 已启用GetClipboardSequenceNumber")
        except Exception as e:
            print(f"[警告] 无法初始化GetClipboardSequenceNumber: {e}")
            GetClipboardSequenceNumber = None
        
        try:
            # Windows API 主路径使用物理像素；该倍率仅供 pynput 回退路径换算。
            use_windows_api = True
            print("[Windows API] 已启用Windows API鼠标控制")
        except Exception:
            use_windows_api = False
    else:
        print("[Windows API] 非Windows系统，使用pynput进行鼠标控制")
except Exception:
    use_windows_api = False

def signal_handler(signum, frame):
    global is_running
    print("\n[停止] 收到终止信号，正在停止脚本...")
    is_running = False
    sys.exit(0)

try:
    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)
except:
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

# 延迟配置
mouse_move_delay = float({{DELAY_MOUSE_MOVE}})  # type: ignore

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
_post_currency_settle_seconds = None
FILE_SYNC_POLL_INTERVAL_SECONDS = 0.01
FOCUS_ACTIVATION_MIN_SECONDS = 0.2
FOREGROUND_POLL_INTERVAL_SECONDS = 0.05
SELECTOR_PROCESS_POLL_INTERVAL_SECONDS = 0.05

# 坐标配置
currency_positions = {{CURRENCY_POSITIONS}}  # type: ignore
required_currency_types = {{REQUIRED_CURRENCY_TYPES}}  # type: ignore
localization_snapshot = json.loads({{LOCALIZATION_SNAPSHOT_JSON}})
currency_expected_names = {{CURRENCY_EXPECTED_NAMES}}  # type: ignore
verified_currency_types = set()
currency_remaining_counts = {}
last_currency_error = None
fatal_error_reason = None
foreground_failure_emitted = False
crafting_operation_session_id = f"map-{os.getpid()}-{time.time_ns()}"
stash_tab_selection = json.loads({{STASH_TAB_SELECTION_JSON}})
stash_tab_selector_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "stash_tab_selector.py")
grid_config = {{GRID_CONFIG}} # {startX, startY, offsetX, offsetY, rows, cols}  # type: ignore
map_config = {{MAP_CONFIG}}   # {method, vaal, match}  # type: ignore
recovery_config = {{RECOVERY_CONFIG}}  # type: ignore
current_recovery_checkpoint = None

# 创建控制器
mouse_controller = mouse.Controller()
keyboard_controller = keyboard.Controller()
current_currency_type = None
is_shift_held = False

def get_cursor_pos_windows_api():
    global use_windows_api
    try:
        if not use_windows_api: return None
        point = WinCursorPoint()
        if GetCursorPos(ctypes.byref(point)):
            return (point.x, point.y)
        return None
    except Exception:
        use_windows_api = False
        return None

def set_cursor_pos_windows_api(x, y):
    global use_windows_api
    try:
        if not use_windows_api: return False
        return bool(SetCursorPos(int(x), int(y)))
    except Exception:
        use_windows_api = False
        return False

def move_mouse(x, y):
    try:
        if not require_game_foreground():
            return False
        x, y = int(x), int(y)
        if use_windows_api:
            # 光标已在目标格（误差 <= 2px）时免除冗余移动与悬停空等，避免每步重复白等 mouse_move_delay。
            current_pos = get_cursor_pos_windows_api()
            if current_pos and abs(current_pos[0] - x) <= 2 and abs(current_pos[1] - y) <= 2:
                return True
            success = set_cursor_pos_windows_api(x, y)
            if not success:
                mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))
        else:
            mouse_controller.position = (int(x / dpi_scale_factor), int(y / dpi_scale_factor))
        time.sleep(mouse_move_delay)
        if use_windows_api:
            actual_pos = get_cursor_pos_windows_api()
            if actual_pos and (abs(actual_pos[0] - x) > 5 or abs(actual_pos[1] - y) > 5):
                return False
        else:
            actual_pos_raw = mouse_controller.position
            actual_pos = (int(actual_pos_raw[0] * dpi_scale_factor), int(actual_pos_raw[1] * dpi_scale_factor))
            if abs(actual_pos[0] - x) > 10 or abs(actual_pos[1] - y) > 10:
                return False
        return True
    except Exception:
        return False

def click_mouse(button="left"):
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

def release_all_keys():
    try:
        keyboard_controller.release(Key.shift)
        keyboard_controller.release(Key.ctrl)
        keyboard_controller.release(Key.alt)
    except:
        pass

def release_shift_if_held():
    global is_shift_held
    release_all_keys()
    is_shift_held = False
    time.sleep(RELEASE_SETTLE_SECONDS)

def parse_currency_stack_size(clipboard_text, _stack_re_cache={}):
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

def detect_depleted_currency(currencies):
    """第二层兜底：当通货使用后物品无变化时，按顺序实时核验涉及的通货格是否已耗尽。"""
    global last_currency_error
    verifier = globals().get("verify_currency_available")
    if not callable(verifier):
        return None
    for currency in currencies:
        if not currency:
            continue
        status = verifier(currency)
        if isinstance(status, dict) and status.get("depleted"):
            cname = CURRENCY_NAMES.get(currency, currency) if "CURRENCY_NAMES" in globals() else currency
            reason = f"{cname}已用完，已自动停止地图制作"
            last_currency_error = {"code": "CURRENCY_DEPLETED", "reason": reason, "currency": currency}
            emit_fn = globals().get("emit_crafting_operation")
            if callable(emit_fn):
                emit_fn("input", currency, "failed", "CURRENCY_DEPLETED", reason)
            print(f"  > [停止] {reason}")
            return {"error": reason, "errorCode": "CURRENCY_DEPLETED", "currency": currency}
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
            "termination": "abnormal", "recovery": globals().get("current_recovery_checkpoint"),
            "code": response.get("code", "selection-failed"), "reason": fatal_error_reason
        }, ensure_ascii=False), flush=True)
        print(f"[停止] {fatal_error_reason}")
        play_error_sound()
        return False
    print("EVENT " + json.dumps({
        "event": "stash-tab-selection-succeeded", "mode": mode,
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
    "wisdom": "知识卷轴"
}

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
        "mode": "map",
        "termination": "abnormal",
        "recovery": globals().get("current_recovery_checkpoint"),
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
    preverified = set(verified_currency_types) if globals().get("stash_tab_selection", {}).get("enabled") else set()
    verified_currency_types.clear()
    verified_currency_types.update(preverified)
    print(f"[预检] 开始验证固定通货: {required_currency_types}")
    if required_currency_types and GetClipboardSequenceNumber is None:
        return fail_currency_preflight(
            required_currency_types[0],
            "无法读取剪贴板序列号，已停止地图制作以避免误操作",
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
                f"无法读取{expected}复制后的剪贴板序列号，已停止地图制作",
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
        remaining = recorder(currency, clipboard_text) if callable(recorder) else None
        if remaining is not None:
            print(f"[预检] {expected}验证通过（库存 {remaining}）")
        else:
            print(f"[预检] {expected}验证通过")

    print("EVENT " + json.dumps({
        "event": "currency-preflight-succeeded",
        "mode": "map",
        "currencies": required_currency_types
    }, ensure_ascii=False), flush=True)
    print("[预检] 固定通货全部验证通过，开始正式地图制作")
    return True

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
    currency_name = CURRENCY_NAMES.get(currency, currency)
    if currency not in verified_currency_types:
        return fail_currency_preflight(
            currency,
            f"{currency_name}未经过本次启动预检，已在点击前停止地图制作"
        )
    
    if currency not in currency_positions:
        print(f"[错误] 未配置通货坐标: {currency}")
        return False
        
    pos = currency_positions[currency]
    if not move_mouse(int(pos['x']), int(pos['y'])):
        return False
        
    return click_mouse("right")

def current_post_currency_settle_seconds():
    """返回本次洗图会话的通货生效等待时长（单调不降，避免运行中节拍突然加快）。"""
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

def apply_currency(currency_type, target_x, target_y, wait_after_apply=True):
    global last_currency_error
    last_currency_error = None
    currency_name = CURRENCY_NAMES.get(currency_type, currency_type)
    ensure_fn = globals().get("ensure_currency_available")
    if callable(ensure_fn) and not ensure_fn(currency_type):
        return False
    emit_crafting_operation("input", currency_type, "started", summary=f"准备使用{currency_name}")
    try:
        if globals().get("is_shift_held"):
            release_shift_if_held()
        if not right_click_currency(currency_type):
            emit_crafting_operation("input", currency_type, "failed", "CURRENCY_PICK_FAILED", f"未能取得{currency_name}")
            return False
        if not move_mouse(target_x, target_y):
            emit_crafting_operation("input", currency_type, "failed", "ITEM_MOVE_FAILED", "未能移动到当前格")
            return False
        if not click_mouse("left"):
            emit_crafting_operation("input", currency_type, "failed", "ITEM_CLICK_FAILED", f"{currency_name}目标点击失败")
            return False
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
        release_shift_if_held()
        return False

def send_copy_command(before_seq=None, before_text="", result_timeout=None, allow_unchanged_text=False):
    # 返回本次复制确认过的文本；False=超时未变化，None=复制指令执行失败。
    ctrl_pressed = False
    try:
        if not require_game_foreground():
            return None
        keyboard_controller.press(Key.ctrl)
        ctrl_pressed = True
        time.sleep(MODIFIER_SETTLE_SECONDS)
        if not require_game_foreground():
            return None
        keyboard_controller.press('c')
        time.sleep(KEY_HOLD_SECONDS)
        keyboard_controller.release('c')
        time.sleep(RELEASE_SETTLE_SECONDS)
        keyboard_controller.release(Key.ctrl)
        ctrl_pressed = False
        time.sleep(RELEASE_SETTLE_SECONDS)
        if result_timeout is not None:
            return wait_for_clipboard_change(before_seq, before_text, result_timeout, allow_unchanged_text)
        return wait_for_clipboard_change(before_seq, before_text, CLIPBOARD_RESPONSE_MIN_SECONDS, allow_unchanged_text)
    except:
        return None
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
        import queue
        response_queue = _ensure_pipe_reader()
        deadline = time.monotonic() + 10.0
        while is_running:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {"error": "等待超时"}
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
            return result
        return {"error": "循环已停止"}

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
    # 计算实际像素坐标
    x = grid_config['startX'] + col * grid_config['offsetX']
    y = grid_config['startY'] + row * grid_config['offsetY']
    return int(x), int(y)

def stash_item(x, y):
    # Ctrl+Click 存仓，并结合生效等待与一次迟到复核确认格子已清空
    try:
        settle_fn = globals().get("current_post_currency_settle_seconds")
        confirm_timeout = max(STASH_SETTLE_SECONDS, settle_fn() if settle_fn else 0.08)
        backoff_seconds = float(globals().get("STALE_COPY_BACKOFF_SECONDS", 0.2))
        for attempt in range(2):
            if not move_mouse(x, y): return False
            if not require_game_foreground(): return False
            keyboard_controller.press(Key.ctrl)
            time.sleep(MODIFIER_SETTLE_SECONDS)
            click_mouse("left")
            time.sleep(RELEASE_SETTLE_SECONDS)
            keyboard_controller.release(Key.ctrl)
            time.sleep(RELEASE_SETTLE_SECONDS)
            before_seq = GetClipboardSequenceNumber() if GetClipboardSequenceNumber is not None else None
            before_text = str(pyperclip.paste() or "")
            item_still_present = send_copy_command(before_seq, before_text, confirm_timeout, allow_unchanged_text=True)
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
            still_there = send_copy_command(recheck_seq, recheck_text, STASH_SETTLE_SECONDS, allow_unchanged_text=True)
            if still_there is None:
                return False
            if not still_there:
                return True
            if attempt == 0:
                print("  > [重试] 存仓后该格仍有物品，重试 Ctrl+点击存仓")
        return False
    except:
        keyboard_controller.release(Key.ctrl)
        return False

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
            except:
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
        return category in ("契约", "蓝图")
    if map_config.get("targetKind") == "chart":
        return category == "海图"
    if category not in ("异界地图", "地图", "裂隙之石"):
        category = globals().get("localization_snapshot", {}).get("structureAliases", {}).get(category, category)
    return category in ("异界地图", "地图", "裂隙之石", "Maps", "Maps (Low)", "Maps (Mid)", "Maps (Top)", "Maps (Uber)") and not (item_data or {}).get("isQuestItem")

def rolling_item_level_label(item_data):
    if ((item_data or {}).get("category") or (item_data or {}).get("itemClass")) == "裂隙之石":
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

def fail_map_runtime(reason, code="MAP_PROCESSING_FAILED"):
    global is_running, fatal_error_reason, current_recovery_checkpoint
    fatal_error_reason = reason
    is_running = False
    release_all_keys()
    print("EVENT " + json.dumps({
        "event": "crafting-runtime-stopped", "mode": "map",
        "termination": "abnormal", "code": code, "reason": reason,
        "recovery": current_recovery_checkpoint
    }, ensure_ascii=False), flush=True)
    print(f"[停止] {reason}")
    play_error_sound()
    return False

def read_current_rolling_target(x, y, attempts=3, allow_unchanged_text=False, empty_on_copy_failure=False, verify_freshness=None):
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
    for attempt in range(attempts):
        if not is_running:
            break
        # 同文本重发仅用于解析分发后的补发；复制未取得新文本时不得接受旧 tooltip。
        request_id = read_and_parse(
            x, y,
            allow_unchanged_text=allow_unchanged_text or (attempt > 0 and last_dispatched),
            verify_freshness=verify_freshness
        )
        if request_id == "unchanged":
            last_dispatched = False
            saw_unchanged = True
            last_error = "剪贴板文本未变化"
            last_error_code = ""
        elif request_id:
            copied_any = True
            last_dispatched = True
            result = wait_for_parse_result(request_id)
            if not isinstance(result, dict):
                result = {"error": "无效解析结果"}
            last_error_code = str(result.get("errorCode") or "")
            if result.get("error") and last_error_code.startswith("LOCALIZATION_"):
                last_error = f"当前{rolling_target_label()}汉化解析失败：{result.get('error')}"
                break
            if not result.get("error") and item_matches_rolling_target(result):
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}读取并解析成功")
                return result
            if empty_on_copy_failure and not result.get("error") and map_config.get("targetKind") == "heist" and result.get("category") and not item_matches_rolling_target(result):
                return {"skip": True, "category": result.get("category")}
            if result.get("isLegendary"):
                if operation_logger:
                    operation_logger("confirmation", "read-current-item", "confirmed", summary="当前目标为传奇物品")
                return result
            last_error = result.get("error") or f"解析类别不是当前目标 {rolling_target_label()}"
        else:
            last_dispatched = False
            last_error = fatal_error_reason or "复制当前目标失败"
            last_error_code = ""
        if attempt + 1 < attempts and is_running:
            print(f"  > [重试] {last_error}，重新复制当前格（不重复使用通货）")
    if saw_unchanged and not copied_any:
        # 文本未变化说明状态未推进：按无新信息处理，由调用方继续洗练
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "confirmed", summary=f"当前{rolling_target_label()}状态未变化")
        return {"unchanged": True}
    if empty_on_copy_failure and not copied_any:
        if operation_logger:
            operation_logger("confirmation", "read-current-item", "failed", "ROLLING_TARGET_EMPTY", "当前格没有可读取目标")
        return {"empty": True}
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
        return {"error": f"使用{CURRENCY_NAMES.get(currency_type, currency_type)}失败"}
    return read_current_rolling_target(x, y)

def start_map_rolling():
    """Purpose: 主控循环，按网格遍历地图、读取解析结果、套用策略并更新统计。
    Inputs: grid_config 坐标与行列，map_config 洗图策略，GetClipboardSequenceNumber 等外部依赖。
    Outputs: 写入 item_info_file/item_info_result_file；日志输出；可选存仓动作。
    Preconditions: 游戏窗口前置且坐标正确；前端文件监听正常；pynput 可用。
    Edge cases: 剪贴板序列号不可用时拒绝同文本补读；快捷键注册失败仅告警；读取/解析三次失败后安全停止。
    """
    global is_running, fatal_error_reason, _post_currency_settle_seconds, last_currency_error
    is_running = True
    _post_currency_settle_seconds = None
    last_currency_error = None
    if "verified_currency_types" in globals():
        verified_currency_types.clear()
    if "currency_remaining_counts" in globals():
        currency_remaining_counts.clear()
    target_kind = map_config.get("targetKind")
    target_label = "契约蓝图" if target_kind == "heist" else "航海海图" if target_kind == "chart" else "地图"

    def scan_item_level_label(item_data):
        return rolling_item_level_label(item_data)
    
    print(f"[启动] 开始执行地图洗练脚本")
    if "emit_crafting_operation" in globals():
        emit_crafting_operation("session", "start", "started", summary=f"{target_label}洗练会话开始")
    print(f"[配置] 网格配置: {grid_config}")
    print(f"[配置] 地图配置: {map_config}")
    
    # 注册快捷键
    try:
        def on_stop():
            global is_running
            print("\n[快捷键] 停止脚本")
            print("EVENT " + json.dumps({
                "event": "crafting-manual-stopped", "mode": "map",
                "termination": "manual", "reason": "用户主动停止地图或海图洗练"
            }, ensure_ascii=False), flush=True)
            is_running = False
            release_all_keys()
            
        listener = keyboard.GlobalHotKeys({'{{PYNPUT_STOP_SHORTCUT}}': on_stop})
        listener.start()
        print(f"[快捷键] 停止快捷键已注册: {{PYNPUT_STOP_SHORTCUT}}")
    except Exception as e:
        print(f"[警告] 快捷键注册失败: {e}")

    if not is_game_foreground():
        fatal_error_reason = "无法激活游戏窗口，请确认《流放之路》已启动且窗口可见"
        is_running = False
        release_all_keys()
        print("EVENT " + json.dumps({
            "event": "crafting-startup-failed", "mode": "map",
            "termination": "abnormal", "reason": fatal_error_reason,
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
    empty_slot_threshold = max(1, min(60, int(grid_config.get('emptySlotThreshold', 3))))
    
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
            if result.get("isLegendary"):
                print("[提示] 检测到传奇地图，跳过")
            else:
                fail_map_runtime(
                    f"当前{target_label}解析失败：{result.get('error')}",
                    result.get("errorCode") or "MAP_PARSE_FAILED"
                )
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
            if not fatal_error_reason:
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
                
    if fatal_error_reason:
        return False

    print(f"[完成] {target_label}洗练结束，共处理 {processed_count} 张")
    print("EVENT " + json.dumps({
        "event": "crafting-completed", "mode": "map", "termination": "completed"
    }, ensure_ascii=False), flush=True)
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
                rechecked = reader(
                    slot_x, slot_y, attempts=2,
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
    Edge cases: 传奇地图直接跳过；最大迭代 max_iterations 防止死循环。
    """
    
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
    alchemy_currency = (
        "binding"
        if map_config.get("method") == "alchemy" and map_config.get("binding", {}).get("enabled")
        else "alchemy"
    )
    alchemy_currency_name = "高阶点金石" if alchemy_currency == "binding" else "点金石"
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
                rechecked = reader(slot_x, slot_y, attempts=2, allow_unchanged_text=True, verify_freshness=False)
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
            return _currency_failure_payload("使用重铸石失败", "MAP_REREAD_FAILED")
        settle_fn = globals().get("current_post_currency_settle_seconds")
        needed_settle = float(settle_fn()) if callable(settle_fn) else float(globals().get("POST_CURRENCY_SETTLE_MIN_SECONDS", 0.08))
        # 下一步点金石会经历：移向点金石 + 右键点击 + 移回地图格，天然覆盖绝大部分服务端重铸回包时间。
        travel_overlap = (
            2.0 * float(globals().get("mouse_move_delay", 0.04) or 0.0)
            + float(globals().get("BUTTON_HOLD_SECONDS", 0.015) or 0.0)
            + float(globals().get("RELEASE_SETTLE_SECONDS", 0.01) or 0.0)
        )
        extra_wait = max(0.0, needed_settle - travel_overlap)
        if extra_wait > 0 and "time" in globals():
            time.sleep(extra_wait)
        if not apply_fn(target_alchemy_currency, slot_x, slot_y, wait_after_apply=True):
            cname = CURRENCY_NAMES.get(target_alchemy_currency, target_alchemy_currency) if "CURRENCY_NAMES" in globals() else target_alchemy_currency
            return _currency_failure_payload(f"使用{cname}失败", "MAP_REREAD_FAILED")
        cname = CURRENCY_NAMES.get(target_alchemy_currency, target_alchemy_currency) if "CURRENCY_NAMES" in globals() else target_alchemy_currency
        return _finalize_transition(reader_fn(slot_x, slot_y), f"重铸+{cname}", ("scouring", target_alchemy_currency), "MAP_REREAD_FAILED")

    iteration = 0
    max_iterations = 2147483647 # 解除单张地图制作次数限制
    
    while is_running and iteration < max_iterations:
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
                return failed_map_result(
                    f"鉴定后读取失败：{current_result.get('error')}",
                    current_result.get("errorCode") or "MAP_IDENTIFY_READ_FAILED"
                )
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
            if method == 'alchemy':
                print(f"  > [操作] 使用{alchemy_currency_name}")
                current_result = transition_currency(alchemy_currency)
            else:
                print("  > [操作] 使用点金石")
                current_result = transition_currency("alchemy")
            if current_result.get("error"):
                return failed_map_result(current_result.get("error"), current_result.get("errorCode") or "MAP_REREAD_FAILED")
            continue

        # 1.2 混沌模式下的魔法物品先重铸再点金变稀有（流水线一步完成，省去中间白图读取）
        if method == 'chaos' and rarity == '魔法':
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
                    print(f"  > [操作] 状态{rarity}且不满足条件，重铸并{alchemy_currency_name}")
                    current_result = transition_scour_and_alchemy(alchemy_currency)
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
                    current_result = transition_scour_and_alchemy(alchemy_currency)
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
    return failed_map_result("单张目标达到最大洗练次数，已安全停止", "MAP_MAX_ITERATIONS")

def read_and_parse(x, y, allow_unchanged_text=False, verify_freshness=None):
    # 辅助函数：移动鼠标，复制，等待解析
    if not move_mouse(x, y): return False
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

def map_term_matches(mod, term, aliases=None, _regex_cache={}):
    if aliases:
        return any(map_term_matches(value, term) for value in [mod] + list(aliases))
    if not term:
        return False
    if '#' not in term:
        return term in mod
    if not _regex_cache:
        import re
        _regex_cache["range"] = re.compile(r'(\d+(?:\.\d+)?)\(\d+(?:\.\d+)?\s*[—–-]\s*\d+(?:\.\d+)?\)')
        _regex_cache["num"] = re.compile(r'\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?')
    range_re = _regex_cache["range"]
    num_re = _regex_cache["num"]
    def shape(value):
        value = ' '.join(str(value).split())
        value = range_re.sub(r'\1', value)
        return num_re.sub('#', value)
    return shape(mod) == shape(term)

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
    if map_config.get('serverId') == 'international':
        return ('rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements')
    return ('quantity', 'rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements')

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
                if '地图' in mod and '掉落' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreScarabs':
        val = int(item_data.get('moreScarabs', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '圣甲虫' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreThreads':
        val = int(item_data.get('moreThreads', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '丝线' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'atlasDrops':
        val = int(item_data.get('atlasDrops', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '异界掉落' in mod or '异界图鉴掉落' in mod:
                    val = max(val, extract_number(mod))
    elif key == 'moreCurrency':
        val = int(item_data.get('moreCurrency', 0))
        if val == 0:
            for mod in item_data.get('implicitMods', []) + item_data.get('explicitMods', []):
                if '通货' in mod:
                    val = max(val, extract_number(mod))
                
    return val

def extract_number(text):
    import re
    nums = re.findall(r'\d+', text)
    if nums:
        return int(nums[0])
    return 0

if __name__ == "__main__":
    try:
        sys.stdout.flush()
        sys.stderr.flush()
        print("[启动] 准备调用start_map_rolling()...")
        start_map_rolling()
        release_shift_if_held()
        if fatal_error_reason:
            sys.exit(2)
        print("[系统] 脚本执行结束")
    except KeyboardInterrupt:
        print("\n[停止] 用户中断")
        is_running = False
        release_shift_if_held()
        sys.exit(0)
    except Exception as e:
        print(f"\n[错误] 执行出错: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)
