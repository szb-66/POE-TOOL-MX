import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { CHART_REGION_ALIASES, CHART_SHAPES, parseCopiedChartFragment } from '../electron/modules/priceCheck/chartRegions.js'
import { normalizeItemTextLanguage } from '../shared/itemTextLanguage.js'
import { resolvePriceCheckCategory } from '../shared/priceCheckMetadata.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))

const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex')
const dat = (table, id, field, en, tw, cn = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  tw,
  ...(cn ? { cn } : {}),
  sourceHash: sha256(en)
})
const stat = (id, en, tw, cn = '', table = 'metadata/statdescriptions/stat_descriptions.csd') => ({
  kind: 'stat',
  table,
  id,
  field: 'text',
  en,
  tw,
  ...(cn ? { cn } : {}),
  sourceHash: sha256(en)
})

const TW_FIXTURE_ENTRIES = [
  // 7 Sanctum Relics + their 7 official [DO NOT USE] collisions (official TW omits [DO NOT USE] prefix)
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic1x2', 'Name', '[DO NOT USE] Censer Relic', '香爐聖物', '[请勿使用]香炉遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic1x2', 'Name', 'Censer Relic', '香爐聖物', '香炉遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic2x1', 'Name', '[DO NOT USE] Urn Relic', '古甕聖物', '[请勿使用]壶瓮遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic2x1', 'Name', 'Urn Relic', '古甕聖物', '壶瓮遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic2x2', 'Name', '[DO NOT USE] Coffer Relic', '寶箱聖物', '[请勿使用]匣柜遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic2x2', 'Name', 'Coffer Relic', '寶箱聖物', '匣柜遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic1x3', 'Name', '[DO NOT USE] Tome Relic', '卷冊聖物', '[请勿使用]典籍遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic1x3', 'Name', 'Tome Relic', '卷冊聖物', '典籍遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic3x1', 'Name', '[DO NOT USE] Candlestick Relic', '燭台聖物', '[请勿使用]烛台遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic3x1', 'Name', 'Candlestick Relic', '燭台聖物', '烛台遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic1x4', 'Name', '[DO NOT USE] Processional Relic', '詩歌聖物', '[请勿使用]圣歌遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic1x4', 'Name', 'Processional Relic', '詩歌聖物', '圣歌遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/Relic4x1', 'Name', '[DO NOT USE] Papyrus Relic', '草紙聖物', '[请勿使用]纸草遗物'),
  dat('baseitemtypes', 'Metadata/Items/Relics/SanctumRelic4x1', 'Name', 'Papyrus Relic', '草紙聖物', '纸草遗物'),
  // Sanctum relic mods & descriptions
  dat('mods', 'SanctumRelicStartingInspiration3', 'Name', 'Inspiring', '增強的', '启迪的'),
  dat('mods', 'SanctumRelicRoomReveal2', 'Name', 'of Illumination', '照明之', '照明之'),
  stat('sanctum_starting_inspiration', 'Gain {0} Inspiration at the start of the Sanctum', '聖域開始時，獲得 {0} 啟發', '进入禁域时获得 {0} 点启迪'),
  stat('sanctum_extra_rooms_revealed', 'An additional Room is revealed on the Sanctum Map', '額外揭露聖域地圖上 1 個房間', '禁域地图上额外揭示 1 个房间'),
  stat('sanctum_resolve_mitigation', '{0}% Resolve Mitigation from Enemy Hits', '敵人擊中有 {0}% 決心輕減', '敌人击中时有 {0}% 坚毅减伤'),
  dat('clientstrings', 'ItemDescriptionSanctumRelic', 'Text', 'Place this item on the Relic Altar at the start of each Sanctum Run', '每次聖域開始時，將此物品放於聖物祭壇', '在每次禁域探险开始时将此物品放在遗物祭坛上'),
  dat('clientstrings', 'ItemPopupUnmodifiable', 'Text', 'Unmodifiable', '不可調整的', '不可改变'),

  // Hinekora's Lock & Ring / Shield / Boots / Fishing Rod / Ward Helmet / Piece / Cluster Jewel / Gem
  dat('baseitemtypes', 'Metadata/Items/Currency/CurrencyHinekoraLock', 'Name', "Hinekora's Lock", '悉妮蔻拉的髮絲', '辛格拉的锁'),
  dat('baseitemtypes', 'Metadata/Items/Rings/Ring12', 'Name', 'Two-Stone Ring', '雙玉戒指', '双玉戒指'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Shields/ShieldInt10', 'Name', 'Titanium Spirit Shield', '鈦金靈盾', '巨人魔盾'),
  dat('baseitemtypes', 'Metadata/Items/Weapons/TwoHandWeapons/FishingRods/FishingRod1', 'Name', 'Fishing Rod', '魚竿', '鱼竿'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Helmets/HelmetExpedition3', 'Name', 'Runic Crown', '符文之冠', '符文王冠'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Boots/BootsInt11', 'Name', 'Warlock Boots', '術士長靴', '术士长靴'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Boots/BootsInt9', 'Name', 'Sorcerer Boots', '術士長靴', '术士长靴'),
  dat('baseitemtypes', 'Metadata/Items/UniqueFragments/FragmentUniqueBelt1_1', 'Name', 'Cloth Belt Piece', '飾布腰帶碎片', '饰布腰带(碎片)'),
  dat('baseitemtypes', 'Metadata/Items/UniqueFragments/FragmentUniqueAmulet1_1', 'Name', 'Primordial Fragment', '先祖碎片', '始源碎片'),
  dat('baseitemtypes', 'Metadata/Items/Currency/CurrencyRerollUniqueShard', 'Name', 'Ancient Shard', '古變石碎片', '远古石碎片'),
  dat('baseitemtypes', 'Metadata/Items/Currency/CurrencyRerollRare', 'Name', 'Chaos Orb', '混沌石', '混沌石'),
  dat('baseitemtypes', 'Metadata/Items/Jewels/JewelPassiveTreeExpansionLarge', 'Name', 'Large Cluster Jewel', '大型星團珠寶', '大型星团珠宝'),
  dat('activeskills', 'cyclone_alt_x', 'DisplayedName', 'Cyclone of Tumult', '旋風斬．騷動', '嚣狂之旋风斩'),
  dat('monstervarieties', 'Metadata/Monsters/LeagueBestiary/ChimeralBestiary', 'Name', 'Saqawine Chimeral', '薩卡瓦奇美拉', '萨卡瓦奇美拉'),

  // 3.30 Charts bases, shapes, rooms, descriptions
  dat('baseitemtypes', 'Metadata/Items/Deepwater/ChartSandy', 'Name', 'Sandy Seabed Chart', '沙質海床海圖', '金沙海床海图'),
  dat('baseitemtypes', 'Metadata/Items/Deepwater/ChartCoralForest', 'Name', 'Coral Forest Chart', '珊瑚林海圖', '珊瑚密林海图'),
  dat('baseitemtypes', 'Metadata/Items/Deepwater/ChartCoralReef', 'Name', 'Coral Reef Chart', '珊瑚礁海圖', '珊瑚暗礁海图'),
  dat('baseitemtypes', 'Metadata/Items/Deepwater/ChartThermalVents', 'Name', 'Thermal Vents Chart', '海底熱泉海圖', '热泉裂口海图'),
  dat('clientstrings', 'ItemDisplayChartShapeEnd', 'Text', 'End', '終點', '端点'),
  dat('clientstrings', 'ItemDisplayChartShapeCorner', 'Text', 'Corner', '轉角', '角落'),
  dat('clientstrings', 'ItemDisplayChartShapeStraight', 'Text', 'Straight', '直線', '直线'),
  dat('clientstrings', 'ItemDisplayChartShapeJunction', 'Text', 'Junction', '交界處', '节点'),
  dat('clientstrings', 'ItemDisplayChartShapeCrossing', 'Text', 'Crossing', '十字口', '交叉'),
  dat('clientstrings', 'ItemDescriptionDeepwaterChart', 'Text', 'Take this item to Valerie aboard the Sovereign to Chart this area.', '將此物品帶給君王號上的薇洛里，以測繪這片區域。', '将此物品带给瓦莱丽，登上君临号，为该区域绘制海图。'),
  dat('deepwaterrooms', 'SandyEnd1', 'Name', 'Abyssal Plain', '深海平原', '深渊平原'),
  dat('deepwaterrooms', 'SandyAnchorField1', 'Name', 'Anchorfield', '定錨點', '锚地'),
  dat('deepwaterrooms', 'CoralReefBrineKingShrines2', 'Name', "Brine King's Domain", '海洋王的領域', '海王领域'),
  dat('deepwaterrooms', 'ClamShelf1', 'Name', 'Clam-infested Shelf', '蛤蜊之架', '蛤蜊海架'),
  dat('deepwaterrooms', 'CoralReefDeepSeaDiver1', 'Name', 'Diving Shoals', '潛水沙洲', '深海浅滩'),
  dat('deepwaterrooms', 'CoralForestEldritchHorrors1', 'Name', 'Eldritch Depths', '異能深溝', '古灵深渊'),
  dat('deepwaterrooms', 'SandyHazardBoat1', 'Name', 'Hazardous Depths', '危機海淵', '险恶深渊'),
  dat('deepwaterrooms', 'SandyBathyspheres2', 'Name', 'Infested Bathyspheres', '感染潛水球', '感染潜航球'),
  dat('deepwaterrooms', 'SandyCrashedShipArena', 'Name', "Kishara's Rest", '奇夏拉安眠地', '琪莎拉安息处'),
  dat('deepwaterrooms', 'LostRuins1', 'Name', 'Lost Ruins', '失落遺跡', '失落遗迹'),
  dat('deepwaterrooms', 'CoralForestAbyssalPit1', 'Name', 'Pelagic Abyss', '遠洋深淵', '远洋深渊'),
  dat('deepwaterrooms', 'CoralReefCorner1', 'Name', 'Seafloor Ridges', '海底山脊', '海底山脊'),
  dat('deepwaterrooms', 'CoralForestStarfishPillars1', 'Name', 'Sea Pillars', '海洋之柱', '海之柱'),
  dat('deepwaterrooms', 'SunkenTotems1', 'Name', 'Sunken Totems', '沉沒圖騰', '沉没图腾'),
  dat('deepwaterrooms', 'CoralForestCross1', 'Name', 'Undersea Groves', '海底幽林', '海底林地'),
  dat('deepwaterrooms', 'SandyFishy1', 'Name', 'Unremarkable Seabed', '平凡海床', '无趣海床'),
  dat('deepwaterrooms', 'ThermalVentsCross1', 'Name', '[DNT] ThermalVentsCross1', '[DNT] ThermalVentsCross1'),

  // ItemClasses (including Pieces / Shards collision on 碎片)
  dat('itemclasses', 'UniqueShard', 'Name', 'Shards', '碎片', '碎片'),
  dat('itemclasses', 'UniqueFragment', 'Name', 'Pieces', '碎片', '片段'),
  dat('itemclasses', 'SanctumResearch', 'Name', 'Sanctum Research', '聖域研究', '禁域研究'),
  dat('itemclasses', 'ItemisedCorpse', 'Name', 'Corpses', '屍體', '灵柩'),
  dat('itemclasses', 'Idol', 'Name', 'Idols', '魔偶', '雕像'),
  dat('itemclasses', 'MemoryLine', 'Name', 'Memories', '記憶', '回忆'),
  dat('itemclasses', 'BrequelFruit', 'Name', 'Wombgifts', '胎贈', '孕育赠礼'),
  dat('itemclasses', 'ItemisedMonster', 'Name', 'Itemised Monsters', '物品化魔物', '物品化魔物'),
  dat('baseitemtypes', 'Metadata/Items/Sanctum/SanctumKey', 'Name', 'Forbidden Tome', '禁忌之書', '禁域典籍'),

  // Item name prefixes (Synthesised / Vestigial)
  dat('clientstrings', 'SynthesisedItem', 'Text', 'Synthesised {0}', '追憶之 {0}', '忆境 {0}'),
  dat('clientstrings', 'DivergentItem', 'Text', 'Vestigial {0}', '殘存 {0}', '退化{0}'),

  // Veiled & general stats
  dat('clientstrings', 'ItemDisplayVeiledPrefix', 'Text', 'Veiled Prefix', '隱匿前綴', '影匿前缀'),
  dat('clientstrings', 'ItemDisplayVeiledSuffix', 'Text', 'Veiled Suffix', '隱匿後綴', '影匿后缀'),
  stat('base_maximum_life', '{0:+} to maximum Life', '{0:+} 最大生命', '{0:+} 最大生命'),
  stat('base_fire_damage_resistance_%', '{0:+}% to Fire Resistance', '{0:+}% 火焰抗性', '{0:+}% 火焰抗性'),
  stat('local_affliction_jewel_added_passives', 'Adds {0} Passive Skills', '增加 {0} 個天賦技能', '增加 {0} 个天赋技能')
]

function createIntlService(entries = TW_FIXTURE_ENTRIES) {
  const requests = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        requests.push({ league, query })
        return { id: 'tw-test', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  return { service, requests }
}

test('工单 FB-20261227-69E420AD 原始繁中魔法香炉圣物完整端到端查价通过且两条圣物词缀均命中 sanctum 命名空间', () => {
  const { service } = createIntlService()
  const ticketText = `物品種類: 聖物
稀有度: 魔法
增強的照明之香爐聖物
--------
物品等級: 83
--------
{ 前綴 "增強的"(階層：3) }
聖域開始時，獲得 21(21-25) 啟發
{ 後綴 "照明之"(階層：2) }
額外揭露聖域地圖上 1 個房間
--------
每次聖域開始時，將此物品放於聖物祭壇
--------
不可調整的`

  const model = service.parse(ticketText, { initialSelection: 'all' })
  assert.equal(model.identity.type, 'Censer Relic')
  assert.equal(model.identity.category, 'sanctum.relic')
  assert.equal(model.unknownStats.length, 0)
  assert.deepEqual(
    model.stats.map((s) => ({ id: s.id, type: s.type })),
    [
      { id: 'sanctum.stat_3102760194', type: 'sanctum' },
      { id: 'sanctum.stat_386901949', type: 'sanctum' }
    ]
  )

  const query = buildOfficialTradeQuery(model)
  assert.equal(query.query.type, 'Censer Relic')
  assert.equal(query.query.filters.type_filters.filters.category.option, 'sanctum.relic')
  assert.equal(query.query.filters.type_filters.filters.rarity.option, 'nonunique')
  assert.equal(query.query.stats[0].filters.length, 2)
  assert.equal(query.query.stats[0].filters[0].id, 'sanctum.stat_3102760194')
  assert.equal(query.query.stats[0].filters[0].value.min, 21)
})

test('全部 7 种繁中魔法圣物过滤 [DO NOT USE] 撞名并准确匹配 sanctum 词缀，且普通装备不受 sanctum 命名空间影响', () => {
  const { service } = createIntlService()
  const expectedRelics = [
    ['古甕聖物', 'Urn Relic'],
    ['寶箱聖物', 'Coffer Relic'],
    ['香爐聖物', 'Censer Relic'],
    ['卷冊聖物', 'Tome Relic'],
    ['燭台聖物', 'Candlestick Relic'],
    ['詩歌聖物', 'Processional Relic'],
    ['草紙聖物', 'Papyrus Relic']
  ]
  for (const [twBase, enBase] of expectedRelics) {
    const text = `物品種類: 聖物\n稀有度: 魔法\n增強的照明之${twBase}\n--------\n物品等級: 83\n--------\n{ 前綴 "增強的"(階層：3) }\n敵人擊中有 12% 決心輕減\n{ 後綴 "照明之"(階層：2) }\n額外揭露聖域地圖上 1 個房間`
    const model = service.parse(text, { initialSelection: 'all' })
    assert.equal(model.identity.type, enBase)
    assert.equal(model.identity.category, 'sanctum.relic')
    assert.equal(model.unknownStats.length, 0)
    assert.ok(model.stats.every((s) => s.type === 'sanctum' && s.id.startsWith('sanctum.')))
  }

  // 非圣物普通稀有装备仍走 explicit 命名空间，绝不误入 sanctum
  const normalRing = service.parse(
    `物品種類: 戒指\n稀有度: 稀有\n測試 戒指\n雙玉戒指\n--------\n物品等級: 84\n--------\n{ 前綴 "增強的"(階層：1) }\n+70 最大生命`,
    { initialSelection: 'all' }
  )
  assert.equal(normalRing.stats[0].type, 'explicit')
  assert.equal(normalRing.stats[0].id, 'explicit.stat_3299347043')
})

test("Hinekora's Lock（悉妮蔻拉的髮絲）繁/英通货本体查价不被误替换，装备底部锁定状态行仍正常归一化", () => {
  const { service } = createIntlService()

  const twLock = service.parse(
    `物品種類: 可堆疊通貨\n稀有度: 通貨\n悉妮蔻拉的髮絲\n--------\n堆疊數量: 1/10`,
    { initialSelection: 'auto' }
  )
  assert.equal(twLock.identity.type, "Hinekora's Lock")
  assert.equal(twLock.identity.category, 'currency')

  const enLock = service.parse(
    `Item Class: Stackable Currency\nRarity: Currency\nHinekora's Lock\n--------\nStack Size: 1/10`,
    { initialSelection: 'auto' }
  )
  assert.equal(enLock.identity.type, "Hinekora's Lock")
  assert.equal(enLock.identity.category, 'currency')

  // 装备底部出现 Hinekora's Lock 锁定状态行时仍正常归一化且不进入词缀列表
  const lockedGearNormalized = normalizeItemTextLanguage(
    `Item Class: Rings\nRarity: Rare\nTest Ring\nTwo-Stone Ring\n--------\nItem Level: 84\n--------\n+70 to maximum Life\n--------\nHinekora's Lock`
  )
  assert.match(lockedGearNormalized, /^辛格拉的锁$/m)
  const lockedGearParsed = parseItemInfo(lockedGearNormalized)
  assert.equal(lockedGearParsed.name, 'Test Ring')
  assert.equal(lockedGearParsed.baseName, 'Two-Stone Ring')
  assert.deepEqual(lockedGearParsed.explicitMods, ['+70 to maximum Life'])

  const twLockedGear = service.parse(
    `物品種類: 戒指\n稀有度: 稀有\n測試 戒指\n雙玉戒指\n--------\n物品等級: 84\n--------\n+70 最大生命\n--------\n悉妮蔻拉的髮絲`,
    { initialSelection: 'all' }
  )
  assert.equal(twLockedGear.identity.type, 'Two-Stone Ring')
  assert.equal(twLockedGear.unknownStats.length, 0)
  assert.equal(twLockedGear.stats.length, 1)
})

test('国际服英/简/繁盾牌、钓竿与高频交易分类映射全部准确恢复', () => {
  const { service } = createIntlService()

  for (const text of [
    `物品種類: 盾\n稀有度: 稀有\n測試 盾牌\n鈦金靈盾\n--------\n物品等級: 85\n--------\n+70 最大生命`,
    `Item Class: Shields\nRarity: Rare\nTest Shield\nTitanium Spirit Shield\n--------\nItem Level: 85\n--------\n+70 to maximum Life`
  ]) {
    const model = service.parse(text, { initialSelection: 'all' })
    assert.equal(model.identity.type, 'Titanium Spirit Shield')
    assert.equal(model.identity.category, 'armour.shield')
    assert.equal(buildOfficialTradeQuery(model).query.filters.type_filters.filters.category.option, 'armour.shield')
  }

  for (const text of [
    `物品種類: 魚竿\n稀有度: 普通\n魚竿\n--------\n物品等級: 85`,
    `Item Class: Fishing Rods\nRarity: Normal\nFishing Rod\n--------\nItem Level: 85`
  ]) {
    const model = service.parse(text, { initialSelection: 'auto' })
    assert.equal(model.identity.type, 'Fishing Rod')
    assert.equal(model.identity.category, 'weapon.rod')
    assert.equal(buildOfficialTradeQuery(model).query.filters.type_filters.filters.category.option, 'weapon.rod')
  }

  assert.equal(resolvePriceCheckCategory('盾牌')?.category, 'armour.shield')
  assert.equal(resolvePriceCheckCategory('钓竿')?.category, 'weapon.rod')
  assert.equal(resolvePriceCheckCategory('聖物')?.category, 'sanctum.relic')
  assert.equal(resolvePriceCheckCategory('聖域研究')?.category, 'sanctum.research')
  assert.equal(resolvePriceCheckCategory('契約書')?.category, 'heistmission.contract')
  assert.equal(resolvePriceCheckCategory('藍圖')?.category, 'heistmission.blueprint')
  assert.equal(resolvePriceCheckCategory('屍體')?.category, 'corpse')
  assert.equal(resolvePriceCheckCategory('魔偶')?.category, 'idol')
  assert.equal(resolvePriceCheckCategory('記憶')?.category, 'memoryline')
  assert.equal(resolvePriceCheckCategory('胎贈')?.category, 'wombgift')
  assert.equal(resolvePriceCheckCategory('傳奇碎片')?.category, 'currency.piece')
})

test('3.30 海图繁中/英文/简中全矩阵：4 底材 × 5 形状 × 16 区域 × 3 语言（动态词库与静态兜底各 960 组）', () => {
  const basesByLang = {
    tw: ['沙質海床海圖', '珊瑚林海圖', '珊瑚礁海圖', '海底熱泉海圖'],
    cn: ['金沙海床海图', '珊瑚密林海图', '珊瑚暗礁海图', '热泉裂口海图'],
    en: ['Sandy Seabed Chart', 'Coral Forest Chart', 'Coral Reef Chart', 'Thermal Vents Chart']
  }
  const shapesByLang = {
    tw: [
      ['終點', '1', 'endpoint'],
      ['轉角', '2', 'corner'],
      ['直線', '3', 'straight'],
      ['交界處', '4', 'tee'],
      ['十字口', '5', 'cross']
    ],
    cn: [
      ['端点', '1', 'endpoint'],
      ['角落', '2', 'corner'],
      ['直线', '3', 'straight'],
      ['节点', '4', 'tee'],
      ['交叉', '5', 'cross']
    ],
    en: [
      ['End', '1', 'endpoint'],
      ['Corner', '2', 'corner'],
      ['Straight', '3', 'straight'],
      ['Junction', '4', 'tee'],
      ['Crossing', '5', 'cross']
    ]
  }
  const twRegionMap = {
    AbyssalPlain: '深海平原',
    Anchorfield: '定錨點',
    BrineKingsDomain: '海洋王的領域',
    ClamInfestedShelf: '蛤蜊之架',
    DivingShoals: '潛水沙洲',
    EldritchDepths: '異能深溝',
    HazardousDepths: '危機海淵',
    InfestedBathyspheres: '感染潛水球',
    KisharasRest: '奇夏拉安眠地',
    LostRuins: '失落遺跡',
    PelagicAbyss: '遠洋深淵',
    SeafloorRidges: '海底山脊',
    SeaPillars: '海洋之柱',
    SunkenTotems: '沉沒圖騰',
    UnderseaGroves: '海底幽林',
    UnremarkableSeabed: '平凡海床'
  }
  const formatChart = (lang, base, regionLabel, shapeLabel) => {
    if (lang === 'tw') {
      return `物品種類: 海圖\n稀有度: 稀有\n海怪 之圖\n${base}\n--------\n${regionLabel}\n海圖形狀： ${shapeLabel}\n區域等級: 83\n亡者硫酸: +35% (augmented)\n--------\n物品等級: 84\n--------\n將此物品帶給君王號上的薇洛里，以測繪這片區域。`
    }
    if (lang === 'cn') {
      return `物品类别: 海图\n稀 有 度: 稀有\n航海 测试\n${base}\n--------\n${regionLabel}\n海图形状：${shapeLabel}\n区域等级: 83\n亡者硫磺: +35% (augmented)\n--------\n物品等级: 84\n--------\n将此物品带给瓦莱丽，登上君临号，为该区域绘制海图。`
    }
    return `Item Class: Charts\nRarity: Rare\nStorm Route\n${base}\n--------\n${regionLabel}\nChart Shape: ${shapeLabel}\nArea Level: 83\nDead Man's Sulphur: +35% (augmented)\n--------\nItem Level: 84\n--------\nTake this item to Valerie aboard the Sovereign to Chart this area.`
  }

  const withoutDeepwaterRooms = TW_FIXTURE_ENTRIES.filter((entry) => entry.table !== 'deepwaterrooms')
  assert.equal(CHART_REGION_ALIASES.length, 16)
  assert.equal(CHART_SHAPES.length, 5)

  for (const [modeName, entries] of [['dynamic-deepwaterrooms', TW_FIXTURE_ENTRIES], ['static-fallback', withoutDeepwaterRooms]]) {
    const { service } = createIntlService(entries)
    let checked = 0
    for (const lang of ['tw', 'cn', 'en']) {
      for (const base of basesByLang[lang]) {
        for (const [shapeLabel, expectedShapeId, expectedPuzzleType] of shapesByLang[lang]) {
          for (const region of CHART_REGION_ALIASES) {
            const regionLabel = lang === 'tw'
              ? twRegionMap[region.type]
              : (lang === 'cn' ? region.displayName : region.englishName)
            const text = formatChart(lang, base, regionLabel, shapeLabel)
            const model = service.parse(text, { initialSelection: 'auto' })
            assert.equal(model.identity.category, 'chart', `${modeName}/${lang}/${base}/${region.type}`)
            assert.equal(model.identity.type, region.type, `${modeName}/${lang}/${base}/${region.type}`)
            assert.equal(model.identity.discriminator, 'chart')
            assert.equal(model.item.areaLevel, 83)
            assert.equal(model.item.deadmanSulphur, 35)
            assert.equal(model.properties.find((prop) => prop.id === 'map.shape')?.value, expectedShapeId)
            const query = buildOfficialTradeQuery(model)
            assert.deepEqual(query.query.type, { discriminator: 'chart', option: region.type })
            const parsedFragment = parseCopiedChartFragment(text)
            assert.equal(parsedFragment.isChart, true)
            assert.equal(parsedFragment.type, expectedPuzzleType)
            checked += 1
          }
        }
      }
    }
    assert.equal(checked, 960)
  }
})

test('繁中隐匿词缀头、无空格复合头、保護(Ward)、地區等級、野兽種類/屬類、星团说明行、變異宝石、碎片消歧与 Doryani 传奇', () => {
  const { service } = createIntlService()

  // 1. 隐匿词缀头（带空格与无空格）
  for (const veiledHeader of ['{ 隱匿 前綴 }', '{ 隱匿前綴 }']) {
    const veiledModel = service.parse(
      `物品種類: 戒指\n稀有度: 稀有\n測試 戒指\n雙玉戒指\n--------\n物品等級: 84\n--------\n${veiledHeader}\n隱匿前綴\n{ 後綴 "照明之"(階層：2) }\n+42% 火焰抗性`,
      { initialSelection: 'all' }
    )
    assert.equal(veiledModel.facts.veiled, true)
    assert.ok(veiledModel.stats.some((s) => s.id === 'explicit.stat_3372524247'))
  }

  // 2. 无空格复合工艺/破裂词缀头
  const compactHeaderModel = service.parse(
    `物品種類: 戒指\n稀有度: 稀有\n測試 戒指\n雙玉戒指\n--------\n物品等級: 84\n--------\n{ 已大師工藝前綴 "增強的"(等級: 1) }\n+55 最大生命\n{ 已破裂後綴 "照明之"(階層：1) }\n+46% 火焰抗性`,
    { initialSelection: 'all' }
  )
  assert.equal(compactHeaderModel.unknownStats.length, 0)
  assert.deepEqual(
    compactHeaderModel.stats.map((s) => ({ type: s.type, id: s.id })),
    [
      { type: 'crafted', id: 'crafted.stat_3299347043' },
      { type: 'fractured', id: 'fractured.stat_3372524247' }
    ]
  )

  // 3. 远征保護 (Ward)
  const wardModel = service.parse(
    `物品種類: 頭部\n稀有度: 稀有\n測試 皇冠\n符文之冠\n--------\n保護: 145 (augmented)\n物品等級: 85\n--------\n+70 最大生命`,
    { initialSelection: 'auto' }
  )
  assert.equal(wardModel.properties.find((prop) => prop.id === 'armour.ward')?.value, 145)

  // 4. 地區等級 + 野兽種類/屬類/科類（含 Stackable Currency 野兽与 Itemised Monsters 双路径）
  const dict = createLocalizationDictionary(TW_FIXTURE_ENTRIES)
  const resolvedBeast = dict.resolve(
    `物品種類: 物品化魔物\n稀有度: 稀有\n薩卡瓦奇美拉\n--------\n種類: 蜘蛛\n屬類: 節肢動物\n科類: 深淵\n--------\n點擊右鍵以將此加入你的狩獵誌`,
    { catalog, allowUnresolvedModifiers: true }
  )
  assert.match(resolvedBeast.text, /^Genus: /m)
  assert.match(resolvedBeast.text, /^Group: /m)
  assert.match(resolvedBeast.text, /^Family: /m)
  const parsedBeast = parseItemInfo(`物品種類: 可堆疊通貨\n稀有度: 稀有\n薩卡瓦奇美拉\n--------\n種類: 蜘蛛\n屬類: 節肢動物\n科類: 深淵\n--------\n`)
  assert.equal(parsedBeast.category, '已捕获野兽')
  const beastModel = service.parse(
    `物品種類: 可堆疊通貨\n稀有度: 稀有\n薩卡瓦奇美拉\n--------\n種類: 蜘蛛\n屬類: 節肢動物\n科類: 深淵\n--------\n點擊右鍵以將此加入你的狩獵誌`,
    { initialSelection: 'auto' }
  )
  assert.equal(beastModel.identity.type, 'Saqawine Chimeral')
  assert.equal(beastModel.identity.category, 'monster.beast')
  const sanctumResearchModel = service.parse(
    `物品種類: 聖域研究\n稀有度: 普通\n禁忌之書\n--------\n地區等級: 83\n--------\n物品等級: 83`,
    { initialSelection: 'auto' }
  )
  assert.equal(sanctumResearchModel.identity.type, 'Forbidden Tome')
  assert.equal(sanctumResearchModel.identity.category, 'sanctum.research')
  assert.equal(sanctumResearchModel.item.areaLevel, 83)

  // 5. 星团珠宝繁中说明行不污染显式词缀
  const parsedCluster = parseItemInfo(
    `物品種類: 珠寶\n稀有度: 稀有\n測試 珠寶\n大型星團珠寶\n--------\n物品等級: 84\n--------\n增加 8 個天賦技能 (enchant)\n--------\n+42% 火焰抗性\n--------\n放置於天賦樹已配置的巨型珠寶插槽中。附加的天賦點不與珠寶範圍互動。點擊右鍵從插槽中移除。`
  )
  assert.deepEqual(parsedCluster.explicitMods, ['+42% 火焰抗性'])

  // 6. 變異（改造）宝石
  const transGem = service.parse(
    `物品種類: 技能寶石\n稀有度: 寶石\n旋風斬．騷動\n--------\n等級: 20\n品質: +20%\n--------\n變異\n--------\n已汙染`,
    { initialSelection: 'auto' }
  )
  assert.equal(transGem.identity.type, 'Cyclone')
  assert.equal(transGem.identity.discriminator, 'alt_x')
  assert.equal(transGem.identity.category, 'gem.activegem')

  // 7. itemclasses「碎片」双向证据消歧（Pieces 正例、Shards 负例、无证据严格保留歧义）
  const pieceModel = service.parse(
    `物品種類: 碎片\n稀有度: 通貨\n飾布腰帶碎片\n--------\n物品等級: 80`,
    { initialSelection: 'auto' }
  )
  assert.equal(pieceModel.identity.type, 'Cloth Belt Piece')
  assert.equal(pieceModel.identity.category, 'currency.piece')

  const primordialResolved = dict.resolve(
    `物品種類: 碎片\n稀有度: 通貨\n先祖碎片\n--------\n物品等級: 80`,
    { catalog }
  )
  assert.match(primordialResolved.text, /^Item Class: Pieces$/m)
  assert.match(primordialResolved.text, /^Primordial Fragment$/m)

  const ancientShardModel = service.parse(
    `物品種類: 碎片\n稀有度: 通貨\n古變石碎片\n--------\n物品等級: 80`,
    { initialSelection: 'auto' }
  )
  assert.equal(ancientShardModel.identity.type, 'Ancient Shard')
  assert.equal(ancientShardModel.identity.category, 'currency')
  assert.notEqual(buildOfficialTradeQuery(ancientShardModel).query.filters.type_filters.filters.category.option, 'currency.piece')

  assert.throws(
    () => service.parse(`物品種類: 碎片\n稀有度: 通貨\n混沌石\n--------\n物品等級: 80`, { initialSelection: 'auto' }),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )

  // 8. 英文传奇名直通收窄繁中重名底材（Skyforth 唯一对应 Sorcerer Boots；双底材 Doryani's Delusion 严格保留安全护栏）
  const skyforth = service.parse(
    `物品種類: 鞋子\n稀有度: 傳奇\nSkyforth\n術士長靴\n--------\n物品等級: 85`,
    { initialSelection: 'auto' }
  )
  assert.equal(skyforth.identity.name, 'Skyforth')
  assert.equal(skyforth.identity.type, 'Sorcerer Boots')

  assert.throws(
    () => service.parse(`物品種類: 鞋子\n稀有度: 傳奇\nDoryani's Delusion\n術士長靴\n--------\n物品等級: 85`, { initialSelection: 'auto' }),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )

  // 9. 带前缀的繁中重名底材保留 LOCALIZATION_AMBIGUOUS，不吞成 LOCALIZATION_UNRESOLVED
  assert.throws(
    () => service.parse(`物品種類: 鞋子\n稀有度: 普通\n追憶之 術士長靴\n--------\n物品等級: 85`, { initialSelection: 'auto' }),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )
})

test('旧客户端壳层（v2.8.0 / v2.9.1）目录校验契约：真实 VM analysisRules 打包产物无需更新壳层即可通过圣物与繁/简/英海图且仍拦截非法底材与未知区域', async () => {
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const analysisRules = {
    call(name, ...args) {
      return vmEngine[name](...args)
    }
  }
  const vmService = new PriceCheckService({
    catalog,
    analysisRules,
    localizationProvider: () => TW_FIXTURE_ENTRIES,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search() { return { id: 'vm-legacy', total: 0, result: [] } },
      async fetch() { return { result: [] } }
    }
  })

  // 严格模拟 v2.8.0 (service.js:2399-2411) 与 v2.9.1 (service.js:2753-2765) 的精确旧壳层身份校验谓词
  const assertPassesLegacyShellGuard = (rawText) => {
    const dict = vmEngine.createLocalizationDictionary(TW_FIXTURE_ENTRIES)
    const resolved = dict.resolve(rawText, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
    const item = vmEngine.parseItemInfo(resolved.text)
    const model = vmEngine.createPriceCheckModel(item, catalog, { initialSelection: 'all' })
    if (resolved.localized && model.identity.category !== 'viscera') {
      const identity = model.identity
      const copiedBase = String(item.baseName || item.name || '')
      const expectedType = identity.type
      const mapIdentity = identity.discriminator === 'map' && copiedBase === '地图' && expectedType === 'Map'
      const blightMapIdentity = ['blighted', 'uberblighted'].includes(identity.discriminator) && copiedBase === '地图'
      const candidates = (catalog.items || []).filter((entry) => (
        ((String(entry.baseType || entry.type || '') === copiedBase && copiedBase === expectedType) ||
          (entry.unique === true && identity.name && String(entry.name || '') === identity.name &&
            String(entry.baseType || entry.type || '') === expectedType) ||
          (entry.discriminator === identity.discriminator && entry.baseType === expectedType &&
            (entry.text === copiedBase || (blightMapIdentity && entry.text === identity.displayName))) ||
          (mapIdentity && entry.baseType === 'Map' && entry.discriminator === 'map')) &&
        (!identity.name || String(entry.name || '') === identity.name)
      ))
      assert.ok(candidates.length > 0, `旧壳层目录校验未命中：copiedBase=${copiedBase}, expectedType=${expectedType}`)
    }
    return { model, query: vmEngine.buildOfficialTradeQuery(model) }
  }

  const relicText = `物品種類: 聖物\n稀有度: 魔法\n增強的照明之香爐聖物\n--------\n物品等級: 83\n--------\n{ 前綴 "增強的"(階層：3) }\n聖域開始時，獲得 21(21-25) 啟發\n{ 後綴 "照明之"(階層：2) }\n額外揭露聖域地圖上 1 個房間\n--------\n每次聖域開始時，將此物品放於聖物祭壇\n--------\n不可調整的`
  const relicLegacy = assertPassesLegacyShellGuard(relicText)
  assert.equal(relicLegacy.query.query.type, 'Censer Relic')
  assert.equal(relicLegacy.query.query.filters.type_filters.filters.category.option, 'sanctum.relic')
  assert.deepEqual(relicLegacy.model.stats.map((s) => s.id), ['sanctum.stat_3102760194', 'sanctum.stat_386901949'])
  assert.equal(vmService.parse(relicText, { initialSelection: 'all' }).identity.type, 'Censer Relic')

  const twChartText = `物品種類: 海圖\n稀有度: 稀有\n海怪 之圖\n沙質海床海圖\n--------\n深海平原\n海圖形狀： 終點\n區域等級: 83\n亡者硫酸: +35% (augmented)\n--------\n物品等級: 84\n--------\n將此物品帶給君王號上的薇洛里，以測繪這片區域。`
  const twThermalChartText = `物品種類: 海圖\n稀有度: 稀有\n海怪 之圖\n海底熱泉海圖\n--------\n奇夏拉安眠地\n海圖形狀： 十字口\n區域等級: 83\n亡者硫酸: +40% (augmented)\n--------\n物品等級: 84\n--------\n將此物品帶給君王號上的薇洛里，以測繪這片區域。`
  const cnChartText = `物品类别: 海图\n稀 有 度: 稀有\n航海 测试\n金沙海床海图\n--------\n深渊平原\n海图形状：端点\n区域等级: 83\n亡者硫磺: +35% (augmented)\n--------\n物品等级: 84\n--------\n将此物品带给瓦莱丽，登上君临号，为该区域绘制海图。`

  for (const [sampleText, expectedRegion] of [
    [twChartText, 'AbyssalPlain'],
    [twThermalChartText, 'KisharasRest'],
    [cnChartText, 'AbyssalPlain']
  ]) {
    const legacyRes = assertPassesLegacyShellGuard(sampleText)
    assert.deepEqual(legacyRes.query.query.type, { discriminator: 'chart', option: expectedRegion })
    assert.equal(legacyRes.query.query.filters.type_filters.filters.category.option, 'chart')
    const svcModel = vmService.parse(sampleText, { initialSelection: 'all' })
    assert.equal(svcModel.identity.type, expectedRegion)
  }

  // 反例：非法海图底材与未知区域在 VM 规则下依然严格阻断
  assert.throws(
    () => vmService.parse(twChartText.replace('沙質海床海圖', '不存在的假海圖'), { initialSelection: 'all' }),
    (error) => error?.code === 'LOCALIZATION_UNRESOLVED'
  )
  assert.throws(
    () => vmService.parse(twChartText.replace('深海平原', '虛構的未知海區'), { initialSelection: 'all' }),
    (error) => error?.code === 'INVALID_REQUEST'
  )
})
