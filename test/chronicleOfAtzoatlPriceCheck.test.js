import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  HIGH_VALUE_TEMPLE_ROOM_STAT_IDS,
  INCURSION_TEMPLE_ROOMS
} from '../shared/incursionTempleRooms.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createPriceCheckModel, refreshPseudoStats } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { sanitizePriceCheckModel } from '../electron/modules/priceCheck/query/sanitizer.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const intlCatalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)
const cnCatalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8')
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

const FIXTURE_ENTRIES = [
  dat('itemclasses', 'MiscMapItem', 'Name', 'Misc Map Items', '其它', '裂隙之石'),
  dat('itemclasses', 'IncursionItem', 'Name', 'Incursion Items', '穿越物品', '穿越物品'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/IncursionTemple', 'Name', 'Chronicle of Atzoatl', '阿茲瓦特史記', '阿佐亚特编年史'),
  dat('clientstrings', 'ItemDescriptionIncursionAccessibleRooms', 'Text', 'Open Rooms:', '開啟房間：', '开启的房间：'),
  dat('clientstrings', 'ItemDescriptionIncursionInaccessibleRooms', 'Text', 'Obstructed Rooms:', '受阻的房間：', '堵塞的房间：'),
  dat(
    'clientstrings',
    'ItemisedTempleDescriptionText',
    'Text',
    'Right click this item to view the Temple of Atzoatl.\r\nCan be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.',
    '右鍵點擊此物品來檢視阿茲瓦特神廟。\r\n可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。',
    '右键单击此项可查看阿佐亚特神庙。\r\n可以在私人地图装置中使用，在当天开启一扇通向阿佐亚特神庙的传送门。'
  ),
  ...INCURSION_TEMPLE_ROOMS.map((room, index) => dat('incursionrooms', `Room${index}`, 'Name', room.en, room.tw, room.cn))
]

function createIntlService(entries = FIXTURE_ENTRIES) {
  const unmatchedReports = []
  const searches = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'test-chronicle-atzoatl-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (league, query) => {
        searches.push({ league, query })
        return { id: 'test-chronicle', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true
  return { service, unmatchedReports, searches }
}

const REPORTED_10_DIAG_CHRONICLE = [
  '物品类别: 裂隙之石',
  '稀 有 度: 普通',
  '阿佐亚特编年史',
  '--------',
  '区域等级: 83',
  '--------',
  '开启的房间：',
  '封印死亡之廷 (等阶:3)',
  '多里亚尼学会 (等阶:3)',
  '不朽圣殿 (等阶:3)',
  '护卫间 (等阶:1)',
  '神器博物馆 (等阶:3)',
  '传奇大厅 (等阶:3)',
  '工程科 (等阶:2)',
  '腐化之间 (等阶:1)',
  '旁者之屋 (等阶:3)',
  '强能神殿 (等阶:1)',
  '堵塞的房间：',
  '烈毒花园 (等阶:1)',
  '--------',
  '右键单击此项可查看阿佐亚特神庙。',
  '可以在私人地图装置中使用，在当天开启一扇通向阿佐亚特神庙的传送门。'
].join('\n')

test('线上回归 10 条国际服阿佐亚特编年史房间行：零 unmatched_cn_line、全量映射官方 pseudo_temple_* 且不误发 map.breachstone', async () => {
  const { service, unmatchedReports, searches } = createIntlService()
  const result = await service.check({
    league: 'Keepers',
    text: REPORTED_10_DIAG_CHRONICLE,
    options: { initialSelection: 'auto' }
  })

  assert.deepEqual(unmatchedReports, [], '10 条开启房间与堵塞房间均不得触发 unmatched_cn_line 上报')
  assert.equal(result.model.identity.type, 'Chronicle of Atzoatl')
  assert.equal(result.model.identity.category, '')
  assert.deepEqual(result.model.unknownStats, [])

  const expectedOpenIds = [
    'pseudo.pseudo_temple_strongbox_3',
    'pseudo.pseudo_temple_gem_room_3',
    'pseudo.pseudo_temple_healing_room_3',
    'pseudo.pseudo_temple_breeding_room_1',
    'pseudo.pseudo_temple_chests_3',
    'pseudo.pseudo_temple_legion_3',
    'pseudo.pseudo_temple_workshop_2',
    'pseudo.pseudo_temple_corruption_room_1',
    'pseudo.pseudo_temple_breach_room_3',
    'pseudo.pseudo_temple_empowering_room_1'
  ]
  const actualIds = result.model.stats.map((stat) => stat.id)
  assert.deepEqual(actualIds, expectedOpenIds)
  assert.equal(actualIds.includes('pseudo.pseudo_temple_poison_room_1'), false, '堵塞的房间不得加入市集筛选条件')

  // 原文展示保持中文房间名，方便国际服汉化用户直观识别
  const doryaniStat = result.model.stats.find((stat) => stat.id === 'pseudo.pseudo_temple_gem_room_3')
  assert.equal(doryaniStat.displayText, '多里亚尼学会 (等阶:3)')
  assert.equal(doryaniStat.enabled, true, '高价值 3 阶多里亚尼学会应在 auto 模式下自动预选')
  assert.equal(
    result.model.stats.filter((stat) => stat.enabled).map((stat) => stat.id).join(','),
    'pseudo.pseudo_temple_gem_room_3',
    '其余普通房间默认不自动勾选，避免交集过严导致查不到挂单'
  )

  // 官方查询负载校验：无错误 map.breachstone 分类，正确携带 pseudo_temple_gem_room_3
  assert.equal(searches.length, 1)
  const query = searches[0].query.query
  assert.equal(query.type, 'Chronicle of Atzoatl')
  assert.equal(query.filters?.type_filters?.filters?.category, undefined)
  assert.deepEqual(
    query.stats[0].filters.map((f) => f.id),
    ['pseudo.pseudo_temple_gem_room_3']
  )

  // refreshPseudoStats 与 sanitizePriceCheckModel 均完整保留神庙房间且不污染 min/max
  const refreshed = refreshPseudoStats(structuredClone(result.model), intlCatalog, { initialSelection: 'auto' })
  assert.equal(refreshed.stats.length, expectedOpenIds.length)
  const sanitized = sanitizePriceCheckModel(result.model, intlCatalog, result.model.facts, result.model.item.category, result.model)
  assert.equal(sanitized.stats.length, expectedOpenIds.length)
  for (const stat of sanitized.stats) {
    assert.equal(stat.min, undefined)
    assert.equal(stat.max, undefined)
  }
  const rebuiltQuery = buildOfficialTradeQuery(sanitized)
  assert.equal(rebuiltQuery.query.filters?.type_filters?.filters?.category, undefined)
})

test('全量 87 间阿佐亚特神庙房间（EN / CN / TW / 历史与目录别名 / 0~3 阶 / 开启与堵塞）双服 100% 精准解析映射', () => {
  const dictWithEmptyEntries = createLocalizationDictionary([])
  const dictWithFullEntries = createLocalizationDictionary(FIXTURE_ENTRIES)

  const queryableRooms = INCURSION_TEMPLE_ROOMS.filter((room) => room.id)
  assert.equal(queryableRooms.length, 86, '应完整覆盖官方交易目录全部 86 间可查房间')
  assert.equal(INCURSION_TEMPLE_ROOMS.length, 87, '应包含 86 间可查房间 + 1 间入口房')

  const makeClip = ({ itemClass, itemName, openHeader, openLines, obstructedHeader = '', obstructedLines = [], desc = '' }) => [
    itemClass,
    itemClass.startsWith('Item Class:') ? 'Rarity: Normal' : '稀 有 度: 普通',
    itemName,
    '--------',
    itemClass.startsWith('Item Class:') ? 'Area Level: 83' : '区域等级: 83',
    '--------',
    openHeader,
    ...openLines,
    ...(obstructedLines.length ? [obstructedHeader, ...obstructedLines] : []),
    ...(desc ? ['--------', desc] : [])
  ].join('\n')

  // 1. 英文直解析（国际服英文原版）
  const enOpenLines = INCURSION_TEMPLE_ROOMS.map((room) => room.tier > 0 ? `${room.en} (Tier ${room.tier})` : room.en)
  const enClip = makeClip({
    itemClass: 'Item Class: Misc Map Items',
    itemName: 'Chronicle of Atzoatl',
    openHeader: 'Open Rooms:',
    openLines: enOpenLines,
    obstructedHeader: 'Obstructed Rooms:',
    obstructedLines: ['Poison Garden (Tier 1)', 'Banquet Hall'],
    desc: 'Right-click this item to view the Temple of Atzoatl.\nCan be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.'
  })
  const enParsed = parseItemInfo(enClip)
  assert.deepEqual(enParsed.explicitMods, [])
  assert.equal(enParsed.areaLevel, 83)
  assert.equal(enParsed.chronicleRooms.open.length, 87)
  assert.equal(enParsed.chronicleRooms.obstructed.length, 2)
  const enModel = createPriceCheckModel(enParsed, intlCatalog, { initialSelection: 'all' })
  assert.deepEqual(enModel.unknownStats, [])
  assert.equal(enModel.stats.length, 86)
  assert.deepEqual(new Set(enModel.stats.map((s) => s.id)), new Set(queryableRooms.map((r) => r.id)))

  // 2. 国服简中直解析（含全部 87 间房间，含异象研究实验室/皇家熔炉/宏伟反应堆/创世摇篮/强能神殿/多里亚尼学会等 3.30 译名）
  const cnOpenLines = INCURSION_TEMPLE_ROOMS.map((room) => room.tier > 0 ? `${room.cn} (等阶:${room.tier})` : room.cn)
  const cnClip = makeClip({
    itemClass: '物品类别: 裂隙之石',
    itemName: '阿佐亚特编年史',
    openHeader: '开启的房间：',
    openLines: cnOpenLines,
    obstructedHeader: '堵塞的房间：',
    obstructedLines: ['烈毒花园 (等阶:1)', '宴会厅'],
    desc: '右键点击该物品可以查看阿佐亚特神庙。\n可在私人地图装置中使用，以开启前往现今阿佐亚特神庙的传送门。'
  })
  const cnParsed = parseItemInfo(cnClip)
  assert.deepEqual(cnParsed.explicitMods, [])
  const cnModel = createPriceCheckModel(cnParsed, cnCatalog, { initialSelection: 'auto' })
  assert.deepEqual(cnModel.unknownStats, [])
  assert.equal(cnModel.stats.length, 86)
  assert.deepEqual(new Set(cnModel.stats.map((s) => s.id)), new Set(queryableRooms.map((r) => r.id)))
  assert.deepEqual(
    new Set(cnModel.stats.filter((s) => s.enabled).map((s) => s.id)),
    HIGH_VALUE_TEMPLE_ROOM_STAT_IDS,
    'auto 模式应且仅应自动预选 5 间高价值 3 阶房间'
  )

  // 3. 国际服简中 / 官繁（分别在有完整词库与空词库兜底下）均 100% 还原无残余中文
  const twOpenLines = INCURSION_TEMPLE_ROOMS.map((room) => room.tier > 0 ? `${room.tw} (階級 ${room.tier})` : room.tw)
  const twClip = makeClip({
    itemClass: '物品種類: 其它',
    itemName: '阿茲瓦特史記',
    openHeader: '開啟房間：',
    openLines: twOpenLines,
    obstructedHeader: '受阻的房間：',
    obstructedLines: ['監獄花園 (階級 1)', '神殿宴會場'],
    desc: '右鍵點擊此物品來檢視阿茲瓦特神廟。\n可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。'
  })

  for (const [label, dict, clip] of [
    ['intl-cn-full-dict', dictWithFullEntries, cnClip],
    ['intl-cn-empty-dict', dictWithEmptyEntries, cnClip],
    ['intl-tw-full-dict', dictWithFullEntries, twClip],
    ['intl-tw-empty-dict', dictWithEmptyEntries, twClip]
  ]) {
    const resolved = dict.resolve(clip, { normalizeStatSigns: true, catalog: intlCatalog, allowUnresolvedModifiers: true })
    assert.equal(resolved.unresolvedModifierLines, undefined, `${label} 不应有未还原中文行`)
    const parsed = parseItemInfo(resolved.text)
    assert.deepEqual(parsed.explicitMods, [], `${label} 不应有残留 explicitMods`)
    const model = createPriceCheckModel(parsed, intlCatalog, { initialSelection: 'none' })
    assert.deepEqual(model.unknownStats, [], `${label} 不应有 unknownStats`)
    assert.equal(model.stats.length, 86, `${label} 应完整映射 86 间可查房间`)
    assert.deepEqual(new Set(model.stats.map((s) => s.id)), new Set(queryableRooms.map((r) => r.id)), label)
  }

  // 4. 历史/目录别名与三阶同名“创世摇篮/创生摇篮/Cradle of Creation”严格按等阶消歧
  const aliasClip = makeClip({
    itemClass: '物品类别: 穿越物品',
    itemName: '阿佐亚特编年史',
    openHeader: '开启的房间：',
    openLines: [
      '创世摇篮 (等阶:1)',
      '创生摇篮 (等阶:2)',
      '阿兹里的王座 (等阶:3)',
      '分裂研究实验室 (等阶:1)',
      '妖塔熔炉 (等阶:2)',
      '妖塔反应堆 (等阶:2)',
      '强能神龛 (等阶:1)',
      '铸甲师工坊 (等阶:1)',
      '闪电工坊 (等阶:1)',
      '闪电环廊 (等阶:3)',
      '多里亚尼多里亚尼学会 (等阶:3)'
    ]
  })
  const aliasResolved = dictWithEmptyEntries.resolve(aliasClip, { normalizeStatSigns: true, catalog: intlCatalog, allowUnresolvedModifiers: true })
  assert.equal(aliasResolved.unresolvedModifierLines, undefined)
  const aliasModel = createPriceCheckModel(parseItemInfo(aliasResolved.text), intlCatalog, { initialSelection: 'none' })
  assert.deepEqual(aliasModel.unknownStats, [])
  assert.deepEqual(aliasModel.stats.map((s) => s.id), [
    'pseudo.pseudo_temple_queens_chambers_1',
    'pseudo.pseudo_temple_queens_chambers_2',
    'pseudo.pseudo_temple_queens_chambers_3',
    'pseudo.pseudo_temple_breach_room_1',
    'pseudo.pseudo_temple_boss_fire_2',
    'pseudo.pseudo_temple_boss_lightning_2',
    'pseudo.pseudo_temple_empowering_room_1',
    'pseudo.pseudo_temple_armour_room_1',
    'pseudo.pseudo_temple_boss_lightning_1',
    'pseudo.pseudo_temple_boss_lightning_3',
    'pseudo.pseudo_temple_gem_room_3'
  ])
})

test('安全护栏：第三方神庙房间备注补丁（[...]）不得误吞，仍准确进入 unknownStats 供词缀补丁检测', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const patched = [
    '物品类别: 裂隙之石',
    '稀 有 度: 普通',
    '阿佐亚特编年史',
    '--------',
    '区域等级: 83',
    '--------',
    '开启的房间：',
    '腐化风暴[风暴室Ⅲ] (等阶:3)',
    '勘查员的学习室 (等阶:1)'
  ].join('\n')

  const resolved = dict.resolve(patched, { normalizeStatSigns: true, catalog: intlCatalog, allowUnresolvedModifiers: true })
  assert.deepEqual(resolved.unresolvedModifierLines, ['腐化风暴[风暴室Ⅲ] (等阶:3)'])

  const parsed = parseItemInfo(resolved.text)
  const model = createPriceCheckModel(parsed, intlCatalog, { initialSelection: 'none' })
  assert.deepEqual(model.stats.map((s) => s.id), ['pseudo.pseudo_temple_cartography_room_1'])
  assert.deepEqual(model.unknownStats.map((u) => u.text), ['腐化风暴[风暴室Ⅲ] (等阶:3)'])
})

test('云端 analysisRules VM 沙箱验真：打包后的规则包可独立完成国际服/国服编年史解析、还原与建查', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })

  const dict = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)
  const resolved = dict.resolve(REPORTED_10_DIAG_CHRONICLE, {
    normalizeStatSigns: true,
    catalog: intlCatalog,
    allowUnresolvedModifiers: true
  })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.match(resolved.text, /Court of Sealed Death \(Tier 3\)/)
  assert.match(resolved.text, /Doryani's Institute \(Tier 3\)/)
  assert.match(resolved.text, /Shrine of Empowerment \(Tier 1\)/)

  const parsed = sandbox.parseItemInfo(resolved.text)
  assert.deepEqual(parsed.explicitMods, [])
  assert.equal(parsed.areaLevel, 83)

  const model = sandbox.createPriceCheckModel(parsed, intlCatalog, { initialSelection: 'auto' })
  assert.equal(model.identity.type, 'Chronicle of Atzoatl')
  assert.deepEqual(model.unknownStats, [])
  assert.equal(model.stats.length, 10)
  sandbox.applyOriginalModifierText(model, resolved.lineMappings)
  assert.equal(model.stats.find((s) => s.id === 'pseudo.pseudo_temple_gem_room_3')?.displayText, '多里亚尼学会 (等阶:3)')

  const query = sandbox.buildOfficialTradeQuery(model)
  assert.equal(query.query.type, 'Chronicle of Atzoatl')
  assert.equal(query.query.filters?.type_filters?.filters?.category, undefined)
  assert.deepEqual(query.query.stats[0].filters.map((f) => f.id), ['pseudo.pseudo_temple_gem_room_3'])
})

test('真实签名 ready.json 回归：10 条线上诊断行与全量 87 间房在真实国际服词库下零未匹配', async (t) => {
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

  const res = await service.check({
    league: 'Keepers',
    text: REPORTED_10_DIAG_CHRONICLE,
    options: { initialSelection: 'auto' }
  })
  assert.equal(res.model.identity.type, 'Chronicle of Atzoatl')
  assert.deepEqual(res.model.unknownStats, [])
  assert.equal(res.model.stats.length, 10)
  assert.deepEqual(unmatchedReports, [])
})
