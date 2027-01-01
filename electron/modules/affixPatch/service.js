import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalizationHelperClient } from '../localization/helperClient.js'
import { resolveGameDirectoryForAffixCheck } from './directoryResolver.js'
import { readIniGraphicsConfig } from './iniInspector.js'
import {
  AFFIX_PATCH_DETECTOR_VERSION,
  computePatchSignatureHash,
  deriveAffectedModules,
  describeIssueFlags,
  evaluatePatchInspection,
  evaluatePatchInspectionAsync
} from './evaluator.js'
import {
  sanitizeRuntimeHeaderShape,
  sanitizeRuntimeModPattern
} from './telemetryReporter.js'
import {
  isIrreversibleClipboardMojibake,
  recoverGbkSignedCharMojibake
} from '../../../shared/gbkMojibake.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_MAP_MECHANIC_CATALOG_PATH = path.resolve(moduleDir, '../../../shared/mapMechanicAffixCatalog.json')

const LOCKED_OR_UNSUPPORTED_REASON_CODES = new Set([
  'file_locked',
  'ggpk_locked',
  'helper_unavailable',
  'helper_spawn_failed',
  'helper_timeout',
  'io_error',
  'codec_unavailable',
  'access_denied',
  'data_invalid'
])

const ITEM_CLASS_LINE_RE = /^(?:物品类别|物品种类|物品種類|物品類別|Item\s+Class)\s*[:：]\s*(.+)$/i
const POE_ITEM_HEADER_KEY_RE = /^(?:物品类别|物品种类|物品種類|物品類別|Item\s+Class|稀\s*有\s*度|Rarity)\s*[:：]/i
const RUNTIME_DECORATED_UNKNOWN_RE = /[【】★☆✿◆●■▲▽※\uE000-\uF8FF]|<(?:rgba?\(|size:|#[0-9a-f]{3,8})|\[[^\[\]|]+\]/iu

function extractDecoratedUnknownLine(text) {
  const parts = String(text || '').split(/\r?\n/).map(part => part.trim()).filter(Boolean)
  return parts.find(part => RUNTIME_DECORATED_UNKNOWN_RE.test(part)) || ''
}

async function writeJsonAtomic(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
  await fsp.writeFile(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  try {
    await fsp.rename(tmpPath, filePath)
  } catch (error) {
    try { await fsp.unlink(tmpPath) } catch { /* ignore cleanup */ }
    throw error
  }
}

async function statSafe(filePath) {
  try {
    const s = await fsp.stat(filePath)
    return { size: s.size, mtimeMs: Math.trunc(s.mtimeMs) }
  } catch {
    return null
  }
}

function sameFingerprint(left, right) {
  if (!left || !right) return false
  return Number(left.size) === Number(right.size)
    && Math.abs(Number(left.mtimeMs) - Number(right.mtimeMs)) <= 1000
}

function sameIniFingerprint(left, right) {
  if (!left || !right) return false
  return String(left.fileName || '') === String(right.fileName || '')
    && Number(left.size || 0) === Number(right.size || 0)
    && Math.abs(Number(left.mtimeMs || 0) - Number(right.mtimeMs || 0)) <= 1000
}

function isGracefulHelperError(error) {
  const code = String(error?.code || '')
  const reason = String(error?.reasonCode || '')
  const message = String(error?.message || '')
  if (
    code === 'LOCALIZATION_HELPER_UNAVAILABLE'
    || code === 'LOCALIZATION_HELPER_SPAWN_FAILED'
    || code === 'LOCALIZATION_HELPER_TIMEOUT'
    || code === 'CODEC_UNAVAILABLE'
  ) {
    return true
  }
  if (LOCKED_OR_UNSUPPORTED_REASON_CODES.has(reason)) return true
  if (/Unsupported operation|timeout|timed out/i.test(message)) return true
  return false
}

function resolveRuntimeItemCategory({ item = null, model = null, lines = [] } = {}) {
  const direct = String(model?.item?.category || item?.category || model?.identity?.category || '').trim()
  if (direct) return direct.slice(0, 64)
  for (const line of lines.slice(0, 8)) {
    const match = String(line || '').match(ITEM_CLASS_LINE_RE)
    if (match && match[1]?.trim()) {
      return match[1].trim().slice(0, 64)
    }
  }
  return 'unknown'
}

export class AffixPatchDetectionService extends EventEmitter {
  constructor({
    userDataPath = '',
    documentsPath = '',
    serverId = 'cn',
    helperExecutable = '',
    helperClient = null,
    analysisRules = null,
    localizationService = null,
    clientEventsService = null,
    priceCheckService = null,
    telemetryReporter = null,
    catalogProvider = null,
    mapMechanicCatalogProvider = null,
    directoryResolver = resolveGameDirectoryForAffixCheck,
    iniInspector = readIniGraphicsConfig,
    exists = fs.existsSync,
    now = () => Date.now(),
    logger = null
  } = {}) {
    super()
    this.userDataPath = userDataPath ? path.resolve(userDataPath) : ''
    this.documentsPath = documentsPath ? path.resolve(documentsPath) : ''
    this.cachePath = this.userDataPath
      ? path.join(this.userDataPath, 'affix-patch-check-cache.json')
      : ''
    this.serverId = serverId === 'international' ? 'international' : 'cn'
    this.helper = helperClient || new LocalizationHelperClient({
      executable: helperExecutable,
      timeoutMs: 30 * 1000
    })
    this.analysisRules = analysisRules
    this.localizationService = localizationService
    this.clientEventsService = clientEventsService
    this.priceCheckService = priceCheckService
    this.telemetryReporter = telemetryReporter
    this.catalogProvider = catalogProvider
    this.mapMechanicCatalogProvider = mapMechanicCatalogProvider
    this.directoryResolver = directoryResolver
    this.iniInspector = iniInspector
    this.exists = exists
    this.now = now
    this.logger = logger

    this.cachedMechanicCatalog = null
    this.cacheDoc = null
    this.cacheLoaded = false
    this.inFlight = null
    this.lastGameDpi = null
    this.runtimeSignal = null
    this.state = {
      status: 'pending',
      compatibility: 'pending',
      source: 'none',
      serverMode: this.serverId,
      clientKind: 'unknown',
      gameVersion: '',
      ruleSeq: this.getCurrentRuleSeq(),
      located: false,
      dismissed: false,
      patchSignatureHash: '',
      issueFlags: [],
      issueLabels: [],
      affectedModules: [],
      text: '正在后台检测词缀与画面修改…',
      checkedAt: null,
      fromCache: false,
      runtimeHint: null
    }

    this._onAnalysisRulesUpdated = () => {
      void this.checkInBackground({ force: false, reason: 'analysis_rules_updated' })
    }
    this.analysisRules?.on?.('updated', this._onAnalysisRulesUpdated)
  }

  dispose() {
    this.analysisRules?.off?.('updated', this._onAnalysisRulesUpdated)
    this.analysisRules?.removeListener?.('updated', this._onAnalysisRulesUpdated)
    this.telemetryReporter?.stop?.()
  }

  getCurrentRuleSeq() {
    try {
      const status = this.analysisRules?.getStatus?.()
      const seq = Number(status?.activeRuleSeq ?? status?.ruleSeq ?? status?.builtinRuleSeq ?? 0)
      return Number.isInteger(seq) && seq >= 0 ? seq : 0
    } catch {
      return 0
    }
  }

  _getCatalog() {
    try {
      if (typeof this.catalogProvider === 'function') return this.catalogProvider()
      return this.priceCheckService?.catalog || null
    } catch {
      return null
    }
  }

  _getMapMechanicCatalog() {
    try {
      if (typeof this.mapMechanicCatalogProvider === 'function') return this.mapMechanicCatalogProvider()
      if (!this.cachedMechanicCatalog && fs.existsSync(DEFAULT_MAP_MECHANIC_CATALOG_PATH)) {
        this.cachedMechanicCatalog = JSON.parse(fs.readFileSync(DEFAULT_MAP_MECHANIC_CATALOG_PATH, 'utf8'))
      }
      return this.cachedMechanicCatalog
    } catch {
      return null
    }
  }

  _getDecorationRules() {
    try {
      const snapshot = this.analysisRules?.getPythonRulesSnapshot?.()
      return snapshot?.itemNameDecoration || null
    } catch {
      return null
    }
  }

  _getLocalizationState() {
    try {
      const status = this.localizationService?.getStatus?.()
      if (!status) return null
      return {
        applied: Boolean(status.scan?.applied || status.applied),
        indexHash: String(status.scan?.indexHash || '')
      }
    } catch {
      return null
    }
  }

  async _loadCache() {
    if (this.cacheLoaded) return this.cacheDoc
    this.cacheLoaded = true
    if (!this.cachePath) return null
    try {
      const raw = await fsp.readFile(this.cachePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        this.cacheDoc = parsed
      }
    } catch {
      this.cacheDoc = null
    }
    return this.cacheDoc
  }

  async _saveCache(doc) {
    this.cacheDoc = doc
    if (!this.cachePath) return
    try {
      await writeJsonAtomic(this.cachePath, doc)
    } catch {
      /* 缓存落盘失败不影响运行 */
    }
  }

  async _isCacheValid(entry, { gameDirectory, ruleSeq, iniFingerprint }) {
    if (!entry || typeof entry !== 'object') return false
    if (entry.detectorVersion !== AFFIX_PATCH_DETECTOR_VERSION) return false
    if (entry.serverId !== this.serverId) return false
    if (String(entry.gameDirectory || '').toLowerCase() !== String(gameDirectory || '').toLowerCase()) return false
    if (Number(entry.ruleSeq) !== Number(ruleSeq)) return false
    if (!sameIniFingerprint(iniFingerprint, entry.iniFingerprint)) return false

    const indexPath = entry.indexSource === 'ggpk'
      ? path.join(gameDirectory, 'Content.ggpk')
      : path.join(gameDirectory, 'Bundles2', '_.index.bin')
    const currentIndexStat = await statSafe(indexPath)
    if (!sameFingerprint(currentIndexStat, entry.indexFingerprint)) return false

    if (entry.indexSource !== 'ggpk' && Array.isArray(entry.touchedBundles)) {
      for (const bundle of entry.touchedBundles) {
        if (!bundle?.relativePath) continue
        const full = path.join(gameDirectory, 'Bundles2', bundle.relativePath.replace(/\//g, path.sep))
        const currentStat = await statSafe(full)
        if (!sameFingerprint(currentStat, bundle)) return false
      }
    }
    return true
  }

  getSnapshot() {
    const state = { ...this.state }
    if (state.status === 'attention' && state.dismissed) {
      return {
        ...state,
        effectiveStatus: 'ready',
        bannerHiddenByDismiss: true
      }
    }
    return {
      ...state,
      effectiveStatus: state.status === 'pending' ? 'ready' : state.status,
      bannerHiddenByDismiss: false
    }
  }

  /**
   * 生成供首页系统环境健康项消费的结构。
   * - 原版 / 助手自有国际服汉化 / 已兼容纯文本补丁 / 仅无害画面特效精简 / 未定位目录 / 用户已忽略当前指纹 -> status: 'ready'（顶部不弹提醒条）
   * - 检出未支持词缀或高关注度画面修改且未忽略 -> status: 'attention'（首页顶部提醒条 + 系统环境弹窗）
   */
  getHealthItem() {
    const snap = this.getSnapshot()
    const isDismissedAttention = snap.status === 'attention' && snap.dismissed
    const status = snap.status === 'attention' && !snap.dismissed ? 'attention' : 'ready'

    let text = snap.text
    if (isDismissedAttention) {
      text = `已忽略当前补丁提醒（${snap.issueLabels.slice(0, 2).join('、') || '客户端修改'}）；文件变化或手动重检时自动恢复提醒`
    } else if (snap.status === 'pending') {
      text = '正在后台检测词缀与画面修改…'
    }

    return {
      id: 'affixPatch',
      label: '词缀与画面兼容性',
      status,
      text,
      compatibility: snap.compatibility,
      located: snap.located,
      dismissed: snap.dismissed,
      patchSignatureHash: snap.patchSignatureHash,
      issueFlags: [...(snap.issueFlags || [])],
      issueLabels: [...(snap.issueLabels || [])],
      affectedModules: [...(snap.affectedModules || [])],
      source: snap.source,
      checkedAt: snap.checkedAt,
      fromCache: snap.fromCache,
      canDismiss: status === 'attention' && Boolean(snap.patchSignatureHash),
      runtimeHint: snap.runtimeHint || null
    }
  }

  _updateState(nextState) {
    this.state = { ...this.state, ...nextState }
    this.emit('state-changed', this.getHealthItem())
    return this.getHealthItem()
  }

  async dismissCurrentPatch() {
    await this._loadCache()
    const hash = this.state.patchSignatureHash
    if (!hash || this.state.status !== 'attention') {
      return { dismissed: false, item: this.getHealthItem() }
    }
    const nextDoc = {
      ...(this.cacheDoc || {}),
      dismissedByServer: {
        ...(this.cacheDoc?.dismissedByServer || {}),
        [this.serverId]: {
          patchSignatureHash: hash,
          dismissedAt: new Date(this.now()).toISOString()
        }
      }
    }
    await this._saveCache(nextDoc)
    this._updateState({ dismissed: true })
    return { dismissed: true, item: this.getHealthItem() }
  }

  async clearDismissal() {
    await this._loadCache()
    if (this.cacheDoc?.dismissedByServer?.[this.serverId]) {
      const nextDismissed = { ...this.cacheDoc.dismissedByServer }
      delete nextDismissed[this.serverId]
      await this._saveCache({ ...this.cacheDoc, dismissedByServer: nextDismissed })
    }
    if (this.state.dismissed) {
      this._updateState({ dismissed: false })
    }
  }

  async clearCacheForServer(targetServerId = this.serverId) {
    const serverKey = targetServerId === 'international' ? 'international' : 'cn'
    await this._loadCache()
    const nextDoc = { ...(this.cacheDoc || {}) }
    if (nextDoc.entries && typeof nextDoc.entries === 'object') {
      const nextEntries = { ...nextDoc.entries }
      delete nextEntries[serverKey]
      nextDoc.entries = nextEntries
    }
    if (nextDoc.dismissedByServer && typeof nextDoc.dismissedByServer === 'object') {
      const nextDismissed = { ...nextDoc.dismissedByServer }
      delete nextDismissed[serverKey]
      nextDoc.dismissedByServer = nextDismissed
    }
    await this._saveCache(nextDoc)
    if (serverKey === this.serverId) {
      this.runtimeSignal = null
      this._updateState({
        status: 'ready',
        compatibility: 'pending',
        source: 'none',
        dismissed: false,
        patchSignatureHash: '',
        issueFlags: [],
        issueLabels: [],
        affectedModules: [],
        text: '汉化状态已重置，待重新检测词缀与画面修改',
        checkedAt: null,
        fromCache: false,
        runtimeHint: null
      })
    }
  }

  /**
   * 后台异步检测入口：并发去重，绝不阻塞首页首屏渲染。
   */
  checkInBackground(options = {}) {
    if (options?.gameDpi) this.lastGameDpi = options.gameDpi
    if (this.inFlight && !options?.force) return this.inFlight
    const task = this._runCheck(options).finally(() => {
      if (this.inFlight === task) this.inFlight = null
    })
    this.inFlight = task
    return task
  }

  _applyIniOnlyOrReady({ iniResult, ruleSeq, located, clientKind = 'unknown', compatibility, text, force = false }) {
    const checkedAt = new Date(this.now()).toISOString()
    if (iniResult?.clayModeMod) {
      const evaluation = evaluatePatchInspection(
        { clientKind, graphicsMods: [] },
        { serverMode: this.serverId, iniGraphicsMod: iniResult.clayModeMod }
      )
      const dismissedInfo = this.cacheDoc?.dismissedByServer?.[this.serverId]
      const dismissed = !force && Boolean(
        evaluation.status === 'attention'
        && dismissedInfo?.patchSignatureHash
        && dismissedInfo.patchSignatureHash === evaluation.patchSignatureHash
      )
      if (evaluation.status === 'attention') {
        void this._enqueueStaticTelemetry(evaluation, ruleSeq)
      }
      return this._updateState({
        status: evaluation.status,
        compatibility: evaluation.compatibility,
        source: evaluation.source || 'static_config',
        serverMode: this.serverId,
        clientKind: evaluation.clientKind || clientKind,
        gameVersion: '',
        ruleSeq,
        located,
        dismissed,
        patchSignatureHash: evaluation.patchSignatureHash || '',
        issueFlags: evaluation.issueFlags || [],
        issueLabels: evaluation.issueLabels || [],
        affectedModules: evaluation.affectedModules || [],
        text: evaluation.text,
        checkedAt,
        fromCache: false
      })
    }

    if (!located && this.runtimeSignal) {
      return this.getHealthItem()
    }
    return this._updateState({
      status: 'ready',
      compatibility,
      source: 'none',
      located,
      clientKind,
      ruleSeq,
      dismissed: false,
      patchSignatureHash: '',
      issueFlags: [],
      issueLabels: [],
      affectedModules: [],
      text,
      checkedAt,
      fromCache: false
    })
  }

  async _runCheck({ force = false, gameDpi = null } = {}) {
    const effectiveGameDpi = gameDpi || this.lastGameDpi
    const ruleSeq = this.getCurrentRuleSeq()
    await this._loadCache()

    if (force) {
      await this.clearDismissal()
    }

    let iniResult = {
      fileName: '',
      fingerprint: { fileName: '', size: 0, mtimeMs: 0 },
      textureQualityRaw: '',
      clayModeMod: null
    }
    try {
      iniResult = await this.iniInspector({
        serverId: this.serverId,
        documentsPath: this.documentsPath
      }) || iniResult
    } catch {
      /* INI 只读检查异常时静默降级 */
    }

    const cachedEntry = this.cacheDoc?.entries?.[this.serverId] || null
    const located = await this.directoryResolver({
      serverId: this.serverId,
      gameDpi: effectiveGameDpi,
      clientEventsService: this.clientEventsService,
      localizationService: this.localizationService,
      cachedDirectory: cachedEntry?.gameDirectory || '',
      exists: this.exists
    })

    if (!located?.gameDirectory) {
      return this._applyIniOnlyOrReady({
        iniResult,
        ruleSeq,
        located: false,
        clientKind: 'unknown',
        compatibility: 'not_located',
        text: '未定位到游戏安装目录，启动游戏后自动检测',
        force
      })
    }

    const { gameDirectory, clientKind } = located

    // 命中有效缓存（< 1 ms）
    if (!force && await this._isCacheValid(cachedEntry, { gameDirectory, ruleSeq, iniFingerprint: iniResult.fingerprint })) {
      const evaluation = cachedEntry.evaluation
      const dismissedInfo = this.cacheDoc?.dismissedByServer?.[this.serverId]
      const dismissed = Boolean(
        evaluation?.status === 'attention'
        && dismissedInfo?.patchSignatureHash
        && dismissedInfo.patchSignatureHash === evaluation.patchSignatureHash
      )
      if (evaluation?.status === 'attention') {
        void this._enqueueStaticTelemetry(evaluation, ruleSeq)
      }
      return this._updateState({
        status: evaluation.status,
        compatibility: evaluation.compatibility,
        source: evaluation.source || 'static_bundle',
        serverMode: this.serverId,
        clientKind: evaluation.clientKind || clientKind,
        gameVersion: evaluation.gameVersion || '',
        ruleSeq,
        located: true,
        dismissed,
        patchSignatureHash: evaluation.patchSignatureHash || '',
        issueFlags: evaluation.issueFlags || [],
        issueLabels: evaluation.issueLabels || [],
        affectedModules: evaluation.affectedModules || [],
        text: evaluation.text,
        checkedAt: cachedEntry.checkedAt || new Date(this.now()).toISOString(),
        fromCache: true
      })
    }

    // 缓存未命中或手动重检：调用 LocalizationHelper inspect-patches（纯只读共享）
    if (!this.helper?.available?.()) {
      return this._applyIniOnlyOrReady({
        iniResult,
        ruleSeq,
        located: true,
        clientKind,
        compatibility: 'helper_unavailable',
        text: '当前环境未启用本地包体检测组件，仅启用配置文件与运行时检测',
        force
      })
    }

    let raw
    try {
      raw = await this.helper.run('inspect-patches', {
        gameDirectory,
        serverMode: this.serverId
      })
    } catch (error) {
      const graceful = isGracefulHelperError(error)
      this.logger?.warn?.(
        'affix-patch',
        graceful ? '静默跳过包体补丁检测' : '词缀与画面补丁检测异常，已降级跳过',
        {
          code: error?.code || '',
          reasonCode: error?.reasonCode || '',
          ...(error?.name && !error?.code && !error?.reasonCode ? { errorType: String(error.name) } : {})
        }
      )
      // 无论优雅跳过还是超时/IO异常，均收敛为 ready（或保留 INI 检出项），避免 pending 状态下重复触发 30s 扫描
      return this._applyIniOnlyOrReady({
        iniResult,
        ruleSeq,
        located: true,
        clientKind,
        compatibility: 'skipped_busy_or_legacy',
        text: '游戏资源文件占用、超时或组件版本较低，本次已跳过包体检测',
        force
      })
    }

    const evaluation = await evaluatePatchInspectionAsync(raw, {
      serverMode: this.serverId,
      catalog: this._getCatalog(),
      mapMechanicCatalog: this._getMapMechanicCatalog(),
      localizationState: this._getLocalizationState(),
      analysisRules: this.analysisRules,
      decorationRules: this._getDecorationRules(),
      iniGraphicsMod: iniResult.clayModeMod || null
    })

    const checkedAt = new Date(this.now()).toISOString()
    const dismissedInfo = this.cacheDoc?.dismissedByServer?.[this.serverId]
    // 包文件或 INI 变化导致签名变化时自动解除忽略
    const stillDismissed = !force && Boolean(
      evaluation.status === 'attention'
      && dismissedInfo?.patchSignatureHash
      && dismissedInfo.patchSignatureHash === evaluation.patchSignatureHash
    )

    const nextDismissedByServer = { ...(this.cacheDoc?.dismissedByServer || {}) }
    if (!stillDismissed && nextDismissedByServer[this.serverId]) {
      delete nextDismissedByServer[this.serverId]
    }

    const nextCacheDoc = {
      ...(this.cacheDoc || {}),
      dismissedByServer: nextDismissedByServer,
      entries: {
        ...(this.cacheDoc?.entries || {}),
        [this.serverId]: {
          detectorVersion: AFFIX_PATCH_DETECTOR_VERSION,
          serverId: this.serverId,
          gameDirectory,
          ruleSeq,
          iniFingerprint: iniResult.fingerprint,
          indexSource: raw.indexSource || 'bundles2',
          indexFingerprint: raw.indexFingerprint || null,
          touchedBundles: Array.isArray(raw.touchedBundles) ? raw.touchedBundles : [],
          checkedAt,
          evaluation
        }
      }
    }
    await this._saveCache(nextCacheDoc)

    if (evaluation.status === 'attention') {
      void this._enqueueStaticTelemetry(evaluation, ruleSeq)
    }

    return this._updateState({
      status: evaluation.status,
      compatibility: evaluation.compatibility,
      source: evaluation.source || 'static_bundle',
      serverMode: this.serverId,
      clientKind: evaluation.clientKind || clientKind,
      gameVersion: evaluation.gameVersion || '',
      ruleSeq,
      located: true,
      dismissed: stillDismissed,
      patchSignatureHash: evaluation.patchSignatureHash || '',
      issueFlags: evaluation.issueFlags || [],
      issueLabels: evaluation.issueLabels || [],
      affectedModules: evaluation.affectedModules || [],
      text: evaluation.text,
      checkedAt,
      fromCache: false
    })
  }

  async _enqueueStaticTelemetry(evaluation, ruleSeq) {
    if (!this.telemetryReporter || evaluation?.status !== 'attention') return
    await this.telemetryReporter.enqueue({
      patchSignatureHash: evaluation.patchSignatureHash,
      serverMode: this.serverId,
      clientKind: evaluation.clientKind || 'unknown',
      gameVersion: evaluation.gameVersion || '',
      ruleSeq,
      source: evaluation.source || 'static_bundle',
      detectedAt: new Date(this.now()).toISOString(),
      issueFlags: evaluation.issueFlags,
      samples: evaluation.samples
    })
  }

  /**
   * 运行时查价归因联动：
   * 识别 affixFormatUnsupported、多条带装饰符/<...>未知词缀、或底材/名称被未适配补丁改写触发 INVALID_REQUEST。
   */
  analyzeRuntimeClipboard({ itemText = '', item = null, model = null, error = null } = {}) {
    const rawInput = String(itemText || '')
    if (error?.details?.clipboardMojibake === true || isIrreversibleClipboardMojibake(rawInput)) {
      return null
    }
    const rawText = recoverGbkSignedCharMojibake(rawInput)
    const lines = rawText.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const issueFlags = new Set()
    const runtimeUnknowns = []

    const category = resolveRuntimeItemCategory({ item, model, lines })
    const rawHeaders = lines.filter(line => line.startsWith('{') && line.endsWith('}'))
    const sampleHeaderShape = rawHeaders.length > 0 ? sanitizeRuntimeHeaderShape(rawHeaders[0]) : ''

    const hasRawMarkup = /<(?:rgba?\(|size:|#[0-9a-f]{3,8})/i.test(rawText)
    if (hasRawMarkup) {
      issueFlags.add('raw_markup_leaked')
    }

    if (item?.affixFormatUnsupported === true) {
      issueFlags.add('unsupported_header')
      if (sampleHeaderShape) {
        runtimeUnknowns.push({ category, headerShape: sampleHeaderShape, modPattern: '' })
      }
    }

    const unknownStats = Array.isArray(model?.unknownStats) ? model.unknownStats : []
    const suspiciousUnknownLines = unknownStats
      .map(entry => extractDecoratedUnknownLine(entry?.text))
      .filter(Boolean)
    if (suspiciousUnknownLines.length >= 2 || (suspiciousUnknownLines.length >= 1 && hasRawMarkup)) {
      issueFlags.add('unstripped_decoration')
      for (const matchedLine of suspiciousUnknownLines.slice(0, 8)) {
        const modPattern = sanitizeRuntimeModPattern(matchedLine)
        if (modPattern) {
          runtimeUnknowns.push({ category, headerShape: sampleHeaderShape, modPattern })
        }
      }
    }

    const errorCode = String(error?.code || '')
    const errorMessage = String(error?.message || '')
    const identityError = errorCode === 'INVALID_REQUEST'
      || errorCode === 'IDENTITY_UNRESOLVED'
      || /Unknown item|未匹配.*交易目录|无法用于查价|无法识别/i.test(errorMessage)
    if (identityError && rawText) {
      const separatorIdx = lines.indexOf('--------')
      const headerBlock = separatorIdx > 0 ? lines.slice(0, separatorIdx) : lines.slice(0, 5)
      const hasPoeHeaderStructure = separatorIdx > 0 || headerBlock.some(line => POE_ITEM_HEADER_KEY_RE.test(line))
      const decoratedNameLine = hasPoeHeaderStructure
        ? headerBlock.find(line => (
            !/[:：]/.test(line)
            && (/[【】★☆✿◆●■▲▽※\uE000-\uF8FF]|<(?:rgba?\(|size:|#[0-9a-f]{3,8})/iu.test(line))
          ))
        : null
      if (decoratedNameLine) {
        issueFlags.add('base_name_rewritten')
        const modPattern = sanitizeRuntimeModPattern(decoratedNameLine)
        if (modPattern) {
          runtimeUnknowns.push({ category, headerShape: '', modPattern })
        }
      }
    }

    const orderedFlags = [...issueFlags]
    if (orderedFlags.length === 0) return null

    const samples = {
      colorTags: [],
      headers: [],
      csdMismatches: [],
      baseItems: [],
      runtimeUnknowns: runtimeUnknowns.slice(0, 10),
      graphicsMods: []
    }
    const patchSignatureHash = computePatchSignatureHash({ issueFlags: orderedFlags, samples })
    const issueLabels = describeIssueFlags(orderedFlags)
    const affectedModules = deriveAffectedModules(orderedFlags)
    const hintText = orderedFlags.includes('unsupported_header')
      ? '检测到未适配的词缀格式修改（详细词缀头无法解析），可能导致部分词缀无法参与查价匹配。'
      : orderedFlags.includes('base_name_rewritten')
        ? '检测到物品或底材名称存在未适配修改，可能导致市集目录无法识别。'
        : '检测到词缀存在未适配标记或格式修改，可能导致部分词缀无法参与查价匹配。'

    const result = {
      source: 'runtime_clipboard',
      issueFlags: orderedFlags,
      issueLabels,
      affectedModules,
      patchSignatureHash,
      message: hintText,
      samples
    }

    this._recordRuntimeDetection(result)
    return result
  }

  /**
   * 玩法洗词运行时归因联动：
   * 连续多帧检出正文大量绿色像素被绿血条掩膜抑制且抑制后有效词缀极少/为空。
   */
  reportRuntimeOcrGreenMask({ consecutiveFrames = 0, greenPixels = 0, effectiveAffixCount = 0 } = {}) {
    const issueFlags = ['green_color_mask']
    const samples = {
      colorTags: [],
      headers: [],
      csdMismatches: [],
      baseItems: [],
      runtimeUnknowns: [{
        category: 'MapMechanicCard',
        headerShape: '',
        modPattern: 'green_healthbar_mask_suppressed_affixes'
      }],
      graphicsMods: []
    }
    const patchSignatureHash = computePatchSignatureHash({ issueFlags, samples })
    const message = '连续检测到绿色文字特征被血条过滤屏蔽，可能受词缀颜色修改影响。'

    const result = {
      source: 'runtime_ocr',
      issueFlags,
      issueLabels: describeIssueFlags(issueFlags),
      affectedModules: deriveAffectedModules(issueFlags),
      patchSignatureHash,
      message,
      consecutiveFrames,
      greenPixels,
      effectiveAffixCount,
      samples
    }

    this._recordRuntimeDetection(result)
    return result
  }

  _recordRuntimeDetection(detection) {
    this.runtimeSignal = detection
    const ruleSeq = this.getCurrentRuleSeq()
    const dismissedInfo = this.cacheDoc?.dismissedByServer?.[this.serverId]
    const dismissed = Boolean(
      dismissedInfo?.patchSignatureHash
      && dismissedInfo.patchSignatureHash === detection.patchSignatureHash
    )

    // 若静态检测尚未检出异常，则将运行时线索同步为首页环境提示
    if (this.state.status !== 'attention') {
      this._updateState({
        status: 'attention',
        compatibility: 'runtime_suspected',
        source: detection.source,
        ruleSeq,
        dismissed,
        patchSignatureHash: detection.patchSignatureHash,
        issueFlags: detection.issueFlags,
        issueLabels: detection.issueLabels,
        affectedModules: detection.affectedModules,
        text: detection.message,
        checkedAt: new Date(this.now()).toISOString(),
        fromCache: false,
        runtimeHint: detection.message
      })
    } else if (this.state.runtimeHint !== detection.message) {
      this._updateState({ runtimeHint: detection.message })
    }

    if (this.telemetryReporter) {
      void this.telemetryReporter.enqueue({
        patchSignatureHash: detection.patchSignatureHash,
        serverMode: this.serverId,
        clientKind: this.state.clientKind || 'unknown',
        gameVersion: this.state.gameVersion || '',
        ruleSeq,
        source: detection.source,
        detectedAt: new Date(this.now()).toISOString(),
        issueFlags: detection.issueFlags,
        samples: detection.samples
      })
    }
  }
}
