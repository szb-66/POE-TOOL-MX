import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import {
  LEVEL_UP_GROUP_KEY,
  buildAuraCombatSummary,
  buildTopPriorityActions,
  groupRecommendations,
  optimizationGroupKey,
  resolveActiveLevelUpCard
} from '../shared/pobAdvisor.js'
import { electronApi } from '../src/api/electron.js'
import { usePobAdvisorStore } from '../src/domains/pobAdvisor/advisorStore.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'

function makeLevelUpCards() {
  return [
    {
      id: 'passive-next:41001',
      category: 'passive',
      subType: 'multiNext',
      nodeId: 41001,
      pointCost: 3,
      gainPerPoint: 4.79,
      title: '升级加点（需 3 点）：走向「好战壁垒」',
      subtitle: '每点平均收益 +4.79 · 攻击伤害格挡率在持盾牌时 +8%',
      score: 14.36,
      effectiveScore: 14.36,
      passed: true,
      delta: { dpsPct: 0, ehpPct: 35.9 },
      patch: { type: 'modifyNodes', addNodeIds: [40999, 41000, 41001], removeNodeIds: [] }
    },
    {
      id: 'passive-next:42001:901',
      category: 'passive',
      subType: 'multiNext',
      nodeId: 42001,
      pointCost: 4,
      gainPerPoint: 3.59,
      title: '升级加点（需 4 点）：点亮专精「盾牌专精」',
      subtitle: '每点平均收益 +3.59 · 盾牌上每有 10 点最大能量护盾，就 +1% 暴击伤害加成',
      score: 14.35,
      effectiveScore: 14.35,
      passed: true,
      delta: { dpsPct: 0, ehpPct: 35.9 },
      patch: { type: 'setMastery', nodeId: 42001, effectId: 901, addNodeIds: [41998, 41999, 42000, 42001] }
    },
    {
      id: 'passive-next:42001:902',
      category: 'passive',
      subType: 'multiNext',
      nodeId: 42001,
      pointCost: 4,
      gainPerPoint: 2.09,
      title: '升级加点（需 4 点）：点亮专精「盾牌专精」',
      subtitle: '每点平均收益 +2.09 · 攻击伤害格挡率按照已装备的盾牌上每 5% 的格挡率 1%',
      score: 8.36,
      effectiveScore: 8.36,
      passed: true,
      delta: { dpsPct: 0, ehpPct: 20.9 },
      patch: { type: 'setMastery', nodeId: 42001, effectId: 902, addNodeIds: [41998, 41999, 42000, 42001] }
    },
    {
      id: 'passive-next:43001',
      category: 'passive',
      subType: 'next',
      nodeId: 43001,
      pointCost: 1,
      gainPerPoint: 4.1,
      title: '升级加点推荐：亡灵招集',
      subtitle: '召唤生物伤害提高 20%',
      score: 4.1,
      effectiveScore: 4.1,
      passed: true,
      delta: { dpsPct: 6.8, ehpPct: 0 },
      patch: { type: 'modifyNodes', addNodeIds: [43001], removeNodeIds: [] }
    }
  ]
}

test('multiple level-up passive cards merge into one aggregated group so Top 3 exposes other upgrade categories', () => {
  const levelUps = makeLevelUpCards()
  const gemCard = {
    id: 'gem:level21:1:2:Minion_Damage_Support:21:20',
    category: 'gem',
    subType: 'level21',
    title: '召唤生物伤害 升至 21/20',
    subtitle: '召唤生物伤害 (20/20) → 召唤生物伤害 (21/20)',
    score: 7.2,
    effectiveScore: 7.2,
    passed: true,
    delta: { dpsPct: 4.8, ehpPct: 0 },
    patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, gemName: 'Minion Damage Support', level: 21, quality: 20 }
  }
  const anointCard = {
    id: 'anoint:55001:Death_Attunement',
    category: 'anoint',
    title: '项链涂油：死亡协调',
    subtitle: '替换当前「魅力」 · 配方：漆黑圣油 + 乳白圣油 + 白银圣油',
    oilCostLabel: '中等成本圣油',
    score: 5.9,
    effectiveScore: 5.9,
    passed: true,
    delta: { dpsPct: 9.8, ehpPct: 0 },
    patch: { type: 'setAnoint', nodeName: 'Death Attunement' }
  }
  const respecCard = {
    id: 'passive-swap:101:202',
    category: 'passive',
    subType: 'swap',
    pointsFreed: 1,
    pointCost: 1,
    title: '天赋改点：退「智慧小点」→ 点「灵魂织者」',
    subtitle: '不增加总天赋点，1 点后悔石净赚提升',
    score: 5.1,
    effectiveScore: 5.1,
    passed: true,
    delta: { dpsPct: 4.2, ehpPct: 6.4 },
    patch: { type: 'modifyNodes', removeNodeIds: [101], addNodeIds: [202], targetNodeId: 202 }
  }

  // All 4 level-up variants share the unified LEVEL_UP_GROUP_KEY; respec swap stays separate
  for (const card of levelUps) {
    assert.equal(optimizationGroupKey(card), LEVEL_UP_GROUP_KEY)
  }
  assert.equal(optimizationGroupKey(respecCard), 'passive:add:202')

  const groups = groupRecommendations([...levelUps, gemCard, anointCard, respecCard])
  const levelUpGroups = groups.filter(g => g.isLevelUpGroup)
  assert.equal(levelUpGroups.length, 1, '全部升级加点候选应合并为 1 个分组')
  assert.equal(levelUpGroups[0].primary.id, 'passive-next:41001')
  assert.equal(levelUpGroups[0].alternatives.length, 3)

  const report = {
    snapshot: { summary: { level: 96 } },
    diagnostics: { findings: [] },
    overview: [...levelUps, gemCard, anointCard, respecCard]
  }
  const top3 = buildTopPriorityActions(report, 3)
  assert.equal(top3.length, 3)
  assert.equal(top3.filter(i => i.isLevelUpGroup).length, 1, '最关键 3 条建议中升级加点最多只占 1 个席位')
  assert.equal(top3[0].id, 'passive-next:41001')
  assert.equal(top3[0].options.length, 4)
  assert.equal(top3[0].alternativesCount, 3)
  assert.equal(top3[1].id, gemCard.id, '第 2 席位应自动由宝石升级建议补位')
  assert.equal(top3[2].id, anointCard.id, '第 3 席位应自动由项链涂油建议补位')

  // When only 1 non-level-up card exists alongside 4 level-up cards, Top 3 has exact length 2 (consistent counts)
  const topWithTwo = buildTopPriorityActions({
    snapshot: { summary: { level: 96 } },
    diagnostics: { findings: [] },
    overview: [...levelUps, gemCard]
  }, 3)
  assert.equal(topWithTwo.length, 2)
  assert.equal(topWithTwo[0].isLevelUpGroup, true)
  assert.equal(topWithTwo[1].id, gemCard.id)
})

test('single level-up candidate degrades cleanly without redundant multi-option state, and Lv.100 yields 0 level-up actions', () => {
  const levelUps = makeLevelUpCards()
  const singleLevelUp = levelUps[3]
  const gemCard = {
    id: 'gem:level21:1:1',
    category: 'gem',
    title: '远程之幻化武器 升至 21/20',
    score: 3.5,
    effectiveScore: 3.5,
    passed: true,
    delta: { dpsPct: 5.8, ehpPct: 0 },
    patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1, level: 21, quality: 20 }
  }

  // Single level-up candidate at Lv.96
  const singleTop = buildTopPriorityActions({
    snapshot: { summary: { level: 96 } },
    diagnostics: { findings: [] },
    overview: [singleLevelUp, gemCard]
  }, 3)
  assert.equal(singleTop.length, 2)
  assert.equal(singleTop[0].isLevelUpGroup, true)
  assert.equal(singleTop[0].options.length, 1)
  assert.equal(singleTop[0].alternativesCount, 0)

  // Max-level (Lv.100) must produce 0 level-up suggestions
  const lv100Top = buildTopPriorityActions({
    snapshot: { summary: { level: 100 } },
    diagnostics: { findings: [] },
    overview: [...levelUps, gemCard]
  }, 3)
  assert.equal(lv100Top.length, 1)
  assert.equal(lv100Top.some(i => i.isLevelUpGroup), false)
  assert.equal(lv100Top[0].id, gemCard.id)
})

test('advisorStore bundle selection and switching level-up options always forward real option IDs and patches (never virtual group ID)', async t => {
  setActivePinia(createPinia())
  const store = usePobAdvisorStore()
  const options = makeLevelUpCards()

  // Default active option resolves to #1 highest gain
  assert.equal(resolveActiveLevelUpCard(options, store.activeLevelUpOptionId).id, options[0].id)
  assert.equal(store.auraConfigOpen, false)
  store.auraConfigOpen = true
  assert.equal(store.auraConfigOpen, true)
  store.auraConfigOpen = false
  assert.equal(store.auraConfigOpen, false)

  const capturedPayloads = []
  const origSimulate = electronApi.pobAdvisor.simulateBundle
  electronApi.pobAdvisor.simulateBundle = async payload => {
    capturedPayloads.push(structuredClone(payload))
    return {
      success: true,
      data: {
        before: { primaryDps: 1_500_000, ehp: 190_000 },
        after: { primaryDps: 1_550_000, ehp: 258_000 },
        delta: { dpsPct: 3.3, ehpPct: 35.8 },
        constraints: { passed: true, violations: [] },
        code: 'fake_code'
      }
    }
  }
  t.after(() => {
    electronApi.pobAdvisor.simulateBundle = origSimulate
  })

  // 1. Check active option (#1) and run bundle simulation
  const active1 = resolveActiveLevelUpCard(options, store.activeLevelUpOptionId)
  store.toggleSelectCard(active1)
  assert.deepEqual([...store.selectedIds], [options[0].id])
  assert.notEqual(store.selectedItems[0].id, LEVEL_UP_GROUP_KEY)
  const ok1 = await store.simulateBundle()
  assert.equal(ok1, true)
  assert.deepEqual(capturedPayloads[0].patches, [options[0].patch])

  // 2. Switch to alternative option (#2) while checked -> swaps real ID & patch and clears stale bundleResult
  store.selectLevelUpOption(options[1], options)
  assert.equal(store.activeLevelUpOptionId, options[1].id)
  assert.deepEqual([...store.selectedIds], [options[1].id], '切换备选加点方案时应替换已勾选的真实方案 ID')
  assert.equal(store.bundleResult, null)
  const ok2 = await store.simulateBundle()
  assert.equal(ok2, true)
  assert.deepEqual(capturedPayloads[1].patches, [options[1].patch])

  // 3. Uncheck, switch to #4 while unchecked, then check -> selects real #4 ID & patch
  store.toggleSelectCard(options[1])
  assert.equal(store.selectedItems.length, 0)
  store.selectLevelUpOption(options[3], options)
  assert.equal(store.activeLevelUpOptionId, options[3].id)
  assert.equal(store.selectedItems.length, 0)
  const active4 = resolveActiveLevelUpCard(options, store.activeLevelUpOptionId)
  assert.equal(active4.id, options[3].id)
  store.toggleSelectCard(active4)
  assert.deepEqual([...store.selectedIds], [options[3].id])
  await store.simulateBundle()
  assert.deepEqual(capturedPayloads[2].patches, [options[3].patch])
})

test('buildAuraCombatSummary produces concise aura/combat pills, manual override badge, overflow alert, and clean empty fallback', () => {
  // 1. Rich active configuration with 4 enabled skills (3 reservation + 1 vaalOnly), combat assumptions, minions & manual overrides
  const richSummary = buildAuraCombatSummary({
    hasCustomCombatConfig: true,
    customCombatOverrideCount: 2,
    toggleableSkills: [
      { key: '1:1', name: 'Determination', nameZh: '坚定', isReservation: true, isVaal: false, enabled: true, mode: 'on' },
      { key: '1:2', name: 'Grace', nameZh: '优雅', isReservation: true, isVaal: false, enabled: true, mode: 'on' },
      { key: '1:3', name: 'Pride', nameZh: '尊严', isReservation: true, isVaal: false, enabled: true, mode: 'on' },
      { key: '2:1', name: 'Vaal Haste', nameZh: '瓦尔·迅捷', isReservation: true, isVaal: true, enabled: true, mode: 'vaalOnly' },
      { key: '2:2', name: 'Precision', nameZh: '精准', isReservation: true, isVaal: false, enabled: false, mode: 'off' }
    ],
    assumptions: [
      { key: 'enemyIsBoss', label: '终局 Boss 目标', type: 'select', value: 'Pinnacle', reason: '场景预设' },
      { key: 'activateUtilityFlasks', label: '开启功能药剂', type: 'boolean', value: true, reason: '自动推导' },
      { key: 'useFrenzyCharges', label: '满狂怒球', type: 'boolean', value: true, reason: '手动设置' },
      { key: 'buffOnslaught', label: '猛攻', type: 'boolean', value: true, reason: '自动推导' },
      { key: 'conditionEnemyShocked', label: '敌人感电', type: 'boolean', value: true, reason: '自动推导' }
    ],
    minionConfig: {
      spectres: ['sp1', 'sp2', 'sp3'],
      animateGuardian: { enabled: true, items: { 'Weapon 1': 'kingmaker', 'Body Armour': 'garb_of_the_ephemeral' } }
    },
    snapshot: { metrics: { manaUnreserved: 79, bloodMagic: false }, skills: [] }
  })

  assert.equal(richSummary.auraCount, 4)
  assert.equal(richSummary.auraText, '已启用 4 个光环：坚定 / 优雅 / 尊严 +1')
  assert.match(richSummary.auraFullText, /瓦尔·迅捷\(仅瓦尔\)/)
  assert.equal(richSummary.conditionPills.length, 4)
  assert.equal(richSummary.extraConditionCount, 3)
  assert.equal(richSummary.customBadgeText, '已调整 2 项')
  assert.equal(richSummary.hasManaOverflow, false)
  assert.equal(richSummary.isEmptyFallback, false)

  // 2. Empty / all-off fallback + mana overflow + minion attention
  const emptySummary = buildAuraCombatSummary({
    hasCustomCombatConfig: false,
    toggleableSkills: [
      { key: '1:1', name: 'Determination', nameZh: '坚定', isReservation: true, isVaal: false, enabled: false, mode: 'off' }
    ],
    assumptions: [
      { key: 'enemyIsBoss', label: '常规刷图目标', type: 'select', value: 'None', reason: '场景预设' }
    ],
    minionConfig: { spectres: [], animateGuardian: { enabled: false, items: {} } },
    snapshot: {
      metrics: { manaUnreserved: -30, bloodMagic: false },
      skills: [{ enabled: true, gems: [{ enabled: true, name: 'Raise Spectre' }] }]
    }
  })

  assert.equal(emptySummary.auraCount, 0)
  assert.equal(emptySummary.auraText, '')
  assert.equal(emptySummary.isEmptyFallback, true)
  assert.match(emptySummary.fallbackText, /光环已全部关闭/)
  assert.equal(emptySummary.hasManaOverflow, true)
  assert.equal(emptySummary.needsMinionAttention, true)
  assert.equal(emptySummary.customBadgeText, '')

  // 3. PobAdvisorService.buildPublicSessionPayload exposes customCombatOverrideCount
  const svc = new PobAdvisorService({
    pobExport: null,
    pobLauncher: null,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: ''
  })
  svc.session = {
    id: 's-count',
    sourceLabel: 'TestChar (Covens)',
    profileKey: 'TestChar (Covens)',
    sourceWarnings: [],
    league: 'Covens',
    effectiveXml: '<PathOfBuilding/>',
    referenceXml: '',
    hasSavedConfig: false,
    preferences: {},
    userConfigOverrides: { usePowerCharges: true, enemyIsBoss: 'None' },
    skillOverrides: [
      { groupIndex: 1, gemIndex: 1, enabled: false },
      { groupIndex: 2, gemIndex: 1, enabled: true, auto: true }
    ],
    hasCustomMinionConfig: true,
    minionConfig: { spectres: ['sp1'], animateGuardian: { enabled: false, items: {} } },
    smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
    snapshot: { summary: { level: 96 }, metrics: {}, skills: [] },
    toggleableSkills: [],
    diagnostics: { findings: [] },
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] },
    referenceDiff: null,
    tradeResultsBySlot: {}
  }
  const payload = svc.buildPublicSessionPayload()
  assert.equal(payload.customCombatOverrideCount, 4, '2 configOverrides + 1 manual skillOverride (excluding auto) + 1 custom minionConfig = 4')
  svc.dispose()
})

test('pobAdvisor SFC layout enforces standalone AuraCombatConfigPanel placement, no duplicate header button, and valid templates', () => {
  const root = path.resolve(import.meta.dirname, '..')
  const readVue = rel => fs.readFileSync(path.join(root, rel), 'utf8')

  const viewSrc = readVue('src/domains/pobAdvisor/PobAdvisorView.vue')
  const summarySrc = readVue('src/domains/pobAdvisor/DiagnosticsSummary.vue')
  const auraSrc = readVue('src/domains/pobAdvisor/AuraCombatConfigPanel.vue')
  const recSrc = readVue('src/domains/pobAdvisor/UpgradeRecommendations.vue')
  const aiSrc = readVue('src/domains/pobAdvisor/AiExplainerDrawer.vue')

  // AuraCombatConfigPanel is placed strictly between DiagnosticsSummary and UpgradeRecommendations
  const idxSummary = viewSrc.indexOf('<DiagnosticsSummary')
  const idxAura = viewSrc.indexOf('<AuraCombatConfigPanel')
  const idxRec = viewSrc.indexOf('<UpgradeRecommendations')
  assert.ok(idxSummary > 0 && idxAura > idxSummary && idxRec > idxAura, 'AuraCombatConfigPanel 必须位于顶部总评卡正下方、最关键建议正上方')

  // DiagnosticsSummary no longer renders duplicate "光环与战斗配置" button and does not hardcode "最关键 3 条提升建议"
  assert.doesNotMatch(summarySrc, /光环与战斗配置/)
  assert.doesNotMatch(summarySrc, /最关键 3 条提升建议/)

  // Awakened support gems are removed in current league: UI copy must no longer mention "强辅"
  assert.match(recSrc, /技能宝石升级、项链涂油与天赋树优化/)
  assert.doesNotMatch(recSrc, /强辅/)
  assert.doesNotMatch(aiSrc, /强辅/)

  // Market scan toolbar pins status text to a dedicated single-line row below controls (no right/next-line bouncing)
  assert.match(
    recSrc,
    /<div[\s\S]*?class="trade-toolbar-status"[\s\S]*?<span class="scan-status" :title="store\.progressText">/,
    '扫描进度状态文案应位于独立的 .trade-toolbar-status 专属行并绑定 :title'
  )
  assert.match(
    recSrc,
    /\.trade-toolbar\s*\{[^}]*flex-direction:\s*column;/,
    '.trade-toolbar 必须纵向排列，防止扫描文案在第一行右侧与第二行之间来回跳动'
  )
  assert.match(
    recSrc,
    /\.scan-status\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/,
    '.scan-status 必须具备单行防折行省略保护'
  )

  // All 5 SFC templates compile cleanly with @vue/compiler-sfc
  for (const [name, src] of [
    ['PobAdvisorView.vue', viewSrc],
    ['DiagnosticsSummary.vue', summarySrc],
    ['AuraCombatConfigPanel.vue', auraSrc],
    ['UpgradeRecommendations.vue', recSrc],
    ['AiExplainerDrawer.vue', aiSrc]
  ]) {
    const parsed = parseSfc(src, { filename: name })
    assert.equal(parsed.errors.length, 0, `${name} SFC parse errors: ${parsed.errors.map(e => e.message).join('; ')}`)
    const compiled = compileTemplate({
      source: parsed.descriptor.template.content,
      filename: name,
      id: name
    })
    assert.equal(compiled.errors.length, 0, `${name} template compile errors: ${compiled.errors.join('; ')}`)
  }
})
