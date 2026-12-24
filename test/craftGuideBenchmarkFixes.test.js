import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import {
  VENDOR_FALLBACK_PRICES_CHAOS,
  appendVendorFallbackRecords,
  buildPlanPricingContext
} from '../electron/modules/crafting/priceService.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import { computeExactMagicAltAug } from '../electron/modules/crafting/planner/exactRollMath.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

const DC_RATE = 355.775

/**
 * 构建贴合纯净国服 S31 浮士德盘口的测试价格快照（真实缺失：blessed / alchemy / transmutation / 全部 beast:*）。
 */
function buildPureCnS31Snapshot({ overrides = {}, extraRecords = [], isolated = false } = {}) {
  const baseRecords = [
    ['currency:chaos', '混沌石', 1],
    ['currency:divine', '神圣石', DC_RATE],
    ['currency:exalted', '崇高石', 0.1214],
    ['currency:annulment', '剥离石', 6.46],
    ['currency:scouring', '重铸石', 0.0405],
    ['currency:regal', '富豪石', 0.36],
    ['currency:alteration', '改造石', 0.1458],
    ['currency:augmentation', '增幅石', 0.125],
    ['currency:chance', '机会石', 0.09],
    ['currency:sacred', '圣玉', 48],
    ['currency:fracturing', '破溃宝珠', 2330.33],
    ['currency:foulborn-augmentation', '秽生增幅石', 7.5],
    ['currency:foulborn-regal', '秽生富豪石', 0.5],
    ['currency:foulborn-exalted', '秽生崇高石', 18],
    ['currency:veiled-chaos-orb', '加密混沌石', 64],
    ['currency:veiled-exalted-orb', '加密崇高石', 3201.98],
    ['currency:awakeners-orb', '觉醒者之石', 525.5],
    ['currency:orb-of-dominance', '统御宝珠', 920],
    ['currency:eldritch-chaos', '古灵混沌石', 90],
    ['currency:eldritch-exalted', '古灵崇高石', 21.06],
    ['currency:eldritch-annulment', '古灵无效石', 124.04],
    ['currency:lesser-eldritch-ember', '次级古灵余烬', 1],
    ['currency:greater-eldritch-ember', '高级古灵余烬', 3],
    ['currency:grand-eldritch-ember', '上级古灵余烬', 14],
    ['currency:lesser-eldritch-ichor', '次级古灵溶液', 1],
    ['currency:greater-eldritch-ichor', '高级古灵溶液', 3],
    ['currency:grand-eldritch-ichor', '上级古灵溶液', 12],
    ['currency:hunter-exalted', '狩猎者的崇高石', 101],
    ['currency:redeemer-exalted', '救赎者的崇高石', 95],
    ['currency:crusader-exalted', '圣战者的崇高石', 95],
    ['currency:warlord-exalted', '督军的崇高石', 95],
    ['resource:harvest:wild-crystallised-lifeforce', '狂野紫晶命能', 0.0375],
    ['resource:harvest:vivid-crystallised-lifeforce', '活性黄晶命能', 0.0549],
    ['resource:harvest:primal-crystallised-lifeforce', '原始蓝晶命能', 0.0526],
    ['resource:harvest:sacred-crystallised-lifeforce', '神圣白晶命能', 177.89],
    ['resonator:primitive', '原始混乱共振器', 2.5],
    ['resonator:potent', '强能混乱共振器', 18],
    ['resonator:powerful', '巨能混乱共振器', 45],
    ['resonator:prime', '威能混乱共振器', 180]
  ]

  const records = baseRecords.map(([resourceId, itemName, chaosValue]) => ({
    resourceId,
    itemName,
    sellAverage: chaosValue,
    chaosValue,
    valid: true,
    source: resourceId === 'currency:chaos' ? 'fixed-chaos' : 'cn-price-db'
  }))

  // 补齐精华与化石市价
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const id = `essence:${tier.sourceItem.id}`
          if (!records.some((r) => r.resourceId === id)) {
            const t = tier.sourceItem.tier
            const c = t >= 8 ? 35 : t === 7 ? 20 : t === 6 ? 6 : 1.5
            records.push({ resourceId: id, itemName: tier.sourceItem.name || id, sellAverage: c, chaosValue: c, valid: true, source: 'cn-price-db' })
          }
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !records.some((r) => r.resourceId === c.resourceId)) {
          const val = c.resourceId === 'fossil:faceted'
            ? 360
            : c.resourceId === 'fossil:sanctified'
              ? 65
              : c.resourceId === 'fossil:dense'
                ? 15
                : c.resourceId === 'fossil:deft'
                  ? 14
                  : 5
          records.push({ resourceId: c.resourceId, itemName: c.resourceName || c.resourceId, sellAverage: val, chaosValue: val, valid: true, source: 'cn-price-db' })
        }
      }
    }
  }

  return {
    serverId: 'cn',
    league: 'S31赛季',
    isolated,
    dcRate: DC_RATE,
    records: [...records, ...extraRecords],
    overrides
  }
}

function findBestNaturalEntry(base, itemLevel, affixType, regex, influences = []) {
  const v = { kind: influences.length ? 'influenced' : 'normal', influences, fracturedTierId: null, implicits: [] }
  const all = eligibleModifierTiers(dataset, base, itemLevel, v, { prefixes: [], suffixes: [] }, {
    sources: ['natural', ...influences, 'veiled']
  })
  const matches = all.filter((e) => e.modifier.affixType === affixType && regex.test(`${e.tier.text || ''} ${e.modifier.name || ''}`))
  matches.sort((a, b) => (a.tier.tier || 99) - (b.tier.tier || 99))
  assert.ok(matches.length > 0, `未找到词缀: ${affixType} ${regex}`)
  return matches[0]
}

function findBenchCraft(base, affixType, regex) {
  for (const m of dataset.modifiers) {
    if (m.modifierProfileId !== base.modifierProfileId || m.affixType !== affixType) continue
    for (const o of (m.craftedOptions || [])) {
      if (regex.test(o.text || '')) return { modifier: m, option: o }
    }
  }
  assert.fail(`未找到工艺台词缀: ${affixType} ${regex}`)
}

const PURE_SNAPSHOT = buildPureCnS31Snapshot()
const PURE_CTX = buildPlanPricingContext(PURE_SNAPSHOT)
const PURE_PRICE_MAP = PURE_CTX.priceMap
const AUG_PRICE_MAP = {
  ...PURE_PRICE_MAP,
  'beast:wild-bristle-matron': 250,
  'beast:craicic-chimeral': 350,
  'beast:farric-wolf-alpha': 40
}

const boots = dataset.bases.find((b) => b.id === 'base:167dfbee688a270b')
const dragonBoots = dataset.bases.find((b) => b.id === 'base:0e2d8504512d690f')
const amulet = dataset.bases.find((b) => b.id === 'base:494546a0f88b5858')
const spineBow = dataset.bases.find((b) => b.id === 'base:9f48f46cdd9a55ba')
const twilightRegalia = dataset.bases.find((b) => b.id === 'base:628f5c4217a8591d')

test('P0-1a: 基础低阶通货 vendor-fallback 安全回退优先级与野兽禁造假价守卫', () => {
  // 1. 纯净 S31 缺失 blessed/alchemy/transmutation -> 自动回退并标记 vendor-fallback
  assert.equal(PURE_CTX.priceMap['currency:blessed'], VENDOR_FALLBACK_PRICES_CHAOS['currency:blessed'])
  assert.equal(PURE_CTX.priceSources['currency:blessed'], 'vendor-fallback')
  assert.equal(PURE_CTX.priceMap['currency:alchemy'], VENDOR_FALLBACK_PRICES_CHAOS['currency:alchemy'])
  assert.equal(PURE_CTX.priceSources['currency:alchemy'], 'vendor-fallback')
  assert.equal(PURE_CTX.priceMap['currency:transmutation'], VENDOR_FALLBACK_PRICES_CHAOS['currency:transmutation'])
  assert.equal(PURE_CTX.priceSources['currency:transmutation'], 'vendor-fallback')

  // 2. 严禁为高价波动野兽编造固定价格
  assert.equal(PURE_CTX.priceMap['beast:wild-bristle-matron'], undefined)
  assert.equal(PURE_CTX.priceMap['beast:craicic-chimeral'], undefined)
  assert.equal(PURE_CTX.priceMap['beast:farric-wolf-alpha'], undefined)

  // 3. 盘口实价 100% 优先于 vendor-fallback，绝不盖过实价
  const withLiveBlessed = buildPlanPricingContext(buildPureCnS31Snapshot({
    extraRecords: [{ resourceId: 'currency:blessed', itemName: '祝福石', sellAverage: 1.85, chaosValue: 1.85, valid: true, source: 'cn-price-db' }]
  }))
  assert.equal(withLiveBlessed.priceMap['currency:blessed'], 1.85)
  assert.equal(withLiveBlessed.priceSources['currency:blessed'], 'cn-price-db')

  // 4. 用户手动覆盖 100% 优先于盘口实价与 vendor-fallback
  const withOverride = buildPlanPricingContext(buildPureCnS31Snapshot({
    extraRecords: [{ resourceId: 'currency:blessed', itemName: '祝福石', sellAverage: 1.85, chaosValue: 1.85, valid: true, source: 'cn-price-db' }],
    overrides: { 'currency:blessed': 3.5, 'currency:alchemy': 0.4 }
  }))
  assert.equal(withOverride.priceMap['currency:blessed'], 3.5)
  assert.equal(withOverride.priceSources['currency:blessed'], 'override')
  assert.equal(withOverride.priceMap['currency:alchemy'], 0.4)
  assert.equal(withOverride.priceSources['currency:alchemy'], 'override')

  // 5. 孤立赛季不注入 vendor-fallback
  const isolatedCtx = buildPlanPricingContext(buildPureCnS31Snapshot({ isolated: true }))
  assert.equal(isolatedCtx.priceMap['currency:blessed'], undefined)

  // 6. appendVendorFallbackRecords 输出记录正确带 priceSource: 'vendor-fallback'
  const appended = appendVendorFallbackRecords(PURE_SNAPSHOT.records, {})
  const blessedRec = appended.find((r) => r.resourceId === 'currency:blessed')
  assert.ok(blessedRec?.valid)
  assert.equal(blessedRec.priceSource, 'vendor-fallback')
  assert.equal(blessedRec.source, 'vendor-fallback')
})

test('P0-1b: protections.missing 完整透传至 unpriced + exactRollMath 缺蜕变石口径统一', async () => {
  // 1. exactRollMath 缺 currency:transmutation 时不得静默按 0C 放行
  const noTransMap = { ...PURE_PRICE_MAP }
  delete noTransMap['currency:transmutation']
  delete noTransMap['currency:transmute']
  delete noTransMap['currency:orb-of-transmutation']
  const tw = findBestNaturalEntry(boots, 86, 'suffix', /提速尾流/, ['hunter'])
  const twSpec = resolveExplicitTargetSpec(dataset, boots, 86, {
    goalId: tw.modifier.goalId,
    modifierId: tw.modifier.id,
    minTierId: tw.tier.id,
    affixType: 'suffix'
  }, noTransMap)
  const altRes = computeExactMagicAltAug({
    dataset,
    base: boots,
    itemLevel: 86,
    variant: { kind: 'influenced', influences: ['hunter'], fracturedTierId: null, implicits: [] },
    targetSpecs: [twSpec],
    priceMap: noTransMap
  })
  assert.equal(altRes.valid, false, '缺少蜕变石时 computeExactMagicAltAug 必须返回 valid: false 以对齐 MC 执行器')
  assert.ok(altRes.missingPrices?.some((m) => m.resourceId === 'currency:transmutation'))

  // 2. 故意移除祝福石与母兽价格求解 G3a，验证 protections.missing 完整透传（绝不出现 plans=[] & unpriced=[]）
  const noBlessedMap = { ...PURE_PRICE_MAP }
  delete noBlessedMap['currency:blessed']
  delete noBlessedMap['currency:blessed-orb']
  const chaosRes = findBestNaturalEntry(boots, 86, 'suffix', /混沌抗性/)
  const coldRes = findBestNaturalEntry(boots, 86, 'suffix', /冰霜抗性/)
  const vms = findBestNaturalEntry(boots, 86, 'prefix', /移动速度[\s\S]*冰缓/)
  const lifeCraft = findBenchCraft(boots, 'prefix', /41.*45.*最大生命/)
  const g3aTargets = [
    { goalId: tw.modifier.goalId, modifierId: tw.modifier.id, minTierId: tw.tier.id, affixType: 'suffix' },
    { goalId: chaosRes.modifier.goalId, modifierId: chaosRes.modifier.id, minTierId: chaosRes.tier.id, affixType: 'suffix' },
    { goalId: coldRes.modifier.goalId, modifierId: coldRes.modifier.id, minTierId: coldRes.tier.id, affixType: 'suffix' },
    { goalId: vms.modifier.goalId, modifierId: vms.modifier.id, minTierId: vms.tier.id, affixType: 'prefix' },
    { goalId: lifeCraft.modifier.goalId, modifierId: lifeCraft.modifier.id, minTierId: lifeCraft.option.id, affixType: 'prefix', source: 'crafted' }
  ]
  const resMissing = await optimizeFinishedEquipment(
    { baseId: boots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g3aTargets },
    dataset,
    noBlessedMap,
    { dcRate: DC_RATE, includePolicy: true }
  )
  const missingIds = new Set(resMissing.unpriced.flatMap((u) => (u.missingPrices || []).map((m) => m.resourceId)))
  assert.ok(resMissing.unpriced.length > 0, '缺失祝福石与母兽时 unpriced 不可为空')
  assert.ok(missingIds.has('currency:blessed'), 'protections.missing 必须透传 currency:blessed')
  assert.ok(missingIds.has('beast:wild-bristle-matron'), 'protections.missing 必须透传 beast:wild-bristle-matron')

  // 3. 纯净 S31（含 vendor-fallback）求解 G3a 恢复可用且 MC 0 非法 100% 达标
  const resPure = await optimizeFinishedEquipment(
    { baseId: boots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g3aTargets },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  assert.ok(resPure.plans.length > 0, '纯净 S31 下 G3a 必须产出可行方案')
  const top = resPure.plans[0]
  assert.ok(top.expectedChaos / DC_RATE < 25, `G3a PURE 应落回 ~20D，实测 ${(top.expectedChaos / DC_RATE).toFixed(2)}D`)
  const specs = g3aTargets.map((t) => resolveExplicitTargetSpec(dataset, boots, 86, t, PURE_PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(top.policy, {
    dataset, base: boots, itemLevel: 86, variant: top.startingVariant, targetSpecs: specs, priceMap: PURE_PRICE_MAP, trials: 120, seed: 101
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
})

test('P0-2: G3b-elusive 双势力跨侧保护 + 加密崇高保词花园暴击补回闭环（1000次 MC 验真）', async () => {
  const tw = findBestNaturalEntry(boots, 86, 'suffix', /提速尾流/, ['hunter'])
  const elusive = findBestNaturalEntry(boots, 86, 'prefix', /灵巧/, ['redeemer'])
  const vmsChill = findBestNaturalEntry(boots, 86, 'prefix', /移动速度[\s\S]*冰缓/)
  const lifeCraft = findBenchCraft(boots, 'prefix', /41.*45.*最大生命/)
  const g3bElTargets = [
    { goalId: tw.modifier.goalId, modifierId: tw.modifier.id, minTierId: tw.tier.id, affixType: 'suffix' },
    { goalId: elusive.modifier.goalId, modifierId: elusive.modifier.id, minTierId: elusive.tier.id, affixType: 'prefix' },
    { goalId: vmsChill.modifier.goalId, modifierId: vmsChill.modifier.id, minTierId: vmsChill.tier.id, affixType: 'prefix' },
    { goalId: lifeCraft.modifier.goalId, modifierId: lifeCraft.modifier.id, minTierId: lifeCraft.option.id, affixType: 'prefix', source: 'crafted' }
  ]

  // 1. 单条隐匿移速（PURE & AUG）严禁出现洗毁灵巧的 veiled-chaos 非法方案
  for (const [label, map] of [['PURE', PURE_PRICE_MAP], ['AUG', AUG_PRICE_MAP]]) {
    const res = await optimizeFinishedEquipment(
      { baseId: boots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g3bElTargets },
      dataset,
      map,
      { dcRate: DC_RATE, includePolicy: true }
    )
    assert.ok(res.plans.length > 0, `G3b-elusive ${label} 必须有合法方案`)
    for (const p of res.plans) {
      if (p.policy?.kind === 'awakener-merge') {
        assert.notEqual(
          p.policy.postMergePolicy?.stage2?.mode,
          'locked-veiled-chaos',
          `G3b-elusive ${label} 严禁对非破裂跨侧灵巧调用 locked-veiled-chaos`
        )
      }
    }
    const top = res.plans[0]
    assert.equal(top.policy.kind, 'awakener-merge')
    assert.equal(top.policy.postMergePolicy.stage2.mode, 'locked-veiled-exalt-recover')
    const leg = validatePolicyLegality(top.policy, dataset, boots, 86, top.startingVariant)
    assert.equal(leg.legal, true, `静态校验应通过: ${leg.violations?.join('; ')}`)
    const specs = g3bElTargets.map((t) => resolveExplicitTargetSpec(dataset, boots, 86, t, map))
    const mc = simulatePolicyMonteCarlo(top.policy, {
      dataset, base: boots, itemLevel: 86, variant: top.startingVariant, targetSpecs: specs, priceMap: map, trials: 1000, seed: 202
    })
    assert.equal(mc.illegalCount, 0)
    assert.equal(mc.successRate, 1)
    const relErr = Math.abs(mc.meanChaos - top.expectedChaos) / top.expectedChaos
    assert.ok(relErr < 0.08, `G3b-elusive ${label} 解析与 1000 次 MC 误差应 <8%，实测 ${(relErr * 100).toFixed(2)}%`)
  }

  // 2. 3选1 任意隐匿移速匹配池（对应社区教程 85% 揭露口径）：AUG 期望落回 ~34~36 D 区间且 1000 次 MC 误差 <8%
  const v = { kind: 'influenced', influences: ['hunter', 'redeemer'], fracturedTierId: null, implicits: [] }
  const veiledMsEntries = eligibleModifierTiers(dataset, boots, 86, v, { prefixes: [], suffixes: [] }, { sources: ['veiled'], affixType: 'prefix' })
    .filter((e) => /移动速度/.test(e.tier.text || ''))
  assert.ok(veiledMsEntries.length >= 3, '应找到 3 条鞋子隐匿移速词缀')
  const poolReq = {
    baseId: boots.id,
    itemLevel: 86,
    variantMode: 'auto',
    explicitTargets: [
      { goalId: tw.modifier.goalId, modifierId: tw.modifier.id, minTierId: tw.tier.id, affixType: 'suffix', pinned: true },
      { goalId: elusive.modifier.goalId, modifierId: elusive.modifier.id, minTierId: elusive.tier.id, affixType: 'prefix', pinned: true },
      { goalId: lifeCraft.modifier.goalId, modifierId: lifeCraft.modifier.id, minTierId: lifeCraft.option.id, affixType: 'prefix', source: 'crafted', pinned: true },
      ...veiledMsEntries.slice(0, 3).map((e) => ({
        goalId: e.modifier.goalId,
        modifierId: e.modifier.id,
        minTierId: e.tier.id,
        affixType: 'prefix',
        poolId: 'veiled-ms-any',
        pinned: false
      }))
    ],
    targetPools: [{
      id: 'veiled-ms-any',
      side: 'prefix',
      label: '任意隐匿移速',
      targetCount: 3
    }]
  }
  const poolRes = await optimizeFinishedEquipment(poolReq, dataset, AUG_PRICE_MAP, { dcRate: DC_RATE, includePolicy: true })
  assert.ok(poolRes.plans.length > 0, 'G3b-elusive 任意隐匿移速池必须有合法方案')
  const poolTop = poolRes.plans[0]
  const poolDiv = poolTop.expectedChaos / DC_RATE
  assert.ok(poolDiv >= 28 && poolDiv <= 42, `G3b-elusive 任意移速池期望应落回 ~34-36D 区间，实测 ${poolDiv.toFixed(2)}D`)
  const mcPool = simulatePolicyMonteCarlo(poolTop.policy, {
    dataset,
    base: boots,
    itemLevel: 86,
    variant: poolTop.startingVariant,
    targetSpecs: [],
    goalSpec: poolTop.policy.postMergePolicy?.finish?.goalSpec || null,
    priceMap: AUG_PRICE_MAP,
    trials: 1000,
    seed: 203
  })
  assert.equal(mcPool.illegalCount, 0)
  assert.equal(mcPool.successRate, 1)
  const poolRelErr = Math.abs(mcPool.meanChaos - poolTop.expectedChaos) / poolTop.expectedChaos
  assert.ok(poolRelErr < 0.08, `G3b-elusive 任意移速池解析与 MC 误差应 <8%，实测 ${(poolRelErr * 100).toFixed(2)}%`)
})

test('P0-3: G7 古灵毕业靴恢复 47D/40D + 两步第二侧冲词严禁在第一侧需留工艺空位时用非定向崇高', async () => {
  const avoidAil = dataset.modifiers.find((m) => m.modifierProfileId === dragonBoots.modifierProfileId && m.source === 'essence' && m.affixType === 'suffix' && m.tiers.some((t) => /避免元素异常/.test(t.text || '')))
  const avoidTier = avoidAil.tiers.find((t) => /31.*35/.test(t.text || ''))
  const suppD = findBestNaturalEntry(dragonBoots, 86, 'suffix', /法术伤害压制/)
  const chaosD = findBestNaturalEntry(dragonBoots, 86, 'suffix', /混沌抗性/)
  const vmsD = findBestNaturalEntry(dragonBoots, 86, 'prefix', /移动速度[\s\S]*冰缓/)
  const lifeCraftD = findBenchCraft(dragonBoots, 'prefix', /41.*45.*最大生命/)
  const g7Targets = [
    { goalId: avoidAil.goalId, modifierId: avoidAil.id, minTierId: avoidTier.id, affixType: 'suffix' },
    { goalId: suppD.modifier.goalId, modifierId: suppD.modifier.id, minTierId: suppD.tier.id, affixType: 'suffix' },
    { goalId: chaosD.modifier.goalId, modifierId: chaosD.modifier.id, minTierId: chaosD.tier.id, affixType: 'suffix' },
    { goalId: vmsD.modifier.goalId, modifierId: vmsD.modifier.id, minTierId: vmsD.tier.id, affixType: 'prefix' },
    { goalId: lifeCraftD.modifier.goalId, modifierId: lifeCraftD.modifier.id, minTierId: lifeCraftD.option.id, affixType: 'prefix', source: 'crafted' }
  ]

  // 1. PURE 与 AUG 均 0 非法 100% 达标且告别 2439D 崩溃
  for (const [label, map, maxD] of [['PURE', PURE_PRICE_MAP, 55], ['AUG', AUG_PRICE_MAP, 45]]) {
    const res = await optimizeFinishedEquipment(
      { baseId: dragonBoots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g7Targets },
      dataset,
      map,
      { dcRate: DC_RATE, includePolicy: true }
    )
    assert.ok(res.plans.length > 0)
    const top = res.plans[0]
    assert.ok(top.expectedChaos / DC_RATE < maxD, `G7 ${label} 应低于 ${maxD}D，实测 ${(top.expectedChaos / DC_RATE).toFixed(2)}D`)
    const specs = g7Targets.map((t) => resolveExplicitTargetSpec(dataset, dragonBoots, 86, t, map))
    const mc = simulatePolicyMonteCarlo(top.policy, {
      dataset, base: dragonBoots, itemLevel: 86, variant: top.startingVariant, targetSpecs: specs, priceMap: map, trials: 200, seed: 303
    })
    assert.equal(mc.illegalCount, 0)
    assert.equal(mc.successRate, 1)
  }

  // 2. 强制去掉祝福石与母兽迫使走「先做前缀(留工艺生命空位)+古灵两步后缀」：严禁选用非定向崇高/秽生崇高！
  const forcedNoLockMap = { ...PURE_PRICE_MAP }
  delete forcedNoLockMap['currency:blessed']
  delete forcedNoLockMap['currency:blessed-orb']
  const resFallback = await optimizeFinishedEquipment(
    { baseId: dragonBoots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g7Targets },
    dataset,
    forcedNoLockMap,
    { dcRate: DC_RATE, includePolicy: true }
  )
  for (const p of resFallback.plans) {
    const s2 = p.policy?.postFracturePolicy?.stage2 || p.policy?.stage2
    if (s2?.mode === 'two-step-second-side' && s2.step2b?.kind === 'slam') {
      assert.equal(
        s2.step2b.slamKind,
        'eldritch-exalted',
        `第一侧需留工艺空位时严禁使用非定向 ${s2.step2b.slamKind}`
      )
    }
  }
  if (resFallback.plans.length > 0) {
    const topFb = resFallback.plans[0]
    const specsFb = g7Targets.map((t) => resolveExplicitTargetSpec(dataset, dragonBoots, 86, t, forcedNoLockMap))
    const mcFb = simulatePolicyMonteCarlo(topFb.policy, {
      dataset, base: dragonBoots, itemLevel: 86, variant: topFb.startingVariant, targetSpecs: specsFb, priceMap: forcedNoLockMap, trials: 10, seed: 304
    })
    assert.equal(mcFb.illegalCount, 0)
    assert.equal(mcFb.successRate, 1)
  }
})

test('P1-1: G3b-onslaught 荒野鬃毛母兽覆盖 2+1 满后缀 + 觉醒加密混沌修复（1000次 MC 验真）', async () => {
  const tw = findBestNaturalEntry(boots, 86, 'suffix', /提速尾流/, ['hunter'])
  const ons = findBestNaturalEntry(boots, 86, 'suffix', /击败.*猛攻/, ['redeemer'])
  const vms = findBestNaturalEntry(boots, 86, 'prefix', /移动速度[\s\S]*冰缓/)
  const lifeCraft = findBenchCraft(boots, 'prefix', /41.*45.*最大生命/)
  const targets = [
    { goalId: tw.modifier.goalId, modifierId: tw.modifier.id, minTierId: tw.tier.id, affixType: 'suffix' },
    { goalId: ons.modifier.goalId, modifierId: ons.modifier.id, minTierId: ons.tier.id, affixType: 'suffix' },
    { goalId: vms.modifier.goalId, modifierId: vms.modifier.id, minTierId: vms.tier.id, affixType: 'prefix' },
    { goalId: lifeCraft.modifier.goalId, modifierId: lifeCraft.modifier.id, minTierId: lifeCraft.option.id, affixType: 'prefix', source: 'crafted' }
  ]

  // AUG（有母兽）：觉醒合装合法击败点金硬洗，且动态锁严格区分 2词态(2D局部锁) vs 满3词态(母兽)
  const resAug = await optimizeFinishedEquipment(
    { baseId: boots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
    dataset,
    AUG_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  const topAug = resAug.plans[0]
  assert.equal(topAug.startingVariant.acquisitionMode, 'awakener-merge', 'G3b-onslaught AUG Top-1 必须为觉醒合装')
  const dyn = topAug.policy.postMergePolicy.stage2.dynamicLockByFirstCount
  assert.ok(dyn, '必须启用动态两态锁')
  assert.equal(dyn.lowLockMetaId, 'lock-2-suffixes', '2 后缀态严禁调用母兽，必须用 2D 局部锁')
  assert.equal(dyn.fullLockKind, 'matron-lock', '满 3 后缀态（2目标+1杂）应自动切换至荒野鬃毛母兽')
  assert.ok(topAug.expectedChaos / DC_RATE < 18, `G3b-onslaught AUG 期望应低于 18D，实测 ${(topAug.expectedChaos / DC_RATE).toFixed(2)}D`)

  const specsAug = targets.map((t) => resolveExplicitTargetSpec(dataset, boots, 86, t, AUG_PRICE_MAP))
  const mcAug = simulatePolicyMonteCarlo(topAug.policy, {
    dataset, base: boots, itemLevel: 86, variant: topAug.startingVariant, targetSpecs: specsAug, priceMap: AUG_PRICE_MAP, trials: 1000, seed: 404
  })
  assert.equal(mcAug.illegalCount, 0)
  assert.equal(mcAug.successRate, 1)
  const errAug = Math.abs(mcAug.meanChaos - topAug.expectedChaos) / topAug.expectedChaos
  assert.ok(errAug < 0.08, `G3b-onslaught AUG 解析与 1000 次 MC 误差应 <8%，实测 ${(errAug * 100).toFixed(2)}%`)

  // PURE（无母兽，仅基础通货回退）：同样 0 非法 100% 且误差 <8%
  const resPure = await optimizeFinishedEquipment(
    { baseId: boots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: targets },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  const topPure = resPure.plans[0]
  assert.equal(topPure.startingVariant.acquisitionMode, 'awakener-merge')
  const specsPure = targets.map((t) => resolveExplicitTargetSpec(dataset, boots, 86, t, PURE_PRICE_MAP))
  const mcPure = simulatePolicyMonteCarlo(topPure.policy, {
    dataset, base: boots, itemLevel: 86, variant: topPure.startingVariant, targetSpecs: specsPure, priceMap: PURE_PRICE_MAP, trials: 1000, seed: 405
  })
  assert.equal(mcPure.illegalCount, 0)
  assert.equal(mcPure.successRate, 1)
  const errPure = Math.abs(mcPure.meanChaos - topPure.expectedChaos) / topPure.expectedChaos
  assert.ok(errPure < 0.08, `G3b-onslaught PURE 解析与 1000 次 MC 误差应 <8%，实测 ${(errPure * 100).toFixed(2)}%`)
})

test('P1-2: G4 自破 + 混合破裂重铸顶层 validatePolicyLegality 与 simulatePolicyMonteCarlo 一次通过', async () => {
  const fireBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*火焰伤害/)
  const coldBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*冰霜伤害/)
  const lightBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*闪电伤害/)
  const iasBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击速度加快/)
  const critBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击基础暴击率|暴击率提高/)
  const ddCraft = findBenchCraft(spineBow, 'suffix', /双倍伤害/)
  const g4Targets = [
    { goalId: fireBow.modifier.goalId, modifierId: fireBow.modifier.id, minTierId: fireBow.tier.id, affixType: 'prefix' },
    { goalId: coldBow.modifier.goalId, modifierId: coldBow.modifier.id, minTierId: coldBow.tier.id, affixType: 'prefix' },
    { goalId: lightBow.modifier.goalId, modifierId: lightBow.modifier.id, minTierId: lightBow.tier.id, affixType: 'prefix' },
    { goalId: iasBow.modifier.goalId, modifierId: iasBow.modifier.id, minTierId: iasBow.tier.id, affixType: 'suffix' },
    { goalId: critBow.modifier.goalId, modifierId: critBow.modifier.id, minTierId: critBow.tier.id, affixType: 'suffix' },
    { goalId: ddCraft.modifier.goalId, modifierId: ddCraft.modifier.id, minTierId: ddCraft.option.id, affixType: 'suffix', source: 'crafted' }
  ]

  const res = await optimizeFinishedEquipment(
    { baseId: spineBow.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g4Targets },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  const hybridPlan = res.plans.find((p) => p.policy?.kind === 'self-fracture' && p.policy?.postFracturePolicy?.stage1Policy?.kind === 'recombine-hybrid-fractured')
  assert.ok(hybridPlan, 'G4 应包含自破 + 混合破裂重铸候选方案')

  const leg = validatePolicyLegality(hybridPlan.policy, dataset, spineBow, 86, hybridPlan.startingVariant)
  assert.equal(leg.legal, true, `自破+混合重铸顶层静态校验不应误杀: ${leg.violations?.join('; ')}`)

  const specs = g4Targets.map((t) => resolveExplicitTargetSpec(dataset, spineBow, 86, t, PURE_PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(hybridPlan.policy, {
    dataset, base: spineBow, itemLevel: 86, variant: hybridPlan.startingVariant, targetSpecs: specs, priceMap: PURE_PRICE_MAP, trials: 15, seed: 505
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
})

test('P1-3: G1-std 未满第一侧零砖花园暴击增删（2D局部锁 + 同标签挡组）显著降本且 MC 精准', async () => {
  const allGem = findBestNaturalEntry(amulet, 82, 'prefix', /所有主动技能石等级/)
  const fireGem = findBestNaturalEntry(amulet, 82, 'prefix', /所有火焰主动技能石等级/)
  const critM = findBestNaturalEntry(amulet, 82, 'suffix', /全域暴击伤害加成/)
  const manaCost = findBenchCraft(amulet, 'prefix', /非吟唱技能的总魔力消耗/)
  const targets = [
    { goalId: allGem.modifier.goalId, modifierId: allGem.modifier.id, minTierId: allGem.tier.id, affixType: 'prefix' },
    { goalId: fireGem.modifier.goalId, modifierId: fireGem.modifier.id, minTierId: fireGem.tier.id, affixType: 'prefix' },
    { goalId: critM.modifier.goalId, modifierId: critM.modifier.id, minTierId: critM.tier.id, affixType: 'suffix' },
    { goalId: manaCost.modifier.goalId, modifierId: manaCost.modifier.id, minTierId: manaCost.option.id, affixType: 'prefix', source: 'crafted' }
  ]

  const res = await optimizeFinishedEquipment(
    { baseId: amulet.id, itemLevel: 82, variantMode: 'auto', explicitTargets: targets },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  const augPlan = res.plans.find((p) => p.policy?.stage2?.mode === 'locked-harvest-aug')
  assert.ok(augPlan, 'G1-std 必须生成 2D 局部锁 + 花园暴击先加后删方案')
  assert.equal(augPlan.policy.stage2.lockMetaId, 'lock-2-prefixes')
  assert.equal(augPlan.policy.stage2.keepBlockerGroups, true)
  assert.ok(augPlan.expectedChaos / DC_RATE < 95, `G1-std 锁前暴击增删分支应大幅低于旧版 116.7D，实测 ${(augPlan.expectedChaos / DC_RATE).toFixed(2)}D`)

  const leg = validatePolicyLegality(augPlan.policy, dataset, amulet, 82, augPlan.startingVariant)
  assert.equal(leg.legal, true)

  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, amulet, 82, t, PURE_PRICE_MAP))
  const mc = simulatePolicyMonteCarlo(augPlan.policy, {
    dataset, base: amulet, itemLevel: 82, variant: augPlan.startingVariant, targetSpecs: specs, priceMap: PURE_PRICE_MAP, trials: 300, seed: 606
  })
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(mc.meanChaos - augPlan.expectedChaos) / augPlan.expectedChaos
  assert.ok(relErr < 0.08, `G1-std 暴击增删挡组解析与 MC 误差应 <8%，实测 ${(relErr * 100).toFixed(2)}%`)
})

test('P2-1: 重铸台底材胚子消耗与估价提示 + 锁定同侧破裂底跨变体省钱提示', async () => {
  // 1. G6 暮光法衣重铸台方案返回 baseHint（默认估价时 isBaseFallback=true，手填后 false）
  const esPct = findBestNaturalEntry(twilightRegalia, 86, 'prefix', /能量护盾提高/)
  const esFlat = findBestNaturalEntry(twilightRegalia, 86, 'prefix', /最大能量护盾/)
  const esHyb = findBestNaturalEntry(twilightRegalia, 86, 'prefix', /晕眩回复/)
  const intMod = findBestNaturalEntry(twilightRegalia, 86, 'suffix', /智慧/)
  const chaosMod = findBestNaturalEntry(twilightRegalia, 86, 'suffix', /混沌抗性/)
  const dualResCraft = findBenchCraft(twilightRegalia, 'suffix', /火焰与混沌抗性/)
  const g6Targets = [
    { goalId: esPct.modifier.goalId, modifierId: esPct.modifier.id, minTierId: esPct.tier.id, affixType: 'prefix' },
    { goalId: esFlat.modifier.goalId, modifierId: esFlat.modifier.id, minTierId: esFlat.tier.id, affixType: 'prefix' },
    { goalId: esHyb.modifier.goalId, modifierId: esHyb.modifier.id, minTierId: esHyb.tier.id, affixType: 'prefix' },
    { goalId: intMod.modifier.goalId, modifierId: intMod.modifier.id, minTierId: intMod.tier.id, affixType: 'suffix' },
    { goalId: chaosMod.modifier.goalId, modifierId: chaosMod.modifier.id, minTierId: chaosMod.tier.id, affixType: 'suffix' },
    { goalId: dualResCraft.modifier.goalId, modifierId: dualResCraft.modifier.id, minTierId: dualResCraft.option.id, affixType: 'suffix', source: 'crafted' }
  ]
  const resG6Default = await optimizeFinishedEquipment(
    { baseId: twilightRegalia.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g6Targets },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  const recombPlan = resG6Default.plans.find((p) => p.recombinatorFee)
  assert.ok(recombPlan?.recombinatorFee?.baseHint, '重铸台方案必须返回胚子件数与估价提示 baseHint')
  assert.equal(recombPlan.recombinatorFee.isBaseFallback, true)
  assert.match(recombPlan.recombinatorFee.baseHint, /件胚子/)
  assert.match(recombPlan.recombinatorFee.baseHint, /默认估价/)

  const resG6Override = await optimizeFinishedEquipment(
    { baseId: twilightRegalia.id, itemLevel: 86, variantMode: 'auto', explicitTargets: g6Targets, baseCostOverrides: { cleanBaseChaos: 40 } },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  const recombPlanOv = resG6Override.plans.find((p) => p.recombinatorFee)
  assert.ok(recombPlanOv?.recombinatorFee?.baseHint)
  assert.equal(recombPlanOv.recombinatorFee.isBaseFallback, false)
  assert.match(recombPlanOv.recombinatorFee.baseHint, /40 C\/件实价计入/)

  // 2. G4 锁定同侧破裂 T1 火点伤底材 -> 返回 variantSwitchHint 建议切回自动寻优
  const fireBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*火焰伤害/)
  const coldBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*冰霜伤害/)
  const lightBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*闪电伤害/)
  const iasBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击速度加快/)
  const critBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击基础暴击率|暴击率提高/)
  const ddCraft = findBenchCraft(spineBow, 'suffix', /双倍伤害/)
  const g4Targets = [
    { goalId: fireBow.modifier.goalId, modifierId: fireBow.modifier.id, minTierId: fireBow.tier.id, affixType: 'prefix' },
    { goalId: coldBow.modifier.goalId, modifierId: coldBow.modifier.id, minTierId: coldBow.tier.id, affixType: 'prefix' },
    { goalId: lightBow.modifier.goalId, modifierId: lightBow.modifier.id, minTierId: lightBow.tier.id, affixType: 'prefix' },
    { goalId: iasBow.modifier.goalId, modifierId: iasBow.modifier.id, minTierId: iasBow.tier.id, affixType: 'suffix' },
    { goalId: critBow.modifier.goalId, modifierId: critBow.modifier.id, minTierId: critBow.tier.id, affixType: 'suffix' },
    { goalId: ddCraft.modifier.goalId, modifierId: ddCraft.modifier.id, minTierId: ddCraft.option.id, affixType: 'suffix', source: 'crafted' }
  ]
  const resLockedFrac = await optimizeFinishedEquipment(
    {
      baseId: spineBow.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'fractured', influences: [], fracturedTierId: fireBow.tier.id, implicits: [] },
      explicitTargets: g4Targets
    },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  assert.ok(resLockedFrac.variantSwitchHint, '锁定高价同侧破裂底材时必须返回跨变体省钱提示 variantSwitchHint')
  assert.equal(resLockedFrac.variantSwitchHint.kind, 'locked-fractured-vs-auto')
  assert.equal(resLockedFrac.variantSwitchHint.recommendedMode, 'auto')
  assert.ok(resLockedFrac.variantSwitchHint.savingsChaos > DC_RATE * 100, 'G4 锁定破裂火点伤改用自动寻优应提示省超百 D')
})

test('红队 P0-1：双势力觉醒合装同侧（尾流+猛攻）+ 同侧第 3 词在常规与 Match-Pool 下绝不洗毁双势力，且 validatePolicyLegality 严拒破坏性重铸', async () => {
  const tailwind = findBestNaturalEntry(dragonBoots, 86, 'suffix', /提速尾流/, ['hunter'])
  const onslaught = findBestNaturalEntry(dragonBoots, 86, 'suffix', /击败.*猛攻/, ['redeemer'])
  const fireRes = findBestNaturalEntry(dragonBoots, 86, 'suffix', /火焰抗性/)
  const coldRes = findBestNaturalEntry(dragonBoots, 86, 'suffix', /冰霜抗性/)
  const dexMod = findBestNaturalEntry(dragonBoots, 86, 'suffix', /敏捷/)
  const veiledMsChill = findBestNaturalEntry(dragonBoots, 86, 'prefix', /移动速度[\s\S]*冰缓/)
  const lifeCraft = findBenchCraft(dragonBoots, 'prefix', /41.*45.*最大生命/)
  const regDualVariant = { kind: 'influenced', influences: ['hunter', 'redeemer'], fracturedTierId: null, implicits: [] }

  // 1) 常规路径：同侧尾流 + 猛攻 + 敏捷 + 隐匿移速 + 工艺生命
  const regularTargets = [
    { goalId: tailwind.modifier.goalId, modifierId: tailwind.modifier.id, minTierId: tailwind.tier.id, affixType: 'suffix' },
    { goalId: onslaught.modifier.goalId, modifierId: onslaught.modifier.id, minTierId: onslaught.tier.id, affixType: 'suffix' },
    { goalId: dexMod.modifier.goalId, modifierId: dexMod.modifier.id, minTierId: dexMod.tier.id, affixType: 'suffix' },
    { goalId: veiledMsChill.modifier.goalId, modifierId: veiledMsChill.modifier.id, minTierId: veiledMsChill.tier.id, affixType: 'prefix' },
    { goalId: lifeCraft.modifier.goalId, modifierId: lifeCraft.modifier.id, minTierId: lifeCraft.option.id, affixType: 'prefix', source: 'crafted' }
  ]
  const regRes = await optimizeFinishedEquipment(
    { baseId: dragonBoots.id, itemLevel: 86, variantMode: 'auto', explicitTargets: regularTargets },
    dataset,
    AUG_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  for (const plan of regRes.plans) {
    const leg = validatePolicyLegality(plan.policy, dataset, dragonBoots, 86, plan.startingVariant)
    assert.equal(leg.legal, true, `常规同侧双势力方案不得违规: ${leg.violations.join('; ')}`)
    if (plan.policy?.kind === 'awakener-merge') {
      const s1Kind = plan.policy.postMergePolicy?.stage1Policy?.kind
      assert.notEqual(s1Kind, 'joint-roll', '严禁觉醒合装后对同侧执行 joint-roll 洗毁双势力词缀')
      assert.notEqual(s1Kind, 'alt-aug-regal', '严禁觉醒合装后对同侧执行 alt-aug-regal 洗毁双势力词缀')
      assert.notEqual(s1Kind, 'same-side-veiled', '严禁觉醒合装后对同侧执行无锁 same-side-veiled 洗毁双势力词缀')
    }
  }

  // 2) Match-Pool 路径：同侧尾流必选 + 猛攻必选 + [火抗/冰抗 2选1] + 隐匿移速
  const poolTargets = [
    { goalId: tailwind.modifier.goalId, modifierId: tailwind.modifier.id, minTierId: tailwind.tier.id, affixType: 'suffix', pinned: true },
    { goalId: onslaught.modifier.goalId, modifierId: onslaught.modifier.id, minTierId: onslaught.tier.id, affixType: 'suffix', pinned: true },
    { goalId: fireRes.modifier.goalId, modifierId: fireRes.modifier.id, minTierId: fireRes.tier.id, affixType: 'suffix', poolId: 'res-pool', pinned: false },
    { goalId: coldRes.modifier.goalId, modifierId: coldRes.modifier.id, minTierId: coldRes.tier.id, affixType: 'suffix', poolId: 'res-pool', pinned: false },
    { goalId: veiledMsChill.modifier.goalId, modifierId: veiledMsChill.modifier.id, minTierId: veiledMsChill.tier.id, affixType: 'prefix', pinned: true }
  ]
  const poolRes = await optimizeFinishedEquipment(
    {
      baseId: dragonBoots.id,
      itemLevel: 86,
      variantMode: 'auto',
      explicitTargets: poolTargets,
      targetPools: [{ id: 'res-pool', side: 'suffix', label: '火冰抗2选1', targetCount: 3 }]
    },
    dataset,
    AUG_PRICE_MAP,
    { dcRate: DC_RATE, includePolicy: true }
  )
  assert.equal(poolRes.isPoolMode, true)
  for (const plan of poolRes.plans) {
    const leg = validatePolicyLegality(plan.policy, dataset, dragonBoots, 86, plan.startingVariant)
    assert.equal(leg.legal, true, `Match-Pool 同侧双势力方案不得违规: ${leg.violations.join('; ')}`)
    if (plan.policy?.kind === 'awakener-merge') {
      const s1Kind = plan.policy.postMergePolicy?.stage1Policy?.kind
      assert.notEqual(s1Kind, 'joint-roll', 'Match-Pool 觉醒合装后严禁接 joint-roll')
      assert.notEqual(s1Kind, 'alt-aug-regal', 'Match-Pool 觉醒合装后严禁接 alt-aug-regal')
      assert.notEqual(s1Kind, 'same-side-veiled', 'Match-Pool 觉醒合装后严禁接无锁 same-side-veiled')
    }
  }

  // 3) validatePolicyLegality 负例拦截：觉醒合装后接 joint-roll / alt-aug-regal / 无锁 same-side-veiled 必须全部判非法
  const recSpec = resolveExplicitTargetSpec(dataset, dragonBoots, 86, regularTargets[0], AUG_PRICE_MAP)
  const donSpec = resolveExplicitTargetSpec(dataset, dragonBoots, 86, regularTargets[1], AUG_PRICE_MAP)

  const illegalJointAfterAwakener = {
    kind: 'awakener-merge',
    recSpec,
    donSpec,
    stage0Costs: [],
    postMergePolicy: {
      kind: 'two-side-staged',
      stage1Policy: { kind: 'joint-roll', method: 'alch-scour', targetSpecs: [recSpec] },
      stage2: { mode: 'locked-veiled-chaos', lockKind: 'bench-lock', firstSide: 'suffix', secondSide: 'prefix' }
    }
  }
  const legJoint = validatePolicyLegality(illegalJointAfterAwakener, dataset, dragonBoots, 86, regDualVariant)
  assert.equal(legJoint.legal, false, 'awakener-merge 后接 joint-roll 必须被静态校验拦截')
  assert.ok(legJoint.violations.length > 0)

  const illegalUnlockedVeiledAfterAwakener = {
    kind: 'awakener-merge',
    recSpec,
    donSpec,
    stage0Costs: [],
    postMergePolicy: {
      kind: 'two-side-staged',
      stage1Policy: { kind: 'same-side-veiled', targetSide: 'suffix', lockKind: 'none', lockMetaId: null },
      stage2: { mode: 'locked-veiled-chaos', lockKind: 'bench-lock', firstSide: 'suffix', secondSide: 'prefix' }
    }
  }
  const legVeiled = validatePolicyLegality(illegalUnlockedVeiledAfterAwakener, dataset, dragonBoots, 86, regDualVariant)
  assert.equal(legVeiled.legal, false, 'awakener-merge 后接无锁 same-side-veiled 必须被静态校验拦截')
  assert.ok(legVeiled.violations.length > 0)

  const illegalAltAugAfterAwakener = {
    kind: 'awakener-merge',
    recSpec,
    donSpec,
    stage0Costs: [],
    postMergePolicy: { kind: 'alt-aug-regal', targetSpecs: [recSpec] }
  }
  const legAlt = validatePolicyLegality(illegalAltAugAfterAwakener, dataset, dragonBoots, 86, regDualVariant)
  assert.equal(legAlt.legal, false, 'awakener-merge 后直接接 alt-aug-regal 必须被静态校验拦截')
  assert.ok(legAlt.violations.length > 0)

  // 4) 二轮红队 P1：跨侧双势力觉醒合装（后缀尾流 + 前缀灵巧）严禁放行任何会清空/破坏对侧的 stage2.mode，仅白名单放行 locked-veiled-exalt-recover
  const elusive = findBestNaturalEntry(dragonBoots, 86, 'prefix', /灵巧/, ['redeemer'])
  const crossDonSpec = resolveExplicitTargetSpec(
    dataset,
    dragonBoots,
    86,
    { goalId: elusive.modifier.goalId, modifierId: elusive.modifier.id, minTierId: elusive.tier.id, affixType: 'prefix' },
    AUG_PRICE_MAP
  )
  const destructiveCrossSideModes = [
    'locked-veiled-chaos',
    'locked-harvest',
    'locked-veiled-exalt',
    'locked-harvest-aug',
    'two-step-second-side',
    'eldritch-chaos',
    'eldritch-mdp'
  ]
  for (const badMode of destructiveCrossSideModes) {
    const illegalCrossPolicy = {
      kind: 'awakener-merge',
      recSpec,
      donSpec: crossDonSpec,
      stage0Costs: [],
      postMergePolicy: {
        kind: 'two-side-staged',
        stage1Policy: null,
        stage2: {
          mode: badMode,
          lockKind: 'bench-lock',
          firstSide: 'suffix',
          secondSide: 'prefix'
        }
      }
    }
    const legCross = validatePolicyLegality(illegalCrossPolicy, dataset, dragonBoots, 86, regDualVariant)
    assert.equal(legCross.legal, false, `跨侧觉醒合装后使用 ${badMode} 必须被静态校验严拒`)
    assert.ok(legCross.violations.length > 0, `${badMode} 必须输出明确违规原因`)
  }

  const safeCrossPolicy = {
    kind: 'awakener-merge',
    recSpec,
    donSpec: crossDonSpec,
    stage0Costs: [],
    postMergePolicy: {
      kind: 'two-side-staged',
      stage1Policy: null,
      stage2: {
        mode: 'locked-veiled-exalt-recover',
        lockKind: 'bench-lock',
        firstSide: 'suffix',
        secondSide: 'prefix'
      }
    }
  }
  const legSafeCross = validatePolicyLegality(safeCrossPolicy, dataset, dragonBoots, 86, regDualVariant)
  assert.equal(legSafeCross.legal, true, `跨侧觉醒合装使用保词恢复通道 locked-veiled-exalt-recover 必须放行: ${legSafeCross.violations.join('; ')}`)
})

test('红队 P1-1 & P2-1：仅含 fixed-chaos 降级快照不误注 vendor-fallback，且国际服提示文案按 serverId 区分', () => {
  const degradedOnlyFixedChaos = [
    { resourceId: 'currency:chaos', itemName: '混沌石', chaosValue: 1, valid: true, source: 'fixed-chaos' }
  ]
  const appended = appendVendorFallbackRecords(degradedOnlyFixedChaos, {})
  assert.equal(appended.length, 1, '仅含 fixed-chaos 混沌石基准时不得误注入 13 条 vendor-fallback')
  assert.equal(appended[0].resourceId, 'currency:chaos')

  const ctx = buildPlanPricingContext({ records: degradedOnlyFixedChaos, overrides: {}, isolated: false })
  assert.equal(ctx.priceMap['currency:blessed'], undefined, '仅含 fixed-chaos 时 buildPlanPricingContext 不得误注 currency:blessed')
  assert.equal(ctx.priceMap['currency:alchemy'], undefined)

  // 有真实盘口时，按 serverId 区分提示文案
  const marketRecords = [
    { resourceId: 'currency:chaos', itemName: '混沌石', chaosValue: 1, valid: true, source: 'fixed-chaos' },
    { resourceId: 'currency:divine', itemName: '神圣石', chaosValue: 350, valid: true, source: 'remote' }
  ]
  const cnRecs = appendVendorFallbackRecords(marketRecords, {}, { serverId: 'cn' })
  const cnBlessed = cnRecs.find((r) => r.resourceId === 'currency:blessed')
  assert.equal(cnBlessed?.source, 'vendor-fallback')
  assert.match(cnBlessed?.warning || '', /浮士德盘口/)

  const intlRecs = appendVendorFallbackRecords(marketRecords, {}, { serverId: 'international' })
  const intlBlessed = intlRecs.find((r) => r.resourceId === 'currency:blessed')
  assert.equal(intlBlessed?.source, 'vendor-fallback')
  assert.doesNotMatch(intlBlessed?.warning || '', /浮士德盘口/, '国际服 vendor-fallback 不得出现「浮士德盘口」')
  assert.match(intlBlessed?.warning || '', /国际服市场/)
})

test('红队 P1-2：Match-Pool 路径下锁定高价破裂底材同样输出 variantSwitchHint 跨变体省钱提示', async () => {
  const fireBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*火焰伤害/)
  const coldBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*冰霜伤害/)
  const lightBow = findBestNaturalEntry(spineBow, 86, 'prefix', /该装备附加.*闪电伤害/)
  const iasBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击速度加快/)
  const critBow = findBestNaturalEntry(spineBow, 86, 'suffix', /攻击基础暴击率|暴击率提高/)
  const critMultiBow = findBestNaturalEntry(spineBow, 86, 'suffix', /暴击伤害加成/)

  const poolTargets = [
    { goalId: fireBow.modifier.goalId, modifierId: fireBow.modifier.id, minTierId: fireBow.tier.id, affixType: 'prefix', pinned: true },
    { goalId: coldBow.modifier.goalId, modifierId: coldBow.modifier.id, minTierId: coldBow.tier.id, affixType: 'prefix', pinned: true },
    { goalId: lightBow.modifier.goalId, modifierId: lightBow.modifier.id, minTierId: lightBow.tier.id, affixType: 'prefix', pinned: true },
    { goalId: iasBow.modifier.goalId, modifierId: iasBow.modifier.id, minTierId: iasBow.tier.id, affixType: 'suffix', poolId: 'bow-suf-pool', pinned: false },
    { goalId: critBow.modifier.goalId, modifierId: critBow.modifier.id, minTierId: critBow.tier.id, affixType: 'suffix', poolId: 'bow-suf-pool', pinned: false },
    { goalId: critMultiBow.modifier.goalId, modifierId: critMultiBow.modifier.id, minTierId: critMultiBow.tier.id, affixType: 'suffix', poolId: 'bow-suf-pool', pinned: false }
  ]

  const resPoolLocked = await optimizeFinishedEquipment(
    {
      baseId: spineBow.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'fractured', influences: [], fracturedTierId: fireBow.tier.id, implicits: [] },
      explicitTargets: poolTargets,
      targetPools: [{ id: 'bow-suf-pool', side: 'suffix', label: '后缀3选2', targetCount: 2 }]
    },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  const resPoolAuto = await optimizeFinishedEquipment(
    {
      baseId: spineBow.id,
      itemLevel: 86,
      variantMode: 'auto',
      explicitTargets: poolTargets,
      targetPools: [{ id: 'bow-suf-pool', side: 'suffix', label: '后缀3选2', targetCount: 2 }]
    },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  assert.equal(resPoolLocked.isPoolMode, true)
  assert.ok(resPoolLocked.plans.length > 0)
  assert.ok(resPoolAuto.plans.length > 0)
  assert.ok(resPoolLocked.variantSwitchHint, 'Match-Pool 模式下锁定破裂火点伤底材同样必须输出 variantSwitchHint')
  assert.equal(resPoolLocked.variantSwitchHint.kind, 'locked-fractured-vs-auto')
  assert.equal(resPoolLocked.variantSwitchHint.recommendedMode, 'auto')
  assert.ok(resPoolLocked.variantSwitchHint.savingsChaos > DC_RATE * 50, `应提示显著省钱，实际 savings=${resPoolLocked.variantSwitchHint.savingsChaos}`)

  // 二轮红队 P2：autoEstimatedChaos 必须严格对齐真实 auto Top-1 口径，绝不出现 10 倍虚假低估误导用户
  const realAutoChaos = resPoolAuto.plans[0].expectedChaos
  const estRatio = resPoolLocked.variantSwitchHint.autoEstimatedChaos / realAutoChaos
  assert.ok(
    estRatio >= 0.85 && estRatio <= 1.25,
    `Match-Pool 跨变体提示预估价 (${(resPoolLocked.variantSwitchHint.autoEstimatedChaos / DC_RATE).toFixed(1)}D) 必须紧贴真实 auto Top-1 (${(realAutoChaos / DC_RATE).toFixed(1)}D)，实测比值=${estRatio.toFixed(3)}`
  )

  // 反向边界：当锁定廉价单侧破裂底本身已经很便宜（自动寻优无法显著省钱）时，绝不误弹 variantSwitchHint
  const cheapPoolTargets = [
    { goalId: fireBow.modifier.goalId, modifierId: fireBow.modifier.id, minTierId: fireBow.tier.id, affixType: 'prefix', pinned: true },
    { goalId: iasBow.modifier.goalId, modifierId: iasBow.modifier.id, minTierId: iasBow.tier.id, affixType: 'suffix', poolId: 'cheap-suf', pinned: false },
    { goalId: critBow.modifier.goalId, modifierId: critBow.modifier.id, minTierId: critBow.tier.id, affixType: 'suffix', poolId: 'cheap-suf', pinned: false }
  ]
  const resCheapLocked = await optimizeFinishedEquipment(
    {
      baseId: spineBow.id,
      itemLevel: 86,
      variantMode: 'locked',
      variant: { kind: 'fractured', influences: [], fracturedTierId: fireBow.tier.id, implicits: [] },
      explicitTargets: cheapPoolTargets,
      targetPools: [{ id: 'cheap-suf', side: 'suffix', label: '后缀2选1', targetCount: 1 }]
    },
    dataset,
    PURE_PRICE_MAP,
    { dcRate: DC_RATE }
  )
  assert.equal(resCheapLocked.isPoolMode, true)
  assert.equal(resCheapLocked.variantSwitchHint, undefined, '锁定破裂底本身已显著优于/接近白底重铸时不得误弹 variantSwitchHint')
})
