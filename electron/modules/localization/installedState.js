import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { inspectGameClient } from './clientInstallation.js'
import { hashGgpkIndex } from './ggpkReader.js'

function ordinaryPath(filename) {
  for (let current = path.resolve(filename); ; current = path.dirname(current)) {
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('路径含链接')
    if (path.dirname(current) === current) break
  }
}
function identity(filename) {
  const info = fs.statSync(filename)
  if (!info.isFile()) throw new Error('文件类型无效')
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')
}
function hashFile(filename) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const descriptor = fs.openSync(filename, 'r')
  try {
    let length
    while ((length = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length))
    return hash.digest('hex')
  } finally { fs.closeSync(descriptor) }
}

function directoryKey(directory) {
  let resolved = path.resolve(directory)
  if (process.platform !== 'win32') return resolved
  // Read the actual spelling on disk before applying the same ASCII case map as the helper.
  try { resolved = fs.realpathSync.native(resolved) } catch { /* An unavailable path is validated separately. */ }
  resolved = resolved.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
  return path.resolve(resolved).replace(/[a-z]/g, unit => unit.toUpperCase())
}

export function localizationInstallationRoot(storageRoot, gameDirectory) {
  const key = createHash('sha256').update(directoryKey(gameDirectory)).digest('hex')
  return path.join(storageRoot, 'installations', key)
}

function absoluteDirectory(value) {
  return typeof value === 'string' && value.trim() && path.isAbsolute(value.trim()) ? path.resolve(value.trim()) : null
}

function readBoundedJson(filename, maxBytes) {
  try {
    if (!fs.existsSync(filename)) return null
    ordinaryPath(filename)
    if (fs.statSync(filename).size > maxBytes) return null
    return JSON.parse(fs.readFileSync(filename, 'utf8'))
  } catch {
    return null
  }
}

function buildIdClientKind(record) {
  if (!record || typeof record !== 'object' || typeof record.buildId !== 'string' || !record.buildId) return null
  if (record.buildId.startsWith('ggpk-')) return 'standalone'
  if (record.buildId.startsWith('epic-')) return 'epic'
  return 'steam'
}

function inferRecordClientKind(record) {
  if (!record || typeof record !== 'object') return null
  if (['standalone', 'steam', 'epic'].includes(record.clientKind)) return record.clientKind
  return buildIdClientKind(record)
}

function isLegacySteamRecord(record) {
  if (!record || typeof record !== 'object') return false
  if (record.clientKind === 'steam') return true
  if (record.clientKind) return false
  return !buildIdClientKind(record) || buildIdClientKind(record) === 'steam'
}

function isSteamRecord(record) {
  if (!record || typeof record !== 'object') return false
  if (record.clientKind === 'steam') return true
  if (record.clientKind) return false
  return !buildIdClientKind(record) || buildIdClientKind(record) === 'steam'
}

function isStandaloneRecord(record) {
  if (!record || typeof record !== 'object') return false
  if (record.clientKind === 'standalone') return true
  if (record.clientKind) return false
  return typeof record.buildId === 'string' && record.buildId.startsWith('ggpk-')
}

function isEpicRecord(record) {
  if (!record || typeof record !== 'object') return false
  if (record.clientKind === 'epic') return true
  if (record.clientKind) return false
  return typeof record.buildId === 'string' && record.buildId.startsWith('epic-')
}

function readLegacyDirectory(storageRoot, legacyKind = null) {
  const settings = readBoundedJson(path.join(storageRoot, 'settings.json'), 65536)
  if (!settings || typeof settings !== 'object') return null
  const explicitLegacy = absoluteDirectory(settings.legacyGameDirectory)
  if (explicitLegacy) return explicitLegacy
  if (!settings.gameDirectories || typeof settings.gameDirectories !== 'object') {
    return absoluteDirectory(settings.gameDirectory)
  }
  if (legacyKind === 'steam') return absoluteDirectory(settings.gameDirectories.steam)
  if (legacyKind === 'standalone') return absoluteDirectory(settings.gameDirectories.standalone)
  if (legacyKind === 'epic') return absoluteDirectory(settings.gameDirectories.epic)
  return absoluteDirectory(settings.gameDirectories.steam) || absoluteDirectory(settings.gameDirectory)
}

export function resolveInstalledLocalizationRoot(storageRoot, gameDirectory) {
  const scoped = localizationInstallationRoot(storageRoot, gameDirectory)
  if (fs.existsSync(scoped)) return scoped
  const marker = path.join(storageRoot, 'transaction-installation.json')
  if (fs.existsSync(marker)) {
    ordinaryPath(marker)
    if (fs.statSync(marker).size > 65536) throw new Error('旧版汉化事务目录记录无效')
    const owner = JSON.parse(fs.readFileSync(marker, 'utf8')).gameDirectory
    if (typeof owner !== 'string' || !path.isAbsolute(owner)) throw new Error('旧版汉化事务目录记录无效')
    return directoryKey(owner) === directoryKey(gameDirectory) ? storageRoot : scoped
  }
  const rootActiveFile = path.join(storageRoot, 'transaction-active.json')
  const rootJournalFile = path.join(storageRoot, 'transaction.json')
  const rootBaselineFile = path.join(storageRoot, 'baseline.json')
  if (!fs.existsSync(rootActiveFile) && !fs.existsSync(rootJournalFile) && !fs.existsSync(rootBaselineFile)) {
    return scoped
  }
  const rootActive = readBoundedJson(rootActiveFile, 1024 * 1024)
  const rootJournal = readBoundedJson(rootJournalFile, 1024 * 1024)
  const rootBaseline = readBoundedJson(rootBaselineFile, 1024 * 1024)
  const presentRecords = [rootActive, rootJournal, rootBaseline].filter(Boolean)
  const steamIndex = path.join(gameDirectory, 'Bundles2', '_.index.bin')
  const standaloneGgpk = path.join(gameDirectory, 'Content.ggpk')
  const dirIsSteam = fs.existsSync(steamIndex)
  const dirIsStandalone = !dirIsSteam && fs.existsSync(standaloneGgpk)
  const dirHasEgsExe = fs.existsSync(path.join(gameDirectory, 'PathOfExileEGS.exe'))
    || fs.existsSync(path.join(gameDirectory, 'PathOfExile_x64EGS.exe'))
  const dirIsEpic = dirHasEgsExe && (dirIsSteam || dirIsStandalone)
  if (dirIsStandalone && presentRecords.length > 0 && presentRecords.every(isLegacySteamRecord)) {
    return scoped
  }
  if (dirIsSteam && presentRecords.length > 0 && presentRecords.every(isStandaloneRecord)) {
    return scoped
  }
  if (dirIsEpic && presentRecords.length > 0 && presentRecords.every(record => !isEpicRecord(record))) {
    return scoped
  }
  if (!dirIsEpic && presentRecords.length > 0 && presentRecords.every(isEpicRecord)) {
    return scoped
  }
  if (rootActive || rootJournal) {
    try {
      if (dirIsSteam) {
        ordinaryPath(steamIndex)
        const currentHash = hashFile(steamIndex)
        if (currentHash === rootActive?.outputHash || currentHash === rootJournal?.afterHash) return storageRoot
      } else if (dirIsStandalone) {
        ordinaryPath(standaloneGgpk)
        const { indexHash: currentHash } = hashGgpkIndex(standaloneGgpk)
        if (currentHash === rootActive?.outputHash || currentHash === rootJournal?.afterHash) return storageRoot
      }
    } catch { /* Fall back to configured legacy directory check. */ }
  }
  const legacyKind = inferRecordClientKind(rootActive) || inferRecordClientKind(rootJournal) || inferRecordClientKind(rootBaseline)
  const configured = readLegacyDirectory(storageRoot, legacyKind)
  if (configured) {
    return directoryKey(configured) === directoryKey(gameDirectory) ? storageRoot : scoped
  }
  if (dirIsStandalone || dirIsEpic) return scoped
  return storageRoot
}

// Local reads only: verify on startup, then reuse a hash while all file identities
// remain unchanged. A Steam update, standalone patcher update, or PackCheck invalidates the cache.
export function createInstalledLocalizationVerifier({ inspect = inspectGameClient } = {}) {
  let memo = null
  return ({ storageRoot, gameDirectory, releaseId, allowTraditional = false }) => {
    const unavailable = (reason, extra = {}) => ({ ready: false, reason, ...extra })
    if (!gameDirectory || (!releaseId && !allowTraditional)) return unavailable('尚未核实已应用汉化与当前游戏的对应关系，请切换游戏语言', { installed: false })
    try {
      const installationRoot = resolveInstalledLocalizationRoot(storageRoot, gameDirectory)
      const activeFile = path.join(installationRoot, 'transaction-active.json')
      const baselineFile = path.join(installationRoot, 'baseline.json')
      const journalFile = path.join(installationRoot, 'transaction.json')
      if (fs.existsSync(journalFile)) return unavailable('存在未完成的汉化事务，中文物品查价暂不可用；请重新切换游戏语言以恢复', { installed: true })
      for (const filename of [storageRoot, gameDirectory]) ordinaryPath(filename)
      const hasActiveFile = fs.existsSync(activeFile)
      const hasBaselineFile = fs.existsSync(baselineFile)
      if (hasActiveFile) {
        ordinaryPath(activeFile)
        if (fs.statSync(activeFile).size > 1024 * 1024) return unavailable('本机汉化事务记录无效，中文物品查价暂不可用', { installed: true })
      }
      if (hasBaselineFile) {
        ordinaryPath(baselineFile)
        if (fs.statSync(baselineFile).size > 1024 * 1024) return unavailable('本机汉化基线记录无效，中文物品查价暂不可用', { installed: false })
      }
      const game = inspect(gameDirectory)
      const clientKind = game.clientKind || (game.ggpkPath ? 'standalone' : 'steam')
      if (clientKind === 'standalone') {
        if (!hasActiveFile && !hasBaselineFile) return unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false })
        const trackedFiles = [hasActiveFile ? activeFile : null, hasBaselineFile ? baselineFile : null, game.ggpkPath, game.executablePath].filter(Boolean)
        for (const filename of trackedFiles) ordinaryPath(filename)
        const before = trackedFiles.map(identity).join('|')
        const signature = `standalone|${game.gameDirectory}|${installationRoot}|${releaseId || ''}|${allowTraditional}|${before}`
        if (memo?.signature === signature) return memo.result
        const rawActive = hasActiveFile ? JSON.parse(fs.readFileSync(activeFile, 'utf8')) : null
        const rawBaseline = hasBaselineFile ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null
        const active = rawActive && isStandaloneRecord(rawActive) ? rawActive : null
        const baseline = rawBaseline && isStandaloneRecord(rawBaseline) ? rawBaseline : null
        const { indexHash: currentIndexHash, location } = hashGgpkIndex(game.ggpkPath)
        const hasPoeHelperDir = Boolean(location?.hasPoeHelperDir)
        let result
        if (!active) {
          if (baseline?.version === 1 && typeof baseline.indexHash === 'string' && baseline.indexHash !== currentIndexHash && hasPoeHelperDir) {
            result = unavailable('检测到官网版受管补丁目录，尚未核实与当前词库的对应关系；中文物品查价暂不可用，等待安全校验或请重新切换游戏语言', {
              installed: true,
              clientKind: 'standalone',
              hasActiveRecord: false,
              currentIndexHash,
              needsStandaloneReconcile: true
            })
          } else {
            result = unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'standalone' })
          }
        } else {
          const mode = active.mode === undefined ? 'simplified' : active.mode
          if (active.version !== 1 || (active.clientKind && active.clientKind !== 'standalone') || (!active.clientKind && !(typeof active.buildId === 'string' && active.buildId.startsWith('ggpk-'))) || !['simplified', 'traditional'].includes(mode) || !/^[a-zA-Z0-9._-]{1,120}$/.test(active.releaseId || '') || (active.releaseId !== releaseId && !(allowTraditional && mode === 'traditional')) || !/^[a-f0-9]{64}$/.test(active.outputHash || '')) {
            result = unavailable('已应用汉化与词库版本不匹配，中文物品查价暂不可用；请重新切简体', { installed: true, clientKind: 'standalone', hasActiveRecord: true })
          } else if (currentIndexHash !== active.outputHash) {
            const sameVersionRevert = baseline?.version === 1
              && baseline.indexHash === currentIndexHash
              && (!active.buildId || !baseline.buildId || active.buildId === baseline.buildId)
            const needsStandaloneReconcile = !sameVersionRevert
              && Boolean(baseline?.version === 1 && typeof baseline.indexHash === 'string' && baseline.indexHash !== currentIndexHash && hasPoeHelperDir)
            result = sameVersionRevert
              ? unavailable('检测到官网版 Content.ggpk 索引已被官方修复或还原为原版，汉化未生效且旧中文映射已停用；可重新切换游戏语言，或点击「恢复原版」清理语言配置。', {
                  installed: true,
                  clientKind: 'standalone',
                  hasActiveRecord: true,
                  externalRevertDetected: true,
                  externalRevertCode: 'standalone_external_restored'
                })
              : unavailable('游戏资源索引已改变，旧中文映射已停用；请重新切换游戏语言', {
                  installed: true,
                  clientKind: 'standalone',
                  hasActiveRecord: true,
                  ...(needsStandaloneReconcile ? { currentIndexHash, needsStandaloneReconcile: true } : {})
                })
          } else {
            result = { ready: true, installed: true, hasActiveRecord: true, clientKind: 'standalone', buildId: active.buildId || '', indexHash: active.outputHash, resourceVersion: active.releaseId, mode }
          }
        }
        const after = trackedFiles.map(identity).join('|')
        if (before !== after || fs.existsSync(journalFile) || resolveInstalledLocalizationRoot(storageRoot, gameDirectory) !== installationRoot) {
          return unavailable('核对期间游戏资源发生变化，中文物品查价暂不可用；请稍后重试切换游戏语言', { installed: true })
        }
        memo = { signature, result }
        return result
      }
      if (clientKind === 'epic') {
        if (!hasActiveFile) return unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'epic' })
        const usesGgpk = Boolean(game.ggpkPath) && !game.indexPath
        const resourcePath = usesGgpk ? game.ggpkPath : game.indexPath
        if (!resourcePath) return unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'epic' })
        const trackedFiles = [activeFile, hasBaselineFile ? baselineFile : null, resourcePath, game.executablePath].filter(Boolean)
        for (const filename of trackedFiles) ordinaryPath(filename)
        const before = trackedFiles.map(identity).join('|')
        const layout = usesGgpk ? 'ggpk' : 'bundles2'
        const signature = `epic|${layout}|${game.gameDirectory}|${installationRoot}|${releaseId || ''}|${allowTraditional}|${before}`
        if (memo?.signature === signature) return memo.result
        const rawActive = JSON.parse(fs.readFileSync(activeFile, 'utf8'))
        const rawBaseline = hasBaselineFile ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null
        const active = isEpicRecord(rawActive) ? rawActive : null
        const baseline = rawBaseline && isEpicRecord(rawBaseline) ? rawBaseline : null
        const mode = active?.mode === undefined ? 'simplified' : active?.mode
        let result
        if (!active) {
          result = unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'epic' })
        } else if (active.version !== 1 || (active.clientKind && active.clientKind !== 'epic') || !['simplified', 'traditional'].includes(mode) || !/^[a-zA-Z0-9._-]{1,120}$/.test(active.releaseId || '') || (active.releaseId !== releaseId && !(allowTraditional && mode === 'traditional')) || !/^[a-f0-9]{64}$/.test(active.outputHash || '')) {
          result = unavailable('已应用汉化与词库版本不匹配，中文物品查价暂不可用；请重新切简体', { installed: true, clientKind: 'epic', hasActiveRecord: true })
        } else {
          let currentIndexHash
          if (usesGgpk) {
            currentIndexHash = hashGgpkIndex(game.ggpkPath).indexHash
          } else {
            currentIndexHash = hashFile(game.indexPath)
          }
          if (currentIndexHash === active.outputHash) {
            result = { ready: true, installed: true, hasActiveRecord: true, clientKind: 'epic', buildId: active.buildId || '', indexHash: active.outputHash, resourceVersion: active.releaseId, mode }
          } else {
            const sameVersionRevert = baseline?.version === 1
              && baseline.indexHash === currentIndexHash
              && (!active.buildId || !baseline.buildId || active.buildId === baseline.buildId)
            result = sameVersionRevert
              ? unavailable('检测到 Epic 版游戏资源已被修复或还原为原版，汉化未生效且旧中文映射已停用；可重新切换游戏语言，或点击「恢复原版」清理语言配置。', {
                  installed: true,
                  clientKind: 'epic',
                  hasActiveRecord: true,
                  externalRevertDetected: true,
                  externalRevertCode: 'epic_external_restored'
                })
              : unavailable('Epic 游戏版本或资源索引已改变，旧中文映射已停用；请重新切换游戏语言', {
                  installed: true,
                  clientKind: 'epic',
                  hasActiveRecord: true
                })
          }
        }
        const after = trackedFiles.map(identity).join('|')
        if (before !== after || fs.existsSync(journalFile) || resolveInstalledLocalizationRoot(storageRoot, gameDirectory) !== installationRoot) {
          return unavailable('核对期间游戏资源发生变化，中文物品查价暂不可用；请稍后重试切换游戏语言', { installed: true })
        }
        memo = { signature, result }
        return result
      }
      if (!hasActiveFile) return unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'steam' })
      for (const filename of [game.manifestPath, game.indexPath]) ordinaryPath(filename)
      if (game.stateFlags !== 4) return unavailable('Steam 安装或更新状态不明确，中文物品查价暂不可用', { installed: true })
      const before = [identity(activeFile), identity(game.manifestPath), identity(game.indexPath)].join('|')
      const signature = `${game.gameDirectory}|${installationRoot}|${releaseId || ''}|${allowTraditional}|${before}`
      if (memo?.signature === signature) return memo.result
      const active = JSON.parse(fs.readFileSync(activeFile, 'utf8'))
      const mode = active.mode === undefined ? 'simplified' : active.mode
      let result
      if (!isSteamRecord(active)) result = unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言', { installed: false, clientKind: 'steam' })
      else if (active.version !== 1 || (active.clientKind && active.clientKind !== 'steam') || !['simplified', 'traditional'].includes(mode) || !/^[a-zA-Z0-9._-]{1,120}$/.test(active.releaseId || '') || (active.releaseId !== releaseId && !(allowTraditional && mode === 'traditional')) || !/^[a-f0-9]{64}$/.test(active.outputHash || '')) result = unavailable('已应用汉化与词库版本不匹配，中文物品查价暂不可用；请重新切简体', { installed: true, clientKind: 'steam', hasActiveRecord: true })
      else if (active.buildId !== game.buildId) result = unavailable('Steam 游戏版本已改变，旧中文映射已停用；请重新切换游戏语言', { installed: true, clientKind: 'steam', hasActiveRecord: true })
      else if (hashFile(game.indexPath) !== active.outputHash) result = unavailable('游戏资源索引已改变，旧中文映射已停用；请重新切换游戏语言', { installed: true, clientKind: 'steam', hasActiveRecord: true })
      else result = { ready: true, installed: true, hasActiveRecord: true, clientKind: 'steam', buildId: game.buildId, indexHash: active.outputHash, resourceVersion: active.releaseId, mode }
      const after = [identity(activeFile), identity(game.manifestPath), identity(game.indexPath)].join('|')
      if (before !== after || fs.existsSync(journalFile) || resolveInstalledLocalizationRoot(storageRoot, gameDirectory) !== installationRoot) return unavailable('核对期间游戏资源发生变化，中文物品查价暂不可用；请稍后重试切换游戏语言', { installed: true })
      memo = { signature, result }
      return result
    } catch { return unavailable('无法核实当前国际服游戏与汉化事务记录，中文物品查价暂不可用；请切换游戏语言') }
  }
}
