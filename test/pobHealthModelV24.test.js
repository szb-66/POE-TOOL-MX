import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import {
  ADVISOR_OBJECTIVES,
  buildTopPriorityActions,
  compareCardsBySortMode,
  createDefaultAdvisorPreferences,
  groupRecommendations,
  projectTradeResultsForSortMode,
  resolveTradeSlotResultForSortMode
} from '../shared/pobAdvisor.js'
import { electronApi } from '../src/api/electron.js'
import { usePobAdvisorStore } from '../src/domains/pobAdvisor/advisorStore.js'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import {
  MODEL_VERSION,
  attachReadOnlySwapHealthImpact,
  buildPostSwapSnapshot,
  evaluateBuildHealth,
  evaluateSwapHealthImpact
} from '../electron/modules/pobAdvisor/healthModel.js'
import { analyzeResistanceProfile } from '../electron/modules/pobAdvisor/resistanceMechanics.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { TradeAdvisor, pickBetterVariantOutcome, sortTradeCandidates } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { runLocalOptimizers } from '../electron/modules/pobAdvisor/optimizers.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import {
  formatHealthPillarSummary,
  formatSwapHealthDisplay,
  resolveDiagnosticsHeaderVerdict
} from '../src/domains/pobAdvisor/swapHealthDisplay.js'

function makeHealthySnapshot(overrides = {}) {
  const baseMetrics = {
    primaryDps: 4_500_000,
    totalDps: 4_500_000,
    totalDotDps: 0,
    activeDpsField: 'CombinedDPS',
    ehp: 95_000,
    life: 4800,
    lifeUnreserved: 4800,
    energyShield: 400,
    mana: 1000,
    manaUnreserved: 180,
    effectiveCastPool: 180,
    manaCost: 22,
    manaRegen: 60,
    manaLeechRate: 0,
    netLifeRegen: 320,
    lifeLeechRate: 450,
    netEsRegen: 0,
    esLeechRate: 0,
    fireRes: 75,
    fireResMax: 75,
    fireResOverCap: 35,
    coldRes: 75,
    coldResMax: 75,
    coldResOverCap: 35,
    lightningRes: 75,
    lightningResMax: 75,
    lightningResOverCap: 35,
    chaosRes: 55,
    chaosResMax: 75,
    chaosInoculation: false,
    eldritchBattery: false,
    mindOverMatter: false,
    bloodMagic: false,
    str: 160,
    reqStr: 155,
    dex: 160,
    reqDex: 155,
    int: 160,
    reqInt: 155,
    spellSuppressionChance: 100,
    hitChance: 100,
    hitChanceKnown: true,
    manaUnreservedKnown: true,
    netLifeRegenKnown: true,
    netEsRegenKnown: true,
    isAttackSkill: false,
    isSpellSkill: true,
    isMinionSkill: false,
    physMaxHit: 18_000,
    fireMaxHit: 48_000,
    coldMaxHit: 48_000,
    lightningMaxHit: 48_000,
    chaosMaxHit: 22_000,
    armour: 24_000,
    evasion: 18_000,
    attackBlockChance: 30,
    spellBlockChance: 25
  }
  return {
    summary: {
      level: 95,
      className: 'Ranger',
      ascendClassName: 'Deadeye',
      mainSocketGroup: 1,
      mainSkillName: 'Arc',
      ...(overrides.summary || {})
    },
    metrics: {
      ...baseMetrics,
      ...(overrides.metrics || {})
    },
    slots: overrides.slots || [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Ring 1', equipped: true, name: 'Coral Ring', baseName: 'Coral Ring', rarity: 'RARE', mods: ['+70 to maximum Life', '+30% to Fire Resistance'] }
    ],
    flasks: overrides.flasks || [
      { slotName: 'Flask 1', baseName: 'Granite Flask', quality: 20, mods: [] }
    ],
    jewels: overrides.jewels || [],
    skills: overrides.skills || [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Arc', level: 20, quality: 20, enabled: true }] }
    ]
  }
}

// ===========================================================================
// 1. v2.4 Boundary Regressions
// ===========================================================================
test('v2.4 boundaries: spell suppression 92->84 monotonic, resistance overcap & 50% fire-to-chaos non-inversion', () => {
  const base = makeHealthySnapshot()
  const s100 = evaluateBuildHealth({ ...base, metrics: { ...base.metrics, spellSuppressionChance: 100 } }, { scenario: 'pinnacle' })
  const s92 = evaluateBuildHealth({ ...base, metrics: { ...base.metrics, spellSuppressionChance: 92 } }, { scenario: 'pinnacle' })
  const s84 = evaluateBuildHealth({ ...base, metrics: { ...base.metrics, spellSuppressionChance: 84 } }, { scenario: 'pinnacle' })
  const s0 = evaluateBuildHealth({ ...base, metrics: { ...base.metrics, spellSuppressionChance: 0 } }, { scenario: 'pinnacle' })

  assert.equal(s100.modelVersion, MODEL_VERSION)
  assert.ok(s100.healthScoreExact > s92.healthScoreExact)
  assert.ok(s92.healthScoreExact > s84.healthScoreExact)
  assert.ok(s84.healthScoreExact >= s0.healthScoreExact)
  assert.ok((s92.healthScoreExact - s84.healthScoreExact) < 5, '92->84 法压应平滑扣分，不应出现断崖')

  // 50% Fire -> Chaos conversion (e.g. Divine Flesh): fireRes 70 -> 75 must strictly improve or stay equal
  const dfBase = makeHealthySnapshot({
    metrics: {
      fireRes: 70,
      fireResMax: 75,
      fireResOverCap: 0,
      chaosRes: 75,
      chaosResMax: 80,
      allocatedKeystones: ['Divine Flesh'],
      damageTakenSplit: { fire: { toChaos: 50 } }
    }
  })
  const df70 = evaluateBuildHealth(dfBase, { scenario: 'pinnacle' })
  const df75 = evaluateBuildHealth({
    ...dfBase,
    metrics: { ...dfBase.metrics, fireRes: 75, fireResOverCap: 5 }
  }, { scenario: 'pinnacle' })
  assert.ok(df75.healthScoreExact > df70.healthScoreExact, '50%火转混且混抗75时火抗70→75绝不可倒扣')
})

test('v2.4 boundaries: Righteous Fire symmetric swap comparison (bidirectional missing, complete resolve/regress/gain, Rule B)', () => {
  const rfBase = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Righteous Fire' },
    metrics: {
      isAttackSkill: false,
      isSpellSkill: true,
      manaCost: 0,
      lifeLeechRate: 0,
      energyShield: 300
    },
    skills: [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Righteous Fire', level: 21, quality: 20, enabled: true }] }
    ]
  })

  // 1. Forward missing: before netLifeRegen missing -> after -900, ES 300 -> 1500
  const mBeforeMissing = { ...rfBase.metrics }
  delete mBeforeMissing.netLifeRegen
  delete mBeforeMissing.netLifeRegenKnown
  const mAfterBurn = { ...rfBase.metrics, netLifeRegen: -900, netLifeRegenKnown: true, energyShield: 1500 }
  const fwd = evaluateSwapHealthImpact(
    { ...rfBase, metrics: mBeforeMissing },
    mBeforeMissing,
    mAfterBurn,
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(fwd.comparable, false)
  assert.equal(fwd.healthDelta, null)
  assert.ok(fwd.newBlockers.some(b => b.code === 'SELF_BURN_UNCOVERED'), '前态缺失后态新增正火自焚阻断不得被掩码吞掉')
  assert.ok(fwd.rawAfterScore < fwd.rawBeforeScore)

  // 2. Reverse missing: before -900 -> after missing, ES 300 -> 1500
  const mBeforeBurn = { ...rfBase.metrics, netLifeRegen: -900, netLifeRegenKnown: true, energyShield: 300 }
  const mAfterMissing = { ...rfBase.metrics, energyShield: 1500 }
  delete mAfterMissing.netLifeRegen
  delete mAfterMissing.netLifeRegenKnown
  const rev = evaluateSwapHealthImpact(
    { ...rfBase, metrics: mBeforeBurn },
    mBeforeBurn,
    mAfterMissing,
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(rev.comparable, false)
  assert.equal(rev.healthDelta, null)
  assert.ok(rev.unverifiedBeforeBlockers.some(b => b.code === 'SELF_BURN_UNCOVERED'), '后态缺失时必须保留前态未验证阻断')

  // 3. Complete resolve: -900 -> +200
  const resolved = evaluateSwapHealthImpact(
    { ...rfBase, metrics: mBeforeBurn },
    mBeforeBurn,
    { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(resolved.comparable, true)
  assert.ok(resolved.healthDelta > 0)
  assert.ok(resolved.repairedIssues.some(b => b.code === 'SELF_BURN_UNCOVERED'))

  // 4. Complete regress: +200 -> -900
  const regressed = evaluateSwapHealthImpact(
    { ...rfBase, metrics: { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true } },
    { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true },
    { ...rfBase.metrics, netLifeRegen: -900, netLifeRegenKnown: true },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(regressed.comparable, true)
  assert.ok(regressed.healthDelta < 0)
  assert.ok(regressed.newBlockers.some(b => b.code === 'SELF_BURN_UNCOVERED'))

  // 5. Rule B: RF before netLifeRegen missing -> after +200 (non-critical missing key)
  const ruleB = evaluateSwapHealthImpact(
    { ...rfBase, metrics: mBeforeMissing },
    mBeforeMissing,
    { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true, energyShield: 1500 },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(ruleB.comparable, false)
  assert.equal(ruleB.healthDelta, null)
  assert.equal(ruleB.newBlockers.length, 0)

  // 6. Complete normal gain: +200 -> +300, ES 300 -> 1500
  const normalGain = evaluateSwapHealthImpact(
    { ...rfBase, metrics: { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true, energyShield: 300 } },
    { ...rfBase.metrics, netLifeRegen: 200, netLifeRegenKnown: true, energyShield: 300 },
    { ...rfBase.metrics, netLifeRegen: 300, netLifeRegenKnown: true, energyShield: 1500 },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(normalGain.comparable, true)
  assert.ok(normalGain.healthDelta >= 0)
})

test('v2.4 boundaries: mana crossing zero (-80 -> -45 -> 0 -> +15 -> +22 -> +80) strictly monotonic', () => {
  const base = makeHealthySnapshot({
    metrics: { mana: 1200, manaCost: 22 }
  })
  const points = [-80, -45, -1, 0, 15, 22, 80]
  const scores = points.map(val => {
    const ev = evaluateBuildHealth({
      ...base,
      metrics: {
        ...base.metrics,
        mana: val >= 0 ? 1245 : 1200,
        manaUnreserved: val,
        effectiveCastPool: val
      }
    }, { scenario: 'pinnacle' })
    return ev.healthScoreExact
  })
  for (let i = 1; i < scores.length; i++) {
    assert.ok(
      scores[i] >= scores[i - 1] - 1e-9,
      `魔力跨零必须单调非降: ${points[i - 1]}(${scores[i - 1].toFixed(4)}) -> ${points[i]}(${scores[i].toFixed(4)})`
    )
  }
})

test('v2.4 boundaries: low-life ES 1499->1500 smooth pool blend, EB without MoM vs EB+MoM', () => {
  const llBase = makeHealthySnapshot({
    metrics: {
      life: 4800,
      lifeUnreserved: 1900,
      energyShield: 1499,
      physMaxHit: 18_000,
      fireMaxHit: 48_000,
      coldMaxHit: 48_000,
      lightningMaxHit: 48_000
    }
  })
  const ll1499 = evaluateBuildHealth(llBase, { scenario: 'pinnacle' })
  const ll1500 = evaluateBuildHealth({
    ...llBase,
    metrics: {
      ...llBase.metrics,
      energyShield: 1500,
      physMaxHit: 18_018,
      fireMaxHit: 48_048,
      coldMaxHit: 48_048,
      lightningMaxHit: 48_048
    }
  }, { scenario: 'pinnacle' })
  assert.ok(
    ll1500.healthScoreExact >= ll1499.healthScoreExact - 1e-9,
    `低血 ES 1499→1500 绝不可倒扣: ${ll1499.healthScoreExact} -> ${ll1500.healthScoreExact}`
  )

  // EB without MoM: ES must NOT inflate defensive pool; EB + MoM DOES count ES
  const ebNoMomLowEs = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { eldritchBattery: true, mindOverMatter: false, life: 4500, energyShield: 300, manaUnreserved: 50, effectiveCastPool: 300 }
  }), { scenario: 'pinnacle' })
  const ebNoMomHighEs = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { eldritchBattery: true, mindOverMatter: false, life: 4500, energyShield: 4000, manaUnreserved: 50, effectiveCastPool: 4000 }
  }), { scenario: 'pinnacle' })
  assert.equal(ebNoMomLowEs.pillars.survivability.score100, ebNoMomHighEs.pillars.survivability.score100, '无 MoM 的 EB 不应将 ES 计入防御生命池')

  const ebWithMomLowEs = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { eldritchBattery: true, mindOverMatter: true, life: 4500, energyShield: 300, manaUnreserved: 50, effectiveCastPool: 300 }
  }), { scenario: 'pinnacle' })
  const ebWithMomHighEs = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { eldritchBattery: true, mindOverMatter: true, life: 4500, energyShield: 4000, manaUnreserved: 50, effectiveCastPool: 4000 }
  }), { scenario: 'pinnacle' })
  assert.ok(ebWithMomHighEs.pillars.survivability.score100 >= ebWithMomLowEs.pillars.survivability.score100, 'EB + MoM 应允许 ES 参与防御池评估')
})

test('v2.4 boundaries: explicit non-CI life=1->2 never misclassified as CI across resistanceMechanics, diagnostics, and healthModel', () => {
  const snap1 = makeHealthySnapshot({
    metrics: {
      chaosInoculation: false,
      life: 1,
      lifeUnreserved: 1,
      energyShield: 6500,
      chaosRes: -60,
      chaosMaxHit: 1,
      chaosMaxHitInfinite: false
    }
  })
  const snap2 = makeHealthySnapshot({
    metrics: {
      chaosInoculation: false,
      life: 2,
      lifeUnreserved: 2,
      energyShield: 6500,
      chaosRes: -60,
      chaosMaxHit: 2,
      chaosMaxHitInfinite: false
    }
  })

  const profile1 = analyzeResistanceProfile(snap1)
  assert.equal(profile1.flags.chaosInoculation, false, '显式 chaosInoculation=false 时绝不可按 life=1 误判 CI')
  assert.equal(profile1.elements.chaos.exempt, false)

  const diag1 = runDiagnostics(snap1, { scenario: 'pinnacle' })
  assert.ok(diag1.criticalCount >= 1)
  assert.equal(diag1.resistanceProfile.flags.chaosInoculation, false)

  const swap = evaluateSwapHealthImpact(snap1, snap1.metrics, snap2.metrics, {}, { scenario: 'pinnacle' })
  assert.equal(swap.comparable, true)
  assert.ok(swap.healthDeltaExact >= -1e-9, `显式非CI生命1→2与混抗一击1→2不可倒扣: ${swap.healthDeltaExact}`)
})

test('Owner optimality standard: explicit non-CI chaos drop IS intercepted (fixing b1f3ea21 miss), true exemptions & missing fields are NOT falsely blocked, and brute-force feasible-set optimal wins across 3x2', async () => {
  const advisor = new TradeAdvisor({
    tradeClient: null,
    priceCheckService: null,
    server: { id: 'international', language: 'en' }
  })

  // 1a. Explicit non-CI (chaosInoculation=false, life=1, ES=6000, no other exemption) dropping chaosRes 75->55 MUST be intercepted (CHAOS_RES_UNCAP)
  const nonCiSnap = makeHealthySnapshot({
    metrics: {
      chaosInoculation: false,
      life: 1,
      lifeUnreserved: 1,
      energyShield: 6000,
      chaosRes: 75,
      chaosResMax: 75,
      primaryDps: 3_000_000,
      ehp: 90_000
    }
  })
  const nonCiDiag = runDiagnostics(nonCiSnap, { scenario: 'pinnacle' })
  assert.equal(nonCiDiag.resistanceProfile.elements.chaos.exempt, false)

  const makeRec = (id, name, priceDivine, modLine = '+10% increased Cast Speed') => ({
    listingId: id,
    sourceKind: 'rare',
    routeKey: 'weighted_main',
    queryId: 'q-opt',
    entry: {
      id,
      listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `seller_${id}` } },
      item: {
        name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2,
        ilvl: 84, corrupted: true, explicitMods: [modLine]
      }
    }
  })

  const nonCiRun = await advisor.evaluateListingBatch({
    runtime: {
      mode: 'online',
      evaluateCandidateItems: async (params) => ({
        results: (params.candidates || []).map(c => ({
          id: c.id,
          ok: true,
          before: { ...nonCiSnap.metrics },
          after: c.id === 'nonci-drop'
            ? { ...nonCiSnap.metrics, primaryDps: 3_420_000, chaosRes: 55 } // omits after.defenseMechanics (old online)
            : { ...nonCiSnap.metrics, primaryDps: 3_240_000, ehp: 94_500, chaosRes: 75 },
          delta: c.id === 'nonci-drop'
            ? { dpsPct: 14, ehpPct: 0, lifeDiff: 0, esDiff: 0 }
            : { dpsPct: 8, ehpPct: 5, lifeDiff: 0, esDiff: 0 }
        }))
      })
    },
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: nonCiSnap,
      diagnostics: nonCiDiag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 20 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    slotInfo: nonCiSnap.slots[1],
    slotWeightEntry: { slotName: 'Ring 1', slotGap: null },
    listingRecords: [makeRec('nonci-drop', 'Uncapped Chaos Ring', 5), makeRec('nonci-safe', 'Capped Chaos Ring', 5)],
    dcRate: 150
  })
  assert.deepEqual(nonCiRun.recommended.map(c => c.id), ['trade:Ring 1:nonci-safe'], '显式非CI混抗75->55不得留作推荐，应选择可行集最优项')
  assert.deepEqual(nonCiRun.intercepted.map(c => c.id), ['trade:Ring 1:nonci-drop'])
  assert.ok(nonCiRun.intercepted[0].violations.some(v => v.code === 'CHAOS_RES_UNCAP'))

  // 1b. True CI (chaosInoculation=true) & True non-CI exemption (Tainted Pact) MUST NOT be falsely intercepted!
  for (const [label, snapMod] of [
    ['True CI', { metrics: { ...nonCiSnap.metrics, chaosInoculation: true } }],
    ['Tainted Pact', { metrics: { ...nonCiSnap.metrics, chaosInoculation: false }, slots: [...nonCiSnap.slots, { slotName: 'Amulet', equipped: true, name: 'Tainted Pact', mods: ['Taking Chaos Damage over Time heals you instead while Leeching Life'] }] }],
    ['Missing chaosInoculation (undefined)', { metrics: (() => { const m = { ...nonCiSnap.metrics }; delete m.chaosInoculation; return m })() }]
  ]) {
    const s = { ...nonCiSnap, ...snapMod }
    const d = runDiagnostics(s, { scenario: 'pinnacle' })
    const r = await advisor.evaluateListingBatch({
      runtime: {
        mode: 'online',
        evaluateCandidateItems: async (params) => ({
          results: (params.candidates || []).map(c => ({
            id: c.id, ok: true,
            before: { ...s.metrics },
            after: { ...s.metrics, primaryDps: 3_420_000, chaosRes: 55 },
            delta: { dpsPct: 14, ehpPct: 0, lifeDiff: 0, esDiff: 0 }
          }))
        })
      },
      session: {
        effectiveXml: '<PathOfBuilding/>',
        snapshot: s,
        diagnostics: d,
        preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 20 },
        smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
        league: 'TestLeague'
      },
      slotName: 'Ring 1',
      slotInfo: s.slots[1],
      slotWeightEntry: { slotName: 'Ring 1', slotGap: null },
      listingRecords: [makeRec('exempt-check', 'Ring', 5)],
      dcRate: 150
    })
    assert.equal(r.recommended.length, 1, `${label} 场景下绝不可误拦`)
    assert.equal(r.intercepted.length, 0, `${label} 场景下绝不可误拦`)
  }

  // 1c. Independent brute-force feasible-set optimality check across 3 objectives x 2 sortModes
  // Covers: normal feasible, exact score tie (cheaper cost wins), missing netLifeRegen/manaUnreserved (NOT falsely blocked),
  // spell hitChance drop 100->85 (NOT falsely blocked), real hard violation (fireRes 75->60), and gain inversion (DPS/EHP regression).
  const spellBase = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Arc' },
    metrics: {
      isAttackSkill: false,
      isSpellSkill: true,
      hitChance: 100,
      hitChanceKnown: true,
      primaryDps: 3_000_000,
      ehp: 80_000,
      netLifeRegen: 320,
      netLifeRegenKnown: true,
      manaUnreserved: 180,
      effectiveCastPool: 180,
      manaUnreservedKnown: true,
      manaCost: 22
    }
  })
  const spellDiag = runDiagnostics(spellBase, { scenario: 'pinnacle' })

  const pool = [
    // Feasible A: high DPS, small EHP, 4D
    { id: 'bf-A', price: 4, dpsPct: 12, ehpPct: 2, after: { ...spellBase.metrics, primaryDps: 3_360_000, ehp: 81_600 }, feasible: { dps: true, balanced: true, ehp: true } },
    // Feasible B: exact balanced tie with A (within <=0.1) or close, CHEAPER 2D -> must beat A on tie!
    { id: 'bf-B-tie', price: 2, dpsPct: 12, ehpPct: 2, after: { ...spellBase.metrics, primaryDps: 3_360_000, ehp: 81_600 }, feasible: { dps: true, balanced: true, ehp: true } },
    // Feasible C: high EHP, moderate DPS, 5D
    { id: 'bf-C-ehp', price: 5, dpsPct: 2, ehpPct: 16, after: { ...spellBase.metrics, primaryDps: 3_060_000, ehp: 92_800 }, feasible: { dps: true, balanced: true, ehp: true } },
    // Feasible D: Spell hitChance 100->85 + unknown netLifeRegen=0 (known=false) + unknown mana=0 (known=false), 1D (highest ROI!) -> MUST NOT be falsely blocked!
    { id: 'bf-D-unknown-spell', price: 1, dpsPct: 7, ehpPct: 4, after: { ...spellBase.metrics, primaryDps: 3_210_000, ehp: 83_200, hitChance: 85, netLifeRegen: 0, netLifeRegenKnown: false, manaUnreserved: 0, effectiveCastPool: 0, manaUnreservedKnown: false }, feasible: { dps: true, balanced: true, ehp: true } },
    // Infeasible E: gain inversion (huge DPS +25%, severe EHP -12% -> violates EHP_REGRESSION in all 3 modes!)
    { id: 'bf-E-inv-ehp', price: 1, dpsPct: 25, ehpPct: -12, after: { ...spellBase.metrics, primaryDps: 3_750_000, ehp: 70_400 }, feasible: { dps: false, balanced: false, ehp: false } },
    // Infeasible F: gain inversion (huge EHP +25%, DPS -6% -> infeasible in dps & balanced, feasible in ehp!)
    { id: 'bf-F-inv-dps', price: 3, dpsPct: -6, ehpPct: 25, after: { ...spellBase.metrics, primaryDps: 2_820_000, ehp: 100_000 }, feasible: { dps: false, balanced: false, ehp: true } },
    // Infeasible G: fireRes drops 75->60 -> hard RES_UNCAP in all 3 modes
    { id: 'bf-G-res', price: 1, dpsPct: 30, ehpPct: 10, after: { ...spellBase.metrics, primaryDps: 3_900_000, ehp: 88_000, fireRes: 60, fireResOverCap: 0 }, feasible: { dps: false, balanced: false, ehp: false } }
  ]

  // Lock production objective weight contract (NEVER change production weights!)
  assert.deepEqual(
    {
      dps: [ADVISOR_OBJECTIVES.dps.dpsWeight, ADVISOR_OBJECTIVES.dps.ehpWeight],
      balanced: [ADVISOR_OBJECTIVES.balanced.dpsWeight, ADVISOR_OBJECTIVES.balanced.ehpWeight],
      ehp: [ADVISOR_OBJECTIVES.ehp.dpsWeight, ADVISOR_OBJECTIVES.ehp.ehpWeight]
    },
    { dps: [0.9, 0.1], balanced: [0.6, 0.4], ehp: [0.25, 0.75] },
    '生产目标权重合同必须严格锁定为 dps=90/10, balanced=60/40, ehp=25/75'
  )

  const objWeights = { dps: [0.9, 0.1], balanced: [0.6, 0.4], ehp: [0.25, 0.75] }
  // Add equal-price distinguishing pairs that separate 90/10 from 85/15 and 25/75 from 20/80:
  // - DPS pair (2D): (10, 1) -> 90/10=9.1 > (9, 8) -> 90/10=8.9 (whereas wrong 85/15 gives 8.65 < 8.85!)
  // - EHP pair (2D): (12, 8) -> 25/75=9.0 > (2, 11) -> 25/75=8.75 (whereas wrong 20/80 gives 8.80 < 9.20!)
  const extendedPool = [
    ...pool,
    { id: 'bf-H-dps90', price: 2, dpsPct: 10, ehpPct: 1, after: { ...spellBase.metrics, primaryDps: 3_300_000, ehp: 80_800 }, feasible: { dps: true, balanced: true, ehp: true } },
    { id: 'bf-I-dps85trap', price: 2, dpsPct: 9, ehpPct: 8, after: { ...spellBase.metrics, primaryDps: 3_270_000, ehp: 86_400 }, feasible: { dps: true, balanced: true, ehp: true } },
    { id: 'bf-J-ehp25', price: 2, dpsPct: 12, ehpPct: 8, after: { ...spellBase.metrics, primaryDps: 3_360_000, ehp: 86_400 }, feasible: { dps: true, balanced: true, ehp: true } },
    { id: 'bf-K-ehp20trap', price: 2, dpsPct: 2, ehpPct: 11, after: { ...spellBase.metrics, primaryDps: 3_060_000, ehp: 88_800 }, feasible: { dps: true, balanced: true, ehp: true } }
  ]
  for (const objective of ['dps', 'balanced', 'ehp']) {
    const [wDps, wEhp] = objWeights[objective]
    const feasibleExpected = extendedPool.filter(p => p.feasible[objective]).map(p => {
      const sc = Number((p.dpsPct * wDps + Math.min(p.ehpPct, 80) * wEhp).toFixed(2))
      const roi = sc > 0 ? Number((sc / Math.max(p.price, 0.05)).toFixed(2)) : null
      return { id: `trade:Ring 1:${p.id}`, score: sc, roi, price: p.price }
    })

    for (const sortMode of ['max_upgrade', 'value_per_divine']) {
      const preferences = { ...createDefaultAdvisorPreferences(), objective, sortMode, budgetDivine: 20 }
      const res = await advisor.evaluateListingBatch({
        runtime: {
          mode: 'local',
          call: async (_m, params) => ({
            results: (params.candidates || []).map(c => {
              const p = extendedPool.find(x => x.id === c.id)
              return { id: c.id, ok: true, before: spellBase.metrics, after: p.after, delta: { dpsPct: p.dpsPct, ehpPct: p.ehpPct, lifeDiff: 0, esDiff: 0 } }
            })
          })
        },
        session: {
          effectiveXml: '<PathOfBuilding/>',
          snapshot: spellBase,
          diagnostics: spellDiag,
          preferences,
          smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
          league: 'TestLeague'
        },
        slotName: 'Ring 1',
        slotInfo: spellBase.slots[1],
        slotWeightEntry: { slotName: 'Ring 1', slotGap: null },
        listingRecords: extendedPool.map(p => makeRec(p.id, p.id, p.price)),
        dcRate: 150
      })

      const sorted = sortTradeCandidates(res.recommended, sortMode)
      // Verify exact feasible set membership
      assert.deepEqual(
        new Set(sorted.map(c => c.id)),
        new Set(feasibleExpected.map(x => x.id)),
        `${objective}/${sortMode} 可行集必须精确匹配真实硬约束`
      )
      // Independent brute-force order over feasible set using exact 90/10, 60/40, 25/75 contract
      const bfSorted = [...feasibleExpected].sort((a, b) => {
        if (sortMode === 'value_per_divine') {
          if (Math.abs(b.roi - a.roi) > 0.05) return b.roi - a.roi
        }
        if (Math.abs(b.score - a.score) > 0.1) return b.score - a.score
        return a.price - b.price
      })
      assert.equal(sorted[0].id, bfSorted[0].id, `${objective}/${sortMode} 首选必须为穷举可行集最优解`)
      // Verify distinguishing contract pairs:
      if (objective === 'dps') {
        assert.ok(
          sorted.findIndex(c => c.id === 'trade:Ring 1:bf-H-dps90') < sorted.findIndex(c => c.id === 'trade:Ring 1:bf-I-dps85trap'),
          `dps/${sortMode} 下 (10,1)=9.1 必须严格胜过 (9,8)=8.9（区分 90/10 与 85/15）`
        )
      }
      if (objective === 'ehp') {
        assert.ok(
          sorted.findIndex(c => c.id === 'trade:Ring 1:bf-J-ehp25') < sorted.findIndex(c => c.id === 'trade:Ring 1:bf-K-ehp20trap'),
          `ehp/${sortMode} 下 (12,8)=9.0 必须严格胜过 (2,11)=8.75（区分 25/75 与 20/80）`
        )
      }
      // Verify exact tie-break: bf-B-tie (2D) strictly beats bf-A (4D)
      assert.ok(
        sorted.findIndex(c => c.id === 'trade:Ring 1:bf-B-tie') < sorted.findIndex(c => c.id === 'trade:Ring 1:bf-A'),
        `${objective}/${sortMode} 同分候选必须优先更低成本`
      )
    }
  }
})

test('GPT audit fix 2: unified unknown vs N/A vs effective zero across healthModel, swapHealthDisplay, diagnostics, and Top 3', () => {
  const base = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Fireball' },
    metrics: {
      isAttackSkill: false,
      isSpellSkill: true,
      hitChance: 65,
      hitChanceKnown: true,
      netLifeRegen: 320,
      netLifeRegenKnown: true,
      lifeLeechRate: 0,
      manaUnreserved: 0,
      effectiveCastPool: 0,
      manaUnreservedKnown: false,
      manaCost: 22
    },
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Fireball', level: 20, quality: 20, enabled: true }] }]
  })

  // 2a. Spell with 65% hitChance (N/A) + unknown mana 0 must NOT produce hit/mana findings or Top 3 redline
  const diagSpell = runDiagnostics(base, { scenario: 'pinnacle' })
  assert.equal(diagSpell.findings.some(f => f.title.includes('命中率')), false, '法术 65% 命中绝不可在旧诊断报错')
  assert.equal(diagSpell.findings.some(f => f.title.includes('魔力') || f.title.includes('蓝耗')), false, '未知魔力 0 绝不可报缺蓝')
  const top3Spell = buildTopPriorityActions({
    snapshot: base,
    diagnostics: diagSpell,
    overview: [],
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] } }
  }, 3)
  assert.equal(top3Spell.some(t => String(t.title || '').includes('命中')), false, '法术 65% 命中绝不可进入 Top 3')
  assert.equal(diagSpell.healthModel.blockers.some(b => b.code === 'SKILL_UNCASTABLE' || b.code === 'MANA_OVER_RESERVED'), false)
  assert.equal(diagSpell.healthModel.subItemStatuses.castPool, 'unknown')

  // 2b. Effective zero (manaUnreservedKnown=true, manaUnreserved=0, manaCost=22) MUST still flag real shortage!
  const effectiveZeroMana = makeHealthySnapshot({
    metrics: { manaUnreserved: 0, effectiveCastPool: 0, manaUnreservedKnown: true, manaCost: 22 }
  })
  const diagZeroMana = runDiagnostics(effectiveZeroMana, { scenario: 'pinnacle' })
  assert.ok(diagZeroMana.findings.some(f => f.title.includes('未保留魔力低于主技能蓝耗')), '已知真实 0 剩余魔力必须保留缺蓝警告')
  assert.ok(diagZeroMana.healthModel.blockers.some(b => b.code === 'SKILL_UNCASTABLE'), '已知真实 0 剩余魔力必须保留无法施法阻断')

  // 2c. Effective zero hitChance on attack skill (hitChanceKnown=true, hitChance=0) vs unknown (hitChanceKnown=false)
  const atkUnknownHit = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Lightning Arrow' },
    metrics: { isAttackSkill: true, isSpellSkill: false, hitChance: 0, hitChanceKnown: false }
  })
  assert.equal(runDiagnostics(atkUnknownHit).findings.some(f => f.title.includes('命中率')), false)
  const atkZeroHit = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Lightning Arrow' },
    metrics: { isAttackSkill: true, isSpellSkill: false, hitChance: 0, hitChanceKnown: true }
  })
  assert.ok(runDiagnostics(atkZeroHit).findings.some(f => f.severity === 'critical' && f.title.includes('命中率')))

  // 2d. Unknown netLifeRegen placeholder 0 must NOT emit fake REGEN_DROP tradeoff or score as RECOVERY_WEAK!
  const swapUnknownRegen = evaluateSwapHealthImpact(
    base,
    { ...base.metrics, manaUnreserved: 150, effectiveCastPool: 150, manaUnreservedKnown: true, netLifeRegen: 320, netLifeRegenKnown: true },
    { ...base.metrics, manaUnreserved: 150, effectiveCastPool: 150, manaUnreservedKnown: true, netLifeRegen: 0, netLifeRegenKnown: false, lifeLeechRate: 0 },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(swapUnknownRegen.comparable, false)
  assert.equal(swapUnknownRegen.healthDelta, null)
  assert.equal(swapUnknownRegen.tradeoffs.some(t => t.code === 'REGEN_DROP'), false, 'netLifeRegenKnown=false 占位 0 绝不可输出 320->0 净秒回下降代价')
  const uiUnknownRegen = formatSwapHealthDisplay(swapUnknownRegen)
  assert.equal(uiUnknownRegen.badgeText, '健康分不可比')
  assert.equal(uiUnknownRegen.riskLines.some(r => r.text.includes('320/s → 0/s')), false)

  // Unknown netLifeRegen=0 with no positive leech -> recovery pillar marks primaryRecovery as unknown (not RECOVERY_WEAK)
  const unknownRecEval = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { netLifeRegen: 0, netLifeRegenKnown: false, lifeLeechRate: 0, netEsRegen: 0, netEsRegenKnown: false, esLeechRate: 0, energyShieldRecharge: 0 }
  }), { scenario: 'pinnacle' })
  assert.equal(unknownRecEval.subItemStatuses.primaryRecovery, 'unknown')
  assert.equal(unknownRecEval.defects.some(d => d.code === 'RECOVERY_WEAK'), false)

  // Effective zero netLifeRegen=0 (known=true) with 0 leech -> MUST still flag RECOVERY_WEAK!
  const zeroRecEval = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { netLifeRegen: 0, netLifeRegenKnown: true, lifeLeechRate: 0, netEsRegen: 0, netEsRegenKnown: true, esLeechRate: 0, energyShieldRecharge: 0 }
  }), { scenario: 'pinnacle' })
  assert.equal(zeroRecEval.subItemStatuses.primaryRecovery, 'applicable')
  assert.ok(zeroRecEval.defects.some(d => d.code === 'RECOVERY_WEAK'))
})

test('GPT audit fix 3: MoM actual ratio & pool (0%/10%/40%), EB+MoM no double-count, old-online fallback, and live PoB 3.30 sharedMindOverMatter', { timeout: 120_000 }, async t => {
  // 3a. Unit math verification: exact ratio L * r / (1 - r) & zero ES double-count
  const mom0 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 1000, manaUnreserved: 2000, mindOverMatter: false, mindOverMatterPct: 0, mindOverMatterKnown: true, eldritchBattery: false }
  }), { scenario: 'pinnacle' })
  const mom10 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 1000, manaUnreserved: 2000, mindOverMatter: true, mindOverMatterPct: 10, mindOverMatterKnown: true, eldritchBattery: false }
  }), { scenario: 'pinnacle' })
  const mom40 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 1000, manaUnreserved: 2000, mindOverMatter: true, mindOverMatterPct: 40, mindOverMatterKnown: true, eldritchBattery: false }
  }), { scenario: 'pinnacle' })

  assert.equal(mom0.defensivePoolBreakdown.momBufferPool, 0)
  // At 10%: min(2000, 4500 * 0.1/0.9 = 500) = 500 (NOT 4500 * 0.67 = 3015!); ES=1000 counted once in defensiveEsPool
  assert.equal(mom10.defensivePoolBreakdown.mindOverMatterPct, 10)
  assert.equal(mom10.defensivePoolBreakdown.momBufferPool, 500)
  assert.equal(mom10.defensivePoolBreakdown.defensiveEsPool, 1000)
  // At 40%: min(2000, 4500 * 0.4/0.6 = 3000) = 2000 (capped by available unreserved mana, NOT double-counting ES!)
  assert.equal(mom40.defensivePoolBreakdown.mindOverMatterPct, 40)
  assert.equal(mom40.defensivePoolBreakdown.momBufferPool, 2000)
  assert.equal(mom40.defensivePoolBreakdown.defensiveEsPool, 1000)
  assert.ok(mom40.defensivePoolBreakdown.primaryPool > mom10.defensivePoolBreakdown.primaryPool)
  assert.ok(mom10.defensivePoolBreakdown.primaryPool > mom0.defensivePoolBreakdown.primaryPool)

  // 3b. EB + MoM: defensiveEsPool = 0, availableMomResource = mana(500) + ES(1800) = 2300, capped by L * r / (1 - r)
  const ebMom10 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 1800, manaUnreserved: 500, mindOverMatter: true, mindOverMatterPct: 10, mindOverMatterKnown: true, eldritchBattery: true }
  }), { scenario: 'pinnacle' })
  const ebMom40 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 1800, manaUnreserved: 500, mindOverMatter: true, mindOverMatterPct: 40, mindOverMatterKnown: true, eldritchBattery: true }
  }), { scenario: 'pinnacle' })
  assert.equal(ebMom10.defensivePoolBreakdown.defensiveEsPool, 0)
  assert.equal(ebMom10.defensivePoolBreakdown.momBufferPool, 500) // min(500+1800, 500) = 500
  assert.equal(ebMom40.defensivePoolBreakdown.defensiveEsPool, 0)
  assert.equal(ebMom40.defensivePoolBreakdown.momBufferPool, 2300) // min(500+1800, 3000) = 2300, zero double-count

  // 3c. Old-online fallback when mindOverMatterPct is absent: infers from chest mod 10% + keystone 40%
  const oldOnline10 = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { life: 4500, lifeUnreserved: 4500, energyShield: 0, manaUnreserved: 2000, eldritchBattery: false },
    slots: [
      { slotName: 'Body Armour', equipped: true, name: 'Test Chest', mods: ['10% of Damage is taken from Mana before Life'] }
    ]
  }), { scenario: 'pinnacle' })
  assert.equal(oldOnline10.defensivePoolBreakdown.mindOverMatterPct, 10)
  assert.equal(oldOnline10.defensivePoolBreakdown.momBufferPool, 500)

  // 3d. Live Headless PoB 3.30 verification: synthetic Fireball + 0% / 10% / 40% DamageTakenFromManaBeforeLife chest
  const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
  const pobDir = fs.existsSync(cfgPath) ? resolvePobPortableDir(JSON.parse(fs.readFileSync(cfgPath, 'utf8'))) : ''
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 PoB 3.30 MoM 联测')
    return
  }
  const makeFireballXml = (chestModLine = '') => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    '\t<Build level="90" targetVersion="3_0" className="Witch" ascendClassName="Elementalist" mainSocketGroup="1"/>',
    '\t<Tree activeSpec="1"><Spec classId="3" ascendClassId="2" nodes="54447,57226,57283,61981" treeVersion="3_30"><Sockets/></Spec></Tree>',
    `\t<Items activeItemSet="1"><Item id="1">\nRarity: RARE\nMoM Test Chest\nSimple Robe\nImplicits: 0\n+120 to maximum Life\n+400 to maximum Mana\n${chestModLine}\n</Item><ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet></Items>`,
    '\t<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill></SkillSet></Skills>',
    '\t<Config activeConfigSet="1"><ConfigSet id="1"/></Config>',
    '</PathOfBuilding>'
  ].join('\n')

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  try {
    const snap0 = await runtime.call('loadBuildXml', { xml: makeFireballXml(''), mainSocketGroup: 1 })
    const snap10 = await runtime.call('loadBuildXml', { xml: makeFireballXml('10% of Damage is taken from Mana before Life'), mainSocketGroup: 1 })
    const snap40 = await runtime.call('loadBuildXml', { xml: makeFireballXml('40% of Damage is taken from Mana before Life'), mainSocketGroup: 1 })

    assert.equal(snap0.metrics.mindOverMatterKnown, true)
    assert.equal(snap0.metrics.mindOverMatter, false)
    assert.equal(snap0.metrics.mindOverMatterPct, 0)

    assert.equal(snap10.metrics.mindOverMatterKnown, true)
    assert.equal(snap10.metrics.mindOverMatter, true)
    assert.equal(snap10.metrics.mindOverMatterPct, 10)

    assert.equal(snap40.metrics.mindOverMatterKnown, true)
    assert.equal(snap40.metrics.mindOverMatter, true)
    assert.equal(snap40.metrics.mindOverMatterPct, 40)

    assert.ok(snap10.metrics.physMaxHit > snap0.metrics.physMaxHit, `10% MoM 物理一击线应高于 0%: ${snap0.metrics.physMaxHit} -> ${snap10.metrics.physMaxHit}`)
    assert.ok(snap40.metrics.physMaxHit > snap10.metrics.physMaxHit, `40% MoM 物理一击线应高于 10%: ${snap10.metrics.physMaxHit} -> ${snap40.metrics.physMaxHit}`)

    const ev0 = evaluateBuildHealth(snap0, { scenario: 'pinnacle' })
    const ev10 = evaluateBuildHealth(snap10, { scenario: 'pinnacle' })
    const ev40 = evaluateBuildHealth(snap40, { scenario: 'pinnacle' })
    assert.equal(ev0.defensivePoolBreakdown.momBufferPool, 0)
    assert.ok(ev10.defensivePoolBreakdown.momBufferPool > 0, '真实 PoB 3.30 10% MoM 应产出正数缓冲池')
    assert.ok(ev40.defensivePoolBreakdown.momBufferPool > ev10.defensivePoolBreakdown.momBufferPool, '真实 PoB 3.30 40% MoM 缓冲池应高于 10%')
    assert.ok(ev40.healthScoreExact >= ev10.healthScoreExact - 1e-9)
    assert.ok(ev10.healthScoreExact >= ev0.healthScoreExact - 1e-9)
  } finally {
    await runtime.dispose()
  }
})

test('v2.4 boundaries: Lua authoritative skill types & unknown vs numeric 0 flags, attributes, and level stages', () => {
  // 1. Lua isAttackSkill / isSpellSkill override skill name heuristics
  const tornadoAsSpell = evaluateBuildHealth(makeHealthySnapshot({
    summary: { mainSkillName: 'Tornado Shot' },
    metrics: { isAttackSkill: false, isSpellSkill: true, hitChance: 60, hitChanceKnown: true }
  }), { scenario: 'pinnacle' })
  assert.equal(tornadoAsSpell.blockers.some(b => b.code === 'HIT_CHANCE_LOW'), false, 'Lua 显式 isAttackSkill=false 时不应误判攻击命中缺陷')

  // 2. hitChanceKnown=false treated as unknown (not fabricated 100%, not penalized as 0%)
  const unknownHit = evaluateBuildHealth(makeHealthySnapshot({
    summary: { mainSkillName: 'Lightning Arrow' },
    metrics: { isAttackSkill: true, isSpellSkill: false, hitChance: 0, hitChanceKnown: false }
  }), { scenario: 'pinnacle' })
  assert.ok(unknownHit.unknowns.some(u => u.code === 'HIT_MODEL_UNVERIFIED'))
  assert.equal(unknownHit.defects.some(d => d.code === 'HIT_CHANCE_LOW'), false)

  // 3. hitChanceKnown=true, hitChance=0 treated as real 0% defect
  const zeroHit = evaluateBuildHealth(makeHealthySnapshot({
    summary: { mainSkillName: 'Lightning Arrow' },
    metrics: { isAttackSkill: true, isSpellSkill: false, hitChance: 0, hitChanceKnown: true }
  }), { scenario: 'pinnacle' })
  assert.ok(zeroHit.defects.some(d => d.code === 'HIT_CHANCE_LOW') || zeroHit.blockers.some(b => b.code === 'HIT_CHANCE_LOW'))

  // 4. Unknown -> known hitChance swap must be incomparable (no fake drop)
  const snapHitUnknown = makeHealthySnapshot({
    summary: { mainSkillName: 'Lightning Arrow' },
    metrics: { isAttackSkill: true, isSpellSkill: false, hitChance: 100, hitChanceKnown: false }
  })
  const swapHit = evaluateSwapHealthImpact(
    snapHitUnknown,
    snapHitUnknown.metrics,
    { ...snapHitUnknown.metrics, hitChance: 1, hitChanceKnown: true },
    {},
    { scenario: 'pinnacle' }
  )
  assert.equal(swapHit.comparable, false)
  assert.equal(swapHit.healthDelta, null)

  // 5. manaUnreservedKnown=false must not fabricate SKILL_UNCASTABLE blocker when numeric is 0
  const unknownMana = evaluateBuildHealth(makeHealthySnapshot({
    metrics: { manaUnreserved: 0, effectiveCastPool: 0, manaCost: 22, manaUnreservedKnown: false }
  }), { scenario: 'pinnacle' })
  assert.equal(unknownMana.blockers.some(b => b.code === 'SKILL_UNCASTABLE' || b.code === 'MANA_OVER_RESERVED'), false)

  // 6. Level boundaries 67/68, 79/80, 82/83, 91/92, 100
  const stageOf = (level, scenario = 'mapping') =>
    evaluateBuildHealth(makeHealthySnapshot({ summary: { level } }), { scenario }).stage
  assert.equal(stageOf(67, 'mapping'), 'campaign')
  assert.equal(stageOf(68, 'mapping'), 'early_maps')
  assert.equal(stageOf(79, 'mapping'), 'early_maps')
  assert.equal(stageOf(80, 'mapping'), 'early_maps')
  assert.equal(stageOf(82, 'mapping'), 'early_maps')
  assert.equal(stageOf(83, 'mapping'), 'red_maps')
  assert.equal(stageOf(91, 'mapping'), 'red_maps')
  assert.equal(stageOf(92, 'pinnacle'), 'endgame')
  assert.equal(stageOf(100, 'pinnacle'), 'endgame')
})

test('UI formatter swapHealthDisplay enforces no fake delta on incomparable & graceful fallback for legacy cache', () => {
  // Legacy card without swapHealthImpact
  assert.equal(formatSwapHealthDisplay({ id: 'old-card' }), null)
  assert.equal(formatHealthPillarSummary(null), null)

  // Comparable positive card
  const pos = formatSwapHealthDisplay({
    swapHealthImpact: {
      comparable: true,
      healthDelta: 3.4,
      beforeScore: 81.2,
      afterScore: 84.6,
      rawBeforeScore: 81.2,
      rawAfterScore: 84.6,
      pillarDeltas: { survival: 5.0, recovery: 0, resource: 0, offense: 1.2 },
      newBlockers: [],
      resolvedBlockers: [{ code: 'RES_UNCAP', title: '元素抗性未满' }],
      unverifiedBeforeBlockers: [],
      tradeoffs: [],
      incomparableReasons: []
    }
  })
  assert.equal(pos.comparable, true)
  assert.equal(pos.badgeText, '健康 +3.4')
  assert.equal(pos.badgeTone, 'up')
  assert.ok(pos.riskLines.some(r => r.tone === 'ok' && r.text.includes('元素抗性未满')))

  // Incomparable card with newly exposed blocker -> NEVER shows numeric delta in badgeText, ALWAYS surfaces risk!
  const inc = formatSwapHealthDisplay({
    swapHealthImpact: {
      comparable: false,
      healthDelta: null,
      beforeScore: null,
      afterScore: null,
      rawBeforeScore: 79.9,
      rawAfterScore: 55.9,
      newBlockers: [{ code: 'SELF_BURN_UNCOVERED', title: '正火自焚无法覆盖', detail: '净秒回 -900' }],
      resolvedBlockers: [],
      unverifiedBeforeBlockers: [],
      tradeoffs: [],
      incomparableReasons: ['净生命秒回缺失变化']
    }
  })
  assert.equal(inc.comparable, false)
  assert.equal(inc.badgeText, '健康分不可比')
  assert.equal(/[+-]\d/.test(inc.badgeText), false, '不可比时徽章绝不可展示虚假数字分差')
  assert.equal(inc.badgeTone, 'down')
  assert.ok(inc.tooltip.includes('79.9'))
  assert.ok(inc.tooltip.includes('55.9'))
  assert.ok(inc.riskLines.some(r => r.tone === 'danger' && r.text.includes('正火自焚无法覆盖')))
})

// ===========================================================================
// 2. Strict Ranking Invariance across dps / balanced / ehp x max_upgrade / value_per_divine
//    Covering: single-item, batch, local optimizers, tradeAdvisor, simulated-online, old cache
// ===========================================================================
test('Ranking invariance: healthScore & swapHealthImpact NEVER alter candidate set or order across 3 objectives x 2 sort modes', async () => {
  const snapshot = makeHealthySnapshot({
    metrics: {
      primaryDps: 3_000_000,
      ehp: 80_000,
      fireRes: 75,
      fireResOverCap: 30,
      coldRes: 75,
      coldResOverCap: 30,
      lightningRes: 75,
      lightningResOverCap: 30,
      chaosRes: 40,
      spellSuppressionChance: 92,
      netLifeRegen: 250,
      netLifeRegenKnown: true
    }
  })

  // Construct 5 trade listings with DELIBERATELY conflicting healthScore vs DPS/EHP ranking:
  // - item A: +14% DPS, +1% EHP, drops suppression 92->84 (health drops) - 5D
  // - item B: +8% DPS, +12% EHP, raises suppression 92->100 (health rises strongly) - 10D
  // - item C: +5% DPS, +2% EHP, incomparable (missing netLifeRegen after!) - 1D (highest valuePerDivine!)
  // - item D: +1% DPS, +18% EHP, lowers overcap slightly - 4D
  // - item E: +20% DPS, breaks fireRes 75->60 (hard constraint intercepted!) - 2D
  const makeListingRecord = (id, name, priceDivine, modLine) => ({
    listingId: id,
    sourceKind: 'rare',
    routeKey: 'weighted_main',
    queryId: 'q-test',
    entry: {
      id,
      listing: {
        price: { amount: priceDivine, currency: 'divine' },
        account: { name: `seller_${id}` }
      },
      item: {
        name,
        typeLine: 'Coral Ring',
        baseType: 'Coral Ring',
        rarity: 'Rare',
        frameType: 2,
        ilvl: 84,
        corrupted: true, // keep craft simulation off so 1:1 listing outcomes are exact
        explicitMods: [modLine]
      }
    }
  })

  const listingRecords = [
    makeListingRecord('list-A', 'Ring A', 5, '+50 to maximum Life'),
    makeListingRecord('list-B', 'Ring B', 10, '+80 to maximum Life'),
    makeListingRecord('list-C', 'Ring C', 1, '+40 to maximum Life'),
    makeListingRecord('list-D', 'Ring D', 4, '+90 to maximum Life'),
    makeListingRecord('list-E', 'Ring E', 2, '+30 to maximum Life')
  ]

  const outcomeByListingId = {
    'list-A': {
      before: snapshot.metrics,
      after: { ...snapshot.metrics, primaryDps: 3_420_000, ehp: 80_800, spellSuppressionChance: 84 },
      delta: { dpsPct: 14, ehpPct: 1, lifeDiff: 0, esDiff: 0 }
    },
    'list-B': {
      before: snapshot.metrics,
      after: { ...snapshot.metrics, primaryDps: 3_240_000, ehp: 89_600, spellSuppressionChance: 100 },
      delta: { dpsPct: 8, ehpPct: 12, lifeDiff: 80, esDiff: 0 }
    },
    'list-C': {
      before: snapshot.metrics,
      after: (() => {
        const m = { ...snapshot.metrics, primaryDps: 3_150_000, ehp: 81_600 }
        delete m.netLifeRegen
        delete m.netLifeRegenKnown
        return m
      })(),
      delta: { dpsPct: 5, ehpPct: 2, lifeDiff: 0, esDiff: 0 }
    },
    'list-D': {
      before: snapshot.metrics,
      after: { ...snapshot.metrics, primaryDps: 3_030_000, ehp: 94_400, fireResOverCap: 5 },
      delta: { dpsPct: 1, ehpPct: 18, lifeDiff: 90, esDiff: 0 }
    },
    'list-E': {
      before: snapshot.metrics,
      after: { ...snapshot.metrics, primaryDps: 3_600_000, ehp: 78_000, fireRes: 60, fireResOverCap: 0 },
      delta: { dpsPct: 20, ehpPct: -2.5, lifeDiff: 0, esDiff: 0 }
    }
  }

  const makeMockRuntime = (mode = 'local') => {
    const evalCandidates = async (params) => ({
      results: (params.candidates || []).map(c => {
        const baseId = String(c.id).split('::')[0]
        const o = outcomeByListingId[baseId]
        return { id: c.id, ok: true, before: o.before, after: o.after, delta: o.delta }
      })
    })
    if (mode === 'online') {
      return {
        mode: 'online',
        evaluateCandidateItems: evalCandidates
      }
    }
    return {
      mode: 'local',
      call: async (method, params) => {
        if (method === 'evaluateCandidateItems') return evalCandidates(params)
        if (method === 'optimizeGems') {
          return {
            upgrades: [
              { kind: 'level21', groupIndex: 1, gemIndex: 1, fromGem: 'Arc', toGem: 'Arc', fromLevel: 20, fromQuality: 20, toLevel: 21, toQuality: 20, before: snapshot.metrics, after: { ...snapshot.metrics, primaryDps: 3_300_000, spellSuppressionChance: 84 }, delta: { dpsPct: 10, ehpPct: 0 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 1, level: 21, quality: 20 } },
              { kind: 'quality20', groupIndex: 1, gemIndex: 2, fromGem: 'Added Lightning Damage Support', toGem: 'Added Lightning Damage Support', fromLevel: 20, fromQuality: 0, toLevel: 20, toQuality: 20, before: snapshot.metrics, after: { ...snapshot.metrics, primaryDps: 3_120_000, spellSuppressionChance: 100 }, delta: { dpsPct: 4, ehpPct: 6 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, level: 20, quality: 20 } }
            ],
            replacements: []
          }
        }
        if (method === 'optimizeAnoints') {
          return {
            currentAnoint: 'Charisma',
            candidates: [
              { nodeId: 1001, nodeName: 'Whispers of Doom', recipe: ['GoldenOil', 'GoldenOil', 'GoldenOil'], before: snapshot.metrics, after: { ...snapshot.metrics, primaryDps: 3_360_000, spellSuppressionChance: 84 }, delta: { dpsPct: 12, ehpPct: 0 }, patch: { type: 'setAnoint', nodeName: 'Whispers of Doom' } },
              { nodeId: 1002, nodeName: 'Soul of Steel', recipe: ['ClearOil', 'SepiaOil', 'AmberOil'], before: snapshot.metrics, after: { ...snapshot.metrics, primaryDps: 3_060_000, ehp: 88_800, spellSuppressionChance: 100 }, delta: { dpsPct: 2, ehpPct: 11 }, patch: { type: 'setAnoint', nodeName: 'Soul of Steel' } }
            ]
          }
        }
        if (method === 'optimizePassives') {
          return { items: [], bestNextNodes: [] }
        }
        return {}
      }
    }
  }

  const objectives = ['dps', 'balanced', 'ehp']
  const sortModes = ['max_upgrade', 'value_per_divine']

  // Expected pure mathematical order per objective x sortMode (derived strictly from dpsPct, ehpPct, priceDivine):
  // objective weights: dps=(0.85, 0.15), balanced=(0.6, 0.4), ehp=(0.2, 0.8)
  // list-A (5D):  dps=12.05, bal=8.8,  ehp=3.6
  // list-B (10D): dps=8.6,   bal=9.6,  ehp=11.2
  // list-C (1D):  dps=4.55,  bal=3.8,  ehp=2.6
  // list-D (4D):  dps=3.55,  bal=7.8,  ehp=14.6
  // list-E (2D):  intercepted (fireRes 60 < 75)
  const expectedOrder = {
    'dps:max_upgrade': ['trade:Ring 1:list-A', 'trade:Ring 1:list-B', 'trade:Ring 1:list-C', 'trade:Ring 1:list-D'],
    'dps:value_per_divine': ['trade:Ring 1:list-C', 'trade:Ring 1:list-A', 'trade:Ring 1:list-B', 'trade:Ring 1:list-D'],
    'balanced:max_upgrade': ['trade:Ring 1:list-B', 'trade:Ring 1:list-A', 'trade:Ring 1:list-D', 'trade:Ring 1:list-C'],
    'balanced:value_per_divine': ['trade:Ring 1:list-C', 'trade:Ring 1:list-D', 'trade:Ring 1:list-A', 'trade:Ring 1:list-B'],
    'ehp:max_upgrade': ['trade:Ring 1:list-D', 'trade:Ring 1:list-B', 'trade:Ring 1:list-A', 'trade:Ring 1:list-C'],
    'ehp:value_per_divine': ['trade:Ring 1:list-D', 'trade:Ring 1:list-C', 'trade:Ring 1:list-B', 'trade:Ring 1:list-A']
  }

  const advisor = new TradeAdvisor({
    tradeClient: null,
    priceCheckService: null,
    server: { id: 'international', language: 'en' }
  })
  const baseDiag = runDiagnostics(snapshot, { scenario: 'pinnacle' })

  for (const mode of ['local', 'online']) {
    for (const objective of objectives) {
      for (const sortMode of sortModes) {
        const preferences = { ...createDefaultAdvisorPreferences(), objective, sortMode, budgetDivine: 20 }
        const session = {
          effectiveXml: '<PathOfBuilding/>',
          snapshot,
          diagnostics: baseDiag,
          preferences,
          smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
          league: 'TestLeague'
        }

        // Single-item evaluation check
        const singleRes = await advisor.evaluateListingBatch({
          runtime: makeMockRuntime(mode),
          session,
          slotName: 'Ring 1',
          slotInfo: snapshot.slots[1],
          slotWeightEntry: { slotName: 'Ring 1', slotGap: null },
          listingRecords: [listingRecords[0]],
          dcRate: 150
        })
        assert.deepEqual(singleRes.recommended.map(c => c.id), ['trade:Ring 1:list-A'])
        assert.equal(singleRes.recommended[0].swapHealthImpact?.comparable, true)

        // Batch evaluation check
        const res = await advisor.evaluateListingBatch({
          runtime: makeMockRuntime(mode),
          session,
          slotName: 'Ring 1',
          slotInfo: snapshot.slots[1],
          slotWeightEntry: { slotName: 'Ring 1', slotGap: null },
          listingRecords,
          dcRate: 150
        })

        // 1. Exact candidate set & order match pure ranking formula (via sortTradeCandidates as in scanSlot)
        const sortedRecommended = sortTradeCandidates(res.recommended, sortMode)
        const recIds = sortedRecommended.map(c => c.id)
        const intIds = res.intercepted.map(c => c.id)
        assert.deepEqual(
          recIds,
          expectedOrder[`${objective}:${sortMode}`],
          `${mode} ${objective}/${sortMode} 排序必须严格不受 healthScore 影响`
        )
        assert.deepEqual(intIds, ['trade:Ring 1:list-E'])

        // 2. Read-only swapHealthImpact IS attached and accurate (including incomparable list-C & intercepted list-E)
        const cardA = sortedRecommended.find(c => c.id === 'trade:Ring 1:list-A')
        const cardB = sortedRecommended.find(c => c.id === 'trade:Ring 1:list-B')
        const cardC = sortedRecommended.find(c => c.id === 'trade:Ring 1:list-C')
        const cardE = res.intercepted[0]
        assert.equal(cardA.swapHealthImpact.comparable, true)
        assert.ok(cardB.swapHealthImpact.healthDelta > cardA.swapHealthImpact.healthDelta)
        assert.equal(cardC.swapHealthImpact.comparable, false)
        assert.equal(cardC.swapHealthImpact.healthDelta, null)
        assert.ok(cardE.swapHealthImpact.newBlockers.some(b => b.code === 'ELE_RES_BELOW_75'))

        // 3. Adversarial check: violently mutating swapHealthImpact cannot change sortTradeCandidates or compareCardsBySortMode
        const mutated = sortedRecommended.map((c, idx) => ({
          ...c,
          swapHealthImpact: {
            comparable: idx % 2 === 0,
            healthDelta: idx % 2 === 0 ? (idx === 0 ? -99 : 99) : null,
            newBlockers: idx === 0 ? [{ code: 'FAKE', title: 'FAKE' }] : []
          }
        }))
        const resortedTrade = sortTradeCandidates(mutated, sortMode).map(c => c.id)
        const resortedShared = [...mutated].sort((a, b) => compareCardsBySortMode(a, b, sortMode)).map(c => c.id)
        assert.deepEqual(resortedTrade, recIds)
        assert.deepEqual(resortedShared, recIds)
      }
    }
  }

  // Local optimizers + buildTopPriorityActions invariance across all 6 combinations
  for (const objective of objectives) {
    const localOpt = await runLocalOptimizers(makeMockRuntime('local'), snapshot, { objective })
    const allCards = [...localOpt.gems, ...localOpt.anoints.items]
    assert.ok(allCards.length >= 4)
    assert.ok(allCards.every(c => c.swapHealthImpact && typeof c.swapHealthImpact.comparable === 'boolean'))

    for (const sortMode of sortModes) {
      const strippedCards = allCards.map(({ swapHealthImpact: _drop, ...rest }) => rest)
      const withReport = {
        snapshot,
        diagnostics: { criticalCount: 0, warningCount: 0, findings: [] },
        overview: allCards,
        localOptimizations: localOpt
      }
      const withoutReport = {
        snapshot,
        diagnostics: { criticalCount: 0, warningCount: 0, findings: [] },
        overview: strippedCards,
        localOptimizations: {
          ...localOpt,
          gems: localOpt.gems.map(({ swapHealthImpact: _drop, ...rest }) => rest),
          anoints: {
            ...localOpt.anoints,
            items: localOpt.anoints.items.map(({ swapHealthImpact: _drop, ...rest }) => rest)
          }
        }
      }
      const topWith = buildTopPriorityActions(withReport, 3, { sortMode }).map(x => x.id)
      const topWithout = buildTopPriorityActions(withoutReport, 3, { sortMode }).map(x => x.id)
      assert.deepEqual(topWith, topWithout, `Top 3 (${objective}/${sortMode}) 绝不可因 swapHealthImpact 改变`)

      const groupedWith = groupRecommendations(allCards, { sortMode }).map(g => g.primary.id)
      const groupedWithout = groupRecommendations(strippedCards, { sortMode }).map(g => g.primary.id)
      assert.deepEqual(groupedWith, groupedWithout)
    }
  }
})

test('Old cached session restore upgrades diagnostics to v2.4 while preserving existing recommendations order', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-v24-cache-'))
  try {
    const snapshot = makeHealthySnapshot()
    const cachedCards = [
      { id: 'trade:Ring 1:1', category: 'trade', slotName: 'Ring 1', title: 'Old Card 1', delta: { dpsPct: 9, ehpPct: 2 }, score: 6.2, effectiveScore: 6.2, priceDivine: 3, valuePerDivine: 2.06, passed: true, violations: [], warnings: [] },
      { id: 'trade:Ring 1:2', category: 'trade', slotName: 'Ring 1', title: 'Old Card 2', delta: { dpsPct: 4, ehpPct: 5 }, score: 4.4, effectiveScore: 4.4, priceDivine: 1, valuePerDivine: 4.4, passed: true, violations: [], warnings: [] }
    ]
    const oldSession = {
      schemaVersion: 2,
      savedAt: '2026-12-01T00:00:00.000Z',
      session: {
        id: 'legacy-v1-cache',
        effectiveXml: '<PathOfBuilding/>',
        preferences: createDefaultAdvisorPreferences(),
        smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
        snapshot,
        diagnostics: { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] },
        localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] },
        tradeResultsBySlot: {
          'Ring 1': {
            slotName: 'Ring 1',
            recommended: cachedCards,
            intercepted: []
          }
        }
      },
      characterProfiles: {}
    }
    fs.writeFileSync(path.join(tmpDir, 'pob-advisor-session.international.json'), JSON.stringify(oldSession))
    const svc = new PobAdvisorService({
      pobExport: null,
      pobLauncher: null,
      tradeClient: null,
      priceCheckService: null,
      auth: null,
      userData: tmpDir,
      server: { id: 'international', label: '国际服', language: 'en' }
    })
    try {
      await svc.restorePersistedSessionIfNeeded()
      assert.equal(svc.session.diagnostics.healthModel?.modelVersion, MODEL_VERSION)
      assert.deepEqual(
        svc.session.tradeResultsBySlot['Ring 1'].recommended.map(c => c.id),
        ['trade:Ring 1:1', 'trade:Ring 1:2']
      )
      // Old cached cards without swapHealthImpact render cleanly (null)
      assert.equal(formatSwapHealthDisplay(svc.session.tradeResultsBySlot['Ring 1'].recommended[0]), null)
    } finally {
      svc.dispose()
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('GPT round-2 fix 1: unknown before mana MUST NOT mask confirmed infeasible after state (preserving true unknown, exceptions, and deficit improvement)', async () => {
  const baseSnap = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Arc' },
    metrics: {
      isAttackSkill: false,
      isSpellSkill: true,
      manaUnreserved: 0,
      effectiveCastPool: 0,
      manaUnreservedKnown: false,
      manaCost: 22
    }
  })

  // 1a. Direct constraintGuard: unknown before (0) -> confirmed over-reserved after (-20, cost 22) MUST block with MANA_OVER_RESERVED
  const overResCheck = evaluateConstraints({
    before: baseSnap.metrics,
    after: { ...baseSnap.metrics, manaUnreserved: -20, effectiveCastPool: -20, manaUnreservedKnown: true, manaCost: 22 },
    delta: { dpsPct: 25, ehpPct: 10 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(overResCheck.passed, false)
  assert.ok(overResCheck.violations.some(v => v.code === 'MANA_OVER_RESERVED'))

  // 1b. Unknown before -> confirmed insufficient cast pool (10 < 22) MUST block with MANA_INSUFFICIENT
  const insuffCheck = evaluateConstraints({
    before: baseSnap.metrics,
    after: { ...baseSnap.metrics, manaUnreserved: 10, effectiveCastPool: 10, manaUnreservedKnown: true, manaCost: 22 },
    delta: { dpsPct: 12, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(insuffCheck.passed, false)
  assert.ok(insuffCheck.violations.some(v => v.code === 'MANA_INSUFFICIENT'))

  // 1c. True unknown after -> NOT falsely blocked, emits warning
  const trueUnknownAfter = evaluateConstraints({
    before: { ...baseSnap.metrics, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true },
    after: { ...baseSnap.metrics, manaUnreserved: 0, effectiveCastPool: 0, manaUnreservedKnown: false, manaCost: 22 },
    delta: { dpsPct: 12, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(trueUnknownAfter.passed, true)
  assert.ok(trueUnknownAfter.warnings.some(w => w.includes('未保留魔力字段缺失')))

  // 1d. Legal exceptions: Blood Magic / Eldritch Battery with sufficient ES / 0 manaCost MUST pass
  for (const { beforePatch, afterPatch } of [
    {
      beforePatch: { bloodMagic: true, allocatedKeystones: ['Blood Magic'] },
      afterPatch: { bloodMagic: true, allocatedKeystones: ['Blood Magic'], manaUnreserved: -20, effectiveCastPool: -20, manaUnreservedKnown: true, manaCost: 22 }
    },
    {
      beforePatch: { eldritchBattery: true, allocatedKeystones: ['Eldritch Battery'], energyShield: 500 },
      afterPatch: { eldritchBattery: true, allocatedKeystones: ['Eldritch Battery'], energyShield: 600, manaUnreserved: 0, effectiveCastPool: 600, manaUnreservedKnown: true, manaCost: 22 }
    },
    {
      beforePatch: {},
      afterPatch: { manaUnreserved: 0, effectiveCastPool: 0, manaUnreservedKnown: true, manaCost: 0, maxActiveSkillManaCost: 0 }
    }
  ]) {
    const okCheck = evaluateConstraints({
      before: { ...baseSnap.metrics, ...beforePatch },
      after: { ...baseSnap.metrics, ...afterPatch },
      delta: { dpsPct: 10, ehpPct: 5 },
      isTradeUpgrade: true,
      options: { snapshot: baseSnap },
      preferences: { objective: 'balanced' }
    })
    assert.equal(okCheck.passed, true)
  }

  // 1e. Existing deficit improvement semantics preserved: -50 -> -20 and (10 -> 18 for cost 22) MUST pass; worsening (10 -> 5) MUST block
  const improvedOverRes = evaluateConstraints({
    before: { ...baseSnap.metrics, manaUnreserved: -50, effectiveCastPool: -50, manaUnreservedKnown: true, manaCost: 22 },
    after: { ...baseSnap.metrics, manaUnreserved: -20, effectiveCastPool: -20, manaUnreservedKnown: true, manaCost: 22 },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(improvedOverRes.passed, true)

  const improvedCastPool = evaluateConstraints({
    before: { ...baseSnap.metrics, manaUnreserved: 10, effectiveCastPool: 10, manaUnreservedKnown: true, manaCost: 22 },
    after: { ...baseSnap.metrics, manaUnreserved: 18, effectiveCastPool: 18, manaUnreservedKnown: true, manaCost: 22 },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(improvedCastPool.passed, true)

  const worsenedCastPool = evaluateConstraints({
    before: { ...baseSnap.metrics, manaUnreserved: 10, effectiveCastPool: 10, manaUnreservedKnown: true, manaCost: 22 },
    after: { ...baseSnap.metrics, manaUnreserved: 5, effectiveCastPool: 5, manaUnreservedKnown: true, manaCost: 22 },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: baseSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(worsenedCastPool.passed, false)
  assert.ok(worsenedCastPool.violations.some(v => v.code === 'MANA_INSUFFICIENT'))

  // 1f. Exact GPT online scanSlot scenario: balanced, budget 2D, two 1D rings (+25/+10 over-reserved vs +8/+8 safe)
  const makeEntry = (id, name) => ({
    id,
    listing: { price: { amount: 1, currency: 'divine' }, account: { name: `s_${id}` } },
    item: { name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true, explicitMods: ['+12% increased Cast Speed'] }
  })
  const advisor = new TradeAdvisor({
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search() { return { id: 'q-mana', total: 2, result: ['over-res-1d', 'safe-1d'] } },
      async fetch() { return { result: [makeEntry('over-res-1d', 'Over Reserved Ring'), makeEntry('safe-1d', 'Safe Ring')] } }
    },
    priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
    server: { id: 'international', label: '国际服', language: 'en' }
  })
  const scanRes = await advisor.scanSlot({
    runtime: {
      mode: 'online',
      async screenSlotUniques() { return { candidates: [] } },
      async evaluateCandidateItems(params) {
        return {
          results: params.candidates.map(c => c.id === 'over-res-1d'
            ? {
                id: c.id, ok: true,
                before: { ...baseSnap.metrics },
                after: { ...baseSnap.metrics, primaryDps: 5_625_000, ehp: 104_500, manaUnreserved: -20, effectiveCastPool: -20, manaUnreservedKnown: true, manaCost: 22 },
                delta: { dpsPct: 25, ehpPct: 10 }
              }
            : {
                id: c.id, ok: true,
                before: { ...baseSnap.metrics },
                after: { ...baseSnap.metrics, primaryDps: 4_860_000, ehp: 102_600, manaUnreserved: 95, effectiveCastPool: 95, manaUnreservedKnown: true, manaCost: 22 },
                delta: { dpsPct: 8, ehpPct: 8 }
              })
        }
      }
    },
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: runDiagnostics(baseSnap, { scenario: 'pinnacle' }),
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [{ slotName: 'Ring 1', itemType: 'Ring', statWeights: [], slotGap: null }], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })
  assert.deepEqual(scanRes.recommended.map(c => c.id), ['trade:Ring 1:safe-1d'])
  assert.deepEqual(scanRes.intercepted.map(c => c.id), ['trade:Ring 1:over-res-1d'])
  assert.ok(scanRes.intercepted[0].violations.some(v => v.code === 'MANA_OVER_RESERVED'))
})

test('GPT round-2 fix 2: full-cost + budget + sortMode variant selection (0.2D 50/D original vs 0.2267D craft 45.43/D; 1D budget forbids 1.0267D craft)', async () => {
  const baseSnap = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Arc' },
    metrics: { isAttackSkill: false, isSpellSkill: true, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40 }
  })
  const diag = runDiagnostics(baseSnap, { scenario: 'pinnacle' })

  const makeOpenSuffixRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name,
      typeLine: 'Coral Ring',
      baseType: 'Coral Ring',
      rarity: 'Rare',
      frameType: 2,
      ilvl: 84,
      corrupted: false,
      explicitMods: ['+70 to maximum Life', '+12% increased Cast Speed'],
      extended: {
        mods: {
          explicit: [
            { name: 'Virile', tier: 'P2', magnitudes: [{ hash: 'explicit.stat_3299347043', min: 70, max: 70 }] },
            { name: 'of Finesse', tier: 'S2', magnitudes: [{ hash: 'explicit.stat_2891184298', min: 12, max: 12 }] }
          ]
        },
        hashes: { explicit: [['explicit.stat_3299347043', [0]], ['explicit.stat_2891184298', [1]]] }
      }
    }
  })
  const makeCorruptedRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name,
      typeLine: 'Coral Ring',
      baseType: 'Coral Ring',
      rarity: 'Rare',
      frameType: 2,
      ilvl: 84,
      corrupted: true,
      explicitMods: ['+70 to maximum Life', '+11% increased Cast Speed']
    }
  })

  // 2a. Exact GPT value_per_divine counterexample (batch):
  //     item-A (0.2D open-suffix): original score 10.0 -> 50.0/D; craft (0.2267D, +4C at 150C/D) score 10.3 -> 45.43/D
  //     item-B (0.2D corrupted): score 9.9 -> 49.5/D
  //     In value_per_divine: item-A MUST keep unmodified 0.2D original (50.0/D) and beat item-B (49.5/D)!
  //     In max_upgrade: item-A MAY pick crafted variant (10.3 > 10.0, within 2D budget) and beat item-B (9.9)!
  const advisor = new TradeAdvisor({
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search() { return { id: 'q-craft-roi', total: 2, result: ['ring-02d-craftable', 'ring-02d-rival'] } },
      async fetch() { return { result: [makeOpenSuffixRingEntry('ring-02d-craftable', 'Craftable 0.2D Ring', 0.2), makeCorruptedRingEntry('ring-02d-rival', 'Rival 0.2D Ring', 0.2)] } }
    },
    priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
    server: { id: 'international', label: '国际服', language: 'en' }
  })
  const craftRuntime = {
    mode: 'local',
    async call(method, params) {
      if (method === 'screenSlotUniques') return { candidates: [] }
      if (method === 'evaluateCandidateItems') {
        return {
          results: params.candidates.map(c => {
            if (c.id === 'ring-02d-craftable') {
              return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10, ehpPct: 10 } } // balanced=10.0 -> 50.0/D
            }
            if (c.id.startsWith('ring-02d-craftable::craft::')) {
              return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10.3, ehpPct: 10.3 } } // balanced=10.3 -> 45.43/D at 0.2267D
            }
            return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 9.9, ehpPct: 9.9 } } // balanced=9.9 -> 49.5/D
          })
        }
      }
      throw new Error(`Unexpected method ${method}`)
    }
  }
  const slotWeightEntry = {
    slotName: 'Ring 1',
    itemType: 'Ring',
    slotGap: { fireResGap: 20, coldResGap: 0, lightningResGap: 0, totalEleResGap: 20 },
    statWeights: []
  }

  const roiScan = await advisor.scanSlot({
    runtime: craftRuntime,
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'value_per_divine', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })
  assert.deepEqual(roiScan.recommended.map(c => c.id), ['trade:Ring 1:ring-02d-craftable', 'trade:Ring 1:ring-02d-rival'])
  assert.equal(roiScan.recommended[0].hasCraftedUpgrade, false, '每 D 性价比模式下 0.2D 原件 (50/D) 绝不可被 0.2267D 做装 (45.43/D) 覆盖')
  assert.equal(roiScan.recommended[0].totalCostDivine, 0.2)
  assert.equal(roiScan.recommended[0].valuePerDivine, 50)
  assert.equal(roiScan.recommended[1].valuePerDivine, 49.5)

  const maxScan = await advisor.scanSlot({
    runtime: craftRuntime,
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })
  assert.deepEqual(maxScan.recommended.map(c => c.id), ['trade:Ring 1:ring-02d-craftable', 'trade:Ring 1:ring-02d-rival'])
  assert.equal(maxScan.recommended[0].hasCraftedUpgrade, true, '极限提升模式在预算内应选出更高收益做装变体 (10.3 > 10.0)')
  assert.ok(maxScan.recommended[0].craftingSteps.length > 0)
  assert.ok(maxScan.recommended[0].totalCostDivine > 0.2 && maxScan.recommended[0].totalCostDivine <= 2)

  // 2b. Exact GPT single-item 1D budget counterexample: 1D original + 0.0267D craft = 1.0267D > 1D MUST BE FORBIDDEN!
  const single1dAdvisor = new TradeAdvisor({
    tradeClient: { origin: 'https://www.pathofexile.com' },
    priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
    server: { id: 'international', label: '国际服', language: 'en' }
  })
  const singleRecord = [{
    entry: makeOpenSuffixRingEntry('single-1d', '1D Open Suffix Ring', 1),
    sourceKind: 'rare',
    routeKey: 'weighted_main',
    queryId: 'q-1d'
  }]
  // Subcase 1: 1D original passes (score 10), 1.0267D craft passes PoB (score 14) -> MUST keep 1D original (NOT 1.0267D)!
  const singleKeepBase = await single1dAdvisor.evaluateListingBatch({
    runtime: {
      mode: 'local',
      async call(_m, params) {
        return {
          results: params.candidates.map(c => c.id === 'single-1d'
            ? { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10, ehpPct: 10 } }
            : { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 14, ehpPct: 14 } })
        }
      }
    },
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 1 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    slotInfo: baseSnap.slots[1],
    slotWeightEntry,
    listingRecords: singleRecord,
    dcRate: 150
  })
  assert.equal(singleKeepBase.recommended.length, 1)
  assert.equal(singleKeepBase.recommended[0].hasCraftedUpgrade, false, '1D 预算下绝不可用 1.0267D 做装变体覆盖预算内 1D 原件')
  assert.equal(singleKeepBase.recommended[0].totalCostDivine, 1)
  assert.equal(singleKeepBase.recommended[0].craftingSteps.length, 0)

  // Subcase 2: 1D original fails fireRes, 1.0267D craft rescues fireRes -> MUST NOT enter recommended (OVER_BUDGET)!
  const singleOverBudgetRescue = await single1dAdvisor.evaluateListingBatch({
    runtime: {
      mode: 'local',
      async call(_m, params) {
        return {
          results: params.candidates.map(c => c.id === 'single-1d'
            ? { id: c.id, ok: true, before: baseSnap.metrics, after: { ...baseSnap.metrics, fireRes: 55 }, delta: { dpsPct: 10, ehpPct: 10 } }
            : { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 14, ehpPct: 14 } })
        }
      }
    },
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 1 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    slotInfo: baseSnap.slots[1],
    slotWeightEntry,
    listingRecords: singleRecord,
    dcRate: 150
  })
  assert.equal(singleOverBudgetRescue.recommended.length, 0, '1D 预算下 1.0267D 做装救活变体超预算，绝不可进入推荐列表')
  assert.equal(singleOverBudgetRescue.intercepted.length, 1)
  assert.ok(
    singleOverBudgetRescue.intercepted[0].violations.some(v => v.code === 'OVER_BUDGET' || v.code === 'RES_UNCAP')
  )

  // Verify direct pickBetterVariantOutcome consistency
  const origWrapped = {
    check: { passed: true, score: 10, effectiveScore: 10, violations: [] },
    variant: { variantId: 'base', craftingSteps: [] },
    totalCost: { totalCostDivine: 0.2 },
    valueMetrics: { totalCostDivine: 0.2, valuePerDivine: 50 }
  }
  const craftWrapped = {
    check: { passed: true, score: 10.3, effectiveScore: 10.3, violations: [] },
    variant: { variantId: 'bench_res', craftingSteps: [{ kind: 'bench_craft' }] },
    totalCost: { totalCostDivine: 0.2267 },
    valueMetrics: { totalCostDivine: 0.2267, valuePerDivine: 45.43 }
  }
  assert.equal(pickBetterVariantOutcome(origWrapped, craftWrapped, { sortMode: 'value_per_divine' }).variant.variantId, 'base')
  assert.equal(pickBetterVariantOutcome(origWrapped, craftWrapped, { sortMode: 'max_upgrade' }).variant.variantId, 'bench_res')
})

test('GPT round-2 fix 3 & 4: real scanSlot across 3 objectives x 2 sortModes x 2 budgets (2D/5D) with exact 90/10, 60/40, 25/75 contract + old-online Arc & unknown skill hit semantics', async () => {
  // Old online Arc snapshot: omits isAttackSkill / isSpellSkill, has trustworthy mainSkillName='Arc'
  const oldOnlineArc = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Arc' },
    metrics: {
      fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40,
      hitChance: 100, hitChanceKnown: true,
      manaUnreserved: 0, effectiveCastPool: 0, manaUnreservedKnown: false, manaCost: 22
    },
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Arc', level: 20, quality: 20, enabled: true }] }]
  })
  delete oldOnlineArc.metrics.isAttackSkill
  delete oldOnlineArc.metrics.isSpellSkill
  delete oldOnlineArc.metrics.isMinionSkill

  // 4a. Old online Arc missing skill booleans: hitChance 100->65 MUST NOT trigger HIT_UNCAP or diagnostics hit finding
  const arcDiag = runDiagnostics(oldOnlineArc, { scenario: 'pinnacle' })
  assert.equal(arcDiag.findings.some(f => f.title.includes('命中率')), false)
  const arcHitDropCheck = evaluateConstraints({
    before: oldOnlineArc.metrics,
    after: { ...oldOnlineArc.metrics, hitChance: 65, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: oldOnlineArc },
    preferences: { objective: 'balanced' }
  })
  assert.equal(arcHitDropCheck.passed, true, '旧在线 Arc 缺 isAttackSkill 时命中 100->65 绝不可误报 HIT_UNCAP')
  assert.equal(arcHitDropCheck.violations.some(v => v.code === 'HIT_UNCAP'), false)
  assert.equal(arcHitDropCheck.warnings.some(w => w.includes('命中率')), false)

  // 4b. Unlisted / unknown skill missing skill booleans: MUST NOT fabricate attack (HIT_UNCAP) OR assert spell!
  const unknownSkillSnap = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Unlisted Custom Skill' },
    metrics: { hitChance: 100, hitChanceKnown: true },
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Unlisted Custom Skill', level: 20, quality: 20, enabled: true }] }]
  })
  delete unknownSkillSnap.metrics.isAttackSkill
  delete unknownSkillSnap.metrics.isSpellSkill
  delete unknownSkillSnap.metrics.isMinionSkill
  const unknownSkillDiag = runDiagnostics(unknownSkillSnap, { scenario: 'pinnacle' })
  assert.equal(unknownSkillDiag.findings.some(f => f.title.includes('命中率')), false)
  assert.equal(unknownSkillDiag.healthModel.subItemStatuses.hitChance, 'unknown')
  const unknownSkillCheck = evaluateConstraints({
    before: unknownSkillSnap.metrics,
    after: { ...unknownSkillSnap.metrics, hitChance: 65 },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: unknownSkillSnap },
    preferences: { objective: 'balanced' }
  })
  assert.equal(unknownSkillCheck.passed, true, '缺技能类型依据时绝不可凭空断言攻击而误拦 HIT_UNCAP')
  assert.equal(unknownSkillCheck.violations.some(v => v.code === 'HIT_UNCAP'), false)
  assert.ok(unknownSkillCheck.warnings.some(w => w.includes('缺少可信技能类型信息')))

  // 4c. Old online Lightning Arrow (confirmed attack in dictionary) missing isAttackSkill: 100->65 MUST still intercept HIT_UNCAP!
  const oldOnlineLa = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Lightning Arrow' },
    metrics: { hitChance: 100, hitChanceKnown: true },
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Lightning Arrow', level: 20, quality: 20, enabled: true }] }]
  })
  delete oldOnlineLa.metrics.isAttackSkill
  delete oldOnlineLa.metrics.isSpellSkill
  const laCheck = evaluateConstraints({
    before: oldOnlineLa.metrics,
    after: { ...oldOnlineLa.metrics, hitChance: 65 },
    delta: { dpsPct: 10, ehpPct: 5 },
    isTradeUpgrade: true,
    options: { snapshot: oldOnlineLa },
    preferences: { objective: 'balanced' }
  })
  assert.equal(laCheck.passed, false)
  assert.ok(laCheck.violations.some(v => v.code === 'HIT_UNCAP'))

  // 3. Full real TradeAdvisor.scanSlot across 3 objectives x 2 sortModes x 2 budgets (2D / 5D) — ZERO re-sorting in test!
  const catalog = [
    // Item 1 (1D, open-suffix): base=(10, 1) [DPS 90/10=9.1], craft (+0.0267D)=(10.2, 1.2) -> ROI drops in value_per_divine, beats base in max_upgrade!
    {
      id: 'c-dps90', price: 1, openSuffix: true,
      base: { dpsPct: 10, ehpPct: 1, after: { ...oldOnlineArc.metrics, hitChance: 65, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } },
      craft: { dpsPct: 10.2, ehpPct: 1.2, after: { ...oldOnlineArc.metrics, hitChance: 65, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } }
    },
    // Item 2 (1D, corrupted): (9, 8) [DPS 90/10=8.9 < 9.1, whereas wrong 85/15=8.85 > 8.65!]
    {
      id: 'c-dps85trap', price: 1, openSuffix: false,
      base: { dpsPct: 9, ehpPct: 8, after: { ...oldOnlineArc.metrics, hitChance: 65, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } }
    },
    // Item 3 (2D, open-suffix): base=(12, 8) [EHP 25/75=9.0], craft (2.0267D)=(15, 10) -> FORBIDDEN under 2D budget, ALLOWED under 5D budget!
    {
      id: 'c-ehp25-2d', price: 2, openSuffix: true,
      base: { dpsPct: 12, ehpPct: 8, after: { ...oldOnlineArc.metrics, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } },
      craft: { dpsPct: 15, ehpPct: 10, after: { ...oldOnlineArc.metrics, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } }
    },
    // Item 4 (2D, corrupted): (2, 11) [EHP 25/75=8.75 < 9.0, whereas wrong 20/80=9.20 > 8.80!]
    {
      id: 'c-ehp20trap-2d', price: 2, openSuffix: false,
      base: { dpsPct: 2, ehpPct: 11, after: { ...oldOnlineArc.metrics, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } }
    },
    // Item 5 (1D, corrupted): unknown before mana -> confirmed over-reserved after (-20) -> MUST BE INTERCEPTED in all 12 runs!
    {
      id: 'c-mana-overres-1d', price: 1, openSuffix: false,
      base: { dpsPct: 25, ehpPct: 10, after: { ...oldOnlineArc.metrics, manaUnreserved: -20, effectiveCastPool: -20, manaUnreservedKnown: true } }
    },
    // Item 6 (4D, corrupted): high-tier 4D item (20, 18) -> excluded by budget=2D, included & #1 max_upgrade under budget=5D!
    {
      id: 'c-high-4d', price: 4, openSuffix: false,
      base: { dpsPct: 20, ehpPct: 18, after: { ...oldOnlineArc.metrics, manaUnreserved: 120, effectiveCastPool: 120, manaUnreservedKnown: true } }
    }
  ]

  const makeCatalogEntry = item => ({
    id: item.id,
    listing: { price: { amount: item.price, currency: 'divine' }, account: { name: `s_${item.id}` } },
    item: item.openSuffix
      ? {
          name: item.id, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: false,
          explicitMods: ['+70 to maximum Life', '+12% increased Cast Speed'],
          extended: {
            mods: {
              explicit: [
                { name: 'Virile', tier: 'P2', magnitudes: [{ hash: 'explicit.stat_3299347043', min: 70, max: 70 }] },
                { name: 'of Finesse', tier: 'S2', magnitudes: [{ hash: 'explicit.stat_2891184298', min: 12, max: 12 }] }
              ]
            },
            hashes: { explicit: [['explicit.stat_3299347043', [0]], ['explicit.stat_2891184298', [1]]] }
          }
        }
      : {
          name: item.id, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true,
          explicitMods: ['+70 to maximum Life', '+12% increased Cast Speed']
        }
  })

  const exactWeights = { dps: [0.9, 0.1], balanced: [0.6, 0.4], ehp: [0.25, 0.75] }
  const slotWeightEntry = { slotName: 'Ring 1', itemType: 'Ring', slotGap: { fireResGap: 20, totalEleResGap: 20 }, statWeights: [] }

  for (const budgetDivine of [2, 5]) {
    const tradeClient = {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search(_league, query) {
        const maxP = query?.query?.filters?.trade_filters?.filters?.price?.max ?? Infinity
        const matched = catalog.filter(x => x.price <= maxP).map(x => x.id)
        return { id: `q-${budgetDivine}`, total: matched.length, result: matched }
      },
      async fetch(_qid, ids) {
        return { result: ids.map(id => makeCatalogEntry(catalog.find(x => x.id === id))) }
      }
    }
    const scanAdvisor = new TradeAdvisor({
      tradeClient,
      priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
      server: { id: 'international', label: '国际服', language: 'en' }
    })
    const runtime = {
      mode: 'online',
      async screenSlotUniques() { return { candidates: [] } },
      async evaluateCandidateItems(params) {
        return {
          results: params.candidates.map(c => {
            const [baseId, craftTag] = String(c.id).split('::craft::')
            const spec = catalog.find(x => x.id === baseId)
            const chosen = craftTag && spec.craft ? spec.craft : spec.base
            return { id: c.id, ok: true, before: oldOnlineArc.metrics, after: chosen.after, delta: { dpsPct: chosen.dpsPct, ehpPct: chosen.ehpPct } }
          })
        }
      }
    }

    for (const objective of ['dps', 'balanced', 'ehp']) {
      const [wDps, wEhp] = exactWeights[objective]
      for (const sortMode of ['max_upgrade', 'value_per_divine']) {
        const scanRes = await scanAdvisor.scanSlot({
          runtime,
          session: {
            effectiveXml: '<PathOfBuilding/>',
            snapshot: oldOnlineArc,
            diagnostics: arcDiag,
            preferences: { ...createDefaultAdvisorPreferences(), objective, sortMode, budgetDivine },
            smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
            localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
            league: 'TestLeague'
          },
          slotName: 'Ring 1',
          league: 'TestLeague'
        })

        // Independent brute-force oracle over all feasible variants within budgetDivine (4C craft = 0.0267D at 150C/D)
        const expectedCards = []
        for (const item of catalog) {
          if (item.price > budgetDivine) continue
          if (item.id === 'c-mana-overres-1d') continue // confirmed MANA_OVER_RESERVED
          const variants = [{ isCraft: false, cost: item.price, ...item.base }]
          if (item.openSuffix && item.craft) {
            const craftCost = Number((item.price + 4 / 150).toFixed(4))
            if (craftCost <= budgetDivine + 1e-6) {
              variants.push({ isCraft: true, cost: craftCost, ...item.craft })
            }
          }
          const scored = variants.map(v => {
            const score = Number((v.dpsPct * wDps + Math.min(v.ehpPct, 80) * wEhp).toFixed(2))
            const roi = Number((score / Math.max(v.cost, 0.05)).toFixed(2))
            return { ...v, score, roi }
          }).sort((a, b) => {
            if (sortMode === 'value_per_divine' && Math.abs(b.roi - a.roi) > 0.05) return b.roi - a.roi
            if (Math.abs(b.score - a.score) > 0.1) return b.score - a.score
            if (Math.abs(a.cost - b.cost) > 1e-6) return a.cost - b.cost
            return Number(a.isCraft) - Number(b.isCraft)
          })
          expectedCards.push({ id: `trade:Ring 1:${item.id}`, ...scored[0] })
        }
        expectedCards.sort((a, b) => {
          if (sortMode === 'value_per_divine' && Math.abs(b.roi - a.roi) > 0.05) return b.roi - a.roi
          if (Math.abs(b.score - a.score) > 0.1) return b.score - a.score
          return a.cost - b.cost
        })

        // Compare ACTUAL scanRes.recommended order directly — NO re-sorting in test!
        assert.deepEqual(
          scanRes.recommended.map(c => c.id),
          expectedCards.map(c => c.id),
          `真实 scanSlot (${objective}/${sortMode}/budget=${budgetDivine}D) 实际顺序必须精确匹配独立 90/10,60/40,25/75 穷举最优解`
        )
        assert.ok(scanRes.intercepted.some(c => c.id === 'trade:Ring 1:c-mana-overres-1d' && c.violations.some(v => v.code === 'MANA_OVER_RESERVED')))
        // Budget=2D: c-ehp25-2d MUST NOT be crafted (2.0267D > 2D); budget=5D: max_upgrade picks crafted (15,10)
        const ehp25Card = scanRes.recommended.find(c => c.id === 'trade:Ring 1:c-ehp25-2d')
        assert.ok(ehp25Card)
        if (budgetDivine === 2) {
          assert.equal(ehp25Card.hasCraftedUpgrade, false, '2D 预算下 2D 装备做装后 2.0267D 超预算，必须保留 2D 原件')
          assert.equal(ehp25Card.totalCostDivine, 2)
        } else {
          assert.equal(ehp25Card.hasCraftedUpgrade, true, '5D 预算下 2.0267D 做装显著优于原件，应选中做装变体')
        }
        // Distinguishing contract assertions directly on scanRes.recommended!
        if (objective === 'dps') {
          assert.ok(
            scanRes.recommended.findIndex(c => c.id === 'trade:Ring 1:c-dps90') <
            scanRes.recommended.findIndex(c => c.id === 'trade:Ring 1:c-dps85trap'),
            `scanSlot dps/${sortMode}/${budgetDivine}D: (10,1) 必胜 (9,8)`
          )
        }
        if (objective === 'ehp') {
          assert.ok(
            scanRes.recommended.findIndex(c => c.id === 'trade:Ring 1:c-ehp25-2d') <
            scanRes.recommended.findIndex(c => c.id === 'trade:Ring 1:c-ehp20trap-2d'),
            `scanSlot ehp/${sortMode}/${budgetDivine}D: (12,8) 必胜 (2,11)`
          )
        }
      }
    }
  }
})

test('GPT P1-1: lost/kept/gained Hits cannot be Evaded (unit + live Headless PoB 3.30 Smite Rusted Sword)', { timeout: 120_000 }, async t => {
  // 1a. Unit consistency across constraintGuard, healthModel, and diagnostics
  const oldSwordRaw = [
    'Rarity: RARE',
    'Old Surestrike',
    'Rusted Sword',
    'Implicits: 0',
    'Hits can\'t be Evaded'
  ].join('\n')
  const noCannotSwordRaw = [
    'Rarity: RARE',
    'Heavy Blade',
    'Rusted Sword',
    'Implicits: 0',
    'Adds 80 to 170 Physical Damage',
    '+450 to Accuracy Rating',
    '20% increased Attack Speed'
  ].join('\n')
  const keptCannotSwordRaw = [
    'Rarity: RARE',
    'Better Surestrike',
    'Rusted Sword',
    'Implicits: 0',
    'Adds 80 to 170 Physical Damage',
    '20% increased Attack Speed',
    'Hits can\'t be Evaded'
  ].join('\n')

  const smiteSnap = makeHealthySnapshot({
    summary: { level: 90, className: 'Templar', ascendClassName: 'Inquisitor', mainSocketGroup: 1, mainSkillName: 'Smite' },
    metrics: {
      isAttackSkill: true, isSpellSkill: false, isMinionSkill: false,
      hitChance: 100, hitChanceKnown: true, cannotBeEvaded: true,
      primaryDps: 1_000_000, ehp: 60_000
    },
    slots: [
      { slotName: 'Weapon 1', equipped: true, name: 'Old Surestrike', baseName: 'Rusted Sword', rarity: 'RARE', mods: ["Hits can't be Evaded"], raw: oldSwordRaw },
      { slotName: 'Amulet', equipped: true, name: 'Test Amulet', anoints: ['Charisma'], mods: [] }
    ],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Smite', level: 20, quality: 20, enabled: true }] }]
  })

  // Lost "Hits can't be Evaded" (100 -> 51) MUST be intercepted with HIT_UNCAP and show post-swap hit risk in healthModel & diagnostics!
  const lostAfterMetrics = { ...smiteSnap.metrics, primaryDps: 1_082_650, hitChance: 51, cannotBeEvaded: false }
  const lostCheck = evaluateConstraints({
    before: smiteSnap.metrics,
    after: lostAfterMetrics,
    delta: { dpsPct: 8.265, ehpPct: 0 },
    slotInfo: smiteSnap.slots[0],
    isTradeUpgrade: true,
    options: { snapshot: smiteSnap, slotName: 'Weapon 1', replacementRawText: noCannotSwordRaw },
    preferences: { objective: 'balanced' }
  })
  assert.equal(lostCheck.passed, false, '失去必中且命中 100->51 必须被 HIT_UNCAP 拦截')
  assert.ok(lostCheck.violations.some(v => v.code === 'HIT_UNCAP'))
  // Even without Lua cannotBeEvaded (old online payload) or without replacementRawText, 100->51 MUST STILL intercept HIT_UNCAP!
  const lostLegacyOnlineMetrics = { ...lostAfterMetrics }
  delete lostLegacyOnlineMetrics.cannotBeEvaded
  const lostLegacyCheck = evaluateConstraints({
    before: { ...smiteSnap.metrics, cannotBeEvaded: undefined },
    after: lostLegacyOnlineMetrics,
    delta: { dpsPct: 8.265, ehpPct: 0 },
    slotInfo: smiteSnap.slots[0],
    isTradeUpgrade: true,
    options: { snapshot: smiteSnap, slotName: 'Weapon 1' },
    preferences: { objective: 'balanced' }
  })
  assert.equal(lostLegacyCheck.passed, false)
  assert.ok(lostLegacyCheck.violations.some(v => v.code === 'HIT_UNCAP'))
  // Unified post-swap diagnostics & healthModel
  const postLostSnap = buildPostSwapSnapshot(smiteSnap, { slotName: 'Weapon 1', rawText: noCannotSwordRaw, metrics: lostAfterMetrics })
  const postLostDiag = runDiagnostics(postLostSnap, { scenario: 'pinnacle' })
  assert.ok(postLostDiag.findings.some(f => f.title.includes('命中率')))
  const lostSwapHealth = evaluateSwapHealthImpact(smiteSnap, smiteSnap.metrics, lostAfterMetrics, { dpsPct: 8.265, ehpPct: 0 }, {
    scenario: 'pinnacle',
    slotName: 'Weapon 1',
    replacementRawText: noCannotSwordRaw
  })
  assert.equal(lostSwapHealth.rawAfterSubItemStatuses?.hitChance || postLostDiag.healthModel.subItemStatuses.hitChance, 'applicable')
  assert.ok(postLostDiag.healthModel.defects.some(d => d.code === 'HIT_CHANCE_LOW') || postLostDiag.healthModel.blockers.some(b => b.code === 'HIT_CHANCE_LOW'))

  // Kept "Hits can't be Evaded" (100 -> 100) MUST PASS!
  const keptCheck = evaluateConstraints({
    before: smiteSnap.metrics,
    after: { ...smiteSnap.metrics, primaryDps: 1_120_000, hitChance: 100, cannotBeEvaded: true },
    delta: { dpsPct: 12, ehpPct: 0 },
    slotInfo: smiteSnap.slots[0],
    isTradeUpgrade: true,
    options: { snapshot: smiteSnap, slotName: 'Weapon 1', replacementRawText: keptCannotSwordRaw },
    preferences: { objective: 'balanced' }
  })
  assert.equal(keptCheck.passed, true, '保留必中词缀且命中 100% 不得误拦')

  // Gained "Hits can't be Evaded" (51 -> 100) MUST PASS and resolve HIT_CHANCE_LOW!
  const gainedBaseSnap = buildPostSwapSnapshot(smiteSnap, {
    slotName: 'Weapon 1',
    rawText: noCannotSwordRaw,
    metrics: { ...smiteSnap.metrics, hitChance: 51, cannotBeEvaded: false }
  })
  const gainedAfterMetrics = { ...smiteSnap.metrics, primaryDps: 1_200_000, hitChance: 100, cannotBeEvaded: true }
  const gainedCheck = evaluateConstraints({
    before: gainedBaseSnap.metrics,
    after: gainedAfterMetrics,
    delta: { dpsPct: 20, ehpPct: 0 },
    slotInfo: gainedBaseSnap.slots[0],
    isTradeUpgrade: true,
    options: { snapshot: gainedBaseSnap, slotName: 'Weapon 1', replacementRawText: keptCannotSwordRaw },
    preferences: { objective: 'balanced' }
  })
  assert.equal(gainedCheck.passed, true, '新增必中词缀（51->100%）必须放行')
  const gainedPostSnap = buildPostSwapSnapshot(gainedBaseSnap, { slotName: 'Weapon 1', rawText: keptCannotSwordRaw, metrics: gainedAfterMetrics })
  assert.equal(runDiagnostics(gainedPostSnap, { scenario: 'pinnacle' }).healthModel.subItemStatuses.hitChance, 'exempt')

  // 1b. Live Headless PoB 3.30 Smite + Rusted Sword through real TradeAdvisor.evaluateListingBatch
  const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
  const pobDir = fs.existsSync(cfgPath) ? resolvePobPortableDir(JSON.parse(fs.readFileSync(cfgPath, 'utf8'))) : ''
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 PoB 3.30 Smite 必中联测')
    return
  }

  const makeSmiteXml = (weaponMods) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    '\t<Build level="90" targetVersion="3_0" className="Templar" ascendClassName="Inquisitor" mainSocketGroup="1"/>',
    '\t<Tree activeSpec="1"><Spec classId="5" ascendClassId="1" nodes="" treeVersion="3_30"><Sockets/></Spec></Tree>',
    `\t<Items activeItemSet="1"><Item id="1">\nRarity: RARE\nBase Rusted Sword\nRusted Sword\nImplicits: 0\n${weaponMods.join('\n')}\n</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet></Items>`,
    '\t<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1"><Gem enabled="true" level="20" quality="20" nameSpec="Smite" skillId="Smite"/></Skill></SkillSet></Skills>',
    '\t<Config activeConfigSet="1"><ConfigSet id="1"/></Config>',
    '</PathOfBuilding>'
  ].join('\n')

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  try {
    const xmlWithCannot = makeSmiteXml(["Hits can't be Evaded"])
    const liveSnap = await runtime.call('loadBuildXml', { xml: xmlWithCannot, mainSocketGroup: 1 })
    assert.equal(liveSnap.metrics.isAttackSkill, true)
    assert.equal(liveSnap.metrics.cannotBeEvaded, true)
    assert.ok(liveSnap.metrics.hitChance >= 99.5)

    const liveDiag = runDiagnostics(liveSnap, { scenario: 'pinnacle' })
    const liveAdvisor = new TradeAdvisor({
      tradeClient: { origin: 'https://www.pathofexile.com' },
      priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
      server: { id: 'international', label: '国际服', language: 'en' }
    })

    const listingRecords = [
      {
        sourceKind: 'rare', routeKey: 'weighted_main', queryId: 'q-smite',
        entry: {
          id: 'sword-no-cannot',
          listing: { price: { amount: 1, currency: 'divine' }, account: { name: 'seller_s1' } },
          item: {
            name: 'No-Cannot Rusted Sword', typeLine: 'Rusted Sword', baseType: 'Rusted Sword',
            rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true,
            explicitMods: ['Adds 80 to 170 Physical Damage', '+450 to Accuracy Rating', '20% increased Attack Speed']
          }
        }
      },
      {
        sourceKind: 'rare', routeKey: 'weighted_main', queryId: 'q-smite',
        entry: {
          id: 'sword-keep-cannot',
          listing: { price: { amount: 2, currency: 'divine' }, account: { name: 'seller_s2' } },
          item: {
            name: 'Kept-Cannot Rusted Sword', typeLine: 'Rusted Sword', baseType: 'Rusted Sword',
            rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true,
            explicitMods: ['Adds 80 to 170 Physical Damage', '20% increased Attack Speed', "Hits can't be Evaded"]
          }
        }
      }
    ]
    const batch = await liveAdvisor.evaluateListingBatch({
      runtime,
      session: {
        effectiveXml: xmlWithCannot,
        snapshot: liveSnap,
        diagnostics: liveDiag,
        preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 10 },
        smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
        league: 'TestLeague'
      },
      slotName: 'Weapon 1',
      slotInfo: liveSnap.slots.find(s => s.slotName === 'Weapon 1'),
      slotWeightEntry: { slotName: 'Weapon 1', slotGap: null },
      listingRecords,
      dcRate: 150
    })

    // Sword without "Hits can't be Evaded" drops real PoB hitChance (100 -> ~51%) despite positive DPS -> MUST BE INTERCEPTED with HIT_UNCAP!
    const interceptedLost = batch.intercepted.find(c => c.listingId === 'sword-no-cannot')
    assert.ok(interceptedLost, '真实 PoB 3.30 Smite 卸下必中剑换无必中剑必须被拦截')
    assert.ok(interceptedLost.violations.some(v => v.code === 'HIT_UNCAP'), `拦截原因必须含 HIT_UNCAP，实际=${JSON.stringify(interceptedLost.violations)}`)
    assert.ok(interceptedLost.delta.dpsPct > 0, `无必中剑 DPS 增益应为正，实际=${interceptedLost.delta.dpsPct}`)

    // Sword keeping "Hits can't be Evaded" stays 100% hit -> MUST BE RECOMMENDED!
    const passedKept = batch.recommended.find(c => c.listingId === 'sword-keep-cannot')
    assert.ok(passedKept, '真实 PoB 3.30 Smite 保留必中剑必须正常通过推荐')
    assert.equal(batch.recommended.some(c => c.listingId === 'sword-no-cannot'), false)

    // Gaining "Hits can't be Evaded" on live Headless PoB 3.30 (base sword without cannotBeEvaded -> sword with cannotBeEvaded)
    const xmlNoCannot = makeSmiteXml(['Adds 80 to 170 Physical Damage', '+450 to Accuracy Rating', '20% increased Attack Speed'])
    const baseNoCannotSnap = await runtime.call('loadBuildXml', { xml: xmlNoCannot, mainSocketGroup: 1 })
    assert.equal(baseNoCannotSnap.metrics.cannotBeEvaded, false)
    assert.ok(baseNoCannotSnap.metrics.hitChance < 90, `无必中 Smite 真实命中应显著低于 90%，实际=${baseNoCannotSnap.metrics.hitChance}`)
    const gainBatch = await liveAdvisor.evaluateListingBatch({
      runtime,
      session: {
        effectiveXml: xmlNoCannot,
        snapshot: baseNoCannotSnap,
        diagnostics: runDiagnostics(baseNoCannotSnap, { scenario: 'pinnacle' }),
        preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 10 },
        smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
        league: 'TestLeague'
      },
      slotName: 'Weapon 1',
      slotInfo: baseNoCannotSnap.slots.find(s => s.slotName === 'Weapon 1'),
      slotWeightEntry: { slotName: 'Weapon 1', slotGap: null },
      listingRecords: [listingRecords[1]],
      dcRate: 150
    })
    assert.equal(gainBatch.recommended.length, 1, '真实 PoB 3.30 Smite 新增必中剑应正常推荐')
    assert.equal(gainBatch.recommended[0].listingId, 'sword-keep-cannot')
  } finally {
    await runtime.dispose()
  }
})

test('GPT P1-2: multi-sortMode winning variants, zero-refetch bidirectional switching, Top 3 & selection consistency, legacy cache invalidation, and stale-result guard', async () => {
  const baseSnap = makeHealthySnapshot({
    summary: { level: 95, mainSkillName: 'Arc' },
    metrics: { isAttackSkill: false, isSpellSkill: true, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40 }
  })
  const diag = runDiagnostics(baseSnap, { scenario: 'pinnacle' })
  const makeOpenSuffixRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: false,
      explicitMods: ['+70 to maximum Life', '+12% increased Cast Speed'],
      extended: {
        mods: {
          explicit: [
            { name: 'Virile', tier: 'P2', magnitudes: [{ hash: 'explicit.stat_3299347043', min: 70, max: 70 }] },
            { name: 'of Finesse', tier: 'S2', magnitudes: [{ hash: 'explicit.stat_2891184298', min: 12, max: 12 }] }
          ]
        },
        hashes: { explicit: [['explicit.stat_3299347043', [0]], ['explicit.stat_2891184298', [1]]] }
      }
    }
  })
  const makeCorruptedRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true,
      explicitMods: ['+70 to maximum Life', '+11% increased Cast Speed']
    }
  })

  // 3 listings in Ring 1:
  // - ring-big-2d (2D, corrupted): score 12.0 -> 6.0/D (#1 in max_upgrade)
  // - ring-02d-craftable (0.2D, open-suffix): base=10.0 (50.0/D, #1 in value_per_divine!), craft(0.2267D)=10.3 (45.43/D, #2 in max_upgrade!)
  // - ring-02d-rival (0.2D, corrupted): score 9.9 -> 49.5/D (#2 in value_per_divine, #3 in max_upgrade)
  // Notice: ring-02d-rival is #3 in max_upgrade (would be truncated by slice(0,2) if overview truncated BEFORE mode switch!)
  const entries = [
    makeCorruptedRingEntry('ring-big-2d', 'Big 2D Ring', 2),
    makeOpenSuffixRingEntry('ring-02d-craftable', 'Craftable 0.2D Ring', 0.2),
    makeCorruptedRingEntry('ring-02d-rival', 'Rival 0.2D Ring', 0.2)
  ]
  const slotWeightEntry = {
    slotName: 'Ring 1',
    itemType: 'Ring',
    slotGap: { fireResGap: 20, totalEleResGap: 20 },
    statWeights: []
  }
  const makeRuntime = () => ({
    mode: 'local',
    async call(method, params) {
      if (method === 'screenSlotUniques') return { candidates: [] }
      return {
        results: params.candidates.map(c => {
          if (c.id === 'ring-big-2d') return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 12, ehpPct: 12 } }
          if (c.id === 'ring-02d-craftable') return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10, ehpPct: 10 } }
          if (c.id.startsWith('ring-02d-craftable::craft::')) return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10.3, ehpPct: 10.3 } }
          return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 9.9, ehpPct: 9.9 } }
        })
      }
    }
  })

  const advisor = new TradeAdvisor({
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search() { return { id: 'q-p12', total: 3, result: entries.map(e => e.id) } },
      async fetch() { return { result: entries } }
    },
    priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
    server: { id: 'international', label: '国际服', language: 'en' }
  })

  // Scan once in max_upgrade AND scan fresh in value_per_divine with identical inputs
  const scanMax = await advisor.scanSlot({
    runtime: makeRuntime(),
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })
  const scanRoiFresh = await advisor.scanSlot({
    runtime: makeRuntime(),
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'value_per_divine', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })

  // 2a. scanMax preserves BOTH modes' complete winners before truncation!
  assert.deepEqual(scanMax.recommended.map(c => c.listingId), ['ring-big-2d', 'ring-02d-craftable', 'ring-02d-rival'])
  assert.equal(scanMax.recommended[1].hasCraftedUpgrade, true)
  assert.equal(scanMax.recommended[1].score, 10.3)

  // Projecting scanMax -> value_per_divine MUST match fresh value_per_divine scan 100% (50/D original > 49.5/D rival > 6/D big)!
  const projectedToRoi = projectTradeResultsForSortMode({ 'Ring 1': scanMax }, 'value_per_divine')['Ring 1']
  assert.deepEqual(
    projectedToRoi.recommended.map(c => ({ id: c.id, hasCraftedUpgrade: c.hasCraftedUpgrade, totalCostDivine: c.totalCostDivine, valuePerDivine: c.valuePerDivine, score: c.score })),
    scanRoiFresh.recommended.map(c => ({ id: c.id, hasCraftedUpgrade: c.hasCraftedUpgrade, totalCostDivine: c.totalCostDivine, valuePerDivine: c.valuePerDivine, score: c.score }))
  )
  assert.deepEqual(projectedToRoi.recommended.map(c => c.listingId), ['ring-02d-craftable', 'ring-02d-rival', 'ring-big-2d'])
  assert.equal(projectedToRoi.recommended[0].hasCraftedUpgrade, false)
  assert.equal(projectedToRoi.recommended[0].totalCostDivine, 0.2)
  assert.equal(projectedToRoi.recommended[0].valuePerDivine, 50)

  // Round-trip back to max_upgrade MUST match scanMax 100% (10.3 crafted, NOT 10.0 original)!
  const projectedBackToMax = projectTradeResultsForSortMode({ 'Ring 1': projectedToRoi }, 'max_upgrade')['Ring 1']
  assert.deepEqual(
    projectedBackToMax.recommended.map(c => ({ id: c.id, hasCraftedUpgrade: c.hasCraftedUpgrade, score: c.score, totalCostDivine: c.totalCostDivine })),
    scanMax.recommended.map(c => ({ id: c.id, hasCraftedUpgrade: c.hasCraftedUpgrade, score: c.score, totalCostDivine: c.totalCostDivine }))
  )

  // 2b. Service buildOverviewList selects Top 2 per slot AFTER projecting to active sortMode
  const svc = new PobAdvisorService({ pobExport: null, pobLauncher: null, tradeClient: null, priceCheckService: null, auth: null, userData: '', server: { id: 'international', language: 'en' } })
  try {
    const fakeSession = {
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 },
      localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, selfCrafts: [] },
      tradeResultsBySlot: { 'Ring 1': scanMax }
    }
    const ovMax = svc.buildOverviewList(fakeSession, { sortMode: 'max_upgrade' })
    const ovRoi = svc.buildOverviewList(fakeSession, { sortMode: 'value_per_divine' })
    assert.deepEqual(ovMax.map(c => ({ id: c.id, score: c.score, craft: c.hasCraftedUpgrade })), [
      { id: 'trade:Ring 1:ring-big-2d', score: 12, craft: false },
      { id: 'trade:Ring 1:ring-02d-craftable', score: 10.3, craft: true }
    ])
    assert.deepEqual(ovRoi.map(c => ({ id: c.id, vpd: c.valuePerDivine, craft: c.hasCraftedUpgrade })), [
      { id: 'trade:Ring 1:ring-02d-craftable', vpd: 50, craft: false },
      { id: 'trade:Ring 1:ring-02d-rival', vpd: 49.5, craft: false }
    ])
    // Top 3 groups by optimization slot (`slot:Ring 1`) and reflects exact active-mode primary + alternatives!
    const topMax = buildTopPriorityActions({ ...fakeSession, overview: ovMax }, 3, { sortMode: 'max_upgrade' })
    const topRoi = buildTopPriorityActions({ ...fakeSession, overview: ovRoi }, 3, { sortMode: 'value_per_divine' })
    assert.equal(topMax[0].id, 'trade:Ring 1:ring-big-2d')
    assert.equal(topMax[0].alternatives[0].id, 'trade:Ring 1:ring-02d-craftable')
    assert.equal(topMax[0].alternatives[0].hasCraftedUpgrade, true)
    assert.equal(topMax[0].alternatives[0].score, 10.3)
    assert.equal(topRoi[0].id, 'trade:Ring 1:ring-02d-craftable')
    assert.equal(topRoi[0].card.hasCraftedUpgrade, false)
    assert.equal(topRoi[0].card.valuePerDivine, 50)
    assert.equal(topRoi[0].alternatives[0].id, 'trade:Ring 1:ring-02d-rival')
    assert.equal(topRoi[0].alternatives[0].valuePerDivine, 49.5)
  } finally {
    svc.dispose()
  }

  // 2c. Legacy cache lacking recommendedBySortMode explicitly invalidates on mode switch to value_per_divine
  const legacySlot = {
    slotName: 'Ring 1',
    sortMode: 'max_upgrade',
    recommended: scanMax.recommended,
    intercepted: []
  }
  const legacyMax = resolveTradeSlotResultForSortMode(legacySlot, 'max_upgrade')
  assert.equal(legacyMax.valid, true)
  assert.equal(legacyMax.staleForSortMode, false)
  const legacyRoi = resolveTradeSlotResultForSortMode(legacySlot, 'value_per_divine')
  assert.equal(legacyRoi.valid, false)
  assert.equal(legacyRoi.staleForSortMode, true)
  assert.deepEqual(legacyRoi.recommended, [])
  assert.ok(legacyRoi.staleReason.includes('重新扫描'))

  // 2d. Real Pinia advisorStore end-to-end: single-slot + batch scan, bidirectional sortMode switch (0 extra requests),
  //     selectedItems patch/price sync, legacy cache invalidation clearing selection, and late-arriving stale result rejection!
  setActivePinia(createPinia())
  const store = usePobAdvisorStore()
  store.status = { loaded: true, computeMode: 'local', pobInstalled: true, pobDir: 'C:\\mock-pob' }
  store.preferences = { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 }
  store.sortMode = 'max_upgrade'
  store.report = {
    sessionId: 'sess-p12',
    league: 'TestLeague',
    computeMode: 'local',
    preferences: { ...store.preferences },
    snapshot: baseSnap,
    diagnostics: diag,
    overview: [],
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, selfCrafts: [], slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
    tradeResultsBySlot: {}
  }

  let scanSlotCalls = 0
  let scanTopCalls = 0
  let resolveLateScan = null
  let markLateScanEntered = null
  const lateScanEntered = new Promise(resolve => { markLateScanEntered = resolve })
  const origScanSlot = electronApi.pobAdvisor.scanTradeSlot
  const origScanTop = electronApi.pobAdvisor.scanTradeTop
  electronApi.pobAdvisor.scanTradeSlot = async (req) => {
    scanSlotCalls++
    if (req.slotName === 'Ring 2') {
      return await new Promise(resolve => {
        resolveLateScan = () => resolve({ success: true, data: { ...scanMax, slotName: 'Ring 2' } })
        markLateScanEntered()
      })
    }
    return { success: true, data: structuredClone(scanMax) }
  }
  electronApi.pobAdvisor.scanTradeTop = async () => {
    scanTopCalls++
    return { success: true, data: { 'Ring 1': structuredClone(scanMax) } }
  }
  try {
    // Single-slot scan in max_upgrade (1 IPC request)
    const okSingle = await store.scanTradeSlot('Ring 1', 'TestLeague')
    assert.equal(okSingle, true)
    assert.equal(scanSlotCalls, 1)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[1].hasCraftedUpgrade, true)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[1].score, 10.3)

    // Select the craftable listing into bundle selection (crafted patch!)
    const craftedCard = store.report.tradeResultsBySlot['Ring 1'].recommended[1]
    store.toggleSelectCard(craftedCard)
    assert.equal(store.selectedItems.length, 1)
    const craftedRawBeforeSwitch = store.selectedItems[0].patch.rawText
    const craftedPriceBeforeSwitch = store.selectedItems[0].priceText
    assert.ok(craftedPriceBeforeSwitch.includes('工艺改造'))

    // Switch max_upgrade -> value_per_divine: ZERO extra requests!
    store.setSortMode('value_per_divine')
    assert.equal(scanSlotCalls, 1, '切换排序模式绝不可触发重复请求')
    const roiSlot = store.report.tradeResultsBySlot['Ring 1']
    assert.deepEqual(roiSlot.recommended.map(c => c.listingId), ['ring-02d-craftable', 'ring-02d-rival', 'ring-big-2d'])
    assert.equal(roiSlot.recommended[0].hasCraftedUpgrade, false, '每 D 模式必须切回 0.2D 原件 (50/D) 并击败 49.5/D 对手')
    assert.equal(roiSlot.recommended[0].valuePerDivine, 50)
    assert.equal(roiSlot.recommended[0].totalCostDivine, 0.2)
    // Overview & Top 3 updated consistently to exact 50/D unmodified original!
    const storeTopRoi = buildTopPriorityActions(store.report, 3, { sortMode: store.sortMode })
    assert.equal(storeTopRoi[0].id, 'trade:Ring 1:ring-02d-craftable')
    assert.equal(storeTopRoi[0].card.hasCraftedUpgrade, false)
    assert.equal(storeTopRoi[0].card.valuePerDivine, 50)
    // Selected item synced to exact unmodified original patch & price!
    assert.equal(store.selectedItems.length, 1)
    assert.notEqual(store.selectedItems[0].patch.rawText, craftedRawBeforeSwitch, '已选中挂单的 patch 必须随排序模式切换同步为原件')
    assert.equal(store.selectedItems[0].priceText, '0.2 D')

    // Switch back value_per_divine -> max_upgrade: ZERO extra requests!
    store.setSortMode('max_upgrade')
    assert.equal(scanSlotCalls, 1)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[1].hasCraftedUpgrade, true)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[1].score, 10.3)
    assert.equal(store.selectedItems[0].patch.rawText, craftedRawBeforeSwitch, '切回极限模式后选中项 patch 必须无损恢复为工艺变体')
    assert.equal(store.selectedItems[0].priceText, craftedPriceBeforeSwitch)

    // Batch scanTradeTop in value_per_divine mode -> projects & syncs consistently
    store.setSortMode('value_per_divine')
    const okBatch = await store.scanTradeTop('TestLeague', 3)
    assert.equal(okBatch, true)
    assert.equal(scanTopCalls, 1)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].valuePerDivine, 50)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].hasCraftedUpgrade, false)

    // Legacy cache lacking recommendedBySortMode -> switching to value_per_divine invalidates & drops stale selection
    store.setSortMode('max_upgrade')
    store.report = {
      ...store.report,
      tradeResultsBySlot: { 'Ring 1': structuredClone(legacySlot) }
    }
    store.selectedItems = []
    store.toggleSelectCard(legacySlot.recommended[1])
    assert.equal(store.selectedItems.length, 1)
    store.setSortMode('value_per_divine')
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].staleForSortMode, true)
    assert.deepEqual(store.report.tradeResultsBySlot['Ring 1'].recommended, [])
    assert.equal(store.selectedItems.length, 0, '旧缓存失效时必须清理失效槽位的已选挂单')

    // Stale / late-arriving scan result guard: budget changes mid-flight -> late response MUST be discarded AND busy state cleared!
    store.preferences.budgetDivine = 2
    const pendingLate = store.scanTradeSlot('Ring 2', 'TestLeague')
    await lateScanEntered
    assert.ok(typeof resolveLateScan === 'function')
    assert.equal(store.hasActiveTask, true)
    store.preferences.budgetDivine = 5
    resolveLateScan()
    const lateApplied = await pendingLate
    assert.equal(lateApplied, false, '预算变更后迟到的旧扫描结果绝不可串用写入')
    assert.equal(store.report.tradeResultsBySlot['Ring 2'], undefined)
    assert.equal(store.hasActiveTask, false, '结果过期但仍为任务所有者时，完成后必须释放忙状态')
    assert.equal(store.tradeScanningSlot, '')
  } finally {
    electronApi.pobAdvisor.scanTradeSlot = origScanSlot
    electronApi.pobAdvisor.scanTradeTop = origScanTop
  }
})

test('GPT P1-A (51ec30d4 audit): persisted legacy dd25b324 cache without slot sortMode invalidates cleanly without losing build config, while new dual-mode cache restores & switches losslessly', async () => {
  const baseSnap = makeHealthySnapshot({
    metrics: {
      primaryDps: 1_000_000,
      ehp: 50_000,
      str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100,
      fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30
    }
  })
  const diag = runDiagnostics(baseSnap, { scenario: 'pinnacle' })
  const slotWeightEntry = {
    slotName: 'Ring 1',
    itemType: 'Ring',
    potentialScore: 80,
    slotGap: { fireResGap: 20, totalEleResGap: 20 },
    statWeights: [],
    currentMods: []
  }

  // Build authentic new dual-mode scan result using real craftSimulator (no monkey-patching!)
  const makeOpenSuffixRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84,
      explicitMods: ['+70 to maximum Life', '+10% increased Cast Speed'],
      extended: {
        mods: {
          explicit: [
            { name: 'Virile', tier: 'P1', magnitudes: [{ hash: 'explicit.stat_3299347043', min: 70, max: 70 }] },
            { name: 'of Skill', tier: 'S1', magnitudes: [{ hash: 'explicit.stat_2891184298', min: 10, max: 10 }] }
          ]
        },
        hashes: { explicit: [['explicit.stat_3299347043', [0]], ['explicit.stat_2891184298', [1]]] }
      }
    }
  })
  const makeCorruptedRingEntry = (id, name, priceDivine) => ({
    id,
    listing: { price: { amount: priceDivine, currency: 'divine' }, account: { name: `s_${id}` } },
    item: {
      name, typeLine: 'Coral Ring', baseType: 'Coral Ring', rarity: 'Rare', frameType: 2, ilvl: 84, corrupted: true,
      explicitMods: ['+70 to maximum Life', '+11% increased Cast Speed']
    }
  })
  const listings = [
    makeCorruptedRingEntry('ring-big-2d', 'Big 2D Ring', 2),
    makeOpenSuffixRingEntry('ring-02d-craftable', 'Craftable 0.2D Ring', 0.2),
    makeCorruptedRingEntry('ring-02d-rival', 'Rival 0.2D Ring', 0.2)
  ]
  const advisor = new TradeAdvisor({
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      async search() { return { id: 'q-p1a', result: listings.map(l => l.id), total: listings.length } },
      async fetch() { return { result: listings } }
    },
    priceCheckService: { getStatus: () => ({ league: 'TestLeague', dcRate: 150 }) },
    server: { id: 'international', label: '国际服', language: 'en' }
  })
  const mockRuntime = {
    mode: 'local',
    async call(method, params) {
      if (method === 'screenSlotUniques') return { candidates: [] }
      return {
        results: (params.candidates || []).map(c => {
          if (c.id === 'ring-big-2d') return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 12, ehpPct: 12 } }
          if (c.id === 'ring-02d-craftable') return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10, ehpPct: 10 } }
          if (c.id.startsWith('ring-02d-craftable::craft::')) return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 10.3, ehpPct: 10.3 } }
          return { id: c.id, ok: true, before: baseSnap.metrics, after: baseSnap.metrics, delta: { dpsPct: 9.9, ehpPct: 9.9 } }
        })
      }
    }
  }
  const newDualModeScan = await advisor.scanSlot({
    runtime: mockRuntime,
    session: {
      effectiveXml: '<PathOfBuilding/>',
      snapshot: baseSnap,
      diagnostics: diag,
      preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'value_per_divine', budgetDivine: 2 },
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      localOptimizations: { slotWeights: [slotWeightEntry], jewelSlotWeights: [] },
      league: 'TestLeague'
    },
    slotName: 'Ring 1',
    league: 'TestLeague'
  })

  // Construct exact legacy dd25b324 on-disk slot payload (scanned under value_per_divine: NO slot-level sortMode, NO recommendedBySortMode)
  const legacyDd25b324Slot = {
    slotName: 'Ring 1',
    slotLabel: '戒指 1',
    league: 'TestLeague',
    budgetDivine: 2,
    totalMatched: 3,
    dcRate: 150,
    officialSearchUrl: 'https://www.pathofexile.com/trade/search/TestLeague/q-p1a',
    recommended: structuredClone(newDualModeScan.recommendedBySortMode.value_per_divine), // [10 (0.2D orig, 50/D), 9.9 (49.5/D), 12 (2D, 6/D)]
    intercepted: [],
    diagnostics: { routes: [{ key: 'weighted_main', label: '主检索', totalMatched: 3, passed: 3 }], passedCount: 3, interceptedCount: 0 }
  }
  assert.equal('sortMode' in legacyDd25b324Slot, false)
  assert.equal('recommendedBySortMode' in legacyDd25b324Slot, false)

  // Unit check: missing slot sortMode + missing recommendedBySortMode MUST invalidate under BOTH modes!
  const resMaxUnknown = resolveTradeSlotResultForSortMode(legacyDd25b324Slot, 'max_upgrade')
  const resRoiUnknown = resolveTradeSlotResultForSortMode(legacyDd25b324Slot, 'value_per_divine')
  assert.equal(resMaxUnknown.valid, false, '无槽级 sortMode 且无双模式结果的旧缓存，在极限模式下必须失效，禁止倒推放行')
  assert.equal(resMaxUnknown.staleForSortMode, true)
  assert.deepEqual(resMaxUnknown.recommended, [])
  assert.equal(resRoiUnknown.valid, false, '无槽级 sortMode 且无双模式结果的旧缓存，在每D模式下也必须失效')
  assert.equal(resRoiUnknown.staleForSortMode, true)
  assert.deepEqual(resRoiUnknown.recommended, [])

  // Projection must NOT forge a fake sortMode onto an untrusted legacy slot!
  const projLegacy = projectTradeResultsForSortMode({ 'Ring 1': legacyDd25b324Slot }, 'max_upgrade')['Ring 1']
  assert.equal(projLegacy.staleForSortMode, true)
  assert.equal(projLegacy.sortMode, null)
  assert.equal(projLegacy.sourceSortMode, null)
  assert.deepEqual(projLegacy.recommended, [])
  assert.equal(resolveTradeSlotResultForSortMode(projLegacy, 'max_upgrade').valid, false)

  // Real disk persistence + restart recovery: legacy dd25b324 cache after user switches to max_upgrade
  const tmpDirLegacy = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-p1a-legacy-'))
  const tmpDirNew = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-p1a-new-'))
  const gemCard = {
    id: 'gem:keep-me',
    category: 'gem',
    title: '辅助宝石升级保留项',
    delta: { dpsPct: 4.5, ehpPct: 0 },
    score: 2.7,
    effectiveScore: 2.7,
    passed: true,
    patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, level: 21, quality: 20 }
  }
  const customMinion = { spectres: ['Perfect Forest Tiger'], animateGuardian: { enabled: false, items: {}, gloveVaalCurse: '' } }
  const customRetained = { 'Ring 1': [{ modKey: 'explicit.stat_life', min: 55 }] }
  try {
    const legacyDiskPayload = {
      schemaVersion: 2,
      savedAt: '2026-12-22T01:00:00.000Z',
      session: {
        id: 'sess-dd25b324-legacy',
        effectiveXml: '<PathOfBuilding><Build level="95"/></PathOfBuilding>',
        sourceLabel: 'TestHero (TestLeague)',
        league: 'TestLeague',
        preferences: {
          ...createDefaultAdvisorPreferences(),
          objective: 'balanced',
          budgetDivine: 2,
          sortMode: 'max_upgrade', // Even if persisted preferences say max_upgrade, slot without sortMode MUST NOT inherit it!
          retainedModsBySlot: customRetained
        },
        smartConfig: { assumptions: [], configOverrides: { enemyIsBoss: 'Pinnacle' }, activateUtilityFlasks: true },
        minionConfig: customMinion,
        snapshot: baseSnap,
        diagnostics: diag,
        localOptimizations: {
          gems: [gemCard],
          anoints: { items: [] },
          passives: { items: [] },
          selfCrafts: [],
          slotWeights: [slotWeightEntry],
          jewelSlotWeights: []
        },
        tradeResultsBySlot: { 'Ring 1': legacyDd25b324Slot }
      },
      characterProfiles: {}
    }
    fs.writeFileSync(path.join(tmpDirLegacy, 'pob-advisor-session.international.json'), JSON.stringify(legacyDiskPayload), 'utf8')

    const svcLegacy = new PobAdvisorService({
      pobExport: null, pobLauncher: null, tradeClient: null, priceCheckService: null, auth: null,
      userData: tmpDirLegacy, server: { id: 'international', label: '国际服', language: 'en' }
    })
    try {
      await svcLegacy.restorePersistedSessionIfNeeded()
      // 1. Overview MUST NOT leak legacy value_per_divine Top 2 ([10, 9.9]) while dropping 12 / 10.3 craft!
      const ovMax = svcLegacy.buildOverviewList(svcLegacy.session, { sortMode: 'max_upgrade' })
      assert.deepEqual(ovMax.map(c => c.id), ['gem:keep-me'], '失效旧缓存不得混入 overview，本地优化项须完好保留')
      const pubLegacy = svcLegacy.buildPublicSessionPayload()
      assert.equal(pubLegacy.tradeResultsBySlot['Ring 1'].staleForSortMode, true)
      assert.deepEqual(pubLegacy.tradeResultsBySlot['Ring 1'].recommended, [])
      assert.deepEqual(pubLegacy.overview.map(c => c.id), ['gem:keep-me'])
      // 2. Build config & user preferences MUST be preserved intact!
      assert.equal(pubLegacy.sourceLabel, 'TestHero (TestLeague)')
      assert.equal(pubLegacy.preferences.budgetDivine, 2)
      assert.deepEqual(pubLegacy.preferences.retainedModsBySlot, customRetained)
      assert.deepEqual(pubLegacy.minionConfig.spectres, ['Perfect Forest Tiger'])
      assert.equal(pubLegacy.localOptimizations.gems.length, 1)
      assert.equal(pubLegacy.diagnostics.healthModel?.modelVersion, '2.4.0')

      // 3. Frontend Pinia store refreshStatus() restore under max_upgrade keeps build config & invalidates only legacy trade cache
      setActivePinia(createPinia())
      const storeLegacy = usePobAdvisorStore()
      storeLegacy.sortMode = 'max_upgrade'
      const origGetStatus = electronApi.pobAdvisor.getStatus
      electronApi.pobAdvisor.getStatus = async () => ({
        success: true,
        data: { computeMode: 'local', pobInstalled: true, pobDir: 'C:\\mock-pob', lastReport: structuredClone(pubLegacy) }
      })
      try {
        await storeLegacy.refreshStatus({ checkOnline: false })
        assert.equal(storeLegacy.report.tradeResultsBySlot['Ring 1'].staleForSortMode, true)
        assert.deepEqual(storeLegacy.report.tradeResultsBySlot['Ring 1'].recommended, [])
        assert.deepEqual(storeLegacy.report.overview.map(c => c.id), ['gem:keep-me'])
        assert.equal(storeLegacy.preferences.budgetDivine, 2)
        assert.deepEqual(storeLegacy.preferences.retainedModsBySlot, customRetained)
        assert.deepEqual(storeLegacy.minionDraft.spectres, ['Perfect Forest Tiger'])
        // Switching modes on invalidated legacy cache must stay invalidated (never resurrect)
        storeLegacy.setSortMode('value_per_divine')
        assert.equal(storeLegacy.report.tradeResultsBySlot['Ring 1'].staleForSortMode, true)
        storeLegacy.setSortMode('max_upgrade')
        assert.equal(storeLegacy.report.tradeResultsBySlot['Ring 1'].staleForSortMode, true)
      } finally {
        electronApi.pobAdvisor.getStatus = origGetStatus
      }
    } finally {
      svcLegacy.dispose()
    }

    // 4. New dual-mode persisted cache survives restart & restores exact per-mode Top 2 + lossless bidirectional switching!
    const newDiskPayload = {
      ...legacyDiskPayload,
      session: {
        ...legacyDiskPayload.session,
        id: 'sess-51ec30d4-dual',
        tradeResultsBySlot: { 'Ring 1': structuredClone(newDualModeScan) }
      }
    }
    fs.writeFileSync(path.join(tmpDirNew, 'pob-advisor-session.international.json'), JSON.stringify(newDiskPayload), 'utf8')
    const svcNew = new PobAdvisorService({
      pobExport: null, pobLauncher: null, tradeClient: null, priceCheckService: null, auth: null,
      userData: tmpDirNew, server: { id: 'international', label: '国际服', language: 'en' }
    })
    try {
      await svcNew.restorePersistedSessionIfNeeded()
      const pubNew = svcNew.buildPublicSessionPayload()
      assert.equal(pubNew.tradeResultsBySlot['Ring 1'].staleForSortMode, false)
      // Under max_upgrade, overview Top 2 MUST be 12 (2D) + 10.3 (0.22D crafted), NOT 10 + 9.9!
      const tradeInOvMax = pubNew.overview.filter(c => c.category === 'trade')
      assert.deepEqual(tradeInOvMax.map(c => ({ id: c.listingId, score: c.score, craft: c.hasCraftedUpgrade, cost: c.totalCostDivine })), [
        { id: 'ring-big-2d', score: 12, craft: false, cost: 2 },
        { id: 'ring-02d-craftable', score: 10.3, craft: true, cost: 0.22 }
      ])
      // Bidirectional switch in Pinia store after restart restore (0 extra requests!)
      setActivePinia(createPinia())
      const storeNew = usePobAdvisorStore()
      storeNew.sortMode = 'max_upgrade'
      const origGetStatus = electronApi.pobAdvisor.getStatus
      electronApi.pobAdvisor.getStatus = async () => ({
        success: true,
        data: { computeMode: 'local', pobInstalled: true, pobDir: 'C:\\mock-pob', lastReport: structuredClone(pubNew) }
      })
      try {
        await storeNew.refreshStatus({ checkOnline: false })
        assert.deepEqual(
          storeNew.report.tradeResultsBySlot['Ring 1'].recommended.map(c => ({ id: c.listingId, score: c.score, craft: c.hasCraftedUpgrade })),
          [
            { id: 'ring-big-2d', score: 12, craft: false },
            { id: 'ring-02d-craftable', score: 10.3, craft: true },
            { id: 'ring-02d-rival', score: 9.9, craft: false }
          ]
        )
        storeNew.setSortMode('value_per_divine')
        assert.deepEqual(
          storeNew.report.overview.filter(c => c.category === 'trade').map(c => ({ id: c.listingId, vpd: c.valuePerDivine, craft: c.hasCraftedUpgrade })),
          [
            { id: 'ring-02d-craftable', vpd: 50, craft: false },
            { id: 'ring-02d-rival', vpd: 49.5, craft: false }
          ]
        )
        storeNew.setSortMode('max_upgrade')
        assert.deepEqual(
          storeNew.report.overview.filter(c => c.category === 'trade').map(c => ({ id: c.listingId, score: c.score, craft: c.hasCraftedUpgrade })),
          [
            { id: 'ring-big-2d', score: 12, craft: false },
            { id: 'ring-02d-craftable', score: 10.3, craft: true }
          ]
        )
      } finally {
        electronApi.pobAdvisor.getStatus = origGetStatus
      }
    } finally {
      svcNew.dispose()
    }
  } finally {
    fs.rmSync(tmpDirLegacy, { recursive: true, force: true })
    fs.rmSync(tmpDirNew, { recursive: true, force: true })
  }
})

test('GPT P1-B (51ec30d4 audit): task ownership strictly separated from result validity across mid-flight budget change, error, cancel, late arrival, and immediate re-scan', async () => {
  const baseSnap = makeHealthySnapshot({
    metrics: {
      primaryDps: 1_000_000, ehp: 50_000,
      str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100,
      fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30
    }
  })
  const diag = runDiagnostics(baseSnap, { scenario: 'pinnacle' })
  const makeSlotResult = (slotName, budgetDivine, tag) => {
    const card = {
      id: `trade:${slotName}:${tag}`,
      listingId: tag,
      category: 'trade',
      slotName,
      title: `Item ${tag}`,
      delta: { dpsPct: 10, ehpPct: 5 },
      score: 8,
      effectiveScore: 8,
      totalCostDivine: Math.min(budgetDivine, 1),
      valuePerDivine: 8,
      priceText: `${Math.min(budgetDivine, 1)} D`,
      passed: true,
      violations: [],
      warnings: []
    }
    return {
      slotName,
      sortMode: 'max_upgrade',
      budgetDivine,
      totalMatched: 1,
      recommended: [card],
      intercepted: [],
      recommendedBySortMode: { max_upgrade: [card], value_per_divine: [card] },
      interceptedBySortMode: { max_upgrade: [], value_per_divine: [] },
      craftedWinsBySortMode: { max_upgrade: 0, value_per_divine: 0 }
    }
  }

  setActivePinia(createPinia())
  const store = usePobAdvisorStore()
  store.status = { loaded: true, computeMode: 'local', pobInstalled: true, pobDir: 'C:\\mock-pob' }
  store.preferences = { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 2 }
  store.sortMode = 'max_upgrade'
  store.report = {
    sessionId: 'sess-p1b',
    league: 'TestLeague',
    computeMode: 'local',
    preferences: { ...store.preferences },
    snapshot: baseSnap,
    diagnostics: diag,
    overview: [],
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, selfCrafts: [], slotWeights: [{ slotName: 'Ring 1', currentMods: [] }], jewelSlotWeights: [] },
    tradeResultsBySlot: {}
  }

  const origScanSlot = electronApi.pobAdvisor.scanTradeSlot
  const origScanTop = electronApi.pobAdvisor.scanTradeTop
  const origCancelTask = electronApi.pobAdvisor.cancelTask
  const origCancelTrade = electronApi.pobAdvisor.cancelTradeScan
  const deferredQueue = []
  const enqueueDeferred = () => {
    let resolveFn, rejectFn
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve
      rejectFn = reject
    })
    let enteredResolve
    const entered = new Promise(r => { enteredResolve = r })
    const item = { promise, resolve: resolveFn, reject: rejectFn, entered, markEntered: enteredResolve, req: null }
    deferredQueue.push(item)
    return item
  }

  electronApi.pobAdvisor.scanTradeSlot = async (req) => {
    const next = deferredQueue.shift()
    if (!next) return { success: true, data: makeSlotResult(req.slotName, req.preferences.budgetDivine, `auto-${req.preferences.budgetDivine}`) }
    next.req = req
    next.markEntered()
    return await next.promise
  }
  electronApi.pobAdvisor.scanTradeTop = async (req) => {
    const next = deferredQueue.shift()
    if (!next) return { success: true, data: { 'Ring 1': makeSlotResult('Ring 1', req.preferences.budgetDivine, `top-${req.preferences.budgetDivine}`) } }
    next.req = req
    next.markEntered()
    return await next.promise
  }
  electronApi.pobAdvisor.cancelTask = async () => ({ success: true })
  electronApi.pobAdvisor.cancelTradeScan = async () => ({ success: true })

  try {
    // 1. Single-slot scan: budget 2 -> 5 mid-flight, finishes OK -> stale result discarded, busy cleared, immediate re-scan succeeds!
    store.preferences.budgetDivine = 2
    const d1 = enqueueDeferred()
    const p1 = store.scanTradeSlot('Ring 1', 'TestLeague')
    await d1.entered
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.tradeScanningSlot, 'Ring 1')
    store.preferences.budgetDivine = 5
    d1.resolve({ success: true, data: makeSlotResult('Ring 1', 2, 'stale-2d') })
    assert.equal(await p1, false, '单件扫描中途改预算 2->5，过期 2D 结果不得回填')
    assert.equal(store.report.tradeResultsBySlot['Ring 1'], undefined)
    assert.equal(store.preferences.budgetDivine, 5)
    assert.equal(store.hasActiveTask, false, '单件扫描中途改预算 2->5 完成后必须清忙')
    assert.equal(store.tradeScanningSlot, '')

    const okRescanSingle = await store.scanTradeSlot('Ring 1', 'TestLeague')
    assert.equal(okRescanSingle, true, '清忙后以 5D 再次单件扫描必须返回 true')
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].budgetDivine, 5)
    assert.equal(store.hasActiveTask, false)

    // 2. Batch scanTradeTop: budget 5 -> 10 mid-flight, finishes OK -> stale result discarded, busy cleared, immediate re-scan succeeds!
    store.preferences.budgetDivine = 5
    const d2 = enqueueDeferred()
    const p2 = store.scanTradeTop('TestLeague', 3)
    await d2.entered
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.tradeScanningTop, true)
    store.preferences.budgetDivine = 10
    d2.resolve({ success: true, data: { 'Ring 1': makeSlotResult('Ring 1', 5, 'stale-top-5d') } })
    assert.equal(await p2, false, '批量扫描中途改预算 5->10，过期 5D 批量结果不得回填')
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].listingId, 'auto-5')
    assert.equal(store.hasActiveTask, false, '批量扫描中途改预算 5->10 完成后必须清忙')
    assert.equal(store.tradeScanningTop, false)

    const okRescanTop = await store.scanTradeTop('TestLeague', 3)
    assert.equal(okRescanTop, true, '清忙后以 10D 再次批量扫描必须返回 true')
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].budgetDivine, 10)
    assert.equal(store.hasActiveTask, false)

    // 3. Mid-flight budget change + error rejection & CANCELLED response: no stale error leak, busy cleared, re-scan succeeds!
    const d3Err = enqueueDeferred()
    const p3Err = store.scanTradeSlot('Ring 1', 'TestLeague')
    await d3Err.entered
    store.preferences.budgetDivine = 15
    d3Err.reject(new Error('旧任务网络超时'))
    assert.equal(await p3Err, false)
    assert.equal(store.tradeError, '', '过期任务的异常不得污染当前 tradeError')
    assert.equal(store.hasActiveTask, false, '过期任务异常后所有者仍须清忙')

    const d3Cancel = enqueueDeferred()
    const p3Cancel = store.scanTradeTop('TestLeague', 3)
    await d3Cancel.entered
    store.preferences.budgetDivine = 20
    d3Cancel.resolve({ success: false, error: { code: 'CANCELLED', message: '已取消' } })
    assert.equal(await p3Cancel, false)
    assert.equal(store.tradeError, '')
    assert.equal(store.hasActiveTask, false, '过期任务取消后所有者仍须清忙')

    // 4. Normal (non-stale) error & CANCELLED: error recorded on real failure, NOT on CANCELLED, both clear busy!
    const d4Fail = enqueueDeferred()
    const p4Fail = store.scanTradeSlot('Ring 1', 'TestLeague')
    await d4Fail.entered
    d4Fail.reject(new Error('市集接口限流'))
    assert.equal(await p4Fail, false)
    assert.equal(store.tradeError, '市集接口限流')
    assert.equal(store.hasActiveTask, false)

    const d4Cancel = enqueueDeferred()
    const p4Cancel = store.scanTradeSlot('Ring 1', 'TestLeague')
    await d4Cancel.entered
    d4Cancel.resolve({ success: false, error: { code: 'CANCELLED', message: '已取消' } })
    assert.equal(await p4Cancel, false)
    assert.equal(store.tradeError, '')
    assert.equal(store.hasActiveTask, false)

    // 5. Cancel task 1 -> immediately start task 2 -> task 1 arrives late (both resolve & reject cases):
    //    old task MUST NEVER clear new task's busy flags or overwrite new task's result/error!
    const dOldResolve = enqueueDeferred()
    const pOldResolve = store.scanTradeSlot('Ring 1', 'TestLeague')
    await dOldResolve.entered
    await store.cancelTradeScan()
    assert.equal(store.hasActiveTask, false)

    const dNew = enqueueDeferred()
    const pNew = store.scanTradeSlot('Ring 1', 'TestLeague')
    await dNew.entered
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.tradeScanningSlot, 'Ring 1')

    // Old task resolves late while new task is still running!
    dOldResolve.resolve({ success: true, data: makeSlotResult('Ring 1', 20, 'zombie-old-resolve') })
    assert.equal(await pOldResolve, false)
    assert.equal(store.hasActiveTask, true, '迟到旧任务成功返回绝不可误清正在运行的新任务忙态')
    assert.equal(store.tradeScanningSlot, 'Ring 1')
    assert.notEqual(store.report.tradeResultsBySlot['Ring 1'].recommended[0].listingId, 'zombie-old-resolve')

    // Finish new task cleanly
    dNew.resolve({ success: true, data: makeSlotResult('Ring 1', 20, 'fresh-new-win') })
    assert.equal(await pNew, true)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].listingId, 'fresh-new-win')
    assert.equal(store.hasActiveTask, false)

    // Repeat with late REJECT from old batch task while new batch task is active!
    const dOldReject = enqueueDeferred()
    const pOldReject = store.scanTradeTop('TestLeague', 3)
    await dOldReject.entered
    await store.cancelTradeScan()
    assert.equal(store.hasActiveTask, false)

    const dNewBatch = enqueueDeferred()
    const pNewBatch = store.scanTradeTop('TestLeague', 3)
    await dNewBatch.entered
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.tradeScanningTop, true)

    dOldReject.reject(new Error('迟到旧批量任务异常'))
    assert.equal(await pOldReject, false)
    assert.equal(store.tradeError, '', '迟到旧任务异常不得覆盖新任务错误状态')
    assert.equal(store.hasActiveTask, true, '迟到旧任务异常绝不可误清新批量任务忙态')
    assert.equal(store.tradeScanningTop, true)

    dNewBatch.resolve({ success: true, data: { 'Ring 1': makeSlotResult('Ring 1', 20, 'fresh-batch-win') } })
    assert.equal(await pNewBatch, true)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].listingId, 'fresh-batch-win')
    assert.equal(store.hasActiveTask, false)

    // 6. Browser Pinia dev wrapWithProxy simulation (distinct Proxy `this` per action call):
    //    storeMeta WeakMap keyed by toRaw($state) MUST preserve ownership across per-call Proxies!
    const wrapCall = (actionName, ...args) => {
      const tracked = new Proxy(store, {
        get: (...gArgs) => Reflect.get(...gArgs),
        set: (...sArgs) => Reflect.set(...sArgs)
      })
      return store[actionName].apply(tracked, args)
    }
    const dProxyOld = enqueueDeferred()
    const pProxyOld = wrapCall('scanTradeSlot', 'Ring 1', 'TestLeague')
    await dProxyOld.entered
    await wrapCall('cancelTradeScan')
    const dProxyNew = enqueueDeferred()
    const pProxyNew = wrapCall('scanTradeSlot', 'Ring 1', 'TestLeague')
    await dProxyNew.entered
    dProxyOld.resolve({ success: true, data: makeSlotResult('Ring 1', 20, 'proxy-zombie') })
    assert.equal(await pProxyOld, false)
    assert.equal(store.hasActiveTask, true, 'Pinia Proxy 包装下迟到旧任务绝不可误清新任务忙态')
    assert.equal(store.tradeScanningSlot, 'Ring 1')
    dProxyNew.resolve({ success: true, data: makeSlotResult('Ring 1', 20, 'proxy-winner') })
    assert.equal(await pProxyNew, true)
    assert.equal(store.report.tradeResultsBySlot['Ring 1'].recommended[0].listingId, 'proxy-winner')
    assert.equal(store.hasActiveTask, false)
  } finally {
    electronApi.pobAdvisor.scanTradeSlot = origScanSlot
    electronApi.pobAdvisor.scanTradeTop = origScanTop
    electronApi.pobAdvisor.cancelTask = origCancelTask
    electronApi.pobAdvisor.cancelTradeScan = origCancelTrade
  }
})

test('GPT non-blocking regression (71df24b3 audit): recalculate & analyze distinguish same-task applyTaskFinished update from real session switch/cancel/new task, return true without duplicate apply, and keep busy cleanup intact', async () => {
  const baseSnap = makeHealthySnapshot({
    metrics: {
      primaryDps: 2_000_000, ehp: 60_000,
      str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100,
      fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 35
    }
  })
  const diag = runDiagnostics(baseSnap, { scenario: 'pinnacle' })
  const makeReport = (sessionId, dps = 2_000_000) => ({
    sessionId,
    league: 'TestLeague',
    computeMode: 'local',
    preferences: { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 5 },
    snapshot: { ...baseSnap, metrics: { ...baseSnap.metrics, primaryDps: dps } },
    diagnostics: diag,
    overview: [],
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, selfCrafts: [], slotWeights: [], jewelSlotWeights: [] },
    tradeResultsBySlot: {}
  })

  setActivePinia(createPinia())
  const store = usePobAdvisorStore()
  store.status = { loaded: true, computeMode: 'local', pobInstalled: true, pobDir: 'C:\\mock-pob' }
  store.preferences = { ...createDefaultAdvisorPreferences(), objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 5 }
  store.sortMode = 'max_upgrade'
  store.report = makeReport('sess-init', 2_000_000)

  const origRecalc = electronApi.pobAdvisor.recalculate
  const origAnalyze = electronApi.pobAdvisor.analyze
  const origCancelTask = electronApi.pobAdvisor.cancelTask
  const origSyncMinion = store.syncMinionDraftFromReport.bind(store)
  let syncCalls = 0
  store.syncMinionDraftFromReport = (...args) => {
    syncCalls++
    return origSyncMinion(...args)
  }

  electronApi.pobAdvisor.cancelTask = async () => ({ success: true })

  try {
    // 1. Event arrives BEFORE recalculate IPC response (exact service.js:2592 finishActiveTask -> return report order)
    syncCalls = 0
    const nextReport1 = makeReport('sess-recalc-event-first', 2_500_000)
    let reportRefAfterEvent = null
    electronApi.pobAdvisor.recalculate = async () => {
      store.applyTaskFinished({
        taskId: 'task-recalc-1',
        kind: 'recalculate',
        mode: 'local',
        success: true,
        report: nextReport1
      })
      reportRefAfterEvent = store.report
      return { success: true, data: nextReport1 }
    }
    const okEventFirst = await store.recalculate({ preferences: { objective: 'dps' } })
    assert.equal(okEventFirst, true, '同任务 finishActiveTask 先更新 sessionId 后，recalculate() 必须返回 true 而不是误判过期返回 false')
    assert.equal(store.report.sessionId, 'sess-recalc-event-first')
    assert.equal(store.report, reportRefAfterEvent, '同任务事件已应用后，IPC 返回不得重复重建/覆写 report')
    assert.equal(syncCalls, 1, '同任务事件先到时仅应应用一次，不得重复同步')
    assert.equal(store.hasActiveTask, false, '重算完成后必须正常清忙')
    assert.equal(store.recalculating, false)

    // 2. IPC response arrives BEFORE onTaskFinished event: returns true & late event does NOT re-apply!
    syncCalls = 0
    const nextReport2 = makeReport('sess-recalc-ipc-first', 2_800_000)
    electronApi.pobAdvisor.recalculate = async () => ({ success: true, data: nextReport2 })
    const okIpcFirst = await store.recalculate({ preferences: { objective: 'balanced' } })
    assert.equal(okIpcFirst, true)
    assert.equal(store.report.sessionId, 'sess-recalc-ipc-first')
    const reportRefAfterIpc = store.report
    assert.equal(syncCalls, 1)
    assert.equal(store.hasActiveTask, false)
    // Late event arrives after IPC finished
    store.applyTaskFinished({
      taskId: 'task-recalc-2',
      kind: 'recalculate',
      mode: 'local',
      success: true,
      report: nextReport2
    })
    assert.equal(store.report, reportRefAfterIpc, '返回先到后迟到的同任务完成事件不得重复应用')
    assert.equal(syncCalls, 1)

    // 3. Real external session switch mid-flight -> MUST be treated as genuinely stale (returns false, does NOT overwrite switched session, STILL clears busy!)
    syncCalls = 0
    let resolveSwitched = null
    let markSwitchedEntered = null
    const switchedEntered = new Promise(r => { markSwitchedEntered = r })
    electronApi.pobAdvisor.recalculate = async () => {
      markSwitchedEntered()
      return await new Promise(resolve => { resolveSwitched = resolve })
    }
    const pendingSwitched = store.recalculate({ preferences: { objective: 'ehp' } })
    await switchedEntered
    assert.equal(store.hasActiveTask, true)
    const externalReport = makeReport('sess-external-switched', 9_999_999)
    store.report = externalReport
    // Even if an event from the stale recalculate arrives after external switch, it MUST NOT overwrite externalReport
    store.applyTaskFinished({
      taskId: 'task-recalc-3',
      kind: 'recalculate',
      mode: 'local',
      success: true,
      report: makeReport('sess-stale-after-switch', 1_111_111)
    })
    assert.equal(store.report.sessionId, 'sess-external-switched', '外部切换会话后，旧任务事件不得覆盖新会话')
    resolveSwitched({ success: true, data: makeReport('sess-stale-after-switch', 1_111_111) })
    const okSwitched = await pendingSwitched
    assert.equal(okSwitched, false, '重算中途外部切换会话，旧重算返回必须判过期返回 false')
    assert.equal(store.report.sessionId, 'sess-external-switched', '外部切换的新会话必须保持不被旧重算覆盖')
    assert.equal(store.hasActiveTask, false, '虽因会话切换判过期，但作为任务所有者仍须正确清忙')
    assert.equal(syncCalls, 0)

    // 4. Cancel -> immediately start new recalculate -> old task event & old task resolve arrive late:
    //    old result discarded (false), NEVER clears new task's busy state, NEVER overwrites new task, new task returns true & cleans up!
    syncCalls = 0
    let resolveOldRecalc = null
    let markOldEntered = null
    const oldEntered = new Promise(r => { markOldEntered = r })
    let resolveNewRecalc = null
    let markNewEntered = null
    const newEntered = new Promise(r => { markNewEntered = r })
    let callIdx = 0
    electronApi.pobAdvisor.recalculate = async () => {
      callIdx++
      if (callIdx === 1) {
        markOldEntered()
        return await new Promise(resolve => { resolveOldRecalc = resolve })
      }
      markNewEntered()
      return await new Promise(resolve => { resolveNewRecalc = resolve })
    }

    const pOld = store.recalculate({ preferences: { objective: 'dps' } })
    await oldEntered
    store.taskState.taskId = 'task-old-recalc'
    await store.cancelActiveTask()
    assert.equal(store.hasActiveTask, false)

    const pNew = store.recalculate({ preferences: { objective: 'ehp' } })
    await newEntered
    store.taskState.taskId = 'task-new-recalc'
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.recalculating, true)

    // Late event & late IPC resolve from cancelled old task
    const oldZombieReport = makeReport('sess-old-zombie', 100)
    store.applyTaskFinished({
      taskId: 'task-old-recalc',
      kind: 'recalculate',
      mode: 'local',
      success: true,
      report: oldZombieReport
    })
    resolveOldRecalc({ success: true, data: oldZombieReport })
    assert.equal(await pOld, false, '被取消的旧重算迟到必须返回 false')
    assert.equal(store.hasActiveTask, true, '旧重算迟到绝不可误清新重算任务的忙状态')
    assert.equal(store.recalculating, true)
    assert.notEqual(store.report.sessionId, 'sess-old-zombie')

    // Now finish new task via event-first + IPC return -> returns true, applies once, clears busy!
    const newWinReport = makeReport('sess-new-recalc-win', 3_500_000)
    store.applyTaskFinished({
      taskId: 'task-new-recalc',
      kind: 'recalculate',
      mode: 'local',
      success: true,
      report: newWinReport
    })
    resolveNewRecalc({ success: true, data: newWinReport })
    assert.equal(await pNew, true, '新重算事件先到+返回后到必须返回 true')
    assert.equal(store.report.sessionId, 'sess-new-recalc-win')
    assert.equal(syncCalls, 1, '新重算结果只应应用一次')
    assert.equal(store.hasActiveTask, false)
    assert.equal(store.recalculating, false)

    // 5. Analyze event-first also returns true without duplicate apply
    syncCalls = 0
    const analyzeReport = makeReport('sess-analyze-event-first', 4_200_000)
    electronApi.pobAdvisor.analyze = async () => {
      store.applyTaskFinished({
        taskId: 'task-analyze-1',
        kind: 'analyze',
        mode: 'local',
        success: true,
        report: analyzeReport
      })
      return { success: true, data: analyzeReport }
    }
    assert.equal(await store.analyze({ source: 'code', code: 'mock' }), true)
    assert.equal(store.report.sessionId, 'sess-analyze-event-first')
    assert.equal(syncCalls, 1)
    assert.equal(store.hasActiveTask, false)
  } finally {
    electronApi.pobAdvisor.recalculate = origRecalc
    electronApi.pobAdvisor.analyze = origAnalyze
    electronApi.pobAdvisor.cancelTask = origCancelTask
    store.syncMinionDraftFromReport = origSyncMinion
  }
})

test('[Spec-P1-4 / Spec-P2-3] evaluateSwapHealthImpact uses rawAfterSnap for lightweight afterEval and DiagnosticsSummary top-bar verdict aligns with healthModel blockers', () => {
  // 1. [Spec-P1-4] Lightweight swap replacing a "Hits can't be Evaded" weapon with a normal weapon (no afterSnapshot):
  //    Even when an unrelated non-critical field (e.g. armour) is asymmetric and masked, afterEval MUST evaluate rawAfterSnap
  //    (with the replacement weapon text, NOT stale baseSnapshot weapon text) so no false drift occurs and the low hitChance is detected!
  const baseSnap = makeHealthySnapshot({
    summary: { level: 95, className: 'Duelist', ascendClassName: 'Slayer', mainSocketGroup: 1, mainActiveSkill: 1, mainSkillName: 'Smite' },
    metrics: {
      isAttackSkill: true,
      hitChance: 100,
      hitChanceKnown: true,
      cannotBeEvaded: undefined,
      armour: 18_000,
      armourKnown: true
    },
    slots: [
      {
        slotName: 'Weapon 1',
        equipped: true,
        name: 'Crafted Foil',
        baseName: 'Jewelled Foil',
        rawText: 'Rarity: RARE\nCrafted Foil\nJewelled Foil\nHits can\'t be Evaded\n+25% increased Attack Speed'
      }
    ]
  })
  const beforeMetrics = { ...baseSnap.metrics }
  const afterMetrics = {
    ...baseSnap.metrics,
    hitChance: 82,
    hitChanceKnown: true,
    cannotBeEvaded: undefined,
    armour: undefined,
    armourKnown: false
  }
  const replacementRawText = 'Rarity: RARE\nNew Foil\nJewelled Foil\n+30% increased Attack Speed\n+120% increased Physical Damage'

  const swap = evaluateSwapHealthImpact(baseSnap, beforeMetrics, afterMetrics, {}, {
    slotName: 'Weapon 1',
    replacementRawText
  })
  assert.equal(
    swap.incomparableReasons.some(r => /后态原分或缺陷失真|改变后态阻断项/.test(r)),
    false,
    `afterSnapForEval must use rawAfterSnap instead of stale baseSnapshot (got reasons: ${swap.incomparableReasons.join('; ')})`
  )
  assert.ok(
    swap.rawAfterScore < swap.rawBeforeScore,
    'losing Hits cannot be Evaded with 82% hitChance must drop rawAfterScore'
  )

  // 2. [Spec-P2-3] DiagnosticsSummary top-bar verdict aligns with healthModel blockers/defects
  const noDpsSnap = makeHealthySnapshot({
    metrics: {
      primaryDps: 0,
      totalDps: 0,
      combinedDps: 0,
      totalDotDps: 0
    }
  })
  const hmNoDps = evaluateBuildHealth(noDpsSnap)
  assert.ok(hmNoDps.blockers.some(b => b.code === 'NO_EFFECTIVE_DPS'))
  const summaryNoDps = formatHealthPillarSummary(hmNoDps)
  const verdictNoDps = resolveDiagnosticsHeaderVerdict(
    { healthScore: hmNoDps.healthScoreInt, criticalCount: 0, warningCount: 0, findings: [] },
    summaryNoDps
  )
  assert.equal(verdictNoDps.tone, 'danger')
  assert.ok(verdictNoDps.criticalCount >= 1)
  assert.doesNotMatch(verdictNoDps.verdictTag, /0 红线|构筑健康/)
  assert.match(verdictNoDps.verdictTag, /关键阻断/)

  const uncastableSnap = makeHealthySnapshot({
    metrics: {
      mana: 800,
      manaUnreserved: 10,
      manaUnreservedKnown: true,
      manaCost: 45,
      effectiveCastPool: 10,
      effectiveCastPoolKnown: true
    }
  })
  const hmUncastable = evaluateBuildHealth(uncastableSnap)
  assert.ok(hmUncastable.blockers.some(b => b.code === 'SKILL_UNCASTABLE'))
  const verdictUncastable = resolveDiagnosticsHeaderVerdict(
    { healthScore: hmUncastable.healthScoreInt, criticalCount: 0, warningCount: 1, findings: [{ severity: 'warning', title: '未保留魔力低于主技能蓝耗' }] },
    formatHealthPillarSummary(hmUncastable)
  )
  assert.equal(verdictUncastable.tone, 'danger')
  assert.ok(verdictUncastable.criticalCount >= 1)
  assert.match(verdictUncastable.verdictTag, /关键阻断/)
})

test('NO_EFFECTIVE_DPS 阻断在吞噬烈焰（Voracious Flame）或先祖魂约（Ancestral Bond）生效时给出精准归因提示', () => {
  const vfSnap = makeHealthySnapshot({
    summary: { mainSkillName: 'Storm Burst of Repulsion', mainSocketGroup: 3 },
    metrics: {
      primaryDps: 0,
      totalDps: 0,
      combinedDps: 0,
      totalDotDps: 0,
      fireHitAverage: 0,
      allocatedKeystones: ['Ancestral Bond', 'Voracious Flame']
    },
    skills: [{
      index: 3,
      isMain: true,
      activeSkillName: 'Storm Burst of Repulsion',
      gems: [
        { name: 'Storm Burst of Repulsion', enabled: true },
        { name: 'Spell Totem', enabled: true }
      ]
    }]
  })
  const hmVf = evaluateBuildHealth(vfSnap)
  const vfBlocker = hmVf.blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(vfBlocker)
  assert.match(vfBlocker.detail, /吞噬烈焰|Voracious Flame/)
  assert.match(vfBlocker.detail, /Militant Faith|永恒珠宝/)

  const abSnap = makeHealthySnapshot({
    summary: { mainSkillName: 'Storm Burst of Repulsion', mainSocketGroup: 3 },
    metrics: {
      primaryDps: 0,
      totalDps: 0,
      combinedDps: 0,
      totalDotDps: 0,
      isMinionSkill: false,
      allocatedKeystones: ['Ancestral Bond']
    },
    skills: [{
      index: 3,
      isMain: true,
      activeSkillName: 'Storm Burst of Repulsion',
      gems: [
        { name: 'Storm Burst of Repulsion', enabled: true },
        { name: 'Spell Totem', enabled: false }
      ]
    }]
  })
  const hmAb = evaluateBuildHealth(abSnap)
  const abBlocker = hmAb.blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(abBlocker)
  assert.match(abBlocker.detail, /先祖魂约|Ancestral Bond/)

  // P1-2: Reverse cases — fire hit or fire DoT/ignite builds with low DPS + Voracious Flame must NOT be blamed on Voracious Flame
  const fireHitVfSnap = makeHealthySnapshot({
    summary: { mainSkillName: 'Fireball', mainSocketGroup: 1 },
    metrics: {
      primaryDps: 60,
      totalDps: 60,
      combinedDps: 60,
      totalDotDps: 0,
      fireHitAverage: 45,
      fireDotDps: 0,
      igniteDps: 0,
      allocatedKeystones: ['Voracious Flame']
    },
    skills: [{
      index: 1,
      isMain: true,
      activeSkillName: 'Fireball',
      gems: [{ name: 'Fireball', enabled: true }]
    }]
  })
  const fireHitBlocker = evaluateBuildHealth(fireHitVfSnap).blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(fireHitBlocker)
  assert.doesNotMatch(fireHitBlocker.detail, /吞噬烈焰|Voracious Flame/, '存在火焰击中伤害时不应误归因吞噬烈焰')

  const fireDotVfSnap = makeHealthySnapshot({
    summary: { mainSkillName: 'Righteous Fire', mainSocketGroup: 1 },
    metrics: {
      primaryDps: 80,
      totalDps: 0,
      combinedDps: 80,
      totalDotDps: 80,
      fireHitAverage: 0,
      fireDotDps: 80,
      igniteDps: 0,
      allocatedKeystones: ['Voracious Flame']
    },
    skills: [{
      index: 1,
      isMain: true,
      activeSkillName: 'Righteous Fire',
      gems: [{ name: 'Righteous Fire', enabled: true }]
    }]
  })
  const fireDotBlocker = evaluateBuildHealth(fireDotVfSnap).blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(fireDotBlocker)
  assert.doesNotMatch(fireDotBlocker.detail, /吞噬烈焰|Voracious Flame/, '存在火焰持续/点燃伤害时不应误归因吞噬烈焰')

  // P1-B: Dual keystones (Ancestral Bond + Voracious Flame) with self-cast fire skill must blame Ancestral Bond first,
  // while totem non-fire skill must blame Voracious Flame.
  for (const selfSkill of ['Fireball', 'Righteous Fire']) {
    const dualSelfSnap = makeHealthySnapshot({
      summary: { mainSkillName: selfSkill, mainSocketGroup: 1 },
      metrics: {
        primaryDps: 0,
        totalDps: 0,
        combinedDps: 0,
        totalDotDps: 0,
        fireHitAverage: 0,
        fireDotDps: 0,
        igniteDps: 0,
        isMinionSkill: false,
        allocatedKeystones: ['Ancestral Bond', 'Voracious Flame']
      },
      skills: [{
        index: 1,
        isMain: true,
        activeSkillName: selfSkill,
        gems: [{ name: selfSkill, enabled: true }]
      }]
    })
    const dualSelfBlocker = evaluateBuildHealth(dualSelfSnap).blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
    assert.ok(dualSelfBlocker)
    assert.match(dualSelfBlocker.detail, /先祖魂约|Ancestral Bond/, `双基石自施 ${selfSkill} 应先归因先祖魂约`)
    assert.doesNotMatch(dualSelfBlocker.detail, /吞噬烈焰|Voracious Flame/)
  }

  const dualTotemArcSnap = makeHealthySnapshot({
    summary: { mainSkillName: 'Arc', mainSocketGroup: 1 },
    metrics: {
      primaryDps: 0,
      totalDps: 0,
      combinedDps: 0,
      totalDotDps: 0,
      fireHitAverage: 0,
      fireDotDps: 0,
      igniteDps: 0,
      isMinionSkill: false,
      allocatedKeystones: ['Ancestral Bond', 'Voracious Flame']
    },
    skills: [{
      index: 1,
      isMain: true,
      activeSkillName: 'Arc',
      gems: [
        { name: 'Arc', enabled: true },
        { name: 'Spell Totem', enabled: true }
      ]
    }]
  })
  const dualTotemBlocker = evaluateBuildHealth(dualTotemArcSnap).blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(dualTotemBlocker)
  assert.match(dualTotemBlocker.detail, /吞噬烈焰|Voracious Flame/, '双基石 + 图腾非火焰技能应归因吞噬烈焰')

  // P1 (Round 3): Same socket group containing unrelated active Decoy Totem alongside self-cast Fireball
  // must blame Ancestral Bond in both authoritative (mainSkillIsProxy=false) and legacy fallback paths.
  for (const [label, extraMetrics, decoyIsSupport] of [
    ['authoritative mainSkillIsProxy=false', { mainSkillIsProxy: false, isTotemSkill: false }, false],
    ['legacy fallback with isSupport=false', {}, false],
    ['legacy fallback with untyped gems', {}, undefined]
  ]) {
    const mixedSnap = makeHealthySnapshot({
      summary: { mainSkillName: 'Fireball', mainSocketGroup: 1 },
      metrics: {
        primaryDps: 0,
        totalDps: 0,
        combinedDps: 0,
        totalDotDps: 0,
        fireHitAverage: 0,
        fireDotDps: 0,
        igniteDps: 0,
        isMinionSkill: false,
        allocatedKeystones: ['Ancestral Bond', 'Voracious Flame'],
        ...extraMetrics
      },
      skills: [{
        index: 1,
        isMain: true,
        activeSkillName: 'Fireball',
        gems: [
          { name: 'Fireball', enabled: true, ...(decoyIsSupport !== undefined ? { isSupport: false } : {}) },
          { name: 'Decoy Totem', enabled: true, ...(decoyIsSupport !== undefined ? { isSupport: decoyIsSupport } : {}) }
        ]
      }]
    })
    const mixedBlocker = evaluateBuildHealth(mixedSnap).blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
    assert.ok(mixedBlocker, label)
    assert.match(mixedBlocker.detail, /先祖魂约|Ancestral Bond/, `${label}: 同组混插 Decoy Totem 不应误判主技能为图腾`)
    assert.doesNotMatch(mixedBlocker.detail, /吞噬烈焰|Voracious Flame/, label)
  }
})
