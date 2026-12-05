import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import { stripItemNameDecorations } from '../shared/itemNameDecoration.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
const pythonExe = pythonPath
const commonPyPath = fileURLToPath(new URL('../src/assets/scripts/poe_runtime_common.py', import.meta.url))
const faustusPyPath = fileURLToPath(new URL('../src/assets/scripts/faustus_market_repricing.py', import.meta.url))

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
  assert.equal(stripItemNameDecorations('✿高阶点金石', { stripFullwidthBrackets: true }), '高阶点金石')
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

  // 防误匹配：高阶点金石与加密混沌石不会被清洗或匹配成点金石/混沌石
  const binding = parseItemInfo(ALCHEMY_CLIPBOARD.replace('✿点金石', '✿高阶点金石'))
  assert.equal(binding.name, '高阶点金石')
  assert.equal(createPriceCheckModel(binding, cnCatalog).identity.type, '高阶点金石')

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
    makeBaseEntry('Orb of Binding', '高阶点金石'),
    makeBaseEntry('Chaos Orb', '混沌石'),
    makeBaseEntry('Divine Orb', '神圣石')
  ])

  for (const [clipboard, expectedEn] of [
    [ALCHEMY_CLIPBOARD, 'Orb of Alchemy'],
    [CHAOS_CLIPBOARD, 'Chaos Orb'],
    [DIVINE_CLIPBOARD, 'Divine Orb'],
    [ALCHEMY_CLIPBOARD.replace('✿点金石', '【T1】✿高阶点金石★★'), 'Orb of Binding']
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
expected = {'alchemy': ['Orb of Alchemy', '点金石'], 'chaos': ['Chaos Orb', '混沌石'], 'binding': ['Orb of Binding', '高阶点金石']}
print(json.dumps({
  'alch_ok': [
    mod.currency_identity_matches('alchemy', '✿点金石', expected),
    mod.currency_identity_matches('alchemy', '【T2】✿点金石★★ [0.1c]', expected),
    mod.currency_identity_matches('alchemy', '★Orb of Alchemy★', expected),
  ],
  'alch_reject': [
    mod.currency_identity_matches('alchemy', '✿高阶点金石', expected),
    mod.currency_identity_matches('alchemy', '✿点金石碎片', expected),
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
