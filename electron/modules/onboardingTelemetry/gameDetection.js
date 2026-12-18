import { execFile } from 'node:child_process'
import { DEFAULT_GAME_WINDOW_PROCESS_NAMES, normalizeGameWindowProcessNames } from '../../../shared/gameWindowTitles.js'

const sources = new Map([
  ['price-check-capture', 'price_check'], ['price-check-overlay-close', 'price_check_close'],
  ['chaos-recipe-pickup', 'chaos_recipe'], ['chaos-recipe-resume', 'chaos_recipe'],
  ['stash-pickup-preview', 'stash'], ['stash-pickup-start', 'stash'],
  ['junfeng-preview', 'kingsmarch'], ['junfeng-pickup-start', 'kingsmarch'],
  ['faustus-start', 'faustus'], ['puzzle-auto-placement', 'puzzle'],
  ['puzzle-border-probe', 'puzzle'], ['puzzle-analysis', 'puzzle'],
  ['sanctum-start', 'sanctum'], ['sanctum-calibration', 'sanctum'],
  ['bag-auto-stash', 'deposit'], ['batch-inventory-scan', 'batch_scan'],
  ['combat-sample-pixel', 'combat'], ['combat-portal', 'combat'],
  ['generated-automation', 'script'], ['screen-picker', 'selection']
])
const features = new Set([...sources.values(), 'unknown', 'other'])
const matches = new Set(['matched', 'none', 'mismatch', 'unknown'])
const states = new Set(['foreground', 'background', 'minimized', 'hidden', 'missing', 'unknown'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function detectionFeature(source) {
  return sources.get(source) || (!source || source === 'unknown' ? 'unknown' : 'other')
}

// 配置可包含任意应用，只允许内置游戏名通过探针和离线队列的边界。
const knownNames = new Set(DEFAULT_GAME_WINDOW_PROCESS_NAMES.map(name => name.toLowerCase()))
function candidateFields(names) {
  if (!Array.isArray(names)) return {}
  const unique = new Map()
  for (const name of names) {
    if (typeof name !== 'string' || name.length > 128 || !/^[A-Za-z0-9_]+\.exe$/i.test(name)) continue
    const key = name.toLowerCase()
    if (knownNames.has(key) && !unique.has(key)) unique.set(key, name)
    if (unique.size === 8) break
  }
  return { candidate_process_names: [...unique.values()] }
}

export function sanitizeDetectionEvent(raw) {
  if (typeof raw?.event_id !== 'string' || !uuid.test(raw.event_id)) return null
  if (typeof raw.occurred_at !== 'string' || !Number.isFinite(Date.parse(raw.occurred_at)) ||
      new Date(raw.occurred_at).toISOString() !== raw.occurred_at) return null
  if (typeof raw.client_version !== 'string' || !/^v?\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/.test(raw.client_version) ||
      raw.client_version.length > 32) return null
  return {
    event_id: raw.event_id,
    occurred_at: raw.occurred_at,
    client_version: raw.client_version,
    feature_key: features.has(raw.feature_key) ? raw.feature_key : 'unknown',
    process_match: matches.has(raw.process_match) ? raw.process_match : 'unknown',
    window_state: states.has(raw.window_state) ? raw.window_state : 'unknown',
    ...candidateFields(raw.candidate_process_names)
  }
}

// 复用同一次快照，PID 和窗口句柄仅用于子进程内关联。
const probeScript = String.raw`
import ctypes as c, ctypes.wintypes as w, json, sys
k = c.WinDLL('kernel32', use_last_error=True)
u = c.WinDLL('user32', use_last_error=True)
class Entry(c.Structure):
    _fields_ = [('size', w.DWORD), ('usage', w.DWORD), ('pid', w.DWORD),
                ('heap', c.c_size_t), ('module', w.DWORD), ('threads', w.DWORD),
                ('parent', w.DWORD), ('priority', w.LONG), ('flags', w.DWORD),
                ('name', w.WCHAR * 260)]
k.CreateToolhelp32Snapshot.restype = w.HANDLE
k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [w.HANDLE, c.POINTER(Entry)]
k.CloseHandle.argtypes = [w.HANDLE]
allowed, known = [{s.casefold() for s in names} for names in json.loads(sys.argv[1])]
matched, mismatch = set(), set()
candidates = {}
snap = k.CreateToolhelp32Snapshot(2, 0)
if snap in (None, w.HANDLE(-1).value): raise c.WinError(c.get_last_error())
try:
    e = Entry()
    e.size = c.sizeof(e)
    if not k.Process32FirstW(snap, c.byref(e)): raise c.WinError(c.get_last_error())
    while True:
        name = e.name.casefold()
        if name in allowed: matched.add(e.pid)
        elif name in known: mismatch.add(e.pid)
        if name in known and e.name.isascii() and len(name) <= 128 and len(candidates) < 8:
            candidates.setdefault(name, e.name)
        if not k.Process32NextW(snap, c.byref(e)): break
    if c.get_last_error() != 18: raise c.WinError(c.get_last_error())
finally:
    k.CloseHandle(snap)
targets = matched or mismatch
u.GetForegroundWindow.restype = w.HWND
u.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
u.IsWindowVisible.argtypes = u.IsIconic.argtypes = [w.HWND]
foreground = u.GetForegroundWindow()
states = set()
@c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
def visit(hwnd, _):
    pid = w.DWORD()
    if not u.GetWindowThreadProcessId(hwnd, c.byref(pid)): return True
    if pid.value in targets:
        if not u.IsWindowVisible(hwnd): states.add('hidden')
        elif u.IsIconic(hwnd): states.add('minimized')
        elif hwnd == foreground: states.add('foreground')
        else: states.add('background')
    return True
if targets and not u.EnumWindows(visit, 0): raise c.WinError(c.get_last_error())
state = next((s for s in ('foreground','background','minimized','hidden') if s in states), 'missing')
print(json.dumps(dict(process_match='matched' if matched else 'mismatch' if mismatch else 'none',
                      window_state=state, candidate_process_names=list(candidates.values()))))
`

export async function probeGameDetection({ pythonPath, processNames }, run = execFile) {
  if (!pythonPath) return null
  const names = JSON.stringify([normalizeGameWindowProcessNames(processNames), DEFAULT_GAME_WINDOW_PROCESS_NAMES])
  return new Promise(resolve => {
    run(pythonPath, ['-I', '-S', '-c', probeScript, names],
      { windowsHide: true, timeout: 3000, maxBuffer: 2048, encoding: 'utf8' }, (error, stdout) => {
        if (error) return resolve(null)
        try {
          const { process_match, window_state, candidate_process_names } = JSON.parse(stdout)
          resolve(matches.has(process_match) && states.has(window_state)
            ? { process_match, window_state, ...candidateFields(candidate_process_names) } : null)
        } catch { resolve(null) }
      })
  })
}
