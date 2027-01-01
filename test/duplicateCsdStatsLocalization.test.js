import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createLocalizationDictionary,
  createLocalizationDictionaryBuilder
} from '../electron/modules/localization/text.js'
import { OFFICIAL_DUPLICATE_CSD_STAT_GROUPS } from '../electron/modules/localization/duplicateCsdStats.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { resolveCatalogStat } from '../electron/modules/priceCheck/catalogCore.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const hash = (text) => createHash('sha256').update(String(text)).digest('hex')

const dat = (table, id, field, en, cn, tw = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en)
})

const stat = (table, id, field, en, cn, tw, variants = [{ condition: '#', handlers: '', placeholders: [] }]) => ({
  kind: 'stat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: { ids: [id], variants }
})

const FIXTURE_ENTRIES = [
  dat('baseitemtypes', 'Metadata/Items/Belts/BeltAbyss', 'Name', 'Stygian Vise', '深渊腰带', '冥河腰帶'),
  dat('clientstrings', 'ItemPopupRequirements', 'Text', 'Requirements', '需求', '需求'),
  // 模拟真实 ready.json 中已存在但与部分补全词缀共享译文的条目：
  // 1) immune_to_bleeding (cn/tw 均为 免疫流血) 与 base_cannot_gain_bleeding (cn=免疫流血, tw=流血對你沒有影響)
  stat(
    'metadata/statdescriptions/stat_descriptions.csd',
    'immune_to_bleeding',
    'variant:0',
    'You are Immune to Bleeding',
    '免疫流血',
    '免疫流血'
  ),
  // 2) offering_skill_stat_descriptions.csd 中的技能宝石描述，验证 NON_ITEM_STAT_TABLES 在物品词缀上优先命中 stat_descriptions.csd
  stat(
    'metadata/statdescriptions/offering_skill_stat_descriptions.csd',
    'offering_spells_effect_+%',
    'variant:0',
    '{0}% increased Effect of Offering',
    '奉献的效果提高 {0}%',
    '增加 {0}% 奉獻效果',
    [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
  ),
  stat(
    'metadata/statdescriptions/offering_skill_stat_descriptions.csd',
    'offering_spells_effect_+%',
    'variant:1',
    '{0}% reduced Effect of Offering',
    '奉献的效果降低 {0}%',
    '減少 {0}% 奉獻效果',
    [{ condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }]
  ),
  // 3) 常规基础属性与地图表探针条目
  stat(
    'metadata/statdescriptions/stat_descriptions.csd',
    'additional_strength',
    'variant:0',
    '{0:+d} to Strength',
    '{0:+d} 力量',
    '{0:+d} 力量',
    [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]
  ),
  stat(
    'metadata/statdescriptions/stat_descriptions.csd',
    'base_maximum_life',
    'variant:0',
    '{0:+d} to maximum Life',
    '{0:+d} 最大生命',
    '{0:+d} 最大生命',
    [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]
  ),
  stat(
    'metadata/statdescriptions/map_stat_descriptions.csd',
    'map_item_drop_quantity_+%',
    'variant:0',
    '{0}% increased Quantity of Items found in this Area',
    '该区域中物品数量增加 {0}%',
    '此區域內找到的物品數量增加 {0}%',
    [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
  )
]

const MINI_INTL_CATALOG = {
  schemaVersion: 5,
  game: 'poe1',
  locale: 'en',
  provider: 'poe-international',
  gameVersion: '3.30.0',
  generatedAt: '2026-12-20T00:00:00.000Z',
  items: [
    { key: 'belt-stygian', name: 'Stygian Vise', baseType: 'Stygian Vise', text: 'Stygian Vise', discriminator: '', category: 'accessory', unique: false }
  ],
  stats: [
    {
      key: 'official-implicit-implicit-stat-1901158930',
      label: 'Bleeding cannot be inflicted on you',
      matchers: ['Bleeding cannot be inflicted on you'],
      ids: { implicit: 'implicit.stat_1901158930' },
      refs: ['Bleeding cannot be inflicted on you']
    },
    {
      key: 'official-explicit-explicit-stat-1901158930',
      label: 'Bleeding cannot be inflicted on you',
      matchers: ['Bleeding cannot be inflicted on you'],
      ids: { explicit: 'explicit.stat_1901158930' },
      refs: ['Bleeding cannot be inflicted on you']
    },
    {
      key: 'official-explicit-explicit-stat-4080418644',
      label: '+# to Strength',
      matchers: ['+# to Strength'],
      ids: { explicit: 'explicit.stat_4080418644' },
      refs: ['+# to Strength']
    },
    {
      key: 'official-explicit-explicit-stat-3299347043',
      label: '+# to maximum Life',
      matchers: ['+# to maximum Life'],
      ids: { explicit: 'explicit.stat_3299347043' },
      refs: ['+# to maximum Life']
    },
    {
      key: 'official-explicit-explicit-stat-3191479793',
      label: '#% increased effect of Offerings',
      matchers: ['#% increased effect of Offerings'],
      ids: { explicit: 'explicit.stat_3191479793' },
      refs: ['#% increased effect of Offerings']
    }
  ],
  pseudoRules: [],
  statEquivalenceGroups: [],
  unqueryableStats: [],
  currencyLabels: {}
}

function makeResolveStatAmbiguity(catalog) {
  return (candidates, { type = 'explicit' } = {}) => {
    const matched = candidates.filter((candidate) => resolveCatalogStat(catalog, candidate, type).candidates.length > 0)
    return matched.length === 1 ? matched[0] : null
  }
}

test('Item 855：繁中/简中/英文腰带基底「流血對你沒有影響」与同源词缀完整还原并命中 implicit.stat_1901158930', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const resolveStatAmbiguity = makeResolveStatAmbiguity(MINI_INTL_CATALOG)

  const variants = [
    ['繁中原版', '流血對你沒有影響 (implicit)'],
    ['繁转简', '流血对你没有影响 (implicit)'],
    ['官简消歧', '免疫流血 (implicit)'],
    ['英文原版', 'Bleeding cannot be inflicted on you (implicit)']
  ]

  for (const [label, implicitLine] of variants) {
    const clipboard = [
      '物品種類: 腰帶',
      '稀 有 度: 稀有',
      '恐懼 枷鎖',
      '冥河腰帶',
      '--------',
      '需求:',
      '等級: 64',
      '--------',
      '物品等級: 86',
      '--------',
      implicitLine,
      '--------',
      '+45 力量',
      '+92 最大生命',
      '已汙染'
    ].join('\n')

    const resolved = dict.resolve(clipboard, {
      catalog: MINI_INTL_CATALOG,
      resolveStatAmbiguity,
      allowUnresolvedModifiers: true
    })
    assert.equal(resolved.unresolvedModifierLines, undefined, `${label} 不应产生未匹配行`)
    assert.ok(resolved.text.includes('Bleeding cannot be inflicted on you (implicit)'), `${label} 还原结果异常:\n${resolved.text}`)

    const parsed = parseItemInfo(resolved.text)
    assert.equal(parsed.baseName, 'Stygian Vise', label)
    assert.deepEqual(parsed.implicitMods, ['Bleeding cannot be inflicted on you'], label)
    const statMatch = resolveCatalogStat(MINI_INTL_CATALOG, parsed.implicitMods[0], 'implicit')
    assert.deepEqual(statMatch.candidates.map((c) => c.id), ['implicit.stat_1901158930'], label)
  }
})

test('全部 13 组官方 CSD 重名跳过词缀（含 offering_spells_effect_+% 跨表消歧与 step() 分块构建）均零遗漏还原', () => {
  const syncDict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const builder = createLocalizationDictionaryBuilder(FIXTURE_ENTRIES)
  let stepResult = { done: false }
  while (!stepResult.done) stepResult = builder.step(2)
  const chunkedDict = stepResult.dictionary
  const resolveStatAmbiguity = makeResolveStatAmbiguity(MINI_INTL_CATALOG)

  for (const [dictName, dict] of [['sync', syncDict], ['chunked', chunkedDict]]) {
    for (const group of OFFICIAL_DUPLICATE_CSD_STAT_GROUPS) {
      for (const entry of group.entries) {
        const expectedEn = entry.en
          .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2')
          .replace(/\{0:\+d\}/g, '+15')
          .replace(/\{0\}/g, '20')
        const sampleTw = entry.tw.replace(/\{0:\+d\}/g, '+15').replace(/\{0\}/g, '20')
        const sampleCn = entry.cn.replace(/\{0:\+d\}/g, '+15').replace(/\{0\}/g, '20')

        for (const [lang, rawLine] of [['tw', sampleTw], ['cn', sampleCn]]) {
          const item = [
            '物品種類: 腰帶',
            '稀 有 度: 稀有',
            '測試 腰帶',
            '冥河腰帶',
            '--------',
            '物品等級: 86',
            '--------',
            rawLine,
            '--------',
            '+45 力量'
          ].join('\n')
          const resolved = dict.resolve(item, {
            catalog: MINI_INTL_CATALOG,
            resolveStatAmbiguity,
            allowUnresolvedModifiers: true
          })
          assert.equal(resolved.unresolvedModifierLines, undefined, `${dictName}/${group.id}/${lang} 未匹配`)
          assert.ok(resolved.text.split('\n').includes(expectedEn), `${dictName}/${group.id}/${lang}: 期望 ${expectedEn}\n实际:\n${resolved.text}`)
        }
      }
    }

    // 无 catalog 时，物品上的繁中「增加 20% 奉獻效果」也应因 offering_skill_stat_descriptions 归入 NON_ITEM_STAT_TABLES 而优先命中 stat_descriptions.csd
    const noCatalogOffering = dict.resolve([
      '物品種類: 腰帶',
      '稀 有 度: 稀有',
      '測試 腰帶',
      '冥河腰帶',
      '--------',
      '物品等級: 86',
      '--------',
      '增加 20% 奉獻效果'
    ].join('\n'), { allowUnresolvedModifiers: true })
    assert.equal(noCatalogOffering.unresolvedModifierLines, undefined, `${dictName} 无目录奉献效果未匹配`)
    assert.ok(noCatalogOffering.text.includes('20% increased effect of Offerings'), noCatalogOffering.text)
  }
})

test('边界保护：空词典或无 CSD 表时不注入补全词缀；词库已原生包含该 (table, id) 时严格以原生条目为准', () => {
  const emptyDict = createLocalizationDictionary([])
  assert.throws(
    () => emptyDict.resolve('物品種類: 腰帶\n稀 有 度: 稀有\n測試\n冥河腰帶\n--------\n流血對你沒有影響 (implicit)'),
    (err) => err?.code === 'LOCALIZATION_UNRESOLVED'
  )

  const datOnlyDict = createLocalizationDictionary([
    dat('baseitemtypes', 'Metadata/Items/Belts/BeltAbyss', 'Name', 'Stygian Vise', '深渊腰带', '冥河腰帶')
  ])
  const datOnlyResolved = datOnlyDict.resolve(
    '物品種類: 腰帶\n稀 有 度: 稀有\n測試\n冥河腰帶\n--------\n物品等級: 86\n--------\n流血對你沒有影響 (implicit)',
    { allowUnresolvedModifiers: true }
  )
  assert.deepEqual(datOnlyResolved.unresolvedModifierLines, ['流血對你沒有影響 (implicit)'])

  // 若未来 ready.json 已原生导出 base_cannot_gain_bleeding，则不得重复注入覆盖原生条目
  const customNativeEntries = [
    ...FIXTURE_ENTRIES,
    stat(
      'metadata/statdescriptions/stat_descriptions.csd',
      'base_cannot_gain_bleeding',
      'variant:0',
      'Bleeding cannot be inflicted on you',
      '自定义原生简中免流血',
      '自訂原生繁中免流血'
    )
  ]
  const customDict = createLocalizationDictionary(customNativeEntries)
  const nativeOk = customDict.resolve(
    '物品種類: 腰帶\n稀 有 度: 稀有\n測試\n冥河腰帶\n--------\n物品等級: 86\n--------\n自訂原生繁中免流血 (implicit)',
    { allowUnresolvedModifiers: true }
  )
  assert.equal(nativeOk.unresolvedModifierLines, undefined)
  assert.ok(nativeOk.text.includes('Bleeding cannot be inflicted on you (implicit)'))
  const oldFallbackNotInjected = customDict.resolve(
    '物品種類: 腰帶\n稀 有 度: 稀有\n測試\n冥河腰帶\n--------\n物品等級: 86\n--------\n流血對你沒有影響 (implicit)',
    { allowUnresolvedModifiers: true }
  )
  assert.deepEqual(oldFallbackNotInjected.unresolvedModifierLines, ['流血對你沒有影響 (implicit)'])
})

test('analysisRules 云端规则 VM 沙箱一致性：打包后引擎正确还原「流血對你沒有影響」与同类重名 CSD 词缀', async () => {
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const dict = vmEngine.createLocalizationDictionary(FIXTURE_ENTRIES)
  const resolveStatAmbiguity = makeResolveStatAmbiguity(MINI_INTL_CATALOG)

  const belt = [
    '物品種類: 腰帶',
    '稀 有 度: 稀有',
    '恐懼 枷鎖',
    '冥河腰帶',
    '--------',
    '物品等級: 86',
    '--------',
    '流血對你沒有影響 (implicit)',
    '--------',
    '不會中毒',
    '所有傷害可以造成冰凍',
    '增加 20% 奉獻效果',
    '已汙染'
  ].join('\n')

  const resolved = dict.resolve(belt, {
    catalog: MINI_INTL_CATALOG,
    resolveStatAmbiguity,
    allowUnresolvedModifiers: true
  })
  assert.equal(resolved.unresolvedModifierLines, undefined, JSON.stringify(resolved.unresolvedModifierLines))
  const parsed = vmEngine.parseItemInfo(resolved.text)
  assert.deepEqual(parsed.implicitMods, ['Bleeding cannot be inflicted on you'])
  assert.deepEqual(parsed.explicitMods, [
    'Cannot be Poisoned',
    'All Damage can Freeze',
    '20% increased effect of Offerings'
  ])
})

const REAL_READY_ROOT = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  '流放助手',
  'servers',
  'international',
  'localization'
)

test('真实 3.30.0f ready.json + catalog.international.json 端到端回归：Item 855 及全部 13 组重名 CSD 词缀零碰撞通过', {
  skip: !existsSync(path.join(REAL_READY_ROOT, 'ready.json'))
}, () => {
  const downloader = new LocalizationDownloader({
    storageRoot: REAL_READY_ROOT,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  assert.ok(bundle?.entries?.length > 100000)

  const intlCatalog = JSON.parse(readFileSync(path.resolve('electron/modules/priceCheck/catalog.international.json'), 'utf8'))
  const service = new PriceCheckService({
    catalog: intlCatalog,
    localizationProvider: () => bundle.entries,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search() { return { id: 'test', total: 0, result: [] } },
      async fetch() { return { result: [] } }
    }
  })

  for (const line of [
    '流血對你沒有影響 (implicit)',
    '流血对你没有影响 (implicit)',
    '免疫流血 (implicit)',
    'Bleeding cannot be inflicted on you (implicit)'
  ]) {
    const model = service.parse([
      '物品種類: 腰帶',
      '稀 有 度: 稀有',
      '恐懼 枷鎖',
      '冥河腰帶',
      '--------',
      '需求:',
      '等級: 64',
      '--------',
      '物品等級: 86',
      '--------',
      line,
      '--------',
      '+45 力量',
      '+92 最大生命',
      '已汙染'
    ].join('\n'), { initialSelection: 'all' })
    assert.equal(model.unknownStats.length, 0, `${line} 不应有未识别词缀`)
    assert.ok(
      model.stats.some((s) => s.type === 'implicit' && s.id === 'implicit.stat_1901158930'),
      `${line} 应精确命中 implicit.stat_1901158930`
    )
  }

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => bundle.entries,
    revision: () => bundle.manifest.releaseId,
    status: () => ({ mode: 'traditional', configLanguage: 'zh-TW' }),
    catalog: () => intlCatalog
  })
  for (const group of OFFICIAL_DUPLICATE_CSD_STAT_GROUPS) {
    for (const entry of group.entries) {
      const expectedEn = entry.en
        .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2')
        .replace(/\{0:\+d\}/g, '+15')
        .replace(/\{0\}/g, '20')
      for (const rawTemplate of [entry.tw, entry.cn]) {
        const line = rawTemplate.replace(/\{0:\+d\}/g, '+15').replace(/\{0\}/g, '20')
        const parsed = runtime.parseItem([
          '物品種類: 腰帶',
          '稀 有 度: 稀有',
          '測試 腰帶',
          '冥河腰帶',
          '--------',
          '物品等級: 86',
          '--------',
          line
        ].join('\n'), undefined, { allowUnresolvedModifiers: true })
        assert.equal(parsed.unresolvedModifierLines, undefined, `${group.id}/${line} 未匹配`)
        assert.ok(parsed.explicitMods.includes(expectedEn), `${group.id}/${line} -> ${expectedEn}`)
      }
    }
  }
})
