import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildSignedRulesRelease, createEmptyServerCatalogPatch, ENGINE_API_VERSION } from '../shared/analysisRulesProtocol.js'
import {
  buildTopPriorityActions,
  compareCardsBySortMode,
  groupRecommendations,
  normalizeSortMode,
  parsePriceTextToDivine,
  resolveCardRoiDisplay,
  resolveUpgradeDisplayMeta
} from '../shared/pobAdvisor.js'
import {
  computePobAdvisorPatchFingerprint,
  DEFAULT_BASELINE_PRICES,
  isEmptyPobAdvisorPatch,
  resolveBaselinePrices,
  sanitizePobAdvisorPatchSnapshot
} from '../shared/pobAdvisorPatchRules.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { loadSandboxedAnalysisEngine, runEngineSmokeCheck } from '../electron/modules/analysisRules/sandbox.js'
import { attachValueMetrics, MIN_VALUE_PER_DIVINE_COST } from '../electron/modules/pobAdvisor/constraintGuard.js'
import {
  applyAdvisorBaselinePricePatches,
  CostEstimator,
  extractDcRateValue,
  getActiveBaselinePrices,
  resetAdvisorBaselinePricePatches
} from '../electron/modules/pobAdvisor/costEstimator.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { buildSelfCraftCandidates, runSelfCraftProbe } from '../electron/modules/pobAdvisor/selfCraftAdvisor.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import {
  sortByMaxUpgrade,
  sortByValuePerDivine,
  sortTradeCandidates,
  TradeAdvisor
} from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      const resolved = resolvePobPortableDir(cfg)
      if (resolved) return resolved
    }
  } catch { /* fallback below */ }
  const fallback = 'G:\\流放之路相关\\PoeCharm-main\\PathOfBuildingCommunity-Portable'
  return resolvePobPortableDir({ directory: fallback })
}

function buildTestXml({
  className = 'Duelist',
  ascendClassName = 'Slayer',
  classId = 4,
  ascendClassId = 1,
  level = 92,
  nodes = '',
  itemsXml = '',
  slotsXml = '',
  skillsXml = '',
  configXml = '',
  mainSocketGroup = 1
} = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="${mainSocketGroup}"/>`,
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets/></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function createReleaseFetch(baseUrl, release) {
  return async (url) => {
    if (url === `${baseUrl}/resources/rules/v1/stable.json`) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['etag', `"${release.envelope.manifest.releaseId}"`]]),
        json: async () => release.envelope
      }
    }
    if (url === `${baseUrl}/resources/rules/objects/${release.envelope.manifest.bundle.sha256}`) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => release.gzipBytes
      }
    }
    return { ok: false, status: 404, headers: new Map(), json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }
  }
}

// ===========================================================================
// 1. resolveDcRate bug fix: object { value } + number + invalid fallback
// ===========================================================================
test('Phase2-1: resolveDcRate extracts { value } objects and plain numbers while safely falling back on invalid values', () => {
  assert.equal(extractDcRateValue({ value: 185, source: 'sampled', updatedAt: '2026-12-19T00:00:00Z' }), 185)
  assert.equal(extractDcRateValue(172.5), 172.5)
  assert.equal(extractDcRateValue('210'), 210)
  assert.equal(extractDcRateValue({ chaosPerDivine: 195 }), 195)
  assert.equal(extractDcRateValue({ value: NaN }), null)
  assert.equal(extractDcRateValue({ value: -50 }), null)
  assert.equal(extractDcRateValue({ value: 0 }), null)
  assert.equal(extractDcRateValue({ value: 999999 }), null)
  assert.equal(extractDcRateValue(null), null)

  // Object shape returned by PriceCheckService.getStatus().dcRate
  const advisorWithObj = new TradeAdvisor({
    tradeClient: {},
    priceCheckService: { getStatus: () => ({ dcRate: { value: 185, source: 'manual', stale: false } }) },
    auth: {},
    server: { id: 'cn', label: '国服', language: 'zh-CN' }
  })
  assert.equal(advisorWithObj.resolveDcRate(), 185)

  // Plain numeric shape (backward compatibility)
  const advisorWithNum = new TradeAdvisor({
    tradeClient: {},
    priceCheckService: { getStatus: () => ({ dcRate: 168 }) },
    auth: {},
    server: { id: 'cn', label: '国服', language: 'zh-CN' }
  })
  assert.equal(advisorWithNum.resolveDcRate(), 168)

  // Abnormal/corrupted values safely fall back to 150
  const advisorWithBad = new TradeAdvisor({
    tradeClient: {},
    priceCheckService: { getStatus: () => ({ dcRate: { value: -10 }, exchangeRate: { chaosPerDivine: Infinity } }) },
    auth: {},
    server: { id: 'cn', label: '国服', language: 'zh-CN' }
  })
  assert.equal(advisorWithBad.resolveDcRate(), 150)
})

// ===========================================================================
// 2. CostEstimator dual-server cache, baseline fallback, >24h silent refresh,
//    cloud baselinePrices hot update, and 3-oil recipe summation
// ===========================================================================
test('Phase2-2: CostEstimator reads CN & International caches with zero blocking, falls back to hot-updatable baseline, and sums 3 oils accurately', async () => {
  resetAdvisorBaselinePricePatches()
  const nowMs = Date.parse('2026-12-19T10:00:00Z')

  try {
    // (a) CN server cache read (craftingService.prices + priceCheckService.dcRate object)
    let cnRefreshCalled = 0
    const cnEstimator = new CostEstimator({
      server: { id: 'cn' },
      priceCheckService: {
        getStatus: () => ({
          league: 'S28',
          dcRate: { value: 200, source: 'sampled', updatedAt: new Date(nowMs - 10 * 60 * 1000).toISOString(), stale: false }
        })
      },
      craftingService: {
        initializePrices: async () => {},
        prices: {
          fetchedAt: nowMs - 30 * 60 * 1000, // 30m ago -> fresh, should NOT trigger background refresh
          records: [
            { resourceId: 'currency:divine', itemName: '神圣石', chaosValue: 200, valid: true },
            { resourceId: 'currency:scouring', itemName: '重铸石', chaosValue: 1, valid: true },
            { resourceId: 'currency:gcp', itemName: '宝石匠的棱镜', chaosValue: 3, valid: true },
            { resourceId: 'oil:golden', itemName: '金色圣油', chaosValue: 120, valid: true },
            { resourceId: 'oil:silver', itemName: '白银圣油', chaosValue: 60, valid: true },
            { resourceId: 'oil:amber', itemName: '琥珀圣油', chaosValue: 2, valid: true },
            { resourceId: 'eld:ember', itemName: '次级古灵余烬', chaosValue: 2, valid: true }
          ],
          overrides: {},
          refresh: async () => { cnRefreshCalled++ }
        }
      },
      now: () => nowMs
    })

    assert.equal(cnEstimator.resolveDcRate(), 200)
    const cnAnoint = cnEstimator.estimateAnointCost(['GoldenOil', 'SilverOil', 'AmberOil'])
    assert.equal(cnAnoint.chaos, 182)
    assert.equal(cnAnoint.divine, Number((182 / 200).toFixed(4)))
    assert.equal(cnAnoint.confidence, 'live')
    assert.match(cnAnoint.recipeSummary, /金色 \+ 白银 \+ 琥珀圣油/)
    assert.match(cnAnoint.recipeSummary, /182C/)

    // Fresh cache (<24h) must NOT trigger background network refresh
    const warmFresh = await cnEstimator.warmCacheIfStale('S28')
    assert.equal(warmFresh.triggered, false)
    assert.equal(cnRefreshCalled, 0)

    // (b) International server cache read (PoeNinjaPriceProvider + internationalDcRate) + >24h silent refresh
    let intlFetchCalled = 0
    const intlCatalog = {
      fetchedAt: nowMs - 26 * 60 * 60 * 1000, // 26h ago -> stale (>24h)
      chaosPerDivine: 160,
      indexes: {
        exactByName: {
          'golden oil': { chaosValue: 100 },
          'silver oil': { chaosValue: 50 },
          'amber oil': { chaosValue: 1 },
          'lesser eldritch ember': { chaosValue: 2 },
          'vivid crystallised lifeforce': { chaosValue: 0.02 } // 500 * 0.02 = 10C
        }
      }
    }
    const intlEstimator = new CostEstimator({
      server: { id: 'international' },
      internationalDcRateService: {
        ratesCache: new Map([['Mirage', { league: 'Mirage', rawChaosPerDivine: 165, fetchedAt: nowMs - 25 * 60 * 60 * 1000 }]]),
        ensureLoaded: async () => {},
        getDcRate: async () => { intlFetchCalled++ }
      },
      poeNinjaPriceProvider: {
        memoryCache: new Map([['Mirage', intlCatalog]]),
        loadCachedCatalog: async () => intlCatalog,
        fetchLeaguePrices: async () => { intlFetchCalled++ }
      },
      now: () => nowMs
    })

    assert.equal(intlEstimator.resolveDcRate('Mirage'), 165)
    const intlAnoint = intlEstimator.estimateAnointCost(['GoldenOil', 'SilverOil', 'AmberOil'], { league: 'Mirage' })
    assert.equal(intlAnoint.chaos, 151)
    assert.equal(intlAnoint.confidence, 'cached')

    const craftCost = intlEstimator.estimateCraftingStepsCost([
      { type: 'bench', craftId: 'life_general', replacedExisting: true },
      { type: 'harvest' },
      { type: 'eldritch', tier: 'lesser', source: 'exarch', expectedRolls: 4 }
    ], { league: 'Mirage' })
    // bench (4C + 0.5C baseline scouring) + harvest (500 * 0.02 = 10C) + eldritch (4 * 2C = 8C) = 22.5C
    assert.equal(craftCost.chaos, 22.5)
    assert.equal(craftCost.breakdown.length, 4)

    const warmStale = await intlEstimator.warmCacheIfStale('Mirage')
    assert.equal(warmStale.triggered, true)
    assert.ok(intlFetchCalled >= 1, '超过 24 小时缓存应在后台触发静默刷新')

    // (c) No-cache baseline fallback + cloud pobAdvisorPatches hot-update override
    const offlineEstimator = new CostEstimator({ server: { id: 'cn' }, now: () => nowMs })
    const beforePatch = offlineEstimator.estimateAnointCost(['GoldenOil', 'SilverOil', 'AmberOil'])
    assert.equal(beforePatch.confidence, 'baseline')
    assert.equal(
      beforePatch.chaos,
      DEFAULT_BASELINE_PRICES.oils.GoldenOil + DEFAULT_BASELINE_PRICES.oils.SilverOil + DEFAULT_BASELINE_PRICES.oils.AmberOil
    )

    // Verify sanitize + fingerprint + sandboxed AnalysisRulesManager hot update
    const sanitizedPatch = sanitizePobAdvisorPatchSnapshot({
      baselinePrices: {
        dcRate: 220,
        oils: { GoldenOil: 140, SilverOil: 75, InvalidOil: 999 },
        currencies: { gcp: 4, harvestResSwap: 9, badKey: 123 }
      }
    })
    assert.equal(isEmptyPobAdvisorPatch(sanitizedPatch), false)
    assert.equal(sanitizedPatch.baselinePrices.dcRate, 220)
    assert.equal(sanitizedPatch.baselinePrices.oils.GoldenOil, 140)
    assert.equal(sanitizedPatch.baselinePrices.oils.InvalidOil, undefined)
    assert.equal(sanitizedPatch.baselinePrices.currencies.badKey, undefined)
    assert.notEqual(computePobAdvisorPatchFingerprint(sanitizedPatch), 'builtin:empty')

    const resolvedBp = resolveBaselinePrices(sanitizedPatch.baselinePrices)
    assert.equal(resolvedBp.dcRate, 220)
    assert.equal(resolvedBp.currencies.divine, 220)

    // End-to-end AnalysisRulesManager signed hot update -> PobAdvisorService -> CostEstimator baseline override
    const { code: baseCode } = await bundleAnalysisEngine()
    const sandboxed = loadSandboxedAnalysisEngine({ code: baseCode, timeoutMs: 1500 })
    assert.equal(sandboxed.ENGINE_API_VERSION, ENGINE_API_VERSION)
    assert.equal(runEngineSmokeCheck(sandboxed).ok, true)

    const hotCode = `${baseCode}
;(function () {
  var base = globalThis.__ANALYSIS_ENGINE__;
  globalThis.__ANALYSIS_ENGINE__ = Object.assign({}, base, {
    getPobAdvisorPatchSnapshot: function () {
      return Object.assign({}, base.getPobAdvisorPatchSnapshot(), {
        baselinePrices: {
          dcRate: 250,
          oils: { GoldenOil: 150, SilverOil: 80, AmberOil: 5 },
          currencies: { gcp: 5, harvestResSwap: 12 }
        }
      });
    }
  });
})();`

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-pob-phase2-rules-'))
    const { privateKey, publicKey } = createKeyPair()
    const baseUrl = 'https://rules.local.test'
    const release = buildSignedRulesRelease(
      {
        releaseId: '20261219-pob-phase2-baseline',
        ruleSeq: 999998,
        gameVersion: '3.30.0',
        minAppVersion: '2.0.0',
        notes: 'phase2 baselinePrices hot-update test',
        code: hotCode,
        catalogPatches: {
          cn: createEmptyServerCatalogPatch(),
          international: createEmptyServerCatalogPatch()
        }
      },
      privateKey
    )

    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.5.0',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: createReleaseFetch(baseUrl, release),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin', ruleSeq: 1, gameVersion: '3.30.0' }
    })
    manager.init()
    const advisorService = new PobAdvisorService({
      pobExport: {},
      pobLauncher: { snapshot: () => ({}) },
      tradeClient: {},
      priceCheckService: {},
      auth: {},
      userData: userDataDir,
      runtime: { call: async () => ({}), dispose: () => {} },
      analysisRules: manager
    })
    const updateStatus = await manager.checkForUpdates({ manual: true })
    assert.equal(updateStatus.source, 'cloud')
    assert.equal(getActiveBaselinePrices().dcRate, 250)
    assert.equal(advisorService.costEstimator.resolveDcRate(), 250)

    const afterPatch = advisorService.costEstimator.estimateAnointCost(['GoldenOil', 'SilverOil', 'AmberOil'])
    assert.equal(afterPatch.chaos, 235) // 150 + 80 + 5
    assert.equal(afterPatch.divine, Number((235 / 250).toFixed(4)))

    advisorService.dispose()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  } finally {
    resetAdvisorBaselinePricePatches()
  }
})

// ===========================================================================
// 3. Headless PoB 3.30 real evaluation of Self-Craft Upgrade Probe
//    - Bench craft on open prefix/suffix rare + Eldritch implicit on plain armour
//    - ConstraintGuard strictly intercepts replacing a cap-holding resistance craft
// ===========================================================================
test('Phase2-3: Headless PoB 3.30 Self-Craft Upgrade Probe finds real bench & eldritch gains and strictly intercepts res-breaking craft swap', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 Headless PoB 实算')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  try {
    // Build A: Plain non-influenced Rare Gloves (open prefix + open suffix + no Eldritch implicits)
    //          and Plain Rare Boots (open prefix + no Eldritch implicits), capped resists via Body Armour & Rings
    const buildOpenGearXml = buildTestXml({
      level: 92,
      itemsXml: [
        '<Item id="1">Rarity: RARE\nDoom Edge\nVaal Rapier\nQuality: 20\nItem Level: 84\nImplicits: 1\n+25% to Global Critical Strike Multiplier\n120% increased Physical Damage\nAdds 20 to 40 Physical Damage\n20% increased Attack Speed\n</Item>',
        '<Item id="2">Rarity: RARE\nTitan Plate\nAstral Plate\nQuality: 20\nItem Level: 84\nImplicits: 1\n+12% to all Elemental Resistances\n+110 to maximum Life\n+48% to Fire Resistance\n+48% to Cold Resistance\n+48% to Lightning Resistance\n</Item>',
        '<Item id="3">Rarity: RARE\nPlain Grips\nTitan Gauntlets\nQuality: 20\nItem Level: 84\nImplicits: 0\n+60 to Armour\n+35% to Cold Resistance\n</Item>',
        '<Item id="4">Rarity: RARE\nPlain Greaves\nTitan Greaves\nQuality: 20\nItem Level: 84\nImplicits: 0\n+60 to Armour\n+35% to Lightning Resistance\n</Item>',
        '<Item id="5">Rarity: RARE\nCap Band\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Fire and Cold Resistances\n+70 to maximum Life\n+45% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>',
        '<Item id="6">Rarity: RARE\nCap Band Two\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Cold and Lightning Resistances\n+70 to maximum Life\n+45% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>'
      ].join(''),
      slotsXml: [
        '<Slot name="Weapon 1" itemId="1"/>',
        '<Slot name="Body Armour" itemId="2"/>',
        '<Slot name="Gloves" itemId="3"/>',
        '<Slot name="Boots" itemId="4"/>',
        '<Slot name="Ring 1" itemId="5"/>',
        '<Slot name="Ring 2" itemId="6"/>'
      ].join(''),
      skillsXml: [
        '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
        '<Gem nameSpec="Cyclone" level="20" quality="20" enabled="true"/>',
        '<Gem nameSpec="Brutality" level="20" quality="20" enabled="true"/>',
        '<Gem nameSpec="Melee Physical Damage" level="20" quality="20" enabled="true"/>',
        '</Skill>'
      ].join('')
    })

    const snapOpen = await runtime.call('loadBuildXml', { xml: buildOpenGearXml, mainSocketGroup: 1 })
    assert.ok(snapOpen.metrics.fireRes >= 75 && snapOpen.metrics.coldRes >= 75 && snapOpen.metrics.lightningRes >= 75, '测试角色 A 应先满三抗')

    const candsOpen = buildSelfCraftCandidates({ snapshot: snapOpen, objective: 'balanced' })
    assert.ok(candsOpen.some(c => c.slotName === 'Gloves' && c.craftingSteps.some(s => s.type === 'bench')), '应为有空词缀的黄装手套生成工艺台自改候选')
    assert.ok(candsOpen.some(c => c.slotName === 'Gloves' && c.craftingSteps.some(s => s.type === 'eldritch')), '应为无古灵隐式的普通黄装手套生成古灵自改候选')
    assert.ok(candsOpen.some(c => c.slotName === 'Boots' && c.craftingSteps.some(s => s.type === 'eldritch')), '应为无古灵隐式的普通黄装鞋子生成古灵自改候选')

    const estimator = new CostEstimator({ server: { id: 'cn' } })
    const probeOpen = await runSelfCraftProbe(runtime, {
      snapshot: snapOpen,
      preferences: { objective: 'balanced' },
      costEstimator: estimator
    })

    assert.ok(probeOpen.evaluatedCount >= 4)
    assert.ok(probeOpen.items.length >= 2, `期望至少 2 个槽位检出有效自改方案，实际 ${probeOpen.items.length}`)
    const glovesCard = probeOpen.bySlot.Gloves
    const bootsCard = probeOpen.bySlot.Boots
    assert.ok(glovesCard, '普通空词缀无古灵手套应有通过约束的自改推荐')
    assert.ok(bootsCard, '普通空词缀无古灵鞋子应有通过约束的自改推荐')
    assert.ok(glovesCard.effectiveScore > 0.35 && glovesCard.passed === true)
    assert.ok(glovesCard.costEstimate && glovesCard.costEstimate.chaos > 0)
    assert.ok(glovesCard.valuePerDivine > 0)

    // Build B: Gloves with full 3 natural prefixes + 2 natural suffixes + {crafted}+35% to Fire Resistance
    //          holding Fire Res right at 75% (so replacing that crafted res with Attack Speed drops Fire Res < 75%)
    const buildTightResXml = buildTestXml({
      level: 92,
      itemsXml: [
        '<Item id="1">Rarity: RARE\nDoom Edge\nVaal Rapier\nQuality: 20\nItem Level: 84\nImplicits: 1\n+25% to Global Critical Strike Multiplier\n120% increased Physical Damage\nAdds 20 to 40 Physical Damage\n20% increased Attack Speed\n</Item>',
        '<Item id="2">Rarity: RARE\nTight Res Chest\nAstral Plate\nQuality: 20\nItem Level: 84\nImplicits: 1\n+12% to all Elemental Resistances\n+110 to maximum Life\n+48% to Fire Resistance\n+48% to Cold Resistance\n+48% to Lightning Resistance\n</Item>',
        '<Item id="3">Rarity: RARE\nRes Holding Gloves\nTitan Gauntlets\nQuality: 20\nItem Level: 84\nSearing Exarch Item\nEater of Worlds Item\nImplicits: 2\n{exarch}+1% to maximum Cold Resistance\n{eater}+5% chance to Suppress Spell Damage\n+75 to maximum Life\n+100 to Armour\n80% increased Armour\n+30 to Strength\n+30 to Dexterity\n{crafted}+35% to Fire Resistance\n</Item>',
        '<Item id="4">Rarity: RARE\nCap Band\nRuby Ring\nItem Level: 84\nImplicits: 1\n+20% to Fire Resistance\n+70 to maximum Life\n+20% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>',
        '<Item id="5">Rarity: RARE\nCap Band Two\nSapphire Ring\nItem Level: 84\nImplicits: 1\n+25% to Cold Resistance\n+70 to maximum Life\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>'
      ].join(''),
      slotsXml: [
        '<Slot name="Weapon 1" itemId="1"/>',
        '<Slot name="Body Armour" itemId="2"/>',
        '<Slot name="Gloves" itemId="3"/>',
        '<Slot name="Ring 1" itemId="4"/>',
        '<Slot name="Ring 2" itemId="5"/>'
      ].join(''),
      skillsXml: [
        '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
        '<Gem nameSpec="Cyclone" level="20" quality="20" enabled="true"/>',
        '<Gem nameSpec="Brutality" level="20" quality="20" enabled="true"/>',
        '<Gem nameSpec="Melee Physical Damage" level="20" quality="20" enabled="true"/>',
        '</Skill>'
      ].join('')
    })

    // Fire res math: -60 penalty + 12 (Astral) + 48 (Chest) + 35 (Gloves craft) + 20 (Ruby imp) + 20 (Ruby exp) = 75% (0% overcap!)
    const snapTight = await runtime.call('loadBuildXml', { xml: buildTightResXml, mainSocketGroup: 1 })
    assert.equal(Math.round(snapTight.metrics.fireRes), 75, '测试角色 B 火抗应精准卡在 75%（依赖手套工艺火抗）')
    assert.equal(Math.round(snapTight.metrics.fireResOverCap || 0), 0, '测试角色 B 火抗溢出应为 0%')

    const probeTight = await runSelfCraftProbe(runtime, {
      snapshot: snapTight,
      preferences: { objective: 'dps' },
      costEstimator: estimator
    })

    // Replacing Gloves' crafted Fire Res with Attack Speed MUST be intercepted with RES_UNCAP and NOT recommended!
    assert.equal(probeTight.bySlot.Gloves, undefined, '替换掉维系满抗的火抗工艺绝不能通过推荐')
    const interceptedGloves = probeTight.intercepted.filter(c => c.slotName === 'Gloves')
    assert.ok(interceptedGloves.length >= 1, '应记录被拦截的手套替换工艺候选')
    assert.ok(
      interceptedGloves.some(c => (c.violations || []).some(v => v.code === 'RES_UNCAP')),
      '替换火抗工艺导致缺抗必须被 constraintGuard 以 RES_UNCAP 严格拦截'
    )
  } finally {
    runtime.dispose()
  }
})

// ===========================================================================
// 4. Trade listing + craft cost combined totalCostDivine, valuePerDivine floor,
//    isHighRoiLowCost flag, and max_upgrade vs value_per_divine sorting toggle
// ===========================================================================
test('Phase2-4: Combined listing + craft total cost and Max-Upgrade vs Value-per-Divine sorting toggle', () => {
  assert.equal(normalizeSortMode('value_per_divine'), 'value_per_divine')
  assert.equal(normalizeSortMode('max_upgrade'), 'max_upgrade')
  assert.equal(normalizeSortMode('unknown_mode'), 'max_upgrade')

  const estimator = new CostEstimator({
    server: { id: 'cn' },
    priceCheckService: { getStatus: () => ({ dcRate: { value: 200 } }) }
  })

  // Listing 2.0D + 8C bench/harvest craft = 2.04D total
  const listingTotal = estimator.estimateListingTotalCost({
    priceDivine: 2.0,
    listingPriceText: '2 D',
    craftingSteps: [
      { type: 'bench', craftId: 'life_general', replacedExisting: false }, // 4C
      { type: 'harvest' } // 4C baseline
    ]
  })
  assert.equal(listingTotal.craftCostChaos, 8)
  assert.equal(listingTotal.craftCostDivine, 0.04)
  assert.equal(listingTotal.totalCostDivine, 2.04)
  assert.match(listingTotal.costDisplayText, /2 D（含 8C 工艺改造）/)

  // Verify 0.05D denominator floor prevents 1C tiny gain (+0.5%) from dividing into astronomical score
  const tinyCheap = attachValueMetrics(
    { id: 'tiny_1c', category: 'selfCraft', slotName: 'Boots', score: 0.5, effectiveScore: 0.5, passed: true, completeTranslation: true },
    null,
    { craftCostDivine: 0.005, totalCostDivine: 0.005 }
  )
  assert.equal(tinyCheap.valuePerDivine, Number((0.5 / MIN_VALUE_PER_DIVINE_COST).toFixed(2))) // 10.0, NOT 100.0
  assert.equal(tinyCheap.isHighRoiLowCost, false)

  // Low-cost high-gain self-craft: 4C (0.02D) -> +4.0% -> floor 0.05D => 80.0% / D, isHighRoiLowCost = true
  const strongSelfCraft = attachValueMetrics(
    {
      id: 'selfCraft:Gloves:bench',
      category: 'selfCraft',
      slotName: 'Gloves',
      title: '手套低成本自改：+10% 攻速',
      score: 4.0,
      effectiveScore: 4.0,
      passed: true,
      completeTranslation: true,
      costDisplayText: '约 4C',
      patch: { type: 'equipItem', slotName: 'Gloves', rawText: 'x' }
    },
    null,
    { craftCostDivine: 0.02, totalCostDivine: 0.02 }
  )
  assert.equal(strongSelfCraft.valuePerDivine, 80)
  assert.equal(strongSelfCraft.isHighRoiLowCost, true)

  // High-tier trade listing: 5D + 0.04D craft = 5.04D -> +12.0% => 2.38% / D
  const expensiveTrade = attachValueMetrics(
    {
      id: 'trade:Gloves:1',
      category: 'trade',
      slotName: 'Gloves',
      title: '顶级成品手套',
      priceText: '5 D',
      costDisplayText: '5 D（含 8C 工艺改造）',
      score: 12.0,
      effectiveScore: 12.0,
      passed: true,
      completeTranslation: true,
      patch: { type: 'equipItem', slotName: 'Gloves', rawText: 'y' }
    },
    5.0,
    { craftCostDivine: 0.04, totalCostDivine: 5.04 }
  )
  assert.equal(expensiveTrade.totalCostDivine, 5.04)
  assert.equal(expensiveTrade.valuePerDivine, Number((12 / 5.04).toFixed(2))) // 2.38
  assert.equal(expensiveTrade.isHighRoiLowCost, false)

  // Mid-tier budget trade listing: 0.5D -> +5.0% => 10.0% / D
  const budgetTrade = attachValueMetrics(
    {
      id: 'trade:Gloves:2',
      category: 'trade',
      slotName: 'Gloves',
      title: '高性价比过渡手套',
      priceText: '0.5 D',
      score: 5.0,
      effectiveScore: 5.0,
      passed: true,
      completeTranslation: true,
      patch: { type: 'equipItem', slotName: 'Gloves', rawText: 'z' }
    },
    0.5
  )
  assert.equal(budgetTrade.valuePerDivine, 10)

  // Trade candidate sort toggle: max_upgrade vs value_per_divine
  const byMax = sortTradeCandidates([budgetTrade, expensiveTrade], 'max_upgrade')
  assert.equal(byMax[0].id, 'trade:Gloves:1', '极限提升默认模式应将 +12% 顶级装排第一')
  assert.equal(sortByMaxUpgrade(expensiveTrade, budgetTrade) < 0, true)

  const byValue = sortTradeCandidates([expensiveTrade, budgetTrade], 'value_per_divine')
  assert.equal(byValue[0].id, 'trade:Gloves:2', '每 D 性价比模式应将 10%/D 过渡装排第一')
  assert.equal(sortByValuePerDivine(budgetTrade, expensiveTrade) < 0, true)

  // Same-slot comparison between Self-Craft (4C, +4%, 80%/D) and Trade (5.04D, +12%, 2.38%/D)
  const groupedMax = groupRecommendations([strongSelfCraft, expensiveTrade], { sortMode: 'max_upgrade' })
  assert.equal(groupedMax.length, 1, '同槽位自改与市集换装应归入同一组便于对比')
  assert.equal(groupedMax[0].primary.id, 'trade:Gloves:1', '极限提升模式下 +12% 市集装排首位')

  const groupedValue = groupRecommendations([strongSelfCraft, expensiveTrade], { sortMode: 'value_per_divine' })
  assert.equal(groupedValue[0].primary.id, 'selfCraft:Gloves:bench', '每 D 性价比模式下 4C +4% 自改自动晋升首位')

  // Top 3 priority actions also honor sortMode toggle
  const mockReport = {
    snapshot: { summary: { level: 92 } },
    diagnostics: { findings: [] },
    overview: [expensiveTrade, strongSelfCraft, tinyCheap]
  }
  const topMax = buildTopPriorityActions(mockReport, 3, { sortMode: 'max_upgrade' })
  assert.equal(topMax[0].id, 'trade:Gloves:1')
  const topRoi = buildTopPriorityActions(mockReport, 3, { sortMode: 'value_per_divine' })
  assert.equal(topRoi[0].id, 'selfCraft:Gloves:bench')

  // Display meta check for selfCraft & trade with craft cost
  const selfMeta = resolveUpgradeDisplayMeta(strongSelfCraft)
  assert.match(selfMeta.categoryLabel, /低成本自改/)
  assert.equal(selfMeta.costLabel, '约 4C')
  const tradeMeta = resolveUpgradeDisplayMeta(expensiveTrade)
  assert.match(tradeMeta.costLabel, /5 D（含 8C 工艺改造）/)

  assert.ok(compareCardsBySortMode(strongSelfCraft, expensiveTrade, 'value_per_divine') < 0)
  assert.ok(compareCardsBySortMode(expensiveTrade, strongSelfCraft, 'max_upgrade') < 0)
})

// ===========================================================================
// 5. Real TradeAdvisor 10D~35D / 80C / 120D ROI formatting, legacy cache
//    hydration, and dual-mode (max_upgrade & value_per_divine) stability
// ===========================================================================
test('Phase2-5: Real TradeAdvisor 10D-35D/80C/120D listings keep precise non-empty ROI in all sort modes and hydrate legacy caches', async () => {
  // (a) Direct TradeAdvisor.evaluateListingBatch output reproducing screenshot-2 real listings
  const advisor = new TradeAdvisor({
    tradeClient: {},
    priceCheckService: { getStatus: () => ({ dcRate: { value: 150, source: 'sampled' } }) },
    auth: {},
    server: { id: 'cn', label: '国服', language: 'zh-CN' }
  })

  const makeEntry = (id, name, baseType, amount, currency, explicitMods = [], craftedMods = []) => ({
    id,
    listing: {
      price: { amount, currency },
      hideout_token: `tok_${id}`,
      method: 'psapi',
      account: { name: `seller_${id}` }
    },
    item: {
      name,
      baseType,
      typeLine: baseType,
      frameType: 2,
      ilvl: 85,
      explicitMods,
      craftedMods
    }
  })

  const listingRecords = [
    {
      entry: makeEntry('l_10d', 'Dread Vise', 'Dragonscale Gauntlets', 10, 'divine', ['+123 to maximum Life', '+13% chance to Suppress Spell Damage']),
      sourceKind: 'rare',
      routeKey: 'rare_main',
      queryId: 'q1'
    },
    {
      entry: makeEntry('l_20d', 'Woe Grip', 'Hydrascale Gauntlets', 20, 'divine', ['+117 to maximum Life', '+48% to Cold Resistance']),
      sourceKind: 'rare',
      routeKey: 'rare_main',
      queryId: 'q1'
    },
    {
      entry: makeEntry('l_35d', 'Chimeric Talons', 'Goliath Gauntlets', 35, 'divine', ['+129 to maximum Life', '+48 to Strength']),
      sourceKind: 'rare',
      routeKey: 'rare_main',
      queryId: 'q1'
    },
    {
      entry: makeEntry('l_80c', 'Budget Grip', 'Dragonscale Gauntlets', 80, 'chaos', ['+85 to maximum Life', '+35% to Fire Resistance']),
      sourceKind: 'rare',
      routeKey: 'rare_main',
      queryId: 'q1'
    },
    {
      entry: makeEntry('l_120d', 'Mirror Tier Grip', 'Titan Gauntlets', 120, 'divine', ['+140 to maximum Life', '+45% to Lightning Resistance']),
      sourceKind: 'rare',
      routeKey: 'rare_main',
      queryId: 'q1'
    }
  ]

  const deltaByListing = {
    l_10d: { dpsPct: 0.2, ehpPct: 12.6 }, // balanced score = 5.16 => 0.52/D
    l_20d: { dpsPct: 0.7, ehpPct: 11.2 }, // balanced score = 4.90 => 0.25/D (or ~0.24 with craft)
    l_35d: { dpsPct: 1.8, ehpPct: 8.5 }, // balanced score = 4.48 => 0.13/D
    l_80c: { dpsPct: 3.2, ehpPct: 6.0 }, // balanced score = 4.32, 80C/150 = 0.533D => ~8.1/D
    l_120d: { dpsPct: 0.8, ehpPct: 1.0 } // balanced score = 0.88, 120D => 0.0073/D (must NOT round to 0!)
  }

  const fakeRuntime = {
    async call(method, payload) {
      assert.equal(method, 'evaluateCandidateItems')
      return {
        results: payload.candidates.map(c => {
          const baseId = String(c.id).split('::craft::')[0]
          const delta = deltaByListing[baseId] || { dpsPct: 0, ehpPct: 0 }
          return {
            id: c.id,
            ok: true,
            before: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 10, fireResMax: 75, coldResMax: 75, lightningResMax: 75 },
            after: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 10, fireResMax: 75, coldResMax: 75, lightningResMax: 75 },
            delta
          }
        })
      }
    }
  }

  const mockSession = {
    league: 'S28',
    effectiveXml: '<PathOfBuilding/>',
    smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
    snapshot: { summary: { mainSocketGroup: 1, mainActiveSkill: 1 } },
    diagnostics: { resistanceProfile: null },
    preferences: { objective: 'balanced', sortMode: 'max_upgrade' }
  }

  const batch = await advisor.evaluateListingBatch({
    runtime: fakeRuntime,
    session: mockSession,
    slotName: 'Gloves',
    slotInfo: { slotName: 'Gloves', rarity: 'RARE', raw: '' },
    slotWeightEntry: { slotName: 'Gloves', statWeights: [], slotGap: null },
    listingRecords,
    dcRate: 150
  })

  assert.equal(batch.recommended.length, 5, '全部 5 件正收益挂单均应进入推荐列表')

  const byId = Object.fromEntries(batch.recommended.map(c => [c.listingId, c]))
  for (const id of ['l_10d', 'l_20d', 'l_35d', 'l_80c', 'l_120d']) {
    const card = byId[id]
    assert.ok(card, `挂单 ${id} 应存在`)
    assert.ok(card.valuePerDivine > 0, `挂单 ${id} 的 valuePerDivine 必须大于 0，实际=${card.valuePerDivine}`)
    const roi = resolveCardRoiDisplay(card, { dcRate: 150, objective: 'balanced' })
    assert.ok(roi && roi.shortText, `挂单 ${id} 的性价比徽章文本不可为空`)
    assert.ok(!/\+0\.0%/.test(roi.shortText), `挂单 ${id} 不可四舍五入为 +0.0%：${roi.shortText}`)
    assert.ok(roi.tooltip.includes('综合提升') && roi.tooltip.includes('总成本'), `挂单 ${id} 应生成完整悬停明细`)
  }

  // Verify exact precision ranges for screenshot-2 cases
  const roi10 = resolveCardRoiDisplay(byId.l_10d, { dcRate: 150 })
  const roi20 = resolveCardRoiDisplay(byId.l_20d, { dcRate: 150 })
  const roi35 = resolveCardRoiDisplay(byId.l_35d, { dcRate: 150 })
  const roi80c = resolveCardRoiDisplay(byId.l_80c, { dcRate: 150 })
  const roi120 = resolveCardRoiDisplay(byId.l_120d, { dcRate: 150 })

  assert.equal(roi10.shortText, '性价比 +0.52%/D')
  assert.equal(roi20.shortText, '性价比 +0.25%/D')
  assert.equal(roi35.shortText, '性价比 +0.13%/D')
  assert.match(roi80c.shortText, /^性价比 \+8\.\d%\/D$/)
  assert.match(roi80c.tooltip, /每 10C/)
  assert.equal(roi120.shortText, '性价比 +0.007%/D')

  // Verify both max_upgrade & value_per_divine keep non-empty ROI on every card
  const sortedMax = sortTradeCandidates(batch.recommended, 'max_upgrade')
  const sortedRoi = sortTradeCandidates(batch.recommended, 'value_per_divine')
  assert.equal(sortedMax[0].listingId, 'l_10d')
  assert.equal(sortedRoi[0].listingId, 'l_80c')
  for (const list of [sortedMax, sortedRoi]) {
    assert.ok(list.every(c => Boolean(resolveCardRoiDisplay(c)?.shortText)))
  }

  // (b) Frontend fallback: card missing valuePerDivine & priceDivine still derives ROI from priceText + delta
  assert.equal(parsePriceTextToDivine('10 D', 150), 10)
  assert.equal(parsePriceTextToDivine('80 C', 160), 0.5)
  assert.equal(parsePriceTextToDivine('20 D（含 36C 工艺改造）', 150), 20)
  const fallbackRoi = resolveCardRoiDisplay({
    title: 'Dread Vise · 腾龙鳞手套',
    priceText: '10 D',
    delta: { dpsPct: 0.2, ehpPct: 12.6 }
  }, { dcRate: 150, objective: 'balanced' })
  assert.equal(fallbackRoi.shortText, '性价比 +0.52%/D')

  // (c) Legacy persisted session hydration backfills valuePerDivine & costDisplayText with craft cost
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-roi-cache-'))
  try {
    const cacheFile = path.join(tmpDir, 'pob-advisor-session.cn.json')
    fs.writeFileSync(cacheFile, JSON.stringify({
      schemaVersion: 2,
      savedAt: '2026-12-19T00:00:00Z',
      session: {
        id: 'legacy-session',
        league: 'S28',
        effectiveXml: '<PathOfBuilding/>',
        snapshot: { summary: { level: 95 }, metrics: {}, slots: [] },
        diagnostics: { findings: [] },
        localOptimizations: { slotWeights: [], gems: [] },
        tradeResultsBySlot: {
          Gloves: {
            slotName: 'Gloves',
            totalMatched: 100,
            recommended: [
              {
                id: 'trade:Gloves:legacy1',
                title: 'Sol Palm · 腾龙鳞手套',
                priceText: '10 D',
                score: 4.9,
                effectiveScore: 4.9,
                passed: true,
                delta: { dpsPct: 0.3, ehpPct: 11.8 },
                craftingSteps: [
                  { type: 'eldritch', label: '古灵重洗：法术伤害压制率 +5%' },
                  { type: 'bench', craftId: 'life_general', label: '工艺台：召唤生物伤害 +22%（空前缀）' }
                ]
              }
            ],
            intercepted: []
          }
        }
      }
    }), 'utf8')

    const svc = new PobAdvisorService({
      pobExport: {},
      pobLauncher: {},
      tradeClient: {},
      priceCheckService: { getStatus: () => ({ dcRate: { value: 150 } }) },
      auth: {},
      userData: tmpDir,
      server: { id: 'cn', label: '国服', language: 'zh-CN' }
    })
    await svc.restorePersistedSessionIfNeeded()
    const hydrated = svc.session?.tradeResultsBySlot?.Gloves?.recommended?.[0]
    assert.ok(hydrated, '应恢复缓存的手套挂单')
    assert.ok(hydrated.valuePerDivine > 0, '旧缓存恢复后应自动补齐 valuePerDivine')
    assert.ok(hydrated.craftCostChaos > 0, '旧缓存恢复后应自动补齐改造费')
    assert.match(hydrated.costDisplayText, /10 D（含 .+ 工艺改造）/)
    const hydratedRoi = resolveCardRoiDisplay(hydrated)
    assert.match(hydratedRoi.shortText, /^性价比 \+0\.4\d%\/D$/)
    assert.match(hydratedRoi.tooltip, /改造约/)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
