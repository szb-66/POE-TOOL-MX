import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { createApproximateStatIndex } from '../electron/modules/localization/approximateStat.js'

const catalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const makeDat = (table, id, field, en, cn = '', tw = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha256(en)
})
const makeStat = (id, en, cn, tw = '', variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: sha256(en),
  stats: { ids: [id], variants }
})

const LEGACY_OF_THE_ROSE_TEXT = [
  '物品类别: 战杖',
  '稀 有 度: 传奇',
  '玫瑰遗产',
  '审判长杖',
  '--------',
  '战杖',
  '品质: +20% (augmented)',
  '物理伤害: 272-508 (augmented)',
  '攻击暴击率: 8.00%',
  '每秒攻击次数: 1.30',
  '武器范围：1.3 米',
  '--------',
  '需求:',
  '等级: 70',
  '力量: 113',
  '敏捷: 68',
  '智慧: 155',
  '--------',
  '插槽: B W R R B W ',
  '--------',
  '物品等级: 85',
  '--------',
  '{ 基底属性 }',
  '+25% 攻击伤害格挡几率',
  '--------',
  '{ 传奇属性 }',
  '获得 20 级\u200b召唤塑界者的记忆',
  '获得 20 级 \u200b塑界者的毁灭(...)，由塑界者的记忆使用 — 数值不可调整',
  '{ 传奇属性 — 伤害, 物理, 攻击 }',
  '物理伤害提高 211(200-300)%',
  '{ 传奇属性 — 施法, 速度 }',
  '施法速度加快 25(25-40)%',
  '{ 传奇属性 — 施法, 宝石 }',
  '所有法术主动技能石等级 +5(3-5)',
  '{ 传奇属性 }',
  '未召唤塑界者的记忆时，',
  '总共消耗 200 能量护盾后获得 1 铭记',
  '{ 传奇属性 }',
  '最多 10 铭记 — 数值不可调整',
  '{ 传奇属性 — 防御, 能量护盾 }',
  '异能魔力 — 数值不可调整',
  '（技能消耗魔力时，优先使用能量护盾代替魔力消耗。能量护盾从生命护盾变为魔力护盾。能量护盾充能率总降 50%）',
  '--------',
  '我们共享关于你母亲的记忆，',
  '那是关于玫瑰、关于秋天的记忆。',
  '有一天，我也将成为一段记忆，',
  '但我永远不会离开你身边。',
  ''
].join('\r\n')

const SKILL_GEM_MULTI_LINE_TEXT = [
  '物品类别: 技能宝石',
  '稀 有 度: 宝石',
  '冰霜新星',
  '--------',
  '法术, 范围效果, 冰霜, 瓦尔',
  '等级: 20 (最大)',
  '魔力消耗: 24',
  '施放时间: 0.70 秒',
  '暴击率: 6.00%',
  '伤害效用: 120%',
  '--------',
  '需求:',
  '等级: 70',
  '智慧: 155',
  '--------',
  '向四周释放一道寒冰波纹，对周围敌人造成伤害。',
  '--------',
  '造成 650 到 975 基础冰霜伤害',
  '基础半径为 2.6 米',
  '每 1% 品质提供 +0.02 米基础半径',
  '对被冰缓的敌人暴击几率提高 20%',
  '--------',
  '额外效果：',
  '灵魂消耗: 30',
  '可储存次数: 1',
  '灵魂获取限制: 4 秒',
  '连续释放 4 次冰霜新星',
  '--------',
  '已腐化',
  ''
].join('\r\n')

function buildLargeCorpusEntries() {
  const entries = [
    makeDat('words', 'hash:legacy-rose', 'Text2', 'Legacy of the Rose', '玫瑰遗产', '玫瑰的傳承'),
    makeDat('baseitemtypes', 'Metadata/Items/Weapons/TwoHandWeapons/Staves/Staff13', 'Name', 'Judgement Staff', '审判长杖', '審判長杖'),
    makeDat('baseitemtypes', 'Metadata/Items/Gems/SkillGemIceNova', 'Name', 'Ice Nova', '冰霜新星', '冰霜新星'),
    makeDat(
      'remindertext',
      'ReminderTextEldritchBattery',
      'Text',
      '(Spend Energy Shield before Mana for Costs of Skills. Energy Shield protects Mana instead of Life. 50% less Energy Shield Recharge Rate)',
      '（技能消耗魔力时，优先使用能量护盾代替魔力消耗。能量护盾从生命护盾变为魔力护盾。能量护盾充能率总降 50%）',
      '（技能消耗魔力時，優先使用能量護盾代替魔力消耗。）'
    ),
    makeDat(
      'flavourtext',
      'UniqueStaffLegacyOfTheRose',
      'Text',
      'We shared a memory of your mother,\na memory of roses, of autumn.\nOne day, I will be but a memory as well,\nbut I will never leave your side.',
      '我们共享关于你母亲的记忆，\n那是关于玫瑰、关于秋天的记忆。\n有一天，我也将成为一段记忆，\n但我永远不会离开你身边。',
      ''
    ),
    makeStat('base_block_%', '{0:+d}% Chance to Block Attack Damage', '{0:+d}% 攻击伤害格挡几率', '{0:+d}% 攻擊傷害格擋機率'),
    makeStat('local_physical_damage_+%', '{0}% increased Physical Damage', '物理伤害提高 {0}%', '增加 {0}% 物理傷害'),
    makeStat('base_cast_speed_+%', '{0}% increased Cast Speed', '施法速度加快 {0}%', '增加 {0}% 施放速度'),
    makeStat('spell_skill_gem_level_+', '{0:+d} to Level of all Spell Skill Gems', '所有法术主动技能石等级 {0:+d}', '所有法術技能寶石等級 {0:+d}'),
    makeStat(
      'gain_celestial_charge_per_X_spent_es',
      'Gain 1 Remembrance when you spend a total of {0} Energy\nShield with no Shaper Memory Summoned',
      '未召唤塑界者的记忆时，\n总共消耗 {0} 能量护盾后获得 1 铭记',
      '在沒有召喚塑界者記憶的情況下，當你共計消耗 {0} 能量\n護盾後，便獲得 1 層回想'
    ),
    makeStat('maximum_celestial_charges', 'Maximum {0} Remembrance', '最多 {0} 铭记', '最多 {0} 層回想'),
    makeStat('keystone_eldritch_battery', 'Eldritch Battery', '异能魔力', '異能魔力', [{ condition: '1', handlers: '', placeholders: [] }])
  ]

  // 10,000+ 条物品词缀：验证 createLocalizationDictionary 预建近似索引，首/次 resolve 不再在 1.5s 沙箱内懒建超时。
  const topics = ['火焰', '冰霜', '闪电', '混沌', '物理', '护甲', '闪避', '护盾', '生命', '魔力', '暴击', '攻速', '施法', '召唤', '图腾', '陷阱', '地雷', '光环', '诅咒', '药剂']
  const actions = ['击中敌人时附加', '击败敌人后获得', '移动期间额外提高', '格挡成功时回复', '使用位移技能后增加', '受到持续伤害时降低', '满血状态下提升', '低魔状态下获得', '触发暴击后延长', '激活护体时增强']
  const suffixes = ['点基础数值效果', '倍穿透抗性上限', '层充能持续时间', '码影响范围半径', '次额外连锁弹射', '秒冷却回复速度', '点最大护盾回复', '层狂怒球获取几率', '点护甲额外减伤', '秒元素异常免疫']
  for (let i = 0; i < 10000; i += 1) {
    const t1 = topics[i % topics.length]
    const t2 = topics[Math.floor(i / topics.length) % topics.length]
    const act = actions[Math.floor(i / 400) % actions.length]
    const suf = suffixes[i % suffixes.length]
    const en = `Synthetic corpus stat ${i} grants {0} bonus`
    entries.push({
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: `synth_stat_${i}`,
      field: 'variant:0',
      en,
      cn: `${t1}${t2}${act} {0} ${suf}`,
      tw: `${t1}${t2}${act} {0} ${suf}`,
      sourceHash: sha256(en),
      stats: { ids: [`synth_stat_${i}`], variants: [{ condition: '#', handlers: '', placeholders: ['{0}'] }] }
    })
  }

  // 2,000+ 条含空行的多行 dat 条目：回归修复前空行落入 abstractRows.get('') × statGroups 的 O(N²) 退化。
  for (let i = 0; i < 2000; i += 1) {
    const en = `Lore paragraph ${i} line A\n\nLore paragraph ${i} line B\n\nLore paragraph ${i} line C`
    entries.push({
      kind: 'dat',
      table: 'flavourtext',
      id: `synth_lore_${i}`,
      field: 'Text',
      en,
      cn: `背景段落 ${i} 第一行\n\n背景段落 ${i} 第二行\n\n背景段落 ${i} 第三行`,
      tw: '',
      sourceHash: sha256(en)
    })
  }

  return entries
}

test('沙箱大词库下玫瑰遗产首次与二次 resolve 均极速完成且不触发 ERR_SCRIPT_EXECUTION_TIMEOUT，技能宝石多空行无二次方退化', async () => {
  const entries = buildLargeCorpusEntries()
  const { code } = await bundleAnalysisEngine()
  const engine = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })

  const dict = engine.createLocalizationDictionary(entries)

  // 1. 玫瑰遗产首次 resolve（冷态，含 2 条未匹配塑界者技能行、解释行与尾部空行）
  const coldStart = performance.now()
  const coldResolved = dict.resolve(LEGACY_OF_THE_ROSE_TEXT, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  const coldMs = performance.now() - coldStart

  // 2. 玫瑰遗产二次 resolve（热态）
  const warmStart = performance.now()
  const warmResolved = dict.resolve(LEGACY_OF_THE_ROSE_TEXT, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  const warmMs = performance.now() - warmStart

  assert.equal(coldResolved.localized, true)
  assert.equal(warmResolved.text, coldResolved.text)
  assert.ok(coldResolved.text.includes('Item Class: Warstaves'))
  assert.ok(coldResolved.text.includes('Rarity: Unique'))
  assert.ok(coldResolved.text.includes('Legacy of the Rose'))
  assert.ok(coldResolved.text.includes('Judgement Staff'))
  assert.ok(coldResolved.text.includes('+25% Chance to Block Attack Damage'))
  assert.ok(coldResolved.text.includes('211(200-300)% increased Physical Damage'))
  assert.ok(coldResolved.text.includes('25(25-40)% increased Cast Speed'))
  assert.ok(coldResolved.text.includes('+5(3-5) to Level of all Spell Skill Gems'))
  assert.ok(coldResolved.text.includes('Gain 1 Remembrance when you spend a total of 200 Energy'))
  assert.ok(coldResolved.text.includes('Maximum 10 Remembrance'))
  assert.ok(coldResolved.text.includes('Eldritch Battery'))
  assert.deepEqual(coldResolved.unresolvedModifierLines, [
    '获得 20 级召唤塑界者的记忆',
    '获得 20 级 塑界者的毁灭(...)，由塑界者的记忆使用'
  ])
  assert.ok(coldMs < 150, `沙箱大词库下首次 resolve 应远低于 1500ms 且 < 150ms（实测 ${coldMs.toFixed(2)}ms）`)
  assert.ok(warmMs < 50, `沙箱大词库下热态 resolve 应 < 50ms（实测 ${warmMs.toFixed(2)}ms）`)

  // 3. 20+ 行正文置空的中文技能宝石（回归空行在 tradeStatText/convertUnit 的 O(N²) 扫描）
  const gemStart = performance.now()
  const gemResolved = dict.resolve(SKILL_GEM_MULTI_LINE_TEXT, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  const gemMs = performance.now() - gemStart

  assert.equal(gemResolved.localized, true)
  assert.ok(gemResolved.text.includes('Item Class: Skill Gems'))
  assert.ok(gemResolved.text.includes('Ice Nova'))
  assert.ok(gemResolved.text.includes('Corrupted'))
  assert.ok(gemMs < 50, `20+ 空行中文技能宝石大词库 resolve 应 < 50ms（实测 ${gemMs.toFixed(2)}ms）`)
})

test('approximateStat: 懒 charFreq、零 Set 重复 2-gram 去重及繁简近似匹配语义完全等价', () => {
  const entries = [
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'repeat_pattern',
      en: 'Repeating ababab pattern grants {0} bonus',
      cn: 'ababab重复测试效果 {0} 点',
      tw: '',
      sourceHash: 'h_repeat'
    },
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'rampage_immunity',
      en: 'Gain Immunity to Physical Damage for {0} seconds on Rampage',
      cn: '暴走状态时免疫物理伤害 {0} 秒',
      tw: '暴走狀態時免疫物理傷害 {0} 秒',
      sourceHash: 'h_rampage'
    },
    {
      kind: 'stat',
      table: 'stat_descriptions',
      id: 'tw_only_stat',
      en: 'Minions have {0}% increased Chaos Resistance while stationary',
      cn: '',
      tw: '靜止時召喚物增加 {0}% 混沌抗性',
      sourceHash: 'h_tw_only'
    }
  ]

  let simplifyCalls = 0
  const simplify = (value) => {
    simplifyCalls += 1
    return String(value || '')
      .replaceAll('狀態', '状态')
      .replaceAll('時', '时')
      .replaceAll('傷害', '伤害')
      .replaceAll('靜', '静')
      .replaceAll('喚', '唤')
  }

  const index = createApproximateStatIndex({
    entries,
    simplify,
    template: (value) => /\{\d/.test(value) ? { tokens: [{ key: 0 }] } : null
  })

  // 仅对 rawTw 调用 simplify（不冗余调用已简体 rawCn）
  assert.equal(simplifyCalls, 2)

  // 重复 2-gram（ababab 中 ab/ba 多次出现）精确与近似匹配均准确，且不因重复 2-gram 错配无关串
  const repeatHit = index.match('ababab重复测试效用 12 点')
  assert.equal(repeatHit.candidates.length, 1)
  assert.equal(repeatHit.candidates[0].entry.id, 'repeat_pattern')
  assert.equal(repeatHit.candidates[0].values.get(0), '12')

  const repeatFalsePositive = index.match('ababab完全无关的其他词缀 12 点')
  assert.deepEqual(repeatFalsePositive.candidates, [])

  // 繁简近似命中（首次构建懒 charFreq，二次复用 charFreq，两次结果完全一致）
  const firstHit = index.match('暴怒狀態時免疫物理傷害 1.5 秒')
  const secondHit = index.match('暴怒狀態時免疫物理傷害 1.5 秒')
  assert.equal(firstHit.candidates.length, 1)
  assert.equal(firstHit.candidates[0].entry.id, 'rampage_immunity')
  assert.equal(secondHit.candidates.length, 1)
  assert.equal(secondHit.candidates[0].entry.id, 'rampage_immunity')

  // 仅 tw 词条经繁转简建索引后同样支持近似匹配
  const twHit = index.match('静止时召唤生物增加 18% 混沌抗性')
  assert.equal(twHit.candidates.length, 1)
  assert.equal(twHit.candidates[0].entry.id, 'tw_only_stat')
})
