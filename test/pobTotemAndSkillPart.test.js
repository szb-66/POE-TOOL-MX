import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { evaluateBuildHealthV2 } from '../electron/modules/pobAdvisor/healthModel.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { buildSanitizedOnlineBuildContext } from '../electron/modules/pobAdvisor/sanitizer.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'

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

function buildMinimalXml({
  level = 95,
  className = 'Templar',
  ascendClassName = 'Hierophant',
  classId = 5,
  ascendClassId = 2,
  nodes = '',
  itemsXml = '',
  skillsXml = '',
  configXml = ''
} = {}) {
  return [
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="1" bandit="None" pantheonMajorGod="None" pantheonMinorGod="None"/>`,
    '\t<Tree activeSpec="1">',
    `\t\t<Spec title="Default" treeVersion="3_30" classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}"/>`,
    '\t</Tree>',
    '\t<Items activeItemSet="1">',
    itemsXml,
    '\t\t<ItemSet id="1">',
    '\t\t\t<Slot name="Weapon 1" itemId="1"/>',
    '\t\t\t<Slot name="Weapon 2" itemId="2"/>',
    '\t\t\t<Slot name="Amulet" itemId="3"/>',
    '\t\t</ItemSet>',
    '\t</Items>',
    '\t<Skills activeSkillSet="1">',
    '\t\t<SkillSet id="1">',
    skillsXml,
    '\t\t</SkillSet>',
    '\t</Skills>',
    `\t<Config>${configXml}</Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ============================================================================
// 1. Unit Tests: Constraint Guard, Localizer, Sanitizer, Health Model
// ============================================================================

test('constraintGuard: blocks SKILL_DURATION_DROP when skillDurationProtected is true and allows when false', () => {
  const base = {
    life: 3500,
    energyShield: 800,
    mana: 1600,
    manaUnreserved: 600,
    manaUnreservedKnown: true,
    manaCost: 40,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 50,
    fireResMax: 75,
    coldResMax: 75,
    lightningResMax: 75,
    chaosResMax: 75,
    str: 120,
    dex: 120,
    int: 300,
    reqStr: 100,
    reqDex: 100,
    reqInt: 155,
    skillDurationProtected: true,
    skillDurationMod: 2.31
  }

  // Dropping duration mod while protected -> hard violation SKILL_DURATION_DROP
  const dropped = evaluateConstraints({
    before: base,
    after: { ...base, skillDurationMod: 2.06 }
  })
  assert.equal(dropped.passed, false)
  assert.ok(dropped.violations.some(v => v.code === 'SKILL_DURATION_DROP'))

  // Preserving or increasing duration mod -> passes
  const kept = evaluateConstraints({
    before: base,
    after: { ...base, skillDurationMod: 2.31 }
  })
  assert.equal(kept.passed, true)
  assert.equal(kept.violations.length, 0)

  // Unprotected skill / Part 2 (PoB prices duration directly) -> no SKILL_DURATION_DROP
  const unprotected = evaluateConstraints({
    before: { ...base, skillDurationProtected: false },
    after: { ...base, skillDurationProtected: false, skillDurationMod: 1.8 }
  })
  assert.equal(unprotected.passed, true)
  assert.ok(!unprotected.violations.some(v => v.code === 'SKILL_DURATION_DROP'))
})

test('localizer: translates TotemDPS and common PoB skillPart labels cleanly', () => {
  const localized = pobLocalizer.localizeSnapshot({
    summary: {
      className: 'Templar',
      ascendClassName: 'Hierophant',
      mainSkillName: 'Storm Burst of Repulsion',
      mainSkillPart: 1,
      mainSkillPartName: '1 Orb Tick',
      mainSkillParts: [
        { index: 1, name: '1 Orb Tick' },
        { index: 2, name: 'Max Duration Explode' }
      ]
    },
    metrics: {
      activeDpsField: 'TotemDPS',
      primaryDps: 6086568,
      totemDps: 1521642,
      totemCount: 4
    },
    skills: [],
    slots: [],
    flasks: []
  })
  assert.equal(localized.metrics.activeDpsFieldZh, '图腾总 DPS')
  assert.equal(localized.summary.mainSkillPartNameZh, '单球单跳')
  assert.deepEqual(
    localized.summary.mainSkillParts.map(p => p.nameZh),
    ['单球单跳', '满持续引爆']
  )
})

test('sanitizer: preserves valid positive integer mainSkillPart and omits invalid values', () => {
  const xml = '<PathOfBuilding><Build level="95"/></PathOfBuilding>'
  const withPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainActiveSkill: 1, mainSkillPart: 2 })
  assert.equal(withPart.mainSkillPart, 2)
  const withoutPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainSkillPart: null })
  assert.equal('mainSkillPart' in withoutPart, false)
  const zeroPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainSkillPart: 0 })
  assert.equal('mainSkillPart' in zeroPart, false)
})

test('healthModel: treats Spell Totem linked main skill as intermittent cast duty cycle and reflects multi-totem DPS', () => {
  const makeSnap = (dps, isTotem) => ({
    summary: { level: 100, mainSkillName: 'Storm Burst of Repulsion' },
    metrics: {
      activeDpsField: isTotem ? 'TotemDPS' : 'CombinedDPS',
      primaryDps: dps,
      isTotemSkill: isTotem,
      isSpellSkill: true,
      isAttackSkill: false,
      life: 3300,
      energyShield: 900,
      mana: 1600,
      manaUnreserved: 450,
      manaUnreservedKnown: true,
      manaCost: 40,
      speed: 9.0,
      netManaRegen: 204,
      netLifeRegen: 420,
      netLifeRegenKnown: true,
      netEsRegen: 150,
      netEsRegenKnown: true,
      ehp: 86000,
      physMaxHit: 16000,
      fireMaxHit: 45000,
      coldMaxHit: 45000,
      lightningMaxHit: 45000,
      chaosMaxHit: 25000,
      fireRes: 75,
      coldRes: 75,
      lightningRes: 75,
      chaosRes: 75,
      fireResMax: 75,
      coldResMax: 75,
      lightningResMax: 75,
      chaosResMax: 75
    },
    skills: [],
    slots: [],
    flasks: []
  })

  const singleTotemOld = evaluateBuildHealthV2(makeSnap(1_521_642, false), { scenario: 'pinnacle' })
  const multiTotemNew = evaluateBuildHealthV2(makeSnap(6_086_568, true), { scenario: 'pinnacle' })
  assert.ok(multiTotemNew.pillars.offense.score100 > singleTotemOld.pillars.offense.score100 + 25)
  assert.ok(!multiTotemNew.defects.some(d => d.code === 'MANA_SUSTAIN_TIGHT'), '图腾主技能不应按连续高频自施蓝耗误报缺蓝')
  assert.ok(singleTotemOld.defects.some(d => d.code === 'MANA_SUSTAIN_TIGHT'), '非图腾高频自施仍正常检出持续耗蓝偏紧')
})

// ============================================================================
// 2. Live Headless PoB Integration Tests
// ============================================================================

test('Live PoB: multi-totem auto-scaling, exclusions, FullDPS anti-double-count, +1 totem optimizer scoring, skillPart switching', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB 集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    const basicWand = [
      '<Item id="1">',
      'Rarity: RARE',
      'Test Wand',
      'Profane Wand',
      'Implicits: 1',
      '14% increased Cast Speed',
      '40% increased Spell Damage',
      '</Item>'
    ].join('\n')
    const basicShield = [
      '<Item id="2">',
      'Rarity: RARE',
      'Test Shield',
      'Titanium Spirit Shield',
      'Implicits: 0',
      '+50 to maximum Life',
      '</Item>'
    ].join('\n')
    const basicAmulet = [
      '<Item id="3">',
      'Rarity: RARE',
      'Test Amulet',
      'Amber Amulet',
      'Implicits: 0',
      '+30 to maximum Life',
      '</Item>'
    ].join('\n')
    const plusOneTotemShieldRaw = [
      'Rarity: RARE',
      'Totem Shield',
      'Titanium Spirit Shield',
      'Implicits: 0',
      '+50 to maximum Life',
      '+1 to maximum number of Summoned Totems'
    ].join('\n')

    // Case A: Multi-totem Spell Totem (Storm Burst of Repulsion + Spell Totem + Multiple Totems -> 3 totems)
    const sbTotemXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })

    const sbPart1 = await runtime.call('loadBuildXml', { xml: sbTotemXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(sbPart1.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(sbPart1.summary.mainSkillPart, 1)
    assert.equal(sbPart1.summary.mainSkillPartName, '1 Orb Tick')
    assert.equal(sbPart1.summary.mainSkillParts.length, 2)
    assert.equal(sbPart1.metrics.isTotemSkill, true)
    assert.equal(sbPart1.metrics.totemLimit, 3)
    assert.equal(sbPart1.metrics.totemCount, 3)
    assert.equal(sbPart1.metrics.activeDpsField, 'TotemDPS')
    assert.equal(sbPart1.metrics.skillDurationProtected, true)
    assert.ok(
      Math.abs(sbPart1.metrics.primaryDps - sbPart1.metrics.totemDps * 3) <= sbPart1.metrics.totemDps * 0.01,
      `Expected primaryDps (~3x single), got primary=${sbPart1.metrics.primaryDps} single=${sbPart1.metrics.totemDps}`
    )

    // Case B: Switching skillPart to 2 (Max Duration Explode) updates DPS & disables hidden-duration flag
    const sbPart2 = await runtime.call('loadBuildXml', {
      xml: sbTotemXml,
      mainSocketGroup: 1,
      mainActiveSkill: 1,
      mainSkillPart: 2
    })
    assert.equal(sbPart2.summary.mainSkillPart, 2)
    assert.equal(sbPart2.summary.mainSkillPartName, 'Max Duration Explode')
    assert.equal(sbPart2.metrics.activeDpsField, 'TotemDPS')
    assert.equal(sbPart2.metrics.totemCount, 3)
    assert.equal(sbPart2.metrics.skillDurationProtected, false)
    assert.ok(sbPart2.metrics.primaryDps > sbPart1.metrics.primaryDps * 1.5, 'Part 2 explosion DPS should exceed Part 1 tick DPS')

    // Case C: +1 maximum number of Summoned Totems shield in evaluateCandidateItems yields +33.3% DPS (3 -> 4 totems)
    const shieldEval = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Weapon 2',
      candidates: [{ id: 'plus1-totem-shield', slotName: 'Weapon 2', rawText: plusOneTotemShieldRaw }]
    })
    const shieldRes = shieldEval.results[0]
    assert.equal(shieldRes.ok, true)
    assert.equal(shieldRes.before.totemLimit, 3)
    assert.equal(shieldRes.after.totemLimit, 4)
    assert.equal(shieldRes.after.totemCount, 4)
    assert.ok(
      Math.abs(shieldRes.delta.dpsPct - 33.33) < 1.0,
      `Expected +1 totem (3->4) to give ~+33.3% DPS, got ${shieldRes.delta.dpsPct}%`
    )

    // Case D: FullDPS mode with includeInFullDPS="true" and count="3" MUST NOT double-multiply by totemLimit
    const sbFullDpsXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" includeInFullDPS="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" count="3" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const sbFullSnap = await runtime.call('loadBuildXml', { xml: sbFullDpsXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(sbFullSnap.metrics.activeDpsField, 'FullDPS')
    assert.equal(sbFullSnap.metrics.totemCount, 1, 'FullDPS 模式不得二次乘以图腾上限')
    assert.ok(
      Math.abs(sbFullSnap.metrics.primaryDps - sbPart1.metrics.primaryDps) <= sbPart1.metrics.primaryDps * 0.02,
      `FullDPS(count=3)=${sbFullSnap.metrics.primaryDps} should match auto-scaled 3-totem=${sbPart1.metrics.primaryDps}`
    )

    // Case E: Non-stacking totem exclusion (Searing Bond & Decoy Totem)
    const searingXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Searing Bond"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const searingSnap = await runtime.call('loadBuildXml', { xml: searingXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(searingSnap.metrics.isTotemSkill, true)
    assert.ok(searingSnap.metrics.totemLimit >= 3)
    assert.equal(searingSnap.metrics.activeDpsField, 'CombinedDPS', '灼热连接不可叠加，不应乘以图腾上限')
    assert.equal(searingSnap.metrics.totemCount, 1)
    assert.ok(Math.abs(searingSnap.metrics.primaryDps - searingSnap.metrics.combinedDps) < 1)

    const decoyXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Decoy Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const decoySnap = await runtime.call('loadBuildXml', { xml: decoyXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(decoySnap.metrics.activeDpsField, 'CombinedDPS')
    assert.equal(decoySnap.metrics.totemCount, 1)

    // Case F: Ballista Totem (Artillery Ballista, base ActiveBallistaLimit = 3)
    const bowItem = [
      '<Item id="1">',
      'Rarity: RARE',
      'Test Bow',
      'Thicket Bow',
      'Implicits: 0',
      'Adds 40 to 80 Physical Damage',
      '</Item>'
    ].join('\n')
    const ballistaXml = buildMinimalXml({
      className: 'Ranger',
      ascendClassName: 'Deadeye',
      classId: 2,
      ascendClassId: 2,
      itemsXml: [bowItem, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Artillery Ballista"/>',
        '</Skill>'
      ].join('\n')
    })
    const ballistaSnap = await runtime.call('loadBuildXml', { xml: ballistaXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(ballistaSnap.metrics.isTotemSkill, true)
    assert.ok(ballistaSnap.metrics.totemLimit >= 3, `Expected Artillery Ballista totemLimit >= 3, got ${ballistaSnap.metrics.totemLimit}`)
    assert.equal(ballistaSnap.metrics.totemCount, ballistaSnap.metrics.totemLimit)
    assert.equal(ballistaSnap.metrics.activeDpsField, 'TotemDPS')
    // Artillery Ballista deals fire hit + non-stacking ignite: Hit TotalDPS stacks by totemCount while Ignite stays 1x
    const expectedBallistaDps = ballistaSnap.metrics.totalDps * ballistaSnap.metrics.totemCount + ballistaSnap.metrics.totalDotDps
    assert.ok(
      Math.abs(ballistaSnap.metrics.primaryDps - expectedBallistaDps) <= expectedBallistaDps * 0.02,
      `Expected Artillery Ballista primaryDps (~${expectedBallistaDps}), got ${ballistaSnap.metrics.primaryDps}`
    )
    assert.equal(ballistaSnap.summary.mainSkillParts.length, 0, '非多形态技能不应导出多余形态列表')

    // Case G: Explosive Arrow Ballista (Part 2 Max Sustainable Fuses) already factors activeTotems in PoB -> MUST NOT double multiply!
    const eaBallistaXml = buildMinimalXml({
      className: 'Ranger',
      ascendClassName: 'Deadeye',
      classId: 2,
      ascendClassId: 2,
      itemsXml: [bowItem, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" skillPart="2" skillPartCalcs="2" nameSpec="Explosive Arrow"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Ballista Totem"/>',
        '</Skill>'
      ].join('\n')
    })
    const eaSnap = await runtime.call('loadBuildXml', { xml: eaBallistaXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(eaSnap.metrics.isTotemSkill, true)
    assert.equal(eaSnap.metrics.totemLimit, 3)
    assert.equal(eaSnap.metrics.activeDpsField, 'CombinedDPS', 'Explosive Arrow Part 2 已在 PoB 内计入图腾数，严禁二次相乘')
    assert.equal(eaSnap.metrics.totemCount, 1)
    assert.equal(eaSnap.summary.mainSkillParts.length, 3)

    // Case H: Non-totem, non-multi-part self-cast skill (Arc) -> zero regression
    const arcXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Arc"/>',
        '</Skill>'
      ].join('\n')
    })
    const arcSnap = await runtime.call('loadBuildXml', { xml: arcXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(arcSnap.metrics.isTotemSkill, false)
    assert.equal(arcSnap.metrics.activeDpsField, 'CombinedDPS')
    assert.equal(arcSnap.metrics.totemCount, 1)
    assert.equal(arcSnap.metrics.skillDurationProtected, false)
    assert.equal(arcSnap.summary.mainSkillParts.length, 0)
  } finally {
    runtime.dispose()
  }
})

test('Live PoB E2E: 1111.txt 4-totem Storm Burst of Repulsion Part 1 & Part 2 + duration passive protection', async (t) => {
  const pobDir = findInstalledPobDir()
  const samplePath = 'C:\\Users\\A\\Downloads\\1111.txt'
  if (!pobDir || !fs.existsSync(samplePath)) {
    t.skip('缺少本地 PoB 或 1111.txt 样本文件，跳过端到端实测')
    return
  }

  const code = fs.readFileSync(samplePath, 'utf8').trim()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-totem-e2e-'))
  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  const service = new PobAdvisorService({
    runtime,
    pobLauncher: { getState: async () => ({ state: { directory: path.dirname(pobDir) } }) },
    userData: tmpDir
  })

  try {
    // 1. Default load (Part 1: 1 Orb Tick)
    const rep1 = await service.analyze({ source: 'code', code })
    assert.equal(rep1.snapshot.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(rep1.snapshot.summary.mainSkillPart, 1)
    assert.equal(rep1.snapshot.summary.mainSkillParts.length, 2)
    assert.equal(rep1.snapshot.metrics.activeDpsField, 'TotemDPS')
    assert.equal(rep1.snapshot.metrics.totemLimit, 4)
    assert.equal(rep1.snapshot.metrics.totemCount, 4)
    assert.equal(rep1.snapshot.metrics.skillDurationProtected, true)
    assert.ok(rep1.snapshot.metrics.totemDps > 1_450_000 && rep1.snapshot.metrics.totemDps < 1_600_000)
    assert.ok(rep1.snapshot.metrics.primaryDps > 5_900_000 && rep1.snapshot.metrics.primaryDps < 6_300_000)

    // Verify NO duration passives (Exceptional Performance / Duration Mastery / Potency of Will / Enduring Bond) are recommended for removal
    const protectedIds = new Set([53042, 29993, 1006, 7688])
    const weakIds1 = (rep1.localOptimizations?.passives?.weakNodes || []).map(w => Number(w.nodeId))
    for (const pid of protectedIds) {
      assert.ok(!weakIds1.includes(pid), `Part 1 weakNodes 不得包含核心持续时间节点 ${pid}`)
    }
    for (const item of rep1.localOptimizations?.passives?.items || []) {
      const removed = item?.patch?.removeNodeIds || []
      for (const rid of removed) {
        assert.ok(!protectedIds.has(Number(rid)), `Part 1 天赋推荐不得退掉核心持续时间节点 ${rid} (${item.title})`)
      }
      if (item?.patch?.type === 'setMastery') {
        assert.notEqual(Number(item.patch.nodeId), 29993, 'Part 1 不得把持续时间专精切换为非持续时间效果')
      }
    }

    // 2. Switch to Part 2 (Max Duration Explode)
    const rep2 = await service.recalculate({ mainSkillPart: 2 })
    assert.equal(rep2.snapshot.summary.mainSkillPart, 2)
    assert.equal(rep2.snapshot.summary.mainSkillPartName, 'Max Duration Explode')
    assert.equal(rep2.snapshot.metrics.activeDpsField, 'TotemDPS')
    assert.equal(rep2.snapshot.metrics.totemCount, 4)
    assert.equal(rep2.snapshot.metrics.skillDurationProtected, false)
    assert.ok(rep2.snapshot.metrics.totemDps > 12_000_000 && rep2.snapshot.metrics.totemDps < 13_200_000)
    assert.ok(rep2.snapshot.metrics.primaryDps > 48_000_000 && rep2.snapshot.metrics.primaryDps < 52_000_000)

    for (const item of rep2.localOptimizations?.passives?.items || []) {
      const removed = item?.patch?.removeNodeIds || []
      for (const rid of removed) {
        assert.ok(!protectedIds.has(Number(rid)), `Part 2 天赋推荐不得退掉核心持续时间节点 ${rid} (${item.title})`)
      }
    }
  } finally {
    runtime.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
