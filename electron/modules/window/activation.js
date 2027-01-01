/**
 * 文件职责：统一激活可信游戏窗口并恢复助手主窗口。
 * 主要入口：activateWindowsGameWindow、WindowActivationService.activateGame/activateMain。
 * 关键依赖：Windows Win32 API、受控 Python 子进程、游戏标题/进程白名单与 Electron BrowserWindow。
 * 边界：不向 renderer 暴露窗口句柄；非 Windows 平台安全跳过游戏激活。
 */

import { execFile } from 'node:child_process'
import path from 'node:path'
import { execOperationProcess, getElevatedAutomation, resolveBundledScriptPath } from '../elevatedAutomation/index.js'
import { selectGameWindowCandidate } from '../system/gameDpi.js'
import { restoreWindowToForeground, restoreWindowsNativeWindowFocus } from './foregroundRestore.js'
import { detectGameServerMismatch } from '../../../shared/gameServerMismatch.js'
import {
  DEFAULT_GAME_NOT_RUNNING_MESSAGE,
  GAME_WINDOW_DIAGNOSTIC_REASONS,
  POE2_UNSUPPORTED_MESSAGE,
  diagnoseUnmatchedGameWindows,
  formatCloudGameUnsupportedMessage,
  formatProcessNotWhitelistedMessage
} from '../../../shared/gameWindowDiagnostics.js'

const WINDOWS_GAME_ACTIVATION_TIMEOUT_MS = 4000

export const WINDOW_ACTIVATION_CODES = Object.freeze({
  GAME_ACTIVATED: 'game-activated',
  MAIN_ACTIVATED: 'main-activated',
  PLATFORM_SKIPPED: 'platform-skipped',
  GAME_NOT_FOUND: 'game-not-found',
  POE2_UNSUPPORTED: 'poe2-unsupported',
  SERVER_MISMATCH: 'server-mismatch',
  CLOUD_GAME_UNSUPPORTED: 'cloud-game-unsupported',
  PROCESS_NOT_WHITELISTED: 'process-not-whitelisted',
  PYTHON_UNAVAILABLE: 'python-unavailable',
  PRIVILEGE_MISMATCH: 'privilege-mismatch',
  ELEVATION_BLOCKED: 'elevation-blocked',
  FOCUS_REFUSED: 'focus-refused',
  TARGET_CHANGED: 'target-changed',
  MAIN_UNAVAILABLE: 'main-unavailable',
  ACTIVATION_ERROR: 'activation-error'
})

const WINDOWS_EXIT_CODE_MAP = Object.freeze({
  23: WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND,
  24: WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH,
  25: WINDOW_ACTIVATION_CODES.FOCUS_REFUSED,
  26: WINDOW_ACTIVATION_CODES.TARGET_CHANGED,
  27: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED
})

const GAME_FAILURE_MESSAGES = Object.freeze({
  [WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND]: DEFAULT_GAME_NOT_RUNNING_MESSAGE,
  [WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED]: POE2_UNSUPPORTED_MESSAGE,
  [WINDOW_ACTIVATION_CODES.SERVER_MISMATCH]: '检测到正在运行其他区服的游戏客户端，请在顶部切换区服后重试',
  [WINDOW_ACTIVATION_CODES.CLOUD_GAME_UNSUPPORTED]: formatCloudGameUnsupportedMessage(),
  [WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED]: formatProcessNotWhitelistedMessage(),
  [WINDOW_ACTIVATION_CODES.PYTHON_UNAVAILABLE]: '本机自动化运行环境不可用，无法激活游戏窗口',
  [WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH]: '游戏以管理员权限运行，请批准管理员授权以激活游戏窗口',
  [WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED]: '管理员权限请求疑似被杀毒软件拦截，请切回流放助手查看解决方法，或尝试以管理员身份运行流放助手',
  [WINDOW_ACTIVATION_CODES.FOCUS_REFUSED]: '系统拒绝将游戏窗口切换到前台',
  [WINDOW_ACTIVATION_CODES.TARGET_CHANGED]: '游戏窗口在激活过程中已关闭或身份发生变化',
  [WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR]: '游戏窗口激活过程发生异常'
})

// Purpose: 将稳定激活原因码（或含动态诊断消息的结果对象）转为用户可读中文；未知码保留受限原因值。
export function gameActivationFailureMessage(codeOrResult) {
  if (codeOrResult && typeof codeOrResult === 'object') {
    const dynamicMessage = String(codeOrResult.message || '').trim()
    if (dynamicMessage) return dynamicMessage
    const code = codeOrResult.code
    return GAME_FAILURE_MESSAGES[code] || `无法激活游戏窗口（${code || 'unknown'}）`
  }
  return GAME_FAILURE_MESSAGES[codeOrResult] || `无法激活游戏窗口（${codeOrResult || 'unknown'}）`
}

// Purpose: 将窗口激活/前置拦截错误码统一规范为大写下划线结构化错误码（如 poe2-unsupported -> POE2_UNSUPPORTED）。
export function normalizeGameActivationErrorCode(code, fallback = '') {
  const raw = String(code ?? '').trim()
  if (!raw) return fallback
  const normalized = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_.]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return normalized || fallback
}

// Purpose: 构造附带规范化结构化错误码的游戏窗口激活失败异常，避免各业务出口丢失 POE2_UNSUPPORTED / GAME_NOT_FOUND 等前置码。
export function createGameActivationError(activation, describeFailure = gameActivationFailureMessage, fallbackCode = '') {
  const code = normalizeGameActivationErrorCode(activation?.code, fallbackCode)
  const directMessage = String(activation?.message || '').trim()
  let described = ''
  if (!directMessage && typeof describeFailure === 'function') {
    const rawCode = typeof activation?.code === 'string' ? activation.code.trim() : ''
    described = rawCode
      ? (describeFailure(rawCode) || describeFailure(activation))
      : describeFailure(activation)
  }
  const message = String(directMessage || described || `无法激活游戏窗口（${activation?.code || 'activation-unavailable'}）`).trim()
  const error = new Error(message)
  if (code) error.code = code
  return error
}

function parseJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function diagnosticReasonToActivationCode(reason, fallbackCode) {
  if (reason === GAME_WINDOW_DIAGNOSTIC_REASONS.SERVER_MISMATCH) return WINDOW_ACTIVATION_CODES.SERVER_MISMATCH
  if (reason === GAME_WINDOW_DIAGNOSTIC_REASONS.POE2_UNSUPPORTED) return WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED
  if (reason === GAME_WINDOW_DIAGNOSTIC_REASONS.CLOUD_GAME_UNSUPPORTED) return WINDOW_ACTIVATION_CODES.CLOUD_GAME_UNSUPPORTED
  if (reason === GAME_WINDOW_DIAGNOSTIC_REASONS.PROCESS_NOT_WHITELISTED) return WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED
  return fallbackCode || WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND
}

export function refineUnmatchedActivationFailure({
  code,
  stdout = '',
  titles = [],
  processNames = [],
  currentServerId = ''
} = {}) {
  if (code !== WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND && code !== WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED) {
    return { success: false, code }
  }
  const payload = parseJsonObject(stdout)
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : []
  if (candidates.length > 0) {
    const serverMismatch = currentServerId
      ? detectGameServerMismatch({
        candidates,
        currentServerId,
        processNames
      })
      : null
    const diagnosis = diagnoseUnmatchedGameWindows({
      candidates,
      configuredTitles: titles,
      configuredProcessNames: processNames,
      serverMismatch
    })
    const refinedCode = diagnosticReasonToActivationCode(diagnosis.reason, code)
    return {
      success: false,
      code: refinedCode,
      message: diagnosis.message,
      diagnostic: diagnosis
    }
  }
  if (code === WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED) {
    return {
      success: false,
      code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED,
      message: POE2_UNSUPPORTED_MESSAGE,
      diagnostic: {
        reason: GAME_WINDOW_DIAGNOSTIC_REASONS.POE2_UNSUPPORTED,
        message: POE2_UNSUPPORTED_MESSAGE,
        windowTitle: String(payload?.windowTitle || '').trim(),
        processName: String(payload?.processName || '').trim(),
        poe2Detected: true
      }
    }
  }
  return {
    success: false,
    code: WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND
  }
}

// Purpose: 从候选窗口中选出同时匹配标题与进程白名单的目标；无匹配时返回 null。
export function selectTrustedGameWindow(candidates, titles, processNames) {
  return selectGameWindowCandidate(candidates, titles, processNames)
}

function limitedTarget(target) {
  if (!target || typeof target !== 'object') return undefined
  const title = String(target.title || '').slice(0, 80)
  const processName = path.win32.basename(String(target.processName || '')).slice(0, 80)
  return title && processName ? { title, processName } : undefined
}

// Purpose: 构建固定的 Win32 激活脚本；输出受控 JSON，以专用退出码表示失败边界。
function windowsGameActivationScript() {
  return String.raw`
import ctypes, json, os, re, sys, time
from ctypes import wintypes
u = ctypes.WinDLL("user32", use_last_error=True)
k = ctypes.WinDLL("kernel32", use_last_error=True)
a = ctypes.WinDLL("advapi32", use_last_error=True)
TH32CS_SNAPPROCESS = 0x00000002
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
class PROCESSENTRY32W(ctypes.Structure):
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
titles = tuple(str(v).strip() for v in json.loads(sys.argv[1]) if str(v).strip())
process_names = tuple(os.path.basename(str(v).strip()).casefold() for v in json.loads(sys.argv[2]) if str(v).strip())
diagnostic_title_hints = tuple({*(t.casefold() for t in titles if t), "流放之路", "path of exile", "流亡黯道"})
u.GetForegroundWindow.restype = wintypes.HWND
u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
u.GetWindowThreadProcessId.restype = wintypes.DWORD
k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
k.OpenProcess.restype = wintypes.HANDLE
k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
k.QueryFullProcessImageNameW.restype = wintypes.BOOL
k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
k.Process32FirstW.restype = wintypes.BOOL
k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
k.Process32NextW.restype = wintypes.BOOL
k.CloseHandle.argtypes = [wintypes.HANDLE]
a.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
a.OpenProcessToken.restype = wintypes.BOOL
a.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
a.GetTokenInformation.restype = wintypes.BOOL

_toolhelp_cache = {"loaded": False, "map": {}}
def lookup_toolhelp(target_pid):
    if not _toolhelp_cache["loaded"]:
        _toolhelp_cache["loaded"] = True
        snap = k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap and snap != INVALID_HANDLE_VALUE:
            try:
                entry = PROCESSENTRY32W()
                entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
                if k.Process32FirstW(snap, ctypes.byref(entry)):
                    while True:
                        exe_name = os.path.basename(str(entry.szExeFile or "").strip())
                        if exe_name: _toolhelp_cache["map"][int(entry.th32ProcessID)] = exe_name
                        if not k.Process32NextW(snap, ctypes.byref(entry)): break
            finally:
                k.CloseHandle(snap)
    return _toolhelp_cache["map"].get(int(target_pid), "")

def identity(hwnd):
    if not hwnd or not u.IsWindow(hwnd): return ("", "", "", 0)
    length = u.GetWindowTextLengthW(hwnd)
    title_buffer = ctypes.create_unicode_buffer(length + 1)
    u.GetWindowTextW(hwnd, title_buffer, length + 1)
    pid = wintypes.DWORD()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    process_name = ""
    executable_path = ""
    handle = k.OpenProcess(0x1000, False, pid.value) if pid.value else None
    if handle:
        try:
            size = wintypes.DWORD(32768)
            process_buffer = ctypes.create_unicode_buffer(size.value)
            if k.QueryFullProcessImageNameW(handle, 0, process_buffer, ctypes.byref(size)):
                executable_path = process_buffer.value
                process_name = os.path.basename(executable_path)
        finally:
            k.CloseHandle(handle)
    if not process_name and pid.value:
        process_name = lookup_toolhelp(pid.value)
    return (title_buffer.value, process_name, executable_path, pid.value)

_poe2_title_patterns = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
_poe2_process_pattern = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)
_ignored_non_game = frozenset({"chrome.exe","msedge.exe","firefox.exe","brave.exe","opera.exe","vivaldi.exe","qqbrowser.exe","360se.exe","360chrome.exe","360chromex.exe","bilibili.exe","electron.exe","poe-cn-helper.exe","流放助手.exe"})

def is_poe2_title(title):
    text = str(title or "").strip()
    return bool(text) and any(pattern.search(text) for pattern in _poe2_title_patterns)

def is_poe2_process(name):
    base = os.path.basename(str(name or "").strip())
    return bool(base and _poe2_process_pattern.match(base))

def title_priority(title):
    if is_poe2_title(title): return len(titles)
    folded = title.casefold()
    for index, value in enumerate(titles):
        if value.casefold() in folded: return index
    return len(titles)

TokenElevation = 20
def is_elevated(pid):
    if not pid: return None
    ctypes.set_last_error(0)
    process = k.OpenProcess(0x1000, False, pid)
    if not process: return True if ctypes.get_last_error() == 5 else None
    token = wintypes.HANDLE()
    try:
        ctypes.set_last_error(0)
        if not a.OpenProcessToken(process, 0x0008, ctypes.byref(token)):
            return True if ctypes.get_last_error() == 5 else None
        elevated = wintypes.DWORD()
        needed = wintypes.DWORD()
        ok = a.GetTokenInformation(token, TokenElevation, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))
        return bool(elevated.value) if ok else None
    finally:
        if token and token.value: k.CloseHandle(token)
        k.CloseHandle(process)

current_elevated = is_elevated(os.getpid())
foreground = u.GetForegroundWindow()
if foreground and u.IsWindowVisible(foreground) and not u.IsIconic(foreground):
    fg_title, fg_process, _, fg_pid = identity(foreground)
    if title_priority(fg_title) < len(titles) and not is_poe2_process(fg_process) and fg_process.casefold() in process_names:
        fg_elevated = is_elevated(fg_pid)
        if current_elevated is False and fg_elevated is not False: sys.exit(24)
        print(json.dumps({"title": fg_title, "processName": fg_process, "elevated": fg_elevated}, ensure_ascii=False))
        sys.exit(0)
candidates = []
diagnostic_candidates = []
poe2_candidates = []
callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
def visit(hwnd, _lparam):
    if not u.IsWindowVisible(hwnd): return True
    title, process_name, executable_path, pid = identity(hwnd)
    stripped = title.strip()
    rect = wintypes.RECT()
    area = 0
    if u.GetWindowRect(hwnd, ctypes.byref(rect)):
        area = max(0, rect.right - rect.left) * max(0, rect.bottom - rect.top)
    minimized = bool(u.IsIconic(hwnd))
    is_fg = hwnd == foreground
    if is_poe2_process(process_name) or is_poe2_title(stripped) or (process_name and process_name.casefold() in process_names) or any(h in stripped.casefold() for h in diagnostic_title_hints):
        diagnostic_candidates.append({"title": stripped, "processName": process_name, "executablePath": executable_path, "foreground": is_fg, "minimized": minimized, "area": area})
    if is_poe2_process(process_name) or (is_poe2_title(stripped) and process_name.casefold() not in _ignored_non_game):
        poe2_candidates.append((minimized, not is_fg, -area, stripped, process_name))
        return True
    if title_priority(title) >= len(titles) or is_poe2_process(process_name) or process_name.casefold() not in process_names: return True
    candidates.append((title_priority(title), minimized, hwnd != foreground, -area, int(hwnd), title, process_name, pid))
    return True
u.EnumWindows(callback_type(visit), 0)
if not candidates:
    payload = {"candidates": diagnostic_candidates}
    if poe2_candidates:
        poe2_candidates.sort(key=lambda item: item[:3])
        _, _, _, poe2_title, poe2_proc = poe2_candidates[0]
        payload.update({"reason": "poe2-unsupported", "windowTitle": poe2_title, "processName": poe2_proc})
        print(json.dumps(payload, ensure_ascii=False))
        sys.exit(27)
    print(json.dumps(payload, ensure_ascii=False))
    sys.exit(23)
candidates.sort(key=lambda item: item[:5])
_, _, _, _, hwnd_value, selected_title, selected_process, selected_pid = candidates[0]
hwnd = wintypes.HWND(hwnd_value)
selected_elevated = is_elevated(selected_pid)
if current_elevated is False and selected_elevated is not False: sys.exit(24)

current_thread = k.GetCurrentThreadId()
foreground_thread = u.GetWindowThreadProcessId(foreground, None) if foreground else 0
target_thread = u.GetWindowThreadProcessId(hwnd, None)
attached_foreground = bool(foreground_thread and foreground_thread != current_thread and u.AttachThreadInput(current_thread, foreground_thread, True))
attached_target = bool(target_thread and target_thread != current_thread and target_thread != foreground_thread and u.AttachThreadInput(current_thread, target_thread, True))
try:
    if u.IsIconic(hwnd): u.ShowWindow(hwnd, 9)
    u.BringWindowToTop(hwnd)
    u.SetForegroundWindow(hwnd)
    u.SetFocus(hwnd)
finally:
    if attached_target: u.AttachThreadInput(current_thread, target_thread, False)
    if attached_foreground: u.AttachThreadInput(current_thread, foreground_thread, False)
deadline = time.monotonic() + 2.0
while time.monotonic() < deadline and u.GetForegroundWindow() != hwnd_value: time.sleep(0.05)
if u.GetForegroundWindow() != hwnd_value: sys.exit(25)
actual_title, actual_process, _, _ = identity(hwnd)
if actual_title != selected_title or actual_process.casefold() != selected_process.casefold(): sys.exit(26)
print(json.dumps({"title": actual_title, "processName": actual_process, "elevated": selected_elevated}, ensure_ascii=False))
`.trim()
}

/**
 * Purpose: 在受控 Python 子进程中枚举并激活 Windows 游戏窗口。
 * Inputs: Python 路径、标题/进程白名单，可注入 execFile 供测试。
 * Outputs: 始终 resolve 结构化结果；不抛出子进程错误。
 * Edge cases: Python 缺失、权限不匹配、目标变化、超时均失败关闭。
 */
function runLocalWindowsGameActivation({
  pythonPath,
  scriptPath,
  args,
  titles = [],
  processNames = [],
  currentServerId = '',
  execFileImpl
}) {
  return new Promise(resolve => {
    const finish = (result) => resolve(result)
    try {
      execFileImpl(
        pythonPath,
        [scriptPath, ...args],
        {
          windowsHide: true,
          timeout: WINDOWS_GAME_ACTIVATION_TIMEOUT_MS,
          encoding: 'utf8',
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1'
          }
        },
        (error, stdout = '') => {
          if (error) {
            const rawCode = WINDOWS_EXIT_CODE_MAP[Number(error.code)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
            return finish(refineUnmatchedActivationFailure({
              code: rawCode,
              stdout,
              titles,
              processNames,
              currentServerId
            }))
          }
          let target
          try { target = JSON.parse(String(stdout).trim() || '{}') } catch { /* 激活脚本退出码为 0，非 JSON 输出按空目标处理 */ }
          finish({ success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED, target })
        }
      )
    } catch {
      finish({ success: false, code: WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR })
    }
  })
}

/**
 * Purpose: 通过内置脚本查找并激活 Windows 下的游戏窗口，必要时自动回退至提权自动化宿主。
 * Inputs: { pythonPath, titles, processNames, currentServerId, execFileImpl }
 * Outputs: Promise<{ success, code, message?, diagnostic?, target? }>
 * Edge cases: 普通权限面对管理员游戏返回退出码 24 时，立即通过提权宿主重试而不缓存普通权限。
 */
export async function activateWindowsGameWindow({
  pythonPath,
  titles,
  processNames,
  currentServerId = '',
  execFileImpl = execFile
} = {}) {
  if (!pythonPath || typeof execFileImpl !== 'function') {
    return { success: false, code: WINDOW_ACTIVATION_CODES.PYTHON_UNAVAILABLE }
  }
  const broker = execFileImpl === execFile ? getElevatedAutomation() : null
  if (broker) {
    const scriptPath = resolveBundledScriptPath('activate_game_window.py', {
      isPackaged: Boolean(process.resourcesPath && !process.defaultApp),
      resourcesPath: process.resourcesPath
    })
    const args = [JSON.stringify(titles || []), JSON.stringify(processNames || [])]
    const runViaBroker = async (forceElevated) => {
      try {
        const result = await execOperationProcess({
          operationId: 'window.activate-game',
          pythonPath,
          scriptPath,
          args,
          timeoutMs: WINDOWS_GAME_ACTIVATION_TIMEOUT_MS + 60_000,
          forceElevated
        })
        if (!result) return null
        if (result.exitCode !== 0) {
          const rawCode = WINDOWS_EXIT_CODE_MAP[Number(result.exitCode)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
          return refineUnmatchedActivationFailure({
            code: rawCode,
            stdout: result.stdout,
            titles,
            processNames,
            currentServerId
          })
        }
        let target
        try { target = JSON.parse(String(result.stdout).trim() || '{}') } catch { /* 激活脚本退出码为 0，非 JSON 输出按空目标处理 */ }
        return { success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED, target }
      } catch (error) {
        if (error?.code === 'ELEVATION_CANCELLED') {
          return {
            success: false,
            code: WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH,
            uacCancelled: true,
            message: '您取消了管理员授权，无法向管理员权限游戏发送点击；请重新触发并在系统弹窗中点“是”，或右键以管理员身份运行流放助手'
          }
        }
        if (error?.code === 'ELEVATION_BLOCKED_BY_AV') {
          return { success: false, code: WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED }
        }
        return { success: false, code: WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR }
      }
    }
    // 高权限 Host 已连接时直接复用命名管道；否则优先本地执行一次 activate_game_window.py
    // （脚本内部自带权限校验并返回退出码 24），避免额外冷启动权限探测 Python 子进程。
    if (broker.hasActiveConnection?.()) {
      const elevated = await runViaBroker(false)
      if (elevated) return elevated
    }
    const localResult = await runLocalWindowsGameActivation({
      pythonPath,
      scriptPath,
      args,
      titles,
      processNames,
      currentServerId,
      execFileImpl
    })
    if (localResult.success) {
      if (localResult.target?.elevated === false) {
        broker.markStandardGameElevation?.()
      }
      return localResult
    }
    if (localResult.code === WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH) {
      const retried = await runViaBroker(true)
      if (retried) return retried
    }
    return localResult
  }
  return new Promise(resolve => {
    const finish = (result) => resolve(result)
    try {
      execFileImpl(
        pythonPath,
        ['-c', windowsGameActivationScript(), JSON.stringify(titles || []), JSON.stringify(processNames || [])],
        { windowsHide: true, timeout: WINDOWS_GAME_ACTIVATION_TIMEOUT_MS, encoding: 'utf8' },
        (error, stdout = '') => {
          if (error) {
            const rawCode = WINDOWS_EXIT_CODE_MAP[Number(error.code)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
            return finish(refineUnmatchedActivationFailure({
              code: rawCode,
              stdout,
              titles,
              processNames,
              currentServerId
            }))
          }
          let target
          try { target = JSON.parse(String(stdout).trim() || '{}') } catch { /* 激活脚本退出码为 0，非 JSON 输出按空目标处理 */ }
          finish({ success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED, target })
        }
      )
    } catch {
      finish({ success: false, code: WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR })
    }
  })
}

/**
 * Purpose: 为主进程业务提供唯一的游戏/助手窗口激活入口。
 * Preconditions: gameWindowRegistry 已初始化；主窗口恢复时 getMainWindow 可用。
 */
export class WindowActivationService {
  constructor({
    gameWindowRegistry,
    getMainWindow = () => null,
    pythonPathProvider = () => '',
    currentServerIdProvider = () => '',
    getFastForegroundContext = null,
    platform = process.platform,
    execFileImpl = execFile,
    activateWindowsGame = activateWindowsGameWindow,
    restoreMainWindow = restoreWindowToForeground,
    restoreWindowsMain = restoreWindowsNativeWindowFocus,
    onGameNotFound = null,
    onElevationBlocked = null
  } = {}) {
    this.gameWindowRegistry = gameWindowRegistry
    this.getMainWindow = getMainWindow
    this.pythonPathProvider = pythonPathProvider
    this.currentServerIdProvider = typeof currentServerIdProvider === 'function' ? currentServerIdProvider : () => ''
    this.getFastForegroundContext = getFastForegroundContext
    this.platform = platform
    this.execFileImpl = execFileImpl
    this.activateWindowsGame = activateWindowsGame
    this.restoreMainWindow = restoreMainWindow
    this.restoreWindowsMain = restoreWindowsMain
    this.onGameNotFound = typeof onGameNotFound === 'function' ? onGameNotFound : null
    this.onElevationBlocked = typeof onElevationBlocked === 'function' ? onElevationBlocked : null
    this.lastFailure = null
  }

  // Outputs: Windows 返回受控成败码、可选动态诊断消息与目标摘要；非 Windows 返回安全跳过。
  async activateGame({ source = 'unknown' } = {}) {
    if (this.platform !== 'win32') {
      this.lastFailure = null
      return { success: true, code: WINDOW_ACTIVATION_CODES.PLATFORM_SKIPPED }
    }
    if (source === 'bag-auto-stash' && typeof this.getFastForegroundContext === 'function') {
      try {
        const fast = this.getFastForegroundContext()
        if (fast?.foreground === true && fast?.elevationVerified === true) {
          this.lastFailure = null
          const target = limitedTarget(fast.target)
          return {
            success: true,
            code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED,
            fastPath: true,
            ...(target ? { target } : {})
          }
        }
      } catch {
        // 快路径状态读取异常时回退标准激活
      }
    }
    const pythonPath = this.pythonPathProvider()
    const processNames = this.gameWindowRegistry?.getProcessNames?.() || []
    const result = await this.activateWindowsGame({
      pythonPath,
      titles: this.gameWindowRegistry?.getTitles?.() || [],
      processNames,
      currentServerId: this.currentServerIdProvider?.() || '',
      execFileImpl: this.execFileImpl
    })
    const response = {
      success: Boolean(result?.success),
      code: result?.code || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR,
      ...(result?.uacCancelled === true ? { uacCancelled: true } : {}),
      ...(result?.message ? { message: String(result.message) } : {}),
      ...(result?.diagnostic ? { diagnostic: result.diagnostic } : {})
    }
    if (response.success) {
      this.lastFailure = null
    } else {
      this.lastFailure = {
        code: response.code,
        message: response.message || gameActivationFailureMessage(response.code)
      }
      if (response.code === WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND) {
        try { this.onGameNotFound?.({ source, pythonPath, processNames }) } catch { /* 遥测回调失败不影响窗口激活主流程 */ }
      } else if (
        response.code === WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED
        || (response.code === WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH && result?.uacCancelled !== true)
      ) {
        try {
          this.onElevationBlocked?.(
            response.code === WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED ? 'av_blocked' : 'uipi_denied'
          )
        } catch { /* 遥测回调失败不影响窗口激活主流程 */ }
      }
    }
    const target = limitedTarget(result?.target)
    if (target) response.target = target
    return response
  }

  gameFailureMessage(codeOrResult) {
    if (codeOrResult && typeof codeOrResult === 'object') {
      return gameActivationFailureMessage(codeOrResult)
    }
    if (typeof codeOrResult === 'string' && this.lastFailure?.code === codeOrResult && this.lastFailure?.message) {
      return this.lastFailure.message
    }
    return gameActivationFailureMessage(codeOrResult)
  }

  // Outputs: 恢复主窗口的结构化结果；窗口不可用或两次聚焦失败时关闭返回失败。
  async activateMain({ source = 'unknown' } = {}) {
    void source
    const window = this.getMainWindow()
    if (!window || window.isDestroyed?.()) {
      return { success: false, code: WINDOW_ACTIVATION_CODES.MAIN_UNAVAILABLE }
    }
    const success = await this.restoreMainWindow(window, {
      nativeFocusFn: this.platform === 'win32'
        ? target => this.restoreWindowsMain(target, {
            platform: this.platform,
            pythonPath: this.pythonPathProvider(),
            execFileImpl: this.execFileImpl
          })
        : null
    })
    return {
      success: Boolean(success),
      code: success ? WINDOW_ACTIVATION_CODES.MAIN_ACTIVATED : WINDOW_ACTIVATION_CODES.FOCUS_REFUSED
    }
  }
}
