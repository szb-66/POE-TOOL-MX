import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { createSeededRng } from '../electron/modules/crafting/manual/sessionState.js'
import { buildExplicitTargetEntry } from '../electron/modules/crafting/planner/targetParser.js'
import {
  normalizeGoalSpec,
  projectGoalSpecForVariant,
  evaluateGoalSpec,
  EXACT_DP_SINGLE_SIDE_LIMIT
} from '../electron/modules/crafting/planner/goalSpec.js'
import {
  entrySatisfiesTargetSpec,
  exactVeiledThreeChoiceProbability,
  findOptimalBenchBlockForUnveil,
  rankTopFossilCombos,
  resolveExplicitTargetSpec
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  computeExactMagicAltAug,
  computeExactRareRollDistribution,
  computeExactSameSidePoolAltRegal,
  rareAffixCountDistribution,
  solveEldritchSecondSideMDP
} from '../electron/modules/crafting/planner/exactRollMath.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildPriceMap() {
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

const prices = buildPriceMap()

function findBaseByProfile(itemClass, profileRegex) {
  return dataset.bases.find(
    (b) => b.itemClass === itemClass && (!profileRegex || profileRegex.test(b.modifierProfileId))
  )
}

function findMod(base, pred) {
  const m = dataset.modifiers.find((x) => x.modifierProfileId === base.modifierProfileId && pred(x))
  assert.ok(m, `在底材 ${base.name}(${base.modifierProfileId}) 上找不到目标词缀`)
  return m
}

function makeTargetEntry(base, itemLevel, mod, { tierIdx = 0, poolId = null, pinned = true, index = 0 } = {}) {
  const tier = mod.tiers[Math.min(tierIdx, mod.tiers.length - 1)]
  const entry = buildExplicitTargetEntry(dataset, base, itemLevel, {
    index,
    modifier: mod,
    modifierId: mod.id,
    goalId: mod.goalId,
    minTierId: tier.id,
    rolledText: tier.text,
    source: mod.source,
    enabled: true
  })
  assert.ok(entry, `buildExplicitTargetEntry 失败: ${mod.name}`)
  if (poolId != null) entry.poolId = poolId
  entry.pinned = pinned
  return entry
}

function buildResolvedSpecs(base, itemLevel, entries) {
  return entries.map((t) => ({
    ...resolveExplicitTargetSpec(dataset, base, itemLevel, t, prices),
    poolId: t.poolId ?? null,
    pinned: t.pinned !== undefined ? Boolean(t.pinned) : true
  }))
}

function sampleRareWithoutReplacement(base, itemLevel, variant, goalSpec, trials = 50000, seed = 20261224) {
  const rng = createSeededRng(seed)
  const emptyState = { rarity: 'rare', prefixes: [], suffixes: [], influences: variant.influences ?? [], meta: {} }
  const pool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, {
    sources: ['natural', ...(variant.influences ?? [])]
  })
  const maxP = base.maxAffixes.prefix
  const maxS = base.maxAffixes.suffix
  const countDist = rareAffixCountDistribution(maxP + maxS)
  // Pre-group pool entries by groupId for fast independent without-replacement sampling
  const groups = []
  const byG = new Map()
  for (const e of pool) {
    const w = Math.max(0, Number(e.weight) || 0)
    if (!(w > 0)) continue
    const key = `${e.modifier.affixType}:${e.modifier.groupId}`
    let g = byG.get(key)
    if (!g) {
      g = { groupId: e.modifier.groupId, side: e.modifier.affixType, totalW: 0, entries: [] }
      byG.set(key, g)
      groups.push(g)
    }
    g.totalW += w
    g.entries.push(e)
  }
  let hits = 0
  for (let i = 0; i < trials; i += 1) {
    let rc = rng()
    let targetCount = countDist[countDist.length - 1].count
    for (const c of countDist) {
      rc -= c.prob
      if (rc <= 0) { targetCount = c.count; break }
    }
    const prefixes = []
    const suffixes = []
    const usedG = new Set()
    for (let d = 0; d < targetCount; d += 1) {
      const canP = prefixes.length < maxP
      const canS = suffixes.length < maxS
      if (!canP && !canS) break
      let totW = 0
      for (const g of groups) {
        if (usedG.has(g.groupId)) continue
        if (g.side === 'prefix' && !canP) continue
        if (g.side === 'suffix' && !canS) continue
        totW += g.totalW
      }
      if (!(totW > 0)) break
      let r = rng() * totW
      let pickedG = null
      for (const g of groups) {
        if (usedG.has(g.groupId)) continue
        if (g.side === 'prefix' && !canP) continue
        if (g.side === 'suffix' && !canS) continue
        r -= g.totalW
        if (r <= 0) { pickedG = g; break }
      }
      if (!pickedG) break
      usedG.add(pickedG.groupId)
      let rt = rng() * pickedG.totalW
      let pickedE = pickedG.entries[pickedG.entries.length - 1]
      for (const e of pickedG.entries) {
        rt -= e.weight
        if (rt <= 0) { pickedE = e; break }
      }
      const aff = {
        groupId: pickedG.groupId,
        affixType: pickedG.side,
        _modifier: pickedE.modifier,
        _tier: pickedE.tier
      }
      if (pickedG.side === 'prefix') prefixes.push(aff)
      else suffixes.push(aff)
    }
    const state = { rarity: 'rare', prefixes, suffixes, influences: variant.influences ?? [], meta: {} }
    const ev = evaluateGoalSpec(state, goalSpec, dataset, { allowOpportunisticBench: false })
    if (ev.matched) hits += 1
  }
  return hits / trials
}

test('normalizeGoalSpec & projectGoalSpecForVariant: 协议归一化、容量/冲突/同组词缀校验与势力投影', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const ring = findBaseByProfile('Ring', /Rings/)
  const jewel = findBaseByProfile('Jewel', /Jewel/)

  // 1. 历史无 targetPools 请求完全向后兼容
  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const armourPctMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const legacyEntries = [
    makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
    makeTargetEntry(strBody, 86, armourPctMod, { tierIdx: 0, pinned: true, index: 1 })
  ]
  for (const e of legacyEntries) { delete e.poolId; delete e.pinned }
  const legacyRes = normalizeGoalSpec({ baseId: strBody.id, itemLevel: 86, explicitTargets: legacyEntries }, dataset, prices)
  assert.equal(legacyRes.valid, true)
  assert.equal(legacyRes.goalSpec.isPoolMode, false)
  assert.equal(legacyRes.goalSpec.requiredSpecs.length, 2)
  assert.equal(legacyRes.goalSpec.pools.filter((p) => p.optionalMinCount > 0).length, 0)
  assert.deepEqual(legacyRes.goalSpec.sideRequiredSlots, { prefix: 2, suffix: 0 })

  // 2. 珠宝 2/2 容量校验：前缀 targetCount=3 必须被拒
  const jPrefixMods = dataset.modifiers.filter(
    (m) => m.modifierProfileId === jewel.modifierProfileId && m.affixType === 'prefix' && m.source === 'natural'
  )
  const uniqJPrefix = []
  const seenJ = new Set()
  for (const m of jPrefixMods) {
    if (!seenJ.has(m.groupId)) {
      seenJ.add(m.groupId)
      uniqJPrefix.push(m)
      if (uniqJPrefix.length === 4) break
    }
  }
  const overJewelRes = normalizeGoalSpec(
    {
      baseId: jewel.id,
      itemLevel: 86,
      explicitTargets: uniqJPrefix.map((m, i) => makeTargetEntry(jewel, 86, m, { poolId: 'pool-jp', pinned: false, index: i })),
      targetPools: [{ id: 'pool-jp', side: 'prefix', label: '珠宝前缀池', targetCount: 3 }]
    },
    dataset,
    prices
  )
  assert.equal(overJewelRes.valid, false, '珠宝单侧最多 2 条词缀，targetCount=3 必须报错')

  // 3. 单侧候选上限 <= 12 校验
  const ringSuffixes = []
  const seenRS = new Set()
  for (const m of dataset.modifiers) {
    if (m.modifierProfileId === ring.modifierProfileId && m.affixType === 'suffix' && m.source === 'natural' && !m.influences?.length) {
      if (!seenRS.has(m.groupId)) {
        seenRS.add(m.groupId)
        ringSuffixes.push(m)
      }
    }
  }
  assert.ok(ringSuffixes.length >= 13, '戒指后缀自然词应至少 13 个不同 groupId')
  const over12Res = normalizeGoalSpec(
    {
      baseId: ring.id,
      itemLevel: 86,
      explicitTargets: ringSuffixes.slice(0, 13).map((m, i) => makeTargetEntry(ring, 86, m, { poolId: 'pool-rs', pinned: false, index: i })),
      targetPools: [{ id: 'pool-rs', side: 'suffix', label: '过多候选', targetCount: 1 }]
    },
    dataset,
    prices
  )
  assert.equal(over12Res.valid, false, '单侧启用候选 > 12 必须报错')

  // 4. 必选集内部 groupId 冲突必须拒绝
  const dupReqRes = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel: 86,
      explicitTargets: [
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 1, pinned: true, index: 1 })
      ]
    },
    dataset,
    prices
  )
  assert.equal(dupReqRes.valid, false, '必选集内部同 groupId 冲突必须拒绝')

  // 5. 同池未钉词允许共享 groupId，但按唯一 groupId 计数 >= optionalMinCount
  const sameGroupPoolFail = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel: 86,
      explicitTargets: [
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 0, poolId: 'p1', pinned: false, index: 0 }),
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 1, poolId: 'p1', pinned: false, index: 1 })
      ],
      targetPools: [{ id: 'p1', side: 'prefix', label: '同组测试', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(sameGroupPoolFail.valid, false, '同池 2 条同 groupId 词缀无法选 2，必须拒绝')

  const sameGroupPoolOk = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel: 86,
      explicitTargets: [
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 0, poolId: 'p1', pinned: false, index: 0 }),
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 1, poolId: 'p1', pinned: false, index: 1 }),
        makeTargetEntry(strBody, 86, armourPctMod, { tierIdx: 0, poolId: 'p1', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 'p1', side: 'prefix', label: '同组合并池', targetCount: 1 }]
    },
    dataset,
    prices
  )
  assert.equal(sameGroupPoolOk.valid, true, '同池共享 groupId 且唯一 groupId >= optionalMinCount 应合法')

  // 6. 仅必选集施加硬势力约束；可选池含势力词时，普通白底投影自动剔除势力词并判定可行性
  const hunterMod = dataset.modifiers.find((m) => {
    if (m.modifierProfileId !== strBody.modifierProfileId || m.affixType !== 'suffix') return false
    if (!(m.influences?.includes('hunter')) || !m.tiers.some((t) => t.requiredLevel <= 86 && t.weight > 0)) return false
    const entry = makeTargetEntry(strBody, 86, m, { tierIdx: 0, pinned: true })
    const spec = resolveExplicitTargetSpec(dataset, strBody, 86, entry, prices)
    return spec.influences?.includes('hunter')
  })
  assert.ok(hunterMod, '护甲胸甲应存在真正专属猎人势力的后缀词缀')
  const fireRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')

  const infPoolRes = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel: 86,
      explicitTargets: [
        makeTargetEntry(strBody, 86, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
        makeTargetEntry(strBody, 86, fireRes, { tierIdx: 0, poolId: 's-pool', pinned: false, index: 1 }),
        makeTargetEntry(strBody, 86, coldRes, { tierIdx: 0, poolId: 's-pool', pinned: false, index: 2 }),
        makeTargetEntry(strBody, 86, hunterMod, { tierIdx: 0, poolId: 's-pool', pinned: false, index: 3 })
      ],
      targetPools: [{ id: 's-pool', side: 'suffix', label: '后缀含猎人池', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(infPoolRes.valid, true)
  assert.equal(infPoolRes.goalSpec.requiredInfluences.length, 0, '仅可选池含势力词时不应产生硬势力约束')
  assert.ok(infPoolRes.goalSpec.optionalInfluences.includes('hunter'), '应记录可选池相关势力 hunter')

  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const hunterVariant = { kind: 'influenced', influences: ['hunter'], fracturedTierId: null, implicits: [] }

  const projNormal = projectGoalSpecForVariant(infPoolRes.goalSpec, normalVariant, dataset)
  assert.equal(projNormal.feasible, true, '白底剔除猎人池词后仍有火抗+冰抗 2 个唯一 groupId，应可行')
  assert.equal(projNormal.goalSpec.pools[0].specs.length, 2, '白底投影应剔除猎人势力词')
  assert.equal(projNormal.droppedPoolSpecs.length, 1)

  const projHunter = projectGoalSpecForVariant(infPoolRes.goalSpec, hunterVariant, dataset)
  assert.equal(projHunter.feasible, true)
  assert.equal(projHunter.goalSpec.pools[0].specs.length, 3, '猎人底材投影应完整保留全部 3 条池词')

  // 若 targetCount=3，白底仅剩 2 条词则投影不可行，猎人底仍可行
  const infPoolNeed3 = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel: 86,
      explicitTargets: [
        makeTargetEntry(strBody, 86, fireRes, { tierIdx: 0, poolId: 's-pool3', pinned: false, index: 0 }),
        makeTargetEntry(strBody, 86, coldRes, { tierIdx: 0, poolId: 's-pool3', pinned: false, index: 1 }),
        makeTargetEntry(strBody, 86, hunterMod, { tierIdx: 0, poolId: 's-pool3', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 's-pool3', side: 'suffix', label: '后缀3选3', targetCount: 3 }]
    },
    dataset,
    prices
  )
  assert.equal(projectGoalSpecForVariant(infPoolNeed3.goalSpec, normalVariant, dataset).feasible, false)
  assert.equal(projectGoalSpecForVariant(infPoolNeed3.goalSpec, hunterVariant, dataset).feasible, true)
})

test('computeExactRareRollDistribution: N=8 无 32 位溢出精确 DP & N=10 异质权重 Wallenius 压缩 vs 50,000 次独立抽样误差 < 1%', () => {
  const ring = findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  // 挑出 10 条不同 groupId 的自然戒指后缀（覆盖高/中/低异质权重，如抗性 1000、攻速 500、全属性 400、混沌抗 250 等）
  const candMods = []
  const seenG = new Set()
  for (const m of dataset.modifiers) {
    if (
      m.modifierProfileId === ring.modifierProfileId
      && m.affixType === 'suffix'
      && m.source === 'natural'
      && !(m.influences?.length)
      && m.tiers.some((t) => t.requiredLevel <= itemLevel && t.weight > 0)
    ) {
      if (!seenG.has(m.groupId)) {
        seenG.add(m.groupId)
        candMods.push(m)
      }
    }
  }
  assert.ok(candMods.length >= 10, '戒指后缀应至少有 10 个不同 groupId')

  // Case A: N = 8 选 2（单侧精确稀疏 DP，EXACT_DP_SINGLE_SIDE_LIMIT = 8，无 32 位位运算溢出！）
  const mods8 = candMods.slice(0, 8)
  const norm8 = normalizeGoalSpec(
    {
      baseId: ring.id,
      itemLevel,
      explicitTargets: mods8.map((m, i) => makeTargetEntry(ring, itemLevel, m, { tierIdx: Math.min(2, m.tiers.length - 1), poolId: 'p8', pinned: false, index: i })),
      targetPools: [{ id: 'p8', side: 'suffix', label: '8选2', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(norm8.valid, true)
  assert.equal(EXACT_DP_SINGLE_SIDE_LIMIT, 8)
  const ringMainPool = eligibleModifierTiers(
    dataset, ring, itemLevel, normalVariant,
    { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} },
    { sources: ['natural'] }
  )
  const dist8 = computeExactRareRollDistribution({
    dataset,
    base: ring,
    itemLevel,
    variant: normalVariant,
    goalSpec: norm8.goalSpec,
    mainPool: ringMainPool
  })
  assert.equal(dist8.usedWalleniusBuckets, false, 'N=8 必须走 100% 精确稀疏 DP，不得溢出也不得降级')
  assert.ok(Number.isFinite(dist8.pHitTotal) && dist8.pHitTotal > 0.001 && dist8.pHitTotal < 0.99, `dist8.pHitTotal=${dist8.pHitTotal}`)
  const mc8 = sampleRareWithoutReplacement(ring, itemLevel, normalVariant, norm8.goalSpec, 50000, 10008)
  const err8 = Math.abs(dist8.pHitTotal - mc8)
  console.log(`[Math N=8 精确DP] analytic=${(dist8.pHitTotal * 100).toFixed(4)}% vs mc50k=${(mc8 * 100).toFixed(4)}% (absErr=${(err8 * 100).toFixed(4)}%)`)
  assert.ok(err8 < 0.01, `N=8 精确 DP (${dist8.pHitTotal.toFixed(5)}) vs 50k 独立抽样 (${mc8.toFixed(5)}) 绝对误差 ${err8.toFixed(5)} 应 < 1%`)

  // Case B: N = 10 异质权重选 2（启用 2~3 桶 Wallenius 大小偏置精确压缩）
  // 刻意混合高权重（1000）、中权重（400~800）与低权重（250）词缀测试异质抗压
  const sortedByW = [...candMods].sort((a, b) => (b.tiers[0]?.weight || 0) - (a.tiers[0]?.weight || 0))
  const hetero10 = [
    ...sortedByW.slice(0, 4),
    ...sortedByW.slice(Math.floor(sortedByW.length / 2) - 1, Math.floor(sortedByW.length / 2) + 2),
    ...sortedByW.slice(-3)
  ]
  const norm10 = normalizeGoalSpec(
    {
      baseId: ring.id,
      itemLevel,
      explicitTargets: hetero10.map((m, i) => makeTargetEntry(ring, itemLevel, m, { tierIdx: Math.min(2, m.tiers.length - 1), poolId: 'p10', pinned: false, index: i })),
      targetPools: [{ id: 'p10', side: 'suffix', label: '10选2异质', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(norm10.valid, true)
  const dist10 = computeExactRareRollDistribution({
    dataset,
    base: ring,
    itemLevel,
    variant: normalVariant,
    goalSpec: norm10.goalSpec,
    mainPool: ringMainPool
  })
  assert.equal(dist10.usedWalleniusBuckets, true, 'N=10 必须启用 2~3 桶 Wallenius 精确压缩')
  assert.ok(Number.isFinite(dist10.pHitTotal) && dist10.pHitTotal > 0.001 && dist10.pHitTotal < 0.99, `dist10.pHitTotal=${dist10.pHitTotal}`)
  const mc10 = sampleRareWithoutReplacement(ring, itemLevel, normalVariant, norm10.goalSpec, 50000, 10010)
  const err10 = Math.abs(dist10.pHitTotal - mc10)
  console.log(`[Math N=10 Wallenius] analytic=${(dist10.pHitTotal * 100).toFixed(4)}% vs mc50k=${(mc10 * 100).toFixed(4)}% (absErr=${(err10 * 100).toFixed(4)}%)`)
  assert.ok(err10 < 0.01, `N=10 异质 Wallenius (${dist10.pHitTotal.toFixed(5)}) vs 50k 独立抽样 (${mc10.toFixed(5)}) 绝对误差 ${err10.toFixed(5)} 应 < 1%`)
})

test('同池同 groupId 合并联合 hitW 防重复计数 + 动态 OR 显著优于固定组合枚举 + 动态工艺补缺', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')
  const pctArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const hybridArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercentAndStunRecovery' && m.source === 'natural')
  const hybridLife = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefencesAndLife' && m.source === 'natural')

  // 1. 同池放 2 条同 groupId (IncreasedLife T1 与 T2) + 1 条 DefencesPercent，选 2：
  //    两个 IncreasedLife 合并为一个槽位（联合 hitW = T1..T2），绝不能把同一条生命词计 2 分！
  const sameGRes = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'sameg', pinned: false, index: 0 }),
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 2, poolId: 'sameg', pinned: false, index: 1 }),
        makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: 1, poolId: 'sameg', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 'sameg', side: 'prefix', label: '同组合并', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(sameGRes.valid, true)
  const onlyT1LifeState = {
    rarity: 'rare',
    prefixes: [{ groupId: lifeMod.groupId, affixType: 'prefix', _modifier: lifeMod, _tier: lifeMod.tiers[0] }],
    suffixes: []
  }
  assert.equal(
    evaluateGoalSpec(onlyT1LifeState, sameGRes.goalSpec, dataset, { allowOpportunisticBench: false }).matched,
    false,
    '单条 T1 生命绝不可同时满足同池两条同 groupId 词缀并凑够 2 分'
  )

  const bodyMainPool = eligibleModifierTiers(
    dataset, strBody, itemLevel, normalVariant,
    { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} },
    { sources: ['natural'] }
  )
  const distMerged = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    goalSpec: sameGRes.goalSpec,
    mainPool: bodyMainPool
  })
  // 与显式去重后的 [T3+ 生命, T2+ 护甲%] 完全等价（因为 T1 生命 ⊂ T3+ 生命）
  const dedupRes = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 2, poolId: 'dedup', pinned: false, index: 0 }),
        makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: 1, poolId: 'dedup', pinned: false, index: 1 })
      ],
      targetPools: [{ id: 'dedup', side: 'prefix', label: '去重对照', targetCount: 2 }]
    },
    dataset,
    prices
  )
  const distDedup = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    goalSpec: dedupRes.goalSpec,
    mainPool: bodyMainPool
  })
  assert.ok(
    Math.abs(distMerged.pHitTotal - distDedup.pHitTotal) < 1e-9,
    `同组槽位联合 hitW (${distMerged.pHitTotal}) 应与等价并集 (${distDedup.pHitTotal}) 严格一致`
  )

  // 2. 动态 OR (1必选生命 + 4选2护甲池) vs 固定单组合 (生命 + %护甲 + 点护甲)
  const pool4c2 = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 1, pinned: true, index: 0 }),
        makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: 1, poolId: 'arm', pinned: false, index: 1 }),
        makeTargetEntry(strBody, itemLevel, flatArmour, { tierIdx: 1, poolId: 'arm', pinned: false, index: 2 }),
        makeTargetEntry(strBody, itemLevel, hybridArmour, { tierIdx: 1, poolId: 'arm', pinned: false, index: 3 }),
        makeTargetEntry(strBody, itemLevel, hybridLife, { tierIdx: 1, poolId: 'arm', pinned: false, index: 4 })
      ],
      targetPools: [{ id: 'arm', side: 'prefix', label: '防御4选2', targetCount: 2 }]
    },
    dataset,
    prices
  )
  const distOr = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    goalSpec: pool4c2.goalSpec,
    mainPool: bodyMainPool
  })
  const fixedSpecs = buildResolvedSpecs(strBody, itemLevel, [
    makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 1, pinned: true, index: 0 }),
    makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: 1, pinned: true, index: 1 }),
    makeTargetEntry(strBody, itemLevel, flatArmour, { tierIdx: 1, pinned: true, index: 2 })
  ])
  const distFixed = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    targetSpecs: fixedSpecs,
    mainPool: bodyMainPool
  })
  assert.ok(
    distOr.pHitTotal > distFixed.pHitTotal * 3.5,
    `动态 OR 4选2 命中率 (${distOr.pHitTotal.toExponential(3)}) 应显著高于固定单组合 (${distFixed.pHitTotal.toExponential(3)})`
  )

  // 3. 动态工艺补最后 1 缺口：使用工艺台可达档位构建池，开启 opportunisticBenchSpecs 后，pHitTotal 显著提升且给出 benchFinishShares
  const poolBenchable = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: Math.min(5, lifeMod.tiers.length - 1), pinned: true, index: 0 }),
        makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: Math.min(5, pctArmour.tiers.length - 1), poolId: 'arm-b', pinned: false, index: 1 }),
        makeTargetEntry(strBody, itemLevel, flatArmour, { tierIdx: Math.min(5, flatArmour.tiers.length - 1), poolId: 'arm-b', pinned: false, index: 2 }),
        makeTargetEntry(strBody, itemLevel, hybridArmour, { tierIdx: Math.min(2, hybridArmour.tiers.length - 1), poolId: 'arm-b', pinned: false, index: 3 })
      ],
      targetPools: [{ id: 'arm-b', side: 'prefix', label: '可工艺护甲池', targetCount: 2 }]
    },
    dataset,
    prices
  )
  const benchablePoolSpecs = [
    ...poolBenchable.goalSpec.requiredSpecs,
    ...poolBenchable.goalSpec.pools.flatMap((p) => p.specs)
  ].filter((s) => s.qualifyingBenchOption)
  assert.ok(benchablePoolSpecs.length >= 2, '护甲前缀池在工艺可达档位应包含至少 2 条可工艺补位词缀')
  const distNoBench = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    goalSpec: poolBenchable.goalSpec,
    mainPool: bodyMainPool
  })
  const distWithBench = computeExactRareRollDistribution({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    goalSpec: poolBenchable.goalSpec,
    opportunisticBenchSpecs: benchablePoolSpecs,
    mainPool: bodyMainPool
  })
  assert.ok(distWithBench.pHitTotal > distNoBench.pHitTotal * 1.5, '开启池内动态工艺补最后 1 缺口应显著提升命中率')
  assert.ok(distWithBench.benchFinishShares.size > 0, '应输出动态工艺补位占比 benchFinishShares')
})

test('化石弃车保帅 (rankTopFossilCombos): 屏蔽单条非协同池词后保留其余高协同池词并透传 blockedPoolSpecs', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  // 前缀：必选 %护甲 + 池 3 选 2 [点护甲(defences), 复合护甲(defences), 最大生命(life - 会被致密化石屏蔽!)]
  const pctArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercent' && m.source === 'natural')
  const flatArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'BaseLocalDefences' && m.source === 'natural')
  const hybridArmour = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'DefencesPercentAndStunRecovery' && m.source === 'natural')
  const lifeMod = findMod(strBody, (m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife' && m.source === 'natural')

  const norm = normalizeGoalSpec(
    {
      baseId: strBody.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(strBody, itemLevel, pctArmour, { tierIdx: 0, pinned: true, index: 0 }),
        makeTargetEntry(strBody, itemLevel, flatArmour, { tierIdx: 0, poolId: 'def-p', pinned: false, index: 1 }),
        makeTargetEntry(strBody, itemLevel, hybridArmour, { tierIdx: 0, poolId: 'def-p', pinned: false, index: 2 }),
        makeTargetEntry(strBody, itemLevel, lifeMod, { tierIdx: 0, poolId: 'def-p', pinned: false, index: 3 })
      ],
      targetPools: [{ id: 'def-p', side: 'prefix', label: '护甲或生命池', targetCount: 2 }]
    },
    dataset,
    prices
  )
  assert.equal(norm.valid, true)

  const allSpecs = [...norm.goalSpec.requiredSpecs, ...norm.goalSpec.pools[0].specs]
  const ranked = rankTopFossilCombos(dataset, strBody, itemLevel, normalVariant, allSpecs, prices, 12, norm.goalSpec)
  const denseCombo = ranked.find((c) => c.fossils.some((f) => f.id === 'dense'))
  assert.ok(denseCombo, '致密化石屏蔽池内「最大生命」后仍剩 2 条护甲池词满足 K=2，必须允许弃车保帅保留致密化石组合！')
  assert.ok(
    Array.isArray(denseCombo.blockedPoolSpecs) && denseCombo.blockedPoolSpecs.some((s) => s.groupId === 'IncreasedLife'),
    '致密化石组合必须透传被屏蔽的池词 blockedPoolSpecs（含 IncreasedLife）'
  )
})

test('隐匿多目标三选一停手 (exactVeiledThreeChoiceProbability) & 防误挡 (findOptimalBenchBlockForUnveil)', () => {
  const dexBody = findBaseByProfile('BodyArmour', /Body_Armours_dex$/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  const veiledSuffixes = dataset.modifiers.filter(
    (m) => m.modifierProfileId === dexBody.modifierProfileId && m.affixType === 'suffix' && m.source === 'veiled'
  )
  const uniqVeiled = []
  const seenVG = new Set()
  for (const m of veiledSuffixes) {
    if (!seenVG.has(m.groupId)) {
      seenVG.add(m.groupId)
      uniqVeiled.push(m)
      if (uniqVeiled.length === 3) break
    }
  }
  assert.ok(uniqVeiled.length >= 2, '底材应有至少 2 条不同 groupId 的后缀隐匿词缀')
  const vSpecs = buildResolvedSpecs(
    dexBody,
    itemLevel,
    uniqVeiled.map((m, i) => makeTargetEntry(dexBody, itemLevel, m, { tierIdx: 0, poolId: 'vp', pinned: false, index: i }))
  )

  const emptyVeilState = { rarity: 'rare', prefixes: [], suffixes: [], influences: [], meta: {} }
  const veiledPool = eligibleModifierTiers(dataset, dexBody, itemLevel, normalVariant, emptyVeilState, {
    sources: ['veiled'],
    affixType: 'suffix'
  })
  const pSingle = exactVeiledThreeChoiceProbability(veiledPool, vSpecs[0])
  const pPool = exactVeiledThreeChoiceProbability(veiledPool, vSpecs)
  assert.ok(pPool > pSingle, `隐匿多目标 OR 命中率 (${pPool.toFixed(4)}) 应严格大于单目标 (${pSingle.toFixed(4)})`)

  const blockOpt = findOptimalBenchBlockForUnveil(
    dataset,
    dexBody,
    itemLevel,
    normalVariant,
    emptyVeilState,
    'suffix',
    vSpecs,
    prices
  )
  const poolGroupIds = new Set(vSpecs.map((s) => s.groupId))
  if (blockOpt.blockCraft) {
    assert.ok(!poolGroupIds.has(blockOpt.blockCraft.groupId), '隐匿挡词绝不可误挡任何池内目标隐匿词 groupId')
    assert.ok(blockOpt.probability >= pPool - 1e-12, '最优挡词后的隐匿多目标命中率不应低于不挡词')
  }
})

test('Alt-Aug-Regal 匹配池精确求解: N选1 线性叠加 & N选2 O(N) 条件期望 vs 独立 MC', () => {
  const ring = findBaseByProfile('Ring', /Rings/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  const fireRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(ring, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')

  // 1. N选1 Alt+Aug 线性叠加：3 选 1 抗性的期望改造数应显著低于单一抗性
  const singleResSpec = buildResolvedSpecs(ring, itemLevel, [makeTargetEntry(ring, itemLevel, fireRes, { tierIdx: 1, pinned: true, index: 0 })])
  const pool3c1 = normalizeGoalSpec(
    {
      baseId: ring.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(ring, itemLevel, fireRes, { tierIdx: 1, poolId: 'r1', pinned: false, index: 0 }),
        makeTargetEntry(ring, itemLevel, coldRes, { tierIdx: 1, poolId: 'r1', pinned: false, index: 1 }),
        makeTargetEntry(ring, itemLevel, lightRes, { tierIdx: 1, poolId: 'r1', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 'r1', side: 'suffix', label: '三抗选1', targetCount: 1 }]
    },
    dataset,
    prices
  )
  const altSingle = computeExactMagicAltAug({
    dataset, base: ring, itemLevel, variant: normalVariant,
    targetSpecs: singleResSpec, priceMap: prices, requireRegal: false
  })
  const altPool1 = computeExactMagicAltAug({
    dataset, base: ring, itemLevel, variant: normalVariant,
    goalSpec: pool3c1.goalSpec, priceMap: prices, requireRegal: false
  })
  assert.equal(altSingle.valid, true)
  assert.equal(altPool1.valid, true)
  assert.ok(
    Math.abs(altPool1.hitProbability / altSingle.hitProbability - 3) < 0.12,
    `对称三抗 N选1 的改造命中率 (${altPool1.hitProbability.toFixed(5)}) 应约等于单抗 (${altSingle.hitProbability.toFixed(5)}) 的 3 倍`
  )

  // 2. N选2 同侧 Alt -> Regal O(N) 条件期望 vs 独立 MC 验证
  const pool3c2 = normalizeGoalSpec(
    {
      baseId: ring.id,
      itemLevel,
      explicitTargets: [
        makeTargetEntry(ring, itemLevel, fireRes, { tierIdx: 1, poolId: 'r2', pinned: false, index: 0 }),
        makeTargetEntry(ring, itemLevel, coldRes, { tierIdx: 1, poolId: 'r2', pinned: false, index: 1 }),
        makeTargetEntry(ring, itemLevel, lightRes, { tierIdx: 1, poolId: 'r2', pinned: false, index: 2 })
      ],
      targetPools: [{ id: 'r2', side: 'suffix', label: '三抗选2', targetCount: 2 }]
    },
    dataset,
    prices
  )
  const regalPool2 = computeExactSameSidePoolAltRegal({
    dataset, base: ring, itemLevel, variant: normalVariant,
    side: 'suffix', goalSpec: pool3c2.goalSpec, priceMap: prices, useImprint: false
  })
  assert.equal(regalPool2.valid, true)
  assert.ok(regalPool2.pRegalCondTotal > 0 && regalPool2.expectedChaos > 0)

  // 独立 MC 检验条件期望命中率 regalHitProb (Alt 命中任意一抗后，Regal 命中另一抗的概率)
  const emptyState = { rarity: 'magic', prefixes: [], suffixes: [], influences: [], meta: {} }
  const pool = eligibleModifierTiers(dataset, ring, itemLevel, normalVariant, emptyState, { sources: ['natural'] })
  const sidePool = pool.filter((e) => e.modifier.affixType === 'suffix')
  const totalW = pool.reduce((s, e) => s + e.weight, 0)
  const specs3 = pool3c2.goalSpec.pools[0].specs
  const rng = createSeededRng(202699)
  const trials = 40000
  let regalHits = 0
  // 对称三抗下，给定先中了 fireRes，Regal 从扣除 fireRes groupId 后的全池中抽 1 条（50%/weight 规则下直接按权重抽）
  const fireGroupW = sidePool.filter((e) => e.modifier.groupId === 'FireResistance').reduce((s, e) => s + e.weight, 0)
  const remPool = pool.filter((e) => e.modifier.groupId !== 'FireResistance')
  const remTotalW = remPool.reduce((s, e) => s + e.weight, 0)
  assert.ok(Math.abs(remTotalW - (totalW - fireGroupW)) < 1e-6)
  for (let i = 0; i < trials; i += 1) {
    let r = rng() * remTotalW
    let picked = remPool[remPool.length - 1]
    for (const e of remPool) {
      r -= e.weight
      if (r <= 0) { picked = e; break }
    }
    if (specs3.slice(1).some((sp) => entrySatisfiesTargetSpec(picked.modifier, picked.tier, sp))) {
      regalHits += 1
    }
  }
  const mcRegalP = regalHits / trials
  console.log(`[Math Alt-Regal N选2] analytic=${(regalPool2.pRegalCondTotal * 100).toFixed(4)}% vs mc40k=${(mcRegalP * 100).toFixed(4)}%`)
  assert.ok(
    Math.abs(regalPool2.pRegalCondTotal - mcRegalP) < 0.005,
    `Alt-Regal N选2 条件命中率解析值 (${regalPool2.pRegalCondTotal.toFixed(5)}) 应与独立抽样 (${mcRegalP.toFixed(5)}) 吻合`
  )
})

test('古灵支配第二侧 MDP (solveEldritchSecondSideMDP): 多目标 N选1 池烧毁单池词仅扣除该词权重且成本低于单目标', () => {
  const strBody = findBaseByProfile('BodyArmour', /Body_Armours_str$/)
  const itemLevel = 86
  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  const fireRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'FireResistance' && m.source === 'natural')
  const coldRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance' && m.source === 'natural')
  const lightRes = findMod(strBody, (m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance' && m.source === 'natural')
  const specs3 = buildResolvedSpecs(strBody, itemLevel, [
    makeTargetEntry(strBody, itemLevel, fireRes, { tierIdx: 0, poolId: 'er', pinned: false, index: 0 }),
    makeTargetEntry(strBody, itemLevel, coldRes, { tierIdx: 0, poolId: 'er', pinned: false, index: 1 }),
    makeTargetEntry(strBody, itemLevel, lightRes, { tierIdx: 0, poolId: 'er', pinned: false, index: 2 })
  ])

  const mdpSingle = solveEldritchSecondSideMDP({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    secondSide: 'suffix',
    targetSpec: specs3[0],
    priceMap: prices,
    reqOpenAfter: 1,
    oppFixedCount: 3,
    initP: 3,
    initS: 0
  })
  const mdpPool = solveEldritchSecondSideMDP({
    dataset,
    base: strBody,
    itemLevel,
    variant: normalVariant,
    secondSide: 'suffix',
    targetSpecs: specs3,
    priceMap: prices,
    reqOpenAfter: 1,
    oppFixedCount: 3,
    initP: 3,
    initS: 0
  })
  assert.equal(mdpSingle.valid, true)
  assert.equal(mdpPool.valid, true)
  const costSingle = mdpSingle.expectedCostFromDist([{ idx: mdpSingle.idxOf(0, 0, 0, 0), prob: 1 }])
  const costPool = mdpPool.expectedCostFromDist([{ idx: mdpPool.idxOf(0, 0, 0, 0), prob: 1 }])
  console.log(`[Math Eldritch MDP] single=${costSingle.toFixed(1)}c vs pool3c1=${costPool.toFixed(1)}c`)
  assert.ok(
    costPool < costSingle * 0.55,
    `古灵 MDP 三抗选 1 期望成本 (${costPool.toFixed(1)}c) 应显著低于单抗 (${costSingle.toFixed(1)}c)`
  )
})
