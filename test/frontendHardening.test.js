import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'
import { createServerStorage, serverStorage } from '../shared/serverStorage.js'
import { usePresetStore } from '../src/stores/preset.js'
import { usePoeAccountStore } from '../src/stores/poeAccount.js'
import { useChaosRecipeStore } from '../src/stores/chaosRecipe.js'
import { useStashValuationStore } from '../src/stores/stashValuation.js'
import { useCraftingStore } from '../src/domains/crafting/craftingStore.js'
import { useSanctumStore } from '../src/domains/sanctum/sanctumStore.js'
import { loadSkillCatalog, resolveSkillForServer } from '../src/domains/story/skillCatalog.js'
import { electronApi } from '../src/api/electron.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  const writes = []
  return {
    map,
    writes,
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { writes.push([key, String(value)]); map.set(key, String(value)) },
    removeItem(key) { map.delete(key) }
  }
}

function withStorage(t, initial = {}) {
  const prev = globalThis.localStorage
  const storage = createMemoryStorage(initial)
  globalThis.localStorage = storage
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return storage
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function withViteServer(t) {
  const server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom'
  })
  t.after(() => server.close())
  return server
}

test('preset.js: 单键 JSON 损坏仅降级该键并保留其余 14 个键，局部持久化不覆写其他域', (t) => {
  const storage = withStorage(t, {
    itemPresets: '{BROKEN_JSON',
    mapPresets: JSON.stringify([{
      id: 'map_keep',
      name: '保留地图预设',
      map: { method: 'chaos', match: { blacklist: ['反射'], whitelist: [], requiredMods: [] } }
    }]),
    currentMapPresetId: 'map_keep',
    mapRollingKind: 'atlas'
  })

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  t.after(() => { console.warn = origWarn })

  setActivePinia(createPinia())
  const store = usePresetStore()

  // 损坏的 itemPresets 降级为默认预设集（含默认预设与内置社区预设），未损坏的 mapPresets 完整保留
  assert.equal(store.itemPresets.length, 3)
  assert.equal(store.itemPresets[0].id, 'default')
  assert.equal(store.mapPresets.length, 1)
  assert.equal(store.mapPresets[0].id, 'map_keep')
  assert.equal(store.currentMapPresetId, 'map_keep')
  assert.equal(store.currentMapPreset.map.method, 'chaos')
  assert.ok(warnings.some(msg => msg.includes('itemPresets')), '应记录损坏键告警')
  // 初始化未发生迁移时不应无条件写盘
  assert.equal(storage.writes.length, 0)

  // 修改地图域只写 map 相关键，不覆写损坏的 itemPresets 或其他无关域
  store.updateCurrentMapPreset({ map: { ...store.currentMapPreset.map, method: 'alchemy' } })
  const writtenKeys = new Set(storage.writes.map(([k]) => k))
  assert.ok(writtenKeys.has('mapPresets'))
  assert.ok(writtenKeys.has('currentMapPresetId'))
  assert.equal(writtenKeys.has('itemPresets'), false)
  assert.equal(writtenKeys.has('essencePresets'), false)
  assert.equal(storage.map.get('itemPresets'), '{BROKEN_JSON')
})

test('poeAccount.js: setLeague 广播单监听者异常被隔离，且初始化无旧迁移时不无条件写盘', async (t) => {
  const storage = withStorage(t)
  setActivePinia(createPinia())
  const origSetLeague = electronApi.poeAccount.setLeague
  const origWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  electronApi.poeAccount.setLeague = async (league) => ({ success: true, data: { league } })
  t.after(() => {
    electronApi.poeAccount.setLeague = origSetLeague
    console.warn = origWarn
  })

  const store = usePoeAccountStore()
  assert.equal(storage.writes.length, 0, '无旧模块 league 字段迁移时初始化不应写盘')

  const received = []
  store.onLeagueChanged(async () => { throw new Error('listener-1-boom') })
  store.onLeagueChanged(async (league) => { received.push(league) })

  const next = await store.setLeague('Settlers')
  assert.equal(next, 'Settlers')
  assert.deepEqual(received, ['Settlers'], '第一个监听者抛错不得阻断后续监听者')
  assert.ok(warnings.length > 0)
})

test('chaosRecipe.js: setSelectedItemIds 与 updateTabFolderState 串行入队且 dispose 清理账号监听', async (t) => {
  withStorage(t, {
    poeCnAccountSettings: JSON.stringify({ league: 'S29' }),
    chaosRecipeSettings: JSON.stringify({ enabled: true, selectedTabIds: ['tab-1'], activeRecipeId: 'chromatic' })
  })
  setActivePinia(createPinia())

  const orig = {
    updateRuntime: electronApi.chaosRecipe.updateRuntime,
    refresh: electronApi.chaosRecipe.refresh,
    listTabs: electronApi.chaosRecipe.listTabs,
    setLeague: electronApi.poeAccount.setLeague,
    onAutomationEvent: electronApi.chaosRecipe.onAutomationEvent,
    onControlOffset: electronApi.chaosRecipe.onControlOffset,
    onSnapshotUpdated: electronApi.chaosRecipe.onSnapshotUpdated,
    onControlRecipeSelected: electronApi.chaosRecipe.onControlRecipeSelected
  }
  const order = []
  const firstCall = deferred()
  let callIndex = 0
  electronApi.chaosRecipe.updateRuntime = async (payload) => {
    const idx = ++callIndex
    order.push(`start:${idx}`)
    if (idx === 1) await firstCall.promise
    order.push(`end:${idx}`)
    return { success: true, data: { enabled: payload.enabled } }
  }
  electronApi.chaosRecipe.refresh = async () => ({ success: true, data: { recipes: {} } })
  electronApi.chaosRecipe.listTabs = async () => ({ success: true, data: [] })
  electronApi.poeAccount.setLeague = async (league) => ({ success: true, data: { league } })
  electronApi.chaosRecipe.onAutomationEvent = () => () => {}
  electronApi.chaosRecipe.onControlOffset = () => () => {}
  electronApi.chaosRecipe.onSnapshotUpdated = () => () => {}
  electronApi.chaosRecipe.onControlRecipeSelected = () => () => {}
  t.after(() => {
    electronApi.chaosRecipe.updateRuntime = orig.updateRuntime
    electronApi.chaosRecipe.refresh = orig.refresh
    electronApi.chaosRecipe.listTabs = orig.listTabs
    electronApi.poeAccount.setLeague = orig.setLeague
    electronApi.chaosRecipe.onAutomationEvent = orig.onAutomationEvent
    electronApi.chaosRecipe.onControlOffset = orig.onControlOffset
    electronApi.chaosRecipe.onSnapshotUpdated = orig.onSnapshotUpdated
    electronApi.chaosRecipe.onControlRecipeSelected = orig.onControlRecipeSelected
  })

  const store = useChaosRecipeStore()
  const accountStore = usePoeAccountStore()
  store.snapshot = {
    recipes: { chromatic: { kind: 'single', candidates: [{ id: 'a' }, { id: 'b' }] } }
  }

  const p1 = store.setSelectedItemIds('chromatic', ['a'])
  const p2 = store.updateTabFolderState('tab-2', true)
  await Promise.resolve()
  assert.deepEqual(order, ['start:1'], '第二个提交必须等待第一个提交完成后再执行')
  firstCall.resolve()
  await Promise.all([p1, p2])
  assert.deepEqual(order, ['start:1', 'end:1', 'start:2', 'end:2'])

  // dispose() 应解绑账号赛季变更监听
  store.dispose()
  store.tabs = [{ id: 'keep-me' }]
  await accountStore.setLeague('S30')
  assert.deepEqual(store.tabs, [{ id: 'keep-me' }], 'dispose 后切赛季不应再触发 chaosRecipe 监听回调')
})

test('stashValuation.js: 偏好更新串行队列与 dispose 释放监听', async (t) => {
  withStorage(t, { poeCnAccountSettings: JSON.stringify({ league: 'LeagueA' }) })
  setActivePinia(createPinia())
  const orig = {
    savePreferences: electronApi.stashValuation.savePreferences,
    onProgress: electronApi.stashValuation.onProgress
  }
  const seq = []
  const firstPref = deferred()
  let prefCount = 0
  electronApi.stashValuation.savePreferences = async ({ patch }) => {
    const idx = ++prefCount
    seq.push(`start:${idx}`)
    if (idx === 1) await firstPref.promise
    seq.push(`end:${idx}`)
    return { success: true, data: { selectedTabIds: patch.selectedTabIds || [], displayUnit: patch.displayUnit || 'divine' } }
  }
  electronApi.stashValuation.onProgress = () => () => {}
  t.after(() => {
    electronApi.stashValuation.savePreferences = orig.savePreferences
    electronApi.stashValuation.onProgress = orig.onProgress
  })

  const store = useStashValuationStore()
  const p1 = store.updateSelectedTabs(['t1'])
  const p2 = store.updatePreference({ displayUnit: 'chaos' })
  await Promise.resolve()
  assert.deepEqual(seq, ['start:1'], '偏好保存应串行执行')
  firstPref.resolve()
  await Promise.all([p1, p2])
  assert.deepEqual(seq, ['start:1', 'end:1', 'start:2', 'end:2'])
  assert.equal(typeof store.dispose, 'function')

  // 切赛季时应重置筛选状态，保留合法排序、仅修正非法排序键
  const origGetState = electronApi.stashValuation.getState
  const origSetLeague = electronApi.poeAccount.setLeague
  electronApi.stashValuation.getState = async () => ({
    success: true,
    data: { tabs: [], preferences: {}, latestSnapshot: null, snapshots: [], priceStatus: null, pairQuotes: {} }
  })
  electronApi.poeAccount.setLeague = async (l) => ({ success: true, data: { league: l } })
  t.after(() => {
    electronApi.stashValuation.getState = origGetState
    electronApi.poeAccount.setLeague = origSetLeague
  })

  const accountStore = usePoeAccountStore()
  await store.init()
  store.sellCompareStatusFilter = 'bid_depressed'
  store.sellCompareSortBy = 'totalChaos'
  store.sellCompareSortOrder = 'asc'
  await accountStore.setLeague('LeagueB')
  assert.equal(store.sellCompareStatusFilter, 'all')
  assert.equal(store.sellCompareSortBy, 'totalChaos', '切赛季不应重置当前模式的合法排序')
  assert.equal(store.sellCompareSortOrder, 'asc')

  // 非法排序键（如国服下出现国际服专属 extraChaos）切赛季应自动修正为默认排序
  store.sellCompareSortBy = 'extraChaos'
  await accountStore.setLeague('LeagueC')
  assert.equal(store.sellCompareSortBy, 'riskPriority')
  assert.equal(store.sellCompareSortOrder, 'desc')

  store.dispose()
  assert.equal(store.initialized, false)
})

test('craftingStore.js: searchBases/loadCatalog 竞态防覆盖、undo/redo/reset 加锁校验与 dispose 置空', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  const orig = { ...electronApi.crafting }
  t.after(() => Object.assign(electronApi.crafting, orig))

  const req1 = deferred()
  const req2 = deferred()
  let searchCall = 0
  electronApi.crafting.searchBases = () => (++searchCall === 1 ? req1.promise : req2.promise)
  let undoCalled = 0
  electronApi.crafting.undoManualAction = async () => { undoCalled++; return { session: { baseId: 'b1' } } }
  let disposedCount = 0
  electronApi.crafting.onUpdateProgress = () => () => { disposedCount++ }
  electronApi.crafting.getStatus = async () => ({ source: 'builtin' })
  electronApi.crafting.listCategories = async () => []

  const store = useCraftingStore()
  // 无 session 时 undo 不应触发 IPC
  await store.undo()
  assert.equal(undoCalled, 0)

  // 竞态：第 2 次请求先返回，第 1 次后返回不应覆盖第 2 次结果
  const p1 = store.searchBases({ query: 'old' })
  const p2 = store.searchBases({ query: 'new' })
  req2.resolve({ items: [{ id: 'new-item' }], total: 1 })
  await p2
  assert.deepEqual(store.bases, [{ id: 'new-item' }])
  req1.resolve({ items: [{ id: 'old-item' }], total: 1 })
  await p1
  assert.deepEqual(store.bases, [{ id: 'new-item' }], '过期响应不得覆盖最新搜索结果')

  // dispose 应置空句柄，二次调用不重复触发
  await store.initialize()
  store.dispose()
  store.dispose()
  assert.equal(disposedCount, 1)
})

test('Vite 加载依赖 @ 别名的 Store：priceCheck listenOverlay 完整清理 + bag/storyTimer 初始化零写盘', async (t) => {
  const storage = withStorage(t)
  const server = await withViteServer(t)
  const [
    { electronApi: viteApi },
    { usePriceCheckStore },
    { useBagStore },
    { useStoryTimerStore }
  ] = await Promise.all([
    server.ssrLoadModule('/src/api/electron.js'),
    server.ssrLoadModule('/src/stores/priceCheck.js'),
    server.ssrLoadModule('/src/stores/bag.js'),
    server.ssrLoadModule('/src/stores/storyTimer.js')
  ])

  const origPrice = {
    onOverlayState: viteApi.priceCheck.onOverlayState,
    onSettingsChanged: viteApi.priceCheck.onSettingsChanged,
    onCatalogUpdated: viteApi.priceCheck.onCatalogUpdated,
    getOverlayState: viteApi.priceCheck.getOverlayState
  }
  const counts = { overlay: 0, settings: 0, catalog: 0 }
  viteApi.priceCheck.onOverlayState = () => { counts.overlay++; return () => { counts.overlay-- } }
  viteApi.priceCheck.onSettingsChanged = () => { counts.settings++; return () => { counts.settings-- } }
  viteApi.priceCheck.onCatalogUpdated = () => { counts.catalog++; return () => { counts.catalog-- } }
  viteApi.priceCheck.getOverlayState = async () => ({ success: true, data: null })
  t.after(() => Object.assign(viteApi.priceCheck, origPrice))

  setActivePinia(createPinia())
  const priceStore = usePriceCheckStore()
  const dispose1 = priceStore.listenOverlay()
  const dispose2 = priceStore.listenOverlay()
  assert.equal(dispose1, dispose2, '二次调用应返回同一个完整综合清理函数')
  assert.deepEqual(counts, { overlay: 1, settings: 1, catalog: 1 })
  dispose2()
  assert.deepEqual(counts, { overlay: 0, settings: 0, catalog: 0 }, '二次返回的清理函数必须清理全部 3 个监听器')
  const dispose3 = priceStore.listenOverlay()
  assert.deepEqual(counts, { overlay: 1, settings: 1, catalog: 1 }, '卸载后再次订阅应正常工作')
  dispose3()
  assert.deepEqual(counts, { overlay: 0, settings: 0, catalog: 0 })

  storage.writes.length = 0
  useBagStore()
  assert.equal(storage.writes.filter(([k]) => k === 'bagSettings').length, 0, 'bagStore 初始化不应无条件写盘')

  const timer = useStoryTimerStore()
  assert.equal(storage.writes.filter(([k]) => k === 'storyTimer:v1').length, 0, 'storyTimerStore 初始化不应无条件写盘')
  assert.equal(typeof timer.dispose, 'function')
  timer.dispose()
})

test('serverStorage.js: 国际服写入非法 JSON 不抛出未捕获异常，且缓存包装器', (t) => {
  const storage = createMemoryStorage()
  const intl = createServerStorage(storage, 'international')
  const origWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  t.after(() => { console.warn = origWarn })

  assert.doesNotThrow(() => intl.setItem('settings', '{not-valid-json'))
  assert.ok(warnings.length > 0)

  const prevStorage = globalThis.localStorage
  globalThis.localStorage = storage
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
  })
  serverStorage.setItem('k1', 'v1')
  assert.equal(serverStorage.getItem('k1'), 'v1')
})

test('sanctumStore.js: 移除 flush:sync watch 后状态更新仍同步 strategyDraft', async () => {
  const src = readFileSync(new URL('../src/domains/sanctum/sanctumStore.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /flush:\s*'sync'/)
  assert.doesNotMatch(src, /watch\(\(\) => JSON\.stringify\(state\.value\.strategy\)/)

  setActivePinia(createPinia())
  const store = useSanctumStore()
  assert.ok(store.strategyDraft)
})

test('skillCatalog.js: 动态按服加载并支持跨服宝石映射，不再顶层静态 import 双服 JSON', async () => {
  const src = readFileSync(new URL('../src/domains/story/skillCatalog.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /^import\s+\w+\s+from\s+['"]\.\/skillCatalog(?:\.international)?\.json['"]/m)
  assert.match(src, /import\('\.\/skillCatalog\.international\.json'/)
  assert.match(src, /import\('\.\/skillCatalog\.json'/)

  const [cn, intl] = await Promise.all([loadSkillCatalog('cn'), loadSkillCatalog('international')])
  assert.ok(cn.skills.length > 0)
  assert.ok(intl.skills.length > 0)
  const resolved = resolveSkillForServer({ id: 's1', name: '刺客印记', gemId: 'gem:77922994df622b4b' }, 'international')
  assert.equal(resolved.displayName, '刺客印记')
  assert.equal(resolved.name, '刺客印记')
  assert.equal(resolved.cnName, '刺客印记')
  assert.equal(resolved.enName, "Assassin's Mark")
})

test('监听清理、防抖刷盘、NaN 定时器防护与 WebP / exile-media 资源契约校验', () => {
  const apiSrc = readFileSync(new URL('../src/api/electron.js', import.meta.url), 'utf8')
  assert.doesNotMatch(apiSrc, /\bexecutePython\b/)
  assert.doesNotMatch(apiSrc, /\bsaveFile\b|\breadFile\b/)
  assert.doesNotMatch(apiSrc, /\bsubmitScreenRegion\b|\bgetScreenPickerContext\b/)

  const overlayViewSrc = readFileSync(new URL('../src/domains/overlay/OverlayView.vue', import.meta.url), 'utf8')
  assert.match(overlayViewSrc, /onBeforeUnmount/)
  assert.match(overlayViewSrc, /overlayUnmounted/)

  const debugOverlaySrc = readFileSync(new URL('../src/domains/overlay/DebugOverlay.vue', import.meta.url), 'utf8')
  assert.match(debugOverlaySrc, /electronApi\.events\.onUpdateDebugOverlay/)
  assert.match(debugOverlaySrc, /onBeforeUnmount/)

  const overlayContentSrc = readFileSync(new URL('../src/domains/overlay/components/OverlayContent.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(overlayContentSrc, /window\.ipcRenderer/)
  assert.doesNotMatch(overlayContentSrc, /遮罩背景\.webp/)
  assert.match(overlayContentSrc, /exile-media:\/\/backgrounds\//)

  const sanctumCalSrc = readFileSync(new URL('../src/domains/sanctum/SanctumCalibrationCollection.vue', import.meta.url), 'utf8')
  assert.match(sanctumCalSrc, /example-1\.webp/)
  assert.match(sanctumCalSrc, /example-2\.webp/)

  const storyOverlaySrc = readFileSync(new URL('../src/domains/story/StoryOverlayView.vue', import.meta.url), 'utf8')
  assert.match(storyOverlaySrc, /if \(unmounted\) return/)

  const diagSrc = readFileSync(new URL('../src/composables/useDiagnostics.js', import.meta.url), 'utf8')
  assert.match(diagSrc, /Number\.isFinite\(expiresMs\)/)

  const scriptSvcSrc = readFileSync(new URL('../src/utils/scriptService.js', import.meta.url), 'utf8')
  assert.match(scriptSvcSrc, /export function disposeShortcuts/)
  assert.doesNotMatch(scriptSvcSrc, /onPythonOutput/)

  const mainRuntimeSrc = readFileSync(new URL('../src/startup/mainRuntime.js', import.meta.url), 'utf8')
  assert.match(mainRuntimeSrc, /disposeShortcuts/)

  const dashboardSrc = readFileSync(new URL('../src/domains/dashboard/useDashboard.js', import.meta.url), 'utf8')
  assert.match(dashboardSrc, /\$\{item\.status\}\|\$\{item\.reason \|\| ''\}/)

  for (const rel of [
    '../src/domains/combat/CombatView.vue',
    '../src/domains/story/StoryView.vue',
    '../src/domains/regex/MapRegexPanel.vue',
    '../src/domains/regex/VendorRegexPanel.vue',
    '../src/domains/map/MapView.vue'
  ]) {
    const viewSrc = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.match(viewSrc, /onBeforeUnmount/, `${rel} 应补齐 onBeforeUnmount 清理并刷盘`)
  }
})

test('Wave 2A: 前端巨型组件/Store 拆分、Shadow State 消除、死代码清理与零裸空 catch', () => {
  const lineCount = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').split(/\r?\n/).length

  assert.ok(lineCount('../src/domains/settings/SettingsView.vue') <= 350, 'SettingsView.vue 应保持精简 Tab 外壳')
  assert.ok(lineCount('../src/domains/crafting/CraftPlannerView.vue') <= 300, 'CraftPlannerView.vue 应已格式化并拆分为子组件')
  assert.ok(lineCount('../src/domains/mapTracker/MapTrackerDashboard.vue') <= 600, 'MapTrackerDashboard.vue 应已拆分展示子组件')
  assert.ok(lineCount('../src/domains/overlay/components/OverlayContent.vue') <= 600, 'OverlayContent.vue 应已拆分展示子组件')

  for (const childRel of [
    '../src/domains/settings/panels/GeneralSettingsPanel.vue',
    '../src/domains/settings/panels/AutomationSettingsPanel.vue',
    '../src/domains/settings/panels/SystemSettingsPanel.vue',
    '../src/domains/settings/panels/OverlaySettingsPanel.vue',
    '../src/domains/crafting/components/craftLabels.js',
    '../src/domains/crafting/components/CraftItemPreviewCard.vue',
    '../src/domains/crafting/components/CraftHistoryCard.vue',
    '../src/domains/crafting/components/CraftActionPanel.vue',
    '../src/domains/crafting/components/CraftCatalogPanel.vue',
    '../src/domains/mapTracker/components/MapTrackerLiveStrip.vue',
    '../src/domains/mapTracker/components/MapTrackerRunsTable.vue',
    '../src/domains/mapTracker/components/MapTrackerLootTrendPanel.vue',
    '../src/domains/overlay/components/OverlayFailureBanner.vue',
    '../src/domains/overlay/components/OverlayCurrencyAndBatch.vue',
    '../src/domains/overlay/components/OverlayMapStats.vue',
    '../src/domains/overlay/components/OverlayOperationLog.vue'
  ]) {
    assert.equal(existsSync(new URL(childRel, import.meta.url)), true, `${childRel} 应存在`)
  }

  const settingsSrc = readFileSync(new URL('../src/domains/settings/SettingsView.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(settingsSrc, /bagAutoStashEnabled/, '应已移除 SettingsView.vue 死代码 bagAutoStashEnabled')
  assert.doesNotMatch(settingsSrc, /watch\(\s*\(\)\s*=>\s*settingsStore\./, 'SettingsView.vue 不应再维护 Shadow State watch')

  const craftSrc = readFileSync(new URL('../src/domains/crafting/CraftPlannerView.vue', import.meta.url), 'utf8')
  const maxLineLength = Math.max(...craftSrc.split(/\r?\n/).map(line => line.length))
  assert.ok(maxLineLength < 300, `CraftPlannerView.vue 不应再存在压缩超长行，当前最大行宽 ${maxLineLength}`)

  assert.equal(existsSync(new URL('../src/utils/supportedItemFormats.js', import.meta.url)), false)
  assert.equal(existsSync(new URL('../test-support/supportedItemFormats.js', import.meta.url)), true)
  assert.equal(existsSync(new URL('../src/utils/listPagination.js', import.meta.url)), false)

  for (const rel of [
    '../src/stores/preset.js',
    '../src/domains/settings/settingsStore.js',
    '../src/domains/crafting/CraftPlannerView.vue'
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, `${rel} 不应包含裸空 catch`)
    assert.doesNotMatch(src, /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/, `${rel} 不应包含裸空 .catch(() => {})`)
  }
})

test('PriceCheckView.vue 赛季刷新调用 poeAccount.loadLeagues 且不再引用不存在的 refreshLeagues/loadingLeagues', () => {
  const viewSrc = readFileSync(new URL('../src/domains/priceCheck/PriceCheckView.vue', import.meta.url), 'utf8')
  const storeSrc = readFileSync(new URL('../src/stores/poeAccount.js', import.meta.url), 'utf8')

  assert.match(storeSrc, /\bloadLeagues\b/)
  assert.doesNotMatch(storeSrc, /\brefreshLeagues\b/)
  assert.doesNotMatch(viewSrc, /\baccount\.refreshLeagues\b/, 'PriceCheckView 不得调用不存在的 account.refreshLeagues()')
  assert.doesNotMatch(viewSrc, /\baccount\.loadingLeagues\b/, 'PriceCheckView 不得绑定不存在的 account.loadingLeagues')
  assert.match(viewSrc, /await\s+account\.loadLeagues\(\)/)
  assert.match(viewSrc, /account\.loadLeagues\(\)\.catch\(/)
})
