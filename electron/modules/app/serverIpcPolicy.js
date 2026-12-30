const COMMON = /^(?:server-mode:|window-|app-|application-update|update-|analysis-rules:|feedback:|telemetry:|config-transfer:|configuration-guide:|loading-feedback:|overlay-font-scale:|startup-|diagnostic|system[:\-]|get-system|detect-python|game-window|game-dpi|pob-launcher:|pob-advisor:|clipboard-write-text|automation-timing-update|automation-speed-profile-|interface-detection-(?:state|update-config)$)/
const ACCOUNT = /^(?:poe-account-|poe-cn-account-)/
const SHORTCUT_SETTINGS = /^(?:register-global-shortcut|unregister-global-shortcut|init-shortcuts-from-settings|shortcut-set-scope-enabled|shortcut-get-scope-state|shortcut-probe-availability|shortcut-show-game-feedback|begin-shortcut-capture|end-shortcut-capture)$/
const STOP = /(?:^emergency-stop-all$|^stop-|-(?:stop|close|cancel)(?:-|$)|^close-)/
const READ_ONLY_CHANNELS = new Set([
  'pob-export-list-characters', 'pob-export-build',
  'chaos-recipe-list-tabs', 'chaos-recipe-refresh', 'chaos-recipe-get-snapshot', 'chaos-recipe-automation-status',
  'price-check-status', 'price-check-catalog-retry', 'price-check-settings-update',
  'price-check-rerun', 'price-check-load-more', 'price-check-load-distribution', 'price-check-resolve-identity',
  'price-check-resolve-stat-candidate', 'price-check-open-official', 'price-check-travel-to-hideout', 'price-check-overlay-state', 'price-check-overlay-rendered', 'price-check-overlay-loading-ready', 'price-check-overlay-side-wing', 'price-check-side-wing-state', 'price-check-side-wing-metrics', 'price-check-side-wing-auto-expand', 'price-check-report-error', 'price-check-open-main-route', 'price-check-retry-capture',
  'crafting-get-status', 'crafting-list-categories', 'crafting-search-bases', 'crafting-search-modifiers',
  'crafting-search-modifier-catalog', 'crafting-search-affix-suggestions', 'crafting-search-affix-aliases',
  'crafting-search-eldritch-implicit-suggestions', 'crafting-resolve-cross-server-conditions',
  'get-file-paths', 'get-script-status', 'get-bag-stash-overlay-state',
  'combat-get-potion-status', 'combat-get-loop-status', 'combat-sample-pixel',
  'combat-update-potion-config', 'combat-update-loop-config',
  'combat-mechanic-roll-status', 'combat-mechanic-feedback-ready', 'combat-prewarm-mechanic-roller',
  'stash-pickup-status', 'junfeng-status', 'bestiary-status', 'bestiary-overlay-state', 'faustus-overlay-state', 'faustus-batch-list-status',
  'client-events-status', 'client-events-select-log', 'client-events-detect-log', 'get-story-overlay-state', 'get-story-overlay-divider-ratio',
  'pick-screen-coordinate', 'screen-picker-region', 'screen-picker-context', 'coordinate-picker-select',
  'screen-picker-region-select', 'coordinate-picker-cancel', 'capture-bag-template', 'capture-bag-templates-auto',
  'select-overlay-background', 'import-overlay-background', 'set-devtools-visible', 'get-devtools-visible', 'open-debug-overlay'
])

const SHORTCUT_FEATURES = Object.freeze({ itemStart: 'items', mapStart: 'map', portal: 'combat', mechanicRollStart: 'combat', storyPrevious: 'story', storyNext: 'story', storyTimerToggle: 'story', priceCheck: 'price-check' })
export function serverShortcutAllowed(context, key, switching = false) {
  if (key === 'end') return true
  if (switching) return false
  if (context.id === 'cn') return true
  return context.capabilities?.[SHORTCUT_FEATURES[key]]?.gameInputAvailable === true
}

function channelFeature(channel, args) {
  if (channel === 'generate-and-execute-script') return { items: 'items', map: 'map' }[args[0]?.mode]
  if (/^(?:start-bag-|bag-stash-overlay-|bag-speed-profile-)/.test(channel)) return 'bag'
  if (/^(?:batch-crafting-|crafting-batch-|crafting-overlay-)/.test(channel)) return 'items'
  if (/^stash-pickup-/.test(channel)) return 'stash-pickup'
  if (/^junfeng-/.test(channel)) return 'junfeng'
  if (/^bestiary-/.test(channel)) return 'bag'
  if (/^combat-/.test(channel)) return 'combat'
  if (/^price-check-/.test(channel)) return 'price-check'
  if (/^chaos-recipe-/.test(channel)) return 'recipe'
  if (/^(?:map-tracker:|client-events-)/.test(channel)) return 'map-tracker'
  if (/^sanctum[:\-]/.test(channel)) return 'sanctum'
  if (/^faustus[:\-]/.test(channel)) return 'faustus'
  if (channel.includes('story-overlay')) return 'story'
  return null
}

export function serverChannelFailure(context, channel, switching = false, args = []) {
  if (channel === 'telemetry:report-runtime-error') return null
  if (channel.startsWith('localization:')) {
    if (switching) return { code: 'SERVER_SWITCHING', message: '正在切换服务器，暂不接受汉化操作' }
    return context.id === 'international' ? null : { code: 'SERVER_FEATURE_UNAVAILABLE', message: '游戏汉化仅适用于国际服客户端' }
  }
  if (channel.startsWith('stash-valuation:')) {
    if (channel === 'stash-valuation:cancel-scan' || channel === 'stash-valuation:cancel-sell-comparison') return null
    if (switching) return { code: 'SERVER_SWITCHING', message: '正在切换服务器，暂不接受仓库资产操作' }
    if (channel === 'stash-valuation:fetch-sell-comparison') {
      return context.id === 'international' ? null : { code: 'SERVER_FEATURE_UNAVAILABLE', message: '双通货出售建议仅支持国际服' }
    }
    return context.capabilities?.['stash-valuation']?.available === true
      ? null
      : { code: 'SERVER_FEATURE_UNAVAILABLE', message: '仓库资产统计未在当前服务器开放' }
  }
  if (channel.startsWith('valuable-bases:') || channel.startsWith('boss-profit:') || channel.startsWith('beast-market:')) {
    if (channel === 'valuable-bases:cancel-batch-check' || channel === 'beast-market:cancel-batch-check') return null
    if (switching) return { code: 'SERVER_SWITCHING', message: '正在切换服务器，暂不接受行情收益操作' }
    return context.capabilities?.['valuable-bases']?.available === true
      ? null
      : { code: 'SERVER_FEATURE_UNAVAILABLE', message: '此功能未在当前服务器开放' }
  }
  if (channel.startsWith('challenges:')) {
    if (channel === 'challenges:market-cancel') return null
    if (switching) return { code: 'SERVER_SWITCHING', message: '正在切换服务器，暂不接受挑战同步操作' }
    return context.capabilities?.challenges?.available === true
      ? null
      : { code: 'SERVER_FEATURE_UNAVAILABLE', message: '此功能未在当前服务器开放' }
  }
  if (channel.startsWith('atlas-tree:') || channel.startsWith('atlas-tree-overlay:')) {
    return null
  }
  if (STOP.test(channel)) return null
  if (['sanctum:stop', 'sanctum:cancelCalibrationCollection', 'combat-mechanic-roll-shutdown'].includes(channel)) return null
  if (channel === 'combat-mechanic-roll-sync-runtime' && args[0]?.enabled === false) return null
  if (['sanctum:setEnabled', 'sanctum:setModuleEnabled'].includes(channel) && args[0] === false) return null
  if (channel === 'map-tracker:overlay' && args[0] === 'hide') return null
  if (channel === 'map-tracker:settings' && args[0]?.enabled === false && Object.keys(args[0]).every(key => ['enabled', 'paused'].includes(key))) return null
  if (channel === 'client-events-settings-update' && args[0]?.enabled === false && Object.keys(args[0]).every(key => key === 'enabled')) return null
  if (channel === 'shortcut-triggered' && args[0] === 'end') return null
  if (['chaos-recipe-runtime-update', 'price-check-runtime-update', 'stash-pickup-runtime-update', 'junfeng-runtime-update', 'bestiary-runtime-update', 'faustus-runtime-update'].includes(channel) && args[0]?.enabled === false) return null
  if (switching && !channel.startsWith('server-mode:')) return { code: 'SERVER_SWITCHING', message: '正在切换服务器，暂不接受新任务' }
  if (channel === 'generate-and-execute-script' && args[0]?.mode === 'map') {
    const mapCfg = args[0]?.generationConfig?.mapConfig || args[0]?.preset?.map
    if ([mapCfg?.targetKind, mapCfg?.activeKind, args[0]?.preset?.map?.targetKind, args[0]?.preset?.map?.activeKind].includes('chart')) {
      return { code: 'SERVER_FEATURE_UNAVAILABLE', message: 'S30 海图制作已下线，请选择异界地图或契约蓝图' }
    }
  }
  if (context.id === 'cn' || COMMON.test(channel) || ACCOUNT.test(channel) || SHORTCUT_SETTINGS.test(channel)) return null
  if (READ_ONLY_CHANNELS.has(channel)) return null
  if (channel.startsWith('crafting-') && !/^(?:crafting-batch-|crafting-overlay-)/.test(channel)) {
    if (context.capabilities?.['craft-planner']?.available === true) return null
    return { code: 'SERVER_FEATURE_UNAVAILABLE', message: context.capabilities?.['craft-planner']?.reason || '此功能未在当前服务器开放' }
  }
  if (channel === 'shortcut-triggered' && serverShortcutAllowed(context, args[0], switching)) return null
  const feature = channelFeature(channel, args)
  if (feature && context.capabilities?.[feature]?.gameInputAvailable === true) return null
  const active = id => context.capabilities?.[id]?.gameInputAvailable === true
  if (['arm-overlay-outside-click-close', 'disarm-overlay-outside-click-close'].includes(channel) && (active('items') || active('map'))) return null
  if (['stash-tabs-pick-root-region', 'stash-tabs-preview'].includes(channel) && ['items', 'map', 'bag', 'stash-pickup'].some(active)) return null
  return { code: 'SERVER_FEATURE_UNAVAILABLE', message: feature
    ? '此操作未在当前服务器开放'
    : '此功能未在国际服开放' }
}

// 在注册业务 IPC 之前统一安装门禁，涵盖主页面、浮窗和直接 IPC 调用。
export function installServerIpcPolicy(ipcMain, controller) {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, (event, ...args) => {
    const error = serverChannelFailure(controller.context, channel, controller.switching, args)
    return error ? { success: false, error } : listener(event, ...args)
  })
  const on = ipcMain.on.bind(ipcMain)
  ipcMain.on = (channel, listener) => on(channel, (event, ...args) => {
    if (!serverChannelFailure(controller.context, channel, controller.switching, args)) return listener(event, ...args)
  })
}
