import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftState, normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers, mutableAffixes, resolveProtectedAffixSet } from '../electron/modules/crafting/craftState.js'
import { bucketModifierFamilies, pickWeighted, rollAffixCount } from '../electron/modules/crafting/actionProviders.js'
import { createFossilPoolTransform, FOSSIL_DEFINITIONS } from '../electron/modules/crafting/fossilRules.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { executeManualBenchCraft, listManualBenchCrafts } from '../electron/modules/crafting/manual/essenceAndBench.js'
import { executeManualBeastcraft, listManualBeastcrafts } from '../electron/modules/crafting/manual/beastcraft.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { buildExplicitTargetEntry } from '../electron/modules/crafting/planner/targetParser.js'
import { createFastRng, resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  computeExactRareRollDistribution,
  computeExactRemainingJunkWeights
} from '../electron/modules/crafting/planner/exactRollMath.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildIntlSnapshotPriceMap() {
  const map = {
    'currency:chaos': 1,
    'currency:divine': 228.9,
    'currency:exalted': 15,
    'currency:foulborn-exalted': 65,
    'currency:foulborn-regal': 20,
    'currency:foulborn-augmentation': 10,
    'currency:annulment': 18,
    'currency:alteration': 0.25,
    'currency:augmentation': 0.05,
    'currency:transmutation': 0.02,
    'currency:regal': 1,
    'currency:alchemy': 0.15,
    'currency:scouring': 0.5,
    'currency:blessed': 0.5,
    'currency:sacred': 28.4,
    'currency:fracturing': 1750,
    'currency:veiled-chaos-orb': 55,
    'currency:veiled-exalted-orb': 1200,
    'currency:orb-of-dominance': 350,
    'currency:awakeners-orb': 320,
    'currency:orb-of-conflict': 110,
    'currency:eldritch-chaos': 35,
    'currency:eldritch-exalted': 20,
    'currency:eldritch-annulment': 25,
    'currency:lesser-eldritch-ember': 1,
    'currency:greater-eldritch-ember': 3,
    'currency:grand-eldritch-ember': 10,
    'currency:exceptional-eldritch-ember': 55,
    'currency:lesser-eldritch-ichor': 1,
    'currency:greater-eldritch-ichor': 3,
    'currency:grand-eldritch-ichor': 10,
    'currency:exceptional-eldritch-ichor': 55,
    'currency:crusader-exalted': 140,
    'currency:redeemer-exalted': 130,
    'currency:hunter-exalted': 210,
    'currency:warlord-exalted': 135,
    'resource:harvest:wild-crystallised-lifeforce': 0.02,
    'resource:harvest:vivid-crystallised-lifeforce': 0.025,
    'resource:harvest:primal-crystallised-lifeforce': 0.02,
    'resource:harvest:sacred-crystallised-lifeforce': 200,
    'beast:wild-bristle-matron': 196,
    'beast:craicic-chimeral': 150,
    'beast:farric-wolf-alpha': 60,
    'beast:farric-lynx-alpha': 45,
    'beast:farrul-first-of-the-plains': 65,
    'beast:fenumus-first-of-the-night': 60,
    'beast:saqawal-first-of-the-sky': 40,
    'beast:craiceann-first-of-the-deep': 35,
    'resonator:primitive': 2,
    'resonator:potent': 8,
    'resonator:powerful': 25,
    'resonator:prime': 487.5,
    'fossil:corroded': 45,
    'fossil:metallic': 32,
    'fossil:shuddering': 50.7,
    'fossil:bound': 32.4,
    'fossil:jagged': 35.7
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          map[`essence:${tier.sourceItem.id}`] = t >= 8 ? 40 : t === 7 ? 12 : t === 6 ? 3.5 : 1.5
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in map)) {
          map[c.resourceId] = c.resourceId === 'fossil:faceted' ? 180 : 10
        }
      }
    }
  }
  return map
}

const intlPrices = buildIntlSnapshotPriceMap()

test('P0-1 (Item 452): resolveProtectedAffixSet 在 1 破裂 + 2 普通前缀 + lock-2-prefixes 下 10,000 次抽样双非破裂同时存活率精确收敛于 1/3', () => {
  const mk = (id, extra = {}) => ({
    goalId: id,
    modifierId: id,
    tierId: id,
    groupId: id,
    affixType: 'prefix',
    source: 'natural',
    name: id,
    tierName: 'T1',
    text: '+(10—50) 测试',
    rolledText: '+25 测试',
    valueRanges: [{ min: 10, max: 50 }],
    rolledValues: [25],
    displayTags: [],
    weight: 100,
    fractured: false,
    metaCraft: false,
    ...extra
  })

  const stateLock2 = normalizeCraftState({
    rarity: 'rare',
    prefixes: [mk('frac', { fractured: true }), mk('spell'), mk('minion')],
    suffixes: [],
    meta: { lockedPrefixCount: 2 }
  })
  const [f, p1, p2] = stateLock2.prefixes

  // Deterministic mutableAffixes MUST recognize that non-fractured prefixes are still vulnerable when total (3) > lock (2)!
  const detMutable = mutableAffixes(stateLock2, { respectMeta: true })
  assert.equal(detMutable.length, 2, '1破裂+2普通+2锁前下，确定性可变词缀检查必须返回 2 条非破裂词（绝不可误判为全受保护）')

  const rng = createFastRng(20260452)
  const N = 10000
  let bothAlive = 0
  let p1Alive = 0
  let p2Alive = 0
  for (let i = 0; i < N; i += 1) {
    const keep = resolveProtectedAffixSet(stateLock2, rng)
    assert.equal(keep.has(f), true, '破裂词必须 100% 受保护')
    const has1 = keep.has(p1)
    const has2 = keep.has(p2)
    if (has1) p1Alive += 1
    if (has2) p2Alive += 1
    if (has1 && has2) bothAlive += 1
    assert.ok(keep.size === 2 || keep.size === 3, '2锁抽中破裂词时保护 2 条，未抽中破裂词时保护 3 条')
  }

  const bothRate = bothAlive / N
  assert.ok(
    Math.abs(bothRate - 1 / 3) < 0.015,
    `1破裂+2非破裂在 2锁前下双非破裂同时存活率应精确收敛于 33.33% (1/3)，实测 ${(bothRate * 100).toFixed(2)}%`
  )
  assert.ok(Math.abs(p1Alive / N - 2 / 3) < 0.015)
  assert.ok(Math.abs(p2Alive / N - 2 / 3) < 0.015)

  // Contrast: full lock (lock-prefixes) -> 100% survival; 1 frac + 1 non-frac + lock-2 -> 100% survival
  const stateFull = normalizeCraftState({
    rarity: 'rare',
    prefixes: [mk('frac', { fractured: true }), mk('spell'), mk('minion')],
    suffixes: [],
    meta: { prefixesLocked: true, lockedPrefixCount: Infinity }
  })
  assert.equal(mutableAffixes(stateFull, { respectMeta: true }).length, 0)
  assert.equal(resolveProtectedAffixSet(stateFull, rng).size, 3)

  const state2Total = normalizeCraftState({
    rarity: 'rare',
    prefixes: [mk('frac', { fractured: true }), mk('spell')],
    suffixes: [],
    meta: { lockedPrefixCount: 2 }
  })
  assert.equal(mutableAffixes(state2Total, { respectMeta: true }).length, 0)
  assert.equal(resolveProtectedAffixSet(state2Total, rng).size, 2)
})

test('P0-2 (Item 452): exactRollMath 重尾 4 孔化石池（腐蚀+金属+震颤+绑缚）守恒校验与 50,000 次真实抽样一致', () => {
  // Unit test for heavy-tail conservation table
  const heavyWeights = [1100000, ...Array.from({ length: 17 }, () => 24612)]
  const rem = computeExactRemainingJunkWeights(heavyWeights)
  const totalW = heavyWeights.reduce((a, b) => a + b, 0)
  const minAfter2 = heavyWeights.slice(2).reduce((a, b) => a + b, 0)
  assert.equal(rem[0], totalW)
  assert.ok(rem[2] >= minAfter2 && rem[2] > 350000, `k=2 剩余期望权重必须严格守恒且不低于最小 16 组之和 (${minAfter2})，实得 ${rem[2]}`)

  // Real Convoking Wand iLvl 78 4-socket Corroded + Metallic + Shuddering + Bound
  const wand = dataset.bases.find((b) => b.name.includes('召集法杖'))
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === wand.modifierProfileId && m.source === 'natural')
  const mMinionDmg = mods.find((m) => m.affixType === 'prefix' && m.effectKey === '召唤生物的伤害提高 #%')
  const mAllSpell = mods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.text.includes('所有法术') && t.text.includes('+1')))
  const mAllMinion = mods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.text.includes('所有召唤生物') && t.text.includes('+1')))
  const t2Dmg = mMinionDmg.tiers.find((t) => t.tier === 2)
  const variant = { kind: 'fractured', influences: [], fracturedTierId: t2Dmg.id, implicits: [] }
  const baseFrac = [{
    goalId: mMinionDmg.goalId,
    modifierId: mMinionDmg.id,
    tierId: t2Dmg.id,
    groupId: mMinionDmg.groupId,
    affixType: 'prefix',
    fractured: true,
    _modifier: mMinionDmg,
    _tier: t2Dmg
  }]
  const fossils4 = ['corroded', 'metallic', 'shuddering', 'bound'].map((id) => FOSSIL_DEFINITIONS.find((f) => f.id === id))
  const pool4 = eligibleModifierTiers(dataset, wand, 78, variant, { prefixes: baseFrac, suffixes: [] }, {
    sources: ['natural'],
    poolTransform: createFossilPoolTransform(fossils4)
  })
  const specs = [
    resolveExplicitTargetSpec(dataset, wand, 78, buildExplicitTargetEntry(dataset, wand, 78, { modifier: mAllSpell, minTierId: mAllSpell.tiers[0].id }), intlPrices),
    resolveExplicitTargetSpec(dataset, wand, 78, buildExplicitTargetEntry(dataset, wand, 78, { modifier: mAllMinion, minTierId: mAllMinion.tiers[0].id }), intlPrices)
  ]

  const dp = computeExactRareRollDistribution({
    basePrefixes: baseFrac,
    baseSuffixes: [],
    maxP: 3,
    maxS: 3,
    mainPool: pool4,
    targetSpecs: specs,
    reqOpenP: 0,
    reqOpenS: 1
  })
  const slot3p2s = dp.hitSlotDist.find((s) => s.p === 3 && s.s === 2)?.prob || 0
  const slot3p3s = dp.hitSlotDist.find((s) => s.p === 3 && s.s === 3)?.prob || 0

  // 50,000 real independent draws from pool4
  const rng = createFastRng(20264522)
  const trials = 50000
  let mc3p2s = 0
  let mc3p3s = 0
  for (let t = 0; t < trials; t += 1) {
    const targetCount = rollAffixCount('rare', rng, 6)
    const occupied = new Set([mMinionDmg.groupId])
    let p = 1
    let s = 0
    let hitSpell = false
    let hitMinion = false
    while (p + s < targetCount) {
      const cand = pool4.filter((e) => {
        if (occupied.has(e.modifier.groupId)) return false
        return e.modifier.affixType === 'prefix' ? p < 3 : s < 3
      })
      if (!cand.length) break
      const fam = pickWeighted(bucketModifierFamilies(cand), rng)
      const picked = fam ? pickWeighted(fam.entries, rng) : null
      if (!picked) break
      occupied.add(picked.modifier.groupId)
      if (picked.modifier.affixType === 'prefix') p += 1
      else s += 1
      if (picked.modifier.goalId === mAllSpell.goalId) hitSpell = true
      if (picked.modifier.goalId === mAllMinion.goalId) hitMinion = true
    }
    if (hitSpell && hitMinion) {
      if (p === 3 && s === 2) mc3p2s += 1
      else if (p === 3 && s === 3) mc3p3s += 1
    }
  }

  const mc3p2sRate = mc3p2s / trials
  const mc3p3sRate = mc3p3s / trials
  assert.ok(slot3p2s < 0.0005, `4孔 {3P+2S} 直出率绝不可再虚报 31.75%，应 < 0.05%，实得 ${(slot3p2s * 100).toFixed(5)}%`)
  assert.ok(mc3p2sRate < 0.0005, `50k 真实抽样 {3P+2S} 应 < 0.05%，实得 ${(mc3p2sRate * 100).toFixed(5)}%`)
  assert.ok(
    Math.abs(slot3p3s - mc3p3sRate) < 0.004,
    `4孔 {3P+3S} DP (${(slot3p3s * 100).toFixed(3)}%) 必须与 50k 真实抽样 (${(mc3p3sRate * 100).toFixed(3)}%) 吻合`
  )
})

test('P0-3 (Item 452): Dragon Branch（iLvl 78 召集法杖）端到端寻优 + 1500 次真值 MC（0 死循环、0 非法、弃 2D 锁、弃 4 孔直出）', async () => {
  const wand = dataset.bases.find((b) => b.name.includes('召集法杖'))
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === wand.modifierProfileId)
  const mMinionDmg = mods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '召唤生物的伤害提高 #%')
  const mAllSpell = mods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.tiers.some((t) => t.text.includes('所有法术') && t.text.includes('+1')))
  const mAllMinion = mods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.tiers.some((t) => t.text.includes('所有召唤生物') && t.text.includes('+1')))
  const mMinionSpd = mods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey.includes('召唤生物') && m.effectKey.includes('攻击') && m.effectKey.includes('施法'))
  const mTrigger = dataset.modifiers.find((m) => m.affixType === 'suffix' && m.craftedOptions?.some((o) => o.text.includes('触发') && o.text.includes('法术')))

  const t2Dmg = mMinionDmg.tiers.find((t) => t.tier === 2)
  const t2Spd = mMinionSpd.tiers.find((t) => t.tier === 2)
  const targets = [
    buildExplicitTargetEntry(dataset, wand, 78, { modifier: mMinionDmg, minTierId: t2Dmg.id }),
    buildExplicitTargetEntry(dataset, wand, 78, { modifier: mAllSpell, minTierId: mAllSpell.tiers[0].id }),
    buildExplicitTargetEntry(dataset, wand, 78, { modifier: mAllMinion, minTierId: mAllMinion.tiers[0].id }),
    buildExplicitTargetEntry(dataset, wand, 78, { modifier: mMinionSpd, minTierId: t2Spd.id }),
    buildExplicitTargetEntry(dataset, wand, 78, { modifier: mTrigger, minTierId: mTrigger.craftedOptions[0].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, wand, 78, t, intlPrices))

  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: wand.id,
    itemLevel: 78,
    variantMode: 'auto',
    explicitTargets: targets
  }, dataset, intlPrices, { includePolicy: true, seed: 2026452 })

  assert.equal(res.valid, true)
  assert.ok(res.plans.length >= 1)
  const top = res.plans[0]
  assert.ok(top.policy, 'Top-1 必须带可执行 policy')
  assert.equal(validatePolicyLegality(top.policy, dataset, wand, 78, top.startingVariant).legal, true)

  // Must NOT use bogus 2D partial lock on 3 prefixes, and must choose 3-socket resonator + full lock + Harvest Caster
  assert.ok(!/2 个前缀不能改变/.test(top.name), `满 3 前缀绝不可再误选 2D 部分锁: ${top.name}`)
  assert.ok(/前缀无法被变更/.test(top.name), `满 3 前缀必须选用全量锁前缀: ${top.name}`)
  assert.ok(/巨能混乱共振器/.test(top.name), `在 4 孔共振器 487.5c 国际服实价下应选 3 孔巨能混乱共振器: ${top.name}`)

  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset,
    base: wand,
    itemLevel: 78,
    variant: top.startingVariant,
    targetSpecs: specs,
    priceMap: intlPrices,
    baseCostChaos: top.baseCostChaos || 0,
    trials: 1500,
    seed: 20264523
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `Dragon Branch MC 必须 0 非法: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1, 'Dragon Branch MC 必须 100% 完赛零死循环')

  const relErr = Math.abs(top.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(
    Math.abs(top.expectedChaos - mc.meanChaos) <= Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.08),
    `Dragon Branch 解析 (${(top.expectedChaos / 228.9).toFixed(2)}D) 与 1500 次 MC (${(mc.meanChaos / 228.9).toFixed(2)}±${(1.96 * mc.stdErrChaos / 228.9).toFixed(2)}D, 误差 ${(relErr * 100).toFixed(2)}%) 必须吻合`
  )
  console.log(`[Dragon Branch · Item 452] 解析=${(top.expectedChaos / 228.9).toFixed(2)}D vs 1500次MC=${(mc.meanChaos / 228.9).toFixed(2)}±${(1.96 * mc.stdErrChaos / 228.9).toFixed(2)}D (误差=${(relErr * 100).toFixed(2)}%) | ${top.name}`)
})

test('P0-4 (Item 453): 野兽元工艺与工艺台单工艺上限互斥（无多大师绝不可并存）', () => {
  const body = dataset.bases.find((b) => b.name.includes('圣洁锁甲'))
  const sMods = dataset.modifiers.filter((m) => m.modifierProfileId === body.modifierProfileId && m.source === 'natural' && m.affixType === 'suffix')
  const distinctSuf = []
  const seenG = new Set()
  for (const m of sMods) {
    if (!seenG.has(m.groupId) && m.tiers.length > 0) {
      seenG.add(m.groupId)
      distinctSuf.push(m)
      if (distinctSuf.length === 3) break
    }
  }
  assert.equal(distinctSuf.length, 3)

  let session = createManualSession(dataset, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 453 })
  session.state.rarity = 'rare'
  session.state.prefixes = []
  session.state.suffixes = distinctSuf.map((m) => ({
    goalId: m.goalId,
    modifierId: m.id,
    tierId: m.tiers[0].id,
    groupId: m.groupId,
    affixType: 'suffix',
    source: 'natural',
    name: m.name,
    tierName: 'T1',
    text: m.tiers[0].text,
    rolledText: m.tiers[0].text,
    valueRanges: m.tiers[0].values,
    rolledValues: m.tiers[0].values.map((v) => v.min),
    displayTags: [],
    weight: 100,
    fractured: false,
    metaCraft: false
  }))

  // 1. Add a normal bench prefix explicit craft (blocking craft) -> now 1 crafted affix without multimod
  const benchList = listManualBenchCrafts(dataset, session)
  const prefixBench = benchList.items.find((c) => c.canApply && c.affixType === 'prefix' && !c.id.startsWith('bench:lock-') && !c.id.startsWith('bench:multimod') && !c.id.startsWith('bench:cannot-roll') && !c.id.startsWith('bench:remove-'))
  assert.ok(prefixBench, '应找到可用的前缀显式工艺台词缀')
  session = executeManualBenchCraft(dataset, session, prefixBench.id).session
  assert.equal(session.state.prefixes.filter((a) => a.source === 'crafted').length, 1, '应已添加 1 条工艺台前缀')

  // 2. Wild Bristle Matron (add-random-meta) MUST be blocked while a bench craft exists!
  const beastBefore = listManualBeastcrafts(dataset, session)
  const metaRecipe = beastBefore.items.find((r) => r.id === 'add-random-meta')
  assert.equal(metaRecipe.canApply, false, '已有工艺词缀且无多大师时，荒野鬃毛母兽必须被严格拦截')
  assert.match(metaRecipe.unavailableReason, /工艺词缀|不可并存|重铸石/)
  assert.throws(() => executeManualBeastcraft(dataset, session, 'add-random-meta'))

  // 3. After removing crafted affix (1 Scouring), Wild Bristle Matron is allowed again
  session = executeManualBenchCraft(dataset, session, 'bench:remove-crafted').session
  const beastAfter = listManualBeastcrafts(dataset, session)
  assert.equal(beastAfter.items.find((r) => r.id === 'add-random-meta').canApply, true, '移除工艺词缀后荒野鬃毛母兽应恢复可用')
})

test('P0-5 (Item 453): 圣洁锁甲（Sacred Chainmail）1500 次 MC 验证古灵无效石保词重冲 + 非古灵 Option 7 剥离级联回退精确对齐', async () => {
  // 5A: Sacred Chainmail (Eldritch Armour from screenshot)
  const body = dataset.bases.find((b) => b.name.includes('圣洁锁甲'))
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === body.modifierProfileId)
  const mFlatArEs = mods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey.includes('护甲') && m.effectKey.includes('最大能量护盾') && !m.effectKey.includes('%'))
  const mVeilBlock = mods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && m.effectKey.includes('攻击伤害格挡'))
  const mLife = mods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
  const mChaos = mods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 混沌抗性')
  const mCold = mods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 冰霜抗性')
  const mPdr = mods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey.includes('额外物理伤害减免'))

  const targets = [
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mFlatArEs, minTierId: mFlatArEs.tiers[0].id }),
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mVeilBlock, minTierId: mVeilBlock.tiers[0].id }),
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mLife, minTierId: mLife.tiers[1].id }),
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mChaos, minTierId: mChaos.tiers[0].id }),
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mCold, minTierId: mCold.tiers[0].id }),
    buildExplicitTargetEntry(dataset, body, 86, { modifier: mPdr, minTierId: (mPdr.tiers.find((t) => t.tier === 4) || mPdr.tiers[3]).id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, body, 86, t, intlPrices))

  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: body.id,
    itemLevel: 86,
    variantMode: 'auto',
    explicitTargets: targets
  }, dataset, intlPrices, { includePolicy: true, seed: 2026453 })

  assert.equal(res.valid, true)
  const top = res.plans[0]
  assert.ok(top.policy)
  assert.equal(validatePolicyLegality(top.policy, dataset, body, 86, top.startingVariant).legal, true)

  // Step 2b must use Eldritch Annul (NEVER misleading plain annul text on Eldritch armour!)
  const stageB = top.stages.find((st) => st.title.includes('步骤 B'))
  assert.ok(stageB, '圣洁锁甲最优路线应含第二侧步骤 B')
  assert.match(stageB.failureFallback, /古灵无效石/, `古灵防具步骤 B 回退文案必须明确标明古灵无效石（绝不可误写成普通剥离石）: ${stageB.failureFallback}`)
  const stageA = top.stages.find((st) => st.title.includes('步骤 A'))
  assert.ok(stageA && /消耗锁工艺后/.test(stageA.methodLabel), `步骤 A 标签必须写明重铸消耗锁工艺后再阻塞揭露: ${stageA?.methodLabel}`)

  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset,
    base: body,
    itemLevel: 86,
    variant: top.startingVariant,
    targetSpecs: specs,
    priceMap: intlPrices,
    baseCostChaos: top.baseCostChaos || 0,
    trials: 1500,
    seed: 20264531
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0, `圣洁锁甲 MC 必须 0 非法（含严格单工艺上限检查）: ${JSON.stringify(mc.sampleErrors)}`)
  assert.equal(mc.successRate, 1)

  const relErr = Math.abs(top.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(
    Math.abs(top.expectedChaos - mc.meanChaos) <= Math.max(3.5 * mc.stdErrChaos, mc.meanChaos * 0.08),
    `圣洁锁甲解析 (${(top.expectedChaos / 228.9).toFixed(2)}D) 与 1500 次 MC (${(mc.meanChaos / 228.9).toFixed(2)}±${(1.96 * mc.stdErrChaos / 228.9).toFixed(2)}D, 误差 ${(relErr * 100).toFixed(2)}%) 必须吻合`
  )
  console.log(`[Sacred Chainmail · Item 453] 解析=${(top.expectedChaos / 228.9).toFixed(2)}D vs 1500次MC=${(mc.meanChaos / 228.9).toFixed(2)}±${(1.96 * mc.stdErrChaos / 228.9).toFixed(2)}D (误差=${(relErr * 100).toFixed(2)}%)`)

  // 5B: Non-Eldritch item (Shield) — verify regular Annulment cascade & zero Eldritch leaks
  const shield = dataset.bases.find((b) => b.name.includes('巨人魔盾'))
  const shMods = dataset.modifiers.filter((m) => m.modifierProfileId === shield.modifierProfileId)
  const shFlatEs = shMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '+# 最大能量护盾')
  const shLife = shMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.effectKey === '+# 最大生命')
  const shVeil = shMods.find((m) => m.source === 'veiled' && m.affixType === 'prefix' && m.tiers.length > 0)
  const shChaos = shMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 混沌抗性')
  const shFire = shMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 火焰抗性')
  const shCold = shMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.effectKey === '+#% 冰霜抗性')
  const shTargets = [
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shFlatEs, minTierId: shFlatEs.tiers[0].id, isFracturedOnSource: true }),
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shVeil, minTierId: shVeil.tiers[0].id }),
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shLife, minTierId: (shLife.tiers.find((t) => t.tier === 4) || shLife.tiers[3]).id }),
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shChaos, minTierId: (shChaos.tiers.find((t) => t.tier === 3) || shChaos.tiers[2]).id }),
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shFire, minTierId: (shFire.tiers.find((t) => t.tier === 3) || shFire.tiers[2]).id }),
    buildExplicitTargetEntry(dataset, shield, 86, { modifier: shCold, minTierId: (shCold.tiers.find((t) => t.tier === 3) || shCold.tiers[2]).id })
  ]
  const shVariant = { kind: 'fractured', influences: [], fracturedTierId: shFlatEs.tiers[0].id, implicits: [] }
  const shSpecs = shTargets.map((t) => resolveExplicitTargetSpec(dataset, shield, 86, t, intlPrices))
  const shRes = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: shield.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: shVariant,
    explicitTargets: shTargets
  }, dataset, intlPrices, { includePolicy: true, seed: 20264532 })
  assert.equal(shRes.valid, true)
  const shTop = shRes.plans[0]
  assert.ok(shTop.policy)
  assert.equal(validatePolicyLegality(shTop.policy, dataset, shield, 86, shVariant).legal, true)
  for (const p of shRes.plans) {
    for (const st of p.stages) {
      assert.ok(!/古灵无效石/.test(st.failureFallback || ''), `非古灵盾牌绝不可出现古灵无效石: ${st.failureFallback}`)
    }
  }
  const shMc = simulatePolicyMonteCarlo(shTop.policy, {
    dataset,
    base: shield,
    itemLevel: 86,
    variant: shVariant,
    targetSpecs: shSpecs,
    priceMap: intlPrices,
    trials: 250,
    seed: 20264533
  })
  assert.equal(shMc.valid, true)
  assert.equal(shMc.illegalCount, 0, `非古灵盾牌 MC 必须 0 非法: ${JSON.stringify(shMc.sampleErrors)}`)
  assert.equal(shMc.successRate, 1)
  assert.ok(
    Math.abs(shTop.expectedChaos - shMc.meanChaos) <= Math.max(3.5 * shMc.stdErrChaos, shMc.meanChaos * 0.14),
    `非古灵盾牌解析 (${shTop.expectedChaos.toFixed(1)}c) 与 MC (${shMc.meanChaos.toFixed(1)}±${(1.96 * shMc.stdErrChaos).toFixed(1)}c) 必须一致`
  )
  console.log(`[Non-Eldritch Shield · Item 453] 解析=${(shTop.expectedChaos / 228.9).toFixed(2)}D vs 250次MC=${(shMc.meanChaos / 228.9).toFixed(2)}±${(1.96 * shMc.stdErrChaos / 228.9).toFixed(2)}D`)
})
