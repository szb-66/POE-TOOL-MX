import { app } from 'electron'
import { spawn } from 'node:child_process'
import { spawnOperationProcess } from '../elevatedAutomation/index.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OPERATION_DELAY, pythonAutomationTiming } from '../../../shared/operationDelay.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { resolveSlotHighlightWeightsPath } from './slotHighlightWeights.js'
import { createEventLineParser, stopManagedChild } from '../python/pythonEventProcess.js'
import { writeTempJsonSync } from '../watcher/tempJsonFile.js'
import { createGameActivationError } from '../window/activation.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const OWNER = '仓库自动取件'
const REQUIRED_MODULES = Object.freeze(['mss', 'numpy', 'pynput', 'pyperclip'])

function configurationError(message, failureCode, configurationIssueId) {
  return Object.assign(new Error(message), { failureCode, configurationIssueId })
}

function eventError(event, fallback) {
  return Object.assign(new Error(event?.reason || fallback), {
    failureCode: String(event?.failureCode || ''),
    configurationIssueId: String(event?.configurationIssueId || '')
  })
}

function terminate(child, pendingStops = null) {
  if (!child || child.killed) return Promise.resolve(true)
  const promise = stopManagedChild(child, { gracefulTimeoutMs: 1200, forceTimeoutMs: 500, releaseModifiers: true })
  if (pendingStops) {
    pendingStops.add(promise)
    promise.finally(() => pendingStops.delete(promise))
  }
  return promise
}

export class StashPickupManager {
  constructor({ python, fileWatcher, getMainWindow, windowActivation, loadingFeedback, interfaceDetection, automationLock, onStatusChange, localizationRuntime = null, analysisRules = null, server = null, getServer = null }) {
    this.python = python
    this.fileWatcher = fileWatcher
    this.getMainWindow = getMainWindow
    this.windowActivation = windowActivation
    this.loadingFeedback = loadingFeedback
    this.interfaceDetection = interfaceDetection
    this.automationLock = automationLock
    this.onStatusChange = onStatusChange
    this.localizationRuntime = localizationRuntime
    this.analysisRules = analysisRules
    this.server = server
    this.getServer = typeof getServer === 'function' ? getServer : null
    this.runtime = { enabled: false, calibration: {}, operationDelayMs: OPERATION_DELAY.default }
    this.child = null
    this.pendingStops = new Set()
    this.preparationToken = null
    this.allowingFocusTransition = false
    this.status = {
      status: 'idle', layout: 0, method: 'highlight-model', candidateCells: 0,
      remainingCells: 0, pickedItems: 0, currentIndex: 0, uncertainCells: 0,
      modelVersion: '', calibration: '', reason: '', failureCode: '', configurationIssueId: ''
    }
    this.disposeDetection = interfaceDetection?.subscribe(state => {
      if (this.status.status === 'running' && !this.allowingFocusTransition && !state.foreground) {
        this.stop('game-not-foreground')
      }
    })
  }

  scriptPath() {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'junfeng_highlight_pickup.py')]
      : [path.resolve(moduleDir, '../../../src/assets/scripts/junfeng_highlight_pickup.py')]
    const found = candidates.find(value => fs.existsSync(value))
    if (!found) throw new Error('仓库自动取件脚本不存在')
    return found
  }

  pythonPath() {
    const found = this.python.detectPythonPathWithModules?.([...REQUIRED_MODULES]) || this.python.detectPythonPath?.()
    if (!found) throw new Error('未找到仓库高亮识别所需 Python 运行时')
    return found
  }

  async resolvePythonPath() {
    if (typeof this.python.resolvePythonRuntimeAsync === 'function') {
      const resolved = await this.python.resolvePythonRuntimeAsync([...REQUIRED_MODULES])
      if (resolved?.path) return resolved.path
    }
    return this.pythonPath()
  }

  weightsPath() {
    return resolveSlotHighlightWeightsPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    })
  }

  setRuntime(runtime = {}) {
    this.runtime = { ...this.runtime, ...structuredClone(runtime) }
    this.onStatusChange?.()
    return this.getStatus()
  }

  writeConfig() {
    const localizationSnapshot = this.localizationRuntime?.snapshot?.() || null
    const pythonRules = this.analysisRules?.getPythonRulesSnapshot?.() || localizationSnapshot?.pythonRules || null
    const currentServer = this.getServer ? this.getServer() : this.server
    const serverMode = String(currentServer?.id || localizationSnapshot?.serverId || 'cn')
    const anchorRegion = this.runtime.calibration?.root || this.runtime.calibration?.folder || null
    const speedSnapshot = sharedAutomationSpeedProfileService.getSnapshot({
      operationType: 'pickup',
      region: anchorRegion
    })
    return writeTempJsonSync(this.fileWatcher, 'stash_pickup_config.json', {
      calibration: this.runtime.calibration || {},
      operation_type: 'pickup',
      server_mode: serverMode,
      layout_confidence: 1.15,
      weights_path: this.weightsPath(),
      highlight_threshold: 0.95,
      enable_border_boost: true,
      abort_on_uncertain: false,
      item_footprints: itemFootprintRegistry.snapshot(),
      ...(localizationSnapshot ? { localizationSnapshot } : {}),
      ...(pythonRules ? { pythonRules } : {}),
      environment_key: speedSnapshot.environmentKey,
      ...(speedSnapshot.profile ? { adaptive_profile: speedSnapshot.profile } : {}),
      ...pythonAutomationTiming(this.runtime)
    })
  }

  ensureReady({ requireForeground = true } = {}) {
    const detection = this.interfaceDetection?.getState?.() || {}
    if (detection.foreground && !detection.ready) throw new Error('仓库与背包界面未就绪')
    if (!detection.foreground && !detection.running) throw new Error('仓库与背包检测尚未运行')
    if (requireForeground && !detection.foreground) throw new Error('游戏不在前台')
    if (!this.runtime.calibration?.root && !this.runtime.calibration?.folder) {
      throw configurationError('缺少仓库网格校准', 'CALIBRATION_REQUIRED', 'stash-grid.any')
    }
  }

  spawnProcess(args, onEvent, pythonExe = this.pythonPath()) {
    const isPreview = Array.isArray(args) && args.includes('--preview')
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
      ...(process.env.OPENBLAS_NUM_THREADS ? {} : { OPENBLAS_NUM_THREADS: '1' }),
      ...(process.env.OMP_NUM_THREADS ? {} : { OMP_NUM_THREADS: '1' })
    }
    const child = isPreview
      ? spawn(pythonExe, [this.scriptPath(), ...args], {
          shell: false, windowsHide: true,
          env
        })
      : spawnOperationProcess({
          operationId: 'stash-pickup.run',
          pythonPath: pythonExe,
          scriptPath: this.scriptPath(),
          args,
          env,
          stdin: 'ignore',
          fallbackSpawn: spawn
        })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', createEventLineParser(onEvent, line => console.log('[仓库自动取件]', line)))
    child.stderr.on('data', line => console.error('[仓库自动取件]', String(line).trim()))
    return child
  }

  async preview() {
    this.ensureReady({ requireForeground: false })
    let token = null
    try {
      const activation = await this.windowActivation?.activateGame({ source: 'stash-pickup-preview' })
      if (!activation?.success) throw createGameActivationError(activation, codeOrRes => this.windowActivation?.gameFailureMessage?.(codeOrRes))
      token = this.loadingFeedback?.begin('stash-pickup.preview', { owner: 'stash-pickup-preview' }) || null
      this.loadingFeedback?.update(token, { stage: 'model' })
      const configPath = this.writeConfig()
      const pythonExe = await this.resolvePythonPath()
      return await new Promise((resolve, reject) => {
        let settled = false
        const child = this.spawnProcess(['--config', configPath, '--preview'], event => {
          if (event.event === 'preview') {
            settled = true
            resolve(this.normalizeEvent(event))
          } else if (event.event === 'error') {
            settled = true
            reject(eventError(event, '检测预览失败'))
          }
        }, pythonExe)
        child.on('error', reject)
        child.on('close', code => {
          if (!settled) reject(new Error(`检测预览进程异常退出（${code}）`))
        })
      })
    } finally {
      this.loadingFeedback?.finish(token)
    }
  }

  async start() {
    if (this.status.status === 'running') throw new Error('仓库自动取件正在运行')
    this.ensureReady({ requireForeground: false })
    const gate = this.automationLock?.acquire(OWNER) || { success: true }
    if (!gate.success) throw Object.assign(new Error(gate.error), { code: gate.code || 'AUTOMATION_LOCK_BUSY', busy: true })
    const activation = await this.windowActivation?.activateGame({ source: 'stash-pickup-start' })
    if (!activation?.success) {
      this.automationLock?.release(OWNER)
      throw createGameActivationError(activation, codeOrRes => this.windowActivation?.gameFailureMessage?.(codeOrRes))
    }
    this.preparationToken = this.loadingFeedback?.begin('stash-pickup.start', { owner: OWNER }) || null
    this.status = {
      ...this.status, status: 'running', method: 'highlight-model', candidateCells: 0,
      remainingCells: 0, pickedItems: 0, currentIndex: 0, uncertainCells: 0,
      modelVersion: '', calibration: '', reason: '', failureCode: '', configurationIssueId: ''
    }
    this.allowingFocusTransition = true
    try {
      this.loadingFeedback?.update(this.preparationToken, { stage: 'model' })
      await this.localizationRuntime?.ensureDictionaryIfNeeded?.().catch(() => null)
      const configPath = this.writeConfig()
      const pythonExe = await this.resolvePythonPath()
      const child = this.spawnProcess(['--config', configPath], event => this.handleEvent(child, event), pythonExe)
      this.child = child
      child.on('error', error => this.fail(error.message))
      child.on('close', code => {
        if (this.child !== child) return
        this.child = null
        if (this.status.status === 'running') this.fail(`取件进程异常退出（${code}）`)
      })
      this.publish({ event: 'starting' })
      return this.getStatus()
    } catch (error) {
      this.allowingFocusTransition = false
      this.automationLock?.release(OWNER)
      this.finishPreparation()
      this.status.status = 'stopped'
      throw error
    }
  }

  handleEvent(child, event) {
    if (this.child !== child) return
    this.finishPreparation()
    event = this.normalizeEvent(event)
    this.allowingFocusTransition = false
    Object.assign(this.status, {
      status: event.event === 'completed' ? 'completed' : event.event === 'aborted' || event.event === 'error' ? 'stopped' : 'running',
      layout: Number(event.layout || this.status.layout || 0),
      method: 'highlight-model',
      candidateCells: Number(event.candidateCells ?? event.candidateItems ?? this.status.candidateCells),
      remainingCells: Number(event.remainingCells ?? event.remainingItems ?? this.status.remainingCells),
      pickedItems: Number(event.pickedItems ?? this.status.pickedItems),
      currentIndex: Number(event.currentIndex ?? this.status.currentIndex),
      uncertainCells: Number(event.uncertainCells ?? this.status.uncertainCells),
      modelVersion: event.modelVersion || this.status.modelVersion,
      calibration: event.calibration || this.status.calibration,
      reason: event.reason || '',
      failureCode: String(event.failureCode || ''),
      configurationIssueId: String(event.configurationIssueId || '')
    })
    if (['completed', 'aborted'].includes(event.event) && event.speedProfileSummary) {
      try {
        sharedAutomationSpeedProfileService.record(event.speedProfileSummary, { operationType: 'pickup' })
      } catch { /* ignore */ }
    }
    this.publish(event)
    if (event.event === 'completed' || event.event === 'aborted' || event.event === 'error') {
      this.child = null
      this.automationLock?.release(OWNER)
    }
  }

  normalizeEvent(event = {}) {
    return {
      ...event,
      method: 'highlight-model',
      candidateCells: Number(event.candidateCells ?? event.candidateItems ?? 0),
      remainingCells: Number(event.remainingCells ?? event.remainingItems ?? 0)
    }
  }

  publish(event) {
    const payload = { ...this.status, ...event }
    const window = this.getMainWindow?.()
    if (window && !window.isDestroyed()) window.webContents.send('stash-pickup-event', payload)
    this.onStatusChange?.()
  }

  stop(reason = 'user') {
    this.finishPreparation()
    this.allowingFocusTransition = false
    terminate(this.child, this.pendingStops)
    this.child = null
    this.status = { ...this.status, status: 'stopped', reason, failureCode: '', configurationIssueId: '' }
    this.automationLock?.release(OWNER)
    this.publish({ event: 'stopped', reason })
    return this.getStatus()
  }

  fail(reason, failure = {}) {
    this.finishPreparation()
    this.allowingFocusTransition = false
    terminate(this.child, this.pendingStops)
    this.child = null
    this.status = {
      ...this.status,
      status: 'stopped',
      reason,
      failureCode: String(failure.failureCode || ''),
      configurationIssueId: String(failure.configurationIssueId || '')
    }
    this.automationLock?.release(OWNER)
    this.publish({ event: 'error', reason, failureCode: this.status.failureCode, configurationIssueId: this.status.configurationIssueId })
  }

  getStatus() {
    return structuredClone(this.status)
  }

  finishPreparation() {
    if (this.preparationToken) this.loadingFeedback?.finish(this.preparationToken)
    this.preparationToken = null
  }

  async cleanup() {
    this.finishPreparation()
    if (this.child || this.status.status === 'running') this.stop('application-exit')
    else this.automationLock?.release(OWNER)
    this.disposeDetection?.()
    if (this.pendingStops.size > 0) {
      await Promise.allSettled([...this.pendingStops])
    }
  }
}
