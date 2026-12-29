import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { createApproximateStatIndex, canonicalOrderSkeleton } from '../electron/modules/localization/approximateStat.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { createFaustusRuntimeLanguage } from '../electron/modules/faustus/runtimeLanguage.js'
import { createLocalizedSanctumCatalog } from '../electron/modules/sanctum/localization.js'
import { CraftingDataRepository } from '../electron/modules/crafting/dataRepository.js'
import { buildEnToZhNameMap } from '../electron/modules/stashValuation/valuator.js'
import { resolveEffectiveGameLanguage } from '../shared/gameLanguage.js'
import { runtimeCurrencyNames } from '../shared/craftingRuntimeConfig.js'
import { evaluateCurrencyIdentity, evaluateEssenceIdentity } from '../shared/currencyIdentityRules.js'
import { toSimplifiedChinese } from '../electron/modules/localization/opencc.js'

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
const makeStat = (id, en, cn = '', tw = '', variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: sha256(en),
  stats: { ids: [id], variants }
})

const READONLY_ENTRIES = [
  makeDat('baseitemtypes', 'Metadata/Items/Belts/Belt3', 'Name', 'Heavy Belt', '重革腰带', '重革腰帶'),
  makeDat('baseitemtypes', 'Metadata/Items/Belts/Belt1', 'Name', 'Leather Belt', '皮革腰带', '皮革腰帶'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyRerollRare', 'Name', 'Chaos Orb', '混沌石', '混沌石'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyModValues', 'Name', 'Divine Orb', '神圣石', '神聖石'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyUpgradeToRare', 'Name', 'Orb of Alchemy', '点金石', '點金石'),
  makeDat('baseitemtypes', 'Metadata/Items/Currency/CurrencyEssenceGreed7', 'Name', 'Deafening Essence of Greed', '破空之贪婪精华', '震耳欲聾的貪婪精髓'),
  makeDat('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/OneHandSword1', 'Name', 'Rusted Sword', '锈剑', '鏽劍'),
  makeDat('baseitemtypes', 'Metadata/Items/Rings/Ring2', 'Name', 'Coral Ring', '珊瑚戒指', '珊瑚戒指'),
  makeDat('words', 'hash:mageblood', 'Text2', 'Mageblood', '法师之血', '魔血'),
  makeDat('words', 'hash:headhunter', 'Text2', 'Headhunter', '猎首', '獵首'),
  makeDat('words', 'hash:voidbattery', 'Text2', 'Void Battery', '潜能魔棒', '虛空電池'),
  makeDat('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/Wands/Wand14', 'Name', 'Prophecy Wand', '预言法杖', '預言法杖'),
  makeDat('mods', 'IncreasedLife5', 'Name', 'Vigorous', '活力的', '強健的'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelTitle', 'Text', 'Merchant', '商人', '商人'),
  makeDat('clientstrings2', 'AsyncTradeStashTabName', 'Text', 'Shop', '商店', '商店'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelPriceItemConfirmationTitle', 'Text', 'Set Item Price', '设置物品价格', '設置物品價格'),
  makeDat('clientstrings2', 'AsyncTradeStashPanelPriceItemConfirmationActionButton', 'Text', 'List Item', '上架物品', '上架物品'),
  makeDat('clientstrings', 'SanctumMultiNowReward', 'Text', 'Receive {0}x {1} right now', '立即获得 {0} 个 {1}', '立即獲得 {0} 個 {1}'),
  makeDat('clientstrings', 'ItemDisplayFlaskLifeRecoveryNSeconds', 'Text', 'Recovers {0} Life over {1} Seconds', '在 {1} 秒内回复 {0} 点生命', '在 {1} 秒內回復 {0} 生命'),
  makeStat('base_maximum_life', '{0:+d} to maximum Life', '{0:+d} 最大生命', '{0:+d} 最大生命'),
  makeStat('maximum_life_+%', '{0}% increased maximum Life', '最大生命提高 {0}%', '增加 {0}% 最大生命'),
  makeStat('local_armour_+%', '{0}% increased Armour', '护甲提高 {0}%', '增加 {0}% 護甲'),
  makeStat('base_attack_speed_+%', '{0}% increased Attack Speed', '攻击速度加快 {0}%', '增加 {0}% 攻擊速度'),
  makeStat('base_cold_damage_resistance_%', '{0:+d}% to Cold Resistance', '{0:+d}% 冰冷抗性', '{0:+d}% 冰冷抗性'),
  makeStat('base_strength', '{0:+d} to Strength', '{0:+d} 力量', '{0:+d} 力量'),
  makeStat('base_dexterity', '{0:+d} to Dexterity', '{0:+d} 敏捷', '{0:+d} 敏捷'),
  makeStat('mana_cost_+%', '{0}% reduced Mana Cost of Skills', '技能魔力消耗降低 {0}%', '減少 {0}% 技能魔力消耗')
]

const TEST_CATALOG = {
  items: [
    { category: 'accessory', name: 'Mageblood', baseType: 'Heavy Belt', type: 'Heavy Belt', text: 'Mageblood Heavy Belt', unique: true },
    { category: 'accessory', name: 'Headhunter', baseType: 'Leather Belt', type: 'Leather Belt', text: 'Headhunter Leather Belt', unique: true },
    { category: 'weapon', name: 'Void Battery', baseType: 'Prophecy Wand', type: 'Prophecy Wand', text: 'Void Battery Prophecy Wand', unique: true },
    { category: 'accessory', baseType: 'Heavy Belt', type: 'Heavy Belt', text: 'Heavy Belt' },
    { category: 'accessory', baseType: 'Leather Belt', type: 'Leather Belt', text: 'Leather Belt' },
    { category: 'accessory', baseType: 'Coral Ring', type: 'Coral Ring', text: 'Coral Ring' },
    { category: 'currency', baseType: 'Chaos Orb', type: 'Chaos Orb', text: 'Chaos Orb' },
    { category: 'currency', baseType: 'Divine Orb', type: 'Divine Orb', text: 'Divine Orb' }
  ],
  stats: [
    { id: 'explicit.stat_3299347043', type: 'explicit', ids: { explicit: 'explicit.stat_3299347043' }, label: '+# to maximum Life', matchers: ['+# to maximum Life'] },
    { id: 'explicit.stat_983749596', type: 'explicit', ids: { explicit: 'explicit.stat_983749596' }, label: '#% increased maximum Life', matchers: ['#% increased maximum Life'] },
    { id: 'explicit.stat_1062208444', type: 'explicit', ids: { explicit: 'explicit.stat_1062208444' }, label: '#% increased Armour', matchers: ['#% increased Armour'] },
    { id: 'explicit.stat_4220027924', type: 'explicit', ids: { explicit: 'explicit.stat_4220027924' }, label: '+#% to Cold Resistance', matchers: ['+#% to Cold Resistance'] },
    { id: 'explicit.stat_4080418644', type: 'explicit', ids: { explicit: 'explicit.stat_4080418644' }, label: '+# to Strength', matchers: ['+# to Strength'] }
  ],
  static: [],
  currencyLabels: {}
}

test('统一只读词库供给层：active 为空时自动支撑做装、入库、浮士德、圣所、做装模拟器、估值与无头查价', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseA-ro-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const readyBundle = { manifest: { releaseId: 'ro-3.30', gameVersion: '3.30.0' }, entries: READONLY_ENTRIES }
  let downloadCalls = 0
  let inspectCalled = false
  let helperCalled = false

  const downloader = {
    load(filename) { return filename === 'ready.json' ? null : null },
    async check() { return { releaseId: 'ro-3.30' } },
    async download() { downloadCalls += 1 },
    async loadAsync(filename) { return filename === 'ready.json' ? readyBundle : null },
    loadCachedHistory() { return null }
  }
  const locService = new LocalizationService({
    serverId: 'international',
    storageRoot: root,
    downloader,
    inspect: () => { inspectCalled = true; return null },
    helper: { available: () => true, run: async () => { helperCalled = true; return {} } }
  })

  // 未启用助手汉化（active 为空），首次按需静默拉取只读词库，绝不触碰游戏目录
  assert.equal(locService.getActiveEntries().length, 0)
  assert.equal(locService.getReadOnlyEntries().length, 0)
  const ensured = await locService.ensureReadOnlyDictionary()
  assert.equal(ensured.ready, true)
  assert.equal(ensured.revision, 'ro-3.30')
  assert.equal(downloadCalls, 1)
  assert.equal(inspectCalled, false)
  assert.equal(helperCalled, false)
  assert.equal(locService.getActiveEntries().length, 0, '只读拉取绝不写入 active')
  assert.equal(locService.getReadOnlyEntries().length, READONLY_ENTRIES.length)
  assert.equal(locService.getPriceCheckEntries().length, READONLY_ENTRIES.length, '旧别名 100% 兼容')

  // 1. LocalizationRuntime + 做装/洗图剪贴板解析 + 仓库入库底材映射（含繁转简别名）
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => locService.getReadOnlyEntries(),
    revision: () => locService.getReadOnlyRevision(),
    status: () => locService.getStatus(),
    ensureDictionary: (opts) => locService.ensureReadOnlyDictionary(opts),
    catalog: () => TEST_CATALOG
  })
  const snapshot = runtime.snapshot()
  assert.equal(snapshot.revision, 'ro-3.30')
  assert.equal(snapshot.nameAliases['重革腰帶'], 'Heavy Belt')
  assert.equal(snapshot.nameAliases['重革腰带'], 'Heavy Belt')
  assert.equal(snapshot.nameAliases['震耳欲聋的贪婪精髓'], 'Deafening Essence of Greed')
  assert.ok(snapshot.essenceNames.includes('震耳欲聾的貪婪精髓'))
  assert.ok(snapshot.essenceNames.includes('震耳欲聋的贪婪精髓'))

  // 自动做装评估：台服繁转简装备可直接通过 LocalizationRuntime 解析并命中词缀
  const evaluated = evaluateClipboardItem({
    clipboardText: [
      '物品类别: 腰带',
      '稀有度: 稀有',
      '风暴 扣带',
      '重革腰带',
      '--------',
      '物品等级: 86',
      '--------',
      '{ 【前缀】 "强健的" (T1) — 生命 }',
      '增加 12% 最大生命',
      '+92 最大生命'
    ].join('\n'),
    config: {
      localizationRevision: 'ro-3.30',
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
  assert.equal(evaluated.result.error, undefined)
  assert.equal(evaluated.result.baseName, 'Heavy Belt')
  assert.equal(evaluated.result.affixMatch, true)

  // 通货与精华预检补齐繁中/繁转简
  const expectedCurrencies = runtimeCurrencyNames('international', snapshot)
  assert.ok(expectedCurrencies.alchemy.includes('點金石'))
  assert.ok(expectedCurrencies['lesser-eldritch-ember'].includes('低阶灼烙余烬'))
  assert.equal(evaluateCurrencyIdentity('物品種類: 通貨\n稀有度: 通貨\n點金石\n--------\n堆疊數量: 10/20', {
    currency: 'alchemy',
    expectedNames: expectedCurrencies
  }).matched, true)
  assert.equal(evaluateCurrencyIdentity('物品类别: 通货\n稀有度: 通货\n低阶灼烙余烬\n--------\n堆叠数量: 5/10', {
    currency: 'lesser-eldritch-ember',
    expectedNames: expectedCurrencies
  }).matched, true)
  assert.equal(evaluateEssenceIdentity('物品类别: 通货\n稀有度: 通货\n震耳欲聋的贪婪精髓\n--------\n堆叠数量: 3/9', {
    itemLanguage: 'en',
    canonicalEssenceNames: snapshot.canonicalEssenceNames,
    essenceNames: snapshot.essenceNames
  }).matched, true)
  // 无词库时也不误放行非精华通货
  assert.equal(evaluateEssenceIdentity('物品类别: 通货\n稀有度: 通货\n混沌石\n--------\n堆叠数量: 3/20', {
    itemLanguage: 'en',
    canonicalEssenceNames: [],
    essenceNames: []
  }).matched, false)

  // 2. 浮士德中文锚点、币种与底材别名（含繁转简）
  const faustusLang = createFaustusRuntimeLanguage({
    server: { id: 'international' },
    entries: locService.getReadOnlyEntries(),
    revision: locService.getReadOnlyRevision(),
    footprints: { items: {} }
  })
  assert.ok(faustusLang.anchors.priceTitle.includes('设置物品价格'))
  assert.ok(faustusLang.anchors.priceTitle.includes('設置物品價格'))
  assert.ok(faustusLang.currencies.divine.includes('神圣石'))
  assert.ok(faustusLang.currencies.divine.includes('神聖石'))
  assert.equal(faustusLang.itemBaseAliases['重革腰带'], 'heavy belt')
  assert.equal(faustusLang.itemBaseAliases['重革腰帶'], 'heavy belt')

  // 3. 禁忌圣所中文目录与繁转简奖励模板
  const sanctumBase = {
    server: 'international',
    entries: [
      { id: 'reward-divine', kind: 'reward', name: 'Divine Orb', aliases: [], descriptions: [] }
    ]
  }
  const localizedSanctum = createLocalizedSanctumCatalog(sanctumBase, {
    entriesProvider: () => locService.getReadOnlyEntries(),
    revisionProvider: () => locService.getReadOnlyRevision()
  })
  const parsedRewardTw = localizedSanctum.parseReward('立即獲得 2 個 神聖石')
  assert.equal(parsedRewardTw?.status, 'matched')
  assert.equal(parsedRewardTw?.currency, 'Divine Orb')
  const parsedRewardSimp = localizedSanctum.parseReward('立即获得 2 个 神圣石')
  assert.equal(parsedRewardSimp?.status, 'matched')
  assert.equal(parsedRewardSimp?.currency, 'Divine Orb')

  // 4. 做装模拟器：未启用助手汉化时同样可用只读词库开启中文联想，且官繁自动选 tw
  const repo = new CraftingDataRepository({
    storageRoot: root,
    server: { id: 'international' },
    localizationRuntime: new LocalizationRuntime({
      serverId: 'international',
      entries: () => locService.getReadOnlyEntries(),
      revision: () => locService.getReadOnlyRevision(),
      status: () => ({ mode: null, mappingState: 'none', configLanguage: 'zh-TW', thirdPartyPatchSignals: [] })
    })
  })
  repo.refreshLocalization()
  assert.equal(repo.isLocalizationActive(), true)
  assert.equal(repo.localizationLocale, 'tw')

  // 5. 仓库资产估值 / 刷图收益中文展示
  const enToZh = buildEnToZhNameMap(locService.getReadOnlyEntries())
  assert.equal(enToZh.get('heavy belt'), '重革腰带')
  assert.equal(enToZh.get('divine orb'), '神圣石')

  // 6. 无头查价按需懒加载只读词库
  let headlessFetched = false
  let headlessEntries = []
  let headlessRev = ''
  const headlessService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, league: 'Standard' }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search() { return { id: 'q1', result: [], total: 0 } }
    },
    catalog: TEST_CATALOG,
    catalogStatus: { provider: 'official', gameVersion: 'live', degraded: false, stale: false },
    localizationProvider: () => headlessEntries,
    localizationRevisionProvider: () => headlessRev,
    ensurePriceCheckLocalization: async () => {
      headlessFetched = true
      headlessEntries = READONLY_ENTRIES
      headlessRev = 'ro-3.30'
      return { ready: true, revision: 'ro-3.30' }
    }
  })
  const headlessQuote = await headlessService.quoteInstantMarket({
    league: 'Standard',
    itemText: '物品类别: 腰带\n稀有度: 传奇\n魔血\n重革腰带\n--------\n物品等级: 85'
  })
  assert.equal(headlessFetched, true)
  assert.notEqual(headlessQuote.quoteStatus, 'error', headlessQuote.message)
})

test('shared/gameLanguage.js 去绑定：结合 configLanguage、observedLanguage 与第三方补丁信号合理判定语言', () => {
  // 未启用助手汉化但 production_Config.ini 为 zh-TW / zh-CN
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'zh-TW', thirdPartyPatchSignals: [] }
  }), 'zh-TW')
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'zh-CN', thirdPartyPatchSignals: [] }
  }), 'zh-CN')
  // 第三方覆盖英文原位（configLanguage 仍是 en，但有第三方补丁信号）
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'en', thirdPartyPatchSignals: ['dat_probe_mismatch'] }
  }), 'zh-CN')
  // 运行时可观测信号与显式偏好
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'en' },
    observedLanguage: 'zh-TW'
  }), 'zh-TW')
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'zh-TW' },
    explicitLanguage: 'en'
  }), 'en')
  // 纯英文未启汉化且无第三方/观测信号仍为 en
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { mode: null, mappingState: 'none', configLanguage: 'en', thirdPartyPatchSignals: [] }
  }), 'en')
  // 国服恒锁定 zh-CN
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'cn',
    explicitLanguage: 'en',
    observedLanguage: 'zh-TW'
  }), 'zh-CN')
})

test('全表繁转简索引、跨词系防歧义回归、双语并排快通道、第三方词缀头容错与语序规范化端到端回归', () => {
  // 故意构造一条跨词系碰撞条目：国服精确 cn="潜能魔棒" vs 另一条目繁转简也撞名
  const entriesWithCollision = [
    ...READONLY_ENTRIES,
    makeDat('words', 'hash:fake-collision', 'Text2', 'Collision Unique', '', '潛能魔棒')
  ]
  const dict = createLocalizationDictionary(entriesWithCollision)

  // 1. 台服繁转简传奇（魔血 + 重革腰带、虚空电池 + 预言法杖）
  const magebloodSimp = dict.resolve([
    '物品类别: 腰带',
    '稀有度: 传奇',
    '魔血',
    '重革腰带',
    '--------',
    '物品等级: 86',
    '--------',
    '增加 15% 最大生命'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(magebloodSimp.text.includes('Mageblood'))
  assert.ok(magebloodSimp.text.includes('Heavy Belt'))
  assert.ok(magebloodSimp.text.includes('15% increased maximum Life'))

  const voidBatterySimp = dict.resolve([
    '物品类型: 法杖',
    '稀有度: 传奇',
    '虚空电池',
    '预言法杖',
    '--------',
    '物品等级: 84'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(voidBatterySimp.text.includes('Void Battery'))
  assert.ok(voidBatterySimp.text.includes('Prophecy Wand'))

  // 国服精确 cn 不被无关条目的 simplify(tw) 碰撞破坏成歧义
  const cnVoidBattery = dict.resolve([
    '物品类别: 法杖',
    '稀有度: 传奇',
    '潜能魔棒',
    '预言法杖',
    '--------',
    '物品等级: 84'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(cnVoidBattery.text.includes('Void Battery'))

  // 2. 魔法单行名繁转简底材剥离 + itemStructure 药剂繁转简
  const magicBelt = dict.resolve([
    '物品类别: 腰带',
    '稀有度: 魔法',
    '强健的重革腰带',
    '--------',
    '物品等级: 84',
    '--------',
    '+80 最大生命'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.equal(magicBelt.magicBaseName, 'Heavy Belt')
  assert.ok(magicBelt.text.includes('+80 to maximum Life'))

  const flaskItem = dict.resolve([
    '物品类别: 生命药剂',
    '稀有度: 普通',
    '重革腰带',
    '--------',
    '在 3.5 秒内回复 2400 生命',
    '--------',
    '物品等级: 70'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(flaskItem.text.includes('Recovers 2400 Life over 3.5 Seconds'))

  // 3. 双语并排文本快通道（仅在精确命中官方目录/词缀模板时采用）
  const bilingualUnique = dict.resolve([
    '物品类别: 腰带',
    '稀有度: 传奇',
    'Headhunter 猎首',
    'Leather Belt 皮革腰带',
    '--------',
    '物品等级: 85',
    '--------',
    '+50 to maximum Life / +50 最大生命',
    '+40% to Cold Resistance | +40% 冰冷抗性 (implicit)'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(bilingualUnique.text.includes('Headhunter'))
  assert.ok(bilingualUnique.text.includes('Leather Belt'))
  assert.ok(bilingualUnique.text.includes('+50 to maximum Life'))
  assert.ok(bilingualUnique.text.includes('+40% to Cold Resistance (implicit)'))

  const bilingualCurrency1 = dict.resolve([
    '物品类别: 通货',
    '稀有度: 通货',
    'Chaos Orb (混沌石)',
    '--------',
    '堆叠数量: 10/20'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(bilingualCurrency1.text.includes('Chaos Orb'))

  const bilingualCurrency2 = dict.resolve([
    '物品类别: 通货',
    '稀有度: 通货',
    '未知中文译名 [Chaos Orb]',
    '--------',
    '堆叠数量: 10/20'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(bilingualCurrency2.text.includes('Chaos Orb'))

  // 双语安全红线：英文段未精确命中官方 catalog 时严禁盲目采纳
  assert.throws(
    () => dict.resolve([
      '物品类别: 腰带',
      '稀有度: 普通',
      'FakeNotInCatalog 伪造底材',
      '--------',
      '物品等级: 85'
    ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true }),
    error => error?.code === 'LOCALIZATION_UNRESOLVED'
  )

  // 4. 第三方词缀头兼容 + allowUnresolvedModifiers: true 单条头容错跳过
  const thirdPartyHeaders = dict.resolve([
    '物品类别: 腰带',
    '稀有度: 稀有',
    '测试腰带',
    '重革腰带',
    '--------',
    '物品等级: 86',
    '--------',
    '{ ★ 【前缀】 "强健的" (层级: 1) — 生命 }',
    '+90 最大生命',
    '{ 完全自造未知第三方词缀头 ??? }',
    '+42% 冰冷抗性'
  ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: true })
  assert.ok(thirdPartyHeaders.text.includes('Prefix Modifier "强健的" (Tier: 1)'))
  assert.ok(thirdPartyHeaders.text.includes('+90 to maximum Life'))
  assert.ok(thirdPartyHeaders.text.includes('+42% to Cold Resistance'))

  // 严格模式下未知词缀头仍硬拦截
  assert.throws(
    () => dict.resolve([
      '物品类别: 腰带',
      '稀有度: 稀有',
      '测试腰带',
      '重革腰带',
      '--------',
      '物品等级: 86',
      '--------',
      '{ 完全自造未知第三方词缀头 ??? }',
      '+42% 冰冷抗性'
    ].join('\n'), { catalog: TEST_CATALOG, allowUnresolvedModifiers: false }),
    error => error?.code === 'LOCALIZATION_HEADER_UNRESOLVED'
  )

  // 5. approximateStat.js 语序规范化与短词缀高精度匹配（严守不误匹配红线）
  assert.equal(canonicalOrderSkeleton('增加 50% 护甲'), 'inc%:护甲')
  assert.equal(canonicalOrderSkeleton('护甲提高 50%'), 'inc%:护甲')
  assert.equal(canonicalOrderSkeleton('最大生命 +80'), 'add:最大生命')
  assert.equal(canonicalOrderSkeleton('+80 最大生命'), 'add:最大生命')
  assert.equal(canonicalOrderSkeleton('减少 15% 技能魔力消耗'), 'dec%:技能魔力消耗')
  assert.equal(canonicalOrderSkeleton('技能魔力消耗降低 15%'), 'dec%:技能魔力消耗')

  const cnOnlyEntries = [
    makeStat('local_armour_+%', '{0}% increased Armour', '护甲提高 {0}%', ''),
    makeStat('base_maximum_life', '{0:+d} to maximum Life', '{0:+d} 最大生命', ''),
    makeStat('mana_cost_+%', '{0}% reduced Mana Cost of Skills', '技能魔力消耗降低 {0}%', ''),
    makeStat('base_strength', '{0:+d} to Strength', '{0:+d} 力量', ''),
    makeStat('base_dexterity', '{0:+d} to Dexterity', '{0:+d} 敏捷', '')
  ]
  const approxIndex = createApproximateStatIndex({
    entries: cnOnlyEntries,
    simplify: value => toSimplifiedChinese(value, { from: 'tw', to: 'cn' }),
    template: value => /\{\d/.test(value) ? { tokens: [{ key: 0 }] } : null
  })
  const armourHit = approxIndex.match('增加 65% 护甲')
  assert.equal(armourHit.candidates.length, 1)
  assert.equal(armourHit.candidates[0].entry.id, 'local_armour_+%')
  assert.equal(armourHit.candidates[0].values.get(0), '65')

  const lifeReverseHit = approxIndex.match('最大生命 +95')
  assert.equal(lifeReverseHit.candidates.length, 1)
  assert.equal(lifeReverseHit.candidates[0].entry.id, 'base_maximum_life')

  const manaReduceHit = approxIndex.match('减少 20% 技能魔力消耗')
  assert.equal(manaReduceHit.candidates.length, 1)
  assert.equal(manaReduceHit.candidates[0].entry.id, 'mana_cost_+%')

  // 严禁把「更多/总增」误配到「提高/增加」，严禁短词缀跨属性误配
  assert.deepEqual(approxIndex.match('更多 65% 护甲').candidates, [])
  assert.deepEqual(approxIndex.match('降低 65% 护甲').candidates, [])
  assert.deepEqual(approxIndex.match('+30 智慧').candidates, [])
})

test('防损护栏回归：检测到第三方补丁残留时仍拒绝叠加写入助手自有汉化', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-phaseA-guard-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const gameDir = path.join(root, 'Path of Exile')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  const readyBundle = { manifest: { releaseId: 'ro-3.30', gameVersion: '3.30.0' }, entries: READONLY_ENTRIES }

  const service = new LocalizationService({
    serverId: 'international',
    storageRoot: root,
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      async check() { return { releaseId: 'ro-3.30', hasUpdate: false } },
      async download() {},
      loadCachedHistory() { return null }
    },
    inspect: () => ({ gameDirectory: gameDir, clientKind: 'steam', indexPath: path.join(gameDir, 'Bundles2', '_.index.bin') }),
    assertWritable: (dir) => ({ gameDirectory: dir, clientKind: 'steam', indexPath: path.join(dir, 'Bundles2', '_.index.bin') }),
    helper: {
      available: () => true,
      run: async (command) => {
        if (command === 'scan' || command === 'apply') {
          throw Object.assign(new Error('检测到第三方补丁残留（LibGGPK3/），禁止叠加写入'), {
            code: 'LOCALIZATION_FAILED',
            reasonCode: 'dat_probe_mismatch'
          })
        }
        return {}
      }
    }
  })

  await assert.rejects(
    () => service.apply({ clientKind: 'steam', gameDirectory: gameDir, mode: 'simplified' }),
    error => error?.reasonCode === 'dat_probe_mismatch' && /禁止叠加写入|第三方补丁残留/.test(error.message)
  )
  // 写操作被拦截，但只读词库仍正常可用
  assert.equal(service.getReadOnlyEntries().length, READONLY_ENTRIES.length)

  // 设置页文案既说明支持第三方汉化，又严守不叠加覆写红线
  const vueSource = fs.readFileSync(new URL('../src/domains/settings/GameLocalizationSettings.vue', import.meta.url), 'utf8')
  assert.match(vueSource, /第三方汉化/)
  assert.match(vueSource, /绝不会强改或叠加覆写第三方补丁/)
  assert.match(vueSource, /绝不修改或覆写第三方补丁/)
})
