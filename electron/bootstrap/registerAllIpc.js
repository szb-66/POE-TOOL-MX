/**
 * Purpose: 主进程 IPC 聚合注册、前台监视器编排与窗口显示后的后台初始化调度。
 * Inputs: Electron APIs、lifecycle 控制器与 services 服务容器。
 * Outputs: IPC 句柄集合，以及前台监视和后台初始化启动函数。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getMainWindow } from '../modules/window/manager.js'
import * as windowManager from '../modules/window/manager.js'
import * as pythonManager from '../modules/python/process.js'
import * as pythonDetector from '../modules/python/detector.js'
import { fileWatcher } from '../modules/watcher/fileWatcher.js'
import * as itemParser from '../modules/item/parser.js'
import * as itemMatcher from '../modules/item/matcher.js'
import * as shortcutManager from '../modules/shortcuts/manager.js'
import { createElevatedHotkeyEnsurer } from '../modules/shortcuts/elevatedHotkeyEnsurer.js'
import { createShortcutFailureTracker, createShortcutRetryController } from '../modules/shortcuts/recoveryCoordinator.js'
import { registerIpcHandlers } from '../modules/ipc/index.js'
import { prewarmMechanicRollerAutomation, refreshMechanicRollerLanguage } from '../modules/ipc/combat.js'
import { registerLocalizationHandlers } from '../modules/ipc/localization.js'
import { registerMarketLocalizationHandlers } from '../modules/marketLocalization/ipc.js'
import { registerAnalysisRulesHandlers } from '../modules/ipc/analysisRules.js'
import { installIpcErrorDiagnostics } from '../modules/telemetry/errorDiagnosticsReporter.js'
import { createEmergencyStopCoordinator } from '../modules/ipc/emergencyStop.js'
import { startForegroundWatcher } from '../modules/system/foregroundWatcher.js'
import { registerUniqueItemImageProtocol } from '../modules/priceCheck/uniqueItemSnapshot.js'
import { resolveEffectiveGameLanguage } from '../../shared/gameLanguage.js'

const bootstrapDir = path.dirname(fileURLToPath(import.meta.url))

function resolveForegroundWatcherScriptPath(app) {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'foreground_watcher.py')]
    : [
        path.resolve(bootstrapDir, '../../src/assets/scripts/foreground_watcher.py'),
        path.join(app.getAppPath(), 'src/assets/scripts/foreground_watcher.py'),
        path.resolve(app.getAppPath(), '../src/assets/scripts/foreground_watcher.py')
      ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || ''
}

export function registerAllIpc({ BrowserWindow, ipcMain, lifecycle, services }) {
  const { serverMode, startupLog, startupDiagnostics, exitDiagnostics } = lifecycle

  installIpcErrorDiagnostics(ipcMain, () => services?.errorDiagnosticsReporter)

  registerLocalizationHandlers(services.localization, getMainWindow, services.localizationRuntime, services.onboardingTelemetryService, services.localizationVersionMonitor)
  registerMarketLocalizationHandlers(services.marketLocalization, getMainWindow, ipcMain)
  if (services.analysisRules) registerAnalysisRulesHandlers(services.analysisRules, { ipcMain, BrowserWindow })

  let localizationRevision = services.localization.getReadOnlyRevision?.() || services.localization.getActiveRevision()
  let activeLocalizationRevision = services.localization.getActiveRevision()
  let effectiveGameLanguage = resolveEffectiveGameLanguage({
    serverId: serverMode.mode,
    localizationStatus: services.localization?.getStatus?.() || null
  })
  const shouldPreloadReadOnly = () => serverMode.mode === 'international'
    && resolveEffectiveGameLanguage({
      serverId: serverMode.mode,
      localizationStatus: services.localization?.getStatus?.() || null
    }) !== 'en'
  if (shouldPreloadReadOnly() && !localizationRevision && typeof services.localization.ensureReadOnlyDictionary === 'function') {
    void services.localization.ensureReadOnlyDictionary().catch(() => {
      /* 非纯英文国际服启动后台静默预热只读词库，失败时按需在查价/自动化触发点重试 */
    })
  }
  const localizationStop = createEmergencyStopCoordinator({
    chaosRecipe: services.chaosRecipeService,
    stashPickup: services.stashPickup,
    junfeng: services.junfengHighlight,
    bestiary: services.bestiaryWithdraw,
    faustus: services.faustusManager,
    mapTracker: services.mapTrackerService,
    sanctum: services.sanctumService,
    includeResidentElevated: true
  })
  const syncOnboardingGameLanguage = () => {
    try {
      const gameLanguage = resolveEffectiveGameLanguage({
        serverId: serverMode.mode,
        localizationStatus: services.localization?.getStatus?.() || null
      })
      services.onboardingTelemetryService?.updateEnv?.({ game_language: gameLanguage })
    } catch { /* ignore telemetry failure */ }
  }
  const synchronizeLocalization = () => {
    syncOnboardingGameLanguage()
    const nextReadOnlyRevision = services.localization.getReadOnlyRevision?.() || services.localization.getActiveRevision()
    const nextActiveRevision = services.localization.getActiveRevision()
    const nextGameLanguage = resolveEffectiveGameLanguage({
      serverId: serverMode.mode,
      localizationStatus: services.localization?.getStatus?.() || null
    })
    const activeChanged = activeLocalizationRevision !== nextActiveRevision
    const readOnlyChanged = localizationRevision !== nextReadOnlyRevision
    const languageChanged = effectiveGameLanguage !== nextGameLanguage
    if (!readOnlyChanged && !activeChanged && !languageChanged) return
    localizationRevision = nextReadOnlyRevision
    activeLocalizationRevision = nextActiveRevision
    effectiveGameLanguage = nextGameLanguage
    if (readOnlyChanged || activeChanged) {
      services.priceCheckService.clear()
    }
    const refreshLanguage = () => {
      try {
        const gameLanguage = resolveEffectiveGameLanguage({
          serverId: serverMode.mode,
          localizationStatus: services.localization?.getStatus?.() || null
        })
        refreshMechanicRollerLanguage({ language: gameLanguage })
      } catch { /* ignore language refresh failure */ }
    }
    if (activeChanged) {
      void services.affixPatchService?.checkInBackground?.({ force: false }).catch(() => {})
      void localizationStop.stopAll('localization-changed')
        .then(refreshLanguage)
        .catch(error => startupLog.warn('localization', '汉化变更后停止任务失败', error))
    } else {
      refreshLanguage()
    }
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed()) {
          window.webContents.send('price-check-catalog-updated', services.priceCheckService.getStatus().catalog)
          window.webContents.send('localization:state-changed', services.localization.getStatus())
        }
      } catch {
        /* 窗口退出不影响已提交的汉化事务 */
      }
    }
  }
  services.localization.on('state', synchronizeLocalization)
  services.clientEventsService?.onSnapshot?.((snapshot) => {
    if (snapshot?.gameState === 'in-game') {
      try { services.onboardingTelemetryService?.recordMilestone?.('game_detected') } catch { /* ignore telemetry failure */ }
    }
  })

  services.shortcutFailureTracker = services.shortcutFailureTracker || createShortcutFailureTracker({
    onboardingTelemetry: services.onboardingTelemetryService,
    diagnosticEvents: services.diagnosticEvents
  })
  services.elevatedHotkeyEnsurer = services.elevatedHotkeyEnsurer || createElevatedHotkeyEnsurer({
    broker: services.elevatedAutomation,
    shortcuts: shortcutManager,
    showToast: payload => services.mechanicFeedbackOverlay?.showGameNotice?.(payload),
    onElevationBlocked: reason => services.onboardingTelemetryService?.recordElevationBlocked?.('elevatedHotkeyEnsurer', reason),
    isShuttingDown: () => Boolean(lifecycle?.isShuttingDown?.())
  })

  const handles = registerIpcHandlers({
    server: serverMode.server,
    canUseCombatFeature: () => {
      const ctx = serverMode.context || serverMode.server
      if (!ctx) return true
      if (ctx.id === 'cn') return true
      return ctx.capabilities?.combat?.gameInputAvailable === true
    },
    isServerConfirmed: () => serverMode.isServerConfirmed(),
    templateDir: serverMode.dataPath('templates'),
    localizationRuntime: services.localizationRuntime,
    stashValuation: services.stashValuationService,
    valuableBases: services.valuableBasesService,
    bossProfit: services.bossProfitService,
    beastMarket: services.beastMarketService,
    atlasTreeVariantMarket: services.atlasTreeVariantMarketService,
    challengeSync: services.challengeSyncService,
    challengeMarket: services.challengeMarketQueryService,
    challengeState: services.challengeStateRepository,
    atlasPassivesRefresh: services.atlasPassivesRefreshService,
    window: windowManager,
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    itemParser,
    itemMatcher,
    shortcut: shortcutManager,
    shortcutFailureTracker: services.shortcutFailureTracker,
    elevatedHotkeyEnsurer: services.elevatedHotkeyEnsurer,
    crafting: services.craftingService,
    chaosRecipe: services.chaosRecipeService,
    priceCheck: services.priceCheckService,
    analysisRules: services.analysisRules,
    affixPatch: services.affixPatchService,
    localizationVersionMonitor: services.localizationVersionMonitor,
    clientEvents: services.clientEventsService,
    mapTracker: services.mapTrackerService,
    mapTrackerOverlay: services.mapTrackerOverlay,
    sanctum: services.sanctumService,
    poeCnAccount: {
      auth: services.chaosAuth,
      listLeagues: () => services.chaosStashClient.listLeagues(),
      setLeague: (league) => {
        services.accountLeague = String(league || '').trim()
        return services.accountLeague
      }
    },
    pobExport: services.pobExport,
    pobLauncher: services.pobLauncher,
    pobAdvisor: services.pobAdvisor,
    // 面向用户的「打开官方市集」统一走操作系统默认浏览器（shell.openExternal），不弹内置 Electron 子窗
    openTradeWindow: null,
    stashPickup: services.stashPickup,
    junfeng: services.junfengHighlight,
    bestiary: services.bestiaryWithdraw,
    bestiaryOverlay: services.bestiaryControlOverlay,
    faustus: services.faustusManager,
    faustusOverlay: services.faustusControlOverlay,
    interfaceDetection: services.interfaceDetection,
    automationLock: services.automationLock,
    gameWindowTitles: services.gameWindowTitles,
    diagnostics: services.diagnosticEvents,
    diagnosticProviders: {
      analysisRules: services.analysisRules,
      localization: services.localization,
      marketLocalization: services.marketLocalization,
      priceCheck: services.priceCheckService,
      shortcuts: shortcutManager,
      interfaceDetection: services.interfaceDetection,
      clientEvents: services.clientEventsService,
      mapTracker: services.mapTrackerService,
      elevatedAutomation: services.elevatedAutomation,
      applicationUpdate: services.applicationUpdate,
      serverMode: serverMode.mode,
      safeMode: Boolean(lifecycle.startupSafeMode),
      disableGpu: Boolean(lifecycle.startupSafeMode) || process.argv.includes('--disable-gpu')
    },
    pythonLogBuffer: services.pythonLogBuffer,
    session: services.poeCnSession,
    userDataPath: services.userDataPath,
    startupDiagnostics,
    applicationUpdate: services.applicationUpdate,
    feedback: services.feedbackService,
    featureUsage: services.featureUsageService,
    onboardingTelemetry: services.onboardingTelemetryService,
    errorDiagnostics: services.errorDiagnosticsReporter,
    windowActivation: services.windowActivation,
    windowClose: services.applicationTray,
    exitDiagnostics,
    loadingFeedback: services.loadingFeedback,
    mechanicFeedbackOverlay: services.mechanicFeedbackOverlay,
    getMainWindow
  })
  services.onServerModeConfirmed = () => handles?.system?.onServerConfirmed?.()
  return handles
}

export function installSystemRecoveryHooks({
  app = null,
  powerMonitor = null,
  shortcuts = shortcutManager,
  services = null,
  getMainWindow: resolveMainWindow = getMainWindow,
  isShuttingDown = () => false,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  reregisterDelayMs = 600,
  retryDelayMs = 1000
} = {}) {
  let resumeTimer = null
  let retryTimer = null

  const broadcastScope = (extra = {}) => {
    const mainWindow = resolveMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed?.()) {
      mainWindow.webContents?.send?.('shortcut-scope-changed', {
        ...(shortcuts?.getScopeState?.() || {}),
        ...extra
      })
    }
  }

  const reportConfirmedFailure = (result) => {
    const tracker = services?.shortcutFailureTracker
    if (tracker && typeof tracker.recordConfirmedFailure === 'function') {
      tracker.recordConfirmedFailure(result, { operation: 'shortcut_scope' })
      return
    }
    try { services?.onboardingTelemetryService?.recordError?.('SHORTCUT_FAILED') } catch { /* ignore telemetry failure */ }
    void services?.diagnosticEvents?.record?.({
      area: 'shortcuts',
      operation: 'shortcut_scope',
      outcome: 'failed',
      reasonCode: 'shortcut_registration_failed',
      metadata: { failed: result?.failed || [] }
    })
  }

  const cancelRetry = () => {
    if (retryTimer) {
      clearTimer(retryTimer)
      retryTimer = null
    }
  }

  const isScopeActiveForRetry = (state) => {
    if (!state || typeof state !== 'object') return true
    if (state.captureSuspended) return false
    return state.enabled === false || state.available === false || Boolean(state.gameForeground)
  }

  const runPowerRecovery = () => {
    resumeTimer = null
    cancelRetry()
    if (isShuttingDown()) return
    try {
      services?.priceCheckService?.invalidateParkedOverlay?.()
    } catch { /* 清理停泊浮窗失败不阻断快捷键恢复 */ }
    const result = shortcuts?.reregisterActive?.() || { success: true, failed: [] }
    if (result.success) {
      broadcastScope()
      return
    }

    const scopeState = shortcuts?.getScopeState?.() || {}
    const expectedRevision = scopeState.revision
    const shouldRetry = retryDelayMs > 0 && isScopeActiveForRetry(scopeState)
    if (!shouldRetry) {
      broadcastScope({ retrying: false })
      reportConfirmedFailure(result)
      return
    }

    // 休眠唤醒/解锁瞬间系统安全桌面可能尚未就绪，延迟自动重试一次；若自愈则不报错也不计入 SHORTCUT_FAILED
    broadcastScope({ retrying: true })
    retryTimer = setTimer(() => {
      retryTimer = null
      if (isShuttingDown()) return
      const latestState = shortcuts?.getScopeState?.() || {}
      if (!isScopeActiveForRetry(latestState)) return
      if (expectedRevision !== undefined && latestState.revision !== undefined && latestState.revision !== expectedRevision) {
        return
      }
      const retryResult = typeof shortcuts?.retryFailedShortcuts === 'function'
        ? shortcuts.retryFailedShortcuts()
        : (shortcuts?.reregisterActive?.() || { success: true, failed: [] })
      if (retryResult?.skipped) return
      broadcastScope({ retrying: false })
      if (!retryResult.success) {
        reportConfirmedFailure(retryResult)
      }
    }, retryDelayMs)
    retryTimer?.unref?.()
  }

  const handlePowerResume = () => {
    if (isShuttingDown()) return
    if (resumeTimer) clearTimer(resumeTimer)
    cancelRetry()
    if (reregisterDelayMs > 0) {
      resumeTimer = setTimer(runPowerRecovery, reregisterDelayMs)
      resumeTimer?.unref?.()
    } else {
      runPowerRecovery()
    }
  }

  const handleChildProcessGone = (_event, details = {}) => {
    if (isShuttingDown()) return
    if (String(details?.type || '').toLowerCase() !== 'gpu') return
    try {
      services?.priceCheckService?.invalidateParkedOverlay?.()
    } catch { /* GPU 重启后清理停泊浮窗失败不影响主进程 */ }
  }

  powerMonitor?.on?.('resume', handlePowerResume)
  powerMonitor?.on?.('unlock-screen', handlePowerResume)
  app?.on?.('child-process-gone', handleChildProcessGone)

  return {
    dispose() {
      if (resumeTimer) {
        clearTimer(resumeTimer)
        resumeTimer = null
      }
      cancelRetry()
      powerMonitor?.removeListener?.('resume', handlePowerResume)
      powerMonitor?.removeListener?.('unlock-screen', handlePowerResume)
      app?.removeListener?.('child-process-gone', handleChildProcessGone)
    }
  }
}

export function schedulePostWindowServices({
  app,
  BrowserWindow,
  powerMonitor = null,
  protocol,
  net,
  lifecycle,
  services,
  ipcHandles
}) {
  const { serverMode, startupTrace, startupLog, isShuttingDown } = lifecycle

  // Register IPC before loading the window, then restore business services in the background.
  setImmediate(() => {
    if (isShuttingDown()) return
    void startupTrace.measure('market-localization', () => services.marketLocalization.initialize())
      .catch(error => startupLog.warn('market-localization', '市集汉化服务初始化失败', error))
    if (services.localizationVersionMonitor && serverMode.mode === 'international') {
      const startupVersionTimer = setTimeout(() => {
        if (isShuttingDown()) return
        void services.localizationVersionMonitor.checkConfiguredInstallations({ detectionSource: 'startup_check' })
          .catch(error => startupLog.warn('localization-version', '启动静默版本检测失败', error))
      }, 3000)
      startupVersionTimer?.unref?.()
    }
    void startupTrace.measure('client-events', () => services.clientEventsService.initialize())
      .then(() => { if (!isShuttingDown()) return services.mapTrackerService.initialize() })
      .catch(error => startupLog.warn('background-services', '后台服务初始化失败', error))
    if (services.affixPatchService) {
      void startupTrace.measure('affix-patch-check', () => services.affixPatchService.checkInBackground({ force: false }))
        .catch(error => startupLog.warn('affix-patch', '启动后台检测词缀补丁失败', error))
    }
  })

  setImmediate(() => {
    if (isShuttingDown()) return
    if (services.analysisRules) {
      void startupTrace.measure('analysis-rules-check', () =>
        services.analysisRules.checkForUpdates({ manual: false })
      ).catch(error => {
        startupLog.warn('analysis-rules', '启动静默检查分析规则更新失败', error)
      }).finally(() => {
        if (isShuttingDown()) return
        setImmediate(() => {
          if (isShuttingDown()) return
          try {
            services.localizationRuntime?.warmSnapshot?.()
          } catch {
            // 后台预热汉化快照失败不影响主流程，首次业务调用时仍会兜底构建
          }
        })
      })
    } else if (services.localizationRuntime?.warmSnapshot) {
      setImmediate(() => {
        if (isShuttingDown()) return
        try {
          services.localizationRuntime.warmSnapshot()
        } catch {
          // 后台预热汉化快照失败不影响主流程
        }
      })
    }
  })

  // 启动游戏前台监视器：门禁开启时仅在游戏窗口位于前台注册用户全局快捷键。
  // 放到窗口创建后的下一个事件循环，避免同步探测 Python 阻塞窗口显示。
  const shortcutRetryController = createShortcutRetryController({
    shortcuts: shortcutManager,
    failureTracker: services.shortcutFailureTracker,
    getMainWindow,
    isShuttingDown,
    defaultRetryDelayMs: 800
  })
  services.shortcutRetryController = shortcutRetryController
  if (services.elevatedAutomation && typeof shortcutManager.setElevatedHotkeyBridge === 'function') {
    const broker = services.elevatedAutomation
    shortcutManager.setElevatedHotkeyBridge({
      isAvailable: () => Boolean(broker.hasActiveConnection?.()),
      syncHotkeys: (entries, options) => broker.syncHotkeys(entries, options),
      onTriggered: handler => {
        const listener = payload => handler(payload)
        broker.on('hotkey-triggered', listener)
        return () => broker.removeListener('hotkey-triggered', listener)
      },
      onAvailabilityChange: handler => {
        const onConnected = () => handler(true)
        const onDisconnected = () => handler(false)
        broker.on('connected', onConnected)
        broker.on('disconnected', onDisconnected)
        return () => {
          broker.removeListener('connected', onConnected)
          broker.removeListener('disconnected', onDisconnected)
        }
      },
      onAsyncStateChange: (scopeState, result) => {
        if (isShuttingDown()) return
        if (result?.success === false && Array.isArray(result.failedDetails) && result.failedDetails.length > 0) {
          shortcutRetryController.handleScopeAttemptResult(result, {
            operation: 'shortcut_scope',
            allowRetry: !result.isRetry && Boolean(scopeState?.gameForeground)
          })
          return
        }
        shortcutRetryController.broadcastScopeState({ retrying: false })
      }
    })
  }
  let lastMismatchProbeAt = 0
  setImmediate(() => {
    if (isShuttingDown()) return
    services.foregroundWatcher = startForegroundWatcher({
      pythonPath: services.startupPythonPath,
      scriptPath: resolveForegroundWatcherScriptPath(app),
      onStateChange: ({ game, title, reason, processName, pid, bounds }) => {
        services.lastGameWindowBounds = game ? bounds : null
        const result = shortcutManager.setScopeActive(game, { title, reason, processName, pid })
        services.mapTrackerService?.setForeground(game)
        services.sanctumService?.setForeground(game)
        services.mechanicFeedbackOverlay?.setGameForeground?.(game)
        services.marketLocalization?.notifyGameActivity?.({ source: 'foreground', game, processName, pid })
        services.syncLoadingFeedbackForeground()
        const normalizedTitle = String(title || '').toLocaleLowerCase()
        if (game === true) {
          try { services.onboardingTelemetryService?.recordMilestone?.('game_detected') } catch { /* ignore telemetry failure */ }
          void services.elevatedHotkeyEnsurer?.ensureForForeground?.({
            gameForeground: true,
            gamePid: pid,
            source: 'foreground'
          })
        }
        if (game === true || normalizedTitle.includes('流放之路') || normalizedTitle.includes('path of exile') || normalizedTitle.includes('流亡黯道')) {
          const now = Date.now()
          if (now - lastMismatchProbeAt >= 2000) {
            lastMismatchProbeAt = now
            void ipcHandles?.system?.refreshGameDpi?.({ force: true }).catch(() => {})
          }
        }
        shortcutRetryController.handleScopeAttemptResult(result, {
          operation: 'shortcut_scope',
          allowRetry: Boolean(game)
        })
      },
      onFailure: (error) => {
        services.lastGameWindowBounds = null
        shortcutRetryController.cancelPendingRetry()
        const result = shortcutManager.setScopeAvailable(false)
        services.mapTrackerService?.setForeground(false)
        services.sanctumService?.setForeground(false)
        services.mechanicFeedbackOverlay?.setGameForeground?.(false)
        services.syncLoadingFeedbackForeground({ available: false })
        shortcutRetryController.handleScopeAttemptResult(result, {
          operation: 'shortcut_scope',
          allowRetry: true
        })
        void services.diagnosticEvents?.record({
          area: 'shortcuts',
          operation: 'shortcut_scope',
          outcome: 'failed',
          reasonCode: 'foreground_watcher_failed',
          metadata: { error: String(error?.message || error) }
        })
      }
    })
  })

  services.systemRecovery = installSystemRecoveryHooks({
    app,
    powerMonitor,
    shortcuts: shortcutManager,
    services,
    getMainWindow,
    isShuttingDown
  })
  services.applicationUpdate?.attachPowerMonitor?.(powerMonitor)

  // 等待窗口加载完成后再通知渲染进程初始化快捷键，并第一时间静默预挂载状态浮窗（不等待网络目录刷新）
  const mainWindow = getMainWindow()
  if (mainWindow) {
    mainWindow.webContents.once('did-finish-load', () => {
      if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
      mainWindow.webContents.send('init-shortcuts')
      if (!isShuttingDown()) {
        void prewarmMechanicRollerAutomation({ primeOverlay: true, prewarmWorker: false }).catch(() => {})
      }
    })
  }

  // 耗时初始化移到窗口显示之后后台执行：登录恢复、官方交易目录刷新。
  // 做装数据仅在首次使用相关 IPC 或图片协议时加载，避免启动阶段阻塞系统响应。
  void (async () => {
    await services.chaosRecipeService.restoreAuth()
    registerUniqueItemImageProtocol({ protocol, net, repository: services.uniqueItemImages })
    try {
      await services.priceCheckService.refreshCatalog({ source: 'background' })
    } catch (error) {
      startupLog.record({
        phase: 'price-check-catalog',
        outcome: 'failed',
        reasonCode: 'official_catalog_unavailable',
        error
      })
    }
    if (services.uniqueImageWarning && serverMode.mode === 'cn') {
      services.priceCheckService.catalogStatus.warning = [
        services.priceCheckService.catalogStatus.warning,
        services.uniqueImageWarning
      ].filter(Boolean).join('；')
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('price-check-catalog-updated')
    }
    if (!isShuttingDown()) {
      if (serverMode.mode === 'international') {
        void services.localization?.refreshClientDictionaryInBackground?.({ allowDiscover: true })
      }
      void prewarmMechanicRollerAutomation({ primeOverlay: true, prewarmWorker: false }).catch(() => {})
    }
  })().catch((error) => {
    startupLog.record({
      phase: 'background-initialization',
      outcome: 'failed',
      reasonCode: 'background_initialization_failed',
      error
    })
  })
}
