import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import { buildAtlasGraph, isConnectedToStart } from '../src/utils/atlasTree/index.js'
import { buildChallengeGuidePlan, hasExplicitMapTier } from '../shared/challengePlanner.js'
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

const SAMPLE_PRICES = {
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

const RULE_BY_INDEX = new Map(RULES.rules.map((r) => [Number(r.index), r]))
const SUB_RULE_BY_ID = new Map(
  RULES.rules.flatMap((r) => (r.subRules || []).map((sr) => [sr.subId, sr]))
)

function createMemoryStorage() {
  const map = new Map()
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

function build27Progress({ ch21_1 = 18, ch9_9 = 80, ch24 = 370, ch40_4 = 90 } = {}) {
  return {
    synced: {
      challenges: {
        ...makeBaseDoneExcept([9, 13, 21, 24, 27, 29, 32, 34, 36, 37, 38, 39, 40]),
        '24': { completed: false, current: ch24, target: 1000 }
      },
      subItems: {
        '21.1': { completed: false, current: ch21_1, target: 30 },
        '21.2': { completed: false, current: 5, target: 10 },
        '21.3': { completed: true, current: 10, target: 10 },
        '21.4': { completed: true, current: 10, target: 10 },
        '21.5': { completed: false, current: 28, target: 50 },
        '32.1': { completed: false, current: 111, target: 250 },
        '32.3': { completed: true, current: 200, target: 200 },
        '9.9': { completed: false, current: ch9_9, target: 100 },
        '9.7': { completed: false, current: 25, target: 30 },
        '9.1': { completed: false, current: 45, target: 50 },
        '9.5': { completed: false, current: 26, target: 30 },
        '9.10': { completed: false, current: 26, target: 30 },
        '36.9': { completed: false, current: 1, target: 2 },
        '36.7': { completed: false, current: 1, target: 2 },
        '36.1': { completed: false, current: 1, target: 2 },
        '36.5': { completed: false, current: 1, target: 2 },
        '36.10': { completed: false, current: 1, target: 2 },
        '37.1': { completed: false, current: 3, target: 5 },
        '37.2': { completed: false, current: 3, target: 5 },
        '37.3': { completed: false, current: 3, target: 5 },
        '40.3': { completed: true, current: 50, target: 50 },
        '40.4': { completed: false, current: ch40_4, target: 150 },
        '40.5': { completed: false, current: 20, target: 100 },
        '40.6': { completed: true, current: 100, target: 100 }
      },
      atlasPoints: 150
    }
  }
}

/**
 * 自动化 100% 规则覆盖率 + 极简悬停详情硬断言：
 * 1. 校验波次内每一个未完成挂载目标（含 primary 与全部 synergy）的
 *    threadReq / 必带 prepItems / mapConstraints / influenceReq / 主动 inMapActions 全部被 executionGuide 覆盖；
 * 2. 校验顶部 prep 不存在孤儿丝线/耗材，且严禁将可选逃课道具（optional: true）混入顶部必带耗材；
 * 3. 校验刷图自然发生的纯废话动作（passive: true）被彻底过滤，每条主动短语、丝线与耗材都携带结构化悬停 details；
 * 4. 校验已有地图等阶时 showAreaLevelChip 必为 false，不输出冗余区域等级胶囊。
 */
function assertFullExecutionCoverage(plan, label) {
  const mappingWaves = plan.waves.filter((w) => w.waveKind === 'mapping')
  const PASSIVE_ACTION_KEYS = new Set([
    'kill_map_boss_threads',
    'complete_high_drops_map',
    'kill_6mod_rares'
  ])

  for (const wave of mappingWaves) {
    const guide = wave.executionGuide
    assert.ok(guide, `${label} ${wave.id}: 必须产出 executionGuide`)

    const prepThreadById = new Map((guide.prep?.threads || []).map((t) => [t.id, t]))
    const prepConsumableById = new Map((guide.prep?.consumables || []).map((c) => [c.id, c]))
    const actionByKey = new Map()
    for (const a of guide.actions || []) {
      actionByKey.set(a.key, a)
      for (const mk of a.mergedKeys || []) {
        actionByKey.set(mk, a)
      }
    }
    const mapSpec = guide.map || {}

    // 1. 杜绝孤儿丝线/耗材，并校验每项都有结构化悬停 details；严禁可选逃课道具混入顶部必带耗材
    for (const t of guide.prep?.threads || []) {
      assert.ok(
        Array.isArray(t.sourceRefs) && t.sourceRefs.length > 0,
        `${label} ${wave.id}: 推荐丝线 ${t.id} 缺少 sourceRefs（疑似孤儿丝线）`
      )
      assert.ok(
        Array.isArray(t.details) && t.details.length > 0,
        `${label} ${wave.id}: 推荐丝线 ${t.id} 缺少结构化悬停 details`
      )
      for (const d of t.details) {
        assert.ok(d.ref && d.challengeTitle, `${label} ${wave.id}: 丝线 ${t.id} 悬停 detail 缺少编号或名称`)
      }
    }
    for (const c of guide.prep?.consumables || []) {
      assert.equal(
        Boolean(c.optional),
        false,
        `${label} ${wave.id}: 可选逃课道具 ${c.id} 不得混入顶部必带耗材`
      )
      assert.ok(
        Array.isArray(c.sourceRefs) && c.sourceRefs.length > 0,
        `${label} ${wave.id}: 推荐耗材 ${c.id} 缺少 sourceRefs`
      )
      assert.ok(
        Array.isArray(c.details) && c.details.length > 0,
        `${label} ${wave.id}: 推荐耗材 ${c.id} 缺少结构化悬停 details`
      )
    }

    // 1b. 严禁输出刷图自然发生的纯废话动作；每条动作短语精炼且必须携带结构化悬停 details
    for (const a of guide.actions || []) {
      assert.equal(
        PASSIVE_ACTION_KEYS.has(a.key),
        false,
        `${label} ${wave.id}: 自然发生废话动作 ${a.key} 必须被过滤`
      )
      assert.ok(
        a.text && a.text.length <= 22,
        `${label} ${wave.id}: 动作短语过长(${a.text.length}字): ${a.text}`
      )
      assert.ok(
        Array.isArray(a.details) && a.details.length > 0,
        `${label} ${wave.id}: 动作短语 ${a.key} 缺少结构化悬停 details`
      )
      for (const d of a.details) {
        assert.ok(d.ref && d.challengeTitle, `${label} ${wave.id}: 动作 ${a.key} 悬停 detail 缺少编号或挑战名`)
      }
    }

    // 1c. 已有地图等阶时严禁输出冗余区域等级胶囊
    if (hasExplicitMapTier(mapSpec)) {
      assert.equal(
        mapSpec.showAreaLevelChip,
        false,
        `${label} ${wave.id}: 已有地图等阶(pool=${mapSpec.mapPool}, T${mapSpec.minTier})时不得显示区等胶囊`
      )
    }

    // 2. 逐目标（含 primary 与全部 synergy）核验 100% 规则覆盖
    for (const target of wave.targets || []) {
      const parentRule = RULE_BY_INDEX.get(target.challengeIndex)
      const activeSubs = (target.subItems || []).filter((s) => !s.completed)
      const units = activeSubs.length > 0
        ? activeSubs.map((s) => ({ ref: `#${s.id}`, rule: SUB_RULE_BY_ID.get(s.id), parentRule }))
        : [{ ref: `#${target.challengeIndex}`, rule: parentRule, parentRule: null }]

      for (const u of units) {
        const ctx = `${label} ${wave.id} (${target.role}) ${u.ref}`

        // 2a. threadReq 校验
        const req = u.rule?.threadReq || u.parentRule?.threadReq
        if (req && req.id && req.id !== 'any') {
          const placed = prepThreadById.get(req.id)
          assert.ok(placed, `${ctx}: 缺少必需丝线 ${req.id}`)
          assert.ok(
            (placed.count || 0) >= (req.minCount || 1),
            `${ctx}: 丝线 ${req.id} 数量 ${placed.count} < 要求 ${req.minCount}`
          )
        } else if (req && req.id === 'any') {
          const totalThreads = (guide.prep?.threads || []).reduce((s, t) => s + (t.count || 0), 0)
          assert.ok(totalThreads > 0, `${ctx}: 需要丝线但波次未配置丝线`)
        }

        // 2b. prepItems 校验（仅必带项出现在顶部横排；可选逃课道具严禁混入顶部，应收入动作悬停说明）
        for (const p of [...(u.parentRule?.prepItems || []), ...(u.rule?.prepItems || [])]) {
          if (p.optional) {
            assert.equal(
              prepConsumableById.has(p.id),
              false,
              `${ctx}: 可选逃课道具 ${p.id} 不得放入顶部必带耗材横排`
            )
          } else {
            assert.ok(prepConsumableById.has(p.id), `${ctx}: 缺少必备耗材/门票 ${p.id}`)
          }
        }

        // 2c. mapConstraints 校验
        for (const mc of [u.parentRule?.mapConstraints, u.rule?.mapConstraints].filter(Boolean)) {
          if (mc.minTier) {
            assert.ok(
              Number(mapSpec.minTier || 0) >= Number(mc.minTier),
              `${ctx}: map.minTier(${mapSpec.minTier}) < 要求(${mc.minTier})`
            )
          }
          if (mc.minAreaLevel) {
            assert.ok(
              Number(mapSpec.minAreaLevel || 0) >= Number(mc.minAreaLevel),
              `${ctx}: map.minAreaLevel(${mapSpec.minAreaLevel}) < 要求(${mc.minAreaLevel})`
            )
          }
          if (mc.rarity === 'rare') {
            assert.equal(mapSpec.rarity, 'rare', `${ctx}: 要求稀有图(rare)但未体现在 map.rarity`)
          }
          if (mc.minAtlasDrops) {
            assert.ok(
              Number(mapSpec.minAtlasDrops || 0) >= Number(mc.minAtlasDrops),
              `${ctx}: map.minAtlasDrops(${mapSpec.minAtlasDrops}) < 要求(${mc.minAtlasDrops})`
            )
          }
          if (mc.minExplicitMods) {
            assert.ok(
              Number(mapSpec.minExplicitMods || 0) >= Number(mc.minExplicitMods),
              `${ctx}: map.minExplicitMods(${mapSpec.minExplicitMods}) < 要求(${mc.minExplicitMods})`
            )
          }
        }

        // 2d. influenceReq 校验
        const infReq = u.rule?.influenceReq || u.parentRule?.influenceReq
        if (infReq) {
          assert.equal(mapSpec.influenceId, infReq, `${ctx}: 势力要求 ${infReq} 与波次 ${mapSpec.influenceId} 不一致`)
        }

        // 2e. 主动 inMapActions 校验（主攻与顺带目标必须 100% 覆盖主动动作、溯源及悬停 details；passive 自然动作跳过）
        for (const act of [...(u.parentRule?.inMapActions || []), ...(u.rule?.inMapActions || [])]) {
          if (act.passive) continue
          const compiled = actionByKey.get(act.key)
          assert.ok(compiled, `${ctx}: 缺失主动局内动作 ${act.key} (${act.textCn})`)
          const parentRef = `#${target.challengeIndex}`
          const hasRef = compiled.sourceRefs.includes(u.ref) || compiled.sourceRefs.includes(parentRef)
          assert.ok(hasRef, `${ctx}: 局内动作 ${act.key} 缺少溯源编号 ${u.ref} / ${parentRef}`)
          const hasDetail = compiled.details.some((d) => d.ref === u.ref || d.ref === parentRef)
          assert.ok(hasDetail, `${ctx}: 局内动作 ${act.key} 缺少悬停详情 ${u.ref} / ${parentRef}`)
        }
      }
    }
  }
}

test('100% 规则覆盖率硬断言：0/40、17/40、27/40 及关键单残余场景下主攻与全部顺带目标零漏项且零孤儿丝线', () => {
  const plan0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assertFullExecutionCoverage(plan0, '0/40@150')

  // 专项验证：波次 1 含 #12.6 时必须列出腐化遗珍；含 #13.1 时必须列出浸血法器；含 #32.1 顺带目标必出蓝王祭坛动作
  const nonThreadWave = plan0.waves.find((w) => w.stageType === 'non_thread_combo')
  assert.ok(nonThreadWave)
  assert.ok(
    nonThreadWave.executionGuide.prep.consumables.some((c) => c.id === 'remnant_of_corruption'),
    '无丝线合刷含 #12.6 时必须在准备什么列出腐化遗珍'
  )
  assert.ok(
    nonThreadWave.executionGuide.actions.some((a) => a.key === 'click_eater_altars'),
    '无丝线合刷顺带含 #32.1 时必须在怎么去打明确列出打开灭界者祭坛'
  )

  const ritualWave = plan0.waves.find((w) =>
    w.targets.some((t) => t.challengeIndex === 13 && t.subItems.some((s) => s.id === '13.1'))
  )
  assert.ok(ritualWave)
  assert.ok(
    ritualWave.executionGuide.prep.consumables.some((c) => c.id === 'blood_filled_vessel'),
    '含 #13.1 的 8 丝线波次必须在准备什么列出浸血法器'
  )
  assert.ok(
    ritualWave.executionGuide.actions.some((a) => a.key === 'ritual_with_vessel'),
    '含 #13.1 时怎么去打必须列出浸血法器与仪式动作'
  )

  // 0/40 下 wave_endgame_thread_finish 仅剩 #40.6 时，绝不可再凭空塞入 3×8 丝线
  const endgame0 = plan0.waves.find((w) => w.id === 'wave_endgame_thread_finish')
  if (endgame0) {
    const hasThreadTarget = endgame0.targets.some(
      (t) => t.challengeIndex === 24 || (t.challengeIndex === 40 && t.subItems.some((s) => s.id === '40.4'))
    )
    if (!hasThreadTarget) {
      assert.equal(endgame0.executionGuide.prep.threads.length, 0, '无丝线目标时终局收尾波次不得凭空推荐丝线')
    }
  }

  // 17/40 @138
  const done17 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 14, 15, 16, 17, 19, 20, 22, 25]
  const plan17 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: Object.fromEntries(done17.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
        subItems: { '33.1': { completed: false, current: 138, target: 150 } },
        atlasPoints: 138
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assertFullExecutionCoverage(plan17, '17/40@138')

  // 27/40 @150
  const plan27 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assertFullExecutionCoverage(plan27, '27/40@150')

  // #21.2 沙海幻境指定印记（纳薇拉）必须明确出现在怎么去打
  const planMirageNavira = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: makeBaseDoneExcept([21]),
        subItems: {
          '21.1': { completed: true, current: 30, target: 30 },
          '21.2': { completed: false, current: 7, target: 10 },
          '21.3': { completed: true, current: 10, target: 10 },
          '21.4': { completed: false, current: 0, target: 10 }
        },
        atlasPoints: 150
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assertFullExecutionCoverage(planMirageNavira, 'only-#21.2')
  const mirageWave = planMirageNavira.waves.find((w) => w.id === 'wave_originator_mirage')
  assert.ok(mirageWave?.executionGuide.actions.some((a) => a.key === 'mirage_sigil_navira'))

  // #28.1 试炼使者入选（锁定 ultimatum）时，须归入致命贪婪刷图波次并点出 38764，绝不误放「无需改盘」
  const planTrialmaster = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: makeBaseDoneExcept([9, 28, 36]),
        subItems: { '28.1': { completed: false, current: 0, target: 1 } },
        atlasPoints: 150
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    preferredMechanics: ['ultimatum'],
    lang: 'zh'
  })
  assertFullExecutionCoverage(planTrialmaster, 'trialmaster-#28.1')
  const ultWave = planTrialmaster.waves.find((w) =>
    w.waveKind === 'mapping' && w.targets.some((t) => t.challengeIndex === 28 && t.subItems.some((s) => s.id === '28.1'))
  )
  assert.ok(ultWave, '#28.1 入选时应并入致命贪婪刷图波次')
  assert.ok(ultWave.atlasPlan.allocatedNodeIds.includes('38764'), '含 #28.1 的贪婪波次应点出 38764 勇闯高塔')
  assert.ok(ultWave.executionGuide.actions.some((a) => a.key === 'kill_trialmaster_map'))
  const bossCard = planTrialmaster.waves.find((w) => w.id === 'wave_unique_and_league_bosses')
  if (bossCard) {
    assert.equal(
      bossCard.targets.some((t) => t.challengeIndex === 28 && t.subItems.some((s) => s.id === '28.1')),
      false,
      '#28.1 不得误放入无需改盘的门票首领卡'
    )
  }
})

test('甜点合盘硬断言：0/40 <= 4 套盘、27/40 <= 2 套盘、盘内 0 洗点、方案组间洗点精确且连通合法', () => {
  const plan0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assert.ok(plan0.boardGroups.length >= 2 && plan0.boardGroups.length <= 4, `0/40 @150 方案组应 <=4，实际 ${plan0.boardGroups.length}`)
  assert.equal(plan0.summary.boardGroupCount, plan0.boardGroups.length)
  assert.ok(plan0.summary.totalRespecPoints < 340, `0/40 @150 合盘后总洗点应显著下降(<340)，实际 ${plan0.summary.totalRespecPoints}`)

  let groupSumRespec = 0
  let prevGroupIds = null
  for (const g of plan0.boardGroups) {
    assert.ok(g.atlasPlan && g.atlasPlan.usedPoints <= 150)
    assert.equal(isConnectedToStart(ATLAS_GRAPH, g.atlasPlan.allocatedNodeIds), true)
    if (prevGroupIds) {
      const currSet = new Set(g.atlasPlan.allocatedNodeIds)
      const reused = prevGroupIds.filter((id) => currSet.has(id)).length
      const respec = prevGroupIds.length - reused
      assert.equal(g.reusedFromPrev, reused)
      assert.equal(g.respecFromPrev, respec)
      groupSumRespec += respec
    } else {
      assert.equal(g.respecFromPrev, 0)
      assert.equal(g.fromBoardGroupId, null)
    }
    prevGroupIds = g.atlasPlan.allocatedNodeIds

    // 校验组内所有波次共用同一套天赋盘且盘内切波次 0 洗点
    for (let wi = 0; wi < g.waves.length; wi += 1) {
      const w = g.waves[wi]
      assert.equal(w.boardGroupId, g.id)
      assert.deepEqual(w.atlasPlan.allocatedNodeIds, g.atlasPlan.allocatedNodeIds)
      if (wi > 0) {
        assert.equal(w.sameBoardAsPrev, true)
        assert.equal(w.respecFromPrev, 0)
      }
    }
  }
  assert.equal(plan0.summary.totalRespecPoints, groupSumRespec)

  // 27/40 中后期甜点合盘 <= 2 套盘
  const plan27 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  assert.ok(plan27.boardGroups.length <= 2, `27/40 @150 方案组应 <=2，实际 ${plan27.boardGroups.length}`)
  assert.ok(plan27.summary.totalRespecPoints <= 120, `27/40 @150 总洗点应 <=120，实际 ${plan27.summary.totalRespecPoints}`)
})

test('顺序稳定性硬断言：27/40 刷新 #21.1(18->25)、推进 #9.9(40->50)、市价波动均零跳序零拆组改名', () => {
  const before = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 18, ch9_9: 40 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  const beforeIds = before.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  const beforeThreadWaves = before.waves.filter((w) => w.stageType === 'thread_combo').map((w) => w.id)
  assert.ok(beforeThreadWaves.every((id) => id.startsWith('wave_thread_combo:')), '丝线波次应使用内容语义 ID')

  // 1. 仅刷新 #21.1 从 18/30 -> 25/30（复现原波次 1 -> 波次 5 跳变场景）
  const afterMirage = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25, ch9_9: 40 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    preferredWaveOrder: beforeIds,
    lang: 'zh'
  })
  const afterMirageIds = afterMirage.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  const retainedBefore = beforeIds.filter((id) => afterMirageIds.includes(id))
  const retainedAfter = afterMirageIds.filter((id) => beforeIds.includes(id))
  assert.deepEqual(retainedAfter, retainedBefore, '刷新 #21.1 后存量刷图波次相对顺序必须 100% 不变')
  assert.equal(afterMirageIds[0], beforeIds[0], '刷新后首个进行中波次绝不可被新波次挤走')

  // 2. 推进 #9.9 从 40/100 -> 50/100（复现原 8 丝线拆桶重组场景）
  const afterRedBeasts = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25, ch9_9: 50 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    preferredWaveOrder: afterMirageIds,
    lang: 'zh'
  })
  const afterThreadWaves = afterRedBeasts.waves.filter((w) => w.stageType === 'thread_combo').map((w) => w.id)
  assert.deepEqual(afterThreadWaves, beforeThreadWaves, '推进 #9.9 后 8 丝线波次不得拆组重组或改名')

  // 3. 丝线市价大幅波动后传入 preferredWaveOrder 仍零跳序
  const volatilePrices = {
    ...SAMPLE_PRICES,
    ritual: { chaosValue: 0.5 },
    bestiary: { chaosValue: 1.0 },
    breach: { chaosValue: 6.0 },
    abyss: { chaosValue: 0.6 }
  }
  const afterPriceSwing = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25, ch9_9: 50 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: volatilePrices,
    preferredWaveOrder: afterMirageIds,
    lang: 'zh'
  })
  const afterPriceIds = afterPriceSwing.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  const commonBeforePrice = afterMirageIds.filter((id) => afterPriceIds.includes(id))
  const commonAfterPrice = afterPriceIds.filter((id) => afterMirageIds.includes(id))
  assert.deepEqual(commonAfterPrice, commonBeforePrice, '市价波动时存量刷图波次顺序不得跳变')
})

test('Store 顺序持久化、偏好自动重排、replanWaveOrder 手动重排及 UI 文案禁含「预设槽」校验', async () => {
  setActivePinia(createPinia())
  const challengeStorage = createMemoryStorage()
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
    storageOverride: challengeStorage,
    skipAutoMarketLoad: true
  })

  // 1. 首次加载自动锁定初始顺序（冷启动保持只读不误写盘），同步或变更后持久化 pinnedWaveOrder
  assert.ok(store.boardGroups.length >= 2)
  assert.ok(store.pinnedWaveOrder.length >= 2)

  // 2. 模拟 27/40 首次同步与再次同步（推进 #21.1 18->25）保持存量顺序不跳变并落盘
  await store.syncFromOfficial({
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-30T10:00:00.000Z',
      completedCount: 27,
      totalCount: 40,
      atlasPoints: 150,
      synced: build27Progress({ ch21_1: 18 }).synced
    })
  })
  const firstOrder = store.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  assert.ok(firstOrder.length >= 4)
  const savedJson = JSON.parse(challengeStorage.getItem(CHALLENGES_STORAGE_KEY))
  assert.deepEqual(savedJson.pinnedWaveOrder, store.pinnedWaveOrder)

  await store.syncFromOfficial({
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-30T10:15:00.000Z',
      completedCount: 27,
      totalCount: 40,
      atlasPoints: 150,
      synced: build27Progress({ ch21_1: 25 }).synced
    })
  })
  const secondOrder = store.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)
  const keptFirst = firstOrder.filter((id) => secondOrder.includes(id))
  const keptSecond = secondOrder.filter((id) => firstOrder.includes(id))
  assert.deepEqual(keptSecond, keptFirst, '二次同步刷新进度后 Store 存量波次顺序不得跳变')

  // 3. 手动调换 pinnedWaveOrder 仅调整波次顺序（不篡改天赋盘），调用 replanWaveOrder() 后恢复确定性最优顺序
  const reversed = [...secondOrder].reverse()
  store.pinnedWaveOrder = reversed
  assert.equal(store.waves.filter((w) => w.waveKind === 'mapping')[0].id, reversed[0])
  const replanned = store.replanWaveOrder()
  assert.notDeepEqual(replanned, reversed)
  assert.deepEqual(store.pinnedWaveOrder, replanned)

  // 4. 修改玩法偏好仅保存偏好本身，不私自改写已锁定波次与天赋盘；仅点击重排顺序并二次确认后生效
  const lockedBeforePref = JSON.stringify(store.lockedPlan)
  store.setMechanicPreference('ultimatum', 'preferred')
  assert.equal(JSON.stringify(store.lockedPlan), lockedBeforePref, '修改玩法偏好严禁私自改写已锁定快照')
  const cancelRes = await store.requestReplanOrder({ confirmImpl: async () => false })
  assert.equal(cancelRes.cancelled, true)
  assert.equal(JSON.stringify(store.lockedPlan), lockedBeforePref, '重排顺序取消确认后不得改动已锁定快照')
  const confirmRes = await store.requestReplanOrder({ confirmImpl: async () => true })
  assert.equal(confirmRes.ok, true)
  assert.ok(store.pinnedWaveOrder.some((id) => id.includes('ultimatum')))

  // 5. UI 组件文案严禁出现「预设槽」表述，英文模式单位与 guideSections 不二次倒置方案组校验
  const uiFiles = [
    path.join(ROOT_DIR, 'src/domains/challenges/ChallengesView.vue'),
    path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeBoardGroup.vue'),
    path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeWaveCard.vue')
  ]
  for (const file of uiFiles) {
    const src = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(src, /预设槽/, `${path.basename(file)} 不得包含「预设槽」文案`)
  }
  const waveCardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeWaveCard.vue'), 'utf8')
  assert.match(waveCardSrc, /×1\/map/, 'ChallengeWaveCard 英文模式应显示 ×1/map')
  const viewSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/ChallengesView.vue'), 'utf8')
  assert.doesNotMatch(viewSrc, /earlyBoards/, 'ChallengesView.guideSections 严禁二次拆分倒置 boardGroups 顺序')
})

test('盲审 P1/P2 回归：巅峰凶险命运与恐惧/回忆邀约文案、T17 无 30266 零孤儿丝线、锁序反勾 #11 洗点恒等及白黄图禁显古灵', async () => {
  // P1-1: wave_pinnacle_finale 必须展示 #34/#39 凶险命运与双吃提示，恐惧/回忆组绝不误写「每组守卫凑齐 4 次」
  const plan0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  const pinnacleWave = plan0.waves.find((w) => w.id === 'wave_pinnacle_finale')
  assert.ok(pinnacleWave, '0/40 应包含 wave_pinnacle_finale')
  const pinnacleActions = pinnacleWave.executionGuide?.actions || []
  assert.ok(
    pinnacleActions.some((a) => a.key === 'invoke_grim_fate_pinnacle' && /凶险命运/.test(a.text)),
    'wave_pinnacle_finale 必须明确提示激活「凶险命运」'
  )
  assert.ok(
    pinnacleActions.some((a) => a.key === 'uber_covers_ch34' && /#34/.test(a.text)),
    'wave_pinnacle_finale 必须明确提示先打 85 级终极首领同步计入 #34'
  )
  assert.ok(
    pinnacleActions.some((a) =>
      a.key === 'atlas_overlap_feared_maven' &&
      /恐惧/.test(a.text) &&
      /终极裂界双吃/.test(a.text) &&
      /恐惧邀约/.test(a.note || '') &&
      a.details.some((d) => d.challengeIndex === 33)
    ),
    '含恐惧邀约的巅峰波次应精准提示恐惧同开贤主见证与终极裂界双吃，且悬停详情含 #33 恐惧邀约说明'
  )
  assert.equal(
    pinnacleActions.some((a) => /每组守卫/.test(a.text)),
    false,
    '恐惧邀约波次绝不得误写「每组守卫凑齐 4 次」'
  )

  const origWave = plan0.waves.find((w) => w.id === 'wave_originator_mirage')
  assert.ok(origWave, '0/40 应包含 wave_originator_mirage')
  const origActions = origWave.executionGuide?.actions || []
  assert.ok(
    origActions.some((a) =>
      a.key === 'atlas_overlap_remembered_maven' &&
      /3 张回忆终点图开贤主见证/.test(a.text) &&
      /回响/.test(a.note || '') &&
      a.details.some((d) => d.challengeIndex === 33)
    ),
    '含回忆邀约的起源者波次应精准提示 3 张回忆终点图开贤主见证且悬停提示勿错买回响'
  )
  assert.equal(
    origActions.some((a) => /每组守卫/.test(a.text)),
    false,
    '仅含回忆邀约的波次绝不得误写「每组守卫凑齐 4 次」'
  )

  // P2-2: wave_atlas_progression 白/黄图（minTier < 14, influence='any'）绝不强行展示红/蓝王古灵势力
  const atlasProgWave = plan0.waves.find((w) => w.id === 'wave_atlas_progression')
  assert.ok(atlasProgWave)
  assert.notEqual(atlasProgWave.mapSetup?.influenceId, 'eater', '白/黄图开图波次不应展示蓝王古灵势力')
  assert.notEqual(atlasProgWave.mapSetup?.influenceId, 'exarch', '白/黄图开图波次不应展示红王古灵势力')

  // P1-2: 27/40 下 wave_nightmare_t17 未点出 30266 时（含 itemPrices = {}）不得凭空塞入孤儿丝线或虚标 30266
  for (const [priceLabel, prices] of [['withPrices', SAMPLE_PRICES], ['emptyPrices', {}]]) {
    const plan27 = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState: build27Progress({ ch21_1: 25 }),
      atlasGraph: ATLAS_GRAPH,
      itemPrices: prices,
      lang: 'zh'
    })
    assertFullExecutionCoverage(plan27, `27/40-${priceLabel}`)
    const nmWave = plan27.waves.find((w) => w.id === 'wave_nightmare_t17')
    assert.ok(nmWave, `[${priceLabel}] 27/40 应包含 wave_nightmare_t17`)
    const has30266 = Boolean(nmWave.atlasPlan?.allocatedNodeIds?.includes('30266'))
    if (!has30266) {
      assert.equal(
        nmWave.mapSetup?.threads?.length || 0,
        0,
        `[${priceLabel}] wave_nightmare_t17 未点 30266 且无丝线目标时 mapSetup.threads 必须为空`
      )
      assert.equal(
        nmWave.executionGuide?.prep?.threads?.length || 0,
        0,
        `[${priceLabel}] wave_nightmare_t17 未点 30266 且无丝线目标时 executionGuide.prep.threads 必须为空`
      )
    } else {
      for (const t of nmWave.executionGuide?.prep?.threads || []) {
        assert.ok(t.sourceRefs.length > 0, `[${priceLabel}] 点出 30266 时倍增丝线也必须保留溯源标签`)
      }
    }
  }

  // P1-3: 携带 27/40 的 pinnedWaveOrder 取消勾选前期挑战 #11 后，boardGroups 序号 1,2,3... 单调递增、
  // 首组 respecFromPrev === 0 且 summary.totalRespecPoints === sum(boardGroups.respecFromPrev)
  const base27 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 25 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  const pinned27 = base27.waves.filter((w) => w.waveKind === 'mapping').map((w) => w.id)

  const progressUncheck11 = build27Progress({ ch21_1: 25 })
  progressUncheck11.manualOverrides = { challenges: { '11': false }, subItems: {} }
  const afterUncheck11 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: progressUncheck11,
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    preferredWaveOrder: pinned27,
    lang: 'zh'
  })

  assert.ok(afterUncheck11.boardGroups.length >= 2, '取消勾选 #11 后应生成至少 2 套方案组')
  assert.equal(afterUncheck11.boardGroups[0].order, 1)
  assert.equal(afterUncheck11.boardGroups[0].respecFromPrev, 0, '首套天赋方案 respecFromPrev 必须为 0')
  assert.equal(afterUncheck11.boardGroups[0].fromBoardGroupId, null)

  let sumGroupRespec = 0
  for (let i = 0; i < afterUncheck11.boardGroups.length; i += 1) {
    const g = afterUncheck11.boardGroups[i]
    assert.equal(g.order, i + 1, `方案组序号必须严格 1,2,3... 单调递增，实际 ${g.order}`)
    if (i > 0) {
      assert.equal(g.fromBoardGroupId, afterUncheck11.boardGroups[i - 1].id)
      assert.ok(Number.isFinite(g.respecFromPrev) && g.respecFromPrev >= 0)
    }
    sumGroupRespec += g.respecFromPrev
  }
  assert.equal(
    afterUncheck11.summary.totalRespecPoints,
    sumGroupRespec,
    `顶部预计总洗点(${afterUncheck11.summary.totalRespecPoints})必须恒等于各方案组洗点之和(${sumGroupRespec})`
  )

  // 确认 plan.waves 中刷图波次的 boardOrder 同样单调不减，绝不出现方案 3 倒置在方案 1 之前
  const mappingBoardOrders = afterUncheck11.waves
    .filter((w) => w.waveKind === 'mapping')
    .map((w) => w.boardOrder)
  for (let i = 1; i < mappingBoardOrders.length; i += 1) {
    assert.ok(
      mappingBoardOrders[i] >= mappingBoardOrders[i - 1],
      `plan.waves 中刷图波次方案组序号不得倒置: ${mappingBoardOrders.join(',')}`
    )
  }

  // 同时通过 Pinia Store 端到端验证：同步 27/40 锁序后反勾 #11，总洗点与方案组列表严格一致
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
  await store.syncFromOfficial({
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-30T10:00:00.000Z',
      completedCount: 27,
      totalCount: 40,
      atlasPoints: 150,
      synced: build27Progress({ ch21_1: 25 }).synced
    })
  })
  store.toggleChallenge(11, false)
  assert.deepEqual(
    store.boardGroups.map((g) => g.order),
    store.boardGroups.map((_, idx) => idx + 1)
  )
  assert.equal(store.boardGroups[0].respecFromPrev, 0)
  assert.equal(
    store.summary.totalRespecPoints,
    store.boardGroups.reduce((s, g) => s + g.respecFromPrev, 0)
  )
})

test('极简悬停版回归：精炼短语、结构化悬停 details、可选逃课道具隔离、命运/印记合并与冗余区等胶囊过滤', () => {
  const plan0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })

  // 1. 8 丝线波次（含裂隙+深渊+菌潮）：
  //    - 可选逃课道具（雾魇宝珠、佣兵凭证）绝不出现在顶部 prep.consumables
  //    - 动作短语精炼、不含自然发生废话，且「迷雾亢奋杀裂隙元帅」「深渊杀魂井牧师」悬停 details 含逃课提示
  //    - 「同种命运升 3 阶」自动合并 #26 / #18 / #40.6 并携带对应悬停 details 与额外说明
  const breachAbyssWave = plan0.waves.find((w) =>
    w.stageType === 'thread_combo' &&
    w.executionGuide.prep.threads.some((t) => t.id === 'breach') &&
    w.executionGuide.prep.threads.some((t) => t.id === 'abyss')
  )
  assert.ok(breachAbyssWave, '0/40 应包含裂隙+深渊 8 丝线波次')
  assert.equal(
    breachAbyssWave.executionGuide.prep.consumables.some(
      (c) => c.id === 'delirium_orb' || c.id === 'chaplain_warrant'
    ),
    false,
    '雾魇宝珠与佣兵凭证属于可选逃课道具，绝不得放入顶部必带耗材横排'
  )
  assert.equal(
    breachAbyssWave.executionGuide.map.showAreaLevelChip,
    false,
    'T16 丝线波次已有地图等阶，不得输出冗余区域等级胶囊'
  )
  assert.ok(
    breachAbyssWave.executionGuide.actions.length <= 10,
    `8 丝线波次动作条应精简(<=10条)，实际 ${breachAbyssWave.executionGuide.actions.length}`
  )

  const fateAct = breachAbyssWave.executionGuide.actions.find((a) => a.key === 'invoke_fate_tier3')
  assert.ok(fateAct && fateAct.text === '同种命运升 3 阶', '命运短语应精简为「同种命运升 3 阶」')
  assert.ok(fateAct.details.some((d) => d.challengeIndex === 26 && /3 阶命运/.test(d.note || '')), '命运悬停详情应包含 #26 挑未点亮种类')
  assert.ok(fateAct.details.some((d) => d.challengeIndex === 18 && /30 次/.test(d.note || '')), '命运悬停详情应包含 #18 挑未满 30 次奖励')
  assert.ok(fateAct.details.some((d) => d.ref === '#40.6'), '命运悬停详情应包含 #40.6')

  const breachDelAct = breachAbyssWave.executionGuide.actions.find((a) => a.key === 'cc_breach_delirium')
  assert.ok(breachDelAct && breachDelAct.text === '迷雾亢奋杀裂隙元帅')
  assert.ok(
    breachDelAct.details.some((d) => d.ref === '#27.5' && /雾魇宝珠/.test(d.note || '')),
    '迷雾亢奋杀裂隙元帅悬停详情应提示可贴雾魇宝珠保底迷雾'
  )

  const chaplainAct = breachAbyssWave.executionGuide.actions.find((a) => a.key === 'cc_abyss_chaplain')
  assert.ok(chaplainAct && chaplainAct.text === '深渊杀魂井牧师')
  assert.ok(
    chaplainAct.details.some((d) => d.ref === '#27.10' && /佣兵凭证/.test(d.note || '')),
    '深渊杀魂井牧师悬停详情应提示可用佣兵凭证逃课'
  )

  // 2. 顶部丝线自带结构化悬停 details，且反映实时进度
  const plan27 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: build27Progress({ ch21_1: 18, ch9_9: 80 }),
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  const altarWave = plan27.waves.find((w) =>
    w.executionGuide.actions.some((a) => a.key === 'click_eater_altars')
  )
  assert.ok(altarWave)
  const altarAct = altarWave.executionGuide.actions.find((a) => a.key === 'click_eater_altars')
  assert.equal(altarAct.text, '全开蓝王祭坛')
  const altarDetail = altarAct.details.find((d) => d.ref === '#32.1')
  assert.ok(altarDetail, '全开蓝王祭坛悬停详情应包含 #32.1')
  assert.equal(altarDetail.current, 111)
  assert.equal(altarDetail.target, 250)
  assert.equal(altarDetail.remaining, 139)
  assert.match(altarDetail.progressText, /111\/250.*139/)

  // 3. 沙海幻境动态带出未满印记名与实时进度
  const progressMirage = build27Progress({ ch21_1: 18, ch9_9: 80 })
  progressMirage.synced.subItems['21.2'] = { completed: false, current: 7, target: 10 }
  progressMirage.synced.subItems['21.4'] = { completed: false, current: 0, target: 10 }
  const planMirage = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: progressMirage,
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'zh'
  })
  const mirageWave27 = planMirage.waves.find((w) => w.id === 'wave_originator_mirage')
  assert.ok(mirageWave27)
  const mirageAct = mirageWave27.executionGuide.actions.find((a) => a.text.includes('进沙海选愿景'))
  assert.ok(mirageAct, '沙海幻境波次应输出合并后的「进沙海选愿景（优先纳薇拉印记）」短语')
  assert.match(mirageAct.text, /纳薇拉印记/)
  assert.ok(mirageAct.details.some((d) => d.ref === '#21.1' && d.current === 18))
  assert.ok(mirageAct.details.some((d) => d.ref === '#21.2' && d.current === 7))

  // 4. 区域等级胶囊过滤函数单测：有地图等阶 -> false；无地图等阶（如 85 级终极巅峰 / 无 T 阶边区）-> 允许显示
  assert.equal(hasExplicitMapTier({ mapPool: 't16', minTier: 16 }), true)
  assert.equal(hasExplicitMapTier({ mapPool: 'red', minTier: 14 }), true)
  assert.equal(hasExplicitMapTier({ mapPool: 'nightmare', minTier: 17 }), true)
  assert.equal(hasExplicitMapTier({ mapPool: 'originator', minTier: 16 }), true)
  assert.equal(hasExplicitMapTier({ mapPool: 'guardian_conqueror', minTier: 16 }), true)
  assert.equal(hasExplicitMapTier({ mapPool: 'uber_pinnacle', minTier: 17 }), false)
  assert.equal(hasExplicitMapTier({ mapPool: 'side_area', minTier: 1 }), false)

  // 5. P1-2 回归：39/40 仅剩纯被动刷图目标（#36 / #31 / #24 / #40.4 / #40.5）时，
  //    actions 为空且 mapSetup.mapHint 必须显式置空，绝不泄漏过时的「命运/异象」或明面 # 编号文案
  const passiveOnlyCases = [
    {
      label: 'only-#36',
      challenges: makeBaseDoneExcept([36]),
      subItems: {}
    },
    {
      label: 'only-#31',
      challenges: makeBaseDoneExcept([31]),
      subItems: {}
    },
    {
      label: 'only-#24',
      challenges: makeBaseDoneExcept([24]),
      subItems: {}
    },
    {
      label: 'only-#40.4',
      challenges: makeBaseDoneExcept([40]),
      subItems: {
        '40.1': { completed: true, current: 100, target: 100 },
        '40.2': { completed: true, current: 50, target: 50 },
        '40.3': { completed: true, current: 50, target: 50 },
        '40.4': { completed: false, current: 90, target: 150 },
        '40.5': { completed: false, current: 0, target: 100 },
        '40.6': { completed: false, current: 0, target: 100 }
      }
    },
    {
      label: 'only-#40.5',
      challenges: makeBaseDoneExcept([40]),
      subItems: {
        '40.1': { completed: true, current: 100, target: 100 },
        '40.2': { completed: true, current: 50, target: 50 },
        '40.3': { completed: true, current: 50, target: 50 },
        '40.4': { completed: false, current: 0, target: 150 },
        '40.5': { completed: false, current: 80, target: 100 },
        '40.6': { completed: false, current: 0, target: 100 }
      }
    },
    {
      label: 'only-#36+#31+#24+#40.4+#40.5',
      challenges: makeBaseDoneExcept([24, 31, 36, 40]),
      subItems: {
        '40.3': { completed: true, current: 50, target: 50 },
        '40.4': { completed: false, current: 100, target: 150 },
        '40.5': { completed: false, current: 60, target: 100 },
        '40.6': { completed: true, current: 100, target: 100 }
      }
    }
  ]

  for (const tc of passiveOnlyCases) {
    const p = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState: {
        synced: {
          challenges: tc.challenges,
          subItems: tc.subItems,
          atlasPoints: 150
        }
      },
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_PRICES,
      lang: 'zh'
    })
    assertFullExecutionCoverage(p, tc.label)
    const mappingWaves = p.waves.filter((w) => w.waveKind === 'mapping')
    assert.ok(mappingWaves.length >= 1, `${tc.label}: 应至少包含 1 个刷图波次`)
    for (const w of mappingWaves) {
      assert.equal(w.executionGuide.actions.length, 0, `${tc.label} ${w.id}: 纯被动目标过滤后 actions 应为空`)
      assert.equal(w.mapSetup.mapHint, '', `${tc.label} ${w.id}: actions 为空时 mapSetup.mapHint 必须显式置空`)
      assert.doesNotMatch(w.mapSetup.mapHint, /命运|异象|#\d+/, `${tc.label} ${w.id}: 不得残留过时文案或 # 编号`)
    }
  }

  // 6. P2 回归：英文模式下可选逃课道具（#27.5 Delirium Orb / #27.10 Mercenary Warrant）悬停 note 不重复拼接
  const plan0En = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_PRICES,
    lang: 'en'
  })
  const enWave = plan0En.waves.find((w) =>
    w.executionGuide.actions.some((a) => a.key === 'cc_breach_delirium') &&
    w.executionGuide.actions.some((a) => a.key === 'cc_abyss_chaplain')
  )
  assert.ok(enWave)
  for (const key of ['cc_breach_delirium', 'cc_abyss_chaplain']) {
    const act = enWave.executionGuide.actions.find((a) => a.key === key)
    assert.ok(act)
    for (const d of act.details) {
      assert.doesNotMatch(
        d.note || '',
        /Optional cheese\/guarantee:/,
        `英文模式 ${key} 的 note 已含道具提示，不应重复拼接 Optional cheese/guarantee:`
      )
    }
  }
})
