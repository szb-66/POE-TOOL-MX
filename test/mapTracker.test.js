import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { performance } from 'node:perf_hooks'
import * as mapTrackerValidation from '../electron/modules/ipc/mapTrackerValidation.js'
import { classifyArea } from '../electron/modules/mapTracker/areaCatalog.js'
import { sanitizeMapTrackerPatch, sanitizeMapTrackerQuery } from '../electron/modules/ipc/mapTrackerValidation.js'
import { createMapRun, normalizeMapTrackerSettings } from '../electron/modules/mapTracker/model.js'
import { MapTrackerRepository, atomicWrite, runsToCsv, writeJson } from '../electron/modules/mapTracker/repository.js'
import { MapTrackerService } from '../electron/modules/mapTracker/service.js'
import { MapTrackerStateMachine } from '../electron/modules/mapTracker/stateMachine.js'
import {
  CnPlaceholderPriceAdapter,
  CnPriceDbAdapter,
  InternationalPoeNinjaPriceAdapter,
  createMapTrackerPriceAdapter,
  trackedStashEventToValuationItem
} from '../electron/modules/mapTracker/priceAdapter.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import { createValuationBatchContext, matchSingleItem } from '../electron/modules/stashValuation/valuator.js'
import { buildDashboardSummary } from '../shared/mapTrackerDashboard.js'
import { localDateRangeToIso } from '../src/domains/mapTracker/formatters.js'

const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('地图目录优先使用中文名并安全分类未知地图', () => {
  assert.deepEqual(classifyArea('MapWorldsCemetery'), {
    version: 1, areaId: 'MapWorldsCemetery', areaName: '晨曦墓地', type: 'map', supported: true
  })
  assert.equal(classifyArea('MapWorldsSomeNewMap').areaName, 'Some New Map')
  assert.equal(classifyArea('MapWorldsSomeNewMap').type, 'map')
  assert.equal(classifyArea('UnrelatedArea').supported, false)
})

test('地图跟踪设置默认关闭且增强项独立归一化', () => {
  const settings = normalizeMapTrackerSettings({
    shortcuts: { refreshKills: 'F8' },
    enabled: true,
    enhancements: { kills: true },
    calibratedMechanics: ['迷雾'],
    league: '赛季 A',
    characterName: '角色',
    buildName: 'BD',
    valuation: { league: 'Standard', defaultMapCostChaos: 25, displayUnit: 'chaos' }
  })
  assert.equal(settings.enabled, true)
  assert.equal('kills' in settings.enhancements, false)
  assert.equal(settings.enhancements.loot, true)
  assert.equal('league' in settings, false)
  assert.equal('characterName' in settings, false)
  assert.equal('buildName' in settings, false)
  assert.equal('calibratedMechanics' in settings, false)
  assert.equal('mechanicCalibrations' in settings, false)
  assert.equal(settings.shortcuts, undefined)
  assert.equal(settings.valuation.league, 'Standard')
  assert.equal(settings.valuation.defaultMapCostChaos, 25)
  assert.equal(settings.valuation.displayUnit, 'chaos')
})

test('地图记录固定字段且计数与成本不为负数', () => {
  const run = createMapRun({ areaId: 'MapWorldsCemetery', instanceKey: 'MapWorldsCemetery:1', deaths: -2, costChaos: -15, league: '赛季 A' })
  assert.equal(run.deaths, 0)
  assert.equal(run.costChaos, 0)
  assert.deepEqual(run.manualAdjustments, [])
  assert.equal(Object.hasOwn(run, 'experienceEfficiency'), false)
  assert.equal(Object.hasOwn(run, 'loot'), false)
  assert.equal('league' in run, false)
  assert.ok(run.id)
})

test('地图跟踪 IPC 查询限制分页、方向与文本长度', () => {
  const value = sanitizeMapTrackerQuery({ league: 'x'.repeat(200), page: -1, pageSize: 1000, direction: 'drop table', path: 'C:/secret' })
  assert.equal(value.league.length, 80)
  assert.equal(value.page, 1)
  assert.equal(value.pageSize, 100)
  assert.equal(value.direction, 'desc')
  assert.equal('path' in value, false)
})

test('地图跟踪设置 IPC 丢弃未知字段、废弃设置键和任意快捷键内容', () => {
  const value = sanitizeMapTrackerPatch({
    enabled: 1,
    buildName: 'a'.repeat(200),
    league: '赛季',
    characterName: '角色',
    enhancements: { kills: true, modifiers: true, mechanics: true, notes: true, arbitrary: true },
    shortcuts: { captureMap: 'Ctrl+Alt+Delete' },
    command: '/exit',
    valuation: { defaultMapCostChaos: 18, minUnitChaos: 2, unknownKey: 'x' }
  })
  assert.equal(value.enabled, false)
  assert.equal('buildName' in value, false)
  assert.equal('league' in value, false)
  assert.equal('characterName' in value, false)
  assert.deepEqual(value.enhancements, {})
  assert.equal('shortcuts' in value, false)
  assert.equal('command' in value, false)
  assert.deepEqual(value.valuation, { defaultMapCostChaos: 18, minUnitChaos: 2 })
})

test('看板平均用时按完成张数加权计算，而非各图均值再求均值', () => {
  const now = new Date(2026, 8, 7, 14, 0, 0).getTime()
  const iso = (ms) => new Date(ms).toISOString()
  // 4 张 60s 地图 + 1 张 360s 地图 => 真实均值 (240 + 360) / 5 = 120s (120000ms)，旧算法会错算为 (60 + 360) / 2 = 210s
  const runs = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `fast-${i}`, areaName: '致命岩滩', mapTier: 16,
      startedAt: iso(now - (i + 2) * 600_000), endedAt: iso(now - (i + 1) * 600_000), activeDurationMs: 60_000
    })),
    {
      id: 'boss-1', areaName: '堡垒', mapTier: 17,
      startedAt: iso(now - 900_000), endedAt: iso(now - 300_000), activeDurationMs: 360_000
    }
  ]
  const summary = buildDashboardSummary({ runs, now })
  assert.equal(summary.todayCount, 5)
  assert.equal(summary.averageDurationMs, 120_000)
  assert.equal(summary.windows.today.averageDurationMs, 120_000)
  assert.equal(summary.windows.today.mapsPerHour, 30)
})

test('同实例重返合并用时与掉落归属且不重复扣除开图成本', () => {
  const now = new Date(2026, 8, 7, 15, 0, 0).getTime()
  const iso = (ms) => new Date(ms).toISOString()
  const runs = [
    {
      id: 'run-a', sessionKey: 's1', instanceKey: 'MapWorldsStrand:777', areaId: 'MapWorldsStrand',
      areaName: '致命岩滩', mapTier: 16, costChaos: 20,
      startedAt: iso(now - 400_000), endedAt: iso(now - 250_000), activeDurationMs: 90_000, portalsUsed: 1
    },
    {
      id: 'run-b', sessionKey: 's1', instanceKey: 'MapWorldsStrand:777', areaId: 'MapWorldsStrand',
      areaName: '致命岩滩', mapTier: 16, costChaos: 20,
      startedAt: iso(now - 200_000), endedAt: iso(now - 50_000), activeDurationMs: 90_000, portalsUsed: 2
    }
  ]
  const stashEvents = [
    { id: 'e1', runId: 'run-a', name: 'Divine Orb', unitChaos: 150, quantity: 1, recordedAt: iso(now - 240_000) },
    { id: 'e2', runId: 'run-b', name: 'Chaos Orb', unitChaos: 1, quantity: 30, recordedAt: iso(now - 40_000) }
  ]
  const summary = buildDashboardSummary({
    runs,
    stashEvents,
    priceStatus: { chaosPerDivine: 150 },
    now
  })
  const today = summary.windows.today
  assert.equal(today.count, 1)
  assert.equal(today.runs[0].activeDurationMs, 180_000)
  assert.equal(today.runs[0].costChaos, 20)
  assert.equal(today.runs[0].grossChaos, 180)
  assert.equal(today.runs[0].netChaos, 160)
  assert.equal(today.runs[0].lootCount, 31)
  assert.equal(today.avgNetChaos, 160)
})

test('国际服 poe.ninja 适配器估价与国服预留适配器自定义单价均正常工作', () => {
  const catalog = {
    league: 'TestLeague',
    updatedAt: '2026-09-07T10:00:00.000Z',
    chaosPerDivine: 160,
    stats: { totalEntries: 2 },
    indexes: {
      exactByName: {
        'divine orb': { name: 'Divine Orb', category: 'currency', chaosValue: 160, icon: '/div.png' },
        'polished breach scarab': { name: 'Polished Breach Scarab', category: 'scarab', chaosValue: 8, icon: '/scarab.png' }
      }
    }
  }
  const intlAdapter = new InternationalPoeNinjaPriceAdapter({
    priceProvider: { loadCachedCatalog: async () => catalog }
  })
  intlAdapter.catalog = catalog
  const decorated = intlAdapter.decorateEvent({
    id: 'i1', name: 'Divine Orb', baseType: 'Divine Orb', rarity: 'Currency', quantity: 2, recordedAt: '2026-09-07T10:01:00.000Z'
  })
  assert.equal(decorated.unitChaos, 160)
  assert.equal(decorated.confidence, 'exact')

  // 国服预留接口：默认 unpriced，但配置单品 overrides 并由自动行情提供 D:C 汇率后可完整计价（历史 manualChaosPerDivine 绝不覆盖自动汇率）
  const cnAdapter = new CnPlaceholderPriceAdapter()
  assert.equal(cnAdapter.getStatus().available, false)
  assert.equal(cnAdapter.getStatus().provider, 'cn-placeholder')
  const cnEvent = cnAdapter.decorateEvent({
    id: 'c1', runId: 'r1', name: '神圣石', baseType: '神圣石', quantity: 2, recordedAt: '2026-09-07T10:02:00.000Z'
  })
  const summary = buildDashboardSummary({
    runs: [{ id: 'r1', areaName: '致命岩滩', mapTier: 16, startedAt: '2026-09-07T10:00:00.000Z', endedAt: '2026-09-07T10:02:00.000Z', activeDurationMs: 120_000 }],
    stashEvents: [cnEvent],
    priceStatus: { chaosPerDivine: 200 },
    valuation: {
      manualChaosPerDivine: 999,
      overrides: { [cnEvent.valuationKey]: { chaosValue: 200 } }
    },
    now: Date.parse('2026-09-07T10:05:00.000Z')
  })
  assert.equal(summary.chaosPerDivine, 200)
  assert.equal(summary.windows.today.grossChaos, 400)
  assert.equal(summary.windows.today.grossDivine, 2)
})

test('服务支持开启地图追踪即默认自动归属入库收益、单图成本、手动补记、新轮次与写盘节流', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-opt-'))
  let now = Date.parse('2026-09-07T10:00:00.000Z')
  const repository = new MapTrackerRepository(root)
  const service = new MapTrackerService({
    repository,
    now: () => now,
    activePersistIntervalMs: 10_000
  })
  t.after(async () => {
    await service.shutdown({ normal: false })
    await rm(root, { recursive: true, force: true })
  })
  await service.initialize()

  // 开启地图追踪即默认自动激活入库收益统计（回归地图追踪单一真相源）
  await service.updateSettings({ enabled: true, valuation: { defaultMapCostChaos: 15, manualChaosPerDivine: 150 } })
  assert.equal(service.snapshot().settings.enhancements.loot, true)
  assert.equal(service.isStashCollectionActive(), true)
  service.setForeground(true)

  // 进入地图 + 节流写盘验证
  let saveActiveCalls = 0
  const origSaveActive = repository.saveActiveRun.bind(repository)
  repository.saveActiveRun = async (run) => { saveActiveCalls += 1; return origSaveActive(run) }
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: '99', areaLevel: 83, mapTier: 16 })
  assert.equal(saveActiveCalls, 1)
  now += 1000
  await service.tick()
  now += 1000
  await service.tick()
  assert.equal(saveActiveCalls, 1, '10 秒内纯时长 tick 不应重复写盘')
  now += 10_000
  await service.tick()
  assert.equal(saveActiveCalls, 2, '达到节流间隔后应持久化活动草稿')

  // 回藏身处结算后 2 分钟内入库 -> 自动归属刚结束的那张图
  now += 1000
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h1', areaLevel: 68 })
  const finishedId = service.snapshot().summary.windows.today.runs[0].id
  now += 120_000
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 40 }, 'stash:1')
  assert.equal(service.snapshot().summary.windows.today.runs[0].grossChaos, 40)
  assert.equal(service.snapshot().summary.windows.today.runs[0].costChaos, 15)
  assert.equal(service.snapshot().summary.windows.today.runs[0].netChaos, 25)

  // 手动补记 + 修改单局成本
  await service.addManualLoot(finishedId, { label: '神圣石', chaosValue: 150, quantity: 1 })
  assert.equal(service.snapshot().summary.windows.today.runs[0].grossChaos, 190)
  await service.editRun(finishedId, { costChaos: 20 })
  assert.equal(service.snapshot().summary.windows.today.runs[0].netChaos, 170)

  // 超过 15 分钟后入库 -> 记为未归属，不混入旧图
  now += 16 * 60_000
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 10 }, 'stash:2')
  assert.equal(service.snapshot().summary.windows.today.runs[0].grossChaos, 190)
  assert.equal(service.snapshot().summary.windows.today.unassignedChaos, 10)

  // 开始新轮次：session 窗口归零，但 today 历史保持不变
  now += 5000
  await service.startNewSession()
  assert.equal(service.snapshot().summary.windows.session.count, 0)
  assert.equal(service.snapshot().summary.windows.today.count, 1)

  // 历史查询返回筛选汇总与 CSV 收益列
  const history = await service.query({})
  assert.equal(history.summary.count, 1)
  assert.equal(history.summary.netChaos, 170)
  const csv = runsToCsv(history.items)
  assert.match(csv, /grossChaos,costChaos,netChaos,grossDivine,netDivine/)
})

test('掉线重连回城与藏身处后一键入库仍归属掉线前的地图（含异常断线、藏身处断线、进程重启与同图续刷）', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-disconnect-'))
  let now = Date.parse('2026-09-07T10:00:00.000Z')
  const repository = new MapTrackerRepository(root)
  const service = new MapTrackerService({
    repository,
    now: () => now,
    activePersistIntervalMs: 0
  })
  t.after(async () => {
    await service.shutdown({ normal: false })
    await rm(root, { recursive: true, force: true })
  })
  await service.initialize()
  await service.updateSettings({ enabled: true, enhancements: { loot: true }, valuation: { defaultMapCostChaos: 15, manualChaosPerDivine: 150 } })
  service.setForeground(true)

  // 场景 1：刷图途中异常断线 -> 重连回城镇与藏身处 -> 一键入库 -> 收益计入断线前地图
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: '101', areaLevel: 83, mapTier: 16, sessionKey: 'proc-1' })
  now += 45_000
  await service.tick()
  await service.handleEvent({ type: 'game-state', state: 'disconnected', reason: 'disconnect', sessionKey: 'proc-1' })
  now += 20_000
  await service.handleEvent({ type: 'area-entered', areaId: '2_11_endgame_town', seed: 't1', areaLevel: 68, sessionKey: 'proc-1' })
  now += 5_000
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h1', areaLevel: 68, sessionKey: 'proc-1' })
  assert.equal(service.snapshot().summary.recentRunSummary.acceptingLoot, true)
  now += 10_000
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 40 }, 'dc-stash:1')
  let today = service.snapshot().summary.windows.today
  assert.equal(today.count, 1)
  assert.equal(today.runs[0].grossChaos, 40)
  assert.equal(today.runs[0].netChaos, 25)
  assert.equal(today.unassignedChaos, 0)

  // 同进程重返同一张地图继续刷完 -> 再次回藏身处入库 -> 合并到同一张图不重复扣成本
  now += 10_000
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: '101', areaLevel: 83, mapTier: 16, sessionKey: 'proc-1' })
  now += 30_000
  await service.tick()
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h1', areaLevel: 68, sessionKey: 'proc-1' })
  // 场景 2：已回藏身处但未及入库时断线 -> 重连回藏身处后入库仍归属刚打完的图
  now += 5_000
  await service.handleEvent({ type: 'game-state', state: 'disconnected', reason: 'disconnect', sessionKey: 'proc-1' })
  now += 15_000
  await service.handleEvent({ type: 'area-entered', areaId: '2_11_endgame_town', seed: 't2', areaLevel: 68, sessionKey: 'proc-1' })
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h2', areaLevel: 68, sessionKey: 'proc-1' })
  now += 5_000
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 60 }, 'dc-stash:2')
  today = service.snapshot().summary.windows.today
  assert.equal(today.count, 1)
  assert.equal(today.runs[0].activeDurationMs, 75_000)
  assert.equal(today.runs[0].portalsUsed, 2)
  assert.equal(today.runs[0].costChaos, 15)
  assert.equal(today.runs[0].grossChaos, 100)
  assert.equal(today.runs[0].netChaos, 85)
  assert.equal(today.unassignedChaos, 0)

  // 场景 3：图内客户端崩溃重启（process-exit + 新 sessionKey）-> 15 分钟内回藏身处一键入库仍归属崩溃前地图
  now += 30_000
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsCemetery', seed: '202', areaLevel: 83, mapTier: 16, sessionKey: 'proc-1' })
  now += 60_000
  await service.tick()
  await service.handleEvent({ type: 'game-state', state: 'disconnected', reason: 'process-exit' })
  now += 40_000
  await service.handleEvent({ type: 'area-entered', areaId: '2_11_endgame_town', seed: 't3', areaLevel: 68, sessionKey: 'proc-2' })
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h3', areaLevel: 68, sessionKey: 'proc-2' })
  now += 10_000
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 55 }, 'dc-stash:3')
  today = service.snapshot().summary.windows.today
  assert.equal(today.count, 2)
  assert.equal(today.runs[0].areaId, 'MapWorldsCemetery')
  assert.equal(today.runs[0].grossChaos, 55)
  assert.equal(today.runs[0].netChaos, 40)
  assert.equal(today.unassignedChaos, 0)

  // 进入非城镇/非藏身处的其他区域后不再归属旧图，且摘要 acceptingLoot 同步为 false
  now += 10_000
  await service.handleEvent({ type: 'area-entered', areaId: '1_1_2', seed: 'o1', areaLevel: 2, sessionKey: 'proc-2' })
  assert.equal(service.snapshot().summary.recentRunSummary.acceptingLoot, false)
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 12 }, 'dc-stash:4')
  today = service.snapshot().summary.windows.today
  assert.equal(today.runs[0].grossChaos, 55)
  assert.equal(today.unassignedChaos, 12)
})

test('本地日期筛选范围按本地零点与末点生成 ISO，不产生东八区偏移', () => {
  const { from, to } = localDateRangeToIso(['2026-09-07', '2026-09-07'])
  const start = new Date(from)
  const end = new Date(to)
  assert.equal(start.getFullYear(), 2026)
  assert.equal(start.getMonth(), 8)
  assert.equal(start.getDate(), 7)
  assert.equal(start.getHours(), 0)
  assert.equal(start.getMinutes(), 0)
  assert.equal(end.getHours(), 23)
  assert.equal(end.getMinutes(), 59)
})

test('地图跟踪启用复用配置引导并在继续前重检 Client.txt', () => {
  const store = source('src/stores/mapTracker.js')
  assert.match(store, /runWithConfigurationGuide/)
  assert.match(store, /configurationGuideBypass/)
  assert.match(store, /await refreshClient\(\)\s+if \(!clientCheck\(\)\.ok\)/)
  assert.match(store, /return setEnabled\(true, \{ configurationGuideBypass: true \}\)/)
})

test('模块移除关闭追踪、隐藏浮窗并保留草稿', () => {
  const runtime = source('src/features/installFeatureRuntime.js')
  const adapter = runtime.slice(runtime.indexOf("'map-tracker':"), runtime.indexOf('bag:', runtime.indexOf("'map-tracker':")))
  assert.match(adapter, /setEnabled\(false\)/)
  assert.doesNotMatch(adapter, /setPaused/)
  assert.match(adapter, /controlOverlay\('hide'\)/)
  assert.doesNotMatch(adapter, /discard|deleteRun/)
})

test('紧急停止不再暂停被动地图追踪且已彻底清理旧的鼠标掉落监听死代码', () => {
  const emergency = source('electron/modules/ipc/emergencyStop.js')
  const main = source('electron/main.js')
  const broker = source('electron/modules/elevatedAutomation/broker.js')
  assert.doesNotMatch(emergency, /map-tracker|mapTracker\?\.emergencyStop/)
  assert.doesNotMatch(main, /new LootCaptureController|new LootClickObserver/)
  assert.doesNotMatch(broker, /map-tracker\.loot-click/)
  assert.doesNotMatch(main, /MapTrackerHold|mapTrackerHold|map_tracker_hold/)
})

test('刷图收益与每张图平均收益指标卡提供小问号悬停口径说明', () => {
  const liveStrip = source('src/domains/mapTracker/components/MapTrackerLiveStrip.vue')
  const drawer = source('src/domains/mapTracker/MapTrackerDrawer.vue')

  for (const [label, content] of [['MapTrackerLiveStrip', liveStrip], ['MapTrackerDrawer', drawer]]) {
    assert.match(content, /import\s*\{\s*QuestionFilled\s*\}\s*from\s*'@element-plus\/icons-vue'/, `${label} 应引入 QuestionFilled 图标`)
    assert.match(content, /<el-tooltip[\s\S]*?:content="totalProfitTooltip"[\s\S]*?popper-class="map-profit-help-tooltip"/, `${label} 累计收益应提供 el-tooltip 说明`)
    assert.match(content, /<el-tooltip[\s\S]*?:content="avgProfitTooltip"[\s\S]*?popper-class="map-profit-help-tooltip"/, `${label} 每张图平均收益应提供 el-tooltip 说明`)
    assert.match(content, /通过一键入库识别/, `${label} 说明文案应明确通过一键入库识别入库物品`)
    assert.match(content, /行情或自定义单价/, `${label} 说明文案应准确表述结合行情或自定义单价计算价值`)
    assert.match(content, /单图成本/, `${label} 净收益口径应准确体现扣除单图成本`)
    assert.match(content, /\.map-profit-help-tooltip\.el-popper[\s\S]*?\.el-popper__arrow::before/, `${label} 应统一深浅色气泡与箭头样式`)
  }

  // 卡片本身可点击切换页签，问号图标必须阻止点击冒泡
  const stopClickCount = (liveStrip.match(/class="kpi-help-icon"[\s\S]*?@click\.stop/g) || []).length
  assert.equal(stopClickCount, 2, '两张收益卡片的小问号图标均应阻止点击冒泡')
  assert.doesNotMatch(liveStrip, /class="kpi-help-icon"[^>]*\btitle=/, '不得使用原生 title 属性替代 el-tooltip')
  assert.doesNotMatch(drawer, /class="summary-help-icon"[^>]*\btitle=/, '不得使用原生 title 属性替代 el-tooltip')
})

test('settings.json 全空字节、截断坏 JSON 或类型不兼容时自动隔离备份并自愈，且历史刷图记录完好保留', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-corrupt-settings-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const repository = new MapTrackerRepository(root)
  const historyRun = createMapRun({
    id: 'history-keep-1',
    areaId: 'MapWorldsStrand',
    areaName: '致命岩滩',
    mapTier: 16,
    startedAt: '2026-12-22T08:00:00.000Z',
    endedAt: '2026-12-22T08:04:00.000Z',
    activeDurationMs: 240_000,
    costChaos: 15
  })
  await repository.saveRun(historyRun)
  const historyShardPath = repository.shardPath(historyRun)
  const historyShardBefore = await readFile(historyShardPath, 'utf8')

  // 1. 全 \u0000 空字节（复现工单 FB-20261222-789621BA）
  await writeFile(repository.settingsPath, '\u0000'.repeat(128), 'utf8')
  const recoveredNull = await repository.getSettings()
  assert.deepEqual(recoveredNull, normalizeMapTrackerSettings())
  const filesAfterNull = await readdir(repository.root)
  assert.equal(filesAfterNull.includes('settings.json'), false, '损坏的 settings.json 应已重命名隔离')
  const nullBackups = filesAfterNull.filter((name) => name.startsWith('settings.json.corrupt-'))
  assert.equal(nullBackups.length, 1)
  assert.equal(await readFile(path.join(repository.root, nullBackups[0]), 'utf8'), '\u0000'.repeat(128))

  // 2. 截断坏 JSON 时 MapTrackerService.initialize() 正常完成初始化，不报「地图跟踪初始化失败」
  await writeFile(repository.settingsPath, '{"enabled":true,"valuation":{"league":', 'utf8')
  const service = new MapTrackerService({
    repository,
    now: () => Date.parse('2026-12-22T09:00:00.000Z')
  })
  t.after(() => service.shutdown({ normal: false }))
  await service.initialize()
  const snap = service.snapshot()
  assert.equal(snap.initializationState, 'ready')
  assert.equal(snap.settings.enabled, false)
  assert.equal(snap.errors.includes('地图跟踪初始化失败'), false)
  assert.deepEqual(snap.errors, [])
  assert.equal(snap.summary.todayCount, 1)
  assert.equal(await readFile(historyShardPath, 'utf8'), historyShardBefore, '历史刷图记录分片应完好保留')

  // 3. 结构类型与预期对象不兼容（如 null / 原始值 / 数组）也应隔离自愈，且后续保存可重新落盘
  for (const invalidPayload of ['null', '123', '"broken"', '[]']) {
    await writeFile(repository.settingsPath, invalidPayload, 'utf8')
    const settings = await repository.getSettings()
    assert.deepEqual(settings, normalizeMapTrackerSettings())
  }
  await service.updateSettings({ enabled: true, valuation: { defaultMapCostChaos: 18 } })
  const persisted = JSON.parse(await readFile(repository.settingsPath, 'utf8'))
  assert.equal(persisted.enabled, true)
  assert.equal(persisted.valuation.defaultMapCostChaos, 18)
  assert.equal(await readFile(historyShardPath, 'utf8'), historyShardBefore)
})

test('active-run.json 全空字节、截断坏 JSON 或非法结构时自动隔离自愈且不影响初始化与历史记录', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-corrupt-active-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const repository = new MapTrackerRepository(root)
  const historyRun = createMapRun({
    id: 'history-keep-active',
    areaId: 'MapWorldsCemetery',
    areaName: '晨曦墓地',
    mapTier: 16,
    startedAt: '2026-12-22T07:00:00.000Z',
    endedAt: '2026-12-22T07:05:00.000Z',
    activeDurationMs: 300_000
  })
  await repository.saveRun(historyRun)
  const historyShardPath = repository.shardPath(historyRun)
  const historyShardBefore = await readFile(historyShardPath, 'utf8')

  // 1. 直接读取全空字节 active-run.json -> 隔离并返回 null
  await writeFile(repository.activePath, '\u0000'.repeat(64), 'utf8')
  assert.equal(await repository.getActiveRun(), null)
  let files = await readdir(repository.root)
  assert.equal(files.includes('active-run.json'), false)
  assert.equal(files.filter((name) => name.startsWith('active-run.json.corrupt-')).length, 1)

  // 2. 截断坏 JSON 时走完整 MapTrackerService.initialize()（含 clearLegacyLoot + load_active_run）
  await writeFile(repository.activePath, '{"schemaVersion":1,"run":{"id":', 'utf8')
  const service = new MapTrackerService({
    repository,
    now: () => Date.parse('2026-12-22T09:00:00.000Z')
  })
  t.after(() => service.shutdown({ normal: false }))
  await service.initialize()
  const snap = service.snapshot()
  assert.equal(snap.initializationState, 'ready')
  assert.equal(snap.activeRun, null)
  assert.deepEqual(snap.errors, [], 'active-run.json 损坏自愈后不应残留初始化失败或旧入库清理错误')
  assert.equal(snap.summary.todayCount, 1)
  assert.equal(await readFile(historyShardPath, 'utf8'), historyShardBefore)

  // 3. 结构类型非法（如 null / 缺少 run / run 非对象）同样隔离返回 null
  for (const invalidPayload of ['null', '{}', '{"schemaVersion":1,"run":"bad"}']) {
    await writeFile(repository.activePath, invalidPayload, 'utf8')
    assert.equal(await repository.getActiveRun(), null)
  }
  files = await readdir(repository.root)
  assert.equal(files.includes('active-run.json'), false)
  assert.equal(files.filter((name) => name.startsWith('active-run.json.corrupt-')).length, 3)
})

test('损坏备份按同前缀上限保留最近 3 份，且原子写入遵循同目录临时文件与读写一致', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-corrupt-cap-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  let tick = Date.parse('2026-12-22T10:00:00.000Z')
  const repository = new MapTrackerRepository(root, { now: () => tick })
  await mkdir(repository.root, { recursive: true })

  // 先为 active-run.json 制造 1 份备份，确保清理 settings.json 备份时绝不误删其他前缀文件
  await writeFile(repository.activePath, '{bad-active', 'utf8')
  assert.equal(await repository.getActiveRun(), null)

  // 连续触发 5 次 settings.json 损坏隔离
  for (let i = 1; i <= 5; i += 1) {
    tick += 1000
    await writeFile(repository.settingsPath, `corrupt-payload-${i}`, 'utf8')
    await repository.getSettings()
  }

  const files = await readdir(repository.root)
  const settingsBackups = files.filter((name) => name.startsWith('settings.json.corrupt-')).sort()
  const activeBackups = files.filter((name) => name.startsWith('active-run.json.corrupt-'))
  assert.equal(settingsBackups.length, 3, '同前缀 .corrupt-* 备份最多保留最近 3 份')
  assert.equal(activeBackups.length, 1, '不应误删其他文件的 .corrupt-* 备份')
  const keptContents = await Promise.all(
    settingsBackups.map((name) => readFile(path.join(repository.root, name), 'utf8'))
  )
  assert.deepEqual(keptContents, ['corrupt-payload-3', 'corrupt-payload-4', 'corrupt-payload-5'])

  // 验证原子写入（writeJson / atomicWrite）使用同目录 .tmp-<pid>-<seq> 临时文件、支持占用重试且读写一致
  assert.equal(writeJson, atomicWrite)
  const target = path.join(repository.root, 'atomic-check.json')
  const tempNames = []
  let attempts = 0
  await writeJson(target, { schemaVersion: 2, enabled: true, nested: { cost: 42 } }, {
    sleep: async () => {},
    replace: async (from, to) => {
      tempNames.push(path.basename(from))
      assert.equal(path.dirname(from), path.dirname(to))
      assert.match(path.basename(from), /^\.atomic-check\.json\.tmp-\d+-\d+$/)
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return rename(from, to)
    }
  })
  assert.equal(attempts, 2)
  assert.equal(tempNames.length, 2)
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), {
    schemaVersion: 2,
    enabled: true,
    nested: { cost: 42 }
  })
  const afterWriteFiles = await readdir(repository.root)
  assert.equal(afterWriteFiles.some((name) => name.includes('.tmp-')), false, '原子写入完成后不应残留临时文件')
})

test('地图追踪统一单一真相源：开启即自动计时与记掉落，隐藏浮窗与全局急停均不中断记录', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-unified-'))
  let now = Date.parse('2026-12-26T08:00:00.000Z')
  const repository = new MapTrackerRepository(root)
  const service = new MapTrackerService({
    repository,
    now: () => now,
    activePersistIntervalMs: 0
  })
  t.after(async () => {
    await service.shutdown({ normal: false })
    await rm(root, { recursive: true, force: true })
  })
  await service.initialize()

  // 1. 仅开启地图追踪（且游戏内浮窗显式关闭）——自动开始计时且默认开启入库收益统计
  await service.updateSettings({ enabled: true, overlay: { enabled: false } })
  assert.equal(service.snapshot().settings.enabled, true)
  assert.equal(service.snapshot().settings.paused, false)
  assert.equal(service.snapshot().settings.enhancements.loot, true)
  assert.equal(service.isStashCollectionActive(), true)
  assert.equal(service.snapshot().settings.overlay.enabled, false)

  // 2. IPC 补丁传入已废弃的 paused: true 被丢弃，无法制造“地图追踪开但计时停”割裂态
  const sanitized = sanitizeMapTrackerPatch({ enabled: true, paused: true, timerEnabled: false })
  assert.deepEqual(sanitized, { enabled: true })
  await service.updateSettings({ paused: true })
  assert.equal(service.snapshot().settings.paused, false)

  // 3. 触发全局急停（emergencyStop）不暂停也不关闭地图追踪
  const stopResult = await service.emergencyStop()
  assert.deepEqual(stopResult, { success: true, stopped: false })
  assert.equal(service.snapshot().settings.enabled, true)
  assert.equal(service.snapshot().settings.paused, false)

  // 4. 进图计时 + 出图入库记录掉落（即使浮窗为关闭状态）
  service.setForeground(true)
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: '531', areaLevel: 83, mapTier: 16 })
  now += 90_000
  await service.tick()
  assert.equal(service.snapshot().activeRun.activeDurationMs, 90_000)

  now += 5_000
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h1', areaLevel: 68 })
  const recorded = await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 25 }, 'unified:stash:1')
  assert.equal(recorded, true)

  const today = service.snapshot().summary.windows.today
  assert.equal(today.count, 1)
  assert.equal(today.runs[0].activeDurationMs, 95_000)
  assert.equal(today.runs[0].lootCount, 25)
  assert.equal(today.runs[0].grossChaos, 25)
})

test('老配置平滑迁移：清除历史 paused=true 并恢复历史 enhancements.loot=false 为默认开启', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-migrate-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  // 场景 A：存量老用户 settings.json 已开启 enhancements.loot=true，残留 paused=true + 废弃 timerEnabled=false
  const repoA = new MapTrackerRepository(path.join(root, 'case-a'))
  await mkdir(repoA.root, { recursive: true })
  await writeFile(repoA.settingsPath, JSON.stringify({
    schemaVersion: 2,
    enabled: true,
    paused: true,
    timerEnabled: false,
    enhancements: { loot: true },
    overlay: { enabled: false, x: null, y: null }
  }), 'utf8')

  let nowA = Date.parse('2026-12-26T09:00:00.000Z')
  const serviceA = new MapTrackerService({ repository: repoA, now: () => nowA, activePersistIntervalMs: 0 })
  t.after(() => serviceA.shutdown({ normal: false }))
  await serviceA.initialize()

  const snapA = serviceA.snapshot()
  assert.equal(snapA.settings.schemaVersion, 3)
  assert.equal(snapA.settings.enabled, true)
  assert.equal(snapA.settings.paused, false)
  assert.equal(snapA.settings.enhancements.loot, true, '老用户已开启的入库收益统计应平滑保持开启')

  const persistedA = JSON.parse(await readFile(repoA.settingsPath, 'utf8'))
  assert.equal(persistedA.schemaVersion, 3)
  assert.equal(persistedA.paused, false)
  assert.equal(persistedA.enhancements.loot, true)
  assert.equal('timerEnabled' in persistedA, false)

  // 验证升级后进图/出图正常记录时间与地图掉落
  serviceA.setForeground(true)
  await serviceA.handleEvent({ type: 'area-entered', areaId: 'MapWorldsCemetery', seed: 'm1', areaLevel: 83, mapTier: 16 })
  nowA += 60_000
  await serviceA.tick()
  assert.equal(serviceA.snapshot().activeRun.activeDurationMs, 60_000)
  await serviceA.handleEvent({ type: 'area-entered', areaId: 'HideoutLush', seed: 'h2', areaLevel: 68 })
  assert.equal(await serviceA.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 18 }, 'mig:1'), true)
  assert.equal(serviceA.snapshot().summary.windows.today.runs[0].lootCount, 18)

  // 场景 B：老配置曾写过 enhancements.loot: false，迁移后自动恢复为单一真相源（地图追踪开即默认统计收益）
  const repoB = new MapTrackerRepository(path.join(root, 'case-b'))
  await mkdir(repoB.root, { recursive: true })
  await writeFile(repoB.settingsPath, JSON.stringify({
    schemaVersion: 3,
    enabled: true,
    paused: true,
    enhancements: { loot: false }
  }), 'utf8')
  const serviceB = new MapTrackerService({ repository: repoB, now: () => nowA, activePersistIntervalMs: 0 })
  t.after(() => serviceB.shutdown({ normal: false }))
  await serviceB.initialize()
  assert.equal(serviceB.snapshot().settings.paused, false, '应自动清除历史 paused=true')
  assert.equal(serviceB.snapshot().settings.enhancements.loot, true, '历史 enhancements.loot=false 应平滑恢复为默认开启')
  assert.equal(serviceB.isStashCollectionActive(), true)
  const persistedB = JSON.parse(await readFile(repoB.settingsPath, 'utf8'))
  assert.equal(persistedB.enhancements.loot, true)
})

test('前端 UI 与命名收口：仅保留简洁地图追踪开关，无独立自动入库收益统计开关与确认弹窗', () => {
  const dashboard = source('src/domains/mapTracker/MapTrackerDashboard.vue')
  const liveStrip = source('src/domains/mapTracker/components/MapTrackerLiveStrip.vue')
  const settingsDrawer = source('src/domains/mapTracker/MapTrackerSettingsDrawer.vue')
  const overlayView = source('src/domains/mapTracker/MapTrackerOverlayView.vue')
  const mapStore = source('src/stores/mapTracker.js')

  assert.doesNotMatch(dashboard, /继续计时|togglePause|store\.paused/)
  assert.match(dashboard, /<span class="header-switch-pill__label">地图追踪<\/span>[\s\S]*?<el-switch[\s\S]*?aria-label="地图追踪"/)
  assert.doesNotMatch(dashboard, /自动入库收益统计|map-tracker-loot-switch|toggleMapTrackerLootTracking|lootTrackingToggle/)
  assert.doesNotMatch(dashboard, /active-text="地图追踪"/)
  assert.match(dashboard, /开启后自动监听游戏日志并记录每张图耗时与入库收益。/)
  assert.doesNotMatch(settingsDrawer, /自动入库收益统计|toggleMapTrackerLootTracking|lootTrackingToggle/)
  assert.match(liveStrip, /已联动自动入库归属与收益统计/)
  assert.doesNotMatch(liveStrip, /未开启自动入库收益统计/)
  assert.doesNotMatch(liveStrip, /已暂停|\bpaused\b/)
  assert.doesNotMatch(overlayView, /is-paused|isPaused/)
  assert.doesNotMatch(mapStore, /\bsetPaused\b/)
  assert.match(settingsDrawer, /关闭浮窗不影响后台地图追踪计时与掉落记录/)
})

test('今日刷图开启与关闭态切换防跳动回归守卫：保持卡片盒模型、标题字号、胶囊字重与顶栏锚点恒定', () => {
  const dashboard = source('src/domains/mapTracker/MapTrackerDashboard.vue')
  const styleBlock = dashboard.slice(dashboard.indexOf('<style'))
  const templateBlock = dashboard.slice(0, dashboard.indexOf('<script'))

  assert.doesNotMatch(styleBlock, /&\.collapsed\s*\{/, '不应在 .collapsed 态覆写卡片 padding 或 gap')
  assert.doesNotMatch(styleBlock, /\.collapsed\s+\.header-title\s+h2\b/, '不应在 .collapsed 态缩小标题字号')
  const activeBlockMatch = styleBlock.match(/&\.is-active\s*\{[^}]*\}/)
  assert.ok(activeBlockMatch, '应保留 .header-switch-pill.is-active 状态配色规则')
  assert.doesNotMatch(activeBlockMatch[0], /font-weight\s*:/, '开关激活态不应动态切换字重，以免引起胶囊宽度抖动')
  assert.match(styleBlock, /\.header-switch-pill__label\s*\{[\s\S]*?font-weight:\s*500;/, '开关胶囊文案应固定恒定字重')
  assert.match(styleBlock, /\.dashboard-header\s*\{[\s\S]*?align-items:\s*flex-start;/, '顶栏应使用 flex-start 锚定首行顶边，避免折行时垂直居中跳动')
  assert.match(styleBlock, /\.header-title\s*\{[\s\S]*?align-items:\s*flex-start;[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-width:\s*0;/, '标题组应使用 flex-start 锚定并允许弹性收缩')
  assert.match(styleBlock, /\.header-actions\s*\{[\s\S]*?flex-shrink:\s*0;/, '右侧操作按钮区不应被同排提示语挤压变形')
  assert.match(
    styleBlock,
    /\.collapsed-hint\s*\{[\s\S]*?flex:\s*1\s+1\s+0;[\s\S]*?min-width:\s*0;[\s\S]*?line-height:\s*30px;[\s\S]*?white-space:\s*nowrap;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;/,
    '关闭态提示语应单行弹性截断且与顶栏 30px 齐平，不撑高不挤压'
  )

  const headerStartIdx = templateBlock.indexOf('<header class="dashboard-header">')
  const headerEndIdx = templateBlock.indexOf('</header>')
  const switchesEndIdx = templateBlock.indexOf('</div>', templateBlock.indexOf('class="header-switches"'))
  const hintIdx = templateBlock.indexOf('class="collapsed-hint"')
  assert.ok(
    headerStartIdx >= 0 && switchesEndIdx > headerStartIdx && hintIdx > switchesEndIdx && hintIdx < headerEndIdx,
    '关闭态提示文案应位于顶栏第一行开关胶囊右侧同排紧凑排布'
  )
  assert.match(templateBlock, /class="collapsed-hint"[\s\S]*?title="开启后自动监听游戏日志并记录每张图耗时与入库收益。"/, '截断提示语应提供 title 悬停查看完整文本')
})

test('Item 708 Slice A: mapTracker 双服 Adapter 注入 crowdsourcedPriceProvider 合并实时 localOverlay 且双服严格隔离', () => {
  const cnCrowd = new CrowdsourcedPriceProvider({ realm: 'cn' })
  cnCrowd.mergeLocalObservation('S31赛季', {
    itemKey: 'unid:sublime-vision',
    kind: 'unidentified_unique',
    category: 'unique',
    nameZh: '崇高愿景',
    nameEn: 'Sublime Vision',
    chaosValue: 18500,
    sellerCount: 7,
    confidence: 'crowdsourced',
    updatedAt: '2026-12-30T11:00:00.000Z'
  })
  cnCrowd.mergeLocalObservation('S31赛季', {
    itemKey: 'beast:black-morrigan',
    kind: 'beast',
    category: 'beast',
    nameZh: '黑羽之莫丽根',
    nameEn: 'Black Mórrigan',
    chaosValue: 340,
    sellerCount: 10,
    confidence: 'crowdsourced',
    updatedAt: '2026-12-30T11:00:00.000Z'
  })
  cnCrowd.mergeLocalObservation('S31赛季', {
    itemKey: 'map:fortress',
    kind: 'map',
    category: 'map',
    nameZh: '堡垒',
    nameEn: 'Fortress Map',
    chaosValue: 115,
    sellerCount: 18,
    confidence: 'crowdsourced',
    updatedAt: '2026-12-30T11:00:00.000Z'
  })

  const cnAdapter = createMapTrackerPriceAdapter({
    server: 'cn',
    priceProvider: { loadCachedCatalog: async () => null },
    crowdsourcedPriceProvider: cnCrowd
  })
  assert.ok(cnAdapter instanceof CnPriceDbAdapter)
  cnAdapter.league = 'S31赛季'
  cnAdapter.catalog = { provider: 'cn-price-db', league: 'S31赛季', chaosPerDivine: 200, indexes: { exactByName: {} } }

  const evUnid = cnAdapter.decorateEvent({
    id: 'm1', name: '崇高愿景', baseType: '三相珠宝', rarity: 'Unique', isUnidentified: true, quantity: 1
  })
  assert.equal(evUnid.unitChaos, 18500)
  assert.equal(evUnid.valuationKey, 'unid:sublime-vision')

  const evBeast = cnAdapter.decorateEvent({
    id: 'm2', name: '黑羽之莫丽根', baseType: '黑羽之莫丽根', rarity: 'Unique', quantity: 1
  })
  assert.equal(evBeast.unitChaos, 340)
  assert.equal(evBeast.category, 'beast')

  const evT17 = cnAdapter.decorateEvent({
    id: 'm3', name: '梦魇地图', baseType: '梦魇地图', rarity: 'Normal', quantity: 2
  })
  assert.equal(evT17.unitChaos, 115)
  assert.equal(evT17.category, 'map')

  // 双服严格隔离：国际服 Adapter 误传 cnCrowd 绝不读取国服数据
  const intlBlocked = new InternationalPoeNinjaPriceAdapter({
    priceProvider: { loadCachedCatalog: async () => null },
    crowdsourcedPriceProvider: cnCrowd
  })
  intlBlocked.league = 'S31赛季'
  intlBlocked.catalog = { provider: 'poe.ninja', league: 'S31赛季', chaosPerDivine: 160, indexes: { exactByName: {} } }
  const blockedEv = intlBlocked.decorateEvent({
    id: 'm4', name: '崇高愿景', baseType: '三相珠宝', rarity: 'Unique', isUnidentified: true, quantity: 1
  })
  assert.equal(blockedEv.unitChaos, 0, '国际服 Adapter 绝不能跨服消费 cn provider')

  // 国际服本服 crowdsourcedPriceProvider 正常生效
  const intlCrowd = new CrowdsourcedPriceProvider({ realm: 'international' })
  intlCrowd.mergeLocalObservation('Covens', {
    itemKey: 'unid:sublime-vision',
    kind: 'unidentified_unique',
    category: 'unique',
    nameZh: '崇高愿景',
    nameEn: 'Sublime Vision',
    chaosValue: 14000,
    sellerCount: 12,
    confidence: 'crowdsourced',
    updatedAt: '2026-12-30T11:00:00.000Z'
  })
  const intlAdapter = createMapTrackerPriceAdapter({
    server: 'international',
    priceProvider: { loadCachedCatalog: async () => null },
    crowdsourcedPriceProvider: intlCrowd
  })
  intlAdapter.league = 'Covens'
  intlAdapter.catalog = { provider: 'poe.ninja', league: 'Covens', chaosPerDivine: 160, indexes: { exactByName: {} } }
  const intlEv = intlAdapter.decorateEvent({
    id: 'm5', name: 'Sublime Vision', baseType: 'Prismatic Jewel', rarity: 'Unique', isUnidentified: true, quantity: 1
  })
  assert.equal(intlEv.unitChaos, 14000)
})

test('刷图看板、入库发布与历史查询每批只合并一次行情，下一批立即使用新报价', async (t) => {
  let now = Date.parse('2026-12-31T10:00:59Z')
  const league = 'S31赛季'
  const crowd = new CrowdsourcedPriceProvider({ now: () => now })
  const reads = t.mock.method(crowd, 'getCachedLeagueItemsSync')
  const adapter = new CnPriceDbAdapter({ crowdsourcedPriceProvider: crowd })
  adapter.league = league
  const run = { id: 'map', startedAt: new Date(now - 100000).toISOString(), endedAt: new Date(now).toISOString() }
  const service = new MapTrackerService({
    now: () => now,
    priceAdapter: adapter,
    repository: {
      saveStashEvent: async event => event,
      all: async () => ({ runs: [run], errors: [] }),
      getStashEventsForRuns: async () => ({ events: service.stashEvents, errors: [] })
    }
  })
  service.settings.enabled = true
  service.machine = { lastSettledRun: run }
  service.dashboardRuns = [run]
  service.snapshot()
  assert.equal(reads.mock.callCount(), 0)
  const quote = chaosValue => crowd.mergeLocalObservation(league, {
    itemKey: 'unid:sublime-vision', kind: 'unidentified_unique', category: 'unique', chaosValue
  })
  quote(10)
  service.stashEvents = Array.from({ length: 30 }, (_, i) => ({
    id: String(i), runId: run.id, recordedAt: run.endedAt, quantity: 1,
    name: '崇高愿景', baseType: '三相珠宝', rarity: 'Unique', isUnidentified: true
  }))
  service.invalidateSummary()
  assert.equal(service.snapshot().summary.todayGrossChaos, 300)
  service.snapshot()
  assert.equal(reads.mock.callCount(), 1)
  now += 2000
  quote(11)
  assert.equal(service.snapshot().summary.todayGrossChaos, 330)
  assert.equal(reads.mock.callCount(), 2)
  quote(12)
  await service.recordStashedItem({ name: 'Chaos Orb', quantity: 2 }, 'extra')
  assert.equal(service.snapshot().summary.todayGrossChaos, 362)
  assert.equal(reads.mock.callCount(), 3)
  quote(13)
  assert.equal((await service.query()).summary.grossChaos, 392)
  assert.equal(reads.mock.callCount(), 4)
})

test('双服估值批内保持一致，跨批处理报价过期、切服误配和切赛季缓存未命中', async () => {
  for (const Adapter of [CnPriceDbAdapter, InternationalPoeNinjaPriceAdapter]) {
    let now = 10000
    const adapter = new Adapter({ priceProvider: { loadCachedCatalog: async () => null } })
    const crowd = new CrowdsourcedPriceProvider({ realm: adapter.serverId, now: () => now, localOverlayTtlMs: 100 })
    const item = { name: 'Sublime Vision', baseType: 'Prismatic Jewel', rarity: 'Unique', isUnidentified: true }
    const quote = chaosValue => crowd.mergeLocalObservation('A', {
      itemKey: 'unid:sublime-vision', kind: 'unidentified_unique', category: 'unique', chaosValue
    })
    adapter.league = 'A'
    adapter.crowdsourcedPriceProvider = crowd
    quote(10)
    const decorate = adapter.createEventDecorator()
    assert.equal(decorate(item).unitChaos, 10)
    quote(20)
    assert.equal(decorate(item).unitChaos, 10)
    assert.equal(adapter.decorateEvent(item).unitChaos, 20)
    const other = new (Adapter === CnPriceDbAdapter ? InternationalPoeNinjaPriceAdapter : CnPriceDbAdapter)({
      crowdsourcedPriceProvider: crowd
    })
    other.league = 'A'
    assert.equal(other.decorateEvent(item).unitChaos, 0)
    now += 100
    assert.equal(adapter.decorateEvent(item).unitChaos, 0)
    assert.equal(adapter.decorateEvent({ name: 'Chaos Orb' }).unitChaos, 1)
    quote(30)
    adapter.catalog = { league: 'A', provider: adapter.provider, chaosPerDivine: 150, crowdsourcedByKey: crowd.getCachedLeagueItemsSync('A').itemsByKey }
    await adapter.loadCached('B')
    assert.equal(adapter.getStatus().chaosPerDivine, 0)
    assert.equal(adapter.decorateEvent(item).unitChaos, 0)
  }
})

test('上个赛季的异步行情晚到时不能覆盖当前赛季', async () => {
  for (const Adapter of [CnPriceDbAdapter, InternationalPoeNinjaPriceAdapter]) {
    let finish
    const adapter = new Adapter({
      priceProvider: {
        fetchLeaguePrices: () => new Promise(resolve => { finish = resolve }),
        loadCachedCatalog: async league => ({ league, chaosPerDivine: 120 })
      }
    })
    const pending = adapter.refreshPrices({ league: 'A' })
    await adapter.loadCached('B')
    finish({ league: 'A', chaosPerDivine: 200 })
    await pending
    assert.equal(adapter.getStatus().league, 'B')
    assert.equal(adapter.getStatus().chaosPerDivine, 120)
  }
})

test('5052 行大行数刷图统计在国服全品类价格库下与逐条估价完全等价且无秒级卡顿', () => {
  const exactByName = {}
  for (let i = 0; i < 800; i++) {
    exactByName[`currency item ${i}`] = { name: `通货${i}`, category: 'currency', chaosValue: 1 + (i % 50) }
  }
  exactByName['混沌石'] = { name: '混沌石', category: 'currency', chaosValue: 1 }
  exactByName['神圣石'] = { name: '神圣石', category: 'currency', chaosValue: 180 }

  const crowdsourcedByKey = {
    'unid:sublime-vision': { itemKey: 'unid:sublime-vision', kind: 'unidentified_unique', category: 'unique', nameZh: '崇高愿景', nameEn: 'Sublime Vision', chaosValue: 1200, updatedAt: '2026-12-31T10:00:00Z' },
    'unique6l:shavronnes-wrappings': { itemKey: 'unique6l:shavronnes-wrappings', kind: 'unique', category: 'unique', nameZh: '薛朗的护身长袍', nameEn: "Shavronne's Wrappings", chaosValue: 350, updatedAt: '2026-12-31T10:00:00Z' },
    'unique_map:the-putrid-cloister': { itemKey: 'unique_map:the-putrid-cloister', kind: 'unique_map', category: 'map', nameZh: '腐臭回廊', nameEn: 'The Putrid Cloister', chaosValue: 80, updatedAt: '2026-12-31T10:00:00Z' },
    'map:fortress': { itemKey: 'map:fortress', kind: 'map', category: 'map', nameZh: '堡垒', nameEn: 'Fortress Map', chaosValue: 65, updatedAt: '2026-12-31T10:00:00Z' },
    'map:blighted:t16': { itemKey: 'map:blighted:t16', kind: 'map', category: 'map', nameZh: '菌潮地图', nameEn: 'Blighted Map', chaosValue: 18, updatedAt: '2026-12-31T10:00:00Z' },
    'beast:craicic-chimeral': { itemKey: 'beast:craicic-chimeral', kind: 'beast', category: 'beast', nameZh: '深海鸣蛙', nameEn: 'Craicic Chimeral', chaosValue: 220, updatedAt: '2026-12-31T10:00:00Z' },
    'sanctum:forbidden-tome:83': { itemKey: 'sanctum:forbidden-tome:83', kind: 'seasonal', category: 'seasonal', nameZh: '禁域典籍', nameEn: 'Forbidden Tome', chaosValue: 15, updatedAt: '2026-12-31T10:00:00Z' },
    'logbook:83:knights': { itemKey: 'logbook:83:knights', kind: 'seasonal', category: 'seasonal', nameZh: '先祖秘藏日志', nameEn: 'Expedition Logbook', chaosValue: 45, updatedAt: '2026-12-31T10:00:00Z' },
    'gem1:awakened-multistrike-support': { itemKey: 'gem1:awakened-multistrike-support', kind: 'gem', category: 'gem', nameZh: '多重打击(强辅)', nameEn: 'Awakened Multistrike Support', chaosValue: 9000, updatedAt: '2026-12-31T10:00:00Z' },
    'gem:arc:l20:q20:c0:dalt_x': { itemKey: 'gem:arc:l20:q20:c0:dalt_x', kind: 'gem', category: 'gem', nameZh: '振荡电弧', nameEn: 'Arc of Oscillating', chaosValue: 95, updatedAt: '2026-12-31T10:00:00Z' },
    'base:vaal-regalia:ilvl86': { itemKey: 'base:vaal-regalia:ilvl86', kind: 'base', category: 'base', nameZh: '瓦尔法衣', nameEn: 'Vaal Regalia', chaosValue: 55, updatedAt: '2026-12-31T10:00:00Z' }
  }
  for (let i = 0; i < 600; i++) {
    const key = `base:hubris-circlet-${i}:ilvl86`
    crowdsourcedByKey[key] = { itemKey: key, kind: 'base', category: 'base', nameZh: `灵主之环${i}`, nameEn: `Hubris Circlet ${i}`, chaosValue: 30 + (i % 100), updatedAt: '2026-12-31T10:00:00Z' }
  }
  for (let i = 0; i < 300; i++) {
    const key = `unique:unique-item-${i}`
    crowdsourcedByKey[key] = { itemKey: key, kind: 'unique', category: 'unique', nameZh: `暗金装备${i}`, nameEn: `Unique Item ${i}`, chaosValue: 5 + i, updatedAt: '2026-12-31T10:00:00Z' }
  }
  for (let i = 0; i < 300; i++) {
    const key = `gem:skill-gem-${i}:l20:q20:c0`
    crowdsourcedByKey[key] = { itemKey: key, kind: 'gem', category: 'gem', nameZh: `技能宝石${i}`, nameEn: `Skill Gem ${i}`, chaosValue: 10 + i, updatedAt: '2026-12-31T10:00:00Z' }
  }
  const basesIndex = {}
  for (let i = 0; i < 500; i++) {
    basesIndex[`base ${i}`] = [{ kind: 'base', baseTypeEn: `Vaal Regalia ${i}`, baseTypeCn: `瓦尔法衣${i}`, minIlvl: 86, influences: [], chaosValue: 25 + (i % 80) }]
  }

  const catalog = {
    league: 'S31赛季',
    provider: 'cn-price-db',
    chaosPerDivine: 180,
    updatedAt: '2026-12-31T10:00:00Z',
    indexes: { exactByName, uniques: {}, uniqueMaps: {}, gems: {}, maps: {}, clusters: {}, bases: basesIndex },
    crowdsourcedByKey
  }

  const specialTemplates = [
    { name: '崇高愿景', baseType: '三相珠宝', rarity: 'Unique', isUnidentified: true, quantity: 1 },
    { name: '薛朗的护身长袍', baseType: '秘术长衣', rarity: 'Unique', maxLinks: 6, quantity: 1 },
    { name: '腐臭回廊', baseType: '博物馆地图', rarity: 'Unique', mapTier: 16, quantity: 1 },
    { name: '堡垒', baseType: '堡垒', rarity: 'Normal', category: 'map', quantity: 1 },
    { name: '菌潮海滩地图', baseType: '海滩地图', rarity: 'Normal', mapTier: 16, quantity: 1 },
    { name: '深海鸣蛙', baseType: '深海鸣蛙', rarity: 'Unique', category: 'beast', quantity: 1 },
    { name: '禁域典籍', baseType: '禁域典籍', rarity: 'Normal', areaLevel: 83, quantity: 1 },
    { name: '先祖秘藏日志', baseType: '先祖秘藏日志', rarity: 'Normal', areaLevel: 83, factions: ['烈日骑士'], quantity: 1 },
    { name: '多重打击(强辅)', baseType: '多重打击(强辅)', rarity: 'Gem', gemLevel: 1, gemQuality: 0, quantity: 1 },
    { name: '振荡电弧', baseType: '振荡电弧', rarity: 'Gem', gemLevel: 20, gemQuality: 20, quantity: 1 },
    { name: '电弧', baseType: '电弧', rarity: 'Gem', gemLevel: 20, gemQuality: 20, quantity: 1 },
    { name: '洁净底材', baseType: '瓦尔法衣', rarity: 'Normal', itemLevel: 86, quantity: 1 },
    { name: '随机稀有装', baseType: '瓦尔法衣', rarity: 'Rare', itemLevel: 84, quantity: 1 },
    { name: '无物等稀有装', baseType: '瓦尔法衣', rarity: 'Rare', quantity: 1 },
    { name: '未知通货', baseType: '未知通货', rarity: 'Currency', quantity: 3 }
  ]

  // 1. 校验批处理索引上下文与单条 matchSingleItem 结果逐项严格等价
  const batchContext = createValuationBatchContext(catalog)
  for (const template of specialTemplates) {
    const item = trackedStashEventToValuationItem(template)
    assert.deepEqual(
      matchSingleItem(item, catalog, { batchContext }),
      matchSingleItem(item, catalog),
      `批处理与单条匹配结果不一致：${template.name}`
    )
  }

  // 2. 构造 100 局地图 + 5052 条混合入库事件并验证 MapTrackerService.snapshot() 耗时与口径
  const now = Date.parse('2026-12-31T12:00:00Z')
  const runs = Array.from({ length: 100 }, (_, i) => ({
    id: `run-${i}`,
    league: 'S31赛季',
    areaId: 'MapWorldsStrand',
    areaName: '海滩地图',
    mapTier: 16,
    startedAt: new Date(now - (100 - i) * 300_000 - 180_000).toISOString(),
    endedAt: new Date(now - (100 - i) * 300_000).toISOString(),
    activeDurationMs: 120_000 + (i % 60) * 1000,
    deaths: i % 10 === 0 ? 1 : 0,
    portalsUsed: 1,
    costChaos: 5,
    manualAdjustments: []
  }))
  const stashEvents = []
  for (let i = 0; i < 5052; i++) {
    const runId = i % 25 === 0 ? null : runs[i % runs.length].id
    const recordedAt = runs[i % runs.length].endedAt
    if (i < specialTemplates.length) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, ...specialTemplates[i] })
      continue
    }
    const bucket = i % 20
    if (bucket < 8) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1 + (i % 5), name: `Currency Item ${i % 100}`, baseType: `Currency Item ${i % 100}`, rarity: 'Currency', category: 'currency' })
    } else if (bucket < 10) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1, name: `未知通货${i % 30}`, baseType: `未知通货${i % 30}`, rarity: 'Currency', category: 'currency' })
    } else if (bucket < 12) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1, name: `暗金装备${i % 50}`, baseType: '黄金护甲', rarity: 'Unique', category: 'unique' })
    } else if (bucket < 13) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1, name: `技能宝石${i % 40}`, baseType: `技能宝石${i % 40}`, rarity: 'Gem', category: 'gem', gemLevel: 20, gemQuality: 20 })
    } else if (bucket < 15) {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1, name: '海滩地图', baseType: '海滩地图', rarity: 'Normal', category: 'map', mapTier: 16 })
    } else {
      stashEvents.push({ id: `ev-${i}`, runId, recordedAt, quantity: 1, name: `随机稀有装${i % 200}`, baseType: '瓦尔法衣', rarity: 'Rare', category: 'armour', itemLevel: 84 })
    }
  }

  const crowd = new CrowdsourcedPriceProvider({ realm: 'cn', now: () => now })
  crowd.cachedEnvelope = {
    version: 1,
    etag: 'e1',
    fetchedAt: now,
    snapshot: {
      schemaVersion: 1,
      generatedAt: '2026-12-31T10:00:00Z',
      realms: {
        cn: {
          leagues: {
            'S31赛季': { updatedAt: '2026-12-31T10:00:00Z', chaosPerDivine: 180, itemsByKey: crowdsourcedByKey, emptyByKey: {} }
          }
        }
      }
    }
  }
  const adapter = new CnPriceDbAdapter({ crowdsourcedPriceProvider: crowd })
  adapter.league = 'S31赛季'
  adapter.catalog = catalog
  const service = new MapTrackerService({ now: () => now, priceAdapter: adapter })
  service.settings.enabled = true
  service.settings.valuation = {
    ...service.settings.valuation,
    league: 'S31赛季',
    overrides: { 'item:未知通货': { chaosValue: 2.5 } },
    excludedKeys: ['exact:通货0'],
    minUnitChaos: 2
  }
  service.dashboardRuns = runs
  service.stashEvents = stashEvents

  // 预热底材映射缓存（模拟应用已启动后的稳态）
  service.snapshot()
  service.invalidateSummary('revision')

  const startedAt = performance.now()
  const snap = service.snapshot()
  const elapsedMs = performance.now() - startedAt

  assert.equal(snap.summary.todayCount, 100)
  assert.ok(snap.summary.todayGrossChaos > 10_000)
  assert.equal(snap.summary.windows[24].count, 100)
  assert.ok(elapsedMs < 500, `5052 行重算耗时应远低于秒级卡顿阈值，实际 ${elapsedMs.toFixed(2)}ms`)
})

test('无关客户端日志事件不触发 map=revision 全量重算，状态真实变化时才刷新', async (t) => {
  let now = Date.parse('2026-12-31T10:00:00Z')
  const savedRuns = []
  let activeWrites = 0
  const repository = {
    saveRun: async (run) => { savedRuns.push(run); return run },
    saveActiveRun: async (run) => { activeWrites += 1; return run },
    clearActiveRun: async () => {},
    recentRuns: async () => ({ runs: [...savedRuns], errors: [] }),
    getStashEvents: async () => ({ events: [], errors: [] })
  }
  const service = new MapTrackerService({ now: () => now, repository })
  service.settings.enabled = true
  service.machine = new MapTrackerStateMachine({ now: () => now })
  service.machine.setEnabled(true, now)
  service.machine.setForeground(true, now)
  service.stashEvents = Array.from({ length: 100 }, (_, i) => ({
    id: `ev-${i}`, runId: null, recordedAt: new Date(now).toISOString(), quantity: 1, name: 'Chaos Orb'
  }))

  const rebuildSpy = t.mock.method(service, 'rebuildSummary')
  service.snapshot()
  assert.equal(rebuildSpy.mock.callCount(), 1)

  // 藏身处加载/进入、非地图事件、重复前台设置均不应触发全量重算
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutHideout', loading: true })
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutHideout', loading: false })
  await service.handleEvent({ type: 'atlas-passives', data: {} })
  service.setForeground(false)
  service.setForeground(false)
  assert.equal(rebuildSpy.mock.callCount(), 1)
  assert.equal(activeWrites, 0)
  assert.equal(service.liveGameState, 'in-game')

  // 真正进入地图：activeRun 结构变化触发一次重算
  now += 5000
  service.setForeground(true)
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: 's1', loading: false })
  assert.equal(service.machine.activeRun?.areaId, 'MapWorldsStrand')
  assert.equal(rebuildSpy.mock.callCount(), 2)

  // 进图后回到藏身处结算：结算刷新一次
  now += 15_000
  await service.handleEvent({ type: 'area-entered', areaId: 'HideoutHideout', loading: false })
  assert.equal(service.machine.activeRun, null)
  assert.equal(savedRuns.length, 1)
  assert.equal(rebuildSpy.mock.callCount(), 3)
})

test('非看板页与关闭态跳过后台 map=minute 与存包同步重算，切回看板页立即补算', async (t) => {
  let now = Date.parse('2026-12-31T10:00:50Z')
  const savedEvents = []
  const repository = {
    saveStashEvent: async (event) => { savedEvents.push(event); return event },
    saveActiveRun: async (run) => run,
    clearActiveRun: async () => {},
    recentRuns: async () => ({ runs: [], errors: [] }),
    getStashEvents: async () => ({ events: [...savedEvents], errors: [] })
  }
  const service = new MapTrackerService({ now: () => now, repository })
  service.settings.enabled = true
  service.summaryDate = new Date(now).toDateString()
  service.machine = new MapTrackerStateMachine({ now: () => now })
  service.machine.setEnabled(true, now)
  service.machine.setForeground(true, now)

  const rebuildSpy = t.mock.method(service, 'rebuildSummary')
  const published = []
  service.onSnapshot((snap) => published.push(snap))

  // 初始构建一次
  service.snapshot()
  assert.equal(rebuildSpy.mock.callCount(), 1)

  // 离开首页（如切到 bag / settings / 最小化玩游戏弹出一键存包浮窗）
  service.setSummaryVisible(false)

  // 跨越整分钟 tick：不触发 map=minute 重算，也不广播
  now += 20_000
  await service.processTick()
  assert.equal(rebuildSpy.mock.callCount(), 1)
  assert.equal(published.length, 0)

  // 后台一键存包 10 件：全部落盘入内存，但不触发全量重算与主进程广播
  for (let i = 0; i < 10; i++) {
    await service.recordStashedItem({ name: 'Chaos Orb', quantity: 2 }, `stash-${i}`)
  }
  assert.equal(savedEvents.length, 10)
  assert.equal(service.stashEvents.length, 10)
  assert.equal(rebuildSpy.mock.callCount(), 1)
  assert.equal(published.length, 0)

  // 期间进图并计时：浮窗/标题栏仍实时收到 activeRun 更新，但仍不触发全量 summary 重算
  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: 's2', loading: false })
  now += 3000
  await service.processTick()
  assert.equal(rebuildSpy.mock.callCount(), 1)
  assert.ok(published.length >= 2)
  assert.equal(published.at(-1).activeRun?.activeDurationMs, 3000)

  // 切回首页：立即补算一次最新完整 summary 并推送
  const flushed = service.setSummaryVisible(true)
  assert.equal(flushed, true)
  assert.equal(rebuildSpy.mock.callCount(), 2)
  assert.equal(published.at(-1).summary.todayLoot, 20)
  assert.equal(published.at(-1).summary.todayGrossChaos, 20)

  // 地图追踪关闭态：即使停留在首页，跨分钟也不执行后台重算
  service.settings.enabled = false
  service.machine.finish('disabled', now)
  service.machine.completed.length = 0
  service.snapshot()
  const countBeforeDisabledMinute = rebuildSpy.mock.callCount()
  now += 120_000
  await service.processTick()
  assert.equal(rebuildSpy.mock.callCount(), countBeforeDisabledMinute)
})

test('IPC 广播仅投递主窗口且浮窗剥离重型 summary，首页生命周期联动 summary 可见性', () => {
  const ipcSource = source('electron/modules/ipc/mapTracker.js')
  const overlaySource = source('electron/modules/mapTracker/overlay.js')
  const dashboardSource = source('src/domains/dashboard/useDashboard.js')
  const bagSessionSource = source('electron/modules/bag/sessionController.js')

  assert.equal(/BrowserWindow\.getAllWindows\(\)/.test(ipcSource), false)
  assert.match(ipcSource, /map-tracker:summary-visible/)
  assert.match(ipcSource, /setSummaryVisible/)
  assert.match(ipcSource, /windowsUnchanged:\s*true/)
  assert.match(overlaySource, /buildOverlaySnapshot/)
  assert.equal(/summary:\s*snapshot\.summary/.test(overlaySource), false)
  assert.match(dashboardSource, /onActivated/)
  assert.match(dashboardSource, /onDeactivated/)
  assert.match(dashboardSource, /setSummaryVisible/)
  assert.match(bagSessionSource, /flushPendingPublish/)
})

test('2034 行规模下 58 件连续存包批量落盘并防抖合批发布，消除 map=stash 重算与 IPC 风暴', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-tracker-stash-storm-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const now = Date.parse('2027-01-01T09:55:29Z')
  const repo = new MapTrackerRepository(root)
  const saveEventsSpy = t.mock.method(repo, 'saveStashEvents')

  const runs = Array.from({ length: 60 }, (_, i) => ({
    id: `run-${i}`,
    league: 'S31',
    areaId: 'MapWorldsStrand',
    areaName: '海滩地图',
    mapTier: 16,
    startedAt: new Date(now - (60 - i) * 300_000 - 180_000).toISOString(),
    endedAt: new Date(now - (60 - i) * 300_000).toISOString(),
    activeDurationMs: 150_000,
    deaths: 0,
    portalsUsed: 1,
    costChaos: 5,
    manualAdjustments: []
  }))
  const baseEvents = Array.from({ length: 1976 }, (_, i) => ({
    id: `base-${i}`,
    runId: runs[i % runs.length].id,
    recordedAt: runs[i % runs.length].endedAt,
    quantity: 1 + (i % 4),
    name: i % 3 === 0 ? 'Chaos Orb' : `通货${i % 80}`,
    baseType: i % 3 === 0 ? 'Chaos Orb' : `通货${i % 80}`,
    rarity: 'Currency',
    category: 'currency'
  }))
  await atomicWrite(path.join(repo.root, 'stash-events', '2027-01.json'), { schemaVersion: 1, events: baseEvents }, { compact: true })

  const service = new MapTrackerService({
    repository: repo,
    now: () => now,
    stashPublishDebounceMs: 80,
    stashPublishMaxWaitMs: 300
  })
  t.after(() => service.shutdown({ normal: false }))
  service.settings.enabled = true
  service.machine = new MapTrackerStateMachine({ now: () => now })
  service.machine.setEnabled(true, now)
  service.machine.lastSettledRun = runs.at(-1)
  service.dashboardRuns = runs
  service.stashEvents = [...baseEvents]
  service.stashEventIds = new Set(baseEvents.map((entry) => entry.id))

  // 预热初始快照
  const initialSnap = service.snapshot()
  const initialVersion = initialSnap.summary.summaryVersion
  assert.ok(initialVersion > 0)

  const rebuildSpy = t.mock.method(service, 'rebuildSummary')
  const published = []
  service.onSnapshot((snap) => published.push(snap))

  // 1. 并发 58 件存包：应合并为 1 次批量落盘 + 0 次即时同步发布，flushPendingPublish 立即收口 1 次
  const t0 = performance.now()
  await Promise.all(Array.from({ length: 58 }, (_, i) => service.recordStashedItem({
    name: 'Chaos Orb',
    baseType: 'Chaos Orb',
    rarity: 'Currency',
    category: 'currency',
    quantity: 2
  }, `storm:${i}`)))
  assert.equal(service.stashEvents.length, 2034)
  assert.equal(saveEventsSpy.mock.callCount(), 1, '同批 58 件入库应合并为单次分片写盘')
  assert.equal(published.length, 0, '防抖窗口内不得逐件同步广播快照')
  assert.equal(rebuildSpy.mock.callCount(), 0, '防抖窗口内不得逐件触发 58 次全量重算')

  const flushedSnap = service.flushPendingPublish()
  const elapsedMs = performance.now() - t0
  assert.ok(flushedSnap)
  assert.equal(rebuildSpy.mock.callCount(), 1, '批次收口仅重建 1 次 summary')
  assert.equal(published.length, 1, '批次收口仅推送 1 次快照')
  assert.ok(flushedSnap.summary.summaryVersion > initialVersion)
  assert.equal(flushedSnap.summary.todayLoot, initialSnap.summary.todayLoot + 58 * 2)
  assert.ok(elapsedMs < 500, `2034 行 + 58 件合批耗时应远低于 500ms，实际 ${elapsedMs.toFixed(2)}ms`)

  // 验证磁盘数据完整落盘（2034 条）
  const persisted = await repo.getStashEvents(now)
  assert.equal(persisted.events.length, 2034)

  // 2. 单次零星入库在防抖到期后自动推送 1 次；离开首页会取消挂起定时器
  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 5 }, 'single:1')
  assert.equal(published.length, 1)
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(published.length, 2)
  assert.equal(rebuildSpy.mock.callCount(), 2)
  assert.equal(published.at(-1).summary.todayLoot, initialSnap.summary.todayLoot + 58 * 2 + 5)

  await service.recordStashedItem({ name: 'Chaos Orb', baseType: 'Chaos Orb', quantity: 3 }, 'hidden:1')
  service.setSummaryVisible(false)
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(published.length, 2, '切离首页后不得触发已取消的防抖发布')
  assert.equal(service.setSummaryVisible(true), true, '切回首页立即补算一次最新摘要')
  assert.equal(published.length, 3)
  assert.equal(published.at(-1).summary.todayLoot, initialSnap.summary.todayLoot + 58 * 2 + 8)
})

test('进行中刷图每秒仅耗时变化时保持 summaryVersion 稳定，避免重复重建 summary', async (t) => {
  let now = Date.parse('2027-01-01T10:00:00Z')
  const service = new MapTrackerService({
    now: () => now,
    repository: {
      saveRun: async (run) => run,
      saveActiveRun: async (run) => run,
      clearActiveRun: async () => {},
      recentRuns: async () => ({ runs: [], errors: [] }),
      getStashEvents: async () => ({ events: [], errors: [] })
    }
  })
  t.after(() => service.shutdown({ normal: false }))
  service.settings.enabled = true
  service.summaryDate = new Date(now).toDateString()
  service.machine = new MapTrackerStateMachine({ now: () => now })
  service.machine.setEnabled(true, now)
  service.machine.setForeground(true, now)

  await service.handleEvent({ type: 'area-entered', areaId: 'MapWorldsStrand', seed: 'v1', loading: false })
  const snap1 = service.snapshot()
  const v1 = snap1.summary.summaryVersion
  assert.ok(v1 > 0)

  const rebuildSpy = t.mock.method(service, 'rebuildSummary')
  now += 1000
  await service.processTick()
  const snap2 = service.snapshot()
  assert.equal(rebuildSpy.mock.callCount(), 0)
  assert.equal(snap2.summary.summaryVersion, v1, '仅 activeDurationMs 增长时 summaryVersion 必须保持不变')
  assert.equal(snap2.summary.activeRunSummary.activeDurationMs, 1000)
})

function loadRegisterMapTrackerHandlersForTest() {
  const raw = source('electron/modules/ipc/mapTracker.js')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*\r?\n/gm, '')
    .replace(/export\s+function\s+registerMapTrackerHandlers/, 'function registerMapTrackerHandlers')
  const handlers = new Map()
  const listeners = new Map()
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => listeners.set(channel, fn)
  }
  const sandbox = {
    ipcMain,
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    withStallMonitorPaused: async (_reason, fn) => fn(),
    getFixedOverlayDragBounds: (point) => ({ x: point.x, y: point.y, width: 320, height: 64 }),
    MAP_TRACKER_OVERLAY_SIZE: { width: 320, height: 64 },
    object: mapTrackerValidation.mapTrackerIpcObject,
    text: mapTrackerValidation.mapTrackerIpcText,
    sanitizeMapTrackerManualLoot: mapTrackerValidation.sanitizeMapTrackerManualLoot,
    sanitizeMapTrackerPatch: mapTrackerValidation.sanitizeMapTrackerPatch,
    sanitizeMapTrackerQuery: mapTrackerValidation.sanitizeMapTrackerQuery,
    sanitizeMapTrackerRunPatch: mapTrackerValidation.sanitizeMapTrackerRunPatch,
    Number,
    Boolean,
    String
  }
  vm.runInNewContext(`${raw}\nthis.registerMapTrackerHandlers = registerMapTrackerHandlers;`, sandbox, {
    filename: 'electron/modules/ipc/mapTracker.js'
  })
  return {
    registerMapTrackerHandlers: sandbox.registerMapTrackerHandlers,
    handlers,
    listeners
  }
}

function createMockMainWindow(id = 101) {
  const win = new EventEmitter()
  const webContents = new EventEmitter()
  const sent = []
  let loadingMainFrame = false
  let visible = true
  let minimized = false
  webContents.id = id
  webContents.send = (channel, payload) => sent.push({ channel, payload })
  webContents.isLoadingMainFrame = () => loadingMainFrame
  win.webContents = webContents
  win.isDestroyed = () => false
  win.isVisible = () => visible
  win.isMinimized = () => minimized
  return {
    win,
    webContents,
    sent,
    setLoadingMainFrame: (value) => { loadingMainFrame = value },
    setVisible: (value) => { visible = value },
    setMinimized: (value) => { minimized = value }
  }
}

test('P1-2a/P1-2b：浮窗 getStatus 走 allowStaleSummary 且不污染主窗口游标，主窗口预热与加载期不提前置位 lastSentSummaryVersion', async (t) => {
  let now = Date.parse('2027-01-01T10:00:00Z')
  const savedEvents = []
  const service = new MapTrackerService({
    now: () => now,
    repository: {
      saveStashEvent: async (event) => { savedEvents.push(event); return event },
      saveRun: async (run) => run,
      saveActiveRun: async (run) => run,
      clearActiveRun: async () => {},
      recentRuns: async () => ({ runs: [], errors: [] }),
      getStashEvents: async () => ({ events: [...savedEvents], errors: [] })
    }
  })
  t.after(() => service.shutdown({ normal: false }))
  service.settings.enabled = true
  service.summaryDate = new Date(now).toDateString()
  service.machine = new MapTrackerStateMachine({ now: () => now })
  service.machine.setEnabled(true, now)
  service.machine.setForeground(true, now)

  const { registerMapTrackerHandlers, handlers, listeners } = loadRegisterMapTrackerHandlersForTest()
  const mockWin = createMockMainWindow(77)
  const overlayWebContents = { id: 88 }
  registerMapTrackerHandlers(service, { getMainWindow: () => mockWin.win })

  const statusHandler = handlers.get('map-tracker:status')
  const summaryVisibleListener = listeners.get('map-tracker:summary-visible')
  assert.equal(typeof statusHandler, 'function')
  assert.equal(typeof summaryVisibleListener, 'function')

  // 1. P1-2b: 主窗口启动预热调用 map-tracker:status（如 mainRuntime.js 丢弃返回值）不得提前置位 lastSentSummaryVersion
  const warmupRes = await statusHandler({ sender: mockWin.webContents }, {})
  assert.equal(warmupRes.success, true)
  const v1 = warmupRes.data.summary.summaryVersion
  assert.ok(v1 > 0)

  service.publish()
  assert.equal(mockWin.sent.length, 1)
  assert.ok(mockWin.sent[0].payload.summary.windows, '预热 getStatus 后的首次主窗口 onSnapshot 必须下发完整 windows')
  assert.equal(mockWin.sent[0].payload.summary.windowsUnchanged, undefined)

  // 同版本二次推送才切入 windowsUnchanged 轻量通道
  service.publish()
  assert.equal(mockWin.sent.length, 2)
  assert.equal(mockWin.sent[1].payload.summary.windows, undefined)
  assert.equal(mockWin.sent[1].payload.summary.windowsUnchanged, true)

  // 2. P1-2a: 主窗口切离首页 -> 后台入库产生 summaryDirty -> 浮窗调用 map-tracker:status 不触发重算、不误清 summaryDirty、不污染主窗口游标
  summaryVisibleListener({ sender: mockWin.webContents }, false)
  assert.equal(service.summaryVisible, false)
  await service.recordStashedItem({ name: 'Chaos Orb', quantity: 15 }, 'overlay-race:1')
  assert.equal(service.summaryDirty, true)

  const rebuildSpy = t.mock.method(service, 'rebuildSummary')
  const overlayRes = await statusHandler({ sender: overlayWebContents }, {})
  assert.equal(overlayRes.success, true)
  assert.equal(rebuildSpy.mock.callCount(), 0, '浮窗 getStatus 必须传 allowStaleSummary: true，不得触发全量重建')
  assert.equal(service.summaryDirty, true, '浮窗 getStatus 不得误清主窗口的 summaryDirty')
  assert.equal(overlayRes.data.summary.summaryVersion, v1)

  // 主窗口切回首页：立即触发补算并向主窗口下发完整新版 windows
  summaryVisibleListener({ sender: mockWin.webContents }, true)
  assert.equal(rebuildSpy.mock.callCount(), 1)
  const afterReturn = mockWin.sent.at(-1).payload
  assert.ok(afterReturn.summary.summaryVersion > v1)
  assert.ok(afterReturn.summary.windows, '切回首页必须向主窗口发送完整新版 windows')
  assert.equal(afterReturn.summary.windowsUnchanged, undefined)
  assert.equal(afterReturn.summary.todayLoot, 15)

  // 3. P1-2b: 主窗口重载/加载期间（isLoadingMainFrame=true 与 did-finish-load）不得置位或残留 lastSentSummaryVersion
  mockWin.setLoadingMainFrame(true)
  service.publish()
  const duringLoad = mockWin.sent.at(-1).payload
  assert.ok(duringLoad.summary.windows, '加载期间推送不得剥离 windows')
  assert.equal(duringLoad.summary.windowsUnchanged, undefined)

  mockWin.setLoadingMainFrame(false)
  mockWin.webContents.emit('did-finish-load')
  service.publish()
  const firstAfterLoad = mockWin.sent.at(-1).payload
  assert.ok(firstAfterLoad.summary.windows, 'did-finish-load 后的首次推送必须下发完整 windows')
  assert.equal(firstAfterLoad.summary.windowsUnchanged, undefined)

  service.publish()
  const secondAfterLoad = mockWin.sent.at(-1).payload
  assert.equal(secondAfterLoad.summary.windows, undefined)
  assert.equal(secondAfterLoad.summary.windowsUnchanged, true)
})
