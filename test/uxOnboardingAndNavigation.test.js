import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { serverContext, serverStorageKey } from '../shared/serverMode.js'
import { useOnboardingStore, applyDefaultFeatureLayout } from '../src/domains/onboarding/onboardingStore.js'
import { useFeatureModulesStore } from '../src/stores/featureModules.js'
import {
  normalizeFeatureModuleState,
  readFeatureModuleState,
  saveFeatureModuleState
} from '../src/features/featureModuleRepository.js'
import {
  appendEnabledFeatureToOrder,
  computeDefaultFeatureOrder,
  mergeReorderedEnabledIds,
  moveFeatureId,
  resolveOrderedFeatureCatalog
} from '../src/features/featureOrder.js'
import {
  FEATURE_CATALOG,
  FEATURE_GROUPS,
  FEATURE_MODULE_STORAGE_KEY,
  availableFeatureCatalog,
  featureGroupById
} from '../src/features/featureCatalog.js'
import {
  DEFAULT_COLLAPSED_FEATURE_IDS,
  DEFAULT_PLAYSTYLE_PACK_IDS,
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_STORAGE_VERSION,
  PLAYSTYLE_PACKS,
  computeDefaultDisabledFeatureIds,
  computeDisabledFeatureIdsForPacks,
  computeEnabledNavigationPreview,
  detectExistingUserProfile,
  normalizeOnboardingState,
  onboardingStorageKeyForServer,
  readOnboardingState,
  saveOnboardingState
} from '../src/domains/onboarding/onboardingModel.js'
import {
  SETTINGS_QUICK_TARGETS,
  buildQuickCommandIndex,
  searchQuickCommands
} from '../src/components/Layout/quickCommandIndex.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    dump: () => Object.fromEntries(map)
  }
}

const source = relativePath => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

test('onboardingModel 老用户痕迹检测：全新存储返回 false，命中任意配置痕迹返回 true', () => {
  assert.equal(detectExistingUserProfile(null), false)
  assert.equal(detectExistingUserProfile(createMemoryStorage()), false)
  assert.equal(detectExistingUserProfile(createMemoryStorage({ settings: '{}' })), false)
  assert.equal(detectExistingUserProfile(createMemoryStorage({ settings: '{bad-json' })), false)
  assert.equal(detectExistingUserProfile(createMemoryStorage({ itemPresets: '[]' })), false)

  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ 'featureModules:v1': JSON.stringify({ version: 1, disabledFeatureIds: [] }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ settings: JSON.stringify({ globalShortcuts: { end: 'Alt+3' } }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ settings: JSON.stringify({ windowCloseBehavior: 'tray' }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ settings: JSON.stringify({ windowClosePromptSuppressed: true }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ poeCnAccountSettings: JSON.stringify({ league: 'S28' }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ 'server:international:poeCnAccountSettings': JSON.stringify({ league: 'Settlers' }) })),
    true
  )
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ itemPresets: JSON.stringify([{ id: 'p1', name: '我的词缀' }]) })),
    true
  )
})

test('onboardingModel 状态读写、规范化与损坏数据回退', () => {
  const storage = createMemoryStorage()
  assert.deepEqual(readOnboardingState(storage), {
    version: ONBOARDING_STORAGE_VERSION,
    completed: false,
    completedAt: null,
    skippedReason: '',
    selectedPackIds: []
  })

  assert.equal(
    saveOnboardingState({
      version: ONBOARDING_STORAGE_VERSION,
      completed: true,
      completedAt: '2026-12-02T00:00:00.000Z',
      skippedReason: 'completed',
      selectedPackIds: ['daily-farming', 'unknown-pack', 'daily-farming']
    }, storage),
    true
  )

  const loaded = readOnboardingState(storage)
  assert.equal(loaded.completed, true)
  assert.equal(loaded.skippedReason, 'completed')
  assert.deepEqual(loaded.selectedPackIds, ['daily-farming'])

  const broken = createMemoryStorage({ [ONBOARDING_STORAGE_KEY]: '{invalid' })
  assert.equal(readOnboardingState(broken).completed, false)
  assert.equal(normalizeOnboardingState({ version: 99, completed: true }).completed, false)

  // 切服重启免二次弹窗：同时落盘当前服与目标服状态，跨服重启直接读取已完成
  const crossServerStorage = createMemoryStorage()
  assert.equal(onboardingStorageKeyForServer('cn'), ONBOARDING_STORAGE_KEY)
  assert.equal(onboardingStorageKeyForServer('international'), `server:international:${ONBOARDING_STORAGE_KEY}`)
  assert.equal(
    saveOnboardingState({
      version: ONBOARDING_STORAGE_VERSION,
      completed: true,
      completedAt: '2026-12-19T00:00:00.000Z',
      skippedReason: 'completed',
      selectedPackIds: []
    }, crossServerStorage, { serverIds: ['cn', 'international'] }),
    true
  )
  assert.equal(readOnboardingState(crossServerStorage, { serverId: 'cn' }).completed, true)
  assert.equal(readOnboardingState(crossServerStorage, { serverId: 'international' }).completed, true)
  assert.ok(crossServerStorage.getItem(ONBOARDING_STORAGE_KEY))
  assert.ok(crossServerStorage.getItem(`server:international:${ONBOARDING_STORAGE_KEY}`))
})

test('onboardingModel 默认开放完整侧边栏，不再预设收纳已下线的过期赛季', () => {
  const catalog = availableFeatureCatalog()
  assert.deepEqual(DEFAULT_COLLAPSED_FEATURE_IDS, [])

  // 国服与国际服：默认禁用列表均为空，所有支持功能全部开放
  const cnCapabilities = serverContext('cn').capabilities
  assert.deepEqual(computeDefaultDisabledFeatureIds(catalog, { capabilities: cnCapabilities }), [])

  const intlCapabilities = serverContext('international').capabilities
  assert.deepEqual(computeDefaultDisabledFeatureIds(catalog, { capabilities: intlCapabilities }), [])
})

test('onboardingModel 玩法包转禁用功能计算与跨服不支持功能过滤', () => {
  const catalog = availableFeatureCatalog()
  assert.deepEqual(DEFAULT_PLAYSTYLE_PACK_IDS, ['daily-farming'])
  assert.equal(PLAYSTYLE_PACKS.length, 3)

  // 国服：stash-valuation 已支持（仅选日常刷图包时应进入 disabledFeatureIds）
  const cnCapabilities = serverContext('cn').capabilities
  const cnDisabled = computeDisabledFeatureIdsForPacks(['daily-farming'], catalog, { capabilities: cnCapabilities })
  assert.equal(cnDisabled.includes('price-check'), false)
  assert.equal(cnDisabled.includes('bag'), false)
  assert.equal(cnDisabled.includes('combat'), false)
  assert.equal(cnDisabled.includes('map'), false)
  assert.equal(cnDisabled.includes('map-tracker'), false)
  assert.equal(cnDisabled.includes('tools'), false)
  assert.equal(cnDisabled.includes('pob-export'), false)
  assert.equal(cnDisabled.includes('items'), true)
  assert.equal(cnDisabled.includes('puzzle'), false)
  assert.equal(cnDisabled.includes('stash-valuation'), true, '国服已支持 stash-valuation，未选市集玩法包时应进入禁用列表')

  // 国际服：craft-planner 已支持（选装备打造包时启用，仅选日常刷图包时禁用）；stash-valuation 支持但未选交易包时应禁用
  const intlCapabilities = serverContext('international').capabilities
  assert.equal(intlCapabilities['craft-planner'].available, true)
  assert.equal(intlCapabilities['craft-planner'].gameInputAvailable, false)
  const intlDisabled = computeDisabledFeatureIdsForPacks(['daily-farming', 'equipment-crafting'], catalog, { capabilities: intlCapabilities })
  assert.equal(intlDisabled.includes('items'), false)
  assert.equal(intlDisabled.includes('regex'), false)
  assert.equal(intlDisabled.includes('craft-planner'), false)
  assert.equal(intlDisabled.includes('puzzle'), false)
  assert.equal(intlDisabled.includes('stash-valuation'), true)
  const intlFarmingOnlyDisabled = computeDisabledFeatureIdsForPacks(['daily-farming'], catalog, { capabilities: intlCapabilities })
  assert.equal(intlFarmingOnlyDisabled.includes('craft-planner'), true, '未选择装备打造包时应禁用 craft-planner')

  // 侧边栏预览不包含非导航模块 map-tracker
  const preview = computeEnabledNavigationPreview(['daily-farming'], catalog, { capabilities: cnCapabilities })
  assert.equal(preview.some(item => item.id === 'map-tracker'), false)
  assert.deepEqual(preview.map(item => item.id), ['bag', 'map', 'combat', 'price-check', 'tools', 'pob-export'])
})

test('featureCatalog 保留正式顺序并补齐分组、tagline 与搜索关键词元数据', () => {
  const validGroups = new Set(FEATURE_GROUPS.map(group => group.id))
  assert.deepEqual(FEATURE_GROUPS.map(group => group.id), ['farming', 'crafting', 'trade', 'utility'])
  assert.equal(featureGroupById('farming')?.label, '刷图伴随')

  for (const item of FEATURE_CATALOG) {
    assert.ok(validGroups.has(item.group), `${item.id} 应归属有效分组`)
    assert.ok(typeof item.tagline === 'string' && item.tagline.length > 0, `${item.id} 应有通俗 tagline`)
    assert.ok(Array.isArray(item.keywords) && item.keywords.length > 0, `${item.id} 应有搜索关键词`)
  }
})

test('quickCommandIndex 聚合功能、设置契约锚点与全局动作并正确搜索排序', () => {
  const cnCommands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    disabledFeatureIds: ['items', 'sanctum'],
    capabilities: serverContext('cn').capabilities,
    serverId: 'cn',
    emergencyStopShortcut: 'F12',
    resolvedTheme: 'dark'
  })

  // 未启用模块应标注点击添加并打开
  const itemsCmd = cnCommands.find(item => item.id === 'feature:items')
  assert.equal(itemsCmd?.disabledFeature, true)
  assert.equal(itemsCmd?.badge, '点击添加并打开')
  assert.equal(itemsCmd?.action?.type, 'enable-and-navigate')

  // 国服已支持 stash-valuation，但不展示国际服专属 /localization
  assert.equal(cnCommands.some(item => item.id === 'feature:stash-valuation'), true)
  assert.equal(cnCommands.some(item => item.id === 'feature:localization'), false)

  // 国际服包含 /localization 且文案准确区分 Steam / 官网独立版本体汉化与仅限 Steam 的市集翻译
  const intlCommands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    capabilities: serverContext('international').capabilities,
    serverId: 'international'
  })
  const localizationCmd = intlCommands.find(item => item.route === '/localization')
  assert.ok(localizationCmd)
  assert.match(localizationCmd.subtitle, /Steam \/ 官网独立版本体汉化；市集翻译仅支持 Steam 国际服/)
  assert.doesNotMatch(localizationCmd.subtitle, /国际服 Steam 一键汉化与市集翻译/)
  assert.ok(searchQuickCommands(intlCommands, '官网独立版').some(item => item.id === 'feature:localization'))

  // 校验全部约定设置锚点契约
  const expectedAnchors = [
    'general:appearance',
    'general:account',
    'general:shortcuts',
    'automation:item-positions',
    'automation:currency-positions',
    'automation:inventory-grid',
    'automation:timing',
    'detection:interface-detection',
    'detection:stash-tabs',
    'overlay:overlay-appearance',
    'system:updates',
    'system:client-logs',
    'system:window-behavior',
    'system:dpi',
    'system:config-transfer',
    'system:danger-zone',
    'feedback:feedback',
    'about:about'
  ]
  const actualAnchors = new Set(SETTINGS_QUICK_TARGETS.map(item => `${item.tab}:${item.section}`))
  for (const anchor of expectedAnchors) {
    assert.ok(actualAnchors.has(anchor), `缺少约定设置锚点 ${anchor}`)
  }
  for (const target of SETTINGS_QUICK_TARGETS) {
    assert.equal(target.route, `/settings?tab=${target.tab}&section=${target.section}`)
  }

  // 中文与拼音简写搜索排序验证
  assert.equal(searchQuickCommands(cnCommands, '查价')[0]?.id, 'feature:price-check')
  assert.equal(searchQuickCommands(cnCommands, 'cj')[0]?.id, 'feature:price-check')
  assert.equal(searchQuickCommands(cnCommands, '快捷键')[0]?.id, 'settings:shortcuts')
  assert.equal(searchQuickCommands(cnCommands, 'kjj')[0]?.id, 'settings:shortcuts')
  assert.equal(searchQuickCommands(cnCommands, '重置')[0]?.id, 'settings:danger-zone')
  assert.equal(searchQuickCommands(cnCommands, '急停')[0]?.id, 'action:emergency-stop')
  assert.equal(searchQuickCommands(cnCommands, '新手向导')[0]?.id, 'action:open-onboarding')

  assert.equal(searchQuickCommands(intlCommands, '切服')[0]?.id, 'action:open-onboarding')
  const themeMatches = searchQuickCommands(cnCommands, '主题')
  assert.ok(themeMatches.some(item => item.id === 'action:toggle-theme'))
  assert.ok(themeMatches.some(item => item.id === 'settings:appearance'))

  assert.deepEqual(searchQuickCommands(cnCommands, '完全不存在的关键词xyz999'), [])
  assert.ok(searchQuickCommands(cnCommands, '').length > 0)
})

test('跨模块事件契约、按键录制防干扰、侧边栏动态分组与 App.vue 挂载校验', () => {
  const palette = source('src/components/Layout/QuickCommandPalette.vue')
  const wizard = source('src/domains/onboarding/OnboardingWizardDialog.vue')
  const sidebar = source('src/components/Layout/Sidebar.vue')
  const moreDialog = source('src/components/Layout/MoreFeaturesDialog.vue')
  const appVue = source('src/App.vue')
  const store = source('src/domains/onboarding/onboardingStore.js')

  // 契约 1：命令面板事件监听与快捷键录入防干扰
  assert.match(palette, /exile-open-command-palette/)
  assert.match(palette, /\.key-capture\.capturing/)
  assert.match(palette, /\.key-capture, \.sequence-editor/)
  assert.match(palette, /tag === 'INPUT' \|\| tag === 'TEXTAREA'/)

  // 契约 2：首次启动弹窗精简为单步「确认你的游戏区服」，无步骤条与第 2 步环境自检，切服前先落盘完成防二次弹窗
  assert.match(wizard, /exile-open-onboarding/)
  assert.match(wizard, /确认你的游戏区服/)
  assert.match(wizard, /确认并进入/)
  assert.match(wizard, /切换至\$\{selectedServerLabel\}并重启/)
  assert.match(wizard, /点击左上角区服标签可随时切换/)
  assert.match(wizard, /腾讯 WeGame \/ 国服简体中文客户端/)
  assert.match(wizard, /Steam \/ 官网国际服独立客户端/)
  assert.doesNotMatch(wizard, /完整支持查价、做装、洗图、极速存仓、刷图计时与混沌配方/)
  assert.doesNotMatch(wizard, /内置 3\.30 简体中文词库与主流社区通用预设/)
  assert.doesNotMatch(wizard, /支持 Steam 与官网版一键汉化（市集翻译目前仅支持 Steam 版）/)
  assert.doesNotMatch(wizard, /支持国际服仓库资产 poe\.ninja 实时估价与跨语言词缀预设/)
  assert.doesNotMatch(wizard, /server-highlights/)
  assert.doesNotMatch(wizard, /wizard-stepper/)
  assert.doesNotMatch(wizard, /KeyCaptureInput/)
  assert.doesNotMatch(wizard, /运行环境自检/)
  assert.doesNotMatch(wizard, /完成后去登录官网账号/)
  assert.doesNotMatch(wizard, /PLAYSTYLE_PACKS/)
  assert.ok(
    wizard.indexOf('onboardingStore.prepareServerSwitch') >= 0
    && wizard.indexOf('onboardingStore.prepareServerSwitch') < wizard.indexOf('window.electronAPI.switchServerMode'),
    '切服重启前必须先落盘当前与目标区服的 onboarding 已完成状态'
  )

  // 契约 4：老用户静默跳过逻辑不触碰侧边栏配置，openManual 步数钳制为 0
  assert.match(store, /skippedReason: 'existing-user'/)
  assert.match(store, /function openManual\([\s\S]*?step\.value = 0/)
  assert.match(store, /async function prepareServerSwitch\(/)

  // 侧边栏扁平无分区隔断、顺序直出、移除重复速搜入口（速搜统一保留在顶栏）、汉化提示准确与无 Filled 图标约束
  const titleBar = source('src/components/Layout/TitleBar.vue')
  assert.doesNotMatch(sidebar, /FEATURE_GROUPS/)
  assert.doesNotMatch(sidebar, /isGroupStart/)
  assert.doesNotMatch(sidebar, /nav-group-start/)
  assert.doesNotMatch(sidebar, /\['items', 'tools'\]\.includes/)
  assert.match(sidebar, /featureStore\.enabledNavigationFeatures/)
  assert.doesNotMatch(sidebar, /sidebar-quick-search|exile-open-command-palette|<span>速搜<\/span>/)
  assert.match(titleBar, /search-trigger/)
  assert.match(titleBar, /exile-open-command-palette/)
  assert.match(sidebar, /国际服 Steam \/ 官网独立版本体汉化，游戏内市集翻译仅支持 Steam 国际服/)
  assert.doesNotMatch(sidebar, /国际服 Steam 一键汉化与市集翻译/)
  assert.doesNotMatch(sidebar, /\b\w*Filled\b/)

  // 更多功能弹窗支持搜索、tagline 展示、已添加功能拖拽排序（搜索态禁用、按钮防冲突）与恢复默认侧边栏
  assert.match(moreDialog, /feature\.tagline/)
  assert.match(moreDialog, /恢复默认侧边栏/)
  assert.match(moreDialog, /searchQuery/)
  assert.match(moreDialog, /canReorder/)
  assert.match(moreDialog, /DRAG_ACTIVATION_DISTANCE_PX/)
  assert.match(moreDialog, /onEnabledCardPointerDown/)
  assert.match(moreDialog, /reorderEnabledFeatures/)
  assert.match(moreDialog, /appendToEnd:\s*true/)
  assert.match(moreDialog, /closest\?\.\('\.feature-toggle, button'\)/)
  assert.match(moreDialog, /TransitionGroup/)
  assert.match(moreDialog, /feature-card-drag-ghost/)

  // App.vue 异步挂载向导与命令面板，并在运行前采样老用户痕迹
  assert.match(appVue, /OnboardingWizardDialog = defineAsyncComponent/)
  assert.match(appVue, /QuickCommandPalette = defineAsyncComponent/)
  assert.match(appVue, /hasExistingUserProfile\(\)/)
  assert.match(appVue, /evaluateStartupPrompt/)
})

test('onboardingStore 运行时行为：openManual 步数钳制为 0，切服预落盘双服完成状态防二次弹窗', async t => {
  const storage = createMemoryStorage()
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = storage
  t.after(() => {
    if (originalLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalLocalStorage
  })

  setActivePinia(createPinia())
  const store = useOnboardingStore()
  const featureStore = useFeatureModulesStore()

  // 1. 全新用户首次启动弹窗打开在 step 0
  const firstPrompt = store.evaluateStartupPrompt({ storage, serverId: 'cn' })
  assert.deepEqual(firstPrompt, { shouldShow: true, reason: 'new-user' })
  assert.equal(store.visible, true)
  assert.equal(store.step, 0)

  // 2. openManual 传入任意 startStep 均钳制为 0
  store.openManual({ startStep: 2 })
  assert.equal(store.step, 0)
  assert.equal(store.manualOpen, true)
  store.manualOpen = false

  // 3. 首次启动在国服选择切换到国际服并重启：先落盘双服已完成 + 默认全部开放
  const prep = await store.prepareServerSwitch({
    currentServerId: 'cn',
    targetServerId: 'international',
    storage,
    featureStore,
    featureStorage: storage
  })
  assert.equal(prep.success, true)
  assert.deepEqual(prep.serverIds, ['cn', 'international'])
  assert.equal(store.completed, true)
  assert.equal(readOnboardingState(storage, { serverId: 'cn' }).completed, true)
  assert.equal(readOnboardingState(storage, { serverId: 'international' }).completed, true)
  assert.deepEqual(readFeatureModuleState(storage).disabledFeatureIds, [])

  // 4. 模拟切服重启进入国际服：evaluateStartupPrompt 直接跳过，绝不二次弹窗
  setActivePinia(createPinia())
  const restartedStore = useOnboardingStore()
  const secondPrompt = restartedStore.evaluateStartupPrompt({ storage, serverId: 'international' })
  assert.deepEqual(secondPrompt, { shouldShow: false, reason: 'already-completed' })
  assert.equal(restartedStore.visible, false)

  // 5. 反向测试：全新用户若从国际服切换到国服，同样落盘双服完成状态且默认不禁用任何功能
  const reverseStorage = createMemoryStorage()
  globalThis.localStorage = reverseStorage
  setActivePinia(createPinia())
  const reverseStore = useOnboardingStore()
  const intlCatalog = availableFeatureCatalog()
  const intlCaps = serverContext('international').capabilities
  const fakeIntlFeatureStore = {
    catalog: intlCatalog,
    isSupported: id => intlCaps[id]?.available !== false,
    isEnabled: id => intlCaps[id]?.available !== false,
    disable: () => false,
    enable: () => false
  }
  await reverseStore.prepareServerSwitch({
    currentServerId: 'international',
    targetServerId: 'cn',
    storage: reverseStorage,
    featureStore: fakeIntlFeatureStore,
    featureStorage: reverseStorage
  })
  assert.equal(readOnboardingState(reverseStorage, { serverId: 'cn' }).completed, true)
  assert.equal(readOnboardingState(reverseStorage, { serverId: 'international' }).completed, true)
  assert.deepEqual(readFeatureModuleState(reverseStorage).disabledFeatureIds, [])
})

test('featureOrder 纯函数：默认顺序、拖拽重排、残缺搜索集拦截与新增/已删模块兼容', () => {
  const catalog = availableFeatureCatalog()
  const defaultOrder = computeDefaultFeatureOrder(catalog)
  assert.equal(defaultOrder.length, catalog.length)
  // 默认顺序保持高频刷图分组优先，但不改动原始 catalog 定义
  assert.equal(defaultOrder[0], 'bag')
  assert.ok(defaultOrder.indexOf('price-check') < defaultOrder.indexOf('items'))
  assert.ok(defaultOrder.indexOf('items') < defaultOrder.indexOf('tools'))

  // moveFeatureId 不可变移动与边界安全
  const moved = moveFeatureId(['a', 'b', 'c', 'd'], 'd', 'b')
  assert.deepEqual(moved, ['a', 'd', 'b', 'c'])
  assert.deepEqual(moveFeatureId(['a', 'b'], 'a', 'a'), ['a', 'b'])
  assert.deepEqual(moveFeatureId(['a', 'b'], 'missing', 'b'), ['a', 'b'])

  // resolveOrderedFeatureCatalog：保留自定义顺序，过滤已删/未知项（含历史 puzzle），并补全未来新增项
  const resolved = resolveOrderedFeatureCatalog(catalog, ['pob-export', 'puzzle', 'removed-legacy-id', 'price-check', 'pob-export'])
  assert.equal(resolved[0].id, 'pob-export')
  assert.equal(resolved[1].id, 'price-check')
  assert.equal(resolved.length, catalog.length)
  assert.equal(resolved.some(item => item.id === 'removed-legacy-id' || item.id === 'puzzle'), false)

  // mergeReorderedEnabledIds：拒绝搜索筛选残缺子集，防止污染完整顺序
  const allIds = defaultOrder.filter(id => id !== 'sanctum')
  assert.equal(
    mergeReorderedEnabledIds({
      catalog,
      currentOrder: [],
      currentEnabledIds: allIds,
      nextEnabledIds: ['price-check', 'bag'],
      disabledIds: ['sanctum']
    }),
    null
  )

  // 跨服场景：某模块未在当前已展示列表时若原在自定义顺序中，重排其余项时仍保留在末尾
  const mergedCrossServer = mergeReorderedEnabledIds({
    catalog,
    currentOrder: [...allIds, 'sanctum'],
    currentEnabledIds: allIds,
    nextEnabledIds: moveFeatureId(allIds, 'pob-export', allIds[0]),
    disabledIds: []
  })
  assert.equal(mergedCrossServer[0], 'pob-export')
  assert.equal(mergedCrossServer[mergedCrossServer.length - 1], 'sanctum')

  // appendEnabledFeatureToOrder：新添加功能追加到当前已添加功能末尾
  const appended = appendEnabledFeatureToOrder({
    catalog,
    currentOrder: ['pob-export', 'bag'],
    currentEnabledIds: ['pob-export', 'bag', 'combat'],
    addedId: 'sanctum',
    disabledIds: ['sanctum']
  })
  assert.deepEqual(appended.slice(0, 4), ['pob-export', 'bag', 'combat', 'sanctum'])
})

test('featureModuleRepository 老配置平滑兼容迁移（静默忽略已下线 puzzle）与自定义排序持久化', () => {
  // 老版本含已下线 puzzle 与常规禁用项 tools：读取时静默过滤 puzzle，保留 tools
  const legacyRaw = JSON.stringify({ version: 1, disabledFeatureIds: ['puzzle', 'legacy_league', 'tools'] })
  const legacyStorage = createMemoryStorage({ [FEATURE_MODULE_STORAGE_KEY]: legacyRaw })
  assert.deepEqual(readFeatureModuleState(legacyStorage), {
    version: 1,
    disabledFeatureIds: ['tools']
  })

  // 损坏的 featureOrder 字段不影响已保存的合法 disabledFeatureIds
  const damagedOrder = normalizeFeatureModuleState({
    version: 1,
    disabledFeatureIds: ['puzzle', 'sanctum'],
    featureOrder: ['unknown-id', 'puzzle', 123, null]
  })
  assert.deepEqual(damagedOrder, { version: 1, disabledFeatureIds: ['sanctum'] })

  // 合法自定义顺序自动去重、过滤未知/已删 ID 并可完整往返读写
  const custom = normalizeFeatureModuleState({
    version: 1,
    disabledFeatureIds: ['sanctum'],
    featureOrder: ['  pob-export ', 'price-check', 'puzzle', 'removed-feature', 'pob-export']
  })
  assert.deepEqual(custom, {
    version: 1,
    disabledFeatureIds: ['sanctum'],
    featureOrder: ['pob-export', 'price-check']
  })
  const storage = createMemoryStorage()
  assert.equal(saveFeatureModuleState(custom, storage), true)
  assert.deepEqual(readFeatureModuleState(storage), custom)

  // 跨服共享存储键行为与现有侧边栏设置保持一致
  assert.equal(serverStorageKey(FEATURE_MODULE_STORAGE_KEY, 'cn'), FEATURE_MODULE_STORAGE_KEY)
  assert.equal(serverStorageKey(FEATURE_MODULE_STORAGE_KEY, 'international'), FEATURE_MODULE_STORAGE_KEY)
})

test('useFeatureModulesStore 排序严格同步侧边栏、重启持久化、新增追加与恢复默认重置顺序', async t => {
  const storage = createMemoryStorage({
    // 模拟老用户历史存储（含已下线 puzzle 与常规禁用项 sanctum，无 featureOrder）
    [FEATURE_MODULE_STORAGE_KEY]: JSON.stringify({ version: 1, disabledFeatureIds: ['puzzle', 'sanctum'] })
  })
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = storage
  t.after(() => {
    if (originalLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalLocalStorage
  })

  setActivePinia(createPinia())
  const store = useFeatureModulesStore()
  const defaultEnabledIds = store.enabledFeatures.map(item => item.id)
  const defaultNavIds = store.enabledNavigationFeatures.map(item => item.id)

  // 老用户禁用项保留，已删 puzzle 被静默过滤，侧边栏与「已添加功能」顺序完全一致（仅过滤非导航的 map-tracker）
  assert.equal(store.isEnabled('sanctum'), false)
  assert.equal(defaultEnabledIds.includes('puzzle'), false)
  assert.equal(defaultEnabledIds.includes('map-tracker'), true)
  assert.equal(defaultNavIds.includes('map-tracker'), false)
  assert.deepEqual(
    defaultEnabledIds.filter(id => id !== 'map-tracker'),
    defaultNavIds
  )

  // 1. 跨分组自由拖拽排序：把原本 utility 组的 pob-export 拖到第一位，craft-planner 拖到第二位
  let customIds = moveFeatureId(defaultEnabledIds, 'pob-export', defaultEnabledIds[0])
  customIds = moveFeatureId(customIds, 'craft-planner', customIds[1])
  assert.equal(store.reorderEnabledFeatures(customIds), true)
  assert.deepEqual(store.enabledFeatures.map(item => item.id), customIds)
  assert.deepEqual(
    store.enabledNavigationFeatures.map(item => item.id),
    customIds.filter(id => id !== 'map-tracker'),
    '侧边栏展示顺序必须严格等于自定义顺序，不得按 group 重排'
  )

  // 2. 搜索过滤态残缺子集传入 reorderEnabledFeatures 时直接拒绝，不污染完整排序
  assert.equal(store.reorderEnabledFeatures(['pob-export', 'price-check']), false)
  assert.deepEqual(store.enabledFeatures.map(item => item.id), customIds)

  // 3. 模拟重启（新建 Pinia 实例重新读取 localStorage）：顺序与禁用状态完整保留
  setActivePinia(createPinia())
  const restartedStore = useFeatureModulesStore()
  assert.equal(restartedStore.isEnabled('sanctum'), false)
  assert.deepEqual(restartedStore.enabledFeatures.map(item => item.id), customIds)
  assert.deepEqual(
    restartedStore.enabledNavigationFeatures.map(item => item.id),
    customIds.filter(id => id !== 'map-tracker')
  )

  // 4. 从「未添加功能」新增 sanctum 时追加至末尾，且新增后可继续拖动到第一位
  assert.equal(restartedStore.enable('sanctum', { appendToEnd: true }), true)
  const afterAddIds = restartedStore.enabledFeatures.map(item => item.id)
  assert.equal(afterAddIds[afterAddIds.length - 1], 'sanctum')
  const movedSanctumFirst = moveFeatureId(afterAddIds, 'sanctum', afterAddIds[0])
  assert.equal(restartedStore.reorderEnabledFeatures(movedSanctumFirst), true)
  assert.equal(restartedStore.enabledNavigationFeatures[0].id, 'sanctum')

  // 5. 移除一个功能后，其余自定义顺序不乱
  assert.equal(restartedStore.disable('tools'), true)
  assert.equal(restartedStore.enabledNavigationFeatures[0].id, 'sanctum')
  assert.equal(restartedStore.enabledNavigationFeatures[1].id, 'pob-export')

  // 6. 「恢复默认侧边栏」同时恢复默认显示项（全部支持项开放）与默认顺序
  const restoreResult = await applyDefaultFeatureLayout({ featureStore: restartedStore })
  assert.deepEqual(restoreResult.warnings, [])
  assert.equal(restartedStore.isEnabled('sanctum'), true)
  assert.equal(restartedStore.isEnabled('tools'), true)
  assert.deepEqual(restartedStore.featureOrder, [])
  const fullDefaultOrder = computeDefaultFeatureOrder(availableFeatureCatalog())
  assert.deepEqual(restartedStore.enabledFeatures.map(item => item.id), fullDefaultOrder)
  assert.deepEqual(restartedStore.enabledNavigationFeatures.map(item => item.id), fullDefaultOrder.filter(id => id !== 'map-tracker'))
  assert.equal('featureOrder' in readFeatureModuleState(storage), false)
})

test('Sidebar 隐藏原生滚动条、动态渐隐遮罩与居中对称性回归守卫', () => {
  const sidebar = source('src/components/Layout/Sidebar.vue')

  // 1. 保留滚轮滚动同时彻底隐藏原生滚动条
  assert.match(sidebar, /overflow-y:\s*auto;/)
  assert.match(sidebar, /scrollbar-width:\s*none;/)
  assert.match(sidebar, /-ms-overflow-style:\s*none;/)
  assert.match(sidebar, /&::-webkit-scrollbar\s*\{[\s\S]*?display:\s*none;[\s\S]*?width:\s*0;[\s\S]*?height:\s*0;/)

  // 2. 动态监听 scroll + ResizeObserver 并维护 canScrollUp / canScrollDown，卸载时完整清理
  assert.match(sidebar, /canScrollUp\.value\s*=\s*el\.scrollTop\s*>\s*SCROLL_EDGE_THRESHOLD/)
  assert.match(sidebar, /canScrollDown\.value\s*=\s*el\.scrollTop\s*\+\s*el\.clientHeight\s*<\s*el\.scrollHeight\s*-\s*SCROLL_EDGE_THRESHOLD/)
  assert.match(sidebar, /addEventListener\('scroll',\s*updateScrollFade,\s*\{\s*passive:\s*true\s*\}\)/)
  assert.match(sidebar, /removeEventListener\('scroll',\s*updateScrollFade\)/)
  assert.match(sidebar, /new ResizeObserver/)
  assert.match(sidebar, /featuresResizeObserver\.disconnect\(\)/)

  // 3. mask-image 覆盖仅下、仅上、上下同时三种滚动渐隐状态，深浅色共享透明渐变
  assert.match(sidebar, /&\.can-scroll-down:not\(\.can-scroll-up\)/)
  assert.match(sidebar, /&\.can-scroll-up:not\(\.can-scroll-down\)/)
  assert.match(sidebar, /&\.can-scroll-up\.can-scroll-down/)
  assert.match(sidebar, /-webkit-mask-image:\s*linear-gradient/)
  assert.match(sidebar, /mask-image:\s*linear-gradient/)
  assert.match(sidebar, /width:\s*100%;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/)

  // 4. 外层包裹容器不受 mask-image 裁切，提供纯视觉上下微箭头（pointer-events: none、无点击事件、随 canScrollUp/canScrollDown 控制）
  assert.match(sidebar, /<div class="sidebar-features-wrap">/)
  assert.match(sidebar, /\.sidebar-features-wrap\s*\{[\s\S]*?position:\s*relative;/)
  assert.match(sidebar, /sidebar-scroll-chevron--top[\s\S]*?:class="\{\s*'is-visible':\s*canScrollUp\s*\}"[\s\S]*?aria-hidden="true"/)
  assert.match(sidebar, /sidebar-scroll-chevron--bottom[\s\S]*?:class="\{\s*'is-visible':\s*canScrollDown\s*\}"[\s\S]*?aria-hidden="true"/)
  assert.match(sidebar, /\.sidebar-scroll-chevron\s*\{[\s\S]*?pointer-events:\s*none;[\s\S]*?user-select:\s*none;/)
  const chevronSpans = sidebar.match(/<span[\s\S]*?sidebar-scroll-chevron[\s\S]*?<\/span>/g) || []
  assert.equal(chevronSpans.length, 2)
  for (const span of chevronSpans) {
    assert.doesNotMatch(span, /@click|v-on:click|<button/i)
  }
})
