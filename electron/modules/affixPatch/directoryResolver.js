import fs from 'node:fs'
import path from 'node:path'
import {
  detectGameClientKind,
  discoverCnGames,
  discoverGameClients,
  isTencentCnDirectory
} from '../localization/clientInstallation.js'
import { inferGameWindowServer } from '../../../shared/gameServerMismatch.js'

function normalizeDir(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || !path.isAbsolute(text)) return ''
  return path.resolve(text)
}

function hasReadableGameArchive(directory, exists) {
  return (
    exists(path.join(directory, 'Bundles2', '_.index.bin'))
    || exists(path.join(directory, 'Content.ggpk'))
  )
}

function matchesServerDirectory(directory, serverId, exists) {
  if (!directory || !exists(directory) || !hasReadableGameArchive(directory, exists)) {
    return null
  }
  const clientKind = detectGameClientKind(directory, { exists })
  if (serverId === 'cn') {
    if (clientKind !== 'wegame_cn' && !isTencentCnDirectory(directory, { exists })) {
      return null
    }
    return { gameDirectory: directory, clientKind: 'wegame_cn' }
  }
  if (clientKind === 'wegame_cn' || isTencentCnDirectory(directory, { exists })) {
    return null
  }
  return {
    gameDirectory: directory,
    clientKind: clientKind === 'standalone' ? 'standalone' : clientKind === 'epic' ? 'epic' : 'steam'
  }
}

function directoryFromClientLog(logPath, exists) {
  const normalized = normalizeDir(logPath)
  if (!normalized || !exists(normalized)) return ''
  const logsDir = path.dirname(normalized)
  if (path.basename(logsDir).toLowerCase() !== 'logs') return ''
  return path.dirname(logsDir)
}

function directoryFromRunningGame(gameDpi, serverId, exists) {
  const exePath = normalizeDir(gameDpi?.executablePath)
  if (!exePath) return null
  const inferred = inferGameWindowServer({
    title: gameDpi?.windowTitle || '',
    processName: gameDpi?.processName || path.basename(exePath),
    executablePath: exePath
  })
  if (inferred && inferred !== serverId) return null
  const candidateDir = path.dirname(exePath)
  const matched = matchesServerDirectory(candidateDir, serverId, exists)
  if (!matched) return null
  return { ...matched, source: 'running_process' }
}

/**
 * 按当前区服分流自动定位游戏安装根目录（零全盘扫描）。
 */
export async function resolveGameDirectoryForAffixCheck({
  serverId = 'cn',
  gameDpi = null,
  clientEventsService = null,
  localizationService = null,
  cachedDirectory = '',
  discoverCn = discoverCnGames,
  discoverIntl = discoverGameClients,
  exists = fs.existsSync
} = {}) {
  const normalizedServer = serverId === 'international' ? 'international' : 'cn'

  // 1. 运行中游戏窗口 executablePath（最高优先级，零磁盘搜索）
  const fromRunning = directoryFromRunningGame(gameDpi, normalizedServer, exists)
  if (fromRunning) return fromRunning

  if (normalizedServer === 'cn') {
    // 2. ClientEventsService 已持久化有效的 Client.txt 上两级目录
    const logPath = clientEventsService?.snapshot?.()?.logPath || clientEventsService?.status?.logPath || ''
    const fromLogDir = directoryFromClientLog(logPath, exists)
    const fromLog = matchesServerDirectory(fromLogDir, 'cn', exists)
    if (fromLog) return { ...fromLog, source: 'client_log' }

    // 3. WeGame 国服注册表 HKCU\Software\Tencent\流放之路（InstallPath / setup_x64）
    try {
      const cnGames = await discoverCn({ exists })
      if (Array.isArray(cnGames)) {
        for (const game of cnGames) {
          const matched = matchesServerDirectory(normalizeDir(game?.gameDirectory), 'cn', exists)
          if (matched) return { ...matched, source: 'wegame_registry' }
        }
      }
    } catch { /* 注册表探测失败不阻塞后续兜底 */ }

    // 4. 上次已验证缓存目录
    const fromCache = matchesServerDirectory(normalizeDir(cachedDirectory), 'cn', exists)
    if (fromCache) return { ...fromCache, source: 'cached_directory' }
    return null
  }

  // 国际服：
  // 2. 汉化模块已保存目录
  try {
    const locStatus = localizationService?.getStatus?.() || null
    const savedCandidates = [
      locStatus?.gameDirectory,
      locStatus?.gameDirectories?.steam,
      locStatus?.gameDirectories?.standalone,
      locStatus?.gameDirectories?.epic
    ]
    for (const candidate of savedCandidates) {
      const matched = matchesServerDirectory(normalizeDir(candidate), 'international', exists)
      if (matched) return { ...matched, source: 'localization_config' }
    }
  } catch { /* 汉化状态不可读时继续自动发现 */ }

  // 3. Steam / Epic / 官网独立版注册表与清单自动发现目录
  try {
    const intlGames = await discoverIntl({ exists })
    if (Array.isArray(intlGames)) {
      for (const game of intlGames) {
        const matched = matchesServerDirectory(normalizeDir(game?.gameDirectory), 'international', exists)
        if (matched) return { ...matched, source: 'client_discovery' }
      }
    }
  } catch { /* 自动发现失败不阻塞兜底 */ }

  // 4. 上次已验证缓存目录
  const fromCache = matchesServerDirectory(normalizeDir(cachedDirectory), 'international', exists)
  if (fromCache) return { ...fromCache, source: 'cached_directory' }
  return null
}
