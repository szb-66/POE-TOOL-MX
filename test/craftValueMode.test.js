import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { electronApi } from '../src/api/electron.js'
import { useCraftOptimizerStore } from '../src/domains/crafting/craftOptimizerStore.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { eligibleModifierTiers } from '../electron/modules/crafting/craftState.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import {
  buildValueModeBaseCostOverrides,
  deriveItemLevelBreakpoints
} from '../electron/modules/crafting/planner/valueModeHelper.js'
import { stripSingleTierNumericRange } from '../electron/modules/crafting/planner/displayLocalizer.js'
import {
  createFastRng,
  entrySatisfiesTargetSpec,
  resolveExplicitTargetSpec
} from '../electron/modules/crafting/planner/stageEvaluators.js'
import { buildExplicitTargetEntry } from '../electron/modules/crafting/planner/targetParser.js'
import { expandPriceMapAliases } from '../electron/modules/crafting/resourceCatalog.js'
import { CraftingService } from '../electron/modules/crafting/service.js'
import { registerCraftingHandlers } from '../electron/modules/ipc/crafting.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  CraftingMarketQuoteService,
  synthesizeMarketQuoteRequest
} from '../electron/modules/crafting/marketQuoteService.js'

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

function createMockPriceCheck({
  basePriceByMaxIlvl = null,
  finishedPriceChaos = 1200,
  searchDelayMs = 0,
  onSearch = null
} = {}) {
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
      search: async (league, query, opts = {}) => {
        if (searchDelayMs > 0) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, searchDelayMs)
            opts?.signal?.addEventListener?.('abort', () => {
              clearTimeout(timer)
              reject(new DOMException('Aborted', 'AbortError'))
            }, { once: true })
          })
        }
        onSearch?.(query)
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

/**
 * 挂载真实 `registerCraftingHandlers` + 真实 `CraftingService` + 真实 `CraftingTaskManager` Worker，
 * 并直连到 `electronApi.crafting`（完全不手写山寨 IPC 逻辑）。
 */
function mountRealCraftingIpc(t, { pc, minIntervalMs = 0 } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-craft-vm-ipc-'))
  const service = new CraftingService({
    storageRoot: tmpDir,
    priceCheckService: pc,
    getLeague: () => 'S31赛季',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
  })
  // Use fast interval in test while preserving real CraftingMarketQuoteService queue/abort logic
  service.marketQuotes.minIntervalMs = minIntervalMs
  // Inject deterministic price snapshot so worker runs offline cleanly without external network calls
  service.initializePrices = async () => service.prices.getSnapshot()
  service.prices.getSnapshot = () => ({
    league: 'S31赛季',
    fetchedAt: Date.now(),
    dcRate: 200,
    records: Object.entries(BASE_PRICES).map(([resourceId, chaosValue]) => ({
      resourceId,
      chaosValue,
      source: 'cn-price-db'
    })),
    overrides: {}
  })

  const handlers = new Map()
  const fakeIpcMain = {
    handle: (channel, fn) => handlers.set(channel, fn)
  }
  registerCraftingHandlers(service, { ipcMain: fakeIpcMain })

  const eventListeners = new Set()
  const fakeEvent = {
    sender: {
      isDestroyed: () => false,
      send: (channel, payload) => {
        if (channel === 'crafting-plan-event') {
          for (const cb of [...eventListeners]) cb(payload)
        }
      }
    }
  }

  const invoke = (channel, ...args) => {
    const fn = handlers.get(channel)
    assert.ok(fn, `真实 IPC 通道 ${channel} 未注册`)
    // Simulate Electron IPC boundary serialization (strips Vue reactive Proxies)
    const clonedArgs = args.map((arg) => (arg === undefined ? undefined : JSON.parse(JSON.stringify(arg))))
    return fn(fakeEvent, ...clonedArgs)
  }

  t.after(() => {
    service.cleanup()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  return { service, handlers, invoke, eventListeners }
}

async function waitForPlanIdle(store, timeoutMs = 120_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (!store.planRunning && !store.marketLoading) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`等待试算与查价完成超时 (planRunning=${store.planRunning}, marketLoading=${store.marketLoading})`)
}

test('数据驱动物等断点推导、权重/MC 独立验真与 P1-5（严禁负收益断点 & 低阶不可重铸精华可达性校准）', () => {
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

  // P1-5a: 严禁收录命中率反而下降的负收益断点 (hitRateGainRatio < 1.005)
  for (const bp of breakpoints) {
    if (!bp.isOriginal) {
      assert.ok(
        bp.hitRateGainRatio >= 1.005,
        `低物等断点 iLvl ${bp.itemLevel} 的 hitRateGainRatio=${bp.hitRateGainRatio} 不得低于 1.005（禁止负收益断点）`
      )
    }
  }

  // 额外检查朽木法杖（盲审 P1-5 实测案例）同样不得出现负收益断点
  const driftwoodWand = dataset.bases.find((b) => /Driftwood Wand|朽木法杖/i.test(`${b.name} ${b.displayName || ''}`))
  if (driftwoodWand) {
    const dwMods = dataset.modifiers.filter((m) => m.modifierProfileId === driftwoodWand.modifierProfileId && m.source === 'natural')
    const dwP = dwMods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.requiredLevel <= 55 && t.weight > 0))
    const dwS = dwMods.find((m) => m.affixType === 'suffix' && m.tiers.some((t) => t.requiredLevel <= 55 && t.weight > 0))
    if (dwP && dwS) {
      const dwBps = deriveItemLevelBreakpoints(dataset, driftwoodWand, 86, {
        mode: 'finished-item',
        valueMode: true,
        baseId: driftwoodWand.id,
        itemLevel: 86,
        explicitTargets: [
          makeTarget(driftwoodWand, 86, dwP, { tierIdx: 0, index: 0 }),
          makeTarget(driftwoodWand, 86, dwS, { tierIdx: 0, index: 1 })
        ]
      }, BASE_PRICES)
      for (const bp of dwBps) {
        if (!bp.isOriginal) {
          assert.ok(bp.hitRateGainRatio >= 1.005, `朽木法杖断点 iLvl ${bp.itemLevel} 出现负收益 ${bp.hitRateGainRatio}`)
        }
      }
    }
  }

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

  // 独立精确权重计算 + Monte Carlo 20,000 次抽样验真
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

  assert.equal(lowBp.prefixTotalWeight, exactLowTotalW)
  assert.ok(exactLowTotalW < exactOrigTotalW)
  assert.ok(exactLowP >= exactOrigP - 1e-9)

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

  // P1-5b: 低阶不可重铸精华 (canReforgeRare === false) 不得在低物等被误判为精华可达（例如弓底材的悲痛精华法术伤害）
  let essTestBase = null
  let pureEssenceMod = null
  for (const candBase of dataset.bases) {
    if (Number(candBase.requiredLevel || 1) > 30) continue
    const found = dataset.modifiers.find((m) => {
      if (m.modifierProfileId !== candBase.modifierProfileId || m.source !== 'essence') return false
      const hasLowNonReforge = (m.tiers || []).some((t) => t.sourceItem && t.sourceItem.canReforgeRare === false && Number(t.sourceItem.minimumItemLevel || 1) <= 30)
      const hasHighReforge = (m.tiers || []).some((t) => t.sourceItem && t.sourceItem.canReforgeRare === true && Number(t.sourceItem.minimumItemLevel || 1) >= 40)
      if (!hasLowNonReforge || !hasHighReforge) return false
      const probeAt30 = resolveExplicitTargetSpec(
        dataset,
        candBase,
        30,
        { modifierId: m.id, goalId: m.goalId, minTierId: m.tiers[0].id },
        BASE_PRICES,
        { anyTier: true }
      )
      return Boolean(probeAt30 && !probeAt30.hasNaturalRoll && !probeAt30.hasVeiledUnveil && !probeAt30.qualifyingBenchOption)
    })
    if (found) {
      essTestBase = candBase
      pureEssenceMod = found
      break
    }
  }
  assert.ok(essTestBase && pureEssenceMod, '数据集中应存在纯精华词缀（无自然/工艺/隐匿替代且低阶不可重铸）')
  const minReforgeIlvl = Math.min(
    ...(pureEssenceMod.tiers || [])
      .filter((t) => t.sourceItem?.canReforgeRare)
      .map((t) => Number(t.sourceItem.minimumItemLevel || 1))
  )
  const essBps = deriveItemLevelBreakpoints(dataset, essTestBase, 85, {
    mode: 'finished-item',
    valueMode: true,
    baseId: essTestBase.id,
    itemLevel: 85,
    explicitTargets: [makeTarget(essTestBase, 85, pureEssenceMod, { tierIdx: 0, index: 0 })]
  }, BASE_PRICES)
  for (const bp of essBps) {
    assert.ok(
      bp.itemLevel >= minReforgeIlvl,
      `纯精华词缀断点 iLvl ${bp.itemLevel} 不得低于可重铸精华最低物等 ${minReforgeIlvl}`
    )
  }
})

test('P0-1 回归：匹配池 + 势力词 + 底材价格覆盖在开关关闭与开启双模式下均正常运行且不抛 ReferenceError', async () => {
  const bodyBase = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  assert.ok(bodyBase)
  const strMods = dataset.modifiers.filter((m) => m.modifierProfileId === bodyBase.modifierProfileId)
  const lifeMod = strMods.find((m) => m.source === 'natural' && m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = strMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = strMods.find((m) => m.source === 'natural' && m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  const hunterSuffix = strMods.find((m) =>
    m.affixType === 'suffix'
    && Array.isArray(m.influences)
    && m.influences.includes('hunter')
    && (m.tiers || []).some((t) => Number(t.weight) > 0 && Number(t.requiredLevel || 1) <= 85)
  )
  assert.ok(lifeMod && fireRes && coldRes && hunterSuffix, '应找到力量胸甲生命/双抗及狩猎者后缀词缀')

  const origIlvl = 86
  const poolInfReq = {
    mode: 'finished-item',
    baseId: bodyBase.id,
    itemLevel: origIlvl,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    baseCostOverrides: { cleanBaseChaos: 15 },
    explicitTargets: [
      makeTarget(bodyBase, origIlvl, lifeMod, { tierIdx: 0, poolId: 'p-1', pinned: true, index: 0 }),
      makeTarget(bodyBase, origIlvl, fireRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 1 }),
      makeTarget(bodyBase, origIlvl, coldRes, { tierIdx: 0, poolId: 's-1', pinned: false, index: 2 }),
      makeTarget(bodyBase, origIlvl, hunterSuffix, { tierIdx: 0, poolId: 's-1', pinned: false, index: 3 })
    ],
    targetPools: [
      { id: 'p-1', side: 'prefix', label: '前缀池', targetCount: 1 },
      { id: 's-1', side: 'suffix', label: '后缀三选二', targetCount: 2 }
    ]
  }

  // 开关关闭（valueMode: false）必须正常收敛，绝不因 infPriceSourceFor 抛出 ReferenceError
  const offRes = await optimizeFinishedEquipment({ ...poolInfReq, valueMode: false }, dataset, BASE_PRICES)
  assert.equal(offRes.valid, true, '开关关闭时匹配池+势力词+底材覆盖价必须求解成功')
  assert.equal(offRes.isPoolMode, true)
  assert.ok(offRes.plans.length > 0 && offRes.plans[0].expectedChaos > 0)

  // 开关开启（valueMode: true）同样正常收敛
  const onRes = await optimizeFinishedEquipment({ ...poolInfReq, valueMode: true }, dataset, BASE_PRICES)
  assert.equal(onRes.valid, true, '开关开启时匹配池+势力词+底材覆盖价必须求解成功')
  assert.equal(onRes.valueMode, true)
  assert.equal(onRes.isPoolMode, true)
  assert.ok(onRes.plans.length > 0 && onRes.plans[0].expectedChaos < offRes.plans[0].expectedChaos)
})

test('P1-1 缺价/限流防 0C 保护、0 挂单不静默登顶、P1-3 低物等上限指引与 P2-2 去重复标题', async () => {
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

  const strictRes = await optimizeFinishedEquipment({ ...baseReq, valueMode: false }, dataset, BASE_PRICES)
  const bps = deriveItemLevelBreakpoints(dataset, ringBase, origIlvl, { ...baseReq, valueMode: true }, BASE_PRICES)
  const lowBps = bps.filter((b) => !b.isOriginal)
  assert.ok(lowBps.length >= 1)
  const lowBp = lowBps[0]

  // 1) buildValueModeBaseCostOverrides 单元测试：限流 / 报错 / break 后缺失 (null) 绝不得返回 0 C！
  const origQuote80 = { quoteStatus: 'ok', referenceChaos: 80, matchedTotal: 25 }
  for (const [label, q] of [
    ['rate_limited', { quoteStatus: 'rate_limited', referenceChaos: null, matchedTotal: 0 }],
    ['error', { quoteStatus: 'error', referenceChaos: null, matchedTotal: 0 }],
    ['missing_after_break', null],
    ['empty', { quoteStatus: 'empty', referenceChaos: null, matchedTotal: 0 }]
  ]) {
    const res = buildValueModeBaseCostOverrides({}, lowBp, q, { originalBaseQuote: origQuote80 })
    assert.equal(
      res.overrides.cleanBaseChaos,
      80,
      `低物等底材处于 ${label} 时绝不能按 0 C 计价，必须保守回退至原物等实价 80 C`
    )
    assert.ok(res.baseMarketWarning && res.baseMarketWarning.length > 0, `${label} 必须输出明确中文估价警示`)
    if (label === 'empty') assert.equal(res.isBaseMarketEmpty, true)
    else assert.equal(res.isBaseMarketEmpty, false)
  }

  // 2) Case A: 低物等实价合理 -> 低物等获胜；检查 P1-3 步骤详单方向与 P2-2 无重复 iLvl
  const quotesCheapLow = { [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 8, matchedTotal: 30 } }
  for (const bp of lowBps) {
    quotesCheapLow[String(bp.itemLevel)] = { quoteStatus: 'ok', referenceChaos: 6, matchedTotal: 10 }
  }
  const valueResA = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesCheapLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResA.valid, true)
  const topA = valueResA.plans[0]
  assert.ok(topA.expectedChaos < strictRes.plans[0].expectedChaos)
  assert.ok(topA.recommendedItemLevel < origIlvl, '低物等底材便宜时应选出低物等方案')
  assert.doesNotMatch(
    topA.startingVariant?.label || '',
    /iLvl\s*\d+/i,
    'P2-2：startingVariant.label 不应再重复拼接 iLvl 区间（顶栏已有独立徽章）'
  )
  for (const st of topA.stages || []) {
    assert.doesNotMatch(
      String(st.actionSummary || ''),
      /物品等级\s*(?:≥|>=)/,
      `P1-3：低物等方案步骤详单绝不能写反为「物品等级 ≥」，实际：${st.actionSummary}`
    )
  }
  const baseStage = (topA.stages || []).find((s) => s.stageKind === 'base')
  if (baseStage) {
    assert.match(
      baseStage.actionSummary,
      new RegExp(`勿高于\\s*${topA.itemLevelBracket.max}`),
      `P1-3：低物等起手步骤应明确提示上限「勿高于 ${topA.itemLevelBracket.max}」，实际：${baseStage.actionSummary}`
    )
  }

  // 3) Case B: 低物等全为 0 挂单 (empty)，原物等有现货 (ok=10C) -> 0 挂单不得静默登顶 #1！
  const quotesAllEmptyLow = { [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 10, matchedTotal: 30 } }
  for (const bp of lowBps) {
    quotesAllEmptyLow[String(bp.itemLevel)] = { quoteStatus: 'empty', referenceChaos: null, matchedTotal: 0 }
  }
  const valueResEmpty = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesAllEmptyLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResEmpty.valid, true)
  assert.equal(
    valueResEmpty.plans[0].itemLevelBracket.isOriginal,
    true,
    'P1-1：全部低物等均为 0 挂单时，有货可买的原物等方案应排 #1，绝不能让 0 挂单底材静默登顶'
  )
  assert.equal(valueResEmpty.plans[0].isBaseMarketEmpty, false)
  const emptyAlt = valueResEmpty.plans.find((p) => p.isBaseMarketEmpty)
  assert.ok(emptyAlt, '理论更省但 0 挂单的低物等方案应保留在备选中并带 isBaseMarketEmpty 标记')
  assert.ok(emptyAlt.baseCostChaos >= 10, '0 挂单低物等方案底材价不得为 0 C')
  assert.ok(emptyAlt.baseMarketWarning.includes('暂无'), '0 挂单方案必须附带中文无货警示')

  // 4) Case C: 低物等查价过贵 -> 择优原物等
  const quotesExpensiveLow = { [String(origIlvl)]: { quoteStatus: 'ok', referenceChaos: 5, matchedTotal: 40 } }
  for (const bp of lowBps) {
    quotesExpensiveLow[String(bp.itemLevel)] = { quoteStatus: 'ok', referenceChaos: 5000, matchedTotal: 1 }
  }
  const valueResB = await optimizeFinishedEquipment(
    { ...baseReq, valueMode: true, valueModeBaseQuotes: quotesExpensiveLow },
    dataset,
    BASE_PRICES
  )
  assert.equal(valueResB.plans[0].recommendedItemLevel, origIlvl)
})

test('P1-2 市集查价放宽修复：成品不反加 ilvl.min、古灵 T6 放宽至 T1 模板、底材保留区间、脏状态不泄漏旧物等', async (t) => {
  const bodyBase = dataset.bases.find((b) => b.itemClass === 'BodyArmour' && /Body_Armours_str$/.test(b.modifierProfileId))
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === bodyBase.modifierProfileId && m.source === 'natural')
  const lifeMod = mods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  const lightRes = mods.find((m) => m.affixType === 'suffix' && m.groupId === 'LightningResistance')

  // 找出 T1 与 T6 词条模板不同的古灵家族（如 T6 攻击击中造成瘫痪 vs T1 攻击击中时有 #% 几率造成瘫痪）
  const diffEldritchFam = RAW_DATASET.eldritchImplicitFamilies.find((f) => {
    const t1 = (f.tiers || []).find((x) => Number(x.tier) === 1)
    const t6 = (f.tiers || []).find((x) => Number(x.tier) === 6)
    if (!t1 || !t6) return false
    const norm = (s) => String(s || '').replace(/\([^)]*\)|\d+/g, '#')
    return norm(t1.text) !== norm(t6.text)
  })
  assert.ok(diffEldritchFam, '数据集中应存在 T1 与 T6 文案不同的古灵隐式家族')
  const eldritchT1 = diffEldritchFam.tiers.find((x) => Number(x.tier) === 1)
  const eldritchT6 = diffEldritchFam.tiers.find((x) => Number(x.tier) === 6)

  // 1) synthesizeMarketQuoteRequest: 古灵 T6 在性价比模式下必须放宽至 T1 词条文本，且成品 minItemLevel 为 null
  const synthStrict = synthesizeMarketQuoteRequest(RAW_DATASET, {
    kind: 'finished',
    baseId: bodyBase.id,
    itemLevel: 86,
    valueMode: false,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [makeTarget(bodyBase, 86, lifeMod, { tierIdx: 0, index: 0 })],
    eldritchTargets: {
      [diffEldritchFam.source]: {
        enabled: true,
        familyId: diffEldritchFam.id,
        tierId: eldritchT6.id,
        tier: 6,
        minTier: 6,
        text: eldritchT6.text
      }
    }
  })
  const synthVm = synthesizeMarketQuoteRequest(RAW_DATASET, {
    kind: 'finished',
    baseId: bodyBase.id,
    itemLevel: 86,
    valueMode: true,
    variant: { kind: 'normal', influences: [] },
    explicitTargets: [makeTarget(bodyBase, 86, lifeMod, { tierIdx: 0, index: 0 })],
    eldritchTargets: {
      [diffEldritchFam.source]: {
        enabled: true,
        familyId: diffEldritchFam.id,
        tierId: eldritchT6.id,
        tier: 6,
        minTier: 6,
        text: eldritchT6.text
      }
    }
  })
  assert.equal(synthStrict.minItemLevel, null)
  assert.equal(synthVm.minItemLevel, null, 'P1-2：性价比模式成品查价不得反向强制添加 minItemLevel')
  assert.notEqual(
    synthStrict.itemText,
    synthVm.itemText,
    'P1-2：性价比模式古灵 T6 隐式应切换为 T1 模板而非保留 T6 专属词条'
  )
  assert.ok(
    synthVm.itemText.includes(String(eldritchT1.text).split(/\r?\n/)[0].replace(/\([^)]*\)/g, '').slice(0, 6)),
    `性价比模式成品文本应包含古灵 T1 词条文本 (${eldritchT1.text})`
  )

  // 2) CraftingMarketQuoteService: AND/COUNT 清除下限且成品查价不带 ilvl.min；底材查价保留 [min, max]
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
  await mqSvc.quote({ ...baseReq, valueMode: false })
  await mqSvc.quote({ ...baseReq, valueMode: true })
  const vmQ = capturedQueries[1].query.query
  for (const group of vmQ.stats) {
    for (const f of group.filters || []) {
      assert.equal(f.value?.min, undefined)
      assert.equal(f.value?.max, undefined)
    }
  }
  assert.equal(
    vmQ.filters?.misc_filters?.filters?.ilvl?.min,
    undefined,
    'P1-2：性价比模式成品查价严禁携带 ilvl.min 收紧成品检索'
  )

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

  // 3) Store 脏状态泄漏检查：修改 itemLevel 后 isDirty=true，再次查价不得泄漏过期 recommendedItemLevel
  withStorage(t)
  setActivePinia(createPinia())
  const seenPayloads = []
  withCraftingApi(t, {
    quoteOptimizerMarket: async (payload) => {
      seenPayloads.push(payload)
      return { ok: true, quoteStatus: 'ok', referenceChaos: 500, matchedTotal: 5, listings: [] }
    }
  })
  const store = useCraftOptimizerStore()
  store.autoSyncEnabled = false
  store.valueMode = true
  store.draft.baseId = bodyBase.id
  store.draft.itemLevel = 85
  store.draft.explicitTargets = [makeTarget(bodyBase, 85, lifeMod, { tierIdx: 0, index: 0 })]
  store.planResult = {
    valid: true,
    valueMode: true,
    plans: [{ candidateId: 'vm-38', valueMode: true, recommendedItemLevel: 38, expectedChaos: 10 }]
  }
  store.isDirty = false
  store.setItemLevel(86) // 触发脏状态
  assert.equal(store.isDirty, true)
  await store.quoteFinishedMarket()
  assert.equal(seenPayloads.length, 1)
  assert.equal(seenPayloads[0].minItemLevel, undefined, '成品查价不应设置 minItemLevel')
  assert.equal(seenPayloads[0].itemLevel, 86, '脏状态点查价必须使用当前草稿物等 86 而非过期推荐物等 38')
  store.dispose()
})

test('P2-3 中文去范围清洗全用例 & P2-4 性价比模式破裂底材 originalMinTierId 价格覆盖映射', async () => {
  // P2-3: 覆盖盲审列举的 5 组典型词缀 + 等级词缀保护
  assert.equal(stripSingleTierNumericRange('+(64—82) 点闪避值'), '闪避值')
  assert.equal(stripSingleTierNumericRange('+(10—20) 至 (30—40) 物理伤害'), '物理伤害')
  assert.equal(stripSingleTierNumericRange('附加 (10—14) 至 (21—26) 基础火焰伤害'), '附加基础火焰伤害')
  assert.equal(stripSingleTierNumericRange('移动速度提高 30%'), '移动速度提高')
  assert.equal(stripSingleTierNumericRange('移动速度加快 / 100% 几率避免被冰缓'), '移动速度加快 / 几率避免被冰缓')
  assert.equal(stripSingleTierNumericRange('等级 20 蛛之势'), '等级 20 蛛之势')

  // P2-4: 用户按原 T1 tierId 填写 fracturedBaseByTierId，开启性价比模式后仍可命中该破裂直购价
  const ringBase = dataset.bases.find((b) => b.itemClass === 'Ring' && Number(b.requiredLevel) <= 30)
  const ringMods = dataset.modifiers.filter((m) => m.modifierProfileId === ringBase.modifierProfileId && m.source === 'natural')
  const lifeMod = ringMods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = ringMods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')
  const coldRes = ringMods.find((m) => m.affixType === 'suffix' && m.groupId === 'ColdResistance')
  const t1LifeTarget = makeTarget(ringBase, 85, lifeMod, { tierIdx: 0, index: 0 })
  const origT1TierId = t1LifeTarget.minTierId

  const spec = resolveExplicitTargetSpec(dataset, ringBase, 85, t1LifeTarget, BASE_PRICES, { anyTier: true })
  assert.equal(spec.originalMinTierId, origT1TierId, 'anyTier 模式下应保留 originalMinTierId')

  const res = await optimizeFinishedEquipment({
    mode: 'finished-item',
    valueMode: true,
    baseId: ringBase.id,
    itemLevel: 85,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    baseCostOverrides: {
      cleanBaseChaos: 500,
      fracturedBaseByTierId: { [origT1TierId]: 12 }
    },
    explicitTargets: [
      t1LifeTarget,
      makeTarget(ringBase, 85, fireRes, { tierIdx: 0, index: 1 }),
      makeTarget(ringBase, 85, coldRes, { tierIdx: 0, index: 2 })
    ]
  }, dataset, BASE_PRICES)
  assert.equal(res.valid, true)
  const buyFracPlan = res.plans.find((p) => p.startingVariant?.acquisitionMode === 'buy-fractured')
  assert.ok(buyFracPlan, 'P2-4：用户手填原 T1 破裂价(12C) 在性价比模式下必须被正确命中并进入候选路线')
  assert.equal(buyFracPlan.baseCostChaos, 12)
})

test('P1-4 真实 IPC + CraftingService + CraftingTaskManager：启动非阻塞立即返回 taskId，取消立刻中止底材查价', async (t) => {
  let searchCallCount = 0
  const { pc } = createMockPriceCheck({
    searchDelayMs: 350,
    onSearch: () => { searchCallCount += 1 }
  })
  const { service, invoke, eventListeners } = mountRealCraftingIpc(t, { pc, minIntervalMs: 50 })
  await service.initialize()

  const ringBase = dataset.bases.find((b) => b.itemClass === 'Ring' && Number(b.requiredLevel) <= 30)
  const ringMods = dataset.modifiers.filter((m) => m.modifierProfileId === ringBase.modifierProfileId && m.source === 'natural')
  const lifeMod = ringMods.find((m) => m.affixType === 'prefix' && m.groupId === 'IncreasedLife')
  const fireRes = ringMods.find((m) => m.affixType === 'suffix' && m.groupId === 'FireResistance')

  const events = []
  eventListeners.add((msg) => events.push(msg))

  const t0 = Date.now()
  const { taskId } = await invoke('crafting-start-plan', {
    mode: 'finished-item',
    valueMode: true,
    baseId: ringBase.id,
    itemLevel: 85,
    variantMode: 'auto',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      makeTarget(ringBase, 85, lifeMod, { tierIdx: 0, index: 0 }),
      makeTarget(ringBase, 85, fireRes, { tierIdx: 0, index: 1 })
    ]
  })
  const elapsedMs = Date.now() - t0

  assert.ok(taskId, '应立即签发 taskId')
  assert.ok(elapsedMs < 250, `P1-4：crafting-start-plan 不得同步阻塞等待底材查价，实际耗时 ${elapsedMs}ms`)

  // 在首轮底材查价进行中立刻取消
  await new Promise((r) => setTimeout(r, 40))
  const cancelRes = await invoke('crafting-cancel-plan', taskId)
  assert.equal(cancelRes.success, true)
  assert.ok(events.some((e) => e.type === 'cancelled' && e.taskId === taskId), '取消后应立即推送 cancelled 事件')

  // 等待超过单轮 350ms 确认后续断点查价已被彻底中止（不会跑满 4 轮）
  await new Promise((r) => setTimeout(r, 450))
  assert.ok(searchCallCount <= 1, `取消后应立即中止后续底材查价，实际触发次数=${searchCallCount}`)
})

test('真实用户主链路全量冒烟：真实中文剪贴板 → Store 默认状态 → 真实 registerCraftingHandlers IPC → Worker 求解与市集查价（开关开/关各一遍）', async (t) => {
  withStorage(t)
  setActivePinia(createPinia())

  const { pc, capturedQueries } = createMockPriceCheck({
    basePriceByMaxIlvl: { default: 5, 85: 6, 86: 8 },
    finishedPriceChaos: 1800
  })
  const { invoke, eventListeners } = mountRealCraftingIpc(t, { pc, minIntervalMs: 0 })

  // 直接把 electronApi.crafting 桥接到真实 IPC handlers（零手写山寨 mock！）
  withCraftingApi(t, {
    parseOptimizerTarget: (rawText) => invoke('crafting-parse-optimizer-target', rawText),
    startPlan: (req, opts) => invoke('crafting-start-plan', req, opts),
    cancelPlan: (taskId) => invoke('crafting-cancel-plan', taskId),
    quoteOptimizerMarket: (payload) => invoke('crafting-quote-optimizer-market', payload),
    onPlanEvent: (cb) => {
      eventListeners.add(cb)
      return () => eventListeners.delete(cb)
    }
  })

  const realCnRingClipboard = [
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

  const store = useCraftOptimizerStore()
  store.autoSyncEnabled = false
  assert.equal(store.valueMode, false, '性价比模式默认必须关闭')

  // === 第 1 遍（开关关闭）：紫晶戒指完整主链路 ===
  const parsed = await store.parseTargetFromText(realCnRingClipboard, { autoRun: true })
  await waitForPlanIdle(store)

  assert.equal(parsed.explicitTargets.length, 3)
  const savedTierIds = store.draft.explicitTargets.map((x) => x.minTierId)
  assert.equal(store.planResult?.valid, true, `开关关闭求解应成功，planError=${store.planError}`)
  assert.ok(!store.planResult?.valueMode)
  const strictCost = store.topPlan.expectedChaos
  assert.ok(strictCost > 0)

  const strictFinishedQ = capturedQueries.find((q) => (q.query?.query?.stats?.[0]?.filters?.length || 0) >= 3)
  assert.ok(strictFinishedQ, '关闭开关时应发出带 T 级下限的成品市集查价')
  assert.ok(strictFinishedQ.query.query.stats[0].filters.every((f) => Number(f?.value?.min) > 0))

  // === 第 2 遍（开关开启）：仅切开关不手改载荷，通过真实 IPC + Worker 求解 + 并行市集查价 ===
  const queriesBeforeVm = capturedQueries.length
  store.setValueMode(true, { autoSync: false })
  await store.runOptimizationAndMarketQuote({ quoteMarket: true })
  await waitForPlanIdle(store)

  assert.equal(store.planResult?.valid, true)
  assert.equal(store.planResult?.valueMode, true)
  assert.ok(store.topPlan.expectedChaos < strictCost, `开启后 (${store.topPlan.expectedChaos}C) 应显著低于严格模式 (${strictCost}C)`)
  assert.equal(store.topPlan.targetTierRanges.length, 3)
  for (const st of store.topPlan.stages || []) {
    assert.doesNotMatch(String(st.actionSummary || ''), /物品等级\s*(?:≥|>=)/, '低物等步骤详单不得写反物等方向')
  }

  const vmQueries = capturedQueries.slice(queriesBeforeVm)
  const baseQueries = vmQueries.filter((q) => !(q.query?.query?.stats?.[0]?.filters?.length > 0))
  const vmFinishedQ = vmQueries.find((q) => (q.query?.query?.stats?.[0]?.filters?.length || 0) >= 3)
  assert.ok(baseQueries.length >= 2, '开启后真实 CraftingService 应对各物等断点预取底材市集实价')
  assert.ok(vmFinishedQ, '开启后应并行发出放宽后的成品市集查价')
  for (const f of vmFinishedQ.query.query.stats[0].filters) {
    assert.equal(f.value?.min, undefined, `性价比模式成品查价词缀 ${f.id} 不应带 T 级下限`)
  }
  assert.equal(
    vmFinishedQ.query.query.filters?.misc_filters?.filters?.ilvl?.min,
    undefined,
    '性价比模式成品查价不应反向收紧 ilvl.min'
  )

  // === 额外覆盖深渊珠宝中文剪贴板（开关开启）===
  const realCnAbyssJewel = [
    '物品类别: 深渊珠宝',
    '稀 有 度: 稀有',
    '噬魂之凝',
    '苍白之凝珠宝',
    '--------',
    '物品等级: 84',
    '--------',
    '+36 最大生命',
    '+14% 火焰抗性'
  ].join('\n')
  await store.parseTargetFromText(realCnAbyssJewel, { autoRun: true })
  await waitForPlanIdle(store)
  assert.equal(store.planResult?.valid, true)
  assert.equal(store.planResult?.valueMode, true)
  assert.ok(store.topPlan?.expectedChaos > 0)
  assert.ok(store.topPlan?.targetTierRanges?.length >= 2)

  // 关闭开关还原紫晶戒指验证草稿 T 级保留
  await store.parseTargetFromText(realCnRingClipboard, { autoRun: false })
  store.setValueMode(false, { autoSync: false })
  assert.deepEqual(store.draft.explicitTargets.map((x) => x.minTierId), savedTierIds)

  store.dispose()
})

test('前端 SSR 渲染校验：性价比模式开关、0 挂单警示、原物等对照中性色胶囊与中文 T 级区间', async (t) => {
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
      emptyCheaperHint: '注：更低物等 iLvl 30~38 理论期望更低，但市集当前暂无该物等底材挂单，已保留在备选路线供参考',
      breakpointComparisons: [
        { itemLevel: 85, bracketLabel: 'iLvl 85（原物等）', isOriginal: true, basePriceSource: 'market', baseMarketChaos: 5, bestExpectedChaos: 180, bestBaseCostChaos: 5, blockedJunkPercent: 0 },
        { itemLevel: 54, bracketLabel: 'iLvl 44~54', isOriginal: false, basePriceSource: 'market', baseMarketChaos: 8, bestExpectedChaos: 95, bestBaseCostChaos: 8, blockedJunkPercent: 34.5 }
      ]
    },
    plans: [
      {
        candidateId: 'vm-ilvl54::cand-1',
        rank: 1,
        valueMode: true,
        recommendedItemLevel: 54,
        originalItemLevel: 85,
        itemLevelBracket: { min: 44, max: 54, itemLevel: 54, isOriginal: false, originalItemLevel: 85 },
        name: '点金重铸循环',
        summaryTag: '白底起手 · 直洗成型',
        startingVariant: { kind: 'normal', label: '普通白底直做（紫晶戒指）' },
        expectedChaos: 95,
        p50Chaos: 72,
        p90Chaos: 190,
        baseCostChaos: 8,
        craftCostChaos: 87,
        reliable: true,
        isBaseMarketEmpty: false,
        baseMarketWarning: '',
        targetTierRanges: [
          { id: 't1', affixType: 'prefix', sideLabel: '前缀', name: '最大生命', pinned: true, poolLabel: '', bestTier: 1, worstTier: 7, tierRangeLabel: 'T1~T7', sourceChannel: '自然', detailNote: 'iLvl 54 可出 T1~T7' }
        ],
        stages: [],
        shoppingList: [],
        breakEvenNotes: []
      },
      {
        candidateId: 'vm-ilvl85::cand-orig',
        rank: 2,
        valueMode: true,
        recommendedItemLevel: 85,
        originalItemLevel: 85,
        itemLevelBracket: { min: 85, max: 85, itemLevel: 85, isOriginal: true, originalItemLevel: 85 },
        name: '原物等对照方案',
        summaryTag: '白底起手 · 直洗成型',
        startingVariant: { kind: 'normal', label: '普通白底直做（紫晶戒指）' },
        expectedChaos: 180,
        p50Chaos: 140,
        p90Chaos: 350,
        baseCostChaos: 5,
        craftCostChaos: 175,
        reliable: true,
        isBaseMarketEmpty: false,
        baseMarketWarning: '',
        targetTierRanges: [
          { id: 't1', affixType: 'prefix', sideLabel: '前缀', name: '最大生命', pinned: true, poolLabel: '', bestTier: 1, worstTier: 7, tierRangeLabel: 'T1~T7', sourceChannel: '自然', detailNote: 'iLvl 85 可出 T1~T7' }
        ],
        stages: [],
        shoppingList: [],
        breakEvenNotes: []
      }
    ]
  }

  // 选低物等最优方案：省钱胶囊为绿色 is-success，包含勿高于 54 与无挂单提示
  const htmlTop = await renderToString(app)
  assert.match(htmlTop, /性价比模式/)
  assert.match(htmlTop, /任意 T/)
  assert.match(htmlTop, /性价比模式 · 目标词缀可出 T 级区间/)
  assert.match(htmlTop, /勿高于 54/)
  assert.match(htmlTop, /value-mode-status-pill is-success/)
  assert.match(htmlTop, /性价比 · 不限 T 级与物等/)
  assert.match(htmlTop, /市集当前暂无该物等底材挂单/)
  assert.doesNotMatch(htmlTop, /\[object Object\]/)

  // 选中原物等对照方案（P2-1）：胶囊必须为中性色 is-neutral 而非绿色 is-success！
  store.selectCandidate('vm-ilvl85::cand-orig')
  const htmlOrig = await renderToString(app)
  assert.match(htmlOrig, /value-mode-status-pill is-neutral/)
  assert.match(htmlOrig, /原物等对照方案/)
  assert.doesNotMatch(htmlOrig, /value-mode-status-pill is-success/)
})
