import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import { stripItemNameDecorations } from '../shared/itemNameDecoration.js'
import {
  evaluateCurrencyIdentity,
  evaluateEssenceIdentity,
  extractCopiedItemHeader,
  extractDetectedItemName
} from '../shared/currencyIdentityRules.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
const pythonExe = pythonPath
const commonPyPath = fileURLToPath(new URL('../src/assets/scripts/poe_runtime_common.py', import.meta.url))
const faustusPyPath = fileURLToPath(new URL('../src/assets/scripts/faustus_market_repricing.py', import.meta.url))
const bagPyPath = fileURLToPath(new URL('../src/assets/scripts/bag_auto_stash_template.py', import.meta.url))

function runPythonJson(code) {
  const out = execFileSync(pythonExe, ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  })
  return JSON.parse(out.trim())
}

function makeBaseEntry(en, cn, tw = cn) {
  return {
    kind: 'dat',
    table: 'baseitemtypes',
    id: `Metadata/Items/Currency/${en.replace(/\s+/g, '')}`,
    field: 'Name',
    en,
    cn,
    tw,
    sourceHash: createHash('sha256').update(en).digest('hex')
  }
}

const ALCHEMY_CLIPBOARD = `物品类别: 可堆叠通货
稀 有 度: 通货
✿点金石
--------
堆叠数量: 881 / 20
--------
将一件普通物品升级成稀有物品
【点金石配方】：金装或传奇鉴定出售攒20个点金石碎片。
--------
右键点击该物品，然后左键点击一件普通物品(包括地图和保险箱等)以使用。
按住 Shift 点击以分开堆叠`

const CHAOS_CLIPBOARD = `物品类别: 可堆叠通货
稀 有 度: 通货
◆混沌石
--------
堆叠数量: 112 / 20
--------
重置一件稀有物品上的所有属性
【混沌石配方】：物品等级60-74的一整套未鉴定金装。
--------
右键点击该物品，然后左键点击一件稀有物品(包括地图和保险箱等)以使用。
按住 Shift 点击以分开堆叠`

const DIVINE_CLIPBOARD = `物品类别: 可堆叠通货
稀 有 度: 通货
★★神圣石
--------
堆叠数量: 5 / 20
--------
随机重置一件物品上随机词缀的数值
--------
右键点击该物品，然后左键点击一件魔法、稀有或传奇物品以使用。`

test('stripItemNameDecorations 清洗补丁首尾装饰符号与标签，同时保留官方合法括号与传奇仿品标记', () => {
  assert.equal(stripItemNameDecorations('✿点金石', { stripFullwidthBrackets: true }), '点金石')
  assert.equal(stripItemNameDecorations('◆混沌石', { stripFullwidthBrackets: true }), '混沌石')
  assert.equal(stripItemNameDecorations('★★神圣石', { stripFullwidthBrackets: true }), '神圣石')
  assert.equal(stripItemNameDecorations('★ [T0] ✿神圣石★★ (★)', { stripFullwidthBrackets: true }), '神圣石')
  assert.equal(stripItemNameDecorations('【T0】★★神圣石【180c】', { stripFullwidthBrackets: true }), '神圣石')
  assert.equal(stripItemNameDecorations('混沌石[0.4c]', { stripFullwidthBrackets: true }), '混沌石')
  assert.equal(stripItemNameDecorations('✨Divine Orb✨', { stripFullwidthBrackets: true }), 'Divine Orb')
  // 官方合法名称不受影响
  assert.equal(stripItemNameDecorations('裂隙碎片(夏乌拉)', { stripFullwidthBrackets: true }), '裂隙碎片(夏乌拉)')
  assert.equal(stripItemNameDecorations('军团长剑(碎片)', { stripFullwidthBrackets: true }), '军团长剑(碎片)')
  assert.equal(stripItemNameDecorations('✿点金石碎片', { stripFullwidthBrackets: true }), '点金石碎片')
  assert.equal(stripItemNameDecorations('◆加密混沌石', { stripFullwidthBrackets: true }), '加密混沌石')
  // 非通货必须保留官方【仿品】与【双眼】等全角方括号名称
  assert.equal(stripItemNameDecorations('猎首【仿品】'), '猎首【仿品】')
  assert.equal(stripItemNameDecorations('【双眼】异味格林'), '【双眼】异味格林')
  assert.equal(stripItemNameDecorations('★★'), '★★')
})

test('parseItemInfo 与国服查价模型正确解析带词缀补丁装饰符号的通货，且保留传奇【仿品】名', () => {
  for (const [text, expectedName] of [
    [ALCHEMY_CLIPBOARD, '点金石'],
    [CHAOS_CLIPBOARD, '混沌石'],
    [DIVINE_CLIPBOARD, '神圣石']
  ]) {
    const parsed = parseItemInfo(text)
    assert.equal(parsed.name, expectedName)
    assert.deepEqual(parsed.explicitMods, [])
    const model = createPriceCheckModel(parsed, cnCatalog)
    assert.equal(model.identity.type, expectedName)
  }

  // 防误匹配：点金石碎片与加密混沌石不会被清洗或匹配成点金石/混沌石
  const alchShard = parseItemInfo(ALCHEMY_CLIPBOARD.replace('✿点金石', '✿点金石碎片'))
  assert.equal(alchShard.name, '点金石碎片')
  assert.equal(createPriceCheckModel(alchShard, cnCatalog).identity.type, '点金石碎片')

  const veiledChaos = parseItemInfo(CHAOS_CLIPBOARD.replace('◆混沌石', '◆加密混沌石'))
  assert.equal(veiledChaos.name, '加密混沌石')
  assert.equal(createPriceCheckModel(veiledChaos, cnCatalog).identity.type, '加密混沌石')

  // 非通货传奇保留【仿品】
  const replica = parseItemInfo(`物品类别: 腰带
稀 有 度: 传奇
猎首【仿品】
皮革腰带
--------
物品等级: 84
--------
+40 最大生命 (implicit)`)
  assert.equal(replica.name, '猎首【仿品】')
  assert.equal(replica.baseName, '皮革腰带')
})

test('国际服汉化还原正确清洗通货补丁装饰符号并还原为官方英文名，同时拦截未知通货', () => {
  const dictionary = createLocalizationDictionary([
    makeBaseEntry('Orb of Alchemy', '点金石'),
    makeBaseEntry('Alchemy Shard', '点金石碎片'),
    makeBaseEntry('Chaos Orb', '混沌石'),
    makeBaseEntry('Divine Orb', '神圣石')
  ])

  for (const [clipboard, expectedEn] of [
    [ALCHEMY_CLIPBOARD, 'Orb of Alchemy'],
    [CHAOS_CLIPBOARD, 'Chaos Orb'],
    [DIVINE_CLIPBOARD, 'Divine Orb'],
    [ALCHEMY_CLIPBOARD.replace('✿点金石', '【T1】✿点金石碎片★★'), 'Alchemy Shard']
  ]) {
    const restored = dictionary.resolve(clipboard, { catalog: intlCatalog })
    const parsed = parseItemInfo(restored.text)
    assert.equal(parsed.name, expectedEn)
    const model = createPriceCheckModel(parsed, intlCatalog)
    assert.equal(model.identity.type, expectedEn)
  }

  assert.throws(
    () => dictionary.resolve(ALCHEMY_CLIPBOARD.replace('✿点金石', '✿未知新通货'), { catalog: intlCatalog }),
    (error) => error?.code === 'LOCALIZATION_UNRESOLVED'
  )
})

test('Python 做装/洗图通货预检与浮士德改价币种识别兼容补丁装饰符且杜绝子串误匹配', () => {
  const commonResult = runPythonJson(`import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('poe_runtime_common', ${JSON.stringify(commonPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
expected = {'alchemy': ['Orb of Alchemy', '点金石'], 'chaos': ['Chaos Orb', '混沌石']}
print(json.dumps({
  'alch_ok': [
    mod.currency_identity_matches('alchemy', '✿点金石', expected),
    mod.currency_identity_matches('alchemy', '【T2】✿点金石★★ [0.1c]', expected),
    mod.currency_identity_matches('alchemy', '★Orb of Alchemy★', expected),
  ],
  'alch_reject': [
    mod.currency_identity_matches('alchemy', '✿点金石碎片', expected),
    mod.currency_identity_matches('alchemy', '★Alchemy Shard★', expected),
  ],
  'chaos_ok': [
    mod.currency_identity_matches('chaos', '◆混沌石', expected),
    mod.currency_identity_matches('chaos', '混沌石[1c]', expected),
    mod.currency_identity_matches('chaos', '◆混沌石 (★)', expected),
  ],
  'chaos_reject': [
    mod.currency_identity_matches('chaos', '◆加密混沌石', expected),
    mod.currency_identity_matches('chaos', '◆混沌石碎片', expected),
    mod.currency_identity_matches('chaos', '污秽混沌石', expected),
  ],
  'preserve_non_currency': [
    mod.normalized_copied_item_name('猎首【仿品】'),
    mod.normalized_copied_item_name('裂隙碎片(夏乌拉)'),
  ],
}, ensure_ascii=False))`)

  assert.deepEqual(commonResult.alch_ok, [true, true, true])
  assert.deepEqual(commonResult.alch_reject, [false, false])
  assert.deepEqual(commonResult.chaos_ok, [true, true, true])
  assert.deepEqual(commonResult.chaos_reject, [false, false, false])
  assert.deepEqual(commonResult.preserve_non_currency, ['猎首【仿品】', '裂隙碎片(夏乌拉)'])

  const faustusResult = runPythonJson(`import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('faustus_market_repricing', ${JSON.stringify(faustusPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cands = [
  {'text': '◆混沌石', 'score': 0.99, 'box': [[0,0],[10,0],[10,10],[0,10]]},
  {'text': '★★神圣石', 'score': 0.99, 'box': [[0,20],[10,20],[10,30],[0,30]]},
  {'text': '◆加密混沌石', 'score': 0.99, 'box': [[0,40],[10,40],[10,50],[0,50]]},
  {'text': '◆混沌石碎片', 'score': 0.99, 'box': [[0,60],[10,60],[10,70],[0,70]]},
]
print(json.dumps({
  'dropdown': mod.find_dropdown_currencies(cands),
  'chaos_only': mod.select_unique_currency([cands[0], cands[2], cands[3]]),
  'divine_only': mod.select_unique_currency([cands[1], cands[2]]),
}, ensure_ascii=False))`)

  assert.deepEqual(faustusResult.dropdown, ['chaos', 'divine'])
  assert.equal(faustusResult.chaos_only, 'chaos')
  assert.equal(faustusResult.divine_only, 'divine')
})

test('价格补丁尾缀与价格括号在 JS 与 Python 双端清洗一致且不误伤官方物品与碎片/加密通货', () => {
  const positiveCases = [
    ['重铸石=0.06C', true, '重铸石'],
    ['点金石 = 0.08c', true, '点金石'],
    ['神圣石=1.5D', true, '神圣石'],
    ['神圣石=180c', true, '神圣石'],
    ['神圣石=1~2D', true, '神圣石'],
    ['神圣石=1.2D~1.5D', true, '神圣石'],
    ['神圣石=1.2-1.5D', true, '神圣石'],
    ['重铸石=0.06C/个', true, '重铸石'],
    ['重铸石=0.06C/ea', true, '重铸石'],
    ['猎首=2神圣', false, '猎首'],
    ['混沌石=10混沌', true, '混沌石'],
    ['卡兰德的魔镜=0.5镜', true, '卡兰德的魔镜'],
    ['重铸石＝0.06C', true, '重铸石'],
    ['混沌石≈1C', true, '混沌石'],
    ['神圣石=¥5.5', true, '神圣石'],
    ['神圣石=5.5元', true, '神圣石'],
    ['神圣石=1.5kC', true, '神圣石'],
    ['重铸石(0.06C)', true, '重铸石'],
    ['神圣石（180c）', true, '神圣石'],
    ['(0.06C)重铸石', true, '重铸石'],
    ['★重铸石=0.06C★', true, '重铸石'],
    ['【T3】重铸石=0.06C', true, '重铸石'],
    ['重铸石=0.06C[T3]', true, '重铸石'],
    ['Divine Orb=150c', true, 'Divine Orb'],
    ['Orb of Scouring (0.06C)', true, 'Orb of Scouring'],
    ['猎首【仿品】=20D', false, '猎首【仿品】'],
    // 价格比较符尾缀与括号变体（含工单 FB-20261222-84F7E96F 实测样本：知识卷轴=<1C）
    ['知识卷轴=<1C', true, '知识卷轴'],
    ['知识卷轴=<=1C', true, '知识卷轴'],
    ['知识卷轴=≤1C', true, '知识卷轴'],
    ['知识卷轴=＜1C', true, '知识卷轴'],
    ['知识卷轴<1C', true, '知识卷轴'],
    ['知识卷轴<=1C', true, '知识卷轴'],
    ['知识卷轴≤1C', true, '知识卷轴'],
    ['神圣石=>10D', true, '神圣石'],
    ['神圣石=>=10D', true, '神圣石'],
    ['神圣石=≥10D', true, '神圣石'],
    ['神圣石>10D', true, '神圣石'],
    ['神圣石>=10D', true, '神圣石'],
    ['知识卷轴(<1C)', true, '知识卷轴'],
    ['知识卷轴（≤1C）', true, '知识卷轴'],
    ['(<1C)知识卷轴', true, '知识卷轴'],
    ['知识卷轴(=<1C)', true, '知识卷轴'],
    ['知识卷轴(<=1C)', true, '知识卷轴'],
    ['知识卷轴=约<1C', true, '知识卷轴'],
    ['知识卷轴=<约1C', true, '知识卷轴'],
    ['知识卷轴≈<1C', true, '知识卷轴'],
    ['知识卷轴~<1C', true, '知识卷轴'],
    ['知识卷轴 = < 1C', true, '知识卷轴'],
    ['知识卷轴=<0.5C/个', true, '知识卷轴'],
    ['★知识卷轴=<1C★', true, '知识卷轴'],
    ['【T4】知识卷轴=<1C', true, '知识卷轴'],
    ['Scroll of Wisdom=<1c', true, 'Scroll of Wisdom'],
    ['猎首【仿品】=<20D', false, '猎首【仿品】'],
    ['<efarmLucky>{[♥]神圣石}', true, '神圣石'],
    ['<efarmVeryLucky>{[升]悲痛之尖啸精华}', true, '悲痛之尖啸精华'],
    ['<efarmDangerous>{[瓦]忌惮之破空精华}', true, '忌惮之破空精华'],
    ['卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}', true, '卡兰德的魔镜'],
    ['神恩之贤主钉<prophecy>{[112c]}', true, '神恩之贤主钉'],
    // 直角引号价格标注（含线上实测样本：★★神圣石「   380C    」、崇高石「   1.31C    」、改造石「   0.1111C    」）
    ['★★神圣石「   380C    」', true, '神圣石'],
    ['崇高石「   1.31C    」', true, '崇高石'],
    ['改造石「   0.1111C    」', true, '改造石'],
    ['★★神圣石『   380C    』', true, '神圣石'],
    ['「   380C    」★★神圣石', true, '神圣石'],
    ['『 1.5D 』神圣石', true, '神圣石'],
    ['知识卷轴「 <1C 」', true, '知识卷轴'],
    ['神圣石「1~2D」', true, '神圣石'],
    ['重铸石『0.06C/个』', true, '重铸石'],
    ['Divine Orb「 150c 」', true, 'Divine Orb'],
    ['猎首【仿品】「20D」', false, '猎首【仿品】']
  ]

  const preserveCases = [
    ['裂隙碎片(夏乌拉)', true, '裂隙碎片(夏乌拉)'],
    ['军团长剑(碎片)', true, '军团长剑(碎片)'],
    ['地图(16阶)', false, '地图(16阶)'],
    ['地图（16阶）', false, '地图（16阶）'],
    ['Map (Tier 16)', false, 'Map (Tier 16)'],
    ['地图<16阶', false, '地图<16阶'],
    ['地图=16阶', false, '地图=16阶'],
    ['猎首【仿品】', false, '猎首【仿品】'],
    ['【双眼】异味格林', false, '【双眼】异味格林'],
    ['点金石碎片=0.01C', true, '点金石碎片'],
    ['点金石碎片=<1C', true, '点金石碎片'],
    ['点金石碎片「0.01C」', true, '点金石碎片'],
    ['加密混沌石=5C', true, '加密混沌石'],
    ['加密混沌石=<5C', true, '加密混沌石'],
    ['加密混沌石「5C」', true, '加密混沌石'],
    ['混沌石碎片(0.05C)', true, '混沌石碎片'],
    ['混沌石碎片(<1C)', true, '混沌石碎片'],
    ['神圣石「收藏」', true, '神圣石「收藏」'],
    ['「异界」神圣石', true, '「异界」神圣石'],
    ['『深渊』珠宝', false, '『深渊』珠宝'],
    ['地图「16阶」', false, '地图「16阶」'],
    ['「神の祝福」', false, '「神の祝福」'],
    ['神圣石「   」', true, '神圣石「   」'],
    ['「   380C    」', true, '「   380C    」'],
    ['神圣石「380C』', true, '神圣石「380C』'],
    ['神圣石「380C)', true, '神圣石「380C)'],
    ['=0.06C', true, '=0.06C'],
    ['=<1C', true, '=<1C'],
    ['<1C', true, '<1C'],
    ['(<1C)', true, '(<1C)'],
    ['>10%', false, '>10%'],
    ['<5%', false, '<5%'],
    ['普通{文本}', false, '普通{文本}'],
    ['<efarmLucky>{}', true, '<efarmLucky>{}']
  ]

  const allCases = [...positiveCases, ...preserveCases]
  for (const [input, stripFw, expected] of allCases) {
    assert.equal(
      stripItemNameDecorations(input, { stripFullwidthBrackets: stripFw }),
      expected,
      `JS stripItemNameDecorations 失败: ${input}`
    )
  }

  // 可通过规则开关显式关闭价格尾缀与直角引号价格标注清洗
  assert.equal(
    stripItemNameDecorations('重铸石=0.06C', {
      stripFullwidthBrackets: true,
      rules: { stripPriceAnnotations: false }
    }),
    '重铸石=0.06C'
  )
  assert.equal(
    stripItemNameDecorations('崇高石「   1.31C    」', {
      stripFullwidthBrackets: true,
      rules: { stripPriceAnnotations: false }
    }),
    '崇高石「   1.31C    」'
  )
  assert.equal(
    stripItemNameDecorations('崇高石『   1.31C    』', {
      stripFullwidthBrackets: true,
      rules: { stripPriceAnnotations: false }
    }),
    '崇高石『   1.31C    』'
  )

  // JS 通货身份校验 + 物品解析 + 查价模型 + 国际服汉化还原
  const scouringClipboard = `物品类别: 可堆叠通货
稀 有 度: 通货
重铸石=0.06C
--------
堆叠数量: 120 / 30`
  const scouringIdentity = evaluateCurrencyIdentity(scouringClipboard, {
    currency: 'scouring',
    expectedNames: ['重铸石', 'Orb of Scouring']
  })
  assert.equal(scouringIdentity.matched, true)
  assert.equal(scouringIdentity.rawName, '重铸石=0.06C')
  assert.equal(scouringIdentity.normalizedName, '重铸石')
  assert.equal(scouringIdentity.stackSize, 120)

  const alchShardIdentity = evaluateCurrencyIdentity(
    scouringClipboard.replace('重铸石=0.06C', '点金石碎片=0.01C'),
    { currency: 'alchemy', expectedNames: ['点金石', 'Orb of Alchemy'] }
  )
  assert.equal(alchShardIdentity.matched, false)
  assert.equal(alchShardIdentity.normalizedName, '点金石碎片')

  const veiledChaosIdentity = evaluateCurrencyIdentity(
    scouringClipboard.replace('重铸石=0.06C', '加密混沌石=5C'),
    { currency: 'chaos', expectedNames: ['混沌石', 'Chaos Orb'] }
  )
  assert.equal(veiledChaosIdentity.matched, false)
  assert.equal(veiledChaosIdentity.normalizedName, '加密混沌石')

  const parsedScouring = parseItemInfo(scouringClipboard)
  assert.equal(parsedScouring.name, '重铸石')
  assert.equal(createPriceCheckModel(parsedScouring, cnCatalog).identity.type, '重铸石')

  const dictionary = createLocalizationDictionary([
    makeBaseEntry('Orb of Scouring', '重铸石'),
    makeBaseEntry('Alchemy Shard', '点金石碎片')
  ])
  const restoredScouring = dictionary.resolve(scouringClipboard, { catalog: intlCatalog })
  assert.equal(parseItemInfo(restoredScouring.text).name, 'Orb of Scouring')

  // Python 双端一致性：poe_runtime_common + faustus_market_repricing + bag_auto_stash_template
  const pyOut = execFileSync(pythonExe, ['-c', `import importlib.util, json, sys
sys.dont_write_bytecode = True
payload = json.load(sys.stdin)

def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

common = load_mod('poe_runtime_common', payload['commonPyPath'])
faustus = load_mod('faustus_market_repricing', payload['faustusPyPath'])
bag = load_mod('bag_auto_stash_template', payload['bagPyPath'])

cleaned = [common.normalized_copied_item_name(text, strip_fullwidth_brackets=fw) for text, fw in payload['cases']]
disabled = common.normalized_copied_item_name('重铸石=0.06C', strip_fullwidth_brackets=True, decoration_rules={'stripPriceAnnotations': False})
expected = {'scouring': ['Orb of Scouring', '重铸石'], 'alchemy': ['Orb of Alchemy', '点金石'], 'chaos': ['Chaos Orb', '混沌石']}
scour_local = common.evaluate_currency_identity_local(payload['scouringClipboard'], 'scouring', currency_expected_names=expected)
shard_reject = common.currency_identity_matches('alchemy', '点金石碎片=0.01C', expected)
veiled_reject = common.currency_identity_matches('chaos', '加密混沌石=5C', expected)

faustus_cands = [
    {'text': '混沌石=1C', 'score': 0.99, 'box': [[0,0],[10,0],[10,10],[0,10]]},
    {'text': '神圣石=180C', 'score': 0.99, 'box': [[0,20],[10,20],[10,30],[0,30]]},
    {'text': '加密混沌石=5C', 'score': 0.99, 'box': [[0,40],[10,40],[10,50],[0,50]]},
]
bag.apply_runtime_localization_snapshot({})
bag_scour = bag.parse_item_header(payload['scouringClipboard'])
bag_replica = bag.parse_item_header('物品类别: 腰带\\n稀 有 度: 传奇\\n猎首【仿品】=20D\\n皮革腰带\\n--------\\n物品等级: 85')

print(json.dumps({
    'cleaned': cleaned,
    'disabled': disabled,
    'scour_local': scour_local,
    'shard_reject': shard_reject,
    'veiled_reject': veiled_reject,
    'faustus_dropdown': faustus.find_dropdown_currencies(faustus_cands),
    'bag_scour_name': bag_scour.get('name') if isinstance(bag_scour, dict) else None,
    'bag_replica_name': bag_replica.get('name') if isinstance(bag_replica, dict) else None,
}, ensure_ascii=False))`], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    input: JSON.stringify({
      commonPyPath,
      faustusPyPath,
      bagPyPath,
      scouringClipboard,
      cases: allCases.map(([text, fw]) => [text, fw])
    })
  })
  const pyResult = JSON.parse(pyOut.trim())

  assert.deepEqual(pyResult.cleaned, allCases.map(([, , expected]) => expected))
  assert.equal(pyResult.disabled, '重铸石=0.06C')
  assert.equal(pyResult.scour_local.matched, true)
  assert.equal(pyResult.scour_local.normalizedName, '重铸石')
  assert.equal(pyResult.scour_local.stackSize, 120)
  assert.equal(pyResult.shard_reject, false)
  assert.equal(pyResult.veiled_reject, false)
  assert.deepEqual(pyResult.faustus_dropdown, ['chaos', 'divine'])
  assert.equal(pyResult.bag_scour_name, '重铸石')
  assert.equal(pyResult.bag_replica_name, '猎首【仿品】')
})

test('价格比较符尾缀（如知识卷轴=<1C）在通货校验、纯价格括号模式与防 ReDoS 边界上双端一致', () => {
  const wisdomClipboard = `物品类别: 可堆叠通货
稀 有 度: 通货
知识卷轴=<1C
--------
堆叠数量: 40 / 40`

  const wisdomIdentity = evaluateCurrencyIdentity(wisdomClipboard, {
    currency: 'wisdom',
    expectedNames: ['知识卷轴', 'Scroll of Wisdom']
  })
  assert.equal(wisdomIdentity.matched, true)
  assert.equal(wisdomIdentity.rawName, '知识卷轴=<1C')
  assert.equal(wisdomIdentity.normalizedName, '知识卷轴')
  assert.equal(wisdomIdentity.stackSize, 40)

  // 防误匹配红线：碎片与加密通货即便带 =< 价格后缀也绝不能误判为主通货
  assert.equal(
    evaluateCurrencyIdentity(wisdomClipboard.replace('知识卷轴=<1C', '点金石碎片=<1C'), {
      currency: 'alchemy',
      expectedNames: ['点金石', 'Orb of Alchemy']
    }).matched,
    false
  )
  assert.equal(
    evaluateCurrencyIdentity(wisdomClipboard.replace('知识卷轴=<1C', '加密混沌石=<5C'), {
      currency: 'chaos',
      expectedNames: ['混沌石', 'Chaos Orb']
    }).matched,
    false
  )

  const parsedWisdom = parseItemInfo(wisdomClipboard)
  assert.equal(parsedWisdom.name, '知识卷轴')
  assert.equal(createPriceCheckModel(parsedWisdom, cnCatalog).identity.type, '知识卷轴')

  const dictionary = createLocalizationDictionary([
    makeBaseEntry('Scroll of Wisdom', '知识卷轴')
  ])
  const restoredWisdom = dictionary.resolve(wisdomClipboard, { catalog: intlCatalog })
  assert.equal(parseItemInfo(restoredWisdom.text).name, 'Scroll of Wisdom')

  // 关闭 stripDecoratedParens，独立验证价格括号正则对比较符前缀的清洗能力
  const parenOnlyCases = [
    ['知识卷轴(<1C)', '知识卷轴'],
    ['知识卷轴（≤1C）', '知识卷轴'],
    ['(<1C)知识卷轴', '知识卷轴'],
    ['知识卷轴(=<1C)', '知识卷轴'],
    ['知识卷轴(<=1C)', '知识卷轴'],
    ['知识卷轴(约<1C)', '知识卷轴'],
    ['知识卷轴(≈<1C)', '知识卷轴']
  ]
  const parenOnlyRules = { stripDecoratedParens: false, stripPriceAnnotations: true }
  for (const [input, expected] of parenOnlyCases) {
    assert.equal(
      stripItemNameDecorations(input, { stripFullwidthBrackets: true, rules: parenOnlyRules }),
      expected,
      `JS 纯价格括号正则清洗失败: ${input}`
    )
  }

  // ReDoS 病态长空格输入防护（单条 < 200ms）：
  // 50,000 空格的 O(N) 线性扫描在共享 CI Runner 上可能达 20-50ms，而真实 O(N^2) ReDoS 回溯超过 16,000ms，
  // 200ms 阈值既保持强防回溯门禁又杜绝共享 Runner 抖动。
  const REDOS_BUDGET_MS = 200
  const spaces = ' '.repeat(50000)
  const pathologicalInputs = [
    `知识卷轴=${spaces}X`,
    `知识卷轴=<${spaces}X`,
    `知识卷轴<${spaces}X`,
    `知识卷轴(${spaces}X)`,
    `(${spaces}X)知识卷轴`,
    `知识卷轴=<1${spaces}X`,
    `知识卷轴=<=1${spaces}X`,
    `知识卷轴=<$1-${spaces}X`,
    `知识卷轴(<1${spaces}X`,
    `(<1${spaces}X`,
    `崇高石「${spaces}X」`,
    `「${spaces}X」崇高石`,
    `崇高石『${spaces}X』`,
    `崇高石「<1${spaces}X`
  ]
  for (const sample of pathologicalInputs) {
    const jsStart = performance.now()
    assert.equal(stripItemNameDecorations(sample, { stripFullwidthBrackets: true }), sample)
    const jsElapsedMs = performance.now() - jsStart
    assert.ok(jsElapsedMs < REDOS_BUDGET_MS, `JS 清洗病态输入耗时超限（>=${REDOS_BUDGET_MS}ms）: ${sample.slice(0, 16)}... => ${jsElapsedMs.toFixed(2)}ms`)
  }

  const pyOut = execFileSync(pythonExe, ['-c', `import importlib.util, json, sys, time
sys.dont_write_bytecode = True
payload = json.load(sys.stdin)
spec = importlib.util.spec_from_file_location('poe_runtime_common', payload['commonPyPath'])
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)

expected = {'wisdom': ['Scroll of Wisdom', '知识卷轴'], 'alchemy': ['Orb of Alchemy', '点金石'], 'chaos': ['Chaos Orb', '混沌石']}
wisdom_local = common.evaluate_currency_identity_local(payload['wisdomClipboard'], 'wisdom', currency_expected_names=expected)
shard_reject = common.currency_identity_matches('alchemy', '点金石碎片=<1C', expected)
veiled_reject = common.currency_identity_matches('chaos', '加密混沌石=<5C', expected)
paren_rules = {'stripDecoratedParens': False, 'stripPriceAnnotations': True}
paren_cleaned = [
    common.normalized_copied_item_name(text, strip_fullwidth_brackets=True, decoration_rules=paren_rules)
    for text in payload['parenInputs']
]
path_out = []
py_each_ms = []
for text in payload['pathologicalInputs']:
    t0 = time.perf_counter()
    path_out.append(common.normalized_copied_item_name(text, strip_fullwidth_brackets=True))
    py_each_ms.append((time.perf_counter() - t0) * 1000.0)
print(json.dumps({
    'wisdom_local': wisdom_local,
    'shard_reject': shard_reject,
    'veiled_reject': veiled_reject,
    'paren_cleaned': paren_cleaned,
    'path_ok': path_out == payload['pathologicalInputs'],
    'py_each_ms': py_each_ms,
}, ensure_ascii=False))`], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    input: JSON.stringify({
      commonPyPath,
      wisdomClipboard,
      parenInputs: parenOnlyCases.map(([text]) => text),
      pathologicalInputs
    })
  })
  const pyResult = JSON.parse(pyOut.trim())
  assert.equal(pyResult.wisdom_local.matched, true)
  assert.equal(pyResult.wisdom_local.normalizedName, '知识卷轴')
  assert.equal(pyResult.wisdom_local.stackSize, 40)
  assert.equal(pyResult.shard_reject, false)
  assert.equal(pyResult.veiled_reject, false)
  assert.deepEqual(pyResult.paren_cleaned, parenOnlyCases.map(([, expected]) => expected))
  assert.equal(pyResult.path_ok, true)
  pyResult.py_each_ms.forEach((ms, idx) => {
    assert.ok(ms < REDOS_BUDGET_MS, `Python 清洗病态输入耗时超限（>=${REDOS_BUDGET_MS}ms）: ${pathologicalInputs[idx].slice(0, 16)}... => ${ms.toFixed(2)}ms`)
  })
})

test('含冒号参数的 PoE 富文本价格标签（如 <gradient:rare>）在 JS 与 Python 通货/精华头部提取与身份校验双端端到端一致', () => {
  const altClipboard = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '改造石<fire>{<gradient:rare>{[0.05c]}}',
    '--------',
    '堆叠数量: 20 / 20'
  ].join('\n')
  const mirrorClipboard = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}',
    '--------',
    '堆叠数量: 1 / 10'
  ].join('\n')
  const essenceClipboard = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '悲痛之尖啸精华<fire>{<gradient:rare>{[5c]}}',
    '--------',
    '堆叠数量: 5 / 9'
  ].join('\n')
  const metadataOnlyClipboard = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '--------',
    '堆叠数量: 1 / 10'
  ].join('\n')

  assert.equal(
    extractDetectedItemName(extractCopiedItemHeader(mirrorClipboard)),
    '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}'
  )
  assert.equal(extractDetectedItemName(extractCopiedItemHeader(metadataOnlyClipboard)), '未检测到物品')

  const altRes = evaluateCurrencyIdentity(altClipboard, {
    currency: 'alteration',
    expectedNames: ['改造石', 'Orb of Alteration']
  })
  assert.equal(altRes.matched, true)
  assert.equal(altRes.rawName, '改造石<fire>{<gradient:rare>{[0.05c]}}')
  assert.equal(altRes.normalizedName, '改造石')
  assert.equal(altRes.stackSize, 20)

  const mirrorRes = evaluateCurrencyIdentity(mirrorClipboard, {
    currency: 'mirror',
    expectedNames: ['卡兰德的魔镜', 'Mirror of Kalandra']
  })
  assert.equal(mirrorRes.matched, true)
  assert.equal(mirrorRes.normalizedName, '卡兰德的魔镜')
  assert.equal(mirrorRes.stackSize, 1)

  const essenceRes = evaluateEssenceIdentity(essenceClipboard, {
    expectedName: '悲痛之尖啸精华'
  })
  assert.equal(essenceRes.matched, true)
  assert.equal(essenceRes.rawName, '悲痛之尖啸精华<fire>{<gradient:rare>{[5c]}}')
  assert.equal(essenceRes.normalizedName, '悲痛之尖啸精华')
  assert.equal(essenceRes.stackSize, 5)

  const metaRes = evaluateCurrencyIdentity(metadataOnlyClipboard, {
    currency: 'alteration',
    expectedNames: ['改造石']
  })
  assert.equal(metaRes.matched, false)
  assert.equal(metaRes.rawName, '未检测到物品')

  const pyOut = execFileSync(pythonExe, ['-c', `import importlib.util, json, sys
sys.dont_write_bytecode = True
payload = json.load(sys.stdin)
spec = importlib.util.spec_from_file_location('poe_runtime_common', payload['commonPyPath'])
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)

mirror_headers = common.copied_item_header(payload['mirrorClipboard'])
meta_headers = common.copied_item_header(payload['metadataOnlyClipboard'])
expected = {'alteration': ['Orb of Alteration', '改造石'], 'mirror': ['Mirror of Kalandra', '卡兰德的魔镜']}
print(json.dumps({
    'mirror_detected': common.detected_item_name(mirror_headers),
    'meta_detected': common.detected_item_name(meta_headers),
    'alt_local': common.evaluate_currency_identity_local(payload['altClipboard'], 'alteration', currency_expected_names=expected),
    'mirror_local': common.evaluate_currency_identity_local(payload['mirrorClipboard'], 'mirror', currency_expected_names=expected),
    'essence_local': common.evaluate_essence_identity_local(payload['essenceClipboard'], expected_name='悲痛之尖啸精华'),
    'meta_local': common.evaluate_currency_identity_local(payload['metadataOnlyClipboard'], 'alteration', currency_expected_names=expected),
}, ensure_ascii=False))`], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    input: JSON.stringify({
      commonPyPath,
      altClipboard,
      mirrorClipboard,
      essenceClipboard,
      metadataOnlyClipboard
    })
  })
  const pyResult = JSON.parse(pyOut.trim())
  assert.equal(pyResult.mirror_detected, '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}')
  assert.equal(pyResult.meta_detected, '未检测到物品')
  assert.equal(pyResult.alt_local.matched, true)
  assert.equal(pyResult.alt_local.normalizedName, '改造石')
  assert.equal(pyResult.alt_local.stackSize, 20)
  assert.equal(pyResult.mirror_local.matched, true)
  assert.equal(pyResult.mirror_local.normalizedName, '卡兰德的魔镜')
  assert.equal(pyResult.essence_local.matched, true)
  assert.equal(pyResult.essence_local.normalizedName, '悲痛之尖啸精华')
  assert.equal(pyResult.essence_local.stackSize, 5)
  assert.equal(pyResult.meta_local.matched, false)
  assert.equal(pyResult.meta_local.rawName, '未检测到物品')
})
