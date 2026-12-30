import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { localizedSearchExpression, setItemStatPatterns } from '../electron/modules/localization/searchExpression.js'
import {
  CLIENT_DICTIONARY_ALIGNER_VERSION,
  ClientDictionaryOverlayController,
  alignClientDictionaryWithReady,
  applyClientDictionaryOverlay,
  computeClientOverlayFingerprint,
  extractPlaceholderSignature,
  sanitizeUntrustedClientText
} from '../electron/modules/localization/clientDictionaryAligner.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { createFaustusRuntimeLanguage } from '../electron/modules/faustus/runtimeLanguage.js'
import { createLocalizedSanctumCatalog } from '../electron/modules/sanctum/localization.js'
import { CraftingDataRepository, shapeItemStatPattern } from '../electron/modules/crafting/dataRepository.js'
import { buildEnToZhNameMap } from '../electron/modules/stashValuation/valuator.js'
import { resolveEffectiveGameLanguage } from '../shared/gameLanguage.js'
import { generateMapRegex, createDefaultMapRegexConfig, mapRegexCatalog } from '../src/domains/regex/mapRegex.js'
import { generateBeastRegex, createDefaultBeastRegexConfig, beastRegexOptions } from '../src/domains/regex/beastRegex.js'

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const makeDat = (table, id, field, en, cn = '', tw = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha256(en)
})
const makeStat = (
  id,
  en,
  cn = '',
  tw = '',
  variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }],
  table = 'metadata/statdescriptions/stat_descriptions.csd',
  field = 'variant:0'
) => ({
  kind: 'stat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha256(en),
  stats: { ids: [id], variants }
})

const READY_ENTRIES = [
  makeDat('baseitemtypes', 'Metadata/Items/Belts/Belt3', 'Name', 'Heavy Belt', '重革腰带', '重革腰帶'),
  makeDat('baseitemtypes', 'Metadata/Items/Belts/Belt1', 'Name', 'Leather Belt', '皮革腰带', '皮革腰帶'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring2', 'Name', 'Coral Ring', '珊瑚戒指', '珊瑚戒指'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring3', 'Name', 'Paua Ring', '海灵戒指', '海靈戒指'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring4', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring5', 'Name', 'Topaz Ring', '黄玉戒指', '黃玉戒指'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring6', 'Name', 'Sapphire Ring', '蓝玉戒指', '藍玉戒指'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyRerollRare', 'Name', 'Chaos Orb', '混沌石', '混沌石'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyModValues', 'Name', 'Divine Orb', '神圣石', '神聖石'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyEssenceGreed7', 'Name', 'Deafening Essence of Greed', '破空之贪婪精华', '震耳欲聾的貪婪精髓'),
  makeDat('words', 'hash:mageblood', 'Text2', 'Mageblood', '法师之血', '魔血'),
  makeDat('words', 'hash:headhunter', 'Text2', 'Headhunter', '猎首', '獵首'),
  makeDat('words', 'hash:collision', 'Text2', 'Faux Unique', '伪冲突传奇', '法血秘帶'),
  makeDat('itemclasses', 'Belt', 'Name', 'Belts', '腰带', '腰帶'),
  makeDat('mods', 'IncreasedLife5', 'Name', 'Vigorous', '活力的', '強健的'),
  makeDat('clientstrings', 'ItemPopupCorrupted', 'Text', 'Corrupted', '已腐化', '已汙染'),
  makeDat('clientstrings', 'SanctumMultiNowReward', 'Text', 'Receive {0}x {1} right now', '立即获得 {0} 个 {1}', '立即獲得 {0} 個 {1}'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelTitle', 'Text', 'Merchant', '商人', '商人'),
  makeDat('clientstrings2', 'AsyncTradeStashTabName', 'Text', 'Shop', '商店', '商店'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelPriceItemConfirmationTitle', 'Text', 'Set Item Price', '设置物品价格', '設置物品價格'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelPriceItemConfirmationActionButton', 'Text', 'List Item', '上架物品', '上架物品'),
  makeStat('base_maximum_life', '{0:+d} to maximum Life', '{0:+d} 最大生命', '{0:+d} 最大生命', [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]),
  makeStat('maximum_life_+%', '{0}% increased maximum Life', '最大生命提高 {0}%', '增加 {0}% 最大生命', [{ condition: '#', handlers: '', placeholders: ['{0}'] }]),
  makeStat('base_strength', '{0:+d} to Strength', '{0:+d} 力量', '{0:+d} 力量', [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]),
  makeStat(
    'map_monsters_reflect_%_elemental_damage',
    'Rare Monsters have Elemental Thorns reflecting {0} Elemental Damage',
    '稀有怪物拥有元素荆棘，反射 {0} 点元素伤害',
    '稀有怪物擁有元素荊棘，反射 {0} 元素傷害',
    [{ condition: '#', handlers: '', placeholders: ['{0}'] }],
    'metadata/statdescriptions/map_stat_descriptions.csd',
    'variant:0'
  ),
  makeStat(
    'damage_+%',
    '{0}% increased Damage',
    '伤害提高 {0}%',
    '增加 {0}% 傷害',
    [
      { condition: '1|#', handlers: '', placeholders: ['{0}'] },
      { condition: '#|-1', handlers: 'negate 1', placeholders: ['{0}'] }
    ],
    'metadata/statdescriptions/stat_descriptions.csd',
    'variant:0'
  ),
  makeStat(
    'damage_+%',
    '{0}% reduced Damage',
    '伤害降低 {0}%',
    '減少 {0}% 傷害',
    [
      { condition: '1|#', handlers: '', placeholders: ['{0}'] },
      { condition: '#|-1', handlers: 'negate 1', placeholders: ['{0}'] }
    ],
    'metadata/statdescriptions/stat_descriptions.csd',
    'variant:1'
  )
]

const TEST_CATALOG = {
  items: [
    { category: 'accessory', name: 'Mageblood', baseType: 'Heavy Belt', type: 'Heavy Belt', text: 'Mageblood Heavy Belt', unique: true },
    { category: 'accessory', name: 'Headhunter', baseType: 'Leather Belt', type: 'Leather Belt', text: 'Headhunter Leather Belt', unique: true },
    { category: 'accessory', name: 'Faux Unique', baseType: 'Coral Ring', type: 'Coral Ring', text: 'Faux Unique Coral Ring', unique: true },
    { category: 'accessory', baseType: 'Heavy Belt', type: 'Heavy Belt', text: 'Heavy Belt' },
    { category: 'accessory', baseType: 'Leather Belt', type: 'Leather Belt', text: 'Leather Belt' },
    { category: 'currency', baseType: 'Chaos Orb', type: 'Chaos Orb', text: 'Chaos Orb' },
    { category: 'currency', baseType: 'Divine Orb', type: 'Divine Orb', text: 'Divine Orb' }
  ],
  stats: [
    { id: 'explicit.stat_3299347043', type: 'explicit', ids: { explicit: 'explicit.stat_3299347043' }, label: '+# to maximum Life', matchers: ['+# to maximum Life'] },
    { id: 'explicit.stat_983749596', type: 'explicit', ids: { explicit: 'explicit.stat_983749596' }, label: '#% increased maximum Life', matchers: ['#% increased maximum Life'] },
    { id: 'explicit.stat_4080418644', type: 'explicit', ids: { explicit: 'explicit.stat_4080418644' }, label: '+# to Strength', matchers: ['+# to Strength'] }
  ],
  static: [],
  currencyLabels: {}
}

function makeThirdPartyEnglishOverwritePayload(indexHash = 'a'.repeat(64)) {
  return {
    protocolVersion: 1,
    extractorVersion: 1,
    clientType: 'steam',
    indexHash,
    configLanguage: 'en',
    languagesDatSlot: 'English',
    englishSlotHasCjk: true,
    detectedSlot: 'English',
    isEnglishOriginal: false,
    skippedTables: [{ table: 'mods', reason: 'DAT schema row size does not match file' }],
    skippedCsdBlocks: 1,
    datEntries: [
      // 编年史/PoeCharm 独创译名（带嵌套富文本标签）：既非国服也非官繁，且与 Faux Unique 的 tw 繁转简故意撞名测试最高优先级
      { table: 'words', id: 'hash:mageblood', field: 'Text2', text: '<rgb(255,128,0)>{<size:22>{法血秘带}}' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Belts/Belt3', field: 'Name', text: '重革巨带' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyRerollRare', field: 'Name', text: '混沌魔球' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyModValues', field: 'Name', text: '神圣宝珠' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Currency/CurrencyEssenceGreed7', field: 'Name', text: '震耳欲聋贪婪之核' },
      { table: 'clientstrings', id: 'ItemPopupCorrupted', field: 'Text', text: '已瓦尔化' },
      { table: 'clientstrings', id: 'SanctumMultiNowReward', field: 'Text', text: '即刻领取 {0} 枚 {1}' },
      { table: 'clientstrings2', id: 'AsyncTradeStashPanelTitle', field: 'Text', text: '商贩柜台' },
      { table: 'clientstrings2', id: 'AsyncTradeStashTabName', field: 'Text', text: '摊位' },
      { table: 'clientstrings2', id: 'AsyncTradeStashPanelPriceItemConfirmationTitle', field: 'Text', text: '设定标价' },
      { table: 'clientstrings2', id: 'AsyncTradeStashPanelPriceItemConfirmationActionButton', field: 'Text', text: '确认上架' }
    ],
    csdEntries: [
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'base_maximum_life',
        statIds: ['base_maximum_life'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: ['{0:+d}'],
        text: '<rgb(0,255,0)>{+{0} 编年史生命}'
      },
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'maximum_life_+%',
        statIds: ['maximum_life_+%'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: ['{0}'],
        text: '最大生命值额外提升 {0}%'
      },
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'base_strength',
        statIds: ['base_strength'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: ['{0:+d}'],
        text: '{0:+d} 点体质'
      },
      {
        csdPath: 'metadata/statdescriptions/map_stat_descriptions.csd',
        id: 'map_monsters_reflect_%_elemental_damage',
        statIds: ['map_monsters_reflect_%_elemental_damage'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: ['{0}'],
        text: '稀有怪物元素尖刺反弹 {0} 点元素伤害'
      },
      // 测试按 (condition, handlers) 精确匹配而非瞎按 variantIndex：即便第三方把顺序颠倒也能精准对齐
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'damage_+%',
        statIds: ['damage_+%'],
        variantIndex: 0,
        condition: '#|-1',
        handlers: 'negate 1',
        placeholders: ['{0}'],
        text: '造成伤害削弱 {0}%'
      }
    ]
  }
}

test('层级 B 联合 ID 对齐 + 英文原位覆写端到端：查价、做装、地图正则、仓库入库、浮士德、圣所、估值与模拟器全面打通', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-e2e-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 创建合成游戏目录（英文 production_Config.ini + Steam _.index.bin）
  const gameDir = path.join(root, 'game')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(gameDir, 'Bundles2', '_.index.bin'), Buffer.from('synthetic-index-v1'))
  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=en\r\n')

  const expectedIndexHash = sha256('synthetic-index-v1')
  const readyBundle = { manifest: { releaseId: 'rel-3.30', gameVersion: '3.30.0' }, entries: READY_ENTRIES }
  let extractCalls = 0

  const helper = {
    available: () => true,
    async run(op, input) {
      if (op === 'extract-client-dictionary') {
        extractCalls += 1
        const payload = makeThirdPartyEnglishOverwritePayload(expectedIndexHash)
        if (input.outputPath) {
          fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
          return {
            isEnglishOriginal: false,
            indexHash: expectedIndexHash,
            configLanguage: 'en',
            detectedSlot: 'English',
            outputPath: input.outputPath
          }
        }
        return payload
      }
      throw new Error(`unexpected op ${op}`)
    }
  }

  const downloader = {
    load(filename) { return filename === 'ready.json' ? readyBundle : null },
    async check() { return { releaseId: 'rel-3.30' } },
    async download() {},
    async loadAsync(filename) { return filename === 'ready.json' ? readyBundle : null },
    loadCachedHistory() { return null }
  }

  const service = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage'),
    configPath,
    downloader,
    helper
  })
  service.state.gameDirectory = gameDir

  // 1. 触发层级 B 后台刷新（单表 mods schema 漂移不影响整体提取）
  const refreshed = await service.refreshClientDictionaryOverlay()
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.isEnglishOriginal, false)
  assert.equal(refreshed.detectedGameLanguage, 'zh-CN')
  assert.equal(extractCalls, 1)
  assert.match(service.getReadOnlyRevision(), /^rel-3\.30\+client:[a-f0-9]{12}$/)

  // 2. shared/gameLanguage.js：即便 production_Config.ini 是 language=en，因客户端提取确认英文原位覆写中文，自动判为 zh-CN！
  const status = service.getStatus()
  assert.equal(status.configLanguage, 'en')
  assert.equal(status.clientDictionary.isEnglishOriginal, false)
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'international', localizationStatus: status }), 'zh-CN')

  // 3. 三层优先级验证：法血秘带同时命中 Mageblood(client) 与 Faux Unique(simplify(tw))，client 优先级无歧义胜出！
  const dict = createLocalizationDictionary(service.getReadOnlyEntries())
  const resolvedUnique = dict.resolve([
    '物品类别: 腰带',
    '稀有度: 传奇',
    '法血秘带',
    '重革巨带',
    '--------',
    '物品等级: 86',
    '--------',
    '+98 编年史生命',
    '最大生命值额外提升 12%',
    '+44 点体质',
    '造成伤害削弱 15%',
    '--------',
    '已瓦尔化'
  ].join('\n'), { catalog: TEST_CATALOG })
  assert.ok(resolvedUnique.text.includes('Mageblood'))
  assert.ok(resolvedUnique.text.includes('Heavy Belt'))
  assert.ok(resolvedUnique.text.includes('+98 to maximum Life'))
  assert.ok(resolvedUnique.text.includes('12% increased maximum Life'))
  assert.ok(resolvedUnique.text.includes('+44 to Strength'))
  assert.ok(resolvedUnique.text.includes('15% reduced Damage'))
  assert.ok(resolvedUnique.text.includes('Corrupted'))

  // 4. 悬停/无头查价端到端
  const priceCheck = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, league: 'Standard' }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search() { return { id: 'q-phaseB', result: [], total: 0 } }
    },
    catalog: TEST_CATALOG,
    catalogStatus: { provider: 'official', gameVersion: 'live', degraded: false, stale: false },
    localizationProvider: () => service.getPriceCheckEntries(),
    localizationRevisionProvider: () => service.getPriceCheckRevision(),
    localizationStatusProvider: () => service.getStatus()
  })
  const quote = await priceCheck.quoteInstantMarket({
    league: 'Standard',
    itemText: '物品类别: 腰带\n稀有度: 传奇\n法血秘带\n重革巨带\n--------\n物品等级: 85\n--------\n+90 编年史生命'
  })
  assert.notEqual(quote.quoteStatus, 'error', quote.message)

  // 5. 自动做装 / 仓库入库底材与精华映射（LocalizationRuntime）
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => service.getReadOnlyEntries(),
    revision: () => service.getReadOnlyRevision(),
    status: () => service.getStatus(),
    catalog: () => TEST_CATALOG
  })
  const snap = runtime.snapshot()
  assert.equal(snap.nameAliases['重革巨带'], 'Heavy Belt')
  assert.equal(snap.nameAliases['震耳欲聋贪婪之核'], 'Deafening Essence of Greed')
  assert.ok(snap.essenceNames.includes('震耳欲聋贪婪之核'))
  const craftEval = evaluateClipboardItem({
    clipboardText: [
      '物品类别: 腰带',
      '稀有度: 稀有',
      '星辰 扣带',
      '重革巨带',
      '--------',
      '物品等级: 86',
      '--------',
      '{ 前缀 "活力的" (等阶: 1) — 生命 }',
      '+92 编年史生命',
      '最大生命值额外提升 10%'
    ].join('\n'),
    config: {
      localizationRevision: snap.revision,
      moduleTwo: {
        enabled: true,
        affixGroups: [{
          requiredAffixes: [{ keyword: 'maximum Life', minTier: 1 }],
          selectedAffixes: []
        }]
      }
    },
    localizationRuntime: runtime
  })
  assert.equal(craftEval.result.error, undefined)
  assert.equal(craftEval.result.baseName, 'Heavy Belt')
  assert.equal(craftEval.result.affixMatch, true)

  // 6. 地图正则生成：生成匹配玩家客户端实际独创中文“稀有怪物元素尖刺反弹 # 点元素伤害”的正则！
  setItemStatPatterns([
    shapeItemStatPattern('Rare Monsters have Elemental Thorns reflecting # Elemental Damage'),
    shapeItemStatPattern('#% increased maximum Life'),
    shapeItemStatPattern('+# to maximum Life'),
    shapeItemStatPattern('+# to Strength')
  ])
  t.after(() => setItemStatPatterns(null))
  const reflectExpr = localizedSearchExpression(dict, 'Elemental Thorns reflecting')
  assert.equal(reflectExpr.mapped, true)
  assert.equal(reflectExpr.complete, true)
  assert.match('稀有怪物元素尖刺反弹 1500 点元素伤害', new RegExp(reflectExpr.expression, 'iu'))
  const mapCatalogEn = mapRegexCatalog('en')
  const elemReflectAffix = mapCatalogEn.affixes.find(a => /Elemental Thorns reflecting/i.test(a.example))
  assert.ok(elemReflectAffix)
  const mapCfg = createDefaultMapRegexConfig('en')
  mapCfg.excludeAffixIds = [elemReflectAffix.id]
  const localizedCatalog = new Map(
    [elemReflectAffix.value, elemReflectAffix.example, ...(elemReflectAffix.variants || [])]
      .filter(Boolean)
      .map(text => [text, { text, aliases: dict.aliasesFor(text, { preferClientOnly: true }).filter(a => a !== text), searchExpression: reflectExpr }])
  )
  const mapRegex = generateMapRegex(mapCfg, 'en', localizedCatalog)
  assert.ok(mapRegex.regex.includes('元素尖刺反弹'), `地图正则应包含客户端独创中文词缀，实际: ${mapRegex.regex}`)
  assert.equal(mapRegex.overLimit, false)

  // 7. 浮士德独创中文面板锚点、币种与底材别名
  const faustusLang = createFaustusRuntimeLanguage({
    server: { id: 'international' },
    entries: service.getReadOnlyEntries(),
    revision: service.getReadOnlyRevision(),
    footprints: { items: {} }
  })
  assert.ok(faustusLang.anchors.merchant.includes('商贩柜台'))
  assert.ok(faustusLang.anchors.priceTitle.includes('设定标价'))
  assert.ok(faustusLang.anchors.submit.includes('确认上架'))
  assert.ok(faustusLang.currencies.chaos.includes('混沌魔球'))
  assert.ok(faustusLang.currencies.divine.includes('神圣宝珠'))
  assert.equal(faustusLang.itemBaseAliases['重革巨带'], 'heavy belt')

  // 8. 禁忌圣所独创中文奖励模板与通货名
  const sanctum = createLocalizedSanctumCatalog(
    {
      server: 'international',
      entries: [{ id: 'reward-divine', kind: 'reward', name: 'Divine Orb', aliases: [], descriptions: [] }]
    },
    {
      entriesProvider: () => service.getReadOnlyEntries(),
      revisionProvider: () => service.getReadOnlyRevision()
    }
  )
  const sanctumReward = sanctum.parseReward('即刻领取 3 枚 神圣宝珠')
  assert.equal(sanctumReward?.status, 'matched')
  assert.equal(sanctumReward?.quantity, 3)
  assert.equal(sanctumReward?.currency, 'Divine Orb')

  // 9. 仓库资产估值优先展示客户端独创中文名
  const enToZh = buildEnToZhNameMap(service.getReadOnlyEntries())
  assert.equal(enToZh.get('heavy belt'), '重革巨带')
  assert.equal(enToZh.get('divine orb'), '神圣宝珠')

  // 10. 做装模拟器在英文配置 + 英文原位覆写场景下自动启用中文并优先显示 client 译文
  const repo = new CraftingDataRepository({
    storageRoot: root,
    server: { id: 'international' },
    localizationRuntime: runtime
  })
  repo.refreshLocalization()
  assert.equal(repo.isLocalizationActive(), true)
  assert.equal(dict.localize('Heavy Belt', { locale: 'cn' }), '重革巨带')
})

test('不可信输入安全校验：畸形占位符、数值槽错位、异常超长、控制字符、大面积重复占位与真实歧义全部安全拦截', () => {
  // 1. 文本清洗与边界拦截
  assert.equal(sanitizeUntrustedClientText('<rgb(0,255,0)>{<size:24>{法血秘带}}'), '法血秘带')
  assert.equal(sanitizeUntrustedClientText('x'.repeat(5000)), null, '超长原始文本必须拒绝')
  assert.equal(sanitizeUntrustedClientText('正常文本\x00注入'), null, '控制字符必须拒绝')
  assert.equal(sanitizeUntrustedClientText('畸形花括号 {0 缺失', { requireValidTemplateBraces: true }), null, '未闭合花括号必须拒绝')

  // 2. 占位符签名校验
  assert.deepEqual(extractPlaceholderSignature('{0:+d} 编年史生命'), { count: 1, sortedKeys: '0' })
  assert.deepEqual(extractPlaceholderSignature('伤害从 {1} 到 {0}'), { count: 2, sortedKeys: '0,1' })

  // 3. 联合对齐拒绝恶意/损坏 CSD 与 DAT，并保留合法条目、回退层级 A
  const maliciousExtracted = {
    isEnglishOriginal: false,
    detectedSlot: 'English',
    configLanguage: 'en',
    indexHash: 'b'.repeat(64),
    datEntries: [
      // 超长文本污染
      { table: 'baseitemtypes', id: 'Metadata/Items/Belts/Belt3', field: 'Name', text: '超长'.repeat(2500) },
      // 占位符缺失的圣所模板
      { table: 'clientstrings', id: 'SanctumMultiNowReward', field: 'Text', text: '直接送通货没有占位符' },
      // 半成品补丁把 5 个不同戒指全写成“待翻译”（mass duplicate 守卫应自动剔除）
      { table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring2', field: 'Name', text: '待翻译' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring3', field: 'Name', text: '待翻译' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring4', field: 'Name', text: '待翻译' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring5', field: 'Name', text: '待翻译' },
      { table: 'baseitemtypes', id: 'Metadata/Items/Rings/Ring6', field: 'Name', text: '待翻译' },
      // 合法条目：两条不同底材均被第三方改成了同一个译名（用于测试歧义防线不被破坏）
      { table: 'words', id: 'hash:mageblood', field: 'Text2', text: '同名歧义传奇' },
      { table: 'words', id: 'hash:headhunter', field: 'Text2', text: '同名歧义传奇' }
    ],
    csdEntries: [
      // 占位符槽位错位：{1} != {0}
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'base_maximum_life',
        statIds: ['base_maximum_life'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: ['{1:+d}'],
        text: '{1:+d} 错位生命'
      },
      // 占位符被删成常量
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'maximum_life_+%',
        statIds: ['maximum_life_+%'],
        variantIndex: 0,
        condition: '#',
        handlers: '',
        placeholders: [],
        text: '最大生命提高 100%'
      },
      // 数值 handler 冲突（把 negate 1 对应到正向 increased Damage）
      {
        csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
        id: 'damage_+%',
        statIds: ['damage_+%'],
        variantIndex: 0,
        condition: '1|#',
        handlers: 'negate 1',
        placeholders: ['{0}'],
        text: '错配语义 {0}%'
      }
    ]
  }

  const aligned = alignClientDictionaryWithReady(maliciousExtracted, READY_ENTRIES)
  assert.equal(aligned.stats.csdAligned, 0, '所有占位符/handler 异常的 CSD 必须被全部拒绝')
  assert.equal(aligned.stats.csdRejected, 3)
  assert.equal(aligned.stats.massDuplicateDropped, 5, '大面积重复的“待翻译”占位符应被防污染守卫剔除')

  const merged = applyClientDictionaryOverlay(READY_ENTRIES, aligned)
  const dict = createLocalizationDictionary(merged)

  // 被拒绝的条目无缝回退层级 A（ready.json 的 cn/tw 仍正常工作）
  assert.equal(dict.toEnglish('+85 最大生命'), '+85 to maximum Life')
  assert.equal(dict.toEnglish('重革腰带'), 'Heavy Belt')
  assert.equal(dict.toEnglish('珊瑚戒指'), 'Coral Ring')
  // 真实同名歧义（Mageblood 与 Headhunter 同被客户端译为“同名歧义传奇”）必须保持 LOCALIZATION_AMBIGUOUS，绝不盲目猜选
  assert.throws(() => dict.toEnglish('同名歧义传奇'), err => err.code === 'LOCALIZATION_AMBIGUOUS')
})

test('指纹磁盘缓存命中免重复调用 helper（<50ms）、单飞防重入、未下载 ready.json 自动补拉与失败静默降级层级 A', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const gameDir = path.join(root, 'game')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(gameDir, 'Bundles2', '_.index.bin'), Buffer.from('cache-index-v1'))
  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=en\r\n')
  const storageRoot = path.join(root, 'storage')
  const readyBundle = { manifest: { releaseId: 'rel-cache-1', gameVersion: '3.30.0' }, entries: READY_ENTRIES }

  let helperCalls = 0
  let downloadCalls = 0
  let readyLoaded = false

  const slowHelper = {
    available: () => true,
    async run(op, input) {
      assert.equal(op, 'extract-client-dictionary')
      helperCalls += 1
      await new Promise(resolve => setTimeout(resolve, 25))
      const payload = makeThirdPartyEnglishOverwritePayload(sha256('cache-index-v1'))
      fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
      return { isEnglishOriginal: false, indexHash: payload.indexHash, outputPath: input.outputPath }
    }
  }
  const downloader = {
    load(filename) { return filename === 'ready.json' && readyLoaded ? readyBundle : null },
    async check() { return { releaseId: 'rel-cache-1' } },
    async download() { downloadCalls += 1; readyLoaded = true },
    async loadAsync(filename) { return filename === 'ready.json' && readyLoaded ? readyBundle : null },
    loadCachedHistory() { return null }
  }

  // 1. 首次启动尚无 ready.json：探测到英文原位覆写中文后自动补拉 ready.json，仅调用 1 次 helper 并完成对齐缓存；并发触发单飞防重入
  const svc1 = new LocalizationService({
    serverId: 'international',
    storageRoot,
    configPath,
    downloader,
    helper: slowHelper
  })
  svc1.state.gameDirectory = gameDir
  const [r1, r2] = await Promise.all([
    svc1.refreshClientDictionaryOverlay(),
    svc1.refreshClientDictionaryOverlay()
  ])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.equal(helperCalls, 1, '并发触发必须单飞防重入，只启动一次 helper')
  assert.equal(downloadCalls, 1, '非纯英文客户端应自动补拉 ready.json 完成联合对齐')
  assert.ok(svc1.getReadOnlyEntries().some(e => e.client === '法血秘带'))

  // 2. 重建新服务实例（模拟重启）：同步快路径 < 50ms 命中磁盘指纹缓存，零 helper 调用！
  const t0 = performance.now()
  const svc2 = new LocalizationService({
    serverId: 'international',
    storageRoot,
    configPath,
    downloader,
    helper: {
      available: () => true,
      async run() { throw new Error('命中缓存绝不应再次调用 helper') }
    }
  })
  svc2.state.gameDirectory = gameDir
  const hydrated = svc2.tryHydrateCachedClientOverlaySync()
  const elapsedMs = performance.now() - t0
  assert.equal(hydrated, true)
  assert.ok(elapsedMs < 50, `缓存命中加载耗时应 < 50ms，实际 ${elapsedMs.toFixed(2)}ms`)
  assert.ok(svc2.getReadOnlyEntries().some(e => e.client === '法血秘带'))

  // 再调 refreshClientDictionaryOverlay 也直接命中缓存不调 helper
  const rCached = await svc2.refreshClientDictionaryOverlay()
  assert.equal(rCached.ok, true)
  assert.equal(rCached.fromCache, true)

  // 3. 游戏更新导致 _.index.bin 变化 -> 指纹自动失效，重新提取；若提取遇到文件锁/崩溃 -> 静默降级层级 A，绝不抛错
  fs.writeFileSync(path.join(gameDir, 'Bundles2', '_.index.bin'), Buffer.from('cache-index-v2-updated'))
  const svcFail = new LocalizationService({
    serverId: 'international',
    storageRoot,
    configPath,
    downloader,
    helper: {
      available: () => true,
      async run() {
        const err = new Error('file locked')
        err.code = 'LOCALIZATION_FAILED'
        err.reasonCode = 'file_locked'
        throw err
      }
    }
  })
  svcFail.state.gameDirectory = gameDir
  const degraded = await svcFail.refreshClientDictionaryOverlay()
  assert.equal(degraded.ok, false)
  assert.equal(degraded.fallbackToPhaseA, true)
  assert.equal(svcFail.getStatus().error, '', '提取失败绝不向用户报错弹窗')
  // 层级 A ready.json 依然完好可用
  assert.equal(svcFail.getReadOnlyRevision(), 'rel-cache-1')
  assert.equal(createLocalizationDictionary(svcFail.getReadOnlyEntries()).toEnglish('重革腰带'), 'Heavy Belt')
})

test('零回归底线：纯英文原版国际服零拉取/零 overlay/纯英文正则与模拟器，国服恒跳过提取', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-zero-reg-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const gameDir = path.join(root, 'pure-en-game')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(gameDir, 'Bundles2', '_.index.bin'), Buffer.from('pure-en-index'))
  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=en\r\n')

  let downloadCalls = 0
  let enHelperCalls = 0
  const downloader = {
    load() { return null },
    async check() { downloadCalls += 1; return { releaseId: 'should-not-fetch' } },
    async download() { downloadCalls += 1 },
    loadCachedHistory() { return null }
  }

  const enService = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'en-storage'),
    configPath,
    downloader,
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        enHelperCalls += 1
        const payload = {
          protocolVersion: 1,
          extractorVersion: 1,
          clientType: 'steam',
          indexHash: sha256('pure-en-index'),
          configLanguage: 'en',
          languagesDatSlot: 'English',
          englishSlotHasCjk: false,
          detectedSlot: 'English',
          isEnglishOriginal: true,
          datEntries: [],
          csdEntries: [],
          skippedTables: []
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: true, indexHash: payload.indexHash, outputPath: input.outputPath }
      }
    }
  })
  enService.state.gameDirectory = gameDir

  const probe = await enService.refreshClientDictionaryOverlay()
  assert.equal(probe.ok, true)
  assert.equal(probe.isEnglishOriginal, true)
  assert.equal(enHelperCalls, 1)
  assert.equal(downloadCalls, 0, '纯英文国际服绝不能拉取云端 ready.json')
  assert.equal(enService.getReadOnlyRevision(), '', '纯英文国际服不产生任何中文 overlay')

  // 即便客户端装了纯画质补丁产生 libggpk3_reference，因 isEnglishOriginal === true，语言仍严格为 en
  const statusWithGraphicsPatch = {
    ...enService.getStatus(),
    thirdPartyPatchSignals: ['libggpk3_reference']
  }
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'international', localizationStatus: statusWithGraphicsPatch }), 'en')

  // 模拟器保持纯英文
  const enRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => enService.getReadOnlyEntries(),
    revision: () => enService.getReadOnlyRevision(),
    status: () => enService.getStatus()
  })
  assert.equal(enRuntime.shouldAutoEnsureDictionary(), false)
  const enRepo = new CraftingDataRepository({
    storageRoot: root,
    server: { id: 'international' },
    localizationRuntime: enRuntime
  })
  enRepo.refreshLocalization()
  assert.equal(enRepo.isLocalizationActive(), false)
  assert.equal(enRepo.localizationLocale, null)

  // 正则保持纯英文
  const enMapCfg = createDefaultMapRegexConfig('en')
  enMapCfg.stats.rarity.enabled = true
  enMapCfg.stats.rarity.value = 80
  const enRegex = generateMapRegex(enMapCfg, 'en')
  assert.ok(enRegex.regex.length > 0)
  assert.equal(/[\u3400-\u9fff]/u.test(enRegex.regex), false)

  // 再次刷新命中纯英文指纹缓存，不重复调用 helper
  const probeCached = await enService.refreshClientDictionaryOverlay()
  assert.equal(probeCached.fromCache, true)
  assert.equal(enHelperCalls, 1)

  // 国服恒跳过客户端提取，绝不调用 helper
  let cnHelperCalled = false
  const cnService = new LocalizationService({
    serverId: 'cn',
    storageRoot: path.join(root, 'cn-storage'),
    configPath,
    helper: {
      available: () => true,
      async run() { cnHelperCalled = true; return {} }
    }
  })
  cnService.state.gameDirectory = gameDir
  const cnRes = await cnService.refreshClientDictionaryOverlay()
  assert.equal(cnRes.skipped, true)
  assert.equal(cnRes.reason, 'non_international')
  assert.equal(cnHelperCalled, false)
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'cn', localizationStatus: enService.getStatus() }), 'zh-CN')
})

test('ClientDictionaryOverlayController: alignerVersion 变更时指纹自动失效', () => {
  const fp1 = computeClientOverlayFingerprint({
    gameDirectory: 'C:\\Games\\PoE',
    indexHash: 'abc',
    configLanguage: 'en',
    readyReleaseId: 'rel-1',
    alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION
  })
  const fp2 = computeClientOverlayFingerprint({
    gameDirectory: 'C:\\Games\\PoE',
    indexHash: 'abc',
    configLanguage: 'en',
    readyReleaseId: 'rel-1',
    alignerVersion: CLIENT_DICTIONARY_ALIGNER_VERSION + 1
  })
  assert.notEqual(fp1, fp2)
})

test('P1 回归：preferClientOnly 遇到客户端同语言重名译文碰撞时自动回退 cn/tw，地图与野兽正则只瘦身绝不丢映射', () => {
  // 1. 简中第三方补丁（client = cn）：Monsters are Hexproof 与 Monsters are Immune to Curses 重名；
  //    野兽 Saqawine Rhoa 与 Saqawine Retch Scavenger 重名；同时验证无碰撞条目仍正常瘦身只留 client
  const cnPatchEntries = [
    {
      ...makeStat(
        'map_monsters_are_hexproof',
        'Monsters are Hexproof',
        '怪物免疫诅咒',
        '怪物不能受到詛咒',
        [{ condition: '#', handlers: '', placeholders: [] }],
        'metadata/statdescriptions/map_stat_descriptions.csd'
      ),
      client: '怪物免疫诅咒'
    },
    {
      ...makeStat(
        'map_monsters_are_immune_to_curses',
        'Monsters are Immune to Curses',
        '怪物免疫诅咒',
        '怪物免疫詛咒',
        [{ condition: '#', handlers: '', placeholders: [] }],
        'metadata/statdescriptions/map_stat_descriptions.csd'
      ),
      client: '怪物免疫诅咒'
    },
    {
      ...makeStat(
        'map_monsters_reflect_%_elemental_damage',
        'Rare Monsters have Elemental Thorns reflecting {0} Elemental Damage',
        '稀有怪物拥有元素荆棘，反射 {0} 点元素伤害',
        '稀有怪物擁有元素荊棘，反射 {0} 元素傷害',
        [{ condition: '#', handlers: '', placeholders: ['{0}'] }],
        'metadata/statdescriptions/map_stat_descriptions.csd'
      ),
      client: '稀有怪物元素尖刺反弹 {0} 点元素伤害'
    },
    {
      ...makeDat('monstervarieties', 'Metadata/Monsters/Rhoa/RhoaBestiary', 'Name', 'Saqawine Rhoa', '苍空恐喙鸟', '薩奇沃恐喙鳥'),
      client: '苍空恐喙鸟'
    },
    {
      ...makeDat('monstervarieties', 'Metadata/Monsters/Retch/RetchBestiary', 'Name', 'Saqawine Retch Scavenger', '苍空恐喙鸟', '薩奇沃食腐者'),
      client: '苍空恐喙鸟'
    }
  ]
  const cnDict = createLocalizationDictionary(cnPatchEntries)

  // 无碰撞词条：preferClientOnly: true 严格瘦身，只返回 client 译文，不带 cn/tw
  const slimmed = cnDict.aliasesFor('Rare Monsters have Elemental Thorns reflecting # Elemental Damage', { preferClientOnly: true })
  assert.ok(slimmed.includes('稀有怪物元素尖刺反弹 # 点元素伤害'))
  assert.equal(slimmed.includes('稀有怪物拥有元素荆棘，反射 # 点元素伤害'), false)
  assert.equal(slimmed.includes('稀有怪物擁有元素荊棘，反射 # 元素傷害'), false)

  // 碰撞地图词缀：Monsters are Hexproof 的 client 别名被 translate 歧义过滤后，自动回退 cn/tw 拿到 '怪物不能受到詛咒'
  const hexproofAliases = cnDict.aliasesFor('Monsters are Hexproof', { preferClientOnly: true })
  assert.ok(hexproofAliases.includes('怪物不能受到詛咒'), `应回退保留无歧义繁中别名，实际: ${JSON.stringify(hexproofAliases)}`)
  const mapCatalogEn = mapRegexCatalog('en')
  const hexproofAffix = mapCatalogEn.affixes.find(a => a.value === 'Monsters are Hexproof')
  assert.ok(hexproofAffix)
  const hexCfg = createDefaultMapRegexConfig('en')
  hexCfg.excludeAffixIds = [hexproofAffix.id]
  const hexCatalog = new Map(
    [hexproofAffix.value, hexproofAffix.example, ...(hexproofAffix.variants || [])]
      .filter(Boolean)
      .map(text => [text, { text, aliases: cnDict.aliasesFor(text, { preferClientOnly: true }).filter(a => a !== text) }])
  )
  const hexRegex = generateMapRegex(hexCfg, 'en', hexCatalog)
  assert.equal(hexRegex.warnings.length, 0, `不应触发缺映射报错: ${JSON.stringify(hexRegex.warnings)}`)
  assert.ok(hexRegex.regex.includes('怪物不能受到詛咒'), `地图正则应成功生成并包含回退别名，实际: ${hexRegex.regex}`)

  // 碰撞野兽：Saqawine Rhoa 自动回退拿到 '薩奇沃恐喙鳥'，野兽正则正常生成不报错
  const rhoaAliases = cnDict.aliasesFor('Saqawine Rhoa', { preferClientOnly: true })
  assert.ok(rhoaAliases.includes('薩奇沃恐喙鳥'), `野兽应回退保留无歧义别名，实际: ${JSON.stringify(rhoaAliases)}`)
  const beastOpts = beastRegexOptions('en')
  const saqawineRhoa = beastOpts.find(b => b.name === 'Saqawine Rhoa')
  assert.ok(saqawineRhoa)
  const beastCfg = createDefaultBeastRegexConfig('en')
  beastCfg.includeIds = [saqawineRhoa.id]
  const beastCatalog = new Map([
    [saqawineRhoa.name, { text: saqawineRhoa.name, aliases: rhoaAliases.filter(a => a !== saqawineRhoa.name) }]
  ])
  const beastRegex = generateBeastRegex(beastCfg, 'en', beastCatalog)
  assert.equal(beastRegex.warnings.length, 0, `野兽正则不应报错: ${JSON.stringify(beastRegex.warnings)}`)
  assert.ok(beastRegex.regex.includes('薩奇沃恐喙鳥'), `野兽正则应包含回退别名，实际: ${beastRegex.regex}`)

  // 2. 官方繁体客户端（client = tw）：Monsters gain an Endurance Charge on Hit 与 when hit 同译为 '怪物擊中時獲得 1 顆耐力球'
  const twEntries = [
    {
      ...makeStat(
        'map_monsters_gain_endurance_charge_on_hit',
        'Monsters gain an Endurance Charge on Hit',
        '怪物击中时获得 1 个耐力球',
        '怪物擊中時獲得 1 顆耐力球',
        [{ condition: '#', handlers: '', placeholders: [] }],
        'metadata/statdescriptions/map_stat_descriptions.csd'
      ),
      client: '怪物擊中時獲得 1 顆耐力球'
    },
    {
      ...makeStat(
        'map_monsters_gain_endurance_charge_when_hit',
        'Monsters gain an Endurance Charge when hit',
        '怪物被击中时获得 1 个耐力球',
        '怪物擊中時獲得 1 顆耐力球',
        [{ condition: '#', handlers: '', placeholders: [] }],
        'metadata/statdescriptions/map_stat_descriptions.csd'
      ),
      client: '怪物擊中時獲得 1 顆耐力球'
    }
  ]
  const twDict = createLocalizationDictionary(twEntries)
  const enduranceOnHitAliases = twDict.aliasesFor('Monsters gain an Endurance Charge on Hit', { preferClientOnly: true })
  assert.ok(enduranceOnHitAliases.includes('怪物击中时获得 1 个耐力球'))
  const enduranceAffix = mapCatalogEn.affixes.find(a => a.value === 'Monsters gain an Endurance Charge on Hit')
  assert.ok(enduranceAffix)
  const endCfg = createDefaultMapRegexConfig('en')
  endCfg.excludeAffixIds = [enduranceAffix.id]
  const endCatalog = new Map(
    [enduranceAffix.value, enduranceAffix.example, ...(enduranceAffix.variants || [])]
      .filter(Boolean)
      .map(text => [text, { text, aliases: twDict.aliasesFor(text, { preferClientOnly: true }).filter(a => a !== text) }])
  )
  const endRegex = generateMapRegex(endCfg, 'en', endCatalog)
  assert.equal(endRegex.warnings.length, 0, `官繁耐力球词缀地图正则不应报错: ${JSON.stringify(endRegex.warnings)}`)
  assert.ok(endRegex.regex.includes('怪物击中时获得 1 个耐力球'), `应回退生成有效地图正则，实际: ${endRegex.regex}`)
})

test('P2 回归：refreshClientDictionaryOverlay 异步提取期间切换游戏目录时丢弃过期结果并自动刷新新目录', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-stale-dir-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const dirA = path.join(root, 'steam-game')
  const dirB = path.join(root, 'standalone-game')
  fs.mkdirSync(path.join(dirA, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(dirB, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(dirA, 'Bundles2', '_.index.bin'), Buffer.from('index-A'))
  fs.writeFileSync(path.join(dirB, 'Bundles2', '_.index.bin'), Buffer.from('index-B'))
  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=en\r\n')

  const readyBundle = { manifest: { releaseId: 'rel-stale-1', gameVersion: '3.30.0' }, entries: READY_ENTRIES }
  const hashA = sha256('index-A')
  const hashB = sha256('index-B')
  let releaseA = null
  const startedA = new Promise(resolve => { releaseA = resolve })
  let unblockA = null
  const gateA = new Promise(resolve => { unblockA = resolve })
  let finishedB = null
  const doneB = new Promise(resolve => { finishedB = resolve })
  const calledDirs = []

  const service = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage'),
    configPath,
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        calledDirs.push(input.gameDirectory)
        if (input.gameDirectory === dirA) {
          releaseA()
          await gateA
          const payloadA = {
            ...makeThirdPartyEnglishOverwritePayload(hashA),
            datEntries: [{ table: 'words', id: 'hash:mageblood', field: 'Text2', text: '旧目录译名甲' }]
          }
          fs.writeFileSync(input.outputPath, JSON.stringify(payloadA), 'utf8')
          return { isEnglishOriginal: false, indexHash: hashA, outputPath: input.outputPath }
        }
        const payloadB = {
          ...makeThirdPartyEnglishOverwritePayload(hashB),
          datEntries: [{ table: 'words', id: 'hash:mageblood', field: 'Text2', text: '新目录译名乙' }]
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payloadB), 'utf8')
        setImmediate(() => finishedB())
        return { isEnglishOriginal: false, indexHash: hashB, outputPath: input.outputPath }
      }
    }
  })
  service.state.gameDirectory = dirA

  const pendingA = service.refreshClientDictionaryOverlay()
  await startedA
  // 提取 dirA 尚未完成时用户切换到 dirB
  service.state.gameDirectory = dirB
  unblockA()

  const resA = await pendingA
  assert.equal(resA.ok, false)
  assert.equal(resA.skipped, true)
  assert.equal(resA.reason, 'stale_game_directory')

  // 等待自动触发的新目录刷新完成
  await doneB
  await service.clientOverlayPending?.catch(() => {})

  assert.deepEqual(calledDirs, [dirA, dirB])
  const entries = service.getReadOnlyEntries()
  const mageblood = entries.find(e => e.id === 'hash:mageblood')
  assert.equal(mageblood?.client, '新目录译名乙', '过期 dirA 结果不得覆盖新目录 dirB 的词典')
})

test('非中英第三方汉化槽位（法语槽含 CJK vs 纯法语不含 CJK）：法语槽含 CJK 正常提取对齐，纯法语不误触发', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-fr-slot-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const frCjkDir = path.join(root, 'fr-cjk-game')
  const pureFrDir = path.join(root, 'pure-fr-game')
  fs.mkdirSync(path.join(frCjkDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(pureFrDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(frCjkDir, 'Bundles2', '_.index.bin'), Buffer.from('fr-cjk-index'))
  fs.writeFileSync(path.join(pureFrDir, 'Bundles2', '_.index.bin'), Buffer.from('pure-fr-index'))
  const frConfig = path.join(root, 'production_Config.ini')
  fs.writeFileSync(frConfig, '[LANGUAGE]\r\nlanguage=fr\r\n')

  const readyBundle = { manifest: { releaseId: 'rel-fr-1', gameVersion: '3.30.0' }, entries: READY_ENTRIES }

  // 1. 法语槽被第三方汉化覆写（language=fr, languagesDatSlot=French, detectedSlot=French, isEnglishOriginal=false）
  const frCjkService = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-fr-cjk'),
    configPath: frConfig,
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        const payload = {
          protocolVersion: 1,
          extractorVersion: 2,
          clientType: 'steam',
          indexHash: sha256('fr-cjk-index'),
          configLanguage: 'fr',
          languagesDatSlot: 'French',
          englishSlotHasCjk: false,
          detectedSlot: 'French',
          isEnglishOriginal: false,
          skippedTables: [],
          skippedCsdBlocks: 0,
          datEntries: [
            { table: 'words', id: 'hash:mageblood', field: 'Text2', text: '法语槽法血' },
            { table: 'baseitemtypes', id: 'Metadata/Items/Belts/Belt3', field: 'Name', text: '法语槽重革腰带' },
            { table: 'clientstrings', id: 'ItemPopupCorrupted', field: 'Text', text: '已腐化' }
          ],
          csdEntries: [
            {
              csdPath: 'metadata/statdescriptions/stat_descriptions.csd',
              id: 'base_maximum_life',
              statIds: ['base_maximum_life'],
              variantIndex: 0,
              condition: '#',
              handlers: '',
              placeholders: ['{0:+d}'],
              text: '{0:+d} 法语槽最大生命'
            }
          ]
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: false, indexHash: payload.indexHash, detectedSlot: 'French', outputPath: input.outputPath }
      }
    }
  })
  frCjkService.state.gameDirectory = frCjkDir

  const frCjkRes = await frCjkService.refreshClientDictionaryOverlay()
  assert.equal(frCjkRes.ok, true)
  assert.equal(frCjkRes.isEnglishOriginal, false)
  assert.equal(frCjkRes.detectedSlot, 'French')
  assert.equal(frCjkRes.detectedGameLanguage, 'zh-CN')
  const frCjkStatus = frCjkService.getStatus()
  assert.equal(frCjkStatus.configLanguage, 'fr')
  assert.equal(frCjkStatus.clientDictionary.detectedSlot, 'French')
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'international', localizationStatus: frCjkStatus }), 'zh-CN')
  const frDict = createLocalizationDictionary(frCjkService.getReadOnlyEntries())
  assert.equal(frDict.toEnglish('法语槽法血'), 'Mageblood')
  assert.equal(frDict.toEnglish('法语槽重革腰带'), 'Heavy Belt')
  assert.equal(frDict.toEnglish('+88 法语槽最大生命'), '+88 to maximum Life')

  // 2. 纯法语原版客户端（language=fr, languagesDatSlot=French, 不含 CJK -> isEnglishOriginal=true）：零 overlay、零云端拉取
  let pureFrDownloads = 0
  const pureFrService = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-pure-fr'),
    configPath: frConfig,
    downloader: {
      load() { return null },
      async check() { pureFrDownloads += 1; return { releaseId: 'should-not-download' } },
      async download() { pureFrDownloads += 1 },
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        const payload = {
          protocolVersion: 1,
          extractorVersion: 2,
          clientType: 'steam',
          indexHash: sha256('pure-fr-index'),
          configLanguage: 'fr',
          languagesDatSlot: 'French',
          englishSlotHasCjk: false,
          detectedSlot: 'English',
          isEnglishOriginal: true,
          skippedTables: [],
          skippedCsdBlocks: 0,
          datEntries: [],
          csdEntries: []
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: true, indexHash: payload.indexHash, detectedSlot: 'English', outputPath: input.outputPath }
      }
    }
  })
  pureFrService.state.gameDirectory = pureFrDir

  const pureFrRes = await pureFrService.refreshClientDictionaryOverlay()
  assert.equal(pureFrRes.ok, true)
  assert.equal(pureFrRes.isEnglishOriginal, true)
  assert.equal(pureFrDownloads, 0, '纯法语客户端绝不应拉取中文词库')
  assert.equal(pureFrService.getReadOnlyRevision(), '')
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'international', localizationStatus: pureFrService.getStatus() }), 'en')
})

test('多客户端共存与未注册目录自动发现：未手选目录时优先命中运行中 PoE 国际服进程目录并排除国服/PoE2', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-multi-client-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const steamDir = path.join(root, 'steamapps', 'common', 'Path of Exile')
  const standaloneDir = path.join(root, 'PoE_Standalone')
  const portableDir = path.join(root, 'PoE_Portable')
  const cnDir = path.join(root, 'WeGameApps', 'PathOfExileCN')
  fs.mkdirSync(path.join(steamDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(standaloneDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(portableDir, 'Bundles2'), { recursive: true })
  fs.mkdirSync(path.join(cnDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(steamDir, 'Bundles2', '_.index.bin'), Buffer.from('multi-steam-index'))
  fs.writeFileSync(path.join(steamDir, 'PathOfExileSteam.exe'), '')
  fs.writeFileSync(path.join(standaloneDir, 'Bundles2', '_.index.bin'), Buffer.from('multi-standalone-index'))
  fs.writeFileSync(path.join(standaloneDir, 'PathOfExile_x64.exe'), '')
  fs.writeFileSync(path.join(portableDir, 'Bundles2', '_.index.bin'), Buffer.from('portable-index'))
  fs.writeFileSync(path.join(portableDir, 'PathOfExile_x64.exe'), '')
  fs.writeFileSync(path.join(cnDir, 'Bundles2', '_.index.bin'), Buffer.from('cn-index'))
  fs.writeFileSync(path.join(cnDir, 'PathOfExile_x64Tencent.exe'), '')

  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=fr\r\n')
  const readyBundle = { manifest: { releaseId: 'rel-multi-1', gameVersion: '3.30.0' }, entries: READY_ENTRIES }

  const makeHelper = (calledDirs) => ({
    available: () => true,
    async run(op, input) {
      assert.equal(op, 'extract-client-dictionary')
      calledDirs.push(input.gameDirectory)
      const label = input.gameDirectory === standaloneDir
        ? '官网端法血'
        : (input.gameDirectory === steamDir ? 'Steam端法血' : '便携端法血')
      const indexHash = sha256(
        fs.readFileSync(path.join(input.gameDirectory, 'Bundles2', '_.index.bin'))
      )
      const payload = {
        ...makeThirdPartyEnglishOverwritePayload(indexHash),
        configLanguage: 'fr',
        languagesDatSlot: 'French',
        detectedSlot: 'French',
        englishSlotHasCjk: false,
        datEntries: [{ table: 'words', id: 'hash:mageblood', field: 'Text2', text: label }],
        csdEntries: []
      }
      fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
      return { isEnglishOriginal: false, indexHash, detectedSlot: 'French', outputPath: input.outputPath }
    }
  })

  // 1. discovered.length === 2（Steam + 官网版共存），当前运行官网版进程 -> 自动命中官网版目录
  const standaloneCalled = []
  const svcStandalone = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-standalone'),
    configPath,
    discover: async () => [
      { clientKind: 'steam', gameDirectory: steamDir },
      { clientKind: 'standalone', gameDirectory: standaloneDir }
    ],
    probeClient: {
      async detectSessions() {
        return [{ id: 1001, startedAt: null, executablePath: path.join(standaloneDir, 'PathOfExile_x64.exe') }]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: makeHelper(standaloneCalled)
  })
  const resStandalone = await svcStandalone.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resStandalone.ok, true)
  assert.deepEqual(standaloneCalled, [standaloneDir])
  assert.equal(svcStandalone.getReadOnlyEntries().find(e => e.id === 'hash:mageblood')?.client, '官网端法血')

  // 2. discovered.length === 2，同时存在国服与 PoE2 进程干扰，另运行 Steam 国际服进程 -> 跳过国服与 PoE2，命中 Steam 国际服
  const steamCalled = []
  const svcSteam = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-steam'),
    configPath,
    discover: async () => [
      { clientKind: 'steam', gameDirectory: steamDir },
      { clientKind: 'standalone', gameDirectory: standaloneDir }
    ],
    probeClient: {
      async detectSessions() {
        return [
          { id: 2001, startedAt: null, executablePath: path.join(cnDir, 'PathOfExile_x64Tencent.exe') },
          { id: 2002, startedAt: null, executablePath: path.join(root, 'PoE2', 'PathOfExile2Steam.exe') },
          { id: 2003, startedAt: null, executablePath: path.join(steamDir, 'PathOfExileSteam.exe') }
        ]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: makeHelper(steamCalled)
  })
  const resSteam = await svcSteam.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resSteam.ok, true)
  assert.deepEqual(steamCalled, [steamDir])
  assert.equal(svcSteam.getReadOnlyEntries().find(e => e.id === 'hash:mageblood')?.client, 'Steam端法血')

  // 3. discovered.length === 0（未注册的便携/拷贝国际服客户端），运行中进程命中便携目录 -> 自动提取
  const portableCalled = []
  const svcPortable = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-portable'),
    configPath,
    discover: async () => [],
    probeClient: {
      async detectSessions() {
        return [{ id: 3001, startedAt: null, executablePath: path.join(portableDir, 'PathOfExile_x64.exe') }]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: makeHelper(portableCalled)
  })
  const resPortable = await svcPortable.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resPortable.ok, true)
  assert.deepEqual(portableCalled, [portableDir])
  assert.equal(svcPortable.getReadOnlyEntries().find(e => e.id === 'hash:mageblood')?.client, '便携端法血')

  // 4. discovered.length === 2 且当前仅运行国服或无游戏进程 -> 不盲猜、不碰国服，安全返回 missing_game_directory
  const noneCalled = []
  const svcNone = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-none'),
    configPath,
    discover: async () => [
      { clientKind: 'steam', gameDirectory: steamDir },
      { clientKind: 'standalone', gameDirectory: standaloneDir }
    ],
    probeClient: {
      async detectSessions() {
        return [{ id: 4001, startedAt: null, executablePath: path.join(cnDir, 'PathOfExile_x64Tencent.exe') }]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: makeHelper(noneCalled)
  })
  const resNone = await svcNone.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resNone.ok, false)
  assert.equal(resNone.skipped, true)
  assert.equal(resNone.reason, 'missing_game_directory')
  assert.deepEqual(noneCalled, [])
})

test('P1 回归：真实 PoE 2 路径（Path of Exile 2 / PathOfExile2 / 流放之路2 / steam_appid 2694490 / 非 238960 Steam 清单）均严禁误判为 PoE 1，且已手选目录不被运行中进程覆盖', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseB-poe2-guard-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const steamappsDir = path.join(root, 'steamapps')
  const steamPoe2Dir = path.join(steamappsDir, 'common', 'Path of Exile 2')
  const steamRenamedPoe2Dir = path.join(steamappsDir, 'common', 'CustomActionRPG')
  const steamPoe1Dir = path.join(steamappsDir, 'common', 'Path of Exile')
  const standalonePoe2Dir = path.join(root, 'Games', 'Path of Exile 2')
  const compactPoe2Dir = path.join(root, 'Games', 'PathOfExile2')
  const cnNamedPoe2Dir = path.join(root, 'Games', '流放之路2')
  const appIdPoe2Dir = path.join(root, 'Games', 'CustomPoeFolder')
  const manualPoe1Dir = path.join(root, 'ManualPoe1')

  for (const dir of [steamPoe2Dir, steamRenamedPoe2Dir, steamPoe1Dir, appIdPoe2Dir, manualPoe1Dir]) {
    fs.mkdirSync(path.join(dir, 'Bundles2'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Bundles2', '_.index.bin'), Buffer.from(`idx-${path.basename(dir)}`))
  }
  fs.writeFileSync(path.join(steamPoe2Dir, 'PathOfExileSteam.exe'), '')
  fs.writeFileSync(path.join(steamRenamedPoe2Dir, 'PathOfExileSteam.exe'), '')
  fs.writeFileSync(path.join(steamPoe1Dir, 'PathOfExileSteam.exe'), '')
  fs.writeFileSync(path.join(steamPoe1Dir, 'steam_appid.txt'), '238960\n')
  fs.writeFileSync(
    path.join(steamappsDir, 'appmanifest_238960.acf'),
    '"AppState"\n{\n\t"appid"\t\t"238960"\n\t"installdir"\t\t"Path of Exile"\n\t"buildid"\t\t"18000000"\n\t"StateFlags"\t\t"4"\n}\n'
  )
  fs.writeFileSync(
    path.join(steamappsDir, 'appmanifest_2694490.acf'),
    '"AppState"\n{\n\t"appid"\t\t"2694490"\n\t"installdir"\t\t"Path of Exile 2"\n\t"buildid"\t\t"19000000"\n\t"StateFlags"\t\t"4"\n}\n'
  )

  for (const dir of [standalonePoe2Dir, compactPoe2Dir, cnNamedPoe2Dir]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'Content.ggpk'), Buffer.from('synthetic-ggpk'))
    fs.writeFileSync(path.join(dir, 'PathOfExile.exe'), '')
    fs.writeFileSync(path.join(dir, 'PathOfExile_x64.exe'), '')
  }

  fs.writeFileSync(path.join(appIdPoe2Dir, 'PathOfExileSteam.exe'), '')
  fs.writeFileSync(path.join(appIdPoe2Dir, 'steam_appid.txt'), '2694490\r\n')

  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=fr\r\n')
  const readyBundle = { manifest: { releaseId: 'rel-poe2-guard-1', gameVersion: '3.30.0' }, entries: READY_ENTRIES }

  const poe2ExecutableCases = [
    path.join(steamPoe2Dir, 'PathOfExileSteam.exe'),
    path.join(steamRenamedPoe2Dir, 'PathOfExileSteam.exe'),
    path.join(standalonePoe2Dir, 'PathOfExile.exe'),
    path.join(compactPoe2Dir, 'PathOfExile_x64.exe'),
    path.join(cnNamedPoe2Dir, 'PathOfExile_x64.exe'),
    path.join(appIdPoe2Dir, 'PathOfExileSteam.exe')
  ]

  // 1. 仅运行上述任意真实 PoE 2 客户端时，discovered 为空绝不得触发提取
  for (let i = 0; i < poe2ExecutableCases.length; i += 1) {
    const exePath = poe2ExecutableCases[i]
    const calledDirs = []
    const svc = new LocalizationService({
      serverId: 'international',
      storageRoot: path.join(root, `storage-poe2-${i}`),
      configPath,
      discover: async () => [],
      probeClient: {
        async detectSessions() {
          return [{ id: 5000 + i, startedAt: null, executablePath: exePath }]
        }
      },
      downloader: {
        load(filename) { return filename === 'ready.json' ? readyBundle : null },
        loadCachedHistory() { return null }
      },
      helper: {
        available: () => true,
        async run(op, input) {
          calledDirs.push(input.gameDirectory)
          return { isEnglishOriginal: true, indexHash: '0'.repeat(64) }
        }
      }
    })
    const res = await svc.refreshClientDictionaryOverlay({ allowDiscover: true })
    assert.equal(res.ok, false, `PoE 2 进程 ${exePath} 不得命中 PoE 1 提取`)
    assert.equal(res.skipped, true)
    assert.equal(res.reason, 'missing_game_directory')
    assert.deepEqual(calledDirs, [], `PoE 2 进程 ${exePath} 绝不应调用 helper`)
  }

  // 2. PoE 2 与合法 Steam PoE 1（appmanifest_238960.acf + steam_appid=238960）同时运行时，跳过全部 PoE 2 并精准命中 Steam PoE 1
  const poe1Called = []
  const svcWithRealPoe1 = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-poe1-alongside-poe2'),
    configPath,
    discover: async () => [],
    probeClient: {
      async detectSessions() {
        return [
          ...poe2ExecutableCases.map((exePath, idx) => ({ id: 6000 + idx, startedAt: null, executablePath: exePath })),
          { id: 6999, startedAt: null, executablePath: path.join(steamPoe1Dir, 'PathOfExileSteam.exe') }
        ]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        poe1Called.push(input.gameDirectory)
        const indexHash = sha256(fs.readFileSync(path.join(input.gameDirectory, 'Bundles2', '_.index.bin')))
        const payload = {
          ...makeThirdPartyEnglishOverwritePayload(indexHash),
          configLanguage: 'fr',
          languagesDatSlot: 'French',
          detectedSlot: 'French',
          englishSlotHasCjk: false,
          datEntries: [{ table: 'words', id: 'hash:mageblood', field: 'Text2', text: 'PoE1精准法血' }],
          csdEntries: []
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: false, indexHash, detectedSlot: 'French', outputPath: input.outputPath }
      }
    }
  })
  const resPoe1 = await svcWithRealPoe1.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resPoe1.ok, true)
  assert.deepEqual(poe1Called, [steamPoe1Dir])
  assert.equal(svcWithRealPoe1.getReadOnlyEntries().find(e => e.id === 'hash:mageblood')?.client, 'PoE1精准法血')

  // 3. 已手动配置游戏目录时，不触发运行中进程探测，也不被运行中的其他进程覆盖
  let probeCalled = false
  const manualCalled = []
  const svcManual = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage-manual-priority'),
    configPath,
    discover: async () => [{ clientKind: 'steam', gameDirectory: steamPoe1Dir }],
    probeClient: {
      async detectSessions() {
        probeCalled = true
        return [{ id: 7001, startedAt: null, executablePath: path.join(steamPoe1Dir, 'PathOfExileSteam.exe') }]
      }
    },
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        manualCalled.push(input.gameDirectory)
        const indexHash = sha256(fs.readFileSync(path.join(input.gameDirectory, 'Bundles2', '_.index.bin')))
        const payload = {
          ...makeThirdPartyEnglishOverwritePayload(indexHash),
          configLanguage: 'fr',
          languagesDatSlot: 'French',
          detectedSlot: 'French',
          englishSlotHasCjk: false,
          datEntries: [{ table: 'words', id: 'hash:mageblood', field: 'Text2', text: '手选目录法血' }],
          csdEntries: []
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: false, indexHash, detectedSlot: 'French', outputPath: input.outputPath }
      }
    }
  })
  svcManual.state.gameDirectory = manualPoe1Dir
  const resManual = await svcManual.refreshClientDictionaryOverlay({ allowDiscover: true })
  assert.equal(resManual.ok, true)
  assert.equal(probeCalled, false, '已手选目录时不应触发运行中进程探测')
  assert.deepEqual(manualCalled, [manualPoe1Dir])
  assert.equal(svcManual.state.gameDirectory, manualPoe1Dir)
  assert.equal(svcManual.getReadOnlyEntries().find(e => e.id === 'hash:mageblood')?.client, '手选目录法血')
})
