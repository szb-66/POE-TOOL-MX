/**
 * Purpose: 主进程业务服务容器工厂，统一初始化并收敛主进程核心服务实例。
 * Inputs: Electron APIs 与 lifecycle 控制器（serverMode/startupLog/startupTrace/exitDiagnostics 等）。
 * Outputs: 包含全部主进程服务引用的 container 对象（含 mapTracker、stashValuation、sanctum、查价、汉化等）。
 */
import { seasonAsset } from '../modules/season.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getMainWindow } from '../modules/window/manager.js'
import { withStallMonitorPaused } from '../modules/telemetry/stallMonitor.js'
import * as windowManager from '../modules/window/manager.js'
import { registerLocalMediaProtocol } from '../modules/window/localMediaProtocol.js'
import * as pythonManager from '../modules/python/process.js'
import * as pythonDetector from '../modules/python/detector.js'
import { fileWatcher } from '../modules/watcher/fileWatcher.js'
import * as shortcutManager from '../modules/shortcuts/manager.js'
import { itemFootprintRegistry } from '../modules/items/footprintRegistry.js'
import { CraftingService } from '../modules/crafting/service.js'
import { PoeCnAuthService } from '../modules/chaosRecipe/auth.js'
import { PobExportService } from '../modules/pobExport/service.js'
import { PobLauncherService, createElectronNetFetch } from '../modules/pobLauncher/service.js'
import { PobAdvisorService } from '../modules/pobAdvisor/service.js'
import { PoeCnStashClient } from '../modules/chaosRecipe/stashClient.js'
import { ChaosRecipeService } from '../modules/chaosRecipe/service.js'
import { ChaosRecipeOverlayManager } from '../modules/chaosRecipe/overlay.js'
import { ChaosRecipeAutomationManager } from '../modules/chaosRecipe/automation.js'
import { ChaosRecipeControlOverlay } from '../modules/chaosRecipe/controlOverlay.js'
import { InterfaceDetectionCoordinator } from '../modules/interfaceDetection/coordinator.js'
import { AutomationLock } from '../modules/automation/lock.js'
import { createApplicationTrayController } from '../modules/lifecycle/tray.js'
import { createEmergencyStopCoordinator } from '../modules/ipc/emergencyStop.js'
import {
  createCnOfficialTradeCatalog,
  loadInternationalTradeCatalog,
  loadTradeCatalog
} from '../modules/priceCheck/catalog.js'
import {
  enrichOfficialItemsWithImages,
  registerUniqueItemImageProtocol,
  UniqueItemImageRepository
} from '../modules/priceCheck/uniqueItemSnapshot.js'
import { PoeCnTradeClient } from '../modules/priceCheck/client.js'
import { PriceCheckService } from '../modules/priceCheck/service.js'
import { PriceCheckSelectionHabitStore } from '../modules/priceCheck/selectionHabits.js'
import { PriceCheckOverlayManager } from '../modules/priceCheck/overlay.js'
import {
  capturePoeItemText,
  diagnoseWindowsClipboardEmpty,
  disposeWindowsClipboardHelper,
  sendWindowsCopy,
  warmWindowsClipboardHelper
} from '../modules/priceCheck/clipboardCapture.js'
import { LocalizationService } from '../modules/localization/service.js'
import { detectGameClientKind } from '../modules/localization/clientInstallation.js'
import { LocalizationRuntime } from '../modules/localization/runtime.js'
import { LocalizationVersionMonitor } from '../modules/localization/versionMonitor.js'
import { LocalizationVersionTelemetryReporter } from '../modules/localization/versionTelemetryReporter.js'
import { MarketLocalizationService } from '../modules/marketLocalization/service.js'
import { AffixPatchDetectionService } from '../modules/affixPatch/service.js'
import { AffixPatchTelemetryReporter } from '../modules/affixPatch/telemetryReporter.js'
import { AnalysisRulesManager } from '../modules/analysisRules/manager.js'
import { ClientEventSettingsRepository } from '../modules/clientEvents/settingsRepository.js'
import { ClientEventsService } from '../modules/clientEvents/service.js'
import { detectRunningClientLogPath } from '../modules/clientEvents/pathDetection.js'
import {
  createClientProcessProbeClient,
  resolveClientProcessProbeScriptPath
} from '../modules/clientEvents/processDetection.js'
import { setModifierReleaseHandler } from '../modules/python/process.js'
import { MapTrackerRepository } from '../modules/mapTracker/repository.js'
import { MapTrackerService } from '../modules/mapTracker/service.js'
import { MapTrackerOverlayManager } from '../modules/mapTracker/overlay.js'
import { createMapTrackerPriceAdapter } from '../modules/mapTracker/priceAdapter.js'
import { SanctumRepository } from '../modules/sanctum/repository.js'
import { SanctumService } from '../modules/sanctum/service.js'
import { createLocalizedSanctumCatalog } from '../modules/sanctum/localization.js'
import { SanctumControlOverlay } from '../modules/sanctum/controlOverlay.js'
import { SanctumOverlay } from '../modules/sanctum/overlay.js'
import { SanctumCalibrationEditor } from '../modules/sanctum/calibration.js'
import { SanctumLiveDriver } from '../modules/sanctum/liveDriver.js'
import { listSanctumSamples, replaySanctumSample } from '../modules/sanctum/replay.js'
import { withCalibrationGameWindow } from '../modules/sanctum/calibrationWindow.js'
import { StashPickupManager } from '../modules/stashPickup/manager.js'
import { JunfengHighlightManager } from '../modules/junfeng/manager.js'
import { BestiaryWithdrawManager } from '../modules/bestiary/manager.js'
import { BestiaryControlOverlay } from '../modules/bestiary/overlay.js'
import { loadWindowState, saveWindowState } from '../modules/window/state.js'
import { FaustusManager } from '../modules/faustus/manager.js'
import { FaustusRepriceOverlay } from '../modules/faustus/overlay.js'
import { InternationalDcRateService } from '../modules/faustus/internationalDcRate.js'
import { CnDcRateService } from '../modules/faustus/cnDcRate.js'
import { CnPriceDbProvider } from '../modules/cnPriceDb/cnPriceDbProvider.js'
import { CrowdsourcedPriceProvider, attachCrowdsourcedToCatalog } from '../modules/cnPriceDb/crowdsourcedPriceProvider.js'
import { CnPriceObservationReporter } from '../modules/cnPriceDb/observationReporter.js'
import { PriceTaskRunner } from '../modules/cnPriceDb/priceTaskRunner.js'
import { PoeNinjaPriceProvider } from '../modules/stashValuation/priceProvider.js'
import { StashValuationClient } from '../modules/stashValuation/stashClient.js'
import { StashValuationRepository } from '../modules/stashValuation/repository.js'
import { StashValuationService } from '../modules/stashValuation/service.js'
import { ValuableBasesService, resolveValuableBasesPaths } from '../modules/valuableBases/service.js'
import { BossProfitService, resolveBossProfitCacheFile } from '../modules/bossProfit/service.js'
import { BeastMarketService, resolveBeastMarketCacheFile } from '../modules/beastMarket/service.js'
import { AtlasTreeVariantMarketService } from '../modules/atlasTree/variantMarketService.js'
import { ChallengeSyncService } from '../modules/challenges/syncService.js'
import { ChallengeMarketQueryService } from '../modules/challenges/marketQueryService.js'
import { ChallengeStateRepository } from '../modules/challenges/stateRepository.js'
import { AtlasPassivesRefreshService } from '../modules/challenges/atlasPassivesRefreshService.js'
import { WINDOW_TITLES, resolveAppIcon } from '../modules/window/createAppWindow.js'
import { TradeBrowserWindowManager } from '../modules/window/tradeBrowserWindow.js'
import { installExternalLinkPolicy } from '../modules/window/externalLinks.js'
import { RecognitionFeedbackOverlayManager } from '../modules/window/recognitionFeedbackOverlay.js'
import { getDisplayPhysicalBounds } from '../modules/window/coordinates.js'
import { GameWindowTitleRegistry } from '../modules/system/gameWindowTitles.js'
import { detectGameDpi, getGameClientPhysicalBounds } from '../modules/system/gameDpi.js'
import { WindowActivationService } from '../modules/window/activation.js'
import { DiagnosticEventStore } from '../modules/system/diagnosticEventStore.js'
import { createPythonLogBuffer, setSharedPythonLogBuffer } from '../modules/system/diagnosticCollectors.js'
import { ApplicationUpdateService } from '../modules/update/service.js'
import { InstalledUpdateRepository } from '../modules/update/installedUpdateRepository.js'
import { FEEDBACK_CONFIG } from '../modules/feedback/config.js'
import { FeedbackAuthClient } from '../modules/feedback/auth.js'
import { FeedbackCloudClient } from '../modules/feedback/cloudClient.js'
import { FeedbackEventStreamClient } from '../modules/feedback/eventStream.js'
import { FeedbackService } from '../modules/feedback/service.js'
import { DailyUsageService } from '../modules/dailyUsage/service.js'
import { FeatureUsageService } from '../modules/featureUsage/service.js'
import { OnboardingTelemetryService } from '../modules/onboardingTelemetry/service.js'
import { ErrorDiagnosticsReporter } from '../modules/telemetry/errorDiagnosticsReporter.js'
import { PresenceService } from '../modules/presence/service.js'
import { detectAdministrator } from '../modules/system/diagnostics.js'
import { resolveEffectiveGameLanguage } from '../../shared/gameLanguage.js'
import { formatPrimaryDisplayPhysicalResolution } from '../../shared/onboardingTelemetryCatalog.js'
import { LoadingFeedbackCoordinator } from '../modules/loadingFeedback/coordinator.js'
import { LoadingFeedbackOverlayManager } from '../modules/loadingFeedback/overlay.js'
import { MechanicFeedbackOverlayManager } from '../modules/combat/mechanicFeedbackOverlay.js'
import { LOADING_FEEDBACK_CHANNEL } from '../../shared/loadingFeedback.js'
import {
  configureElevatedAutomation,
  createWindowsElevatedAutomation,
  resolveElevatedAutomationPythonPath,
  resolveElevatedHostPath,
  resolveElevatedLauncherPath,
  resolveElevatedResourceRoot
} from '../modules/elevatedAutomation/index.js'

const bootstrapDir = path.dirname(fileURLToPath(import.meta.url))

function resolveOverlayOutsideClickScriptPath(app) {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'overlay_outside_click.py')]
    : [
        path.resolve(bootstrapDir, '../../src/assets/scripts/overlay_outside_click.py'),
        path.join(app.getAppPath(), 'src/assets/scripts/overlay_outside_click.py')
      ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || ''
}

export async function createServices({
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  nativeImage,
  protocol,
  net,
  screen,
  shell,
  session,
  lifecycle,
  crossProcessInstanceLock
}) {
  const {
    serverMode,
    startupTrace,
    startupLog,
    exitDiagnostics,
    shutdownController,
    applicationVersion,
    feedbackInternalTest,
    prepareLocalizationShutdown,
    cleanupApplicationResourcesOnce,
    isShuttingDown
  } = lifecycle

  const container = {
    crossProcessInstanceLock,
    craftingService: null,
    chaosRecipeService: null,
    poeCnSession: null,
    tradeBrowserWindow: null,
    interfaceDetection: null,
    automationLock: null,
    chaosControlOverlay: null,
    analysisRules: null,
    priceCheckService: null,
    localization: null,
    localizationRuntime: null,
    localizationVersionMonitor: null,
    localizationVersionTelemetryReporter: null,
    marketLocalization: null,
    affixPatchService: null,
    affixPatchTelemetryReporter: null,
    clientEventsService: null,
    mapTrackerService: null,
    mapTrackerOverlay: null,
    stashValuationService: null,
    valuableBasesService: null,
    bossProfitService: null,
    beastMarketService: null,
    crowdsourcedPriceProvider: null,
    priceTaskRunner: null,
    atlasTreeVariantMarketService: null,
    challengeSyncService: null,
    challengeMarketQueryService: null,
    challengeStateRepository: null,
    atlasPassivesRefreshService: null,
    sanctumService: null,
    sanctumOverlay: null,
    sanctumControlOverlay: null,
    stashPickup: null,
    junfengHighlight: null,
    bestiaryWithdraw: null,
    bestiaryControlOverlay: null,
    elevatedAutomation: null,
    faustusManager: null,
    faustusControlOverlay: null,
    gameWindowTitles: null,
    windowActivation: null,
    applicationTray: null,
    diagnosticEvents: null,
    pythonLogBuffer: null,
    userDataPath: app.getPath('userData'),
    foregroundWatcher: null,
    applicationUpdate: null,
    feedbackService: null,
    feedbackEventStream: null,
    dailyUsageService: null,
    featureUsageService: null,
    onboardingTelemetryService: null,
    errorDiagnosticsReporter: null,
    presenceService: null,
    loadingFeedback: null,
    loadingFeedbackOverlay: null,
    mechanicFeedbackOverlay: null,
    chaosAuth: null,
    accountLeague: null,
    chaosStashClient: null,
    pobExport: null,
    pobLauncher: null,
    pobAdvisor: null,
    uniqueItemImages: null,
    uniqueImageWarning: '',
    startupPythonPath: '',
    lastGameWindowBounds: null,
    syncLoadingFeedbackForeground({ available = true } = {}) {
      if (!container.loadingFeedback) return
      const main = getMainWindow()
      if (main && !main.isDestroyed() && main.isFocused()) {
        container.loadingFeedback.setForeground({ kind: 'app' })
      } else if (shortcutManager.getScopeState().gameForeground && container.lastGameWindowBounds) {
        container.loadingFeedback.setForeground({ kind: 'game', gameBounds: container.lastGameWindowBounds })
      } else {
        container.loadingFeedback.setForeground({ kind: available ? 'other' : 'unavailable' })
      }
    }
  }

  container.pythonLogBuffer = createPythonLogBuffer({ maxLines: 100 })
  setSharedPythonLogBuffer(container.pythonLogBuffer)

  // Start probing concurrently with independent service setup; no synchronous subprocess on this path.
  const pythonRuntimePending = startupTrace.measure('python-runtime', () => pythonDetector.resolvePythonRuntimeAsync())
  void pythonRuntimePending.catch(() => {})

  container.gameWindowTitles = new GameWindowTitleRegistry({
    userDataPath: serverMode.dataPath(),
    defaultTitles: serverMode.server.windowTitles
  })
  container.gameWindowTitles.initialize()

  const resolveAppDirectory = () => (
    app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
  )

  container.elevatedAutomation = createWindowsElevatedAutomation({
    standardElevationCacheTtlMs: 30000,
    getGameWindowTargets: () => ({
      titles: container.gameWindowTitles?.getTitles?.() || [],
      processNames: container.gameWindowTitles?.getProcessNames?.() || []
    }),
    resolveRuntime: async () => {
      const pythonPath = await resolveElevatedAutomationPythonPath(pythonDetector)
      if (!pythonPath) return null
      return {
        pythonPath,
        hostPath: resolveElevatedHostPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath }),
        launcherPath: resolveElevatedLauncherPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath }),
        resourceRoot: resolveElevatedResourceRoot({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath })
      }
    },
    onElevationBlocked: payload => {
      try {
        container.onboardingTelemetryService?.recordElevationBlocked?.('broker', payload?.reason || 'av_blocked')
      } catch { /* ignore telemetry failure */ }
      const mainWindow = getMainWindow()
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
      mainWindow.webContents.send('elevated-automation:blocked', {
        reason: String(payload?.reason || 'AV_BLOCKED'),
        detectedAvNames: Array.isArray(payload?.detectedAvNames) ? payload.detectedAvNames : [],
        appDirectory: resolveAppDirectory(),
        ...(payload?.missingPath ? { missingPath: String(payload.missingPath) } : {}),
        message: String(payload?.message || '管理员权限请求疑似被安全软件拦截')
      })
    }
  })
  configureElevatedAutomation(container.elevatedAutomation)

  container.windowActivation = new WindowActivationService({
    gameWindowRegistry: container.gameWindowTitles,
    getMainWindow,
    pythonPathProvider: () => pythonDetector.detectPythonPath(),
    currentServerIdProvider: () => serverMode.server.id,
    onGameNotFound: context => container.onboardingTelemetryService?.recordGameNotDetected(context),
    onElevationBlocked: reason => container.onboardingTelemetryService?.recordElevationBlocked?.('windowActivation', reason),
    getFastForegroundContext: () => {
      const scope = shortcutManager.getScopeState?.() || {}
      const detectState = container.interfaceDetection?.getState?.() || {}
      // 界面检测进程仅在状态变化时上报，失焦会在 200ms 内立即发 foreground=false；
      // 因此运行中且未重载、收到过首帧且仍为 foreground=true 时直接视为游戏前台，避免开仓停留超过 2 秒误退回慢路径。
      const detectionForeground = Boolean(
        detectState.running
        && !detectState.reloading
        && detectState.foreground === true
        && Number(detectState.receivedAt) > 0
      )
      const foreground = detectionForeground || Boolean(scope.gameForeground)
      const broker = container.elevatedAutomation
      const elevationVerified = Boolean(
        broker?.currentElevatedCache === true
        || broker?.hasActiveConnection?.()
        || broker?.hasStandardGameElevationCache?.()
      )
      return {
        foreground,
        elevationVerified,
        target: scope.title && scope.processName
          ? { title: scope.title, processName: scope.processName }
          : undefined
      }
    }
  })
  windowManager.configureWindowActivation(container.windowActivation)

  const trayIcon = nativeImage.createFromPath(path.resolve(bootstrapDir, '../../src/assets/images/LOGO-dark.png'))
  let trayEmergencyStopCoordinator = null
  const getTrayEmergencyStopCoordinator = () => {
    if (!trayEmergencyStopCoordinator) {
      trayEmergencyStopCoordinator = createEmergencyStopCoordinator({
        chaosRecipe: container.chaosRecipeService,
        stashPickup: container.stashPickup,
        junfeng: container.junfengHighlight,
        bestiary: container.bestiaryWithdraw,
        faustus: container.faustusManager,
        mapTracker: container.mapTrackerService,
        sanctum: container.sanctumService
      })
    }
    return trayEmergencyStopCoordinator
  }
  container.applicationTray = createApplicationTrayController({
    app,
    exitDiagnostics,
    icon: trayIcon,
    serverLabel: serverMode.server?.label || '',
    createTray: value => new Tray(value),
    createMenu: template => Menu.buildFromTemplate(template),
    getMainWindow,
    activateMain: () => container.windowActivation.activateMain({ source: 'tray' }),
    onEmergencyStop: async (reason = 'tray') => {
      const result = await getTrayEmergencyStopCoordinator().stopAll(reason)
      const stoppedLabels = (result?.stopped || []).map(item => item.label || item.id).join('、')
      startupLog.record({
        phase: 'tray-emergency-stop',
        outcome: result?.failed?.length ? 'failed' : 'succeeded',
        reasonCode: result?.failed?.length ? 'emergency_stop_failed' : 'none',
        message: stoppedLabels ? `已急停：${stoppedLabels}` : '无运行中的自动化任务'
      })
      return result
    },
    requestCloseChoice: () => {
      const window = getMainWindow()
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('window-close-choice-requested')
      }
    },
    isQuitting: () => isShuttingDown() || shutdownController.state !== 'idle' || serverMode.restartRequired
  })

  container.diagnosticEvents = new DiagnosticEventStore({
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion()
  })

  const installedUpdateRepository = new InstalledUpdateRepository({ userDataPath: app.getPath('userData') })
  const installedUpdate = await startupTrace.measure(
    'installed-update',
    () => installedUpdateRepository.loadForVersion(app.getVersion())
  )
  const updateSupported = app.isPackaged && !feedbackInternalTest
  const autoUpdater = updateSupported
    ? (await import('electron-updater')).default.autoUpdater
    : { on() {}, removeListener() {}, setFeedURL() {} }
  container.applicationUpdate = new ApplicationUpdateService({
    prepareCleanup: prepareLocalizationShutdown,
    exitDiagnostics,
    updater: autoUpdater,
    currentVersion: app.getVersion(),
    isPackaged: updateSupported,
    waitForConfigure: true,
    cleanup: cleanupApplicationResourcesOnce,
    markCleanupComplete: () => shutdownController.markCleanupComplete(),
    requestShutdown: () => app.quit(),
    installedUpdateRepository,
    installedUpdate
  })
  container.applicationUpdate.on('state-changed', state => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('update-state-changed', state)
    }
  })

  const feedbackAuth = new FeedbackAuthClient({
    config: FEEDBACK_CONFIG,
    userDataPath: app.getPath('userData')
  })
  container.feedbackEventStream = new FeedbackEventStreamClient({
    config: FEEDBACK_CONFIG,
    auth: feedbackAuth,
    logger: startupLog,
    onEvent: payload => {
      const mainWindow = getMainWindow()
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('feedback:realtime-event', payload)
      }
    }
  })
  app.once('before-quit', () => container.feedbackEventStream?.stop())
  app.once('will-quit', () => container.feedbackEventStream?.stop())
  const feedbackCloud = new FeedbackCloudClient({ config: FEEDBACK_CONFIG, auth: feedbackAuth })
  container.feedbackService = new FeedbackService({
    config: FEEDBACK_CONFIG,
    auth: feedbackAuth,
    cloud: feedbackCloud,
    eventStream: container.feedbackEventStream,
    appVersion: app.getVersion(),
    locale: app.getLocale()
  })
  // 优先使用 Electron Chromium 网络栈（net.fetch），自动遵循 Windows 系统代理/PAC
  const electronNetFetch = typeof net?.fetch === 'function'
    ? (url, options) => net.fetch(url, options)
    : fetch
  const sharedCnPriceDbProvider = serverMode.mode === 'cn'
    ? new CnPriceDbProvider({
        config: FEEDBACK_CONFIG,
        cacheDir: serverMode.dataPath('cn-price-db/price-cache'),
        fetchImpl: electronNetFetch
      })
    : null
  const sharedCrowdsourcedPriceProvider = new CrowdsourcedPriceProvider({
    realm: serverMode.mode,
    config: FEEDBACK_CONFIG,
    cacheDir: serverMode.dataPath('crowdsourced-prices'),
    fetchImpl: electronNetFetch
  })
  const sharedCnPriceObservationReporter = serverMode.mode === 'cn'
    ? new CnPriceObservationReporter({
        cloudClient: feedbackCloud,
        config: FEEDBACK_CONFIG,
        auth: feedbackAuth,
        appVersion: applicationVersion,
        runtimeMode: app.isPackaged ? 'packaged' : 'development'
      })
    : null
  if (sharedCnPriceObservationReporter) {
    app.once('before-quit', () => sharedCnPriceObservationReporter.stop())
    app.once('will-quit', () => sharedCnPriceObservationReporter.stop())
  }
  container.cnPriceDbProvider = sharedCnPriceDbProvider
  container.crowdsourcedPriceProvider = sharedCrowdsourcedPriceProvider
  container.cnPriceObservationReporter = sharedCnPriceObservationReporter
  container.errorDiagnosticsReporter = new ErrorDiagnosticsReporter({
    userDataPath: app.getPath('userData'),
    config: FEEDBACK_CONFIG,
    auth: feedbackAuth,
    fetchImpl: electronNetFetch,
    appVersion: applicationVersion,
    runtimeMode: app.isPackaged ? 'packaged' : 'development',
    getServerMode: () => serverMode.mode,
    getRuleSeq: () => container.analysisRules?.getVersionSummary?.()?.ruleSeq ?? 0,
    getGameVersion: () => container.analysisRules?.getVersionSummary?.()?.gameVersion || '',
    logger: startupLog
  })
  app.once('before-quit', () => container.errorDiagnosticsReporter?.stop())
  app.once('will-quit', () => container.errorDiagnosticsReporter?.stop())
  if (app.isPackaged) {
    container.dailyUsageService = new DailyUsageService({
      config: FEEDBACK_CONFIG,
      auth: feedbackAuth,
      appVersion: applicationVersion,
      runtimeMode: 'packaged',
      userDataPath: app.getPath('userData'),
      getServerMode: () => serverMode.mode,
      isServerConfirmed: () => serverMode.isServerConfirmed()
    })
    container.onboardingTelemetryService = new OnboardingTelemetryService({
      config: FEEDBACK_CONFIG,
      auth: feedbackAuth,
      clientVersion: applicationVersion,
      runtimeMode: 'packaged',
      userDataPath: app.getPath('userData'),
      envProvider: async () => {
        const localizationStatus = container.localization?.getStatus?.() || null
        const clientKind = detectGameClientKind({
          serverId: serverMode.mode,
          clientKind: localizationStatus?.clientKind || localizationStatus?.scan?.clientKind || '',
          gameDirectory: localizationStatus?.gameDirectory || ''
        })
        return {
          screen_resolution: formatPrimaryDisplayPhysicalResolution(screen, process.platform),
          game_language: resolveEffectiveGameLanguage({
            serverId: serverMode.mode,
            localizationStatus
          }),
          is_admin: await detectAdministrator().catch(() => null),
          display_mode: 'unknown',
          client_kind: clientKind
        }
      }
    })
    container.featureUsageService = new FeatureUsageService({
      config: FEEDBACK_CONFIG,
      auth: feedbackAuth,
      appVersion: applicationVersion,
      runtimeMode: 'packaged',
      userDataPath: app.getPath('userData'),
      getServerMode: () => serverMode.mode,
      onRecorded: ({ featureId }) => {
        container.onboardingTelemetryService?.recordMilestone?.('first_feature_success', { featureKey: featureId })
      }
    })
    container.presenceService = new PresenceService({
      config: FEEDBACK_CONFIG,
      auth: feedbackAuth,
      runtimeMode: 'packaged'
    })
  }

  // 禁用菜单栏，保持无干扰窗口
  Menu.setApplicationMenu(null)

  const poeCnSession = session.fromPartition(serverMode.server.partition)
  container.poeCnSession = poeCnSession
  container.tradeBrowserWindow = new TradeBrowserWindowManager({
    BrowserWindow,
    Menu,
    clipboard,
    shell,
    session: poeCnSession,
    server: serverMode.server,
    icon: resolveAppIcon(nativeImage)
  })
  app.once('will-quit', () => {
    container.tradeBrowserWindow?.close?.()
  })

  let analysisRulesPublicKeyPem
  if (process.env.ANALYSIS_RULES_PUBLIC_KEY_FILE) {
    try {
      analysisRulesPublicKeyPem = fs.readFileSync(process.env.ANALYSIS_RULES_PUBLIC_KEY_FILE, 'utf8')
    } catch (error) {
      startupLog.warn('analysis-rules', '读取自定义分析规则公钥失败，将使用默认公钥', error)
    }
  }
  container.analysisRules = new AnalysisRulesManager({
    userDataDir: app.getPath('userData'),
    appVersion: applicationVersion,
    baseUrl: process.env.ANALYSIS_RULES_BASE_URL || undefined,
    publicKeyPem: analysisRulesPublicKeyPem,
    fetchImpl: electronNetFetch,
    logger: {
      info: (message, meta) => startupLog.info('analysis-rules', meta ? `${message} ${JSON.stringify(meta)}` : String(message || '')),
      warn: (message, errorOrMeta) => startupLog.warn(
        'analysis-rules',
        String(message || ''),
        errorOrMeta instanceof Error ? errorOrMeta : (errorOrMeta ? JSON.stringify(errorOrMeta) : undefined)
      ),
      error: (message, errorOrMeta) => startupLog.error(
        'analysis-rules',
        String(message || ''),
        errorOrMeta instanceof Error ? errorOrMeta : (errorOrMeta ? JSON.stringify(errorOrMeta) : undefined)
      )
    }
  })
  try {
    await startupTrace.measure('analysis-rules', () => container.analysisRules.init())
  } catch (error) {
    startupLog.record({
      phase: 'analysis-rules',
      outcome: 'failed',
      reasonCode: 'analysis_rules_init_failed',
      error
    })
  }

  const localizationRuntime = new LocalizationRuntime({
    serverId: serverMode.mode,
    entries: () => container.localization?.getReadOnlyEntries() || [],
    revision: () => container.localization?.getReadOnlyRevision() || '',
    status: () => container.localization?.getStatus?.() || null,
    ensureDictionary: (options) => container.localization?.ensureReadOnlyDictionary?.(options),
    catalog: () => container.priceCheckService?.catalog || null,
    analysisRules: container.analysisRules,
    baseNames: () => {
      const names = Object.keys(itemFootprintRegistry.snapshot().items).map(key => key.split('\u001f')[1]).filter(Boolean)
      try {
        names.push(...container.craftingService.repository.getDataset().bases.map(base => base.name))
      } catch {
        /* builtin footprint identities remain available before crafting initializes */
      }
      return [...new Set(names)]
    }
  })
  container.localizationRuntime = localizationRuntime

  container.craftingService = new CraftingService({
    storageRoot: serverMode.dataPath('crafting'),
    server: serverMode.server,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    getLeague: () => container.accountLeague || String(container.priceCheckService?.getStatus?.()?.league || '').trim(),
    localizationRuntime,
    protocol,
    net
  })
  container.craftingService.registerImageProtocol()
  registerLocalMediaProtocol({ protocol, net, userDataPath: app.getPath('userData') })

  const chaosOverlay = new ChaosRecipeOverlayManager()
  const faustusFeedbackOverlay = new RecognitionFeedbackOverlayManager({
    BrowserWindowClass: BrowserWindow,
    screenApi: screen,
    title: WINDOW_TITLES.FAUSTUS_FEEDBACK_OVERLAY
  })
  container.loadingFeedbackOverlay = new LoadingFeedbackOverlayManager({ BrowserWindowClass: BrowserWindow, screenApi: screen })
  container.mechanicFeedbackOverlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: BrowserWindow,
    screenApi: screen,
    resolveGameBounds: () => container.lastGameWindowBounds,
    resolveEmergencyStopShortcut: () => shortcutManager.getConfiguredShortcutForKey('end') || 'Alt+3'
  })
  container.loadingFeedback = new LoadingFeedbackCoordinator({
    publishApp: snapshot => {
      const main = getMainWindow()
      if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
        main.webContents.send(LOADING_FEEDBACK_CHANNEL, snapshot)
      }
    },
    publishGame: (snapshot, bounds) => container.loadingFeedbackOverlay?.publish(snapshot, bounds)
  })
  container.automationLock = new AutomationLock()
  container.interfaceDetection = new InterfaceDetectionCoordinator({
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    logger: startupLog,
    titleRegistryPath: serverMode.dataPath('interface-titles.json'),
    initialReconcileDelayMs: 40,
    onOcrFailed: reason => container.onboardingTelemetryService?.recordOcrFailure?.('interfaceDetection', reason)
  })

  const chaosAuth = new PoeCnAuthService({
    session: poeCnSession,
    server: serverMode.server,
    BrowserWindow,
    parentWindow: getMainWindow
  })
  const chaosStashClient = new PoeCnStashClient({
    session: poeCnSession,
    server: serverMode.server,
    getAuthStatus: () => chaosAuth.getStatus()
  })
  container.chaosAuth = chaosAuth
  container.chaosStashClient = chaosStashClient

  const chaosAutomation = new ChaosRecipeAutomationManager({
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    getMainWindow,
    overlay: chaosOverlay,
    onItemPicked: (itemId) => container.chaosRecipeService?.consumeItem(itemId),
    automationLock: container.automationLock,
    windowActivation: container.windowActivation,
    onStatusChange: (payload) => {
      container.chaosControlOverlay?.sync()
      if (payload?.event !== 'completed' && payload?.event !== 'stopped') return
      const mainWindow = getMainWindow?.()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('chaos-recipe-snapshot-updated', container.chaosRecipeService?.snapshot)
      }
    }
  })
  container.chaosRecipeService = new ChaosRecipeService({
    auth: chaosAuth,
    stashClient: chaosStashClient,
    automation: chaosAutomation,
    overlay: chaosOverlay
  })
  container.chaosControlOverlay = new ChaosRecipeControlOverlay({
    getMainWindow,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock
  })
  container.stashPickup = new StashPickupManager({
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    getMainWindow,
    windowActivation: container.windowActivation,
    loadingFeedback: container.loadingFeedback,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock,
    localizationRuntime,
    analysisRules: container.analysisRules,
    getServer: () => serverMode.server,
    onStatusChange: () => container.chaosControlOverlay?.sync()
  })
  container.junfengHighlight = new JunfengHighlightManager({
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    getMainWindow,
    windowActivation: container.windowActivation,
    loadingFeedback: container.loadingFeedback,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock,
    localizationRuntime,
    analysisRules: container.analysisRules,
    onStatusChange: () => container.chaosControlOverlay?.sync()
  })
  container.bestiaryControlOverlay = new BestiaryControlOverlay({
    BrowserWindow,
    screen,
    loadWindowState,
    saveWindowState,
    installExternalLinkPolicy,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock,
    commandLine: app.commandLine
  })
  container.bestiaryWithdraw = new BestiaryWithdrawManager({
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    getMainWindow,
    windowActivation: container.windowActivation,
    loadingFeedback: container.loadingFeedback,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock,
    errorDiagnostics: container.errorDiagnosticsReporter,
    onStatusChange: () => container.bestiaryControlOverlay?.sync()
  })
  container.bestiaryControlOverlay.attachManager(container.bestiaryWithdraw)
  const sharedInternationalDcRateService = serverMode.mode === 'international'
    ? new InternationalDcRateService({
        server: serverMode.server,
        cacheFile: serverMode.dataPath('faustus-dc-rate-cache.json'),
        fetchImpl: electronNetFetch
      })
    : null
  const sharedFaustusDcRateService = serverMode.mode === 'international'
    ? sharedInternationalDcRateService
    : new CnDcRateService({
        server: serverMode.server,
        cnPriceDbProvider: sharedCnPriceDbProvider,
        getLeague: () => container.accountLeague || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
      })
  container.faustusControlOverlay = new FaustusRepriceOverlay({
    BrowserWindow,
    screen,
    loadWindowState,
    saveWindowState,
    installExternalLinkPolicy,
    interfaceDetection: container.interfaceDetection,
    automationLock: container.automationLock,
    commandLine: app.commandLine
  })
  container.faustusManager = new FaustusManager({
    dcRateService: sharedFaustusDcRateService,
    server: serverMode.server,
    analysisRules: container.analysisRules,
    errorDiagnostics: container.errorDiagnosticsReporter,
    localizationRuntime,
    localizationProvider: () => container.localization?.getReadOnlyEntries() || [],
    localizationRevisionProvider: () => container.localization?.getReadOnlyRevision() || '',
    localizationStatusProvider: () => container.localization?.getStatus?.() || null,
    ensureLocalization: (options) => container.localization?.ensureReadOnlyDictionary?.(options),
    python: { ...pythonManager, ...pythonDetector },
    fileWatcher,
    getMainWindow,
    windowActivation: container.windowActivation,
    loadingFeedback: container.loadingFeedback,
    foregroundState: () => shortcutManager.getScopeState(),
    automationLock: container.automationLock,
    interfaceDetection: container.interfaceDetection,
    getGameClientBounds: () => getGameClientPhysicalBounds({
      pythonPath: pythonDetector.detectPythonPath?.(),
      gameWindowTitles: container.gameWindowTitles?.getTitles?.(),
      gameWindowProcessNames: container.gameWindowTitles?.getProcessNames?.(),
      currentServerId: serverMode.server?.id || ''
    }),
    onStatusChange: () => container.faustusControlOverlay?.sync(),
    feedbackOverlay: faustusFeedbackOverlay,
    resolveDisplayBounds: calibration => {
      const displays = screen.getAllDisplays()
      const display = displays.find(candidate => String(candidate.id) === String(calibration?.displayId))
        || screen.getDisplayNearestPoint({ x: Number(calibration?.left || 0), y: Number(calibration?.top || 0) })
      return getDisplayPhysicalBounds(display, process.platform, point => screen.dipToScreenPoint(point))
    },
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })
  container.faustusControlOverlay.attachManager(container.faustusManager)
  container.chaosControlOverlay.attachStashPickup?.(container.stashPickup)
  container.chaosControlOverlay.attachJunfeng?.(container.junfengHighlight)
  container.chaosControlOverlay.attachService(container.chaosRecipeService)
  container.chaosRecipeService.control = container.chaosControlOverlay

  const priceCheckClient = new PoeCnTradeClient({ session: poeCnSession, server: serverMode.server })
  const uniqueItemImages = new UniqueItemImageRepository(seasonAsset(serverMode.mode, 'uniques', undefined))
  container.uniqueItemImages = uniqueItemImages
  let uniqueImageWarning = ''
  const tradeCatalogPending = startupTrace.measure('trade-catalog', () => loadTradeCatalog())
  // Attach a rejection handler immediately while the independent image read is in flight.
  void tradeCatalogPending.catch(() => {})
  try {
    await startupTrace.measure('unique-images', () => uniqueItemImages.load())
  } catch (error) {
    uniqueItemImages.useFallback()
    uniqueImageWarning = `本地传奇图片与属性目录不可用：${error.message}`
  }
  // 与 crafting-image / exile-media 一致，在主窗口创建前注册 price-check-image 协议，
  // 避免窗口首屏加载 Boss 利润或查价浮层时因等待 restoreAuth 网络请求导致传奇图标全部报 ERR_UNKNOWN_URL_SCHEME。
  registerUniqueItemImageProtocol({ protocol, net, repository: uniqueItemImages })
  container.uniqueImageWarning = uniqueImageWarning

  // 首次查价前先用本地传奇快照增强内置目录，官方目录仍在后台刷新后替换。
  const tradeCatalogBundle = await tradeCatalogPending
  const mercenaryReferenceCatalog = serverMode.mode === 'international' ? tradeCatalogBundle.catalog : null
  if (serverMode.mode === 'international') {
    Object.assign(tradeCatalogBundle, await loadInternationalTradeCatalog({
      baseCatalog: tradeCatalogBundle.catalog,
      uniqueItemCatalog: uniqueItemImages.catalog,
      cacheFile: serverMode.dataPath('trade-catalog.international.json')
    }))
  } else {
    tradeCatalogBundle.catalog.items = enrichOfficialItemsWithImages(
      tradeCatalogBundle.catalog.items,
      uniqueItemImages.catalog
    )
    tradeCatalogBundle.status = {
      ...tradeCatalogBundle.status,
      provider: 'bundled',
      degraded: true,
      warning: ['正在加载腾讯官方词缀目录…', uniqueImageWarning].filter(Boolean).join('；')
    }
  }

  const priceCheckOverlay = new PriceCheckOverlayManager({
    restoreGameFocus: async () => (await container.windowActivation.activateGame({ source: 'price-check-overlay-close' })).success,
    commandLine: app.commandLine
  })
  const helperExecutable = app.isPackaged
    ? path.join(process.resourcesPath, 'localization-helper', 'LocalizationHelper.exe')
    : fileURLToPath(new URL('../../.runtime/localization-helper/LocalizationHelper.exe', import.meta.url))
  container.localization = new LocalizationService({
    serverId: serverMode.mode,
    storageRoot: serverMode.dataPath('localization'),
    executable: helperExecutable,
    configPath: path.join(app.getPath('documents'), 'My Games', 'Path of Exile', 'production_Config.ini'),
    baseUrl: process.env.LOCALIZATION_RESOURCE_BASE_URL || 'https://api.poetool.cn',
    allowLoopbackHttp: process.env.LOCALIZATION_ALLOW_LOOPBACK_HTTP === '1',
    fetchImpl: electronNetFetch,
    publicKeyFile: process.env.LOCALIZATION_PUBLIC_KEY_FILE || fileURLToPath(new URL('../assets/localization-public-key.pem', import.meta.url)),
    diagnosticEvents: container.diagnosticEvents,
    logger: startupLog,
    featureUsage: container.featureUsageService,
    onClientKindDetected: kind => container.onboardingTelemetryService?.updateEnv?.({ client_kind: kind })
  })
  container.marketLocalization = new MarketLocalizationService({
    serverId: serverMode.mode,
    localization: container.localization,
    storageRoot: serverMode.dataPath('localization'),
    executable: helperExecutable,
    catalogPath: seasonAsset('international', 'market', fileURLToPath(new URL('../assets/market-localization/catalog.json', import.meta.url))),
    sourceProfilePath: app.isPackaged ? null : fileURLToPath(new URL('../native/market-localization/compatibility.json', import.meta.url)),
    featureUsage: container.featureUsageService
  })
  const priceCheckSelectionHabits = new PriceCheckSelectionHabitStore({
    filePath: path.join(app.getPath('userData'), 'price-check-selection-habits.json')
  })
  container.priceCheckService = new PriceCheckService({
    appVersion: applicationVersion,
    analysisRules: container.analysisRules,
    errorDiagnostics: container.errorDiagnosticsReporter,
    isHeavyWarmUpDeferred: () => Boolean(container.interfaceDetection?.isStarting?.()),
    observationReporter: sharedCnPriceObservationReporter,
    onTelemetryError: (code) => {
      container.onboardingTelemetryService?.recordError?.(code)
    },
    onPriceCheckFailure: (payload) => {
      container.onboardingTelemetryService?.recordPriceCheckFailure?.(payload)
    },
    detectServerMismatch: async () => {
      const result = await detectGameDpi({
        pythonPath: pythonDetector.detectPythonPath?.(),
        gameWindowTitles: container.gameWindowTitles?.getTitles?.(),
        gameWindowProcessNames: container.gameWindowTitles?.getProcessNames?.(),
        currentServerId: serverMode.server.id
      })
      return result?.serverMismatch?.mismatch ? result.serverMismatch : null
    },
    selectionHabits: priceCheckSelectionHabits,
    sampledDcRateFile: serverMode.dataPath('price-check-dc-samples.json'),
    localizationProvider: () => container.localization.getPriceCheckEntries(),
    localizationRevisionProvider: () => container.localization.getPriceCheckRevision(),
    localizationStatusProvider: () => container.localization?.getStatus?.() || null,
    ensurePriceCheckLocalization: (options) => container.localization?.ensurePriceCheckDictionary?.(options),
    mercenaryReferenceCatalog,
    auth: chaosAuth,
    client: priceCheckClient,
    catalog: tradeCatalogBundle.catalog,
    catalogStatus: tradeCatalogBundle.status,
    dcRateProvider: async (league = '', { force = false } = {}) => {
      if (serverMode.mode === 'international') {
        if (!sharedInternationalDcRateService) return null
        const targetLeague = String(league || '').trim()
        const rate = await sharedInternationalDcRateService.fetchRate({
          league: targetLeague,
          force: Boolean(force)
        })
        const chaosValue = Number(rate?.rawChaosPerDivine || rate?.chaosPerDivine)
        if (Number.isFinite(chaosValue) && chaosValue > 0) {
          return {
            valid: true,
            chaosValue,
            observedAt: rate.updatedAt || new Date().toISOString(),
            source: 'poe.ninja'
          }
        }
        return null
      }
      if (sharedCnPriceDbProvider) {
        const summary = await sharedCnPriceDbProvider.fetchCurrencySummary({ league, force: Boolean(force) })
        if (!summary.isolated && summary.divineChaosRate > 0) {
          return {
            valid: true,
            chaosValue: summary.divineChaosRate,
            observedAt: summary.cleanedAt || new Date().toISOString(),
            source: 'cn-price-db'
          }
        }
        return null
      }
      await container.craftingService.initializePrices()
      const snapshot = await container.craftingService.prices.refresh()
      return snapshot.records.find((record) => record.resourceId === 'currency:divine') || null
    },
    cachedDcRateReader: (league = '') => {
      if (serverMode.mode !== 'cn' || !sharedCnPriceDbProvider) return null
      const summary = sharedCnPriceDbProvider.getCachedCurrencySummarySync?.(league)
      if (!summary || summary.isolated || !(summary.divineChaosRate > 0)) return null
      return {
        valid: true,
        chaosValue: summary.divineChaosRate,
        observedAt: summary.cleanedAt || null,
        source: 'cn-price-db',
        stale: Boolean(summary.isStale)
      }
    },
    localPriceCatalogReader: (league = '') => {
      if (serverMode.mode === 'cn' && sharedCnPriceDbProvider) {
        const baseCatalog = sharedCnPriceDbProvider.getCachedCatalogSync?.(league) || null
        return attachCrowdsourcedToCatalog(baseCatalog, sharedCrowdsourcedPriceProvider, league)
      }
      return null
    },
    warmLocalPriceCache: () => {
      const tasks = [sharedCrowdsourcedPriceProvider?.ensureDiskLoaded?.()]
      if (serverMode.mode === 'cn' && sharedCnPriceDbProvider) {
        tasks.push(sharedCnPriceDbProvider.ensureDiskLoaded?.())
      }
      const active = tasks.filter(Boolean)
      return active.length ? Promise.all(active) : null
    },
    catalogRefresher: async () => {
      if (serverMode.mode === 'international') {
        const { generateServerTradeCatalog, writeServerTradeCatalog } = await import('../modules/priceCheck/catalogGenerator.js')
        const generated = await generateServerTradeCatalog({
          server: 'international',
          gameVersion: 'live',
          baseCatalog: tradeCatalogBundle.catalog,
          uniqueItemCatalog: uniqueItemImages.catalog,
          fetchImpl: (url, options) => poeCnSession.fetch(url, options)
        })
        await writeServerTradeCatalog(serverMode.dataPath('trade-catalog.international.json'), generated.catalog)
        return generated
      }
      const officialStats = await priceCheckClient.getStats()
      const officialItems = await priceCheckClient.getItems()
      return createCnOfficialTradeCatalog(
        tradeCatalogBundle.catalog,
        officialStats,
        Date.now(),
        officialItems,
        uniqueItemImages.catalog
      )
    },
    overlay: priceCheckOverlay,
    shell,
    // 面向用户的「打开官方市集」统一走操作系统默认浏览器（shell.openExternal），不弹内置 Electron 子窗
    openTradeWindow: null,
    warmClipboardCapture: () => {
      const pythonPath = pythonDetector.detectPythonPath()
      if (pythonPath) warmWindowsClipboardHelper(pythonPath)
    },
    disposeClipboardCapture: () => disposeWindowsClipboardHelper(),
    captureClipboard: async () => {
      return capturePoeItemText({
        clipboard,
        pollMs: 5,
        releaseDelayMs: 0,
        retryCopyAfterMs: 80,
        retryCopyDelaysMs: [80, 220],
        // price_copy_helper.py 的 copy 动作在发送 Ctrl+C 前原子校验游戏前台与权限边界（返回 23/24），
        // 合并 check+copy 两次跨进程往返为单次调用，失败时立即还原原剪贴板。
        sendCopy: (meta) => sendWindowsCopy(pythonDetector.detectPythonPath(), {
          holdMs: meta?.holdMs,
          stage: meta?.stage || (meta?.retry ? 'copy_retry' : 'copy'),
          onElevationBlocked: reason => container.onboardingTelemetryService?.recordElevationBlocked?.('clipboardCapture', reason)
        }),
        diagnoseEmpty: () => diagnoseWindowsClipboardEmpty(pythonDetector.detectPythonPath())
      })
    }
  })

  const startupPythonPath = (await pythonRuntimePending).path
  container.startupPythonPath = startupPythonPath || ''
  if (!startupPythonPath) startupTrace.record('python-runtime', 'failed', 'runtime_unavailable')
  windowManager.configureOverlayOutsideClickCloser({
    pythonPath: startupPythonPath,
    scriptPath: resolveOverlayOutsideClickScriptPath(app)
  })

  const clientProcessProbe = createClientProcessProbeClient({
    getPythonPath: () => container.startupPythonPath || pythonDetector.detectPythonPath?.() || '',
    scriptPath: resolveClientProcessProbeScriptPath(app)
  })
  container.clientProcessProbe = clientProcessProbe
  container.localization?.setProbeClient?.(clientProcessProbe)
  container.marketLocalization?.setProbeClient?.(clientProcessProbe)
  setModifierReleaseHandler(() => clientProcessProbe.releaseModifiers())
  app.once('before-quit', () => clientProcessProbe.close())
  app.once('will-quit', () => clientProcessProbe.close())

  container.clientEventsService = new ClientEventsService({
    trace: startupTrace,
    processProvider: () => clientProcessProbe.detectSessions(),
    logger: startupLog,
    processPresenceProvider: (processId) => clientProcessProbe.detectExists(processId),
    onStop: () => clientProcessProbe.stopWorker(),
    settings: new ClientEventSettingsRepository(serverMode.dataPath('client-events-settings.json')),
    detectPath: () => detectRunningClientLogPath({
      probeClient: clientProcessProbe,
      processNames: container.gameWindowTitles?.getProcessNames?.()
    }),
    selectFile: async () => {
      const result = await withStallMonitorPaused('native-dialog', () => dialog.showOpenDialog(getMainWindow(), {
        title: '选择 Client.txt',
        properties: ['openFile'],
        filters: [{ name: 'Path of Exile Client.txt', extensions: ['txt'] }]
      }))
      return result.canceled ? '' : String(result.filePaths[0] || '')
    }
  })

  const sharedPoeNinjaPriceProvider = serverMode.mode === 'international'
    ? new PoeNinjaPriceProvider({ cacheDir: serverMode.dataPath('stash-valuation/price-cache') })
    : null
  container.poeNinjaPriceProvider = sharedPoeNinjaPriceProvider
  container.atlasTreeVariantMarketService = new AtlasTreeVariantMarketService({
    server: serverMode.server,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    fetchImpl: electronNetFetch,
    getLeague: () => (
      String(container.accountLeague || '').trim()
      || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
      || String(container.stashValuationService?.getState?.()?.league || '').trim()
    )
  })
  container.challengeSyncService = new ChallengeSyncService({
    sessionApi: session,
    defaultSession: poeCnSession,
    BrowserWindow,
    parentWindow: getMainWindow,
    server: serverMode.server
  })
  container.challengeStateRepository = new ChallengeStateRepository(
    serverMode.dataPath('challenges-state.json')
  )
  container.atlasPassivesRefreshService = new AtlasPassivesRefreshService({
    windowActivation: container.windowActivation,
    clientEvents: container.clientEventsService,
    clipboard,
    pythonPathProvider: () => pythonDetector.detectPythonPath?.() || container.startupPythonPath || ''
  })
  container.challengeMarketQueryService = new ChallengeMarketQueryService({
    server: serverMode.server,
    tradeClient: priceCheckClient,
    auth: chaosAuth,
    priceCheckService: container.priceCheckService,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    getLeague: () => (
      String(container.accountLeague || '').trim()
      || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
      || String(container.stashValuationService?.getState?.()?.league || '').trim()
    ),
    shell
  })
  app.once('will-quit', () => {
    container.challengeSyncService?.dispose?.()
    container.challengeMarketQueryService?.dispose?.()
  })
  if (sharedPoeNinjaPriceProvider) {
    container.priceCheckService?.setLocalPriceProvider?.({
      catalogReader: (league = '') => {
        const baseCatalog = sharedPoeNinjaPriceProvider.getCachedCatalogSync?.(league) || null
        return attachCrowdsourcedToCatalog(baseCatalog, sharedCrowdsourcedPriceProvider, league)
      },
      warmCache: (league = '') => {
        const targetLeague = String(league || '').trim()
        const tasks = [sharedCrowdsourcedPriceProvider?.ensureDiskLoaded?.()]
        if (targetLeague) {
          tasks.push(sharedPoeNinjaPriceProvider.loadCachedCatalog?.(targetLeague))
        }
        const active = tasks.filter(Boolean)
        return active.length ? Promise.all(active) : null
      }
    })
  }
  container.craftingService?.setMarketQuoteDependencies?.({
    priceCheckService: container.priceCheckService,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider
  })
  container.faustusManager?.attachPriceCheckService?.(container.priceCheckService)
  const sharedStashPriceProvider = serverMode.mode === 'international'
    ? sharedPoeNinjaPriceProvider
    : sharedCnPriceDbProvider
  const mapTrackerPriceAdapter = createMapTrackerPriceAdapter({
    server: serverMode.server,
    priceProvider: sharedStashPriceProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    getLeagues: () => {
      const league = container.accountLeague || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
      return league ? [{ id: league, name: league }] : []
    },
    getFallbackDcRate: (league = '') => {
      const resolved = String(league || container.accountLeague || container.priceCheckService?.getStatus?.()?.league || '').trim()
      const dc = container.priceCheckService?.currentDcRate?.(resolved)
      const val = Number(dc?.value)
      return Number.isFinite(val) && val > 0 ? val : 0
    },
    localizationEntriesProvider: () => container.localization?.getReadOnlyEntries() || [],
    localizationRevisionProvider: () => container.localization?.getReadOnlyRevision() || ''
  })
  const mapTrackerRepository = new MapTrackerRepository(serverMode.dataPath())
  container.mapTrackerService = new MapTrackerService({
    repository: mapTrackerRepository,
    clientEvents: container.clientEventsService,
    priceAdapter: mapTrackerPriceAdapter,
    server: serverMode.server,
    trace: startupTrace,
    diagnosticEvents: container.diagnosticEvents,
    logger: startupLog,
    onFeatureUsed: () => container.featureUsageService?.record({ featureId: 'map_tracker' })
  })
  container.mapTrackerOverlay = new MapTrackerOverlayManager({ service: container.mapTrackerService })

  // ponytail: catalog.json 缺失或损坏只降级圣所功能，不让应用启动失败
  try {
    const sanctumCatalog = JSON.parse(fs.readFileSync(seasonAsset(serverMode.mode, 'sanctum', new URL(
      serverMode.mode === 'international'
        ? '../assets/sanctum/catalog.international.json'
        : '../assets/sanctum/catalog.json',
      import.meta.url
    )), 'utf8'))
    container.sanctumService = new SanctumService({
      moduleEnabled: false,
      repository: new SanctumRepository(serverMode.dataPath()),
      replay: replaySanctumSample,
      samples: listSanctumSamples,
      automationLock: container.automationLock,
      catalog: serverMode.mode === 'international'
        ? createLocalizedSanctumCatalog(sanctumCatalog, {
            entriesProvider: () => container.localization.getReadOnlyEntries(),
            revisionProvider: () => container.localization.getReadOnlyRevision()
          })
        : sanctumCatalog
    })
  } catch (error) {
    console.warn('圣所服务未启动：无法加载 catalog.json', error)
  }

  if (container.sanctumService) {
    container.sanctumOverlay = new SanctumOverlay({
      service: container.sanctumService,
      detection: container.interfaceDetection,
      BrowserWindowClass: BrowserWindow,
      screenApi: screen,
      commandLine: app.commandLine
    })
    container.sanctumControlOverlay = new SanctumControlOverlay({
      service: container.sanctumService,
      detection: container.interfaceDetection,
      automationLock: container.automationLock,
      BrowserWindowClass: BrowserWindow,
      screenApi: screen,
      commandLine: app.commandLine
    })
    container.sanctumService.controlOverlay = container.sanctumControlOverlay
    container.sanctumService.attachLiveDriver(new SanctumLiveDriver({
      catalog: container.sanctumService.catalog,
      clientEvents: container.clientEventsService,
      windowActivation: container.windowActivation,
      captureWindows: () => [container.sanctumControlOverlay, container.sanctumOverlay].flatMap(overlay => {
        const window = overlay?.window
        if (!window || window.isDestroyed()) return []
        const handle = window.getNativeWindowHandle()
        return [{
          handle: (handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString(),
          processId: process.pid,
          role: overlay === container.sanctumControlOverlay ? 'control' : 'graph'
        }]
      }),
      withHidden: operation => container.sanctumControlOverlay.withHidden(() => container.sanctumOverlay.withHidden(operation)),
      detection: container.interfaceDetection,
      onOcrFailed: reason => container.onboardingTelemetryService?.recordOcrFailure?.('sanctum', reason || 'ocr_failed')
    }), container.automationLock)
    container.sanctumService.calibrationEditor = new SanctumCalibrationEditor({
      service: container.sanctumService,
      picker: windowManager.pickScreenRegion,
      cancelPicker: windowManager.cancelCoordinatePicker,
      detection: container.interfaceDetection,
      nativeImage,
      withScreenshotHidden: operation => container.sanctumControlOverlay.withHidden(() =>
        container.sanctumOverlay.withHidden(() => withCalibrationGameWindow({
          getMainWindow,
          minimizeMainWindow: windowManager.minimizeMainWindowForAutomation,
          activation: container.windowActivation
        }, operation))),
      withHidden: operation => container.sanctumControlOverlay.withHidden(() => container.sanctumOverlay.withHidden(operation))
    })
  }

  const valuableBasesPaths = resolveValuableBasesPaths(app.getPath('userData'))
  const valuableBasesFetch = electronNetFetch
  container.valuableBasesService = new ValuableBasesService({
    server: serverMode.server,
    cacheDir: valuableBasesPaths.cacheDir,
    customPresetsFile: valuableBasesPaths.customPresetsFile,
    tradeClient: priceCheckClient,
    auth: chaosAuth,
    priceCheckService: container.priceCheckService,
    getLeague: (realm = serverMode.server.id) => {
      if (realm && realm !== serverMode.server.id) return ''
      const league = String(container.accountLeague || '').trim()
      return league || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
    },
    craftingService: container.craftingService,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    shell,
    // 面向用户的「打开官方市集」统一走操作系统默认浏览器（shell.openExternal），不弹内置 Electron 子窗
    openTradeWindow: null,
    fetchImpl: valuableBasesFetch
  })
  app.once('will-quit', () => {
    container.valuableBasesService?.cancelBatchCheck?.()
  })

  container.stashValuationService = new StashValuationService({
    server: serverMode.server,
    auth: chaosAuth,
    stashClient: new StashValuationClient({
      session: poeCnSession,
      server: serverMode.server,
      getAuthStatus: () => chaosAuth.getStatus()
    }),
    priceProvider: sharedStashPriceProvider,
    repository: new StashValuationRepository(serverMode.dataPath('stash-valuation')),
    tradeClient: priceCheckClient,
    priceCheckService: container.priceCheckService,
    observationReporter: sharedCnPriceObservationReporter,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    baseReferenceProvider: serverMode.mode === 'cn'
      ? async ({ force = false, signal } = {}) => {
          const client = container.valuableBasesService?.ninjaClient
          if (!client) return []
          try {
            const snap = await client.fetchSnapshot({ force: Boolean(force), signal })
            return Array.isArray(snap?.items) ? snap.items : []
          } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') throw error
            const cached = await client.loadLatestCachedSnapshot?.().catch(() => null)
            return Array.isArray(cached?.items) ? cached.items : []
          }
        }
      : null,
    localizationEntriesProvider: () => container.localization?.getReadOnlyEntries() || [],
    localizationRevisionProvider: () => container.localization?.getReadOnlyRevision() || ''
  })
  if (container.stashValuationService) {
    app.once('will-quit', () => {
      container.stashValuationService.cancelScan()
      container.stashValuationService.cancelSellComparison()
    })
  }

  container.bossProfitService = new BossProfitService({
    server: serverMode.server,
    cacheFile: resolveBossProfitCacheFile(serverMode.dataPath()),
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    tradeClient: priceCheckClient,
    auth: chaosAuth,
    priceCheckService: container.priceCheckService,
    observationReporter: sharedCnPriceObservationReporter,
    uniqueItemImages,
    getLeague: (realm = serverMode.server.id) => {
      if (realm && realm !== serverMode.server.id) return ''
      const league = String(container.accountLeague || '').trim()
      return league || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
    },
    getDefaultIntlLeague: async () => {
      if (serverMode.mode !== 'international') return ''
      const state = await container.valuableBasesService?.getState?.().catch(() => null)
      return String(state?.defaultNinjaLeague || '').trim()
    }
  })
  container.priceTaskRunner = new PriceTaskRunner({
    server: serverMode.server,
    config: FEEDBACK_CONFIG,
    cloudClient: feedbackCloud,
    feedbackAuth,
    tradeClient: priceCheckClient,
    tradeAuth: chaosAuth,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    bossProfitService: container.bossProfitService,
    appVersion: applicationVersion,
    runtimeMode: app.isPackaged ? 'packaged' : 'development',
    isOnline: () => (typeof net?.isOnline === 'function' ? net.isOnline() : true),
    isUserBusy: () => Boolean(
      container.bossProfitService?.isManualCheckBusy?.() ||
      container.challengeMarketQueryService?.inFlight?.size > 0
    ),
    getLeague: (realm = serverMode.server.id) => {
      if (realm && realm !== serverMode.server.id) return ''
      const league = String(container.accountLeague || '').trim()
      return league || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
    },
    getChaosPerDivine: async (league = '', { signal } = {}) => {
      const snap = container.bossProfitService?.getCachedSnapshotSync?.({ league })
      if (Number(snap?.chaosPerDivine) > 0) return Number(snap.chaosPerDivine)
      const dc = container.priceCheckService?.currentDcRate?.(league)
      if (Number(dc?.value) > 0) return Number(dc.value)
      if (signal?.aborted) return 0
      if (serverMode.mode === 'international' && sharedInternationalDcRateService) {
        const rate = await sharedInternationalDcRateService.fetchRate({ league, force: false }).catch(() => null)
        const intlVal = Number(rate?.rawChaosPerDivine || rate?.chaosPerDivine)
        if (Number.isFinite(intlVal) && intlVal > 0) return intlVal
      }
      return 0
    }
  })
  container.bossProfitService.setBackfillReporter(container.priceTaskRunner)
  container.stashValuationService?.setBackfillReporter?.(container.priceTaskRunner)
  container.valuableBasesService?.setBackfillReporter?.(container.priceTaskRunner)
  app.once('before-quit', () => {
    container.priceTaskRunner?.stop()
    container.bossProfitService?.cancelAutoBackfill?.('before-quit')
  })
  app.once('will-quit', () => {
    container.priceTaskRunner?.stop()
    container.bossProfitService?.dispose?.()
  })
  if (container.priceCheckService) {
    container.priceCheckService.setBossProfitService?.(container.bossProfitService)
  }
  void container.bossProfitService?.ensureTradeCacheLoaded?.().catch(() => {})
  void sharedCrowdsourcedPriceProvider.ensureDiskLoaded().catch(() => {})
  void sharedCnPriceDbProvider?.ensureDiskLoaded?.().catch(() => {})
  void sharedInternationalDcRateService?.ensureLoaded?.().catch(() => {})
  const crowdsourcedWarmTimer = setTimeout(() => {
    if (isShuttingDown()) return
    void sharedCrowdsourcedPriceProvider.fetchSnapshot({ force: false }).catch(() => {})
  }, 4000)
  crowdsourcedWarmTimer.unref?.()
  app.once('before-quit', () => clearTimeout(crowdsourcedWarmTimer))
  app.once('will-quit', () => clearTimeout(crowdsourcedWarmTimer))

  container.beastMarketService = new BeastMarketService({
    server: serverMode.server,
    cacheFile: resolveBeastMarketCacheFile(serverMode.dataPath()),
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    backfillReporter: container.priceTaskRunner,
    tradeClient: priceCheckClient,
    auth: chaosAuth,
    priceCheckService: container.priceCheckService,
    observationReporter: sharedCnPriceObservationReporter,
    shell,
    getLeague: (realm = serverMode.server.id) => {
      if (realm && realm !== serverMode.server.id) return ''
      const league = String(container.accountLeague || '').trim()
      return league || String(container.priceCheckService?.getStatus?.()?.league || '').trim()
    },
    getDefaultIntlLeague: async () => {
      if (serverMode.mode !== 'international') return ''
      const state = await container.valuableBasesService?.getState?.().catch(() => null)
      return String(state?.defaultNinjaLeague || '').trim()
    }
  })
  app.once('will-quit', () => {
    container.beastMarketService?.cancelBatchCheck?.()
  })

  container.pobExport = new PobExportService({
    session: poeCnSession,
    server: serverMode.server,
    auth: chaosAuth,
    analysisRules: container.analysisRules
  })
  // 优先使用 Electron Chromium 网络栈（net.fetch + net.request 重定向追踪），自动继承 Windows 系统代理/PAC
  const pobLauncherFetch = createElectronNetFetch(net)
  container.pobLauncher = new PobLauncherService({
    userData: app.getPath('userData'),
    fetchImpl: pobLauncherFetch,
    probeClient: clientProcessProbe
  })
  container.pobAdvisor = new PobAdvisorService({
    pobExport: container.pobExport,
    pobLauncher: container.pobLauncher,
    tradeClient: priceCheckClient,
    priceCheckService: container.priceCheckService,
    craftingService: container.craftingService,
    cnPriceDbProvider: sharedCnPriceDbProvider,
    poeNinjaPriceProvider: sharedPoeNinjaPriceProvider,
    crowdsourcedPriceProvider: sharedCrowdsourcedPriceProvider,
    internationalDcRateService: sharedInternationalDcRateService,
    stashValuationService: container.stashValuationService,
    auth: chaosAuth,
    userData: app.getPath('userData'),
    server: serverMode.server,
    analysisRules: container.analysisRules,
    feedbackAuth,
    feedbackConfig: FEEDBACK_CONFIG,
    fetchImpl: electronNetFetch,
    appVersion: applicationVersion
  })

  container.affixPatchTelemetryReporter = new AffixPatchTelemetryReporter({
    userDataPath: app.getPath('userData'),
    config: FEEDBACK_CONFIG,
    auth: feedbackAuth,
    fetchImpl: electronNetFetch,
    appVersion: applicationVersion,
    runtimeMode: app.isPackaged ? 'packaged' : 'development',
    logger: startupLog
  })
  container.affixPatchService = new AffixPatchDetectionService({
    userDataPath: app.getPath('userData'),
    documentsPath: app.getPath('documents'),
    serverId: serverMode.mode,
    helperExecutable,
    analysisRules: container.analysisRules,
    localizationService: container.localization,
    clientEventsService: container.clientEventsService,
    priceCheckService: container.priceCheckService,
    telemetryReporter: container.affixPatchTelemetryReporter,
    logger: startupLog
  })
  if (container.priceCheckService) {
    container.priceCheckService.affixPatchService = container.affixPatchService
  }
  if (container.localization) {
    container.localization.affixPatchService = container.affixPatchService
  }
  app.once('before-quit', () => container.affixPatchService?.dispose())
  app.once('will-quit', () => container.affixPatchService?.dispose())

  container.localizationVersionTelemetryReporter = new LocalizationVersionTelemetryReporter({
    userDataPath: app.getPath('userData'),
    config: FEEDBACK_CONFIG,
    auth: feedbackAuth,
    fetchImpl: electronNetFetch,
    appVersion: applicationVersion,
    runtimeMode: app.isPackaged ? 'packaged' : 'development',
    logger: startupLog
  })
  const runtimeMarketProfilePath = path.join(path.dirname(helperExecutable), 'market-compatibility.json')
  const devMarketProfilePath = fileURLToPath(new URL('../native/market-localization/compatibility.json', import.meta.url))
  const resolvedMarketProfilePath = fs.existsSync(runtimeMarketProfilePath)
    ? runtimeMarketProfilePath
    : (!app.isPackaged && fs.existsSync(devMarketProfilePath) ? devMarketProfilePath : runtimeMarketProfilePath)
  container.localizationVersionMonitor = new LocalizationVersionMonitor({
    serverId: serverMode.mode,
    storageRoot: serverMode.dataPath('localization'),
    localizationService: container.localization,
    marketLocalizationService: container.marketLocalization,
    marketProfilePath: resolvedMarketProfilePath,
    telemetryReporter: container.localizationVersionTelemetryReporter,
    logger: startupLog
  })
  container.localization.onVersionEvent = (payload) => container.localizationVersionMonitor.checkGameDirectory(payload)
  container.marketLocalization.onVersionCheck = (payload) => container.localizationVersionMonitor.checkGameDirectory(payload)
  app.once('before-quit', () => container.localizationVersionMonitor?.dispose())
  app.once('will-quit', () => container.localizationVersionMonitor?.dispose())

  startupLog.record({ phase: 'services', outcome: 'succeeded', reasonCode: 'none' })
  return container
}
