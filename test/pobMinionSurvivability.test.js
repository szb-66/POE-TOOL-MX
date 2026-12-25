import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  computeEffectiveMinionSurvPct,
  resolveCardRoiDisplay,
  resolveMinionScoreWeights
} from '../shared/pobAdvisor.js'
import { evaluateConstraints, scoreDelta } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { BENCH_CRAFTS } from '../electron/modules/pobAdvisor/craftSimulator.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { evaluateBuildHealthV2, evaluateSwapHealthImpact } from '../electron/modules/pobAdvisor/healthModel.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { buildSelfCraftCandidates } from '../electron/modules/pobAdvisor/selfCraftAdvisor.js'
import { buildRelaxedFallbackQuery, buildWeightedTradeQuery } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { HeadlessPobRuntime } from '../electron/modules/pobAdvisor/runtime.js'
import {
  formatMinionDeltaBadge,
  formatMinionSurvivalBadges
} from '../src/domains/pobAdvisor/swapHealthDisplay.js'

const LOCAL_POB_DIR = 'G:\\流放之路相关\\PoeCharm-main\\PathOfBuildingCommunity-Portable'
const LOCAL_POB_PARENT = 'G:\\流放之路相关\\PoeCharm-main'
const LOCAL_PYTHON_CANDIDATES = [
  process.env.POE_TEST_PYTHON,
  'G:\\gitub\\code.git\\流放助手\\.runtime\\python-runtime\\python.exe'
].filter(Boolean)

function resolveTestPython() {
  for (const p of LOCAL_PYTHON_CANDIDATES) {
    if (p && fs.existsSync(p)) return p
  }
  return ''
}

function makeBasePlayerMetrics(overrides = {}) {
  return {
    primaryDps: 2_800_000,
    totalDps: 2_800_000,
    minionDps: 700_000,
    minionTotalDps: 2_800_000,
    activeDpsField: 'MinionDPS',
    isMinionSkill: true,
    isAttackSkill: false,
    isSpellSkill: true,
    life: 4800,
    lifeUnreserved: 4800,
    energyShield: 1200,
    ehp: 58000,
    physMaxHit: 18000,
    fireMaxHit: 42000,
    coldMaxHit: 42000,
    lightningMaxHit: 42000,
    chaosMaxHit: 14000,
    fireRes: 75,
    fireResMax: 75,
    fireResOverCap: 28,
    coldRes: 75,
    coldResMax: 75,
    coldResOverCap: 25,
    lightningRes: 75,
    lightningResMax: 75,
    lightningResOverCap: 24,
    chaosRes: 35,
    chaosResMax: 75,
    armour: 24000,
    evasion: 1200,
    spellSuppressionChance: 0,
    attackBlockChance: 65,
    spellBlockChance: 65,
    mana: 1000,
    manaUnreserved: 180,
    manaUnreservedKnown: true,
    manaCost: 22,
    effectiveCastPool: 180,
    speed: 2.0,
    str: 160,
    reqStr: 155,
    dex: 115,
    reqDex: 111,
    int: 260,
    reqInt: 155,
    netLifeRegen: 450,
    netLifeRegenKnown: true,
    lifeRegen: 450,
    netEsRegen: 120,
    netEsRegenKnown: true,
    netManaRegen: 48,
    allocatedKeystones: [],
    ...overrides
  }
}

function makeHealthyMainMinionMetrics(overrides = {}) {
  return {
    minionSurvivalKnown: true,
    minionSurvivalTier: 'critical',
    minionSurvivalProtected: true,
    hasMinionInstability: false,
    minionLife: 32000,
    minionEnergyShield: 2500,
    minionEhp: 95000,
    minionPhysMaxHit: 26000,
    minionEleMaxHit: 68000,
    minionFireRes: 75,
    minionFireResMax: 75,
    minionFireResOverCap: 15,
    minionColdRes: 75,
    minionColdResMax: 75,
    minionColdResOverCap: 15,
    minionLightningRes: 75,
    minionLightningResMax: 75,
    minionLightningResOverCap: 15,
    minionChaosRes: 30,
    minionChaosResMax: 75,
    minionLifeRegen: 900,
    minionEsRegen: 80,
    minionLifeLeechRate: 0,
    minionArmour: 4200,
    minionBlockChance: 35,
    minionSpellBlockChance: 25,
    ...overrides
  }
}

test('1. Adaptive ternary scoring matches Lua contract and shifts weight when minion is fragile', () => {
  // Non-minion / legacy delta strictly preserves 60/40, 90/10, 25/75
  const legacyDelta = { dpsPct: 10, ehpPct: 5 }
  assert.equal(scoreDelta(legacyDelta, 'balanced'), 8.0)
  assert.equal(scoreDelta(legacyDelta, 'dps'), 9.5)
  assert.equal(scoreDelta(legacyDelta, 'ehp'), 6.25)

  // Healthy protected minion: balanced = 0.54 / 0.32 / 0.14
  const healthyWeights = resolveMinionScoreWeights('balanced', false)
  assert.deepEqual(healthyWeights, { dpsWeight: 0.54, ehpWeight: 0.32, minionWeight: 0.14 })
  const healthyDelta = {
    dpsPct: 10,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: false,
    minionLifePct: 10,
    minionEhpPct: 10,
    minionEffectiveSurvPct: 10
  }
  assert.equal(scoreDelta(healthyDelta, 'balanced'), 6.8)

  // Fragile protected minion: balanced = 0.45 / 0.25 / 0.30
  // Compare pure tiny DPS upgrade (+4% DPS, 0% minion surv) vs minion survival upgrade (+1% DPS, +18% minion surv)
  const fragileSmallDps = {
    dpsPct: 4,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: true,
    minionLifePct: 0,
    minionEhpPct: 0,
    minionEffectiveSurvPct: 0
  }
  const fragileSurvUpgrade = {
    dpsPct: 1,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: true,
    minionLifePct: 18,
    minionEhpPct: 20,
    minionPhysMaxHitPct: 15
  }
  const effSurv = computeEffectiveMinionSurvPct(fragileSurvUpgrade)
  assert.ok(effSurv > 15, `expected effective minion surv > 15, got ${effSurv}`)
  assert.ok(
    scoreDelta(fragileSurvUpgrade, 'balanced') > scoreDelta(fragileSmallDps, 'balanced'),
    'when minion is fragile, minion survival gear/passive should outscore tiny pure DPS upgrade'
  )

  // ROI tooltip surfaces minion survival when active
  const roi = resolveCardRoiDisplay({
    score: 5.85,
    priceText: '1 D',
    delta: fragileSurvUpgrade
  }, { objective: 'balanced' })
  assert.ok(roi && roi.tooltip.includes('召唤生存'), `ROI tooltip should mention minion survival: ${roi?.tooltip}`)
})

test('2. Constraint guard intercepts main minion res uncap, chaos drop, life cliff, sustain drop and allows fragile ehp survival swap', () => {
  const before = makeBasePlayerMetrics(makeHealthyMainMinionMetrics())

  // 2a. Elemental res uncap
  const afterUncap = { ...before, minionFireRes: 62 }
  const resUncapCheck = evaluateConstraints({
    before,
    after: afterUncap,
    delta: { dpsPct: 8, ehpPct: 1, minionSurvivalActive: true, minionLifePct: 0, minionEhpPct: -20 }
  })
  assert.equal(resUncapCheck.passed, false)
  assert.ok(resUncapCheck.violations.some(v => v.code === 'MINION_RES_UNCAP'))

  // 2b. Critical minion chaos res dropping negative
  const afterNegChaos = { ...before, minionChaosRes: -10 }
  const chaosCheck = evaluateConstraints({
    before,
    after: afterNegChaos,
    delta: { dpsPct: 6, ehpPct: 0, minionSurvivalActive: true }
  })
  assert.equal(chaosCheck.passed, false)
  assert.ok(chaosCheck.violations.some(v => v.code === 'MINION_CHAOS_RES_DROP'))

  // 2c. Critical minion life drop >= 12%
  const afterLifeCliff = { ...before, minionLife: 26000, minionEhp: 76000 }
  const lifeCheck = evaluateConstraints({
    before,
    after: afterLifeCliff,
    delta: { dpsPct: 10, ehpPct: 2, minionSurvivalActive: true, minionLifePct: -18.8, minionEhpPct: -20 }
  })
  assert.equal(lifeCheck.passed, false)
  assert.ok(lifeCheck.violations.some(v => v.code === 'MINION_SURVIVAL_REGRESSION'))

  // 2d. Minion regen cliff
  const afterRegenDrop = { ...before, minionLifeRegen: 200 }
  const sustainCheck = evaluateConstraints({
    before,
    after: afterRegenDrop,
    delta: { dpsPct: 4, ehpPct: 0, minionSurvivalActive: true }
  })
  assert.equal(sustainCheck.passed, false)
  assert.ok(sustainCheck.violations.some(v => v.code === 'MINION_SUSTAIN_DROP'))

  // 2e. In ehp objective with fragile minion, strong minion survival gear passes even when player EHP is flat (0%)
  const fragileBefore = makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 58, minionLife: 10500 }))
  const fragileAfter = { ...fragileBefore, minionFireRes: 75, minionLife: 13500, minionEhp: 58000 }
  const ehpUpgradeCheck = evaluateConstraints({
    before: fragileBefore,
    after: fragileAfter,
    delta: {
      dpsPct: 0.5,
      ehpPct: 0,
      minionSurvivalActive: true,
      minionFragile: true,
      minionLifePct: 28.6,
      minionEhpPct: 35,
      minionPhysMaxHitPct: 25,
      minionEffectiveSurvPct: 28
    },
    isTradeUpgrade: true,
    preferences: { objective: 'ehp' }
  })
  assert.equal(ehpUpgradeCheck.passed, true, `expected minion defensive upgrade to pass ehp mode, violations=${JSON.stringify(ehpUpgradeCheck.violations)}`)
})

test('3. Auxiliary minion Top-K guard intercepts AG/Spectre resistance & survival regression', () => {
  const before = makeBasePlayerMetrics({
    activeDpsField: 'MinionDPS',
    minionSurvivalKnown: true,
    minionSurvivalTier: 'temporary',
    minionSurvivalProtected: false,
    auxMinionSurvival: [
      {
        key: '3:animate guardian',
        skillName: 'Animate Guardian',
        tier: 'critical',
        protected: true,
        known: true,
        life: 52000,
        ehp: 160000,
        physMaxHit: 42000,
        fireRes: 75,
        fireResMax: 75,
        coldRes: 75,
        coldResMax: 75,
        lightningRes: 75,
        lightningResMax: 75,
        chaosRes: 20,
        chaosResMax: 75
      }
    ]
  })
  const afterAgUncap = {
    ...before,
    auxMinionSurvival: [
      {
        ...before.auxMinionSurvival[0],
        fireRes: 55,
        chaosRes: -5,
        life: 39000,
        ehp: 95000,
        physMaxHit: 31000
      }
    ]
  }
  const check = evaluateConstraints({
    before,
    after: afterAgUncap,
    delta: { dpsPct: 9, ehpPct: 1, minionSurvivalActive: false }
  })
  assert.equal(check.passed, false)
  const codes = new Set(check.violations.map(v => v.code))
  assert.ok(codes.has('AUX_MINION_RES_UNCAP'))
  assert.ok(codes.has('AUX_MINION_CHAOS_RES_DROP'))
  assert.ok(codes.has('AUX_MINION_SURVIVAL_REGRESSION'))
})

test('4. Temporary, undamagable, Minion Instability, and legacy online responses are cleanly exempted without false positives', () => {
  // 4a. Minion Instability build: dropping minion res/life must NOT trigger minion survival violations or diagnostics
  const miMetrics = makeBasePlayerMetrics({
    minionSurvivalKnown: true,
    minionSurvivalTier: 'exempt',
    minionSurvivalProtected: false,
    hasMinionInstability: true,
    minionLife: 8000,
    minionFireRes: 20,
    minionColdRes: 20,
    minionLightningRes: 20,
    minionChaosRes: -40
  })
  const miSnap = {
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Summon Raging Spirit' },
    metrics: miMetrics,
    minionSurvivalList: [
      {
        key: '1:summon raging spirit',
        skillName: 'Summon Raging Spirit',
        isMain: true,
        tier: 'exempt',
        protected: false,
        known: true,
        hasMinionInstability: true,
        life: 8000,
        fireRes: 20,
        fireResMax: 75,
        coldRes: 20,
        coldResMax: 75,
        lightningRes: 20,
        lightningResMax: 75,
        chaosRes: -40
      }
    ],
    slots: [],
    flasks: [],
    skills: []
  }
  const miDiag = runDiagnostics(miSnap)
  assert.equal(miDiag.findings.some(f => f.title.includes('召唤物')), false, 'MI build must not get minion survivability warnings')
  assert.equal(miDiag.healthModel.subItemStatuses.minionSurvival, undefined, 'MI build must not include minionSurvival health sub-item')
  assert.deepEqual(formatMinionSurvivalBadges(miSnap), [])

  const miCheck = evaluateConstraints({
    before: miMetrics,
    after: { ...miMetrics, minionFireRes: 0, minionLife: 4000 },
    delta: { dpsPct: 5, ehpPct: 0, minionSurvivalActive: false }
  })
  assert.equal(miCheck.passed, true)

  // 4b. Legacy online PoB response (NO minionSurvivalKnown / minionSurvivalList / auxMinionSurvival)
  const legacyMetrics = makeBasePlayerMetrics()
  const legacySnap = {
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Raise Spectre' },
    metrics: legacyMetrics,
    slots: [],
    flasks: [],
    skills: []
  }
  const legacyDiag = runDiagnostics(legacySnap)
  assert.equal(legacyDiag.findings.some(f => f.title.includes('召唤物')), false)
  assert.equal(legacyDiag.healthModel.subItemStatuses.minionSurvival, undefined)
  assert.deepEqual(formatMinionSurvivalBadges(legacySnap), [])
  const legacyCheck = evaluateConstraints({
    before: legacyMetrics,
    after: { ...legacyMetrics, primaryDps: 3_100_000 },
    delta: { dpsPct: 10.7, ehpPct: 0 }
  })
  assert.equal(legacyCheck.passed, true)
  assert.equal(legacyCheck.score, Number((10.7 * 0.6).toFixed(2)))
})

test('5. Diagnostics, HealthModel v2.4, SelfCraft, TradeAdvisor, and UI formatters reflect protected minions & Elementalist auto_resummon', () => {
  const fragileSnap = pobLocalizer.localizeSnapshot({
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Raise Spectre' },
    metrics: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({
      minionLife: 9500,
      minionPhysMaxHit: 11000,
      minionFireRes: 58,
      minionChaosRes: -15,
      minionLifeRegen: 40
    })),
    minionSurvivalList: [
      {
        key: '1:raise spectre',
        skillName: 'Raise Spectre',
        minionName: 'Forged Frostbearer',
        isMain: true,
        tier: 'critical',
        protected: true,
        known: true,
        life: 9500,
        energyShield: 0,
        ehp: 24000,
        physMaxHit: 11000,
        eleMaxHit: 18000,
        fireRes: 58,
        fireResMax: 75,
        coldRes: 75,
        coldResMax: 75,
        lightningRes: 75,
        lightningResMax: 75,
        chaosRes: -15,
        chaosResMax: 75,
        lifeRegen: 40,
        esRegen: 0,
        lifeLeechRate: 0
      },
      {
        key: '4:summon chaos golem',
        skillName: 'Summon Chaos Golem',
        isMain: false,
        tier: 'auto_resummon',
        protected: false,
        known: true,
        life: 16000,
        energyShield: 0,
        ehp: 45000,
        physMaxHit: 19000,
        fireRes: 50,
        fireResMax: 75,
        coldRes: 50,
        coldResMax: 75,
        lightningRes: 50,
        lightningResMax: 75,
        chaosRes: 20,
        chaosResMax: 75,
        lifeRegen: 300
      }
    ],
    slots: [
      {
        slotName: 'Ring 1',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Bone Ring',
        baseName: 'Bone Ring',
        raw: 'Rarity: RARE\nDoom Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+70 to maximum Life\n+35% to Fire Resistance\n'
      }
    ],
    flasks: [],
    skills: []
  })

  // Diagnostics flags critical ele uncap, negative chaos res, fragile life, weak sustain, AND info-only for auto_resummon golem
  const diag = runDiagnostics(fragileSnap)
  assert.ok(diag.findings.some(f => f.severity === 'critical' && f.title.includes('元素抗性未达上限')))
  assert.ok(diag.findings.some(f => f.severity === 'critical' && f.title.includes('混沌抗性为负')))
  assert.ok(diag.findings.some(f => f.severity === 'warning' && f.title.includes('血量或物理一击线偏低')))
  assert.ok(diag.findings.some(f => f.severity === 'warning' && f.title.includes('缺少持续回复')))
  const autoInfo = diag.findings.find(f => f.severity === 'info' && f.title.includes('原始霸主'))
  assert.ok(autoInfo, 'auto_resummon golem should emit info finding naming 原始霸主')
  assert.ok(autoInfo.detail.includes('免疫全部元素伤害'), 'auto_resummon detail should note elemental damage immunity')
  assert.ok(!autoInfo.title.includes('原初契约') && !autoInfo.detail.includes('原初契约'), 'must not use wrong name 原初契约')

  // HealthModel v2.4 adds minionSurvival sub-item & blocker; fixing minion res/life strictly improves healthScore
  const healthFragile = evaluateBuildHealthV2(fragileSnap)
  assert.equal(healthFragile.subItemStatuses.minionSurvival, 'applicable')
  assert.ok(healthFragile.blockers.some(b => b.code === 'MINION_ELE_RES_UNCAP'))

  const fixedMetrics = makeBasePlayerMetrics(makeHealthyMainMinionMetrics())
  const swapImpact = evaluateSwapHealthImpact(fragileSnap, fragileSnap.metrics, fixedMetrics, {
    dpsPct: 0,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionLifePct: 236,
    minionEhpPct: 295
  })
  assert.equal(swapImpact.comparable, true)
  assert.ok(swapImpact.healthDelta > 5, `fixing uncapped fragile minion should noticeably raise healthScore, got ${swapImpact.healthDelta}`)

  // P1-1: Verify ModMaster.lua bench craft legality (slots, affix type, real values)
  assert.equal(BENCH_CRAFTS.some(c => c.id === 'minion_life_gear'), false, 'illegal minion_life_gear prefix must be removed')
  const resBench = BENCH_CRAFTS.find(c => c.id === 'minion_res_jewellery')
  assert.ok(resBench && resBench.affix === 'suffix')
  assert.deepEqual(resBench.mods, ['+9% to all Elemental Resistances', 'Minions have +12% to all Elemental Resistances'])
  const shieldLifeBench = BENCH_CRAFTS.find(c => c.id === 'minion_life_shield')
  assert.ok(shieldLifeBench && shieldLifeBench.affix === 'suffix' && shieldLifeBench.itemTypes.includes('Shield'))
  const ringLifeBench = BENCH_CRAFTS.find(c => c.id === 'minion_life_ring')
  assert.ok(ringLifeBench && ringLifeBench.affix === 'suffix')

  // SelfCraft legality across slots: Helmet/Gloves/Quiver get ZERO minion life bench crafts; Shield/Ring open suffix get legal crafts; full 6-mod ring gets 0
  const multiSlotFragileSnap = {
    ...fragileSnap,
    slots: [
      {
        slotName: 'Ring 1',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Bone Ring',
        baseName: 'Bone Ring',
        raw: 'Rarity: RARE\nDoom Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+70 to maximum Life\n+35% to Fire Resistance\n'
      },
      {
        slotName: 'Ring 2',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Full Bone Ring',
        baseName: 'Bone Ring',
        raw: 'Rarity: RARE\nFull Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+70 to maximum Life\n+50 to maximum Mana\n+40 to maximum Energy Shield\n+35% to Fire Resistance\n+35% to Cold Resistance\n+35% to Lightning Resistance\n'
      },
      {
        slotName: 'Helmet',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Bone Helmet',
        baseName: 'Bone Helmet',
        raw: 'Rarity: RARE\nMinion Crown\nBone Helmet\nItem Level: 84\nImplicits: 1\nMinions deal 20% increased Damage\n+70 to maximum Life\n+35% to Fire Resistance\n'
      },
      {
        slotName: 'Gloves',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Sorcerer Gloves',
        baseName: 'Sorcerer Gloves',
        raw: 'Rarity: RARE\nSilk Touch\nSorcerer Gloves\nItem Level: 84\nImplicits: 0\n+60 to maximum Life\n+30% to Cold Resistance\n'
      },
      {
        slotName: 'Weapon 2',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Titanium Spirit Shield',
        baseName: 'Titanium Spirit Shield',
        raw: 'Rarity: RARE\nAegis Ward\nTitanium Spirit Shield\nItem Level: 84\nImplicits: 0\n+80 to maximum Life\n+35% to Fire Resistance\n'
      }
    ]
  }
  const selfCraftCands = buildSelfCraftCandidates({ snapshot: multiSlotFragileSnap, slotWeights: [], objective: 'balanced' })
  assert.ok(
    selfCraftCands.some(c => c.slotName === 'Ring 1' && c.variantId === 'bench:minion_res_jewellery' && c.rawText.includes('Minions have +12% to all Elemental Resistances') && c.rawText.includes('+9% to all Elemental Resistances')),
    'Ring 1 open suffix should propose hybrid +9% player / +12% minion ele res bench craft'
  )
  assert.ok(
    selfCraftCands.some(c => c.slotName === 'Ring 1' && c.variantId === 'bench:minion_life_ring' && c.rawText.includes('Minions have 15% increased maximum Life')),
    'Ring 1 open suffix should propose 15% minion life suffix'
  )
  assert.ok(
    selfCraftCands.some(c => c.slotName === 'Weapon 2' && c.variantId === 'bench:minion_life_shield' && c.rawText.includes('Minions have 20% increased maximum Life')),
    'Shield open suffix should propose 20% minion life suffix'
  )
  assert.equal(
    selfCraftCands.some(c => (c.slotName === 'Helmet' || c.slotName === 'Gloves') && c.variantId.startsWith('bench:') && c.variantId.includes('minion_life')),
    false,
    'Helmet and Gloves must NEVER receive illegal minion life bench craft'
  )
  assert.equal(
    selfCraftCands.some(c => c.slotName === 'Ring 2' && c.variantId.startsWith('bench:')),
    false,
    'Full 6-mod Ring 2 must NOT receive any bench craft'
  )
  // Quiver in Weapon 2 must NEVER receive Shield-only minion_life_shield
  const quiverSnap = {
    ...fragileSnap,
    slots: [{
      slotName: 'Weapon 2',
      equipped: true,
      isUnique: false,
      rarity: 'RARE',
      corrupted: false,
      name: 'Broadhead Arrow Quiver',
      baseName: 'Broadhead Arrow Quiver',
      raw: 'Rarity: RARE\nViper Spike\nBroadhead Arrow Quiver\nItem Level: 84\nImplicits: 0\n+60 to maximum Life\n+25% to Fire Resistance\n'
    }]
  }
  const quiverCands = buildSelfCraftCandidates({ snapshot: quiverSnap, slotWeights: [], objective: 'balanced' })
  assert.equal(quiverCands.some(c => c.variantId === 'bench:minion_life_shield'), false, 'Quiver must not receive shield-only minion life craft')

  // TradeAdvisor adds explicit.stat_1423639565 weight when slotGap.minionEleResGap >= 12 or fallback after MINION_RES_UNCAP
  const weightedQuery = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Ring 1',
      itemType: 'Ring',
      slotGap: { minionEleResGap: 20 },
      statWeights: [{ id: 'explicit.stat_1589917703', weight: 0.4 }]
    }
  })
  const weightFilters = weightedQuery.query.stats.find(g => g.type === 'weight')?.filters || []
  assert.ok(weightFilters.some(f => f.id === 'explicit.stat_1423639565'))

  const fallbackQuery = buildRelaxedFallbackQuery({
    slotWeightEntry: {
      slotName: 'Ring 1',
      itemType: 'Ring',
      slotGap: { minionEleResGap: 0 },
      statWeights: [{ id: 'explicit.stat_1589917703', weight: 0.4 }]
    },
    violationCounts: { MINION_RES_UNCAP: 3 }
  })
  const fbWeightFilters = fallbackQuery.payload.query.stats.find(g => g.type === 'weight')?.filters || []
  assert.ok(fbWeightFilters.some(f => f.id === 'explicit.stat_1423639565'))

  // UI formatters produce concise badges & tooltips (P2-1: 原始霸主 + 元素免疫)
  const badges = formatMinionSurvivalBadges(fragileSnap)
  assert.equal(badges.length, 2)
  assert.equal(badges[0].statusTone, 'danger')
  assert.equal(badges[1].statusTone, 'info')
  assert.ok(badges[0].tooltip.includes('防暴毙自动守护'))
  assert.ok(badges[1].shortText.includes('元素免疫'), `auto_resummon badge should show 元素免疫, got ${badges[1].shortText}`)
  assert.ok(badges[1].tooltip.includes('原始霸主') && !badges[1].tooltip.includes('原初契约'))

  const deltaBadge = formatMinionDeltaBadge({
    delta: {
      minionSurvivalActive: true,
      minionEffectiveSurvPct: 16.4,
      minionLifePct: 14.2,
      minionEhpPct: 19.5,
      minionFireResDiff: 12
    }
  })
  assert.ok(deltaBadge)
  assert.equal(deltaBadge.tone, 'up')
  assert.ok(deltaBadge.text.includes('+16.4%'))
  assert.ok(deltaBadge.tooltip.includes('火 +12%'))
})

test('6. P1-5 Lua/JS exact formula & hard-constraint parity (< 1e-9 across shared vectors) + P2-2 multiline tooltip & naming hygiene', (t) => {
  // P2-1 & P2-2 static hygiene checks
  const diagVue = fs.readFileSync(path.resolve('src/domains/pobAdvisor/DiagnosticsSummary.vue'), 'utf8')
  const recVue = fs.readFileSync(path.resolve('src/domains/pobAdvisor/UpgradeRecommendations.vue'), 'utf8')
  assert.ok(diagVue.includes('white-space: pre-line') && diagVue.includes('badge.tooltip'), 'DiagnosticsSummary minion tooltip must use multiline template slot')
  assert.equal(recVue.includes(':content="resolveMinionDelta('), false, 'UpgradeRecommendations must not collapse multiline minion tooltips into :content attribute')
  const minionTooltipMatches = recVue.match(/white-space: pre-line[\s\S]{0,80}resolveMinionDelta\(/g) || []
  assert.ok(minionTooltipMatches.length >= 10, `expected >= 10 multiline minion tooltip slots in UpgradeRecommendations.vue, got ${minionTooltipMatches.length}`)
  for (const rel of [
    'electron/modules/pobAdvisor/diagnostics.js',
    'electron/modules/pobAdvisor/healthModel.js',
    'electron/modules/pobAdvisor/lua/advisor_bridge.lua',
    'src/domains/pobAdvisor/swapHealthDisplay.js'
  ]) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8')
    assert.equal(content.includes('原初契约'), false, `${rel} must not contain stale mistranslation 原初契约`)
  }

  // P1-5 exact Lua/JS parity via real lua51.dll executing the exact functions from advisor_bridge.lua
  const pythonExe = resolveTestPython()
  if (!fs.existsSync(LOCAL_POB_DIR) || !pythonExe) {
    t.skip('Local PoB lua51.dll or Python runtime not present in this environment')
    return
  }

  const sharedVectors = [
    {
      name: 'healthy_positive',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics()),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionLife: 36800, minionEhp: 114000, minionPhysMaxHit: 29900 })),
      delta: { dpsPct: 5.5, ehpPct: 2.1, minionSurvivalActive: true, minionFragile: false, minionLifePct: 15, minionEhpPct: 20, minionPhysMaxHitPct: 15 }
    },
    {
      name: 'fragile_ehp_damped_and_ele_res_fixed',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 55, minionColdRes: 60, minionChaosRes: -15, minionLife: 10000, minionEhp: 25000, minionPhysMaxHit: 10000 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 75, minionColdRes: 75, minionChaosRes: 20, minionLife: 13000, minionEhp: 55000, minionPhysMaxHit: 14000 })),
      delta: { dpsPct: -1.2, ehpPct: 0.5, minionSurvivalActive: true, minionFragile: true, minionLifePct: 30, minionEhpPct: 120, minionPhysMaxHitPct: 40 }
    },
    {
      name: 'ele_res_uncap_critical_drop_5',
      objective: 'dps',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 75 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 70 })),
      delta: { dpsPct: 12, ehpPct: 1, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: -12, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'ele_res_minor_drop_4_9_passes',
      objective: 'dps',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 75 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 70.1 })),
      delta: { dpsPct: 12, ehpPct: 1, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: -4, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'chaos_high_75_to_70_passes',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionChaosRes: 75 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionChaosRes: 70 })),
      delta: { dpsPct: 6, ehpPct: 0, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: -2, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'chaos_drop_15_to_minus_5_blocks',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionChaosRes: 15 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionChaosRes: -5 })),
      delta: { dpsPct: 6, ehpPct: 0, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: -5, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'chaos_permanent_25_to_10_blocks',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'permanent', minionChaosRes: 25 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'permanent', minionChaosRes: 10 })),
      delta: { dpsPct: 6, ehpPct: 0, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: -5, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'critical_life_drop_12_blocks',
      objective: 'ehp',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'critical', minionLife: 30000 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'critical', minionLife: 26400 })),
      delta: { dpsPct: 8, ehpPct: 5, minionSurvivalActive: true, minionFragile: false, minionLifePct: -12, minionEhpPct: -12, minionPhysMaxHitPct: -12 }
    },
    {
      name: 'permanent_life_drop_13_passes',
      objective: 'ehp',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'permanent', minionLife: 30000 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionSurvivalTier: 'permanent', minionLife: 26100 })),
      delta: { dpsPct: 8, ehpPct: 5, minionSurvivalActive: true, minionFragile: false, minionLifePct: -13, minionEhpPct: -13, minionPhysMaxHitPct: -13 }
    },
    {
      name: 'sustain_cliff_blocks',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionLife: 30000, minionLifeRegen: 900 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionLife: 30000, minionLifeRegen: 300 })),
      delta: { dpsPct: 4, ehpPct: 0, minionSurvivalActive: true, minionFragile: false, minionLifePct: 0, minionEhpPct: 0, minionPhysMaxHitPct: 0 }
    },
    {
      name: 'extreme_clamp_low',
      objective: 'balanced',
      before: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 75, minionColdRes: 75, minionLightningRes: 75, minionChaosRes: 30 })),
      after: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 10, minionColdRes: 10, minionLightningRes: 10, minionChaosRes: -40, minionLife: 8000, minionEhp: 10000, minionPhysMaxHit: 5000 })),
      delta: { dpsPct: 2, ehpPct: 0, minionSurvivalActive: true, minionFragile: false, minionLifePct: -75, minionEhpPct: -89, minionPhysMaxHitPct: -80 }
    },
    {
      name: 'aux_minion_ele_uncap_blocks',
      objective: 'balanced',
      before: makeBasePlayerMetrics({
        minionSurvivalKnown: true,
        minionSurvivalTier: 'temporary',
        minionSurvivalProtected: false,
        auxMinionSurvival: [{ key: '3:ag', skillName: 'Animate Guardian', tier: 'critical', protected: true, known: true, life: 50000, ehp: 150000, fireRes: 75, fireResMax: 75, coldRes: 75, coldResMax: 75, lightningRes: 75, lightningResMax: 75, chaosRes: 20 }]
      }),
      after: makeBasePlayerMetrics({
        minionSurvivalKnown: true,
        minionSurvivalTier: 'temporary',
        minionSurvivalProtected: false,
        auxMinionSurvival: [{ key: '3:ag', skillName: 'Animate Guardian', tier: 'critical', protected: true, known: true, life: 50000, ehp: 130000, fireRes: 68, fireResMax: 75, coldRes: 75, coldResMax: 75, lightningRes: 75, lightningResMax: 75, chaosRes: 20 }]
      }),
      delta: { dpsPct: 5, ehpPct: 0, minionSurvivalActive: false }
    }
  ]

  // Execute exact Lua source functions from advisor_bridge.lua in PoB's lua51.dll
  const bridgeSrc = fs.readFileSync(path.resolve('electron/modules/pobAdvisor/lua/advisor_bridge.lua'), 'utf8')
  const mSurvStart = bridgeSrc.indexOf('local _minionSurv = {}')
  const mSurvEnd = bridgeSrc.indexOf('local function extractMetrics(', mSurvStart)
  const effEhpStart = bridgeSrc.indexOf('local function computeEffectiveEhpPct(')
  const scoreEnd = bridgeSrc.indexOf('local function isArmourEldritchSlot(', effEhpStart)
  assert.ok(mSurvStart > 0 && mSurvEnd > mSurvStart && effEhpStart > 0 && scoreEnd > effEhpStart, 'failed to slice Lua parity functions')

  const luaSnippet = [
    'local function num(v, d) local n = tonumber(v); if not n or n ~= n or n == math.huge or n == -math.huge then return d or 0 end return n end',
    'local function pctDiff(a, b) if (not a or a == 0) then return 0 end return ((b - a) / math.abs(a)) * 100 end',
    'local function shallowCopyTable(t) if type(t) ~= "table" then return t end local out = {} for k, v in pairs(t) do out[k] = v end return out end',
    bridgeSrc.slice(effEhpStart, scoreEnd),
    bridgeSrc.slice(mSurvStart, mSurvEnd)
  ].join('\n')

  const pyDriver = `
import ctypes, json, os, sys
pob = sys.argv[1]
os.add_dll_directory(pob)
lua = ctypes.CDLL(os.path.join(pob, 'lua51.dll'))
lua.luaL_newstate.restype = ctypes.c_void_p
lua.luaL_openlibs.argtypes = [ctypes.c_void_p]
lua.luaL_loadstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
lua.luaL_loadstring.restype = ctypes.c_int
lua.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
lua.lua_pcall.restype = ctypes.c_int
lua.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
lua.lua_tolstring.restype = ctypes.c_char_p
lua.lua_setfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
lua.lua_pushlstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
payload = json.loads(sys.stdin.read())
L = lua.luaL_newstate()
lua.luaL_openlibs(L)
# Minimal JSON helper via dkjson shipped in PoB
pob_lua = os.path.join(pob, 'lua').replace('\\\\', '/')
runner = f'''
package.path = "{pob_lua}/?.lua;" .. package.path
local dkjson = require("dkjson")
{payload["luaCode"]}
local vectors = dkjson.decode(INPUT_JSON)
local out = {{}}
for _, v in ipairs(vectors) do
  local eff = _minionSurv.computeEffectiveMinionSurvPct(v.before, v.after, v.delta)
  v.delta.minionEffectiveSurvPct = eff
  local sc = scoreMetricsDelta(v.delta, v.objective)
  local broken = _minionSurv.isMinionHardConstraintBroken(v.before, v.after, {{}})
  out[#out + 1] = {{ name = v.name, eff = eff, score = tonumber(string.format("%.2f", sc)), broken = broken == true }}
end
RESULT_JSON = dkjson.encode(out)
'''
b_in = json.dumps(payload['vectors']).encode('utf-8')
lua.lua_pushlstring(L, b_in, len(b_in))
lua.lua_setfield(L, -10002, b'INPUT_JSON')
rc = lua.luaL_loadstring(L, runner.encode('utf-8'))
if rc != 0:
  sys.stderr.write(lua.lua_tolstring(L, -1, None).decode('utf-8', 'replace'))
  sys.exit(2)
rc = lua.lua_pcall(L, 0, 0, 0)
if rc != 0:
  sys.stderr.write(lua.lua_tolstring(L, -1, None).decode('utf-8', 'replace'))
  sys.exit(3)
lua.lua_getfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
lua.lua_getfield(L, -10002, b'RESULT_JSON')
res = lua.lua_tolstring(L, -1, None).decode('utf-8')
sys.stdout.write(res)
`
  const luaOutRaw = execFileSync(pythonExe, ['-c', pyDriver, LOCAL_POB_DIR], {
    input: JSON.stringify({ luaCode: luaSnippet, vectors: sharedVectors }),
    encoding: 'utf8',
    timeout: 15000
  })
  const luaResults = JSON.parse(luaOutRaw)
  assert.equal(luaResults.length, sharedVectors.length)

  for (let i = 0; i < sharedVectors.length; i++) {
    const v = sharedVectors[i]
    const lr = luaResults[i]
    // Compute JS effective minion surv directly from (delta, before, after) WITHOUT passing lua's minionEffectiveSurvPct
    const cleanDelta = { ...v.delta }
    delete cleanDelta.minionEffectiveSurvPct
    const jsEff = computeEffectiveMinionSurvPct(cleanDelta, v.before, v.after)
    assert.ok(
      Math.abs(lr.eff - jsEff) < 1e-9,
      `[${v.name}] effectiveMinionSurvPct mismatch: Lua=${lr.eff} vs JS=${jsEff}`
    )
    const jsScore = scoreDelta(cleanDelta, v.objective, v.before, v.after)
    assert.ok(
      Math.abs(lr.score - jsScore) < 1e-9,
      `[${v.name}] score mismatch: Lua=${lr.score} vs JS=${jsScore}`
    )
    const jsCheck = evaluateConstraints({ before: v.before, after: v.after, delta: cleanDelta, preferences: { objective: v.objective } })
    const jsMinionBroken = jsCheck.violations.some(x => x.code.startsWith('MINION_') || x.code.startsWith('AUX_MINION_'))
    assert.equal(
      lr.broken,
      jsMinionBroken,
      `[${v.name}] hard-constraint mismatch: Lua=${lr.broken} vs JS=${jsMinionBroken} (${JSON.stringify(jsCheck.violations)})`
    )
  }
})

test('7. Live local PoB 2.69.0 end-to-end verification (Spectre+AG, Temp SRS+AG, Deadeye+Golem P1-3, Forbidden Liege P1-4, Medium 65-node Top-K P1-2 & P2-3)', async (t) => {
  const pythonExe = resolveTestPython()
  if (!fs.existsSync(LOCAL_POB_DIR) || !pythonExe) {
    t.skip('Local PoB 2.69.0 or Python runtime not present in this environment')
    return
  }

  const WITCH_65_NODES = '54447,57226,57264,21678,59650,33296,37569,32210,9650,19374,1957,36774,36542,8948,25222,6949,739,17579,4397,27659,27929,38176,40637,55643,18866,21934,7938,11420,31875,127,37671,51517,2292,7503,11659,32024,38900,11551,15452,29171,49651,1031,14021,33779,34157,1346,4184,11128,48362,60554,22062,60398,4105,12189,21301,27415,48778,61320,49047,27203,4432,65203,8135,27611,21075,38805'
  const RANGER_15_NODES = '50459,39821,45035,2094,52904,465,59370,720,60803,444,41536,65033,63795,29870,6542,61306'
  const OCCULTIST_FORBIDDEN_NODES = '54447,57226,21678,32210,8948,27659,37671,48778,41263,57264,37569,36542,4397,31875,60398,7388,36634'

  const buildXml = ({ mainSkillId, mainSkillName, hasMI = false, extraAg = true, ringHasMinionRes = true }) => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" targetVersion="3_0" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1" viewMode="CALCS"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_28" classId="3" ascendClassId="3" nodes="54447">
      <Sockets/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="${mainSkillName}" skillId="${mainSkillId}" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Elemental Army" skillId="SupportElementalArmy" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      ${extraAg ? `<Skill enabled="true" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Animate Guardian" skillId="AnimateArmour" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Life" skillId="SupportMinionLife" level="20" quality="20" enabled="true" count="1"/>
      </Skill>` : ''}
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">
Rarity: RARE
Guardian Loop
Bone Ring
Item Level: 84
Implicits: 1
Minions have +15% to all Elemental Resistances
+70 to maximum Life
${ringHasMinionRes ? 'Minions have +25% to all Elemental Resistances\nMinions have 20% increased maximum Life' : '+20 to Intelligence'}
${hasMI ? 'Minions explode when reduced to Low Life, dealing 33% of their Life as Fire Damage to surrounding Enemies' : ''}
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Ring 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding>`

  const deadeyeXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" targetVersion="3_0" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1" viewMode="CALCS"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_28" classId="2" ascendClassId="2" nodes="${RANGER_15_NODES}">
      <Sockets/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" skillId="LightningArrow" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Elemental Damage with Attacks" skillId="SupportWeaponElementalDamage" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Summon Ice Golem" skillId="SummonIceGolem" level="20" quality="0" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" slot="Gloves" mainActiveSkill="1">
        <Gem nameSpec="Cast when Damage Taken" skillId="SupportCastWhenDamageTaken" level="1" quality="0" enabled="true" count="1"/>
        <Gem nameSpec="Summon Stone Golem" skillId="SummonRockGolem" level="3" quality="0" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">
Rarity: RARE
Tempest Bow
Spine Bow
Item Level: 84
Implicits: 0
Adds 40 to 90 Lightning Damage
20% increased Attack Speed
    </Item>
    <Item id="2">
Rarity: RARE
Storm Band
Amethyst Ring
Item Level: 84
Implicits: 1
+20% to Chaos Resistance
+70 to maximum Life
+40% to Fire Resistance
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding>`

  const occultistForbiddenXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" targetVersion="3_0" className="Witch" ascendClassName="Occultist" mainSocketGroup="1" viewMode="CALCS"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_28" classId="3" ascendClassId="1" nodes="${OCCULTIST_FORBIDDEN_NODES}">
      <Sockets>
        <Socket nodeId="41263" itemId="1"/>
        <Socket nodeId="36634" itemId="2"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="Summon Chaos Golem" skillId="SummonChaosGolem" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">
Rarity: UNIQUE
Forbidden Flame
Crimson Jewel
Requires Class Witch
Allocates Liege of the Primordial if you have the matching modifier on Forbidden Flesh
    </Item>
    <Item id="2">
Rarity: UNIQUE
Forbidden Flesh
Cobalt Jewel
Requires Class Witch
Allocates Liege of the Primordial if you have the matching modifier on Forbidden Flame
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Jewel 41263" itemId="1"/>
      <Slot name="Jewel 36634" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding>`

  const medium65NodeXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" targetVersion="3_0" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1" viewMode="CALCS"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_28" classId="3" ascendClassId="3" nodes="${WITCH_65_NODES}">
      <Sockets/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="Raise Spectre" skillId="RaiseSpectre" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Elemental Army" skillId="SupportElementalArmy" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Animate Guardian" skillId="AnimateArmour" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Life" skillId="SupportMinionLife" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" slot="Gloves" mainActiveSkill="1">
        <Gem nameSpec="Raise Zombie" skillId="RaiseZombie" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Meat Shield" skillId="SupportMinionDefensive" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      <Skill enabled="true" slot="Boots" mainActiveSkill="1">
        <Gem nameSpec="Summon Carrion Golem" skillId="SummonBoneGolem" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Life" skillId="SupportMinionLife" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">
Rarity: RARE
Guardian Loop
Bone Ring
Item Level: 84
Implicits: 1
Minions have +15% to all Elemental Resistances
+70 to maximum Life
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
Minions have +25% to all Elemental Resistances
Minions have 20% increased maximum Life
    </Item>
    <Item id="2">
Rarity: RARE
Aegis Coat
Vaal Regalia
Item Level: 84
Implicits: 0
+110 to maximum Life
+45% to Fire Resistance
+45% to Cold Resistance
+45% to Lightning Resistance
    </Item>
    <Item id="3">
Rarity: RARE
Bone Visage
Bone Helmet
Item Level: 84
Implicits: 1
Minions deal 20% increased Damage
+85 to maximum Life
+25% to Fire Resistance
+40% to Cold Resistance
    </Item>
    <Item id="4">
Rarity: RARE
Warden Grips
Sorcerer Gloves
Item Level: 84
Implicits: 0
+75 to maximum Life
+40% to Lightning Resistance
+30% to Chaos Resistance
    </Item>
    <Item id="5">
Rarity: RARE
Strider Boots
Sorcerer Boots
Item Level: 84
Implicits: 0
+75 to maximum Life
30% increased Movement Speed
+25% to Fire Resistance
    </Item>
    <Item id="6">
Rarity: RARE
Spirit Wall
Titanium Spirit Shield
Item Level: 84
Implicits: 0
+90 to maximum Life
+35% to Cold Resistance
+35% to Lightning Resistance
Minions have 20% increased maximum Life
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Ring 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Helmet" itemId="3"/>
      <Slot name="Gloves" itemId="4"/>
      <Slot name="Boots" itemId="5"/>
      <Slot name="Weapon 2" itemId="6"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding>`

  const rt = new HeadlessPobRuntime({
    getPobLauncherState: () => ({
      directory: LOCAL_POB_PARENT,
      pob: { installed: true, dir: LOCAL_POB_DIR }
    }),
    resolvePython: () => pythonExe
  })

  try {
    const pong = await rt.call('ping', {})
    assert.equal(pong.ok, true)
    assert.equal(pong.bridgeVersion, '1.1.0')

    const spectreCfg = { spectres: ['Metadata/Monsters/ParasiticSquid/ParasiticSquidAbyssSpectre'] }

    // Case A: Permanent Raise Spectre + Animate Guardian aux
    const tLoad0 = Date.now()
    const snapA = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'RaiseSpectre', mainSkillName: 'Raise Spectre', hasMI: false, extraAg: true }),
      minionConfig: spectreCfg
    })
    const loadMs = Date.now() - tLoad0
    assert.equal(snapA.metrics.minionSurvivalKnown, true)
    assert.equal(snapA.metrics.minionSurvivalTier, 'critical')
    assert.equal(snapA.metrics.minionSurvivalProtected, true)
    assert.ok(snapA.metrics.minionLife > 5000, `expected spectre life > 5000, got ${snapA.metrics.minionLife}`)
    assert.ok(Array.isArray(snapA.minionSurvivalList) && snapA.minionSurvivalList.length >= 2, 'should detect both main Spectre and aux AG')
    assert.ok(snapA.minionSurvivalList.some(m => !m.isMain && /Animate Guardian/i.test(m.skillName)), 'should include aux Animate Guardian')

    const badRingRaw = 'Rarity: RARE\nGlass Cannon Ring\nTwo-Stone Ring\nItem Level: 84\nImplicits: 0\n+60 to maximum Life\nMinions deal 30% increased Damage\n'
    const goodRingRaw = 'Rarity: RARE\nFortress Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+75 to maximum Life\nMinions have +25% to all Elemental Resistances\nMinions have 30% increased maximum Life\nMinions have +25% to Chaos Resistance\n'
    const tEval0 = Date.now()
    const evalRes = await rt.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Ring 1',
      objective: 'balanced',
      candidates: [
        { id: 'bad', rawText: badRingRaw },
        { id: 'good', rawText: goodRingRaw }
      ]
    })
    const evalMs = Date.now() - tEval0
    assert.ok(evalMs < 1500, `evaluateCandidateItems with aux Top-K audit should stay fast, took ${evalMs}ms`)
    const badOut = evalRes.results.find(r => r.id === 'bad')
    const goodOut = evalRes.results.find(r => r.id === 'good')
    assert.ok(badOut?.ok && goodOut?.ok)
    // P1-2: bad ring already violates main Spectre res cap so it is skipped_hard_broken and does NOT waste Top-K slot; good ring gets completed aux audit
    assert.equal(badOut.auxAuditStatus, 'skipped_hard_broken')
    assert.equal(goodOut.auxAuditStatus, 'completed')
    assert.ok(Array.isArray(goodOut.after.auxMinionSurvival) && goodOut.after.auxMinionSurvival.length >= 1, 'eligible good candidate must include aux minion audit')
    // P2-3: skipped candidate's before must NOT have been mutated with auxMinionSurvival from goodOut
    assert.equal(badOut.before.auxMinionSurvival, undefined, 'shared baseMetrics must not be mutated in place')
    const badCheck = evaluateConstraints({ before: badOut.before, after: badOut.after, delta: badOut.delta })
    assert.equal(badCheck.passed, false, 'stripping minion res/life ring must be blocked by constraintGuard')
    assert.ok(
      badCheck.violations.some(v => v.code === 'MINION_RES_UNCAP' || v.code === 'MINION_SURVIVAL_REGRESSION'),
      `expected main minion violation, got ${JSON.stringify(badCheck.violations)}`
    )
    const goodCheck = evaluateConstraints({ before: goodOut.before, after: goodOut.after, delta: goodOut.delta })
    assert.equal(goodCheck.passed, true, `good minion defensive ring should pass, got ${JSON.stringify(goodCheck.violations)}`)
    assert.ok(goodOut.delta.minionLifePct > 0, 'good ring should boost minion life')
    // P1-5 live check: Lua delta.minionEffectiveSurvPct === JS computeEffectiveMinionSurvPct(delta, before, after) within 1e-9
    const cleanGoodDelta = { ...goodOut.delta }
    delete cleanGoodDelta.minionEffectiveSurvPct
    const jsLiveEff = computeEffectiveMinionSurvPct(cleanGoodDelta, goodOut.before, goodOut.after)
    assert.ok(Math.abs(goodOut.delta.minionEffectiveSurvPct - jsLiveEff) < 1e-9, `live Lua eff=${goodOut.delta.minionEffectiveSurvPct} vs JS=${jsLiveEff}`)

    // Case B: Temporary SRS main + Animate Guardian aux -> bad ring passes main checks so aux Top-K audit catches AUX_MINION_RES_UNCAP
    const snapB = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'SummonRagingSpirit', mainSkillName: 'Summon Raging Spirit', hasMI: false, extraAg: true })
    })
    assert.equal(snapB.metrics.minionSurvivalTier, 'temporary')
    assert.equal(snapB.metrics.minionSurvivalProtected, false)
    assert.ok(snapB.minionSurvivalList.some(m => !m.isMain && /Animate Guardian/i.test(m.skillName)), 'SRS build still monitors aux AG')
    const evalSrs = await rt.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Ring 1',
      objective: 'balanced',
      candidates: [{ id: 'strip_ag_res', rawText: badRingRaw }]
    })
    const stripAg = evalSrs.results[0]
    assert.equal(stripAg.auxAuditStatus, 'completed')
    assert.ok(Array.isArray(stripAg.after.auxMinionSurvival) && stripAg.after.auxMinionSurvival.length >= 1)
    const stripAgCheck = evaluateConstraints({ before: stripAg.before, after: stripAg.after, delta: stripAg.delta })
    assert.equal(stripAgCheck.passed, false)
    assert.ok(stripAgCheck.violations.some(v => v.code === 'AUX_MINION_RES_UNCAP' || v.code === 'AUX_MINION_SURVIVAL_REGRESSION'))

    // Case C: Minion Instability exempts main & aux
    const snapC = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'RaiseSpectre', mainSkillName: 'Raise Spectre', hasMI: true, extraAg: false }),
      minionConfig: spectreCfg
    })
    assert.equal(snapC.metrics.hasMinionInstability, true)
    assert.equal(snapC.metrics.minionSurvivalProtected, false)
    assert.equal(snapC.metrics.minionSurvivalTier, 'exempt')

    // Case D: Undamagable minion (Herald of Agony) is exempt
    const snapD = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'HeraldOfAgony', mainSkillName: 'Herald of Agony', hasMI: false, extraAg: false })
    })
    assert.equal(snapD.metrics.minionSurvivalTier, 'exempt')
    assert.equal(snapD.metrics.minionSurvivalProtected, false)

    // Case E (P1-3): Deadeye Lightning Arrow + 1-link Ice Golem + CWDT Stone Golem -> ZERO false positives!
    const snapDeadeye = await rt.call('loadBuildXml', { xml: deadeyeXml })
    assert.equal(Array.isArray(snapDeadeye.minionSurvivalList) ? snapDeadeye.minionSurvivalList.length : 0, 0,
      `Deadeye 1-link/CWDT golems must NOT appear in minionSurvivalList, got ${JSON.stringify(snapDeadeye.minionSurvivalList)}`)
    const deadeyeDiag = runDiagnostics(pobLocalizer.localizeSnapshot(snapDeadeye))
    assert.equal(deadeyeDiag.findings.some(f => f.title.includes('召唤物') || f.title.includes('魔像')), false,
      `Deadeye must not get minion warnings, got ${JSON.stringify(deadeyeDiag.findings.map(f => f.title))}`)
    assert.equal(deadeyeDiag.healthModel.subItemStatuses.minionSurvival, undefined, 'Deadeye must not get minionSurvival health penalty')
    assert.equal(deadeyeDiag.healthModel.blockers.some(b => b.code.startsWith('MINION_')), false)
    const deadeyeCrafts = buildSelfCraftCandidates({ snapshot: snapDeadeye, slotWeights: [], objective: 'balanced' })
    assert.equal(deadeyeCrafts.some(c => c.variantId.includes('minion_')), false, 'Deadeye must NEVER receive minion bench crafts')
    assert.deepEqual(formatMinionSurvivalBadges(snapDeadeye), [])

    // Case F (P1-4): Occultist + Forbidden Flame & Forbidden Flesh (Liege of the Primordial) -> auto_resummon!
    const snapForbidden = await rt.call('loadBuildXml', { xml: occultistForbiddenXml })
    assert.equal(snapForbidden.metrics.minionSurvivalTier, 'auto_resummon',
      `Occultist with Forbidden Liege of the Primordial must classify golem as auto_resummon, got ${snapForbidden.metrics.minionSurvivalTier}`)
    assert.equal(snapForbidden.metrics.minionSurvivalProtected, false)
    const forbiddenDiag = runDiagnostics(pobLocalizer.localizeSnapshot(snapForbidden))
    assert.ok(forbiddenDiag.findings.some(f => f.severity === 'info' && f.title.includes('原始霸主')), 'Forbidden Liege should emit 原始霸主 info finding')
    assert.equal(forbiddenDiag.findings.some(f => f.title.includes('常驻召唤物元素抗性未达上限')), false, 'Forbidden Liege golem must not trigger minion ele res warning')

    // Case G (P1-2 + P2-3): Medium 65-node Necromancer + 6 gear slots + 3 aux minions (AG + Zombie + Carrion Golem)
    const snapMed = await rt.call('loadBuildXml', { xml: medium65NodeXml, minionConfig: spectreCfg })
    assert.ok(snapMed.minionSurvivalList.length >= 4, `expected main Spectre + 3 aux minions, got ${snapMed.minionSurvivalList.length}`)

    // 15 candidate rings: 3 illegal (strip player resistances) + 12 legal Bone Rings
    const medCandidates = []
    for (let i = 1; i <= 3; i++) {
      medCandidates.push({
        id: `illegal_${i}`,
        rawText: `Rarity: RARE\nBad Ring ${i}\nTwo-Stone Ring\nItem Level: 84\nImplicits: 0\n+20 to maximum Life\nMinions deal ${25 + i}% increased Damage\n`
      })
    }
    for (let i = 1; i <= 12; i++) {
      medCandidates.push({
        id: `legal_${i}`,
        rawText: `Rarity: RARE\nGood Bone ${i}\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+${65 + i} to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\nMinions have +25% to all Elemental Resistances\nMinions have ${20 + i}% increased maximum Life\n`
      })
    }
    const tMedItems0 = Date.now()
    const medItemRes = await rt.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Ring 1',
      objective: 'balanced',
      auxAuditTopK: 10,
      candidates: medCandidates
    })
    const medItemsMs = Date.now() - tMedItems0
    assert.ok(medItemRes.auxAuditSummary, 'must return auxAuditSummary')
    assert.equal(medItemRes.auxAuditSummary.totalEligible, 12, '3 illegal rings must be excluded before Top-K')
    assert.equal(medItemRes.auxAuditSummary.targetTopK, 10)
    assert.equal(medItemRes.auxAuditSummary.auditedCount, 10, `all 10 Top-K items must finish aux audit, got ${JSON.stringify(medItemRes.auxAuditSummary)}`)
    assert.equal(medItemRes.auxAuditSummary.timedOutCount, 0)
    for (let i = 1; i <= 3; i++) {
      const r = medItemRes.results.find(x => x.id === `illegal_${i}`)
      assert.equal(r.auxAuditStatus, 'skipped_hard_broken')
      assert.equal(r.before.auxMinionSurvival, undefined, 'skipped illegal item must not have mutated before.auxMinionSurvival')
    }
    const belowTopK = medItemRes.results.filter(x => x.auxAuditStatus === 'skipped_below_topk')
    assert.equal(belowTopK.length, 2, 'remaining 2 legal rings should be marked skipped_below_topk')
    assert.equal(belowTopK[0].before.auxMinionSurvival, undefined, 'below-TopK item must not have mutated before.auxMinionSurvival')

    // Timeout honesty test: tiny budget (1ms) must explicitly report timed_out instead of silently passing
    const tinyBudgetRes = await rt.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Ring 1',
      objective: 'balanced',
      auxAuditTopK: 10,
      auxAuditBudgetMs: 1,
      candidates: medCandidates
    })
    assert.ok(tinyBudgetRes.auxAuditSummary.timedOutCount > 0, `1ms budget should record timedOutCount > 0, got ${JSON.stringify(tinyBudgetRes.auxAuditSummary)}`)
    assert.ok(tinyBudgetRes.results.some(r => r.auxAuditStatus === 'timed_out' && r.auxAuditTimedOut === true), 'timed-out items must be explicitly tagged')

    // Medium 65-node analyzePassiveNodes Top-K aux audit
    const tMedPass0 = Date.now()
    const medPassRes = await rt.call('analyzePassiveNodes', {
      useCurrentBuild: true,
      objective: 'balanced',
      topN: 8
    })
    const medPassMs = Date.now() - tMedPass0
    assert.ok(medPassRes.auxAuditSummary, 'analyzePassiveNodes must return auxAuditSummary')
    assert.equal(medPassRes.auxAuditSummary.weakTimedOut, 0, `weak aux audit should not time out: ${JSON.stringify(medPassRes.auxAuditSummary)}`)
    assert.equal(medPassRes.auxAuditSummary.swapsTimedOut, 0, `swaps aux audit should not time out: ${JSON.stringify(medPassRes.auxAuditSummary)}`)

    console.log(
      `[PoB 2.69.0 Live] loadMs=${loadMs}ms, eval2=${evalMs}ms, ` +
      `med65Items15=${medItemsMs}ms (aux=${medItemRes.auxAuditSummary.elapsedMs}ms, ${medItemRes.auxAuditSummary.auditedCount}/${medItemRes.auxAuditSummary.targetTopK}), ` +
      `med65Passives=${medPassMs}ms (aux=${medPassRes.auxAuditSummary.elapsedMs}ms, weak=${medPassRes.auxAuditSummary.weakAudited}, swaps=${medPassRes.auxAuditSummary.swapsAudited})`
    )
  } finally {
    rt.dispose()
  }
})
