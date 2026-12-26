import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizePuzzleRegionMetadata, validatePuzzleRegionEnvironment } from '../shared/puzzleConfig.js'

const rawSource = relativePath => readFileSync(new URL(relativePath, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PUZZLE_VIEW_FILES = [
  '../src/domains/puzzle/PuzzleView.vue',
  '../src/domains/puzzle/components/PuzzleRegionPanel.vue',
  '../src/domains/puzzle/components/PuzzleInventoryCard.vue',
  '../src/domains/puzzle/components/PuzzleSolutionCard.vue',
  '../src/domains/puzzle/components/PuzzleDialogs.vue'
]
const PUZZLE_STORE_FILES = [
  '../src/stores/puzzle.js',
  '../src/stores/puzzle/stateNormalizers.js',
  '../src/stores/puzzle/solverController.js',
  '../src/stores/puzzle/calibrationActions.js'
]
const source = relativePath => {
  if (relativePath === '../src/domains/puzzle/PuzzleView.vue') return PUZZLE_VIEW_FILES.map(rawSource).join('\n')
  if (relativePath === '../src/stores/puzzle.js') return PUZZLE_STORE_FILES.map(rawSource).join('\n')
  return rawSource(relativePath)
}

const metadata = {
  displayId: 'old-id',
  scaleFactor: 1.5,
  displayPhysicalBounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  selectedRegion: { left: -700, top: 100, right: -100, bottom: 1050 },
  capturedAt: '2026-08-03T00:00:00.000Z'
}

test('海图区域保留物理坐标，并在相同显示环境中跨 display id 恢复', () => {
  assert.deepEqual(normalizePuzzleRegionMetadata(metadata), metadata)
  const result = validatePuzzleRegionEnvironment(metadata, [{
    id: 'new-id',
    scaleFactor: 1.5,
    physicalBounds: { x: -1920, y: 0, width: 1920, height: 1080 }
  }])
  assert.equal(result.valid, true)
})

test('显示器分辨率、DPI、区域尺寸和区域越界变化均被明确拒绝', () => {
  const changedDpi = validatePuzzleRegionEnvironment(metadata, [{
    scaleFactor: 1.25,
    physicalBounds: { x: -1920, y: 0, width: 1920, height: 1080 }
  }])
  assert.equal(changedDpi.code, 'DISPLAY_ENVIRONMENT_CHANGED')

  const outOfBounds = validatePuzzleRegionEnvironment(metadata, [{
    scaleFactor: 1.5,
    physicalBounds: { x: 0, y: 0, width: 1920, height: 1080 }
  }])
  assert.equal(outOfBounds.code, 'DISPLAY_ENVIRONMENT_CHANGED')

  const tooSmall = validatePuzzleRegionEnvironment({
    ...metadata,
    selectedRegion: { left: 0, top: 0, right: 119, bottom: 199 }
  })
  assert.equal(tooSmall.code, 'REGION_TOO_SMALL')
})

test('IPC、preload、渲染 API、路由和主进程服务使用同一分析协议', () => {
  const ipc = source('../electron/modules/ipc/puzzle.js')
  const preload = source('../electron/preload.cjs')
  const api = source('../src/api/electron.js')
  const main = source('../electron/bootstrap/createServices.js')
  const router = source('../src/router/index.js')
  const runtime = source('../src/features/installFeatureRuntime.js')

  for (const channel of ['puzzle-pick-inventory-region', 'puzzle-analyze', 'puzzle-clear-region']) {
    assert.match(ipc, new RegExp(channel))
    assert.match(preload, new RegExp(channel))
  }
  assert.match(preload, /puzzle-analysis-updated/)
  assert.match(api, /pickInventoryRegion:/)
  assert.match(api, /onAnalysisUpdated:/)
  assert.match(main, /new PuzzleAnalysisService/)
  assert.match(source('../electron/modules/puzzle/service.js'), /if \(this\.busy\)[\s\S]*ANALYSIS_BUSY/)
  assert.match(source('../electron/modules/puzzle/service.js'), /async analyze[\s\S]*requireGameForeground: true/)
  assert.match(source('../electron/modules/puzzle/service.js'), /region: metadata\.selectedRegion,[\s\S]*displayBounds: metadata\.displayPhysicalBounds/)
  assert.match(source('../electron/modules/puzzle/service.js'), /requestedPages[\s\S]*\[1, 2\][\s\S]*pages: results/)
  assert.doesNotMatch(source('../src/utils/scriptService.js'), /puzzleAnalyze: startPuzzleAnalysis/)
  const puzzleView = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(puzzleView, /@click="startAnalysis"/)
  assert.doesNotMatch(puzzleView, /puzzleShortcut|puzzleAnalyze|也可按.*触发|快捷键.*识别两页/)
  assert.match(router, /path: '\/puzzle'/)
  assert.match(runtime, /router\.push\('\/puzzle'\)/)
})

test('海图本机校准的仓储、IPC、页面识别和自动放入使用同一协议', () => {
  const ipc = source('../electron/modules/ipc/puzzle.js')
  const preload = source('../electron/preload.cjs')
  const api = source('../src/api/electron.js')
  const main = source('../electron/bootstrap/createServices.js')
  const service = source('../electron/modules/puzzle/service.js')
  const auto = source('../src/assets/scripts/puzzle_auto_place.py')
  for (const channel of ['puzzle-calibration-list', 'puzzle-calibration-save', 'puzzle-calibration-remove', 'puzzle-calibration-reset']) {
    assert.match(ipc, new RegExp(channel))
    assert.match(preload, new RegExp(channel))
  }
  assert.match(api, /listCalibration:/)
  assert.match(api, /saveCalibration:/)
  assert.match(main, /new PuzzleCalibrationRepository\(serverMode.dataPath\('puzzle-calibration'\)\)/)
  assert.match(service, /calibrationSamples: this\.calibrationSamples\(\)/)
  assert.match(auto, /calibration_samples = config\.get\("calibrationSamples"\) or \[\]/)
  assert.match(auto, /"inventory",[\s\S]*calibration_samples=calibration_samples,[\s\S]*recognition=/)
  assert.doesNotMatch(auto, /config\.get\("recognition"\)/)
})

test('清空已选区域贯通 IPC、preload、渲染 API、服务与页面', () => {
  const ipc = source('../electron/modules/ipc/puzzle.js')
  const preload = source('../electron/preload.cjs')
  const api = source('../src/api/electron.js')
  const service = source('../electron/modules/puzzle/service.js')
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')

  assert.match(ipc, /service\.clearRegion\(type\)/)
  assert.match(preload, /clearPuzzleRegion: \(type\) => ipcRenderer\.invoke\('puzzle-clear-region', type\)/)
  assert.match(api, /clearRegion: \(type\) => window\.electronAPI\.clearPuzzleRegion\?\.\(type\)/)
  assert.match(api, /clearRegion: \(\) => Promise\.resolve\(\{ success: true \}\)/)
  assert.match(service, /clearRegion\(type = 'inventory'\)[\s\S]*previewPath\(regionType\)[\s\S]*fs\.unlinkSync/)
  assert.match(service, /const previewFor = \(metadata, type\) =>[\s\S]*normalizePuzzleRegionMetadata\(metadata\) \? this\.readPreview\(type\) : ''/)
  assert.match(store, /let regionClearGeneration = 0/)
  assert.match(store, /function clearRegion\(type = 'inventory'\)[\s\S]*inventoryRegionMetadata\.value = null[\s\S]*regionClearGeneration \+= 1[\s\S]*resetInventoryAnalysisState\(\)/)
  assert.match(store, /if \(regionClearGeneration !== clearGeneration\)[\s\S]*REGION_CLEARED/)
  const clearBlock = store.match(/async function clearRegion[\s\S]*?\n  \}/)?.[0] || ''
  assert.doesNotMatch(clearBlock, /analyzing/)
  assert.match(store, /atlasRegionMetadata\.value = null/)
  assert.match(store, /previews\.value\[type\] = ''/)
  assert.match(store, /await loadConfiguration\(\)[\s\S]*previews\.value\[type\] = ''\n    return \{ success: true \}/)
  assert.match(view, /:disabled="executing \|\| analyzing \|\| probingBorder \|\| !config\.metadata"[\s\S]*?:title="clearRegionTitle\(config\)"[\s\S]*?@click="clearRegion\(config\.type\)"\s*>清空已选/)
  assert.match(view, /function clearRegionTitle\(config\)[\s\S]*尚未框选区域/)
  assert.doesNotMatch(view, /typeof store\.clearRegion/)
})

test('仓库编辑、边缘词缀、来源高亮和 100 个上限均由页面状态联动', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(store, /solutionLimit: 100/)
  assert.match(store, /solveWithWorker/)
  assert.match(store, /function updateSlot/)
  assert.match(store, /async function updateBorderMod/)
  assert.match(view, /仅展示前 100 个/)
  assert.match(view, /currentSourceSlots/)
  assert.match(view, /openBorderModDialog/)
  assert.doesNotMatch(view, /3 秒|delayMs/)
})

test('碎片右键逆时针旋转且角度修正按最新状态异步重算', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /store\.updateSlotOrientation\(slot\.row, slot\.column, slot\.orientation - step\)/)
  assert.match(view, /右键“逆时针旋转角度”/)
  const store = source('../src/stores/puzzle.js')
  const orientation = store.match(/function updateSlotOrientation\([\s\S]*?\n  \}/)?.[0] || ''
  assert.match(orientation, /recompute\(\)/)
  const typeUpdate = store.match(/function updateSlot\([\s\S]*?\n  \}/)?.[0] || ''
  assert.match(typeUpdate, /recompute\(\)/)
})

test('待确认与已拼入海图来源格具有独立且可叠加样式', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /class="uncertain-mark">\?<\/em>/)
  const uncertain = view.match(/\.inventory-slot\.uncertain\s*\{([^}]*)\}/)?.[1] || ''
  assert.match(uncertain, /border-style: dashed/)
  assert.match(uncertain, /background: var\(--surface-2\)/)
  const selected = view.match(/\.inventory-slot\.selected\s*\{([^}]*)\}/)?.[1] || ''
  assert.match(selected, /border-width: 5px/)
  assert.match(selected, /border-color: var\(--el-color-primary\)/)
  assert.doesNotMatch(selected, /background|box-shadow/)
  assert.match(view, /\.inventory-slot\.selected\.uncertain\s*\{/)
  assert.match(view, /\.source-index\s*\{[\s\S]*color: var\(--el-color-primary\)/)
})

test('已知形状的未知词缀使用独立角标且不替代形状与既有角标', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /<PuzzleGlyph v-if="slot\.occupied"/)
  assert.match(view, /slot\.occupied && slot\.mods\?\.status === 'unknown'[^>]*class="mod-unknown-mark"[^>]*aria-label="词缀未知">词\?<\/em>/)
  assert.match(view, /v-else-if="slot\.candidate" class="candidate-mark">\?<\/span>/)
  const modUnknown = view.match(/\.mod-unknown-mark\s*\{([^}]*)\}/)?.[1] || ''
  assert.match(modUnknown, /left: 50%/)
  assert.match(modUnknown, /top: 2px/)
  assert.match(modUnknown, /color: var\(--el-color-warning\)/)
  assert.match(view, /\.source-index\s*\{/)
  assert.match(view, /\.orientation-badge\s*\{/)
  assert.match(view, /\.uncertain-mark\s*\{/)
})

test('碎片仓库由列宽撑开十行方格，避免百分比行高使警告重叠', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const grid = view.match(/\.inventory-grid\s*\{([^}]*)\}/)?.[1] || ''
  const shell = view.match(/\.inventory-slot-shell\s*\{([^}]*)\}/)?.[1] || ''
  const slot = view.match(/\.inventory-slot\s*\{([^}]*)\}/)?.[1] || ''

  assert.match(grid, /--inventory-grid-gap:\s*4px/)
  assert.match(grid, /grid-template-columns:\s*repeat\(6,\s*minmax\(0,\s*1fr\)\)/)
  assert.doesNotMatch(grid, /--inventory-cell-size|grid-auto-rows/)
  assert.match(grid, /gap:\s*var\(--inventory-grid-gap\)/)
  assert.doesNotMatch(shell, /height:\s*100%/)
  assert.match(shell, /aspect-ratio:\s*1/)
  assert.match(slot, /height:\s*100%/)
  assert.doesNotMatch(slot, /aspect-ratio/)
})

test('单段边缘词缀在状态层原子更新、持久化并触发最新重算', () => {
  const store = source('../src/stores/puzzle.js')
  const update = store.match(/async function updateBorderMod\([\s\S]*?\n  \}/)?.[0] || ''
  assert.match(update, /BORDER_EDGE_IDS\.includes\(exitId\)/)
  assert.match(update, /BORDER_MODS_BY_LINES\.get/)
  assert.match(update, /rawTexts: \[\]/)
  assert.match(update, /persistRegions\(\)/)
  assert.match(update, /await recompute\(\)/)
  assert.doesNotMatch(store, /requiredExits|forbiddenExits|clearExitConstraints/)
})

test('十二个出口打开固定目录词缀弹窗且右键不产生状态交互', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.equal((view.match(/@contextmenu\.prevent>{{ id }}<\/button>/g) || []).length, 4)
  assert.equal((view.match(/@click="\$emit\('edit-border-mod', id\)"/g) || []).length, 4)
  assert.match(view, /@edit-border-mod="handleEditBorderMod"[\s\S]*?openBorderModDialog\(exitId\)/)
  assert.match(view, /v-model="borderModDialogVisible"[\s\S]*v-model="selectedBorderModIndex"[\s\S]*filterable/)
  assert.match(view, /BORDER_CHART_MODS[\s\S]*\.filter\(option => option\.label\)/)
  assert.match(view, /清空词缀[\s\S]*取消[\s\S]*确认/)
  assert.match(view, /borderModEditingDisabled = computed\(\(\) => executing\.value \|\| analyzing\.value \|\| probingBorder\.value \|\| resumeIndex\.value > 0\)/)
  assert.doesNotMatch(view, /toggleRequiredExit|toggleForbiddenExit|清空出口状态/)
})

test('九宫格无解状态区分数量和类型组合并提供醒目反馈', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')

  assert.match(view, /v-if="solutionFeedback"[\s\S]*:title="solutionFeedback\.title"[\s\S]*:description="solutionFeedback\.description"[\s\S]*type="warning"[\s\S]*:closable="false"/)
  assert.match(view, /v-if="solutionFeedback" type="warning">无可用方案<\/el-tag>[\s\S]*v-else-if="result\.score !== null" type="success">外周出口/)

  assert.match(view, /result\.value\.error === 'INSUFFICIENT_FRAGMENTS'[\s\S]*9 - occupiedCount\.value[\s\S]*当前识别到 \$\{occupiedCount\.value\} 块，还差 \$\{missingCount\} 块/)
  assert.match(view, /kind: 'combination'[\s\S]*现有碎片类型组合无法拼成完整九宫格[\s\S]*补充其他类型/)
  assert.match(view, /count-card total[\s\S]*result\.error === 'INSUFFICIENT_FRAGMENTS'/)
  assert.match(view, /\.count-card\.total\.insufficient[\s\S]*var\(--el-color-warning\)/)

  assert.match(store, /result\.value\.error === 'INSUFFICIENT_FRAGMENTS'[\s\S]*可用碎片不足 9 块，还差 \$\{Math\.max\(0, 9 - occupiedCount\.value\)\} 块/)
  assert.match(store, /result\.value\.error === 'NO_SOLUTION'\) return '现有碎片类型组合无法拼成完整九宫格'/)
  assert.doesNotMatch(view, /出口限制|清空出口状态/)

  assert.match(view, /response\?\.success && (?:props\.solutionFeedback|solutionFeedback\.value)[\s\S]*ElMessage\.warning\((?:props\.solutionFeedback|solutionFeedback\.value)\.title\)[\s\S]*else if \(response\?\.success\) \{[\s\S]*词缀识别跳过[\s\S]*else ElMessage\.success\('海图碎片识别完成'\)/)
})

test('重算期间仅在最优方案卡片显示 loading，且不人为延长计算', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /solutionIndex,\n\s*solving,\n\s*analyzing,/)
  assert.match(view, /const loadingVisible = computed\(\(\) => solving\.value\)/)
  assert.match(view, /class="solution-card" shadow="never"[\s\S]*v-if="loadingVisible" class="solution-loading-mask"[\s\S]*is-loading[\s\S]*正在计算最优方案…/)
  assert.match(view, /\.solution-card\s*\{\s*position:\s*relative;\s*\}/)
  assert.match(view, /\.solution-loading-mask\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?inset:\s*0;[\s\S]*?z-index:\s*2000;/)
  assert.doesNotMatch(view, /v-loading/)
  assert.doesNotMatch(view, /loadingVisible\.value = false/)
  assert.doesNotMatch(view, /puzzle-module|module-loading-mask/)
  assert.match(store, /function waitForNextPaint\(\)[\s\S]*requestAnimationFrame\(\(\) => requestAnimationFrame\(resolve\)\)[\s\S]*setTimeout\(resolve, 16\)/)
  assert.match(store, /async function recompute\(\)[\s\S]*solving\.value = true[\s\S]*await waitForNextPaint\(\)/)
  assert.match(store, /finally \{\n\s*if \(requestId === solveRequestId\) solving\.value = false\n\s*\}/)
})

test('两个框选入口分别位于对应配置卡而非页面顶部', () => {
  const rootView = rawSource('../src/domains/puzzle/PuzzleView.vue')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const pageHeading = rootView.slice(rootView.indexOf('<div class="page-heading">'), rootView.indexOf('<el-tabs'))
  assert.doesNotMatch(pageHeading, /框选碎片仓库|框选海图区|自动识别两页|自动放入|recognitionStrength/)
  assert.match(view, /class="configuration-actions"[\s\S]*:disabled="executing \|\| analyzing \|\| probingBorder" @click="pickRegion\(config\.type\)"/)
  assert.match(view, /type: 'inventory'[\s\S]*pickLabel: '框选碎片仓库'/)
  assert.match(view, /type: 'atlas'[\s\S]*pickLabel: '框选海图区'/)
})

test('本机校准控件归入碎片仓库，方案动作按新布局归入最优方案', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const inventoryHeader = view.match(/<el-card class="inventory-card"[\s\S]*?<template #header>([\s\S]*?)<\/template>/)?.[1] || ''
  const solutionHeader = view.match(/<el-card class="solution-card"[\s\S]*?<template #header>([\s\S]*?)<\/template>/)?.[1] || ''
  const solutionCard = view.slice(view.indexOf('<el-card class="solution-card"'), view.indexOf('</el-card>', view.indexOf('<el-card class="solution-card"')))
  const chartActions = solutionCard.slice(solutionCard.indexOf('<div class="chart-action-stack">'), solutionCard.indexOf('<p v-if="currentSolution" class="total-note">'))
  const exitTitleRow = solutionCard.slice(solutionCard.indexOf('<div class="exit-title-row">'), solutionCard.indexOf('<p class="exit-help">'))

  assert.match(inventoryHeader, /@click="\$emit\('open-guided-calibration'\)"[\s\S]*校准本机素材/)
  assert.match(inventoryHeader, /@click="\$emit\('open-calibration-dialog'\)"[\s\S]*素材管理/)
  assert.match(view, /@open-guided-calibration="guidedCalibrationVisible = true"/)
  assert.match(view, /<PuzzleCalibrationWizard v-model="guidedVisibleModel"/)
  assert.doesNotMatch(inventoryHeader, /recognitionStrength|敏感|严格/)
  assert.match(inventoryHeader, /@click="startAnalysis"[\s\S]*自动识别两页/)
  assert.doesNotMatch(inventoryHeader, /startAutoPlacement|stopAutoPlacement/)
  assert.doesNotMatch(solutionHeader, /startAutoPlacement|stopAutoPlacement/)
  assert.match(chartActions, /type="primary"[\s\S]*@click="handleProbeBorderMods"[\s\S]*识别边缘词缀[\s\S]*type="success"[\s\S]*@click="startAutoPlacement"[\s\S]*自动放入[\s\S]*type="warning"[\s\S]*@click="completeCurrentChart"[\s\S]*当前海图已完成/)
  assert.match(chartActions, /@click="stopAutoPlacement">停止自动放入/)
  assert.match(chartActions, /chart-action-options[\s\S]*<el-checkbox :model-value="autoProbeBorderMods"[\s\S]*完成后自动识别/)
  assert.match(chartActions, /auto-blocked-reason[\s\S]*autoPlaceBlockedReason/)
  assert.match(solutionCard, /<\/template>\s*<div class="chart-action-stack">/)
  assert.match(chartActions, /chart-steps[\s\S]*识别边缘词缀[\s\S]*自动放入[\s\S]*当前海图已完成/)
  assert.match(exitTitleRow, /<strong>边缘词缀<\/strong>/)
})

test('最优方案支持收益策略并明确相对分口径', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const rewards = source('../src/domains/puzzle/voyageRewards.js')
  const solver = source('../src/domains/puzzle/solver.js')
  assert.match(view, /v-model="selectedRewardStrategy"/)
  assert.match(view, /VOYAGE_REWARD_MODE_OPTIONS/)
  assert.match(rewards, /\{ id: 'auto', label: '最高收益自动切换'/)
  assert.match(view, /相对收益 \{\{ result\.rewardScore \}\}/)
  assert.match(view, /QuestionFilled/)
  assert.match(view, /不代表实际掉落量或通货价格/)
  assert.match(view, /当前自动选择：\{\{ effectiveRewardStrategyLabel \}\}/)
  assert.match(store, /slots: availableSlots\.value,[\s\S]*edges: edges\.value,[\s\S]*strategy: rewardStrategy\.value/)
  assert.match(store, /function setRewardStrategy\(strategy\)[\s\S]*persistRegions\(\)[\s\S]*recompute\(\)/)
  assert.match(solver, /sourceSlots: assignSourceSlots\(solution, slots, \{ strategy: effectiveStrategy \|\| 'balanced', edges \}\)/)
  assert.match(store, /if \(response\.borderMods\) \{[\s\S]*applyBorderMods\(response\.borderMods\)[\s\S]*persistRegions\(\)[\s\S]*await recompute\(\)/)
})

test('两个区域配置模块独立折叠并按区域数据初始化', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /const regionExpanded = reactive\(\{[\s\S]*inventory: !inventoryRegionMetadata\.value[\s\S]*atlas: !atlasRegionMetadata\.value/)
  assert.match(view, /@click="toggleRegion\(config\.type\)"[\s\S]*regionExpanded\[config\.type\] \? '收起' : '展开'/)
  assert.match(view, /<el-collapse-transition>[\s\S]*v-show="regionExpanded\[config\.type\]" class="configuration-body"/)
  assert.match(view, /response\?\.success[\s\S]*regionExpanded\[type\] = false[\s\S]*已保存/)
  assert.match(view, /response\?\.success[\s\S]*regionExpanded\[type\] = true[\s\S]*已清空/)
})

test('区域配置操作项统一使用左侧标签到按钮的间距', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const actions = view.match(/\.configuration-actions\s*\{([^}]*)\}/)?.[1] || ''

  assert.match(actions, /gap:\s*8px/)
  assert.match(view, /\.configuration-actions > \.el-button \+ \.el-button\s*\{\s*margin-left:\s*0;\s*\}/)
})

test('低置信度碎片保留警告但仍参与海图求解与来源分配', () => {
  const store = source('../src/stores/puzzle.js')
  const solver = source('../src/domains/puzzle/solver.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(store, /counts: counts\.value/)
  assert.match(solver, /sourceSlots: assignSourceSlots\(solution, slots/)
  assert.doesNotMatch(store, /剩余来源碎片存在待确认项/)
  assert.match(view, /auto-blocked-reason/)
  assert.match(view, /\{\{ autoPlaceBlockedReason \}\}/)
})

test('识别任务运行时自动放入保持互斥', () => {
  const store = source('../src/stores/puzzle.js')
  const blockedReason = store.match(/const autoPlaceBlockedReason = computed\(\(\) => \{([\s\S]*?)\n  \}\)/)?.[1] || ''
  assert.match(blockedReason, /analyzing\.value[\s\S]*海图识别正在进行/)
  assert.match(blockedReason, /probingBorder\.value[\s\S]*边缘词缀识别正在进行/)
})

test('完成当前海图扣除来源碎片并基于剩余碎片重算', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const ipc = source('../electron/modules/ipc/puzzle.js')
  const preload = source('../electron/preload.cjs')
  const api = source('../src/api/electron.js')
  const service = source('../electron/modules/puzzle/service.js')

  const action = store.match(/async function completeCurrentChart\(\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(action, /currentSolution\.value\.sourceSlots/)
  assert.match(action, /emptySlots\(page\)\[index\]/)
  assert.doesNotMatch(action, /requiredExits|forbiddenExits/)
  assert.match(action, /execution\.value = \{ status: 'idle'/)
  assert.match(action, /solutionIndex\.value = 0/)
  assert.match(action, /recompute\(\)/)
  assert.match(action, /completeChart\?\.\(\)/)
  assert.match(store, /completeCurrentChart,/)

  assert.match(view, /solution-pager[\s\S]*chart-complete-row[\s\S]*type="warning" :disabled="executing \|\| analyzing \|\| probingBorder \|\| solving \|\| !currentSolution" @click="completeCurrentChart">\s*当前海图已完成\s*<\/el-button>/)
  const headingActions = view.match(/<div class="heading-actions">([\s\S]*?)<\/div>/)?.[1] || ''
  assert.doesNotMatch(headingActions, /completeCurrentChart/)
  const handler = view.match(/async function completeCurrentChart\(\) \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(handler, /store\.completeCurrentChart\(\)/)
  assert.match(handler, /已扣除当前海图 9 块碎片，剩余 \$\{occupiedCount\.value\} 块已重新计算/)
  assert.match(handler, /response\.borderProbe/)
  assert.match(handler, /边缘词缀已清空，请点击“识别边缘词缀”/)
  assert.doesNotMatch(handler, /confirm/)

  assert.match(ipc, /puzzle-complete-chart/)
  assert.match(preload, /completePuzzleChart: \(\) => ipcRenderer\.invoke\('puzzle-complete-chart'\)/)
  assert.match(api, /completeChart: \(\) => window\.electronAPI\.completePuzzleChart\?\.\(\)/)
  assert.match(api, /completeChart: \(\) => Promise\.resolve\(\{ success: true \}\)/)
  assert.match(service, /resetExecution\(\) \{[\s\S]*status: 'idle'[\s\S]*publishExecution\(\{ event: 'reset' \}\)/)
})

test('独立边缘词缀识别通道贯通 IPC、preload、API 与服务', () => {
  const ipc = source('../electron/modules/ipc/puzzle.js')
  const preload = source('../electron/preload.cjs')
  const api = source('../src/api/electron.js')
  const service = source('../electron/modules/puzzle/service.js')

  assert.match(ipc, /puzzle-probe-border-mods[\s\S]*service\.probeBorderMods\(payload \|\| \{\}\)/)
  assert.match(preload, /probePuzzleBorderMods: \(request\) => ipcRenderer\.invoke\('puzzle-probe-border-mods', request\)/)
  assert.match(api, /probeBorderMods: \(request\) => window\.electronAPI\.probePuzzleBorderMods\?\.\(craftingIpcPayload\(request\)\)/)
  assert.match(api, /probeBorderMods: \(\) => Promise\.resolve\(\{ success: false[\s\S]*ELECTRON_REQUIRED/)
  assert.match(service, /async probeBorderMods\(\{ atlasRegionMetadata \} = \{\}\)/)
  assert.match(service, /async runBorderProbe\(normalizeAtlas, feedbackSessionId = null, onStarted = null\)/)
  assert.match(service, /AUTO_PLACEMENT_BUSY/)
  const fragmentMods = service.match(/async probeFragmentMods\([\s\S]*?\n  \}/)?.[0] || ''
  assert.doesNotMatch(fragmentMods, /runBorderProbe|atlasMetadata/)
  const runProbe = service.match(/runProbe\(config, feedbackSessionId = null, onStarted = null\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(runProbe, /if \(line\.startsWith\('RESULT '\)\)[\s\S]*resultLine = line/)
  assert.match(runProbe, /parseProbe\.flush\(\)/)
  assert.match(runProbe, /OC_DISABLE_DOT_ACCESS_WARNING/)
  assert.match(runProbe, /slice\(-2000\)/)
})

test('边缘词缀识别结束后恢复主窗口前台且早期校验失败不触发', () => {
  const service = source('../electron/modules/puzzle/service.js')
  const manager = source('../electron/modules/window/manager.js')
  const foreground = source('../electron/modules/window/foregroundRestore.js')
  const probe = service.match(/async probeBorderMods\(\{ atlasRegionMetadata \} = \{\}\)[\s\S]*?\n  \}/)?.[0] || ''
  const finallyBlock = probe.match(/finally \{([\s\S]*?)\n    \}/)?.[1] || ''

  assert.match(manager, /export function restoreMainWindowToForeground\(\) \{[\s\S]*?windowActivation\?\.activateMain/)
  assert.match(foreground, /window\.show\(\)[\s\S]*window\.moveTop\?\.\(\)[\s\S]*window\.focus\(\)/)
  assert.match(foreground, /window\.isFocused\?\.\(\)[\s\S]*window\.minimize\(\)[\s\S]*window\.restore\(\)/)
  assert.doesNotMatch(foreground, /setAlwaysOnTop/)
  assert.match(finallyBlock, /this\.automationLock\?\.release\(MOD_PROBE_OWNER\)/)
  assert.match(finallyBlock, /if \(automationStarted\) await this\.windowActivation\?\.activateMain/)
  assert.equal((probe.match(/windowActivation\?\.activateMain/g) || []).length, 1)
  assert.ok(probe.indexOf("if (this.busy) return fail") < probe.indexOf('let automationStarted = false'))

  const analyze = service.match(/async analyze\([\s\S]*?\n  \}/)?.[0] || ''
  assert.match(analyze, /runAnalyzer\([\s\S]*?\(\) => \{ automationStarted = true \}\)/)
  assert.match(analyze, /finally \{[\s\S]*?if \(automationStarted\) await this\.windowActivation\?\.activateMain/)
  const publish = service.match(/publish\(payload\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.doesNotMatch(publish, /restoreMainWindowToForeground/)
})

test('边缘 OCR 使用 DPI 捕获、固定等待后单帧采样并直接执行共享匹配器', () => {
  const service = source('../electron/modules/puzzle/service.js')
  const geometry = source('../shared/chartEdgeGeometry.js')
  const probe = source('../src/assets/scripts/chart_mods_probe.py')
  const borderProbe = service.match(/async runBorderProbe\(normalizeAtlas, feedbackSessionId = null, onStarted = null\)[\s\S]*?\n  \}/)?.[0] || ''
  const scanBorderTexts = probe.match(/def scan_border_texts\(config: dict\[str, Any\]\) -> dict\[str, Any\]:[\s\S]*?(?=\n\ndef main\(\))/)?.[0] || ''
  const result = service.match(/function borderModResult\(lines\) \{([\s\S]*?)\n\}/)?.[1] || ''

  assert.match(borderProbe, /width: 800, height: 800, offsetY: 0/)
  assert.match(borderProbe, /scaleFactor: normalizeAtlas\.scaleFactor/)
  assert.match(borderProbe, /displayBounds: normalizeAtlas\.displayPhysicalBounds/)
  assert.match(borderProbe, /computeBorderEdgeTargets\(normalizeAtlas\.selectedRegion, normalizeAtlas\.displayPhysicalBounds\)/)
  assert.doesNotMatch(borderProbe, /computeBorderEdgeTargets\([^\n]*scaleFactor/)
  assert.match(borderProbe, /mode: 'border', edges/)
  assert.match(geometry, /DEFAULT_EDGE_OFFSET_RATIO = 0\.06/)
  assert.match(geometry, /offsetX = Math\.round\(width \* ratio\)/)
  assert.match(geometry, /offsetY = Math\.round\(height \* ratio\)/)
  assert.match(borderProbe, /settleMs: 300/)
  assert.match(borderProbe, /borderModResult\(borderTextsFor\(borderResponse\?\.edges\?\.\[edge\.id\]\)\)/)
  assert.match(borderProbe, /if \(borderResponse\?\.success === false\) \{[\s\S]*throw codedError\('BORDER_PROBE_FAILED'/)
  assert.doesNotMatch(borderProbe, /waitTimeoutMs|retryEdges|enhanced/)
  assert.doesNotMatch(service, /stableBorderResult|bestEvidenceSample|chooseBestBorderMatch/)

  assert.match(result, /matchBorderMods\(lines\)/)
  assert.match(result, /status: 'unknown'[\s\S]*rawTexts: lines/)
  assert.match(probe, /def target_text_roi/)
  assert.match(probe, /def border_edge_texts/)
  assert.match(probe, /anchor: tuple\[float, float\] \| None = None/)
  assert.match(probe, /anchor = \(float\(edge\["x"\]\) - monitor\["left"\], float\(edge\["y"\]\) - monitor\["top"\]\)/)
  assert.match(probe, /move_cursor\(int\(edge\["x"\]\), int\(edge\["y"\]\)\)[\s\S]*border_edge_texts/)
  assert.match(scanBorderTexts, /for index, edge in enumerate\(edges\):/)
  assert.doesNotMatch(scanBorderTexts, /sorted\(|\.sort\(/)
  assert.doesNotMatch(probe, /frame_signature|advance_hover_stability|sample_target_frames/)
})

test('自动识别只采集碎片词缀并返回兼容的边缘跳过字段', () => {
  const service = source('../electron/modules/puzzle/service.js')
  const store = source('../src/stores/puzzle.js')
  const fragmentMods = service.match(/async probeFragmentMods\([\s\S]*?\n  \}/)?.[0] || ''
  const analyze = service.match(/async analyze\([\s\S]*?\n  \}/)?.[0] || ''
  const storeAnalyze = store.match(/async function analyze\([\s\S]*?\n  \}/)?.[0] || ''

  assert.match(fragmentMods, /return \{ fragmentMods, fragmentProbe: fragmentStats, borderMods: null, borderProbe: this\.emptyProbeStats\(true, 'SKIPPED_BY_REQUEST'\) \}/)
  assert.match(fragmentMods, /catch \(copyError\)[\s\S]*fragmentStats\.reason = String\(copyError\?\.message \|\| copyError\)/)
  assert.doesNotMatch(fragmentMods, /runBorderProbe|normalizeAtlas|atlasMetadata/)
  assert.match(analyze, /await this\.probeFragmentMods\(/)
  assert.doesNotMatch(analyze, /atlasRegionMetadata|probeChartMods|runBorderProbe/)
  assert.doesNotMatch(storeAnalyze, /atlasRegionMetadata/)
  assert.match(store, /function applyBorderMods\(borderMods\) \{[\s\S]*if \(!borderMods \|\| typeof borderMods !== 'object'\) return/)
})

test('完成后自动识别默认开启、持久化并接入完成流程', () => {
  const store = source('../src/stores/puzzle.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const config = source('../shared/puzzleConfig.js')

  assert.match(config, /autoProbeBorderMods: value\.autoProbeBorderMods !== false/)
  assert.match(store, /const autoProbeBorderMods = ref\(loaded\.autoProbeBorderMods !== false\)/)
  assert.match(store, /autoProbeBorderMods: autoProbeBorderMods\.value/)
  const action = store.match(/async function completeCurrentChart\(\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(action, /if \(autoProbeBorderMods\.value\)[\s\S]*await probeBorderMods\(\)/)
  const probe = store.match(/async function probeBorderMods\([^)]*\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(probe, /probingBorder\.value = true/)
  assert.match(probe, /applyBorderMods\(response\.borderMods\)/)
  assert.match(probe, /probingBorder\.value = false/)
  assert.match(store, /function setAutoProbeBorderMods\(enabled\)[\s\S]*persistRegions\(\)/)
  assert.match(view, /:loading="probingBorder && !borderProbeProgressText"[\s\S]*handleProbeBorderMods[\s\S]*识别边缘词缀/)
  assert.match(view, /borderProbeProgressText = computed/)
  assert.match(view, /<el-checkbox :model-value="autoProbeBorderMods" @change="handleAutoProbeChange">完成后自动识别<\/el-checkbox>/)
  assert.match(view, /:disabled="executing \|\| analyzing \|\| probingBorder \|\| solving \|\| !currentSolution" @click="completeCurrentChart">\s*当前海图已完成/)
  assert.match(action, /if \(executing\.value \|\| analyzing\.value \|\| probingBorder\.value \|\| solving\.value\)/)
  assert.match(view, /async function handleProbeBorderMods\(\)[\s\S]*store\.probeBorderMods\(\)/)
  assert.match(view, /function handleAutoProbeChange\(value\)[\s\S]*setAutoProbeBorderMods/)
})

test('手动把碎片格子改为空格时清除已识别词缀', () => {
  const store = source('../src/stores/puzzle.js')
  const action = store.match(/function updateSlot\([\s\S]*?\n  \}/)?.[0] || ''
  assert.match(action, /mods: occupied \? pageState\.slots\[index\]\.mods : null/)
})

test('碎片悬浮使用 Element Plus 浮层并覆盖缺失数据', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const store = source('../src/stores/puzzle.js')
  const service = source('../electron/modules/puzzle/service.js')
  assert.match(view, /<el-tooltip[\s\S]*slotTooltipLines\(slot\)/)
  assert.doesNotMatch(view, /:title="slotTitle\(slot\)"/)
  assert.match(store, /rawText: typeof value\.rawText === 'string'/)
  assert.match(service, /rawText: modText \? modText\.slice\(0, 600\) : ''/)
  assert.match(service, /fragmentMods\[cell\.key\] = unknownFragmentMod\(\)/)
})

test('最优方案九宫格悬浮展示对应来源碎片词缀', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /<el-tooltip[\s\S]*v-for="cell in displayCells"[\s\S]*solutionCellTooltipLines\(cell\)/)
  assert.match(view, /function solutionCellSlot\(cellIndex\)[\s\S]*currentSourceSlots\.value\.find\((?:source|item) => (?:source|item)\.cellIndex === cellIndex\)[\s\S]*inventoryPages\.value\[page\]/)
  assert.match(view, /function solutionCellTooltipLines\(cell\)[\s\S]*fragmentModTooltipLines\(slot\.mods\)/)
})

test('部分边缘识别失败时显示准确数量和边缘编号', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /formatBorderProbeFeedback/)
  assert.match(view, /ElMessage\.warning\(feedback\.text\)/)
})

test('未知边缘悬停附带本次 OCR 原文，无原文时仅显示未知', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  const edgeLines = view.match(/function edgeModLines\(id\) \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(edgeLines, /词缀：未知/)
  assert.match(edgeLines, /edge\.rawTexts/)
  assert.match(edgeLines, /edge\.status === 'matched' && edge\.mod[\s\S]*edge\.mod\.lines/)
  assert.doesNotMatch(edgeLines, /上一次|previous/)
})

test('重新框选仓库时只清空双页结果，单页识别只由服务重置执行进度', () => {  const store = source('../src/stores/puzzle.js')
  const service = source('../electron/modules/puzzle/service.js')
  const reset = store.match(/function resetInventoryAnalysisState\(\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(reset, /inventoryPages\.value = \{ 1: emptyInventoryPage\(1\), 2: emptyInventoryPage\(2\) \}/)
  assert.match(reset, /result\.value = emptyResult\(\)/)
  assert.match(reset, /execution\.value = \{ status: 'idle'/)
  assert.match(reset, /error\.value = null/)
  assert.doesNotMatch(reset, /edges\.value|edgesRecognized\.value/)
  assert.match(store, /inventoryTabPoints\.value = normalizePuzzleTabPoints\(\)[\s\S]*resetInventoryAnalysisState\(\)/)
  assert.match(store, /atlasRegionMetadata\.value = null[\s\S]*resetBorderAnalysisState\(\)/)
  assert.match(service, /if \(resetExecution\)[\s\S]*event: 'reset'/)
})

test('分析推送只负责页面通知，不重复应用 invoke 已返回的识别结果', () => {
  const store = source('../src/stores/puzzle.js')
  const listener = store.match(/function listen\(onUpdated\)\s*\{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.match(listener, /onAnalysisUpdated/)
  assert.doesNotMatch(listener, /applyAnalysis/)
})

test('方案海图使用边框盒模型且为底部出口保留独立轨道', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /\.solution-shell\s*\{[\s\S]*?grid-template-rows:\s*30px auto 30px;/)
  assert.match(view, /\.solution-cell\s*\{[\s\S]*?box-sizing:\s*border-box;/)
  assert.match(view, /\.bottom-exits\s*\{\s*grid-row:\s*3;/)
})

test('双区域截图预览完整等比例缩放且网格只覆盖图片可见区域', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /v-if="config\.preview"[\s\S]*?class="preview-stage"[\s\S]*?<img[\s\S]*?<i class="preview-grid" \/>[\s\S]*?<\/div>/)
  assert.match(view, /--preview-aspect/)
  assert.match(view, /\.preview-stage\s*\{[\s\S]*?aspect-ratio:\s*var\(--preview-aspect\);/)
  assert.match(view, /--preview-width/)
  assert.match(view, /\.preview-stage\s*\{[\s\S]*?width:\s*min\(100%,\s*var\(--preview-width\)\);/)
  assert.match(view, /\.preview-stage img\s*\{[\s\S]*?object-fit:\s*contain;/)
  assert.doesNotMatch(view, /\.preview-shell img/)
  assert.match(view, /\.preview-shell\s*\{[^}]*background:\s*var\(--surface-2, var\(--bg-tertiary\)\);/)
  assert.doesNotMatch(view, /\.preview-shell\s*\{[^}]*background:\s*var\(--el-fill-color-dark\);/)
})

test('碎片仓库锁按钮未锁定时悬浮显示、锁定后常驻且不冒泡到格子操作', () => {
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(view, /class="slot-lock-button"/)
  assert.match(view, /@click\.stop="toggleSlotLock\(slot\)"/)
  assert.match(view, /@contextmenu\.stop\.prevent/)
  assert.match(view, /locked:\s*isSlotLocked\(slot\)/)
  assert.match(view, /currentPageLockedCount/)
  assert.match(view, /\.slot-lock-button\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/)
  assert.match(view, /\.inventory-slot-shell:hover \.slot-lock-button,[\s\S]*?\.slot-lock-button:focus-visible,[\s\S]*?\.slot-lock-button\.active\s*\{\s*opacity:\s*1;\s*pointer-events:\s*auto;/)
  assert.doesNotMatch(view, /\.inventory-slot-shell:focus-within \.slot-lock-button/)
})

test('浏览器 Worker 求解不禁用仓库编辑且只允许最新请求更新方案', () => {
  const store = source('../src/stores/puzzle.js')
  const worker = source('../src/domains/puzzle/solverWorker.js')
  const view = source('../src/domains/puzzle/PuzzleView.vue')
  assert.match(store, /new Worker\(new URL\('\.\.\/\.\.\/domains\/puzzle\/solverWorker\.js', import\.meta\.url\), \{ type: 'module' \}\)/)
  assert.match(store, /const requestId = \+\+solveRequestId[\s\S]*activeSolve\?\.cancel\(\)/)
  assert.match(store, /requestId !== solveRequestId[\s\S]*return null/)
  assert.match(store, /if \(solving\.value\) return '正在按最新仓库状态计算方案'/)
  assert.match(worker, /self\.onmessage[\s\S]*solvePuzzle\(data\?\.input\)[\s\S]*requestId/)
  assert.doesNotMatch(view, /class="inventory-slot"[\s\S]{0,300}:disabled="[^\"]*solving/)
  assert.doesNotMatch(view, /class="slot-lock-button"[\s\S]{0,300}:disabled="[^\"]*solving/)
})

test('识别资源进入资源清单但测试不触发安装包构建', () => {
  const packageConfig = JSON.parse(source('../package.json'))
  assert.ok(packageConfig.build.extraResources.some(entry => entry.to === 'puzzle_analyzer.py'))
  assert.ok(packageConfig.build.extraResources.some(entry => entry.to === 'puzzle_templates.json'))
  assert.match(
    packageConfig.scripts.test,
    /^(?:node --test(?: --test-concurrency=[1-9]\d*)?|node scripts\/runTests\.js all)$/
  )
})
