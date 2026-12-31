import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { matchEldritchImplicits } from '../electron/modules/item/matcher.js'
import { CraftingDataRepository } from '../electron/modules/crafting/dataRepository.js'
import { parseClipboardToManualSession } from '../electron/modules/crafting/itemClipboardBridge.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import { executeManualEldritchCraft, listManualEldritchCrafts } from '../electron/modules/crafting/manual/eldritch.js'
import { executeManualEdit } from '../electron/modules/crafting/manual/itemEditor.js'
import { influenceExaltedUnavailableReason } from '../electron/modules/crafting/influenceRules.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { inspectCraftability } from '../electron/modules/pobAdvisor/craftSimulator.js'
import { buildCraftingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { pythonPath } from './helpers/python.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const SCRIPTS_DIR = path.join(ROOT_DIR, 'src/assets/scripts')
const BUILTIN_DATA_ROOT = path.join(ROOT_DIR, 'electron/assets/crafting-data')

const USER_REAL_CLIPBOARD_ADV = `物品类别: 手套
稀 有 度: 稀有
风暴 猛钳
火蝮鳞手套
--------
护甲: 208 (augmented)
闪避值: 208 (augmented)
--------
需求:
等级: 65
力量: 45
敏捷: 45
--------
插槽: W 
--------
物品等级: 83
--------
{ 灭界者基底词缀（次级） }
击中时施加冰霜曝露，使冰霜抗性降低 -11%
（冰霜曝露使冰霜抗性-10%，持续 4 秒）
--------
{ 破碎的 前缀属性 "地心的" — 召唤生物, 宝石 }
此物品上装备的召唤生物技能石等级 +2
{ 前缀属性 "英雄的" (等阶：2) — 防御, 护甲, 闪避值 }
该装备的护甲与闪避提高 81(80-91)%
{ 前缀属性 "运动员的" (等阶：1) — 生命 }
+127(115-129) 最大生命
{ 后缀属性 "巴曼斯之" (等阶：1) — 混沌, 抗性 }
+35(31-35)% 混沌抗性
{ 后缀属性 "神箭手之" (等阶：3) — 攻击 }
+336(251-350) 命中值
{ 后缀属性 "风之" (等阶：2) — 属性 }
+55(51-55) 敏捷
灭界者物品
--------
分裂之物`

const USER_REAL_CLIPBOARD_ADV_HIT = USER_REAL_CLIPBOARD_ADV.replace(
  '击中时施加冰霜曝露，使冰霜抗性降低 -11%\n（冰霜曝露使冰霜抗性-10%，持续 4 秒）',
  '法术伤害压制率 +5%'
)

const USER_PLAIN_CN_MISS = `物品类别: 手套
稀 有 度: 稀有
风暴 猛钳
火蝮鳞手套
--------
物品等级: 83
--------
击中时施加冰霜曝露，使冰霜抗性降低 -11% (implicit)
--------
此物品上装备的召唤生物技能石等级 +2 (fractured)
该装备的护甲与闪避提高 81%
+127 最大生命
+35% 混沌抗性
+336 命中值
+55 敏捷
--------
灭界者物品
--------
分裂之物`

const USER_PLAIN_CN_HIT = USER_PLAIN_CN_MISS.replace(
  '击中时施加冰霜曝露，使冰霜抗性降低 -11% (implicit)',
  '法术伤害压制率 +5% (implicit)'
)

const EN_ADV_FRACTURED_EATER_MISS = `Item Class: Gloves
Rarity: Rare
Storm Grip
Dragonscale Gauntlets
--------
Item Level: 83
--------
{ Eater of Worlds Implicit Modifier (Lesser) }
Inflict Cold Exposure on Hit, applying -11% to Cold Resistance
--------
{ Fractured Prefix Modifier "Subterranean" — Gem, Minion }
+2 to Level of Socketed Minion Gems (fractured)
{ Prefix Modifier "Athlete's" (Tier: 1) — Life }
+127(115-129) to maximum Life
--------
Eater of Worlds Item
--------
Fractured Item`

const EN_ADV_FRACTURED_EATER_HIT = EN_ADV_FRACTURED_EATER_MISS.replace(
  'Inflict Cold Exposure on Hit, applying -11% to Cold Resistance',
  '+5% chance to Suppress Spell Damage'
)

const PURE_FRACTURED_CN_MISS = `物品类别: 手套
稀 有 度: 稀有
风暴 猛钳
火蝮鳞手套
--------
物品等级: 83
--------
{ 破碎的 前缀属性 "地心的" — 召唤生物, 宝石 }
此物品上装备的召唤生物技能石等级 +2
{ 前缀属性 "运动员的" (等阶：1) — 生命 }
+127(115-129) 最大生命
--------
分裂之物`

const EXARCH_FRACTURED_CN_MISS = `物品类别: 手套
稀 有 度: 稀有
风暴 猛钳
火蝮鳞手套
--------
物品等级: 83
--------
{ 焚界者基底词缀（次级） }
击中时施加火焰曝露，使火焰抗性降低 -11%
--------
{ 破碎的 前缀属性 "地心的" — 召唤生物, 宝石 }
此物品上装备的召唤生物技能石等级 +2
焚界者物品
--------
分裂之物`

const DUAL_ELDRITCH_FRACTURED_CN_MISS = `物品类别: 手套
稀 有 度: 稀有
风暴 猛钳
火蝮鳞手套
--------
物品等级: 83
--------
{ 焚界者基底词缀（次级） }
击中时施加火焰曝露，使火焰抗性降低 -11%
{ 灭界者基底词缀（次级） }
击中时施加冰霜曝露，使冰霜抗性降低 -11%
--------
{ 破碎的 前缀属性 "地心的" — 召唤生物, 宝石 }
此物品上装备的召唤生物技能石等级 +2
焚界者物品
灭界者物品
--------
分裂之物`

const DUAL_ELDRITCH_FRACTURED_CN_HIT = DUAL_ELDRITCH_FRACTURED_CN_MISS.replace(
  '击中时施加冰霜曝露，使冰霜抗性降低 -11%',
  '法术伤害压制率 +5%'
)

const SUPPRESS_TARGET = {
  familyId: 'eldritch-family:cdba4cab0a19736b',
  canonicalKey: 'eldritch:1facc392a2499841',
  displayName: '法术伤害压制率 #%',
  effectPattern: '法术伤害压制率 #%',
  source: 'eater'
}

const ELDRITCH_CONFIG = {
  moduleTwo: { enabled: false },
  moduleThree: { enabled: false },
  moduleEldritch: {
    enabled: true,
    source: 'eater',
    tier: 1,
    targets: [SUPPRESS_TARGET]
  }
}

function runPythonEldritchCases(cases) {
  const runtimeConfig = buildCraftingRuntimeConfig({
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: { 'lesser-eldritch-ichor': { x: 10, y: 20 } },
    operationDelayMs: 50,
    adaptiveTiming: true,
    fixedTiming: {},
    itemPosition: { x: 30, y: 40 },
    preset: {
      checkInitialItem: true,
      moduleTwo: { enabled: false },
      moduleThree: { enabled: false },
      moduleEldritch: {
        enabled: true,
        source: 'eater',
        tier: 1,
        targets: [SUPPRESS_TARGET]
      }
    },
    filePaths: { itemInfoFile: 'item.txt', itemInfoResultFile: 'result.json' },
    stashTabSelection: { enabled: false }
  })

  const harness = `
import json, os, sys
sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})
import crafting_template as mod
mod.apply_runtime_config(json.loads(${JSON.stringify(JSON.stringify(runtimeConfig))}))
mod.item_position = {"x": 1, "y": 2}
mod.item_info_result_file = os.devnull
mod.move_mouse = lambda x, y: True
mod.read_clipboard_to_file = lambda allow_unchanged_text=False, **_kwargs: True
mod.release_all_keys = lambda: None
mod.play_error_sound = lambda: None
mod.time.sleep = lambda _s: None

def run_case(queue):
    mod.is_running = True
    mod.fatal_error_reason = None
    mod.last_currency_error = None
    items = list(queue)
    applied = []
    codes = []
    orig_fail = mod.fail_eldritch_crafting
    def spy_fail(reason, code="ELDRITCH_CRAFTING_FAILED", skippable=False):
        codes.append(code)
        return orig_fail(reason, code=code, skippable=skippable)
    mod.fail_eldritch_crafting = spy_fail
    def wait(_request_id=None):
        return items.pop(0)
    def apply(currency):
        applied.append(currency)
        return currency == "lesser-eldritch-ichor"
    mod.wait_for_parse_result = wait
    mod.apply_currency = apply
    try:
        initial = items.pop(0)
        ok = mod.craft_eldritch_implicits(initial)
        return {
            "success": bool(ok),
            "applyCount": len(applied),
            "currencies": applied,
            "fatal": mod.fatal_error_reason,
            "codes": codes
        }
    finally:
        mod.fail_eldritch_crafting = orig_fail

payload = json.loads(${JSON.stringify(JSON.stringify(cases))})
out = {name: run_case(queue) for name, queue in payload.items()}
print(json.dumps(out, ensure_ascii=False))
`
  const executed = spawnSync(pythonPath, ['-'], {
    input: harness,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(executed.status, 0, executed.error?.message || executed.stderr || executed.stdout)
  return JSON.parse(executed.stdout.trim().split(/\r?\n/).at(-1))
}

test('解析与匹配：用户真实「分裂之物 + 灭界者物品」手套在高级/普通/国际服/繁体格式下准确解析并命中', () => {
  const realBefore = evaluateClipboardItem({ clipboardText: USER_REAL_CLIPBOARD_ADV, config: ELDRITCH_CONFIG }).result
  assert.equal(realBefore.category, '手套')
  assert.equal(realBefore.rarity, '稀有')
  assert.equal(realBefore.isCorrupted, false)
  assert.equal(realBefore.isMirrored, false)
  assert.equal(realBefore.isLegendary, false)
  assert.deepEqual(realBefore.influences, ['eater-of-worlds'])
  assert.equal(realBefore.affixFormatUnsupported, false)
  assert.equal(realBefore.eldritchImplicitMatch, false)

  const realHit = evaluateClipboardItem({ clipboardText: USER_REAL_CLIPBOARD_ADV_HIT, config: ELDRITCH_CONFIG }).result
  assert.equal(realHit.eldritchImplicitMatch, true)
  assert.equal(realHit.matchedEldritchTargetName, '法术伤害压制率 #%')
  assert.equal(realHit.matchedEldritchText, '法术伤害压制率 +5%')

  const plainHit = evaluateClipboardItem({ clipboardText: USER_PLAIN_CN_HIT, config: ELDRITCH_CONFIG }).result
  assert.deepEqual(plainHit.influences, ['eater-of-worlds'])
  assert.equal(plainHit.eldritchImplicitMatch, true)

  const enHit = evaluateClipboardItem({ clipboardText: EN_ADV_FRACTURED_EATER_HIT, config: ELDRITCH_CONFIG }).result
  assert.deepEqual(enHit.influences, ['eater-of-worlds'])
  assert.equal(enHit.eldritchImplicitMatch, true)
  assert.equal(enHit.matchedEldritchText, '+5% chance to Suppress Spell Damage')

  // 繁体「灼烙總督物品」「滅界者物品」「憶境物品」正确归入 influences，不污染 explicitMods
  const twExarch = parseItemInfo(`物品類別: 頭部
稀 有 度: 稀有
風暴之冠
皇家堅盔
--------
物品等級: 85
--------
{ 灼烙總督固定屬性（低階） }
火焰抗性 +10%
--------
灼烙總督物品
滅界者物品
--------
破裂之物`)
  assert.deepEqual(twExarch.influences, ['searing-exarch', 'eater-of-worlds'])
  assert.equal(twExarch.isFractured, true)
  assert.deepEqual(twExarch.explicitMods, [])

  const twSynth = parseItemInfo(`物品類別: 手套
稀 有 度: 稀有
風暴之握
火蝮鱗手套
--------
物品等級: 85
--------
憶境物品`)
  assert.deepEqual(twSynth.influences, ['synthesised'])
})

test('古灵隐式匹配：已有古灵势力时不再把命中的古灵隐式误当作天然基底隐式剔除', () => {
  const target = [{ familyId: 'target:chaos-res', source: 'eater', displayName: '混沌抗性', effectPattern: '+#% 混沌抗性' }]
  const options = { naturalBaseImplicitTexts: ['+(17-23)% 混沌抗性'] }

  // 尚无古灵势力时，天然底材隐式不误判为命中
  assert.equal(matchEldritchImplicits({ implicitMods: ['+20% 混沌抗性'] }, target, options).isMatch, false)
  // 已具备灭界者势力后，天然基底已被替换，真实的古灵隐式必须命中
  assert.equal(
    matchEldritchImplicits({ influences: ['eater-of-worlds'], implicitMods: ['+14% 混沌抗性'] }, target, options).isMatch,
    true
  )
})

test('端到端 Python 回归：分裂+灭界/纯分裂/焚界+分裂/双古灵+分裂全部放行点通货，非法反例全部严格拦截', () => {
  const evalItem = (text) => evaluateClipboardItem({ clipboardText: text, config: ELDRITCH_CONFIG }).result

  const makeInvalidClipboard = (mutate) => {
    let text = PURE_FRACTURED_CN_MISS
    text = mutate(text)
    return evalItem(text)
  }

  const results = runPythonEldritchCases({
    // === 必须放行并成功点中 ===
    userRealAdv: [evalItem(USER_REAL_CLIPBOARD_ADV), evalItem(USER_REAL_CLIPBOARD_ADV_HIT)],
    userPlainCn: [evalItem(USER_PLAIN_CN_MISS), evalItem(USER_PLAIN_CN_HIT)],
    enAdvFracturedEater: [evalItem(EN_ADV_FRACTURED_EATER_MISS), evalItem(EN_ADV_FRACTURED_EATER_HIT)],
    pureFractured: [evalItem(PURE_FRACTURED_CN_MISS), evalItem(USER_REAL_CLIPBOARD_ADV_HIT)],
    exarchFractured: [evalItem(EXARCH_FRACTURED_CN_MISS), evalItem(DUAL_ELDRITCH_FRACTURED_CN_HIT)],
    dualEldritchFractured: [evalItem(DUAL_ELDRITCH_FRACTURED_CN_MISS), evalItem(DUAL_ELDRITCH_FRACTURED_CN_HIT)],
    twHelmetEldritch: [
      { category: '頭部', rarity: '稀有', isLegendary: false, isCorrupted: false, isMirrored: false, influences: ['searing-exarch'], eldritchImplicitMatch: false },
      { category: '頭部', rarity: '稀有', isLegendary: false, isCorrupted: false, isMirrored: false, influences: ['searing-exarch', 'eater-of-worlds'], eldritchImplicitMatch: true, matchedEldritchTargetName: '法术伤害压制率 #%' }
    ],

    // === 必须严格拦截且零消耗 ===
    uniqueGloves: [makeInvalidClipboard((t) => t.replace('稀 有 度: 稀有', '稀 有 度: 传奇'))],
    corruptedGloves: [makeInvalidClipboard((t) => `${t}\n--------\n已腐化`)],
    mirroredGloves: [makeInvalidClipboard((t) => `${t}\n--------\n已复制`)],
    synthesisedGloves: [makeInvalidClipboard((t) => `${t}\n--------\n忆境物品`)],
    shaperGloves: [makeInvalidClipboard((t) => `${t}\n--------\n塑界者物品`)],
    elderGloves: [makeInvalidClipboard((t) => `${t}\n--------\n裂界者物品`)],
    crusaderGloves: [makeInvalidClipboard((t) => `${t}\n--------\n圣战者物品`)],
    redeemerGloves: [makeInvalidClipboard((t) => `${t}\n--------\n救赎者物品`)],
    hunterGloves: [makeInvalidClipboard((t) => `${t}\n--------\n狩猎者物品`)],
    warlordGloves: [makeInvalidClipboard((t) => `${t}\n--------\n督军物品`)],
    mixedClassicAndEldritch: [
      { category: '手套', rarity: '稀有', isLegendary: false, isCorrupted: false, influences: ['eater-of-worlds', 'shaper'], eldritchImplicitMatch: false }
    ],
    nonArmourRing: [makeInvalidClipboard((t) => t.replace('物品类别: 手套', '物品类别: 戒指'))]
  })

  for (const key of ['userRealAdv', 'userPlainCn', 'enAdvFracturedEater', 'pureFractured', 'exarchFractured', 'dualEldritchFractured', 'twHelmetEldritch']) {
    assert.equal(results[key].success, true, `${key} 应该放行并命中: ${JSON.stringify(results[key])}`)
    assert.equal(results[key].applyCount, 1, `${key} 应该点 1 次次级古灵溶液即停`)
    assert.deepEqual(results[key].currencies, ['lesser-eldritch-ichor'])
    assert.equal(results[key].fatal, null)
  }

  assert.equal(results.uniqueGloves.success, false)
  assert.equal(results.uniqueGloves.applyCount, 0)
  assert.deepEqual(results.uniqueGloves.codes, ['ELDRITCH_UNSUPPORTED_RARITY'])

  assert.equal(results.corruptedGloves.success, false)
  assert.equal(results.corruptedGloves.applyCount, 0)
  assert.deepEqual(results.corruptedGloves.codes, ['ELDRITCH_CORRUPTED'])

  assert.equal(results.mirroredGloves.success, false)
  assert.equal(results.mirroredGloves.applyCount, 0)
  assert.deepEqual(results.mirroredGloves.codes, ['ELDRITCH_UNMODIFIABLE'])

  for (const key of ['synthesisedGloves', 'shaperGloves', 'elderGloves', 'crusaderGloves', 'redeemerGloves', 'hunterGloves', 'warlordGloves', 'mixedClassicAndEldritch']) {
    assert.equal(results[key].success, false, `${key} 必须被拦截`)
    assert.equal(results[key].applyCount, 0, `${key} 必须零通货消耗`)
    assert.deepEqual(results[key].codes, ['ELDRITCH_INFLUENCED'], `${key} 错误码应为 ELDRITCH_INFLUENCED`)
  }

  assert.equal(results.nonArmourRing.success, false)
  assert.equal(results.nonArmourRing.applyCount, 0)
  assert.deepEqual(results.nonArmourRing.codes, ['ELDRITCH_UNSUPPORTED_BASE'])
})

test('全仓同源回归：做装模拟器/自由编辑/做装规划器/PoB 顾问对分裂+古灵手套一致兼容，对非法反例严格拦截', async () => {
  const repository = new CraftingDataRepository({ builtinRoot: BUILTIN_DATA_ROOT })
  await repository.initialize()
  const dataset = repository.getDataset()

  // 1. 做装模拟器：导入用户真实「分裂之物 + 灭界者物品」手套
  const imported = parseClipboardToManualSession(dataset, USER_REAL_CLIPBOARD_ADV, { seed: 77 })
  assert.equal(imported.session.state.eldritchImplicits.eater?.source, 'eater')
  assert.equal(imported.session.state.prefixes.some((p) => p.fractured), true)
  const importedCrafts = listManualEldritchCrafts(dataset, imported.session)
  for (const id of ['eldritch:lesser-eldritch-ichor', 'eldritch:lesser-eldritch-ember', 'eldritch:chaos', 'eldritch:annulment']) {
    const entry = importedCrafts.items.find((item) => item.id === id)
    assert.equal(entry?.canApply, true, `导入分裂+灭界手套应支持 ${id}: ${entry?.unavailableReason}`)
  }
  const rolledEater = executeManualEldritchCraft(dataset, imported.session, 'eldritch:lesser-eldritch-ichor')
  assert.equal(rolledEater.session.state.prefixes.some((p) => p.fractured), true)
  assert.ok(rolledEater.session.state.eldritchImplicits.eater)

  // 镜像物品在 listManualEldritchCrafts 阶段也应直接拦截
  const mirroredSession = structuredClone(imported.session)
  mirroredSession.state.mirrored = true
  const mirroredList = listManualEldritchCrafts(dataset, mirroredSession)
  assert.equal(mirroredList.executableCount, 0)
  assert.match(mirroredList.items[0].unavailableReason, /镜像/)

  // 自由编辑清除灭界者隐式后，仍保留破裂变体身份且禁止拍征服者崇高石
  const cleared = executeManualEdit(dataset, imported.session, { type: 'setEldritchImplicit', source: 'eater', clear: true })
  assert.equal(cleared.session.variant.kind, 'fractured')
  assert.match(influenceExaltedUnavailableReason(dataset, cleared.session, 'hunter'), /破裂/)

  // 2. 做装模拟器：纯分裂手套全套古灵通货（余烬、溶液、冲突石、古灵混沌）
  const glovesBase = dataset.bases.find((b) => b.name === '火蝮鳞手套' || b.displayName === '火蝮鳞手套')
  const lifeMod = dataset.modifiers.find((m) => m.itemClasses.includes('Gloves') && m.source === 'natural' && m.affixType === 'prefix' && m.tiers?.some((t) => t.text.includes('最大生命')))
  const lifeTier = lifeMod.tiers[0]
  const pureFracSession = createManualSession(dataset, {
    baseId: glovesBase.id,
    itemLevel: 85,
    variant: { kind: 'fractured', fracturedTierId: lifeTier.id },
    seed: 101
  })
  const afterIchor = executeManualEldritchCraft(dataset, pureFracSession, 'eldritch:lesser-eldritch-ichor')
  const afterEmber = executeManualEldritchCraft(dataset, afterIchor.session, 'eldritch:lesser-eldritch-ember')
  const afterConflict = executeManualEldritchCraft(dataset, afterEmber.session, 'eldritch:conflict')
  const afterChaos = executeManualEldritchCraft(dataset, afterConflict.session, 'eldritch:chaos')
  assert.equal(afterChaos.session.state.prefixes.some((p) => p.fractured), true)

  // 3. 做装规划器：锁定分裂手套 + 古灵隐式目标正常规划；势力/忆境手套严格拒绝
  const eaterFamily = dataset.eldritchImplicitFamilies.find((f) => f.source === 'eater' && f.itemClasses.includes('Gloves'))
  const priceMap = {
    'currency:lesser-eldritch-ichor': 1,
    'currency:greater-eldritch-ichor': 3,
    'currency:grand-eldritch-ichor': 10,
    'currency:exceptional-eldritch-ichor': 40,
    'currency:lesser-eldritch-ember': 1,
    'currency:orb-of-conflict': 50,
    'currency:chaos': 1,
    'currency:divine': 150
  }
  const fracPlan = await optimizeFinishedEquipment({
    baseId: glovesBase.id,
    itemLevel: 85,
    variant: { kind: 'fractured', fracturedTierId: lifeTier.id },
    variantMode: 'locked',
    targets: [],
    eldritchTargets: { eater: { enabled: true, familyId: eaterFamily.id, minTier: 1 } }
  }, dataset, priceMap)
  assert.equal(fracPlan.valid, true)
  assert.ok(fracPlan.plans.length > 0)

  const synthPlan = await optimizeFinishedEquipment({
    baseId: glovesBase.id,
    itemLevel: 85,
    variant: { kind: 'synthesized', implicits: ['+10 最大生命'] },
    variantMode: 'locked',
    targets: [],
    eldritchTargets: { eater: { enabled: true, familyId: eaterFamily.id, minTier: 1 } }
  }, dataset, priceMap)
  assert.equal(synthPlan.valid, false)

  // 4. PoB 顾问：分裂+灭界手套允许古灵，反例拦截
  const pobFracturedEater = inspectCraftability(
    { frameType: 2, fractured: true, influences: { eater: true } },
    { text: 'Rarity: RARE\nStorm Grip\nDragonscale Gauntlets\nItem Level: 83\n{fractured}+2 to Level of Socketed Minion Gems\nEater of Worlds Item\nFractured Item', rarity: 'RARE' },
    'Gloves'
  )
  assert.equal(pobFracturedEater.canEldritch, true)

  const pobShaper = inspectCraftability(
    { frameType: 2, influences: { shaper: true } },
    { text: 'Rarity: RARE\nStorm Grip\nDragonscale Gauntlets\nItem Level: 83\nShaper Item', rarity: 'RARE' },
    'Gloves'
  )
  assert.equal(pobShaper.canEldritch, false)

  const pobSynth = inspectCraftability(
    { frameType: 2, synthesised: true },
    { text: 'Rarity: RARE\nStorm Grip\nSynthesised Dragonscale Gauntlets\nItem Level: 83\nSynthesised Item', rarity: 'RARE' },
    'Gloves'
  )
  assert.equal(pobSynth.canEldritch, false)
})
