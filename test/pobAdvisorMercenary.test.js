import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildAuraCombatSummary,
  buildMercenaryCompanionXml,
  createEmptyMercenaryConfig,
  detectMercenaryBuildProfile,
  extractEmbeddedMercenaryFromXml,
  getMercenaryPresetById,
  parseMercenaryPobXml,
  parseMercenaryWarrantText,
  resolveMercenarySupportEffects,
  sanitizeMercenaryConfig,
  toLuaMercenaryConfig
} from '../shared/pobAdvisor.js'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { INTERNATIONAL_THUNDERQUIVER_WARRANT, MERCENARY_WARRANT_FIXTURES } from './fixtures/mercenaryWarrants.js'

test('parseMercenaryWarrantText parses CN/TW/EN warrants and PoB Notes Merc Skills', () => {
  const thunder = parseMercenaryWarrantText(INTERNATIONAL_THUNDERQUIVER_WARRANT)
  assert.ok(thunder)
  assert.equal(thunder.enabled, true)
  assert.equal(thunder.archetypeId, 'thunderquiver')
  assert.equal(thunder.level, 83)
  assert.equal(thunder.primarySkill, 'Storm Rain')
  assert.ok(thunder.auras.includes('Wrath'))
  assert.ok(thunder.curses.includes("Assassin's Mark"))
  assert.ok(thunder.supportGems.includes('Elemental Damage with Attacks'))
  assert.ok(thunder.supportGems.includes('Greater Multiple Projectiles'))

  const manyshot = parseMercenaryWarrantText(MERCENARY_WARRANT_FIXTURES[0].text)
  assert.ok(manyshot)
  assert.equal(manyshot.archetypeId, 'manyshot')
  assert.equal(manyshot.primarySkill, 'Ice Shot')
  assert.ok(manyshot.auras.includes('Grace'))

  const mistress = parseMercenaryWarrantText(MERCENARY_WARRANT_FIXTURES[1].text)
  assert.ok(mistress)
  assert.equal(mistress.archetypeId, 'cruel_mistress')
  assert.equal(mistress.primarySkill, 'Forbidden Rite')
  assert.ok(mistress.curses.includes('Despair'))

  const notesText = `Merc Skills

Ensnaring Arrow
IIFaster AttacksIIIGreater Multiple ProjectilesIIMore Duration

Poacher's Mark

Tornado Shot
IIIMirage ArcherIIChainIIFaster ProjectilesIIIGreater Multiple ProjectilesIIIGilded Secondary`
  const sniper = parseMercenaryWarrantText(notesText)
  assert.ok(sniper)
  assert.equal(sniper.archetypeId, 'sniper')
  assert.equal(sniper.primarySkill, 'Tornado Shot')
  assert.ok(sniper.curses.includes("Poacher's Mark"))
  assert.ok(sniper.supportGems.includes('Mirage Archer'))
  assert.ok(sniper.supportGems.includes('Greater Multiple Projectiles'))
})

test('extractEmbeddedMercenaryFromXml detects Mercenary Gear ItemSet, Notes skills, and companion PoB link', () => {
  const xmlWithGearAndNotes = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="98" className="Scion" ascendClassName="Luminary" mainSocketGroup="1"/>
  <Items activeItemSet="1">
    <Item id="10">Rarity: UNIQUE
Voltaxic Rift
Spine Bow
Item Level: 85</Item>
    <Item id="11">Rarity: UNIQUE
Perquil&apos;s Toe
Gold Amulet
Item Level: 84</Item>
    <ItemSet id="1" title="Default"/>
    <ItemSet id="2" title="Mercenary Gear">
      <Slot name="Weapon 1" itemId="10"/>
      <Slot name="Amulet" itemId="11"/>
    </ItemSet>
  </Items>
  <Notes>
Merc Skills

Tornado Shot
IIIMirage ArcherIIChainIIIGreater Multiple Projectiles
  </Notes>
</PathOfBuilding>`

  const extracted = extractEmbeddedMercenaryFromXml(xmlWithGearAndNotes)
  assert.ok(extracted)
  assert.equal(extracted.hasEmbeddedGear, true)
  assert.equal(extracted.hasNotesSkills, true)
  assert.equal(extracted.config.enabled, true)
  assert.equal(extracted.config.archetypeId, 'sniper')
  assert.equal(extracted.config.primarySkill, 'Tornado Shot')
  assert.equal(extracted.config.uniqueItemCount, 2)
  assert.ok(extracted.config.gearIds.includes('voltaxic_rift'))
  assert.ok(extracted.config.gearIds.includes('perquils_toe'))

  const companionXml = buildMercenaryCompanionXml(extracted.config)
  assert.match(companionXml, /<PathOfBuilding>/)
  assert.match(companionXml, /Tornado Shot/)
  assert.match(companionXml, /Voltaxic Rift/)

  const xmlWithNoteLink = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Scion" ascendClassName="Luminary"/>
  <Notes>merc build:

https://pobb.in/f3eQEdxLd1uN</Notes>
</PathOfBuilding>`
  const linkExtracted = extractEmbeddedMercenaryFromXml(xmlWithNoteLink)
  assert.ok(linkExtracted)
  assert.equal(linkExtracted.mercBuildUrl, 'https://pobb.in/f3eQEdxLd1uN')
})

test('resolveMercenarySupportEffects and toLuaMercenaryConfig build clean support & carry payloads', () => {
  const supPreset = getMercenaryPresetById('support_ele_wrath')
  const supCfg = sanitizeMercenaryConfig({ ...supPreset, enabled: true })
  const effects = resolveMercenarySupportEffects(supCfg)
  assert.equal(effects.enabled, true)
  assert.ok(effects.auraSkills.includes('Wrath'))
  assert.ok(effects.curseSkills.includes('Elemental Weakness'))
  assert.ok(effects.allyModLines.some(l => /Critical Strike Multiplier/i.test(l)))
  assert.equal(effects.configInputs.buffFortification, true)

  const luaCarry = toLuaMercenaryConfig({ ...getMercenaryPresetById('carry_kineticist_flamelink'), enabled: true })
  assert.equal(luaCarry.enabled, true)
  assert.equal(luaCarry.role, 'carry')
  assert.match(luaCarry.companionXml, /Kinetic Blast of Clustering/)

  const parsedPob = parseMercenaryPobXml(luaCarry.companionXml, { sourceLabel: 'Test Merc PoB' })
  assert.ok(parsedPob)
  assert.equal(parsedPob.source, 'pob')
  assert.equal(parsedPob.primarySkill, 'Kinetic Blast of Clustering')
})

test('diagnostics prevents false positives on Luminary Mercenary Carry builds and reports mercenary-specific advice', () => {
  const baseLuminarySnapshot = {
    summary: {
      level: 97,
      className: 'Scion',
      ascendClassName: 'Luminary',
      mainSkillName: 'Call the Pyre',
      mainSocketGroup: 1
    },
    metrics: {
      primaryDps: 149,
      playerRawDps: 149,
      combinedDps: 149,
      ehp: 180000,
      life: 19341,
      fireRes: 76,
      fireResMax: 75,
      fireResOverCap: 30,
      coldRes: 75,
      coldResMax: 75,
      coldResOverCap: 30,
      lightningRes: 75,
      lightningResMax: 75,
      lightningResOverCap: 30,
      chaosRes: 75,
      chaosResMax: 75,
      hitChance: 87,
      str: 300,
      reqStr: 150,
      dex: 150,
      reqDex: 100,
      int: 160,
      reqInt: 120,
      lightRadiusInc: 5
    },
    allocatedPassives: [
      { name: 'Noble Blood', stats: ['You can hire a Mercenary permanently'] },
      { name: 'Oath of Fealty', stats: ['Link Skills have infinite Attachment Duration'] },
      { name: 'Golden Glory', stats: ['Increases and Reductions to Light Radius also apply to Effect of your Link Skill Buffs on your Mercenary at 50% of their value'] }
    ],
    skills: [
      {
        index: 1,
        enabled: true,
        isMain: true,
        gems: [{ name: 'Shield Charge', level: 1, quality: 0, enabled: true }]
      }
    ],
    slots: [],
    flasks: [],
    jewels: []
  }

  // Case 1: Luminary without mercenary configured yet
  const diagUnconfigured = runDiagnostics(baseLuminarySnapshot, { mercenaryConfig: createEmptyMercenaryConfig() })
  assert.equal(
    diagUnconfigured.findings.some(f => /攻击命中率未满/.test(f.title)),
    false,
    'Should not emit player attack hit-chance redline on Luminary Mercenary Carry build'
  )
  assert.equal(
    diagUnconfigured.findings.some(f => /主技能组有.*未达/.test(f.title)),
    false,
    'Should not emit utility main-group gem level warning on Luminary Mercenary Carry build'
  )
  assert.ok(
    diagUnconfigured.findings.some(f => f.actionType === 'mercenaryConfig' && /尚未添加佣兵配置/.test(f.title)),
    'Should guide user to configure mercenary'
  )
  assert.ok(diagUnconfigured.mechanics.some(m => m.id === 'mercenary_carry'))

  // Case 2: Luminary with carry mercenary configured, Flame Link missing, mercenary hit chance 91%
  const carryCfg = sanitizeMercenaryConfig({
    ...getMercenaryPresetById('carry_kineticist_flamelink'),
    enabled: true
  })
  const diagConfigured = runDiagnostics(
    {
      ...baseLuminarySnapshot,
      metrics: {
        ...baseLuminarySnapshot.metrics,
        activeDpsField: 'MercenaryDPS',
        primaryDps: 8_500_000,
        mercenaryDps: 8_500_000,
        mercenaryHitChance: 91.2,
        mercenarySkillName: 'Kinetic Blast of Clustering'
      }
    },
    { mercenaryConfig: carryCfg }
  )
  assert.ok(
    diagConfigured.findings.some(f => /佣兵攻击命中率偏低/.test(f.title)),
    'Should warn when mercenary own hit chance is low'
  )
  assert.ok(
    diagConfigured.findings.some(f => /未启用进攻连接技能/.test(f.title)),
    'Should warn when Oath of Fealty / Golden Glory allocated without Link skill'
  )

  // Case 3: High-FullDPS Luminary player carry (e.g. Vaal Absolution 3M FullDPS) with Support Mercenary
  const supCfg = sanitizeMercenaryConfig({ ...getMercenaryPresetById('support_ele_wrath'), enabled: true })
  const diagSupportMerc = runDiagnostics(
    {
      ...baseLuminarySnapshot,
      metrics: {
        ...baseLuminarySnapshot.metrics,
        activeDpsField: 'FullDPS',
        primaryDps: 3_220_000,
        fullDps: 3_220_000,
        hitChance: 100
      },
      skills: [
        { index: 1, enabled: true, isMain: true, gems: [{ name: 'Intuitive Link', level: 20, quality: 20, enabled: true }] }
      ]
    },
    { mercenaryConfig: supCfg }
  )
  assert.equal(diagSupportMerc.mechanics.some(m => m.id === 'mercenary_carry'), false)
  assert.ok(diagSupportMerc.mechanics.some(m => m.id === 'mercenary_support'))
})

test('constraintGuard guards mercenaryHitChance instead of player utility hitChance in MercenaryDPS mode', () => {
  const before = {
    activeDpsField: 'MercenaryDPS',
    primaryDps: 10_000_000,
    ehp: 150_000,
    hitChance: 100,
    mercenaryHitChance: 100,
    fireRes: 75, fireResMax: 75,
    coldRes: 75, coldResMax: 75,
    lightningRes: 75, lightningResMax: 75,
    chaosRes: 75, chaosResMax: 75,
    str: 200, reqStr: 150, dex: 150, reqDex: 100, int: 150, reqInt: 100,
    manaUnreserved: 200, manaCost: 20
  }

  // Player utility hitChance drops to 82%, mercenaryHitChance stays 100% -> MUST PASS
  const passCheck = evaluateConstraints({
    before,
    after: { ...before, primaryDps: 11_000_000, hitChance: 82, mercenaryHitChance: 100 },
    delta: { dpsPct: 10, ehpPct: 0 }
  })
  assert.equal(passCheck.passed, true)

  // Mercenary hitChance drops to 94% -> MUST INTERCEPT HIT_UNCAP
  const failCheck = evaluateConstraints({
    before,
    after: { ...before, primaryDps: 10_500_000, mercenaryHitChance: 94 },
    delta: { dpsPct: 5, ehpPct: 0 }
  })
  assert.equal(failCheck.passed, false)
  assert.ok(failCheck.violations.some(v => v.code === 'HIT_UNCAP' && /佣兵命中率/.test(v.message)))
})

test('buildAuraCombatSummary surfaces mercenary badge and needsMercenaryAttention', () => {
  const baseReport = {
    toggleableSkills: [],
    assumptions: [],
    minionConfig: { spectres: [], animateGuardian: { enabled: false, items: {} } },
    mercenaryConfig: createEmptyMercenaryConfig(),
    snapshot: {
      summary: { ascendClassName: 'Luminary' },
      metrics: { playerRawDps: 0, combinedDps: 0 },
      skills: [],
      allocatedPassives: [{ name: 'Noble Blood', stats: ['You can hire a Mercenary permanently'] }]
    }
  }
  const s1 = buildAuraCombatSummary(baseReport)
  assert.equal(s1.needsMercenaryAttention, true)
  assert.equal(s1.mercEnabled, false)

  const s2 = buildAuraCombatSummary({
    ...baseReport,
    mercenaryConfig: sanitizeMercenaryConfig({ ...getMercenaryPresetById('carry_kineticist_flamelink'), enabled: true })
  })
  assert.equal(s2.needsMercenaryAttention, false)
  assert.equal(s2.mercEnabled, true)
  assert.match(s2.mercPillLabel, /佣兵主 C/)
})

test('PobAdvisorService persists mercenaryConfig and forwards it across analyze, recalculate, and simulateBundle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-merc-svc-'))
  const calls = []
  const fakeRuntime = {
    syncedRulePatchFingerprint: 'builtin:empty',
    inspectEnvironment: async () => ({ pobInstalled: true, pobDir: tmpDir, pythonReady: true, ready: true }),
    call: async (method, params) => {
      calls.push({ method, params })
      if (method === 'loadBuildXml') {
        const isMerc = params?.mercenaryConfig?.enabled && params?.mercenaryConfig?.role === 'carry'
        return {
          summary: {
            level: 95,
            className: 'Scion',
            ascendClassName: 'Luminary',
            mainSocketGroup: 1,
            mainActiveSkill: 1,
            mainSkillName: 'Flame Link',
            remainingLevelUpPoints: 5
          },
          metrics: {
            activeDpsField: isMerc ? 'MercenaryDPS' : 'CombinedDPS',
            primaryDps: isMerc ? 12_000_000 : 0,
            playerRawDps: 0,
            mercenaryDps: isMerc ? 12_000_000 : 0,
            mercenaryHitChance: isMerc ? 100 : null,
            mercenarySkillName: isMerc ? 'Tornado Shot' : null,
            ehp: 200_000,
            life: 25_000,
            fireRes: 75, fireResMax: 75, fireResOverCap: 30,
            coldRes: 75, coldResMax: 75, coldResOverCap: 30,
            lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
            chaosRes: 75, chaosResMax: 75,
            str: 200, reqStr: 150, dex: 150, reqDex: 100, int: 150, reqInt: 100,
            manaUnreserved: 100
          },
          skills: [],
          slots: [],
          flasks: [],
          jewels: [],
          allocatedPassives: [{ name: 'Noble Blood', stats: ['You can hire a Mercenary permanently'] }]
        }
      }
      if (method === 'optimizeGems') return { upgrades: [], replacements: [] }
      if (method === 'optimizeAnoints') return { candidates: [] }
      if (method === 'analyzePassiveNodes') return { masterySwaps: [], swaps: [], bestNextNodes: [] }
      if (method === 'computeSlotWeights') return { slots: [], jewelSlots: [] }
      if (method === 'evaluatePatches') {
        return {
          before: { primaryDps: 12_000_000, ehp: 200_000 },
          after: { primaryDps: 13_200_000, ehp: 210_000 },
          delta: { dpsPct: 10, ehpPct: 5 }
        }
      }
      return {}
    },
    dispose: () => {}
  }

  const svc = new PobAdvisorService({
    pobExport: {},
    pobLauncher: { snapshot: () => ({ directory: tmpDir }) },
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: tmpDir,
    runtime: fakeRuntime
  })

  try {
    const embeddedXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Scion" ascendClassName="Luminary"/>
  <Items activeItemSet="1">
    <Item id="2">Rarity: UNIQUE
Voltaxic Rift
Spine Bow</Item>
    <ItemSet id="1" title="Default"/>
    <ItemSet id="2" title="Mercenary Gear"><Slot name="Weapon 1" itemId="2"/></ItemSet>
  </Items>
  <Notes>Merc Skills
Tornado Shot
IIIMirage Archer</Notes>
</PathOfBuilding>`

    const report = await svc.analyze({ source: 'code', code: embeddedXml, character: 'TestLuminary' })
    assert.equal(report.mercenaryConfig.enabled, true)
    assert.equal(report.mercenaryConfig.primarySkill, 'Tornado Shot')
    assert.equal(report.snapshot.metrics.activeDpsField, 'MercenaryDPS')
    assert.equal(report.snapshot.metrics.primaryDps, 12_000_000)

    const parsedWarrant = await svc.parseMercenaryInput({ text: INTERNATIONAL_THUNDERQUIVER_WARRANT })
    assert.equal(parsedWarrant.kind, 'warrant')
    assert.equal(parsedWarrant.mercenaryConfig.primarySkill, 'Storm Rain')

    const updated = await svc.recalculate({ mercenaryConfig: parsedWarrant.mercenaryConfig })
    assert.equal(updated.mercenaryConfig.primarySkill, 'Storm Rain')

    await svc.simulateBundle({ patches: [{ type: 'upgradeGem', groupIndex: 1, gemIndex: 1, level: 21, quality: 20 }], includeCode: false })
    const evalCall = calls.find(c => c.method === 'evaluatePatches')
    assert.ok(evalCall?.params?.mercenaryConfig?.enabled)
    assert.equal(evalCall.params.mercenaryConfig.primarySkill, 'Storm Rain')

    // Remove mercenary
    const removed = await svc.recalculate({ mercenaryConfig: createEmptyMercenaryConfig() })
    assert.equal(removed.mercenaryConfig.enabled, false)
  } finally {
    svc.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
