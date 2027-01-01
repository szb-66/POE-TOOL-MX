/** 战斗辅助 IPC：管理独立自动喝药进程、像素采样、安全区自动暂停与一键回城。 */
import { app, ipcMain } from 'electron'
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'node:url'
import {
  createDefaultCombatAreaGate,
  evaluateCombatAreaGate,
  getAutoFlaskServerCalibration,
  normalizeCombatAssist,
  validateLoopAssist,
  validatePortalAssist,
  validatePotionAssist,
  validatePotionEngineConfig
} from '../../../shared/combatAssist.js'
import { normalizeAutomationTiming, pythonAutomationTiming } from '../../../shared/operationDelay.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { getElevatedAutomation, spawnOperationProcess } from '../elevatedAutomation/index.js'
import { stopPythonProcess } from '../python/process.js'
import { createEventLineParser, createTailBuffer } from '../python/pythonEventProcess.js'
import { shouldRecordMechanicOcrFailure } from '../onboardingTelemetry/ocrFailure.js'
import { MapMechanicRollerManager } from '../combat/mechanicRollerManager.js'
import { writeJsonFileSyncSafe } from '../watcher/tempJsonFile.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const AUTO_PAUSE_START_WAIT_MS = 800
const RUN_ONCE_TIMEOUT_MS = 15000

const MECHANIC_ABNORMAL_STOP_CODES = new Set([
  'card_lost',
  'stagnant',
  'screen_clipped',
  'frame_expired',
  'result_unknown',
  'missing_currency',
  'occlusion_conflict',
  'ambiguous_cards',
  'window_changed',
  'cursor_read_failed',
  'ocr_failed',
  'runtime_error',
  'unexpected_decision',
  'process_exited'
])

const MECHANIC_HARVEST_KIND_RE = /根[须鬚]|原始|[鲜鮮]活|活性|野性|荒野|荒林鬼[灵靈]|灌木|[丛叢]|[种種]子|花园|花園|庄园|莊園|神[圣聖][动動植]物|命能|花[苞蕾]|藤蔓|harvest|primal|vivid|wild|brambles?|plot|seed|pod|bulb|grain|maw|vine|crop|grove|sacred\s*(?:fauna|flora)|lifeforce|flora/i
const MECHANIC_STRONGBOX_KIND_RE = /保[险險]箱|[宝寶]箱|箱子|藏[宝寶]|强[盜盗]|奥术|奧術|制图|製圖|珠宝|珠寶|命运|命運|锁箱|内含|內含|丝缕|絲縷|(?:寒冰|冰霜)新星|引爆(?:周[围圍][尸屍][体體]|附近的[灵靈]柩)|召[唤喚]魔侍|[开開][启啟][后後][将將]你(?:冰[冻凍]|[点點]燃)|施放(?:[闪閃][电電]|烈炎|烈焰)[风風]暴|[释釋]放腐[蚀蝕]地面|[开開][启啟][时時][复復]活附近已死亡的怪物|[启啟][动動][时時]施放一[种種][随隨][机機]魔[蛊蠱]|流[亡放]者|(?:由|被).*(?:魔法|稀有|流[亡放]者|怪物).*守[卫衛护護]|(?:^|\s)(?:爆炸|explodes)(?:\s|$)|strongbox|lockbox|arcanist|artisan|cartographer|diviner|gemcutter|jeweller|ornate|armourer|blacksmith|operative|chemist|researcher|chest|coffer|cache|vault|contained\s+(?:items?|gems?)|only\s+contains|contains\s+(?:\d+\s+|an?\s+)?(?:additional|extra)|guarded\s+by\s+(?:\d+\s+|a\s+)?(?:stream|pack|packs|rogue\s+exiles?|rare|magic)|detonates\s+nearby\s+corpses|casts\s+(?:ice\s+nova|lightning\s+storm|firestorm|a\s+random\s+hex\s+curse)|summons\s+skeletons|(?:freezes|ignites)\s+you\s+when\s+activated|spreads\s+caustic\s+ground|revives\s+nearby\s+dead\s+monsters/i
const MECHANIC_ESSENCE_KIND_RE = /精髓|精华|精華|essence|remnant/i

export function inferMechanicKindFromStatus(payload = {}) {
  const obs = payload?.observation || payload?.lastObservation || null
  if (!obs || typeof obs !== 'object') return 'unknown'
  const lines = [
    ...(Array.isArray(obs.titleLines) ? obs.titleLines : []),
    ...(Array.isArray(obs.guardLines) ? obs.guardLines : []),
    ...(Array.isArray(obs.affixLines) ? obs.affixLines : [])
  ]
  const joined = lines.filter(Boolean).join(' ')
  if (!joined) return 'unknown'
  if (MECHANIC_HARVEST_KIND_RE.test(joined)) return 'harvest'
  if (MECHANIC_STRONGBOX_KIND_RE.test(joined)) return 'strongbox'
  if (MECHANIC_ESSENCE_KIND_RE.test(joined)) return 'essence'
  return 'unknown'
}

export function buildMechanicStopTelemetryPayload(payload = {}) {
  if (!payload || payload.event !== 'stopped') return null
  const rawCode = String(payload.stopCode || payload.lastStopCode || '').trim().toLowerCase()
  if (!rawCode || !MECHANIC_ABNORMAL_STOP_CODES.has(rawCode)) return null
  const mechanicKind = inferMechanicKindFromStatus(payload)
  return {
    moduleKey: 'mechanics_roll',
    errorCode: `MECHANIC_STOP_${rawCode.toUpperCase()}`,
    message: `玩法洗词异常停机 [stopCode=${rawCode}, mechanic=${mechanicKind}]`,
    stage: 'mechanic_roller_stop'
  }
}

let potionProcess = null
let loopProcess = null
let portalProcess = null
let startingPotion = null
let startingLoop = null
let startingPortal = null
let upgradingPotion = false
let upgradingLoop = false
let processTools = null
let clientEventsService = null
let unsubscribeClientEvents = null
let unsubscribeClientEventStream = null
let disposeElevatedConnected = null
let combatServerProvider = null
let playerDeadPaused = false
const retiredCombatProcesses = new WeakSet()
let potionConfigPath = ''
let potionConfigRevision = 0
let latestPotionConfig = null
let loopConfigPath = ''
let loopConfigRevision = 0
let latestLoopConfig = null
let runtimeWriteSequence = 0
const lastWrittenMtimeMs = new Map()
let latestAutomationTiming = pythonAutomationTiming()
let latestNormalizedAutomationTiming = normalizeAutomationTiming()
let autoPauseInSafeZone = true
let latestAreaGate = createDefaultCombatAreaGate()
let mechanicRollerManager = null
let combatFeatureUsage = null

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isAlive(processRef) {
  return Boolean(processRef && !processRef.killed && processRef.exitCode === null)
}

function resolveCombatScriptPath() {
  const candidates = app?.isPackaged
    ? [
        path.join(process.resourcesPath || '', 'combat_assist_template.py'),
        path.join(process.resourcesPath || '', 'app.asar.unpacked', 'src', 'assets', 'scripts', 'combat_assist_template.py')
      ]
    : [
        path.resolve(moduleDir, '../../../src/assets/scripts/combat_assist_template.py'),
        ...(typeof app?.getAppPath === 'function' ? [path.join(app.getAppPath(), 'src/assets/scripts/combat_assist_template.py')] : [])
      ]
  const found = candidates.find(candidate => candidate && fs.existsSync(candidate))
  if (!found) throw new Error('战斗辅助脚本不存在')
  return found
}

function sendStatus(window, payload) {
  const mainWindow = window?.getMainWindow?.()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('combat-status', payload)
  }
}

function areaGatesEqual(left, right) {
  return Boolean(left?.paused) === Boolean(right?.paused) &&
    String(left?.reason || '') === String(right?.reason || '') &&
    String(left?.areaId || '') === String(right?.areaId || '') &&
    String(left?.areaName || '') === String(right?.areaName || '') &&
    String(left?.warning || '') === String(right?.warning || '')
}

function resolveServerId() {
  try {
    const ctx = typeof combatServerProvider?.getContext === 'function'
      ? combatServerProvider.getContext()
      : (combatServerProvider?.context || combatServerProvider)
    return ctx?.id === 'international' ? 'international' : 'cn'
  } catch {
    return 'cn'
  }
}

function readAreaGate(enabled = autoPauseInSafeZone) {
  const snapshot = clientEventsService?.snapshot?.() || null
  const context = clientEventsService?.currentContext?.() || null
  return evaluateCombatAreaGate({
    enabled,
    clientState: snapshot?.state || 'stopped',
    gameState: snapshot?.gameState || 'unknown',
    gameStateReason: snapshot?.gameStateReason || '',
    areaId: context?.areaId || '',
    playerDead: playerDeadPaused
  })
}

function readPortalSafeZoneGate() {
  const snapshot = clientEventsService?.snapshot?.() || null
  const context = clientEventsService?.currentContext?.() || null
  const areaGate = evaluateCombatAreaGate({
    enabled: true,
    clientState: snapshot?.state || 'stopped',
    gameState: snapshot?.gameState || 'unknown',
    gameStateReason: snapshot?.gameStateReason || '',
    areaId: context?.areaId || '',
    playerDead: false
  })
  const blocked = areaGate.reason === 'safe-zone'
  return {
    blocked,
    reason: blocked ? 'safe-zone' : areaGate.reason,
    areaId: areaGate.areaId || '',
    areaName: areaGate.areaName || '',
    areaGate
  }
}

export function handlePortalHotkeyInSafeZone({ shortcutBackend = '' } = {}) {
  const portalGate = readPortalSafeZoneGate()
  if (!portalGate.blocked) return { handled: false }
  const areaLabel = portalGate.areaName || portalGate.areaId || '安全区'
  const backendLabel = shortcutBackend ? `，热键源: ${shortcutBackend}` : ''
  console.info(`[combat] 当前位于安全区（${areaLabel}），已静默跳过一键回城${backendLabel}`)
  return {
    handled: true,
    skipped: true,
    reason: 'safe-zone',
    areaId: portalGate.areaId,
    areaName: portalGate.areaName,
    areaGate: portalGate.areaGate
  }
}

async function ensureClientEventsForAutoPause({ waitMs = 0 } = {}) {
  if (!autoPauseInSafeZone || !clientEventsService?.ensureStarted) return
  const snapshot = clientEventsService.snapshot?.()
  if (snapshot?.enabled && ['started', 'resyncing'].includes(snapshot.state)) return
  const pending = Promise.resolve().then(() => clientEventsService.ensureStarted()).catch(() => null)
  if (waitMs > 0) {
    await Promise.race([
      pending,
      new Promise(resolve => {
        const timer = setTimeout(resolve, waitMs)
        timer.unref?.()
      })
    ])
  }
}

function ensureMonotonicMtime(filePath) {
  try {
    const stat = fs.statSync(filePath)
    const prevMs = lastWrittenMtimeMs.get(filePath) || 0
    let nextMs = Math.ceil(stat.mtimeMs)
    if (nextMs <= prevMs) {
      nextMs = prevMs + 20
      const nextDate = new Date(nextMs)
      fs.utimesSync(filePath, nextDate, nextDate)
      try {
        const updated = fs.statSync(filePath)
        nextMs = Math.max(nextMs, Math.ceil(updated.mtimeMs))
      } catch {
        // 忽略二次 stat 失败
      }
    }
    lastWrittenMtimeMs.set(filePath, nextMs)
  } catch {
    // 兼容轻量 mock 文件系统或文件被瞬时移除
  }
}

function writeJsonAtomically(filePath, value) {
  const writtenPath = writeJsonFileSyncSafe(filePath, value)
  ensureMonotonicMtime(writtenPath)
  return writtenPath
}

function combatRuntimeConfig(config, timing = latestAutomationTiming, areaGate = latestAreaGate) {
  runtimeWriteSequence += 1
  const serverId = resolveServerId()
  const speedSnapshot = typeof sharedAutomationSpeedProfileService !== 'undefined'
    ? sharedAutomationSpeedProfileService.getSnapshot({ operationType: 'combat' })
    : { environmentKey: 'default', profile: null }
  const scopedCalibration = typeof getAutoFlaskServerCalibration === 'function'
    ? getAutoFlaskServerCalibration(config?.autoFlask, serverId)
    : (config?.autoFlask?.calibrationsByServer?.[serverId] ?? config?.autoFlask?.calibration ?? null)
  const runtimeAutoFlask = config?.autoFlask && typeof config.autoFlask === 'object'
    ? { ...config.autoFlask, calibration: scopedCalibration }
    : config?.autoFlask
  return {
    ...config,
    ...(runtimeAutoFlask !== undefined ? { autoFlask: runtimeAutoFlask } : {}),
    ...timing,
    server_id: serverId,
    environment_key: speedSnapshot.environmentKey,
    ...(speedSnapshot.profile ? { adaptive_profile: speedSnapshot.profile } : {}),
    paused_by_area: Boolean(areaGate?.paused),
    paused_by_death: areaGate?.reason === 'player-dead',
    _revision: runtimeWriteSequence
  }
}

function writeActiveConfigsWithAreaGate(nextGate) {
  const targets = [
    [potionConfigPath, latestPotionConfig],
    [loopConfigPath, latestLoopConfig]
  ].filter(([configPath, config]) => configPath && config)
  for (const [configPath, config] of targets) {
    try {
      writeJsonAtomically(configPath, combatRuntimeConfig(config, latestAutomationTiming, nextGate))
    } catch {
      // 单次配置同步失败不中断主进程监听
    }
  }
}

function clearPlayerDeadPause({ emitIfChanged = true } = {}) {
  if (!playerDeadPaused) return false
  playerDeadPaused = false
  if (emitIfChanged) syncAreaGate({ forceEmit: true })
  return true
}

function handleClientLogEvent(event) {
  if (!event || typeof event !== 'object') return
  if (event.type === 'player-death') {
    if (event.recovered === true) return
    const hasCombatActive = isAlive(potionProcess) || isAlive(loopProcess) || Boolean(startingPotion) || Boolean(startingLoop)
    if (!hasCombatActive) return
    if (!playerDeadPaused) {
      playerDeadPaused = true
      syncAreaGate({ forceEmit: true })
    }
    return
  }
  if (event.type === 'area-entered') {
    clearPlayerDeadPause({ emitIfChanged: true })
    return
  }
  if (event.type === 'game-state' && (event.state === 'disconnected' || event.state === 'loading')) {
    clearPlayerDeadPause({ emitIfChanged: true })
  }
}

function handlePotionRuntimeStatus(window, status) {
  if (status?.event === 'flask_bar_active' && playerDeadPaused) {
    clearPlayerDeadPause({ emitIfChanged: true })
  }
  sendStatus(window, status)
}

function syncAreaGate({ forceEmit = false, rewriteConfigs = true } = {}) {
  const nextGate = readAreaGate(autoPauseInSafeZone)
  const changed = !areaGatesEqual(latestAreaGate, nextGate)
  latestAreaGate = nextGate
  if (changed && rewriteConfigs) {
    writeActiveConfigsWithAreaGate(nextGate)
  }
  if (changed || forceEmit) {
    sendStatus(processTools?.window, { event: 'area-gate', areaGate: nextGate })
  }
  return nextGate
}

async function resolvePythonPathAsync(python) {
  if (typeof python?.resolvePythonRuntimeAsync === 'function') {
    const runtime = await python.resolvePythonRuntimeAsync()
    return runtime?.ready && runtime?.path ? runtime.path : null
  }
  return python?.detectPythonPath?.() || null
}

function spawnCombatProcess({ pythonPath = '', mode, config, suffix, origin, forceElevated = false, onStatus, onFailed, onClosed }) {
  const resolvedPythonPath = pythonPath || processTools.python.detectPythonPath()
  if (!resolvedPythonPath) throw new Error('未找到Python可执行文件')
  const { scriptPath, configPath } = prepareFiles(processTools.fileWatcher, config, suffix)
  const child = spawnOperationProcess({
    operationId: 'combat.assist',
    pythonPath: resolvedPythonPath,
    scriptPath,
    args: ['--mode', mode, '--config', configPath],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    stdin: 'ignore',
    ...(forceElevated ? { forceElevated: true } : {}),
    fallbackSpawn: spawn
  })
  const send = payload => onStatus(origin ? { ...payload, origin } : payload)
  const parseOutput = createEventLineParser(
    event => {
      if (retiredCombatProcesses.has(child)) return
      send({ running: true, ...event })
    },
    () => {}
  )
  child.stdout?.on('data', parseOutput)
  child.stderr?.on('data', data => {
    if (retiredCombatProcesses.has(child)) return
    const message = String(data).trim()
    if (message) send({ running: true, event: 'error', error: message })
  })
  child.on('error', error => {
    if (retiredCombatProcesses.has(child)) return
    onFailed(error, child)
  })
  child.on('close', code => {
    parseOutput.flush()
    if (retiredCombatProcesses.has(child)) return
    onClosed(code, child)
  })
  return { child, configPath }
}

async function hotUpgradeCombatProcess({
  mode,
  suffix,
  origin,
  getProcess,
  setProcess,
  getLatestConfig,
  setConfigPath,
  isStarting,
  isUpgrading,
  setUpgrading
}) {
  if (process.platform !== 'win32' || !processTools) return false
  if (isStarting() || isUpgrading()) return false
  const current = getProcess()
  const config = getLatestConfig()
  if (!isAlive(current) || !config || current.isRemoteElevated === true || current.intendedElevated === true) {
    return false
  }
  setUpgrading(true)
  retiredCombatProcesses.add(current)
  try {
    await stopPythonProcess(current, {
      killTree: pid => processTools?.python?.killPythonProcessTree?.(pid),
      releaseModifiers: true
    })
    // 若热升级期间用户已主动停止，则不再拉起新进程
    if (getProcess() !== current) return false
    const pythonPath = await resolvePythonPathAsync(processTools?.python)
    if (getProcess() !== current) return false
    if (!pythonPath) throw new Error('未找到Python可执行文件')
    const effectiveConfig = getLatestConfig() || config
    const areaGate = syncAreaGate({ rewriteConfigs: false })
    const window = processTools.window
    const handle = spawnCombatProcess({
      pythonPath,
      mode,
      config: combatRuntimeConfig(effectiveConfig, latestAutomationTiming, areaGate),
      suffix,
      origin,
      forceElevated: true,
      onStatus: status => (mode === 'potion' ? handlePotionRuntimeStatus(window, status) : sendStatus(window, status)),
      onFailed: (error, proc) => {
        if (getProcess() !== proc) return
        setProcess(null)
        sendStatus(window, { running: false, ...(origin ? { origin } : {}), event: 'error', error: error.message })
      },
      onClosed: (code, proc) => {
        if (getProcess() !== proc) return
        setProcess(null)
        sendStatus(window, { running: false, ...(origin ? { origin } : {}), event: 'stopped', code })
      }
    })
    setProcess(handle.child)
    setConfigPath(handle.configPath)
    sendStatus(window, {
      running: true,
      ...(origin ? { origin } : {}),
      event: 'starting',
      processId: handle.child.pid,
      areaGate
    })
    return true
  } catch (error) {
    if (getProcess() === current) {
      setProcess(null)
      sendStatus(processTools?.window, {
        running: false,
        ...(origin ? { origin } : {}),
        event: 'error',
        error: error?.message || '高权限战斗辅助热升级失败'
      })
    }
    return false
  } finally {
    setUpgrading(false)
  }
}

function bindElevatedBrokerHotUpgrade(broker) {
  disposeElevatedConnected?.()
  disposeElevatedConnected = null
  const targetBroker = broker || (typeof getElevatedAutomation === 'function' ? getElevatedAutomation() : null)
  if (!targetBroker || typeof targetBroker.on !== 'function') return
  const onConnected = () => {
    if (process.platform !== 'win32') return
    if (targetBroker.currentElevatedCache === true) return
    void hotUpgradeCombatProcess({
      mode: 'potion',
      suffix: 'potion',
      origin: '',
      getProcess: () => potionProcess,
      setProcess: next => { potionProcess = next },
      getLatestConfig: () => latestPotionConfig,
      setConfigPath: next => { potionConfigPath = next },
      isStarting: () => Boolean(startingPotion),
      isUpgrading: () => upgradingPotion,
      setUpgrading: next => { upgradingPotion = next }
    })
    void hotUpgradeCombatProcess({
      mode: 'loop',
      suffix: 'loop',
      origin: 'loop',
      getProcess: () => loopProcess,
      setProcess: next => { loopProcess = next },
      getLatestConfig: () => latestLoopConfig,
      setConfigPath: next => { loopConfigPath = next },
      isStarting: () => Boolean(startingLoop),
      isUpgrading: () => upgradingLoop,
      setUpgrading: next => { upgradingLoop = next }
    })
  }
  targetBroker.on('connected', onConnected)
  disposeElevatedConnected = () => {
    targetBroker.removeListener?.('connected', onConnected)
    targetBroker.off?.('connected', onConnected)
  }
}

async function stopCombatProcess(processRef, clear, statusPayload, errorMessage) {
  if (!isAlive(processRef)) {
    clear(processRef)
    return { success: true, stopped: false, alreadyStopped: true }
  }
  const target = processRef
  retiredCombatProcesses.add(target)
  let success = await stopPythonProcess(target, {
    killTree: pid => processTools?.python?.killPythonProcessTree?.(pid),
    releaseModifiers: true
  })
  if (!success && !isAlive(target)) success = true
  if (success) {
    clear(target)
    if (statusPayload) sendStatus(processTools?.window, statusPayload)
  } else {
    retiredCombatProcesses.delete(target)
  }
  return success
    ? { success: true, stopped: true }
    : { success: false, stopped: false, error: errorMessage }
}

export function stopPotionAutomation() {
  clearPlayerDeadPause({ emitIfChanged: false })
  if (startingPotion && !isAlive(potionProcess)) {
    startingPotion.cancelled = true
    return Promise.resolve({ success: true, stopped: true })
  }
  if (startingPotion) startingPotion.cancelled = true
  return stopCombatProcess(
    potionProcess,
    target => { if (!target || potionProcess === target) potionProcess = null },
    { running: false, event: 'stopped', areaGate: syncAreaGate({ rewriteConfigs: false }) },
    '停止自动喝药进程失败'
  )
}

export function stopLoopAutomation() {
  if (!isAlive(potionProcess) && !startingPotion) {
    clearPlayerDeadPause({ emitIfChanged: false })
  }
  if (startingLoop && !isAlive(loopProcess)) {
    startingLoop.cancelled = true
    return Promise.resolve({ success: true, stopped: true })
  }
  if (startingLoop) startingLoop.cancelled = true
  return stopCombatProcess(
    loopProcess,
    target => { if (!target || loopProcess === target) loopProcess = null },
    { running: false, origin: 'loop', event: 'stopped', areaGate: syncAreaGate({ rewriteConfigs: false }) },
    '停止主动触发进程失败'
  )
}

export function stopPortalAutomation() {
  if (startingPortal && !portalProcess) {
    startingPortal.cancelled = true
    return Promise.resolve({ success: true, stopped: true })
  }
  return stopCombatProcess(
    portalProcess,
    target => { if (!target || portalProcess === target) portalProcess = null },
    null,
    '停止一键回城进程失败'
  )
}

export function stopMechanicRollerAutomation(reason = 'shortcut') {
  if (!mechanicRollerManager) return Promise.resolve({ success: true, stopped: false, alreadyStopped: true })
  return mechanicRollerManager.emergencyStop(reason)
}

export function prewarmMechanicRollerAutomation(options = {}) {
  if (!mechanicRollerManager) return Promise.resolve({ success: false, prewarmed: false, skipped: true })
  return mechanicRollerManager.prewarm(options)
}

export function shutdownMechanicRollerAutomation() {
  if (!mechanicRollerManager) return Promise.resolve({ success: true, status: { status: 'idle', running: false, workerReady: false, workerWarming: false, processId: null } })
  return mechanicRollerManager.shutdown()
}

export function refreshMechanicRollerLanguage(languageContext = {}) {
  if (!mechanicRollerManager || typeof mechanicRollerManager.refreshLanguage !== 'function') {
    return { success: true, refreshed: false, workerAlive: false }
  }
  return mechanicRollerManager.refreshLanguage(languageContext)
}

export function toggleMechanicRollerFromHotkey({ shortcutBackend = '' } = {}) {
  if (!mechanicRollerManager || typeof mechanicRollerManager.toggleFromHotkey !== 'function') {
    return { handled: false }
  }
  return mechanicRollerManager.toggleFromHotkey({
    shortcutBackend,
    onStarted: () => {
      try { combatFeatureUsage?.record?.({ featureId: 'mechanic_roller' }) } catch { /* ignore telemetry failure */ }
    }
  })
}

export function updateCombatAutomationTiming(value = {}) {
  const normalized = normalizeAutomationTiming(value)
  const candidate = pythonAutomationTiming(normalized)
  const previous = latestAutomationTiming
  const written = []
  const targets = [
    [potionConfigPath, latestPotionConfig],
    [loopConfigPath, latestLoopConfig]
  ].filter(([configPath, config]) => configPath && config)
  try {
    for (const [configPath, config] of targets) {
      writeJsonAtomically(configPath, combatRuntimeConfig(config, candidate, latestAreaGate))
      written.push([configPath, config])
    }
    latestAutomationTiming = candidate
    latestNormalizedAutomationTiming = normalized
    mechanicRollerManager?.updateAutomationTiming?.(normalized)
    if (targets.some(([configPath]) => configPath === potionConfigPath)) potionConfigRevision += 1
    if (targets.some(([configPath]) => configPath === loopConfigPath)) loopConfigRevision += 1
    return normalized
  } catch (error) {
    for (const [configPath, config] of written) {
      try {
        writeJsonAtomically(configPath, combatRuntimeConfig(config, previous, latestAreaGate))
      } catch (rollbackError) {
        console.warn('[combat] 回滚战斗辅助时序配置失败:', rollbackError?.message || rollbackError)
      }
    }
    throw error
  }
}

function normalizeValidPotionConfig(value) {
  const config = normalizeCombatAssist(value)
  const validate = typeof validatePotionEngineConfig === 'function' ? validatePotionEngineConfig : validatePotionAssist
  const validation = validate(config)
  if (!validation.isValid) throw new Error(validation.errors[0] || '战斗辅助配置无效')
  return config
}

function normalizePotionConfig(value) {
  return normalizeCombatAssist(value)
}

function normalizeValidLoopConfig(value) {
  return normalizeCombatAssist(value)
}

function prepareFiles(fileWatcher, config, suffix) {
  const filePaths = fileWatcher.getFilePaths()
  const scriptPath = resolveCombatScriptPath()
  const configPath = path.join(filePaths.tempDir, `combat_${suffix}_config.json`)
  fs.mkdirSync(filePaths.tempDir, { recursive: true })
  writeJsonAtomically(configPath, config)
  return { scriptPath, configPath }
}

function runOnce(pythonPath, scriptPath, mode, configPath, { timeoutMs = RUN_ONCE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const child = mode === 'portal'
      ? spawnOperationProcess({
          operationId: 'combat.assist',
          pythonPath,
          scriptPath,
          args: ['--mode', mode, '--config', configPath],
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdin: 'ignore',
          fallbackSpawn: spawn
        })
      : spawn(pythonPath, [scriptPath, '--mode', mode, '--config', configPath], {
          shell: false,
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdio: ['ignore', 'pipe', 'pipe']
        })
    if (mode === 'portal') portalProcess = child

    const stdout = createTailBuffer()
    const stderr = createTailBuffer()
    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (mode === 'portal' && portalProcess === child) portalProcess = null
      resolve(payload)
    }

    const timer = setTimeout(() => {
      void stopPythonProcess(child, {
        killTree: pid => processTools?.python?.killPythonProcessTree?.(pid),
        releaseModifiers: true
      })
      finish({ success: false, error: '操作执行超时，已强制中止进程', child })
    }, Math.max(1000, Number(timeoutMs) || RUN_ONCE_TIMEOUT_MS))
    timer.unref?.()

    child.stdout?.on('data', data => stdout.append(data))
    child.stderr?.on('data', data => stderr.append(data))
    child.on('error', error => finish({ success: false, error: error.message, child }))
    child.on('close', code => {
      const lines = stdout.toString().trim().split(/\r?\n/).filter(Boolean)
      let result = null
      try {
        result = lines.length ? JSON.parse(lines.at(-1)) : null
      } catch {
        result = null
      }
      finish({
        ...(result || {}),
        success: result?.success ?? code === 0,
        error: result?.error || stderr.toString().trim(),
        child
      })
    })
  })
}

export function registerCombatHandlers(python, window, fileWatcher, { clientEvents = null, automationLock = null, mechanicFeedbackOverlay = null, elevatedAutomation = null, featureUsage = null, onboardingTelemetry = null, errorDiagnostics = null, affixPatch = null, server = null, canUseFeature = null } = {}) {
  processTools = { python, window, fileWatcher }
  combatFeatureUsage = featureUsage || null
  combatServerProvider = server || null
  playerDeadPaused = false
  unsubscribeClientEvents?.()
  unsubscribeClientEventStream?.()
  clientEventsService = clientEvents || null
  unsubscribeClientEvents = clientEventsService?.onSnapshot?.(() => {
    syncAreaGate()
  }) || null
  unsubscribeClientEventStream = clientEventsService?.onEvent?.(event => {
    handleClientLogEvent(event)
  }) || null
  bindElevatedBrokerHotUpgrade(elevatedAutomation)
  latestAreaGate = readAreaGate(autoPauseInSafeZone)
  const resolvedCanUseFeature = typeof canUseFeature === 'function'
    ? canUseFeature
    : (server
        ? () => {
            const ctx = typeof server.getContext === 'function' ? server.getContext() : (server.context || server)
            if (!ctx) return true
            if (ctx.id === 'cn') return true
            return ctx.capabilities?.combat?.gameInputAvailable === true
          }
        : null)
  mechanicRollerManager = typeof MapMechanicRollerManager === 'function'
    ? new MapMechanicRollerManager({
        python,
        automationLock,
        feedbackOverlay: mechanicFeedbackOverlay,
        ...(elevatedAutomation ? { elevatedAutomation } : {}),
        ...(resolvedCanUseFeature ? { canUseFeature: resolvedCanUseFeature } : {}),
        onStatus: payload => {
          if (payload?.event === 'error') {
            try {
              void errorDiagnostics?.recordRuntimeError?.({
                moduleKey: 'mechanics_roll',
                errorCode: payload?.errorCode || payload?.stopCode || 'SCRIPT_ERROR',
                message: payload?.error || payload?.reason || payload?.stopReason || '玩法洗词脚本异常停机',
                stage: 'mechanic_roller_script'
              })
            } catch { /* ignore telemetry failure */ }
          } else if (payload?.event === 'stopped') {
            try {
              const stopTelemetry = buildMechanicStopTelemetryPayload(payload)
              if (stopTelemetry) {
                void errorDiagnostics?.recordRuntimeError?.(stopTelemetry)
              }
            } catch { /* ignore telemetry failure */ }
          }
          if (payload?.event === 'error' && shouldRecordMechanicOcrFailure(payload)) {
            try {
              const reason = payload?.errorCode || payload?.stopCode || 'ocr_failed'
              if (typeof onboardingTelemetry?.recordOcrFailure === 'function') {
                onboardingTelemetry.recordOcrFailure('mechanicRoller', reason)
              } else {
                onboardingTelemetry?.recordError?.('OCR_FAILED')
              }
            } catch { /* ignore telemetry failure */ }
          }
          if (payload?.event === 'affix_patch_hint' && payload.affixPatchHint) {
            try { affixPatch?.reportRuntimeOcrGreenMask?.(payload.affixPatchHint) } catch { /* ignore affix patch attribution failure */ }
          }
          const mainWindow = window?.getMainWindow?.()
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('combat-mechanic-roll-status', payload)
          }
        },
        appInfo: () => ({
          isPackaged: Boolean(app?.isPackaged),
          resourcesPath: process.resourcesPath || '',
          appPath: typeof app?.getAppPath === 'function' ? app.getAppPath() : ''
        }),
        diagnosticLogPath: typeof app?.getPath === 'function'
          ? path.join(app.getPath('userData'), 'logs', 'mechanic-roller-diagnostics.jsonl')
          : ''
      })
    : null
  mechanicRollerManager?.updateAutomationTiming?.(latestNormalizedAutomationTiming)

  ipcMain.handle('combat-start-potion', async (_event, payload) => {
    if (!isPlainObject(payload) || !isPlainObject(payload.config)) {
      return { success: false, error: '自动喝药配置参数无效' }
    }
    if (isAlive(potionProcess)) {
      return { success: true, alreadyRunning: true, processId: potionProcess.pid, areaGate: syncAreaGate({ rewriteConfigs: false }) }
    }
    if (startingPotion) {
      return { success: false, busy: true, error: '自动喝药正在启动中，请勿重复触发' }
    }
    const startToken = { cancelled: false }
    startingPotion = startToken
    try {
      playerDeadPaused = false
      const initialConfig = normalizeValidPotionConfig(payload.config)
      const startRevision = potionConfigRevision
      latestAutomationTiming = pythonAutomationTiming(payload.automationTiming)
      autoPauseInSafeZone = initialConfig.autoPauseInSafeZone !== false
      await ensureClientEventsForAutoPause({ waitMs: AUTO_PAUSE_START_WAIT_MS })
      if (startToken.cancelled) {
        return { success: false, cancelled: true, code: 'EMERGENCY_STOPPED', error: '自动喝药已停止' }
      }
      if (isAlive(potionProcess)) {
        return { success: true, alreadyRunning: true, processId: potionProcess.pid, areaGate: syncAreaGate({ rewriteConfigs: false }) }
      }
      const pythonPath = await resolvePythonPathAsync(processTools?.python)
      if (startToken.cancelled) {
        return { success: false, cancelled: true, code: 'EMERGENCY_STOPPED', error: '自动喝药已停止' }
      }
      if (!pythonPath) throw new Error('未找到Python可执行文件')
      // 等待期间若并发收到 combat-update-potion-config，优先采用最新配置，避免旧启动参数反写覆盖
      const config = potionConfigRevision > startRevision && latestPotionConfig
        ? normalizeValidPotionConfig(latestPotionConfig)
        : initialConfig
      autoPauseInSafeZone = config.autoPauseInSafeZone !== false
      const areaGate = syncAreaGate({ forceEmit: true, rewriteConfigs: false })
      const handle = spawnCombatProcess({
        pythonPath,
        mode: 'potion',
        config: combatRuntimeConfig(config, latestAutomationTiming, areaGate),
        suffix: 'potion',
        onStatus: status => handlePotionRuntimeStatus(window, status),
        onFailed: (error, proc) => {
          if (potionProcess !== proc) return
          potionProcess = null
          try {
            void errorDiagnostics?.recordRuntimeError?.({
              moduleKey: 'flask',
              errorCode: error?.code || 'SCRIPT_ERROR',
              error,
              stage: 'potion_script'
            })
          } catch { /* ignore telemetry failure */ }
          sendStatus(window, { running: false, event: 'error', error: error.message })
        },
        onClosed: (code, proc) => {
          if (potionProcess !== proc) return
          potionProcess = null
          sendStatus(window, { running: false, event: 'stopped', code })
        }
      })
      potionProcess = handle.child
      potionConfigPath = handle.configPath
      latestPotionConfig = config
      potionConfigRevision += 1
      sendStatus(window, { running: true, event: 'starting', processId: potionProcess.pid, areaGate })
      return { success: true, processId: potionProcess.pid, config, revision: potionConfigRevision, areaGate }
    } catch (error) {
      if (!isAlive(potionProcess)) potionProcess = null
      return { success: false, error: error.message }
    } finally {
      if (startingPotion === startToken) startingPotion = null
    }
  })

  ipcMain.handle('combat-stop-potion', stopPotionAutomation)

  ipcMain.handle('combat-get-potion-status', async () => ({
    running: isAlive(potionProcess),
    processId: isAlive(potionProcess) ? potionProcess.pid : null,
    revision: potionConfigRevision,
    areaGate: syncAreaGate({ rewriteConfigs: false })
  }))

  ipcMain.handle('combat-update-potion-config', async (_event, value) => {
    try {
      const config = normalizePotionConfig(value)
      const previousAutoPause = autoPauseInSafeZone
      autoPauseInSafeZone = config.autoPauseInSafeZone !== false
      if (autoPauseInSafeZone && (!previousAutoPause || isAlive(potionProcess) || isAlive(loopProcess))) {
        void ensureClientEventsForAutoPause({ waitMs: 0 })
      }
      const areaGate = readAreaGate(autoPauseInSafeZone)
      const gateChanged = !areaGatesEqual(latestAreaGate, areaGate)
      latestAreaGate = areaGate
      const configPath = potionConfigPath || path.join(fileWatcher.getFilePaths().tempDir, 'combat_potion_config.json')
      fs.mkdirSync(path.dirname(configPath), { recursive: true })
      writeJsonAtomically(configPath, combatRuntimeConfig(config, latestAutomationTiming, areaGate))
      potionConfigPath = configPath
      latestPotionConfig = config
      potionConfigRevision += 1
      if (gateChanged && loopConfigPath && latestLoopConfig) {
        try {
          writeJsonAtomically(loopConfigPath, combatRuntimeConfig(latestLoopConfig, latestAutomationTiming, areaGate))
        } catch (syncError) {
          console.warn('[combat] 同步循环按键安全区状态失败:', syncError?.message || syncError)
        }
      }
      if (gateChanged || autoPauseInSafeZone !== previousAutoPause) {
        sendStatus(window, { event: 'area-gate', areaGate })
      }
      return {
        success: true,
        config: structuredClone(latestPotionConfig),
        revision: potionConfigRevision,
        running: isAlive(potionProcess),
        areaGate
      }
    } catch (error) {
      return { success: false, error: error.message || String(error), revision: potionConfigRevision }
    }
  })

  ipcMain.handle('combat-start-loop', async (_event, payload) => {
    if (!isPlainObject(payload) || !isPlainObject(payload.config)) {
      return { success: false, error: '循环按键配置参数无效' }
    }
    if (isAlive(loopProcess)) {
      return { success: true, alreadyRunning: true, processId: loopProcess.pid, areaGate: syncAreaGate({ rewriteConfigs: false }) }
    }
    if (startingLoop) {
      return { success: false, busy: true, error: '循环按键正在启动中，请勿重复触发' }
    }
    const startToken = { cancelled: false }
    startingLoop = startToken
    try {
      playerDeadPaused = false
      const initialConfig = normalizeValidLoopConfig(payload.config)
      const startRevision = loopConfigRevision
      latestAutomationTiming = pythonAutomationTiming(payload.automationTiming)
      const initialValidation = validateLoopAssist(initialConfig)
      if (!initialValidation.isValid) throw new Error(initialValidation.errors[0] || '循环按键配置无效')
      autoPauseInSafeZone = initialConfig.autoPauseInSafeZone !== false
      await ensureClientEventsForAutoPause({ waitMs: AUTO_PAUSE_START_WAIT_MS })
      if (startToken.cancelled) {
        return { success: false, cancelled: true, code: 'EMERGENCY_STOPPED', error: '循环按键已停止' }
      }
      if (isAlive(loopProcess)) {
        return { success: true, alreadyRunning: true, processId: loopProcess.pid, areaGate: syncAreaGate({ rewriteConfigs: false }) }
      }
      const pythonPath = await resolvePythonPathAsync(processTools?.python)
      if (startToken.cancelled) {
        return { success: false, cancelled: true, code: 'EMERGENCY_STOPPED', error: '循环按键已停止' }
      }
      if (!pythonPath) throw new Error('未找到Python可执行文件')
      // 等待期间若并发收到 combat-update-loop-config，优先采用最新配置，避免旧启动参数反写覆盖
      const config = loopConfigRevision > startRevision && latestLoopConfig
        ? normalizeValidLoopConfig(latestLoopConfig)
        : initialConfig
      const validation = validateLoopAssist(config)
      if (!validation.isValid) throw new Error(validation.errors[0] || '循环按键配置无效')
      autoPauseInSafeZone = config.autoPauseInSafeZone !== false
      const areaGate = syncAreaGate({ forceEmit: true, rewriteConfigs: false })
      const handle = spawnCombatProcess({
        pythonPath,
        mode: 'loop',
        config: combatRuntimeConfig(config, latestAutomationTiming, areaGate),
        suffix: 'loop',
        origin: 'loop',
        onStatus: status => sendStatus(window, status),
        onFailed: (error, proc) => {
          if (loopProcess !== proc) return
          loopProcess = null
          try {
            void errorDiagnostics?.recordRuntimeError?.({
              moduleKey: 'flask',
              errorCode: error?.code || 'SCRIPT_ERROR',
              error,
              stage: 'loop_script'
            })
          } catch { /* ignore telemetry failure */ }
          sendStatus(window, { running: false, origin: 'loop', event: 'error', error: error.message })
        },
        onClosed: (code, proc) => {
          if (loopProcess !== proc) return
          loopProcess = null
          sendStatus(window, { running: false, origin: 'loop', event: 'stopped', code })
        }
      })
      loopProcess = handle.child
      loopConfigPath = handle.configPath
      latestLoopConfig = config
      loopConfigRevision += 1
      sendStatus(window, { running: true, origin: 'loop', event: 'starting', processId: loopProcess.pid, areaGate })
      return { success: true, processId: loopProcess.pid, config, revision: loopConfigRevision, areaGate }
    } catch (error) {
      if (!isAlive(loopProcess)) loopProcess = null
      return { success: false, error: error.message }
    } finally {
      if (startingLoop === startToken) startingLoop = null
    }
  })

  ipcMain.handle('combat-stop-loop', stopLoopAutomation)

  ipcMain.handle('combat-get-loop-status', async () => ({
    running: isAlive(loopProcess),
    processId: isAlive(loopProcess) ? loopProcess.pid : null,
    revision: loopConfigRevision,
    areaGate: syncAreaGate({ rewriteConfigs: false })
  }))

  ipcMain.handle('combat-update-loop-config', async (_event, value) => {
    try {
      const config = normalizeValidLoopConfig(value)
      const previousAutoPause = autoPauseInSafeZone
      autoPauseInSafeZone = config.autoPauseInSafeZone !== false
      if (autoPauseInSafeZone && (!previousAutoPause || isAlive(potionProcess) || isAlive(loopProcess))) {
        void ensureClientEventsForAutoPause({ waitMs: 0 })
      }
      const areaGate = readAreaGate(autoPauseInSafeZone)
      const gateChanged = !areaGatesEqual(latestAreaGate, areaGate)
      latestAreaGate = areaGate
      const configPath = loopConfigPath || path.join(fileWatcher.getFilePaths().tempDir, 'combat_loop_config.json')
      fs.mkdirSync(path.dirname(configPath), { recursive: true })
      writeJsonAtomically(configPath, combatRuntimeConfig(config, latestAutomationTiming, areaGate))
      loopConfigPath = configPath
      latestLoopConfig = config
      loopConfigRevision += 1
      if (gateChanged && potionConfigPath && latestPotionConfig) {
        try {
          writeJsonAtomically(potionConfigPath, combatRuntimeConfig(latestPotionConfig, latestAutomationTiming, areaGate))
        } catch (syncError) {
          console.warn('[combat] 同步自动喝药安全区状态失败:', syncError?.message || syncError)
        }
      }
      if (gateChanged || autoPauseInSafeZone !== previousAutoPause) {
        sendStatus(window, { event: 'area-gate', areaGate })
      }
      return {
        success: true,
        config: structuredClone(latestLoopConfig),
        revision: loopConfigRevision,
        running: isAlive(loopProcess),
        areaGate
      }
    } catch (error) {
      return { success: false, error: error.message || String(error), revision: loopConfigRevision }
    }
  })

  ipcMain.handle('combat-sample-pixel', async (_event, payload) => {
    if (!isPlainObject(payload)) return { success: false, error: '采样参数无效' }
    try {
      const point = { x: Number(payload?.point?.x), y: Number(payload?.point?.y) }
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return { success: false, error: '采样坐标无效' }
      const pythonPath = await resolvePythonPathAsync(python)
      if (!pythonPath) return { success: false, error: '未找到Python可执行文件' }
      const activation = await window.activateGameWindow('combat-sample-pixel')
      if (!activation.success) return { success: false, error: activation.message || window.describeGameActivationFailure(activation), errorCode: activation.code }
      const { scriptPath, configPath } = prepareFiles(fileWatcher, { point }, 'sample')
      const { child: _child, ...result } = await runOnce(pythonPath, scriptPath, 'sample', configPath)
      return result
    } catch (error) {
      return { success: false, error: error.message }
    }
  })

  const PORTAL_LOCK_OWNER = '一键回城'

  ipcMain.handle('combat-execute-portal', async (_event, payload) => {
    if (!isPlainObject(payload) || !isPlainObject(payload.config)) {
      return { success: false, error: '回城配置参数无效' }
    }
    if (isAlive(portalProcess) || startingPortal) {
      return { success: false, busy: true, code: 'AUTOMATION_LOCK_BUSY', lockOwner: PORTAL_LOCK_OWNER, error: '回城流程正在执行' }
    }
    const config = normalizeCombatAssist(payload.config)
    const validation = validatePortalAssist(config)
    if (!validation.isValid) return { success: false, error: validation.errors[0] || '回城配置无效' }
    const portalGate = readPortalSafeZoneGate()
    if (portalGate.blocked) {
      const areaLabel = portalGate.areaName || portalGate.areaId || '安全区'
      console.info(`[combat] 当前位于安全区（${areaLabel}），已静默跳过一键回城`)
      return {
        success: true,
        skipped: true,
        reason: 'safe-zone',
        areaId: portalGate.areaId,
        areaName: portalGate.areaName,
        areaGate: portalGate.areaGate
      }
    }
    const lockGate = automationLock?.acquire?.(PORTAL_LOCK_OWNER) || { success: true }
    if (!lockGate.success) {
      return {
        success: false,
        busy: true,
        code: 'AUTOMATION_LOCK_BUSY',
        lockOwner: lockGate.owner || '',
        error: lockGate.error || `另一项自动化正在运行：${lockGate.owner || '其他任务'}`
      }
    }
    const request = { cancelled: false }
    startingPortal = request
    try {
      const pythonPath = await resolvePythonPathAsync(python)
      if (request.cancelled) return { success: false, code: 'EMERGENCY_STOPPED', error: '回城已停止' }
      if (!pythonPath) return { success: false, error: '未找到Python可执行文件' }
      const activation = await window.activateGameWindow('combat-portal')
      if (request.cancelled) return { success: false, code: 'EMERGENCY_STOPPED', error: '回城已停止' }
      if (!activation.success) return { success: false, error: activation.message || window.describeGameActivationFailure(activation), errorCode: activation.code }
      const portalTiming = pythonAutomationTiming(payload.automationTiming)
      const { scriptPath, configPath } = prepareFiles(fileWatcher, combatRuntimeConfig(config, portalTiming, createDefaultCombatAreaGate()), 'portal')
      const { child: _child, ...result } = await runOnce(pythonPath, scriptPath, 'portal', configPath)
      portalProcess = null
      if (result?.success) {
        try { featureUsage?.record?.({ featureId: 'combat_portal' }) } catch { /* ignore telemetry failure */ }
      }
      return result
    } catch (error) {
      portalProcess = null
      return { success: false, error: error.message }
    } finally {
      startingPortal = null
      automationLock?.release?.(PORTAL_LOCK_OWNER)
    }
  })

  ipcMain.handle('combat-stop-portal', async () => stopPortalAutomation())

  ipcMain.handle('combat-mechanic-roll-start', async (_event, payload) => {
    if (!mechanicRollerManager) return { success: false, error: '玩法洗词服务未初始化' }
    const result = await mechanicRollerManager.start(payload)
    if (result?.success) {
      try { featureUsage?.record?.({ featureId: 'mechanic_roller' }) } catch { /* ignore telemetry failure */ }
    }
    return result
  })

  ipcMain.handle('combat-mechanic-roll-stop', async () => {
    if (!mechanicRollerManager) return { success: true, stopped: false, alreadyStopped: true }
    return mechanicRollerManager.stop('user')
  })

  ipcMain.handle('combat-mechanic-roll-status', async () => {
    if (!mechanicRollerManager) return { status: 'idle', running: false, operations: 0 }
    return mechanicRollerManager.getStatus()
  })

  ipcMain.handle('combat-prewarm-mechanic-roller', async (_event, options = {}) => {
    if (!mechanicRollerManager) return { success: false, prewarmed: false, skipped: true }
    return mechanicRollerManager.prewarm(isPlainObject(options) ? options : {})
  })

  ipcMain.handle('combat-mechanic-roll-shutdown', async () => {
    return shutdownMechanicRollerAutomation()
  })

  ipcMain.handle('combat-mechanic-feedback-ready', (event) => {
    return mechanicFeedbackOverlay?.markRendererReady?.(event?.sender) || null
  })

  ipcMain.handle('combat-mechanic-feedback-frame', (event, id, appliedAt, frameAt) =>
    mechanicFeedbackOverlay?.markFrame?.(event.sender, id, appliedAt, frameAt) || false)

  ipcMain.handle('combat-mechanic-roll-sync-runtime', async (_event, payload = {}) => {
    if (!mechanicRollerManager) return { success: false }
    const normalizedPayload = isPlainObject(payload) ? payload : {}
    return mechanicRollerManager.syncRuntimeConfig(normalizedPayload)
  })
}

export async function cleanupCombatProcesses() {
  unsubscribeClientEvents?.()
  unsubscribeClientEvents = null
  unsubscribeClientEventStream?.()
  unsubscribeClientEventStream = null
  disposeElevatedConnected?.()
  disposeElevatedConnected = null
  combatFeatureUsage = null
  combatServerProvider = null
  playerDeadPaused = false
  const tasks = []
  if (mechanicRollerManager) {
    const target = mechanicRollerManager
    mechanicRollerManager = null
    tasks.push(target.cleanup())
  }
  const processes = [potionProcess, loopProcess, portalProcess].filter(isAlive)
  if (processes.length || startingPortal || startingPotion || startingLoop) {
    tasks.push(
      stopPotionAutomation(),
      stopLoopAutomation(),
      stopPortalAutomation()
    )
  }
  if (tasks.length) await Promise.all(tasks)
}
