import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const CURRENT_ELEVATION_SCRIPT = [
  'import ctypes, sys',
  'from ctypes import wintypes',
  'k = ctypes.WinDLL("kernel32", use_last_error=True)',
  'a = ctypes.WinDLL("advapi32", use_last_error=True)',
  'k.GetCurrentProcess.argtypes = []',
  'k.GetCurrentProcess.restype = wintypes.HANDLE',
  'k.CloseHandle.argtypes = [wintypes.HANDLE]',
  'k.CloseHandle.restype = wintypes.BOOL',
  'a.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]',
  'a.OpenProcessToken.restype = wintypes.BOOL',
  'a.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]',
  'a.GetTokenInformation.restype = wintypes.BOOL',
  'token = wintypes.HANDLE()',
  'if not a.OpenProcessToken(k.GetCurrentProcess(), 0x0008, ctypes.byref(token)): sys.exit(2)',
  'elevated = wintypes.DWORD()',
  'needed = wintypes.DWORD()',
  'ok = a.GetTokenInformation(token, 20, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))',
  'k.CloseHandle(token)',
  'print("1" if (ok and elevated.value) else "0")'
].join('\n')

export const TARGET_GAME_ELEVATION_SCRIPT = [
  'import ctypes, json, os, re',
  'from ctypes import wintypes',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'k = ctypes.WinDLL("kernel32", use_last_error=True)',
  'a = ctypes.WinDLL("advapi32", use_last_error=True)',
  'INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value',
  'TH32CS_SNAPPROCESS = 0x00000002',
  'class PROCESSENTRY32W(ctypes.Structure):',
  ' _fields_ = [',
  '  ("dwSize", wintypes.DWORD),',
  '  ("cntUsage", wintypes.DWORD),',
  '  ("th32ProcessID", wintypes.DWORD),',
  '  ("th32DefaultHeapID", ctypes.c_size_t),',
  '  ("th32ModuleID", wintypes.DWORD),',
  '  ("cntThreads", wintypes.DWORD),',
  '  ("th32ParentProcessID", wintypes.DWORD),',
  '  ("pcPriClassBase", wintypes.LONG),',
  '  ("dwFlags", wintypes.DWORD),',
  '  ("szExeFile", wintypes.WCHAR * 260),',
  ' ]',
  'cb = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)',
  'u.IsWindowVisible.argtypes = [wintypes.HWND]',
  'u.IsWindowVisible.restype = wintypes.BOOL',
  'u.GetWindowTextLengthW.argtypes = [wintypes.HWND]',
  'u.GetWindowTextLengthW.restype = ctypes.c_int',
  'u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]',
  'u.GetWindowTextW.restype = ctypes.c_int',
  'u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]',
  'u.GetWindowThreadProcessId.restype = wintypes.DWORD',
  'u.EnumWindows.argtypes = [cb, wintypes.LPARAM]',
  'u.EnumWindows.restype = wintypes.BOOL',
  'k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]',
  'k.OpenProcess.restype = wintypes.HANDLE',
  'k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]',
  'k.QueryFullProcessImageNameW.restype = wintypes.BOOL',
  'k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]',
  'k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE',
  'k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]',
  'k.Process32FirstW.restype = wintypes.BOOL',
  'k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]',
  'k.Process32NextW.restype = wintypes.BOOL',
  'k.CloseHandle.argtypes = [wintypes.HANDLE]',
  'k.CloseHandle.restype = wintypes.BOOL',
  'a.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]',
  'a.OpenProcessToken.restype = wintypes.BOOL',
  'a.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]',
  'a.GetTokenInformation.restype = wintypes.BOOL',
  'DEFAULT_TITLES = ("流放之路", "Path of Exile", "流亡黯道")',
  'DEFAULT_PROCESS_NAMES = ("pathofexile.exe", "pathofexile_x64.exe", "pathofexilesteam.exe", "pathofexile_x64steam.exe", "pathofexileegs.exe", "pathofexile_x64egs.exe", "pathofexile_x64tencent.exe", "pathofexiletencent.exe", "pathofexile_kg.exe", "pathofexile_x64_kg.exe", "pathofexile_x64kg.exe", "pathofexile_x64garena.exe", "pathofexilegarena.exe", "pathofexiletw.exe", "pathofexile_x64tw.exe")',
  'POE2_TITLE_PATTERNS = (re.compile(r"(?:^|[^a-z0-9])path\\s+of\\s+exile\\s*2(?=$|[^a-z0-9])", re.I), re.compile(r"流放之路\\s*[:：\\-\\s]*降[临臨]"), re.compile(r"流放之路\\s*2(?=$|[^\\d])"), re.compile(r"流亡黯道\\s*2(?=$|[^\\d])"))',
  'POE2_PROCESS_RE = re.compile(r"^pathofexile2(?:[_-]?[a-z0-9]+)*(?:\\.exe)?$", re.I)',
  'p = os.environ.get("POE_GAME_WINDOW_TITLES_FILE", "")',
  'titles, process_names = DEFAULT_TITLES, DEFAULT_PROCESS_NAMES',
  'if p:',
  ' try:',
  '  with open(p, "r", encoding="utf-8") as fp:',
  '   data = json.load(fp)',
  '  tv = data.get("titles") if isinstance(data, dict) else data',
  '  pv = data.get("processNames") if isinstance(data, dict) else None',
  '  if isinstance(tv, list) and tv: titles = tuple(str(v).strip() for v in tv if str(v).strip())',
  '  if isinstance(pv, list) and pv: process_names = tuple(os.path.basename(str(v).strip()).casefold() for v in pv if str(v).strip())',
  ' except Exception: pass',
  'process_name_set = {name for name in process_names if name and not POE2_PROCESS_RE.match(name)}',
  'def is_elevated(pid):',
  ' if not pid: return None',
  ' ctypes.set_last_error(0)',
  ' hproc = k.OpenProcess(0x1000, False, int(pid))',
  ' if not hproc:',
  '  return True if ctypes.get_last_error() == 5 else None',
  ' token = wintypes.HANDLE()',
  ' try:',
  '  ctypes.set_last_error(0)',
  '  if not a.OpenProcessToken(hproc, 0x0008, ctypes.byref(token)):',
  '   return True if ctypes.get_last_error() == 5 else None',
  '  elevated = wintypes.DWORD()',
  '  needed = wintypes.DWORD()',
  '  ok = a.GetTokenInformation(token, 20, ctypes.byref(elevated), ctypes.sizeof(elevated), ctypes.byref(needed))',
  '  return bool(elevated.value) if ok else None',
  ' finally:',
  '  if token and token.value: k.CloseHandle(token)',
  '  k.CloseHandle(hproc)',
  'found = []',
  'seen_pids = set()',
  'def visit(hwnd, _):',
  ' if not u.IsWindowVisible(hwnd): return True',
  ' length = u.GetWindowTextLengthW(hwnd)',
  ' buf = ctypes.create_unicode_buffer(length + 1)',
  ' u.GetWindowTextW(hwnd, buf, length + 1)',
  ' raw_title = buf.value.strip()',
  ' if any(pat.search(raw_title) for pat in POE2_TITLE_PATTERNS): return True',
  ' tf = raw_title.casefold()',
  ' if not any(t.casefold() in tf for t in titles if t): return True',
  ' pid = wintypes.DWORD()',
  ' u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))',
  ' if not pid.value or pid.value in seen_pids: return True',
  ' ctypes.set_last_error(0)',
  ' hproc = k.OpenProcess(0x1000, False, pid.value)',
  ' if not hproc:',
  '  return True',
  ' pname = ""',
  ' try:',
  '  size = wintypes.DWORD(32768)',
  '  pbuf = ctypes.create_unicode_buffer(size.value)',
  '  if k.QueryFullProcessImageNameW(hproc, 0, pbuf, ctypes.byref(size)):',
  '   pname = os.path.basename(pbuf.value).casefold()',
  ' finally:',
  '  k.CloseHandle(hproc)',
  ' if pname and not POE2_PROCESS_RE.match(pname) and pname in process_name_set:',
  '  seen_pids.add(pid.value)',
  '  found.append(is_elevated(pid.value))',
  ' return True',
  'u.EnumWindows(cb(visit), 0)',
  'if not found:',
  ' snap = k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)',
  ' if snap and snap != INVALID_HANDLE_VALUE:',
  '  try:',
  '   entry = PROCESSENTRY32W()',
  '   entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)',
  '   if k.Process32FirstW(snap, ctypes.byref(entry)):',
  '    while True:',
  '     exe_name = os.path.basename(entry.szExeFile or "").casefold()',
  '     if exe_name and not POE2_PROCESS_RE.match(exe_name) and exe_name in process_name_set:',
  '      pid_val = int(entry.th32ProcessID)',
  '      if pid_val and pid_val not in seen_pids:',
  '       seen_pids.add(pid_val)',
  '       found.append(is_elevated(pid_val))',
  '     if not k.Process32NextW(snap, ctypes.byref(entry)): break',
  '  finally:',
  '   k.CloseHandle(snap)',
  'if not found: print("not_running")',
  'elif any(v is True for v in found): print("elevated")',
  'elif all(v is False for v in found): print("standard")',
  'else: print("unknown")'
].join('\n')

/**
 * 探测当前 Electron 进程是否已处于管理员权限。
 * 非 Windows 返回 false；探测失败返回 null。
 */
export async function probeCurrentProcessElevated({
  platform = process.platform,
  pythonPath = '',
  execFileImpl = execFileAsync
} = {}) {
  if (platform !== 'win32') return false
  if (!pythonPath) return null
  try {
    const { stdout } = await execFileImpl(pythonPath, ['-c', CURRENT_ELEVATION_SCRIPT], {
      windowsHide: true,
      timeout: 3000,
      encoding: 'utf8'
    })
    const trimmed = String(stdout || '').trim()
    if (trimmed === '1') return true
    if (trimmed === '0') return false
    return null
  } catch {
    return null
  }
}

/**
 * 探测目标游戏进程权限：
 * - 返回 'not_running'：未检测到运行中的《流放之路》进程或窗口（免 UAC）
 * - 返回 'standard'：明确确认游戏以普通权限运行（免 UAC）
 * - 返回 'elevated'：游戏以管理员权限运行（需提权 Host）
 * - 返回 'unknown'：检测到游戏进程但因未知原因无法确认权限（按安全策略视作需提权）
 */
export async function probeTargetGameElevation({
  platform = process.platform,
  pythonPath = '',
  env = process.env,
  execFileImpl = execFileAsync
} = {}) {
  if (platform !== 'win32') return 'standard'
  if (!pythonPath) return 'unknown'
  try {
    const { stdout } = await execFileImpl(pythonPath, ['-c', TARGET_GAME_ELEVATION_SCRIPT], {
      windowsHide: true,
      timeout: 3000,
      encoding: 'utf8',
      env
    })
    const value = String(stdout || '').trim()
    if (value === 'standard' || value === 'elevated' || value === 'not_running' || value === 'unknown') {
      return value
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}
