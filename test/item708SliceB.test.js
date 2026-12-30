import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { getServer } from '../shared/serverMode.js'
import { CrowdsourcedPriceProvider } from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import { CostEstimator } from '../electron/modules/pobAdvisor/costEstimator.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { runReferenceDiff } from '../electron/modules/pobAdvisor/referenceDiff.js'
import { TradeAdvisor } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import {
  CraftingPriceService,
  buildPlanPricingContext,
  estimateResources
} from '../electron/modules/crafting/priceService.js'
import { CraftingService } from '../electron/modules/crafting/service.js'
import { registerCraftingHandlers } from '../electron/modules/ipc/crafting.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'

function createCrowdsourcedProvider({ realm = 'cn', league = '测试赛季', itemsByKey = {}, now = () => Date.now() } = {}) {
  const provider = new CrowdsourcedPriceProvider({ realm, now })
  provider.cachedEnvelope = {
    version: 1,
    etag: 'test-etag',
    fetchedAt: now(),
    snapshot: {
      schemaVersion: 1,
      generatedAt: new Date(now()).toISOString(),
      realms: {
        [realm]: {
          leagues: {
            [league]: {
              updatedAt: new Date(now()).toISOString(),
              chaosPerDivine: 150,
              itemsByKey
            }
          }
        }
      }
    }
  }
  return provider
}

// ============================================================================
// 1. PoB Gem Upgrade Cost Replacement (Crowdsourced + Main Catalog + Fallback)
// ============================================================================
test('Item 708 Slice B - PoB 宝石成本查询：众包变体、转质宝石、强辅 gem1 回退、主价格库与严格双服隔离', () => {
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const updatedAt = new Date(nowMs - 10 * 60 * 1000).toISOString()

  const cnCrowdsourced = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'S30',
    now: () => nowMs,
    itemsByKey: {
      'gem:enlighten-support:l3:q0:c0': {
        itemKey: 'gem:enlighten-support:l3:q0:c0',
        kind: 'gem',
        category: 'gem',
        nameZh: '启蒙（辅）(3级)',
        nameEn: 'Enlighten Support (Lv3)',
        chaosValue: 600,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem:enlighten-support:l4:q0:c1': {
        itemKey: 'gem:enlighten-support:l4:q0:c1',
        kind: 'gem',
        category: 'gem',
        nameZh: '启蒙（辅）(4级)',
        nameEn: 'Enlighten Support (Lv4)',
        chaosValue: 2400,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem:lightning-strike:l20:q20:c0': {
        itemKey: 'gem:lightning-strike:l20:q20:c0',
        kind: 'gem',
        category: 'gem',
        nameZh: '闪电打击',
        nameEn: 'Lightning Strike',
        chaosValue: 5,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem:vaal-grace:l21:q20:c1': {
        itemKey: 'gem:vaal-grace:l21:q20:c1',
        kind: 'gem',
        category: 'gem',
        nameZh: '瓦尔：优雅',
        nameEn: 'Vaal Grace',
        chaosValue: 180,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem:penance-brand:l20:q20:c0:dalt_x': {
        itemKey: 'gem:penance-brand:l20:q20:c0:dalt_x',
        kind: 'gem',
        category: 'gem',
        nameZh: '辐照之忏悔烙印',
        nameEn: 'Penance Brand of Dissipation',
        chaosValue: 95,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem:awakened-gmp-support:l5:q20:c0': {
        itemKey: 'gem:awakened-gmp-support:l5:q20:c0',
        kind: 'gem',
        category: 'gem',
        nameZh: '高阶多重投射（强辅）',
        nameEn: 'Awakened Greater Multiple Projectiles Support',
        chaosValue: 4500,
        confidence: 'crowdsourced',
        updatedAt
      },
      'gem1:awakened-multistrike-support': {
        itemKey: 'gem1:awakened-multistrike-support',
        kind: 'gem',
        category: 'gem',
        nameZh: '多重打击（强辅）',
        nameEn: 'Awakened Multistrike Support',
        chaosValue: 18000,
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  // Also test localOverlay override
  cnCrowdsourced.mergeLocalObservation('S30', {
    itemKey: 'gem:spark:l20:q23:c1',
    kind: 'gem',
    category: 'gem',
    nameZh: '电球',
    nameEn: 'Spark',
    chaosValue: 75,
    confidence: 'crowdsourced',
    updatedAt: new Date(nowMs).toISOString()
  })

  const cnPriceDbProvider = {
    getCachedCatalogSync: () => ({
      fetchedAt: nowMs - 5 * 60 * 1000,
      chaosPerDivine: 150,
      crowdsourcedByKey: {
        'gem:determination:l21:q20:c1': {
          itemKey: 'gem:determination:l21:q20:c1',
          kind: 'gem',
          category: 'gem',
          nameZh: '坚定',
          nameEn: 'Determination',
          chaosValue: 220,
          confidence: 'crowdsourced',
          updatedAt
        }
      },
      indexes: {
        exactByName: {
          "gemcutter's prism": { chaosValue: 2 },
          '宝石匠的棱镜': { chaosValue: 2 }
        },
        gems: {
          'arc': [
            { name: 'Arc', gemLevel: 20, gemQuality: 20, corrupted: false, chaosValue: 14 },
            { name: 'Arc', gemLevel: 21, gemQuality: 20, corrupted: true, chaosValue: 110 }
          ]
        }
      }
    })
  }

  const estimator = new CostEstimator({
    server: getServer('cn'),
    cnPriceDbProvider,
    crowdsourcedPriceProvider: cnCrowdsourced,
    getLeague: () => 'S30',
    now: () => nowMs
  })

  // Direct crowdsourced gem keys + short name ("Enlighten" without "Support")
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Enlighten', level: 3, quality: 0, corrupted: false })?.chaos, 600)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Enlighten Support', level: 4, quality: 0, corrupted: true })?.chaos, 2400)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Vaal Grace', level: 21, quality: 20, corrupted: true })?.chaos, 180)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: '瓦尔·优雅', level: 21, quality: 20, corrupted: true })?.chaos, 180)

  // Transfigured gem by EN and ZH name
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Penance Brand of Dissipation', level: 20, quality: 20, corrupted: false })?.chaos, 95)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: '辐照之忏悔烙印', level: 20, quality: 20, corrupted: false })?.chaos, 95)

  // Awakened short slug + gem1 fallback
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Awakened Greater Multiple Projectiles Support', level: 5, quality: 20, corrupted: false })?.chaos, 4500)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Awakened Multistrike Support', level: 5, quality: 20, corrupted: false })?.chaos, 18000)

  // cnPriceDbProvider crowdsourcedByKey + localOverlay + main catalog indexes.gems
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Determination', level: 21, quality: 20, corrupted: true })?.chaos, 220)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Spark', level: 20, quality: 23, corrupted: true })?.chaos, 75)
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Arc', level: 21, quality: 20, corrupted: true })?.chaos, 110)

  // Unmatched returns null
  assert.equal(estimator.lookupGemVariantPrice({ gemName: 'Nonexistent Skill Gem', level: 20, quality: 20, corrupted: false }), null)

  // estimateGemUpgradeCost branches:
  // 1) levelMax: Enlighten -> 600C (replaces hardcoded 10~20C)
  const enlMax = estimator.estimateGemUpgradeCost({ kind: 'levelMax', toGem: 'Enlighten', toLevel: 3 })
  assert.equal(enlMax.chaos, 600)
  assert.equal(enlMax.confidence, 'live')

  // 2) level21: Enlighten Lv4 -> 2400C, Determination Lv21 -> 220C (replaces hardcoded 35~45C)
  const enl4 = estimator.estimateGemUpgradeCost({ kind: 'level21', toGem: 'Enlighten', toLevel: 4 })
  assert.equal(enl4.chaos, 2400)
  const det21 = estimator.estimateGemUpgradeCost({ kind: 'level21', toGem: 'Determination', toLevel: 21 })
  assert.equal(det21.chaos, 220)

  // 3) quality23: Spark -> 75C (replaces gcp * 10 = 20C)
  const spark23 = estimator.estimateGemUpgradeCost({ kind: 'quality23', toGem: 'Spark', toLevel: 20, toQuality: 23 })
  assert.equal(spark23.chaos, 75)

  // 4) replaceSupport: Awakened Multistrike -> 18000C via gem1 fallback (replaces hardcoded 8~15C)
  const awkMulti = estimator.estimateGemUpgradeCost({ kind: 'replaceSupport', toGem: 'Awakened Multistrike Support', toLevel: 5, toQuality: 20 })
  assert.equal(awkMulti.chaos, 18000)

  // 5) quality20: cheaper of missingQ * gcp vs ready-made 20/20 market price
  //    Lightning Strike 20/20 = 5C vs 20*2C = 40C -> picks 5C!
  const lsQ20 = estimator.estimateGemUpgradeCost({ kind: 'quality20', toGem: 'Lightning Strike', fromQuality: 0, toQuality: 20 })
  assert.equal(lsQ20.chaos, 5)
  //    Penance Brand of Dissipation 20/20 = 95C vs 2*2C = 4C -> picks 4C GCP!
  const pbQ20 = estimator.estimateGemUpgradeCost({ kind: 'quality20', toGem: 'Penance Brand of Dissipation', fromQuality: 18, toQuality: 20 })
  assert.equal(pbQ20.chaos, 4)

  // 6) Safe fallback when gem is missing from all catalogs
  const fallback21 = estimator.estimateGemUpgradeCost({ kind: 'level21', toGem: 'Unknown Gem XYZ', toLevel: 21 })
  assert.equal(fallback21.chaos, 45)
  assert.equal(fallback21.confidence, 'baseline')

  // 7) Strict realm isolation: international estimator NEVER reads CN providers
  const intlCatalog = {
    fetchedAt: nowMs,
    chaosPerDivine: 160,
    indexes: {
      exactByName: { "gemcutter's prism": { chaosValue: 1.5 } },
      gems: {
        'enlighten support': [
          { name: 'Enlighten Support', gemLevel: 3, gemQuality: 0, corrupted: false, chaosValue: 500 }
        ]
      }
    }
  }
  const intlEstimator = new CostEstimator({
    server: getServer('international'),
    cnPriceDbProvider, // even if mistakenly injected, must be ignored
    crowdsourcedPriceProvider: cnCrowdsourced, // realm='cn', must be ignored on international
    poeNinjaPriceProvider: { memoryCache: new Map([['Settlers', intlCatalog]]) },
    getLeague: () => 'Settlers',
    now: () => nowMs
  })
  assert.equal(intlEstimator.lookupGemVariantPrice({ gemName: 'Enlighten', level: 3, quality: 0, corrupted: false })?.chaos, 500)
  assert.equal(intlEstimator.lookupGemVariantPrice({ gemName: 'Determination', level: 21, quality: 20, corrupted: true }), null)
})

test('Item 708 Slice B - PobAdvisorService 透传 crowdsourcedPriceProvider 且 referenceDiff 补传 toGem/toLevel', async () => {
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const crowd = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'S30',
    now: () => nowMs,
    itemsByKey: {
      'gem:multistrike-support:l20:q20:c0': {
        itemKey: 'gem:multistrike-support:l20:q20:c0',
        kind: 'gem',
        category: 'gem',
        nameZh: '多重打击（辅）',
        nameEn: 'Multistrike Support',
        chaosValue: 65,
        confidence: 'crowdsourced',
        updatedAt: new Date(nowMs).toISOString()
      },
      'gem:lightning-strike:l21:q20:c1': {
        itemKey: 'gem:lightning-strike:l21:q20:c1',
        kind: 'gem',
        category: 'gem',
        nameZh: '闪电打击',
        nameEn: 'Lightning Strike',
        chaosValue: 320,
        confidence: 'crowdsourced',
        updatedAt: new Date(nowMs).toISOString()
      }
    }
  })

  const pobService = new PobAdvisorService({
    server: getServer('cn'),
    userData: os.tmpdir(),
    crowdsourcedPriceProvider: crowd
  })
  assert.equal(pobService.costEstimator.crowdsourcedPriceProvider, crowd)
  assert.equal(pobService.tradeAdvisor.crowdsourcedPriceProvider, crowd)
  assert.equal(pobService.tradeAdvisor.costEstimator, pobService.costEstimator)

  // Verify runReferenceDiff passes toGem/toLevel in both estimateSupportSwapCost and estimateReferenceGemCost
  const fakeRuntime = {
    async call(method) {
      if (method === 'loadBuildXml') {
        return {
          summary: { level: 95, dps: 2000000, ehp: 50000 },
          metrics: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20 },
          slots: [],
          flasks: [],
          jewels: [],
          skills: [
            {
              index: 1,
              isMain: true,
              enabled: true,
              gems: [
                { gemIndex: 1, name: 'Lightning Strike', level: 21, quality: 20, enabled: true, isSupport: false },
                { gemIndex: 2, name: 'Multistrike Support', level: 20, quality: 20, enabled: true, isSupport: true }
              ]
            }
          ]
        }
      }
      if (method === 'evaluateReferenceDiffBatch') {
        return {
          slotResults: [],
          jewelResults: [],
          mainSupportSwapResult: {
            ok: true,
            groupIndex: 1,
            before: { dps: 1000000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75 },
            after: { dps: 1300000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75 },
            delta: { dpsPct: 30, ehpPct: 0 },
            patch: { type: 'replaceSupports' }
          },
          gemUpgradeResults: [
            {
              id: 'ref-gem-1-Lightning Strike',
              ok: true,
              before: { dps: 1000000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75 },
              after: { dps: 1120000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75 },
              delta: { dpsPct: 12, ehpPct: 0 },
              patch: { type: 'upgradeGem' }
            }
          ]
        }
      }
      return {}
    }
  }

  const currentSnapshot = {
    summary: { level: 95, dps: 1000000, ehp: 50000 },
    metrics: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20 },
    slots: [],
    flasks: [],
    jewels: [],
    skills: [
      {
        index: 1,
        isMain: true,
        enabled: true,
        gems: [
          { gemIndex: 1, name: 'Lightning Strike', level: 20, quality: 20, enabled: true, isSupport: false },
          { gemIndex: 2, name: 'Ruthless Support', level: 20, quality: 20, enabled: true, isSupport: true }
        ]
      }
    ]
  }

  const diff = await runReferenceDiff(fakeRuntime, {
    currentXml: '<PathOfBuilding/>',
    currentSnapshot,
    referenceXml: '<PathOfBuilding/>',
    league: 'S30',
    server: getServer('cn'),
    costEstimator: pobService.costEstimator,
    enableCraftRescue: false,
    enableBundleProbe: false
  })

  const supCard = diff.items.find((c) => c.subType === 'supportSet')
  const gemCard = diff.items.find((c) => c.subType === 'gem')
  assert.ok(supCard, '应产出辅助组合卡片')
  assert.ok(gemCard, '应产出主技能宝石升级卡片')
  assert.equal(supCard.costEstimate.chaos, 65, '辅助替换应命中众包 65C 真实价')
  assert.equal(gemCard.costEstimate.chaos, 320, '21/20 主技能应命中众包 320C 真实价')
})

// ============================================================================
// 2. PoB Unique 0ms Reference Price & Safe 1.5x Budget Prefilter
// ============================================================================
test('Item 708 Slice B - PoB 暗金 0ms 参考价查询（6L 优先、高方差标红、单上报保留）与 1.5x 安全预算预筛', async () => {
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const updatedAt = new Date(nowMs).toISOString()

  const crowd = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'S30',
    now: () => nowMs,
    itemsByKey: {
      'unique:mageblood': {
        itemKey: 'unique:mageblood',
        kind: 'unique',
        category: 'unique',
        nameZh: '魔血',
        nameEn: 'Mageblood',
        chaosValue: 18000, // 120D @ 150 C/D
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique:headhunter': {
        itemKey: 'unique:headhunter',
        kind: 'unique',
        category: 'unique',
        nameZh: '猎首',
        nameEn: 'Headhunter',
        chaosValue: 12000, // 80D
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique:paradoxica': {
        itemKey: 'unique:paradoxica',
        kind: 'unique',
        category: 'unique',
        nameZh: '悖论',
        nameEn: 'Paradoxica',
        chaosValue: 3000, // 20D, HIGH_VARIANCE -> MUST NOT be prefiltered!
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique:the-squire': {
        itemKey: 'unique:the-squire',
        kind: 'unique',
        category: 'unique',
        nameZh: '侍从',
        nameEn: 'The Squire',
        chaosValue: 4500, // 30D, single_reporter -> MUST NOT be prefiltered!
        confidence: 'single_reporter',
        updatedAt
      },
      'unique:ryslathas-coil': {
        itemKey: 'unique:ryslathas-coil',
        kind: 'unique',
        category: 'unique',
        nameZh: '瑞斯拉萨之缠',
        nameEn: "Ryslatha's Coil",
        chaosValue: 1050, // 7D <= 5D * 1.5 (7.5D) -> MUST NOT be prefiltered!
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique:lightning-coil': {
        itemKey: 'unique:lightning-coil',
        kind: 'unique',
        category: 'unique',
        nameZh: '雷语',
        nameEn: 'Lightning Coil',
        chaosValue: 30, // 0L
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique6l:lightning-coil': {
        itemKey: 'unique6l:lightning-coil',
        kind: 'unique',
        category: 'unique',
        nameZh: '雷语',
        nameEn: 'Lightning Coil',
        chaosValue: 300, // 6L = 2D
        confidence: 'crowdsourced',
        updatedAt
      },
      'unique6l:the-brass-dome': {
        itemKey: 'unique6l:the-brass-dome',
        kind: 'unique',
        category: 'unique',
        nameZh: '巨铜之顶',
        nameEn: 'The Brass Dome',
        chaosValue: 2250, // 6L = 15D > 5D * 1.5
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  const estimator = new CostEstimator({
    server: getServer('cn'),
    crowdsourcedPriceProvider: crowd,
    priceCheckService: { getStatus: () => ({ league: 'S30', dcRate: { value: 150 } }) },
    getLeague: () => 'S30',
    now: () => nowMs
  })

  // Direct lookupUniqueReferencePrice checks
  const lc0 = estimator.lookupUniqueReferencePrice({ uniqueName: 'Lightning Coil', links: 0 })
  const lc6 = estimator.lookupUniqueReferencePrice({ uniqueName: 'Lightning Coil', links: 6 })
  assert.equal(lc0.chaosValue, 30)
  assert.equal(lc0.links, 0)
  assert.equal(lc6.chaosValue, 300)
  assert.equal(lc6.divineValue, 2)
  assert.equal(lc6.links, 6)

  const para = estimator.lookupUniqueReferencePrice({ uniqueName: 'Paradoxica' })
  assert.equal(para.highVariance, true)
  assert.match(para.displayHint, /词缀浮动大/)

  const squire = estimator.lookupUniqueReferencePrice({ uniqueName: 'The Squire' })
  assert.equal(squire.confidence, 'single_reporter')

  // TradeAdvisor.scanSlot budget prefilter test (Belt slot wearing Headhunter, budget = 5D):
  // Screened candidates:
  //   1. Mageblood (120D > 7.5D, reliable, non-high-variance) -> SKIPPED!
  //   2. Paradoxica (20D > 7.5D, highVariance: true) -> NOT skipped!
  //   3. The Squire (30D > 7.5D, single_reporter) -> NOT skipped!
  // Plus 3b same-unique upgrade:
  //   4. Headhunter (80D > 7.5D, sourceKind: 'unique_upgrade') -> NOT skipped!
  const queriedUniqueNames = []
  const fakeTradeClient = {
    origin: 'https://www.pathofexile.com',
    async search(_league, payload) {
      if (payload?.query?.name) {
        queriedUniqueNames.push(payload.query.name)
      }
      return { id: 'q1', total: 0, result: [] }
    },
    async fetch() {
      return { result: [] }
    }
  }

  const advisor = new TradeAdvisor({
    tradeClient: fakeTradeClient,
    server: getServer('international'), // English query names for clean assertion
    costEstimator: new CostEstimator({
      server: getServer('international'),
      crowdsourcedPriceProvider: createCrowdsourcedProvider({
        realm: 'international',
        league: 'Settlers',
        now: () => nowMs,
        itemsByKey: {
          'unique:mageblood': { itemKey: 'unique:mageblood', kind: 'unique', category: 'unique', nameEn: 'Mageblood', chaosValue: 18000, confidence: 'crowdsourced', updatedAt },
          'unique:headhunter': { itemKey: 'unique:headhunter', kind: 'unique', category: 'unique', nameEn: 'Headhunter', chaosValue: 12000, confidence: 'crowdsourced', updatedAt },
          'unique:paradoxica': { itemKey: 'unique:paradoxica', kind: 'unique', category: 'unique', nameEn: 'Paradoxica', chaosValue: 3000, confidence: 'crowdsourced', updatedAt },
          'unique:the-squire': { itemKey: 'unique:the-squire', kind: 'unique', category: 'unique', nameEn: 'The Squire', chaosValue: 4500, confidence: 'single_reporter', updatedAt },
          'unique:ryslathas-coil': { itemKey: 'unique:ryslathas-coil', kind: 'unique', category: 'unique', nameEn: "Ryslatha's Coil", chaosValue: 1050, confidence: 'crowdsourced', updatedAt }
        }
      }),
      priceCheckService: { getStatus: () => ({ league: 'Settlers', dcRate: { value: 150 } }) },
      getLeague: () => 'Settlers',
      now: () => nowMs
    }),
    waitImpl: async () => {}
  })

  const fakeRuntime = {
    async call(method) {
      if (method === 'screenSlotUniques') {
        return {
          candidates: [
            { uniqueName: 'Mageblood', baseName: 'Heavy Belt', score: 15 },
            { uniqueName: 'Paradoxica', baseName: 'Vaal Rapier', score: 10 },
            { uniqueName: 'The Squire', baseName: 'Elegant Round Shield', score: 8 }
          ]
        }
      }
      return {}
    }
  }

  const fakeSession = {
    league: 'Settlers',
    effectiveXml: '<PathOfBuilding/>',
    preferences: { budgetDivine: 5, objective: 'balanced', tradeOnlineStatus: 'instant' },
    snapshot: {
      metrics: { fireRes: 75, coldRes: 75, lightningRes: 75 },
      slots: [
        { slotName: 'Belt', equipped: true, isUnique: true, name: 'Headhunter', baseName: 'Leather Belt', itemType: 'Belt', mods: [] }
      ],
      skills: []
    },
    localOptimizations: {
      slotWeights: [
        {
          slotName: 'Belt',
          itemType: 'Belt',
          itemName: 'Headhunter',
          baseName: 'Leather Belt',
          currentMods: [],
          statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 1 }]
        }
      ]
    }
  }

  const scanRes = await advisor.scanSlot({
    runtime: fakeRuntime,
    session: fakeSession,
    slotName: 'Belt',
    league: 'Settlers'
  })

  // Mageblood MUST be skipped before hitting tradeClient.search
  assert.equal(queriedUniqueNames.includes('Mageblood'), false, '超预算 1.5x 的可靠非高方差暗金必须 0ms 跳过官网查询')
  // Paradoxica (highVariance), The Squire (single_reporter), Headhunter (unique_upgrade) MUST NOT be skipped
  assert.equal(queriedUniqueNames.includes('Paradoxica'), true, '高方差暗金绝不可被预算预筛误杀')
  assert.equal(queriedUniqueNames.includes('The Squire'), true, 'single_reporter 低置信暗金绝不可被预算预筛误杀')
  assert.equal(queriedUniqueNames.includes('Headhunter'), true, '同款升级 unique_upgrade 绝不可被预算预筛误杀')

  const mbRoute = scanRes.diagnostics.routes.find((r) => r.key === 'unique:Mageblood')
  assert.equal(mbRoute?.skippedByBudgetPrefilter, true)
  assert.equal(mbRoute?.referencePriceDivine, 120)
  assert.equal(scanRes.diagnostics.uniqueBudgetPrefiltered.length, 1)
  assert.equal(scanRes.diagnostics.uniqueBudgetPrefiltered[0].uniqueName, 'Mageblood')

  // Edge-of-budget test: Ryslatha's Coil (7D <= 5 * 1.5 = 7.5D) must NOT be skipped
  queriedUniqueNames.length = 0
  const edgeRuntime = {
    async call(method) {
      if (method === 'screenSlotUniques') {
        return { candidates: [{ uniqueName: "Ryslatha's Coil", baseName: 'Studded Belt', score: 9 }] }
      }
      return {}
    }
  }
  await advisor.scanSlot({
    runtime: edgeRuntime,
    session: {
      ...fakeSession,
      snapshot: {
        ...fakeSession.snapshot,
        slots: [{ slotName: 'Belt', equipped: true, isUnique: false, itemType: 'Belt', mods: [] }]
      }
    },
    slotName: 'Belt',
    league: 'Settlers'
  })
  assert.equal(queriedUniqueNames.includes("Ryslatha's Coil"), true, '预算 1.5x 缓冲边界内的暗金不得误杀')

  // 6L Body Armour slot prefilter test: uses unique6l:<slug>
  const queriedBodyNames = []
  const bodyAdvisor = new TradeAdvisor({
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      async search(_league, payload) {
        if (payload?.query?.name) queriedBodyNames.push(payload.query.name)
        return { id: 'q2', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    },
    server: getServer('international'),
    costEstimator: new CostEstimator({
      server: getServer('international'),
      crowdsourcedPriceProvider: createCrowdsourcedProvider({
        realm: 'international',
        league: 'Settlers',
        now: () => nowMs,
        itemsByKey: {
          'unique6l:lightning-coil': { itemKey: 'unique6l:lightning-coil', kind: 'unique', category: 'unique', nameEn: 'Lightning Coil', chaosValue: 300, confidence: 'crowdsourced', updatedAt },
          'unique6l:the-brass-dome': { itemKey: 'unique6l:the-brass-dome', kind: 'unique', category: 'unique', nameEn: 'The Brass Dome', chaosValue: 2250, confidence: 'crowdsourced', updatedAt }
        }
      }),
      priceCheckService: { getStatus: () => ({ league: 'Settlers', dcRate: { value: 150 } }) },
      getLeague: () => 'Settlers',
      now: () => nowMs
    }),
    waitImpl: async () => {}
  })
  const bodyRes = await bodyAdvisor.scanSlot({
    runtime: {
      async call(method) {
        if (method === 'screenSlotUniques') {
          return {
            candidates: [
              { uniqueName: 'Lightning Coil', baseName: 'Desert Brigandine', score: 11 },
              { uniqueName: 'The Brass Dome', baseName: 'Gladiator Plate', score: 12 }
            ]
          }
        }
        return {}
      }
    },
    session: {
      league: 'Settlers',
      effectiveXml: '<PathOfBuilding/>',
      preferences: { budgetDivine: 5, objective: 'balanced', tradeOnlineStatus: 'instant' },
      snapshot: {
        metrics: { fireRes: 75, coldRes: 75, lightningRes: 75 },
        slots: [{ slotName: 'Body Armour', equipped: true, isUnique: false, itemType: 'Body Armour', raw: 'Sockets: R-G-B-R-G-B', mods: [] }],
        skills: []
      },
      localOptimizations: {
        slotWeights: [{ slotName: 'Body Armour', itemType: 'Body Armour', currentMods: [], statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 1 }] }]
      }
    },
    slotName: 'Body Armour',
    league: 'Settlers'
  })
  assert.equal(queriedBodyNames.includes('Lightning Coil'), true, '6L 雷语 2D 在 5D 预算内正常查询')
  assert.equal(queriedBodyNames.includes('The Brass Dome'), false, '6L 巨铜之顶 15D > 7.5D 应被 0ms 跳过')
  const lcRoute = bodyRes.diagnostics.routes.find((r) => r.key === 'unique:Lightning Coil')
  assert.equal(lcRoute?.referencePriceDivine, 2)
})

// ============================================================================
// 3. Crafting Simulator Automatic High-Value Base Cost (`base:*`)
// ============================================================================
test('Item 708 Slice B - CraftingPriceService.lookupBaseCost、override 优先、estimateResources 与 buildPlanPricingContext', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'item708-craft-price-'))
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const updatedAt = new Date(nowMs).toISOString()

  const crowd = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'S30',
    now: () => nowMs,
    itemsByKey: {
      'base:twilight-regalia:ilvl86': {
        itemKey: 'base:twilight-regalia:ilvl86',
        kind: 'base',
        category: 'base',
        nameZh: '暮光法衣',
        nameEn: 'Twilight Regalia',
        chaosValue: 480,
        confidence: 'crowdsourced',
        updatedAt
      },
      'base:twilight-regalia:ilvl84': {
        itemKey: 'base:twilight-regalia:ilvl84',
        kind: 'base',
        category: 'base',
        nameZh: '暮光法衣',
        nameEn: 'Twilight Regalia',
        chaosValue: 35,
        confidence: 'crowdsourced',
        updatedAt
      },
      'base:twilight-regalia:ilvl86:shaper': {
        itemKey: 'base:twilight-regalia:ilvl86:shaper',
        kind: 'base',
        category: 'base',
        nameZh: '暮光法衣',
        nameEn: 'Twilight Regalia',
        chaosValue: 900,
        confidence: 'crowdsourced',
        updatedAt
      },
      'base:hubris-circlet:ilvl84': {
        itemKey: 'base:hubris-circlet:ilvl84',
        kind: 'base',
        category: 'base',
        nameZh: '灵主之环',
        nameEn: 'Hubris Circlet',
        chaosValue: 42,
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  const priceService = new CraftingPriceService({
    storageRoot: root,
    server: getServer('cn'),
    crowdsourcedPriceProvider: crowd,
    getLeague: () => 'S30',
    now: () => nowMs
  })
  await priceService.initialize()
  priceService.lastDcRate = 150

  // ilvl86 hits ilvl86; ilvl85 hits ilvl84; ilvl86 downgrades to ilvl84 when ilvl86 missing
  const regalia86 = priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86 })
  assert.equal(regalia86.itemKey, 'base:twilight-regalia:ilvl86')
  assert.equal(regalia86.chaosValue, 480)
  assert.equal(regalia86.source, 'crowdsourced:base')

  const regalia85 = priceService.lookupBaseCost({ baseTypeCn: '暮光法衣', itemLevel: 85 })
  assert.equal(regalia85.itemKey, 'base:twilight-regalia:ilvl84')
  assert.equal(regalia85.chaosValue, 35)

  const hubris86 = priceService.lookupBaseCost({ baseTypeEn: 'Hubris Circlet', itemLevel: 86 })
  assert.equal(hubris86.itemKey, 'base:hubris-circlet:ilvl84')
  assert.equal(hubris86.chaosValue, 42)

  // Single classic influence supported
  const shaper86 = priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['shaper'] })
  assert.equal(shaper86.itemKey, 'base:twilight-regalia:ilvl86:shaper')
  assert.equal(shaper86.chaosValue, 900)

  // Unsafe variants MUST return null
  assert.equal(priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['shaper', 'elder'] }), null, '双势力底材严禁乱套用')
  assert.equal(priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, variant: { kind: 'fractured', fracturedTierId: 't1' } }), null, '分裂底材严禁乱套用')
  assert.equal(priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, variant: { kind: 'synthesized' } }), null, '追忆底材严禁乱套用')
  assert.equal(priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, split: true }), null, '分化/分裂底材严禁乱套用')
  assert.equal(priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 82 }), null, '低物等底材严禁乱套用 ilvl84/86 价')

  // User override ALWAYS beats crowdsourced
  await priceService.setOverride('base:twilight-regalia:ilvl86', 777)
  const overridden = priceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86 })
  assert.equal(overridden.chaosValue, 777)
  assert.equal(overridden.source, 'override')

  // estimateResources supports baseSpec / baseCostChaos while preserving default baseCostChaos: 0
  const baseRecords = [{
    resourceId: 'currency:chaos',
    itemName: '混沌石',
    sellAverage: 1,
    currencyUnit: 'c',
    observedAt: updatedAt,
    error: false
  }]
  const estDefault = estimateResources([{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 10 }], baseRecords)
  assert.equal(estDefault.baseCostChaos, 0)
  assert.equal(estDefault.totalChaos, 10)

  const estWithBase = estimateResources(
    [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 10 }],
    baseRecords,
    {},
    {
      baseSpec: { baseTypeEn: 'Twilight Regalia', baseTypeCn: '暮光法衣', itemLevel: 86 },
      lookupBaseCost: (spec) => priceService.lookupBaseCost(spec)
    }
  )
  assert.equal(estWithBase.baseCostChaos, 777)
  assert.equal(estWithBase.totalChaos, 787)
  assert.ok(estWithBase.details.some((d) => d.isBaseCost && d.subtotalChaos === 777))

  // buildPlanPricingContext exposes basePrices & resolveBaseCost
  const snap = priceService.getSnapshot()
  const ctx = buildPlanPricingContext(snap)
  assert.equal(ctx.resolveBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86 })?.chaosValue, 777)
  assert.equal(ctx.resolveBaseCost({ baseTypeEn: 'Hubris Circlet', itemLevel: 84 })?.chaosValue, 42)
})

test('Item 708 Slice B - 做装模拟器 prepareValueModeBaseQuotes 0ms 命中众包跳过官网查询，以及 crafting-start-plan 自动计入底材与文案切换', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'item708-craft-svc-'))
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const updatedAt = new Date(nowMs).toISOString()

  const rawDataset = JSON.parse(fs.readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8'))
  const dataset = normalizeCraftingDataset(rawDataset)
  const regalia = dataset.bases.find((b) => b.sourceId === 'Twilight_Regalia') || dataset.bases.find((b) => b.itemClass === 'BodyArmour')
  assert.ok(regalia, '应存在暮光法衣底材')
  const mods = dataset.modifiers.filter((m) => m.modifierProfileId === regalia.modifierProfileId && m.source === 'natural')
  const lifeMod = mods.find((m) => m.affixType === 'prefix')
  const resMod = mods.find((m) => m.affixType === 'suffix')

  const crowd = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'S30',
    now: () => nowMs,
    itemsByKey: {
      'base:twilight-regalia:ilvl86': {
        itemKey: 'base:twilight-regalia:ilvl86',
        kind: 'base',
        category: 'base',
        nameZh: '暮光法衣',
        nameEn: 'Twilight Regalia',
        chaosValue: 520,
        confidence: 'crowdsourced',
        updatedAt
      },
      'base:twilight-regalia:ilvl84': {
        itemKey: 'base:twilight-regalia:ilvl84',
        kind: 'base',
        category: 'base',
        nameZh: '暮光法衣',
        nameEn: 'Twilight Regalia',
        chaosValue: 40,
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  let officialQuoteCalls = 0
  const fakePriceCheck = {
    auth: { getStatus: () => ({ authenticated: true, league: 'S30' }) },
    getStatus: () => ({ league: 'S30' }),
    async quoteInstantMarket() {
      officialQuoteCalls += 1
      return { ok: true, quoteStatus: 'ok', referenceChaos: 99, referenceDivine: 0.66, matchedTotal: 5, tradeUrl: '' }
    }
  }

  const service = new CraftingService({
    storageRoot: root,
    server: getServer('cn'),
    crowdsourcedPriceProvider: crowd,
    priceCheckService: fakePriceCheck,
    getLeague: () => 'S30'
  })
  // Stub dataset & prices initialization for fast deterministic test
  service.repository.getDataset = () => dataset
  service.ready = Promise.resolve(dataset)
  service.prices.records = [{
    resourceId: 'currency:divine',
    itemName: '神圣石',
    sellAverage: 150,
    currencyUnit: 'c',
    observedAt: updatedAt,
    error: false
  }]
  service.prices.fetchedAt = nowMs
  service.prices.lastDcRate = 150
  service.pricesReady = Promise.resolve(service.prices.getSnapshot())

  // 1) prepareValueModeBaseQuotes hits crowdsourced 0ms and skips official market query for ilvl >= 84
  const quotes = await service.prepareValueModeBaseQuotes({
    valueMode: true,
    baseId: regalia.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      { goalId: lifeMod.goalId, modifierId: lifeMod.id, minTierId: lifeMod.tiers[0].id, enabled: true },
      { goalId: resMod.goalId, modifierId: resMod.id, minTierId: resMod.tiers[0].id, enabled: true }
    ]
  }, { 'currency:chaos': 1, 'currency:divine': 150 }, { maxQuotes: 4 })

  assert.equal(quotes['86']?.quoteStatus, 'ok')
  assert.equal(quotes['86']?.referenceChaos, 520)
  assert.equal(quotes['86']?.source, 'crowdsourced')
  // For any breakpoint >= 84 that matched crowdsourced, zero official API calls were spent on it
  const crowdIlvls = Object.entries(quotes).filter(([, q]) => q.source === 'crowdsourced')
  assert.ok(crowdIlvls.length >= 1, '至少原物等 ilvl86 应 0ms 命中众包底材')

  // 2) Even when unauthenticated (offline), 0ms crowdsourced base quote STILL works!
  const offlineService = new CraftingService({
    storageRoot: root,
    server: getServer('cn'),
    crowdsourcedPriceProvider: crowd,
    priceCheckService: { auth: { getStatus: () => ({ authenticated: false }) } },
    getLeague: () => 'S30'
  })
  offlineService.repository.getDataset = () => dataset
  offlineService.ready = Promise.resolve(dataset)
  offlineService.prices.lastDcRate = 150
  const offlineQuotes = await offlineService.prepareValueModeBaseQuotes({
    valueMode: true,
    baseId: regalia.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
    explicitTargets: [
      { goalId: lifeMod.goalId, modifierId: lifeMod.id, minTierId: lifeMod.tiers[0].id, enabled: true }
    ]
  }, { 'currency:chaos': 1, 'currency:divine': 150 }, { maxQuotes: 2 })
  assert.equal(offlineQuotes['86']?.referenceChaos, 520)
  assert.equal(offlineQuotes['86']?.source, 'crowdsourced')

  // 3) Fractured variant MUST NOT use crowdsourced normal base; falls back to live official quote
  officialQuoteCalls = 0
  const fracQuotes = await service.prepareValueModeBaseQuotes({
    valueMode: true,
    baseId: regalia.id,
    itemLevel: 86,
    variantMode: 'locked',
    variant: { kind: 'fractured', influences: [], fracturedTierId: lifeMod.tiers[0].id, implicits: [] },
    explicitTargets: [
      { goalId: lifeMod.goalId, modifierId: lifeMod.id, minTierId: lifeMod.tiers[0].id, enabled: true },
      { goalId: resMod.goalId, modifierId: resMod.id, minTierId: resMod.tiers[0].id, enabled: true }
    ]
  }, { 'currency:chaos': 1, 'currency:divine': 150 }, { maxQuotes: 1 })
  assert.ok(officialQuoteCalls >= 1, '分裂底材必须回退走官网实时查询，绝不套用普通白底众包价')
  assert.notEqual(fracQuotes['86']?.source, 'crowdsourced')

  // 4) IPC crafting-start-plan auto-populates baseCostChaos & updates notice/warning
  const handlers = new Map()
  const startedPayloads = []
  service.tasks = {
    start(payload) {
      startedPayloads.push(payload)
      return 'mock-task-id'
    },
    cancel: () => true
  }
  registerCraftingHandlers(service, {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }
  })
  const startPlan = handlers.get('crafting-start-plan')
  const fakeEvent = { sender: { isDestroyed: () => false, send: () => {} } }

  // 4a. Hit: Twilight Regalia ilvl86 -> auto fills 520C + '底材参考价已自动计入'
  const resHit = await startPlan(fakeEvent, {
    mode: 'finished-item',
    baseId: regalia.id,
    itemLevel: 86,
    variant: { kind: 'normal', influences: [] }
  })
  assert.equal(resHit.baseCostChaos, 520)
  assert.equal(resHit.baseCostSource, 'crowdsourced:base')
  assert.equal(resHit.baseCostNotice, '底材参考价已自动计入')
  assert.match(resHit.priceWarning, /底材参考价已自动计入/)
  assert.equal(startedPayloads[0].request.baseCostChaos, 520)
  assert.equal(startedPayloads[0].request.baseCostOverrides.cleanBaseChaos, 520)

  // 4b. Miss (dual influence): stays 0 + '底材成本未计入'
  const resMiss = await startPlan(fakeEvent, {
    mode: 'finished-item',
    baseId: regalia.id,
    itemLevel: 86,
    variant: { kind: 'influenced', influences: ['shaper', 'elder'] }
  })
  assert.equal(resMiss.baseCostChaos, 0)
  assert.equal(resMiss.baseCostNotice, '底材成本未计入')
  assert.match(resMiss.priceWarning, /底材成本未计入/)

  // 4c. Manual baseCostChaos specified -> preserves manual value
  const resManual = await startPlan(fakeEvent, {
    mode: 'finished-item',
    baseId: regalia.id,
    itemLevel: 86,
    baseCostChaos: 999,
    variant: { kind: 'normal', influences: [] }
  })
  assert.equal(resManual.baseCostChaos, 999)
  assert.equal(resManual.baseCostSource, 'override')
})

test('Item 708 Slice B - 国际服 BaseType 查 poe.ninja + 国际服众包（严格隔离国服）及暗金主库 6L/<5L 未腐化回退', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'item708-intl-'))
  const nowMs = Date.parse('2026-12-30T12:00:00Z')
  const updatedAt = new Date(nowMs).toISOString()

  const cnCrowd = createCrowdsourcedProvider({
    realm: 'cn',
    league: 'Settlers',
    now: () => nowMs,
    itemsByKey: {
      'base:stygian-vise:ilvl86': {
        itemKey: 'base:stygian-vise:ilvl86',
        kind: 'base',
        category: 'base',
        nameZh: '深渊腰带',
        nameEn: 'Stygian Vise',
        chaosValue: 9999,
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  const poeNinjaProvider = {
    memoryCache: new Map([
      ['Settlers', {
        fetchedAt: nowMs,
        updatedAt,
        chaosPerDivine: 160,
        indexes: {
          bases: {
            'twilight-regalia': [
              { itemKey: 'base:twilight-regalia:ilvl86', baseType: 'Twilight Regalia', levelRequired: 86, influences: [], chaosValue: 320, lowConfidence: false },
              { itemKey: 'base:twilight-regalia:ilvl86:elder', baseType: 'Twilight Regalia', levelRequired: 86, influences: ['elder'], chaosValue: 640, lowConfidence: false }
            ]
          },
          uniques: {
            'cloak of flame': [
              { name: 'Cloak of Flame', baseType: "Scholar's Robe", links: 6, corrupted: true, chaosValue: 50 },
              { name: 'Cloak of Flame', baseType: "Scholar's Robe", links: 6, corrupted: false, chaosValue: 240 },
              { name: 'Cloak of Flame', baseType: "Scholar's Robe", links: 0, corrupted: false, chaosValue: 10 }
            ]
          }
        }
      }]
    ])
  }

  const intlCrowd = createCrowdsourcedProvider({
    realm: 'international',
    league: 'Settlers',
    now: () => nowMs,
    itemsByKey: {
      'base:stygian-vise:ilvl86': {
        itemKey: 'base:stygian-vise:ilvl86',
        kind: 'base',
        category: 'base',
        nameEn: 'Stygian Vise',
        chaosValue: 85,
        confidence: 'crowdsourced',
        updatedAt
      }
    }
  })

  const intlPriceService = new CraftingPriceService({
    storageRoot: root,
    server: getServer('international'),
    poeNinjaPriceProvider: poeNinjaProvider,
    crowdsourcedPriceProvider: intlCrowd,
    cnPriceDbProvider: {
      getCachedCatalogSync: () => ({
        crowdsourcedByKey: {
          'base:twilight-regalia:ilvl86': { itemKey: 'base:twilight-regalia:ilvl86', chaosValue: 8888, updatedAt }
        }
      })
    },
    getLeague: () => 'Settlers',
    now: () => nowMs
  })
  intlPriceService.lastDcRate = 160

  // poe.ninja BaseType hit
  const ninjaHit = intlPriceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86 })
  assert.equal(ninjaHit.chaosValue, 320)
  assert.equal(ninjaHit.source, 'poe.ninja:base')
  assert.equal(ninjaHit.divineValue, 2)

  // Single classic influence on poe.ninja
  const elderHit = intlPriceService.lookupBaseCost({ baseTypeEn: 'Twilight Regalia', itemLevel: 86, influences: ['elder'] })
  assert.equal(elderHit.chaosValue, 640)

  // International crowdsourced fallback when not in poe.ninja
  const crowdHit = intlPriceService.lookupBaseCost({ baseTypeEn: 'Stygian Vise', itemLevel: 86 })
  assert.equal(crowdHit.chaosValue, 85)
  assert.equal(crowdHit.source, 'crowdsourced:base')

  // CN crowdsourced provider injected into international must be ignored
  const isolatedIntl = new CraftingPriceService({
    storageRoot: root,
    server: getServer('international'),
    crowdsourcedPriceProvider: cnCrowd,
    getLeague: () => 'Settlers',
    now: () => nowMs
  })
  assert.equal(isolatedIntl.lookupBaseCost({ baseTypeEn: 'Stygian Vise', itemLevel: 86 }), null)

  // PoB unique catalog 6L / <5L uncorrupted lookup (skips corrupted 6L = 50C)
  const intlEstimator = new CostEstimator({
    server: getServer('international'),
    poeNinjaPriceProvider: poeNinjaProvider,
    getLeague: () => 'Settlers',
    now: () => nowMs
  })
  const cloak6L = intlEstimator.lookupUniqueReferencePrice({ uniqueName: 'Cloak of Flame', links: 6 })
  assert.equal(cloak6L.chaosValue, 240, '6L 主库必须跳过已腐化 50C，命中未腐化 6L 240C')
  assert.equal(cloak6L.links, 6)
  assert.equal(cloak6L.source, 'poeNinja')

  const cloak0L = intlEstimator.lookupUniqueReferencePrice({ uniqueName: 'Cloak of Flame', links: 0 })
  assert.equal(cloak0L.chaosValue, 10, '常规非 6L 必须命中 <5L 未腐化 10C')
  assert.equal(cloak0L.links, 0)
})

