import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createApproximateStatIndex, editDistance, statSkeleton } from '../electron/modules/localization/approximateStat.js'
import { resolveUniqueCatalogBaseType } from '../electron/modules/priceCheck/query/identity.js'

// 系统性兜底：显示前缀底材、客户端文本漂移（繁体残留/近义译名）与未识别词缀降级，不再逐条补丁。
const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))
const hash = (text) => createHash('sha256').update(text).digest('hex')
const dat = (table, id, field, en, cn, tw = '') => ({ kind: 'dat', table, id, field, en, cn, tw, sourceHash: hash(en) })
const stat = (id, field, en, cn, tw = '', variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id, field, en, cn, tw, sourceHash: hash(en), stats: { ids: [id], variants }
})

function createFixture(entries) {
  const requests = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) { requests.push({ league, query }); return { id: 'robust', total: 0, result: [] } },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, requests }
}

test('传奇第二行底材带“忆境”显示前缀时按官方底材查询并标记忆境', async () => {
  const entries = [
    dat('words', 'hash:circle', 'Text', 'Circle of Ambition', '雄心轮环', '野心之環'),
    dat('baseitemtypes', 'Metadata/Items/Rings/Ring12', 'Name', 'Prismatic Ring', '三相戒指', '三相戒指'),
    dat('clientstrings', 'SynthesisedItem', 'Text', 'Synthesised {0}', '忆境 {0}', '追憶之 {0}'),
    stat('all_resistances_+%', 'variant:0', '{0:+d}% to all Elemental Resistances', '{0:+d}% 所有元素抗性', '{0:+d}% 全部元素抗性')
  ]
  const text = `物品类别: 戒指
稀 有 度: 传奇
雄心轮环
忆境 三相戒指
--------
物品等级: 93
--------
{ 传奇属性— 元素,抗性 }
+17(10-20)% 所有元素抗性
--------
忆境物品`
  const { service, requests } = createFixture(entries)
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(result.model.identity.name, 'Circle of Ambition')
  assert.equal(result.model.identity.type, 'Prismatic Ring')
  assert.equal(result.model.facts.synthesised, true)
  assert.equal(requests[0].query.query.type, 'Prismatic Ring')
})

test('解析器剥离稀有/传奇底材的显示前缀，地图底材不受影响', () => {
  const rare = parseItemInfo('物品类别: 戒指\n稀 有 度: 稀有\n厄运 之环\n忆境 三相戒指\n--------\n物品等级: 80\n')
  assert.equal(rare.baseName, '三相戒指')
  assert.ok(rare.influences.includes('synthesised'))
  const english = parseItemInfo('Item Class: Rings\nRarity: Unique\nCircle of Ambition\nSynthesised Prismatic Ring\n--------\nItem Level: 93\n')
  assert.equal(english.baseName, 'Prismatic Ring')
})

test('传奇名在目录中唯一时纠正漂移的底材，名称不唯一时保持原样', () => {
  const unique = { rarity: '传奇', name: 'Circle of Ambition' }
  assert.equal(resolveUniqueCatalogBaseType(unique, catalog, 'Synthesised Prismatic Ring'), 'Prismatic Ring')
  assert.equal(resolveUniqueCatalogBaseType(unique, catalog, 'Prismatic Ring'), 'Prismatic Ring')
  assert.equal(resolveUniqueCatalogBaseType({ rarity: '稀有', name: 'Circle of Ambition' }, catalog, 'Weird Ring'), 'Weird Ring')
  assert.equal(resolveUniqueCatalogBaseType({ rarity: '传奇', name: '不存在的传奇' }, catalog, 'Weird Ring'), 'Weird Ring')
})

test('客户端繁体残留且译名漂移的传奇词缀（暴怒狀態 ↔ 暴走状态）通过近似匹配识别', async () => {
  const variants = [
    { condition: '1000', handlers: 'milliseconds_to_seconds 1', placeholders: ['{0}'] },
    { condition: '#', handlers: 'milliseconds_to_seconds 1', placeholders: ['{0}'] }
  ]
  const entries = [
    dat('words', 'hash:null-and-void', 'Text', 'Null and Void', '虚空', '虛空'),
    dat('baseitemtypes', 'Metadata/Items/Armours/Gloves/GlovesStrInt5', 'Name', 'Legion Gloves', '军团手套', '軍團手套'),
    stat('gain_physical_damage_immunity_on_rampage_threshold_ms', 'variant:0', 'Gain Immunity to Physical Damage for {0} second on Rampage', '暴走状态时免疫物理伤害 {0} 秒', '', variants),
    stat('gain_physical_damage_immunity_on_rampage_threshold_ms', 'variant:1', 'Gain Immunity to Physical Damage for {0} seconds on Rampage', '暴走状态时免疫物理伤害 {0} 秒', '', variants),
    stat('additional_strength', 'variant:0', '{0:+d} to Strength', '{0:+d} 力量', '{0:+d} 力量')
  ]
  const text = `物品类别: 手套
稀 有 度: 传奇
虚空
军团手套
--------
物品等级: 84
--------
{ 传奇属性 }
暴怒狀態時免疫物理傷害 1.5 秒
{ 传奇属性— 能力 }
+22(20-30) 力量`
  const { service, requests } = createFixture(entries)
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(result.model.identity.name, 'Null and Void')
  assert.deepEqual(result.model.unknownStats, [])
  const immunity = result.model.stats.find((item) => item.id === 'explicit.stat_3100457893')
  assert.ok(immunity, '近似匹配应命中官方过滤项')
  assert.deepEqual(immunity.values, [1.5])
  assert.equal(requests.length, 1)
})

test('词缀块内完全未知的行只跳过该条件并进入 unknownStats，查询继续', async () => {
  const entries = [
    dat('words', 'hash:null-and-void', 'Text', 'Null and Void', '虚空', '虛空'),
    dat('baseitemtypes', 'Metadata/Items/Armours/Gloves/GlovesStrInt5', 'Name', 'Legion Gloves', '军团手套', '軍團手套'),
    stat('additional_strength', 'variant:0', '{0:+d} to Strength', '{0:+d} 力量', '{0:+d} 力量')
  ]
  const text = `物品类别: 手套
稀 有 度: 传奇
虚空
军团手套
--------
物品等级: 84
--------
{ 传奇属性 }
完全没有收录的新版本词缀 3 秒
{ 传奇属性— 能力 }
+22(20-30) 力量`
  const { service, requests } = createFixture(entries)
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.ok(result.model.unknownStats.some((item) => item.text.includes('完全没有收录的新版本词缀')))
  assert.deepEqual(result.model.stats.filter((item) => item.type !== 'pseudo').map((item) => item.id), ['explicit.stat_4080418644'])
  assert.equal(requests.length, 1)
  // 物品身份区未识别仍然严格阻止
  await assert.rejects(service.check({ text: text.replace('军团手套', '未知手套'), league: 'Covens' }))
})

test('细剑属性区首行显示武器大类“单手剑”时按同族元数据处理，不再报多候选', () => {
  const entries = [
    dat('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/OneHandThrustingSwords/Rapier14', 'Name', 'Jewelled Foil', '宝饰细剑', '寶飾細劍'),
    dat('itemclasses', 'One Hand Sword', 'Name', 'One Hand Swords', '单手剑', '單手劍'),
    dat('clientstrings', 'WeaponClassDisplayNameOneHandedSword', 'Text', 'One Handed Sword', '单手剑', '單手劍'),
    dat('itemclasscategories', 'One Hand Sword', 'Text', 'One Hand Sword', '单手剑', '單手劍')
  ]
  const text = '物品类别: 细剑\n稀 有 度: 稀有\n剧痛 锐刃\n宝饰细剑\n--------\n单手剑\n攻击暴击率: 5.50%\n--------\n物品等级: 86\n'
  const { service } = createFixture(entries)
  const model = service.parse(text)
  assert.equal(model.identity.type, 'Jewelled Foil')
  // 非同族的大类名不会被当作同族元数据：只作为未识别属性行忽略，身份不变
  assert.equal(service.parse(text.replace('--------\n单手剑', '--------\n双手斧')).identity.type, 'Jewelled Foil')
  // 身份区（底材）未识别仍严格阻止
  assert.throws(() => service.parse(text.replace('宝饰细剑', '未知细剑')))
})

test('珠宝范围词缀的繁体官方措辞“只會影響巨大範圍內的天賦”映射到官方环形范围过滤项', () => {
  const entries = [
    dat('words', 'hash:thread-of-hope', 'Text', 'Thread of Hope', '希望之线', '希望之絲'),
    dat('baseitemtypes', 'Metadata/Items/Jewels/JewelStr', 'Name', 'Crimson Jewel', '赤红珠宝', '赤紅珠寶'),
    dat('clientstrings', 'JewelRadiusMassive', 'Text', 'Massive', '巨大', '巨大'),
    stat('local_jewel_variable_ring_radius_value', 'variant:0', 'Only affects Passives in {0} Ring', '', '',
      [{ condition: '#', handlers: 'passive_jewel_radius 1 reminderstring ReminderTextJewelRadiusRing', placeholders: ['{0}'] }])
  ]
  const text = '物品类别: 珠宝\n稀 有 度: 传奇\n希望之线\n赤红珠宝\n--------\n物品等级: 87\n--------\n{ 传奇属性 }\n只會影響巨大範圍內的天賦\n'
  const model = createFixture(entries).service.parse(text)
  assert.deepEqual(model.unknownStats, [])
  assert.ok(model.stats.some((item) => item.id === 'explicit.stat_3642528642|5'))
})

test('近似匹配要求高相似、足够长度且无不同词缀组的接近候选', () => {
  const entries = [
    stat('fire_res_while_herald', 'variant:0', '{0:+d}% to Fire Resistance while affected by Herald of Ash', '受到灰烬之捷影响时，{0:+d}% 火焰抗性'),
    stat('cold_res_while_herald', 'variant:0', '{0:+d}% to Cold Resistance while affected by Herald of Ice', '受到冰霜之捷影响时，{0:+d}% 冰霜抗性'),
    stat('short_fire', 'variant:0', '{0:+d}% to Fire Resistance', '{0:+d}% 火焰抗性'),
    stat('rampage_immunity', 'variant:0', 'Gain Immunity to Physical Damage for {0} seconds on Rampage', '暴走状态时免疫物理伤害 {0} 秒')
  ]
  const index = createApproximateStatIndex({
    entries,
    simplify: (value) => value.replace('狀態', '状态').replace('時', '时').replace('傷害', '伤害'),
    template: (value) => /\{\d/.test(value) ? { tokens: [{ key: 0 }] } : null
  })
  assert.equal(index.match('暴怒狀態時免疫物理傷害 1.5 秒').candidates[0].entry.id, 'rampage_immunity')
  // 元素不同属于不同词缀组且差异过大：不得近似
  assert.deepEqual(index.match('受到闪电之捷影响时，+56% 闪电抗性').candidates, [])
  // 骨架过短不参与近似
  assert.deepEqual(index.match('+30% 闪电抗性').candidates, [])
  // 数值个数不同不参与近似
  assert.deepEqual(index.match('暴走状态时免疫物理伤害 秒').candidates, [])
  assert.equal(statSkeleton('+17(10-20)% 所有元素抗性'), '#%所有元素抗性')
  assert.equal(editDistance('暴怒状态', '暴走状态'), 1)
})

test('忆境前缀底材上的重名传奇仍按内层底材完成消歧', () => {
  const entries = [
    dat('words', 'hash:null-and-void', 'Text', 'Null and Void', '虚空', '虛空'),
    dat('words', 'hash:the-void', 'Text', 'The Void', '虚空', '虛空'),
    dat('baseitemtypes', 'Metadata/Items/Armours/Gloves/GlovesStrInt5', 'Name', 'Legion Gloves', '军团手套', '軍團手套'),
    dat('clientstrings', 'SynthesisedItem', 'Text', 'Synthesised {0}', '忆境 {0}', '追憶之 {0}')
  ]
  const text = '物品类别: 手套\n稀 有 度: 传奇\n虚空\n忆境 军团手套\n--------\n物品等级: 85\n'
  const model = createFixture(entries).service.parse(text)
  assert.equal(model.identity.name, 'Null and Void')
  assert.equal(model.identity.type, 'Legion Gloves')
  assert.equal(model.facts.synthesised, true)
})

test('繁简译文对应多条英文词缀时不阻止查价，并将官方候选附到 unknownStats 供用户点击选择', async () => {
  const entries = [
    dat('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
    stat('mana_regeneration_rate_+%', 'variant:0', '{0}% increased Mana Regeneration Rate', '魔力再生速度提高 {0}%', '增加 {0}% 魔力恢復率'),
    stat('mana_recovery_rate_+%', 'variant:0', '{0}% increased Mana Recovery rate', '魔力回复率提高 {0}%', '增加 {0}% 魔力恢復率'),
    stat('base_fire_damage_resistance_%', 'variant:0', '{0:+d}% to Fire Resistance', '{0:+d}% 火焰抗性', '{0:+d}% 火焰抗性')
  ]
  const text = '物品类别: 戒指\n稀 有 度: 稀有\n测试 之环\n金光戒指\n--------\n物品等级: 85\n--------\n{ 后缀属性 "测试" (等阶：1) }\n增加 30% 魔力恢復率\n{ 后缀属性 "测试" (等阶：1) }\n+30% 火焰抗性\n'
  const { service, requests } = createFixture(entries)
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(requests.length, 1)
  assert.equal(result.model.unknownStats.length, 1)
  const unknown = result.model.unknownStats[0]
  assert.deepEqual(unknown.candidates.map((item) => item.id).sort(), ['explicit.stat_3513180117', 'explicit.stat_789117908'])
  const resolved = await service.resolveStatCandidate(unknown.key, 'explicit.stat_789117908')
  assert.deepEqual(resolved.model.unknownStats, [])
  assert.ok(resolved.model.stats.some((item) => item.id === 'explicit.stat_789117908' && item.values[0] === 30))
})

test('属性区未识别行只忽略并写入记录，不阻止查价', async () => {
  const entries = [
    dat('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
    stat('base_fire_damage_resistance_%', 'variant:0', '{0:+d}% to Fire Resistance', '{0:+d}% 火焰抗性', '{0:+d}% 火焰抗性')
  ]
  const text = '物品类别: 戒指\n稀 有 度: 稀有\n测试 之环\n金光戒指\n--------\n未知新版本属性字段: 123\n--------\n物品等级: 85\n--------\n{ 后缀属性 "测试" (等阶：1) }\n+30% 火焰抗性\n'
  const { service, requests } = createFixture(entries)
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(requests.length, 1)
  assert.deepEqual(result.model.stats.filter((item) => item.type !== 'pseudo').map((item) => item.id), ['explicit.stat_3372524247'])
  assert.ok(service.getErrorLog().entries.some((entry) => entry.code === 'LOCALIZATION_LINES_IGNORED'))
})

test('同 .csd 块双 # 条件正负并列变体（negate 1）不再被首条 # 遮蔽，简繁负向词缀正确还原并映射负值', () => {
  const dualVariants = [
    { condition: '#', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '#', handlers: 'negate 1', placeholders: ['%', '{0}'] }
  ]
  const recentlyVariants = [
    { condition: '#', handlers: 'reminderstring ReminderTextRecently', placeholders: ['%', '{0}'] },
    { condition: '#', handlers: 'negate 1 reminderstring ReminderTextRecently', placeholders: ['%', '{0}'] }
  ]
  const entries = [
    dat('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
    stat('spell_damage_+%_per_10_int', 'variant:0', '{0}% increased Spell Damage per 10 Intelligence', '每 10 点智慧会使法术伤害提高 {0}%', '每 10 智慧增加 {0}% 法術傷害', dualVariants),
    stat('spell_damage_+%_per_10_int', 'variant:1', '{0}% reduced Spell Damage per 10 Intelligence', '每 10 点智慧会使法术伤害降低 {0}%', '每 10 智慧減少 {0}% 法術傷害', dualVariants),
    stat('movement_speed_+%_if_enemy_killed_recently', 'variant:0', '{0}% increased Movement Speed if you\'ve Killed Recently', '若你近期内有击败敌人，则移动速度加快 {0}%', '若近期內有擊殺增加 {0}% 移動速度', recentlyVariants),
    stat('movement_speed_+%_if_enemy_killed_recently', 'variant:1', '{0}% reduced Movement Speed if you\'ve Killed Recently', '若你近期内有击败敌人，则移动速度减慢 {0}%', '若近期內有擊殺減少 {0}% 移動速度', recentlyVariants),
    stat('map_blight_monsters_take_+%_damage', 'variant:0', 'Blight Monsters in your Maps take {0}% increased Damage', '你地图中菌潮怪物受到的伤害提高 {0}%', '你地圖中的凋落怪物增加承受 {0}% 傷害', dualVariants),
    stat('map_blight_monsters_take_+%_damage', 'variant:1', 'Blight Monsters in your Maps take {0}% reduced Damage', '你地图中菌潮怪物受到的伤害降低 {0}%', '你地圖中的凋落怪物減少承受 {0}% 傷害', dualVariants)
  ]
  const { service } = createFixture(entries)
  const cases = [
    ['{ 基底属性 }', '每 10 点智慧会使法术伤害降低 10%', 'implicit.stat_2818518881'],
    ['{ 基底属性 }', '每 10 智慧減少 10% 法術傷害', 'implicit.stat_2818518881'],
    ['{ 前缀属性 "测试" (等阶：1) }', '每 10 点智慧会使法术伤害降低 10%', 'explicit.stat_2818518881'],
    ['{ 前缀属性 "测试" (等阶：1) }', '每 10 智慧減少 10% 法術傷害', 'explicit.stat_2818518881'],
    ['{ 前缀属性 "测试" (等阶：1) }', '若你近期内有击败敌人，则移动速度减慢 10%', 'explicit.stat_279227559'],
    ['{ 前缀属性 "测试" (等阶：1) }', '若近期內有擊殺減少 10% 移動速度', 'explicit.stat_279227559'],
    ['{ 前缀属性 "测试" (等阶：1) }', '你地图中菌潮怪物受到的伤害降低 10%', 'explicit.stat_3594607722'],
    ['{ 前缀属性 "测试" (等阶：1) }', '你地圖中的凋落怪物減少承受 10% 傷害', 'explicit.stat_3594607722']
  ]
  for (const [header, line, expectedId] of cases) {
    const text = `物品类别: 戒指\n稀 有 度: 稀有\n测试 之环\n金光戒指\n--------\n物品等级: 85\n--------\n${header}\n${line}\n`
    const model = service.parse(text, { initialSelection: 'none' })
    assert.deepEqual(model.unknownStats, [], `${line} 不应落入 unknownStats`)
    const matched = model.stats.find((item) => item.id === expectedId)
    assert.ok(matched, `${line} 应命中 ${expectedId}`)
    assert.deepEqual(matched.values, [-10], `${line} 应按负向词缀换算为 -10`)
    assert.equal(matched.valueMultiplier, -1)
  }
})
