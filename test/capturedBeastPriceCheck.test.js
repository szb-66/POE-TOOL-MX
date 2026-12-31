import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { sanitizePriceCheckModel } from '../electron/modules/priceCheck/query/sanitizer.js'
import { applyCatalogPatch } from '../electron/modules/priceCheck/catalogCore.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { AffixPatchDetectionService } from '../electron/modules/affixPatch/service.js'
import catalogPatches from '../electron/modules/analysisRules/catalogPatches.json' with { type: 'json' }

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))

const BLACK_MORRIGAN_CN_TICKET = `物品类别: 可堆叠通货
稀 有 度: 传奇
黑羽之莫丽根
--------
属类: 歌利亚
组别: 超自然
科目: 荒野
--------
物品等级: 83
--------
{ 怪物属性— 速度 }
无法被完全减速
{ 怪物属性— 生命 }
虎之狩猎
{ 怪物属性— 生命, 攻击, 速度, 暴击 }
大地之灵
{ 怪物属性— 生命 }
急行风暴
--------
右键点击后加入你的猎魔笔记。`

test('工单 FB-20261218-E2D9FF64 真实样本：国服传奇已捕获野兽「黑羽之莫丽根」仅按 type + monster.beast 查询，不误发 query.name', () => {
  const parsed = parseItemInfo(BLACK_MORRIGAN_CN_TICKET)
  assert.equal(parsed.category, '已捕获野兽')
  assert.equal(parsed.rarity, '传奇')
  assert.equal(parsed.name, '黑羽之莫丽根')
  assert.equal(parsed.baseName, '')
  assert.equal(parsed.level, 83)
  assert.equal(parsed.affixFormatUnsupported, false)

  const model = createPriceCheckModel(parsed, cnCatalog)
  assert.equal(model.item.category, '已捕获野兽')
  assert.equal(model.identity.name, '')
  assert.equal(model.identity.type, '黑羽之莫丽根')
  assert.equal(model.identity.category, 'monster.beast')
  assert.equal(model.identity.categoryLabel, '已捕获野兽')
  assert.equal(model.identity.nameEnabled, true)
  assert.equal(model.rarityFilter, 'any')

  const request = buildOfficialTradeQuery(model, { status: 'available', listed: '1day' })
  assert.equal(request.query.name, undefined)
  assert.equal(request.query.type, '黑羽之莫丽根')
  assert.equal(request.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.equal(request.query.filters.type_filters.filters.rarity, undefined)

  // 用户在浮层调整筛选项后经 sanitizePriceCheckModel 重新查价，依然保持仅 type + monster.beast
  const edited = structuredClone(model)
  edited.properties[0].enabled = true
  const sanitized = sanitizePriceCheckModel(edited, cnCatalog, model.facts, model.item.category, model)
  const rerunRequest = buildOfficialTradeQuery(sanitized, { status: 'available', listed: 'any' })
  assert.equal(rerunRequest.query.name, undefined)
  assert.equal(rerunRequest.query.type, '黑羽之莫丽根')
  assert.equal(rerunRequest.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.deepEqual(rerunRequest.query.filters.misc_filters.filters.ilvl, { min: 83 })
})

test('国际服英文与汉化还原后的传奇/稀有已捕获野兽均按 monster.beast 查询，不误发 category: currency 或 query.name', () => {
  const enUnique = parseItemInfo(`Item Class: Stackable Currency
Rarity: Unique
Black Mórrigan
--------
Genus: Goliath
Group: Unnatural
Family: The Wilds
--------
Item Level: 83
--------
{ Monster Modifier — Speed }
Cannot be fully Slowed
--------
Right-click to add this to your bestiary.`)
  assert.equal(enUnique.category, '已捕获野兽')
  const enUniqueModel = createPriceCheckModel(enUnique, intlCatalog)
  const enUniqueQuery = buildOfficialTradeQuery(enUniqueModel)
  assert.equal(enUniqueQuery.query.name, undefined)
  assert.equal(enUniqueQuery.query.type, 'Black Mórrigan')
  assert.equal(enUniqueQuery.query.filters.type_filters.filters.category.option, 'monster.beast')

  // 国际服汉化还原会剥离 Stackable Currency 正文行，仅保留头部与 Item Level
  const strippedIntlUnique = parseItemInfo(`Item Class: Stackable Currency
Rarity: Unique
Farrul, First of the Plains
--------
Item Level: 83`)
  assert.equal(strippedIntlUnique.category, '通货')
  const strippedModel = createPriceCheckModel(strippedIntlUnique, intlCatalog)
  assert.equal(strippedModel.item.category, '已捕获野兽')
  assert.equal(strippedModel.identity.name, '')
  assert.equal(strippedModel.identity.category, 'monster.beast')
  const strippedQuery = buildOfficialTradeQuery(strippedModel)
  assert.equal(strippedQuery.query.name, undefined)
  assert.equal(strippedQuery.query.type, 'Farrul, First of the Plains')
  assert.equal(strippedQuery.query.filters.type_filters.filters.category.option, 'monster.beast')

  // 国际服与国服稀有野兽同样归类为 monster.beast，不误判词缀格式不支持
  const enRare = parseItemInfo(`Item Class: Stackable Currency
Rarity: Rare
Dreadmaw
Craicic Chimeral
--------
Genus: Amphibians
Group: The Deep
Family: The Deep
--------
Item Level: 83
--------
Right-click to add this to your bestiary.`)
  assert.equal(enRare.category, '已捕获野兽')
  assert.equal(enRare.affixFormatUnsupported, false)
  const enRareQuery = buildOfficialTradeQuery(createPriceCheckModel(enRare, intlCatalog))
  assert.equal(enRareQuery.query.name, undefined)
  assert.equal(enRareQuery.query.type, 'Craicic Chimeral')
  assert.equal(enRareQuery.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.equal(enRareQuery.query.filters.type_filters.filters.rarity.option, 'nonunique')

  const cnRare = parseItemInfo(`物品类别: 可堆叠通货
稀 有 度: 稀有
暗夜之爪
深海奇美拉
--------
属类: 两栖兽
组别: 深海
科目: 幽深
--------
物品等级: 83
--------
右键点击后加入你的猎魔笔记。`)
  assert.equal(cnRare.category, '已捕获野兽')
  assert.equal(cnRare.affixFormatUnsupported, false)
  const cnRareQuery = buildOfficialTradeQuery(createPriceCheckModel(cnRare, cnCatalog))
  assert.equal(cnRareQuery.query.name, undefined)
  assert.equal(cnRareQuery.query.type, '深海奇美拉')
  assert.equal(cnRareQuery.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.equal(cnRareQuery.query.filters.type_filters.filters.rarity.option, 'nonunique')
})

test('带 catalogPatches 尾随空格补丁的传奇野兽同样能正确命中 queryType 且不发送 query.name', () => {
  const patchedCnCatalog = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const cnPatchedModel = createPriceCheckModel({
    category: '可堆叠通货',
    rarity: '传奇',
    name: '觉醒者托尔曼',
    baseName: '',
    level: 83,
    modifiers: []
  }, patchedCnCatalog)
  assert.equal(cnPatchedModel.identity.name, '')
  assert.equal(cnPatchedModel.identity.queryType, '觉醒者托尔曼 ')
  const cnQuery = buildOfficialTradeQuery(cnPatchedModel)
  assert.equal(cnQuery.query.name, undefined)
  assert.equal(cnQuery.query.type, '觉醒者托尔曼 ')

  const patchedIntlCatalog = applyCatalogPatch(intlCatalog, catalogPatches.international)
  const intlPatchedModel = createPriceCheckModel({
    category: '通货',
    rarity: '传奇',
    name: 'Blood Stasis',
    baseName: '',
    level: 83,
    modifiers: []
  }, patchedIntlCatalog)
  assert.equal(intlPatchedModel.identity.name, '')
  assert.equal(intlPatchedModel.identity.queryType, 'Blood Stasis ')
  const intlQuery = buildOfficialTradeQuery(intlPatchedModel)
  assert.equal(intlQuery.query.name, undefined)
  assert.equal(intlQuery.query.type, 'Blood Stasis ')
})

test('反误伤：同名传奇护卫、双行传奇通货、未鉴定传奇与普通可堆叠通货不受野兽分支影响', () => {
  // 与国服野兽“蛇怪”同名的传奇机械守卫（双行：蛇怪 / 余烬魔域护卫）必须保留 query.name
  const sentinelModel = createPriceCheckModel({
    category: '魔域护卫',
    rarity: '传奇',
    name: '蛇怪',
    baseName: '余烬魔域护卫',
    level: 83,
    modifiers: []
  }, cnCatalog)
  const sentinelQuery = buildOfficialTradeQuery(sentinelModel)
  assert.equal(sentinelQuery.query.name, '蛇怪')
  assert.equal(sentinelQuery.query.type, '余烬魔域护卫')

  // 双行传奇通货（同化奇珍 / 始源碎片）必须保留 query.name
  const uniqueCurrency = parseItemInfo(`物品类别: 可堆叠通货
稀 有 度: 传奇
同化奇珍
始源碎片
--------
堆叠数量: 1 / 10`)
  assert.equal(uniqueCurrency.category, '可堆叠通货')
  const uniqueCurrencyQuery = buildOfficialTradeQuery(createPriceCheckModel(uniqueCurrency, cnCatalog))
  assert.equal(uniqueCurrencyQuery.query.name, '同化奇珍')
  assert.equal(uniqueCurrencyQuery.query.type, '始源碎片')

  // 普通可堆叠通货（混沌石 / Chaos Orb）保持通货语义
  const cnChaos = parseItemInfo(`物品类别: 可堆叠通货
稀 有 度: 通货
混沌石
--------
堆叠数量: 10 / 20`)
  assert.equal(cnChaos.category, '可堆叠通货')
  assert.equal(buildOfficialTradeQuery(createPriceCheckModel(cnChaos, cnCatalog)).query.type, '混沌石')

  const enChaos = parseItemInfo(`Item Class: Stackable Currency
Rarity: Currency
Chaos Orb
--------
Stack Size: 10 / 20`)
  assert.equal(enChaos.category, '通货')
  const enChaosQuery = buildOfficialTradeQuery(createPriceCheckModel(enChaos, intlCatalog))
  assert.equal(enChaosQuery.query.type, 'Chaos Orb')
  assert.equal(enChaosQuery.query.filters.type_filters.filters.category.option, 'currency')

  // 未鉴定传奇仍进入候选选择流程
  const unidUnique = parseItemInfo(`物品类别: 戒指
稀 有 度: 传奇
潜能之戒
--------
物品等级: 82
--------
未鉴定`)
  const unidModel = createPriceCheckModel(unidUnique, cnCatalog)
  assert.equal(unidModel.identityResolution?.required, true)
})

test('国际服汉化稀有已捕获野兽（含 { 怪物属性 (等阶：#) } / { 怪物属性 } 与实机 ItemDescriptionItemisedCapturedMonster）保留野兽身份且不误报 unsupported_header', () => {
  const bestiaryEn = 'Right-click to add this to your bestiary.'
  const dict = createLocalizationDictionary([
    {
      kind: 'dat',
      table: 'monstervarieties',
      id: 'Metadata/Monsters/GemMonster/Iguana',
      field: 'Name',
      en: 'Plumed Chimeral',
      cn: '彩羽龙蜥',
      tw: '彩羽龍蜥',
      sourceHash: createHash('sha256').update('Plumed Chimeral').digest('hex')
    },
    {
      kind: 'dat',
      table: 'clientstrings',
      id: 'ItemDescriptionItemisedCapturedMonster',
      field: 'Text',
      en: bestiaryEn,
      cn: '右键点击后加入你的猎魔笔记。',
      tw: '點擊右鍵將此加入你的獸獵寓言。',
      sourceHash: createHash('sha256').update(bestiaryEn).digest('hex')
    }
  ])
  const intlPatchSvc = new AffixPatchDetectionService({ serverId: 'international' })

  const beastSamples = [
    ...['{ 怪物属性 (等阶：1) }', '{ 怪物属性 }'].map((monsterHeader) => ({
      label: `CN ${monsterHeader}`,
      raw: [
        '物品类别: 可堆叠通货',
        '稀 有 度: 稀有',
        '暗夜之爪',
        '彩羽龙蜥',
        '--------',
        '属类: 两栖兽',
        '组别: 深海',
        '科目: 幽深',
        '--------',
        '物品等级: 83',
        '--------',
        monsterHeader,
        '额外生命',
        '--------',
        '右键点击后加入你的猎魔笔记。'
      ].join('\n')
    })),
    ...['{ 怪物屬性 (階層：1) }', '{ 怪物屬性 }'].map((monsterHeader) => ({
      label: `TW ${monsterHeader}`,
      raw: [
        '物品種類: 可堆疊通貨',
        '稀有度: 稀有',
        '暗夜之爪',
        '彩羽龍蜥',
        '--------',
        '物品等級: 83',
        '--------',
        monsterHeader,
        '額外生命',
        '--------',
        '點擊右鍵將此加入你的獸獵寓言。'
      ].join('\n')
    })),
    ...['{ Monster Modifier (Tier: 1) }', '{ Monster Modifier }'].map((monsterHeader) => ({
      label: `EN ${monsterHeader}`,
      raw: [
        'Item Class: Stackable Currency',
        'Rarity: Rare',
        'Dreadmaw',
        'Plumed Chimeral',
        '--------',
        'Item Level: 83',
        '--------',
        monsterHeader,
        'Extra Life',
        '--------',
        bestiaryEn
      ].join('\n')
    }))
  ]

  for (const { label, raw } of beastSamples) {
    const resolved = dict.resolve(raw, {
      normalizeStatSigns: true,
      catalog: intlCatalog,
      allowUnresolvedModifiers: true
    })
    assert.ok(resolved.text.includes(bestiaryEn), label)

    const parsed = parseItemInfo(resolved.text)
    assert.equal(parsed.category, '已捕获野兽', label)
    assert.equal(parsed.affixFormatUnsupported, false, label)

    const model = createPriceCheckModel(parsed, intlCatalog)
    assert.equal(model.item.category, '已捕获野兽', label)
    assert.equal(model.identity.category, 'monster.beast', label)

    const hint = intlPatchSvc.analyzeRuntimeClipboard({ itemText: raw, item: parsed, model })
    assert.equal(hint, null, label)
  }

  // 直接 parseItemInfo 实机繁中说明行（不经 dict.resolve）同样识别为已捕获野兽
  const directTwBeast = parseItemInfo([
    '物品種類: 可堆疊通貨',
    '稀有度: 稀有',
    '暗夜之爪',
    '彩羽龍蜥',
    '--------',
    '物品等級: 83',
    '--------',
    '點擊右鍵將此加入你的獸獵寓言。'
  ].join('\n'))
  assert.equal(directTwBeast.category, '已捕获野兽')
  assert.equal(directTwBeast.affixFormatUnsupported, false)

  // 即使收到未保留野兽说明行的纯剥离稀有通货文本（旧链路/外部输入），也因通货跳过正文解析而豁免 affixFormatUnsupported
  const strippedRareBeast = parseItemInfo(`Item Class: Stackable Currency
Rarity: Rare
Dreadmaw
Plumed Chimeral
--------
Item Level: 83`)
  assert.equal(strippedRareBeast.category, '通货')
  assert.equal(strippedRareBeast.affixFormatUnsupported, false)
  const strippedRareModel = createPriceCheckModel(strippedRareBeast, intlCatalog)
  assert.equal(strippedRareModel.item.category, '已捕获野兽')
  assert.equal(strippedRareModel.identity.category, 'monster.beast')
})
