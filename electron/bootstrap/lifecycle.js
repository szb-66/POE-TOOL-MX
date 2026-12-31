/**
 * Purpose: Electron 主进程启动引导、崩溃保护、窗口创建与资源清理生命周期模块。
 * Inputs: Electron app/BrowserWindow/dialog/globalShortcut/shell/ipcMain 与服务容器引用。
 * Outputs: 启动元数据、服务器模式控制、诊断与崩溃守护、退出/重启控制器与窗口创建器。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMainWindow, getMainWindow, toggleDevTools } from '../modules/window/manager.js'
import * as windowManager from '../modules/window/manager.js'
import { installExternalLinkPolicy } from '../modules/window/externalLinks.js'
import * as pythonManager from '../modules/python/process.js'
import { fileWatcher } from '../modules/watcher/fileWatcher.js'
import * as shortcutManager from '../modules/shortcuts/manager.js'
import { cleanupCombatProcesses } from '../modules/ipc/combat.js'
import { cleanupBagProcesses } from '../modules/ipc/bag.js'
import { resolveUserDataPath } from '../modules/storage/userDataPath.js'
import { ServerModeController } from '../modules/app/serverMode.js'
import { installServerIpcPolicy, serverShortcutAllowed } from '../modules/app/serverIpcPolicy.js'
import { createEmergencyStopCoordinator } from '../modules/ipc/emergencyStop.js'
import { configureItemFootprintRegistry } from '../modules/items/footprintRegistry.js'
import { createShutdownController } from '../modules/lifecycle/shutdown.js'
import {
  createApplicationRestartController,
  DEVELOPMENT_RESTART_EXIT_CODE
} from '../modules/lifecycle/restart.js'
import { disposeWindowsClipboardHelper } from '../modules/priceCheck/clipboardCapture.js'
import { createStartupLogger } from '../modules/system/startupLog.js'
import { createExitDiagnostics } from '../modules/system/exitDiagnostics.js'
import { disposeStallMonitor, observeStallWindow } from '../modules/telemetry/stallMonitor.js'
import { createCrashGuard } from '../modules/system/crashGuard.js'
import { internationalVerificationFeatures } from '../../shared/serverMode.js'
import { createDevelopmentStartupTrace } from '../../shared/developmentStartupTrace.js'

const bootstrapDir = path.dirname(fileURLToPath(import.meta.url))

export function developmentFaultEnabled(argument) {
  return process.env.NODE_ENV === 'development' && process.argv.includes(argument)
}

export function isManagedDevelopmentRestart() {
  return process.env.NODE_ENV === 'development' && Boolean(process.env.VITE_DEV_SERVER_URL)
}

export function resolveApplicationMetadata(app) {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(bootstrapDir, '../../package.json'), 'utf8'))
  } catch {
    /* 打包环境优先尝试 appPath 下的 package.json */
    try {
      return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'))
    } catch {
      /* 元数据文件不可读时退回 Electron 内置版本号 */
      return { version: app.getVersion() }
    }
  }
}

export function createApplicationLifecycle({
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  globalShortcut,
  ipcMain,
  shell,
  getServices
}) {
  const startupStartedAt = Date.now()
  const startupSafeMode = process.argv.includes('--startup-safe-mode')
  const managedDevelopmentRestart = isManagedDevelopmentRestart()

  let applicationShuttingDown = false
  let startupFailureShown = false
  let applicationCleanupPromise = null
  let startupDashboardReady = false
  let startupRuntimeSettled = false
  let startupInteractiveRecorded = false

  const applicationMetadata = resolveApplicationMetadata(app)
  const feedbackInternalTest = applicationMetadata.feedbackInternalTest === true
  if (startupSafeMode) app.disableHardwareAcceleration()
  app.setPath(
    'userData',
    feedbackInternalTest
      ? path.join(app.getPath('appData'), '流放助手-阿里云测试')
      : resolveUserDataPath(app.getPath('appData'))
  )

  async function settleCleanupPhase(operations, errors) {
    const results = await Promise.allSettled(
      operations.map(operation => Promise.resolve().then(operation))
    )
    for (const result of results) {
      if (result.status === 'rejected') errors.push(result.reason)
    }
  }

  async function prepareLocalizationShutdown() {
    const services = getServices()
    await Promise.all([services?.localization?.shutdown(), services?.marketLocalization?.shutdown()])
  }

  async function cleanupApplicationResources() {
    disposeStallMonitor()
    const services = getServices()
    const errors = []

    await settleCleanupPhase([
      () => services?.marketLocalization?.shutdown(),
      () => services?.dailyUsageService?.stop(),
      () => services?.featureUsageService?.stop(),
      () => services?.onboardingTelemetryService?.stop(),
      () => services?.errorDiagnosticsReporter?.stop(),
      () => services?.presenceService?.stop(),
      () => services?.feedbackEventStream?.stop?.(),
      () => services?.affixPatchService?.dispose?.(),
      () => services?.localizationVersionMonitor?.dispose?.(),
      () => services?.cnPriceObservationReporter?.stop(),
      () => services?.priceTaskRunner?.stop(),
      () => services?.bossProfitService?.dispose?.(),
      () => services?.tradeBrowserWindow?.close(),
      () => services?.stashValuationService?.cancelScan(),
      () => services?.stashValuationService?.cancelSellComparison(),
      () => services?.valuableBasesService?.cancelBatchCheck(),
      () => services?.applicationTray?.dispose(),
      () => services?.chaosRecipeService?.automation?.cleanup(),
      () => services?.stashPickup?.cleanup(),
      () => services?.junfengHighlight?.cleanup(),
      () => services?.bestiaryWithdraw?.cleanup(),
      () => services?.bestiaryControlOverlay?.cleanup(),
      () => services?.faustusManager?.cleanup(),
      () => services?.faustusControlOverlay?.cleanup(),
      () => services?.chaosRecipeService?.overlay?.close(),
      () => services?.chaosControlOverlay?.cleanup(),
      () => services?.priceCheckService?.destroyOverlay(),
      () => disposeWindowsClipboardHelper(),
      () => services?.mapTrackerOverlay?.destroy(),
      () => services?.sanctumService?.shutdown(),
      () => services?.sanctumOverlay?.destroy(),
      () => services?.sanctumControlOverlay?.destroy(),
      () => services?.mapTrackerService?.shutdown({ normal: true }),
      () => services?.clientEventsService?.stop(),
      () => services?.interfaceDetection?.cleanup(),
      () => services?.craftingService?.cleanup(),
      () => services?.pobAdvisor?.dispose(),
      async () => {
        // A timed-out server switch can still occupy the current app until the user retries or exits.
        if (serverMode.restartRequired) return
        await services?.crossProcessInstanceLock?.release?.()
        if (services) services.crossProcessInstanceLock = null
      }
    ], errors)

    await settleCleanupPhase([
      async () => {
        await cleanupCombatProcesses()
      },
      cleanupBagProcesses,
      () => services?.foregroundWatcher?.stop(),
      () => services?.shortcutRetryController?.cancelPendingRetry?.(),
      () => services?.elevatedHotkeyEnsurer?.dispose?.(),
      () => shortcutManager.setElevatedHotkeyBridge?.(null),
      () => services?.systemRecovery?.dispose?.(),
      () => services?.loadingFeedback?.close(),
      pythonManager.cleanup,
      () => services?.elevatedAutomation?.shutdown(),
      () => fileWatcher.stopFileWatcher(),
      () => shortcutManager.unregisterAll(),
      () => globalShortcut.unregisterAll()
    ], errors)

    await settleCleanupPhase([
      () => windowManager.cancelCoordinatePicker(),
      () => windowManager.closeOverlayWindow(),
      () => windowManager.closeStoryOverlayWindow(),
      () => windowManager.closeBagStashOverlayWindow(),
      () => windowManager.closeDebugWindow()
    ], errors)
    services?.loadingFeedbackOverlay?.close()
    if (services) services.loadingFeedbackOverlay = null
    services?.mechanicFeedbackOverlay?.close()
    if (services) services.mechanicFeedbackOverlay = null

    const mainWindow = getMainWindow()
    const auxiliaryWindows = BrowserWindow.getAllWindows()
      .filter(window => window !== mainWindow && !window.isDestroyed())
    await settleCleanupPhase(
      auxiliaryWindows.map(window => () => window.destroy()),
      errors
    )

    if (errors.length) {
      throw new AggregateError(errors, '一个或多个应用资源清理失败')
    }
  }

  function cleanupApplicationResourcesOnce() {
    if (!applicationCleanupPromise) {
      applicationCleanupPromise = exitDiagnostics.cleanup(cleanupApplicationResources)
    }
    return applicationCleanupPromise
  }

  const serverMode = new ServerModeController({
    userDataPath: app.getPath('userData'),
    verificationFeatures: internationalVerificationFeatures(process.argv, { isPackaged: app.isPackaged }),
    prepareCleanup: prepareLocalizationShutdown,
    cleanup: async () => {
      const services = getServices()
      services?.priceTaskRunner?.stop()
      services?.bossProfitService?.cancelAutoBackfill?.('server-switch')
      services?.priceCheckService?.clear()
      const result = await createEmergencyStopCoordinator({
        chaosRecipe: services?.chaosRecipeService,
        stashPickup: services?.stashPickup,
        junfeng: services?.junfengHighlight,
        bestiary: services?.bestiaryWithdraw,
        faustus: services?.faustusManager,
        mapTracker: services?.mapTrackerService,
        sanctum: services?.sanctumService
      }).stopAll('server-switch')
      if (!result.success) throw new Error('自动化未能停止')
    },
    finalizeCleanup: cleanupApplicationResourcesOnce,
    restart: () => {
      shutdownController.markCleanupComplete()
      if (managedDevelopmentRestart) exitApplicationImmediately(DEVELOPMENT_RESTART_EXIT_CODE)
      else {
        app.relaunch()
        app.quit()
      }
    }
  })
  serverMode.persistUnconfirmedState()

  configureItemFootprintRegistry({
    serverId: serverMode.mode
  })
  if (serverMode.mode === 'international') fileWatcher.configureDirectory(serverMode.dataPath('automation'))
  installServerIpcPolicy(ipcMain, serverMode)
  ipcMain.on('server-mode:context', event => { event.returnValue = serverMode.context })
  ipcMain.handle('server-mode:confirm', (event) => {
    if (event.sender !== getMainWindow()?.webContents) return { success: false, error: '只允许主窗口确认服务器模式' }
    try {
      const result = serverMode.confirmCurrent()
      const services = getServices()
      void services?.dailyUsageService?.reportServerConfirmed?.(serverMode.mode)?.catch?.(() => {})
      try { services?.onServerModeConfirmed?.() } catch { /* ignore */ }
      return result
    } catch (error) {
      return { success: false, error: error?.message || '保存区服确认状态失败' }
    }
  })
  ipcMain.handle('server-mode:switch', async (event, id) => {
    const mainWindow = getMainWindow()
    const priceCheckOverlayWindow = getServices()?.priceCheckService?.overlay?.window
    const isMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    const isPriceCheckOverlay = priceCheckOverlayWindow && !priceCheckOverlayWindow.isDestroyed() && event.sender === priceCheckOverlayWindow.webContents
    if (!isMain && !isPriceCheckOverlay) return { success: false, error: '只允许主窗口切换服务器' }
    const result = await serverMode.switchTo(id)
    if (isPriceCheckOverlay && result?.success) {
      try { getServices()?.priceCheckService?.closeOverlay?.('server-switch') } catch { /* ignore overlay close error */ }
    }
    return result
  })
  shortcutManager.setServerInputPolicy(key => serverShortcutAllowed(serverMode.context, key, serverMode.switching))

  const crashDumpsPath = path.join(app.getPath('userData'), 'crashes')
  const startupTrace = createDevelopmentStartupTrace({ env: app.isPackaged ? {} : process.env })
  const startupLog = createStartupLogger({
    userDataPath: app.getPath('userData'),
    onRecord: event => startupTrace.record(event.phase, event.outcome, event.reasonCode)
  })
  const applicationVersion = applicationMetadata.version || app.getVersion()
  const exitDiagnostics = createExitDiagnostics({ app, log: startupLog })

  try {
    fs.mkdirSync(crashDumpsPath, { recursive: true })
    app.setPath('crashDumps', crashDumpsPath)
  } catch (error) {
    startupLog.record({ phase: 'crashpad', outcome: 'warning', reasonCode: 'crash_directory_unavailable', error })
  }
  startupLog.record({
    phase: 'app-start',
    outcome: 'started',
    reasonCode: 'none',
    message: `version=${applicationVersion} electron=${process.versions.electron} platform=${process.platform} release=${os.release()} arch=${process.arch} safeMode=${startupSafeMode}`
  })
  try {
    crashReporter.start({
      productName: '流放助手',
      uploadToServer: false,
      globalExtra: { applicationVersion, startupSafeMode: String(startupSafeMode) }
    })
    startupLog.record({ phase: 'crashpad', outcome: 'succeeded', reasonCode: 'none' })
  } catch (error) {
    startupLog.record({ phase: 'crashpad', outcome: 'failed', reasonCode: 'crashpad_start_failed', error })
  }

  function showStartupFailure({ reasonCode = 'startup_failed', details = null } = {}) {
    if (startupFailureShown || applicationShuttingDown) return
    startupFailureShown = true
    startupLog.record({
      phase: 'startup-failure',
      outcome: 'failed',
      reasonCode,
      message: '已向用户显示本地诊断材料位置'
    })
    if (developmentFaultEnabled('--diagnostic-exit-on-unrecoverable')) {
      exitDiagnostics.request('diagnostic_unrecoverable')
      applicationShuttingDown = true
      app.exit(2)
      return
    }
    const extraHint = (reasonCode === 'renderer_launch_failed' && Number(details?.exitCode) === 18)
      ? '\n\n排查建议：检测到 Chromium 渲染进程沙箱创建失败（exitCode=18）。如果您正在使用 Windows 内置 Administrator 账户、AppLocker 策略或受限目录，请尝试改用普通 Windows 用户账户登录，将软件安装到普通本地目录并将安装目录加入安全软件信任区。'
      : ''
    try {
      dialog.showErrorBox(
        '流放助手启动失败',
        `应用启动失败（${reasonCode}）。${extraHint}\n\n启动日志：${startupLog.filePath}\n崩溃转储：${crashDumpsPath}\n\n这些文件不会自动上传，请在反馈问题时主动提供。`
      )
    } catch {
      // 原生提示不可用时仍保留已落盘日志。
    }
    applicationShuttingDown = true
    exitDiagnostics.request('startup_failure')
    app.exit(1)
  }

  const crashGuard = createCrashGuard({
    app,
    log: startupLog,
    exitDiagnostics,
    startedAt: startupStartedAt,
    safeMode: startupSafeMode,
    onUnrecoverable: showStartupFailure,
    onFatalError: (reasonCodeValue, error) => {
      try {
        void getServices()?.errorDiagnosticsReporter?.recordRuntimeError?.({
          moduleKey: 'ipc_main',
          errorCode: String(reasonCodeValue || 'UNCAUGHT_EXCEPTION').toUpperCase(),
          error,
          stage: 'main_process_fatal'
        })
      } catch { /* ignore telemetry failure */ }
    },
    isShuttingDown: () => applicationShuttingDown
  })
  crashGuard.install()

  const shutdownController = createShutdownController({
    app,
    prepareCleanup: prepareLocalizationShutdown,
    cleanup: cleanupApplicationResourcesOnce
  })

  function exitApplicationImmediately(code) {
    disposeStallMonitor()
    const services = getServices()
    applicationShuttingDown = true
    try { services?.applicationUpdate?.dispose() } catch { /* 立即退出路径忽略更新器清理异常 */ }
    try { crashGuard.dispose() } catch { /* 立即退出路径忽略崩溃守卫清理异常 */ }
    try { globalShortcut.unregisterAll() } catch { /* 立即退出路径忽略全局快捷键注销异常 */ }
    try { shortcutManager.unregisterAll() } catch { /* 立即退出路径忽略快捷键管理器注销异常 */ }
    app.exit(code)
  }

  const applicationRestartController = createApplicationRestartController({
    prepareCleanup: prepareLocalizationShutdown,
    exitDiagnostics,
    cleanup: cleanupApplicationResourcesOnce,
    clearCache: async () => {
      const mainWindow = getMainWindow()
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
        throw new Error('强制刷新时主窗口已不可用')
      }
      await mainWindow.webContents.session.clearCache()
    },
    markCleanupComplete: () => shutdownController.markCleanupComplete(),
    restart: () => {
      if (managedDevelopmentRestart) {
        exitApplicationImmediately(DEVELOPMENT_RESTART_EXIT_CODE)
        return
      }
      app.relaunch()
      app.quit()
    },
    onError: error => startupLog.record({
      phase: 'application-restart',
      outcome: 'failed',
      reasonCode: 'force_refresh_failed',
      error
    }),
    terminateAfterFailure: () => exitApplicationImmediately(1)
  })

  const startupDiagnostics = {
    record(event, sender) {
      const mainWindow = getMainWindow()
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== sender) return false
      const recorded = startupLog.record(event)
      if (event?.phase === 'dashboard' && event?.outcome === 'succeeded') startupDashboardReady = true
      if (event?.phase === 'renderer-runtime' && ['succeeded', 'failed'].includes(event?.outcome)) startupRuntimeSettled = true
      if (!startupInteractiveRecorded && startupDashboardReady && startupRuntimeSettled) {
        startupInteractiveRecorded = true
        startupTrace.record('interactive', 'succeeded')
        if (developmentFaultEnabled('--diagnostic-server-roundtrip')) {
          setImmediate(async () => {
            const reportFile = path.resolve(bootstrapDir, '../..', '.cache', 'server-switch-verification.json')
            try {
              const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'))
              report.visited.push(serverMode.mode)
              const target = report.sequence.shift()
              fs.writeFileSync(reportFile, JSON.stringify(report))
              if (target) {
                const result = await serverMode.switchTo(target)
                if (!result.success) throw new Error('switch-failed')
              } else {
                exitDiagnostics.request('diagnostic_server_roundtrip')
                void shutdownController.requestShutdown()
              }
            } catch {
              startupLog.record({ phase: 'server-switch-verification', outcome: 'failed', reasonCode: 'server_switch_failed' })
              app.exit(1)
            }
          })
          return recorded
        }
        if (developmentFaultEnabled('--diagnostic-exit-after-interactive')) {
          setImmediate(() => {
            exitDiagnostics.request('diagnostic_interactive')
            void shutdownController.requestShutdown()
            setTimeout(() => app.exit(0), 3000).unref()
          })
        }
      }
      if (developmentFaultEnabled('--diagnostic-startup-json')) {
        console.log(`@@POE_STARTUP@@${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}`)
      }
      if (recorded && event?.reasonCode === 'none' && event?.phase === 'renderer' && event?.outcome === 'succeeded') {
        crashGuard.markStartupComplete()
      }
      if (event?.reasonCode === 'none' && event?.phase === 'renderer' && event?.outcome === 'succeeded' &&
          developmentFaultEnabled('--diagnostic-exit-after-mounted')) {
        setImmediate(() => { exitDiagnostics.request('diagnostic_mounted'); app.quit() })
      }
      if (event?.reasonCode === 'none' && event?.phase === 'dashboard' && event?.outcome === 'succeeded' &&
          developmentFaultEnabled('--diagnostic-exit-after-dashboard-ready')) {
        setImmediate(() => {
          exitDiagnostics.request('diagnostic_dashboard')
          void shutdownController.requestShutdown()
          // 仅诊断基准使用：给正常清理短暂窗口，避免后台网络恢复让六轮基准长期挂起。
          setTimeout(() => app.exit(0), 3000).unref()
        })
      }
      return recorded
    }
  }

  function createApplicationWindow() {
    const services = getServices()
    startupLog.record({ phase: 'main-window', outcome: 'started', reasonCode: 'none' })
    const window = createMainWindow({
      beforeLoad: mainWindow => {
        // 在 loadURL/loadFile 前安装主窗口外链策略；国服登录窗保留独立 Session 导航。
        installExternalLinkPolicy(mainWindow.webContents, (url) => shell.openExternal(url))
        observeStallWindow(mainWindow)
        crashGuard.observeWindow(mainWindow)
        if (mainWindow.isVisible()) startupTrace.record('window-visible')
        else mainWindow.once('show', () => startupTrace.record('window-visible'))
      },
      diagnosticFailLoad: developmentFaultEnabled('--diagnostic-fail-load'),
      requestForceRefresh: () => applicationRestartController.requestRestart()
    })
    window.on('close', (event) => {
      const source = exitDiagnostics.windowCloseSource(window)
      exitDiagnostics.record('window-close-request', source)
      if (services?.applicationTray?.handleMainWindowClose(event, window)) return
      exitDiagnostics.request(source)
      shutdownController.handleMainWindowClose()
    })
    window.on('focus', () => services?.syncLoadingFeedbackForeground?.())
    window.on('blur', () => services?.syncLoadingFeedbackForeground?.())
    services?.applicationUpdate?.attachMainWindow?.(window)
    startupLog.record({ phase: 'main-window', outcome: 'succeeded', reasonCode: 'none' })
    if (developmentFaultEnabled('--diagnostic-crash-renderer')) {
      window.webContents.once('did-finish-load', () => {
        setImmediate(() => {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.forcefullyCrashRenderer()
          }
        })
      })
    }
    return window
  }

  function registerAppLifecycleHooks() {
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createApplicationWindow()
      }
    })

    // 仅开发环境注册全局开发者工具快捷键；生产环境由主窗口内 before-input-event 响应，不劫持其他软件 F12
    if (!app.isPackaged) {
      globalShortcut.register('F12', () => {
        toggleDevTools()
      })
      globalShortcut.register('CommandOrControl+Shift+I', () => {
        toggleDevTools()
      })
    }
  }

  function registerProcessQuitHooks() {
    app.on('before-quit', () => {
      if (applicationShuttingDown) return
      applicationShuttingDown = true
      getServices()?.applicationUpdate?.dispose()
      startupLog.record({ phase: 'app-shutdown', outcome: 'started', reasonCode: 'none' })
    })

    app.on('will-quit', () => {
      crashGuard.dispose()
      globalShortcut.unregisterAll()
      shortcutManager.unregisterAll()
    })

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        exitDiagnostics.request('window_all_closed')
        app.quit()
      }
    })
  }

  return {
    applicationMetadata,
    applicationVersion,
    feedbackInternalTest,
    startupSafeMode,
    serverMode,
    startupTrace,
    startupLog,
    exitDiagnostics,
    crashGuard,
    shutdownController,
    applicationRestartController,
    startupDiagnostics,
    isShuttingDown: () => applicationShuttingDown,
    prepareLocalizationShutdown,
    cleanupApplicationResourcesOnce,
    showStartupFailure,
    createApplicationWindow,
    registerAppLifecycleHooks,
    registerProcessQuitHooks
  }
}
