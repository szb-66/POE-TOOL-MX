export const FEATURE_MODULE_STORAGE_KEY = 'featureModules:v1'
export const FEATURE_MODULE_STORAGE_VERSION = 1
export const GLOBAL_SHORTCUT_KEYS = Object.freeze(['end'])

export const FEATURE_GROUPS = Object.freeze([
  Object.freeze({ id: 'farming', label: '刷图伴随' }),
  Object.freeze({ id: 'crafting', label: '装备打造' }),
  Object.freeze({ id: 'trade', label: '市集与玩法' }),
  Object.freeze({ id: 'utility', label: '工具与攻略' })
])

const feature = (definition) => Object.freeze({
  shortcutKeys: Object.freeze([]),
  relatedRoutes: Object.freeze([]),
  developmentOnly: false,
  navigation: true,
  group: 'utility',
  tagline: '',
  keywords: Object.freeze([]),
  ...definition
})

export const FEATURE_CATALOG = Object.freeze([
  feature({
    id: 'items',
    label: '制作',
    route: '/items',
    icon: 'Box',
    group: 'crafting',
    tagline: '自动洗词缀、精华与庄园做装',
    keywords: Object.freeze(['zhizuo', 'zz', '做装', '洗装备', '改造', '精华', '庄园', 'craft']),
    shortcutKeys: Object.freeze(['itemStart']),
    relatedRoutes: Object.freeze(['/items'])
  }),
  feature({
    id: 'bag',
    label: '存取',
    route: '/bag',
    icon: 'SuitcaseLine',
    group: 'farming',
    tagline: '一键极速存仓与仓库取件',
    keywords: Object.freeze(['cunqu', 'cq', '背包', '入库', '存仓', '取件', 'bag', 'stash']),
    relatedRoutes: Object.freeze(['/bag'])
  }),
  feature({
    id: 'map',
    label: '地图',
    route: '/map',
    icon: 'MapLocation',
    group: 'crafting',
    tagline: '自动洗图与危险词缀安全过滤',
    keywords: Object.freeze(['ditu', 'dt', '洗图', '地图', 'roll', 'map']),
    shortcutKeys: Object.freeze(['mapStart']),
    relatedRoutes: Object.freeze(['/map'])
  }),
  feature({
    id: 'map-tracker',
    label: '地图跟踪',
    route: null,
    icon: 'MapLocation',
    group: 'farming',
    tagline: '自动记录刷图耗时与效率统计',
    keywords: Object.freeze(['ditugenzong', 'dtgz', '刷图计时', '刷图统计', '地图跟踪', 'tracker']),
    navigation: false,
    shortcutKeys: Object.freeze([]),
    relatedRoutes: Object.freeze([])
  }),
  feature({
    id: 'combat',
    label: '刷图',
    route: '/combat',
    icon: 'FirstAidKit',
    group: 'farming',
    tagline: '自动喝药、一键回城与地图玩法自动洗词',
    keywords: Object.freeze(['shuatu', 'st', '刷图', 'zhandou', 'zd', '喝药', '药剂', '回城', '战斗', '玩法洗词', '洗词', '保险箱', '花园根须', 'combat', 'flask']),
    shortcutKeys: Object.freeze(['portal', 'mechanicRollStart', 'mechanicRollProbe']),
    relatedRoutes: Object.freeze(['/combat'])
  }),
  feature({
    id: 'story',
    label: '剧情',
    route: '/story',
    icon: 'Notebook',
    group: 'utility',
    tagline: '开荒章节路线、技能与计时浮窗',
    keywords: Object.freeze(['juqing', 'jq', '开荒', '章节', '剧情', 'story']),
    shortcutKeys: Object.freeze(['storyPrevious', 'storyNext', 'storyTimerToggle']),
    relatedRoutes: Object.freeze(['/story'])
  }),
  feature({
    id: 'regex',
    label: '正则',
    route: '/regex',
    icon: 'Operation',
    group: 'crafting',
    tagline: '商城、地图与野兽搜索正则生成',
    keywords: Object.freeze(['zhengze', 'zz', '正则', '搜索', '商城', '野兽', 'regex']),
    relatedRoutes: Object.freeze(['/regex'])
  }),
  feature({
    id: 'recipe',
    label: '配方',
    route: '/recipe',
    icon: 'ShoppingBag',
    group: 'trade',
    tagline: '混沌配方与仓库自动配装搬砖',
    keywords: Object.freeze(['peifang', 'pf', '混沌配方', '配方', '商城', '搬砖', 'recipe', 'chaos']),
    relatedRoutes: Object.freeze(['/recipe', '/shop'])
  }),
  feature({
    id: 'craft-planner',
    label: '模拟',
    route: '/craft-planner',
    icon: 'SetUp',
    group: 'crafting',
    tagline: '做装成本估算与词缀权重模拟',
    keywords: Object.freeze(['moni', 'mn', '做装模拟', '模拟器', 'craft', 'planner']),
    relatedRoutes: Object.freeze(['/craft-planner'])
  }),
  feature({
    id: 'price-check',
    label: '查价',
    route: '/price-check',
    icon: 'Coin',
    group: 'farming',
    tagline: '游戏内悬停查市集挂单与实时估值',
    keywords: Object.freeze(['chajia', 'cj', '查价', '市集', '价格', 'price', 'trade']),
    shortcutKeys: Object.freeze(['priceCheck']),
    relatedRoutes: Object.freeze(['/price-check'])
  }),
  feature({
    id: 'stash-valuation',
    label: '资产',
    route: '/stash-valuation',
    icon: 'DataAnalysis',
    group: 'trade',
    tagline: '国际服仓库资产一键盘点与估价',
    keywords: Object.freeze(['zichan', 'zc', '资产', '仓库估价', '估价', 'ninja', 'valuation']),
    relatedRoutes: Object.freeze(['/stash-valuation'])
  }),
  feature({
    id: 'valuable-bases',
    label: '高价底材',
    route: '/valuable-bases',
    icon: 'TrendCharts',
    group: 'trade',
    tagline: '刷图高价底材榜与改造词缀期望成本发现',
    keywords: Object.freeze(['gaojiadicai', 'gjdc', 'dicai', '底材', '高价底材', '星团', '改造', '词缀', 'base', 'cluster', 'alteration']),
    relatedRoutes: Object.freeze(['/valuable-bases'])
  }),
  feature({
    id: 'faustus',
    label: '浮士德',
    route: '/faustus',
    icon: 'PriceTag',
    group: 'trade',
    tagline: '浮士德通货市集挂单与改价助手',
    keywords: Object.freeze(['fushide', 'fsd', '浮士德', '通货交易', 'faustus']),
    relatedRoutes: Object.freeze(['/faustus'])
  }),
  feature({
    id: 'puzzle',
    label: '过期赛季',
    route: '/puzzle',
    icon: 'Guide',
    group: 'trade',
    tagline: '往期赛季玩法辅助与历史预设',
    keywords: Object.freeze(['guoqisaiji', 'gqsj', '过期赛季', '海图', '永火', 'puzzle']),
    relatedRoutes: Object.freeze(['/puzzle'])
  }),
  feature({
    id: 'sanctum',
    label: '圣所',
    route: '/sanctum',
    icon: 'Guide',
    group: 'trade',
    tagline: '禁忌圣所路线规划与辅助浮窗',
    keywords: Object.freeze(['shengsuo', 'ss', '圣所', '禁忌圣所', 'sanctum']),
    relatedRoutes: Object.freeze(['/sanctum'])
  }),
  feature({
    id: 'tools',
    label: '工具站',
    route: '/tools',
    icon: 'Connection',
    group: 'utility',
    tagline: '常用流放社区、市集与构筑工具导航',
    keywords: Object.freeze(['gongjuzhan', 'gjz', '工具站', '网址', '导航', 'tools']),
    relatedRoutes: Object.freeze(['/tools'])
  }),
  feature({
    id: 'pob-export',
    label: 'POB',
    route: '/pob-export',
    icon: 'DocumentChecked',
    group: 'utility',
    tagline: '读取官网角色并一键导出 PoB 代码',
    keywords: Object.freeze(['pob', 'juese', '角色导出', '构筑', 'build', 'export']),
    relatedRoutes: Object.freeze(['/pob-export'])
  })
])

export function featureGroupById(groupId) {
  return FEATURE_GROUPS.find(item => item.id === groupId) || null
}

export function availableFeatureCatalog({ development = false } = {}) {
  return FEATURE_CATALOG.filter(item => development || !item.developmentOnly)
}

export function availableNavigationFeatureCatalog(options) {
  return availableFeatureCatalog(options).filter(item => item.navigation && item.route)
}

export function featureById(id, options) {
  return availableFeatureCatalog(options).find(item => item.id === id) || null
}

export function featureForRoute(path, options) {
  const normalized = String(path || '').split(/[?#]/, 1)[0]
  return availableFeatureCatalog(options).find(item => item.relatedRoutes.includes(normalized)) || null
}

export function shortcutFeatureId(key) {
  const normalized = String(key || '')
  return FEATURE_CATALOG.find(item => item.shortcutKeys.includes(normalized))?.id || null
}

export function filterFeatureShortcuts(shortcuts = {}, isEnabled = () => true) {
  return Object.fromEntries(Object.entries(shortcuts).filter(([key]) => {
    if (GLOBAL_SHORTCUT_KEYS.includes(key)) return true
    const featureId = shortcutFeatureId(key)
    return !featureId || isEnabled(featureId)
  }))
}
