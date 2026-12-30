import {
  DEFAULT_GAME_WINDOW_PROCESS_NAMES,
  isExcludedPoe2ProcessName,
  isExcludedPoe2WindowTitle,
  isGameWindowProcessName
} from './gameWindowTitles.js'
import { getServer, requireServerId } from './serverMode.js'

const CN_ONLY_PROCESSES = new Set([
  'pathofexile_x64tencent.exe',
  'pathofexiletencent.exe'
])

const INTERNATIONAL_ONLY_PROCESSES = new Set([
  'pathofexilesteam.exe',
  'pathofexile_x64steam.exe',
  'pathofexileegs.exe',
  'pathofexile_x64egs.exe',
  'pathofexile_kg.exe',
  'pathofexile_x64_kg.exe',
  'pathofexile_x64kg.exe',
  'pathofexile_x64garena.exe',
  'pathofexilegarena.exe',
  'pathofexiletw.exe',
  'pathofexile_x64tw.exe'
])

export const POE2_PATH_PATTERNS = Object.freeze([
  /(?:^|[\\/])path\s+of\s+exile\s*2(?:[\\/]|$)/i,
  /(?:^|[\\/])pathofexile[\s_-]*2(?:[\\/]|$)/i,
  /(?:^|[\\/])流放之路\s*[:：\-\s]*降[临臨](?:[\\/]|$)/,
  /(?:^|[\\/])流放之路\s*2(?:[\\/]|$)/,
  /(?:^|[\\/])流亡黯道\s*2(?:[\\/]|$)/
])

export function isExcludedPoe2Path(targetPath) {
  const value = String(targetPath || '').trim()
  if (!value) return false
  return POE2_PATH_PATTERNS.some(pattern => pattern.test(value))
}

const CN_PLATFORM_PATH_PATTERNS = [
  /(?:^|[\\/])wegame(?:apps)?(?:[\\/]|$)/i,
  /(?:^|[\\/])rail_apps(?:[\\/]|$)/i,
  /(?:^|[\\/])tencent(?:[\\/]|$)/i,
  /(?:^|[\\/])tgp(?:[\\/]|$)/i
]

const CN_FALLBACK_PATH_PATTERNS = [
  /流放之路/
]

const INTERNATIONAL_PATH_PATTERNS = [
  /(?:^|[\\/])steamapps(?:[\\/]|$)/i,
  /(?:^|[\\/])epic games(?:[\\/]|$)/i,
  /(?:^|[\\/])grinding gear games(?:[\\/]|$)/i,
  /(?:^|[\\/])[^\\/]*(?:国际服|國際服|guojifu)[^\\/]*(?:[\\/]|$)/i
]

function normalizeProcessName(value) {
  return String(value || '').trim().toLocaleLowerCase().split(/[\\/]/).pop() || ''
}

/**
 * 根据运行中游戏窗口的进程名、窗口标题和可执行文件路径，推断其所属服务器版本。
 * 仅对已确认是《流放之路》客户端进程的窗口进行判定，无法确认时返回 null 以避免误报。
 */
export function inferGameWindowServer(candidate, {
  processNames = DEFAULT_GAME_WINDOW_PROCESS_NAMES
} = {}) {
  if (!candidate || typeof candidate !== 'object') return null
  const mergedProcesses = [...new Set([
    ...DEFAULT_GAME_WINDOW_PROCESS_NAMES,
    ...(Array.isArray(processNames) ? processNames : [])
  ])]
  const processName = normalizeProcessName(candidate.processName || candidate.executablePath)
  const title = String(candidate.title || '').trim()
  const lowerTitle = title.toLocaleLowerCase()
  const executablePath = String(candidate.executablePath || '').trim()

  if (isExcludedPoe2ProcessName(processName) || isExcludedPoe2WindowTitle(title)) return null
  if (isExcludedPoe2Path(executablePath)) return null
  if (!isGameWindowProcessName(processName, mergedProcesses)) return null

  if (CN_ONLY_PROCESSES.has(processName)) return 'cn'
  if (INTERNATIONAL_ONLY_PROCESSES.has(processName)) return 'international'
  if (title.includes('流放之路')) return 'cn'
  if (executablePath) {
    if (CN_PLATFORM_PATH_PATTERNS.some(pattern => pattern.test(executablePath))) return 'cn'
    if (INTERNATIONAL_PATH_PATTERNS.some(pattern => pattern.test(executablePath))) return 'international'
  }
  if (lowerTitle.includes('path of exile') || title.includes('流亡黯道')) return 'international'
  if (executablePath && CN_FALLBACK_PATH_PATTERNS.some(pattern => pattern.test(executablePath))) return 'cn'
  return null
}

export function createEmptyGameServerMismatch(currentServerId = 'cn') {
  const current = getServer(requireServerId(currentServerId))
  return {
    mismatch: false,
    currentServerId: current.id,
    currentServerLabel: current.label,
    detectedServerId: null,
    detectedServerLabel: '',
    windowTitle: '',
    processName: '',
    message: ''
  }
}

/**
 * 检测运行中的《流放之路》客户端是否与当前助手服务器模式不一致。
 * 若同时存在与当前助手模式匹配的客户端窗口（例如双开），视为匹配正常，不误报。
 */
export function detectGameServerMismatch({
  candidates = [],
  currentServerId = 'cn',
  processNames = DEFAULT_GAME_WINDOW_PROCESS_NAMES
} = {}) {
  const current = getServer(requireServerId(currentServerId))
  const inferred = (Array.isArray(candidates) ? candidates : [])
    .map(candidate => {
      const serverId = inferGameWindowServer(candidate, { processNames })
      if (!serverId) return null
      return {
        serverId,
        title: String(candidate?.title || '').trim(),
        processName: String(candidate?.processName || '').trim(),
        minimized: Boolean(candidate?.minimized),
        foreground: Boolean(candidate?.foreground),
        area: Math.max(0, Number(candidate?.area) || 0)
      }
    })
    .filter(Boolean)

  if (inferred.length === 0) return createEmptyGameServerMismatch(current.id)
  if (inferred.some(entry => entry.serverId === current.id)) {
    return createEmptyGameServerMismatch(current.id)
  }

  const best = inferred.sort((left, right) => (
    Number(left.minimized) - Number(right.minimized)
    || Number(right.foreground) - Number(left.foreground)
    || right.area - left.area
  ))[0]
  const detected = getServer(best.serverId)
  return {
    mismatch: true,
    currentServerId: current.id,
    currentServerLabel: current.label,
    detectedServerId: detected.id,
    detectedServerLabel: detected.label,
    windowTitle: best.title,
    processName: best.processName,
    message: `检测到正在运行${detected.label}游戏客户端，当前助手为${current.label}模式，请在顶部切换区服`
  }
}
