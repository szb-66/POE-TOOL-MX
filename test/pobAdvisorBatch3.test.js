import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import {
  extractRetainableModsForSlot,
  loadCnTradeCatalog,
  loadEnglishTradeCatalog
} from '../electron/modules/pobAdvisor/slotMods.js'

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

// Connected Witch tree reaching outer Large Jewel Socket 7960 (sub-sockets 13170, 9408) and basic socket 6230
const CONNECTED_WITCH_BASE = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12128,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,19732,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63425,63447,63976,64210,64583'

const CAP_RES = {
  fireRes: 75, fireResMax: 75, fireResOverCap: 30,
  coldRes: 75, coldResMax: 75, coldResOverCap: 30,
  lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
  chaosRes: 50, chaosResMax: 75,
  physMaxHit: 18000, fireMaxHit: 40000, coldMaxHit: 40000, lightningMaxHit: 40000, chaosMaxHit: 15000,
  freezeImmune: true, corruptedBloodImmune: true
}

function buildTestXml({
  className = 'Witch',
  ascendClassName = 'Elementalist',
  classId = 3,
  ascendClassId = 2,
  level = 95,
  nodes = CONNECTED_WITCH_BASE,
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
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ===========================================================================
// 1. Curse Limit Overflow (Unit)
// ===========================================================================
test('Batch3-1: diagnostics detects Curse Limit Overflow, deduplicates sources, and exempts Anathema / disabled gems', () => {
  // Overflow: 2 distinct active enemy curses with curseLimit = 1
  const overflowDiag = runDiagnostics({
    summary: { level: 95 },
    metrics: { ...CAP_RES, curseLimit: 1 },
    curseProfile: {
      limit: 1,
      curseLimitIsPowerCharges: false,
      noCurseLimit: false,
      activeCurses: [
        { name: 'Elemental Weakness', isMark: false, source: 'skill' },
        { name: 'Flammability', isMark: false, source: 'item' }
      ]
    },
    slots: [], flasks: [], skills: []
  })
  const overflow = overflowDiag.findings.find(f => f.severity === 'warning' && f.title.includes('敌方诅咒数量超出上限'))
  assert.ok(overflow, '2 个敌方诅咒且上限为 1 必须报诅咒超上限警告')
  assert.match(overflow.title, /2 \/ 1/)
  assert.match(overflow.suggestion, /Whispers of Doom|天语/)

  // Anathema (curseLimit = PowerChargesMax = 6, 4 active curses) -> ZERO false positive
  const anathemaDiag = runDiagnostics({
    summary: { level: 100 },
    metrics: { ...CAP_RES, curseLimit: 6 },
    curseProfile: {
      limit: 6,
      curseLimitIsPowerCharges: true,
      noCurseLimit: false,
      activeCurses: [
        { name: 'Assassin\'s Mark', isMark: true, source: 'skill' },
        { name: 'Conductivity', isMark: false, source: 'skill' },
        { name: 'Elemental Weakness', isMark: false, source: 'skill' },
        { name: 'Punishment', isMark: false, source: 'skill' }
      ]
    },
    slots: [], flasks: [], skills: []
  })
  assert.equal(anathemaDiag.findings.some(f => f.title.includes('诅咒') || f.title.includes('印记')), false, 'Anathema 暴击球诅咒上限内绝不可误报')

  // Fallback JS path: same curse on gem + on-hit ring deduplicated -> 0 warnings; disabled gem ignored
  const dedupDiag = runDiagnostics({
    summary: { level: 95 },
    metrics: { ...CAP_RES, curseLimit: 1 },
    slots: [{ slotName: 'Ring 1', equipped: true, mods: ['Curse Enemies with Despair on Hit'] }],
    flasks: [],
    skills: [
      { index: 1, enabled: true, gems: [{ name: 'Despair', enabled: true }, { name: 'Temporal Chains', enabled: false }] }
    ]
  })
  assert.equal(dedupDiag.findings.some(f => f.title.includes('诅咒')), false, '同名诅咒多来源去重且跳过禁用宝石')
})

// ===========================================================================
// 2. Net Degeneration, Ele/Chaos MaxHit, Freeze & Corrupted Blood Immunity (Unit)
// ===========================================================================
test('Batch3-2: diagnostics flags RF net degen, exempts leech-covered Blood Rage, aggregates Ele/Chaos MaxHit, and emits info-only Freeze/CB checks', () => {
  // 2a. RF negative net life regen -> critical
  const rfNeg = runDiagnostics({
    summary: { level: 92 },
    metrics: { ...CAP_RES, life: 5000, energyShield: 300, netLifeRegen: -240, lifeLeechRate: 0 },
    slots: [], flasks: [],
    skills: [{ index: 1, enabled: true, isMain: true, gems: [{ name: 'Righteous Fire', enabled: true, level: 20, quality: 20 }] }]
  })
  assert.ok(rfNeg.findings.some(f => f.severity === 'critical' && f.title.includes('生命常驻净秒回为负')), '正火重度净掉血应报 critical 预警')

  // 2a-2. Slayer with Blood Rage (netLifeRegen = -45) covered by 1100/s Life Leech -> ZERO false warning
  const slayerBr = runDiagnostics({
    summary: { level: 100 },
    metrics: { ...CAP_RES, life: 4200, energyShield: 80, netLifeRegen: -45, lifeLeechRate: 1138 },
    slots: [], flasks: [],
    skills: [{ index: 1, enabled: true, gems: [{ name: 'Blood Rage', enabled: true, level: 20, quality: 20 }] }]
  })
  assert.equal(slayerBr.findings.some(f => f.title.includes('净秒回为负')), false, '偷取完全覆盖鲜血狂怒的毕业号绝不可误报净掉血')

  // 2b. Lv >= 80 low Ele & Chaos MaxHit -> aggregated into AT MOST 1 finding; CI exempts Chaos MaxHit
  const lowMaxHit = runDiagnostics({
    summary: { level: 94 },
    metrics: {
      ...CAP_RES,
      fireMaxHit: 8500, coldMaxHit: 9200, lightningMaxHit: 7800, chaosMaxHit: 3200
    },
    slots: [], flasks: [], skills: []
  })
  const mhFindings = lowMaxHit.findings.filter(f => f.title.includes('单次最大承伤偏低'))
  assert.equal(mhFindings.length, 1, '元素与混沌最大承伤短板必须聚合为最多 1 条提示')
  assert.match(mhFindings[0].detail, /火焰 8,500/)
  assert.match(mhFindings[0].detail, /混沌承伤偏低：3,200/)

  const ciMaxHit = runDiagnostics({
    summary: { level: 100 },
    metrics: {
      ...CAP_RES,
      chaosInoculation: true, life: 1, energyShield: 7500, chaosRes: 100, chaosResMax: 100,
      chaosMaxHit: 0, chaosMaxHitInfinite: true
    },
    slots: [], flasks: [], skills: []
  })
  assert.equal(ciMaxHit.findings.some(f => f.title.includes('单次最大承伤偏低')), false, 'CI 混沌承伤 math.huge 绝不可误报')

  // 2c. Freeze & CB missing at Lv.95 -> info-only (0 healthScore deduction)
  const noImm = runDiagnostics({
    summary: { level: 95 },
    metrics: { ...CAP_RES, freezeImmune: false, freezeAvoidChance: 0, minimumActionSpeed: 0, corruptedBloodImmune: false },
    slots: [], flasks: [], skills: []
  })
  const freezeInfo = noImm.findings.find(f => f.title.includes('冰冻免疫'))
  const cbInfo = noImm.findings.find(f => f.title.includes('腐化之血'))
  assert.equal(freezeInfo?.severity, 'info')
  assert.match(freezeInfo?.detail || '', /惊海之王/)
  assert.equal(cbInfo?.severity, 'info')

  // Flask Staunching + Arctic Armour -> 0 freeze/CB info, and healthScore is identical (0 deduction for info-only)
  const hasImm = runDiagnostics({
    summary: { level: 95 },
    metrics: { ...CAP_RES, freezeImmune: false, corruptedBloodImmune: false },
    slots: [],
    flasks: [{ slotName: 'Flask 1', baseName: 'Divine Life Flask', quality: 20, mods: ['Grants Immunity to Corrupted Blood for 7 seconds if used while affected by Corrupted Blood'] }],
    skills: [{ index: 1, enabled: true, gems: [{ name: 'Arctic Armour', enabled: true }] }]
  })
  assert.equal(hasImm.findings.some(f => f.title.includes('冰冻免疫') || f.title.includes('腐化之血')), false)
  assert.equal(noImm.healthScore, hasImm.healthScore, '冰冻与腐化之血 info 提醒绝不可扣健康分')
})

// ===========================================================================
// 3. Mageblood Enkindling 60-70% Enchant & 25% Effect Prefix (Unit)
// ===========================================================================
test('Batch3-3: Mageblood permanent Magic Utility Flasks audit flags missing 60-70% enchant or 25% prefix and ignores washed flasks', () => {
  const mbBelt = {
    slotName: 'Belt',
    equipped: true,
    name: 'Mageblood',
    isUnique: true,
    mods: ['Leftmost 4 Magic Utility Flasks constantly apply their Flask Effects to you']
  }

  // All 4 washed properly + 5th unique flask -> 0 warnings
  const washed = runDiagnostics({
    summary: { level: 100 },
    metrics: { ...CAP_RES },
    slots: [mbBelt],
    flasks: [
      { slotName: 'Flask 1', baseName: 'Quicksilver Flask', rarity: 'MAGIC', quality: 0, enchantMods: ['70% increased effect', 'Gains no Charges during Effect'], mods: ['25% increased effect', '25% reduced Duration'] },
      { slotName: 'Flask 2', baseName: 'Granite Flask', rarity: 'MAGIC', quality: 0, implicitMods: ['68% increased effect'], mods: ['25% increased effect', '30% reduced Duration'] },
      { slotName: 'Flask 3', baseName: 'Jade Flask', rarity: 'MAGIC', quality: 0, enchantMods: ['70% increased effect'], mods: ['25% increased effect'] },
      { slotName: 'Flask 4', baseName: 'Amethyst Flask', rarity: 'MAGIC', quality: 0, enchantMods: ['65% increased effect'], mods: ['25% increased effect'] },
      { slotName: 'Flask 5', name: 'Bottled Faith', baseName: 'Sulphur Flask', rarity: 'UNIQUE', isUnique: true, quality: 20, mods: ['Consecrated Ground'] }
    ],
    skills: []
  })
  assert.equal(washed.findings.some(f => f.title.includes('法血常驻药水')), false, '洗满 60-70% 附魔与 25% 效果前缀的法血药水绝不误报')

  // 2 flasks missing enchant or 25% prefix -> 1 aggregated warning
  const unwashed = runDiagnostics({
    summary: { level: 98 },
    metrics: { ...CAP_RES },
    slots: [mbBelt],
    flasks: [
      { slotName: 'Flask 1', baseName: 'Quicksilver Flask', rarity: 'MAGIC', quality: 20, enchantMods: ['70% increased effect'], mods: ['25% increased effect'] },
      { slotName: 'Flask 2', baseName: 'Granite Flask', rarity: 'MAGIC', quality: 20, enchantMods: [], mods: ['55% increased Armour during Effect'] },
      { slotName: 'Flask 3', baseName: 'Jade Flask', rarity: 'MAGIC', quality: 20, enchantMods: ['70% increased effect'], mods: ['52% chance to Avoid being Shocked during Effect'] },
      { slotName: 'Flask 4', baseName: 'Diamond Flask', rarity: 'MAGIC', quality: 20, enchantMods: ['70% increased effect'], mods: ['25% increased effect'] }
    ],
    skills: []
  })
  const mbWarn = unwashed.findings.filter(f => f.title.includes('法血常驻药水'))
  assert.equal(mbWarn.length, 1, '法血未洗满药水应聚合为 1 条建议')
  assert.match(mbWarn[0].title, /2 \/ 4 瓶/)
  assert.match(mbWarn[0].detail, /坚岩药剂.*缺 60%~70% 点燃附魔.*缺 25% 效果前缀/)
  assert.match(mbWarn[0].detail, /翠玉药剂.*缺 25% 效果前缀/)
})

// ===========================================================================
// 4. slotMods 3.30 rare mod mapping improvements (Unit)
// ===========================================================================
test('Batch3-5: slotMods resolves 3.30 singular/plural and bracketed rare mods cleanly', async () => {
  const [intlCat, cnCat] = await Promise.all([loadEnglishTradeCatalog(), loadCnTradeCatalog()])
  const slot = {
    slotName: 'Gloves',
    equipped: true,
    itemType: 'Gloves',
    raw: [
      'Rarity: RARE',
      'Test Gloves',
      'Slink Gloves',
      'Implicits: 1',
      'Non-Vaal Strike Skills target 2 additional nearby Enemies',
      'Has 1 Abyssal Socket',
      'Projectiles Pierce an additional Target',
      '12% chance to gain [Onslaught] for 4 seconds on Kill'
    ].join('\n')
  }
  const mods = extractRetainableModsForSlot(intlCat, slot, 'Gloves', cnCat, { serverId: 'intl' })
  assert.equal(mods.length, 4)
  for (const mod of mods) {
    assert.equal(mod.queryable, true, `词缀应成功映射为可查词缀: ${mod.textEn}`)
  }
})

// ===========================================================================
// 5. Live Headless PoB 3.30 Integration Tests (All 5 Batch 3 Deliverables)
// ===========================================================================
test('live Headless PoB 3.30 integration: Anathema vs curse overflow, Freeze/CB immunities, Darkness Enthroned, Empty Socket, Cluster Loop vs 35% Effect Exempt, and %Strength PROBE_MODS', { timeout: 180_000 }, async t => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB Batch 3 集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    // -----------------------------------------------------------------------
    // Case A: Curse Overflow (2 curses, limit 1) vs Anathema (3 curses, PowerChargesMax >= 3)
    // -----------------------------------------------------------------------
    const curseOverflowXml = buildTestXml({
      itemsXml: [
        '<Item id="1">\nRarity: RARE\nCurse Ring\nTwo-Stone Ring\nImplicits: 0\nCurse Enemies with Flammability on Hit\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Ring 1" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>',
        '<Skill enabled="true" slot="Helmet"><Gem enabled="true" level="20" quality="20" nameSpec="Elemental Weakness" skillId="ElementalWeakness"/></Skill>'
      ].join('\n')
    })
    const coSnap = await runtime.call('loadBuildXml', { xml: curseOverflowXml, mainSocketGroup: 1 })
    assert.equal(coSnap.curseProfile.limit, 1)
    assert.equal(coSnap.curseProfile.activeCurses.length, 2, '应合并识别主动宝石与击中诅咒戒指共 2 个敌方诅咒')
    const coDiag = runDiagnostics(coSnap)
    assert.ok(coDiag.findings.some(f => f.severity === 'warning' && f.title.includes('敌方诅咒数量超出上限')))

    const anathemaXml = buildTestXml({
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nAnathema\nMoonstone Ring\nImplicits: 0\n+35 to Intelligence\nYour Curse Limit is equal to your maximum Power Charges\n</Item>',
        '<Item id="2">\nRarity: UNIQUE\nSoul Mantle\nSpidersilk Robe\nImplicits: 0\nInflicts a random Hex on you when your Totems die\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Ring 1" itemId="1"/><Slot name="Body Armour" itemId="2"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Weapon 1"><Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/></Skill>',
        '<Skill enabled="true" slot="Helmet">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Elemental Weakness" skillId="ElementalWeakness"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Conductivity" skillId="Conductivity"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Punishment" skillId="Punishment"/>',
        '</Skill>'
      ].join('\n')
    })
    const anaSnap = await runtime.call('loadBuildXml', { xml: anathemaXml, mainSocketGroup: 1 })
    assert.equal(anaSnap.curseProfile.curseLimitIsPowerCharges, true, 'Anathema 应标记 curseLimitIsPowerCharges=true')
    assert.ok(anaSnap.curseProfile.limit >= 3, `Anathema 诅咒上限应 >= 3，实得 ${anaSnap.curseProfile.limit}`)
    const anaDiag = runDiagnostics(anaSnap)
    assert.equal(anaDiag.findings.some(f => f.title.includes('敌方诅咒数量超出上限')), false, 'Anathema 下 3 个诅咒绝不可误报超上限')

    // -----------------------------------------------------------------------
    // Case B: Freeze Immunity (Arctic Armour / Stormshroud + 100% Avoid Shock / Action Speed) & CB Immunity
    // -----------------------------------------------------------------------
    const immXml = buildTestXml({
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nStormshroud\nViridian Jewel\nImplicits: 0\nModifiers to Chance to Avoid being Shocked apply to all Elemental Ailments\n</Item>',
        '<Item id="2">\nRarity: RARE\nAvoid Boots\nSorcerer Boots\nImplicits: 1\nCorrupted Blood cannot be inflicted on you\n100% chance to Avoid being Shocked\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Jewel 6230" itemId="1"/><Slot name="Boots" itemId="2"/>',
      socketsXml: '<Socket nodeId="6230" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/></Skill>'
    })
    const immSnap = await runtime.call('loadBuildXml', { xml: immXml, mainSocketGroup: 1 })
    assert.equal(immSnap.metrics.freezeImmune, true, 'Stormshroud + 100% Avoid Shock 应被 PoB 实算为免疫冰冻')
    assert.equal(immSnap.metrics.freezeAvoidChance, 100)
    assert.equal(immSnap.metrics.corruptedBloodImmune, true, 'CB 免疫词缀应被 PoB 实算为 corruptedBloodImmune=true')
    const immDiag = runDiagnostics(immSnap)
    assert.equal(immDiag.findings.some(f => f.title.includes('冰冻免疫') || f.title.includes('腐化之血')), false)

    const arcticXml = buildTestXml({
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/></Skill>',
        '<Skill enabled="true" slot="Helmet"><Gem enabled="true" level="20" quality="20" nameSpec="Arctic Armour" skillId="ArcticArmour"/></Skill>'
      ].join('\n')
    })
    const arcticSnap = await runtime.call('loadBuildXml', { xml: arcticXml, mainSocketGroup: 1 })
    assert.equal(arcticSnap.metrics.freezeImmune, true, '开启极地装甲 Arctic Armour 应免疫冰冻')

    // -----------------------------------------------------------------------
    // Case C: Darkness Enthroned (2 filled Abyssal Sockets -> 0 empty) vs Empty Tree Socket
    // -----------------------------------------------------------------------
    const deXml = buildTestXml({
      nodes: CONNECTED_WITCH_BASE,
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nDarkness Enthroned\nStygian Vise\nImplicits: 1\nHas 1 Abyssal Socket\nHas 1 Abyssal Socket\n100% increased Effect of Socketed Abyss Jewels\n</Item>',
        '<Item id="2">\nRarity: RARE\nAbyss A\nGhastly Eye Jewel\nImplicits: 0\n+30 to maximum Life\n</Item>',
        '<Item id="3">\nRarity: RARE\nAbyss B\nGhastly Eye Jewel\nImplicits: 0\n+30 to maximum Life\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Belt" itemId="1"/><Slot name="Belt Abyssal Socket 1" itemId="2"/><Slot name="Belt Abyssal Socket 2" itemId="3"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/></Skill>'
    })
    const deSnap = await runtime.call('loadBuildXml', { xml: deXml, mainSocketGroup: 1 })
    assert.equal(deSnap.jewelAudit.emptySockets.some(s => s.kind === 'abyssal'), false, '已插满 2 颗深渊珠宝的黑暗宝座绝不可误报空深渊孔')
    assert.ok(deSnap.jewelAudit.emptySockets.some(s => s.nodeId === 6230), '已点亮但未插珠宝的天赋珠宝孔 6230 必须检出')
    const deDiag = runDiagnostics(deSnap)
    assert.ok(deDiag.findings.some(f => f.severity === 'warning' && f.title.includes('空置珠宝孔')))

    // Darkness Enthroned with only 1 Abyssal Jewel socketed -> MUST detect the 1 empty Belt Abyssal Socket 2
    const deHalfXml = buildTestXml({
      nodes: '',
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nDarkness Enthroned\nStygian Vise\nImplicits: 1\nHas 1 Abyssal Socket\nHas 1 Abyssal Socket\n100% increased Effect of Socketed Abyss Jewels\n</Item>',
        '<Item id="2">\nRarity: RARE\nAbyss A\nGhastly Eye Jewel\nImplicits: 0\n+30 to maximum Life\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Belt" itemId="1"/><Slot name="Belt Abyssal Socket 1" itemId="2"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/></Skill>'
    })
    const deHalfSnap = await runtime.call('loadBuildXml', { xml: deHalfXml, mainSocketGroup: 1 })
    assert.equal(deHalfSnap.jewelAudit.emptySockets.filter(s => s.kind === 'abyssal').length, 1, '黑暗宝座缺少第 2 颗深渊珠宝应检出 1 个空深渊孔')

    // -----------------------------------------------------------------------
    // Case D: 8-Passive Closed-Loop Large Cluster Jewel (Redundant Smalls Detected)
    //         vs Optimal Open 8-Passive Cluster (0 Redundant)
    //         vs 12-Passive 35% Increased Effect Cluster (Exempt, 0 Redundant)
    // -----------------------------------------------------------------------
    // At socket 7960, Large Cluster nodeId base is 65568 (idx 0 entrance, 65570 notable, 65578 notable, sub-sockets 13170/9408, back smalls 65573/65574/65575 etc.)
    const allCluster12 = Array.from({ length: 12 }, (_, i) => 65568 + i).join(',')
    const closed8ClusterXml = buildTestXml({
      nodes: `${CONNECTED_WITCH_BASE},${allCluster12}`,
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Closed Loop Cluster',
        'Large Cluster Jewel',
        'Item Level: 84',
        'Implicits: 3',
        '{crafted}Adds 8 Passive Skills',
        '{crafted}2 Added Passive Skills are Jewel Sockets',
        '{crafted}Added Small Passive Skills grant: 12% increased Fire Damage',
        '1 Added Passive Skill is Burning Bright',
        '1 Added Passive Skill is Prismatic Heart',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Jewel 7960" itemId="1"/>',
      socketsXml: '<Socket nodeId="7960" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>'
    })
    const closedSnap = await runtime.call('loadBuildXml', { xml: closed8ClusterXml, mainSocketGroup: 1 })
    assert.equal(closedSnap.jewelAudit.redundantClusters.length, 1, '8 天赋闭合星团必须检出冗余背面过路小点')
    assert.equal(closedSnap.jewelAudit.redundantClusters[0].savedPoints, 1, `2 大点 8 天赋闭合星团背面应精确可省 1 点，实得 ${closedSnap.jewelAudit.redundantClusters[0].savedPoints}`)
    const closedDiag = runDiagnostics(closedSnap)
    assert.ok(closedDiag.findings.some(f => f.severity === 'warning' && f.title.includes('星团珠宝存在') && f.title.includes('冗余过路小点')))

    // Optimal 8-passive pathing (only entrance 65568 + notables 65570 & 65578 + sub-sockets 13170 & 9408, back open!)
    const optimal8ClusterXml = buildTestXml({
      nodes: `${CONNECTED_WITCH_BASE},65568,65570,65578`,
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Optimal Cluster',
        'Large Cluster Jewel',
        'Item Level: 84',
        'Implicits: 3',
        '{crafted}Adds 8 Passive Skills',
        '{crafted}2 Added Passive Skills are Jewel Sockets',
        '{crafted}Added Small Passive Skills grant: 12% increased Fire Damage',
        '1 Added Passive Skill is Burning Bright',
        '1 Added Passive Skill is Prismatic Heart',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Jewel 7960" itemId="1"/>',
      socketsXml: '<Socket nodeId="7960" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>'
    })
    const optSnap = await runtime.call('loadBuildXml', { xml: optimal8ClusterXml, mainSocketGroup: 1 })
    assert.equal(optSnap.jewelAudit.redundantClusters.length, 0, '未闭合的最优 8 天赋星团绝不可误报浪费')

    // 12-passive Large Cluster Jewel with 35% increased Effect of Small Passive Skills (ALL 12 allocated -> EXEMPT!)
    const inc35ClusterXml = buildTestXml({
      nodes: `${CONNECTED_WITCH_BASE},${allCluster12}`,
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Stacking Cluster',
        'Large Cluster Jewel',
        'Item Level: 84',
        'Implicits: 3',
        '{crafted}Adds 12 Passive Skills',
        '{crafted}2 Added Passive Skills are Jewel Sockets',
        '{crafted}Added Small Passive Skills grant: 12% increased Fire Damage',
        'Added Small Passive Skills have 35% increased Effect',
        'Added Small Passive Skills also grant: +8 to Strength',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Jewel 7960" itemId="1"/>',
      socketsXml: '<Socket nodeId="7960" itemId="1"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/></Skill>'
    })
    const inc35Snap = await runtime.call('loadBuildXml', { xml: inc35ClusterXml, mainSocketGroup: 1 })
    assert.equal(inc35Snap.jewelAudit.redundantClusters.length, 0, '35% 小点效果 12 天赋星团必须豁免，绝不可误报浪费')

    // -----------------------------------------------------------------------
    // Case E: Specialized PROBE_MODS (%Strength on Str-stacker Amulet/Belt, Poison Faster on Boots)
    // -----------------------------------------------------------------------
    const strStackXml = buildTestXml({
      className: 'Marauder',
      ascendClassName: 'Juggernaut',
      classId: 1,
      ascendClassId: 1,
      nodes: '',
      itemsXml: [
        '<Item id="1">\nRarity: RARE\nPower Wand\nImbued Wand\nImplicits: 0\n20% increased Attack Speed\n</Item>',
        '<Item id="2">\nRarity: UNIQUE\nReplica Alberon\'s Warpath\nSoldier Boots\nImplicits: 0\n+1000 to Strength\n18% increased Strength\nAdds 1 to 80 Chaos Damage to Attacks per 80 Strength\nCannot deal Non-Chaos Damage\n</Item>',
        '<Item id="3">\nRarity: RARE\nPlain Amulet\nAmber Amulet\nImplicits: 0\n+30 to Strength\n</Item>',
        '<Item id="4">\nRarity: RARE\nPlain Belt\nHeavy Belt\nImplicits: 0\n+30 to Strength\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/><Slot name="Boots" itemId="2"/><Slot name="Amulet" itemId="3"/><Slot name="Belt" itemId="4"/>',
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Kinetic Blast" skillId="KineticBlast"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: strStackXml, mainSocketGroup: 1 })
    const strWeights = await runtime.call('computeSlotStatWeights', { slots: ['Amulet', 'Belt'], objective: 'dps' })
    for (const s of strWeights.slots || []) {
      const pctStr = (s.statWeights || []).find(w => w.id === 'explicit.stat_734614379')
      const pctAttr = (s.statWeights || []).find(w => w.id === 'explicit.stat_3143208761')
      assert.ok(pctStr && pctStr.gainScore > 4, `力量堆叠 BD ${s.slotName} 必须命中高权重 %Strength 探针，实得 ${pctStr?.gainScore}`)
      assert.ok(pctAttr && pctAttr.gainScore > 4, `力量堆叠 BD ${s.slotName} 必须命中高权重 %Attributes 探针，实得 ${pctAttr?.gainScore}`)
    }

    const igniteXml = buildTestXml({
      nodes: '',
      itemsXml: [
        '<Item id="1">\nRarity: RARE\nIgnite Wand\nImbued Wand\nImplicits: 0\n100% chance to Ignite\n50% increased Fire Damage\n</Item>',
        '<Item id="2">\nRarity: RARE\nPlain Boots\nSorcerer Boots\nImplicits: 0\n+50 to maximum Life\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/><Slot name="Boots" itemId="2"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Deadly Ailments" skillId="SupportDeadlyAilments"/>',
        '</Skill>'
      ].join('\n')
    })
    await runtime.call('loadBuildXml', { xml: igniteXml, mainSocketGroup: 1 })
    const igniteWeights = await runtime.call('computeSlotStatWeights', { slots: ['Boots'], objective: 'dps' })
    const bootsWeights = igniteWeights.slots[0]?.statWeights || []
    assert.ok(bootsWeights.some(w => w.id === 'explicit.stat_2443492284' && w.gainScore > 5), '点燃流鞋子应命中点燃伤害加速探针')
    assert.ok(bootsWeights.some(w => w.id === 'explicit.stat_538241406' && w.gainScore > 4), '点燃流鞋子应命中伤害异常加速探针')
  } finally {
    runtime.dispose()
  }
})
