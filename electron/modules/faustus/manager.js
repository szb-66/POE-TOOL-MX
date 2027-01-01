import { spawn } from 'node:child_process'
import { spawnOperationProcess } from '../elevatedAutomation/index.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFaustusRunSnapshot } from '../../../shared/faustusConfig.js'
import {
  normalizeFaustusOverlaySettings,
  validateFaustusOverlayDetection,
  validateFaustusOverlayRunReadiness
} from '../../../shared/faustusOverlayConfig.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { FAUSTUS_STAGE_LABELS } from '../../../shared/faustusStages.js'
import { getServer } from '../../../shared/serverMode.js'
import { resolveEffectiveGameLanguage } from '../../../shared/gameLanguage.js'
import { resolveSlotHighlightWeightsPath } from '../stashPickup/slotHighlightWeights.js'
import { createFaustusRuntimeLanguage } from './runtimeLanguage.js'
import { FaustusBatchListingService } from './batchListingService.js'
import { createEventLineParser, stopManagedChild } from '../python/pythonEventProcess.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'
import { createGameActivationError } from '../window/activation.js'
import {
  normalizeGameClientRect,
  normalizeHudRelativeMeta,
  resolveHudRelativeRegion
} from '../../../shared/poeHudGeometry.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))

const OWNER = '浮士德市集改价'
const DEFAULT_WORKER_IDLE_TIMEOUT_MS = 60 * 1000
const REQUIRED_MODULES = Object.freeze(['rapidocr', 'onnxruntime', 'cv2', 'mss', 'numpy', 'pynput', 'pyperclip'])
const CURRENCIES = new Set(['chaos', 'divine'])
const REASON_CODES = new Set([
  'repriced', 'withdrawn', 'withdraw_inventory_full', 'withdraw_type_unmatched', 'completed', 'aborted', 'user', 'shortcut', 'application_exit',
  'start_failed', 'process_error', 'process_exited', 'script_error', 'stopped',
  'game_not_foreground', 'game_activation_failed', 'input_privilege_mismatch', 'page_anchor_missing', 'grid_invalid', 'grid_aspect_invalid',
  'grid_structure_invalid', 'occupancy_model_unavailable',
  'occupancy_model_validation_failed', 'occupancy_grid_capture_failed', 'occupancy_model_inference_failed',
  'item_footprint_unknown', 'item_footprint_ambiguous', 'price_window_unknown',
  'price_window_anchor_missing', 'price_window_close_failed', 'item_clipboard_invalid',
  'price_clipboard_invalid', 'price_verify_mismatch', 'currency_ocr_uncertain', 'currency_option_uncertain',
  'currency_unsupported', 'submit_anchor_missing', 'invalid_ratio', 'invalid_bands',
  'invalid_band', 'invalid_discount', 'invalid_retain_percent', 'invalid_currency', 'overlapping_bands',
  'duplicate_band_start', 'invalid_withdraw', 'invalid_withdraw_item_types', 'invalid_max_price',
  'no_matching_band', 'result_below_one', 'not_lower',
  'submit_warning', 'submit_abnormal'
])

function terminate(child, pendingStops = null) {
  if (!child || child.exitCode !== null || child.signalCode !== null || child.killed) {
    return Promise.resolve(true)
  }
  const promise = stopManagedChild(child, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true })
  if (pendingStops) {
    pendingStops.add(promise)
    promise.finally(() => pendingStops.delete(promise))
  }
  return promise
}

function finiteInteger(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function shortText(value, size = 80) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, size)
}

function safeText(value, size = 80) {
  return shortText(value, 500)
    .replace(/\b(?:POESESSID|Cookie|Authorization)\b\s*[:=]?\s*\S*/gi, '[redacted]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s]+/g, '[path]')
    .slice(0, size)
}

function reasonCode(value, fallback = 'unknown') {
  const code = shortText(value, 64)
  return REASON_CODES.has(code) ? code : fallback
}

export function sanitizeFaustusItemEvent(event = {}) {
  const oldCurrency = CURRENCIES.has(event.oldCurrency) ? event.oldCurrency : ''
  const newCurrency = CURRENCIES.has(event.newCurrency) ? event.newCurrency : ''
  return {
    itemName: safeText(event.itemName, 60),
    grid: safeText(event.grid, 20),
    oldPrice: finiteInteger(event.oldPrice),
    oldCurrency,
    newPrice: finiteInteger(event.newPrice),
    newCurrency,
    reasonCode: reasonCode(event.reasonCode)
  }
}

export function resolveFaustusBuiltinInfoTemplatePath({ isPackaged = false, resourcesPath = process.resourcesPath } = {}) {
  const candidates = isPackaged
    ? [
        path.join(resourcesPath || '', 'faustus-merchant-info-template.png'),
        path.join(resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'images', 'faustus-merchant-info-template.png')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/images/faustus-merchant-info-template.png')
      ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

export function resolveFaustusBuiltinLogTemplatePath({ isPackaged = false, resourcesPath = process.resourcesPath } = {}) {
  const candidates = isPackaged
    ? [
        path.join(resourcesPath || '', 'faustus-merchant-log-template.png'),
        path.join(resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'images', 'faustus-merchant-log-template.png')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/images/faustus-merchant-log-template.png')
      ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

export class FaustusManager {
  constructor({
    python, fileWatcher, getMainWindow, windowActivation, loadingFeedback, foregroundState, subscribeForeground, automationLock,
    processFactory, scriptPath, fileSystem = fs, isPackaged = false, resourcesPath = process.resourcesPath,
    feedbackOverlay = null, resolveDisplayBounds = null, server = getServer(),
    localizationProvider = () => [], localizationRevisionProvider = () => '', localizationStatusProvider = null, ensureLocalization = null,
    workerIdleTimeoutMs = DEFAULT_WORKER_IDLE_TIMEOUT_MS, dcRateService = null,
    analysisRules = null, interfaceDetection = null, onStatusChange = null,
    errorDiagnostics = null,
    getGameClientBounds = null,
    priceCheckService = null, localizationRuntime = null, bagScriptPath = null,
    batchScanProcessFactory = null, batchListProcessFactory = null
  } = {}) {
    this.python = python
    this.fileWatcher = fileWatcher
    this.getMainWindow = getMainWindow
    this.windowActivation = windowActivation
    this.loadingFeedback = loadingFeedback
    this.foregroundState = foregroundState || (() => ({ available: false, gameForeground: false }))
    this.automationLock = automationLock
    this.fileSystem = fileSystem
    this.isPackaged = isPackaged
    this.resourcesPath = resourcesPath
    this.feedbackOverlay = feedbackOverlay
    this.resolveDisplayBounds = resolveDisplayBounds
    this.server = getServer(server.id)
    this.localizationProvider = localizationProvider
    this.localizationRevisionProvider = localizationRevisionProvider
    this.localizationStatusProvider = typeof localizationStatusProvider === 'function' ? localizationStatusProvider : null
    this.ensureLocalization = typeof ensureLocalization === 'function' ? ensureLocalization : null
    this.workerIdleTimeoutMs = Number.isFinite(Number(workerIdleTimeoutMs)) && Number(workerIdleTimeoutMs) >= 0
      ? Number(workerIdleTimeoutMs)
      : DEFAULT_WORKER_IDLE_TIMEOUT_MS
    this.dcRateService = dcRateService
    this.analysisRules = analysisRules
    this.interfaceDetection = interfaceDetection
    this.errorDiagnostics = errorDiagnostics
    this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : null
    this.getGameClientBounds = typeof getGameClientBounds === 'function' ? getGameClientBounds : null
    this.overlayRuntime = {
      ...normalizeFaustusOverlaySettings(),
      templates: {},
      matchThreshold: 0.8,
      config: null,
      inventory: null,
      excludedSlots: [],
      batchListingConfig: null
    }
    this.lastTriggerSource = 'main'
    this.feedbackSessionId = null
    this.preparationToken = null
    this.startAttempt = null
    this.resolveScriptPath = scriptPath || (() => this.defaultScriptPath())
    this.processFactory = processFactory || (options => spawnOperationProcess({
      operationId: 'faustus.repricing',
      pythonPath: options.pythonPath,
      scriptPath: options.scriptPath,
      args: options.args || [],
      env: {
        ...process.env,
        FAUSTUS_TIMING: this.isPackaged ? '0' : process.env.FAUSTUS_TIMING,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        PYTHONUTF8: '1',
        ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
        ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
      },
      stdin: 'pipe',
      ...(options.mode === 'worker' ? { resident: true } : {}),
      fallbackSpawn: spawn
    }))
    this.child = null
    this.worker = null
    this.pendingStops = new Set()
    this.workerReady = false
    this.workerIdleTimer = null
    this.pendingWorkerConfigPath = ''
    this.activeRun = false
    this.lockHeld = false
    this.configPath = ''
    this.status = { status: 'idle', reasonCode: '', processed: 0, total: 0 }
    this.disposeForeground = subscribeForeground
      ? subscribeForeground(state => this.handleForegroundState(state))
      : null
    this.foregroundTimer = null
    this.batchListing = new FaustusBatchListingService({
      manager: this,
      priceCheckService,
      localizationRuntime,
      bagScriptPath,
      scanProcessFactory: batchScanProcessFactory,
      listProcessFactory: batchListProcessFactory,
      fileSystem: this.fileSystem
    })
  }

  attachPriceCheckService(service) {
    this.batchListing?.attachPriceCheckService?.(service)
  }

  attachLocalizationRuntime(runtime) {
    this.batchListing?.attachLocalizationRuntime?.(runtime)
  }

  isAnyTaskActive() {
    return Boolean(
      this.activeRun
      || ['preparing', 'running', 'stopping'].includes(this.status.status)
      || this.batchListing?.isActive?.()
    )
  }

  getBatchListingStatus() {
    return this.batchListing.getStatus()
  }

  async scanBackpackForListing(request = {}) {
    return this.batchListing.scanBackpackForListing(request)
  }

  stopBatchListingScan(reason = 'user') {
    return this.batchListing.stop(reason)
  }

  async priceCheckBatchItem(request = {}) {
    return this.batchListing.priceCheckSingleItem(request)
  }

  async startBatchListing(request = {}) {
    return this.batchListing.startBatchListing(request)
  }

  stopBatchListing(reason = 'user') {
    return this.batchListing.stop(reason)
  }

  async startBatchListingScanFromOverlay() {
    return this.batchListing.scanBackpackForListing({
      triggerSource: 'overlay',
      config: this.overlayRuntime?.batchListingConfig || undefined,
      inventory: this.overlayRuntime?.inventory || undefined,
      excludedSlots: this.overlayRuntime?.excludedSlots || undefined,
      chaosPerDivine: this.overlayRuntime?.config?.chaosPerDivine || undefined
    })
  }

  defaultScriptPath() {
    const candidates = this.isPackaged
      ? [path.join(this.resourcesPath || '', 'faustus_market_repricing.py')]
      : [path.resolve(moduleDir, '../../../src/assets/scripts/faustus_market_repricing.py')]
    const found = candidates.find(candidate => this.fileSystem.existsSync?.(candidate))
    if (!found) throw new Error('浮士德改价固定脚本不存在')
    return found
  }

  builtinInfoTemplatePath() {
    return resolveFaustusBuiltinInfoTemplatePath({
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath
    })
  }

  builtinLogTemplatePath() {
    return resolveFaustusBuiltinLogTemplatePath({
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath
    })
  }

  setOverlayRuntime(runtime = {}) {
    const incoming = runtime && typeof runtime === 'object' ? runtime : {}
    const normalizedSettings = normalizeFaustusOverlaySettings({
      ...this.overlayRuntime,
      ...incoming
    })
    this.overlayRuntime = {
      ...this.overlayRuntime,
      ...(Object.hasOwn(incoming, 'templates') ? { templates: structuredClone(incoming.templates || {}) } : {}),
      ...(Object.hasOwn(incoming, 'matchThreshold') ? { matchThreshold: Number(incoming.matchThreshold ?? 0.8) } : {}),
      ...(Object.hasOwn(incoming, 'config') ? { config: incoming.config ? structuredClone(incoming.config) : null } : {}),
      ...(Object.hasOwn(incoming, 'inventory') ? { inventory: incoming.inventory ? structuredClone(incoming.inventory) : null } : {}),
      ...(Object.hasOwn(incoming, 'excludedSlots') ? { excludedSlots: Array.isArray(incoming.excludedSlots) ? structuredClone(incoming.excludedSlots) : [] } : {}),
      ...(Object.hasOwn(incoming, 'batchListingConfig') ? { batchListingConfig: incoming.batchListingConfig ? structuredClone(incoming.batchListingConfig) : null } : {}),
      ...normalizedSettings
    }
    this.onStatusChange?.()
    return this.getStatus()
  }

  getOverlayDetectionAvailability(runtime = this.overlayRuntime) {
    return validateFaustusOverlayDetection({
      overlaySettings: runtime,
      templates: runtime?.templates || {}
    })
  }

  getOverlayStartReadiness(runtime = this.overlayRuntime) {
    return validateFaustusOverlayRunReadiness(runtime?.config || null)
  }

  buildDetectionConfig(candidate = this.overlayRuntime) {
    const templates = candidate?.templates || {}
    const useBuiltin = candidate?.detectionMode !== 'custom'
    return {
      active_targets: ['faustus'],
      templates: {
        faustus_use_builtin: useBuiltin,
        faustus_info_builtin_template: this.builtinInfoTemplatePath(),
        faustus_log_builtin_template: this.builtinLogTemplatePath(),
        faustus_merchant_title: useBuiltin ? '' : String(templates.faustusMerchantTitle || ''),
        faustus_merchant_region: useBuiltin ? {} : (templates.faustusMerchantRegion || {}),
        ...(!useBuiltin && templates.faustusMerchantCapture?.gameBounds
          ? { faustus_merchant_capture_game_bounds: templates.faustusMerchantCapture.gameBounds }
          : {})
      },
      match_threshold: Number(candidate?.matchThreshold ?? 0.8)
    }
  }

  async startFromOverlay() {
    const readiness = this.getOverlayStartReadiness()
    if (!readiness.ready) {
      throw Object.assign(new Error(readiness.reason), {
        code: readiness.failureCode || 'FAUSTUS_CONFIG_NOT_READY',
        failureCode: readiness.failureCode || '',
        configurationIssueId: readiness.configurationIssueId || ''
      })
    }
    return this.start({
      config: this.overlayRuntime.config,
      triggerSource: 'overlay'
    })
  }

  occupancyModelPaths() {
    return {
      weightsPath: resolveSlotHighlightWeightsPath({
        isPackaged: this.isPackaged,
        resourcesPath: this.resourcesPath
      })
    }
  }

  internalRuntimeConfig(config) {
    const occupancyModel = this.occupancyModelPaths()
    if (!this.fileSystem.existsSync?.(occupancyModel.weightsPath)) {
      throw new Error('通用格子模型文件不完整，无法开始浮士德扫描')
    }
    const footprints = itemFootprintRegistry.snapshot()
    const revision = this.server.id === 'international' ? this.localizationRevisionProvider() : ''
    const pythonRules = this.analysisRules?.getPythonRulesSnapshot?.() || null
    const language = createFaustusRuntimeLanguage({
      server: this.server,
      revision,
      entries: revision ? this.localizationProvider() : [],
      footprints,
      pythonRules
    })
    return {
      ...config,
      runtime_language: language,
      weights_path: occupancyModel.weightsPath,
      item_footprints: footprints
    }
  }

  async pythonPath() {
    const result = await this.python?.resolvePythonRuntimeAsync?.([...REQUIRED_MODULES])
    const found = result?.ready && result.path
    if (!found) throw new Error('未找到具备 OCR 与输入依赖的 Python 运行时')
    return found
  }

  assertGridCalibration(value) {
    const [left, top, right, bottom] = ['left', 'top', 'right', 'bottom'].map(key => Number(value?.[key]))
    if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) throw new Error('缺少有效的浮士德市集网格校准')
    if (!String(value?.displayId || '')) throw new Error('浮士德网格校准缺少显示器信息')
    if (!Number.isFinite(Number(value?.scaleFactor)) || Number(value.scaleFactor) <= 0) throw new Error('浮士德网格校准的 DPI 信息无效')
  }

  assertForeground() {
    const state = this.foregroundState?.() || {}
    if (!state.available) throw new Error('游戏前台检测不可用')
    if (!state.gameForeground) throw new Error('游戏不在前台')
  }

  async resolveGameClientBounds() {
    if (this.getGameClientBounds) {
      try {
        const result = await this.getGameClientBounds()
        if (result?.success && result.clientRect) {
          const clientRect = normalizeGameClientRect(result.clientRect)
          if (clientRect) {
            return {
              clientRect,
              scaleFactor: Number(result.scaleFactor) > 0 ? Number(result.scaleFactor) : 0
            }
          }
        }
      } catch {
        // 实时探测失败时尝试回退界面检测快照
      }
    }
    const fallbackRect = normalizeGameClientRect(this.interfaceDetection?.getState?.()?.gameBounds)
    if (fallbackRect) {
      return { clientRect: fallbackRect, scaleFactor: 0 }
    }
    return null
  }

  resolveRuntimeGridCalibration(gridCalibration, clientBounds = null) {
    if (!gridCalibration || typeof gridCalibration !== 'object') return gridCalibration
    const rel = normalizeHudRelativeMeta(gridCalibration.relative, { requireSize: true })
    const clientRect = normalizeGameClientRect(clientBounds?.clientRect || clientBounds)
    if (!rel || !clientRect) return gridCalibration
    const resolved = resolveHudRelativeRegion(gridCalibration, clientRect)
    if (!resolved || resolved.source !== 'relative') return gridCalibration
    const liveScaleFactor = Number(clientBounds?.scaleFactor)
    return {
      ...gridCalibration,
      left: resolved.left,
      top: resolved.top,
      right: resolved.right,
      bottom: resolved.bottom,
      scaleFactor: Number.isFinite(liveScaleFactor) && liveScaleFactor > 0
        ? liveScaleFactor
        : gridCalibration.scaleFactor
    }
  }

  async ensureStaticReady(config) {
    this.assertGridCalibration(config?.gridCalibration)
    const pythonPath = await this.pythonPath()
    const scriptPath = this.resolveScriptPath()
    return { pythonPath, scriptPath }
  }

  writeConfig(config) {
    const configPath = writeTempJsonSync(
      this.fileWatcher,
      `faustus_repricing_${process.pid}.json`,
      config,
      {
        fileSystem: this.fileSystem,
        spaces: 0,
        missingDirMessage: '浮士德临时目录不可用'
      }
    )
    this.configPath = configPath
    return configPath
  }

  spawnMode(mode, config, onEvent, runtime) {
    const configPath = this.writeConfig(config)
    const args = mode === 'worker' ? ['--mode', 'worker'] : ['--mode', mode, '--config', configPath]
    const child = this.processFactory({ ...runtime, args, mode, configPath })
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on?.('data', createEventLineParser(
      onEvent,
      line => { if (line) console.log('[浮士德改价]', line) },
      { onInvalidEvent: () => {} }
    ))
    child.stderr?.on?.('data', data => {
      const line = safeText(data, 300)
      if (line) console.error('[浮士德改价]', line)
    })
    return { child, configPath }
  }

  hasAliveIdleWorker() {
    const worker = this.worker
    return Boolean(
      worker && this.workerReady && !this.activeRun
      && worker.exitCode === null && worker.signalCode === null && !worker.killed
      && typeof worker.stdin?.write === 'function'
    )
  }

  clearWorkerIdleTimer() {
    if (this.workerIdleTimer) clearTimeout(this.workerIdleTimer)
    this.workerIdleTimer = null
  }

  scheduleWorkerIdleShutdown() {
    this.clearWorkerIdleTimer()
    if (!this.worker || this.activeRun) return
    if (this.workerIdleTimeoutMs <= 0) {
      this.disposeWorker(true)
      return
    }
    this.workerIdleTimer = setTimeout(() => {
      this.workerIdleTimer = null
      if (!this.activeRun) this.disposeWorker(true)
    }, this.workerIdleTimeoutMs)
    this.workerIdleTimer.unref?.()
  }

  disposeWorker(graceful = false) {
    this.clearWorkerIdleTimer()
    const worker = this.worker
    this.worker = null
    this.workerReady = false
    this.pendingWorkerConfigPath = ''
    if (!worker) return
    if (graceful && typeof worker.stdin?.write === 'function' && worker.exitCode === null && worker.signalCode === null && !worker.killed) {
      try {
        worker.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n')
        worker.stdin.end?.()
      } catch {}
    }
    return terminate(worker, this.pendingStops)
  }

  sendWorkerRun(worker, configPath) {
    try {
      worker.stdin.write(JSON.stringify({ cmd: 'run', configPath }) + '\n')
    } catch (error) {
      this.fail('process_error', error?.message || '无法向浮士德常驻进程发送任务')
    }
  }

  async fetchInternationalDcRate(options = {}) {
    if (!this.dcRateService) {
      throw Object.assign(new Error('自动获取神圣石比例服务未初始化'), { code: 'SERVER_FEATURE_UNAVAILABLE' })
    }
    return this.dcRateService.fetchRate(options)
  }

  acquireLock() {
    const gate = this.automationLock?.acquire(OWNER) || { success: true }
    if (!gate.success) throw Object.assign(new Error(gate.error || '其他自动化正在运行'), { code: gate.code || 'AUTOMATION_LOCK_BUSY', busy: true })
    this.lockHeld = true
  }

  releaseLock() {
    if (!this.lockHeld) return
    this.lockHeld = false
    this.automationLock?.release(OWNER)
  }

  beginFeedback(gridCalibration, label, onVisible) {
    try {
      const displayBounds = this.resolveDisplayBounds?.(gridCalibration)
      if (!displayBounds) return null
      this.feedbackSessionId = this.feedbackOverlay?.showRunning?.({
        scope: 'faustus', displayBounds, stage: 'starting', current: 0, total: 0,
        label, detail: '改价正在游戏内执行，请勿操作鼠标和键盘'
      }, { onVisible }) || null
    } catch {
      this.feedbackSessionId = null
    }
    return this.feedbackSessionId
  }

  handleFeedbackEvent(event = {}) {
    if (!this.feedbackSessionId) return
    if (event.event === 'scan-plan') {
      this.feedbackOverlay?.updateProgress?.(this.feedbackSessionId, {
        stage: 'grid', current: 0, total: Math.max(0, Number(event.total) || 0),
        label: `已排除 ${Math.max(0, Number(event.skippedEmpty) || 0)} 个空格，准备扫描物品格`
      })
    }
  }

  hideFeedback() {
    if (this.feedbackSessionId) this.feedbackOverlay?.hide?.(this.feedbackSessionId)
    this.feedbackSessionId = null
  }

  finishPreparation({ handoff = false } = {}) {
    const token = this.preparationToken
    this.preparationToken = null
    if (!token) return false
    if (handoff && this.loadingFeedback?.handoff) return this.loadingFeedback.handoff(token)
    return this.loadingFeedback?.finish(token) || false
  }

  async start(request) {
    if (this.startAttempt || this.status.status === 'running' || this.activeRun) throw new Error('浮士德市集改价正在运行')
    const shouldEnsureReadOnly = this.server.id === 'international'
      && !this.localizationRevisionProvider()
      && Boolean(this.ensureLocalization)
      && resolveEffectiveGameLanguage({
        serverId: this.server.id,
        localizationStatus: this.localizationStatusProvider?.() || null
      }) !== 'en'
    if (shouldEnsureReadOnly) {
      await this.ensureLocalization().catch(() => null)
    }
    const config = this.internalRuntimeConfig(createFaustusRunSnapshot(request?.config))
    this.assertGridCalibration(config?.gridCalibration)
    this.acquireLock()
    const attempt = {}
    this.startAttempt = attempt
    this.lastTriggerSource = request?.triggerSource === 'overlay' ? 'overlay' : 'main'
    this.status = { status: 'preparing', stage: 'preparing', reasonCode: '', processed: 0, total: 0 }
    try {
      this.preparationToken = this.loadingFeedback?.begin('faustus.start', { owner: OWNER }) || null
      this.publishState()
      const started = performance.now()
      const runtime = await this.ensureStaticReady(config)
      if (this.startAttempt !== attempt) return this.getStatus()
      this.traceTiming('runtime_ready', started)
      this.setStage('activating')
      const activation = await this.windowActivation?.activateGame({ source: 'faustus-start' })
      if (this.startAttempt !== attempt) return this.getStatus()
      if (!activation?.success) throw createGameActivationError(activation, codeOrRes => this.windowActivation?.gameFailureMessage?.(codeOrRes))
      let effectiveConfig = config
      if (normalizeHudRelativeMeta(config?.gridCalibration?.relative, { requireSize: true })) {
        const clientBounds = await this.resolveGameClientBounds()
        if (this.startAttempt !== attempt) return this.getStatus()
        const resolvedGrid = this.resolveRuntimeGridCalibration(config.gridCalibration, clientBounds)
        if (resolvedGrid && resolvedGrid !== config.gridCalibration) {
          effectiveConfig = { ...config, gridCalibration: resolvedGrid }
        }
      }
      const reuseWorker = this.hasAliveIdleWorker()
      this.status = { ...this.status, status: 'running', stage: reuseWorker ? 'preflight' : 'loading' }
      this.setStage(reuseWorker ? 'preflight' : 'loading')
      this.beginFeedback(
        effectiveConfig.gridCalibration,
        reuseWorker ? '正在检查市集页面和网格' : '正在加载浮士德市集识别组件',
        () => {
          if (this.startAttempt === attempt) {
            this.traceTiming('startup_feedback_visible', started)
            this.finishPreparation({ handoff: true })
          }
        }
      )
      this.activeRun = true
      if (reuseWorker) {
        this.clearWorkerIdleTimer()
        const configPath = this.writeConfig(effectiveConfig)
        this.child = this.worker
        this.sendWorkerRun(this.worker, configPath)
      } else {
        this.disposeWorker(false)
        const mode = this.workerIdleTimeoutMs > 0 ? 'worker' : 'run'
        const { child, configPath } = this.spawnMode(mode, effectiveConfig, event => this.handleEvent(child, event), runtime)
        this.child = child
        const supportsWorker = mode === 'worker' && typeof child.stdin?.write === 'function'
        if (supportsWorker) {
          this.worker = child
          this.workerReady = false
          this.pendingWorkerConfigPath = configPath
        }
        child.once?.('error', error => {
          if (this.worker === child) this.worker = null
          if (this.child === child && this.activeRun) this.fail('process_error', error.message)
        })
        child.once?.('close', code => {
          if (this.worker === child) {
            this.clearWorkerIdleTimer()
            this.worker = null
            this.workerReady = false
            this.pendingWorkerConfigPath = ''
          }
          if (this.child !== child) return
          this.child = null
          if (this.activeRun && this.status.status === 'running') this.fail('process_exited', `改价进程异常退出（${code}）`)
        })
      }
      this.publishState()
      return this.getStatus()
    } catch (error) {
      if (this.startAttempt !== attempt) return this.getStatus()
      this.startAttempt = null
      this.activeRun = false
      this.finishPreparation()
      this.hideFeedback()
      this.removeConfig()
      this.releaseLock()
      this.status = { ...this.status, status: 'stopped', stage: '', reasonCode: 'start_failed' }
      this.publishState()
      throw error
    }
  }

  traceTiming(stage, started) {
    if (!this.isPackaged && process.env.FAUSTUS_TIMING === '1') {
      console.log('FAUSTUS_TIMING', JSON.stringify({ stage, ms: Math.round((performance.now() - started) * 100) / 100 }))
    }
  }

  setStage(stage) {
    if (!Object.hasOwn(FAUSTUS_STAGE_LABELS, stage)) return
    this.status = { ...this.status, stage }
    this.loadingFeedback?.update?.(this.preparationToken, { stage })
    this.publishState()
    if (this.feedbackSessionId) this.feedbackOverlay?.updateProgress?.(this.feedbackSessionId, {
      stage: 'grid', current: this.status.processed, total: this.status.total,
      label: FAUSTUS_STAGE_LABELS[stage]
    })
  }

  startForegroundMonitor() {
    if (this.disposeForeground || this.foregroundTimer) return
    this.foregroundTimer = setInterval(() => this.handleForegroundState(this.foregroundState()), 150)
    this.foregroundTimer.unref?.()
  }

  stopForegroundMonitor() {
    if (this.foregroundTimer) clearInterval(this.foregroundTimer)
    this.foregroundTimer = null
  }

  handleForegroundState(state) {
    if (this.status.status === 'running' && (!state?.available || !state?.gameForeground)) this.stop('game_not_foreground')
  }

  handleEvent(child, event = {}) {
    if (event.event === 'worker-ready' && this.worker === child) {
      this.workerReady = true
      if (this.activeRun && this.child === child && this.pendingWorkerConfigPath) {
        const configPath = this.pendingWorkerConfigPath
        this.pendingWorkerConfigPath = ''
        this.sendWorkerRun(child, configPath)
      }
      return
    }
    if (this.child !== child || !this.activeRun) return
    if (!this.feedbackSessionId) this.finishPreparation({ handoff: true })
    this.handleFeedbackEvent(event)
    if (event.event === 'stage') {
      this.setStage(event.stage)
      return
    }
    if (event.event === 'item') {
      this.publish({ type: 'item', item: sanitizeFaustusItemEvent(event) })
      return
    }
    if (event.event === 'progress') {
      this.startForegroundMonitor()
      this.status = {
        ...this.status,
        stage: 'scanning',
        processed: Math.max(0, Number(event.processed) || 0),
        total: Math.max(0, Number(event.total) || 0)
      }
      this.publishState()
      if (this.feedbackSessionId) this.feedbackOverlay?.updateProgress?.(this.feedbackSessionId, {
        stage: 'grid', current: this.status.processed, total: this.status.total,
        label: '正在扫描并处理市集物品'
      })
      return
    }
    if (event.event === 'completed') this.finish('completed', 'completed', { keepWorker: true })
    else if (event.event === 'aborted') this.finish('stopped', reasonCode(event.reasonCode, 'aborted'))
    else if (event.event === 'error') this.fail(reasonCode(event.reasonCode, 'script_error'), event.reason)
  }

  removeConfig(configPath = this.configPath) {
    if (!configPath) return
    try { this.fileSystem.rmSync?.(configPath, { force: true }) } catch {}
    if (this.configPath === configPath) this.configPath = ''
  }

  finish(status, reasonCode, { keepWorker = false } = {}) {
    this.startAttempt = null
    this.activeRun = false
    this.pendingWorkerConfigPath = ''
    this.finishPreparation()
    const child = this.child
    this.child = null
    const canKeepWorker = Boolean(
      keepWorker && child && this.worker === child && this.workerReady
      && typeof child.stdin?.write === 'function'
      && child.exitCode === null && child.signalCode === null && !child.killed
    )
    if (canKeepWorker) {
      this.scheduleWorkerIdleShutdown()
    } else {
      if (this.worker === child) this.disposeWorker(false)
      else terminate(child, this.pendingStops)
    }
    this.stopForegroundMonitor()
    this.releaseLock()
    this.removeConfig()
    this.hideFeedback()
    this.status = { ...this.status, status, stage: '', reasonCode: reasonCode === 'completed' ? 'completed' : reasonCode }
    this.publishState()
    const triggerSource = this.lastTriggerSource
    this.lastTriggerSource = 'main'
    if (triggerSource !== 'overlay') {
      void this.windowActivation?.activateMain({ source: 'faustus-finish' })
    }
  }

  fail(reasonCode, reason = '') {
    this.finish('failed', reasonCode)
    try {
      void this.errorDiagnostics?.recordRuntimeError?.({
        moduleKey: 'faustus',
        errorCode: reasonCode || 'SCRIPT_ERROR',
        message: reason || reasonCode || '浮士德改价脚本异常停机',
        stage: 'reprice_script'
      })
    } catch { /* ignore telemetry failure */ }
    if (reason) console.error('[浮士德改价]', safeText(reason, 300))
  }

  publishState() {
    this.publish({ type: 'state', state: this.getStatus() })
    this.onStatusChange?.()
  }

  publish(payload) {
    const window = this.getMainWindow?.()
    if (window && !window.isDestroyed?.() && !window.webContents?.isDestroyed?.()) {
      window.webContents.send('faustus-event', structuredClone(payload))
    }
  }

  stop(reason = 'user') {
    this.batchListing?.stop?.(reason)
    this.startAttempt = null
    this.finishPreparation()
    const wasRunning = this.activeRun || Boolean(this.child) || ['running', 'preparing'].includes(this.status.status)
    const triggerSource = this.lastTriggerSource
    this.lastTriggerSource = 'main'
    this.activeRun = false
    const child = this.child
    const previousWorker = this.worker
    this.child = null
    this.disposeWorker(false)
    if (child && child !== previousWorker) terminate(child, this.pendingStops)
    this.stopForegroundMonitor()
    this.releaseLock()
    this.removeConfig()
    this.hideFeedback()
    this.status = { ...this.status, status: 'stopped', stage: '', reasonCode: reasonCode(reason, 'user') }
    if (wasRunning) this.publishState()
    if (wasRunning && triggerSource !== 'overlay') void this.windowActivation?.activateMain({ source: 'faustus-stop' })
    return this.getStatus()
  }

  getStatus() {
    return structuredClone(this.status)
  }

  async cleanup() {
    this.stop('application_exit')
    this.feedbackOverlay?.close?.()
    this.disposeForeground?.()
    this.disposeForeground = null
    await this.batchListing?.cleanup?.()
    if (this.pendingStops.size > 0) {
      await Promise.allSettled([...this.pendingStops])
    }
  }
}
