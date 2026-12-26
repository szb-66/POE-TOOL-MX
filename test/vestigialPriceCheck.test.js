import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { sanitizePriceCheckModel } from '../electron/modules/priceCheck/query/sanitizer.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { PriceCheckSelectionHabitStore } from '../electron/modules/priceCheck/selectionHabits.js'
import { evaluateStandardObservationCandidate } from '../electron/modules/cnPriceDb/observationReporter.js'
import { stripItemNameBasePrefixes, stripItemNameBasePrefixesWithMeta } from '../shared/itemNamePrefixes.js'

const hash = (value) => createHash('sha256').update(String(value)).digest('hex')
const dat = (table, id, field, en, cn, tw = cn) => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en)
})
const statEntry = (id, en, cn, placeholders = ['{0}'], tw = cn) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: {
    ids: [id],
    variants: [{ condition: '#', handlers: '', placeholders }]
  }
})

const TICKET_EE29F69A_RAW_CN = [
  '物品类别: 胸甲',
  '稀 有 度: 传奇',
  '蹒跚巨兽',
  '退化星芒战铠',
  '--------',
  '品质: +20% (augmented)',
  '护甲: 1948 (augmented)',
  '--------',
  '需求:',
  '等级: 72',
  '力量: 786 (augmented) (unmet)',
  '智慧: 155 (unmet)',
  '--------',
  '插槽: R-G-R-R-W-R ',
  '--------',
  '物品等级: 85',
  '--------',
  '{ 退化基底词缀— 丟置 }',
  '物品稀有度 +50%',
  '--------',
  '{ 传奇属性 }',
  '+606(500-700) 力量需求',
  '{ 传奇属性— 防禦,護甲 }',
  '该装备的护甲提高 120(80-120)%',
  '{ 传奇属性 }',
  '你身上的神龛增益效果提高 72(50-75)%',
  '{ 传奇属性 }',
  '你具有次级狂击神龛效果 — 数值不可调整',
  '{ 传奇属性 }',
  '你具有次级威猛神龛效果 — 数值不可调整',
  '--------',
  '巨人不在乎蚂蚁。'
].join('\n')

const baseReportedEntries = JSON.parse(
  readFileSync('test/fixtures/price-check-reported-items-entries.json', 'utf8')
)

const INTL_LOCALIZATION_ENTRIES = [
  ...baseReportedEntries,
  dat('itemclasses', 'BodyArmour', 'Name', 'Body Armours', '胸甲', '胸甲'),
  dat('words', 'UniqueNameBlunderbore', 'Text', 'Blunderbore', '蹒跚巨兽', '蹣跚巨獸'),
  dat('baseitemtypes', 'Metadata/Items/Armours/BodyArmours/BodyStr15', 'Name', 'Astral Plate', '星芒战铠', '星芒戰鎧'),
  dat('baseitemtypes', 'Metadata/Items/Armours/BodyArmours/BodyStr12', 'Name', 'Crusader Plate', '圣战锁甲', '聖戰鎖甲'),
  dat('flavourtext', 'UniqueBlunderbore', 'Text', 'The giant cares not for the ants.', '巨人不在乎蚂蚁。', '巨人不在乎螞蟻。'),
  statEntry('base_item_found_rarity_+%', '{0:+d}% to Item Rarity', '物品稀有度 {0:+d}%', ['%', '{0:+d}']),
  statEntry('local_strength_requirement_+', '{0:+d} Strength Requirement', '{0:+d} 力量需求', ['{0:+d}']),
  statEntry('local_physical_damage_reduction_rating_+%', '{0}% increased Armour', '该装备的护甲提高 {0}%', ['%', '{0}']),
  statEntry('shrine_buff_effect_+%', '{0}% increased Effect of Shrine Buffs on you', '你身上的神龛增益效果提高 {0}%', ['%', '{0}']),
  statEntry('lesser_brutal_shrine', 'You have Lesser Brutal Shrine Buff', '你具有次级狂击神龛效果', []),
  statEntry('lesser_massive_shrine', 'You have Lesser Massive Shrine Buff', '你具有次级威猛神龛效果', [])
]

const [{ catalog: intlCatalog }, { catalog: cnCatalog }] = await Promise.all([
  loadTradeCatalog('electron/modules/priceCheck/catalog.international.json'),
  loadTradeCatalog('electron/modules/priceCheck/catalog.json')
])

test('shared/itemNamePrefixes: 剥离 DivergentItem 中繁英及空格变体并返回匹配标记', () => {
  for (const [input, expected] of [
    ['Vestigial Astral Plate', 'Astral Plate'],
    ['Superior Vestigial Astral Plate', 'Astral Plate'],
    ['退化星芒战铠', '星芒战铠'],
    ['退化 星芒战铠', '星芒战铠'],
    ['精良的 退化星芒战铠', '星芒战铠'],
    ['殘存 星芒戰鎧', '星芒戰鎧'],
    ['殘存星芒戰鎧', '星芒戰鎧'],
    ['残存 星芒战铠', '星芒战铠'],
    ['残存星芒战铠', '星芒战铠']
  ]) {
    const meta = stripItemNameBasePrefixesWithMeta(input)
    assert.equal(meta.baseName, expected, `input=${input}`)
    assert.ok(meta.matchedIds.includes('DivergentItem'), `matchedIds should include DivergentItem for ${input}`)
    assert.equal(stripItemNameBasePrefixes(input), expected)
  }
})

test('工单 FB-20261226-EE29F69A: 国际服汉化还原 Blunderbore / 退化星芒战铠完整 check -> rerun 链路精准发出 Astral Plate + vestigial=true', async () => {
  const requests = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => INTL_LOCALIZATION_ENTRIES,
    localizationRevision: () => 'rev-ee29f69a',
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (_league, body) => {
        requests.push(body)
        return { id: 'probe', total: 57, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    overlay: { create() {}, update() {} }
  })
  service.updateRuntime({ enabled: true })

  await service.check({ text: TICKET_EE29F69A_RAW_CN, league: 'Covens' })
  assert.equal(requests.length, 1)
  const initialQuery = requests[0].query
  assert.equal(initialQuery.name, 'Blunderbore')
  assert.equal(initialQuery.type, 'Astral Plate')
  assert.equal(initialQuery.filters.type_filters.filters.category.option, 'armour.chest')
  assert.equal(initialQuery.filters.socket_filters.filters.links.min, 6)
  assert.equal(initialQuery.filters.misc_filters.filters.vestigial.option, 'true')
  assert.equal(service.latest.model.identityPrecision, undefined)
  assert.equal(service.latest.model.facts.vestigial, true)
  assert.equal(service.latest.model.stateFilters.vestigial, 'true')

  // 复现工单现场操作：用户手动勾选退化基底「物品稀有度 +50%」并点击重新查询（触发 rerun -> check 二次 sanitize）
  const edited = structuredClone(service.latest.model)
  const rarityImplicit = edited.stats.find((stat) => stat.id === 'implicit.stat_3917489142')
  assert.ok(rarityImplicit, '应解析出退化基底词缀 implicit.stat_3917489142')
  rarityImplicit.enabled = true

  await service.rerun({ model: edited })
  assert.equal(requests.length, 2)
  const rerunQuery = requests[1].query
  assert.equal(rerunQuery.name, 'Blunderbore')
  assert.equal(rerunQuery.type, 'Astral Plate')
  assert.equal(rerunQuery.filters.socket_filters.filters.links.min, 6)
  assert.equal(rerunQuery.filters.misc_filters.filters.vestigial.option, 'true')
  assert.deepEqual(rerunQuery.stats[0].filters, [
    { id: 'implicit.stat_3917489142', value: { min: 50, max: undefined, option: undefined }, disabled: false }
  ])
  service.updateRuntime({ enabled: false })
})

test('国服退化传奇与瓦尔覆写腐化基底后的退化传奇均精准剥离底材并启用 vestigial=true', () => {
  // 1. 国服原始剪贴板 蹒跚巨兽 / 退化星芒战铠
  const cnItem = parseItemInfo(TICKET_EE29F69A_RAW_CN)
  assert.equal(cnItem.name, '蹒跚巨兽')
  assert.equal(cnItem.baseName, '星芒战铠')
  assert.equal(cnItem.isVestigial, true)
  const cnModel = createPriceCheckModel(cnItem, cnCatalog)
  assert.equal(cnModel.identity.name, '蹒跚巨兽')
  assert.equal(cnModel.identity.type, '星芒战铠')
  assert.equal(cnModel.facts.vestigial, true)
  assert.equal(cnModel.stateFilters.vestigial, 'true')
  assert.equal(cnModel.identityPrecision, undefined)
  const cnQuery = buildOfficialTradeQuery(cnModel).query
  assert.equal(cnQuery.name, '蹒跚巨兽')
  assert.equal(cnQuery.type, '星芒战铠')
  assert.equal(cnQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 国服退化传奇不得污染常规价格库观测
  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: '测试赛季',
    model: cnModel,
    effectiveQuery: buildOfficialTradeQuery(cnModel)
  }), null)

  // 2. 瓦尔覆写腐化基底后的退化传奇（无退化基底词缀头，仅底材带 Vestigial/退化 前缀）
  const corruptedVestigialEn = parseItemInfo([
    'Item Class: Body Armours',
    'Rarity: Unique',
    'Blunderbore',
    'Vestigial Astral Plate',
    '--------',
    'Item Level: 85',
    '--------',
    '{ Corrupted Implicit Modifier }',
    '+2 to Level of Socketed AoE Gems',
    '--------',
    'Corrupted'
  ].join('\n'))
  assert.equal(corruptedVestigialEn.baseName, 'Astral Plate')
  assert.equal(corruptedVestigialEn.isVestigial, true)
  assert.equal(corruptedVestigialEn.isCorrupted, true)
  const corruptedModel = createPriceCheckModel(corruptedVestigialEn, intlCatalog)
  const corruptedQuery = buildOfficialTradeQuery(corruptedModel).query
  assert.equal(corruptedQuery.type, 'Astral Plate')
  assert.equal(corruptedQuery.filters.misc_filters.filters.vestigial.option, 'true')
  assert.equal(corruptedQuery.filters.misc_filters.filters.corrupted.option, 'true')
})

test('双服普通/魔法/稀有退化物品均剥离前缀提取纯净底材并设置 vestigial=true', () => {
  // 国际服稀有退化胸甲
  const intlRare = parseItemInfo([
    'Item Class: Body Armours',
    'Rarity: Rare',
    'Oblivion Pelt',
    'Vestigial Crusader Plate',
    '--------',
    'Item Level: 85',
    '--------',
    '{ Vestigial Implicit Modifier }',
    'Take no Extra Damage from Critical Strikes',
    '--------',
    'Corrupted'
  ].join('\n'))
  assert.equal(intlRare.baseName, 'Crusader Plate')
  assert.equal(intlRare.isVestigial, true)
  const intlRareModel = createPriceCheckModel(intlRare, intlCatalog)
  intlRareModel.identity.nameEnabled = true
  const intlRareQuery = buildOfficialTradeQuery(intlRareModel).query
  assert.equal(intlRareQuery.type, 'Crusader Plate')
  assert.equal(intlRareQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 国服稀有退化胸甲
  const cnRare = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '遗忘之皮',
    '退化圣战锁甲',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 退化基底词缀 }',
    '物品稀有度 +50%',
    '--------',
    '已腐化'
  ].join('\n'))
  assert.equal(cnRare.baseName, '圣战锁甲')
  assert.equal(cnRare.isVestigial, true)
  const cnRareModel = createPriceCheckModel(cnRare, cnCatalog)
  cnRareModel.identity.nameEnabled = true
  const cnRareQuery = buildOfficialTradeQuery(cnRareModel).query
  assert.equal(cnRareQuery.type, '圣战锁甲')
  assert.equal(cnRareQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 国际服普通退化胸甲
  const intlNormal = parseItemInfo([
    'Item Class: Body Armours',
    'Rarity: Normal',
    'Vestigial Crusader Plate',
    '--------',
    'Item Level: 85'
  ].join('\n'))
  assert.equal(intlNormal.baseName, 'Crusader Plate')
  assert.equal(intlNormal.isVestigial, true)
  const intlNormalQuery = buildOfficialTradeQuery(createPriceCheckModel(intlNormal, intlCatalog)).query
  assert.equal(intlNormalQuery.type, 'Crusader Plate')
  assert.equal(intlNormalQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 国际服魔法退化胸甲
  const intlMagic = parseItemInfo([
    'Item Class: Body Armours',
    'Rarity: Magic',
    'Vestigial Crusader Plate of the Whale',
    '--------',
    'Item Level: 85'
  ].join('\n'))
  assert.equal(intlMagic.name, 'Crusader Plate of the Whale')
  assert.equal(intlMagic.baseName, '')
  assert.equal(intlMagic.isVestigial, true)
  const intlMagicModel = createPriceCheckModel(intlMagic, intlCatalog)
  intlMagicModel.identity.nameEnabled = true
  const intlMagicQuery = buildOfficialTradeQuery(intlMagicModel).query
  assert.equal(intlMagicQuery.type, 'Crusader Plate')
  assert.equal(intlMagicQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 国服魔法退化胸甲
  const cnMagic = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 魔法',
    '退化坚固的圣战锁甲',
    '--------',
    '物品等级: 85'
  ].join('\n'))
  assert.equal(cnMagic.baseName, '')
  assert.equal(cnMagic.isVestigial, true)
  const cnMagicModel = createPriceCheckModel(cnMagic, cnCatalog)
  cnMagicModel.identity.nameEnabled = true
  const cnMagicQuery = buildOfficialTradeQuery(cnMagicModel).query
  assert.equal(cnMagicQuery.type, '圣战锁甲')
  assert.equal(cnMagicQuery.filters.misc_filters.filters.vestigial.option, 'true')
})

test('双服未鉴定退化传奇正确列出全部底材传奇候选并保留 vestigial=true', () => {
  const intlUnid = parseItemInfo([
    'Item Class: Body Armours',
    'Rarity: Unique',
    'Vestigial Astral Plate',
    '--------',
    'Item Level: 85',
    '--------',
    'Unidentified'
  ].join('\n'))
  assert.equal(intlUnid.baseName, 'Astral Plate')
  assert.equal(intlUnid.isVestigial, true)
  const intlUnidModel = createPriceCheckModel(intlUnid, intlCatalog)
  assert.equal(intlUnidModel.identityResolution?.required, true)
  assert.equal(intlUnidModel.identityResolution?.baseType, 'Astral Plate')
  const intlCandidates = intlUnidModel.identityResolution.candidates.map((c) => c.name)
  assert.ok(intlCandidates.includes('Blunderbore'))
  assert.ok(intlCandidates.includes("Death's Oath"))
  assert.equal(intlUnidModel.facts.vestigial, true)
  assert.equal(intlUnidModel.stateFilters.vestigial, 'true')

  const cnUnid = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 传奇',
    '退化星芒战铠',
    '--------',
    '物品等级: 85',
    '--------',
    '未鉴定'
  ].join('\n'))
  assert.equal(cnUnid.baseName, '星芒战铠')
  assert.equal(cnUnid.isVestigial, true)
  const cnUnidModel = createPriceCheckModel(cnUnid, cnCatalog)
  assert.equal(cnUnidModel.identityResolution?.required, true)
  assert.equal(cnUnidModel.identityResolution?.baseType, '星芒战铠')
  const cnCandidates = cnUnidModel.identityResolution.candidates.map((c) => c.name)
  assert.ok(cnCandidates.includes('蹒跚巨兽'))
  assert.ok(cnCandidates.includes('冥使之体'))
  assert.equal(cnUnidModel.facts.vestigial, true)
  assert.equal(cnUnidModel.stateFilters.vestigial, 'true')
})

test('selectionHabits: 新旧客户端状态集合（含 vestigial 与缺省 vestigial）记录与回放零报错', () => {
  const store = new PriceCheckSelectionHabitStore()
  const model = createPriceCheckModel(parseItemInfo(TICKET_EE29F69A_RAW_CN), cnCatalog, { initialSelection: 'auto' }, null, store.getProfile())

  // 1. 新客户端（含 vestigial 12 项）：用户修改 vestigial 状态后可正常记录
  const edited = structuredClone(model)
  edited.stateFilters.vestigial = 'any'
  const recorded = store.recordSearch({ sessionId: 's1', model: edited, options: { initialSelection: 'auto' } })
  assert.equal(recorded.recorded, true)

  // 2. 模拟老客户端旧模型（仅 11 项，无 vestigial 键）：记录同样零报错
  const legacyModel = structuredClone(model)
  delete legacyModel.facts.vestigial
  delete legacyModel.stateFilters.vestigial
  delete legacyModel.stateFiltersAutoSelection?.vestigial
  legacyModel.stateFilters.corrupted = 'false'
  const legacyRecorded = store.recordSearch({ sessionId: 's2', model: legacyModel, options: { initialSelection: 'auto' } })
  assert.equal(legacyRecorded.recorded, true)

  // 3. 模拟旧模型包含历史 Vestigial Astral Plate type 经 sanitize 清洗后零报错
  const legacyIntl = structuredClone(createPriceCheckModel(parseItemInfo([
    'Item Class: Body Armours', 'Rarity: Unique', 'Blunderbore', 'Vestigial Astral Plate', '--------', 'Item Level: 85'
  ].join('\n')), intlCatalog))
  legacyIntl.identity.type = 'Vestigial Astral Plate'
  const sanitized = sanitizePriceCheckModel(legacyIntl, intlCatalog)
  assert.equal(sanitized.identity.type, 'Astral Plate')
  assert.equal(sanitized.facts.vestigial, true)
  assert.equal(sanitized.stateFilters.vestigial, 'true')
  assert.equal(sanitized.identityPrecision, undefined)
})

test('P1-1: 国际服内置汉化带词缀魔法退化装备（含堆叠品质与繁中变体、无退化基底头）保留 isVestigial 并精确发出 vestigial=true', async () => {
  const cases = [
    ['简体魔法退化', '物品类别: 胸甲\n稀 有 度: 魔法\n退化坚毅的圣战锁甲\n--------\n物品等级: 85'],
    ['简体堆叠品质+魔法退化', '物品类别: 胸甲\n稀 有 度: 魔法\n精良的 退化坚毅的圣战锁甲\n--------\n物品等级: 85'],
    ['繁中魔法退化', '物品種類: 胸甲\n稀 有 度: 魔法\n殘存 堅毅的聖戰鎖甲\n--------\n物品等級: 85']
  ]
  for (const [label, clipboardText] of cases) {
    const requests = []
    const service = new PriceCheckService({
      catalog: intlCatalog,
      localizationProvider: () => INTL_LOCALIZATION_ENTRIES,
      localizationRevision: () => 'rev-p1-magic-vestigial',
      auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
      client: {
        server: { id: 'international', label: '国际服' },
        clearCache() {},
        search: async (_league, body) => {
          requests.push(body)
          return { id: 'probe', total: 1, result: [] }
        },
        fetch: async () => ({ result: [] })
      },
      overlay: { create() {}, update() {} }
    })
    service.updateRuntime({ enabled: true })

    await service.check({ text: clipboardText, league: 'Covens' })
    assert.equal(requests.length, 1, label)
    assert.equal(service.latest.model.identity.type, 'Crusader Plate', label)
    assert.equal(service.latest.model.facts.vestigial, true, label)
    assert.equal(service.latest.model.stateFilters.vestigial, 'true', label)
    assert.equal(requests[0].query.filters?.misc_filters?.filters?.vestigial?.option, 'true', label)

    const withBase = structuredClone(service.latest.model)
    withBase.identity.nameEnabled = true
    await service.rerun({ model: withBase })
    assert.equal(requests.length, 2, label)
    assert.equal(requests[1].query.type, 'Crusader Plate', label)
    assert.equal(requests[1].query.filters?.misc_filters?.filters?.vestigial?.option, 'true', label)
    service.updateRuntime({ enabled: false })
  }
})

test('P2-3: 国际服未鉴定退化传奇经 resolveIdentity 选名后保留纯净底材与 vestigial=true', async () => {
  const requests = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => INTL_LOCALIZATION_ENTRIES,
    localizationRevision: () => 'rev-p2-resolve-id',
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (_league, body) => {
        requests.push(body)
        return { id: 'probe', total: 1, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    overlay: { create() {}, update() {} }
  })
  service.updateRuntime({ enabled: true })

  await service.check({
    text: '物品类别: 胸甲\n稀 有 度: 传奇\n退化星芒战铠\n--------\n物品等级: 85\n--------\n未鉴定',
    league: 'Covens'
  })
  assert.equal(requests.length, 0)
  assert.equal(service.latest.model.identityResolution?.required, true)
  const blunderboreCandidate = service.latest.model.identityResolution.candidates.find((c) => c.name === 'Blunderbore')
  assert.ok(blunderboreCandidate)

  await service.resolveIdentity(blunderboreCandidate.key)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].query.name, 'Blunderbore')
  assert.equal(requests[0].query.type, 'Astral Plate')
  assert.equal(requests[0].query.filters?.misc_filters?.filters?.vestigial?.option, 'true')
  assert.equal(requests[0].query.filters?.misc_filters?.filters?.identified?.option, 'false')
  service.updateRuntime({ enabled: false })
})
