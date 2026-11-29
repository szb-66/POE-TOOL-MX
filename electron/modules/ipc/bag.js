/** 背包模块 IPC：双界面检测、单会话自动触发及安全入库进程编排。 */

import { ipcMain, nativeImage, screen } from 'electron'
import path from 'path'
import fs from 'fs'
import { createHash } from 'node:crypto'
import { spawn } from 'child_process'
import { spawnOperationProcess, getElevatedAutomation } from '../elevatedAutomation/index.js'
import { app } from 'electron'
import { fileURLToPath } from 'node:url'
import {
  BagSessionController,
  buildStashRunSnapshot,
  createEventLineParser
} from '../bag/orchestrator.js'
import { BagStashWorkerManager } from '../bag/stashWorker.js'
import { BagSpeedProfileStore, buildBagEnvironmentKey } from '../bag/speedProfileStore.js'
import { createBagOverlaySnapshot } from '../bag/overlayState.js'
import { savePngAtomically, assertBagTemplateTarget, isLegacySharedTemplatePath } from '../bag/templateCapture.js'
import { expandSearchRegion, getDisplayPhysicalBounds } from '../window/coordinates.js'
import { OverlayDragSession } from '../window/overlayDrag.js'
import { getBagOverlayDragBounds } from '../window/bagOverlay.js'
import { validateTemplateCaptureEnvironment } from '../../../src/utils/bagConfig.js'
import {
  normalizeAutomationTiming,
  normalizeOperationDelay,
  pythonAutomationTiming
} from '../../../src/utils/operationDelay.js'
import { normalizeEmptySlotThreshold } from '../../../src/utils/inventorySettings.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { resolveSlotHighlightWeightsPath } from '../stashPickup/slotHighlightWeights.js'
import { createStashStatisticsBatch } from '../bag/stashStatistics.js'

let stashProcess = null
let stashWorker = null
let stashWorkerRunActive = false
let stashRunToken = 0
let speedProfileStore = null
let batchScanProcess = null
let batchScanPreparationToken = null
const batchScanStopRequests = new WeakMap()
let latestConfig = null
let getMainWindowRef = null
let bagWindowApi = null
let interfaceDetection = null
let automationLock = null
let loadingFeedback = null
let mapTracker = null
let localizationRuntime = null
let activeTemplateDir = ''
let disposeDetectionState = null
let moduleRunning = false
let bagConfigRevision = 0
let latestDetectionState = {
  ready: false,
  stashReady: false,
  allflameReceiverReady: false,
  foreground: false
}
const session = new BagSessionController()
const bagOverlayDrag = new OverlayDragSession()
const moduleDir = path.dirname(fileURLToPath(import.meta.url))

function send(channel, payload = {}) {
  const mainWindow = getMainWindowRef?.()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

function currentOverlaySnapshot() {
  const normalEnabled = Boolean(latestConfig?.module_enabled)
  const allflameReceiverEnabled = Boolean(latestConfig?.allflame_receiver_enabled)
  return createBagOverlaySnapshot({
    moduleEnabled: moduleRunning && (normalEnabled || allflameReceiverEnabled),
    normalEnabled,
    allflameReceiverEnabled,
    stashReady: Boolean(latestDetectionState.stashReady ?? latestDetectionState.ready),
    allflameReceiverReady: Boolean(latestDetectionState.allflameReceiverReady),
    ready: session.ready,
    foreground: session.foreground,
    stashing: session.stashing
  })
}

function syncBagOverlay() {
  if (!bagWindowApi) return
  if (!moduleRunning || (!latestConfig?.module_enabled && !latestConfig?.allflame_receiver_enabled)) {
    bagWindowApi.closeBagStashOverlayWindow()
    return
  }
  bagWindowApi.updateBagStashOverlay(currentOverlaySnapshot())
}

function getSpeedProfileStore() {
  if (!speedProfileStore) {
    let profilePath = ''
    try {
      profilePath = path.join(app.getPath('userData'), 'bag-speed-profiles.json')
    } catch {
      profilePath = ''
    }
    speedProfileStore = new BagSpeedProfileStore({ filePath: profilePath })
  }
  return speedProfileStore
}

function resolveCurrentEnvironmentKey() {
  let displays = []
  try { displays = currentDisplays() } catch { displays = [] }
  const startPos = latestConfig?.inventory?.startPos
  let matchedDisplay = null
  if (startPos && Number.isFinite(Number(startPos.x)) && Number.isFinite(Number(startPos.y))) {
    matchedDisplay = displays.find((d) => {
      const b = d.physicalBounds
      return b && startPos.x >= b.x && startPos.x < b.x + b.width && startPos.y >= b.y && startPos.y < b.y + b.height
    }) || null
  }
  const display = matchedDisplay || displays[0] || null
  return buildBagEnvironmentKey({ display, gameBounds: latestDetectionState?.gameBounds || null })
}

function canWarmupStashWorkerSilently() {
  if (process.platform !== 'win32') return true
  const broker = getElevatedAutomation?.()
  if (!broker) return true
  if (broker.currentElevatedCache === true) return true
  if (broker.hasActiveConnection?.()) return true
  if (broker.hasStandardGameElevationCache?.()) return true
  return false
}

function disposeStashWorker({ gracefulMs = 0 } = {}) {
  stashWorkerRunActive = false
  if (stashWorker) {
    stashWorker.dispose({ gracefulMs })
    stashWorker = null
  }
}

export function stopBagStashAutomation(reason = 'user') {
  stashRunToken += 1
  const child = stashProcess
  const workerActive = Boolean(stashWorker?.hasActiveRun?.() || stashWorkerRunActive)
  const stopped = Boolean(child || workerActive)
  stashProcess = null
  stashWorkerRunActive = false
  if (workerActive) stashWorker?.cancelRun(reason)
  stopChild(child)
  session.finishStash()
  automationLock?.release('自动入库')
  syncBagOverlay()
  if (stopped) send('bag-stash-stopped', { reason })
  return { success: true, stopped }
}

function bagActiveTargets(config = {}) {
  const targets = ['inventory']
  if (config.module_enabled ?? config.moduleEnabled) targets.push('stash')
  if (config.allflame_receiver_enabled ?? config.allflameReceiverEnabled) targets.push('allflame_receiver')
  return targets
}

function detectionFingerprint(config = {}) {
  return JSON.stringify({
    module_enabled: Boolean(config?.module_enabled),
    allflame_receiver_enabled: Boolean(config?.allflame_receiver_enabled),
    active_targets: bagActiveTargets(config),
    templates: config?.templates || {},
    match_threshold: Number(config?.match_threshold ?? 0.8)
  })
}

function runtimeConfig(config = {}) {
  return {
    module_enabled: Boolean(config.moduleEnabled),
    allflame_receiver_enabled: Boolean(config.allflameReceiverEnabled),
    active_targets: bagActiveTargets(config),
    force_unique_stash: Boolean(config.forceUniqueStash),
    speed_mode: config.speedMode === 'fixed' ? 'fixed' : 'adaptive',
    templates: {
      stash_title: String(config.templates?.stashTitle || ''),
      inventory_title: String(config.templates?.inventoryTitle || ''),
      junfeng_reward_title: String(config.templates?.junfengRewardTitle || ''),
      allflame_receiver_title: String(config.templates?.allflameReceiverTitle || ''),
      stash_region: config.templates?.stashRegion || {},
      inventory_region: config.templates?.inventoryRegion || {},
      junfeng_reward_region: config.templates?.junfengRewardRegion || {},
      allflame_receiver_region: config.templates?.allflameReceiverRegion || {}
    },
    match_threshold: Number(config.matchThreshold ?? 0.8),
    inventory: {
      ...(config.inventory || {}),
      emptySlotThreshold: normalizeEmptySlotThreshold(config.inventory?.emptySlotThreshold),
      layout: config.inventory?.layout || {}
    },
    blacklist: Array.isArray(config.blacklist) ? config.blacklist : [],
    ...pythonAutomationTiming(config)
  }
}

export function updateBagAutomationTiming(value = {}) {
  const timing = normalizeAutomationTiming(value)
  if (latestConfig) Object.assign(latestConfig, pythonAutomationTiming(timing))
  return timing
}

function validateConfigIssue(config) {
  const normalEnabled = Boolean(config?.module_enabled)
  const allflameReceiverEnabled = Boolean(config?.allflame_receiver_enabled)
  if (!normalEnabled && !allflameReceiverEnabled) {
    return { error: '请先启用一种入库功能', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: '', configurationIssues: [] }
  }
  const issues = []
  if (normalEnabled && !config?.templates?.stash_title) {
    issues.push({ message: '请先配置仓库标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.stash-title' })
  }
  if (allflameReceiverEnabled && !config?.templates?.allflame_receiver_title) {
    issues.push({ message: '请先配置永火接收舱标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.allflame-receiver-title' })
  }
  if (!config?.templates?.inventory_title) {
    issues.push({ message: '请先配置背包标题模板', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.inventory-title' })
  }
  if (!config.inventory?.startPos || !config.inventory?.slotSize) {
    issues.push({ message: '背包网格配置不完整', failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'inventory.grid' })
  }
  if (issues.length > 0) {
    return {
      error: issues.map(item => item.message).join('；'),
      failureCode: issues[0].failureCode,
      configurationIssueId: issues[0].configurationIssueId,
      configurationIssues: issues
    }
  }
  return { error: '', failureCode: '', configurationIssueId: '', configurationIssues: [] }
}

function isMainWindowSender(event) {
  const mainWindow = getMainWindowRef?.()
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents)
}

export function stopBatchInventoryScan(reason = 'user') {
  const child = batchScanProcess
  const stopped = Boolean(child)
  if (child) batchScanStopRequests.set(child, { reason: String(reason || 'user') })
  if (batchScanPreparationToken) loadingFeedback?.finish(batchScanPreparationToken)
  batchScanPreparationToken = null
  stopChild(child)
  return { success: true, stopped }
}

function effectiveDetectionReady(state = latestDetectionState, config = latestConfig) {
  return Boolean(
    (config?.module_enabled && (state?.stashReady ?? state?.ready)) ||
    (config?.allflame_receiver_enabled && state?.allflameReceiverReady)
  )
}

function applyDetectionState(state = {}) {
  latestDetectionState = structuredClone(state)
  session.setReady(effectiveDetectionReady(state), state.foreground)
  send('bag-detection-match', { matched: session.ready && session.foreground, ...state })
  syncBagOverlay()
}

function validateConfig(config) { return validateConfigIssue(config).error }

function currentDisplays() {
  return screen.getAllDisplays().map((display) => {
    const physicalBounds = getDisplayPhysicalBounds(
      display,
      process.platform,
      (point) => screen.dipToScreenPoint(point)
    )
    return {
      id: String(display.id),
      scaleFactor: display.scaleFactor,
      physicalSize: { width: physicalBounds.width, height: physicalBounds.height },
      physicalBounds
    }
  })
}

function validateCaptureConfig(config) {
  const displays = currentDisplays()
  const warnings = []
  const normalEnabled = Boolean(config.moduleEnabled)
  const allflameReceiverEnabled = Boolean(config.allflameReceiverEnabled)
  const definitions = [['背包标题', 'inventoryTitle', 'inventoryRegion', 'inventoryCapture', 'template.inventory-title']]
  if (normalEnabled || !allflameReceiverEnabled) {
    definitions.unshift(['仓库标题', 'stashTitle', 'stashRegion', 'stashCapture', 'template.stash-title'])
  }
  if (allflameReceiverEnabled) {
    definitions.unshift(['永火接收舱标题', 'allflameReceiverTitle', 'allflameReceiverRegion', 'allflameReceiverCapture', 'template.allflame-receiver-title'])
  }
  let sharedTemplateDir = ''
  try { sharedTemplateDir = path.join(app.getPath('userData'), 'templates') } catch { sharedTemplateDir = '' }
  const issues = []
  for (const [label, pathKey, regionKey, captureKey, configurationIssueId] of definitions) {
    const templatePath = String(config.templates?.[pathKey] || '')
    const legacyShared = isLegacySharedTemplatePath(templatePath, activeTemplateDir, sharedTemplateDir)
    const result = validateTemplateCaptureEnvironment(label, config.templates?.[pathKey], config.templates?.[regionKey], config.templates?.[captureKey], displays)
    if (result.error) {
      issues.push({ failureCode: 'TEMPLATE_INVALID', configurationIssueId, message: result.error })
      continue
    }
    if (result.warning) warnings.push(result.warning)
    const metadata = config.templates?.[captureKey]
    if (metadata) {
      const size = readCachedTemplateSize(templatePath)
      if (!size || size.width !== metadata.templateSize.width || size.height !== metadata.templateSize.height) {
        issues.push({
          failureCode: 'TEMPLATE_INVALID',
          configurationIssueId,
          message: legacyShared
            ? `${label}仍指向旧版共享模板且尺寸与采集记录不一致（可能已被另一服务器覆盖），请重新框选`
            : `${label}的模板尺寸与采集记录不一致，请重新框选`
        })
        continue
      }
    }
    if (legacyShared) {
      warnings.push(`${label}仍指向旧版共享模板目录，建议重新框选以隔离双服模板`)
    }
  }
  if (issues.length > 0) {
    return {
      error: issues.map(item => item.message).join('；'),
      warnings,
      failureCode: issues[0].failureCode,
      configurationIssueId: issues[0].configurationIssueId,
      configurationIssues: issues
    }
  }
  return { error: '', warnings }
}

function stopChild(child) {
  if (!child || child.killed) return
  child.kill('SIGTERM')
  setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 2000)
}

function writeConfig(fileWatcher, name, config) {
  const configPath = path.join(fileWatcher.getFilePaths().tempDir, name)
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
  return configPath
}

function resolveBagScriptPath() {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'bag_auto_stash_template.py')]
    : [
        path.resolve(moduleDir, '../../../src/assets/scripts/bag_auto_stash_template.py'),
        path.join(app.getAppPath(), 'src/assets/scripts/bag_auto_stash_template.py'),
        path.resolve(app.getAppPath(), '../src/assets/scripts/bag_auto_stash_template.py')
      ]
  const scriptPath = candidates.find((candidate) => fs.existsSync(candidate))
  if (!scriptPath) throw new Error(`模板脚本不存在，已检查: ${candidates.join('；')}`)
  return scriptPath
}

const templateSizeCache = new Map()

function readCachedTemplateSize(templatePath) {
  if (!templatePath) return null
  try {
    const stat = fs.statSync(templatePath)
    const size = Number(stat.size)
    const mtimeMs = Math.trunc(stat.mtimeMs)
    const cached = templateSizeCache.get(templatePath)
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.dimensions
    const image = nativeImage.createFromPath(templatePath)
    if (image.isEmpty()) return null
    const dimensions = image.getSize()
    if (templateSizeCache.size > 64) templateSizeCache.clear()
    templateSizeCache.set(templatePath, { size, mtimeMs, dimensions })
    return dimensions
  } catch {
    templateSizeCache.delete(templatePath)
    return null
  }
}

function resolveEmptySlotWeightsPath() {
  return resolveSlotHighlightWeightsPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })
}

async function resolveBagPythonPath(python, modules) {
  if (typeof python.resolvePythonRuntimeAsync === 'function') {
    const resolved = await python.resolvePythonRuntimeAsync(modules)
    if (resolved?.path) return resolved.path
  }
  return python.detectPythonPathWithModules?.(modules) || null
}

async function spawnPython(python, mode, configPath) {
  const requiredModules = mode === 'stash'
    ? ['pyperclip', 'pynput']
    : (mode === 'scan' || mode === 'worker')
      ? ['mss', 'numpy', 'pyperclip', 'pynput']
      : ['cv2', 'mss', 'numpy', 'pyperclip', 'pynput']
  const pythonPath = (await resolveBagPythonPath(python, requiredModules)) ||
    python.detectPythonPath?.()
  if (!pythonPath) throw new Error('未找到Python可执行文件')
  const scriptPath = resolveBagScriptPath()
  const args = mode === 'worker'
    ? ['--mode', 'worker', ...(configPath ? ['--weights', configPath] : [])]
    : ['--mode', mode, '--config', configPath]
  return spawnOperationProcess({
    operationId: 'bag.auto-stash',
    pythonPath,
    scriptPath,
    args,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    stdin: mode === 'worker' ? 'pipe' : 'ignore',
    fallbackSpawn: spawn
  })
}

function ensureStashWorker(python) {
  if (!stashWorker) {
    stashWorker = new BagStashWorkerManager({
      spawnWorker: () => spawnPython(python, 'worker', resolveEmptySlotWeightsPath()),
      onLog: (line) => console.log('[自动入库]', line),
      onStderr: (data) => console.error('[自动入库]', String(data).trim())
    })
  }
  return stashWorker
}

function bindCommonProcessLogging(child, label) {
  const diagnostics = { stderr: '', spawnError: '' }
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (data) => {
    diagnostics.stderr = `${diagnostics.stderr}${String(data)}`.slice(-4000)
    console.error(`[${label}]`, String(data).trim())
  })
  child.on('error', (error) => { diagnostics.spawnError = error.message; console.error(`[${label}] 进程错误:`, error) })
  return diagnostics
}

async function startStashProcess(python, fileWatcher) {
  const gate = session.beginManual()
  if (!gate.success) return gate
  const automationGate = automationLock?.acquire('自动入库') || { success: true }
  if (!automationGate.success) {
    session.finishStash()
    return automationGate
  }
  if (!latestConfig) {
    session.finishStash()
    automationLock?.release('自动入库')
    return { success: false, error: '背包模块尚未配置' }
  }
  const validation = validateConfigIssue(latestConfig)
  if (validation.error) {
    session.finishStash()
    automationLock?.release('自动入库')
    return { success: false, ...validation }
  }

  const activation = await bagWindowApi.activateGameWindow('bag-auto-stash')
  if (!activation.success) {
    session.finishStash()
    automationLock?.release('自动入库')
    return { success: false, error: bagWindowApi.describeGameActivationFailure(activation.code), errorCode: activation.code }
  }

  const environmentKey = resolveCurrentEnvironmentKey()
  const profileStore = getSpeedProfileStore()
  const frozenConfig = buildStashRunSnapshot(latestConfig, {
    localizationSnapshot: localizationRuntime?.snapshot(),
    emptySlotWeightsPath: resolveEmptySlotWeightsPath(),
    statisticsCollectionActive: Boolean(mapTracker?.isStashCollectionActive?.()),
    environmentKey,
    adaptiveProfile: profileStore.get(environmentKey)
  })
  frozenConfig.inventory.itemFootprints = itemFootprintRegistry.snapshot()

  const runToken = ++stashRunToken
  const isRunCurrent = () => runToken === stashRunToken
  let terminalEventSent = false
  const statistics = createStashStatisticsBatch(
    (item, id) => mapTracker?.recordStashedItem(item, id),
    error => mapTracker?.report(error)
  )
  const sendTerminal = (channel, event) => {
    const payload = { ...event }
    if (channel === 'bag-stash-completed' && event?.speedProfileSummary) {
      payload.speedProfile = profileStore.record(environmentKey, event.speedProfileSummary)
    }
    void statistics.finish().then(result => send(channel, { ...payload, ...result })).catch(error => mapTracker?.report(error))
  }
  const handleStashEvent = (event) => {
    if (!isRunCurrent()) return
    if (event.event === 'stash-item-transferred') {
      statistics.record(event.item)
    } else if (event.event === 'stash-progress') send('bag-stash-progress', event)
    else if (event.event === 'stash-completed') {
      terminalEventSent = true
      sendTerminal('bag-stash-completed', event)
    } else if (event.event === 'stash-aborted' || event.event === 'stash-error') {
      terminalEventSent = true
      sendTerminal('bag-stash-stopped', event)
    }
  }

  // 若游戏重启并切换了提权状态（例如高权限 Host 新建连接但现有 Worker 仍是普通权限），先重建 Worker。
  const broker = getElevatedAutomation?.()
  if (stashWorker && stashWorker.isAlive() && broker?.hasActiveConnection?.() && stashWorker.isElevated === false) {
    disposeStashWorker()
  }

  // 优先使用按需常驻预热 Worker，消除解释器与空格模型冷启动；失败时无缝降级为一次性子进程。
  try {
    const worker = ensureStashWorker(python)
    stashWorkerRunActive = true
    syncBagOverlay()
    send('bag-stash-progress', {
      event: 'stash-progress', scannedSlots: 0, stashedSlots: 0,
      skippedOccupiedSlots: 0, blacklistedSlots: 0, emptySlots: 0, unreadableSlots: 0, progress: 0
    })
    const started = await worker.startRun({
      config: frozenConfig,
      onEvent: handleStashEvent,
      onClose: ({ code, unexpected } = {}) => {
        void statistics.finish().then(() => {
          const wasCurrent = stashWorkerRunActive && isRunCurrent()
          if (wasCurrent) {
            stashWorkerRunActive = false
            session.finishStash()
            automationLock?.release('自动入库')
            syncBagOverlay()
            if (!terminalEventSent) {
              sendTerminal('bag-stash-stopped', {
                reason: unexpected ? 'process-exited' : 'process-ended',
                code
              })
            }
          }
        }).catch(error => mapTracker?.report(error))
      }
    })
    if (!isRunCurrent()) {
      worker.cancelRun('user-stopped')
      return { success: false, canceled: true, error: '自动入库已取消' }
    }
    return { success: true, processId: started.pid, worker: true }
  } catch {
    if (isRunCurrent()) stashWorkerRunActive = false
    if (!isRunCurrent() || !moduleRunning) {
      return { success: false, canceled: true, error: '自动入库已取消' }
    }
  }

  let child
  try {
    const configPath = writeConfig(fileWatcher, 'bag_stash_config.json', frozenConfig)
    child = await spawnPython(python, 'stash', configPath)
    if (!isRunCurrent() || !moduleRunning) {
      stopChild(child)
      return { success: false, canceled: true, error: '自动入库已取消' }
    }
    stashProcess = child
    syncBagOverlay()
  } catch (error_) {
    if (isRunCurrent()) {
      session.finishStash()
      automationLock?.release('自动入库')
    }
    return { success: false, error: error_.message }
  }

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', createEventLineParser(handleStashEvent, (line) => console.log('[自动入库]', line)))
  bindCommonProcessLogging(child, '自动入库')
  child.on('close', (code) => {
    void statistics.finish().then(() => {
      const wasCurrent = stashProcess === child
      if (wasCurrent) stashProcess = null
      if (wasCurrent) {
        session.finishStash()
        automationLock?.release('自动入库')
        syncBagOverlay()
        if (!terminalEventSent) sendTerminal('bag-stash-stopped', { reason: code === 0 ? 'process-ended' : 'process-exited', code })
      }
    }).catch(error => mapTracker?.report(error))
  })
  return { success: true, processId: child.pid }
}

async function startBatchInventoryScan(python, fileWatcher, config = {}) {
  if (batchScanProcess) return Promise.resolve({ success: false, error: '背包扫描正在进行' })
  const automationGate = automationLock?.acquire('批量背包扫描') || { success: true }
  if (!automationGate.success) return Promise.resolve(automationGate)
  const inventory = config.inventory || {}
  const configured = [inventory.startPos?.x, inventory.startPos?.y, inventory.slotSize?.w, inventory.slotSize?.h]
    .every(value => Number.isFinite(Number(value)) && Number(value) > 0)
  if (!configured) {
    automationLock?.release('批量背包扫描')
    return Promise.resolve({ success: false, error: '请先配置背包网格', errorCode: 'INVENTORY_GRID_INVALID' })
  }

  const frozenConfig = {
    localizationSnapshot: localizationRuntime?.snapshot(),
    inventory: {
      startPos: { x: Number(inventory.startPos.x), y: Number(inventory.startPos.y) },
      slotSize: { w: Number(inventory.slotSize.w), h: Number(inventory.slotSize.h) },
      itemFootprints: itemFootprintRegistry.snapshot()
    },
    emptySlotModel: {
      weightsPath: resolveEmptySlotWeightsPath(),
      threshold: 0.98
    },
    ...pythonAutomationTiming(config)
  }
  let configPath = ''
  let child
  let windowPrepared = false
  const finishPreparation = () => {
    if (batchScanPreparationToken) loadingFeedback?.finish(batchScanPreparationToken)
    batchScanPreparationToken = null
  }
  try {
    windowPrepared = await bagWindowApi.minimizeMainWindowForAutomation()
    if (!windowPrepared) throw new Error('无法为背包扫描准备应用窗口')
    const activation = await bagWindowApi.activateGameWindow('batch-inventory-scan')
    if (!activation.success) throw Object.assign(new Error(bagWindowApi.describeGameActivationFailure(activation.code)), { code: activation.code })
    batchScanPreparationToken = loadingFeedback?.begin('batch-inventory.scan', { owner: '批量背包扫描' }) || null
    configPath = writeConfig(fileWatcher, `batch_inventory_scan_${Date.now()}.json`, frozenConfig)
    loadingFeedback?.update(batchScanPreparationToken, { stage: 'model' })
    child = await spawnPython(python, 'scan', configPath)
    batchScanProcess = child
  } catch (error) {
    finishPreparation()
    automationLock?.release('批量背包扫描')
    if (configPath) fs.rmSync(configPath, { force: true })
    if (windowPrepared) await bagWindowApi.restoreMainWindowToForeground()
    return { success: false, error: error.message, errorCode: 'SCAN_START_FAILED' }
  }
  return new Promise((resolve) => {
    let terminal = null
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', createEventLineParser((event) => {
      if (['inventory-scan-progress', 'inventory-scan-completed', 'inventory-scan-error', 'inventory-scan-stopped'].includes(event.event)) finishPreparation()
      if (event.event === 'inventory-scan-progress') {
        send('batch-crafting-scan-progress', event)
      } else if (event.event === 'inventory-scan-completed') {
        terminal = { success: true, snapshot: event.snapshot }
      } else if (event.event === 'inventory-scan-error' || event.event === 'inventory-scan-stopped') {
        terminal = {
          success: false,
          error: String(event.reason || '背包扫描失败'),
          errorCode: String(event.code || 'SCAN_FAILED')
        }
      }
    }, () => {}))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', data => { stderr = `${stderr}${String(data)}`.slice(-2000) })
    child.on('error', error => {
      finishPreparation()
      terminal = { success: false, error: error.message, errorCode: 'SCAN_PROCESS_ERROR' }
    })
    child.on('close', async code => {
      finishPreparation()
      if (batchScanProcess === child) batchScanProcess = null
      automationLock?.release('批量背包扫描')
      if (configPath) fs.rmSync(configPath, { force: true })
      const stopRequest = batchScanStopRequests.get(child)
      batchScanStopRequests.delete(child)
      const result = stopRequest ? {
        success: false,
        cancelled: true,
        error: '用户已停止背包扫描',
        errorCode: 'USER_STOPPED',
        reason: stopRequest.reason
      } : terminal || {
        success: false,
        error: stderr.trim() || (code === 0 ? '扫描未返回结果' : `背包扫描进程异常退出（${code}）`),
        errorCode: 'SCAN_PROCESS_EXITED'
      }
      if (result.success) send('batch-crafting-scan-completed', result.snapshot)
      else send('batch-crafting-scan-stopped', result)
      await bagWindowApi.restoreMainWindowToForeground()
      resolve(result)
    })
  })
}

const TEMPLATE_RUNTIME_KEYS = Object.freeze({
  stashTitle: { path: 'stash_title', region: 'stash_region' },
  inventoryTitle: { path: 'inventory_title', region: 'inventory_region' },
  junfengRewardTitle: { path: 'junfeng_reward_title', region: 'junfeng_reward_region' },
  allflameReceiverTitle: { path: 'allflame_receiver_title', region: 'allflame_receiver_region' }
})

const templateRuntimeKeys = (type) => TEMPLATE_RUNTIME_KEYS[type] || TEMPLATE_RUNTIME_KEYS.inventoryTitle

const updateRuntimeTemplate = (type, templatePath, region) => {
  if (!latestConfig?.templates) return
  const keys = templateRuntimeKeys(type)
  latestConfig.templates[keys.path] = templatePath
  if (region) latestConfig.templates[keys.region] = region
}

const reloadDetectionForTemplateChange = async (python, fileWatcher) => {
  if (!moduleRunning || !interfaceDetection) return false
  session.reset()
  syncBagOverlay()
  send('bag-detection-match', { matched: false, ready: false, reloading: true })
  await interfaceDetection.updateConfig(latestConfig, 'bag')
  return true
}

export function registerBagHandlers(python, window, fileWatcher, shared = {}) {
  getMainWindowRef = window.getMainWindow
  bagWindowApi = window
  interfaceDetection = shared.interfaceDetection
  automationLock = shared.automationLock
  loadingFeedback = shared.loadingFeedback
  mapTracker = shared.mapTracker
  localizationRuntime = shared.localizationRuntime || null
  activeTemplateDir = shared.templateDir || ''
  disposeDetectionState?.()
  disposeDetectionState = interfaceDetection?.subscribe((state) => {
    if (!moduleRunning) return
    applyDetectionState(state)
    if (!state.running && !state.reloading && state.reason) {
      send('bag-detection-stopped', {
        reason: state.reason,
        exitCode: Number.isFinite(state.exitCode) ? state.exitCode : null,
        failureCode: state.failureCode || '',
        configurationIssueId: state.configurationIssueId || ''
      })
    }
  })

  ipcMain.handle('start-bag-detection', async (_event, config) => {
    const previousConfig = latestConfig ? structuredClone(latestConfig) : null
    const wasRunning = moduleRunning
    try {
      const captureValidation = validateCaptureConfig(config || {})
      if (captureValidation.error) return { success: false, ...captureValidation }
      const candidate = runtimeConfig(config)
      const validation = validateConfigIssue(candidate)
      if (validation.error) return { success: false, ...validation }
      if (!interfaceDetection) throw new Error('公共界面检测服务未初始化')
      latestConfig = candidate
      let state
      if (moduleRunning) state = await interfaceDetection.updateConfig(candidate, 'bag')
      else {
        session.reset()
        state = await interfaceDetection.registerConsumer('bag', candidate)
      }
      moduleRunning = true
      applyDetectionState(state)
      if (canWarmupStashWorkerSilently()) {
        void ensureStashWorker(python).warmup().catch(() => {})
      }
      return { success: true, shared: true, warnings: captureValidation.warnings }
    } catch (error) {
      latestConfig = previousConfig
      if (wasRunning && previousConfig) {
        try {
          const state = await interfaceDetection?.updateConfig(previousConfig, 'bag')
          if (state) applyDetectionState(state)
        } catch {}
        moduleRunning = true
      } else {
        interfaceDetection?.unregisterConsumer('bag')
        session.reset()
        moduleRunning = false
        latestDetectionState = { ready: false, stashReady: false, allflameReceiverReady: false, foreground: false }
      }
      syncBagOverlay()
      return { success: false, error: error.message }
    }
  })

  ipcMain.handle('stop-bag-detection', async () => {
    stashRunToken += 1
    const stashing = stashProcess
    const workerBusy = Boolean(stashWorkerRunActive || stashWorker?.hasActiveRun?.())
    stashProcess = null
    moduleRunning = false
    latestDetectionState = { ready: false, stashReady: false, allflameReceiverReady: false, foreground: false }
    interfaceDetection?.unregisterConsumer('bag')
    disposeStashWorker({ gracefulMs: workerBusy ? 600 : 0 })
    stopChild(stashing)
    automationLock?.release('自动入库')
    session.reset()
    syncBagOverlay()
    send('bag-detection-match', { matched: false, ready: false })
    return { success: true }
  })

  ipcMain.handle('start-bag-stash', async () => startStashProcess(python, fileWatcher))

  ipcMain.handle('batch-crafting-scan-inventory', async (event, config = {}) => {
    if (!isMainWindowSender(event)) return { success: false, error: '仅主窗口可启动背包扫描' }
    return startBatchInventoryScan(python, fileWatcher, config)
  })
  ipcMain.handle('batch-crafting-stop-scan', async (event) => {
    if (!isMainWindowSender(event)) return { success: false, error: '仅主窗口可停止背包扫描' }
    return stopBatchInventoryScan()
  })
  ipcMain.handle('update-bag-operation-delay', async (_event, value) => {
    const operationDelayMs = normalizeOperationDelay(value)
    if (latestConfig) updateBagAutomationTiming({
      operationDelayMs,
      fixedTiming: Object.fromEntries(Object.entries(latestConfig.fixed_timing || {}).map(([key, timingValue]) => [
        key.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase()), timingValue
      ]))
    })
    return { success: true, operationDelayMs }
  })

  ipcMain.handle('update-bag-empty-slot-threshold', async (_event, value) => {
    const emptySlotThreshold = normalizeEmptySlotThreshold(value)
    if (latestConfig) latestConfig.inventory.emptySlotThreshold = emptySlotThreshold
    return { success: true, emptySlotThreshold }
  })

  ipcMain.handle('update-bag-runtime-config', async (_event, config = {}) => {
    const previousConfig = latestConfig ? structuredClone(latestConfig) : null
    try {
      const candidate = runtimeConfig(config)
      const detectionChanged = !previousConfig || detectionFingerprint(candidate) !== detectionFingerprint(previousConfig)
      const captureValidation = detectionChanged ? validateCaptureConfig(config) : { error: '', warnings: [] }
      if (captureValidation.error) throw new Error(captureValidation.error)
      const error = validateConfig(candidate)
      if (error) throw new Error(error)
      latestConfig = candidate
      if (moduleRunning && interfaceDetection && detectionChanged) {
        const state = await interfaceDetection.updateConfig(candidate, 'bag')
        applyDetectionState(state)
      }
      bagConfigRevision += 1
      syncBagOverlay()
      return {
        success: true,
        config: structuredClone(candidate),
        revision: bagConfigRevision,
        warnings: captureValidation.warnings
      }
    } catch (error) {
      if (moduleRunning && interfaceDetection && previousConfig) {
        try { await interfaceDetection.updateConfig(previousConfig, 'bag') } catch {}
      }
      latestConfig = previousConfig
      syncBagOverlay()
      return { success: false, error: error.message || String(error), revision: bagConfigRevision }
    }
  })

  ipcMain.handle('update-bag-interface-config', async (_event, config = {}) => {
    if (!latestConfig) return { success: true }
    const previousConfig = structuredClone(latestConfig)
    try {
      const candidate = structuredClone(latestConfig)
      candidate.templates = {
        stash_title: String(config.templates?.stashTitle || ''),
        inventory_title: String(config.templates?.inventoryTitle || ''),
        junfeng_reward_title: String(config.templates?.junfengRewardTitle || ''),
        allflame_receiver_title: String(config.templates?.allflameReceiverTitle || ''),
        stash_region: config.templates?.stashRegion || {},
        inventory_region: config.templates?.inventoryRegion || {},
        junfeng_reward_region: config.templates?.junfengRewardRegion || {},
        allflame_receiver_region: config.templates?.allflameReceiverRegion || {}
      }
      candidate.match_threshold = Number(config.matchThreshold ?? 0.8)
      const error = validateConfig(candidate)
      if (error) throw new Error(error)
      latestConfig = candidate
      if (moduleRunning && interfaceDetection) {
        const state = await interfaceDetection.updateConfig(candidate, 'bag')
        applyDetectionState(state)
      }
      bagConfigRevision += 1
      return { success: true, revision: bagConfigRevision }
    } catch (error) {
      latestConfig = previousConfig
      if (moduleRunning && interfaceDetection) {
        try { await interfaceDetection.updateConfig(previousConfig, 'bag') } catch {}
      }
      return { success: false, error: error.message || String(error), revision: bagConfigRevision }
    }
  })

  ipcMain.handle('get-bag-stash-overlay-state', async () => currentOverlaySnapshot())
  ipcMain.on('bag-stash-overlay-move', (event, point = {}) => {
    const overlay = bagWindowApi?.getBagStashOverlayWindow?.()
    if (!overlay || overlay.isDestroyed() || overlay.webContents !== event.sender) return
    if (point.phase === 'start') {
      bagOverlayDrag.begin(event.sender.id, point, overlay.getBounds())
      return
    }
    if (point.phase === 'end') {
      bagOverlayDrag.end(event.sender.id)
      return
    }
    if (point.phase !== 'move') return
    const requested = bagOverlayDrag.move(event.sender.id, point)
    if (!requested) return
    const workArea = screen.getDisplayNearestPoint(requested).workArea
    overlay.setBounds(getBagOverlayDragBounds(requested, workArea), false)
  })

  ipcMain.handle('stop-bag-stash', async () => stopBagStashAutomation())

  ipcMain.handle('bag-speed-profile-get', async () => {
    const environmentKey = resolveCurrentEnvironmentKey()
    return {
      success: true,
      environmentKey,
      profile: getSpeedProfileStore().get(environmentKey)
    }
  })

  ipcMain.handle('bag-speed-profile-reset', async () => {
    const environmentKey = resolveCurrentEnvironmentKey()
    getSpeedProfileStore().reset()
    return {
      success: true,
      environmentKey,
      profile: null
    }
  })

  ipcMain.handle('capture-bag-template', async (_event, type) => {
    try {
      if (stashProcess || stashWorkerRunActive || stashWorker?.hasActiveRun?.()) {
        throw new Error('入库进行中，暂时不能替换模板')
      }
      assertBagTemplateTarget(type)
      const templateLabels = {
        stashTitle: '仓库标题模板',
        inventoryTitle: '背包标题模板',
        junfengRewardTitle: '君锋镇奖励标题模板',
        allflameReceiverTitle: '永火接收舱标题模板'
      }
      const label = templateLabels[type] || '标题模板'
      const result = await window.pickScreenRegion({
        purpose: `bag-template-${type}`,
        title: `框选${label}`,
        hint: `拖动框选游戏内对应的完整${label}文字，按 Esc 取消`
      })
      if (result?.canceled) return { success: false, canceled: true, error: result.error || '' }
      if (result?.success === false) return { success: false, error: result.error?.message || '框选失败' }
      const templateDir = shared.templateDir || path.join(app.getPath('userData'), 'templates')
      const targetPath = savePngAtomically(templateDir, type, result.png, fs, app.isPackaged)
      templateSizeCache.delete(targetPath)
      const region = expandSearchRegion(result.selectedRegion, result.displayPhysicalBounds)
      updateRuntimeTemplate(type, targetPath, region)
      let reloaded = false
      let reloadError = ''
      try { reloaded = await reloadDetectionForTemplateChange(python, fileWatcher) } catch (error) { reloadError = error.message }
      return {
        success: true,
        path: targetPath,
        version: Date.now(),
        reloaded,
        reloadError,
        region,
        metadata: {
          displayId: result.displayId,
          scaleFactor: result.scaleFactor,
          displayPhysicalSize: {
            width: result.displayPhysicalBounds.width,
            height: result.displayPhysicalBounds.height
          },
          templateSize: result.templateSize,
          selectedRegion: result.selectedRegion,
          capturedAt: new Date().toISOString()
        }
      }
    } catch (error) {
      return { success: false, error: error.message }
    }
  })
}

export async function cleanupBagProcesses() {
  const stashing = stashProcess
  const scanning = batchScanProcess
  stashProcess = null
  batchScanProcess = null
  if (batchScanPreparationToken) loadingFeedback?.finish(batchScanPreparationToken)
  batchScanPreparationToken = null
  moduleRunning = false
  latestDetectionState = { ready: false, stashReady: false, allflameReceiverReady: false, foreground: false }
  interfaceDetection?.unregisterConsumer('bag')
  disposeStashWorker()
  stopChild(stashing)
  stopChild(scanning)
  automationLock?.release('自动入库')
  automationLock?.release('批量背包扫描')
  session.reset()
  syncBagOverlay()
}
