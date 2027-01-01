import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary, createLocalizationTextResolver } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { sameGuaranteedChanceFamily, signedVariantMultiplier } from '../electron/modules/localization/statVariants.js'
import { resolveCatalogStat } from '../electron/modules/priceCheck/catalog.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { matchMapRequirements } from '../electron/modules/item/matcher.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { localizedDagger } from './fixtures/priceCheckLocalizedDagger.js'
import { MAP_PRICE_CHECK_FIXTURES } from './fixtures/mapChartItems.js'

// Shared single parse of international catalog across all localized item price-check suites
const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))

const daggerEntries = JSON.parse(readFileSync(new URL('./fixtures/price-check-localized-dagger-entries.json', import.meta.url)))
const mapReminderEntries = JSON.parse(readFileSync(new URL('./fixtures/price-check-map-reminder-entries.json', import.meta.url)))
const rarityEntries = JSON.parse(readFileSync(new URL('./fixtures/price-check-rarity-entries.json', import.meta.url)))
const pluralEntries = JSON.parse(readFileSync(new URL('./fixtures/price-check-stat-plural-entries.json', import.meta.url)))

function createIntlFixture(dictionary, activeCatalog = catalog, queryId = 'test') {
  const requests = []
  const service = new PriceCheckService({
    catalog: activeCatalog,
    localizationProvider: () => dictionary,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        requests.push({ league, query })
        return { id: queryId, total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, requests }
}

// 词缀块内无法可信识别的行只跳过该条件：查询继续，未识别行进入 unknownStats，且绝不误配为其他词缀。
async function assertSkipsUnknownModifier(service, text, { unknown = null, forbiddenIds = [], baselineIds = null } = {}) {
  const result = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
  if (unknown) {
    assert.ok(result.model.unknownStats.some((stat) => unknown.test(stat.text)),
      `未识别词缀应保留在 unknownStats：${JSON.stringify(result.model.unknownStats.map((stat) => stat.text))}`)
  }
  const ids = result.model.stats.map((stat) => stat.id)
  for (const id of forbiddenIds) assert.ok(!ids.includes(id), `不得误配为 ${id}`)
  if (baselineIds) {
    for (const id of ids) assert.ok(baselineIds.includes(id), `跳过未知行后不得出现基线之外的词缀 ${id}`)
  }
  return result
}

// --- 1. Localized dagger ---
test('真实传奇符文匕首的类别显示与米单位不再阻止国际服查价', async () => {
  const { service, requests } = createIntlFixture(daggerEntries)
  const result = await service.check({ league: 'Covens', text: localizedDagger, options: { initialSelection: 'all' } })
  assert.equal(result.model.identity.name, 'The Consuming Dark')
  assert.equal(result.model.identity.type, 'Fiend Dagger')
  assert.equal(result.model.stats.length, 6)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].query.query.name, 'The Consuming Dark')
  assert.equal(requests[0].query.query.type, 'Fiend Dagger')
  assert.equal(requests[0].query.query.stats[0].filters.length, 6)
})

test('结构字段的消歧不放宽底材或未知属性单位检查', () => {
  const resolver = createLocalizationTextResolver(daggerEntries)
  assert.throws(() => resolver.toEnglish('符文匕首'), (error) => error.code === 'LOCALIZATION_AMBIGUOUS')
  assert.throws(() => resolver.resolve(localizedDagger.replace('兽血短匕', '符文匕首')), (error) => error.code === 'LOCALIZATION_UNRESOLVED')
  assert.throws(() => resolver.resolve(localizedDagger.replace('1 米', '1 未知单位')), (error) => error.code === 'LOCALIZATION_UNRESOLVED')
  assert.throws(() => resolver.resolve(localizedDagger.replace('物品类别: 符文匕首\n', '').replace('符文匕首\n物理伤害', '未知类别\n物理伤害')), (error) => error.code === 'LOCALIZATION_UNRESOLVED')
})

// --- 2. Map reminder & Gold Ring ---
const mapText = MAP_PRICE_CHECK_FIXTURES[0].text
const ringText = `物品类别: 戒指
稀 有 度: 稀有
剧痛 魔语
金光戒指
--------
需求:
等级: 60
--------
物品等级: 85
--------
{ 基底属性— 丟置 }
物品稀有度 +6(6-15)%
--------
{ 前缀属性 "纯蓝的" (等阶：3)— 魔力 }
+67(65-68) 最大魔力
{ 前缀属性 "炽烈的" (等阶：4)— 防禦,能量護盾 }
+29(27-31) 最大能量护盾
{ 后缀属性 "有经验之" (等阶：1)— 法術,速度 }
施法速度加快 14(13-16)%
{ 后缀属性 "光辉之" (等阶：1)— 攻擊 }
命中值提高 20(16-20)%
照亮范围扩大 23(21-30)%`

test('完整地图忽略已核实的致盲提醒和使用说明，保留真实词缀和保证触发的下限', async () => {
  const { service, requests } = createIntlFixture(mapReminderEntries, catalog, 'map-reminder')
  const { model } = await service.check({ text: mapText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(model.unknownStats, [])
  assert.equal(model.stats.length, 10)
  assert.deepEqual(requests[0].query.query.type, { discriminator: 'map', option: 'Map' })
  assert.deepEqual(requests[0].query.query.filters.map_filters.filters.map_tier, { min: 16, max: 16 })
  const filters = requests[0].query.query.stats.flatMap((group) => group.filters)
  for (const [id, description] of [['explicit.stat_1629869774', '怪物击中时致盲'], ['explicit.stat_406353061', '怪物在击中时获得暴击球']]) {
    assert.equal(model.stats.find((stat) => stat.id === id)?.displayText, description)
    const filter = filters.find((candidate) => candidate.id === id)
    assert.equal(filter?.value.min, 100)
    assert.equal(filter?.value.max, undefined)
  }
})

test('金光戒指独立识别，共六条词缀且稀有度使用装备基底过滤', async () => {
  const { service, requests } = createIntlFixture(mapReminderEntries, catalog, 'map-reminder')
  const { model } = await service.check({ text: ringText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(model.identity.type, 'Gold Ring')
  assert.deepEqual(model.unknownStats, [])
  assert.deepEqual(model.stats.map((stat) => [stat.id, stat.values]), [
    ['implicit.stat_3917489142', [6]], ['explicit.stat_1050105434', [67]], ['explicit.stat_3489782002', [29]],
    ['explicit.stat_2891184298', [14]], ['explicit.stat_624954515', [20]], ['explicit.stat_1263695895', [23]]
  ])
  assert.equal(requests[0].query.query.stats.flatMap((group) => group.filters).length, 6)
})

test('官方已直接支持的致盲原句与剪贴板明确给出的几率优先保持', () => {
  const id = 'explicit.stat_1629869774'
  const custom = {
    ...catalog,
    stats: catalog.stats.map((stat) => stat.ids?.explicit === id
      ? { ...stat, matchers: [...stat.matchers, 'Monsters Blind on Hit'] }
      : stat)
  }
  const { service } = createIntlFixture(mapReminderEntries, custom, 'map-reminder')
  assert.deepEqual(service.parse(mapText).stats.find((stat) => stat.id === id)?.values, [])
  const withChance = mapText.replace('怪物击中时致盲', '怪物有 75% 的几率在击中时致盲')
  assert.deepEqual(service.parse(withChance).stats.find((stat) => stat.id === id)?.values, [75])
})

test('未知括号文本或没有可信数值变体的真实词缀只跳过该条件，绝不误配', async () => {
  const { service, requests } = createIntlFixture(mapReminderEntries, catalog, 'map-reminder')
  const unknown = mapText.replace('（被致盲时命中和闪避在接下来 4 秒总降 20%）', '（未知的效果文本）')
  // 提醒文本不是交易词缀：未知提醒不再阻止整件物品查价
  await service.check({ text: unknown, league: 'Covens' })
  assert.equal(requests.length, 1)

  const rejected = createIntlFixture(mapReminderEntries.map((entry) => entry.id === 'map_monsters_chance_to_blind_on_hit_%' && entry.field === 'variant:0'
    ? { ...entry, sourceHash: '0'.repeat(64) }
    : entry))
  await assertSkipsUnknownModifier(rejected.service, mapText, { unknown: /致盲|Blind/, baselineIds: service.parse(mapText).stats.map((stat) => stat.id) })
  assert.equal(rejected.requests.length, 1)
})

// --- 3. Gold Amulet rarity disambiguation ---
export const amuletText = `物品类别: 项链
稀 有 度: 稀有
恶魔 宝符
帝金护身符
--------
需求:
等级: 65
--------
物品等级: 83
--------
{ 基底属性— 丟置 }
物品稀有度 +16(12-20)%
--------
{ 前缀属性 "眩目的" (等阶：1)— 防禦,能量護盾 }
+51(48-51) 最大能量护盾
{ 后缀属性 "众神之" (等阶：1)— 能力 }
+51(51-55) 力量
{ 后缀属性 "凤凰之" (等阶：1)— 生命 }
每秒再生 65(64.1-96) 生命
{ 后缀属性 "宇宙之" (等阶：3)— 能力 }
+28(25-28) 全属性
(属性分为力量，敏捷和智慧三种)`

test('真实帝金护身符按装备基底解析稀有度，保留全部五条词缀和数值', async () => {
  const { service, requests } = createIntlFixture(rarityEntries, catalog, 'rarity')
  const { model } = await service.check({ text: amuletText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(model.identity.type, 'Gold Amulet')
  assert.deepEqual(model.unknownStats, [])
  assert.equal(model.stats.length, 5)
  const rarity = model.stats.find((stat) => stat.id === 'implicit.stat_3917489142')
  assert.deepEqual(rarity?.values, [16])
  assert.equal(rarity.displayText, '物品稀有度 +16(12-20)%')
  const filters = requests[0].query.query.stats.flatMap((group) => group.filters)
  assert.equal(filters.find((filter) => filter.id === rarity.id).value.min, 16)
  assert.equal(filters.some((filter) => filter.id === 'implicit.stat_190932737'), false)
})

test('相同中文地图基底保留地图专用词缀，不套用装备稀有度', () => {
  const { service } = createIntlFixture(rarityEntries, catalog, 'rarity')
  const model = service.parse('物品类别: 异界地图\n稀有度: 普通\nFortress Map\n--------\n地图阶级: 17\n--------\n物品等级: 83\n--------\n{ 基底属性 }\n物品稀有度 +16(12-20)%')
  assert.ok(model.stats.some((stat) => stat.id === 'implicit.stat_190932737' && stat.values[0] === 16))
  assert.equal(model.stats.some((stat) => stat.id === 'implicit.stat_3917489142'), false)
})

test('普通复制的implicit尾标使用相同物品类别，缺少上下文时仍阻止歧义', () => {
  const { service } = createIntlFixture(rarityEntries, catalog, 'rarity')
  const plain = amuletText.replace('{ 基底属性— 丟置 }\n物品稀有度 +16(12-20)%', '物品稀有度 +16(12-20)% (implicit)')
  assert.ok(service.parse(plain).stats.some((stat) => stat.id === 'implicit.stat_3917489142'))
  assert.throws(() => createLocalizationDictionary(rarityEntries).toEnglish('物品稀有度 +16(12-20)%'), (error) => error.code === 'LOCALIZATION_AMBIGUOUS')
})

// --- 4. Stat plural bridge ---
const pluralCases = [
  ['local_flask_gain_X_charges_when_hit', 6, 'explicit', 'explicit.stat_1582728645'],
  ['gain_adrenaline_for_X_seconds_on_kill', 7, 'explicit', 'explicit.stat_4145689649'],
  ['herald_scorpion_number_of_additional_projectiles', 2, 'enchant', 'enchant.stat_155429578'],
  ['local_flask_ignite_proliferation_radius_during_effect', 2.5, 'explicit', 'explicit.stat_3052040294']
]
const pluralRows = (id) => pluralEntries.filter((entry) => entry.id === id)
const renderPlural = (text, number) => text.replace(/\{0\}/g, String(number))
const canonicalPlural = (dictionary, text, type = 'explicit', currentCatalog = catalog) => dictionary.resolve(
  type === 'explicit' ? text : `{ Enchant Modifier }\n${text}`,
  { normalizeStatSigns: true, catalog: currentCatalog }
).text.split('\n').at(-1)

test('同源单复数词缀桥接仅使用当前官方类型，保留真实数值与处理器单位', () => {
  const dictionary = createLocalizationTextResolver(pluralEntries)
  for (const [id, number, type, expectedId] of pluralCases) {
    const [singular, plural] = ['variant:0', 'variant:1'].map((field) => pluralRows(id).find((entry) => entry.field === field))
    const expected = renderPlural(singular.en, number)
    for (const language of ['en', 'cn', 'tw']) {
      const source = renderPlural(plural[language], number)
      const result = canonicalPlural(dictionary, source, type)
      assert.equal(result, expected, `${id}/${language}`)
      const match = resolveCatalogStat(catalog, result, type).match
      assert.equal(match?.id, expectedId, `${id}/${language}`)
      assert.deepEqual(match.values, [number], `${id}/${language}: 必须保留显示单位而非原始 handler 单位`)
      if (language === 'en') {
        const resolved = dictionary.resolve(type === 'explicit' ? source : `{ Enchant Modifier }\n${source}`, { normalizeStatSigns: true, catalog })
        assert.equal(resolved.lineMappings.at(-1).canonical, expected)
        assert.equal(resolved.lineMappings.at(-1).original, source)
      }
    }
  }
})

test('单数充能仍保留1，复数范围的原始6不被规范化为单数示例值1', () => {
  const dictionary = createLocalizationTextResolver(pluralEntries)
  for (const source of ['Gain 1 Charge when you are Hit by an Enemy', '你被敌人击中时获得 1 次充能']) {
    assert.equal(canonicalPlural(dictionary, source), 'Gain 1 Charge when you are Hit by an Enemy')
  }
  const text = canonicalPlural(dictionary, 'Gain 6(4-6) Charges when you are Hit by an Enemy')
  assert.equal(text, 'Gain 6(4-6) Charge when you are Hit by an Enemy')
})

test('已有当前类型官方matcher时保持复数原文，其他类型matcher不能用于桥接', () => {
  const dictionary = createLocalizationTextResolver(pluralEntries)
  const source = 'Gain 6 Charges when you are Hit by an Enemy'
  const currentCatalog = {
    ...catalog,
    stats: catalog.stats.map((stat) => stat.ids?.explicit === 'explicit.stat_1582728645'
      ? { ...stat, matchers: [...stat.matchers, 'Gain # Charges when you are Hit by an Enemy'] }
      : stat)
  }
  assert.equal(canonicalPlural(dictionary, source, 'explicit', currentCatalog), source)
  assert.equal(canonicalPlural(dictionary, source, 'enchant'), source)
})

test('坏hash、缺失可信hash、不同stat、不同handler或不同参数不能借单复数桥接', () => {
  const charge = pluralRows('local_flask_gain_X_charges_when_hit')
  const singular = charge.find((entry) => entry.field === 'variant:0')
  const plural = charge.find((entry) => entry.field === 'variant:1')
  const source = 'Gain 6 Charges when you are Hit by an Enemy'
  const changedParameter = { ...singular, en: singular.en.replace('{0}', '{1}') }
  changedParameter.sourceHash = createHash('sha256').update(changedParameter.en).digest('hex')
  const differentHandler = structuredClone(plural)
  differentHandler.stats.variants[1].handlers = 'reminderstring AnotherReminder'
  for (const invalidRows of [
    [singular, { ...plural, sourceHash: '0'.repeat(64) }],
    [{ ...singular, sourceHash: '0'.repeat(64) }, plural],
    charge.map(({ sourceHash, ...entry }) => entry),
    [singular, { ...plural, id: 'different_stat' }],
    [singular, differentHandler],
    [changedParameter, plural]
  ]) assert.equal(canonicalPlural(createLocalizationTextResolver(invalidRows), source), source)
})

// --- 5. Stackable Currency & Divination Cards description/instruction lines ---
test('可堆叠通货（重铸石、未知命运卡）与命运卡的描述和使用说明不触发汉化未匹配异常，未知通货名仍阻断', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const currencyEntries = [
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyConvertToNormal', field: 'Name', en: 'Orb of Scouring', cn: '重铸石', tw: '重鑄石', sourceHash: hash('Orb of Scouring') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyDivinationCardDeck', field: 'Name', en: 'Stacked Deck', cn: '未知命运卡', tw: '未知命運卡', sourceHash: hash('Stacked Deck') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/DivinationCards/DivinationCardTheDoctor', field: 'Name', en: 'The Doctor', cn: '疯医', tw: '瘋醫', sourceHash: hash('The Doctor') }
  ]

  const scouringText = `物品类别: 可堆叠通货
稀 有 度: 通货
重铸石
--------
堆叠数量: 30 / 30
--------
將一件物品上的所有屬性刪除，變回普通物品
--------
右鍵點擊此物品，再左鍵點擊一件魔法或稀有物品來使用。
按住 Shift 点击以分开堆叠`

  const stackedDeckText = `物品类别: 可堆叠通货
稀 有 度: 通货
未知命运卡
--------
堆叠数量: 6 / 20
--------
一組未知的命運卡
--------
點擊右鍵從排組中取出一張命運卡。
按住Ctrl+右鍵以從牌組中移出一張卡至你的物品欄中。
按住 Shift 点击以分开堆叠`

  const divinationCardText = `物品类别: 命运卡
稀 有 度: 命运卡
疯医
--------
堆叠数量: 1 / 8
--------
猎首
--------
一段未收录的中文背景故事
按住 Shift 点击以分开堆叠`

  const { service, requests } = createIntlFixture(currencyEntries, catalog, 'currency-desc')
  const scouring = await service.check({ text: scouringText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(scouring.model.identity.type, 'Orb of Scouring')
  assert.deepEqual(scouring.model.unknownStats, [])
  assert.equal(requests[0].query.query.type, 'Orb of Scouring')

  const stackedDeck = await service.check({ text: stackedDeckText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(stackedDeck.model.identity.type, 'Stacked Deck')
  assert.deepEqual(stackedDeck.model.unknownStats, [])
  assert.equal(requests[1].query.query.type, 'Stacked Deck')

  const doctor = await service.check({ text: divinationCardText, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(doctor.model.identity.type, 'The Doctor')
  assert.deepEqual(doctor.model.unknownStats, [])
  assert.equal(requests[2].query.query.type, 'The Doctor')

  const unknownCurrency = scouringText.replace('重铸石', '不存在的通货名称')
  await assert.rejects(service.check({ text: unknownCurrency, league: 'Covens' }), { code: 'LOCALIZATION_UNRESOLVED' })
})

// --- 6. Forbidden Shako indexable supports with (...) & Fated unidentified rare & mirrored reflected rolls ---
test('禁断的军帽随机可索引辅助短名与(...)标注映射为 indexable_support，且不干扰固定辅助与强辅', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const shakoEntries = [
    { kind: 'dat', table: 'words', id: 'hash:forbidden-shako', field: 'Text2', en: 'Forbidden Shako', cn: '禁断的军帽', tw: '禁忌軍帽', sourceHash: hash('Forbidden Shako') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Armours/Helmets/HelmetStrInt9', field: 'Name', en: 'Great Crown', cn: '强化巨盔', tw: '強化巨盔', sourceHash: hash('Great Crown') },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_random_support_gem_level local_random_support_gem_index', field: 'variant:0',
      en: 'Socketed Gems are Supported by Level {0} {1}', cn: '插入的技能石被 {0} 级的{1}辅助', tw: '插槽中的寶石被等級 {0} 的 {1} 輔助',
      sourceHash: hash('Socketed Gems are Supported by Level {0} {1}'),
      stats: { ids: ['local_random_support_gem_level', 'local_random_support_gem_index'], variants: [{ condition: '# #', handlers: 'display_indexable_support 2 1', placeholders: ['{0}', '{1}'] }] }
    },
    { kind: 'dat', table: 'clientstrings', id: 'ModGrantsSupportEffectWithLevel', field: 'Text', en: 'Socketed Gems are Supported by Level {1} {0}', cn: '镶嵌的宝石被 {1} 级 {0} 辅助', tw: '插槽中的寶石被等級 {1} 的 {0} 輔助', sourceHash: hash('Socketed Gems are Supported by Level {1} {0}') },
    { kind: 'dat', table: 'grantedeffects', id: 'SupportMultistrike', field: 'SupportName', en: 'Multistrike Support', cn: '多重打击（辅）', tw: '多重打擊輔助', sourceHash: hash('Multistrike Support') },
    { kind: 'dat', table: 'grantedeffects', id: 'SupportAwakenedMultistrike', field: 'SupportName', en: 'Awakened Multistrike Support', cn: '多重打击（强辅）', tw: '覺醒．多重打擊輔助', sourceHash: hash('Awakened Multistrike Support') },
    { kind: 'dat', table: 'grantedeffects', id: 'SupportVolley', field: 'SupportName', en: 'Volley Support', cn: '齐射（辅）', tw: '齊射輔助', sourceHash: hash('Volley Support') },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'additional_all_attributes', field: 'variant:0',
      en: '{0:+d} to all Attributes', cn: '{0:+d} 全属性', tw: '{0:+d} 全能力',
      sourceHash: hash('{0:+d} to all Attributes'),
      stats: { ids: ['additional_all_attributes'], variants: [{ condition: '#', handlers: 'reminderstring ReminderTextAttributes', placeholders: ['{0:+d}'] }] }
    },
    { kind: 'dat', table: 'remindertext', id: 'ReminderTextAttributes', field: 'Text', en: '(Attributes are Strength, Dexterity, and Intelligence)', cn: '(属性分为力量，敏捷和智慧三种)', tw: '(能力為力量、敏捷與智慧)', sourceHash: hash('(Attributes are Strength, Dexterity, and Intelligence)') },
    { kind: 'dat', table: 'flavourtext', id: 'UniqueHelmetStrInt9', field: 'Text', en: 'The Azmeri should never have touched the tears of the gods, lest Viridi weep.', cn: '阿兹莫里人绝不该碰众神之泪，以免维里迪哭泣。', tw: '阿茲莫里人不應該碰觸眾神之淚，以免維里迪哭泣。', sourceHash: hash('The Azmeri should never have touched the tears of the gods, lest Viridi weep.') }
  ]

  const shakoCn = `物品类别: 头盔
稀 有 度: 传奇
禁断的军帽
强化巨盔
--------
护甲: 160
能量护盾: 33
--------
需求:
等级: 68
力量: 59
智慧: 59
--------
插槽: W-G-R-W 
--------
物品等级: 85
--------
{ 传奇属性— 寶石 }
插入的技能石被 5(1-10) 级的多重打擊(...)辅助 — 数值不可调整
{ 传奇属性— 寶石 }
插入的技能石被 35(25-35) 级的齊射(...)辅助 — 数值不可调整
{ 传奇属性— 能力 }
+25(25-30) 全属性
(属性分为力量，敏捷和智慧三种)
--------
阿兹莫里人绝不该碰众神之泪，以免维里迪哭泣。`

  const shakoEn = `Item Class: Helmets
Rarity: Unique
Forbidden Shako
Great Crown
--------
Armour: 160
Energy Shield: 33
--------
Requirements:
Level: 68
Str: 59
Int: 59
--------
Sockets: W-G-R-W 
--------
Item Level: 85
--------
{ Unique Modifier — Gem }
Socketed Gems are Supported by Level 5(1-10) Multistrike(...) — Unscalable Value
{ Unique Modifier — Gem }
Socketed Gems are Supported by Level 35(25-35) Volley(...) — Unscalable Value
{ Unique Modifier — Attribute }
+25(25-30) to all Attributes
(Attributes are Strength, Dexterity, and Intelligence)`

  const cnFixture = createIntlFixture(shakoEntries, catalog, 'shako-cn')
  const cnResult = await cnFixture.service.check({ text: shakoCn, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(cnResult.model.identity.name, 'Forbidden Shako')
  assert.equal(cnResult.model.identity.type, 'Great Crown')
  assert.deepEqual(cnResult.model.unknownStats, [])
  assert.deepEqual(cnResult.model.stats.map(stat => [stat.id, stat.values]), [
    ['explicit.indexable_support_41', [5]],
    ['explicit.indexable_support_36', [35]],
    ['explicit.stat_1379411836', [25]]
  ])
  assert.equal(cnResult.model.stats[0].displayText, '插入的技能石被 5(1-10) 级的多重打擊(...)辅助 — 数值不可调整')
  assert.equal(cnResult.model.stats[1].displayText, '插入的技能石被 35(25-35) 级的齊射(...)辅助 — 数值不可调整')

  const enFixture = createIntlFixture(shakoEntries, catalog, 'shako-en')
  const enResult = await enFixture.service.check({ text: shakoEn, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(enResult.model.unknownStats, [])
  assert.deepEqual(enFixture.requests[0].query, cnFixture.requests[0].query)

  // 固定词缀完整名称（带 輔助 / （辅））仍映射到 explicit.effect_*，不与短名混淆
  const fixedLine = shakoCn
    .replace('插入的技能石被 5(1-10) 级的多重打擊(...)辅助 — 数值不可调整', '插槽中的寶石被等級 20 的 多重打擊輔助 輔助 — 数值不可调整')
    .replace('插入的技能石被 35(25-35) 级的齊射(...)辅助 — 数值不可调整', '插入的技能石被 20 级的齐射(辅)辅助 — 数值不可调整')
  const fixedModel = createIntlFixture(shakoEntries, catalog, 'shako-fixed').service.parse(fixedLine)
  assert.deepEqual(fixedModel.stats.slice(0, 2).map(stat => [stat.id, stat.values]), [
    ['explicit.effect_2100902429', [20]],
    ['explicit.effect_3022937704', [20]]
  ])

  // 未知辅助名即使带 (...) 也不得误配：只跳过该条件
  await assertSkipsUnknownModifier(cnFixture.service, shakoCn.replace('多重打擊(...)', '未知輔助(...)'),
    { unknown: /未知輔助/, baselineIds: cnFixture.service.parse(shakoCn).stats.map((stat) => stat.id) })
})

test('未鉴定命定稀有底材与映像迷雾越界反射词缀均可完整解析并生成一致查询', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const entries = [
    { kind: 'dat', table: 'clientstrings', id: 'FatedItem', field: 'Text', en: 'Fated {0}', cn: '命定的 {0}', tw: '命運 {0}', sourceHash: hash('Fated {0}') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring13', field: 'Name', en: 'Two-Stone Ring', cn: '双玉戒指', tw: '雙玉戒指', sourceHash: hash('Two-Stone Ring') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring2', field: 'Name', en: 'Ruby Ring', cn: '红玉戒指', tw: '紅玉戒指', sourceHash: hash('Ruby Ring') },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'fire_and_lightning_damage_resistance_%', field: 'variant:0',
      en: '{0:+d}% to Fire and Lightning Resistances', cn: '{0:+d}% 火焰与闪电抗性', tw: '{0:+d}% 火焰與閃電抗性',
      sourceHash: hash('{0:+d}% to Fire and Lightning Resistances'),
      stats: { ids: ['fire_and_lightning_damage_resistance_%'], variants: [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'base_fire_damage_resistance_%', field: 'variant:0',
      en: '{0:+d}% to Fire Resistance', cn: '{0:+d}% 火焰抗性', tw: '{0:+d}% 火焰抗性',
      sourceHash: hash('{0:+d}% to Fire Resistance'),
      stats: { ids: ['base_fire_damage_resistance_%'], variants: [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'base_maximum_energy_shield', field: 'variant:0',
      en: '{0:+d} to maximum Energy Shield', cn: '{0:+d} 最大能量护盾', tw: '{0:+d} 最大能量護盾',
      sourceHash: hash('{0:+d} to maximum Energy Shield'),
      stats: { ids: ['base_maximum_energy_shield'], variants: [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'mana_regeneration_rate_+%', field: 'variant:0',
      en: '{0}% increased Mana Regeneration Rate', cn: '魔力再生速度加快 {0}%', tw: '增加 {0}% 魔力回復率',
      sourceHash: hash('{0}% increased Mana Regeneration Rate'),
      stats: { ids: ['mana_regeneration_rate_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }, { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'mana_regeneration_rate_+%', field: 'variant:1',
      en: '{0}% reduced Mana Regeneration Rate', cn: '魔力再生速度降低 {0}%', tw: '減少 {0}% 魔力回復率',
      sourceHash: hash('{0}% reduced Mana Regeneration Rate'),
      stats: { ids: ['mana_regeneration_rate_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }, { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }] }
    }
  ]

  const fatedCn = `物品类别: 戒指
稀 有 度: 稀有
命定的 双玉戒指
--------
物品等级: 85
--------
{ 基底属性— 元素,火焰,閃電,抗性 }
+13(12-16)% 火焰与闪电抗性
--------
未鉴定`
  const fatedTw = `物品種類: 戒指
稀有度: 稀有
命運 雙玉戒指
--------
物品等級: 85
--------
{ 固定詞綴— 元素,火焰,閃電,抗性 }
+13(12-16)% 火焰與閃電抗性
--------
未鑑定`
  const fatedEn = `Item Class: Rings
Rarity: Rare
Fated Two-Stone Ring
--------
Item Level: 85
--------
{ Implicit Modifier — Elemental, Fire, Lightning, Resistance }
+13(12-16)% to Fire and Lightning Resistances
--------
Unidentified`

  const queries = []
  for (const text of [fatedCn, fatedTw, fatedEn]) {
    const { service, requests } = createIntlFixture(entries, catalog, 'fated-ring')
    const { model } = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
    assert.equal(model.identity.type, 'Two-Stone Ring')
    assert.equal(model.stateFilters.identified, 'false')
    assert.deepEqual(model.unknownStats, [])
    assert.deepEqual(model.stats.map(stat => [stat.id, stat.values]), [['implicit.stat_3441501978', [13]]])
    queries.push(requests[0].query)
  }
  assert.deepEqual(queries[1], queries[0])
  assert.deepEqual(queries[2], queries[0])

  // 缺失或未验签的 FatedItem 模板以及未知底材必须继续阻断
  for (const [text, data] of [
    [fatedCn, entries.filter(entry => entry.id !== 'FatedItem')],
    [fatedCn, entries.map(entry => entry.id === 'FatedItem' ? { ...entry, sourceHash: '0'.repeat(64) } : entry)],
    [fatedCn.replace('命定的 双玉戒指', '命定的 未知戒指'), entries]
  ]) {
    const { service, requests } = createIntlFixture(data, catalog, 'fated-reject')
    await assert.rejects(service.check({ text, league: 'Covens' }), { code: 'LOCALIZATION_UNRESOLVED' })
    assert.deepEqual(requests, [])
  }

  // 映像迷雾已复制饰品：括号区间外的放大正值、反号负值及负向描述均正确解析
  const mirroredRing = `物品类别: 戒指
稀 有 度: 稀有
暴怒 灵指
红玉戒指
--------
物品等级: 83
--------
{ 基底属性— 元素,火焰,抗性 }
+26(20-30)% 火焰抗性
--------
{ 前缀属性 "灿烂的" (等阶：1)— 防禦,能量護盾 }
+117(44-47) 最大能量护盾
{ 后缀属性 "炉火之" (等阶：4)— 元素,火焰,抗性 }
-82(30-35)% 火焰抗性
{ 后缀属性 "喜悦之" (等阶：5)— 魔力 }
魔力再生速度降低 62(-20--29)%
--------
已复制`
  const reflected = createIntlFixture(entries, catalog, 'mirrored-ring')
  const reflectedResult = await reflected.service.check({ text: mirroredRing, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(reflectedResult.model.identity.type, 'Ruby Ring')
  assert.equal(reflectedResult.model.stateFilters.mirrored, 'true')
  assert.deepEqual(reflectedResult.model.unknownStats, [])
  assert.deepEqual(reflectedResult.model.stats.map(stat => [stat.id, stat.values]), [
    ['implicit.stat_3372524247', [26]],
    ['explicit.stat_3489782002', [117]],
    ['explicit.stat_3372524247', [-82]],
    ['explicit.stat_789117908', [-62]]
  ])
})

// --- 7. Direct base-type maps (Nightmare / Valdo / Shaper Guardian / Vaal Temple) ---
test('国际服梦魇地图与其他独立底材地图按真实底材无 discriminator 查询并过滤改造限制说明', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const mapEntries = [
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Maps/MapKeyNightmareBoss', field: 'Name', en: 'Nightmare Map', cn: '梦魇地图', tw: '夢魘地圖', sourceHash: hash('Nightmare Map') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Maps/MapKeyValdo', field: 'Name', en: 'Valdo Map', cn: '瓦尔多地图', tw: '瓦爾多地圖', sourceHash: hash('Valdo Map') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Maps/MapKeyShaperGuardian', field: 'Name', en: 'Shaper Guardian Map', cn: '塑界守卫地图', tw: '塑者守衛地圖', sourceHash: hash('Shaper Guardian Map') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Maps/MapKeyVaalTemple', field: 'Name', en: 'Vaal Temple Map', cn: '瓦尔密殿地图', tw: '瓦爾密殿地圖', sourceHash: hash('Vaal Temple Map') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Maps/MapUnknownSpecial', field: 'Name', en: 'Unknown Special Map', cn: '未知特殊地图', tw: '未知特殊地圖', sourceHash: hash('Unknown Special Map') },
    { kind: 'dat', table: 'words', id: 'hash:perandus-manor', field: 'Text2', en: 'The Perandus Manor', cn: '普兰德斯庄园', tw: '普蘭德斯莊園', sourceHash: hash('The Perandus Manor') },
    { kind: 'dat', table: 'clientstrings', id: 'ItemDescriptionMap', field: 'Text', en: 'Travel to this Map by using it in a personal Map Device. Maps can only be used once.', cn: '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。', tw: '在個人的地圖裝置中使用此物品來前往此地圖。地圖只能使用一次。', sourceHash: hash('Travel to this Map by using it in a personal Map Device. Maps can only be used once.') },
    { kind: 'dat', table: 'clientstrings', id: 'ItemPopupNightmareMapModifiable', field: 'Text', en: 'Can only be modified with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels', cn: '仅能使用混沌石、瓦尔宝珠、谵妄玉和制图钉调整', tw: '僅能使用混沌石、瓦爾寶珠、譫妄玉和圖釘調整', sourceHash: hash('Can only be modified with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels') }
  ]

  const reportedNightmareCn = `物品类别: 地图
稀 有 度: 稀有
梦魇地图
--------
物品等级: 85
--------
怪物等级: 83
--------
未鉴定
--------
在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。
--------
僅能使用混沌石、瓦爾寶珠、譫妄玉和圖釘調整`

  const reportedNightmareEn = `Item Class: Maps
Rarity: Rare
Nightmare Map
--------
Item Level: 85
--------
Monster Level: 83
--------
Unidentified
--------
Travel to this Map by using it in a personal Map Device. Maps can only be used once.
--------
Can only be modified with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels`

  const reportedNightmareLimitedTw = reportedNightmareCn.replace(
    '僅能使用混沌石、瓦爾寶珠、譫妄玉和圖釘調整',
    '可透過限定通貨調整'
  )
  const reportedNightmareLimitedCn = reportedNightmareCn.replace(
    '僅能使用混沌石、瓦爾寶珠、譫妄玉和圖釘調整',
    '可通过限定通货调整'
  )
  const reportedNightmareLimitedEn = reportedNightmareEn.replace(
    'Can only be modified with Chaos Orbs, Vaal Orbs, Delirium Orbs and Chisels',
    'Modifiable with limited currency'
  )

  const { service, requests } = createIntlFixture(mapEntries, catalog, 'nightmare-map')
  const cnResult = await service.check({ text: reportedNightmareCn, league: 'Covens', options: { initialSelection: 'auto' } })
  const enResult = await service.check({ text: reportedNightmareEn, league: 'Covens', options: { initialSelection: 'auto' } })
  const limitedTwResult = await service.check({ text: reportedNightmareLimitedTw, league: 'Covens', options: { initialSelection: 'auto' } })
  const limitedCnResult = await service.check({ text: reportedNightmareLimitedCn, league: 'Covens', options: { initialSelection: 'auto' } })
  const limitedEnResult = await service.check({ text: reportedNightmareLimitedEn, league: 'Covens', options: { initialSelection: 'auto' } })

  for (const [label, res, req] of [
    ['cn', cnResult, requests[0].query.query],
    ['en', enResult, requests[1].query.query],
    ['limited-tw', limitedTwResult, requests[2].query.query],
    ['limited-cn', limitedCnResult, requests[3].query.query],
    ['limited-en', limitedEnResult, requests[4].query.query]
  ]) {
    assert.equal(res.model.identity.type, 'Nightmare Map', label)
    assert.equal(res.model.identity.discriminator, undefined, label)
    assert.deepEqual(res.model.unknownStats, [], label)
    assert.equal(req.type, 'Nightmare Map', label)
    assert.equal(req.filters.type_filters.filters.category.option, 'map', label)
    assert.equal(req.filters.type_filters.filters.rarity.option, 'nonunique', label)
    assert.equal(req.filters.misc_filters.filters.identified.option, 'false', label)
  }

  // 修改筛选条件重查（经过 sanitizePriceCheckModel）时，不补回 discriminator: 'map'
  const editedModel = structuredClone(cnResult.model)
  editedModel.properties.find((prop) => prop.id === 'misc.itemLevel').enabled = true
  await service.check({ model: editedModel, league: 'Covens', options: { initialSelection: 'auto' } })
  assert.equal(requests[5].query.query.type, 'Nightmare Map')
  assert.deepEqual(requests[5].query.query.filters.misc_filters.filters.ilvl, { min: 85 })

  // 已鉴定稀有独立底材地图（瓦尔多、塑界守卫、瓦尔密殿）与传奇瓦尔多地图
  for (const [cnBase, enBase] of [
    ['梦魇地图', 'Nightmare Map'],
    ['瓦尔多地图', 'Valdo Map'],
    ['塑界守卫地图', 'Shaper Guardian Map'],
    ['瓦尔密殿地图', 'Vaal Temple Map']
  ]) {
    const identifiedText = `物品类别: 地图\n稀 有 度: 稀有\n昏暗坚定\n${cnBase}\n--------\n物品等级: 85\n--------\n怪物等级: 83`
    const parsed = service.parse(identifiedText)
    assert.equal(parsed.identity.type, enBase, enBase)
    assert.equal(parsed.identity.discriminator, undefined, enBase)
  }

  const uniqueValdo = `物品类别: 地图\n稀 有 度: 传奇\n普兰德斯庄园\n瓦尔多地图\n--------\n物品等级: 100\n--------\n怪物等级: 84`
  const uniqueValdoRes = await service.check({ text: uniqueValdo, league: 'Covens' })
  assert.equal(uniqueValdoRes.model.identity.name, 'The Perandus Manor')
  assert.equal(uniqueValdoRes.model.identity.type, 'Valdo Map')
  assert.equal(uniqueValdoRes.model.identity.discriminator, undefined)
  assert.equal(requests.at(-1).query.query.name, 'The Perandus Manor')
  assert.equal(requests.at(-1).query.query.type, 'Valdo Map')

  // 不在交易目录中的未知特殊地图仍被身份校验拦截，不退化为普通 Map 查询
  const unknownMap = reportedNightmareCn.replace('梦魇地图', '未知特殊地图')
  await assert.rejects(
    service.check({ text: unknownMap, league: 'Covens' }),
    /中文物品身份未匹配国际服交易目录/
  )
})

// --- 8. Replica Dragonfang's Flight indexable skill with (...) ---
test('龙牙之翔【仿品】随机可索引技能带(...)标注可完整解析为 indexable_skill，未知技能与固定技能带(...)仍阻断', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const dragonfangEntries = [
    { kind: 'dat', table: 'words', id: 'hash:replica-dragonfang', field: 'Text2', en: "Replica Dragonfang's Flight", cn: '龙牙之翔【仿品】', tw: '贗品．龍牙翱翔', sourceHash: hash("Replica Dragonfang's Flight") },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Amulets/Amulet7', field: 'Name', en: 'Onyx Amulet', cn: '黑曜护身符', tw: '黑曜護身符', sourceHash: hash('Onyx Amulet') },
    { kind: 'dat', table: 'activeskills', id: 'animate_weapon', field: 'DisplayedName', en: 'Animate Weapon', cn: '幻化武器', tw: '幻化武器', sourceHash: hash('Animate Weapon') },
    { kind: 'dat', table: 'passiveskills', id: 'undertaker', field: 'Name', en: 'Undertaker', cn: '亡灵谐曲', tw: '亡靈諧曲', sourceHash: hash('Undertaker') },
    { kind: 'dat', table: 'clientstrings', id: 'ModGrantsEffectWithLevel', field: 'Text', en: 'Grants Level {1} {0}', cn: '赋予 {1} 级 {0}', tw: '賦予等級 {1} 的 {0}', sourceHash: hash('Grants Level {1} {0}') },
    { kind: 'dat', table: 'clientstrings', id: 'JewelRadiusVeryLarge', field: 'Text', en: 'Very Large', cn: '极大', tw: '極大', sourceHash: hash('Very Large') },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'random_skill_gem_level_+_level random_skill_gem_level_+_index', field: 'variant:0',
      en: '+{0} to Level of all {1} Gems', cn: '所有 {1} 宝石等级 +{0}', tw: '全部 {1} 寶石等級 +{0}',
      sourceHash: hash('+{0} to Level of all {1} Gems'),
      stats: { ids: ['random_skill_gem_level_+_level', 'random_skill_gem_level_+_index'], variants: [{ condition: '1|# #', handlers: 'display_indexable_skill 2 0', placeholders: ['{0}', '{1}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'mod_granted_passive_hash', field: 'variant:0',
      en: 'Allocates {0}', cn: '配置 {0}', tw: '配置 {0}',
      sourceHash: hash('Allocates {0}'),
      stats: { ids: ['mod_granted_passive_hash'], variants: [{ condition: '#', handlers: 'passive_hash 1', placeholders: ['{0}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_jewel_variable_ring_radius_value', field: 'variant:0',
      en: 'Only affects Passives in {0} Ring', cn: '只影响{0}环内的天赋', tw: '僅影響{0}環內的天賦',
      sourceHash: hash('Only affects Passives in {0} Ring'),
      stats: { ids: ['local_jewel_variable_ring_radius_value'], variants: [{ condition: '#', handlers: 'passive_jewel_radius 1 reminderstring ReminderTextJewelRadiusRing', placeholders: ['{0}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'additional_all_attributes', field: 'variant:0',
      en: '{0:+d} to all Attributes', cn: '{0:+d} 全属性', tw: '{0:+d} 全能力',
      sourceHash: hash('{0:+d} to all Attributes'),
      stats: { ids: ['additional_all_attributes'], variants: [{ condition: '#', handlers: 'reminderstring ReminderTextAttributes', placeholders: ['{0:+d}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'base_resist_all_elements_%', field: 'variant:0',
      en: '{0:+d}% to all Elemental Resistances', cn: '{0:+d}% 所有元素抗性', tw: '{0:+d}% 全部元素抗性',
      sourceHash: hash('{0:+d}% to all Elemental Resistances'),
      stats: { ids: ['base_resist_all_elements_%'], variants: [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'base_reservation_efficiency_+%', field: 'variant:0',
      en: '{0}% increased Reservation Efficiency of Skills', cn: '技能的保留效能提高 {0}%', tw: '增加 {0}% 技能保留效率',
      sourceHash: hash('{0}% increased Reservation Efficiency of Skills'),
      stats: { ids: ['base_reservation_efficiency_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_attribute_requirements_+%', field: 'variant:0',
      en: 'Items and Gems have {0}% increased Attribute Requirements', cn: '装备和技能石的属性需求提高 {0}%', tw: '裝備和技能寶石的能力需求增加 {0}%',
      sourceHash: hash('Items and Gems have {0}% increased Attribute Requirements'),
      stats: { ids: ['local_attribute_requirements_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }, { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }] }
    },
    {
      kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_attribute_requirements_+%', field: 'variant:1',
      en: 'Items and Gems have {0}% reduced Attribute Requirements', cn: '装备和技能石的属性需求降低 {0}%', tw: '裝備和技能寶石的能力需求減少 {0}%',
      sourceHash: hash('Items and Gems have {0}% reduced Attribute Requirements'),
      stats: { ids: ['local_attribute_requirements_+%'], variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }, { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }] }
    },
    { kind: 'dat', table: 'remindertext', id: 'ReminderTextAttributes', field: 'Text', en: '(Attributes are Strength, Dexterity, and Intelligence)', cn: '(属性分为力量，敏捷和智慧三种)', tw: '(能力為力量、敏捷與智慧)', sourceHash: hash('(Attributes are Strength, Dexterity, and Intelligence)') },
    { kind: 'dat', table: 'flavourtext', id: 'UniqueAmuletReplicaDragonfang', field: 'Text', en: '"We made this? Why do we have no records of it?\nWe were warned there would be a cost..."\n- Administrator Qotra', cn: '“这是我们造的？为什么我们没有任何记录？\n我们被警告过会付出代价的……”\n——总管科塔拉', tw: '「這是我們造的？為什麼我們沒有任何紀錄？\n我們被警告過會付出代價的……」\n——總管科塔拉', sourceHash: hash('"We made this? Why do we have no records of it?\nWe were warned there would be a cost..."\n- Administrator Qotra') }
  ]

  const dragonfangCn = `物品类别: 项链
稀 有 度: 传奇
龙牙之翔【仿品】
黑曜护身符
--------
需求:
等级: 56
--------
物品等级: 85
--------
配置 亡灵谐曲 (enchant)
--------
{ 基底属性— 能力 }
+16(10-16) 全属性
(属性分为力量，敏捷和智慧三种)
--------
{ 传奇属性 }
所有 幻化武器(...) 宝石等级 +3
{ 传奇属性— 元素,抗性 }
+5(5-10)% 所有元素抗性
{ 传奇属性 }
技能的保留效能提高 8(5-10)%
{ 传奇属性 }
装备和技能石的属性需求降低 6(10-5)%
(属性分为力量，敏捷和智慧三种)
--------
“这是我们造的？为什么我们没有任何记录？
我们被警告过会付出代价的……”
——总管科塔拉`

  const dragonfangTw = `物品種類: 項鍊
稀有度: 傳奇
贗品．龍牙翱翔
黑曜護身符
--------
需求:
等級: 56
--------
物品等級: 85
--------
配置 亡靈諧曲 (enchant)
--------
{ 固定詞綴— 能力 }
+16(10-16) 全能力
(能力為力量、敏捷與智慧)
--------
{ 傳奇詞綴 }
全部 幻化武器(...) 寶石等級 +3
{ 傳奇詞綴— 元素,抗性 }
+5(5-10)% 全部元素抗性
{ 傳奇詞綴 }
增加 8(5-10)% 技能保留效率
{ 傳奇詞綴 }
裝備和技能寶石的能力需求減少 6(10-5)%
(能力為力量、敏捷與智慧)
--------
「這是我們造的？為什麼我們沒有任何紀錄？
我們被警告過會付出代價的……」
——總管科塔拉`

  const dragonfangEn = `Item Class: Amulets
Rarity: Unique
Replica Dragonfang's Flight
Onyx Amulet
--------
Requirements:
Level: 56
--------
Item Level: 85
--------
Allocates Undertaker (enchant)
--------
{ Implicit Modifier — Attribute }
+16(10-16) to all Attributes
(Attributes are Strength, Dexterity, and Intelligence)
--------
{ Unique Modifier }
+3 to Level of all Animate Weapon(...) Gems
{ Unique Modifier — Elemental, Resistance }
+5(5-10)% to all Elemental Resistances
{ Unique Modifier }
8(5-10)% increased Reservation Efficiency of Skills
{ Unique Modifier }
Items and Gems have 6(10-5)% reduced Attribute Requirements
(Attributes are Strength, Dexterity, and Intelligence)`

  const cnFixture = createIntlFixture(dragonfangEntries, catalog, 'dragonfang-cn')
  const cnResult = await cnFixture.service.check({ text: dragonfangCn, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(cnResult.model.identity.name, "Replica Dragonfang's Flight")
  assert.equal(cnResult.model.identity.type, 'Onyx Amulet')
  assert.deepEqual(cnResult.model.unknownStats, [])
  assert.deepEqual(cnResult.model.stats.map(stat => [stat.id, stat.values]), [
    ['enchant.stat_2954116742|25439', []],
    ['implicit.stat_1379411836', [16]],
    ['explicit.indexable_skill_97', [3]],
    ['explicit.stat_2901986750', [5]],
    ['explicit.stat_2587176568', [8]],
    ['explicit.stat_752930724', [-6]]
  ])
  assert.equal(cnResult.model.stats.find(stat => stat.id === 'explicit.indexable_skill_97')?.displayText, '所有 幻化武器(...) 宝石等级 +3')

  const twFixture = createIntlFixture(dragonfangEntries, catalog, 'dragonfang-tw')
  const twResult = await twFixture.service.check({ text: dragonfangTw, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(twResult.model.unknownStats, [])
  assert.deepEqual(twFixture.requests[0].query, cnFixture.requests[0].query)

  const enFixture = createIntlFixture(dragonfangEntries, catalog, 'dragonfang-en')
  const enResult = await enFixture.service.check({ text: dragonfangEn, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(enResult.model.unknownStats, [])
  assert.deepEqual(enFixture.requests[0].query, cnFixture.requests[0].query)

  // 不带 (...) 的普通复制与 stat 单参数可索引词缀带 (...) 同样正确解析
  const plainModel = createIntlFixture(dragonfangEntries, catalog, 'dragonfang-plain')
    .service.parse(dragonfangCn.replace('所有 幻化武器(...) 宝石等级 +3', '所有 幻化武器 宝石等级 +3'))
  assert.deepEqual(plainModel.unknownStats, [])
  assert.ok(plainModel.stats.some(stat => stat.id === 'explicit.indexable_skill_97' && stat.values[0] === 3))

  const ringRadiusModel = createIntlFixture(dragonfangEntries, catalog, 'ring-radius-ellipsis')
    .service.parse(dragonfangCn.replace('所有 幻化武器(...) 宝石等级 +3', '只影响极大(...)环内的天赋'))
  assert.deepEqual(ringRadiusModel.unknownStats, [])
  assert.ok(ringRadiusModel.stats.some(stat => stat.id === 'explicit.stat_3642528642|4'))

  // 未知技能带 (...) 与固定 clientstrings 技能模板带 (...) 都只跳过该条件、不得误配
  const dragonfangBaseline = cnFixture.service.parse(dragonfangCn).stats.map((stat) => stat.id)
  await assertSkipsUnknownModifier(cnFixture.service, dragonfangCn.replace('幻化武器(...)', '未知技能(...)'),
    { unknown: /未知技能/, baselineIds: dragonfangBaseline })
  await assertSkipsUnknownModifier(cnFixture.service, dragonfangCn.replace('所有 幻化武器(...) 宝石等级 +3', '赋予 20 级 幻化武器(...)'),
    { unknown: /赋予 20 级/, baselineIds: dragonfangBaseline })
})

test('放入商城或公开仓库页带标价说明/备注与冷却提示的物品可正常查价', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const row = (table, id, field, en, cn, tw = cn, extra = {}) => ({
    kind: table === 'stat' ? 'stat' : 'dat',
    table: table === 'stat' ? 'metadata/statdescriptions/stat_descriptions.csd' : table,
    id,
    field,
    en,
    cn,
    tw,
    sourceHash: hash(en),
    ...extra
  })
  const flaskEntries = [
    row('baseitemtypes', 'Metadata/Items/Flasks/FlaskUtility6', 'Name', 'Quicksilver Flask', '水银药剂', '水銀藥劑'),
    row('mods', 'FlaskMaximumChargesIncrease1', 'Name', 'Ample', '充足的', '充足的'),
    row('mods', 'FlaskResistances1', 'Name', 'of the Rainbow', '彩虹之', '彩虹之'),
    row('clientstrings', 'ItemDisplayStringNote', 'Text', 'Note', '说明', '備註'),
    row('clientstrings', 'ItemDisplayFlaskBuffDurationNSeconds', 'Text', 'Lasts {0} Seconds', '持续 {0} 秒', '持續 {0} 秒'),
    row('clientstrings', 'ItemDisplayChargesConsumptionOnUseNCharges', 'Text', 'Consumes {0} of {1} Charges on use', '每次使用会从 {1} 充能次数中消耗 {0} 次', '每次使用會消耗 {0}/{1} 充能次數'),
    row('clientstrings', 'ItemDisplayChargesNCharges', 'Text', 'Currently has {0} Charges', '目前有 {0} 充能次数', '目前有 {0} 充能次數'),
    row('clientstrings', 'ItemDescriptionFlask', 'Text', 'Right click to drink. Can only hold charges while in belt. Refills as you kill monsters.', '点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。', '點擊右鍵以喝下藥劑。只有裝備於腰帶上時才會充能。擊敗怪物時會回復充能次數。'),
    row('clientstrings', 'ItemDescriptionInAsyncTradeLockout', 'Text', 'You assigned a price to this item recently,\nand cannot modify or remove the item yet.', '你近期为此物品指派过价格，\n暂时无法变更或移除该物品。', '你最近剛為此物品設定過價格，\n暫時無法修改或移除該物品。'),
    row('stat', 'base_movement_velocity_+%', 'variant:0', '{0}% increased Movement Speed', '移动速度加快 {0}%', '增加 {0}% 移動速度'),
    row('stat', 'local_flask_charges_max_+', 'variant:0', '{0:+} to Maximum Charges', '最大充能 {0:+}', '{0:+} 最大充能'),
    row('stat', 'base_resist_all_elements_%', 'variant:0', '{0}% additional Elemental Resistances during Effect', '生效期间，元素抗性额外提高 {0}%', '藥劑效果期間額外 {0}% 全部元素抗性')
  ]
  const baseFlaskCn = `物品类别: 功能药剂
稀 有 度: 魔法
充足的彩虹之水银药剂
--------
持续 6 秒
每次使用会从 94 (augmented) 充能次数中消耗 30 次
目前有 0 充能次数
移动速度加快 40%
--------
需求:
等级: 65
--------
物品等级: 84
--------
{ 前缀属性 "充足的" (等阶：1) }
最大充能 +34(32-35)
{ 后缀属性 "彩虹之" (等阶：1)— 元素,抗性 }
生效期间，元素抗性额外提高 20(18-20)%
--------
点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。`

  const listedFlaskCn = `${baseFlaskCn}
--------
说明: ~b/o 320 chaos`
  const listedFlaskWithLockoutCn = `${baseFlaskCn}
--------
你近期为此物品指派过价格，
暂时无法变更或移除该物品。
--------
说明: ~price 2 divine`
  const listedFlaskTw = `${baseFlaskCn}
--------
備註: 幫朋友留的`
  const listedFlaskEn = `Item Class: Utility Flasks
Rarity: Magic
Ample Quicksilver Flask of the Rainbow
--------
Lasts 6 Seconds
Consumes 30 of 94 (augmented) Charges on use
Currently has 0 Charges
40% increased Movement Speed
--------
Requirements:
Level: 65
--------
Item Level: 84
--------
{ Prefix Modifier "Ample" (Tier: 1) }
+34(32-35) to Maximum Charges
{ Suffix Modifier "of the Rainbow" (Tier: 1) — Elemental, Resistance }
20(18-20)% additional Elemental Resistances during Effect
--------
Right click to drink. Can only hold charges while in belt. Refills as you kill monsters.
--------
Note: ~b/o 320 chaos`

  const expectedStats = [
    ['explicit.stat_1437957544', [34]],
    ['explicit.stat_962725504', [20]]
  ]

  for (const [label, text] of [
    ['简体标价说明', listedFlaskCn],
    ['简体标价说明含锁定提示', listedFlaskWithLockoutCn],
    ['繁体中文自定义备注', listedFlaskTw],
    ['英文标价 Note', listedFlaskEn],
    ['英文物品含中文自定义 Note', listedFlaskEn.replace('~b/o 320 chaos', '自用暂不出')]
  ]) {
    const { service, requests } = createIntlFixture(flaskEntries, catalog, 'listed-flask')
    const { model } = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
    assert.equal(model.identity.type, 'Quicksilver Flask', label)
    assert.deepEqual(model.unknownStats, [], label)
    assert.deepEqual(model.stats.map(stat => [stat.id, stat.values]), expectedStats, label)
    assert.equal(requests.length, 1, label)
  }

  // 国服/直接解析路径也必须忽略标价说明与刚标价锁定提示，不能污染显式词缀
  const parsedCn = parseItemInfo(listedFlaskWithLockoutCn)
  assert.deepEqual(parsedCn.explicitMods, ['最大充能 +34', '生效期间，元素抗性额外提高 20%'])
  const parsedEn = parseItemInfo(listedFlaskEn)
  assert.deepEqual(parsedEn.explicitMods, ['+34 to Maximum Charges', '20% additional Elemental Resistances during Effect'])

  // 未知的冒号行不能被误当成备注放行，也不能污染已识别词缀：只作为未识别行跳过
  const { service: strictService } = createIntlFixture(flaskEntries, catalog, 'listed-flask-strict')
  const strictBaseline = strictService.parse(baseFlaskCn).stats.map((stat) => stat.id)
  const strictResult = await strictService.check({ text: `${baseFlaskCn}\n--------\n未知说明字段: ~b/o 320 chaos`, league: 'Covens' })
  assert.ok(strictResult.model.stats.every((stat) => strictBaseline.includes(stat.id)))
})

test('纯才多行职业连接传奇词缀归并匹配官方合体过滤项，且未知条件多行块不得拆行误配普通词缀', async () => {
  const entry = (table, id, field, en, cn, kind = 'dat') => ({
    kind, table, id, field, en, cn,
    sourceHash: createHash('sha256').update(en).digest('hex')
  })
  const pureTalentEntries = [
    entry('words', 'pure_talent', 'Text', 'Pure Talent', '纯才'),
    entry('baseitemtypes', 'viridian_jewel', 'Name', 'Viridian Jewel', '翠绿珠宝'),
    entry('remindertext', 'leech', 'Text',
      '(Leeched Life is recovered over time. Multiple Leeches can occur simultaneously, up to a maximum rate)',
      '(吸取的生命会随时间逐渐回复。多个吸取效果可以同时发生, 但有一个上限)'),
    entry('remindertext', 'attributes', 'Text',
      '(Attributes are Strength, Dexterity, and Intelligence)',
      '(属性分为力量，敏捷和智慧三种)'),
    entry('clientstrings', 'ItemDescriptionJewel', 'Text',
      'Place into an allocated Jewel Socket on the Passive Skill Tree. Right click to remove from the Socket.',
      '放置到一个天赋树的珠宝插槽中以产生效果。右键点击以移出插槽。'),
    entry('flavortext', 'pure_talent_flavor', 'Text',
      'The skilled know how to learn.\nThe talented know who to learn from.',
      '经验丰富的人知道学习的方式。\n天资聪颖的人知道学习的对象。'),
    entry('stat_descriptions', 'pt_duelist', 'text',
      "While your Passive Skill Tree connects to the Duelist's starting location, you gain:\n{0}% of Attack Damage Leeched as Life",
      '你在天赋树上连接到决斗者的出发位置时，你获得：\n{0}% 的攻击伤害转化为生命偷取', 'stat'),
    entry('stat_descriptions', 'pt_shadow', 'text',
      "While your Passive Skill Tree connects to the Shadow's starting location, you gain:\n{0:+}% to Critical Strike Chance",
      '你在天赋树上连接到暗影的出发位置时，你获得：\n暴击率 {0:+}%', 'stat'),
    entry('stat_descriptions', 'pt_witch', 'text',
      "While your Passive Skill Tree connects to the Witch's starting location, you gain:\n{0}% of Mana Regenerated per second",
      '你在天赋树上连接到女巫的出发位置时，你获得：\n每秒再生 {0}% 的魔力', 'stat'),
    entry('stat_descriptions', 'pt_templar', 'text',
      "While your Passive Skill Tree connects to the Templar's starting location, you gain:\nDamage Penetrates {0}% Elemental Resistances",
      '你在天赋树上连接到圣堂武僧的出发位置时，你获得：\n伤害穿透 {0}% 元素抗性', 'stat'),
    entry('stat_descriptions', 'pt_scion', 'text',
      "While your Passive Skill Tree connects to the Scion's starting location, you gain:\n{0:+} to All Attributes",
      '你在天赋树上连接到贵族的出发位置时，你获得：\n全属性 {0:+}', 'stat'),
    entry('stat_descriptions', 'pt_marauder', 'text',
      "While your Passive Skill Tree connects to the Marauder's starting location, you gain:\nMelee Skills have {0}% increased Area of Effect",
      '你在天赋树上连接到野蛮人的出发位置时，你获得：\n近战技能的效果区域扩大 {0}%', 'stat'),
    entry('stat_descriptions', 'pt_ranger', 'text',
      "While your Passive Skill Tree connects to the Ranger's starting location, you gain:\n{0}% increased Movement Speed",
      '你在天赋树上连接到游侠的出发位置时，你获得：\n移动速度加快 {0}%', 'stat')
  ]
  const pureTalentText = `物品类别: 珠宝
稀 有 度: 传奇
纯才
翠绿珠宝
--------
仅限: 1
--------
物品等级: 85
--------
{ 传奇属性— 生命,攻擊 }
你在天赋树上连接到决斗者的出发位置时，你获得：
1% 的攻击伤害转化为生命偷取
(吸取的生命会随时间逐渐回复。多个吸取效果可以同时发生, 但有一个上限)
{ 传奇属性— 暴擊 }
你在天赋树上连接到暗影的出发位置时，你获得：
暴击率 +0.5%
{ 传奇属性— 魔力 }
你在天赋树上连接到女巫的出发位置时，你获得：
每秒再生 0.5% 的魔力
{ 传奇属性— 傷害,元素 }
你在天赋树上连接到圣堂武僧的出发位置时，你获得：
伤害穿透 5% 元素抗性
{ 传奇属性— 能力 }
你在天赋树上连接到贵族的出发位置时，你获得：
全属性 +25
(属性分为力量，敏捷和智慧三种)
{ 传奇属性— 攻擊 }
你在天赋树上连接到野蛮人的出发位置时，你获得：
近战技能的效果区域扩大 25%
{ 传奇属性— 速度 }
你在天赋树上连接到游侠的出发位置时，你获得：
移动速度加快 7%
--------
经验丰富的人知道学习的方式。
天资聪颖的人知道学习的对象。
--------
放置到一个天赋树的珠宝插槽中以产生效果。右键点击以移出插槽。`

  const { service, requests } = createIntlFixture(pureTalentEntries, catalog, 'pure-talent')
  const { model } = await service.check({ text: pureTalentText, league: 'Covens' })
  assert.equal(model.identity.name, 'Pure Talent')
  assert.equal(model.identity.type, 'Viridian Jewel')
  assert.deepEqual(model.unknownStats, [])
  assert.equal(model.stats.length, 1)
  assert.equal(model.stats[0].id, 'explicit.stat_769192511')
  assert.deepEqual(model.stats[0].values, [])
  assert.equal(model.stats[0].min, undefined)
  assert.equal(model.stats[0].max, undefined)
  assert.equal(model.stats[0].enabled, false)
  assert.equal(model.stats[0].sources.length, 7)
  assert.equal(
    model.stats[0].sources[0].displayText,
    '你在天赋树上连接到决斗者的出发位置时，你获得：\n1% 的攻击伤害转化为生命偷取'
  )
  assert.equal(requests.length, 1)
  assert.equal(requests[0].query.query.name, 'Pure Talent')
  assert.equal(requests[0].query.query.type, 'Viridian Jewel')
  assert.deepEqual(requests[0].query.query.stats[0].filters, [])

  // 冒号引导的条件多行词缀若不在官方目录中，不得拆行将第二行误配为普通显式词缀
  const invalidConditionalEn = `Item Class: Jewels
Rarity: Unique
Pure Talent
Viridian Jewel
--------
Item Level: 85
--------
{ Unique Modifier }
While your Passive Skill Tree connects to the Duelist's starting location, you gain:
7% increased Movement Speed`
  const parsedInvalid = service.parse(invalidConditionalEn)
  assert.deepEqual(parsedInvalid.stats, [])
  assert.equal(parsedInvalid.unknownStats.length, 1)
  assert.match(parsedInvalid.unknownStats[0].text, /Duelist's starting location[\s\S]*7% increased Movement Speed/)
  const checkedInvalid = await assertSkipsUnknownModifier(service, invalidConditionalEn, { unknown: /Duelist's starting location/ })
  assert.deepEqual(checkedInvalid.model.stats.filter((stat) => stat.type !== 'pseudo'), [])
})

test('同源 100% 保证触发地图词缀（含地形连锁与展示 handler）能桥接到官方百分比过滤项，且保留防误配护栏', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (id, variants, index, en, cn) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    cn,
    sourceHash: hash(en),
    stats: { ids: [id], variants }
  })
  const datEntry = (table, id, field, en, cn) => ({
    kind: 'dat', table, id, field, en, cn, sourceHash: hash(en)
  })
  const chainVariants = [
    { condition: '1|99', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: '', placeholders: [] }
  ]
  const maimVariants = [
    { condition: '1|99', handlers: 'reminderstring ReminderTextMaim', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: 'reminderstring ReminderTextMaim', placeholders: [] }
  ]
  const entries = [
    datEntry('clientstrings', 'ItemDescriptionMap', 'Text',
      'Travel to this Map by using it in a personal Map Device. Maps can only be used once.',
      '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。'),
    datEntry('remindertext', 'ReminderTextSuppress', 'Text',
      '(40% of Damage from Suppressed Hits and Ailments they inflict is prevented)',
      '（被压制的击中和异常状态，其施加的伤害会被阻挡 40%）'),
    statEntry('map_influenced_by_originator', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      "Area is Influenced by the Originator's Memories", '区域被起源者回忆影响'),
    statEntry('map_monsters_chain_count', [{ condition: '#', handlers: '', placeholders: ['{0}'] }], 0,
      "Monsters' skills Chain {0} additional times", '怪物的技能附加 {0} 次连锁弹射'),
    statEntry('map_monster_projectile_chain_from_terrain_chance_%', chainVariants, 0,
      "Monsters' Projectiles have {0}% chance to be able to Chain when colliding with Terrain",
      '怪物的投射物击中地形时有 {0}% 的几率产生连锁'),
    statEntry('map_monster_projectile_chain_from_terrain_chance_%', chainVariants, 1,
      "Monsters' Projectiles can Chain when colliding with Terrain",
      '怪物的投射物击中地形时产生连锁'),
    statEntry('map_monsters_maim_on_hit_%_chance', maimVariants, 0,
      'Monsters have {0}% chance to Maim on Hit with Attacks',
      '怪物攻击击中时有 {0}% 的几率施加瘫痪'),
    statEntry('map_monsters_maim_on_hit_%_chance', maimVariants, 1,
      'Monsters Maim on Hit with Attacks',
      '怪物攻击击中时施加瘫痪'),
    statEntry('map_boss_is_possessed', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'Unique Bosses are Possessed', '传奇首领被附身'),
    statEntry('map_monsters_spell_suppression', [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }], 0,
      'Monsters have {0:+d}% chance to Suppress Spell Damage', '怪物有 {0:+d}% 的几率压制法术伤害'),
    statEntry('map_unique_monsters_have_shrine', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'Unique Monsters have a random Shrine Buff', '传奇怪物拥有一个随机神龛增益'),
    statEntry('map_contains_mirage', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'Area contains a Mirage', '区域内有一个沙海幻境'),
    statEntry('map_monsters_steal_charges', chainVariants, 0,
      'Monsters have {0}% chance to steal Power, Frenzy and Endurance charges on Hit',
      '怪物击中时有 {0}% 的几率偷取暴击球，狂暴球，耐力球'),
    statEntry('map_monsters_steal_charges', chainVariants, 1,
      'Monsters steal Power, Frenzy and Endurance charges on Hit',
      '怪物击中时有几率偷取暴击球，狂暴球，耐力球')
  ]
  const reportedTerrainChainMap = `物品类别: 地图
稀 有 度: 稀有
淡隐抚慰
地图（16阶）
--------
异界掉落: +81% (augmented)
物品稀有度: +142% (augmented)
怪物群大小: +31% (augmented)
更多地图: +70% (augmented)
--------
物品等级: 84
--------
怪物等级: 83
--------
{ 基底属性 }
区域被起源者回忆影响 — 数值不可调整
--------
{ 前缀属性 "连锁的" (等阶：1) }
怪物的技能附加 3 次连锁弹射
怪物的投射物击中地形时产生连锁
{ 前缀属性 "奴役的" (等阶：1) }
传奇首领被附身
{ 前缀属性 "压制的" (等阶：1) }
怪物有 +100% 的几率压制法术伤害
（被压制的击中和异常状态，其施加的伤害会被阻挡 40%）
{ 后缀属性 "支配之" (等阶：1) }
传奇怪物拥有一个随机神龛增益
{ 稀有限定 }
区域内有一个沙海幻境
{ 后缀属性 "衰脱之" }
怪物击中时有几率偷取暴击球，狂暴球，耐力球
{ 后缀属性 "瘫痪之" }
怪物攻击击中时施加瘫痪
--------
在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。`

  const { service, requests } = createIntlFixture(entries, catalog, 'terrain-chain-map')
  const { model } = await service.check({ text: reportedTerrainChainMap, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(model.unknownStats, [])
  const terrainChain = model.stats.find((stat) => stat.id === 'explicit.stat_2753403220')
  assert.ok(terrainChain)
  assert.deepEqual(terrainChain.values, [100])
  assert.equal(terrainChain.displayText, '怪物的投射物击中地形时产生连锁')
  const maim = model.stats.find((stat) => stat.id === 'explicit.stat_4164174520')
  assert.ok(maim)
  assert.deepEqual(maim.values, [100])
  assert.equal(maim.displayText, '怪物攻击击中时施加瘫痪')
  const filters = requests[0].query.query.stats.flatMap((group) => group.filters)
  assert.equal(filters.find((filter) => filter.id === 'explicit.stat_2753403220')?.value.min, 100)
  assert.equal(filters.find((filter) => filter.id === 'explicit.stat_4164174520')?.value.min, 100)

  // 签名损坏时不得借用损坏条目匹配：只跳过该条件
  const tampered = entries.map((item) => item.id === 'map_monster_projectile_chain_from_terrain_chance_%' && item.field === 'variant:0'
    ? { ...item, sourceHash: '0'.repeat(64) }
    : item)
  const { service: strictService, requests: strictRequests } = createIntlFixture(tampered, catalog, 'terrain-chain-tampered')
  await assertSkipsUnknownModifier(strictService, reportedTerrainChainMap,
    { baselineIds: createIntlFixture(entries, catalog).service.parse(reportedTerrainChainMap).stats.map((stat) => stat.id) })
  assert.equal(strictRequests.length, 1)
})

test('sameGuaranteedChanceFamily 拒绝数值变换 handler、更高档位 100 变体和负数条件', () => {
  const make = (id, variants, index, en) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    stats: { ids: [id], variants }
  })
  const negatedVariants = [
    { condition: '1|99', handlers: 'reminderstring ReminderTextSapped', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: 'negate 1 reminderstring ReminderTextSapped', placeholders: [] }
  ]
  assert.equal(
    sameGuaranteedChanceFamily(
      make('chance_to_sap', negatedVariants, 1, 'Always Sap Enemies'),
      make('chance_to_sap', negatedVariants, 0, '{0}% chance to Sap Enemies')
    ),
    false
  )
  const multiTierVariants = [
    { condition: '1|99', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100', handlers: '', placeholders: [] },
    { condition: '200', handlers: '', placeholders: [] }
  ]
  assert.equal(
    sameGuaranteedChanceFamily(
      make('tiered_stat', multiTierVariants, 1, 'Trigger Level 1 Effect'),
      make('tiered_stat', multiTierVariants, 0, '{0}% chance to Trigger Effect')
    ),
    false
  )
  const negativeVariants = [
    { condition: '#|-1', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: '', placeholders: [] }
  ]
  assert.equal(
    sameGuaranteedChanceFamily(
      make('crush_stat', negativeVariants, 1, 'Crush on Hit'),
      make('crush_stat', negativeVariants, 0, '{0}% chance to Crush on Hit')
    ),
    false
  )
})

test('同号异分支负值地图词缀（压制法术伤害阻挡量 -20%）桥接到官方正向过滤项并保留负值边界', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (id, variants, index, en, cn) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    cn,
    sourceHash: hash(en),
    stats: { ids: [id], variants }
  })
  const datEntry = (table, id, field, en, cn) => ({
    kind: 'dat', table, id, field, en, cn, sourceHash: hash(en)
  })
  const suppressPreventVariants = [
    { condition: '1|#', handlers: 'reminderstring ReminderTextSuppression', placeholders: ['%', '{0:+d}'] },
    { condition: '#|-1', handlers: 'reminderstring ReminderTextSuppression', placeholders: ['%', '{0:+d}'] }
  ]
  const curseEffectVariants = [
    { condition: '1|#', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '#|-1', handlers: 'negate 1 canonical_line', placeholders: ['%', '{0}'] }
  ]
  const entries = [
    datEntry('clientstrings', 'ItemDescriptionMap', 'Text',
      'Travel to this Map by using it in a personal Map Device. Maps can only be used once.',
      '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。'),
    datEntry('remindertext', 'ReminderTextSuppression', 'Text',
      '(40% of Damage from Suppressed Hits and Ailments they inflict is prevented)',
      '（被压制的击中和异常状态，其施加的伤害会被阻挡 40%）'),
    statEntry('map_influenced_by_originator', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      "Area is Influenced by the Originator's Memories", '区域被起源者回忆影响'),
    statEntry('map_monsters_life_+%_final', [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '{0}% more Monster Life', '怪物生命总增 {0}%'),
    statEntry('map_monsters_damage_+%', [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '{0}% increased Monster Damage', '怪物伤害提高 {0}%'),
    statEntry('map_players_assaulted_by_sawblades', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'Players are assaulted by Bloodstained Sawblades', '玩家会受到血痕锯刃魔的袭击'),
    statEntry('map_rare_monsters_fracture_chance_%', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '{0}% chance for Rare Monsters to Fracture on death', '稀有怪物被击败时有 {0}% 的几率分裂'),
    statEntry('map_monsters_accuracy_rating_+%', [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      'Monsters have {0}% increased Accuracy Rating', '怪物的命中值提高 {0}%'),
    statEntry('map_players_spell_damage_%_suppressed', suppressPreventVariants, 0,
      'Players Prevent {0:+d}% of Suppressed Spell Damage', '玩家阻挡被压制的法术伤害 {0:+d}%'),
    statEntry('map_players_spell_damage_%_suppressed', suppressPreventVariants, 1,
      'Players have {0:+d}% to amount of Suppressed Spell Damage Prevented', '玩家阻挡被压制的法术伤害量 {0:+d}%'),
    statEntry('map_monsters_critical_strike_chance_+%', [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      'Monsters have {0}% increased Critical Strike Chance', '怪物暴击率提高 {0}%'),
    statEntry('map_monsters_critical_strike_multiplier_+', [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }], 0,
      '{0:+d}% to Monster Critical Strike Multiplier', '{0:+d}% 怪物暴击伤害加成'),
    statEntry('map_monsters_curse_effect_+%', curseEffectVariants, 0,
      'Curses have {0}% increased effect on Monsters', '诅咒对怪物的效果提高 {0}%'),
    statEntry('map_monsters_curse_effect_+%', curseEffectVariants, 1,
      'Curses have {0}% reduced effect on Monsters', '诅咒对怪物的效果降低 {0}%')
  ]
  const reportedSuppressedMap = `物品类别: 地图
稀 有 度: 稀有
淡隐航路
地图（16阶）
--------
异界掉落: +93% (augmented)
物品稀有度: +97% (augmented)
怪物群大小: +33% (augmented)
更多通货: +94% (augmented)
--------
物品等级: 84
--------
怪物等级: 83
--------
{ 基底属性 }
区域被起源者回忆影响 — 数值不可调整
--------
{ 前缀属性 "丰饶的" (等阶：1) }
怪物生命总增 92(90-100)%
{ 前缀属性 "残暴的" (等阶：1) }
怪物伤害提高 34(30-40)%
{ 前缀属性 "终极的" (等阶：1) }
玩家会受到血痕锯刃魔的袭击
{ 后缀属性 "裂片之" (等阶：1) }
稀有怪物被击败时有 25% 的几率分裂
{ 后缀属性 "迟钝之"— 攻擊 }
怪物的命中值提高 50%
玩家阻挡被压制的法术伤害量 -20%
（被压制的击中和异常状态，其施加的伤害会被阻挡 40%）
{ 后缀属性 "夺命之"— 傷害,暴擊 }
怪物暴击率提高 387(360-400)%
+42(41-45)% 怪物暴击伤害加成
{ 后缀属性 "咒印之" }
诅咒对怪物的效果提高 30%
--------
在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。`

  const { service, requests } = createIntlFixture(entries, catalog, 'suppressed-prevent-map')
  const { model } = await service.check({ text: reportedSuppressedMap, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(model.unknownStats, [])
  const suppressed = model.stats.find((stat) => stat.id === 'explicit.stat_286947568')
  assert.ok(suppressed)
  assert.deepEqual(suppressed.values, [-20])
  assert.equal(suppressed.displayText, '玩家阻挡被压制的法术伤害量 -20%')
  const curseEffect = model.stats.find((stat) => stat.id === 'explicit.stat_2999796964')
  assert.ok(curseEffect)
  assert.deepEqual(curseEffect.values, [-30])
  assert.equal(curseEffect.displayText, '诅咒对怪物的效果提高 30%')
  const filters = requests[0].query.query.stats.flatMap((group) => group.filters)
  const suppressedFilter = filters.find((filter) => filter.id === 'explicit.stat_286947568')
  assert.equal(suppressedFilter?.value.min, -20)
  assert.equal(suppressedFilter?.value.max, undefined)
  const curseFilter = filters.find((filter) => filter.id === 'explicit.stat_2999796964')
  assert.equal(curseFilter?.value.min, -30)
  assert.equal(curseFilter?.value.max, undefined)

  // 签名损坏时不得借用损坏条目匹配：只跳过该条件
  const tampered = entries.map((item) => item.id === 'map_players_spell_damage_%_suppressed' && item.field === 'variant:0'
    ? { ...item, sourceHash: '0'.repeat(64) }
    : item)
  const { service: strictService, requests: strictRequests } = createIntlFixture(tampered, catalog, 'suppressed-prevent-tampered')
  await assertSkipsUnknownModifier(strictService, reportedSuppressedMap,
    { baselineIds: createIntlFixture(entries, catalog).service.parse(reportedSuppressedMap).stats.map((stat) => stat.id) })
  assert.equal(strictRequests.length, 1)
})

test('signedVariantMultiplier 正确处理复合 handler 并拒绝额外条件不同或缩放不等的变体', () => {
  const make = (id, ids, variants, index, en) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    stats: { ids, variants }
  })
  const doubleVariants = [
    { condition: '1|#', handlers: 'double 1', placeholders: ['%', '{0}'] },
    { condition: '#|-1', handlers: 'negate_and_double 1 canonical_line', placeholders: ['%', '{0}'] }
  ]
  assert.equal(
    signedVariantMultiplier(
      make('mre', ['mre'], doubleVariants, 0, '{0}% reduced Mana Reservation Efficiency'),
      make('mre', ['mre'], doubleVariants, 1, '{0}% increased Mana Reservation Efficiency')
    ),
    -1
  )
  // 无 catalog 时仅允许已取反的源端转向正向，不允许同号或正向反翻
  assert.equal(
    signedVariantMultiplier(
      make('mre', ['mre'], doubleVariants, 0, '{0}% reduced Mana Reservation Efficiency'),
      make('mre', ['mre'], doubleVariants, 1, '{0}% increased Mana Reservation Efficiency'),
      { allowSameSign: false, requireNegatedSource: true }
    ),
    null
  )
  // 多 stat 块的附加条件不同（!0 vs 0）不得桥接
  const flaskVariants = [
    { condition: '# 0', handlers: '', placeholders: ['{0:+d}'] },
    { condition: '# !0', handlers: '', placeholders: ['{0:+d}'] }
  ]
  assert.equal(
    signedVariantMultiplier(
      make('flask_charges', ['a', 'b'], flaskVariants, 1, '{0:+d} to Maximum Charges. -1 to this value when used'),
      make('flask_charges', ['a', 'b'], flaskVariants, 0, '{0:+d} to Maximum Charges')
    ),
    null
  )
  // 缩放 handler 不一致不得桥接
  const mismatchedScale = [
    { condition: '1|#', handlers: 'double 1', placeholders: ['%', '{0}'] },
    { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }
  ]
  assert.equal(
    signedVariantMultiplier(
      make('scale_mismatch', ['s'], mismatchedScale, 1, '{0}% reduced X'),
      make('scale_mismatch', ['s'], mismatchedScale, 0, '{0}% increased X')
    ),
    null
  )
})

test('国际服系统性修复：无编号占位符、宽泛前驱特例变体、多行提醒、弹窗状态与非物品表歧义隔离', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (table, id, variants, index, en, cn, tw = '') => ({
    kind: 'stat',
    table,
    id,
    field: `variant:${index}`,
    en,
    cn,
    tw,
    sourceHash: hash(en),
    stats: { ids: [id], variants }
  })
  const datEntry = (table, id, field, en, cn, tw = '') => ({
    kind: 'dat', table, id, field, en, cn, tw, sourceHash: hash(en)
  })

  const wardVariants = [
    { condition: '1|#', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100', handlers: '', placeholders: [] }
  ]
  const hexVariants = [
    { condition: '!0 #', handlers: 'plus_two_hundred 2 canonical_stat 2', placeholders: ['%', '{1}'] }
  ]
  const entries = [
    datEntry('baseitemtypes', 'Metadata/Items/Rings/RingAtlas2', 'Name', 'Steel Ring', '合金戒指', '合金戒指'),
    datEntry('baseitemtypes', 'Metadata/Items/Jewels/JewelPrismatic', 'Name', 'Prismatic Jewel', '三相珠宝', '三相珠寶'),
    datEntry('words', 'hash:mark-of-the-elder', 'Text2', 'Mark of the Elder', '裂界之印', '尊師印記'),
    datEntry('flavourtext', 'FlavourMarkOfTheElder', 'Text', 'Be not stirred by the Void.', '不要被虚无所扰乱。', '不要被虛無所擾亂。'),
    datEntry('clientstrings', 'ItemPopupCannotUseItem', 'Text',
      'You cannot use this item. Its stats will be ignored',
      '你无法使用这项装备, 它的数值将被忽略',
      '你無法使用這項裝備，它的數值將被忽略'),
    datEntry('clientstrings', 'ItemPopupDredged', 'Text', 'Dredge', '打捞', '打撈'),
    datEntry('clientstrings', 'ItemPopupDredgedAdvancedDescription', 'Text',
      'Dredged items are dropped if you die or leave the Fathomless Depths in any way other via the Bathysphere.',
      '若你死亡，或未通过潜航球便以其他方式离开无尽深渊，你打捞出的物品将会掉落。',
      '打撈上的物品會於你死亡時或以潛水球以外的途徑離開極深海淵時掉落。'),
    datEntry('remindertext', 'ReminderTextKeystoneDivineFlesh', 'Text',
      '(All Damage taken bypasses Energy Shield\n50% of Elemental Damage taken as Chaos Damage\n+5% to maximum Chaos Resistance)',
      '（受到的所有伤害穿透能量护盾\n受到的 50% 元素伤害视为混沌伤害\n最大混沌抗性 +5%）',
      '（全部承受傷害無視能量護盾\n承受 50% 元素傷害視為混沌傷害\n+5% 最大混沌抗性）'),
    // 无编号占位符 {} 与 {:+d}
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'action_speed_+%_while_affected_by_haste',
      [{ condition: '1|#', handlers: '', placeholders: ['%', '{}'] }], 0,
      '{}% increased Action Speed while affected by Haste',
      '受到迅捷光环影响时，行动速度加快{}%',
      '受到迅捷影響時，增加 {}% 行動速度'),
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'local_bleeding_ailment_dot_multiplier_+',
      [{ condition: '#', handlers: '', placeholders: ['%', '{:+d}'] }], 0,
      '{:+d}% to Damage over Time Multiplier for Bleeding from Hits with this Weapon',
      '用该武器击中时，流血的持续伤害加成 {:+d}%',
      '使用此武器的擊中 {:+d}% 流血持續傷害加成'),
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'damage_+%_with_bow_skills',
      [{ condition: '1|#', handlers: '', placeholders: ['%', '{}'] }], 0,
      '{}% increased Damage with Bow Skills',
      '',
      '弓類技能增加 {}% 傷害'),
    // 宽泛前驱 1|# 后的特例常量变体 100
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'restore_ward_on_hit_%', wardVariants, 0,
      '{0}% chance to Restore your Ward on Hit', '{0}% 的几率击中时恢复你的结界'),
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'restore_ward_on_hit_%', wardVariants, 1,
      'Restores your Ward on Hit', '击中时恢复你的结界'),
    // 非物品表污染（characterpanelstats + monster_stat_descriptions）与真实物品词缀共存
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'base_immune_to_chill',
      [{ condition: '#', handlers: '', placeholders: [] }], 0, 'Immune to Chill', '免疫冰缓'),
    statEntry('metadata/statdescriptions/monster_stat_descriptions.csd', 'base_avoid_chill_%',
      [{ condition: '#', handlers: '', placeholders: [] }], 0, 'Cannot be Chilled', '免疫冰缓'),
    datEntry('characterpanelstats', 'ChillAvoid', 'Text', 'Chill Avoidance', '免疫冰缓'),
    // 同一交易目录 ID 的双变体（stat_descriptions vs advanced_mod_stat_descriptions）
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'hexes_expire_on_reaching_200%_effect hex_remove_at_effect_variance', hexVariants, 0,
      'Non-Aura Hexes expire upon reaching {1}% of base Effect', '非光环魔蛊在达到基础效果 {1}% 时衰减'),
    statEntry('metadata/statdescriptions/advanced_mod_stat_descriptions.csd', 'hexes_expire_on_reaching_200%_effect hex_remove_at_effect_variance', hexVariants, 0,
      'Non-Aura Hexes expire upon reaching {1:+d}% of base Effect', '非光环魔蛊在达到基础效果 {1}% 时衰减'),
    // 触发技能带内联标记
    statEntry('metadata/statdescriptions/stat_descriptions.csd', 'local_display_trigger_tentacle_smash_on_kill_%_chance',
      [{ condition: '1|99', handlers: '', placeholders: ['%', '{0}'] }, { condition: '100|#', handlers: '', placeholders: [] }], 0,
      '{0}% chance to Trigger Level 20 [TentacleSmash::{0}|Tentacle Whip] on Kill',
      '击败敌人时有 {0}% 的几率触发 20 级[TentacleSmash::{0}|藤蔓抽击]',
      '擊殺時有 {0}% 機率觸發等級 20 的[TentacleSmash::{0}|觸手鞭擊]')
  ]

  const { service, requests } = createIntlFixture(entries, catalog, 'intl-systemic')
  const mixedItem = `物品类别: 戒指
稀 有 度: 传奇
裂界之印
合金戒指
--------
你无法使用这项装备, 它的数值将被忽略
--------
物品等级: 86
--------
{ 传奇属性 }
受到迅捷光环影响时，行动速度加快12%
用该武器击中时，流血的持续伤害加成 +18%
弓类技能增加 25% 伤害
免疫冰缓
击败敌人时有 20% 的几率触发 20 级藤蔓抽击 — 数值不可调整
（受到的所有伤害穿透能量护盾
受到的 50% 元素伤害视为混沌伤害
最大混沌抗性 +5%）
--------
不要被虚无所扰乱。
--------
打撈
打撈上的物品會於你死亡時或以潛水球以外的途徑離開極深海淵時掉落。
--------
裂界之器`

  const { model } = await service.check({ text: mixedItem, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(model.identity.name, 'Mark of the Elder')
  assert.equal(model.identity.type, 'Steel Ring')
  assert.deepEqual(model.unknownStats, [])
  assert.equal(requests.length, 1)
  const statIds = new Set(model.stats.map((stat) => stat.id))
  assert.ok(statIds.has('explicit.stat_1350938937'), '应保留触发 20 级藤蔓抽击词缀')
  assert.ok(statIds.has('explicit.stat_3510243006'), '免疫冰缓应排除非物品表污染命中 Immune to Chill')
  assert.ok(model.stats.some((stat) => stat.text.includes('Action Speed while affected by Haste') && stat.values[0] === 12))
  assert.ok(model.stats.some((stat) => stat.text.includes('Damage over Time Multiplier for Bleeding') && stat.values[0] === 18))
  assert.ok(model.stats.some((stat) => stat.text.includes('Damage with Bow Skills') && stat.values[0] === 25))

  // 验证宽泛前驱 1|# 后的特例常量变体 100 可被正常解析，且未知多行提醒仍阻断
  const dict = createLocalizationDictionary(entries)
  assert.equal(dict.toEnglish('击中时恢复你的结界'), 'Restores your Ward on Hit')
  assert.equal(
    dict.resolve('物品类别: 戒指\n稀 有 度: 稀有\n测试\n合金戒指\n--------\n{ 前缀属性 }\n非光环魔蛊在达到基础效果 200% 时衰减', { catalog }).text.split('\n').at(-1),
    'Non-Aura Hexes expire upon reaching 200% of base Effect'
  )
  const badMultilineReminder = mixedItem.replace('受到的 50% 元素伤害视为混沌伤害', '未知伪造提醒行')
  await assertSkipsUnknownModifier(service, badMultilineReminder,
    { unknown: /未知伪造提醒行/, baselineIds: service.parse(mixedItem).stats.map((stat) => stat.id) })
})

test('多行词缀在普通复制、详细混合块和单行中文映射多行英文场景下均合并命中官方目录并保留中文展示', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (id, en, cn, tw = '') => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: 'variant:0',
    en,
    cn,
    tw,
    sourceHash: hash(en),
    stats: { ids: [id], variants: [{ condition: '#', handlers: '', placeholders: [] }] }
  })
  const datEntry = (table, id, field, en, cn) => ({
    kind: 'dat', table, id, field, en, cn, sourceHash: hash(en)
  })
  const entries = [
    datEntry('baseitemtypes', 'Metadata/Items/Rings/RingAtlas2', 'Name', 'Steel Ring', '合金戒指'),
    datEntry('words', 'hash:mark-of-the-elder', 'Text2', 'Mark of the Elder', '裂界之印'),
    statEntry('minions_have_same_num_of_charges_as_owner',
      'Minions count as having the same number of\nEndurance, Frenzy and Power Charges as you',
      '召唤生物的耐力球、狂怒球和暴击球\n视作与你相同'),
    statEntry('damage_removed_from_your_nearest_permanent_mercenary_before_life_or_es_%_if_their_current_life_is_higher_than_yours',
      "If your Mercenary's Life is higher than your own, {0}% of Damage from Hits is\ntaken from your Mercenary's Life before you",
      '若你佣兵的生命高于你自身，击中伤害的 {0}% 先从你佣兵的生命扣除'),
    statEntry('base_maximum_life', '{0:+d} to maximum Life', '{0:+d} 最大生命')
  ]
  const { service } = createIntlFixture(entries, catalog, 'multiline-stats')

  // 1. 普通复制（无 {...} 词缀头）：两行多行词缀 + 单行中文映射两行英文 + 普通单行词缀
  const plainCopy = `物品类别: 戒指
稀 有 度: 传奇
裂界之印
合金戒指
--------
物品等级: 86
--------
召唤生物的耐力球、狂怒球和暴击球
视作与你相同
+50 最大生命`
  const plainRes = await service.check({ text: plainCopy, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(plainRes.model.unknownStats, [])
  const minionStat = plainRes.model.stats.find((s) => s.id === 'explicit.stat_2797097751')
  assert.ok(minionStat, '普通复制的多行词缀应合并命中 explicit.stat_2797097751')
  assert.equal(minionStat.displayText, '召唤生物的耐力球、狂怒球和暴击球\n视作与你相同')
  assert.ok(plainRes.model.stats.some((s) => s.id === 'explicit.stat_3299347043' && s.values[0] === 50))

  // 2. 详细复制（单个 {...} 块内混合多行词缀 + 另一条单行词缀）
  const detailedMixed = `物品类别: 戒指
稀 有 度: 传奇
裂界之印
合金戒指
--------
物品等级: 86
--------
{ 传奇属性 }
召唤生物的耐力球、狂怒球和暴击球
视作与你相同
+50 最大生命`
  const detailedRes = await service.check({ text: detailedMixed, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(detailedRes.model.unknownStats, [])
  assert.ok(detailedRes.model.stats.some((s) => s.id === 'explicit.stat_2797097751'))
  assert.ok(detailedRes.model.stats.some((s) => s.id === 'explicit.stat_3299347043' && s.values[0] === 50))
})

test('繁体中文官方阶级地图（地圖（階級 16）含空格及前后缀变体）与三件真实反馈地图完整解析并查价', async () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (id, variants, index, en, tw) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    tw,
    sourceHash: hash(en),
    stats: { ids: id.split(' '), variants }
  })
  const datEntry = (table, id, field, en, tw) => ({
    kind: 'dat', table, id, field, en, tw, sourceHash: hash(en)
  })
  const stealChargeVariants = [
    { condition: '1|99', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: '', placeholders: [] }
  ]
  const ailmentVariants = [
    { condition: '1|99', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: '', placeholders: [] }
  ]
  const critExtraVariants = [
    { condition: '1|#', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }
  ]
  const projVariants = [
    { condition: '# 0', handlers: '', placeholders: ['{0}'] },
    { condition: '0 #', handlers: '', placeholders: ['{1}'] },
    { condition: '# #', handlers: '', placeholders: ['{0}'] }
  ]
  const shrineVariants = [
    { condition: '1', handlers: '', placeholders: [] },
    { condition: '2|#', handlers: '', placeholders: ['{0}'] }
  ]
  // 故意不提供 MapKeyTier16 / ItemDisplayMapDropScalingBonus / ItemDisplayMapScarabDropBonus，
  // 验证 resolveTieredMap 与静态标签可直接覆盖繁中官方写法（地圖（階級 16）、輿圖掉落物、更多 綢帶）。
  const entries = [
    datEntry('clientstrings', 'QualityItem', 'Text', 'Superior {0}', '精良的 {0}'),
    datEntry('clientstrings', 'ItemDescriptionMap', 'Text',
      'Travel to a Map of this tier or lower by using this in a personal Map Device. Maps can only be used once. ',
      '透過個人的地圖裝置來使用這張地圖以前往這個階級或更低的該地圖。每張地圖只能被使用一次。'),
    datEntry('remindertext', 'ReminderTextCurseEnfeeble', 'Text',
      "(Enfeeble is a Hex which reduces the targets' Accuracy Rating by 10% and Damage by 15%, or 9% on Rare or Unique targets. It lasts 8 seconds)",
      '（衰弱為咒術，減少 10% 目標命中率和 15% 傷害，或 9% 對稀有或傳奇目標。衰弱持續 8 秒）'),
    statEntry('map_zana_influence', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      "Area is Influenced by the Originator's Memories", '區域受到開創者的記憶影響'),
    statEntry('map_monsters_base_block_%', [{ condition: '#', handlers: '', placeholders: ['%', '{0:+d}'] }], 0,
      'Monsters have {0:+d}% Chance to Block Attack Damage', '怪物 {0:+d}% 攻擊傷害格擋率'),
    statEntry('map_monsters_%_chance_to_inflict_status_ailments', ailmentVariants, 0,
      'Monsters have a {0}% chance to Ignite, Freeze and Shock on Hit', '擊中時，怪物有 {0}% 機率點燃、冰凍和感電'),
    statEntry('map_monsters_additional_physical_damage_reduction', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '+{0}% Monster Physical Damage Reduction', '+{0}% 怪物物理傷害減免'),
    statEntry('map_monsters_additional_chaos_resistance', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '+{0}% Monster Chaos Resistance', '+{0}% 怪物的混沌抗性'),
    statEntry('map_monsters_additional_elemental_resistance', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '+{0}% Monster Elemental Resistances', '+{0}% 怪物的元素抗性'),
    statEntry('map_player_periodically_affected_by_random_marks', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'Area contains patches of moving Marked Ground, inflicting random Marks', '區域內含有數片會施加隨機印記的移動印記地面'),
    statEntry('map_monsters_base_self_critical_strike_multiplier_-%', critExtraVariants, 0,
      'Monsters take {0}% reduced Extra Damage from Critical Strikes', '減少 {0}% 怪物承受的暴擊傷害'),
    statEntry('map_monsters_steal_charges', stealChargeVariants, 0,
      'Monsters have {0}% chance to steal Power, Frenzy and Endurance charges on Hit',
      '怪物擊中時有 {0}% 機率偷取暴擊、狂怒和耐力球'),
    statEntry('map_monsters_steal_charges', stealChargeVariants, 1,
      'Monsters steal Power, Frenzy and Endurance charges on Hit',
      '怪物擊中時偷取暴擊、狂怒和耐力球'),
    statEntry('map_monsters_life_+%_final', [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      '{0}% more Monster Life', '{0}% 更多怪物生命'),
    statEntry('map_monsters_%_physical_damage_to_add_as_fire', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      'Monsters deal {0}% extra Physical Damage as Fire', '怪物造成 {0}% 額外物理傷害視為火焰'),
    statEntry('map_monsters_area_of_effect_+%', [{ condition: '#', handlers: '', placeholders: ['%', '{0}'] }], 0,
      'Monsters have {0}% increased Area of Effect', '增加怪物 {0}% 範圍效果'),
    statEntry('map_monsters_additional_number_of_projecitles map_players_additional_number_of_projectiles', projVariants, 0,
      'Monsters fire {0} additional Projectiles', '怪物發射 {0} 額外投射物'),
    statEntry('map_unique_monsters_have_X_shrine_effects', shrineVariants, 0,
      'Unique Monsters have a random Shrine Buff', '傳奇怪物有 1 個隨機神殿效果'),
    statEntry('map_supporter_maven_follower', [{ condition: '#', handlers: '', placeholders: [] }], 0,
      'The Maven interferes with Players', '釋界干擾玩家'),
    statEntry('map_player_has_level_X_enfeeble', [{ condition: '#', handlers: 'reminderstring ReminderTextCurseEnfeeble', placeholders: [] }], 0,
      'Players are Cursed with Enfeeble', '玩家被衰弱詛咒')
  ]

  // 样例 1：普通 T16 繁中地图（FB-20261227-8264C46C）
  const normalTwMap = `物品種類: 地圖
稀有度: 普通
地圖（階級 16）
--------
物品等級: 84
--------
怪物等級：83
--------
{ 固定詞綴 }
區域受到開創者的記憶影響 — 無法使用的值
--------
透過個人的地圖裝置來使用這張地圖以前往這個階級或更低的該地圖。每張地圖只能被使用一次。`

  // 样例 2：稀有 T16 繁中地图（FB-20261227-34085AA5）
  const rareTwMapWithThreads = `物品種類: 地圖
稀有度: 稀有
勝利方位角
地圖（階級 16）
--------
輿圖掉落物: +75% (augmented)
物品稀有度: +66% (augmented)
怪物群大小: +29% (augmented)
更多地圖: +35% (augmented)
更多 綢帶: +36% (augmented)
更多通貨: +47% (augmented)
--------
物品等級: 84
--------
怪物等級：83
--------
{ 固定詞綴 }
區域受到開創者的記憶影響 — 無法使用的值
--------
{ 前綴 "堅定的"(階層：1) }
怪物 +50% 攻擊傷害格擋率
{ 前綴 "重權的"— 元素,火焰,冰冷,閃電,異常狀態 }
擊中時，怪物有 20% 機率點燃、冰凍和感電
{ 前綴 "受保護的"(階層：1) }
+50% 怪物物理傷害減免
+35% 怪物的混沌抗性
+55% 怪物的元素抗性
{ 後綴 "印記之"(階層：1) }
區域內含有數片會施加隨機印記的移動印記地面
{ 後綴 "堅韌之"(階層：1) }
減少 41(35-45)% 怪物承受的暴擊傷害
{ 後綴 "削弱之" }
怪物擊中時偷取暴擊、狂怒和耐力球
--------
透過個人的地圖裝置來使用這張地圖以前往這個階級或更低的該地圖。每張地圖只能被使用一次。`

  // 样例 3：稀有 T16 繁中地图（FB-20261227-6F4DC90A）
  const rareTwMapWithEnfeeble = `物品種類: 地圖
稀有度: 稀有
災病雕刻
地圖（階級 16）
--------
輿圖掉落物: +87% (augmented)
物品稀有度: +97% (augmented)
怪物群大小: +48% (augmented)
更多地圖: +35% (augmented)
更多通貨: +47% (augmented)
--------
物品等級: 84
--------
怪物等級：83
--------
{ 固定詞綴 }
區域受到開創者的記憶影響 — 無法使用的值
--------
{ 前綴 "豐饒的"(階層：1) }
91(90-100)% 更多怪物生命
{ 前綴 "燃燒"— 傷害,物理,元素,火焰 }
怪物造成 95(90-110)% 額外物理傷害視為火焰
{ 前綴 "放大的"(階層：1) }
增加怪物 100% 範圍效果
怪物發射 2 額外投射物
{ 後綴 "支配之"(階層：1) }
傳奇怪物有 1 個隨機神殿效果
{ 後綴 "珍藏之"(階層：1) }
釋界干擾玩家
{ 後綴 "衰弱之"— 法術,詛咒 }
玩家被衰弱詛咒
（衰弱為咒術，減少 10% 目標命中率和 15% 傷害，或 9% 對稀有或傳奇目標。衰弱持續 8 秒）
--------
透過個人的地圖裝置來使用這張地圖以前往這個階級或更低的該地圖。每張地圖只能被使用一次。`

  const { service, requests } = createIntlFixture(entries, catalog, 'tw-tiered-map')

  const res1 = await service.check({ text: normalTwMap, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(res1.model.unknownStats, [])
  assert.equal(res1.model.item.baseType, 'Map')
  assert.equal(res1.model.item.mapTier, 16)
  assert.deepEqual(requests[0].query.query.filters.map_filters.filters.map_tier, { min: 16, max: 16 })

  const res2 = await service.check({ text: rareTwMapWithThreads, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(res2.model.unknownStats, [])
  assert.equal(res2.model.item.baseType, 'Map')
  assert.equal(res2.model.item.mapTier, 16)
  assert.equal(res2.model.item.atlasDrops, 75)
  assert.ok(res2.model.stats.some((s) => s.id === 'implicit.stat_2696470877'))
  assert.ok(res2.model.stats.some((s) => s.id === 'pseudo.pseudo_map_more_map_drops' && s.values[0] === 35))
  assert.ok(res2.model.stats.some((s) => s.id === 'pseudo.pseudo_map_more_currency_drops' && s.values[0] === 47))
  const threads = res2.model.stats.find(stat => stat.id === 'pseudo.pseudo_map_more_scarab_drops')
  assert.deepEqual(threads.values, [36])
  assert.equal(threads.enabled, false)
  assert.ok(!requests[1].query.query.stats.flatMap(group => group.filters).some(filter => filter.id === threads.id))

  threads.enabled = true
  await service.check({ model: res2.model, league: 'Covens' })
  const selected = requests.at(-1).query.query.stats.flatMap(group => group.filters).filter(filter => filter.id === threads.id)
  assert.deepEqual(selected.map(filter => filter.value.min), [36])

  const res3 = await service.check({ text: rareTwMapWithEnfeeble, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(res3.model.unknownStats, [])
  assert.equal(res3.model.item.baseType, 'Map')
  assert.equal(res3.model.item.mapTier, 16)
  assert.equal(res3.model.item.atlasDrops, 87)
  assert.ok(res3.model.stats.some((s) => s.id === 'implicit.stat_2696470877'))

  // 覆盖各类繁简阶级地图变体与前缀组合
  const dict = createLocalizationDictionary(entries)
  for (const [rawLine, expected] of [
    ['地圖（階級 16）', 'Map (Tier 16)'],
    ['地圖（階級16）', 'Map (Tier 16)'],
    ['地圖(階級 16)', 'Map (Tier 16)'],
    ['地图（阶级 16）', 'Map (Tier 16)'],
    ['凋落的 地圖（階級 16）', 'Blighted Map (Tier 16)'],
    ['凋落蔓延的 地圖（階級 16）', 'Blight-ravaged Map (Tier 16)'],
    ['菌潮滅絕 地圖（階級 16）', 'Blight-ravaged Map (Tier 16)'],
    ['精良的 地圖（階級 16）', 'Superior Map (Tier 16)']
  ]) {
    const sample = `物品種類: 地圖\n稀有度: 普通\n${rawLine}\n--------\n物品等級: 84`
    const translated = dict.resolve(sample, { catalog }).text
    assert.ok(translated.split(/\r?\n/).includes(expected), `${rawLine} 应还原为 ${expected}，实际：\n${translated}`)
  }

  // 直接解析繁中地图文本也能提取 mapTier
  const parsedDirect = parseItemInfo(normalTwMap)
  assert.equal(parsedDirect.mapTier, 16)
})

test('工单 FB-20261227-33572FB9 同源国际服/繁中秽生传奇（含 legacy 伴生项）在标准与云端 VM 沙箱规则下均准确查价', async () => {
  const sha = (value) => createHash('sha256').update(value).digest('hex')
  const entries = [
    { kind: 'dat', table: 'clientstrings', id: 'MutatedUniqueName', field: 'Text', en: 'Foulborn {0}', cn: '秽生{0}', tw: '穢生{0}', sourceHash: sha('Foulborn {0}') },
    { kind: 'dat', table: 'itemclasses', id: 'Quiver', field: 'Name', en: 'Quivers', cn: '箭袋', tw: '箭袋', sourceHash: sha('Quivers') },
    { kind: 'dat', table: 'itemclasses', id: 'Jewel', field: 'Name', en: 'Jewels', cn: '珠宝', tw: '珠寶', sourceHash: sha('Jewels') },
    { kind: 'dat', table: 'words', id: 'SoulStrike', field: 'Text', en: 'Soul Strike', cn: '灵魂打击', tw: '靈魂打擊', sourceHash: sha('Soul Strike') },
    { kind: 'dat', table: 'words', id: 'ToDust', field: 'Text', en: 'To Dust', cn: '化为尘埃', tw: '塵歸塵', sourceHash: sha('To Dust') },
    { kind: 'dat', table: 'baseitemtypes', id: 'QuiverNew9', field: 'Name', en: 'Spike-Point Arrow Quiver', cn: '刺锋箭袋', tw: '刺鋒箭袋', sourceHash: sha('Spike-Point Arrow Quiver') },
    { kind: 'dat', table: 'baseitemtypes', id: 'JewelInt', field: 'Name', en: 'Cobalt Jewel', cn: '钴蓝珠宝', tw: '鈷藍珠寶', sourceHash: sha('Cobalt Jewel') },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'energy_shield_recharge_start_on_skill_use', field: 'text', en: '{0}% chance for Energy Shield Recharge to start when you use a Skill', cn: '当你使用技能时，能量护盾有 {0}% 的几率开始充能', tw: '當你使用技能時，能量護盾有 {0}% 機率開始充能', sourceHash: sha('{0}% chance for Energy Shield Recharge to start when you use a Skill') }
  ]

  const twFoulbornSoulStrike = `物品種類: 箭袋
稀有度: 傳奇
穢生靈魂打擊
刺鋒箭袋
--------
物品等級: 77
--------
{ 穢生傳奇詞綴 — 防禦, 能量護盾 }
當你使用技能時，能量護盾有 13(10-15)% 機率開始充能`

  const enFoulbornToDust = `Item Class: Jewels
Rarity: Unique
Foulborn To Dust
Cobalt Jewel
--------
Item Level: 83
--------
{ Foulborn Unique Modifier }
13(10-15)% chance for Energy Shield Recharge to start when you use a Skill`

  const { service, requests } = createIntlFixture(entries, catalog, 'foulborn-legacy-sibling')
  const twRes = await service.check({ text: twFoulbornSoulStrike, league: 'Covens' })
  assert.equal(twRes.model.identity.name, 'Soul Strike')
  assert.equal(twRes.model.identity.type, 'Spike-Point Arrow Quiver')
  assert.equal(twRes.model.facts.mutated, true)
  assert.equal(twRes.model.stateFilters.mutated, 'true')
  assert.deepEqual(twRes.model.unknownStats, [])
  assert.equal(requests[0].query.query.name, 'Soul Strike')
  assert.equal(requests[0].query.query.type, 'Spike-Point Arrow Quiver')
  assert.equal(requests[0].query.query.filters.misc_filters.filters.mutated.option, 'true')

  const enRes = await service.check({ text: enFoulbornToDust, league: 'Covens' })
  assert.equal(enRes.model.identity.name, 'To Dust')
  assert.equal(enRes.model.identity.type, 'Cobalt Jewel')
  assert.equal(enRes.model.stateFilters.mutated, 'true')
  assert.equal(requests[1].query.query.name, 'To Dust')

  // 云端 analysisRules VM 沙箱热更兼容性验证（覆盖国服工单原始文本与国际服繁中同源样本）
  const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const cnTicketText = `物品类别: 箭袋
稀 有 度: 传奇
秽生灵魂打击
刺锋箭袋
--------
需求:
等级: 64
--------
物品等级: 77
--------
{ 基底属性 — 攻击, 暴击 }
弓类攻击的暴击率提高 29(20-30)%
--------
{ 传奇属性 — 防御, 能量护盾 }
+114(100-120) 最大能量护盾
{ 传奇属性 — 属性 }
+30 敏捷
{ 传奇属性 — 伤害, 混沌, 攻击 }
攻击附加 15(13-18) - 32(26-32) 基础混沌伤害
{ 传奇属性 — 攻击, 速度 }
攻击速度加快 9(8-12)%
{ 传奇属性 — 防御, 能量护盾 }
能量护盾充能率降低 40%
{ 秽生传奇词缀 — 防御, 能量护盾 }
当你使用技能时，能量护盾有 13(10-15)% 的几率开始充能
--------
于此乱世之中，
灵魂升华远胜肉体淬炼。
--------
出售获得通货:非绑定`

  const cnParsed = vmEngine.parseItemInfo(cnTicketText)
  const cnModel = vmEngine.createPriceCheckModel(cnParsed, cnCatalog)
  const cnQuery = vmEngine.buildOfficialTradeQuery(cnModel)
  assert.equal(cnModel.identity.name, '灵魂打击')
  assert.equal(cnModel.identity.type, '刺锋箭袋')
  assert.equal(cnModel.identity.displayName, '秽生灵魂打击')
  assert.deepEqual(cnModel.unknownStats, [])
  assert.equal(cnQuery.query.name, '灵魂打击')
  assert.equal(cnQuery.query.type, '刺锋箭袋')
  assert.equal(cnQuery.query.filters.misc_filters.filters.mutated.option, 'true')

  const vmDict = vmEngine.createLocalizationDictionary(entries)
  const vmTwResolved = vmDict.resolve(twFoulbornSoulStrike, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  const vmTwModel = vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(vmTwResolved.text), catalog)
  assert.equal(vmTwModel.identity.name, 'Soul Strike')
  assert.equal(vmTwModel.identity.type, 'Spike-Point Arrow Quiver')
  assert.equal(vmTwModel.stateFilters.mutated, 'true')

  // 未知秽生传奇在 VM 沙箱下仍严格拦截
  assert.throws(
    () => vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(cnTicketText.replace('秽生灵魂打击', '秽生不存在的传奇')), cnCatalog),
    /无法识别秽生传奇/
  )
})

test('国际服与国服辅助宝石全半角标点变体（含工单 FB-20261230-B3176731 / B5EC9B65 原文）及 VM 沙箱规则包验真', async () => {
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  const entries = [
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Gems/SupportGemFasterAttack', field: 'Name', en: 'Faster Attacks Support', cn: '快速攻击（辅）', tw: '快速攻擊輔助', sourceHash: sha('Faster Attacks Support') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Gems/SupportGemHighImpactMineSupport', field: 'Name', en: 'High-Impact Mine Support', cn: '高爆地雷（辅）', tw: '高能地雷輔助', sourceHash: sha('High-Impact Mine Support') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Gems/SupportGemGreaterMultipleProjectilesPlus', field: 'Name', en: 'Awakened Greater Multiple Projectiles Support', cn: '高阶多重投射（强辅）', tw: '覺醒．高階多重投射輔助', sourceHash: sha('Awakened Greater Multiple Projectiles Support') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Gems/SkillGemVaalFireball', field: 'Name', en: 'Vaal Fireball', cn: '瓦尔：火球', tw: '瓦爾．火球', sourceHash: sha('Vaal Fireball') },
    { kind: 'dat', table: 'gemeffects', id: 'FireballAltX', field: 'Name', en: 'Fireball of Radiation', cn: '辐射之火球', tw: '火球．輻射', sourceHash: sha('Fireball of Radiation') },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Armours/Gloves/GlovesStrDexInt1', field: 'Name', en: 'Runic Gauntlets', cn: '符文护手', tw: '符文護手', sourceHash: sha('Runic Gauntlets') },
    { kind: 'dat', table: 'grantedeffects', id: 'SupportFasterAttacks', field: 'SupportName', en: 'Faster Attacks Support', cn: '快速攻击（辅）', tw: '快速攻擊輔助', sourceHash: sha('Faster Attacks Support') },
    { kind: 'dat', table: 'clientstrings', id: 'ModGrantsSupportEffectWithLevel', field: 'Text', en: 'Socketed Gems are Supported by Level {1} {0}', cn: '镶嵌的宝石被 {1} 级 {0} 辅助', tw: '插槽中的寶石被等級 {1} 的 {0} 輔助', sourceHash: sha('Socketed Gems are Supported by Level {1} {0}') }
  ]

  // 工单 FB-20261230-B3176731 真实原文：半角 (辅)
  const fasterAttacksTicket = `物品类别: 辅助宝石
稀 有 度: 宝石
快速攻击(辅)
--------
攻击, 辅助
等级: 1
消耗及保留加成: 110%
品质: +20% (augmented)
--------
需求:
等级: 8
敏捷: 18
--------
辅助攻击技能
--------
被辅助技能的攻击速度加快 20%

品质额外效果：
被辅助技能的攻击速度加快 10(0-10)%
--------
经验值: 1/3,231
--------
这是一颗辅助宝石。它并不会为你的角色增加属性数值，但会强化与其连接的技能宝石。将其放置于物品上同样颜色的插槽并连接想要强化的技能宝石。点击右键从插槽中移除。`

  // 工单 FB-20261230-B5EC9B65 真实原文：半角 (辅)
  const highImpactMineTicket = `物品类别: 辅助宝石
稀 有 度: 宝石
高爆地雷(辅)
--------
地雷, 辅助, 效果区域, 光环
等级: 1
消耗及保留加成: 65%
品质: +20% (augmented)
--------
需求:
等级: 31
敏捷: 23
智慧: 33
--------
辅助法术技能，或使用弓箭和法杖的攻击技能。你将投掷地雷，并使用被辅助技能来引爆。
--------
辅助攻击技能不能使用在近战武器上
地雷持续 5 秒
被辅助技能获得基础保留效果，等于基础魔力和生命消耗
被辅助技能的地雷基础引爆时间为 0.25 秒
被辅助技能的伤害总降 60%
被辅助的技能使每个地雷有 2% 的几率对附近被击中的敌人造成双倍伤害，最高 100%

品质额外效果：
地雷伤害提高 10(0-10)%
--------
经验值: 1/285,815
--------
这是一颗辅助宝石。它并不会为你的角色增加属性数值，但会强化与其连接的技能宝石。将其放置于物品上同样颜色的插槽并连接想要强化的技能宝石。点击右键从插槽中移除。`

  const { service, requests } = createIntlFixture(entries, catalog, 'support-gem-halfwidth-parens')

  const res1 = await service.check({ text: fasterAttacksTicket, league: 'Covens' })
  assert.equal(res1.model.identity.type, 'Faster Attacks Support')
  assert.equal(res1.model.identity.category, 'gem.supportgem')
  assert.equal(res1.model.item.gemLevel, 1)
  assert.equal(res1.model.item.quality, 20)
  assert.equal(requests[0].query.query.type, 'Faster Attacks Support')

  const res2 = await service.check({ text: highImpactMineTicket, league: 'Covens' })
  assert.equal(res2.model.identity.type, 'High-Impact Mine Support')
  assert.equal(res2.model.identity.category, 'gem.supportgem')
  assert.equal(res2.model.item.gemLevel, 1)
  assert.equal(res2.model.item.quality, 20)
  assert.equal(requests[1].query.query.type, 'High-Impact Mine Support')

  // 同类宝石全半角标点变体：强辅半角、括号前空格、觉醒中点、瓦尔半角冒号、无空格组合宝石
  const variants = [
    ['物品类别: 辅助宝石\n稀 有 度: 宝石\n快速攻击 (辅)\n--------\n等级: 20\n品质: +20% (augmented)', 'Faster Attacks Support', 'gem.supportgem'],
    ['物品类别: 辅助宝石\n稀 有 度: 宝石\n高阶多重投射(强辅)\n--------\n等级: 1\n品质: +20% (augmented)', 'Awakened Greater Multiple Projectiles Support', 'gem.supportgem'],
    ['物品类别: 辅助宝石\n稀 有 度: 宝石\n觉醒·高阶多重投射辅助\n--------\n等级: 1\n品质: +20% (augmented)', 'Awakened Greater Multiple Projectiles Support', 'gem.supportgem'],
    ['物品类别: 技能宝石\n稀 有 度: 宝石\n瓦尔:火球\n--------\n等级: 20\n品质: +20% (augmented)', 'Vaal Fireball', 'gem.activegem'],
    ['物品类别: 技能宝石\n稀 有 度: 宝石\n瓦尔:火球(辐射之火球)\n--------\n等级: 20\n品质: +20% (augmented)', 'Vaal Fireball', 'gem.activegem']
  ]
  for (const [text, expectedType, expectedCat] of variants) {
    const model = service.parse(text)
    assert.equal(model.identity.type, expectedType)
    assert.equal(model.identity.category, expectedCat)
  }
  const comboModel = service.parse('物品类别: 技能宝石\n稀 有 度: 宝石\n瓦尔:火球(辐射之火球)\n--------\n等级: 20\n品质: +20% (augmented)')
  assert.equal(comboModel.identity.discriminator, 'alt_x')

  // 词缀中的带空格半角辅助名也可准确映射
  const gloveWithSpacedSupport = `物品类别: 手套
稀 有 度: 稀有
测试 手套
符文护手
--------
物品等级: 85
--------
镶嵌的宝石被 20 级 快速攻击 (辅) 辅助`
  const gloveModel = service.parse(gloveWithSpacedSupport)
  assert.deepEqual(gloveModel.unknownStats, [])
  assert.ok(gloveModel.stats.some((stat) => stat.id.startsWith('explicit.') && stat.values.includes(20)))

  // 未知第三方改字辅助宝石仍严格拦截，绝不放行或误配
  assert.throws(
    () => service.parse(fasterAttacksTicket.replace('快速攻击(辅)', '魔改速攻(辅)')),
    (error) => error.code === 'LOCALIZATION_UNRESOLVED'
  )

  // 国服查价链路：半角 (辅) 自动规范为国服官方目录全角 （辅）
  const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const cnService = new PriceCheckService({
    catalog: cnCatalog,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {}, async search() { return { id: 'cn', total: 0, result: [] } }, async fetch() { return { result: [] } } }
  })
  assert.equal(cnService.parse(fasterAttacksTicket).identity.type, '快速攻击（辅）')
  assert.equal(cnService.parse(highImpactMineTicket).identity.type, '高爆地雷（辅）')

  // 云端 analysisRules VM 沙箱端到端验真（证明仅靠云端规则包热更即可修复线上 2.12.0/2.13.0 客户端）
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const vmDict = vmEngine.createLocalizationDictionary(entries)
  for (const [ticketText, expectedEn, expectedCn] of [
    [fasterAttacksTicket, 'Faster Attacks Support', '快速攻击（辅）'],
    [highImpactMineTicket, 'High-Impact Mine Support', '高爆地雷（辅）']
  ]) {
    const resolved = vmDict.resolve(ticketText, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
    const intlModel = vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(resolved.text), catalog)
    const intlQuery = vmEngine.buildOfficialTradeQuery(intlModel)
    assert.equal(intlModel.identity.type, expectedEn)
    assert.equal(intlQuery.query.type, expectedEn)

    const cnModel = vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(ticketText), cnCatalog)
    const cnQuery = vmEngine.buildOfficialTradeQuery(cnModel)
    assert.equal(cnModel.identity.type, expectedCn)
    assert.equal(cnQuery.query.type, expectedCn)
  }
})

test('古灵手套怒火基底与在场条件前缀在国际服简繁、国服及 VM 沙箱中稳定消歧为现行词缀 (Item 730)', async () => {
  const makeEntry = (kind, table, id, field, en, cn, tw, stats = null) => ({
    kind,
    table,
    id,
    field,
    en,
    cn,
    tw,
    sourceHash: createHash('sha256').update(en).digest('hex'),
    ...(stats ? { stats } : {})
  })
  const entries = [
    makeEntry('dat', 'baseitemtypes', 'Metadata/Items/Armours/Gloves/GlovesStr10', 'Name', 'Titan Gauntlets', '巨人护手', '巨人護手'),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'gain_x_rage_on_attack_hit', 'variant:0', 'Gain {0} Rage on Attack Hit', '攻击击中时获得 {0} 点怒火', '攻擊擊中時獲得 {0} 層盛怒', {
      ids: ['gain_x_rage_on_attack_hit'],
      variants: [{ condition: '#', handlers: 'reminderstring ReminderTextRage reminderstring ReminderTextRageOnHit', placeholders: ['{0}'] }]
    }),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'glove_implicit_gain_rage_on_attack_hit_cooldown_ms', 'variant:0', 'Gain 1 Rage on Hit with Attacks', '攻击击中时获得 1 点怒火', '攻擊擊中時獲得 1 層盛怒', {
      ids: ['glove_implicit_gain_rage_on_attack_hit_cooldown_ms'],
      variants: [{ condition: '#', handlers: 'reminderstring ReminderTextRage reminderstring ReminderTextRageOnHit', placeholders: [] }]
    }),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'base_maximum_life', 'variant:0', '{0:+d} to maximum Life', '{0:+d} 最大生命', '{0:+d} 最大生命', {
      ids: ['base_maximum_life'],
      variants: [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]
    }),
    makeEntry('dat', 'clientstrings', 'InfluenceStatConditionPresenceUniqueMonster', 'Text', 'While a Unique Enemy is in your Presence, {0}', '有一个传奇怪物出现在你面前：{0}', '在傳奇頭目面前時，{0}'),
    makeEntry('dat', 'clientstrings', 'InfluenceStatConditionPresenceCelestialBoss', 'Text', 'While a Pinnacle Atlas Boss is in your Presence, {0}', '有一个异界图鉴最终首领出现在你面前：{0}', '在巔峰頭目面前時，{0}')
  ]

  const buildGloves = (implicitBlock, { tw = false } = {}) => (tw
    ? [
        '物品種類: 手套',
        '稀有度: 稀有',
        '範例手套',
        '巨人護手',
        '--------',
        '物品等級: 85',
        '--------',
        implicitBlock,
        '--------',
        '+80 最大生命',
        '--------',
        '灼烙總督物品'
      ].join('\n')
    : [
        '物品类别: 手套',
        '稀 有 度: 稀有',
        '示例手套',
        '巨人护手',
        '--------',
        '物品等级: 85',
        '--------',
        implicitBlock,
        '--------',
        '+80 最大生命',
        '--------',
        '焚界者物品'
      ].join('\n'))

  const { service, requests } = createIntlFixture(entries, catalog, 'glove-rage-implicit')

  // 1. 简中 1 点怒火（普通复制 + Ctrl+Alt+C 带范围括号 + 2 点怒火）
  const cn1Text = buildGloves('攻击击中时获得 1 点怒火 (implicit)')
  const cn1Res = await service.check({ text: cn1Text, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(cn1Res.model.unknownStats, [])
  const cn1Stat = cn1Res.model.stats.find((stat) => stat.id === 'implicit.stat_2676601655')
  assert.ok(cn1Stat, '应解析为现行 implicit.stat_2676601655')
  assert.deepEqual(cn1Stat.values, [1])
  assert.equal(cn1Res.model.stats.some((stat) => stat.id === 'implicit.stat_2802161115'), false)
  const sentFilters = requests[0].query.query.stats.flatMap((group) => group.filters)
  assert.equal(sentFilters.find((filter) => filter.id === 'implicit.stat_2676601655')?.value?.min, 1)

  const cn1Advanced = service.parse(buildGloves('{ 焚界者基底属性 (次级) — 攻击 }\n攻击击中时获得 1(1-1) 点怒火 (implicit)'))
  assert.deepEqual(cn1Advanced.unknownStats, [])
  assert.deepEqual(cn1Advanced.stats.find((stat) => stat.id === 'implicit.stat_2676601655')?.values, [1])

  const cn2 = service.parse(buildGloves('攻击击中时获得 2 点怒火 (implicit)'))
  assert.deepEqual(cn2.unknownStats, [])
  assert.deepEqual(cn2.stats.find((stat) => stat.id === 'implicit.stat_2676601655')?.values, [2])

  // 2. 繁中 1 層盛怒
  const tw1 = service.parse(buildGloves('攻擊擊中時獲得 1 層盛怒 (implicit)', { tw: true }))
  assert.deepEqual(tw1.unknownStats, [])
  assert.deepEqual(tw1.stats.find((stat) => stat.id === 'implicit.stat_2676601655')?.values, [1])

  // 3. 同类古灵在场条件（Unique Enemy / Pinnacle Atlas Boss，简繁与全半角标点）
  const uniquePresenceCn = service.parse(buildGloves('有一个传奇怪物出现在你面前：攻击击中时获得 1 点怒火 (implicit)'))
  assert.deepEqual(uniquePresenceCn.unknownStats, [])
  assert.deepEqual(uniquePresenceCn.stats.find((stat) => stat.id === 'implicit.stat_2206516141')?.values, [1])

  const uniquePresenceTw = service.parse(buildGloves('在傳奇頭目面前時，攻擊擊中時獲得 2 層盛怒 (implicit)', { tw: true }))
  assert.deepEqual(uniquePresenceTw.unknownStats, [])
  assert.deepEqual(uniquePresenceTw.stats.find((stat) => stat.id === 'implicit.stat_2206516141')?.values, [2])

  const bossPresenceCn = service.parse(buildGloves('有一个异界图鉴最终首领出现在你面前：攻击击中时获得 3 点怒火 (implicit)'))
  assert.deepEqual(bossPresenceCn.unknownStats, [])
  assert.deepEqual(bossPresenceCn.stats.find((stat) => stat.id === 'implicit.stat_3344624374')?.values, [3])

  // 4. 英文客户端永久区旧手套保持原 stat ID，不受中文消歧影响
  const legacyEnModel = service.parse([
    'Item Class: Gloves',
    'Rarity: Rare',
    'Legacy Gloves',
    'Titan Gauntlets',
    '--------',
    'Item Level: 85',
    '--------',
    'Gain 1 Rage on Hit with Attacks (implicit)',
    '--------',
    '+80 to maximum Life',
    '--------',
    'Searing Exarch Item'
  ].join('\n'))
  assert.deepEqual(legacyEnModel.unknownStats, [])
  assert.ok(legacyEnModel.stats.some((stat) => stat.id === 'implicit.stat_2802161115'))
  assert.equal(legacyEnModel.stats.some((stat) => stat.id === 'implicit.stat_2676601655'), false)

  // 5. 词库仅存在旧版条目（无现行词条）时仍正常命中旧版，未签名 Presence 前缀不生效
  const legacyOnlyDict = createLocalizationDictionary([entries[0], entries[2], entries[3]])
  assert.equal(legacyOnlyDict.toEnglish('攻击击中时获得 1 点怒火'), 'Gain 1 Rage on Hit with Attacks')
  const unsignedPresenceEntries = entries.map((item) => (
    item.id === 'InfluenceStatConditionPresenceUniqueMonster' ? { ...item, sourceHash: '' } : item
  ))
  const unsignedPresenceDict = createLocalizationDictionary(unsignedPresenceEntries)
  const unsignedRes = unsignedPresenceDict.resolve(
    buildGloves('有一个传奇怪物出现在你面前：攻击击中时获得 1 点怒火 (implicit)'),
    { catalog, allowUnresolvedModifiers: true }
  )
  assert.ok(unsignedRes.unresolvedModifierLines?.length === 1)

  // 6. 国服官方目录同样精确消歧为现行怒火基底与在场条件词缀，同时保留完整候选集以维持目录回放契约
  const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const cnBaseRage = resolveCatalogStat(cnCatalog, '攻击击中时获得 1 点怒火', 'implicit')
  assert.equal(cnBaseRage.match?.id, 'implicit.stat_2676601655')
  assert.deepEqual(cnBaseRage.match?.values, [1])
  assert.equal(cnBaseRage.reason, null)
  assert.deepEqual(cnBaseRage.candidates.map((item) => item.id).sort(), ['implicit.stat_2676601655', 'implicit.stat_2802161115'])

  const cnUniqueRage = resolveCatalogStat(cnCatalog, '有一个传奇怪物出现在你面前：攻击击中时获得 1 点怒火', 'implicit')
  assert.equal(cnUniqueRage.match?.id, 'implicit.stat_2206516141')
  assert.deepEqual(cnUniqueRage.match?.values, [1])
  assert.equal(cnUniqueRage.reason, null)
  assert.deepEqual(cnUniqueRage.candidates.map((item) => item.id).sort(), ['implicit.stat_2206516141', 'implicit.stat_996960575'])

  const cnBossRage = resolveCatalogStat(cnCatalog, '有一个异界图鉴最终首领出现在你面前：攻击击中时获得 1 点怒火', 'implicit')
  assert.equal(cnBossRage.match?.id, 'implicit.stat_3344624374')
  assert.deepEqual(cnBossRage.match?.values, [1])
  assert.equal(cnBossRage.reason, null)
  assert.deepEqual(cnBossRage.candidates.map((item) => item.id).sort(), ['implicit.stat_1774362541', 'implicit.stat_3344624374'])

  // 7. 云端 analysisRules VM 沙箱端到端验真
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const vmDict = vmEngine.createLocalizationDictionary(entries)
  for (const [text, expectedId, expectedVal] of [
    [cn1Text, 'implicit.stat_2676601655', [1]],
    [buildGloves('有一個傳奇頭目出現在你面前：攻擊擊中時獲得 1 層盛怒 (implicit)', { tw: true }).replace('有一個傳奇頭目出現在你面前：', '在傳奇頭目面前時，'), 'implicit.stat_2206516141', [1]],
    [buildGloves('有一个异界图鉴最终首领出现在你面前：攻击击中时获得 3 点怒火 (implicit)'), 'implicit.stat_3344624374', [3]]
  ]) {
    const resolved = vmDict.resolve(text, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
    assert.equal(resolved.unresolvedModifierLines, undefined)
    const vmModel = vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(resolved.text), catalog)
    assert.deepEqual(vmModel.unknownStats, [])
    const matchedStat = vmModel.stats.find((stat) => stat.id === expectedId)
    assert.ok(matchedStat, `VM 沙箱应命中 ${expectedId}`)
    assert.deepEqual(matchedStat.values, expectedVal)
  }
})

test('古灵在场歧义词缀保留完整在场前缀候选且不通过裸目录回退绕过真实 implicit 歧义 (Item 730 P1)', () => {
  const makeEntry = (kind, table, id, field, en, cn, tw, stats = null) => ({
    kind,
    table,
    id,
    field,
    en,
    cn,
    tw,
    sourceHash: createHash('sha256').update(en).digest('hex'),
    ...(stats ? { stats } : {})
  })
  const entries = [
    makeEntry('dat', 'baseitemtypes', 'Metadata/Items/Armours/Gloves/GlovesStr10', 'Name', 'Titan Gauntlets', '巨人护手', '巨人護手'),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'base_maximum_life', 'variant:0', '{0:+d} to maximum Life', '{0:+d} 最大生命', '{0:+d} 最大生命', {
      ids: ['base_maximum_life'],
      variants: [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]
    }),
    // P1-1: 真实繁中撞车词缀（生命再生率 vs 生命恢复率在繁中同译为「增加 {0}% 生命恢復率」）
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'life_regeneration_rate_+%_p1', 'variant:0', '{0}% increased Life Regeneration rate', '生命再生率提高 {0}%', '增加 {0}% 生命恢復率', {
      ids: ['life_regeneration_rate_+%'],
      variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
    }),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'life_recovery_rate_+%_p1', 'variant:0', '{0}% increased Life Recovery rate', '生命回复率提高 {0}%', '增加 {0}% 生命恢復率', {
      ids: ['life_recovery_rate_+%'],
      variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
    }),
    // P1-2: 两者都在传奇在场 implicit 目录存在，但裸内层仅前者存在于 explicit 目录
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'minion_damage_+%_p1', 'variant:0', 'Minions deal {0}% increased Damage', '在场撞车测试词缀 {0}%', '在場撞車測試詞綴 {0}%', {
      ids: ['minion_damage_+%'],
      variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
    }),
    makeEntry('stat', 'metadata/statdescriptions/stat_descriptions.csd', 'attack_critical_strike_chance_+%_p1', 'variant:0', '{0}% increased Critical Strike Chance for Attacks', '在场撞车测试词缀 {0}%', '在場撞車測試詞綴 {0}%', {
      ids: ['attack_critical_strike_chance_+%'],
      variants: [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
    }),
    makeEntry('dat', 'clientstrings', 'InfluenceStatConditionPresenceUniqueMonster', 'Text', 'While a Unique Enemy is in your Presence, {0}', '有一个传奇怪物出现在你面前：{0}', '在傳奇頭目面前時，{0}'),
    makeEntry('dat', 'clientstrings', 'InfluenceStatConditionPresenceCelestialBoss', 'Text', 'While a Pinnacle Atlas Boss is in your Presence, {0}', '有一个异界图鉴最终首领出现在你面前：{0}', '在巔峰頭目面前時，{0}')
  ]

  const resolveStatAmbiguity = (candidates, { type }) => {
    const matched = []
    for (const candidate of candidates) {
      const resolved = resolveCatalogStat(catalog, candidate, type)
      if (resolved.candidates.length > 0) matched.push({ candidate, ids: resolved.candidates.map((item) => item.id) })
    }
    if (matched.length === 1) return matched[0].candidate
    if (matched.length > 1) {
      const uniqueIds = new Set(matched.flatMap((item) => item.ids))
      if (uniqueIds.size === 1) return matched[0].candidate
    }
    return null
  }

  const dict = createLocalizationDictionary(entries)
  const { service } = createIntlFixture(entries, catalog, 'presence-ambiguity-p1')

  // P1-1: 详细复制（无 (implicit) 尾标）下繁中撞车在场词缀抛出 LOCALIZATION_AMBIGUOUS 时候选全部保留完整在场前缀
  const twBossPresenceDetailed = [
    '物品種類: 手套',
    '稀有度: 稀有',
    '範例手套',
    '巨人護手',
    '--------',
    '物品等級: 85',
    '--------',
    '{ 灼烙總督固定屬性 (低階) }',
    '在巔峰頭目面前時，增加 10% 生命恢復率',
    '--------',
    '+80 最大生命',
    '--------',
    '灼烙總督物品'
  ].join('\n')

  assert.throws(
    () => dict.resolve(twBossPresenceDetailed, { catalog, normalizeStatSigns: true, resolveStatAmbiguity }),
    (error) => {
      assert.equal(error?.code, 'LOCALIZATION_AMBIGUOUS')
      assert.deepEqual(
        [...(error.candidates || [])].sort(),
        [
          'While a Pinnacle Atlas Boss is in your Presence, 10% increased Life Recovery rate',
          'While a Pinnacle Atlas Boss is in your Presence, 10% increased Life Regeneration rate'
        ]
      )
      return true
    }
  )

  const twParsed = service.parse(twBossPresenceDetailed)
  assert.equal(twParsed.unknownStats.length, 1)
  const twCandidateIds = (twParsed.unknownStats[0].candidates || []).map((item) => item.id).sort()
  assert.deepEqual(twCandidateIds, ['implicit.stat_2761472996', 'implicit.stat_498250787'])
  assert.equal(twCandidateIds.includes('implicit.stat_44972811'), false)
  assert.equal(twCandidateIds.includes('implicit.stat_3240073117'), false)

  // P1-2: 两条候选均命中官方传奇在场 implicit 目录时，禁止回退查裸 explicit 目录绕过歧义拦截
  const cnUniquePresenceCollision = [
    '物品类别: 手套',
    '稀 有 度: 稀有',
    '示例手套',
    '巨人护手',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 焚界者基底属性 (次级) }',
    '有一个传奇怪物出现在你面前：在场撞车测试词缀 15%',
    '--------',
    '+80 最大生命',
    '--------',
    '焚界者物品'
  ].join('\n')

  assert.throws(
    () => dict.resolve(cnUniquePresenceCollision, { catalog, normalizeStatSigns: true, resolveStatAmbiguity }),
    (error) => {
      assert.equal(error?.code, 'LOCALIZATION_AMBIGUOUS')
      assert.deepEqual(
        [...(error.candidates || [])].sort(),
        [
          'While a Unique Enemy is in your Presence, 15% increased Critical Strike Chance for Attacks',
          'While a Unique Enemy is in your Presence, Minions deal 15% increased Damage'
        ]
      )
      return true
    }
  )

  const cnParsed = service.parse(cnUniquePresenceCollision)
  assert.equal(cnParsed.stats.some((stat) => stat.id === 'implicit.stat_4189960647' || stat.id === 'implicit.stat_3710240762'), false)
  assert.equal(cnParsed.unknownStats.length, 1)
  assert.deepEqual(
    (cnParsed.unknownStats[0].candidates || []).map((item) => item.id).sort(),
    ['implicit.stat_3710240762', 'implicit.stat_4189960647']
  )
})

test('国际服繁中地图/海图/契约耐力球词缀按区域与 T17 上限伴随词缀精准消歧，且普通装备与第三方撞车保留严格拦截', () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  const statEntry = (id, variants, index, en, cn, tw) => ({
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id,
    field: `variant:${index}`,
    en,
    cn,
    tw,
    sourceHash: hash(en),
    stats: { ids: [id], variants }
  })
  const datEntry = (table, id, field, en, cn, tw) => ({
    kind: 'dat', table, id, field, en, cn, tw, sourceHash: hash(en)
  })
  const chanceVariants = [
    { condition: '1|99', handlers: '', placeholders: ['%', '{0}'] },
    { condition: '100|#', handlers: '', placeholders: [] }
  ]
  const entries = [
    datEntry('baseitemtypes', 'Metadata/Items/Rings/Ring1', 'Name', 'Coral Ring', '珊瑚戒指', '珊瑚戒指'),
    datEntry('baseitemtypes', 'Metadata/Items/Heist/HeistContract1', 'Name', 'Contract: Bunker', '契约：地堡', '契約書：碉堡'),
    datEntry('baseitemtypes', 'Metadata/Items/Charts/Chart1', 'Name', 'Sandy Seabed Chart', '沙质海床海图', '沙質海床海圖'),
    datEntry('deepwaterrooms', 'AbyssalPlain', 'Name', 'Abyssal Plain', '深海平原', '深海平原'),
    statEntry('map_monsters_add_endurance_charge_on_hit_%', chanceVariants, 0,
      'Monsters have {0}% chance to gain an Endurance Charge on Hit',
      '怪物有 {0}% 的几率在击中时获得耐力球',
      '怪物擊中時有 {0}% 機率獲得 1 顆耐力球'),
    statEntry('map_monsters_add_endurance_charge_on_hit_%', chanceVariants, 1,
      'Monsters gain an Endurance Charge on Hit',
      '怪物在击中时获得耐力球',
      '怪物擊中時獲得 1 顆耐力球'),
    statEntry('map_monster_chance_to_gain_endurance_charge_when_hit_%', chanceVariants, 0,
      'Monsters have a {0}% chance to gain an Endurance Charge when hit',
      '怪物被击中时有 {0}% 的几率获得一个耐力球',
      '怪物擊中時有 {0}% 機率獲得 1 顆耐力球'),
    statEntry('map_monster_chance_to_gain_endurance_charge_when_hit_%', chanceVariants, 1,
      'Monsters gain an Endurance Charge when hit',
      '怪物被击中时获得一个耐力球',
      '怪物擊中時獲得 1 顆耐力球'),
    statEntry('map_monster_maximum_endurance_charges', [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }], 0,
      'Monsters have {0:+d} to Maximum Endurance Charges',
      '怪物的耐力球上限 {0:+d}',
      '怪物耐力球上限 {0:+d}'),
    statEntry('map_monsters_add_frenzy_charge_on_hit_%', chanceVariants, 0,
      'Monsters have {0}% chance to gain a Frenzy Charge on Hit',
      '怪物有 {0}% 的几率在击中时获得狂怒球',
      '怪物擊中時有 {0}% 機率獲得 1 顆狂怒球'),
    statEntry('map_monsters_add_frenzy_charge_on_hit_%', chanceVariants, 1,
      'Monsters gain a Frenzy Charge on Hit',
      '怪物在击中时获得狂怒球',
      '怪物擊中時獲得 1 顆狂怒球'),
    statEntry('map_monsters_add_power_charge_on_hit_%', chanceVariants, 0,
      'Monsters have {0}% chance to gain a Power Charge on Hit',
      '怪物有 {0}% 的几率在击中时获得暴击球',
      '怪物擊中時有 {0}% 機率獲得 1 顆暴擊球'),
    statEntry('map_monsters_add_power_charge_on_hit_%', chanceVariants, 1,
      'Monsters gain a Power Charge on Hit',
      '怪物在击中时获得暴击球',
      '怪物擊中時獲得 1 顆暴擊球')
  ]

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => entries,
    revision: () => 'map-endurance-fixture',
    catalog: () => catalog
  })
  const dict = createLocalizationDictionary(entries)
  const { service } = createIntlFixture(entries, catalog, 'map-endurance')

  // 1. 常规 T1-T16 繁中地图：无上限伴随词缀 -> 唯一归入 on Hit（explicit.stat_687813731）
  const twT16Map = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 地圖',
    '地圖 (階級 16)',
    '--------',
    '地圖階級: 16',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物擊中時獲得 1 顆耐力球',
    '怪物擊中時獲得 1 顆狂怒球',
    '怪物擊中時獲得 1 顆暴擊球'
  ].join('\n')
  const parsedT16 = runtime.parseItem(twT16Map, 'map-endurance-fixture')
  assert.deepEqual(parsedT16.explicitMods, [
    'Monsters gain an Endurance Charge on Hit',
    'Monsters gain a Frenzy Charge on Hit',
    'Monsters gain a Power Charge on Hit'
  ])
  assert.equal(matchMapRequirements(parsedT16, { targetKind: 'atlas', match: { blacklist: ['Monsters gain an Endurance Charge on Hit'] } }).isMatch, false)
  assert.equal(matchMapRequirements(parsedT16, { targetKind: 'atlas', match: { blacklist: ['Monsters gain an Endurance Charge when hit'] } }).isMatch, true)
  const pcT16 = service.parse(twT16Map, { initialSelection: 'none' })
  assert.equal(pcT16.unknownStats.length, 0)
  assert.ok(pcT16.stats.some((stat) => stat.id === 'explicit.stat_687813731' && stat.min === 100))
  assert.equal(pcT16.stats.some((stat) => stat.id === 'explicit.stat_3707756896'), false)

  // 2. T17 灾厄复合词缀（MapUberModEnduranceCharges，含 +1 耐力球上限，含破裂尾标）-> 唯一归入 when hit（explicit.stat_3707756896）
  const twT17UberMap = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 災厄地圖',
    '地圖 (階級 17)',
    '--------',
    '地圖階級: 17',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物耐力球上限 +1',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  const parsedT17Uber = runtime.parseItem(twT17UberMap, 'map-endurance-fixture')
  assert.deepEqual(parsedT17Uber.explicitMods, [
    'Monsters have +1 to Maximum Endurance Charges',
    'Monsters gain an Endurance Charge when hit'
  ])
  assert.equal(matchMapRequirements(parsedT17Uber, { targetKind: 'atlas', match: { blacklist: ['Monsters gain an Endurance Charge when hit'] } }).isMatch, false)
  assert.equal(matchMapRequirements(parsedT17Uber, { targetKind: 'atlas', match: { blacklist: ['Monsters gain an Endurance Charge on Hit'] } }).isMatch, true)
  const pcT17Uber = service.parse(twT17UberMap, { initialSelection: 'none' })
  assert.equal(pcT17Uber.unknownStats.length, 0)
  assert.ok(pcT17Uber.stats.some((stat) => stat.id === 'explicit.stat_3707756896' && stat.min === 100))
  assert.equal(pcT17Uber.stats.some((stat) => stat.id === 'explicit.stat_687813731'), false)

  // 2b. T16.5 起源者地图（阶级 16 但携带灾厄复合词缀，含常规与破裂尾标两种形态）-> 依然精准归入 when hit
  const twT165Map = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 起源地圖',
    '地圖 (階級 16)',
    '--------',
    '地圖階級: 16',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物耐力球上限 +1',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  const parsedT165 = runtime.parseItem(twT165Map, 'map-endurance-fixture')
  assert.ok(parsedT165.explicitMods.includes('Monsters gain an Endurance Charge when hit'))

  const twT165FracturedMap = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 起源地圖',
    '地圖 (階級 16)',
    '--------',
    '地圖階級: 16',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物耐力球上限 +1 (破裂)',
    '怪物擊中時獲得 1 顆耐力球 (破裂)'
  ].join('\n')
  const resolvedT165Fractured = dict.resolve(twT165FracturedMap, { catalog })
  assert.ok(resolvedT165Fractured.text.includes('Monsters gain an Endurance Charge when hit (fractured)'))
  const pcT165Fractured = service.parse(twT165FracturedMap, { initialSelection: 'none' })
  assert.equal(pcT165Fractured.unknownStats.length, 0)
  assert.ok(pcT165Fractured.stats.some((stat) => stat.id === 'fractured.stat_3707756896' && stat.min === 100))

  // 2c. T17 条件弱化词缀（MapUberWeakMonstersEnduranceChargeOnHit，无 +1 上限）-> 归入 on Hit
  const twT17WeakMap = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 災厄地圖',
    '地圖 (階級 17)',
    '--------',
    '地圖階級: 17',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  const parsedT17Weak = runtime.parseItem(twT17WeakMap, 'map-endurance-fixture')
  assert.deepEqual(parsedT17Weak.explicitMods, ['Monsters gain an Endurance Charge on Hit'])

  // 3. 繁中海图与劫盗契约（#% 概率档与 100% 档）-> 全部归入 on Hit
  const twChart = [
    '物品種類: 海圖',
    '稀有度: 稀有',
    '測試 海圖',
    '沙質海床海圖',
    '--------',
    '深海平原',
    '區域等級: 83',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物擊中時有 50% 機率獲得 1 顆耐力球'
  ].join('\n')
  assert.deepEqual(runtime.parseItem(twChart, 'map-endurance-fixture').explicitMods, [
    'Monsters have 50% chance to gain an Endurance Charge on Hit'
  ])

  const twContract = [
    '物品種類: 契約書',
    '稀有度: 稀有',
    '測試 契約',
    '契約書：碉堡',
    '--------',
    '區域等級: 83',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物擊中時有 45% 機率獲得 1 顆耐力球'
  ].join('\n')
  assert.deepEqual(runtime.parseItem(twContract, 'map-endurance-fixture').explicitMods, [
    'Monsters have 45% chance to gain an Endurance Charge on Hit'
  ])

  // 4. 简体单行「被击中」即使无 +1 上限也绝不误伤，直接解析为 when hit
  const cnWhenHitSingle = [
    '物品类别: 异界地图',
    '稀有度: 稀有',
    '测试 地图',
    '地图 (阶级 17)',
    '--------',
    '地图阶级: 17',
    '--------',
    '物品等级: 84',
    '--------',
    '怪物被击中时获得一个耐力球'
  ].join('\n')
  assert.deepEqual(runtime.parseItem(cnWhenHitSingle, 'map-endurance-fixture').explicitMods, [
    'Monsters gain an Endurance Charge when hit'
  ])

  // 5. 安全护栏：普通装备（戒指）与独立文本查询必须继续严格抛出 LOCALIZATION_AMBIGUOUS
  const twRing = [
    '物品種類: 戒指',
    '稀有度: 稀有',
    '測試 戒指',
    '珊瑚戒指',
    '--------',
    '物品等級: 85',
    '--------',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  assert.throws(
    () => runtime.parseItem(twRing, 'map-endurance-fixture'),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )
  assert.throws(
    () => dict.toEnglish('怪物擊中時獲得 1 顆耐力球'),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )

  // 6. 安全护栏：若出现第三条未知同译词缀碰撞，绝不静默掩盖
  const threeWayRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [
      ...entries,
      statEntry('synthetic_third_collision_stat', [{ condition: '#', handlers: '', placeholders: [] }], 0,
        'Monsters gain a Synthetic Charge on Hit',
        '合成测试词缀',
        '怪物擊中時獲得 1 顆耐力球')
    ],
    revision: () => 'map-endurance-three-way',
    catalog: () => catalog
  })
  assert.throws(
    () => threeWayRuntime.parseItem(twT16Map, 'map-endurance-three-way'),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )
})

test('真实 ready.json 回归：繁中/简中地图三球词缀在洗图与查价链路全部无歧义通过，普通装备保留歧义护栏', (t) => {
  const storageRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'),
    '流放助手/servers/international/localization'
  )
  if (!existsSync(path.join(storageRoot, 'ready.json'))) {
    t.skip(`本机未安装签名 ready.json（${storageRoot}），跳过真实现场校验`)
    return
  }
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => bundle.entries,
    revision: () => bundle.manifest.releaseId,
    catalog: () => catalog
  })
  const { service } = createIntlFixture(bundle.entries, catalog, 'ready-json-map-charges')

  // 常规繁中 T16 地图（包含线上真实触发样本「怪物擊中時獲得 1 顆耐力球」与同族狂怒球/暴擊球）
  const twT16 = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 地圖',
    '地圖 (階級 16)',
    '--------',
    '地圖階級: 16',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物擊中時獲得 1 顆耐力球',
    '怪物擊中時獲得 1 顆狂怒球',
    '怪物擊中時獲得 1 顆暴擊球'
  ].join('\n')
  const parsedT16 = runtime.parseItem(twT16, bundle.manifest.releaseId)
  assert.deepEqual(parsedT16.explicitMods, [
    'Monsters gain an Endurance Charge on Hit',
    'Monsters gain a Frenzy Charge on Hit',
    'Monsters gain a Power Charge on Hit'
  ])
  const pcT16 = service.parse(twT16, { initialSelection: 'none' })
  assert.equal(pcT16.unknownStats.length, 0)
  assert.deepEqual(
    pcT16.stats.map((stat) => stat.id).sort(),
    ['explicit.stat_1742567045', 'explicit.stat_406353061', 'explicit.stat_687813731']
  )

  // T17 繁中灾厄地图（MapUberModEnduranceCharges 伴随 +1 上限）
  const twT17 = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '測試 地圖',
    '地圖 (階級 17)',
    '--------',
    '地圖階級: 17',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物耐力球上限 +1',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  const parsedT17 = runtime.parseItem(twT17, bundle.manifest.releaseId)
  assert.deepEqual(parsedT17.explicitMods, [
    'Monsters have +1 to Maximum Endurance Charges',
    'Monsters gain an Endurance Charge when hit'
  ])
  const pcT17 = service.parse(twT17, { initialSelection: 'none' })
  assert.equal(pcT17.unknownStats.length, 0)
  assert.ok(pcT17.stats.some((stat) => stat.id === 'explicit.stat_3707756896' && stat.min === 100))

  // 海图 #% 概率档
  const twChart = [
    '物品種類: 海圖',
    '稀有度: 稀有',
    '測試 海圖',
    '沙質海床海圖',
    '--------',
    '深海平原',
    '區域等級: 83',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物擊中時有 50% 機率獲得 1 顆耐力球'
  ].join('\n')
  assert.deepEqual(runtime.parseItem(twChart, bundle.manifest.releaseId).explicitMods, [
    'Monsters have 50% chance to gain an Endurance Charge on Hit'
  ])

  // 非地图装备继续保留严格歧义护栏
  const twRing = [
    '物品種類: 戒指',
    '稀有度: 稀有',
    '測試 戒指',
    '珊瑚戒指',
    '--------',
    '物品等級: 85',
    '--------',
    '怪物擊中時獲得 1 顆耐力球'
  ].join('\n')
  assert.throws(
    () => runtime.parseItem(twRing, bundle.manifest.releaseId),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )
})
