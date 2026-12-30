/**
 * Purpose: 统一注册所有 IPC 处理器
 * Inputs: dependencies (object) - 包含 window、python、fileWatcher、itemParser、itemMatcher、shortcut 等模块
 * Outputs: 注册所有 IPC 处理器，无返回值
 * Preconditions: 所有依赖模块已初始化
 * Edge cases: 无
 * Errors: 无
 */

import { app, ipcMain, screen } from 'electron'
import { registerWindowHandlers } from './window.js'
import { registerPythonHandlers } from './python.js'
import { registerFileHandlers } from './file.js'
import { registerShortcutHandlers } from './shortcut.js'
import { registerBagHandlers } from './bag.js'
import {
  handlePortalHotkeyInSafeZone,
  registerCombatHandlers,
  toggleMechanicRollerFromHotkey,
  updateCombatAutomationTiming
} from './combat.js'
import { registerClipboardHandlers } from './clipboard.js'
import { registerCraftingHandlers } from './crafting.js'
import { registerSystemHandlers } from './system.js'
import { registerChaosRecipeHandlers } from './chaosRecipe.js'
import { registerPriceCheckHandlers } from './priceCheck.js'
import { registerPoeCnAccountHandlers } from './poeCnAccount.js'
import { registerPobExportHandlers } from './pobExport.js'
import { registerPobLauncherHandlers } from './pobLauncher.js'
import { registerPobAdvisorHandlers } from './pobAdvisor.js'
import { registerStashPickupHandlers } from './stashPickup.js'
import { registerStashTabHandlers } from './stashTabs.js'
import { registerApplicationUpdateHandlers } from './update.js'
import { registerJunfengHandlers } from './junfeng.js'
import { registerBestiaryHandlers } from './bestiary.js'
import { registerAutomationTimingHandlers } from './automationTiming.js'
import { sharedAutomationSpeedProfileService } from '../automation/speedProfileService.js'
import { registerFeedbackHandlers } from './feedback.js'
import { registerEmergencyStopHandlers, triggerEmergencyStopFromShortcut } from './emergencyStop.js'
import { registerConfigTransferHandlers } from './configTransfer.js'
import { registerConfigurationGuideHandlers } from './configurationGuide.js'
import { registerFaustusHandlers } from './faustus.js'
import { registerFaustusOverlayHandlers } from './faustusOverlay.js'
import { registerLoadingFeedbackHandlers } from './loadingFeedback.js'
import { registerClientEventsHandlers } from './clientEvents.js'
import { registerMapTrackerHandlers } from './mapTracker.js'
import { registerSanctumHandlers } from './sanctum.js'
import { registerStashValuationHandlers } from './stashValuation.js'
import { registerValuableBasesHandlers } from './valuableBases.js'
import { registerBossProfitHandlers } from './bossProfit.js'
import { registerBeastMarketHandlers } from './beastMarket.js'
import { registerAtlasTreeHandlers } from './atlasTree.js'
import { registerChallengeHandlers } from './challenges.js'
import { registerTelemetryHandlers } from './telemetry.js'

export function registerIpcHandlers(dependencies) {
  const {
    window, python, fileWatcher, itemParser, itemMatcher, shortcut, crafting, chaosRecipe, priceCheck,
    poeCnAccount, stashPickup, junfeng, bestiary, bestiaryOverlay, faustus, faustusOverlay, sanctum, analysisRules,
    interfaceDetection, automationLock, gameWindowTitles, diagnostics, startupDiagnostics, exitDiagnostics,
    applicationUpdate, feedback, featureUsage, onboardingTelemetry, errorDiagnostics, windowActivation, windowClose, loadingFeedback, mechanicFeedbackOverlay, clientEvents, mapTracker, mapTrackerOverlay, getMainWindow
  } = dependencies

  registerTelemetryHandlers(errorDiagnostics, { ipcMain })

  registerWindowHandlers(window, {
    windowActivation,
    windowClose,
    exitDiagnostics,
    python,
    gameWindowTitles,
    server: dependencies.server,
    mapTrackerOverlay
  })
  if (loadingFeedback) registerLoadingFeedbackHandlers(loadingFeedback, getMainWindow)
  registerPythonHandlers(python, window, fileWatcher, {
    server: dependencies.server,
    localizationRuntime: dependencies.localizationRuntime,
    crafting,
    shortcut,
    analysisRules,
    automationLock,
    gameWindowTitles,
    onboardingTelemetry,
    errorDiagnostics
  })
  registerStashTabHandlers(python, window, fileWatcher, { onboardingTelemetry })
  registerFileHandlers(fileWatcher, itemParser, itemMatcher, window, crafting, dependencies.localizationRuntime, analysisRules, onboardingTelemetry, errorDiagnostics)
  const emergencyStop = registerEmergencyStopHandlers({ chaosRecipe, stashPickup, junfeng, bestiary, faustus, mapTracker, sanctum, getMainWindow })
  registerShortcutHandlers(shortcut, window, {
    onboardingTelemetry,
    shortcutFailureTracker: dependencies.shortcutFailureTracker || null,
    elevatedHotkeyEnsurer: dependencies.elevatedHotkeyEnsurer || null,
    mechanicFeedbackOverlay,
    onTriggered: (key) => {
      if (key === 'end') {
        return triggerEmergencyStopFromShortcut({
          emergencyStop,
          shortcut,
          getMainWindow,
          mechanicFeedbackOverlay,
          reason: 'shortcut'
        })
      }
      if (key === 'priceCheck') {
        if (priceCheck?.canHandleHotkeyDirectly?.()) {
          const direct = priceCheck.triggerHotkeyCapture({
            onSuccess: () => {
              try { featureUsage?.record?.({ featureId: 'price_check' }) } catch { /* ignore telemetry failure */ }
            }
          })
          if (direct?.handled) return { handled: true, promise: direct.promise }
        }
        priceCheck?.beginHotkeyCapture?.()
        return
      }
      if (key === 'portal') {
        const shortcutBackend = String(shortcut?.getScopeState?.()?.backend || 'electron')
        const blocked = handlePortalHotkeyInSafeZone({ shortcutBackend })
        if (blocked?.handled) return blocked
        return
      }
      if (key === 'mechanicRollStart') {
        const shortcutBackend = String(shortcut?.getScopeState?.()?.backend || 'electron')
        return toggleMechanicRollerFromHotkey({ shortcutBackend })
      }
    }
  })
  registerBagHandlers(python, window, fileWatcher, {
    interfaceDetection,
    automationLock,
    loadingFeedback,
    mechanicFeedbackOverlay,
    mapTracker,
    elevatedAutomation: dependencies.diagnosticProviders?.elevatedAutomation || null,
    localizationRuntime: dependencies.localizationRuntime,
    templateDir: dependencies.templateDir,
    featureUsage,
    onboardingTelemetry,
    gameWindowTitles,
    server: dependencies.server
  })
  registerCombatHandlers(python, window, fileWatcher, {
    clientEvents,
    automationLock,
    mechanicFeedbackOverlay,
    elevatedAutomation: dependencies.diagnosticProviders?.elevatedAutomation || null,
    featureUsage,
    onboardingTelemetry,
    errorDiagnostics,
    affixPatch: dependencies.affixPatch || null,
    server: dependencies.server || null,
    canUseFeature: typeof dependencies.canUseCombatFeature === 'function' ? dependencies.canUseCombatFeature : null
  })
  if (sanctum) registerSanctumHandlers(sanctum, { getMainWindow, emergencyStop, featureUsage, onboardingTelemetry })
  if (faustus && featureUsage) faustus.featureUsage = featureUsage
  if (faustus) registerFaustusHandlers(faustus, window, getMainWindow)
  if (faustus) registerFaustusOverlayHandlers(faustus, faustusOverlay, { getMainWindow, interfaceDetection, featureUsage })
  registerConfigTransferHandlers({ getMainWindow })
  registerConfigurationGuideHandlers(window, { windowActivation })
  sharedAutomationSpeedProfileService.bind({ appApi: app, screenApi: screen, interfaceDetection, getMainWindow })
  registerAutomationTimingHandlers({ stashPickup, junfeng, bestiary, chaosRecipe, updateCombatTiming: updateCombatAutomationTiming, speedProfileService: sharedAutomationSpeedProfileService })
  registerClipboardHandlers()
  const system = registerSystemHandlers(python, gameWindowTitles, diagnostics, startupDiagnostics, null, {
    server: dependencies.server,
    isServerConfirmed: dependencies.isServerConfirmed,
    getMainWindow,
    diagnosticProviders: dependencies.diagnosticProviders,
    pythonLogBuffer: dependencies.pythonLogBuffer,
    session: dependencies.session,
    userDataPath: dependencies.userDataPath,
    featureUsage,
    onboardingTelemetry,
    errorDiagnostics,
    affixPatch: dependencies.affixPatch || null,
    localizationVersionMonitor: dependencies.localizationVersionMonitor || null
  })
  feedback?.setDiagnosticsBuilder?.(system?.buildSnapshot)
  registerFeedbackHandlers(feedback, { buildDiagnostics: system?.buildSnapshot, diagnostics, getMainWindow })
  if (applicationUpdate) registerApplicationUpdateHandlers(applicationUpdate, getMainWindow)
  if (crafting) registerCraftingHandlers(crafting)
  if (chaosRecipe) registerChaosRecipeHandlers(chaosRecipe, window, { interfaceDetection, automationLock, featureUsage, onboardingTelemetry })
  if (priceCheck) registerPriceCheckHandlers(priceCheck, {
    feedback,
    buildDiagnostics: system?.buildSnapshot,
    featureUsage,
    windowActivation,
    getMainWindow
  })
  if (clientEvents) registerClientEventsHandlers(clientEvents)
  if (mapTracker) registerMapTrackerHandlers(mapTracker, { getMainWindow, overlay: mapTrackerOverlay, windowApi: window })
  if (poeCnAccount) registerPoeCnAccountHandlers(poeCnAccount, window)
  if (dependencies.pobExport) registerPobExportHandlers(dependencies.pobExport, { featureUsage, onboardingTelemetry })
  if (dependencies.pobLauncher) registerPobLauncherHandlers(dependencies.pobLauncher, getMainWindow, { featureUsage })
  if (dependencies.pobAdvisor) registerPobAdvisorHandlers(dependencies.pobAdvisor, getMainWindow, { featureUsage, onboardingTelemetry, openTradeWindow: dependencies.openTradeWindow })
  if (stashPickup) registerStashPickupHandlers(stashPickup, window, { interfaceDetection, featureUsage })
  if (junfeng) registerJunfengHandlers(junfeng, window, { interfaceDetection, featureUsage })
  if (bestiary) registerBestiaryHandlers(bestiary, bestiaryOverlay, { interfaceDetection, featureUsage })
  if (dependencies.stashValuation) registerStashValuationHandlers(dependencies.stashValuation, { getMainWindow, featureUsage, onboardingTelemetry })
  if (dependencies.valuableBases) registerValuableBasesHandlers(dependencies.valuableBases, { getMainWindow, onboardingTelemetry })
  if (dependencies.bossProfit) registerBossProfitHandlers(dependencies.bossProfit, { getMainWindow, onboardingTelemetry })
  if (dependencies.beastMarket) registerBeastMarketHandlers(dependencies.beastMarket, { getMainWindow, onboardingTelemetry })
  if (dependencies.atlasTreeVariantMarket) registerAtlasTreeHandlers(dependencies.atlasTreeVariantMarket, { getMainWindow })
  if (
    dependencies.challengeSync ||
    dependencies.challengeMarket ||
    dependencies.challengeState ||
    dependencies.atlasPassivesRefresh ||
    clientEvents
  ) {
    registerChallengeHandlers(dependencies.challengeSync, {
      marketQueryService: dependencies.challengeMarket,
      stateRepository: dependencies.challengeState,
      atlasPassivesRefreshService: dependencies.atlasPassivesRefresh,
      clientEvents,
      getMainWindow
    })
  }
  return { system }
}
