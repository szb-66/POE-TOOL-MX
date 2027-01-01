import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const hash = (text) => createHash('sha256').update(String(text)).digest('hex')
const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))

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

const stat = (id, en, cn, tw, variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: { ids: [id], variants }
})

const REPLICA_FARRUL_ENTRIES = [
  dat('words', 'UniqueNameReplicaFarrulsFur', 'Text', "Replica Farrul's Fur", '法瑞尔的追猎【仿品】', '贗品．費爾之毛'),
  dat('baseitemtypes', 'Metadata/Items/Armours/BodyArmours/BodyStrDex15', 'Name', 'Triumphant Lamellar', '胜利盔甲', '勝利鎧甲'),
  dat(
    'flavourtext',
    'UniqueBodyStrDex8x',
    'Text',
    '"Attempt #120: the prototype has finally achieved power similar to the original\r\nwithout breaking all the bones of the test subject. A rousing success."',
    '“第一百二十次实验：该实验底子终于表现出了原版的能力。\r\n它没有把实验对象的骨头全打断。很成功。”',
    '測試 #120：原型終於獲得了與原始版本相似的功能\r\n而不會破壞測試對象的所有骨骼。 令人振奮的成功。'
  ),
  dat(
    'flavourtext',
    'UniqueJewel24x',
    'Text',
    '"Distribute Prototype #723 to the guards. Perhaps their survival rate will increase."',
    '“把七二三号实验底子分发给守卫。他们的生还率应该能提高了。”',
    '"向警衛發送原型 #723。也許他們的生存率將會提高。"'
  ),
  dat(
    'flavourtext',
    'UniqueSceptre14x',
    'Text',
    '"Attempt #2520: Been slaving away at this one for longer than I can remember.\r\nConvinced this assignment is retribution from my superior..."',
    '“#第二千五百二十次实验：我在这东西上倾注的时间已经数不清了。这一定是上级给我的惩罚……”',
    '"測試 #2520：在這個地方被奴役的時間比我記得的要長。\r\n深信這項工作是來自我上級的報應…"'
  ),
  dat(
    'flavourtext',
    'UniqueRing25x',
    'Text',
    '"As much as Prototype #20 hints at some deep alternate physics, we cannot afford\r\nto expend any more test subjects. Experiments halted."\r\n- Administrator Qotra',
    '“虽然二十号实验底子蕴含了深刻的物理原理，但我们没法给它更多实验对象了。实验中止。”——总管科塔拉',
    '"原型 #20 暗示些深奧的替代物理學，我們負擔不起\r\n花費更多的測試科目。 實驗暫停。" \r\n- 主管卡特拉'
  ),
  dat(
    'clientstrings',
    'StatDescripotionTreeExpansionJewelGrantedSmallStat',
    'Text',
    'Added Small Passive Skills grant: {0}',
    '附加的小型天赋给予：{0}',
    '附加的小型天賦給予：{0}'
  ),
  stat(
    'local_armour_and_evasion_+%',
    '{0}% increased Armour and Evasion',
    '该装备的护甲与闪避提高 {0}%',
    '增加 {0}% 護甲與閃避',
    [{ condition: '1|#', handlers: '', placeholders: ['%', '{0}'] }]
  ),
  stat(
    'base_maximum_life',
    '{0:+d} to maximum Life',
    '{0:+d} 最大生命',
    '{0:+d} 最大生命',
    [{ condition: '#', handlers: '', placeholders: ['{0:+d}'] }]
  ),
  {
    kind: 'stat',
    table: 'metadata/statdescriptions/stat_descriptions.csd',
    id: 'synthetic_hash_mana',
    field: 'variant:0',
    en: '+# to maximum Mana',
    cn: '+# 最大魔力',
    tw: '+# 最大魔力',
    sourceHash: hash('+# to maximum Mana'),
    stats: { ids: ['synthetic_hash_mana'], variants: [{ condition: '#', handlers: '', placeholders: ['#'] }] }
  }
]

function createIntlFixture(entries) {
  const requests = []
  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    auth: { getStatus: () => ({ authenticated: true }) },
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        requests.push({ league, query })
        return { id: 'replica-test', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, requests, unmatchedReports }
}

test('线上回归 unmatched_cn_line (UniqueBodyStrDex8x)：含 # 编号的仿品传奇胸甲风味文本（繁/简/英）正确还原且零误报', async () => {
  const twItem = [
    '物品種類: 胸甲',
    '稀有度: 傳奇',
    '贗品．費爾之毛',
    '勝利鎧甲',
    '--------',
    '護甲: 1000',
    '閃避值: 1000',
    '--------',
    '需求:',
    '等級: 69',
    '--------',
    '插槽: R-G-B-R-G-B',
    '--------',
    '物品等級: 83',
    '--------',
    '{ 傳奇詞綴 — 防禦, 護甲, 閃避 }',
    '增加 120(100-150)% 護甲與閃避',
    '{ 傳奇詞綴 — 生命 }',
    '+90(80-100) 最大生命',
    '--------',
    '測試 #120：原型終於獲得了與原始版本相似的功能',
    '而不會破壞測試對象的所有骨骼。 令人振奮的成功。'
  ].join('\n')

  const cnItem = [
    '物品类别: 胸甲',
    '稀 有 度: 传奇',
    '法瑞尔的追猎【仿品】',
    '胜利盔甲',
    '--------',
    '护甲: 1000',
    '闪避值: 1000',
    '--------',
    '需求:',
    '等级: 69',
    '--------',
    '插槽: R-G-B-R-G-B',
    '--------',
    '物品等级: 83',
    '--------',
    '{ 传奇属性 — 防御, 护甲, 闪避 }',
    '该装备的护甲与闪避提高 120(100-150)%',
    '{ 传奇属性 — 生命 }',
    '+90(80-100) 最大生命',
    '--------',
    '“第一百二十次实验：该实验底子终于表现出了原版的能力。',
    '它没有把实验对象的骨头全打断。很成功。”'
  ].join('\n')

  const enItem = [
    'Item Class: Body Armours',
    'Rarity: Unique',
    "Replica Farrul's Fur",
    'Triumphant Lamellar',
    '--------',
    'Armour: 1000',
    'Evasion Rating: 1000',
    '--------',
    'Requirements:',
    'Level: 69',
    '--------',
    'Sockets: R-G-B-R-G-B',
    '--------',
    'Item Level: 83',
    '--------',
    '{ Unique Modifier — Defences, Armour, Evasion }',
    '120(100-150)% increased Armour and Evasion',
    '{ Unique Modifier — Life }',
    '+90(80-100) to maximum Life',
    '--------',
    '"Attempt #120: the prototype has finally achieved power similar to the original',
    'without breaking all the bones of the test subject. A rousing success."'
  ].join('\n')

  const twFixture = createIntlFixture(REPLICA_FARRUL_ENTRIES)
  const twResult = await twFixture.service.check({ text: twItem, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(twResult.model.identity.name, "Replica Farrul's Fur")
  assert.equal(twResult.model.identity.type, 'Triumphant Lamellar')
  assert.deepEqual(twResult.model.unknownStats, [])
  assert.deepEqual(twFixture.unmatchedReports, [], '繁中仿品风味文本不得触发 unmatched_cn_line')

  const cnFixture = createIntlFixture(REPLICA_FARRUL_ENTRIES)
  const cnResult = await cnFixture.service.check({ text: cnItem, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(cnResult.model.identity.name, "Replica Farrul's Fur")
  assert.equal(cnResult.model.identity.type, 'Triumphant Lamellar')
  assert.deepEqual(cnResult.model.unknownStats, [])
  assert.deepEqual(cnFixture.unmatchedReports, [], '简中仿品风味文本不得触发 unmatched_cn_line')

  const enFixture = createIntlFixture(REPLICA_FARRUL_ENTRIES)
  const enResult = await enFixture.service.check({ text: enItem, league: 'Covens', options: { initialSelection: 'all' } })
  assert.deepEqual(enResult.model.unknownStats, [])
  assert.deepEqual(enFixture.unmatchedReports, [])
  assert.deepEqual(twFixture.requests[0].query, enFixture.requests[0].query)
  assert.deepEqual(cnFixture.requests[0].query, enFixture.requests[0].query)

  // 半角冒号标点变体同样走 punctuationAliases 精确命中
  const halfwidthColonFixture = createIntlFixture(REPLICA_FARRUL_ENTRIES)
  await halfwidthColonFixture.service.check({
    text: twItem.replace('測試 #120：', '測試 #120: '),
    league: 'Covens',
    options: { initialSelection: 'all' }
  })
  assert.deepEqual(halfwidthColonFixture.unmatchedReports, [])
})

test('含 # 编号的单行/跨行数/非数字 # 仿品风味文本、localize 与 aliasesFor 全部正常解析', () => {
  const dict = createLocalizationDictionary(REPLICA_FARRUL_ENTRIES)
  const wrap = (body) => `Item Class: Body Armours\nRarity: Unique\nReplica Farrul's Fur\nTriumphant Lamellar\n--------\n${body}`

  // 单行仿品风味文本（繁/简）
  assert.equal(dict.resolve(wrap('"向警衛發送原型 #723。也許他們的生存率將會提高。"'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)
  assert.equal(dict.resolve(wrap('“把七二三号实验底子分发给守卫。他们的生还率应该能提高了。”'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)

  // 简中带非数字字面 `#`（UniqueSceptre14x）且与英文行数不同（1 行 vs 2 行）
  assert.equal(dict.resolve(wrap('“#第二千五百二十次实验：我在这东西上倾注的时间已经数不清了。这一定是上级给我的惩罚……”'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)
  assert.equal(dict.resolve(wrap('"測試 #2520：在這個地方被奴役的時間比我記得的要長。\n深信這項工作是來自我上級的報應…"'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)

  // 英文 3 行 vs 简中 1 行（UniqueRing25x）
  assert.equal(dict.resolve(wrap('“虽然二十号实验底子蕴含了深刻的物理原理，但我们没法给它更多实验对象了。实验中止。”——总管科塔拉'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)
  assert.equal(dict.resolve(wrap('"原型 #20 暗示些深奧的替代物理學，我們負擔不起\n花費更多的測試科目。 實驗暫停。"\n- 主管卡特拉'), { allowUnresolvedModifiers: true }).unresolvedModifierLines, undefined)

  // localize 与 aliasesFor 反向查询同样保留完整风味文本
  const enFlavour = '"Attempt #120: the prototype has finally achieved power similar to the original\nwithout breaking all the bones of the test subject. A rousing success."'
  assert.equal(
    dict.localize(enFlavour, { locale: 'tw', tables: ['flavourtext'] }),
    '測試 #120：原型終於獲得了與原始版本相似的功能\n而不會破壞測試對象的所有骨骼。 令人振奮的成功。'
  )
  assert.equal(
    dict.localize(enFlavour, { locale: 'cn', tables: ['flavourtext'] }),
    '“第一百二十次实验：该实验底子终于表现出了原版的能力。\n它没有把实验对象的骨头全打断。很成功。”'
  )
  const aliases = dict.aliasesFor(enFlavour)
  assert.ok(aliases.some((alias) => alias.includes('測試 #120：原型終於獲得了與原始版本相似的功能')))
  assert.ok(aliases.some((alias) => alias.includes('第一百二十次实验')))
})

test('反向安全护栏：带数字/冒号/# 的真实词缀与未收录未知行绝不被误过滤', async () => {
  const dict = createLocalizationDictionary(REPLICA_FARRUL_ENTRIES)

  // 1) kind=stat 含 `#` 占位符模板保持原样工作
  assert.equal(dict.toEnglish('+45 最大魔力'), '+45 to maximum Mana')

  // 2) 带冒号与数字的真实词缀（星团小天赋前缀）正常还原
  const clusterMod = [
    'Item Class: Jewels',
    'Rarity: Rare',
    'Test Jewel',
    'Large Cluster Jewel',
    '--------',
    '附加的小型天賦給予：+12 最大生命 (enchant)'
  ].join('\n')
  const clusterRes = dict.resolve(clusterMod, { allowUnresolvedModifiers: true })
  assert.equal(clusterRes.unresolvedModifierLines, undefined)
  assert.ok(clusterRes.text.includes('Added Small Passive Skills grant: +12 to maximum Life (enchant)'))

  // 3) 伪造/未收录的带 `#` 与冒号行以及未收录的真实词缀必须继续暴露并上报 unmatched_cn_line
  const itemWithRealUnknowns = [
    '物品種類: 胸甲',
    '稀有度: 傳奇',
    '贗品．費爾之毛',
    '勝利鎧甲',
    '--------',
    '物品等級: 83',
    '--------',
    '{ 傳奇詞綴 — 生命 }',
    '+90(80-100) 最大生命',
    '{ 傳奇詞綴 }',
    '測試 #999：未收錄的詞綴或冒號數值行 +15%',
    '{ 傳奇詞綴 }',
    '附加的小型天賦給予：未知新詞綴 +20%',
    '--------',
    '測試 #120：原型終於獲得了與原始版本相似的功能',
    '而不會破壞測試對象的所有骨骼。 令人振奮的成功。'
  ].join('\n')
  const fixture = createIntlFixture(REPLICA_FARRUL_ENTRIES)
  const result = await fixture.service.check({ text: itemWithRealUnknowns, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(result.model.unknownStats.length, 2)
  assert.equal(fixture.unmatchedReports.length, 1)
  assert.deepEqual(fixture.unmatchedReports[0].lines, [
    '測試 #999：未收錄的詞綴或冒號數值行 +15%',
    '附加的小型天賦給予：未知新詞綴 +20%'
  ])
})

test('analysisRules 云端规则沙箱同步生效：打包后的引擎同样零误报还原繁/简仿品风味文本', async () => {
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const dict = vmEngine.createLocalizationDictionary(REPLICA_FARRUL_ENTRIES)
  const twBlock = [
    'Item Class: Body Armours',
    'Rarity: Unique',
    "Replica Farrul's Fur",
    'Triumphant Lamellar',
    '--------',
    '測試 #120：原型終於獲得了與原始版本相似的功能',
    '而不會破壞測試對象的所有骨骼。 令人振奮的成功。'
  ].join('\n')
  const cnBlock = [
    'Item Class: Body Armours',
    'Rarity: Unique',
    "Replica Farrul's Fur",
    'Triumphant Lamellar',
    '--------',
    '“第一百二十次实验：该实验底子终于表现出了原版的能力。',
    '它没有把实验对象的骨头全打断。很成功。”'
  ].join('\n')
  for (const block of [twBlock, cnBlock]) {
    const resolved = dict.resolve(block, { allowUnresolvedModifiers: true })
    assert.equal(resolved.unresolvedModifierLines, undefined)
    assert.ok(resolved.text.includes('Attempt #120: the prototype has finally achieved power similar to the original'))
    assert.ok(resolved.text.includes('without breaking all the bones of the test subject. A rousing success.'))
  }
})
