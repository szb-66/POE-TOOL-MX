/**
 * Purpose: 全应用界面识别（interfaceDetection）模板统一目录与单一数据源元数据。
 * 供业务模块内入口、设置页「界面识别」统一管理面板与一致性回归守卫共同引用。
 */

export const DEFAULT_TEMPLATE_REGION = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 })

export const INTERFACE_TEMPLATE_DEFINITIONS = Object.freeze([
  Object.freeze({
    type: 'stashTitle',
    regionKey: 'stashRegion',
    captureKey: 'stashCapture',
    label: '仓库标题模板',
    shortLabel: '仓库标题',
    guideKey: 'template.stash-title',
    groupId: 'storage-core',
    supportsAutoCapture: true,
    supportsBuiltinMode: false,
    archived: false,
    debugColor: 'red',
    debugLabel: '仓库标题区域',
    modules: Object.freeze(['bag-inbound', 'stash-pickup', 'chaos-recipe'])
  }),
  Object.freeze({
    type: 'inventoryTitle',
    regionKey: 'inventoryRegion',
    captureKey: 'inventoryCapture',
    label: '背包标题模板',
    shortLabel: '背包标题',
    guideKey: 'template.inventory-title',
    groupId: 'storage-core',
    supportsAutoCapture: true,
    supportsBuiltinMode: false,
    archived: false,
    debugColor: 'blue',
    debugLabel: '背包标题区域',
    modules: Object.freeze(['bag-inbound', 'stash-pickup', 'junfeng', 'chaos-recipe', 'allflame-receiver'])
  }),
  Object.freeze({
    type: 'junfengRewardTitle',
    regionKey: 'junfengRewardRegion',
    captureKey: 'junfengRewardCapture',
    label: '君锋镇奖励标题模板',
    shortLabel: '君锋镇奖励标题',
    guideKey: 'template.junfeng-reward-title',
    groupId: 'junfeng',
    supportsAutoCapture: false,
    supportsBuiltinMode: false,
    archived: false,
    debugColor: 'orange',
    debugLabel: '君锋镇奖励标题区域',
    modules: Object.freeze(['junfeng'])
  }),
  Object.freeze({
    type: 'bestiaryBookmarkTitle',
    regionKey: 'bestiaryBookmarkRegion',
    captureKey: 'bestiaryBookmarkCapture',
    label: '猎魔笔记识别模板',
    shortLabel: '猎魔笔记模板',
    guideKey: 'template.bestiary-bookmark',
    groupId: 'bestiary',
    supportsAutoCapture: false,
    supportsBuiltinMode: true,
    builtinModeLabel: '默认推荐（橙色兽骨书签）',
    builtinDescription: '自动匹配猎魔笔记右侧底部橙色兽骨书签图标，国服/国际服通用，无需手动框选。',
    archived: false,
    debugColor: '#f59e0b',
    debugLabel: '猎魔笔记识别区域',
    modules: Object.freeze(['bestiary'])
  }),
  Object.freeze({
    type: 'faustusMerchantTitle',
    regionKey: 'faustusMerchantRegion',
    captureKey: 'faustusMerchantCapture',
    label: '商人面板识别模板',
    shortLabel: '商人面板模板',
    guideKey: 'template.faustus-merchant-title',
    groupId: 'faustus',
    supportsAutoCapture: false,
    supportsBuiltinMode: true,
    builtinModeLabel: '默认推荐（免框选）',
    builtinDescription: '自动识别商人面板顶部固定图形特征（不依赖语言，国服/国际服通用），与普通“仓库”严格区分。',
    archived: false,
    debugColor: '#10b981',
    debugLabel: '商人面板识别区域',
    modules: Object.freeze(['faustus'])
  }),
  Object.freeze({
    type: 'allflameReceiverTitle',
    regionKey: 'allflameReceiverRegion',
    captureKey: 'allflameReceiverCapture',
    label: '永火接收舱标题模板',
    shortLabel: '永火接收舱标题',
    guideKey: 'template.allflame-receiver-title',
    groupId: 'legacy-season',
    supportsAutoCapture: false,
    supportsBuiltinMode: false,
    archived: true,
    debugColor: '#a855f7',
    debugLabel: '永火接收舱标题区域',
    modules: Object.freeze(['allflame-receiver'])
  })
])

export const INTERFACE_TEMPLATE_BY_TYPE = Object.freeze(
  Object.fromEntries(INTERFACE_TEMPLATE_DEFINITIONS.map(item => [item.type, item]))
)

export const INTERFACE_TEMPLATE_TYPES = Object.freeze(
  INTERFACE_TEMPLATE_DEFINITIONS.map(item => item.type)
)

export const SANCTUM_PUBLIC_TITLE_DEFINITIONS = Object.freeze([
  Object.freeze({
    key: 'sanctum-map',
    label: '圣所地图标题',
    hint: '打开圣所禁域地图后框选顶部稳定标题，用于自动识别地图面板。',
    guideKey: 'sanctum.map-group'
  }),
  Object.freeze({
    key: 'sanctum-map-hud',
    label: '地图内状态栏锚点',
    hint: '地图与状态栏同时显示时框选稳定装饰锚点，避开数值与效果图标。',
    guideKey: 'sanctum.embedded-hud'
  }),
  Object.freeze({
    key: 'sanctum-map-entry',
    label: '禁域地图入口文字',
    hint: '关闭地图时框选场景中的“禁域地图”入口文字。',
    guideKey: 'sanctum.standalone-hud'
  })
])

export const INTERFACE_DETECTION_SETTINGS_GROUPS = Object.freeze([
  Object.freeze({
    id: 'storage-core',
    title: '存取与配方（核心共享）',
    description: '背包安全入库、仓库自动取件、商店配方共用；君锋镇与永火接收舱共用背包标题。',
    route: '/bag?tab=inbound',
    routeLabel: '前往入库',
    templateTypes: Object.freeze(['stashTitle', 'inventoryTitle']),
    archived: false
  }),
  Object.freeze({
    id: 'junfeng',
    title: '君锋镇取出高亮',
    description: '识别君锋镇异界冒险地图物品收获面板，配置前请先在游戏内打开收获面板。',
    route: '/bag?tab=pickup',
    routeLabel: '前往取件',
    templateTypes: Object.freeze(['junfengRewardTitle']),
    archived: false
  }),
  Object.freeze({
    id: 'bestiary',
    title: '魔物园自动取件',
    description: '识别猎魔笔记“已捕获的魔物”页签；支持默认推荐免框选或自定义框选。',
    route: '/bag?tab=pickup',
    routeLabel: '前往取件',
    templateTypes: Object.freeze(['bestiaryBookmarkTitle']),
    modeStore: 'bestiary',
    archived: false
  }),
  Object.freeze({
    id: 'faustus',
    title: '浮士德批量改价',
    description: '识别浮士德“商人”面板以自动显现游戏内改价悬浮按钮；支持默认推荐或自定义框选。',
    route: '/faustus',
    routeLabel: '前往浮士德',
    templateTypes: Object.freeze(['faustusMerchantTitle']),
    modeStore: 'faustus',
    archived: false
  }),
  Object.freeze({
    id: 'sanctum',
    title: '禁忌圣所',
    description: '管理圣所禁域地图、内嵌状态栏锚点与入口识别标题，与「圣所 → 识别校准」实时同步。',
    route: '/sanctum?tab=calibration',
    routeLabel: '前往识别校准',
    templateTypes: Object.freeze([]),
    sanctumTitleKeys: Object.freeze(SANCTUM_PUBLIC_TITLE_DEFINITIONS.map(item => item.key)),
    archived: false
  }),
  Object.freeze({
    id: 'legacy-season',
    title: '过期赛季（S30 永火接收舱）',
    description: '往期 S30 永火接收舱一键入库标题模板，仅国服过期赛季功能使用。',
    route: '/puzzle?tab=s30-allflame',
    routeLabel: '前往过期赛季',
    templateTypes: Object.freeze(['allflameReceiverTitle']),
    archived: true
  })
])

export const INTERFACE_DETECTION_MODULE_REQUIREMENTS = Object.freeze({
  'bag-inbound': Object.freeze({
    label: '存取 → 入库',
    file: 'src/domains/bag/BagView.vue',
    templates: Object.freeze(['stashTitle', 'inventoryTitle'])
  }),
  'stash-pickup': Object.freeze({
    label: '存取 → 取件（仓库自动取件）',
    file: 'src/domains/bag/BagView.vue',
    templates: Object.freeze(['stashTitle', 'inventoryTitle'])
  }),
  'junfeng': Object.freeze({
    label: '存取 → 取件（君锋镇取出高亮）',
    file: 'src/domains/bag/BagView.vue',
    templates: Object.freeze(['junfengRewardTitle', 'inventoryTitle'])
  }),
  'bestiary': Object.freeze({
    label: '存取 → 取件（魔物园自动取件）',
    file: 'src/domains/bag/BagView.vue',
    templates: Object.freeze(['bestiaryBookmarkTitle'])
  }),
  'chaos-recipe': Object.freeze({
    label: '商店配方',
    file: 'src/domains/shop/ChaosRecipePanel.vue',
    templates: Object.freeze(['stashTitle', 'inventoryTitle'])
  }),
  'faustus': Object.freeze({
    label: '浮士德批量改价',
    file: 'src/domains/faustus/FaustusView.vue',
    templates: Object.freeze(['faustusMerchantTitle'])
  }),
  'allflame-receiver': Object.freeze({
    label: '过期赛季 → S30 永火接收舱',
    file: 'src/domains/puzzle/AllflameReceiverTab.vue',
    templates: Object.freeze(['allflameReceiverTitle', 'inventoryTitle'])
  }),
  'sanctum': Object.freeze({
    label: '圣所 → 识别校准',
    file: 'src/domains/sanctum/SanctumLiveCalibration.vue',
    sanctumTitles: Object.freeze(['sanctum-map', 'sanctum-map-hud', 'sanctum-map-entry'])
  })
})

export function isInterfaceTemplateConfigured(templates = {}, type = '') {
  const def = INTERFACE_TEMPLATE_BY_TYPE[type]
  if (!def || !templates || typeof templates !== 'object') return false
  const templatePath = String(templates[def.type] || '').trim()
  const region = templates[def.regionKey] || {}
  return Boolean(templatePath) &&
    Number(region.right) > Number(region.left) &&
    Number(region.bottom) > Number(region.top)
}

export function createDefaultTemplateRegion() {
  return { ...DEFAULT_TEMPLATE_REGION }
}
