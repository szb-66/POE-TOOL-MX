import { app, dialog, ipcMain, screen, shell } from 'electron'
import { withStallMonitorPaused } from '../telemetry/stallMonitor.js'
import {
  createDefaultBrowserNotFoundError,
  isDefaultBrowserNotFoundError,
  validateSafeExternalUrl
} from '../window/externalLinks.js'
import { createCachedGameDpiDetector, detectGameDpi } from '../system/gameDpi.js'
import {
  collectDeviceInfoAsync,
  createDiagnosticsSnapshot,
  detectAdministrator,
  extractDiagnosticsSummary,
  normalizeDiagnosticTier,
  sanitizeHealthStates,
  sanitizeModuleStates
} from '../system/diagnostics.js'
import {
  collectCrashDumpSummary,
  collectElevatedAutomationStatus,
  collectNetworkDiagnostics,
  collectRecentPriceCheckErrors,
  collectRedactedSettingsSnapshot,
  collectStartupLogTail,
  collectSubsystemStatuses,
  collectUpdateStatus,
  getSharedPythonLogBuffer
} from '../system/diagnosticCollectors.js'
import { createStartupHealth } from '../system/health.js'
import { exportDiagnosticsFile } from '../system/diagnosticExport.js'
import { sanitizeStartupReport } from '../system/startupEvent.js'
import {
  formatPrimaryDisplayPhysicalResolution,
  mapGameDpiDisplayMode
} from '../../../shared/onboardingTelemetryCatalog.js'
import { detectGameClientKind } from '../localization/clientInstallation.js'
import { getElevatedAutomation } from '../elevatedAutomation/index.js'

const HEALTH_OPERATIONS = {
  platform: 'platform_check', userData: 'user_data_check', administrator: 'administrator_check',
  displays: 'display_check', network: 'network_check', runtime: 'runtime_check', game: 'game_window_check',
  gameDisplayMode: 'game_display_mode_check', affixPatch: 'affix_patch_check'
}

function healthReasonCode(item) {
  if (item.status === 'ready') return null
  if (item.id === 'platform') return item.arch && item.arch !== 'x64' ? 'unsupported_arch' : 'unsupported_platform'
  if (item.id === 'userData') return 'directory_unwritable'
  if (item.id === 'administrator') return 'permission_denied'
  if (item.id === 'network') return 'network_unavailable'
  if (item.id === 'runtime') return 'runtime_unavailable'
  if (item.id === 'game') {
    if (item.serverMismatch?.mismatch || item.diagnosticReason === 'server-mismatch') return 'server_mismatch'
    if (item.diagnosticReason === 'poe2-unsupported') return 'poe2_unsupported'
    if (item.diagnosticReason === 'cloud-game-unsupported') return 'cloud_game_unsupported'
    if (item.diagnosticReason === 'process-not-whitelisted') return 'process_not_whitelisted'
    return 'game_window_not_found'
  }
  if (item.id === 'gameDisplayMode') return 'unsupported_display_mode'
  if (item.id === 'affixPatch') return 'unsupported_affix_patch'
  return 'unavailable'
}

function resolveBooleanFlag(provider, fallback) {
  try {
    if (typeof provider === 'function') return Boolean(provider())
    if (typeof provider === 'boolean') return provider
  } catch {
    // 忽略只读状态读取异常，回退到启动参数判定
  }
  return Boolean(fallback)
}

export function registerSystemHandlers(
  python,
  gameWindowTitles,
  diagnosticEvents = null,
  startupDiagnostics = null,
  failureEvidence = null,
  options = {}
) {
  const {
    server = null,
    isServerConfirmed = null,
    getMainWindow = null,
    diagnosticProviders = null,
    pythonLogBuffer = null,
    session = null,
    userDataPath = null,
    featureUsage = null,
    onboardingTelemetry = null,
    affixPatch = null,
    localizationVersionMonitor = null
  } = options || {}

  const serverConfirmed = () => {
    if (typeof isServerConfirmed === 'function') {
      try { return Boolean(isServerConfirmed()) } catch { return true }
    }
    return true
  }

  const resolveUserDataPath = () => userDataPath || app.getPath('userData')
  const resolveServerInfo = () => {
    if (server) return server
    if (diagnosticProviders?.serverMode?.server) return diagnosticProviders.serverMode.server
    if (diagnosticProviders?.serverMode?.mode) {
      return { mode: diagnosticProviders.serverMode.mode, id: diagnosticProviders.serverMode.mode }
    }
    return null
  }

  const displaySnapshot = () => screen.getAllDisplays().map(display => ({
    id: display.id,
    primary: display.id === screen.getPrimaryDisplay()?.id,
    bounds: display.bounds,
    scaleFactor: display.scaleFactor,
    rotation: display.rotation
  }))
  let lastMismatchSignature = ''
  let lastRecordedMismatchSignature = ''
  let lastServerMismatch = null
  const maybeRecordMismatchTelemetry = (mismatch, signature) => {
    if (!mismatch || !mismatch.mismatch) {
      lastRecordedMismatchSignature = ''
      return false
    }
    if (!serverConfirmed() || signature === lastRecordedMismatchSignature) return false
    lastRecordedMismatchSignature = signature
    try { onboardingTelemetry?.recordError?.('SERVER_MISMATCH') } catch { /* ignore telemetry failure */ }
    return true
  }
  const emitServerMismatch = (mismatch) => {
    if (!mismatch || typeof mismatch !== 'object') return
    lastServerMismatch = mismatch
    const signature = JSON.stringify([
      Boolean(mismatch.mismatch),
      mismatch.currentServerId || '',
      mismatch.detectedServerId || '',
      mismatch.windowTitle || '',
      mismatch.processName || ''
    ])
    maybeRecordMismatchTelemetry(mismatch, signature)
    if (signature === lastMismatchSignature) return
    lastMismatchSignature = signature
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('game-server-mismatch-changed', mismatch)
    }
  }
  const onServerConfirmed = () => {
    if (!lastServerMismatch?.mismatch) return false
    const signature = JSON.stringify([
      Boolean(lastServerMismatch.mismatch),
      lastServerMismatch.currentServerId || '',
      lastServerMismatch.detectedServerId || '',
      lastServerMismatch.windowTitle || '',
      lastServerMismatch.processName || ''
    ])
    return maybeRecordMismatchTelemetry(lastServerMismatch, signature)
  }
  const resolvePythonPathAsync = async () => {
    if (typeof python?.resolvePythonRuntimeAsync === 'function') {
      const runtime = await python.resolvePythonRuntimeAsync()
      if (runtime?.ready && runtime?.path) return runtime.path
      return null
    }
    return python?.detectPythonPath?.() || null
  }
  const detectDpi = createCachedGameDpiDetector(async () => {
    const primaryScaleFactor = Number(screen.getPrimaryDisplay()?.scaleFactor) || 1
    const effectiveServer = resolveServerInfo()
    const result = await detectGameDpi({
      pythonPath: await resolvePythonPathAsync(),
      gameWindowTitles: gameWindowTitles?.getTitles?.(),
      gameWindowProcessNames: gameWindowTitles?.getProcessNames?.(),
      currentServerId: effectiveServer?.id || effectiveServer?.mode || ''
    })
    if (result?.serverMismatch) emitServerMismatch(result.serverMismatch)
    if (result?.found || result?.serverMismatch?.detectedServerId) {
      try { onboardingTelemetry?.recordMilestone?.('game_detected') } catch { /* ignore telemetry failure */ }
    }
    if (result?.found) {
      try {
        const clientKind = detectGameClientKind({
          serverId: effectiveServer?.id || effectiveServer?.mode || '',
          executablePath: result.executablePath,
          processName: result.processName
        })
        onboardingTelemetry?.updateEnv?.(
          {
            display_mode: mapGameDpiDisplayMode(result.displayMode),
            ...(clientKind && clientKind !== 'unknown' ? { client_kind: clientKind } : {})
          },
          { preserveKnownDisplayMode: true, preserveKnownClientKind: true }
        )
      } catch { /* ignore telemetry failure */ }
    }
    if (result?.executablePath && affixPatch) {
      void affixPatch.checkInBackground?.({ gameDpi: result }).catch(() => {})
    }
    return { ...result, primaryScaleFactor }
  }, { cacheDurationMs: 15000 })
  const refreshGameDpi = (refreshOptions = {}) => {
    if (refreshOptions?.force) detectDpi.invalidate()
    return detectDpi()
  }
  const handleDisplayChanged = () => {
    detectDpi.invalidate()
    try {
      const resolution = formatPrimaryDisplayPhysicalResolution(screen, process.platform)
      if (resolution) onboardingTelemetry?.updateEnv?.({ screen_resolution: resolution })
    } catch { /* ignore telemetry failure */ }
  }
  screen.on?.('display-metrics-changed', handleDisplayChanged)
  screen.on?.('display-added', handleDisplayChanged)
  screen.on?.('display-removed', handleDisplayChanged)
  const collectEnvironment = async () => {
    const displays = displaySnapshot()
    const [administrator, runtime, gameDpi] = await Promise.all([
      detectAdministrator(),
      python.resolvePythonRuntimeAsync?.(['cv2', 'mss', 'numpy', 'pynput', 'pyperclip'])
        || Promise.resolve({ ready: Boolean(python.detectPythonPath?.()), source: 'system' }),
      detectDpi()
    ])
    const affixPatchItem = affixPatch?.getHealthItem?.() || null
    if (affixPatch && (!affixPatchItem || affixPatchItem.compatibility === 'pending' || affixPatchItem.compatibility === 'not_located')) {
      void affixPatch.checkInBackground?.({ gameDpi }).catch(() => {})
    }
    if (localizationVersionMonitor) {
      void localizationVersionMonitor.checkConfiguredInstallations?.({ detectionSource: 'startup_check' }).catch(() => {})
    }
    const health = await createStartupHealth({
      userDataPath: resolveUserDataPath(), displays, runtime, gameDpi, administrator, affixPatch: affixPatchItem
    })
    return { displays, administrator, runtime, gameDpi, health }
  }
  const recordHealth = async (items = []) => {
    if (!diagnosticEvents) return
    await Promise.all(items.map(item => diagnosticEvents.record({
      area: 'system',
      operation: HEALTH_OPERATIONS[item.id],
      outcome: item.status === 'ready' ? 'recovered' : 'failed',
      reasonCode: healthReasonCode(item),
      metadata: item.id === 'network' ? { activeCount: item.activeCount } : undefined
    })))
  }
  const snapshot = async (payload = {}) => {
    const normalized = Array.isArray(payload) ? { modules: payload } : (payload || {})
    const tier = normalizeDiagnosticTier(normalized.tier)
    const resolvedUserDataPath = resolveUserDataPath()
    const effectiveServer = resolveServerInfo()
    const serverMode = effectiveServer?.mode || effectiveServer?.id || null
    const providers = diagnosticProviders || {}
    const safeMode = resolveBooleanFlag(providers.safeMode, process.argv.includes('--startup-safe-mode'))
    const disableGpu = resolveBooleanFlag(providers.disableGpu, process.argv.includes('--disable-gpu') || safeMode)

    const [
      environment,
      device,
      subsystems,
      elevatedAutomation,
      updateStatus,
      networkResult,
      startupLogTail,
      crashDumps,
      priceCheckErrors,
      settingsSnapshot
    ] = await Promise.all([
      collectEnvironment(),
      collectDeviceInfoAsync(),
      collectSubsystemStatuses(providers),
      collectElevatedAutomationStatus(providers.elevatedAutomation),
      collectUpdateStatus(providers.applicationUpdate),
      collectNetworkDiagnostics({
        session,
        serverMode,
        includeProbes: tier === 'detailed'
      }),
      tier === 'detailed'
        ? collectStartupLogTail(resolvedUserDataPath, { maxEntries: 200 })
        : Promise.resolve([]),
      tier === 'detailed'
        ? collectCrashDumpSummary(resolvedUserDataPath)
        : Promise.resolve({ count: 0, latestAt: null, files: [] }),
      tier === 'detailed'
        ? collectRecentPriceCheckErrors(providers.priceCheck, { limit: 5 })
        : Promise.resolve([]),
      tier === 'detailed'
        ? collectRedactedSettingsSnapshot(providers, { server: effectiveServer, gameWindowTitles })
        : Promise.resolve(null)
    ])

    await recordHealth(environment.health.items)
    const eventDocument = diagnosticEvents ? await diagnosticEvents.read() : { events: [], corrupt: false }
    const capture = normalized.captureId && diagnosticEvents
      ? await diagnosticEvents.resolveCapture(normalized.captureId)
      : null

    const logBuffer = pythonLogBuffer || getSharedPythonLogBuffer()
    const pythonStderrTail = tier === 'detailed' && typeof logBuffer?.snapshot === 'function'
      ? logBuffer.snapshot()
      : []

    return createDiagnosticsSnapshot({
      tier,
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      chromiumVersion: process.versions.chrome,
      nodeVersion: process.versions.node,
      packaged: app.isPackaged,
      safeMode,
      disableGpu,
      updateStatus,
      server: effectiveServer,
      administrator: environment.administrator,
      elevatedAutomation,
      device: device.device,
      deviceAvailability: device.availability,
      displays: environment.displays,
      runtime: environment.runtime,
      gameDpi: environment.gameDpi,
      subsystems,
      network: networkResult.summary,
      health: [
        ...environment.health.items.map(item => ({
          id: item.id, status: item.status, reasonCode: healthReasonCode(item)
        })),
        ...sanitizeHealthStates(normalized.rendererHealth),
        {
          id: 'diagnosticEvents',
          status: eventDocument.corrupt ? 'attention' : 'ready',
          ...(eventDocument.corrupt ? { reasonCode: 'event_store_corrupt' } : {})
        }
      ],
      modules: sanitizeModuleStates(normalized.modules),
      recentEvents: eventDocument.events,
      context: capture || { mode: 'snapshot' },
      logs: tier === 'detailed'
        ? { startupLogTail, pythonStderrTail, crashDumps }
        : null,
      priceCheckErrors: tier === 'detailed' ? priceCheckErrors : [],
      networkProbes: tier === 'detailed' ? networkResult.probes : [],
      settingsSnapshot: tier === 'detailed' ? settingsSnapshot : null
    })
  }

  ipcMain.handle('system-detect-game-dpi', (_event, options) => refreshGameDpi(options))
  ipcMain.handle('system-update-game-window-titles', async (_event, titles) => {
    try {
      const result = gameWindowTitles.update(titles)
      detectDpi.invalidate()
      void getElevatedAutomation()?.syncGameWindowTargets?.({
        titles: result.titles,
        processNames: result.processNames
      }).catch(() => {})
      return { success: true, titles: result.titles, processNames: result.processNames }
    } catch (error) {
      return { success: false, error: error.message || String(error) }
    }
  })
  ipcMain.handle('system-update-game-window-process-names', async (_event, processNames) => {
    try {
      const result = gameWindowTitles.updateProcessNames(processNames)
      detectDpi.invalidate()
      void getElevatedAutomation()?.syncGameWindowTargets?.({
        titles: result.titles,
        processNames: result.processNames
      }).catch(() => {})
      return { success: true, titles: result.titles, processNames: result.processNames }
    } catch (error) {
      return { success: false, error: error.message || String(error) }
    }
  })
  ipcMain.handle('system-get-startup-health', async () => {
    const environment = await collectEnvironment()
    await recordHealth(environment.health.items)
    return environment.health
  })
  if (affixPatch?.on) {
    affixPatch.on('state-changed', (item) => {
      const mainWindow = getMainWindow?.()
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('system-affix-patch-changed', item)
      }
    })
  }
  ipcMain.handle('system-get-affix-patch-status', async () => affixPatch?.getHealthItem?.() || null)
  ipcMain.handle('system-recheck-affix-patch', async () => {
    if (!affixPatch) return null
    const gameDpi = await detectDpi().catch(() => null)
    return affixPatch.checkInBackground({ force: true, gameDpi })
  })
  ipcMain.handle('system-dismiss-affix-patch', async () => (
    affixPatch ? affixPatch.dismissCurrentPatch() : { dismissed: false, item: null }
  ))
  ipcMain.handle('system-get-diagnostics', (_event, payload) => snapshot(payload))
  ipcMain.handle('system-preview-diagnostics', async (_event, payload) => {
    try {
      const built = await snapshot(payload)
      const summary = built.summary || extractDiagnosticsSummary(built)
      const byteLength = Buffer.byteLength(JSON.stringify(built), 'utf8')
      return { success: true, snapshot: built, summary, byteLength }
    } catch {
      return {
        success: false,
        error: '生成诊断预览失败',
        errorCode: 'DIAGNOSTICS_PREVIEW_FAILED'
      }
    }
  })
  ipcMain.handle('system-record-diagnostic-event', async (_event, candidate) => (
    diagnosticEvents?.record(candidate) || { recorded: false, reason: 'store_unavailable' }
  ))
  ipcMain.handle('system:record-feature-usage', (_event, payload = {}) => {
    try {
      if (!featureUsage || typeof featureUsage.record !== 'function') return { recorded: false }
      const recorded = featureUsage.record({
        featureId: payload?.featureId,
        serverMode: payload?.serverMode,
        count: payload?.count ?? 1
      })
      return { recorded: Boolean(recorded) }
    } catch {
      return { recorded: false }
    }
  })
  ipcMain.handle('system:record-onboarding-milestone', (_event, payload = {}) => {
    try {
      if (!onboardingTelemetry || typeof onboardingTelemetry.recordMilestone !== 'function') {
        return { recorded: false }
      }
      if (payload?.event !== 'onboarding_completed') return { recorded: false }
      const recorded = onboardingTelemetry.recordMilestone('onboarding_completed')
      return { recorded: Boolean(recorded) }
    } catch {
      return { recorded: false }
    }
  })
  ipcMain.handle('system-diagnostic-capture-start', (_event, input) => (
    diagnosticEvents?.startCapture(input) || { success: false, errorCode: 'DIAGNOSTIC_CAPTURE_STORE_UNAVAILABLE' }
  ))
  ipcMain.handle('system-diagnostic-capture-status', () => (
    diagnosticEvents?.getCaptureStatus() || { success: false, errorCode: 'DIAGNOSTIC_CAPTURE_STORE_UNAVAILABLE' }
  ))
  ipcMain.handle('system-diagnostic-capture-finish', (_event, input) => (
    diagnosticEvents?.finishCapture(input) || { success: false, errorCode: 'DIAGNOSTIC_CAPTURE_STORE_UNAVAILABLE' }
  ))
  ipcMain.handle('system-diagnostic-capture-cancel', (_event, input) => (
    diagnosticEvents?.cancelCapture(input) || { success: false, errorCode: 'DIAGNOSTIC_CAPTURE_STORE_UNAVAILABLE' }
  ))
  ipcMain.on('startup-report', (_event, candidate) => {
    const report = sanitizeStartupReport(candidate)
    if (report) startupDiagnostics?.record?.(report, _event.sender)
  })
  ipcMain.handle('system-open-external', async (_event, url) => {
    const safeUrl = validateSafeExternalUrl(url)
    try {
      await shell.openExternal(safeUrl)
    } catch (error) {
      if (isDefaultBrowserNotFoundError(error)) {
        throw createDefaultBrowserNotFoundError(error)
      }
      throw error
    }
    return { opened: true, url: safeUrl, mode: 'external' }
  })
  ipcMain.handle('system-export-diagnostics', (_event, payload) => exportDiagnosticsFile({
    showSaveDialog: options => withStallMonitorPaused('native-dialog', () => dialog.showSaveDialog(options)),
    buildSnapshot: () => snapshot(
      Array.isArray(payload)
        ? { tier: 'detailed', modules: payload }
        : { tier: 'detailed', ...(payload || {}) }
    )
  }))
  return { buildSnapshot: snapshot, refreshGameDpi, onServerConfirmed }
}
