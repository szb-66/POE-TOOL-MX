import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildTopPriorityActions,
  partitionDiagnosticsByGroup
} from '../shared/pobAdvisor.js'
import { buildAiSystemPrompt, buildFactContextSummary } from '../electron/modules/pobAdvisor/aiExplainer.js'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { analyzeResistanceProfile } from '../electron/modules/pobAdvisor/resistanceMechanics.js'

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
  assert.equal(diag.criticalCount, 0)
  assert.equal(diag.warningCount, 0)
  assert.equal(diag.healthScore, 100)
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
  assert.equal(diag.criticalCount, 0)
  assert.equal(diag.warningCount, 0)
  assert.equal(diag.healthScore, 100)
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
      { id: 'gem-1', category: 'gem', title: '元素集中（强辅）升至 5/20', score: 8, passed: true, delta: { dpsPct: 5.8, ehpPct: 0 }, patch: { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, level: 5, quality: 20 } },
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
