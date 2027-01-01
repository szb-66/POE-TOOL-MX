/**
 * Purpose: 浮士德商人商店（12×12 异步集市页）背包批量上架主进程服务。
 * 职责：
 * 1. 复用 bag_auto_stash_template.py (--mode scan, scanMode=generic) 扫描原生 12×5 背包并走本地价格库 0ms 批量估价；
 * 2. 支持预览行按需单件查价（复用 PriceCheckService.quoteSingleItemHeadless，不卡死其他行）；
 * 3. 复用 faustus_market_repricing.py (--mode batch-list / worker batch_list) 执行 Ctrl+左键送入商人页 + 剪贴板填价 + 满页安全停机。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnOperationProcess } from '../elevatedAutomation/index.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { resolveSlotHighlightWeightsPath } from '../stashPickup/slotHighlightWeights.js'
import { createEventLineParser, createTailBuffer, stopManagedChild } from '../python/pythonEventProcess.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'
import { createGameActivationError } from '../window/activation.js'
import {
  buildBatchListingPreviewItem,
  computeAutoListingPrice,
  normalizeBatchListingExecutionItems,
  normalizeFaustusBatchListingConfig
} from '../../../shared/faustusBatchListing.js'
import {
  estimateFaustusGridRegion,
  estimateNativeInventoryGrid,
  normalizeGameClientRect,
  normalizeHudRelativeMeta,
  resolveHudRelativeRegion
} from '../../../shared/poeHudGeometry.js'
import { normalizeInventoryRegion } from '../../../shared/inventorySettings.js'
import { pythonAutomationTiming } from '../../../shared/operationDelay.js'
import { resolveEffectiveGameLanguage } from '../../../shared/gameLanguage.js'
import { createFaustusRuntimeLanguage } from './runtimeLanguage.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const OWNER_SCAN = '浮士德批量上架扫描'
const OWNER_LIST = '浮士德批量上架'
const SCAN_REQUIRED_MODULES = Object.freeze(['cv2', 'mss', 'numpy', 'pynput', 'pyperclip'])
const LIST_REQUIRED_MODULES = Object.freeze(['rapidocr', 'onnxruntime', 'cv2', 'mss', 'numpy', 'pynput', 'pyperclip'])

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function safeText(value, size = 200) {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b(?:POESESSID|Cookie|Authorization)\b\s*[:=]?\s*\S*/gi, '[redacted]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s]+/g, '[path]')
    .trim()
    .slice(0, size)
}

function resolveNormalizedInventoryGrid(rawInventory = {}) {
  const inv = rawInventory && typeof rawInventory === 'object' ? rawInventory : {}
  const region = normalizeInventoryRegion(inv.region)
  const legacyConfigured = [inv.startPos?.x, inv.startPos?.y, inv.slotSize?.w, inv.slotSize?.h]
    .every(v => Number.isFinite(Number(v)) && Number(v) > 0)
  if (!region && !legacyConfigured) return null

  const startX = Number.isFinite(Number(inv.startPos?.x)) && (legacyConfigured || !region)
    ? Number(inv.startPos.x)
    : Math.round(region.left + (region.right - region.left) / 24)
  const startY = Number.isFinite(Number(inv.startPos?.y)) && (legacyConfigured || !region)
    ? Number(inv.startPos.y)
    : Math.round(region.top + (region.bottom - region.top) / 10)
  const slotW = Number.isFinite(Number(inv.slotSize?.w)) && Number(inv.slotSize.w) > 0
    ? Number(inv.slotSize.w)
    : Math.round((region.right - region.left) / 12)
  const slotH = Number.isFinite(Number(inv.slotSize?.h)) && Number(inv.slotSize.h) > 0
    ? Number(inv.slotSize.h)
    : Math.round((region.bottom - region.top) / 5)

  return {
    startPos: { x: startX, y: startY },
    slotSize: { w: slotW, h: slotH },
    ...(region ? { region } : {})
  }
}

function normalizeExcludedSlots(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const column = Number(item?.column ?? item?.x)
    const row = Number(item?.row ?? item?.y)
    if (!Number.isInteger(column) || !Number.isInteger(row)) continue
    if (column < 0 || column >= 12 || row < 0 || row >= 5) continue
    const key = `${column}:${row}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ column, row })
  }
  return out
}

export class FaustusBatchListingService {
  constructor({
    manager,
    priceCheckService = null,
    localizationRuntime = null,
    bagScriptPath = null,
    scanProcessFactory = null,
    listProcessFactory = null,
    fileSystem = fs
  } = {}) {
    this.manager = manager
    this.priceCheckService = priceCheckService
    this.localizationRuntime = localizationRuntime
    this.resolveBagScriptPath = bagScriptPath || (() => this.defaultBagScriptPath())
    this.fileSystem = fileSystem
    this.scanProcessFactory = scanProcessFactory || ((options) => spawnOperationProcess({
      operationId: 'bag.auto-stash',
      pythonPath: options.pythonPath,
      scriptPath: options.scriptPath,
      args: options.args || [],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        PYTHONUTF8: '1'
      },
      fallbackSpawn: spawn
    }))
    this.listProcessFactory = listProcessFactory || ((options) => spawnOperationProcess({
      operationId: 'faustus.repricing',
      pythonPath: options.pythonPath,
      scriptPath: options.scriptPath,
      args: options.args || [],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        PYTHONUTF8: '1',
        ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
        ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
      },
      stdin: 'pipe',
      fallbackSpawn: spawn
    }))

    this.scanProcess = null
    this.scanConfigPath = ''
    this.scanStopReason = ''
    this.listProcess = null
    this.listConfigPath = ''
    this.listStopReason = ''
    this.activeLockOwner = ''
    this.foregroundTimer = null
    this.pendingStops = new Set()
    this.lastScanSnapshot = null

    this.status = {
      status: 'idle', // idle | scanning | preparing | listing | shop_full | completed | stopped | failed
      phase: '',
      reasonCode: '',
      errorMessage: '',
      processed: 0,
      total: 0,
      listedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingIds: []
    }
  }

  attachPriceCheckService(service) {
    this.priceCheckService = service || null
  }

  attachLocalizationRuntime(runtime) {
    this.localizationRuntime = runtime || null
  }

  defaultBagScriptPath() {
    const candidates = this.manager?.isPackaged
      ? [path.join(this.manager.resourcesPath || '', 'bag_auto_stash_template.py')]
      : [path.resolve(moduleDir, '../../../src/assets/scripts/bag_auto_stash_template.py')]
    const found = candidates.find(candidate => this.fileSystem.existsSync?.(candidate))
    if (!found) throw new Error('背包扫描脚本不存在')
    return found
  }

  isActive() {
    return Boolean(
      this.scanProcess
      || this.listProcess
      || ['scanning', 'preparing', 'listing'].includes(this.status.status)
    )
  }

  getStatus() {
    return structuredClone(this.status)
  }

  publish(payload) {
    this.manager?.publish?.(payload)
  }

  publishStatus() {
    this.publish({ type: 'batch-list-state', state: this.getStatus() })
    this.manager?.onStatusChange?.()
  }

  acquireLock(owner) {
    const gate = this.manager?.automationLock?.acquire?.(owner) || { success: true }
    if (!gate.success) throw Object.assign(new Error(gate.error || '其他自动化正在运行'), { code: gate.code || 'AUTOMATION_LOCK_BUSY', busy: true })
    this.activeLockOwner = owner
  }

  releaseLock() {
    if (!this.activeLockOwner) return
    const owner = this.activeLockOwner
    this.activeLockOwner = ''
    this.manager?.automationLock?.release?.(owner)
  }

  removeTempFile(filePath) {
    if (!filePath) return
    try { this.fileSystem.rmSync?.(filePath, { force: true }) } catch {}
  }

  async resolveChaosPerDivine(explicitRate = null, league = '') {
    const direct = positiveFinite(explicitRate)
    if (direct) return direct
    const configured = positiveFinite(this.manager?.overlayRuntime?.config?.chaosPerDivine)
    if (configured) return configured
    const targetLeague = String(league || this.priceCheckService?.getStatus?.()?.league || '').trim()
    const fromPriceCheck = positiveFinite(this.priceCheckService?.currentDcRate?.(targetLeague)?.value)
    if (fromPriceCheck) return fromPriceCheck
    if (typeof this.manager?.fetchInternationalDcRate === 'function') {
      try {
        const fetched = await this.manager.fetchInternationalDcRate({ league: targetLeague, force: false })
        const rate = positiveFinite(fetched?.chaosPerDivine)
        if (rate) return rate
      } catch {
        // 离线或无汇率时降级，不阻断扫描
      }
    }
    return 0
  }

  async resolveEffectiveInventoryGrid(explicitInventory = null) {
    const candidates = [
      explicitInventory,
      this.manager?.overlayRuntime?.inventory
    ].filter(Boolean)

    let clientBounds = null
    for (const candidate of candidates) {
      const rel = normalizeHudRelativeMeta(candidate?.region?.relative, { requireSize: true })
      if (rel) {
        clientBounds ||= await this.manager?.resolveGameClientBounds?.()
        const clientRect = normalizeGameClientRect(clientBounds?.clientRect || clientBounds)
        if (clientRect) {
          const resolvedRegion = resolveHudRelativeRegion(candidate.region, clientRect)
          if (resolvedRegion) {
            const resolvedGrid = resolveNormalizedInventoryGrid({
              ...candidate,
              region: { ...candidate.region, ...resolvedRegion }
            })
            if (resolvedGrid) return resolvedGrid
          }
        }
      }
      const grid = resolveNormalizedInventoryGrid(candidate)
      if (grid) return grid
    }

    // 未提前保存背包网格时，按游戏客户区原生 12×5 HUD 几何自动推算
    clientBounds ||= await this.manager?.resolveGameClientBounds?.()
    const clientRect = normalizeGameClientRect(clientBounds?.clientRect || clientBounds)
    if (clientRect) {
      const estimated = estimateNativeInventoryGrid(clientRect)
      if (estimated) {
        return resolveNormalizedInventoryGrid({
          startPos: estimated.startPos,
          slotSize: estimated.slotSize,
          region: estimated.region
        })
      }
    }
    throw Object.assign(new Error('无法定位原生 12×5 背包网格，请先打开游戏或在设置中自动定位背包网格'), {
      code: 'INVENTORY_GRID_INVALID'
    })
  }

  async resolveEffectiveGridCalibration(explicitGrid = null) {
    const candidate = explicitGrid || this.manager?.overlayRuntime?.config?.gridCalibration || null
    const clientBounds = await this.manager?.resolveGameClientBounds?.()
    if (candidate) {
      const resolved = this.manager?.resolveRuntimeGridCalibration?.(candidate, clientBounds) || candidate
      return resolved
    }
    const clientRect = normalizeGameClientRect(clientBounds?.clientRect || clientBounds)
    if (clientRect) {
      const estimated = estimateFaustusGridRegion(clientRect)
      if (estimated) {
        return {
          left: estimated.left,
          top: estimated.top,
          right: estimated.right,
          bottom: estimated.bottom,
          displayId: 'auto',
          scaleFactor: Number(clientBounds?.scaleFactor) > 0 ? Number(clientBounds.scaleFactor) : 1,
          capturedAt: new Date().toISOString(),
          ...(estimated.relative ? { relative: estimated.relative } : {})
        }
      }
    }
    throw Object.assign(new Error('请先在浮士德页面完成 12×12 市集网格校准，或保持游戏窗口可见后重试'), {
      code: 'MISSING_GRID_CALIBRATION'
    })
  }

  resolveExcludedSlots(request = {}) {
    return normalizeExcludedSlots(
      request?.excludedSlots
      ?? request?.inventory?.excludedSlots
      ?? request?.inventory?.layout?.excludedSlots
      ?? this.manager?.overlayRuntime?.excludedSlots
      ?? this.manager?.overlayRuntime?.inventory?.layout?.excludedSlots
      ?? []
    )
  }

  async resolvePythonFor(modules) {
    const result = await this.manager?.python?.resolvePythonRuntimeAsync?.([...modules])
    if (!result?.ready || !result.path) {
      throw new Error('未找到具备完整依赖的 Python 运行时')
    }
    return result.path
  }

  buildPreviewItemsFromScan(rawItems = [], {
    config = null,
    chaosPerDivine = 0,
    excludedSlots = [],
    league = ''
  } = {}) {
    const normalizedConfig = normalizeFaustusBatchListingConfig(config)
    const previewItems = []
    let excludedCount = 0
    for (const scannedItem of Array.isArray(rawItems) ? rawItems : []) {
      const quote = this.priceCheckService?.resolveLocalQuoteForText?.({
        text: scannedItem.rawText || '',
        item: scannedItem,
        league,
        dcRate: chaosPerDivine > 0 ? { value: chaosPerDivine } : null
      }) || null
      const entry = buildBatchListingPreviewItem({
        scannedItem,
        quote,
        config: normalizedConfig,
        chaosPerDivine,
        excludedSlots
      })
      if (!entry) {
        excludedCount += 1
        continue
      }
      previewItems.push(entry)
    }
    const selectedCount = previewItems.filter(item => item.selected).length
    const pendingCount = previewItems.filter(item => item.pricingStatus === 'pending').length
    const highValueCount = previewItems.filter(item => item.isHighValueWarning).length
    return {
      items: previewItems,
      summary: {
        totalScanned: Array.isArray(rawItems) ? rawItems.length : 0,
        listableCount: previewItems.length,
        excludedCount,
        selectedCount,
        pendingCount,
        highValueCount
      }
    }
  }

  async scanBackpackForListing(request = {}) {
    if (this.isActive() || this.manager?.activeRun) {
      throw Object.assign(new Error('浮士德任务正在运行中，请先停止后再扫描背包'), { code: 'FAUSTUS_BUSY' })
    }
    const triggerSource = request?.triggerSource === 'overlay' ? 'overlay' : 'main'
    const normalizedConfig = normalizeFaustusBatchListingConfig(request?.config)
    const excludedSlots = this.resolveExcludedSlots(request)
    const league = String(request?.league || this.priceCheckService?.getStatus?.()?.league || '').trim()

    this.acquireLock(OWNER_SCAN)
    this.scanStopReason = ''
    this.status = {
      status: 'scanning',
      phase: 'scanning',
      reasonCode: '',
      errorMessage: '',
      processed: 0,
      total: 60,
      listedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingIds: []
    }
    this.publishStatus()

    let configPath = ''
    try {
      const [pythonPath, inventoryGrid] = await Promise.all([
        this.resolvePythonFor(SCAN_REQUIRED_MODULES),
        this.resolveEffectiveInventoryGrid(request?.inventory)
      ])
      const scriptPath = this.resolveBagScriptPath()
      await this.localizationRuntime?.ensureDictionaryIfNeeded?.().catch(() => null)
      // 同步预热本地磁盘价格库缓存（纯本地磁盘读取，不发起官网批查）
      await this.priceCheckService?.ensureLocalPriceCacheLoaded?.(league).catch(() => null)

      const activation = await this.manager?.windowActivation?.activateGame?.({ source: 'faustus-batch-scan' })
      if (activation && activation.success === false) {
        throw createGameActivationError(activation, codeOrRes => this.manager?.windowActivation?.gameFailureMessage?.(codeOrRes))
      }

      const weightsPath = resolveSlotHighlightWeightsPath({
        isPackaged: Boolean(this.manager?.isPackaged),
        resourcesPath: this.manager?.resourcesPath
      })
      const frozenConfig = {
        scanMode: 'generic',
        localizationSnapshot: this.localizationRuntime?.snapshot?.() || null,
        inventory: {
          ...inventoryGrid,
          excludedSlots,
          itemFootprints: itemFootprintRegistry.snapshot()
        },
        emptySlotModel: {
          weightsPath,
          threshold: 0.98
        },
        ...pythonAutomationTiming(request?.timing || {})
      }

      configPath = writeTempJsonSync(
        this.manager?.fileWatcher,
        `faustus_batch_scan_${process.pid}_${Date.now()}.json`,
        frozenConfig,
        { fileSystem: this.fileSystem, spaces: 0, missingDirMessage: '浮士德临时目录不可用' }
      )
      this.scanConfigPath = configPath

      const scanResult = await new Promise((resolve, reject) => {
        const child = this.scanProcessFactory({
          pythonPath,
          scriptPath,
          args: ['--mode', 'scan', '--config', configPath],
          configPath
        })
        this.scanProcess = child
        const stderrBuffer = createTailBuffer()
        let terminal = null

        child.stdout?.setEncoding?.('utf8')
        child.stdout?.on?.('data', createEventLineParser((event) => {
          if (event.event === 'inventory-scan-progress') {
            this.status = {
              ...this.status,
              processed: Math.max(0, Number(event.scanned) || 0),
              total: Math.max(1, Number(event.total) || 60)
            }
            this.publish({
              type: 'batch-list-scan-progress',
              scanned: this.status.processed,
              total: this.status.total,
              skippedProtected: Number(event.skippedProtected) || 0,
              skippedModelEmpty: Number(event.skippedModelEmpty) || 0
            })
          } else if (event.event === 'inventory-scan-completed') {
            terminal = { success: true, snapshot: event.snapshot }
          } else if (event.event === 'inventory-scan-stopped' || event.event === 'inventory-scan-error') {
            terminal = {
              success: false,
              code: String(event.code || 'SCAN_FAILED'),
              error: String(event.reason || '背包扫描失败')
            }
          }
        }, () => {}))
        child.stderr?.setEncoding?.('utf8')
        child.stderr?.on?.('data', data => stderrBuffer.append(data))
        child.once?.('error', error => {
          terminal = { success: false, code: 'SCAN_PROCESS_ERROR', error: error.message }
        })
        child.once?.('close', code => {
          if (this.scanProcess === child) this.scanProcess = null
          if (this.scanStopReason) {
            reject(Object.assign(new Error('已停止背包扫描'), { code: 'USER_STOPPED', cancelled: true }))
            return
          }
          if (terminal?.success) {
            resolve(terminal.snapshot)
            return
          }
          const msg = terminal?.error || stderrBuffer.toString().trim().slice(-400) || `背包扫描进程异常退出（${code}）`
          reject(Object.assign(new Error(msg), { code: terminal?.code || 'SCAN_FAILED' }))
        })
      })

      const chaosPerDivine = await this.resolveChaosPerDivine(request?.chaosPerDivine, league)
      const built = this.buildPreviewItemsFromScan(scanResult?.items || [], {
        config: normalizedConfig,
        chaosPerDivine,
        excludedSlots,
        league
      })

      const payload = {
        scanId: String(scanResult?.scanId || `scan-${Date.now()}`),
        scannedAt: String(scanResult?.scannedAt || new Date().toISOString()),
        triggerSource,
        chaosPerDivine,
        league,
        inventory: inventoryGrid,
        excludedSlots,
        items: built.items,
        summary: built.summary,
        issues: Array.isArray(scanResult?.issues) ? scanResult.issues : [],
        scanOptimization: scanResult?.scanOptimization || {}
      }
      this.lastScanSnapshot = payload
      this.status = {
        ...this.status,
        status: 'idle',
        phase: '',
        reasonCode: 'completed',
        errorMessage: '',
        processed: 60,
        total: 60
      }
      this.publishStatus()

      if (triggerSource === 'overlay') {
        this.publish({ type: 'batch-list-preview-ready', payload })
      }
      await this.manager?.windowActivation?.activateMain?.({ source: 'faustus-batch-scan-finish' })
      return payload
    } catch (error) {
      const cancelled = Boolean(error?.cancelled || this.scanStopReason)
      const safeErrorMessage = cancelled ? '' : safeText(error?.message || String(error || '扫描背包失败'), 200)
      this.status = {
        ...this.status,
        status: cancelled ? 'stopped' : 'failed',
        phase: '',
        reasonCode: cancelled ? (this.scanStopReason || 'user') : 'scan_failed',
        errorMessage: safeErrorMessage
      }
      this.publishStatus()
      if (!cancelled && triggerSource === 'overlay') {
        this.publish({
          type: 'batch-list-scan-error',
          error: {
            code: String(error?.code || 'SCAN_FAILED'),
            message: safeErrorMessage || '扫描背包失败'
          }
        })
      }
      if (!cancelled || triggerSource === 'main') {
        await this.manager?.windowActivation?.activateMain?.({ source: 'faustus-batch-scan-error' })
      }
      throw error
    } finally {
      this.scanStopReason = ''
      this.removeTempFile(configPath)
      if (this.scanConfigPath === configPath) this.scanConfigPath = ''
      this.releaseLock()
    }
  }

  async priceCheckSingleItem(request = {}) {
    if (!this.priceCheckService || typeof this.priceCheckService.quoteSingleItemHeadless !== 'function') {
      throw Object.assign(new Error('查价服务尚未就绪，请稍后重试'), { code: 'PRICE_CHECK_UNAVAILABLE' })
    }
    const itemId = String(request?.itemId || '').trim()
    const rawText = String(request?.rawText || '').trim()
    if (!rawText) {
      throw Object.assign(new Error('缺少物品剪贴板文本，请重新扫描背包后再试'), { code: 'MISSING_ITEM_TEXT' })
    }
    const stackSize = Math.max(1, Math.floor(Number(request?.stackSize) || 1))
    const league = String(request?.league || this.priceCheckService?.getStatus?.()?.league || '').trim()
    const config = normalizeFaustusBatchListingConfig(request?.config)

    const preResolvedRate = await this.resolveChaosPerDivine(request?.chaosPerDivine, league)
    const quote = await this.priceCheckService.quoteSingleItemHeadless({
      text: rawText,
      league,
      ...(preResolvedRate > 0 ? { dcRate: preResolvedRate } : {})
    })
    const chaosPerDivine = positiveFinite(quote?.dcRate)
      || preResolvedRate
      || await this.resolveChaosPerDivine(null, league)

    const missingDcRate = Boolean(quote?.missingDcRate)
    const skippedDivineBecauseNoRate = Number(quote?.skippedDivineBecauseNoRate) || 0
    const unitChaos = missingDcRate ? null : positiveFinite(quote?.unitChaos)
    const totalChaos = unitChaos ? Number((unitChaos * stackSize).toFixed(2)) : null
    const totalDivine = totalChaos && chaosPerDivine ? Number((totalChaos / chaosPerDivine).toFixed(2)) : null
    const computed = totalChaos
      ? computeAutoListingPrice({ totalChaos, chaosPerDivine, config })
      : null

    return {
      itemId,
      league: quote?.league || league,
      unitChaos,
      totalChaos,
      totalDivine,
      chaosPerDivine,
      missingDcRate,
      skippedDivineBecauseNoRate,
      suggestedPrice: computed?.price ?? null,
      suggestedCurrency: computed?.currency || 'chaos',
      totalListings: Number(quote?.totalListings) || 0,
      sampleCount: Number(quote?.sampleCount) || 0,
      listings: Array.isArray(quote?.listings) ? quote.listings : [],
      source: 'live_trade',
      sourceLabel: '官方实价'
    }
  }

  startForegroundMonitor() {
    if (this.foregroundTimer) return
    this.foregroundTimer = setInterval(() => {
      const state = this.manager?.foregroundState?.() || {}
      if (this.listProcess && (!state.available || !state.gameForeground)) {
        this.stop('game_not_foreground')
      }
    }, 150)
    this.foregroundTimer.unref?.()
  }

  stopForegroundMonitor() {
    if (this.foregroundTimer) clearInterval(this.foregroundTimer)
    this.foregroundTimer = null
  }

  async startBatchListing(request = {}) {
    if (this.isActive() || this.manager?.activeRun) {
      throw Object.assign(new Error('浮士德任务正在运行中，请先停止当前任务'), { code: 'FAUSTUS_BUSY' })
    }
    const items = normalizeBatchListingExecutionItems(request?.items)
    this.acquireLock(OWNER_LIST)
    this.listStopReason = ''
    this.status = {
      status: 'preparing',
      phase: 'preparing',
      reasonCode: '',
      errorMessage: '',
      processed: 0,
      total: items.length,
      listedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingIds: []
    }
    this.publishStatus()

    let configPath = ''
    try {
      const shouldEnsureReadOnly = this.manager?.server?.id === 'international'
        && !this.manager?.localizationRevisionProvider?.()
        && resolveEffectiveGameLanguage({
          serverId: this.manager.server.id,
          localizationStatus: this.manager?.localizationStatusProvider?.() || null
        }) !== 'en'
      if (shouldEnsureReadOnly) {
        if (typeof this.manager?.ensureLocalization === 'function') {
          await this.manager.ensureLocalization().catch(() => null)
        } else if (typeof this.localizationRuntime?.ensureDictionaryIfNeeded === 'function') {
          await this.localizationRuntime.ensureDictionaryIfNeeded().catch(() => null)
        }
      }

      const [pythonPath, gridCalibration, inventory] = await Promise.all([
        this.resolvePythonFor(LIST_REQUIRED_MODULES),
        this.resolveEffectiveGridCalibration(request?.gridCalibration),
        this.resolveEffectiveInventoryGrid(request?.inventory || this.lastScanSnapshot?.inventory)
      ])
      const scriptPath = this.manager?.resolveScriptPath?.()
      if (!scriptPath) throw new Error('浮士德自动化脚本不存在')

      const activation = await this.manager?.windowActivation?.activateGame?.({ source: 'faustus-batch-list-start' })
      if (activation && activation.success === false) {
        throw createGameActivationError(activation, codeOrRes => this.manager?.windowActivation?.gameFailureMessage?.(codeOrRes))
      }

      const footprints = itemFootprintRegistry.snapshot()
      const revision = this.manager?.server?.id === 'international'
        ? (this.manager?.localizationRevisionProvider?.() || '')
        : ''
      const pythonRules = this.manager?.analysisRules?.getPythonRulesSnapshot?.() || null
      const runtimeLanguage = createFaustusRuntimeLanguage({
        server: this.manager?.server,
        revision,
        entries: revision ? (this.manager?.localizationProvider?.() || []) : [],
        footprints,
        pythonRules
      })

      const runConfig = {
        gridCalibration,
        inventory,
        items,
        runtime_language: runtimeLanguage,
        popupTimeoutSeconds: 1.4
      }
      configPath = writeTempJsonSync(
        this.manager?.fileWatcher,
        `faustus_batch_list_${process.pid}_${Date.now()}.json`,
        runConfig,
        { fileSystem: this.fileSystem, spaces: 0, missingDirMessage: '浮士德临时目录不可用' }
      )
      this.listConfigPath = configPath

      const child = this.listProcessFactory({
        pythonPath,
        scriptPath,
        args: ['--mode', 'batch-list', '--config', configPath],
        configPath
      })
      this.listProcess = child
      this.status = {
        ...this.status,
        status: 'listing',
        phase: 'listing'
      }
      this.publishStatus()

      let finished = false
      const finalize = (nextStatus, reasonCode, extra = {}) => {
        if (finished) return
        finished = true
        this.stopForegroundMonitor()
        if (this.listProcess === child) this.listProcess = null
        this.removeTempFile(configPath)
        if (this.listConfigPath === configPath) this.listConfigPath = ''
        this.releaseLock()
        this.status = {
          ...this.status,
          ...extra,
          status: nextStatus,
          phase: '',
          reasonCode
        }
        if (nextStatus === 'failed') {
          try {
            void this.manager?.errorDiagnostics?.recordRuntimeError?.({
              moduleKey: 'faustus',
              errorCode: reasonCode || 'SCRIPT_ERROR',
              message: extra?.errorMessage || reasonCode || '浮士德批量上架脚本异常停机',
              stage: 'batch_listing_script'
            })
          } catch { /* ignore telemetry failure */ }
        }
        this.publishStatus()
        void this.manager?.windowActivation?.activateMain?.({ source: 'faustus-batch-list-finish' })
      }

      child.stdout?.setEncoding?.('utf8')
      child.stdout?.on?.('data', createEventLineParser((event) => {
        if (this.listProcess !== child || finished) return
        if (event.event === 'stage') {
          this.status = { ...this.status, phase: String(event.stage || 'listing') }
          this.publishStatus()
          return
        }
        if (event.event === 'batch-list-progress') {
          this.startForegroundMonitor()
          this.status = {
            ...this.status,
            processed: Math.max(0, Number(event.processed) || 0),
            total: Math.max(1, Number(event.total) || items.length),
            listedCount: Math.max(0, Number(event.listedCount) || 0),
            skippedCount: Math.max(0, Number(event.skippedCount) || 0),
            failedCount: Math.max(0, Number(event.failedCount) || 0)
          }
          this.publishStatus()
          return
        }
        if (event.event === 'batch-list-item') {
          this.publish({
            type: 'batch-list-item',
            item: {
              id: String(event.id || ''),
              itemName: safeText(event.itemName, 60),
              slot: event.slot || null,
              price: Number(event.price) || null,
              currency: event.currency === 'divine' ? 'divine' : 'chaos',
              status: String(event.status || ''),
              reasonCode: String(event.reasonCode || '')
            }
          })
          return
        }
        if (event.event === 'batch-list-shop-full') {
          const remainingIds = Array.isArray(event.remainingIds) ? event.remainingIds.map(String) : []
          this.publish({
            type: 'batch-list-shop-full',
            reasonCode: 'shop_full',
            remainingIds,
            listedCount: Number(event.listedCount) || 0,
            skippedCount: Number(event.skippedCount) || 0
          })
          finalize('shop_full', 'shop_full', {
            processed: Number(event.processed) || this.status.processed,
            listedCount: Number(event.listedCount) || this.status.listedCount,
            skippedCount: Number(event.skippedCount) || this.status.skippedCount,
            failedCount: Number(event.failedCount) || this.status.failedCount,
            remainingIds
          })
          return
        }
        if (event.event === 'batch-list-completed') {
          finalize('completed', 'completed', {
            processed: Number(event.processed) || items.length,
            listedCount: Number(event.listedCount) || this.status.listedCount,
            skippedCount: Number(event.skippedCount) || this.status.skippedCount,
            failedCount: Number(event.failedCount) || this.status.failedCount,
            remainingIds: []
          })
          return
        }
        if (event.event === 'aborted') {
          finalize('stopped', String(event.reasonCode || 'aborted'))
          return
        }
        if (event.event === 'error') {
          finalize('failed', String(event.reasonCode || 'script_error'), {
            ...(event.reason ? { errorMessage: safeText(event.reason, 200) } : {})
          })
        }
      }, () => {}))

      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on?.('data', data => {
        const line = safeText(data, 300)
        if (line) console.error('[浮士德批量上架]', line)
      })
      child.once?.('error', () => {
        if (!finished) finalize('failed', 'process_error')
      })
      child.once?.('close', code => {
        if (finished) return
        if (this.listStopReason) {
          finalize('stopped', this.listStopReason)
        } else {
          finalize(code === 0 ? 'completed' : 'failed', code === 0 ? 'completed' : 'process_exited')
        }
      })

      return this.getStatus()
    } catch (error) {
      this.stopForegroundMonitor()
      this.removeTempFile(configPath)
      if (this.listConfigPath === configPath) this.listConfigPath = ''
      this.releaseLock()
      this.status = {
        ...this.status,
        status: 'failed',
        phase: '',
        reasonCode: 'start_failed',
        errorMessage: safeText(error?.message || String(error || '启动批量上架失败'), 200)
      }
      this.publishStatus()
      throw error
    }
  }

  stop(reason = 'user') {
    const safeReason = String(reason || 'user')
    const wasActive = this.isActive()
    this.stopForegroundMonitor()

    if (this.scanProcess) {
      this.scanStopReason = safeReason
      const p = this.scanProcess
      this.scanProcess = null
      const stopPromise = stopManagedChild(p, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true })
      this.pendingStops.add(stopPromise)
      stopPromise.finally(() => this.pendingStops.delete(stopPromise))
    }

    if (this.listProcess) {
      this.listStopReason = safeReason
      const p = this.listProcess
      this.listProcess = null
      const stopPromise = stopManagedChild(p, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true })
      this.pendingStops.add(stopPromise)
      stopPromise.finally(() => this.pendingStops.delete(stopPromise))
    }

    this.removeTempFile(this.scanConfigPath)
    this.scanConfigPath = ''
    this.removeTempFile(this.listConfigPath)
    this.listConfigPath = ''
    this.releaseLock()

    if (wasActive) {
      this.status = {
        ...this.status,
        status: 'stopped',
        phase: '',
        reasonCode: safeReason,
        errorMessage: ''
      }
      this.publishStatus()
    }
    return this.getStatus()
  }

  async cleanup() {
    this.stop('application_exit')
    if (this.pendingStops.size > 0) {
      await Promise.allSettled([...this.pendingStops])
    }
  }
}
