import {
  DEFAULT_GAME_WINDOW_PROCESS_NAMES,
  DEFAULT_GAME_WINDOW_TITLES,
  isExcludedPoe2ProcessName,
  isExcludedPoe2WindowTitle,
  isGameWindowProcessName,
  isGameWindowTitle,
  normalizeGameWindowProcessNames,
  normalizeGameWindowTitles
} from './gameWindowTitles.js'

export const GAME_WINDOW_DIAGNOSTIC_REASONS = Object.freeze({
  POE2_UNSUPPORTED: 'poe2-unsupported',
  SERVER_MISMATCH: 'server-mismatch',
  CLOUD_GAME_UNSUPPORTED: 'cloud-game-unsupported',
  PROCESS_NOT_WHITELISTED: 'process-not-whitelisted',
  NOT_RUNNING: 'not-running'
})

export const DEFAULT_GAME_NOT_RUNNING_MESSAGE = '未检测到运行中的《流放之路 1》客户端，请先启动游戏进入画面后再试'
export const POE2_UNSUPPORTED_MESSAGE = '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》'

const IGNORED_NON_GAME_PROCESS_NAMES = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'vivaldi.exe',
  'qqbrowser.exe',
  '360se.exe',
  '360chrome.exe',
  '360chromex.exe',
  'sogouexplorer.exe',
  'ucbrowser.exe',
  'liebao.exe',
  'maxthon.exe',
  'quark.exe',
  '2345explorer.exe',
  'iexplore.exe',
  'bilibili.exe',
  'potplayermini64.exe',
  'potplayermini.exe',
  'vlc.exe',
  'mpv.exe',
  'douyu.exe',
  'huya.exe',
  'obs64.exe',
  'obs32.exe',
  'wechat.exe',
  'qq.exe',
  'discord.exe',
  'explorer.exe',
  'electron.exe',
  'poe-cn-helper.exe',
  '流放助手.exe'
])

const CLOUD_GAME_PROCESS_NAMES = new Set([
  'start.exe',
  'parsec.exe',
  'parsecd.exe',
  'moonlight.exe',
  'sunloginclient.exe',
  'todesk.exe',
  'todesk_client.exe',
  'wegame.exe',
  'wegamecloud.exe',
  'geforcenow.exe',
  'geforcenowstreamer.exe',
  'steamlink.exe',
  'rustdesk.exe',
  'anydesk.exe',
  'teamviewer.exe'
])

const CLOUD_GAME_PROCESS_PATTERNS = Object.freeze([
  /^cloudgame.*\.exe$/i,
  /^wegamecloud.*\.exe$/i
])

function basenameProcessName(processName) {
  return String(processName || '').trim().split(/[\\/]/).pop() || ''
}

export function isIgnoredNonGameProcessName(processName) {
  const base = basenameProcessName(processName).toLocaleLowerCase()
  if (!base) return false
  return IGNORED_NON_GAME_PROCESS_NAMES.has(base)
}

export function isCloudGameProcessName(processName) {
  const base = basenameProcessName(processName).toLocaleLowerCase()
  if (!base) return false
  if (CLOUD_GAME_PROCESS_NAMES.has(base)) return true
  return CLOUD_GAME_PROCESS_PATTERNS.some(pattern => pattern.test(base))
}

export function formatCloudGameUnsupportedMessage(processName = '') {
  const base = basenameProcessName(processName)
  return base
    ? `检测到云游戏或远程串流窗口（${base}），流放助手需在本地运行《流放之路 1》客户端`
    : '检测到云游戏或远程串流窗口，流放助手需在本地运行《流放之路 1》客户端'
}

export function formatProcessNotWhitelistedMessage(processName = '') {
  const base = basenameProcessName(processName)
  return base
    ? `检测到标题匹配窗口但进程名（${base}）不在默认白名单，可在「设置 → 系统 → 游戏窗口名称」中添加`
    : '检测到标题匹配窗口但进程名不在默认白名单，可在「设置 → 系统 → 游戏窗口名称」中添加'
}

function sortDiagnosticCandidates(list) {
  return [...list].sort((left, right) => (
    Number(Boolean(left?.minimized)) - Number(Boolean(right?.minimized))
    || Number(Boolean(right?.foreground)) - Number(Boolean(left?.foreground))
    || (Math.max(0, Number(right?.area) || 0) - Math.max(0, Number(left?.area) || 0))
  ))
}

/**
 * 在未匹配到合法《流放之路 1》游戏窗口时，对可见候选窗口做精细诊断分流。
 * 优先级：区服错配 > 流放之路 2 > 云游戏/串流窗口 > 标题匹配但进程名不在白名单（已排除浏览器/视频客户端） > 未启动游戏。
 */
export function diagnoseUnmatchedGameWindows({
  candidates = [],
  configuredTitles = DEFAULT_GAME_WINDOW_TITLES,
  configuredProcessNames = DEFAULT_GAME_WINDOW_PROCESS_NAMES,
  serverMismatch = null
} = {}) {
  if (serverMismatch?.mismatch) {
    return {
      reason: GAME_WINDOW_DIAGNOSTIC_REASONS.SERVER_MISMATCH,
      message: String(serverMismatch.message || '').trim()
        || `检测到正在运行${serverMismatch.detectedServerLabel || '其他区服'}游戏客户端，当前助手为${serverMismatch.currentServerLabel || '当前'}模式，请在顶部切换区服`,
      windowTitle: String(serverMismatch.windowTitle || '').trim(),
      processName: basenameProcessName(serverMismatch.processName),
      poe2Detected: false,
      detectedServerId: serverMismatch.detectedServerId || null,
      detectedServerLabel: String(serverMismatch.detectedServerLabel || '')
    }
  }

  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : []
  const titles = normalizeGameWindowTitles(configuredTitles)
  const processNames = normalizeGameWindowProcessNames(configuredProcessNames)

  // 1. 识别《流放之路 2》（避免浏览器看 PoE 2 视频误报：进程名明确为 PoE2，或标题匹配 PoE2 且非浏览器/视频客户端）
  const poe2Matches = list.filter((candidate) => {
    const title = String(candidate?.title || '').trim()
    const processName = basenameProcessName(candidate?.processName || candidate?.executablePath)
    if (isExcludedPoe2ProcessName(processName)) return true
    if (isExcludedPoe2WindowTitle(title) && !isIgnoredNonGameProcessName(processName)) return true
    return false
  })
  if (poe2Matches.length > 0) {
    const best = sortDiagnosticCandidates(poe2Matches)[0]
    return {
      reason: GAME_WINDOW_DIAGNOSTIC_REASONS.POE2_UNSUPPORTED,
      message: POE2_UNSUPPORTED_MESSAGE,
      windowTitle: String(best?.title || '').trim(),
      processName: basenameProcessName(best?.processName || best?.executablePath),
      poe2Detected: true,
      detectedServerId: null,
      detectedServerLabel: ''
    }
  }

  // 2. 标题匹配《流放之路 1》但进程名不在白名单（先过滤常见浏览器/视频客户端）
  const unmatchedProcessCandidates = list.filter((candidate) => {
    const title = String(candidate?.title || '').trim()
    const processName = basenameProcessName(candidate?.processName || candidate?.executablePath)
    if (!title || !processName) return false
    if (isIgnoredNonGameProcessName(processName)) return false
    if (isExcludedPoe2ProcessName(processName)) return false
    if (isGameWindowProcessName(processName, processNames)) return false
    return isGameWindowTitle(title, titles) || isGameWindowTitle(title, DEFAULT_GAME_WINDOW_TITLES)
  })
  if (unmatchedProcessCandidates.length > 0) {
    const cloudMatches = unmatchedProcessCandidates.filter(item => (
      isCloudGameProcessName(item?.processName || item?.executablePath)
    ))
    if (cloudMatches.length > 0) {
      const best = sortDiagnosticCandidates(cloudMatches)[0]
      const processName = basenameProcessName(best?.processName || best?.executablePath)
      return {
        reason: GAME_WINDOW_DIAGNOSTIC_REASONS.CLOUD_GAME_UNSUPPORTED,
        message: formatCloudGameUnsupportedMessage(processName),
        windowTitle: String(best?.title || '').trim(),
        processName,
        poe2Detected: false,
        detectedServerId: null,
        detectedServerLabel: ''
      }
    }
    const best = sortDiagnosticCandidates(unmatchedProcessCandidates)[0]
    const processName = basenameProcessName(best?.processName || best?.executablePath)
    return {
      reason: GAME_WINDOW_DIAGNOSTIC_REASONS.PROCESS_NOT_WHITELISTED,
      message: formatProcessNotWhitelistedMessage(processName),
      windowTitle: String(best?.title || '').trim(),
      processName,
      poe2Detected: false,
      detectedServerId: null,
      detectedServerLabel: ''
    }
  }

  return {
    reason: GAME_WINDOW_DIAGNOSTIC_REASONS.NOT_RUNNING,
    message: DEFAULT_GAME_NOT_RUNNING_MESSAGE,
    windowTitle: '',
    processName: '',
    poe2Detected: false,
    detectedServerId: null,
    detectedServerLabel: ''
  }
}
