import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const entries = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'base-disambiguation-entries.json'), 'utf8'))
const intlCatalog = JSON.parse(fs.readFileSync(path.join(repoRoot, 'electron', 'modules', 'priceCheck', 'catalog.international.json'), 'utf8'))

const ticketConvokingWandText = `物品类别: 法杖
稀 有 度: 稀有
海怪 织术者
召集法杖
--------
法杖
品质: +20% (augmented)
物理伤害: 28-52
火焰，冰霜，闪电伤害: 21-37 (augmented)
攻击暴击率: 8.00%
每秒攻击次数: 1.50
--------
需求:
等级: 72
力量: 98
敏捷: 98
智慧: 242
--------
插槽: R-W-B 
--------
物品等级: 85
--------
品质不提高物理伤害 (enchant)
每 4% 品质使效果区域扩大 1% (enchant)
--------
{ 基底属性 — 傷害, 召喚物 }
召唤生物的伤害提高 29(26-30)%
--------
{ 前缀属性 "严格的" (等阶：1) — 召喚物, 寶石 }
所有召唤生物主动技能石等级 +1
{ 前缀属性 "精华的" — 傷害, 召喚物 }
召唤生物的伤害提高 81(67-82)%
{ 前缀属性 "燃烧的" (等阶：7) — 傷害, 元素, 火焰, 攻擊 }
该装备附加 21(17-24) - 37(35-41) 基础火焰伤害
{ 后缀属性 "激昂之" (等阶：1) — 攻擊, 法術, 速度, 召喚物 }
召唤生物的攻击和施法速度加快 23(23-25)%
{ 后缀属性 "成功之" (等阶：6) — 生命 }
每击败一名敌人获得9(7-10)点生命
{ 大师级 后缀属性 "工艺之" — 法術, 寶石 }
你使用技能时触发一个插入的法术，它有 8 秒冷却时间
通过这种方式触发的法术消耗总增 150%`

function createIntlPriceCheckService(customEntries = entries, analysisRules = null) {
  const searches = []
  const client = {
    server: { id: 'international', label: '国际服' },
    clearCache() {},
    search: async (league, query) => {
      searches.push({ league, query })
      return { id: 'q1', total: 1, result: ['id1'] }
    },
    fetch: async () => ({
      result: [{
        id: 'id1',
        listing: {
          indexed: '2026-12-23T10:00:00Z',
          price: { amount: 5, currency: 'divine' },
          account: { name: 'seller', online: { league: 'Covens' } }
        },
        item: {
          name: '',
          typeLine: 'Convoking Wand',
          baseType: 'Convoking Wand',
          ilvl: 85,
          identified: true
        }
      }]
    })
  }
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client,
    catalog: intlCatalog,
    analysisRules,
    localizationProvider: () => customEntries
  })
  service.runtime.enabled = true
  return { service, searches }
}

function resolveBaseName(dict, text, options = { catalog: intlCatalog, allowUnresolvedModifiers: true }) {
  const resolved = dict.resolve(text, options)
  const lines = resolved.text.split('\n')
  const sep = lines.findIndex(line => /^-{3,}$/.test(line))
  return lines.slice(0, sep).filter(line => line.trim() && !/^(?:Item Class|Rarity):/.test(line)).at(-1)
}

test('FB-20261223-F10AABDD 真实国际服召集法杖端到端精确解析为 Convoking Wand 并完成查价', async () => {
  const { service, searches } = createIntlPriceCheckService()
  const { model } = await service.check({
    text: ticketConvokingWandText,
    league: 'Covens',
    options: { initialSelection: 'all' }
  })

  assert.equal(model.identity.type, 'Convoking Wand')
  const trigger = searches[0].query.query.stats.flatMap(group => group.filters).find(f => f.id === 'crafted.stat_3079007202')
  assert.equal(trigger?.value.min, 100)
  assert.equal(model.identity.category, 'weapon.wand')
  assert.equal(searches.length, 1)
  assert.equal(searches[0].query.query.filters.type_filters.filters.category.option, 'weapon.wand')
  assert.ok(model.stats.some(stat => stat.id === 'implicit.stat_1589917703' && stat.values[0] === 29))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_1589917703' && stat.values[0] === 81))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_2162097452' && stat.values[0] === 1))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_3091578504' && stat.values[0] === 23))
})

test('官方触发工艺按完整双行匹配，简繁英逐行混排与英文剪贴板发相同概率', async () => {
  const { service, searches } = createIntlPriceCheckService()
  const row = entries.find(entry => entry.id === 'trigger_socketed_spell_on_skill_use_%' && entry.field === 'variant:1')
  const rows = ['en', 'cn', 'tw'].map(locale => row[locale].split('\\n'))
  const head = 'Item Class: Wands\nRarity: Rare\nTest Wand\nConvoking Wand\n--------\nItem Level: 85\n--------\n{ Master Crafted Suffix Modifier "of Craft" }\n'
  for (const [first] of rows) for (const [, second] of rows) {
    const text = head + first + '\n' + second
    const { model } = await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
    assert.deepEqual(model.unknownStats, [], text)
    assert.deepEqual(searches.at(-1).query.query.stats.flatMap(group => group.filters).map(f => [f.id, f.value.min]),
      [['crafted.stat_3079007202', 100]], text)
  }
  for (const body of [rows[0][0], rows[0].join('\n').replace('150%', '151%'), rows[0].join('\n').replace('Spell when', 'Spell whenever')]) {
    await service.check({ text: head + body, league: 'Covens', options: { initialSelection: 'all' } })
    assert.ok(!searches.at(-1).query.query.stats.flatMap(group => group.filters).some(f => f.id.endsWith('3079007202')))
  }
})

async function verifyTriggerSelection(dictionary, analysisRules = null) {
  const { service, searches } = createIntlPriceCheckService(dictionary, analysisRules)
  const reports = []
  service.errorDiagnostics = { recordUnmatchedCnLines: data => reports.push(data) }
  const row = dictionary.find(entry => entry.id === 'trigger_socketed_spell_on_skill_use_%' && entry.field === 'variant:1')
  const rows = ['en', 'cn', 'tw'].map(locale => row[locale].split('\\n'))
  const head = ticketConvokingWandText.split('\n').slice(0, -2)
  const triggerFilters = () => searches.at(-1).query.query.stats.flatMap(group => group.filters)
    .filter(f => /\.(?:stat_3079007202|stat_1582781759)$/.test(f.id)).map(f => [f.id, f.value.min])
  for (const [first] of rows) for (const [, second] of rows) {
    const text = [...head, first, second].join('\n')
    const { model } = await service.check({ text, league: 'Covens' })
    assert.deepEqual(model.unknownStats, [], text)
    const trigger = model.stats.find(stat => stat.id === 'crafted.stat_3079007202')
    assert.equal(trigger?.min, 100, text)
    assert.equal(trigger.enabled, false)
    assert.deepEqual(triggerFilters(), [])
    trigger.enabled = true
    await service.check({ model, league: 'Covens' })
    assert.deepEqual(triggerFilters(), [['crafted.stat_3079007202', 100]], text)
  }
  assert.equal(searches.length, 18)
  assert.deepEqual(reports, [])

  const cooldown = dictionary.find(entry => entry.id === 'local_weapon_trigger_socketed_spell_on_skill_use_display_cooldown_ms')
  const explicitHead = [...head.slice(0, -1), '{ Suffix Modifier "of Test" }']
  for (const [locale, seconds] of [['tw', 4], ['en', 8]]) {
    const first = cooldown[locale].split('\\n')[0].replace('{0}', seconds)
    const text = [...explicitHead, first, rows[1][1]].join('\n')
    await service.check({ text, league: 'Covens', options: { initialSelection: 'all' } })
    assert.deepEqual(triggerFilters(), [['explicit.stat_1582781759', seconds]], text)
  }
  const altered = [...head, rows[2][0], rows[0][1].replace('150%', '151%')].join('\n')
  const { model } = await service.check({ text: altered, league: 'Covens', options: { initialSelection: 'all' } })
  assert.ok(model.unknownStats.length > 0)
  assert.deepEqual(triggerFilters(), [])
}

test('同首行冷却候选参与时，完整工单九种语言组合默认关闭，手选发 100%，显式冷却保持原值', async () => {
  await verifyTriggerSelection(entries)
})

test('签名 ready.json 全词库在内置及沙箱引擎下核对召集法杖九种混排的默认和手选请求', async t => {
  const storageRoot = path.join(process.env.APPDATA || '', '流放助手/servers/international/localization')
  if (!fs.existsSync(path.join(storageRoot, 'ready.json'))) return t.skip('未安装签名 ready.json')
  const { entries: live } = new LocalizationDownloader({
    storageRoot, publicKeyFile: path.join(repoRoot, 'electron/assets/localization-public-key.pem')
  }).load('ready.json')
  await verifyTriggerSelection(live)
  const { code } = await bundleAnalysisEngine()
  const engine = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })
  await verifyTriggerSelection(live, { call: (name, ...args) => engine[name](...args) })
})

test('召集法杖在仅具备单一确定性特征（基底/物理面板/纯品质物理/需求下界/高额智慧/前缀/魔法）时均精准消歧', () => {
  const dict = createLocalizationDictionary(entries)

  // 1. 仅凭带范围标注的原生基底（即使中文词缀本身在 stat 表中多义且无 catalog/resolveStatAmbiguity）
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '物品等级: 85',
    '--------',
    '{ 基底属性 — 傷害, 召喚物 }',
    '召唤生物的伤害提高 29(26-30)%'
  ].join('\n'), { allowUnresolvedModifiers: true }), 'Convoking Wand')

  // 2. 仅凭普通复制的 (implicit) 基底数值（无括号范围）
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '物品等级: 85',
    '--------',
    '召唤生物的伤害提高 22% (implicit)'
  ].join('\n')), 'Convening Wand')

  // 3. 仅凭未增幅武器原生物理伤害（含「品质不提高物理伤害」附魔与 0 品质）
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 28-52',
    '--------',
    '物品等级: 85',
    '--------',
    '品质不提高物理伤害 (enchant)'
  ].join('\n')), 'Convoking Wand')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '法杖',
    '物理伤害: 25-47',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Convening Wand')

  // 3b. 繁中「品質不會增加物理傷害」收获附魔下的未增幅物理面板（P1-2）
  assert.equal(resolveBaseName(dict, [
    '物品種類: 法杖',
    '稀有度: 稀有',
    '海怪 織術者',
    '召集法杖',
    '--------',
    '法杖',
    '品質: +20% (augmented)',
    '物理傷害: 28-52',
    '--------',
    '物品等級: 85',
    '--------',
    '品質不會增加物理傷害 (enchant)'
  ].join('\n')), 'Convoking Wand')

  // 4. 纯品质 +20% 增幅推算仅限纯净普通白装（无附魔/无腐化/无忆境）
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 普通',
    '召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 34-62 (augmented)',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Convoking Wand')

  // 5. 需求下界（50 / 183 淘汰 Convoking Wand）与高额属性需求（242 > 170 即使插槽含蓝/白槽也必然归属 Convoking Wand）
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '需求:',
    '等级: 50',
    '智慧: 183',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Convening Wand')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '需求:',
    '等级: 72',
    '智慧: 242',
    '--------',
    '插槽: R-W-B',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Convoking Wand')

  // 6. 带显示前缀（精良的）与魔法底材
  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 普通',
    '精良的 召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 34-62 (augmented)',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Superior Convoking Wand')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 法杖',
    '稀 有 度: 魔法',
    '相位的 召集法杖',
    '--------',
    '需求:',
    '等级: 72',
    '智慧: 242',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Convoking Wand')
})

test('全量盘点的全部同类与跨类同名底材（细剑/长靴/手套/箭袋/魔符/命运卡/宝石/通货/魔物）均精准消歧', () => {
  const dict = createLocalizationDictionary(entries)

  // 龙骨细剑 / 龍骨細劍：Dragonbone Rapier vs Wyrmbone Rapier
  assert.equal(resolveBaseName(dict, [
    '物品类别: 细剑',
    '稀 有 度: 稀有',
    '赤红 之锋',
    '龙骨细剑',
    '--------',
    '需求:',
    '等级: 58',
    '敏捷: 185',
    '--------',
    '插槽: G-G-G',
    '--------',
    '物品等级: 80'
  ].join('\n')), 'Dragonbone Rapier')

  assert.equal(resolveBaseName(dict, [
    '物品種類: 細劍',
    '稀有度: 稀有',
    '赤紅 之鋒',
    '龍骨細劍',
    '--------',
    '細劍',
    '物理傷害: 13-51',
    '--------',
    '物品等級: 80'
  ].join('\n')), 'Wyrmbone Rapier')

  // 術士長靴：Warlock Boots vs Sorcerer Boots
  assert.equal(resolveBaseName(dict, [
    '物品種類: 鞋子',
    '稀有度: 稀有',
    '暗影 之步',
    '術士長靴',
    '--------',
    '能量護盾: 260 (augmented)',
    '--------',
    '需求:',
    '等級: 84',
    '智慧: 177',
    '--------',
    '插槽: B-B-B-B',
    '--------',
    '物品等級: 86'
  ].join('\n')), 'Warlock Boots')

  assert.equal(resolveBaseName(dict, [
    '物品種類: 鞋子',
    '稀有度: 稀有',
    '暗影 之步',
    '術士長靴',
    '--------',
    '需求:',
    '等級: 67',
    '智慧: 123',
    '--------',
    '物品等級: 86'
  ].join('\n')), 'Sorcerer Boots')

  // 丝绸手套：Fingerless Silk Gloves vs Silk Gloves
  assert.equal(resolveBaseName(dict, [
    '物品类别: 手套',
    '稀 有 度: 稀有',
    '风暴之握',
    '丝绸手套',
    '--------',
    '物品等级: 80',
    '--------',
    '{ 基底属性 — 法术, 伤害 }',
    '法术伤害提高 24(20-26)%'
  ].join('\n')), 'Fingerless Silk Gloves')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 手套',
    '稀 有 度: 稀有',
    '风暴之握',
    '丝绸手套',
    '--------',
    '需求:',
    '等级: 25',
    '智慧: 39',
    '--------',
    '物品等级: 80'
  ].join('\n')), 'Silk Gloves')

  // 重矢箭袋：Heavy Arrow Quiver vs Heavy Quiver
  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 14 - 26 基础物理伤害 (implicit)'
  ].join('\n')), 'Heavy Arrow Quiver')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '需求:',
    '等级: 5',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Heavy Quiver')

  // 狼王魔符：T4 Greatwolf Talisman
  assert.equal(resolveBaseName(dict, [
    '物品種類: 項鍊',
    '稀有度: 稀有',
    '荒野 之靈',
    '狼王魔符',
    '--------',
    '魔符階級: 4',
    '--------',
    '需求:',
    '等級: 1',
    '--------',
    '物品等級: 80'
  ].join('\n')), 'Greatwolf Talisman')

  // 跨物品类别同名底材：天堂之石 / 璀璨之石、能量之刃、裂界之玉、恶魔（baseitemtypes vs monstervarieties）
  assert.equal(resolveBaseName(dict, '物品类别: 命运卡\n稀 有 度: 命运卡\n天堂之石\n--------\n堆叠数量: 1/10'), 'The Celestial Stone')
  assert.equal(resolveBaseName(dict, '物品类别: 赏金目标\n稀 有 度: 普通\n天堂之石\n--------\n物品等级: 83'), 'Celestial Stone')
  assert.equal(resolveBaseName(dict, '物品種類: 命運卡\n稀有度: 命運卡\n璀璨之石\n--------\n堆疊數量: 1/10'), 'The Celestial Stone')
  assert.equal(resolveBaseName(dict, '物品类别: 命运卡\n稀 有 度: 命运卡\n能量之刃\n--------\n堆叠数量: 1/7'), 'Energy Sword')
  assert.equal(resolveBaseName(dict, '物品类别: 技能宝石\n稀 有 度: 宝石\n能量之刃\n--------\n等级: 20'), 'Energy Blade')
  assert.equal(resolveBaseName(dict, '物品类别: 通货\n稀 有 度: 通货\n裂界之玉\n--------\n堆叠数量: 1/20', { allowUnresolvedModifiers: true }), 'Unshaping Orb')
  assert.equal(resolveBaseName(dict, '物品类别: 命运卡\n稀 有 度: 命运卡\n恶魔\n--------\n堆叠数量: 1/10', { allowUnresolvedModifiers: true }), 'The Demon')
})

test('真歧义、降低属性需求、忆境物品及未签名条目严格保留 LOCALIZATION_AMBIGUOUS 安全护栏', () => {
  const dict = createLocalizationDictionary(entries)

  // 1. 无任何可区分特征的召集法杖
  assert.throws(() => dict.resolve([
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '物品等级: 85'
  ].join('\n'), { catalog: intlCatalog }), error => error.code === 'LOCALIZATION_AMBIGUOUS')

  // 2. 带有降低属性需求词缀时，不得仅靠属性需求把高阶底材误淘汰
  assert.throws(() => dict.resolve([
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '需求:',
    '等级: 72',
    '智慧: 183',
    '--------',
    '插槽: B-B-B',
    '--------',
    '物品等级: 85',
    '--------',
    '属性需求降低 25%'
  ].join('\n'), { catalog: intlCatalog, allowUnresolvedModifiers: true }), error => error.code === 'LOCALIZATION_AMBIGUOUS')

  // 3. 忆境物品的基底替换了原生基底，不得仅靠基底词缀淘汰候选
  assert.throws(() => dict.resolve([
    '物品类别: 手套',
    '稀 有 度: 稀有',
    '风暴之握',
    '丝绸手套',
    '--------',
    '物品等级: 80',
    '--------',
    '法术伤害提高 24% (implicit)',
    '--------',
    '忆境物品'
  ].join('\n'), { catalog: intlCatalog, allowUnresolvedModifiers: true }), error => error.code === 'LOCALIZATION_AMBIGUOUS')

  // 4. 三者完全同名的灵柩「扎洛卡」无区分特征时必须拒绝
  assert.throws(() => dict.resolve([
    '物品类别: 灵柩',
    '稀 有 度: 普通',
    '扎洛卡',
    '--------',
    '物品等级: 83'
  ].join('\n'), { catalog: intlCatalog }), error => error.code === 'LOCALIZATION_AMBIGUOUS')

  // 5. 缺失 sourceHash 的未签名底材条目不得通过消歧绕过签名保护
  const unsignedEntries = entries.map(entry => entry.en === 'Convening Wand' ? { ...entry, sourceHash: undefined } : entry)
  const unsignedDict = createLocalizationDictionary(unsignedEntries)
  assert.throws(() => unsignedDict.resolve(ticketConvokingWandText, {
    catalog: intlCatalog,
    allowUnresolvedModifiers: true
  }), error => error.code === 'LOCALIZATION_AMBIGUOUS')
})

test('云端 analysisRules 规则包打包后在 vm 沙箱内与内置引擎一致完成召集法杖消歧（可热更直修 2.7.0）', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })
  const sandboxDict = sandboxed.createLocalizationDictionary(entries)
  const builtinDict = createLocalizationDictionary(entries)

  const sandboxResolved = sandboxDict.resolve(ticketConvokingWandText, { catalog: intlCatalog, allowUnresolvedModifiers: true })
  const builtinResolved = builtinDict.resolve(ticketConvokingWandText, { catalog: intlCatalog, allowUnresolvedModifiers: true })

  assert.equal(sandboxResolved.text, builtinResolved.text)
  assert.ok(sandboxResolved.text.includes('\nConvoking Wand\n'))
})

test('盲审 P0/P1/P2 全部攻击向量回归：禁止增幅黑名单误判、全面守卫简繁英升降属性需求、纯净白装与状态行防护', () => {
  const dict = createLocalizationDictionary(entries)
  const assertAmbiguous = (text, label, options = { catalog: intlCatalog, allowUnresolvedModifiers: true }) => {
    assert.throws(
      () => dict.resolve(text, options),
      error => error.code === 'LOCALIZATION_AMBIGUOUS',
      label
    )
  }

  // [P0-1] 简/繁局部物伤 + 20% 品质低阶法杖与细剑，以及稀有/附魔武器带 augmented 面板绝不得反推误判
  assertAmbiguous([
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 33-62 (augmented)',
    '--------',
    '物品等级: 85',
    '--------',
    '物理伤害提高 10%'
  ].join('\n'), 'P0-1: 简中 Convening Wand + 20%品质 + 物理伤害提高 10% 不得误判为 Convoking Wand')

  assertAmbiguous([
    '物品类别: 细剑',
    '稀 有 度: 稀有',
    '赤红 之锋',
    '龙骨细剑',
    '--------',
    '细剑',
    '品质: +20% (augmented)',
    '物理伤害: 23-89 (augmented)',
    '--------',
    '物品等级: 80',
    '--------',
    '物理伤害提高 46%'
  ].join('\n'), 'P0-1: 简中 Wyrmbone Rapier + 20%品质 + 物理伤害提高 46% 不得误判为 Dragonbone Rapier')

  assertAmbiguous([
    '物品種類: 法杖',
    '稀有度: 稀有',
    '海怪 織術者',
    '召集法杖',
    '--------',
    '法杖',
    '品質: +20% (augmented)',
    '物理傷害: 34-63 (augmented)',
    '--------',
    '物品等級: 85',
    '--------',
    '物理傷害增加 12%'
  ].join('\n'), 'P0-1: 繁中 Convening Wand + 20%品质 + 物理傷害增加 12% 不得误判为 Convoking Wand')

  assertAmbiguous([
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 34-62 (augmented)',
    '--------',
    '物品等级: 85'
  ].join('\n'), 'P0-1: 稀有武器不得依赖 augmented 物理面板反推纯品质')

  assertAmbiguous([
    '物品类别: 法杖',
    '稀 有 度: 普通',
    '召集法杖',
    '--------',
    '法杖',
    '品质: +20% (augmented)',
    '物理伤害: 34-62 (augmented)',
    '--------',
    '物品等级: 85',
    '--------',
    '每 4% 品质使效果区域扩大 1% (enchant)'
  ].join('\n'), 'P0-1: 带附魔的普通白装不得反推纯品质物理面板')

  // [P0-2] 简/繁/英属性需求变动守卫（降需求与升需求双方向）
  assertAmbiguous([
    '物品種類: 法杖',
    '稀有度: 稀有',
    '海怪 織術者',
    '召集法杖',
    '--------',
    '需求:',
    '等級: 72',
    '智慧: 198',
    '--------',
    '物品等級: 85',
    '--------',
    '減少 18% 能力值需求'
  ].join('\n'), 'P0-2: 繁中 Convoking Wand + 減少 18% 能力值需求 不得误判为 Convening Wand')

  assertAmbiguous([
    '物品種類: 細劍',
    '稀有度: 稀有',
    '赤紅 之鋒',
    '龍骨細劍',
    '--------',
    '需求:',
    '等級: 58',
    '敏捷: 151',
    '--------',
    '物品等級: 80',
    '--------',
    '減少 18% 能力值需求'
  ].join('\n'), 'P0-2: 繁中 Dragonbone Rapier + 減少 18% 能力值需求 不得误判为 Wyrmbone Rapier')

  assertAmbiguous([
    '物品種類: 鞋子',
    '稀有度: 稀有',
    '暗影 之步',
    '術士長靴',
    '--------',
    '需求:',
    '等級: 84',
    '智慧: 145',
    '--------',
    '物品等級: 86',
    '--------',
    '減少 18% 能力值需求'
  ].join('\n'), 'P0-2: 繁中 Warlock Boots + 減少 18% 能力值需求 不得误判为 Sorcerer Boots')

  assertAmbiguous([
    '物品種類: 手套',
    '稀有度: 稀有',
    '風暴之握',
    '丝绸手套',
    '--------',
    '需求:',
    '等級: 70',
    '智慧: 64',
    '--------',
    '物品等級: 80',
    '--------',
    '減少 32% 能力值需求',
    '--------',
    '灼烙總督物品'
  ].join('\n'), 'P0-2: 古灵替换基底 Fingerless Silk Gloves + 減少 32% 能力值需求 不得误判为 Silk Gloves')

  assertAmbiguous([
    '物品类别: 法杖',
    '稀 有 度: 稀有',
    '海怪 织术者',
    '召集法杖',
    '--------',
    '需求:',
    '等级: 72',
    '智慧: 183',
    '--------',
    '物品等级: 85',
    '--------',
    '智慧需求降低 25%'
  ].join('\n'), 'P0-2: 简中 Convoking Wand + 智慧需求降低 25% 不得误判为 Convening Wand')

  assertAmbiguous([
    '物品类别: 手套',
    '稀 有 度: 稀有',
    '风暴之握',
    '丝绸手套',
    '--------',
    '需求:',
    '等级: 70',
    '智慧: 50 (gem)',
    '--------',
    '插槽: B-B-B-B',
    '--------',
    '物品等级: 80',
    '--------',
    '穿戴对人物属性无需求'
  ].join('\n'), 'P0-2: 简中 Fingerless Silk Gloves + 穿戴对人物属性无需求 + 宝石智慧 不得误判为 Silk Gloves')

  assertAmbiguous([
    '物品種類: 法杖',
    '稀有度: 稀有',
    '海怪 織術者',
    '召集法杖',
    '--------',
    '需求:',
    '等級: 72',
    '智慧: 242',
    '--------',
    '物品等級: 85',
    '--------',
    '增加 32% 能力值需求 (enchant)'
  ].join('\n'), 'P0-2: 繁中 Convening Wand + Heist 增加 32% 能力值需求 不得误判为 Convoking Wand')

  assertAmbiguous([
    '物品类别: 鞋子',
    '稀 有 度: 稀有',
    '暗影 之步',
    '術士長靴',
    '--------',
    '需求:',
    '等级: 84',
    '智慧: 177',
    '--------',
    '物品等级: 86',
    '--------',
    '+54 智慧需求'
  ].join('\n'), 'P0-2: 简中 Sorcerer Boots +54 智慧需求 不得误判为 Warlock Boots')

  assertAmbiguous([
    '物品種類: 手套',
    '稀有度: 稀有',
    '風暴之握',
    '丝绸手套',
    '--------',
    '需求:',
    '等級: 70',
    '智慧: 40',
    '--------',
    '物品等級: 80',
    '--------',
    '無能力限制'
  ].join('\n'), 'P0-2: 繁中無能力限制不得误判')

  // [P0-3] 腐化/忆境/附魔无槽普通白装不得触发 5c 精确等级归属
  assertAmbiguous([
    '物品类别: 箭袋',
    '稀 有 度: 普通',
    '重矢箭袋',
    '--------',
    '需求:',
    '等级: 61',
    '--------',
    '物品等级: 85',
    '--------',
    '已腐化'
  ].join('\n'), 'P0-3: 腐化无槽白装 Heavy Quiver（等级抬到 61）不得误判为 Heavy Arrow Quiver')

  assertAmbiguous([
    '物品类别: 箭袋',
    '稀 有 度: 普通',
    '重矢箭袋',
    '--------',
    '需求:',
    '等级: 61',
    '--------',
    '物品等级: 85',
    '--------',
    '某附魔 (enchant)'
  ].join('\n'), 'P0-3: 带附魔无槽白装不得触发 5c 精确等级匹配')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 普通',
    '重矢箭袋',
    '--------',
    '需求:',
    '等级: 61',
    '--------',
    '物品等级: 85'
  ].join('\n')), 'Heavy Arrow Quiver')

  // [P0-4] 繁中官方「灼烙總督物品」及半汉化英文原文状态行必须阻断非原生基底误判
  for (const stateLine of ['灼烙總督物品', '卓烙總督物品', 'Synthesised Item', 'Corrupted', 'Twice Corrupted', 'Searing Exarch Item', 'Eater of Worlds Item', 'Scourged']) {
    assertAmbiguous([
      '物品类别: 手套',
      '稀 有 度: 稀有',
      '风暴之握',
      '丝绸手套',
      '--------',
      '物品等级: 80',
      '--------',
      '法术伤害提高 24% (implicit)',
      '--------',
      stateLine
    ].join('\n'), `P0-4: 状态行 ${stateLine} 下的基底不得误判为 Fingerless Silk Gloves`)
  }

  // [P1-1] 传奇物品排除 5a/5b 属性需求（如 Doryani's Delusion 双底材同名传奇）
  assertAmbiguous([
    '物品種類: 鞋子',
    '稀有度: 傳奇',
    "Doryani's Delusion",
    '術士長靴',
    '--------',
    '需求:',
    '等級: 84',
    '智慧: 145',
    '--------',
    '物品等級: 86'
  ].join('\n'), "P1-1: 同名双底材传奇 Doryani's Delusion 不得经属性需求误判为 Sorcerer Boots")

  assertAmbiguous([
    '物品类别: 手套',
    '稀 有 度: 传奇',
    'Black Zenith',
    '丝绸手套',
    '--------',
    '需求:',
    '等级: 70',
    '智慧: 50 (gem)',
    '--------',
    '物品等级: 80'
  ].join('\n'), 'P1-1: 无 catalog 缩窄时的传奇物品不得经属性需求误判', { allowUnresolvedModifiers: true })

  // [P1-2] Heist 词缀增幅附魔（Modifier magnitudes / 外延词缀增幅 / 變動詞綴的大小）跳过基底数值范围淘汰
  for (const boostEnchant of [
    'Explicit Caster Modifiers have 8% increased Effect (enchant)',
    '外延法术词缀增幅 8% (enchant)',
    '變動法術詞綴的大小增加 8% (enchant)',
    'Modifier magnitudes are increased by 8% (enchant)'
  ]) {
    assertAmbiguous([
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '海怪 织术者',
      '召集法杖',
      '--------',
      '物品等级: 85',
      '--------',
      boostEnchant,
      '--------',
      '{ 基底属性 — 傷害, 召喚物 }',
      '召唤生物的伤害提高 26%'
    ].join('\n'), `P1-2: 附魔 ${boostEnchant} 触发 hasModEffectBoost 不得误用基底范围淘汰`)
  }

  // [P1-3] 基底末尾附带 — 数值不可调整 / — 無法使用的值 / — Unscalable Value 时仍可准确解析并消歧
  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 1 - 4 基础物理伤害 (implicit) — 数值不可调整'
  ].join('\n')), 'Heavy Quiver')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 14 - 26 基础物理伤害 (implicit) — 無法使用的值'
  ].join('\n')), 'Heavy Arrow Quiver')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 14 - 26 基础物理伤害 (implicit) — Unscalable Value'
  ].join('\n')), 'Heavy Arrow Quiver')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 1 - 4 基础物理伤害 (implicit) — 数值不可估量'
  ].join('\n')), 'Heavy Quiver')

  assert.equal(resolveBaseName(dict, [
    '物品类别: 箭袋',
    '稀 有 度: 稀有',
    '猎鹰 之矢',
    '重矢箭袋',
    '--------',
    '物品等级: 85',
    '--------',
    '攻击附加 14 - 26 基础物理伤害 (implicit) — 无法使用的值'
  ].join('\n')), 'Heavy Arrow Quiver')

  // [P2-1] Stackable Currency / Corpses 与 monstervarieties 撞名时淘汰怪物候选
  const currencyMonsterDict = createLocalizationDictionary([
    ...entries,
    {
      table: 'monstervarieties',
      id: 'Metadata/Monsters/Test/TestCurrencyMonster',
      field: 'Name',
      en: 'Mock Currency Monster',
      kind: 'dat',
      sourceHash: createHash('sha256').update('Mock Currency Monster').digest('hex'),
      cn: '裂界之玉',
      tw: '裂界之玉'
    }
  ])
  assert.equal(resolveBaseName(currencyMonsterDict, '物品类别: 通货\n稀 有 度: 通货\n裂界之玉\n--------\n堆叠数量: 1/20', { allowUnresolvedModifiers: true }), 'Unshaping Orb')

  // [P2-2] 同一 catalog 多次 resolve 走 WeakMap 缓存且不同 catalog 互不串缓存
  const customCatalogA = { items: [{ name: 'Convoking Wand', baseType: 'Convoking Wand' }] }
  const customCatalogB = { items: [{ name: 'Convening Wand', baseType: 'Convening Wand' }] }
  const minimalWand = '物品类别: 法杖\n稀 有 度: 稀有\n海怪 织术者\n召集法杖\n--------\n物品等级: 85'
  assert.equal(resolveBaseName(dict, minimalWand, { catalog: customCatalogA, allowUnresolvedModifiers: true }), 'Convoking Wand')
  assert.equal(resolveBaseName(dict, minimalWand, { catalog: customCatalogA, allowUnresolvedModifiers: true }), 'Convoking Wand')
  assert.equal(resolveBaseName(dict, minimalWand, { catalog: customCatalogB, allowUnresolvedModifiers: true }), 'Convening Wand')
})
