import { deriveClientLogPath } from './settingsRepository.js'
import { detectClientExecutablePath } from './processDetection.js'

const DEFAULT_PROCESS_NAMES = Object.freeze([
  'PathOfExile.exe',
  'PathOfExile_x64.exe',
  'PathOfExileSteam.exe',
  'PathOfExile_x64Steam.exe',
  'PathOfExileEGS.exe',
  'PathOfExile_x64EGS.exe',
  'PathOfExile_x64Tencent.exe',
  'PathOfExileTencent.exe',
  'PathOfExile_KG.exe',
  'PathOfExile_x64_KG.exe',
  'PathOfExile_x64KG.exe',
  'PathOfExile_x64Garena.exe',
  'PathOfExileGarena.exe',
  'PathOfExileTW.exe',
  'PathOfExile_x64TW.exe'
])

const SAFE_PROCESS_NAME = /^[A-Za-z0-9._-]{1,120}$/
const DETECT_TIMEOUT_MS = 8000

export function normalizeProcessNames(processNames) {
  const source = Array.isArray(processNames) && processNames.length > 0
    ? [...DEFAULT_PROCESS_NAMES, ...processNames]
    : DEFAULT_PROCESS_NAMES
  const seen = new Set()
  const list = []
  for (const entry of source) {
    const clean = String(entry || '').trim()
    if (!SAFE_PROCESS_NAME.test(clean)) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    list.push(clean)
  }
  return list.length > 0 ? list : [...DEFAULT_PROCESS_NAMES]
}

export async function detectRunningClientLogPath({
  platform = process.platform,
  execFileImpl = null,
  probeClient = null,
  pythonPath = '',
  scriptPath = '',
  processNames = null,
  timeoutMs = DETECT_TIMEOUT_MS
} = {}) {
  if (platform !== 'win32') return ''
  const safeNames = normalizeProcessNames(processNames)
  const timeout = Math.max(1000, Number(timeoutMs) || DETECT_TIMEOUT_MS)
  try {
    const executablePath = await detectClientExecutablePath({
      platform,
      execFileImpl,
      probeClient,
      pythonPath,
      scriptPath,
      processNames: safeNames,
      timeoutMs: timeout
    })
    return deriveClientLogPath(executablePath)
  } catch {
    return ''
  }
}
