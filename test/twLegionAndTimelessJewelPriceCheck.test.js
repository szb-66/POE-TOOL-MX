import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const catalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)

const sha = (value) => createHash('sha256').update(value).digest('hex')
const dat = (table, id, field, en, tw, cn = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  ...(tw ? { tw } : {}),
  ...(cn ? { cn } : {}),
  sourceHash: sha(en)
})
const stat = (id, en, tw, cn = '', table = 'metadata/statdescriptions/stat_descriptions.csd') => ({
  kind: 'stat',
  table,
  id,
  field: 'variant:0',
  en,
  ...(tw ? { tw } : {}),
  ...(cn ? { cn } : {}),
  sourceHash: sha(en)
})

const FIXTURE_ENTRIES = [
  dat('itemclasses', 'MapFragment', 'Name', 'Map Fragments', '地圖碎片', '地图碎片'),
  dat('itemclasses', 'Jewel', 'Name', 'Jewels', '珠寶', '珠宝'),
  dat('itemclasses', 'VaultKey', 'Name', 'Vault Keys', '遺鑰', '宝库钥匙'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyLegionTemplarFragment', 'Name', 'Timeless Templar Emblem', '永恆聖宗徽印', '永恒圣堂印记'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyLegionMarakethFragment', 'Name', 'Timeless Maraketh Emblem', '永恆馬拉克斯徽印', '永恒马拉克斯印记'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyLegionVaalFragment', 'Name', 'Timeless Vaal Emblem', '永恆瓦爾徽印', '永恒瓦尔印记'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyLegionEternalFragment', 'Name', 'Timeless Eternal Emblem', '永恆不朽帝國徽印', '永恒帝国印记'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyLegionKaruiFragment', 'Name', 'Timeless Karui Emblem', '永恆卡魯徽印', '永恒卡鲁印记'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyBreachFragmentChaosUber', 'Name', "Chayula's Flawless Breachstone", '夏烏拉無暇裂痕石', '夏乌拉的无暇裂隙石'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/VaultKeys/TimewornReliquaryKey', 'Name', 'Timeworn Reliquary Key', '古朽遺鑰', '尘封圣物厅钥匙'),
  dat('baseitemtypes', 'Metadata/Items/Jewels/JewelTimeless', 'Name', 'Timeless Jewel', '永恆珠寶', '永恒珠宝'),
  dat('words', 'UniqueNameElegantHubris', 'Text', 'Elegant Hubris', '優雅的高傲', '优雅的狂妄'),
  dat('words', 'UniqueNameGloriousVanity', 'Text', 'Glorious Vanity', '光彩奪目', '光彩夺目'),
  dat('words', 'UniqueNameLethalPride', 'Text', 'Lethal Pride', '致命的驕傲', '致命的骄傲'),
  dat('words', 'UniqueNameBrutalRestraint', 'Text', 'Brutal Restraint', '殘酷的紀律', '残酷的纪律'),
  dat('words', 'UniqueNameMilitantFaith', 'Text', 'Militant Faith', '好戰的信仰', '好战的信仰'),
  dat('words', 'UniqueNameHeroicTragedy', 'Text', 'Heroic Tragedy', '英雄悲劇', '英雄悲剧'),
  dat('worldareas', 'LegionLeague', 'Name', 'Domain of Timeless Conflict', '永恆鬥爭之域', '永战之域'),
  dat('flavourtext', 'LegionTemplarEmblem', 'Text', 'The bludgeoning faith of the Templars...', '聖宗狂熱生硬的信仰……', '圣堂武僧铁血的信仰……'),
  dat('flavourtext', 'LegionMarakethEmblem', 'Text', 'The swift winds of the Maraketh...', '馬拉克斯的疾風……', '马拉克斯的疾风……'),
  dat('flavourtext', 'LegionVaalEmblem', 'Text', 'The blood sacrifice of the Vaal...', '瓦爾的血祭……', '瓦尔的血祭……'),
  dat('clientstrings', 'JewelRadiusLarge', 'Text', 'Large', '大', '大'),
  dat('clientstrings', 'ItemDescriptionJewel', 'Text', 'Place into an allocated Jewel Socket on the Passive Skill Tree. Right click to remove from the Socket.', '放置在天賦樹上已配置的珠寶插槽中。點擊右鍵從插槽中移除。', '放入天赋树上配置好的珠宝槽。右键点击移出插槽。'),
  dat(
    'clientstrings',
    'ItemDescription340VaultKey',
    'Text',
    'Travel to the Timeworn Reliquary by using this item in a personal Map Device. Can only be used once.',
    '透過個人的地圖裝置來使用此物品以前往進入古朽寶庫。此物品只能使用一次。在檢視你的輿圖時，<<xbox_button_a>>此物品以定位其所在。',
    '在私人地图装置中使用该物品，前往尘封圣物厅。只能被使用一次。'
  ),
  dat('remindertext', 'ReminderTextHistoric', 'Text', '(Conquered Passive Skills cannot be modified by other Jewels)', '（被征服的天賦無法被其它珠寶影響）', '(被抑制的天赋无法得到其它珠宝的加成)'),
  dat('alternatetreeversions', 'EternalEmpire', 'Name', 'Eternal Empire', '不朽帝國', '永恒帝国'),
  dat('alternatetreeversions', 'Vaal', 'Name', 'Vaal', '瓦爾', '瓦尔'),
  dat('alternatetreeversions', 'Karui', 'Name', 'Karui', '卡魯', '卡鲁'),
  dat('alternatetreeversions', 'Maraketh', 'Name', 'Maraketh', '馬拉克斯', '马拉克斯'),
  dat('alternatetreeversions', 'Templars', 'Name', 'Templars', '聖宗', '圣堂教团'),
  dat('alternatetreeversions', 'Kalguur', 'Name', 'Kalguur', '卡爾葛', '卡古兰'),
  stat('local_is_alternate_tree_jewel', 'Historic', '威宏史觀', '史实'),
  stat('uber_domain_monster_tankiness_+%_per_revival', 'Monsters have {0}% increased Toughness for each time they have been Revived', '怪物每被復活一次，即增加 {0}% 堅韌', '怪物每被复活一次，韧性提高 {0}%', 'metadata/statdescriptions/map_stat_descriptions.csd'),
  stat('map_experience_gain_+%', '{0}% increased Experience gain', '增加 {0}% 經驗獲得', '经验值获取提高 {0}%', 'metadata/statdescriptions/map_stat_descriptions.csd'),
  stat('uber_domain_monster_attack_and_cast_speed_+%_per_revival', 'Monsters gain {0}% increased Attack and Cast Speed each time they are Revived', '怪物每次復活時，增加 {0}% 攻擊和施放速度', '怪物的攻击和施法速度在每次再生时加快 {0}%', 'metadata/statdescriptions/map_stat_descriptions.csd'),
  stat('uber_domain_monster_penetrate_all_resistances_%_per_revival', 'Monsters Penetrate {0}% of Enemy Elemental Resistances for each time they have been Revived', '怪物每被復活一次，即穿透 {0}% 敵人的元素抗性', '怪物每被复活一次，穿透敌人 {0}% 元素抗性', 'metadata/statdescriptions/map_stat_descriptions.csd'),
  stat('uber_domain_monster_power_added_to_cocooned_items_+%', '{0}% increased Reward progress from Monster Kills', '增加 {0}% 來自擊殺怪物的獎勵累積', '击败怪物获得的奖励进度提高 {0}%', 'metadata/statdescriptions/map_stat_descriptions.csd'),
  stat('map_monsters_damage_+%', '{0}% increased Monster Damage', '增加 {0}% 怪物傷害', '怪物伤害提高 {0}%', 'metadata/statdescriptions/map_stat_descriptions.csd')
]

function createIntlService(entries = FIXTURE_ENTRIES) {
  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'test-tw-legion-timeless-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async () => ({ id: 'test-search', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true
  return { service, unmatchedReports }
}

test('A 组：国际服繁中五军徽印全部 6 条遥测行（含使用说明段与圣宗/瓦尔两行折行词缀）完整还原且零 unmatched_cn_line', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  const twTemplarEmblem = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆聖宗徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 10% 經驗獲取',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，即增加 10% 堅韌',
    '怪物每被復活一次，其攻擊',
    '穿透敵人 3% 的元素抗性',
    '--------',
    '聖宗狂熱生硬的信仰……',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const resolvedTemplar = dict.resolve(twTemplarEmblem, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  assert.equal(resolvedTemplar.unresolvedModifierLines, undefined)
  assert.match(resolvedTemplar.text, /Timeless Templar Emblem/)
  assert.match(resolvedTemplar.text, /Portal: Domain of Timeless Conflict/)
  assert.match(resolvedTemplar.text, /20% increased Reward progress from Monster Kills/)
  assert.match(resolvedTemplar.text, /Monsters deal 10% increased Damage/)
  assert.match(resolvedTemplar.text, /Monsters Penetrate 3% of Enemy Elemental Resistances for each time they have been Revived/)
  assert.doesNotMatch(resolvedTemplar.text, /放置兩個以上/)

  const parsedTemplar = parseItemInfo(resolvedTemplar.text)
  assert.equal(parsedTemplar.category, '地图碎片')
  assert.equal(parsedTemplar.name, 'Timeless Templar Emblem')
  assert.ok(!parsedTemplar.explicitMods.some((line) => line.startsWith('Portal:')))

  const twMarakethEmblem = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆馬拉克斯徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 10% 經驗獲取',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，即增加 10% 堅韌',
    '怪物每被復活一次，即增加 5% 攻擊和施放速度',
    '--------',
    '馬拉克斯的疾風……',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const resolvedMaraketh = dict.resolve(twMarakethEmblem, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  assert.equal(resolvedMaraketh.unresolvedModifierLines, undefined)
  assert.match(resolvedMaraketh.text, /Monsters have 5% increased Attack and Cast Speed for each time they have been Revived/)

  const twVaalEmblem = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆瓦爾徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 10% 經驗獲取',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，即增加 10% 堅韌',
    '怪物每被復活一次，其獲得',
    '等同於 5% 物理傷害的額外混沌傷害',
    '--------',
    '瓦爾的血祭……',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const resolvedVaal = dict.resolve(twVaalEmblem, {
    normalizeStatSigns: true,
    catalog,
    allowUnresolvedModifiers: true
  })
  assert.equal(resolvedVaal.unresolvedModifierLines, undefined)
  assert.match(resolvedVaal.text, /Monsters gain 5% of Physical Damage as Extra Chaos Damage for each time they have been Revived/)

  // 端到端 PriceCheckService 验证：零 unmatched_cn_line 上报
  const { service, unmatchedReports } = createIntlService()
  const templarModel = service.parse(twTemplarEmblem, { initialSelection: 'none' })
  assert.equal(templarModel.identity.type, 'Timeless Templar Emblem')
  const marakethModel = service.parse(twMarakethEmblem, { initialSelection: 'none' })
  assert.equal(marakethModel.identity.type, 'Timeless Maraketh Emblem')
  assert.deepEqual(unmatchedReports, [])
})

test('A 组扩展：带 Atlas 定位后缀（右鍵點擊 vs 官繁 <<xbox_button_a>>）的使用说明段可准确过滤', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const twVaultKeyPc = [
    '物品種類: 遺鑰',
    '稀 有 度: 普通',
    '古朽遺鑰',
    '--------',
    '透過個人的地圖裝置來使用此物品以前往進入古朽寶庫。此物品只能使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const resolved = dict.resolve(twVaultKeyPc, { catalog, allowUnresolvedModifiers: true })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.doesNotMatch(resolved.text, /古朽寶庫/)
})

test('B 组：国际服优雅的狂妄 Elegant Hubris（自带简中模板 + 繁中将领名 + Ctrl+Alt+C 范围与 (...)）全部 3 条遥测行完整解析并命中官方交易过滤项', () => {
  const { service, unmatchedReports } = createIntlService()

  const hubrisCaspiro = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '仅限: 1',
    '范围: 大',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 142480(2000-160000) 枚金币纪念 卡斯皮羅(...)',
    '范围内的天赋被 永恒帝国 抑制',
    '{ 传奇属性 }',
    '史实',
    '--------',
    '(被抑制的天赋无法得到其它珠宝的加成)',
    '--------',
    '放入天赋树上配置好的珠宝槽。右键点击移出插槽。'
  ].join('\n')

  const caspiroModel = service.parse(hubrisCaspiro, { initialSelection: 'none' })
  assert.equal(caspiroModel.identity.name, 'Elegant Hubris')
  assert.equal(caspiroModel.identity.type, 'Timeless Jewel')
  assert.ok(
    caspiroModel.stats.some((s) => s.id === 'explicit.pseudo_timeless_jewel_caspiro' && s.values[0] === 142480),
    `应命中 explicit.pseudo_timeless_jewel_caspiro (142480)，实际：${JSON.stringify(caspiroModel.stats)}`
  )

  const hubrisVictario = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '仅限: 1',
    '范围: 大',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 54660(2000-160000) 枚金币纪念 維多里奧(...)',
    '范围内的天赋被 永恒帝国 抑制',
    '{ 传奇属性 }',
    '史实',
    '--------',
    '(被抑制的天赋无法得到其它珠宝的加成)',
    '--------',
    '放入天赋树上配置好的珠宝槽。右键点击移出插槽。'
  ].join('\n')

  const victarioModel = service.parse(hubrisVictario, { initialSelection: 'none' })
  assert.equal(victarioModel.identity.name, 'Elegant Hubris')
  assert.ok(
    victarioModel.stats.some((s) => s.id === 'explicit.pseudo_timeless_jewel_victario' && s.values[0] === 54660),
    `应命中 explicit.pseudo_timeless_jewel_victario (54660)，实际：${JSON.stringify(victarioModel.stats)}`
  )

  // 纯官繁 Elegant Hubris 与其余 5 种永恒珠宝（繁/简）
  const otherJewels = [
    {
      name: '優雅的高傲',
      lines: ['授銜142480(2000-160000)個硬幣以紀念卡斯皮羅(...)', '範圍內的天賦臣服於不朽帝國'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_caspiro',
      expectedValue: 142480
    },
    {
      name: '光彩夺目',
      lines: ['以 賽巴昆(...) 的名义用 4321(100-8000) 名祭品之血浸染', '范围内的天赋被 瓦尔 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_xibaqua',
      expectedValue: 4321
    },
    {
      name: '致命的骄傲',
      lines: ['拉其塔(...)指揮領導超過14521(10000-18000)名戰士', '範圍內的天賦臣服於卡魯'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_rakiata',
      expectedValue: 14521
    },
    {
      name: '残酷的纪律',
      lines: ['在 安賽娜絲(...) 的阿卡拉中指派 3456(500-8000) 名德卡拉的服务', '范围内的天赋被 马拉克斯 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_asenath',
      expectedValue: 3456
    },
    {
      name: '好战的信仰',
      lines: ['赞美 5123(2000-10000) 名被 神主多米納斯(...) 转化的新信徒', '范围内的天赋被 圣堂教团 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_dominus',
      expectedValue: 5123
    },
    {
      name: '英雄悲剧',
      lines: ['緬懷由4888(100-8000)位沃拉娜(...)血脈所傳誦的壯舉', '範圍內的天賦臣服於卡爾葛'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_vorana',
      expectedValue: 4888
    },
    {
      name: '光彩奪目',
      lines: ['浸泡在以瑪茲科特爾(...)之名獻祭的4321(100-8000)條生命中', '範圍內的天賦臣服於瓦爾'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_ahuana',
      expectedValue: 4321
    },
    {
      name: '光彩夺目',
      lines: ['以 马兹科特(...) 的名义用 4321(100-8000) 名祭品之血浸染', '范围内的天赋被 瓦尔 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_ahuana',
      expectedValue: 4321
    },
    {
      name: '光彩夺目',
      lines: ['以 阿华纳(...) 的名义用 4321(100-8000) 名祭品之血浸染', '范围内的天赋被 瓦尔 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_ahuana',
      expectedValue: 4321
    },
    {
      name: '光彩奪目',
      lines: ['浸泡在以阿呼阿娜(...)之名獻祭的4321(100-8000)條生命中', '範圍內的天賦臣服於瓦爾'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_ahuana',
      expectedValue: 4321
    },
    {
      name: '致命的骄傲',
      lines: ['获得 基洛阿瓦(...) 麾下 12345(10000-18000) 名武士的领导权', '范围内的天赋被 卡鲁 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_kiloava',
      expectedValue: 12345
    },
    {
      name: '英雄悲剧',
      lines: ['纪念 4888(100-8000) 件 乌崔德(...) 世系值得传唱的事迹', '范围内的天赋被 卡古兰 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_uhtred',
      expectedValue: 4888
    },
    {
      name: '好战的信仰',
      lines: ['赞美 5123(2000-10000) 名被 多米纳斯(...) 转化的新信徒', '范围内的天赋被 圣堂教团 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_dominus',
      expectedValue: 5123
    },
    {
      name: '好战的信仰',
      lines: ['赞美 5123(2000-10000) 名被 维那利斯(...) 转化的新信徒', '范围内的天赋被 圣堂教团 抑制'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_venarius',
      expectedValue: 5123
    }
  ]

  for (const sample of otherJewels) {
    const text = [
      '物品種類: 珠寶',
      '稀 有 度: 傳奇',
      sample.name,
      '永恆珠寶',
      '--------',
      '物品等級: 84',
      '--------',
      '{ 傳奇詞綴 }',
      ...sample.lines,
      '{ 傳奇詞綴 }',
      '威宏史觀'
    ].join('\n')
    const model = service.parse(text, { initialSelection: 'none' })
    assert.ok(
      model.stats.some((s) => s.id === sample.expectedStatId && s.values[0] === sample.expectedValue),
      `${sample.name} 应命中 ${sample.expectedStatId} (${sample.expectedValue})，实际：${JSON.stringify(model.stats)}`
    )
  }

  assert.deepEqual(unmatchedReports, [])
})

test('P1-1 回归护栏：夏乌拉的无暇裂隙石经验词缀与五军徽印均保持小写 Experience gain，非五军地图碎片不被徽印规则抢先劫持', () => {
  const { service, unmatchedReports } = createIntlService()
  const flawlessBreachstone = [
    '物品类别: 地图碎片',
    '稀 有 度: 普通',
    '夏乌拉的无暇裂隙石',
    '--------',
    '区域等级: 84',
    '--------',
    '经验值获取提高 50%'
  ].join('\n')

  const model = service.parse(flawlessBreachstone, { initialSelection: 'all' })
  assert.equal(model.identity.type, "Chayula's Flawless Breachstone")
  assert.deepEqual(model.unknownStats, [])
  assert.ok(
    model.stats.some((s) => s.id === 'explicit.stat_3666934677' && s.values[0] === 50),
    `应命中 explicit.stat_3666934677 (50)，实际：${JSON.stringify(model.stats)}`
  )
  assert.deepEqual(unmatchedReports, [])

  // 非五军徽印的地图碎片上绝不启用五军徽印专属兜底规则
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const nonEmblemFragment = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '夏烏拉無暇裂痕石',
    '--------',
    '增加 20% 來自擊殺怪物獲取的進度'
  ].join('\n')
  const resNonEmblem = dict.resolve(nonEmblemFragment, { catalog, allowUnresolvedModifiers: true })
  assert.deepEqual(resNonEmblem.unresolvedModifierLines, ['增加 20% 來自擊殺怪物獲取的進度'])

  // 五军徽印自身的经验获取词缀也统一为小写 gain
  const twEmblemExp = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆聖宗徽印',
    '--------',
    '增加 10% 經驗獲取'
  ].join('\n')
  const resEmblemExp = dict.resolve(twEmblemExp, { catalog, allowUnresolvedModifiers: true })
  assert.match(resEmblemExp.text, /10% increased Experience gain/)
})

test('严格护栏：不为第三方改字补丁做别名兜底，且严格限定物品类别上下文', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  // 1. 第三方编造将领名不应误匹配
  const thirdPartyJewel = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 142480(2000-160000) 枚金币纪念 魔改将领(...)',
    '范围内的天赋被 永恒帝国 抑制'
  ].join('\n')
  const resJewel = dict.resolve(thirdPartyJewel, { catalog, allowUnresolvedModifiers: true })
  assert.deepEqual(resJewel.unresolvedModifierLines, ['用 142480(2000-160000) 枚金币纪念 魔改将领(...)'])

  // 2. 非 Map Fragments 物品上绝不启用五军徽印规则
  const wrongClassEmblemMod = [
    '物品種類: 珠寶',
    '稀 有 度: 普通',
    '永恆珠寶',
    '--------',
    '物品等級: 84',
    '--------',
    '增加 20% 來自擊殺怪物獲取的進度'
  ].join('\n')
  const resWrongClass = dict.resolve(wrongClassEmblemMod, { catalog, allowUnresolvedModifiers: true })
  assert.deepEqual(resWrongClass.unresolvedModifierLines, ['增加 20% 來自擊殺怪物獲取的進度'])
})

test('云端 analysisRules VM 沙箱打包后同样完整通过五军徽印与永恒珠宝回归样本', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const dict = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)
  const emblemText = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆聖宗徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，其攻擊',
    '穿透敵人 3% 的元素抗性',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')
  const emblemResolved = dict.resolve(emblemText, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(emblemResolved.unresolvedModifierLines, undefined)
  assert.match(emblemResolved.text, /Monsters Penetrate 3% of Enemy Elemental Resistances for each time they have been Revived/)

  const hubrisText = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 142480(2000-160000) 枚金币纪念 卡斯皮羅(...)',
    '范围内的天赋被 永恒帝国 抑制',
    '{ 传奇属性 }',
    '史实'
  ].join('\n')
  const hubrisResolved = dict.resolve(hubrisText, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(hubrisResolved.unresolvedModifierLines, undefined)
  assert.match(hubrisResolved.text, /Commissioned 142480\(2000-160000\) coins to commemorate Caspiro/)
  assert.match(hubrisResolved.text, /Passives in radius are Conquered by the Eternal Empire/)
})

test('真实 ready.json 回归：全部 9 条线上遥测样本在真实签名国际服词库下零未匹配且准确查价', (t) => {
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
  const { service, unmatchedReports } = createIntlService(bundle.entries)

  const twTemplar = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆聖宗徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 10% 經驗獲取',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，即增加 10% 堅韌',
    '怪物每被復活一次，其攻擊',
    '穿透敵人 3% 的元素抗性',
    '--------',
    '聖宗狂熱生硬的信仰……',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const twMaraketh = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '永恆馬拉克斯徽印',
    '--------',
    '上限: 1',
    '時空之門: 永恆鬥爭之域',
    '區域等級: 80',
    '--------',
    '增加 10% 經驗獲取',
    '增加 20% 來自擊殺怪物獲取的進度',
    '怪物增加 10% 造成的傷害',
    '怪物每被復活一次，即增加 10% 堅韌',
    '怪物每被復活一次，即增加 5% 攻擊和施放速度',
    '--------',
    '放置兩個以上不同的徽印在地圖裝置中，可以前往永恆爭鬥之域。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const hubrisCaspiro = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '仅限: 1',
    '范围: 大',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 142480(2000-160000) 枚金币纪念 卡斯皮羅(...)',
    '范围内的天赋被 永恒帝国 抑制',
    '{ 传奇属性 }',
    '史实',
    '--------',
    '(被抑制的天赋无法得到其它珠宝的加成)',
    '--------',
    '放置到一个天赋树的珠宝插槽中以产生效果。右键点击以移出插槽。'
  ].join('\n')

  const hubrisVictario = [
    '物品类别: 珠宝',
    '稀 有 度: 传奇',
    '优雅的狂妄',
    '永恒珠宝',
    '--------',
    '仅限: 1',
    '范围: 大',
    '--------',
    '物品等级: 84',
    '--------',
    '{ 传奇属性 }',
    '用 54660(2000-160000) 枚金币纪念 維多里奧(...)',
    '范围内的天赋被 永恒帝国 抑制',
    '{ 传奇属性 }',
    '史实',
    '--------',
    '(被抑制的天赋无法得到其它珠宝的加成)',
    '--------',
    '放置到一个天赋树的珠宝插槽中以产生效果。右键点击以移出插槽。'
  ].join('\n')

  const m1 = service.parse(twTemplar, { initialSelection: 'none' })
  assert.equal(m1.identity.type, 'Timeless Templar Emblem')
  const m2 = service.parse(twMaraketh, { initialSelection: 'none' })
  assert.equal(m2.identity.type, 'Timeless Maraketh Emblem')
  const m3 = service.parse(hubrisCaspiro, { initialSelection: 'none' })
  assert.equal(m3.identity.name, 'Elegant Hubris')
  assert.ok(m3.stats.some((s) => s.id === 'explicit.pseudo_timeless_jewel_caspiro' && s.values[0] === 142480))
  const m4 = service.parse(hubrisVictario, { initialSelection: 'none' })
  assert.equal(m4.identity.name, 'Elegant Hubris')
  assert.ok(m4.stats.some((s) => s.id === 'explicit.pseudo_timeless_jewel_victario' && s.values[0] === 54660))

  // P1-1 / P1-2 在真实 ready.json 177k 词库下的端到端回归
  const flawlessBreachstone = [
    '物品类别: 地图碎片',
    '稀 有 度: 普通',
    '夏乌拉的无暇裂隙石',
    '--------',
    '区域等级: 84',
    '--------',
    '经验值获取提高 50%'
  ].join('\n')
  const m5 = service.parse(flawlessBreachstone, { initialSelection: 'all' })
  assert.equal(m5.identity.type, "Chayula's Flawless Breachstone")
  assert.deepEqual(m5.unknownStats, [])
  assert.ok(m5.stats.some((s) => s.id === 'explicit.stat_3666934677' && s.values[0] === 50))

  for (const vanityLine of [
    '浸泡在以瑪茲科特爾(...)之名獻祭的4321(100-8000)條生命中',
    '以 阿华纳(...) 的名义用 4321(100-8000) 名祭品之血浸染',
    '浸泡在以阿呼阿娜(...)之名獻祭的4321(100-8000)條生命中'
  ]) {
    const gvText = [
      '物品種類: 珠寶',
      '稀 有 度: 傳奇',
      '光彩奪目',
      '永恆珠寶',
      '--------',
      '物品等級: 84',
      '--------',
      '{ 傳奇詞綴 }',
      vanityLine,
      '範圍內的天賦臣服於瓦爾',
      '{ 傳奇詞綴 }',
      '威宏史觀'
    ].join('\n')
    const gvModel = service.parse(gvText, { initialSelection: 'none' })
    assert.equal(gvModel.identity.name, 'Glorious Vanity')
    assert.ok(
      gvModel.stats.some((s) => s.id === 'explicit.pseudo_timeless_jewel_ahuana' && s.values[0] === 4321),
      `真实 ready.json 下 ${vanityLine} 应命中 explicit.pseudo_timeless_jewel_ahuana (4321)`
    )
  }

  assert.deepEqual(unmatchedReports, [])
})
