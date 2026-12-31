const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel, handler) {
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// 浮窗最小化 Preload：仅暴露浮窗展示、拖拽、启停与状态同步必需通道
ipcRenderer.on('stall:ping', (_event, id) => ipcRenderer.send('stall:pong', id))

contextBridge.exposeInMainWorld('electronAPI', {
  bagPainted: () => ipcRenderer.send('stall:paint'),
  serverContext: ipcRenderer.sendSync?.('server-mode:context'),
  reportRuntimeError: (payload) => ipcRenderer.invoke('telemetry:report-runtime-error', payload),

  // 制作 / 洗图浮窗
  generateAndExecuteScript: (config) => ipcRenderer.invoke('generate-and-execute-script', config),
  stopScript: () => ipcRenderer.invoke('stop-script'),
  getScriptStatus: () => ipcRenderer.invoke('get-script-status'),
  detectPythonPath: () => ipcRenderer.invoke('detect-python-path'),
  startFileWatcher: (config) => ipcRenderer.invoke('start-file-watcher', config),
  stopFileWatcher: () => ipcRenderer.invoke('stop-file-watcher'),
  getFilePaths: () => ipcRenderer.invoke('get-file-paths'),
  beginLoadingFeedback: (operationId) => ipcRenderer.invoke('loading-feedback:begin', operationId),
  finishLoadingFeedback: (token) => ipcRenderer.invoke('loading-feedback:finish', token),
  getBatchCraftingRecovery: () => ipcRenderer.invoke('crafting-batch-recovery-get'),
  clearBatchCraftingRecovery: () => ipcRenderer.invoke('crafting-batch-recovery-clear'),
  returnToBatchCraftingScan: () => ipcRenderer.invoke('crafting-batch-return-to-scan'),
  openConfigurationGuideFromOverlay: (request) => ipcRenderer.invoke('configuration-guide:open-from-overlay', request),
  closeOverlayWindow: () => ipcRenderer.invoke('close-overlay-window'),
  armOverlayOutsideClickClose: () => ipcRenderer.invoke('arm-overlay-outside-click-close'),
  disarmOverlayOutsideClickClose: () => ipcRenderer.invoke('disarm-overlay-outside-click-close'),
  openOverlayMainRoute: (target) => ipcRenderer.invoke(
    'window-overlay-open-main-route',
    typeof target === 'string' ? target : (target && typeof target === 'object' ? { ...target } : '')
  ),
  setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send('set-ignore-mouse-events', ignore, options),
  syncCraftingOverlayInteractiveState: (state) => ipcRenderer.send('crafting-overlay-interactive-state', state),
  moveCraftingOverlay: (drag) => ipcRenderer.send('crafting-overlay-move', drag),
  onUpdateOverlay: (callback) => subscribe('update-overlay', (_event, data) => callback(data)),
  onUpdateOverlaySettings: (callback) => subscribe('update-overlay-settings', (_event, settings) => callback(settings)),
  getOverlayFontScale: () => ipcRenderer.invoke('overlay-font-scale:get'),
  updateOverlayFontScale: (payload) => ipcRenderer.invoke('overlay-font-scale:update', payload),
  onOverlayFontScaleChanged: (callback) => subscribe('overlay-font-scale:changed', (_event, config) => callback(config)),
  onScriptStopped: (callback) => subscribe('script-stopped', (_event, data) => callback(data)),
  onPythonScriptOutput: (callback) => subscribe('python-script-output', (_event, data) => callback(data)),

  // 识别反馈顶部浮窗（浮士德改价等，与 preload.cjs 严格对称）
  onRecognitionFeedbackUpdated: (callback) => subscribe('recognition-feedback-updated', (_event, data) => callback(data)),

  // 调试覆盖层
  onUpdateDebugOverlay: (callback) => subscribe('update-debug-overlay', (_event, data) => callback(data)),

  // 背包自动入库浮窗
  startBagStash: input => ipcRenderer.invoke('start-bag-stash', { input, click: Date.now() }),
  stopBagStash: () => ipcRenderer.invoke('stop-bag-stash'),
  getBagStashOverlayState: () => ipcRenderer.invoke('get-bag-stash-overlay-state'),
  onBagStashOverlayState: (callback) => subscribe('bag-stash-overlay-state', (_event, data) => callback(data)),
  onBagStashOverlayHover: (callback) => subscribe('bag-stash-overlay-hover', (_event, active) => callback(Boolean(active))),
  moveBagStashOverlay: (drag) => ipcRenderer.send('bag-stash-overlay-move', drag),
  resizeBagStashOverlay: (size) => ipcRenderer.send('bag-stash-overlay-resize', size),
  syncBagStashOverlayInteractiveRects: (rects) => ipcRenderer.send('bag-stash-overlay-interactive-rects', rects),

  // 剧情覆盖层
  getStoryOverlayState: () => ipcRenderer.invoke('get-story-overlay-state'),
  getStoryOverlayDividerRatio: () => ipcRenderer.invoke('get-story-overlay-divider-ratio'),
  resizeStoryOverlay: (size) => ipcRenderer.invoke('resize-story-overlay', size),
  updateStoryOverlayLayout: (layout) => ipcRenderer.invoke('update-story-overlay-layout', layout),
  syncStoryOverlayInteractiveRects: (rects) => ipcRenderer.send('story-overlay-interactive-rects', rects),
  toggleStoryOverlaySkillPurchased: (payload) => ipcRenderer.send('story-overlay-toggle-skill-purchased', payload),
  toggleStoryOverlayCurrentStepOnly: (enabled) => ipcRenderer.send('story-overlay-toggle-current-step-only', Boolean(enabled)),
  moveStoryOverlay: (drag) => ipcRenderer.send('story-overlay-move', drag),
  moveStoryOverlayDivider: (drag) => ipcRenderer.send('story-overlay-divider-drag', drag),
  onStoryOverlayState: (callback) => subscribe('story-overlay-state', (_event, snapshot) => callback(snapshot)),
  onStoryOverlayDividerRatio: (callback) => subscribe('story-overlay-divider-ratio', (_event, ratio) => callback(ratio)),

  // 混沌配方 / 仓库取件 / 君锋镇控制与高亮浮窗
  getChaosRecipeOverlayState: () => ipcRenderer.invoke('chaos-recipe-overlay-state'),
  onChaosRecipeOverlayState: (callback) => subscribe('chaos-recipe-overlay-state', (_event, data) => callback(data)),
  getChaosRecipeControlState: () => ipcRenderer.invoke('chaos-recipe-control-state'),
  onChaosRecipeControlState: (callback) => subscribe('chaos-recipe-control-state', (_event, data) => callback(data)),
  onChaosRecipeControlHover: (callback) => subscribe('chaos-recipe-control-hover', (_event, active) => callback(Boolean(active))),
  refreshChaosRecipeFromControl: () => ipcRenderer.invoke('chaos-recipe-control-refresh'),
  selectChaosRecipeFromControl: (recipeId) => ipcRenderer.invoke('chaos-recipe-control-select-recipe', recipeId),
  previewChaosRecipeFromControl: () => ipcRenderer.invoke('chaos-recipe-control-preview'),
  runChaosRecipeControlAction: () => ipcRenderer.invoke('chaos-recipe-control-action'),
  moveChaosRecipeControl: (drag) => ipcRenderer.send('chaos-recipe-control-move', drag),
  resizeChaosRecipeControl: (size) => ipcRenderer.send('chaos-recipe-control-resize', size),
  syncChaosRecipeControlInteractiveRects: (rects) => ipcRenderer.send('chaos-recipe-control-interactive-rects', rects),
  startStashPickup: () => ipcRenderer.invoke('stash-pickup-start'),
  stopStashPickup: () => ipcRenderer.invoke('stash-pickup-stop'),
  startJunfeng: () => ipcRenderer.invoke('junfeng-start'),
  stopJunfeng: () => ipcRenderer.invoke('junfeng-stop'),

  // 魔物园自动取件悬浮按钮
  startBestiary: (options) => ipcRenderer.invoke('bestiary-start', options),
  stopBestiary: () => ipcRenderer.invoke('bestiary-stop'),
  getBestiaryOverlayState: () => ipcRenderer.invoke('bestiary-overlay-state'),
  onBestiaryOverlayState: (callback) => subscribe('bestiary-overlay-state', (_event, data) => callback(data)),
  onBestiaryOverlayHover: (callback) => subscribe('bestiary-overlay-hover', (_event, active) => callback(Boolean(active))),
  moveBestiaryOverlay: (drag) => ipcRenderer.send('bestiary-overlay-move', drag),
  resizeBestiaryOverlay: (size) => ipcRenderer.send('bestiary-overlay-resize', size),
  syncBestiaryOverlayInteractiveRects: (rects) => ipcRenderer.send('bestiary-overlay-interactive-rects', rects),

  // 浮士德批量改价悬浮按钮
  startFaustusOverlay: () => ipcRenderer.invoke('faustus-overlay-start'),
  stopFaustusOverlay: () => ipcRenderer.invoke('faustus-overlay-stop'),
  startFaustusBatchListScanOverlay: () => ipcRenderer.invoke('faustus-overlay-batch-list-scan'),
  getFaustusOverlayState: () => ipcRenderer.invoke('faustus-overlay-state'),
  onFaustusOverlayState: (callback) => subscribe('faustus-overlay-state', (_event, data) => callback(data)),
  onFaustusOverlayHover: (callback) => subscribe('faustus-overlay-hover', (_event, active) => callback(Boolean(active))),
  moveFaustusOverlay: (drag) => ipcRenderer.send('faustus-overlay-move', drag),
  resizeFaustusOverlay: (size) => ipcRenderer.send('faustus-overlay-resize', size),
  syncFaustusOverlayInteractiveRects: (rects) => ipcRenderer.send('faustus-overlay-interactive-rects', rects),

  // 异界天赋盘纯只读迷你悬浮参考窗（与 preload.cjs 严格对称）
  atlasTreeOverlay: {
    open: (snapshot, options) => ipcRenderer.invoke('atlas-tree-overlay:open', snapshot, options),
    close: () => ipcRenderer.invoke('atlas-tree-overlay:close'),
    update: (snapshot) => ipcRenderer.invoke('atlas-tree-overlay:update', snapshot),
    getState: () => ipcRenderer.invoke('atlas-tree-overlay:get-state'),
    setOpacity: (opacity) => ipcRenderer.invoke('atlas-tree-overlay:set-opacity', opacity),
    setClickThrough: (enabled) => ipcRenderer.invoke('atlas-tree-overlay:set-click-through', Boolean(enabled)),
    move: (drag) => ipcRenderer.send('atlas-tree-overlay:move', drag),
    onState: (callback) => subscribe('atlas-tree-overlay:state', (_event, state) => callback(state)),
    onStatus: (callback) => subscribe('atlas-tree-overlay:status', (_event, status) => callback(status))
  }
})
