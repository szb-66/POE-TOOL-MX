import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  POE_HUD_FAUSTUS_GRID,
  POE_HUD_REFERENCE_HEIGHT,
  captureHudRelativePoint,
  captureHudRelativeRegion,
  estimateFaustusGridRegion,
  normalizeHudRelativeMeta,
  resolveHudRelativePoint,
  resolveHudRelativeRegion
} from '../shared/poeHudGeometry.js'
import {
  buildCraftingRuntimeConfig,
  buildMapRollingRuntimeConfig,
  hasRelativeCraftingPositions
} from '../shared/craftingRuntimeConfig.js'
import { createFaustusRunSnapshot } from '../shared/faustusConfig.js'
import { normalizeFaustusConfig } from '../shared/faustusPricing.js'
import { FaustusManager } from '../electron/modules/faustus/manager.js'
import { normalizeSpecializedPreset } from '../src/utils/specializedCraftingPreset.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepo = (rel) => readFileSync(path.join(projectRoot, rel), 'utf8')

const BASE_1080P = Object.freeze({ left: 0, top: 0, width: 1920, height: 1080 })
const TARGET_VIEWPORTS = Object.freeze([
  { label: '2K 2560x1440', rect: { left: 0, top: 0, width: 2560, height: 1440 } },
  { label: '16:10 2560x1600', rect: { left: 0, top: 0, width: 2560, height: 1600 } },
  { label: '4K 3840x2160', rect: { left: 0, top: 0, width: 3840, height: 2160 } },
  { label: '21:9 超宽屏 3440x1440', rect: { left: 0, top: 0, width: 3440, height: 1440 } },
  { label: '窗口化平移 1920x1080 @ (320, 140)', rect: { left: 320, top: 140, width: 1920, height: 1080 } },
  { label: '窗口化平移+缩放 2560x1440 @ (180, 96)', rect: { left: 180, top: 96, width: 2560, height: 1440 } },
  { label: '副屏负坐标 1920x1080 @ (-1920, 0)', rect: { left: -1920, top: 0, width: 1920, height: 1080 } }
])

function createMockChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}
  child.stdin = { write: () => true, end: () => {} }
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = signal => {
    child.killed = true
    child.signalCode = signal
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0, signal))
    return true
  }
  return child
}

test('poeHudGeometry: 左/右/居中锚定点位跨 2K/16:10/4K/带鱼屏与窗口平移逆映射误差 <= 1px', () => {
  // 1080p 基准下的三类真实点位：
  // 1) 左侧通货仓库改造石 (left 锚定): x=112, y=276
  // 2) 右侧原生背包首格中心 (right 锚定): x=1298, y=614 -> 距右缘 622
  // 3) 中央花园工艺台「工艺」按钮 (center 锚定): x=960, y=732 -> 距中心 0
  const leftCaptured = captureHudRelativePoint({ x: 112, y: 276 }, BASE_1080P)
  const rightCaptured = captureHudRelativePoint({ x: 1298, y: 614 }, BASE_1080P)
  const centerCaptured = captureHudRelativePoint({ x: 960, y: 732 }, BASE_1080P)
  const centerOffsetCaptured = captureHudRelativePoint({ x: 912, y: 520 }, BASE_1080P)

  assert.equal(leftCaptured.x, 112)
  assert.equal(leftCaptured.y, 276)
  assert.equal(leftCaptured.relative.anchor, 'left')
  assert.equal(leftCaptured.relative.normX, 112)
  assert.equal(leftCaptured.relative.normY, 276)

  assert.equal(rightCaptured.relative.anchor, 'right')
  assert.equal(rightCaptured.relative.normX, 622)
  assert.equal(rightCaptured.relative.normY, 614)

  assert.equal(centerCaptured.relative.anchor, 'center')
  assert.equal(centerCaptured.relative.normX, 0)
  assert.equal(centerCaptured.relative.normY, 732)

  assert.equal(centerOffsetCaptured.relative.anchor, 'center')
  assert.equal(centerOffsetCaptured.relative.normX, -48)

  for (const { label, rect } of TARGET_VIEWPORTS) {
    const s = rect.height / POE_HUD_REFERENCE_HEIGHT
    const rightEdge = rect.left + rect.width
    const centerX = rect.left + rect.width / 2

    const leftResolved = resolveHudRelativePoint(leftCaptured, rect)
    assert.equal(leftResolved.source, 'relative', `${label} 左锚定应走相对解析`)
    assert.ok(Math.abs(leftResolved.x - (rect.left + 112 * s)) <= 1, `${label} 左锚定 X 偏差过大`)
    assert.ok(Math.abs(leftResolved.y - (rect.top + 276 * s)) <= 1, `${label} 左锚定 Y 偏差过大`)

    const rightResolved = resolveHudRelativePoint(rightCaptured, rect)
    assert.equal(rightResolved.source, 'relative', `${label} 右锚定应走相对解析`)
    assert.ok(Math.abs(rightResolved.x - (rightEdge - 622 * s)) <= 1, `${label} 右锚定 X 偏差过大`)
    assert.ok(Math.abs(rightResolved.y - (rect.top + 614 * s)) <= 1, `${label} 右锚定 Y 偏差过大`)

    const centerResolved = resolveHudRelativePoint(centerCaptured, rect)
    assert.equal(centerResolved.source, 'relative', `${label} 居中锚定应走相对解析`)
    assert.ok(Math.abs(centerResolved.x - centerX) <= 1, `${label} 居中锚定 X 偏差过大`)
    assert.ok(Math.abs(centerResolved.y - (rect.top + 732 * s)) <= 1, `${label} 居中锚定 Y 偏差过大`)

    const offsetResolved = resolveHudRelativePoint(centerOffsetCaptured, rect)
    assert.ok(Math.abs(offsetResolved.x - (centerX - 48 * s)) <= 1, `${label} 居中偏左 X 偏差过大`)
    assert.ok(Math.abs(offsetResolved.y - (rect.top + 520 * s)) <= 1, `${label} 居中偏左 Y 偏差过大`)

    // 逆映射闭环：在目标分辨率再次采集后映射回 1080p，误差 <= 1px
    const roundTripLeft = resolveHudRelativePoint(captureHudRelativePoint(leftResolved, rect), BASE_1080P)
    const roundTripRight = resolveHudRelativePoint(captureHudRelativePoint(rightResolved, rect), BASE_1080P)
    const roundTripCenter = resolveHudRelativePoint(captureHudRelativePoint(centerResolved, rect), BASE_1080P)
    assert.ok(Math.abs(roundTripLeft.x - 112) <= 1 && Math.abs(roundTripLeft.y - 276) <= 1, `${label} 左锚定逆映射超差`)
    assert.ok(Math.abs(roundTripRight.x - 1298) <= 1 && Math.abs(roundTripRight.y - 614) <= 1, `${label} 右锚定逆映射超差`)
    assert.ok(Math.abs(roundTripCenter.x - 960) <= 1 && Math.abs(roundTripCenter.y - 732) <= 1, `${label} 居中锚定逆映射超差`)
  }
})

test('poeHudGeometry: 左/右/居中区域采集与跨分辨率逆映射误差 <= 1px', () => {
  const leftRegion = captureHudRelativeRegion({ left: 16, top: 171, right: 648, bottom: 803 }, BASE_1080P)
  const rightRegion = captureHudRelativeRegion({ x: 1272, y: 588, width: 630, height: 263 }, BASE_1080P)
  const centerRegion = captureHudRelativeRegion({ left: 760, top: 340, right: 1160, bottom: 740 }, BASE_1080P)

  assert.equal(leftRegion.relative.anchor, 'left')
  assert.equal(rightRegion.relative.anchor, 'right')
  assert.equal(centerRegion.relative.anchor, 'center')

  for (const { label, rect } of TARGET_VIEWPORTS) {
    const s = rect.height / POE_HUD_REFERENCE_HEIGHT
    const rightEdge = rect.left + rect.width
    const centerX = rect.left + rect.width / 2

    const rLeft = resolveHudRelativeRegion(leftRegion, rect)
    assert.equal(rLeft.source, 'relative')
    assert.ok(Math.abs(rLeft.left - (rect.left + 16 * s)) <= 1, `${label} 左区域 left 超差`)
    assert.ok(Math.abs(rLeft.top - (rect.top + 171 * s)) <= 1, `${label} 左区域 top 超差`)
    assert.ok(Math.abs(rLeft.width - 632 * s) <= 1, `${label} 左区域 width 超差`)
    assert.ok(Math.abs(rLeft.height - 632 * s) <= 1, `${label} 左区域 height 超差`)

    const rRight = resolveHudRelativeRegion(rightRegion, rect)
    assert.equal(rRight.source, 'relative')
    assert.ok(Math.abs(rRight.right - (rightEdge - 18 * s)) <= 1, `${label} 右区域 right 超差`)
    assert.ok(Math.abs(rRight.width - 630 * s) <= 1, `${label} 右区域 width 超差`)
    assert.ok(Math.abs(rRight.top - (rect.top + 588 * s)) <= 1, `${label} 右区域 top 超差`)

    const rCenter = resolveHudRelativeRegion(centerRegion, rect)
    assert.equal(rCenter.source, 'relative')
    assert.ok(Math.abs((rCenter.left + rCenter.right) / 2 - centerX) <= 1, `${label} 居中区域 centerX 超差`)
    assert.ok(Math.abs(rCenter.width - 400 * s) <= 1, `${label} 居中区域 width 超差`)

    // 逆映射闭环回 1080p
    const backLeft = resolveHudRelativeRegion(captureHudRelativeRegion(rLeft, rect), BASE_1080P)
    assert.ok(Math.abs(backLeft.left - 16) <= 1 && Math.abs(backLeft.top - 171) <= 1 && Math.abs(backLeft.right - 648) <= 1 && Math.abs(backLeft.bottom - 803) <= 1, `${label} 区域逆映射超差`)
  }
})

test('poeHudGeometry: 向下兼容纯绝对坐标、非法元数据与游戏窗口不可用安全回退', () => {
  // 老用户纯绝对点位
  const legacyPoint = { x: 410, y: 520 }
  const resolvedPoint = resolveHudRelativePoint(legacyPoint, { left: 0, top: 0, width: 3840, height: 2160 })
  assert.deepEqual(resolvedPoint, { x: 410, y: 520, source: 'absolute' })

  // 带 relative 但当前获取不到游戏客户区矩形 -> 回退原有物理坐标
  const relativePoint = captureHudRelativePoint({ x: 112, y: 276 }, BASE_1080P)
  assert.deepEqual(resolveHudRelativePoint(relativePoint, null), { x: 112, y: 276, source: 'absolute' })
  assert.deepEqual(resolveHudRelativePoint(relativePoint, { left: 0, top: 0, width: 100, height: 100 }), { x: 112, y: 276, source: 'absolute' })

  // 损毁的 relative 元数据安全回退
  const brokenPoint = { x: 300, y: 400, relative: { anchor: 'invalid', normX: NaN, normY: 100 } }
  assert.deepEqual(resolveHudRelativePoint(brokenPoint, BASE_1080P), { x: 300, y: 400, source: 'absolute' })
  assert.equal(normalizeHudRelativeMeta(brokenPoint.relative), null)

  // 点落在游戏客户区外时不写入错误的 relative 元数据
  const outsidePoint = captureHudRelativePoint({ x: 2500, y: 500 }, BASE_1080P)
  assert.deepEqual(outsidePoint, { x: 2500, y: 500 })

  // 老用户纯绝对区域
  const legacyRegion = { left: 16, top: 171, right: 648, bottom: 803 }
  const resolvedLegacyRegion = resolveHudRelativeRegion(legacyRegion, { left: 0, top: 0, width: 2560, height: 1440 })
  assert.equal(resolvedLegacyRegion.source, 'absolute')
  assert.equal(resolvedLegacyRegion.left, 16)
  assert.equal(resolvedLegacyRegion.right, 648)

  // 区域有 relative 但无当前游戏窗口 -> 回退原有物理坐标
  const capturedRegion = captureHudRelativeRegion(legacyRegion, BASE_1080P)
  const fallbackRegion = resolveHudRelativeRegion(capturedRegion, null)
  assert.equal(fallbackRegion.source, 'absolute')
  assert.equal(fallbackRegion.left, 16)
  assert.equal(fallbackRegion.bottom, 803)
})

test('crafting & map 运行期配置构建：实时客户区重算、无窗口安全回退与老配置 100% 兼容', () => {
  const rect2kShifted = { left: 120, top: 80, width: 2560, height: 1440 }
  const s = 1440 / 1080

  const alteration = captureHudRelativePoint({ x: 112, y: 276 }, BASE_1080P)
  const itemPos = captureHudRelativePoint({ x: 332, y: 468 }, BASE_1080P)
  const harvestBtn = captureHudRelativePoint({ x: 960, y: 732 }, BASE_1080P)
  const legacyScouring = { x: 430, y: 510 }

  assert.equal(hasRelativeCraftingPositions({ currencyPositions: { alteration } }), true)
  assert.equal(hasRelativeCraftingPositions({ currencyPositions: { scouring: legacyScouring }, itemPosition: { x: 100, y: 200 } }), false)

  // 1) 做装运行时配置：带 relative 的按实时客户区重算，纯绝对老配置保持原值
  const craftCfg = buildCraftingRuntimeConfig({
    serverId: 'cn',
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: { alteration, scouring: legacyScouring },
    itemPosition: itemPos,
    actionPosition: harvestBtn,
    craftingKind: 'harvest',
    preset: { moduleTwo: { enabled: true, mode: 'specialized', affixGroups: [] }, moduleThree: {}, moduleEldritch: {} },
    filePaths: {},
    gameClientRect: rect2kShifted
  })

  assert.ok(Math.abs(craftCfg.positions.currencies.alteration.x - Math.round(120 + 112 * s)) <= 1)
  assert.ok(Math.abs(craftCfg.positions.currencies.alteration.y - Math.round(80 + 276 * s)) <= 1)
  assert.deepEqual(craftCfg.positions.currencies.scouring, { x: 430, y: 510 }, '无 relative 的老通货坐标必须保持原样')
  assert.ok(Math.abs(craftCfg.positions.item.x - Math.round(120 + 332 * s)) <= 1)
  assert.ok(Math.abs(craftCfg.positions.action.x - Math.round(120 + 2560 / 2)) <= 1)
  assert.ok(Math.abs(craftCfg.positions.action.y - Math.round(80 + 732 * s)) <= 1)

  // 无实时窗口矩形时安全回退
  const craftFallback = buildCraftingRuntimeConfig({
    serverId: 'cn',
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: { alteration },
    itemPosition: itemPos,
    actionPosition: harvestBtn,
    craftingKind: 'harvest',
    preset: { moduleTwo: { enabled: true, mode: 'specialized', affixGroups: [] }, moduleThree: {}, moduleEldritch: {} },
    filePaths: {},
    gameClientRect: null
  })
  assert.deepEqual(craftFallback.positions.currencies.alteration, { x: 112, y: 276 })
  assert.deepEqual(craftFallback.positions.item, { x: 332, y: 468 })
  assert.deepEqual(craftFallback.positions.action, { x: 960, y: 732 })

  // 2) 洗图运行时配置：通货坐标实时按 21:9 超宽屏重算
  const rectUltrawide = { left: 0, top: 0, width: 3440, height: 1440 }
  const mapCfg = buildMapRollingRuntimeConfig({
    serverId: 'cn',
    globalShortcuts: { end: 'Alt+3' },
    currencyPositions: { alchemy: alteration, scouring: legacyScouring },
    inventory: { startPos: { x: 1298, y: 614 }, slotSize: { w: 53, h: 53 } },
    mapConfig: { targetKind: 'atlas', method: 'alchemy', match: {} },
    filePaths: {},
    gameClientRect: rectUltrawide
  })
  assert.ok(Math.abs(mapCfg.positions.currencies.alchemy.x - Math.round(112 * s)) <= 1)
  assert.ok(Math.abs(mapCfg.positions.currencies.alchemy.y - Math.round(276 * s)) <= 1)
  assert.deepEqual(mapCfg.positions.currencies.scouring, { x: 430, y: 510 })

  // 3) 精华预设归一化保留合法 relative，清洗非法 relative
  const essencePreset = normalizeSpecializedPreset('essence', {
    id: 'e1',
    name: '精华预设',
    essencePosition: alteration
  })
  assert.deepEqual(essencePreset.essencePosition.relative, alteration.relative)
  const legacyEssencePreset = normalizeSpecializedPreset('essence', {
    id: 'e2',
    name: '老精华预设',
    essencePosition: { x: 200, y: 300 }
  })
  assert.deepEqual(legacyEssencePreset.essencePosition, { x: 200, y: 300 })
})

test('浮士德 12×12 网格一键比例推算跨分辨率几何校验与运行期实时客户区重算', async () => {
  for (const { label, rect } of [{ label: '1080p', rect: BASE_1080P }, ...TARGET_VIEWPORTS]) {
    const grid = estimateFaustusGridRegion(rect)
    assert.ok(grid, `${label} 应推算出浮士德 12×12 网格`)
    assert.equal(grid.relative.anchor, 'left')
    assert.equal(grid.relative.normX, POE_HUD_FAUSTUS_GRID.left)
    assert.equal(grid.relative.normY, POE_HUD_FAUSTUS_GRID.top)
    assert.equal(grid.relative.normWidth, POE_HUD_FAUSTUS_GRID.size)
    assert.equal(grid.relative.normHeight, POE_HUD_FAUSTUS_GRID.size)
    assert.ok(grid.width >= 240 && grid.height >= 240, `${label} 尺寸应满足浮士德最小像素要求`)
    const aspect = grid.width / grid.height
    assert.ok(aspect >= 0.85 && aspect <= 1.15, `${label} 宽高比 ${aspect} 应严格满足 [0.85, 1.15]`)
    assert.ok(grid.left >= rect.left && grid.right <= rect.left + rect.width, `${label} X 边界安全`)
    assert.ok(grid.top >= rect.top && grid.bottom <= rect.top + rect.height, `${label} Y 边界安全`)
  }

  // 2K 与 21:9 超宽屏同高左锚定：推算像素完全一致
  const g2k = estimateFaustusGridRegion({ left: 0, top: 0, width: 2560, height: 1440 })
  const gUw = estimateFaustusGridRegion({ left: 0, top: 0, width: 3440, height: 1440 })
  assert.equal(g2k.left, gUw.left)
  assert.equal(g2k.top, gUw.top)
  assert.equal(g2k.right, gUw.right)
  assert.equal(g2k.bottom, gUw.bottom)

  // 归一化与运行快照完整保留 relative，且老配置不带 relative 完全兼容
  const autoGrid1080 = estimateFaustusGridRegion(BASE_1080P)
  const storedConfig = normalizeFaustusConfig({
    chaosPerDivine: '200',
    bands: [{ id: 'b1', start: '10', rangeCurrency: 'chaos', retainPercent: '90', outputCurrency: 'chaos' }],
    gridCalibration: {
      left: autoGrid1080.left,
      top: autoGrid1080.top,
      right: autoGrid1080.right,
      bottom: autoGrid1080.bottom,
      displayId: 'display-1',
      scaleFactor: 1,
      relative: autoGrid1080.relative
    }
  })
  assert.deepEqual(storedConfig.gridCalibration.relative, autoGrid1080.relative)
  const snapshot = createFaustusRunSnapshot(storedConfig)
  assert.deepEqual(snapshot.gridCalibration.relative, autoGrid1080.relative)

  const legacyNormalized = normalizeFaustusConfig({
    chaosPerDivine: '200',
    bands: [{ id: 'b1', start: '10', rangeCurrency: 'chaos', retainPercent: '90', outputCurrency: 'chaos' }],
    gridCalibration: { left: 16, top: 171, right: 648, bottom: 803, displayId: 'display-1', scaleFactor: 1 }
  })
  assert.equal('relative' in legacyNormalized.gridCalibration, false)

  // FaustusManager.start 运行期实时解析：1080p 保存的配置在 4K 窗口平移 (100, 60) 下自动换算
  const writtenConfigs = []
  let currentLiveBounds = {
    success: true,
    clientRect: { left: 100, top: 60, right: 3940, bottom: 2220, width: 3840, height: 2160 },
    scaleFactor: 1.5
  }
  const manager = new FaustusManager({
    python: { resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'python.exe' }) },
    fileWatcher: { getFilePaths: () => ({ tempDir: process.cwd() }) },
    fileSystem: {
      existsSync: () => true,
      mkdirSync() {},
      writeFileSync(_p, text) { writtenConfigs.push(JSON.parse(text)) },
      rmSync() {}
    },
    scriptPath: () => 'fixed-faustus.py',
    windowActivation: { activateGame: async () => ({ success: true }), activateMain: async () => ({ success: true }) },
    foregroundState: () => ({ available: true, gameForeground: true }),
    automationLock: { acquire: () => ({ success: true }), release: () => {} },
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
    getGameClientBounds: async () => currentLiveBounds,
    processFactory: () => createMockChild(),
    workerIdleTimeoutMs: 0
  })

  await manager.start({ config: snapshot })
  assert.equal(writtenConfigs.length, 1)
  const sentGrid = writtenConfigs[0].gridCalibration
  assert.equal(sentGrid.left, 100 + 32)
  assert.equal(sentGrid.top, 60 + 342)
  assert.equal(sentGrid.right, 100 + 1296)
  assert.equal(sentGrid.bottom, 60 + 1606)
  assert.equal(sentGrid.scaleFactor, 1.5, '实时 DPI 变化时应同步更新运行期 scaleFactor')
  manager.stop('user')

  // 无实时窗口矩形时安全回退原有物理坐标
  currentLiveBounds = { success: false, error: '未检测到游戏窗口' }
  await manager.start({ config: snapshot })
  assert.equal(writtenConfigs.length, 2)
  assert.equal(writtenConfigs[1].gridCalibration.left, 16)
  assert.equal(writtenConfigs[1].gridCalibration.top, 171)
  assert.equal(writtenConfigs[1].gridCalibration.right, 648)
  assert.equal(writtenConfigs[1].gridCalibration.bottom, 803)
  assert.equal(writtenConfigs[1].gridCalibration.scaleFactor, 1)
  manager.stop('user')
})

test('浮士德 UI 规范护栏：一键自动定位弹窗打开不隐藏主窗口且不引入坐标数字输入框', () => {
  const view = readRepo('src/domains/faustus/FaustusView.vue')
  assert.match(view, /一键自动定位/)
  assert.match(view, /estimateFaustusGridRegion/)
  assert.match(view, /resolveHudRelativeRegion/)
  assert.match(view, /画面网格预览/)
  // openAutoLocateGridDialog 仅打开本地弹窗，严禁在打开弹窗时调用窗口隐藏/最小化或游戏激活
  const openFn = view.match(/function openAutoLocateGridDialog\(\)[\s\S]*?\n\}/)
  assert.ok(openFn, '应存在 openAutoLocateGridDialog 函数')
  assert.doesNotMatch(openFn[0], /minimize|hide|activateGame|captureRegionPreview/i)
  // 浮士德页面严禁引入手工输入坐标数字框
  assert.doesNotMatch(view, /el-input-number|CoordinateConfigurationField/i)
})
