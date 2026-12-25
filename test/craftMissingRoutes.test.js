import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createPinia, setActivePinia } from 'pinia'

import { electronApi } from '../src/api/electron.js'
import { useCraftOptimizerStore } from '../src/domains/crafting/craftOptimizerStore.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import {
  EXCLUSIVE_POOL_CATEGORIES,
  RECOMBINATOR_EXCLUSIVE_MODEL_NOTE,
  analyzeUnpredictableRecombine,
  classifyExclusiveModifier,
  executeUnpredictableRecombine
} from '../electron/modules/crafting/recombinatorEngine.js'
import { evaluateGoalSpec, normalizeGoalSpec } from '../electron/modules/crafting/planner/goalSpec.js'
import { CraftingService } from '../electron/modules/crafting/service.js'
import {
  generateRecombinatorStageCandidates,
  selectExclusiveBenchPadsForBase
} from '../electron/modules/crafting/planner/recombinatorPlanner.js'
import {
  HARVEST_LESS_MULTIPLIER,
  HARVEST_MORE_MULTIPLIER,
  HARVEST_TENDENCY_MODEL_CONFIG,
  getHarvestTendencyUncertainty
} from '../electron/modules/crafting/harvestRules.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { listManualHarvestCrafts } from '../electron/modules/crafting/manual/harvest.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import {
  evaluatePoolResistanceSwapOption,
  resolveExplicitTargetSpec
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import { computeExactRareRollDistribution } from '../electron/modules/crafting/planner/exactRollMath.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'
import {
  CraftingPriceService,
  OPTIMIZER_CORE_BEAST_TRADE_SPECS,
  buildCapturedBeastTradeItemText,
  buildPlanPricingContext,
  normalizeCnSnapshotPrices
} from '../electron/modules/crafting/priceService.js'
import { CnPriceDbProvider } from '../electron/modules/cnPriceDb/cnPriceDbProvider.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { CraftingMarketQuoteService } from '../electron/modules/crafting/marketQuoteService.js'
import {
  sanitizeExplicitTargetsPoolFields,
  sanitizeTargetPoolsPayload
} from '../electron/modules/ipc/craftingSanitizers.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'

const CN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
)
const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildPriceMap() {
  const raw = {
    'currency:chaos': 1,
    'currency:divine': 200,
    'currency:exalted': 15,
    'currency:foulborn-exalted': 45,
    'currency:foulborn-regal': 15,
    'currency:foulborn-augmentation': 8,
    'currency:annulment': 8,
    'currency:alteration': 0.15,
    'currency:augmentation': 0.05,
    'currency:transmutation': 0.05,
    'currency:regal': 0.6,
    'currency:alchemy': 0.2,
    'currency:scouring': 0.5,
    'currency:blessed': 0.5,
    'currency:sacred': 50,
    'currency:fracturing': 800,
    'currency:veiled-chaos-orb': 45,
    'currency:veiled-exalted-orb': 900,
    'currency:orb-of-dominance': 350,
    'currency:awakeners-orb': 280,
    'currency:orb-of-conflict': 95,
    'currency:eldritch-chaos': 35,
    'currency:eldritch-exalted': 18,
    'currency:eldritch-annulment': 22,
    'currency:lesser-eldritch-ember': 0.6,
    'currency:greater-eldritch-ember': 1.8,
    'currency:grand-eldritch-ember': 7,
    'currency:exceptional-eldritch-ember': 45,
    'currency:lesser-eldritch-ichor': 0.6,
    'currency:greater-eldritch-ichor': 1.8,
    'currency:grand-eldritch-ichor': 7,
    'currency:exceptional-eldritch-ichor': 45,
    'currency:crusader-exalted': 120,
    'currency:redeemer-exalted': 110,
    'currency:hunter-exalted': 180,
    'currency:warlord-exalted': 115,
    'resource:harvest:wild-crystallised-lifeforce': 0.02,
    'resource:harvest:vivid-crystallised-lifeforce': 0.025,
    'resource:harvest:primal-crystallised-lifeforce': 0.02,
    'resource:harvest:sacred-crystallised-lifeforce': 140,
    'beast:wild-bristle-matron': 85,
    'beast:craicic-chimeral': 110,
    'beast:farric-wolf-alpha': 55,
    'beast:farric-lynx-alpha': 40,
    'beast:farrul-first-of-the-plains': 60,
    'beast:fenumus-first-of-the-night': 55,
    'beast:saqawal-first-of-the-sky': 35,
    'beast:craiceann-first-of-the-deep': 30,
    'resonator:primitive': 1.5,
    'resonator:potent': 3.5,
    'resonator:powerful': 8,
    'resonator:prime': 45
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          raw[`essence:${tier.sourceItem.id}`] = t >= 8 ? 40 : t === 7 ? 10 : t === 6 ? 3 : 1
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in raw)) {
          raw[c.resourceId] = c.resourceId === 'fossil:faceted' ? 150 : 5
        }
      }
    }
  }
  return buildPlanPricingContext({
    records: Object.entries(raw).map(([resourceId, chaosValue]) => ({
      resourceId,
      chaosValue,
      valid: true,
      source: 'cn-price-db'
    })),
    dcRate: 200,
    overrides: {}
  }).priceMap
}

const prices = buildPriceMap()

// =========================================================================
// 1. 重铸台（3.30 合成器）跨来源独占池分类 + 多轮独占垫词路线 + 独立 MC 验真
// =========================================================================
test('1.1 重铸台 3.30 跨词缀来源独占池分类（P0-2 回归）：严禁把普通工艺与 1/2 局部锁词误判为独占垫词', () => {
  assert.ok(Object.keys(EXCLUSIVE_POOL_CATEGORIES).length >= 10)
  assert.ok(RECOMBINATOR_EXCLUSIVE_MODEL_NOTE.includes('每侧'))

  // 明确独占项
  const metaFull = classifyExclusiveModifier({ metaCraft: true, source: 'crafted', goalId: 'meta:multimod', text: '可以拥有最多 3 个工艺词缀' }, dataset)
  assert.equal(metaFull.poolCategory, 'crafted-meta')
  assert.equal(metaFull.isExclusive, true)
  assert.equal(metaFull.usableForPadding, false, '3.26+ 严禁再用多大师叠加垫词')

  const junVeiled = classifyExclusiveModifier({ source: 'crafted', hover: '?s=Data%5CMods%2FJunMaster2Life' }, dataset)
  assert.equal(junVeiled.poolCategory, 'crafted-veiled')
  assert.equal(junVeiled.isExclusive, true)
  assert.equal(junVeiled.usableForPadding, true)

  // P0-2 硬性守卫：普通工艺（属性/抗性/低阶生命/无法增助战吼）与 1/2 局部锁词在 3.30 实机均为非独占，严禁用于垫词！
  const ordinaryStr = classifyExclusiveModifier({ source: 'crafted', hover: '?s=Data%5CMods%2FEinharMasterStrength2', groupId: 'Strength' }, dataset)
  assert.equal(ordinaryStr.poolCategory, 'crafted-bench')
  assert.equal(ordinaryStr.isExclusive, false, '3.30 普通属性工艺必须为非独占')
  assert.equal(ordinaryStr.usableForPadding, false)

  const ordinaryLife = classifyExclusiveModifier({ source: 'crafted', hover: '?s=Data%5CMods%2FHelenaMasterIncreasedLife1', groupId: 'IncreasedLife' }, dataset)
  assert.equal(ordinaryLife.isExclusive, false, '3.30 最低阶生命工艺(+15-25)必须为非独占')
  assert.equal(ordinaryLife.usableForPadding, false)

  const partialLock = classifyExclusiveModifier({ metaCraft: true, source: 'crafted', goalId: 'meta:lock-2-prefixes', text: '2 个前缀不能改变' }, dataset)
  assert.equal(partialLock.isExclusive, false, '3.30 1/2 局部锁词必须为非独占')
  assert.equal(partialLock.usableForPadding, false)

  assert.equal(classifyExclusiveModifier({ source: 'essence' }, dataset).poolCategory, 'essence')
  assert.equal(classifyExclusiveModifier({ source: 'delve' }, dataset).poolCategory, 'delve')
  assert.equal(classifyExclusiveModifier({ source: 'incursion' }, dataset).poolCategory, 'incursion')
  assert.equal(classifyExclusiveModifier({ veiled: true, source: 'veiled' }, dataset).poolCategory, 'veiled')
  assert.equal(classifyExclusiveModifier({ source: 'beast', text: '赋予 20 级 猫之势' }, dataset).poolCategory, 'beast')
  assert.equal(classifyExclusiveModifier({ source: 'natural', tierName: '尊崇 T0', hover: 'Maven' }, dataset).poolCategory, 'elevated')
  assert.equal(classifyExclusiveModifier({ source: 'drop-only' }, dataset).poolCategory, 'drop-only')

  const nat = classifyExclusiveModifier({ source: 'natural', weight: 1000, text: '+100 最大生命' }, dataset)
  assert.equal(nat.isExclusive, false)
  assert.equal(nat.usableForPadding, false)
})

test('1.2 重铸台 3.26~3.30 实机规则回归（P0-1 & P0-2）：掷槽前每侧上限 1 条独占入池 + 禁 3.25 multimod 垫词 + 3000 次独立 MC 对齐', () => {
  const esChest = dataset.bases.find((b) =>
    b.itemClass === 'BodyArmour'
    && b.allowedVariants.includes('normal')
    && b.tags.includes('int_armour')
    && !b.tags.includes('str_armour')
    && !b.tags.includes('dex_armour')
  )
  assert.ok(esChest, '应找到纯护盾胸甲底材')

  const mods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === esChest.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.influences.length === 0
  )
  const pctEs = mods.find((m) => m.groupId === 'DefencesPercent')
  const flatEs = mods.find((m) => m.groupId === 'BaseLocalDefences')
  assert.ok(pctEs && flatEs)

  // A) selectExclusiveBenchPadsForBase 选出的全部垫词必须 100% 为辛迪加独占工艺（crafted-veiled），绝不含普通属性/抗性/低阶生命
  const padCatalog = selectExclusiveBenchPadsForBase(dataset, esChest, 86, new Set([pctEs.groupId, flatEs.groupId]), prices)
  assert.ok(padCatalog && (padCatalog.prefixPads.length > 0 || padCatalog.suffixPads.length > 0))
  for (const pad of [...padCatalog.prefixPads, ...padCatalog.suffixPads]) {
    assert.equal(pad.poolCategory, 'crafted-veiled', `垫词池严禁混入非辛迪加普通工艺: ${pad.text} (${pad.groupId})`)
    assert.equal(pad.isVeiledBench, true)
    assert.match(String(pad.option?.hover || ''), /JunMaster|Veiled/i)
  }

  // B) 3.26~3.30 核心物理校验：前缀输入 2 自然 + 3 辛迪加独占词（总 5 条），
  // 掷槽前每侧最多仅 1 条独占词入池，实际 poolSize 必须被裁为 3（抽 3 词概率 6%，绝非 5 词表的 57%！）
  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const makeExclPref = (idx) => ({
    groupId: `JunExclPadP_${idx}`,
    modifierId: `jun:p:${idx}`,
    tierId: `jun:p:${idx}`,
    affixType: 'prefix',
    source: 'crafted',
    hover: `?s=Data%5CMods%2FJunMaster2Pad${idx}`,
    weight: 1000,
    text: `辛迪加垫词${idx}`
  })
  const itemA = {
    baseId: esChest.id,
    base: esChest,
    itemLevel: 86,
    variant: normalVar,
    state: {
      rarity: 'rare', corrupted: false, mirrored: false, split: false, influences: [],
      prefixes: [
        { _modifier: pctEs, _tier: pctEs.tiers[0], groupId: pctEs.groupId, modifierId: pctEs.id, tierId: pctEs.tiers[0].id, affixType: 'prefix', source: 'natural' },
        makeExclPref(1),
        makeExclPref(2)
      ],
      suffixes: [],
      meta: {}
    }
  }
  const itemB = {
    baseId: esChest.id,
    base: esChest,
    itemLevel: 86,
    variant: normalVar,
    state: {
      rarity: 'rare', corrupted: false, mirrored: false, split: false, influences: [],
      prefixes: [
        { _modifier: flatEs, _tier: flatEs.tiers[0], groupId: flatEs.groupId, modifierId: flatEs.id, tierId: flatEs.tiers[0].id, affixType: 'prefix', source: 'natural' },
        makeExclPref(3)
      ],
      suffixes: [],
      meta: {}
    }
  }
  const ana330 = analyzeUnpredictableRecombine(dataset, itemA, itemB, {
    outcomeClassifier: ({ prefixes }) => {
      const nat = prefixes.filter((e) => e.affix.source === 'natural')
      return nat.length === 2 ? 'both-nat' : 'other'
    }
  })
  assert.equal(ana330.valid, true)
  // 若按 3.25 旧漏洞（poolSize=5）p(3槽)=57%，按 3.26~3.30（poolSize=3）p(3槽)=6%！
  const p3Slots = ana330.sideCountDistributions.prefix[3] || 0
  assert.ok(p3Slots >= 0.04 && p3Slots <= 0.08, `3.26~3.30 掷槽前每侧最多 1 条独占入池（poolSize=3），3槽概率应约 6%，实测 ${(p3Slots * 100).toFixed(2)}%`)
  let mcBothNat = 0
  let mc3Slots = 0
  const TRIALS = 3000
  let sRng = 20263301
  const rng = () => {
    sRng = (sRng + 0x6d2b79f5) >>> 0
    let x = Math.imul(sRng ^ (sRng >>> 15), 1 | sRng)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  for (let i = 0; i < TRIALS; i += 1) {
    const out = executeUnpredictableRecombine(dataset, itemA, itemB, rng)
    assert.equal(out.ok, true)
    if (out.state.prefixes.length === 3) mc3Slots += 1
    if (out.state.prefixes.filter((a) => a.source === 'natural').length === 2) mcBothNat += 1
  }
  const anaBothNat = ana330.classifiedProbabilities['both-nat'] || 0
  const mcBothNatRate = mcBothNat / TRIALS
  console.log(`[1.2 重铸台 3.30 每侧上限1独占] 解析双自然=${(anaBothNat * 100).toFixed(2)}% vs MC(3000)=${(mcBothNatRate * 100).toFixed(2)}% | p(3槽)=${(p3Slots * 100).toFixed(2)}% vs MC=${(mc3Slots / TRIALS * 100).toFixed(2)}%`)
  assert.ok(Math.abs(anaBothNat - mcBothNatRate) < 0.025, '3.30 掷槽前独占裁剪解析与 3000 次 MC 必须误差 < 2.5%')

  // C) 规划器严禁再生成 3.25 multimod-double 路线，且 validatePolicyLegality 必须拦截已废除机制与非独占普通工艺垫词
  const targets = [
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: pctEs, minTierId: pctEs.tiers[0].id }),
    buildExplicitTargetEntry(dataset, esChest, 86, { modifier: flatEs, minTierId: flatEs.tiers[0].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, esChest, 86, t, prices))
  const cands = generateRecombinatorStageCandidates({
    dataset,
    base: esChest,
    itemLevel: 86,
    variant: normalVar,
    targetSpecs: specs,
    priceMap: prices,
    baseCostOverrides: { cleanBaseChaos: 5 },
    modeFilter: 'unpredictable',
    topN: 10
  })
  assert.equal(cands.some((c) => c.exclusivePaddingInfo?.mode === 'multimod-double'), false, '严禁生成已废除的 3.25 multimod-double 路线')
  for (const c of cands) {
    const leg = validatePolicyLegality(c.policy, dataset, esChest, 86, normalVar)
    assert.equal(leg.legal, true, `所有生成路线必须合法: ${leg.violations.join('; ')}`)
  }
  const fakeLegacyMultimodPolicy = {
    ...cands[0].policy,
    exclusivePadding: { mode: 'multimod-double', donorA: { useMultimod: true, pads: [] }, donorB: { useMultimod: true, pads: [] } }
  }
  assert.equal(validatePolicyLegality(fakeLegacyMultimodPolicy, dataset, esChest, 86, normalVar).legal, false, 'validatePolicyLegality 必须拦截 3.25 multimod-double')
  const fakeOrdinaryPadPolicy = {
    ...cands[0].policy,
    exclusivePadding: {
      mode: 'single-craft',
      donorA: { useMultimod: false, pads: [{ groupId: 'Strength', text: '+(15-20) 力量', option: { hover: '?s=Data%5CMods%2FHelenaMasterStrength1' } }] },
      donorB: null
    }
  }
  assert.equal(validatePolicyLegality(fakeOrdinaryPadPolicy, dataset, esChest, 86, normalVar).legal, false, 'validatePolicyLegality 必须拦截普通非独占工艺垫词')
})

// =========================================================================
// 2. 花园「重铸，更可能/更不可能保留相同词缀」：集中常量 + UI 提示 + MC 验真
// =========================================================================
test('2.1 花园同类倾向倍率集中配置常量、来源注释与手动模拟 UI 悬停提示透传', () => {
  assert.equal(HARVEST_MORE_MULTIPLIER, HARVEST_TENDENCY_MODEL_CONFIG.moreLikelyMultiplier)
  assert.equal(HARVEST_LESS_MULTIPLIER, HARVEST_TENDENCY_MODEL_CONFIG.lessLikelyMultiplier)
  assert.ok(HARVEST_TENDENCY_MODEL_CONFIG.sourceLabel.length > 0)
  assert.ok(HARVEST_TENDENCY_MODEL_CONFIG.uncertaintyNote.includes('官方未公开'))

  const uncMore = getHarvestTendencyUncertainty('reforge_more_likely')
  const uncLess = getHarvestTendencyUncertainty('reforge_less_likely')
  assert.ok(uncMore.note.includes(String(HARVEST_MORE_MULTIPLIER)))
  assert.ok(uncLess.note.includes(String(HARVEST_LESS_MULTIPLIER)))

  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const session = createManualSession(dataset, { baseId: ring.id, itemLevel: 84, rarity: 'rare' })
  const list = listManualHarvestCrafts(dataset, session)
  const moreCraft = list.items.find((c) => c.effectKind === 'reforge_more_likely')
  const lessCraft = list.items.find((c) => c.effectKind === 'reforge_less_likely')
  assert.ok(moreCraft && lessCraft, '手动花园列表应包含同类倾向工艺')
  assert.equal(moreCraft.probabilityModel, HARVEST_TENDENCY_MODEL_CONFIG.modelVersion)
  assert.ok(moreCraft.probabilityModelNote.includes('官方未公开'))
  assert.equal(lessCraft.probabilityModel, HARVEST_TENDENCY_MODEL_CONFIG.modelVersion)
  assert.ok(lessCraft.probabilityModelNote.includes('官方未公开'))
})

test('2.2 花园 reforge_more_likely（破裂全属性底无对应单标签花园工艺）解析解 vs 独立 MC 验真（0 非法、100% 达标）', async () => {
  // 真实 PoE 1 场景：花园无「重铸属性」单标签工艺，破裂 T1 全属性底材携带 attribute 标签，
  // 在纯通货+花园路线比价下，庄园「重铸，更可能保留相同词缀」可将力量/敏捷权重同步放大（社区实测 ~10×）并进入 Top 推荐！
  const ring = dataset.bases.find((b) =>
    b.itemClass === 'Ring'
    && b.allowedVariants.includes('fractured')
  )
  assert.ok(ring)
  const sMods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'suffix' && m.influences.length === 0
  )
  const allAttrMod = sMods.find((m) => m.groupId === 'AllAttributes')
  const strMod = sMods.find((m) => m.groupId === 'Strength')
  const dexMod = sMods.find((m) => m.groupId === 'Dexterity')
  assert.ok(allAttrMod && strMod && dexMod)

  // 使用纯通货 + 花园命能价格（未填入精华/化石价格），使自然重铸路线与花园同类倾向同台直面竞争
  const harvestCurrencyPrices = buildPlanPricingContext({
    records: [
      ['currency:chaos', 1],
      ['currency:divine', 200],
      ['currency:exalted', 15],
      ['currency:annulment', 8],
      ['currency:alteration', 0.15],
      ['currency:augmentation', 0.05],
      ['currency:transmutation', 0.05],
      ['currency:regal', 0.6],
      ['currency:alchemy', 0.2],
      ['currency:scouring', 0.5],
      ['resource:harvest:wild-crystallised-lifeforce', 0.02],
      ['resource:harvest:vivid-crystallised-lifeforce', 0.025],
      ['resource:harvest:primal-crystallised-lifeforce', 0.02]
    ].map(([resourceId, chaosValue]) => ({ resourceId, chaosValue, valid: true, source: 'cn-price-db' })),
    dcRate: 200,
    overrides: {}
  }).priceMap

  const fracTier = allAttrMod.tiers[0]
  const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
  const targets = [
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: allAttrMod, minTierId: fracTier.id, isFracturedOnSource: true }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: strMod, minTierId: strMod.tiers[1].id }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: dexMod, minTierId: dexMod.tiers[1].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, ring, 84, t, harvestCurrencyPrices))

  const opt = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: fracVariant,
    explicitTargets: targets
  }, dataset, harvestCurrencyPrices, { includePolicy: true, dcRate: 200, seed: 2026332 })
  assert.equal(opt.valid, true)
  assert.ok(opt.plans.length >= 1)

  const tendPlan = opt.plans.find((p) => p.policy?.rollKind === 'harvest-more-likely' || p.stages.some((st) => st.methodLabel.includes('更可能保留相同词缀')))
  assert.ok(tendPlan, `破裂全属性底材追三属性后缀应产出花园「更可能保留相同词缀」竞争路线，实际方案: ${opt.plans.map((p) => p.name).join(' | ')}`)
  assert.ok(tendPlan.modelUncertainties?.length >= 1, '方案必须透传 modelUncertainties 供前端悬停提示展示')
  assert.ok(tendPlan.stages.some((st) => st.modelUncertainty?.note?.includes('官方未公开')), '阶段必须透传不确定性提示')

  const legality = validatePolicyLegality(tendPlan.policy, dataset, ring, 84, fracVariant)
  assert.equal(legality.legal, true, `花园同类倾向策略必须合法: ${legality.violations.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(tendPlan.policy, {
    dataset,
    base: ring,
    itemLevel: 84,
    variant: fracVariant,
    targetSpecs: specs,
    priceMap: harvestCurrencyPrices,
    trials: 600,
    seed: 2026332
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `花园同类倾向 MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(tendPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[2.2 花园更可能保留相同词缀] route="${tendPlan.name}" | 解析=${tendPlan.expectedChaos.toFixed(1)}c vs MC(600)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.12, `花园同类倾向稳态解析与独立 MC 偏差应 < 12%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

test('2.3 花园 reforge_less_likely（盲审 P1-2 原样复现：破裂 T1 力量紫晶戒追 ES + 火抗）解析解 vs 600 次独立 MC 验真', async () => {
  const ring = dataset.bases.find((b) =>
    b.itemClass === 'Ring'
    && b.allowedVariants.includes('fractured')
    && b.name.includes('紫晶')
  ) || dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('fractured'))
  assert.ok(ring)
  const mods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.influences.length === 0
  )
  const strMod = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'Strength')
  const esMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedEnergyShield')
  const fireResMod = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  assert.ok(strMod && esMod && fireResMod)

  // 纯通货 + 花园紫命能（禁用蓝/黄单标签花园压制，确保 reforge_less_likely 进入 Top 竞争列表做直面 MC 验真）
  const lessOnlyPrices = buildPlanPricingContext({
    records: [
      ['currency:chaos', 1],
      ['currency:divine', 200],
      ['currency:exalted', 15],
      ['currency:annulment', 8],
      ['currency:alteration', 0.15],
      ['currency:augmentation', 0.05],
      ['currency:transmutation', 0.05],
      ['currency:regal', 0.6],
      ['currency:alchemy', 0.2],
      ['currency:scouring', 0.5],
      ['resource:harvest:wild-crystallised-lifeforce', 0.02]
    ].map(([resourceId, chaosValue]) => ({ resourceId, chaosValue, valid: true, source: 'cn-price-db' })),
    dcRate: 200,
    overrides: {}
  }).priceMap

  const fracTier = strMod.tiers[0]
  const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
  const targets = [
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: strMod, minTierId: fracTier.id, isFracturedOnSource: true }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: esMod, minTierId: esMod.tiers[1].id }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: fireResMod, minTierId: fireResMod.tiers[1].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, ring, 84, t, lessOnlyPrices))

  const opt = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: fracVariant,
    explicitTargets: targets
  }, dataset, lessOnlyPrices, { includePolicy: true, dcRate: 200, seed: 2026339 })
  assert.equal(opt.valid, true)
  const lessPlan = opt.plans.find((p) => p.policy?.rollKind === 'harvest-less-likely' || p.stages.some((st) => st.methodLabel.includes('更不可能保留相同词缀')))
  assert.ok(lessPlan, `应产出花园「更不可能保留相同词缀」路线，实得: ${opt.plans.map((p) => p.name).join(' | ')}`)
  assert.ok(lessPlan.modelUncertainties?.length >= 1)

  const legality = validatePolicyLegality(lessPlan.policy, dataset, ring, 84, fracVariant)
  assert.equal(legality.legal, true, `reforge_less_likely 策略必须合法: ${legality.violations.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(lessPlan.policy, {
    dataset,
    base: ring,
    itemLevel: 84,
    variant: fracVariant,
    targetSpecs: specs,
    priceMap: lessOnlyPrices,
    trials: 600,
    seed: 2026339
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `reforge_less_likely MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(lessPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[2.3 花园更不可能保留相同词缀] route="${lessPlan.name}" | 解析=${lessPlan.expectedChaos.toFixed(1)}c vs MC(600)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.12, `reforge_less_likely 稳态解析与 600 次 MC 偏差应 < 12%（原 -15.85%，实测 ${(relErr * 100).toFixed(2)}%）`)
})

test('2.4 Stage 2 锁侧花园同类倾向（locked-harvest-more-likely / less-likely）解析解 vs 独立 MC 验真', async () => {
  // 真实两阶段场景：戒指先洗前缀 [T1 生命 + T1 护盾]（或锁定前缀生命），再锁前做后缀；
  // 锁前保留生命标签，后缀追求无生命标签的目标（力量 + 混沌抗）在禁用单标签紫/黄花园时由 locked-harvest-less-likely 竞争，
  // 追求与前缀同标签目标（或属性标签共存）时由 locked-harvest-more-likely 竞争。
  const ring = dataset.bases.find((b) =>
    b.itemClass === 'Ring'
    && b.allowedVariants.includes('fractured')
  )
  assert.ok(ring)
  const mods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.influences.length === 0
  )
  const lifeMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const esMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedEnergyShield')
  const strMod = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'Strength')
  const dexMod = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'Dexterity')
  assert.ok(lifeMod && esMod && strMod && dexMod)

  // 提供通货 + 紫命能（压低锁前成本为 100c / 1D=100c），让两阶段锁前 + locked-harvest-less-likely 胜出直面 MC 验真
  const stage2Prices = buildPlanPricingContext({
    records: [
      ['currency:chaos', 1],
      ['currency:divine', 100],
      ['currency:exalted', 10],
      ['currency:annulment', 6],
      ['currency:alteration', 0.15],
      ['currency:augmentation', 0.05],
      ['currency:transmutation', 0.05],
      ['currency:regal', 0.6],
      ['currency:alchemy', 0.2],
      ['currency:scouring', 0.5],
      ['resource:harvest:wild-crystallised-lifeforce', 0.02],
      ['resource:harvest:vivid-crystallised-lifeforce', 0.02]
    ].map(([resourceId, chaosValue]) => ({ resourceId, chaosValue, valid: true, source: 'cn-price-db' })),
    dcRate: 100,
    overrides: {}
  }).priceMap

  const fracTier = lifeMod.tiers[0]
  const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
  const targets = [
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: lifeMod, minTierId: fracTier.id, isFracturedOnSource: true }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: esMod, minTierId: esMod.tiers[1].id }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: strMod, minTierId: strMod.tiers[2].id }),
    buildExplicitTargetEntry(dataset, ring, 84, { modifier: dexMod, minTierId: dexMod.tiers[2].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, ring, 84, t, stage2Prices))

  const opt = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: fracVariant,
    explicitTargets: targets
  }, dataset, stage2Prices, { includePolicy: true, dcRate: 100, seed: 2026344 })
  assert.equal(opt.valid, true)
  const s2TendPlan = opt.plans.find((p) =>
    p.policy?.kind === 'two-side-staged'
    && (p.policy.stage2?.mode === 'locked-harvest-less-likely' || p.policy.stage2?.mode === 'locked-harvest-more-likely')
  )
  assert.ok(s2TendPlan, `应生成 Stage 2 锁侧花园同类倾向路线，实际方案: ${opt.plans.map((p) => p.name).join(' | ')}`)

  const legality = validatePolicyLegality(s2TendPlan.policy, dataset, ring, 84, fracVariant)
  assert.equal(legality.legal, true, `Stage 2 锁侧花园同类倾向策略必须合法: ${legality.violations.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(s2TendPlan.policy, {
    dataset,
    base: ring,
    itemLevel: 84,
    variant: fracVariant,
    targetSpecs: specs,
    priceMap: stage2Prices,
    trials: 400,
    seed: 2026344
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `Stage 2 锁侧花园倾向 MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(s2TendPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[2.4 Stage2 锁侧花园倾向] mode=${s2TendPlan.policy.stage2.mode} | route="${s2TendPlan.name}" | 解析=${s2TendPlan.expectedChaos.toFixed(1)}c vs MC(400)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.15, `Stage 2 锁侧花园倾向解析与 400 次 MC 偏差应 < 15%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

// =========================================================================
// 3. 匹配池抗性互换（P1-7#4）：语义层等价目标 + 权重与转换成本 + 独立 MC 验真
// =========================================================================
test('3.1 匹配池花园抗性互换：全三抗免转、单/双抗自动引入外部兄弟抗性并显著提升命中率', async () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  assert.ok(ring)
  const sMods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'suffix' && m.influences.length === 0
  )
  const fireRes = sMods.find((m) => m.groupId === 'FireResistance')
  const coldRes = sMods.find((m) => m.groupId === 'ColdResistance')
  const lightRes = sMods.find((m) => m.groupId === 'LightningResistance')
  const chaosRes = sMods.find((m) => m.groupId === 'ChaosResistance')
  const dexMod = sMods.find((m) => m.groupId === 'Dexterity')
  assert.ok(fireRes && coldRes && lightRes && chaosRes && dexMod)

  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  // A) 三系元素抗性全在池中时，不应启用冗余转抗
  const allThreeEntries = [fireRes, coldRes, lightRes].map((m) => ({
    ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: m, minTierId: m.tiers[0].id }),
    poolId: 'pool-s1',
    pinned: false
  }))
  const goalAllThree = normalizeGoalSpec({
    baseId: ring.id,
    itemLevel: 84,
    explicitTargets: allThreeEntries,
    targetPools: [{ id: 'pool-s1', side: 'suffix', targetCount: 1 }]
  }, dataset, { base: ring, itemLevel: 84, priceMap: prices })
  assert.equal(goalAllThree.valid, true, `三抗池归一化失败: ${JSON.stringify(goalAllThree.errors)}`)
  assert.equal(evaluatePoolResistanceSwapOption(dataset, ring, 84, normalVar, goalAllThree.goalSpec, new Set(), prices).applicable, false)

  // B) 匹配池仅含 [T1 火抗, T1 混沌抗, T1 敏捷] 选 2 -> 外部兄弟 [冰抗, 电抗] 均可转入火抗！
  const poolEntries = [
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: fireRes, minTierId: fireRes.tiers[0].id }), poolId: 'pool-s1', pinned: false },
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: chaosRes, minTierId: chaosRes.tiers[0].id }), poolId: 'pool-s1', pinned: false },
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: dexMod, minTierId: dexMod.tiers[0].id }), poolId: 'pool-s1', pinned: false }
  ]
  const goalNorm = normalizeGoalSpec({
    baseId: ring.id,
    itemLevel: 84,
    explicitTargets: poolEntries,
    targetPools: [{ id: 'pool-s1', side: 'suffix', targetCount: 2 }]
  }, dataset, { base: ring, itemLevel: 84, priceMap: prices })
  assert.equal(goalNorm.valid, true, `单抗池归一化失败: ${JSON.stringify(goalNorm.errors)}`)
  const poolSpecs = goalNorm.goalSpec.allSpecs

  const swapOpt = evaluatePoolResistanceSwapOption(dataset, ring, 84, normalVar, goalNorm.goalSpec, new Set(), prices)
  assert.equal(swapOpt.applicable, true, '匹配池含单系火抗时应启用冰/电转火增权')
  assert.equal(swapOpt.siblings.length, 2, '应包含冰抗与电抗 2 个外部等价兄弟')

  const mainPool = eligibleModifierTiers(dataset, ring, 84, normalVar, { prefixes: [], suffixes: [] }, { sources: ['natural'] })
  const distNoSwap = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, goalSpec: goalNorm.goalSpec, resSwapPlan: null })
  const distWithSwap = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, goalSpec: goalNorm.goalSpec, resSwapPlan: swapOpt })
  assert.ok(
    distWithSwap.pHitClean > distNoSwap.pHitClean * 1.5,
    `启用匹配池转抗后命中率应显著提升（无转抗=${(distNoSwap.pHitClean * 100).toFixed(4)}% vs 有转抗=${(distWithSwap.pHitClean * 100).toFixed(4)}%）`
  )
  assert.ok((distWithSwap.swapSharesByElement.get('cold') || 0) > 0 && (distWithSwap.swapSharesByElement.get('lightning') || 0) > 0, '必须精确统计冰/电两系条件转换占比')

  // 端到端优化 + 1000 次独立 MC 验真（验证匹配池转抗路线进入最优解且解析 vs MC 精确收敛！）
  const opt = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: normalVar,
    explicitTargets: poolEntries,
    targetPools: [{ id: 'pool-s1', side: 'suffix', targetCount: 2 }]
  }, dataset, prices, { includePolicy: true, dcRate: 200, seed: 2026333 })
  assert.equal(opt.valid, true)
  const swapPlan = opt.plans.find((p) => p.stages.some((st) => st.methodLabel.includes('花园转抗增权')))
  assert.ok(swapPlan, `匹配池抗性互换应进入推荐方案，当前方案: ${opt.plans.map((p) => p.name).join(' | ')}`)

  const mc = simulatePolicyMonteCarlo(swapPlan.policy, {
    dataset,
    base: ring,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: poolSpecs,
    goalSpec: goalNorm.goalSpec,
    priceMap: prices,
    trials: 1000,
    seed: 2026333
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `匹配池转抗 MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(swapPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[3.1 匹配池花园抗性互换] route="${swapPlan.name}" | 解析=${swapPlan.expectedChaos.toFixed(1)}c vs MC(1000)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.10, `匹配池转抗解析与 1000 次 MC 误差应 < 10%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

test('3.2 匹配池混合阶级转抗（P1-1 & P2-1 回归）：独立 Set 零污染、DP 分层严禁 T4 电抗越权转 T1 火抗、1000 次 MC 0 非法', async () => {
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  assert.ok(ring)
  const sMods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.affixType === 'suffix' && m.influences.length === 0
  )
  const fireRes = sMods.find((m) => m.groupId === 'FireResistance')
  const coldRes = sMods.find((m) => m.groupId === 'ColdResistance')
  const lightRes = sMods.find((m) => m.groupId === 'LightningResistance')
  const chaosRes = sMods.find((m) => m.groupId === 'ChaosResistance')
  assert.ok(fireRes && coldRes && lightRes && chaosRes)

  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  // 盲审 P1-1 原样复现：匹配池 [T1 火抗, T4 冰抗, T1 混沌抗] 选 2
  const mixedEntries = [
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: fireRes, minTierId: fireRes.tiers[0].id }), poolId: 'pool-s1', pinned: false },
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: coldRes, minTierId: coldRes.tiers[3].id }), poolId: 'pool-s1', pinned: false },
    { ...buildExplicitTargetEntry(dataset, ring, 84, { modifier: chaosRes, minTierId: chaosRes.tiers[0].id }), poolId: 'pool-s1', pinned: false }
  ]
  const goalNorm = normalizeGoalSpec({
    baseId: ring.id,
    itemLevel: 84,
    explicitTargets: mixedEntries,
    targetPools: [{ id: 'pool-s1', side: 'suffix', targetCount: 2 }]
  }, dataset, { base: ring, itemLevel: 84, priceMap: prices })
  assert.equal(goalNorm.valid, true)

  const swapOpt = evaluatePoolResistanceSwapOption(dataset, ring, 84, normalVar, goalNorm.goalSpec, new Set(), prices)
  assert.equal(swapOpt.applicable, true)
  const lSib = swapOpt.siblings.find((s) => s.element === 'lightning')
  assert.ok(lSib && lSib.targets.length === 2, '电抗应同时关联火抗与冰抗 2 个池内目标')
  const fireTarget = lSib.targets.find((t) => t.targetElement === 'fire')
  const coldTarget = lSib.targets.find((t) => t.targetElement === 'cold')
  assert.notEqual(lSib.eligibleTierIds, fireTarget.eligibleTierIds, '聚合 Set 绝不能与 targets[0].eligibleTierIds 共享引用')
  assert.notEqual(lSib.eligibleTierIds, coldTarget.eligibleTierIds)
  assert.equal(fireTarget.eligibleTierIds.size, 1, 'T1 火抗目标仅允许 T1 电抗转换（不得被 T4 冰抗污染为 4）')
  assert.equal(coldTarget.eligibleTierIds.size, 4, 'T4 冰抗目标允许 T1~T4 电抗转换')

  // 构造仅含 T4 冰抗 + T4 电抗的装备，严禁放行将 T4 电抗转入 T1 火抗！
  const fakeBadItem = {
    prefixes: [],
    suffixes: [
      { _modifier: coldRes, _tier: coldRes.tiers[3], groupId: coldRes.groupId, modifierId: coldRes.id, tierId: coldRes.tiers[3].id, affixType: 'suffix' },
      { _modifier: lightRes, _tier: lightRes.tiers[3], groupId: lightRes.groupId, modifierId: lightRes.id, tierId: lightRes.tiers[3].id, affixType: 'suffix' }
    ]
  }
  const evBad = evaluateGoalSpec(fakeBadItem, goalNorm.goalSpec, dataset, { resSwapPlan: swapOpt })
  assert.equal(evBad.matched, false, 'T4 冰抗 + T4 电抗严禁被误判为可通过转抗满足 [T1火, T4冰, T1混] 选 2')

  // 构造 T4 冰抗 + T1 电抗，应合法通过（T1 电抗转 T1 火抗）
  const fakeGoodItem = {
    prefixes: [],
    suffixes: [
      { _modifier: coldRes, _tier: coldRes.tiers[3], groupId: coldRes.groupId, modifierId: coldRes.id, tierId: coldRes.tiers[3].id, affixType: 'suffix' },
      { _modifier: lightRes, _tier: lightRes.tiers[0], groupId: lightRes.groupId, modifierId: lightRes.id, tierId: lightRes.tiers[0].id, affixType: 'suffix' }
    ]
  }
  const evGood = evaluateGoalSpec(fakeGoodItem, goalNorm.goalSpec, dataset, { resSwapPlan: swapOpt })
  assert.equal(evGood.matched, true, 'T4 冰抗 + T1 电抗应合法通过（T1 电抗转 T1 火抗）')

  // 验证 DP 分层 + P2-1 源->目标精确配对统计
  const mainPool = eligibleModifierTiers(dataset, ring, 84, normalVar, { prefixes: [], suffixes: [] }, { sources: ['natural'] })
  const distSwap = computeExactRareRollDistribution({ maxP: 3, maxS: 3, mainPool, goalSpec: goalNorm.goalSpec, resSwapPlan: swapOpt })
  assert.ok((distSwap.swapSharesByPair?.get('lightning->fire') || 0) > 0, 'P2-1 应统计 lightning->fire 配对占比')
  assert.ok((distSwap.swapSharesByPair?.get('lightning->cold') || 0) > 0, 'P2-1 应统计 lightning->cold 配对占比')

  // 端到端优化 + 1000 次独立 MC 验真（必须 0 非法、100% 达标，彻底消除 34.8% 非法失败！）
  const opt = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: ring.id,
    itemLevel: 84,
    variantMode: 'locked',
    variant: normalVar,
    explicitTargets: mixedEntries,
    targetPools: [{ id: 'pool-s1', side: 'suffix', targetCount: 2 }]
  }, dataset, prices, { includePolicy: true, dcRate: 200, seed: 2026341 })
  assert.equal(opt.valid, true)
  const swapPlan = opt.plans.find((p) => p.stages.some((st) => st.methodLabel.includes('花园转抗增权'))) || opt.plans[0]
  assert.ok(swapPlan)
  const mc = simulatePolicyMonteCarlo(swapPlan.policy, {
    dataset,
    base: ring,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: goalNorm.goalSpec.allSpecs,
    goalSpec: goalNorm.goalSpec,
    priceMap: prices,
    trials: 1000,
    seed: 2026341
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `混合阶级匹配池转抗 MC 必须 0 非法（原 348/1000 失败），实际: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(swapPlan.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[3.2 混合阶级匹配池转抗] route="${swapPlan.name}" | 解析=${swapPlan.expectedChaos.toFixed(1)}c vs MC(1000)=${mc.meanChaos.toFixed(1)}±${(1.96 * mc.stdErrChaos).toFixed(1)}c | 偏差=${(relErr * 100).toFixed(2)}% | illegal=0`)
  assert.ok(relErr < 0.12, `混合阶级匹配池转抗解析与 MC 误差应 < 12%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

// =========================================================================
// 4. 野兽缺价：价格库众包/专用段 + 官方市集实时补价，严禁编造估价
// =========================================================================
test('4.1 野兽价格源优先级：国服价格库众包/专用段 -> 官方市集一口价补齐 -> 严禁编造估价 -> 手动覆盖最高优先', async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'poe-beast-price-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))

  const nowIso = new Date().toISOString()

  // A) 直接校验 normalizeCnSnapshotPrices 支持 snapshot.beasts 与 itemsByLeague 众包野兽价
  const snapWithBeasts = {
    schemaVersion: 1,
    generatedAt: nowIso,
    currency: {
      cleanedAt: nowIso,
      divineChaosRate: 200,
      items: [
        { name: '混沌石', engname: 'Chaos Orb', chaos: 1 },
        { name: '神圣石', engname: 'Divine Orb', chaos: 200 }
      ]
    },
    beasts: {
      updatedAt: nowIso,
      items: [{ name: '荒野母兽', engname: 'Wild Bristle Matron', chaos: 92 }]
    },
    itemsByLeague: {
      'S31赛季': {
        entries: [{ kind: 'invitation', name: '深海鸣蛙', chaos: 125, lastObservedAt: nowIso }]
      }
    }
  }
  const directRecs = normalizeCnSnapshotPrices(snapWithBeasts)
  assert.equal(directRecs.find((r) => r.resourceId === 'beast:wild-bristle-matron')?.sellAverage, 92)
  assert.equal(directRecs.find((r) => r.resourceId === 'beast:craicic-chimeral')?.sellAverage, 125)

  // B) 国服纯净浮士德快照缺野兽价 + 已登录官方市集 -> 自动补全真实市集野兽价（无挂单的野兽绝不编造）
  const cnProvider = new CnPriceDbProvider({
    cacheDir: path.join(tmpDir, 'cn-db'),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => '' },
      json: async () => ({
        schemaVersion: 1,
        generatedAt: nowIso,
        currency: {
          cleanedAt: nowIso,
          divineChaosRate: 200,
          items: [
            { name: '混沌石', engname: 'Chaos Orb', chaos: 1 },
            { name: '神圣石', engname: 'Divine Orb', chaos: 200 },
            { name: '剥离石', engname: 'Orb of Annulment', chaos: 8 }
          ]
        },
        itemsByLeague: { 'S31赛季': { entries: [] } }
      })
    })
  })

  const queriedTypes = []
  const mockTradePrices = {
    '荒野母兽': 88,
    '深海鸣蛙': 115,
    '大地巨狼': 52
    // 故意让「大地巨型猞猁」返回 0 挂单，验证绝不编造估价
  }
  const pcAuthed = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'Tester', league: 'S31赛季' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (_league, query) => {
        const type = String(query?.query?.type || '')
        queriedTypes.push(type)
        if (type in mockTradePrices) {
          return { id: `q-${type}`, total: 5, result: [`l-${type}-1`, `l-${type}-2`, `l-${type}-3`] }
        }
        return { id: `q-${type}`, total: 0, result: [] }
      },
      fetch: async (_queryId, ids) => {
        const list = Array.isArray(ids) ? ids : []
        const type = String(list[0] || '').split('-')[1] || ''
        const val = mockTradePrices[type] || 1
        return {
          result: list.map((id, i) => ({
            id,
            listing: {
              method: 'securable',
              hideout_token: `tok-${i}`,
              indexed: nowIso,
              price: { type: '~b/o', amount: val, currency: 'chaos' },
              account: { name: `Seller${i}`, lastCharacterName: `Char${i}`, online: { league: 'S31赛季' } }
            },
            item: { ilvl: 83, baseType: type, typeLine: type }
          }))
        }
      }
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 200, source: 'cn-price-db' })
  })

  const priceSvc = new CraftingPriceService({
    storageRoot: path.join(tmpDir, 'prices-authed'),
    cnPriceDbProvider: cnProvider,
    priceCheckService: pcAuthed,
    getLeague: () => 'S31赛季',
    beastTradeMinIntervalMs: 0,
    getRequiredResources: () => [
      { resourceId: 'currency:chaos', resourceName: '混沌石' },
      { resourceId: 'currency:divine', resourceName: '神圣石' },
      { resourceId: 'currency:annulment', resourceName: '剥离石' },
      ...OPTIMIZER_CORE_BEAST_TRADE_SPECS.map((s) => ({ resourceId: s.resourceId, resourceName: s.tradeNameCn }))
    ]
  })
  await priceSvc.initialize()
  const snap = await priceSvc.refresh({ force: true, league: 'S31赛季' })

  assert.ok(queriedTypes.includes('荒野母兽') && queriedTypes.includes('深海鸣蛙'), '应自动向官方市集询价缺失的核心野兽')
  const matronRec = snap.records.find((r) => r.resourceId === 'beast:wild-bristle-matron')
  const chimeralRec = snap.records.find((r) => r.resourceId === 'beast:craicic-chimeral')
  const wolfRec = snap.records.find((r) => r.resourceId === 'beast:farric-wolf-alpha')
  const lynxRec = snap.records.find((r) => r.resourceId === 'beast:farric-lynx-alpha')
  assert.equal(matronRec?.valid, true)
  assert.equal(matronRec?.chaosValue, 88)
  assert.equal(matronRec?.source, 'official-trade:beast')
  assert.equal(chimeralRec?.chaosValue, 115)
  assert.equal(wolfRec?.chaosValue, 52)
  assert.equal(lynxRec, undefined, '市集无挂单的大地山猫首领严禁编造估价')

  // 手动覆盖始终高于官方市集价
  const snapOver = await priceSvc.setOverride('beast:wild-bristle-matron', 150)
  const matronOver = snapOver.records.find((r) => r.resourceId === 'beast:wild-bristle-matron')
  assert.equal(matronOver?.chaosValue, 150)
  assert.equal(matronOver?.source, 'override')

  // C) 未登录官方市集时，0 市集请求、严禁编造野兽价
  const pcUnauthed = {
    auth: { getStatus: () => ({ authenticated: false, league: '' }) },
    quoteInstantMarket: async () => { throw new Error('未登录不应调用 quoteInstantMarket') }
  }
  const priceSvcNoAuth = new CraftingPriceService({
    storageRoot: path.join(tmpDir, 'prices-unauthed'),
    cnPriceDbProvider: cnProvider,
    priceCheckService: pcUnauthed,
    getLeague: () => 'S31赛季',
    beastTradeMinIntervalMs: 0,
    getRequiredResources: () => [
      { resourceId: 'currency:chaos', resourceName: '混沌石' },
      { resourceId: 'currency:divine', resourceName: '神圣石' },
      ...OPTIMIZER_CORE_BEAST_TRADE_SPECS.map((s) => ({ resourceId: s.resourceId, resourceName: s.tradeNameCn }))
    ]
  })
  await priceSvcNoAuth.initialize()
  const snapNoAuth = await priceSvcNoAuth.refresh({ force: true, league: 'S31赛季' })
  assert.equal(snapNoAuth.records.find((r) => r.resourceId === 'beast:wild-bristle-matron'), undefined, '未登录且价格库缺价时不得编造母兽估价')
  assert.ok(buildCapturedBeastTradeItemText(OPTIMIZER_CORE_BEAST_TRADE_SPECS[0], 'cn').includes('荒野母兽'))
  assert.ok(buildCapturedBeastTradeItemText(OPTIMIZER_CORE_BEAST_TRADE_SPECS[0], 'international').includes('Wild Bristle Matron'))
})

test('4.2 野兽补价 429/401 早停熔断（P2-2）与 5 只非自动刷新野兽按需补查路径（P2-3）', async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'poe-beast-p2-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const nowIso = new Date().toISOString()

  const cnProvider = new CnPriceDbProvider({
    cacheDir: path.join(tmpDir, 'cn-db'),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => '' },
      json: async () => ({
        schemaVersion: 1,
        generatedAt: nowIso,
        currency: {
          cleanedAt: nowIso,
          divineChaosRate: 200,
          items: [
            { name: '混沌石', engname: 'Chaos Orb', chaos: 1 },
            { name: '神圣石', engname: 'Divine Orb', chaos: 200 }
          ]
        },
        itemsByLeague: { 'S31赛季': { entries: [] } }
      })
    })
  })

  // A) P2-2: 第 1 只野兽遇 HTTP 429 限流立即早停，绝不连环触发 2/3/4 次请求
  let rateLimitCalls = 0
  const pcRateLimited = {
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季' }) },
    quoteInstantMarket: async () => {
      rateLimitCalls += 1
      return { ok: false, quoteStatus: 'rate_limited', message: 'HTTP 429 Too Many Requests' }
    }
  }
  const priceSvc429 = new CraftingPriceService({
    storageRoot: path.join(tmpDir, 'p429'),
    cnPriceDbProvider: cnProvider,
    priceCheckService: pcRateLimited,
    getLeague: () => 'S31赛季',
    beastTradeMinIntervalMs: 0,
    getRequiredResources: () => [
      { resourceId: 'currency:chaos', resourceName: '混沌石' },
      { resourceId: 'currency:divine', resourceName: '神圣石' },
      ...OPTIMIZER_CORE_BEAST_TRADE_SPECS.map((s) => ({ resourceId: s.resourceId, resourceName: s.tradeNameCn }))
    ]
  })
  await priceSvc429.initialize()
  await priceSvc429.refresh({ force: true, league: 'S31赛季' })
  assert.equal(rateLimitCalls, 1, `遇到 429 限流必须立即早停，实际调用次数=${rateLimitCalls}`)

  // B) P2-3: 5 只非自动刷新野兽（黑羽之莫丽根、四大初子）可通过 refreshMissingBeasts 按需补查并入库
  const onDemandQueried = []
  const pcOnDemand = {
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季' }) },
    quoteInstantMarket: async ({ itemText }) => {
      onDemandQueried.push(itemText)
      if (itemText.includes('大地初子 法瑞尔')) return { ok: true, quoteStatus: 'ok', referenceChaos: 66, sampleCount: 4 }
      if (itemText.includes('黑羽之莫丽根')) return { ok: true, quoteStatus: 'ok', referenceChaos: 145, sampleCount: 5 }
      return { ok: false, quoteStatus: 'empty', referenceChaos: null }
    }
  }
  const priceSvcOnDemand = new CraftingPriceService({
    storageRoot: path.join(tmpDir, 'pondemand'),
    cnPriceDbProvider: cnProvider,
    priceCheckService: pcOnDemand,
    getLeague: () => 'S31赛季',
    beastTradeMinIntervalMs: 0,
    getRequiredResources: () => [
      { resourceId: 'currency:chaos', resourceName: '混沌石' },
      { resourceId: 'currency:divine', resourceName: '神圣石' },
      ...OPTIMIZER_CORE_BEAST_TRADE_SPECS.map((s) => ({ resourceId: s.resourceId, resourceName: s.tradeNameCn }))
    ]
  })
  await priceSvcOnDemand.initialize()
  await priceSvcOnDemand.refresh({ force: true, league: 'S31赛季' })
  assert.equal(onDemandQueried.some((txt) => txt.includes('法瑞尔')), false, '常规刷新不应自动查询按需野兽')

  const snapAfter = await priceSvcOnDemand.refreshMissingBeasts(
    ['beast:farrul-first-of-the-plains', 'beast:the-black-morrigan'],
    { league: 'S31赛季' }
  )
  assert.equal(snapAfter.records.find((r) => r.resourceId === 'beast:farrul-first-of-the-plains')?.chaosValue, 66)
  assert.equal(snapAfter.records.find((r) => r.resourceId === 'beast:the-black-morrigan')?.chaosValue, 145)

  // 验证 CraftingService.resolveOnDemandBeastResourceIds 自动识别野兽之势目标
  const dummySvc = Object.create(CraftingService.prototype)
  const resolvedIds = dummySvc.resolveOnDemandBeastResourceIds({
    explicitTargets: [{ enabled: true, text: '赐予等级 20 的猫之势', name: '猫之势' }]
  })
  assert.deepEqual(resolvedIds, ['beast:farrul-first-of-the-plains'])
})

// =========================================================================
// 5. 真实用户主链路冒烟：中文剪贴板 -> 前端 Store 默认状态 -> IPC 清洗 -> 后端求解与市集查询（覆盖新路线）
// =========================================================================
test('5.1 真实用户主链路冒烟：真实中文剪贴板 -> Pinia Store -> IPC 清洗 -> 后端求解（含新路线）与市集查询', async (t) => {
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  }
  t.after(() => { delete globalThis.localStorage })

  const prevApi = { ...electronApi.crafting }
  t.after(() => { Object.assign(electronApi.crafting, prevApi) })

  const CN_RING_CLIPBOARD = `物品类别: 戒指
稀 有 度: 稀有
焰心 指环
紫晶戒指
--------
需求:
等级: 65
--------
物品等级: 84
--------
+23% 混沌抗性 (implicit)
--------
+78 最大生命
+46% 火焰抗性
+34% 混沌抗性
+54 敏捷`

  const parsed = parseFinishedItemTarget(dataset, CN_RING_CLIPBOARD)
  assert.equal(parsed.explicitTargets.length, 4)

  let capturedReq = null
  Object.assign(electronApi.crafting, {
    parseOptimizerTarget: async () => parsed,
    getPrices: async () => ({ fetchedAt: Date.now(), serverId: 'cn', league: 'S31赛季', dcRate: 200, records: [], overrides: {}, overrideAnomalies: [] }),
    startPlan: async (payload) => {
      capturedReq = payload
      return { taskId: 'smoke-missing-routes' }
    },
    cancelPlan: async () => ({ ok: true }),
    onPlanEvent: () => () => {}
  })

  setActivePinia(createPinia())
  const store = useCraftOptimizerStore()
  await store.parseTargetFromText(CN_RING_CLIPBOARD, { autoRun: false })
  // 将 3 条后缀设为「3 选 2」匹配池（真实前端交互：取消后缀钉选并将后缀池 targetCount 设为 2）
  const suffixRows = store.draft.explicitTargets.filter((x) => x.affixType === 'suffix')
  assert.equal(suffixRows.length, 3)
  const suffixPool = store.draft.targetPools.find((p) => p.side === 'suffix')
  assert.ok(suffixPool, '默认解析草稿应存在后缀匹配池')
  suffixPool.targetCount = 2
  for (const row of suffixRows) {
    row.pinned = false
    row.poolId = suffixPool.id
  }

  await store.startPlanCalculation()
  assert.ok(capturedReq, `store.startPlanCalculation 应提交完整请求，当前 warning=${store.targetValidationWarning} error=${store.planError}`)

  const sanitizedReq = {
    ...capturedReq,
    explicitTargets: sanitizeExplicitTargetsPoolFields(capturedReq.explicitTargets),
    targetPools: sanitizeTargetPoolsPayload(capturedReq.targetPools)
  }

  const opt = await optimizeFinishedEquipment(sanitizedReq, dataset, prices, {
    includePolicy: true,
    dcRate: 200,
    seed: 2026335
  })
  assert.equal(opt.valid, true)
  assert.ok(opt.plans.length >= 1)
  // 校验界面展示词缀全简体中文、无裸英文词缀名或 [object Object]
  for (const p of opt.plans.slice(0, 3)) {
    const joined = [p.name, p.summaryTag, ...p.stages.map((s) => `${s.title} ${s.methodLabel} ${s.actionSummary}`)].join(' ')
    assert.equal(joined.includes('[object Object]'), false)
    assert.equal(/\b(FireResistance|ChaosResistance|Dexterity|Reforge|Harvest)\b/.test(joined), false, `不应泄露英文内部标识符: ${joined}`)
  }

  // 市集查询冒烟
  const pc = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Smoke', league: 'S31赛季' }), registerCacheClearer() {} },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async () => ({ id: 'q-smoke', total: 2, result: ['l-1'] }),
      fetch: async () => ({
        result: [{
          id: 'l-1',
          listing: {
            method: 'securable',
            hideout_token: 'tok-smoke',
            indexed: new Date().toISOString(),
            price: { type: '~b/o', amount: 8, currency: 'divine' },
            account: { name: 'Seller', lastCharacterName: 'Seller_C', online: { league: 'S31赛季' } }
          },
          item: { ilvl: 84, explicitMods: [] }
        }]
      })
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 200, source: 'cn-price-db' })
  })
  const marketSvc = new CraftingMarketQuoteService({
    getPriceCheckService: () => pc,
    getDataset: () => datasetRaw,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })
  const quote = await marketSvc.quote({ ...sanitizedReq, kind: 'finished', league: 'S31赛季', exactBase: true, statusMode: 'instant' })
  assert.equal(quote.ok, true, `主链路市集查询失败: ${quote.message || quote.error}`)

  // P2-4 前端契约校验：备选方案卡片必须包含不确定性徽章与暗色模式高对比度配色
  const cardVueSrc = await readFile(path.resolve('src/domains/crafting/components/CraftOptimalPathCards.vue'), 'utf8')
  assert.ok(cardVueSrc.includes('data-testid="alt-uncertainty-pill"'), '备选卡片必须渲染不确定性徽章')
  assert.ok(cardVueSrc.includes('#f6c970'), '暗色模式下不确定性徽章必须使用高对比度高亮字色')
})
