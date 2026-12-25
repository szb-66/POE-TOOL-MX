import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createPinia, setActivePinia } from 'pinia'
import {
  availableFeatureCatalog,
  availableNavigationFeatureCatalog,
  FEATURE_CATALOG,
  featureById,
  featureForRoute
} from '../src/features/featureCatalog.js'
import {
  migrateLegacyDisabledRecipeFeature,
  readFeatureModuleState
} from '../src/features/featureModuleRepository.js'
import { buildQuickCommandIndex, searchQuickCommands } from '../src/components/Layout/quickCommandIndex.js'
import { moduleHelpTopicsById, moduleTopicById } from '../src/domains/help/helpContent.js'
import { collectActiveTasks } from '../src/stores/globalActivity.js'
import { evaluateShopStatus } from '../src/domains/dashboard/dashboardStatus.js'
import { FEATURE_VIEW_COMPONENT_NAMES } from '../src/router/keepAlive.js'
import { normalizeChaosRecipeSettings, useChaosRecipeStore } from '../src/stores/chaosRecipe.js'
import { useFeatureModulesStore } from '../src/stores/featureModules.js'
import { electronApi } from '../src/api/electron.js'
import { serverContext } from '../shared/serverMode.js'

const readRepo = rel => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

function withMemoryStorage(t, initial = {}) {
  const prev = globalThis.localStorage
  const map = new Map(Object.entries(initial))
  const storage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    clear: () => map.clear()
  }
  globalThis.localStorage = storage
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return { storage, map }
}

test('侧边栏目录移除独立配方入口，旧路由映射到存取模块且页面文件已清理', () => {
  assert.equal(existsSync(new URL('../src/domains/shop/RecipeView.vue', import.meta.url)), false)
  assert.equal(FEATURE_CATALOG.some(item => item.id === 'recipe'), false)
  assert.equal(availableFeatureCatalog().some(item => item.id === 'recipe'), false)
  assert.equal(availableNavigationFeatureCatalog().some(item => item.id === 'recipe' || item.label === '配方'), false)
  assert.equal(featureById('recipe'), null)
  assert.equal(Object.hasOwn(FEATURE_VIEW_COMPONENT_NAMES, 'recipe'), false)

  // /recipe 与 /shop 均归属 bag 功能门禁
  assert.equal(featureForRoute('/bag')?.id, 'bag')
  assert.equal(featureForRoute('/recipe')?.id, 'bag')
  assert.equal(featureForRoute('/shop')?.id, 'bag')

  // 路由重定向到存取 → 取件并定位商店配方区
  const router = readRepo('src/router/index.js')
  assert.match(router, /path: '\/recipe',\s*redirect: \{ path: '\/bag', query: \{ tab: 'pickup', section: 'recipe' \}, replace: true \}/)
  assert.match(router, /path: '\/shop',\s*redirect: \{ path: '\/bag', query: \{ tab: 'pickup', section: 'recipe' \}, replace: true \}/)
  assert.doesNotMatch(readRepo('src/router/pageLoaders.js'), /'\/recipe'|RecipeView\.vue/)
})

test('速搜关键词（配方/混沌配方/商店配方/pf/recipe/chaos）均直达存取取件页签商店配方区', () => {
  const cnCommands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    disabledFeatureIds: [],
    capabilities: serverContext('cn').capabilities,
    serverId: 'cn'
  })

  for (const query of ['配方', '混沌配方', '商店配方', '商城配方', 'pf', 'peifang', 'recipe', 'chaos']) {
    const top = searchQuickCommands(cnCommands, query)[0]
    assert.ok(top, `速搜「${query}」应有匹配结果`)
    assert.equal(top.id, 'feature:bag-recipe', `速搜「${query}」首位应为商店配方取件`)
    assert.equal(top.route, '/bag?tab=pickup&section=recipe')
    assert.deepEqual(top.action, { type: 'navigate', path: '/bag?tab=pickup&section=recipe' })
  }

  // 当存取模块被停用时，速搜商店配方支持一键添加存取模块并直达取件配方区
  const disabledBagCommands = buildQuickCommandIndex({
    catalog: availableFeatureCatalog(),
    disabledFeatureIds: ['bag'],
    capabilities: serverContext('cn').capabilities,
    serverId: 'cn'
  })
  const disabledHit = searchQuickCommands(disabledBagCommands, '混沌配方')[0]
  assert.equal(disabledHit?.id, 'feature:bag-recipe')
  assert.equal(disabledHit?.disabledFeature, true)
  assert.deepEqual(disabledHit?.action, {
    type: 'enable-and-navigate',
    featureId: 'bag',
    path: '/bag?tab=pickup&section=recipe'
  })
})

test('活跃任务栏、首页看板与服务提示均指向存取取件商店配方区', () => {
  const tasks = collectActiveTasks({
    chaosRecipe: { settings: { enabled: true }, automation: { status: 'running' } }
  })
  const task = tasks.find(item => item.id === 'chaos-recipe')
  assert.ok(task)
  assert.deepEqual(task.route, { path: '/bag', query: { tab: 'pickup', section: 'recipe' } })

  const status = evaluateShopStatus({
    authenticated: true,
    league: 'S30',
    selectedTabCount: 1,
    snapshot: {},
    enabled: false,
    activeRecipeLabel: '混沌石',
    activeRecipeKind: 'set',
    fullSetCount: 2,
    rewardTotal: 4
  })
  assert.equal(status.route, '/bag?tab=pickup&section=recipe')

  const dashboard = readRepo('src/domains/dashboard/useDashboard.js')
  assert.match(dashboard, /shop:\s*'bag'/)
  assert.doesNotMatch(dashboard, /shop:\s*'recipe'|router\.push\('\/recipe'\)/)

  const service = readRepo('src/utils/chaosRecipeService.js')
  assert.match(service, /存取 → 取件/)
})

test('存取页帮助抽屉合并商店配方说明且移除独立配方页面级帮助', () => {
  assert.equal(moduleTopicById('recipe'), null)
  assert.deepEqual(moduleHelpTopicsById('recipe'), [])

  const bagTopics = moduleHelpTopicsById('bag')
  assert.ok(bagTopics.some(topic => topic.id === 'module-bag-shop-recipe'), '存取帮助抽屉应包含商店配方专题')
  const combinedText = bagTopics
    .map(topic => [
      topic.title,
      topic.summary,
      ...(topic.blocks || []).map(b => Array.isArray(b.items) ? b.items.join(' ') : String(b.text || ''))
    ].join(' '))
    .join('\n')
  assert.match(combinedText, /商店配方取件/)
  assert.match(combinedText, /共享取件浮窗/)
  assert.match(combinedText, /仓库快照/)
  assert.match(combinedText, /文件夹内/)
})

test('存取取件页签集成配方面板、路由定位高亮、共享仓库网格与取件浮窗复位', () => {
  const bagView = readRepo('src/domains/bag/BagView.vue')
  const panel = readRepo('src/domains/shop/ChaosRecipePanel.vue')

  assert.match(bagView, /data-bag-section="recipe"[\s\S]*<ChaosRecipePanel\s+@locate-grid-calibration="focusBagSection\('stash-grid-calibration'\)"/)
  assert.match(bagView, /data-bag-section="stash-grid-calibration"/)
  assert.match(bagView, /共享取件浮窗[\s\S]*resetPickupControlOverlayPosition/)
  assert.match(bagView, /停止商店配方/)
  assert.match(bagView, /route\.query\.section/)
  assert.match(bagView, /route\.query\.tab/)
  assert.match(bagView, /onActivated\(\(\) => \{\s*syncRouteTabAndSection\(\)/)

  // 商店配方面板不再重复渲染 StashGridConfigurationField，而是复用上方共享网格校准并支持一键定位
  assert.doesNotMatch(panel, /<StashGridConfigurationField\b/)
  assert.match(panel, /locate-grid-calibration/)
  assert.match(panel, /前往网格校准/)
  assert.match(panel, /刷新仓库并计算/)
  assert.match(panel, /toggleEnabled/)
})

test('配方持久化配置、bag 模块开关门禁与悬浮按钮运行时同步零回归', async t => {
  const { map } = withMemoryStorage(t, {
    chaosRecipeSettings: JSON.stringify({
      enabled: true,
      selectedTabIds: ['tab-1', 'tab-2'],
      includeIdentified: true,
      activeRecipeId: 'chromatic',
      targetSetCount: 3,
      controlOverlayOffset: { x: 240, y: 120 },
      tabFolderStates: { S30: { 'tab-1': true } }
    })
  })

  // 既有配置规范化零丢失
  const normalized = normalizeChaosRecipeSettings(JSON.parse(map.get('chaosRecipeSettings')))
  assert.equal(normalized.enabled, true)
  assert.deepEqual(normalized.selectedTabIds, ['tab-1', 'tab-2'])
  assert.equal(normalized.includeIdentified, true)
  assert.equal(normalized.activeRecipeId, 'chromatic')
  assert.equal(normalized.targetSetCount, 3)
  assert.deepEqual(normalized.controlOverlayOffset, { x: 240, y: 120 })
  assert.deepEqual(normalized.tabFolderStates, { S30: { 'tab-1': true } })

  // syncRuntime 使用 bag 模块门禁而非已移除的 recipe 模块
  setActivePinia(createPinia())
  const featureStore = useFeatureModulesStore()
  const chaosStore = useChaosRecipeStore()
  const originalUpdateRuntime = electronApi.chaosRecipe.updateRuntime
  const payloads = []
  electronApi.chaosRecipe.updateRuntime = async payload => {
    payloads.push(payload)
    return { success: true, data: { enabled: payload.enabled } }
  }
  t.after(() => { electronApi.chaosRecipe.updateRuntime = originalUpdateRuntime })

  assert.equal(featureStore.isEnabled('bag'), true)
  await chaosStore.syncRuntime({ enabled: true })
  assert.equal(payloads.at(-1)?.enabled, true, '存取模块启用时商店配方控制浮窗应正常启用')

  featureStore.disable('bag')
  await chaosStore.syncRuntime({ enabled: true })
  assert.equal(payloads.at(-1)?.enabled, false, '存取模块停用时商店配方控制浮窗应随之停用')

  // installFeatureRuntime 已将配方运行时挂入 bag 生命周期且与本地 bag 启动解耦
  const runtimeSrc = readRepo('src/features/installFeatureRuntime.js')
  assert.match(runtimeSrc, /setFeatureDisposer\('bag-chaos-recipe',\s*chaosStore\.listenAutomation\(\)\)/)
  assert.match(runtimeSrc, /chaosStore\.initializeRuntime\(\{ preserveEnabledOnFailure: true \}\)/)
  assert.doesNotMatch(runtimeSrc, /async function attachRecipe\(/)
})

test('P1-2 回归：老用户禁用 recipe 且启用 bag 时，一次性迁移关闭双服 chaosRecipeSettings.enabled 且不阻断后续手动开启', async t => {
  const { storage, map } = withMemoryStorage(t, {
    'featureModules:v1': JSON.stringify({
      version: 1,
      disabledFeatureIds: ['recipe', 'puzzle'],
      featureOrder: ['bag', 'recipe', 'items']
    }),
    chaosRecipeSettings: JSON.stringify({
      enabled: true,
      selectedTabIds: ['tab-1'],
      activeRecipeId: 'chaos',
      targetSetCount: 2
    }),
    'server:international:chaosRecipeSettings': JSON.stringify({
      enabled: true,
      selectedTabIds: ['intl-tab-1'],
      activeRecipeId: 'regal'
    })
  })

  setActivePinia(createPinia())
  const featureStore = useFeatureModulesStore()
  const chaosStore = useChaosRecipeStore()

  // 1. 升级迁移后：双服 enabled 均置为 false，其余业务配置完整保留，且 featureModules:v1 已清理已废弃的 recipe ID
  assert.equal(chaosStore.settings.enabled, false, '老用户原禁用 recipe 时，升级后不得静默开启商店配方浮窗')
  assert.deepEqual(chaosStore.settings.selectedTabIds, ['tab-1'])
  assert.equal(chaosStore.settings.targetSetCount, 2)
  const persistedCn = JSON.parse(map.get('chaosRecipeSettings'))
  const persistedIntl = JSON.parse(map.get('server:international:chaosRecipeSettings'))
  assert.equal(persistedCn.enabled, false)
  assert.equal(persistedIntl.enabled, false)
  assert.deepEqual(persistedIntl.selectedTabIds, ['intl-tab-1'])

  const persistedModules = JSON.parse(map.get('featureModules:v1'))
  assert.deepEqual(persistedModules.disabledFeatureIds, ['puzzle'])
  assert.deepEqual(persistedModules.featureOrder, ['bag', 'items'])
  assert.equal(featureStore.isEnabled('bag'), true)

  // 2. 再次运行迁移完全幂等；用户后续手动开启商店配方可正常持久化并在重启后保持开启
  assert.deepEqual(migrateLegacyDisabledRecipeFeature(storage), { migrated: false, disabledChaosRecipe: false })
  const originalUpdateRuntime = electronApi.chaosRecipe.updateRuntime
  const payloads = []
  electronApi.chaosRecipe.updateRuntime = async payload => {
    payloads.push(payload)
    return { success: true, data: { enabled: payload.enabled } }
  }
  t.after(() => { electronApi.chaosRecipe.updateRuntime = originalUpdateRuntime })

  await chaosStore.setEnabled(true, { configurationGuideBypass: true })
  assert.equal(chaosStore.settings.enabled, true)
  assert.equal(payloads.at(-1)?.enabled, true)
  assert.equal(JSON.parse(map.get('chaosRecipeSettings')).enabled, true)

  // 模拟重启重建 Pinia Store：不再被重复迁移关闭
  setActivePinia(createPinia())
  const reloadedChaosStore = useChaosRecipeStore()
  assert.equal(reloadedChaosStore.settings.enabled, true)
})

test('P1-2 回归：老用户仅禁用 bag（未禁用 recipe）时，保持停用并在重新启用 bag 后恢复可用', async t => {
  const { map } = withMemoryStorage(t, {
    'featureModules:v1': JSON.stringify({
      version: 1,
      disabledFeatureIds: ['bag']
    }),
    chaosRecipeSettings: JSON.stringify({
      enabled: true,
      selectedTabIds: ['tab-1'],
      activeRecipeId: 'chaos'
    })
  })

  setActivePinia(createPinia())
  const featureStore = useFeatureModulesStore()
  const chaosStore = useChaosRecipeStore()
  const originalUpdateRuntime = electronApi.chaosRecipe.updateRuntime
  const payloads = []
  electronApi.chaosRecipe.updateRuntime = async payload => {
    payloads.push(payload)
    return { success: true, data: { enabled: payload.enabled } }
  }
  t.after(() => { electronApi.chaosRecipe.updateRuntime = originalUpdateRuntime })

  // bag 禁用期间：本地持久化开关不丢失，但运行态被门禁关闭
  assert.equal(featureStore.isEnabled('bag'), false)
  assert.equal(chaosStore.settings.enabled, true)
  assert.equal(JSON.parse(map.get('chaosRecipeSettings')).enabled, true)
  await chaosStore.syncRuntime()
  assert.equal(payloads.at(-1)?.enabled, false)

  // 重新启用 bag 后：商店配方立即恢复可用
  featureStore.enable('bag')
  assert.equal(featureStore.isEnabled('bag'), true)
  await chaosStore.syncRuntime()
  assert.equal(payloads.at(-1)?.enabled, true)
  assert.deepEqual(readFeatureModuleState(globalThis.localStorage).disabledFeatureIds, [])
})

test('P2-1 / P2-2 / P2-3 回归：一次性 section 清理、bag 启动与配方网络解耦及速搜文案准确', async () => {
  // P2-1：BagView 消费一次性 section 后通过 router.replace 清理 section，保留 tab=pickup 便于重复定位
  const bagView = readRepo('src/domains/bag/BagView.vue')
  assert.match(bagView, /focusBagSection\(rawSection\)[\s\S]*delete nextQuery\.section[\s\S]*router\.replace\(\{ path: '\/bag', query: nextQuery \}\)/)

  // P2-3：速搜点击子入口启用父模块时提示实际添加的模块名（存取）而非子入口名
  const palette = readRepo('src/components/Layout/QuickCommandPalette.vue')
  assert.match(palette, /const featureLabel = featureStore\.catalog\.find\(item => item\.id === action\.featureId\)\?\.label \|\| command\.title/)
  assert.match(palette, /已添加「\$\{featureLabel\}」模块并打开\$\{command\.title\}/)

  // P2-2：商店配方账号/网络恢复失败时，不得将本地 bag 启动事件标记为 failed，且本地 bag 不等待 waitForAccount
  const events = []
  let releaseAccount = null
  const waitForAccount = () => new Promise(resolve => { releaseAccount = resolve })
  const scope = {
    currentServer: serverContext('cn'),
    electronApi: { chaosRecipe: { stopAutomation: async () => ({ success: true }), closeOverlay: async () => ({ success: true }) } },
    initBagAutomation: async () => ({ success: true }),
    useBagStore: () => ({ isStashing: false }),
    useStashPickupStore: () => ({ running: false, listen: () => () => {}, initializeRuntime: async () => ({ success: true }) }),
    useJunfengStore: () => ({ running: false, listen: () => () => {}, initializeRuntime: async () => ({ success: true }) }),
    useBestiaryStore: () => ({ running: false, listen: () => () => {}, initializeRuntime: async () => ({ success: true }) }),
    useChaosRecipeStore: () => ({
      automation: { status: 'idle' },
      listenAutomation: () => () => {},
      initializeRuntime: async () => ({ success: false, error: '官网接口超时' }),
      syncRuntime: async () => ({ success: true })
    }),
    useFeatureModulesStore: () => ({ enabledFeatures: [{ id: 'bag' }], isEnabled: id => id === 'bag' }),
    registerFeatureRuntimeAdapter: () => () => {},
    setFeatureShortcutSynchronizer() {},
    reportFeatureStartupEvent: (id, status) => events.push([id, status]),
    ...Object.fromEntries(['useBatchCraftingStore', 'useCombatStore', 'useMapMechanicRollerStore', 'usePriceCheckStore', 'usePuzzleStore', 'useScriptStore', 'useStoryStore', 'useFaustusStore', 'useMapTrackerStore'].map(name => [name, () => ({})]))
  }
  const installText = readRepo('src/features/installFeatureRuntime.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace('export function installFeatureRuntime', 'function installFeatureRuntime')
  vm.runInNewContext(`${installText}\nglobalThis.install = installFeatureRuntime`, scope)

  const initPromise = scope.install({ router: {} }).initialize({ waitForAccount })
  // 等待微任务，确认 bag 已在 waitForAccount 释放前完成 ready
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, [['bag', 'started'], ['bag', 'ready']])
  releaseAccount()
  const warnings = await initPromise
  assert.deepEqual(events, [['bag', 'started'], ['bag', 'ready'], ['recipe', 'started'], ['recipe', 'failed']])
  assert.deepEqual(JSON.parse(JSON.stringify(warnings)), [{ name: 'recipe', error: '官网接口超时' }])
})
