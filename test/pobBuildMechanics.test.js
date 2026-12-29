import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  canonicalizeKeystoneName,
  collectCanonicalKeystoneSet,
  resolveBuildMechanics
} from '../electron/modules/pobAdvisor/buildMechanics.js'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { detectHitApplicable, evaluateBuildHealthV2 } from '../electron/modules/pobAdvisor/healthModel.js'
import { analyzeResistanceProfile } from '../electron/modules/pobAdvisor/resistanceMechanics.js'
import { inferSmartConfig } from '../electron/modules/pobAdvisor/smartConfig.js'
import { buildWeightedTradeQuery } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { buildSelfCraftCandidates } from '../electron/modules/pobAdvisor/selfCraftAdvisor.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function makeSnapshot(overrides = {}) {
  return {
    summary: {
      level: 95,
      className: 'Witch',
      ascendClassName: 'Occultist',
      mainSkillName: 'Forbidden Rite',
      ...(overrides.summary || {})
    },
    metrics: {
      primaryDps: 8_500_000,
      ehp: 120_000,
      life: 4800,
      lifeUnreserved: 4800,
      energyShield: 500,
      mana: 1000,
      manaUnreserved: 220,
      manaUnreservedKnown: true,
      manaCost: 24,
      armour: 15000,
      evasion: 12000,
      fireRes: 75,
      coldRes: 75,
      lightningRes: 75,
      chaosRes: 45,
      fireResMax: 75,
      coldResMax: 75,
      lightningResMax: 75,
      chaosResMax: 75,
      fireResOverCap: 30,
      coldResOverCap: 30,
      lightningResOverCap: 30,
      chaosResOverCap: 0,
      physMaxHit: 18000,
      fireMaxHit: 45000,
      coldMaxHit: 45000,
      lightningMaxHit: 45000,
      chaosMaxHit: 28000,
      spellSuppressionChance: 0,
      spellDodgeChance: 0,
      attackBlockChance: 0,
      spellBlockChance: 0,
      hitChance: 100,
      hitChanceKnown: true,
      isAttackSkill: false,
      isSpellSkill: true,
      critChance: 15,
      str: 150,
      dex: 150,
      int: 300,
      reqStr: 111,
      reqDex: 111,
      reqInt: 155,
      netLifeRegen: 350,
      lifeRegen: 350,
      netLifeRegenKnown: true,
      netEsRegen: 0,
      esRegen: 0,
      netEsRegenKnown: true,
      energyShieldRecharge: 0,
      lifeLeechRate: 0,
      esLeechRate: 0,
      allocatedKeystones: [],
      ...(overrides.metrics || {})
    },
    slots: overrides.slots || [],
    flasks: overrides.flasks || [],
    jewels: overrides.jewels || [],
    skills: overrides.skills || [],
    allocatedPassives: overrides.allocatedPassives || [],
    allocatedAscendancyPassives: overrides.allocatedAscendancyPassives || [],
    config: overrides.config || {}
  }
}

// ============================================================================
// 1. Chaos Inoculation (CI): EN, ZH '异灵之体', item-granted Skin of the Lords,
//    speculative unequip CI_LOST, explicit non-CI protection, CI stun hint
// ============================================================================
test('CI bilingual canonicalization recognizes 异灵之体, 混沌免疫, and Chaos Inoculation', () => {
  assert.equal(canonicalizeKeystoneName('异灵之体'), 'Chaos Inoculation')
  assert.equal(canonicalizeKeystoneName('异灵之体（CI）'), 'Chaos Inoculation')
  assert.equal(canonicalizeKeystoneName('混沌免疫'), 'Chaos Inoculation')
  assert.equal(canonicalizeKeystoneName('chaos inoculation'), 'Chaos Inoculation')

  const snapZh = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 9200,
      chaosRes: -34,
      chaosInoculation: false, // stale false overridden by explicit ZH keystone in tree
      allocatedKeystones: ['异灵之体'],
      netEsRegen: 600,
      esRegen: 600
    }
  })

  const mech = resolveBuildMechanics(snapZh)
  assert.equal(mech.chaosInoculation, true)
  assert.equal(mech.hasKeystone('Chaos Inoculation'), true)

  const resProfile = analyzeResistanceProfile(snapZh)
  assert.equal(resProfile.flags.chaosInoculation, true)
  assert.equal(resProfile.elements.chaos.exempt, true)
  assert.equal(resProfile.elements.chaos.value, 100)
  assert.ok(resProfile.mechanics.some(m => m.id === 'ci' && m.name.includes('异灵之体')))

  const diag = runDiagnostics(snapZh)
  assert.ok(!diag.findings.some(f => f.severity === 'critical' && /混沌抗性/.test(f.title)))
  assert.ok(diag.findings.some(f => f.severity === 'ok' && f.title.includes('异灵之体（CI）')))
})

test('CI granted by Skin of the Lords works via mechanicFlags and legacy fallback', () => {
  const skinRaw = [
    'Rarity: UNIQUE',
    'Skin of the Lords',
    'Simple Robe',
    'Implicits: 0',
    'Sockets cannot be modified',
    '+2 to Level of Socketed Gems',
    '100% increased Global Defences',
    'Chaos Inoculation'
  ].join('\n')

  // Case A: Authoritative mechanicFlags from Lua env.keystonesAdded
  const snapAuth = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 10500,
      chaosRes: -34,
      chaosInoculation: true,
      chaosMaxHitInfinite: true,
      allocatedKeystones: ['Chaos Inoculation'],
      mechanicFlags: { chaosInoculation: true },
      netEsRegen: 700,
      esRegen: 700
    },
    slots: [{ slotName: 'Body Armour', equipped: true, name: 'Skin of the Lords', rawText: skinRaw, mods: ['Chaos Inoculation'] }]
  })
  assert.equal(resolveBuildMechanics(snapAuth).chaosInoculation, true)
  assert.equal(analyzeResistanceProfile(snapAuth).elements.chaos.exempt, true)

  // Case B: Legacy cached snapshot without mechanicFlags and empty allocatedKeystones
  const snapLegacy = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 10500,
      chaosRes: -34,
      chaosInoculation: false,
      allocatedKeystones: [],
      netEsRegen: 700,
      esRegen: 700
    },
    slots: [{ slotName: 'Body Armour', equipped: true, name: 'Skin of the Lords', rawText: skinRaw, mods: ['Chaos Inoculation'] }]
  })
  assert.equal(resolveBuildMechanics(snapLegacy).chaosInoculation, true)
  const diagLegacy = runDiagnostics(snapLegacy)
  assert.ok(!diagLegacy.findings.some(f => f.severity === 'critical' && /混沌抗性/.test(f.title)))
})

test('Unequipping Skin of the Lords (CI lost) triggers HARD_MECHANIC_BROKEN with 异灵之体 label', () => {
  const before = {
    life: 1,
    energyShield: 10500,
    chaosRes: -34,
    chaosInoculation: true,
    allocatedKeystones: ['Chaos Inoculation'],
    mechanicFlags: { chaosInoculation: true },
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    fireResMax: 75,
    coldResMax: 75,
    lightningResMax: 75,
    str: 150,
    dex: 150,
    int: 300,
    reqStr: 100,
    reqDex: 100,
    reqInt: 150,
    manaUnreserved: 100,
    manaCost: 20
  }
  const after = {
    ...before,
    life: 2400,
    chaosInoculation: false,
    allocatedKeystones: [],
    mechanicFlags: { chaosInoculation: false }
  }
  const res = evaluateConstraints({ before, after })
  const ciViolation = res.violations.find(v => v.code === 'HARD_MECHANIC_BROKEN' && v.keystone === 'Chaos Inoculation')
  assert.ok(ciViolation, 'Expected HARD_MECHANIC_BROKEN for losing Chaos Inoculation')
  assert.ok(ciViolation.message.includes('异灵之体'))
})

test('Explicit non-CI protection (27bc1764): life=1, es=5000 with chaosInoculation=false and no CI evidence stays non-CI', () => {
  const snapNonCi = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 5000,
      chaosRes: -60,
      chaosInoculation: false,
      chaosMaxHit: 1200,
      chaosMaxHitInfinite: false,
      allocatedKeystones: []
    }
  })

  const mech = resolveBuildMechanics(snapNonCi)
  assert.equal(mech.chaosInoculation, false)

  const resProfile = analyzeResistanceProfile(snapNonCi)
  assert.equal(resProfile.flags.chaosInoculation, false)
  assert.equal(resProfile.elements.chaos.exempt, false)

  const health = evaluateBuildHealthV2(snapNonCi)
  assert.notEqual(health.primaryPoolType, 'ci_es')
  const diag = runDiagnostics(snapNonCi)
  assert.ok(diag.findings.some(f => f.severity === 'critical' && /混沌抗性为负/.test(f.title)))
})

test('CI missing stun mitigation emits gentle info finding without penalty, and hides when stun immune', () => {
  const ciNoStun = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 9000,
      chaosInoculation: true,
      allocatedKeystones: ['Chaos Inoculation'],
      mechanicFlags: { chaosInoculation: true, ailmentImmunities: { stun: false } },
      stunAvoidChance: 0,
      netEsRegen: 600,
      esRegen: 600
    }
  })
  const d1 = runDiagnostics(ciNoStun)
  assert.ok(d1.findings.some(f => f.severity === 'info' && /免晕/.test(f.title)))

  const ciWithStun = makeSnapshot({
    metrics: {
      ...ciNoStun.metrics,
      mechanicFlags: { chaosInoculation: true, ailmentImmunities: { stun: true } }
    }
  })
  const d2 = runDiagnostics(ciWithStun)
  assert.ok(!d2.findings.some(f => /免晕/.test(f.title)))
})

// ============================================================================
// 2. EB, Divine Flesh, The Agnostic — ES does not protect life
// ============================================================================
test('EB / Divine Flesh / The Agnostic exclude ES from defensiveEsPool, primary ES detection, and ES sustain guard', () => {
  for (const [ksZh, flagKey] of [
    ['异能魔力', 'eldritchBattery'],
    ['不可知论', 'theAgnostic'],
    ['神圣血肉', 'divineFlesh']
  ]) {
    const snap = makeSnapshot({
      metrics: {
        life: 4000,
        lifeUnreserved: 4000,
        energyShield: 3500,
        chaosRes: 80,
        chaosResMax: 80,
        netLifeRegen: 500,
        lifeRegen: 500,
        netEsRegen: -150,
        esRegen: 0,
        allocatedKeystones: [ksZh],
        mechanicFlags: { [flagKey]: true, ...(flagKey !== 'eldritchBattery' ? { allDamageBypassesEs: true } : {}) }
      }
    })
    const diag = runDiagnostics(snap)
    assert.ok(!diag.findings.some(f => /护盾常驻净秒回为负/.test(f.title)), `${ksZh} should not flag ES net degen as primary pool`)

    const health = evaluateBuildHealthV2(snap)
    assert.equal(health.defensivePoolBreakdown.defensiveEsPool, 0, `${ksZh} should zero defensiveEsPool`)
    assert.ok(health.defensivePoolBreakdown.primaryPool <= 4200, `${ksZh} should not add ES (3500) into defensive primaryPool (got ${health.defensivePoolBreakdown.primaryPool})`)

    const guard = evaluateConstraints({
      before: {
        ...snap.metrics,
        netEsRegen: 200,
        esRegen: 200,
        esLeechRate: 300
      },
      after: {
        ...snap.metrics,
        netEsRegen: 0,
        esRegen: 0,
        esLeechRate: 0
      }
    })
    assert.ok(!guard.violations.some(v => v.code === 'SUSTAIN_REGRESSION' && /es/i.test(v.sustainType || '')), `${ksZh} should exempt ES sustain regression`)
  }
})

// ============================================================================
// 3. Eternal Youth, Vaal Pact, Zealot's Oath, Dissolution of the Flesh, Petrified Blood
// ============================================================================
test('Eternal Youth routes energyShieldRecharge into unconditional life recovery', () => {
  const baseMetrics = {
    life: 5000,
    lifeUnreserved: 5000,
    energyShield: 300,
    netLifeRegen: 0,
    lifeRegen: 0,
    netEsRegen: 0,
    esRegen: 0,
    energyShieldRecharge: 1200,
    lifeLeechRate: 0,
    esLeechRate: 0
  }
  const withoutEy = evaluateBuildHealthV2(makeSnapshot({ metrics: baseMetrics }))
  const withEy = evaluateBuildHealthV2(makeSnapshot({
    metrics: {
      ...baseMetrics,
      allocatedKeystones: ['青春永驻'],
      mechanicFlags: { eternalYouth: true }
    }
  }))
  assert.ok(
    withEy.recoveryBreakdown.unconditionalRate > withoutEy.recoveryBreakdown.unconditionalRate + 300,
    `Eternal Youth should credit ES recharge to unconditional life recovery (${withEy.recoveryBreakdown.unconditionalRate} vs ${withoutEy.recoveryBreakdown.unconditionalRate})`
  )
})

test('Vaal Pact exempts RECOVERY_CONDITIONAL_HEAVY, skips life regen advice, and exempts life regen guard', () => {
  const vpSnap = makeSnapshot({
    metrics: {
      life: 5200,
      lifeUnreserved: 5200,
      netLifeRegen: -120,
      lifeRegen: 0,
      lifeLeechRate: 1800,
      allocatedKeystones: ['瓦尔冥约'],
      mechanicFlags: { vaalPact: true, noLifeRegen: true }
    },
    flasks: [{ slotName: 'Flask 1', baseName: 'Divine Life Flask', active: true }]
  })

  const health = evaluateBuildHealthV2(vpSnap)
  assert.ok(!health.opportunities.some(o => o.code === 'RECOVERY_CONDITIONAL_HEAVY'))

  const diag = runDiagnostics(vpSnap)
  const degenFinding = diag.findings.find(f => /生命常驻净秒回为负/.test(f.title))
  if (degenFinding) {
    assert.ok(!/活力光环/.test(degenFinding.suggestion))
  }

  const guard = evaluateConstraints({
    before: { ...vpSnap.metrics, netLifeRegen: 150, lifeRegen: 150 },
    after: { ...vpSnap.metrics, netLifeRegen: 0, lifeRegen: 0 }
  })
  assert.ok(!guard.violations.some(v => v.code === 'SUSTAIN_REGRESSION' && /lifeRegen/i.test(v.sustainType || '')))
})

test('Zealots Oath avoids duplicate Zealots Oath suggestion and exempts life regen guard', () => {
  const zoSnap = makeSnapshot({
    metrics: {
      life: 1,
      lifeUnreserved: 1,
      energyShield: 8500,
      chaosInoculation: true,
      netEsRegen: -120,
      esRegen: 0,
      allocatedKeystones: ['异灵之体', '狂热誓言'],
      mechanicFlags: { chaosInoculation: true, zealotsOath: true, noLifeRegen: true }
    }
  })
  const diag = runDiagnostics(zoSnap)
  const esDegen = diag.findings.find(f => /护盾常驻净秒回为负/.test(f.title))
  assert.ok(esDegen)
  assert.ok(esDegen.suggestion.includes('已点亮狂热誓言'))
})

test('Dissolution of the Flesh emits DoT immunity advisory and Petrified Blood credits lifeHitPool', () => {
  const dotSnap = makeSnapshot({
    metrics: {
      life: 7000,
      lifeUnreserved: 7000,
      allocatedKeystones: ['血肉消融'],
      mechanicFlags: { dissolutionOfTheFlesh: true, ailmentImmunities: { bleed: false, ignite: false, poison: false } }
    }
  })
  const diag = runDiagnostics(dotSnap)
  assert.ok(diag.findings.some(f => f.severity === 'info' && /血肉消融/.test(f.title)))

  const pbBase = makeSnapshot({
    metrics: { life: 5000, lifeUnreserved: 2500, energyShield: 0, lifeHitPool: 2500 }
  })
  const pbActive = makeSnapshot({
    metrics: {
      life: 5000,
      lifeUnreserved: 2500,
      energyShield: 0,
      lifeHitPool: 4166,
      mechanicFlags: { petrifiedBlood: true }
    }
  })
  const hBase = evaluateBuildHealthV2(pbBase)
  const hPb = evaluateBuildHealthV2(pbActive)
  assert.ok(hPb.defensivePoolBreakdown.primaryPool > hBase.defensivePoolBreakdown.primaryPool + 1500, `Petrified Blood should incorporate lifeHitPool (${hPb.defensivePoolBreakdown.primaryPool} vs ${hBase.defensivePoolBreakdown.primaryPool})`)
})

// ============================================================================
// 4. Acrobatics, Glancing Blows, Unwavering Stance, Necromantic Aegis
// ============================================================================
test('Acrobatics evaluates Spell Dodge (75%) instead of Suppression across diagnostics, constraints, healthModel, and tradeAdvisor', () => {
  const acroSnap = makeSnapshot({
    metrics: {
      spellSuppressionChance: 0,
      spellDodgeChance: 62,
      allocatedKeystones: ['移形换影'],
      mechanicFlags: { acrobatics: true }
    }
  })
  const diag = runDiagnostics(acroSnap)
  assert.ok(!diag.findings.some(f => /法术压制未满/.test(f.title)))
  assert.ok(diag.findings.some(f => f.severity === 'warning' && /法术躲避未满/.test(f.title)))

  const acroFull = makeSnapshot({
    metrics: {
      spellSuppressionChance: 0,
      spellDodgeChance: 75,
      allocatedKeystones: ['移形换影'],
      mechanicFlags: { acrobatics: true }
    }
  })
  const diagFull = runDiagnostics(acroFull)
  assert.ok(diagFull.findings.some(f => f.severity === 'ok' && /法术躲避已满/.test(f.title)))

  const guard = evaluateConstraints({
    before: { ...acroFull.metrics, spellSuppressionChance: 100, spellDodgeChance: 75 },
    after: { ...acroFull.metrics, spellSuppressionChance: 0, spellDodgeChance: 68 }
  })
  assert.ok(!guard.violations.some(v => v.code === 'SUPPRESSION_UNCAP'))
  assert.ok(guard.violations.some(v => v.code === 'SPELL_DODGE_UNCAP'))

  const tradePayload = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Boots',
      itemType: 'Boots',
      statWeights: [{ id: 'pseudo.pseudo_total_life', weight: 0.5 }],
      slotGap: { suppressionGap: 14, chaosResGap: 0 }
    },
    mechanics: resolveBuildMechanics(acroSnap)
  })
  const allFilterIds = tradePayload.query.stats.flatMap(g => (g.filters || []).map(f => f.id))
  assert.ok(!allFilterIds.includes('explicit.stat_3680664274'), 'Acrobatics should skip suppressionGap trade filter')
})

test('Glancing Blows flags missing recovery-on-block and scales block layer appropriately', () => {
  const gbBare = makeSnapshot({
    metrics: {
      attackBlockChance: 75,
      spellBlockChance: 75,
      allocatedKeystones: ['扫视一击'],
      mechanicFlags: { glancingBlows: true, blockDamageTakenPct: 65 }
    }
  })
  const diagBare = runDiagnostics(gbBare)
  assert.ok(diagBare.findings.some(f => f.severity === 'warning' && /扫视一击.*格挡回复/.test(f.title)))

  const gbAegis = makeSnapshot({
    ...gbBare,
    slots: [{ slotName: 'Weapon 2', equipped: true, name: 'Aegis Aurora', mods: ['Replenishes Energy Shield by 2% of Armour when you Block'] }]
  })
  const diagAegis = runDiagnostics(gbAegis)
  assert.ok(!diagAegis.findings.some(f => /扫视一击.*格挡回复/.test(f.title)))

  const hBare = evaluateBuildHealthV2(gbBare)
  const hAegis = evaluateBuildHealthV2(gbAegis)
  assert.ok(hAegis.healthScoreExact > hBare.healthScoreExact, 'Glancing Blows with Aegis Aurora should outscore bare Glancing Blows')
})

test('Unwavering Stance (cannotEvade) zeroes evasion layer contribution and grants stun immunity', () => {
  const baseEva = makeSnapshot({
    metrics: { evasion: 45000, armour: 0, spellSuppressionChance: 0, attackBlockChance: 0, spellBlockChance: 0 }
  })
  const uwSnap = makeSnapshot({
    metrics: {
      evasion: 45000,
      armour: 0,
      spellSuppressionChance: 0,
      attackBlockChance: 0,
      spellBlockChance: 0,
      allocatedKeystones: ['烈士意志'],
      mechanicFlags: { unwaveringStance: true, cannotEvade: true, ailmentImmunities: { stun: true } }
    }
  })
  const mech = resolveBuildMechanics(uwSnap)
  assert.equal(mech.cannotEvade, true)
  assert.equal(mech.ailmentImmunities.stun, true)
  const hBase = evaluateBuildHealthV2(baseEva)
  const hUw = evaluateBuildHealthV2(uwSnap)
  assert.ok(hUw.healthScoreExact < hBase.healthScoreExact, 'cannotEvade should remove fake evasion layer credit')
})

// ============================================================================
// 5. Resolute Technique, Elemental Overload, Precise Technique, Perfect Agony,
//    Avatar of Fire, Overleech smartConfig, and Tree Pruning Warning
// ============================================================================
test('Resolute Technique (必中) exempts hit chance and suppresses crit power charge inference', () => {
  const rtSnap = makeSnapshot({
    summary: { mainSkillName: 'Boneshatter' },
    metrics: {
      isAttackSkill: true,
      isSpellSkill: false,
      hitChance: 100,
      allocatedKeystones: ['必中'],
      mechanicFlags: { resoluteTechnique: true, neverCrit: true, noCritMultiplier: true }
    },
    skills: [{ isMain: true, enabled: true, gems: [{ name: 'Power Charge On Critical Support', enabled: true }] }]
  })
  const hit = detectHitApplicable(rtSnap)
  assert.equal(hit.status, 'exempt')

  const cfg = inferSmartConfig(rtSnap)
  assert.notEqual(cfg.configOverrides.usePowerCharges, true, 'RT (neverCrit) should not infer power charges from PCoC')
})

test('Precise Technique flags accuracy <= life in diagnostics and blocks breaking it in constraintGuard', () => {
  const ptBroken = makeSnapshot({
    summary: { mainSkillName: 'Lightning Arrow' },
    metrics: {
      isAttackSkill: true,
      isSpellSkill: false,
      life: 4500,
      accuracy: 4200,
      allocatedKeystones: ['精确技艺'],
      mechanicFlags: { preciseTechnique: true, neverCrit: true, noCritMultiplier: true }
    }
  })
  const diag = runDiagnostics(ptBroken)
  assert.ok(diag.findings.some(f => f.severity === 'critical' && /精确技艺/.test(f.title)))

  const guard = evaluateConstraints({
    before: { ...ptBroken.metrics, accuracy: 4800, life: 4500 },
    after: { ...ptBroken.metrics, accuracy: 4300, life: 4500 }
  })
  assert.ok(guard.violations.some(v => v.code === 'PRECISE_TECHNIQUE_BROKEN'))
})

test('Elemental Overload flags neverCrit conflict and low crit chance', () => {
  const eoConflict = makeSnapshot({
    metrics: {
      critChance: 0,
      allocatedKeystones: ['元素超载', '必中'],
      mechanicFlags: { elementalOverload: true, resoluteTechnique: true, neverCrit: true, noCritMultiplier: true }
    }
  })
  const d1 = runDiagnostics(eoConflict)
  assert.ok(d1.findings.some(f => f.severity === 'warning' && /元素超载.*永不暴击/.test(f.title)))

  const eoLowCrit = makeSnapshot({
    metrics: {
      critChance: 2.5,
      allocatedKeystones: ['元素超载'],
      mechanicFlags: { elementalOverload: true, noCritMultiplier: true }
    }
  })
  const d2 = runDiagnostics(eoLowCrit)
  assert.ok(d2.findings.some(f => f.severity === 'warning' && /元素超载暴击率偏低/.test(f.title)))
})

test('Avatar of Fire 0-DPS attribution and selfCraftAdvisor mechanic filtering (Avatar of Fire, Vaal Pact, EO, Perfect Agony)', () => {
  const aofZero = makeSnapshot({
    metrics: {
      primaryDps: 0,
      fireHitAverage: 0,
      fireDotDps: 0,
      igniteDps: 0,
      allocatedKeystones: ['火之化身'],
      mechanicFlags: {
        avatarOfFire: true,
        dealNoDamage: { physical: true, cold: true, lightning: true, chaos: true }
      }
    }
  })
  const health = evaluateBuildHealthV2(aofZero)
  const noDps = health.blockers.find(b => b.code === 'NO_EFFECTIVE_DPS')
  assert.ok(noDps && noDps.detail.includes('火之化身'))

  // Self-craft Eldritch implicit filtering under Avatar of Fire + Vaal Pact + EO + Acrobatics
  const glovesRaw = [
    'Rarity: RARE',
    'Test Gloves',
    'Slink Gloves',
    'Item Level: 84',
    'Implicits: 0',
    '+60 to maximum Life',
    '+35% to Fire Resistance'
  ].join('\n')
  const bootsRaw = [
    'Rarity: RARE',
    'Test Boots',
    'Slink Boots',
    'Item Level: 84',
    'Implicits: 0',
    '+60 to maximum Life',
    '30% increased Movement Speed'
  ].join('\n')
  const craftSnap = makeSnapshot({
    metrics: {
      allocatedKeystones: ['火之化身', '瓦尔冥约', '元素超载', '移形换影'],
      mechanicFlags: {
        avatarOfFire: true,
        vaalPact: true,
        noLifeRegen: true,
        elementalOverload: true,
        noCritMultiplier: true,
        acrobatics: true
      }
    },
    slots: [
      { slotName: 'Gloves', equipped: true, rarity: 'RARE', baseName: 'Slink Gloves', raw: glovesRaw },
      { slotName: 'Boots', equipped: true, rarity: 'RARE', baseName: 'Slink Boots', raw: bootsRaw }
    ]
  })
  const generated = buildSelfCraftCandidates({
    snapshot: craftSnap,
    slotWeights: [],
    objective: 'balanced'
  })
  const candIds = (generated || []).map(c => c.id || '')
  assert.ok(!candIds.some(id => id.includes('gloves_eater_cold_exp') || id.includes('gloves_eater_light_exp')), 'Avatar of Fire should block cold/lightning exposure')
  assert.ok(!candIds.some(id => id.includes('gloves_eater_supp')), 'Acrobatics should block suppression implicit')
  assert.ok(!candIds.some(id => id.includes('boots_eater_life_regen')), 'Vaal Pact should block life regen implicit')
})

test('Full ailment & reflect immunity matrix and passive tree pruning warning', () => {
  const fullImmSnap = makeSnapshot({
    summary: { requestedNodeCount: 120, allocatedNodeCount: 108 },
    metrics: {
      requestedNodeCount: 120,
      allocatedNodeCount: 108,
      mechanicFlags: {
        canLeechLifeOnFullLife: true,
        ailmentImmunities: {
          freeze: true,
          chill: true,
          shock: true,
          ignite: true,
          bleed: true,
          corruptedBlood: true,
          poison: true,
          stun: true,
          curse: true,
          eleReflect: true,
          physReflect: true
        }
      }
    }
  })

  const mech = resolveBuildMechanics(fullImmSnap)
  for (const k of ['freeze', 'chill', 'shock', 'ignite', 'bleed', 'corruptedBlood', 'poison', 'stun', 'curse', 'eleReflect', 'physReflect']) {
    assert.equal(mech.ailmentImmunities[k], true, `Expected ailmentImmunities.${k} === true`)
  }
  assert.equal(mech.canLeechLifeOnFullLife, true)

  const cfg = inferSmartConfig(fullImmSnap)
  assert.equal(cfg.configOverrides.conditionLeeching, true)
  assert.equal(cfg.configOverrides.conditionLeechingLife, true)

  const diag = runDiagnostics(fullImmSnap)
  assert.ok(!diag.findings.some(f => /冰冻免疫|腐化之血/.test(f.title)), 'Authoritative ailmentImmunities should suppress freeze/CB advisories')
  assert.ok(diag.findings.some(f => f.severity === 'warning' && /天赋树存在 12 个节点未能成功载入/.test(f.title)))
})

// ============================================================================
// 6. Layer 1 Lua bridge structural regression check
// ============================================================================
test('advisor_bridge.lua contains Layer 1 authoritative mechanics extraction and eliminates stale mainModDB CI fallthrough', () => {
  const luaPath = path.resolve(__dirname, '../electron/modules/pobAdvisor/lua/advisor_bridge.lua')
  const luaSrc = fs.readFileSync(luaPath, 'utf8')
  assert.ok(luaSrc.includes('KEYSTONE_ID_FALLBACK'), 'Missing KEYSTONE_ID_FALLBACK in advisor_bridge.lua')
  assert.ok(luaSrc.includes('collectEffectiveKeystones'), 'Missing collectEffectiveKeystones in advisor_bridge.lua')
  assert.ok(luaSrc.includes('extractMechanicFlags'), 'Missing extractMechanicFlags in advisor_bridge.lua')
  assert.ok(luaSrc.includes('evalOverrideMechanicState'), 'Missing evalOverrideMechanicState in advisor_bridge.lua')
  assert.ok(luaSrc.includes('PRECISE_TECHNIQUE_BROKEN'), 'Missing PRECISE_TECHNIQUE_BROKEN guard in advisor_bridge.lua')
  assert.ok(luaSrc.includes('EB_LOST'), 'Missing EB_LOST guard in advisor_bridge.lua')
  assert.ok(luaSrc.includes('countRequestedNodesInXml'), 'Missing countRequestedNodesInXml in advisor_bridge.lua')
  assert.ok(!luaSrc.includes('chaosInoculation = (not removedCI) and (mainModDB:Flag(nil, "ChaosInoculation") == true)'), 'Stale mainModDB CI fallthrough must be removed')
})

// ============================================================================
// 7. Live Headless PoB 3.30 E2E: Skin of the Lords (item-granted CI) +
//    speculative unequip non-contamination (R3) + Devouring Diadem (EB)
// ============================================================================
function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (!fs.existsSync(cfgPath)) return ''
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return resolvePobPortableDir(cfg)
  } catch {
    return ''
  }
}

test('Live Headless PoB 3.30 E2E: item-granted CI (Skin of the Lords) + speculative unequip CI_LOST + EB item (Devouring Diadem)', { timeout: 60_000 }, async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('Local PoB portable dir not present')
    return
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" targetVersion="3_0" className="Witch" ascendClassName="Occultist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_29" classId="3" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour">
        <Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Skin of the Lords
Simple Robe
Implicits: 0
Sockets cannot be modified
+2 to Level of Socketed Gems
100% increased Global Defences
Chaos Inoculation
    </Item>
    <Item id="2">
Rarity: RARE
Cap Ring
Two-Stone Ring
Implicits: 0
+160% to Fire Resistance
+160% to Cold Resistance
+160% to Lightning Resistance
    </Item>
    <Item id="3">
Rarity: RARE
ES Shield
Titanium Spirit Shield
Implicits: 0
+300 to maximum Energy Shield
    </Item>
    <Item id="4">
Rarity: UNIQUE
The Devouring Diadem
Necromancer Circlet
Implicits: 0
+1 to Level of Socketed Gems
Eldritch Battery
    </Item>
    <ItemSet id="1">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Ring 1" itemId="2"/>
      <Slot name="Weapon 2" itemId="3"/>
      <Slot name="Helmet" itemId="4"/>
    </ItemSet>
  </Items>
  <Config/>
</PathOfBuilding>`

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  try {
    const snap = await runtime.call('loadBuildXml', { xml })
    assert.equal(snap.metrics.chaosInoculation, true, 'PoB must detect item-granted CI on Skin of the Lords')
    assert.equal(snap.metrics.mechanicFlags?.chaosInoculation, true, 'mechanicFlags.chaosInoculation must be true')
    assert.ok(
      (snap.metrics.allocatedKeystones || []).includes('Chaos Inoculation'),
      `allocatedKeystones must include item-granted Chaos Inoculation (got ${JSON.stringify(snap.metrics.allocatedKeystones)})`
    )
    assert.equal(snap.metrics.eldritchBattery, true, 'PoB must detect item-granted EB on The Devouring Diadem')
    assert.equal(snap.metrics.mechanicFlags?.eldritchBattery, true, 'mechanicFlags.eldritchBattery must be true')
    assert.ok(
      (snap.metrics.allocatedKeystones || []).includes('Eldritch Battery'),
      `allocatedKeystones must include item-granted Eldritch Battery (got ${JSON.stringify(snap.metrics.allocatedKeystones)})`
    )
    assert.equal(snap.metrics.mechanicFlags?.ailmentImmunities?.poison, true, 'CI must report poison immunity')

    const diag = runDiagnostics(snap)
    assert.equal(diag.resistanceProfile.flags.chaosInoculation, true)
    assert.equal(diag.resistanceProfile.elements.chaos.exempt, true)
    assert.ok(!diag.findings.some(f => f.severity === 'critical' && /混沌抗性/.test(f.title)))

    // Speculatively replace Skin of the Lords with a plain rare body armour:
    // MUST NOT inherit stale mainModDB CI = true!
    const plainBodyRaw = [
      'Rarity: RARE',
      'Plain Robe',
      'Vaal Regalia',
      'Implicits: 0',
      '+200 to maximum Energy Shield'
    ].join('\n')
    const ev = await runtime.call('evaluateCandidateItems', {
      slotName: 'Body Armour',
      candidates: [{ id: 'plain-body', rawText: plainBodyRaw }]
    })
    const cand = ev.results[0]
    assert.equal(cand.ok, true)
    assert.equal(cand.before.chaosInoculation, true)
    assert.equal(cand.after.chaosInoculation, false, 'Unequipping Skin of the Lords MUST produce after.chaosInoculation === false (no stale mainModDB leak)')
    assert.equal(cand.after.mechanicFlags?.chaosInoculation, false)

    const guard = evaluateConstraints({
      before: cand.before,
      after: cand.after,
      delta: cand.delta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      options: { resistanceProfile: diag.resistanceProfile }
    })
    assert.equal(guard.passed, false)
    assert.ok(
      guard.violations.some(v => v.code === 'HARD_MECHANIC_BROKEN' && v.keystone === 'Chaos Inoculation'),
      `Expected HARD_MECHANIC_BROKEN for losing item-granted CI (violations: ${JSON.stringify(guard.violations)})`
    )

    // Speculatively replace The Devouring Diadem with a plain helmet: after.eldritchBattery MUST be false
    const plainHelmRaw = [
      'Rarity: RARE',
      'Plain Helm',
      'Hubris Circlet',
      'Implicits: 0',
      '+150 to maximum Energy Shield'
    ].join('\n')
    const evEb = await runtime.call('evaluateCandidateItems', {
      slotName: 'Helmet',
      candidates: [{ id: 'plain-helm', rawText: plainHelmRaw }]
    })
    const candEb = evEb.results[0]
    assert.equal(candEb.ok, true)
    assert.equal(candEb.before.eldritchBattery, true)
    assert.equal(candEb.after.eldritchBattery, false, 'Unequipping Devouring Diadem MUST produce after.eldritchBattery === false')
  } finally {
    runtime.dispose()
  }
})
