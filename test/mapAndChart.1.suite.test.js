import _m0_test from 'node:test'
import _m0_assert from 'node:assert/strict'
import { BORDER_EDGE_IDS as _m0_BORDER_EDGE_IDS, DEFAULT_EDGE_OFFSET_RATIO as _m0_DEFAULT_EDGE_OFFSET_RATIO, computeBorderEdgeTargets as _m0_computeBorderEdgeTargets } from '../shared/chartEdgeGeometry.js'
import _m1_test from 'node:test'
import _m1_assert from 'node:assert/strict'
import { BORDER_CHART_MODS as _m1_BORDER_CHART_MODS } from '../shared/chartModsData.js'
import { parseCopiedChartFragment as _m1_parseCopiedChartFragment } from '../electron/modules/priceCheck/chartRegions.js'
import { UNVEILED_TEXT as _m1_UNVEILED_TEXT, catalogLineKey as _m1_catalogLineKey, matchBorderMods as _m1_matchBorderMods, matchFragmentMods as _m1_matchFragmentMods, normalizeChartModText as _m1_normalizeChartModText, textSimilarity as _m1_textSimilarity } from '../shared/chartModMatcher.js'
import _m2_test from 'node:test'
import _m2_assert from 'node:assert/strict'
import { fragmentModTooltipLines as _m2_fragmentModTooltipLines, formatBorderProbeFeedback as _m2_formatBorderProbeFeedback } from '../src/utils/chartModPresentation.js'
import _m3_test from 'node:test'
import _m3_assert from 'node:assert/strict'
import { BORDER_CHART_MODS as _m3_BORDER_CHART_MODS, FRAGMENT_CHART_MODS as _m3_FRAGMENT_CHART_MODS } from '../shared/chartModsData.js'
import _m4_test from 'node:test'
import _m4_assert from 'node:assert/strict'
import { readFileSync as _m4_readFileSync } from 'node:fs'
import { parseItemInfo as _m4_parseItemInfo } from '../electron/modules/item/parser.js'
import { matchMapRequirements as _m4_matchMapRequirements } from '../electron/modules/item/matcher.js'
import { CHART_FORMAT_EXAMPLES as _m4_CHART_FORMAT_EXAMPLES } from '../test-support/supportedItemFormats.js'
import _m5_test from 'node:test'
import _m5_assert from 'node:assert/strict'
import { readFileSync as _m5_readFileSync } from 'node:fs'
import { createHash as _m5_createHash } from 'node:crypto'
import { LocalizationRuntime as _m5_LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { createLocalizationDictionary as _m5_createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { matchMapRequirements as _m5_matchMapRequirements } from '../electron/modules/item/matcher.js'
import _m6_test from 'node:test'
import _m6_assert from 'node:assert/strict'
import { readFileSync as _m6_readFileSync } from 'node:fs'
import { analyzeMapFeasibility as _m6_analyzeMapFeasibility, expandDescription as _m6_expandDescription, normalizeConditions as _m6_normalizeConditions } from '../src/domains/map/mapFeasibility.js'
import { createFeasibilityRunner as _m6_createFeasibilityRunner } from '../src/domains/map/mapFeasibilityRunner.js'
import { parseModsView as _m6_parseModsView, joinChartRows as _m6_joinChartRows } from '../scripts/generateMapFeasibilityData.js'
import _m7_test from 'node:test'
import _m7_assert from 'node:assert/strict'
import { cleanMigratedChartConfig as _m7_cleanMigratedChartConfig, cleanMigratedHeistConfig as _m7_cleanMigratedHeistConfig, cleanMigratedMapConfig as _m7_cleanMigratedMapConfig, createDefaultChartConfig as _m7_createDefaultChartConfig, createDefaultMapConfig as _m7_createDefaultMapConfig, getActiveMapRollingConfig as _m7_getActiveMapRollingConfig, HEIST_BASE_STATS as _m7_HEIST_BASE_STATS, INTERNATIONAL_HEIST_BASE_STATS as _m7_INTERNATIONAL_HEIST_BASE_STATS } from '../src/utils/mapPresetMigration.js'
import _m8_test from 'node:test'
import _m8_assert from 'node:assert/strict'
import { expressionMatches as _m8_expressionMatches, hasMinimumHanFragment as _m8_hasMinimumHanFragment } from '../src/domains/regex/compactExpression.js'
import { createDefaultMapRegexConfig as _m8_createDefaultMapRegexConfig, generateMapPriceExpression as _m8_generateMapPriceExpression, generateMapRegex as _m8_generateMapRegex, MAP_COMPACT_EXPRESSIONS as _m8_MAP_COMPACT_EXPRESSIONS, MAP_REGEX_AFFIXES as _m8_MAP_REGEX_AFFIXES, MAP_REGEX_CORPUS as _m8_MAP_REGEX_CORPUS, numericAtLeastPattern as _m8_numericAtLeastPattern, numericRangePattern as _m8_numericRangePattern, validateMapPriceRange as _m8_validateMapPriceRange } from '../src/domains/regex/mapRegex.js'
import _m9_test from 'node:test'
import _m9_assert from 'node:assert/strict'
import { mkdtemp as _m9_mkdtemp, writeFile as _m9_writeFile, appendFile as _m9_appendFile, rename as _m9_rename, rm as _m9_rm } from 'node:fs/promises'
import _m9_path from 'node:path'
import _m9_os from 'node:os'
import { ClientEventsService as _m9_ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { ClientEventSettingsRepository as _m9_ClientEventSettingsRepository } from '../electron/modules/clientEvents/settingsRepository.js'
import { MapTrackerService as _m9_MapTrackerService } from '../electron/modules/mapTracker/service.js'
import { MapTrackerRepository as _m9_MapTrackerRepository } from '../electron/modules/mapTracker/repository.js'
import { detectClientProcessSessions as _m9_detectClientProcessSessions } from '../electron/modules/clientEvents/processDetection.js'
import { parseClientLogLine as _m9_parseClientLogLine } from '../electron/modules/clientEvents/parser.js'
import { normalizeMapTrackerSettings as _m9_normalizeMapTrackerSettings, createMapRun as _m9_createMapRun } from '../electron/modules/mapTracker/model.js'
import _m10_test from 'node:test'
import _m10_assert from 'node:assert/strict'
import { buildDashboardSummary as _m10_buildDashboardSummary, mergeDashboardRuns as _m10_mergeDashboardRuns } from '../shared/mapTrackerDashboard.js'
import _m11_test from 'node:test'
import _m11_assert from 'node:assert/strict'
import { readFileSync as _m11_readFileSync } from 'node:fs'
import { parse as _m11_parse, compileScript as _m11_compileScript } from '@vue/compiler-sfc'
import * as _m11_Vue from 'vue'
import { mapLabel as _m11_mapLabel } from '../shared/mapTrackerLabels.js'
import { buildDashboardSummary as _m11_buildDashboardSummary } from '../shared/mapTrackerDashboard.js'
import _m12_test from 'node:test'
import _m12_assert from 'node:assert/strict'
import { readFileSync as _m12_readFileSync } from 'node:fs'
import { mapLabel as _m12_mapLabel } from '../shared/mapTrackerLabels.js'
import { parseClientLogLine as _m12_parseClientLogLine } from '../electron/modules/clientEvents/parser.js'
import _m13_test from 'node:test'
import _m13_assert from 'node:assert/strict'
import { mkdtemp as _m13_mkdtemp, mkdir as _m13_mkdir, writeFile as _m13_writeFile, readFile as _m13_readFile, rm as _m13_rm } from 'node:fs/promises'
import _m13_os from 'node:os'
import _m13_path from 'node:path'
import { classifyArea as _m13_classifyArea, normalizeMapName as _m13_normalizeMapName } from '../shared/mapTrackerAreaCatalog.js'
import { MapTrackerRepository as _m13_MapTrackerRepository } from '../electron/modules/mapTracker/repository.js'
import { buildDashboardSummary as _m13_buildDashboardSummary } from '../shared/mapTrackerDashboard.js'
import { mapLabel as _m13_mapLabel } from '../shared/mapTrackerLabels.js'

// === Merged from chartEdgeGeometry.test.js ===
await (async () => {
  const test = _m0_test
  const assert = _m0_assert
  const BORDER_EDGE_IDS = _m0_BORDER_EDGE_IDS
  const DEFAULT_EDGE_OFFSET_RATIO = _m0_DEFAULT_EDGE_OFFSET_RATIO
  const computeBorderEdgeTargets = _m0_computeBorderEdgeTargets
const REGION = { left: 100, top: 200, right: 925, bottom: 1028 }
const CLOCKWISE_EDGE_IDS = [
  'N0', 'N1', 'N2',
  'E0', 'E1', 'E2',
  'S2', 'S1', 'S0',
  'W2', 'W1', 'W0'
]

test('从 N0 开始返回连续顺时针的 12 段外边缘', () => {
  const edges = computeBorderEdgeTargets(REGION)
  const ids = edges.map(edge => edge.id)
  assert.deepEqual(ids, CLOCKWISE_EDGE_IDS)
  assert.equal(edges.length, 12)
  assert.deepEqual([...new Set(ids)].sort(), [...BORDER_EDGE_IDS].sort())
})

test('南边从右向左且西边从下向上完成顺时针后半圈', () => {
  const edges = computeBorderEdgeTargets(REGION)
  const south = edges.filter(edge => edge.direction === 'south')
  const west = edges.filter(edge => edge.direction === 'west')

  assert.deepEqual(south.map(edge => edge.id), ['S2', 'S1', 'S0'])
  assert.ok(south[0].x > south[1].x && south[1].x > south[2].x)
  assert.deepEqual(west.map(edge => edge.id), ['W2', 'W1', 'W0'])
  assert.ok(west[0].y > west[1].y && west[1].y > west[2].y)
})

test('825×828 标定区域沿对应方向外移 6% 后仍为 50 像素', () => {
  const edges = computeBorderEdgeTargets(REGION)
  const north = edges.filter(edge => edge.direction === 'north')
  const south = edges.filter(edge => edge.direction === 'south')
  const west = edges.filter(edge => edge.direction === 'west')
  const east = edges.filter(edge => edge.direction === 'east')

  assert.equal(DEFAULT_EDGE_OFFSET_RATIO, 0.06)
  assert.deepEqual(north.map(edge => edge.y), [150, 150, 150])
  assert.deepEqual(south.map(edge => edge.y), [1078, 1078, 1078])
  assert.deepEqual(west.map(edge => edge.x), [50, 50, 50])
  assert.deepEqual(east.map(edge => edge.x), [975, 975, 975])
})

test('不同海图区尺寸按宽高的 6% 缩放热点', () => {
  const cases = [
    { width: 550, height: 552, offsetX: 33, offsetY: 33 },
    { width: 688, height: 690, offsetX: 41, offsetY: 41 },
    { width: 1100, height: 1104, offsetX: 66, offsetY: 66 }
  ]
  for (const entry of cases) {
    const region = { left: 200, top: 300, right: 200 + entry.width, bottom: 300 + entry.height }
    const edges = computeBorderEdgeTargets(region)
    assert.equal(edges.find(edge => edge.id === 'N0').y, region.top - entry.offsetY)
    assert.equal(edges.find(edge => edge.id === 'S0').y, region.bottom + entry.offsetY)
    assert.equal(edges.find(edge => edge.id === 'W0').x, region.left - entry.offsetX)
    assert.equal(edges.find(edge => edge.id === 'E0').x, region.right + entry.offsetX)
  }
})

test('非正方形区域分别按宽度和高度计算横纵偏移', () => {
  const region = { left: 100, top: 200, right: 1100, bottom: 700 }
  const edges = computeBorderEdgeTargets(region)
  assert.equal(edges.find(edge => edge.id === 'N0').y, 170)
  assert.equal(edges.find(edge => edge.id === 'S0').y, 730)
  assert.equal(edges.find(edge => edge.id === 'W0').x, 40)
  assert.equal(edges.find(edge => edge.id === 'E0').x, 1160)
})

test('超出包含负坐标的显示器边界时钳制到屏幕内', () => {
  const screenBounds = { x: -1000, y: 0, width: 1000, height: 800 }
  const region = { left: -990, top: 10, right: -90, bottom: 790 }
  const edges = computeBorderEdgeTargets(region, screenBounds)
  for (const edge of edges) {
    assert.ok(edge.x >= -1000 && edge.x < 0, `${edge.id} x 越界: ${edge.x}`)
    assert.ok(edge.y >= 0 && edge.y < 800, `${edge.id} y 越界: ${edge.y}`)
  }
  assert.equal(edges.find(edge => edge.id === 'N0').y, 0)
  assert.equal(edges.find(edge => edge.id === 'S0').y, 799)
  assert.equal(edges.find(edge => edge.id === 'W0').x, -1000)
  assert.equal(edges.find(edge => edge.id === 'E0').x, -36)
})

test('无效区域返回空数组', () => {
  assert.deepEqual(computeBorderEdgeTargets(null), [])
  assert.deepEqual(computeBorderEdgeTargets({ left: 10, top: 10, right: 10, bottom: 20 }), [])
})

test('自定义偏移比例生效', () => {
  const edges = computeBorderEdgeTargets(REGION, null, 0.1)
  assert.equal(edges.find(edge => edge.id === 'N0').y, 117)
  assert.equal(edges.find(edge => edge.id === 'W0').x, 17)
})
})()

// === Merged from chartModMatcher.test.js ===
await (async () => {
  const test = _m1_test
  const assert = _m1_assert
  const BORDER_CHART_MODS = _m1_BORDER_CHART_MODS
  const parseCopiedChartFragment = _m1_parseCopiedChartFragment
  const UNVEILED_TEXT = _m1_UNVEILED_TEXT
  const catalogLineKey = _m1_catalogLineKey
  const matchBorderMods = _m1_matchBorderMods
  const matchFragmentMods = _m1_matchFragmentMods
  const normalizeChartModText = _m1_normalizeChartModText
  const textSimilarity = _m1_textSimilarity
test('规范化:全角转半角、去空白、范围与数字占位', () => {
  assert.equal(normalizeChartModText('怪物生命总增 (46—60)%'), '怪物生命总增#%')
  assert.equal(normalizeChartModText('相邻区域中找到的物品数量提高 ５５%'), '相邻区域中找到的物品数量提高#%')
  assert.equal(normalizeChartModText('怪物可以发射 2 个额外投射物'), '怪物可以发射#个额外投射物')
})

test('规范化:当前掷值紧邻范围时折叠为单个范围占位', () => {
  for (const text of ['3(2-4)', '37 (26—40)%', '３（２－４）', '+37(26-40)%']) {
    assert.equal(normalizeChartModText(text), text.includes('%') ? '#%' : '#', text)
  }
  assert.equal(catalogLineKey('相邻区域包含 3(2-4) 个怪物'), '相邻区域包含#个怪物')
  assert.equal(normalizeChartModText('2 秒内出现 3 个怪物'), '#秒内出现#个怪物')
})

const rareChartWithRolledRanges = `物品类别: 海图
稀 有 度: 稀有
深水 跋涉
珊瑚密林海图
------
海底林地
区域等级: 83
物品数量: +110% (augmented)
怪物群大小: +18% (augmented)
亡者硫磺: +45% (augmented)
----------------------
需求:
等级: 66
------
物品等级: 83

{ 基底属性 }
相邻区域包含 3(2-4) 个额外被囚禁的怪物
-----------------------
海图形状：直线

{ 前缀属性 "抗性的" (等阶：1) — 元素, 混沌, 抗性 }
+37(26-40)% 怪物的混沌抗性
+26(26-40)% 怪物的元素抗性
{ 前缀属性 "装甲的" (等阶：1) — 物理 }
怪物的物理减伤提高 31(21-35)%
{ 前缀属性 "野蛮人的" (等阶：1) — 伤害 }
怪物伤害提高 33(26-35)%
此区域中找到的亡者硫磺提高 45%
{ 后缀属性 "巨人之" (等阶：1) }
怪物效果区域的扩大 58(46-60)%
--------------------
将此物品带给瓦莱丽，登上君临号，为该区域绘制海图。
出售获得通货:非绑定`

test('碎片匹配:完整稀有海图的实际值范围命中正确类型和词缀档位', () => {
  const parsed = parseCopiedChartFragment(rareChartWithRolledRanges)
  const result = matchFragmentMods(rareChartWithRolledRanges.split(/\r?\n/))
  assert.deepEqual([parsed.isChart, parsed.type, parsed.shapeLabel], [true, 'straight', '直线'])
  assert.equal(result.status, 'matched')
  assert.equal(result.mod.tier, 46)
  assert.deepEqual(result.mod.lines, ['相邻区域包含 (2—4) 个额外被囚禁的怪物'])
})

test('碎片匹配:数值范围样例命中正确档位', () => {
  const result = matchFragmentMods([
    '怪物生命总增 51%',
    '相邻区域中找到的物品数量提高 55%'
  ])
  assert.equal(result.status, 'matched')
  assert.equal(result.mod.tier, 83)
  assert.equal(result.mod.affixType, 'prefix')
})

test('碎片匹配:低档位由固定奖励值区分', () => {
  const result = matchFragmentMods([
    '怪物生命总增 25%',
    '相邻区域中找到的物品数量提高 32%'
  ])
  assert.equal(result.status, 'matched')
  assert.equal(result.mod.tier, 68)
})

test('碎片匹配:未测绘文本标记未揭示', () => {
  const result = matchFragmentMods([
    '海图碎片',
    '--------',
    UNVEILED_TEXT
  ])
  assert.equal(result.status, 'unveiled')
})

test('碎片匹配:无关文本标记未知', () => {
  const result = matchFragmentMods(['这是一段与词缀无关的文字'])
  assert.equal(result.status, 'unknown')
})

test('碎片匹配:多行词缀组命中行数多的条目', () => {
  const result = matchFragmentMods([
    '怪物生命总增 15%',
    '怪物免疫晕眩',
    '相邻区域中找到的物品数量提高 25%'
  ])
  assert.equal(result.status, 'matched')
  assert.equal(result.mod.lines.includes('怪物免疫晕眩'), true)
})

test('碎片匹配:单行相邻区域词缀精确命中', () => {
  const result = matchFragmentMods(['相邻区域包含 5 个额外保险箱'])
  assert.equal(result.status, 'matched')
  assert.equal(result.mod.tier, 68)
})

test('边框匹配:精确文本命中', () => {
  const result = matchBorderMods(['相邻区域的怪物群规模提高 32%'])
  assert.equal(result.status, 'matched')
  assert.deepEqual(result.mod.lines, ['相邻区域的怪物群规模提高 32%'])
})

test('边框匹配:OCR 噪声下模糊匹配', () => {
  const result = matchBorderMods(['相邻区域的怪物群规模提高 32% '.replace('规模', '规摸')])
  assert.equal(result.status, 'matched')
  assert.equal(result.confidence > 0.8, true)
})

test('边框匹配:复合词缀要求全部目录行并用第二行消歧', () => {
  for (const reward of [120, 180]) {
    const result = matchBorderMods([
      '相邻区域中找到的物品数量按每条连接降低 50%',
      `相邻区域中找到的物品数量提高 ${reward}%`
    ])
    assert.equal(result.status, 'matched', String(reward))
    assert.deepEqual(result.mod.lines, [
      '相邻区域中找到的物品数量按每条连接降低 50%',
      `相邻区域中找到的物品数量提高 ${reward}%`
    ])
  }

  const sharedLine = matchBorderMods(['相邻区域中找到的物品数量按每条连接降低 50%'])
  assert.equal(sharedLine.status, 'unknown')
})

test('边框匹配:完整目录文本被仓库等级文字粘连时唯一包含命中', () => {
  const cases = [
    ['相邻区域包含8 个额外的海兽群：83', '相邻区域包含 8 个额外的海兽群'],
    ['相邻区域的怪物群规模提高 32%L:83', '相邻区域的怪物群规模提高 32%'],
    ['悬停于航海探险规划板的方格上可查看相关区域词缀相邻区域的词缀数值提高60%', '相邻区域的词缀数值提高 60%']
  ]

  for (const [ocrText, expectedLine] of cases) {
    const result = matchBorderMods([ocrText])
    assert.equal(result.status, 'matched', ocrText)
    assert.deepEqual(result.mod.lines, [expectedLine])
    assert.equal(result.confidence, 0.95)
  }
})

test('边框匹配:多条完整目录文本粘在同一行时不提前包含匹配', () => {
  const result = matchBorderMods([
    '相邻区域的怪物群规模提高32%相邻区域的词缀数值提高60%L:83'
  ])
  assert.notEqual(result.confidence, 0.95)
  assert.equal(result.status, 'unknown')
})

test('边框目录:65 条词缀的不同文本之间不存在规范化包含歧义', () => {
  assert.equal(BORDER_CHART_MODS.length, 65)
  const catalogLines = BORDER_CHART_MODS.flatMap((mod, modIndex) =>
    mod.lines.map(line => ({ modIndex, line, key: catalogLineKey(line) })))
  for (const left of catalogLines) {
    for (const right of catalogLines) {
      if (left.modIndex === right.modIndex) continue
      // 两条复合词缀共享“每条连接降低 50%”首行，完整相同不属于包含匹配的唯一候选。
      if (left.key === right.key) continue
      assert.equal(left.key.includes(right.key), false, `${left.line} 包含 ${right.line}`)
    }
  }
})

test('边框匹配:目标词缀被 OCR 拆为多段时按阅读顺序合并命中', () => {
  const cases = [
    { lines: ['相邻区域包含', '8个额外的海兽群'], expected: '相邻区域包含 8 个额外的海兽群' },
    { lines: ['相邻区域的词缀数值提高', '60%。'], expected: '相邻区域的词缀数值提高 60%' },
    { lines: ['相邻区域的怪物群规模提高', '32%'], expected: '相邻区域的怪物群规模提高 32%' },
    { lines: ['相邻区域的怪物至少为', '魔法'], expected: '相邻区域的怪物至少为魔法' }
  ]
  for (const { lines, expected } of cases) {
    const result = matchBorderMods(lines)
    assert.equal(result.status, 'matched', lines.join('|'))
    assert.deepEqual(result.mod.lines, [expected])
  }
})

test('边框匹配:相邻段拼接不跨越无关 UI 行且不提前命中多目录', () => {
  const unrelated = matchBorderMods(['悬停于航海探险规划板', '相邻区域的词缀数值提高', '60%'])
  assert.equal(unrelated.status, 'matched')
  assert.deepEqual(unrelated.mod.lines, ['相邻区域的词缀数值提高 60%'])

  const segmented = matchBorderMods(['相邻区域包含', '8个额外的海兽群', '悬停于航海探险规划板'])
  assert.equal(segmented.status, 'matched')
  assert.deepEqual(segmented.mod.lines, ['相邻区域包含 8 个额外的海兽群'])
})

test('边框匹配:截断、局部及无关 UI 文本不能绕过原阈值', () => {
  for (const text of [
    '相邻区域的怪物群规模',
    '相邻区域包含8个额外',
    '仓库L:83区域词缀',
    ['相邻区域包含', '8个'],
    ['相邻区域', '无关文字片段']
  ]) {
    const result = matchBorderMods(Array.isArray(text) ? text : [text])
    assert.equal(result.status, 'unknown', JSON.stringify(text))
    assert.notEqual(result.confidence, 0.95)
  }
})

test('边框匹配:低相似度标记未知', () => {
  const result = matchBorderMods(['完全无关的文字内容'])
  assert.equal(result.status, 'unknown')
})

test('边框匹配:空输入标记未知', () => {
  assert.equal(matchBorderMods([]).status, 'unknown')
  assert.equal(matchBorderMods(null).status, 'unknown')
})

test('相似度工具:完全相同为 1,完全不同为 0', () => {
  assert.equal(textSimilarity('abc', 'abc'), 1)
  assert.equal(textSimilarity('abc', ''), 0)
  assert.ok(textSimilarity('相邻区域', '相邻区域') === 1)
})
})()

// === Merged from chartModPresentation.test.js ===
await (async () => {
  const test = _m2_test
  const assert = _m2_assert
  const fragmentModTooltipLines = _m2_fragmentModTooltipLines
  const formatBorderProbeFeedback = _m2_formatBorderProbeFeedback
test('碎片词缀浮层覆盖已匹配、未揭示、未知和缺失数据', () => {
  assert.deepEqual(fragmentModTooltipLines({
    status: 'matched',
    mod: { affixType: 'suffix', tier: 3, lines: ['第一行', '第二行'] }
  }), ['后缀词缀 · 等级 3', '第一行', '第二行'])
  assert.deepEqual(fragmentModTooltipLines({ status: 'unveiled' }), ['词缀：未揭示'])
  assert.deepEqual(fragmentModTooltipLines({ status: 'unknown', rawText: '复制原文\n第二行' }), [
    '词缀：未知', '复制原文', '第二行'
  ])
  assert.deepEqual(fragmentModTooltipLines(null), ['词缀：未知'])
})

test('部分边缘失败反馈保留精确边缘编号', () => {
  const feedback = formatBorderProbeFeedback({
    borderProbe: { attempted: 12, matched: 10, unknown: 2 },
    borderMods: {
      N0: { status: 'unknown' }, N1: { status: 'matched' },
      E2: { status: 'unknown' }
    }
  })
  assert.deepEqual(feedback, {
    partial: true,
    text: '边缘词缀已识别 10/12，未识别 N0、E2'
  })
})
})()

// === Merged from chartModsData.test.js ===
await (async () => {
  const test = _m3_test
  const assert = _m3_assert
  const BORDER_CHART_MODS = _m3_BORDER_CHART_MODS
  const FRAGMENT_CHART_MODS = _m3_FRAGMENT_CHART_MODS
test('碎片词缀目录覆盖 poedb 全部 150 条', () => {
  assert.equal(FRAGMENT_CHART_MODS.length, 150)
})

test('边框词缀目录覆盖 poedb 全部 65 条', () => {
  assert.equal(BORDER_CHART_MODS.length, 65)
})

test('碎片词缀条目保留 poedb 来源标签且描述行非空', () => {
  const affixTypeCounts = {}
  for (const mod of FRAGMENT_CHART_MODS) {
    assert.ok(Number.isFinite(mod.tier), 'tier 必须是数字')
    assert.ok(['prefix', 'suffix', 'legendary', ''].includes(mod.affixType), `来源标签非法: ${mod.affixType}`)
    assert.ok(Array.isArray(mod.lines) && mod.lines.length > 0, '描述行不能为空')
    assert.ok(mod.lines.every(line => typeof line === 'string' && line.trim()), '描述行必须为非空字符串')
    assert.ok(Array.isArray(mod.tags), 'tags 必须是数组')
    affixTypeCounts[mod.affixType] = (affixTypeCounts[mod.affixType] || 0) + 1
  }
  assert.deepEqual(affixTypeCounts, { suffix: 32, prefix: 49, legendary: 1, '': 68 })
})

test('边框词缀条目字段完整,仅 poedb 原文的空描述条目无描述行', () => {
  const emptyOnes = BORDER_CHART_MODS.filter(mod => mod.lines.length === 0)
  // poedb 原文第 60 条边框词缀描述为空,如实转录;其余条目必须非空。
  assert.equal(emptyOnes.length, 1)
  for (const mod of BORDER_CHART_MODS) {
    assert.ok(Number.isFinite(mod.tier), 'tier 必须是数字')
    assert.ok(mod.lines.every(line => typeof line === 'string' && line.trim()), '描述行必须为非空字符串')
    assert.ok(Array.isArray(mod.tags), 'tags 必须是数组')
  }
})

test('目录描述行不包含英文内部标签行', () => {
  const all = [...FRAGMENT_CHART_MODS, ...BORDER_CHART_MODS]
  for (const mod of all) {
    for (const line of mod.lines) {
      assert.ok(!/^[a-z][a-z ]+\[?\d*\]?$/i.test(line.trim()) || /[\u4e00-\u9fff]/.test(line), `英文标签行未被剔除: ${line}`)
    }
  }
})

test('未测绘词缀条目存在且描述正确', () => {
  const unveiled = FRAGMENT_CHART_MODS.filter(mod => mod.lines.includes('航行词缀将在完成测绘后揭示'))
  assert.equal(unveiled.length, 1)
  assert.equal(unveiled[0].tier, 1)
  assert.equal(unveiled[0].affixType, 'legendary')
})
})()

// === Merged from chartRolling.test.js ===
await (async () => {
  const test = _m4_test
  const assert = _m4_assert
  const readFileSync = _m4_readFileSync
  const parseItemInfo = _m4_parseItemInfo
  const matchMapRequirements = _m4_matchMapRequirements
  const CHART_FORMAT_EXAMPLES = _m4_CHART_FORMAT_EXAMPLES
const samples = Object.fromEntries(CHART_FORMAT_EXAMPLES.map(example => [example.id, example.text]))
const stat = (enabled, value) => ({ enabled, value })

test('JavaScript 航海海图匹配器隔离类别并匹配四项数值', () => {
  const chart = parseItemInfo(samples['chart-corrupted'])
  const config = {
    targetKind: 'chart',
    match: {
      blacklist: [], whitelist: [], selectedCount: 2,
      mandatoryStats: { deadmanSulphur: stat(true, 30) },
      optionalStats: { quantity: stat(true, 100), packSize: stat(true, 15) }
    }
  }
  assert.equal(matchMapRequirements(chart, config).isMatch, true)
  assert.equal(matchMapRequirements({ ...chart, category: '地图' }, config).reason, 'category')
  assert.equal(matchMapRequirements(chart, { ...config, targetKind: 'atlas' }).reason, 'category')
})

test('航海海图支持黑白名单优先级切换，白名单命中无视基底与必出词缀', () => {
  const chart = parseItemInfo(samples['chart-identified'])
  const base = {
    targetKind: 'chart',
    match: {
      blacklist: ['中毒'], whitelist: ['闪电伤害'],
      mandatoryStats: { deadmanSulphur: stat(true, 31) }, optionalStats: {}
    }
  }
  // 默认白名单优先：命中白名单时无视黑名单和基底直接通过
  assert.equal(matchMapRequirements(chart, base).reason, 'whitelist')
  // 黑名单优先：同时命中黑名单与白名单时黑名单拦截
  assert.equal(matchMapRequirements(chart, {
    ...base,
    match: { ...base.match, listPriority: 'blacklist' }
  }).reason, 'blacklist')
  // 黑名单优先且未命中黑名单时，命中白名单仍无视基底直接通过
  assert.equal(matchMapRequirements(chart, {
    ...base,
    match: { ...base.match, listPriority: 'blacklist', blacklist: [] }
  }).reason, 'whitelist')
  // 未命中白名单时基底与必出词缀均须满足
  assert.equal(matchMapRequirements(chart, {
    ...base,
    match: { ...base.match, blacklist: [], whitelist: [] }
  }).reason, 'mandatory')
})

test('地图页面仅保留异界地图与契约蓝图 Tab，航海海图迁入过期赛季统一管理', () => {
  const view = readFileSync(new URL('../src/domains/map/MapView.vue', import.meta.url), 'utf8')
  const puzzleView = readFileSync(new URL('../src/domains/puzzle/PuzzleView.vue', import.meta.url), 'utf8')
  const chartTab = readFileSync(new URL('../src/domains/puzzle/ChartRollingTab.vue', import.meta.url), 'utf8')
  const catalog = readFileSync(new URL('../src/features/featureCatalog.js', import.meta.url), 'utf8')
  const dashboard = readFileSync(new URL('../src/domains/dashboard/useDashboard.js', import.meta.url), 'utf8')
  const presetStore = readFileSync(new URL('../src/stores/preset.js', import.meta.url), 'utf8')
  const scriptService = readFileSync(new URL('../src/utils/scriptService.js', import.meta.url), 'utf8')
  assert.match(view, /name:\s*'atlas',\s*label:\s*'异界地图'/)
  assert.doesNotMatch(view, /航海海图|name:\s*'chart'/)
  assert.match(view, /MapRollingHeader/)
  assert.match(view, /MapRollingProfilePanel/)
  assert.match(view, /name:\s*'heist',\s*label:\s*'契约蓝图'/)
  assert.match(puzzleView, /name:\s*'s30-chart-rolling',\s*label:\s*'S30 海图制作'/)
  assert.match(chartTab, /target-kind="chart"/)
  assert.match(chartTab, /startMapRolling\(\{ targetKind: 'chart' \}\)/)
  assert.equal((catalog.match(/label: '过期赛季'/g) || []).length, 1)
  assert.match(dashboard, /契约蓝图/)
  assert.match(dashboard, /activeMapConfig/)
  assert.match(dashboard, /presetStore\.heistPresets/)
  assert.match(presetStore, /const chartPresets = ref/)
  assert.match(presetStore, /const currentChartPresetId = ref/)
  assert.match(presetStore, /const mapRollingKind = ref/)
  assert.match(scriptService, /presetStore\.mapRollingKind/)
  assert.match(scriptService, /presetStore\.currentChartPreset/)
})
})()

// === Merged from internationalHeistLocalization.test.js ===
await (async () => {
  const test = _m5_test
  const assert = _m5_assert
  const readFileSync = _m5_readFileSync
  const createHash = _m5_createHash
  const LocalizationRuntime = _m5_LocalizationRuntime
  const createLocalizationDictionary = _m5_createLocalizationDictionary
  const matchMapRequirements = _m5_matchMapRequirements
// Actual, signature-verified ClientStrings copied into an offline fixture;
// these are never activated or fetched during the test.
const clientStrings=JSON.parse(readFileSync(new URL('./fixtures/heist-client-strings.json',import.meta.url)))
const entry=(id,en,cn,tw=cn,table='baseitemtypes',kind='dat')=>({id,en,cn,tw,table,kind,field:kind==='stat'?'variant:0':'Name',sourceHash:createHash('sha256').update(en).digest('hex')})
const target=entry('Metadata/Items/Heist/HeistFinalObjective29','Golden Matatl Idol',undefined,'黃金麥塔爾神像')
const modifier=entry('heist-life','Monsters have {0}% more Life','怪物生命总增 {0}%','怪物有 {0}% 更多生命','metadata/statdescriptions/map_stat_descriptions.txt','stat')
const entries=[...clientStrings,target,modifier]
const runtime=(source=entries,revision='active')=>new LocalizationRuntime({serverId:'international',entries:()=>source,revision:()=>revision})
const field=(id,locale)=>clientStrings.find(entry=>entry.id===id)[locale]
const render=(id,locale,values)=>field(id,locale).replace(/\{(\d+)\}/g,(_,parameter)=>values[Number(parameter)])
const text=(locale,kind='Contracts',{targetName=locale==='tw'?'黃金麥塔爾神像':'Golden Matatl Idol',job='Lockpicking',npc='"Karst, the Lockpick"'}={})=>{
  const language=locale==='en'?{itemClass:'Item Class',category:kind,rarity:'Rarity',rare:'Rare',quantity:'Item Quantity',itemRarity:'Item Rarity',level:'Item Level'}
    :locale==='cn'?{itemClass:'物品类别',category:kind==='Contracts'?'契约':'蓝图',rarity:'稀有度',rare:'稀有',quantity:'物品数量',itemRarity:'物品稀有度',level:'物品等级'}
      :{itemClass:'物品種類',category:kind==='Contracts'?'契約':'藍圖',rarity:'稀有度',rare:'稀有',quantity:'物品數量',itemRarity:'物品稀有度',level:'物品等級'}
  const metadata=[`${field('ItemDisplayHeistContractLevel',locale)}: 83`,render('ItemDisplayHeistContractObjectiveWithValue',locale,[targetName,'Moderate Value']),
    render('ItemDisplayHeistContractJob',locale,['5',job]),render('ItemDisplayHeistJobRequirement',locale,['3 (unmet)','Deception']),render('ItemDisplayHeistContractNPC',locale,[npc])]
  if(kind==='Blueprints')for(const id of ['ItemDisplayHeistBlueprintWings','ItemDisplayHeistBlueprintEscapeRooms','ItemDisplayHeistBlueprintRewardRooms'])metadata.push(`${field(id,locale)}: 4/4`)
  return [`${language.itemClass}: ${language.category}`,`${language.rarity}: ${language.rare}`,locale==='en'?'Doom Trail':locale==='cn'?'灾厄之途':'災厄之途',kind==='Contracts'?'Contract: Bunker':'Blueprint: Bunker','--------',...metadata,
    `${language.quantity}: +80%`,`${language.itemRarity}: +20%`,`${field('ItemDisplayHeistAlertLevelReduction',locale)}: +30%`,`${field('ItemDisplayHeistLockdownTimeIncrease',locale)}: +40%`,`${field('ItemDisplayHeistMaxReinforcements',locale)}: -25%`,
    '--------',`${language.level}: 83`,'--------','{ Prefix Modifier "Healthy" (Tier: 1) }',locale==='en'?'Monsters have 30% more Life':locale==='cn'?'怪物生命总增 30%':'怪物有 30% 更多生命',
    '--------',field(kind==='Contracts'?'ItemDescriptionHeistContract':'ItemDescriptionHeistBlueprint',locale)].join('\n')
}
const mapConfig={targetKind:'heist',match:{mandatoryStats:{quantity:{enabled:true,value:80},timeBeforeLockdown:{enabled:true,value:40}},requiredMods:['Monsters have #% more Life'],requiredMode:'all',whitelist:[],blacklist:[]}}

test('完整契约/蓝图的实际英文简繁结构和English参数统一，不把目标/要求/揭露信息混入词缀',()=>{
  for(const kind of ['Contracts','Blueprints'])for(const locale of ['en','cn','tw']){
    const source=text(locale,kind),item=runtime().parseItem(source,'active')
    assert.equal(item.category,kind==='Contracts'?'契约':'蓝图',`${kind}/${locale}`)
    assert.equal(item.areaLevel,83)
    assert.deepEqual(item.heistStats,{quantity:80,rarity:20,alertLevelReduction:30,timeBeforeLockdown:40,maximumAliveReinforcements:-25})
    assert.deepEqual(item.explicitMods,['Monsters have 30% more Life'])
    assert.equal(item.modifiers[0].tier,1)
    assert.equal(item.isQuestItem,false)
    assert.equal(matchMapRequirements(item,mapConfig).isMatch,true)
    assert.equal(matchMapRequirements(item,{...mapConfig,match:{...mapConfig.match,blacklist:['more Life']}}).reason,'blacklist')
    assert.equal(item.originalText,source)
    assert.match(item.canonicalText,/Requires Deception \(Level 3 \(unmet\)\)/)
  }
})

test('NPC引号逗号与目标价值字符串保留，额外中文参数只在当前词库精确映射时通过',()=>{
  const known=[entry('fixture-job','Lockpicking','开锁','撬鎖','test-heist-names'),entry('fixture-npc','Karst, the Lockpick','卡斯特，解密者','卡司特，撬鎖者','test-heist-names'),entry('fixture-value','Moderate Value','中等价值','中等價值','test-heist-names')]
  for(const [locale,job,npc]of[['cn','开锁','"卡斯特，解密者"'],['tw','撬鎖','"卡司特，撬鎖者"']]){
    const source=text(locale,'Contracts',{job,npc}).replace('Moderate Value',locale==='cn'?'中等价值':'中等價值')
    const item=runtime([...entries,...known]).parseItem(source,'active')
    assert.match(item.canonicalText,/Requires "Karst, the Lockpick"/)
    assert.match(item.canonicalText,/Golden Matatl Idol \(Moderate Value\)/)
    assert.deepEqual(item.explicitMods,['Monsters have 30% more Life'])
    assert.throws(()=>runtime().parseItem(source,'active'),/未匹配/,'当前资源没有独立Job/NPC译名时不能猜译')
  }
})

test('活动ClientStrings标签进入snapshot，大小写Lockdown字段和实际简繁揭露名可用',()=>{
  const value=runtime().snapshot().structureAliases
  for(const [alias,canonical]of[['赏金目标','Heist Target'],['劫盜目標','Heist Target'],['发现的侧厅','Wings Revealed'],['已揭露側廂','Wings Revealed'],['揭露逃脫路線','Escape Routes Revealed'],['最大生存支援','Maximum Alive Reinforcements'],['Time Before Lockdown','Time before Lockdown']])assert.equal(value[alias],canonical,alias)
  const source=text('cn','Blueprints').replace('封锁前的时间','Time Before Lockdown')
  assert.equal(runtime().parseItem(source,'active').heistStats.timeBeforeLockdown,40)
})

test('legacy ## 仅移除已知结构字段前缀，不豁免未知中文身份或词缀',()=>{
  for(const locale of ['cn','tw']){
    const source=text(locale).replace(locale==='cn'?'物品等级: 83':'物品等級: 83',locale==='cn'?'## 物品等级: 83':'## 物品等級: 83')
    const item=runtime().parseItem(source,'active')
    assert.equal(item.level,83)
    assert.deepEqual(item.explicitMods,['Monsters have 30% more Life'])
    assert.equal(item.originalText,source)
    assert.throws(()=>runtime().parseItem(source+'\n## 未知关键状态: 未知状态','active'),/未匹配/)
    assert.throws(()=>runtime().parseItem(source+'\n## 未知危险词缀','active'),/未匹配/)
  }
})

test('错误稳定ID/en/hash、结构标签歧义、未知目标/Job参数与候选失效都不静默省略',()=>{
  const wings=clientStrings.find(entry=>entry.id==='ItemDisplayHeistBlueprintWings')
  for(const wrong of [{...wings,id:'WrongItemDisplayId',cn:'伪侧厅'}, {...wings,sourceHash:'0'.repeat(64),cn:'伪侧厅'}, {...wings,en:'Other Wings',sourceHash:createHash('sha256').update('Other Wings').digest('hex'),cn:'伪侧厅'}]){
    const source=[...entries.filter(entry=>entry.id!==wings.id),wrong]
    assert.ok(!createLocalizationDictionary(source).aliasesFor('Wings Revealed').includes('伪侧厅'))
    assert.throws(()=>runtime(source).parseItem(text('cn','Blueprints').replace('发现的侧厅','伪侧厅'),'active'),/未匹配/)
  }
  const collision=entries.map(entry=>['ItemDisplayHeistBlueprintWings','ItemDisplayHeistBlueprintEscapeRooms'].includes(entry.id)?{...entry,cn:'重复结构标签'}:entry)
  assert.throws(()=>runtime(collision).parseItem(text('cn','Blueprints').replace('发现的侧厅','重复结构标签'),'active'),/多个候选/)
  assert.throws(()=>runtime().parseItem(text('cn','Contracts',{targetName:'未知目标'}),'active'),/未匹配/)
  assert.throws(()=>runtime().parseItem(text('cn','Contracts',{job:'未知职业'}),'active'),/未匹配/)
  assert.throws(()=>runtime([...entries,entry('target-conflict','Other Idol',undefined,'黃金麥塔爾神像')]).parseItem(text('tw'),'active'),/多个.*候选/)
  assert.throws(()=>runtime(entries,'').parseItem(text('tw'),''),/未匹配/)
})
})()

// === Merged from mapFeasibility.test.js ===
await (async () => {
  const test = _m6_test
  const assert = _m6_assert
  const readFileSync = _m6_readFileSync
  const analyzeMapFeasibility = _m6_analyzeMapFeasibility
  const expandDescription = _m6_expandDescription
  const normalizeConditions = _m6_normalizeConditions
  const createFeasibilityRunner = _m6_createFeasibilityRunner
  const parseModsView = _m6_parseModsView
  const joinChartRows = _m6_joinChartRows
function mod(id, side, stats = {}, groups = [id], lines = [id]) {
  return { id, side, groups, level: 1, lines, outcomes: [{ lines, stats }] }
}
const filler = () => [mod('p0', 'prefix'), mod('p1', 'prefix'), mod('p2', 'prefix'), mod('s0', 'suffix'), mod('s1', 'suffix'), mod('s2', 'suffix')]
function pool(mods, kind = 'atlas', id = 'base') { return { id, kind, mods, complete: true, counts: [4, 5, 6], maxLevel: 100, prefixLimit: 3, suffixLimit: 3 } }
function catalog(pools, complete = true) { return { pools, coverage: Object.fromEntries(['atlas', 'chart', 'heist'].map(k => [k, { complete }])) } }
function run(mods, match, extra = {}) { return analyzeMapFeasibility({ kind: 'atlas', profile: { match }, catalog: catalog([pool(mods)]), ...extra }) }
const need = (key, value) => ({ mandatoryStats: { [key]: { enabled: true, value } } })

test('blacklist attribution requires a witness without blacklist', () => {
  const result = run([mod('唯一数量', 'prefix', { quantity: 30 }), ...filler()], { ...need('quantity', 30), blacklist: ['唯一数量'] })
  assert.equal(result.status, 'blacklist-impossible')
  assert.equal(result.upperBounds.quantity, 0)
})
test('originally impossible conditions are not blamed on blacklist', () => {
  assert.equal(run(filler(), { ...need('quantity', 999), blacklist: ['无关'] }).status, 'conditions-impossible')
})
test('mutually exclusive individual maxima cannot be combined', () => {
  const mods = [mod('q', 'prefix', { quantity: 30 }, ['exclusive']), mod('r', 'prefix', { rarity: 30 }, ['exclusive']), ...filler()]
  assert.equal(run(mods, need('quantity', 30)).status, 'possible')
  assert.equal(run(mods, need('rarity', 30)).status, 'possible')
  assert.equal(run(mods, { mandatoryStats: { quantity: { enabled: true, value: 30 }, rarity: { enabled: true, value: 30 } } }).status, 'conditions-impossible')
})
test('prefix capacity and compound modifiers', () => {
  const mods = ['quantity', 'rarity', 'packSize', 'moreMaps'].map(k => mod(k, 'prefix', { [k]: 1 }))
  const match = { mandatoryStats: Object.fromEntries(['quantity', 'rarity', 'packSize', 'moreMaps'].map(k => [k, { enabled: true, value: 1 }])) }
  assert.equal(run([...mods, ...filler()], match).status, 'conditions-impossible')
  assert.equal(run([mod('compound', 'prefix', { quantity: 1, rarity: 1, packSize: 1, moreMaps: 1 }), ...filler()], match).status, 'possible')
})
test('another pool may satisfy but pools cannot mix', () => {
  const pools = [pool([mod('q', 'prefix', { quantity: 10 }), ...filler()], 'atlas', 'low'), pool([mod('r', 'prefix', { rarity: 10 }), ...filler()], 'atlas', 'high')]
  const match = { mandatoryStats: { quantity: { enabled: true, value: 10 }, rarity: { enabled: true, value: 10 } } }
  assert.equal(run([], match, { catalog: catalog(pools) }).status, 'conditions-impossible')
  assert.equal(run([], need('rarity', 10), { catalog: catalog(pools) }).witness.poolId, 'high')
})
test('optional N and duplicate mandatory/optional match runtime', () => {
  const conditions = normalizeConditions('atlas', { mandatoryStats: { quantity: { enabled: true, value: 5 } }, optionalStats: { quantity: { enabled: true, value: 10 }, rarity: { enabled: true, value: 5 } }, selectedCount: 2 })
  assert.deepEqual(conditions.mandatory, [{ key: 'quantity', value: 10 }])
  assert.deepEqual(conditions.optional, [{ key: 'rarity', value: 5 }])
  assert.equal(run([mod('q', 'prefix', { quantity: 10, rarity: 5 }), ...filler()], { optionalStats: { quantity: { enabled: true, value: 10 }, rarity: { enabled: true, value: 5 } }, selectedCount: 2 }).status, 'possible')
})
test('requiredMods is enforced across all kinds while whitelist never hides regular conflicts', () => {
  for (const kind of ['atlas', 'chart', 'heist']) {
    const missing = analyzeMapFeasibility({ kind, profile: { match: { requiredMods: ['absent'] } }, catalog: catalog([pool(filler(), kind)]) })
    assert.equal(missing.status, 'conditions-impossible')
    const whitelistOnly = analyzeMapFeasibility({ kind, profile: { match: { whitelist: ['absent'] } }, catalog: catalog([pool(filler(), kind)]) })
    assert.equal(whitelistOnly.status, 'possible')
  }
  const data = catalog([pool([mod('needle', 'prefix'), mod('second', 'suffix'), ...filler()], 'atlas')])
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: { blacklist: ['needle'], requiredMods: ['needle'] } }, catalog: data }).status, 'blacklist-impossible')
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: { requiredMods: ['needle', 'absent'], requiredMode: 'all' } }, catalog: data }).status, 'conditions-impossible')
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: { requiredMods: ['needle', 'absent'], requiredMode: 'atLeast', requiredCount: 1 } }, catalog: data }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: { requiredMods: ['needle', 'second'], requiredMode: 'all' } }, catalog: data }).status, 'possible')
})
test('blank whitelist and nonempty whitespace blacklist preserve runtime semantics', () => {
  assert.deepEqual(normalizeConditions('heist', { whitelist: [' ', ''], blacklist: [' ', ''] }).whitelist, [])
  assert.deepEqual(normalizeConditions('atlas', { blacklist: [' ', ''] }).blacklist, [' '])
})
test('numeric blacklist excludes only matching rolls', () => {
  const m = { id: 'range', side: 'prefix', groups: ['range'], level: 1, lines: ['伤害提高 (10—12)%'], stats: [{ id: 'map_item_drop_quantity_+%', min: 30, max: 30 }] }
  assert.equal(run([m, ...filler()], { ...need('quantity', 30), blacklist: ['提高 12%'] }).status, 'possible')
  assert.equal(run([m, ...filler()], { ...need('quantity', 30), blacklist: ['提高 10%', '提高 11%', '提高 12%'] }).status, 'blacklist-impossible')
})
test('explicit correlated outcomes cannot independently maximize stats', () => {
  const m = mod('correlated', 'prefix')
  m.outcomes = [{ lines: ['低'], stats: { quantity: 10, rarity: 1 } }, { lines: ['高'], stats: { quantity: 1, rarity: 10 } }]
  assert.equal(run([m, ...filler()], { mandatoryStats: { quantity: { enabled: true, value: 10 }, rarity: { enabled: true, value: 10 } } }).status, 'conditions-impossible')
})
test('unknown data, correlations and search exhaustion never prove impossibility', () => {
  assert.equal(run(filler(), need('quantity', 10), { catalog: catalog([pool(filler())], false) }).status, 'unknown')
  assert.equal(run(filler(), {}, { maxNodes: 0 }).status, 'unknown')
  assert.equal(run([], {}).status, 'unknown')
  assert.equal(run(filler(), need('quantity', NaN)).status, 'unknown')
  assert.equal(expandDescription(['伤害 (1—3)% 与速度 (4—5)%']), null)
  assert.deepEqual(expandDescription(['伤害 (-3—-1)%']), [['伤害 -3%'], ['伤害 -2%'], ['伤害 -1%']])
})
test('unknown pool does not erase a witness in another pool', () => {
  const data = catalog([{ ...pool([], 'atlas', 'unknown'), complete: false }, pool(filler())], false)
  assert.equal(run([], {}, { catalog: data }).status, 'possible')
})
test('exalted afterMatch does not alter feasibility; only beforeBase requires six', () => {
  const mods = filler().slice(0, 4)
  assert.equal(run(mods, {}).status, 'possible')
  // 默认达标后补满（afterMatch）不参与可行性与概率计算
  assert.equal(run(mods, {}, { profile: { exalted: { enabled: true, timing: 'afterMatch' }, vaal: { enabled: true } } }).status, 'possible')
  // 补满冲基底（beforeBase）要求 6 词，且瓦尔不能挽救瓦尔前失败
  assert.equal(run(mods, {}, { profile: { exalted: { enabled: true, timing: 'beforeBase' }, vaal: { enabled: true } } }).status, 'conditions-impossible')
})
test('level filtering and multiple mutual exclusion groups', () => {
  const m = { ...mod('high', 'prefix', { quantity: 10 }), level: 101 }
  assert.equal(run([m, ...filler()], need('quantity', 10)).status, 'conditions-impossible')
  assert.equal(run([mod('q', 'prefix', { quantity: 10 }, ['a', 'b']), mod('r', 'suffix', { rarity: 10 }, ['b']), ...filler()], { mandatoryStats: { quantity: { enabled: true, value: 10 }, rarity: { enabled: true, value: 10 } } }).status, 'conditions-impossible')
})
test('runner terminates obsolete tasks and discards late messages on changes/unmount', () => {
  const jobs = [], workers = [], results = []
  const runner = createFeasibilityRunner({ schedule: fn => { jobs.push(fn); return jobs.length }, cancel: () => {}, onPending: () => {}, onResult: x => results.push(x), createWorker: () => {
    const worker = { postMessage(data) { this.input = data }, terminate() { this.terminated = true } }
    workers.push(worker); return worker
  } })
  runner.update({ kind: 'atlas' }); jobs.shift()()
  runner.update({ kind: 'chart' }); jobs.shift()()
  assert.equal(workers[0].terminated, true)
  workers[0].onmessage({ data: { id: workers[0].input.id, result: 'old' } })
  workers[1].onmessage({ data: { id: workers[1].input.id, result: 'current' } })
  assert.deepEqual(results, ['current'])
  runner.update({ kind: 'heist' }); jobs.shift()(); runner.dispose()
  workers[2].onmessage({ data: { id: workers[2].input.id, result: 'disposed' } })
  assert.deepEqual(results, ['current'])
})
test('runner creation failure is a visible unknown result', () => {
  let job, result
  const runner = createFeasibilityRunner({ schedule: fn => { job = fn }, cancel: () => {}, onPending: () => {}, onResult: value => { result = value }, createWorker: () => { throw Error('unavailable') } })
  runner.update({}); job()
  assert.equal(result.status, 'unknown')
  runner.dispose()
})
test('source parser fails closed and chart identities must be unique', () => {
  assert.throws(() => parseModsView('none', 5))
  const rows = [{ level: 1, side: 'prefix', lines: ['Monsters have 1 Life'] }]
  assert.throws(() => joinChartRows(rows, rows, {}))
  const m = { domain: 'deepwater_chart', generation_type: 'prefix', required_level: 1, text: 'Monsters have 1 Life' }
  assert.throws(() => joinChartRows(rows, rows, { a: m, b: m }))
})
test('live snapshot has structured identities and positive witnesses for all tabs', () => {
  const data = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url)))
  assert.equal(data.gameVersion, '3.30')
  assert.equal(data.pools.length, 7)
  assert.ok(data.pools.every(p => !p.baseStatVariants))
  assert.equal(data.coverage.atlas.quality, undefined)
  assert.equal(data.coverage.chart.bases.length, 4)
  assert.equal(data.coverage.chart.nonAffixes.length, 69)
  assert.equal(data.coverage.atlas.conditionalAffixes.length, 61)
  assert.ok(data.coverage.atlas.conditionalAffixes.every(m => m.spawnWeights.some(w => w.tag.startsWith('has_uber_map_'))))
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: need('moreCurrency', 100) }, catalog: data }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ kind: 'atlas', profile: { match: need('moreThreads', 100) }, catalog: data }).status, 'possible')
  for (const p of data.pools) {
    assert.ok(p.mods.length > 40)
    assert.equal(new Set(p.mods.map(m => m.id)).size, p.mods.length)
    assert.ok(p.mods.every(m => m.groups.length && m.stats.length && m.lines.length))
  }
  const probeStatByKind = { atlas: 'atlasDrops', chart: 'rarity', heist: 'rarity' }
  for (const [kind, statKey] of Object.entries(probeStatByKind)) {
    assert.equal(analyzeMapFeasibility({ kind, profile: { match: need(statKey, 80) }, catalog: data }).status, 'possible', kind)
    assert.equal(analyzeMapFeasibility({ kind, profile: { match: need(statKey, 100000) }, catalog: data }).status, kind === 'heist' ? 'conditions-impossible' : 'unknown', kind)
  }
})


test('quality variants cannot provide a feasibility witness', () => {
  for (const kind of ['atlas', 'chart', 'heist']) {
    const p = { ...pool(filler(), kind), baseStatVariants: [{ id: 'old-quality', stats: { quantity: 10 } }] }
    const result = analyzeMapFeasibility({ kind, profile: { match: need('quantity', 10) }, catalog: catalog([p]) })
    assert.equal(result.status, 'conditions-impossible')
    assert.equal(result.upperBounds.quantity, 0)
  }
})

test('inert added tags permit witnesses; consumed tags remain unresolved', () => {
  const tagged = { ...mod('tagged', 'prefix', { quantity: 20 }), addsTags: ['dependency'] }
  assert.equal(run([tagged, ...filler()], need('quantity', 20)).status, 'possible')
  const dependent = { ...mod('dependent', 'suffix'), spawnWeights: [{ tag: 'dependency', weight: 1 }] }
  assert.equal(run([tagged, dependent, ...filler()], need('quantity', 20)).status, 'unknown')
})

test('international 3.30 live snapshot supports atlasDrops, moreThreads, heist bounds and rejects CN 3.29 catalog', () => {
  const intl = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url)))
  const cn = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url)))
  assert.equal(intl.server, 'international')
  assert.equal(intl.gameVersion, '3.30')
  assert.equal(intl.pools.length, 6)
  assert.equal(intl.coverage.heist.complete, true)
  assert.ok(intl.coverage.atlas.conditionalAffixes.length > 0)
  for (const p of intl.pools) {
    assert.ok(p.mods.length > 40)
    assert.equal(new Set(p.mods.map(m => m.id)).size, p.mods.length)
    assert.ok(p.mods.every(m => m.groups.length && m.stats.length && m.lines.length))
  }
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('atlasDrops', 60) }, catalog: intl }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('moreThreads', 100) }, catalog: intl }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('moreMaps', 80) }, catalog: intl }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('moreCurrency', 100) }, catalog: intl }).status, 'possible')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('atlasDrops', 100000) }, catalog: intl }).status, 'unknown')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'chart', profile: { match: {} }, catalog: intl }).status, 'unknown')
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'heist', profile: { match: need('rarity', 80) }, catalog: intl }).status, 'possible')
  const impossibleHeist = analyzeMapFeasibility({ serverId: 'international', kind: 'heist', profile: { match: need('rarity', 1000) }, catalog: intl })
  assert.equal(impossibleHeist.status, 'conditions-impossible')
  assert.ok(impossibleHeist.upperBounds.rarity > 0 && impossibleHeist.upperBounds.rarity < 1000)
  // 国际服 3.30 契约蓝图已移除物品数量，跨服共享预设里残留的物品数量条件不触发 0% 上界误报，其余 3.30 属性仍正常校验
  const sharedQtyAndAlert = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'heist',
    profile: { match: { mandatoryStats: { quantity: { enabled: true, value: 50 }, alertLevelReduction: { enabled: true, value: 30 } } } },
    catalog: intl
  })
  assert.equal(sharedQtyAndAlert.status, 'possible')
  const impossibleAlert = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'heist',
    profile: { match: { mandatoryStats: { quantity: { enabled: true, value: 50 }, alertLevelReduction: { enabled: true, value: 50 } } } },
    catalog: intl
  })
  assert.equal(impossibleAlert.status, 'conditions-impossible')
  assert.equal(impossibleAlert.upperBounds.quantity, undefined)
  assert.ok(impossibleAlert.upperBounds.alertLevelReduction > 0 && impossibleAlert.upperBounds.alertLevelReduction < 50)
  assert.equal(analyzeMapFeasibility({ serverId: 'international', kind: 'atlas', profile: { match: need('atlasDrops', 10) }, catalog: cn }).status, 'unknown')
})

test('international feasibility matches # templates and cross-server CN/EN blacklist terms', () => {
  const intl = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url)))
  assert.equal(
    analyzeMapFeasibility({
      serverId: 'international',
      kind: 'heist',
      profile: { match: { blacklist: ['Monsters have #% increased Area of Effect'], requiredMods: ['Monsters have #% increased Area of Effect'] } },
      catalog: intl
    }).status,
    'blacklist-impossible'
  )
  assert.equal(
    analyzeMapFeasibility({
      serverId: 'international',
      kind: 'heist',
      profile: { match: { blacklist: ['玩家无法再生生命、魔力和能量护盾'], requiredMods: ['Players cannot Regenerate Life, Mana or Energy Shield'] } },
      catalog: intl
    }).status,
    'blacklist-impossible'
  )
  const noticeSource = readFileSync(new URL('../src/domains/map/components/MapFeasibilityNotice.vue', import.meta.url), 'utf8')
  assert.equal(noticeSource.includes('internationalUnknown'), false)
  assert.equal(noticeSource.includes('国际服地图条件以实际识别结果为准'), false)
})
test('基底数值概率分布提供绿黄红分段与精确上限，默认崇高石达标后补满不参与概率计算', () => {
  const cn = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url), 'utf8'))
  const intl = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), 'utf8'))

  const topNoExalt = analyzeMapFeasibility({ kind: 'atlas', serverId: 'cn', catalog: cn, referenceTier: 'top', profile: { match: {}, exalted: { enabled: false } } })
  const topAfterMatch = analyzeMapFeasibility({ kind: 'atlas', serverId: 'cn', catalog: cn, referenceTier: 'top', profile: { match: {}, exalted: { enabled: true, timing: 'afterMatch' } } })
  const topBeforeBase = analyzeMapFeasibility({ kind: 'atlas', serverId: 'cn', catalog: cn, referenceTier: 'top', profile: { match: {}, exalted: { enabled: true, timing: 'beforeBase' } } })

  assert.equal(topNoExalt.distributions.poolId, 'Maps_top_tier')
  assert.deepEqual(topAfterMatch.distributions.stats, topNoExalt.distributions.stats)
  assert.equal(topBeforeBase.distributions.forceSix, true)
  const dropsNoExalt = topNoExalt.distributions.stats.find(s => s.key === 'atlasDrops')
  const dropsBeforeBase = topBeforeBase.distributions.stats.find(s => s.key === 'atlasDrops')
  assert.ok(dropsNoExalt.available && dropsNoExalt.max > 0)
  assert.ok(dropsNoExalt.greenUntil <= dropsNoExalt.yellowUntil && dropsNoExalt.yellowUntil <= dropsNoExalt.max)
  assert.ok(dropsBeforeBase.greenUntil >= dropsNoExalt.greenUntil)
  // 常规红图下 T17 专属属性标为 uberOnly
  const moreMapsTop = topNoExalt.distributions.stats.find(s => s.key === 'moreMaps')
  assert.equal(moreMapsTop.available, false)
  assert.equal(moreMapsTop.uberOnly, true)

  // 切到 T17 灾厄图后更多地图/丝线/通货均有有效上限与绿黄红分布
  const uberIntl = analyzeMapFeasibility({ kind: 'atlas', serverId: 'international', catalog: intl, referenceTier: 'uber', profile: { match: {} } })
  assert.equal(uberIntl.distributions.poolId, 'Maps_uber_tier')
  for (const key of ['atlasDrops', 'rarity', 'packSize', 'moreMaps', 'moreThreads', 'moreCurrency']) {
    const stat = uberIntl.distributions.stats.find(s => s.key === key)
    assert.ok(stat && stat.available && stat.max > 0, key)
    assert.ok(stat.greenUntil >= 0 && stat.greenUntil <= stat.yellowUntil && stat.yellowUntil <= stat.max, key)
  }
})

test('配置必出词缀（含红图 top_tier_map 词缀、国际服汉化别名、T17 专属与未收录词缀）时概率与上限正确计算不误报无解', () => {
  const cn = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url), 'utf8'))
  const intl = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), 'utf8'))

  // 1. 红图 top_tier_map 词缀权重不再被误读为 0，且不会因搜索超时把基底上限清零
  const topAura = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'top',
    profile: { match: { requiredMods: ['Players have #% reduced effect of Non-Curse Auras from Skills'], mandatoryStats: { rarity: { enabled: true, value: 10 } } } }
  })
  assert.equal(topAura.status, 'possible')
  assert.equal(topAura.distributions.possibleInReferenceTier, true)
  assert.deepEqual(topAura.distributions.unmatchedRequiredMods, [])
  assert.ok(topAura.distributions.overall.passProbability > 0)
  assert.ok(topAura.distributions.stats.find(s => s.key === 'rarity').max > 30)

  // 2. 国服红图必出词缀正确计算上限和概率
  const cnNoRegen = analyzeMapFeasibility({
    serverId: 'cn',
    kind: 'atlas',
    catalog: cn,
    referenceTier: 'top',
    profile: { match: { requiredMods: ['玩家无法再生生命、魔力和能量护盾'], mandatoryStats: { rarity: { enabled: true, value: 10 } } } }
  })
  assert.equal(cnNoRegen.status, 'possible')
  assert.ok(cnNoRegen.distributions.overall.passProbability > 0)
  assert.ok(cnNoRegen.distributions.stats.find(s => s.key === 'atlasDrops').max > 50)

  // 3. 国际服实时汉化词缀通过 termAliases 正确匹配 T17 专属词缀；在常规图下标出 requiredOnlyInUber 且基底参考不归零
  const fractureTerm = '稀有怪物被击杀时有 #% 的几率分裂'
  const aliases = { [fractureTerm]: ['#% chance for Rare Monsters to Fracture on death'] }
  const topFracture = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'top',
    termAliases: aliases,
    profile: { match: { requiredMods: [fractureTerm], mandatoryStats: { rarity: { enabled: true, value: 10 } } } }
  })
  assert.equal(topFracture.status, 'possible')
  assert.equal(topFracture.distributions.requiredOnlyInUber, true)
  assert.ok(topFracture.distributions.stats.find(s => s.key === 'rarity').max > 30)

  const uberFracture = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    termAliases: aliases,
    profile: { match: { requiredMods: [fractureTerm], mandatoryStats: { rarity: { enabled: true, value: 10 } } } }
  })
  assert.equal(uberFracture.status, 'possible')
  assert.equal(uberFracture.distributions.requiredOnlyInUber, false)
  assert.deepEqual(uberFracture.distributions.unmatchedRequiredMods, [])
  assert.ok(uberFracture.distributions.overall.passProbability > 0)
  assert.ok(uberFracture.distributions.stats.find(s => s.key === 'rarity').max > 100)

  // 4. 自定义未收录词缀不会让基底参考条全部坍塌为无此属性
  const custom = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'top',
    profile: { match: { requiredMods: ['自定义未收录词缀'], mandatoryStats: { rarity: { enabled: true, value: 10 } } } }
  })
  assert.deepEqual(custom.distributions.unmatchedRequiredMods, ['自定义未收录词缀'])
  assert.ok(custom.distributions.stats.find(s => s.key === 'rarity').max > 30)
})

test('T17 灾厄图按固定 6 词与条件词缀池估算概率，并正确计入黑名单、必出与白名单优先级', () => {
  const cn = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url)))
  const intl = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url)))

  // 1. T17 灾厄图固定 6 词，异界掉落 >= 90% 概率不再因 4/5 词抽样被压低到 ~4%
  const t17Base = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    profile: {
      match: {
        mandatoryStats: {
          atlasDrops: { enabled: true, value: 90 },
          rarity: { enabled: true, value: 20 },
          packSize: { enabled: true, value: 30 }
        }
      }
    }
  })
  assert.equal(t17Base.distributions.forceSix, true)
  const dropsStat = t17Base.distributions.stats.find(s => s.key === 'atlasDrops')
  assert.ok(dropsStat.greenUntil >= 80, `expected greenUntil >= 80, got ${dropsStat.greenUntil}`)
  assert.ok(dropsStat.currentProbability >= 0.18 && dropsStat.currentProbability <= 0.35, `unexpected P(atlasDrops>=90): ${dropsStat.currentProbability}`)
  assert.ok(t17Base.distributions.overall.passProbability >= 0.18, `unexpected overall: ${t17Base.distributions.overall.passProbability}`)

  // 2. T17 条件词缀（MapUberWeak*）黑名单在国际服与国服均生效，不再漏算为 0%
  const t17WithBlacklist = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    termAliases: {
      '玩家的格挡几率降低 #%': ['Players have #% reduced Chance to Block'],
      '玩家的生命和能量护盾回复速度降低 #%': ['Players have #% less Recovery Rate of Life and Energy Shield']
    },
    profile: {
      match: {
        listPriority: 'blacklist',
        mandatoryStats: {
          atlasDrops: { enabled: true, value: 90 },
          rarity: { enabled: true, value: 20 },
          packSize: { enabled: true, value: 30 }
        },
        blacklist: [
          '玩家无法再生生命、魔力和能量护盾',
          '玩家的格挡几率降低 #%',
          '玩家的生命和能量护盾回复速度降低 #%'
        ]
      }
    }
  })
  assert.ok(t17WithBlacklist.distributions.overall.affixPassRate < 0.94, `expected weak blacklist to reduce affixPassRate, got ${t17WithBlacklist.distributions.overall.affixPassRate}`)
  assert.ok(t17WithBlacklist.distributions.overall.passProbability < t17Base.distributions.overall.passProbability)

  const cnT17Blacklist = analyzeMapFeasibility({
    serverId: 'cn',
    kind: 'atlas',
    catalog: cn,
    referenceTier: 'uber',
    profile: { match: { blacklist: ['玩家无法再生生命、魔力和能量护盾'] } }
  })
  assert.equal(cnT17Blacklist.distributions.forceSix, true)
  assert.ok(cnT17Blacklist.distributions.overall.affixPassRate < 0.99)

  // 3. T17 必出 MapUberWeak* 条件词缀可正常匹配；若 3 个后缀全被条件词缀占满则按规则判定为无解
  const t17RequiredMirage = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    profile: { match: { requiredMods: ['区域内有一个沙海幻境'] } }
  })
  assert.deepEqual(t17RequiredMirage.distributions.unmatchedRequiredMods, [])
  assert.equal(t17RequiredMirage.distributions.possibleInReferenceTier, true)
  assert.ok(t17RequiredMirage.distributions.overall.passProbability > 0)

  const t17ThreeWeakSuffixes = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    profile: {
      match: {
        requiredMods: [
          'Area contains a Mirage',
          'Players cannot Regenerate Life, Mana or Energy Shield',
          'Area has patches of Burning Ground'
        ]
      }
    }
  })
  assert.equal(t17ThreeWeakSuffixes.distributions.possibleInReferenceTier, false)

  // 4. 白名单放行与黑白名单优先级（blacklist vs whitelist）均正确体现在综合单次概率中
  const t17WithWhitelist = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'uber',
    termAliases: {
      '玩家的格挡几率降低 #%': ['Players have #% reduced Chance to Block'],
      '玩家的生命和能量护盾回复速度降低 #%': ['Players have #% less Recovery Rate of Life and Energy Shield']
    },
    profile: {
      match: {
        listPriority: 'blacklist',
        mandatoryStats: {
          atlasDrops: { enabled: true, value: 90 },
          rarity: { enabled: true, value: 20 },
          packSize: { enabled: true, value: 30 }
        },
        blacklist: [
          '玩家无法再生生命、魔力和能量护盾',
          '玩家的格挡几率降低 #%',
          '玩家的生命和能量护盾回复速度降低 #%'
        ],
        whitelist: ['区域内有一个沙海幻境']
      }
    }
  })
  assert.ok(t17WithWhitelist.distributions.overall.passProbability > t17WithBlacklist.distributions.overall.passProbability)

  const overlapTerm = 'Players cannot Regenerate Life, Mana or Energy Shield'
  const blFirst = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'top',
    profile: { match: { listPriority: 'blacklist', mandatoryStats: { atlasDrops: { enabled: true, value: 108 } }, blacklist: [overlapTerm], whitelist: [overlapTerm] } }
  })
  const wlFirst = analyzeMapFeasibility({
    serverId: 'international',
    kind: 'atlas',
    catalog: intl,
    referenceTier: 'top',
    profile: { match: { listPriority: 'whitelist', mandatoryStats: { atlasDrops: { enabled: true, value: 108 } }, blacklist: [overlapTerm], whitelist: [overlapTerm] } }
  })
  assert.ok(wlFirst.distributions.overall.passProbability > blFirst.distributions.overall.passProbability)
})

})()

// === Merged from mapPresetMigration.test.js ===
await (async () => {
  const test = _m7_test
  const assert = _m7_assert
  const cleanMigratedChartConfig = _m7_cleanMigratedChartConfig
  const cleanMigratedMapConfig = _m7_cleanMigratedMapConfig
  const createDefaultChartConfig = _m7_createDefaultChartConfig
  const createDefaultMapConfig = _m7_createDefaultMapConfig
  const getActiveMapRollingConfig = _m7_getActiveMapRollingConfig
test('地图公共基底迁移时取已启用配置中的更严格阈值并清理已废弃的3.29字段', () => {
  const map = cleanMigratedMapConfig({
    strategy: 'normal',
    tiers: { t17: true },
    match: {
      mandatoryStats: {
        quantityNormal: { enabled: true, value: 80 },
        quantityT17: { enabled: true, value: 120 },
        rarityNormal: { enabled: false, value: 70 },
        rarityT17: { enabled: true, value: 40 },
        packSizeNormal: { enabled: true, value: 25 },
        packSizeT17: { enabled: true, value: 45 }
      }
    }
  })

  assert.equal(map.match.mandatoryStats.quantity, undefined)
  assert.deepEqual(map.match.mandatoryStats.rarity, { enabled: true, value: 40 })
  assert.deepEqual(map.match.mandatoryStats.packSize, { enabled: true, value: 45 })
  assert.equal('tiers' in map, false)
  assert.equal('strategy' in map, false)
})

test('地图专用基底和单侧配置被保留且3.29圣甲虫字段自动清理', () => {
  const map = cleanMigratedMapConfig({
    match: {
      optionalStats: {
        packSizeNormal: { enabled: true, value: 25 },
        moreMaps: { enabled: true, value: 35 },
        moreThreads: { enabled: true, value: 60 },
        atlasDrops: { enabled: true, value: 90 },
        moreScarabs: { enabled: false, value: 70 }
      }
    }
  })

  assert.deepEqual(map.match.optionalStats.packSize, { enabled: true, value: 25 })
  assert.deepEqual(map.match.optionalStats.moreMaps, { enabled: true, value: 35 })
  assert.deepEqual(map.match.optionalStats.moreThreads, { enabled: true, value: 60 })
  assert.deepEqual(map.match.optionalStats.atlasDrops, { enabled: true, value: 90 })
  assert.equal(map.match.optionalStats.moreScarabs, undefined)
})

test('地图配置迁移可重复执行且默认包含3.30六项基底', () => {
  const initial = createDefaultMapConfig()
  const once = cleanMigratedMapConfig(initial)
  const twice = cleanMigratedMapConfig(once)

  assert.deepEqual(twice, once)
  assert.deepEqual(Object.keys(once.match.mandatoryStats), [
    'rarity', 'packSize', 'moreMaps', 'moreThreads', 'atlasDrops', 'moreCurrency'
  ])
  assert.deepEqual(once.exalted, { enabled: false, timing: 'afterMatch' })
})

test('地图与航海海图配置独立迁移且运行时按目标选择', () => {
  const once = cleanMigratedMapConfig({ method: 'chaos', match: { blacklist: ['反射'] } })
  const twice = cleanMigratedMapConfig(once)
  assert.deepEqual(twice, once)
  assert.equal(once.method, 'chaos')
  assert.deepEqual(once.match.blacklist, ['反射'])
  assert.equal('chart' in once, false)
  assert.equal('activeKind' in once, false)

  const chart = cleanMigratedChartConfig({ method: 'alchemy' }, once.grid)
  assert.deepEqual(Object.keys(chart.match.mandatoryStats), [
    'quantity', 'rarity', 'packSize', 'deadmanSulphur'
  ])
  chart.method = 'chaos'
  chart.exalted.enabled = true
  const active = getActiveMapRollingConfig(once, chart, 'chart')
  assert.equal(active.targetKind, 'chart')
  assert.equal(active.method, 'chaos')
  assert.equal(active.exalted.enabled, true)
  assert.equal(once.exalted.enabled, false)
  assert.equal(active.grid.rows, 5)
})

test('地图与海图默认关闭全部可选动作', () => {
  for (const config of [
    createDefaultMapConfig(),
    createDefaultChartConfig(),
    cleanMigratedMapConfig({}),
    cleanMigratedChartConfig({})
  ]) {
    assert.equal(config.exalted.enabled, false)
    assert.equal(config.vaal.enabled, false)
    assert.equal(config.autoStash, false)
  }
})

test('地图与海图迁移只补齐缺失的可选动作并保留显式开关', () => {
  const map = cleanMigratedMapConfig({
    exalted: { enabled: true },
    vaal: { enabled: true, checkAfter: true },
    autoStash: true
  })
  const chart = cleanMigratedChartConfig({
    exalted: { enabled: true },
    vaal: { enabled: true, checkAfter: true },
    autoStash: true
  })

  for (const config of [map, chart]) {
    assert.deepEqual(config.exalted, { enabled: true, timing: 'afterMatch' })
    assert.deepEqual(config.vaal, { enabled: true, checkAfter: true })
    assert.equal(config.autoStash, true)
  }

  // 旧契约蓝图预设的白名单自动幂等迁移至 requiredMods (atLeast 1) 并清空原白名单
  const legacyHeist = _m7_cleanMigratedHeistConfig({
    match: {
      blacklist: ['反射'],
      whitelist: ['区域内有更多宝箱', '额外怪物群']
    }
  })
  assert.equal(legacyHeist.match.affixRulesVersion, 2)
  assert.deepEqual(legacyHeist.match.requiredMods, ['区域内有更多宝箱', '额外怪物群'])
  assert.equal(legacyHeist.match.requiredMode, 'atLeast')
  assert.equal(legacyHeist.match.requiredCount, 1)
  assert.deepEqual(legacyHeist.match.whitelist, [])
  // 再次迁移幂等，不会覆盖用户在新版重新填写的白名单
  const v2Heist = _m7_cleanMigratedHeistConfig({
    ...legacyHeist,
    match: { ...legacyHeist.match, whitelist: ['极品白名单'] }
  })
  assert.deepEqual(v2Heist.match.whitelist, ['极品白名单'])
  assert.deepEqual(v2Heist.match.requiredMods, ['区域内有更多宝箱', '额外怪物群'])

  const partiallySaved = cleanMigratedMapConfig({
    exalted: { enabled: true },
    vaal: { checkAfter: true }
  })
  assert.equal(partiallySaved.exalted.enabled, true)
  assert.equal(partiallySaved.vaal.enabled, false)
  assert.equal(partiallySaved.vaal.checkAfter, true)
  assert.equal(partiallySaved.autoStash, false)
})

test('3.30 双服契约蓝图统一隐藏并清理已废弃的物品数量字段，保留其余四项有效属性', () => {
  assert.equal(Object.values(_m7_HEIST_BASE_STATS).includes('quantity'), false)
  assert.equal(Object.values(_m7_INTERNATIONAL_HEIST_BASE_STATS).includes('quantity'), false)
  assert.deepEqual(Object.values(_m7_HEIST_BASE_STATS), [
    'rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements'
  ])
  assert.deepEqual(Object.values(_m7_INTERNATIONAL_HEIST_BASE_STATS), [
    'rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements'
  ])

  const stored = _m7_cleanMigratedHeistConfig({
    match: {
      selectedCount: 5,
      mandatoryStats: {
        quantity: { enabled: true, value: 50 },
        alertLevelReduction: { enabled: true, value: 30 }
      }
    }
  })
  assert.equal(stored.match.mandatoryStats.quantity, undefined)
  assert.deepEqual(stored.match.mandatoryStats.alertLevelReduction, { enabled: true, value: 30 })
  assert.equal(stored.match.selectedCount, 4)

  const cnRuntime = getActiveMapRollingConfig(stored, null, 'heist', 'cn')
  assert.equal(cnRuntime.match.mandatoryStats.quantity, undefined)
  assert.deepEqual(cnRuntime.match.mandatoryStats.alertLevelReduction, { enabled: true, value: 30 })

  const intlRuntime = getActiveMapRollingConfig(stored, null, 'heist', 'international')
  assert.equal(intlRuntime.serverId, 'international')
  assert.equal(intlRuntime.match.mandatoryStats.quantity, undefined)
  assert.deepEqual(intlRuntime.match.mandatoryStats.alertLevelReduction, { enabled: true, value: 30 })
  assert.equal(intlRuntime.match.selectedCount, 4)

  const contract330 = {
    category: '契约',
    isQuestItem: false,
    explicitMods: [],
    heistStats: { quantity: null, rarity: 45, alertLevelReduction: 32, timeBeforeLockdown: 20, maximumAliveReinforcements: 15 }
  }
  assert.equal(_m4_matchMapRequirements(contract330, { ...cnRuntime, targetKind: 'heist', serverId: 'cn' }).isMatch, true)
  assert.equal(_m4_matchMapRequirements(contract330, { ...intlRuntime, targetKind: 'heist', serverId: 'international' }).isMatch, true)

  const mapViewSource = _m6_readFileSync(new URL('../src/domains/map/MapView.vue', import.meta.url), 'utf8')
  assert.match(mapViewSource, /INTERNATIONAL_HEIST_BASE_STATS/)
  const pyTemplate = _m6_readFileSync(new URL('../src/assets/scripts/map_rolling_template.py', import.meta.url), 'utf8')
  assert.match(pyTemplate, /def heist_valid_stat_keys\(\):/)
})
})()

// === Merged from mapRegex.test.js ===
await (async () => {
  const test = _m8_test
  const assert = _m8_assert
  const expressionMatches = _m8_expressionMatches
  const hasMinimumHanFragment = _m8_hasMinimumHanFragment
  const createDefaultMapRegexConfig = _m8_createDefaultMapRegexConfig
  const generateMapPriceExpression = _m8_generateMapPriceExpression
  const generateMapRegex = _m8_generateMapRegex
  const MAP_COMPACT_EXPRESSIONS = _m8_MAP_COMPACT_EXPRESSIONS
  const MAP_REGEX_AFFIXES = _m8_MAP_REGEX_AFFIXES
  const MAP_REGEX_CORPUS = _m8_MAP_REGEX_CORPUS
  const numericAtLeastPattern = _m8_numericAtLeastPattern
  const numericRangePattern = _m8_numericRangePattern
  const validateMapPriceRange = _m8_validateMapPriceRange
test('地图正则空配置返回统一空结果', () => {
  assert.deepEqual(generateMapRegex(createDefaultMapRegexConfig()), {
    regex: '', length: 0, overLimit: false, warnings: [], includeCount: 0, excludeCount: 0
  })
})

test('地图数值精准与优化模式都覆盖边界', () => {
  const exact = numericAtLeastPattern(998, 'exact')
  const optimized = numericAtLeastPattern(80, 'optimized')
  assert.match(exact, /998\|999/)
  assert.ok(new RegExp(`^${optimized}$`).test('80'))
  assert.ok(new RegExp(`^${optimized}$`).test('999'))
  assert.equal(new RegExp(`^${optimized}$`).test('79'), false)
})

test('地图状态和词缀组合包括与排除结果', () => {
  const config = createDefaultMapRegexConfig()
  config.stats.atlasDrops = { enabled: true, value: 80 }
  config.rarity = { mode: 'include', selectedIds: ['rare'] }
  config.corrupted = { enabled: true, mode: 'exclude' }
  config.includeAffixIds = [MAP_REGEX_AFFIXES[0].id]
  config.excludeAffixIds = [MAP_REGEX_AFFIXES[1].id]
  const result = generateMapRegex(config)
  assert.match(result.regex, /异界|界掉|掉落/)
  assert.match(result.regex, /稀有\$/)
  assert.match(result.regex, /!已腐/)
  assert.equal(result.includeCount, 3)
  assert.equal(result.excludeCount, 2)
})

test('全部地图紧凑表达式命中自身全部变体且不误命中其他目录项', () => {
  for (const [id, expression] of Object.entries(MAP_COMPACT_EXPRESSIONS)) {
    assert.equal(hasMinimumHanFragment(expression), true, `${id} 不得使用单字表达式`)
    for (const candidate of MAP_REGEX_CORPUS) {
      for (const variant of candidate.variants) {
        assert.equal(
          expressionMatches(expression, variant),
          candidate.id === id,
          `${id} 对 ${candidate.id} 的匹配结果错误：${expression}`
        )
      }
    }
  }
})

test('参考词缀使用有几作为最短安全表达式', () => {
  const affix = MAP_REGEX_AFFIXES.find(item => item.value.includes('有几率偷取'))
  assert.equal(affix.compactExpression, '有几')
  const config = createDefaultMapRegexConfig()
  config.includeAffixIds = [affix.id]
  assert.equal(generateMapRegex(config).regex, '"有几"')
})

test('价格闭区间生成器准确覆盖边界并压缩连续数字', () => {
  const pattern = numericRangePattern(10, 25)
  const regex = new RegExp(`^(?:${pattern})$`)
  for (let value = 1; value <= 999; value += 1) {
    assert.equal(regex.test(String(value)), value >= 10 && value <= 25)
  }
  assert.match(pattern, /\[0-5\]/)
  assert.equal(numericRangePattern(0, 10), '')
  assert.equal(numericRangePattern(30, 10), '')
})

test('合法价格筛选生成单币种和多币种 b/o 条件', () => {
  assert.equal(generateMapPriceExpression({ min: 5, max: 5, currencies: ['ch'] }), '~b/o 5 ch')
  assert.match(generateMapPriceExpression({ min: 10, max: 25, currencies: ['div', 'ch'] }), /^~b\/o .+ \(div\|ch\)$/)
  const config = createDefaultMapRegexConfig()
  config.priceRange = { min: 10, max: 25, currencies: ['div', 'ch'] }
  const result = generateMapRegex(config)
  assert.match(result.regex, /~b\/o/)
  assert.equal(result.includeCount, 1)
})

test('不完整、越界、倒置或无币种的价格配置不进入正则', () => {
  const invalid = [
    { min: 1, max: null, currencies: ['ch'] },
    { min: 0, max: 10, currencies: ['ch'] },
    { min: 20, max: 10, currencies: ['ch'] },
    { min: 1, max: 10, currencies: [] }
  ]
  for (const priceRange of invalid) {
    assert.equal(validateMapPriceRange(priceRange).valid, false)
    assert.equal(generateMapPriceExpression(priceRange), '')
  }
})

test('地图词缀目录统一为异界地图且不再分普通与 T17', () => {
  assert.ok(MAP_REGEX_AFFIXES.length > 0)
  assert.ok(MAP_REGEX_AFFIXES.every(item => item.regions.length === 1 && item.regions[0] === 'atlas'))
})
})()

// === Merged from mapTrackerAutomation.test.js ===
await (async () => {
  const test = _m9_test
  const assert = _m9_assert
  const mkdtemp = _m9_mkdtemp
  const writeFile = _m9_writeFile
  const appendFile = _m9_appendFile
  const rename = _m9_rename
  const rm = _m9_rm
  const path = _m9_path
  const os = _m9_os
  const ClientEventsService = _m9_ClientEventsService
  const ClientEventSettingsRepository = _m9_ClientEventSettingsRepository
  const MapTrackerService = _m9_MapTrackerService
  const MapTrackerRepository = _m9_MapTrackerRepository
  const detectClientProcessSessions = _m9_detectClientProcessSessions
  const parseClientLogLine = _m9_parseClientLogLine
  const normalizeMapTrackerSettings = _m9_normalizeMapTrackerSettings
  const createMapRun = _m9_createMapRun
const log = body => `2026/09/07 12:00:00 [INFO Client 123] ${body}\n`
const area = (seed = 1, id = 'MapWorldsCemetery') => log(`Generating level 83 area "${id}" with seed ${seed}`)
const ready = log(': You have entered Cemetery.')
async function setup(t, initial = area() + ready, ids = [123]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tracker-auto-'))
  const file = path.join(root, 'Client.txt'); await writeFile(file, initial)
  const settings = new ClientEventSettingsRepository(path.join(root, 'client.json'))
  const client = new ClientEventsService({ settings, detectPath: async () => file, processProvider: async () => ids.map(id => ({ id, startedAt: "2026-09-07T00:00:00Z" })) })
  const repository = new MapTrackerRepository(root)
  let now = Date.parse('2026-09-07T12:00:00Z')
  const service = new MapTrackerService({ repository, clientEvents: client, now: () => now })
  await service.initialize()
  t.after(async () => { await client.stop(false); await service.shutdown({ normal: false }); await rm(root, { recursive: true, force: true }) })
  const flush = async () => { await service.workQueue; await Promise.allSettled([...service.inFlight]); await service.workQueue }
  const append = async text => { await appendFile(file, text); await client.tailer.poll(); await flush() }
  return { service, repository, client, root, file, append, flush, advance: ms => { now += ms } }
}

test('旧字段及经验开关静默移除，保留角色身份', () => {
  const settings = normalizeMapTrackerSettings({ overlay: { interactive: true }, enhancements: { kills: true, character: true }, chat: { inputReady: {} }, selectedCharacter: { name: '旧角色', level: 90 } })
  assert.equal(settings.overlay.interactive, undefined); assert.equal(settings.enhancements.kills, undefined)
  assert.equal(settings.chat, undefined); assert.equal(settings.enhancements.character, undefined)
  assert.equal(settings.selectedCharacter.name, '旧角色'); assert.equal(createMapRun({ kills: 500 }).kills, undefined)
})

test('系统消息边界拒绝聊天伪装和废弃查询结果，中英文死亡可解析', () => {
  for (const body of ['#玩家: You have died', '@玩家: Generating level 83 area "MapWorldsCemetery" with seed 1', ': 玩家: 你已死亡', '已击杀：123 个怪物', '名称:玩家，职业：元素使，等级：98，区：赛季，状态：城镇']) assert.equal(parseClientLogLine(log(body).trim()), null)
  for (const body of ['You have died', ': 你已死亡。', ': Player has been slain.']) assert.equal(parseClientLogLine(log(body).trim()).type, 'player-death')
  assert.equal(parseClientLogLine('Generating level 83 area "MapWorldsCemetery"'), null)
})

test('图内开启自动定位日志，只恢复当前状态，不回放死亡、不补计时间', async t => {
  const { service, client, flush } = await setup(t, area() + ready + log(': You have died'))
  await service.updateSettings({ enabled: true }); await flush()
  assert.equal(client.status.state, 'started')
  const run = service.snapshot().activeRun
  assert.ok(run); assert.equal(run.deaths, 0); assert.equal(run.portalsUsed, 1); assert.equal(run.activeDurationMs, 0)
  assert.ok(run.sessionKey); assert.equal(run.character, null)
})

test('手动恢复共享日志上下文不新增刷图记录、死亡或传送门次数', async t => {
  const { service, client, flush, append } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush()
  await append(log(': You have died'))
  const before = service.snapshot().activeRun
  client.setGameState('disconnected', 'process-exit'); await flush()
  await client.ensureCurrentContext(123); await flush()
  const after = service.snapshot().activeRun
  assert.equal(after.id, before.id)
  assert.equal(after.deaths, before.deaths)
  assert.equal(after.portalsUsed, before.portalsUsed)
})

test('旧 PID 或缺少就绪状态不能冒充正在地图内', async t => {
  const { service, flush } = await setup(t, area() + ready, [456])
  await service.updateSettings({ enabled: true }); await flush()
  assert.equal(service.snapshot().activeRun, null)
  assert.equal(service.snapshot().gameState, 'unknown')
})

test('无输入计时、后台暂停、关闭保存和再开启同局续记', async t => {
  const { service, repository, client, advance, flush } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush(); service.setForeground(true)
  const id = service.snapshot().activeRun.id
  advance(15000); await service.tick(); assert.equal(service.snapshot().activeRun.activeDurationMs, 15000)
  service.setForeground(false); advance(8000); await service.tick(); assert.equal(service.snapshot().activeRun.activeDurationMs, 15000)
  service.setForeground(true); advance(1000); await service.updateSettings({ enabled: false })
  assert.equal(service.snapshot().activeRun, null); assert.equal((await repository.query()).total, 1)
  assert.equal(client.status.enabled, true)
  advance(9000); await service.updateSettings({ enabled: true }); await flush()
  assert.equal(service.snapshot().activeRun.id, id)
  assert.equal(service.snapshot().activeRun.activeDurationMs, 16000)
  assert.equal(service.snapshot().activeRun.portalsUsed, 1)
})

test('真实日志同实例回城重返、附属往返与新 seed 的记录归属', async t => {
  const { service, repository, append, flush } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush(); service.setForeground(true)
  const id = service.snapshot().activeRun.id
  await append(area(3, 'AbyssLeague') + ready + area() + ready)
  assert.equal(service.snapshot().activeRun.id, id); assert.equal(service.snapshot().activeRun.portalsUsed, 1)
  await append(area(2, 'Hideout') + ready)
  assert.equal((await repository.query()).total, 1)
  await append(area() + ready)
  assert.equal(service.snapshot().activeRun.id, id); assert.equal(service.snapshot().activeRun.portalsUsed, 2)
  await append(area(9) + ready)
  assert.notEqual(service.snapshot().activeRun.id, id)
  assert.equal((await repository.query()).total, 1)
})

test('半字符半行只发布一次，重复来源事件不重复死亡', async t => {
  const { service, client, append, flush } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush()
  const bytes = Buffer.from(log(': 你已死亡'))
  const split = bytes.indexOf(Buffer.from('死')) + 1
  await append(bytes.subarray(0, split)); assert.equal(service.snapshot().activeRun.deaths, 0)
  await append(bytes.subarray(split)); assert.equal(service.snapshot().activeRun.deaths, 1)
  const event = client.events.findLast(event => event.type === 'player-death')
  await service.handleEvent(event); assert.equal(service.snapshot().activeRun.deaths, 1)
  assert.equal(JSON.stringify(event).includes('Client.txt'), false)
})

test('日志替换恢复状态而不重放旧死亡和传送门', async t => {
  const { service, client, root, file, append, flush } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush()
  await append(log(': You have died'))
  const id = service.snapshot().activeRun.id
  await rename(file, path.join(root, 'Client.old.txt'))
  await writeFile(file, area() + ready + log(': You have died'))
  await client.tailer.poll(); await flush()
  assert.equal(service.snapshot().activeRun.id, id)
  assert.equal(service.snapshot().activeRun.deaths, 1)
  assert.equal(service.snapshot().activeRun.portalsUsed, 1)
})

test('加载暂停、断线自动结算且不会由普通连接消息恢复', async t => {
  const { service, repository, append, advance, flush } = await setup(t)
  await service.updateSettings({ enabled: true }); await flush(); service.setForeground(true)
  advance(1000); await append(log('Connecting to instance server at 127.0.0.1:1234'))
  advance(10000); await service.tick(); assert.equal(service.snapshot().activeRun.activeDurationMs, 1000)
  await append(log('Abnormal disconnect: disconnected'))
  assert.equal(service.snapshot().activeRun, null); assert.equal((await repository.query()).total, 1)
  await append(log('Connecting to server at 127.0.0.1:1234'))
  assert.equal(service.snapshot().gameState, 'disconnected')
})

test('共享日志准备幂等且无效路径自动回退检测', async t => {
  const { client } = await setup(t)
  await client.settings.save({ enabled: false, logPath: path.join(os.tmpdir(), 'missing-tracker-test-directory', 'Client.txt') })
  await client.ensureStarted(); const tailer = client.tailer
  await client.ensureStarted(); assert.equal(client.tailer, tailer)
})

test('进程会话检测隐藏启动窗口，创建时间未知仍保留 PID', async () => {
  const result = await detectClientProcessSessions({ platform: 'win32', execFileImpl: (_exe, _args, options, callback) => {
    assert.equal(options.windowsHide, true)
    callback(null, JSON.stringify([{ id: 123, startedAt: '2026-09-07T00:00:00Z' }, { id: 456, startedAt: 'invalid' }]))
  } })
  assert.deepEqual(result, [{ id: 123, startedAt: '2026-09-07T00:00:00Z' }, { id: 456, startedAt: null }])
})

test('同 PID 的新进程不能恢复创建之前的旧日志', async () => {
  const client = new ClientEventsService({ processProvider: async () => [{ id: 123, startedAt: '2026-09-08T00:00:00Z' }] })
  await client.recover([{ line: area().trim(), sourceId: 'source', fileId: 'file', offset: 0 }, { line: ready.trim(), sourceId: 'source', fileId: 'file', offset: 100 }])
  assert.equal(client.currentContext(), null)
})
})()

// === Merged from mapTrackerDashboard.test.js ===
await (async () => {
  const test = _m10_test
  const assert = _m10_assert
  const buildDashboardSummary = _m10_buildDashboardSummary
  const mergeDashboardRuns = _m10_mergeDashboardRuns
const HOUR = 3600000
const now = new Date(2026, 8, 7, 12).getTime()
const iso = value => new Date(value).toISOString()
const character = { accountName: 'a', league: 's', name: '角色' }
const run = (id, patch = {}) => ({ id, areaId: 'cemetery', areaName: '墓地', mapTier: 16, instanceKey: `cemetery:${id}`, character, startedAt: iso(now - HOUR), endedAt: iso(now - 1000), activeDurationMs: 60000, loot: [], ...patch })

test('入库按数量累加并按名称和基底分组，草稿保存不重复计数', () => {
  const loot = [{ name: '混沌石', quantity: 20, recordedAt: iso(now - 1000) }, { name: '混沌石', quantity: 10, recordedAt: iso(now) }, { name: '装备', baseType: '甲', quantity: 1, recordedAt: iso(now) }, { name: '装备', baseType: '乙', recordedAt: iso(now) }]
  const activeRun = run('a', { endedAt: null, loot })
  const active = buildDashboardSummary({ activeRun, stashEvents: loot, now })
  assert.equal(active.todayLoot, 32)
  assert.equal(active.todayCount, 0)
  assert.equal(active.windows[1].items[0].quantity, 30)
  assert.equal(active.windows[1].items.length, 3)
  const saved = buildDashboardSummary({ runs: [run('a', { loot })], activeRun, stashEvents: loot, now })
  assert.equal(saved.todayLoot, 32)
  assert.equal(saved.todayCount, 1)
  assert.equal(saved.windows[1].buckets.reduce((sum, entry) => sum + entry.loot, 0), 32)
})

test('时间窗口跨日，完成按结束时间归属，今日数字不受窗口影响', () => {
  const midnight = new Date(2026, 8, 7, 0, 30).getTime()
  const runs = [run('a', { startedAt: iso(midnight - 2 * HOUR), endedAt: iso(midnight - 1000) }), run('b', { endedAt: iso(midnight - HOUR) }), run('c', { endedAt: iso(midnight - 7 * HOUR) }), run('d', { endedAt: iso(midnight - 25 * HOUR) })]
  const summary = buildDashboardSummary({ runs, now: midnight })
  assert.equal(summary.todayCount, 1)
  assert.equal(summary.windows[1].count, 2)
  assert.equal(summary.windows[6].count, 2)
  assert.equal(summary.windows[24].count, 3)
  assert.deepEqual([24, 6, 1].map(hours => summary.windows[hours].buckets.length), [24, 24, 12])
  assert.equal(summary.windows[1].buckets[0].count, 1)
})

test('同实例合并有效用时，不合并未知实例、不同角色或不同阶级', () => {
  const runs = [run('a'), run('b', { instanceKey: 'cemetery:a', activeDurationMs: 120000 }), run('c'), run('d', { instanceKey: 'cemetery:unknown' }), run('e', { instanceKey: 'cemetery:unknown' }), run('f', { instanceKey: 'cemetery:a', character: { ...character, name: '另一角色' } }), run('g', { instanceKey: 'cemetery:a', mapTier: 17 })]
  assert.equal(mergeDashboardRuns(runs).length, 6)
  const summary = buildDashboardSummary({ runs, now })
  assert.equal(summary.todayCount, 6)
  assert.equal(summary.windows[1].durations[0].count, 5)
  assert.equal(summary.windows[1].durations[0].totalDurationMs, 420000)
  assert.equal(summary.windows[1].durations[0].averageDurationMs, 84000)
})

test('旧地图入库不计数，独立事件不受地图删除影响', () => {
  const events = [{ id: 'a:1', name: '石', quantity: 2, recordedAt: iso(now) }]
  const old = run('a', { loot: [{ name: '石', quantity: 99 }] })
  assert.equal(buildDashboardSummary({ runs: [old], now }).todayLoot, 0)
  assert.equal(buildDashboardSummary({ runs: [old], stashEvents: events, now }).todayLoot, 2)
  assert.equal(buildDashboardSummary({ stashEvents: events, now }).todayLoot, 2)
})
})()

// === Merged from mapTrackerDashboardComponent.test.js ===
await (async () => {
  const test = _m11_test
  const assert = _m11_assert
  const readFileSync = _m11_readFileSync
  const parse = _m11_parse
  const compileScript = _m11_compileScript
  const Vue = _m11_Vue
  const mapLabel = _m11_mapLabel
  const buildDashboardSummary = _m11_buildDashboardSummary
function mountDashboard(store, { confirm = async () => {} } = {}) {
  const formatters = {
    formatClockTime: value => value == null ? '' : new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    formatDateTime: value => value ? new Date(value).toISOString().slice(5, 16) : '—',
    formatDuration: value => { const s = Math.floor((Number(value) || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` },
    formatMoney: (chaos, opts = {}) => `${Number(chaos) || 0} ${opts.unit === 'divine' && opts.chaosPerDivine > 0 ? 'D' : 'C'}`,
    formatRatePerHour: (chaos, opts = {}) => `${Number(chaos) || 0} ${opts.unit === 'divine' && opts.chaosPerDivine > 0 ? 'D' : 'C'}/h`,
    formatRelativeAge: () => '刚刚',
    formatTotalDuration: value => `${Math.floor((Number(value) || 0) / 60000)}m`,
    itemDisplayName: item => item?.zhName || item?.name || '',
    itemSubLabel: item => item?.baseType || ''
  }
  const StubLoot = { setup: () => () => Vue.h('div', { class: 'run-loot-stub' }) }
  const compileSfc = (relativePath, id, extraScope = {}) => {
    const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
    const { descriptor } = parse(source)
    const compiled = compileScript(descriptor, { id, inlineTemplate: true, genDefaultAs: 'component' }).content
      .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
      .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '')
    const scope = {
      Vue,
      useMapTrackerStore: () => store,
      ElMessage: { error() {}, success() {}, warning() {} },
      ElMessageBox: { confirm, prompt: async () => ({ value: '' }) },
      toggleMapTrackerLootTracking: async (targetStore, nextEnabled) => {
        const target = nextEnabled === true
        const current = targetStore?.snapshot?.settings?.enhancements?.loot === true
        if (target === current) return { changed: false, canceled: false, enabled: current }
        if (target) {
          try {
            await confirm(
              '开启自动入库收益统计后，一键入库需要逐格读取物品信息，入库速度会变慢。确认开启吗？',
              '开启自动入库收益统计',
              { type: 'warning', confirmButtonText: '确认开启', cancelButtonText: '取消' }
            )
          } catch (error) {
            if (error === 'cancel' || error === 'close') return { changed: false, canceled: true, enabled: false }
            throw error
          }
        }
        await targetStore.setEnhancement('loot', target)
        return { changed: true, canceled: false, enabled: target }
      },
      Refresh: {},
      QuestionFilled: {},
      mapLabel,
      MapTrackerRunLootList: StubLoot,
      ...formatters,
      ...extraScope
    }
    return new Function(...Object.keys(scope), `${compiled}; return component`)(...Object.values(scope))
  }
  const MapTrackerLiveStrip = compileSfc('../src/domains/mapTracker/components/MapTrackerLiveStrip.vue', 'dashboard-live-strip')
  const MapTrackerRunsTable = compileSfc('../src/domains/mapTracker/components/MapTrackerRunsTable.vue', 'dashboard-runs-table')
  const MapTrackerLootTrendPanel = compileSfc('../src/domains/mapTracker/components/MapTrackerLootTrendPanel.vue', 'dashboard-loot-trend')
  const component = compileSfc('../src/domains/mapTracker/MapTrackerDashboard.vue', 'dashboard-test', {
    MapTrackerLiveStrip,
    MapTrackerRunsTable,
    MapTrackerLootTrendPanel
  })
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: type => node(type), createText: text => node('text', text), createComment: text => node('comment', text),
    setText: (target, text) => { target.text = text }, setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, previous, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) { if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1) },
    parentNode: target => target.parent, nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })
  const root = node('root'); const app = renderer.createApp(component)
  for (const name of ['el-alert', 'el-switch', 'el-button', 'el-table', 'el-table-column', 'el-tag', 'el-input', 'el-checkbox', 'el-tooltip', 'el-icon']) {
    app.component(name, { setup: (_, { attrs, slots }) => () => Vue.h('div', attrs, name === 'el-table-column' ? [] : slots.default?.()) })
  }
  app.component('el-empty', {
    props: ['description'],
    setup: (props, { attrs, slots }) => () => Vue.h('div', attrs, [props.description || '', ...(slots.default?.() || [])])
  })
  const radioGroupValueKey = Symbol('radioGroupValue')
  const radioGroupUpdateKey = Symbol('radioGroupUpdate')
  app.component('el-radio-group', {
    props: ['modelValue'],
    emits: ['update:modelValue', 'change'],
    setup(props, { attrs, slots, emit }) {
      Vue.provide(radioGroupValueKey, Vue.computed(() => props.modelValue))
      Vue.provide(radioGroupUpdateKey, value => { emit('update:modelValue', value); emit('change', value) })
      return () => Vue.h('div', attrs, slots.default?.())
    }
  })
  app.component('el-radio-button', {
    props: ['value', 'label'],
    setup(props, { attrs, slots }) {
      const current = Vue.inject(radioGroupValueKey)
      const update = Vue.inject(radioGroupUpdateKey)
      const optionValue = Vue.computed(() => (props.value !== undefined ? props.value : props.label))
      return () => Vue.h('button', {
        ...attrs,
        'aria-pressed': current?.value === optionValue.value,
        onClick: () => update?.(optionValue.value)
      }, slots.default?.())
    }
  })
  const tabsValueKey = Symbol('tabsValue')
  const tabsUpdateKey = Symbol('tabsUpdate')
  app.component('el-tabs', {
    props: ['modelValue'],
    emits: ['update:modelValue', 'tab-change'],
    setup(props, { attrs, slots, emit }) {
      Vue.provide(tabsValueKey, Vue.computed(() => props.modelValue))
      Vue.provide(tabsUpdateKey, value => { emit('update:modelValue', value); emit('tab-change', value) })
      return () => Vue.h('div', attrs, slots.default?.())
    }
  })
  app.component('el-tab-pane', {
    props: ['name', 'label'],
    setup(props, { attrs, slots }) {
      const current = Vue.inject(tabsValueKey)
      const update = Vue.inject(tabsUpdateKey)
      return () => Vue.h('div', { ...attrs, 'data-tab-name': props.name }, [
        Vue.h('button', {
          'aria-selected': current?.value === props.name,
          onClick: () => update?.(props.name)
        }, slots.label ? slots.label() : (props.label || props.name)),
        ...(current?.value === props.name ? (slots.default?.() || []) : [])
      ])
    }
  })
  app.mount(root)
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  return { app, root, text, find: predicate => flatten(root).find(predicate), buttons: () => flatten(root).filter(target => target.type === 'button') }
}

test('实际 Vue 组件支持统一五维范围、四核心指标与三页签切换', async (t) => {
  const now = new Date(2026, 8, 7, 12).getTime()
  const iso = value => new Date(value).toISOString()
  const runs = [1, 2].map(id => ({ id: String(id), areaName: '墓地', mapTier: 16, startedAt: iso(now - id * 3600000), endedAt: iso(now - id * 1800000), activeDurationMs: 60000 * id, costChaos: 10 }))
  const stashEvents = [
    { id: 'e1', runId: '1', name: 'Chaos Orb', unitChaos: 1, quantity: 10, recordedAt: iso(now - 1800000) },
    { id: 'e2', runId: '2', name: 'Chaos Orb', unitChaos: 1, quantity: 20, recordedAt: iso(now - 3600000) }
  ]
  const store = Vue.reactive({
    snapshot: { settings: { enabled: true, enhancements: { loot: true } }, summary: buildDashboardSummary({ runs, stashEvents, now }) },
    enabled: true, paused: false, busy: false, activeRun: null,
    isInternational: true, refreshingPrices: false, displayUnit: 'chaos', chaosPerDivine: 150,
    valuation: { league: 'Standard', defaultMapCostChaos: 0 },
    priceStatus: { updatedAt: iso(now), reason: '' }, error: ''
  })
  const view = mountDashboard(store); t.after(() => view.app.unmount())
  const button = label => view.buttons().find(target => view.text(target).trim().startsWith(label))
  const click = async label => { button(label).props.onClick(); await Vue.nextTick() }
  assert.equal(button('今日经验'), undefined)
  assert.equal(button('今日').props['aria-pressed'], true)
  assert.equal(button('每张图明细').props['aria-selected'], true)
  assert.equal(view.find(target => target.props['aria-label'] === '每张图刷图明细').props.data.length, 2)
  await click('按地图汇总')
  assert.equal(view.find(target => target.props['aria-label'] === '按地图统计对比').props.data[0].count, 2)
  await click('掉落与趋势')
  assert.equal(view.find(target => target.props['aria-label'] === '汇总掉落物品价值榜').props.data[0].quantity, 30)
  await click('1h')
  assert.equal(button('1h').props['aria-pressed'], true)
  store.snapshot.summary = buildDashboardSummary({ now })
  await Vue.nextTick()
  assert.match(view.text(view.root), /所选时段暂无已计价收益数据/)
})

test('关闭追踪收起统计并保留设置和历史入口，重开恢复统计', async t => {
  const store = Vue.reactive({
    snapshot: { settings: {}, summary: {} }, enabled: true, paused: false, busy: false, activeRun: null,
    isInternational: false, refreshingPrices: false, displayUnit: 'chaos', chaosPerDivine: 0,
    valuation: { league: '', defaultMapCostChaos: 0 }, priceStatus: { reason: '' }, error: ''
  })
  const view = mountDashboard(store); t.after(() => view.app.unmount())
  assert.ok(view.find(target => target.props['aria-label'] === '核心刷图指标'))
  store.enabled = false; await Vue.nextTick()
  assert.equal(view.find(target => target.props['aria-label'] === '核心刷图指标'), undefined)
  assert.match(view.text(view.root), /刷图设置/); assert.match(view.text(view.root), /历史战绩/)
  store.enabled = true; await Vue.nextTick()
  assert.ok(view.find(target => target.props['aria-label'] === '核心刷图指标'))
})

test('今日刷图内自动入库收益统计开关开启前弹窗提示速度变慢，取消不变更、确认后开启、关闭直接生效', async t => {
  const calls = []
  let confirmMode = 'cancel'
  const store = Vue.reactive({
    snapshot: { settings: { enabled: true, enhancements: { loot: false } }, summary: {} },
    enabled: true, paused: false, busy: false, activeRun: null,
    isInternational: false, refreshingPrices: false, displayUnit: 'chaos', chaosPerDivine: 0,
    valuation: { league: '', defaultMapCostChaos: 0 }, priceStatus: { reason: '' }, error: '',
    async setEnhancement(key, value) {
      calls.push([key, value])
      store.snapshot.settings.enhancements[key] = value
    }
  })
  const prompts = []
  const view = mountDashboard(store, {
    confirm: async (message, title, options) => {
      prompts.push({ message, title, options })
      if (confirmMode === 'cancel') throw 'cancel'
    }
  })
  t.after(() => view.app.unmount())

  const lootSwitch = view.find(target => target.props['data-testid'] === 'map-tracker-loot-switch')
  assert.ok(lootSwitch, '今日刷图模块应展示自动入库收益统计开关')
  assert.equal(lootSwitch.props['active-text'], '自动入库收益统计')
  assert.equal(lootSwitch.props['model-value'], false)

  // 点击开启但取消 -> 保持关闭
  await lootSwitch.props.onChange(true)
  await Vue.nextTick()
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].message, /逐格读取物品信息/)
  assert.match(prompts[0].message, /入库速度会变慢/)
  assert.equal(calls.length, 0)
  assert.equal(store.snapshot.settings.enhancements.loot, false)

  // 点击开启并确认 -> 正式开启
  confirmMode = 'confirm'
  await lootSwitch.props.onChange(true)
  await Vue.nextTick()
  assert.equal(prompts.length, 2)
  assert.deepEqual(calls, [['loot', true]])
  assert.equal(store.snapshot.settings.enhancements.loot, true)

  // 关闭时直接关闭，不重复弹窗
  await lootSwitch.props.onChange(false)
  await Vue.nextTick()
  assert.equal(prompts.length, 2)
  assert.deepEqual(calls, [['loot', true], ['loot', false]])
  assert.equal(store.snapshot.settings.enhancements.loot, false)
})
})()

// === Merged from mapTrackerLabels.test.js ===
await (async () => {
  const test = _m12_test
  const assert = _m12_assert
  const readFileSync = _m12_readFileSync
  const mapLabel = _m12_mapLabel
  const parseClientLogLine = _m12_parseClientLogLine
test('最近事件与刷图界面共用区域名称转换', () => {
  assert.equal(mapLabel('MapWorldsCemetery'), '晨曦墓地')
  assert.equal(mapLabel('Cemetery'), '晨曦墓地')
  assert.equal(mapLabel('MapWorldsMuseum'), '古博物馆')
  assert.equal(mapLabel('墓地'), '墓地')
  assert.equal(mapLabel(''), '')
  const settings = [
    readFileSync(new URL('../src/domains/settings/SettingsView.vue', import.meta.url), 'utf8'),
    readFileSync(new URL('../src/domains/settings/panels/SystemSettingsPanel.vue', import.meta.url), 'utf8')
  ].join('\n')
  assert.ok(settings.includes('进入 ${mapLabel(event.areaId)}'))
})

test('剧情城镇卡鲁海滩显示中文且不推算地图阶级', () => {
  assert.equal(mapLabel('2_11_endgame_town'), '卡鲁海滩')
  assert.equal(mapLabel('2 11 endgame town'), '卡鲁海滩')
  const event = parseClientLogLine('2026/09/07 10:00:00 [INFO Client 1] Generating level 69 area "2_11_endgame_town" with seed 123')
  assert.equal(event.areaLevel, 69)
  assert.equal(event.mapTier, null)
})

test('扩展地图名称目录并保留异界地图阶级', () => {
  assert.equal(mapLabel('MapWorldsBeach'), '危岩海滩')
  assert.equal(mapLabel('MapWorldsCrimsonTemple'), '玫红神殿')
  assert.equal(parseClientLogLine('2026/09/07 10:00:00 [INFO Client 1] Generating level 69 area "MapWorldsBeach"').mapTier, 2)
})

test('功能区域和藏身处保留具体名称且不作为异界地图', () => {
  for (const name of ['KalguuranSettlersLeague', 'Kalguuran Settlers League']) {
    assert.equal(mapLabel(name), '君锋镇')
  }
  assert.equal(mapLabel('1_5_town'), '狱卒之塔')
  assert.equal(mapLabel('监守高塔'), '狱卒之塔')
  assert.equal(mapLabel('HeistHub'), '黄金港')
  assert.equal(mapLabel('HideoutLush'), '苍翠藏身处')
  assert.equal(mapLabel('Coastal Hideout'), '海岸藏身处')
  for (const id of ['KalguuranSettlersLeague', 'HeistHub', 'HideoutLush']) {
    assert.equal(parseClientLogLine(`2026/09/07 10:00:00 [INFO Client 1] Generating level 68 area "${id}"`).mapTier, null)
  }
})
})()

// === Merged from mapTrackerNames.test.js ===
await (async () => {
  const test = _m13_test
  const assert = _m13_assert
  const mkdtemp = _m13_mkdtemp
  const mkdir = _m13_mkdir
  const writeFile = _m13_writeFile
  const readFile = _m13_readFile
  const rm = _m13_rm
  const os = _m13_os
  const path = _m13_path
  const classifyArea = _m13_classifyArea
  const normalizeMapName = _m13_normalizeMapName
  const MapTrackerRepository = _m13_MapTrackerRepository
  const buildDashboardSummary = _m13_buildDashboardSummary
  const mapLabel = _m13_mapLabel
test('编年史目录与旧名称转换避免地图混淆且重复转换稳定', () => {
  for (const [id, old, expected] of [
    ['Strand', '滨海山丘', '致命岩滩'], ['Atoll', '环礁', '滨海山丘'],
    ['Reef', '珊瑚遗迹', '危机海礁'], ['Museum', '博物馆', '古博物馆'],
    ['Desert', '荒漠', '贫瘠之地']
  ]) {
    assert.equal(classifyArea(`MapWorlds${id}`).areaName, expected)
    assert.equal(normalizeMapName(`MapWorlds${id}`, old), expected)
    assert.equal(normalizeMapName(`MapWorlds${id}`, expected), expected)
    assert.equal(mapLabel(expected), expected)
  }
  assert.equal(mapLabel('滨海山丘'), '滨海山丘')
  assert.equal(classifyArea('MapWorldsCrimsonTemple').areaName, '玫红神殿')
  assert.equal(normalizeMapName('MapWorldsUnknown', '未知自定义名称'), '未知自定义名称')
})

test('磁盘历史及活动记录在筛选统计导出前更新名称且不改写源文件', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-name-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repository = new MapTrackerRepository(root)
  const records = ['Strand', 'Atoll'].map((id, index) => ({
    id: String(index), areaId: `MapWorlds${id}`, areaName: '滨海山丘',
    startedAt: '2026-09-08T01:00:00.000Z', endedAt: '2026-09-08T01:10:00.000Z', activeDurationMs: 600000
  }))
  const shard = repository.shardPath(records[0])
  await mkdir(path.dirname(shard), { recursive: true })
  const original = JSON.stringify({ schemaVersion: 1, runs: records })
  await writeFile(shard, original)
  await writeFile(repository.activePath, JSON.stringify({ run: records[0] }))
  assert.equal((await repository.getActiveRun()).areaName, '致命岩滩')
  assert.equal((await repository.query({ map: '致命岩滩' })).total, 1)
  assert.equal((await repository.query({ map: '滨海山丘' })).total, 1)
  const { runs } = await repository.all()
  const summary = buildDashboardSummary({ runs, now: Date.parse('2026-09-08T04:00:00.000Z') })
  assert.match(JSON.stringify(summary), /致命岩滩/)
  assert.match(JSON.stringify(summary), /滨海山丘/)
  const output = path.join(root, 'export.csv')
  await repository.exportCsv({}, output)
  assert.match(await readFile(output, 'utf8'), /致命岩滩/)
  assert.equal(await readFile(shard, 'utf8'), original)
})

test('v1 旧版含黑名单异界图与海图预设升级后保留黑名单优先，新建预设默认白名单优先', () => {
  const legacyAtlas = _m7_cleanMigratedMapConfig({
    match: {
      blacklist: ['元素反射'],
      whitelist: ['额外宝箱']
    }
  })
  assert.equal(legacyAtlas.match.listPriority, 'blacklist')

  const legacyChart = _m7_cleanMigratedChartConfig({
    match: {
      blacklist: ['无法回复']
    }
  })
  assert.equal(legacyChart.match.listPriority, 'blacklist')

  const freshAtlas = _m7_createDefaultMapConfig()
  assert.equal(freshAtlas.match.listPriority, 'whitelist')
})

test('历史战绩 36 条数据验证后端分页、每页条数、筛选、越界页码自动回退与删空尾页回退', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'map-pagination-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repository = new MapTrackerRepository(root)
  const service = new _m9_MapTrackerService({ repository })
  const maps = [
    { areaId: 'MapWorldsCrimsonTemple', areaName: '玫红神殿', mapTier: 16, areaLevel: 83 },
    { areaId: 'MapWorldsCemetery', areaName: '晨曦墓地', mapTier: 16, areaLevel: 83 },
    { areaId: 'MapWorldsSanctuary', areaName: '没落圣所', mapTier: 17, areaLevel: 84 }
  ]
  const baseMs = Date.parse('2026-09-10T12:00:00.000Z')
  const runs = Array.from({ length: 36 }, (_, idx) => {
    const meta = maps[idx % maps.length]
    const startedAt = new Date(baseMs - (idx + 1) * 600000).toISOString()
    const endedAt = new Date(baseMs - (idx + 1) * 600000 + 240000).toISOString()
    return _m9_createMapRun({
      id: `run-${String(idx + 1).padStart(2, '0')}`,
      ...meta,
      startedAt,
      endedAt,
      activeDurationMs: 240000,
      costChaos: 40 + (idx % 3) * 10,
      manualAdjustments: [{ id: `adj-${idx + 1}`, label: '掉落收益', chaosValue: 100 + idx * 10, quantity: 1 }],
      deaths: idx % 2,
      portalsUsed: 1 + (idx % 3)
    })
  })
  const shard = repository.shardPath(runs[0])
  await mkdir(path.dirname(shard), { recursive: true })
  await writeFile(shard, JSON.stringify({ schemaVersion: 1, runs }))

  const expectedGrossChaos = runs.reduce((sum, r) => sum + r.manualAdjustments[0].chaosValue, 0)
  const expectedCostChaos = runs.reduce((sum, r) => sum + r.costChaos, 0)
  const expectedNetChaos = expectedGrossChaos - expectedCostChaos

  // 1. 默认每页 25 条：第 1 页 25 条、第 2 页 11 条，合并无重复且统计一致
  const p1 = await service.query({ page: 1, pageSize: 25 })
  const p2 = await service.query({ page: 2, pageSize: 25 })
  assert.equal(p1.total, 36)
  assert.equal(p1.page, 1)
  assert.equal(p1.pageSize, 25)
  assert.equal(p1.items.length, 25)
  assert.equal(p1.summary.count, 36)
  assert.equal(p1.summary.grossChaos, expectedGrossChaos)
  assert.equal(p1.summary.costChaos, expectedCostChaos)
  assert.equal(p1.summary.netChaos, expectedNetChaos)

  assert.equal(p2.total, 36)
  assert.equal(p2.page, 2)
  assert.equal(p2.items.length, 11)
  assert.equal(p2.summary.count, 36)
  assert.equal(p2.summary.grossChaos, expectedGrossChaos)
  assert.equal(p2.summary.netChaos, expectedNetChaos)
  const mergedIds = new Set([...p1.items, ...p2.items].map(r => r.id))
  assert.equal(mergedIds.size, 36)

  // 2. 切换每页 15 条（15 / 15 / 6）与每页 50 条（36）
  const s15p1 = await service.query({ page: 1, pageSize: 15 })
  const s15p2 = await service.query({ page: 2, pageSize: 15 })
  const s15p3 = await service.query({ page: 3, pageSize: 15 })
  assert.deepEqual([s15p1.items.length, s15p2.items.length, s15p3.items.length], [15, 15, 6])
  assert.equal(s15p3.total, 36)
  assert.equal(s15p3.summary.count, 36)

  const s50 = await service.query({ page: 1, pageSize: 50 })
  assert.equal(s50.items.length, 36)
  assert.equal(s50.total, 36)
  assert.equal(s50.page, 1)

  // 3. 地图筛选与统计同步收敛
  const filtered = await service.query({ map: '玫红神殿', page: 1, pageSize: 25 })
  assert.equal(filtered.total, 12)
  assert.equal(filtered.items.length, 12)
  assert.equal(filtered.summary.count, 12)

  // 4. 越界页码自动钳制到末页，不返回空表格
  const overflow = await service.query({ page: 9, pageSize: 25 })
  assert.equal(overflow.page, 2)
  assert.equal(overflow.items.length, 11)
  assert.equal(overflow.total, 36)
  const repoOverflow = await repository.query({ page: 9, pageSize: 25 })
  assert.equal(repoOverflow.page, 2)
  assert.equal(repoOverflow.items.length, 11)

  // 5. 删空第 2 页全部 11 条后，继续请求第 2 页自动回退至有效末页（第 1 页）且返回 25 条
  for (const run of p2.items) {
    await repository.deleteRun(run.id)
  }
  const afterDeleteLastPage = await service.query({ page: 2, pageSize: 25 })
  assert.equal(afterDeleteLastPage.total, 25)
  assert.equal(afterDeleteLastPage.page, 1)
  assert.equal(afterDeleteLastPage.items.length, 25)
  const repoAfterDeleteLastPage = await repository.query({ page: 2, pageSize: 25 })
  assert.equal(repoAfterDeleteLastPage.total, 25)
  assert.equal(repoAfterDeleteLastPage.page, 1)
  assert.equal(repoAfterDeleteLastPage.items.length, 25)

  // 6. 全部清空后继续请求第 2 页仍返回第 1 页空列表
  for (const run of p1.items) {
    await repository.deleteRun(run.id)
  }
  const afterClearAll = await service.query({ page: 2, pageSize: 25 })
  assert.equal(afterClearAll.total, 0)
  assert.equal(afterClearAll.page, 1)
  assert.equal(afterClearAll.items.length, 0)
})

test('历史战绩抽屉 Vue 组件用 36 条数据验证翻页、切换每页条数不双发查询与删空尾页自动回退', async t => {
  const Vue = _m11_Vue
  let allRuns = Array.from({ length: 36 }, (_, idx) => ({
    id: `drawer-run-${idx + 1}`,
    areaId: idx % 2 === 0 ? 'MapWorldsCrimsonTemple' : 'MapWorldsSanctuary',
    areaName: idx % 2 === 0 ? 'MapWorldsCrimsonTemple' : 'MapWorldsSanctuary',
    mapTier: idx % 2 === 0 ? 16 : 17,
    areaLevel: idx % 2 === 0 ? 83 : 84,
    startedAt: new Date(Date.parse('2026-09-10T12:00:00.000Z') - (idx + 1) * 300000).toISOString(),
    endedAt: new Date(Date.parse('2026-09-10T12:00:00.000Z') - (idx + 1) * 300000 + 180000).toISOString(),
    activeDurationMs: 180000,
    lootCount: 20 + idx,
    grossChaos: 300 + idx * 5,
    costChaos: 50,
    netChaos: 250 + idx * 5,
    deaths: 0,
    portalsUsed: 1,
    endReason: 'hideout',
    items: []
  }))
  const queryCalls = []
  const store = Vue.reactive({
    snapshot: { historyRevision: 1 },
    displayUnit: 'chaos',
    chaosPerDivine: 185,
    history: { items: [], total: 0, page: 1, pageSize: 25, errors: [], summary: null },
    refresh: async () => {},
    query: async (input = {}) => {
      queryCalls.push({ ...input })
      const pageSize = Math.min(100, Math.max(1, Number(input.pageSize) || 25))
      const total = allRuns.length
      const totalPages = Math.max(1, Math.ceil(total / pageSize))
      const page = Math.min(totalPages, Math.max(1, Number(input.page) || 1))
      const items = allRuns.slice((page - 1) * pageSize, page * pageSize)
      const totalLoot = allRuns.reduce((s, r) => s + r.lootCount, 0)
      const grossChaos = allRuns.reduce((s, r) => s + r.grossChaos, 0)
      const costChaos = allRuns.reduce((s, r) => s + r.costChaos, 0)
      const result = {
        items,
        total,
        page,
        pageSize,
        errors: [],
        summary: {
          count: total,
          totalLoot,
          totalDurationMs: total * 180000,
          averageDurationMs: 180000,
          grossChaos,
          costChaos,
          netChaos: grossChaos - costChaos,
          avgGrossChaos: total > 0 ? grossChaos / total : 0,
          avgNetChaos: total > 0 ? (grossChaos - costChaos) / total : 0,
          chaosPerHour: 5000,
          netChaosPerHour: 4000,
          chaosPerDivine: 185
        }
      }
      store.history = result
      return result
    }
  })

  const source = _m11_readFileSync(new URL('../src/domains/mapTracker/MapTrackerDrawer.vue', import.meta.url), 'utf8')
  const { descriptor } = _m11_parse(source)
  const compiled = _m11_compileScript(descriptor, { id: 'drawer-pagination-test', inlineTemplate: true, genDefaultAs: 'component' }).content
    .replace(/import \{([^}]+)\} from ["']vue["'];?/g, (_, names) => `const {${names.replace(/\s+as\s+/g, ':')}} = Vue;`)
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '')
  const StubPass = { setup: (_, { attrs, slots }) => () => Vue.h('div', attrs, slots.default?.()) }
  const formatters = await import('../src/domains/mapTracker/formatters.js')
  let drawerEmit = null
  const ElDrawerStub = {
    props: ['modelValue', 'title', 'size'],
    emits: ['update:modelValue', 'open'],
    setup(props, { emit, slots }) {
      drawerEmit = emit
      Vue.watch(() => props.modelValue, (open) => {
        if (open) emit('open')
      })
      return () => Vue.h('div', { 'data-slot': 'el-drawer' }, slots.default?.())
    }
  }
  let paginationProps = null
  let paginationEmit = null
  const ElPaginationStub = {
    props: ['total', 'currentPage', 'pageSize', 'pageSizes', 'layout'],
    emits: ['update:current-page', 'update:page-size', 'change'],
    setup(props, { emit }) {
      paginationProps = props
      paginationEmit = emit
      // 模拟 Element Plus 分页组件：total 缩减导致当前页越界时回退页码，并触发 change
      const pageCount = Vue.computed(() => Math.max(1, Math.ceil((props.total || 0) / (props.pageSize || 25))))
      Vue.watch(pageCount, (val) => {
        if (props.currentPage > val) emit('update:current-page', val)
      })
      Vue.watch([() => props.currentPage, () => props.pageSize], ([page, size]) => {
        emit('change', page, size)
      }, { flush: 'post' })
      return () => Vue.h('div', { 'data-slot': 'el-pagination' }, `共 ${props.total} 条 · 第 ${props.currentPage} / ${pageCount.value} 页`)
    }
  }
  const ElTableStub = {
    props: ['data', 'rowKey'],
    setup(props, { slots }) {
      return () => {
        const columns = slots.default?.() || []
        const actionColumn = columns.find(v => v?.props?.label === '操作')
        return Vue.h('table', {}, [
          Vue.h('tbody', {}, (props.data || []).map((row) =>
            Vue.h('tr', { key: row.id, 'data-row-id': row.id }, [
              Vue.h('td', {}, row.id),
              Vue.h('td', {}, actionColumn?.children?.default?.({ row }) || null)
            ])
          ))
        ])
      }
    }
  }
  const ElButtonStub = {
    setup(_, { attrs, slots }) {
      return () => Vue.h('button', attrs, slots.default?.())
    }
  }
  const scope = {
    Vue,
    ElMessage: { success: () => {}, error: () => {} },
    ElMessageBox: { confirm: async () => 'confirm' },
    useMapTrackerStore: () => store,
    electronApi: {
      mapTracker: {
        remove: async (id) => {
          allRuns = allRuns.filter(r => r.id !== id)
          return { success: true }
        },
        exportCsv: async () => ({ success: true, data: { count: allRuns.length } })
      }
    },
    MapTrackerRunLootList: StubPass,
    QuestionFilled: {},
    mapLabel,
    ...formatters
  }
  const component = new Function(...Object.keys(scope), `${compiled}; return component`)(...Object.values(scope))
  const node = (type, text = '') => ({ type, text, props: {}, children: [], parent: null })
  const renderer = Vue.createRenderer({
    createElement: type => node(type), createText: text => node('text', text), createComment: text => node('comment', text),
    setText: (target, text) => { target.text = text }, setElementText: (target, text) => { target.text = text; target.children = [] },
    patchProp: (target, key, previous, value) => { target.props[key] = value },
    insert(target, parent, anchor) {
      if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
      target.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) { if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1) },
    parentNode: target => target.parent, nextSibling: target => target.parent?.children[target.parent.children.indexOf(target) + 1]
  })
  const open = Vue.ref(false)
  const root = node('root')
  const app = renderer.createApp({ setup: () => () => Vue.h(component, { modelValue: open.value }) })
  app.directive('loading', {})
  app.component('ElDrawer', ElDrawerStub)
  app.component('ElForm', StubPass)
  app.component('ElFormItem', StubPass)
  app.component('ElInput', StubPass)
  app.component('ElDatePicker', StubPass)
  app.component('ElButton', ElButtonStub)
  app.component('ElTooltip', StubPass)
  app.component('ElIcon', StubPass)
  app.component('ElAlert', StubPass)
  app.component('ElTable', ElTableStub)
  app.component('ElTableColumn', StubPass)
  app.component('ElPagination', ElPaginationStub)
  app.mount(root)
  t.after(() => app.unmount())
  const flatten = target => [target, ...target.children.flatMap(flatten)]
  const text = target => target.text + target.children.map(text).join('')
  const tbodyRows = () => {
    const tbody = flatten(root).find(n => n.type === 'tbody')
    return tbody ? tbody.children.filter(n => n.type === 'tr') : []
  }
  const flush = async () => { await new Promise(r => setImmediate(r)); await Vue.nextTick(); await new Promise(r => setImmediate(r)) }

  // 1. 打开抽屉 -> 默认第 1 页，每页 25 条，只发 1 次请求，渲染 25 行
  open.value = true
  await flush()
  assert.ok(drawerEmit)
  assert.equal(queryCalls.length, 1)
  assert.equal(tbodyRows().length, 25)
  assert.equal(paginationProps.total, 36)
  assert.equal(paginationProps.currentPage, 1)
  assert.equal(paginationProps.pageSize, 25)
  assert.match(text(root), /共 36 条 · 第 1 \/ 2 页/)

  // 2. 翻到第 2 页 -> 渲染剩余 11 行
  paginationEmit('update:current-page', 2)
  await flush()
  assert.equal(tbodyRows().length, 11)
  assert.equal(paginationProps.currentPage, 2)
  assert.match(text(root), /共 36 条 · 第 2 \/ 2 页/)

  // 3. 模拟切换每页 15 条（同时触发 update:page-size 与 update:current-page=1）-> 只发 1 次请求，渲染 15 行
  const callsBeforeSize15 = queryCalls.length
  paginationEmit('update:page-size', 15)
  paginationEmit('update:current-page', 1)
  await flush()
  assert.equal(queryCalls.length - callsBeforeSize15, 1)
  assert.equal(tbodyRows().length, 15)
  assert.equal(paginationProps.currentPage, 1)
  assert.equal(paginationProps.pageSize, 15)
  assert.match(text(root), /共 36 条 · 第 1 \/ 3 页/)

  // 4. 翻到第 3 页 -> 渲染 6 行
  paginationEmit('update:current-page', 3)
  await flush()
  assert.equal(tbodyRows().length, 6)
  assert.equal(paginationProps.currentPage, 3)

  // 5. 在第 3 页切换每页 50 条（总页数从 3 缩至 1，触发 update:page-size 与 update:current-page=1）-> 只发 1 次请求，渲染全部 36 行
  const callsBeforeSize50 = queryCalls.length
  paginationEmit('update:page-size', 50)
  paginationEmit('update:current-page', 1)
  await flush()
  assert.equal(queryCalls.length - callsBeforeSize50, 1)
  assert.equal(tbodyRows().length, 36)
  assert.equal(paginationProps.currentPage, 1)
  assert.equal(paginationProps.pageSize, 50)

  // 6. 切回每页 25 条、剩余 26 条并翻到第 2 页（仅 1 条记录），删除该条后自动回退到第 1 页且不重复查询
  allRuns = allRuns.slice(0, 26)
  paginationEmit('update:page-size', 25)
  await flush()
  paginationEmit('update:current-page', 2)
  await flush()
  assert.equal(tbodyRows().length, 1)
  assert.equal(paginationProps.currentPage, 2)
  const deleteButton = flatten(tbodyRows()[0]).find(n => n.type === 'button')
  assert.ok(deleteButton?.props?.onClick)
  const callsBeforeDelete = queryCalls.length
  await deleteButton.props.onClick()
  await flush()
  assert.equal(queryCalls.length - callsBeforeDelete, 1)
  assert.equal(paginationProps.total, 25)
  assert.equal(paginationProps.currentPage, 1)
  assert.equal(tbodyRows().length, 25)
  assert.match(text(root), /共 25 条 · 第 1 \/ 1 页/)
})
})()
