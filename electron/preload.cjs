const { contextBridge, ipcRenderer, webUtils } = require('electron')

function deliverShortcut(callback, key, id) {
  const report = reason => {
    if (!Number.isSafeInteger(id) || !['handler_missing', 'handler_exception', 'dispatch_failed'].includes(reason)) return
    try { void ipcRenderer.invoke('diagnostic-shortcut-trigger', id, reason).catch(() => {}) } catch { /* 窗口正在关闭 */ }
  }
  try { callback(key, report) } catch { report('dispatch_failed') }
}

// 暴露安全的API给渲染进程
ipcRenderer.on('stall:ping', (_event, id) => ipcRenderer.send('stall:pong', id))

contextBridge.exposeInMainWorld('electronAPI', {
  stallPage: page => ipcRenderer.send('stall:page', page),
  marketLocalization: {
    status: () => ipcRenderer.invoke('localization:market-status'),
    enable: () => ipcRenderer.invoke('localization:market-enable'),
    disable: () => ipcRenderer.invoke('localization:market-disable'),
    onState: callback => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('localization:market-state-changed', listener)
      return () => ipcRenderer.removeListener('localization:market-state-changed', listener)
    }
  },
  localization: {
    catalog: input => ipcRenderer.invoke('localization:catalog', input),
    status: () => ipcRenderer.invoke('localization:status'),
    selectClient: input => ipcRenderer.invoke('localization:select-client', input),
    scan: input => ipcRenderer.invoke('localization:scan', input),
    check: () => ipcRenderer.invoke('localization:check'),
    download: () => ipcRenderer.invoke('localization:download'),
    apply: input => ipcRenderer.invoke('localization:apply', input),
    restore: input => ipcRenderer.invoke('localization:restore', input),
    resetToEnglish: input => ipcRenderer.invoke('localization:reset-to-english', input),
    openGameDirectory: input => ipcRenderer.invoke('localization:open-game-directory', input),
    openSteamValidate: () => ipcRenderer.invoke('localization:open-steam-validate'),
    pickDirectory: input => ipcRenderer.invoke('localization:pick-directory', input),
    onState: callback => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('localization:state-changed', listener)
      return () => ipcRenderer.removeListener('localization:state-changed', listener)
    }
  },
  serverContext: ipcRenderer.sendSync?.('server-mode:context'),
  confirmServerMode: () => ipcRenderer.invoke('server-mode:confirm'),
  switchServerMode: id => ipcRenderer.invoke('server-mode:switch', id),
  getPobLauncherState: () => ipcRenderer.invoke('pob-launcher:state'),
  setPobLauncherDirectory: directory => ipcRenderer.invoke('pob-launcher:directory', directory),
  pickPobLauncherDirectory: () => ipcRenderer.invoke('pob-launcher:pick'),
  installPobLauncher: options => options === undefined ? ipcRenderer.invoke('pob-launcher:install') : ipcRenderer.invoke('pob-launcher:install', options),
  updatePobLauncher: () => ipcRenderer.invoke('pob-launcher:update'),
  startPobLauncher: target => target === undefined ? ipcRenderer.invoke('pob-launcher:start') : ipcRenderer.invoke('pob-launcher:start', target),
  stopPobLauncher: operationId => ipcRenderer.invoke('pob-launcher:stop', operationId),
  onPobLauncherState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('pob-launcher:state-changed', listener)
    return () => ipcRenderer.removeListener('pob-launcher:state-changed', listener)
  },
  beginLoadingFeedback: (operationId) => ipcRenderer.invoke('loading-feedback:begin', operationId),
  finishLoadingFeedback: (token) => ipcRenderer.invoke('loading-feedback:finish', token),
  getLoadingFeedbackState: () => ipcRenderer.invoke('loading-feedback:state'),
  onLoadingFeedbackState: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('loading-feedback-state', listener)
    return () => ipcRenderer.removeListener('loading-feedback-state', listener)
  },
  emergencyStopAll: () => ipcRenderer.invoke('emergency-stop-all'),
  onEmergencyStopResult: (callback) => {
    const listener = (_event, result) => callback(result)
    ipcRenderer.on('emergency-stop-result', listener)
    return () => ipcRenderer.removeListener('emergency-stop-result', listener)
  },
  scanBatchCraftingInventory: (config) => ipcRenderer.invoke('batch-crafting-scan-inventory', config),
  stopBatchCraftingInventoryScan: () => ipcRenderer.invoke('batch-crafting-stop-scan'),
  onBatchCraftingScanProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('batch-crafting-scan-progress', listener)
    return () => ipcRenderer.removeListener('batch-crafting-scan-progress', listener)
  },
  returnToBatchCraftingScan: () => ipcRenderer.invoke('crafting-batch-return-to-scan'),
  getBatchCraftingRecovery: () => ipcRenderer.invoke('crafting-batch-recovery-get'),
  clearBatchCraftingRecovery: () => ipcRenderer.invoke('crafting-batch-recovery-clear'),
  onBatchCraftingScanRequested: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('crafting-batch-scan-requested', listener)
    return () => ipcRenderer.removeListener('crafting-batch-scan-requested', listener)
  },
  openConfigTransfer: () => ipcRenderer.invoke('config-transfer:open'),
  saveConfigTransfer: (payload) => ipcRenderer.invoke('config-transfer:save', payload),
  openConfigurationGuideFromOverlay: (request) => ipcRenderer.invoke('configuration-guide:open-from-overlay', request),
  returnToConfigurationGuideOverlay: () => ipcRenderer.invoke('configuration-guide:return-to-overlay'),
  onConfigurationGuideRequested: (callback) => {
    const listener = (_event, request) => callback(request)
    ipcRenderer.on('configuration-guide:requested', listener)
    return () => ipcRenderer.removeListener('configuration-guide:requested', listener)
  },
  reportStartupEvent: (event) => ipcRenderer.send('startup-report', event),
  stopScript: () => {
    return ipcRenderer.invoke('stop-script')
  },
  getScriptStatus: () => {
    return ipcRenderer.invoke('get-script-status')
  },
  onScriptStatusChanged: (callback) => {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('script-status-changed', listener)
    return () => ipcRenderer.removeListener('script-status-changed', listener)
  },
  detectPythonPath: () => {
    return ipcRenderer.invoke('detect-python-path')
  },
  detectGameDpi: (options) => ipcRenderer.invoke('system-detect-game-dpi', options),
  onGameServerMismatchChanged: (callback) => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('game-server-mismatch-changed', listener)
    return () => ipcRenderer.removeListener('game-server-mismatch-changed', listener)
  },
  onElevationBlocked: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('elevated-automation:blocked', listener)
    return () => ipcRenderer.removeListener('elevated-automation:blocked', listener)
  },
  updateGameWindowTitles: (titles) => ipcRenderer.invoke('system-update-game-window-titles', titles),
  updateGameWindowProcessNames: (processNames) => ipcRenderer.invoke('system-update-game-window-process-names', processNames),
  getStartupHealth: () => ipcRenderer.invoke('system-get-startup-health'),
  getAffixPatchStatus: () => ipcRenderer.invoke('system-get-affix-patch-status'),
  recheckAffixPatch: () => ipcRenderer.invoke('system-recheck-affix-patch'),
  dismissAffixPatch: () => ipcRenderer.invoke('system-dismiss-affix-patch'),
  onAffixPatchChanged: (callback) => {
    const listener = (_event, item) => callback(item)
    ipcRenderer.on('system-affix-patch-changed', listener)
    return () => ipcRenderer.removeListener('system-affix-patch-changed', listener)
  },
  getDiagnostics: (payload) => ipcRenderer.invoke('system-get-diagnostics', payload),
  previewDiagnostics: (payload) => ipcRenderer.invoke('system-preview-diagnostics', payload),
  exportDiagnostics: (payload) => ipcRenderer.invoke('system-export-diagnostics', payload),
  recordDiagnosticEvent: (event) => ipcRenderer.invoke('system-record-diagnostic-event', event),
  recordFeatureUsage: (payload) => ipcRenderer.invoke('system:record-feature-usage', payload),
  recordOnboardingMilestone: (payload) => ipcRenderer.invoke('system:record-onboarding-milestone', payload),
  reportRuntimeError: (payload) => ipcRenderer.invoke('telemetry:report-runtime-error', payload),
  startDiagnosticCapture: (input) => ipcRenderer.invoke('system-diagnostic-capture-start', input),
  getDiagnosticCaptureStatus: () => ipcRenderer.invoke('system-diagnostic-capture-status'),
  finishDiagnosticCapture: (input) => ipcRenderer.invoke('system-diagnostic-capture-finish', input),
  cancelDiagnosticCapture: (input) => ipcRenderer.invoke('system-diagnostic-capture-cancel', input),
  pickFeedbackAttachments: () => ipcRenderer.invoke('feedback:pick-attachments'),
  addFeedbackClipboardImage: (payload) => ipcRenderer.invoke('feedback:add-clipboard-image', payload),
  registerFeedbackDroppedFiles: (filePaths) => ipcRenderer.invoke('feedback:register-dropped-files', filePaths),
  addFeedbackTextAttachment: (payload) => ipcRenderer.invoke('feedback:add-text-attachment', payload),
  previewFeedbackAttachment: (payload) => ipcRenderer.invoke('feedback:preview-attachment', payload),
  submitFeedback: (input) => ipcRenderer.invoke('feedback:submit', input),
  listFeedbackConversations: () => ipcRenderer.invoke('feedback:list'),
  getFeedbackConversation: (feedbackId) => ipcRenderer.invoke('feedback:conversation', feedbackId),
  pickFeedbackReplyAttachments: () => ipcRenderer.invoke('feedback:reply-pick-attachments'),
  replyFeedback: (input) => ipcRenderer.invoke('feedback:reply', input),
  onFeedbackProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('feedback:progress', listener)
    return () => ipcRenderer.removeListener('feedback:progress', listener)
  },
  onFeedbackRealtimeEvent: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('feedback:realtime-event', listener)
    return () => ipcRenderer.removeListener('feedback:realtime-event', listener)
  },
  analysisRules: {
    getStatus: () => ipcRenderer.invoke('analysis-rules:get-status'),
    checkUpdate: () => ipcRenderer.invoke('analysis-rules:check-update'),
    resetBuiltin: (options) => ipcRenderer.invoke('analysis-rules:reset-builtin', options),
    onStatusChanged: (callback) => {
      const listener = (_event, status) => callback(status)
      ipcRenderer.on('analysis-rules:status-changed', listener)
      return () => ipcRenderer.removeListener('analysis-rules:status-changed', listener)
    }
  },
  getApplicationUpdateState: () => ipcRenderer.invoke('update-get-state'),
  configureApplicationUpdate: (input) => ipcRenderer.invoke('update-configure', input),
  checkApplicationUpdate: (options) => ipcRenderer.invoke('update-check', options),
  downloadApplicationUpdate: () => ipcRenderer.invoke('update-download'),
  restartAndInstallApplicationUpdate: () => ipcRenderer.invoke('update-restart-install'),
  acknowledgeInstalledApplicationUpdate: () => ipcRenderer.invoke('update-acknowledge-installed'),
  onApplicationUpdateStateChanged: (callback) => {
    const listener = (_event, state) => { callback(state) }
    ipcRenderer.on('update-state-changed', listener)
    return () => ipcRenderer.removeListener('update-state-changed', listener)
  },
  startFileWatcher: (config) => {
    return ipcRenderer.invoke('start-file-watcher', config)
  },
  stopFileWatcher: () => {
    return ipcRenderer.invoke('stop-file-watcher')
  },
  getFilePaths: () => {
    return ipcRenderer.invoke('get-file-paths')
  },
  registerGlobalShortcut: (accelerator, callback) => {
    return ipcRenderer.invoke('register-global-shortcut', accelerator, callback)
  },
  unregisterGlobalShortcut: (accelerator) => {
    return ipcRenderer.invoke('unregister-global-shortcut', accelerator)
  },
  beginShortcutCapture: () => ipcRenderer.invoke('begin-shortcut-capture'),
  endShortcutCapture: () => ipcRenderer.invoke('end-shortcut-capture'),
  setShortcutScopeEnabled: (enabled) => {
    return ipcRenderer.invoke('shortcut-set-scope-enabled', enabled)
  },
  getShortcutScopeState: () => {
    return ipcRenderer.invoke('shortcut-get-scope-state')
  },
  probeShortcutAvailability: (accelerator) => {
    return ipcRenderer.invoke('shortcut-probe-availability', accelerator)
  },
  onShortcutScopeChanged: (callback) => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('shortcut-scope-changed', listener)
    return () => ipcRenderer.removeListener('shortcut-scope-changed', listener)
  },
  showShortcutGameFeedback: (payload) => ipcRenderer.invoke('shortcut-show-game-feedback', payload),
  generateAndExecuteScript: (config) => {
    return ipcRenderer.invoke('generate-and-execute-script', config)
  },
  onFeedbackReplyProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('feedback:reply-progress', listener)
    return () => ipcRenderer.removeListener('feedback:reply-progress', listener)
  },
  pickStashTabRootRegion: () => ipcRenderer.invoke('stash-tabs-pick-root-region'),
  previewStashTabs: (config) => ipcRenderer.invoke('stash-tabs-preview', config),
  onShortcutTriggered: (callback) => {
    const listener = (_event, key, id) => deliverShortcut(callback, key, id)
    ipcRenderer.on('shortcut-triggered', listener)
    return () => ipcRenderer.removeListener('shortcut-triggered', listener)
  },
  initShortcutsFromSettings: (shortcuts, options = {}) => {
    return ipcRenderer.invoke('init-shortcuts-from-settings', shortcuts, options)
  },
  onInitShortcuts: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('init-shortcuts', listener)
    return () => ipcRenderer.removeListener('init-shortcuts', listener)
  },
  onPythonScriptOutput: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('python-script-output', listener)
    return () => ipcRenderer.removeListener('python-script-output', listener)
  },
  onUpdateOverlay: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('update-overlay', listener)
    return () => ipcRenderer.removeListener('update-overlay', listener)
  },
  onUpdateOverlaySettings: (callback) => {
    const listener = (_event, settings) => callback(settings)
    ipcRenderer.on('update-overlay-settings', listener)
    return () => ipcRenderer.removeListener('update-overlay-settings', listener)
  },
  getOverlayFontScale: () => ipcRenderer.invoke('overlay-font-scale:get'),
  updateOverlayFontScale: (payload) => ipcRenderer.invoke('overlay-font-scale:update', payload),
  onOverlayFontScaleChanged: (callback) => {
    const listener = (_event, config) => callback(config)
    ipcRenderer.on('overlay-font-scale:changed', listener)
    return () => ipcRenderer.removeListener('overlay-font-scale:changed', listener)
  },
  onScriptStopped: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('script-stopped', listener)
    return () => ipcRenderer.removeListener('script-stopped', listener)
  },
  selectOverlayBackground: () => ipcRenderer.invoke('select-overlay-background'),
  importOverlayBackground: (sourcePath) => ipcRenderer.invoke('import-overlay-background', sourcePath),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard-write-text', text),
  updateOverlaySettings: (settings) => ipcRenderer.invoke('update-overlay-settings', settings),
  // 窗口控制
  minimizeWindow: () => ipcRenderer.invoke('window-minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window-maximize'),
  closeWindow: () => ipcRenderer.invoke('window-close'),
  updateWindowCloseBehavior: (input) => ipcRenderer.invoke('window-close-behavior-update', input),
  resolveWindowCloseChoice: (input) => ipcRenderer.invoke('window-close-choice-resolve', input),
  cancelWindowCloseChoice: () => ipcRenderer.invoke('window-close-choice-cancel'),
  onWindowCloseChoiceRequested: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('window-close-choice-requested', listener)
    return () => ipcRenderer.removeListener('window-close-choice-requested', listener)
  },
  closeOverlayWindow: () => ipcRenderer.invoke('close-overlay-window'),
  armOverlayOutsideClickClose: () => ipcRenderer.invoke('arm-overlay-outside-click-close'),
  disarmOverlayOutsideClickClose: () => ipcRenderer.invoke('disarm-overlay-outside-click-close'),
  openOverlayMainRoute: (target) => ipcRenderer.invoke(
    'window-overlay-open-main-route',
    typeof target === 'string' ? target : (target && typeof target === 'object' ? { ...target } : '')
  ),
  onWindowNavigateMain: (callback) => {
    const listener = (_event, route) => callback(route)
    ipcRenderer.on('window:navigate-main', listener)
    return () => ipcRenderer.removeListener('window:navigate-main', listener)
  },
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window-toggle-always-on-top'),
  isAlwaysOnTop: () => ipcRenderer.invoke('window-is-always-on-top'),
  getWindowState: () => ipcRenderer.invoke('window-get-state'),
  syncWindowTheme: (payload) => ipcRenderer.invoke('window-sync-theme', payload),
  setDevToolsVisible: (visible) => ipcRenderer.invoke('set-devtools-visible', visible),
  getDevToolsVisible: () => ipcRenderer.invoke('get-devtools-visible'),
  onDevToolsVisibilityChanged: (callback) => {
    const listener = (event, visible) => callback(visible)
    ipcRenderer.on('devtools-visibility-changed', listener)
    return () => ipcRenderer.removeListener('devtools-visibility-changed', listener)
  },
  pickScreenCoordinate: (options) => ipcRenderer.invoke('pick-screen-coordinate', options),
  pickScreenRegion: (options) => ipcRenderer.invoke('screen-picker-region', options),
  previewCalibration: (options) => ipcRenderer.invoke('window-preview-calibration', options),
  closeCalibrationPreview: () => ipcRenderer.invoke('window-close-calibration-preview'),
  captureRegionPreview: (options) => ipcRenderer.invoke('window-capture-region-preview', options),
  getGameClientBounds: (options) => ipcRenderer.invoke('window-get-game-client-bounds', options),
  onRecognitionFeedbackUpdated: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('recognition-feedback-updated', listener)
    return () => ipcRenderer.removeListener('recognition-feedback-updated', listener)
  },
  setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send('set-ignore-mouse-events', ignore, options),
  syncCraftingOverlayInteractiveState: (state) => ipcRenderer.send('crafting-overlay-interactive-state', state),
  moveCraftingOverlay: (drag) => ipcRenderer.send('crafting-overlay-move', drag),
  moveWindow: (x, y) => ipcRenderer.send('window-move', { x, y }),
  onWindowMaximized: (callback) => {
    const listener = (_event, isMaximized) => callback(isMaximized)
    ipcRenderer.on('window-maximized', listener)
    return () => ipcRenderer.removeListener('window-maximized', listener)
  },
  onWindowStateChanged: (callback) => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('window-state-changed', listener)
    return () => ipcRenderer.removeListener('window-state-changed', listener)
  },
  // 调试覆盖层
  openDebugOverlay: () => ipcRenderer.invoke('open-debug-overlay'),
  closeDebugOverlay: () => ipcRenderer.invoke('close-debug-overlay'),
  updateDebugOverlay: (data) => ipcRenderer.invoke('update-debug-overlay', data),
  onUpdateDebugOverlay: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('update-debug-overlay', listener)
    return () => ipcRenderer.removeListener('update-debug-overlay', listener)
  },
  // 背包自动入库
  startBagDetection: (config) => ipcRenderer.invoke('start-bag-detection', config),
  stopBagDetection: () => ipcRenderer.invoke('stop-bag-detection'),
  startBagStash: () => ipcRenderer.invoke('start-bag-stash'),
  stopBagStash: () => ipcRenderer.invoke('stop-bag-stash'),
  updateBagOperationDelay: (operationDelayMs) => ipcRenderer.invoke('update-bag-operation-delay', operationDelayMs),
  updateAutomationTiming: (timing) => ipcRenderer.invoke('automation-timing-update', timing),
  getAutomationSpeedProfile: () => ipcRenderer.invoke('automation-speed-profile-get'),
  resetAutomationSpeedProfile: () => ipcRenderer.invoke('automation-speed-profile-reset'),
  onAutomationSpeedProfileUpdated: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('automation-speed-profile-updated', listener)
    return () => ipcRenderer.removeListener('automation-speed-profile-updated', listener)
  },
  updateBagEmptySlotThreshold: (emptySlotThreshold) => ipcRenderer.invoke('update-bag-empty-slot-threshold', emptySlotThreshold),
  updateBagRuntimeConfig: (config) => ipcRenderer.invoke('update-bag-runtime-config', config),
  getBagSpeedProfile: () => ipcRenderer.invoke('bag-speed-profile-get'),
  resetBagSpeedProfile: () => ipcRenderer.invoke('bag-speed-profile-reset'),
  captureBagTemplate: (type) => ipcRenderer.invoke('capture-bag-template', type),
  titleCapture: (request) => ipcRenderer.invoke('capture-bag-templates-auto', request),
  onBagDetectionMatch: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-detection-match', listener)
    return () => ipcRenderer.removeListener('bag-detection-match', listener)
  },
  onBagStashProgress: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-stash-progress', listener)
    return () => ipcRenderer.removeListener('bag-stash-progress', listener)
  },
  onBagStashCompleted: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-stash-completed', listener)
    return () => ipcRenderer.removeListener('bag-stash-completed', listener)
  },
  onBagStashStopped: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-stash-stopped', listener)
    return () => ipcRenderer.removeListener('bag-stash-stopped', listener)
  },
  onBagDetectionStopped: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-detection-stopped', listener)
    return () => ipcRenderer.removeListener('bag-detection-stopped', listener)
  },
  getBagStashOverlayState: () => ipcRenderer.invoke('get-bag-stash-overlay-state'),
  onBagStashOverlayState: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bag-stash-overlay-state', listener)
    return () => ipcRenderer.removeListener('bag-stash-overlay-state', listener)
  },
  onBagStashOverlayHover: (callback) => {
    const listener = (_event, active) => callback(Boolean(active))
    ipcRenderer.on('bag-stash-overlay-hover', listener)
    return () => ipcRenderer.removeListener('bag-stash-overlay-hover', listener)
  },
  moveBagStashOverlay: (drag) => ipcRenderer.send('bag-stash-overlay-move', drag),
  resizeBagStashOverlay: (size) => ipcRenderer.send('bag-stash-overlay-resize', size),
  syncBagStashOverlayInteractiveRects: (rects) => ipcRenderer.send('bag-stash-overlay-interactive-rects', rects),
  updateBagInterfaceConfig: (config) => ipcRenderer.invoke('update-bag-interface-config', config),
  // 国服账号与全局赛季
  getPoeCnAccountStatus: () => ipcRenderer.invoke('poe-account-status'),
  listPobExportCharacters: (input) => ipcRenderer.invoke('pob-export-list-characters', input),
  exportPobBuild: (input) => ipcRenderer.invoke('pob-export-build', input),
  getPobAdvisorStatus: (input) => ipcRenderer.invoke('pob-advisor:status', input),
  refreshPobAdvisorOnlineStatus: () => ipcRenderer.invoke('pob-advisor:refresh-online-status'),
  setPobAdvisorComputeMode: (input) => ipcRenderer.invoke('pob-advisor:set-compute-mode', input),
  clearPobAdvisorSession: () => ipcRenderer.invoke('pob-advisor:clear-session'),
  getPobAdvisorActiveTask: () => ipcRenderer.invoke('pob-advisor:active-task'),
  cancelPobAdvisorTask: () => ipcRenderer.invoke('pob-advisor:cancel-task'),
  analyzePobAdvisor: (input) => ipcRenderer.invoke('pob-advisor:analyze', input),
  recalculatePobAdvisor: (input) => ipcRenderer.invoke('pob-advisor:recalculate', input),
  parsePobAdvisorMercenary: (input) => ipcRenderer.invoke('pob-advisor:parse-mercenary', input),
  cancelPobAdvisorAnalysis: () => ipcRenderer.invoke('pob-advisor:cancel-analyze'),
  scanPobAdvisorTradeSlot: (input) => ipcRenderer.invoke('pob-advisor:scan-trade-slot', input),
  scanPobAdvisorTradeTop: (input) => ipcRenderer.invoke('pob-advisor:scan-trade-top', input),
  scanPobAdvisorWatchersEye: (input) => ipcRenderer.invoke('pob-advisor:scan-watchers-eye', input),
  openPobAdvisorWatchersEyeTrade: (input) => ipcRenderer.invoke('pob-advisor:open-watchers-eye-trade', input),
  openPobAdvisorReferenceTrade: (input) => ipcRenderer.invoke('pob-advisor:open-reference-trade', input),
  cancelPobAdvisorTradeScan: () => ipcRenderer.invoke('pob-advisor:cancel-trade'),
  simulatePobAdvisorBundle: (input) => ipcRenderer.invoke('pob-advisor:simulate-bundle', input),
  getPobAdvisorAiConfig: () => ipcRenderer.invoke('pob-advisor:ai-config-get'),
  savePobAdvisorAiConfig: (input) => ipcRenderer.invoke('pob-advisor:ai-config-save', input),
  askPobAdvisorAi: (input) => ipcRenderer.invoke('pob-advisor:ai-ask', input),
  openPobAdvisorTradeUrl: (url) => ipcRenderer.invoke('pob-advisor:open-trade-url', url),
  travelPobAdvisorToHideout: (input) => ipcRenderer.invoke('pob-advisor:travel-to-hideout', input),
  onPobAdvisorProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('pob-advisor:progress', listener)
    return () => ipcRenderer.removeListener('pob-advisor:progress', listener)
  },
  onPobAdvisorStageResult: (callback) => {
    const listener = (_event, stageResult) => callback(stageResult)
    ipcRenderer.on('pob-advisor:stage-result', listener)
    return () => ipcRenderer.removeListener('pob-advisor:stage-result', listener)
  },
  onPobAdvisorTaskFinished: (callback) => {
    const listener = (_event, finished) => callback(finished)
    ipcRenderer.on('pob-advisor:task-finished', listener)
    return () => ipcRenderer.removeListener('pob-advisor:task-finished', listener)
  },
  restorePoeCnAccount: () => ipcRenderer.invoke('poe-account-restore'),
  openPoeCnAccountWebLogin: () => ipcRenderer.invoke('poe-account-open-web'),
  completePoeCnAccountWebLogin: () => ipcRenderer.invoke('poe-account-complete-web'),
  setPoeCnAccountSessionToken: (token) => ipcRenderer.invoke('poe-account-token', token),
  logoutPoeCnAccount: () => ipcRenderer.invoke('poe-account-logout'),
  listPoeCnAccountLeagues: () => ipcRenderer.invoke('poe-account-list-leagues'),
  setPoeCnAccountLeague: (league) => ipcRenderer.invoke('poe-account-set-league', league),
  onPoeCnAccountStatusChanged: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('poe-cn-account-status-changed', listener)
    return () => ipcRenderer.removeListener('poe-cn-account-status-changed', listener)
  },
  // 国服混沌配方
  listChaosRecipeTabs: (league) => ipcRenderer.invoke('chaos-recipe-list-tabs', league),
  refreshChaosRecipe: (request) => ipcRenderer.invoke('chaos-recipe-refresh', request),
  getChaosRecipeSnapshot: () => ipcRenderer.invoke('chaos-recipe-get-snapshot'),
  pickChaosRecipeGridRegion: () => ipcRenderer.invoke('chaos-recipe-pick-grid-region'),
  openChaosRecipeOverlay: (request, calibration) => ipcRenderer.invoke('chaos-recipe-open-overlay', request, calibration),
  closeChaosRecipeOverlay: () => ipcRenderer.invoke('chaos-recipe-close-overlay'),
  getChaosRecipeOverlayState: () => ipcRenderer.invoke('chaos-recipe-overlay-state'),
  startChaosRecipeAutomation: (request) => ipcRenderer.invoke('chaos-recipe-automation-start', request),
  pauseChaosRecipeAutomation: () => ipcRenderer.invoke('chaos-recipe-automation-pause'),
  resumeChaosRecipeAutomation: () => ipcRenderer.invoke('chaos-recipe-automation-resume'),
  stopChaosRecipeAutomation: () => ipcRenderer.invoke('chaos-recipe-automation-stop'),
  getChaosRecipeAutomationStatus: () => ipcRenderer.invoke('chaos-recipe-automation-status'),
  updateChaosRecipeRuntime: (runtime) => ipcRenderer.invoke('chaos-recipe-runtime-update', runtime),
  getChaosRecipeControlState: () => ipcRenderer.invoke('chaos-recipe-control-state'),
  refreshChaosRecipeFromControl: () => ipcRenderer.invoke('chaos-recipe-control-refresh'),
  selectChaosRecipeFromControl: (recipeId) => ipcRenderer.invoke('chaos-recipe-control-select-recipe', recipeId),
  previewChaosRecipeFromControl: () => ipcRenderer.invoke('chaos-recipe-control-preview'),
  runChaosRecipeControlAction: () => ipcRenderer.invoke('chaos-recipe-control-action'),
  moveChaosRecipeControl: (drag) => ipcRenderer.send('chaos-recipe-control-move', drag),
  resizeChaosRecipeControl: (size) => ipcRenderer.send('chaos-recipe-control-resize', size),
  syncChaosRecipeControlInteractiveRects: (rects) => ipcRenderer.send('chaos-recipe-control-interactive-rects', rects),
  getInterfaceDetectionState: () => ipcRenderer.invoke('interface-detection-state'),
  updateInterfaceDetectionConfig: (runtime) => ipcRenderer.invoke('interface-detection-update-config', runtime),
  onChaosRecipeAutomationEvent: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('chaos-recipe-automation-event', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-automation-event', listener)
  },
  onChaosRecipeOverlayState: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('chaos-recipe-overlay-state', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-overlay-state', listener)
  },
  onChaosRecipeControlState: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('chaos-recipe-control-state', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-control-state', listener)
  },
  onChaosRecipeControlHover: (callback) => {
    const listener = (_event, active) => callback(Boolean(active))
    ipcRenderer.on('chaos-recipe-control-hover', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-control-hover', listener)
  },
  onChaosRecipeControlOffset: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('chaos-recipe-control-offset', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-control-offset', listener)
  },
  onChaosRecipeSnapshotUpdated: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('chaos-recipe-snapshot-updated', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-snapshot-updated', listener)
  },
  onChaosRecipeControlRecipeSelected: (callback) => {
    const listener = (_event, recipeId) => callback(recipeId)
    ipcRenderer.on('chaos-recipe-control-recipe-selected', listener)
    return () => ipcRenderer.removeListener('chaos-recipe-control-recipe-selected', listener)
  },
  updateStashPickupRuntime: (runtime) => ipcRenderer.invoke('stash-pickup-runtime-update', runtime),
  previewStashPickup: () => ipcRenderer.invoke('stash-pickup-preview'),
  startStashPickup: () => ipcRenderer.invoke('stash-pickup-start'),
  stopStashPickup: () => ipcRenderer.invoke('stash-pickup-stop'),
  getStashPickupStatus: () => ipcRenderer.invoke('stash-pickup-status'),
  pickStashPickupGridRegion: () => ipcRenderer.invoke('stash-pickup-pick-grid-region'),
  onStashPickupEvent: (callback) => {
    const listener = (_event, message) => callback(message)
    ipcRenderer.on('stash-pickup-event', listener)
    return () => ipcRenderer.removeListener('stash-pickup-event', listener)
  },
  getFaustusStatus: () => ipcRenderer.invoke('faustus-status'),
  pickFaustusGridRegion: () => ipcRenderer.invoke('faustus-grid-pick'),
  startFaustusRepricing: (request) => ipcRenderer.invoke('faustus-start', request),
  stopFaustusRepricing: (reason) => ipcRenderer.invoke('faustus-stop', reason),
  fetchFaustusDcRate: (request) => ipcRenderer.invoke('faustus-dc-rate', request),
  updateFaustusRuntime: (runtime) => ipcRenderer.invoke('faustus-runtime-update', runtime),
  resetFaustusOverlayPosition: () => ipcRenderer.invoke('faustus-overlay-reset-position'),
  getFaustusBatchListingStatus: () => ipcRenderer.invoke('faustus-batch-list-status'),
  scanFaustusBatchListing: (request) => ipcRenderer.invoke('faustus-batch-list-scan', request),
  stopFaustusBatchListingScan: (reason) => ipcRenderer.invoke('faustus-batch-list-stop-scan', reason),
  priceCheckFaustusBatchItem: (request) => ipcRenderer.invoke('faustus-batch-list-price-check', request),
  startFaustusBatchListing: (request) => ipcRenderer.invoke('faustus-batch-list-start', request),
  stopFaustusBatchListing: (reason) => ipcRenderer.invoke('faustus-batch-list-stop', reason),
  onFaustusEvent: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('faustus-event', listener)
    return () => ipcRenderer.removeListener('faustus-event', listener)
  },
  // 国际服仓库资产统计
  stashValuation: Object.fromEntries([
    ['getState', 'stash-valuation:get-state'],
    ['listTabs', 'stash-valuation:list-tabs'],
    ['refreshPrices', 'stash-valuation:refresh-prices'],
    ['scan', 'stash-valuation:scan'],
    ['cancelScan', 'stash-valuation:cancel-scan'],
    ['savePreferences', 'stash-valuation:save-preferences'],
    ['setOverride', 'stash-valuation:set-override'],
    ['removeOverride', 'stash-valuation:remove-override'],
    ['setExcluded', 'stash-valuation:set-excluded'],
    ['listSnapshots', 'stash-valuation:list-snapshots'],
    ['getSnapshot', 'stash-valuation:get-snapshot'],
    ['deleteSnapshot', 'stash-valuation:delete-snapshot'],
    ['renameSnapshot', 'stash-valuation:rename-snapshot'],
    ['fetchSellComparison', 'stash-valuation:fetch-sell-comparison'],
    ['cancelSellComparison', 'stash-valuation:cancel-sell-comparison'],
    ['queryItemMarketPrice', 'stash-valuation:query-item-market-price']
  ].map(([name, channel]) => [name, (payload) => ipcRenderer.invoke(channel, payload)])),
  onStashValuationProgress: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('stash-valuation:progress', listener)
    return () => ipcRenderer.removeListener('stash-valuation:progress', listener)
  },
  // 高价底材与改造词缀发现
  valuableBases: Object.fromEntries([
    ['getState', 'valuable-bases:get-state'],
    ['fetchMarket', 'valuable-bases:fetch-market'],
    ['listAltCombos', 'valuable-bases:list-alt-combos'],
    ['saveCustomAltCombo', 'valuable-bases:save-custom-alt-combo'],
    ['deleteCustomAltCombo', 'valuable-bases:delete-custom-alt-combo'],
    ['searchCraftableBases', 'valuable-bases:search-craftable-bases'],
    ['listBaseAltModifiers', 'valuable-bases:list-base-alt-modifiers'],
    ['previewAltEstimate', 'valuable-bases:preview-alt-estimate'],
    ['checkBasePrice', 'valuable-bases:check-base-price'],
    ['checkAltComboPrice', 'valuable-bases:check-alt-combo-price'],
    ['batchCheckAltCombos', 'valuable-bases:batch-check-alt-combos'],
    ['cancelBatchCheck', 'valuable-bases:cancel-batch-check'],
    ['openTradeUrl', 'valuable-bases:open-trade-url'],
    ['openBaseTrade', 'valuable-bases:open-base-trade'],
    ['openAltComboTrade', 'valuable-bases:open-alt-combo-trade']
  ].map(([name, channel]) => [name, (payload) => ipcRenderer.invoke(channel, payload)])),
  onValuableBasesBatchProgress: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('valuable-bases:batch-progress', listener)
    return () => ipcRenderer.removeListener('valuable-bases:batch-progress', listener)
  },
  // Boss 利润计算与本服实价核查
  bossProfit: {
    ...Object.fromEntries([
      ['getSnapshot', 'boss-profit:get-snapshot'],
      ['checkMarketPrices', 'boss-profit:check-market-prices'],
      ['cancelMarketCheck', 'boss-profit:cancel-market-check']
    ].map(([name, channel]) => [name, (payload) => ipcRenderer.invoke(channel, payload)])),
    onPricesUpdated: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('boss-profit:prices-updated', listener)
      return () => ipcRenderer.removeListener('boss-profit:prices-updated', listener)
    },
    onCheckProgress: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('boss-profit:check-progress', listener)
      return () => ipcRenderer.removeListener('boss-profit:check-progress', listener)
    }
  },
  // 野兽行情与本服实价核查
  beastMarket: Object.fromEntries([
    ['getSnapshot', 'beast-market:get-snapshot'],
    ['checkPrice', 'beast-market:check-price'],
    ['batchCheck', 'beast-market:batch-check'],
    ['cancelBatchCheck', 'beast-market:cancel-batch-check'],
    ['openTrade', 'beast-market:open-trade']
  ].map(([name, channel]) => [name, (payload) => ipcRenderer.invoke(channel, payload)])),
  onBeastMarketBatchProgress: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('beast-market:batch-progress', listener)
    return () => ipcRenderer.removeListener('beast-market:batch-progress', listener)
  },
  updateJunfengRuntime: (runtime) => ipcRenderer.invoke('junfeng-runtime-update', runtime),
  previewJunfeng: () => ipcRenderer.invoke('junfeng-preview'),
  startJunfeng: () => ipcRenderer.invoke('junfeng-start'),
  stopJunfeng: () => ipcRenderer.invoke('junfeng-stop'),
  getJunfengStatus: () => ipcRenderer.invoke('junfeng-status'),
  pickJunfengGridRegion: () => ipcRenderer.invoke('junfeng-pick-grid-region'),
  onJunfengEvent: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('junfeng-highlight-event', listener)
    return () => ipcRenderer.removeListener('junfeng-highlight-event', listener)
  },
  // 魔物园自动取件
  updateBestiaryRuntime: (runtime) => ipcRenderer.invoke('bestiary-runtime-update', runtime),
  startBestiary: (options) => ipcRenderer.invoke('bestiary-start', options),
  stopBestiary: () => ipcRenderer.invoke('bestiary-stop'),
  getBestiaryStatus: () => ipcRenderer.invoke('bestiary-status'),
  resetBestiaryOverlayPosition: () => ipcRenderer.invoke('bestiary-overlay-reset-position'),
  onBestiaryEvent: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('bestiary-event', listener)
    return () => ipcRenderer.removeListener('bestiary-event', listener)
  },
  // 国服官方挂单查价
  getPriceCheckStatus: () => ipcRenderer.invoke('price-check-status'),
  updatePriceCheckRuntime: (runtime) => ipcRenderer.invoke('price-check-runtime-update', runtime),
  updatePriceCheckSettings: (patch) => ipcRenderer.invoke('price-check-settings-update', patch),
  samplePriceCheckDcRate: (request) => ipcRenderer.invoke('price-check-sample-dc-rate', request),
  retryPriceCheckCatalog: () => ipcRenderer.invoke('price-check-catalog-retry'),
  capturePriceCheckItem: (request) => ipcRenderer.invoke('price-check-capture', request),
  rerunPriceCheck: (request) => ipcRenderer.invoke('price-check-rerun', request),
  loadMorePriceCheck: () => ipcRenderer.invoke('price-check-load-more'),
  loadPriceCheckDistribution: () => ipcRenderer.invoke('price-check-load-distribution'),
  resolvePriceCheckIdentity: (candidateKey) => ipcRenderer.invoke('price-check-resolve-identity', candidateKey),
  resolvePriceCheckStatCandidate: (unknownKey, candidateId) => ipcRenderer.invoke('price-check-resolve-stat-candidate', unknownKey, candidateId),
  getPriceCheckOverlayState: () => ipcRenderer.invoke('price-check-overlay-state'),
  getPriceCheckErrorLog: () => ipcRenderer.invoke('price-check-error-log'),
  deletePriceCheckErrorLogEntry: (id) => ipcRenderer.invoke('price-check-error-log-delete', String(id || '')),
  reportPriceCheckError: (entryId) => ipcRenderer.invoke('price-check-report-error', String(entryId || '')),
  getPriceCheckSelectionHabits: () => ipcRenderer.invoke('price-check-habits-get'),
  setPriceCheckHabitLearningEnabled: (enabled) => ipcRenderer.invoke('price-check-habits-set-enabled', Boolean(enabled)),
  setPriceCheckHabitPin: (payload) => ipcRenderer.invoke('price-check-habits-set-pin', payload),
  removePriceCheckHabit: (payload) => ipcRenderer.invoke('price-check-habits-remove', payload),
  resetPriceCheckHabits: (payload) => ipcRenderer.invoke('price-check-habits-reset', payload),
  closePriceCheckOverlay: () => ipcRenderer.invoke('price-check-overlay-close'),
  setPriceCheckOverlaySideWing: (payload) => ipcRenderer.invoke('price-check-overlay-side-wing', payload),
  getPriceCheckSideWingState: () => ipcRenderer.invoke('price-check-side-wing-state'),
  setPriceCheckSideWingAutoExpand: (enabled) => ipcRenderer.invoke('price-check-side-wing-auto-expand', Boolean(enabled)),
  reportPriceCheckSideWingMetrics: (payload) => ipcRenderer.send('price-check-side-wing-metrics', payload),
  onPriceCheckSideWingUpdate: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('price-check-side-wing-update', listener)
    return () => ipcRenderer.removeListener('price-check-side-wing-update', listener)
  },
  onPriceCheckOverlaySideWingState: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('price-check-overlay-side-wing-state', listener)
    return () => ipcRenderer.removeListener('price-check-overlay-side-wing-state', listener)
  },
  openPriceCheckOfficial: () => ipcRenderer.invoke('price-check-open-official'),
  travelPriceCheckToHideout: (payload) => ipcRenderer.invoke('price-check-travel-to-hideout', payload),
  retryPriceCheckCapture: () => ipcRenderer.invoke('price-check-retry-capture'),
  openPriceCheckMainRoute: (target) => ipcRenderer.invoke(
    'price-check-open-main-route',
    target && typeof target === 'object' ? target : String(target || '')
  ),
  onPriceCheckNavigateMain: (callback) => {
    const listener = (_event, route) => callback(route)
    ipcRenderer.on('price-check:navigate-main', listener)
    return () => ipcRenderer.removeListener('price-check:navigate-main', listener)
  },
  onPriceCheckOverlayState: (callback) => {
    const listener = (_event, data, presentation) => callback(data, presentation)
    ipcRenderer.on('price-check-overlay-state', listener)
    return () => ipcRenderer.removeListener('price-check-overlay-state', listener)
  },
  notifyPriceCheckOverlayLoadingReady: () => ipcRenderer.send('price-check-overlay-loading-ready'),
  notifyPriceCheckOverlayRendered: (generation) => ipcRenderer.send('price-check-overlay-rendered', generation),
  getClientEventsStatus: () => ipcRenderer.invoke('client-events-status'),
  updateClientEventsSettings: (input) => ipcRenderer.invoke('client-events-settings-update', input),
  selectClientEventsLogFile: () => ipcRenderer.invoke('client-events-select-log'),
  detectClientEventsLogPath: (options) => ipcRenderer.invoke('client-events-detect-log', options),
  onClientEventsSnapshot: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('client-events-snapshot', listener)
    return () => ipcRenderer.removeListener('client-events-snapshot', listener)
  },
  getMapTrackerStatus: (options) => ipcRenderer.invoke('map-tracker:status', options),
  sanctum: Object.fromEntries(['getEffectCorrectionRules', 'updateEffectCorrectionRule', 'deleteEffectCorrectionRule', 'getEffectReview', 'correctEffectTarget', 'rescanEffects', 'correctRunResources', 'readRunPanel', 'getState', 'getRoomEvidence', 'getEffectEvidence', 'setEnabled', 'setModuleEnabled', 'samples', 'stop', 'rescan', 'resetRun', 'correctRoom',
    'getCalibrationCollection', 'captureCalibrationCollection', 'confirmCalibrationCollection', 'saveCalibrationCollection', 'discardCalibrationCollection', 'cancelCalibrationCollection',
    'setMarks', 'rescanRoom', 'setCurrentRoom', 'saveStrategy', 'calibrate', 'clearCalibration', 'captureCalibration', 'clearLiveCalibration', 'selectPathColor', 'startLive', 'getControlState', 'moveControlOverlay', 'resizeControlOverlay', 'syncControlInteractiveRects']
    .map(name => [name, (...args) => ipcRenderer.invoke(`sanctum:${name}`, ...args)])),
  onSanctumState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('sanctum:state', listener)
    return () => ipcRenderer.removeListener('sanctum:state', listener)
  },
  onSanctumControlState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('sanctum:controlState', listener)
    return () => ipcRenderer.removeListener('sanctum:controlState', listener)
  },
  onSanctumControlHover: callback => {
    const listener = (_event, active) => callback(Boolean(active))
    ipcRenderer.on('sanctum:controlHover', listener)
    return () => ipcRenderer.removeListener('sanctum:controlHover', listener)
  },
  onSanctumOverlay: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('sanctum:overlay', listener)
    return () => ipcRenderer.removeListener('sanctum:overlay', listener)
  },
  updateMapTrackerSettings: (input) => ipcRenderer.invoke('map-tracker:settings', input),
  queryMapTrackerRuns: (input) => ipcRenderer.invoke('map-tracker:query', input),
  editMapTrackerRun: (id, input) => ipcRenderer.invoke('map-tracker:edit', id, input),
  deleteMapTrackerRun: (id, confirmed) => ipcRenderer.invoke('map-tracker:delete', id, confirmed),
  exportMapTrackerRuns: (input) => ipcRenderer.invoke('map-tracker:export', input),
  startMapTrackerSession: () => ipcRenderer.invoke('map-tracker:start-session'),
  refreshMapTrackerPrices: (payload) => ipcRenderer.invoke('map-tracker:refresh-prices', payload),
  listMapTrackerLeagues: () => ipcRenderer.invoke('map-tracker:list-leagues'),
  setMapTrackerOverride: (payload) => ipcRenderer.invoke('map-tracker:set-override', payload),
  setMapTrackerExcluded: (payload) => ipcRenderer.invoke('map-tracker:set-excluded', payload),
  addMapTrackerManualLoot: (runId, entry) => ipcRenderer.invoke('map-tracker:manual-loot-add', runId, entry),
  removeMapTrackerManualLoot: (runId, entryId) => ipcRenderer.invoke('map-tracker:manual-loot-remove', runId, entryId),
  controlMapTrackerOverlay: (action) => ipcRenderer.invoke('map-tracker:overlay', action),
  moveMapTrackerOverlay: (point) => ipcRenderer.send('map-tracker:overlay-move', point),
  setMapTrackerSummaryVisible: (visible) => ipcRenderer.send('map-tracker:summary-visible', Boolean(visible)),
  onMapTrackerSnapshot: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('map-tracker:snapshot', listener)
    return () => ipcRenderer.removeListener('map-tracker:snapshot', listener)
  },
  onPriceCheckSettingsChanged: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('price-check-settings-changed', listener)
    return () => ipcRenderer.removeListener('price-check-settings-changed', listener)
  },
  onPriceCheckCatalogUpdated: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('price-check-catalog-updated', listener)
    return () => ipcRenderer.removeListener('price-check-catalog-updated', listener)
  },
  onPriceCheckHabitsChanged: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('price-check-habits-changed', listener)
    return () => ipcRenderer.removeListener('price-check-habits-changed', listener)
  },
  onPriceCheckHotkeyResult: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('price-check-hotkey-result', listener)
    return () => ipcRenderer.removeListener('price-check-hotkey-result', listener)
  },
  // 战斗辅助
  startPotionAssist: (payload) => ipcRenderer.invoke('combat-start-potion', payload),
  stopPotionAssist: () => ipcRenderer.invoke('combat-stop-potion'),
  getPotionAssistStatus: () => ipcRenderer.invoke('combat-get-potion-status'),
  updatePotionAssistConfig: (config) => ipcRenderer.invoke('combat-update-potion-config', config),
  startLoopAssist: (payload) => ipcRenderer.invoke('combat-start-loop', payload),
  stopLoopAssist: () => ipcRenderer.invoke('combat-stop-loop'),
  getLoopAssistStatus: () => ipcRenderer.invoke('combat-get-loop-status'),
  updateLoopAssistConfig: (config) => ipcRenderer.invoke('combat-update-loop-config', config),
  sampleCombatPixel: (payload) => ipcRenderer.invoke('combat-sample-pixel', payload),
  executePortalAssist: (payload) => ipcRenderer.invoke('combat-execute-portal', payload),
  stopPortalAssist: () => ipcRenderer.invoke('combat-stop-portal'),
  startMechanicRoller: (payload) => ipcRenderer.invoke('combat-mechanic-roll-start', payload),
  stopMechanicRoller: () => ipcRenderer.invoke('combat-mechanic-roll-stop'),
  getMechanicRollerStatus: () => ipcRenderer.invoke('combat-mechanic-roll-status'),
  prewarmMechanicRoller: (options) => ipcRenderer.invoke('combat-prewarm-mechanic-roller', options),
  shutdownMechanicRoller: () => ipcRenderer.invoke('combat-mechanic-roll-shutdown'),
  onMechanicRollerStatus: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('combat-mechanic-roll-status', listener)
    return () => ipcRenderer.removeListener('combat-mechanic-roll-status', listener)
  },
  onMechanicRollerFeedbackUpdated: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('combat-mechanic-feedback-updated', listener)
    return () => ipcRenderer.removeListener('combat-mechanic-feedback-updated', listener)
  },
  notifyMechanicRollerFeedbackReady: () => ipcRenderer.invoke('combat-mechanic-feedback-ready'),
  notifyMechanicRollerFeedbackFrame: (id, appliedAt, frameAt) => ipcRenderer.invoke('combat-mechanic-feedback-frame', id, appliedAt, frameAt),
  syncMechanicRollerRuntime: (payload) => ipcRenderer.invoke('combat-mechanic-roll-sync-runtime', payload),
  onCombatStatus: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('combat-status', listener)
    return () => ipcRenderer.removeListener('combat-status', listener)
  },
  openStoryOverlay: (snapshot, options) => ipcRenderer.invoke('open-story-overlay', snapshot, options),
  closeStoryOverlay: () => ipcRenderer.invoke('close-story-overlay'),
  updateStoryOverlay: (snapshot) => ipcRenderer.invoke('update-story-overlay', snapshot),
  getStoryOverlayState: () => ipcRenderer.invoke('get-story-overlay-state'),
  getStoryOverlayDividerRatio: () => ipcRenderer.invoke('get-story-overlay-divider-ratio'),
  resizeStoryOverlay: (size) => ipcRenderer.invoke('resize-story-overlay', size),
  setStoryOverlayOpacity: (opacity) => ipcRenderer.invoke('set-story-overlay-opacity', opacity),
  updateStoryOverlayLayout: (layout) => ipcRenderer.invoke('update-story-overlay-layout', layout),
  syncStoryOverlayInteractiveRects: (rects) => ipcRenderer.send('story-overlay-interactive-rects', rects),
  toggleStoryOverlaySkillPurchased: (payload) => ipcRenderer.send('story-overlay-toggle-skill-purchased', payload),
  toggleStoryOverlayCurrentStepOnly: (enabled) => ipcRenderer.send('story-overlay-toggle-current-step-only', Boolean(enabled)),
  moveStoryOverlay: (drag) => ipcRenderer.send('story-overlay-move', drag),
  moveStoryOverlayDivider: (drag) => ipcRenderer.send('story-overlay-divider-drag', drag),
  onStoryOverlayState: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('story-overlay-state', listener)
    return () => ipcRenderer.removeListener('story-overlay-state', listener)
  },
  onStoryOverlayDividerRatio: (callback) => {
    const listener = (_event, ratio) => callback(ratio)
    ipcRenderer.on('story-overlay-divider-ratio', listener)
    return () => ipcRenderer.removeListener('story-overlay-divider-ratio', listener)
  },
  onStoryOverlaySkillPurchasedToggled: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('story-overlay-skill-purchased-toggled', listener)
    return () => ipcRenderer.removeListener('story-overlay-skill-purchased-toggled', listener)
  },
  onStoryOverlayCurrentStepOnlyToggled: (callback) => {
    const listener = (_event, enabled) => callback(Boolean(enabled))
    ipcRenderer.on('story-overlay-current-step-only-toggled', listener)
    return () => ipcRenderer.removeListener('story-overlay-current-step-only-toggled', listener)
  },
  // 异界天赋盘可计价变体实时行情（只读复用当前服价格库）
  atlasTree: {
    getVariantMarketPrices: (options) => ipcRenderer.invoke('atlas-tree:get-variant-market-prices', options),
    onVariantMarketUpdated: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('atlas-tree:variant-market-updated', listener)
      return () => ipcRenderer.removeListener('atlas-tree:variant-market-updated', listener)
    }
  },
  // 赛季挑战双服官网进度自动同步与全场景按需市集查价
  challenges: {
    sync: (options) => ipcRenderer.invoke('challenges:sync', options),
    getMarketL1: (options) => ipcRenderer.invoke('challenges:market-l1', options),
    queryMarket: (options) => ipcRenderer.invoke('challenges:market-query', options),
    cancelMarketQuery: (queryKey) => ipcRenderer.invoke('challenges:market-cancel', queryKey),
    openTradeUrl: (url) => ipcRenderer.invoke('challenges:open-trade-url', url),
    teleportToHideout: (payload) => ipcRenderer.invoke('challenges:teleport-hideout', payload),
    scanAtlasPassives: () => ipcRenderer.invoke('challenges:scan-atlas-passives'),
    refreshAtlasPassives: () => ipcRenderer.invoke('challenges:refresh-atlas-passives'),
    getAtlasPassivesCache: () => ipcRenderer.invoke('challenges:get-atlas-passives-cache'),
    loadState: () => ipcRenderer.invoke('challenges:load-state'),
    saveState: (state) => ipcRenderer.invoke('challenges:save-state', state),
    onMarketProgress: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('challenges:market-progress', listener)
      return () => ipcRenderer.removeListener('challenges:market-progress', listener)
    },
    onAtlasPassivesUpdated: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('challenges:atlas-passives-updated', listener)
      return () => ipcRenderer.removeListener('challenges:atlas-passives-updated', listener)
    },
    onAtlasPassivesAwarded: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('challenges:atlas-passives-awarded', listener)
      return () => ipcRenderer.removeListener('challenges:atlas-passives-awarded', listener)
    }
  },
  // 异界天赋盘纯只读迷你悬浮参考窗
  atlasTreeOverlay: {
    open: (snapshot, options) => ipcRenderer.invoke('atlas-tree-overlay:open', snapshot, options),
    close: () => ipcRenderer.invoke('atlas-tree-overlay:close'),
    update: (snapshot) => ipcRenderer.invoke('atlas-tree-overlay:update', snapshot),
    getState: () => ipcRenderer.invoke('atlas-tree-overlay:get-state'),
    setOpacity: (opacity) => ipcRenderer.invoke('atlas-tree-overlay:set-opacity', opacity),
    setClickThrough: (enabled) => ipcRenderer.invoke('atlas-tree-overlay:set-click-through', Boolean(enabled)),
    move: (drag) => ipcRenderer.send('atlas-tree-overlay:move', drag),
    onState: (callback) => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('atlas-tree-overlay:state', listener)
      return () => ipcRenderer.removeListener('atlas-tree-overlay:state', listener)
    },
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status)
      ipcRenderer.on('atlas-tree-overlay:status', listener)
      return () => ipcRenderer.removeListener('atlas-tree-overlay:status', listener)
    }
  },
  // 系统默认浏览器安全打开外部链接（主进程严格校验仅放行 http/https）
  openExternal: (url) => ipcRenderer.invoke('system-open-external', url),
  // POE1 做装规划器
  getCraftingStatus: () => ipcRenderer.invoke('crafting-get-status'),
  listCraftingCategories: () => ipcRenderer.invoke('crafting-list-categories'),
  searchCraftingBases: (input) => ipcRenderer.invoke('crafting-search-bases', input),
  searchCraftingModifiers: (input) => ipcRenderer.invoke('crafting-search-modifiers', input),
  searchCraftingModifierCatalog: (input) => ipcRenderer.invoke('crafting-search-modifier-catalog', input),
  searchCraftingAffixSuggestions: (input) => ipcRenderer.invoke('crafting-search-affix-suggestions', input),
  searchCraftingAffixAliases: (input) => ipcRenderer.invoke('crafting-search-affix-aliases', input),
  searchCraftingEldritchImplicitSuggestions: (input) => ipcRenderer.invoke('crafting-search-eldritch-implicit-suggestions', input),
  resolveCraftingCrossServerConditions: (input) => ipcRenderer.invoke('crafting-resolve-cross-server-conditions', input),
  createManualCraftingSession: (input) => ipcRenderer.invoke('crafting-create-manual-session', input),
  applyManualCraftingCurrency: (session, actionId) => ipcRenderer.invoke('crafting-apply-manual-currency', session, actionId),
  listManualCraftingEssences: (session) => ipcRenderer.invoke('crafting-list-manual-essences', session),
  applyManualCraftingEssence: (session, essenceId) => ipcRenderer.invoke('crafting-apply-manual-essence', session, essenceId),
  listManualCraftingBenchCrafts: (session) => ipcRenderer.invoke('crafting-list-manual-bench-crafts', session),
  applyManualCraftingBenchCraft: (session, benchCraftId) => ipcRenderer.invoke('crafting-apply-manual-bench-craft', session, benchCraftId),
  listManualCraftingFossils: (session) => ipcRenderer.invoke('crafting-list-manual-fossils', session),
  applyManualCraftingFossils: (session, input) => ipcRenderer.invoke('crafting-apply-manual-fossils', session, input),
  listManualCraftingHarvestCrafts: (session) => ipcRenderer.invoke('crafting-list-manual-harvest-crafts', session),
  applyManualCraftingHarvestCraft: (session, craftId) => ipcRenderer.invoke('crafting-apply-manual-harvest-craft', session, craftId),
  listManualCraftingEldritchCrafts: (session) => ipcRenderer.invoke('crafting-list-manual-eldritch-crafts', session),
  applyManualCraftingEldritchCraft: (session, actionId) => ipcRenderer.invoke('crafting-apply-manual-eldritch-craft', session, actionId),
  listManualCraftingInfluenceCrafts: (session) => ipcRenderer.invoke('crafting-list-manual-influence-crafts', session),
  listAwakenerDonorCandidates: (session, input) => ipcRenderer.invoke('crafting-list-awakener-donor-candidates', session, input),
  configureAwakenerDonor: (session, input) => ipcRenderer.invoke('crafting-configure-awakener-donor', session, input),
  clearAwakenerDonor: (session) => ipcRenderer.invoke('crafting-clear-awakener-donor', session),
  applyManualCraftingInfluenceCraft: (session, actionId) => ipcRenderer.invoke('crafting-apply-manual-influence-craft', session, actionId),
  listManualCraftingVeiledCrafts: (session) => ipcRenderer.invoke('crafting-list-manual-veiled-crafts', session),
  applyManualCraftingVeiledCraft: (session, actionId) => ipcRenderer.invoke('crafting-apply-manual-veiled-craft', session, actionId),
  selectManualCraftingVeiledOption: (session, modifierId, tierId) => ipcRenderer.invoke('crafting-select-manual-veiled-option', session, modifierId, tierId),
  listManualCraftingBeastcrafts: (session, input) => ipcRenderer.invoke('crafting-list-manual-beastcrafts', session, input),
  applyManualCraftingBeastcraft: (session, recipeId, input) => ipcRenderer.invoke('crafting-apply-manual-beastcraft', session, recipeId, input),
  selectManualCraftingSplitResult: (session, itemId) => ipcRenderer.invoke('crafting-select-manual-split-result', session, itemId),
  previewManualCraftingCurrency: (session, actionId) => ipcRenderer.invoke('crafting-preview-manual-currency', session, actionId),
  undoManualCraftingAction: (session) => ipcRenderer.invoke('crafting-undo-manual-action', session),
  redoManualCraftingAction: (session) => ipcRenderer.invoke('crafting-redo-manual-action', session),
  resetManualCraftingSession: (session) => ipcRenderer.invoke('crafting-reset-manual-session', session),
  createManualCraftingSessionV2: (input) => ipcRenderer.invoke('crafting-create-manual-session-v2', input),
  importCraftingClipboardSession: (rawText, options) => ipcRenderer.invoke('crafting-import-clipboard-session', rawText, options),
  exportManualCraftingSessionText: (sessionId, options) => ipcRenderer.invoke('crafting-export-manual-session-text', sessionId, options),
  disposeManualCraftingSession: (sessionId) => ipcRenderer.invoke('crafting-dispose-manual-session', sessionId),
  getManualCraftingTabCatalog: (sessionId, tab, params) => ipcRenderer.invoke('crafting-get-manual-tab-catalog', sessionId, tab, params),
  applyManualCraftingAction: (sessionId, input) => ipcRenderer.invoke('crafting-apply-manual-action', sessionId, input),
  previewManualCraftingAction: (sessionId, input) => ipcRenderer.invoke('crafting-preview-manual-action', sessionId, input),
  applyManualCraftingEdit: (sessionId, editOp, options) => ipcRenderer.invoke('crafting-apply-manual-edit', sessionId, editOp, options),
  undoManualCraftingActionV2: (sessionId, options) => ipcRenderer.invoke('crafting-undo-manual-action-v2', sessionId, options),
  redoManualCraftingActionV2: (sessionId, options) => ipcRenderer.invoke('crafting-redo-manual-action-v2', sessionId, options),
  resetManualCraftingSessionV2: (sessionId, options) => ipcRenderer.invoke('crafting-reset-manual-session-v2', sessionId, options),
  saveManualCraftingSnapshot: (sessionId, name, options) => ipcRenderer.invoke('crafting-save-manual-snapshot', sessionId, name, options),
  restoreManualCraftingSnapshot: (sessionId, snapshotId, options) => ipcRenderer.invoke('crafting-restore-manual-snapshot', sessionId, snapshotId, options),
  deleteManualCraftingSnapshot: (sessionId, snapshotId, options) => ipcRenderer.invoke('crafting-delete-manual-snapshot', sessionId, snapshotId, options),
  listAwakenerDonorCandidatesV2: (sessionId, input) => ipcRenderer.invoke('crafting-list-awakener-donor-candidates-v2', sessionId, input),
  updateCraftingData: () => ipcRenderer.invoke('crafting-update-data'),
  cancelCraftingUpdate: () => ipcRenderer.invoke('crafting-cancel-update'),
  getCraftingPrices: () => ipcRenderer.invoke('crafting-get-prices'),
  refreshCraftingPrices: (force) => ipcRenderer.invoke('crafting-refresh-prices', force),
  setCraftingPriceOverride: (resourceId, value) => ipcRenderer.invoke('crafting-set-price-override', resourceId, value),
  removeCraftingPriceOverride: (resourceId) => ipcRenderer.invoke('crafting-remove-price-override', resourceId),
  parseCraftingOptimizerTarget: (rawText) => ipcRenderer.invoke('crafting-parse-optimizer-target', rawText),
  quoteCraftingOptimizerMarket: (request) => ipcRenderer.invoke('crafting-quote-optimizer-market', request),
  startCraftingPlan: (request, options) => ipcRenderer.invoke('crafting-start-plan', request, options),
  cancelCraftingPlan: (taskId) => ipcRenderer.invoke('crafting-cancel-plan', taskId),
  onCraftingUpdateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('crafting-update-progress', listener)
    return () => ipcRenderer.removeListener('crafting-update-progress', listener)
  },
  onCraftingPlanEvent: (callback) => {
    const listener = (_event, message) => callback(message)
    ipcRenderer.on('crafting-plan-event', listener)
    return () => ipcRenderer.removeListener('crafting-plan-event', listener)
  }
})
