import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { serverContext } from '../shared/serverMode.js'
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

  // 国服：stash-valuation 不支持，不应进入 disabledFeatureIds；puzzle 默认不在任何包中，应进入 disabledFeatureIds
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
  assert.equal(cnDisabled.includes('stash-valuation'), false, '国服不支持 stash-valuation，应自动过滤')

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

  // 国服不展示不支持的 stash-valuation 和国际服专属 /localization
  assert.equal(cnCommands.some(item => item.id === 'feature:stash-valuation'), false)
  assert.equal(cnCommands.some(item => item.id === 'feature:localization'), false)

  // 国际服包含 /localization
  const intlCommands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    capabilities: serverContext('international').capabilities,
    serverId: 'international'
  })
  assert.equal(intlCommands.some(item => item.route === '/localization'), true)

  // 校验全部约定设置锚点契约
  const expectedAnchors = [
    'general:server-mode',
    'general:appearance',
    'general:account',
    'general:shortcuts',
    'general:onboarding',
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

  // 契约 2：新手向导瘦身为 2 步自检（确认区服 + 急停/窗口/Client.txt）、重新打开事件与不可清空急停键
  assert.match(wizard, /exile-open-onboarding/)
  assert.match(wizard, /<KeyCaptureInput[\s\S]*?:allow-empty="false"/)
  assert.match(wizard, /tab: 'general', section: 'account'/)
  assert.match(wizard, /Steam 版支持一键汉化与市集翻译（官网客户端暂不支持）/)
  assert.match(wizard, /Client\.txt/)
  assert.doesNotMatch(wizard, /PLAYSTYLE_PACKS/)

  // 契约 4：老用户静默跳过逻辑不触碰侧边栏配置
  assert.match(store, /skippedReason: 'existing-user'/)

  // 侧边栏动态按 group 分组、速搜入口与无 Filled 图标约束
  assert.match(sidebar, /FEATURE_GROUPS/)
  assert.match(sidebar, /isGroupStart/)
  assert.doesNotMatch(sidebar, /\['items', 'tools'\]\.includes/)
  assert.match(sidebar, /exile-open-command-palette/)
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
