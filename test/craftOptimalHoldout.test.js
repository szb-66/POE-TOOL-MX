import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import {
  priceCostList,
  resolve330MetaCraftCost,
  resolveExplicitTargetSpec,
  sumCosts
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  computeExactMagicAltAug,
  computeExactRareRollDistribution,
  solveLockedRerollWithFullBrickMarkov
} from '../electron/modules/crafting/planner/exactRollMath.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildRealisticPriceMap() {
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
  return map
}

const prices = buildRealisticPriceMap()
const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
const findBase = (name) => dataset.bases.find((b) => b.name.includes(name))
const findHarvestReforge = (tag) => dataset.crafts.find((c) => c.provider === 'harvest' && c.effectKind === 'reforge_tag' && c.params?.tag === tag)
const findEssence = (spec, minTier = 7) =>
  spec.matchingEssences.find((e) => e.canReforgeRare && e.essenceTier >= minTier)
  || spec.matchingEssences.find((e) => e.canReforgeRare)
const buildSpecs = (base, ilvl, targets) => targets.map((t) => resolveExplicitTargetSpec(dataset, base, ilvl, t, prices))
const makeAffix = (spec, { fractured = false } = {}) => ({
  _modifier: spec.modifier,
  _tier: spec.requiredTier,
  goalId: spec.goalId,
  modifierId: spec.modifierId,
  tierId: spec.minTierId,
  groupId: spec.groupId,
  affixType: spec.affixType,
  fractured,
  valueRanges: spec.requiredValues
})

test('二轮独立盲测验收组固化回归（HO2-01..HO2-06）：6/6 自动策略 <= 社区最强成熟攻略、0 policy:null、0 非法且含同侧破裂古灵 MDP 精确收敛', async () => {
  const summaryRows = []

  const runHoldoutCase = async ({
    id,
    title,
    base,
    itemLevel,
    request,
    targets,
    matureEval,
    autoTrials = 600,
    matureTrials = 300,
    strictMaxRelErr = 0.12,
    extraAssert = null
  }) => {
    const specs = buildSpecs(base, itemLevel, targets)
    const mature = await matureEval(specs)
    const matureMc = simulatePolicyMonteCarlo(mature.policy, {
      dataset,
      base,
      itemLevel,
      variant: mature.variant || normalVariant,
      targetSpecs: specs,
      priceMap: prices,
      baseCostChaos: mature.baseCostChaos || 0,
      trials: matureTrials,
      seed: 2026120 + summaryRows.length * 31
    })
    assert.equal(matureMc.illegalCount, 0, `[${id}] 成熟对照策略必须 0 非法: ${JSON.stringify(matureMc.sampleErrors)}`)
    assert.equal(matureMc.successRate, 1, `[${id}] 成熟对照策略必须 100% 达标`)

    const autoRes = await optimizeFinishedEquipment(request, dataset, prices, {
      includePolicy: true,
      seed: 2026220 + summaryRows.length * 17
    })
    assert.equal(autoRes.valid, true, `[${id}] 自动求解器必须返回有效结果`)
    assert.ok(autoRes.plans.length >= 1, `[${id}] 至少返回 1 条候选策略`)
    for (const plan of autoRes.plans) {
      assert.ok(plan.policy && typeof plan.policy === 'object', `[${id}] 禁止 policy: null 绕过真值校验: ${plan.name}`)
      const leg = validatePolicyLegality(plan.policy, dataset, base, itemLevel, plan.startingVariant)
      assert.equal(leg.legal, true, `[${id}] 候选方案静态合法性校验失败: ${leg.violations?.join('; ')}`)
    }

    const top = autoRes.plans[0]
    const autoMc = simulatePolicyMonteCarlo(top.policy, {
      dataset,
      base,
      itemLevel,
      variant: top.startingVariant,
      targetSpecs: specs,
      priceMap: prices,
      baseCostChaos: top.baseCostChaos || 0,
      trials: autoTrials,
      seed: 2026320 + summaryRows.length * 37
    })
    assert.equal(autoMc.illegalCount, 0, `[${id}] 自动 Top-1 必须 0 非法: ${JSON.stringify(autoMc.sampleErrors)}`)
    assert.equal(autoMc.successRate, 1, `[${id}] 自动 Top-1 必须 100% 达标`)

    const relErr = Math.abs(top.expectedChaos - autoMc.meanChaos) / Math.max(1, autoMc.meanChaos)
    const tol = Math.max(3.5 * autoMc.stdErrChaos, autoMc.meanChaos * strictMaxRelErr, 25)
    assert.ok(
      Math.abs(top.expectedChaos - autoMc.meanChaos) <= tol,
      `[${id}] 自动解析 (${top.expectedChaos.toFixed(1)}c) 与 MC (${autoMc.meanChaos.toFixed(1)}±${(1.96 * autoMc.stdErrChaos).toFixed(1)}c, 误差 ${(relErr * 100).toFixed(2)}%) 偏差过大`
    )

    const matureRef = Number.isFinite(mature.expectedChaos) ? mature.expectedChaos : matureMc.meanChaos
    assert.ok(
      top.expectedChaos <= matureRef * (1 + 1e-6) && autoMc.meanChaos <= matureMc.meanChaos + 3 * (autoMc.stdErrChaos + matureMc.stdErrChaos),
      `[${id}] 红线违背！自动 (${top.expectedChaos.toFixed(1)}c / MC ${autoMc.meanChaos.toFixed(1)}c) 劣于成熟 (${matureRef.toFixed(1)}c / MC ${matureMc.meanChaos.toFixed(1)}c)`
    )

    if (extraAssert) extraAssert({ autoRes, top, specs, autoMc, mature, matureMc, relErr })

    const pct = ((autoMc.meanChaos - matureMc.meanChaos) / Math.max(1e-9, matureMc.meanChaos)) * 100
    summaryRows.push({
      id, title,
      matureMc,
      autoA: top.expectedChaos,
      autoMc,
      relErr: relErr * 100,
      pct,
      route: top.name
    })
  }

  // HO2-01: Maxroll 三元素脊弓 (ilvl 84: >=T2 火/冰/电点伤 + >=T2 攻速 + >=T4/工艺暴击)
  {
    const bow = findBase('脊弓')
    const bMods = dataset.modifiers.filter((m) => m.modifierProfileId === bow.modifierProfileId && m.source === 'natural')
    const flatFire = bMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备附加 # - # 基础火焰伤害')
    const flatCold = bMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备附加 # - # 基础冰霜伤害')
    const flatLight = bMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备附加 # - # 基础闪电伤害')
    const ias = bMods.find((m) => m.affixType === 'suffix' && m.effectKey === '攻击速度加快 #%')
    const crit = bMods.find((m) => m.affixType === 'suffix' && m.effectKey === '该装备的攻击暴击率提高 #%')
    const critBenchTier = crit.tiers.find((t) => t.tier === 4) || crit.tiers[3]
    const targets = [
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: flatFire, minTierId: flatFire.tiers[1].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: flatCold, minTierId: flatCold.tiers[1].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: flatLight, minTierId: flatLight.tiers[1].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: ias, minTierId: ias.tiers[1].id }),
      buildExplicitTargetEntry(dataset, bow, 84, { modifier: crit, minTierId: critBenchTier.id })
    ]
    await runHoldoutCase({
      id: 'HO2-01', title: 'Maxroll 三元素脊弓（ilvl84 三T2元素点伤+T2攻速+暴击）', base: bow, itemLevel: 84,
      request: { mode: 'finished-item', baseId: bow.id, itemLevel: 84, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 300, matureTrials: 200,
      matureEval: (specs) => {
        // Maxroll: Deafening Anger self-fracture -> Deafening Hatred for 3 ele prefixes (open suffix) -> Lock Prefixes + Harvest Speed -> Bench Crit
        const [sFire, sCold, sLight, sIas, sCrit] = specs
        const deafAnger = findEssence(sFire, 7)
        const deafHatred = findEssence(sCold, 7)
        const speedCraft = findHarvestReforge('speed')
        return {
          expectedChaos: Infinity,
          policy: {
            kind: 'self-fracture',
            cleanBaseChaos: 0,
            targetSpec: sFire,
            exactFourModRare: false,
            prepPolicy: { kind: 'joint-roll', rollKind: 'essence', essence: deafAnger, targetSpecs: [sFire], reqOpenP: 0, reqOpenS: 0 },
            postFracturePolicy: {
              kind: 'two-side-staged', firstSide: 'prefix', firstSideSpecs: [sFire, sCold, sLight],
              stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: deafHatred, targetSpecs: [sCold, sLight], reqOpenP: 0, reqOpenS: 1 },
              stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-2-prefixes', harvestTag: 'speed', harvestCost: speedCraft.cost, targetSpecs: [sIas], reqOpenAfter: 1 },
              finish: { benchSpecs: [sCrit], aspectSpec: null, usesMultimod: false }
            }
          }
        }
      }
    })
  }

  // HO2-02: CI 纯高能盾巫妖之冠 (ilvl 86: T1平ES + >=T2%ES + >=T2智慧 + >=T2混抗) + P2 同侧破裂古灵 MDP 精度核验!
  {
    const helm = findBase('巫妖之冠')
    const hMods = dataset.modifiers.filter((m) => m.modifierProfileId === helm.modifierProfileId && m.source === 'natural')
    const flatEs = hMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大能量护盾')
    const pctEs = hMods.find((m) => m.affixType === 'prefix' && m.effectKey === '该装备的能量护盾提高 #%')
    const intel = hMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+# 智慧')
    const chaos = hMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 混沌抗性')
    const targets = [
      buildExplicitTargetEntry(dataset, helm, 86, { modifier: flatEs, minTierId: flatEs.tiers[0].id }),
      buildExplicitTargetEntry(dataset, helm, 86, { modifier: pctEs, minTierId: pctEs.tiers[1].id }),
      buildExplicitTargetEntry(dataset, helm, 86, { modifier: intel, minTierId: intel.tiers[1].id }),
      buildExplicitTargetEntry(dataset, helm, 86, { modifier: chaos, minTierId: chaos.tiers[1].id })
    ]
    await runHoldoutCase({
      id: 'HO2-02', title: 'CI 纯高能盾巫妖之冠（T1平ES+T2%ES+T2智慧+T2混抗）', base: helm, itemLevel: 86,
      request: { mode: 'finished-item', baseId: helm.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 1200, matureTrials: 60, strictMaxRelErr: 0.06,
      matureEval: (specs) => {
        // Reddit / PoE-Vault CI helm: Deafening Envy for Int + Chaos -> Eldritch Chaos spam prefixes
        const [sFlat, sPct, sInt, sChaos] = specs
        const deafEnvy = findEssence(sChaos, 7)
        return {
          expectedChaos: Infinity,
          policy: {
            kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sInt, sChaos],
            stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: deafEnvy, targetSpecs: [sInt, sChaos], reqOpenP: 0, reqOpenS: 0 },
            stage2: { mode: 'eldritch-chaos', targetSpecs: [sFlat, sPct], reqOpenAfter: 0, useEldritchRescue: true }
          }
        }
      },
      extraAssert: ({ top, autoMc, relErr }) => {
        assert.ok(relErr <= 0.05, `[HO2-02] P2 同侧破裂古灵 MDP 屏蔽后解析 (${top.expectedChaos.toFixed(1)}c) 与 MC (${autoMc.meanChaos.toFixed(1)}±${(1.96 * autoMc.stdErrChaos).toFixed(1)}c) 误差应 <= 5%，实得 ${(relErr * 100).toFixed(2)}%`)
      }
    })
  }

  // HO2-03: 大法师魔力施法紫晶戒 (ilvl 85: >=T2魔力 + >=T2生命 + 纯工艺 -7..-6 非吟唱魔耗 + T1施法 + >=T2电抗)
  {
    const ring = findBase('紫晶戒指')
    const rMods = dataset.modifiers.filter((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural')
    const mana = rMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大魔力')
    const life = rMods.find((m) => m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
    const cast = rMods.find((m) => m.affixType === 'suffix' && m.effectKey === '施法速度加快 #%')
    const light = rMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 闪电抗性')
    const manaCost = dataset.modifiers.find((m) => m.modifierProfileId === ring.modifierProfileId && m.affixType === 'prefix' && m.craftedOptions?.some((o) => o.text.includes('非吟唱技能的总魔力消耗')))
    const optMinus7 = manaCost.craftedOptions.find((o) => o.values?.[0]?.min === -7)
    const targets = [
      buildExplicitTargetEntry(dataset, ring, 85, { modifier: mana, minTierId: mana.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 85, { modifier: life, minTierId: life.tiers[1].id }),
      buildExplicitTargetEntry(dataset, ring, 85, { modifier: manaCost, minTierId: optMinus7.id }),
      buildExplicitTargetEntry(dataset, ring, 85, { modifier: cast, minTierId: cast.tiers[0].id }),
      buildExplicitTargetEntry(dataset, ring, 85, { modifier: light, minTierId: light.tiers[1].id })
    ]
    await runHoldoutCase({
      id: 'HO2-03', title: '大法师魔力施法紫晶戒（T2魔力+T2生命+-7魔耗+T1施法+T2电抗）', base: ring, itemLevel: 85,
      request: { mode: 'finished-item', baseId: ring.id, itemLevel: 85, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 600, matureTrials: 200,
      matureEval: (specs) => {
        // Archmage Guide: Alt+Aug+Regal self-fracture T2 Mana -> Deafening Misery for Cast+Light -> Lock Suffixes + Harvest Life -> Bench -7 Mana Cost
        const [sMana, sLife, sCost, sCast, sLight] = specs
        const deafMisery = findEssence(sCast, 7)
        const lifeCraft = findHarvestReforge('life')
        return {
          expectedChaos: Infinity,
          policy: {
            kind: 'self-fracture',
            cleanBaseChaos: 0,
            targetSpec: sMana,
            exactFourModRare: true,
            prepPolicy: { kind: 'alt-aug-regal', targetSpecs: [sMana], useAug: true, requireRegal: true, padToFourModsForFracture: true, reqOpenP: 0, reqOpenS: 0 },
            postFracturePolicy: {
              kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sCast, sLight],
              stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: deafMisery, targetSpecs: [sCast, sLight], reqOpenP: 1, reqOpenS: 0 },
              stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'life', harvestCost: lifeCraft.cost, targetSpecs: [sLife], reqOpenAfter: 1 },
              finish: { benchSpecs: [sCost], aspectSpec: null, usesMultimod: false }
            }
          }
        }
      },
      extraAssert: ({ specs }) => {
        assert.ok(specs[2].qualifyingBenchOption?.option?.text?.includes('-7'), '[HO2-03] 必须严格使用 T1 (-7—-6) 非吟唱魔耗工艺')
      }
    })
  }

  // HO2-04: 法系 +1 闪电法术巨人魔盾 (ilvl 86: +1闪电法术 + >=T3法伤 + T1法暴 + >=T2混抗)
  {
    const shield = findBase('巨人魔盾')
    const shMods = dataset.modifiers.filter((m) => m.modifierProfileId === shield.modifierProfileId && m.source === 'natural')
    const lightGem = shMods.find((m) => m.affixType === 'prefix' && m.effectKey === '所有闪电法术主动技能石等级 #')
    const spellDmg = shMods.find((m) => m.affixType === 'prefix' && m.effectKey === '法术伤害提高 #%')
    const spellCrit = shMods.find((m) => m.affixType === 'suffix' && m.effectKey === '法术暴击几率提高 #%')
    const chaos = shMods.find((m) => m.affixType === 'suffix' && m.effectKey === '+#% 混沌抗性')
    const targets = [
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: lightGem, minTierId: lightGem.tiers[0].id }),
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: spellDmg, minTierId: spellDmg.tiers[2].id }),
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: spellCrit, minTierId: spellCrit.tiers[0].id }),
      buildExplicitTargetEntry(dataset, shield, 86, { modifier: chaos, minTierId: chaos.tiers[1].id })
    ]
    await runHoldoutCase({
      id: 'HO2-04', title: '法系 +1 闪电法术巨人魔盾（+1电+T3法伤+T1法暴+T2混抗）', base: shield, itemLevel: 86,
      request: { mode: 'finished-item', baseId: shield.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 500, matureTrials: 150,
      matureEval: (specs) => {
        // Reddit Caster Shield: Self-fracture +1 Light -> Deafening Scorn/Envy for Spell Crit + Chaos -> Lock Suffixes + Harvest Caster for Spell Dmg
        const [sGem, sDmg, sCrit, sChaos] = specs
        const deafEnvy = findEssence(sChaos, 7)
        const casterCraft = findHarvestReforge('caster')
        return {
          expectedChaos: Infinity,
          policy: {
            kind: 'self-fracture',
            cleanBaseChaos: 0,
            targetSpec: sGem,
            exactFourModRare: true,
            prepPolicy: { kind: 'alt-aug-regal', targetSpecs: [sGem], useAug: true, requireRegal: true, padToFourModsForFracture: true, reqOpenP: 0, reqOpenS: 0 },
            postFracturePolicy: {
              kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sCrit, sChaos],
              stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: deafEnvy, targetSpecs: [sCrit, sChaos], reqOpenP: 1, reqOpenS: 0 },
              stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'caster', harvestCost: casterCraft.cost, targetSpecs: [sDmg], reqOpenAfter: 0 }
            }
          }
        }
      }
    })
  }

  // HO2-05: 混沌持续伤符文匕首白金波刃 (ilvl 84: +1混沌法术 + 工艺持续伤% + >=T2混沌持续伤加成 + >=T2施法速度)
  {
    const dagger = findBase('白金波刃')
    const dMods = dataset.modifiers.filter((m) => m.modifierProfileId === dagger.modifierProfileId)
    const chaosGem = dMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '所有混沌法术主动技能石等级 #')
    const dotBench = dMods.find((m) => m.source === 'crafted' && m.affixType === 'prefix' && m.effectKey === '持续伤害提高 #%')
    const cdotMulti = dMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 混沌持续伤害加成')
    const castSpd = dMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '施法速度加快 #%')
    const targets = [
      buildExplicitTargetEntry(dataset, dagger, 84, { modifier: chaosGem, minTierId: chaosGem.tiers[0].id }),
      buildExplicitTargetEntry(dataset, dagger, 84, { modifier: dotBench, minTierId: dotBench.craftedOptions[0].id }),
      buildExplicitTargetEntry(dataset, dagger, 84, { modifier: cdotMulti, minTierId: cdotMulti.tiers[1].id }),
      buildExplicitTargetEntry(dataset, dagger, 84, { modifier: castSpd, minTierId: castSpd.tiers[1].id })
    ]
    await runHoldoutCase({
      id: 'HO2-05', title: '混沌持续伤白金波刃（+1混沌+工艺持续伤+T2混沌DoT加成+T2施法）', base: dagger, itemLevel: 84,
      request: { mode: 'finished-item', baseId: dagger.id, itemLevel: 84, variantMode: 'auto', explicitTargets: targets },
      targets, autoTrials: 600, matureTrials: 200,
      matureEval: (specs) => {
        // Reddit Chaos DoT Dagger: Harvest Chaos self-fracture Chaos DoT Multi -> Deafening Misery for Cast -> Lock Suffixes + Harvest Chaos for +1 Chaos -> Bench DoT%
        const [sGem, sDotBench, sCdot, sCast] = specs
        const deafMisery = findEssence(sCast, 7)
        const chaosCraft = findHarvestReforge('chaos')
        return {
          expectedChaos: Infinity,
          policy: {
            kind: 'self-fracture',
            cleanBaseChaos: 0,
            targetSpec: sCdot,
            exactFourModRare: false,
            prepPolicy: { kind: 'joint-roll', rollKind: 'harvest-reforge', harvestTag: 'chaos', harvestCost: chaosCraft.cost, targetSpecs: [sCdot], reqOpenP: 0, reqOpenS: 0 },
            postFracturePolicy: {
              kind: 'two-side-staged', firstSide: 'suffix', firstSideSpecs: [sCdot, sCast],
              stage1Policy: { kind: 'joint-roll', rollKind: 'essence', essence: deafMisery, targetSpecs: [sCast], reqOpenP: 1, reqOpenS: 0 },
              stage2: { mode: 'locked-harvest', lockKind: 'bench-lock', lockMetaId: 'lock-suffixes', harvestTag: 'chaos', harvestCost: chaosCraft.cost, targetSpecs: [sGem], reqOpenAfter: 1 },
              finish: { benchSpecs: [sDotBench], aspectSpec: null, usesMultimod: false }
            }
          }
        }
      }
    })
  }

  // HO2-06: 「多来源复合陷阱」督军海怪护手剪贴板（冗余督军 + fractured T1生命 + T1%护甲 + 精华专属18%攻速 + T1混抗 + crafted火抗）+ P2 同侧破裂古灵 MDP 精度核验!
  {
    const trapGloveText = [
      '物品类别: 手套',
      '稀 有 度: 稀有',
      '血怒 铁拳',
      '海怪护手',
      '--------',
      '护甲: 420',
      '--------',
      '物品等级: 86',
      '--------',
      '+120 最大生命 (fractured)',
      '该装备的护甲提高 96%',
      '攻击速度加快 18%',
      '+34% 混沌抗性',
      '+35% 火焰抗性 (crafted)',
      '--------',
      '督军物品'
    ].join('\n')
    const parsed = parseFinishedItemTarget(dataset, trapGloveText)
    assert.ok(parsed.baseId && parsed.explicitTargets.length === 5, '[HO2-06] 督军海怪护手剪贴板必须完整解析 5 条目标词缀')
    assert.equal(parsed.unmappedLines.length, 0, `[HO2-06] 必须 0 未映射词条，实得: ${JSON.stringify(parsed.unmappedLines)}`)
    const glove = dataset.bases.find((b) => b.id === parsed.baseId)
    const warlordVar = { kind: 'influenced', influences: ['warlord'], fracturedTierId: null, implicits: [] }

    await runHoldoutCase({
      id: 'HO2-06', title: '「多来源复合陷阱」督军海怪护手剪贴板（去势力+精华18%攻速+古灵MDP）', base: glove, itemLevel: 86,
      request: { mode: 'finished-item', baseId: glove.id, itemLevel: 86, variantMode: 'auto', variant: parsed.variant, explicitTargets: parsed.explicitTargets },
      targets: parsed.explicitTargets, autoTrials: 1200, matureTrials: 30, strictMaxRelErr: 0.06,
      matureEval: async () => {
        const lockedRes = await optimizeFinishedEquipment({
          mode: 'finished-item', baseId: glove.id, itemLevel: 86, variantMode: 'locked', variant: warlordVar, explicitTargets: parsed.explicitTargets
        }, dataset, prices, { includePolicy: true })
        assert.equal(lockedRes.valid, true)
        return {
          expectedChaos: lockedRes.plans[0].expectedChaos,
          variant: warlordVar,
          policy: lockedRes.plans[0].policy
        }
      },
      extraAssert: ({ top, autoMc, relErr }) => {
        assert.equal(top.startingVariant.influences.length, 0, '[HO2-06] 自动寻优必须彻底剥离冗余督军势力以解锁破裂与古灵通货')
        assert.ok(relErr <= 0.05, `[HO2-06] P2 同侧破裂古灵 MDP 屏蔽后解析 (${top.expectedChaos.toFixed(1)}c) 与 MC (${autoMc.meanChaos.toFixed(1)}±${(1.96 * autoMc.stdErrChaos).toFixed(1)}c) 误差应 <= 5%，实得 ${(relErr * 100).toFixed(2)}%`)
      }
    })
  }

  console.log('\n================ 二轮独立盲测验收回归组（HO2-01..HO2-06）· 真值对比总表 ================')
  for (const r of summaryRows) {
    console.log(
      `${r.id} | 成熟MC=${r.matureMc.meanChaos.toFixed(1)}±${(1.96 * r.matureMc.stdErrChaos).toFixed(1)}c | `
      + `自动解析=${r.autoA.toFixed(1)}c (MC=${r.autoMc.meanChaos.toFixed(1)}±${(1.96 * r.autoMc.stdErrChaos).toFixed(1)}c, 误差=${r.relErr.toFixed(2)}%) | `
      + `省幅=${r.pct.toFixed(1)}% | ${r.title}\n      自动路线: ${r.route}`
    )
  }
  console.log('========================================================================================\n')
})
