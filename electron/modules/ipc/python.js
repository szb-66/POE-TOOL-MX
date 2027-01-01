/**
 * Purpose: 注册 Python 脚本执行相关的 IPC 处理器
 * Inputs: python (object) - Python 管理模块，window (object) - 窗口管理模块，fileWatcher (object) - 文件监听模块
 * Outputs: 注册 IPC 处理器，无返回值
 * Preconditions: Python 环境已配置，窗口已创建
 * Edge cases: Python 未找到时返回错误；进程终止失败时保留运行状态并返回失败
 * Errors: Python 路径未找到时抛出错误；进程启动失败时返回错误
 */

import { ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { createPythonProcess, resolveCraftingPythonAsync, withDefaultNativeThreadEnv } from '../python/launcher.js'
import { stopPythonProcess } from '../python/process.js'
import { parseScriptEventLine, waitForScriptStartup } from '../python/scriptEvents.js'
import { CraftingCurrencyUsageLedger } from '../python/currencyUsageLedger.js'
import { batchRecoveryStore } from '../crafting/batchRecovery.js'
import { createOverlayDispatcher } from '../window/craftingOverlayLifecycle.js'
import { prepareTrustedScriptRequest } from '../python/trustedScript.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { handlePipeParseRequest, normalizeMapStatsSnapshot } from '../python/parsePipe.js'
import { getElevatedAutomation } from '../elevatedAutomation/index.js'
import { isSmartExaltedEnabled } from '../../../shared/affixConfig.js'
import {
  buildCraftingRuntimeConfig,
  buildMapRollingRuntimeConfig,
  hasRelativeCraftingPositions
} from '../../../shared/craftingRuntimeConfig.js'
import { getGameClientPhysicalBounds } from '../system/gameDpi.js'
import { isOwnBuiltinLocalizationApplied } from '../../../shared/localizationCompatibilityHint.js'

const MAX_OUTPUT_TAIL_CHARS = 64 * 1024
const MAX_STDOUT_LINE_BUFFER_CHARS = 1024 * 1024

function appendBoundedTail(current, chunk, maxChars = MAX_OUTPUT_TAIL_CHARS) {
  const next = current + chunk
  return next.length > maxChars ? next.slice(next.length - maxChars) : next
}

let stopScriptHandler = null

function shouldEnablePynputStopFallback(shortcut) {
  try {
    const scopeState = shortcut?.getScopeState?.()
    if (!scopeState) return false
    const failedDetails = Array.isArray(scopeState.failedDetails) ? scopeState.failedDetails : []
    if (failedDetails.some(item => item?.key === 'end')) return true
    const endAccelerator = typeof shortcut?.getConfiguredShortcutForKey === 'function'
      ? shortcut.getConfiguredShortcutForKey('end')
      : ''
    const failed = Array.isArray(scopeState.failed) ? scopeState.failed : []
    return Boolean(endAccelerator && failed.includes(endAccelerator))
  } catch {
    return false
  }
}

export function stopCurrentScript() {
  if (!stopScriptHandler) return Promise.resolve({ success: true, stopped: false })
  return stopScriptHandler()
}

export function registerPythonHandlers(python, window, fileWatcher, { server, localizationRuntime, localizationStatusProvider = null, crafting = null, shortcut = null, analysisRules = null, automationLock = null, gameWindowTitles = null, getGameClientBounds = null, onboardingTelemetry = null, errorDiagnostics = null } = {}) {
  const {
    detectPythonPath,
    resolvePythonRuntime,
    killPythonProcessTree, 
    getCurrentScriptProcess, 
    getCurrentScriptMode,
    setCurrentScriptProcess, 
    clearCurrentScriptProcess 
  } = python
  const { getMainWindow, getOverlayWindow } = window
  const intentionallyStopped = new WeakSet()
  const currencyUsageLedger = new CraftingCurrencyUsageLedger()
  let activeCraftingKind = null
  let activeBatchMode = null
  let startingScriptLaunch = false
  let activeLockOwner = ''
  let activeLockToken = 0
  let lockSequence = 0

  const releaseScriptLock = (token = null) => {
    if (!activeLockOwner) return
    if (token !== null && token !== activeLockToken) return
    const ownerToRelease = activeLockOwner
    activeLockOwner = ''
    activeLockToken = 0
    automationLock?.release?.(ownerToRelease)
  }

  const sendScriptStatus = (payload) => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('script-status-changed', payload)
  }

  const readOwnLocalizationApplied = () => {
    if (server?.id !== 'international') return false
    try {
      const status = typeof localizationStatusProvider === 'function'
        ? localizationStatusProvider()
        : (typeof localizationRuntime?.statusProvider === 'function'
            ? localizationRuntime.statusProvider()
            : (localizationRuntime?.statusProvider || null))
      return isOwnBuiltinLocalizationApplied(status)
    } catch {
      return false
    }
  }

  // 停止脚本执行
  const stopScript = async () => {
    const currentScriptProcess = getCurrentScriptProcess()
    if (currentScriptProcess) {
      try {
        const pid = currentScriptProcess.pid
        const mode = getCurrentScriptMode()
        const craftingKind = activeCraftingKind
        const batchMode = activeBatchMode
        intentionallyStopped.add(currentScriptProcess)

        const stopped = await stopPythonProcess(currentScriptProcess, { killTree: killPythonProcessTree, releaseModifiers: true })
        if (!stopped) {
          intentionallyStopped.delete(currentScriptProcess)
          return { success: false, stopped: false, error: '停止制作/地图进程失败，进程仍在运行' }
        }
        if (mode === 'items') batchRecoveryStore.clear()

        // 发送脚本停止事件到overlay（用于地图制作）
        const overlayWindow = getOverlayWindow()
        const filePaths = fileWatcher.getFilePaths()
        const currentConfig = fileWatcher.getCurrentConfig()
        
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          // 尝试读取脚本写入的统计信息
          let finalProcessedCount = 0
          let finalQualifiedCount = 0
          let finalBlacklistStats = {}
          let finalWhitelistStats = {}
          
          try {
            if (fs.existsSync(filePaths.itemInfoResultFile)) {
              const content = fs.readFileSync(filePaths.itemInfoResultFile, 'utf8')
              if (content) {
                const result = JSON.parse(content)
                if (result.processed_count !== undefined && result.processed_count !== null) {
                  finalProcessedCount = result.processed_count
                }
                if (result.qualified_count !== undefined && result.qualified_count !== null) {
                  finalQualifiedCount = result.qualified_count
                }
                if (result.blacklist_stats !== undefined && result.blacklist_stats !== null) {
                  finalBlacklistStats = result.blacklist_stats
                }
                if (result.whitelist_stats !== undefined && result.whitelist_stats !== null) {
                  finalWhitelistStats = result.whitelist_stats
                }
              }
            }
          } catch (e) {
            // 忽略读取错误
          }
          
          overlayWindow.webContents.send('script-stopped', {
            code: null,
            mode,
            craftingKind,
            batchMode,
            termination: 'manual',
            errorCode: null,
            error: null,
            recovery: null,
            ...currencyUsageLedger.snapshot(),
            mapStats: currentConfig?.map ? {
              processedCount: finalProcessedCount,
              qualifiedCount: finalQualifiedCount,
              blacklistStats: finalBlacklistStats,
              whitelistStats: finalWhitelistStats
            } : null
          })
        }
        
        clearCurrentScriptProcess()
        activeBatchMode = null
        releaseScriptLock()
        fileWatcher.stopFileWatcher()
        sendScriptStatus({
          status: 'stopped',
          mode,
          craftingKind,
          processId: pid,
          exitCode: null
        })
        return { success: true, stopped: true }
      } catch (error) {
        const mode = getCurrentScriptMode()
        const craftingKind = activeCraftingKind
        const processId = currentScriptProcess.pid
        clearCurrentScriptProcess()
        releaseScriptLock()
        fileWatcher.stopFileWatcher()
        sendScriptStatus({
          status: 'error',
          mode,
          craftingKind,
          processId,
          exitCode: null,
          error: error.message
        })
        return { success: false, error: error.message }
      }
    }
    if (!startingScriptLaunch) releaseScriptLock()
    return { success: true, stopped: false, message: '没有正在执行的脚本', isRunning: false, processId: null, mode: null }
  }
  stopScriptHandler = stopScript
  ipcMain.handle('stop-script', stopScript)

  // 获取脚本执行状态
  ipcMain.handle('get-script-status', async () => {
    const currentScriptProcess = getCurrentScriptProcess()
    const mode = getCurrentScriptMode()
    // 检查进程是否真正存活
    if (currentScriptProcess) {
      // 检查进程是否已被终止
      if (currentScriptProcess.exitCode !== null || currentScriptProcess.signalCode !== null) {
        clearCurrentScriptProcess()
        releaseScriptLock()
        fileWatcher.stopFileWatcher()
        return {
          isRunning: false,
          processId: null,
          mode: null
        }
      }
      
      // 尝试发送信号0来检查进程是否存活（Windows不支持，但可以尝试）
      try {
        // 在Windows上，如果进程不存在，kill会抛出错误
        currentScriptProcess.kill(0) // 信号0用于检查进程是否存在
      } catch (error) {
        // 进程不存在，清理引用
        clearCurrentScriptProcess()
        releaseScriptLock()
        fileWatcher.stopFileWatcher()
        return {
          isRunning: false,
          processId: null,
          mode: null
        }
      }
      
      return {
        isRunning: true,
        processId: currentScriptProcess.pid,
        mode,
        craftingKind: mode === 'items' ? activeCraftingKind || 'general' : null
      }
    }
    
    return {
      isRunning: false,
      processId: null,
      mode: null
    }
  })

  // 检测Python路径
  ipcMain.handle('detect-python-path', async () => {
    if (typeof python?.resolvePythonRuntimeAsync === 'function') return python.resolvePythonRuntimeAsync()
    if (typeof resolvePythonRuntime === 'function') return resolvePythonRuntime()
    const pythonPath = detectPythonPath()
    return { ready: pythonPath !== null, found: pythonPath !== null, source: 'system', path: pythonPath, version: null, modules: [], error: null }
  })

  // 生成并执行脚本
  const executeGeneratedScript = async (event, config) => {
    let trusted
    let pythonPath
    const speedOperationType = config?.mode === 'map' ? 'map' : 'crafting'
    let speedProfileSnapshot = { environmentKey: 'default', profile: null }
    try {
      const targetPoint = config?.generationConfig?.itemPosition || config?.generationConfig?.inventory?.startPos || null
      const targetRegion = config?.generationConfig?.inventory?.region || null
      speedProfileSnapshot = sharedAutomationSpeedProfileService.getSnapshot({
        operationType: speedOperationType,
        point: targetPoint,
        region: targetRegion
      })
    } catch { /* ignore profile lookup failure */ }
    try {
      if (server?.id === 'international' && typeof localizationRuntime?.ensureDictionaryIfNeeded === 'function') {
        await localizationRuntime.ensureDictionaryIfNeeded().catch(() => null)
      }
      trusted = prepareTrustedScriptRequest({
        event,
        config,
        mainWindow: getMainWindow(),
        overlayWindow: getOverlayWindow(),
        filePaths: fileWatcher.getFilePaths(),
        server,
        localizationSnapshot: localizationRuntime?.snapshot(),
        pythonRules: analysisRules?.getPythonRulesSnapshot?.() || null,
        expandMapAffixTerm: typeof analysisRules?.callOptional === 'function'
          ? (term, targetKind) => analysisRules.callOptional('expandMapAffixTermForMatching', term, targetKind)
          : null,
        adaptiveProfile: speedProfileSnapshot.profile,
        environmentKey: speedProfileSnapshot.environmentKey
      })
    } catch (error) {
      return { success: false, error: error.message, code: error.code || 'INVALID_SCRIPT_REQUEST' }
    }
    if (startingScriptLaunch) {
      return { success: false, busy: true, error: '制作脚本正在启动中，请勿重复触发', code: 'SCRIPT_START_IN_PROGRESS' }
    }
    startingScriptLaunch = true
    let myLockToken = null
    let lockHandedOffToProcess = false
    try {
      try {
        // Environment validation must not interrupt a task that is already running.
        pythonPath = await resolveCraftingPythonAsync(python, trusted.requireStashTabOcr)
        if (!pythonPath) return {
          success: false,
          code: 'PYTHON_RUNTIME_MISSING',
          errorCode: 'PYTHON_RUNTIME_MISSING',
          error: trusted.requireStashTabOcr
            ? '未找到同时具备 pynput、pyperclip、rapidocr、onnxruntime、cv2、mss、numpy 的 Python 3'
            : '未找到同时具备 pynput 和 pyperclip 的 Python 3，请先安装制作脚本依赖'
        }
      } catch (error) {
        return { success: false, error: error.message, code: error.code || 'INVALID_SCRIPT_REQUEST' }
      }
      const filePaths = fileWatcher.getFilePaths()
      const mainWindow = getMainWindow()
      const { mode, craftingKind, templateId, templatePath, runtimeConfig, configPath } = trusted
      const lockOwner = mode === 'map' ? '地图制作' : '物品制作'
      const currentLockState = automationLock?.getState?.()
      if (currentLockState?.locked && currentLockState.owner && currentLockState.owner !== activeLockOwner) {
        return {
          success: false,
          busy: true,
          code: 'AUTOMATION_LOCK_BUSY',
          lockOwner: currentLockState.owner,
          error: `另一项自动化正在运行：${currentLockState.owner}`
        }
      }
      const batchMode = mode === 'items' && trusted.generationConfig?.batchConfig?.enabled
        ? (trusted.generationConfig.batchConfig.mode === 'auto-scan' ? 'auto-scan' : 'snapshot')
        : null
      
      // 如果已有脚本在运行，先停止
      const currentScriptProcess = getCurrentScriptProcess()
      if (currentScriptProcess) {
        const previousMode = getCurrentScriptMode()
        const previousProcessId = currentScriptProcess.pid
        intentionallyStopped.add(currentScriptProcess)
        try {
          await stopPythonProcess(currentScriptProcess, { killTree: killPythonProcessTree, releaseModifiers: true })
          await new Promise(resolve => setTimeout(resolve, 300))
        } catch (killError) {
          try {
            currentScriptProcess.kill('SIGKILL')
          } catch (e) {
            // 强制终止失败
          }
        }
        clearCurrentScriptProcess()
        releaseScriptLock()
        fileWatcher.stopFileWatcher()
        sendScriptStatus({
          status: 'stopped',
          mode: previousMode,
          craftingKind: activeCraftingKind,
          processId: previousProcessId,
          exitCode: null
        })
      }

      const lockGate = automationLock?.acquire?.(lockOwner) || { success: true }
      if (!lockGate.success) {
        return {
          success: false,
          busy: true,
          code: 'AUTOMATION_LOCK_BUSY',
          lockOwner: lockGate.owner || '',
          error: lockGate.error || `另一项自动化正在运行：${lockGate.owner || '其他任务'}`
        }
      }
      myLockToken = ++lockSequence
      activeLockToken = myLockToken
      activeLockOwner = lockOwner

      if (config?.batchRecoveryContext) {
        const checkpoint = batchRecoveryStore.begin(config.batchRecoveryContext, config.usageSessionId)
        if (!checkpoint.valid) {
          return {
            success: false,
            code: 'BATCH_RECOVERY_INVALID',
            errorCode: 'BATCH_RECOVERY_INVALID',
            error: checkpoint.error
          }
        }
      } else if (mode === 'items') {
        batchRecoveryStore.clear()
      }

      const skipWindowActivation = Boolean(
        config?.alreadyInGameForeground && shortcut?.getScopeState?.()?.gameForeground === true
      )
      if (!skipWindowActivation) {
        const activation = await window.activateGameWindow('generated-automation')
        if (!activation.success) {
          if (mode === 'items') batchRecoveryStore.markAbnormal({ reason: '无法激活游戏窗口', code: activation.code })
          return { success: false, error: activation.message || window.describeGameActivationFailure(activation), errorCode: activation.code }
        }
      }

      // 游戏窗口激活到前台后，若有带 relative 锚点的坐标则按当前实时客户区重算物理点击点
      let effectiveRuntimeConfig = runtimeConfig
      if (hasRelativeCraftingPositions(trusted.generationConfig)) {
        try {
          const bounds = typeof getGameClientBounds === 'function'
            ? await getGameClientBounds()
            : await getGameClientPhysicalBounds({
                pythonPath: pythonPath || python?.detectPythonPath?.(),
                gameWindowTitles: gameWindowTitles?.getTitles?.(),
                gameWindowProcessNames: gameWindowTitles?.getProcessNames?.(),
                currentServerId: server?.id || server?.mode || ''
              })
          if (bounds?.success && bounds.clientRect) {
            const refreshedGenerationConfig = {
              ...trusted.generationConfig,
              gameClientRect: bounds.clientRect
            }
            effectiveRuntimeConfig = mode === 'items'
              ? buildCraftingRuntimeConfig(refreshedGenerationConfig)
              : buildMapRollingRuntimeConfig(refreshedGenerationConfig)
          }
        } catch {
          // 实时客户区获取失败时无缝回退已保存的物理坐标
        }
      }

      const usageSnapshot = currencyUsageLedger.begin({
        mode,
        usageSessionId: config?.usageSessionId,
        continueCurrencyUsage: config?.continueCurrencyUsage
      })

      // 启用智能崇高时预热本地离线词缀数据集（不访问网络与价格服务）
      const smartExaltedRequested = isSmartExaltedEnabled(trusted.preset?.moduleTwo)
      if (mode === 'items' && craftingKind === 'general' && smartExaltedRequested && typeof crafting?.initialize === 'function') {
        await crafting.initialize().catch(() => null)
      }

      // 保持文件监听配置上下文（同时兼容非管道回退与停止时的地图统计读取）
      fileWatcher.startFileWatcher(trusted.preset)

      // 浮窗加载与 Python 进程启动并行执行；早期事件在浮窗就绪前按序缓冲，消除首次创建串行等待。
      const overlayDispatcher = createOverlayDispatcher(window, getOverlayWindow, { ...usageSnapshot, batchMode })
      const sendParsedItemToUi = (result, presetConfig) => {
        overlayDispatcher.send('update-overlay', result)
        if (!presetConfig?.moduleEldritch?.enabled) return
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send('update-overlay', result)
        }
      }

      let stdout = ''
      let stderr = ''
      let stdoutLineBuffer = ''
      let runtimeError = ''
      let runtimeErrorCode = null
      let runtimeFailureCode = ''
      let runtimeConfigurationIssueId = ''
      let runtimeFailureDetail = null
      let errorStatusSent = false
      let runtimeErrorReported = false
      let latestRecovery = null
      let latestMapStats = null
      let scriptTermination = null
      let manualStopNotified = false
      let localConfigPathToCleanup = null
      const reportPythonScriptErrorOnce = (code, message, stage = 'python_script', configIssueId = '') => {
        if (runtimeErrorReported || configIssueId) return
        if (typeof errorDiagnostics?.recordRuntimeError !== 'function') return
        runtimeErrorReported = true
        try {
          void errorDiagnostics.recordRuntimeError({
            moduleKey: mode === 'map' ? 'map_roll' : 'item_craft',
            errorCode: code || 'SCRIPT_ERROR',
            message: message || '自动化脚本异常停机',
            stage
          })
        } catch { /* ignore telemetry failure */ }
      }
      const sendErrorStatusOnce = (payload) => {
        if (errorStatusSent) return
        errorStatusSent = true
        sendScriptStatus({
          ownLocalizationApplied: readOwnLocalizationApplied(),
          ...payload
        })
      }
      const normalizeFailureDetail = (eventPayload) => {
        const configurationIssueId = String(eventPayload?.configurationIssueId || '').trim()
        if (!configurationIssueId) return null
        const pos = eventPayload?.position
        return {
          failureCode: String(eventPayload?.failureCode || eventPayload?.code || '').trim(),
          configurationIssueId,
          currency: String(eventPayload?.currency || '').trim(),
          expected: String(eventPayload?.expected || '').trim(),
          actual: String(eventPayload?.actual || '').trim(),
          position: pos && typeof pos === 'object' && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))
            ? { x: Number(pos.x), y: Number(pos.y) }
            : null
        }
      }
      const buildAbnormalFailureFields = () => {
        if (runtimeFailureDetail) {
          return {
            failureCode: runtimeFailureDetail.failureCode || runtimeFailureCode || runtimeErrorCode || '',
            configurationIssueId: runtimeFailureDetail.configurationIssueId || runtimeConfigurationIssueId || '',
            currency: runtimeFailureDetail.currency,
            expected: runtimeFailureDetail.expected,
            actual: runtimeFailureDetail.actual,
            position: runtimeFailureDetail.position
          }
        }
        return {
          failureCode: runtimeFailureCode || runtimeErrorCode || '',
          configurationIssueId: runtimeConfigurationIssueId || ''
        }
      }
      const cleanupLocalConfig = () => {
        if (!localConfigPathToCleanup) return
        const target = localConfigPathToCleanup
        localConfigPathToCleanup = null
        void fs.promises.unlink(target).catch(() => {})
      }
      const broker = getElevatedAutomation()
      const useElevatedHost = broker ? await broker.shouldUseElevatedHost({ pythonPath }) : false
      const enablePynputStopFallback = shouldEnablePynputStopFallback(shortcut)
      const pynputFallbackEnv = enablePynputStopFallback ? { POE_ENABLE_PYNPUT_HOTKEY: '1' } : {}
      let launch
      if (useElevatedHost) {
        const remoteChild = broker.spawnElevated({
          operationId: templateId,
          stdin: 'pipe',
          env: { ...withDefaultNativeThreadEnv(process.env), POE_PARSE_TRANSPORT: 'pipe', ...pynputFallbackEnv },
          config: effectiveRuntimeConfig
        })
        const started = new Promise((resolve, reject) => {
          const onSpawn = () => {
            remoteChild.removeListener('error', onStartupError)
            resolve(remoteChild)
          }
          const onStartupError = error => {
            remoteChild.removeListener('spawn', onSpawn)
            reject(error)
          }
          remoteChild.once('spawn', onSpawn)
          remoteChild.once('error', onStartupError)
        })
        launch = { process: remoteChild, started }
      } else {
        await fs.promises.mkdir(path.dirname(configPath), { recursive: true })
        await fs.promises.writeFile(configPath, JSON.stringify(effectiveRuntimeConfig), 'utf8')
        localConfigPathToCleanup = configPath
        launch = createPythonProcess({
          pythonPath,
          scriptPath: templatePath,
          args: ['--config', configPath],
          enableParsePipe: true,
          ...(enablePynputStopFallback ? { env: { ...process.env, ...pynputFallbackEnv } } : {})
        })
      }
      const pythonProcess = launch.process
      const startupPromise = waitForScriptStartup(pythonProcess, {
        getFailureReason: (code) => runtimeError || stderr.trim() ||
          `制作进程在启动完成前已退出（退出码 ${code ?? '未知'}）`
      })

      setCurrentScriptProcess(pythonProcess, mode)
      activeCraftingKind = craftingKind
      activeBatchMode = batchMode

      // 捕获标准输出
      // 确保输出事件在进程创建后立即绑定
      pythonProcess.stdout.on('data', (data) => {
        const output = data.toString('utf8')
        stdout = appendBoundedTail(stdout, output)
        stdoutLineBuffer += output
        if (stdoutLineBuffer.length > MAX_STDOUT_LINE_BUFFER_CHARS) {
          stdoutLineBuffer = stdoutLineBuffer.slice(stdoutLineBuffer.length - MAX_STDOUT_LINE_BUFFER_CHARS)
        }
        const completeLines = stdoutLineBuffer.split(/\r?\n/)
        stdoutLineBuffer = completeLines.pop() || ''
        const forwardLines = []
        for (const line of completeLines) {
          if (handlePipeParseRequest({
            line,
            config: trusted.preset,
            mode,
            localizationRuntime,
            crafting,
            mapStats: latestMapStats,
            analysisRules,
            onboardingTelemetry,
            errorDiagnostics,
            writeResponse: (payload) => {
              if (pythonProcess.stdin && !pythonProcess.stdin.destroyed && pythonProcess.stdin.writable) {
                pythonProcess.stdin.write(payload, 'utf8')
              }
            },
            onResult: sendParsedItemToUi
          })) {
            continue
          }
          forwardLines.push(line)
          const scriptEvent = parseScriptEventLine(line)
          if (scriptEvent?.event === 'map-stats-updated') {
            latestMapStats = normalizeMapStatsSnapshot(scriptEvent)
            overlayDispatcher.send('update-overlay', {
              category: trusted.preset?.map?.targetKind === 'heist' ? '契约' : '地图',
              rollingTarget: trusted.preset?.map?.targetKind || 'atlas',
              mapStats: latestMapStats
            })
            continue
          }
          if (scriptEvent?.event?.startsWith('crafting-batch-')) {
            batchRecoveryStore.applyEvent(scriptEvent)
          }
          if (scriptEvent?.event?.startsWith('crafting-batch-') || scriptEvent?.event === 'crafting-recovery-checkpoint') {
            if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
              mainWindow.webContents.send('update-overlay', scriptEvent)
            }
            overlayDispatcher.send('update-overlay', scriptEvent)
          }
          if (scriptEvent?.event === 'crafting-currency-used') {
            const updatedUsage = currencyUsageLedger.record(scriptEvent, {
              usageSessionId: usageSnapshot.usageSessionId,
              mode
            })
            if (updatedUsage) overlayDispatcher.send('update-overlay', updatedUsage)
            continue
          }
          if (scriptEvent?.event === 'crafting-recovery-checkpoint') {
            latestRecovery = scriptEvent.recovery || latestRecovery
            continue
          }
          if (scriptEvent?.event === 'automation-speed-profile-summary') {
            if (scriptEvent.speedProfileSummary) {
              try {
                sharedAutomationSpeedProfileService.record(scriptEvent.speedProfileSummary, {
                  environmentKey: speedProfileSnapshot.environmentKey,
                  operationType: speedOperationType
                })
              } catch { /* ignore profile persist failure */ }
            }
            continue
          }
          if (scriptEvent?.event === 'crafting-manual-stopped') {
            scriptTermination = 'manual'
            if (scriptEvent.speedProfileSummary) {
              try {
                sharedAutomationSpeedProfileService.record(scriptEvent.speedProfileSummary, {
                  environmentKey: speedProfileSnapshot.environmentKey,
                  operationType: speedOperationType
                })
              } catch { /* ignore profile persist failure */ }
            }
            if (mode === 'items') batchRecoveryStore.clear()
            if (!manualStopNotified) {
              manualStopNotified = true
              overlayDispatcher.send('script-stopped', {
                code: null,
                mode,
                craftingKind,
                batchMode,
                termination: 'manual',
                errorCode: null,
                error: null,
                recovery: latestRecovery,
                ...currencyUsageLedger.snapshot(),
                mapStats: latestMapStats
              })
            }
            continue
          }
          if (scriptEvent?.event === 'crafting-completed') {
            scriptTermination = 'completed'
            if (scriptEvent.speedProfileSummary) {
              try {
                sharedAutomationSpeedProfileService.record(scriptEvent.speedProfileSummary, {
                  environmentKey: speedProfileSnapshot.environmentKey,
                  operationType: speedOperationType
                })
              } catch { /* ignore profile persist failure */ }
            }
            if (mode === 'items') batchRecoveryStore.clear()
            continue
          }
          if (!['crafting-startup-failed', 'crafting-runtime-stopped', 'currency-preflight-failed', 'stash-tab-selection-failed', 'crafting-batch-preflight-failed'].includes(scriptEvent?.event)) continue
          if (scriptTermination === 'manual' || intentionallyStopped.has(pythonProcess)) continue
          scriptTermination = 'abnormal'
          latestRecovery = scriptEvent.recovery || latestRecovery
          runtimeErrorCode = scriptEvent.code || scriptEvent.failureCode || runtimeErrorCode
          runtimeFailureCode = scriptEvent.failureCode || scriptEvent.code || runtimeFailureCode
          runtimeConfigurationIssueId = scriptEvent.configurationIssueId || runtimeConfigurationIssueId
          const parsedFailureDetail = normalizeFailureDetail(scriptEvent)
          if (parsedFailureDetail) runtimeFailureDetail = parsedFailureDetail
          runtimeError = scriptEvent.reason || (scriptEvent.event === 'stash-tab-selection-failed'
            ? '仓库页自动选择失败'
            : scriptEvent.event === 'currency-preflight-failed'
              ? '通货启动预检失败'
              : scriptEvent.event === 'crafting-batch-preflight-failed'
                ? '背包批量制作预检失败'
              : scriptEvent.event === 'crafting-runtime-stopped'
                ? '游戏窗口运行中失去前台'
                : '制作脚本启动失败')
          if (mode === 'items') batchRecoveryStore.markAbnormal({ reason: runtimeError, code: runtimeErrorCode })
          reportPythonScriptErrorOnce(
            runtimeErrorCode || runtimeFailureCode || 'SCRIPT_ERROR',
            runtimeError,
            scriptEvent.event || 'python_script',
            runtimeConfigurationIssueId
          )
          sendErrorStatusOnce({
            status: 'error',
            mode,
            craftingKind,
            processId: pythonProcess.pid ?? null,
            exitCode: null,
            error: runtimeError,
            errorCode: runtimeErrorCode || runtimeFailureCode || null
          })
        }
        
        const visibleOutput = forwardLines.length ? `${forwardLines.join('\n')}\n` : ''
        if (!visibleOutput) return
        // 发送到渲染进程控制台
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('python-script-output', {
            type: 'stdout',
            data: visibleOutput
          })
        }

        // 如果有覆盖层，也发送到覆盖层，以便提取进度信息
        overlayDispatcher.send('python-script-output', {
          type: 'stdout',
          data: visibleOutput
        })
      })

      pythonProcess.stderr.on('data', (data) => {
        const output = data.toString('utf8')
        stderr = appendBoundedTail(stderr, output)
        
        // 发送到渲染进程控制台（重要：确保错误信息也能看到）
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('python-script-output', {
            type: 'stderr',
            data: output
          })
        }
      })
      
      // 监听进程错误事件
      pythonProcess.on('error', (err) => {
        cleanupLocalConfig()
        releaseScriptLock(myLockToken)
        const errorMsg = `[错误] Python进程启动失败: ${err.message}`
        stderr = appendBoundedTail(stderr, errorMsg)
        const wasCurrent = getCurrentScriptProcess() === pythonProcess
        if (wasCurrent) {
          clearCurrentScriptProcess()
          activeBatchMode = null
        }
        fileWatcher.stopFileWatcher()
        if (wasCurrent && !intentionallyStopped.has(pythonProcess)) {
          reportPythonScriptErrorOnce(err?.code || 'PROCESS_ERROR', err?.message || 'Python进程启动失败', 'process_error')
          sendErrorStatusOnce({
            status: 'error',
            mode,
            processId: pythonProcess.pid ?? null,
            exitCode: null,
            error: err.message
          })
        }
        
        // 发送错误到渲染进程
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('python-script-output', {
            type: 'stderr',
            data: errorMsg + '\n'
          })
        }
      })

      pythonProcess.on('close', (code) => {
        cleanupLocalConfig()
        releaseScriptLock(myLockToken)
        const wasCurrent = getCurrentScriptProcess() === pythonProcess
        const wasIntentionallyStopped = intentionallyStopped.has(pythonProcess) || scriptTermination === 'manual'
        const termination = scriptTermination === 'completed' && code === 0 ? 'completed' : 'abnormal'
        if (!wasIntentionallyStopped && termination === 'abnormal' && !runtimeError) {
          runtimeErrorCode = runtimeErrorCode || (code !== 0 ? 'SCRIPT_EXIT_FAILED' : 'SCRIPT_INCOMPLETE')
          runtimeError = stderr.trim() || (code !== 0
            ? `脚本异常退出，退出代码: ${code}`
            : '制作脚本未正常完成')
        }
        if (mode === 'items' && termination === 'abnormal' && !wasIntentionallyStopped) {
          batchRecoveryStore.markAbnormal({ reason: runtimeError, code: runtimeErrorCode })
        }
        if (wasCurrent) {
          clearCurrentScriptProcess()
          activeBatchMode = null
        }
        fileWatcher.stopFileWatcher()
        if (wasCurrent && !wasIntentionallyStopped) {
          const failed = termination === 'abnormal'
          if (failed) {
            reportPythonScriptErrorOnce(
              runtimeErrorCode || runtimeFailureCode || 'SCRIPT_EXIT_FAILED',
              runtimeError || stderr.trim() || `脚本异常退出，退出代码: ${code}`,
              'process_close',
              runtimeConfigurationIssueId
            )
            sendErrorStatusOnce({
              status: 'error',
              mode,
              craftingKind,
              processId: pythonProcess.pid ?? null,
              exitCode: code,
              error: runtimeError || stderr.trim() || `脚本异常退出，退出代码: ${code}`,
              errorCode: runtimeErrorCode || runtimeFailureCode || null
            })
          } else {
            sendScriptStatus({
              status: 'stopped',
              mode,
              craftingKind,
              processId: pythonProcess.pid ?? null,
              exitCode: code,
              error: undefined
            })
          }
        }
        
        // 发送脚本停止事件到overlay（用于地图制作）
        const hasMapConfig = Boolean(trusted.preset?.map)
        
        if (!wasIntentionallyStopped) {
          let finalMapStats = latestMapStats
          if (!finalMapStats && hasMapConfig) {
            let finalProcessedCount = 0
            let finalQualifiedCount = 0
            let finalBlacklistStats = {}
            let finalWhitelistStats = {}
            try {
              if (fs.existsSync(filePaths.itemInfoResultFile)) {
                const content = fs.readFileSync(filePaths.itemInfoResultFile, 'utf8')
                if (content) {
                  const result = JSON.parse(content)
                  if (result.processed_count !== undefined && result.processed_count !== null) finalProcessedCount = result.processed_count
                  if (result.qualified_count !== undefined && result.qualified_count !== null) finalQualifiedCount = result.qualified_count
                  if (result.blacklist_stats !== undefined && result.blacklist_stats !== null) finalBlacklistStats = result.blacklist_stats
                  if (result.whitelist_stats !== undefined && result.whitelist_stats !== null) finalWhitelistStats = result.whitelist_stats
                }
              }
            } catch {
              // 忽略读取错误
            }
            finalMapStats = {
              processedCount: finalProcessedCount,
              qualifiedCount: finalQualifiedCount,
              blacklistStats: finalBlacklistStats,
              whitelistStats: finalWhitelistStats
            }
          }
          
          const abnormalFailureFields = termination === 'abnormal'
            ? buildAbnormalFailureFields()
            : { failureCode: '', configurationIssueId: '' }
          overlayDispatcher.send('script-stopped', {
            code,
            mode,
            craftingKind,
            batchMode,
            termination,
            errorCode: termination === 'abnormal' ? runtimeErrorCode : null,
            ...abnormalFailureFields,
            error: termination === 'abnormal' ? runtimeError : null,
            ownLocalizationApplied: readOwnLocalizationApplied(),
            recovery: latestRecovery,
            ...currencyUsageLedger.snapshot(),
            mapStats: hasMapConfig ? finalMapStats : null
          })
        }
        
        // 如果有错误输出，确保显示
        if (code !== 0) {
          if (stderr) {
            // 发送错误信息到渲染进程
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('python-script-output', {
                type: 'stderr',
                data: `[错误] 脚本异常退出，退出代码: ${code}\n错误信息:\n${stderr}\n`
              })
            }
          } else if (!stdout) {
            // 如果既没有stdout也没有stderr，可能是启动失败
            const errorMsg = `[错误] 脚本启动失败，退出代码: ${code}，没有任何输出\n可能原因：\n1. Python环境问题\n2. 缺少依赖包（pynput、pyperclip）\n3. 脚本文件路径错误\n`
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('python-script-output', {
                type: 'stderr',
                data: errorMsg
              })
            }
          }
        }
        
        // 通知渲染进程脚本已退出
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('python-script-output', {
            type: 'stdout',
            data: `[系统] Python脚本已退出，退出代码: ${code}\n`
          })
        }
      })

      lockHandedOffToProcess = true

      try {
        await Promise.all([launch.started, startupPromise, overlayDispatcher.readyPromise])
      } catch (error) {
        cleanupLocalConfig()
        const wasStoppedByUser = scriptTermination === 'manual' ||
          intentionallyStopped.has(pythonProcess) ||
          error?.cancelled === true ||
          error?.code === 'USER_STOPPED'
        const startupError = wasStoppedByUser
          ? '已手动停止脚本'
          : (error?.message || '制作脚本启动失败')
        if (wasStoppedByUser) {
          if (mode === 'items') batchRecoveryStore.clear()
        } else if (mode === 'items') {
          batchRecoveryStore.markAbnormal({ reason: startupError, code: 'SCRIPT_START_FAILED' })
        }
        if (getCurrentScriptProcess() === pythonProcess) {
          intentionallyStopped.add(pythonProcess)
          try {
            await stopPythonProcess(pythonProcess, { killTree: killPythonProcessTree, releaseModifiers: true })
          } catch {
            try { pythonProcess.kill('SIGKILL') } catch { /* 进程可能已先一步退出 */ }
          }
          clearCurrentScriptProcess()
        }
        releaseScriptLock(myLockToken)
        fileWatcher.stopFileWatcher()
        if (wasStoppedByUser) {
          if (!errorStatusSent) {
            sendScriptStatus({
              status: 'stopped',
              mode,
              craftingKind,
              processId: pythonProcess.pid ?? null,
              exitCode: pythonProcess.exitCode ?? null,
              error: undefined
            })
          }
          const ownLocalizationApplied = readOwnLocalizationApplied()
          if (!manualStopNotified) {
            manualStopNotified = true
            overlayDispatcher.send('script-stopped', {
              code: pythonProcess.exitCode ?? null,
              mode,
              craftingKind,
              batchMode,
              termination: 'manual',
              errorCode: null,
              error: null,
              ownLocalizationApplied,
              recovery: latestRecovery,
              ...currencyUsageLedger.snapshot(),
              mapStats: null
            })
          }
          return {
            success: false,
            cancelled: true,
            code: 'USER_STOPPED',
            errorCode: 'USER_STOPPED',
            error: startupError,
            ownLocalizationApplied
          }
        }
        const abnormalFailureFields = buildAbnormalFailureFields()
        const resolvedStartupErrorCode = runtimeErrorCode || abnormalFailureFields.failureCode || ''
        const finalStartupErrorCode = resolvedStartupErrorCode || error?.code || 'PROCESS_START_FAILED'
        sendErrorStatusOnce({
          status: 'error',
          mode,
          craftingKind,
          processId: pythonProcess.pid ?? null,
          exitCode: pythonProcess.exitCode ?? null,
          error: startupError,
          errorCode: finalStartupErrorCode
        })
        const ownLocalizationApplied = readOwnLocalizationApplied()
        overlayDispatcher.send('script-stopped', {
          code: pythonProcess.exitCode ?? null,
          mode,
          craftingKind,
          batchMode,
          termination: 'abnormal',
          errorCode: finalStartupErrorCode,
          ...abnormalFailureFields,
          error: startupError,
          ownLocalizationApplied,
          recovery: null,
          ...currencyUsageLedger.snapshot(),
          mapStats: null
        })
        return {
          success: false,
          error: startupError,
          code: finalStartupErrorCode,
          errorCode: finalStartupErrorCode,
          ownLocalizationApplied,
          ...(abnormalFailureFields.failureCode ? { failureCode: abnormalFailureFields.failureCode } : {}),
          ...(abnormalFailureFields.configurationIssueId ? { configurationIssueId: abnormalFailureFields.configurationIssueId } : {}),
          ...(runtimeErrorReported ? { telemetryReported: true } : {}),
          ...(runtimeFailureDetail ? {
            currency: runtimeFailureDetail.currency,
            expected: runtimeFailureDetail.expected,
            actual: runtimeFailureDetail.actual,
            position: runtimeFailureDetail.position
          } : {})
        }
      }

      sendScriptStatus({
        status: 'running',
        mode,
        craftingKind,
        processId: pythonProcess.pid,
        exitCode: null
      })

      return { success: true, processId: pythonProcess.pid, mode, craftingKind, ...currencyUsageLedger.snapshot() }
    } catch (error) {
      if (config?.mode === 'items') batchRecoveryStore.markAbnormal({ reason: error.message, code: 'SCRIPT_START_FAILED' })
      fileWatcher.stopFileWatcher()
      clearCurrentScriptProcess()
      releaseScriptLock(myLockToken)
      const fallbackCode = error?.code || 'SCRIPT_START_FAILED'
      return { success: false, error: error.message, code: fallbackCode, errorCode: fallbackCode }
    } finally {
      if (myLockToken !== null && !lockHandedOffToProcess) {
        releaseScriptLock(myLockToken)
      }
      startingScriptLaunch = false
    }
  }

  ipcMain.handle('generate-and-execute-script', async (event, config) => {
    return executeGeneratedScript(event, config)
  })

  const trustedBatchRecoverySender = (event) => {
    const mainWindow = getMainWindow()
    const overlayWindow = getOverlayWindow()
    return Boolean(
      (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) ||
      (overlayWindow && !overlayWindow.isDestroyed() && event.sender === overlayWindow.webContents)
    )
  }
  ipcMain.handle('crafting-batch-recovery-get', (event) => {
    if (!trustedBatchRecoverySender(event)) return { success: false, error: '无权读取批量恢复检查点' }
    return { success: true, checkpoint: batchRecoveryStore.snapshot({ requireRecoverable: true }) }
  })
  ipcMain.handle('crafting-batch-recovery-clear', (event) => {
    if (!trustedBatchRecoverySender(event)) return { success: false, error: '无权清除批量恢复检查点' }
    batchRecoveryStore.clear()
    return { success: true }
  })
}

