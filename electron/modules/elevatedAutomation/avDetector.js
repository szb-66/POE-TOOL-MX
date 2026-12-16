import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const ANTIVIRUS_PROCESS_RULES = Object.freeze([
  Object.freeze({
    name: '360安全卫士 / 360杀毒',
    thirdParty: true,
    processes: Object.freeze(['360tray.exe', '360sd.exe', 'zhudongfangyu.exe'])
  }),
  Object.freeze({
    name: '火绒安全软件',
    thirdParty: true,
    processes: Object.freeze(['hipstray.exe', 'wsctrl.exe', 'usysdiag.exe'])
  }),
  Object.freeze({
    name: '腾讯电脑管家',
    thirdParty: true,
    processes: Object.freeze(['qqpctray.exe', 'qqpcrtp.exe'])
  }),
  Object.freeze({
    name: '金山毒霸',
    thirdParty: true,
    processes: Object.freeze(['kxetray.exe', 'kxescore.exe'])
  }),
  Object.freeze({
    name: '卡巴斯基',
    thirdParty: true,
    processes: Object.freeze(['avp.exe', 'avpui.exe'])
  }),
  Object.freeze({
    name: 'Windows 安全中心',
    thirdParty: false,
    processes: Object.freeze(['msmpeng.exe', 'securityhealthsystray.exe'])
  })
])

const PROCESS_TO_RULE = new Map(
  ANTIVIRUS_PROCESS_RULES.flatMap(rule => rule.processes.map(proc => [proc, rule]))
)

const KNOWN_AV_PROCESS_JSON = JSON.stringify([...PROCESS_TO_RULE.keys()])

export const AV_SNAPSHOT_SCRIPT = [
  'import ctypes, json, os',
  'from ctypes import wintypes',
  `KNOWN = frozenset(${KNOWN_AV_PROCESS_JSON})`,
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
  'k = ctypes.WinDLL("kernel32", use_last_error=True)',
  'k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]',
  'k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE',
  'k.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]',
  'k.Process32FirstW.restype = wintypes.BOOL',
  'k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]',
  'k.Process32NextW.restype = wintypes.BOOL',
  'k.CloseHandle.argtypes = [wintypes.HANDLE]',
  'k.CloseHandle.restype = wintypes.BOOL',
  'matched = []',
  'seen = set()',
  'snap = k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)',
  'if snap and snap != INVALID_HANDLE_VALUE:',
  ' try:',
  '  entry = PROCESSENTRY32W()',
  '  entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)',
  '  if k.Process32FirstW(snap, ctypes.byref(entry)):',
  '   while True:',
  '    name = os.path.basename(entry.szExeFile or "").casefold()',
  '    if name in KNOWN and name not in seen:',
  '     seen.add(name)',
  '     matched.append(name)',
  '    if not k.Process32NextW(snap, ctypes.byref(entry)): break',
  ' finally:',
  '  k.CloseHandle(snap)',
  'print(json.dumps(matched, ensure_ascii=False))'
].join('\n')

/**
 * 将进程名列表映射为去重且按优先级排序的安全软件名称列表（第三方杀软优先于 Windows 安全中心）。
 */
export function mapProcessNamesToAvNames(processNames = []) {
  if (!Array.isArray(processNames) || processNames.length === 0) return []
  const thirdParty = []
  const builtIn = []
  const seen = new Set()

  for (const raw of processNames) {
    const normalized = path.win32.basename(String(raw || '').trim()).toLowerCase()
    if (!normalized) continue
    const rule = PROCESS_TO_RULE.get(normalized)
    if (!rule || seen.has(rule.name)) continue
    seen.add(rule.name)
    if (rule.thirdParty) thirdParty.push(rule.name)
    else builtIn.push(rule.name)
  }

  return [...thirdParty, ...builtIn]
}

/**
 * 冷路径只读识别当前系统运行中的常见安全软件（仅使用 Win32 进程快照，不调 PowerShell/WMI）。
 */
export async function detectRunningAntivirus({
  platform = process.platform,
  pythonPath = '',
  execFileImpl = execFileAsync
} = {}) {
  if (platform !== 'win32' || !pythonPath) return []
  try {
    const { stdout } = await execFileImpl(pythonPath, ['-I', '-c', AV_SNAPSHOT_SCRIPT], {
      windowsHide: true,
      timeout: 2500,
      encoding: 'utf8',
      maxBuffer: 256 * 1024
    })
    const parsed = JSON.parse(String(stdout || '').trim() || '[]')
    return mapProcessNamesToAvNames(parsed)
  } catch {
    return []
  }
}
