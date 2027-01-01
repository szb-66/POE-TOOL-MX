import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  applyCatalogPatch,
  createCnOfficialTradeCatalog,
  createOfficialTradeCatalog,
  createStatEquivalenceGroups,
  isCatalogStatQueryable,
  loadTradeCatalog,
  matchCatalogStat,
  resolveCatalogStat,
  officialCurrencyLabels,
  tradeCatalogStatus,
  validateTradeCatalog
} from '../electron/modules/priceCheck/catalog.js'
import {
  buildOfficialTradeQuery,
  createPriceCheckModel,
  resolveUnidentifiedUnique,
  sanitizePriceCheckModel,
  sanitizePriceCheckOptions
} from '../electron/modules/priceCheck/query.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import {
  buildPriceDistribution,
  computeRobustDcSampleRate,
  PriceCheckService,
  summarizeListings
} from '../electron/modules/priceCheck/service.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import {
  attachStableStatRefs,
  generateTradeCatalog,
  mergeClipboardStatMatchers,
  parseNdjson,
  reconcileLocalizedMatcherNegation
} from '../scripts/generateTradeCatalog.js'
import { captureFreshClipboardText, capturePoeItemText } from '../electron/modules/priceCheck/clipboardCapture.js'
import {
  enrichOfficialItemsWithImages,
  loadUniqueItemCatalog
} from '../electron/modules/priceCheck/uniqueItemSnapshot.js'
import { SUPPORTED_FORMAT_EXAMPLES } from '../test-support/supportedItemFormats.js'
import { isPermanentLeagueName, resolvePriceCheckCategory } from '../shared/priceCheckMetadata.js'
import { resolveDisplayDcRate } from '../src/utils/priceCheckSettings.js'
import { PRICE_CHECK_OVERLAY_CLOSE_REASONS } from '../electron/modules/priceCheck/overlayFocus.js'

const catalogPath = path.resolve('electron/modules/priceCheck/catalog.json')

test('国服物品大类只映射到官方交易类别闭集', () => {
  const cases = [
    ['头盔', 'armour.helmet', '头盔'],
    ['头部', 'armour.helmet', '头盔'],
    ['盾', 'armour.shield', '盾'],
    ['胸甲', 'armour.chest', '胸甲'],
    ['弓', 'weapon.bow', '弓'],
    ['戒指', 'accessory.ring', '戒指'],
    ['珠宝', 'jewel', '珠宝'],
    ['地图', 'map', '地图']
  ]
  for (const [input, category, categoryLabel] of cases) {
    assert.deepEqual(resolvePriceCheckCategory(input), { category, categoryLabel }, input)
  }
  assert.equal(resolvePriceCheckCategory('不存在的大类'), null)
  assert.equal(resolvePriceCheckCategory('传奇头盔'), null)
})

test('当前官方通用语义与国服翻译目录加载版本、计数和陈旧状态', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath, Date.parse('2026-11-21T00:00:00Z'))
  assert.equal(catalog.schemaVersion, 5)
  assert.equal(catalog.provider, 'poe-cn')
  assert.ok(catalog.statEquivalenceGroups.length >= 100)
  assert.equal(status.counts.equivalenceGroups, catalog.statEquivalenceGroups.length)
  assert.ok(status.counts.unqueryableStats >= 1)
  assert.ok(catalog.pseudoRuleVersion)
  assert.equal(catalog.pseudoRules.length, 35)
  assert.match(String(status.gameVersion || ''), /^\d+\.\d+(?:\.\d+)?$/)
  assert.equal(status.stale, false)
  assert.equal(status.counts.stats, catalog.stats.length)
  assert.ok(status.counts.stats > 17000, `内置词缀目录不完整：${status.counts.stats}`)
  assert.ok(status.counts.items > 6000, `内置物品目录不完整：${status.counts.items}`)
  assert.ok(status.sources.includes('Path of Exile official /api/trade/data/stats'))
  assert.ok(status.sources.includes('腾讯国服官方 /api/trade/data/stats'))
  assert.ok(status.sources.some((source) => source.includes('Sidekick 当前 POE1 游戏描述')))
  assert.ok(catalog.stats.reduce((count, entry) => count + entry.matchers.length, 0) > 60_000, '内置目录缺少当前游戏剪贴板 matcher 桥接')
  assert.ok(Object.keys(catalog.currencyLabels || {}).length > 1_000, '内置目录缺少腾讯官方静态交易名称')
  assert.equal(catalog.currencyLabels.chrome, '幻色石')
  for (const type of ['crucible', 'delve', 'imbued', 'mercenary', 'sanctum', 'ultimatum']) {
    assert.ok(catalog.stats.some((entry) => entry.ids[type]), `内置目录缺少官方 ${type} 命名空间`)
  }
  assert.ok(catalog.stats.some((entry) => Object.values(entry.ids).flat().some((id) => id.includes('|'))), '内置目录缺少官方变体 stat ID')
})

test('内置目录每个词缀 ID 都能由真实 matcher 回放为查询候选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  for (const entry of catalog.stats) {
    const text = entry.matchers[0].replaceAll('#', '17')
    for (const [type, rawIds] of Object.entries(entry.ids)) {
      const expectedIds = Array.isArray(rawIds) ? rawIds : [rawIds]
      const resolution = resolveCatalogStat(catalog, text, type)
      const candidateIds = new Set(resolution.candidates.map((candidate) => candidate.id))
      for (const id of expectedIds) {
        if (!isCatalogStatQueryable(catalog, id)) {
          assert.equal(candidateIds.has(id), false, `${type} ${id} 已标记不可查询却仍进入候选`)
          continue
        }
        assert.ok(candidateIds.has(id), `${type} ${id} 无法由 matcher 回放：${entry.matchers[0]}`)
      }
    }
  }
})

test('内置目录全部负向 matcher 都能回放为带负号的查询候选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  let checked = 0
  let numeric = 0
  for (const entry of catalog.stats) {
    for (const matcher of entry.negatedMatchers || []) {
      const text = matcher.replaceAll('#', '17')
      for (const [type, rawIds] of Object.entries(entry.ids)) {
        const expectedIds = Array.isArray(rawIds) ? rawIds : [rawIds]
        const resolution = resolveCatalogStat(catalog, text, type)
        for (const id of expectedIds) {
          const candidate = resolution.candidates.find((value) => value.id === id)
          if (!isCatalogStatQueryable(catalog, id)) {
            assert.equal(candidate, undefined, `${type} ${id} 已标记不可查询却仍进入负向候选`)
            continue
          }
          assert.ok(candidate, `${type} ${id} 无法由负向 matcher 回放：${matcher}`)
          if (matcher.includes('#')) {
            assert.ok(candidate.values.length > 0, `${type} ${id} 的负向 matcher 没有捕获数值：${matcher}`)
            assert.ok(candidate.values.every((value) => value < 0), `${type} ${id} 未转换为负值：${matcher}`)
            assert.equal(candidate.valueMultiplier, -1, `${type} ${id} 未保留负向查询方向：${matcher}`)
            numeric += 1
          } else {
            assert.deepEqual(candidate.values, [], `${type} ${id} 的无数值 matcher 不应伪造边界：${matcher}`)
          }
          checked += 1
        }
      }
    }
  }
  assert.ok(checked > 7_000, `内置目录负向 matcher 覆盖不足：${checked}`)
  assert.ok(numeric > 7_000, `内置目录有数值负向 matcher 覆盖不足：${numeric}`)
})

test('内置官方物品目录每件记录都能形成身份查询', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  for (const entry of catalog.items) {
    const model = createPriceCheckModel({
      category: '',
      rarity: entry.unique ? '传奇' : '普通',
      name: entry.name,
      baseName: entry.baseType
    }, catalog, { initialSelection: 'none' })
    const body = buildOfficialTradeQuery(model)
    assert.equal(body.query.type, entry.queryType || entry.baseType, entry.key)
    if (entry.unique) assert.equal(body.query.name, entry.queryName || entry.name, entry.key)
  }
})

test('交易目录允许歧义 matcher 但拒绝重复类型 ID 和无效 stat ID', async () => {
  const raw = JSON.parse(await readFile(catalogPath, 'utf8'))
  const explicitStats = raw.stats.filter((entry) => entry.ids.explicit).slice(0, 2)
  explicitStats[1].matchers = [...explicitStats[0].matchers]
  assert.doesNotThrow(() => validateTradeCatalog(raw))
  explicitStats[1].ids.explicit = explicitStats[0].ids.explicit
  assert.throws(() => validateTradeCatalog(raw), /重复词缀类型 ID/)
  explicitStats[1].matchers = ['#% 火焰抗性']
  explicitStats[1].ids.explicit = 'bad'
  assert.throws(() => validateTradeCatalog(raw), /stat ID 无效/)

  const invalidNegation = JSON.parse(await readFile(catalogPath, 'utf8'))
  invalidNegation.stats[0].negatedMatchers = ['目录中不存在的 matcher #']
  assert.throws(() => validateTradeCatalog(invalidNegation), /负向 matcher 必须属于同一词缀/)
  invalidNegation.stats[0].negatedMatchers = [invalidNegation.stats[0].matchers[0], invalidNegation.stats[0].matchers[0]]
  assert.throws(() => validateTradeCatalog(invalidNegation), /负向 matcher 重复/)
})

test('交易目录校验等价组与版本化不可查询元数据', async () => {
  const raw = JSON.parse(await readFile(catalogPath, 'utf8'))
  const invalidMember = structuredClone(raw)
  invalidMember.statEquivalenceGroups[0].ids[0] = `${invalidMember.statEquivalenceGroups[0].type}.missing`
  assert.throws(() => validateTradeCatalog(invalidMember), /词缀等价组.*成员无效/)

  const invalidType = structuredClone(raw)
  invalidType.statEquivalenceGroups[0].type = 'implicit'
  assert.throws(() => validateTradeCatalog(invalidType), /词缀等价组.*成员无效/)

  const missingVersion = structuredClone(raw)
  missingVersion.unqueryableStats[0].gameVersion = ''
  assert.throws(() => validateTradeCatalog(missingVersion), /不可查询词缀版本元数据缺失/)
})

test('腾讯 canonical stat 确定性生成同类型同文案等价组', () => {
  const payload = { result: [{ id: 'explicit', entries: [
    { id: 'explicit.stat_2', type: 'explicit', text: '测试 +#%' },
    { id: 'explicit.stat_1', type: 'explicit', text: '测试 +#%' },
    { id: 'implicit.stat_3', type: 'implicit', text: '测试 +#%' },
    { id: 'explicit.stat_4', type: 'explicit', text: '测试 +#% # 点' }
  ] }] }
  const first = createStatEquivalenceGroups(payload)
  const second = createStatEquivalenceGroups(structuredClone(payload))
  assert.deepEqual(first, second)
  assert.equal(first.length, 1)
  assert.deepEqual(first[0].ids, ['explicit.stat_1', 'explicit.stat_2'])
  assert.equal(first[0].valueArity, 1)
})

test('国服不可查询结论仅在已覆盖的 Provider 和版本生效', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const id = 'implicit.stat_1571797746'
  assert.equal(isCatalogStatQueryable(catalog, id), false)
  assert.equal(isCatalogStatQueryable({ ...catalog, gameVersion: '3.29' }, id), false)
  assert.ok(catalog.stats.some((entry) => Object.values(entry.ids).flat().includes(id)), '不可查询记录仍必须保留在目录')
  assert.equal(isCatalogStatQueryable({ ...catalog, gameVersion: '3.30' }, id), true)
  assert.equal(isCatalogStatQueryable({ ...catalog, provider: 'poe-international' }, id), true)
})

test('代表性官方重复词缀自动收敛为一条逻辑 stat', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const cases = [
    ['implicit', '混沌伤害的 17% 转化为生命偷取'],
    ['explicit', '若你近期内没有被击中，则移动速度加快 17%'],
    ['enchant', '迅捷的魔力保留效能提高 17%'],
    ['crafted', '法术伤害压制率 +17%'],
    ['crucible', '投射物会穿透 1 个额外目标 （等阶 1）']
  ]
  for (const [type, text] of cases) {
    const resolution = resolveCatalogStat(catalog, text, type)
    assert.ok(resolution.match, `${type} 未自动收敛`)
    assert.ok(resolution.match.queryVariants.length >= 2, `${type} 未保留等价变体`)
    assert.equal(resolution.reason, null)
  }
})

test('桥接别名占位数量不同的候选不干扰官方精确匹配与等价组收敛（外科医生翠玉药剂）', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo(`物品类别: 功能药剂
稀 有 度: 魔法
外科医生的犰狳之翠玉药剂
--------
持续 6 秒
每次使用会从 60 充能次数中消耗 30 次
目前有 0 充能次数
+1500 点闪避值
--------
需求:
等级: 67
--------
物品等级: 85
--------
{ 前缀属性 "外科医生的" (等阶：1) — 暴击 }
暴击时有 32(31-35)% 的几率获得 1 充能
{ 后缀属性 "犰狳之" (等阶：1) — 防御, 护甲 }
生效期间，护甲提高 60(56-60)%
--------
点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。
--------
出售获得通货:非绑定`)

  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  assert.deepEqual(model.unknownStats, [])
  const critCharge = model.stats.find((stat) => stat.text.includes('暴击时有 32% 的几率获得 1 充能'))
  assert.ok(critCharge, '外科医生词缀应收敛为可查询逻辑词缀')
  assert.equal(critCharge.enabled, true)
  assert.equal(critCharge.min, 32)
  assert.deepEqual(
    critCharge.queryVariants?.map((variant) => variant.id),
    ['explicit.stat_2858921304', 'explicit.stat_3738001379']
  )

  const sanitized = sanitizePriceCheckModel(model, catalog, model.facts, model.item.category, model)
  const body = buildOfficialTradeQuery(sanitized)
  const countGroup = body.query.stats.find((group) => group.type === 'count')
  assert.deepEqual(countGroup, {
    type: 'count',
    value: { min: 1 },
    filters: [
      { id: 'explicit.stat_2858921304', value: { min: 32, max: undefined, option: undefined }, disabled: false },
      { id: 'explicit.stat_3738001379', value: { min: 32, max: undefined, option: undefined }, disabled: false }
    ]
  })

  const avoidStun = resolveCatalogStat(catalog, '35% 几率避免被晕眩', 'explicit')
  assert.equal(avoidStun.match?.id, 'explicit.stat_4262448838')
  assert.deepEqual(avoidStun.match?.values, [35])

  // 反向 0 占位文案（如 100% 满值可渲染为固定短语）仍保留真实候选供人工选择
  const fixedCrit = resolveCatalogStat(catalog, '暴击时获得 1 点充能', 'explicit')
  assert.equal(fixedCrit.match, null)
  assert.equal(fixedCrit.reason, 'ambiguous')
  assert.ok(fixedCrit.candidates.some((candidate) => candidate.id === 'explicit.stat_1546046884'))
})

test('正负等价词缀合并后的首次查询与重查使用相同的合计数值方向', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  for (const values of [[17, -5], [-5, 17], [-17, 5], [5, -17], [17, -17], [-17, 17], [17, -5, -20], [-20, -5, 17], [-17, 17, 5]]) {
    const queries = []
    const service = new PriceCheckService({
      catalog,
      auth: { getStatus: () => ({ authenticated: true }) },
      client: {
        clearCache() {},
        search: async (_league, query) => {
          queries.push(structuredClone(query))
          return { id: 'merged-direction', total: 0, result: [] }
        },
        fetch: async () => ({ result: [] })
      }
    })
    service.updateRuntime({ enabled: true })
    const text = `物品类别: 胸甲\n稀有度: 稀有\n测试装备\n暮光法衣\n--------\n物品等级: 84\n--------\n${values.map(value => `{ 前缀属性 "测试" (等阶：1) }\n若你近期内没有被击中，则移动速度加快 ${value}%`).join('\n')}`
    const first = await service.check({ league: '测试赛季', text, options: { initialSelection: 'all' } })
    const total = values.reduce((sum, value) => sum + value, 0)
    assert.deepEqual(first.model.stats[0].values, [total])
    const variants = queries[0].query.stats.find(group => group.type === 'count')?.filters
    assert.ok(variants?.length > 1, '必须经过等价词缀的多过滤项查询')
    for (const filter of variants) {
      assert.equal(filter.value.min, total, JSON.stringify(values))
      assert.equal(filter.value.max, undefined, JSON.stringify(values))
    }
    await service.rerun({ model: first.model, options: { initialSelection: 'all' } })
    assert.deepEqual(queries[1], queries[0], JSON.stringify(values))
  }
})

test('数值方向冲突的同文案候选仍要求人工消歧', () => {
  const catalog = {
    provider: 'poe-cn',
    gameVersion: '3.29',
    unqueryableStats: [],
    statEquivalenceGroups: [{
      key: 'direction-conflict',
      type: 'explicit',
      text: '测试 #%',
      valueArity: 1,
      ids: ['explicit.stat_1', 'explicit.stat_2']
    }],
    stats: [{
      key: 'negative',
      label: '测试',
      matchers: ['测试 #%'],
      negatedMatchers: ['测试 #%'],
      ids: { explicit: 'explicit.stat_1' }
    }, {
      key: 'positive',
      label: '测试',
      matchers: ['测试 #%'],
      ids: { explicit: 'explicit.stat_2' }
    }]
  }
  const resolution = resolveCatalogStat(catalog, '测试 17%', 'explicit')
  assert.equal(resolution.match, null)
  assert.equal(resolution.reason, 'ambiguous')
  assert.deepEqual(resolution.candidates.map((candidate) => candidate.valueMultiplier), [-1, 1])
})

test('等价逻辑 stat 生成独立 count/min=1 组且不跨词缀混合', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const matches = [
    resolveCatalogStat(catalog, '混沌伤害的 17% 转化为生命偷取', 'implicit').match,
    resolveCatalogStat(catalog, '迅捷的魔力保留效能提高 21%', 'enchant').match
  ]
  const model = {
    item: { category: '胸甲', rarity: '稀有' },
    identity: { name: '', type: '暮光法衣', nameEnabled: false },
    stats: matches.map((match, index) => ({ ...match, key: `logical-${index}`, text: index ? '迅捷的魔力保留效能提高 21%' : '混沌伤害的 17% 转化为生命偷取', enabled: true, min: index ? 21 : 17 }))
  }
  const body = buildOfficialTradeQuery(model)
  const countGroups = body.query.stats.filter((group) => group.type === 'count')
  assert.equal(countGroups.length, 2)
  assert.deepEqual(countGroups.map((group) => group.value), [{ min: 1 }, { min: 1 }])
  assert.deepEqual(countGroups.map((group) => group.filters.length), matches.map((match) => match.queryVariants.length))
  assert.ok(countGroups[0].filters.every((filter) => filter.value.min === 17))
  assert.ok(countGroups[1].filters.every((filter) => filter.value.min === 21))
})

test('三个和四个等价变体均完整写入独立 count 组', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const cases = [
    ['explicit', '当你击中的稀有或传奇敌人没有被标记，触发 17 级盗猎者印记', 3],
    ['enchant', '该区域会出现 17 个额外神秘木桶堆', 4]
  ]
  for (const [type, text, count] of cases) {
    const match = resolveCatalogStat(catalog, text, type).match
    assert.equal(match.queryVariants.length, count)
    const body = buildOfficialTradeQuery({
      item: { category: '地图', rarity: '稀有' },
      identity: { name: '', type: '测试地图', nameEnabled: false },
      stats: [{ ...match, text, enabled: true, min: 17 }]
    })
    const group = body.query.stats.find((entry) => entry.type === 'count')
    assert.equal(group.value.min, 1)
    assert.equal(group.filters.length, count)
  }
})

test('主进程从可信模型和目录重建等价变体', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const match = resolveCatalogStat(catalog, '混沌伤害的 17% 转化为生命偷取', 'implicit').match
  const trusted = {
    item: { category: '胸甲', rarity: '稀有' },
    identity: { name: '', type: '暮光法衣', nameEnabled: false },
    stats: [{ ...match, key: 'trusted-logical', text: '混沌伤害的 17% 转化为生命偷取', enabled: true, min: 17, sources: [] }]
  }
  const submitted = structuredClone(trusted)
  submitted.stats[0] = {
    ...submitted.stats[0],
    id: 'explicit.stat_3372524247',
    type: 'explicit',
    valueMultiplier: -1,
    equivalenceGroup: 'forged',
    queryVariants: [{ id: 'implicit.stat_1571797746', type: 'implicit', valueMultiplier: -1 }],
    min: 19
  }
  const clean = sanitizePriceCheckModel(submitted, catalog, trusted.item, trusted.item.category, trusted)
  assert.equal(clean.stats.length, 1)
  assert.equal(clean.stats[0].id, match.id)
  assert.equal(clean.stats[0].type, 'implicit')
  assert.equal(clean.stats[0].equivalenceGroup, match.equivalenceGroup)
  assert.deepEqual(clean.stats[0].queryVariants, match.queryVariants)
  assert.equal(clean.stats[0].min, 19)
  assert.ok(clean.stats[0].queryVariants.every((variant) => variant.id !== 'implicit.stat_1571797746'))
  const rerunClean = sanitizePriceCheckModel(clean, catalog)
  assert.deepEqual(rerunClean.stats[0].queryVariants, match.queryVariants)
  const rerunBody = buildOfficialTradeQuery(rerunClean)
  assert.equal(rerunBody.query.stats.find((group) => group.type === 'count')?.filters.length, match.queryVariants.length)

  const alternateMember = sanitizePriceCheckModel({
    ...trusted,
    stats: [{
      ...trusted.stats[0],
      id: match.queryVariants[1].id,
      queryVariants: [{ id: 'implicit.stat_1571797746', type: 'implicit', valueMultiplier: -1 }]
    }]
  }, catalog)
  assert.equal(alternateMember.stats[0].id, match.id)
  assert.deepEqual(alternateMember.stats[0].queryVariants, match.queryVariants)

  const legacy = sanitizePriceCheckModel({ ...trusted, stats: [{ ...trusted.stats[0], id: 'implicit.stat_1571797746', queryVariants: [] }] }, catalog)
  assert.deepEqual(legacy.stats, [])
})

test('渲染进程不能将可信普通 stat 通过篡改文本提升为等价变体', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const resolution = resolveCatalogStat(catalog, '+42% 火焰抗性', 'crafted')
  const ordinary = resolution.match
  assert.ok(ordinary)
  const trusted = {
    item: { category: '胸甲', rarity: '稀有' },
    identity: { name: '', type: '测试胸甲', nameEnabled: false },
    properties: [],
    stats: [{
      ...ordinary,
      key: 'trusted-ordinary',
      text: '+42% 火焰抗性',
      enabled: true,
      sources: []
    }]
  }
  const submitted = structuredClone(trusted)
  submitted.stats[0].text = '法术伤害压制率 +12%'

  const clean = sanitizePriceCheckModel(submitted, catalog, trusted.item, trusted.item.category, trusted)

  assert.equal(clean.stats.length, 1)
  assert.equal(clean.stats[0].id, ordinary.id)
  assert.equal(clean.stats[0].equivalenceGroup, undefined)
  assert.equal(clean.stats[0].queryVariants, undefined)
  const body = buildOfficialTradeQuery(clean)
  assert.equal(body.query.stats.some((group) => group.type === 'count'), false)
  assert.equal(body.query.stats.find((group) => group.type === 'and')?.filters.length, 1)
})

test('词缀 matcher 提取数字并选择词缀类型 ID', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const life = matchCatalogStat(catalog, '+83 最大生命', 'fractured')
  assert.equal(life.id, 'fractured.stat_3299347043')
  assert.deepEqual(life.values, [83])
  const fireResistance = matchCatalogStat(catalog, '+42% 火焰抗性', 'crafted')
  assert.equal(fireResistance.id, 'crafted.stat_3372524247')
  assert.deepEqual(fireResistance.values, [42])
})

test('正负文案保留剪贴板原文并按符号生成官方查询边界', () => {
  const catalog = {
    items: [],
    pseudoRules: [],
    stats: [{
      key: 'signed-recovery-rate',
      label: '回复速度加快',
      matchers: ['回复速度加快 #%', '回复速度减慢 #%'],
      negatedMatchers: ['回复速度减慢 #%'],
      ids: { explicit: 'explicit.stat_173226756' }
    }, {
      key: 'no-value-stat',
      label: '数值不可调整',
      matchers: ['数值不可调整'],
      ids: { explicit: 'explicit.stat_173226757' }
    }]
  }
  const makeModel = (text, category = '生命药剂') => createPriceCheckModel({
    category,
    rarity: '传奇',
    name: category === '生命药剂' ? '测试药剂' : '测试装备',
    baseName: category === '生命药剂' ? '圣化生命药剂' : '测试底材',
    modifiers: [{ type: 'unique', text }]
  }, catalog, { initialSelection: 'all' })

  const positive = makeModel('回复速度加快 45%')
  assert.equal(positive.stats[0].text, '回复速度加快 45%')
  assert.deepEqual(positive.stats[0].values, [45])
  assert.equal(positive.stats[0].valueMultiplier, 1)
  assert.equal(positive.stats[0].min, 45)
  assert.equal(positive.stats[0].max, undefined)
  assert.deepEqual(buildOfficialTradeQuery(positive).query.stats[0].filters[0].value, {
    min: 45,
    max: undefined,
    option: undefined
  })

  const negative = makeModel('回复速度减慢 45%')
  assert.equal(negative.stats[0].text, '回复速度减慢 45%')
  assert.deepEqual(negative.stats[0].values, [-45])
  assert.equal(negative.stats[0].valueMultiplier, -1)
  assert.equal(negative.stats[0].min, undefined)
  assert.equal(negative.stats[0].max, 45)
  assert.deepEqual(buildOfficialTradeQuery(negative).query.stats[0].filters[0].value, {
    min: -45,
    max: undefined,
    option: undefined
  })

  const sanitized = sanitizePriceCheckModel(negative, catalog)
  assert.equal(sanitized.stats[0].text, '回复速度减慢 45%')
  assert.deepEqual(sanitized.stats[0].values, [-45])
  assert.equal(sanitized.stats[0].valueMultiplier, -1)
  assert.equal(sanitized.stats[0].min, undefined)
  assert.equal(sanitized.stats[0].max, 45)

  const edited = sanitizePriceCheckModel({
    ...negative,
    stats: [{ ...negative.stats[0], min: -40, max: -50 }]
  }, catalog)
  assert.equal(edited.stats[0].min, 40)
  assert.equal(edited.stats[0].max, 50)
  assert.deepEqual(buildOfficialTradeQuery(edited).query.stats[0].filters[0].value, {
    min: -50,
    max: -40,
    option: undefined
  })

  const noValue = makeModel('数值不可调整')
  assert.deepEqual(noValue.stats[0].values, [])
  assert.equal(noValue.stats[0].min, undefined)
  assert.equal(noValue.stats[0].max, undefined)
  assert.deepEqual(buildOfficialTradeQuery(noValue).query.stats[0].filters[0].value, {
    min: undefined,
    max: undefined,
    option: undefined
  })
})

test('内置目录将真实回复速度减慢文案映射到正向 stat ID 的负数下界', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = {
    category: '生命药剂', rarity: '传奇', name: '卡鲁之血', baseName: '圣化生命药剂',
    modifiers: [{ type: 'unique', text: '回复速度减慢 45%' }]
  }
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'all' })
  const stat = model.stats.find((entry) => entry.id === 'explicit.stat_173226756')
  assert.equal(stat.text, '回复速度减慢 45%')
  assert.deepEqual(stat.values, [-45])
  assert.equal(stat.valueMultiplier, -1)
  assert.equal(stat.min, undefined)
  assert.equal(stat.max, 45)
  assert.deepEqual(buildOfficialTradeQuery(model).query.stats[0].filters.find(({ id }) => id === stat.id).value, {
    min: -45,
    max: undefined,
    option: undefined
  })
})

test('主进程查询选项忽略旧数值范围字段', () => {
  for (const valueRange of ['down10', 'down20', 'unlimited']) {
    assert.equal('valueRange' in sanitizePriceCheckOptions({ valueRange }), false)
  }
})

test('负向 matcher 的符号变换不依赖药剂或中文词语白名单', () => {
  const catalog = {
    items: [],
    pseudoRules: [],
    stats: [{
      key: 'signed-non-flask',
      label: '测试正向官方词条',
      matchers: ['任意反向描述 #'],
      negatedMatchers: ['任意反向描述 #'],
      ids: { explicit: 'explicit.stat_990001' }
    }]
  }
  const model = createPriceCheckModel({
    category: '胸甲', rarity: '稀有', name: '测试装备', baseName: '龙鳞胸甲',
    modifiers: [{ type: 'prefix', text: '任意反向描述 12' }]
  }, catalog, { initialSelection: 'all' })
  assert.equal(model.stats[0].text, '任意反向描述 12')
  assert.deepEqual(model.stats[0].values, [-12])
  assert.equal(model.stats[0].valueMultiplier, -1)
  assert.equal(model.stats[0].min, undefined)
  assert.equal(model.stats[0].max, 12)
  assert.deepEqual(buildOfficialTradeQuery(model).query.stats[0].filters[0].value, {
    min: -12,
    max: undefined,
    option: undefined
  })
})

test('稀有装备按物品原值生成腾讯官方查询 JSON', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const model = createPriceCheckModel({
    category: '胸甲',
    rarity: '稀有',
    name: '风暴之幕',
    baseName: '龙鳞胸甲',
    level: 84,
    quality: 20,
    links: 6,
    isCorrupted: false,
    modifiers: [{ type: 'prefix', name: '健壮的', text: '96 最大生命' }]
  }, catalog)
  const totalLife = model.stats.find((stat) => stat.id === 'pseudo.pseudo_total_life')
  const rawLife = model.stats.find((stat) => stat.id === 'explicit.stat_3299347043')
  assert.equal(totalLife.min, 96)
  assert.equal(model.identity.nameEnabled, false)
  const body = buildOfficialTradeQuery(model)
  assert.equal(body.query.type, undefined)
  assert.equal(body.query.filters.type_filters.filters.category.option, 'armour.chest')
  assert.equal(body.query.status.option, 'available')
  assert.equal(body.query.filters.type_filters.filters.rarity.option, 'nonunique')
  assert.equal(body.query.filters.socket_filters.filters.links.min, 6)
  assert.equal(body.query.filters.misc_filters?.filters.corrupted, undefined)
  assert.equal(body.query.filters.trade_filters, undefined)
  assert.equal(body.query.filters.misc_filters?.filters.quality, undefined)
  assert.equal(body.query.filters.misc_filters?.filters.ilvl, undefined)
  assert.deepEqual(body.query.stats[0].filters.map(({ id }) => id), ['pseudo.pseudo_total_life'])
  assert.equal(totalLife.enabled, true)
  assert.equal(rawLife.enabled, false)
})

test('国服查询保留可交易集合并使用正确的合并挂单过滤器', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const model = createPriceCheckModel({
    category: '胸甲',
    rarity: '稀有',
    name: '测试',
    baseName: '龙鳞胸甲'
  }, catalog)
  const body = buildOfficialTradeQuery(model, { status: 'available', collapseListings: true })
  assert.equal(body.query.status.option, 'available')
  assert.equal(body.query.collapse, undefined)
  assert.equal(body.query.filters.trade_filters.filters.collapse.option, 'true')
  assert.equal(buildOfficialTradeQuery(model, { status: 'instant' }).query.status.option, 'securable')
  assert.equal(buildOfficialTradeQuery(model, { status: 'any' }).query.status.option, 'any')
})

test('普通复制文本也会把显式词缀加入查价模型', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 稀有',
    '胜利之幕',
    '星芒战铠',
    '--------',
    '物品等级: 86',
    '--------',
    '+96 最大生命',
    '+35% 火焰抗性'
  ].join('\n'))
  const model = createPriceCheckModel(item, catalog)
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_3299347043'))
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_3372524247'))
  assert.ok(model.stats.some((stat) => stat.id === 'pseudo.pseudo_total_life'))
  assert.ok(model.stats.some((stat) => stat.id === 'pseudo.pseudo_total_elemental_resistance'))
})

test('普通白弓不会把分隔线后的物品类别误解析成底材', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 弓',
    '稀 有 度: 普通',
    '短弓',
    '--------',
    '弓',
    '物理伤害: 6-16',
    '攻击暴击率: 5.00%',
    '每秒攻击次数: 1.50',
    '--------',
    '需求:',
    '等级: 5',
    '敏捷: 26',
    '--------',
    '插槽: G-G-G-G-G-G',
    '--------',
    '物品等级: 50',
    '--------',
    '出售获得通货:非绑定'
  ].join('\n'))
  assert.equal(item.name, '短弓')
  assert.equal(item.baseName, '')
  const model = createPriceCheckModel(item, catalog)
  assert.equal(model.identity.type, '短弓')
  assert.equal(buildOfficialTradeQuery(model).query.type, '短弓')
})

test('魔法药剂从完整名称恢复官方底材后生成查询', () => {
  const item = parseItemInfo([
    '物品类别: 魔力药剂',
    '稀 有 度: 魔法',
    '预兆的自由之不朽魔力药剂',
    '--------',
    '5 秒内回复 2324 (augmented) 魔力',
    '每次使用会从 42 充能次数中消耗 8 次',
    '目前有 0 充能次数',
    '--------',
    '需求:',
    '等级: 60',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 前缀属性 "预兆的" (等阶：1) — 魔力 }',
    '回复量提高 66%',
    '魔力回复会在效果结束时立即开始 — 数值不可调整',
    '{ 后缀属性 "自由之" (等阶：2) — 攻击, 施法 }',
    '缓速时使用可以在接下来 12(12-14) 秒免疫缓速',
    '瘫痪时使用可以在接下来 13(12-14) 秒免疫瘫痪',
    '--------',
    '点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。',
    '--------',
    '出售获得通货:非绑定'
  ].join('\n'))
  const catalog = {
    items: [
      { name: '魔力药剂', baseType: '魔力药剂', unique: false },
      { name: '不朽魔力药剂', baseType: '不朽魔力药剂', unique: false }
    ],
    stats: [
      {
        key: 'flask-recovery',
        label: '回复量提高',
        matchers: ['回复量提高 #%'],
        ids: { explicit: 'explicit.stat_700317374' }
      },
      {
        key: 'flask-instant-mana',
        label: '魔力回复会在效果结束时立即开始',
        matchers: ['魔力回复会在效果结束时立即开始'],
        ids: { explicit: 'explicit.stat_4204954479' }
      },
      {
        key: 'flask-hinder-immunity',
        label: '缓速免疫',
        matchers: ['缓速时使用可以在接下来 # 秒免疫缓速'],
        ids: { explicit: 'explicit.stat_4003593289' }
      },
      {
        key: 'flask-maim-immunity',
        label: '瘫痪免疫',
        matchers: ['瘫痪时使用可以在接下来 # 秒免疫瘫痪'],
        ids: { explicit: 'explicit.stat_4232582040' }
      }
    ]
  }

  assert.equal(item.name, '预兆的自由之不朽魔力药剂')
  assert.equal(item.baseName, '')
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
  assert.equal(model.item.baseType, '不朽魔力药剂')
  assert.equal(model.identity.type, '不朽魔力药剂')
  assert.equal(buildOfficialTradeQuery(model).query.type, '不朽魔力药剂')
  assert.deepEqual(model.stats.map(({ id, values, enabled }) => ({ id, values, enabled })), [
    { id: 'explicit.stat_700317374', values: [66], enabled: false },
    { id: 'explicit.stat_4204954479', values: [], enabled: false },
    { id: 'explicit.stat_4003593289', values: [12], enabled: false },
    { id: 'explicit.stat_4232582040', values: [13], enabled: false }
  ])
  assert.deepEqual(model.unknownStats, [])
  assert.deepEqual(buildOfficialTradeQuery(model).query.stats[0].filters, [])

  model.stats[2].enabled = true
  const selectedFilters = buildOfficialTradeQuery(model).query.stats[0].filters
  assert.equal(selectedFilters.length, 1)
  assert.equal(selectedFilters[0].id, 'explicit.stat_4003593289')
  assert.equal(selectedFilters[0].value.min, 12)

  // 同类魔力药剂词缀附带 — 数值不可估量 / — 无法使用的值 / - Unscalable Value 时均与 — 数值不可调整一致解析
  for (const suffix of [' — 数值不可估量', ' — 數值不可估量', ' — 无法使用的值', ' - 数值不可估量', ' - Unscalable Value']) {
    const variantItem = parseItemInfo([
      '物品类别: 魔力药剂',
      '稀 有 度: 魔法',
      '预兆的自由之不朽魔力药剂',
      '--------',
      '物品等级: 85',
      '--------',
      '{ 前缀属性 "预兆的" (等阶：1) — 魔力 }',
      '回复量提高 66%',
      `魔力回复会在效果结束时立即开始${suffix}`
    ].join('\n'))
    const variantModel = createPriceCheckModel(variantItem, catalog, { initialSelection: 'none' })
    assert.deepEqual(variantModel.unknownStats, [], `不应产生未识别词缀: ${suffix}`)
    assert.deepEqual(
      variantModel.stats.map(({ id }) => id),
      ['explicit.stat_700317374', 'explicit.stat_4204954479'],
      `应准确解析魔力回复词缀: ${suffix}`
    )
  }
})

test('目录底材补全选择最长后缀且无法匹配时保留原身份', () => {
  const catalog = {
    items: [
      { name: '魔力药剂', baseType: '魔力药剂', unique: false },
      { name: '不朽魔力药剂', baseType: '不朽魔力药剂', unique: false },
      { name: '同名传奇', baseType: '不朽魔力药剂', unique: true }
    ],
    stats: []
  }
  const matched = createPriceCheckModel({
    category: '魔力药剂',
    rarity: '魔法',
    name: '预兆的自由之不朽魔力药剂',
    baseName: ''
  }, catalog)
  const unmatched = createPriceCheckModel({
    category: '魔力药剂',
    rarity: '魔法',
    name: '未知实验药剂',
    baseName: ''
  }, catalog)

  assert.equal(matched.identity.type, '不朽魔力药剂')
  assert.equal(unmatched.identity.type, '未知实验药剂')
})

test('多行词缀优先使用完整复合 matcher，仅在失败时逐行回退', () => {
  const model = createPriceCheckModel({
    category: '测试装备',
    rarity: '稀有',
    name: '测试物品',
    baseName: '测试底材',
    modifiers: [{
      type: 'prefix',
      name: '复合词缀',
      tier: 3,
      lines: ['效果甲 10', '效果乙 20'],
      text: '效果甲 10\n效果乙 20'
    }]
  }, {
    items: [],
    stats: [
      {
        key: 'compound',
        label: '复合效果',
        matchers: ['效果甲 # 效果乙 #'],
        ids: { explicit: 'explicit.stat_100001' }
      },
      {
        key: 'single-a',
        label: '效果甲',
        matchers: ['效果甲 #'],
        ids: { explicit: 'explicit.stat_100002' }
      }
    ]
  }, { initialSelection: 'none' })

  assert.deepEqual(model.stats.map(({ id, values }) => ({ id, values })), [{
    id: 'explicit.stat_100001',
    values: [10, 20]
  }])
  assert.deepEqual(model.unknownStats, [])
})

test('宝石等级和品质按高价值阈值自动预选并支持按开关写入官方 misc filters', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const lowGem = createPriceCheckModel(parseItemInfo([
    '物品类别: 技能宝石',
    '稀 有 度: 宝石',
    '火球',
    '--------',
    '等级: 12',
    '品质: +10%'
  ].join('\n')), catalog)
  assert.equal(lowGem.properties.find((property) => property.id === 'misc.gemLevel').enabled, false)
  assert.equal(lowGem.properties.find((property) => property.id === 'misc.quality').enabled, false)
  assert.equal(buildOfficialTradeQuery(lowGem).query.filters.misc_filters, undefined)

  const item = parseItemInfo([
    '物品类别: 技能宝石',
    '稀 有 度: 宝石',
    '火球',
    '--------',
    '等级: 20',
    '品质: +20%'
  ].join('\n'))
  const model = createPriceCheckModel(item, catalog)
  assert.equal(model.item.gemLevel, 20)
  const gemLevel = model.properties.find((property) => property.id === 'misc.gemLevel')
  const quality = model.properties.find((property) => property.id === 'misc.quality')
  assert.equal(gemLevel.enabled, true)
  assert.equal(quality.enabled, true)

  gemLevel.enabled = true
  quality.enabled = false
  let body = buildOfficialTradeQuery(model)
  assert.deepEqual(body.query.filters.misc_filters.filters.gem_level, { min: 20 })
  assert.equal(body.query.filters.misc_filters.filters.quality, undefined)

  gemLevel.enabled = false
  quality.enabled = true
  body = buildOfficialTradeQuery(model)
  assert.equal(body.query.filters.misc_filters.filters.gem_level, undefined)
  assert.deepEqual(body.query.filters.misc_filters.filters.quality, { min: 20 })
})

test('未选中的连接数、药剂品质和 exact 物等不会形成隐藏筛选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const armour = createPriceCheckModel({
    category: '胸甲',
    rarity: '稀有',
    name: '恶行 幽影',
    baseName: '暮光法衣',
    level: 86,
    quality: 20,
    links: 6,
    modifiers: []
  }, catalog, { initialSelection: 'none' })
  const links = armour.properties.find((property) => property.id === 'socket.links')
  const itemLevel = armour.properties.find((property) => property.id === 'misc.itemLevel')
  assert.equal(links.enabled, false)
  assert.equal(itemLevel.enabled, false)
  let body = buildOfficialTradeQuery(armour, { exact: true })
  assert.equal(body.query.filters.socket_filters, undefined)
  assert.equal(body.query.filters.misc_filters, undefined)

  links.enabled = true
  body = buildOfficialTradeQuery(armour)
  assert.deepEqual(body.query.filters.socket_filters.filters.links, { min: 6 })

  links.enabled = false
  itemLevel.enabled = true
  body = buildOfficialTradeQuery(armour, { exact: true })
  assert.deepEqual(body.query.filters.misc_filters.filters.ilvl, { min: 86 })
  assert.equal(body.query.filters.socket_filters, undefined)

  const flask = createPriceCheckModel({
    category: '功能药剂',
    rarity: '魔法',
    name: '测试药剂',
    baseName: '石英药剂',
    quality: 30,
    modifiers: []
  }, catalog, { initialSelection: 'none' })
  const flaskQuality = flask.properties.find((property) => property.id === 'misc.quality')
  assert.equal(flaskQuality.enabled, false)
  assert.equal(buildOfficialTradeQuery(flask).query.filters.misc_filters, undefined)
  flaskQuality.enabled = true
  assert.deepEqual(
    buildOfficialTradeQuery(flask).query.filters.misc_filters.filters.quality,
    { min: 30 }
  )
})

test('地图阶级仅在用户选中属性后使用 Awakened PoE Trade 的 map_filters 分组', () => {
  const body = buildOfficialTradeQuery({
    item: {
      category: '地图',
      rarity: '稀有',
      name: '测试地图',
      baseType: '赤红山地',
      mapTier: 16,
      corrupted: false
    },
    identity: { name: '', type: '赤红山地' },
    properties: [{ id: 'map.tier', label: '地图阶级', value: 16, enabled: true, min: 16, max: 16 }],
    stats: []
  })
  assert.deepEqual(body.query.filters.map_filters.filters.map_tier, { min: 16, max: 16 })
  assert.equal(body.query.filters.misc_filters?.filters?.map_tier, undefined)
})

test('腾讯官方 stat 元数据构建完整运行时目录', async () => {
  const { catalog: bundled } = await loadTradeCatalog(catalogPath)
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: `explicit.stat_${100000 + index}`,
    text: index === 0 ? '攻击速度提高 #%' : `测试官方词缀 ${index} +#`,
    type: 'explicit'
  }))
  const { catalog, status } = createOfficialTradeCatalog(bundled, {
    result: [
      { id: 'explicit', entries },
      { id: 'pseudo', entries: [{ id: 'pseudo.lake_62572', text: '裂隙镜像 (难度 #)', type: 'pseudo' }] }
    ]
  }, Date.parse('2026-07-29T01:00:00Z'), {
    result: [{
      id: 'accessory',
      entries: [
        { name: '传奇甲', type: '星空珠宝', flags: { unique: true } },
        { name: '传奇乙', type: '星空珠宝', flags: { unique: true } },
        { name: '', type: '普通底材', flags: { unique: false } }
      ]
    }]
  })
  assert.equal(status.provider, 'official')
  assert.equal(status.degraded, false)
  assert.equal(status.coverage.silentDropped, 0)
  assert.equal(status.coverage.valid, 102)
  assert.ok(status.counts.stats >= 101)
  const match = matchCatalogStat(catalog, '攻击速度提高 17%', 'explicit')
  assert.equal(match.id, 'explicit.stat_100000')
  assert.deepEqual(match.values, [17])
  assert.equal(matchCatalogStat(catalog, '裂隙镜像 (难度 12)', 'pseudo').id, 'pseudo.lake_62572')
  assert.equal(catalog.itemCoverage, 'all')
  assert.deepEqual(catalog.items.map(({ name, baseType, unique }) => ({ name, baseType, unique })), [
    { name: '传奇甲', baseType: '星空珠宝', unique: true },
    { name: '传奇乙', baseType: '星空珠宝', unique: true },
    { name: '普通底材', baseType: '普通底材', unique: false }
  ])
})

test('官方目录保留同文案同类型的全部 stat ID 并暴露歧义候选', async () => {
  const { catalog: bundled } = await loadTradeCatalog(catalogPath)
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: `explicit.stat_${200000 + index}`,
    text: `测试唯一词缀 ${index} +#`,
    type: 'explicit'
  }))
  entries.push(
    { id: 'explicit.stat_900001', text: '# 测试歧义词缀', type: 'explicit' },
    { id: 'explicit.stat_900002', text: '# 测试歧义词缀', type: 'explicit' }
  )

  const { catalog } = createOfficialTradeCatalog(bundled, {
    result: [{ id: 'explicit', entries }]
  })
  const resolution = resolveCatalogStat(catalog, '12 测试歧义词缀', 'explicit')

  assert.deepEqual(resolution.candidates.map((candidate) => candidate.id), [
    'explicit.stat_900001',
    'explicit.stat_900002'
  ])
  assert.equal(resolution.match, null)
  assert.equal(matchCatalogStat(catalog, '12 测试歧义词缀', 'explicit'), null)
})

test('国服运行时目录刷新重建官方等价组', async () => {
  const { catalog: bundled } = await loadTradeCatalog(catalogPath)
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: `explicit.stat_${500000 + index}`,
    text: `测试刷新词缀 ${index} +#`,
    type: 'explicit'
  }))
  entries.push(
    { id: 'explicit.stat_990001', text: '# 测试刷新等价', type: 'explicit' },
    { id: 'explicit.stat_990002', text: '# 测试刷新等价', type: 'explicit' }
  )
  const payload = { result: [{ id: 'explicit', entries }] }

  const { catalog, status } = createCnOfficialTradeCatalog(bundled, payload)
  const resolution = resolveCatalogStat(catalog, '12 测试刷新等价', 'explicit')

  assert.equal(catalog.provider, 'poe-cn')
  assert.equal(status.counts.equivalenceGroups, 1)
  assert.equal(catalog.statEquivalenceGroups.length, 1)
  assert.deepEqual(resolution.match.queryVariants.map((variant) => variant.id), [
    'explicit.stat_990001',
    'explicit.stat_990002'
  ])
})

test('官方 local 标记生成游戏剪贴板别名且丢弃旧翻译控制符', async () => {
  const { catalog: bundled } = await loadTradeCatalog(catalogPath)
  const baseCatalog = structuredClone(bundled)
  baseCatalog.stats[0].matchers.push('<AT3>损坏的旧翻译}}')
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: `explicit.stat_${300000 + index}`,
    text: index === 0 ? '测试局部效果 #%' : `测试区域词缀 ${index} +#`,
    type: 'explicit'
  }))
  entries.push({ id: 'explicit.stat_300000', text: '测试局部效果 #% (区域)', type: 'explicit' })

  const { catalog } = createOfficialTradeCatalog(baseCatalog, {
    result: [{ id: 'explicit', entries }]
  })
  const local = catalog.stats.find((entry) => entry.ids.explicit === 'explicit.stat_300000')
  assert.equal(local.local, true)
  assert.ok(local.matchers.includes('测试局部效果 #% (区域)'))
  assert.ok(local.matchers.includes('测试局部效果 #%'))
  assert.equal(matchCatalogStat(catalog, '测试局部效果 17%', 'explicit').id, 'explicit.stat_300000')
  assert.ok(catalog.stats.every((entry) => entry.matchers.every((matcher) => !/<[A-Z]{2}\d+>|}}/.test(matcher))))
})

test('官方目录出现旧翻译控制符词缀时跳过该条而不是让整个刷新失败', async () => {
  const { catalog: bundled } = await loadTradeCatalog(catalogPath)
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: `explicit.stat_${400000 + index}`,
    text: index === 0 ? '<AT3>损坏的旧翻译}}' : `测试跳过词缀 ${index} +#`,
    type: 'explicit'
  }))
  const { catalog, status } = createOfficialTradeCatalog(bundled, {
    result: [{ id: 'explicit', entries }]
  })
  assert.ok(catalog.stats.every((entry) => entry.matchers.length > 0))
  assert.equal(status.coverage.silentDropped, 0)
  assert.equal(status.coverage.filteredMatchers, 1)
})

test('当前游戏描述目录只按现存官方 ID 补充简中剪贴板 matcher', () => {
  const catalog = {
    schemaVersion: 2,
    game: 'poe1',
    locale: 'zh-CN',
    gameVersion: '3.29',
    generatedAt: '2026-08-11T00:00:00.000Z',
    sources: [],
    items: [],
    stats: [{
      key: 'official-explicit-stat-123',
      label: '官方显示文案',
      matchers: ['+# 官方显示文案'],
      ids: { explicit: 'explicit.stat_123' },
      availability: 'both'
    }]
  }
  const result = mergeClipboardStatMatchers(catalog, [
    { text: '玩家 #% 全部最大抗性', tradeIds: ['explicit.stat_123'], negate: true },
    { text: '已移除词缀 #', tradeIds: ['explicit.stat_999'] },
    { text: '<AT3>损坏描述}}', tradeIds: ['explicit.stat_123'] }
  ], (text) => text.replace('全部最大抗性', '所有抗性上限'))

  assert.equal(result.audit.definitions, 3)
  assert.equal(result.audit.linked, 1)
  assert.equal(result.audit.aliasesAdded, 1)
  assert.equal(result.audit.missingOfficialIds, 1)
  assert.ok(result.catalog.stats[0].matchers.includes('玩家 #% 所有抗性上限'))
  assert.deepEqual(result.catalog.stats[0].negatedMatchers, ['玩家 #% 所有抗性上限'])
  assert.ok(!result.catalog.stats[0].matchers.some((matcher) => matcher.includes('<AT3>')))
  assert.ok(result.catalog.sources.some((source) => source.includes('Sidekick')))
})

test('固定上游按 matcher 顺序恢复遗留简中别名的负向符号', () => {
  const base = {
    schemaVersion: 4,
    game: 'poe1',
    locale: 'zh-CN',
    gameVersion: '3.29',
    generatedAt: '2026-08-20T00:00:00.000Z',
    sources: [],
    items: [],
    pseudoRuleVersion: 'test',
    pseudoRuleSource: { commit: 'test', file: 'test' },
    pseudoRules: [],
    stats: [{
      key: 'recovery',
      label: '恢复率',
      matchers: ['简中正向 #%', '#% increased Recovery rate', '简中负向 #%'],
      ids: { explicit: 'explicit.stat_173226756' }
    }]
  }
  const clipboard = [
    { text: '繁中正向 #%', tradeIds: ['explicit.stat_173226756'] },
    { text: '繁中负向 #%', negate: true, tradeIds: ['explicit.stat_173226756'] }
  ]
  const stable = [{
    ref: '#% increased Recovery rate',
    matchers: [
      { string: '#% increased Recovery rate' },
      { string: '#% reduced Recovery rate', negate: true }
    ],
    trade: { ids: { explicit: ['explicit.stat_173226756'] } }
  }]
  const bridged = mergeClipboardStatMatchers(base, clipboard).catalog
  const referenced = attachStableStatRefs(bridged, stable).catalog
  const result = reconcileLocalizedMatcherNegation(referenced, stable, clipboard)
  assert.deepEqual(result.catalog.stats[0].negatedMatchers, [
    '繁中负向 #%',
    '#% reduced Recovery rate',
    '简中负向 #%'
  ])
  assert.deepEqual(result.audit, { aligned: 1, aliasesRecovered: 1, skipped: 0 })
})

test('词缀映射严格使用真实类型且不会回退到 explicit', () => {
  const catalog = {
    stats: [{
      key: 'explicit-only',
      label: '仅显式',
      matchers: ['# 测试类型'],
      ids: { explicit: 'explicit.stat_910001' }
    }]
  }

  assert.equal(matchCatalogStat(catalog, '8 测试类型', 'implicit'), null)
  assert.equal(resolveCatalogStat(catalog, '8 测试类型', 'implicit').reason, 'type-mismatch')
})

test('词缀映射使用物品类别消除同文案歧义并保留固定数字', () => {
  const catalog = {
    stats: [
      {
        key: 'weapon-gain',
        label: '武器充能',
        matchers: ['每 4 秒获得 # 充能'],
        ids: { explicit: 'explicit.stat_920001' },
        categories: ['单手剑']
      },
      {
        key: 'armour-gain',
        label: '护甲充能',
        matchers: ['每 4 秒获得 # 充能'],
        ids: { explicit: 'explicit.stat_920002' },
        categories: ['胸甲']
      }
    ]
  }

  const match = matchCatalogStat(catalog, '每 4 秒获得 12 充能', 'explicit', { category: '胸甲' })
  assert.equal(match.id, 'explicit.stat_920002')
  assert.deepEqual(match.values, [12])
})

test('同文案 local 与全局 stat 按底材属性自动选择而不要求用户判断', () => {
  const catalog = {
    stats: [
      {
        key: 'local-speed', label: '攻击速度（局部）', matchers: ['攻击速度加快 #%'],
        ids: { explicit: 'explicit.stat_920101' }, local: true
      },
      {
        key: 'global-speed', label: '攻击速度（全局）', matchers: ['攻击速度加快 #%'],
        ids: { explicit: 'explicit.stat_920102' }, local: false
      }
    ]
  }

  assert.equal(resolveCatalogStat(catalog, '攻击速度加快 12%', 'explicit', {
    category: '弓', localItem: true
  }).match.id, 'explicit.stat_920101')
  assert.equal(resolveCatalogStat(catalog, '攻击速度加快 12%', 'explicit', {
    category: '戒指', localItem: false
  }).match.id, 'explicit.stat_920102')
})

test('目录 resolver 使用词缀名称和标签确定候选', () => {
  const catalog = {
    stats: [
      {
        key: 'attack-resolver', label: '攻击候选', matchers: ['# 测试元数据'],
        ids: { explicit: 'explicit.stat_925001' }, resolver: { tagsAny: ['攻击'], modifierNames: ['进攻的'] }
      },
      {
        key: 'caster-resolver', label: '法术候选', matchers: ['# 测试元数据'],
        ids: { explicit: 'explicit.stat_925002' }, resolver: { tagsAny: ['法术'], modifierNames: ['施法的'] }
      }
    ]
  }
  const match = matchCatalogStat(catalog, '9 测试元数据', 'explicit', { name: '施法的', tags: ['法术'] })
  assert.equal(match.id, 'explicit.stat_925002')
})

test('同类型同 stat 的多条词缀聚合数值且保留来源', () => {
  const model = createPriceCheckModel({
    category: '胸甲',
    rarity: '稀有',
    name: '测试物品',
    baseName: '测试胸甲',
    modifiers: [
      { type: 'prefix', name: '来源甲', text: '10 测试聚合' },
      { type: 'prefix', name: '来源乙', text: '20 测试聚合' }
    ]
  }, {
    items: [],
    stats: [{
      key: 'aggregate',
      label: '测试聚合',
      matchers: ['# 测试聚合'],
      ids: { explicit: 'explicit.stat_930001' },
      merge: 'sum'
    }]
  }, { initialSelection: 'none' })

  assert.equal(model.stats.length, 1)
  assert.deepEqual(model.stats[0].values, [30])
  assert.deepEqual(model.stats[0].sources.map((source) => source.text), ['10 测试聚合', '20 测试聚合'])
})

test('max 合并规则取多条来源的最大值而不是相加', () => {
  const model = createPriceCheckModel({
    category: '胸甲', rarity: '稀有', name: '测试物品', baseName: '测试胸甲',
    modifiers: [
      { type: 'prefix', text: '10 测试最大值' },
      { type: 'prefix', text: '20 测试最大值' }
    ]
  }, {
    items: [],
    stats: [{ key: 'maximum', label: '测试最大值', matchers: ['# 测试最大值'], ids: { explicit: 'explicit.stat_935001' }, merge: 'max' }]
  }, { initialSelection: 'none' })
  assert.deepEqual(model.stats[0].values, [20])
})

test('无法自动消歧的国服词缀保留可选择候选', () => {
  const model = createPriceCheckModel({
    category: '珠宝',
    rarity: '稀有',
    name: '测试珠宝',
    baseName: '钴蓝珠宝',
    modifiers: [{ type: 'suffix', name: '歧义词缀', text: '15 测试候选' }]
  }, {
    items: [],
    stats: [
      { key: 'candidate-a', label: '候选甲', matchers: ['# 测试候选'], ids: { explicit: 'explicit.stat_940001' } },
      { key: 'candidate-b', label: '候选乙', matchers: ['# 测试候选'], ids: { explicit: 'explicit.stat_940002' } }
    ]
  }, { initialSelection: 'none' })

  assert.equal(model.stats.length, 0)
  assert.equal(model.unknownStats.length, 1)
  assert.deepEqual(model.unknownStats[0].candidates.map((candidate) => candidate.id), [
    'explicit.stat_940001',
    'explicit.stat_940002'
  ])
})

test('价格补丁尾标不会污染正式物品名称与传奇身份查询', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const fixtures = [
    ['活木之刃[5c]', '活木之刃', '艾兹麦巨剑'],
    ['深海魔甲[50C]', '深海魔甲', '金耀之铠'],
    ['寻宝者的心眼[1c]', '寻宝者的心眼', '黑曜护身符'],
    ['测试复合价签[1d50c]', '测试复合价签', '黑曜护身符'],
    ['正式名称[复制品]', '正式名称', '黑曜护身符']
  ]
  for (const [copiedName, expectedName, baseType] of fixtures) {
    const item = parseItemInfo(`物品类别: 项链\n稀 有 度: 传奇\n${copiedName}\n${baseType}\n--------\n物品等级: 85`)
    assert.equal(item.name, expectedName)
    const query = buildOfficialTradeQuery(createPriceCheckModel(item, catalog)).query
    assert.equal(query.name, expectedName)
    assert.equal(query.type, baseType)
  }
})

test('真实歧义词缀默认跳过且只能通过当前主进程候选重新查询', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const queries = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async (_league, query) => {
        queries.push(structuredClone(query))
        return { id: `candidate-${queries.length}`, total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const first = await service.check({
    league: 'S30赛季',
    text: `物品类别: 项链
稀 有 度: 传奇
寻宝者的心眼[1c]
黑曜护身符
--------
物品等级: 73
--------
{ 传奇属性 }
免疫晕眩`
  })

  assert.equal(first.model.identity.name, '寻宝者的心眼')
  const unknown = first.model.unknownStats.find((entry) => entry.text === '免疫晕眩')
  assert.deepEqual(unknown.candidates.map((candidate) => candidate.id), [
    'explicit.stat_1694106311',
    'explicit.stat_4262448838'
  ])
  assert.deepEqual(queries[0].query.stats[0].filters, [])
  await assert.rejects(
    service.resolveStatCandidate(unknown.key, 'explicit.stat_999999999'),
    /词缀候选无效或已过期/
  )

  const selected = await service.resolveStatCandidate(unknown.key, 'explicit.stat_1694106311')
  assert.deepEqual(selected.model.unknownStats, [])
  assert.deepEqual(queries[1].query.stats[0].filters.map((filter) => filter.id), ['explicit.stat_1694106311'])
})

test('resolveStatCandidate 候选与已解析同 id 词缀合并数值而不是重复查询', async () => {
  const catalog = {
    items: [],
    stats: [
      { key: 'merge-target', label: '测试聚合候选', matchers: ['# 测试聚合候选'], ids: { explicit: 'explicit.stat_942001' }, merge: 'sum' },
      { key: 'ambiguous-a', label: '候选甲', matchers: ['测试歧义负向 #'], negatedMatchers: ['测试歧义负向 #'], ids: { explicit: 'explicit.stat_942001' } },
      { key: 'ambiguous-b', label: '候选乙', matchers: ['测试歧义负向 #'], negatedMatchers: ['测试歧义负向 #'], ids: { explicit: 'explicit.stat_942002' } }
    ]
  }
  const queries = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async (_league, query) => {
        queries.push(structuredClone(query))
        return { id: `candidate-${queries.length}`, total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: { provider: 'test', counts: { stats: catalog.stats.length, items: 0, currencies: 0 } },
    overlay: { create: () => {}, update: () => {}, close: () => {} },
    shell: { openExternal: async () => {} },
    captureClipboard: async () => ({ ok: false })
  })
  service.updateRuntime({ enabled: true })
  const first = await service.check({
    league: 'S30赛季',
    text: `物品类别: 项链
稀 有 度: 稀有
测试聚合项链
黑曜护身符
--------
物品等级: 73
--------
{ 前缀属性 "聚合的" (等阶：1) }
5 测试聚合候选
测试歧义负向 10`
  })

  assert.deepEqual(first.model.stats.find((stat) => stat.id === 'explicit.stat_942001').values, [5])
  const unknown = first.model.unknownStats[0]
  assert.deepEqual(unknown.candidates.map((candidate) => candidate.id), ['explicit.stat_942001', 'explicit.stat_942002'])
  assert.ok(unknown.candidates.every((candidate) => candidate.valueMultiplier === -1))

  const selected = await service.resolveStatCandidate(unknown.key, 'explicit.stat_942001')
  const merged = selected.model.stats.filter((stat) => stat.id === 'explicit.stat_942001')
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].values, [-5])
  assert.equal(merged[0].valueMultiplier, -1)
  assert.equal(merged[0].min, undefined)
  assert.equal(merged[0].max, 5)
  assert.equal(merged[0].sources.length, 2)
  assert.equal(merged[0].sources.at(-1).valueMultiplier, -1)
  const filters = queries[1].query.stats[0].filters.filter((filter) => filter.id === 'explicit.stat_942001')
  assert.equal(filters.length, 1)
  assert.equal(filters[0].value.min, -5)
  assert.equal(filters[0].value.max, undefined)
})

test('用户提供的药剂与三件传奇歧义文案均保留合法官方候选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const fixtures = [
    {
      text: `物品类别: 魔力药剂
稀 有 度: 魔法
沸腾的圣语魔力药剂
--------
物品等级: 36
--------
{ 前缀属性 "沸腾的" (等阶：1) }
回复量降低 66%
立即回复`,
      name: '沸腾的圣语魔力药剂', identityName: '', type: '圣语魔力药剂', effect: '立即回复',
      ids: ['explicit.stat_1526933524', 'explicit.stat_2503377690']
    },
    {
      text: `物品类别: 双手剑
稀 有 度: 传奇
活木之刃[5c]
艾兹麦巨剑
--------
物品等级: 86
--------
{ 传奇属性 — 混沌, 异常状态 }
不会中毒`,
      name: '活木之刃', identityName: '活木之刃', type: '艾兹麦巨剑', effect: '不会中毒',
      ids: ['explicit.stat_3835551335', 'explicit.stat_4053951709']
    },
    {
      text: `物品类别: 胸甲
稀 有 度: 传奇
深海魔甲[50c]
金耀之铠
--------
物品等级: 85
--------
{ 传奇属性 — 物理, 攻击, 异常状态 }
免疫流血`,
      name: '深海魔甲', identityName: '深海魔甲', type: '金耀之铠', effect: '免疫流血',
      ids: ['explicit.stat_1618589784', 'explicit.stat_1901158930']
    },
    {
      text: `物品类别: 项链
稀 有 度: 传奇
寻宝者的心眼[1c]
黑曜护身符
--------
物品等级: 73
--------
{ 传奇属性 }
免疫晕眩`,
      name: '寻宝者的心眼', identityName: '寻宝者的心眼', type: '黑曜护身符', effect: '免疫晕眩',
      ids: ['explicit.stat_1694106311', 'explicit.stat_4262448838']
    }
  ]

  for (const fixture of fixtures) {
    const model = createPriceCheckModel(parseItemInfo(fixture.text), catalog, { initialSelection: 'auto' })
    assert.equal(model.item.name, fixture.name)
    assert.equal(model.identity.name, fixture.identityName)
    assert.equal(model.identity.type, fixture.type)
    assert.equal(model.identity.nameEnabled, true)
    assert.ok(model.identity.category)
    assert.ok(model.identity.categoryLabel)
    const unknown = model.unknownStats.find((entry) => entry.text === fixture.effect)
    assert.deepEqual(unknown?.candidates.map((candidate) => candidate.id), fixture.ids, fixture.effect)
    assert.ok(buildOfficialTradeQuery(model).query.type, fixture.name)
  }
})

test('传奇说明仅在完整物品快照确认后排除，真实未知属性与无覆盖物品仍保留', () => {
  const coveredItem = {
    name: '测试传奇',
    baseType: '测试戒指',
    unique: true,
    uniqueSnapshotCovered: true,
    uniqueModifierMatchers: ['真实未知属性 #']
  }
  const item = (text) => ({
    category: '戒指',
    rarity: '传奇',
    name: '测试传奇',
    baseName: '测试戒指',
    modifiers: [{ type: 'unique', text }]
  })
  const coveredCatalog = { items: [coveredItem], stats: [], pseudoRules: [] }

  const realUnknown = createPriceCheckModel(item('真实未知属性 12 — 数值不可调整'), coveredCatalog)
  assert.equal(realUnknown.unknownStats[0].text, '真实未知属性 12 — 数值不可调整')

  const standaloneRealUnknown = createPriceCheckModel({
    ...item('真实未知属性 12 — 数值不可调整'),
    modifiers: [{ type: 'explicit', text: '真实未知属性 12 — 数值不可调整' }]
  }, coveredCatalog)
  assert.equal(standaloneRealUnknown.unknownStats[0].text, '真实未知属性 12 — 数值不可调整')

  const description = createPriceCheckModel(item('这是一条传奇说明'), coveredCatalog)
  assert.deepEqual(description.stats, [])
  assert.deepEqual(description.unknownStats, [])

  const uncovered = createPriceCheckModel(item('这是一条传奇说明'), {
    items: [{ name: '测试传奇', baseType: '测试戒指', unique: true, legacy: true }],
    stats: [],
    pseudoRules: []
  })
  assert.equal(uncovered.unknownStats[0].text, '这是一条传奇说明')

  const uncoveredStandalone = createPriceCheckModel({
    ...item('这是一条传奇说明'),
    modifiers: [{ type: 'explicit', text: '这是一条传奇说明' }]
  }, {
    items: [{ name: '测试传奇', baseType: '测试戒指', unique: true, legacy: true }],
    stats: [],
    pseudoRules: []
  })
  assert.equal(uncoveredStandalone.unknownStats[0].text, '这是一条传奇说明')
})

test('完整传奇快照不会过滤官方可映射或存在合法候选的属性', () => {
  const baseItem = {
    category: '戒指',
    rarity: '传奇',
    name: '测试传奇',
    baseName: '测试戒指',
    modifiers: [{ type: 'explicit', text: '官方属性 12' }]
  }
  const itemEntry = {
    name: '测试传奇', baseType: '测试戒指', unique: true,
    uniqueSnapshotCovered: true, uniqueModifierMatchers: []
  }
  const resolved = createPriceCheckModel(baseItem, {
    items: [itemEntry],
    stats: [{ key: 'official', label: '官方属性', matchers: ['官方属性 #'], ids: { explicit: 'explicit.stat_950001' } }],
    pseudoRules: []
  })
  assert.equal(resolved.stats[0].id, 'explicit.stat_950001')

  const ambiguous = createPriceCheckModel(baseItem, {
    items: [itemEntry],
    stats: [
      { key: 'candidate-a', label: '候选甲', matchers: ['官方属性 #'], ids: { explicit: 'explicit.stat_950002' } },
      { key: 'candidate-b', label: '候选乙', matchers: ['官方属性 #'], ids: { explicit: 'explicit.stat_950003' } }
    ],
    pseudoRules: []
  })
  assert.deepEqual(ambiguous.unknownStats[0].candidates.map(({ id }) => id), [
    'explicit.stat_950002',
    'explicit.stat_950003'
  ])
})

test('意志交锋排除独立分隔段中的说明文字、保留官方头盔大类并支持取消名称', async () => {
  const [{ catalog }, { catalog: uniqueCatalog }] = await Promise.all([
    loadTradeCatalog(catalogPath),
    loadUniqueItemCatalog()
  ])
  catalog.items = enrichOfficialItemsWithImages(catalog.items, uniqueCatalog)
  const item = parseItemInfo(`物品类别: 头盔
稀 有 度: 传奇
意志交锋
黄金之面
--------
闪避值: 474 (augmented)
能量护盾: 101 (augmented)
--------
需求:
等级: 35
敏捷: 40 (unmet)
智慧: 40
--------
插槽: B
--------
物品等级: 85
--------
{ 传奇属性 — 防御, 闪避值, 能量护盾 }
该装备的闪避与能量护盾提高 360(350-400)%
{ 传奇属性 }
法术伤害格挡率按照每个暴击球 +5%
{ 传奇属性 — 伤害, 元素 }
每个暴击球使元素伤害提高 4(3-5)%
{ 传奇属性 }
若你近期内没有失去暴击球，则每秒获得一个暴击球 — 数值不可调整
{ 传奇属性 }
你格挡时失去所有暴击球 — 数值不可调整
--------
获取信息要假装自己已经知道了信息。
--------
出售获得通货:非绑定`)
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
  const realTexts = model.stats.filter((stat) => stat.type === 'explicit').map((stat) => stat.text)
  assert.equal(realTexts.length, 5)
  assert.deepEqual(model.unknownStats, [])
  assert.equal(JSON.stringify(model).includes('获取信息要假装自己已经知道了信息'), false)
  assert.deepEqual(model.identity, {
    name: '意志交锋',
    type: '黄金之面',
    category: 'armour.helmet',
    categoryLabel: '头盔',
    nameEnabled: true
  })
  const exactQuery = buildOfficialTradeQuery(model)
  assert.equal(exactQuery.query.name, '意志交锋')
  assert.equal(exactQuery.query.type, '黄金之面')
  assert.equal(exactQuery.query.filters.type_filters.filters.category.option, 'armour.helmet')
  assert.equal(JSON.stringify(exactQuery).includes('获取信息要假装自己已经知道了信息'), false)

  const broadModel = structuredClone(model)
  broadModel.identity.nameEnabled = false
  broadModel.properties[0].enabled = true
  broadModel.stats[0].enabled = true
  const broadQuery = buildOfficialTradeQuery(broadModel)
  assert.equal(broadQuery.query.name, undefined)
  assert.equal(broadQuery.query.type, undefined)
  assert.equal(broadQuery.query.filters.type_filters.filters.category.option, 'armour.helmet')
  assert.ok(broadQuery.query.filters.armour_filters)
  assert.equal(broadQuery.query.stats[0].filters[0].id, broadModel.stats[0].id)
})

test('异界地图保留官方地图大类并支持取消具体名称', () => {
  const model = createPriceCheckModel(parseItemInfo(`物品类别: 异界地图
稀 有 度: 稀有
危城广场
危城广场地图
--------
地图阶级: 16
--------
物品等级: 83`), { items: [], stats: [], pseudoRules: [] })

  assert.equal(model.identity.category, 'map')
  model.identity.nameEnabled = false
  const query = buildOfficialTradeQuery(model)
  assert.equal(query.query.name, undefined)
  assert.equal(query.query.type, undefined)
  assert.equal(query.query.filters.type_filters.filters.category.option, 'map')
})

test('旧模型默认启用名称、可信类别固定且非法大类不能关闭名称', () => {
  const legacy = sanitizePriceCheckModel({
    item: { category: '头部', rarity: '传奇' },
    identity: { name: '意志交锋', type: '黄金之面' },
    properties: [],
    stats: []
  })
  assert.equal(legacy.identity.nameEnabled, true)
  assert.equal(legacy.identity.category, 'armour.helmet')
  assert.equal(legacy.identity.categoryLabel, '头盔')

  const pinned = sanitizePriceCheckModel({
    item: { category: '弓', rarity: '传奇' },
    identity: { name: '意志交锋', type: '黄金之面', nameEnabled: false },
    properties: [],
    stats: []
  }, null, null, '头盔')
  assert.equal(pinned.item.category, '头盔')
  assert.equal(pinned.identity.category, 'armour.helmet')
  assert.equal(pinned.identity.nameEnabled, false)

  const invalid = sanitizePriceCheckModel({
    item: { category: '未知类别', rarity: '传奇' },
    identity: { name: '测试传奇', type: '测试底材', nameEnabled: false },
    properties: [],
    stats: []
  })
  assert.equal(invalid.identity.nameEnabled, true)
  assert.equal(buildOfficialTradeQuery(invalid).query.name, '测试传奇')
  assert.throws(() => buildOfficialTradeQuery({
    ...invalid,
    identity: { ...invalid.identity, nameEnabled: false }
  }), /不能取消具体名称/)
})

test('未鉴定传奇按官方底材候选自动解析或要求手选', () => {
  const baseModel = {
    item: { category: '珠宝', rarity: '传奇', unidentified: true, baseType: '星空珠宝' },
    identity: { name: '', type: '星空珠宝', category: 'jewel', categoryLabel: '珠宝', nameEnabled: true }
  }
  const one = resolveUnidentifiedUnique(structuredClone(baseModel), {
    items: [{ name: '传奇甲', baseType: '星空珠宝', unique: true }]
  })
  assert.equal(one.identity.name, '传奇甲')
  assert.equal(one.identity.category, 'jewel')
  assert.equal(one.identity.nameEnabled, true)
  assert.equal(one.identityResolution.required, false)

  const many = resolveUnidentifiedUnique(structuredClone(baseModel), {
    items: [
      { name: '传奇甲', baseType: '星空珠宝', unique: true, legacy: true },
      { name: '传奇乙', baseType: '星空珠宝', unique: true, legacy: false }
    ]
  })
  assert.equal(many.identity.name, '')
  assert.equal(many.identity.category, 'jewel')
  assert.equal(many.identity.nameEnabled, true)
  assert.equal(many.identityResolution.required, true)
  assert.deepEqual(
    many.identityResolution.candidates.map(({ name, legacy }) => ({ name, legacy })),
    [
      { name: '传奇乙', legacy: false },
      { name: '传奇甲', legacy: true }
    ]
  )
  assert.throws(() => buildOfficialTradeQuery(many), /请选择/)

  const none = resolveUnidentifiedUnique(structuredClone(baseModel), { items: [] })
  assert.equal(none.identityResolution.required, true)
  assert.deepEqual(none.identityResolution.candidates, [])
  assert.throws(() => buildOfficialTradeQuery(none), /没有找到/)
})

test('真实未鉴定圣化生命药剂自动解析卡鲁之血并提交未鉴定条件', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo(`物品类别: 生命药剂
稀 有 度: 传奇
圣化生命药剂
--------
物品等级: 85
--------
未鉴定`)
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
  const query = buildOfficialTradeQuery(model)

  assert.equal(model.identity.name, '卡鲁之血')
  assert.equal(model.identity.type, '圣化生命药剂')
  assert.equal(model.identity.category, 'flask')
  assert.equal(model.item.unidentified, true)
  assert.equal(model.facts.identified, false)
  assert.equal(model.identityResolution.required, false)
  assert.equal(query.query.name, '卡鲁之血')
  assert.equal(query.query.type, '圣化生命药剂')
  assert.equal(query.query.filters.type_filters.filters.category.option, 'flask')
  assert.equal(query.query.filters.misc_filters.filters.identified.option, 'false')
})

test('未鉴定传奇药剂多候选先手选、无候选禁止请求，选择后保留可信条件', async () => {
  const { catalog: bundled, status } = await loadTradeCatalog(catalogPath)
  const catalog = {
    ...bundled,
    items: [
      ...bundled.items,
      { key: 'fake-flask-a', name: '测试传奇药剂甲', baseType: '测试生命药剂', unique: true, imageId: 'placeholder' },
      { key: 'fake-flask-b', name: '测试传奇药剂乙', baseType: '测试生命药剂', unique: true, imageId: 'placeholder' }
    ]
  }
  const queries = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async (_league, query) => {
        queries.push(structuredClone(query))
        return { id: `flask-${queries.length}`, total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const staged = await service.check({
    league: 'S30',
    text: '物品类别: 生命药剂\n稀 有 度: 传奇\n测试生命药剂\n--------\n物品等级: 85\n--------\n未鉴定'
  })
  assert.equal(queries.length, 0)
  assert.equal(staged.model.identityResolution.required, true)
  assert.equal(staged.model.identityResolution.candidates.length, 2)

  const selected = await service.resolveIdentity(staged.model.identityResolution.candidates[0].key)
  assert.equal(queries.length, 1)
  assert.equal(selected.model.identity.category, 'flask')
  assert.equal(selected.model.item.unidentified, true)
  assert.equal(selected.model.facts.identified, false)
  assert.equal(queries[0].query.filters.type_filters.filters.category.option, 'flask')
  assert.equal(queries[0].query.filters.misc_filters.filters.identified.option, 'false')

  const beforeMissing = queries.length
  const missing = await service.check({
    league: 'S30',
    text: '物品类别: 生命药剂\n稀 有 度: 传奇\n不存在的生命药剂\n--------\n物品等级: 85\n--------\n未鉴定'
  })
  assert.equal(queries.length, beforeMissing)
  assert.equal(missing.model.identityResolution.required, true)
  assert.deepEqual(missing.model.identityResolution.candidates, [])
})

test('快捷查价捕获新剪贴板文本，失败时恢复原剪贴板', async () => {
  let value = '用户原剪贴板'
  const clipboard = {
    readText: () => value,
    writeText: (next) => { value = next }
  }
  const captured = await captureFreshClipboardText({
    clipboard,
    releaseDelayMs: 0,
    pollMs: 1,
    sendCopy: async () => { value = '物品类别: 胸甲\n稀 有 度: 稀有\n新物品' }
  })
  assert.match(captured, /新物品/)

  value = '需要恢复'
  await assert.rejects(captureFreshClipboardText({
    clipboard,
    releaseDelayMs: 0,
    timeoutMs: 2,
    pollMs: 1,
    sendCopy: async () => {}
  }), /没有从游戏捕获到物品/)
  assert.equal(value, '需要恢复')
})

test('快捷查价发送一次 Ctrl+C 复制并捕获文本', async () => {
  let value = '原内容'
  let sends = 0
  const clipboard = {
    readText: () => value,
    writeText: (next) => { value = next }
  }
  const captured = await capturePoeItemText({
    clipboard,
    releaseDelayMs: 0,
    timeoutMs: 2,
    pollMs: 1,
    sendCopy: async () => {
      sends += 1
      value = '物品类别: 胸甲\n稀 有 度: 稀有\n复制物品'
    }
  })
  assert.equal(sends, 1)
  assert.match(captured, /复制物品/)
})

test('快捷查价前台预检失败时不修改剪贴板也不发送复制键', async () => {
  let value = '用户原剪贴板'
  let writes = 0
  let sends = 0
  const clipboard = {
    readText: () => value,
    writeText: (next) => { writes += 1; value = next }
  }
  await assert.rejects(capturePoeItemText({
    clipboard,
    assertForeground: async () => { throw new Error('游戏窗口当前不在前台') },
    sendCopy: async () => { sends += 1 }
  }), /游戏窗口当前不在前台/)
  assert.equal(value, '用户原剪贴板')
  assert.equal(writes, 0)
  assert.equal(sends, 0)
})

test('高级文本解析词缀 T 级、标签、武器属性和状态', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 单手剑',
    '稀 有 度: 稀有',
    '烈焰之锋',
    '宝石之剑',
    '--------',
    '物理伤害: 20-40',
    '元素伤害: 10-20, 5-15',
    '攻击暴击率: 6.00%',
    '每秒攻击次数: 1.50',
    '物品等级: 86',
    '--------',
    '{ 前缀属性 "健壮的" (等阶：1) — 生命, 防御 }',
    '+96 最大生命',
    '--------',
    '已腐化',
    '已分裂'
  ].join('\n'))
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  assert.equal(item.totalDps, 82.5)
  const rawLife = model.stats.find((stat) => stat.id === 'explicit.stat_3299347043')
  assert.equal(rawLife.tier, 1)
  assert.deepEqual(rawLife.tags, ['生命', '防御'])
  assert.equal(rawLife.enabled, false)
  assert.ok(model.stats.some((stat) => stat.id === 'pseudo.pseudo_total_life' && !stat.enabled))
  assert.equal(model.flags.corrupted, true)
  assert.equal(model.flags.split, true)
  assert.ok(model.properties.some((property) => property.id === 'weapon.dps' && property.value === 82.5))
})

test('当前国服 Ctrl+C 详细文本自动把“破碎的 后缀属性”映射为 fractured', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 弓',
    '稀 有 度: 魔法',
    '冒烟的劲风之游侠弓',
    '--------',
    '弓',
    '物理伤害: 56-117',
    '火焰，冰霜，闪电伤害: 28-48 (augmented)',
    '攻击暴击率: 6.00%',
    '每秒攻击次数: 1.30',
    '--------',
    '需求:',
    '等级: 65',
    '敏捷: 212 (unmet)',
    '--------',
    '插槽: W',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 前缀属性 "冒烟的" (等阶：8) — 伤害, 元素, 火焰, 攻击 }',
    '该装备附加 28(23-31) - 48(47-54) 基础火焰伤害',
    '{ 破碎的 后缀属性 "劲风之" (等阶：1) — 速度 }',
    '投射物速度加快 46(42-46)%',
    '--------',
    '分裂之物',
    '--------',
    '出售获得通货:非绑定'
  ].join('\n'))

  assert.equal(item.modifiers.length, 2)
  assert.equal(item.modifiers[1].type, 'fractured')
  assert.equal(item.modifiers[1].affixType, 'suffix')
  assert.equal(item.modifiers[1].text, '投射物速度加快 46%')
  assert.equal(item.isFractured, true)
  assert.equal(item.physicalDps, 112.45)
  assert.equal(item.elementalDps, 49.4)
  assert.equal(item.totalDps, 161.85)

  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  assert.equal(model.identity.type, '游侠弓')
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_709508406'))
  const projectileSpeed = model.stats.find((stat) => stat.id === 'fractured.stat_3759663284')
  assert.ok(projectileSpeed)
  assert.equal(projectileSpeed.type, 'fractured')
  assert.equal(projectileSpeed.tier, 1)
  assert.equal(projectileSpeed.enabled, true)
  assert.ok(!model.stats.some((stat) => stat.id === 'explicit.stat_3759663284'))
  assert.deepEqual(model.unknownStats, [])
})

test('当前国服“大师级 前缀属性”自动映射为 crafted 并保留工艺等级', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 腰带',
    '稀 有 度: 稀有',
    '活尸 无尽之弦',
    '皮革腰带',
    '--------',
    '需求:',
    '等级: 48',
    '--------',
    '物品等级: 48',
    '--------',
    '{ 基底属性 — 生命 }',
    '+26(25-40) 最大生命',
    '--------',
    '{ 前缀属性 "粗壮的" (等阶：6) — 生命 }',
    '+65(55-69) 最大生命',
    '{ 前缀属性 "辐射的" (等阶：8) — 防御, 能量护盾 }',
    '+17(16-19) 最大能量护盾',
    '{ 大师级 前缀属性 "升级的" (等级：3) — 魔力 }',
    '+47(45-54) 最大魔力',
    '{ 后缀属性 "企鹅之" (等阶：6) — 元素, 冰霜, 抗性 }',
    '+20(18-23)% 冰霜抗性',
    '{ 后缀属性 "狐狸之" — 属性 }',
    '+19(18-22) 敏捷'
  ].join('\n'))

  const crafted = item.modifiers.find((modifier) => modifier.name === '升级的')
  assert.equal(crafted.type, 'crafted')
  assert.equal(crafted.affixType, 'prefix')
  assert.equal(crafted.tier, 3)
  assert.equal(crafted.text, '+47 最大魔力')

  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  assert.equal(model.identity.type, '皮革腰带')
  assert.ok(model.stats.some((stat) => stat.id === 'implicit.stat_3299347043'))
  assert.ok(model.stats.some((stat) => stat.id === 'crafted.stat_1050105434' && stat.tier === 3))
  assert.ok(!model.stats.some((stat) => stat.id === 'explicit.stat_1050105434'))
  assert.deepEqual(model.unknownStats, [])
})

test('当前国服影匿词缀揭露前使用 veiled 名称 ID，揭露后恢复 explicit', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const common = [
    '物品类别: 项链',
    '稀 有 度: 稀有',
    '腐尸 颈环',
    '青玉护身符',
    '--------',
    '需求:',
    '等级: 60',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 基底属性 — 属性 }',
    '+18(16-24) 敏捷与智慧',
    '--------'
  ]
  const before = parseItemInfo([
    ...common,
    '{ 前缀属性 "内奸的" (等阶：1) — 混沌, 宝石 }',
    '所有混沌主动技能石等级 +1',
    '{ 前缀属性 "蓝宝石的" (等阶：10) — 魔力 }',
    '+31(30-34) 最大魔力',
    '{ 后缀属性 "花豹之" (等阶：4) — 属性 }',
    '+33(33-37) 敏捷',
    '{ 前缀属性 "艾尔雷恩的影匿" }',
    '影匿前缀'
  ].join('\n'))
  const beforeVeiled = before.modifiers.find((modifier) => modifier.name === '艾尔雷恩的影匿')
  assert.equal(beforeVeiled.type, 'veiled')
  assert.equal(beforeVeiled.affixType, 'prefix')
  const beforeModel = createPriceCheckModel(before, catalog, { initialSelection: 'auto' })
  assert.ok(beforeModel.stats.some((stat) => stat.id === 'veiled.mod_5769' && stat.type === 'veiled'))
  assert.deepEqual(beforeModel.unknownStats, [])

  const after = parseItemInfo([
    ...common,
    '{ 前缀属性 "艾尔雷恩的" — 魔力 }',
    '非吟唱技能的总魔力消耗 -9(-10--9)',
    '{ 前缀属性 "内奸的" (等阶：1) — 混沌, 宝石 }',
    '所有混沌主动技能石等级 +1',
    '{ 前缀属性 "蓝宝石的" (等阶：10) — 魔力 }',
    '+31(30-34) 最大魔力',
    '{ 后缀属性 "花豹之" (等阶：4) — 属性 }',
    '+33(33-37) 敏捷'
  ].join('\n'))
  const revealed = after.modifiers.find((modifier) => modifier.name === '艾尔雷恩的')
  assert.equal(revealed.type, 'prefix')
  const afterModel = createPriceCheckModel(after, catalog, { initialSelection: 'auto' })
  assert.ok(afterModel.stats.some((stat) => stat.id === 'explicit.stat_677564538' && stat.type === 'explicit'))
  assert.ok(!afterModel.stats.some((stat) => stat.type === 'veiled'))
  assert.deepEqual(afterModel.unknownStats, [])
})

test('当前国服同一复合防御前缀的多行数值整体解析且每行均可查价', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo([
    '物品类别: 胸甲',
    '稀 有 度: 魔法',
    '可调的食人之指挥者锁甲',
    '--------',
    '护甲: 560 (augmented)',
    '闪避值: 522 (augmented)',
    '--------',
    '需求:',
    '等级: 55',
    '力量: 73 (unmet)',
    '敏捷: 73 (unmet)',
    '--------',
    '插槽: W-W-W-W-W-W',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 前缀属性 "可调的" (等阶：2) — 防御, 护甲, 闪避值 }',
    '+269(221-300) 护甲',
    '+231(221-300) 点闪避值',
    '{ 后缀属性 "食人之" (等阶：6) — 生命 }',
    '每秒再生 33.9(32.1-48) 生命',
    '--------',
    '出售获得通货:非绑定'
  ].join('\n'))

  const hybrid = item.modifiers.find((modifier) => modifier.name === '可调的')
  assert.equal(hybrid.type, 'prefix')
  assert.equal(hybrid.tier, 2)
  assert.deepEqual(hybrid.lines, ['+269 护甲', '+231 点闪避值'])
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_3484657501' && stat.values[0] === 269))
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_53045048' && stat.values[0] === 231))
  assert.ok(model.stats.some((stat) => stat.id === 'explicit.stat_3325883026' && stat.values[0] === 33.9))
  assert.deepEqual(model.unknownStats, [])
})

test('当前国服焚界灭界手套自动识别双隐式、虚化、破碎复合词缀和工艺边界', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo(`物品类别: 手套
稀 有 度: 稀有
怒气 灵掌
术士手套
--------
品质: +20% (augmented)
能量护盾: 230 (augmented)
虚化: 28%
--------
需求:
等级: 70
敏捷: 68 (unmet)
智慧: 148 (unmet)
--------
插槽: G-B-B-W
--------
物品等级: 85
--------
{ 焚界者基底词缀（次级） }
击中时有 15% 的几率恐惧敌人 4 秒
（恐惧的敌人受到的法术伤害提高 10%）
{ 灭界者基底词缀（高级） }
击中时施加冰霜曝露，适配 -12% 的冰霜抗性
（冰霜曝露使冰霜抗性-10%，持续 4 秒）
--------
{ 前缀属性 "沸腾的" (等阶：1) — 防御, 能量护盾 }
+39(39-49) 最大能量护盾
{ 前缀属性 "纳迦的" (等阶：3) — 防御, 能量护盾 }
该装备的能量护盾提高 27(27-32)%
晕眩回复和格挡回复提高 12(12-13)%
{ 前缀属性 "无法征服的" (等阶：2) — 防御, 能量护盾 }
该装备的能量护盾提高 91(80-91)%
{ 破碎的 后缀属性 "普华特之" — 伤害, 元素, 冰霜, 抗性 }
+47(46-48)% 冰霜抗性
击中冰缓敌人的伤害提高 39(30-50)%
{ 后缀属性 "提耶须之" (等阶：1) — 元素, 火焰, 抗性 }
+46(46-48)% 火焰抗性
{ 大师级 后缀属性 "工艺之" (等级：3) — 元素, 火焰, 冰霜, 抗性 }
+17(17-20)% 火焰与冰霜抗性
焚界者物品
灭界者物品
--------
分裂之物`)

  assert.equal(item.baseName, '术士手套')
  assert.equal(item.baseDefencePercentile, 28)
  assert.deepEqual(item.influences, ['searing-exarch', 'eater-of-worlds'])
  assert.deepEqual(item.modifiers.slice(0, 2).map((modifier) => modifier.type), ['implicit', 'implicit'])
  assert.deepEqual(item.craftedMods, ['+17% 火焰与冰霜抗性'])
  const fractured = item.modifiers.find((modifier) => modifier.name === '普华特之')
  assert.equal(fractured.type, 'fractured')
  assert.deepEqual(fractured.lines, ['+47% 冰霜抗性', '击中冰缓敌人的伤害提高 39%'])

  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  for (const id of [
    'implicit.stat_763611529',
    'implicit.stat_3005701891',
    'fractured.stat_4220027924',
    'fractured.stat_2805714016',
    'crafted.stat_2915988346'
  ]) assert.ok(model.stats.some((stat) => stat.id === id), id)
  assert.equal(model.stats.find((stat) => stat.id === 'fractured.stat_4220027924').enabled, true, '高价值破碎抗性词缀受保护，不被普通综合抗性吞掉')
  assert.equal(model.stats.find((stat) => stat.id === 'fractured.stat_2805714016').enabled, true, '未被综合项吸收的破碎词缀仍应默认参与查价')
  assert.equal(model.properties.find((property) => property.id === 'armour.energyShield').enabled, true)
  assert.ok(model.properties.some((property) => property.id === 'armour.baseDefencePercentile' && property.value === 28))
  assert.deepEqual(model.unknownStats, [])

  const virtualized = model.properties.find((property) => property.id === 'armour.baseDefencePercentile')
  virtualized.enabled = true
  const body = buildOfficialTradeQuery(model)
  assert.equal(body.query.filters.armour_filters.filters.base_defence_percentile.min, virtualized.min)
  assert.deepEqual(
    body.query.stats[0].filters
      .filter((filter) => filter.id.startsWith('fractured.'))
      .map((filter) => filter.id),
    ['fractured.stat_4220027924', 'fractured.stat_2805714016']
  )
})

test('用户胸甲的灭界反射伤害只使用当前版本有效 ID 和正向下界', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo(`物品类别: 胸甲
稀 有 度: 稀有
恶行 幽影
暮光法衣
--------
品质: +20% (augmented)
能量护盾: 983 (augmented)
虚化: 10%
--------
物品等级: 86
--------
{ 焚界者基底词缀（次级） }
+1% 冰霜抗性上限
（抗性上限不能超过 90%）
{ 灭界者基底词缀（高级） }
阻挡受到的 +50% 反射伤害
--------
{ 后缀属性 "暴风之" (等阶：6) — 元素, 闪电, 抗性 }
+18(18-23)% 闪电抗性
焚界者物品
灭界者物品`)
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'all' })
  const reflected = model.stats.find((stat) => stat.text === '阻挡受到的 +50% 反射伤害')
  assert.ok(reflected)
  assert.equal(reflected.id, 'implicit.stat_2510655429')
  assert.equal(reflected.valueMultiplier, 1)
  assert.equal(reflected.min, 50)
  assert.equal(reflected.max, undefined)
  assert.equal(reflected.queryVariants, undefined)
  assert.ok(model.unknownStats.every((entry) => entry.text !== '阻挡受到的 +50% 反射伤害'))

  const body = buildOfficialTradeQuery(model)
  const filter = body.query.stats[0].filters.find((entry) => entry.id === 'implicit.stat_2510655429')
  assert.deepEqual(filter?.value, { min: 50, max: undefined, option: undefined })
  assert.ok(body.query.stats.every((group) => group.filters.every((entry) => entry.id !== 'implicit.stat_1571797746')))
})

test('兼容国际服旧复制行尾的 fractured 类型标记', () => {
  const item = parseItemInfo([
    '物品类别: 鞋子',
    '稀 有 度: 稀有',
    '测试长靴',
    '铁锻胫甲',
    '--------',
    '物品等级: 86',
    '--------',
    '10% increased Movement Speed (fractured)',
    '--------',
    'Fractured Item'
  ].join('\n'))

  assert.equal(item.modifiers[0].type, 'fractured')
  assert.equal(item.modifiers[0].text, '10% increased Movement Speed')
  assert.equal(item.isFractured, true)
})

test('国际服当前详细头 Fractured Suffix Modifier 的语义优先于后缀位置', () => {
  const item = parseItemInfo([
    '物品类别: 珠宝',
    '稀 有 度: 稀有',
    '测试珠宝',
    '苍白之凝珠宝',
    '--------',
    '物品等级: 86',
    '--------',
    '{ Fractured Suffix Modifier "of Delaying" (Tier: 2) — Caster, Minion }',
    'Minions have 4(3-5)% chance to Hinder Enemies on Hit with Spells',
    '--------',
    'Fractured Item'
  ].join('\n'))

  assert.equal(item.modifiers[0].type, 'fractured')
  assert.equal(item.modifiers[0].affixType, 'suffix')
  assert.equal(item.modifiers[0].tier, 2)
  assert.equal(item.isFractured, true)
})

test('当前官方特殊 stat 命名空间由详细复制头自动确定且不回退 explicit', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const fixtures = [
    ['灌注', 'imbued', '被等级 1 的元素集中辅助', 'imbued.pseudo_built_in_support|770262833'],
    ['异度天灾', 'scourge', '+17% 闪电抗性', 'scourge.stat_1671376347'],
    ['佣兵', 'mercenary', '电球', 'mercenary.skill_5893'],
    ['地心', 'delve', '物品会被商贩高价购买', 'delve.delve_better_sell_price'],
    ['致命贪婪', 'ultimatum', '屏息瘴气', 'ultimatum.umod_40225'],
    ['禁域', 'sanctum', '天灾先驱会掉落恐惧之平衡', 'sanctum.stat_85125881'],
    ['古神熔炉', 'crucible', '该装备附加 2 - 7 基础物理伤害 攻击速度减慢 6% （等阶 1）', 'crucible.mod_58320']
  ]

  for (const [header, type, text, id] of fixtures) {
    const item = parseItemInfo([
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '测试物品',
      '指挥者锁甲',
      '--------',
      '物品等级: 85',
      '--------',
      `{ ${header} 前缀属性 "名称中含禁域但不应抢类型" }`,
      text
    ].join('\n'))
    assert.equal(item.modifiers[0].type, type, header)
    assert.equal(item.modifiers[0].affixType, 'prefix', header)
    const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
    assert.ok(model.stats.some((stat) => stat.type === type && stat.id === id), header)
    assert.ok(!model.stats.some((stat) => stat.id === id && stat.type === 'explicit'), header)
    assert.deepEqual(model.unknownStats, [], header)
  }
})

test('当前国服代表语料全部形成有效官方查询且交易词缀只会自动映射或给出候选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  for (const example of SUPPORTED_FORMAT_EXAMPLES) {
    const item = parseItemInfo(example.text)
    const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
    const body = buildOfficialTradeQuery(model)
    assert.ok(body.query.name || body.query.type, `${example.id} 未形成物品身份查询`)
    for (const unknown of model.unknownStats) {
      assert.ok(unknown.candidates.length > 0, `${example.id} 仍有无法映射词缀：${unknown.text}`)
      assert.ok(unknown.candidates.every((candidate) => candidate.type === unknown.type), `${example.id} 候选类型错误：${unknown.text}`)
    }
  }
})

test('当前国服附魔与珠宝详细复制均使用官方同类型 stat', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const fixtures = [
    {
      text: `物品类别: 头盔
稀 有 度: 稀有
测试头盔
梦魇战盔
--------
物品等级: 85
--------
{ 附魔属性 }
龙卷射击可以额外发射 1 个附属投射物`,
      type: 'enchant',
      id: 'enchant.stat_1219778564'
    },
    {
      text: `物品类别: 珠宝
稀 有 度: 稀有
测试珠宝
赤红珠宝
--------
物品等级: 85
--------
{ 前缀属性 "健壮的" (等阶：1) — 生命 }
+35(32-35) 最大生命`,
      type: 'prefix',
      id: 'explicit.stat_3299347043'
    }
  ]
  for (const fixture of fixtures) {
    const item = parseItemInfo(fixture.text)
    assert.equal(item.modifiers[0].type, fixture.type)
    const model = createPriceCheckModel(item, catalog, { initialSelection: 'none' })
    assert.ok(model.stats.some((stat) => stat.id === fixture.id), fixture.id)
    assert.deepEqual(model.unknownStats, [])
    assert.ok(buildOfficialTradeQuery(model).query.type)
  }
})

test('普通复制词缀保持 T? 且自动策略不勾选', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo('物品类别: 胸甲\n稀 有 度: 稀有\n测试\n龙鳞胸甲\n--------\n物品等级: 86\n--------\n+96 最大生命')
  const model = createPriceCheckModel(item, catalog, { initialSelection: 'auto' })
  const rawLife = model.stats.find((stat) => stat.id === 'explicit.stat_3299347043')
  assert.equal(rawLife.tier, null)
  assert.equal(rawLife.enabled, false)
  assert.ok(model.stats.some((stat) => stat.id === 'pseudo.pseudo_total_life' && stat.enabled))
})

test('查价模型清理属性白名单、词缀数量和数值范围', () => {
  const model = sanitizePriceCheckModel({
    item: {},
    identity: { type: '龙鳞胸甲' },
    properties: [
      { id: 'weapon.dps', enabled: true, min: 100 },
      { id: 'danger.prototype', enabled: true, min: 1 }
    ],
    stats: Array.from({ length: 40 }, (_, index) => ({
      id: `explicit.stat_${1000 + index}`,
      enabled: true,
      min: Number.MAX_VALUE
    }))
  })
  assert.deepEqual(model.properties.map((property) => property.id), ['weapon.dps'])
  assert.equal(model.stats.length, 24)
  assert.equal(model.stats[0].min, 1_000_000_000)
})

test('查价模型只保留当前目录中类型匹配的词缀与歧义候选', () => {
  const catalog = {
    stats: [{ key: 'safe', matchers: ['# 安全词缀'], ids: { explicit: 'explicit.stat_950001' } }]
  }
  const model = sanitizePriceCheckModel({
    item: {},
    identity: { type: '测试底材' },
    stats: [
      { id: 'explicit.stat_950001', type: 'explicit', enabled: true },
      { id: 'explicit.stat_950999', type: 'explicit', enabled: true }
    ],
    unknownStats: [{
      key: 'unknown', text: '12 安全词缀', type: 'explicit', reason: '歧义',
      candidates: [
        { id: 'explicit.stat_950001', type: 'explicit', label: '安全候选', values: [12] },
        { id: 'implicit.stat_950001', type: 'implicit', label: '错类型候选', values: [12] },
        { id: 'explicit.stat_950999', type: 'explicit', label: '目录外候选', values: [12] }
      ]
    }]
  }, catalog)

  assert.deepEqual(model.stats.map((stat) => stat.id), ['explicit.stat_950001'])
  assert.deepEqual(model.unknownStats[0].candidates.map((candidate) => candidate.id), ['explicit.stat_950001'])
})

test('无法映射的词缀不会猜测 stat ID', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const model = createPriceCheckModel({
    category: '戒指', rarity: '稀有', name: '测试', baseName: '紫晶戒指',
    modifiers: [{ type: 'suffix', text: '本赛季未知词缀 12' }]
  }, catalog)
  assert.equal(model.stats.length, 0)
  assert.equal(model.unknownStats.length, 1)
  assert.deepEqual(buildOfficialTradeQuery(model).query.stats[0].filters, [])
})

test('目录生成器可重复排序并拒绝损坏 NDJSON', () => {
  const stats = [
    { ref: 'Life', matchers: [{ string: '# 最大生命' }, { string: '+10 最大生命' }, { string: '# 最大生命减慢', negate: true }], trade: { ids: { explicit: ['explicit.stat_3299347043'] } } },
    { ref: 'Life alias', matchers: [{ string: '# 点生命' }], trade: { ids: { explicit: ['explicit.stat_3299347043'] } } }
  ]
  const items = [
    { name: '翠绿珠宝', refName: 'Viridian Jewel', namespace: 'ITEM' },
    { name: '赤红珠宝', refName: 'Crimson Jewel', namespace: 'ITEM' },
    { name: '战斗专注', refName: 'Combat Focus', namespace: 'UNIQUE', unique: { base: 'Viridian Jewel' } },
    { name: '战斗专注', refName: 'Combat Focus', namespace: 'UNIQUE', unique: { base: 'Crimson Jewel' } }
  ]
  const input = { items, stats, gameVersion: '3.28', generatedAt: '2026-07-29T00:00:00Z' }
  const catalog = generateTradeCatalog(input)
  assert.deepEqual(catalog, generateTradeCatalog(input))
  assert.deepEqual(catalog.stats[0].matchers, ['# 最大生命', '+10 最大生命', '# 最大生命减慢', '# 点生命'])
  assert.deepEqual(catalog.stats[0].negatedMatchers, ['# 最大生命减慢'])
  assert.deepEqual(catalog.items.filter((item) => item.unique).map((item) => item.baseType), ['赤红珠宝', '翠绿珠宝'])
  assert.throws(() => parseNdjson('{"ok":true}\n{broken}'), /第 2 行/)
})

function response(body, status = 200, contentType = 'application/json', extraHeaders = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': contentType, ...extraHeaders }),
    text: async () => typeof body === 'string' ? body : JSON.stringify(body)
  }
}

test('腾讯 Provider 缓存相同搜索并校验响应结构', async () => {
  let calls = 0
  const urls = []
  let clock = 10000
  const session = { fetch: async (url) => { calls += 1; urls.push(String(url)); return response({ id: 'query1', result: ['abc'], total: 1 }) } }
  const client = new PoeCnTradeClient({ session, now: () => clock })
  const first = await client.search('S30 永火之咒', { query: {} })
  const second = await client.search('S30 永火之咒', { query: {} })
  assert.equal(first.id, second.id)
  assert.equal(calls, 1)
  assert.match(urls[0], /S30%20%E6%B0%B8%E7%81%AB%E4%B9%8B%E5%92%92/)
  client.clearCache()
  clock = 20000
  session.fetch = async () => response({})
  await assert.rejects(client.search('测试赛季', { query: { changed: true } }), /缺少查询编号/)
})

test('腾讯 Provider 识别登录 HTML', async () => {
  const client = new PoeCnTradeClient({ session: { fetch: async () => response('<title>流放之路</title>', 200, 'text/html') }, now: () => 10000 })
  await assert.rejects(client.search('测试赛季', { query: {} }), (error) => error.code === 'SESSION_EXPIRED')
})

test('腾讯 Provider 在 HTTP 400 时保留官方错误原因', async () => {
  const client = new PoeCnTradeClient({
    session: { fetch: async () => response({ error: { message: 'Invalid status option' } }, 400) },
    now: () => 10000
  })
  await assert.rejects(
    client.search('测试赛季', { query: {} }),
    (error) => error.details?.status === 400 &&
      error.details?.officialMessage === 'Invalid status option' &&
      /Invalid status option/.test(error.message)
  )
})

test('腾讯 Fetch 成功时连续请求不添加软件等待', async () => {
  let calls = 0
  const client = new PoeCnTradeClient({
    session: { fetch: async () => { calls += 1; return response({ result: [] }) } }
  })
  await client.fetch('query1', ['abc'])
  await client.fetch('query1', ['def'])
  assert.equal(calls, 2)
})

test('腾讯成功响应中的限流说明不产生主动等待', async () => {
  let calls = 0
  const client = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        calls += 1
        return response(
          { result: [] },
          200,
          'application/json',
          { 'x-rate-limit-account': '4:4:10', 'x-rate-limit-ip': '12:4:60' }
        )
      }
    }
  })
  await client.fetch('query1', ['abc'])
  await client.fetch('query1', ['def'])
  assert.equal(calls, 2)
})

test('腾讯 Fetch 遇到 429 后立即拒绝冷却期请求并在到期后恢复', async () => {
  let clock = 10_000
  let calls = 0
  const client = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        calls += 1
        return calls === 1
          ? response({ error: { message: 'Rate limit exceeded' } }, 429, 'application/json', { 'retry-after': '2' })
          : response({ result: [] })
      }
    },
    now: () => clock
  })
  await assert.rejects(client.fetch('query1', ['abc']), /2 秒后重试/)
  await assert.rejects(
    client.fetch('query1', ['def']),
    (error) => error.code === 'RATE_LIMITED' && error.details.retryAfter === 2 && error.details.retryAt === 12_000
  )
  assert.equal(calls, 1)
  clock = 12_000
  await client.fetch('query1', ['def'])
  assert.equal(calls, 2)
})

test('腾讯 429 支持 HTTP 日期且无有效 Retry-After 时不生成默认冷却', async () => {
  let clock = Date.parse('2026-08-19T00:00:00Z')
  let calls = 0
  const responses = [
    response({}, 429, 'application/json', { 'retry-after': 'Wed, 19 Aug 2026 00:00:03 GMT' }),
    response({}, 429),
    response({ result: [] })
  ]
  const client = new PoeCnTradeClient({
    session: { fetch: async () => { calls += 1; return responses.shift() } },
    now: () => clock
  })
  await assert.rejects(client.fetch('query1', ['a']), (error) => error.details.retryAfter === 3)
  clock += 3000
  await assert.rejects(
    client.fetch('query1', ['b']),
    (error) => error.code === 'RATE_LIMITED' && error.details.retryAfter == null && /未提供恢复时间/.test(error.message)
  )
  await client.fetch('query1', ['c'])
  assert.equal(calls, 3)
})

test('后台目录响应未完成时交互搜索仍可立即发出', async () => {
  let releaseStats
  const statsPending = new Promise((resolve) => { releaseStats = resolve })
  const calls = []
  const client = new PoeCnTradeClient({
    session: {
      fetch: async (url) => {
        calls.push(String(url))
        if (String(url).endsWith('/api/trade/data/stats')) return statsPending
        return response({ id: 'interactive', result: [], total: 0 })
      }
    }
  })
  const catalogRequest = client.getStats()
  const search = await client.search('S30', { query: {} })
  assert.equal(search.id, 'interactive')
  assert.equal(calls.length, 2)
  releaseStats(response({ result: [] }))
  await catalogRequest
})

test('挂单汇总排除本人、无价格并按卖家去重', () => {
  const make = (id, account, amount, currency = 'chaos') => ({
    id,
    listing: { account: { name: account }, price: amount ? { amount, currency } : null }
  })
  const summary = summarizeListings([
    make('1', 'a', 1), make('2', 'a', 2), make('3', 'me', 0.5),
    make('4', 'b', 3), make('5', 'c', 5), make('6', 'none', null)
  ], 'me')
  assert.equal(summary.samples[0].count, 3)
  assert.equal(summary.samples[0].median, 3)
  assert.equal(summary.disclaimer, '挂单参考，不代表成交价')
})

test('腾讯静态交易目录为所有挂单币种提供国服名称', () => {
  const labels = officialCurrencyLabels({ result: [{ entries: [
    { id: 'chaos', text: '混沌石' },
    { id: 'chrome', text: '幻色石' },
    { id: '', text: '无效' }
  ] }] })
  assert.deepEqual(labels, { chaos: '混沌石', chrome: '幻色石' })
  const summary = summarizeListings([
    { id: '1', listing: { account: { name: 'seller' }, price: { amount: 1, currency: 'chrome' } } }
  ], '', labels)
  assert.equal(summary.listings[0].currency, 'chrome')
  assert.equal(summary.listings[0].currencyLabel, '幻色石')
})

test('价格分布使用 DC 比合并神圣石和混沌石价位并标出最高占比', () => {
  const make = (id, account, amount, currency) => ({
    id,
    listing: { account: { name: account }, price: { amount, currency } }
  })
  const distribution = buildPriceDistribution([
    make('1', 'a', 1, 'divine'),
    make('2', 'b', 1250, 'chaos'),
    make('3', 'c', 1250, 'chaos'),
    make('4', 'me', 1250, 'chaos'),
    make('5', 'c', 1300, 'chaos')
  ], 'me', { value: 1250 }, 100)
  assert.equal(distribution.usable, 3)
  assert.equal(distribution.converted, true)
  assert.deepEqual(distribution.groups.map((group) => ({
    amount: group.amount,
    count: group.count,
    chaosCount: group.chaosCount,
    divineCount: group.divineCount,
    highest: group.highest
  })), [{
    amount: 1250,
    count: 3,
    chaosCount: 2,
    divineCount: 1,
    highest: true
  }])
})

test('查价服务通过共享认证完成纵向查询', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const auth = { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} }
  const client = {
    clearCache() {},
    search: async () => ({ id: 'q1', total: 1, result: ['id1'] }),
    fetch: async () => ({ result: [{ id: 'id1', listing: { account: { name: 'seller' }, price: { amount: 2, currency: 'chaos' } } }] })
  }
  const service = new PriceCheckService({ auth, client, catalog, catalogStatus: status })
  service.updateRuntime({ enabled: true })
  const result = await service.check({
    league: '测试赛季',
    text: '物品类别: 弓\n稀 有 度: 稀有\n测试之弦\n粗制弓\n--------\n物品等级: 80'
  })
  assert.equal(result.result.queryId, 'q1')
  assert.equal(result.result.listings[0].amount, 2)
})

test('Ctrl+D 手动模式只准备浮窗，立即模式直接查询', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let searches = 0
  const states = []
  const client = {
    clearCache() {},
    search: async () => { searches += 1; return { id: `q${searches}`, total: 0, result: [] } },
    fetch: async () => ({ result: [] })
  }
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client,
    catalog,
    catalogStatus: status,
    captureClipboard: async () => '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------',
    overlay: {
      create: (snapshot) => states.push(structuredClone(snapshot)),
      update: (snapshot) => states.push(structuredClone(snapshot))
    }
  })
  service.updateRuntime({ enabled: true })

  const staged = await service.captureAndCheck({ league: 'S30', queryImmediately: false })
  assert.equal(searches, 0)
  assert.equal(staged.result, null)
  assert.equal(staged.queryImmediately, false)
  assert.equal(states.at(-1).status, 'ready-to-query')

  await service.rerun()
  assert.equal(searches, 1)
  assert.equal(service.latest.queryImmediately, false)

  await service.captureAndCheck({ league: 'S30', queryImmediately: true })
  assert.equal(searches, 2)
  assert.equal(service.latest.queryImmediately, true)
  assert.equal(states.at(-1).status, 'ready')
})

test('快捷键触发立即开始预捕获且只复制一次，并直接打开解析后的浮窗不显示捕获占位', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const states = []
  const overlayOptions = []
  let captures = 0
  let completeCapture
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    captureClipboard: () => {
      captures += 1
      return new Promise(resolve => { completeCapture = resolve })
    },
    overlay: {
      captureHotkeyCursor: () => { overlayOptions.push('captured-cursor'); return { x: 420, y: 310 } },
      create: (snapshot, options) => {
        states.push(structuredClone(snapshot))
        overlayOptions.push(options)
      }
    }
  })
  service.updateRuntime({ enabled: true, league: 'S30', shortcut: 'Ctrl+D' })
  assert.equal(service.beginHotkeyCapture(), true)
  assert.equal(captures, 1, '按下快捷键时应立即开始复制物品，而非等待渲染层或浮窗加载')
  assert.equal(states.length, 0, '捕获完成前不应弹出“查价器已启动，请稍候”占位')

  const pending = service.captureAndCheck({ league: 'S30', queryImmediately: false })
  assert.equal(captures, 1, 'captureAndCheck 应复用快捷键即时捕获，不重复发送 Ctrl+C')
  completeCapture('物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------')
  await pending
  assert.deepEqual(states.map(state => state.status), ['parsing', 'ready-to-query'])
  assert.equal(states[0].preview?.title, '混沌石')
  assert.equal(states[0].shortcut, 'Ctrl+D')
  assert.equal(states[1].shortcut, 'Ctrl+D')
  assert.deepEqual(overlayOptions, [
    'captured-cursor',
    { reposition: true, immediateReveal: true },
    { reposition: false }
  ])
})

test('捕获物品期间关闭浮窗后迟到的物品文本不得重开浮窗或查询', async () => {
  const states = []
  let completeCapture
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {}, search: () => assert.fail('关闭后不得查询') },
    captureClipboard: () => new Promise(resolve => { completeCapture = resolve }),
    overlay: { create: snapshot => states.push(structuredClone(snapshot)), close() {} }
  })
  service.updateRuntime({ enabled: true })
  const pending = service.captureAndCheck({ league: 'S30', queryImmediately: true })
  service.closeOverlay()
  completeCapture('物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------')
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(states, [])
})

for (const failure of [false, true]) test(`新捕获取消旧查询并拒绝旧${failure ? '错误' : '结果'}覆盖`, async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const states = []
  let completeSearch, failSearch, completeCapture, signal
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      clearCache() {},
      search: (_league, _query, options) => {
        signal = options.signal
        return new Promise((resolve, reject) => { completeSearch = resolve; failSearch = reject })
      }
    },
    catalog, catalogStatus: status,
    captureClipboard: () => new Promise(resolve => { completeCapture = resolve }),
    overlay: {
      create: snapshot => states.push(structuredClone(snapshot)),
      update: snapshot => states.push(structuredClone(snapshot)), close() {}
    }
  })
  service.updateRuntime({ enabled: true })
  const previous = service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------' })
  const countBeforeCapture = states.length
  const pending = service.captureAndCheck({ league: 'S30' })
  assert.equal(signal.aborted, true)
  assert.equal(service.latest, null)
  if (failure) failSearch(new Error('旧查询失败'))
  else completeSearch({ id: 'old-query', total: 0, result: [] })
  await assert.rejects(previous, failure ? /旧查询失败/ : { name: 'AbortError' })
  assert.equal(states.length, countBeforeCapture)
  service.closeOverlay()
  completeCapture('ignored')
  await assert.rejects(pending, { name: 'AbortError' })
})

for (const failure of ['capture', 'validation', 'search']) test(`捕获流程在${failure}失败后显示具体错误`, async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const states = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {}, search: async () => { throw new Error('官方服务不可用') } },
    catalog, catalogStatus: status,
    captureClipboard: async () => {
      if (failure === 'capture') throw new Error('没有捕获到物品')
      return '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------'
    },
    overlay: {
      create: snapshot => states.push(structuredClone(snapshot)),
      update: snapshot => states.push(structuredClone(snapshot))
    }
  })
  service.updateRuntime({ enabled: true })
  states.length = 0
  await assert.rejects(service.captureAndCheck({ league: failure === 'validation' ? '' : 'S30', queryImmediately: true }),
    failure === 'capture' ? /没有捕获到物品/ : failure === 'validation' ? /请选择.*赛季/ : /官方服务不可用/)
  assert.equal(states.some(state => state.status === 'capturing'), false)
  assert.equal(states.at(-1).status, 'error')
  assert.ok(states.at(-1).error.message)
  if (failure === 'search') assert.ok(states.at(-1).model, '查询错误仍保留条件供重试')
})

test('独立查价从剪贴板捕获文本且只捕获一次', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let captures = 0
  const text = ('物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------')
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'shared-capture', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => { captures += 1; return text }
  })
  service.updateRuntime({ enabled: true })

  await service.captureAndCheck({ league: 'S30', queryImmediately: true })

  assert.equal(captures, 1)
})

test('手动模式选择词缀候选不查询，点击搜索后才提交', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let searches = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => { searches += 1; return { id: 'manual-candidate', total: 0, result: [] } },
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const staged = await service.check({
    league: 'S30',
    execute: false,
    queryImmediately: false,
    text: `物品类别: 项链
稀 有 度: 传奇
寻宝者的心眼
黑曜护身符
--------
物品等级: 73
--------
免疫晕眩`
  })
  const unknown = staged.model.unknownStats.find((entry) => entry.text === '免疫晕眩')
  const selected = await service.resolveStatCandidate(unknown.key, unknown.candidates[0].id)
  assert.equal(searches, 0)
  assert.equal(selected.result, null)
  assert.equal(selected.model.unknownStats.length, 0)
  await service.rerun()
  assert.equal(searches, 1)
})

test('传奇弓底材被国服拒绝时保留名称并去掉 type 重试一次', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const auth = { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} }
  const queries = []
  const client = {
    clearCache() {},
    search: async (_league, query) => {
      queries.push(structuredClone(query))
      if (queries.length === 1) {
        const error = new Error('国服交易接口返回 HTTP 400：Unknown item base type')
        error.code = 'API_INCOMPATIBLE'
        error.details = { status: 400, officialMessage: 'Unknown item base type' }
        throw error
      }
      return { id: 'q-bow', total: 0, result: [] }
    },
    fetch: async () => ({ result: [] })
  }
  const service = new PriceCheckService({ auth, client, catalog, catalogStatus: status })
  service.updateRuntime({ enabled: true })
  const result = await service.check({
    league: '测试赛季',
    model: {
      item: { category: '弓', rarity: '传奇', name: '测试传奇弓', baseType: '错误底材' },
      identity: { name: '测试传奇弓', type: '错误底材' },
      properties: [],
      stats: []
    }
  })
  assert.equal(queries.length, 2)
  assert.equal(queries[0].query.type, '错误底材')
  assert.equal(queries[1].query.name, '测试传奇弓')
  assert.equal(queries[1].query.type, undefined)
  assert.equal(queries[0].query.filters.type_filters.filters.category.option, 'weapon.bow')
  assert.equal(queries[1].query.filters.type_filters.filters.category.option, 'weapon.bow')
  assert.equal(result.query.query.name, '测试传奇弓')
  assert.equal(result.query.query.type, undefined)
})

test('关闭名称后首次请求不发送底材且不进入底材移除重试', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const queries = []
  const client = {
    clearCache() {},
    search: async (_league, query) => {
      queries.push(structuredClone(query))
      const error = new Error('国服交易接口返回 HTTP 400：Unknown item base type')
      error.code = 'API_INCOMPATIBLE'
      error.details = { status: 400, officialMessage: 'Unknown item base type' }
      throw error
    }
  }
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client,
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  await assert.rejects(service.check({
    league: '测试赛季',
    model: {
      item: { category: '头盔', rarity: '传奇', name: '意志交锋', baseType: '黄金之面' },
      identity: { name: '意志交锋', type: '黄金之面', nameEnabled: false },
      properties: [],
      stats: []
    }
  }), (error) => error.code === 'INVALID_REQUEST')
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query.name, undefined)
  assert.equal(queries[0].query.type, undefined)
  assert.equal(queries[0].query.filters.type_filters.filters.category.option, 'armour.helmet')
})

test('稀有弓底材被国服拒绝时停止请求并显示具体底材', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const auth = { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} }
  let calls = 0
  const client = {
    clearCache() {},
    search: async () => {
      calls += 1
      const error = new Error('国服交易接口返回 HTTP 400：Unknown item base type')
      error.code = 'API_INCOMPATIBLE'
      error.details = { status: 400, officialMessage: 'Unknown item base type' }
      throw error
    }
  }
  const service = new PriceCheckService({ auth, client, catalog, catalogStatus: status })
  service.updateRuntime({ enabled: true })
  await assert.rejects(service.check({
    league: '测试赛季',
    model: {
      item: { category: '弓', rarity: '稀有', name: '测试弓', baseType: '错误弓底材' },
      identity: { name: '', type: '错误弓底材' },
      properties: [],
      stats: []
    }
  }), (error) => error.code === 'INVALID_REQUEST' && /错误弓底材/.test(error.message))
  assert.equal(calls, 1)
})

test('DC 行情按 15 分钟 TTL 缓存、忽略历史手动 DC 配置，并在失败后按短冷却可重试', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let now = Date.parse('2026-12-20T01:00:00Z')
  let calls = 0
  let shouldFail = true
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: false }), registerCacheClearer: () => {} },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    catalog,
    catalogStatus: status,
    now: () => now,
    dcRateProvider: async () => {
      calls += 1
      if (shouldFail) throw new Error('temporary network error')
      return { valid: true, chaosValue: 393.5, source: 'cn-price-db', observedAt: '2026-12-20T01:00:00Z' }
    }
  })
  // 历史配置里带有 manualDcRate / manualDcRateOverride 时一律平滑忽略
  service.updateRuntime({ enabled: true, league: 'S31赛季', options: { manualDcRate: 1250, manualDcRateOverride: true } })
  assert.equal(service.runtime.options.manualDcRate, undefined)
  assert.equal(service.runtime.options.manualDcRateOverride, undefined)
  assert.equal(service.currentDcRate('S31赛季').source, 'unavailable')

  // 首次失败静默降级，不抛错、不污染 errorLog，且 60 秒后可自动重试（不锁死 1 小时）
  await service.refreshDcRate('S31赛季')
  assert.equal(calls, 1)
  assert.equal(service.currentDcRate('S31赛季').source, 'unavailable')
  assert.equal(service.getErrorLog().count, 0)

  // 失败冷却内不重复打接口
  now += 30 * 1000
  await service.refreshDcRate('S31赛季')
  assert.equal(calls, 1)

  // 超过 60 秒失败冷却后自动重试成功
  shouldFail = false
  now += 35 * 1000
  await service.refreshDcRate('S31赛季')
  await service.refreshDcRate('S31赛季')
  assert.equal(calls, 2)
  assert.equal(service.currentDcRate('S31赛季').value, 393.5)
  assert.equal(service.currentDcRate('S31赛季').source, 'cn-price-db')
})

test('查价服务关闭时拒绝查询并销毁浮层与清理缓存', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let destroyed = 0
  let cacheCleared = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { clearCache: () => { cacheCleared += 1 } },
    catalog,
    catalogStatus: status,
    overlay: { update() {}, destroy: () => { destroyed += 1 } }
  })
  await assert.rejects(service.check({ league: 'S29', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' }), /尚未启用/)
  service.updateRuntime({ enabled: false })
  assert.equal(destroyed, 1)
  assert.equal(cacheCleared, 1)
})

test('查价服务启用时预热浮窗以避免 Ctrl+D 冷启动等待', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let prepared = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    overlay: { prepare: () => { prepared += 1 } }
  })

  service.updateRuntime({ enabled: true })

  assert.equal(prepared, 1)
})

test('查价服务把当前快捷键持续发布到真实浮窗状态', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const created = []
  const updated = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'shortcut-state', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    overlay: {
      prepare() {},
      create: (snapshot) => created.push(structuredClone(snapshot)),
      update: (snapshot) => updated.push(structuredClone(snapshot))
    }
  })

  const initial = service.updateRuntime({ enabled: true, shortcut: 'Ctrl+D' })
  assert.equal(initial.shortcut, 'Ctrl+D')
  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------' })
  assert.equal(created.at(-1).shortcut, 'Ctrl+D')

  const changed = service.updateRuntime({ enabled: true, shortcut: 'F8' })
  assert.equal(changed.shortcut, 'F8')
  assert.equal(updated.at(-1).shortcut, 'F8')
})

test('交易目录刷新验证成功后原子替换且合并并发请求', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const replacement = structuredClone(catalog)
  replacement.generatedAt = '2026-08-11T12:00:00.000Z'
  let calls = 0
  let completeRefresh
  const refresh = new Promise((resolve) => { completeRefresh = resolve })
  const updates = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { clearCache() {} },
    catalog,
    catalogStatus: { ...status, degraded: true },
    catalogRefresher: async () => { calls += 1; return refresh },
    overlay: { update: (snapshot) => updates.push(structuredClone(snapshot)) }
  })
  const first = service.refreshCatalog()
  const second = service.refreshCatalog()
  assert.equal(service.catalog, catalog)
  assert.equal(service.catalogStatus.loading, true)
  completeRefresh({ catalog: replacement, status: { ...status, provider: 'official', degraded: false } })
  const [firstStatus, secondStatus] = await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(service.catalog, replacement)
  assert.equal(firstStatus.degraded, false)
  assert.deepEqual(firstStatus, secondStatus)
  assert.equal(updates.at(-1).catalog.loading, false)
})

test('交易目录刷新失败保留当前目录并暴露可重试降级原因', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const { catalog: uniqueCatalog } = await loadUniqueItemCatalog()
  catalog.items = enrichOfficialItemsWithImages(catalog.items, uniqueCatalog)
  const covered = catalog.items.find((entry) => entry.name === '意志交锋' && entry.baseType === '黄金之面')
  assert.equal(covered.uniqueSnapshotCovered, true)
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    catalogRefresher: async () => { throw new Error('官方接口超时') },
    overlay: { update() {} }
  })
  await assert.rejects(service.refreshCatalog(), /官方接口超时/)
  assert.equal(service.catalog, catalog)
  assert.equal(service.catalog.items.find((entry) => entry.name === '意志交锋').uniqueSnapshotCovered, true)
  assert.equal(service.catalogStatus.degraded, true)
  assert.equal(service.catalogStatus.loading, false)
  assert.match(service.catalogStatus.warning, /继续使用当前目录.*官方接口超时/)
})

test('查价分页只使用服务端保存的结果 ID 并限制为 50 条', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = Array.from({ length: 65 }, (_, index) => `id${index}`)
  const fetchBatches = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'queryPage', total: 65, result: ids }),
      fetch: async (_queryId, batch) => {
        fetchBatches.push([...batch])
        return {
          result: batch.map((id) => ({
            id,
            item: { ilvl: 86 },
            listing: {
              indexed: '2026-07-29T00:00:00Z',
              account: { name: `seller-${id}`, online: true },
              price: { amount: 1, currency: 'chaos', type: '~b/o' }
            }
          }))
        }
      }
    },
    catalog,
    catalogStatus: status,
    distributionWait: async () => {}
  })
  service.updateRuntime({ enabled: true })
  await service.check({ league: 'S29', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  for (let index = 0; index < 5; index += 1) await service.loadMore()
  assert.deepEqual(fetchBatches.map((batch) => batch.length), [10, 10, 10, 10, 10])
  assert.equal(service.latest.result.listings.length, 50)
  assert.equal(service.latest.remainingResultIds.length, 15)
  await service.loadDistribution()
  assert.deepEqual(fetchBatches.map((batch) => batch.length), [10, 10, 10, 10, 10, 10, 5])
  assert.equal(service.latest.result.listings.length, 50)
  assert.equal(service.latest.result.distribution.fetched, 65)
  assert.equal(service.latest.result.distribution.complete, true)
  assert.equal(service.latest.remainingResultIds.length, 0)
})

test('价格分布快速响应时每秒请求一批并逐批更新结果', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = Array.from({ length: 35 }, (_, index) => `paced${index}`)
  let clock = 0
  let trackDistribution = false
  const requestStarts = []
  const waits = []
  const updates = []
  const entry = (id) => ({
    id,
    listing: { account: { name: id }, price: { amount: 1, currency: 'chaos' } }
  })
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'paced-query', total: ids.length, result: ids }),
      fetch: async (_queryId, batch) => {
        if (trackDistribution) requestStarts.push(clock)
        return { result: batch.map(entry) }
      }
    },
    catalog,
    catalogStatus: status,
    now: () => clock,
    distributionWait: async (ms) => { waits.push(ms); clock += ms },
    overlay: { create() {}, update: (snapshot) => updates.push(structuredClone(snapshot)) }
  })
  service.updateRuntime({ enabled: true })
  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  updates.length = 0
  trackDistribution = true

  const result = await service.loadDistribution()

  assert.deepEqual(requestStarts, [0, 1000, 2000])
  assert.deepEqual(waits, [1000, 1000])
  assert.deepEqual(
    [...new Set(updates.map((snapshot) => snapshot.result.distribution.fetched))],
    [20, 30, 35]
  )
  assert.equal(result.result.distribution.complete, true)
})

test('价格分布单批响应超过一秒时不增加额外等待', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = Array.from({ length: 30 }, (_, index) => `slow${index}`)
  let clock = 0
  let trackDistribution = false
  const requestStarts = []
  const waits = []
  const entry = (id) => ({
    id,
    listing: { account: { name: id }, price: { amount: 1, currency: 'chaos' } }
  })
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'slow-query', total: ids.length, result: ids }),
      fetch: async (_queryId, batch) => {
        if (trackDistribution) {
          requestStarts.push(clock)
          clock += 1500
        }
        return { result: batch.map(entry) }
      }
    },
    catalog,
    catalogStatus: status,
    now: () => clock,
    distributionWait: async (ms) => { waits.push(ms); clock += ms }
  })
  service.updateRuntime({ enabled: true })
  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  trackDistribution = true

  await service.loadDistribution()

  assert.deepEqual(requestStarts, [0, 1500])
  assert.deepEqual(waits, [])
})

test('新查价立即取消价格分布等待且旧状态不能覆盖新物品', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const oldIds = Array.from({ length: 30 }, (_, index) => `old${index}`)
  let searchCalls = 0
  let oldFetchCalls = 0
  let notifyWaitStarted
  const waitStarted = new Promise((resolve) => { notifyWaitStarted = resolve })
  const entry = (id) => ({
    id,
    listing: { account: { name: id }, price: { amount: 1, currency: 'chaos' } }
  })
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => {
        searchCalls += 1
        return searchCalls === 1
          ? { id: 'old-query', total: oldIds.length, result: oldIds }
          : { id: 'new-query', total: 0, result: [] }
      },
      fetch: async (queryId, batch) => {
        if (queryId === 'old-query') oldFetchCalls += 1
        return { result: batch.map(entry) }
      }
    },
    catalog,
    catalogStatus: status,
    now: () => 0,
    distributionWait: (_ms, signal) => new Promise((resolve, reject) => {
      notifyWaitStarted()
      signal.addEventListener('abort', () => reject(new DOMException('查询已取消', 'AbortError')), { once: true })
    })
  })
  service.updateRuntime({ enabled: true })
  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  const distributionResult = service.loadDistribution().catch((error) => error)
  await waitStarted

  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n神圣石' })
  const cancellation = await distributionResult

  assert.equal(cancellation.name, 'AbortError')
  assert.equal(oldFetchCalls, 2)
  assert.equal(service.latest.result.queryId, 'new-query')
  assert.deepEqual(service.latest.remainingResultIds, [])
})

test('价格分布遇到官方限流时保留已抓取样本和待抓取 ID', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = Array.from({ length: 25 }, (_, index) => `limited${index}`)
  let fetchCalls = 0
  const updates = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'limited-query', total: ids.length, result: ids }),
      fetch: async (_queryId, batch) => {
        fetchCalls += 1
        if (fetchCalls === 2) {
          const error = new Error('国服交易接口已限制请求频率，请在 7 秒后重试')
          error.code = 'RATE_LIMITED'
          error.details = { retryAfter: 7, retryAt: 17_000 }
          throw error
        }
        return { result: batch.map((id) => ({ id, listing: { account: { name: id }, price: { amount: 1, currency: 'chaos' } } })) }
      }
    },
    catalog,
    catalogStatus: status,
    distributionWait: async () => {},
    overlay: { create() {}, update: (snapshot) => updates.push(structuredClone(snapshot)) }
  })
  service.updateRuntime({ enabled: true })
  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  const partial = await service.loadDistribution()
  assert.equal(partial.rawEntries.length, 10)
  assert.equal(partial.remainingResultIds.length, 15)
  assert.equal(partial.result.distribution.complete, false)
  assert.equal(partial.rateLimit.details.retryAfter, 7)
  assert.equal(updates.at(-1).status, 'ready')
  assert.equal(updates.at(-1).rateLimit.code, 'RATE_LIMITED')
})

test('连续查询时迟到的旧请求不能覆盖新物品', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let resolveFirst
  let searches = 0
  const firstSearch = new Promise((resolve) => { resolveFirst = resolve })
  const overlayStates = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => (++searches === 1 ? firstSearch : { id: 'new-query', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    overlay: {
      create: (state) => overlayStates.push(state),
      update: (state) => overlayStates.push(state)
    }
  })
  service.updateRuntime({ enabled: true })
  const itemText = (name) => `物品类别: 通货\n稀 有 度: 普通\n${name}\n--------`
  const oldRequest = service.check({ league: '测试赛季', text: itemText('旧物品') }).catch((error) => error)
  await Promise.resolve()
  const newest = await service.check({ league: '测试赛季', text: itemText('新物品') })
  resolveFirst({ id: 'old-query', total: 0, result: [] })
  const oldError = await oldRequest

  assert.equal(oldError.name, 'AbortError')
  assert.equal(newest.model.item.name, '新物品')
  assert.equal(service.latest.model.item.name, '新物品')
  assert.equal(overlayStates.at(-1).model.item.name, '新物品')
})

test('官方市集跳转使用搜索返回的 query ID', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let openedUrl = ''
  const actions = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'queryABC123', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    overlay: {
      create: () => {},
      update: () => {},
      preserveForExternalAction: () => actions.push('preserve'),
      close: (reason) => actions.push(`close:${reason}`)
    },
    shell: {
      openExternal: async (url) => {
        actions.push('open')
        openedUrl = url
      }
    }
  })
  service.updateRuntime({ enabled: true })
  await service.check({
    league: 'S29 测试赛季',
    text: '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------'
  })
  await service.openOfficial()
  assert.equal(openedUrl, 'https://poe.game.qq.com/trade/search/S29%20%E6%B5%8B%E8%AF%95%E8%B5%9B%E5%AD%A3/queryABC123')
  assert.doesNotMatch(openedUrl, /\?q=/)
  assert.deepEqual(actions, [
    'preserve',
    'open',
    `close:${PRICE_CHECK_OVERLAY_CLOSE_REASONS.EXTERNAL_ACTION}`
  ])

  actions.length = 0
  service.shell.openExternal = async () => {
    actions.push('open')
    throw new Error('browser unavailable')
  }
  await assert.rejects(() => service.openOfficial(), /browser unavailable/)
  assert.deepEqual(actions, ['preserve', 'open'])
})

test('陈旧状态按生成时间计算', async () => {
  const raw = JSON.parse(await readFile(catalogPath, 'utf8'))
  assert.equal(tradeCatalogStatus(raw, Date.parse('2027-07-29T00:00:00Z')).stale, true)
})


test('物品稀有度筛选支持 7 种官方选项并兼容默认回退与 rerun 修改', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const magicItem = {
    category: '药剂',
    rarity: '魔法',
    name: '炼金术士的水银药剂',
    baseName: '水银药剂',
    level: 85,
    modifiers: []
  }
  const model = createPriceCheckModel(magicItem, catalog)
  assert.equal(model.rarityFilter, 'nonunique')
  assert.equal(buildOfficialTradeQuery(model).query.filters.type_filters.filters.rarity.option, 'nonunique')

  for (const option of ['normal', 'magic', 'rare', 'unique', 'uniquefoil', 'nonunique']) {
    const edited = sanitizePriceCheckModel({ ...model, rarityFilter: option }, catalog, model.facts, model.item.category, model)
    assert.equal(edited.rarityFilter, option)
    const body = buildOfficialTradeQuery(edited)
    assert.equal(body.query.filters.type_filters.filters.rarity.option, option)
  }

  const anyEdited = sanitizePriceCheckModel({ ...model, rarityFilter: 'any' }, catalog, model.facts, model.item.category, model)
  assert.equal(anyEdited.rarityFilter, 'any')
  assert.equal(buildOfficialTradeQuery(anyEdited).query.filters.type_filters.filters.rarity, undefined)

  // 非法或缺失 rarityFilter 时按物品原稀有度安全回退，兼容旧模型
  const fallbackInvalid = sanitizePriceCheckModel({ ...model, rarityFilter: 'invalid_value' }, catalog, model.facts, model.item.category, model)
  assert.equal(fallbackInvalid.rarityFilter, 'nonunique')
  const legacyModel = structuredClone(model)
  delete legacyModel.rarityFilter
  assert.equal(buildOfficialTradeQuery(legacyModel).query.filters.type_filters.filters.rarity.option, 'nonunique')

  // 普通传奇装备默认 any，可切换为 uniquefoil 查闪耀传奇
  const uniqueModel = createPriceCheckModel({
    category: '腰带',
    rarity: '传奇',
    name: '猎首',
    baseName: '皮革腰带',
    level: 85,
    modifiers: []
  }, catalog)
  assert.equal(uniqueModel.rarityFilter, 'any')
  assert.equal(buildOfficialTradeQuery(uniqueModel).query.filters.type_filters.filters.rarity, undefined)
  uniqueModel.rarityFilter = 'uniquefoil'
  assert.equal(buildOfficialTradeQuery(uniqueModel).query.filters.type_filters.filters.rarity.option, 'uniquefoil')

  // 通过 service.rerun 提交修改后的稀有度筛选
  const searches = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async (_league, body) => {
        searches.push(body)
        return { id: 'q-rarity', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const opened = await service.check({
    league: 'Standard',
    text: '物品类别: 药剂\n稀 有 度: 魔法\n炼金术士的水银药剂\n--------\n物品等级: 85',
    execute: false,
    queryImmediately: false
  })
  assert.equal(opened.model.rarityFilter, 'nonunique')
  const rerunModel = structuredClone(opened.model)
  rerunModel.rarityFilter = 'magic'
  await service.rerun({ league: 'Standard', model: rerunModel })
  assert.equal(searches[0].query.filters.type_filters.filters.rarity.option, 'magic')
})

test('price check preserves official leading/trailing whitespace in trade query name and type', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const patches = JSON.parse(await readFile(path.resolve('electron/modules/analysisRules/catalogPatches.json'), 'utf8'))

  // 1. 官方 /api/trade/data/items 导入时保留原始带空格的 queryName / queryType，同时规整展示字段
  const minimalStats = {
    result: [{
      id: 'explicit',
      entries: Array.from({ length: 120 }, (_, i) => ({
        id: `explicit.stat_${100000 + i}`,
        text: `测试词缀 #_${i}`,
        type: 'explicit'
      }))
    }]
  }
  const officialItemsPayload = {
    result: [
      {
        id: 'accessory',
        entries: [
          { name: '饥饿之环 ', type: '潜能之戒', text: '饥饿之环  潜能之戒', flags: { unique: true } },
          { type: '潜能之戒' }
        ]
      },
      {
        id: 'card',
        entries: [{ type: ' 暴虐之灵' }]
      },
      {
        id: 'monster',
        entries: [{ type: '觉醒者托尔曼 ' }]
      }
    ]
  }
  const generated = createCnOfficialTradeCatalog(catalog, minimalStats, Date.now(), officialItemsPayload)
  const hungryLoopEntry = generated.catalog.items.find((entry) => entry.unique && entry.name === '饥饿之环')
  assert.equal(hungryLoopEntry?.baseType, '潜能之戒')
  assert.equal(hungryLoopEntry?.queryName, '饥饿之环 ')
  assert.equal(hungryLoopEntry?.queryType, undefined)
  const cardEntry = generated.catalog.items.find((entry) => entry.baseType === '暴虐之灵')
  assert.equal(cardEntry?.queryType, ' 暴虐之灵')
  const monsterEntry = generated.catalog.items.find((entry) => entry.baseType === '觉醒者托尔曼')
  assert.equal(monsterEntry?.queryType, '觉醒者托尔曼 ')

  // 2. 模拟老客户端本地目录（无 queryName/queryType）叠加云端热更补丁后查价「饥饿之环」
  const legacyCatalog = structuredClone(catalog)
  for (const entry of legacyCatalog.items) {
    delete entry.queryName
    delete entry.queryType
  }
  const patchedCatalog = applyCatalogPatch(legacyCatalog, patches.cn)

  const hungryLoopText = [
    '物品类别: 戒指',
    '稀 有 度: 传奇',
    '饥饿之环 ',
    '潜能之戒',
    '--------',
    '需求:',
    '等级: 70',
    '--------',
    '插槽: W ',
    '--------',
    '物品等级: 82',
    '--------',
    '{ 基底属性 }',
    '有 1 个插槽 — 数值不可调整',
    '--------',
    '{ 传奇属性 }',
    '当插槽内未腐化的辅助宝石达到最大等级时吞噬该宝石',
    '可以吞噬 4 个未腐化的辅助宝石',
    '尚未吞噬任何宝石'
  ].join('\n')
  const hungryLoopItem = parseItemInfo(hungryLoopText)
  assert.equal(hungryLoopItem.name, '饥饿之环')
  const hungryLoopModel = createPriceCheckModel(hungryLoopItem, patchedCatalog)
  assert.equal(hungryLoopModel.identity.name, '饥饿之环')
  assert.equal(hungryLoopModel.identity.queryName, '饥饿之环 ')
  const hungryLoopQuery = buildOfficialTradeQuery(hungryLoopModel)
  assert.equal(hungryLoopQuery.query.name, '饥饿之环 ')
  assert.equal(hungryLoopQuery.query.type, '潜能之戒')

  // 3. 未鉴定潜能之戒通过 resolveIdentity 选中「饥饿之环」（老宿主不透传 queryName）仍能通过 sanitizePriceCheckModel 补回尾随空格
  const searches = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async (_league, body) => {
        searches.push(body)
        return { id: 'q-hungry', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog: patchedCatalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const unidOpened = await service.check({
    league: 'S31赛季',
    text: '物品类别: 戒指\n稀 有 度: 传奇\n潜能之戒\n--------\n物品等级: 82\n--------\n未鉴定',
    execute: true,
    queryImmediately: true
  })
  const hungryCandidate = unidOpened.model.identityResolution.candidates.find((c) => c.name === '饥饿之环')
  assert.ok(hungryCandidate)
  await service.resolveIdentity(hungryCandidate.key)
  assert.equal(searches[0].query.name, '饥饿之环 ')
  assert.equal(searches[0].query.type, '潜能之戒')

  // 4. 前导空格命运卡与国际服尾随空格野兽同样保留原始 queryType
  const cardModel = createPriceCheckModel(parseItemInfo('物品类别: 命运卡\n稀 有 度: 命运卡\n 暴虐之灵\n--------\n堆叠数量: 1/5'), patchedCatalog)
  assert.equal(buildOfficialTradeQuery(cardModel).query.type, ' 暴虐之灵')

  const { catalog: intlCatalog } = await loadTradeCatalog(path.resolve('electron/modules/priceCheck/catalog.international.json'))
  const legacyIntlCatalog = structuredClone(intlCatalog)
  for (const entry of legacyIntlCatalog.items) delete entry.queryType
  const patchedIntlCatalog = applyCatalogPatch(legacyIntlCatalog, patches.international)
  const monsterModel = createPriceCheckModel({
    category: '物品化魔物',
    rarity: '稀有',
    name: 'Blood Stasis',
    baseName: 'Blood Stasis',
    level: 83,
    modifiers: []
  }, patchedIntlCatalog)
  assert.equal(buildOfficialTradeQuery(monsterModel).query.type, 'Blood Stasis ')
})

test('国服目录严格隔离 international 独有词缀、清洗残缺标签并防止在线刷新回流', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  assert.equal(catalog.stats.some((entry) => entry.availability === 'international'), false)
  assert.equal(
    catalog.stats.some((entry) => (entry.matchers || []).some((m) => /<[a-zA-Z][a-zA-Z0-9_]*>|\}/.test(m))),
    false,
    '国服目录不得残留 <gemitem> 等残缺占位符标签'
  )

  // 运行时对人为注入的 availability: 'international' 条目同样严格隔离
  const syntheticCatalog = {
    schemaVersion: 5,
    provider: 'poe-cn',
    locale: 'zh-CN',
    items: [],
    stats: [
      {
        key: 'intl-only',
        label: '国际服独有测试词缀',
        availability: 'international',
        matchers: ['国际服独有测试词缀 +#'],
        ids: { explicit: 'explicit.stat_999000111' }
      },
      {
        key: 'cn-ok',
        label: '国服可用测试词缀',
        availability: 'both',
        matchers: ['国服可用测试词缀 +#'],
        ids: { explicit: 'explicit.stat_999000222' }
      }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: []
  }
  assert.equal(isCatalogStatQueryable(syntheticCatalog, 'explicit.stat_999000111'), false)
  assert.equal(isCatalogStatQueryable(syntheticCatalog, 'explicit.stat_999000222'), true)
  assert.equal(resolveCatalogStat(syntheticCatalog, '国际服独有测试词缀 +10', 'explicit').match, null)
  assert.equal(resolveCatalogStat(syntheticCatalog, '国服可用测试词缀 +10', 'explicit').match?.id, 'explicit.stat_999000222')

  // 在线 refreshCatalog (createOfficialTradeCatalog) 不得把缺失的 international 词条回流
  const baseWithIntl = structuredClone(catalog)
  baseWithIntl.stats.push({
    key: 'intl-only',
    label: '国际服独有测试词缀',
    availability: 'international',
    matchers: ['国际服独有测试词缀 +#'],
    ids: { explicit: 'explicit.stat_999000111' }
  })
  const liveCnEntries = catalog.stats
    .filter((entry) => entry.ids?.explicit)
    .slice(0, 1200)
    .map((entry) => ({
      id: Array.isArray(entry.ids.explicit) ? entry.ids.explicit[0] : entry.ids.explicit,
      text: entry.matchers[0],
      type: 'explicit'
    }))
  const refreshed = createOfficialTradeCatalog(baseWithIntl, {
    result: [{ label: 'Explicit', entries: liveCnEntries }]
  })
  assert.equal(refreshed.catalog.stats.some((s) => s.ids?.explicit === 'explicit.stat_999000111'), false)
  assert.equal(refreshed.catalog.stats.some((s) => s.ids?.explicit === liveCnEntries[0].id), true)
})

test('国服靴子勾选护甲百分比时按区域词缀查询，保留传奇名称和下限', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const item = parseItemInfo(`物品类别: 靴子
稀 有 度: 传奇
卡胡图罗阿之确信
远古胫甲
--------
护甲: 360 (augmented)
--------
物品等级: 85
--------
该装备的护甲提高 128%
移动速度减慢 5%
晕眩回复和格挡回复提高 188%
不受伤害异常状态影响`)
  const trusted = createPriceCheckModel(item, catalog)
  const submitted = structuredClone(trusted)
  const armour = submitted.stats.find(stat => stat.text === '该装备的护甲提高 128%')
  armour.enabled = !armour.enabled
  const clean = sanitizePriceCheckModel(submitted, catalog, trusted.facts, trusted.item.category, trusted)
  const { query } = JSON.parse(JSON.stringify(buildOfficialTradeQuery(clean)))
  assert.equal(query.name, '卡胡图罗阿之确信')
  assert.equal(query.type, '远古胫甲')
  assert.deepEqual(query.stats[0].filters, [
    { id: 'explicit.stat_1062208444', value: { min: 128 }, disabled: false }
  ])
})

test('武器/护甲/盾牌/长杖/药剂区域词缀精确分域与官方原生优先、国服负值与国际服 reduced 负向全覆盖', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)
  const { catalog: intlCatalog } = await loadTradeCatalog(path.resolve('electron/modules/priceCheck/catalog.international.json'))

  // 1. 手套攻速/命中必须走全局，而非武器 local
  const glovesModel = createPriceCheckModel(parseItemInfo(`物品类别: 手套
稀 有 度: 稀有
测试战手
术士手套
--------
能量护盾: 82
--------
物品等级: 85
--------
攻击速度加快 16%
+320 命中值
该装备的能量护盾提高 80%`), catalog)
  assert.equal(glovesModel.stats.find((s) => s.type === 'explicit' && s.text.includes('攻击速度'))?.id, 'explicit.stat_681332047')
  assert.equal(glovesModel.stats.find((s) => s.type === 'explicit' && s.text.includes('命中值'))?.id, 'explicit.stat_803737631')
  assert.equal(glovesModel.stats.find((s) => s.type === 'explicit' && s.text.includes('能量护盾'))?.id, 'explicit.stat_4015621042')

  // 2. 武器攻速走武器 local，武器护甲% 走全局
  const weaponModel = createPriceCheckModel(parseItemInfo(`物品类别: 单手剑
稀 有 度: 稀有
测试宝剑
宝石细剑
--------
物理伤害: 40-75
每秒攻击次数: 1.85
--------
物品等级: 85
--------
攻击速度加快 20%
护甲提高 30%`), catalog)
  assert.equal(weaponModel.stats.find((s) => s.type === 'explicit' && s.text.includes('攻击速度'))?.id, 'explicit.stat_210067635')
  assert.equal(weaponModel.stats.find((s) => s.type === 'explicit' && s.text.includes('护甲提高'))?.id, 'explicit.stat_2866361420')

  // 3. 盾牌/长杖括号后缀剥离且严格限定装备类别
  assert.equal(
    resolveCatalogStat(catalog, '该装备 +6% 攻击格挡率', 'explicit', { category: '盾', localDomain: 'armour' }).match?.id,
    'explicit.stat_4253454700'
  )
  assert.equal(
    resolveCatalogStat(catalog, '该装备 +6% 攻击格挡率', 'explicit', { category: '手套', localDomain: 'armour' }).match,
    null
  )
  assert.equal(
    resolveCatalogStat(catalog, '持长杖时攻击伤害格挡几率 +18%', 'implicit', { category: '长杖', localDomain: 'weapon' }).match?.id,
    'implicit.stat_1001829678'
  )
  assert.equal(
    resolveCatalogStat(catalog, '持长杖时攻击伤害格挡几率 +18%', 'implicit', { category: '单手剑', localDomain: 'weapon' }).match,
    null
  )

  // 4. 药剂不进入 localDomain，自身词缀正常命中且不误吸护甲/武器 local
  const flaskModel = createPriceCheckModel(parseItemInfo(`物品类别: 功能药剂
稀 有 度: 魔法
药剂师的水银药剂
--------
物品等级: 84
--------
药剂充能获取提高 40%`), catalog)
  assert.equal(flaskModel.unknownStats.length, 0)
  assert.equal(flaskModel.stats.find((s) => s.text.includes('药剂充能获取'))?.id, 'explicit.stat_1452809865')

  // 5. 国服 +# 负值词缀（卡兰德反转 / 赌神）正常匹配并保留负值
  const negativeRes = resolveCatalogStat(catalog, '-25% 火焰抗性', 'explicit', { category: '戒指', localDomain: 'none' })
  assert.equal(negativeRes.match?.id, 'explicit.stat_3372524247')
  assert.deepEqual(negativeRes.match?.values, [-25])

  // 6. 国际服目录补齐 negatedMatchers，reduced 词缀命中并输出负值乘数
  const intlReducedMove = resolveCatalogStat(intlCatalog, '10% reduced Movement Speed', 'explicit', { category: 'Boots', localDomain: 'armour' })
  assert.equal(intlReducedMove.match?.id, 'explicit.stat_2250533757')
  assert.equal(intlReducedMove.match?.valueMultiplier, -1)
  assert.deepEqual(intlReducedMove.match?.values, [-10])

  const intlReducedAttr = resolveCatalogStat(intlCatalog, '20% reduced Attribute Requirements', 'explicit', { category: 'Body Armour', localDomain: 'armour' })
  assert.equal(intlReducedAttr.match?.id, 'explicit.stat_3639275092')
  assert.equal(intlReducedAttr.match?.valueMultiplier, -1)

  // 7. 官方原生主文案优先于第三方扩展别名，同时 mergeClipboardStatMatchers 拦截跨词缀污染
  const pollutedBase = {
    schemaVersion: 5,
    game: 'poe1',
    provider: 'poe-cn',
    locale: 'zh-CN',
    gameVersion: '3.30.0',
    generatedAt: new Date().toISOString(),
    pseudoRuleVersion: catalog.pseudoRuleVersion,
    pseudoRuleSource: catalog.pseudoRuleSource,
    sources: [],
    items: [],
    stats: [
      { key: 'a', label: '加快', matchers: ['每个狂怒球使攻击速度加快 #%'], ids: { explicit: 'explicit.stat_3548561213' } },
      { key: 'b', label: '减慢', matchers: ['每个狂怒球使攻击速度减慢 #%'], ids: { explicit: 'explicit.stat_269590092' } }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: []
  }
  const merged = mergeClipboardStatMatchers(pollutedBase, [
    { text: '每个狂怒球使攻击速度减慢 #%', tradeIds: ['explicit.stat_3548561213'] },
    { text: '<gemitem>#}', tradeIds: ['explicit.stat_3548561213'] }
  ])
  assert.equal(merged.audit.crossStatPollutedBlocked, 1)
  assert.equal(merged.audit.unusableMatchers, 1)
  assert.equal(
    merged.catalog.stats.find((s) => s.ids.explicit === 'explicit.stat_3548561213').matchers.includes('每个狂怒球使攻击速度减慢 #%'),
    false
  )
})

test('国服永久区与手动 D:C 汇率优先级、本服一键采样与国服报错可观测性', async () => {
  // 1. 永久区判定
  assert.equal(isPermanentLeagueName('永久区'), true)
  assert.equal(isPermanentLeagueName('永久专家'), true)
  assert.equal(isPermanentLeagueName('Standard'), true)
  assert.equal(isPermanentLeagueName('Hardcore'), true)
  assert.equal(isPermanentLeagueName('S30赛季'), false)
  assert.equal(isPermanentLeagueName('Mirage'), false)

  // 2. 采样中位数/众数稳健估算：去本人、按卖家去重、剔除极低钓鱼价与极端高价
  const sampled = computeRobustDcSampleRate([
    { listing: { account: { name: 'me' }, price: { amount: 10, currency: 'chaos' } } },
    { listing: { account: { name: 'fixer1' }, price: { amount: 50, currency: 'chaos' } } },
    { listing: { account: { name: 'fixer2' }, price: { amount: 60, currency: 'chaos' } } },
    { listing: { account: { name: 's1' }, price: { amount: 240, currency: 'chaos' } } },
    { listing: { account: { name: 's1' }, price: { amount: 245, currency: 'chaos' } } },
    { listing: { account: { name: 's2' }, price: { amount: 250, currency: 'chaos' } } },
    { listing: { account: { name: 's3' }, price: { amount: 255, currency: 'chaos' } } },
    { listing: { account: { name: 's4' }, price: { amount: 260, currency: 'chaos' } } },
    { listing: { account: { name: 's5' }, price: { amount: 265, currency: 'chaos' } } },
    { listing: { account: { name: 'whale' }, price: { amount: 9999, currency: 'chaos' } } }
  ], 'me')
  assert.equal(sampled.value >= 240 && sampled.value <= 265, true, `稳健采样率应在 240-265 区间，实际 ${sampled.value}`)
  assert.equal(sampled.sampleCount >= 4, true)

  // 3. 赛季与手动 D:C 优先级 + 一键采样 + 国服 unknownStats / HTTP 400 可观测性
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  let autoDcCalls = 0
  let force400 = false
  const sampleSearchLeagues = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      server: { id: 'cn', label: '国服' },
      getRecommendedDelayMs: () => 0,
      clearCache() {},
      search: async (league, query) => {
        if (query?.query?.type === '神圣石') {
          sampleSearchLeagues.push(league)
          return { id: 'q-dc', total: 6, result: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'] }
        }
        if (force400) {
          const err = new Error('官方市集拒绝查询（HTTP 400）：Invalid query')
          err.code = 'API_INCOMPATIBLE'
          err.details = { status: 400 }
          throw err
        }
        return { id: 'q-item', total: 0, result: [] }
      },
      fetch: async (queryId) => {
        if (queryId === 'q-dc') {
          return {
            result: [
              { id: 'd1', listing: { account: { name: 'f1' }, price: { amount: 120, currency: 'chaos' } } },
              { id: 'd2', listing: { account: { name: 's1' }, price: { amount: 310, currency: 'chaos' } } },
              { id: 'd3', listing: { account: { name: 's2' }, price: { amount: 320, currency: 'chaos' } } },
              { id: 'd4', listing: { account: { name: 's3' }, price: { amount: 320, currency: 'chaos' } } },
              { id: 'd5', listing: { account: { name: 's4' }, price: { amount: 330, currency: 'chaos' } } },
              { id: 'd6', listing: { account: { name: 's5' }, price: { amount: 340, currency: 'chaos' } } }
            ]
          }
        }
        return { result: [] }
      }
    },
    dcRateProvider: async () => {
      autoDcCalls += 1
      return { valid: true, chaosValue: 185, observedAt: new Date().toISOString() }
    },
    distributionWait: async () => {},
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true, league: 'S30赛季' })

  // 当前挑战赛季：历史 manualDcRate / manualDcRateOverride 一律忽略，自动行情直接生效
  service.updateSettings({ manualDcRate: 500, manualDcRateOverride: true })
  await service.refreshDcRate('S30赛季')
  assert.equal(autoDcCalls, 1)
  assert.equal(service.currentDcRate('S30赛季').value, 185)
  assert.equal(service.currentDcRate('S30赛季').source, 'cn-price-db')

  // 切到永久区：不再调用挑战赛季价格库，自动静默使用本服市集采样（不被当前赛季 185 或历史手动值覆盖）
  service.updateRuntime({ enabled: true, league: '永久区' })
  if (service.dcRatePending) await service.dcRatePending
  service.updateSettings({ manualDcRate: 420, manualDcRateOverride: true })
  await service.refreshDcRate('永久区')
  assert.equal(autoDcCalls, 1, '永久区不应再请求挑战赛季价格库')
  assert.deepEqual(sampleSearchLeagues, ['永久区'])
  assert.equal(service.currentDcRate('永久区').value, 320)
  assert.equal(service.currentDcRate('永久区').source, 'trade-sample')

  // 显式调用本服采样同样返回 320
  const sampleRes = await service.sampleLeagueDcRate({ league: '永久区' })
  assert.equal(sampleRes.dcRate.source, 'trade-sample')
  assert.equal(sampleRes.dcRate.value, 320)

  // 国服 unknownStats 记录到 errorLog
  await service.check({
    league: '永久区',
    text: `物品类别: 戒指
稀 有 度: 稀有
测试戒指
珊瑚戒指
--------
物品等级: 80
--------
+50 最大生命
这是一条完全虚构的未知国服测试词缀 +99`
  })
  assert.ok(service.getErrorLog().entries.some((entry) => entry.code === 'CN_STATS_PARTIAL'))

  // HTTP 400 时将本次查询命中的 stat ID 列表摘要附入 errorLog
  force400 = true
  await assert.rejects(() => service.check({
    league: '永久区',
    options: { initialSelection: 'all' },
    text: `物品类别: 戒指
稀 有 度: 稀有
测试戒指
珊瑚戒指
--------
物品等级: 80
--------
+50 最大生命`
  }))
  const badReqEntry = service.getErrorLog().entries.find((entry) => entry.code === 'API_INCOMPATIBLE')
  assert.ok(badReqEntry)
  assert.ok(Array.isArray(badReqEntry.details?.queriedStatIds) && badReqEntry.details.queriedStatIds.length > 0)
})

test('审查回归：宿主层剥离历史手动 DC 字段、采样持久化与切回赛季自动刷新、在线刷新保留极值别名及复数类别与同极性清理', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const { catalog: intlCatalog } = await loadTradeCatalog(path.resolve('electron/modules/priceCheck/catalog.international.json'))

  // 1. P0-2：即使旧云端分析规则包仍返回 manualDcRate / manualDcRateOverride，宿主层 sanitizeOptions 也必须彻底剥离
  const legacyRuleService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }), registerCacheClearer: () => {} },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    catalog,
    catalogStatus: status,
    analysisRules: {
      call: (method, arg) => {
        if (method === 'sanitizePriceCheckOptions') {
          return sanitizePriceCheckOptions(arg)
        }
        return undefined
      }
    }
  })
  const legacyUpdated = legacyRuleService.updateSettings({ manualDcRate: 300, manualDcRateOverride: true })
  assert.equal(legacyUpdated.options.manualDcRate, undefined)
  assert.equal(legacyUpdated.options.manualDcRateOverride, undefined)
  assert.equal(legacyRuleService.currentDcRate('S30赛季').source, 'unavailable')
  assert.equal(legacyRuleService.currentDcRate('S30赛季').value, null)

  // 2. P1-2：模拟国服全量在线 refreshCatalog 后，18 条 0-占位符极值别名与长杖格挡别名全部保留
  const groupsByType = new Map()
  for (const s of catalog.stats) {
    for (const [type, raw] of Object.entries(s.ids || {})) {
      const id = Array.isArray(raw) ? raw[0] : raw
      if (!groupsByType.has(type)) groupsByType.set(type, [])
      groupsByType.get(type).push({ id, text: s.matchers[0], type })
    }
  }
  const livePayload = { result: [...groupsByType.entries()].map(([type, entries]) => ({ label: type, entries })) }
  const liveRefreshed = createOfficialTradeCatalog(catalog, livePayload).catalog
  const liveById = new Map()
  for (const s of liveRefreshed.stats) {
    for (const raw of Object.values(s.ids || {})) {
      for (const id of Array.isArray(raw) ? raw : [raw]) liveById.set(id, s.matchers)
    }
  }
  assert.ok(liveById.get('explicit.stat_4262448838')?.includes('免疫晕眩'))
  assert.ok(liveById.get('explicit.stat_1618589784')?.includes('免疫流血'))
  assert.ok(liveById.get('explicit.stat_4053951709')?.includes('不会中毒'))
  assert.ok(liveById.get('explicit.stat_2503377690')?.includes('立即回复'))
  assert.ok(liveById.get('explicit.stat_1001829678')?.includes('持长杖时攻击伤害格挡几率 #%'))

  // 3. P1-3：英文复数 Staves / Warstaves 正确识别为 weapon 域
  assert.equal(
    resolveCatalogStat(intlCatalog, '20% increased Attack Speed', 'explicit', { category: 'Staves' }).match?.id,
    'explicit.stat_210067635'
  )
  assert.equal(
    resolveCatalogStat(intlCatalog, '20% increased Attack Speed', 'explicit', { category: 'Warstaves' }).match?.id,
    'explicit.stat_210067635'
  )

  // 4. P2-2：箭袋等明确非本地类别即使带防御头部属性也不会误退回 armour 域
  const quiverModel = createPriceCheckModel({
    rarity: '稀有',
    category: '箭袋',
    name: '测试箭袋',
    baseName: '宽矢箭袋',
    armour: 12,
    modifiers: [{ type: 'explicit', text: '攻击速度加快 12%' }]
  }, catalog)
  assert.equal(quiverModel.stats.find((s) => s.type === 'explicit')?.id, 'explicit.stat_681332047')

  // 5. P2-4：国际服目录同极性历史 APT negatedMatchers 已清理
  for (const id of ['explicit.stat_607839150', 'explicit.stat_3169825297']) {
    const entry = intlCatalog.stats.find((s) => Object.values(s.ids || {}).flat().includes(id))
    assert.equal(entry?.negatedMatchers, undefined, `${id} 不应保留同极性 negatedMatchers`)
  }

  // 6. P1-4 + P2-1：采样查询携带 collapse: true、持久化落盘与重启恢复、clear() 不清空、永久区切回挑战赛季自动拉取并广播
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'poe-dc-sample-'))
  const sampleFile = path.join(tmpDir, 'dc-samples.json')
  try {
    const sampleQueries = []
    let autoRefreshCalls = 0
    const broadcasts = []
    const makeSvc = () => new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
      client: {
        server: { id: 'cn', label: '国服' },
        getRecommendedDelayMs: () => 0,
        clearCache() {},
        search: async (_league, query) => {
          sampleQueries.push(query)
          return { id: 'q-dc-persist', total: 4, result: ['a', 'b', 'c', 'd'] }
        },
        fetch: async () => ({
          result: [
            { id: 'a', listing: { account: { name: 's1' }, price: { amount: 300, currency: 'chaos' } } },
            { id: 'b', listing: { account: { name: 's2' }, price: { amount: 310, currency: 'chaos' } } },
            { id: 'c', listing: { account: { name: 's3' }, price: { amount: 315, currency: 'chaos' } } },
            { id: 'd', listing: { account: { name: 's4' }, price: { amount: 320, currency: 'chaos' } } }
          ]
        })
      },
      dcRateProvider: async () => {
        autoRefreshCalls += 1
        return { valid: true, chaosValue: 190, observedAt: new Date().toISOString() }
      },
      distributionWait: async () => {},
      sampledDcRateFile: sampleFile,
      catalog,
      catalogStatus: status
    })

    const svc1 = makeSvc()
    svc1.onDcRateChanged((snapshot) => broadcasts.push(snapshot))
    svc1.updateRuntime({ enabled: true, league: '永久区' })
    await svc1.sampleLeagueDcRate({ league: '永久区' })
    assert.equal(sampleQueries[0]?.query?.filters?.trade_filters?.filters?.collapse?.option, 'true')
    assert.equal(svc1.currentDcRate('永久区').value, 315)

    // clear() 及临时关闭查价器后采样记录仍保留
    svc1.updateRuntime({ enabled: false, league: '永久区' })
    svc1.updateRuntime({ enabled: true, league: '永久区' })
    assert.equal(svc1.currentDcRate('永久区').value, 315)
    assert.equal(svc1.currentDcRate('永久区').source, 'trade-sample')

    // 重启后新实例自动从磁盘恢复永久区采样记录
    const svc2 = makeSvc()
    assert.equal(svc2.currentDcRate('永久区').value, 315)
    assert.equal(svc2.currentDcRate('永久区').source, 'trade-sample')

    // 从永久区切回挑战赛季：updateRuntime 自动异步触发 refreshDcRate 并广播给主窗口
    svc1.updateRuntime({ enabled: true, league: 'S30赛季' })
    await svc1.dcRatePending
    assert.equal(autoRefreshCalls, 1)
    assert.equal(svc1.currentDcRate('S30赛季').value, 190)
    assert.equal(svc1.currentDcRate('S30赛季').source, 'cn-price-db')
    assert.ok(broadcasts.some((snap) => snap?.value === 190 && snap?.source === 'cn-price-db'))
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('前端生效 D:C 徽章展示与后端纯自动 currentDcRate 完全一致（历史手动值不再覆盖自动汇率）', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: false, accountName: '' }), registerCacheClearer: () => {} },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    catalog,
    catalogStatus: status
  })

  // 1. 永久区即使旧配置带有 manualDcRate，后端和前端均平滑忽略，返回 unavailable（绝不泄漏挑战赛季 cn-price-db）
  service.updateRuntime({ enabled: true, league: '永久区' })
  const updated = service.updateSettings({ manualDcRate: 320, manualDcRateOverride: true })
  assert.equal(updated.dcRate.value, null)
  assert.equal(updated.dcRate.source, 'unavailable')
  assert.equal(updated.dcRate.permanentLeague, true)

  for (const staleStatus of [
    null,
    { value: null, source: 'unavailable', league: '永久区', permanentLeague: true },
    { value: 393.5, source: 'cn-price-db', league: 'S31赛季', permanentLeague: false }
  ]) {
    const shown = resolveDisplayDcRate({
      statusDcRate: staleStatus,
      league: '永久区',
      manualDcRate: 320,
      manualDcRateOverride: true
    })
    assert.equal(shown.value, null)
    assert.equal(shown.source, 'unavailable')
    assert.equal(shown.permanentLeague, true)
  }

  // 2. 永久区存在本服自动采样记录时，正常展示本服采样；历史手动值绝不覆盖
  const sampledStatus = { value: 345, source: 'trade-sample', league: '永久区', permanentLeague: true, updatedAt: '2026-12-17T12:00:00.000Z' }
  const shownSample = resolveDisplayDcRate({
    statusDcRate: sampledStatus,
    league: '永久区',
    manualDcRate: 320,
    manualDcRateOverride: true
  })
  assert.equal(shownSample.value, 345)
  assert.equal(shownSample.source, 'trade-sample')

  // 3. 国服 S31赛季 命中价格库时直接展示价格库汇率
  const s31Shown = resolveDisplayDcRate({
    statusDcRate: { value: 393.5, source: 'cn-price-db', league: 'S31赛季', updatedAt: '2026-12-19T20:32:11.142Z' },
    league: 'S31赛季',
    manualDcRate: 999,
    manualDcRateOverride: true
  })
  assert.equal(s31Shown.value, 393.5)
  assert.equal(s31Shown.source, 'cn-price-db')

  // 4. 国际服 Standard 赛季允许展示 poe.ninja 自动汇率
  const intlShown = resolveDisplayDcRate({
    statusDcRate: { value: 215, source: 'poe.ninja', league: 'Standard', updatedAt: '2026-12-20T01:00:00.000Z' },
    league: 'Standard',
    serverId: 'international'
  })
  assert.equal(intlShown.value, 215)
  assert.equal(intlShown.source, 'poe.ninja')
})

test('全自动 D:C 汇率：S31赛季优先国服价格库、并发单飞去重、官方通货交易所 /exchange 兜底与静默容错', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)

  // 1. 并发单飞去重 + S31赛季命中价格库，不落到官方市集采样
  let providerCalls = 0
  let exchangeCalls = 0
  const svc1 = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      exchange: async () => {
        exchangeCalls += 1
        return { id: 'ex-unused', result: {} }
      }
    },
    catalog,
    catalogStatus: status,
    dcRateProvider: async (league) => {
      providerCalls += 1
      await new Promise((r) => setTimeout(r, 20))
      return { valid: true, chaosValue: 393.5, source: 'cn-price-db', league, observedAt: '2026-12-19T20:32:11.142Z' }
    }
  })
  const [r1, r2, r3] = await Promise.all([
    svc1.refreshDcRate('S31赛季'),
    svc1.refreshDcRate('S31赛季'),
    svc1.refreshDcRate('S31赛季')
  ])
  assert.equal(providerCalls, 1, '同一区服+赛季并发刷新必须 single-flight 去重为 1 次请求')
  assert.equal(exchangeCalls, 0, '命中价格库时不应再请求官方市集')
  assert.equal(r1.value, 393.5)
  assert.equal(r2.value, 393.5)
  assert.equal(r3.source, 'cn-price-db')

  // 2. 价格库暂时失败时，自动静默回退到官方通货交易所 /api/trade/exchange（解析 listing.offers）
  const exchangeBodies = []
  const svc2 = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      getRecommendedDelayMs: () => 0,
      exchange: async (_league, body) => {
        exchangeBodies.push(body)
        return {
          id: 'ex-s31',
          total: 5,
          result: {
            o1: { id: 'o1', listing: { account: { name: 'a1' }, offers: [{ exchange: { currency: 'chaos', amount: 390 }, item: { currency: 'divine', amount: 1 } }] } },
            o2: { id: 'o2', listing: { account: { name: 'a2' }, offers: [{ exchange: { currency: 'chaos', amount: 790 }, item: { currency: 'divine', amount: 2 } }] } },
            o3: { id: 'o3', listing: { account: { name: 'a3' }, offers: [{ exchange: { currency: 'chaos', amount: 400 }, item: { currency: 'divine', amount: 1 } }] } },
            o4: { id: 'o4', listing: { account: { name: 'a4' }, offers: [{ exchange: { currency: 'chaos', amount: 402 }, item: { currency: 'divine', amount: 1 } }] } },
            o5: { id: 'o5', listing: { account: { name: 'me' }, offers: [{ exchange: { currency: 'chaos', amount: 10 }, item: { currency: 'divine', amount: 1 } }] } }
          }
        }
      }
    },
    catalog,
    catalogStatus: status,
    distributionWait: async () => {},
    dcRateProvider: async () => { throw new Error('price db offline') }
  })
  const fallbackRate = await svc2.refreshDcRate('S31赛季')
  assert.equal(exchangeBodies.length, 1)
  assert.deepEqual(exchangeBodies[0]?.query?.have, ['chaos'])
  assert.deepEqual(exchangeBodies[0]?.query?.want, ['divine'])
  assert.equal(exchangeBodies[0]?.engine, 'new')
  assert.equal(fallbackRate.source, 'trade-sample')
  assert.equal(fallbackRate.value, 400)
  assert.equal(svc2.getErrorLog().count, 0)

  // 3. 价格库与市集均无挂单时，后台 refreshDcRate 静默返回 unavailable，不抛错、不弹「手动填写参考值」
  const svc3 = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      getRecommendedDelayMs: () => 0,
      exchange: async () => ({ id: 'ex-empty', total: 0, result: {} }),
      search: async () => ({ id: 's-empty', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    catalog,
    catalogStatus: status,
    distributionWait: async () => {},
    dcRateProvider: async () => null
  })
  const silentRes = await svc3.refreshDcRate('S31赛季')
  assert.equal(silentRes.source, 'unavailable')
  assert.equal(silentRes.value, null)
  assert.equal(svc3.getErrorLog().count, 0)
  // 非静默直接采样报错文案中不得包含「手动填写」
  await assert.rejects(
    () => svc3.sampleLeagueDcRate({ league: 'S31赛季' }),
    (err) => !String(err?.message || '').includes('手动填写')
  )
})

test('国服魔法双后缀实验底材（FB-20261226-134C40B9）精准提取底材并防跨大类短名误伤', async () => {
  const { catalog } = await loadTradeCatalog(catalogPath)

  // 1. 工单原样文本（带详细词缀头）
  const ticketRaw = [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '齿轮戒指 哈斯特之 岩浆之',
    '--------',
    '需求:',
    '等级: 67',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 基底属性 }',
    '允许的前缀 -1',
    '允许的后缀 +1',
    '基底词缀不能改变 — 数值不可调整',
    '后缀幅度提高 25% — 数值不可调整',
    '--------',
    '{ 后缀属性 "哈斯特之" (等阶：1) — 元素, 冰霜, 抗性 ——提高 25% }',
    '+48(46-48)% 冰霜抗性',
    '{ 后缀属性 "岩浆之" (等阶：2) — 元素, 火焰, 抗性 ——提高 25% }',
    '+45(42-45)% 火焰抗性',
    '--------',
    '出售获得通货:非绑定'
  ].join('\n')
  const ticketModel = createPriceCheckModel(parseItemInfo(ticketRaw), catalog, { initialSelection: 'auto' })
  assert.equal(ticketModel.item.baseType, '齿轮戒指')
  assert.equal(ticketModel.identity.type, '齿轮戒指')
  assert.equal(ticketModel.unknownStats.length, 0)
  const ticketQuery = buildOfficialTradeQuery(ticketModel)
  assert.equal(ticketQuery.query.type, '齿轮戒指')
  assert.equal(ticketQuery.query.filters.type_filters.filters.category.option, 'accessory.ring')

  // 2. 无详细词缀头的双后缀实验戒指 + 叠加显示前缀（精良的/忆境）
  const matrix = [
    ['戒指', '齿轮戒指 哈斯特之 岩浆之', '齿轮戒指'],
    ['戒指', '螺纹戒指 哈斯特之 岩浆之', '螺纹戒指'],
    ['戒指', '渐变戒指 哈斯特之 岩浆之', '渐变戒指'],
    ['戒指', '精良的 齿轮戒指 哈斯特之 岩浆之', '齿轮戒指'],
    ['戒指', '忆境 齿轮戒指 哈斯特之 岩浆之', '齿轮戒指'],
    // 双前缀实验底材与常规魔法回归
    ['戒指', '闪耀的 坚毅的 地线戒指', '地线戒指'],
    ['戒指', '闪耀的 坚毅的 集成戒指', '集成戒指'],
    ['戒指', '闪耀的 坚毅的 复合戒指', '复合戒指'],
    ['戒指', '哈斯特之齿轮戒指', '齿轮戒指'],
    ['戒指', '坚毅的哈斯特之红玉戒指', '红玉戒指'],
    ['赏金猎人工具', '人格之基础易容工具', '基础易容工具'],
    // 带冒号底材防被短名“戒指”截断
    ['戒指', '戒指：暮色 哈斯特之 岩浆之', '戒指：暮色'],
    // 跨大类短名（奉献/狂怒/亵渎）不截胡同大类双后缀底材
    ['戒指', '齿轮戒指 奉献之 狂怒', '齿轮戒指']
  ]
  for (const [category, name, expectedBase] of matrix) {
    const parsed = parseItemInfo(`物品类别: ${category}\n稀 有 度: 魔法\n${name}\n--------\n物品等级: 85`)
    const model = createPriceCheckModel(parsed, catalog, { initialSelection: 'none' })
    assert.equal(model.identity.type, expectedBase, `${category} / ${name}`)
    assert.equal(buildOfficialTradeQuery(model).query.type, expectedBase, `query.type for ${name}`)
  }

  // 3. 含显示前缀且带详细词缀头的双后缀魔法物品
  const superiorDetailed = ticketRaw.replace('齿轮戒指 哈斯特之 岩浆之', '精良的 齿轮戒指 哈斯特之 岩浆之')
  assert.equal(createPriceCheckModel(parseItemInfo(superiorDetailed), catalog).identity.type, '齿轮戒指')

  // 4. 未知魔法戒指含跨大类短名（命运卡“奉献”、技能宝石“狂怒”/“亵渎”）不得误配跨大类底材
  for (const crossName of ['奉献 狂怒', '未知戒指 亵渎', '奉献之 狂怒']) {
    const parsed = parseItemInfo(`物品类别: 戒指\n稀 有 度: 魔法\n${crossName}\n--------\n物品等级: 85`)
    const model = createPriceCheckModel(parsed, catalog, { initialSelection: 'none' })
    assert.equal(model.identity.type, crossName, `不得跨大类误匹配: ${crossName}`)
  }

  // 5. [P1-1] 未映射大类（契约/遗物/雕像等 family === ''）的魔法物品严禁在全量目录执行句首短名匹配
  for (const [unmappedCategory, unmappedName] of [
    ['契约', '奉献 契约：新地区'],
    ['遗物', '狂怒 新遗物'],
    ['雕像', '亵渎 新雕像']
  ]) {
    const parsed = parseItemInfo(`物品类别: ${unmappedCategory}\n稀 有 度: 魔法\n${unmappedName}\n--------\n物品等级: 85`)
    const model = createPriceCheckModel(parsed, catalog, { initialSelection: 'none' })
    assert.equal(model.identity.type, unmappedName, `未映射大类不得被跨大类短名劫持: ${unmappedCategory} / ${unmappedName}`)
    assert.equal(buildOfficialTradeQuery(model).query.type, unmappedName)
  }

  // 6. [P1-3] matchByStrippingAffixes 保留最长首命中（不因后续无空格短项覆盖而误削底材）且排除 crafted 工艺词缀
  const noSpaceCollisionText = [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '冰霜之戒指：暮色',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 前缀属性 "冰霜之" (等阶：1) }',
    '+20 最大生命',
    '{ 后缀属性 "：暮色" (等阶：1) }',
    '+20% 冰霜抗性'
  ].join('\n')
  const noSpaceModel = createPriceCheckModel(parseItemInfo(noSpaceCollisionText), catalog, { initialSelection: 'none' })
  assert.equal(noSpaceModel.identity.type, '戒指：暮色')

  const craftedPrefixText = [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '哈斯特之紫晶戒指',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 后缀属性 "哈斯特之" (等阶：1) — 元素, 冰霜, 抗性 }',
    '+46% 冰霜抗性',
    '{ 已大师工艺 前缀属性 "紫晶" (等阶：1) — 生命 }',
    '+45(40-50) 最大生命'
  ].join('\n')
  const craftedPrefixParsed = parseItemInfo(craftedPrefixText)
  assert.ok(craftedPrefixParsed.modifiers.some((m) => m.type === 'crafted' && m.affixType === 'prefix' && m.name === '紫晶'))
  const craftedPrefixModel = createPriceCheckModel(craftedPrefixParsed, catalog, { initialSelection: 'none' })
  assert.equal(craftedPrefixModel.identity.type, '紫晶戒指')

  // 纯工艺前缀（无自然词缀修饰）也不得将底材“紫晶戒指”误削为“戒指”
  const craftedOnlyCollisionText = [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '紫晶戒指',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 已大师工艺 前缀属性 "紫晶" (等阶：1) — 生命 }',
    '+45(40-50) 最大生命'
  ].join('\n')
  const craftedOnlyModel = createPriceCheckModel(parseItemInfo(craftedOnlyCollisionText), catalog, { initialSelection: 'none' })
  assert.equal(craftedOnlyModel.identity.type, '紫晶戒指')
})
