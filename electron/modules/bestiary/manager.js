/**
 * Purpose: 魔物园自动取件（猎魔笔记批量封印取出入包）主进程生命周期与执行管理器。
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { spawnOperationProcess } from '../elevatedAutomation/index.js'
import { normalizeAutomationTiming, pythonAutomationTiming } from '../../../shared/operationDelay.js'
import {
  normalizeBestiaryMode,
  normalizeBestiarySettings,
  resolveBestiaryClickPoint,
  validateBestiaryConfiguration
} from '../../../shared/bestiaryConfig.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { resolveSlotHighlightWeightsPath } from '../stashPickup/slotHighlightWeights.js'
import { createEventLineParser, stopManagedChild } from '../python/pythonEventProcess.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'
import { createGameActivationError } from '../window/activation.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)
const OWNER = '魔物园自动取件'
export const BESTIARY_REQUIRED_PYTHON_MODULES = Object.freeze(['cv2', 'mss', 'numpy'])
const REQUIRED_MODULES = BESTIARY_REQUIRED_PYTHON_MODULES

function detectIsPackaged() {
  try {
    const electronMod = nodeRequire('electron')
    if (electronMod && typeof electronMod === 'object' && electronMod.app) {
      return Boolean(electronMod.app.isPackaged)
    }
  } catch {
    /* 纯 Node 单测环境无 Electron 运行时 */
  }
  return false
}

function configurationError(message, failureCode, configurationIssueId) {
  return Object.assign(new Error(message), {
    failureCode: String(failureCode || ''),
    configurationIssueId: String(configurationIssueId || '')
  })
}

function stopChild(child, pendingStops = null) {
  if (!child || child.killed) return Promise.resolve(true)
  const promise = stopManagedChild(child, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true })
  if (pendingStops) {
    pendingStops.add(promise)
    promise.finally(() => pendingStops.delete(promise))
  }
  return promise
}

export function resolveBestiaryBuiltinTemplatePath({ isPackaged = false, resourcesPath = process.resourcesPath } = {}) {
  const candidates = isPackaged
    ? [
        path.join(resourcesPath || '', 'bestiary-bookmark-template.png'),
        path.join(resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'images', 'bestiary-bookmark-template.png')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/images/bestiary-bookmark-template.png')
      ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

export function resolveBestiaryInventoryCrestTemplatePath({ isPackaged = false, resourcesPath = process.resourcesPath } = {}) {
  const candidates = isPackaged
    ? [
        path.join(resourcesPath || '', 'bestiary-inventory-crest-template.png'),
        path.join(resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'images', 'bestiary-inventory-crest-template.png')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/images/bestiary-inventory-crest-template.png')
      ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

export class BestiaryWithdrawManager {
  constructor({
    python,
    fileWatcher,
    getMainWindow,
    windowActivation,
    loadingFeedback,
    interfaceDetection,
    automationLock,
    errorDiagnostics = null,
    onStatusChange,
    isPackaged = null,
    resourcesPath = null,
    speedProfileService = sharedAutomationSpeedProfileService
  }) {
    this.python = python
    this.fileWatcher = fileWatcher
    this.getMainWindow = getMainWindow
    this.windowActivation = windowActivation
    this.loadingFeedback = loadingFeedback
    this.interfaceDetection = interfaceDetection
    this.automationLock = automationLock
    this.errorDiagnostics = errorDiagnostics
    this.onStatusChange = onStatusChange
    this._isPackagedOverride = isPackaged
    this._resourcesPathOverride = resourcesPath
    this.speedProfileService = speedProfileService || sharedAutomationSpeedProfileService
    this.runtime = {
      ...normalizeBestiarySettings(),
      templates: {},
      matchThreshold: 0.8,
      inventory: null,
      excludedSlots: [],
      ...normalizeAutomationTiming()
    }
    this.child = null
    this.starting = false
    this.activeMode = 'withdraw'
    this.startToken = 0
    this.pendingStops = new Set()
    this.preparationToken = null
    this.status = this.initialStatus()
    this.disposeDetection = interfaceDetection?.subscribe(state => {
      if (this.status.status === 'running' || this.starting) {
        if (!state.foreground) {
          void this.stop('game-not-foreground')
        } else if (state.running && !state.reloading && state.bestiaryDetected === false) {
          void this.stop('bestiary-not-open')
        } else if (
          this.activeMode !== 'drop-all' &&
          state.running &&
          !state.reloading &&
          state.bestiaryInventoryReady === false &&
          state.inventoryReady === false
        ) {
          void this.stop('inventory-not-open')
        }
      }
      this.onStatusChange?.()
    })
  }

  initialStatus() {
    return {
      status: 'idle',
      mode: 'withdraw',
      withdrawnCount: 0,
      droppedCount: 0,
      emptySlotsCount: 0,
      remainingSlots: 0,
      reason: '',
      failureCode: '',
      configurationIssueId: ''
    }
  }

  isPackagedRuntime() {
    if (typeof this._isPackagedOverride === 'boolean') return this._isPackagedOverride
    return detectIsPackaged()
  }

  resourcesRoot() {
    return this._resourcesPathOverride || process.resourcesPath
  }

  scriptPath() {
    const candidates = this.isPackagedRuntime()
      ? [path.join(this.resourcesRoot(), 'bestiary_auto_withdraw.py')]
      : [path.resolve(moduleDir, '../../../src/assets/scripts/bestiary_auto_withdraw.py')]
    const found = candidates.find(fs.existsSync)
    if (!found) throw new Error('魔物园取件脚本不存在')
    return found
  }

  builtinTemplatePath() {
    return resolveBestiaryBuiltinTemplatePath({
      isPackaged: this.isPackagedRuntime(),
      resourcesPath: this.resourcesRoot()
    })
  }

  inventoryCrestTemplatePath() {
    return resolveBestiaryInventoryCrestTemplatePath({
      isPackaged: this.isPackagedRuntime(),
      resourcesPath: this.resourcesRoot()
    })
  }

  weightsPath() {
    return resolveSlotHighlightWeightsPath({
      isPackaged: this.isPackagedRuntime(),
      resourcesPath: this.resourcesRoot()
    })
  }

  pythonPath() {
    const found = this.python.detectPythonPathWithModules?.([...REQUIRED_MODULES]) || this.python.detectPythonPath?.()
    if (!found) throw new Error('未找到魔物园取件所需 Python 运行时')
    return found
  }

  async resolvePythonPath() {
    if (typeof this.python.resolvePythonRuntimeAsync === 'function') {
      const resolved = await this.python.resolvePythonRuntimeAsync([...REQUIRED_MODULES])
      if (resolved?.path) return resolved.path
    }
    return this.pythonPath()
  }

  setRuntime(runtime = {}) {
    const normalizedSettings = normalizeBestiarySettings({
      ...this.runtime,
      ...(runtime || {})
    })
    this.runtime = {
      ...this.runtime,
      ...structuredClone(runtime || {}),
      ...normalizedSettings,
      ...(Object.hasOwn(runtime || {}, 'timingMode') || Object.hasOwn(runtime || {}, 'operationDelayMs') || Object.hasOwn(runtime || {}, 'fixedTiming')
        ? normalizeAutomationTiming({ ...this.runtime, ...(runtime || {}) })
        : {})
    }
    this.onStatusChange?.()
    return this.getStatus()
  }

  getConfigurationAvailability(runtime = this.runtime, { mode = 'withdraw' } = {}) {
    const targetRuntime = runtime || this.runtime
    return validateBestiaryConfiguration({
      settings: targetRuntime,
      inventory: targetRuntime.inventory,
      templates: targetRuntime.templates || {},
      mode
    })
  }

  buildDetectionConfig(candidate = this.runtime) {
    const templates = candidate.templates || {}
    const useBuiltin = candidate.detectionMode !== 'custom'
    const builtinPath = this.builtinTemplatePath()
    const inventoryCrestPath = this.inventoryCrestTemplatePath()
    return {
      active_targets: ['bestiary'],
      templates: {
        bestiary_use_builtin: useBuiltin,
        bestiary_builtin_template: builtinPath,
        bestiary_inventory_builtin_template: inventoryCrestPath,
        bestiary_bookmark_title: useBuiltin ? '' : String(templates.bestiaryBookmarkTitle || ''),
        bestiary_bookmark_region: useBuiltin ? {} : (templates.bestiaryBookmarkRegion || {}),
        ...(!useBuiltin && templates.bestiaryBookmarkCapture?.gameBounds
          ? { bestiary_bookmark_capture_game_bounds: templates.bestiaryBookmarkCapture.gameBounds }
          : {})
      },
      match_threshold: Number(candidate.matchThreshold ?? 0.8)
    }
  }

  ensureReady(mode = 'withdraw') {
    const normalizedMode = normalizeBestiaryMode(mode)
    if (!this.runtime.enabled) {
      throw new Error(normalizedMode === 'drop-all' ? '魔物园功能未启用' : '魔物园自动取件未启用')
    }
    const configuration = this.getConfigurationAvailability(this.runtime, { mode: normalizedMode })
    if (!configuration.ready) {
      throw configurationError(configuration.reason, configuration.failureCode, configuration.configurationIssueId)
    }
    const detection = this.interfaceDetection?.getState?.() || {}
    if (detection.running && !detection.reloading) {
      if (detection.bestiaryDetected === false) {
        throw new Error('未检测到猎魔笔记「已捕获魔物」界面，请先打开猎魔笔记后再试')
      }
      if (normalizedMode !== 'drop-all' && !detection.bestiaryInventoryReady && !detection.inventoryReady) {
        throw new Error('未检测到右侧道具背包开启，请先按 I 打开背包后再试')
      }
    }
    const resolvedPoint = resolveBestiaryClickPoint({
      settings: this.runtime,
      gameBounds: detection.gameBounds || null
    })
    if (!resolvedPoint && this.runtime.clickPointMode === 'custom') {
      throw configurationError('自定义执行坐标无效，请重新拾取或恢复默认位置', 'CONFIGURATION_MISSING', 'bestiary.click-point')
    }
  }

  writeConfig(mode = 'withdraw') {
    const normalizedMode = normalizeBestiaryMode(mode)
    const detection = this.interfaceDetection?.getState?.() || {}
    const speedSnapshot = this.speedProfileService.getSnapshot({
      operationType: 'bestiary',
      gameBounds: detection.gameBounds || null,
      point: this.runtime.clickPointMode === 'custom' ? this.runtime.customClickPoint : null
    })
    const baseConfig = {
      operation_type: 'bestiary',
      mode: normalizedMode,
      click_point_mode: this.runtime.clickPointMode || 'default',
      custom_click_point: this.runtime.clickPointMode === 'custom' ? this.runtime.customClickPoint : null,
      environment_key: speedSnapshot.environmentKey,
      ...(speedSnapshot.profile ? { adaptive_profile: speedSnapshot.profile } : {}),
      ...(this.runtime.emergencyStopShortcut ? { emergency_stop_shortcut: String(this.runtime.emergencyStopShortcut) } : {}),
      ...pythonAutomationTiming(this.runtime)
    }
    if (normalizedMode === 'drop-all') {
      return writeTempJsonSync(this.fileWatcher, 'bestiary_withdraw_config.json', baseConfig)
    }
    const inventory = this.runtime.inventory ? structuredClone(this.runtime.inventory) : {}
    const excludedSlots = Array.isArray(this.runtime.excludedSlots) ? this.runtime.excludedSlots : []
    const layout = {
      ...(inventory.layout && typeof inventory.layout === 'object' ? inventory.layout : {}),
      excludedSlots
    }
    const weights = this.weightsPath()
    const inventoryCrestPath = this.inventoryCrestTemplatePath()
    return writeTempJsonSync(this.fileWatcher, 'bestiary_withdraw_config.json', {
      ...baseConfig,
      ...(inventoryCrestPath && fs.existsSync(inventoryCrestPath) ? { inventory_crest_template: inventoryCrestPath } : {}),
      inventory: {
        ...inventory,
        layout
      },
      excluded_slots: excludedSlots,
      ...(weights && fs.existsSync(weights) ? { emptySlotModel: { weightsPath: weights, threshold: 0.98 } } : {})
    })
  }

  spawnProcess(args, onEvent, pythonExe = this.pythonPath()) {
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
      ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
      ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
    }
    const child = spawnOperationProcess({
      operationId: 'bestiary.pickup',
      pythonPath: pythonExe,
      scriptPath: this.scriptPath(),
      args,
      env,
      stdin: 'ignore',
      fallbackSpawn: spawn
    })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', createEventLineParser(onEvent, line => console.log('[魔物园自动取件]', line)))
    child.stderr.on('data', line => console.error('[魔物园自动取件]', String(line).trim()))
    return child
  }

  async start(options = {}) {
    if (this.child || this.starting) throw new Error('魔物园任务正在运行')
    const mode = normalizeBestiaryMode(typeof options === 'string' ? options : options?.mode)
    this.ensureReady(mode)
    const gate = this.automationLock?.acquire(OWNER) || { success: true }
    if (!gate.success) throw Object.assign(new Error(gate.error), { code: gate.code || 'AUTOMATION_LOCK_BUSY', busy: true })
    const runToken = ++this.startToken
    this.starting = true
    this.activeMode = mode
    this.preparationToken = this.loadingFeedback?.begin(mode === 'drop-all' ? 'bestiary.dropAll' : 'bestiary.start', { owner: OWNER }) || null
    const isCancelled = () => this.startToken !== runToken || !this.starting
    try {
      const activation = await this.windowActivation?.activateGame({
        source: mode === 'drop-all' ? 'bestiary-drop-all-start' : 'bestiary-withdraw-start'
      })
      if (isCancelled()) {
        this.finishPreparation()
        this.automationLock?.release(OWNER)
        return this.getStatus()
      }
      if (activation && !activation.success) {
        this.starting = false
        this.finishPreparation()
        this.automationLock?.release(OWNER)
        throw createGameActivationError(activation, codeOrRes => this.windowActivation?.gameFailureMessage?.(codeOrRes))
      }
      this.status = { ...this.initialStatus(), status: 'running', mode }
      this.emitStatus(this.status)
      const configPath = this.writeConfig(mode)
      const pythonExe = await this.resolvePythonPath()
      if (isCancelled()) {
        this.finishPreparation()
        this.automationLock?.release(OWNER)
        return this.getStatus()
      }
      const childArgs = mode === 'drop-all' ? ['--config', configPath, '--mode', 'drop-all'] : ['--config', configPath]
      const child = this.spawnProcess(childArgs, event => this.handleEvent(child, event), pythonExe)
      this.child = child
      this.starting = false
      child.on('error', error => {
        if (this.child !== child) return
        this.finishPreparation()
        this.child = null
        this.automationLock?.release(OWNER)
        this.updateStatus({ status: 'stopped', mode, reason: error.message || String(error) })
      })
      child.on('close', code => {
        if (this.child !== child) return
        this.finishPreparation()
        this.child = null
        this.automationLock?.release(OWNER)
        if (this.status.status === 'running') {
          this.updateStatus({ status: 'stopped', mode, reason: code === 0 ? 'completed' : `process-exit-${code}` })
        }
      })
      return this.getStatus()
    } catch (error) {
      this.starting = false
      this.finishPreparation()
      this.child = null
      this.automationLock?.release(OWNER)
      if (this.startToken === runToken) {
        this.updateStatus({
          status: 'stopped',
          mode,
          reason: error.message || String(error),
          failureCode: error.failureCode || '',
          configurationIssueId: error.configurationIssueId || ''
        })
      }
      throw error
    }
  }

  finishPreparation() {
    if (!this.preparationToken) return
    const token = this.preparationToken
    this.preparationToken = null
    this.loadingFeedback?.finish(token)
  }

  handleEvent(child, event) {
    if (this.child !== child) return
    const eventMode = normalizeBestiaryMode(event.mode || this.activeMode || this.status.mode)
    if (event.event === 'started' || event.event === 'progress') {
      this.finishPreparation()
      const withdrawnCount = Number(event.withdrawnCount || 0)
      const droppedCount = Number(
        event.droppedCount ?? (eventMode === 'drop-all' ? withdrawnCount : this.status.droppedCount) ?? 0
      )
      this.updateStatus({
        status: 'running',
        mode: eventMode,
        withdrawnCount,
        droppedCount,
        emptySlotsCount: Number(event.emptySlotsCount || this.status.emptySlotsCount || 0),
        remainingSlots: Number(event.remainingSlots || 0),
        reason: '',
        failureCode: '',
        configurationIssueId: ''
      })
    } else if (event.event === 'completed' || event.event === 'aborted' || event.event === 'error') {
      this.finishPreparation()
      if (event.speedProfileSummary && typeof event.speedProfileSummary === 'object') {
        try {
          this.speedProfileService.record(event.speedProfileSummary, { operationType: 'bestiary' })
        } catch {
          /* 测速画像保存失败不阻断取件收尾 */
        }
      }
      const withdrawnCount = Number(event.withdrawnCount ?? this.status.withdrawnCount ?? 0)
      const droppedCount = Number(
        event.droppedCount ?? (eventMode === 'drop-all' ? withdrawnCount : this.status.droppedCount) ?? 0
      )
      if (event.event === 'error' && !event.configurationIssueId) {
        try {
          void this.errorDiagnostics?.recordRuntimeError?.({
            moduleKey: 'bestiary',
            errorCode: event.errorCode || event.failureCode || 'SCRIPT_ERROR',
            message: event.reason || '魔物园脚本异常停机',
            stage: 'bestiary_script'
          })
        } catch { /* ignore telemetry failure */ }
      }
      this.updateStatus({
        status: event.event === 'completed' ? 'completed' : 'stopped',
        mode: eventMode,
        withdrawnCount,
        droppedCount,
        emptySlotsCount: Number(event.emptySlotsCount ?? this.status.emptySlotsCount ?? 0),
        remainingSlots: Number(event.remainingSlots ?? this.status.remainingSlots ?? 0),
        reason: String(event.reason || (event.event === 'completed' ? 'completed' : 'stopped')),
        failureCode: String(event.failureCode || ''),
        configurationIssueId: String(event.configurationIssueId || '')
      })
    }
  }

  updateStatus(patch) {
    this.status = { ...this.status, ...patch }
    this.emitStatus(this.status)
  }

  emitStatus(snapshot) {
    const mainWindow = this.getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bestiary-event', snapshot)
    }
    this.onStatusChange?.()
  }

  getStatus() {
    return structuredClone(this.status)
  }

  async stop(reason = 'user') {
    const wasActive = Boolean(this.child || this.starting || this.status.status === 'running')
    this.startToken += 1
    this.starting = false
    const child = this.child
    this.child = null
    this.finishPreparation()
    if (child) {
      await stopChild(child, this.pendingStops)
    }
    this.automationLock?.release(OWNER)
    if (wasActive) {
      this.updateStatus({ status: 'stopped', reason })
    }
    return this.getStatus()
  }

  async cleanup() {
    this.disposeDetection?.()
    this.disposeDetection = null
    await this.stop('cleanup')
    if (this.pendingStops.size > 0) {
      await Promise.allSettled([...this.pendingStops])
    }
  }
}
