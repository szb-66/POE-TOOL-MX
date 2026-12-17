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

const WINDOWS_GAME_ACTIVATION_TIMEOUT_MS = 4000

export const WINDOW_ACTIVATION_CODES = Object.freeze({
  GAME_ACTIVATED: 'game-activated',
  MAIN_ACTIVATED: 'main-activated',
  PLATFORM_SKIPPED: 'platform-skipped',
  GAME_NOT_FOUND: 'game-not-found',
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
  26: WINDOW_ACTIVATION_CODES.TARGET_CHANGED
})

const GAME_FAILURE_MESSAGES = Object.freeze({
  [WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND]: '未找到同时匹配窗口名称和客户端进程的游戏窗口',
  [WINDOW_ACTIVATION_CODES.PYTHON_UNAVAILABLE]: '本机自动化运行环境不可用，无法激活游戏窗口',
  [WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH]: '游戏以管理员权限运行，请批准管理员授权以激活游戏窗口',
  [WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED]: '管理员权限请求疑似被杀毒软件拦截，请切回流放助手查看解决方法，或尝试以管理员身份运行流放助手',
  [WINDOW_ACTIVATION_CODES.FOCUS_REFUSED]: '系统拒绝将游戏窗口切换到前台',
  [WINDOW_ACTIVATION_CODES.TARGET_CHANGED]: '游戏窗口在激活过程中已关闭或身份发生变化',
  [WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR]: '游戏窗口激活过程发生异常'
})

// Purpose: 将稳定激活原因码转为用户可读中文；未知码保留受限原因值。
export function gameActivationFailureMessage(code) {
  return GAME_FAILURE_MESSAGES[code] || `无法激活游戏窗口（${code || 'unknown'}）`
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
u = ctypes.windll.user32
k = ctypes.windll.kernel32
titles = tuple(str(v).strip() for v in json.loads(sys.argv[1]) if str(v).strip())
process_names = tuple(os.path.basename(str(v).strip()).casefold() for v in json.loads(sys.argv[2]) if str(v).strip())
u.GetForegroundWindow.restype = wintypes.HWND
u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
u.GetWindowThreadProcessId.restype = wintypes.DWORD
k.OpenProcess.restype = wintypes.HANDLE
k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
k.QueryFullProcessImageNameW.restype = wintypes.BOOL
k.CloseHandle.argtypes = [wintypes.HANDLE]

def identity(hwnd):
    if not hwnd or not u.IsWindow(hwnd): return ("", "", 0)
    length = u.GetWindowTextLengthW(hwnd)
    title_buffer = ctypes.create_unicode_buffer(length + 1)
    u.GetWindowTextW(hwnd, title_buffer, length + 1)
    pid = wintypes.DWORD()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    process_name = ""
    handle = k.OpenProcess(0x1000, False, pid.value) if pid.value else None
    if handle:
        try:
            size = wintypes.DWORD(32768)
            process_buffer = ctypes.create_unicode_buffer(size.value)
            if k.QueryFullProcessImageNameW(handle, 0, process_buffer, ctypes.byref(size)):
                process_name = os.path.basename(process_buffer.value)
        finally:
            k.CloseHandle(handle)
    return (title_buffer.value, process_name, pid.value)

_poe2_title_patterns = (
    re.compile(r"(?:^|[^a-z0-9])path\s+of\s+exile\s*2(?=$|[^a-z0-9])", re.IGNORECASE),
    re.compile(r"流放之路\s*[:：\-\s]*降[临臨]"),
    re.compile(r"流放之路\s*2(?=$|[^\d])"),
    re.compile(r"流亡黯道\s*2(?=$|[^\d])"),
)
_poe2_process_pattern = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\.exe)?$", re.IGNORECASE)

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
    process = k.OpenProcess(0x1000, False, pid)
    if not process: return None
    token = wintypes.HANDLE()
    try:
        if not ctypes.windll.advapi32.OpenProcessToken(process, 0x0008, ctypes.byref(token)): return None
        elevated = wintypes.DWORD()
        needed = wintypes.DWORD()
        ok = ctypes.windll.advapi32.GetTokenInformation(token, TokenElevation, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))
        return bool(elevated.value) if ok else None
    finally:
        if token: k.CloseHandle(token)
        k.CloseHandle(process)

foreground = u.GetForegroundWindow()
if foreground and u.IsWindowVisible(foreground) and not u.IsIconic(foreground):
    fg_title, fg_process, fg_pid = identity(foreground)
    if title_priority(fg_title) < len(titles) and not is_poe2_process(fg_process) and fg_process.casefold() in process_names:
        if is_elevated(fg_pid) is True and is_elevated(os.getpid()) is False: sys.exit(24)
        print(json.dumps({"title": fg_title, "processName": fg_process}, ensure_ascii=False))
        sys.exit(0)
candidates = []
callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
def visit(hwnd, _lparam):
    if not u.IsWindowVisible(hwnd): return True
    title, process_name, pid = identity(hwnd)
    if title_priority(title) >= len(titles) or is_poe2_process(process_name) or process_name.casefold() not in process_names: return True
    rect = wintypes.RECT()
    area = 0
    if u.GetWindowRect(hwnd, ctypes.byref(rect)):
        area = max(0, rect.right - rect.left) * max(0, rect.bottom - rect.top)
    candidates.append((title_priority(title), bool(u.IsIconic(hwnd)), hwnd != foreground, -area, int(hwnd), title, process_name, pid))
    return True
u.EnumWindows(callback_type(visit), 0)
if not candidates: sys.exit(23)
candidates.sort(key=lambda item: item[:5])
_, _, _, _, hwnd_value, selected_title, selected_process, selected_pid = candidates[0]
hwnd = wintypes.HWND(hwnd_value)
if is_elevated(selected_pid) is True and is_elevated(os.getpid()) is False: sys.exit(24)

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
actual_title, actual_process, _ = identity(hwnd)
if actual_title != selected_title or actual_process.casefold() != selected_process.casefold(): sys.exit(26)
print(json.dumps({"title": actual_title, "processName": actual_process}, ensure_ascii=False))
`.trim()
}

/**
 * Purpose: 在受控 Python 子进程中枚举并激活 Windows 游戏窗口。
 * Inputs: Python 路径、标题/进程白名单，可注入 execFile 供测试。
 * Outputs: 始终 resolve 结构化结果；不抛出子进程错误。
 * Edge cases: Python 缺失、权限不匹配、目标变化、超时均失败关闭。
 */
function runLocalWindowsGameActivation({ pythonPath, scriptPath, args, execFileImpl }) {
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
            return finish({
              success: false,
              code: WINDOWS_EXIT_CODE_MAP[Number(error.code)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
            })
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
 * Inputs: { pythonPath, titles, processNames, execFileImpl }
 * Outputs: Promise<{ success, code, target? }>
 * Edge cases: 普通权限面对管理员游戏返回退出码 24 时，立即通过提权宿主重试而不缓存普通权限。
 */
export async function activateWindowsGameWindow({
  pythonPath,
  titles,
  processNames,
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
          return {
            success: false,
            code: WINDOWS_EXIT_CODE_MAP[Number(result.exitCode)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
          }
        }
        let target
        try { target = JSON.parse(String(result.stdout).trim() || '{}') } catch { /* 激活脚本退出码为 0，非 JSON 输出按空目标处理 */ }
        return { success: true, code: WINDOW_ACTIVATION_CODES.GAME_ACTIVATED, target }
      } catch (error) {
        if (error?.code === 'ELEVATION_CANCELLED') {
          return { success: false, code: WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH }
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
            return finish({
              success: false,
              code: WINDOWS_EXIT_CODE_MAP[Number(error.code)] || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR
            })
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
    getFastForegroundContext = null,
    platform = process.platform,
    execFileImpl = execFile,
    activateWindowsGame = activateWindowsGameWindow,
    restoreMainWindow = restoreWindowToForeground,
    restoreWindowsMain = restoreWindowsNativeWindowFocus,
    onGameNotFound = null
  } = {}) {
    this.gameWindowRegistry = gameWindowRegistry
    this.getMainWindow = getMainWindow
    this.pythonPathProvider = pythonPathProvider
    this.getFastForegroundContext = getFastForegroundContext
    this.platform = platform
    this.execFileImpl = execFileImpl
    this.activateWindowsGame = activateWindowsGame
    this.restoreMainWindow = restoreMainWindow
    this.restoreWindowsMain = restoreWindowsMain
    this.onGameNotFound = typeof onGameNotFound === 'function' ? onGameNotFound : null
  }

  // Outputs: Windows 返回受控成败码与可选目标摘要；非 Windows 返回安全跳过。
  async activateGame({ source = 'unknown' } = {}) {
    if (this.platform !== 'win32') {
      return { success: true, code: WINDOW_ACTIVATION_CODES.PLATFORM_SKIPPED }
    }
    if (source === 'bag-auto-stash' && typeof this.getFastForegroundContext === 'function') {
      try {
        const fast = this.getFastForegroundContext()
        if (fast?.foreground === true && fast?.elevationVerified === true) {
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
    const result = await this.activateWindowsGame({
      pythonPath: this.pythonPathProvider(),
      titles: this.gameWindowRegistry?.getTitles?.() || [],
      processNames: this.gameWindowRegistry?.getProcessNames?.() || [],
      execFileImpl: this.execFileImpl
    })
    const response = { success: Boolean(result?.success), code: result?.code || WINDOW_ACTIVATION_CODES.ACTIVATION_ERROR }
    if (!response.success && response.code === WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND) {
      try { this.onGameNotFound?.({ source }) } catch { /* 遥测回调失败不影响窗口激活主流程 */ }
    }
    const target = limitedTarget(result?.target)
    if (target) response.target = target
    return response
  }

  gameFailureMessage(code) {
    return gameActivationFailureMessage(code)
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
