import test from 'node:test'
import assert from 'node:assert/strict'

import { parseItemInfo } from '../electron/modules/item/parser.js'
import { loadTradeCatalog, loadInternationalTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import {
  applyCatalogPatch,
  createCnOfficialTradeCatalog,
  resolveCatalogStat,
  validateTradeCatalog
} from '../electron/modules/priceCheck/catalogCore.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import catalogPatches from '../electron/modules/analysisRules/catalogPatches.json' with { type: 'json' }

const { catalog: cnCatalog } = await loadTradeCatalog()
const { catalog: intlCatalog } = await loadInternationalTradeCatalog({ baseCatalog: cnCatalog })

const FLAYED_VISAGE_CN_ALT = [
  '物品类别: 内脏',
  '剥皮面容',
  '--------',
  '头部',
  '--------',
  '物品等级: 77',
  '--------',
  '{ 基底属性 }',
  '受到的混沌伤害无法穿透能量护盾的 20(15-20)%',
  '--------',
  '将此物带到城镇或藏身处的柳条人处进行附着。'
].join('\n')

const FLAYED_VISAGE_CN_PLAIN = [
  '物品类别: 内脏',
  '剥皮面容',
  '--------',
  '头部',
  '--------',
  '物品等级: 77',
  '--------',
  '受到的混沌伤害无法穿透能量护盾的 20% (implicit)',
  '--------',
  '将此物带到城镇或藏身处的柳条人处进行附着。'
].join('\n')

const FLAYED_VISAGE_EN_ALT = [
  'Item Class: Viscera',
  'Flayed Visage',
  '--------',
  'Head',
  '--------',
  'Item Level: 77',
  '--------',
  '{ Implicit Modifier }',
  '20(15-20)% of Chaos Damage taken does not bypass Energy Shield',
  '--------',
  'Take this to the Wickerman in a town or hideout to attach it.'
].join('\n')

test('国服 S31 内脏「剥皮面容」基底词缀完整解析、建模并产出 implicit.stat_1865744989 min: 20 查询', () => {
  const patchedCn = validateTradeCatalog(applyCatalogPatch(cnCatalog, catalogPatches.cn))
  const patchedTwice = validateTradeCatalog(applyCatalogPatch(patchedCn, catalogPatches.cn))
  assert.equal(patchedTwice.stats.length, patchedCn.stats.length)

  for (const rawText of [FLAYED_VISAGE_CN_ALT, FLAYED_VISAGE_CN_PLAIN]) {
    const item = parseItemInfo(rawText)
    assert.equal(item.category, '内脏')
    assert.equal(item.name, '剥皮面容')
    assert.equal(item.level, 77)

    const model = createPriceCheckModel(item, patchedCn)
    assert.equal(model.identity.type, '剥皮面容')
    assert.equal(model.identity.category, 'viscera')
    assert.deepEqual(model.unknownStats, [])
    assert.equal(model.stats.length, 1)
    assert.equal(model.stats[0].id, 'implicit.stat_1865744989')
    assert.equal(model.stats[0].type, 'implicit')
    assert.deepEqual(model.stats[0].values, [20])
    assert.equal(model.stats[0].min, 20)
    assert.equal(model.stats[0].max, undefined)
    assert.equal(model.stats[0].enabled, true)

    const payload = buildOfficialTradeQuery(model)
    assert.equal(payload.query.type, '剥皮面容')
    assert.equal(payload.query.filters.type_filters.filters.category.option, 'viscera')
    assert.deepEqual(payload.query.stats[0].filters, [
      {
        id: 'implicit.stat_1865744989',
        value: { min: 20, max: undefined, option: undefined },
        disabled: false
      }
    ])
  }
})

test('国服实时刷新官方 stats（仅含 0 占位符主文案）叠加 catalogPatches.cn 后仍可精确匹配剥皮面容', () => {
  // 模拟官方 /api/trade/data/stats 仅提供 100% 无占位符文案的场景
  const minimalOfficialStats = {
    result: [
      {
        id: 'implicit',
        entries: [
          { id: 'implicit.stat_1865744989', text: '受到的混沌伤害无法穿透能量护盾', type: 'implicit' },
          ...Array.from({ length: 110 }, (_, idx) => ({
            id: `implicit.stat_${9000000 + idx}`,
            text: `测试占位基底词缀 ${idx} +#`,
            type: 'implicit'
          }))
        ]
      }
    ]
  }
  const baseWithNoAlias = {
    ...cnCatalog,
    stats: []
  }
  const refreshed = createCnOfficialTradeCatalog(baseWithNoAlias, minimalOfficialStats).catalog
  const beforePatch = resolveCatalogStat(refreshed, '受到的混沌伤害无法穿透能量护盾的 20%', 'implicit')
  assert.equal(beforePatch.match, null)
  assert.equal(beforePatch.reason, 'not-found')

  const effective = validateTradeCatalog(applyCatalogPatch(refreshed, catalogPatches.cn))
  const afterPatch = resolveCatalogStat(effective, '受到的混沌伤害无法穿透能量护盾的 20%', 'implicit')
  assert.equal(afterPatch.match?.id, 'implicit.stat_1865744989')
  assert.deepEqual(afterPatch.match?.values, [20])
})

test('国际服 Flayed Visage 叠加 catalogPatches.international 后产出 implicit.stat_1865744989 min: 20 查询', () => {
  const patchedIntl = validateTradeCatalog(applyCatalogPatch(intlCatalog, catalogPatches.international))
  const item = parseItemInfo(FLAYED_VISAGE_EN_ALT)
  const model = createPriceCheckModel(item, patchedIntl)
  assert.equal(model.identity.type, 'Flayed Visage')
  assert.equal(model.identity.category, 'viscera')
  assert.deepEqual(model.unknownStats, [])
  assert.equal(model.stats.length, 1)
  assert.equal(model.stats[0].id, 'implicit.stat_1865744989')
  assert.deepEqual(model.stats[0].values, [20])
  assert.equal(model.stats[0].min, 20)

  const payload = buildOfficialTradeQuery(model)
  assert.equal(payload.query.type, 'Flayed Visage')
  assert.deepEqual(payload.query.stats[0].filters, [
    {
      id: 'implicit.stat_1865744989',
      value: { min: 20, max: undefined, option: undefined },
      disabled: false
    }
  ])
})

test('同类外延词缀 explicit.stat_1865744989 百分比文案唯一匹配，且不回归 100% 无占位符等价组', () => {
  const patchedCn = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const patchedIntl = applyCatalogPatch(intlCatalog, catalogPatches.international)

  const cnPercent = resolveCatalogStat(patchedCn, '受到的混沌伤害无法穿透能量护盾的 33%', 'explicit')
  assert.equal(cnPercent.match?.id, 'explicit.stat_1865744989')
  assert.deepEqual(cnPercent.match?.values, [33])

  const enPercent = resolveCatalogStat(patchedIntl, '33% of Chaos Damage taken does not bypass Energy Shield', 'explicit')
  assert.equal(enPercent.match?.id, 'explicit.stat_1865744989')
  assert.deepEqual(enPercent.match?.values, [33])

  // 100% 极值（如薛朗的护身长袍）保持等价组映射不回归
  const cnFull = resolveCatalogStat(patchedCn, '受到的混沌伤害无法穿透能量护盾', 'explicit')
  assert.ok(cnFull.match, '100% 无占位符文案应保持正常命中')
  assert.deepEqual(cnFull.match.values, [])
  assert.ok(
    cnFull.match.queryVariants?.some((variant) => variant.id === 'explicit.stat_1119465199') &&
    cnFull.match.queryVariants?.some((variant) => variant.id === 'explicit.stat_1865744989'),
    '100% 无占位符文案应继续覆盖 explicit.stat_1119465199 与 explicit.stat_1865744989 等价组'
  )
})
