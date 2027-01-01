import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import {
  CN_MAP_AFFIX_EQUIVALENT_GROUPS,
  enrichMapItemModTextAliases,
  expandCnMapAffixAliasesForTerm,
  generateCnMapModTextAliases
} from '../shared/mapAffixCnAliases.js'
import {
  expandMapAffixTermForMatching,
  findCanonicalMapAffixId
} from '../shared/crossServerMapAffix.js'
import { buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { applyCraftingDisplay } from '../electron/modules/item/craftingDisplay.js'
import { matchMapRequirements } from '../electron/modules/item/matcher.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { prepareTrustedScriptRequest } from '../electron/modules/python/trustedScript.js'
import { analyzeMapStatDistributions } from '../src/domains/map/mapFeasibility.js'
import mapFeasibilityCatalog from '../src/data/mapFeasibilityData.json' with { type: 'json' }
import {
  MAP_REGEX_AFFIXES,
  MAP_REGEX_CORPUS,
  createDefaultMapRegexConfig,
  generateMapRegex
} from '../src/domains/regex/mapRegex.js'

const scriptsDir = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))
const mapRollingPyPath = path.join(scriptsDir, 'map_rolling_template.py')

const TICKET_BLACKLIST = Object.freeze([
  '怪物无法被偷取',
  '怪物暴击率提高',
  '怪物暴击伤害加成',
  '怪物攻击速度加快',
  '转化为额外能量护盾上限',
  '怪物生命总增'
])

const TICKET_MAP_SCREENSHOT_2 = [
  '物品类别: 异界地图',
  '稀 有 度: 稀有',
  '裂界回响',
  '地图（16阶）',
  '--------',
  '怪物等级: 83',
  '异界掉落: +87% (augmented)',
  '物品稀有度: +51% (augmented)',
  '怪物群大小: +33% (augmented)',
  '--------',
  '物品等级: 83',
  '--------',
  '玩家受到元素要害诅咒',
  '怪物的生命总增 25%',
  '怪物免疫晕眩',
  '被怪物击中时中毒',
  '怪物造成的 102% 额外物理伤害视为闪电伤害',
  '怪物在击中时获得狂怒球',
  '传奇首领的伤害提高 25%',
  '传奇首领的攻击速度及施法速度加快 30%',
  '--------',
  '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。'
].join('\n')

const TICKET_MAP_SCREENSHOT_3 = [
  '物品类别: 异界地图',
  '稀 有 度: 稀有',
  '灾祸坚定[18c]',
  '地图（16阶）',
  '--------',
  '怪物等级: 83',
  '异界掉落: +78% (augmented)',
  '物品稀有度: +47% (augmented)',
  '怪物群大小: +30% (augmented)',
  '--------',
  '物品等级: 83',
  '--------',
  '玩家受到衰弱诅咒',
  '怪物的生命总增 40%',
  '怪物有 70% 的几率避免元素异常状态',
  '怪物伤害提高 25%',
  '怪物在击中时获得狂怒球',
  '怪物无法被嘲讽',
  '怪物的行动速度无法被减速至基础以下',
  '怪物的移动速度无法被减速至基础以下',
  '--------',
  '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。'
].join('\n')

function buildMapItemText(modLines, { category = '异界地图', baseName = '地图（16阶）' } = {}) {
  return [
    `物品类别: ${category}`,
    '稀 有 度: 稀有',
    '测试地图',
    baseName,
    '--------',
    '怪物等级: 83',
    '异界掉落: +80% (augmented)',
    '物品稀有度: +50% (augmented)',
    '怪物群大小: +30% (augmented)',
    '--------',
    '物品等级: 83',
    '--------',
    ...modLines
  ].join('\n')
}

function makeTicketConfig(blacklist = TICKET_BLACKLIST) {
  return {
    map: {
      targetKind: 'atlas',
      match: {
        listPriority: 'blacklist',
        blacklist: [...blacklist],
        whitelist: [],
        requiredMods: []
      }
    }
  }
}

test('工单 FB-20261226-DADA3577 截图2与截图3在无 localizationRuntime 与有 localizationRuntime 双路径下均准确命中老预设黑名单 怪物生命总增', () => {
  const config = makeTicketConfig()

  // 链路 1：无 localizationRuntime（直调 parseItemInfo + matchMapRequirements）
  for (const [label, text, expectedMod, expectedAlias] of [
    ['截图2', TICKET_MAP_SCREENSHOT_2, '怪物的生命总增 25%', '怪物生命总增 25%'],
    ['截图3', TICKET_MAP_SCREENSHOT_3, '怪物的生命总增 40%', '怪物生命总增 40%']
  ]) {
    const evaluated = evaluateClipboardItem({ clipboardText: text, config })
    assert.equal(evaluated.result.mapMatch, false, `${label} 无 localizationRuntime 应命中黑名单拦截`)
    assert.ok(evaluated.result.explicitMods.includes(expectedMod), `${label} 不得改写原始 explicitMods 展示文本`)
    assert.ok(
      evaluated.result.modTextAliases?.[expectedMod]?.includes(expectedAlias),
      `${label} 应注入等价别名 ${expectedAlias}`
    )
  }

  // 链路 2：经过真实 LocalizationRuntime（runtime.js#L476 会重置 item.modTextAliases = {}，由 applyCraftingDisplay 重新注入）
  const cnRuntime = new LocalizationRuntime({ serverId: 'cn' })
  for (const [label, text, expectedMod, expectedAlias] of [
    ['截图2', TICKET_MAP_SCREENSHOT_2, '怪物的生命总增 25%', '怪物生命总增 25%'],
    ['截图3', TICKET_MAP_SCREENSHOT_3, '怪物的生命总增 40%', '怪物生命总增 40%']
  ]) {
    const evaluated = evaluateClipboardItem({
      clipboardText: text,
      config,
      localizationRuntime: cnRuntime
    })
    assert.equal(evaluated.result.mapMatch, false, `${label} 经 LocalizationRuntime 后应命中黑名单拦截`)
    assert.ok(evaluated.result.explicitMods.includes(expectedMod), `${label} 经 LocalizationRuntime 后原文保持不变`)
    assert.ok(
      evaluated.result.modTextAliases?.[expectedMod]?.includes(expectedAlias),
      `${label} 经 LocalizationRuntime + applyCraftingDisplay 后应仍保留等价别名`
    )
  }
})

test('模拟 v2.8.0/v2.9.0 存量客户端 Python map_rolling_template.py（旧静态 termExpansions，仅依赖云端规则包产出的 modTextAliases）精准拦截全部 4 组官方双文案及截图2/3', () => {
  const cnRuntime = new LocalizationRuntime({ serverId: 'cn' })
  const officialBlacklist = [
    ...TICKET_BLACKLIST,
    '被怪物击中时中毒',
    '玩家阻挡被压制的法术伤害量',
    '所有怪物的伤害都可以点燃、冻结和感电'
  ]
  const officialConfig = makeTicketConfig(officialBlacklist)
  const payload = {
    scriptPath: mapRollingPyPath,
    scriptsDir,
    blacklist: officialBlacklist,
    // 刻意模拟 v2.8.0 / v2.9.0 存量客户端本地静态生成的旧 termExpansions（不含官方第二套文案）
    legacyTermExpansions: {
      '怪物生命总增': ['怪物生命总增', '#% more Monster Life'],
      '被怪物击中时中毒': ['被怪物击中时中毒', 'Monsters Poison on Hit'],
      '玩家阻挡被压制的法术伤害量': ['玩家阻挡被压制的法术伤害量'],
      '所有怪物的伤害都可以点燃、冻结和感电': ['所有怪物的伤害都可以点燃、冻结和感电']
    },
    items: [
      {
        label: '截图2',
        expectedTerm: '怪物生命总增',
        item: evaluateClipboardItem({ clipboardText: TICKET_MAP_SCREENSHOT_2, config: officialConfig, localizationRuntime: cnRuntime }).result
      },
      {
        label: '截图3',
        expectedTerm: '怪物生命总增',
        item: evaluateClipboardItem({ clipboardText: TICKET_MAP_SCREENSHOT_3, config: officialConfig, localizationRuntime: cnRuntime }).result
      },
      {
        label: '官方中毒双译',
        expectedTerm: '被怪物击中时中毒',
        item: evaluateClipboardItem({ clipboardText: buildMapItemText(['怪物击中时造成中毒']), config: officialConfig, localizationRuntime: cnRuntime }).result
      },
      {
        label: '官方压制双译',
        expectedTerm: '玩家阻挡被压制的法术伤害量',
        item: evaluateClipboardItem({ clipboardText: buildMapItemText(['玩家阻挡被压制的法术伤害 -20%']), config: officialConfig, localizationRuntime: cnRuntime }).result
      },
      {
        label: '官方三异常双译',
        expectedTerm: '所有怪物的伤害都可以点燃、冻结和感电',
        item: evaluateClipboardItem({ clipboardText: buildMapItemText(['所有怪物的伤害都可以点燃、冰冻和感电']), config: officialConfig, localizationRuntime: cnRuntime }).result
      }
    ]
  }

  const pyCode = [
    'import importlib.util, json, sys',
    'data = json.loads(sys.stdin.read())',
    'sys.path.insert(0, data["scriptsDir"])',
    'spec = importlib.util.spec_from_file_location("map_roll", data["scriptPath"])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'mod.map_config = {"targetKind": "atlas", "match": {"listPriority": "blacklist", "blacklist": data["blacklist"], "whitelist": [], "requiredMods": [], "termExpansions": data["legacyTermExpansions"]}}',
    'out = []',
    'for case in data["items"]:',
    '    item = case["item"]',
    '    ev = mod.evaluate_map_requirements(item)',
    '    bl_stats, wl_stats = mod.count_affix_stats(item)',
    '    out.append({"label": case["label"], "expectedTerm": case["expectedTerm"], "eval": ev, "blacklistStats": bl_stats, "whitelistStats": wl_stats})',
    'print(json.dumps(out, ensure_ascii=False))'
  ].join('\n')

  const rawOut = execFileSync(pythonPath, ['-c', pyCode], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  const results = JSON.parse(rawOut.trim())
  assert.equal(results.length, 5)
  for (const res of results) {
    assert.deepEqual(res.eval, { passed: false, viaWhitelist: false, reason: 'blacklist' }, `${res.label} Python 侧必须拦截`)
    assert.equal(res.blacklistStats[res.expectedTerm], 1, `${res.label} 黑名单统计应计入 ${res.expectedTerm}`)
  }
})

test('全部 4 组官方实证等价词缀在 JS 链路（含无空格与反向预设）双向命中', () => {
  assert.equal(CN_MAP_AFFIX_EQUIVALENT_GROUPS.length, 4)
  assert.deepEqual(
    CN_MAP_AFFIX_EQUIVALENT_GROUPS.map((group) => group.id),
    [
      'monster_more_life',
      'monster_poison_on_hit',
      'player_spell_suppression_prevented',
      'monster_all_damage_ailments'
    ]
  )

  const bidirectionalCases = [
    ['怪物生命总增', '怪物的生命总增 40%', '怪物的生命总增', '怪物生命总增 40%'],
    ['怪物生命总增', '怪物的生命总增25%', '怪物的生命总增', '怪物生命总增25%'],
    ['被怪物击中时中毒', '怪物击中时造成中毒', '怪物击中时造成中毒', '被怪物击中时中毒'],
    ['玩家阻挡被压制的法术伤害量', '玩家阻挡被压制的法术伤害 -20%', '玩家阻挡被压制的法术伤害', '玩家阻挡被压制的法术伤害量 -20%'],
    ['所有怪物的伤害都可以点燃、冻结和感电', '所有怪物的伤害都可以点燃、冰冻和感电', '所有怪物的伤害都可以点燃、冰冻和感电', '所有怪物的伤害都可以点燃、冻结和感电']
  ]

  for (const [termA, modB, termB, modA] of bidirectionalCases) {
    // 1) 正向：预设 termA 命中地图词缀 modB（经 parser 注入 modTextAliases + matcher 展开）
    const itemB = parseItemInfo(buildMapItemText([modB]))
    const resAB = matchMapRequirements(itemB, {
      targetKind: 'atlas',
      match: { listPriority: 'blacklist', blacklist: [termA], whitelist: [], requiredMods: [] }
    })
    assert.deepEqual(resAB, { isMatch: false, reason: 'blacklist' }, `黑名单 ${termA} 应命中 ${modB}`)

    // 2) 反向：预设 termB 命中地图词缀 modA
    const itemA = parseItemInfo(buildMapItemText([modA]))
    const resBA = matchMapRequirements(itemA, {
      targetKind: 'atlas',
      match: { listPriority: 'blacklist', blacklist: [termB], whitelist: [], requiredMods: [] }
    })
    assert.deepEqual(resBA, { isMatch: false, reason: 'blacklist' }, `黑名单 ${termB} 应命中 ${modA}`)

    // 3) 即使清空 modTextAliases，对于标准空格格式，expandMapAffixTermForMatching 单独也能命中
    if (!/\d/.test(modB) || /\s/.test(modB)) {
      const bareItemB = { category: '异界地图', isQuestItem: false, explicitMods: [modB] }
      const bareRes = matchMapRequirements(bareItemB, {
        targetKind: 'atlas',
        match: { listPriority: 'blacklist', blacklist: [termA], whitelist: [], requiredMods: [] }
      })
      assert.deepEqual(bareRes, { isMatch: false, reason: 'blacklist' }, `无 modTextAliases 时 ${termA} 仍应通过展开命中 ${modB}`)
    }
  }
})

test('第三方补丁改字不做额外别名兜底，但用户手填自定义黑名单子串仍可直接生效', () => {
  const thirdPartyCases = [
    ['召唤生物的伤害穿透', '怪物伤害穿透 15% 元素抗性', '怪物伤害穿透'],
    ['召唤生物的伤害穿透', '怪物的伤害穿透 15% 元素抗性', '怪物的伤害穿透'],
    ['怪物伤害提高', '怪物的伤害提高 25%', '怪物的伤害提高'],
    ['怪物攻击速度加快', '怪物的攻击速度加快 35%', '怪物的攻击速度加快'],
    ['怪物施法速度加快', '怪物的施法速度加快 40%', '怪物的施法速度加快'],
    ['怪物移动速度加快', '怪物的移动速度加快 30%', '怪物的移动速度加快'],
    ['怪物暴击率提高', '怪物的暴击率提高 360%', '怪物的暴击率提高'],
    ['怪物暴击伤害加成', '+42% 怪物的暴击伤害加成', '怪物的暴击伤害加成'],
    ['怪物效果区域的扩大', '怪物的效果区域扩大 70%', '怪物的效果区域扩大']
  ]

  for (const [officialTerm, patchedMod, customTerm] of thirdPartyCases) {
    assert.deepEqual(generateCnMapModTextAliases(patchedMod), [], `第三方补丁文案 ${patchedMod} 不应生成等价别名`)
    assert.deepEqual(expandCnMapAffixAliasesForTerm(officialTerm), [], `官方词条 ${officialTerm} 不应展开第三方补丁别名`)
    assert.deepEqual(expandCnMapAffixAliasesForTerm(customTerm), [], `第三方补丁词条 ${customTerm} 不应反查展开官方别名`)

    const item = parseItemInfo(buildMapItemText([patchedMod]))
    const officialRes = matchMapRequirements(item, {
      targetKind: 'atlas',
      match: { listPriority: 'blacklist', blacklist: [officialTerm], whitelist: [], requiredMods: [] }
    })
    assert.equal(officialRes.isMatch, true, `官方词条 ${officialTerm} 不应为第三方补丁文案 ${patchedMod} 兜底`)

    const customRes = matchMapRequirements(item, {
      targetKind: 'atlas',
      match: { listPriority: 'blacklist', blacklist: [customTerm], whitelist: [], requiredMods: [] }
    })
    assert.deepEqual(customRes, { isMatch: false, reason: 'blacklist' }, `用户手填自定义子串 ${customTerm} 应直接命中 ${patchedMod}`)
  }
})

test('严格边界与零误杀：长前缀词缀、不相干词缀、非地图物品、幂等性与防重复字', () => {
  // 1) Heist 契约：巡逻怪物的伤害提高 / 奖励室怪物的伤害提高 不得被黑名单 怪物伤害提高 误杀
  const heistNoFalsePositiveMods = [
    '巡逻怪物的伤害提高 28%',
    '奖励室怪物的伤害提高 20%'
  ]
  for (const mod of heistNoFalsePositiveMods) {
    assert.deepEqual(generateCnMapModTextAliases(mod), [], `${mod} 不应生成别名`)
    const heistItem = { category: '契约', isQuestItem: false, explicitMods: [mod] }
    enrichMapItemModTextAliases(heistItem)
    const res = matchMapRequirements(heistItem, {
      targetKind: 'heist',
      match: { listPriority: 'blacklist', blacklist: ['怪物伤害提高'], whitelist: [], requiredMods: [] }
    })
    assert.equal(res.isMatch, true, `黑名单 怪物伤害提高 绝不得误杀 ${mod}`)
  }

  // 2) 符纹怪物的生命总增 / 你地图中的怪物生命总增 / 传奇首领词缀 不得被 怪物生命总增 / 怪物伤害提高 / 怪物攻击速度加快 误杀
  const unrelatedAtlasMods = [
    '符纹怪物的生命总增 30%',
    '你地图中的怪物生命总增 30%',
    '传奇首领的伤害提高 25%',
    '传奇首领的攻击速度及施法速度加快 30%',
    '怪物的命中值提高 50%',
    '怪物有 70% 的几率避免元素异常状态'
  ]
  for (const mod of unrelatedAtlasMods) {
    assert.deepEqual(generateCnMapModTextAliases(mod), [], `${mod} 不应生成别名`)
  }
  const safeAtlasItem = parseItemInfo(buildMapItemText([
    '符纹怪物的生命总增 30%',
    '传奇首领的伤害提高 25%',
    '传奇首领的攻击速度及施法速度加快 30%'
  ]))
  const safeRes = matchMapRequirements(safeAtlasItem, {
    targetKind: 'atlas',
    match: {
      listPriority: 'blacklist',
      blacklist: ['怪物生命总增', '怪物伤害提高', '怪物攻击速度加快'],
      whitelist: [],
      requiredMods: []
    }
  })
  assert.equal(safeRes.isMatch, true, '不相干的前缀/首领词缀不得触发黑名单误杀')

  // 3) 玩家阻挡被压制的法术伤害量 替换时不得出现 “量量”
  assert.deepEqual(
    generateCnMapModTextAliases('玩家阻挡被压制的法术伤害量 -20%'),
    ['玩家阻挡被压制的法术伤害 -20%']
  )
  assert.deepEqual(
    generateCnMapModTextAliases('玩家阻挡被压制的法术伤害 -20%'),
    ['玩家阻挡被压制的法术伤害量 -20%']
  )

  // 4) 非地图类物品（如装备/珠宝）绝不注入地图词缀别名
  const nonMapItem = {
    category: '戒指',
    explicitMods: ['召唤生物的伤害穿透 15% 元素抗性', '怪物的生命总增 20%']
  }
  enrichMapItemModTextAliases(nonMapItem)
  assert.equal(nonMapItem.modTextAliases, undefined, '非地图物品不得注入 modTextAliases')

  // 5) 幂等性且保留既有国际服英文别名
  const intlMapItem = {
    category: '异界地图',
    explicitMods: ['怪物的生命总增 40%'],
    modTextAliases: { '怪物的生命总增 40%': ['40% more Monster Life'] }
  }
  enrichMapItemModTextAliases(intlMapItem)
  enrichMapItemModTextAliases(intlMapItem)
  applyCraftingDisplay(intlMapItem, { source: '怪物的生命总增 40%' })
  assert.deepEqual(intlMapItem.modTextAliases['怪物的生命总增 40%'], [
    '40% more Monster Life',
    '怪物生命总增 40%'
  ])
})

test('跨模块单一真相源收口：crossServerMapAffix / trustedScript 规则包展开与降级 / mapFeasibility / 沙箱打包', async () => {
  // 1) crossServerMapAffix 双向 canonicalId 识别与全 4 组官方展开
  assert.equal(findCanonicalMapAffixId('怪物的生命总增', 'atlas'), 'atlas:876af556b663d3f6')
  assert.equal(findCanonicalMapAffixId('怪物击中时造成中毒', 'atlas'), 'atlas:445da9050de2f7f7')
  assert.equal(findCanonicalMapAffixId('玩家阻挡被压制的法术伤害', 'atlas'), 'atlas:1748751b210f9bbe')
  assert.equal(findCanonicalMapAffixId('所有怪物的伤害都可以点燃、冰冻和感电', 'atlas'), 'atlas:af394e3a8afff4a2')
  assert.ok(expandMapAffixTermForMatching('怪物生命总增', 'atlas').includes('怪物的生命总增 #%'))
  assert.ok(expandMapAffixTermForMatching('怪物生命总增', 'chart').includes('怪物的生命总增 #%'))
  assert.ok(expandCnMapAffixAliasesForTerm('被怪物击中时中毒').includes('怪物击中时造成中毒'))
  assert.ok(expandCnMapAffixAliasesForTerm('玩家阻挡被压制的法术伤害量').includes('玩家阻挡被压制的法术伤害'))
  assert.ok(expandCnMapAffixAliasesForTerm('所有怪物的伤害都可以点燃、冻结和感电').includes('所有怪物的伤害都可以点燃、冰冻和感电'))

  // 2) craftingRuntimeConfig / trustedScript 优先使用注入的云端规则展开，异常或空值时安全回退
  const customCfg = buildMapRollingRuntimeConfig({
    serverId: 'cn',
    globalShortcuts: { end: 'F4' },
    mapConfig: {
      targetKind: 'atlas',
      match: { blacklist: ['怪物生命总增'] }
    },
    expandMapAffixTerm: (term) => [term, '云端热更自定义别名']
  })
  assert.deepEqual(customCfg.mapConfig.match.termExpansions['怪物生命总增'], ['怪物生命总增', '云端热更自定义别名'])

  const fallbackCfg = buildMapRollingRuntimeConfig({
    serverId: 'cn',
    globalShortcuts: { end: 'F4' },
    mapConfig: {
      targetKind: 'atlas',
      match: { blacklist: ['怪物生命总增'] }
    },
    expandMapAffixTerm: () => { throw new Error('sandbox error') }
  })
  assert.ok(fallbackCfg.mapConfig.match.termExpansions['怪物生命总增'].includes('怪物的生命总增 #%'))

  const fakeWebContents = { isDestroyed: () => false }
  const fakeMainWindow = { isDestroyed: () => false, webContents: fakeWebContents }
  const prepared = prepareTrustedScriptRequest({
    event: { sender: fakeWebContents },
    config: {
      mode: 'map',
      generationConfig: { globalShortcuts: { end: 'F4' }, currencyPositions: {}, inventory: {} },
      preset: { map: { targetKind: 'atlas', match: { blacklist: ['怪物生命总增'] } } }
    },
    mainWindow: fakeMainWindow,
    filePaths: { tempDir: 'temp', itemInfoFile: 'temp/item_info.txt', itemInfoResultFile: 'temp/item_info_result.json' },
    expandMapAffixTerm: (term) => [term, '云端规则展开项']
  })
  assert.deepEqual(prepared.runtimeConfig.mapConfig.match.termExpansions['怪物生命总增'], ['怪物生命总增', '云端规则展开项'])

  // 3) 真实打包的云端沙箱引擎导出 expandMapAffixTermForMatching，并在沙箱内完整跑通截图2/3拦截
  const built = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code: built.code, timeoutMs: 1500 })
  assert.equal(typeof sandboxed.expandMapAffixTermForMatching, 'function')
  assert.ok(sandboxed.expandMapAffixTermForMatching('怪物生命总增', 'atlas').includes('怪物的生命总增 #%'))
  const sbItem = sandboxed.parseItemInfo(TICKET_MAP_SCREENSHOT_2)
  assert.ok(sbItem.modTextAliases?.['怪物的生命总增 25%']?.includes('怪物生命总增 25%'))
  const sbMatch = sandboxed.matchMapRequirements(sbItem, makeTicketConfig().map)
  assert.deepEqual(sbMatch, { isMatch: false, reason: 'blacklist' })

  // 4) AnalysisRulesManager.callOptional 在旧版云端引擎未导出该方法时不熔断并回退内置引擎
  const manager = new AnalysisRulesManager({ appVersion: '2.9.0' })
  manager.activeSource = 'cloud'
  manager.activeEngine = { parseItemInfo } // 故意缺少 expandMapAffixTermForMatching
  const safeExpanded = manager.callOptional('expandMapAffixTermForMatching', '怪物生命总增', 'atlas')
  assert.ok(safeExpanded.includes('怪物的生命总增 #%'))
  assert.equal(manager.activeSource, 'cloud', '缺少可选导出不得触发熔断')

  // 5) mapFeasibility 复用统一真源：全部 4 组官方别名计算的命中/通过概率与主词条完全一致
  const baseFeas = analyzeMapStatDistributions({
    catalog: mapFeasibilityCatalog,
    kind: 'atlas',
    referenceTier: 'top',
    serverId: 'cn',
    profile: {
      method: 'chaos',
      match: {
        blacklist: [
          '怪物生命总增',
          '被怪物击中时中毒',
          '玩家阻挡被压制的法术伤害量',
          '所有怪物的伤害都可以点燃、冻结和感电'
        ]
      }
    }
  })
  const aliasFeas = analyzeMapStatDistributions({
    catalog: mapFeasibilityCatalog,
    kind: 'atlas',
    referenceTier: 'top',
    serverId: 'cn',
    profile: {
      method: 'chaos',
      match: {
        blacklist: [
          '怪物的生命总增',
          '怪物击中时造成中毒',
          '玩家阻挡被压制的法术伤害',
          '所有怪物的伤害都可以点燃、冰冻和感电'
        ]
      }
    }
  })
  assert.equal(aliasFeas.overall.passProbability, baseFeas.overall.passProbability)
  assert.ok(baseFeas.overall.passProbability > 0 && baseFeas.overall.passProbability < 1)
})

test('国服仓库地图正则生成器兼容全部 4 组官方双文案且 0 误匹配、长度紧凑且不因第三方补丁膨胀', () => {
  assert.equal(MAP_REGEX_AFFIXES.length, 131)

  // 全量 131 条词缀自检：所有正例变体（含等价别名）必命中，所有负例语料必不误中
  for (const entry of MAP_REGEX_CORPUS) {
    const affix = MAP_REGEX_AFFIXES.find((item) => `affix:${item.id}` === entry.id)
    if (!affix) continue
    const re = new RegExp(affix.compactExpression, 'u')
    for (const positive of entry.variants) {
      assert.equal(re.test(positive), true, `正则 ${affix.compactExpression} 应命中正例 ${positive}`)
    }
    for (const other of MAP_REGEX_CORPUS) {
      if (other.id === entry.id) continue
      for (const negative of other.variants) {
        assert.equal(re.test(negative), false, `正则 ${affix.compactExpression} 不应误中负例 ${negative}`)
      }
    }
  }

  // 重点验证工单 6 条黑名单生成的国服正则
  const cfg = createDefaultMapRegexConfig('zh-CN')
  cfg.excludeAffixIds = [
    'atlas:a921917cb4ef5f56',
    'atlas:f0dd115ead619ae3',
    'atlas:eea5edb73a2177eb',
    'atlas:821f116aae17bb44',
    'atlas:c5613f3f4a271b79',
    'atlas:876af556b663d3f6'
  ]
  const generated = generateMapRegex(cfg, 'zh-CN')
  assert.equal(generated.overLimit, false)
  assert.ok(generated.length <= 250)

  // 验证全部 4 组官方双文案正则均双向命中
  const lifeAffix = MAP_REGEX_AFFIXES.find((item) => item.id === 'atlas:876af556b663d3f6')
  assert.equal(new RegExp(lifeAffix.compactExpression, 'u').test('怪物生命总增 40%'), true)
  assert.equal(new RegExp(lifeAffix.compactExpression, 'u').test('怪物的生命总增 25%'), true)

  const poisonAffix = MAP_REGEX_AFFIXES.find((item) => item.id === 'atlas:445da9050de2f7f7')
  assert.equal(new RegExp(poisonAffix.compactExpression, 'u').test('被怪物击中时中毒'), true)
  assert.equal(new RegExp(poisonAffix.compactExpression, 'u').test('怪物击中时造成中毒'), true)

  const suppressAffix = MAP_REGEX_AFFIXES.find((item) => item.id === 'atlas:1748751b210f9bbe')
  assert.equal(new RegExp(suppressAffix.compactExpression, 'u').test('玩家阻挡被压制的法术伤害量 -20%'), true)
  assert.equal(new RegExp(suppressAffix.compactExpression, 'u').test('玩家阻挡被压制的法术伤害 -20%'), true)

  const ailmentAffix = MAP_REGEX_AFFIXES.find((item) => item.id === 'atlas:af394e3a8afff4a2')
  assert.equal(new RegExp(ailmentAffix.compactExpression, 'u').test('所有怪物的伤害都可以点燃、冻结和感电'), true)
  assert.equal(new RegExp(ailmentAffix.compactExpression, 'u').test('所有怪物的伤害都可以点燃、冰冻和感电'), true)

  // 已移除第三方补丁条目后，“怪物伤害提高”恢复紧凑正则，不被 “怪物的?伤害提高” 拉长
  const damageAffix = MAP_REGEX_AFFIXES.find((item) => item.id === 'atlas:e204d91ed215542c')
  assert.ok(damageAffix.compactExpression.length <= 4, `怪物伤害提高应保持紧凑正则，实际为 ${damageAffix.compactExpression}`)
  assert.equal(new RegExp(damageAffix.compactExpression, 'u').test('怪物伤害提高 25%'), true)
  assert.equal(new RegExp(damageAffix.compactExpression, 'u').test('传奇首领的伤害提高 25%'), false)
})
