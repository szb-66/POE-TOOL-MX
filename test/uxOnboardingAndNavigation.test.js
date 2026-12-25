import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { serverContext } from '../shared/serverMode.js'
import { useOnboardingStore } from '../src/domains/onboarding/onboardingStore.js'
import { useFeatureModulesStore } from '../src/stores/featureModules.js'
import { readFeatureModuleState } from '../src/features/featureModuleRepository.js'
import {
  FEATURE_CATALOG,
  FEATURE_GROUPS,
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

test('onboardingModel 默认开放完整侧边栏，仅将过期赛季（puzzle）收纳在「更多」中', () => {
  const catalog = availableFeatureCatalog()
  assert.deepEqual(DEFAULT_COLLAPSED_FEATURE_IDS, ['puzzle'])

  // 国服：仅 puzzle 默认收纳在「更多」中，其余常规功能全部开放展示
  const cnCapabilities = serverContext('cn').capabilities
  assert.deepEqual(computeDefaultDisabledFeatureIds(catalog, { capabilities: cnCapabilities }), ['puzzle'])

  // 国际服：puzzle 本身不支持，默认禁用列表应为空，所有支持功能全部开放
  const intlCapabilities = serverContext('international').capabilities
  assert.deepEqual(computeDefaultDisabledFeatureIds(catalog, { capabilities: intlCapabilities }), [])
})

test('onboardingModel 玩法包转禁用功能计算与跨服不支持功能过滤', () => {
  const catalog = availableFeatureCatalog()
  assert.deepEqual(DEFAULT_PLAYSTYLE_PACK_IDS, ['daily-farming'])
  assert.equal(PLAYSTYLE_PACKS.length, 3)

  // 国服：stash-valuation 已支持（仅选日常刷图包时应进入 disabledFeatureIds）；puzzle 默认不在任何包中，应进入 disabledFeatureIds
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
  assert.equal(cnDisabled.includes('puzzle'), true)
  assert.equal(cnDisabled.includes('stash-valuation'), true, '国服已支持 stash-valuation，未选市集玩法包时应进入禁用列表')

  // 国际服：craft-planner 已支持（选装备打造包时启用，仅选日常刷图包时禁用）；puzzle 不支持应自动过滤；stash-valuation 支持但未选交易包时应禁用
  const intlCapabilities = serverContext('international').capabilities
  assert.equal(intlCapabilities['craft-planner'].available, true)
  assert.equal(intlCapabilities['craft-planner'].gameInputAvailable, false)
  const intlDisabled = computeDisabledFeatureIdsForPacks(['daily-farming', 'equipment-crafting'], catalog, { capabilities: intlCapabilities })
  assert.equal(intlDisabled.includes('items'), false)
  assert.equal(intlDisabled.includes('regex'), false)
  assert.equal(intlDisabled.includes('craft-planner'), false)
  assert.equal(intlDisabled.includes('puzzle'), false, '国际服不支持 puzzle，应自动过滤')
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

  // 侧边栏动态按 group 分组、速搜入口、汉化提示准确与无 Filled 图标约束
  assert.match(sidebar, /FEATURE_GROUPS/)
  assert.match(sidebar, /isGroupStart/)
  assert.doesNotMatch(sidebar, /\['items', 'tools'\]\.includes/)
  assert.match(sidebar, /exile-open-command-palette/)
  assert.match(sidebar, /国际服 Steam \/ 官网独立版本体汉化，游戏内市集翻译仅支持 Steam 国际服/)
  assert.doesNotMatch(sidebar, /国际服 Steam 一键汉化与市集翻译/)
  assert.doesNotMatch(sidebar, /\b\w*Filled\b/)

  // 更多功能弹窗支持搜索、tagline 展示与恢复默认侧边栏
  assert.match(moreDialog, /feature\.tagline/)
  assert.match(moreDialog, /恢复默认侧边栏/)
  assert.match(moreDialog, /searchQuery/)

  // App.vue 异步挂载向导与命令面板，并在运行前采样老用户痕迹
  assert.match(appVue, /OnboardingWizardDialog = defineAsyncComponent/)
  assert.match(appVue, /QuickCommandPalette = defineAsyncComponent/)
  assert.match(appVue, /hasExistingUserProfile\(\)/)
  assert.match(appVue, /evaluateStartupPrompt/)
})

test('onboardingStore 运行时行为：openManual 步数钳制为 0，切服预落盘双服完成状态与默认收纳过期赛季防二次弹窗', async t => {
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

  // 3. 首次启动在国服选择切换到国际服并重启：先落盘双服已完成 + 默认仅收纳 puzzle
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
  assert.deepEqual(readFeatureModuleState(storage).disabledFeatureIds, ['puzzle'])

  // 4. 模拟切服重启进入国际服：evaluateStartupPrompt 直接跳过，绝不二次弹窗
  setActivePinia(createPinia())
  const restartedStore = useOnboardingStore()
  const secondPrompt = restartedStore.evaluateStartupPrompt({ storage, serverId: 'international' })
  assert.deepEqual(secondPrompt, { shouldShow: false, reason: 'already-completed' })
  assert.equal(restartedStore.visible, false)

  // 5. 反向测试：全新用户若从国际服切换到国服，也会在 featureModules:v1 中预收纳目标国服的 puzzle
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
  assert.deepEqual(readFeatureModuleState(reverseStorage).disabledFeatureIds, ['puzzle'])
})
