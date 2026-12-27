import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  annotateAsymptoticEhpDelta,
  computeEffectiveEhpPct,
  evaluateConstraints,
  scoreDelta
} from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { inferSmartConfig } from '../electron/modules/pobAdvisor/smartConfig.js'
import { resolvePythonRuntimeAsync } from '../electron/modules/python/detector.js'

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

const CONNECTED_WITCH_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12128,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,19732,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63425,63447,63976,64210,64583,65568,65570,65578,65888,65890,65898'

function buildTestXml({
  className = 'Witch',
  ascendClassName = 'Elementalist',
  classId = 3,
  ascendClassId = 2,
  level = 95,
  nodes = CONNECTED_WITCH_NODES,
  itemsXml = '',
  slotsXml = '',
  socketsXml = '',
  skillsXml = '',
  configXml = '',
  mainSocketGroup = 1
} = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="${mainSocketGroup}"/>`,
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets>${socketsXml}</Sockets></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config>${configXml}</Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ===========================================================================
// P0-1: Four-resistance max caps in diagnostics & constraintGuard
// ===========================================================================
test('P0-1: diagnostics & constraintGuard enforce true max resist caps (90% Melding, 78/90 deficit, Loreweave, Transcendence, high Chaos cap)', () => {
  // 1. 90% capped Melding of the Flesh: zero false "共享最大抗性偏低（75%）" warning
  const melding90 = runDiagnostics({
    metrics: {
      fireRes: 90, fireResMax: 90, fireResOverCap: 35,
      coldRes: 90, coldResMax: 90, coldResOverCap: 40,
      lightningRes: 90, lightningResMax: 90, lightningResOverCap: 30,
      chaosRes: 100, chaosResMax: 100, chaosInoculation: true, life: 1, energyShield: 8500
    },
    jewels: [{ name: 'Melding of the Flesh', mods: ['Elemental Resistances are capped by your highest Maximum Elemental Resistance instead'] }],
    slots: [], flasks: [], skills: []
  })
  assert.equal(melding90.findings.some(f => f.title.includes('共享最大抗性偏低')), false)
  assert.equal(melding90.findings.some(f => f.title.includes('元素抗性未达上限')), false)

  // 2. 78/90 uncapped high max-res: MUST flag critical uncapped deficit (12%)
  const uncapped90 = runDiagnostics({
    metrics: {
      fireRes: 78, fireResMax: 90, fireResOverCap: 0,
      coldRes: 90, coldResMax: 90, coldResOverCap: 25,
      lightningRes: 90, lightningResMax: 90, lightningResOverCap: 25,
      chaosRes: 75, chaosResMax: 75
    },
    slots: [], flasks: [], skills: []
  })
  const eleCrit = uncapped90.findings.find(f => f.severity === 'critical' && f.title.includes('元素抗性未达上限'))
  assert.ok(eleCrit, '78/90 必须报元素抗性未达上限红线')
  assert.match(eleCrit.detail, /78%\s*\/\s*90%/)

  // 3. Transcendence 60/60 capped: MUST NOT falsely flag below 75%
  const trans60 = runDiagnostics({
    metrics: {
      fireRes: 60, fireResMax: 60, fireResOverCap: 25,
      coldRes: 60, coldResMax: 60, coldResOverCap: 25,
      lightningRes: 60, lightningResMax: 60, lightningResOverCap: 25,
      chaosRes: 75, chaosResMax: 75,
      allocatedKeystones: ['Transcendence']
    },
    slots: [], flasks: [], skills: []
  })
  assert.equal(trans60.findings.some(f => f.title.includes('元素抗性未达上限')), false)

  // 4. constraintGuard blocks dropping 90/90 -> 78/90 and 85/85 chaos -> 78/85 chaos
  const guardEle = evaluateConstraints({
    before: { fireRes: 90, fireResMax: 90, coldRes: 90, coldResMax: 90, lightningRes: 90, lightningResMax: 90, chaosRes: 85, chaosResMax: 85 },
    after: { fireRes: 78, fireResMax: 90, coldRes: 90, coldResMax: 90, lightningRes: 90, lightningResMax: 90, chaosRes: 78, chaosResMax: 85 },
    delta: { dpsPct: 12, ehpPct: 0 }
  })
  assert.equal(guardEle.passed, false)
  assert.ok(guardEle.violations.some(v => v.code === 'RES_UNCAP' && v.message.includes('火抗')))
  assert.ok(guardEle.violations.some(v => v.code === 'CHAOS_RES_UNCAP' && v.message.includes('85%')))
})

// ===========================================================================
// P0-4: smartConfig does NOT mistake gear resistances for Chill/Shock/Wither
// ===========================================================================
test('P0-4: smartConfig strips defensive/resistance mods and only enables Chill/Shock/Wither from genuine sources', () => {
  // Pure Fire RF / Physical CF build with Cold/Lightning/Chaos resistance & taken-as mods on gear
  const fireBuildSnap = {
    summary: { mainSkillName: 'Righteous Fire', ascendClassName: 'Chieftain' },
    metrics: { primaryDps: 1_800_000, mainCanChill: false, mainCanShock: false, coldHitAverage: 0, lightningHitAverage: 0 },
    slots: [
      {
        slotName: 'Ring 1',
        name: 'Ruby Ring',
        mods: [
          '+42% to Cold Resistance',
          '+38% to Lightning Resistance',
          '+31% to Chaos Resistance',
          '15% of Physical Damage from Hits taken as Cold Damage',
          '10% of Physical Damage taken as Chaos Damage',
          'Chance to Avoid being Chilled',
          'Cannot be Shocked'
        ]
      }
    ],
    flasks: [
      { baseName: 'Ruby Flask', active: false, mods: ['50% reduced Effect of Chill on you during Effect'] },
      { baseName: 'The Writhing Jar', name: 'Withering Jar', active: false, mods: [] }
    ],
    skills: [
      {
        index: 1, enabled: true, isMain: true,
        gems: [
          { name: 'Vaal Righteous Fire', enabled: true, isSupport: false },
          { name: 'Elemental Focus Support', enabled: true, isSupport: true },
          { name: 'Burning Damage Support', enabled: true, isSupport: true }
        ]
      }
    ],
    config: {}
  }

  const resFire = inferSmartConfig(fireBuildSnap, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resFire.configOverrides.conditionEnemyChilled, undefined, '冰抗/承伤转冰绝不能误开敌人冰缓')
  assert.equal(resFire.configOverrides.conditionEnemyShocked, undefined, '电抗/免感电绝不能误开敌人感电')
  assert.equal(resFire.configOverrides.multiplierWitheredStackCount, undefined, '混抗绝不能误开 10 层枯萎')

  // Genuine Cold/Lightning/Wither build (e.g. Poisonous Concoction with Withering Step + Skitterbots)
  const witherSkitterSnap = {
    summary: { mainSkillName: 'Poisonous Concoction of Bouncing', ascendClassName: 'Pathfinder' },
    metrics: { primaryDps: 1_300_000, mainCanChill: false, mainCanShock: false },
    slots: [],
    flasks: [],
    skills: [
      {
        index: 1, enabled: true, isMain: true,
        gems: [{ name: 'Poisonous Concoction of Bouncing', enabled: true, isSupport: false }]
      },
      {
        index: 2, enabled: true, isMain: false,
        gems: [
          { name: 'Withering Step', enabled: true, isSupport: false },
          { name: 'Summon Skitterbots', enabled: true, isSupport: false }
        ]
      }
    ],
    config: {}
  }

  const resWither = inferSmartConfig(witherSkitterSnap, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resWither.configOverrides.conditionEnemyChilled, true, '飞掠者应开启敌人冰缓')
  assert.equal(resWither.configOverrides.conditionEnemyShocked, true, '飞掠者应开启敌人感电')
  assert.equal(resWither.configOverrides.multiplierWitheredStackCount, 10, '凋零步应开启 10 层枯萎')

  // Pure JS snapshot (no mainCanChill) with Cold main skill vs Elemental Focus
  const coldNoEf = inferSmartConfig({
    summary: { mainSkillName: 'Ice Spear' },
    slots: [], flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Ice Spear', enabled: true }] }],
    config: {}
  })
  assert.equal(coldNoEf.configOverrides.conditionEnemyChilled, true)
  assert.equal(coldNoEf.configOverrides.conditionEnemyShocked, undefined)

  const coldWithEf = inferSmartConfig({
    summary: { mainSkillName: 'Ice Spear' },
    slots: [], flasks: [],
    skills: [{
      index: 1, enabled: true, isMain: true,
      gems: [
        { name: 'Ice Spear', enabled: true },
        { name: 'Elemental Focus Support', enabled: true }
      ]
    }],
    config: {}
  })
  assert.equal(coldWithEf.configOverrides.conditionEnemyChilled, undefined, '连元素集中时纯冰主技能不能自动推冰缓')

  // Inner Conviction ("Gain Power Charges instead of Frenzy Charges") must NOT falsely infer useFrenzyCharges
  const innerConvictionSnap = {
    summary: { mainSkillName: 'Storm Burst of Repulsion', ascendClassName: 'Hierophant' },
    metrics: {
      primaryDps: 1_520_000,
      allocatedKeystones: ['Ancestral Bond', 'Inner Conviction'],
      mainCanShock: true
    },
    allocatedPassives: [
      {
        id: 63903,
        name: 'Inner Conviction',
        stats: ['3% more Spell Damage per Power Charge', 'Gain Power Charges instead of Frenzy Charges']
      }
    ],
    slots: [],
    flasks: [],
    skills: [{
      index: 1, enabled: true, isMain: true,
      gems: [
        { name: 'Storm Burst of Repulsion', enabled: true },
        { name: 'Spell Totem', enabled: true }
      ]
    }],
    config: {}
  }
  const resIc = inferSmartConfig(innerConvictionSnap, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resIc.configOverrides.usePowerCharges, true, '内在信念应保留暴击球推导')
  assert.equal(resIc.configOverrides.useFrenzyCharges, undefined, '内在信念（获得暴击球而非狂怒球）绝不能误开满狂怒球')

  // Explicit user override still respected even with Inner Conviction
  const resIcManual = inferSmartConfig(innerConvictionSnap, {
    scenario: 'pinnacle',
    hasSavedConfig: false,
    userOverrides: { useFrenzyCharges: true }
  })
  assert.equal(resIcManual.configOverrides.useFrenzyCharges, true, '用户手动开启狂怒球应保留生效')

  // Inner Conviction + Ralakesh's Impatience (Frenzy variant) enables frenzy charges
  const resIcRalakeshFrenzy = inferSmartConfig({
    ...innerConvictionSnap,
    slots: [{
      slotName: 'Boots',
      equipped: true,
      name: "Ralakesh's Impatience",
      mods: ['Count as having maximum number of Frenzy Charges']
    }]
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resIcRalakeshFrenzy.configOverrides.useFrenzyCharges, true, '内在信念搭配狂怒球版拉拉克丝应开启满狂怒球')

  // P1-1: Inner Conviction + Power-charge Ralakesh variant must NOT enable frenzy charges
  const resIcRalakeshPower = inferSmartConfig({
    ...innerConvictionSnap,
    slots: [{
      slotName: 'Boots',
      equipped: true,
      name: "Ralakesh's Impatience",
      mods: ['Count as having maximum number of Power Charges']
    }]
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resIcRalakeshPower.configOverrides.usePowerCharges, true)
  assert.equal(resIcRalakeshPower.configOverrides.useFrenzyCharges, undefined, '内在信念搭配暴击球版拉拉克丝绝不能误开满狂怒球')

  // P1-1: Plain build + Power-charge Ralakesh variant (no other frenzy source) must NOT enable frenzy charges
  const resPlainRalakeshPower = inferSmartConfig({
    summary: { mainSkillName: 'Arc', ascendClassName: 'Hierophant' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{
      slotName: 'Boots',
      equipped: true,
      name: "Ralakesh's Impatience",
      mods: ['Count as having maximum number of Power Charges']
    }],
    flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Arc', enabled: true }] }],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resPlainRalakeshPower.configOverrides.useFrenzyCharges, undefined, '暴击球版拉拉克丝不应误开满狂怒球')

  // P1-1: Legacy minimal snapshot with unmodded Ralakesh keeps backward compatibility,
  // while Ralakesh with non-empty mods that lack Frenzy variant line must NOT fall back.
  const resLegacyRalakesh = inferSmartConfig({
    summary: { mainSkillName: 'Arc' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{ slotName: 'Boots', equipped: true, name: "Ralakesh's Impatience" }],
    flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Arc', enabled: true }] }],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resLegacyRalakesh.configOverrides.useFrenzyCharges, true, '无词缀极简旧版拉拉克丝快照保留兼容兜底')

  const resModdedNoFrenzyRalakesh = inferSmartConfig({
    summary: { mainSkillName: 'Arc' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{
      slotName: 'Boots',
      equipped: true,
      name: "Ralakesh's Impatience",
      mods: ['+20% to Cold Resistance', '20% increased Movement Speed']
    }],
    flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Arc', enabled: true }] }],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resModdedNoFrenzyRalakesh.configOverrides.useFrenzyCharges, undefined, '已有词缀但缺少狂怒球变体行时不应误走旧版兜底')

  // P2-1: Olesya's Delight ("Gain Affliction Charges instead of Frenzy Charges") blocks frenzy inference
  const resOlesya = inferSmartConfig({
    summary: { mainSkillName: 'Caustic Arrow' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{
      slotName: 'Belt',
      equipped: true,
      name: "Olesya's Delight",
      mods: ['Gain Affliction Charges instead of Frenzy Charges', '+1 to Maximum Frenzy Charges']
    }],
    flasks: [],
    skills: [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Caustic Arrow', enabled: true }] },
      { index: 2, enabled: true, isMain: false, gems: [{ name: 'Blood Rage', enabled: true }] }
    ],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resOlesya.configOverrides.useFrenzyCharges, undefined, '奥莱莎的喜悦（获得苦痛球而非狂怒球）绝不能误开满狂怒球')

  // P2-1: Skill-scoped "Cold Snap grants Power Charges instead of Frenzy Charges" must NOT block Blood Rage,
  // and by itself must NOT falsely infer frenzy charges
  const resColdSnapWithBloodRage = inferSmartConfig({
    summary: { mainSkillName: 'Ice Shot' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{
      slotName: 'Helmet',
      equipped: true,
      name: 'Test Helm',
      mods: ['Cold Snap grants Power Charges instead of Frenzy Charges']
    }],
    flasks: [],
    skills: [
      { index: 1, enabled: true, isMain: true, gems: [{ name: 'Ice Shot', enabled: true }] },
      { index: 2, enabled: true, isMain: false, gems: [{ name: 'Blood Rage', enabled: true }] }
    ],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resColdSnapWithBloodRage.configOverrides.useFrenzyCharges, true, '局部技能替代词缀不应误伤鲜血狂怒的狂怒球推导')

  const resColdSnapOnly = inferSmartConfig({
    summary: { mainSkillName: 'Cold Snap' },
    metrics: { primaryDps: 1_000_000 },
    slots: [{
      slotName: 'Helmet',
      equipped: true,
      name: 'Test Helm',
      mods: ['Cold Snap grants Power Charges instead of Frenzy Charges']
    }],
    flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Cold Snap', enabled: true }] }],
    config: {}
  }, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resColdSnapOnly.configOverrides.useFrenzyCharges, undefined, '仅含 Cold Snap 替代狂怒球词缀时不应误开满狂怒球')
})

// ===========================================================================
// P0-6 & P0-9: Gem naturalMaxLevel / Empower 0% quality / CWDT / Mageblood / Tincture
// ===========================================================================
test('P0-6 & P0-9: diagnostics respects gem maxLevel, Empower 0% qual at max, CWDT, item-granted skills, Tinctures, and Mageblood flasks', () => {
  const diag = runDiagnostics({
    metrics: {
      fireRes: 75, fireResMax: 75, fireResOverCap: 30,
      coldRes: 75, coldResMax: 75, coldResOverCap: 30,
      lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
      chaosRes: 50, chaosResMax: 75
    },
    slots: [
      {
        slotName: 'Belt',
        equipped: true,
        name: 'Mageblood',
        isUnique: true,
        mods: [
          'Magic Utility Flasks cannot be Used',
          'Leftmost 4 Magic Utility Flasks constantly apply their Flask Effects to you'
        ]
      }
    ],
    flasks: [
      { slotName: 'Flask 1', baseName: 'Quicksilver Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 2', baseName: 'Granite Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 3', baseName: 'Jade Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 4', baseName: 'Diamond Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 5', baseName: 'Bloodsap Tincture', itemType: 'Tincture', isTincture: true, rarity: 'MAGIC', quality: 0, mods: [] }
    ],
    skills: [
      {
        index: 1, enabled: true, isMain: true,
        gems: [
          { name: 'Static Strike', enabled: true, level: 20, maxLevel: 20, quality: 20 },
          { name: 'Greater Chain Support', enabled: true, level: 3, maxLevel: 3, quality: 20, isSupport: true, isExceptional: true },
          { name: 'Unholy Trinity Support', enabled: true, level: 3, maxLevel: 3, quality: 20, isSupport: true, isExceptional: true },
          { name: 'Empower Support', enabled: true, level: 4, maxLevel: 3, quality: 0, isSupport: true, isExceptional: true },
          { name: 'Animate Guardian\'s Weapon', enabled: true, level: 18, maxLevel: 20, quality: 0, isItemGranted: true }
        ]
      }
    ]
  })
  assert.equal(diag.findings.some(f => f.category === 'flask'), false, '法血 4 瓶常驻魔法功能药 + 酊剂应 0 条药水品质误报')
  assert.equal(diag.findings.some(f => f.category === 'gems'), false, '3/20 高阶辅助 + 4/0 赋予 + 装备自带技能应 0 条未满级误报')

  // Partial Mageblood (2-flask roll) + 0% quality Unique Flask MUST still flag unexempted flasks!
  const diag2FlaskMb = runDiagnostics({
    metrics: {
      fireRes: 75, fireResMax: 75, fireResOverCap: 30,
      coldRes: 75, coldResMax: 75, coldResOverCap: 30,
      lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
      chaosRes: 50, chaosResMax: 75
    },
    slots: [
      {
        slotName: 'Belt',
        equipped: true,
        name: 'Mageblood',
        mods: ['Leftmost 2 Magic Utility Flasks constantly apply their Flask Effects to you']
      }
    ],
    flasks: [
      { slotName: 'Flask 1', baseName: 'Quicksilver Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 2', baseName: 'Granite Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 3', baseName: 'Jade Flask', rarity: 'MAGIC', isUnique: false, quality: 0, mods: [] },
      { slotName: 'Flask 4', name: 'Bottled Faith', baseName: 'Sulphur Flask', rarity: 'UNIQUE', isUnique: true, quality: 0, mods: [] }
    ],
    skills: [
      {
        index: 1, enabled: true, isMain: true,
        gems: [
          { name: 'Empower Support', enabled: true, level: 2, maxLevel: 3, quality: 0, isSupport: true },
          { name: 'Greater Chain Support', enabled: true, level: 3, maxLevel: 3, quality: 10, isSupport: true }
        ]
      }
    ]
  })
  const flaskWarn = diag2FlaskMb.findings.find(f => f.category === 'flask')
  assert.ok(flaskWarn, '2 瓶法血的第 3 瓶魔法药与暗金药 0 品质仍应正常预警')
  assert.match(flaskWarn.title, /2 瓶药剂未打满 20% 品质/)
  const gemWarn = diag2FlaskMb.findings.find(f => f.category === 'gems')
  assert.ok(gemWarn, '2/3 级赋予与 3/10% 高阶连锁仍应正常预警')
  assert.match(gemWarn.title, /2 颗宝石/)

  // CWDT main group exempts low-level gems
  const diagCwdt = runDiagnostics({
    metrics: {
      fireRes: 75, fireResMax: 75, fireResOverCap: 30,
      coldRes: 75, coldResMax: 75, coldResOverCap: 30,
      lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
      chaosRes: 50, chaosResMax: 75
    },
    slots: [], flasks: [],
    skills: [
      {
        index: 1, enabled: true, isMain: true, hasCwdt: true,
        gems: [
          { name: 'Cast when Damage Taken Support', enabled: true, level: 1, maxLevel: 20, quality: 20, isSupport: true },
          { name: 'Steelskin', enabled: true, level: 6, maxLevel: 20, quality: 20 }
        ]
      }
    ]
  })
  assert.equal(diagCwdt.findings.some(f => f.category === 'gems'), false, 'CWDT 组刻意压级技能应豁免未满级警告')
})

// ===========================================================================
// P0-8: Disruptive Keystone Add Guard + Sustain Floor Guard + TotalEHP Cap
// ===========================================================================
test('P0-8: constraintGuard intercepts newly added disruptive keystones, sustain/leech cliffs, and caps asymptotic TotalEHP spikes', () => {
  const base = {
    fireRes: 75, fireResMax: 75, coldRes: 75, coldResMax: 75, lightningRes: 75, lightningResMax: 75,
    chaosRes: 75, chaosResMax: 75,
    life: 6000, energyShield: 2000, mana: 1200,
    allocatedKeystones: ['Iron Reflexes']
  }

  // 1. Newly adding Crimson Dance / Acrobatics / Blood Magic -> BLOCKED
  for (const ks of ['Crimson Dance', 'Acrobatics', 'Unwavering Stance', 'Resolute Technique', 'Avatar of Fire', 'Magebane']) {
    const res = evaluateConstraints({
      before: base,
      after: { ...base, allocatedKeystones: ['Iron Reflexes', ks] },
      delta: { dpsPct: 12, ehpPct: 5 }
    })
    assert.equal(res.passed, false, `新增颠覆性基石 ${ks} 必须被拦截`)
    assert.ok(res.violations.some(v => v.code === 'DISRUPTIVE_KEYSTONE_ADDED' && v.keystone === ks))
  }

  // Keeping an already-allocated keystone (Iron Reflexes) -> ALLOWED
  const keepRes = evaluateConstraints({
    before: base,
    after: { ...base, allocatedKeystones: ['Iron Reflexes'] },
    delta: { dpsPct: 5, ehpPct: 3 }
  })
  assert.equal(keepRes.passed, true)

  // 2. Sustain floor guard: RF losing -512/s life regen (fire mastery swap, even on 6253/s high-regen RF) -> BLOCKED
  const rfRes = evaluateConstraints({
    before: { ...base, life: 16900, lifeRegen: 6253, netLifeRegen: 4860 },
    after: { ...base, life: 16900, lifeRegen: 5741, netLifeRegen: 4348 },
    delta: { dpsPct: 3, ehpPct: 0 }
  })
  assert.equal(rfRes.passed, false, '正火洗掉火抗转秒回导致 -512/s 生命秒回流失必须被拦截')
  assert.ok(rfRes.violations.some(v => v.code === 'SUSTAIN_REGRESSION'))

  // Net life regen turning negative -> BLOCKED
  const negRegenRes = evaluateConstraints({
    before: { ...base, lifeRegen: 450, netLifeRegen: 80 },
    after: { ...base, lifeRegen: 300, netLifeRegen: -70 },
    delta: { dpsPct: 8, ehpPct: 0 }
  })
  assert.equal(negRegenRes.passed, false)
  assert.ok(negRegenRes.violations.some(v => v.code === 'SUSTAIN_REGRESSION'))

  // Archmage losing all ES leech -> BLOCKED
  const esLeechRes = evaluateConstraints({
    before: { ...base, energyShield: 5000, esLeechRate: 620 },
    after: { ...base, energyShield: 5000, esLeechRate: 0 },
    delta: { dpsPct: 6, ehpPct: 2 }
  })
  assert.equal(esLeechRes.passed, false, '洗掉全部 ES 偷取必须被拦截')
  assert.ok(esLeechRes.violations.some(v => v.code === 'SUSTAIN_REGRESSION' && v.sustainType === 'esLeech'))

  // 3. TotalEHP asymptotic spike cap (Aegis Aurora +538% EHP with 0% MaxHit gain)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 18 }), 18)
  const aegisEff = computeEffectiveEhpPct({ ehpPct: 538.16, physMaxHitPct: 0, eleMaxHitPct: 0 })
  assert.ok(aegisEff <= 20, `Aegis 虚爆 EHP 必须被压低至 <=20%，实际 ${aegisEff}`)
  const aegisScore = scoreDelta({ dpsPct: -8, ehpPct: 538.16, physMaxHitPct: 0, eleMaxHitPct: 0 }, 'balanced')
  assert.ok(aegisScore < 10, `Aegis 虚爆 EHP 不得得出离谱高分，实际 ${aegisScore}`)
  // Genuine huge EHP upgrade with MaxHit gain still gets fair credit up to 80%
  assert.equal(computeEffectiveEhpPct({ ehpPct: 65, physMaxHitPct: 35, eleMaxHitPct: 30 }), 65)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 140, physMaxHitPct: 50, eleMaxHitPct: 45 }), 80)
})

test('computeEffectiveEhpPct: monotonic without 30%/8% cliff inversion, handles boundaries, and matches advisor_bridge.lua', async () => {
  // 1. Fixed maxHitGain: effectiveEhpPct must be monotonically non-decreasing in rawEhpPct
  const ehpGrid = [-50, -10, 0, 5, 14.9, 15, 15.1, 20, 28, 29.03, 30, 30.01, 32.2, 38.08, 50, 65, 80, 119.62, 200]
  for (const maxHit of [0, 0.84, 2.54, 5, 7.9, 8, 12, 25, 35, 50]) {
    let prev = -Infinity
    for (const rawEhp of ehpGrid) {
      const val = computeEffectiveEhpPct({ ehpPct: rawEhp, physMaxHitPct: maxHit, eleMaxHitPct: maxHit })
      assert.ok(
        val >= prev - 1e-12,
        `maxHit=${maxHit}: rawEhp=${rawEhp} (${val}) 不得低于前值 (${prev})`
      )
      prev = val
    }
  }

  // 2. Fixed rawEhpPct: effectiveEhpPct must be monotonically non-decreasing in maxHitGain
  const maxHitGrid = [-10, 0, 1, 2.54, 5, 7.9, 8, 8.1, 15, 30, 43.33, 50, 80]
  for (const rawEhp of [0, 10, 15, 28, 30, 31, 38.08, 50, 80, 140]) {
    let prev = -Infinity
    for (const maxHit of maxHitGrid) {
      const val = computeEffectiveEhpPct({ ehpPct: rawEhp, physMaxHitPct: maxHit, eleMaxHitPct: 0 })
      assert.ok(
        val >= prev - 1e-12,
        `rawEhp=${rawEhp}: maxHit=${maxHit} (${val}) 不得低于前值 (${prev})`
      )
      prev = val
    }
  }

  // 3. Exact regression for the_fish Gloves vs Boots cliff inversion
  assert.equal(computeEffectiveEhpPct({ ehpPct: 28, physMaxHitPct: 0, eleMaxHitPct: 0 }), 15)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 38.08, physMaxHitPct: 0, eleMaxHitPct: 0 }), 15)
  assert.ok(
    computeEffectiveEhpPct({ ehpPct: 29.03, physMaxHitPct: 2.54, eleMaxHitPct: 2.54 }) <=
    computeEffectiveEhpPct({ ehpPct: 38.08, physMaxHitPct: 2.55, eleMaxHitPct: 2.55 })
  )

  // 4. Boundary & malformed inputs
  assert.equal(computeEffectiveEhpPct(null), 0)
  assert.equal(computeEffectiveEhpPct(undefined), 0)
  assert.equal(computeEffectiveEhpPct({ ehpPct: -12, physMaxHitPct: 0, eleMaxHitPct: 0 }), -12)
  assert.equal(computeEffectiveEhpPct({ ehpPct: -12 }), -12)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 0, physMaxHitPct: 0, eleMaxHitPct: 0 }), 0)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 120 }), 80)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 25, physMaxHitPct: -5, eleMaxHitPct: -3 }), 15)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 25, physMaxHitPct: 4 }), 21)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 25, eleMaxHitPct: 4 }), 21)
  assert.equal(computeEffectiveEhpPct({ ehpPct: Number.NaN, physMaxHitPct: 0 }), 0)
  assert.equal(computeEffectiveEhpPct({ ehpPct: Number.POSITIVE_INFINITY, physMaxHitPct: 0 }), 0)
  assert.equal(computeEffectiveEhpPct({ ehpPct: 25, physMaxHitPct: Number.NaN, eleMaxHitPct: Number.POSITIVE_INFINITY }), 15)

  // 5. JS / Lua parity against electron/modules/pobAdvisor/lua/advisor_bridge.lua
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const bridgePath = path.join(repoRoot, 'electron', 'modules', 'pobAdvisor', 'lua', 'advisor_bridge.lua')
  const bridgeSrc = fs.readFileSync(bridgePath, 'utf8')
  const numFnMatch = bridgeSrc.match(/local function num\([\s\S]*?\nend/)
  const ehpFnMatch = bridgeSrc.match(/local function computeEffectiveEhpPct\([\s\S]*?\nend/)
  assert.ok(numFnMatch && ehpFnMatch, 'advisor_bridge.lua 必须包含 num 与 computeEffectiveEhpPct')
  assert.doesNotMatch(ehpFnMatch[0], /rawEhpPct\s*<=\s*30|maxHitGain\s*<\s*8/, 'Lua 实现不得保留 30%/8% 断崖逻辑')

  const pobDir = findInstalledPobDir()
  const pyInfo = pobDir ? await resolvePythonRuntimeAsync([]).catch(() => null) : null
  if (pobDir && pyInfo?.ready && pyInfo?.path) {
    const vectors = [
      { label: 'nil_delta', lua: 'nil', js: null },
      { label: 'neg_ehp', lua: '{ ehpPct = -12, physMaxHitPct = 0, eleMaxHitPct = 0 }', js: { ehpPct: -12, physMaxHitPct: 0, eleMaxHitPct: 0 } },
      { label: 'zero_ehp', lua: '{ ehpPct = 0, physMaxHitPct = 0, eleMaxHitPct = 0 }', js: { ehpPct: 0, physMaxHitPct: 0, eleMaxHitPct: 0 } },
      { label: 'no_maxhit_18', lua: '{ ehpPct = 18 }', js: { ehpPct: 18 } },
      { label: 'no_maxhit_120', lua: '{ ehpPct = 120 }', js: { ehpPct: 120 } },
      { label: 'gloves_supp_28', lua: '{ ehpPct = 28, physMaxHitPct = 0, eleMaxHitPct = 0 }', js: { ehpPct: 28, physMaxHitPct: 0, eleMaxHitPct: 0 } },
      { label: 'boots_supp_38', lua: '{ ehpPct = 38.08, physMaxHitPct = 0, eleMaxHitPct = 0 }', js: { ehpPct: 38.08, physMaxHitPct: 0, eleMaxHitPct: 0 } },
      { label: 'gloves_life_29', lua: '{ ehpPct = 29.03, physMaxHitPct = 2.07, eleMaxHitPct = 2.54 }', js: { ehpPct: 29.03, physMaxHitPct: 2.07, eleMaxHitPct: 2.54 } },
      { label: 'boots_life_38', lua: '{ ehpPct = 38.08, physMaxHitPct = 2.07, eleMaxHitPct = 2.55 }', js: { ehpPct: 38.08, physMaxHitPct: 2.07, eleMaxHitPct: 2.55 } },
      { label: 'maxhit_7_9', lua: '{ ehpPct = 50, physMaxHitPct = 7.9, eleMaxHitPct = 0 }', js: { ehpPct: 50, physMaxHitPct: 7.9, eleMaxHitPct: 0 } },
      { label: 'maxhit_8_0', lua: '{ ehpPct = 50, physMaxHitPct = 8.0, eleMaxHitPct = 0 }', js: { ehpPct: 50, physMaxHitPct: 8.0, eleMaxHitPct: 0 } },
      { label: 'genuine_65', lua: '{ ehpPct = 65, physMaxHitPct = 35, eleMaxHitPct = 30 }', js: { ehpPct: 65, physMaxHitPct: 35, eleMaxHitPct: 30 } },
      { label: 'cap_80', lua: '{ ehpPct = 140, physMaxHitPct = 50, eleMaxHitPct = 45 }', js: { ehpPct: 140, physMaxHitPct: 50, eleMaxHitPct: 45 } },
      { label: 'neg_maxhit', lua: '{ ehpPct = 25, physMaxHitPct = -5, eleMaxHitPct = -3 }', js: { ehpPct: 25, physMaxHitPct: -5, eleMaxHitPct: -3 } },
      { label: 'single_phys', lua: '{ ehpPct = 25, physMaxHitPct = 4 }', js: { ehpPct: 25, physMaxHitPct: 4 } },
      { label: 'single_ele', lua: '{ ehpPct = 25, eleMaxHitPct = 4 }', js: { ehpPct: 25, eleMaxHitPct: 4 } },
      { label: 'aegis_538', lua: '{ ehpPct = 538.16, physMaxHitPct = 0, eleMaxHitPct = 0 }', js: { ehpPct: 538.16, physMaxHitPct: 0, eleMaxHitPct: 0 } },
      { label: 'asym_neg_we_cand1', lua: '{ ehpPct = -22.91, physMaxHitPct = -1.03, eleMaxHitPct = 0.29, ehpAsymptotic = true }', js: { ehpPct: -22.91, physMaxHitPct: -1.03, eleMaxHitPct: 0.29, ehpAsymptotic: true } },
      { label: 'asym_neg_we_cand2', lua: '{ ehpPct = -60.09, physMaxHitPct = -7.27, eleMaxHitPct = -3.51, suppressionDiff = 7, ehpAsymptotic = true }', js: { ehpPct: -60.09, physMaxHitPct: -7.27, eleMaxHitPct: -3.51, suppressionDiff: 7, ehpAsymptotic: true } },
      { label: 'asym_neg_evasion_70', lua: '{ ehpPct = -70, physMaxHitPct = 0, eleMaxHitPct = 0, ehpAsymptotic = true }', js: { ehpPct: -70, physMaxHitPct: 0, eleMaxHitPct: 0, ehpAsymptotic: true } },
      { label: 'asym_neg_pos_block_no_cancel', lua: '{ ehpPct = -60, physMaxHitPct = -10, eleMaxHitPct = 0, attackBlockDiff = 10, spellBlockDiff = 10, ehpAsymptotic = true }', js: { ehpPct: -60, physMaxHitPct: -10, eleMaxHitPct: 0, attackBlockDiff: 10, spellBlockDiff: 10, ehpAsymptotic: true } },
      { label: 'asym_neg_pos_supp_no_cancel', lua: '{ ehpPct = -50, physMaxHitPct = -6, eleMaxHitPct = 0, suppressionDiff = 22, ehpAsymptotic = true }', js: { ehpPct: -50, physMaxHitPct: -6, eleMaxHitPct: 0, suppressionDiff: 22, ehpAsymptotic: true } },
      { label: 'asym_neg_chaos_loss', lua: '{ ehpPct = -25, physMaxHitPct = 0, eleMaxHitPct = 0, chaosMaxHitPct = -12, ehpAsymptotic = true }', js: { ehpPct: -25, physMaxHitPct: 0, eleMaxHitPct: 0, chaosMaxHitPct: -12, ehpAsymptotic: true } },
      { label: 'asym_neg_block_loss', lua: '{ ehpPct = -45, physMaxHitPct = 0, eleMaxHitPct = 0, attackBlockDiff = -15, spellBlockDiff = -10, ehpAsymptotic = true }', js: { ehpPct: -45, physMaxHitPct: 0, eleMaxHitPct: 0, attackBlockDiff: -15, spellBlockDiff: -10, ehpAsymptotic: true } },
      { label: 'asym_pos_we_maxroll', lua: '{ ehpPct = 65.27, physMaxHitPct = 2.31, eleMaxHitPct = 1.62, ehpAsymptotic = true }', js: { ehpPct: 65.27, physMaxHitPct: 2.31, eleMaxHitPct: 1.62, ehpAsymptotic: true } },
      { label: 'asym_zero', lua: '{ ehpPct = 0, physMaxHitPct = 0, eleMaxHitPct = 0, ehpAsymptotic = true }', js: { ehpPct: 0, physMaxHitPct: 0, eleMaxHitPct: 0, ehpAsymptotic: true } },
      { label: 'non_finite_ehp', lua: '{ ehpPct = math.huge, physMaxHitPct = 0 }', js: { ehpPct: Number.POSITIVE_INFINITY, physMaxHitPct: 0 } },
      { label: 'nan_maxhit', lua: '{ ehpPct = 25, physMaxHitPct = 0/0, eleMaxHitPct = math.huge }', js: { ehpPct: 25, physMaxHitPct: Number.NaN, eleMaxHitPct: Number.POSITIVE_INFINITY } }
    ]

    const tmpLua = path.join(os.tmpdir(), `pob-ehp-parity-${process.pid}-${Date.now()}.lua`)
    const hostScript = path.join(repoRoot, 'electron', 'modules', 'pobAdvisor', 'host', 'pob_luajit_host.py')
    const luaCode = [
      numFnMatch[0],
      ehpFnMatch[0],
      ...vectors.map(v => `io.write(string.format("${v.label}=%.12f\\n", computeEffectiveEhpPct(${v.lua})))`)
    ].join('\n\n')
    fs.writeFileSync(tmpLua, luaCode, 'utf8')
    try {
      const stdout = execFileSync(pyInfo.path, ['-u', hostScript, pobDir, tmpLua], {
        encoding: 'utf8',
        timeout: 15_000
      })
      const luaMap = new Map()
      for (const line of stdout.split(/\r?\n/)) {
        const idx = line.indexOf('=')
        if (idx > 0) luaMap.set(line.slice(0, idx).trim(), Number(line.slice(idx + 1).trim()))
      }
      for (const v of vectors) {
        const jsVal = computeEffectiveEhpPct(v.js)
        const luaVal = luaMap.get(v.label)
        assert.ok(Number.isFinite(luaVal), `Lua 未返回 ${v.label}`)
        assert.ok(
          Math.abs(jsVal - luaVal) <= 1e-9,
          `JS/Lua 不一致 (${v.label}): js=${jsVal}, lua=${luaVal}`
        )
      }
    } finally {
      fs.rmSync(tmpLua, { force: true })
    }
  }
})

test('Item 501: asymptotic EHP anchoring prevents false -22.9% EHP_REGRESSION on high-block builds while keeping real regressions blocked', () => {
  const highBlockBefore = {
    life: 4778,
    energyShield: 921,
    ehp: 6842840,
    physMaxHit: 18887,
    fireMaxHit: 54313,
    coldMaxHit: 51952,
    lightningMaxHit: 54313,
    attackBlockChance: 78,
    spellBlockChance: 80,
    spellSuppressionChance: 27
  }
  const cand1After = {
    ...highBlockBefore,
    energyShield: 926,
    ehp: 5275100,
    physMaxHit: 18692,
    fireMaxHit: 54471,
    coldMaxHit: 52103,
    lightningMaxHit: 54471
  }
  const cand1Delta = annotateAsymptoticEhpDelta({
    dpsPct: 0,
    ehpPct: -22.91,
    physMaxHitPct: -1.03,
    eleMaxHitPct: 0.29,
    suppressionDiff: 0
  }, highBlockBefore, cand1After)

  assert.equal(cand1Delta.ehpAsymptotic, true, 'EHP/MaxHit >= 15 应标记为近无穷 EHP 奇点构筑')
  assert.ok(cand1Delta.ehpInflationRatio > 100, `膨胀比应 > 100，实际 ${cand1Delta.ehpInflationRatio}`)
  assert.ok(cand1Delta.effectiveEhpPct > -5 && cand1Delta.effectiveEhpPct < 0, `1% 物减中位差应被锚定在 (-5%, 0%) 区间，实际 ${cand1Delta.effectiveEhpPct}%`)

  const cand1Check = evaluateConstraints({
    before: highBlockBefore,
    after: cand1After,
    delta: cand1Delta,
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    preferences: { objective: 'balanced' }
  })
  assert.equal(
    cand1Check.violations.some(v => v.code === 'EHP_REGRESSION'),
    false,
    '近无穷 EHP 奇点下物理一击仅降 1% 的同词缀三相不应触发 EHP_REGRESSION 误拦'
  )

  const severeDowngradeCheck = evaluateConstraints({
    before: highBlockBefore,
    after: { ...highBlockBefore, ehp: 2730697, physMaxHit: 17513 },
    delta: { dpsPct: 0, ehpPct: -60.09, physMaxHitPct: -7.27, eleMaxHitPct: -3.51, suppressionDiff: 7 },
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    preferences: { objective: 'balanced' }
  })
  assert.equal(
    severeDowngradeCheck.violations.some(v => v.code === 'EHP_REGRESSION'),
    true,
    '物理一击实降 -7.27% 的组合仍必须触发 EHP_REGRESSION 拦截'
  )

  const normalBuildCheck = evaluateConstraints({
    before: { life: 4500, energyShield: 500, ehp: 60000, physMaxHit: 15000, fireMaxHit: 35000, coldMaxHit: 35000, lightningMaxHit: 35000 },
    after: { life: 4500, energyShield: 500, ehp: 52800, physMaxHit: 15000, fireMaxHit: 35000, coldMaxHit: 35000, lightningMaxHit: 35000 },
    delta: { dpsPct: 2, ehpPct: -12, physMaxHitPct: 0, eleMaxHitPct: 0 },
    isTradeUpgrade: true,
    preferences: { objective: 'balanced' }
  })
  assert.equal(
    normalBuildCheck.violations.some(v => v.code === 'EHP_REGRESSION'),
    true,
    '非奇点常规构筑真实掉 12% EHP 必须继续拦截'
  )

  // Red-Team P0-1 Counterexample A: Unequipping Aegis Aurora (drops OUT of asymptotic regime: 6.84M -> 120k, -98.25% EHP)
  const dropAegisAfter = { ...highBlockBefore, ehp: 120000 }
  const dropAegisDelta = annotateAsymptoticEhpDelta({
    dpsPct: 12,
    ehpPct: -98.25,
    physMaxHitPct: 0,
    eleMaxHitPct: 0
  }, highBlockBefore, dropAegisAfter)
  assert.equal(dropAegisDelta.ehpAsymptotic, false, '脱掉 Aegis 跌出奇点态（aInf < 15）不得标记为负向奇点噪声')
  assert.equal(dropAegisDelta.effectiveEhpPct, -98.25, '跌出奇点态必须如实暴露 -98.25% 原始 EHP 坍塌')
  for (const objective of ['balanced', 'dps']) {
    const check = evaluateConstraints({
      before: highBlockBefore,
      after: dropAegisAfter,
      delta: dropAegisDelta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      preferences: { objective }
    })
    assert.equal(check.passed, false, `脱掉 Aegis 在 ${objective} 模式下必须被拦截`)
    assert.equal(check.violations.some(v => v.code === 'EHP_REGRESSION'), true, `脱掉 Aegis 在 ${objective} 模式下必须触发 EHP_REGRESSION`)
  }

  // Red-Team P0-1 Counterexample B: Huge Evasion / Recovery drop (-70% EHP, MaxHit unchanged), BOTH falling out AND staying inside asymptote
  const dropEvasionStillAsymAfter = { ...highBlockBefore, ehp: 2052852 } // aInf ~ 38.3 >= 15
  const dropEvasionStillAsymDelta = annotateAsymptoticEhpDelta({
    dpsPct: 8,
    ehpPct: -70,
    physMaxHitPct: 0,
    eleMaxHitPct: 0
  }, highBlockBefore, dropEvasionStillAsymAfter)
  assert.ok(dropEvasionStillAsymDelta.effectiveEhpPct <= -10, `大掉闪避 -70% 即使仍在奇点内也必须 <= -10%，实际 ${dropEvasionStillAsymDelta.effectiveEhpPct}%`)
  for (const objective of ['balanced', 'dps']) {
    const check = evaluateConstraints({
      before: highBlockBefore,
      after: dropEvasionStillAsymAfter,
      delta: dropEvasionStillAsymDelta,
      isTradeUpgrade: true,
      allowUniqueReplacement: true,
      preferences: { objective }
    })
    assert.equal(check.violations.some(v => v.code === 'EHP_REGRESSION'), true, `大掉闪避 -70% 在 ${objective} 模式下必须触发 EHP_REGRESSION`)
  }

  // Red-Team P0-1 Counterexample C: Positive Block / Spell Suppression MUST NOT cancel real PhysMaxHit loss
  const posBlockCancelCheck = evaluateConstraints({
    before: highBlockBefore,
    after: { ...highBlockBefore, ehp: 2737136, physMaxHit: 16998, attackBlockChance: 88, spellBlockChance: 90 },
    delta: { dpsPct: 10, ehpPct: -60, physMaxHitPct: -10, eleMaxHitPct: 0, attackBlockDiff: 10, spellBlockDiff: 10 },
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    preferences: { objective: 'dps' }
  })
  assert.equal(posBlockCancelCheck.violations.some(v => v.code === 'EHP_REGRESSION'), true, '正格挡不得抵消 -10% 物理一击实损与 -60% EHP 暴跌')

  const posSuppCancelCheck = evaluateConstraints({
    before: highBlockBefore,
    after: { ...highBlockBefore, ehp: 3421420, physMaxHit: 17754, spellSuppressionChance: 49 },
    delta: { dpsPct: 10, ehpPct: -50, physMaxHitPct: -6, eleMaxHitPct: 0, suppressionDiff: 22 },
    isTradeUpgrade: true,
    allowUniqueReplacement: true,
    preferences: { objective: 'balanced' }
  })
  assert.equal(posSuppCancelCheck.violations.some(v => v.code === 'EHP_REGRESSION'), true, '正法压不得抵消 -6% 物理一击实损与 -50% EHP 暴跌')

  // Red-Team P0-1 Counterexample D: Non-CI chaos MaxHit drop MUST be captured
  const chaosLossDelta = annotateAsymptoticEhpDelta({
    dpsPct: 5,
    ehpPct: -25,
    physMaxHitPct: 0,
    eleMaxHitPct: 0
  }, { ...highBlockBefore, chaosMaxHit: 36797, chaosInoculation: false }, { ...highBlockBefore, ehp: 5132130, chaosMaxHit: 32381, chaosInoculation: false })
  assert.ok(chaosLossDelta.chaosMaxHitPct < -11.5)
  assert.ok(chaosLossDelta.effectiveEhpPct < -15, `非 CI 构筑大掉混沌一击线应如实计入负向锚定，实际 ${chaosLossDelta.effectiveEhpPct}%`)
})

// ===========================================================================
// Live Headless PoB 3.30 Integration Tests covering P0-1, P0-2, P0-3, P0-5, P0-6, P0-7
// ===========================================================================
test('live Headless PoB 3.30 integration: P0-1 maxRes, P0-2 support blacklist & Greater protection, P0-3 multi-active & item-granted & movement, P0-5 CWDT/Precision, P0-7 2H/Bow/Unarmed slots', { timeout: 180_000 }, async t => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB P0 集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    // -----------------------------------------------------------------------
    // Case A (P0-1): Melding 90% capped, 78/85 uncapped, Loreweave 78%, Transcendence 60%, CI 100%
    // -----------------------------------------------------------------------
    const meldingCapXml = buildTestXml({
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
        'Rarity: RARE',
        'Max Res Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        '+260% to Fire Resistance',
        '+160% to Cold Resistance',
        '+260% to Lightning Resistance',
        '+19% to maximum Fire Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Ring 1" itemId="2"/><Slot name="Jewel 6230" itemId="1"/>',
      socketsXml: '<Socket nodeId="6230" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Weapon 1"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>'
    })
    const mSnap = await runtime.call('loadBuildXml', { xml: meldingCapXml })
    // 75 - 4 + 19 = 90 shared max cap; Fire/Lightning capped at 90 with OverCap > 0, Cold is 160-60-70 = 30 < 90!
    assert.equal(mSnap.metrics.fireResMax, 90, '梅尔丁 90% 火抗上限应为 90 而非 75')
    assert.equal(mSnap.metrics.coldResMax, 90, '梅尔丁 90% 冰抗上限应为 90（即使当前冰抗未满）')
    assert.equal(mSnap.metrics.lightningResMax, 90, '梅尔丁 90% 闪抗上限应为 90')
    assert.ok(mSnap.metrics.fireResOverCap > 0, '溢出抗性时 fireResMax 仍应为真实上限 90')
    assert.equal(mSnap.metrics.fireRes, 90)
    const mDiag = runDiagnostics(mSnap)
    assert.equal(mDiag.findings.some(f => f.title.includes('共享最大抗性偏低')), false, '90% 梅尔丁绝不可误报 75% 偏低')
    assert.ok(mDiag.findings.some(f => f.severity === 'critical' && f.title.includes('元素抗性未达上限') && f.detail.includes('冰霜抗性')), '冰抗未满 90% 必须被识别为缺抗')

    // Loreweave 78% fixed override
    const loreweaveXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'Loreweave',
        'Elegant Ringmail',
        'Implicits: 0',
        'Your Maximum Resistances are 78%',
        '+40% to all Elemental Resistances',
        '</Item>',
        '<Item id="2">',
        'Rarity: RARE',
        'Res Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        '+140% to Fire Resistance',
        '+140% to Cold Resistance',
        '+140% to Lightning Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Body Armour" itemId="1"/><Slot name="Ring 1" itemId="2"/>',
      skillsXml: '<Skill enabled="true" slot="Weapon 1"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>'
    })
    const lwSnap = await runtime.call('loadBuildXml', { xml: loreweaveXml })
    assert.equal(lwSnap.metrics.fireResMax, 78, '传道袍固定上限应读取为 78')
    assert.equal(lwSnap.metrics.chaosResMax, 78, '传道袍混沌抗性上限也应为 78')

    // -----------------------------------------------------------------------
    // Case B (P0-2 + P0-5 + P0-6): RF DoT + Empower 3/0 + Greater Chain 3/20 + CWDT Lv.1 + Steelskin Lv.6 + Precision Lv.1
    // -----------------------------------------------------------------------
    const rfCwdtXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Life Chest',
        'Astral Plate',
        'Implicits: 0',
        '+120 to maximum Life',
        '+45% to Fire Resistance',
        '+45% to Cold Resistance',
        '+45% to Lightning Resistance',
        'Regenerate 200 Life per second',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Body Armour" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Righteous Fire"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Burning Damage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Efficacy"/>',
        '<Gem enabled="true" level="3" quality="0" nameSpec="Empower"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Gloves">',
        '<Gem enabled="true" level="1" quality="0" nameSpec="Cast when Damage Taken"/>',
        '<Gem enabled="true" level="6" quality="0" nameSpec="Steelskin"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Boots">',
        '<Gem enabled="true" level="1" quality="0" nameSpec="Precision"/>',
        '</Skill>'
      ].join('\n')
    })
    const rfSnap = await runtime.call('loadBuildXml', { xml: rfCwdtXml, autoSelectMainSkill: true })
    assert.equal(rfSnap.summary.mainSkillName, 'Righteous Fire')
    const empowerGem = rfSnap.skills[0].gems.find(g => g.name.includes('Empower'))
    assert.equal(empowerGem.maxLevel, 3, 'Empower 应传出真实自然满级 maxLevel=3')
    assert.equal(rfSnap.skills[1].hasCwdt, true, 'CWDT 技能组应标记 hasCwdt=true')
    const rfDiag = runDiagnostics(rfSnap)
    assert.equal(rfDiag.findings.some(f => f.category === 'gems'), false, 'RF 满级 3/0 赋予不应报未达 20/20')

    const rfGems = await runtime.call('optimizeGems', { groupIndex: rfSnap.summary.mainSocketGroup, objective: 'balanced' })
    const allRfRecs = [...(rfGems.upgrades || []), ...(rfGems.replacements || [])]
    assert.equal(allRfRecs.some(r => /cast on death|sacrifice/i.test(r.toGem || '')), false, 'RF 严禁推荐 Cast on Death 或 Sacrifice')
    assert.equal(allRfRecs.some(r => r.fromGem === 'Steelskin' && r.toLevel > 6), false, 'CWDT 联动 Lv.6 钢铁之肤严禁推荐升级')
    assert.equal(allRfRecs.some(r => r.fromGem === 'Cast when Damage Taken' && r.toLevel > 1), false, 'Lv.1 CWDT 严禁推荐升级')
    assert.equal(allRfRecs.some(r => r.fromGem === 'Precision' && r.toLevel > 1), false, '刻意压级 Lv.1 精准严禁推荐升满')

    // -----------------------------------------------------------------------
    // Case C (P0-2): Blood Magic build never recommended Arcane Surge / Archmage / Inspiration;
    //                Greater Chain 3/20 & Archmage protected from replacement
    // -----------------------------------------------------------------------
    const bmXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        "Malachai's Simula",
        'Iron Mask',
        'Implicits: 0',
        'Blood Magic',
        '+100 to maximum Life',
        'Regenerate 150 Life per second',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Helmet" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Arc"/>',
        '<Gem enabled="true" level="3" quality="20" nameSpec="Greater Chain"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Added Lightning Damage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Controlled Destruction"/>',
        '</Skill>'
      ].join('\n')
    })
    const bmSnap = await runtime.call('loadBuildXml', { xml: bmXml, autoSelectMainSkill: true })
    assert.equal(bmSnap.metrics.bloodMagic, true)
    const gcGem = bmSnap.skills[0].gems.find(g => g.name.includes('Greater Chain'))
    assert.equal(gcGem.maxLevel, 3, '3.30 Greater Chain 应传出真实自然满级 maxLevel=3')
    const bmGems = await runtime.call('optimizeGems', { groupIndex: bmSnap.summary.mainSocketGroup, objective: 'dps' })
    const bmReps = bmGems.replacements || []
    assert.equal(bmReps.some(r => /greater chain/i.test(r.fromGem || '')), false, 'Greater Chain 应受保护不被替换')
    assert.equal(bmReps.some(r => /arcane surge|archmage|inspiration|cast on death|spell totem|trap|mine|sacrifice/i.test(r.toGem || '')), false, '血魔法严禁推荐 Arcane Surge/Archmage/Inspiration 或改变施法形态/自杀辅助')

    // -----------------------------------------------------------------------
    // Case D (P0-3): Multi-active 6L (Sacred Wisps + Kinetic Blast) beats 3L Frenzy
    // -----------------------------------------------------------------------
    const kbWispsXml = buildTestXml({
      nodes: '',
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Power Wand',
        'Imbued Wand',
        'Implicits: 0',
        'Adds 50 to 120 Lightning Damage',
        'Adds 40 to 80 Fire Damage',
        '20% increased Attack Speed',
        '25% increased Critical Strike Chance',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Gloves">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Frenzy"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Faster Attacks"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Sacred Wisps"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Kinetic Blast"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Elemental Damage with Attacks"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Increased Critical Damage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Volatility"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Returning Projectiles"/>',
        '</Skill>'
      ].join('\n')
    })
    const kbSnap = await runtime.call('loadBuildXml', { xml: kbWispsXml, autoSelectMainSkill: true })
    assert.equal(kbSnap.summary.mainSocketGroup, 2, '多主动 6 连应选中第 2 组而非 2 连 Frenzy')
    assert.equal(kbSnap.summary.mainSkillName, 'Kinetic Blast', '组内应自动切到 Kinetic Blast 而非 DPS=0 的 Sacred Wisps')
    assert.ok(kbSnap.metrics.primaryDps > 0, '选中 Kinetic Blast 后 DPS 应大于 0')

    // -----------------------------------------------------------------------
    // Case E (P0-3): Pure movement-only build (Blink Arrow) gets 0 support replacements
    // -----------------------------------------------------------------------
    const moveOnlyXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Starter Bow',
        'Short Bow',
        'Implicits: 0',
        '+10 to Dexterity',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Boots">',
        '<Gem enabled="true" level="20" quality="0" nameSpec="Blink Arrow"/>',
        '<Gem enabled="true" level="20" quality="0" nameSpec="Faster Attacks"/>',
        '</Skill>'
      ].join('\n')
    })
    const moveSnap = await runtime.call('loadBuildXml', { xml: moveOnlyXml, autoSelectMainSkill: true })
    const moveGems = await runtime.call('optimizeGems', { groupIndex: moveSnap.summary.mainSocketGroup, objective: 'balanced' })
    assert.equal((moveGems.replacements || []).length, 0, '纯低连位移技能不应推荐无意义的输出辅助替换')

    // -----------------------------------------------------------------------
    // Case F (P0-7): 2H Staff skips empty Weapon 2; Bow keeps empty Weapon 2 as Quiver;
    //                Unarmed Poisonous Concoction skips empty Weapon 1 (keeps Shield in Weapon 2)
    // -----------------------------------------------------------------------
    const staffXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'The Annihilating Light',
        'Quarterstaff',
        'Implicits: 0',
        '60% reduced Elemental Resistances',
        'Elemental Skills deal Triple Damage',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Ice Spear"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: staffXml, autoSelectMainSkill: true })
    const staffWeights = await runtime.call('computeSlotStatWeights', { slots: ['Weapon 1', 'Weapon 2', 'Ring 1'], objective: 'balanced' })
    assert.equal(staffWeights.slots.some(s => s.slotName === 'Weapon 2'), false, '双手长杖严禁对空副手 Weapon 2 打分')

    const bowXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Ele Bow',
        'Spine Bow',
        'Implicits: 0',
        'Adds 60 to 120 Fire Damage',
        '15% increased Attack Speed',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Lightning Arrow"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: bowXml, autoSelectMainSkill: true })
    const bowWeights = await runtime.call('computeSlotStatWeights', { slots: ['Weapon 1', 'Weapon 2'], objective: 'balanced' })
    const bowOffhand = bowWeights.slots.find(s => s.slotName === 'Weapon 2')
    assert.ok(bowOffhand, '弓主手不得误杀 Weapon 2（箭袋）槽位')
    assert.equal(bowOffhand.itemType, 'Quiver', '弓主手空副手应按 Quiver 箭袋探针评估')

    const pconcXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Eva Shield',
        'Supreme Spiked Shield',
        'Implicits: 0',
        '+80 to maximum Life',
        '+35% to Fire Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 2" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Poisonous Concoction of Bouncing"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Unbound Ailments"/>',
        '</Skill>'
      ].join('\n')
    })
    await runtime.call('loadBuildXml', { xml: pconcXml, autoSelectMainSkill: true })
    const pconcWeights = await runtime.call('computeSlotStatWeights', { slots: ['Weapon 1', 'Weapon 2', 'Ring 1'], objective: 'balanced' })
    assert.equal(pconcWeights.slots.some(s => s.slotName === 'Weapon 1'), false, '空手毒瓶严禁对空主手 Weapon 1 打分')
    assert.equal(pconcWeights.slots.some(s => s.slotName === 'Weapon 2'), true, '空手毒瓶应保留副手盾牌 Weapon 2 评估')

    // -----------------------------------------------------------------------
    // Case G (P0-1 + P0-2): CI (chaosResMax=100, never recommend Lifetap) & Transcendence (60% max res)
    // -----------------------------------------------------------------------
    const ciTransXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'CI Ring',
        'Two-Stone Ring',
        'Implicits: 0',
        'Maximum Life becomes 1, Immune to Chaos Damage',
        '-15% to all maximum Elemental Resistances',
        'Armour applies to Fire, Cold and Lightning Damage taken from Hits instead of Physical Damage',
        '+140% to Fire Resistance',
        '+140% to Cold Resistance',
        '+140% to Lightning Resistance',
        '+500 to maximum Energy Shield',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Ring 1" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Arc"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Added Lightning Damage"/>',
        '</Skill>'
      ].join('\n')
    })
    const ciSnap = await runtime.call('loadBuildXml', { xml: ciTransXml, autoSelectMainSkill: true })
    assert.equal(ciSnap.metrics.chaosInoculation, true)
    assert.equal(ciSnap.metrics.chaosResMax, 100, 'CI 角色混沌抗性上限应为 100')
    assert.equal(ciSnap.metrics.fireResMax, 60, '超然（Transcendence）应将最大元素抗性降为 60')
    const ciGems = await runtime.call('optimizeGems', { groupIndex: ciSnap.summary.mainSocketGroup, objective: 'dps' })
    assert.equal((ciGems.replacements || []).some(r => /lifetap|sacrifice/i.test(r.toGem || '')), false, 'CI 角色严禁推荐 Lifetap / Sacrifice')

    // -----------------------------------------------------------------------
    // Case H (P0-3): Item-granted skill (Chains of Command -> Animate Guardian's Weapon)
    // -----------------------------------------------------------------------
    const chainsXml = buildTestXml({
      nodes: '',
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'Chains of Command',
        'Saintly Chainmail',
        'Implicits: 0',
        'Trigger Level 20 Animate Guardian\'s Weapon when Animated Guardian Kills an Enemy',
        '150% increased Armour and Energy Shield',
        '+30% to Chaos Resistance',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Body Armour" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Helmet">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Animate Guardian"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Minion Life"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Minion Damage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Melee Physical Damage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Multistrike"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Melee Splash"/>',
        '</Skill>'
      ].join('\n')
    })
    const chainsSnap = await runtime.call('loadBuildXml', { xml: chainsXml, autoSelectMainSkill: true })
    assert.equal(chainsSnap.summary.mainSkillName, "Animate Guardian's Weapon", '链条衣应自动选中胸甲自带技能 Animate Guardian\'s Weapon')
    assert.ok(chainsSnap.metrics.primaryDps > 0, '链条衣自带技能 DPS 应大于 0')

    // -----------------------------------------------------------------------
    // Case I (P0-7): Hollow Palm Technique skips empty Weapon 1, Weapon 2, and Gloves;
    //                Facebreaker skips empty Weapon 1 while keeping Weapon 2
    // -----------------------------------------------------------------------
    const hollowPalmXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'One With Nothing',
        'Small Cluster Jewel',
        'Implicits: 0',
        'Adds Hollow Palm Technique',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Jewel 21984" itemId="1"/>',
      socketsXml: '<Socket nodeId="21984" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Smite"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: hollowPalmXml, autoSelectMainSkill: true })
    const hpWeights = await runtime.call('computeSlotStatWeights', { slots: ['Weapon 1', 'Weapon 2', 'Gloves', 'Ring 1'], objective: 'balanced' })
    assert.equal(hpWeights.slots.some(s => s.slotName === 'Weapon 1'), false, '空明拳应跳过 Weapon 1')
    assert.equal(hpWeights.slots.some(s => s.slotName === 'Weapon 2'), false, '空明拳应跳过 Weapon 2')
    assert.equal(hpWeights.slots.some(s => s.slotName === 'Gloves'), false, '空明拳应跳过 Gloves')
    assert.equal(hpWeights.slots.some(s => s.slotName === 'Ring 1'), true, '空明拳应正常评估 Ring 1')

    const facebreakerXml = buildTestXml({
      nodes: '',
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        'Facebreaker',
        'Strapped Mitts',
        'Implicits: 0',
        '800% more Physical Damage with Unarmed Attacks',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Gloves" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Cyclone"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: facebreakerXml, autoSelectMainSkill: true })
    const fbWeights = await runtime.call('computeSlotStatWeights', { slots: ['Weapon 1', 'Weapon 2', 'Ring 1'], objective: 'balanced' })
    assert.equal(fbWeights.slots.some(s => s.slotName === 'Weapon 1'), false, '毁面者空手流应跳过 Weapon 1')
    assert.equal(fbWeights.slots.some(s => s.slotName === 'Weapon 2'), true, '毁面者空手流应允许评估盾牌 Weapon 2')

    // -----------------------------------------------------------------------
    // Case J (P1-2): Real Lua bridge exports fireHitAverage / igniteDps / fireDotDps
    // -----------------------------------------------------------------------
    const fireballXml = buildTestXml({
      nodes: '',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball"/></Skill>'
    })
    const fireballSnap = await runtime.call('loadBuildXml', { xml: fireballXml, autoSelectMainSkill: true })
    assert.ok(Number(fireballSnap.metrics.fireHitAverage) > 0, '真 Lua 快照应对火焰击中技能导出 fireHitAverage > 0')
    assert.ok(Number(fireballSnap.metrics.igniteDps) > 0, '真 Lua 快照应对点燃技能导出 igniteDps > 0')
    assert.ok(Number(fireballSnap.metrics.fireDotDps) > 0, '真 Lua 快照应对火焰持续伤技能导出 fireDotDps > 0')

    // -----------------------------------------------------------------------
    // Case K (P1-A): Real PoB Ralakesh's Impatience 3 variants + Inner Conviction
    // -----------------------------------------------------------------------
    const makeRalakeshItem = variantIdx => [
      '<Item id="1">',
      'Rarity: UNIQUE',
      "Ralakesh's Impatience",
      'Riveted Boots',
      'Version: Pre 3.19.0',
      'Version: Pre 3.26.0',
      'Version: Pre 3.30.0',
      'Version: Current',
      'Selected Version: 4',
      'Variant: Endurance',
      'Variant: Frenzy',
      'Variant: Power',
      `Selected Variant Group: 1=${variantIdx}`,
      'Implicits: 0',
      '+20% to Cold Resistance',
      '+20% to Chaos Resistance',
      '{version:3,4}20% increased Movement Speed',
      '{version:4}{variant:1}{group:1}-1 to Maximum Endurance Charges',
      '{version:4}{variant:1}{group:1}Count as having maximum number of Endurance Charges',
      '{version:4}{variant:2}{group:1}-1 to Maximum Frenzy Charges',
      '{version:4}{variant:2}{group:1}Count as having maximum number of Frenzy Charges',
      '{version:4}{variant:3}{group:1}-1 to Maximum Power Charges',
      '{version:4}{variant:3}{group:1}Count as having maximum number of Power Charges',
      '{version:3,4}Corrupted Blood cannot be inflicted on you',
      '{version:1,2}Count as having maximum number of Endurance Charges',
      '{version:3}{variant:1}{group:1}Count as having maximum number of Endurance Charges',
      '{version:1,2}Count as having maximum number of Frenzy Charges',
      '{version:3}{variant:2}{group:1}Count as having maximum number of Frenzy Charges',
      '{version:1,2}Count as having maximum number of Power Charges',
      '{version:3}{variant:3}{group:1}Count as having maximum number of Power Charges',
      '</Item>',
      '<Item id="2">',
      'Rarity: UNIQUE',
      'Militant Faith',
      'Timeless Jewel',
      'Radius: Large',
      'Limited to: 1 Historic',
      'Implicits: 0',
      'Carved to glorify 8167 new faithful converted by High Templar Dominus',
      'Passives in radius are Conquered by the Templars',
      'Historic',
      '</Item>'
    ].join('\n')

    for (const [variantIdx, expectedFrenzy, expectedLine] of [
      [1, undefined, 'Count as having maximum number of Endurance Charges'],
      [2, true, 'Count as having maximum number of Frenzy Charges'],
      [3, undefined, 'Count as having maximum number of Power Charges']
    ]) {
      const ralXml = buildTestXml({
        nodes: `${CONNECTED_WITCH_NODES},63903`,
        itemsXml: makeRalakeshItem(variantIdx),
        slotsXml: '<Slot name="Boots" itemId="1"/>',
        socketsXml: '<Socket nodeId="61419" itemId="2"/>',
        skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc"/></Skill>'
      })
      const ralSnap = await runtime.call('loadBuildXml', { xml: ralXml, autoSelectMainSkill: true })
      assert.ok((ralSnap.metrics.allocatedKeystones || []).includes('Inner Conviction'), `变体 ${variantIdx} 应激活 Inner Conviction`)
      const boots = (ralSnap.slots || []).find(s => s.slotName === 'Boots')
      const countAsLines = (boots?.mods || []).filter(m => /Count as having maximum number of /i.test(m))
      assert.deepEqual(countAsLines, [expectedLine], `变体 ${variantIdx} 仅应导出当前选中变体词缀，禁止泄露未选变体`)
      const sc = inferSmartConfig(ralSnap, { scenario: 'pinnacle', hasSavedConfig: false })
      assert.equal(sc.configOverrides.useFrenzyCharges, expectedFrenzy, `Inner Conviction + 拉拉克丝变体 ${variantIdx} 的狂怒球推导不符合预期`)
    }

    // -----------------------------------------------------------------------
    // Case L (P1-B): Dual keystones Ancestral Bond (41970) + Voracious Flame (63903)
    // -----------------------------------------------------------------------
    const DUAL_KEYSTONE_TEMPLAR_NODES = '1006,1105,1203,4184,4367,4397,5743,6230,6764,6770,6967,7092,7388,7444,7688,7938,7960,9261,9386,10490,11420,12246,12783,12888,13009,13714,14057,14151,14665,14870,14936,15081,15117,15405,16167,16775,16954,17735,19144,19919,20142,20528,20987,21958,22062,22472,22637,22893,24472,25651,26196,26270,26608,26714,26740,26960,27323,27564,28330,28475,29061,29993,30225,30733,31683,31875,32431,33479,33631,33740,33779,34171,34434,34723,35503,36121,36452,36634,36678,36881,37078,38921,39841,40510,41472,41970,43061,44184,44562,44797,44948,45317,45366,45558,46578,46842,46904,46910,47251,49178,49254,51108,52502,53042,55485,55647,55743,55906,56158,56716,57167,57362,58210,58218,58402,60398,60472,61419,62970,63398,63447,63903,63965,63976,64210,65034'
    for (const [skillName, withTotem, expectedRe] of [
      ['Fireball', false, /先祖魂约|Ancestral Bond/],
      ['Righteous Fire', false, /先祖魂约|Ancestral Bond/],
      ['Arc', true, /吞噬烈焰|Voracious Flame/]
    ]) {
      const dualSkillsXml = withTotem
        ? `<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="${skillName}"/><Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/></Skill>`
        : `<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="${skillName}"/></Skill>`
      const dualXml = buildTestXml({
        className: 'Templar',
        ascendClassName: 'Hierophant',
        classId: 5,
        ascendClassId: 2,
        nodes: DUAL_KEYSTONE_TEMPLAR_NODES,
        skillsXml: dualSkillsXml
      })
      const dualSnap = await runtime.call('loadBuildXml', { xml: dualXml, autoSelectMainSkill: true })
      assert.ok((dualSnap.metrics.allocatedKeystones || []).includes('Ancestral Bond'))
      assert.ok((dualSnap.metrics.allocatedKeystones || []).includes('Voracious Flame'))
      assert.equal(Math.round(dualSnap.metrics.primaryDps), 0)
      const diag = runDiagnostics(dualSnap, { scenario: 'pinnacle' })
      const blocker = (diag.healthModel?.blockers || []).find(b => b.code === 'NO_EFFECTIVE_DPS')
      assert.ok(blocker, `${skillName} 双基石应触发 NO_EFFECTIVE_DPS`)
      assert.match(blocker.detail, expectedRe, `双基石下 ${skillName}(totem=${withTotem}) 归因错误：${blocker.detail}`)
    }

    // P1 (Round 3): Same socket group mixing self-cast Fireball + unrelated active Decoy Totem
    // must report mainSkillIsProxy=false and blame Ancestral Bond, whereas Fireball + Spell Totem reports mainSkillIsProxy=true.
    const mixedDecoyXml = buildTestXml({
      className: 'Templar',
      ascendClassName: 'Hierophant',
      classId: 5,
      ascendClassId: 2,
      nodes: DUAL_KEYSTONE_TEMPLAR_NODES,
      skillsXml: '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball"/><Gem enabled="true" level="20" quality="20" nameSpec="Decoy Totem"/></Skill>'
    })
    const mixedDecoySnap = await runtime.call('loadBuildXml', { xml: mixedDecoyXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(mixedDecoySnap.summary.mainSkillName, 'Fireball')
    assert.equal(mixedDecoySnap.metrics.mainSkillIsProxy, false, '自施 Fireball 同组混插 Decoy Totem 不应判定为代理施放')
    assert.equal(mixedDecoySnap.metrics.isTotemSkill, false)
    const mixedDecoyBlocker = (runDiagnostics(mixedDecoySnap, { scenario: 'pinnacle' }).healthModel?.blockers || []).find(b => b.code === 'NO_EFFECTIVE_DPS')
    assert.ok(mixedDecoyBlocker)
    assert.match(mixedDecoyBlocker.detail, /先祖魂约|Ancestral Bond/, '同组混插 Decoy Totem 时自施 Fireball 应归因先祖魂约')
    assert.doesNotMatch(mixedDecoyBlocker.detail, /吞噬烈焰|Voracious Flame/)

    const fireballTotemXml = buildTestXml({
      className: 'Templar',
      ascendClassName: 'Hierophant',
      classId: 5,
      ascendClassId: 2,
      nodes: DUAL_KEYSTONE_TEMPLAR_NODES,
      skillsXml: '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball"/><Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/></Skill>'
    })
    const fireballTotemSnap = await runtime.call('loadBuildXml', { xml: fireballTotemXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(fireballTotemSnap.metrics.mainSkillIsProxy, true, 'Fireball + Spell Totem 应识别为代理施放')
    assert.equal(fireballTotemSnap.metrics.isTotemSkill, true)
    assert.ok(fireballTotemSnap.metrics.primaryDps > 0, '双基石下 Fireball + Spell Totem 应正常造成火焰图腾伤害')

    // -----------------------------------------------------------------------
    // Case M (P2 Round 3): optimizeWatchersEye filters unselected variant mods
    // -----------------------------------------------------------------------
    const weVariantXml = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      itemsXml: [
        '<Item id="1">',
        'Rarity: UNIQUE',
        "Watcher's Eye",
        'Prismatic Jewel',
        'Variant: Wrath Extra',
        'Variant: Wrath Pen',
        'Selected Variant: 1',
        'Limited to: 1',
        'Implicits: 0',
        '5% increased maximum Life',
        '5% increased maximum Energy Shield',
        '5% increased maximum Mana',
        '{variant:1}Gain 15% of Physical Damage as Extra Lightning Damage while affected by Wrath',
        '{variant:2}Damage Penetrates 12% Lightning Resistance while affected by Wrath',
        '</Item>'
      ].join('\n'),
      socketsXml: '<Socket nodeId="61419" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc"/></Skill>',
        '<Skill enabled="true" slot="Helmet"><Gem enabled="true" level="20" quality="0" nameSpec="Wrath"/></Skill>'
      ].join('\n')
    })
    await runtime.call('loadBuildXml', { xml: weVariantXml, autoSelectMainSkill: true })
    const weOpt = await runtime.call('optimizeWatchersEye', { objective: 'balanced', maxCombos: 3 })
    const curWeMods = weOpt?.currentWatchersEye?.mods || []
    assert.ok(
      curWeMods.some(line => /Gain 15% of Physical Damage as Extra Lightning Damage while affected by Wrath/i.test(line)),
      `optimizeWatchersEye 应保留已选变体词缀，实际=${JSON.stringify(curWeMods)}`
    )
    assert.equal(
      curWeMods.some(line => /Damage Penetrates 12% Lightning Resistance while affected by Wrath/i.test(line)),
      false,
      `optimizeWatchersEye 禁止泄露未选变体词缀，实际=${JSON.stringify(curWeMods)}`
    )
  } finally {
    runtime.dispose()
  }
})
