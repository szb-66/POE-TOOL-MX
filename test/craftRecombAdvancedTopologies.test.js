import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createPinia, setActivePinia } from 'pinia'

import { electronApi } from '../src/api/electron.js'
import { useCraftOptimizerStore } from '../src/domains/crafting/craftOptimizerStore.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { buildExplicitTargetEntry, parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  generateHybridFracturedRecombCandidates,
  generateRecombinatorStageCandidates
} from '../electron/modules/crafting/planner/recombinatorPlanner.js'
import { resolveExplicitTargetSpec } from '../electron/modules/crafting/planner/stageEvaluators.js'
import {
  simulatePolicyMonteCarlo,
  validatePolicyLegality
} from '../electron/modules/crafting/planner/groundTruthEvaluator.js'
import {
  CraftingPriceService,
  buildPlanPricingContext,
  convertPricesToChaos,
  detectPriceOverrideAnomalies,
  normalizePriceOverrides
} from '../electron/modules/crafting/priceService.js'
import {
  sanitizeExplicitTargetsPoolFields,
  sanitizeTargetPoolsPayload
} from '../electron/modules/ipc/craftingSanitizers.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { CraftingMarketQuoteService } from '../electron/modules/crafting/marketQuoteService.js'

const CN_TRADE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
)
const datasetRaw = JSON.parse(
  await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8')
)
const dataset = normalizeCraftingDataset(datasetRaw)

const DC_RATE = 355.775

/**
 * 国服 S31 真实行情基准（1 D = 355.775 C，无脏覆写污染，完全自包含可复现）。
 */
function buildCnS31PriceMap() {
  const map = {
    'currency:chaos': 1,
    'currency:divine': DC_RATE,
    'currency:exalted': 15.5,
    'currency:foulborn-exalted': 52,
    'currency:foulborn-regal': 16,
    'currency:foulborn-augmentation': 8,
    'currency:annulment': 6.46,
    'currency:alteration': 0.1458,
    'currency:augmentation': 0.125,
    'currency:transmutation': 1,
    'currency:regal': 0.25,
    'currency:alchemy': 1,
    'currency:scouring': 0.0405,
    'currency:blessed': 0.5,
    'currency:sacred': 48,
    'currency:fracturing': 2330.33,
    'currency:veiled-chaos-orb': 45,
    'currency:veiled-exalted-orb': 1200,
    'currency:orb-of-dominance': 420,
    'currency:awakeners-orb': 350,
    'currency:orb-of-conflict': 110,
    'currency:eldritch-chaos': 35,
    'currency:eldritch-exalted': 20,
    'currency:eldritch-annulment': 24,
    'currency:lesser-eldritch-ember': 0.6,
    'currency:greater-eldritch-ember': 1.8,
    'currency:grand-eldritch-ember': 7,
    'currency:exceptional-eldritch-ember': 45,
    'currency:lesser-eldritch-ichor': 0.6,
    'currency:greater-eldritch-ichor': 1.8,
    'currency:grand-eldritch-ichor': 7,
    'currency:exceptional-eldritch-ichor': 45,
    'currency:crusader-exalted': 180,
    'currency:redeemer-exalted': 180,
    'currency:hunter-exalted': 220,
    'currency:warlord-exalted': 180,
    'resource:harvest:wild-crystallised-lifeforce': 0.0375,
    'resource:harvest:vivid-crystallised-lifeforce': 0.0549,
    'resource:harvest:primal-crystallised-lifeforce': 0.0526,
    'resource:harvest:sacred-crystallised-lifeforce': 177.89,
    'resource:harvest:crystallised-rancour': 803.0,
    'beast:wild-bristle-matron': 120,
    'beast:craicic-chimeral': 180,
    'beast:farric-wolf-alpha': 55,
    'beast:farric-lynx-alpha': 40,
    'beast:farrul-first-of-the-plains': 60,
    'beast:fenumus-first-of-the-night': 55,
    'beast:saqawal-first-of-the-sky': 35,
    'beast:craiceann-first-of-the-deep': 30,
    'resonator:primitive': 1.5,
    'resonator:potent': 3.8,
    'resonator:powerful': 4.93,
    'resonator:prime': 320,
    'fossil:corroded': 47.5,
    'fossil:shuddering': 30,
    'fossil:metallic': 18.75,
    'fossil:jagged': 29,
    'fossil:bound': 14.5,
    'fossil:sanctified': 10,
    'fossil:faceted': 220
  }
  for (const mod of dataset.modifiers) {
    if (mod.source === 'essence') {
      for (const tier of mod.tiers) {
        if (tier.sourceItem?.id) {
          const t = tier.sourceItem.tier
          map[`essence:${tier.sourceItem.id}`] = t >= 8 ? 45 : t === 7 ? 12 : t === 6 ? 3 : 1
        }
      }
    }
  }
  for (const craft of dataset.crafts) {
    if (craft.provider === 'fossil') {
      for (const c of craft.cost) {
        if (c.resourceId.startsWith('fossil:') && !(c.resourceId in map)) {
          map[c.resourceId] = 6
        }
      }
    }
  }
  // 展开所有历史别名 ID，保证工艺台/庄园任意 ID 均可查价
  const { priceMap } = buildPlanPricingContext({
    records: Object.entries(map).map(([resourceId, chaosValue]) => ({
      resourceId,
      chaosValue,
      valid: true,
      source: 'cn-price-db'
    })),
    dcRate: DC_RATE,
    overrides: {}
  })
  return priceMap
}

const cnPrices = buildCnS31PriceMap()

const CONVOKING_WAND_CN_CLIPBOARD = `物品类别: 法杖
稀 有 度: 稀有
灵光 魔杖
召集法杖
--------
品质: +20% (augmented)
物理伤害: 30-55
攻击暴击率: 8.00%
每秒攻击次数: 1.50
--------
需求:
等级: 72
智慧: 242
--------
插槽: B-B-B
--------
物品等级: 84
--------
召唤生物的伤害提高 30% (implicit)
--------
召唤生物的伤害提高 92%
所有法术主动技能石等级 +1
所有召唤生物主动技能石等级 +1
召唤生物的攻击和施法速度加快 24%
召唤生物的暴击率提高 105%
你使用技能时触发一个插入的法术，它有 8 秒冷却时间 (crafted)
通过这种方式触发的法术消耗总增 150% (crafted)`

function getConvokingWandFixtures() {
  const convBase = dataset.bases.find((b) => b.sourceId === 'Convoking_Wand')
  assert.ok(convBase, '应找到 Convoking_Wand 底材')
  const p1 = dataset.modifiers.find((m) => m.modifierProfileId === convBase.modifierProfileId && m.groupId === 'WeaponCasterDamagePrefix' && m.source === 'natural' && m.tags.includes('minion'))
  const p2 = dataset.modifiers.find((m) => m.modifierProfileId === convBase.modifierProfileId && m.groupId === 'IncreaseSocketedGemLevel' && m.source === 'natural')
  const p3 = dataset.modifiers.find((m) => m.modifierProfileId === convBase.modifierProfileId && m.groupId === 'IncreaseSpecificSocketedGemLevel' && m.source === 'natural' && m.tags.includes('minion'))
  const s1 = dataset.modifiers.find((m) => m.modifierProfileId === convBase.modifierProfileId && m.groupId === 'MinionAttackSpeedAndCastSpeed' && m.source === 'natural')
  const s2 = dataset.modifiers.find((m) => m.groupId === 'SupportedByTrigger' && m.source === 'crafted')
  const s3 = dataset.modifiers.find((m) => m.modifierProfileId === convBase.modifierProfileId && m.groupId === 'MinionCriticalStrikeChance' && m.source === 'natural')
  assert.ok(p1 && p2 && p3 && s1 && s2 && s3, '应找到召集法杖全部 6 条核心词缀')
  const t2MinionDmg = p1.tiers.find((t) => t.tier === 2)
  assert.ok(t2MinionDmg, '应找到 T2 召唤伤害阶级')

  const targets = [
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: p1, minTierId: t2MinionDmg.id }),
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: p2, minTierId: p2.tiers[0].id }),
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: p3, minTierId: p3.tiers[0].id }),
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: s1, minTierId: s1.tiers[0].id }),
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: s2, minTierId: s2.craftedOptions[0].id }),
    buildExplicitTargetEntry(dataset, convBase, 84, { modifier: s3, minTierId: s3.tiers[0].id })
  ]
  const specs = targets.map((t) => resolveExplicitTargetSpec(dataset, convBase, 84, t, cnPrices))
  return { convBase, p1, p2, p3, s1, s2, s3, targets, specs }
}

function assertPureSimplifiedChinese(plan) {
  const texts = [
    plan.name,
    plan.summaryTag,
    plan.recombinatorFee?.note || '',
    ...plan.stages.flatMap((st) => [
      st.title,
      st.methodLabel,
      st.actionSummary,
      st.blockingTip,
      st.successCondition,
      st.failureFallback,
      st.recombinatorFee?.note || ''
    ]),
    ...plan.shoppingList.map((item) => item.resourceName)
  ].filter(Boolean)

  // 不应泄露英文词缀前缀/英文短语（允许常见缩写 T1/T2/iLvl/C/D）或繁体字（如 喚/鑄/裝/綴/體/詞/寶/聖/剝/離/臺）
  const forbiddenTradRe = /[喚鑄裝綴體詞寶聖剝離臺]/u
  const forbiddenEnPhraseRe = /\b(?:Minion|Convoking|Wand|Socketed|Trigger|Fractured|Recombinator|Harvest|Reforge|Prefix|Suffix|Crit|Speed)\b/i
  for (const txt of texts) {
    assert.equal(forbiddenTradRe.test(txt), false, `文案不应包含繁体字泄露: ${txt}`)
    assert.equal(forbiddenEnPhraseRe.test(txt), false, `文案不应包含英文词缀/术语泄露: ${txt}`)
  }
}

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

// =========================================================================
// AT-1: 主人原版国服 iLvl 84 召集法杖端到端主链路 + 1500 次 MC + 6 词纯净 AND 市集查询
// =========================================================================
test('AT-1：国服 iLvl 84 召集法杖端到端主链路（parse -> store -> sanitizer -> optimizer -> 1500次MC -> 6词AND查价）', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())
  const parsed = parseFinishedItemTarget(dataset, CONVOKING_WAND_CN_CLIPBOARD)
  assert.equal(parsed.explicitTargets.length, 6, '应完整解析出全部 6 条词缀')

  let capturedStartReq = null
  withCraftingApi(t, {
    parseOptimizerTarget: async () => parsed,
    getPrices: async () => ({ fetchedAt: Date.now(), serverId: 'cn', league: 'S31赛季', dcRate: DC_RATE, records: [], overrides: {}, overrideAnomalies: [] }),
    startPlan: async (payload) => {
      capturedStartReq = payload
      return { taskId: 'at1-noop' }
    },
    cancelPlan: async () => ({ ok: true }),
    onPlanEvent: () => () => {}
  })

  const store = useCraftOptimizerStore()
  await store.parseTargetFromText(CONVOKING_WAND_CN_CLIPBOARD, { autoRun: false })
  // 验证默认全未点图钉（与主人真实操作一致）
  assert.ok(store.draft.explicitTargets.every((x) => !x.pinned), '默认解析状态全部词缀未点图钉')
  assert.equal(store.draft.explicitTargets.length, 6)

  // 经由真实 store.startPlanCalculation -> IPC sanitizer 清洗并传入真实 optimizeFinishedEquipment
  await store.startPlanCalculation()
  assert.ok(capturedStartReq, 'store.startPlanCalculation 应生成完整规划请求载荷')
  const sanitizedReq = {
    ...capturedStartReq,
    explicitTargets: sanitizeExplicitTargetsPoolFields(capturedStartReq.explicitTargets),
    targetPools: sanitizeTargetPoolsPayload(capturedStartReq.targetPools)
  }

  const optRes = await optimizeFinishedEquipment(sanitizedReq, dataset, cnPrices, {
    includePolicy: true,
    dcRate: DC_RATE,
    seed: 20260466
  })
  assert.equal(optRes.valid, true, '召集法杖最优路径试算应成功')
  assert.ok(optRes.plans.length >= 2, '应输出至少 2 条竞争路径（含 5 词重叠大池与混合破裂重铸）')

  const top1 = optRes.plans[0]
  const top1D = top1.expectedChaos / DC_RATE
  assert.ok(top1D >= 80 && top1D <= 600, `Top-1 期望应落入 80~600 D 合理区间（引入重铸台独占垫词后显著优于原 493 D / 4158 D，实测 ${top1D.toFixed(1)} D）`)

  // 验证账本严格守恒（shoppingList 之和 === expectedChaos，误差 < 1 C）与 100% 纯简体中文
  for (const plan of optRes.plans.slice(0, 3)) {
    const shopSum = plan.shoppingList.reduce((s, x) => s + x.subtotalChaos, 0)
    assert.ok(
      Math.abs(shopSum - plan.expectedChaos) < 1,
      `方案 #${plan.rank} 购物清单之和 (${shopSum.toFixed(2)} C) 必须与 expectedChaos (${plan.expectedChaos.toFixed(2)} C) 守恒`
    )
    assertPureSimplifiedChinese(plan)
  }

  // 验证混合破裂重铸亦进入 Top 竞争列表（#2 ~562 D）
  const hybridPlan = optRes.plans.find((p) =>
    p.policy?.kind === 'self-fracture'
    && p.policy?.postFracturePolicy?.stage1Policy?.kind === 'recombine-hybrid-fractured'
  )
  assert.ok(hybridPlan, 'Top 方案应包含「1/4 自敲破裂 + 混合重铸 3P + 3.30 庄园召唤重铸」路线')
  assert.ok(hybridPlan.expectedChaos / DC_RATE <= 650, `混合破裂自敲路线应 <= 650 D（实测 ${(hybridPlan.expectedChaos / DC_RATE).toFixed(1)} D）`)

  // 1,500 次独立真值 MC 验证 Top-1（0 非法、0 截断、100% 达标、误差 < 10%）
  const { convBase, specs } = getConvokingWandFixtures()
  const mc1 = simulatePolicyMonteCarlo(top1.policy, {
    dataset,
    base: convBase,
    itemLevel: 84,
    variant: top1.startingVariant,
    targetSpecs: specs,
    priceMap: cnPrices,
    baseCostChaos: top1.startingVariant.acquisitionMode === 'buy-fractured' ? top1.startingVariant.baseCostChaos : 0,
    trials: 1500,
    seed: 20260466
  })
  assert.equal(mc1.valid, true)
  assert.equal(mc1.illegalCount, 0, `AT-1 Top-1 MC 必须 0 非法，实际: ${JSON.stringify(mc1.sampleErrors)}`)
  assert.equal(mc1.truncatedCount, 0, 'AT-1 Top-1 MC 必须 0 截断')
  assert.equal(mc1.successRate, 1, 'AT-1 Top-1 MC 必须 100% 达标')
  const relErr1 = Math.abs(top1.expectedChaos - mc1.meanChaos) / mc1.meanChaos
  console.log(`[AT-1 召集法杖 Top-1] 解析=${top1D.toFixed(1)} D | MC(1500)=${(mc1.meanChaos / DC_RATE).toFixed(1)}±${(1.96 * mc1.stdErrChaos / DC_RATE).toFixed(1)} D | 偏差=${(relErr1 * 100).toFixed(2)}%`)
  assert.ok(relErr1 < 0.10, `AT-1 解析与 1500 次 MC 误差应 < 10%（实测 ${(relErr1 * 100).toFixed(2)}%）`)

  // 验证市集查询严格为 6 词纯净 AND（零漏词、零放水）
  const capturedQueries = []
  const pc = new PriceCheckService({
    auth: {
      getStatus: () => ({ authenticated: true, accountName: 'Tester', league: 'S31赛季' }),
      registerCacheClearer() {}
    },
    client: {
      origin: 'https://poe.game.qq.com',
      server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
      clearCache() {},
      search: async (league, query) => {
        capturedQueries.push({ league, query: structuredClone(query) })
        return { id: 'q-at1', total: 4, result: ['l-1'] }
      },
      fetch: async () => ({
        result: [{
          id: 'l-1',
          listing: {
            method: 'securable',
            hideout_token: 'tok-1',
            indexed: '2026-12-24T06:00:00Z',
            price: { type: '~b/o', amount: 588, currency: 'divine' },
            account: { name: 'Seller', lastCharacterName: 'Seller_C', online: { league: 'S31赛季' } }
          },
          item: { ilvl: 84, explicitMods: [] }
        }]
      })
    },
    catalog: CN_TRADE_CATALOG,
    catalogStatus: { provider: 'bundled', loading: false },
    cachedDcRateReader: () => ({ valid: true, chaosValue: DC_RATE, source: 'cn-price-db' })
  })
  const marketSvc = new CraftingMarketQuoteService({
    getPriceCheckService: () => pc,
    getDataset: () => datasetRaw,
    getLeague: () => 'S31赛季',
    getServer: () => ({ id: 'cn' }),
    minIntervalMs: 0
  })
  const quote = await marketSvc.quote({
    ...sanitizedReq,
    kind: 'finished',
    league: 'S31赛季',
    exactBase: true,
    statusMode: 'instant',
    ignoreCraftedTargets: false
  })
  assert.equal(quote.ok, true, `市集查询失败: ${quote.error || quote.message || JSON.stringify(quote)}`)
  assert.equal(capturedQueries.length, 1)
  const qStats = capturedQueries[0].query?.query?.stats || []
  assert.equal(qStats.length, 1, '应为单一纯 AND 过滤组')
  assert.equal(qStats[0].type, 'and', '市集查询必须为纯净 AND 逻辑')
  assert.equal(qStats[0].filters.length, 6, '市集查询必须完整包含全部 6 条词缀（5 显式 + 1 工艺触发）')
  assert.ok(qStats[0].filters.some((f) => String(f.id).startsWith('crafted.')), '必须包含工艺触发词缀过滤')
})

// =========================================================================
// AT-2: 纯净 3P 同侧 2+2 递归重铸（1500 次 MC 收敛 + 成本 ~24~30 D）
// =========================================================================
test('AT-2：纯净 3P 同侧 2+2 递归重铸（Unpred(Pred(2P)+Pred(2P))，1500次MC 0非法 & 成本 ~24~30 D）', () => {
  const { convBase, specs } = getConvokingWandFixtures()
  const prefix3Specs = specs.filter((s) => s.affixType === 'prefix')
  assert.equal(prefix3Specs.length, 3)

  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const cands = generateRecombinatorStageCandidates({
    dataset,
    base: convBase,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: prefix3Specs,
    reqOpenP: 0,
    reqOpenS: 0,
    priceMap: cnPrices,
    stageCache: new Map(),
    allowRecursiveRecomb: true,
    topN: 3
  })
  assert.ok(cands.length >= 1, '应生成纯净 3P 同侧递归重铸候选')
  const best3P = cands[0]
  assert.equal(best3P.recombinatorMode, 'unpredictable')
  assert.equal(best3P.policy.prepA.kind, 'recombine-predictable', '供体 A 应由 1 层递归可预测合胚制得')
  assert.equal(best3P.policy.prepB.kind, 'recombine-predictable', '供体 B 应由 1 层递归可预测合胚制得')
  assert.ok(Array.isArray(best3P.policy.specsC) && best3P.policy.specsC.length === 2, '应自动识别第 3 同阶复用态 C')

  const analyticD = best3P.expectedChaos / DC_RATE
  assert.ok(analyticD >= 20 && analyticD <= 32, `纯净 3P 同侧 2+2 递归重铸期望应约 24~30 D（实测 ${analyticD.toFixed(2)} D）`)

  const mc = simulatePolicyMonteCarlo(best3P.policy, {
    dataset,
    base: convBase,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: prefix3Specs,
    priceMap: cnPrices,
    trials: 1500,
    seed: 20260467
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(best3P.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[AT-2 纯净 3P 2+2递归] 解析=${analyticD.toFixed(2)} D | MC(1500)=${(mc.meanChaos / DC_RATE).toFixed(2)}±${(1.96 * mc.stdErrChaos / DC_RATE).toFixed(2)} D | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.08, `AT-2 解析与 1500 次 MC 误差应 < 8%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

// =========================================================================
// AT-3: 混合破裂底重铸防作弊双档底材价压测（10 D vs 80 D，各 1000 次 MC）
// =========================================================================
test('AT-3：混合破裂底重铸防作弊双档底材价压测（10 D vs 80 D，各 1000 次 MC，验证 50% 破裂底毁损精确线性响应）', () => {
  const { convBase, s1, specs } = getConvokingWandFixtures()
  const prefix3Specs = specs.filter((s) => s.affixType === 'prefix')
  const fracSpec = specs.find((s) => s.groupId === 'MinionAttackSpeedAndCastSpeed')
  const fracTier = s1.tiers[0]
  const fracVariant = { kind: 'fractured', influences: [], fracturedTierId: fracTier.id, implicits: [] }
  const fullTargetSpecs = [...prefix3Specs, fracSpec]

  const runPricePoint = (fracPriceD, seed) => {
    const fracPriceC = fracPriceD * DC_RATE
    const startRoute = {
      id: `var:buy-frac:${fracTier.id}`,
      variant: fracVariant,
      acquisitionMode: 'buy-fractured',
      baseCostChaos: fracPriceC,
      preSatisfiedSpecs: [fracSpec],
      preSatisfiedAreFractured: true,
      stage0: {
        valid: true,
        expectedChaos: fracPriceC,
        totalResources: [{
          resourceId: `base:${convBase.id}:fractured:${fracTier.id}`,
          resourceName: '现成破裂召集法杖（T1 召唤攻施速）',
          amount: 1,
          fixedUnitChaos: fracPriceC,
          priceSource: 'override'
        }]
      }
    }

    const stages = generateHybridFracturedRecombCandidates({
      dataset,
      base: convBase,
      itemLevel: 84,
      variant: fracVariant,
      startRoute,
      firstSide: 'prefix',
      targetSpecs: prefix3Specs,
      fracturedSpec: fracSpec,
      reqOpenFirst: 0,
      reqOpenSecond: 1,
      priceMap: cnPrices,
      baseCostOverrides: { fracturedBaseByTierId: { [fracTier.id]: fracPriceC } },
      stageCache: new Map(),
      topN: 1
    })
    assert.equal(stages.length, 1, `破裂底价 ${fracPriceD} D 下应生成混合重铸阶段`)
    const st = stages[0]
    const totalAnalyticC = fracPriceC + st.expectedChaos

    const mc = simulatePolicyMonteCarlo(st.policy, {
      dataset,
      base: convBase,
      itemLevel: 84,
      variant: fracVariant,
      targetSpecs: fullTargetSpecs,
      priceMap: cnPrices,
      baseCostChaos: fracPriceC,
      baseCostOverrides: { fracturedBaseByTierId: { [fracTier.id]: fracPriceC } },
      trials: 1000,
      seed
    })
    assert.equal(mc.valid, true)
    assert.equal(mc.illegalCount, 0, `AT-3 (${fracPriceD}D) 必须 0 非法`)
    assert.equal(mc.truncatedCount, 0, `AT-3 (${fracPriceD}D) 必须 0 截断`)
    assert.equal(mc.successRate, 1, `AT-3 (${fracPriceD}D) 必须 100% 达标`)
    const relErr = Math.abs(totalAnalyticC - mc.meanChaos) / mc.meanChaos
    console.log(`[AT-3 混合破裂底 ${fracPriceD}D] 总解析=${(totalAnalyticC / DC_RATE).toFixed(1)} D | MC(1000)=${(mc.meanChaos / DC_RATE).toFixed(1)}±${(1.96 * mc.stdErrChaos / DC_RATE).toFixed(1)} D | 偏差=${(relErr * 100).toFixed(2)}%`)
    assert.ok(relErr < 0.08, `AT-3 (${fracPriceD}D) 解析与 1000 次 MC 误差应 < 8%（实测 ${(relErr * 100).toFixed(2)}%）`)

    return { st, totalAnalyticD: totalAnalyticC / DC_RATE, mcMeanD: mc.meanChaos / DC_RATE }
  }

  const r10 = runPricePoint(10, 20260468)
  const r80 = runPricePoint(80, 20260469)

  // 严格防作弊斜率校验：理论斜率 = 13 / 3 = 4.3333（初始 1 件 + 50% 选白底损毁补货 10/3 件）
  const analyticSlope = (r80.totalAnalyticD - r10.totalAnalyticD) / (80 - 10)
  const mcSlope = (r80.mcMeanD - r10.mcMeanD) / (80 - 10)
  console.log(`[AT-3 线性斜率验证] 理论=${(13 / 3).toFixed(4)} | 解析斜率=${analyticSlope.toFixed(4)} | MC斜率=${mcSlope.toFixed(4)}`)
  assert.ok(Math.abs(analyticSlope - (13 / 3)) < 0.02, `解析斜率应精确等于 13/3 ≈ 4.333（实测 ${analyticSlope.toFixed(4)}）`)
  assert.ok(Math.abs(mcSlope - (13 / 3)) < 0.55, `MC 实测斜率应线性响应破裂底毁损成本 ≈ 4.333（实测 ${mcSlope.toFixed(4)}）`)

  // 静态防作弊拦截：篡改 unitChaos=0 必须被 validatePolicyLegality 严厉拦截
  const tamperedPolicy = {
    ...r10.st.policy,
    fracturedReplacement: { mode: 'buy', unitChaos: 0, fracturedTierId: fracTier.id }
  }
  const legality = validatePolicyLegality(tamperedPolicy, dataset, convBase, 84, fracVariant)
  assert.equal(legality.legal, false, '篡改破裂底补货价为 0 必须被合法性检查拦截')
})

// =========================================================================
// AT-4: 5 词跨侧 2P2S + 2P2S 重叠大池（含 1+3 非对称供体 + 三态复用，1500 次 MC）
// =========================================================================
test('AT-4：5 词跨侧 2P2S + 2P2S 重叠大池（含 1+3 非对称供体，1500 次 MC 0 非法 & 误差收敛）', () => {
  const { convBase, specs } = getConvokingWandFixtures()
  const core5Specs = specs.filter((s) => s.groupId !== 'SupportedByTrigger')
  assert.equal(core5Specs.length, 5)

  const normalVar = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
  const cands = generateRecombinatorStageCandidates({
    dataset,
    base: convBase,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: core5Specs,
    reqOpenP: 0,
    reqOpenS: 1,
    priceMap: cnPrices,
    stageCache: new Map(),
    allowRecursiveRecomb: true,
    topN: 8
  })
  assert.ok(cands.length >= 1, '应生成 5 词跨侧重铸候选')
  const best5 = cands.find((c) => c.policy?.specsA?.length === 4 && c.policy?.specsB?.length === 4)
  assert.ok(best5, '应包含 2P2S + 2P2S 重叠大池拓扑候选')
  assert.equal(best5.recombinatorMode, 'unpredictable')
  assert.equal(best5.policy.specsA.length, 4, '胚子 A 应为 2P2S (4词)')
  assert.equal(best5.policy.specsB.length, 4, '胚子 B 应为 2P2S (4词)')
  assert.ok(Array.isArray(best5.policy.specsC) && best5.policy.specsC.length === 4, '应启用 2P2S 第三同阶复用态 C')
  assert.ok(cands[0].expectedChaos <= best5.expectedChaos + 1e-6, 'Top-1 独占垫词/最优路线不得劣于 2P2S+2P2S 重叠大池')

  // 验证至少一侧 2P2S 供体采用了 1+3 非对称可预测拆分（如 P2 + (P3+S1+S3)）
  const has1Plus3Donor = [best5.policy.prepA, best5.policy.prepB].some((sub) =>
    sub?.kind === 'recombine-predictable'
    && ((sub.specsA?.length === 1 && sub.specsB?.length === 3) || (sub.specsA?.length === 3 && sub.specsB?.length === 1))
  )
  assert.equal(has1Plus3Donor, true, '5 词大池的 4 词供体应自动发现并采用 1+3 非对称拆分降本')

  const analyticD = best5.expectedChaos / DC_RATE
  assert.ok(analyticD >= 400 && analyticD <= 560, `5 词重叠大池期望应约 450~520 D（实测 ${analyticD.toFixed(1)} D）`)

  const mc = simulatePolicyMonteCarlo(best5.policy, {
    dataset,
    base: convBase,
    itemLevel: 84,
    variant: normalVar,
    targetSpecs: core5Specs,
    priceMap: cnPrices,
    trials: 1500,
    seed: 20260470
  })
  assert.equal(mc.valid, true)
  assert.equal(mc.illegalCount, 0)
  assert.equal(mc.truncatedCount, 0)
  assert.equal(mc.successRate, 1)
  const relErr = Math.abs(best5.expectedChaos - mc.meanChaos) / mc.meanChaos
  console.log(`[AT-4 5词重叠大池 2P2S+2P2S] 解析=${analyticD.toFixed(1)} D | MC(1500)=${(mc.meanChaos / DC_RATE).toFixed(1)}±${(1.96 * mc.stdErrChaos / DC_RATE).toFixed(1)} D | 偏差=${(relErr * 100).toFixed(2)}%`)
  assert.ok(relErr < 0.08, `AT-4 解析与 1500 次 MC 误差应 < 8%（实测 ${(relErr * 100).toFixed(2)}%）`)
})

// =========================================================================
// AT-5: 价格覆写旧哈希自动规范化 + >5x 异常偏离告警检测与一键还原
// =========================================================================
test('AT-5：price-overrides 旧哈希自动规范化映射与 >5x / <0.2x 异常偏离检测及还原', async (t) => {
  // 1) 纯函数规范化：旧哈希映射到标准 canonical ID，且显式标准 ID 优先
  const norm1 = normalizePriceOverrides({
    'resource:591db34c72613fe2': 1,
    'currency:transmutation': 0.5,
    'currency:invalid': -3
  })
  assert.equal(norm1['resource:harvest:primal-crystallised-lifeforce'], 1, '旧哈希应规范化为原始蓝晶命能标准 ID')
  assert.equal('resource:591db34c72613fe2' in norm1, false, '规范化结果中不应残留旧哈希键')
  assert.equal(norm1['currency:transmutation'], 0.5)
  assert.equal('currency:invalid' in norm1, false)

  const normPriority = normalizePriceOverrides({
    'resource:591db34c72613fe2': 1,
    'resource:harvest:primal-crystallised-lifeforce': 0.06
  })
  assert.equal(normPriority['resource:harvest:primal-crystallised-lifeforce'], 0.06, '同时存在时标准 ID 应覆盖旧哈希')

  // 2) 异常偏离检测：>5x 上偏（蓝晶 1C vs 0.0526C = 19.0x）、<0.2x 下偏、以及正常 2x 不误报
  const now = Date.parse('2026-12-24T12:00:00Z')
  const sampleRecords = [
    { resourceId: 'currency:chaos', itemName: '混沌石', sellAverage: 1, currencyUnit: 'c', observedAt: '2026-12-24T11:30:00Z', error: false, source: 'cn-price-db' },
    { resourceId: 'currency:divine', itemName: '神圣石', sellAverage: 355.775, currencyUnit: 'c', observedAt: '2026-12-24T11:30:00Z', error: false, source: 'cn-price-db' },
    { resourceId: 'resource:harvest:primal-crystallised-lifeforce', itemName: '原始蓝晶命能', sellAverage: 0.0526, currencyUnit: 'c', observedAt: '2026-12-24T11:30:00Z', error: false, source: 'cn-price-db' },
    { resourceId: 'currency:annulment', itemName: '剥离石', sellAverage: 6.46, currencyUnit: 'c', observedAt: '2026-12-24T11:30:00Z', error: false, source: 'cn-price-db' },
    { resourceId: 'currency:sacred', itemName: '圣玉', sellAverage: 48, currencyUnit: 'c', observedAt: '2026-12-24T11:30:00Z', error: false, source: 'cn-price-db' }
  ]

  const anomalies = detectPriceOverrideAnomalies(sampleRecords, {
    'resource:591db34c72613fe2': 1, // 19.0x 高偏（旧哈希）
    'currency:sacred': 5,           // 9.6x 低偏 (< 0.2x)
    'currency:annulment': 12        // 1.86x 正常波动（不应告警）
  }, { now })
  assert.equal(anomalies.length, 2, '应精确检出 2 条超过 5 倍偏离的异常覆写')
  assert.equal(anomalies[0].resourceId, 'resource:harvest:primal-crystallised-lifeforce')
  assert.equal(anomalies[0].direction, 'higher')
  assert.equal(anomalies[0].isLifeforce, true)
  assert.ok(anomalies[0].factor >= 18.5 && anomalies[0].factor <= 19.5, `蓝晶偏离倍数应约 19.0x（实测 ${anomalies[0].factor}x）`)
  assert.match(anomalies[0].reason, /单个/, '命能上偏提示应说明按“单个”计价')
  assert.equal(anomalies[1].resourceId, 'currency:sacred')
  assert.equal(anomalies[1].direction, 'lower')

  // 无异常覆写时返回空数组（前端不占空间）
  const cleanAnomalies = detectPriceOverrideAnomalies(sampleRecords, { 'currency:annulment': 8 }, { now })
  assert.equal(cleanAnomalies.length, 0)

  // 3) CraftingPriceService 端到端加载旧哈希 price-overrides.json -> 快照规范化 -> 一键移除
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'poe-price-at5-'))
  t.after(async () => { await rm(tmpDir, { recursive: true, force: true }) })

  await writeFile(path.join(tmpDir, 'prices.json'), JSON.stringify({
    serverId: 'cn',
    league: 'S31赛季',
    dcRate: 355.775,
    fetchedAt: now,
    records: sampleRecords
  }, null, 2))
  await writeFile(path.join(tmpDir, 'price-overrides.json'), JSON.stringify({
    'resource:591db34c72613fe2': 1,
    'currency:annulment': 7
  }, null, 2))

  const svc = new CraftingPriceService({
    storageRoot: tmpDir,
    server: { id: 'cn' },
    getLeague: () => 'S31赛季',
    now: () => now
  })
  const snap1 = await svc.initialize()
  assert.equal(snap1.overrides['resource:harvest:primal-crystallised-lifeforce'], 1, 'initialize 应自动将旧哈希规范化为标准 ID')
  assert.equal('resource:591db34c72613fe2' in snap1.overrides, false)
  assert.equal(snap1.overrideAnomalies.length, 1)
  assert.equal(snap1.overrideAnomalies[0].resourceId, 'resource:harvest:primal-crystallised-lifeforce')
  const primalRec = snap1.records.find((r) => r.resourceId === 'resource:harvest:primal-crystallised-lifeforce')
  assert.equal(primalRec?.chaosValue, 1)
  assert.ok(Math.abs((primalRec?.marketChaosValue || 0) - 0.0526) < 1e-6, '记录应保留 marketChaosValue 供前端对照')

  // 一键移除标准 ID 覆写后，快照恢复实时行情且异常告警清零
  const snap2 = await svc.removeOverride('resource:harvest:primal-crystallised-lifeforce')
  assert.equal('resource:harvest:primal-crystallised-lifeforce' in snap2.overrides, false)
  assert.equal(snap2.overrideAnomalies.length, 0)
  const restoredRec = snap2.records.find((r) => r.resourceId === 'resource:harvest:primal-crystallised-lifeforce')
  assert.ok(Math.abs((restoredRec?.chaosValue || 0) - 0.0526) < 1e-6, '移除覆盖后应立即恢复实时行情 0.0526 C')
  assert.equal(snap2.overrides['currency:annulment'], 7, '移除蓝晶覆盖不得影响其他正常覆写项')
})
