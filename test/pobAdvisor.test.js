import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  ANIMATE_GUARDIAN_PRESETS,
  SPECTRE_CATALOG,
  buildTopPriorityActions,
  createDefaultAdvisorPreferences,
  filterAwakenedGemCards,
  filterPassiveCardsForLevel,
  getRemainingLevelUpPoints,
  groupRecommendations,
  isAwakenedGemCard,
  isAwakenedGemName,
  isLevelUpPassiveCard,
  isMaxLevelCharacter,
  optimizationGroupKey,
  resolveAnimateGuardianEffects
} from '../shared/pobAdvisor.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { translateOfficialItemToPobText } from '../electron/modules/pobExport/converter.js'
import { PoeCnTradeClient, parseRateLimitHeaders } from '../electron/modules/priceCheck/client.js'
import {
  AiExplainerService,
  buildAiSystemPrompt,
  buildFactContextSummary
} from '../electron/modules/pobAdvisor/aiExplainer.js'
import {
  SYNERGY_MECHANIC_PENALTY,
  SYNERGY_SCORE_THRESHOLD,
  evaluateConstraints,
  attachValueMetrics,
  scoreDelta
} from '../electron/modules/pobAdvisor/constraintGuard.js'
import {
  analyzeReferenceRepairability,
  generateCraftedVariants,
  inspectCraftability,
  planHarvestResSwaps
} from '../electron/modules/pobAdvisor/craftSimulator.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { runLocalOptimizers } from '../electron/modules/pobAdvisor/optimizers.js'
import { runReferenceDiff } from '../electron/modules/pobAdvisor/referenceDiff.js'
import { HeadlessPobRuntime, PobAdvisorError, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import {
  enrichSlotWeightsWithCurrentMods,
  extractEldritchImplicitsFromSlot,
  extractRetainableModsForSlot,
  filterRetainedModsForServer,
  loadCnTradeCatalog,
  loadEnglishTradeCatalog,
  parseSlotRawMods,
  resolveActiveRetainedMods
} from '../electron/modules/pobAdvisor/slotMods.js'
import { inferSmartConfig } from '../electron/modules/pobAdvisor/smartConfig.js'
import {
  TradeAdvisor,
  buildAdaptiveTradeQueries,
  buildRelaxedFallbackQuery,
  buildUniqueTradeQuery,
  buildWeightedTradeQuery,
  normalizeListingPriceToDivine,
  resolveTradeCategoryForSlot,
  sortByMaxUpgrade
} from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import {
  decodePobCode,
  encodePobCode,
  hasNonEmptyConfig,
  mergeBuildWithSavedConfig
} from '../electron/modules/pobAdvisor/xmlCodec.js'

test('xmlCodec encodes/decodes PoB codes and merges saved Config while keeping fresh gear/tree', () => {
  const freshXml = [
    '<PathOfBuilding>',
    '\t<Build level="95" className="Witch" ascendClassName="Occultist"/>',
    '\t<Tree activeSpec="1"><Spec nodes="1,2,3"/></Tree>',
    '\t<Items><Item id="1">FRESH_RING</Item></Items>',
    '\t<Skills><SkillSet id="1"/></Skills>',
    '\t<Config/>',
    '</PathOfBuilding>'
  ].join('\n')

  const savedXml = [
    '<PathOfBuilding>',
    '\t<Build level="90" className="Witch" ascendClassName="Occultist" pantheonMajorGod="TheBrineKing" bandit="Alira"/>',
    '\t<Tree activeSpec="1"><Spec nodes="1"/></Tree>',
    '\t<Items><Item id="1">OLD_RING</Item></Items>',
    '\t<Config><Input name="enemyIsBoss" string="Pinnacle"/><Input name="usePowerCharges" boolean="true"/></Config>',
    '\t<Calcs><Input name="misc_buffMode" string="EFFECTIVE"/></Calcs>',
    '</PathOfBuilding>'
  ].join('\n')

  assert.equal(hasNonEmptyConfig(freshXml), false)
  assert.equal(hasNonEmptyConfig(savedXml), true)

  const code = encodePobCode(freshXml)
  assert.equal(decodePobCode(code), freshXml)

  const merged = mergeBuildWithSavedConfig(freshXml, savedXml)
  assert.equal(hasNonEmptyConfig(merged), true)
  assert.match(merged, /level="95"/)
  assert.match(merged, /FRESH_RING/)
  assert.doesNotMatch(merged, /OLD_RING/)
  assert.match(merged, /enemyIsBoss.*Pinnacle/)
  assert.match(merged, /pantheonMajorGod="TheBrineKing"/)
  assert.match(merged, /bandit="Alira"/)
  assert.match(merged, /<Calcs>/)
})

test('constraintGuard intercepts broken attributes, uncapped resists, over-reserved mana, and locked uniques', () => {
  const base = {
    primaryDps: 10_000_000,
    ehp: 60_000,
    str: 120,
    dex: 120,
    int: 200,
    reqStr: 111,
    reqDex: 111,
    reqInt: 155,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 75,
    fireResMax: 75,
    coldResMax: 75,
    lightningResMax: 75,
    chaosInoculation: false,
    manaUnreserved: 45,
    manaCost: 22,
    bloodMagic: false,
    eldritchBattery: false,
    hitChance: 100,
    spellSuppressionChance: 100,
    triggerRate: 7.57
  }

  // Case 1: Clean upgrade passes
  const cleanAfter = { ...base, primaryDps: 11_500_000, ehp: 63_000 }
  const cleanCheck = evaluateConstraints({
    before: base,
    after: cleanAfter,
    delta: { dpsPct: 15, ehpPct: 5 },
    slotInfo: { slotName: 'Ring 1', isUnique: false },
    preferences: { objective: 'balanced' }
  })
  assert.equal(cleanCheck.passed, true)
  assert.equal(cleanCheck.score, scoreDelta({ dpsPct: 15, ehpPct: 5 }, 'balanced'))
  const valued = attachValueMetrics(cleanCheck, 2)
  assert.equal(valued.valuePerDivine, Number((cleanCheck.score / 2).toFixed(2)))

  // Case 2: Drops fire res, breaks dex req, over-reserves mana, drops trigger rate
  const brokenAfter = {
    ...base,
    primaryDps: 12_000_000,
    dex: 105,
    fireRes: 62,
    manaUnreserved: -10,
    triggerRate: 5.0
  }
  const brokenCheck = evaluateConstraints({
    before: base,
    after: brokenAfter,
    delta: { dpsPct: 20, ehpPct: -8 },
    slotInfo: { slotName: 'Belt', isUnique: true, name: 'Mageblood' },
    preferences: { objective: 'balanced', unlockedUniqueSlots: [] }
  })
  assert.equal(brokenCheck.passed, false)
  const codes = new Set(brokenCheck.violations.map(v => v.code))
  assert.ok(codes.has('UNIQUE_LOCKED'))
  assert.ok(codes.has('ATTR_DEFICIT'))
  assert.ok(codes.has('RES_UNCAP'))
  assert.ok(codes.has('MANA_OVER_RESERVED'))
  assert.ok(brokenCheck.warnings.some(w => /触发频率下降/.test(w)))

  // Case 3: Unlocking unique slot removes UNIQUE_LOCKED
  const unlockedCheck = evaluateConstraints({
    before: base,
    after: cleanAfter,
    delta: { dpsPct: 15, ehpPct: 5 },
    slotInfo: { slotName: 'Belt', isUnique: true, name: 'Mageblood' },
    preferences: { objective: 'balanced', unlockedUniqueSlots: ['Belt'] }
  })
  assert.equal(unlockedCheck.passed, true)

  // Case 4: Dropping Spectre cap below configured Spectres is blocked, while spare cap is allowed
  const spectreDrop = evaluateConstraints({
    before: { ...base, spectreLimit: 3, configuredSpectreCount: 3 },
    after: { ...base, spectreLimit: 2, configuredSpectreCount: 3 },
    delta: { dpsPct: 8, ehpPct: 4 }
  })
  assert.equal(spectreDrop.passed, false)
  assert.ok(spectreDrop.violations.some(v => v.code === 'SPECTRE_LIMIT_DROP'))

  const spectreSpare = evaluateConstraints({
    before: { ...base, spectreLimit: 3, configuredSpectreCount: 2 },
    after: { ...base, spectreLimit: 2, configuredSpectreCount: 2 },
    delta: { dpsPct: 8, ehpPct: 4 }
  })
  assert.equal(spectreSpare.passed, true)
})

test('smartConfig and diagnostics derive accurate assumptions and critical findings', () => {
  const snapshot = {
    metrics: {
      fireRes: 61, fireResMax: 75, fireResOverCap: 0,
      coldRes: 75, coldResMax: 75, coldResOverCap: 5,
      lightningRes: 75, lightningResMax: 75, lightningResOverCap: 25,
      chaosRes: -20, chaosInoculation: false,
      str: 100, reqStr: 111, dex: 120, reqDex: 100, int: 180, reqInt: 155,
      hitChance: 92.4, spellSuppressionChance: 72,
      manaUnreserved: 30, manaCost: 20, bloodMagic: false, eldritchBattery: false,
      physMaxHit: 8200
    },
    slots: [{ slotName: 'Amulet', equipped: true, name: 'Test Amulet', anoints: [], mods: ['Power Charge on Critical'] }],
    flasks: [
      { slotName: 'Flask 1', baseName: 'Diamond Flask', active: false, quality: 10, mods: ['50% increased Armour during Effect'] },
      { slotName: 'Flask 2', baseName: 'Granite Flask', active: false, quality: 20, mods: ['55% increased Armour during Effect'] }
    ],
    skills: [
      { index: 1, isMain: true, enabled: true, gems: [{ name: 'Winter Orb', level: 19, quality: 14, enabled: true, isAwakened: false }] }
    ],
    config: {}
  }

  const smart = inferSmartConfig(snapshot, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(smart.configOverrides.enemyIsBoss, 'Pinnacle')
  assert.equal(smart.activateUtilityFlasks, true)
  assert.equal(smart.configOverrides.usePowerCharges, true)

  const diag = runDiagnostics(snapshot)
  assert.ok(diag.criticalCount >= 3)
  assert.ok(diag.findings.some(f => f.title.includes('元素抗性未达上限')))
  assert.ok(diag.findings.some(f => f.title.includes('混沌抗性为负')))
  assert.ok(diag.findings.some(f => f.title.includes('属性不满足')))
  assert.ok(diag.findings.some(f => f.title.includes('项链尚未涂油')))
  assert.ok(diag.findings.some(f => f.title.includes('药剂后缀效果重复')))
})

test('tradeAdvisor query builder, price normalization, and CN/EN item translation', () => {
  assert.equal(resolveTradeCategoryForSlot('Weapon 1', 'Wand'), 'weapon.wand')
  assert.equal(resolveTradeCategoryForSlot('Ring 1', 'Ring'), 'accessory.ring')
  assert.equal(normalizeListingPriceToDivine({ amount: 300, currency: 'chaos' }, 150), 2)
  assert.equal(normalizeListingPriceToDivine({ amount: 5, currency: 'divine' }, 150), 5)

  const query = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Ring 1',
      itemType: 'Ring',
      statWeights: [
        { id: 'pseudo.pseudo_total_life', weight: 0.25 },
        { id: 'pseudo.pseudo_total_chaos_resistance', weight: 0.4 }
      ]
    },
    preferences: { budgetDivine: 10 }
  })
  assert.equal(query.query.status.option, 'securable')
  assert.equal(query.query.filters.type_filters.filters.category.option, 'accessory.ring')
  assert.equal(query.query.filters.trade_filters.filters.price.max, 10)
  assert.equal(query.query.stats[0].type, 'weight')
  assert.equal(query.sort['statgroup.0'], 'desc')

  const enItem = translateOfficialItemToPobText({
    frameType: 2,
    name: 'Viper Band',
    baseType: 'Two-Stone Ring',
    typeLine: 'Two-Stone Ring',
    inventoryId: 'Stash1',
    ilvl: 84,
    implicitMods: ['+14% to Fire and Cold Resistances'],
    explicitMods: ['+75 to maximum Life', '+32% to Chaos Resistance']
  }, { language: 'en', slotName: 'Ring 1' })
  assert.equal(enItem.ok, true)
  assert.equal(enItem.complete, true)
  assert.match(enItem.text, /Rarity: RARE/)
  assert.match(enItem.text, /Two-Stone Ring/)
  assert.match(enItem.text, /\+75 to maximum Life/)

  const cnItem = translateOfficialItemToPobText({
    frameType: 2,
    name: '测试之戒',
    baseType: '双玉戒指',
    typeLine: '双玉戒指',
    inventoryId: 'Stash1',
    ilvl: 84,
    implicitMods: ['火焰与冰霜抗性 +14%'],
    explicitMods: ['+75 最大生命', '+32% 混沌抗性']
  }, { language: 'zh-CN', slotName: 'Ring 1' })
  assert.equal(cnItem.ok, true)
  assert.match(cnItem.text, /Two-Stone Ring/)
  assert.match(cnItem.text, /maximum Life/i)

  // PoE 3.28/3.30 structured mod objects with domain/flags, reference markup, and pseudoMods
  const structuredEnItem = translateOfficialItemToPobText({
    frameType: 2,
    name: 'Bramble Grip',
    baseType: 'Warlock Gloves',
    typeLine: 'Warlock Gloves',
    ilvl: 85,
    implicitMods: [{ description: '+14% to Fire and Cold Resistances', domain: 'implicit' }],
    explicitMods: [
      { description: '+88 to maximum Life', domain: 'fractured', flags: { fractured: true } },
      { description: '+15% to [PlayerItemRarity|Item Rarity]', domain: 'explicit' },
      { description: '+30% to Chaos Resistance', domain: 'crafted', flags: { crafted: true } }
    ],
    pseudoMods: ['+88 total maximum Life']
  }, { language: 'en', slotName: 'Gloves' })
  assert.equal(structuredEnItem.ok, true)
  assert.equal(structuredEnItem.complete, true)
  assert.match(structuredEnItem.text, /\{fractured\}\+88 to maximum Life/)
  assert.match(structuredEnItem.text, /\+15% to Item Rarity/)
  assert.match(structuredEnItem.text, /\{crafted\}\+30% to Chaos Resistance/)
  assert.doesNotMatch(structuredEnItem.text, /total maximum Life/)
  assert.deepEqual(structuredEnItem.mods.fractured, ['+88 to maximum Life'])
  assert.deepEqual(structuredEnItem.mods.crafted, ['+30% to Chaos Resistance'])
  assert.deepEqual(structuredEnItem.mods.explicit, ['+15% to Item Rarity'])

  assert.doesNotMatch(pobLocalizer.modLine({ description: '+15% to [PlayerItemRarity|Item Rarity]' }), /\[object Object\]|\[PlayerItemRarity\|/)
})

test('PobAdvisorService.scanTradeSlot syncs updated budgetDivine and parses structured 3.30 trade listings', async () => {
  const capturedQueries = []
  const tradeClientStub = {
    origin: 'https://www.pathofexile.com',
    async search(league, query) {
      capturedQueries.push({ league, query })
      return { id: 'q1', total: 1, result: ['listing1'] }
    },
    async fetch() {
      return {
        result: [{
          id: 'listing1',
          listing: {
            price: { amount: 25, currency: 'divine' },
            account: { name: 'seller1' },
            whisper: '@seller1 Hi'
          },
          item: {
            id: 'item1',
            frameType: 2,
            name: 'Viper Grip',
            baseType: 'Warlock Gloves',
            typeLine: 'Warlock Gloves',
            ilvl: 85,
            implicitMods: [{ description: '+12% to Fire and Cold Resistances', domain: 'implicit' }],
            explicitMods: [
              { description: '+85 to maximum Life', domain: 'fractured', flags: { fractured: true } },
              { description: '+32% to Chaos Resistance', domain: 'crafted', flags: { crafted: true } }
            ]
          }
        }]
      }
    }
  }
  const runtimeStub = {
    async call(method) {
      assert.equal(method, 'evaluateCandidateItems')
      return {
        results: [{
          id: 'listing1',
          ok: true,
          before: { primaryDps: 100000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20, str: 200, reqStr: 150, dex: 120, reqDex: 100, int: 250, reqInt: 200, hitChance: 100, spellSuppressionChance: 0, manaUnreserved: 100, manaCost: 20 },
          after: { primaryDps: 105000, ehp: 58000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 52, str: 200, reqStr: 150, dex: 120, reqDex: 100, int: 250, reqInt: 200, hitChance: 100, spellSuppressionChance: 0, manaUnreserved: 100, manaCost: 20 },
          delta: { dpsPct: 5, ehpPct: 16 }
        }]
      }
    },
    dispose() {}
  }

  const service = new PobAdvisorService({
    pobExport: null,
    pobLauncher: null,
    tradeClient: tradeClientStub,
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
    auth: null,
    userData: '',
    server: { id: 'international', label: '国际服', language: 'en' },
    runtime: runtimeStub
  })
  service.session = {
    id: 's1',
    league: 'Covens',
    effectiveXml: '<PathOfBuilding/>',
    preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 10, unlockedUniqueSlots: [] },
    smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
    snapshot: { summary: { mainSocketGroup: 1 }, slots: [{ slotName: 'Gloves', isUnique: false }] },
    localOptimizations: {
      slotWeights: [{
        slotName: 'Gloves',
        itemType: 'Gloves',
        statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.2, gainScore: 2 }]
      }]
    },
    tradeResultsBySlot: {}
  }

  const res = await service.scanTradeSlot({
    slotName: 'Gloves',
    preferences: { budgetDivine: 50 }
  })
  assert.equal(capturedQueries.length, 1)
  assert.equal(capturedQueries[0].query.query.filters.trade_filters.filters.price.max, 50)
  assert.equal(service.session.preferences.budgetDivine, 50)
  assert.equal(res.budgetDivine, 50)
  assert.equal(res.skippedCount, 0)
  assert.equal(res.recommended.length, 1)
  assert.ok(res.recommended[0].mods.some(m => m.startsWith('[分裂]')))
  assert.ok(res.recommended[0].mods.some(m => m.startsWith('[工艺]')))
  assert.ok(res.recommended[0].mods.every(m => !m.includes('[object Object]')))
  service.dispose()
})

test('groupRecommendations merges cards for the same optimization point with highest-gain primary and collapsed alternatives', () => {
  const groups = groupRecommendations([
    { id: 'g1', category: 'gem', score: 18, passed: true, delta: { dpsPct: 30.9 }, patch: { type: 'replaceGem', groupIndex: 1, gemIndex: 3 } },
    { id: 'g2', category: 'gem', score: 21, passed: true, delta: { dpsPct: 35.0 }, patch: { type: 'replaceGem', groupIndex: 1, gemIndex: 3 } },
    { id: 'g3', category: 'gem', score: 20, passed: true, delta: { dpsPct: 33.4 }, patch: { type: 'replaceGem', groupIndex: 1, gemIndex: 4 } },
    { id: 'p1', category: 'passive', score: 10.4, passed: true, delta: { ehpPct: 26.1 }, patch: { type: 'modifyNodes', removeNodeIds: [11], addNodeIds: [99] } },
    { id: 'p2', category: 'passive', score: 10.4, passed: true, delta: { ehpPct: 26.1 }, patch: { type: 'modifyNodes', removeNodeIds: [22], addNodeIds: [99] } },
    { id: 'p3', category: 'passive', score: 10.2, passed: true, delta: { ehpPct: 25.5 }, patch: { type: 'modifyNodes', removeNodeIds: [33], addNodeIds: [99] } },
    { id: 'a1', category: 'anoint', score: 9, passed: true, delta: { dpsPct: 15 }, patch: { type: 'setAnoint', nodeName: 'Whispers of Doom' } },
    { id: 'a2', category: 'anoint', score: 6, passed: true, delta: { dpsPct: 10 }, patch: { type: 'setAnoint', nodeName: 'Tranquility' } }
  ])

  assert.equal(groups.length, 4)
  assert.equal(groups[0].primary.id, 'g2')
  assert.deepEqual(groups[0].alternatives.map(a => a.id), ['g1'])
  assert.equal(groups[1].primary.id, 'g3')
  assert.equal(groups[1].alternatives.length, 0)
  const passiveGroup = groups.find(g => g.groupKey === 'passive:add:99')
  assert.equal(passiveGroup.alternatives.length, 2)
  const anointGroup = groups.find(g => g.groupKey === 'anoint:Amulet')
  assert.equal(anointGroup.primary.id, 'a1')
  assert.deepEqual(anointGroup.alternatives.map(a => a.id), ['a2'])
})

test('pobLocalizer translates classes, gems, Vaal/Awakened skills, notables, items, and numeric mod lines to Chinese', () => {
  assert.equal(pobLocalizer.className('Necromancer'), '死灵师')
  assert.equal(pobLocalizer.className('Occultist'), '秘术家')
  assert.equal(pobLocalizer.skill('Tempest Shield'), '暴风之盾')
  assert.match(pobLocalizer.skill('Vaal Haste'), /瓦尔/)
  assert.match(pobLocalizer.skill('Awakened Cold Penetration'), /[\u4e00-\u9fff]/)
  assert.equal(pobLocalizer.passive('Tranquility'), '宁静')
  const suppressed = pobLocalizer.modLine('+14% chance to Suppress Spell Damage')
  assert.match(suppressed, /14%/)
  assert.match(suppressed, /[\u4e00-\u9fff]/)

  // Verify PoeCharm CSV parsing supports "en",zh (unquoted right column) without leaking support gem names into passives
  const pobDir = findInstalledPobForLiveTest()
  if (pobDir) {
    pobLocalizer.attachPoeCharmDir(pobDir)
    assert.equal(pobLocalizer.passive('Mana Mastery'), '魔力专精')
    assert.equal(pobLocalizer.passive('Minion Damage'), '召唤生物伤害')
    assert.equal(pobLocalizer.passive('Sacrifice'), '亡灵招集')
  }
})

test('serverIpcPolicy allows pob-advisor channels in both CN and International modes', () => {
  for (const serverId of ['cn', 'international']) {
    for (const channel of ['pob-advisor:status', 'pob-advisor:analyze', 'pob-advisor:cancel-analyze', 'pob-advisor:scan-trade-slot', 'pob-advisor:travel-to-hideout', 'pob-advisor:simulate-bundle', 'pob-advisor:ai-ask']) {
      assert.equal(serverChannelFailure({ id: serverId }, channel, false, []), null, `${serverId} should allow ${channel}`)
    }
  }
})

test('PobAdvisorService reads launcher state without calling getState() (no flicker) and restores persisted session on restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-race-'))
  const fakePobDir = path.join(tmpDir, 'PoeCharm', 'PathOfBuildingCommunity-Portable')
  fs.mkdirSync(fakePobDir, { recursive: true })
  fs.writeFileSync(path.join(fakePobDir, 'Launch.lua'), '-- stub')
  fs.writeFileSync(path.join(fakePobDir, 'lua51.dll'), 'MZ')
  fs.writeFileSync(path.join(tmpDir, 'pob-launcher.json'), JSON.stringify({ directory: path.join(tmpDir, 'PoeCharm') }))

  let getStateCalled = false
  const launcherStub = {
    configFile: path.join(tmpDir, 'pob-launcher.json'),
    snapshot: () => ({ busy: false, directory: '' }),
    getState: async () => { getStateCalled = true; return { success: true, state: { busy: true, directory: '' } } }
  }

  const service = new PobAdvisorService({
    pobExport: null,
    pobLauncher: launcherStub,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: tmpDir
  })
  try {
    const status = await service.getStatus()
    assert.equal(getStateCalled, false, 'getStatus must NOT invoke pobLauncher.getState()')
    assert.equal(status.pobInstalled, true)
    assert.equal(status.pobDir, fakePobDir)
    assert.equal(status.lastReport, null)

    // Persist a session and verify a freshly created service restores it immediately
    service.session = {
      id: 'session_saved_1',
      analyzedAt: '2026-12-01T16:20:00.000Z',
      restoredFromCache: false,
      sourceLabel: 'the_fish (Covens)',
      sourceWarnings: [],
      league: 'Covens',
      effectiveXml: '<PathOfBuilding/>',
      referenceXml: '',
      hasSavedConfig: false,
      preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 10 },
      userConfigOverrides: {},
      skillOverrides: [],
      smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
      snapshot: { summary: { level: 95, mainSkillName: 'Raise Spectre' }, metrics: { primaryDps: 5000000 } },
      toggleableSkills: [],
      diagnostics: { healthScore: 88, criticalCount: 0, warningCount: 1, findings: [] },
      localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] },
      referenceDiff: null,
      tradeResultsBySlot: {}
    }
    await service.persistSession()

    const restarted = new PobAdvisorService({
      pobExport: null,
      pobLauncher: launcherStub,
      tradeClient: null,
      priceCheckService: null,
      auth: null,
      userData: tmpDir
    })
    const restoredStatus = await restarted.getStatus()
    assert.equal(restoredStatus.hasActiveSession, true)
    assert.equal(restoredStatus.lastReport?.sourceLabel, 'the_fish (Covens)')
    assert.equal(restoredStatus.lastReport?.restoredFromCache, true)
    restarted.dispose()
  } finally {
    service.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

function findInstalledPobForLiveTest() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (!fs.existsSync(cfgPath)) return ''
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return resolvePobPortableDir(cfg)
  } catch {
    return ''
  }
}

test('SPECTRE_CATALOG and resolveAnimateGuardianEffects resolve CN names, Wake of Destruction, and Vaal curse on hit', () => {
  assert.ok(SPECTRE_CATALOG.length >= 15)
  assert.equal(SPECTRE_CATALOG.find(s => s.nameEn === 'Perfect Guardian Turtle')?.nameZh, '完美守护野龟')
  assert.equal(SPECTRE_CATALOG.find(s => s.nameEn === 'Perfect Spirit of Fortune')?.nameZh, '完美运势之魂')
  assert.equal(SPECTRE_CATALOG.find(s => s.nameEn === 'Perfect Pain Artist')?.nameZh, '完美苦痛尊师')
  const endgame = ANIMATE_GUARDIAN_PRESETS.find(p => p.id === 'endgame')
  assert.ok(endgame)
  assert.match(endgame.label, /无常法袍/)
  const effects = resolveAnimateGuardianEffects(endgame.items)
  assert.ok(effects.rawItems['Weapon 1']?.includes('Kingmaker'))
  assert.ok(effects.rawItems['Body Armour']?.includes('Garb of the Ephemeral'))
  assert.ok(effects.allyModLines.some(l => l.includes('+50% to Critical Strike Multiplier')))
  assert.ok(effects.allyModLines.some(l => l.includes('cannot deal Critical Strikes')))
  assert.ok(effects.curseSkills.includes('Temporal Chains'))
  assert.equal(effects.configInputs.buffFortification, true)
  assert.equal(effects.configInputs.overrideFortification, 10)
  assert.equal(effects.configInputs.conditionEnemyScorched, true)
  assert.equal(effects.configInputs.conditionScorchedEffect, 13)

  const shockCurse = resolveAnimateGuardianEffects(
    { Gloves: 'southbound', Boots: 'wake_of_destruction' },
    { gloveVaalCurse: 'elemental_weakness' }
  )
  assert.equal(shockCurse.configInputs.conditionEnemyShocked, true)
  assert.equal(shockCurse.configInputs.conditionShockEffect, 15)
  assert.deepEqual(shockCurse.curseSkills, ['Elemental Weakness'])
  assert.match(shockCurse.rawItems.Gloves, /Curse Enemies with Elemental Weakness on Hit/)
  assert.match(shockCurse.rawItems.Gloves, /Corrupted/)
})

test('PobAdvisorService preserves per-character combat config across re-analyze, export-code handoff, and restart without cross-character leakage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-profile-'))
  const fakePobDir = path.join(tmpDir, 'PoeCharm', 'PathOfBuildingCommunity-Portable')
  fs.mkdirSync(fakePobDir, { recursive: true })
  fs.writeFileSync(path.join(fakePobDir, 'Launch.lua'), '-- stub')
  fs.writeFileSync(path.join(fakePobDir, 'lua51.dll'), 'MZ')

  const makeXml = tag => [
    '<PathOfBuilding>',
    `\t<Build level="95" className="Witch" ascendClassName="Necromancer" note="${tag}"/>`,
    '\t<Tree activeSpec="1"><Spec nodes="1,2,3"/></Tree>',
    '\t<Items/>',
    '\t<Skills><SkillSet id="1"/></Skills>',
    '\t<Config/>',
    '</PathOfBuilding>'
  ].join('\n')

  const loadCalls = []
  const runtimeStub = {
    async inspectEnvironment() {
      return { pobInstalled: true, pobDir: fakePobDir, pobVersion: '2.68.1', pythonReady: true, ready: true }
    },
    async call(method, params = {}) {
      if (method === 'loadBuildXml') {
        loadCalls.push(structuredClone(params))
        const overrides = new Map((params.skillOverrides || []).map(o => [`${o.groupIndex}:${o.gemIndex}`, o]))
        const precisionOv = overrides.get('2:1')
        const vaalHasteOv = overrides.get('3:1')
        const precisionOn = precisionOv ? Boolean(precisionOv.enabled) : true
        const vaalHasteRegularOn = vaalHasteOv ? Boolean(vaalHasteOv.enableGlobal2) : true
        const manaUnreserved = vaalHasteRegularOn ? -120 : (precisionOn ? 80 : 140)
        const mainGroup = params.mainSocketGroup || 1
        const xmlHasDefaultSpectres = String(params.xml || '').includes('XML_WITH_SPECTRES')
        const spectreList = params.minionConfig?.spectres?.length
          ? params.minionConfig.spectres
          : (xmlHasDefaultSpectres ? ['Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh'] : [])
        return {
          summary: {
            level: 95,
            className: 'Witch',
            ascendClassName: 'Necromancer',
            mainSocketGroup: mainGroup,
            mainSkillName: mainGroup === 4 ? 'Summon Raging Spirit' : 'Raise Spectre'
          },
          metrics: {
            primaryDps: 2_000_000,
            ehp: 60_000,
            fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30,
            fireResMax: 75, coldResMax: 75, lightningResMax: 75,
            fireResOverCap: 20, coldResOverCap: 20, lightningResOverCap: 20,
            str: 150, reqStr: 111, dex: 150, reqDex: 111, int: 250, reqInt: 155,
            hitChance: 100, spellSuppressionChance: 0,
            mana: 1000, manaReservedPct: vaalHasteRegularOn ? 112 : 86, manaUnreserved, manaCost: 20,
            bloodMagic: false, eldritchBattery: false, chaosInoculation: false, physMaxHit: 18_000
          },
          manaReservations: [],
          spectreList,
          skills: [
            { index: 1, label: 'Raise Spectre', slot: 'Body Armour', enabled: true, isMain: mainGroup === 1, gems: [{ gemIndex: 1, name: 'Raise Spectre', level: 20, quality: 20, enabled: true, enableGlobal1: true, enableGlobal2: false, isSupport: false, isVaal: false, isReservation: false, isGuard: false }] },
            { index: 2, label: 'Precision', slot: 'Boots', enabled: true, isMain: false, gems: [{ gemIndex: 1, name: 'Precision', level: 20, quality: 0, enabled: precisionOn, enableGlobal1: precisionOn, enableGlobal2: false, isSupport: false, isVaal: false, isReservation: true, isGuard: false }] },
            { index: 3, label: 'Vaal Haste', slot: 'Gloves', enabled: true, isMain: false, gems: [{ gemIndex: 1, name: 'Vaal Haste', level: 20, quality: 0, enabled: true, enableGlobal1: true, enableGlobal2: vaalHasteRegularOn, isSupport: false, isVaal: true, isReservation: true, isGuard: false }] },
            { index: 4, label: 'Summon Raging Spirit', slot: 'Helmet', enabled: true, isMain: mainGroup === 4, gems: [{ gemIndex: 1, name: 'Summon Raging Spirit', level: 20, quality: 20, enabled: true, enableGlobal1: true, enableGlobal2: false, isSupport: false, isVaal: false, isReservation: false, isGuard: false }] }
          ],
          slots: [
            { slotName: 'Amulet', equipped: true, name: 'Test Amulet', baseName: 'Jade Amulet', isUnique: false, anoints: ['Tranquility'], mods: ['Power Charge on Critical'] },
            { slotName: 'Belt', equipped: true, name: 'Mageblood', baseName: 'Heavy Belt', isUnique: true, anoints: [], mods: [] }
          ],
          flasks: [
            { slotName: 'Flask 1', baseName: 'Diamond Flask', active: params.activateUtilityFlasks === true, quality: 20, mods: [] }
          ],
          config: {}
        }
      }
      if (method === 'optimizeGems') return { upgrades: [], replacements: [] }
      if (method === 'optimizeAnoints') return { currentAnoint: 'Tranquility', candidates: [] }
      if (method === 'analyzePassiveNodes') return { candidates: [] }
      if (method === 'computeSlotStatWeights') return { slots: [] }
      throw new Error(`Unexpected runtime method: ${method}`)
    },
    dispose() {}
  }

  const pobExportStub = {
    async exportBuild({ character, league }) {
      return {
        code: encodePobCode(makeXml(`${character}_${league}`)),
        warnings: [],
        character: { name: character, league }
      }
    }
  }

  const makeService = () => new PobAdvisorService({
    pobExport: pobExportStub,
    pobLauncher: null,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: tmpDir,
    runtime: runtimeStub
  })

  const service = makeService()
  try {
    // 1. Initial analysis of CharA: Vaal Haste should auto-switch to Vaal-only due to mana overflow
    const first = await service.analyze({ source: 'self', character: 'CharA', league: 'Covens' })
    assert.equal(first.preservedUserConfig, false)
    assert.equal(first.hasCustomCombatConfig, false)
    assert.equal(first.toggleableSkills.find(s => s.name === 'Vaal Haste')?.mode, 'vaalOnly')

    // 2. Customize combat config, aura toggle (disable Precision, leave Vaal Haste untouched),
    //    spectres + AG, main skill, utility flask OFF, and unlock unique slot
    await service.recalculate({
      configOverrides: { usePowerCharges: false, activateUtilityFlasks: false, enemyIsBoss: 'None' },
      preferences: { scenario: 'mapping', unlockedUniqueSlots: ['Belt'] },
      mainSocketGroup: 4,
      skillOverrides: [{ groupIndex: 2, gemIndex: 1, enabled: false, enableGlobal1: false, enableGlobal2: false }],
      minionConfig: {
        spectres: ['Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh'],
        animateGuardian: { enabled: true, items: { 'Weapon 1': 'kingmaker' }, gloveVaalCurse: '' }
      }
    })

    // 3. Re-analyze the same character via 'self' (simulating gear update)
    loadCalls.length = 0
    const reanalyzed = await service.analyze({
      source: 'self',
      character: 'CharA',
      league: 'Covens',
      preferences: { objective: 'balanced', scenario: 'mapping', budgetDivine: 10, unlockedUniqueSlots: ['Belt'] }
    })
    assert.equal(reanalyzed.preservedUserConfig, true)
    assert.equal(reanalyzed.hasCustomCombatConfig, true)
    assert.equal(reanalyzed.snapshot.summary.mainSocketGroup, 4, '应保留手动选择的主技能')
    assert.equal(reanalyzed.minionConfig.spectres[0], 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh')
    assert.equal(reanalyzed.minionConfig.animateGuardian.enabled, true)
    assert.equal(reanalyzed.toggleableSkills.find(s => s.name === 'Precision')?.enabled, false, '应保留手动关闭的光环')
    assert.equal(reanalyzed.toggleableSkills.find(s => s.name === 'Vaal Haste')?.mode, 'vaalOnly', '未手动触碰的瓦尔光环爆蓝时仍应保持仅用瓦尔')
    assert.equal(reanalyzed.assumptions.find(a => a.key === 'usePowerCharges')?.value, false)
    assert.equal(reanalyzed.assumptions.find(a => a.key === 'activateUtilityFlasks')?.value, false)
    assert.equal(reanalyzed.assumptions.find(a => a.key === 'enemyIsBoss')?.value, 'None')
    const lastLoad = loadCalls.at(-1)
    assert.equal(lastLoad.activateUtilityFlasks, false, '显式关闭功能药剂应以 false 传给 Lua')

    // 4. Re-analyze same character via export-code handoff (source: 'code' + character + league)
    const viaExportCode = await service.analyze({
      source: 'code',
      code: encodePobCode(makeXml('CharA_export_v2')),
      character: 'CharA',
      league: 'Covens',
      preferences: { objective: 'balanced', scenario: 'mapping', budgetDivine: 10 }
    })
    assert.equal(viaExportCode.sourceLabel, 'CharA (Covens)')
    assert.equal(viaExportCode.preservedUserConfig, true)
    assert.equal(viaExportCode.minionConfig.spectres.length, 1)
    assert.equal(viaExportCode.toggleableSkills.find(s => s.name === 'Precision')?.enabled, false)

    // 5. Explicitly switching scenario in BuildSourceBar for the same character updates enemyIsBoss
    const switchedBoss = await service.analyze({
      source: 'self',
      character: 'CharA',
      league: 'Covens',
      preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 10 }
    })
    assert.equal(switchedBoss.preferences.scenario, 'pinnacle')
    assert.equal(switchedBoss.assumptions.find(a => a.key === 'enemyIsBoss')?.value, 'Pinnacle')

    // 6. Analyzing a different character or anonymous pasted code must NOT inherit CharA's config
    const charB = await service.analyze({
      source: 'self',
      character: 'CharB',
      league: 'Covens',
      preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 10, unlockedUniqueSlots: ['Belt'] }
    })
    assert.equal(charB.preservedUserConfig, false)
    assert.equal(charB.minionConfig.spectres.length, 0)
    assert.equal(charB.toggleableSkills.find(s => s.name === 'Precision')?.enabled, true)
    assert.deepEqual(charB.preferences.unlockedUniqueSlots, [], '切换不同角色时不应串用暗金解锁槽位')

    const anonCode = await service.analyze({
      source: 'code',
      code: encodePobCode(makeXml('XML_WITH_SPECTRES'))
    })
    assert.equal(anonCode.preservedUserConfig, false)
    assert.equal(anonCode.hasCustomCombatConfig, false, 'XML 自带灵体不应被误标为自定义战斗配置')
    assert.equal(anonCode.minionConfig.spectres.length, 1)

    // 8. Progress events report structured percentages and eagerly persisted minionConfig survives aborted recalculate
    const progressEvents = []
    service.on('progress', evt => progressEvents.push(evt))
    const directWithMinion = await service.analyze({
      source: 'self',
      character: 'CharC',
      league: 'Covens',
      minionConfig: {
        spectres: ['Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh'],
        animateGuardian: { enabled: true, items: { 'Weapon 1': 'kingmaker' }, gloveVaalCurse: '' }
      }
    })
    assert.equal(directWithMinion.minionConfig.spectres[0], 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh')
    assert.equal(directWithMinion.minionConfig.animateGuardian.enabled, true)
    assert.ok(progressEvents.some(e => e.phase === 'export' && e.percent > 0))
    assert.ok(progressEvents.some(e => e.phase === 'done' && e.percent === 100))

    // Simulate user updating minionConfig in recalculate and cancelling mid-flight before PoB finishes
    const origCall = runtimeStub.call.bind(runtimeStub)
    let cancelledMidFlight = false
    runtimeStub.call = async (method, params, opts) => {
      if (method === 'optimizeAnoints' && !cancelledMidFlight) {
        cancelledMidFlight = true
        service.cancelAnalysis()
        throw new PobAdvisorError('CANCELLED', '操作已取消')
      }
      return origCall(method, params, opts)
    }
    await assert.rejects(
      () => service.recalculate({
        minionConfig: {
          spectres: [
            'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh',
            'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh'
          ],
          animateGuardian: { enabled: true, items: { 'Weapon 1': 'kingmaker', 'Body Armour': 'garb_of_the_ephemeral' }, gloveVaalCurse: '' }
        }
      }),
      err => err?.code === 'CANCELLED'
    )
    runtimeStub.call = origCall

    // Re-analyze CharC after aborted recalculate: eagerly persisted spectres & AG must remain intact
    const afterAbort = await service.analyze({ source: 'self', character: 'CharC', league: 'Covens' })
    assert.equal(afterAbort.preservedUserConfig, true)
    assert.equal(afterAbort.minionConfig.spectres.length, 2, '即使重算中途取消，灵体配置也应保留')
    assert.equal(afterAbort.minionConfig.animateGuardian.items['Body Armour'], 'garb_of_the_ephemeral', '即使重算中途取消，幻化守卫装备也应保留')

    // 9. After service restart, re-analyzing CharA still restores CharA's combat config and unlocked slots
    const restarted = makeService()
    try {
      const restoredA = await restarted.analyze({ source: 'self', character: 'CharA', league: 'Covens' })
      assert.equal(restoredA.preservedUserConfig, true)
      assert.equal(restoredA.minionConfig.spectres[0], 'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh')
      assert.equal(restoredA.toggleableSkills.find(s => s.name === 'Precision')?.enabled, false)
      assert.deepEqual(restoredA.preferences.unlockedUniqueSlots, ['Belt'])

      // 8. Reset combat config clears CharA's custom combat overrides
      const resetRes = await restarted.recalculate({ resetCombatConfig: true })
      assert.equal(resetRes.hasCustomCombatConfig, false)
      assert.equal(resetRes.minionConfig.spectres.length, 0)
      assert.equal(resetRes.toggleableSkills.find(s => s.name === 'Precision')?.enabled, true)
    } finally {
      restarted.dispose()
    }
  } finally {
    service.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('live Headless PoB end-to-end analysis, reference diff, and bundle simulation accuracy', { timeout: 120_000 }, async t => {
  const pobDir = findInstalledPobForLiveTest()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过实机引擎集成测试')
    return
  }
  const buildsDir = path.join(pobDir, 'Builds')
  const xmlFiles = fs.existsSync(buildsDir)
    ? fs.readdirSync(buildsDir).filter(f => f.endsWith('.xml'))
    : []
  if (!xmlFiles.length) {
    t.skip('本地 PoB Builds 目录为空，跳过实机测试')
    return
  }

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-test-'))
  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  const service = new PobAdvisorService({
    pobExport: null,
    pobLauncher: { getState: async () => ({ state: { directory: path.dirname(pobDir) } }) },
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: tmpUserData,
    runtime
  })

  try {
    const status = await service.getStatus()
    assert.equal(status.pobInstalled, true)
    assert.ok(status.localBuilds.length >= 1)

    const report = await service.analyze({
      source: 'localBuild',
      localBuildPath: xmlFiles[0],
      referenceSource: xmlFiles.length > 1 ? { type: 'localBuild', localBuildPath: xmlFiles[1] } : null
    })

    assert.ok(report.snapshot.metrics.primaryDps > 0, '基线 DPS 应大于 0')
    assert.ok(typeof report.snapshot.metrics.maxActiveSkillManaCost === 'number', '应返回主动技能最大蓝耗')
    assert.ok(typeof report.snapshot.metrics.effectiveCastPool === 'number', '应返回有效施法资源池')
    assert.ok(Array.isArray(report.snapshot.metrics.allocatedKeystones), '应返回已分配基石数组')
    assert.ok(report.diagnostics.findings.length > 0)
    assert.equal(report.localOptimizations.slotWeights.length, 10)
    assert.ok(
      report.localOptimizations.slotWeights.every(s => s.slotGap && typeof s.slotGap.totalEleResGap === 'number' && typeof s.hasUniqueMechanic === 'boolean'),
      '每个槽位应返回脱装缺口 slotGap 与暗金机制判定 hasUniqueMechanic'
    )
    assert.ok(
      report.localOptimizations.slotWeights.some(s => Array.isArray(s.currentMods) && s.currentMods.length > 0),
      '已装备槽位应提取出可供保留筛选的当前词缀'
    )
    assert.ok(Array.isArray(report.localOptimizations.passives.masterySwaps), '天赋优化应返回专精切换候选列表')

    // Smoke-test new Lua RPC screenSlotUniques on the loaded build
    const screened = await runtime.call('screenSlotUniques', { slotName: 'Gloves', objective: 'balanced', limit: 3 })
    assert.equal(screened.slotName, 'Gloves')
    assert.ok(Array.isArray(screened.candidates))
    // Verify NO Awakened support gems (including Empower/Enhance/Enlighten) are ever recommended
    for (const gemCard of [...(report.localOptimizations.gems || []), ...(report.overview || [])]) {
      assert.equal(isAwakenedGemCard(gemCard), false, `不应推荐任何已移除的强辅技能石：${gemCard.title} (${gemCard.patch?.gemName || ''})`)
    }

    const firstPatchCard = report.overview[0] || report.localOptimizations.anoints.items[0] || report.localOptimizations.gems[0]
    if (firstPatchCard?.patch) {
      const bundle = await service.simulateBundle({ patches: [firstPatchCard.patch], includeCode: true })
      assert.ok(bundle.code.length > 50, '组合试算应生成有效 PoB 导入码')
      const reloadedXml = decodePobCode(bundle.code)
      assert.match(reloadedXml, /<PathOfBuilding/)
      // Verify single-patch fast estimate vs full bundle reload matches within 0.5%
      const diffPct = Math.abs((bundle.delta.dpsPct || 0) - (firstPatchCard.delta.dpsPct || 0))
      assert.ok(diffPct < 0.5, `快算与完整重算误差应 < 0.5%，实际为 ${diffPct.toFixed(3)}%`)
    }

    // Verify Spectre + Animate Guardian recalculation applies real PoB buffs to player stats
    const baseDps = report.snapshot.metrics.primaryDps
    const baseArmour = report.snapshot.metrics.armour
    const withMinions = await service.recalculate({
      minionConfig: {
        spectres: [
          'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh',
          'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh'
        ],
        animateGuardian: {
          enabled: true,
          items: {
            'Weapon 1': 'kingmaker',
            'Helmet': 'leer_cast',
            'Boots': 'legacy_of_fury'
          }
        }
      }
    })
    assert.equal(withMinions.minionConfig.spectres.length, 2)
    assert.equal(withMinions.minionConfig.animateGuardian.enabled, true)
    assert.ok(withMinions.snapshot.metrics.primaryDps > baseDps, '配置灵体与幻化守卫后 DPS 应明显提高')
    assert.ok(withMinions.snapshot.metrics.armour > baseArmour, '配置完美守护龟后护甲应提高')

    // Verify Lua bridge suppresses bestNextNodes when character level is 100
    const lv100Xml = service.session.effectiveXml.replace(/(<Build\b[^>]*\blevel=")\d+(")/i, '$1100$2')
    const lv100Snap = await runtime.call('loadBuildXml', { xml: lv100Xml })
    assert.equal(lv100Snap.summary.level, 100)
    assert.equal(lv100Snap.summary.remainingLevelUpPoints, 0)
    const lv100Passives = await runtime.call('analyzePassiveNodes', { limit: 8, objective: 'balanced' })
    assert.equal(lv100Passives.remainingLevelUpPoints, 0)
    assert.deepEqual(lv100Passives.bestNextNodes, [], 'Lua 端 100 级角色不应返回任何升级加点候选')
  } finally {
    service.dispose()
    fs.rmSync(tmpUserData, { recursive: true, force: true })
  }
})

test('slotMods extracts retainable helmet/boots/wand mods with CN official labels and builds hard trade filters', async () => {
  const [intlCatalog, cnCatalog] = await Promise.all([
    loadEnglishTradeCatalog(),
    loadCnTradeCatalog()
  ])

  const helmetMods = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Helmet',
    equipped: true,
    itemType: 'Helmet',
    raw: [
      'Rarity: RARE',
      'Doom Crown',
      'Bone Helmet',
      'Item Level: 85',
      'Implicits: 1',
      '{exarch}10% increased Mana Reservation Efficiency of Skills',
      '{fractured}+2 to Level of all Minion Skill Gems',
      '+88 to maximum Life',
      '{crafted}+30% to Chaos Resistance'
    ].join('\n')
  }, 'Helmet', cnCatalog)

  const minionGemMod = helmetMods.find(m => m.statId === 'explicit.stat_2162097452' || m.statId === 'fractured.stat_2162097452')
  assert.ok(minionGemMod, '应解析出头盔 +2 召唤生物技能石词缀')
  assert.equal(minionGemMod.recommendedRetain, true)
  assert.equal(minionGemMod.defaultMin, 2)
  assert.equal(minionGemMod.textZh, '所有召唤生物主动技能石等级 +2')
  assert.ok(minionGemMod.queryIds.includes('explicit.stat_2162097452'))
  assert.ok(minionGemMod.queryIds.includes('fractured.stat_2162097452'))
  const exarchMod = helmetMods.find(m => m.isEldritch)
  assert.equal(exarchMod.recommendedRetain, false, '异界基底不应默认强制锁定')

  const bootsMods = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Boots',
    equipped: true,
    itemType: 'Boots',
    raw: [
      'Rarity: RARE',
      'Spirit Stride',
      'Sorcerer Boots',
      'Item Level: 85',
      'Implicits: 0',
      '30% increased Movement Speed',
      '+92 to maximum Life',
      '{crafted}Cannot be Frozen'
    ].join('\n')
  }, 'Boots', cnCatalog)

  const msMod = bootsMods.find(m => m.statId === 'pseudo.pseudo_increased_movement_speed')
  assert.ok(msMod, '应将鞋子移动速度映射到 pseudo 综合移速 ID')
  assert.equal(msMod.recommendedRetain, true)
  assert.equal(msMod.defaultMin, 30)
  assert.equal(msMod.textZh, '30% 移动速度提高')
  const craftedFreeze = bootsMods.find(m => m.sourceType === 'crafted')
  assert.equal(craftedFreeze.recommendedRetain, false, '工艺台词缀不应默认锁定')

  // Boots without movement speed should still expose an opt-in synthetic movement speed filter
  const noMsBoots = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Boots',
    equipped: true,
    itemType: 'Boots',
    raw: 'Rarity: RARE\nHeavy Boots\nTitan Greaves\nImplicits: 0\n+90 to maximum Life\n'
  }, 'Boots', cnCatalog)
  const syntheticMs = noMsBoots.find(m => m.synthetic && m.statId === 'pseudo.pseudo_increased_movement_speed')
  assert.ok(syntheticMs)
  assert.equal(syntheticMs.recommendedRetain, false)

  // Dual +1 minion wand should auto-retain both +1 Spell and +1 Minion Skill Gems
  const wandMods = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Weapon 1',
    equipped: true,
    itemType: 'Wand',
    raw: [
      'Rarity: RARE',
      'Viper Call',
      'Convoking Wand',
      'Item Level: 85',
      'Implicits: 1',
      'Minions deal 26% increased Damage',
      '+1 to Level of all Spell Skill Gems',
      '+1 to Level of all Minion Skill Gems',
      'Minions deal 72% increased Damage'
    ].join('\n')
  }, 'Wand', cnCatalog)
  const wandRecommended = wandMods.filter(m => m.recommendedRetain)
  assert.equal(wandRecommended.length, 2)

  // Verify buildWeightedTradeQuery places weight at statgroup.0 and appends hard count/and filters
  const helmetQuery = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Helmet',
      itemType: 'Helmet',
      statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.2 }],
      currentMods: helmetMods
    },
    preferences: { budgetDivine: 50 }
  })
  assert.equal(helmetQuery.query.stats[0].type, 'weight')
  assert.equal(helmetQuery.sort['statgroup.0'], 'desc')
  const countGroup = helmetQuery.query.stats.find(g => g.type === 'count')
  assert.ok(countGroup, '多源词缀（普通/分裂）应构造 count(min=1) 硬过滤组')
  assert.equal(countGroup.value.min, 1)
  assert.ok(countGroup.filters.some(f => f.id === 'explicit.stat_2162097452' && f.value.min === 2))
  assert.ok(countGroup.filters.some(f => f.id === 'fractured.stat_2162097452' && f.value.min === 2))

  // Verify explicit user clear ([]) removes default retained mods
  const clearedQuery = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Helmet',
      itemType: 'Helmet',
      statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.2 }],
      currentMods: helmetMods
    },
    preferences: { budgetDivine: 50, retainedModsBySlot: { Helmet: [] } }
  })
  assert.equal(clearedQuery.query.stats.length, 1)
  assert.equal(clearedQuery.query.stats[0].type, 'weight')

  // Verify boots query uses single AND filter with custom user min
  const bootsEntry = {
    slotName: 'Boots',
    itemType: 'Boots',
    statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.2 }],
    currentMods: bootsMods
  }
  const customActive = resolveActiveRetainedMods(bootsEntry, {
    Boots: [{ modKey: msMod.modKey, min: 25 }]
  })
  const bootsQuery = buildWeightedTradeQuery({
    slotWeightEntry: bootsEntry,
    retainedMods: customActive,
    preferences: { budgetDivine: 50 }
  })
  const andGroup = bootsQuery.query.stats.find(g => g.type === 'and')
  assert.ok(andGroup)
  assert.deepEqual(andGroup.filters, [{ id: 'pseudo.pseudo_increased_movement_speed', value: { min: 25 } }])
})

test('tradeAdvisor rejects net-negative or DPS-regressing downgrade listings and persists retainedModsBySlot per character', async () => {
  const capturedQueries = []
  const tradeClientStub = {
    origin: 'https://www.pathofexile.com',
    async search(league, query) {
      capturedQueries.push({ league, query })
      return { id: 'q-guard', total: 3, result: ['bad_gloves', 'bad_wand', 'good_upgrade'] }
    },
    async fetch() {
      return {
        result: [
          {
            id: 'bad_gloves',
            listing: { price: { amount: 2, currency: 'divine' }, account: { name: 's1' }, whisper: '@s1' },
            item: { frameType: 2, name: 'Tempest Mitts', baseType: 'Stealth Gloves', typeLine: 'Stealth Gloves', ilvl: 84, explicitMods: ['+128 to maximum Life'] }
          },
          {
            id: 'bad_wand',
            listing: { price: { amount: 3, currency: 'divine' }, account: { name: 's2' }, whisper: '@s2' },
            item: { frameType: 2, name: 'Bad Wand', baseType: 'Convoking Wand', typeLine: 'Convoking Wand', ilvl: 84, explicitMods: ['+1 to Level of all Physical Spell Skill Gems'] }
          },
          {
            id: 'good_upgrade',
            listing: { price: { amount: 15, currency: 'divine' }, account: { name: 's3' }, whisper: '@s3' },
            item: { frameType: 2, name: 'Real Upgrade', baseType: 'Convoking Wand', typeLine: 'Convoking Wand', ilvl: 85, explicitMods: ['+1 to Level of all Spell Skill Gems', '+1 to Level of all Minion Skill Gems'] }
          }
        ]
      }
    }
  }
  const baseMetrics = {
    primaryDps: 1_000_000, ehp: 50_000,
    fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20,
    str: 200, reqStr: 150, dex: 120, reqDex: 100, int: 250, reqInt: 200,
    hitChance: 100, spellSuppressionChance: 0, manaUnreserved: 100, manaCost: 20
  }
  const runtimeStub = {
    async call() {
      return {
        results: [
          // Screenshot case: DPS -4.6%, EHP +2.2%, balanced score = -1.88 (must NEVER be recommended)
          { id: 'bad_gloves', ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 954_000, ehp: 51_100 }, delta: { dpsPct: -4.6, ehpPct: 2.2 } },
          // Severe DPS drop with tiny EHP bump: DPS -22%, EHP +1.5% (must NEVER be recommended)
          { id: 'bad_wand', ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 780_000, ehp: 50_750 }, delta: { dpsPct: -22.0, ehpPct: 1.5 } },
          // Genuine upgrade: DPS +8.5%, EHP +2.0%
          { id: 'good_upgrade', ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 1_085_000, ehp: 51_000 }, delta: { dpsPct: 8.5, ehpPct: 2.0 } }
        ]
      }
    },
    dispose() {}
  }

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-advisor-retain-'))
  try {
    const service = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: tradeClientStub,
      priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
      auth: null,
      userData: tmpUserData,
      server: { id: 'international', label: '国际服', language: 'en' },
      runtime: runtimeStub
    })
    const wandRaw = 'Rarity: RARE\nViper Call\nConvoking Wand\nImplicits: 0\n+1 to Level of all Spell Skill Gems\n+1 to Level of all Minion Skill Gems\n'
    const enrichedWeights = await enrichSlotWeightsWithCurrentMods(
      [{ slotName: 'Weapon 1', itemType: 'Wand', statWeights: [{ id: 'explicit.stat_1589917703', weight: 0.3, gainScore: 5 }] }],
      [{ slotName: 'Weapon 1', equipped: true, isUnique: false, itemType: 'Wand', raw: wandRaw }]
    )
    service.session = {
      id: 's-guard',
      sourceLabel: 'MinionChar (Covens)',
      profileKey: 'MinionChar (Covens)',
      league: 'Covens',
      effectiveXml: '<PathOfBuilding/>',
      preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 50, unlockedUniqueSlots: [], retainedModsBySlot: {} },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      snapshot: { summary: { mainSocketGroup: 1 }, slots: [{ slotName: 'Weapon 1', equipped: true, isUnique: false, itemType: 'Wand', raw: wandRaw }] },
      diagnostics: { findings: [] },
      localOptimizations: { slotWeights: enrichedWeights },
      tradeResultsBySlot: {}
    }

    const res = await service.scanTradeSlot({ slotName: 'Weapon 1' })
    assert.equal(res.recommended.length, 1, '只有真正净正提升的装备才可进入推荐')
    assert.equal(res.recommended[0].listingId, 'good_upgrade')
    assert.equal(res.intercepted.length, 0, '净负提升的降级垃圾装不应进入潜在好胚子')
    assert.equal(res.retainedMods.length, 2, '双+1召级法杖默认自动锁定两个+1技能石词缀')
    const countGroups = capturedQueries[0].query.query.stats.filter(g => g.type === 'count')
    assert.equal(countGroups.length, 2)

    // Verify anti-regression guard intercepts balanced DPS -4.5% even if huge EHP makes overall score positive
    const bigEhpRegression = evaluateConstraints({
      before: baseMetrics,
      after: { ...baseMetrics, primaryDps: 955_000, ehp: 65_000 },
      delta: { dpsPct: -4.5, ehpPct: 30 },
      isTradeUpgrade: true,
      preferences: { objective: 'balanced' }
    })
    assert.equal(bigEhpRegression.passed, false)
    assert.ok(bigEhpRegression.violations.some(v => v.code === 'DPS_REGRESSION'))

    // Verify user custom retainedModsBySlot persists across service restart
    const spellKey = enrichedWeights[0].currentMods.find(m => m.statId === 'explicit.stat_124131830').modKey
    await service.scanTradeSlot({
      slotName: 'Weapon 1',
      preferences: { retainedModsBySlot: { 'Weapon 1': [{ modKey: spellKey, min: 1 }] } }
    })
    service.dispose()

    const service2 = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: tradeClientStub,
      priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
      auth: null,
      userData: tmpUserData,
      server: { id: 'international', label: '国际服', language: 'en' },
      runtime: runtimeStub
    })
    await service2.restorePersistedSessionIfNeeded()
    assert.deepEqual(
      service2.characterProfiles['MinionChar (Covens)'].retainedModsBySlot['Weapon 1'],
      [{ modKey: spellKey, min: 1 }]
    )
    service2.dispose()
  } finally {
    fs.rmSync(tmpUserData, { recursive: true, force: true })
  }
})

test('constraintGuard dual-layer mechanic guard: EB cast pool (main & active skill), hard keystones, limits, and Divine Shield tradeoff', () => {
  const ebBase = {
    primaryDps: 5_000_000,
    ehp: 80_000,
    str: 150, reqStr: 111, dex: 150, reqDex: 111, int: 280, reqInt: 155,
    fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40,
    fireResMax: 75, coldResMax: 75, lightningResMax: 75,
    chaosInoculation: false,
    bloodMagic: false,
    eldritchBattery: true,
    energyShield: 1200,
    manaUnreserved: 12,
    manaCost: 8,
    maxActiveSkillManaCost: 48, // e.g. Flesh Offering / Desecrate / Curse
    allocatedKeystones: ['Eldritch Battery', 'Mind Over Matter', 'Divine Shield'],
    curseLimit: 2,
    totemLimit: 3,
    hitChance: 100,
    spellSuppressionChance: 100
  }

  // 1. Removing EB when unreserved mana < auxiliary active skill cost MUST be intercepted by MANA_INSUFFICIENT
  const removeEbAuxFail = evaluateConstraints({
    before: ebBase,
    after: {
      ...ebBase,
      eldritchBattery: false,
      ehp: 105_000,
      allocatedKeystones: ['Mind Over Matter', 'Divine Shield']
    },
    delta: { dpsPct: 0, ehpPct: 31.25 },
    preferences: { objective: 'balanced' }
  })
  assert.equal(removeEbAuxFail.passed, false)
  assert.ok(removeEbAuxFail.violations.some(v => v.code === 'MANA_INSUFFICIENT'), '移除 EB 导致裸蓝低于辅助主动技能蓝耗必被 MANA_INSUFFICIENT 拦截')
  assert.ok(removeEbAuxFail.violations.some(v => /异能魔力/.test(v.message)))

  // 2. Removing EB when unreserved mana < main skill cost MUST be intercepted by MANA_INSUFFICIENT
  const removeEbMainFail = evaluateConstraints({
    before: { ...ebBase, manaCost: 36, maxActiveSkillManaCost: 36 },
    after: {
      ...ebBase,
      manaCost: 36,
      maxActiveSkillManaCost: 36,
      eldritchBattery: false,
      allocatedKeystones: ['Mind Over Matter', 'Divine Shield']
    },
    delta: { dpsPct: 2, ehpPct: 20 },
    preferences: { objective: 'balanced' }
  })
  assert.equal(removeEbMainFail.passed, false)
  assert.ok(removeEbMainFail.violations.some(v => v.code === 'MANA_INSUFFICIENT'))

  // 3. Layer 1 hard keystone removal (CI / Blood Magic) and limit regression (curseLimit / totemLimit)
  const ciRemoved = evaluateConstraints({
    before: { ...ebBase, chaosInoculation: true, eldritchBattery: false, manaUnreserved: 200, allocatedKeystones: ['Chaos Inoculation'] },
    after: { ...ebBase, chaosInoculation: false, eldritchBattery: false, manaUnreserved: 200, allocatedKeystones: [], curseLimit: 1, totemLimit: 2 },
    delta: { dpsPct: 12, ehpPct: 10 }
  })
  assert.equal(ciRemoved.passed, false)
  assert.ok(ciRemoved.violations.some(v => v.code === 'HARD_MECHANIC_BROKEN' && v.keystone === 'Chaos Inoculation'))
  assert.ok(ciRemoved.violations.some(v => v.code === 'LIMIT_REGRESSION' && v.limitType === 'curse'))
  assert.ok(ciRemoved.violations.some(v => v.code === 'LIMIT_REGRESSION' && v.limitType === 'totem'))

  // 4. Layer 2 soft synergy keystone (Divine Shield): low gain (< 5%) blocked by SYNERGY_MECHANIC_GUARD
  const dsLowGain = evaluateConstraints({
    before: ebBase,
    after: { ...ebBase, allocatedKeystones: ['Eldritch Battery', 'Mind Over Matter'] },
    delta: { dpsPct: 4.0, ehpPct: 2.0 }, // balanced score = 4*0.6 + 2*0.4 = 3.2 < 5.0
    preferences: { objective: 'balanced' }
  })
  assert.equal(dsLowGain.passed, false)
  assert.ok(dsLowGain.score < SYNERGY_SCORE_THRESHOLD)
  assert.ok(dsLowGain.violations.some(v => v.code === 'SYNERGY_MECHANIC_GUARD'))

  // 5. Layer 2 soft synergy keystone (Divine Shield): high gain (>= 5%) passes with explicit warning & penalty
  const dsHighGain = evaluateConstraints({
    before: ebBase,
    after: { ...ebBase, allocatedKeystones: ['Eldritch Battery', 'Mind Over Matter'] },
    delta: { dpsPct: 10.0, ehpPct: 5.0 }, // balanced score = 8.0 >= 5.0
    preferences: { objective: 'balanced' }
  })
  assert.equal(dsHighGain.passed, true)
  assert.equal(dsHighGain.score, 8.0)
  assert.equal(dsHighGain.mechanicPenalty, SYNERGY_MECHANIC_PENALTY)
  assert.equal(dsHighGain.effectiveScore, Number((8.0 - SYNERGY_MECHANIC_PENALTY).toFixed(2)))
  assert.deepEqual(dsHighGain.removedSynergyKeystones, ['Divine Shield'])
  assert.ok(dsHighGain.warnings.some(w => /神威之盾/.test(w)), '放行时必须带明确神威之盾权衡警告')

  // 6. Trade upgrades on Unique slots are not blocked by UNIQUE_LOCKED; mechanic uniques emit risk warning
  const mechanicUniqueTrade = evaluateConstraints({
    before: ebBase,
    after: ebBase,
    delta: { dpsPct: 8, ehpPct: 4 },
    slotInfo: { slotName: 'Helmet', isUnique: true, name: 'The Baron', hasUniqueMechanic: true, uniqueMechanicReason: '核心召唤机制' },
    isTradeUpgrade: true,
    preferences: { objective: 'balanced', unlockedUniqueSlots: [] }
  })
  assert.equal(mechanicUniqueTrade.passed, true)
  assert.ok(mechanicUniqueTrade.warnings.some(w => /核心机制暗金/.test(w)))
})

test('slotMods detects untagged Eldritch implicits without misclassifying native base implicits', async () => {
  const [intlCatalog, cnCatalog] = await Promise.all([
    loadEnglishTradeCatalog(),
    loadCnTradeCatalog()
  ])

  // 1. Gloves without {exarch}/{eater} tags, with Searing Exarch / Eater headers
  const glovesSlot = {
    slotName: 'Gloves',
    equipped: true,
    itemType: 'Gloves',
    raw: [
      'Rarity: RARE',
      'Bramble Grip',
      'Warlock Gloves',
      'Searing Exarch Item',
      'Eater of Worlds Item',
      'Item Level: 85',
      'Implicits: 2',
      '+5% chance to Suppress Spell Damage',
      'Minions deal 17% increased Damage',
      '+85 to maximum Life',
      '+42% to Fire Resistance'
    ].join('\n')
  }
  const glovesMods = extractRetainableModsForSlot(intlCatalog, glovesSlot, 'Gloves', cnCatalog)
  const glovesImplicits = glovesMods.filter(m => m.sourceType === 'implicit')
  assert.equal(glovesImplicits.length, 2)
  assert.ok(glovesImplicits.every(m => m.isEldritch === true), '带红/蓝王头部的手套隐式应识别为古灵隐式')
  assert.ok(glovesImplicits.every(m => m.recommendedRetain === false), '古灵隐式不应默认锁定')
  assert.deepEqual(extractEldritchImplicitsFromSlot(glovesSlot), [
    '+5% chance to Suppress Spell Damage',
    'Minions deal 17% increased Damage'
  ])

  // 2. Boots & Helmet with NO {exarch} tag AND NO header, matched via Eldritch implicit pool
  const bootsMods = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Boots',
    equipped: true,
    itemType: 'Boots',
    raw: [
      'Rarity: RARE',
      'Wind Treads',
      'Sorcerer Boots',
      'Item Level: 85',
      'Implicits: 1',
      '5% increased Movement Speed',
      '30% increased Movement Speed',
      '+80 to maximum Life'
    ].join('\n')
  }, 'Boots', cnCatalog)
  const bootsImplicit = bootsMods.find(m => m.sourceType === 'implicit')
  assert.equal(bootsImplicit.isEldritch, true, '鞋子 5% 移速隐式应识别为古灵隐式')
  assert.equal(bootsImplicit.recommendedRetain, false)
  const bootsExplicitMs = bootsMods.find(m => m.sourceType === 'explicit' && m.statId === 'pseudo.pseudo_increased_movement_speed')
  assert.equal(bootsExplicitMs.recommendedRetain, true, '鞋子显式 30% 移速仍应推荐保留')

  const helmMods = extractRetainableModsForSlot(intlCatalog, {
    slotName: 'Helmet',
    equipped: true,
    itemType: 'Helmet',
    raw: [
      'Rarity: RARE',
      'Mind Visage',
      'Hubris Circlet',
      'Item Level: 85',
      'Implicits: 1',
      '8% increased Mana Reservation Efficiency of Skills',
      '+90 to maximum Life'
    ].join('\n')
  }, 'Helmet', cnCatalog)
  const helmImplicit = helmMods.find(m => m.sourceType === 'implicit')
  assert.equal(helmImplicit.isEldritch, true, '头盔 8% 保留效能隐式应识别为古灵隐式')
  assert.equal(helmImplicit.recommendedRetain, false)

  // 3. Native fixed base implicits (Bone Helmet, Two-Toned Boots, Gripped Gloves, Fingerless Silk Gloves) must NOT be flagged as Eldritch
  const boneHelmParsed = parseSlotRawMods({
    slotName: 'Helmet',
    itemType: 'Helmet',
    raw: 'Rarity: RARE\nSkull Crown\nBone Helmet\nItem Level: 85\nImplicits: 1\nMinions deal 20% increased Damage\n+90 to maximum Life'
  })
  assert.equal(boneHelmParsed[0].sourceType, 'implicit')
  assert.equal(boneHelmParsed[0].isEldritch, false, 'Bone Helmet 原生召唤伤隐式绝不可误判为古灵')

  const twoTonedParsed = parseSlotRawMods({
    slotName: 'Boots',
    itemType: 'Boots',
    raw: 'Rarity: RARE\nRune Greaves\nTwo-Toned Boots\nItem Level: 85\nImplicits: 1\n+12% to Fire and Cold Resistances\n30% increased Movement Speed'
  })
  assert.equal(twoTonedParsed[0].isEldritch, false, 'Two-Toned Boots 原生双抗隐式绝不可误判为古灵')

  const grippedParsed = parseSlotRawMods({
    slotName: 'Gloves',
    itemType: 'Gloves',
    raw: 'Rarity: RARE\nEagle Grip\nGripped Gloves\nItem Level: 85\nImplicits: 1\n18% increased Projectile Attack Damage\n+75 to maximum Life'
  })
  assert.equal(grippedParsed[0].isEldritch, false, 'Gripped Gloves 原生投射物攻击伤隐式不可误判为古灵')
})

test('craftSimulator enforces strict PoE rules: corrupted/mirrored, special influences, fractured res, Harvest swap, bench & Eldritch', () => {
  // 1. Corrupted / Mirrored / Unique items cannot be modified at all
  const corruptedRaw = 'Rarity: RARE\nVaal Grip\nWarlock Gloves\nImplicits: 0\n+42% to Fire Resistance\nCorrupted'
  const corruptedInfo = inspectCraftability({ corrupted: true, frameType: 2 }, { text: corruptedRaw }, 'Gloves')
  assert.equal(corruptedInfo.canModify, false)
  assert.equal(corruptedInfo.canEldritch, false)
  assert.equal(corruptedInfo.canHarvestSwap, false)
  assert.equal(corruptedInfo.canBenchCraft, false)
  const corruptedVariants = generateCraftedVariants({
    officialItem: { corrupted: true, frameType: 2 },
    translated: { text: corruptedRaw },
    slotName: 'Gloves',
    slotGap: { fireResGap: 0, coldResGap: 40, lightningResGap: 0, totalEleResGap: 40 }
  })
  assert.equal(corruptedVariants.length, 1)
  assert.equal(corruptedVariants[0].variantId, 'base')

  const mirroredInfo = inspectCraftability({ mirrored: true, frameType: 2 }, { text: 'Rarity: RARE\nMirror Ring\nAmethyst Ring\nImplicits: 0\n+40% to Fire Resistance\nMirrored' }, 'Ring 1')
  assert.equal(mirroredInfo.canModify, false)

  // 2. Shaper / Elder / Conqueror / Synthesised armour forbids Eldritch implicits, while allowing Harvest/Bench
  const shaperGloves = inspectCraftability(
    { frameType: 2, influences: { shaper: true } },
    { text: 'Rarity: RARE\nShaper Grip\nWarlock Gloves\nImplicits: 0\n+40% to Fire Resistance\nShaper Item' },
    'Gloves'
  )
  assert.equal(shaperGloves.canModify, true)
  assert.equal(shaperGloves.canEldritch, false, '塑界势力防具禁止附加古灵隐式')
  assert.equal(shaperGloves.canHarvestSwap, true)

  const synthGloves = inspectCraftability(
    { frameType: 2, synthesised: true },
    { text: 'Rarity: RARE\nSynth Grip\nWarlock Gloves\nImplicits: 1\n+12 to maximum Energy Shield\n+40% to Fire Resistance\nSynthesised Item' },
    'Gloves'
  )
  assert.equal(synthGloves.canModify, true)
  assert.equal(synthGloves.canEldritch, false, '追忆基底禁止附加古灵隐式')

  const conquerorHelm = inspectCraftability(
    { frameType: 2, influences: { redeemer: true } },
    { text: 'Rarity: RARE\nRedeemer Crown\nHubris Circlet\nImplicits: 0\n+35% to Cold Resistance\nRedeemer Item' },
    'Helmet'
  )
  assert.equal(conquerorHelm.canEldritch, false, '征服者势力防具禁止古灵隐式')

  // 3. Fractured single resistance CANNOT be Harvest-swapped
  const fracturedResRaw = [
    'Rarity: RARE',
    'Locked Grip',
    'Warlock Gloves',
    'Implicits: 0',
    '{fractured}+46% to Fire Resistance',
    '+80 to maximum Life'
  ].join('\n')
  const fracturedSwap = planHarvestResSwaps(fracturedResRaw, null, { fireResGap: 0, coldResGap: 40, lightningResGap: 0 })
  assert.equal(fracturedSwap.changed, false, '分裂抗性禁止庄园换抗')

  // 4. Non-fractured explicit single res computes minimum-step Harvest swap (1 step -> 0 deficit)
  const swappableRaw = [
    'Rarity: RARE',
    'Clean Grip',
    'Warlock Gloves',
    'Implicits: 0',
    '+85 to maximum Life',
    '+44% to Fire Resistance',
    '+36% to Cold Resistance'
  ].join('\n')
  const oneStep = planHarvestResSwaps(swappableRaw, null, { fireResGap: 0, coldResGap: 35, lightningResGap: 42 })
  assert.equal(oneStep.changed, true)
  assert.equal(oneStep.steps.length, 1, '1 步换抗即可补平闪电缺口')
  assert.equal(oneStep.steps[0].from, 'fire')
  assert.equal(oneStep.steps[0].to, 'lightning')
  assert.equal(oneStep.afterDeficit, 0)
  assert.match(oneStep.rawText, /\+44% to Lightning Resistance/)
  assert.doesNotMatch(oneStep.rawText, /\+44% to Fire Resistance/)

  // 5. Open prefix/suffix + replacing existing bench craft + Eldritch inheritance in generateCraftedVariants
  const candidateOfficial = {
    frameType: 2,
    extended: {
      mods: {
        explicit: [
          { tier: 'P1' },
          { tier: 'P2' },
          { tier: 'S1' },
          { tier: 'S2' }
        ],
        crafted: [{ tier: 'P0' }]
      }
    },
    craftedMods: ['+35 to maximum Mana']
  }
  const candidateRaw = [
    'Rarity: RARE',
    'Viper Mitts',
    'Warlock Gloves',
    'Item Level: 85',
    'Implicits: 0',
    '+90 to maximum Energy Shield',
    '45% increased Energy Shield',
    '+44% to Fire Resistance',
    '+14% chance to Suppress Spell Damage',
    '{crafted}+35 to maximum Mana'
  ].join('\n')
  const craftInfo = inspectCraftability(candidateOfficial, { text: candidateRaw }, 'Gloves')
  assert.equal(craftInfo.openPrefixes, 1, '已有前缀工艺可重铸，空前缀为 1')
  assert.equal(craftInfo.openSuffixes, 1)
  assert.equal(craftInfo.hasExistingCraft, true)

  const variants = generateCraftedVariants({
    officialItem: candidateOfficial,
    translated: { text: candidateRaw, mods: { crafted: ['+35 to maximum Mana'] } },
    slotName: 'Gloves',
    slotInfo: {
      slotName: 'Gloves',
      eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
    },
    slotGap: {
      fireResGap: 0,
      coldResGap: 30,
      lightningResGap: 42,
      totalEleResGap: 72,
      eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
    },
    statWeights: [{ id: 'pseudo.pseudo_total_life', label: '生命', gainScore: 5.5, weight: 0.2 }],
    objective: 'balanced'
  })
  assert.ok(variants.length >= 2 && variants.length <= 4)
  const gapVariant = variants.find(v => v.variantId === 'crafted_gap')
  assert.ok(gapVariant, '应产出古灵继承 + 庄园换抗 + 工艺台补缺口变体')
  assert.ok(gapVariant.craftingSteps.some(s => s.type === 'eldritch'))
  assert.ok(gapVariant.craftingSteps.some(s => s.type === 'harvest' && s.to === 'lightning'))
  assert.ok(gapVariant.craftingSteps.some(s => s.type === 'bench' && s.replacedExisting === true))
  assert.match(gapVariant.rawText, /\{exarch\}\+5% chance to Suppress Spell Damage/)
  assert.match(gapVariant.rawText, /\{crafted\}\+35% to Cold Resistance/)
  assert.doesNotMatch(gapVariant.rawText, /\+35 to maximum Mana/, '旧工艺台词缀应被替换移除')

  // 6. analyzeReferenceRepairability provides actionable tips
  const tips = analyzeReferenceRepairability({
    rawText: swappableRaw,
    slotName: 'Gloves',
    violations: [{ code: 'RES_UNCAP' }, { code: 'SUPPRESSION_UNCAP' }],
    slotInfo: { slotName: 'Gloves', eldritchImplicits: ['+5% chance to Suppress Spell Damage'] }
  })
  assert.ok(tips.some(t => /庄园换抗/.test(t)))
  assert.ok(tips.some(t => /古灵隐式/.test(t)))
})

test('tradeAdvisor adaptive multi-route recall, rate-limit header awareness, craft-win selection, unique channel, and strict max-upgrade sort', async () => {
  // 1. Rate-limit header parser & dynamic recommended delay
  const headers = new Headers({
    'x-rate-limit-rules': 'Account,Ip',
    'x-rate-limit-account': '5:10:60,15:60:120',
    'x-rate-limit-account-state': '5:10:0,6:60:0'
  })
  const parsedRl = parseRateLimitHeaders(headers, 1000)
  assert.ok(parsedRl)
  assert.equal(parsedRl.buckets.length, 2)
  assert.equal(parsedRl.buckets[0].remaining, 0)
  const rlClient = new PoeCnTradeClient({ session: { fetch: async () => ({}) }, now: () => 1500 })
  rlClient.recordRateLimitHeaders('search', headers, 1000)
  assert.ok(rlClient.getRecommendedDelayMs('search') >= 2500, '窗口耗尽时应自动拉长推荐延迟防 429')

  // 2. Adaptive query builder: merges slotGap elemental res into single pseudo_total_elemental_resistance & splits Path B
  const slotWeightEntry = {
    slotName: 'Gloves',
    itemType: 'Gloves',
    slotGap: {
      fireResGap: 42,
      coldResGap: 36,
      lightningResGap: 10,
      totalEleResGap: 88,
      intGap: 40,
      suppressionGap: 12,
      eldritchImplicits: ['+5% chance to Suppress Spell Damage']
    },
    statWeights: [
      { id: 'explicit.stat_1589917703', label: '召唤伤', weight: 0.45, gainScore: 6.2 },
      { id: 'pseudo.pseudo_total_life', label: '生命', weight: 0.25, gainScore: 4.0 },
      { id: 'pseudo.pseudo_total_elemental_resistance', label: '总抗', weight: 0.05, gainScore: 0.5 }
    ],
    currentMods: []
  }
  const routes = buildAdaptiveTradeQueries({
    slotWeightEntry,
    preferences: { budgetDivine: 50, objective: 'balanced' },
    retainedMods: []
  })
  assert.equal(routes.length, 2, '预算 >= 3D 应构造路径 A + 路径 B')
  assert.equal(routes[0].payload.query.status.option, 'securable', '路径 A 默认一口价直购 securable')
  assert.equal(routes[1].payload.query.status.option, 'securable', '路径 B 默认一口价直购 securable')
  const pathAAnd = routes[0].payload.query.stats.find(g => g.type === 'and')
  assert.ok(pathAAnd, '路径 A 应包含缺口弹性约束 AND 组')
  assert.deepEqual(
    pathAAnd.filters.find(f => f.id === 'pseudo.pseudo_total_elemental_resistance'),
    { id: 'pseudo.pseudo_total_elemental_resistance', value: { min: 58 } }, // 88 - 30 allowance
    '三元素抗性缺口应合并为单条总元素抗性下限（扣除 30% 工艺台余量）'
  )
  assert.deepEqual(
    pathAAnd.filters.find(f => f.id === 'pseudo.pseudo_total_intelligence'),
    { id: 'pseudo.pseudo_total_intelligence', value: { min: 15 } } // 40 - 25 allowance
  )
  assert.deepEqual(
    pathAAnd.filters.find(f => f.id === 'explicit.stat_3680664274'),
    { id: 'explicit.stat_3680664274', value: { min: 7 } }, // 12 - 5 eldritch implicit
    '法压缺口应扣除可继承古灵隐式'
  )
  assert.equal(routes[1].key, 'high_tier')
  assert.equal(routes[1].payload.query.filters.trade_filters.filters.price.min, 10)
  assert.equal(routes[1].payload.query.filters.trade_filters.filters.price.max, 50)
  const pathBWeightIds = routes[1].payload.query.stats[0].filters.map(f => f.id)
  assert.ok(!pathBWeightIds.includes('pseudo.pseudo_total_elemental_resistance'), '路径 B 应排除纯元素抗性权重聚焦核心收益')

  // 3. Strict max-upgrade sort: 50D +12% MUST beat 0.1D +0.5% (valuePerDivine does NOT sort)
  const cheapTiny = attachValueMetrics({ id: 'cheap', score: 0.5, effectiveScore: 0.5, completeTranslation: true }, 0.1) // 5.0 /D
  const expensiveBis = attachValueMetrics({ id: 'bis', score: 12.0, effectiveScore: 12.0, completeTranslation: true }, 50) // 0.24 /D
  const tieCheaper = attachValueMetrics({ id: 'tie_cheap', score: 11.95, effectiveScore: 11.95, completeTranslation: true }, 20)
  const sorted = [cheapTiny, expensiveBis, tieCheaper].sort(sortByMaxUpgrade)
  assert.equal(sorted[0].id, 'tie_cheap', '提升差值 <= 0.1 时更便宜者优先')
  assert.equal(sorted[1].id, 'bis', '50D +12% 必须稳压 0.1D +0.5%（性价比仅展示不排序）')
  assert.equal(sorted[2].id, 'cheap')
  assert.equal(cheapTiny.valuePerDivine, 5)
  assert.equal(expensiveBis.valuePerDivine, 0.24)

  // 4. End-to-end scanSlot: Path A + Path B + Unique channel all fail constraints -> triggers Path C fallback;
  //    craftSimulator rescues 50D item; strict max-upgrade sort beats 15C tiny upgrade; overview syncs automatically
  const searchPayloads = []
  const tradeClientStub = {
    origin: 'https://www.pathofexile.com',
    getRecommendedDelayMs: () => 0,
    async search(league, query) {
      searchPayloads.push(query)
      const rarity = query?.query?.filters?.type_filters?.filters?.rarity?.option
      const priceMin = query?.query?.filters?.trade_filters?.filters?.price?.min
      if (rarity === 'unique') {
        return { id: 'qU', total: 1, result: ['uniq1'] }
      }
      if (priceMin != null) {
        return { id: 'qB', total: 1, result: ['failB'] }
      }
      const eleFilter = query?.query?.stats?.find(g => g.type === 'and')?.filters?.find(f => f.id === 'pseudo.pseudo_total_elemental_resistance')
      if (eleFilter && eleFilter.value?.min >= 50) {
        return { id: 'qA', total: 1, result: ['failA'] } // Path A (strict minTotalEle = 58)
      }
      return { id: 'qFallback', total: 2, result: ['cheap1', 'bis1'] } // Path C relaxed fallback!
    },
    async fetch(queryId) {
      if (queryId === 'qA') {
        return {
          result: [{
            id: 'failA',
            listing: { price: { amount: 2, currency: 'divine' }, account: { name: 'a' }, whisper: '@a' },
            item: { frameType: 2, name: 'Weak Gloves', baseType: 'Warlock Gloves', typeLine: 'Warlock Gloves', ilvl: 84, corrupted: true, explicitMods: ['+60 to maximum Life'] }
          }]
        }
      }
      if (queryId === 'qB') {
        return {
          result: [{
            id: 'failB',
            listing: { price: { amount: 15, currency: 'divine' }, account: { name: 'b2' }, whisper: '@b2' },
            item: { frameType: 2, name: 'Uncapped High Gloves', baseType: 'Warlock Gloves', typeLine: 'Warlock Gloves', ilvl: 85, corrupted: true, explicitMods: ['+90 to maximum Life'] }
          }]
        }
      }
      if (queryId === 'qU') {
        return {
          result: [{
            id: 'uniq1',
            listing: { price: { amount: 5, currency: 'divine' }, account: { name: 'u' }, whisper: '@u' },
            item: { frameType: 3, name: 'Triad Grip', baseType: 'Mesh Gloves', typeLine: 'Mesh Gloves', ilvl: 84, explicitMods: ['+30% to Fire Resistance'] }
          }]
        }
      }
      return {
        result: [
          {
            id: 'cheap1',
            listing: { price: { amount: 15, currency: 'chaos' }, account: { name: 'c' }, whisper: '@c' },
            item: { frameType: 2, name: 'Cheap Gloves', baseType: 'Warlock Gloves', typeLine: 'Warlock Gloves', ilvl: 84, explicitMods: ['+80 to maximum Life'] }
          },
          {
            id: 'bis1',
            listing: { price: { amount: 50, currency: 'divine' }, account: { name: 'b' }, whisper: '@b' },
            item: { frameType: 2, name: 'Mirror Tier Gloves', baseType: 'Warlock Gloves', typeLine: 'Warlock Gloves', ilvl: 86, explicitMods: ['+95 to maximum Life', '+45% to Fire Resistance'] }
          }
        ]
      }
    }
  }

  const baseMetrics = {
    primaryDps: 1_000_000, ehp: 60_000,
    fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30,
    fireResMax: 75, coldResMax: 75, lightningResMax: 75,
    str: 150, reqStr: 111, dex: 150, reqDex: 111, int: 250, reqInt: 155,
    hitChance: 100, spellSuppressionChance: 100, manaUnreserved: 100, manaCost: 20
  }

  const runtimeStub = {
    async call(method, params) {
      if (method === 'screenSlotUniques') {
        return {
          slotName: params.slotName,
          candidates: [{ uniqueName: 'Triad Grip', baseName: 'Mesh Gloves', score: 3.5 }]
        }
      }
      if (method === 'evaluateCandidateItems') {
        return {
          results: params.candidates.map(c => {
            if (c.id === 'failA' || c.id === 'failB' || c.id === 'uniq1') {
              return { id: c.id, ok: true, before: baseMetrics, after: { ...baseMetrics, coldRes: 40 }, delta: { dpsPct: 4, ehpPct: 0 } }
            }
            if (c.id === 'cheap1') {
              return { id: c.id, ok: true, before: baseMetrics, after: baseMetrics, delta: { dpsPct: 0.5, ehpPct: 0.5 } }
            }
            if (c.id.startsWith('bis1::craft::')) {
              return { id: c.id, ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 1_150_000, ehp: 64_500 }, delta: { dpsPct: 15, ehpPct: 7.5 } }
            }
            // Unmodified bis1 misses cold res; crafted variant rescues it!
            return { id: c.id, ok: true, before: baseMetrics, after: { ...baseMetrics, coldRes: 50 }, delta: { dpsPct: 15, ehpPct: 0 } }
          })
        }
      }
      throw new Error(`Unexpected method ${method}`)
    },
    dispose() {}
  }

  const service = new PobAdvisorService({
    pobExport: null,
    pobLauncher: null,
    tradeClient: tradeClientStub,
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
    auth: null,
    userData: '',
    server: { id: 'international', label: '国际服', language: 'en' },
    runtime: runtimeStub
  })
  service.session = {
    id: 's-adaptive',
    league: 'Covens',
    effectiveXml: '<PathOfBuilding/>',
    // 50D listing + ~4C bench craft totals ~50.03D; budgetDivine=51 includes crafting headroom under strict total-cost budget guard
    preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 51, unlockedUniqueSlots: [] },
    smartConfig: { configOverrides: {}, activateUtilityFlasks: true, assumptions: [] },
    snapshot: { summary: { mainSocketGroup: 1 }, slots: [{ slotName: 'Gloves', equipped: true, isUnique: false }] },
    diagnostics: { findings: [] },
    localOptimizations: {
      gems: [{ id: 'gem-1', category: 'gem', score: 3.0, effectiveScore: 3.0, passed: true, delta: { dpsPct: 5, ehpPct: 0 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1 } }],
      anoints: { items: [] },
      passives: { items: [] },
      slotWeights: [slotWeightEntry]
    },
    tradeResultsBySlot: {}
  }

  const scanRes = await service.scanTradeSlot({ slotName: 'Gloves' })
  assert.equal(scanRes.diagnostics.fallbackTriggered, true, '首批 0 通过应自动触发兜底查询')
  assert.equal(scanRes.diagnostics.uniqueScreenedCount, 1)
  assert.equal(scanRes.recommended.length, 2)
  assert.equal(scanRes.recommended[0].listingId, 'bis1', '50D +12% 改造胜出装必须排在 15C +0.5% 之前')
  assert.equal(scanRes.recommended[0].hasCraftedUpgrade, true)
  assert.ok(scanRes.recommended[0].craftingSteps.length > 0)
  assert.equal(scanRes.recommended[1].listingId, 'cheap1')

  // Verify buildPublicSessionPayload merges scanned trade Top 2 into overview sorted by real score
  const publicPayload = service.buildPublicSessionPayload()
  assert.equal(publicPayload.overview[0].id, 'trade:Gloves:bis1', '综合推荐总榜应实时汇入市集最优装并按真实提升排序')
  assert.equal(publicPayload.overview[1].id, 'gem-1')
  assert.equal(publicPayload.overview[2].id, 'trade:Gloves:cheap1')
  service.dispose()
})

test('shared optimizationGroupKey, runLocalOptimizers objective passthrough, and runReferenceDiff single-batch evaluation', async () => {
  // 1. optimizationGroupKey covers setMastery, multi-step branchSwap, equipFlask, equipJewel, replaceSupports
  assert.equal(optimizationGroupKey({ patch: { type: 'setMastery', nodeId: 12345, effectId: 99 } }), 'mastery:12345')
  assert.equal(optimizationGroupKey({ patch: { type: 'modifyNodes', removeNodeIds: [1, 2], addNodeIds: [10, 20], targetNodeId: 20 } }), 'passive:add:20')
  assert.equal(optimizationGroupKey({ patch: { type: 'equipFlask', slotName: 'Flask 3' } }), 'slot:Flask 3')
  assert.equal(optimizationGroupKey({ patch: { type: 'equipJewel', slotName: 'Jewel 26725', nodeId: 26725 } }), 'jewel:26725')
  assert.equal(optimizationGroupKey({ patch: { type: 'replaceSupports', groupIndex: 1, supports: [] } }), 'gem:supports:1')

  // EffectiveScore ordering in groupRecommendations puts penalty-free upgrade ahead of synergy-penalized card with same raw score
  const grouped = groupRecommendations([
    { id: 'p-penalized', category: 'passive', score: 8.0, effectiveScore: 5.0, passed: true, patch: { type: 'modifyNodes', addNodeIds: [99], targetNodeId: 99 } },
    { id: 'p-clean', category: 'passive', score: 6.5, effectiveScore: 6.5, passed: true, patch: { type: 'modifyNodes', addNodeIds: [99], targetNodeId: 99 } }
  ])
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].primary.id, 'p-clean')
  assert.equal(grouped[0].alternatives[0].id, 'p-penalized')

  // 2. runLocalOptimizers forwards objective & adapts non-main gems, masterySwaps, multiNext, branchSwap
  const calledMethods = []
  const baseMetrics = {
    primaryDps: 2_000_000, ehp: 80_000,
    str: 150, reqStr: 111, dex: 150, reqDex: 111, int: 250, reqInt: 155,
    fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30,
    fireResMax: 75, coldResMax: 75, lightningResMax: 75,
    hitChance: 100, spellSuppressionChance: 100, manaUnreserved: 100, manaCost: 20,
    allocatedKeystones: ['Divine Shield']
  }
  const optRuntime = {
    async call(method, params) {
      calledMethods.push({ method, params })
      if (method === 'optimizeGems') {
        return {
          upgrades: [{
            kind: 'level21', groupIndex: 2, gemIndex: 1, groupLabel: 'Determination', isMainGroup: false,
            fromGem: 'Determination', toGem: 'Determination', fromLevel: 20, fromQuality: 0, toLevel: 21, toQuality: 20,
            before: baseMetrics, after: { ...baseMetrics, ehp: 84_000 }, delta: { dpsPct: 0, ehpPct: 5 },
            patch: { type: 'upgradeGem', groupIndex: 2, gemIndex: 1, level: 21, quality: 20 }
          }],
          replacements: []
        }
      }
      if (method === 'optimizeAnoints') {
        return {
          currentAnoint: 'Tranquility',
          candidates: [{
            nodeId: 100, nodeName: 'Charisma', recipe: ['OpalescentOil', 'GoldenOil', 'GoldenOil'], oilCostTier: 'high',
            stats: ['16% increased Mana Reservation Efficiency of Skills'],
            before: baseMetrics, after: { ...baseMetrics, ehp: 88_000 }, delta: { dpsPct: 2, ehpPct: 10 },
            patch: { type: 'setAnoint', nodeName: 'Charisma' }
          }]
        }
      }
      if (method === 'analyzePassiveNodes') {
        return {
          masterySwaps: [{
            nodeId: 500, nodeName: 'Life Mastery', oldEffectId: 1, effectId: 2,
            oldStats: ['+30 to maximum Life'], newStats: ['15% increased maximum Life if there are no Life Modifiers on Equipped Body Armour'],
            before: baseMetrics, after: { ...baseMetrics, ehp: 86_000 }, delta: { dpsPct: 0, ehpPct: 7.5 },
            patch: { type: 'setMastery', nodeId: 500, effectId: 2, oldEffectId: 1 }
          }],
          swaps: [{
            removeNode: 'Divine Shield', removeNodes: ['Divine Shield', 'Armour'], addNode: 'Discipline and Training',
            pointsFreed: 2, pointCost: 2, isTradeoff: true, tradeoffKeystone: 'Divine Shield',
            before: baseMetrics, after: { ...baseMetrics, ehp: 90_000, allocatedKeystones: [] }, delta: { dpsPct: 1, ehpPct: 12 },
            patch: { type: 'modifyNodes', removeNodeIds: [11, 12], addNodeIds: [21, 22] }
          }],
          bestNextNodes: [{
            nodeId: 300, nodeName: 'Constitution', nodeType: 'Notable', pathNodeIds: [298, 299, 300], pointCost: 3, gainPerPoint: 2.5,
            stats: ['14% increased maximum Life'],
            before: baseMetrics, after: { ...baseMetrics, ehp: 88_000 }, delta: { dpsPct: 0, ehpPct: 10 },
            patch: { type: 'modifyNodes', addNodeIds: [298, 299, 300] }
          }],
          weakNodes: []
        }
      }
      if (method === 'computeSlotStatWeights') {
        return {
          slots: [{
            slotName: 'Helmet', equipped: true, isUnique: true, hasUniqueMechanic: true, uniqueMechanicReason: '核心机制',
            baseName: 'Bone Helmet', itemName: 'The Baron', itemType: 'Helmet',
            slotGap: { fireResGap: 0, coldResGap: 0, lightningResGap: 0, totalEleResGap: 0 },
            statWeights: []
          }]
        }
      }
      throw new Error(`Unexpected method ${method}`)
    }
  }
  const optRes = await runLocalOptimizers(
    optRuntime,
    { summary: { mainSocketGroup: 1 }, slots: [] },
    { objective: 'ehp' }
  )
  assert.ok(calledMethods.every(c => c.params.objective === 'ehp'), '全部 4 个本地优化 RPC 都应透传 objective')
  assert.equal(optRes.gems[0].isMainGroup, false)
  assert.equal(optRes.anoints.items[0].oilCostTier, 'high')
  assert.ok(optRes.passives.items.some(p => p.subType === 'mastery' && p.patch.type === 'setMastery'))
  assert.ok(optRes.passives.items.some(p => p.subType === 'multiNext' && p.pointCost === 3))
  const tradeoffSwap = optRes.passives.items.find(p => p.subType === 'branchSwap')
  assert.ok(tradeoffSwap)
  assert.equal(tradeoffSwap.isTradeoff, true)
  assert.equal(tradeoffSwap.passed, true)
  assert.equal(tradeoffSwap.mechanicPenalty, SYNERGY_MECHANIC_PENALTY)
  assert.ok(tradeoffSwap.warnings.some(w => /神威之盾/.test(w)))

  // 3. runReferenceDiff uses single evaluateReferenceDiffBatch call & boss-only config alignment
  const refCalls = []
  const refRuntime = {
    async call(method, params) {
      refCalls.push({ method, params })
      if (method === 'loadBuildXml') {
        return {
          summary: { level: 98, className: 'Witch', ascendClassName: 'Necromancer', mainSocketGroup: 1, mainSkillName: 'Raise Spectre' },
          metrics: { primaryDps: 4_000_000, ehp: 100_000 },
          slots: [{ slotName: 'Gloves', equipped: true, name: 'Ref Gloves', baseName: 'Warlock Gloves', raw: 'Rarity: RARE\nRef Gloves\nWarlock Gloves\nImplicits: 0\n+42% to Fire Resistance\nMinions deal 25% increased Damage' }],
          flasks: [{ slotName: 'Flask 1', name: 'Quicksilver Flask', baseName: 'Quicksilver Flask', isUnique: false, mods: ['14% increased Movement Speed during Effect'], raw: 'Rarity: MAGIC\nQuicksilver Flask\nImplicits: 0\n14% increased Movement Speed during Effect' }],
          jewels: [
            { slotName: 'Jewel 100', nodeId: 100, name: 'Large Cluster Jewel', baseName: 'Large Cluster Jewel', isCluster: true, mods: ['Added Small Passive Skills grant: Minions deal 10% increased Damage'], raw: 'Rarity: RARE\nLarge Cluster Jewel\nImplicits: 0' },
            { slotName: 'Jewel 200', nodeId: 200, name: 'Ghastly Eye Jewel', baseName: 'Ghastly Eye Jewel', isCluster: false, mods: ['+35 to maximum Life'], raw: 'Rarity: RARE\nGhastly Eye Jewel\nImplicits: 0\n+35 to maximum Life' }
          ],
          skills: [{
            index: 1, isMain: true, enabled: true, gems: [
              { gemIndex: 1, name: 'Raise Spectre', level: 21, quality: 20, enabled: true, isSupport: false },
              { gemIndex: 2, name: 'Minion Damage Support', level: 20, quality: 20, enabled: true, isSupport: true },
              { gemIndex: 3, name: 'Predator Support', level: 20, quality: 20, enabled: true, isSupport: true }
            ]
          }],
          allocatedPassives: [
            { id: 9001, name: 'Eldritch Battery', type: 'Keystone', stats: ['Spend Energy Shield before Mana for Skill Costs'] },
            { id: 9002, name: 'Death Attunement', type: 'Notable', stats: ['+1 to maximum number of Spectres'] }
          ]
        }
      }
      if (method === 'evaluateReferenceDiffBatch') {
        return {
          before: baseMetrics,
          slotResults: [
            { id: 'ref-slot-Gloves', slotName: 'Gloves', ok: true, before: baseMetrics, after: { ...baseMetrics, coldRes: 55 }, delta: { dpsPct: 12, ehpPct: 2 } },
            { id: 'ref-flask-Flask 1', slotName: 'Flask 1', ok: true, before: baseMetrics, after: { ...baseMetrics, ehp: 85_000 }, delta: { dpsPct: 2, ehpPct: 6 } }
          ],
          jewelResults: [
            { id: 'ref-jewel-1', slotName: 'Jewel 200', ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 2_120_000 }, delta: { dpsPct: 6, ehpPct: 2 } }
          ],
          mainSupportSwapResult: {
            ok: true, groupIndex: 1,
            before: baseMetrics, after: { ...baseMetrics, primaryDps: 2_300_000 }, delta: { dpsPct: 15, ehpPct: 0 },
            patch: { type: 'replaceSupports', groupIndex: 1, supports: [{ name: 'Minion Damage Support', level: 20, quality: 20 }, { name: 'Predator Support', level: 20, quality: 20 }] }
          },
          anointResult: null,
          gemUpgradeResults: [
            { id: 'ref-gem-1-Raise Spectre', ok: true, before: baseMetrics, after: { ...baseMetrics, primaryDps: 2_200_000 }, delta: { dpsPct: 10, ehpPct: 0 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1, gemName: 'Raise Spectre', level: 21, quality: 20 } }
          ]
        }
      }
      if (method === 'evaluateCandidateItems') {
        return { before: baseMetrics, results: [] }
      }
      if (method === 'evaluateMultiPatchBundles') {
        return { before: baseMetrics, results: [] }
      }
      throw new Error(`Unexpected referenceDiff RPC ${method}`)
    }
  }

  const refRes = await runReferenceDiff(refRuntime, {
    currentXml: '<PathOfBuilding/>',
    referenceXml: '<PathOfBuilding/>',
    configOverrides: { enemyIsBoss: 'Pinnacle', usePowerCharges: true },
    activateUtilityFlasks: true,
    mainSocketGroup: 1,
    currentSnapshot: {
      metrics: baseMetrics,
      slots: [{ slotName: 'Gloves', equipped: true, name: 'Old Gloves', raw: 'Rarity: RARE\nOld Gloves\nWarlock Gloves\nImplicits: 0\n+40% to Cold Resistance' }],
      flasks: [],
      jewels: [],
      skills: [{
        index: 1, isMain: true, enabled: true, gems: [
          { gemIndex: 1, name: 'Raise Spectre', level: 20, quality: 20, enabled: true, isSupport: false },
          { gemIndex: 2, name: 'Minion Damage Support', level: 20, quality: 20, enabled: true, isSupport: true }
        ]
      }],
      allocatedPassives: []
    },
    preferences: { objective: 'balanced' }
  })

  assert.equal(refCalls.filter(c => c.method === 'loadBuildXml').length, 1, '参考抄作业仅加载一次参考 PoB')
  assert.deepEqual(refCalls[0].params.configOverrides, { enemyIsBoss: 'Pinnacle' }, '加载参考 PoB 仅同步 Boss 场景假设，不污染其他战斗配置')
  assert.equal(refCalls[1].method, 'evaluateReferenceDiffBatch')
  assert.equal(refCalls[2]?.method, 'evaluateCandidateItems', '单换崩抗性的参考稀有装自动触发零重载工艺自救批量实算')
  assert.equal(refCalls[2]?.params?.useCurrentBuild, true)
  const refSlotCard = refRes.items.find(i => i.subType === 'slot')
  assert.ok(refSlotCard.repairabilityTips.some(t => /庄园换抗/.test(t)), '单件参考借装违约应附带可修复性提示')
  assert.ok(refRes.items.some(i => i.subType === 'flask' && i.patch.type === 'equipFlask'))
  assert.ok(refRes.items.some(i => i.subType === 'jewel' && i.isCluster === true))
  assert.ok(refRes.items.some(i => i.subType === 'jewel' && i.patch?.type === 'equipJewel'))
  assert.ok(refRes.items.some(i => i.subType === 'supportSet' && i.patch?.type === 'replaceSupports'))
  assert.ok(refRes.items.some(i => i.subType === 'passiveDiff' && i.passiveDiffKind === 'keystone'))
  assert.ok(refRes.passiveDiffs.length === 2)
})

test('trade defaults to instant buyout (securable) and travelToHideout supports direct POST, token refresh retry, and clear errors', async () => {
  // 1. Default preferences and all query builders default to instant / securable
  assert.equal(createDefaultAdvisorPreferences().tradeOnlineStatus, 'instant')

  const slotEntry = {
    slotName: 'Ring 1',
    itemType: 'Ring',
    statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.25 }]
  }
  assert.equal(buildWeightedTradeQuery({ slotWeightEntry: slotEntry }).query.status.option, 'securable')
  const adaptive = buildAdaptiveTradeQueries({ slotWeightEntry: slotEntry, preferences: { budgetDivine: 20 } })
  assert.ok(adaptive.every(r => r.payload.query.status.option === 'securable'))
  assert.equal(buildRelaxedFallbackQuery({ slotWeightEntry: slotEntry }).payload.query.status.option, 'securable')
  assert.equal(buildUniqueTradeQuery({ uniqueName: 'Mageblood', baseName: 'Heavy Belt' }).query.status.option, 'securable')

  // 2. Legacy persisted session with 'online' is auto-migrated to 'instant' on restore
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-securable-'))
  try {
    const legacySession = {
      schemaVersion: 2,
      savedAt: '2026-12-01T10:00:00.000Z',
      session: {
        id: 'legacy_s1',
        effectiveXml: '<PathOfBuilding/>',
        preferences: { objective: 'balanced', scenario: 'pinnacle', budgetDivine: 10, tradeOnlineStatus: 'online' },
        smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
        snapshot: { summary: { level: 95 }, metrics: {}, slots: [] },
        diagnostics: { findings: [] },
        localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] },
        tradeResultsBySlot: {}
      },
      characterProfiles: {}
    }
    fs.writeFileSync(path.join(tmpDir, 'pob-advisor-session.international.json'), JSON.stringify(legacySession))
    const svcRestore = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: null,
      priceCheckService: null,
      auth: null,
      userData: tmpDir,
      server: { id: 'international', label: '国际服', language: 'en' }
    })
    await svcRestore.restorePersistedSessionIfNeeded()
    assert.equal(svcRestore.session.preferences.tradeOnlineStatus, 'instant', '旧缓存 online 默认值应自动迁移为 instant（一口价直购）')
    svcRestore.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 3. PoeCnTradeClient.travelToHideout posts { token } to /api/trade/whisper with auth/headers
  const fetchCalls = []
  const client = new PoeCnTradeClient({
    server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
    session: {
      async fetch(url, init) {
        fetchCalls.push({ url, init })
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          async text() { return JSON.stringify({ success: true }) }
        }
      }
    }
  })
  const directClientRes = await client.travelToHideout('tok_direct_123')
  assert.deepEqual(directClientRes, { success: true })
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, 'https://www.pathofexile.com/api/trade/whisper')
  assert.equal(fetchCalls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { token: 'tok_direct_123' })
  await assert.rejects(() => client.travelToHideout('   '), /前往藏身处令牌/)

  // 4. TradeAdvisor.travelToHideout: direct token, missing token refresh, expired 400 retry, sold/missing error, and 429 mapping
  const whisperCalls = []
  const refreshCalls = []
  let failExpiredOnce = true
  let soldMode = false
  let rateLimitMode = false

  const advisor = new TradeAdvisor({
    server: { id: 'international', label: '国际服', language: 'en' },
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
    auth: null,
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      async travelToHideout(token) {
        whisperCalls.push(token)
        if (rateLimitMode) {
          const err = new Error('请求过于频繁')
          err.code = 'RATE_LIMITED'
          throw err
        }
        if (token === 'tok_expired' && failExpiredOnce) {
          failExpiredOnce = false
          const err = new Error('HTTP 400: Invalid token')
          err.code = 'API_INCOMPATIBLE'
          err.details = { status: 400 }
          throw err
        }
        return { success: true }
      },
      async fetch(queryId, ids) {
        refreshCalls.push({ queryId, ids })
        if (soldMode) {
          return { result: [] }
        }
        return {
          result: [{
            id: ids[0],
            listing: { hideout_token: `tok_fresh_${ids[0]}` }
          }]
        }
      }
    }
  })

  // 4a. Direct valid hideoutToken
  const r1 = await advisor.travelToHideout({ hideoutToken: 'tok_valid', queryId: 'q1', listingId: 'L1' })
  assert.deepEqual(r1, { travelled: true, refreshedToken: false })
  assert.deepEqual(whisperCalls, ['tok_valid'])
  assert.equal(refreshCalls.length, 0)

  // 4b. Missing hideoutToken -> auto fetch(queryId, [listingId]) -> POST with fresh token
  const r2 = await advisor.travelToHideout({ hideoutToken: '', queryId: 'q1', listingId: 'L2' })
  assert.deepEqual(r2, { travelled: true, refreshedToken: true })
  assert.deepEqual(refreshCalls[0], { queryId: 'q1', ids: ['L2'] })
  assert.equal(whisperCalls.at(-1), 'tok_fresh_L2')

  // 4c. Expired hideoutToken (400) -> auto fetch refresh -> retry succeeds
  const r3 = await advisor.travelToHideout({ hideoutToken: 'tok_expired', queryId: 'q1', listingId: 'L3' })
  assert.deepEqual(r3, { travelled: true, refreshedToken: true })
  assert.deepEqual(refreshCalls[1], { queryId: 'q1', ids: ['L3'] })
  assert.equal(whisperCalls.at(-1), 'tok_fresh_L3')

  // 4d. Listing already sold / no hideout_token returned -> clear Chinese error
  soldMode = true
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: '', queryId: 'q1', listingId: 'L4' }),
    err => err instanceof PobAdvisorError && /已售出或暂不支持直接前往藏身处/.test(err.message)
  )

  // 4e. 429 rate-limit maps cleanly to TRADE_RATE_LIMITED
  soldMode = false
  rateLimitMode = true
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok_rl', queryId: 'q1', listingId: 'L5' }),
    err => err instanceof PobAdvisorError && err.code === 'TRADE_RATE_LIMITED'
  )

  // 5. scanSlot populates hideoutToken & queryId on cards and queries with securable status
  const capturedSearch = []
  const scanService = new PobAdvisorService({
    pobExport: null,
    pobLauncher: null,
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search(league, query) {
        capturedSearch.push(query)
        return { id: 'qSecurable99', total: 1, result: ['listSec1'] }
      },
      async fetch() {
        return {
          result: [{
            id: 'listSec1',
            listing: {
              price: { amount: 5, currency: 'divine' },
              account: { name: 'sellerSec' },
              hideout_token: 'htok_abc_999',
              method: 'securable'
            },
            item: {
              frameType: 2,
              name: 'Instant Band',
              baseType: 'Two-Stone Ring',
              typeLine: 'Two-Stone Ring',
              ilvl: 85,
              explicitMods: ['+80 to maximum Life']
            }
          }]
        }
      },
      async travelToHideout(token) {
        return { success: true, token }
      }
    },
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: 150 }) },
    auth: null,
    userData: '',
    server: { id: 'international', label: '国际服', language: 'en' },
    runtime: {
      async call(method) {
        if (method === 'screenSlotUniques') return { slotName: 'Ring 1', candidates: [] }
        return {
          results: [{
            id: 'listSec1',
            ok: true,
            before: { primaryDps: 100000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20, str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100, hitChance: 100, spellSuppressionChance: 0, manaUnreserved: 100, manaCost: 20 },
            after: { primaryDps: 110000, ehp: 53000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 20, str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100, hitChance: 100, spellSuppressionChance: 0, manaUnreserved: 100, manaCost: 20 },
            delta: { dpsPct: 10, ehpPct: 6 }
          }]
        }
      },
      dispose() {}
    }
  })
  scanService.session = {
    id: 's-sec',
    league: 'Covens',
    effectiveXml: '<PathOfBuilding/>',
    preferences: createDefaultAdvisorPreferences(),
    smartConfig: { configOverrides: {}, activateUtilityFlasks: true, assumptions: [] },
    snapshot: { summary: { mainSocketGroup: 1 }, slots: [{ slotName: 'Ring 1', equipped: true, isUnique: false }] },
    diagnostics: { findings: [] },
    localOptimizations: { slotWeights: [slotEntry] },
    tradeResultsBySlot: {}
  }

  const secRes = await scanService.scanTradeSlot({ slotName: 'Ring 1' })
  assert.equal(capturedSearch[0].query.status.option, 'securable')
  assert.equal(secRes.recommended.length, 1)
  assert.equal(secRes.recommended[0].queryId, 'qSecurable99')
  assert.equal(secRes.recommended[0].hideoutToken, 'htok_abc_999')
  assert.equal(secRes.recommended[0].instantBuyout, true)
  const svcTravel = await scanService.travelToHideout({
    hideoutToken: secRes.recommended[0].hideoutToken,
    queryId: secRes.recommended[0].queryId,
    listingId: secRes.recommended[0].listingId
  })
  assert.deepEqual(svcTravel, { travelled: true, refreshedToken: false })
  scanService.dispose()
})

test('level 100 max-level characters never receive level-up passive recommendations while keeping respec/mastery swaps', async () => {
  // 1. Remaining level-up point calculation & level helpers
  assert.equal(getRemainingLevelUpPoints(100), 0)
  assert.equal(getRemainingLevelUpPoints(101), 0)
  assert.equal(getRemainingLevelUpPoints(99), 1)
  assert.equal(getRemainingLevelUpPoints(98), 2)
  assert.equal(getRemainingLevelUpPoints(95), 5)
  assert.equal(getRemainingLevelUpPoints(null), null)
  assert.equal(getRemainingLevelUpPoints(undefined), null)
  assert.equal(getRemainingLevelUpPoints(0), null)
  assert.equal(isMaxLevelCharacter(100), true)
  assert.equal(isMaxLevelCharacter(101), true)
  assert.equal(isMaxLevelCharacter(99), false)
  assert.equal(isMaxLevelCharacter(null), false)

  const baseMetrics = {
    primaryDps: 3_000_000, ehp: 90_000,
    str: 155, reqStr: 155, dex: 155, reqDex: 155, int: 155, reqInt: 155,
    fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 45,
    fireResMax: 75, coldResMax: 75, lightningResMax: 75,
    hitChance: 100, spellSuppressionChance: 100, manaUnreserved: 120, manaCost: 20,
    allocatedKeystones: []
  }

  const makeRuntime = () => ({
    async call(method) {
      if (method === 'optimizeGems') return { upgrades: [], replacements: [] }
      if (method === 'optimizeAnoints') return { currentAnoint: 'Tranquility', candidates: [] }
      if (method === 'computeSlotStatWeights') return { slots: [] }
      if (method === 'analyzePassiveNodes') {
        return {
          masterySwaps: [{
            nodeId: 500, nodeName: 'Life Mastery', oldEffectId: 1, effectId: 2,
            oldStats: ['+30 to maximum Life'], newStats: ['+50 to maximum Life'],
            before: baseMetrics, after: { ...baseMetrics, ehp: 94_500 }, delta: { dpsPct: 0, ehpPct: 5 },
            patch: { type: 'setMastery', nodeId: 500, effectId: 2, oldEffectId: 1 }
          }],
          swaps: [
            {
              removeNode: 'Weak Node', removeNodes: ['Weak Node'], addNode: 'Strong Notable',
              pointsFreed: 1, pointCost: 1,
              before: baseMetrics, after: { ...baseMetrics, primaryDps: 3_180_000 }, delta: { dpsPct: 6, ehpPct: 0 },
              patch: { type: 'modifyNodes', removeNodeIds: [11], addNodeIds: [21] }
            },
            {
              removeNode: 'Two Point Branch', removeNodes: ['Small A', 'Notable B'], addNode: 'Target Notable',
              pointsFreed: 2, pointCost: 2,
              before: baseMetrics, after: { ...baseMetrics, primaryDps: 3_240_000 }, delta: { dpsPct: 8, ehpPct: 0 },
              patch: { type: 'modifyNodes', removeNodeIds: [31, 32], addNodeIds: [41, 42] }
            },
            // Hypothetical net +1 swap must be blocked at level 100
            {
              removeNode: 'Single Node', removeNodes: ['Single Node'], addNode: 'Two Point Target',
              pointsFreed: 1, pointCost: 2,
              before: baseMetrics, after: { ...baseMetrics, primaryDps: 3_300_000 }, delta: { dpsPct: 10, ehpPct: 0 },
              patch: { type: 'modifyNodes', removeNodeIds: [51], addNodeIds: [61, 62] }
            }
          ],
          bestNextNodes: [
            {
              nodeId: 301, nodeName: 'Quick Notable', nodeType: 'Notable', pathNodeIds: [301], pointCost: 1, gainPerPoint: 4.5,
              stats: ['+30 to maximum Life'],
              before: baseMetrics, after: { ...baseMetrics, ehp: 94_000 }, delta: { dpsPct: 0, ehpPct: 4.5 },
              patch: { type: 'modifyNodes', addNodeIds: [301], removeNodeIds: [] }
            },
            {
              nodeId: 302, nodeName: 'Constitution', nodeType: 'Notable', pathNodeIds: [298, 299, 302], pointCost: 3, gainPerPoint: 3.0,
              stats: ['14% increased maximum Life'],
              before: baseMetrics, after: { ...baseMetrics, ehp: 99_000 }, delta: { dpsPct: 0, ehpPct: 10 },
              patch: { type: 'modifyNodes', addNodeIds: [298, 299, 302], removeNodeIds: [] }
            },
            {
              nodeId: 303, nodeName: 'Life Mastery', nodeType: 'Mastery', effectId: 88, pathNodeIds: [303], pointCost: 1, gainPerPoint: 5.0,
              stats: ['+50 to maximum Life'],
              before: baseMetrics, after: { ...baseMetrics, ehp: 95_000 }, delta: { dpsPct: 0, ehpPct: 5.5 },
              patch: { type: 'setMastery', nodeId: 303, effectId: 88, addNodeIds: [303] }
            }
          ],
          weakNodes: []
        }
      }
      throw new Error(`Unexpected method ${method}`)
    }
  })

  // 2. Level 100: zero level-up recommendations, mastery/respec swaps preserved
  const res100 = await runLocalOptimizers(
    makeRuntime(),
    { summary: { level: 100, mainSocketGroup: 1 }, slots: [] },
    { objective: 'balanced' }
  )
  assert.equal(res100.passives.remainingLevelUpPoints, 0)
  assert.deepEqual(res100.passives.bestNextNodes, [], '100 级角色不应保留任何 bestNextNodes')
  assert.equal(
    res100.passives.items.some(c => isLevelUpPassiveCard(c) || /升级加点/.test(c.title)),
    false,
    '100 级角色绝不应产出任何「升级加点」优化卡片'
  )
  assert.ok(res100.passives.items.some(c => c.subType === 'mastery'), '100 级应保留 0 消耗专精切换')
  assert.ok(res100.passives.items.some(c => c.subType === 'swap'), '100 级应保留 1 换 1 改点')
  assert.ok(res100.passives.items.some(c => c.subType === 'branchSwap' && c.pointCost <= c.pointsFreed), '100 级应保留不增总点数的分支重组')
  assert.equal(res100.passives.items.some(c => c.pointCost > (c.pointsFreed || 0)), false, '100 级不应产出净增天赋点的方案')

  // 3. Level 99 (1 remaining level-up point): allows 1-point next/mastery, filters out 3-point multiNext
  const res99 = await runLocalOptimizers(
    makeRuntime(),
    { summary: { level: 99, mainSocketGroup: 1 }, slots: [] },
    { objective: 'balanced' }
  )
  assert.equal(res99.passives.remainingLevelUpPoints, 1)
  assert.ok(res99.passives.items.some(c => c.subType === 'next' && c.pointCost === 1), '99 级应保留 1 点升级加点')
  assert.equal(res99.passives.items.some(c => c.subType === 'multiNext' && c.pointCost === 3), false, '99 级不应推荐超出剩余可升级点数的 3 点升级路径')

  // 4. Level 95 (5 remaining level-up points): normal behavior preserved
  const res95 = await runLocalOptimizers(
    makeRuntime(),
    { summary: { level: 95, mainSocketGroup: 1 }, slots: [] },
    { objective: 'balanced' }
  )
  assert.equal(res95.passives.remainingLevelUpPoints, 5)
  assert.ok(res95.passives.items.some(c => c.subType === 'next' && c.pointCost === 1))
  assert.ok(res95.passives.items.some(c => c.subType === 'multiNext' && c.pointCost === 3))
  assert.equal(filterPassiveCardsForLevel(res95.passives.items, 100).some(c => isLevelUpPassiveCard(c)), false)
})

test('diagnostics treats sufficient attributes (margin >= 0) as non-defects while still flagging real deficits (< req)', () => {
  const healthyBase = {
    metrics: {
      fireRes: 75, fireResMax: 75, fireResOverCap: 30,
      coldRes: 75, coldResMax: 75, coldResOverCap: 30,
      lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
      chaosRes: 50, chaosInoculation: false,
      str: 155, reqStr: 155, // exact margin = 0
      dex: 156, reqDex: 155, // margin = 1
      int: 166, reqInt: 155, // margin = 11 (previously triggered < 12 tight warning!)
      hitChance: 100, spellSuppressionChance: 100,
      manaUnreserved: 100, manaCost: 20, bloodMagic: false, eldritchBattery: false,
      physMaxHit: 25000
    },
    slots: [{ slotName: 'Amulet', equipped: true, name: 'Test Amulet', anoints: ['Tranquility'], mods: [] }],
    flasks: [{ slotName: 'Flask 1', baseName: 'Granite Flask', quality: 20, mods: [] }],
    skills: [{ index: 1, isMain: true, enabled: true, gems: [{ name: 'Arc', level: 20, quality: 20, enabled: true, isAwakened: false }] }]
  }

  // Exact match (margin 0) and tight margins (1..20) must NEVER produce attribute warnings or deduct healthScore
  const tightDiag = runDiagnostics(healthyBase)
  const spaciousDiag = runDiagnostics({
    ...healthyBase,
    metrics: { ...healthyBase.metrics, str: 250, dex: 250, int: 250 }
  })
  assert.equal(tightDiag.criticalCount, 0)
  assert.equal(tightDiag.warningCount, 0)
  assert.equal(tightDiag.healthModel?.blockers?.length, 0)
  assert.equal(tightDiag.healthScore, spaciousDiag.healthScore)
  assert.equal(tightDiag.findings.some(f => f.category === 'attributes' || /属性余量/.test(f.title)), false)

  // Also verify margin = 20 and all margins = 0
  const allZeroMargin = runDiagnostics({
    ...healthyBase,
    metrics: { ...healthyBase.metrics, str: 111, reqStr: 111, dex: 155, reqDex: 155, int: 175, reqInt: 155 }
  })
  assert.equal(allZeroMargin.warningCount, 0)
  assert.equal(allZeroMargin.healthScore, spaciousDiag.healthScore)
  assert.equal(allZeroMargin.findings.some(f => f.category === 'attributes'), false)

  // Genuine deficit (current < req) MUST still be flagged as critical and reduce healthScore
  const deficitDiag = runDiagnostics({
    ...healthyBase,
    metrics: { ...healthyBase.metrics, str: 154, reqStr: 155 }
  })
  assert.equal(deficitDiag.criticalCount, 1)
  assert.ok(deficitDiag.healthScore < tightDiag.healthScore, '真实属性缺口必须扣减健康分')
  assert.ok(deficitDiag.findings.some(f => f.severity === 'critical' && f.category === 'attributes' && f.title.includes('角色属性不满足')))
})

test('aiExplainer prompt and cached session restoration enforce level 100 and attribute-sufficiency rules', async () => {
  const legacySession = {
    id: 's-lv100-legacy',
    effectiveXml: '<PathOfBuilding/>',
    preferences: createDefaultAdvisorPreferences(),
    smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
    snapshot: {
      summary: { level: 100, className: 'Witch', ascendClassName: 'Necromancer', mainSocketGroup: 1, mainSkillName: 'Raise Spectre' },
      metrics: {
        primaryDps: 5_000_000, ehp: 90_000, life: 4500, energyShield: 1200,
        fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 50,
        str: 155, reqStr: 155, dex: 156, reqDex: 155, int: 250, reqInt: 155,
        spellSuppressionChance: 100, hitChance: 100, physMaxHit: 22000, manaUnreserved: 80
      },
      slots: []
    },
    diagnostics: {
      healthScore: 92,
      criticalCount: 0,
      warningCount: 1,
      findings: [
        { severity: 'warning', category: 'attributes', title: '属性余量紧张', detail: '力量 仅富余 0 点', suggestion: '补属性' }
      ]
    },
    localOptimizations: {
      gems: [],
      anoints: { items: [] },
      passives: {
        items: [
          {
            id: 'passive-next:301', category: 'passive', subType: 'next', pointCost: 1,
            title: '升级加点推荐：血肉奉献', subtitle: '相邻可达高性价比天赋点',
            delta: { dpsPct: 3, ehpPct: 2 }, score: 2.6, effectiveScore: 2.6, passed: true,
            patch: { type: 'modifyNodes', addNodeIds: [301], removeNodeIds: [] }
          },
          {
            id: 'passive-mastery:500:2', category: 'passive', subType: 'mastery', pointCost: 0,
            title: '专精切换（生命专精）：+50 最大生命', subtitle: '0 天赋点消耗',
            delta: { dpsPct: 0, ehpPct: 4 }, score: 1.6, effectiveScore: 1.6, passed: true,
            patch: { type: 'setMastery', nodeId: 500, effectId: 2, oldEffectId: 1 }
          }
        ],
        bestNextNodes: [{ nodeId: 301, pointCost: 1 }]
      },
      slotWeights: []
    },
    tradeResultsBySlot: {}
  }

  // 1. Fact summary & system prompt for Lv.100
  const facts100 = buildFactContextSummary(legacySession)
  assert.equal(facts100.character.isMaxLevel, true)
  assert.equal(facts100.character.remainingLevelUpPoints, 0)
  assert.equal(facts100.diagnostics.some(d => d.title === '属性余量紧张'), false)
  assert.equal(facts100.topPassives.some(p => /升级加点/.test(p.title)), false)
  assert.equal(facts100.topPassives.length, 1)
  assert.match(facts100.topPassives[0].title, /专精切换/)

  const prompt100 = buildAiSystemPrompt(facts100)
  assert.match(prompt100, /100 级满级/)
  assert.match(prompt100, /严禁.*推荐继续升级|严禁在优化方向或建议中推荐继续升级/)
  assert.match(prompt100, /属性余量紧张.*不算构筑短板/)

  // 2. Fact summary & system prompt for Lv.95
  const facts95 = buildFactContextSummary({
    ...legacySession,
    snapshot: { ...legacySession.snapshot, summary: { ...legacySession.snapshot.summary, level: 95 } }
  })
  assert.equal(facts95.character.isMaxLevel, false)
  assert.equal(facts95.character.remainingLevelUpPoints, 5)
  assert.equal(facts95.topPassives.length, 2)
  const prompt95 = buildAiSystemPrompt(facts95)
  assert.doesNotMatch(prompt95, /已达 100 级满级/)
  assert.match(prompt95, /仅剩 5 个可升级天赋点/)
  assert.match(prompt95, /属性余量紧张.*不算构筑短板/)

  // 3. AiExplainerService.ask sends systemPrompt with both constraints
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-ai-rules-'))
  try {
    let capturedBody = null
    const explainer = new AiExplainerService({
      userData: tmpDir,
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(init.body)
        return {
          ok: true,
          status: 200,
          async json() {
            return { model: 'test-model', choices: [{ message: { content: '测试回复' } }] }
          }
        }
      }
    })
    await explainer.saveConfig({ enabled: true, baseUrl: 'https://example.com/v1', model: 'test-model', apiKey: 'sk-test' })
    const reply = await explainer.ask({ session: legacySession, mode: 'summary' })
    assert.equal(reply.content, '测试回复')
    assert.match(capturedBody.messages[0].content, /100 级满级/)
    assert.match(capturedBody.messages[0].content, /属性余量紧张/)

    // 4. Persisted legacy session is auto-sanitized on restore & in buildOverviewList
    fs.writeFileSync(
      path.join(tmpDir, 'pob-advisor-session.international.json'),
      JSON.stringify({ schemaVersion: 2, savedAt: '2026-12-01T10:00:00.000Z', session: legacySession, characterProfiles: {} })
    )
    const svc = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: null,
      priceCheckService: null,
      auth: null,
      userData: tmpDir,
      server: { id: 'international', label: '国际服', language: 'en' }
    })
    await svc.restorePersistedSessionIfNeeded()
    assert.equal(svc.session.diagnostics.warningCount, 0)
    assert.equal(svc.session.diagnostics.criticalCount, 0)
    assert.equal(svc.session.diagnostics.healthModel?.modelVersion, '2.4.0')
    assert.equal(svc.session.diagnostics.healthModel?.blockers?.length, 0)
    assert.equal(
      svc.session.diagnostics.healthScore,
      runDiagnostics(legacySession.snapshot, { scenario: legacySession.preferences.scenario }).healthScore
    )
    assert.equal(svc.session.diagnostics.findings.some(f => f.title === '属性余量紧张'), false)
    assert.equal(svc.session.localOptimizations.passives.items.some(c => isLevelUpPassiveCard(c)), false)
    assert.deepEqual(svc.session.localOptimizations.passives.bestNextNodes, [])
    const payload = svc.buildPublicSessionPayload()
    assert.equal(payload.overview.some(c => isLevelUpPassiveCard(c)), false)
    assert.ok(payload.overview.some(c => c.subType === 'mastery'))
    svc.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('AiExplainerService formats user-friendly messages for 404 model, 403 region, 401 auth, network failures, and non-JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-ai-errors-'))
  try {
    let nextImpl = null
    const explainer = new AiExplainerService({
      userData: tmpDir,
      fetchImpl: (...args) => nextImpl(...args)
    })
    await explainer.saveConfig({ enabled: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'ollama', apiKey: 'sk-test' })
    const session = { snapshot: { summary: { level: 92 }, metrics: {} }, diagnostics: { findings: [] } }

    nextImpl = async () => ({
      ok: false,
      status: 404,
      async text() {
        return JSON.stringify({ error: { message: "model 'ollama' not found", type: 'not_found_error' } })
      }
    })
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /未找到模型「ollama」（HTTP 404）/.test(err.message) && /而非 ollama/.test(err.message)
    )

    nextImpl = async () => ({
      ok: false,
      status: 403,
      async text() {
        return JSON.stringify({ error: { code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported' } })
      }
    })
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /当前网络地区不受该 AI 服务商支持（HTTP 403）/.test(err.message)
    )

    nextImpl = async () => ({
      ok: false,
      status: 401,
      async text() {
        return JSON.stringify({ error: { message: 'Incorrect API key provided' } })
      }
    })
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /AI 接口鉴权失败（HTTP 401）/.test(err.message)
    )

    nextImpl = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
    }
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /连接被拒绝/.test(err.message) && /本地 Ollama/.test(err.message)
    )

    nextImpl = async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /连接 AI 接口超时/.test(err.message)
    )

    nextImpl = async () => {
      throw new TypeError('fetch failed')
    }
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /无法连接 AI 接口（fetch failed）/.test(err.message) && /请检查 API Base URL/.test(err.message)
    )

    nextImpl = async () => ({
      ok: true,
      status: 200,
      async json() {
        throw new SyntaxError('Unexpected token < in JSON')
      }
    })
    await assert.rejects(
      () => explainer.ask({ session }),
      err => err?.code === 'AI_REQUEST_FAILED' && /非 JSON 响应/.test(err.message)
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('removed Awakened support gems are completely filtered across optimizers, referenceDiff, cache restore, Top 3, and AI prompt', async () => {
  // 1. Name & card detectors
  assert.equal(isAwakenedGemName('Awakened Minion Damage Support'), true)
  assert.equal(isAwakenedGemName('Awakened Empower Support'), true)
  assert.equal(isAwakenedGemName('强辅·召唤生物伤害'), true)
  assert.equal(isAwakenedGemName('元素集中（强辅）'), true)
  assert.equal(isAwakenedGemName('Minion Damage Support'), false)
  assert.equal(isAwakenedGemName('Empower Support'), false)

  const awakenedCards = [
    {
      id: 'gem:awakened:1:2:Awakened_Minion_Damage:5:20',
      category: 'gem',
      subType: 'awakened',
      title: '升级为 强辅·召唤生物伤害 (5/20)',
      subtitle: '召唤生物伤害 (20/20) → 强辅·召唤生物伤害 (5/20)',
      score: 12,
      passed: true,
      delta: { dpsPct: 12.4, ehpPct: 0 },
      patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, gemName: 'Awakened Minion Damage Support', level: 5, quality: 20 }
    },
    {
      id: 'gem:levelMax:1:3:Awakened_Elemental_Focus:5:20',
      category: 'gem',
      subType: 'levelMax',
      title: '强辅：元素集中 升至 5/20',
      subtitle: '强辅：元素集中 (2/0) → 强辅：元素集中 (5/20)',
      score: 9,
      passed: true,
      delta: { dpsPct: 8.5, ehpPct: 0 },
      patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 3, gemName: 'Awakened Elemental Focus Support', level: 5, quality: 20 }
    }
  ]
  const regularGemCard = {
    id: 'gem:level21:1:1:Arc:21:20',
    category: 'gem',
    subType: 'level21',
    title: '电弧 升至 21/20',
    subtitle: '电弧 (20/20) → 电弧 (21/20)',
    score: 6.5,
    passed: true,
    delta: { dpsPct: 9.2, ehpPct: 0 },
    patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1, gemName: 'Arc', level: 21, quality: 20 }
  }
  assert.equal(awakenedCards.every(isAwakenedGemCard), true)
  assert.equal(isAwakenedGemCard(regularGemCard), false)
  assert.deepEqual(filterAwakenedGemCards([...awakenedCards, regularGemCard]).map(c => c.id), [regularGemCard.id])

  // 2. runLocalOptimizers strips any Awakened upgrades/replacements while preserving regular gem upgrades
  const baseMetrics = {
    primaryDps: 1_000_000,
    ehp: 50_000,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 30,
    str: 150,
    dex: 150,
    int: 200,
    reqStr: 111,
    reqDex: 111,
    reqInt: 155,
    manaUnreserved: 120,
    manaCost: 20
  }
  const afterMetrics = { ...baseMetrics, primaryDps: 1_120_000 }
  const mockRuntime = {
    async call(method) {
      if (method === 'optimizeGems') {
        return {
          upgrades: [
            {
              kind: 'awakened',
              groupIndex: 1,
              groupLabel: 'Raise Zombie',
              isMainGroup: true,
              gemIndex: 2,
              fromGem: 'Minion Damage Support',
              toGem: 'Awakened Minion Damage Support',
              fromLevel: 20,
              fromQuality: 20,
              toLevel: 5,
              toQuality: 20,
              before: baseMetrics,
              after: afterMetrics,
              delta: { dpsPct: 12, ehpPct: 0 },
              patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, gemName: 'Awakened Minion Damage Support', level: 5, quality: 20 }
            },
            {
              kind: 'levelMax',
              groupIndex: 1,
              groupLabel: 'Raise Zombie',
              isMainGroup: true,
              gemIndex: 3,
              fromGem: 'Awakened Elemental Focus Support',
              toGem: 'Awakened Elemental Focus Support',
              fromLevel: 1,
              fromQuality: 0,
              toLevel: 5,
              toQuality: 20,
              before: baseMetrics,
              after: afterMetrics,
              delta: { dpsPct: 9, ehpPct: 0 },
              patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 3, gemName: 'Awakened Elemental Focus Support', level: 5, quality: 20 }
            },
            {
              kind: 'level21',
              groupIndex: 1,
              groupLabel: 'Raise Zombie',
              isMainGroup: true,
              gemIndex: 1,
              fromGem: 'Minion Damage Support',
              toGem: 'Minion Damage Support',
              fromLevel: 20,
              fromQuality: 20,
              toLevel: 21,
              toQuality: 20,
              before: baseMetrics,
              after: { ...baseMetrics, primaryDps: 1_050_000 },
              delta: { dpsPct: 5, ehpPct: 0 },
              patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1, gemName: 'Minion Damage Support', level: 21, quality: 20 }
            },
            {
              kind: 'level21',
              groupIndex: 1,
              groupLabel: 'Raise Zombie',
              isMainGroup: true,
              gemIndex: 4,
              fromGem: 'Empower Support',
              toGem: 'Empower Support',
              fromLevel: 3,
              fromQuality: 20,
              toLevel: 4,
              toQuality: 20,
              before: baseMetrics,
              after: { ...baseMetrics, primaryDps: 1_080_000 },
              delta: { dpsPct: 8, ehpPct: 0 },
              patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 4, gemName: 'Empower Support', level: 4, quality: 20 }
            }
          ],
          replacements: [
            {
              kind: 'replaceSupport',
              groupIndex: 1,
              groupLabel: 'Raise Zombie',
              isMainGroup: true,
              gemIndex: 5,
              fromGem: 'Added Fire Damage Support',
              toGem: 'Awakened Empower Support',
              toLevel: 5,
              toQuality: 20,
              before: baseMetrics,
              after: afterMetrics,
              delta: { dpsPct: 11, ehpPct: 0 },
              patch: { type: 'replaceGem', groupIndex: 1, gemIndex: 5, gemName: 'Awakened Empower Support', level: 5, quality: 20 }
            }
          ]
        }
      }
      if (method === 'optimizeAnoints') return { currentAnoint: null, candidates: [] }
      if (method === 'analyzePassiveNodes') return { masterySwaps: [], swaps: [], weakNodes: [], bestNextNodes: [], treeMap: null }
      if (method === 'computeSlotStatWeights') return { slots: [] }
      return {}
    }
  }
  const optRes = await runLocalOptimizers(mockRuntime, { summary: { level: 95, mainSocketGroup: 1 }, metrics: baseMetrics, slots: [] })
  assert.equal(optRes.gems.some(isAwakenedGemCard), false, 'runLocalOptimizers 不应输出任何强辅卡片')
  assert.equal(optRes.gems.length, 2, '常规 21/20 与赋予 4/20 提升应正常保留')
  assert.ok(optRes.gems.some(c => c.patch?.gemName === 'Empower Support' && /4\/20/.test(c.title)))
  assert.ok(optRes.gems.some(c => c.patch?.gemName === 'Minion Damage Support' && /21\/20/.test(c.title)))

  // 3. runReferenceDiff never recommends Awakened gem upgrades and downgrades Awakened supports in reference builds
  let capturedBatchParams = null
  const mockRefRuntime = {
    async call(method, params) {
      if (method === 'loadBuildXml') {
        return {
          summary: { level: 98, mainSocketGroup: 1 },
          metrics: afterMetrics,
          slots: [],
          flasks: [],
          jewels: [],
          allocatedPassives: [],
          skills: [{
            index: 1,
            isMain: true,
            enabled: true,
            gems: [
              { gemIndex: 1, name: 'Raise Zombie', level: 21, quality: 20, enabled: true, isSupport: false },
              { gemIndex: 2, name: 'Awakened Minion Damage Support', level: 5, quality: 20, enabled: true, isSupport: true },
              { gemIndex: 3, name: 'Awakened Brutality Support', level: 5, quality: 20, enabled: true, isSupport: true }
            ]
          }]
        }
      }
      if (method === 'evaluateReferenceDiffBatch') {
        capturedBatchParams = params
        return {
          slotResults: [],
          jewelResults: [],
          mainSupportSwapResult: {
            ok: true,
            groupIndex: 1,
            before: baseMetrics,
            after: afterMetrics,
            delta: { dpsPct: 7.5, ehpPct: 0 },
            patch: { type: 'replaceSupports', groupIndex: 1, supports: params.mainSupportSwap?.supports || [] }
          },
          anointResult: null,
          gemUpgradeResults: (params.gemUpgrades || []).map(g => ({
            id: g.id,
            ok: true,
            before: baseMetrics,
            after: afterMetrics,
            delta: { dpsPct: 4.0, ehpPct: 0 },
            patch: { type: 'upgradeGem', groupIndex: g.groupIndex, gemIndex: g.gemIndex, gemName: g.gemName, level: g.level, quality: g.quality }
          }))
        }
      }
      return {}
    }
  }
  const refRes = await runReferenceDiff(mockRefRuntime, {
    currentXml: '<PathOfBuilding/>',
    currentSnapshot: {
      summary: { level: 95, mainSocketGroup: 1 },
      metrics: baseMetrics,
      slots: [],
      flasks: [],
      jewels: [],
      allocatedPassives: [],
      skills: [{
        index: 1,
        isMain: true,
        enabled: true,
        gems: [
          { gemIndex: 1, name: 'Raise Zombie', level: 20, quality: 20, enabled: true, isSupport: false },
          { gemIndex: 2, name: 'Minion Damage Support', level: 20, quality: 20, enabled: true, isSupport: true },
          { gemIndex: 3, name: 'Melee Physical Damage Support', level: 20, quality: 20, enabled: true, isSupport: true }
        ]
      }]
    },
    referenceXml: '<PathOfBuilding/>'
  })
  assert.equal(capturedBatchParams.gemUpgrades.some(g => isAwakenedGemName(g.gemName)), false, '参考对比宝石升级不应请求任何强辅')
  assert.equal(capturedBatchParams.gemUpgrades.some(g => g.gemName === 'Raise Zombie' && g.level === 21), true, '常规主技能 21/20 参考升级应保留')
  assert.equal(capturedBatchParams.mainSupportSwap.supports.some(s => isAwakenedGemName(s.name)), false, '参考辅助组合应自动去除强辅并转为常规辅助')
  assert.equal(refRes.items.some(isAwakenedGemCard), false, '参考对比卡片绝不应包含强辅建议')

  // 4. Top 3, AI fact summary, AI system prompt & persisted cache restore all enforce no-Awakened invariant
  const top3 = buildTopPriorityActions({
    snapshot: { summary: { level: 95 } },
    diagnostics: { findings: [] },
    overview: [...awakenedCards, regularGemCard]
  }, 3)
  assert.deepEqual(top3.map(i => i.id), [regularGemCard.id])

  const legacyAwakenedSession = {
    id: 'legacy-awk-session',
    effectiveXml: '<PathOfBuilding/>',
    sourceLabel: 'LegacyNecro',
    profileKey: 'LegacyNecro',
    preferences: createDefaultAdvisorPreferences(),
    smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
    snapshot: { summary: { level: 95, mainSocketGroup: 1 }, metrics: baseMetrics, slots: [], flasks: [], skills: [] },
    diagnostics: { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] },
    localOptimizations: {
      gems: [...awakenedCards, regularGemCard],
      anoints: { currentAnoint: null, items: [] },
      passives: { items: [], weakNodes: [], bestNextNodes: [] },
      slotWeights: []
    },
    referenceDiff: { items: [awakenedCards[0]] },
    tradeResultsBySlot: {}
  }

  const facts = buildFactContextSummary(legacyAwakenedSession)
  assert.equal(facts.topGemUpgrades.length, 1)
  assert.equal(facts.topGemUpgrades[0].title, regularGemCard.title)
  assert.equal(facts.referenceDiffTop.length, 0)

  const aiPrompt = buildAiSystemPrompt(facts)
  assert.match(aiPrompt, /新赛季已移除强辅技能石/)
  assert.match(aiPrompt, /严禁.*推荐.*强辅/)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-advisor-no-awakened-'))
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'pob-advisor-session.cn.json'),
      JSON.stringify({ schemaVersion: 2, savedAt: '2026-12-01T10:00:00.000Z', session: legacyAwakenedSession, characterProfiles: {} })
    )
    const svc = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: null,
      priceCheckService: null,
      auth: null,
      userData: tmpDir,
      server: { id: 'cn', label: '国服', language: 'zh' }
    })
    await svc.restorePersistedSessionIfNeeded()
    assert.equal(svc.session.localOptimizations.gems.some(isAwakenedGemCard), false)
    assert.equal(svc.session.localOptimizations.gems.length, 1)
    assert.equal(svc.session.referenceDiff.items.length, 0)
    const payload = svc.buildPublicSessionPayload()
    assert.equal(payload.overview.some(isAwakenedGemCard), false)
    assert.deepEqual(payload.overview.map(c => c.id), [regularGemCard.id])
    svc.dispose()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('live Headless PoB never recommends Awakened upgrades for 20/20 normal supports or legacy socketed Awakened gems', { timeout: 90_000 }, async t => {
  const pobDir = findInstalledPobForLiveTest()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过实机强辅回归测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  const makeBuildXml = gemsXml => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" targetVersion="3_0" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec title="Default" treeVersion="3_25" classId="3" ascendClassId="1" nodes="54447"/></Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1" mainActiveSkillCalcs="1">
        ${gemsXml}
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config/>
</PathOfBuilding>`

  try {
    // Case A: 20/20 normal supports that historically had Awakened counterparts + an unleveled active skill (19/14)
    const normalXml = makeBuildXml(`
        <Gem nameSpec="Arc" level="19" quality="14" enabled="true"/>
        <Gem nameSpec="Elemental Focus" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Spell Echo" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Lightning Penetration" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Empower" level="3" quality="20" enabled="true"/>
    `)
    const snapNormal = await runtime.call('loadBuildXml', { xml: normalXml, autoSelectMainSkill: true })
    assert.ok(snapNormal.metrics.primaryDps > 0, '常规构筑应正常计算出 DPS')
    const optNormal = await runtime.call('optimizeGems', { groupIndex: snapNormal.summary.mainSocketGroup, objective: 'dps' })
    const allNormalCandidates = [...(optNormal.upgrades || []), ...(optNormal.replacements || [])]
    for (const cand of allNormalCandidates) {
      assert.notEqual(cand.kind, 'awakened', `不应生成 awakened 类型建议：${cand.title}`)
      assert.equal(isAwakenedGemName(cand.toGem), false, `不应推荐升级或替换为强辅：${cand.toGem}`)
      assert.equal(isAwakenedGemName(cand.patch?.gemName), false, `patch 不应包含强辅：${cand.patch?.gemName}`)
    }
    assert.ok(
      (optNormal.upgrades || []).some(u => u.fromGem === 'Arc' && (u.kind === 'levelMax' || u.kind === 'level21' || u.kind === 'quality20')),
      '未满级普通技能石（Arc 19/14）仍应正常生成常规等级/品质提升建议'
    )
    assert.ok(
      (optNormal.upgrades || []).some(u => u.fromGem === 'Empower' && u.toGem === 'Empower' && u.toLevel === 4),
      '普通赋予 3/20 仍应正常生成升至 4/20 的常规建议'
    )

    // Case B: Minion build with 20/20 Minion Damage (exact gem from user screenshot)
    const minionXml = makeBuildXml(`
        <Gem nameSpec="Raise Zombie" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Minion Damage" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Melee Physical Damage" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Brutality" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Multistrike" level="20" quality="20" enabled="true"/>
    `)
    const snapMinion = await runtime.call('loadBuildXml', { xml: minionXml, autoSelectMainSkill: true })
    assert.ok(snapMinion.metrics.primaryDps > 0, '召唤构筑应正常计算出 DPS')
    const optMinion = await runtime.call('optimizeGems', { groupIndex: snapMinion.summary.mainSocketGroup, objective: 'dps' })
    for (const cand of [...(optMinion.upgrades || []), ...(optMinion.replacements || [])]) {
      assert.notEqual(cand.kind, 'awakened', `召唤构筑不应生成 awakened 类型建议：${cand.title}`)
      assert.equal(isAwakenedGemName(cand.toGem), false, `召唤构筑不应推荐升级为强辅：${cand.toGem}`)
    }
    assert.ok(
      (optMinion.upgrades || []).some(u => u.fromGem === 'Raise Zombie' && u.toLevel === 21),
      '召唤构筑主技能仍应正常生成常规 21/20 提升建议'
    )

    // Case C: Legacy Standard build already socketing low-level Awakened supports (1/0 and 4/20)
    const legacyAwakenedXml = makeBuildXml(`
        <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Awakened Elemental Focus" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Awakened Spell Echo" level="4" quality="20" enabled="true"/>
        <Gem nameSpec="Lightning Penetration" level="20" quality="20" enabled="true"/>
    `)
    const snapLegacy = await runtime.call('loadBuildXml', { xml: legacyAwakenedXml, autoSelectMainSkill: true })
    assert.ok(snapLegacy.metrics.primaryDps > 0, '插有旧版强辅的老存档导入与基础 DPS 计算应兼容不报错')
    assert.equal(snapLegacy.skills[0].gems.some(g => g.name === 'Awakened Elemental Focus' && g.isAwakened), true)
    const diagLegacy = runDiagnostics(snapLegacy)
    assert.equal(
      diagLegacy.findings.some(f => f.category === 'gems' && /Awakened|强辅/.test(f.detail)),
      false,
      '旧版强辅不应被误报未达 20/20'
    )
    const optLegacy = await runtime.call('optimizeGems', { groupIndex: snapLegacy.summary.mainSocketGroup, objective: 'dps' })
    const allLegacyCandidates = [...(optLegacy.upgrades || []), ...(optLegacy.replacements || [])]
    for (const cand of allLegacyCandidates) {
      assert.notEqual(cand.kind, 'awakened', `旧存档不应生成 awakened 类型建议：${cand.title}`)
      assert.equal(isAwakenedGemName(cand.toGem), false, `旧存档不应推荐升级/替换为强辅：${cand.toGem}`)
      assert.equal(isAwakenedGemName(cand.fromGem), false, `旧存档已插强辅本身不应生成升级建议：${cand.fromGem} -> ${cand.toGem}`)
    }
    assert.ok(
      (optLegacy.upgrades || []).some(u => u.fromGem === 'Arc' && u.toLevel === 21),
      '旧存档中的常规 20/20 主动技能石仍应正常生成 21/20 提升建议'
    )
  } finally {
    await runtime.dispose()
  }
})

test('slotMods 在国服搜装时校验国服目录可查性并按槽位装备域消歧', async () => {
  const [intlCatalog, cnCatalog] = await Promise.all([
    loadEnglishTradeCatalog(),
    loadCnTradeCatalog()
  ])

  // 1. 手套槽位上的攻速必须选全局 explicit.stat_681332047，而非武器本地 explicit.stat_210067635
  const glovesSlot = {
    slotName: 'Gloves',
    equipped: true,
    itemType: 'Gloves',
    raw: `Rarity: RARE
Test Gloves
Warlock Gloves
Implicits: 0
16% increased Attack Speed
+250 to Accuracy Rating`
  }
  const glovesMods = extractRetainableModsForSlot(intlCatalog, glovesSlot, 'Gloves', cnCatalog, { serverId: 'cn' })
  assert.equal(glovesMods.find(m => m.textEn.includes('Attack Speed'))?.statId, 'explicit.stat_681332047')
  assert.equal(glovesMods.find(m => m.textEn.includes('Accuracy Rating'))?.statId, 'explicit.stat_803737631')

  // 2. 武器槽位上的攻速必须选武器本地 explicit.stat_210067635
  const swordSlot = {
    slotName: 'Weapon 1',
    equipped: true,
    itemType: 'One Handed Sword',
    raw: `Rarity: RARE
Test Sword
Jewelled Foil
Implicits: 0
24% increased Attack Speed`
  }
  const swordMods = extractRetainableModsForSlot(intlCatalog, swordSlot, 'One Handed Sword', cnCatalog, { serverId: 'cn' })
  assert.equal(swordMods.find(m => m.textEn.includes('Attack Speed'))?.statId, 'explicit.stat_210067635')

  // 3. 国服过滤不可查的国际服独有 ID，同时保留国服可查词缀
  const fakeCnCatalog = {
    provider: 'poe-cn',
    stats: [
      { key: 'intl-only', availability: 'international', matchers: ['Only Intl'], ids: { explicit: 'explicit.stat_intl_only' } },
      { key: 'cn-ok', availability: 'both', matchers: ['Cn Ok'], ids: { explicit: 'explicit.stat_cn_ok' } }
    ]
  }
  const filtered = filterRetainedModsForServer([
    { modKey: 'm1', statId: 'explicit.stat_intl_only', queryIds: ['explicit.stat_intl_only'], queryable: true },
    { modKey: 'm2', statId: 'explicit.stat_cn_ok', queryIds: ['explicit.stat_cn_ok', 'explicit.stat_intl_only'], queryable: true }
  ], { serverId: 'cn', cnCatalog: fakeCnCatalog })
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].statId, 'explicit.stat_cn_ok')
  assert.deepEqual(filtered[0].queryIds, ['explicit.stat_cn_ok'])

  // 4. P0-1：国际服 reduced 词缀命中 negatedMatchers 时不发生双重取反，正数展示并在查询中生成 { max: -15 }
  const amuletSlot = {
    slotName: 'Amulet',
    equipped: true,
    itemType: 'Amulet',
    raw: `Rarity: RARE
Test Amulet
Citrine Amulet
Implicits: 0
15% reduced Skill Effect Duration`
  }
  const amuletMods = extractRetainableModsForSlot(intlCatalog, amuletSlot, 'Amulet', cnCatalog, { serverId: 'international' })
  const reducedDur = amuletMods.find(m => /reduced Skill Effect Duration/i.test(m.textEn))
  assert.ok(reducedDur, '应解析出 reduced Skill Effect Duration')
  assert.equal(reducedDur.valueMultiplier, -1)
  assert.equal(reducedDur.currentValue, 15)
  assert.equal(reducedDur.defaultMin, 15)
  const queryWithReduced = buildWeightedTradeQuery({
    slotWeightEntry: { slotName: 'Amulet', itemType: 'Amulet', statWeights: [] },
    retainedMods: [{ ...reducedDur, min: reducedDur.defaultMin }]
  })
  const durFilters = queryWithReduced.query.stats
    .flatMap(g => g.filters || [])
    .filter(f => reducedDur.queryIds.includes(f.id))
  assert.ok(durFilters.length >= 1)
  assert.deepEqual(durFilters[0].value, { max: -15 })

  // 5. P1-5：enrichSlotWeightsWithCurrentMods 记录 currentModsServerId 供跨服切换校验
  const [enrichedCn] = await enrichSlotWeightsWithCurrentMods(
    [{ slotName: 'Gloves', itemType: 'Gloves', statWeights: [] }],
    [glovesSlot],
    { serverId: 'cn' }
  )
  assert.equal(enrichedCn.currentModsServerId, 'cn')
})
