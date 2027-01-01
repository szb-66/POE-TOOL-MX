import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'

import {
  START_NODE_ID,
  STRATEGY_BY_ID,
  SECONDARY_BY_ID,
  buildAtlasGraph,
  decodeAtlasTreeUrl,
  isConnectedToStart,
  resolveAtlasMapSetup,
  solveWeightedAtlasPlan
} from '../src/utils/atlasTree/index.js'
import { ATLAS_THREAD_BY_ID } from '../shared/atlasTreeVariantPricing.js'
import { buildChallengeGuidePlan, mergeChallengeProgress } from '../shared/challengePlanner.js'
import {
  extractProfileChallengesUrl,
  isCloudflareChallengeResponse,
  isLoginRequiredHtml,
  parseChallengeProfileHtml,
  selectTargetSeasonOption
} from '../shared/challengeProfileParser.js'
import { ChallengeSyncService } from '../electron/modules/challenges/syncService.js'
import { inspect as inspectSeasonModule, registry as seasonRegistry, summarize as summarizeSeasonModule } from '../scripts/season/modules.js'
import { mergeBilingualChallenges, parsePoedbChallengesHtml } from '../scripts/generateChallengeCatalog.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const CATALOG_PATH = path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json')
const RULES_PATH = path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json')
const ATLAS_SNAPSHOT_PATH = path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json')

const CATALOG = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'))
const RULES = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'))
const ATLAS_GRAPH = buildAtlasGraph(JSON.parse(fs.readFileSync(ATLAS_SNAPSHOT_PATH, 'utf8')))

const SAMPLE_THREAD_PRICES = {
  ritual: { chaosValue: 2 },
  ultimatum: { chaosValue: 5 },
  incursion: { chaosValue: 1.5 },
  expedition: { chaosValue: 2 },
  breach: { chaosValue: 3 },
  legion: { chaosValue: 3 },
  betrayal: { chaosValue: 1.5 },
  blight: { chaosValue: 1.5 },
  bestiary: { chaosValue: 4 },
  abyss: { chaosValue: 2.5 },
  allflame_cloister: { chaosValue: 12 }
}

const EXARCH_NODES = new Set(['48336', '37197', '54499', '55003'])
const EATER_NODES = new Set(['33008', '8182', '28157', '41053'])
const MAVEN_NODES = new Set(['34384', '18900'])

function assertNoInfluenceConflict(nodeIds, context = '') {
  const set = new Set(nodeIds)
  const active = [
    [...EXARCH_NODES].some((id) => set.has(id)) ? 'exarch' : null,
    [...EATER_NODES].some((id) => set.has(id)) ? 'eater' : null,
    [...MAVEN_NODES].some((id) => set.has(id)) ? 'maven' : null
  ].filter(Boolean)
  assert.ok(active.length <= 1, `${context} 存在势力互斥冲突: ${active.join(' vs ')}`)
}

test('3.30 挑战双语目录完整性、规则库静态全资产引用校验与 season 模块接入', async () => {
  // 1. challenges-3.30.json 40/40 双语无缺项
  assert.equal(CATALOG.patch, '3.30')
  assert.equal(CATALOG.leagueId, 'Covens')
  assert.equal(CATALOG.seasonCn, '巫会')
  assert.equal(CATALOG.seasonEn, 'Covens')
  assert.equal(CATALOG.challenges.length, 40)
  assert.ok(Array.isArray(CATALOG.sources) && CATALOG.sources.length === 2)
  for (const s of CATALOG.sources) {
    assert.match(s.url, /^https:\/\/poedb\.tw\/(cn|us)\/Covens_challenges$/)
    assert.match(s.sha256, /^[a-f0-9]{64}$/)
  }

  const seenSlugs = new Set()
  for (let i = 0; i < 40; i += 1) {
    const ch = CATALOG.challenges[i]
    assert.equal(ch.index, i + 1)
    assert.ok(ch.slug && !seenSlugs.has(ch.slug), `重复或空 slug: ${ch.slug}`)
    seenSlugs.add(ch.slug)
    assert.ok(ch.titleCn && ch.titleEn, `#${ch.index} 缺少双语标题`)
    assert.ok(ch.descCn && ch.descEn, `#${ch.index} 缺少双语描述`)
    assert.ok(Number(ch.requiredCount) >= 1, `#${ch.index} requiredCount 无效`)
    for (let j = 0; j < ch.subItems.length; j += 1) {
      const sub = ch.subItems[j]
      assert.equal(sub.id, `${ch.index}.${j + 1}`)
      assert.equal(sub.index, j + 1)
      assert.ok(sub.textCn && sub.textEn, `${sub.id} 缺少双语子项文本`)
      assert.ok(Number.isInteger(sub.targetCount) && sub.targetCount >= 1)
    }
  }

  // 2. PoEDB 解析工具离线单测
  const sampleCn = `<div class="col"><a href="/cn/Test_Slug">测试挑战</a><div class="property">数量: <span class="colourDefault">2</span></div><div class="achievementDescription">完成以下内容</div><li class="achievementItems">捕获红野兽 x100</li><li class="achievementItems">击败首领</li></div>`
  const sampleEn = `<div class="col"><a href="/us/Test_Slug">Test Challenge</a><div class="property">Count: <span class="colourDefault">2</span></div><div class="achievementDescription">Complete these</div><li class="achievementItems">Capture Red Beasts x100</li><li class="achievementItems">Defeat Boss</li></div>`
  const mergedSample = mergeBilingualChallenges(
    parsePoedbChallengesHtml(sampleCn),
    parsePoedbChallengesHtml(sampleEn)
  )
  assert.equal(mergedSample.length, 1)
  assert.equal(mergedSample[0].subItems[0].textCn, '捕获红野兽')
  assert.equal(mergedSample[0].subItems[0].targetCount, 100)
  assert.equal(mergedSample[0].subItems[1].targetCount, 1)

  // 3. scripts/season/modules.js 接入校验
  const cnReg = seasonRegistry({ server: 'cn', patch: '3.30.0', leagueId: 'Covens' })
  assert.ok(cnReg.challenges, 'season registry 应包含 challenges 模块')
  assert.equal(cnReg.challenges.file, 'src/assets/data/challenges-3.30.json')
  const inspectResult = await inspectSeasonModule('challenges', CATALOG_PATH, {
    server: 'cn',
    patch: '3.30.0',
    leagueId: 'Covens'
  })
  assert.equal(inspectResult.count, 40)
  assert.equal(summarizeSeasonModule('challenges', CATALOG, 'cn').count, 40)

  // 4. challenge-rules-3.30.json 全量 40 项静态引用完整性校验
  assert.equal(RULES.rules.length, 40)
  const validPhaseGroups = new Set([
    'quick_misc',
    'atlas_progression',
    'mapping_mechanic',
    'boss_unique',
    'endgame_grind'
  ])

  const validateBinding = (ctx, binding) => {
    if (!binding) return
    if (binding.strategyId) {
      assert.ok(STRATEGY_BY_ID.has(binding.strategyId), `${ctx}: 无效 strategyId=${binding.strategyId}`)
    }
    for (const modId of binding.secondaryModuleIds || []) {
      assert.ok(SECONDARY_BY_ID.has(modId), `${ctx}: 无效 secondaryModuleId=${modId}`)
    }
    for (const nid of binding.extraNodeIds || []) {
      const node = ATLAS_GRAPH.getNode(nid)
      assert.ok(node && node.isAllocatable, `${ctx}: 无效 extraNodeId=${nid}`)
    }
    for (const [nid, eff] of Object.entries(binding.variants || {})) {
      const node = ATLAS_GRAPH.getNode(nid)
      assert.ok(
        node && node.isVariant && node.variantEffects.some((ef) => ef.effect === Number(eff)),
        `${ctx}: 无效 variant ${nid}:${eff}`
      )
    }
  }

  for (let i = 0; i < 40; i += 1) {
    const ch = CATALOG.challenges[i]
    const rule = RULES.rules[i]
    assert.equal(rule.index, ch.index)
    assert.equal(rule.slug, ch.slug)
    assert.ok(validPhaseGroups.has(rule.phaseGroup))
    assert.ok(rule.difficulty >= 1 && rule.difficulty <= 5)
    assert.ok(['all', 'pick_k'].includes(rule.selectableMode))
    assert.ok(rule.tipCn && rule.tipEn)
    validateBinding(`#${rule.index}`, rule.atlasBinding)
    if (rule.threadReq && rule.threadReq.id !== 'any') {
      assert.ok(ATLAS_THREAD_BY_ID[rule.threadReq.id], `#${rule.index}: 无效 threadReq.id=${rule.threadReq.id}`)
    }
    const subIdSet = new Set(ch.subItems.map((s) => s.id))
    for (const sr of rule.subRules || []) {
      assert.ok(subIdSet.has(sr.subId), `#${rule.index}: subId ${sr.subId} 不在目录中`)
      validateBinding(`#${rule.index}/${sr.subId}`, sr.atlasBinding)
      if (sr.threadReq && sr.threadReq.id !== 'any') {
        assert.ok(ATLAS_THREAD_BY_ID[sr.threadReq.id], `${sr.subId}: 无效 threadReq.id=${sr.threadReq.id}`)
      }
    }
  }
})

test('solveWeightedAtlasPlan: 多目标加权联合求解、三选一势力互斥、多丝线禁 65225、变体权重裁决与排除不连坐', () => {
  // 1. 三丝线 + 势力联合配盘
  const triplePlan = solveWeightedAtlasPlan(ATLAS_GRAPH, {
    budget: 150,
    multiThread: true,
    objectives: [
      { strategyId: 'breach', weight: 100 },
      { strategyId: 'legion', weight: 90 },
      { strategyId: 'abyss', weight: 80 },
      { secondaryModuleId: 'eater_of_worlds', weight: 70 },
      { secondaryModuleId: 'searing_exarch', weight: 40 }, // 互斥低权重，必须被移除
      { secondaryModuleId: 'maven_witness', weight: 30 },  // 互斥低权重，必须被移除
      { secondaryModuleId: 'gold_unwavering', weight: 50 } // 多丝线禁用 65225
    ]
  })
  assert.ok(triplePlan.usedPoints > 0 && triplePlan.usedPoints <= 150)
  assert.equal(isConnectedToStart(ATLAS_GRAPH, triplePlan.allocatedNodeIds), true)
  assert.ok(triplePlan.solveMs < (process.env.CI ? 300 : 80), `联合求解耗时过长: ${triplePlan.solveMs}ms`)
  assert.equal(triplePlan.allocatedNodeIds.includes(START_NODE_ID), false)
  assert.equal(triplePlan.allocatedNodeIds.includes('65225'), false, '多丝线场景绝不能点亮 65225 坚决凝望')
  assertNoInfluenceConflict(triplePlan.allocatedNodeIds, '三丝线联合盘')
  assert.ok(triplePlan.allocatedNodeIds.includes('41053'), '高权重蓝王应被保留')
  assert.equal(triplePlan.allocatedNodeIds.includes('55003'), false, '低权重红王节点绝不能点亮')
  assert.equal(triplePlan.allocatedNodeIds.includes('34384'), false, '低权重贤主节点绝不能点亮')
  assert.ok(triplePlan.conflictNotes.length >= 2)

  // 2. 变体冲突按最高权重裁决（12887 融合现实：精华 33096 vs 神圣植物 51599）
  const variantPlanA = solveWeightedAtlasPlan(ATLAS_GRAPH, {
    budget: 130,
    objectives: [
      { strategyId: 'sacred_flora', weight: 100 },
      { strategyId: 'essence', weight: 60 }
    ]
  })
  if (variantPlanA.allocatedNodeIds.includes('12887')) {
    assert.equal(variantPlanA.variants['12887'], 51599, '高权重神圣植物应赢得 12887 变体')
  }
  const variantPlanB = solveWeightedAtlasPlan(ATLAS_GRAPH, {
    budget: 130,
    objectives: [
      { strategyId: 'sacred_flora', weight: 60 },
      { strategyId: 'essence', weight: 100 }
    ]
  })
  if (variantPlanB.allocatedNodeIds.includes('12887')) {
    assert.equal(variantPlanB.variants['12887'], 33096, '高权重精华应赢得 12887 变体')
  }

  // 3. 排除大点 57163 绝不连坐其下方庄园小点（g_154）
  const excludePlan = solveWeightedAtlasPlan(ATLAS_GRAPH, {
    budget: 150,
    objectives: [
      { strategyId: 'sacred_flora', weight: 100 },
      { secondaryModuleId: 'eater_of_worlds', weight: 60 }
    ],
    excludedNodeIds: ['57163']
  })
  assert.equal(excludePlan.allocatedNodeIds.includes('57163'), false)
  assert.equal(isConnectedToStart(ATLAS_GRAPH, excludePlan.allocatedNodeIds), true)
  for (const sid of ['9449', '16510', '59622', '16132', '53027']) {
    assert.ok(excludePlan.allocatedNodeIds.includes(sid), `排除大点 57163 不得连坐庄园小点 ${sid}`)
  }

  // 4. 低预算 95 点严格 <= 95 且连通
  const lowBudgetPlan = solveWeightedAtlasPlan(ATLAS_GRAPH, {
    budget: 95,
    multiThread: true,
    objectives: [
      { strategyId: 'breach', weight: 100 },
      { strategyId: 'legion', weight: 90 },
      { strategyId: 'abyss', weight: 80 }
    ]
  })
  assert.ok(lowBudgetPlan.usedPoints > 0 && lowBudgetPlan.usedPoints <= 95)
  assert.equal(isConnectedToStart(ATLAS_GRAPH, lowBudgetPlan.allocatedNodeIds), true)
})

test('resolveAtlasMapSetup customMapSetup: 多组 8 丝线造价、耗材汇总、坚决凝望收束与缺价静默隐藏', () => {
  const setup = resolveAtlasMapSetup({
    customMapSetup: {
      threads: [
        { kind: 'fixed', id: 'breach', count: 8 },
        { kind: 'fixed', id: 'legion', count: 8 },
        { kind: 'fixed', id: 'abyss', count: 8 }
      ],
      extras: [{ id: 'allflame_cloister', count: 1 }],
      influence: 'eater',
      mapHint: 'T16 8词稀有图 ≥100% 异界掉落'
    },
    allocatedNodeIds: ['41053'],
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  assert.equal(setup.threads.length, 3)
  assert.equal(setup.influenceId, 'eater')
  // 8*3 + 8*3 + 8*2.5 + 12 = 24 + 24 + 20 + 12 = 80
  assert.equal(setup.totalChaos, 80)
  assert.match(setup.totalPriceText, /80/)

  // 缺价时静默隐藏总价，绝不显示 0 C
  const unpricedSetup = resolveAtlasMapSetup({
    customMapSetup: {
      threads: [{ kind: 'fixed', id: 'breach', count: 8 }],
      influence: 'exarch'
    },
    allocatedNodeIds: ['55003'],
    itemPrices: {},
    lang: 'zh'
  })
  assert.equal(unpricedSetup.totalChaos, null)
  assert.equal(unpricedSetup.totalPriceText, '')
  assert.equal(unpricedSetup.influenceId, 'exarch')

  // 点亮 65225 坚决凝望时自动收束为 1 种丝线
  const unwaveringSetup = resolveAtlasMapSetup({
    customMapSetup: {
      threads: [
        { kind: 'fixed', id: 'breach', count: 8 },
        { kind: 'fixed', id: 'legion', count: 8 }
      ]
    },
    allocatedNodeIds: ['65225'],
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  assert.equal(unwaveringSetup.threads.length, 1)
  assert.equal(unwaveringSetup.threads[0].id, 'breach')
})

test('buildChallengeGuidePlan: 0/40、16/40 精确进度(红兽95/100+裂隙25/30+132点)、勾选波次消失、95点预算与排除玩法', () => {
  // 场景 1: 全未完成 (0/40)
  const fullPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  assert.equal(fullPlan.summary.completedChallenges, 0)
  assert.equal(fullPlan.summary.remainingChallenges, 40)
  assert.equal(fullPlan.summary.resolvedAtlasBudget, 150)
  assert.equal(fullPlan.summary.budgetSource, 'default')
  assert.ok(fullPlan.quickSteps.length >= 10)
  assert.ok(fullPlan.waves.length >= 6)
  assert.ok(
    fullPlan.summary.estimatedTotalMaps < fullPlan.summary.estimatedSoloMaps * 0.5,
    `合刷总图数 (${fullPlan.summary.estimatedTotalMaps}) 应显著少于逐项单刷 (${fullPlan.summary.estimatedSoloMaps})`
  )

  for (const wave of fullPlan.waves) {
    if (wave.atlasPlan) {
      assert.ok(wave.atlasPlan.usedPoints > 0 && wave.atlasPlan.usedPoints <= 150)
      assert.equal(isConnectedToStart(ATLAS_GRAPH, wave.atlasPlan.allocatedNodeIds), true, `${wave.id} 必须连通起点`)
      assertNoInfluenceConflict(wave.atlasPlan.allocatedNodeIds, wave.id)
      const decoded = decodeAtlasTreeUrl(wave.atlasPlan.officialUrl, ATLAS_GRAPH)
      assert.equal(decoded.ok, true, `${wave.id} 官方 v6 链接必须可解码`)
      assert.equal(decoded.isConnected, true)
    }
    assert.ok(wave.mapSetup.threads.length <= 3, `${wave.id} 单波次至多 3 种丝线`)
  }

  // 场景 2: 16/40 实测样本（红兽 95/100、裂隙 25/30、#33.1 = 132/150）
  const done16 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 15, 16, 17, 19, 20, 22, 25]
  const synced16 = {
    challenges: Object.fromEntries(done16.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: {
      '9.9': { completed: false, current: 95, target: 100 },
      '9.5': { completed: false, current: 25, target: 30 },
      '33.1': { completed: false, current: 132, target: 150 }
    }
  }
  const midPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: synced16 },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  assert.equal(midPlan.summary.completedChallenges, 16)
  assert.equal(midPlan.summary.resolvedAtlasBudget, 132)
  assert.equal(midPlan.summary.budgetSource, 'synced_challenge_33')
  assert.ok(midPlan.selectedChoices[9].includes('9.9'), '红兽 95/100 必须极高优先锁定')
  assert.ok(midPlan.selectedChoices[9].includes('9.5'), '裂隙 25/30 必须极高优先锁定')
  assert.ok(midPlan.selectedChoices[36].includes('36.9'), '#36 应与 #9 协同锁定猎魔')
  assert.ok(midPlan.selectedChoices[36].includes('36.5'), '#36 应与 #9 协同锁定裂隙')
  const redBeastTarget = midPlan.waves
    .flatMap((w) => w.targets)
    .flatMap((t) => t.subItems)
    .find((s) => s.id === '9.9')
  assert.ok(redBeastTarget)
  assert.equal(redBeastTarget.current, 95)
  assert.equal(redBeastTarget.target, 100)
  assert.equal(redBeastTarget.remaining, 5)
  for (const w of midPlan.waves) {
    if (w.atlasPlan) {
      assert.ok(w.atlasPlan.usedPoints <= 132, `${w.id} 点数不应超过 132`)
      assert.equal(isConnectedToStart(ATLAS_GRAPH, w.atlasPlan.allocatedNodeIds), true)
    }
  }

  // 场景 3: 手动勾选完成 #8 与 #12 后，无丝线合刷波次动态消失且总图数下降；重置覆盖后恢复
  const afterManualCheck = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: synced16,
      manualOverrides: {
        challenges: { '8': true, '12': true }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES
  })
  assert.equal(afterManualCheck.summary.completedChallenges, 18)
  assert.equal(
    afterManualCheck.waves.some((w) => w.stageType === 'non_thread_combo'),
    false,
    '勾选完 #8 与 #12 后无丝线合刷波次必须动态消失'
  )
  assert.ok(afterManualCheck.summary.estimatedTotalMaps < midPlan.summary.estimatedTotalMaps)

  // 手动取消已同步完成的挑战也可逆向覆盖
  const uncheckSynced = mergeChallengeProgress(CATALOG, {
    synced: synced16,
    manualOverrides: { challenges: { '1': false } }
  })
  assert.equal(uncheckSynced.challenges[0].completed, false)
  assert.equal(uncheckSynced.challenges[0].source, 'manual')

  // 场景 4: 低预算 95 点
  const plan95 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: synced16 },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 95
  })
  assert.equal(plan95.summary.resolvedAtlasBudget, 95)
  assert.equal(plan95.summary.budgetSource, 'user')
  for (const w of plan95.waves) {
    if (w.atlasPlan) {
      assert.ok(w.atlasPlan.usedPoints <= 95, `${w.id} 在 95 点预算下超点: ${w.atlasPlan.usedPoints}`)
      assert.equal(isConnectedToStart(ATLAS_GRAPH, w.atlasPlan.allocatedNodeIds), true)
      assertNoInfluenceConflict(w.atlasPlan.allocatedNodeIds, `${w.id}@95`)
    }
  }

  // 场景 5: 排除玩法与锁定玩法
  const customPrefPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    preferredMechanics: ['blight', 'expedition'],
    excludedMechanics: ['bestiary', 'ritual', 'ultimatum']
  })
  assert.ok(customPrefPlan.selectedChoices[36].includes('36.8'), '锁定菌潮应入选 #36')
  assert.ok(customPrefPlan.selectedChoices[36].includes('36.4'), '锁定先祖秘藏应入选 #36')
  assert.equal(customPrefPlan.selectedChoices[36].includes('36.9'), false, '排除猎魔不应入选 #36')
  assert.equal(customPrefPlan.selectedChoices[36].includes('36.1'), false, '排除驱灵仪式不应入选 #36')
  assert.equal(customPrefPlan.selectedChoices[36].includes('36.2'), false, '排除致命贪婪不应入选 #36')
})

test('buildChallengeGuidePlan 覆盖完整性回归: 0/40 全部 40 项覆盖(含 #18) + 39/40 逐项孤儿防空白(含 #32.1/#32.2)', () => {
  // (a) 0/40 进度下全部 40 项必须 100% 出现在 quickSteps 或 waves 中（含 #18 种瓜得瓜）
  const fullPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  const fullCovered = new Set([
    ...fullPlan.quickSteps.map((s) => s.challengeIndex),
    ...fullPlan.waves.flatMap((w) => w.targets.map((t) => t.challengeIndex))
  ])
  for (let idx = 1; idx <= 40; idx += 1) {
    assert.equal(fullCovered.has(idx), true, `0/40 规划中缺失挑战 #${idx}`)
  }

  // (b) 对全部 40 项逐一构造 39/40 仅剩单项场景，绝不出现右侧空白且所有生成天赋盘合法连通无互斥
  const assertAllWavesValid = (plan, label, budget = 150) => {
    for (const w of plan.waves) {
      if (w.atlasPlan) {
        assert.ok(w.atlasPlan.usedPoints > 0 && w.atlasPlan.usedPoints <= budget, `${label} ${w.id} 点数异常: ${w.atlasPlan.usedPoints}`)
        assert.equal(isConnectedToStart(ATLAS_GRAPH, w.atlasPlan.allocatedNodeIds), true, `${label} ${w.id} 必须连通起点`)
        assertNoInfluenceConflict(w.atlasPlan.allocatedNodeIds, `${label}:${w.id}`)
        const decoded = decodeAtlasTreeUrl(w.atlasPlan.officialUrl, ATLAS_GRAPH)
        assert.equal(decoded.ok, true, `${label} ${w.id} 官方链接必须可解码`)
        assert.equal(decoded.isConnected, true)
      }
      assert.ok((w.mapSetup?.threads || []).length <= 3, `${label} ${w.id} 单波次至多 3 种丝线`)
    }
  }

  for (let targetIdx = 1; targetIdx <= 40; targetIdx += 1) {
    const syncedChallenges = {}
    for (const ch of CATALOG.challenges) {
      if (ch.index === targetIdx) continue
      syncedChallenges[String(ch.index)] = {
        completed: true,
        current: ch.requiredCount,
        target: ch.requiredCount
      }
    }
    const plan = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState: { synced: { challenges: syncedChallenges, subItems: {} } },
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_THREAD_PRICES,
      atlasBudget: 132,
      lang: 'zh'
    })
    assert.equal(plan.summary.remainingChallenges, 1, `仅剩 #${targetIdx} 时 remainingChallenges 应为 1`)
    assert.ok(
      plan.quickSteps.length + plan.waves.length >= 1,
      `仅剩 #${targetIdx} 时不应出现右侧空白`
    )
    const covered = new Set([
      ...plan.quickSteps.map((s) => s.challengeIndex),
      ...plan.waves.flatMap((w) => w.targets.map((t) => t.challengeIndex))
    ])
    assert.equal(covered.has(targetIdx), true, `仅剩 #${targetIdx} 时目标必须被覆盖`)
    assertAllWavesValid(plan, `only-#${targetIdx}`, 132)
  }

  // (c) 39/40 仅剩 #32 且 32.3 贤主已完成/被排除：分别验证仅剩 32.1（蓝王）与仅剩 32.2（红王）
  const base39DoneExcept32 = {}
  for (const ch of CATALOG.challenges) {
    if (ch.index === 32) continue
    base39DoneExcept32[String(ch.index)] = { completed: true, current: ch.requiredCount, target: ch.requiredCount }
  }

  const only32Eater = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: base39DoneExcept32,
        subItems: {
          '32.1': { completed: false, current: 80, target: 250 },
          '32.2': { completed: true, current: 250, target: 250 },
          '32.3': { completed: false, current: 0, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    excludedMechanics: ['maven'],
    atlasBudget: 132,
    lang: 'zh'
  })
  assert.ok(only32Eater.waves.length >= 1, '仅剩 #32.1 蓝王时必须生成收尾波次')
  assert.ok(
    only32Eater.waves.some((w) => w.targets.some((t) => t.challengeIndex === 32 && t.subItems.some((s) => s.id === '32.1'))),
    '应覆盖 32.1 蓝王祭坛'
  )
  assertAllWavesValid(only32Eater, 'only-32.1', 132)

  const only32Exarch = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: base39DoneExcept32,
        subItems: {
          '32.1': { completed: true, current: 250, target: 250 },
          '32.2': { completed: false, current: 120, target: 250 },
          '32.3': { completed: false, current: 0, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    excludedMechanics: ['maven'],
    atlasBudget: 132,
    lang: 'zh'
  })
  assert.ok(only32Exarch.waves.length >= 1, '仅剩 #32.2 红王时必须生成收尾波次')
  assert.ok(
    only32Exarch.waves.some((w) => w.targets.some((t) => t.challengeIndex === 32 && t.subItems.some((s) => s.id === '32.2'))),
    '应覆盖 32.2 红王祭坛'
  )
  assertAllWavesValid(only32Exarch, 'only-32.2', 132)
})

test('buildChallengeGuidePlan: quickSteps 与 wave.targets（含主推进与顺带推进项）透出与目录同源的双语挑战简介', () => {
  const catalogByIndex = new Map(CATALOG.challenges.map((c) => [c.index, c]))

  for (const lang of ['zh', 'en']) {
    const plan = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState: {},
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_THREAD_PRICES,
      lang
    })

    assert.ok(plan.quickSteps.length > 0)
    for (const step of plan.quickSteps) {
      const ch = catalogByIndex.get(step.challengeIndex)
      assert.ok(ch, `quickStep #${step.challengeIndex} 应存在于目录`)
      assert.equal(step.descCn, ch.descCn)
      assert.equal(step.descEn, ch.descEn)
      assert.equal(step.description, lang === 'en' ? ch.descEn : ch.descCn)
      assert.ok(step.description.length > 0, `quickStep #${step.challengeIndex} description 不能为空`)
    }

    let primaryCount = 0
    let synergyCount = 0
    for (const wave of plan.waves) {
      for (const target of wave.targets) {
        const ch = catalogByIndex.get(target.challengeIndex)
        assert.ok(ch, `${wave.id} target #${target.challengeIndex} 应存在于目录`)
        assert.equal(target.descCn, ch.descCn)
        assert.equal(target.descEn, ch.descEn)
        assert.equal(target.description, lang === 'en' ? ch.descEn : ch.descCn)
        assert.ok(target.description.length > 0, `${wave.id} target #${target.challengeIndex} description 不能为空`)
        if (target.role === 'synergy') synergyCount += 1
        else primaryCount += 1
      }
    }
    assert.ok(primaryCount > 0, `${lang} 规划应包含主推进目标`)
    assert.ok(synergyCount > 0, `${lang} 规划应包含顺带推进目标`)

    const target36 = plan.waves.flatMap((w) => w.targets).find((t) => t.challengeIndex === 36)
    assert.ok(target36, `${lang} 规划应包含 #36 编织奇观`)
    assert.equal(target36.description, lang === 'en' ? catalogByIndex.get(36).descEn : catalogByIndex.get(36).descCn)
  }
})

test('buildChallengeGuidePlan: quickSteps 分子项透出(#20/#25/#15/#6)、子项双语提示与勾选实时收口', () => {
  const progressState = {
    synced: {
      challenges: {
        '20': { completed: false, current: 1, target: 4 },
        '25': { completed: false, current: 1, target: 3 }
      },
      subItems: {
        '20.2': { completed: true, current: 1, target: 1 },
        '25.1': { completed: true, current: 20, target: 20 },
        '25.5': { completed: false, current: 1, target: 15 }
      }
    }
  }

  for (const lang of ['zh', 'en']) {
    const plan = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState,
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_THREAD_PRICES,
      lang
    })

    // 1. 全完成型 #20 小贩出品 II：1/4 已完成 -> 透出剩余 3 个未完成子项与对应子项级提示
    const step20 = plan.quickSteps.find((s) => s.challengeIndex === 20)
    assert.ok(step20, `${lang}: quickSteps 应包含 #20`)
    assert.equal(step20.current, 1)
    assert.equal(step20.target, 4)
    assert.deepEqual(step20.subItems.map((s) => s.id), ['20.1', '20.3', '20.4'])
    for (const sub of step20.subItems) {
      assert.equal(sub.completed, false)
      assert.ok(sub.text.length > 0)
      assert.ok(sub.tip.length > 0, `${lang}: #20 子项 ${sub.id} 应透出专属简短提示`)
      assert.equal(sub.tip, lang === 'en' ? sub.tipEn : sub.tipCn)
    }

    // 2. 多选型 #25 腐化共谋 (5 选 3)：已完成 25.1 (1/3)，25.5 有进度 (1/15) -> 优选剩余 2 项含 25.5 与 25.3
    const step25 = plan.quickSteps.find((s) => s.challengeIndex === 25)
    assert.ok(step25, `${lang}: quickSteps 应包含 #25`)
    assert.equal(step25.current, 1)
    assert.equal(step25.target, 3)
    assert.equal(step25.subItems.length, 2)
    assert.deepEqual(step25.subItems.map((s) => s.id), ['25.3', '25.5'])
    const sub25_5 = step25.subItems.find((s) => s.id === '25.5')
    assert.equal(sub25_5.current, 1)
    assert.equal(sub25_5.target, 15)
    assert.equal(sub25_5.remaining, 14)
    assert.ok(sub25_5.tip.length > 0)

    // 3. 多选型 #15 玩转通货 (17 选 12)：优选最便宜前 12 种，避开高价神圣/破溃/发辫/魔镜
    const step15 = plan.quickSteps.find((s) => s.challengeIndex === 15)
    assert.ok(step15)
    assert.equal(step15.subItems.length, 12)
    assert.equal(step15.subItems.some((s) => ['15.13', '15.14', '15.15', '15.16', '15.17'].includes(s.id)), false)

    // 4. 无子项单次达成 #6 五脏俱全：subItems 为空数组
    const step6 = plan.quickSteps.find((s) => s.challengeIndex === 6)
    assert.ok(step6)
    assert.deepEqual(step6.subItems, [])
  }

  // 5. 手动勾选 #20.1 后从 quickSteps 实时移除 20.1；全部勾完后收口整个 #20
  const afterOneSub = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      ...progressState,
      manualOverrides: { subItems: { '20.1': true } }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  const step20AfterOne = afterOneSub.quickSteps.find((s) => s.challengeIndex === 20)
  assert.equal(step20AfterOne.current, 2)
  assert.deepEqual(step20AfterOne.subItems.map((s) => s.id), ['20.3', '20.4'])

  const afterAll20 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      ...progressState,
      manualOverrides: { subItems: { '20.1': true, '20.3': true, '20.4': true } }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  assert.equal(afterAll20.quickSteps.some((s) => s.challengeIndex === 20), false, '#20 子项全部勾选后应从随手速通阶段收口')
})

function buildMockChallengesHtml({ lang = 'cn', seasonSelected = '巫会', atlasPoints = 132 } = {}) {
  const isEn = lang === 'en'
  const seasonOptions = isEn
    ? `
      <select name="season">
        <option value="Ruthless Covens" ${seasonSelected === 'Ruthless Covens' ? 'selected' : ''}>Ruthless Covens</option>
        <option value="Covens" ${seasonSelected === 'Covens' ? 'selected' : ''}>Covens</option>
        <option value="Standard">Standard</option>
      </select>`
    : `
      <select name="season">
        <option value="巫会(无情)" ${seasonSelected === '巫会(无情)' ? 'selected' : ''}>巫会(无情)</option>
        <option value="巫会" ${seasonSelected === '巫会' ? 'selected' : ''}>巫会</option>
        <option value="标准">标准</option>
      </select>`

  const blocks = CATALOG.challenges.map((ch) => {
    const title = isEn ? ch.titleEn : ch.titleCn
    const finished = ch.index <= 7
    let detail = `${finished ? ch.requiredCount : 0}/${ch.requiredCount}`
    let subHtml = ''

    if (ch.index === 9) {
      detail = '1/5'
      subHtml = `<div class="items"><ul>${ch.subItems.map((sub) => {
        const label = isEn ? sub.textEn : sub.textCn
        if (sub.id === '9.9') return `<li>${label} (95/100)</li>`
        if (sub.id === '9.5') return `<li>${label} (25/30)</li>`
        if (sub.id === '9.1') return `<li class="finished">${label} (50/50)</li>`
        return `<li>${label} (0/${sub.targetCount})</li>`
      }).join('')}</ul></div>`
    } else if (ch.index === 33) {
      detail = atlasPoints >= 150 ? '1/1' : '0/1'
      const subLabel = isEn ? ch.subItems[0].textEn : ch.subItems[0].textCn
      subHtml = `<div class="items"><ul><li class="${atlasPoints >= 150 ? 'finished' : ''}">${subLabel} (${atlasPoints}/150)</li></ul></div>`
    } else if (ch.subItems.length > 0) {
      subHtml = `<div class="items"><ul>${ch.subItems.map((sub) => {
        const label = isEn ? sub.textEn : sub.textCn
        return `<li class="${finished ? 'finished' : ''}">${label}</li>`
      }).join('')}</ul></div>`
    }

    return `
      <div class="achievement ${finished ? 'finished' : ''}">
        <h2>${title} <span class="completion-detail">${detail}</span></h2>
        ${subHtml}
      </div>`
  }).join('\n')

  return `<!doctype html><html><body>${seasonOptions}<div class="achievement-list">${blocks}</div></body></html>`
}

test('challengeProfileParser: 国服中文与国际服英文解析、#33 异界点数提取、赛季选择与 Cloudflare/未登录识别', () => {
  // 1. 国服 HTML 解析
  const cnHtml = buildMockChallengesHtml({ lang: 'cn', seasonSelected: '巫会', atlasPoints: 132 })
  const cnParsed = parseChallengeProfileHtml(cnHtml, CATALOG)
  assert.equal(cnParsed.ok, true)
  assert.equal(cnParsed.matchedCount, 40)
  assert.equal(cnParsed.completedCount, 7)
  assert.equal(cnParsed.atlasPoints, 132)
  assert.equal(cnParsed.synced.subItems['9.9'].current, 95)
  assert.equal(cnParsed.synced.subItems['9.9'].target, 100)
  assert.equal(cnParsed.synced.subItems['9.5'].current, 25)
  assert.equal(cnParsed.synced.subItems['9.5'].target, 30)
  assert.equal(cnParsed.synced.subItems['9.1'].completed, true)
  assert.equal(cnParsed.synced.subItems['33.1'].current, 132)

  // 2. 国际服英文 HTML 解析 + 自动识别需要从 Ruthless 切换到常规 Covens
  const enRuthlessHtml = buildMockChallengesHtml({ lang: 'en', seasonSelected: 'Ruthless Covens', atlasPoints: 145 })
  const enParsed = parseChallengeProfileHtml(enRuthlessHtml, CATALOG)
  assert.equal(enParsed.ok, true)
  assert.equal(enParsed.matchedCount, 40)
  assert.equal(enParsed.atlasPoints, 145)
  const decision = selectTargetSeasonOption(enParsed.seasons, {
    serverId: 'international',
    seasonCn: '巫会',
    seasonEn: 'Covens'
  })
  assert.equal(decision.matched?.value, 'Covens')
  assert.equal(decision.needsSwitch, true)

  // 3. /my-account 提取规范 challenges URL
  const myAccountHtml = `<html><body><a href="/account/view-profile/ExileTester-1234">Profile</a><a href="/account/view-profile/ExileTester-1234/challenges">Challenges</a></body></html>`
  assert.equal(
    extractProfileChallengesUrl(myAccountHtml, 'https://poe.game.qq.com'),
    'https://poe.game.qq.com/account/view-profile/ExileTester-1234/challenges'
  )

  // 4. Cloudflare 与未登录拦截识别
  assert.equal(
    isCloudflareChallengeResponse({ status: 403, headers: new Headers({ 'cf-mitigated': 'challenge' }), html: '' }),
    true
  )
  assert.equal(
    isCloudflareChallengeResponse({ status: 200, html: '<title>Just a moment...</title><script>window._cf_chl_opt={};</script>' }),
    true
  )
  assert.equal(parseChallengeProfileHtml('<title>Just a moment...</title>').code, 'CLOUDFLARE_CHALLENGE')
  assert.equal(isLoginRequiredHtml('<title>流放之路</title><a href="/login?redir=/my-account">需要登录</a>'), true)
  assert.equal(parseChallengeProfileHtml('<title>Log In - Path of Exile</title>').code, 'NOT_LOGGED_IN')
})

function buildOfficialIncompleteStyleHtml({ completedIndices = [], atlasPoints = 136, lang = 'cn' } = {}) {
  const isEn = lang === 'en'
  const doneSet = new Set(completedIndices)

  const blocks = CATALOG.challenges.map((ch) => {
    const title = isEn ? ch.titleEn : ch.titleCn
    const done = doneSet.has(ch.index)
    const cls = done ? 'achievement' : 'achievement incomplete'

    // 真实官网中 #6 五脏俱全、#16 石不可缺无 .completion-detail 也无 .items 列表，仅靠是否带 incomplete 区分完成态
    if (ch.index === 6 || ch.index === 16) {
      return `
        <div class="${cls}">
          <h2>${title}</h2>
          <div class="detail">${isEn ? ch.descEn : ch.descCn}</div>
        </div>`
    }

    // 真实官网中 #33 异界圆满无 .items ul li，仅在大项显示 .completion-detail (如 136/150)
    if (ch.index === 33) {
      const curr = done ? 150 : atlasPoints
      return `
        <div class="${cls}">
          <h2>${title} <span class="completion-detail">${curr}/150</span></h2>
          <div class="detail">${isEn ? ch.descEn : ch.descCn}</div>
        </div>`
    }

    const detail = `${done ? ch.requiredCount : 0}/${ch.requiredCount}`
    let subHtml = ''
    if (ch.subItems.length > 0) {
      subHtml = `<div class="items"><ul>${ch.subItems.map((sub) => {
        const label = isEn ? sub.textEn : sub.textCn
        return `<li class="${done ? 'finished' : ''}">${label}</li>`
      }).join('')}</ul></div>`
    }

    return `
      <div class="${cls}">
        <h2>${title} <span class="completion-detail">${detail}</span></h2>
        ${subHtml}
      </div>`
  }).join('\n')

  return `<!doctype html><html><body>
    <select name="season"><option value="巫会" selected>巫会</option></select>
    <div class="achievement-list">${blocks}</div>
  </body></html>`
}

test('实机回归: 真实官网 incomplete 模式 16/40 (#6/#16无detail完成态) 与 #33 136/150 无子项列表对齐', () => {
  // 16 项已完成（含 #6 五脏俱全、#16 石不可缺、#10、#11 及另外 12 项），#33 进度为 136/150
  const done16 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 15, 16, 17, 19, 20, 22, 25]
  const html16 = buildOfficialIncompleteStyleHtml({ completedIndices: done16, atlasPoints: 136 })
  const parsed = parseChallengeProfileHtml(html16, CATALOG)

  assert.equal(parsed.ok, true)
  assert.equal(parsed.matchedCount, 40)
  assert.equal(parsed.completedCount, 16, '16/40 实机场景必须识别为 16 项完成（不能丢失 #6/#16）')
  assert.equal(parsed.atlasPoints, 136)
  assert.deepEqual(parsed.synced.challenges['6'], { completed: true, current: 1, target: 1 })
  assert.deepEqual(parsed.synced.challenges['16'], { completed: true, current: 1, target: 1 })
  assert.deepEqual(parsed.synced.challenges['33'], { completed: false, current: 136, target: 150 })
  assert.deepEqual(parsed.synced.subItems['33.1'], { completed: false, current: 136, target: 150 })

  const plan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: parsed.synced },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })

  assert.equal(plan.summary.completedChallenges, 16)
  assert.equal(plan.summary.remainingChallenges, 24)
  assert.equal(plan.summary.resolvedAtlasBudget, 136)
  assert.equal(plan.summary.budgetSource, 'synced_challenge_33')

  const ch6 = plan.challenges.find((c) => c.index === 6)
  const ch16 = plan.challenges.find((c) => c.index === 16)
  const ch33 = plan.challenges.find((c) => c.index === 33)
  assert.equal(ch6.completed, true)
  assert.equal(ch6.current, 1)
  assert.equal(ch6.target, 1)
  assert.equal(ch16.completed, true)
  assert.equal(ch16.current, 1)
  assert.equal(ch16.target, 1)

  // #6 与 #16 已完成，绝不能出现在未完成速通清单或任何跟跑波次中
  assert.equal(plan.quickSteps.some((s) => s.challengeIndex === 6 || s.challengeIndex === 16), false)
  assert.equal(
    plan.waves.some((w) => w.targets.some((t) => t.challengeIndex === 6 || t.challengeIndex === 16)),
    false
  )

  // #33 大项、单子项与异界点数收尾波次全部统一消费 136/150（差 14，约 7 图而非 75 图）
  assert.equal(ch33.completed, false)
  assert.equal(ch33.current, 136)
  assert.equal(ch33.target, 150)
  assert.equal(ch33.remaining, 14)
  assert.equal(ch33.subItems.length, 1)
  assert.equal(ch33.subItems[0].id, '33.1')
  assert.equal(ch33.subItems[0].current, 136)
  assert.equal(ch33.subItems[0].target, 150)
  assert.equal(ch33.subItems[0].remaining, 14)
  assert.equal(ch33.subItems[0].completed, false)

  // #33 136/150 在 16/40 场景下（守卫/起源者/传奇/梦魇/巅峰均在途）由各重叠波次吸收，不再生成重复算图的 wave_cleanup_atlas_33
  assert.equal(plan.waves.some((w) => w.id === 'wave_cleanup_atlas_33'), false, '16/40 重叠波次均在途时应吸收移除独立 #33 兜底卡')
  const guardianWave16 = plan.waves.find((w) => w.id === 'wave_guardian_maven')
  const originatorWave16 = plan.waves.find((w) => w.id === 'wave_originator_mirage')
  const pinnacleWave16 = plan.waves.find((w) => w.id === 'wave_pinnacle_finale')
  assert.deepEqual(guardianWave16?.atlasOverlap?.mavenGroupIds, ['formed', 'twisted', 'elderslayers', 'forgotten'])
  assert.deepEqual(originatorWave16?.atlasOverlap?.mavenGroupIds, ['remembered'])
  assert.deepEqual(pinnacleWave16?.atlasOverlap?.mavenGroupIds, ['feared'])
  const target33InGuardian = guardianWave16?.targets.find((t) => t.challengeIndex === 33)
  assert.ok(target33InGuardian)
  assert.equal(target33InGuardian.current, 136)
  assert.equal(target33InGuardian.target, 150)
  assert.equal(target33InGuardian.remaining, 14)
  assert.equal(target33InGuardian.subItems[0].current, 136)
  assert.equal(target33InGuardian.subItems[0].target, 150)
  assert.equal(target33InGuardian.subItems[0].remaining, 14)

  // 兼容旧版持久化同步数据（仅 synced.challenges['33'] = 136/150 而无 synced.subItems['33.1']），在 39/40 仅剩 #33 时仍按 136/150 差 14 估 7 图
  const doneExcept33Legacy = {}
  for (const ch of CATALOG.challenges) {
    doneExcept33Legacy[String(ch.index)] = ch.index === 33
      ? { completed: false, current: 136, target: 150 }
      : { completed: true, current: ch.requiredCount || 1, target: ch.requiredCount || 1 }
  }
  const legacySyncedOnly = {
    challenges: doneExcept33Legacy,
    subItems: {},
    atlasPoints: 136
  }
  const legacyPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: legacySyncedOnly },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  const legacyCh33 = legacyPlan.challenges.find((c) => c.index === 33)
  assert.equal(legacyCh33.current, 136)
  assert.equal(legacyCh33.target, 150)
  assert.equal(legacyCh33.subItems[0].current, 136)
  assert.equal(legacyCh33.subItems[0].remaining, 14)
  const legacyCleanup33 = legacyPlan.waves.find((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(legacyCleanup33, '39/40 仅剩 #33 时仍应生成 wave_cleanup_atlas_33')
  assert.equal(legacyCleanup33.estimatedMaps, 7, '剩余 14 点无日志时应估算约 7 图而非 75 图')

  // 手动取消已同步完成的 #6/#16（手动覆盖优先）与重置后恢复同步态
  const unchecked = mergeChallengeProgress(CATALOG, {
    synced: parsed.synced,
    manualOverrides: {
      challenges: { '6': false, '16': false, '33': true }
    }
  })
  assert.equal(unchecked.completedChallenges, 15)
  assert.equal(unchecked.challenges.find((c) => c.index === 6).completed, false)
  assert.equal(unchecked.challenges.find((c) => c.index === 6).current, 0)
  assert.equal(unchecked.challenges.find((c) => c.index === 16).completed, false)
  assert.equal(unchecked.challenges.find((c) => c.index === 33).completed, true)
  assert.equal(unchecked.challenges.find((c) => c.index === 33).current, 150)
  assert.equal(unchecked.challenges.find((c) => c.index === 33).subItems[0].completed, true)
  assert.equal(unchecked.challenges.find((c) => c.index === 33).subItems[0].current, 150)

  const restored = mergeChallengeProgress(CATALOG, {
    synced: parsed.synced,
    manualOverrides: { challenges: {}, subItems: {} }
  })
  assert.equal(restored.completedChallenges, 16)
  assert.equal(restored.challenges.find((c) => c.index === 6).completed, true)
  assert.equal(restored.challenges.find((c) => c.index === 16).completed, true)
  assert.equal(restored.challenges.find((c) => c.index === 33).current, 136)

  // 边界: 40/40 全完成（页面无 incomplete 也无 finished class）与 0/40 全未完成（均带 incomplete）
  const html40 = buildOfficialIncompleteStyleHtml({
    completedIndices: CATALOG.challenges.map((c) => c.index),
    atlasPoints: 150
  })
  const parsed40 = parseChallengeProfileHtml(html40, CATALOG)
  assert.equal(parsed40.completedCount, 40)
  assert.equal(parsed40.atlasPoints, 150)
  assert.equal(parsed40.synced.challenges['6'].completed, true)
  assert.equal(parsed40.synced.challenges['16'].completed, true)
  assert.equal(parsed40.synced.subItems['33.1'].completed, true)
  assert.equal(parsed40.synced.subItems['33.1'].current, 150)

  const html0 = buildOfficialIncompleteStyleHtml({ completedIndices: [], atlasPoints: 0 })
  const parsed0 = parseChallengeProfileHtml(html0, CATALOG)
  assert.equal(parsed0.completedCount, 0)
  assert.equal(parsed0.synced.challenges['6'].completed, false)
  assert.equal(parsed0.synced.challenges['16'].completed, false)
})

function createMockResponse(status, text, headersObj = {}) {
  const headers = new Headers(headersObj)
  return {
    status,
    ok: status >= 200 && status < 300,
    headers,
    async text() {
      return text
    }
  }
}

function createFakeBrowserWindowClass(behaviorFn) {
  return class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.opts = opts
      this.destroyed = false
      this.closed = false
      this.currentUrl = ''
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.executeJavaScript = async () => behaviorFn(this)
    }
    removeMenu() {}
    setTitle() {}
    isDestroyed() {
      return this.destroyed
    }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.closed = true
      this.emit('closed')
    }
    async loadURL(url) {
      this.currentUrl = url
      setTimeout(() => {
        if (!this.destroyed) this.webContents.emit('did-finish-load')
      }, 10)
    }
  }
}

test('ChallengeSyncService: 国服直拉(含赛季切换)、未登录拦截、国际服不覆写UA与 Cloudflare 弹窗过盾/取消/超时状态机', async () => {
  const cnRuthlessHtml = buildMockChallengesHtml({ lang: 'cn', seasonSelected: '巫会(无情)', atlasPoints: 90 })
  const cnNormalHtml = buildMockChallengesHtml({ lang: 'cn', seasonSelected: '巫会', atlasPoints: 138 })
  const enNormalHtml = buildMockChallengesHtml({ lang: 'en', seasonSelected: 'Covens', atlasPoints: 144 })

  // 1. 未登录返回 NOT_LOGGED_IN
  const notLoggedService = new ChallengeSyncService({
    defaultSession: {
      async fetch() {
        return createMockResponse(401, 'Unauthorized')
      }
    },
    catalog: CATALOG
  })
  const unauthRes = await notLoggedService.syncChallenges({ serverMode: 'cn' })
  assert.equal(unauthRes.ok, false)
  assert.equal(unauthRes.code, 'NOT_LOGGED_IN')

  // 2. 国服纯后台 session.fetch 自动切换非无情赛季并解析返回
  const cnCalls = []
  const cnService = new ChallengeSyncService({
    sessionApi: {
      fromPartition(partition) {
        assert.equal(partition, 'persist:poe-cn-auth')
        return {
          async fetch(url) {
            cnCalls.push(url)
            if (url.endsWith('/api/profile')) {
              return createMockResponse(200, JSON.stringify({ name: 'TestExile' }))
            }
            if (url.endsWith('/my-account')) {
              return createMockResponse(200, '<a href="/account/view-profile/TestExile-8888/challenges">挑战</a>')
            }
            if (url.includes('season=')) {
              return createMockResponse(200, cnNormalHtml)
            }
            return createMockResponse(200, cnRuthlessHtml)
          }
        }
      }
    },
    catalog: CATALOG
  })
  const cnRes = await cnService.syncChallenges({ serverMode: 'cn' })
  assert.equal(cnRes.ok, true)
  assert.equal(cnRes.source, 'background_fetch')
  assert.equal(cnRes.accountName, 'TestExile')
  assert.equal(cnRes.atlasPoints, 138)
  assert.ok(cnCalls.some((u) => u.includes('season=%E5%B7%AB%E4%BC%9A')), '应自动请求常规巫会赛季')

  // 3. 国际服不覆写 User-Agent；后台遇 Cloudflare 403 且 interactive=false 返回 CLOUDFLARE_CHALLENGE
  const intlHeadersSeen = []
  const makeIntlSession = () => ({
    async fetch(url, init) {
      intlHeadersSeen.push(init?.headers || {})
      if (url.endsWith('/api/profile')) {
        return createMockResponse(200, JSON.stringify({ name: 'IntlExile' }))
      }
      if (url.endsWith('/my-account')) {
        return createMockResponse(200, '<a href="/account/view-profile/IntlExile-1234/challenges">Challenges</a>')
      }
      return createMockResponse(403, '<title>Just a moment...</title>', { 'cf-mitigated': 'challenge' })
    }
  })

  const intlBgOnly = new ChallengeSyncService({
    sessionApi: {
      fromPartition(partition) {
        assert.equal(partition, 'persist:poe-international-auth')
        return makeIntlSession()
      }
    },
    catalog: CATALOG
  })
  const cfRes = await intlBgOnly.syncChallenges({ serverMode: 'international', interactive: false })
  assert.equal(cfRes.ok, false)
  assert.equal(cfRes.code, 'CLOUDFLARE_CHALLENGE')
  for (const h of intlHeadersSeen) {
    assert.equal(h['User-Agent'], undefined, '国际服 session.fetch 绝不能覆写 Chromium User-Agent')
  }

  // 4. 国际服 interactive=true 弹可见窗口，先遇到 Cloudflare 盾，用户过盾后渲染出 .achievement 自动提取并关窗
  let pollCount = 0
  let createdWin = null
  const InteractiveWin = createFakeBrowserWindowClass((win) => {
    createdWin = win
    pollCount += 1
    if (pollCount === 1) {
      return { url: win.currentUrl, count: 0, html: '<title>Just a moment...</title>' }
    }
    return { url: win.currentUrl, count: 40, html: enNormalHtml }
  })
  const intlInteractive = new ChallengeSyncService({
    sessionApi: { fromPartition: () => makeIntlSession() },
    BrowserWindow: InteractiveWin,
    catalog: CATALOG,
    pollIntervalMs: 15,
    interactiveTimeoutMs: 2000
  })
  const interRes = await intlInteractive.syncChallenges({ serverMode: 'international', interactive: true })
  assert.equal(interRes.ok, true)
  assert.equal(interRes.source, 'interactive_window')
  assert.equal(interRes.atlasPoints, 144)
  assert.equal(createdWin?.closed, true, '提取完成后应自动关闭验证窗口')
  assert.equal(createdWin?.opts?.show, true, '验证窗口必须对用户可见')

  // 5. 用户手动关闭验证窗口返回 CANCELLED
  const CancelWin = createFakeBrowserWindowClass((win) => {
    setTimeout(() => win.close(), 15)
    return { url: win.currentUrl, count: 0, html: '<title>Just a moment...</title>' }
  })
  const intlCancel = new ChallengeSyncService({
    sessionApi: { fromPartition: () => makeIntlSession() },
    BrowserWindow: CancelWin,
    catalog: CATALOG,
    pollIntervalMs: 20,
    interactiveTimeoutMs: 2000
  })
  const cancelRes = await intlCancel.syncChallenges({ serverMode: 'international', interactive: true })
  assert.equal(cancelRes.ok, false)
  assert.equal(cancelRes.code, 'CANCELLED')

  // 6. 验证超时返回 TIMEOUT 并关闭窗口
  let timeoutWin = null
  const TimeoutWin = createFakeBrowserWindowClass((win) => {
    timeoutWin = win
    return { url: win.currentUrl, count: 0, html: '<title>Just a moment...</title>' }
  })
  const intlTimeout = new ChallengeSyncService({
    sessionApi: { fromPartition: () => makeIntlSession() },
    BrowserWindow: TimeoutWin,
    catalog: CATALOG,
    pollIntervalMs: 15,
    interactiveTimeoutMs: 60
  })
  const timeoutRes = await intlTimeout.syncChallenges({ serverMode: 'international', interactive: true })
  assert.equal(timeoutRes.ok, false)
  assert.equal(timeoutRes.code, 'TIMEOUT')
  assert.equal(timeoutWin?.closed, true)

  // 7. 国际服 /api/profile 吃 CF 403 -> 交互窗打开 /my-account -> 过盾后 302 落到 /account/view-profile/<slug> 概览页 -> 自动跳 /challenges?season=Covens 并成功采集
  const makeProfileCf403Session = () => ({
    async fetch() {
      return createMockResponse(403, '<title>Just a moment...</title>', { 'cf-mitigated': 'challenge' })
    }
  })
  const profileLoadedUrls = []
  let profileWin = null
  let profilePollStep = 0
  const ProfileRedirectWin = createFakeBrowserWindowClass((win) => {
    profileWin = win
    profilePollStep += 1
    if (profilePollStep === 1) {
      // 模拟过盾后重定向到了个人概览页（无 .achievement-list 且未直接提供 /challenges 链接）
      win.currentUrl = 'https://www.pathofexile.com/account/view-profile/IntlExile-1234'
      return {
        url: win.currentUrl,
        count: 0,
        html: '<html><head><title>View Profile - Path of Exile</title></head><body><h1>IntlExile-1234</h1></body></html>'
      }
    }
    if (win.currentUrl.includes('/challenges')) {
      return { url: win.currentUrl, count: 40, html: enNormalHtml }
    }
    return { url: win.currentUrl, count: 0, html: '<html><body>Loading...</body></html>' }
  })
  const origLoadUrl = ProfileRedirectWin.prototype.loadURL
  ProfileRedirectWin.prototype.loadURL = async function trackedLoad(url) {
    profileLoadedUrls.push(url)
    return origLoadUrl.call(this, url)
  }

  const intlProfileRedirect = new ChallengeSyncService({
    sessionApi: { fromPartition: () => makeProfileCf403Session() },
    BrowserWindow: ProfileRedirectWin,
    catalog: CATALOG,
    pollIntervalMs: 15,
    interactiveTimeoutMs: 2000
  })
  const profileRedirectRes = await intlProfileRedirect.syncChallenges({ serverMode: 'international', interactive: true })
  assert.equal(profileRedirectRes.ok, true)
  assert.equal(profileRedirectRes.source, 'interactive_window')
  assert.equal(profileRedirectRes.atlasPoints, 144)
  assert.equal(profileWin?.closed, true)
  assert.ok(
    profileLoadedUrls.some((u) => u === 'https://www.pathofexile.com/account/view-profile/IntlExile-1234/challenges?season=Covens'),
    `应由概览页自动拼接挑战页与当前赛季并跳转，实际加载: ${profileLoadedUrls.join(', ')}`
  )

  // 8. 国际服交互窗过盾后 302 落到 /login?redir=%2Fmy-account -> 立即返回 NOT_LOGGED_IN 并关窗（绝不傻等超时）
  let loginWin = null
  const LoginRedirectWin = createFakeBrowserWindowClass((win) => {
    loginWin = win
    win.currentUrl = 'https://www.pathofexile.com/login?redir=%2Fmy-account'
    return {
      url: win.currentUrl,
      count: 0,
      html: '<html><head><title>Log In - Path of Exile</title></head><body><form action="/login"></form></body></html>'
    }
  })
  const intlLoginRedirect = new ChallengeSyncService({
    sessionApi: { fromPartition: () => makeProfileCf403Session() },
    BrowserWindow: LoginRedirectWin,
    catalog: CATALOG,
    pollIntervalMs: 15,
    interactiveTimeoutMs: 2000
  })
  const loginRedirectRes = await intlLoginRedirect.syncChallenges({ serverMode: 'international', interactive: true })
  assert.equal(loginRedirectRes.ok, false)
  assert.equal(loginRedirectRes.code, 'NOT_LOGGED_IN')
  assert.equal(loginWin?.closed, true)
})

test('IPC / preload.cjs / src/api/electron.js 通道对齐与零敏感凭证日志审计', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/preload.cjs'), 'utf8')
  const electronApiSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/api/electron.js'), 'utf8')
  const ipcChallengesSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/ipc/challenges.js'), 'utf8')
  const syncServiceSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/challenges/syncService.js'), 'utf8')

  assert.match(preloadSrc, /challenges:\s*\{\s*sync:\s*\(options\)\s*=>\s*ipcRenderer\.invoke\('challenges:sync',\s*options\)/)
  assert.match(electronApiSrc, /challenges:\s*\{[\s\S]*?window\.electronAPI\.challenges\?\.sync/)
  assert.match(ipcChallengesSrc, /ipcMain\.handle\('challenges:sync'/)

  // 严禁在同步服务与 IPC 中打印或直接读取 Cookie / POESESSID / cf_clearance
  for (const src of [syncServiceSrc, ipcChallengesSrc]) {
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.doesNotMatch(codeOnly, /console\.(log|info|warn|error|debug)/, '同步模块不得随意 console 打印敏感信息')
    assert.doesNotMatch(codeOnly, /POESESSID|cf_clearance|document\.cookie|cookies\.get/i, '同步模块代码不得直接读取或打印凭证 Cookie')
  }
})

test('Item 671 回归：#12.2 传奇箱必点 40754+4908 且抬升 T16、#40.5 必点 13833 与 3.30 规则库 7 处纠偏核验', () => {
  // 1. 0/40 (150点) 与 16/40 (132点) 场景下含 12.2 波次必点 40754 & 4908 且 minTier === 16
  const done16 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 15, 16, 17, 19, 20, 22, 25]
  const synced16 = {
    challenges: Object.fromEntries(done16.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: {
      '9.9': { completed: false, current: 95, target: 100 },
      '9.5': { completed: false, current: 25, target: 30 },
      '33.1': { completed: false, current: 132, target: 150 }
    }
  }

  for (const { label, progressState, expectedBudget } of [
    { label: '0/40@150', progressState: {}, expectedBudget: 150 },
    { label: '16/40@132', progressState: { synced: synced16 }, expectedBudget: 132 }
  ]) {
    const plan = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState,
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_THREAD_PRICES,
      lang: 'zh'
    })
    assert.equal(plan.summary.resolvedAtlasBudget, expectedBudget)

    const wave12_2 = plan.waves.find((w) =>
      w.targets.some((t) => t.challengeIndex === 12 && t.subItems.some((s) => s.id === '12.2'))
    )
    assert.ok(wave12_2, `${label}: 应存在包含 #12.2 的波次`)
    assert.equal(wave12_2.mapSetup.minTier, 16, `${label}: 含 #12.2 的波次必须抬升至 T16`)
    assert.ok(wave12_2.atlasPlan.usedPoints <= expectedBudget)
    assert.equal(isConnectedToStart(ATLAS_GRAPH, wave12_2.atlasPlan.allocatedNodeIds), true)
    assertNoInfluenceConflict(wave12_2.atlasPlan.allocatedNodeIds, `${label}:wave12_2`)
    assert.ok(wave12_2.atlasPlan.allocatedNodeIds.includes('40754'), `${label}: 必须点出 40754 探索者圣物匣`)
    assert.ok(wave12_2.atlasPlan.allocatedNodeIds.includes('4908'), `${label}: 必须点出 4908 异域宝库`)
    const decoded12 = decodeAtlasTreeUrl(wave12_2.atlasPlan.officialUrl, ATLAS_GRAPH)
    assert.equal(decoded12.ok, true)
    assert.equal(decoded12.isConnected, true)

    const waves40_5 = plan.waves.filter((w) =>
      w.targets.some((t) => t.challengeIndex === 40 && t.subItems.some((s) => s.id === '40.5'))
    )
    assert.ok(waves40_5.length >= 1, `${label}: 应存在包含 #40.5 的波次`)
    for (const w405 of waves40_5) {
      assert.ok(w405.atlasPlan.usedPoints <= expectedBudget)
      assert.equal(isConnectedToStart(ATLAS_GRAPH, w405.atlasPlan.allocatedNodeIds), true)
      assertNoInfluenceConflict(w405.atlasPlan.allocatedNodeIds, `${label}:${w405.id}`)
      assert.ok(w405.atlasPlan.allocatedNodeIds.includes('13833'), `${label} ${w405.id}: 含 #40.5 的波次必须点出 13833 无序`)
    }
  }

  // 2. 39/40 仅剩 #40.5 时终局收尾波次也必须点出 13833
  const only40Done = {}
  for (const ch of CATALOG.challenges) {
    if (ch.index === 40) continue
    only40Done[String(ch.index)] = { completed: true, current: ch.requiredCount, target: ch.requiredCount }
  }
  const planOnly40 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: { challenges: only40Done, subItems: {} } },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150
  })
  const finaleWave = planOnly40.waves.find((w) => w.id === 'wave_endgame_thread_finish')
  assert.ok(finaleWave, '仅剩 #40 时应生成终局冲刺波次')
  assert.ok(finaleWave.atlasPlan.allocatedNodeIds.includes('13833'), '终局冲刺波次含 #40.5 必须点出 13833 无序')

  // 3. 规则库关键纠偏内容静态断言
  const getRule = (idx) => RULES.rules.find((r) => r.index === idx)
  const getSub = (idx, subId) => getRule(idx)?.subRules?.find((s) => s.subId === subId)

  // #5 8 位次神均含对应异界地图官方中文名
  const expectedMaps5 = ['围城', '寒顶之巅', '疫源林谷', '无边原野', '晨曦墓地', '海滨台地', '荒漠绿洲', '掘地之牢']
  expectedMaps5.forEach((mapName, idx) => {
    const sub = getSub(5, `5.${idx + 1}`)
    assert.ok(sub?.tipCn.includes(mapName), `#5.${idx + 1} 应包含异界补漏图「${mapName}」`)
  })
  assert.doesNotMatch(getRule(5).tipCn, /回剧情 10 秒速杀/)

  // #11 不再提及已下线的奇拉克任务
  assert.doesNotMatch(getRule(11).tipCn, /基拉克任务|奇拉克任务/)
  assert.doesNotMatch(getRule(11).tipEn, /Kirac missions/i)
  assert.match(getRule(11).tipCn, /奇拉克商店/)

  // #12.2 绑定 40754+4908、minTier 16 且含欧霸逃课与 T16 刷图说明
  const sub122 = getSub(12, '12.2')
  assert.deepEqual(sub122.atlasBinding.extraNodeIds, ['40754', '4908'])
  assert.equal(sub122.mapFilter.minTier, 16)
  assert.match(sub122.tipCn, /欧霸的咒怨宝库/)
  assert.match(sub122.tipCn, /探索者圣物匣/)

  // #25.4 推荐 T3 异界图鉴 1 趟双瓦 5 图
  assert.match(getSub(25, '25.4').tipCn, /异界图鉴/)
  assert.match(getSub(25, '25.4').tipCn, /1 趟/)

  // #27.10 不再误绑 40846 魂井之仆，改为深渊×佣兵/佣兵凭证
  const sub2710 = getSub(27, '27.10')
  assert.equal(sub2710.atlasBinding.extraNodeIds.includes('40846'), false)
  assert.equal(getSub(9, '9.10').atlasBinding.extraNodeIds.includes('40846'), false)
  assert.equal(getSub(36, '36.10').atlasBinding.extraNodeIds.includes('40846'), false)
  assert.doesNotMatch(getRule(27).tipCn, /40846|魂井之仆/)
  assert.match(sub2710.tipCn, /佣兵凭证（魂井牧师）/)

  // #28.1 明确贪婪战书不出试炼使者，且不写死 T1
  const sub281 = getSub(28, '28.1')
  assert.match(sub281.tipCn, /贪婪战书不出首领/)
  assert.match(sub281.tipCn, /38764/)
  assert.doesNotMatch(sub281.tipCn, /T1/)

  // #33 / #36 / #38 / #40 润色与纠偏
  assert.match(getRule(33).tipCn, /\/atlaspassives/)
  assert.match(getRule(33).tipCn, /100.*10.*5.*17.*18/)
  assert.match(getRule(36).tipCn, /跳过不打/)
  assert.match(getRule(38).tipCn, /诅咒宝宝/)
  assert.match(getSub(40, '40.1').tipCn, /进步预兆/)
  assert.equal(getSub(40, '40.2').ratePerMap, 8)
  assert.match(getSub(40, '40.2').tipCn, /女神之礼/)
  assert.match(getSub(40, '40.2').tipCn, /8 次泉/)
  assert.match(getSub(40, '40.4').tipCn, /跳过不打/)
  assert.deepEqual(getSub(40, '40.5').atlasBinding.extraNodeIds, ['13833'])
  assert.match(getSub(40, '40.5').tipCn, /65239/)
})

test('Item 675 回归：区分刷图 vs 特定地图/首领(#33/#37单刷无天赋盘) + 序列感知最小洗点与势力连续性校验', () => {
  const done17 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 14, 15, 16, 17, 19, 20, 22, 25]
  const synced17_138 = {
    challenges: Object.fromEntries(done17.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: { '33.1': { completed: false, current: 138, target: 150 } },
    atlasPoints: 138
  }
  const atlasMavenOnly = {
    hasData: true,
    totalPoints: 138,
    categories: {
      atlasObjectives: { current: 100, max: 100 },
      uniqueMaps: { current: 10, max: 10 },
      nightmareMaps: { current: 5, max: 5 },
      mavenInvitations: { current: 5, max: 17 },
      eldritchBosses: { current: 18, max: 18 }
    },
    completedMavenGroups: {}
  }

  // 1. 0/40 @150 与 17/40 @138（实机仅缺贤主 5/17）
  const plan0 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {},
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })
  const plan17 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: synced17_138 },
    atlasProgress: atlasMavenOnly,
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    lang: 'zh'
  })

  // 17/40 仅差 12 点贤主之邀时，全部 6 组已被守卫/起源者/巅峰波次重叠吸收，不再生成重复算图的独立 wave_cleanup_atlas_33
  assert.equal(plan17.waves.some((w) => w.id === 'wave_cleanup_atlas_33'), false, '17/40 全被重叠波次吸收时应完全移除 wave_cleanup_atlas_33')
  assert.deepEqual(
    plan17.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.mavenGroupIds,
    ['formed', 'twisted', 'elderslayers', 'forgotten']
  )
  assert.deepEqual(
    plan17.waves.find((w) => w.id === 'wave_originator_mirage')?.atlasOverlap?.mavenGroupIds,
    ['remembered']
  )
  assert.deepEqual(
    plan17.waves.find((w) => w.id === 'wave_pinnacle_finale')?.atlasOverlap?.mavenGroupIds,
    ['feared']
  )

  for (const [label, plan] of [['0/40@150', plan0], ['17/40@138', plan17]]) {
    const nm = plan.waves.find((w) => w.id === 'wave_nightmare_t17')
    assert.ok(nm, `${label} 应包含 #37 梦魇巢穴`)
    assert.equal(nm.waveKind, 'targeted', `${label} 单刷 #37（无 #40.5）应归为 targeted`)
    assert.equal(nm.atlasPlan, null, `${label} 单刷 #37 不应强行推荐异界天赋盘`)

    const bossUnique = plan.waves.find((w) => w.id === 'wave_unique_and_league_bosses')
    const pinnacle = plan.waves.find((w) => w.id === 'wave_pinnacle_finale')
    assert.equal(bossUnique?.waveKind, 'targeted')
    assert.equal(bossUnique?.atlasPlan, null)
    assert.equal(pinnacle?.waveKind, 'targeted')
    assert.equal(pinnacle?.atlasPlan, null)

    const mappingWaves = plan.waves.filter((w) => w.waveKind === 'mapping')
    const targetedWaves = plan.waves.filter((w) => w.waveKind === 'targeted')
    assert.equal(plan.summary.mappingWaveCount, mappingWaves.length)
    assert.equal(plan.summary.targetedWaveCount, targetedWaves.length)

    // 校验所有刷图波次的洗点口径、连通性、预算、互斥与蓝王连续性（不被贤主插队）
    let sumRespec = 0
    let prevIds = null
    const infSeq = []
    for (let i = 0; i < mappingWaves.length; i += 1) {
      const w = mappingWaves[i]
      assert.ok(w.atlasPlan, `${label} ${w.id} 刷图波次必须包含 atlasPlan`)
      assert.equal(w.mappingOrder, i + 1)
      assert.ok(w.atlasPlan.usedPoints <= plan.summary.resolvedAtlasBudget)
      assert.equal(isConnectedToStart(ATLAS_GRAPH, w.atlasPlan.allocatedNodeIds), true)
      assertNoInfluenceConflict(w.atlasPlan.allocatedNodeIds, `${label}:${w.id}`)
      // 共享 Windows CI runner 并发满载存在调度抖动，CI 环境下放宽至 300ms
      const maxWaveSolveMs = process.env.CI ? 300 : 80
      assert.ok(w.atlasPlan.solveMs < maxWaveSolveMs, `${label} ${w.id} 单波求解耗时过长: ${w.atlasPlan.solveMs}ms`)
      const inf = w.mapSetup?.influenceId || 'any'
      if (inf !== 'any') infSeq.push(inf)
      if (i === 0) {
        assert.equal(w.respecFromPrev, null)
        assert.equal(w.reusedFromPrev, null)
      } else {
        const currSet = new Set(w.atlasPlan.allocatedNodeIds)
        const expectedReused = prevIds.filter((id) => currSet.has(id)).length
        const expectedRespec = prevIds.length - expectedReused
        assert.equal(w.reusedFromPrev, expectedReused)
        assert.equal(w.respecFromPrev, expectedRespec)
        sumRespec += expectedRespec
      }
      prevIds = w.atlasPlan.allocatedNodeIds
    }
    assert.equal(plan.summary.totalRespecPoints, sumRespec)

    // 势力连续性校验：同势力只允许连续出现一段（如 eater... -> maven），绝不出现 eater -> maven -> eater 反复横跳
    let infTransitions = 0
    for (let i = 1; i < infSeq.length; i += 1) {
      if (infSeq[i] !== infSeq[i - 1]) infTransitions += 1
    }
    assert.ok(infTransitions <= 1, `${label} 刷图波次势力切换次数应 <= 1，实际序列: ${infSeq.join(' -> ')}`)
  }

  // 量化降幅校验：17/40 @138 基线 570 点，优化后必须 < 380 且降幅 >= 33%；0/40 @150 基线 581 点，优化后应 < 450
  assert.ok(
    plan17.summary.totalRespecPoints < 380,
    `17/40 @138 总洗点应 < 380（降幅 >=33%），实际 ${plan17.summary.totalRespecPoints}`
  )
  const dropPct17 = (570 - plan17.summary.totalRespecPoints) / 570
  assert.ok(dropPct17 >= 0.33, `17/40 @138 降幅应 >=33%，实际 ${(dropPct17 * 100).toFixed(1)}%`)
  assert.ok(
    plan0.summary.totalRespecPoints < 450,
    `0/40 @150 总洗点应 < 450，实际 ${plan0.summary.totalRespecPoints}`
  )

  // 2. 38/40 仅剩 #37 与 #40（且 #40.5 未完成，无前序丝线波次消耗）：#37 绑定 #40.5 时应保留 mapping 并点亮 13833
  const doneExcept37And40 = {}
  for (const ch of CATALOG.challenges) {
    if (ch.index === 37 || ch.index === 40) continue
    doneExcept37And40[String(ch.index)] = { completed: true, current: ch.requiredCount, target: ch.requiredCount }
  }
  const plan37With405 = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: { synced: { challenges: doneExcept37And40, subItems: {} } },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150
  })
  const nmWith405 = plan37With405.waves.find((w) => w.id === 'wave_nightmare_t17')
  assert.ok(nmWith405)
  assert.equal(nmWith405.waveKind, 'mapping')
  assert.ok(nmWith405.atlasPlan?.allocatedNodeIds.includes('13833'))

  // 3. 39/40 仅剩 #37 时，#37 单刷必为 targeted 且无天赋盘；仅剩 #16/#23/#28/#33/#34/#38/#39 亦全为 targeted 且无天赋盘
  for (const targetedIdx of [16, 23, 28, 33, 34, 37, 38, 39]) {
    const done39 = {}
    for (const ch of CATALOG.challenges) {
      if (ch.index === targetedIdx) continue
      done39[String(ch.index)] = { completed: true, current: ch.requiredCount, target: ch.requiredCount }
    }
    const soloPlan = buildChallengeGuidePlan({
      catalog: CATALOG,
      rules: RULES,
      progressState: { synced: { challenges: done39, subItems: {} } },
      atlasGraph: ATLAS_GRAPH,
      itemPrices: SAMPLE_THREAD_PRICES,
      atlasBudget: 138
    })
    assert.ok(soloPlan.waves.length >= 1, `仅剩 #${targetedIdx} 应有落位卡片`)
    for (const w of soloPlan.waves) {
      assert.equal(w.waveKind, 'targeted', `仅剩 #${targetedIdx} 时 ${w.id} 应为 targeted`)
      assert.equal(w.atlasPlan, null, `仅剩 #${targetedIdx} 时 ${w.id} 不应生成无意义异界天赋盘`)
    }
  }
})

test('波次主目标角色归属与 #32.1/#32.2/#29 跨波次残余收尾回归（截图复现 + 残余防吞 + 边界校验）', () => {
  const makeBaseDoneExcept = (openIndices) => {
    const openSet = new Set(openIndices)
    const map = {}
    for (const ch of CATALOG.challenges) {
      if (openSet.has(ch.index)) continue
      map[String(ch.index)] = { completed: true, current: ch.requiredCount, target: ch.requiredCount }
    }
    return map
  }

  // 1. 截图复现场景：#27(仅剩军团 27.6 + 背叛者 27.7) + #24(416/1000) + #40(40.4 26/150, 40.5 13/100) + #18(25/30) + #29(8/30) + #32(32.3已完成, 32.1 88/250差162)
  const doneSubs27ExceptLegionBetrayal = {
    '27.1': { completed: true, current: 1, target: 1 },
    '27.2': { completed: true, current: 1, target: 1 },
    '27.3': { completed: true, current: 1, target: 1 },
    '27.4': { completed: true, current: 1, target: 1 },
    '27.6': { completed: false, current: 0, target: 1 },
    '27.7': { completed: false, current: 0, target: 1 }
  }
  const screenshotPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([18, 24, 27, 29, 32, 40]),
          '18': { completed: false, current: 9, target: 10 },
          '24': { completed: false, current: 416, target: 1000 },
          '27': { completed: false, current: 4, target: 6 },
          '29': { completed: false, current: 8, target: 30 },
          '32': { completed: false, current: 1, target: 2 },
          '40': { completed: false, current: 2, target: 4 }
        },
        subItems: {
          ...doneSubs27ExceptLegionBetrayal,
          '18.1': { completed: true, current: 30, target: 30 },
          '18.2': { completed: true, current: 30, target: 30 },
          '18.3': { completed: true, current: 30, target: 30 },
          '18.4': { completed: true, current: 30, target: 30 },
          '18.5': { completed: true, current: 30, target: 30 },
          '18.6': { completed: true, current: 30, target: 30 },
          '18.7': { completed: true, current: 30, target: 30 },
          '18.8': { completed: true, current: 30, target: 30 },
          '18.9': { completed: true, current: 30, target: 30 },
          '18.10': { completed: false, current: 25, target: 30 },
          '32.1': { completed: false, current: 88, target: 250 },
          '32.3': { completed: true, current: 200, target: 200 },
          '40.3': { completed: true, current: 50, target: 50 },
          '40.4': { completed: false, current: 26, target: 150 },
          '40.5': { completed: false, current: 13, target: 100 },
          '40.6': { completed: true, current: 100, target: 100 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })

  const waveThread27 = screenshotPlan.waves.find((w) => w.stageType === 'thread_combo')
  assert.ok(waveThread27, '截图场景应生成 8 丝线合刷波次')
  assert.equal(waveThread27.estimatedMaps, 2, '仅由 #27.6(0.7/图=2) 与 #27.7(1/图=1) 决定本波为 2 图')
  const primaryInWave27 = waveThread27.targets.filter((t) => t.role !== 'synergy')
  const synergyInWave27 = waveThread27.targets.filter((t) => t.role === 'synergy')
  assert.deepEqual(
    primaryInWave27.map((t) => t.challengeIndex),
    [27],
    '无 #36/#9/#13 时主目标必须且仅为 #27，绝不可全员 synergy 导致前端全部平铺展开'
  )
  assert.ok(
    synergyInWave27.some((t) => t.challengeIndex === 32 && t.subItems.some((s) => s.id === '32.1')),
    '#32.1 应落入底部顺带推进列表'
  )
  for (const idx of [24, 40, 18, 29]) {
    assert.ok(synergyInWave27.some((t) => t.challengeIndex === idx), `#${idx} 应归入顺带推进列表`)
  }

  const waveEndgame = screenshotPlan.waves.find((w) => w.id === 'wave_endgame_thread_finish')
  assert.ok(waveEndgame, '#24/#40 残余应生成 Wave 8 终局冲刺波次')
  // #40.4 剩 124 - 2*3 = 118 -> ceil(118/3) = 40 图；Wave 8 挂蓝王 40*4 = 160 >= 154，覆盖完 #32.1
  assert.equal(waveEndgame.estimatedMaps, 40)
  assert.equal(waveEndgame.mapSetup.influenceId, 'eater')
  assert.ok(
    waveEndgame.targets.some((t) => t.challengeIndex === 32 && t.role === 'synergy' && t.subItems.some((s) => s.id === '32.1')),
    'Wave 8 挂载蓝王且 #32.1 有残余时应将 #32.1 以 synergy 列入 targets'
  )
  assert.equal(
    screenshotPlan.waves.some((w) => w.id === 'wave_cleanup_eater_32'),
    false,
    'Wave 8 40 图已完全覆盖剩余 154 座祭坛，不应多余生成 wave_cleanup_eater_32'
  )
  // #29 剩 22 - floor(2*0.5) - floor(40*0.5) = 1 -> 需收尾 2 图
  const waveCleanup29InScreenshot = screenshotPlan.waves.find((w) => w.id === 'wave_cleanup_general_mapping')
  assert.ok(waveCleanup29InScreenshot, '#29 经前置波次扣减后仍剩 1 个，应生成收尾波次')
  assert.equal(waveCleanup29InScreenshot.estimatedMaps, 2)

  // 2a. #24/#40/#29 已完成，仅剩 #27(2图) + #32.1(88/250 差 162)：Wave B 扣 8 座剩 154 -> Step 4.2 生成零丝线 wave_cleanup_eater_32 (ceil(154/4)=39 图)
  const eaterResidualPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([27, 32]),
          '27': { completed: false, current: 4, target: 6 },
          '32': { completed: false, current: 1, target: 2 }
        },
        subItems: {
          ...doneSubs27ExceptLegionBetrayal,
          '32.1': { completed: false, current: 88, target: 250 },
          '32.3': { completed: true, current: 200, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })

  const eaterThreadIdx = eaterResidualPlan.waves.findIndex((w) => w.stageType === 'thread_combo')
  const eaterCleanupIdx = eaterResidualPlan.waves.findIndex((w) => w.id === 'wave_cleanup_eater_32')
  assert.ok(eaterThreadIdx >= 0 && eaterCleanupIdx > eaterThreadIdx, '蓝王祭坛收尾波次必须排在 8 丝线波次之后')
  assert.equal(eaterResidualPlan.waves[eaterThreadIdx].estimatedMaps, 2)
  const eaterCleanup = eaterResidualPlan.waves[eaterCleanupIdx]
  assert.equal(eaterCleanup.estimatedMaps, 39, '162 扣减前置 2 图(8 座)后剩 154 座，应准确估算 39 图')
  assert.equal(eaterCleanup.mapSetup.threads.length, 0, '独立祭坛收尾波次应为零丝线低成本刷图')
  assert.equal(eaterCleanup.mapSetup.influenceId, 'eater')
  assert.equal(isConnectedToStart(ATLAS_GRAPH, eaterCleanup.atlasPlan.allocatedNodeIds), true)
  assertNoInfluenceConflict(eaterCleanup.atlasPlan.allocatedNodeIds, 'wave_cleanup_eater_32')
  assert.equal(
    eaterResidualPlan.waves.some((w) => w.id === 'wave_cleanup_exarch_32'),
    false,
    '仅需 32.1 时不得误生成红王收尾波次'
  )

  // 2b. #24 仅剩少量(240 根) + #27(2 图) + #32.1(差 162)：Wave B 扣 48 丝线/8 祭坛 -> Wave 8 仅刷 8 图扣 32 祭坛(不因 #32 抬高昂贵丝线图数) -> Step 4.2 补剩余 122 祭坛 (31 图)
  const eaterPartialEndgamePlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([24, 27, 32]),
          '24': { completed: false, current: 760, target: 1000 },
          '27': { completed: false, current: 4, target: 6 },
          '32': { completed: false, current: 1, target: 2 }
        },
        subItems: {
          ...doneSubs27ExceptLegionBetrayal,
          '32.1': { completed: false, current: 88, target: 250 },
          '32.3': { completed: true, current: 200, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })
  const partialEndgameWave = eaterPartialEndgamePlan.waves.find((w) => w.id === 'wave_endgame_thread_finish')
  const partialEaterCleanup = eaterPartialEndgamePlan.waves.find((w) => w.id === 'wave_cleanup_eater_32')
  assert.equal(partialEndgameWave?.estimatedMaps, 8, 'Wave 8 仅按 #24 残余(192/24=8图)估算，不因 #32 抬高丝线图数')
  assert.ok(partialEndgameWave.targets.some((t) => t.challengeIndex === 32 && t.role === 'synergy'))
  assert.ok(partialEaterCleanup, 'Wave 8 刷完后 #32.1 仍剩 122 座祭坛，应生成零丝线蓝王收尾波次')
  assert.equal(partialEaterCleanup.estimatedMaps, 31, '162 - 8 - 32 = 122 -> ceil(122/4) = 31 图')

  // 3a. #32.2 红王祭坛残余收尾（32.3 已完成，32.2 100/250 差 150 + #27 2 图 -> 剩 142 座 -> 36 图）
  const exarchResidualPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([27, 32]),
          '27': { completed: false, current: 4, target: 6 },
          '32': { completed: false, current: 1, target: 2 }
        },
        subItems: {
          ...doneSubs27ExceptLegionBetrayal,
          '32.2': { completed: false, current: 100, target: 250 },
          '32.3': { completed: true, current: 200, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })
  const exarchCleanup = exarchResidualPlan.waves.find((w) => w.id === 'wave_cleanup_exarch_32')
  assert.ok(exarchCleanup, '红王祭坛残余 142 座应生成 wave_cleanup_exarch_32')
  assert.equal(exarchCleanup.estimatedMaps, 36, '150 - 2*4 = 142 -> ceil(142/4) = 36 图')
  assert.equal(exarchCleanup.mapSetup.influenceId, 'exarch')
  assert.equal(exarchResidualPlan.waves.some((w) => w.id === 'wave_cleanup_eater_32'), false)

  // 3b. #29 毗邻异常残余收尾（#27 2 图 + #29 8/30 差 22 -> 波次 B 扣 1 剩 21 -> Step 4.3 估算 42 图且排在丝线波次后）
  const ch29ResidualPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([27, 29]),
          '27': { completed: false, current: 4, target: 6 },
          '29': { completed: false, current: 8, target: 30 }
        },
        subItems: { ...doneSubs27ExceptLegionBetrayal }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })
  const ch29ThreadIdx = ch29ResidualPlan.waves.findIndex((w) => w.stageType === 'thread_combo')
  const ch29CleanupIdx = ch29ResidualPlan.waves.findIndex((w) => w.id === 'wave_cleanup_general_mapping')
  assert.ok(ch29ThreadIdx >= 0 && ch29CleanupIdx > ch29ThreadIdx, '#29 残余收尾波次应生成并排在 8 丝线波次之后')
  assert.equal(ch29ResidualPlan.waves[ch29CleanupIdx].estimatedMaps, 42, '22 - floor(2*0.5) = 21 -> ceil(21/0.5) = 42 图')

  // 3c. #32 已满 2/2（32.2 + 32.3 完成，即使 32.1 未满也不得误生收尾波次或写入 targets）
  const ch32CompletedPlan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([27]),
          '27': { completed: false, current: 4, target: 6 },
          '32': { completed: true, current: 2, target: 2 }
        },
        subItems: {
          ...doneSubs27ExceptLegionBetrayal,
          '32.1': { completed: false, current: 88, target: 250 },
          '32.2': { completed: true, current: 250, target: 250 },
          '32.3': { completed: true, current: 200, target: 200 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    lang: 'zh'
  })
  assert.equal(ch32CompletedPlan.waves.some((w) => w.id === 'wave_cleanup_eater_32' || w.id === 'wave_cleanup_exarch_32'), false)
  assert.equal(ch32CompletedPlan.waves.some((w) => w.targets.some((t) => t.challengeIndex === 32)), false)

  // 3d. Wave 6 仅剩 #21.6 时主目标应为 primary（杜绝全员 synergy）
  const only21_6Plan = buildChallengeGuidePlan({
    catalog: CATALOG,
    rules: RULES,
    progressState: {
      synced: {
        challenges: {
          ...makeBaseDoneExcept([21]),
          '21': { completed: false, current: 4, target: 5 }
        },
        subItems: {
          '21.1': { completed: true, current: 1, target: 1 },
          '21.2': { completed: true, current: 1, target: 1 },
          '21.3': { completed: true, current: 1, target: 1 },
          '21.4': { completed: true, current: 1, target: 1 },
          '21.6': { completed: false, current: 0, target: 1 }
        }
      }
    },
    atlasGraph: ATLAS_GRAPH,
    itemPrices: SAMPLE_THREAD_PRICES,
    atlasBudget: 150,
    preferredMechanics: ['mirage'],
    lang: 'zh'
  })
  for (const w of only21_6Plan.waves) {
    assert.ok(w.targets.some((t) => t.role !== 'synergy'), `${w.id} 必须至少包含一个 primary 主目标`)
  }
})
