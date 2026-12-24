import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { electronApi } from '../src/api/electron.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { expandPriceMapAliases } from '../electron/modules/crafting/resourceCatalog.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import { simulatePolicyMonteCarlo } from '../electron/modules/crafting/planner/groundTruthEvaluator.js'
import { translateAffixFallback } from '../electron/modules/crafting/manualLocalization.js'
import { normalizeSimplifiedCnText } from '../electron/modules/crafting/planner/displayLocalizer.js'
import { computeInstantMarketQuoteSummary } from '../electron/modules/priceCheck/service.js'
import {
  CraftingMarketQuoteService,
  describeSpecialFunctionalBase,
  synthesizeMarketQuoteRequest
} from '../electron/modules/crafting/marketQuoteService.js'
import {
  resolveSpecialBaseNotice,
  useCraftOptimizerStore
} from '../src/domains/crafting/craftOptimizerStore.js'

const INTL_DATASET_URL = new URL('../electron/assets/crafting-data-international/dataset.json', import.meta.url)
const CN_CATALOG_URL = new URL('../electron/modules/priceCheck/catalog.json', import.meta.url)
const INTL_CATALOG_URL = new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)

const intlDataset = normalizeCraftingDataset(JSON.parse(fs.readFileSync(INTL_DATASET_URL, 'utf8')))
const cnCatalog = JSON.parse(fs.readFileSync(CN_CATALOG_URL, 'utf8'))
const intlCatalog = JSON.parse(fs.readFileSync(INTL_CATALOG_URL, 'utf8'))

// Realistic PoE 1 3.30.0 Covens snapshot (1 Divine = 228.9 Chaos) — self-contained for deterministic CI
const DC_RATE = 228.9
const RAW_COVENS_PRICES = {
  'currency:chaos': 1,
  'currency:divine': 228.9,
  'currency:exalted': 15.5,
  'currency:annulment': 8.2,
  'currency:scouring': 0.55,
  'currency:alchemy': 0.085,
  'currency:alteration': 0.085,
  'currency:augmentation': 0.032,
  'currency:transmutation': 0.032,
  'currency:regal': 0.35,
  'currency:vaal': 0.85,
  'currency:chromatic': 0.08,
  'currency:jeweller': 0.05,
  'currency:fusing': 0.14,
  'currency:blessed': 0.35,
  'currency:chance': 0.09,
  'currency:fracturing-orb': 1680,
  'currency:veiled-chaos-orb': 28,
  'currency:veiled-exalted-orb': 2950,
  'currency:foulborn-exalted': 35,
  'currency:foulborn-regal': 16,
  'currency:foulborn-augmentation': 12,
  'currency:eldritch-chaos': 30,
  'currency:eldritch-exalted': 18,
  'currency:eldritch-annulment': 24,
  'currency:lesser-eldritch-ember': 1.2,
  'currency:greater-eldritch-ember': 3.5,
  'currency:grand-eldritch-ember': 12.23,
  'currency:exceptional-eldritch-ember': 52,
  'currency:lesser-eldritch-ichor': 1.1,
  'currency:greater-eldritch-ichor': 2.6,
  'currency:grand-eldritch-ichor': 3.2,
  'currency:exceptional-eldritch-ichor': 25,
  'currency:orb-of-conflict': 96,
  'currency:crusader-exalted': 420,
  'currency:redeemer-exalted': 320,
  'currency:hunter-exalted': 360,
  'currency:warlord-exalted': 290,
  'currency:awakener-orb': 380,
  'currency:orb-of-dominance': 420,
  'resource:harvest:wild-crystallised-lifeforce': 0.0446,
  'resource:harvest:vivid-crystallised-lifeforce': 0.0387,
  'resource:harvest:primal-crystallised-lifeforce': 0.0315,
  'resource:harvest:sacred-crystallised-lifeforce': 85,
  'beast:wild-bristle-matron': 196,
  'beast:farric-wolf-alpha': 45,
  'beast:farric-lynx-alpha': 42,
  'beast:craicic-chimeral': 260,
  'essence:Screaming_Essence_of_Zeal': 0.2,
  'essence:Shrieking_Essence_of_Zeal': 1.8,
  'essence:Deafening_Essence_of_Zeal': 4.5,
  'essence:Shrieking_Essence_of_Envy': 4.4,
  'essence:Deafening_Essence_of_Envy': 8.2,
  'essence:Shrieking_Essence_of_Greed': 1.5,
  'essence:Deafening_Essence_of_Greed': 3.5,
  'essence:Shrieking_Essence_of_Loathing': 1.9,
  'essence:Deafening_Essence_of_Loathing': 4.8,
  'essence:Shrieking_Essence_of_Anger': 1.2,
  'essence:Deafening_Essence_of_Anger': 3.2,
  'essence:Shrieking_Essence_of_Wrath': 1.2,
  'essence:Deafening_Essence_of_Wrath': 3.2,
  'essence:Shrieking_Essence_of_Hatred': 1.2,
  'essence:Deafening_Essence_of_Hatred': 3.2,
  'essence:Shrieking_Essence_of_Contempt': 1.4,
  'essence:Deafening_Essence_of_Contempt': 3.4,
  'essence:Shrieking_Essence_of_Sorrow': 1.4,
  'essence:Deafening_Essence_of_Sorrow': 3.4,
  'essence:Shrieking_Essence_of_Spite': 1.4,
  'essence:Deafening_Essence_of_Spite': 3.4,
  'essence:Shrieking_Essence_of_Rage': 1.4,
  'essence:Deafening_Essence_of_Rage': 3.4,
  'resonator:primitive': 2.5,
  'resonator:potent': 4.5,
  'resonator:powerful': 7.5,
  'resonator:prime': 35,
  'fossil:jagged': 1.5,
  'fossil:dense': 2.2,
  'fossil:pristine': 2.5,
  'fossil:aberrant': 3.2,
  'fossil:serrated': 3.0,
  'fossil:corroded': 6.0,
  'fossil:metallic': 3.5,
  'fossil:shuddering': 5.0,
  'fossil:aetheric': 2.8,
  'fossil:fundamental': 3.5,
  'fossil:prismatic': 4.2,
  'fossil:deft': 2.5,
  'fossil:bound': 3.0,
  'fossil:sanctified': 22
}
const PRICE_MAP = expandPriceMapAliases(RAW_COVENS_PRICES)

function findBaseByName(name) {
  const b = intlDataset.bases.find((x) => x.name === name)
  assert.ok(b, `Expected base ${name} in international dataset`)
  return b
}

test('[P0-1] R7 冥河腰带（2后+锁后+花园攻击+工艺火混双抗）彻底消除 43.8% 槽满炸缸：1,500 次真值 MC illegalCount=0 & successRate=100%', async () => {
  const base = findBaseByName('Stygian Vise')
  const targets = [
    { modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5' },
    { modifierId: 'goal:6267ea9a24f28aaf', goalId: 'goal:6267ea9a24f28aaf', minTierId: 'tier:07442b409c3240c9' },
    { modifierId: 'goal:2a1e8de1ef1756af', goalId: 'goal:2a1e8de1ef1756af', minTierId: 'tier:4dd1662dcbf3d220' },
    { modifierId: 'goal:f60d9009d8df56ee', goalId: 'goal:f60d9009d8df56ee', minTierId: 'tier:74c2f92af60b835c' },
    { modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76' }
  ]

  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 86, explicitTargets: targets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true, maxPlans: 5 }
  )
  assert.equal(res.valid, true)
  assert.ok(res.plans.length > 0, 'R7 应产出可行路线')

  const top = res.plans[0]
  const resolvedSpecs = targets.map((t) => resolveExplicitTargetSpec(intlDataset, base, 86, t, PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset: intlDataset,
    base,
    itemLevel: 86,
    variant: top.startingVariant,
    targetSpecs: resolvedSpecs,
    priceMap: PRICE_MAP,
    baseCostChaos: top.baseCostChaos,
    trials: 1500,
    seed: 20261224
  })

  assert.equal(mc.legal, true, `R7 Top-1 策略应 100% 合法，实际错误: ${mc.sampleErrors.join('; ')}`)
  assert.equal(mc.illegalCount, 0, 'R7 1,500 次真值 MC 非法次数必须为 0')
  assert.equal(mc.truncatedCount, 0, 'R7 1,500 次真值 MC 超限截断次数必须为 0')
  assert.equal(mc.successRate, 1, 'R7 1,500 次真值 MC 达标率必须为 100%')
  const relErr = Math.abs(top.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(relErr < 0.12, `R7 解析 (${top.expectedChaos.toFixed(1)}C) 与 1500 MC (${mc.meanChaos.toFixed(1)}C) 相对误差 ${(relErr * 100).toFixed(2)}% 应收敛 (<12%)`)

  // 额外直接锁定原炸缸路线（破裂生命 -> 忌妒做 2 后 -> 锁后花园攻击 -> 工艺火混双抗）验证 bench-lock 同样强制 reqOpenFirstAfter=1 且 0 非法
  const fracLifeRes = await optimizeFinishedEquipment(
    {
      baseId: base.id,
      itemLevel: 86,
      variant: { kind: 'fractured', influences: [], fracturedTierId: 'tier:ab1fbb7e3485b7b5', implicits: [] },
      explicitTargets: targets
    },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true, maxPlans: 5 }
  )
  assert.ok(fracLifeRes.plans.length > 0)
  const suffixFirstPlan = fracLifeRes.plans.find((p) => p.policy?.kind === 'two-side-staged' && p.policy?.firstSide === 'suffix')
    || fracLifeRes.plans[0]
  if (suffixFirstPlan.policy?.stage2?.mode === 'locked-harvest') {
    assert.equal(
      suffixFirstPlan.policy.stage2.reqOpenFirstAfter,
      1,
      'bench-lock 锁后缀 + 花园重铸前缀时，必须透传 reqOpenFirstAfter=1 给收尾工艺后缀'
    )
  }
  const fracMc = simulatePolicyMonteCarlo(suffixFirstPlan.policy, {
    dataset: intlDataset,
    base,
    itemLevel: 86,
    variant: suffixFirstPlan.startingVariant,
    targetSpecs: resolvedSpecs,
    priceMap: PRICE_MAP,
    baseCostChaos: suffixFirstPlan.baseCostChaos,
    trials: 600,
    seed: 20261225
  })
  assert.equal(fracMc.illegalCount, 0, `破裂生命锁后分支 MC 同样必须 0 非法，实际: ${fracMc.sampleErrors.join('; ')}`)
  assert.equal(fracMc.successRate, 1)
})

test('[P0-5] R5 塑界执政官鸢盾（2P+2S）跨侧重铸台成本暴降至百 D 级内，1,500 次 MC 0 非法 / 0 截断 / 100% 达标，且超限独立记入 truncatedCount', async () => {
  const base = findBaseByName('Archon Kite Shield')
  const variant = { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  const targets = [
    { modifierId: 'goal:113d632768d5d73f', goalId: 'goal:113d632768d5d73f', minTierId: 'tier:d91b5ea73f4699c6' },
    { modifierId: 'goal:e18682ccad1f4d7c', goalId: 'goal:e18682ccad1f4d7c', minTierId: 'tier:2db52b70957a1b7b' },
    { modifierId: 'goal:173a76f2964693e8', goalId: 'goal:173a76f2964693e8', minTierId: 'tier:fc4c7f0df2dec6fe' },
    { modifierId: 'goal:824333fe445143a2', goalId: 'goal:824333fe445143a2', minTierId: 'tier:b085e608c94743e2' }
  ]

  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 86, variant, explicitTargets: targets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true, maxPlans: 5 }
  )
  assert.equal(res.valid, true)
  assert.ok(res.plans.length > 0)

  const top = res.plans[0]
  assert.ok(
    ['recombine-predictable', 'recombine-unpredictable'].includes(top.policy?.kind),
    `R5 Top-1 应自动启用跨侧 2P+2S 重铸台通道，实际为: ${top.policy?.kind}`
  )
  const expectedDivine = top.expectedChaos / DC_RATE
  assert.ok(
    expectedDivine < 120,
    `R5 跨侧 2P+2S 重铸台期望成本应远低于原 1,655D（降至百 D 级合理区间），实际为 ${expectedDivine.toFixed(2)}D`
  )
  const shopSum = top.shoppingList.reduce((s, r) => s + r.subtotalChaos, 0)
  assert.ok(
    Math.abs(shopSum - top.expectedChaos) < 1,
    `R5 shoppingList 合计 (${shopSum.toFixed(2)}C) 必须精确对齐 expectedChaos (${top.expectedChaos.toFixed(2)}C)`
  )

  const resolvedSpecs = targets.map((t) => resolveExplicitTargetSpec(intlDataset, base, 86, t, PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset: intlDataset,
    base,
    itemLevel: 86,
    variant: top.startingVariant,
    targetSpecs: resolvedSpecs,
    priceMap: PRICE_MAP,
    baseCostChaos: top.baseCostChaos,
    trials: 1500,
    seed: 20261224
  })

  assert.equal(mc.legal, true)
  assert.equal(mc.illegalCount, 0, `R5 1,500 次真值 MC 必须 0 非法，实际: ${mc.sampleErrors.join('; ')}`)
  assert.equal(mc.truncatedCount, 0, 'R5 1,500 次真值 MC 必须 0 截断')
  assert.equal(mc.successRate, 1, 'R5 1,500 次真值 MC 必须 100% 达标')
  const relErr = Math.abs(top.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(relErr < 0.12, `R5 解析 (${top.expectedChaos.toFixed(1)}C) vs 1500 MC (${mc.meanChaos.toFixed(1)}C) 相对误差 ${(relErr * 100).toFixed(2)}% 应收敛 (<12%)`)

  // 验证超限截断单独记入 truncatedCount，绝不混入 illegalCount
  const impossiblePolicy = {
    kind: 'joint-roll',
    rollKind: 'chaos',
    expectedAttempts: 1,
    targetSpecs: resolvedSpecs,
    reqOpenP: 0,
    reqOpenS: 0
  }
  const truncMc = simulatePolicyMonteCarlo(impossiblePolicy, {
    dataset: intlDataset,
    base,
    itemLevel: 86,
    variant,
    targetSpecs: resolvedSpecs,
    priceMap: PRICE_MAP,
    trials: 1,
    seed: 1
  })
  assert.equal(truncMc.illegalCount, 0, '迭代超限不应污染 illegalCount')
  assert.equal(truncMc.truncatedCount, 1, '迭代超限应单独记录在 truncatedCount')
})

test('[P0-4 & P1-5] 国际服市集挂单汉化：正负极性 100% 准确（Action Speed 加快不反译）、通货名全简中、Allocates 涂油中文兜底', () => {
  const polarityPairs = [
    ['5% increased Action Speed', '行动速度加快 5%'],
    ['5% reduced Action Speed', '行动速度减慢 5%'],
    ['10% increased Movement Speed', '移动速度加快 10%'],
    ['10% reduced Movement Speed', '移动速度减慢 10%'],
    ['15% increased Cooldown Recovery Rate', '冷却回复速度加快 15%'],
    ['15% reduced Cooldown Recovery Rate', '冷却回复速度减慢 15%'],
    ['10% reduced Mana Cost of Skills', '技能魔力消耗降低 10%'],
    ['10% increased Mana Cost of Skills', '技能魔力消耗提高 10%'],
    ['5% reduced Damage taken', '承受伤害降低 5%'],
    ['5% increased Damage taken', '承受伤害提高 5%']
  ]

  for (const [enText, expectedCn] of polarityPairs) {
    assert.equal(translateAffixFallback(enText, { catalog: cnCatalog }), expectedCn, `cnCatalog: ${enText}`)
    assert.equal(translateAffixFallback(enText, { catalog: intlCatalog }), expectedCn, `intlCatalog: ${enText}`)
  }

  assert.equal(translateAffixFallback("Allocates Veteran's Wrath", { catalog: intlCatalog }), '配置 老兵之怒')
  assert.equal(translateAffixFallback('Allocates Brand New Keystone', { catalog: intlCatalog }), '配置 Brand New Keystone')

  const quoteSummary = computeInstantMarketQuoteSummary([
    {
      id: 'intl-boots-1',
      listing: {
        price: { amount: 55, currency: 'divine' },
        account: { name: 'seller_boots' }
      },
      item: {
        ilvl: 86,
        implicitMods: ['5% increased Action Speed'],
        enchantMods: ["Allocates Veteran's Wrath"],
        explicitMods: ['+110 to maximum Life', '30% increased Movement Speed']
      }
    },
    {
      id: 'intl-belt-2',
      listing: {
        price: { amount: 180, currency: 'chaos' },
        account: { name: 'seller_belt' }
      },
      item: {
        ilvl: 86,
        explicitMods: ['+120 to maximum Life']
      }
    }
  ], {
    dcRate: DC_RATE,
    currencyLabels: { divine: 'Divine Orb', chaos: 'Chaos Orb', exalted: 'Exalted Orb', mirror: 'Mirror of Kalandra' },
    catalog: intlCatalog,
    serverMode: 'international'
  })

  assert.equal(quoteSummary.listings.length, 2)
  const beltListing = quoteSummary.listings.find((l) => l.id === 'intl-belt-2')
  const bootsListing = quoteSummary.listings.find((l) => l.id === 'intl-boots-1')
  assert.equal(beltListing.currencyLabel, '混沌石')
  assert.equal(bootsListing.currencyLabel, '神圣石')
  assert.ok(bootsListing.summaryLines.some((l) => l.includes('[基底] 行动速度加快 5%')), `应译为行动速度加快，实际: ${bootsListing.summaryLines.join(' | ')}`)
  assert.ok(!bootsListing.summaryLines.some((l) => l.includes('减慢')), '绝不可出现反译「减慢」')
  assert.ok(bootsListing.summaryLines.some((l) => l.includes('[附魔] 配置 老兵之怒')), `涂油应汉化，实际: ${bootsListing.summaryLines.join(' | ')}`)
  assert.ok(!bootsListing.summaryLines.some((l) => l.includes('Allocates')), '绝不可泄露英文 Allocates')
})

test('[P1-3 & P2-2] R3 皇家板甲双古灵：消灭「0.0 颗冲突石」矛盾文案、P50 <= Mean 分布单调、显式解析与 MC 误差收敛', async () => {
  const base = findBaseByName('Royal Plate')
  const targets = [
    { modifierId: 'goal:48f3f55965424a87', goalId: 'goal:48f3f55965424a87', minTierId: 'tier:fee6fe950b63e6bc' },
    { modifierId: 'goal:2c218834b080c46d', goalId: 'goal:2c218834b080c46d', minTierId: 'tier:31e326e30b685f0e' },
    { modifierId: 'goal:8aa21a9cb506c923', goalId: 'goal:8aa21a9cb506c923', minTierId: 'tier:a8a139c3f27cbd3c' },
    { modifierId: 'goal:d815246efd26d934', goalId: 'goal:d815246efd26d934', minTierId: 'tier:fca8ceccd2ddef0e' },
    { modifierId: 'goal:a2db6165a8678158', goalId: 'goal:a2db6165a8678158', minTierId: 'tier:2ef2e6735b98fcc2' }
  ]
  const eldritchTargets = {
    exarch: { enabled: true, familyId: 'eldritch-family:13646c56fea254bc', tierId: 'eldritch-tier:6ddeb2266cf55e93', tier: 3 },
    eater: { enabled: true, familyId: 'eldritch-family:e106146ed364ba26', tierId: 'eldritch-tier:17a65614f92e31ff', tier: 3 }
  }

  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 86, explicitTargets: targets, eldritchTargets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true, maxPlans: 5 }
  )
  assert.equal(res.valid, true)
  const top = res.plans[0]
  assert.ok(top)

  // P1-3: 绝不可出现「0.0 颗冲突石」矛盾文案
  for (const st of top.stages) {
    assert.ok(!/0\.0\s*颗冲突石/.test(st.actionSummary), `步骤文案不得包含 0.0 颗冲突石: ${st.actionSummary}`)
    if (st.stageKind === 'eldritch' && !st.stageResources.some((r) => r.resourceId === 'currency:orb-of-conflict' && r.amount > 1e-6)) {
      assert.ok(!st.methodLabel.includes('冲突石'), `0 冲突石阶段不应标为冲突石升阶: ${st.methodLabel}`)
    }
  }

  // P2-2: P50 <= Mean <= P90 统计学单调性
  assert.ok(
    top.p50Chaos <= top.expectedChaos,
    `多阶段右偏分布必须满足 P50 (${top.p50Chaos}) <= Mean (${top.expectedChaos})`
  )
  assert.ok(
    top.p90Chaos >= top.expectedChaos,
    `多阶段分布必须满足 P90 (${top.p90Chaos}) >= Mean (${top.expectedChaos})`
  )

  // P2-2: R3 显式解析与 MC 误差收窄 (< 8%)
  const explicitAnalytical = top.stages.filter((s) => s.stageKind !== 'eldritch').reduce((s, x) => s + x.expectedChaos, 0)
  const resolvedSpecs = targets.map((t) => resolveExplicitTargetSpec(intlDataset, base, 86, t, PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset: intlDataset,
    base,
    itemLevel: 86,
    variant: top.startingVariant,
    targetSpecs: resolvedSpecs,
    priceMap: PRICE_MAP,
    baseCostChaos: top.baseCostChaos,
    trials: 600,
    seed: 20261224
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(explicitAnalytical - mc.meanChaos) / mc.meanChaos
  assert.ok(relErr < 0.08, `R3 显式解析 (${explicitAnalytical.toFixed(1)}C) vs MC (${mc.meanChaos.toFixed(1)}C) 相对误差 ${(relErr * 100).toFixed(2)}% 应 < 8%`)

  // P2-3: 常规操作量的非重铸/精华路线仍严格满足无高操作量误报；新 Top-1 递归重铸路线真实耗约 33 件白底与 ~1971 次改造，须诚实触发高操作量提示
  assert.equal(top.startingVariant.acquisitionMode, 'recombine-unpredictable')
  assert.ok(top.operationalFriction && top.operationalFriction.level === 'high', '递归重铸路线消耗大量白底与改造石，应诚实触发 operationalFriction')
  assert.ok(top.operationalFriction.maxBaseCount >= 20, `重铸路线白底数应 >= 20，实得 ${top.operationalFriction.maxBaseCount}`)
  assert.ok(top.operationalFriction.maxClickVolume >= 1000, `重铸路线点击量应 >= 1000，实得 ${top.operationalFriction.maxClickVolume}`)
  const nonRecombPlan = res.plans.find((p) => p.startingVariant?.acquisitionMode === 'clean')
  assert.ok(nonRecombPlan, '候选列表中应包含常规非重铸/精华路线')
  assert.equal(nonRecombPlan.operationalFriction, undefined, '常规操作量的非重铸/精华路线绝不可误触发高操作量警告')
})

test('[P2-1a] 负数值文案双符号拼接修复：+(-7—-6) -> (-7—-6) 且 R6 朱砂戒全程无 +(- 泄露', async () => {
  assert.equal(
    normalizeSimplifiedCnText('非吟唱技能的总魔力消耗 +(-7—-6)'),
    '非吟唱技能的总魔力消耗 (-7—-6)'
  )
  assert.equal(
    translateAffixFallback('Non-Channelling Skills have (-7—-6) to Total Mana Cost', { catalog: cnCatalog }),
    '非吟唱技能的总魔力消耗 (-7—-6)'
  )

  const base = findBaseByName('Vermillion Ring')
  const targets = [
    { modifierId: 'goal:93c30e3b0f2221b3', goalId: 'goal:93c30e3b0f2221b3', minTierId: 'tier:7869f3c3f73d01a2' },
    { modifierId: 'goal:b984fcb312d07b3f', goalId: 'goal:b984fcb312d07b3f', minTierId: 'goal-tier:tier:674605fd2631640a' },
    { modifierId: 'goal:741d8fffa0dc2048', goalId: 'goal:741d8fffa0dc2048', minTierId: 'tier:09edb8140c82eae0' },
    { modifierId: 'goal:8b6cfc3377fb4a12', goalId: 'goal:8b6cfc3377fb4a12', minTierId: 'tier:fcc3eb65de8e7549' },
    { modifierId: 'goal:f54886e2af02566c', goalId: 'goal:f54886e2af02566c', minTierId: 'tier:6fd8dc846de48e6f' }
  ]
  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 84, explicitTargets: targets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, maxPlans: 2 }
  )
  assert.equal(res.valid, true)
  const serialized = JSON.stringify(res.plans[0])
  assert.ok(!serialized.includes('+(-'), 'R6 规划文案绝不可出现 +(- 双符号拼接')
})

test('[P1-4] 智能实用比价（忽略工艺/古灵重查）与特殊功能底材异底提示（冥河腰带/朱砂戒等）', async (t) => {
  // 1. 特殊功能底材判定
  for (const name of ['Stygian Vise', 'Vermillion Ring', 'Bone Ring', 'Opal Ring', 'Crystal Belt', 'Blue Pearl Amulet', 'Two-Toned Boots']) {
    const info = describeSpecialFunctionalBase(name)
    assert.ok(info?.isSpecial && info.notice.includes('异底材参考'), `${name} 应命中特殊功能底材提示`)
    const clientInfo = resolveSpecialBaseNotice(name)
    assert.ok(clientInfo?.isSpecial && clientInfo.notice.includes('异底材参考'))
  }
  assert.equal(describeSpecialFunctionalBase('Royal Plate'), null, '普通防具底材不应误报特殊功能底材')

  // 2. R7 冥河腰带放宽同类别时带出「不含深渊插槽」提示；严格同底材时不带出
  const stygian = findBaseByName('Stygian Vise')
  const r7Targets = [
    { modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5' },
    { modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76', isCraftedOnSource: true }
  ]
  const strictStygian = synthesizeMarketQuoteRequest(intlDataset, {
    kind: 'finished',
    baseId: stygian.id,
    itemLevel: 86,
    exactBase: true,
    explicitTargets: r7Targets
  })
  assert.equal(strictStygian.ok, true)
  assert.equal(strictStygian.specialBaseNotice, undefined)

  const relaxedStygian = synthesizeMarketQuoteRequest(intlDataset, {
    kind: 'finished',
    baseId: stygian.id,
    itemLevel: 86,
    exactBase: false,
    explicitTargets: r7Targets
  })
  assert.equal(relaxedStygian.ok, true)
  assert.ok(relaxedStygian.specialBaseNotice?.notice?.includes('深渊插槽'))

  // 3. 实用比价：忽略工艺台词缀 + 忽略古灵隐式
  const practicalBelt = synthesizeMarketQuoteRequest(intlDataset, {
    kind: 'finished',
    baseId: stygian.id,
    itemLevel: 86,
    exactBase: true,
    ignoreCraftedTargets: true,
    explicitTargets: r7Targets
  })
  assert.equal(practicalBelt.ok, true)
  assert.equal(practicalBelt.practicalRelaxation?.omittedCraftedCount, 1)
  assert.ok(!practicalBelt.itemText.includes('(crafted)'), '忽略工艺词缀后合成文本不应再含工艺词缀')

  const royalPlate = findBaseByName('Royal Plate')
  const practicalArmor = synthesizeMarketQuoteRequest(intlDataset, {
    kind: 'finished',
    baseId: royalPlate.id,
    itemLevel: 86,
    exactBase: false,
    ignoreEldritchTargets: true,
    explicitTargets: [
      { modifierId: 'goal:48f3f55965424a87', goalId: 'goal:48f3f55965424a87', minTierId: 'tier:fee6fe950b63e6bc' }
    ],
    eldritchTargets: {
      exarch: { enabled: true, familyId: 'eldritch-family:13646c56fea254bc', tierId: 'eldritch-tier:6ddeb2266cf55e93', tier: 3 },
      eater: { enabled: true, familyId: 'eldritch-family:e106146ed364ba26', tierId: 'eldritch-tier:17a65614f92e31ff', tier: 3 }
    }
  })
  assert.equal(practicalArmor.ok, true)
  assert.equal(practicalArmor.practicalRelaxation?.omittedEldritchCount, 2)
  assert.ok(!practicalArmor.itemText.includes('Searing Exarch Item'))
  assert.ok(!practicalArmor.itemText.includes('Eater of Worlds Item'))

  // 4. CraftingMarketQuoteService 透传 practicalRelaxation & specialBaseNotice 且缓存键隔离
  const seenItemTexts = []
  const quoteSvc = new CraftingMarketQuoteService({
    getDataset: () => intlDataset,
    getPriceCheckService: () => ({
      quoteInstantMarket: async ({ itemText, exactBase }) => {
        seenItemTexts.push({ itemText, exactBase })
        return {
          ok: true,
          quoteStatus: itemText.includes('(crafted)') ? 'empty' : 'ok',
          statusMode: 'instant',
          exactBase,
          league: 'Covens',
          matchedTotal: itemText.includes('(crafted)') ? 0 : 3,
          referenceChaos: itemText.includes('(crafted)') ? null : 1144.5,
          referenceDivine: itemText.includes('(crafted)') ? null : 5,
          dcRate: DC_RATE,
          sampleCount: itemText.includes('(crafted)') ? 0 : 3,
          listings: [],
          tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/mock'
        }
      }
    }),
    getLeague: () => 'Covens',
    getServer: () => ({ id: 'international' }),
    minIntervalMs: 0
  })

  const fullRes = await quoteSvc.quote({ baseId: stygian.id, itemLevel: 86, exactBase: true, explicitTargets: r7Targets })
  assert.equal(fullRes.quoteStatus, 'empty')
  const pracRes = await quoteSvc.quote({ baseId: stygian.id, itemLevel: 86, exactBase: false, ignoreCraftedTargets: true, explicitTargets: r7Targets })
  assert.equal(pracRes.quoteStatus, 'ok')
  assert.equal(pracRes.referenceDivine, 5)
  assert.equal(pracRes.practicalRelaxation?.omittedCraftedCount, 1)
  assert.ok(pracRes.specialBaseNotice?.notice?.includes('深渊插槽'))
  assert.equal(seenItemTexts.length, 2, '完整查询与实用查询不得缓存串味')

  // 5. Store 联动校验（quotePracticalMarket / restoreFullMarketQuery / specialBaseRelaxedNotice）
  setActivePinia(createPinia())
  const store = useCraftOptimizerStore()
  const quotedPayloads = []
  const prevQuoteFn = electronApi.crafting.quoteOptimizerMarket
  electronApi.crafting.quoteOptimizerMarket = async (payload) => {
    quotedPayloads.push(payload)
    return {
      ok: true,
      quoteStatus: payload.ignoreCraftedTargets ? 'ok' : 'empty',
      exactBase: payload.exactBase,
      matchedTotal: payload.ignoreCraftedTargets ? 1 : 0,
      referenceDivine: payload.ignoreCraftedTargets ? 35 : null,
      referenceChaos: payload.ignoreCraftedTargets ? 8011.5 : null,
      dcRate: DC_RATE,
      practicalRelaxation: payload.ignoreCraftedTargets
        ? { active: true, ignoreCraftedTargets: true, ignoreEldritchTargets: false, omittedCraftedCount: 1, omittedEldritchCount: 0 }
        : { active: false, ignoreCraftedTargets: false, ignoreEldritchTargets: false, omittedCraftedCount: 0, omittedEldritchCount: 0 },
      listings: [
        { baseType: 'Leather Belt', chaosValue: 8011.5, priceAmount: 35, priceCurrency: 'divine', currencyLabel: '神圣石', summaryLines: [] }
      ],
      tradeUrl: ''
    }
  }
  t.after(() => {
    electronApi.crafting.quoteOptimizerMarket = prevQuoteFn
  })
  store.setBaseSelection({ id: stygian.id, name: 'Stygian Vise', displayName: '冥河腰带', itemClass: 'Belt' })
  store.draft.explicitTargets = [
    { id: 't1', modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5', affixType: 'prefix', enabled: true, pinned: true },
    { id: 't2', modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76', affixType: 'suffix', isCraftedOnSource: true, enabled: true, pinned: true }
  ]
  assert.equal(store.canUsePracticalMarketCompare, true)
  await store.quotePracticalMarket({ exactBase: false })
  assert.equal(store.isPracticalMarketActive, true)
  assert.equal(quotedPayloads.at(-1)?.ignoreCraftedTargets, true)
  assert.ok(store.specialBaseRelaxedNotice?.notice?.includes('深渊插槽'))
  await store.restoreFullMarketQuery()
  assert.equal(store.isPracticalMarketActive, false)
  assert.equal(quotedPayloads.at(-1)?.ignoreCraftedTargets, undefined)
})

test('[P2-3] 超高操作耗时/低流动性提示：R1 攻城斧（2,817 颗精华）透传 operationalFriction 结构化提示', async () => {
  const base = findBaseByName('Siege Axe')
  const targets = [
    { modifierId: 'goal:9bf2b8c3301b61fd', goalId: 'goal:9bf2b8c3301b61fd', minTierId: 'tier:1b1747bd77054cae' },
    { modifierId: 'goal:4ac3f84b1a676e43', goalId: 'goal:4ac3f84b1a676e43', minTierId: 'tier:1d67d4c5b1edfd00' },
    { modifierId: 'goal:4b563ab79e9fe8af', goalId: 'goal:4b563ab79e9fe8af', minTierId: 'tier:eacb1e2ffe57ab9f' },
    { modifierId: 'goal:b8a3193d97d4426a', goalId: 'goal:b8a3193d97d4426a', minTierId: 'tier:86af2ad27e230484' },
    { modifierId: 'goal:37b2927261037d70', goalId: 'goal:37b2927261037d70', minTierId: 'goal-tier:tier:192f4d82801ce635' }
  ]
  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 84, explicitTargets: targets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, maxPlans: 2 }
  )
  assert.equal(res.valid, true)
  const top = res.plans[0]
  assert.ok(top.operationalFriction, 'R1 需约 2,817 颗精华点击，应透传 operationalFriction')
  assert.ok(top.operationalFriction.summary.includes('高操作量提示'))
  assert.ok(top.operationalFriction.maxClickVolume > 1000)
})

test('[RT-P1-1] 全目录含 negatedMatchers 词缀极性反译 0 例门禁（cnCatalog + intlCatalog）', () => {
  const detectEnPol = (text) => {
    const t = String(text || '').toLowerCase()
    const pos = /\b(increased|more|faster|additional)\b/.test(t)
    const neg = /\b(reduced|less|slower)\b/.test(t)
    if (pos && !neg) return 'pos'
    if (neg && !pos) return 'neg'
    return null
  }
  const detectCnPol = (text) => {
    const t = String(text || '')
    const pos = /(提高|增加|加快|更快|额外|总增)/.test(t)
    const neg = /(降低|减少|减慢|更慢|总降)/.test(t)
    if (pos && !neg) return 'pos'
    if (neg && !pos) return 'neg'
    return null
  }

  const seenPatterns = new Set()
  const cnFlipped = []
  const intlFlipped = []

  for (const stat of Object.values(cnCatalog.stats || {})) {
    if (!stat?.negatedMatchers?.length) continue
    const allMatchers = [...(stat.matchers || []), ...(stat.negatedMatchers || [])]
    for (const m of allMatchers) {
      const en = String(typeof m === 'string' ? m : (m?.string || '')).trim()
      if (!en || /[\u3400-\u9fff]/u.test(en)) continue
      const enPol = detectEnPol(en)
      if (!enPol || seenPatterns.has(en)) continue
      seenPatterns.add(en)
      const sample = en.replace(/#/g, '10')
      const outCn = translateAffixFallback(sample, { catalog: cnCatalog })
      const outIntl = translateAffixFallback(sample, { catalog: intlCatalog })
      const cnPol = detectCnPol(outCn)
      const intlPol = detectCnPol(outIntl)
      if (cnPol && cnPol !== enPol) cnFlipped.push({ sample, outCn })
      if (intlPol && intlPol !== enPol) intlFlipped.push({ sample, outIntl })
    }
  }

  assert.ok(seenPatterns.size > 3000, `应覆盖全量极性词缀（当前 ${seenPatterns.size} 条）`)
  assert.equal(cnFlipped.length, 0, `cnCatalog 不应存在极性反译：${JSON.stringify(cnFlipped.slice(0, 5))}`)
  assert.equal(intlFlipped.length, 0, `intlCatalog 不应存在极性反译：${JSON.stringify(intlFlipped.slice(0, 5))}`)

  // 逐条核验红队点名的 8 条高频正反词缀
  const exactChecks = [
    ['15% increased Flask Charges used', /(提高|增加)/, /(降低|减少)/],
    ['10% increased Elemental Resistances', /(提高|增加)/, /(降低|减少)/],
    ['Socketed Gems have 10% reduced Reservation Efficiency', /(降低|减少)/, /(提高|增加)/],
    ['10% reduced Totem Placement speed', /(降低|减少|减慢)/, /(提高|增加|加快)/],
    ['Players have 10% more Area of Effect', /(总增|提高|增加|更多)/, /(总降|降低|减少|更少)/],
    ['10% reduced Mana Burn rate', /(降低|减少|减慢)/, /(提高|增加|加快)/],
    ['5% increased Action Speed', /(加快|提高|增加)/, /(减慢|降低|减少)/],
    ['5% reduced Action Speed', /(减慢|降低|减少)/, /(加快|提高|增加)/]
  ]
  for (const [line, mustMatch, mustNotMatch] of exactChecks) {
    for (const [label, cat] of [['cnCatalog', cnCatalog], ['intlCatalog', intlCatalog]]) {
      const out = translateAffixFallback(line, { catalog: cat })
      assert.match(out, mustMatch, `${label} 译文应保持正确极性: ${line} -> ${out}`)
      assert.doesNotMatch(out, mustNotMatch, `${label} 译文不得出现相反极性: ${line} -> ${out}`)
    }
  }
})

test('[RT-P1-2] 前后端实用比价契约非 Mock 联调：纯自然目标（即使推荐路线含工艺收尾）绝不虚报已忽略工艺词缀', async (t) => {
  const stygian = findBaseByName('Stygian Vise')
  const quoteSvc = new CraftingMarketQuoteService({
    getDataset: () => intlDataset,
    getPriceCheckService: () => ({
      quoteInstantMarket: async ({ exactBase }) => ({
        ok: true,
        quoteStatus: 'ok',
        statusMode: 'instant',
        exactBase,
        league: 'Covens',
        matchedTotal: 2,
        referenceChaos: 457.8,
        referenceDivine: 2,
        dcRate: DC_RATE,
        sampleCount: 2,
        listings: [
          { baseType: 'Stygian Vise', chaosValue: 457.8, priceAmount: 2, priceCurrency: 'divine', currencyLabel: '神圣石', summaryLines: [] }
        ],
        tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/mock-rt-p1-2'
      })
    }),
    getLeague: () => 'Covens',
    getServer: () => ({ id: 'international' }),
    minIntervalMs: 0
  })

  setActivePinia(createPinia())
  const store = useCraftOptimizerStore()
  const prevQuoteFn = electronApi.crafting.quoteOptimizerMarket
  electronApi.crafting.quoteOptimizerMarket = (payload) => quoteSvc.quote(payload)
  t.after(() => {
    electronApi.crafting.quoteOptimizerMarket = prevQuoteFn
  })

  store.setBaseSelection({ id: stygian.id, name: 'Stygian Vise', displayName: '冥河腰带', itemClass: 'Belt' })
  // 纯自然目标（无 crafted 目标），但模拟方案结果包含 bench finish 阶段
  store.draft.explicitTargets = [
    { id: 'n1', modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5', affixType: 'prefix', enabled: true, pinned: true },
    { id: 'n2', modifierId: 'goal:2a1e8de1ef1756af', goalId: 'goal:2a1e8de1ef1756af', minTierId: 'tier:4dd1662dcbf3d220', affixType: 'suffix', enabled: true, pinned: true }
  ]
  store.result = {
    valid: true,
    plans: [{
      id: 'plan-with-bench',
      stages: [{ kind: 'finish', id: 'bench-finish', resources: [{ resourceId: 'currency:chaos', amount: 4 }] }]
    }]
  }

  assert.equal(store.hasPracticalCraftedTargets, false, '纯自然目标不得因 topPlan 含工艺收尾而误判为可忽略工艺词缀')
  assert.equal(store.canUsePracticalMarketCompare, false)

  // 即便强制调用 quotePracticalMarket({ ignoreCrafted: true })，后端返回 omittedCraftedCount === 0 & active === false，前端不得虚报
  await store.quotePracticalMarket({ ignoreCrafted: true, ignoreEldritch: false, exactBase: true })
  assert.equal(store.marketQuote?.practicalRelaxation?.active, false)
  assert.equal(store.marketQuote?.practicalRelaxation?.omittedCraftedCount, 0)
  assert.equal(store.isPracticalMarketActive, false, '后端未实际忽略任何词缀时前端不得显示实用比价生效')
  assert.equal(store.practicalSelfAddChaos, 0, '未实际忽略任何词缀时自补成本应为 0')

  // 换成真实工艺目标后，前后端一致生效
  store.draft.explicitTargets = [
    ...store.draft.explicitTargets,
    { id: 'c1', modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76', affixType: 'suffix', isCraftedOnSource: true, enabled: true, pinned: true }
  ]
  assert.equal(store.hasPracticalCraftedTargets, true)
  await store.quotePracticalMarket({ ignoreCrafted: true, ignoreEldritch: false, exactBase: true })
  assert.equal(store.marketQuote?.practicalRelaxation?.active, true)
  assert.equal(store.marketQuote?.practicalRelaxation?.omittedCraftedCount, 1)
  assert.equal(store.isPracticalMarketActive, true)
})

test('[RT-P1-3] 匹配池模式同步支持 ignoreCraftedTargets: true：过滤可选工艺词并安全下调 optionalMinCount', () => {
  const stygian = findBaseByName('Stygian Vise')
  // 场景 A：后缀池 3 选 2（2 自然 + 1 工艺），忽略工艺后保留 2 个自然词且 minCount 从 2 降为 1
  const synthA = synthesizeMarketQuoteRequest(intlDataset, {
    baseId: stygian.id,
    itemLevel: 86,
    exactBase: true,
    ignoreCraftedTargets: true,
    explicitTargets: [
      { modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5', affixType: 'prefix', pinned: true },
      { modifierId: 'goal:2a1e8de1ef1756af', goalId: 'goal:2a1e8de1ef1756af', minTierId: 'tier:4dd1662dcbf3d220', affixType: 'suffix', poolId: 'pool-s', pinned: false },
      { modifierId: 'goal:f60d9009d8df56ee', goalId: 'goal:f60d9009d8df56ee', minTierId: 'tier:74c2f92af60b835c', affixType: 'suffix', poolId: 'pool-s', pinned: false },
      { modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76', affixType: 'suffix', poolId: 'pool-s', pinned: false }
    ],
    targetPools: [
      { id: 'pool-s', side: 'suffix', targetCount: 2 }
    ]
  })
  assert.equal(synthA.ok, true)
  assert.equal(synthA.practicalRelaxation?.active, true)
  assert.equal(synthA.practicalRelaxation?.omittedCraftedCount, 1)
  assert.equal(synthA.statCountGroups.length, 1, '剩余 2 个自然词应保留有效的 COUNT 查询组')
  assert.equal(synthA.statCountGroups[0].side, 'suffix')
  assert.equal(synthA.statCountGroups[0].entries.length, 2)
  assert.equal(synthA.statCountGroups[0].minCount, 1, '剔除 1 条可选工艺词后 optionalMinCount 应从 2 下调为 1')
  assert.ok(!synthA.itemText.includes('(crafted)'), '工艺词不应残留到 itemText 中')

  // 场景 B：后缀池 2 选 1（1 自然 + 1 工艺），忽略工艺后 minCount 归零，不发送无效的 minCount=0 查询组
  const synthB = synthesizeMarketQuoteRequest(intlDataset, {
    baseId: stygian.id,
    itemLevel: 86,
    exactBase: true,
    ignoreCraftedTargets: true,
    explicitTargets: [
      { modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5', affixType: 'prefix', pinned: true },
      { modifierId: 'goal:2a1e8de1ef1756af', goalId: 'goal:2a1e8de1ef1756af', minTierId: 'tier:4dd1662dcbf3d220', affixType: 'suffix', poolId: 'pool-s', pinned: false },
      { modifierId: 'goal:ed7fc33aab40f333', goalId: 'goal:ed7fc33aab40f333', minTierId: 'goal-tier:tier:4525bf03474cea76', affixType: 'suffix', poolId: 'pool-s', pinned: false }
    ],
    targetPools: [
      { id: 'pool-s', side: 'suffix', targetCount: 1 }
    ]
  })
  assert.equal(synthB.ok, true)
  assert.equal(synthB.practicalRelaxation?.omittedCraftedCount, 1)
  assert.equal((synthB.statCountGroups || []).length, 0, '下调归零后不得发送无效 COUNT 组')
})

test('[RT-P2-1] 特殊功能底材异底提示按真实返回挂单 baseType 判定：同底不误报、异底准确提示', async (t) => {
  const stygian = findBaseByName('Stygian Vise')
  const summary = computeInstantMarketQuoteSummary([
    {
      id: 'l-same',
      listing: { price: { amount: 2, currency: 'divine' }, account: { name: 'seller-a' } },
      item: { ilvl: 86, baseType: 'Stygian Vise', explicitMods: ['+110 to maximum Life'] }
    },
    {
      id: 'l-other',
      listing: { price: { amount: 1, currency: 'divine' }, account: { name: 'seller-b' } },
      item: { ilvl: 86, baseType: 'Leather Belt', explicitMods: ['+110 to maximum Life'] }
    }
  ], { dcRate: DC_RATE, serverMode: 'international', catalog: intlCatalog })
  assert.equal(summary.listings[0].baseType, 'Leather Belt')
  assert.equal(summary.listings[1].baseType, 'Stygian Vise')

  const makeSvc = (listings) => new CraftingMarketQuoteService({
    getDataset: () => intlDataset,
    getPriceCheckService: () => ({
      quoteInstantMarket: async ({ exactBase }) => ({
        ok: true,
        quoteStatus: 'ok',
        statusMode: 'instant',
        exactBase,
        league: 'Covens',
        matchedTotal: listings.length,
        referenceChaos: listings[0]?.chaosValue ?? null,
        referenceDivine: listings[0] ? Number((listings[0].chaosValue / DC_RATE).toFixed(2)) : null,
        dcRate: DC_RATE,
        sampleCount: listings.length,
        listings,
        tradeUrl: 'https://www.pathofexile.com/trade/search/Covens/mock-base'
      })
    }),
    getLeague: () => 'Covens',
    getServer: () => ({ id: 'international' }),
    minIntervalMs: 0
  })

  const targets = [
    { modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5' }
  ]

  // 全部返回 Stygian Vise（即使 exactBase: false）：不误报异底提示
  const sameBaseRes = await makeSvc([
    { id: '1', baseType: 'Stygian Vise', chaosValue: 457.8, priceAmount: 2, priceCurrency: 'divine', currencyLabel: '神圣石', summaryLines: [] }
  ]).quote({ baseId: stygian.id, itemLevel: 86, exactBase: false, explicitTargets: targets })
  assert.equal(sameBaseRes.specialBaseNotice ?? null, null, '放宽搜索全部命中 Stygian Vise 时不得误报不含深渊插槽')

  // 返回结果含 Leather Belt：正确提示异底材
  const diffBaseRes = await makeSvc([
    { id: '2', baseType: 'Leather Belt', chaosValue: 180, priceAmount: 0.79, priceCurrency: 'divine', currencyLabel: '神圣石', summaryLines: [] }
  ]).quote({ baseId: stygian.id, itemLevel: 86, exactBase: false, explicitTargets: targets })
  assert.ok(diffBaseRes.specialBaseNotice?.notice?.includes('深渊插槽'))

  // Store 侧同步校验
  setActivePinia(createPinia())
  const store = useCraftOptimizerStore()
  const prevQuoteFn = electronApi.crafting.quoteOptimizerMarket
  t.after(() => {
    electronApi.crafting.quoteOptimizerMarket = prevQuoteFn
  })
  store.setBaseSelection({ id: stygian.id, name: 'Stygian Vise', displayName: '冥河腰带', itemClass: 'Belt' })
  store.draft.explicitTargets = [
    { id: 't1', modifierId: 'goal:af136a5fe7568590', goalId: 'goal:af136a5fe7568590', minTierId: 'tier:ab1fbb7e3485b7b5', affixType: 'prefix', enabled: true, pinned: true }
  ]

  electronApi.crafting.quoteOptimizerMarket = async () => sameBaseRes
  await store.quoteFinishedMarket({ exactBase: false })
  assert.equal(store.specialBaseRelaxedNotice, null, 'Store 在全同底挂单下不得误报异底提示')

  electronApi.crafting.quoteOptimizerMarket = async () => diffBaseRes
  await store.quoteFinishedMarket({ exactBase: false })
  assert.ok(store.specialBaseRelaxedNotice?.notice?.includes('深渊插槽'))
})

test('[RT-P2-2] 补齐涂油中文兜底（Allocates Beef）与通货缩写别名（exalt / div / c）', () => {
  const beefCn = translateAffixFallback('Allocates Beef', { catalog: intlCatalog })
  assert.ok(beefCn.startsWith('配置 '), `Allocates Beef 应译为 配置 <中文名>，实际: ${beefCn}`)
  assert.ok(!/Beef/i.test(beefCn), `Allocates Beef 不得残留英文，实际: ${beefCn}`)
  assert.match(beefCn, /[\u3400-\u9fff]{2,}/u)

  const summary = computeInstantMarketQuoteSummary([
    {
      id: 'ex-1',
      listing: { price: { amount: 5, currency: 'exalt' }, account: { name: 'seller-ex' } },
      item: { ilvl: 84, baseType: 'Onyx Amulet', enchantMods: ['Allocates Beef'] }
    },
    {
      id: 'div-1',
      listing: { price: { amount: 2, currency: 'div' }, account: { name: 'seller-div' } },
      item: { ilvl: 84, baseType: 'Onyx Amulet', explicitMods: ['+70 to maximum Life'] }
    },
    {
      id: 'c-1',
      listing: { price: { amount: 45, currency: 'c' }, account: { name: 'seller-c' } },
      item: { ilvl: 84, baseType: 'Onyx Amulet', explicitMods: ['+70 to maximum Life'] }
    }
  ], {
    dcRate: DC_RATE,
    serverMode: 'international',
    catalog: intlCatalog,
    currencyLabels: { exalt: 'Exalted Orb', div: 'Divine Orb', c: 'Chaos Orb' }
  })

  const byId = new Map(summary.listings.map((item) => [item.id, item]))
  assert.equal(byId.get('ex-1')?.currencyLabel, '崇高石', 'exalt 别名应汉化为 崇高石')
  assert.equal(byId.get('div-1')?.currencyLabel, '神圣石', 'div 别名应汉化为 神圣石')
  assert.equal(byId.get('c-1')?.currencyLabel, '混沌石', 'c 别名应汉化为 混沌石')
  const enchantLine = byId.get('ex-1')?.summaryLines?.find((l) => l.startsWith('[附魔]')) || ''
  assert.ok(enchantLine.includes('配置 ') && !/Beef/i.test(enchantLine), `附魔行应完全中文化: ${enchantLine}`)
})

test('[RT-P2-3] 重铸供体 joint-roll 透传 expectedAttempts（供 MC 自适应放宽迭代上限）', async () => {
  const base = findBaseByName('Archon Kite Shield')
  const variant = { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] }
  const targets = [
    { modifierId: 'goal:113d632768d5d73f', goalId: 'goal:113d632768d5d73f', minTierId: 'tier:d91b5ea73f4699c6' },
    { modifierId: 'goal:e18682ccad1f4d7c', goalId: 'goal:e18682ccad1f4d7c', minTierId: 'tier:2db52b70957a1b7b' },
    { modifierId: 'goal:173a76f2964693e8', goalId: 'goal:173a76f2964693e8', minTierId: 'tier:fc4c7f0df2dec6fe' },
    { modifierId: 'goal:824333fe445143a2', goalId: 'goal:824333fe445143a2', minTierId: 'tier:b085e608c94743e2' }
  ]
  const res = await optimizeFinishedEquipment(
    { baseId: base.id, itemLevel: 86, variant, explicitTargets: targets },
    intlDataset,
    PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true, maxPlans: 5 }
  )
  assert.equal(res.valid, true)
  const recombPlans = res.plans.filter((p) => ['recombine-predictable', 'recombine-unpredictable'].includes(p.policy?.kind))
  assert.ok(recombPlans.length >= 1, '应生成跨侧 2P+2S 重铸台路线')
  const collectJointRollDonors = (pol, acc = []) => {
    if (!pol || typeof pol !== 'object') return acc
    if (pol.kind === 'joint-roll') acc.push(pol)
    if (pol.prepA) collectJointRollDonors(pol.prepA, acc)
    if (pol.prepB) collectJointRollDonors(pol.prepB, acc)
    return acc
  }
  const jointRollDonors = recombPlans.flatMap((p) => collectJointRollDonors(p.policy))
  assert.ok(jointRollDonors.length >= 1, '重铸台路线中应包含稀有 joint-roll 供体策略')
  for (const pol of jointRollDonors) {
    assert.ok(
      Number.isFinite(pol.expectedAttempts) && pol.expectedAttempts > 0,
      `重铸供体 joint-roll 必须透传 expectedAttempts > 0，实际: ${pol.expectedAttempts}`
    )
  }
})
