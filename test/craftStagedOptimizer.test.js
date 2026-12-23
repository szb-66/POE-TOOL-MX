import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { CraftingTaskManager } from '../electron/modules/crafting/taskManager.js'
import { exportSessionToItemText } from '../electron/modules/crafting/itemClipboardBridge.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { rolledAffix } from '../electron/modules/crafting/actionProviders.js'
import { createAspectAffix, BEAST_ASPECT_RECIPES } from '../electron/modules/crafting/beastcraftRules.js'
import {
  ELDRITCH_CURRENCY_DEFINITIONS,
  conflictUpgradeChance,
  eldritchImplicitCandidates,
  rolledEldritchImplicit
} from '../electron/modules/crafting/eldritchRules.js'
import {
  optimizeCrafting,
  optimizeFinishedEquipment,
  createSeededRandom,
  weightedTargetProbability,
  wilsonInterval,
  generateStrategyCandidates,
  createSimulationAccumulator,
  advanceSimulationAccumulator,
  simulationAccumulatorResult,
  simulateCandidate
} from '../electron/modules/crafting/optimizer.js'
import {
  parseFinishedItemTarget,
  buildTargetDraftFromBase,
  buildExplicitTargetEntry
} from '../electron/modules/crafting/planner/targetParser.js'
import {
  createFastRng,
  evaluateResistanceSwapOption,
  exactVeiledThreeChoiceProbability,
  resolve330MetaCraftCost,
  resolveExplicitTargetSpec,
  solveEldritchImplicits,
  solveOptimalAnnulmentRescue
} from '../electron/modules/crafting/planner/stageEvaluators.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildBaselinePriceMap(overrides = {}) {
  const map = {
    'currency:chaos': 1,
    'currency:divine': 180,
    'currency:exalted': 14,
    'currency:foulborn-exalted': 42,
    'currency:foulborn-regal': 15,
    'currency:foulborn-augmentation': 8,
    'currency:annulment': 8,
    'currency:alteration': 0.15,
    'currency:augmentation': 0.05,
    'currency:transmutation': 0.02,
    'currency:regal': 0.6,
    'currency:alchemy': 0.15,
    'currency:scouring': 0.45,
    'currency:blessed': 0.5,
    'currency:sacred': 55,
    'currency:fracturing': 650,
    'currency:veiled-chaos-orb': 45,
    'currency:veiled-exalted-orb': 900,
    'currency:orb-of-dominance': 320,
    'currency:awakeners-orb': 260,
    'currency:orb-of-conflict': 95,
    'currency:eldritch-chaos': 32,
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
    'resource:harvest:wild-crystallised-lifeforce': 0.015,
    'resource:harvest:vivid-crystallised-lifeforce': 0.018,
    'resource:harvest:primal-crystallised-lifeforce': 0.015,
    'resource:harvest:sacred-crystallised-lifeforce': 130,
    'beast:wild-bristle-matron': 75,
    'beast:craicic-chimeral': 95,
    'beast:farric-wolf-alpha': 55,
    'beast:farric-lynx-alpha': 40,
    'beast:farrul-first-of-the-plains': 60,
    'beast:fenumus-first-of-the-night': 55,
    'beast:saqawal-first-of-the-sky': 35,
    'beast:craiceann-first-of-the-deep': 30,
    'beast:the-black-morrigan': 220,
    'resonator:primitive': 1.5,
    'resonator:potent': 3,
    'resonator:powerful': 8,
    'resonator:prime': 35
  }

  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          map[`essence:${tier.sourceItem.id}`] = t >= 8 ? 35 : t === 7 ? 8 : t === 6 ? 2.5 : 1
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in map)) {
          map[c.resourceId] = c.resourceId === 'fossil:faceted' ? 140 : 4
        }
      }
    }
  }

  return { ...map, ...overrides }
}

function assertPlanAccountingConsistent(plan) {
  assert.ok(plan.stages.length >= 1, '方案至少包含 1 个阶段')
  assert.ok(plan.shoppingList.length >= 1, '采购清单至少包含 1 项耗材或底材')
  assert.ok(plan.p50Chaos <= plan.p90Chaos + 1e-6, `P50 (${plan.p50Chaos}) 不应高于 P90 (${plan.p90Chaos})`)

  const stageSum = plan.stages.reduce((s, st) => s + st.expectedChaos, 0)
  const shoppingSum = plan.shoppingList.reduce((s, item) => s + item.subtotalChaos, 0)
  assert.ok(
    Math.abs(stageSum - plan.expectedChaos) < 0.1,
    `阶段期望总和 (${stageSum}) 必须与总期望成本 (${plan.expectedChaos}) 一致`
  )
  assert.ok(
    Math.abs(shoppingSum - plan.expectedChaos) < 0.5,
    `采购清单小计之和 (${shoppingSum}) 必须与总期望成本 (${plan.expectedChaos}) 一致`
  )
  assert.ok(
    Math.abs((plan.baseCostChaos + plan.craftCostChaos) - plan.expectedChaos) < 0.05,
    `底材成本 + 工艺成本必须等于总期望成本`
  )
}

test('保留 optimizer.js 100% 原有导出签名并支持 mode=finished-item 分流', () => {
  assert.equal(typeof createSeededRandom, 'function')
  assert.equal(typeof weightedTargetProbability, 'function')
  assert.equal(typeof wilsonInterval, 'function')
  assert.equal(typeof generateStrategyCandidates, 'function')
  assert.equal(typeof createSimulationAccumulator, 'function')
  assert.equal(typeof advanceSimulationAccumulator, 'function')
  assert.equal(typeof simulationAccumulatorResult, 'function')
  assert.equal(typeof simulateCandidate, 'function')
  assert.equal(typeof optimizeCrafting, 'function')
  assert.equal(typeof optimizeFinishedEquipment, 'function')

  // Verify 3.30.0 category-specific full-lock cost helper
  const weaponCost = resolve330MetaCraftCost('lock-prefixes', { itemClass: 'Wand' })
  const armourCost = resolve330MetaCraftCost('lock-prefixes', { itemClass: 'BodyArmour' })
  const jewelCost = resolve330MetaCraftCost('lock-prefixes', { itemClass: 'Amulet' })
  assert.ok(weaponCost.some((c) => c.resourceId === 'currency:sacred' && c.amount === 1))
  assert.ok(armourCost.some((c) => c.resourceId === 'currency:blessed' && c.amount === 4))
  assert.ok(jewelCost.some((c) => c.resourceId === 'currency:exalted' && c.amount === 8))
})

test('targetParser 解析 Ctrl+C / PoB 成品文本：识别破裂、工艺、野兽势技能、古灵隐式并过滤元工艺占位', () => {
  const gloves = dataset.bases.find((b) => b.itemClass === 'Gloves' && b.allowedVariants.includes('fractured') && b.tags.includes('dex_armour'))
  assert.ok(gloves)
  const gMods = dataset.modifiers.filter((m) => m.modifierProfileId === gloves.modifierProfileId)
  const lifeMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
  const iasMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
  const dexMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 敏捷' && m.craftedOptions.length > 0)
  const exarchFam = dataset.eldritchImplicitFamilies.find(
    (f) => f.source === 'exarch'
      && f.itemClasses.includes('Gloves')
      && (f.tiers[5]?.values?.[0]?.min ?? 0) > (f.tiers[4]?.values?.[0]?.max ?? 0)
  )
  const eaterFam = dataset.eldritchImplicitFamilies.find(
    (f) => f.source === 'eater'
      && f.itemClasses.includes('Gloves')
      && (f.tiers[3]?.values?.[0]?.min ?? 0) > (f.tiers[2]?.values?.[0]?.max ?? 0)
  )
  assert.ok(lifeMod && iasMod && dexMod && exarchFam && eaterFam)

  const rng = createFastRng(42)
  const session = createManualSession(dataset, {
    baseId: gloves.id,
    itemLevel: 86,
    variant: { kind: 'fractured', influences: [], fracturedTierId: iasMod.tiers[0].id, implicits: [] },
    seed: 42
  })
  session.state.rarity = 'rare'
  session.state.prefixes = [
    rolledAffix(lifeMod, lifeMod.tiers[0], rng),
    {
      goalId: 'bench-meta:lock-2-suffixes',
      modifierId: 'bench-meta:lock-2-suffixes',
      optionId: 'bench:lock-2-suffixes',
      tierId: 'bench:lock-2-suffixes',
      groupId: 'bench-meta:lock-suffixes',
      source: 'crafted',
      affixType: 'prefix',
      name: '2 个后缀不能改变',
      tierName: '工艺台',
      text: '2 个后缀不能改变',
      rolledText: '2 个后缀不能改变',
      valueRanges: [],
      rolledValues: [],
      metaCraft: true
    }
  ]
  const cat20 = BEAST_ASPECT_RECIPES.find((r) => r.id === 'aspect-cat-20')
  const craftedDexOpt = dexMod.craftedOptions[0]
  session.state.suffixes = [
    session.state.suffixes[0], // fractured T1 attack speed
    rolledAffix(dexMod, craftedDexOpt, rng, { source: 'crafted', optionId: craftedDexOpt.optionId }),
    createAspectAffix(cat20)
  ]
  session.state.eldritchImplicits.exarch = rolledEldritchImplicit(exarchFam, exarchFam.tiers[5], gloves, rng) // T6
  session.state.eldritchImplicits.eater = rolledEldritchImplicit(eaterFam, eaterFam.tiers[3], gloves, rng) // T4

  const exportedText = exportSessionToItemText(session, null, { dataset })
  const draft = parseFinishedItemTarget(dataset, exportedText)

  assert.equal(draft.baseId, gloves.id)
  assert.equal(draft.itemClass, 'Gloves')
  assert.equal(draft.itemLevel, 86)
  assert.equal(draft.variant.kind, 'fractured')
  assert.equal(draft.variant.fracturedTierId, iasMod.tiers[0].id)
  assert.equal(draft.unmappedLines.length, 0, '野兽猫之势应被结构化识别而非留作 unmapped')

  // Meta-craft (2 个后缀不能改变) must be excluded, leaving 4 real explicit targets!
  assert.equal(draft.explicitTargets.length, 4)
  assert.ok(draft.explicitTargets.some((t) => t.goalId === iasMod.goalId && t.isFracturedOnSource === true))
  assert.ok(draft.explicitTargets.some((t) => t.goalId === lifeMod.goalId && t.availableTiers.length >= 3))
  assert.ok(draft.explicitTargets.some((t) => t.goalId === dexMod.goalId && t.canBenchCraft === true && t.isCraftedOnSource === false))
  assert.ok(draft.explicitTargets.some((t) => t.goalId === 'beast-aspect:cat:20' && t.source === 'beast'))

  assert.equal(draft.eldritchTargets.exarch?.familyId, exarchFam.id)
  assert.equal(draft.eldritchTargets.exarch?.tier, 6)
  assert.equal(draft.eldritchTargets.eater?.familyId, eaterFam.id)
  assert.equal(draft.eldritchTargets.eater?.tier, 4)

  const baseDraft = buildTargetDraftFromBase(dataset, {
    baseId: gloves.id,
    itemLevel: 85,
    variant: { kind: 'fractured', fracturedTierId: iasMod.tiers[0].id }
  })
  assert.equal(baseDraft.explicitTargets.length, 1)
  assert.equal(baseDraft.explicitTargets[0].isFracturedOnSource, true)
})

test('5 词无势力防具/武器寻优：自动发现破裂底（买底/1/4自敲）+ 破空精华 + 跨侧保护隐匿阻塞揭露 + 工艺台收尾，并输出盈亏平衡价', async () => {
  const gloves = dataset.bases.find((b) => b.itemClass === 'Gloves' && b.allowedVariants.includes('fractured') && b.tags.includes('dex_armour'))
  const gMods = dataset.modifiers.filter((m) => m.modifierProfileId === gloves.modifierProfileId)

  const lifeMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
  const flatPhysMod = gMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && /攻击附加 # - # 基础物理伤害/.test(m.effectKey))
  const veiledPrefix = gMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && /效果区域扩大/.test(m.effectKey))
  const iasMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '攻击速度加快 #%')
  const dexMod = gMods.find((m) => m.source === 'natural' && m.effectKey === '+# 敏捷' && m.craftedOptions.length > 0)
  assert.ok(lifeMod && flatPhysMod && veiledPrefix && iasMod && dexMod)

  const lifeBenchTier = lifeMod.tiers.find((t) => (t.values?.[0]?.min ?? 999) <= 65 && (t.values?.[0]?.max ?? 0) >= 56) || lifeMod.tiers[4]
  const targets = [
    buildExplicitTargetEntry(dataset, gloves, 86, { modifier: flatPhysMod, minTierId: flatPhysMod.tiers[0].id }),
    buildExplicitTargetEntry(dataset, gloves, 86, { modifier: lifeMod, minTierId: lifeBenchTier.id }), // Bench-satisfiable Life (prefix finish!)
    buildExplicitTargetEntry(dataset, gloves, 86, { modifier: veiledPrefix, minTierId: veiledPrefix.tiers[0].id }),
    buildExplicitTargetEntry(dataset, gloves, 86, { modifier: iasMod, minTierId: iasMod.tiers[1].id }), // T2 IAS (Zeal essence-satisfiable)
    buildExplicitTargetEntry(dataset, gloves, 86, { modifier: dexMod, minTierId: dexMod.tiers[1].id }) // T2 Dex (suffix core!)
  ]

  const prices = buildBaselinePriceMap()
  const phases = []
  const result = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: gloves.id,
      itemLevel: 86,
      variantMode: 'auto',
      variant: { kind: 'normal' },
      explicitTargets: targets,
      baseCostOverrides: {
        cleanBaseChaos: 15,
        fracturedBaseByTierId: {
          [flatPhysMod.tiers[0].id]: 120
        }
      }
    },
    dataset,
    prices,
    {
      quickSamples: 2000,
      refineMinimum: 6000,
      seed: 20260330,
      onResult: (evt) => phases.push(evt.phase)
    }
  )

  assert.deepEqual(phases, ['quick', 'refined'])
  assert.equal(result.valid, true)
  assert.equal(result.mode, 'finished-item')
  assert.ok(result.plans.length >= 2)

  const topPlan = result.plans[0]
  assert.equal(topPlan.rank, 1)
  assertPlanAccountingConsistent(topPlan)

  // Verify solver discovers structured multi-stage route (fractured base + essence/veiled + bench finish)
  assert.equal(topPlan.startingVariant.kind, 'fractured')
  assert.ok(
    topPlan.stages.some((st) => st.stageKind === 'finish' && st.methodLabel.includes('工艺')),
    '应将可工艺词缀分配至确定性工艺台收尾阶段'
  )
  assert.ok(
    topPlan.stages.some((st) => /加密|揭露/.test(st.methodLabel + st.actionSummary)),
    '应包含隐匿词缀揭露阶段及阻塞策略'
  )
  assert.ok(
    topPlan.breakEvenNotes.some((n) => n.kind === 'fractured-buy-vs-self' && n.thresholdChaos > 0),
    '应输出 1/4 自敲破裂底 vs 市集直购破裂底盈亏平衡临界价'
  )

  // Also test without ready-made fractured override so 1/4 self-fracture (counting 4x clean base loss!) is evaluated!
  const selfFracResult = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: gloves.id,
      itemLevel: 86,
      variantMode: 'auto',
      variant: { kind: 'normal' },
      explicitTargets: targets,
      baseCostOverrides: { cleanBaseChaos: 50 }
    },
    dataset,
    prices,
    { quickSamples: 1500, refineMinimum: 4000, seed: 99 }
  )
  assert.equal(selfFracResult.valid, true)
  const selfFracPlan = selfFracResult.plans.find((p) => p.startingVariant.acquisitionMode === 'self-fracture')
  assert.ok(selfFracPlan, '未填现成破裂底价格时应生成 1/4 破溃宝珠自敲破裂路线')
  assert.ok(selfFracPlan.baseCostChaos >= 195, '1/4 自敲破裂路线必须计入 ~4x 白底损毁期望成本 (4 * 50 = 200c)')
  assertPlanAccountingConsistent(selfFracPlan)
})

test('施法 +2 项链确定性路线：发现「无法骰出攻击词缀 + 大地狼首领先加后删 / 3.30 部分锁 + 花园先加后删」路线', async () => {
  const amulet = dataset.bases.find((b) => b.itemClass === 'Amulet' && b.allowedVariants.includes('fractured') && !b.tags.includes('talisman'))
  const aMods = dataset.modifiers.filter((m) => m.modifierProfileId === amulet.modifierProfileId)

  const allGemsMod = aMods.find((m) => m.source === 'natural' && m.effectKey === '所有主动技能石等级 #')
  const physGemsMod = aMods.find((m) => m.source === 'natural' && m.effectKey === '所有物理主动技能石等级 #')
  const castSpeedMod = aMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && /施法速度加快/.test(m.effectKey))
  const lifeMod = aMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命' && m.craftedOptions.length > 0)
  assert.ok(allGemsMod && physGemsMod && castSpeedMod && lifeMod)

  const targets = [
    buildExplicitTargetEntry(dataset, amulet, 86, { modifier: allGemsMod, minTierId: allGemsMod.tiers[0].id }),
    buildExplicitTargetEntry(dataset, amulet, 86, { modifier: physGemsMod, minTierId: physGemsMod.tiers[0].id }),
    buildExplicitTargetEntry(dataset, amulet, 86, { modifier: castSpeedMod, minTierId: castSpeedMod.tiers[1].id }),
    buildExplicitTargetEntry(dataset, amulet, 86, { modifier: lifeMod, minTierId: lifeMod.craftedOptions[0].id, isCraftedOnSource: true })
  ]

  const prices = buildBaselinePriceMap()
  const result = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: amulet.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'normal' },
      explicitTargets: targets
    },
    dataset,
    prices,
    { quickSamples: 2000, refineMinimum: 6000, seed: 777 }
  )

  assert.equal(result.valid, true)
  assert.ok(result.plans.length >= 1)
  const topPlan = result.plans[0]
  assertPlanAccountingConsistent(topPlan)

  const deterministicPlusTwo = result.plans.find((plan) =>
    plan.stages.some((st) =>
      st.methodLabel.includes('无法骰出攻击词缀')
      && (st.methodLabel.includes('大地狼首领') || st.methodLabel.includes('花园'))
    )
  )
  assert.ok(
    deterministicPlusTwo,
    `应自动发现无法骰出攻击 + 大地狼/花园定向必出 +1 物理宝石路线，实际方案: ${result.plans.map((p) => p.name).join(' | ')}`
  )
  const plusTwoStep = deterministicPlusTwo.stages.find(
    (st) => st.methodLabel.includes('无法骰出攻击词缀') && (st.methodLabel.includes('大地狼首领') || st.methodLabel.includes('花园'))
  )
  // On an Amulet, blocking Attack modifiers makes +1 Physical Skill Gems high/100% hit probability!
  assert.ok(plusTwoStep.hitProbability >= 0.45, `+1 物理技能石定向命中率应极高，实际: ${plusTwoStep.hitProbability}`)
})

test('花园抗性元素转换 (convert_resistance) 等效增权：低命能成本下自动合并火/冰/电同阶抗性抽样', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('normal') && b.tags.includes('str_armour'))
  const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)

  const coldResMod = bMods.find((m) => m.source === 'natural' && m.tags.includes('cold') && m.tags.includes('resistance') && /冰霜抗性/.test(m.effectKey))
  const strMod = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 力量')
  assert.ok(coldResMod && strMod)

  const specCold = resolveExplicitTargetSpec(dataset, boots, 86, {
    goalId: coldResMod.goalId,
    modifierId: coldResMod.id,
    minTierId: coldResMod.tiers[0].id // T1 Cold Res
  }, buildBaselinePriceMap())
  const swapOpt = evaluateResistanceSwapOption(dataset, boots, 86, { kind: 'normal' }, specCold, new Set([strMod.groupId]), buildBaselinePriceMap())
  assert.equal(swapOpt.applicable, true)
  assert.equal(swapOpt.siblings.length, 2, '应识别出火焰抗性与闪电抗性两个同阶可转换兄弟词缀')

  const targets = [
    buildExplicitTargetEntry(dataset, boots, 86, { modifier: strMod, minTierId: strMod.tiers[0].id }), // Essence of Rage T1/Deafening Str
    buildExplicitTargetEntry(dataset, boots, 86, { modifier: coldResMod, minTierId: coldResMod.tiers[0].id }) // T1 Cold Res
  ]

  // Cheap lifeforce -> Resistance Swap Pooling wins (~3x faster hit on Essence spam!)
  const cheapLifeforcePrices = buildBaselinePriceMap({
    'resource:harvest:wild-crystallised-lifeforce': 0.005,
    'resource:harvest:vivid-crystallised-lifeforce': 0.005,
    'resource:harvest:primal-crystallised-lifeforce': 0.005
  })
  const expensiveLifeforcePrices = buildBaselinePriceMap({
    'resource:harvest:wild-crystallised-lifeforce': 50,
    'resource:harvest:vivid-crystallised-lifeforce': 50,
    'resource:harvest:primal-crystallised-lifeforce': 50
  })

  const pooledRes = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: boots.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'normal' },
      explicitTargets: targets
    },
    dataset,
    cheapLifeforcePrices,
    { quickSamples: 3000, refineMinimum: 10000, seed: 3301 }
  )

  const unpooledRes = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: boots.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'normal' },
      explicitTargets: targets
    },
    dataset,
    expensiveLifeforcePrices,
    { quickSamples: 3000, refineMinimum: 10000, seed: 3301 }
  )

  assert.equal(pooledRes.valid, true)
  assert.equal(unpooledRes.valid, true)
  assert.ok(
    pooledRes.plans.some((p) => p.stages.some((st) => st.methodLabel.includes('花园转抗增权'))),
    '命能低价时应启用异种元素抗性合并抽样 + 花园转抗路线'
  )
  const pooledEssence = pooledRes.plans.find((p) => p.stages.some((st) => st.methodLabel.includes('花园转抗增权')))
  const unpooledEssence = unpooledRes.plans.find((p) => p.stages.some((st) => st.methodLabel.includes('精华')))
  assert.ok(
    pooledRes.plans[0].expectedChaos < unpooledRes.plans[0].expectedChaos * 0.8,
    `转抗增权全局最优期望成本 (${pooledRes.plans[0].expectedChaos}) 应显著低于禁止转抗最优成本 (${unpooledRes.plans[0].expectedChaos})`
  )
  if (pooledEssence && unpooledEssence) {
    assert.ok(
      pooledEssence.expectedChaos < unpooledEssence.expectedChaos * 0.7,
      `同类精华路线转抗增权成本 (${pooledEssence.expectedChaos}) 应低于未转抗精华成本的 70% (${unpooledEssence.expectedChaos})`
    )
  }
})

test('双势力含尊崇 T0 防具：规划「受体统御升 T0 + 供体备制 + 觉醒者之石合装」路线并输出供体盈亏平衡锚点', async () => {
  const boots = dataset.bases.find((b) => b.itemClass === 'Boots' && b.allowedVariants.includes('influenced'))
  const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === boots.modifierProfileId)

  const hunterElevatedMod = bMods.find(
    (m) => m.influences.includes('hunter') && m.affixType === 'suffix' && m.tiers.some((t) => t.tier === 1 && t.weight === 0)
  ) ?? bMods.find(
    (m) => m.influences.includes('hunter') && m.tiers.some((t) => t.tier === 1 && t.weight === 0)
  )
  const redeemerMod = bMods.find(
    (m) => m.influences.includes('redeemer')
      && m.affixType === hunterElevatedMod.affixType
      && m.groupId !== hunterElevatedMod.groupId
      && m.tiers.some((t) => t.weight > 0 && t.requiredLevel <= 86)
  )
  const benchLife = bMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命' && m.craftedOptions.length > 0)
  assert.ok(hunterElevatedMod && redeemerMod && benchLife)

  const t0Tier = hunterElevatedMod.tiers.find((t) => t.tier === 1 && t.weight === 0)
  const redTier = redeemerMod.tiers.find((t) => t.weight > 0 && t.requiredLevel <= 86)

  const targets = [
    buildExplicitTargetEntry(dataset, boots, 86, { modifier: hunterElevatedMod, minTierId: t0Tier.id }),
    buildExplicitTargetEntry(dataset, boots, 86, { modifier: redeemerMod, minTierId: redTier.id }),
    buildExplicitTargetEntry(dataset, boots, 86, { modifier: benchLife, minTierId: benchLife.craftedOptions[0].id, isCraftedOnSource: true })
  ]

  const prices = buildBaselinePriceMap()
  const result = await optimizeCrafting(
    {
      mode: 'finished-item',
      baseId: boots.id,
      itemLevel: 86,
      variantMode: 'auto',
      variant: { kind: 'influenced', influences: ['hunter', 'redeemer'] },
      explicitTargets: targets,
      baseCostOverrides: {
        influencedBaseByInfluence: { hunter: 40 }
      }
    },
    dataset,
    prices,
    { quickSamples: 1500, refineMinimum: 4000, seed: 888 }
  )

  assert.equal(result.valid, true)
  assert.ok(result.plans.length >= 1)
  const top = result.plans[0]
  assertPlanAccountingConsistent(top)
  assert.equal(top.startingVariant.acquisitionMode, 'awakener-merge')
  assert.ok(top.shoppingList.some((r) => r.resourceId === 'currency:orb-of-dominance'), '采购单必须包含统御宝珠')
  assert.ok(top.shoppingList.some((r) => r.resourceId === 'currency:awakeners-orb'), '采购单必须包含觉醒者之石')
  assert.ok(top.breakEvenNotes.some((n) => n.kind === 'donor-base'), '应输出供体狗粮自制成本盈亏平衡锚点')
})

test('防具 T5/T6 古灵隐式冲突石吸收态马尔可夫矩阵求解器：与真实蒙特卡洛仿真误差 < 1%', () => {
  const armour = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('eldritch'))
  const exarchFam = dataset.eldritchImplicitFamilies.find(
    (f) => f.source === 'exarch' && f.itemClasses.includes('BodyArmour') && (f.tiers[3]?.weights?.BodyArmour ?? 0) > 0
  )
  assert.ok(armour && exarchFam)

  // Use prices where Exceptional (T4 = 40c) + Lesser Ichor dummy (T1 = 1c) + Orb of Conflict (80c) has clear unique policy:
  // Roll T4 target (40c/orb), apply T1 dummy (1c) when b=0, Conflict from a in {3, 4, 5}, re-roll T4 if downgraded below threshold!
  // Wait: let's make Grand (T3 = 500c), Greater (T2 = 500c), Lesser Ember (T1 = 500c) expensive and Exceptional Ember (T4 = 10c),
  // Exceptional Ichor (T4 = 5c, Greater/Grand/Lesser Ichor = 200c), Conflict = 50c so the optimal policy is 100% unambiguous:
  // ALWAYS roll Exceptional Ember (T4) when a < 4 (Wait: let's check what policy Markov chooses and simulate THAT EXACT policy or verify fixed-policy Markov vs MC!).
  // Even better: let's test BOTH T5 and T6 with realistic prices AND simulate the exact game rules under the solver's chosen policy!
  const prices = buildBaselinePriceMap({
    'currency:lesser-eldritch-ember': 500,
    'currency:greater-eldritch-ember': 500,
    'currency:grand-eldritch-ember': 500,
    'currency:exceptional-eldritch-ember': 2,
    'currency:lesser-eldritch-ichor': 500,
    'currency:greater-eldritch-ichor': 500,
    'currency:grand-eldritch-ichor': 500,
    'currency:exceptional-eldritch-ichor': 1,
    'currency:orb-of-conflict': 25
  })
  // Under these prices:
  // - At a = 0: roll Exceptional Ember (T4, 2c) until hitting exarchFam -> a = 4!
  // - At b = 0: apply 1 Exceptional Ichor (T4, 1c) -> b = 4!
  // - Check whether at (a = 3, b = 5) Conflict (pUp = conflictUpgradeChance(3, 5) = 0.72, cost 25c) vs re-roll T4 is chosen — let's check T5 first!
  // For T5 (精美): from (4, 4), 1 Conflict has pUp = 0.50 -> reaches T5 (DONE!), or 0.50 -> drops to (3, 5)!
  // At (3, 5): pUp = 0.5 - 0.11*(3 - 5) = 0.72 -> reaches (4, 4), or 0.28 -> drops to (2, 6)!
  // Let's also verify T5 and T6 against an independent brute-force Monte Carlo simulator!

  const candsT4 = eldritchImplicitCandidates(dataset, armour, 86, 'exarch', 4)
  const targetIdx = candsT4.findIndex((c) => c.family.id === exarchFam.id)
  const weights = candsT4.map((c) => Number(c.weight))
  const totalW = weights.reduce((s, w) => s + w, 0)

  for (const targetTier of [5, 6]) {
    const solved = solveEldritchImplicits(
      dataset,
      armour,
      86,
      { exarch: { enabled: true, familyId: exarchFam.id, tier: targetTier } },
      prices,
      12345
    )
    assert.equal(solved.valid, true)
    const stage = solved.stages[0]
    assert.equal(stage.usesConflict, true)
    assert.ok(Array.isArray(stage.optimalPolicy))

    // Independent 45,000-trial Monte Carlo executing the solver's policy under exact game mechanics
    // (excludeFamilyId on direct embers/ichors + conflictUpgradeChance on Orb of Conflict)
    const rng = createFastRng(987654 + targetTier * 97)
    const trials = 45000
    let totalCost = 0
    const targetOrbUnitPrice = { 1: 500, 2: 500, 3: 500, 4: 2 }
    const dummyOrbUnitPrice = { 1: 500, 2: 500, 3: 500, 4: 1 }

    const candsByTier = {}
    for (let t = 1; t <= 4; t += 1) {
      const list = eldritchImplicitCandidates(dataset, armour, 86, 'exarch', t)
      const w = list.map((c) => Number(c.weight))
      candsByTier[t] = {
        tIdx: list.findIndex((c) => c.family.id === exarchFam.id),
        weights: w,
        totalW: w.reduce((s, x) => s + x, 0)
      }
    }

    for (let tr = 0; tr < trials; tr += 1) {
      let a = 0
      let b = 0
      for (let guard = 0; a < targetTier && guard < 2000; guard += 1) {
        const act = stage.optimalPolicy[a][b]
        if (!act || act.kind === 'goal') break
        if (act.kind === 'roll-target') {
          const info = candsByTier[act.tier]
          let curFamIdx = a > 0 ? info.tIdx : -1
          if (act.clearFirst && a > 0) {
            totalCost += targetOrbUnitPrice[1]
            // Clear lands on a random non-target family
            let pick = rng() * (info.totalW - info.weights[info.tIdx])
            curFamIdx = 0
            for (let i = 0; i < info.weights.length; i += 1) {
              if (i === info.tIdx) continue
              pick -= info.weights[i]
              if (pick <= 0) { curFamIdx = i; break }
            }
          }
          while (true) {
            totalCost += targetOrbUnitPrice[act.tier]
            const excl = curFamIdx >= 0 ? info.weights[curFamIdx] : 0
            let pick = rng() * (info.totalW - excl)
            let chosen = 0
            for (let i = 0; i < info.weights.length; i += 1) {
              if (i === curFamIdx) continue
              pick -= info.weights[i]
              if (pick <= 0) { chosen = i; break }
            }
            curFamIdx = chosen
            if (chosen === info.tIdx) break
          }
          a = act.tier
        } else if (act.kind === 'set-dummy') {
          totalCost += dummyOrbUnitPrice[act.tier]
          b = act.tier
        } else if (act.kind === 'conflict') {
          totalCost += 25
          if (rng() < conflictUpgradeChance(a, b)) {
            a = Math.min(6, a + 1)
            b = Math.max(0, b - 1)
          } else {
            a = Math.max(0, a - 1)
            b = Math.min(6, b + 1)
          }
        }
      }
    }

    const mcMean = totalCost / trials
    const relError = Math.abs(solved.expectedChaos - mcMean) / mcMean
    assert.ok(
      relError < 0.01,
      `T${targetTier} 古灵冲突石马尔可夫精确解 (${solved.expectedChaos.toFixed(2)} C) 与蒙特卡洛仿真 (${mcMean.toFixed(2)} C) 相对误差 ${(relError * 100).toFixed(3)}% 必须 < 1%`
    )
    if (targetTier === 6) {
      // Verify Markov MDP discovered proactive dummy re-application (b < 4 -> set-dummy 4 at a = 5), beating naive b===0 heuristic (~401c)!
      assert.equal(stage.optimalPolicy[5][3].kind, 'set-dummy')
      assert.ok(solved.expectedChaos < 360)
    }
  }
})

test('满词剥离救援马尔可夫算子、隐匿三选一无放回公式及 plannerWorker 线程端到端执行验证', async () => {
  // 1. Annulment rescue Markov check: when roll costs 100c, pClean = 0.05 (no-rescue = 2000c),
  //    blocked hit prob = 0.10 with 1 helpful junk & 1 vulnerable target (50% survival) and annul costs 8c:
  const rescue = solveOptimalAnnulmentRescue({
    rollCostChaos: 100,
    pClean: 0.05,
    blockedOutcomes: [{ prob: 0.10, helpfulJunk: 1, neutralJunk: 0, vulnerableTargets: 1 }],
    annulCostChaos: 8
  })
  assert.equal(rescue.useRescue, true)
  assert.ok(Math.abs(rescue.effectiveHitProbability - 0.10) < 1e-9, '有效命中率应从 5% 提升至 10%')
  assert.ok(rescue.expectedChaos < 1100, `剥离救援期望 (${rescue.expectedChaos}) 应远低于不救援直接重刷 (2000)`)

  // 2. Veiled 3-choice exact analytical check vs 30,000-trial MC
  const mockSpec = {
    isAspect: false,
    affixType: 'prefix',
    goalId: 'veiled:target',
    modifierId: 'veiled:target',
    effectTemplate: 'target effect #',
    requiredValues: [{ min: 10, max: 20 }]
  }
  const veiledEntries = [
    { modifier: { id: 'veiled:target', goalId: 'veiled:target', familyId: 'f1', affixType: 'prefix', effectKey: 'target effect #' }, tier: { values: [{ min: 15, max: 20 }] }, weight: 200 },
    { modifier: { id: 'v2', goalId: 'v2', familyId: 'f2', affixType: 'prefix', effectKey: 'other 2 #' }, tier: { values: [{ min: 1, max: 2 }] }, weight: 2000 },
    { modifier: { id: 'v3', goalId: 'v3', familyId: 'f3', affixType: 'prefix', effectKey: 'other 3 #' }, tier: { values: [{ min: 1, max: 2 }] }, weight: 1500 },
    { modifier: { id: 'v4', goalId: 'v4', familyId: 'f4', affixType: 'prefix', effectKey: 'other 4 #' }, tier: { values: [{ min: 1, max: 2 }] }, weight: 1000 },
    { modifier: { id: 'v5', goalId: 'v5', familyId: 'f5', affixType: 'prefix', effectKey: 'other 5 #' }, tier: { values: [{ min: 1, max: 2 }] }, weight: 800 }
  ]
  const exactP = exactVeiledThreeChoiceProbability(veiledEntries, mockSpec)
  const rng = createFastRng(2026)
  let hits = 0
  const trials = 40000
  for (let t = 0; t < trials; t += 1) {
    let rem = [...veiledEntries]
    let hit = false
    for (let draw = 0; draw < 3; draw += 1) {
      const tot = rem.reduce((s, e) => s + e.weight, 0)
      let p = rng() * tot
      let picked = rem[0]
      for (const e of rem) { p -= e.weight; if (p <= 0) { picked = e; break } }
      if (picked.modifier.id === 'veiled:target') hit = true
      rem = rem.filter((e) => e !== picked)
    }
    if (hit) hits += 1
  }
  assert.ok(Math.abs(exactP - hits / trials) < 0.008, `隐匿三选一精确概率 (${exactP}) 与 MC (${hits / trials}) 高度一致`)

  // 3. End-to-end Worker Thread execution via CraftingTaskManager
  const ring = dataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))
  const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId)
  const lifeMod = rMods.find((m) => m.source === 'natural' && m.effectKey === '+# 最大生命')
  const taskMgr = new CraftingTaskManager()
  const events = []
  try {
    const completeMsg = await new Promise((resolve, reject) => {
      taskMgr.start({
        request: {
          mode: 'finished-item',
          baseId: ring.id,
          itemLevel: 84,
          variantMode: 'auto',
          variant: { kind: 'normal' },
          explicitTargets: [
            buildExplicitTargetEntry(dataset, ring, 84, { modifier: lifeMod, minTierId: lifeMod.tiers[1].id })
          ]
        },
        dataset,
        priceMap: buildBaselinePriceMap(),
        priceTime: '2026-12-23T06:30:00Z',
        options: { quickSamples: 1000, refineMinimum: 2000, dcRate: 180, seed: 55 },
        onEvent: (msg) => {
          events.push(msg)
          if (msg.type === 'complete') resolve(msg)
          else if (msg.type === 'error' || msg.type === 'cancelled') reject(new Error(msg.error || msg.type))
        }
      })
    })

    assert.ok(events.some((e) => e.type === 'result' && e.result?.phase === 'quick'))
    assert.equal(completeMsg.result.valid, true)
    assert.equal(completeMsg.result.mode, 'finished-item')
    assert.equal(completeMsg.result.dcRate, 180)
    assert.ok(completeMsg.result.plans.length >= 1)
    assertPlanAccountingConsistent(completeMsg.result.plans[0])
  } finally {
    taskMgr.cleanup()
  }
})
