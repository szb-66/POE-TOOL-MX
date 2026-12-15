import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { resolveUniqueCatalogName } from '../electron/modules/priceCheck/query/identity.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { applyCatalogPatch } from '../electron/modules/priceCheck/catalogCore.js'
import catalogPatches from '../electron/modules/analysisRules/catalogPatches.json' with { type: 'json' }

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))

const OBAS_TICKET_CLIPBOARD = `物品类别: 地图
稀 有 度: 传奇
地图:欧霸的咒怨宝库 恐惧之雷 [锁后]
地图（6阶）
--------
异界掉落: +40% (augmented)
--------
物品等级: 73
--------
怪物等级: 73
--------
{ 传奇词缀— 生命 }
怪物的生命总增 43(40-50)%
{ 传奇词缀— 伤害 }
怪物伤害提高 37(30-40)%
{ 传奇词缀— 伤害, 混沌 }
区域内有腐化地面
{ 传奇词缀 }
一段时间后该区域将会变得致命 — 数值不可调整
--------
"此处的土壤比任何挥动的斧头更加致命。"
- 腐化征服者卡鲁勇士欧霸
--------
在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。
--------
出售获得通货:非绑定`

test('工单 FB-20261215-6F081B58 真实样本：补丁改写的传奇地图名正确剥离标签并归一化为官方交易名称', () => {
  const parsed = parseItemInfo(OBAS_TICKET_CLIPBOARD)
  assert.equal(parsed.category, '异界地图')
  assert.equal(parsed.rarity, '传奇')
  assert.equal(parsed.name, '地图:欧霸的咒怨宝库 恐惧之雷')
  assert.equal(parsed.baseName, '地图')
  assert.equal(parsed.mapTier, 6)

  const model = createPriceCheckModel(parsed, cnCatalog)
  assert.equal(model.identity.name, '欧霸的咒怨宝库')
  assert.equal(model.identity.type, '地图')
  assert.equal(model.identity.discriminator, 'map')
  assert.equal(model.identity.displayName, '地图:欧霸的咒怨宝库 恐惧之雷')

  const request = buildOfficialTradeQuery(model, { status: 'available' })
  assert.deepEqual(request.query.name, { discriminator: 'map', option: '欧霸的咒怨宝库' })
  assert.deepEqual(request.query.type, { discriminator: 'map', option: '地图' })
  assert.deepEqual(request.query.filters.map_filters.filters.map_tier, { min: 6, max: 6 })
})

test('归一化后的传奇名可同步命中官方传奇快照并衔接 catalogPatches 的 queryName', () => {
  const snapshotCatalog = {
    ...cnCatalog,
    items: cnCatalog.items.map((entry) => (
      entry.unique === true && entry.name === '欧霸的咒怨宝库' && entry.baseType === '地图'
        ? {
            ...entry,
            uniqueSnapshotCovered: true,
            uniqueModifierMatchers: ['怪物的生命总增 #%', '怪物伤害提高 #%', '区域内有腐化地面']
          }
        : entry
    ))
  }
  const parsed = parseItemInfo(OBAS_TICKET_CLIPBOARD)
  const model = createPriceCheckModel(parsed, snapshotCatalog)
  assert.equal(model.identity.name, '欧霸的咒怨宝库')
  assert.equal(
    model.unknownStats.some((stat) => stat.text.includes('一段时间后该区域将会变得致命')),
    false,
    '命中传奇快照后应过滤不在官方传奇词缀快照中的非查询说明行'
  )

  const patchedCatalog = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const hungryLoop = parseItemInfo(`物品类别: 戒指
稀 有 度: 传奇
戒指:饥饿之环 吞宝石 [T1]
潜能之戒
--------
物品等级: 84
--------
拥有 1 个插槽 (implicit)`)
  const hungryModel = createPriceCheckModel(hungryLoop, patchedCatalog)
  assert.equal(hungryModel.identity.name, '饥饿之环')
  assert.equal(hungryModel.identity.queryName, '饥饿之环 ')
  const hungryQuery = buildOfficialTradeQuery(hungryModel)
  assert.equal(hungryQuery.query.name, '饥饿之环 ')
})

test('其他带补丁前缀/空白备注/方括号标签的国服传奇物品也能正确归一化', () => {
  const headhunter = parseItemInfo(`物品类别: 腰带
稀 有 度: 传奇
腰带:猎首 T0腰带 [50d]
皮革腰带
--------
物品等级: 85
--------
+40 最大生命 (implicit)`)
  assert.equal(headhunter.name, '腰带:猎首 T0腰带')
  const hhModel = createPriceCheckModel(headhunter, cnCatalog)
  assert.equal(hhModel.identity.name, '猎首')
  assert.equal(buildOfficialTradeQuery(hhModel).query.name, '猎首')

  const replicaCortex = parseItemInfo(`物品类别: 地图
稀 有 度: 传奇
地图:脑层【仿品】 追忆Boss [T0]
地图（16阶）
--------
物品等级: 83`)
  const replicaModel = createPriceCheckModel(replicaCortex, cnCatalog)
  assert.equal(replicaModel.identity.name, '脑层【仿品】')

  const infusedBeachhead = parseItemInfo(`物品类别: 地图
稀 有 度: 传奇
地图:灌注的降临之地 高产 [经验]
地图（15阶）
--------
物品等级: 82`)
  const infusedModel = createPriceCheckModel(infusedBeachhead, cnCatalog)
  assert.equal(infusedModel.identity.name, '灌注的降临之地')

  const decoratedOnly = parseItemInfo(`物品类别: 地图
稀 有 度: 传奇
★欧霸的咒怨宝库 [锁后]
地图（6阶）
--------
物品等级: 73`)
  assert.equal(decoratedOnly.name, '欧霸的咒怨宝库')
  assert.equal(createPriceCheckModel(decoratedOnly, cnCatalog).identity.name, '欧霸的咒怨宝库')
})

test('头部属性键与备注行不被名称清洗误伤', () => {
  const chart = parseItemInfo(`物品类别: 海图
稀 有 度: 稀有
物品阶级: 3
海图形状: 菱形
风暴海图
--------
瓦尔金字塔
--------
物品等级: 83
--------
+10% 物品数量`)
  assert.equal(chart.itemTier, 3)
  assert.equal(chart.chartShape, '菱形')
  assert.equal(chart.areaName, '瓦尔金字塔')

  const mapWithRegion = parseItemInfo(`物品类别: 地图
稀 有 度: 普通
地图阶级: 16
地图区域: 瓦尔金字塔 [保留]
地图（16阶）
--------
物品等级: 83
--------
Note: ~price 10 chaos [test]`)
  assert.equal(mapWithRegion.mapTier, 16)
  assert.equal(mapWithRegion.areaName, '瓦尔金字塔 [保留]')
})

test('反误伤：官方自带冒号的 5 个夺宝传奇原名精确命中，未知契约不剥离官方前缀', () => {
  const officialContracts = [
    ['契约：牢不可破', '预防契约'],
    ['契约：达诺的覆灭', '海军契约'],
    ['契约：荣誉之心', '家族契约'],
    ['契约：贩奴之王', '义警契约'],
    ['契约：罪恶双生', '复仇契约']
  ]
  for (const [name, baseType] of officialContracts) {
    const parsed = parseItemInfo(`物品类别: 契约
稀 有 度: 传奇
${name}
${baseType}
--------
区域等级: 83`)
    assert.equal(parsed.name, name)
    assert.equal(resolveUniqueCatalogName(parsed, cnCatalog, baseType, ''), name)

    const withTag = parseItemInfo(`物品类别: 契约
稀 有 度: 传奇
${name} [10c]
${baseType}
--------
区域等级: 83`)
    assert.equal(withTag.name, name)
    assert.equal(resolveUniqueCatalogName(withTag, cnCatalog, baseType, ''), name)
  }

  const fakeContractCatalog = {
    items: [
      { unique: true, name: '契约：牢不可破', baseType: '预防契约', discriminator: '' },
      { unique: true, name: '牢不可破', baseType: '预防契约', discriminator: '' }
    ]
  }
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '契约：牢不可破 未知后缀' }, fakeContractCatalog, '预防契约', ''),
    '契约：牢不可破'
  )
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '契约：不存在的契约' }, fakeContractCatalog, '预防契约', ''),
    '契约：不存在的契约'
  )
})

test('反误伤：【仿品】、前缀相近传奇、未鉴定传奇、非传奇装备与多候选歧义均不误匹配', () => {
  // 即使目录缺失【仿品】或灌注版，也严禁按朴素子串退化为短名
  const withoutReplicaAndInfused = {
    ...cnCatalog,
    items: cnCatalog.items.filter((entry) => entry.name !== '脑层【仿品】' && entry.name !== '灌注的降临之地')
  }
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '脑层【仿品】' }, withoutReplicaAndInfused, '地图', 'map'),
    '脑层【仿品】'
  )
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '灌注的降临之地' }, withoutReplicaAndInfused, '地图', 'map'),
    '灌注的降临之地'
  )

  // 同底材短名/长名（国服与国际服）绝不误截断
  const withoutLongCn = {
    ...cnCatalog,
    items: cnCatalog.items.filter((entry) => entry.name !== '脆弱的繁华' && entry.name !== '灭世之狱')
  }
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '脆弱的繁华' }, withoutLongCn, '赤红珠宝', ''),
    '脆弱的繁华'
  )
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '灭世之狱' }, withoutLongCn, '皇家猎弓', ''),
    '灭世之狱'
  )

  const withoutLongIntl = {
    ...intlCatalog,
    items: intlCatalog.items.filter((entry) => entry.name !== 'Deidbellow' && entry.name !== "Doomfletch's Prism")
  }
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: 'Deidbellow' }, withoutLongIntl, 'Gilded Sallet', ''),
    'Deidbellow'
  )
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: "Doomfletch's Prism" }, withoutLongIntl, 'Royal Bow', ''),
    "Doomfletch's Prism"
  )

  // 未鉴定传奇保持未鉴定流程，不误填名称
  const unidUniqueMap = parseItemInfo(`物品类别: 地图
稀 有 度: 传奇
地图（6阶）
--------
物品等级: 73
--------
未鉴定`)
  const unidModel = createPriceCheckModel(unidUniqueMap, cnCatalog)
  assert.equal(unidModel.identity.name, '')
  assert.equal(unidModel.identity.type, '地图')

  // 普通/稀有非传奇装备不触发传奇名称归一化
  const rareBelt = parseItemInfo(`物品类别: 腰带
稀 有 度: 稀有
腰带:猎首 假冒稀有腰带 [备注]
皮革腰带
--------
物品等级: 84
--------
+40 最大生命 (implicit)`)
  const rareModel = createPriceCheckModel(rareBelt, cnCatalog)
  assert.equal(rareModel.identity.name, '')
  assert.equal(rareModel.identity.type, '皮革腰带')

  // 秽生传奇保持严格校验，未知名称仍抛错
  const unknownFoulborn = parseItemInfo(`物品类别: 地图
稀 有 度: 传奇
秽生 欧霸的咒怨宝库 未知备注
地图（6阶）
--------
物品等级: 73`)
  assert.throws(
    () => createPriceCheckModel(unknownFoulborn, cnCatalog),
    /无法识别秽生传奇/
  )

  // 多候选歧义：同底材同时存在两个匹配前缀，拒绝猜测
  const ambiguousPrefixCatalog = {
    items: [
      { unique: true, name: '星辰', baseType: '地图', discriminator: 'map' },
      { unique: true, name: '星辰 幻境', baseType: '地图', discriminator: 'map' }
    ]
  }
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '地图:星辰 幻境 备注' }, ambiguousPrefixCatalog, '地图', 'map'),
    '地图:星辰 幻境 备注'
  )

  // 多候选歧义：名称同时包含两张同底材官方传奇地图名，拒绝猜测
  assert.equal(
    resolveUniqueCatalogName({ rarity: '传奇', name: '地图:欧霸的咒怨宝库 沉沦之间' }, cnCatalog, '地图', 'map'),
    '地图:欧霸的咒怨宝库 沉沦之间'
  )
})
