import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

function createIntlPriceCheckService(customEntries = entries) {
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
  assert.equal(model.identity.category, 'weapon.wand')
  assert.equal(searches.length, 1)
  assert.equal(searches[0].query.query.filters.type_filters.filters.category.option, 'weapon.wand')
  assert.ok(model.stats.some(stat => stat.id === 'implicit.stat_1589917703' && stat.values[0] === 29))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_1589917703' && stat.values[0] === 81))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_2162097452' && stat.values[0] === 1))
  assert.ok(model.stats.some(stat => stat.id === 'explicit.stat_3091578504' && stat.values[0] === 23))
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

  // 4. 纯品质 +20% 增幅（无本地物理词缀）
  assert.equal(resolveBaseName(dict, [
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
