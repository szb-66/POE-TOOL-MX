import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { applyCatalogPatch } from '../electron/modules/priceCheck/catalogCore.js'
import { DEFAULT_CATALOG_PATCHES } from '../electron/modules/analysisRules/engineEntry.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { sanitizePriceCheckModel } from '../electron/modules/priceCheck/query/sanitizer.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { evaluateStandardObservationCandidate } from '../electron/modules/cnPriceDb/observationReporter.js'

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

const TICKET_2E072D2A_RAW_CN = [
  '物品类别: 雾隐物品',
  '雾隐皮靴',
  '--------',
  '原初传奇物品: 灵骸之履',
  '--------',
  '物品等级: 85',
  '--------',
  '雾隐物品可以在永战之域中进行转化。'
].join('\n')

const LIVE_EN_ENSHROUDED_BOOTS = [
  'Item Class: Enshrouded Items',
  'Enshrouded Boots',
  '--------',
  'Original Unique: Darkray Vectors',
  '--------',
  'Item Level: 85',
  '--------',
  'Enshrouded items can be transformed within the Domain of Timeless Conflict.'
].join('\n')

const LIVE_TW_ENSHROUDED_BOOTS = [
  '物品種類: 壟罩物品',
  '壟罩的鞋子',
  '--------',
  '原始傳奇: 維多里奧的飛昇',
  '--------',
  '物品等級: 84',
  '--------',
  '壟罩物品可於永恆鬥爭之域中轉化。'
].join('\n')

const [{ catalog: rawCnCatalog }, { catalog: intlCatalog }] = await Promise.all([
  loadTradeCatalog('electron/modules/priceCheck/catalog.json'),
  loadTradeCatalog('electron/modules/priceCheck/catalog.international.json')
])
const patchedCnCatalog = applyCatalogPatch(rawCnCatalog, DEFAULT_CATALOG_PATCHES.cn)

test('工单 FB-20261229-2E072D2A: 国服雾隐皮靴完整解析、建模型、发查价请求、rerun 复查与物等筛选', async () => {
  const parsed = parseItemInfo(TICKET_2E072D2A_RAW_CN)
  assert.ok(parsed)
  assert.equal(parsed.category, '雾隐物品')
  assert.equal(parsed.rarity, '')
  assert.equal(parsed.name, '雾隐皮靴')
  assert.equal(parsed.level, 85)
  assert.equal(parsed.originalUnique, '灵骸之履')
  assert.deepEqual(parsed.explicitMods, [])
  assert.equal(parsed.isVestigial, false)

  const model = createPriceCheckModel(parsed, patchedCnCatalog)
  assert.equal(model.identity.name, '')
  assert.equal(model.identity.type, '雾隐皮靴')
  assert.equal(model.identity.category, 'enshrouded')
  assert.equal(model.facts.vestigial, false)
  assert.equal(model.stateFilters.vestigial, 'any')
  assert.equal(model.rarityFilter, 'any')
  assert.deepEqual(model.unknownStats, [])
  assert.deepEqual(model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: '灵骸之履', suffix: '' }
  ])

  const initialBody = buildOfficialTradeQuery(model)
  assert.equal(initialBody.query.name, undefined)
  assert.equal(initialBody.query.type, '雾隐皮靴')
  assert.equal(initialBody.query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.equal(initialBody.query.filters.type_filters.filters.rarity, undefined)
  assert.equal(initialBody.query.filters.misc_filters?.filters?.vestigial, undefined)

  // sanitizePriceCheckModel 复查（rerun 链路）应保留 originalUnique 字符串并允许勾选物等 85
  const edited = structuredClone(model)
  const ilvlProp = edited.properties.find((prop) => prop.id === 'misc.itemLevel')
  assert.ok(ilvlProp, '应生成 misc.itemLevel 可选属性')
  assert.equal(ilvlProp.value, 85)
  assert.equal(ilvlProp.enabled, false)
  ilvlProp.enabled = true

  const sanitized = sanitizePriceCheckModel(edited, patchedCnCatalog, model.facts, model.item.category, model)
  assert.deepEqual(sanitized.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: '灵骸之履', suffix: '' }
  ])
  const rerunBody = buildOfficialTradeQuery(sanitized)
  assert.equal(rerunBody.query.type, '雾隐皮靴')
  assert.equal(rerunBody.query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.equal(rerunBody.query.filters.misc_filters.filters.ilvl.min, 85)
  assert.equal(rerunBody.query.filters.misc_filters.filters.vestigial, undefined)

  // PriceCheckService 端到端 check -> rerun
  const requests = []
  const service = new PriceCheckService({
    catalog: patchedCnCatalog,
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      search: async (_league, body) => {
        requests.push(body)
        return { id: 'enshrouded-cn', total: 12, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    overlay: { create() {}, update() {} }
  })
  service.updateRuntime({ enabled: true })
  await service.check({ text: TICKET_2E072D2A_RAW_CN, league: '永久' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].query.type, '雾隐皮靴')
  assert.equal(requests[0].query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.deepEqual(service.latest.model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: '灵骸之履', suffix: '' }
  ])

  const rerunDraft = structuredClone(service.latest.model)
  rerunDraft.properties.find((prop) => prop.id === 'misc.itemLevel').enabled = true
  await service.rerun({ model: rerunDraft })
  assert.equal(requests.length, 2)
  assert.equal(requests[1].query.filters.misc_filters.filters.ilvl.min, 85)
  assert.deepEqual(service.latest.model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: '灵骸之履', suffix: '' }
  ])
  service.updateRuntime({ enabled: false })
})

test('国服（含 catalogPatches 补齐的雾隐箭袋）与国际服全部 6 种雾隐槽位均能正确解析与查询', () => {
  const cnSlots = ['雾隐胸甲', '雾隐皮靴', '雾隐手套', '雾隐头盔', '雾隐箭袋', '雾隐盾牌']
  for (const slot of cnSlots) {
    const raw = [
      '物品类别: 雾隐物品',
      slot,
      '--------',
      '原初传奇物品: 灵骸之履',
      '--------',
      '物品等级: 85',
      '--------',
      '雾隐物品可以在永战之域中进行转化。'
    ].join('\n')
    const item = parseItemInfo(raw)
    const model = createPriceCheckModel(item, patchedCnCatalog)
    const query = buildOfficialTradeQuery(model).query
    assert.equal(model.identity.type, slot)
    assert.equal(model.identity.category, 'enshrouded')
    assert.equal(model.unknownStats.length, 0)
    assert.equal(query.type, slot)
    assert.equal(query.name, undefined)
    assert.equal(query.filters.type_filters.filters.category.option, 'enshrouded')
    assert.equal(query.filters.misc_filters?.filters?.vestigial, undefined)
  }

  const enSlots = [
    'Enshrouded Body Armour',
    'Enshrouded Boots',
    'Enshrouded Gloves',
    'Enshrouded Helmet',
    'Enshrouded Quiver',
    'Enshrouded Shield'
  ]
  for (const slot of enSlots) {
    const raw = [
      'Item Class: Enshrouded Items',
      slot,
      '--------',
      'Original Unique: Darkray Vectors',
      '--------',
      'Item Level: 85',
      '--------',
      'Enshrouded items can be transformed within the Domain of Timeless Conflict.'
    ].join('\n')
    const item = parseItemInfo(raw)
    const model = createPriceCheckModel(item, intlCatalog)
    const query = buildOfficialTradeQuery(model).query
    assert.equal(item.category, '雾隐物品')
    assert.equal(item.level, 85)
    assert.equal(item.originalUnique, 'Darkray Vectors')
    assert.equal(model.identity.type, slot)
    assert.equal(model.identity.category, 'enshrouded')
    assert.equal(model.unknownStats.length, 0)
    assert.equal(query.type, slot)
    assert.equal(query.name, undefined)
    assert.equal(query.filters.type_filters.filters.category.option, 'enshrouded')
    assert.equal(query.filters.misc_filters?.filters?.vestigial, undefined)
  }

  // 目录中不存在的雾隐底材应给出清晰错误提示，不误查
  const unknown = parseItemInfo('物品类别: 雾隐物品\n雾隐法杖\n--------\n物品等级: 85')
  assert.throws(
    () => createPriceCheckModel(unknown, patchedCnCatalog),
    /官方交易目录中没有雾隐底材“雾隐法杖”/
  )
})

test('国际服纯英文、简中与繁中汉化雾隐物品均完整走通且不报 LOCALIZATION_UNRESOLVED', async () => {
  const entries = [
    dat('words', 'UniqueNameBonesOfUllr', 'Text', 'Bones of Ullr', '灵骸之履', '烏爾之骨'),
    dat('words', 'UniqueNameOndarsFlight', 'Text', "Ondar's Flight", '维多里奥的飞升', '維多里奧的飛昇')
  ]
  const dictionary = createLocalizationDictionary(entries)

  // 1. 严格模式（allowUnresolvedModifiers=false）下，即便词典缺少 baseitemtypes / 某传奇名 / 底部说明行，也不得抛 LOCALIZATION_UNRESOLVED
  const missingUniqueRaw = [
    '物品类别: 雾隐物品',
    '雾隐箭袋',
    '--------',
    '原初传奇物品: 未知赛季新传奇',
    '--------',
    '物品等级: 86',
    '--------',
    '雾隐物品可以在永战之域中进行转化。'
  ].join('\n')
  const strictResolved = dictionary.resolve(missingUniqueRaw, { catalog: intlCatalog })
  assert.match(strictResolved.text, /^Item Class: Enshrouded Items$/m)
  assert.match(strictResolved.text, /^Enshrouded Quiver$/m)
  assert.match(strictResolved.text, /^Original Unique: 未知赛季新传奇$/m)
  assert.match(strictResolved.text, /^Item Level: 86$/m)

  // 2. PriceCheckService 国际服端到端：纯英文、简中工单、繁中实采样本
  const requests = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => entries,
    localizationRevision: () => 'rev-enshrouded',
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer() {} },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (_league, body) => {
        requests.push(body)
        return { id: 'enshrouded-intl', total: 40, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    overlay: { create() {}, update() {} }
  })
  service.updateRuntime({ enabled: true })

  // 2a. 纯英文
  await service.check({ text: LIVE_EN_ENSHROUDED_BOOTS, league: 'Standard' })
  assert.equal(requests.at(-1).query.type, 'Enshrouded Boots')
  assert.equal(requests.at(-1).query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.equal(requests.at(-1).query.filters.misc_filters?.filters?.vestigial, undefined)
  assert.deepEqual(service.latest.model.unknownStats, [])
  assert.deepEqual(service.latest.model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: 'Darkray Vectors', suffix: '' }
  ])
  assert.equal(service.latest.model.presentation?.texts?.['原初传奇物品'], 'Original Unique')

  // 2b. 国际服简中汉化
  await service.check({ text: TICKET_2E072D2A_RAW_CN, league: 'Standard' })
  assert.equal(requests.at(-1).query.type, 'Enshrouded Boots')
  assert.equal(requests.at(-1).query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.deepEqual(service.latest.model.unknownStats, [])
  assert.deepEqual(service.latest.model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: 'Bones of Ullr', suffix: '' }
  ])
  assert.equal(service.latest.model.presentation?.texts?.['原初传奇物品'], '原初传奇物品')

  // 2c. 国际服繁中汉化
  await service.check({ text: LIVE_TW_ENSHROUDED_BOOTS, league: 'Standard' })
  assert.equal(requests.at(-1).query.type, 'Enshrouded Boots')
  assert.equal(requests.at(-1).query.filters.type_filters.filters.category.option, 'enshrouded')
  assert.deepEqual(service.latest.model.unknownStats, [])
  assert.deepEqual(service.latest.model.information, [
    { id: 'originalUnique', label: '原初传奇物品', value: "Ondar's Flight", suffix: '' }
  ])
  assert.equal(service.latest.model.presentation?.texts?.['原初传奇物品'], '原始傳奇')

  service.updateRuntime({ enabled: false })
})

test('负向防回归: 退化传奇仍发 vestigial=true，雾隐物品不置 vestigial 且不污染标准价格库', () => {
  // 1. 退化传奇不受影响
  const vestigialUnique = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 传奇',
    '蹒跚巨兽',
    '退化星芒战铠',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 退化基底词缀 }',
    '物品稀有度 +50%'
  ].join('\n'))
  const vestigialModel = createPriceCheckModel(vestigialUnique, patchedCnCatalog)
  const vestigialQuery = buildOfficialTradeQuery(vestigialModel).query
  assert.equal(vestigialModel.facts.vestigial, true)
  assert.equal(vestigialQuery.filters.misc_filters.filters.vestigial.option, 'true')

  // 2. 雾隐物品即使外部强设 isVestigial=true，也不会生成 vestigial=true 过滤，且观测白名单返回 null
  const enshroudedItem = { ...parseItemInfo(TICKET_2E072D2A_RAW_CN), isVestigial: true }
  const enshroudedModel = createPriceCheckModel(enshroudedItem, patchedCnCatalog)
  const enshroudedBody = buildOfficialTradeQuery(enshroudedModel)
  assert.equal(enshroudedModel.facts.vestigial, false)
  assert.equal(enshroudedModel.stateFilters.vestigial, 'any')
  assert.equal(enshroudedBody.query.filters.misc_filters?.filters?.vestigial, undefined)

  assert.equal(evaluateStandardObservationCandidate({
    serverMode: 'cn',
    league: '永久',
    model: enshroudedModel,
    effectiveQuery: enshroudedBody
  }), null)
})
