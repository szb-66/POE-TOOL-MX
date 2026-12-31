export const SERVER_IDS = Object.freeze(['cn', 'international'])

export function requireServerId(value = 'cn') {
  if (!SERVER_IDS.includes(value)) throw new Error('无效的服务器模式')
  return value
}

const definitions = {
  cn: { id: 'cn', label: '国服', language: 'zh-CN', origin: 'https://poe.game.qq.com', partition: 'persist:poe-cn-auth', provider: 'poe-cn', windowTitles: Object.freeze(['流放之路', 'Path of Exile', '流亡黯道']) },
  international: { id: 'international', label: '国际服', language: 'en', origin: 'https://www.pathofexile.com', partition: 'persist:poe-international-auth', provider: 'poe-international', windowTitles: Object.freeze(['Path of Exile', '流亡黯道']) }
}
export const SERVERS = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([id, value]) => [id, Object.freeze(value)])))
export const getServer = (id = 'cn') => SERVERS[requireServerId(id)]

export const SERVER_FEATURES = Object.freeze({
  account: '账号与赛季', 'price-check': '官方挂单查价', recipe: '仓库配方', 'pob-export': '角色导出',
  items: '物品制作', map: '地图制作', bag: '背包仓库', combat: '刷图辅助', story: '剧情辅助',
  regex: '搜索正则', 'craft-planner': '做装模拟', sanctum: '圣所', faustus: '浮士德市集',
  'map-tracker': '地图追踪', 'stash-pickup': '仓库取件', junfeng: '君锋镇',
  'stash-valuation': '仓库资产', 'valuable-bases': '高价底材', challenges: '赛季挑战'
})

export const INTERNATIONAL_AUTOMATION_FEATURES = Object.freeze(['items', 'map', 'bag', 'stash-pickup', 'junfeng', 'combat', 'story', 'price-check', 'recipe', 'map-tracker', 'sanctum', 'faustus'])

// 保留旧开发参数兼容；正式能力不再由验收参数决定。
export function internationalVerificationFeatures(args = [], { isPackaged = true } = {}) {
  if (isPackaged) return []
  const values = args.filter(arg => arg.startsWith('--verify-international-features='))
    .flatMap(arg => arg.slice('--verify-international-features='.length).split(','))
  if (values.some(id => !INTERNATIONAL_AUTOMATION_FEATURES.includes(id))) throw new Error('无效的国际服验收功能')
  return [...new Set(values)]
}

export function featureAvailability(serverId, feature) {
  requireServerId(serverId)
  if (!Object.hasOwn(SERVER_FEATURES, feature)) return { available: false, reason: '未知功能' }
  if (feature === 'stash-valuation') {
    return serverId === 'international'
      ? { available: true, gameInputAvailable: false, state: 'ready', reason: '支持读取国际服仓库并基于 poe.ninja 估价' }
      : { available: true, gameInputAvailable: false, state: 'verified', reason: '支持读取国服仓库并基于国服价格库估价' }
  }
  if (serverId === 'cn') return { available: true, gameInputAvailable: true, state: 'verified', reason: '' }
  const readOnlyReasons = {
    account: '支持独立网页登录和赛季选择',
    'pob-export': '支持读取官网角色并导出 PoB',
    regex: '支持英文原版与当前受管汉化的商店、地图及野兽正则',
    'craft-planner': '支持基于国际服 3.30.0 离线快照的做装模拟，兼容英文原版与受管汉化导入',
    'valuable-bases': '支持查看 poe.ninja 高价底材行情、改造词缀期望成本与本服官方市集核价',
    challenges: '支持 3.30 赛季挑战自动同步、手动勾选与跨成就合刷波次规划'
  }
  if (readOnlyReasons[feature]) return { available: true, gameInputAvailable: false, state: 'ready', reason: readOnlyReasons[feature] }
  if (INTERNATIONAL_AUTOMATION_FEATURES.includes(feature)) {
    return { available: true, gameInputAvailable: true, state: 'ready', reason: '已开放，完成离线适配与验证；未进行游戏内实测' }
  }
  return { available: false, gameInputAvailable: false, state: 'unsupported', reason: '此功能未在当前服务器开放' }
}

export function serverContext(id = 'cn', options = {}) {
  return { ...getServer(id), capabilities: Object.fromEntries(Object.keys(SERVER_FEATURES).map(key => [key, featureAvailability(id, key, options)])) }
}

// 显式列出的通用设置及战斗配置（含坐标）跨服共享，其余坐标、进程、DPI 和业务状态保持独立。
export const SHARED_SETTINGS_FIELDS = Object.freeze([
  'globalShortcuts', 'shortcutScopeEnabled', 'timingMode', 'operationDelayMs', 'operationTimingVersion', 'fixedTiming',
  'debugMode', 'updateMode', 'updateSource', 'updateChannel', 'updateAutoDownload', 'windowCloseBehavior', 'windowClosePromptSuppressed',
  'overlaySettings', 'overlayFontScale', 'overlayFontScaleOverrides', 'backgroundHistory', 'storyOverlayWidth', 'storyOverlayLayoutVersion', 'storyOverlayOpacity',
  'combatAssist'
])

// 五大模块（制作物品、地图制作、剧情、正则）及玩法洗词的预设库本体跨服共享；当前选中预设 ID、玩法运行态与剧情进度仍按服独立。
export const SHARED_PRESET_STORAGE_KEYS = Object.freeze([
  'itemPresets',
  'essencePresets',
  'harvestPresets',
  'mapPresets',
  'heistPresets',
  'storyGuide:v1',
  'vendorRegexPresets',
  'mapRegexPresets',
  'beastRegexPresets',
  'mapMechanicRoller:presets:v1'
])

const SHARED_PRESET_KEY_SET = new Set(SHARED_PRESET_STORAGE_KEYS)

export function serverStorageKey(key, serverId) {
  requireServerId(serverId)
  return serverId === 'cn'
    || SHARED_PRESET_KEY_SET.has(key)
    || /^(?:mainWindowTheme|themePreference|toolSiteDirectory|featureModules)/.test(key)
    ? key : `server:${serverId}:${key}`
}
