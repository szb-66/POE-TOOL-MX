import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pythonPath } from './helpers/python.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { matchMapRequirements, matchMapTerm } from '../electron/modules/item/matcher.js'
import { buildMapRollingRuntimeConfig } from '../shared/craftingRuntimeConfig.js'
import {
  expandMapAffixTermForMatching,
  findCanonicalMapAffixId
} from '../shared/crossServerMapAffix.js'
import crossServerMapAffixData from '../shared/crossServerMapAffixData.js'
import { searchMapAffixSuggestions } from '../src/utils/mapAffixSuggestions.js'
import { analyzeMapStatDistributions } from '../src/domains/map/mapFeasibility.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const mapTemplateSource = readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
const intlFeasibilityCatalog = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), 'utf8'))

function extractPythonBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start, `未能提取 Python 代码块: ${startMarker} .. ${endMarker}`)
  return source.slice(start, end)
}

function runPythonJson(code) {
  const stdout = execFileSync(pythonPath, ['-X', 'utf8', '-c', code], { encoding: 'utf8' })
  return JSON.parse(stdout.trim())
}

// 工单 FB-20261231-F6696DEB 截图中的真实国际服简体汉化 T16 地图（灾病操控）
const TICKET_INTL_SIMPLIFIED_MAP = [
  '物品类别: 地图',
  '稀有度: 稀有',
  '灾病操控',
  '地图（16阶）',
  '--------',
  '怪物等级: 83',
  '异界掉落: +58% (augmented)',
  '物品稀有度: +34% (augmented)',
  '怪物群大小: +22% (augmented)',
  '--------',
  '物品等级: 83',
  '--------',
  '玩家不能施加曝露状态',
  '玩家的所有抗性上限为 -10%',
  '怪物伤害提高 23%',
  '怪物无法被嘲讽',
  '怪物的行动速度无法被减速至基础以下',
  '怪物的移动速度无法被减速至基础以下',
  '--------',
  '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。'
].join('\n')

const statEntry = (id, en, cn, tw, placeholders = []) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  field: 'Text',
  id,
  en,
  cn,
  tw,
  stats: { ids: [id], variants: [{ condition: '#', handlers: '', placeholders }] }
})

// 源自生产 3.30.0f 汉化资源（4628d4e6-89f4-46a8-8343-5d4f1b753886）的真实词典条目
const INTL_LOCALIZATION_ENTRIES = [
  { kind: 'dat', table: 'baseitemtypes.datc64', id: 'MapTier16', field: 'Name', en: 'Map (Tier 16)', cn: '地图（16阶）', tw: '地圖 (階級 16)' },
  { kind: 'dat', table: 'clientstrings.datc64', id: 'ItemDescriptionMap', field: 'Text', en: 'Travel to a map of this Tier or lower by using this in a personal Map Device. Maps can only be used once.', cn: '在私人地图装置中使用该物品，前往该等阶或更低等阶的地图。只能被使用一次。', tw: '在個人的地圖裝置中使用此物品以進入該階級或更低階級的地圖。地圖只能使用一次。' },
  statEntry('map_players_cannot_inflict_exposure', 'Players cannot inflict Exposure', '玩家不能施加曝露状态', '玩家無法造成曝曬'),
  statEntry('map_additional_player_maximum_resistances_%', 'Players have {0}% to all maximum Resistances', '玩家的所有抗性上限为 {0}%', '玩家 {0}% 全部最大抗性', ['%', '{0}']),
  statEntry('map_monsters_damage_+%', '{0}% increased Monster Damage', '怪物伤害提高 {0}%', '怪物傷害增加 {0}%', ['%', '{0}']),
  statEntry('map_monsters_cannot_be_taunted', 'Monsters cannot be Taunted', '怪物无法被嘲讽', '怪物無法被嘲諷'),
  statEntry('map_monsters_action_speed_cannot_be_modified_below_base', "Monsters' Action Speed cannot be modified to below Base Value", '怪物的行动速度无法被减速至基础以下', '怪物的動作速度無法被調整至低於基礎數值'),
  statEntry('map_monsters_movement_speed_cannot_be_modified_below_base', "Monsters' Movement Speed cannot be modified to below Base Value", '怪物的移动速度无法被减速至基础以下', '怪物的移動速度無法被調整至低於基礎數值'),
  statEntry('map_monsters_additional_chaos_resistance', '+{0}% Monster Chaos Resistance', '+{0}% 怪物的混沌抗性', '+{0}% 怪物的混沌抗性', ['%', '{0}']),
  statEntry('map_players_spell_damage_%_suppressed', 'Players have {0:+d}% to amount of Suppressed Spell Damage Prevented', '玩家阻挡被压制的法术伤害量 {0:+d}%', '玩家 {0:+d}% 防止壓抑法術傷害的總量', ['%', '{0:+d}']),
  statEntry('heist_player_additional_maximum_resistances_%_per_25%_alert_level', '{0:+d}% maximum Player Resistances per 25% Alert Level', '每 25% 警报等级使玩家的抗性上限 {0:+d}%', '每 25% 警戒等級 {0:+d}% 玩家抗性', ['%', '%', '{0:+d}'])
]

test('工单 FB-20261231-F6696DEB：国际服简体汉化选中的「玩家的所有抗性上限为 #%」可准确拦截截图真实地图（内置 + 云端沙箱 + Python）', async () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => INTL_LOCALIZATION_ENTRIES,
    revision: () => 'rev-330f'
  })
  runtime.current()

  // 1) 还原国际服简体汉化联想生成的无符号占位符黑名单文案
  const enTerm = 'Players have -#% to all maximum Resistances'
  const localizedDisplay = runtime.dictionary.localize(enTerm)
  assert.equal(localizedDisplay, '玩家的所有抗性上限为 #%')
  const localizedCatalog = new Map([[enTerm, { displayText: localizedDisplay, aliases: runtime.dictionary.aliasesFor(enTerm) }]])
  const suggestions = searchMapAffixSuggestions('atlas', '抗性上限', 20, 'en', localizedCatalog)
  assert.equal(suggestions[0]?.value, '玩家的所有抗性上限为 #%')

  // 2) 端到端 evaluateClipboardItem（JS 内置链路）必须因黑名单拦截
  const mapConfig = {
    targetKind: 'atlas',
    match: {
      listPriority: 'blacklist',
      blacklist: [suggestions[0].value],
      whitelist: [],
      mandatoryStats: {},
      optionalStats: {}
    }
  }
  const evaluated = evaluateClipboardItem({
    clipboardText: TICKET_INTL_SIMPLIFIED_MAP,
    config: { map: mapConfig, localizationRevision: 'rev-330f' },
    localizationRuntime: runtime
  })
  assert.equal(evaluated.result.error, undefined)
  assert.equal(evaluated.result.mapMatch, false)
  assert.ok(evaluated.result.modTextAliases['Players have -10% to all maximum Resistances']?.includes('玩家的所有抗性上限为 -10%'))

  const parsedItem = runtime.parseItem(TICKET_INTL_SIMPLIFIED_MAP, 'rev-330f')
  assert.deepEqual(matchMapRequirements(parsedItem, mapConfig), { isMatch: false, reason: 'blacklist' })

  // 3) 云端 analysisRules 沙箱打包后：在未更新的 v2.13.3 旧版 Python map_term_matches 上仅靠云端热更展开项即可拦截
  const built = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code: built.code, timeoutMs: 1500 })
  assert.deepEqual(sandboxed.matchMapRequirements(parsedItem, mapConfig), { isMatch: false, reason: 'blacklist' })

  const runtimeCfg = buildMapRollingRuntimeConfig({
    serverId: 'international',
    globalShortcuts: { end: 'F4' },
    mapConfig,
    expandMapAffixTerm: (term, targetKind) => sandboxed.expandMapAffixTermForMatching(term, targetKind)
  })
  const expansions = runtimeCfg.mapConfig.match.termExpansions['玩家的所有抗性上限为 #%']
  assert.ok(expansions.includes('玩家的所有抗性上限'))
  assert.ok(expansions.includes('Players have -#% to all maximum Resistances'))
  assert.ok(expansions.includes('玩家的所有抗性上限为 -#%'))

  // 3a) 模拟存量 v2.13.3 客户端旧版 Python map_term_matches（只依赖云端热更下发的 termExpansions）
  const legacyV2133Python = `
import json, re
map_config = json.loads(${JSON.stringify(JSON.stringify(runtimeCfg.mapConfig))})
def map_term_matches(mod, term, aliases=None, _regex_cache={}):
    if aliases:
        return any(map_term_matches(value, term) for value in [mod] + list(aliases))
    if not term:
        return False
    if '#' not in term:
        return term in mod
    if not _regex_cache:
        _regex_cache["range"] = re.compile(r'(\\d+(?:\\.\\d+)?)\\(\\d+(?:\\.\\d+)?\\s*[—–-]\\s*\\d+(?:\\.\\d+)?\\)')
        _regex_cache["num"] = re.compile(r'\\(?\\d+(?:\\.\\d+)?(?:\\s*[—–-]\\s*\\d+(?:\\.\\d+)?)?\\)?')
    def shape(value):
        value = ' '.join(str(value).split())
        value = _regex_cache["range"].sub(r'\\1', value)
        return _regex_cache["num"].sub('#', value)
    return shape(mod) == shape(term)
def expanded_map_terms(term):
    expansions = (map_config.get('match') or {}).get('termExpansions') or {}
    return expansions.get(term) or [term]
def map_rule_matches(mod, term, aliases=None):
    return any(map_term_matches(mod, c, aliases) for c in expanded_map_terms(term))

item = json.loads(${JSON.stringify(JSON.stringify({ explicitMods: parsedItem.explicitMods, modTextAliases: parsedItem.modTextAliases }))})
hit_ticket = any(map_rule_matches(m, '玩家的所有抗性上限为 #%', item['modTextAliases'].get(m)) for m in item['explicitMods'])

# 同步验证繁体中文（无 crossServerMapAffix 词典项）与海图（targetKind=chart）在旧版 Python 仅靠热更也能拦截
tw_exp = json.loads(${JSON.stringify(JSON.stringify(sandboxed.expandMapAffixTermForMatching('玩家 #% 全部最大抗性', 'atlas')))})
chart_exp = json.loads(${JSON.stringify(JSON.stringify(sandboxed.expandMapAffixTermForMatching('玩家的所有抗性上限为 #%', 'chart')))})
heist_tw_exp = json.loads(${JSON.stringify(JSON.stringify(sandboxed.expandMapAffixTermForMatching('每 #% 警戒等級 #% 玩家抗性', 'heist')))})
hit_tw = any(map_term_matches('玩家 -10% 全部最大抗性', c) for c in tw_exp)
hit_chart = any(map_term_matches('玩家的所有抗性上限为 -12%', c) for c in chart_exp)
hit_heist_tw = any(map_term_matches('每 25% 警戒等級 -3% 玩家抗性', c) for c in heist_tw_exp)
print(json.dumps({'hit_ticket': hit_ticket, 'hit_tw': hit_tw, 'hit_chart': hit_chart, 'hit_heist_tw': hit_heist_tw}))
`
  assert.deepEqual(runPythonJson(legacyV2133Python), {
    hit_ticket: true,
    hit_tw: true,
    hit_chart: true,
    hit_heist_tw: true
  })

  // 3b) 验证新版 map_rolling_template.py 原生匹配与统计（即使不提供 termExpansions 也能命中并正确计次）
  const pyHelpers = extractPythonBlock(mapTemplateSource, 'def map_term_matches(', 'def check_map_requirements(')
  const newPyRes = runPythonJson(`
import json
${pyHelpers}
map_config = {'match': {'listPriority': 'blacklist', 'blacklist': ['玩家的所有抗性上限为 #%'], 'whitelist': []}}
item = json.loads(${JSON.stringify(JSON.stringify({ explicitMods: parsedItem.explicitMods, modTextAliases: parsedItem.modTextAliases }))})
print(json.dumps({
  'passed': evaluate_map_requirements(item)['passed'],
  'reason': evaluate_map_requirements(item)['reason'],
  'stats': count_affix_stats(item)[0]
}, ensure_ascii=False))
`)
  assert.deepEqual(newPyRes, {
    passed: false,
    reason: 'blacklist',
    stats: { '玩家的所有抗性上限为 #%': 1 }
  })
})

test('无符号 # 模板兼容正负数值与范围注释，显式 +# / -# 模板严格保持符号约束（JS 与 Python 一致）', () => {
  const cases = [
    // 无符号 # 兼容负值、正值、区间、Alt 区间注释、繁体与双占位符
    ['玩家的所有抗性上限为 -10%', '玩家的所有抗性上限为 #%', true],
    ['玩家的所有抗性上限为 (-12—-9)%', '玩家的所有抗性上限为 #%', true],
    ['玩家的所有抗性上限为 -10(-12—-9)%', '玩家的所有抗性上限为 #%', true],
    ['玩家 -10% 全部最大抗性', '玩家 #% 全部最大抗性', true],
    ['+25% 怪物的混沌抗性', '#% 怪物的混沌抗性', true],
    ['+(41—45)% 怪物暴击伤害加成', '#% 怪物暴击伤害加成', true],
    ['玩家阻挡被压制的法术伤害量 -20%', '玩家阻挡被压制的法术伤害量 #%', true],
    ['怪物的暴击球上限 +1', '怪物的暴击球上限 #', true],
    ['每 25% 警报等级使玩家的抗性上限 -4%', '每 #% 警报等级使玩家的抗性上限 #%', true],
    // 显式符号占位符严格区分正负
    ['Monsters have +45(30—45)% to Fire Resistance', 'Monsters have +#% to Fire Resistance', true],
    ['Monsters have -45% to Fire Resistance', 'Monsters have +#% to Fire Resistance', false],
    ['Monsters have +45% to Fire Resistance', 'Monsters have -#% to Fire Resistance', false],
    ['Players have -10(-12—-9)% to all maximum Resistances', 'Players have -#% to all maximum Resistances', true],
    ['Players have (-12—-9)% to all maximum Resistances', 'Players have -#% to all maximum Resistances', true],
    ['Players have +10% to all maximum Resistances', 'Players have -#% to all maximum Resistances', false]
  ]

  for (const [mod, term, expected] of cases) {
    assert.equal(matchMapTerm(mod, term), expected, `JS matchMapTerm(${JSON.stringify(mod)}, ${JSON.stringify(term)})`)
  }

  const pyHelpers = extractPythonBlock(mapTemplateSource, 'def map_term_matches(', 'def check_map_requirements(')
  const pyMatches = runPythonJson(`
import json
${pyHelpers}
cases = json.loads(${JSON.stringify(JSON.stringify(cases))})
print(json.dumps([map_term_matches(mod, term) for mod, term, _ in cases]))
`)
  assert.deepEqual(pyMatches, cases.map(([, , expected]) => expected))

  // 显式 +# 不得被展开出 -#，固定数值词条不得被放宽为 #
  assert.equal(expandMapAffixTermForMatching('Monsters have +#% to Fire Resistance', 'atlas').some(t => t.includes('-#')), false)
  assert.equal(findCanonicalMapAffixId('Monsters fire 2 additional Projectiles', 'atlas'), '')
})

test('全量 atlas / heist 带符号词缀的无符号中文模板均能解析 canonicalId 并命中，国际服概率计算口径一致', () => {
  for (const kind of ['atlas', 'heist']) {
    for (const row of crossServerMapAffixData[kind]) {
      const variants = [...new Set([row.cnExample, row.cnUberExample, ...(row.cnVariants || [])].filter(Boolean))]
      for (const variant of variants) {
        const concrete = variant.replace(/\((-?\d+(?:\.\d+)?)\s*[—–-]\s*(-?\d+(?:\.\d+)?)\)/g, '$1')
        const unsignedTemplate = concrete.replace(/[+-]?\d+(?:\.\d+)?/g, '#')
        if (unsignedTemplate.includes('#')) {
          assert.equal(findCanonicalMapAffixId(unsignedTemplate, kind), row.id, `${kind} ${row.id}: ${unsignedTemplate}`)
        }
        const expanded = expandMapAffixTermForMatching(unsignedTemplate, kind)
        assert.ok(
          expanded.some(term => matchMapTerm(concrete, term)),
          `${kind} ${row.id}: ${unsignedTemplate} 应命中 ${concrete}`
        )
      }
    }
  }

  // 国际服可行性/概率面板：选入简体无符号模板「玩家的所有抗性上限为 #%」与英文「Players have -#% to all maximum Resistances」结果完全一致
  const enResult = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlFeasibilityCatalog,
    referenceTier: 'top',
    profile: { match: { blacklist: ['Players have -#% to all maximum Resistances'] } }
  })
  const cnTemplateResult = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlFeasibilityCatalog,
    referenceTier: 'top',
    profile: { match: { blacklist: ['玩家的所有抗性上限为 #%'] } }
  })
  assert.equal(cnTemplateResult.overall.passProbability, enResult.overall.passProbability)
  assert.equal(cnTemplateResult.overall.passProbability < 1, true)
})

test('P1 回归：真实词典词条的显式反符号模板绝不折叠到反符号词缀（JS / localizedCatalog / Python / mapFeasibility 全链路）', () => {
  // 1) 同符号显式模板正常解析，反符号显式模板全部拒绝（含混合占位符与无符号位强加正号）
  assert.equal(findCanonicalMapAffixId('Players have -#% to all maximum Resistances', 'atlas'), 'atlas:63e2abf18a0ad3ae')
  assert.equal(findCanonicalMapAffixId('玩家的所有抗性上限为 -#%', 'atlas'), 'atlas:63e2abf18a0ad3ae')
  assert.equal(findCanonicalMapAffixId('+#% Monster Chaos Resistance', 'atlas'), 'atlas:fea0a5ddc2f8a26d')
  assert.equal(findCanonicalMapAffixId('+#% 怪物的混沌抗性', 'atlas'), 'atlas:fea0a5ddc2f8a26d')
  assert.equal(findCanonicalMapAffixId('每 25% 警报等级使玩家的抗性上限 -#%', 'heist'), 'heist:6871fac7bd2cac12')
  assert.equal(findCanonicalMapAffixId('每 #% 警报等级使玩家的抗性上限 -#%', 'heist'), 'heist:6871fac7bd2cac12')

  const localizedCatalog = new Map([
    [
      'Players have -#% to all maximum Resistances',
      {
        displayText: '玩家的所有抗性上限为 #%',
        aliases: ['玩家 #% 全部最大抗性', '玩家 -10% 全部最大抗性']
      }
    ],
    [
      '+#% Monster Chaos Resistance',
      {
        displayText: '#% 怪物的混沌抗性',
        aliases: ['+25% 怪物的混沌抗性']
      }
    ]
  ])

  // localizedCatalog 无符号繁体正常命中，但显式反符号必须被拒绝
  assert.equal(findCanonicalMapAffixId('玩家 #% 全部最大抗性', 'atlas', localizedCatalog), 'atlas:63e2abf18a0ad3ae')
  assert.equal(findCanonicalMapAffixId('玩家 -#% 全部最大抗性', 'atlas', localizedCatalog), 'atlas:63e2abf18a0ad3ae')

  const oppositeAtlasTerms = [
    'Players have +#% to all maximum Resistances',
    '玩家的所有抗性上限为 +#%',
    '玩家 +#% 全部最大抗性',
    '-#% Monster Chaos Resistance',
    '-#% 怪物的混沌抗性'
  ]
  for (const term of oppositeAtlasTerms) {
    assert.equal(findCanonicalMapAffixId(term, 'atlas'), '', `atlas 直接索引不得命中反符号: ${term}`)
    assert.equal(findCanonicalMapAffixId(term, 'atlas', localizedCatalog), '', `atlas localizedCatalog 不得命中反符号: ${term}`)
    assert.deepEqual(expandMapAffixTermForMatching(term, 'atlas'), [term], `反符号显式模板不得展开: ${term}`)
  }

  const oppositeHeistTerms = [
    '每 25% 警报等级使玩家的抗性上限 +#%',
    '每 #% 警报等级使玩家的抗性上限 +#%',
    '每 +25% 警报等级使玩家的抗性上限 -#%',
    '+#% maximum Player Resistances per #% Alert Level'
  ]
  for (const term of oppositeHeistTerms) {
    assert.equal(findCanonicalMapAffixId(term, 'heist'), '', `heist 不得命中反符号: ${term}`)
  }

  // 2) JS matchMapRequirements：含 -10% 抗性上限与 +25% 怪物混沌抗性的地图，不被显式反符号黑名单误拦截
  const atlasItem = {
    category: '异界地图',
    explicitMods: [
      'Players have -10% to all maximum Resistances',
      '+25% Monster Chaos Resistance'
    ],
    modTextAliases: {
      'Players have -10% to all maximum Resistances': ['玩家的所有抗性上限为 -10%', '玩家 -10% 全部最大抗性'],
      '+25% Monster Chaos Resistance': ['+25% 怪物的混沌抗性']
    }
  }
  for (const term of oppositeAtlasTerms) {
    const res = matchMapRequirements(atlasItem, {
      targetKind: 'atlas',
      match: { listPriority: 'blacklist', blacklist: [term], whitelist: [] }
    })
    assert.equal(res.isMatch, true, `JS matchMapRequirements 不得被反符号黑名单误拦: ${term}`)
  }

  const heistItem = {
    category: '契约',
    explicitMods: ['-4% maximum Player Resistances per 25% Alert Level'],
    modTextAliases: {
      '-4% maximum Player Resistances per 25% Alert Level': ['每 25% 警报等级使玩家的抗性上限 -4%']
    }
  }
  for (const term of oppositeHeistTerms) {
    const res = matchMapRequirements(heistItem, {
      targetKind: 'heist',
      match: { listPriority: 'blacklist', blacklist: [term], whitelist: [] }
    })
    assert.equal(res.isMatch, true, `JS heist matchMapRequirements 不得被反符号黑名单误拦: ${term}`)
  }

  // 3) Python map_rolling_template.py（含 buildMapRollingRuntimeConfig 下发的 termExpansions）不得误拦截
  const runtimeCfg = buildMapRollingRuntimeConfig({
    serverId: 'international',
    globalShortcuts: { end: 'F4' },
    mapConfig: {
      targetKind: 'atlas',
      match: {
        listPriority: 'blacklist',
        blacklist: oppositeAtlasTerms,
        whitelist: []
      }
    }
  })
  const pyHelpers = extractPythonBlock(mapTemplateSource, 'def map_term_matches(', 'def check_map_requirements(')
  const pyRes = runPythonJson(`
import json
${pyHelpers}
map_config = json.loads(${JSON.stringify(JSON.stringify(runtimeCfg.mapConfig))})
item = json.loads(${JSON.stringify(JSON.stringify(atlasItem))})
print(json.dumps({
  'passed': check_map_mods(item),
  'bl': has_map_blacklist_match(item),
  'stats': count_affix_stats(item)[0]
}, ensure_ascii=False))
`)
  assert.deepEqual(pyRes, { passed: true, bl: false, stats: {} })

  // 4) 前端 mapFeasibility.js：显式反符号黑名单不得错误拉低通过概率
  for (const term of ['Players have +#% to all maximum Resistances', '玩家的所有抗性上限为 +#%', '-#% Monster Chaos Resistance', '-#% 怪物的混沌抗性']) {
    const feas = analyzeMapStatDistributions({
      kind: 'atlas',
      serverId: 'international',
      catalog: intlFeasibilityCatalog,
      referenceTier: 'top',
      profile: { match: { blacklist: [term] } }
    })
    assert.equal(feas.overall.passProbability, 1, `mapFeasibility 不得被反符号黑名单拉低概率: ${term}`)
  }

  // 5) 全库 23 条真实带符号词缀（atlas + heist）：逐条将 [+-]# 取反后均 0 泄露
  const flipSign = value => value.replace(/([+-])#/g, (_, sign) => (sign === '+' ? '-#' : '+#'))
  let checkedSignedRows = 0
  for (const kind of ['atlas', 'heist']) {
    for (const row of crossServerMapAffixData[kind]) {
      const samples = [...new Set([row.en, row.enPattern, row.cnExample, row.cnUberExample, ...(row.cnVariants || [])].filter(Boolean))]
      let hasSigned = false
      for (const sample of samples) {
        const concrete = sample.replace(/\((-?\d+(?:\.\d+)?)\s*[—–-]\s*(-?\d+(?:\.\d+)?)\)/g, '$1')
        const signedTpl = concrete
          .replace(/\(-(\d+(?:\.\d+)?)\s*[—–-]\s*-(\d+(?:\.\d+)?)\)/g, '-#')
          .replace(/\(\+(\d+(?:\.\d+)?)\s*[—–-]\s*\+(\d+(?:\.\d+)?)\)/g, '+#')
          .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
        if (!/[+-]#/.test(signedTpl)) continue
        hasSigned = true
        const flipped = flipSign(signedTpl)
        assert.equal(findCanonicalMapAffixId(flipped, kind), '', `${kind} ${row.id} 取反不得命中: ${flipped}`)
        const flippedExpanded = expandMapAffixTermForMatching(flipped, kind)
        assert.equal(
          flippedExpanded.some(candidate => matchMapTerm(concrete, candidate)),
          false,
          `${kind} ${row.id} 取反展开不得匹配 ${concrete}`
        )
      }
      if (hasSigned) checkedSignedRows += 1
    }
  }
  assert.equal(checkedSignedRows, 23)
})
