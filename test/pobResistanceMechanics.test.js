import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildTopPriorityActions,
  createDefaultAdvisorPreferences,
  partitionDiagnosticsByGroup
} from '../shared/pobAdvisor.js'
import { buildAiSystemPrompt, buildFactContextSummary } from '../electron/modules/pobAdvisor/aiExplainer.js'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { runLocalOptimizers } from '../electron/modules/pobAdvisor/optimizers.js'
import { runReferenceDiff } from '../electron/modules/pobAdvisor/referenceDiff.js'
import { analyzeResistanceProfile, resolveResistanceGuardContext } from '../electron/modules/pobAdvisor/resistanceMechanics.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'

function createBaseSnapshot(overrides = {}) {
  return {
    summary: {
      level: 100,
      className: 'Marauder',
      ascendClassName: 'Chieftain',
      mainSkillName: 'Righteous Fire',
      ...(overrides.summary || {})
    },
    metrics: {
      primaryDps: 14_200_000,
      ehp: 200_000,
      life: 7500,
      energyShield: 0,
      armour: 45000,
      fireRes: 90,
      coldRes: 75,
      lightningRes: 75,
      chaosRes: 75,
      fireResMax: 90,
      coldResMax: 75,
      lightningResMax: 75,
      chaosResMax: 75,
      fireResOverCap: 40,
      coldResOverCap: 30,
      lightningResOverCap: 30,
      chaosResOverCap: 15,
      str: 312,
      dex: 111,
      int: 158,
      reqStr: 310,
      reqDex: 111,
      reqInt: 155,
      hitChance: 100,
      spellSuppressionChance: 0,
      mana: 800,
      manaUnreserved: 68,
      manaCost: 0,
      physMaxHit: 32000,
      chaosInoculation: false,
      bloodMagic: false,
      eldritchBattery: false,
      allocatedKeystones: [],
      ...(overrides.metrics || {})
    },
    slots: overrides.slots || [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Ash, Frost and Storm'], mods: [] }
    ],
    jewels: overrides.jewels || [],
    flasks: overrides.flasks || [],
    skills: overrides.skills || [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Righteous Fire', level: 21, quality: 20, enabled: true }] }
    ],
    allocatedPassives: overrides.allocatedPassives || []
  }
}

test('Sublime Vision (Purity of Fire) + Tempered by War + Dawnbreaker fully exempts negative Cold & Lightning res', () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      fireRes: 90,
      fireResMax: 90,
      fireResOverCap: 42,
      coldRes: -54,
      coldResMax: 90,
      coldResOverCap: 0,
      lightningRes: -48,
      lightningResMax: 90,
      lightningResOverCap: 0,
      chaosRes: 75,
      allocatedKeystones: ['Tempered by War']
    },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      {
        slotName: 'Weapon 2',
        equipped: true,
        name: 'Dawnbreaker',
        mods: [
          '20% of Cold Damage taken as Fire Damage',
          '20% of Lightning Damage taken as Fire Damage'
        ]
      }
    ],
    jewels: [
      {
        name: 'Sublime Vision',
        mods: ['30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire']
      }
    ],
    skills: [
      {
        index: 1,
        enabled: true,
        isMain: true,
        gems: [
          { name: 'Righteous Fire', level: 21, quality: 20, enabled: true },
          { name: 'Purity of Fire', level: 21, quality: 20, enabled: true, isReservation: true }
        ]
      }
    ]
  })

  const diag = runDiagnostics(snapshot)
  const cappedCompare = runDiagnostics({
    ...snapshot,
    metrics: { ...snapshot.metrics, coldRes: 90, coldResOverCap: 42, lightningRes: 90, lightningResOverCap: 42 }
  })
  assert.equal(diag.criticalCount, 0)
  assert.equal(diag.warningCount, 0)
  assert.equal(diag.healthModel?.blockers?.length, 0)
  assert.ok(diag.healthScore >= 95)
  assert.equal(diag.healthScore, cappedCompare.healthScore, '全额豁免的负冰/闪抗绝不可扣减健康分')
  assert.equal(diag.resistanceProfile.elements.cold.exempt, true)
  assert.equal(diag.resistanceProfile.elements.cold.exemptionMode, 'full_conversion')
  assert.equal(diag.resistanceProfile.elements.lightning.exempt, true)
  assert.equal(diag.resistanceProfile.elements.lightning.exemptionMode, 'full_conversion')
  assert.equal(diag.findings.some(f => f.title.includes('元素抗性未达上限')), false)
  assert.equal(diag.findings.some(f => f.title.includes('元素抗性溢出偏低')), false)
  assert.ok(diag.findings.some(f => f.severity === 'info' && f.title.includes('全额承伤转换')))
})

test('Hit 100% + DoT 80% shift (Sublime Vision + Tempered by War + Watcher Eye) exempts redline and only emits info', () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      coldRes: -50,
      lightningRes: -45,
      allocatedKeystones: ['Tempered by War']
    },
    jewels: [
      {
        name: 'Sublime Vision',
        mods: ['30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire']
      },
      {
        name: "Watcher's Eye",
        mods: [
          '20% of Cold Damage from Hits taken as Fire Damage while affected by Purity of Fire',
          '20% of Lightning Damage from Hits taken as Fire Damage while affected by Purity of Fire'
        ]
      }
    ],
    skills: [
      {
        index: 1,
        enabled: true,
        isMain: true,
        gems: [{ name: 'Purity of Fire', level: 21, quality: 20, enabled: true, isReservation: true }]
      }
    ]
  })

  const diag = runDiagnostics(snapshot)
  const cappedCompare = runDiagnostics({
    ...snapshot,
    metrics: { ...snapshot.metrics, coldRes: 75, coldResOverCap: 30, lightningRes: 75, lightningResOverCap: 30 }
  })
  assert.equal(diag.criticalCount, 0)
  assert.equal(diag.warningCount, 0)
  assert.equal(diag.healthModel?.blockers?.length, 0)
  assert.ok(diag.healthScore >= 95)
  assert.equal(diag.healthScore, cappedCompare.healthScore, '高比例豁免的负冰/闪抗绝不可扣减健康分')
  assert.equal(diag.resistanceProfile.elements.cold.exemptionMode, 'hit_full_dot_high')
  assert.equal(diag.resistanceProfile.elements.cold.dotRemainPct, 20)
  assert.ok(diag.findings.some(f => f.severity === 'info' && f.title.includes('高比例承伤转换')))
})

test('Hit-only 100% shift (Eyes of the Greatwolf) downgrades negative resist from critical to warning noting DoT risk', () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      coldRes: -40,
      lightningRes: -35
    },
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        name: 'Eyes of the Greatwolf',
        anoints: ['Whispers of Doom'],
        mods: ['100% of Cold and Lightning Damage from Hits taken as Fire Damage']
      }
    ]
  })

  const diag = runDiagnostics(snapshot)
  assert.equal(diag.criticalCount, 0)
  assert.equal(diag.warningCount, 1)
  assert.equal(diag.resistanceProfile.elements.cold.exemptionMode, 'hit_only_conversion')
  assert.ok(diag.findings.some(f => f.severity === 'warning' && f.title.includes('持续伤害仍有风险')))
})

test('Divine Flesh + Tempered by War (Mahuxotl) exempts Cold/Lightning and enforces capped Chaos Resistance', () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      fireRes: 80,
      fireResMax: 80,
      fireResOverCap: 25,
      coldRes: -60,
      lightningRes: -60,
      chaosRes: 70,
      chaosResMax: 85,
      allocatedKeystones: ['Tempered by War', 'Divine Flesh']
    },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Heart of Flame'], mods: [] },
      { slotName: 'Weapon 2', equipped: true, name: "Mahuxotl's Machination", mods: ['Divine Flesh'] }
    ]
  })

  const diag = runDiagnostics(snapshot)
  assert.equal(diag.resistanceProfile.elements.cold.exemptionMode, 'full_conversion')
  assert.equal(diag.resistanceProfile.elements.lightning.exemptionMode, 'full_conversion')
  assert.equal(diag.findings.some(f => f.title.includes('元素抗性未达上限')), false)
  assert.equal(diag.criticalCount, 1)
  assert.ok(diag.findings.some(f => f.severity === 'critical' && f.title.includes('神圣血肉下混沌抗性未达上限')))
})

test("Doryani's Prototype + CI exempts negative Lightning (-188%) and Chaos, flags only real Cold deficit, and allows negative res drops in constraintGuard", () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      life: 1,
      energyShield: 8900,
      armour: 62000,
      fireRes: 76,
      fireResMax: 76,
      fireResOverCap: 24,
      coldRes: 68,
      coldResMax: 76,
      coldResOverCap: 0,
      lightningRes: -188,
      lightningResMax: 76,
      lightningResOverCap: 0,
      chaosRes: 100,
      chaosInoculation: true
    },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Sovereignty'], mods: [] },
      {
        slotName: 'Body Armour',
        equipped: true,
        name: "Doryani's Prototype",
        mods: [
          'Armour also applies to Lightning Damage taken from Hits',
          'Lightning Resistance does not affect Lightning Damage taken'
        ]
      }
    ]
  })

  const diag = runDiagnostics(snapshot)
  assert.equal(diag.criticalCount, 1)
  const crit = diag.findings.find(f => f.severity === 'critical')
  assert.match(crit.title, /元素抗性未达上限/)
  assert.match(crit.detail, /冰霜抗性/)
  assert.doesNotMatch(crit.detail, /闪电抗性/)
  assert.equal(diag.resistanceProfile.elements.lightning.exempt, true)
  assert.equal(diag.resistanceProfile.elements.chaos.exempt, true)

  // Constraint guard must NOT block dropping lightning res further, and should warn if raising lightning res significantly
  const before = {
    ...snapshot.metrics,
    coldRes: 76,
    defenseMechanics: { ignoreLightningRes: true, exemptResists: ['lightning', 'chaos'] }
  }
  const dropLightCheck = evaluateConstraints({
    before,
    after: { ...before, lightningRes: -200 },
    delta: { dpsPct: 8, ehpPct: 0 }
  })
  assert.equal(dropLightCheck.passed, true)

  const raiseLightCheck = evaluateConstraints({
    before,
    after: { ...before, lightningRes: -140 },
    delta: { dpsPct: 2, ehpPct: 5 }
  })
  assert.equal(raiseLightCheck.passed, true)
  assert.ok(raiseLightCheck.warnings.some(w => w.includes('多里亚尼原型')))
})

test('Melding of the Flesh, Chieftain Valako/Tasalio, Replica Loreweave, Transcendence, Veil of the Night, and Curse Immunity', () => {
  // 1. Melding of the Flesh with low shared cap (76%) -> warns to raise single max res
  const meldingLow = runDiagnostics(createBaseSnapshot({
    metrics: { fireRes: 76, coldRes: 76, lightningRes: 76, fireResMax: 76, coldResMax: 76, lightningResMax: 76 },
    jewels: [{ name: 'Melding of the Flesh', mods: ['Elemental Resistances are capped by your highest Maximum Elemental Resistance instead'] }]
  }))
  assert.equal(meldingLow.criticalCount, 0)
  assert.ok(meldingLow.findings.some(f => f.severity === 'warning' && f.title.includes('梅尔丁之肉共享最大抗性偏低')))

  // 2. Chieftain Valako/Tasalio -> tailors uncapped cold/light suggestion to stack Fire Resistance
  const chieftainUncapped = runDiagnostics(createBaseSnapshot({
    metrics: {
      fireRes: 90, fireResMax: 90,
      coldRes: 70, coldResMax: 90,
      lightningRes: 90, lightningResMax: 90,
      defenseMechanics: { fireMaxResToColdLight: true, fireResToColdLight: true }
    }
  }))
  const critChieftain = chieftainUncapped.findings.find(f => f.severity === 'critical')
  assert.match(critChieftain.suggestion, /火焰抗性/)

  // 3. Replica Loreweave (locked max 72%) -> 72/72 is NOT uncapped
  const replicaLore = runDiagnostics(createBaseSnapshot({
    metrics: { fireRes: 72, coldRes: 72, lightningRes: 72, fireResMax: 72, coldResMax: 72, lightningResMax: 72 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Body Armour', equipped: true, name: 'Replica Loreweave', mods: ['Your Maximum Resistances are 72%'] }
    ]
  }))
  assert.equal(replicaLore.criticalCount, 0)
  assert.ok(replicaLore.mechanics.some(m => m.id === 'loreweave'))

  // 4. Transcendence -> 60/60 is NOT uncapped, and low physMaxHit gives Transcendence-specific advice
  const transc = runDiagnostics(createBaseSnapshot({
    metrics: {
      fireRes: 60, coldRes: 60, lightningRes: 60,
      fireResMax: 60, coldResMax: 60, lightningResMax: 60,
      physMaxHit: 7500,
      allocatedKeystones: ['Transcendence']
    }
  }))
  assert.equal(transc.criticalCount, 0)
  const physWarn = transc.findings.find(f => f.title.includes('物理单次最大承伤偏低'))
  assert.ok(physWarn)
  assert.match(physWarn.suggestion, /超然/)

  // 5. Veil of the Night -> 0% elemental resists exempted from critical redline
  const veil = runDiagnostics(createBaseSnapshot({
    metrics: { fireRes: 0, coldRes: 0, lightningRes: 0, fireResOverCap: 0, coldResOverCap: 0, lightningResOverCap: 0 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Helmet', equipped: true, name: 'Veil of the Night', mods: ['Elemental Resistances are Zero'] }
    ]
  }))
  assert.equal(veil.criticalCount, 0)
  assert.ok(veil.findings.some(f => f.severity === 'info' && f.title.includes('夜幕面纱')))

  // 6. Curse Immunity + Wise Oak -> skips low overcap warning and emits Wise Oak note
  const curseImm = runDiagnostics(createBaseSnapshot({
    metrics: { fireRes: 75, coldRes: 75, lightningRes: 75, fireResMax: 75, coldResMax: 75, lightningResMax: 75, fireResOverCap: 2, coldResOverCap: 2, lightningResOverCap: 2 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Weapon 2', equipped: true, name: "Atziri's Reflection", mods: ['Unaffected by Curses'] }
    ],
    flasks: [
      { baseName: 'Bismuth Flask', name: 'The Wise Oak', quality: 20, active: true, mods: [] }
    ]
  }))
  assert.equal(curseImm.warningCount, 0)
  assert.equal(curseImm.findings.some(f => f.title.includes('溢出偏低')), false)
  assert.ok(curseImm.findings.some(f => f.severity === 'info' && f.title.includes('智者橡木')))
})

test('Chaos special mechanics: Fourth Vow, Tainted Pact, Eternal Damnation, and Shavronne ES shield', () => {
  // 1. Fourth Vow + high armour + 25% chaos res -> downgraded from warning to info
  const fourthVow = runDiagnostics(createBaseSnapshot({
    metrics: { armour: 50000, chaosRes: 25 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Body Armour', equipped: true, name: 'The Fourth Vow', mods: ['Armour also applies to Chaos Damage taken from Hits'] }
    ]
  }))
  assert.equal(fourthVow.warningCount, 0)
  assert.ok(fourthVow.findings.some(f => f.severity === 'info' && f.title.includes('第四誓言')))

  // 2. Tainted Pact + negative chaos res -> exempts critical redline
  const tainted = runDiagnostics(createBaseSnapshot({
    metrics: { chaosRes: -40 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Tainted Pact', anoints: ['Charisma'], mods: ['Taking Chaos Damage over Time heals you instead while Leeching Life'] }
    ]
  }))
  assert.equal(tainted.criticalCount, 0)
  assert.ok(tainted.findings.some(f => f.severity === 'info' && f.title.includes('污秽契约')))

  // 3. Eternal Damnation + 55% chaos res (below 75 max) -> warns to cap chaos res
  const eternal = runDiagnostics(createBaseSnapshot({
    metrics: { chaosRes: 55, chaosResMax: 75 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Eternal Damnation', anoints: ['Charisma'], mods: ['Gain additional Elemental Damage Reduction equal to half your Chaos Resistance'] }
    ]
  }))
  assert.ok(eternal.findings.some(f => f.severity === 'warning' && f.title.includes('永恒诅咒')))

  // 4. Shavronne's Wrappings + negative chaos res -> accurate ES break wording (not bypassing ES)
  const shavs = runDiagnostics(createBaseSnapshot({
    metrics: { chaosRes: -30, energyShield: 8000 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Body Armour', equipped: true, name: "Shavronne's Wrappings", mods: ['Chaos Damage does not bypass Energy Shield'] }
    ]
  }))
  const shavCrit = shavs.findings.find(f => f.severity === 'critical')
  assert.match(shavCrit.detail, /防穿盾.*能量护盾/)
})

test('Lua defenseMechanics damageShift takes authority and drives constraintGuard + AI prompt exemptions', () => {
  const snapshot = createBaseSnapshot({
    metrics: {
      fireRes: 90,
      fireResMax: 90,
      fireResOverCap: 35,
      coldRes: -60,
      lightningRes: -60,
      defenseMechanics: {
        damageShift: {
          hit: {
            fire: { fire: 100 },
            cold: { fire: 100, cold: 0 },
            lightning: { fire: 100, lightning: 0 },
            chaos: { chaos: 100 }
          },
          dot: {
            fire: { fire: 100 },
            cold: { fire: 100, cold: 0 },
            lightning: { fire: 100, lightning: 0 },
            chaos: { chaos: 100 }
          }
        },
        exemptResists: ['cold', 'lightning']
      }
    }
  })

  const profile = analyzeResistanceProfile(snapshot)
  assert.deepEqual(profile.exemptElementalKeys.sort(), ['cold', 'lightning'])

  const diag = runDiagnostics(snapshot)
  assert.equal(diag.criticalCount, 0)

  // Constraint guard must allow swapping gear that drops exempted cold/lightning resists
  const guard = evaluateConstraints({
    before: snapshot.metrics,
    after: { ...snapshot.metrics, coldRes: -90, lightningRes: -85 },
    delta: { dpsPct: 6, ehpPct: 3 }
  })
  assert.equal(guard.passed, true)

  // AI prompt receives exemptResists & forbids flagging them
  const facts = buildFactContextSummary({
    snapshot,
    diagnostics: diag,
    preferences: {},
    smartConfig: { assumptions: [] },
    localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] }
  })
  assert.deepEqual(facts.metrics.exemptResists.sort(), ['cold', 'lightning'])
  const prompt = buildAiSystemPrompt(facts)
  assert.match(prompt, /特殊抗性机制豁免/)
})

test('buildTopPriorityActions promotes critical redlines first, deduplicates upgrades, filters Lv.100 level-up passives, and partitionDiagnosticsByGroup splits 3 groups', () => {
  const report = {
    snapshot: { summary: { level: 100 } },
    diagnostics: {
      findings: [
        { severity: 'critical', category: 'defense', group: 'defense', title: '冰霜抗性未达上限', detail: '缺 8%' },
        { severity: 'warning', category: 'gems', group: 'offense', title: '主技能组宝石未满 20/20', detail: '2 颗' },
        { severity: 'warning', category: 'flask', group: 'equipment', title: '1 瓶药剂未满品质', detail: '红玉药剂' }
      ]
    },
    overview: [
      { id: 'pas-lvlup', category: 'passive', subType: 'next', title: '升级加点推荐：野蛮之力', score: 99, passed: true, delta: { dpsPct: 20, ehpPct: 0 }, patch: { type: 'modifyNodes', addNodeIds: [123], removeNodeIds: [] } },
      { id: 'anoint-best', category: 'anoint', title: '项链涂油：炙热之心', score: 12, passed: true, delta: { dpsPct: 7.4, ehpPct: 1.2 }, patch: { type: 'setAnoint', nodeName: 'Ash, Frost and Storm' } },
      { id: 'anoint-alt', category: 'anoint', title: '项链涂油：次级方案', score: 9, passed: true, delta: { dpsPct: 5.0, ehpPct: 0 }, patch: { type: 'setAnoint', nodeName: 'Heart of Flame' } },
      { id: 'gem-1', category: 'gem', title: '元素集中 升至 21/20', score: 8, passed: true, delta: { dpsPct: 5.8, ehpPct: 0 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, gemName: 'Elemental Focus Support', level: 21, quality: 20 } },
      { id: 'trade-1', category: 'trade', slotName: 'Ring 2', title: '魂火指环', priceText: '6 D', instantBuyout: true, score: 7, passed: true, delta: { dpsPct: 4.6, ehpPct: 6.2 }, patch: { type: 'equipItem', slotName: 'Ring 2', rawText: 'x' } }
    ]
  }

  const top3 = buildTopPriorityActions(report, 3)
  assert.equal(top3.length, 3)
  assert.equal(top3[0].critical, true)
  assert.equal(top3[0].title, '冰霜抗性未达上限')
  // Lv.100 level-up passive MUST be filtered out; duplicate anoint MUST be deduplicated
  assert.equal(top3[1].id, 'anoint-best')
  assert.equal(top3[2].id, 'gem-1')
  assert.equal(top3.some(i => i.id === 'pas-lvlup'), false)

  const groups = partitionDiagnosticsByGroup(report.diagnostics.findings)
  assert.equal(groups.defense.length, 1)
  assert.equal(groups.offense.length, 1)
  assert.equal(groups.equipment.length, 1)
})

// ===========================================================================
// Regression tests for 9dee0be6 independent code review findings
// ===========================================================================

test('[严重-1] Melding of the Flesh with synthetic elemental overrideResMax is NEVER misclassified as Loreweave', () => {
  const meldingWithLuaOverride = createBaseSnapshot({
    metrics: {
      fireRes: 90,
      coldRes: 90,
      lightningRes: 90,
      fireResMax: 90,
      coldResMax: 90,
      lightningResMax: 90,
      defenseMechanics: {
        meldingOfTheFlesh: true,
        // Even if synthetic elemental overrideResMax leaked without chaos override, JS must exclude Melding
        overrideResMax: { fire: 90, cold: 90, lightning: 90 }
      }
    },
    jewels: [
      {
        name: 'Melding of the Flesh',
        mods: ['Elemental Resistances are capped by your highest Maximum Elemental Resistance instead']
      }
    ]
  })
  const diagMelding = runDiagnostics(meldingWithLuaOverride)
  assert.equal(diagMelding.resistanceProfile.flags.meldingOfTheFlesh, true)
  assert.equal(diagMelding.resistanceProfile.flags.loreweave, false)
  assert.equal(diagMelding.resistanceProfile.flags.replicaLoreweave, false)
  assert.equal(diagMelding.mechanics.some(m => m.id === 'melding'), true)
  assert.equal(diagMelding.mechanics.some(m => m.id === 'loreweave'), false)

  // True Loreweave overrides all 4 (fire/cold/lightning/chaos)
  const trueLoreweave = createBaseSnapshot({
    metrics: {
      fireRes: 78,
      coldRes: 78,
      lightningRes: 78,
      fireResMax: 78,
      coldResMax: 78,
      lightningResMax: 78,
      defenseMechanics: {
        overrideResMax: { fire: 78, cold: 78, lightning: 78, chaos: 78 }
      }
    }
  })
  const diagLore = runDiagnostics(trueLoreweave)
  assert.equal(diagLore.resistanceProfile.flags.loreweave, true)
  assert.equal(diagLore.resistanceProfile.flags.replicaLoreweave, false)
  assert.equal(diagLore.mechanics.some(m => m.id === 'loreweave'), true)
})

test('[严重-2] constraintGuard re-evaluates post-change (after) exemptions and intercepts removing Doryani / conversion / Tainted Pact', () => {
  // 1. Removing Doryani's Prototype: before has -150% lightning res (exempt), after loses Doryani with -120% (higher than -150 but uncapped!)
  const doryaniBefore = {
    fireRes: 75, fireResMax: 75,
    coldRes: 75, coldResMax: 75,
    lightningRes: -150, lightningResMax: 75,
    chaosRes: 75, chaosResMax: 75,
    str: 150, reqStr: 100, dex: 150, reqDex: 100, int: 150, reqInt: 100,
    manaUnreserved: 100, manaCost: 20, hitChance: 100, spellSuppressionChance: 0,
    defenseMechanics: { ignoreLightningRes: true, exemptResists: ['lightning'] }
  }
  const doryaniProfile = analyzeResistanceProfile(createBaseSnapshot({ metrics: doryaniBefore }))

  const removeDoryani = evaluateConstraints({
    before: doryaniBefore,
    after: {
      ...doryaniBefore,
      lightningRes: -120,
      defenseMechanics: { ignoreLightningRes: false, exemptResists: [] }
    },
    delta: { dpsPct: -5, ehpPct: 10 },
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    options: { resistanceProfile: doryaniProfile }
  })
  assert.equal(removeDoryani.passed, false)
  assert.ok(removeDoryani.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('闪抗')))

  // Keeping Doryani while swapping another slot (after still has ignoreLightningRes/exemptResists) -> passes
  const keepDoryani = evaluateConstraints({
    before: doryaniBefore,
    after: {
      ...doryaniBefore,
      lightningRes: -180,
      defenseMechanics: { ignoreLightningRes: true, exemptResists: ['lightning'] }
    },
    delta: { dpsPct: 8, ehpPct: 0 },
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    options: { resistanceProfile: doryaniProfile }
  })
  assert.equal(keepDoryani.passed, true)

  // 2. Removing Tempered by War / Dawnbreaker (losing 100% cold/lightning conversion)
  const shiftBefore = {
    ...doryaniBefore,
    fireRes: 90, fireResMax: 90,
    coldRes: -50, coldResMax: 90,
    lightningRes: -50, lightningResMax: 90,
    defenseMechanics: { exemptResists: ['cold', 'lightning'] }
  }
  const removeShift = evaluateConstraints({
    before: shiftBefore,
    after: {
      ...shiftBefore,
      defenseMechanics: { exemptResists: [] }
    },
    delta: { dpsPct: 12, ehpPct: -20 }
  })
  assert.equal(removeShift.passed, false)
  assert.ok(removeShift.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('冰抗')))
  assert.ok(removeShift.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('闪抗')))

  // 3. Removing Tainted Pact with negative chaos res -> intercepted with CHAOS_RES_UNCAP
  const taintedBefore = {
    ...doryaniBefore,
    lightningRes: 75,
    chaosRes: -40,
    defenseMechanics: { taintedPact: true, exemptResists: ['chaos'] }
  }
  const removeTainted = evaluateConstraints({
    before: taintedBefore,
    after: {
      ...taintedBefore,
      defenseMechanics: { taintedPact: false, exemptResists: [] }
    },
    delta: { dpsPct: 5, ehpPct: 0 }
  })
  assert.equal(removeTainted.passed, false)
  assert.ok(removeTainted.violations.some(v => v.code === 'CHAOS_RES_UNCAP'))
})

test('[严重-4] Unified exemptions: chaos hit-only shift does NOT exempt guard, and optimizers/referenceDiff pass resistanceProfile', async () => {
  // Hit-only chaos shift (dot still 100% chaos) must NOT exempt chaos in resolveResistanceGuardContext
  const ctxHitOnlyChaos = resolveResistanceGuardContext({
    chaosRes: -30,
    defenseMechanics: {
      damageShift: {
        hit: { chaos: { fire: 100, chaos: 0 } },
        dot: { chaos: { chaos: 100 } }
      },
      exemptResists: []
    }
  }, {
    chaosRes: -45,
    defenseMechanics: {
      damageShift: {
        hit: { chaos: { fire: 100, chaos: 0 } },
        dot: { chaos: { chaos: 100 } }
      },
      exemptResists: []
    }
  })
  assert.equal(ctxHitOnlyChaos.exemptChaos, false)

  // Tainted Pact profile passed through runLocalOptimizers & runReferenceDiff prevents CHAOS_RES_UNCAP warning/violation
  const taintedSnapshot = createBaseSnapshot({
    metrics: { chaosRes: 75, chaosResMax: 75 },
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        name: 'Tainted Pact',
        anoints: ['Charisma'],
        mods: ['Taking Chaos Damage over Time heals you instead while Leeching Life']
      }
    ]
  })
  const diag = runDiagnostics(taintedSnapshot)
  assert.equal(diag.resistanceProfile.exemptChaos, true)

  const beforeMetrics = { ...taintedSnapshot.metrics, chaosRes: 75 }
  const afterMetrics = { ...taintedSnapshot.metrics, chaosRes: -20 }
  const runtimeStub = {
    async call(method) {
      if (method === 'optimizeGems') {
        return {
          upgrades: [{
            kind: 'level21', groupIndex: 1, gemIndex: 1, fromGem: 'Righteous Fire', toGem: 'Righteous Fire',
            fromLevel: 20, fromQuality: 20, toLevel: 21, toQuality: 20,
            before: beforeMetrics, after: afterMetrics, delta: { dpsPct: 5, ehpPct: 0 }, patch: { type: 'upgradeGem' }
          }],
          replacements: []
        }
      }
      if (method === 'optimizeAnoints') return { currentAnoint: 'Charisma', candidates: [] }
      if (method === 'analyzePassiveNodes') return { masterySwaps: [], swaps: [], bestNextNodes: [], treeMap: null }
      if (method === 'computeSlotWeights') return { slots: [] }
      if (method === 'loadBuildXml') return { ...taintedSnapshot, slots: [{ slotName: 'Ring 1', equipped: true, name: 'Ref Ring', raw: 'Rarity: RARE\nRef Ring\nRuby Ring' }] }
      if (method === 'evaluateReferenceDiffBatch') {
        return {
          slotResults: [{ id: 'ref-slot-Ring 1', ok: true, before: beforeMetrics, after: afterMetrics, delta: { dpsPct: 6, ehpPct: 1 } }],
          jewelResults: [],
          gemUpgradeResults: []
        }
      }
      return {}
    }
  }

  const opt = await runLocalOptimizers(runtimeStub, taintedSnapshot, createDefaultAdvisorPreferences(), {
    resistanceProfile: diag.resistanceProfile
  })
  assert.equal(opt.gems[0].passed, true)
  assert.equal(opt.gems[0].violations.some(v => v.code === 'CHAOS_RES_UNCAP'), false)

  const ref = await runReferenceDiff(runtimeStub, {
    currentXml: '<PathOfBuilding/>',
    currentSnapshot: taintedSnapshot,
    referenceXml: '<PathOfBuilding/>',
    configOverrides: {},
    activateUtilityFlasks: true,
    mainSocketGroup: 1,
    preferences: createDefaultAdvisorPreferences(),
    resistanceProfile: diag.resistanceProfile
  })
  assert.equal(ref.items[0].passed, true)
  assert.equal(ref.items[0].violations.some(v => v.code === 'CHAOS_RES_UNCAP'), false)
})

test('[重要-1] Cached legacy session restoration re-runs runDiagnostics and clears stale false-positive resistance redlines', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-cache-res-diag-'))
  try {
    const legacySnapshot = createBaseSnapshot({
      metrics: {
        fireRes: 75, fireResMax: 75, fireResOverCap: 25,
        coldRes: 75, coldResMax: 75, coldResOverCap: 25,
        lightningRes: -180, lightningResMax: 75, lightningResOverCap: 0,
        chaosRes: 50, armour: 50000
      },
      slots: [
        { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
        {
          slotName: 'Body Armour',
          equipped: true,
          name: "Doryani's Prototype",
          mods: ['Lightning Resistance does not affect Lightning Damage taken']
        }
      ]
    })
    const staleCached = {
      schemaVersion: 2,
      savedAt: '2026-12-01T10:00:00.000Z',
      session: {
        id: 'legacy-doryani',
        effectiveXml: '<PathOfBuilding/>',
        preferences: createDefaultAdvisorPreferences(),
        smartConfig: { assumptions: [], configOverrides: {}, activateUtilityFlasks: true },
        snapshot: legacySnapshot,
        // Stale pre-fix diagnostics with false-positive lightning redline & penalized score
        diagnostics: {
          healthScore: 78,
          criticalCount: 1,
          warningCount: 0,
          findings: [
            { severity: 'critical', category: 'defense', title: '元素抗性未达上限', detail: '闪电抗性 -180% / 75%' }
          ]
        },
        localOptimizations: { gems: [], anoints: { items: [] }, passives: { items: [] }, slotWeights: [] },
        tradeResultsBySlot: {}
      },
      characterProfiles: {}
    }
    fs.writeFileSync(path.join(tmpDir, 'pob-advisor-session.international.json'), JSON.stringify(staleCached))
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
      assert.equal(svc.session.diagnostics.criticalCount, 0)
      assert.equal(svc.session.diagnostics.healthModel?.modelVersion, '2.4.0')
      assert.equal(svc.session.diagnostics.healthModel?.blockers?.length, 0)
      assert.ok(svc.session.diagnostics.healthScore > 78, '清除旧缓存误报红线后健康分应显著高于旧缓存 78 分')
      assert.equal(
        svc.session.diagnostics.healthScore,
        runDiagnostics(legacySnapshot, { scenario: staleCached.session.preferences.scenario }).healthScore
      )
      assert.equal(svc.session.diagnostics.findings.some(f => f.title.includes('元素抗性未达上限')), false)
      assert.equal(svc.session.diagnostics.resistanceProfile.elements.lightning.exempt, true)
    } finally {
      svc.dispose()
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('[重要-2][重要-7][次要-1][次要-3] Hit-only positive low res warns, PoB tag stripping & conditional shift skip, separate Veil entries, and partial/inactive-aura negative tests', () => {
  // 1. [重要-2] Hit-only 100% shift with positive-but-low res (15% / 20%) warns about DoT risk while still exempting critical
  const hitOnlyPosLow = runDiagnostics(createBaseSnapshot({
    metrics: { coldRes: 15, lightningRes: 20 },
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        name: 'Eyes of the Greatwolf',
        anoints: ['Charisma'],
        mods: ['100% of Cold and Lightning Damage from Hits taken as Fire Damage']
      }
    ]
  }))
  assert.equal(hitOnlyPosLow.criticalCount, 0)
  assert.equal(hitOnlyPosLow.resistanceProfile.elements.cold.status, 'warn')
  assert.equal(hitOnlyPosLow.resistanceProfile.elements.lightning.status, 'warn')
  assert.ok(hitOnlyPosLow.findings.some(f => f.severity === 'warning' && f.title.includes('持续伤害仍有风险')))

  // 2. [重要-7] PoB {tags:...}{range:...} prefixes stripped for fixed res & keystones; conditional shift skipped in fallback
  const taggedAndConditional = runDiagnostics(createBaseSnapshot({
    metrics: { fireRes: 75, coldRes: -20, lightningRes: 75 },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      {
        slotName: 'Helmet',
        equipped: true,
        name: 'Tagged Item',
        mods: [
          '{tags:resistance}{range:0.5}Fire Resistance is 75%',
          '{tags:elemental}100% of Cold Damage taken as Fire Damage if 2 Crusader Items are Equipped'
        ]
      }
    ]
  }))
  assert.equal(taggedAndConditional.resistanceProfile.flags.overrideRes.fire, 75)
  assert.equal(taggedAndConditional.resistanceProfile.elements.cold.exempt, false)
  assert.equal(taggedAndConditional.criticalCount, 1)

  // 3. [次要-1] Generic chaos overrideRes=0 without Replica Veil item name uses generic label, and both Veils emit separately
  const genericChaosZero = runDiagnostics(createBaseSnapshot({
    metrics: { chaosRes: 0, defenseMechanics: { overrideRes: { chaos: 0 }, exemptResists: ['chaos'] } }
  }))
  const lockMech = genericChaosZero.mechanics.find(m => m.id === 'replica_veil_of_the_night')
  assert.equal(lockMech?.name, '抗性锁零机制')
  assert.ok(genericChaosZero.findings.some(f => f.severity === 'info' && f.title.includes('抗性锁零机制')))

  const bothVeils = runDiagnostics(createBaseSnapshot({
    metrics: {
      fireRes: 0, coldRes: 0, lightningRes: 0, chaosRes: 0,
      defenseMechanics: { overrideRes: { fire: 0, cold: 0, lightning: 0, chaos: 0 }, exemptResists: ['fire', 'cold', 'lightning', 'chaos'] }
    },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Helmet', equipped: true, name: 'Veil of the Night', mods: ['Elemental Resistances are Zero'] }
    ]
  }))
  assert.ok(bothVeils.mechanics.some(m => m.id === 'veil_of_the_night' && m.name === '夜幕面纱'))
  assert.ok(bothVeils.mechanics.some(m => m.id === 'replica_veil_of_the_night' && m.name === '抗性锁零机制'))

  // 4. [次要-3] Partial conversion (80% < 100%) STILL flags critical redline
  const partialShift = runDiagnostics(createBaseSnapshot({
    metrics: { coldRes: -40, allocatedKeystones: ['Tempered by War'] },
    jewels: [
      { name: 'Sublime Vision', mods: ['30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire'] }
    ],
    skills: [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Purity of Fire', level: 21, quality: 20, enabled: true }] }
    ]
  }))
  assert.equal(partialShift.resistanceProfile.elements.cold.exempt, false)
  assert.equal(partialShift.resistanceProfile.elements.cold.hitRemainPct, 20)
  assert.equal(partialShift.criticalCount, 1)

  // 5. [次要-3] Purity of Fire disabled -> Sublime Vision conditional shift does NOT activate
  const auraOff = runDiagnostics(createBaseSnapshot({
    metrics: { coldRes: -40, allocatedKeystones: ['Tempered by War'] },
    slots: [
      { slotName: 'Amulet', equipped: true, name: 'Rare Amulet', anoints: ['Charisma'], mods: [] },
      { slotName: 'Weapon 2', equipped: true, name: 'Dawnbreaker', mods: ['20% of Cold Damage taken as Fire Damage'] }
    ],
    jewels: [
      { name: 'Sublime Vision', mods: ['30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire'] }
    ],
    skills: [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Purity of Fire', level: 21, quality: 20, enabled: false }] }
    ]
  }))
  assert.equal(auraOff.resistanceProfile.elements.cold.exempt, false)
  assert.equal(auraOff.resistanceProfile.elements.cold.hitRemainPct, 30)
  assert.equal(auraOff.criticalCount, 1)
})

function findInstalledPobDirForResistanceTest() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (!fs.existsSync(cfgPath)) return ''
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return resolvePobPortableDir(cfg)
  } catch {
    return ''
  }
}

const CONNECTED_WITCH_JEWEL_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12128,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,19732,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63425,63447,63976,64210,64583,65568,65570,65578,65888,65890,65898'

function buildMinimalPobXml({ itemsXml, slotsXml, socketsXml = '', nodes = CONNECTED_WITCH_JEWEL_NODES, skillsXml = '' }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    '\t<Build level="95" targetVersion="3_0" className="Witch" ascendClassName="Elementalist" mainSocketGroup="1"/>',
    `\t<Tree activeSpec="1"><Spec classId="3" ascendClassId="2" nodes="${nodes}" treeVersion="3_29"><Sockets>${socketsXml}</Sockets></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}<Skill enabled="true" slot="Weapon 1"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill></SkillSet></Skills>`,
    '\t<Config/>',
    '</PathOfBuilding>'
  ].join('\n')
}

test('live Headless PoB integration: [严重-1] Melding!=Loreweave, [严重-3] ChaosNotBypassES & CurseImmune flags, [严重-2][严重-4][重要-3] Doryani/TaintedPact removal guard & computeSlotGap', { timeout: 120_000 }, async t => {
  const pobDir = findInstalledPobDirForResistanceTest()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB 抗性机制集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    // -----------------------------------------------------------------------
    // Case 1: Melding of the Flesh + Shavronne's Wrappings + Atziri's Reflection
    // Verifies [严重-1] (no false Loreweave) and [严重-3] (real PoB ChaosNotBypassEnergyShield & CurseEffectOnSelf)
    // -----------------------------------------------------------------------
    const meldingXml = buildMinimalPobXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'Melding of the Flesh',
        'Cobalt Jewel',
        'Radius: Small',
        '-70% to all Elemental Resistances',
        '-4% to all maximum Elemental Resistances',
        'Elemental Resistances are capped by your highest Maximum Elemental Resistance instead',
        '</Item>',
        '<Item id="2">',
        'Rarity: UNIQUE',
        "Shavronne's Wrappings",
        'Occultist\'s Vestment',
        'Implicits: 1',
        '10% increased Spell Damage',
        '140% increased Energy Shield',
        '+35% to Lightning Resistance',
        'Chaos Damage does not bypass Energy Shield',
        '</Item>',
        '<Item id="3">',
        'Rarity: UNIQUE',
        "Atziri's Reflection",
        'Golden Buckler',
        'Implicits: 1',
        '6% increased Movement Speed',
        '+20% to all Elemental Resistances',
        'Unaffected by Curses',
        '</Item>',
        '<Item id="4">',
        'Rarity: RARE',
        'Cap Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        '+160% to Fire Resistance',
        '+160% to Cold Resistance',
        '+160% to Lightning Resistance',
        '+5% to maximum Fire Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: [
        '<Slot name="Body Armour" itemId="2"/>',
        '<Slot name="Weapon 2" itemId="3"/>',
        '<Slot name="Ring 1" itemId="4"/>',
        '<Slot name="Jewel 6230" itemId="1"/>'
      ].join('\n'),
      socketsXml: '<Socket nodeId="6230" itemId="1"/>'
    })

    const meldingSnap = await runtime.call('loadBuildXml', { xml: meldingXml })
    const dm1 = meldingSnap.metrics.defenseMechanics
    assert.equal(dm1.meldingOfTheFlesh, true, '真实 PoB 应识别梅尔丁之肉')
    assert.equal(dm1.overrideResMax?.fire, undefined, 'Lua 不应将梅尔丁之肉的合成 ResistMax OVERRIDE 泄露给传道袍判定')
    assert.equal(dm1.chaosDoesNotBypassES, true, '真实 PoB 应通过 ChaosNotBypassEnergyShield 识别防穿盾')
    assert.equal(dm1.curseImmune, true, '真实 PoB 应通过 CurseEffectOnSelf<=0 识别阿兹里的反击诅咒免疫')

    const meldingDiag = runDiagnostics(meldingSnap)
    assert.equal(meldingDiag.resistanceProfile.flags.meldingOfTheFlesh, true)
    assert.equal(meldingDiag.resistanceProfile.flags.loreweave, false, '梅尔丁之肉绝不可误报为传道袍')
    assert.equal(meldingDiag.resistanceProfile.flags.replicaLoreweave, false)
    assert.equal(meldingDiag.mechanics.some(m => m.id === 'loreweave'), false)
    assert.equal(meldingDiag.resistanceProfile.flags.chaosDoesNotBypassES, true)
    assert.equal(meldingDiag.resistanceProfile.flags.curseImmune, true)

    // -----------------------------------------------------------------------
    // Case 2: Doryani's Prototype + Tainted Pact
    // Verifies [严重-2] (removing mechanic item fails constraintGuard),
    //          [严重-4] (Lua extracts Tainted Pact & computeSlotGap skips chaos/lightning gaps),
    //          [重要-3] (candidate metrics use compact defenseMechanics without damageShift)
    // -----------------------------------------------------------------------
    const doryaniTaintedXml = buildMinimalPobXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        "Doryani's Prototype",
        "Saint's Hauberk",
        'Implicits: 0',
        '180% increased Armour and Energy Shield',
        'Armour also applies to Lightning Damage taken from Hits',
        'Lightning Resistance does not affect Lightning Damage taken',
        'Nearby Enemies have Lightning Resistance equal to yours',
        '</Item>',
        '<Item id="2">',
        'Rarity: UNIQUE',
        'Tainted Pact',
        'Coral Amulet',
        'Implicits: 1',
        'Regenerate 3 Life per second',
        '+25 to Strength',
        'Taking Chaos Damage over Time heals you instead while Leeching Life',
        '</Item>',
        '<Item id="3">',
        'Rarity: RARE',
        'Res Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        '+160% to Fire Resistance',
        '+160% to Cold Resistance',
        '-80% to Lightning Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: [
        '<Slot name="Body Armour" itemId="1"/>',
        '<Slot name="Amulet" itemId="2"/>',
        '<Slot name="Ring 1" itemId="3"/>'
      ].join('\n')
    })

    const dtSnap = await runtime.call('loadBuildXml', { xml: doryaniTaintedXml })
    const dm2 = dtSnap.metrics.defenseMechanics
    assert.equal(dm2.ignoreLightningRes, true, '真实 PoB 应识别多里亚尼的原型')
    assert.equal(dm2.taintedPact, true, 'Lua 应直接提取污秽契约')
    assert.ok(dm2.exemptResists.includes('lightning'), 'exemptResists 应包含 lightning')
    assert.ok(dm2.exemptResists.includes('chaos'), 'exemptResists 应包含 chaos（污秽契约）')

    const dtDiag = runDiagnostics(dtSnap)
    assert.equal(dtDiag.resistanceProfile.elements.lightning.exempt, true)
    assert.equal(dtDiag.resistanceProfile.elements.chaos.exempt, true)
    assert.equal(dtDiag.findings.some(f => f.title.includes('元素抗性未达上限')), false)
    assert.equal(dtDiag.findings.some(f => f.title.includes('混沌抗性为负')), false)

    // computeSlotStatWeights on Ring 1 must have 0 lightningResGap and 0 chaosResGap
    const weights = await runtime.call('computeSlotStatWeights', { slots: ['Ring 1'], objective: 'balanced' })
    const ring1Weight = (weights.slots || []).find(s => s.slotName === 'Ring 1')
    assert.ok(ring1Weight, '应返回 Ring 1 槽位权重')
    assert.equal(ring1Weight.slotGap.lightningResGap, 0, '多里亚尼生效时 Ring 1 不应要求补闪抗')
    assert.equal(ring1Weight.slotGap.chaosResGap, 0, '污秽契约生效时 Ring 1 不应要求补混抗')

    // evaluateCandidateItems replacing Body Armour (removing Doryani's Prototype!) -> after loses lightning exemption -> RES_UNCAP!
    const rareChestRaw = [
      'Rarity: RARE',
      'Plain Chest',
      "Saint's Hauberk",
      'Implicits: 0',
      '+100 to maximum Life',
      '+30% to Lightning Resistance'
    ].join('\n')
    const chestEval = await runtime.call('evaluateCandidateItems', {
      xml: doryaniTaintedXml,
      slotName: 'Body Armour',
      candidates: [{ id: 'cand-chest', rawText: rareChestRaw }]
    })
    const chestRes = chestEval.results[0]
    assert.equal(chestRes.ok, true)
    assert.equal(chestRes.after.defenseMechanics.damageShift, undefined, '候选试算结果应仅携带轻量 defenseMechanics（不含 damageShift）')
    assert.equal(chestRes.after.defenseMechanics.ignoreLightningRes, undefined, '移除多里亚尼后 after 不再拥有 ignoreLightningRes')
    assert.equal(chestRes.after.defenseMechanics.exemptResists.includes('lightning'), false, '移除多里亚尼后 after 失去 lightning 豁免')

    const chestGuard = evaluateConstraints({
      before: chestRes.before,
      after: chestRes.after,
      delta: chestRes.delta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      options: { resistanceProfile: dtDiag.resistanceProfile }
    })
    assert.equal(chestGuard.passed, false, '移除多里亚尼且闪抗未满时 constraintGuard 必须拦截')
    assert.ok(chestGuard.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('闪抗')))

    // evaluateCandidateItems replacing Amulet (removing Tainted Pact!) -> after loses chaos exemption -> CHAOS_RES_UNCAP!
    const rareAmuletRaw = [
      'Rarity: RARE',
      'Plain Amulet',
      'Coral Amulet',
      'Implicits: 0',
      '+50 to maximum Life',
      '+25 to Strength'
    ].join('\n')
    const amuletEval = await runtime.call('evaluateCandidateItems', {
      xml: doryaniTaintedXml,
      slotName: 'Amulet',
      candidates: [{ id: 'cand-amulet', rawText: rareAmuletRaw }]
    })
    const amuletRes = amuletEval.results[0]
    assert.equal(amuletRes.ok, true)
    assert.equal(amuletRes.after.defenseMechanics.taintedPact, undefined, '移除污秽契约后 after 不再拥有 taintedPact')
    assert.equal(amuletRes.after.defenseMechanics.exemptResists.includes('chaos'), false, '移除污秽契约后 after 失去 chaos 豁免')

    const amuletGuard = evaluateConstraints({
      before: amuletRes.before,
      after: amuletRes.after,
      delta: amuletRes.delta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      options: { resistanceProfile: dtDiag.resistanceProfile }
    })
    assert.equal(amuletGuard.passed, false, '移除污秽契约且负混抗时 constraintGuard 必须拦截')
    assert.ok(amuletGuard.violations.some(v => v.code === 'CHAOS_RES_UNCAP'))

    // evaluateCandidateItems replacing Ring 1 (keeping Doryani + Tainted Pact!) -> exemptions preserved & passes!
    const betterRingRaw = [
      'Rarity: RARE',
      'Better Ring',
      'Two-Stone Ring',
      'Implicits: 0',
      '+165% to Fire Resistance',
      '+165% to Cold Resistance',
      '-90% to Lightning Resistance',
      '+70 to maximum Life'
    ].join('\n')
    const ringEval = await runtime.call('evaluateCandidateItems', {
      xml: doryaniTaintedXml,
      slotName: 'Ring 1',
      candidates: [{ id: 'cand-ring', rawText: betterRingRaw }]
    })
    const ringRes = ringEval.results[0]
    assert.equal(ringRes.ok, true)
    assert.ok(ringRes.after.defenseMechanics.exemptResists.includes('lightning'))
    assert.ok(ringRes.after.defenseMechanics.exemptResists.includes('chaos'))
    const ringGuard = evaluateConstraints({
      before: ringRes.before,
      after: ringRes.after,
      delta: ringRes.delta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      options: { resistanceProfile: dtDiag.resistanceProfile }
    })
    assert.equal(ringGuard.passed, true, '保留多里亚尼与污秽契约时换戒指不应误拦截')

    // -----------------------------------------------------------------------
    // Case 3: Real PoB 100% Cold/Lightning -> Fire damage shift + evaluatePatches removal
    // -----------------------------------------------------------------------
    const shiftXml = buildMinimalPobXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'Dawnbreaker',
        'Colossal Tower Shield',
        'Implicits: 0',
        '20% of Cold Damage taken as Fire Damage',
        '20% of Lightning Damage taken as Fire Damage',
        '</Item>',
        '<Item id="2">',
        'Rarity: UNIQUE',
        'Sublime Vision',
        'Prismatic Jewel',
        'Limited to: 1',
        'Aura Skills other than Purity of Fire are Disabled',
        '30% of Cold and Lightning Damage taken as Fire Damage while affected by Purity of Fire',
        '</Item>',
        '<Item id="3">',
        'Rarity: RARE',
        'Fire Cap Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        '+180% to Fire Resistance',
        '50% of Cold and Lightning Damage taken as Fire Damage',
        '</Item>'
      ].join('\n'),
      slotsXml: [
        '<Slot name="Weapon 2" itemId="1"/>',
        '<Slot name="Ring 1" itemId="3"/>',
        '<Slot name="Jewel 6230" itemId="2"/>'
      ].join('\n'),
      socketsXml: '<Socket nodeId="6230" itemId="2"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Purity of Fire" skillId="FireResistAura"/></Skill>'
    })

    const shiftSnap = await runtime.call('loadBuildXml', { xml: shiftXml })
    const dm3 = shiftSnap.metrics.defenseMechanics
    assert.equal(Math.round(dm3.damageShift.hit.cold.cold), 0, '真实 PoB 承伤矩阵应显示冰霜击中剩余 0%')
    assert.equal(Math.round(dm3.damageShift.hit.lightning.lightning), 0, '真实 PoB 承伤矩阵应显示闪电击中剩余 0%')
    assert.ok(dm3.exemptResists.includes('cold'))
    assert.ok(dm3.exemptResists.includes('lightning'))

    const shiftDiag = runDiagnostics(shiftSnap)
    assert.equal(shiftDiag.resistanceProfile.elements.cold.exempt, true)
    assert.equal(shiftDiag.resistanceProfile.elements.lightning.exempt, true)

    // Removing Dawnbreaker via evaluatePatches drops conversion from 100% -> 80%; must fail constraintGuard with RES_UNCAP!
    const plainShieldRaw = [
      'Rarity: RARE',
      'Plain Shield',
      'Colossal Tower Shield',
      'Implicits: 0',
      '+100 to maximum Life'
    ].join('\n')
    const patchEv = await runtime.call('evaluatePatches', {
      xml: shiftXml,
      patches: [{ type: 'equipItem', slotName: 'Weapon 2', rawText: plainShieldRaw }]
    })
    assert.equal(patchEv.after.defenseMechanics.exemptResists.includes('cold'), false, '卸下破晓者后转伤跌破 100%，after 必须失去冰抗豁免')
    assert.equal(patchEv.after.defenseMechanics.exemptResists.includes('lightning'), false, '卸下破晓者后转伤跌破 100%，after 必须失去闪抗豁免')
    const patchGuard = evaluateConstraints({
      before: patchEv.before,
      after: patchEv.after,
      delta: patchEv.delta,
      isReferenceReplacement: true,
      options: { resistanceProfile: shiftDiag.resistanceProfile }
    })
    assert.equal(patchGuard.passed, false, '卸下转伤盾导致转伤跌破 100% 且负抗暴露时必须拦截')
    assert.ok(patchGuard.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('冰抗')))
    assert.ok(patchGuard.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('闪抗')))
  } finally {
    runtime.dispose()
  }
})
