import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { inspectGameClient, isTencentCnDirectory } from './clientInstallation.js'
import { resolveInstalledLocalizationRoot } from './installedState.js'
import { hashGgpkIndex } from './ggpkReader.js'
import { STEAM_POE_APP_ID } from './steam.js'
import {
  compareBuildId,
  comparePoeVersion,
  createGameLogVersionReader,
  normalizeDetectedGameVersion,
  resolveFreshDetectedGameVersion
} from './versionComparison.js'

const DEFAULT_CLOUD_CHECK_COOLDOWN_MS = 30 * 60 * 1000
const DEFAULT_PROBE_DEFERRED_COOLDOWN_MS = 60 * 1000
const HASH64_RE = /^[0-9a-f]{64}$/
const BUILD_ID_RE = /^[0-9]{4,20}$/
const MAX_SMALL_JSON_BYTES = 1024 * 1024
const MAX_HASH_CACHE_ENTRIES = 16

async function readBoundedJsonAsync(filePath, maxBytes = MAX_SMALL_JSON_BYTES) {
  try {
    const stat = await fsp.stat(filePath)
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null
    return JSON.parse(await fsp.readFile(filePath, 'utf8'))
  } catch {
    return null
  }
}

async function statFileSafe(filePath) {
  if (!filePath) return null
  try {
    const stat = await fsp.stat(filePath)
    if (!stat.isFile()) return null
    return {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
      identity: `${stat.dev}:${stat.ino}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
    }
  } catch {
    return null
  }
}

async function pathExistsAsync(target) {
  try {
    await fsp.access(target)
    return true
  } catch {
    return false
  }
}

async function sha256FileAsync(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function resolveExecutablePathForHash(gameDirectory, clientKind) {
  // Standalone 严格优先 PathOfExile_x64.exe，回退 PathOfExile.exe（对齐契约 v1.0）；Epic 优先 x64 EGS exe
  const candidates = clientKind === 'standalone'
    ? ['PathOfExile_x64.exe', 'PathOfExile.exe']
    : clientKind === 'epic'
      ? ['PathOfExile_x64EGS.exe', 'PathOfExileEGS.exe']
      : ['PathOfExileSteam.exe', 'PathOfExile_x64Steam.exe']
  for (const name of candidates) {
    const full = path.join(gameDirectory, name)
    if (fs.existsSync(full)) return full
  }
  return ''
}

function extractManifestMeta(envelopeOrManifest) {
  const manifest = envelopeOrManifest?.manifest || envelopeOrManifest?.envelope?.manifest || envelopeOrManifest || null
  if (!manifest || typeof manifest !== 'object') return null
  const releaseId = typeof manifest.releaseId === 'string' && manifest.releaseId.trim() ? manifest.releaseId.trim() : null
  const gameVersion = normalizeDetectedGameVersion(manifest.gameVersion)
  if (!releaseId && !gameVersion) return null
  return { releaseId, gameVersion }
}

function isClientExternalRevert(clientKind, currentIndexHash, active, baseline) {
  if (clientKind !== 'standalone' && clientKind !== 'epic') return false
  if (!baseline || baseline.version !== 1 || typeof baseline.indexHash !== 'string') return false
  if (currentIndexHash !== baseline.indexHash) return false
  if (active && active.outputHash === currentIndexHash) return false
  return true
}

function extractMarketFailureCodeFromError(error) {
  const candidates = [error?.reasonCode, error?.failureCode]
  for (const raw of candidates) {
    if (typeof raw === 'string' && /^[A-Za-z0-9:._-]{1,120}$/.test(raw.trim()) && raw.trim() !== 'localization_user_error') {
      return raw.trim()
    }
  }
  return null
}

function isMarketStructureError(error) {
  const code = extractMarketFailureCodeFromError(error)
  if (code && /^(?:function_mismatch|site_mismatch|pe_layout_invalid|relocation_conflict|site_group_incomplete)/i.test(code)) {
    return true
  }
  const msg = String(error?.message || '')
  return /市集结构无法确认兼容/.test(msg)
}

export class LocalizationVersionMonitor {
  constructor({
    serverId = 'cn',
    storageRoot = '',
    localizationService = null,
    marketLocalizationService = null,
    downloader = null,
    helper = null,
    marketProfilePath = '',
    telemetryReporter = null,
    inspect = inspectGameClient,
    hashGgpkIndexImpl = hashGgpkIndex,
    readLogVersion = createGameLogVersionReader(),
    cloudCheckCooldownMs = DEFAULT_CLOUD_CHECK_COOLDOWN_MS,
    probeDeferredCooldownMs = DEFAULT_PROBE_DEFERRED_COOLDOWN_MS,
    now = () => Date.now(),
    logger = null
  } = {}) {
    this.serverId = serverId
    this.storageRoot = storageRoot || localizationService?.storageRoot || ''
    this.localizationService = localizationService
    this.marketLocalizationService = marketLocalizationService
    this.downloader = downloader || localizationService?.downloader || null
    this.helper = helper || localizationService?.helper || null
    this.marketProfilePath = marketProfilePath
    this.telemetryReporter = telemetryReporter
    this.inspect = inspect
    this.hashGgpkIndexImpl = hashGgpkIndexImpl
    this.readLogVersion = readLogVersion
    this.cloudCheckCooldownMs = Math.max(0, Number(cloudCheckCooldownMs) || 0)
    this.probeDeferredCooldownMs = Math.max(0, Number(probeDeferredCooldownMs) || 0)
    this.now = now
    this.logger = logger

    this.disposed = false
    this.inFlightByDir = new Map()
    this.fastPassCache = new Map() // dirKey -> { binarySignature, signature, logWasFresh, result }
    this.probeCache = new Map() // probeKey -> { probeData, cachedAt, isDeferred }
    this.fileHashCache = new Map() // `${file}|${identity}` -> hash / ggpkResult
    this.lastCloudCheckAt = 0
    this.lastCloudManifest = null
    this.marketProfileCache = null // { path, identity, profile }
  }

  _rememberLimited(map, key, value, max = MAX_HASH_CACHE_ENTRIES) {
    map.delete(key)
    map.set(key, value)
    if (map.size > max) {
      const oldest = map.keys().next().value
      map.delete(oldest)
    }
  }

  async _readMarketProfile() {
    if (!this.marketProfilePath) return null
    const stat = await statFileSafe(this.marketProfilePath)
    if (!stat) return null
    if (
      this.marketProfileCache
      && this.marketProfileCache.path === this.marketProfilePath
      && this.marketProfileCache.identity === stat.identity
    ) {
      return this.marketProfileCache.profile
    }
    const parsed = await readBoundedJsonAsync(this.marketProfilePath, 256 * 1024)
    if (!parsed || typeof parsed !== 'object') return null
    const buildId = typeof parsed.buildId === 'string' && BUILD_ID_RE.test(parsed.buildId.trim()) ? parsed.buildId.trim() : null
    const gameVersion = normalizeDetectedGameVersion(parsed.gameVersion)
    const sha256 = typeof parsed.sha256 === 'string' && HASH64_RE.test(parsed.sha256.trim().toLowerCase())
      ? parsed.sha256.trim().toLowerCase()
      : null
    const profile = { path: this.marketProfilePath, identity: stat.identity, buildId, gameVersion, sha256 }
    this.marketProfileCache = { path: this.marketProfilePath, identity: stat.identity, profile }
    return profile
  }

  async _hashFileCached(filePath, statInfo) {
    if (!filePath || !statInfo) return null
    const key = `sha256|${filePath.toLowerCase()}|${statInfo.identity}`
    if (this.fileHashCache.has(key)) return this.fileHashCache.get(key)
    try {
      const hash = await sha256FileAsync(filePath)
      this._rememberLimited(this.fileHashCache, key, hash)
      return hash
    } catch {
      return null
    }
  }

  _hashGgpkIndexCached(ggpkPath, statInfo) {
    if (!ggpkPath || !statInfo) return null
    const key = `ggpk|${ggpkPath.toLowerCase()}|${statInfo.identity}`
    if (this.fileHashCache.has(key)) return this.fileHashCache.get(key)
    try {
      const info = this.hashGgpkIndexImpl(ggpkPath)
      if (!info?.indexHash || !HASH64_RE.test(info.indexHash)) return null
      const result = {
        indexHash: info.indexHash,
        hasPoeHelperDir: Boolean(info.location?.hasPoeHelperDir)
      }
      this._rememberLimited(this.fileHashCache, key, result)
      return result
    } catch {
      return null
    }
  }

  async _readLocalDictionaryBaseline() {
    if (this.lastCloudManifest) return this.lastCloudManifest
    const service = this.localizationService
    const inMemory = extractManifestMeta(service?.ready) || extractManifestMeta(service?.active) || extractManifestMeta(service?.activeCandidate)
    const channelData = this.storageRoot
      ? await readBoundedJsonAsync(path.join(this.storageRoot, 'channel.json'))
      : null
    const channelMeta = extractManifestMeta(channelData)
    if (channelMeta && inMemory) {
      const cmp = comparePoeVersion(channelMeta.gameVersion, inMemory.gameVersion)
      return (cmp !== null && cmp >= 0) ? channelMeta : inMemory
    }
    if (channelMeta) return channelMeta
    if (inMemory) return inMemory

    if (!this.storageRoot) return { releaseId: null, gameVersion: null }
    for (const fileName of ['ready.json', 'active.json']) {
      const parsed = await readBoundedJsonAsync(path.join(this.storageRoot, fileName))
      const meta = extractManifestMeta(parsed)
      if (meta) return meta
    }
    return { releaseId: null, gameVersion: null }
  }

  async _refreshCloudDictionaryIfDue(hintUpdate = null) {
    const hinted = extractManifestMeta(hintUpdate)
    if (hinted) {
      this.lastCloudManifest = hinted
      this.lastCloudCheckAt = this.now()
      return hinted
    }

    const nowMs = this.now()
    const canCheckCloud = Boolean(
      this.downloader
      && typeof this.downloader.check === 'function'
      && (this.lastCloudCheckAt === 0 || (nowMs - this.lastCloudCheckAt) >= this.cloudCheckCooldownMs)
    )
    if (canCheckCloud) {
      this.lastCloudCheckAt = nowMs
      try {
        const checked = await this.downloader.check()
        const meta = extractManifestMeta(checked)
        if (meta) {
          this.lastCloudManifest = meta
          return meta
        }
      } catch {
        // 离线或资源服务暂不可用时静默回退本地 channel/ready/active
      }
    }

    return await this._readLocalDictionaryBaseline()
  }

  async _collectEligibleStartupTargets() {
    if (!this.storageRoot) return []
    const settings = await readBoundedJsonAsync(path.join(this.storageRoot, 'settings.json'), 65536) || {}
    const marketSettings = await readBoundedJsonAsync(path.join(this.storageRoot, 'market-settings.json'), 4096) || {}
    const marketAutoEnabled = marketSettings?.autoEnabled === true
      || this.marketLocalizationService?.getStatus?.()?.autoEnabled === true

    const candidates = new Map() // lowerDir -> { gameDirectory, clientKind }
    const addCandidate = (dir, kind = null) => {
      const trimmed = typeof dir === 'string' ? dir.trim() : ''
      if (!trimmed || !path.isAbsolute(trimmed)) return
      const resolved = path.resolve(trimmed)
      const key = resolved.toLowerCase()
      if (!candidates.has(key)) {
        candidates.set(key, { gameDirectory: resolved, clientKind: kind })
      }
    }

    // 1. settings.json 与内存已配置目录
    const configuredDirs = settings.gameDirectories && typeof settings.gameDirectories === 'object'
      ? settings.gameDirectories
      : {}
    addCandidate(configuredDirs.steam, 'steam')
    addCandidate(configuredDirs.standalone, 'standalone')
    addCandidate(configuredDirs.epic, 'epic')
    addCandidate(settings.gameDirectory, settings.clientKind || null)
    const serviceStatus = this.localizationService?.state
    if (serviceStatus?.gameDirectories) {
      addCandidate(serviceStatus.gameDirectories.steam, 'steam')
      addCandidate(serviceStatus.gameDirectories.standalone, 'standalone')
      addCandidate(serviceStatus.gameDirectories.epic, 'epic')
    }
    addCandidate(serviceStatus?.gameDirectory, serviceStatus?.clientKind || null)

    // 2. installations/* 与根目录历史事务目录
    const rootMarker = await readBoundedJsonAsync(path.join(this.storageRoot, 'transaction-installation.json'), 65536)
    if (rootMarker?.gameDirectory) addCandidate(rootMarker.gameDirectory, rootMarker.clientKind || null)

    const installationsDir = path.join(this.storageRoot, 'installations')
    try {
      const entries = await fsp.readdir(installationsDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const marker = await readBoundedJsonAsync(path.join(installationsDir, entry.name, 'transaction-installation.json'), 65536)
        if (marker?.gameDirectory) addCandidate(marker.gameDirectory, marker.clientKind || null)
      }
    } catch {
      /* 没有 installations 子目录 */
    }

    const preferredModes = settings.preferredModes && typeof settings.preferredModes === 'object'
      ? settings.preferredModes
      : {}
    const legacyPreferredMode = ['simplified', 'traditional'].includes(settings.preferredMode)
      ? settings.preferredMode
      : null

    const eligible = []
    for (const candidate of candidates.values()) {
      if (isTencentCnDirectory(candidate.gameDirectory)) continue
      let inspected
      try {
        inspected = this.inspect(candidate.gameDirectory)
      } catch {
        continue
      }
      const kind = inspected?.clientKind
      if (kind !== 'steam' && kind !== 'standalone' && kind !== 'epic') continue

      let hasActiveOrBaseline = false
      try {
        const installRoot = resolveInstalledLocalizationRoot(this.storageRoot, inspected.gameDirectory)
        const [hasActive, hasBaseline] = await Promise.all([
          pathExistsAsync(path.join(installRoot, 'transaction-active.json')),
          pathExistsAsync(path.join(installRoot, 'baseline.json'))
        ])
        hasActiveOrBaseline = hasActive || hasBaseline
      } catch {
        hasActiveOrBaseline = false
      }

      const preferred = preferredModes[kind]
        || (this.localizationService?.preferredModes?.[kind])
        || (settings.clientKind === kind ? legacyPreferredMode : null)
      const hasConfiguredPreferred = Boolean(
        ['simplified', 'traditional'].includes(preferred)
        && (
          (configuredDirs[kind] && path.resolve(configuredDirs[kind]).toLowerCase() === inspected.gameDirectory.toLowerCase())
          || (settings.gameDirectory && path.resolve(settings.gameDirectory).toLowerCase() === inspected.gameDirectory.toLowerCase())
          || (serviceStatus?.gameDirectories?.[kind] && path.resolve(serviceStatus.gameDirectories[kind]).toLowerCase() === inspected.gameDirectory.toLowerCase())
        )
      )

      const hasMarketEnabled = kind === 'steam' && marketAutoEnabled

      if (hasActiveOrBaseline || hasConfiguredPreferred || hasMarketEnabled) {
        eligible.push({ gameDirectory: inspected.gameDirectory, clientKind: kind })
      }
    }

    return eligible
  }

  async checkConfiguredInstallations({ detectionSource = 'startup_check' } = {}) {
    if (this.disposed || this.serverId !== 'international') return []
    const targets = await this._collectEligibleStartupTargets()
    const results = []
    for (const target of targets) {
      if (this.disposed) break
      try {
        results.push(await this.checkGameDirectory({
          gameDirectory: target.gameDirectory,
          clientKind: target.clientKind,
          detectionSource
        }))
      } catch {
        // 单个目录检查异常不阻断其他目录
      }
    }
    return results
  }

  checkGameDirectory(options = {}) {
    if (this.disposed || this.serverId !== 'international') {
      return Promise.resolve({ reported: false, reason: 'not_international' })
    }
    const rawDir = typeof options?.gameDirectory === 'string' ? options.gameDirectory.trim() : ''
    if (!rawDir || !path.isAbsolute(rawDir)) {
      return Promise.resolve({ reported: false, reason: 'missing_directory' })
    }
    const dirKey = path.resolve(rawDir).toLowerCase()
    if (this.inFlightByDir.has(dirKey)) {
      return this.inFlightByDir.get(dirKey)
    }
    const task = this._checkGameDirectoryImpl({ ...options, gameDirectory: path.resolve(rawDir) })
      .catch(() => ({ reported: false, reason: 'error' }))
      .finally(() => {
        if (this.inFlightByDir.get(dirKey) === task) {
          this.inFlightByDir.delete(dirKey)
        }
      })
    this.inFlightByDir.set(dirKey, task)
    return task
  }

  async _checkGameDirectoryImpl({
    gameDirectory,
    clientKind: requestedKind = null,
    detectionSource = 'startup_check',
    scan = null,
    update = null,
    errorReasonCode = null,
    marketError = null,
    force = false
  } = {}) {
    if (isTencentCnDirectory(gameDirectory)) {
      return { reported: false, reason: 'cn_client_ignored' }
    }

    let game
    try {
      game = this.inspect(gameDirectory)
    } catch {
      return { reported: false, reason: 'invalid_game_directory' }
    }

    const clientKind = game.clientKind || requestedKind
    if (clientKind !== 'steam' && clientKind !== 'standalone' && clientKind !== 'epic') {
      return { reported: false, reason: 'unsupported_client_kind' }
    }
    const usesGgpk = clientKind === 'standalone' || (clientKind === 'epic' && !game.indexPath && Boolean(game.ggpkPath))

    // Steam 更新中防误报铁律：StateFlags 必须为 4，且无 downloading/temp 暂存目录
    if (clientKind === 'steam') {
      if (game.stateFlags !== 4) {
        return { reported: false, reason: 'steam_updating' }
      }
      if (!BUILD_ID_RE.test(String(game.buildId || ''))) {
        return { reported: false, reason: 'invalid_build_id' }
      }
      const steamapps = path.dirname(game.manifestPath)
      const [hasDownloading, hasTemp] = await Promise.all([
        pathExistsAsync(path.join(steamapps, 'downloading', STEAM_POE_APP_ID)),
        pathExistsAsync(path.join(steamapps, 'temp', STEAM_POE_APP_ID))
      ])
      if (hasDownloading || hasTemp) {
        return { reported: false, reason: 'steam_staging' }
      }
    }

    let installRoot = ''
    try {
      installRoot = this.storageRoot ? resolveInstalledLocalizationRoot(this.storageRoot, game.gameDirectory) : ''
    } catch {
      installRoot = ''
    }
    const activeFile = installRoot ? path.join(installRoot, 'transaction-active.json') : ''
    const baselineFile = installRoot ? path.join(installRoot, 'baseline.json') : ''
    const exePath = resolveExecutablePathForHash(game.gameDirectory, clientKind)

    const [
      activeStat,
      baselineStat,
      exeStat,
      indexStat,
      ggpkStat,
      manifestStat,
      localDict,
      marketProfile
    ] = await Promise.all([
      statFileSafe(activeFile),
      statFileSafe(baselineFile),
      statFileSafe(exePath),
      !usesGgpk ? statFileSafe(game.indexPath) : Promise.resolve(null),
      usesGgpk ? statFileSafe(game.ggpkPath) : Promise.resolve(null),
      clientKind === 'steam' ? statFileSafe(game.manifestPath) : Promise.resolve(null),
      this._readLocalDictionaryBaseline(),
      clientKind === 'steam' ? this._readMarketProfile() : Promise.resolve(null)
    ])

    const explicitSchemaError = errorReasonCode === 'dat_schema_mismatch'
    const explicitMarketError = Boolean(marketError && isMarketStructureError(marketError))
    const marketErrorSignature = explicitMarketError
      ? (extractMarketFailureCodeFromError(marketError) || 'market_err')
      : ''

    const dirKey = game.gameDirectory.toLowerCase()
    const binarySignature = [
      clientKind,
      game.buildId || '',
      activeStat?.identity || '',
      baselineStat?.identity || '',
      exeStat?.identity || '',
      indexStat?.identity || '',
      ggpkStat?.identity || '',
      manifestStat?.identity || '',
      localDict?.releaseId || '',
      localDict?.gameVersion || '',
      marketProfile?.identity || marketProfile?.buildId || '',
      explicitSchemaError ? 'schema_err' : '',
      marketErrorSignature
    ].join('|')

    const cacheCheckNow = this.now()
    const isFreshFastCache = (entry) => Boolean(
      entry && (!entry.isDeferred || (cacheCheckNow - entry.cachedAt) < this.probeDeferredCooldownMs)
    )

    // 若二进制/归档/配置身份均未变化且上次已确认日志新鲜，游戏持续写日志期间直接零开销命中缓存（不重读 2MiB 日志、不哈希、不拉起原生进程）
    if (!force && !explicitSchemaError && !scan && !update) {
      const cached = this.fastPassCache.get(dirKey)
      if (isFreshFastCache(cached) && cached.binarySignature === binarySignature && cached.logWasFresh) {
        return cached.result
      }
    }

    const [logInfo, active, baseline] = await Promise.all([
      this.readLogVersion(game.gameDirectory),
      activeStat ? readBoundedJsonAsync(activeFile) : Promise.resolve(null),
      baselineStat ? readBoundedJsonAsync(baselineFile) : Promise.resolve(null)
    ])

    // 计算当前索引哈希与是否包含受管补丁
    let currentIndexHash = null
    let hasPoeHelperDir = false
    if (!usesGgpk) {
      currentIndexHash = await this._hashFileCached(game.indexPath, indexStat)
    } else {
      const ggpkInfo = this._hashGgpkIndexCached(game.ggpkPath, ggpkStat)
      currentIndexHash = ggpkInfo?.indexHash || null
      hasPoeHelperDir = Boolean(ggpkInfo?.hasPoeHelperDir)
    }

    const isActiveManagedIndex = Boolean(
      active?.version === 1
      && typeof active.outputHash === 'string'
      && currentIndexHash
      && active.outputHash === currentIndexHash
    )

    // 原始日志版本号 + 新鲜度防污染（先计算派生新鲜版本，再拼入 fastSignature，绝不拼接持续跳动的原始 logMtimeMs）
    const rawLogVersion = logInfo.version || normalizeDetectedGameVersion(scan?.gameVersion)
    let detectedGameVersion = resolveFreshDetectedGameVersion({
      clientKind,
      logVersion: rawLogVersion,
      logMtimeMs: logInfo.logMtimeMs,
      executableMtimeMs: exeStat?.mtimeMs ?? null,
      indexMtimeMs: indexStat?.mtimeMs ?? null,
      ggpkMtimeMs: ggpkStat?.mtimeMs ?? null,
      isActiveManagedIndex
    })
    const derivedVersionToken = detectedGameVersion || 'stale_or_none'
    const fastSignature = `${binarySignature}|${derivedVersionToken}`

    if (!force && !explicitSchemaError && !scan && !update) {
      const cached = this.fastPassCache.get(dirKey)
      if (isFreshFastCache(cached) && cached.signature === fastSignature) {
        return cached.result
      }
    }

    // 官网独立版/Epic 同版本外部还原防误报铁律
    if (currentIndexHash && isClientExternalRevert(clientKind, currentIndexHash, active, baseline)) {
      const result = { reported: false, reason: clientKind === 'epic' ? 'epic_external_revert' : 'standalone_external_revert' }
      this._rememberLimited(this.fastPassCache, dirKey, {
        binarySignature,
        signature: fastSignature,
        logWasFresh: Boolean(detectedGameVersion),
        result
      })
      return result
    }

    // 初步信号判定（任一命中才拉云端信封与启动只读原生探测）
    const activeBuildCompare = clientKind === 'steam' && active?.version === 1 && active.buildId
      ? compareBuildId(game.buildId, active.buildId)
      : null
    const signalActiveOverwritten = clientKind === 'steam'
      ? Boolean(active?.version === 1 && activeBuildCompare !== null && activeBuildCompare > 0 && currentIndexHash && currentIndexHash !== active.outputHash)
      : Boolean(
          active?.version === 1
          && currentIndexHash
          && currentIndexHash !== active.outputHash
          && !hasPoeHelperDir
          && !(baseline?.version === 1 && currentIndexHash === baseline.indexHash)
        )

    const marketBuildCompare = clientKind === 'steam' && marketProfile?.buildId
      ? compareBuildId(game.buildId, marketProfile.buildId)
      : null
    const signalMarketBinaryUpdated = clientKind === 'steam'
      && ((marketBuildCompare !== null && marketBuildCompare > 0) || explicitMarketError)

    const prelimVersionNewer = Boolean(
      detectedGameVersion
      && (
        (localDict?.gameVersion && comparePoeVersion(detectedGameVersion, localDict.gameVersion) === 1)
        || (baseline?.gameVersion && comparePoeVersion(detectedGameVersion, baseline.gameVersion) === 1)
      )
    )

    if (!signalActiveOverwritten && !signalMarketBinaryUpdated && !prelimVersionNewer && !explicitSchemaError) {
      const result = { reported: false, reason: 'up_to_date' }
      this._rememberLimited(this.fastPassCache, dirKey, {
        binarySignature,
        signature: fastSignature,
        logWasFresh: Boolean(detectedGameVersion),
        result
      })
      return result
    }

    // 1. 轻量拉取云端最新 stable.json 信封（30 分钟冷却，失败回退本地）
    const cloudDict = await this._refreshCloudDictionaryIfDue(update)
    const dictionaryReleaseId = cloudDict?.releaseId || localDict?.releaseId || null
    const dictionaryGameVersion = cloudDict?.gameVersion || localDict?.gameVersion || null

    // 2. 启动只读原生兼容探测（基于不可变二进制/归档身份缓存，防止轮询或日志写入期间反复拉起进程）
    const probeCacheKey = [
      clientKind,
      game.buildId || '',
      exeStat?.identity || '',
      (!usesGgpk ? indexStat?.identity : ggpkStat?.identity) || '',
      marketProfile?.identity || ''
    ].join('|')
    const nowMs = this.now()
    let probeData = null
    const cachedProbe = this.probeCache.get(probeCacheKey)
    const probeCacheHit = Boolean(
      !force
      && cachedProbe
      && (!cachedProbe.isDeferred || (nowMs - cachedProbe.cachedAt) < this.probeDeferredCooldownMs)
    )
    if (probeCacheHit) {
      probeData = cachedProbe.probeData
    } else if (this.helper && typeof this.helper.run === 'function' && this.helper.available?.() !== false) {
      try {
        probeData = await this.helper.run('probe-compatibility', {
          gameDirectory: game.gameDirectory,
          clientKind,
          storageRoot: this.storageRoot || undefined,
          legacyGameDirectory: this.localizationService?.legacyGameDirectory || undefined,
          marketProfilePath: clientKind === 'steam' ? (marketProfile?.path || this.marketProfilePath || undefined) : undefined
        })
      } catch {
        probeData = null
      }
      const isDeferred = !probeData || probeData.localizationSchemaStatus === 'check_deferred'
      this._rememberLimited(this.probeCache, probeCacheKey, {
        probeData,
        cachedAt: this.now(),
        isDeferred
      })
    }

    // 若 probe 返回了日志版本，必须附带对应 logMtimeMs 经过同样的新鲜度防污染过滤
    if (!detectedGameVersion && probeData?.detectedGameVersion) {
      const effectiveLogMtimeMs = Number.isFinite(probeData?.detectedGameVersionLogMtimeMs)
        ? probeData.detectedGameVersionLogMtimeMs
        : logInfo.logMtimeMs
      detectedGameVersion = resolveFreshDetectedGameVersion({
        clientKind,
        logVersion: probeData.detectedGameVersion,
        logMtimeMs: effectiveLogMtimeMs,
        executableMtimeMs: exeStat?.mtimeMs ?? null,
        indexMtimeMs: indexStat?.mtimeMs ?? null,
        ggpkMtimeMs: ggpkStat?.mtimeMs ?? null,
        isActiveManagedIndex
      })
    }

    const executableSha256 = (typeof probeData?.executableSha256 === 'string' && HASH64_RE.test(probeData.executableSha256))
      ? probeData.executableSha256
      : await this._hashFileCached(exePath, exeStat)

    const effectiveIndexHash = (typeof probeData?.currentIndexHash === 'string' && HASH64_RE.test(probeData.currentIndexHash))
      ? probeData.currentIndexHash
      : currentIndexHash
    const effectiveHasManaged = typeof probeData?.hasManagedPatch === 'boolean'
      ? probeData.hasManagedPatch
      : (usesGgpk ? hasPoeHelperDir : isActiveManagedIndex)

    // 官方原版 indexHash：未打补丁取当前 indexHash；已打补丁且匹配 active.outputHash 取 baseline.indexHash
    let officialIndexHash = null
    if (typeof probeData?.officialIndexHash === 'string' && HASH64_RE.test(probeData.officialIndexHash)) {
      officialIndexHash = probeData.officialIndexHash
    } else if (!effectiveHasManaged && effectiveIndexHash && HASH64_RE.test(effectiveIndexHash)) {
      officialIndexHash = effectiveIndexHash
    } else if (
      active?.outputHash === effectiveIndexHash
      && typeof baseline?.indexHash === 'string'
      && HASH64_RE.test(baseline.indexHash)
    ) {
      officialIndexHash = baseline.indexHash
    }

    let localizationSchemaStatus = ['compatible', 'schema_mismatch', 'check_deferred'].includes(probeData?.localizationSchemaStatus)
      ? probeData.localizationSchemaStatus
      : 'check_deferred'
    let mismatchedTables = Array.isArray(probeData?.mismatchedTables)
      ? probeData.mismatchedTables.slice(0, 20)
      : []
    if (explicitSchemaError) {
      localizationSchemaStatus = 'schema_mismatch'
      if (mismatchedTables.length === 0) mismatchedTables = ['ClientStrings']
    }

    let marketCompatibilityStatus = clientKind !== 'steam'
      ? 'not_applicable'
      : (['compatible', 'incompatible', 'not_checked'].includes(probeData?.marketCompatibilityStatus)
          ? probeData.marketCompatibilityStatus
          : 'not_checked')
    let marketFailureCode = marketCompatibilityStatus === 'incompatible'
      ? (probeData?.marketFailureCode || null)
      : null

    if (clientKind === 'steam' && explicitMarketError && marketCompatibilityStatus !== 'incompatible') {
      marketCompatibilityStatus = 'incompatible'
      marketFailureCode = extractMarketFailureCodeFromError(marketError) || 'pe_layout_invalid'
    }

    const marketBaselineBuildId = clientKind === 'steam'
      ? (probeData?.marketBaselineBuildId || marketProfile?.buildId || null)
      : null

    // 3. 最终云端覆盖抑制规则：
    // 若云端已发布 >= detectedGameVersion 的词库（严格可比且 >= 0）、且 schema 兼容、且市集未不兼容 -> 直接跳过不上报
    const cloudCmp = (detectedGameVersion && dictionaryGameVersion)
      ? comparePoeVersion(dictionaryGameVersion, detectedGameVersion)
      : null
    const cloudCoversGameVersion = cloudCmp !== null && cloudCmp >= 0
    if (
      cloudCoversGameVersion
      && localizationSchemaStatus === 'compatible'
      && marketCompatibilityStatus !== 'incompatible'
    ) {
      const result = { reported: false, reason: 'covered_by_cloud_dictionary' }
      this._rememberLimited(this.fastPassCache, dirKey, {
        binarySignature,
        signature: `${binarySignature}|${detectedGameVersion || 'stale_or_none'}`,
        logWasFresh: Boolean(detectedGameVersion),
        result
      })
      return result
    }

    // 4. 组装 triggerReasons 与 versionFingerprint
    const isVersionNewer = Boolean(
      detectedGameVersion
      && dictionaryGameVersion
      && comparePoeVersion(detectedGameVersion, dictionaryGameVersion) === 1
    )
    const triggerReasons = []
    if (isVersionNewer) triggerReasons.push('version_newer_than_dictionary')
    if (signalActiveOverwritten) triggerReasons.push('active_localization_overwritten')
    if (localizationSchemaStatus === 'schema_mismatch') triggerReasons.push('dat_schema_mismatch')
    if (
      clientKind === 'steam'
      && (signalMarketBinaryUpdated || marketCompatibilityStatus === 'incompatible')
    ) {
      triggerReasons.push('market_binary_updated')
    }

    if (triggerReasons.length === 0) {
      const result = { reported: false, reason: 'no_trigger_reason' }
      this._rememberLimited(this.fastPassCache, dirKey, {
        binarySignature,
        signature: `${binarySignature}|${detectedGameVersion || 'stale_or_none'}`,
        logWasFresh: Boolean(detectedGameVersion),
        result
      })
      return result
    }

    let versionFingerprint = ''
    if (clientKind === 'steam') {
      versionFingerprint = `steam:build:${game.buildId}`
    } else {
      if (!officialIndexHash) {
        return { reported: false, reason: 'missing_official_index_hash' }
      }
      const exeHash12 = executableSha256 ? executableSha256.slice(0, 12) : 'noexe'
      const indexHash12 = officialIndexHash.slice(0, 12)
      versionFingerprint = `${clientKind === 'epic' ? 'epic' : 'standalone'}:${exeHash12}:${indexHash12}`
    }

    const report = {
      clientKind,
      versionFingerprint,
      detectedGameVersion,
      buildId: clientKind === 'steam' ? game.buildId : null,
      executableSha256,
      officialIndexHash,
      dictionaryReleaseId,
      dictionaryGameVersion,
      marketBaselineBuildId,
      triggerReasons,
      localizationSchemaStatus,
      mismatchedTables,
      marketCompatibilityStatus,
      marketFailureCode,
      detectionSource
    }

    if (!this.telemetryReporter || typeof this.telemetryReporter.enqueue !== 'function') {
      return { reported: false, reason: 'no_reporter', report }
    }

    const enqueueResult = await this.telemetryReporter.enqueue(report)
    const result = {
      reported: Boolean(enqueueResult?.queued),
      enqueueResult,
      report
    }
    this._rememberLimited(this.fastPassCache, dirKey, {
      binarySignature,
      signature: `${binarySignature}|${detectedGameVersion || 'stale_or_none'}`,
      logWasFresh: Boolean(detectedGameVersion),
      isDeferred: localizationSchemaStatus === 'check_deferred',
      cachedAt: this.now(),
      result
    })
    return result
  }

  dispose() {
    this.disposed = true
    this.telemetryReporter?.stop?.()
  }
}
