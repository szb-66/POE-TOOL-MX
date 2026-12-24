import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { CraftingTaskManager } from '../electron/modules/crafting/taskManager.js'
import { parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import { simulatePolicyMonteCarlo, validatePolicyLegality } from '../electron/modules/crafting/planner/groundTruthEvaluator.js'
import { normalizeParsedTargetDraft } from '../src/domains/crafting/craftOptimizerStore.js'

const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

function buildCnS31PriceMap() {
  const map = {
    'currency:chaos': 1,
    'currency:divine': 355.775,
    'currency:exalted': 0.1214,
    'currency:foulborn-exalted': 88.9438,
    'currency:foulborn-regal': 0.5,
    'currency:foulborn-augmentation': 7.5,
    'currency:annulment': 6.46,
    'currency:alteration': 0.1458,
    'currency:augmentation': 0.125,
    'currency:transmutation': 1,
    'currency:regal': 0.25,
    'currency:alchemy': 1,
    'currency:scouring': 0.0405,
    'currency:blessed': 0.2,
    'currency:sacred': 35,
    'currency:fracturing': 2330.3262,
    'currency:veiled-chaos-orb': 64,
    'currency:veiled-exalted-orb': 3201.975,
    'currency:orb-of-dominance': 3735.6375,
    'currency:awakeners-orb': 525.5,
    'currency:orb-of-conflict': 1364.3971,
    'currency:eldritch-chaos': 90,
    'currency:eldritch-exalted': 21.06,
    'currency:eldritch-annulment': 124.0375,
    'currency:lesser-eldritch-ember': 1,
    'currency:greater-eldritch-ember': 3,
    'currency:grand-eldritch-ember': 10,
    'currency:exceptional-eldritch-ember': 55,
    'currency:lesser-eldritch-ichor': 0.6667,
    'currency:greater-eldritch-ichor': 3,
    'currency:grand-eldritch-ichor': 10,
    'currency:exceptional-eldritch-ichor': 55,
    'currency:crusader-exalted': 140,
    'currency:redeemer-exalted': 130,
    'currency:hunter-exalted': 210,
    'currency:warlord-exalted': 135,
    'resource:harvest:wild-crystallised-lifeforce': 0.0375,
    'resource:harvest:vivid-crystallised-lifeforce': 0.0549,
    'resource:harvest:primal-crystallised-lifeforce': 1,
    'resource:harvest:sacred-crystallised-lifeforce': 200,
    'resonator:primitive': 2,
    'resonator:potent': 8,
    'resonator:powerful': 25,
    'resonator:prime': 450
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          map[`essence:${tier.sourceItem.id}`] = t >= 8 ? 35 : t === 7 ? 7 : t === 6 ? 2.5 : 1
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in map)) {
          map[c.resourceId] = c.resourceId === 'fossil:faceted' ? 200 : 12
        }
      }
    }
  }
  return map
}

const cnPrices = buildCnS31PriceMap()

const CN_SACRED_CHAINMAIL_ILVL85 = [
  '物品类别: 胸甲',
  '稀 有 度: 稀有',
  '神圣 披风',
  '神圣锁甲',
  '--------',
  '护甲: 1000',
  '能量护盾: 200',
  '--------',
  '物品等级: 85',
  '--------',
  '法术伤害的暴击伤害加成 +23% (implicit)',
  '7% 攻击伤害格挡率 (implicit)',
  '--------',
  '9% 攻击伤害格挡率',
  '+375 护甲',
  '+78 最大能量护盾',
  '+173 最大生命',
  '+34% 混沌抗性',
  '+47% 冰霜抗性',
  '5% 额外物理伤害减免',
  '--------',
  '焚界者物品',
  '灭界者物品'
].join('\n')

test('国服 iLvl 85 神圣锁甲（带古灵隐式源文本、3 前缀含隐匿格挡 + 2 后缀抗性）端到端解析、Worker 求解与 1500 次 MC 真值校验', async () => {
  const parsed = parseFinishedItemTarget(dataset, CN_SACRED_CHAINMAIL_ILVL85)
  assert.equal(parsed.displayBaseName, '神圣锁甲')
  assert.equal(parsed.itemLevel, 85)
  assert.equal(parsed.variant.kind, 'eldritch')
  assert.equal(parsed.explicitTargets.length, 6)
  assert.ok(parsed.eldritchTargets.exarch, '应提取出焚界者古灵隐式')
  assert.ok(parsed.eldritchTargets.eater, '应提取出灭界者古灵隐式')

  const draft = normalizeParsedTargetDraft(parsed, CN_SACRED_CHAINMAIL_ILVL85)
  for (const t of draft.explicitTargets) {
    if (t.text.includes('物理伤害减免')) t.enabled = false
  }
  if (draft.eldritchTargets.exarch) draft.eldritchTargets.exarch.enabled = false
  if (draft.eldritchTargets.eater) draft.eldritchTargets.eater.enabled = false

  const activeExplicit = draft.explicitTargets.filter((t) => t.enabled !== false)
  assert.equal(activeExplicit.length, 5)
  assert.equal(activeExplicit.filter((t) => t.affixType === 'prefix').length, 3)
  assert.equal(activeExplicit.filter((t) => t.affixType === 'suffix').length, 2)

  const request = {
    mode: 'finished-item',
    baseId: draft.baseId,
    itemLevel: 85,
    variantMode: draft.variantMode,
    variant: draft.variant,
    explicitTargets: activeExplicit,
    eldritchTargets: { exarch: null, eater: null },
    baseCostOverrides: {}
  }

  // 1. Direct solver with executable policy
  const result = await optimizeFinishedEquipment(request, dataset, cnPrices, {
    dcRate: cnPrices['currency:divine'],
    includePolicy: true
  })
  assert.equal(result.valid, true)
  assert.equal(result.phase, 'refined')
  assert.ok(result.candidatesEvaluated > 0, '候选策略数必须大于 0')
  assert.ok(result.plans.length >= 1, '必须产出至少 1 条可行最优做装路线（绝不可 plans: []）')

  const top1 = result.plans[0]
  assert.ok(Number.isFinite(top1.expectedChaos) && top1.expectedChaos > 0)
  assert.ok(Array.isArray(top1.stages) && top1.stages.length >= 3, '3 前缀含隐匿 + 2 后缀应包含清晰的分阶段制作步骤')
  assert.ok(Array.isArray(top1.shoppingList) && top1.shoppingList.length >= 3, '应生成非空耗材采购清单')
  assert.ok(top1.policy, '最优路线必须携带可执行策略树供 MC 核验')

  // 2. Real Worker thread (CraftingTaskManager) serialization & completion check
  const tasks = new CraftingTaskManager()
  try {
    const workerResult = await new Promise((resolve, reject) => {
      tasks.start({
        request,
        dataset,
        priceMap: cnPrices,
        priceTime: '2026-12-24T00:00:00.000Z',
        options: { dcRate: cnPrices['currency:divine'] },
        onEvent: (message) => {
          if (message.type === 'complete') resolve(message.result)
          else if (message.type === 'error') reject(new Error(message.error))
        }
      })
    })
    assert.equal(workerResult.valid, true)
    assert.equal(workerResult.plans.length, result.plans.length)
    assert.ok(Math.abs(workerResult.plans[0].expectedChaos - top1.expectedChaos) < 1e-3)
  } finally {
    tasks.cleanup()
  }

  // 3. 1500-trial independent Ground-Truth Monte Carlo verification
  const base = dataset.bases.find((b) => b.id === draft.baseId)
  const targetSpecs = activeExplicit.map((t) => resolveExplicitTargetSpec(dataset, base, 85, t, cnPrices))
  const legality = validatePolicyLegality(top1.policy, dataset, base, 85, top1.startingVariant)
  assert.equal(legality.legal, true, `静态合法性校验失败: ${legality.violations.join('; ')}`)

  const mc = simulatePolicyMonteCarlo(top1.policy, {
    dataset,
    base,
    itemLevel: 85,
    variant: top1.startingVariant,
    targetSpecs,
    priceMap: cnPrices,
    baseCostChaos: top1.baseCostChaos || 0,
    baseCostOverrides: {},
    trials: 1500,
    seed: 2026330
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.legal, true, `MC 出现非法操作: ${mc.sampleErrors?.join('; ')}`)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)

  const relErr = Math.abs(top1.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(
    relErr <= 0.08,
    `解析期望 (${top1.expectedChaos.toFixed(1)} C) 与 1500 次独立 MC 均价 (${mc.meanChaos.toFixed(1)} ± ${(1.96 * mc.stdErrChaos).toFixed(1)} C) 偏差过大: ${(relErr * 100).toFixed(2)}%`
  )
})

test('单侧 3 前缀（2 自然 + 1 隐匿，0 后缀）可通过同侧隐匿成型通道求解并通过独立 MC 校验', async () => {
  const parsed = parseFinishedItemTarget(dataset, CN_SACRED_CHAINMAIL_ILVL85)
  const draft = normalizeParsedTargetDraft(parsed, CN_SACRED_CHAINMAIL_ILVL85)
  const onlyPrefixes = draft.explicitTargets.filter((t) => t.affixType === 'prefix')
  assert.equal(onlyPrefixes.length, 3)

  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    baseId: draft.baseId,
    itemLevel: 85,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: onlyPrefixes,
    eldritchTargets: { exarch: null, eater: null },
    baseCostOverrides: {}
  }, dataset, cnPrices, { dcRate: cnPrices['currency:divine'], includePolicy: true })

  assert.equal(res.valid, true)
  assert.ok(res.plans.length >= 1, '纯单侧 2 自然 + 1 隐匿词缀必须能生成可行路线')

  const top1 = res.plans[0]
  const base = dataset.bases.find((b) => b.id === draft.baseId)
  const targetSpecs = onlyPrefixes.map((t) => resolveExplicitTargetSpec(dataset, base, 85, t, cnPrices))
  const mc = simulatePolicyMonteCarlo(top1.policy, {
    dataset,
    base,
    itemLevel: 85,
    variant: top1.startingVariant,
    targetSpecs,
    priceMap: cnPrices,
    baseCostChaos: top1.baseCostChaos || 0,
    baseCostOverrides: {},
    trials: 500,
    seed: 2026331
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.legal, true)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(top1.expectedChaos - mc.meanChaos) / mc.meanChaos
  assert.ok(relErr <= 0.12, `纯 3 前缀解析期望 (${top1.expectedChaos.toFixed(1)} C) 与 MC (${mc.meanChaos.toFixed(1)} C) 偏差过大: ${(relErr * 100).toFixed(2)}%`)
})
