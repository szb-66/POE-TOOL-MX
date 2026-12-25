import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { electronApi } from '../src/api/electron.js'
import { useCraftOptimizerStore } from '../src/domains/crafting/craftOptimizerStore.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  computeTargetTierRanges,
  deriveItemLevelBreakpoints
} from '../electron/modules/crafting/planner/valueModeHelper.js'
import {
  createFastRng,
  entrySatisfiesTargetSpec,
  resolveExplicitTargetSpec
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { expandPriceMapAliases } from '../electron/modules/crafting/resourceCatalog.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  CraftingMarketQuoteService,
  synthesizeMarketQuoteRequest
} from '../electron/modules/crafting/marketQuoteService.js'
import {
  safeId,
  safeQuery,
  sanitizeExplicitTargetsPoolFields,
  sanitizeTargetPoolsPayload
} from '../electron/modules/ipc/craftingSanitizers.js'

const CN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
)
const RAW_DATASET = JSON.parse(
  fs.readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8')
)
const dataset = normalizeCraftingDataset(RAW_DATASET)

const BASE_PRICES = expandPriceMapAliases({
  'currency:chaos': 1,
  'currency:divine': 200,
  'currency:exalted': 18,
  'currency:alteration': 0.12,
  'currency:augmentation': 0.04,
  'currency:regal': 0.4,
  'currency:alchemy': 0.15,
  'currency:scouring': 0.5,
  'currency:transmutation': 0.03,
  'currency:annulment': 8,
  'currency:sacred': 35,
  'currency:blessed': 0.5,
  'currency:fracturing': 650,
  'currency:veiled-chaos-orb': 12,
  'currency:veiled-exalted-orb': 1600,
  'currency:eldritch-chaos': 30,
  'currency:eldritch-exalted': 15,
  'currency:eldritch-annulment': 20,
  'currency:lesser-eldritch-ember': 1,
  'currency:greater-eldritch-ember': 3,
  'currency:grand-eldritch-ember': 12,
  'currency:exceptional-eldritch-ember': 65,
  'currency:lesser-eldritch-ichor': 1,
  'currency:greater-eldritch-ichor': 3,
  'currency:grand-eldritch-ichor': 12,
  'currency:exceptional-eldritch-ichor': 65,
  'currency:orb-of-conflict': 80,
  'currency:orb-of-dominance': 240,
  'currency:awakeners-orb': 220,
  'currency:crusader-exalted': 120,
  'currency:redeemer-exalted': 120,
  'currency:hunter-exalted': 180,
  'currency:warlord-exalted': 120,
  'currency:foulborn-augmentation': 15,
  'currency:foulborn-regal': 45,
  'currency:foulborn-exalted': 110,
  'resource:harvest:wild-crystallised-lifeforce': 0.02,
  'resource:harvest:vivid-crystallised-lifeforce': 0.03,
  'resource:harvest:primal-crystallised-lifeforce': 0.025,
  'resource:harvest:sacred-crystallised-lifeforce': 45,
  'beast:wild-bristle-matron': 120,
  'beast:craicic-chimeral': 240,
  'beast:farric-wolf-alpha': 20,
  'beast:farric-lynx-alpha': 20,
  'beast:farrul-first-of-the-plains': 80,
  'beast:the-black-morrigan': 160,
  'resonator:primitive': 2,
  'resonator:potent': 4,
  'resonator:powerful': 8,
  'resonator:prime': 35,
  'fossil:pristine': 3,
  'fossil:dense': 4,
  'fossil:scorched': 2,
  'fossil:frigid': 2,
  'fossil:metallic': 2,
  'fossil:jagged': 2,
  'fossil:aberrant': 3,
  'fossil:aetheric': 3,
  'fossil:corroded': 6,
  'fossil:shuddering': 10,
  'fossil:serrated': 5,
  'fossil:fundamental': 4,
  'fossil:deft': 3,
  'fossil:sanctified': 35,
  'fossil:faceted': 90,
  'fossil:lucent': 2,
  'fossil:bound': 4,
  'essence:Deafening_Essence_of_Greed': 6,
  'essence:Shrieking_Essence_of_Greed': 2,
  'essence:Screaming_Essence_of_Greed': 0.6,
  'essence:Deafening_Essence_of_Woe': 5,
  'essence:Shrieking_Essence_of_Woe': 1.8,
  'essence:Screaming_Essence_of_Woe': 0.5,
  'essence:Deafening_Essence_of_Anger': 4,
  'essence:Shrieking_Essence_of_Anger': 1.5,
  'essence:Screaming_Essence_of_Anger': 0.5,
  'essence:Deafening_Essence_of_Zeal': 7,
  'essence:Shrieking_Essence_of_Zeal': 2.5,
  'essence:Screaming_Essence_of_Zeal': 0.8
})

function withStorage(t, initial = {}) {
  const values = new Map(Object.entries(initial))
  globalThis.localStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  }
  t.after(() => { delete globalThis.localStorage })
  return values
}

function withCraftingApi(t, overrides = {}) {
  const prevKeys = new Map()
  const hadOwn = new Map()
  for (const key of Object.keys(overrides)) {
    hadOwn.set(key, Object.prototype.hasOwnProperty.call(electronApi.crafting, key))
    prevKeys.set(key, electronApi.crafting[key])
  }
  Object.assign(electronApi.crafting, overrides)
  t.after(() => {
    for (const key of Object.keys(overrides)) {
      if (hadOwn.get(key)) electronApi.crafting[key] = prevKeys.get(key)
      else delete electronApi.crafting[key]
    }
  })
}

function makeTarget(base, itemLevel, mod, { tierIdx = 0, poolId = null, pinned = true, index = 0 } = {}) {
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
  assert.ok(entry, `应能构造目标词缀 ${mod.id}`)
  if (poolId != null) entry.poolId = poolId
  entry.pinned = pinned
  return entry
}

function createMockPriceCheck({ basePriceByMaxIlvl = null, finishedPriceChaos = 1200 } = {}) {
  const capturedQueries = []
  const pc = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'SmokeTester', league: 'S31赛季' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (league, query) => {
        capturedQueries.push({ league, query: structuredClone(query) })
        const ilvlFilter = query?.query?.filters?.misc_filters?.filters?.ilvl || {}
        const isBase = !query?.query?.stats?.some((g) => (g.filters || []).length > 0)
        const key = ilvlFilter.max ?? ilvlFilter.min ?? 'orig'
        if (isBase && basePriceByMaxIlvl && basePriceByMaxIlvl[key] === 'empty') {
          return { id: `q-empty-${capturedQueries.length}`, total: 0, result: [] }
        }
        return {
          id: `q-vm-${capturedQueries.length}`,
          total: 4,
          result: [`l-${capturedQueries.length}-1`, `l-${capturedQueries.length}-2`]
        }
      },
      fetch: async (queryId, ids) => {
        const last = capturedQueries[capturedQueries.length - 1]?.query
        const ilvlFilter = last?.query?.filters?.misc_filters?.filters?.ilvl || {}
        const isBase = !last?.query?.stats?.some((g) => (g.filters || []).length > 0)
        const key = ilvlFilter.max ?? ilvlFilter.min ?? 'orig'
        let chaos = finishedPriceChaos
        if (isBase && basePriceByMaxIlvl) {
          chaos = Number(basePriceByMaxIlvl[key] ?? basePriceByMaxIlvl.default ?? 5)
        }
        return {
          result: ids.map((id, i) => ({
            id,
            listing: {
              method: 'securable',
              hideout_token: `tok-${id}`,
              indexed: '2026-12-25T03:00:00Z',
              price: { type: '~b/o', amount: chaos + i * 2, currency: 'chaos' },
              account: { name: `Seller_${i}`, lastCharacterName: `Char_${i}`, online: { league: 'S31赛季' } }
            },
            item: {
              ilvl: ilvlFilter.max || ilvlFilter.min || 86,
              explicitMods: isBase ? [] : ['+65 最大生命', '+30% 火焰抗性']
            }
          }))
        }
      }
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: 200, source: 'cn-price-db' })
  })
  return { pc, capturedQueries }
}

test('数据驱动物等断点推导与过滤后权重/概率精确值 + Monte Carlo 独立验真', () => {
  // 选择低底材需求物等且含高物等杂词的底材（如戒指/法杖），验证断点严格由词缀 requiredLevel 推出
  const wandBase = dataset.bases.find((b) => b.itemClass === 'Wand' && Number(b.requiredLevel) <= 60)
    || dataset.bases.find((b) => b.itemClass === 'Ring' && Number(b.requiredLevel) <= 40)
  assert.ok(wandBase, '应找到适合低物等过滤验证的底材')

  const profileMods = dataset.modifiers.filter((m) => m.modifierProfileId === wandBase.modifierProfileId && m.source === 'natural')
  const allSpellMod = profileMods.find((m) => m.affixType === 'prefix' && /所有法术.*技能石等级/.test(m.effectKey || m.tiers?.[0]?.text || ''))
    || profileMods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.requiredLevel <= 60 && t.weight > 0))
  const suffixMod = profileMods.find((m) => m.affixType === 'suffix' && m.tiers.some((t) => t.requiredLevel <= 60 && t.weight > 0))
  assert.ok(allSpellMod && suffixMod)

  const origIlvl = 86
  const req = {
    mode: 'finished-item',
    valueMode: true,
    baseId: wandBase.id,
    itemLevel: origIlvl,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      makeTarget(wandBase, origIlvl, allSpellMod, { tierIdx: 0, pinned: true, index: 0 }),
      makeTarget(wandBase, origIlvl, suffixMod, { tierIdx: 0, pinned: true, index: 1 })
    ]
  }

  const breakpoints = deriveItemLevelBreakpoints(dataset, wandBase, origIlvl, req, BASE_PRICES, { maxBreakpoints: 5 })
  assert.ok(breakpoints.length >= 2, `应推导出原物等 + 至少 1 个低物等过滤断点，实际 ${breakpoints.length}`)
  const origBp = breakpoints.find((b) => b.isOriginal)
  const lowBp = breakpoints.find((b) => !b.isOriginal)
  assert.ok(origBp && lowBp)
  assert.ok(lowBp.itemLevel < origIlvl, '低物等断点应严格低于原物等')
  assert.ok(lowBp.junkWeight < origBp.junkWeight, '低物等断点应过滤掉高 T 杂词权重')

  // 校验断点严格对应数据集中某词缀 T 级的 requiredLevel - 1（非写死）
  const allTierReqLevels = new Set(
    dataset.modifiers
      .filter((m) => m.modifierProfileId === wandBase.modifierProfileId && ['natural', 'delve', 'veiled'].includes(m.source))
      .flatMap((m) => (m.tiers || []).filter((t) => t.weight > 0).map((t) => Number(t.requiredLevel)))
  )
  assert.ok(
    allTierReqLevels.has(lowBp.intervalMax + 1),
    `低物等断点上界 ${lowBp.intervalMax} 的下一级 (${lowBp.intervalMax + 1}) 必须对应数据集中真实词缀物等门槛`
  )

  // 独立精确权重计算 + Monte Carlo 20,000 次抽样验真（单次前缀抽样命中目标词缀的任意 T 级概率）
  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const lowPool = eligibleModifierTiers(dataset, wandBase, lowBp.itemLevel, normalVar, { prefixes: [], suffixes: [] }, { sources: ['natural'] })
    .filter((e) => e.modifier.affixType === 'prefix')
  const origPool = eligibleModifierTiers(dataset, wandBase, origIlvl, normalVar, { prefixes: [], suffixes: [] }, { sources: ['natural'] })
    .filter((e) => e.modifier.affixType === 'prefix')

  const specAtLow = resolveExplicitTargetSpec(dataset, wandBase, lowBp.itemLevel, req.explicitTargets[0], BASE_PRICES, { anyTier: true })
  const specAtOrig = resolveExplicitTargetSpec(dataset, wandBase, origIlvl, req.explicitTargets[0], BASE_PRICES, { anyTier: true })

  const exactLowTotalW = lowPool.reduce((s, e) => s + e.weight, 0)
  const exactLowHitW = lowPool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, specAtLow)).reduce((s, e) => s + e.weight, 0)
  const exactLowP = exactLowHitW / exactLowTotalW

  const exactOrigTotalW = origPool.reduce((s, e) => s + e.weight, 0)
  const exactOrigHitW = origPool.filter((e) => entrySatisfiesTargetSpec(e.modifier, e.tier, specAtOrig)).reduce((s, e) => s + e.weight, 0)
  const exactOrigP = exactOrigHitW / exactOrigTotalW

  assert.equal(lowBp.prefixTotalWeight, exactLowTotalW, '断点前缀总权重必须与 eligibleModifierTiers 精确一致')
  assert.ok(exactLowTotalW < exactOrigTotalW, '低物等前缀总权重应严格小于高物等')
  assert.ok(exactLowP >= exactOrigP - 1e-9, `低物等目标词权重占比 (${exactLowP}) 不应低于高物等 (${exactOrigP})`)

  // Monte Carlo 验真（20,000 独立抽样，验证抽样命中率落入精确值 3.5σ 置信带内）
  const rng = createFastRng(20261225)
  const N = 20_000
  let hits = 0
  for (let i = 0; i < N; i += 1) {
    let r = rng() * exactLowTotalW
    for (const e of lowPool) {
      r -= e.weight
      if (r <= 0) {
        if (entrySatisfiesTargetSpec(e.modifier, e.tier, specAtLow)) hits += 1
        break
      }
    }
  }
  const mcP = hits / N
  const se = Math.sqrt(Math.max(1e-9, exactLowP * (1 - exactLowP)) / N)
  assert.ok(
    Math.abs(mcP - exactLowP) <= Math.max(4 * se, 0.002),
    `低物等过滤后 MC 概率 (${mcP.toFixed(5)}) 应与精确权重概率 (${exactLowP.toFixed(5)}) 高度吻合`
  )
})

test('性价比模式：忽略 T 级下限显著降本、按市集底材实价同台比价择优、输出全中文目标 T 级区间', async () => {
  const ringBase = dataset.bases.find((b) => b.itemClass === 'Ring' && Number(b.requiredLevel) <= 30)
  assert.ok(ringBase)
  const ringMods = dataset.modifiers.filter((m) => m.modifierProfileId === ringBase.modifierProfileId && m.source === 'natural')
  const lifeMod = ringMods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = ringMods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = ringMods.find((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  assert.ok(lifeMod && fireRes && coldRes)

  const origIlvl = 85
  const baseReq = {
    mode: 'finished-item',
    baseId: ringBase.id,
    itemLevel: origIlvl,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      makeTarget(ringBase, origIlvl, lifeMod, { tierIdx: 0, pinned: true, index: 0 }),
      makeTarget(ringBase, origIlvl, fireRes, { tierIdx: 0, pinned: true, index: 1 }),
      makeTarget(ringBase, origIlvl, coldRes, { tierIdx: 0, pinned: true, index: 2 })
    ]
  }

  // 1) 普通模式（严格 T1）vs 性价比模式（任意 T 级 + 低物等断点）
  const strictRes = await optimizeFinishedEquipment({ ...baseReq, valueMode: false }, dataset, BASE_PRICES)
  assert.equal(strictRes.valid, true)
  assert.ok(strictRes.plans.length > 0)

  const bps = deriveItemLevelBreakpoints(dataset, ringBase, origIlvl, { ...baseReq, valueMode: true }, BASE_PRICES)
  const lowBp = bps.find((b) => !b.isOriginal)
  assert.ok(lowBp, '戒指应存在低物等过滤断点')

  // Case A: 市集实价原物等 5 C、低物等 6 C -> 性价比模式选出更省方案并记录市集实价来源与中文 T 级区间
  const quotesCheapLow = {
    [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 5, matchedTotal: 30 },
    [String(lowBp.itemLevel)]: { quoteStatus: 'ok', referenceChaos: 6, matchedTotal: 8 }
  }
  const valueResA = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesCheapLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResA.valid, true)
  assert.equal(valueResA.valueMode, true)
  assert.ok(valueResA.plans.length > 0)
  assert.ok(
    valueResA.plans[0].expectedChaos < strictRes.plans[0].expectedChaos,
    `性价比模式 (${valueResA.plans[0].expectedChaos} C) 应显著低于严格 T1 模式 (${strictRes.plans[0].expectedChaos} C)`
  )
  assert.ok(valueResA.valueModeSummary?.breakpointComparisons?.length >= 2)
  assert.ok(Array.isArray(valueResA.plans[0].targetTierRanges) && valueResA.plans[0].targetTierRanges.length === 3)
  for (const tr of valueResA.plans[0].targetTierRanges) {
    assert.ok(tr.tierRangeLabel && /T\d|工艺|精华|破裂|隐匿/.test(tr.tierRangeLabel), `应标出中文 T 级区间: ${tr.tierRangeLabel}`)
    assert.doesNotMatch(tr.name, /#/, '目标词缀名不得残留 # 占位符')
  }

  // Case B: 若所有低物等底材市集价高达 5000 C，而原物等仅 5 C -> 同台比价必须择优选择原物等 85！
  const quotesExpensiveLow = { [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 5, matchedTotal: 40 } }
  for (const bp of bps) {
    if (!bp.isOriginal) {
      quotesExpensiveLow[String(bp.itemLevel)] = { quoteStatus: 'ok', referenceChaos: 5000, matchedTotal: 1 }
    }
  }
  const valueResB = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesExpensiveLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResB.valid, true)
  assert.equal(valueResB.plans[0].recommendedItemLevel, origIlvl, '低物等底材过贵时必须择优选回原物等底材')
  assert.equal(valueResB.plans[0].itemLevelBracket.isOriginal, true)

  // Case C: 若低物等底材市集 0 挂单 (empty)，不得按 0 C 虚低计价
  const quotesEmptyLow = {
    [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 10, matchedTotal: 30 },
    [String(lowBp.itemLevel)]: { quoteStatus: 'empty', referenceChaos: null, matchedTotal: 0 }
  }
  const valueResC = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesEmptyLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResC.valid, true)
  const lowComp = valueResC.valueModeSummary.breakpointComparisons.find((c) => c.itemLevel === lowBp.itemLevel)
  assert.equal(lowComp?.basePriceSource, 'market-empty')
})

test('性价比模式全来源兼容：匹配池 N 选 K + 必选词 + 古灵隐式(T5 放宽至 T1 次级)', async () => {
  const bodyBase = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  assert.ok(bodyBase)
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === bodyBase.modifierProfileId && m.source === 'natural')
  const lifeMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  const lightRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance')
  const exarchFam = dataset.eldritchImplicitFamilies.find((f) => f.source === 'exarch' && f.itemClasses.includes('BodyArmour'))
  assert.ok(lifeMod && fireRes && coldRes && lightRes && exarchFam)

  const origIlvl = 86
  const poolReq = {
    mode: 'finished-item',
    baseId: bodyBase.id,
    itemLevel: origIlvl,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      makeTarget(bodyBase, origIlvl, lifeMod, { tierIdx: 0, poolId: 'p-1', pinned: true, index: 0 }),
      makeTarget(bodyBase, origIlvl, fireRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 1 }),
      makeTarget(bodyBase, origIlvl, coldRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 2 }),
      makeTarget(bodyBase, origIlvl, lightRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 3 })
    ],
    targetPools: [
      { id: 'p-1', side: 'prefix', label: '前缀池', targetCount: 1 },
      { id: 's-1', side: 'suffix', label: '抗性三选二', targetCount: 2 }
    ],
    eldritchTargets: {
      exarch: { enabled: true, familyId: exarchFam.id, tier: 5, minTier: 5, text: exarchFam.tiers?.[4]?.text || exarchFam.name },
      eater: null
    }
  }

  const strictPool = await optimizeFinishedEquipment({ ...poolReq, valueMode: false }, dataset, BASE_PRICES)
  const valuePool = await optimizeFinishedEquipment({ ...poolReq, valueMode: true }, dataset, BASE_PRICES)

  assert.equal(strictPool.valid, true)
  assert.equal(valuePool.valid, true)
  assert.equal(valuePool.isPoolMode, true, '性价比模式必须保留匹配池 N 选 K 求解通道')
  assert.equal(valuePool.valueMode, true)
  assert.ok(valuePool.plans[0].expectedChaos < strictPool.plans[0].expectedChaos)

  const tierRanges = valuePool.plans[0].targetTierRanges
  assert.ok(tierRanges.some((t) => t.affixType === 'eldritch' && /T1 次级/.test(t.tierRangeLabel)), '古灵隐式应放宽至 T1 次级并标出区间')
  assert.ok(tierRanges.some((t) => t.poolLabel === '抗性三选二'), '匹配池可选词应标注所属池名与 T 级区间')
})

test('市集查价联动：性价比模式清除 AND 与 COUNT 词缀 T 级数值下限并透传对应物品等级与底材上下限', async () => {
  const bodyBase = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === bodyBase.modifierProfileId && m.source === 'natural')
  const lifeMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  const lightRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance')

  const { pc, capturedQueries } = createMockPriceCheck()
  const mqSvc = new CraftingMarketQuoteService({
    getDataset: () => RAW_DATASET,
    getPriceCheckService: () => pc,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })

  const baseReq = {
    kind: 'finished',
    baseId: bodyBase.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [
      makeTarget(bodyBase, 86, lifeMod, { tierIdx: 0, poolId: 'p-1', pinned: true, index: 0 }),
      makeTarget(bodyBase, 86, fireRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 1 }),
      makeTarget(bodyBase, 86, coldRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 2 }),
      makeTarget(bodyBase, 86, lightRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 3 })
    ],
    targetPools: [
      { id: 'p-1', side: 'prefix', label: '前缀池', targetCount: 1 },
      { id: 's-1', side: 'suffix', label: '抗性池', targetCount: 2 }
    ]
  }

  // 1) 普通模式：应带 T1 数值 min 下限
  await mqSvc.quote({ ...baseReq, valueMode: false })
  const strictQ = capturedQueries[0].query.query
  const strictAndFilter = strictQ.stats[0].filters[0]
  assert.ok(Number(strictAndFilter?.value?.min) > 0, '普通模式 AND 词缀必须保留 T 级数值 min 下限')
  const strictCountGroup = strictQ.stats.find((g) => g.type === 'count')
  assert.ok(strictCountGroup.filters.every((f) => Number(f?.value?.min) > 0), '普通模式 COUNT 池词缀必须保留 min 下限')

  // 2) 性价比模式：应清除 AND 与 COUNT 所有 min/max，且带入对应物品等级 (例如 74)
  const vmQuote = await mqSvc.quote({ ...baseReq, valueMode: true, itemLevel: 74, minItemLevel: 74 })
  assert.equal(capturedQueries.length, 2, '缓存键必须区分普通模式与性价比模式')
  const vmQ = capturedQueries[1].query.query
  for (const group of vmQ.stats) {
    for (const f of group.filters || []) {
      assert.equal(f.value?.min, undefined, `性价比模式词缀 ${f.id} 不应带 min 下限`)
      assert.equal(f.value?.max, undefined, `性价比模式词缀 ${f.id} 不应带 max 上限`)
    }
  }
  assert.equal(vmQ.filters?.misc_filters?.filters?.ilvl?.min, 74, '性价比模式成品查价应同步传入对应物品等级')
  assert.equal(vmQuote.valueModeQuery?.active, true)
  assert.equal(vmQuote.valueModeQuery?.itemLevel, 74)

  // 3) 底材区间查价（kind='base' + minItemLevel + maxItemLevel）
  const synthBase = synthesizeMarketQuoteRequest(RAW_DATASET, {
    kind: 'base',
    baseId: bodyBase.id,
    itemLevel: 74,
    minItemLevel: 68,
    maxItemLevel: 74,
    variant: { kind: 'normal', influences: [] }
  })
  assert.equal(synthBase.ok, true)
  assert.equal(synthBase.minItemLevel, 68)
  assert.equal(synthBase.maxItemLevel, 74)
  await mqSvc.quote({
    kind: 'base',
    baseId: bodyBase.id,
    itemLevel: 74,
    minItemLevel: 68,
    maxItemLevel: 74,
    variant: { kind: 'normal', influences: [] }
  })
  const baseQ = capturedQueries[2].query.query
  assert.equal(baseQ.filters?.misc_filters?.filters?.ilvl?.min, 68)
  assert.equal(baseQ.filters?.misc_filters?.filters?.ilvl?.max, 74)
})

test('真实用户主链路冒烟：真实中文剪贴板 → Store 默认状态(不手改载荷) → IPC 清洗 → 后端求解与市集查询（开关开/关各一遍）', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  // 真实国服中文 POE1 稀有装备剪贴板文本（紫晶戒指 iLvl 85，含 T1 生命 + T1 火抗 + T1 冰抗）
  const realCnClipboard = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '烈焰指环',
    '紫晶戒指',
    '--------',
    '需求:',
    '等级: 65',
    '--------',
    '物品等级: 85',
    '--------',
    '+22% 混沌抗性 (implicit)',
    '--------',
    '+75 最大生命',
    '+46% 火焰抗性',
    '+47% 冰霜抗性'
  ].join('\n')

  const { pc, capturedQueries } = createMockPriceCheck({
    basePriceByMaxIlvl: { default: 5, 85: 5 },
    finishedPriceChaos: 1800
  })
  const mqSvc = new CraftingMarketQuoteService({
    getDataset: () => RAW_DATASET,
    getPriceCheckService: () => pc,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })

  let planListener = null
  const planResultsLog = []
  const marketPayloadsLog = []

  // 复用真实 IPC 清洗函数（与 electron/modules/ipc/crafting.js 同构）
  withCraftingApi(t, {
    parseOptimizerTarget: async (rawText) => parseFinishedItemTarget(dataset, rawText),
    cancelPlan: async () => ({ success: true }),
    onPlanEvent: (cb) => { planListener = cb; return () => { planListener = null } },
    startPlan: async (rawRequest) => {
      const sanitizedPools = sanitizeTargetPoolsPayload(rawRequest.targetPools)
      const sanitizedTargets = sanitizeExplicitTargetsPoolFields(rawRequest.explicitTargets)
      const normalizedRequest = {
        ...rawRequest,
        ...(rawRequest.mode === 'finished-item' ? { mode: 'finished-item' } : {}),
        ...(rawRequest.valueMode !== undefined ? { valueMode: Boolean(rawRequest.valueMode) } : {}),
        ...(sanitizedTargets !== undefined ? { explicitTargets: sanitizedTargets } : {}),
        ...(sanitizedPools !== undefined ? { targetPools: sanitizedPools } : {})
      }
      // 若开启性价比模式，执行主进程底材实价预取（与 CraftingService.prepareValueModeBaseQuotes 一致）
      if (normalizedRequest.valueMode === true) {
        const targetBase = dataset.bases.find((b) => b.id === normalizedRequest.baseId)
        const bps = deriveItemLevelBreakpoints(dataset, targetBase, normalizedRequest.itemLevel, normalizedRequest, BASE_PRICES, { maxBreakpoints: 4 })
        const quotesByIlvl = {}
        for (const bp of bps) {
          const q = await mqSvc.quote({
            kind: 'base',
            baseId: normalizedRequest.baseId,
            itemLevel: bp.itemLevel,
            minItemLevel: bp.marketMinIlvl,
            maxItemLevel: bp.marketMaxIlvl,
            variant: bp.variantForMarketQuote,
            league: 'S31赛季',
            valueMode: true
          })
          quotesByIlvl[String(bp.itemLevel)] = q
        }
        normalizedRequest.valueModeBaseQuotes = quotesByIlvl
      }
      const result = await optimizeFinishedEquipment(normalizedRequest, dataset, BASE_PRICES, { dcRate: 200 })
      planResultsLog.push(result)
      const taskId = `smoke-task-${planResultsLog.length}`
      setTimeout(() => {
        planListener?.({ type: 'complete', taskId, result })
      }, 0)
      return { taskId }
    },
    quoteOptimizerMarket: async (rawPayload) => {
      const sanitizedPools = sanitizeTargetPoolsPayload(rawPayload.targetPools)
      const sanitizedTargets = sanitizeExplicitTargetsPoolFields(rawPayload.explicitTargets)
      const valueMode = Boolean(rawPayload.valueMode)
      const ignoreTierMin = Boolean(rawPayload.ignoreTierMin || valueMode)
      const sanitized = {
        ...rawPayload,
        kind: rawPayload.kind === 'base' ? 'base' : 'finished',
        ...(rawPayload.baseId ? { baseId: safeId(rawPayload.baseId) } : {}),
        ...(rawPayload.league ? { league: safeQuery(rawPayload.league, 80) } : {}),
        ...(valueMode ? { valueMode: true } : {}),
        ...(ignoreTierMin ? { ignoreTierMin: true } : {}),
        ...(sanitizedTargets !== undefined ? { explicitTargets: sanitizedTargets } : {}),
        ...(sanitizedPools !== undefined ? { targetPools: sanitizedPools } : {})
      }
      marketPayloadsLog.push(sanitized)
      return mqSvc.quote(sanitized)
    }
  })

  const store = useCraftOptimizerStore()
  store.autoSyncEnabled = false
  assert.equal(store.valueMode, false, '性价比模式默认必须关闭')

  // 第 1 遍（开关关闭）：真实中文剪贴板解析 -> 默认 Store 状态直接启动试算与市集查价
  const parsed = await store.parseTargetFromText(realCnClipboard, { autoRun: true })
  await new Promise((r) => setTimeout(r, 25))

  assert.equal(parsed.explicitTargets.length, 3, '真实中文紫晶戒指剪贴板应解析出 3 条显式目标词缀')
  const savedTierIds = store.draft.explicitTargets.map((x) => x.minTierId)
  assert.equal(store.planResult?.valid, true)
  assert.ok(!store.planResult?.valueMode, '关闭开关时不应进入性价比模式')
  assert.ok(store.topPlan?.expectedChaos > 0)
  const strictCost = store.topPlan.expectedChaos
  assert.equal(marketPayloadsLog.length, 1)
  assert.ok(!marketPayloadsLog[0].valueMode)

  const strictFinishedQuery = capturedQueries.find((q) => (q.query?.query?.stats?.[0]?.filters?.length || 0) >= 3)
  assert.ok(strictFinishedQuery, '关闭开关时应发出带完整词缀的成品市集查询')
  assert.ok(
    strictFinishedQuery.query.query.stats[0].filters.every((f) => Number(f?.value?.min) > 0),
    '关闭开关时市集查询必须带原 T 级下限'
  )

  // 第 2 遍（开关开启）：仅切开关，绝不手改任何目标载荷，再跑一次完整主链路
  const queriesBeforeVm = capturedQueries.length
  store.setValueMode(true, { autoSync: false })
  await store.runOptimizationAndMarketQuote({ quoteMarket: true })
  await new Promise((r) => setTimeout(r, 40))

  assert.equal(store.planResult?.valid, true)
  assert.equal(store.planResult?.valueMode, true)
  assert.ok(store.topPlan?.expectedChaos > 0)
  assert.ok(store.topPlan.expectedChaos < strictCost, `开启性价比模式后成本 (${store.topPlan.expectedChaos} C) 应低于严格模式 (${strictCost} C)`)
  assert.equal(store.topPlan.targetTierRanges.length, 3, '应为全部 3 条目标词输出中文 T 级区间')
  assert.equal(marketPayloadsLog.length, 2, '开启开关后应同步发出放宽后的成品市集查询')
  assert.equal(marketPayloadsLog[1].valueMode, true)
  assert.equal(marketPayloadsLog[1].itemLevel, store.topPlan.recommendedItemLevel, '成品市集查价物品等级必须与推荐底材物品等级同步')

  const vmQueries = capturedQueries.slice(queriesBeforeVm)
  const baseQueries = vmQueries.filter((q) => !(q.query?.query?.stats?.[0]?.filters?.length > 0))
  const vmFinishedQuery = vmQueries.find((q) => (q.query?.query?.stats?.[0]?.filters?.length || 0) >= 3)
  assert.ok(baseQueries.length >= 2, '开启性价比模式时应对各档物等断点查询真实底材市集价')
  assert.ok(vmFinishedQuery, '开启性价比模式后应发出成品市集查价')
  for (const f of vmFinishedQuery.query.query.stats[0].filters) {
    assert.equal(f.value?.min, undefined, `性价比模式成品查价词缀 ${f.id} 不得携带 T 级下限`)
  }
  assert.equal(
    vmFinishedQuery.query.query.filters?.misc_filters?.filters?.ilvl?.min,
    store.topPlan.recommendedItemLevel,
    '性价比模式成品查价应携带推荐物品等级'
  )

  // 关闭开关后验证用户原本设定的最低 T 级完全保留未被破坏
  store.setValueMode(false, { autoSync: false })
  assert.deepEqual(
    store.draft.explicitTargets.map((x) => x.minTierId),
    savedTierIds,
    '关闭性价比模式后应完整保留用户原设置的各词缀最低 T 级'
  )

  store.dispose()
})

test('前端 SSR 渲染校验：性价比模式开关、市集放宽标记与目标 T 级区间中文正常渲染', async (t) => {
  const { createServer } = await import('vite')
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
    ssr: { noExternal: ['element-plus'] }
  })
  t.after(() => server.close())

  const [
    plannerMod,
    { useCraftOptimizerStore: useViteStore },
    { createSSRApp, h },
    { createPinia: createSsrPinia, setActivePinia: setSsrPinia },
    { renderToString },
    { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY }
  ] = await Promise.all([
    server.ssrLoadModule('/src/domains/crafting/CraftPlannerView.vue'),
    server.ssrLoadModule('/src/domains/crafting/craftOptimizerStore.js'),
    import('vue'),
    import('pinia'),
    import('@vue/server-renderer'),
    server.ssrLoadModule('element-plus')
  ])

  withStorage(t, { 'crafting.activePageMode': 'optimizer' })
  const ssrPinia = createSsrPinia()
  setSsrPinia(ssrPinia)
  const app = createSSRApp({ render: () => h(plannerMod.default) })
  app.use(ssrPinia)
  app.provide(ID_INJECTION_KEY, { prefix: 2048, current: 0 })
  app.provide(ZINDEX_INJECTION_KEY, { current: 0 })

  const store = useViteStore()
  store.valueMode = true
  store.draft = {
    baseId: 'base:amethyst-ring',
    baseName: 'Amethyst Ring',
    displayBaseName: '紫晶戒指',
    itemClass: 'Ring',
    maxAffixes: { prefix: 3, suffix: 3 },
    itemLevel: 85,
    rarity: 'rare',
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      {
        id: 't1', goalId: 'g1', modifierId: 'm1', groupId: 'IncreasedLife', minTierId: 't1',
        tierNumber: 1, minTier: 1, tierName: 'T1', affixType: 'prefix', poolId: 'prefix-pool-1',
        pinned: true, name: '最大生命', text: '+(70—79) 最大生命', source: 'natural', enabled: true,
        availableTiers: [{ tierId: 't1', tier: 1, tierName: 'T1', text: '+(70—79) 最大生命', requiredLevel: 44 }]
      }
    ],
    targetPools: [
      { id: 'prefix-pool-1', side: 'prefix', label: '匹配池 1', targetCount: 1 },
      { id: 'suffix-pool-1', side: 'suffix', label: '匹配池 1', targetCount: 0 }
    ],
    eldritchTargets: { exarch: null, eater: null },
    unmappedLines: [],
    sourceRawText: ''
  }
  store.planResult = {
    valid: true,
    phase: 'refined',
    mode: 'finished-item',
    valueMode: true,
    datasetVersion: '3.30.0',
    dcRate: 200,
    candidatesEvaluated: 12,
    valueModeSummary: {
      enabled: true,
      originalItemLevel: 85,
      recommendedItemLevel: 54,
      isLoweredItemLevel: true,
      originalBestChaos: 180,
      recommendedExpectedChaos: 95,
      savingsVsOriginalChaos: 85,
      savingsVsOriginalPercent: 47.2,
      breakpointComparisons: [
        { itemLevel: 85, bracketLabel: 'iLvl 85（原物等）', isOriginal: true, basePriceSource: 'market', baseMarketChaos: 5, bestExpectedChaos: 180, bestBaseCostChaos: 5, blockedJunkPercent: 0 },
        { itemLevel: 54, bracketLabel: 'iLvl 44~54', isOriginal: false, basePriceSource: 'market', baseMarketChaos: 8, bestExpectedChaos: 95, bestBaseCostChaos: 8, blockedJunkPercent: 34.5 }
      ]
    },
    plans: [{
      candidateId: 'vm-ilvl54::cand-1',
      rank: 1,
      valueMode: true,
      recommendedItemLevel: 54,
      originalItemLevel: 85,
      itemLevelBracket: { min: 44, max: 54, itemLevel: 54, isOriginal: false, originalItemLevel: 85 },
      name: '点金重铸循环',
      summaryTag: '白底起手 · 直洗成型',
      startingVariant: { kind: 'normal', label: '普通白底直做（紫晶戒指） · iLvl 44~54' },
      expectedChaos: 95,
      p50Chaos: 72,
      p90Chaos: 190,
      baseCostChaos: 8,
      craftCostChaos: 87,
      reliable: true,
      targetTierRanges: [
        { id: 't1', affixType: 'prefix', sideLabel: '前缀', name: '最大生命', pinned: true, poolLabel: '', bestTier: 1, worstTier: 7, tierRangeLabel: 'T1~T7', sourceChannel: '自然', detailNote: 'iLvl 54 可出 T1~T7' }
      ],
      stages: [],
      shoppingList: [],
      breakEvenNotes: []
    }]
  }

  const html = await renderToString(app)
  assert.match(html, /性价比模式/)
  assert.match(html, /任意 T/)
  assert.match(html, /性价比模式 · 目标词缀可出 T 级区间/)
  assert.match(html, /T1~T7/)
  assert.match(html, /iLvl 44~54/)
  assert.match(html, /性价比 · 不限 T 级/)
  assert.doesNotMatch(html, /\[object Object\]/)
})
