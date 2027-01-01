import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import { buildAtlasGraph, isConnectedToStart } from '../src/utils/atlasTree/index.js'
import {
  LOCKED_PLAN_SCHEMA_VERSION,
  buildChallengeGuidePlan,
  createLockedPlanSnapshot,
  isValidLockedPlanSnapshot,
  reorderLockedPlanWaves
} from '../shared/challengePlanner.js'
import { ChallengeStateRepository } from '../electron/modules/challenges/stateRepository.js'
import { useAtlasTreeStore } from '../src/stores/atlasTree.js'
import { CHALLENGES_STORAGE_KEY, useChallengesStore } from '../src/stores/challenges.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8')
)
const RULES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8')
)
const ATLAS_GRAPH = buildAtlasGraph(
  JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
)

const BASE_PRICES = {
  ritual: { chaosValue: 2 },
  ultimatum: { chaosValue: 5 },
  incursion: { chaosValue: 1.5 },
  expedition: { chaosValue: 2 },
  breach: { chaosValue: 3 },
  legion: { chaosValue: 3 },
  betrayal: { chaosValue: 1.5 },
  blight: { chaosValue: 1.5 },
  bestiary: { chaosValue: 4 },
  abyss: { chaosValue: 2.5 }
}

function createMemoryStorage(initial = null) {
  const map = new Map()
  if (initial) map.set(CHALLENGES_STORAGE_KEY, JSON.stringify(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear()
  }
}

function makeBaseDoneExcept(openIndices) {
  const openSet = new Set(openIndices)
  const map = {}
  for (const ch of CATALOG.challenges) {
    if (openSet.has(ch.index)) continue
    map[String(ch.index)] = {
      completed: true,
      current: ch.requiredCount,
      target: ch.requiredCount
    }
  }
  return map
}

function build29UserSyncedPayload({
  ch9Done = false,
  sub95 = 27,
  sub137 = 0,
  sub1310 = 4,
  ch13Done = false,
  sub276 = 0,
  ch27Done = false,
  sub321 = 116,
  sub404 = 100,
  sub405 = 14
} = {}) {
  const challenges = makeBaseDoneExcept([9, 13, 27, 28, 29, 32, 34, 37, 38, 39, 40])
  challenges['9'] = { completed: ch9Done, current: ch9Done ? 5 : 4, target: 5 }
  challenges['13'] = { completed: ch13Done, current: ch13Done ? 5 : 3, target: 5 }
  challenges['27'] = { completed: ch27Done, current: ch27Done ? 6 : 2, target: 6 }
  challenges['28'] = { completed: false, current: 4, target: 7 }
  challenges['29'] = { completed: false, current: 8, target: 30 }
  challenges['32'] = { completed: false, current: 1, target: 2 }
  challenges['34'] = { completed: false, current: 0, target: 5 }
  challenges['37'] = { completed: false, current: 1, target: 3 }
  challenges['38'] = { completed: false, current: 0, target: 3 }
  challenges['39'] = { completed: false, current: 0, target: 3 }
  challenges['40'] = { completed: false, current: 2, target: 4 }

  const subItems = {
    '9.1': { completed: true, current: 50, target: 50 },
    '9.2': { completed: true, current: 30, target: 30 },
    '9.5': { completed: sub95 >= 30, current: sub95, target: 30 },
    '9.9': { completed: true, current: 100, target: 100 },
    '9.10': { completed: true, current: 30, target: 30 },
    '13.1': { completed: true, current: 5, target: 5 },
    '13.2': { completed: true, current: 5, target: 5 },
    '13.5': { completed: true, current: 5, target: 5 },
    '13.7': { completed: sub137 >= 5, current: sub137, target: 5 },
    '13.10': { completed: sub1310 >= 5, current: sub1310, target: 5 },
    '27.1': { completed: true, current: 1, target: 1 },
    '27.9': { completed: true, current: 1, target: 1 },
    '27.6': { completed: sub276 >= 1, current: sub276, target: 1 },
    '28.1': { completed: true, current: 1, target: 1 },
    '28.2': { completed: true, current: 1, target: 1 },
    '28.4': { completed: true, current: 1, target: 1 },
    '28.7': { completed: true, current: 1, target: 1 },
    '32.1': { completed: sub321 >= 250, current: sub321, target: 250 },
    '32.3': { completed: true, current: 200, target: 200 },
    '37.1': { completed: false, current: 2, target: 5 },
    '37.3': { completed: true, current: 5, target: 5 },
    '37.4': { completed: false, current: 2, target: 5 },
    '40.3': { completed: true, current: 50, target: 50 },
    '40.4': { completed: sub404 >= 150, current: sub404, target: 150 },
    '40.5': { completed: sub405 >= 100, current: sub405, target: 100 },
    '40.6': { completed: true, current: 100, target: 100 }
  }

  const completedCount = Object.values(challenges).filter((c) => c.completed).length
  return {
    ok: true,
    syncedAt: '2027-01-02T01:00:00.000Z',
    accountName: 'ExileTester#1131',
    season: { value: '%E5%B7%AB%E4%BC%9A', label: '巫会' },
    completedCount,
    totalCount: 40,
    atlasPoints: 150,
    synced: {
      challenges,
      subItems,
      atlasPoints: 150
    }
  }
}

function capturePlanFingerprint(storeOrPlan) {
  const boardGroups = (storeOrPlan.boardGroups || []).map((g) => ({
    id: g.id,
    order: g.order,
    waveIds: [...(g.waveIds || [])],
    nodeIds: g.atlasPlan ? [...g.atlasPlan.allocatedNodeIds] : null,
    variants: g.atlasPlan ? { ...(g.atlasPlan.variants || {}) } : null,
    usedPoints: g.atlasPlan?.usedPoints ?? null,
    budget: g.atlasPlan?.budget ?? null
  }))
  const waves = (storeOrPlan.waves || []).map((w) => ({
    id: w.id,
    order: w.order,
    waveKind: w.waveKind,
    mappingOrder: w.mappingOrder,
    targetedOrder: w.targetedOrder,
    boardGroupId: w.boardGroupId,
    boardOrder: w.boardOrder,
    threads: (w.mapSetup?.threads || []).map((t) => ({ id: t.id, count: t.count })),
    nodeIds: w.atlasPlan ? [...w.atlasPlan.allocatedNodeIds] : null,
    targets: (w.targets || []).map((t) => ({
      challengeIndex: t.challengeIndex,
      role: t.role,
      subIds: (t.subItems || []).map((s) => s.id)
    }))
  }))
  return { boardGroups, waves }
}

test('首次生成即刻锁定持久化快照，旧版无 lockedPlan 且倒序 pinnedWaveOrder 自动修复并落盘', async () => {
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  // 模拟真实老用户状态文件：已有 29/40 同步进度和旧 bug 留下的倒序 pinnedWaveOrder，但无 lockedPlan
  const legacy29 = build29UserSyncedPayload()
  const storage = createMemoryStorage({
    schemaVersion: 1,
    syncedAt: '2027-01-01T16:38:45.324Z',
    syncedAccountName: 'ExileTester#1131',
    syncedSeason: { value: '%E5%B7%AB%E4%BC%9A', label: '巫会' },
    syncedData: legacy29.synced,
    manualOverrides: { challenges: {}, subItems: {} },
    atlasBudgetOverride: null,
    preferredMechanics: [],
    excludedMechanics: [],
    pinnedWaveOrder: [
      'wave_endgame_thread_finish',
      'wave_cleanup_eater_32',
      'wave_nightmare_t17',
      'wave_thread_combo:abyss+betrayal+breach',
      'wave_thread_combo:legion'
    ]
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  // 1. 立即生成并持久化 lockedPlan 快照，不再沿用旧倒序 pinnedWaveOrder
  assert.ok(isValidLockedPlanSnapshot(store.lockedPlan, CATALOG))
  assert.equal(store.lockedPlan.version, LOCKED_PLAN_SCHEMA_VERSION)
  const persisted = JSON.parse(storage.getItem(CHALLENGES_STORAGE_KEY))
  assert.ok(isValidLockedPlanSnapshot(persisted.lockedPlan, CATALOG), '首次加载无快照时必须立即持久化 lockedPlan')

  const mappingWaves = store.waves.filter((w) => w.waveKind === 'mapping')
  assert.equal(mappingWaves[0].id, 'wave_thread_combo:abyss+betrayal+breach', '丝线主力波次应排回第 1 波')
  assert.equal(mappingWaves[0].mappingOrder, 1)
  assert.equal(mappingWaves[0].isCurrentActive, true)
  assert.ok(store.boardGroups.length >= 1)
  for (const g of store.boardGroups) {
    assert.ok(g.atlasPlan && g.atlasPlan.allocatedNodeIds.length > 0)
    assert.equal(isConnectedToStart(ATLAS_GRAPH, g.atlasPlan.allocatedNodeIds), true)
  }
})

test('核心不变量：多波次同盘与多套盘场景下，完成单子项/部分主攻/整波后同步进度与手勾，顺序、内容、波次号与全部异界天赋盘 100% 不变', async () => {
  // === 场景 A：29/40 多波次共用一套蓝王主力盘 ===
  setActivePinia(createPinia())
  const atlasStoreA = useAtlasTreeStore()
  await atlasStoreA.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })
  atlasStoreA.variantMarket = {
    loading: false,
    ready: true,
    error: '',
    source: 'test',
    fetchedAt: '2027-01-02T00:00:00.000Z',
    league: '巫会',
    divineChaos: 180,
    itemPrices: { ...BASE_PRICES }
  }

  const base29 = build29UserSyncedPayload()
  const storageA = createMemoryStorage({
    schemaVersion: 1,
    syncedAt: '2027-01-01T16:38:45.324Z',
    syncedSeason: { value: '%E5%B7%AB%E4%BC%9A', label: '巫会' },
    syncedData: base29.synced,
    manualOverrides: { challenges: {}, subItems: {} }
  })
  const storeA = useChallengesStore()
  await storeA.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: storageA,
    skipAutoMarketLoad: true
  })

  const baselineA = capturePlanFingerprint(storeA)
  assert.ok(baselineA.boardGroups.length >= 1)
  assert.ok(baselineA.waves.filter((w) => w.waveKind === 'mapping').length >= 4)

  // A1: 完成单条子项 #9.5（使 #9 达 5/5 完成）与 #13.10（4->5）并点击同步进度 + 市价剧烈波动
  atlasStoreA.variantMarket = {
    ...atlasStoreA.variantMarket,
    itemPrices: {
      ...BASE_PRICES,
      breach: { chaosValue: 9 },
      abyss: { chaosValue: 0.5 },
      ritual: { chaosValue: 0.2 }
    }
  }
  await storeA.syncFromOfficial({
    syncImpl: async () => build29UserSyncedPayload({
      ch9Done: true,
      sub95: 30,
      sub1310: 5,
      sub321: 140
    })
  })
  assert.deepEqual(capturePlanFingerprint(storeA), baselineA, '完成 #9.5/#13.10 并同步进度后，方案组、波次顺序、波次内容与天赋盘节点必须 100% 不变')
  const w1AfterPartial = storeA.waves.find((w) => w.mappingOrder === 1)
  assert.equal(w1AfterPartial.completed, false, '第 1 波还有 #13.7 未完成，不应提前标已完成')
  assert.equal(w1AfterPartial.targets.find((t) => t.challengeIndex === 9)?.completed, true, '#9 应原地标为已完成')
  assert.equal(
    w1AfterPartial.targets.find((t) => t.challengeIndex === 13)?.subItems.find((s) => s.id === '13.10')?.completed,
    true,
    '#13.10 应原地标为已完成'
  )

  // A2: 再完成第 1 波剩余主攻 #13.7（使 #13 达 5/5）并点击同步进度 -> 第 1 波原地标已完成、顺延到第 2 波，绝不重编回第 1 波！
  await storeA.syncFromOfficial({
    syncImpl: async () => build29UserSyncedPayload({
      ch9Done: true,
      sub95: 30,
      sub137: 5,
      sub1310: 5,
      ch13Done: true,
      sub321: 170
    })
  })
  assert.deepEqual(capturePlanFingerprint(storeA), baselineA, '整波完成后同步进度，所有波次编号、顺序、内容及共享天赋盘节点仍须 100% 不变')
  const w1Done = storeA.waves.find((w) => w.id === baselineA.waves[0].id)
  const w2Next = storeA.waves.find((w) => w.id === baselineA.waves[1].id)
  assert.equal(w1Done.mappingOrder, 1, '第 1 波完成后仍保留原波次号 1')
  assert.equal(w1Done.completed, true, '第 1 波全部主攻完成后应原地标记为已完成')
  assert.equal(w1Done.isCurrentActive, false)
  assert.equal(w2Next.mappingOrder, 2, '第 2 波必须保持波次号 2，严禁被重编回第 1 波')
  assert.equal(w2Next.completed, false)
  assert.equal(w2Next.isCurrentActive, true, '当前进行中波次应自然顺延至第 2 波')

  // A3: 手动勾选完成第 2 波全部主攻项与顺带 #29，再取消勾选 #13.7 -> 顺序/内容/天赋盘依旧纹丝不动
  for (const t of w2Next.targets.filter((item) => item.role !== 'synergy')) {
    if (t.subItems.length > 0) {
      for (const s of t.subItems) storeA.toggleSubItem(t.challengeIndex, s.id, true)
    } else {
      storeA.toggleChallenge(t.challengeIndex, true)
    }
  }
  storeA.toggleChallenge(29, true)
  assert.deepEqual(capturePlanFingerprint(storeA), baselineA)
  assert.equal(storeA.waves.find((w) => w.mappingOrder === 2)?.completed, true)
  assert.equal(storeA.waves.find((w) => w.mappingOrder === 3)?.isCurrentActive, true)

  storeA.toggleSubItem(13, '13.7', false)
  assert.deepEqual(capturePlanFingerprint(storeA), baselineA)
  assert.equal(storeA.waves.find((w) => w.mappingOrder === 1)?.completed, false)
  assert.equal(storeA.waves.find((w) => w.mappingOrder === 1)?.isCurrentActive, true)

  // === 场景 B：0/40 多套天赋盘（>=2 套盘）完整走通第 1 套盘全部完成 -> 第 1 套盘原地标完成、第 2 套盘与全部节点纹丝不动 ===
  setActivePinia(createPinia())
  const atlasStoreB = useAtlasTreeStore()
  await atlasStoreB.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })
  const storeB = useChallengesStore()
  await storeB.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })
  const baselineB = capturePlanFingerprint(storeB)
  assert.ok(baselineB.boardGroups.length >= 2, '0/40 应包含多套天赋盘')

  // 完成第 1 套天赋盘下全部波次的所有主攻挑战
  const firstBoardPrimaryIndices = new Set(
    storeB.boardGroups[0].waves.flatMap((w) =>
      w.targets.filter((t) => t.role !== 'synergy').map((t) => t.challengeIndex)
    )
  )
  for (const idx of firstBoardPrimaryIndices) {
    storeB.toggleChallenge(idx, true)
  }
  assert.deepEqual(capturePlanFingerprint(storeB), baselineB, '完成整个第 1 套天赋盘后，所有方案组数量、ID、波次映射与每张天赋盘节点列表必须 100% 一致')
  assert.equal(storeB.boardGroups[0].order, 1)
  assert.equal(storeB.boardGroups[0].completed, true, '第 1 套天赋盘全部波次完成后应原地标为已完成')
  assert.equal(storeB.boardGroups[1].order, 2, '第 2 套天赋盘编号仍为 2，绝不重编回 1')
  assert.equal(storeB.boardGroups[1].isCurrentActive, true, '第 2 套天赋盘自然成为当前活跃方案')
})

test('持久化落盘重启恢复后再同步进度：方案组、波次顺序、波次内容与天赋盘 100% 不变', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'challenge-locked-plan-test-'))
  const stateFile = path.join(tmpDir, 'challenges-state.json')
  try {
    const repo = new ChallengeStateRepository(stateFile)
    const stateApi = {
      loadState: () => repo.load(),
      saveState: (s) => repo.save(s)
    }

    // 1. 首次启动（带 29/40 同步进度并落盘）
    setActivePinia(createPinia())
    const atlas1 = useAtlasTreeStore()
    await atlas1.ensureLoaded({
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      skipAutoMarketLoad: true
    })
    const store1 = useChallengesStore()
    await store1.ensureLoaded({
      catalogOverride: CATALOG,
      rulesOverride: RULES,
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      stateApiOverride: stateApi,
      skipAutoMarketLoad: true
    })
    await store1.syncFromOfficial({ syncImpl: async () => build29UserSyncedPayload() })
    store1.replanWaveOrder()
    await store1.flushPendingPersist()

    const fpBeforeRestart = capturePlanFingerprint(store1)
    assert.equal(fs.existsSync(stateFile), true)
    const rawOnDisk = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    assert.ok(isValidLockedPlanSnapshot(rawOnDisk.lockedPlan, CATALOG))

    // 2. 模拟应用完全重启（新建 Pinia 实例与空白 localStorage，仅从主进程文件恢复）
    setActivePinia(createPinia())
    const atlas2 = useAtlasTreeStore()
    await atlas2.ensureLoaded({
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      skipAutoMarketLoad: true
    })
    const store2 = useChallengesStore()
    await store2.ensureLoaded({
      catalogOverride: CATALOG,
      rulesOverride: RULES,
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      stateApiOverride: stateApi,
      skipAutoMarketLoad: true
    })

    assert.deepEqual(capturePlanFingerprint(store2), fpBeforeRestart, '重启恢复后方案组、波次与天赋盘必须 100% 还原')

    // 3. 重启后刷完第 1 波再点击同步进度 -> 仍然 100% 保持原锁定快照
    await store2.syncFromOfficial({
      syncImpl: async () => build29UserSyncedPayload({
        ch9Done: true,
        sub95: 30,
        sub137: 5,
        sub1310: 5,
        ch13Done: true
      })
    })
    await store2.flushPendingPersist()

    assert.deepEqual(capturePlanFingerprint(store2), fpBeforeRestart, '重启后再次同步进度，方案组、波次顺序、内容与天赋盘仍须 100% 不变')
    assert.equal(store2.waves.find((w) => w.mappingOrder === 1)?.completed, true)
    assert.equal(store2.waves.find((w) => w.mappingOrder === 2)?.isCurrentActive, true)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('修改玩法偏好不自动改盘；点击「重排顺序」取消不动、确认才全局重算并更新快照', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  // 先勾选完成一些挑战，记录锁定指纹
  store.toggleChallenge(8, true)
  store.toggleChallenge(12, true)
  const fpLocked = capturePlanFingerprint(store)
  const lockedJsonBefore = JSON.stringify(store.lockedPlan)

  // 1. 修改玩法偏好与预算 -> 仅保存配置本身，严禁自动修改已锁定的波次顺序、内容或天赋盘
  store.setMechanicPreference('ultimatum', 'preferred')
  store.setMechanicPreference('ritual', 'excluded')
  store.setAtlasBudget(115)
  assert.equal(store.getMechanicPreference('ultimatum'), 'preferred')
  assert.equal(store.getMechanicPreference('ritual'), 'excluded')
  assert.equal(store.atlasBudgetOverride, 115)
  assert.deepEqual(capturePlanFingerprint(store), fpLocked, '修改玩法偏好/预算时绝不得自动改写已锁定波次与天赋盘')
  assert.equal(JSON.stringify(store.lockedPlan), lockedJsonBefore)

  // 2. 点击「重排顺序」并在二次确认弹窗点「取消」 -> 零改动
  let confirmCalls = 0
  const cancelRes = await store.requestReplanOrder({
    confirmImpl: async () => {
      confirmCalls += 1
      return false
    }
  })
  assert.equal(confirmCalls, 1)
  assert.equal(cancelRes.ok, false)
  assert.equal(cancelRes.cancelled, true)
  assert.equal(cancelRes.replanned, false)
  assert.deepEqual(capturePlanFingerprint(store), fpLocked, '点击取消后方案必须 100% 保持原样')
  assert.equal(JSON.stringify(store.lockedPlan), lockedJsonBefore)

  // 3. 点击「重排顺序」并点「确认」 -> 按当前剩余挑战、偏好与预算重新规划并刷新持久化快照，且保留挑战进度
  const confirmRes = await store.requestReplanOrder({
    confirmImpl: async () => {
      confirmCalls += 1
      return true
    }
  })
  assert.equal(confirmCalls, 2)
  assert.equal(confirmRes.ok, true)
  assert.equal(confirmRes.cancelled, false)
  assert.equal(confirmRes.replanned, true)
  assert.equal(store.challenges.find((c) => c.index === 8)?.completed, true, '确认重排不得影响挑战完成进度')
  assert.equal(store.challenges.find((c) => c.index === 12)?.completed, true, '确认重排不得影响挑战完成进度')
  assert.equal(
    store.waves.some((w) => w.stageType === 'non_thread_combo'),
    false,
    '确认重排后已完成的 #8/#12 不再出现在新规划的波次中'
  )
  assert.ok(
    store.waves.some((w) => (w.mapSetup?.threads || []).some((t) => t.id === 'ultimatum')),
    '确认重排后优先偏好 ultimatum 应生效'
  )
  assert.ok(
    store.waves.every((w) => !(w.mapSetup?.threads || []).some((t) => t.id === 'ritual')),
    '确认重排后排除偏好 ritual 应生效'
  )
  assert.ok(
    store.boardGroups.every((g) => !g.atlasPlan || g.atlasPlan.usedPoints <= 115),
    '确认重排后新预算 115 点应生效'
  )
  const savedAfterConfirm = JSON.parse(storage.getItem(CHALLENGES_STORAGE_KEY))
  assert.deepEqual(savedAfterConfirm.lockedPlan, store.lockedPlan, '确认重排后新锁定快照必须持久化落盘')
})

test('手动调整波次顺序仅更新顺序、不篡改波次内容与已锁定天赋盘，后续同步仍保持新顺序', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  const beforeMapping = store.waves.filter((w) => w.waveKind === 'mapping')
  assert.ok(beforeMapping.length >= 3)
  const beforeContentById = new Map(
    beforeMapping.map((w) => [
      w.id,
      {
        targets: w.targets.map((t) => ({ challengeIndex: t.challengeIndex, role: t.role, subIds: t.subItems.map((s) => s.id) })),
        nodeIds: [...w.atlasPlan.allocatedNodeIds],
        variants: { ...(w.atlasPlan.variants || {}) }
      }
    ])
  )

  // 手动反转刷图波次顺序
  const nextOrder = beforeMapping.map((w) => w.id).reverse()
  const appliedOrder = store.reorderWaves(nextOrder)
  assert.deepEqual(appliedOrder, nextOrder)

  const afterMapping = store.waves.filter((w) => w.waveKind === 'mapping')
  assert.deepEqual(afterMapping.map((w) => w.id), nextOrder)
  assert.deepEqual(afterMapping.map((w) => w.mappingOrder), nextOrder.map((_, i) => i + 1))

  // 断言每个波次的内容与已锁定天赋盘节点 100% 未被篡改
  for (const w of afterMapping) {
    const expected = beforeContentById.get(w.id)
    assert.deepEqual(
      w.targets.map((t) => ({ challengeIndex: t.challengeIndex, role: t.role, subIds: t.subItems.map((s) => s.id) })),
      expected.targets,
      `手动调序不得篡改波次 ${w.id} 的挑战内容`
    )
    assert.deepEqual(
      w.atlasPlan.allocatedNodeIds,
      expected.nodeIds,
      `手动调序不得篡改波次 ${w.id} 的已锁定异界天赋盘`
    )
    assert.deepEqual(w.atlasPlan.variants, expected.variants)
  }

  // 后续同步进度后依然严格保持新顺序、原内容与原天赋盘
  const fpAfterReorder = capturePlanFingerprint(store)
  await store.syncFromOfficial({
    syncImpl: async () => build29UserSyncedPayload({ ch9Done: true, sub95: 30 })
  })
  assert.deepEqual(capturePlanFingerprint(store), fpAfterReorder, '手动调序后同步进度必须严格保持新顺序、原内容与原天赋盘')

  // 纯函数 reorderLockedPlanWaves 校验：不改动原始快照对象且无节点变更
  const freshPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_PRICES
  })
  const snap = createLockedPlanSnapshot(freshPlan)
  const mappingIds = snap.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  const reorderedSnap = reorderLockedPlanWaves(snap, [mappingIds[mappingIds.length - 1], ...mappingIds.slice(0, -1)])
  assert.equal(reorderedSnap.waves.filter((w) => w.waveKind === 'mapping')[0].id, mappingIds[mappingIds.length - 1])
  assert.equal(snap.waves.filter((w) => w.waveKind === 'mapping')[0].id, mappingIds[0], '原快照应保持不可变')
})

test('赛季切换自动刷新锁定快照；同赛季 URL 编码差异绝不误判为切换；UI 二次确认与已完成折叠契约校验', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  // 1. 首次同步赛季「巫会」，再次同步同赛季不同编码（%E5%B7%AB%E4%BC%9A vs S30巫会赛季）不误触重算
  const fpInitial = capturePlanFingerprint(store)
  await store.syncFromOfficial({
    syncImpl: async () => ({
      ...build29UserSyncedPayload(),
      season: { value: '%E5%B7%AB%E4%BC%9A', label: '巫会' }
    })
  })
  assert.deepEqual(capturePlanFingerprint(store), fpInitial)

  await store.syncFromOfficial({
    syncImpl: async () => ({
      ...build29UserSyncedPayload({ ch9Done: true, sub95: 30 }),
      season: { value: 'S30巫会赛季', label: 'S30巫会赛季' }
    })
  })
  assert.deepEqual(capturePlanFingerprint(store), fpInitial, '同赛季不同前缀/编码表述绝不得误判为赛季切换')

  // 2. 真正切换到不同赛季（例如「新赛季」）-> 自动重新生成并更新锁定快照
  await store.syncFromOfficial({
    syncImpl: async () => ({
      ...build29UserSyncedPayload({ ch9Done: true, sub95: 30 }),
      season: { value: 'NextLeague', label: 'NextLeague' }
    })
  })
  assert.notDeepEqual(capturePlanFingerprint(store), fpInitial, '真正赛季切换时应自动重算并刷新锁定快照')

  // 3. UI 契约校验：二次确认弹窗 + 已完成原地折叠与 checkbox 真实状态绑定
  const viewSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/ChallengesView.vue'), 'utf8')
  assert.match(viewSrc, /ElMessageBox\.confirm/, 'ChallengesView 点击重排顺序必须调用 ElMessageBox.confirm 二次确认')
  assert.match(viewSrc, /requestReplanOrder/, 'ChallengesView 应通过 store.requestReplanOrder 执行确认门控')
  assert.match(viewSrc, /不影响挑战完成进度/, '二次确认文案应明确说明不影响挑战完成进度')

  const boardGroupSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeBoardGroup.vue'), 'utf8')
  assert.match(boardGroupSrc, /board-group--completed/, 'ChallengeBoardGroup 应支持已完成方案组原地收起样式')
  assert.match(boardGroupSrc, /已完成/, 'ChallengeBoardGroup 应展示已完成标记')

  const waveCardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeWaveCard.vue'), 'utf8')
  assert.match(waveCardSrc, /wave-card--completed/, 'ChallengeWaveCard 应支持已完成波次原地收起样式')
  assert.match(waveCardSrc, /:model-value="Boolean\(target\.completed\)"/, 'ChallengeWaveCard 目标勾选框必须绑定真实 target.completed 状态')
  assert.match(waveCardSrc, /pendingSynergyCount/, 'ChallengeWaveCard 折叠头应支持未承接顺带项轻量提示')

  const prefPopoverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengePreferencePopover.vue'), 'utf8')
  assert.match(prefPopoverSrc, /hasPendingPreferenceChanges/, '玩法偏好面板应展示重排顺序后生效提示')
})

test('盲审 P1-1 回归：0/40 勾完 #11 后 #10 仍在右栏持续可见，且全主攻完成后右栏 100% 覆盖全部未完成挑战（0 漏项）', async () => {
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const baseline = capturePlanFingerprint(store)
  assert.equal(store.uncoveredTargets.length, 0, '0/40 初始完整规划不应有多余未覆盖项')

  // 1. 0/40 仅勾选 #11 完成 -> 第 1 波主攻全部完成被标完成并折叠，但 #10 仍为 0/50 且仅在该波出现
  store.toggleChallenge(11, true)
  assert.deepEqual(capturePlanFingerprint(store), baseline, '勾选 #11 不得改动任何锁定波次与天赋盘')

  const wave1 = store.waves.find((w) => w.id === 'wave_atlas_progression')
  assert.equal(wave1.completed, true, '第 1 波主攻 #11 完成后应标完成以顺延到第 2 波')
  assert.equal(wave1.pendingSynergyCount, 1, '第 1 波折叠头应标注 1 项未被后续活跃波次承接的顺带项 (#10)')

  const ch10Uncovered = store.uncoveredTargets.find((u) => u.challengeIndex === 10)
  assert.ok(ch10Uncovered, '#10 预言之敌必须立刻出现在右栏未覆盖待收尾清单中')
  assert.equal(ch10Uncovered.current, 0)
  assert.equal(ch10Uncovered.target, 50)
  assert.ok(ch10Uncovered.description, '#10 待收尾条目应保留完整挑战说明')
  assert.equal(
    store.uncoveredTargets.some((u) => u.challengeIndex === 33),
    false,
    '#33 仍由后续未完成波次承接，不应在待收尾清单中重复出现'
  )

  // 完成 #10 后自动从待收尾清单消退，且第 1 波 pendingSynergyCount 归零
  store.toggleChallenge(10, true)
  assert.equal(store.uncoveredTargets.some((u) => u.challengeIndex === 10), false)
  assert.equal(store.waves.find((w) => w.id === 'wave_atlas_progression')?.pendingSynergyCount, 0)
  store.toggleChallenge(10, false)

  // 2. 进一步完成所有 10 波的全部主攻挑战 -> 全部波次标为已完成，但剩余所有未完成挑战在右栏必须 100% 可见（0 漏项、0 重复）
  const allPrimaryIndices = new Set(
    store.waves.flatMap((w) => w.targets.filter((t) => t.role !== 'synergy').map((t) => t.challengeIndex))
  )
  for (const idx of allPrimaryIndices) {
    store.toggleChallenge(idx, true)
  }
  assert.deepEqual(capturePlanFingerprint(store), baseline, '全主攻完成后锁定波次、顺序、内容与天赋盘仍 100% 不变')
  assert.ok(store.waves.every((w) => w.completed), '所有波次主攻完成后应均处于已完成态')

  const remainingIncomplete = store.challenges.filter((c) => !c.completed)
  assert.ok(remainingIncomplete.length > 0)
  const visibleRightIndices = new Set([
    ...store.quickSteps.map((s) => s.challengeIndex),
    ...store.uncoveredTargets.map((u) => u.challengeIndex),
    ...store.waves.filter((w) => !w.completed).flatMap((w) => w.targets.map((t) => t.challengeIndex))
  ])
  for (const ch of remainingIncomplete) {
    assert.ok(
      visibleRightIndices.has(ch.index),
      `右栏活跃可见指引漏掉未完成挑战 #${ch.index} ${ch.titleCn}`
    )
  }
  // 校验 uncoveredTargets 无重复项
  assert.equal(
    new Set(store.uncoveredTargets.map((u) => u.challengeIndex)).size,
    store.uncoveredTargets.length,
    'uncoveredTargets 必须严格去重'
  )
})

test('盲审 P1-2 回归：手勾 #37 -> 确认重排 -> 取消手勾/恢复同步态 -> 右栏立刻恢复 #37 指引且不改锁定盘 -> 再勾选自动消退', async () => {
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  // 1. 手勾 #37 完成并确认重排 -> 新锁定快照不包含 #37
  store.toggleChallenge(37, true)
  const res = await store.requestReplanOrder({ confirmImpl: async () => true })
  assert.equal(res.ok, true)
  assert.equal(
    store.waves.some((w) => w.targets.some((t) => t.challengeIndex === 37)),
    false,
    '重排后新锁定波次不应包含已完成的 #37'
  )
  assert.equal(store.uncoveredTargets.some((u) => u.challengeIndex === 37), false)

  const fpAfterReplan = capturePlanFingerprint(store)

  // 2. 取消勾选 #37 -> 左栏未完成，右栏 uncoveredTargets 立刻出现 #37（带 3 个子项与说明），且原锁定波次和天赋盘 100% 不动
  store.toggleChallenge(37, false)
  assert.equal(store.challenges.find((c) => c.index === 37)?.completed, false)
  assert.deepEqual(capturePlanFingerprint(store), fpAfterReplan, '取消勾选 #37 严禁改动已锁定波次与天赋盘')
  const residual37 = store.uncoveredTargets.find((u) => u.challengeIndex === 37)
  assert.ok(residual37, '取消勾选 #37 后必须在右栏待收尾清单中立即可见')
  assert.equal(residual37.subItems.length, 3, '#37 为 5 选 3，应列出 3 个待完成子项')
  assert.ok(residual37.description)

  // 3. 逐个勾完其 3 个子项 -> #37 完成并从待收尾清单消退
  for (const sub of residual37.subItems) {
    store.toggleSubItem(37, sub.id, true)
  }
  assert.equal(store.challenges.find((c) => c.index === 37)?.completed, true)
  assert.equal(store.uncoveredTargets.some((u) => u.challengeIndex === 37), false, '完成 #37 后应从待收尾清单消退')
  assert.deepEqual(capturePlanFingerprint(store), fpAfterReplan)

  // 4. 点击「恢复同步态」(resetAllManualOverrides) -> #37 恢复未完成，右栏再次立刻补回 #37，且锁定波次和天赋盘纹丝不动
  store.resetAllManualOverrides()
  assert.equal(store.challenges.find((c) => c.index === 37)?.completed, false)
  assert.ok(store.uncoveredTargets.some((u) => u.challengeIndex === 37), '恢复同步态后 #37 应再次出现在待收尾清单')
  assert.deepEqual(capturePlanFingerprint(store), fpAfterReplan)
})

test('盲审 P2 回归：0/40 立即投影估图完全一致、resetAtlasBudget 状态分离、待生效提示与拆组后再合并还原', async () => {
  // 1. 0/40 刚生成立刻投影：总图数与各波次 estimatedMaps 必须 100% 一致
  const fresh0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_PRICES,
    lang: 'zh'
  })
  const snap0 = createLockedPlanSnapshot(fresh0)
  const projected0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: BASE_PRICES,
    lockedPlan: snap0,
    lang: 'zh'
  })
  assert.equal(
    projected0.summary.estimatedTotalMaps,
    fresh0.summary.estimatedTotalMaps,
    `无进度变化时锁定投影总图数(${projected0.summary.estimatedTotalMaps})必须等于原规划(${fresh0.summary.estimatedTotalMaps})`
  )
  for (let i = 0; i < fresh0.waves.length; i += 1) {
    assert.equal(
      projected0.waves[i].estimatedMaps,
      fresh0.waves[i].estimatedMaps,
      `波次 ${fresh0.waves[i].id} 无进度变化时 estimatedMaps 必须保持一致`
    )
  }

  // 2. 拆组后再调回原序：boardGroups 应干净重并回原方案组数与原组 ID
  const mappingIds0 = snap0.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  assert.ok(mappingIds0.length >= 4)
  const swapped = [...mappingIds0]
  ;[swapped[1], swapped[2]] = [swapped[2], swapped[1]]
  const afterSplit = reorderLockedPlanWaves(snap0, swapped)
  const afterRestore = reorderLockedPlanWaves(afterSplit, mappingIds0)
  assert.equal(
    afterRestore.boardGroups.length,
    snap0.boardGroups.length,
    '拆组后再恢复原波次顺序应重并回原方案组数量'
  )
  assert.deepEqual(
    afterRestore.boardGroups.map((g) => g.id),
    snap0.boardGroups.map((g) => g.id),
    '恢复原顺序后方案组 ID 应完整还原'
  )

  // 3. resetAtlasBudget 状态分离 & hasPendingBudgetChange / hasPendingPreferenceChanges 精准状态机
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })
  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  assert.equal(store.hasPendingBudgetChange, false)
  assert.equal(store.hasPendingPreferenceChanges, false)

  // 无同步点数时设 95 -> 待生效 -> 确认重排生效 -> resetAtlasBudget 恢复 150/default 且标记待生效
  store.setAtlasBudget(95)
  assert.equal(store.effectiveAtlasBudget, 95)
  assert.equal(store.summary.budgetSource, 'user')
  assert.equal(store.summary.lockedAtlasBudget, 150)
  assert.equal(store.hasPendingBudgetChange, true)

  await store.requestReplanOrder({ confirmImpl: async () => true })
  assert.equal(store.summary.lockedAtlasBudget, 95)
  assert.equal(store.hasPendingBudgetChange, false)

  store.resetAtlasBudget()
  assert.equal(store.atlasBudgetOverride, null)
  assert.equal(store.effectiveAtlasBudget, 150, '清空预算覆盖后待用预算应恢复默认 150，不得残留旧 95')
  assert.equal(store.summary.budgetSource, 'default', '清空预算覆盖后 budgetSource 应恢复 default，不得残留 user')
  assert.equal(store.summary.lockedAtlasBudget, 95, '未重新规划前已锁定天赋盘预算仍为 95')
  assert.equal(store.hasPendingBudgetChange, true)

  store.setMechanicPreference('ultimatum', 'preferred')
  assert.equal(store.hasPendingPreferenceChanges, true)
  await store.requestReplanOrder({ confirmImpl: async () => true })
  assert.equal(store.hasPendingPreferenceChanges, false)
  assert.equal(store.hasPendingBudgetChange, false)
  assert.equal(store.summary.lockedAtlasBudget, 150)
})

test('第二轮盲审 P1 回归：手勾或官网同步 37.2/37.3/37.4 -> 确认重排 -> 左栏取消 #37 大项，右栏不漏项且往返无重复不改盘', async () => {
  for (const mode of ['manual_subs', 'synced_subs']) {
    setActivePinia(createPinia())
    const atlasStore = useAtlasTreeStore()
    await atlasStore.ensureLoaded({
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      skipAutoMarketLoad: true
    })

    const store = useChallengesStore()
    await store.ensureLoaded({
      catalogOverride: CATALOG,
      rulesOverride: RULES,
      graphOverride: ATLAS_GRAPH,
      storageOverride: createMemoryStorage(),
      skipAutoMarketLoad: true
    })

    if (mode === 'manual_subs') {
      store.toggleSubItem(37, '37.2', true)
      store.toggleSubItem(37, '37.3', true)
      store.toggleSubItem(37, '37.4', true)
    } else {
      await store.syncFromOfficial({
        syncImpl: async () => ({
          ok: true,
          syncedAt: '2027-01-02T01:05:00.000Z',
          accountName: 'ReviewTester#0001',
          season: { value: '%E5%B7%AB%E4%BC%9A', label: '巫会' },
          completedCount: 1,
          totalCount: 40,
          atlasPoints: 150,
          synced: {
            challenges: {
              '37': { completed: true, current: 3, target: 3 }
            },
            subItems: {
              '37.2': { completed: true, current: 5, target: 5 },
              '37.3': { completed: true, current: 5, target: 5 },
              '37.4': { completed: true, current: 5, target: 5 }
            },
            atlasPoints: 150
          }
        })
      })
    }

    assert.equal(store.challenges.find((c) => c.index === 37)?.completed, true, `${mode}: #37 应已达 3/3 完成`)
    const replanRes = await store.requestReplanOrder({ confirmImpl: async () => true })
    assert.equal(replanRes.ok, true)
    assert.equal(
      store.waves.some((w) => w.targets.some((t) => t.challengeIndex === 37)),
      false,
      `${mode}: 重排后锁定波次不应包含已完成的 #37`
    )
    const fpLocked = capturePlanFingerprint(store)

    // 1. 左栏取消 #37 大项 -> 父项强制未完成而 3 个子项保持 true，右栏 uncoveredTargets 必须出现唯一 #37 大项收尾条目
    store.toggleChallenge(37, false)
    const ch37AfterUncheck = store.challenges.find((c) => c.index === 37)
    assert.equal(ch37AfterUncheck?.completed, false)
    for (const sid of ['37.2', '37.3', '37.4']) {
      assert.equal(
        ch37AfterUncheck?.subItems.find((s) => s.id === sid)?.completed,
        true,
        `${mode}: 绝不可替用户反勾子项 ${sid}`
      )
    }
    const hitsAfterParentUncheck = store.uncoveredTargets.filter((u) => u.challengeIndex === 37)
    assert.equal(hitsAfterParentUncheck.length, 1, `${mode}: 右栏待收尾清单必须出现唯一 #37 大项入口`)
    assert.deepEqual(hitsAfterParentUncheck[0].subItems, [], `${mode}: 子项已达标时大项收尾条目应不带待做子项列表`)
    assert.match(hitsAfterParentUncheck[0].tip, /子项已达标/, `${mode}: 应提示可直接勾选恢复完成或修正对应子项`)
    assert.deepEqual(capturePlanFingerprint(store), fpLocked, `${mode}: 取消 #37 大项严禁改动锁定波次与天赋盘`)

    // 2. 直接勾选右栏 #37 大项恢复完成 -> 立即消退且不改盘
    store.toggleChallenge(37, true)
    assert.equal(store.challenges.find((c) => c.index === 37)?.completed, true)
    assert.equal(store.uncoveredTargets.some((u) => u.challengeIndex === 37), false)
    assert.deepEqual(capturePlanFingerprint(store), fpLocked)

    // 3. 再次取消 #37 大项后取消其中一个子项 37.2 -> 右栏转为唯一含 1 个待做子项的 #37 收尾入口
    store.toggleChallenge(37, false)
    store.toggleSubItem(37, '37.2', false)
    const hitsAfterSubUncheck = store.uncoveredTargets.filter((u) => u.challengeIndex === 37)
    assert.equal(hitsAfterSubUncheck.length, 1, `${mode}: 取消子项 37.2 后右栏仍应仅 1 条 #37 收尾条目`)
    assert.equal(hitsAfterSubUncheck[0].subItems.length, 1, `${mode}: 此时差 1 项应展示 1 个待做子项`)
    assert.deepEqual(capturePlanFingerprint(store), fpLocked)

    // 4. 恢复同步态 (resetAllManualOverrides) -> manual_subs 恢复未完成(3子项)，synced_subs 恢复完成(消退)，均无重复无漏项且不改盘
    store.resetAllManualOverrides()
    const hitsAfterReset = store.uncoveredTargets.filter((u) => u.challengeIndex === 37)
    if (mode === 'manual_subs') {
      assert.equal(store.challenges.find((c) => c.index === 37)?.completed, false)
      assert.equal(hitsAfterReset.length, 1)
      assert.equal(hitsAfterReset[0].subItems.length, 3)
    } else {
      assert.equal(store.challenges.find((c) => c.index === 37)?.completed, true)
      assert.equal(hitsAfterReset.length, 0)
    }
    assert.deepEqual(capturePlanFingerprint(store), fpLocked)
  }
})
