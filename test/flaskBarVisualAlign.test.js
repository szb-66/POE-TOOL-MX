import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  POE_HUD_FLASK_BAR_DEFAULTS,
  POE_HUD_FLASK_BAR_WIDTH,
  calibrateFlaskBarFromPickedRegion,
  estimateFlaskBarGeometry
} from '../shared/poeHudGeometry.js'
import {
  FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE,
  alignFlaskBarVisually,
  computeFlaskVisualSearchRegion,
  isWarmYellowFlaskPixel
} from '../shared/flaskBarVisualAlign.js'
import {
  computeClampedPreviewCaptureRegion,
  intersectPhysicalBounds
} from '../electron/modules/window/coordinates.js'
import { pythonPath as PYTHON_EXE } from './helpers/python.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXAMPLE_WEBP = path.join(ROOT, 'src/assets/images/title-calibration/flask-bar-example.webp')

function loadImageAsBgra(imagePath) {
  const script = `
import base64, json
from PIL import Image
im = Image.open(r'''${imagePath}''').convert('RGBA')
w, h = im.size
r, g, b, a = im.split()
bgra = Image.merge('RGBA', (b, g, r, a)).tobytes()
print(json.dumps({'width': w, 'height': h, 'bgra': base64.b64encode(bgra).decode('ascii')}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', script], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
  const parsed = JSON.parse(out.trim())
  return {
    width: parsed.width,
    height: parsed.height,
    bitmap: Buffer.from(parsed.bgra, 'base64')
  }
}

test('computeClampedPreviewCaptureRegion: 1920×1200 显示器 + 1920×1111 窗口化客户区绝不越界截入下方任务栏', () => {
  const displayBounds = { x: 0, y: 0, width: 1920, height: 1200 }
  const clientRect = { left: 0, top: 41, right: 1920, bottom: 1152, width: 1920, height: 1111 }
  const geo = estimateFlaskBarGeometry(clientRect, { serverId: 'cn' })
  assert.ok(geo)

  // 未传 clampBounds（旧行为兼容）：允许外扩到 displayBounds，会在 1920×1111 下越界到 1152 下方
  const legacyRegion = computeClampedPreviewCaptureRegion(geo.frameRegion, {
    padding: 24,
    displayBounds
  })
  assert.ok(legacyRegion.bottom > clientRect.bottom, '未传 clampBounds 时维持原有仅按显示器边界钳制的兼容行为')

  // 传入 clampBounds: clientRect（修复后）：底边严格钳制 <= clientRect.bottom，彻底消除任务栏白条
  const clampedRegion = computeClampedPreviewCaptureRegion(geo.frameRegion, {
    padding: 24,
    displayBounds,
    clampBounds: clientRect
  })
  assert.equal(clampedRegion.bottom, clientRect.bottom, '传入 clampBounds 后底部不得越出游戏客户区底缘')
  assert.ok(clampedRegion.left >= clientRect.left && clampedRegion.right <= clientRect.right)
  assert.ok(clampedRegion.top >= clientRect.top && clampedRegion.top < geo.frameRegion.top)

  // 叠加框相对百分比完全落在 [0%, 100%] 且 1:1 严格对齐
  const capW = clampedRegion.right - clampedRegion.left
  const capH = clampedRegion.bottom - clampedRegion.top
  for (const slot of geo.slots) {
    const sr = slot.slotRegion
    assert.ok(sr.left >= clampedRegion.left && sr.right <= clampedRegion.right)
    assert.ok(sr.top >= clampedRegion.top && sr.bottom <= clampedRegion.bottom)
    assert.ok(((sr.bottom - clampedRegion.top) / capH) <= 1)
    assert.ok(((sr.right - clampedRegion.left) / capW) <= 1)
  }

  // 高 DPI 200%（4K 3840×2160 显示器 + 窗口化 3840×2036 客户区）同样严格钳制
  const display4k = { x: 0, y: 0, width: 3840, height: 2160 }
  const client4k = { left: 0, top: 40, right: 3840, bottom: 2076, width: 3840, height: 2036 }
  const geo4k = estimateFlaskBarGeometry(client4k, { serverId: 'cn' })
  const clamped4k = computeClampedPreviewCaptureRegion(geo4k.frameRegion, {
    padding: Math.round(24 * geo4k.scale),
    displayBounds: display4k,
    clampBounds: client4k
  })
  assert.equal(clamped4k.bottom, client4k.bottom)
  assert.deepEqual(intersectPhysicalBounds(display4k, client4k), { left: 0, top: 40, right: 3840, bottom: 2076 })
})

test('alignFlaskBarVisually: 真实实机样图 flask-bar-example.webp（含槽 2 亮黄条）正/负偏移先验与广域搜素均精准贴合 <= 1px', () => {
  const { width, height, bitmap } = loadImageAsBgra(EXAMPLE_WEBP)
  // flask-bar-example.webp 裁自 3840×2036 国服实机图：
  // 真实 5 槽黑槽位于 crop 内 x=147..557，客户区底边位于 crop 内 y=268
  const clientRect = { left: 0, top: 0, right: 3840, bottom: 2036, width: 3840, height: 2036 }
  const scale = 2036 / 1080
  const trueBarLeftPx = Math.round(POE_HUD_FLASK_BAR_DEFAULTS.cn.barLeft * scale)
  const capLeft = trueBarLeftPx - 147
  const capTop = 2036 - 268
  const captureRegion = {
    left: capLeft,
    top: capTop,
    right: capLeft + width,
    bottom: capTop + height
  }

  // 1. 正向偏移先验（+25px 物理 X、-6px 物理 Y，约 +13.3@1080p）
  const posResult = alignFlaskBarVisually({
    bitmap,
    imageWidth: width,
    imageHeight: height,
    pixelFormat: 'bgra',
    captureRegion,
    clientRect,
    serverId: 'cn',
    priorCalibration: {
      barLeft: 313 + 13.3,
      barWidth: POE_HUD_FLASK_BAR_WIDTH,
      barTopFromBottom: 13.2,
      barBottomFromBottom: 6.7
    },
    mode: 'auto'
  })
  assert.equal(posResult.matched, true)
  assert.ok(posResult.score >= 0.6, `正偏移得分应高置信度，实际 ${posResult.score}`)
  assert.equal(posResult.hasLitFlask, true)
  assert.ok(Math.abs(posResult.barRect.left - trueBarLeftPx) <= 1, `正偏移锁定误差应 <=1px，实际 ${posResult.barRect.left - trueBarLeftPx}px`)
  assert.equal(posResult.withinDefaultTolerance, true)

  // 2. 负向偏移先验（-20px 物理 X、+5px 物理 Y，约 -10.6@1080p）
  const negResult = alignFlaskBarVisually({
    bitmap,
    imageWidth: width,
    imageHeight: height,
    pixelFormat: 'bgra',
    captureRegion,
    clientRect,
    serverId: 'cn',
    priorCalibration: {
      barLeft: 313 - 10.6,
      barWidth: POE_HUD_FLASK_BAR_WIDTH,
      barTopFromBottom: 7.5,
      barBottomFromBottom: 1.0
    },
    mode: 'auto'
  })
  assert.equal(negResult.matched, true)
  assert.ok(Math.abs(negResult.barRect.left - trueBarLeftPx) <= 1, `负偏移锁定误差应 <=1px，实际 ${negResult.barRect.left - trueBarLeftPx}px`)
  assert.equal(negResult.withinDefaultTolerance, true)

  // 3. 模拟全暗空槽（把槽 2 亮黄条涂黑为正常暗黑凹槽）：依然横向 <=1px 且纵向补偿到真实黄条位置
  const unlitBitmap = Buffer.from(bitmap)
  for (let y = 248; y <= 263; y += 1) {
    for (let x = 232; x <= 296; x += 1) {
      const idx = (y * width + x) * 4
      if (isWarmYellowFlaskPixel(unlitBitmap[idx + 2], unlitBitmap[idx + 1], unlitBitmap[idx])) {
        unlitBitmap[idx] = 12
        unlitBitmap[idx + 1] = 10
        unlitBitmap[idx + 2] = 10
      }
    }
  }
  const unlitResult = alignFlaskBarVisually({
    bitmap: unlitBitmap,
    imageWidth: width,
    imageHeight: height,
    pixelFormat: 'bgra',
    captureRegion,
    clientRect,
    serverId: 'cn',
    mode: 'auto'
  })
  assert.equal(unlitResult.matched, true)
  assert.equal(unlitResult.hasLitFlask, false)
  assert.ok(Math.abs(unlitResult.barRect.left - trueBarLeftPx) <= 1, `全暗空槽锁定误差应 <=1px，实际 ${unlitResult.barRect.left - trueBarLeftPx}px`)
  assert.ok(
    unlitResult.calibration.barBottomFromBottom >= 3.0 && unlitResult.calibration.barBottomFromBottom <= 5.0,
    `全暗空槽经纵向补偿后底缘应对齐真实黄条区间 [3.0, 5.0]，实际 ${unlitResult.calibration.barBottomFromBottom}`
  )

  // 4. 广域搜索模式（模拟国际服先验 255 去匹配国服 313 画面，偏移 +58@1080p）
  const wideResult = alignFlaskBarVisually({
    bitmap,
    imageWidth: width,
    imageHeight: height,
    pixelFormat: 'bgra',
    captureRegion,
    clientRect,
    serverId: 'international',
    mode: 'wide'
  })
  assert.equal(wideResult.matched, true)
  assert.ok(Math.abs(wideResult.barRect.left - trueBarLeftPx) <= 1, `广域搜索跨服偏移锁定误差应 <=1px`)
  assert.equal(wideResult.withinDefaultTolerance, false, '相对国际服默认偏移 +58@1080p 不应判为默认容差内')
})

test('alignFlaskBarVisually: 纯黑加载屏、ESC 压暗遮罩与均匀灰遮挡必须安全返回 matched: false 绝不写畸形坐标', () => {
  const w = 360
  const h = 140
  const clientRect = { left: 0, top: 41, right: 1920, bottom: 1152, width: 1920, height: 1111 }
  const captureRegion = { left: 260, top: 1012, right: 260 + w, bottom: 1152 }

  // 1. 纯黑加载屏
  const black = Buffer.alloc(w * h * 4, 0)
  for (let i = 3; i < black.length; i += 4) black[i] = 255
  assert.equal(alignFlaskBarVisually({
    bitmap: black, imageWidth: w, imageHeight: h, captureRegion, clientRect, serverId: 'cn'
  }).matched, false)

  // 2. 均匀灰遮挡画面
  const gray = Buffer.alloc(w * h * 4, 128)
  for (let i = 3; i < gray.length; i += 4) gray[i] = 255
  assert.equal(alignFlaskBarVisually({
    bitmap: gray, imageWidth: w, imageHeight: h, captureRegion, clientRect, serverId: 'cn'
  }).matched, false)

  // 3. ESC 压暗遮罩（由真实样图降亮到 20%）
  const { width, height, bitmap } = loadImageAsBgra(EXAMPLE_WEBP)
  const dimmed = Buffer.from(bitmap)
  for (let i = 0; i < dimmed.length; i += 4) {
    dimmed[i] = Math.round(dimmed[i] * 0.2)
    dimmed[i + 1] = Math.round(dimmed[i + 1] * 0.2)
    dimmed[i + 2] = Math.round(dimmed[i + 2] * 0.2)
  }
  const client2036 = { left: 0, top: 0, right: 3840, bottom: 2036, width: 3840, height: 2036 }
  const capLeft = Math.round(313 * (2036 / 1080)) - 147
  const capTop = 2036 - 268
  assert.equal(alignFlaskBarVisually({
    bitmap: dimmed,
    imageWidth: width,
    imageHeight: height,
    captureRegion: { left: capLeft, top: capTop, right: capLeft + width, bottom: capTop + height },
    clientRect: client2036,
    serverId: 'cn'
  }).matched, false, 'ESC 压暗遮罩不应误判命中')
})

test('computeFlaskVisualSearchRegion: 1920×1111、3440×1440 超宽屏与 4K 高 DPI 搜索窗均严格落在游戏客户区内', () => {
  const cases = [
    { label: '1920x1111 窗口化', rect: { left: 0, top: 41, width: 1920, height: 1111 } },
    { label: '1920x1200 16:10', rect: { left: 0, top: 0, width: 1920, height: 1200 } },
    { label: '3440x1440 21:9', rect: { left: 0, top: 0, width: 3440, height: 1440 } },
    { label: '3840x2160 4K 200% DPI', rect: { left: 0, top: 0, width: 3840, height: 2160 } }
  ]
  for (const { label, rect } of cases) {
    for (const mode of ['auto', 'refine', 'wide']) {
      const search = computeFlaskVisualSearchRegion(rect, { serverId: 'cn', mode })
      assert.ok(search, `${label} (${mode}) 应生成合法搜索窗`)
      assert.ok(search.left >= rect.left && search.right <= rect.left + rect.width, `${label} (${mode}) X 不得越出客户区`)
      assert.ok(search.top >= rect.top && search.bottom <= rect.top + rect.height, `${label} (${mode}) Y 不得越出客户区`)
    }
  }
})

test('1920×1111 实机复现数据校验：修复前外框拉伸 ±12.8@1080p -> 修复后 < 0.1px', () => {
  const client1111 = { left: 0, top: 41, width: 1920, height: 1111 }
  const scale = 1111 / 1080
  // 复现用户实机截图中测得的含左右石柱外框（总宽 249.68 phys_px，中心与真实 5 槽完全重合）
  const picked = {
    left: Math.round(300.18 * scale),
    top: 41 + 1111 - Math.round(108 * scale),
    right: Math.round((300.18 + 242.71) * scale),
    bottom: 41 + 1111 - Math.round(3.2 * scale)
  }
  const calibrated = calibrateFlaskBarFromPickedRegion(picked, client1111)
  assert.equal(calibrated.valid, true)
  const geo = estimateFlaskBarGeometry(client1111, { serverId: 'cn', calibration: calibrated.calibration })
  const defGeo = estimateFlaskBarGeometry(client1111, { serverId: 'cn' })
  assert.ok(Math.abs(geo.barRegion.left - defGeo.barRegion.left) <= 1)
  assert.ok(Math.abs(geo.barRegion.right - defGeo.barRegion.right) <= 1)
  for (let i = 0; i < 5; i += 1) {
    assert.ok(Math.abs(geo.slots[i].slotRegion.left - defGeo.slots[i].slotRegion.left) <= 1)
    assert.ok(Math.abs(geo.slots[i].slotRegion.right - defGeo.slots[i].slotRegion.right) <= 1)
  }
})

test('alignFlaskBarVisually: 宽度微尺度搜索拟合非标准步距（如 214@1080p）、收紧容差不静默丢弃校正、refine 锚定底缘', () => {
  assert.deepEqual(FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE, { dx: 0.4, dy: 0.4, dw: 0.6 })

  // 合成 1920×1111 实机药剂栏位图：真实 barLeft=312.2、barWidth=214（比默认 217 略窄 3@1080p）、黄条在 [3.0..9.2]@1080p
  const clientRect = { left: 0, top: 41, right: 1920, bottom: 1152, width: 1920, height: 1111 }
  const scale = 1111 / 1080
  const cap = { left: 260, top: 1030, right: 620, bottom: 1152 }
  const w = cap.right - cap.left
  const h = cap.bottom - cap.top
  const bitmap = Buffer.alloc(w * h * 4)
  // 填充中等亮度底座背景（RGB=95,88,78）确保 aboveLuma>=26 且石柱 gap 非暗
  for (let i = 0; i < w * h; i += 1) {
    bitmap[i * 4] = 78
    bitmap[i * 4 + 1] = 88
    bitmap[i * 4 + 2] = 95
    bitmap[i * 4 + 3] = 255
  }
  const trueLeft1080 = 312.0
  const trueWidth1080 = 214.0
  const trueTop1080 = 9.2
  const trueBot1080 = 3.0
  const y0 = Math.round((clientRect.bottom - trueTop1080 * scale) - cap.top)
  const y1 = Math.round((clientRect.bottom - trueBot1080 * scale) - cap.top)
  const starts = [0, 0.2135, 0.427, 0.6405, 0.854]
  for (const sr of starts) {
    const sx0 = Math.round((clientRect.left + (trueLeft1080 + trueWidth1080 * sr) * scale) - cap.left)
    const sx1 = Math.round((clientRect.left + (trueLeft1080 + trueWidth1080 * (sr + 0.146)) * scale) - cap.left)
    for (let y = y0; y < y1; y += 1) {
      for (let x = sx0; x < sx1; x += 1) {
        const idx = (y * w + x) * 4
        // 暖黄进度条 #F9D799 (BGRA)
        bitmap[idx] = 153
        bitmap[idx + 1] = 215
        bitmap[idx + 2] = 249
        bitmap[idx + 3] = 255
      }
    }
  }

  const autoRes = alignFlaskBarVisually({
    bitmap,
    imageWidth: w,
    imageHeight: h,
    captureRegion: cap,
    clientRect,
    serverId: 'cn',
    mode: 'auto'
  })
  assert.equal(autoRes.matched, true)
  assert.ok(Math.abs(autoRes.calibration.barLeft - trueLeft1080) <= 1.0, `barLeft 应拟合至 ${trueLeft1080}，实际 ${autoRes.calibration.barLeft}`)
  assert.ok(Math.abs(autoRes.calibration.barWidth - trueWidth1080) <= 1.5, `barWidth 应微尺度拟合至 ${trueWidth1080}，实际 ${autoRes.calibration.barWidth}`)
  assert.equal(autoRes.withinDefaultTolerance, false, '存在明显宽度/位置偏移时不得落入默认容差而被丢弃')

  // refine 模式：即便先验框略偏高（barTopFromBottom=16, barBottomFromBottom=3.0），因锚定 barBottomFromBottom 仍应精准贴合
  const refineRes = alignFlaskBarVisually({
    bitmap,
    imageWidth: w,
    imageHeight: h,
    captureRegion: cap,
    clientRect,
    serverId: 'cn',
    priorCalibration: { barLeft: 313, barWidth: 217, barTopFromBottom: 16, barBottomFromBottom: 3.0 },
    mode: 'refine'
  })
  assert.equal(refineRes.matched, true, 'refine 锚定底缘应精准命中底部进度条而非被偏高顶缘带偏')
  assert.ok(Math.abs(refineRes.calibration.barBottomFromBottom - trueBot1080) <= 1.0)
})
