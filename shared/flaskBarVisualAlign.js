/**
 * Purpose: 纯 JS 轻量级《流放之路 1》底部 5 槽药剂栏视觉自动对齐模块（零外部依赖）。
 * 基于 BGRA/RGBA 内存位图积分图，执行毫秒级 5 槽周期匹配：
 * - 兼容深黑空槽与暖黄激活进度条（暖黄判定与 combat_assist_template.py 完全一致）；
 * - 抵御纯黑加载屏、ESC 压暗遮罩与窗口遮挡，低置信度时安全返回 matched: false；
 * - 支持自动对齐（先验邻域搜索 + 可选广域兜底）与手动框选后小范围视觉微贴合。
 */

import {
  POE_HUD_FLASK_BAR_DEFAULTS,
  POE_HUD_FLASK_BAR_WIDTH,
  POE_HUD_FLASK_SLOT_START_RATIOS,
  POE_HUD_FLASK_SLOT_WIDTH_RATIO,
  POE_HUD_REFERENCE_HEIGHT,
  normalizeFlaskBarCalibration,
  normalizeGameClientRect
} from './poeHudGeometry.js'

const SLOT_GAPS = Object.freeze(
  POE_HUD_FLASK_SLOT_START_RATIOS.slice(0, -1).map((start, index) => [
    start + POE_HUD_FLASK_SLOT_WIDTH_RATIO,
    POE_HUD_FLASK_SLOT_START_RATIOS[index + 1]
  ])
)

export const FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE = Object.freeze({
  dx: 0.4,
  dy: 0.4,
  dw: 0.6
})

const FLASK_VISUAL_ALIGN_WIDTH_MIN_1080 = 210
const FLASK_VISUAL_ALIGN_WIDTH_MAX_1080 = 224
const FLASK_VISUAL_ALIGN_WIDTH_STEP_1080 = 1
const FLASK_VISUAL_ALIGN_WIDTH_PRIOR_PENALTY = 0.0012

const DARK_TROUGH_LUMA_MAX = 26
const YELLOW_LIT_SHIFT_RATIO_THRESHOLD = 0.05
const YELLOW_FULL_LIT_RATIO = 0.45
const UNLIT_RECESS_TO_YELLOW_BAR_SHIFT_1080 = 1.8

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

function normalizeCaptureRect(rect) {
  if (!rect || typeof rect !== 'object') return null
  const left = finite(rect.left ?? rect.x)
  const top = finite(rect.top ?? rect.y)
  const right = rect.right !== undefined ? finite(rect.right) : left + finite(rect.width)
  const bottom = rect.bottom !== undefined ? finite(rect.bottom) : top + finite(rect.height)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  const normRight = Math.round(right)
  const normBottom = Math.round(bottom)
  if (normRight <= normLeft || normBottom <= normTop) return null
  return {
    left: normLeft,
    top: normTop,
    right: normRight,
    bottom: normBottom,
    width: normRight - normLeft,
    height: normBottom - normTop
  }
}

/**
 * 与 combat_assist_template.py::detect_warm_yellow_bar 保持 100% 一致的暖黄高亮像素判定。
 */
export function isWarmYellowFlaskPixel(r, g, b) {
  return (
    r >= 165
    && g >= 135
    && b >= 55
    && b <= 215
    && r > g
    && g > b
    && (r - b) >= 45
    && (r - g) <= 68
    && ((g - b) * 2) >= (r - g)
  )
}

function buildIntegralTables(bitmap, width, height, pixelFormat = 'bgra') {
  const stride = width + 1
  const total = (height + 1) * stride
  const iiTrough = new Float64Array(total)
  const iiYellow = new Float64Array(total)
  const iiLuma = new Float64Array(total)
  const isRgba = String(pixelFormat || 'bgra').toLowerCase() === 'rgba'

  for (let y = 0; y < height; y += 1) {
    let rowTrough = 0
    let rowYellow = 0
    let rowLuma = 0
    const srcRow = y * width * 4
    const curRow = (y + 1) * stride
    const prevRow = y * stride
    for (let x = 0; x < width; x += 1) {
      const idx = srcRow + x * 4
      const r = isRgba ? bitmap[idx] : bitmap[idx + 2]
      const g = bitmap[idx + 1]
      const b = isRgba ? bitmap[idx + 2] : bitmap[idx]
      const luma = 0.299 * r + 0.587 * g + 0.114 * b
      const yellow = isWarmYellowFlaskPixel(r, g, b) ? 1 : 0
      const trough = (yellow || luma < DARK_TROUGH_LUMA_MAX) ? 1 : 0
      rowTrough += trough
      rowYellow += yellow
      rowLuma += luma
      const dst = curRow + x + 1
      const prev = prevRow + x + 1
      iiTrough[dst] = iiTrough[prev] + rowTrough
      iiYellow[dst] = iiYellow[prev] + rowYellow
      iiLuma[dst] = iiLuma[prev] + rowLuma
    }
  }
  return { iiTrough, iiYellow, iiLuma, stride }
}

function boxMean(ii, stride, width, height, rawX0, rawY0, rawX1, rawY1) {
  const x0 = Math.max(0, Math.min(width - 1, Math.round(rawX0)))
  const y0 = Math.max(0, Math.min(height - 1, Math.round(rawY0)))
  const x1 = Math.max(x0 + 1, Math.min(width, Math.round(rawX1)))
  const y1 = Math.max(y0 + 1, Math.min(height, Math.round(rawY1)))
  const sum = ii[y1 * stride + x1] - ii[y0 * stride + x1] - ii[y1 * stride + x0] + ii[y0 * stride + x0]
  return sum / ((x1 - x0) * (y1 - y0))
}

/**
 * 计算视觉自动对齐所需的屏幕物理搜索窗口（严格钳制在游戏客户区内）。
 */
export function computeFlaskVisualSearchRegion(clientRect, {
  serverId = 'cn',
  priorCalibration = null,
  mode = 'auto'
} = {}) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const serverKey = serverId === 'international' ? 'international' : 'cn'
  const defaults = POE_HUD_FLASK_BAR_DEFAULTS[serverKey]
  const prior = normalizeFlaskBarCalibration(priorCalibration) || defaults
  const defaultBarH1080 = defaults.barTopFromBottom - defaults.barBottomFromBottom
  const priorLeft = client.left + prior.barLeft * scale
  const priorRight = client.left + (prior.barLeft + prior.barWidth) * scale
  // 锚定底缘反推标准条带顶缘，防止偏高先验把搜索窗抬离真实底部进度条
  const priorTop = client.bottom - (prior.barBottomFromBottom + defaultBarH1080) * scale

  const isRefine = mode === 'refine'
  const isWide = mode === 'wide'
  const padLeft = isRefine
    ? Math.round(28 * scale)
    : (isWide ? Math.max(Math.round(priorLeft - client.left - 24 * scale), Math.round(140 * scale)) : Math.round(80 * scale))
  const padRight = isRefine
    ? Math.round(28 * scale)
    : (isWide ? Math.round(Math.max(360 * scale, client.width * 0.45)) : Math.round(80 * scale))
  const topHeight = isRefine ? Math.round(48 * scale) : Math.round(64 * scale)

  const left = Math.max(client.left, Math.round(priorLeft - padLeft))
  const right = Math.min(client.right, Math.round(priorRight + padRight))
  const top = Math.max(client.top, Math.round(priorTop - topHeight))
  const bottom = client.bottom
  if (right <= left + 40 || bottom <= top + 12) return null
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top
  }
}

function searchWindow({
  tables,
  imageWidth,
  imageHeight,
  scale,
  barW,
  barH,
  priorLocalX,
  priorLocalY,
  minX,
  maxX,
  minY,
  maxY,
  minScore,
  stepX = 1,
  stepY = 1,
  insetXOverride = null
}) {
  const { iiTrough, iiYellow, iiLuma, stride } = tables
  const insetX = insetXOverride !== null
    ? insetXOverride
    : (barW * POE_HUD_FLASK_SLOT_WIDTH_RATIO >= 10 ? 1 : 0)
  const outerPad = Math.max(4, Math.round(8 * scale))
  const belowH = Math.max(2, Math.round(3 * scale))
  const aboveGap = Math.max(3, Math.round(4 * scale))
  const aboveH = Math.max(12, Math.round(20 * scale))

  let best = null

  for (let y0 = minY; y0 <= maxY; y0 += stepY) {
    const y1 = y0 + barH
    if (y0 < 1 || y1 > imageHeight - 1) continue
    const aboveY0 = Math.max(0, y0 - aboveGap - aboveH)
    const aboveY1 = Math.max(aboveY0 + 2, y0 - aboveGap)
    const belowY0 = Math.min(imageHeight - 1, y1 + 1)
    const belowY1 = Math.min(imageHeight, y1 + 1 + belowH)

    for (let x0 = minX; x0 <= maxX; x0 += stepX) {
      const x1 = x0 + barW
      if (x0 < 2 || x1 > imageWidth - 2) continue

      const slotScores = []
      let slotSum = 0
      let minSlot = 1
      let strongSlots = 0
      let yellowSum = 0
      for (let i = 0; i < POE_HUD_FLASK_SLOT_START_RATIOS.length; i += 1) {
        const sr = POE_HUD_FLASK_SLOT_START_RATIOS[i]
        const sx0 = x0 + barW * sr + insetX
        const sx1 = x0 + barW * (sr + POE_HUD_FLASK_SLOT_WIDTH_RATIO) - insetX
        const mean = boxMean(iiTrough, stride, imageWidth, imageHeight, sx0, y0, sx1, y1)
        slotScores.push(mean)
        slotSum += mean
        if (mean < minSlot) minSlot = mean
        if (mean >= 0.55) strongSlots += 1
        yellowSum += boxMean(iiYellow, stride, imageWidth, imageHeight, sx0, y0, sx1, y1)
      }
      const slotMean = slotSum / 5
      if (slotMean < 0.66 || strongSlots < 4 || minSlot < 0.35) continue

      let gapSum = 0
      for (let i = 0; i < SLOT_GAPS.length; i += 1) {
        const [a, b] = SLOT_GAPS[i]
        gapSum += boxMean(iiTrough, stride, imageWidth, imageHeight, x0 + barW * a + insetX, y0, x0 + barW * b - insetX, y1)
      }
      const gapMean = gapSum / SLOT_GAPS.length
      if (gapMean > 0.42) continue

      const aboveLuma = boxMean(iiLuma, stride, imageWidth, imageHeight, x0, aboveY0, x1, aboveY1)
      if (aboveLuma < 26) continue

      const leftOuter = x0 >= outerPad
        ? boxMean(iiTrough, stride, imageWidth, imageHeight, x0 - outerPad, y0, x0 - 1, y1)
        : gapMean
      const rightOuter = x1 + outerPad <= imageWidth
        ? boxMean(iiTrough, stride, imageWidth, imageHeight, x1 + 1, y0, x1 + outerPad, y1)
        : gapMean
      const outerMean = (leftOuter + rightOuter) / 2
      const belowDark = belowY1 > belowY0
        ? boxMean(iiTrough, stride, imageWidth, imageHeight, x0, belowY0, x1, belowY1)
        : 0

      const rawScore = slotMean - 0.85 * gapMean - 0.25 * outerMean - 0.30 * belowDark
      const distPenalty = 0.0005 * (Math.abs(x0 - priorLocalX) + Math.abs(y0 - priorLocalY)) / Math.max(0.5, scale)
      const rankScore = rawScore - distPenalty

      if (rawScore >= minScore && (!best || rankScore > best.rankScore)) {
        best = {
          x0,
          y0,
          rawScore,
          rankScore,
          slotMean,
          gapMean,
          outerMean,
          belowDark,
          aboveLuma,
          yellowRatio: yellowSum / 5,
          slotScores
        }
      }
    }
  }

  return best
}

/**
 * 在截取的游戏位图内执行 5 槽药剂栏进度条视觉自动对齐。
 */
export function alignFlaskBarVisually({
  bitmap,
  imageWidth,
  imageHeight,
  pixelFormat = 'bgra',
  captureRegion,
  clientRect,
  serverId = 'cn',
  priorCalibration = null,
  mode = 'auto',
  allowWideSearch = true
} = {}) {
  const client = normalizeGameClientRect(clientRect)
  const cap = normalizeCaptureRect(captureRegion)
  const w = Math.round(finite(imageWidth))
  const h = Math.round(finite(imageHeight))
  if (!client || !cap || !bitmap || !(w >= 40 && h >= 12) || bitmap.length < w * h * 4) {
    return { matched: false, reason: 'invalid-input', score: 0 }
  }

  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const serverKey = serverId === 'international' ? 'international' : 'cn'
  const defaults = POE_HUD_FLASK_BAR_DEFAULTS[serverKey]
  const prior = normalizeFlaskBarCalibration(priorCalibration) || defaults
  const scaleX = w / cap.width
  const scaleY = h / cap.height

  const defaultBarH1080 = defaults.barTopFromBottom - defaults.barBottomFromBottom
  const initialBarWidth1080 = prior.barWidth || POE_HUD_FLASK_BAR_WIDTH
  const barW = initialBarWidth1080 * scale * scaleX
  const barH = Math.max(4, defaultBarH1080 * scale * scaleY)
  if (barW >= w - 4 || barH >= h - 4) {
    return { matched: false, reason: 'capture-too-small', score: 0 }
  }

  const priorPhysX = client.left + prior.barLeft * scale
  // refine / auto 均以先验底缘反推标准高度顶缘作为纵向锚点，避免略高先验框把搜索带偏离底部黄条
  const priorPhysBottom = client.bottom - prior.barBottomFromBottom * scale
  const priorPhysY = priorPhysBottom - defaultBarH1080 * scale
  const priorLocalX = (priorPhysX - cap.left) * scaleX
  const priorLocalY = (priorPhysY - cap.top) * scaleY

  const tables = buildIntegralTables(bitmap, w, h, pixelFormat)
  const isRefine = mode === 'refine'
  const isWide = mode === 'wide'
  const minScore = isRefine ? 0.52 : 0.45

  const searchDx = Math.round((isRefine ? 12 : 64) * scale * scaleX)
  const searchDy = Math.round((isRefine ? 6 : 14) * scale * scaleY)

  const clampMinX = 2
  const clampMaxX = Math.max(clampMinX, Math.floor(w - barW - 2))
  const clampMinY = 2
  const clampMaxY = Math.max(clampMinY, Math.floor(h - barH - 2))

  let best = null
  let searchScope = isWide ? 'wide' : (isRefine ? 'refine' : 'local')

  if (!isWide) {
    const localMinX = Math.max(clampMinX, Math.floor(priorLocalX - searchDx))
    const localMaxX = Math.min(clampMaxX, Math.ceil(priorLocalX + searchDx))
    const localMinY = Math.max(clampMinY, Math.floor(priorLocalY - searchDy))
    const localMaxY = Math.min(clampMaxY, Math.ceil(priorLocalY + searchDy))
    if (localMaxX >= localMinX && localMaxY >= localMinY) {
      best = searchWindow({
        tables,
        imageWidth: w,
        imageHeight: h,
        scale,
        barW,
        barH,
        priorLocalX,
        priorLocalY,
        minX: localMinX,
        maxX: localMaxX,
        minY: localMinY,
        maxY: localMaxY,
        minScore
      })
    }
  }

  // 自动模式下若邻域未命中且启用广域兜底，则在已截整条搜索窗内粗搜再精搜（覆盖 32:9 黑边或跨服偏移）
  if (!best && (isWide || (!isRefine && allowWideSearch))) {
    const wideMinY = Math.max(clampMinY, Math.floor(priorLocalY - Math.round(24 * scale * scaleY)))
    const wideMaxY = clampMaxY
    if (clampMaxX >= clampMinX && wideMaxY >= wideMinY) {
      const coarse = searchWindow({
        tables,
        imageWidth: w,
        imageHeight: h,
        scale,
        barW,
        barH,
        priorLocalX,
        priorLocalY,
        minX: clampMinX,
        maxX: clampMaxX,
        minY: wideMinY,
        maxY: wideMaxY,
        minScore: minScore - 0.04,
        stepX: Math.max(1, Math.round(2 * scale * scaleX)),
        stepY: 1
      })
      if (coarse) {
        const fineRadiusX = Math.max(3, Math.round(4 * scale * scaleX))
        const fineRadiusY = Math.max(2, Math.round(3 * scale * scaleY))
        best = searchWindow({
          tables,
          imageWidth: w,
          imageHeight: h,
          scale,
          barW,
          barH,
          priorLocalX: coarse.x0,
          priorLocalY: coarse.y0,
          minX: Math.max(clampMinX, coarse.x0 - fineRadiusX),
          maxX: Math.min(clampMaxX, coarse.x0 + fineRadiusX),
          minY: Math.max(wideMinY, coarse.y0 - fineRadiusY),
          maxY: Math.min(wideMaxY, coarse.y0 + fineRadiusY),
          minScore
        })
        if (best) searchScope = 'wide'
      }
    }
  }

  if (!best) {
    return {
      matched: false,
      reason: 'not-found',
      score: 0,
      searchScope
    }
  }

  // 二阶段宽度微尺度精搜（barWidth ∈ [210..224]@1080p，关闭 1px 内缩以精确卡齐槽边界）：
  // 消除 1920×1111 等非标准宽高比下 1%~2% 步距差异带来的从左到右累积漂移。
  let bestWidth1080 = initialBarWidth1080
  let bestRefined = null
  const widthRadX = Math.max(4, Math.round(6 * scale * scaleX))
  const widthRadY = Math.max(2, Math.round(2 * scale * scaleY))
  for (
    let candW1080 = FLASK_VISUAL_ALIGN_WIDTH_MIN_1080;
    candW1080 <= FLASK_VISUAL_ALIGN_WIDTH_MAX_1080;
    candW1080 += FLASK_VISUAL_ALIGN_WIDTH_STEP_1080
  ) {
    const candBarW = candW1080 * scale * scaleX
    const candMaxX = Math.floor(w - candBarW - 2)
    if (candBarW >= w - 4 || candMaxX < clampMinX) continue
    const cand = searchWindow({
      tables,
      imageWidth: w,
      imageHeight: h,
      scale,
      barW: candBarW,
      barH,
      priorLocalX: best.x0,
      priorLocalY: best.y0,
      minX: Math.max(clampMinX, Math.floor(best.x0 - widthRadX)),
      maxX: Math.min(candMaxX, Math.ceil(best.x0 + widthRadX)),
      minY: Math.max(clampMinY, Math.floor(best.y0 - widthRadY)),
      maxY: Math.min(clampMaxY, Math.ceil(best.y0 + widthRadY)),
      minScore,
      insetXOverride: 0
    })
    if (!cand) continue
    const widthRankScore = cand.rawScore - FLASK_VISUAL_ALIGN_WIDTH_PRIOR_PENALTY * Math.abs(candW1080 - POE_HUD_FLASK_BAR_WIDTH)
    if (!bestRefined || widthRankScore > bestRefined.widthRankScore) {
      bestRefined = { ...cand, widthRankScore }
      bestWidth1080 = candW1080
    }
  }
  if (bestRefined) {
    best = bestRefined
  }

  // 暗凹槽底缘位于灰金属斜边上方（~5.5@1080p），而真实暖黄条会下延覆盖到斜边（~3.0~8.9@1080p）。
  // 当多数槽位处于未点亮暗槽态时，按暗槽占比线性向下补偿至真实黄条位置，避免 0~1 瓶亮起时被暗凹槽向上拉偏。
  const physLeft = cap.left + best.x0 / scaleX
  const physTopRaw = cap.top + best.y0 / scaleY
  const physBottomRaw = physTopRaw + defaultBarH1080 * scale

  const rawTopFromBottom = (client.bottom - physTopRaw) / scale
  const rawBottomFromBottom = (client.bottom - physBottomRaw) / scale
  const darkSlotFraction = Math.max(0, Math.min(1, 1 - best.yellowRatio / YELLOW_FULL_LIT_RATIO))
  const unlitShift = darkSlotFraction > 0 && rawBottomFromBottom >= 4.0
    ? Math.min(UNLIT_RECESS_TO_YELLOW_BAR_SHIFT_1080 * darkSlotFraction, Math.max(0, rawBottomFromBottom - defaults.barBottomFromBottom))
    : 0

  const barBottomFromBottom = Math.max(0, rawBottomFromBottom - unlitShift)
  const barTopFromBottom = barBottomFromBottom + defaultBarH1080
  const barLeft = (physLeft - client.left) / scale

  const calibration = normalizeFlaskBarCalibration({
    barLeft,
    barWidth: bestWidth1080,
    barTopFromBottom,
    barBottomFromBottom
  })
  if (!calibration) {
    return {
      matched: false,
      reason: 'out-of-range',
      score: round4(best.rawScore),
      searchScope
    }
  }

  const defaultMidY = (defaults.barTopFromBottom + defaults.barBottomFromBottom) / 2
  const matchedMidY = (calibration.barTopFromBottom + calibration.barBottomFromBottom) / 2
  const dx = round2(calibration.barLeft - defaults.barLeft)
  const dy = round2(matchedMidY - defaultMidY)
  const dw = round2(calibration.barWidth - defaults.barWidth)
  const withinDefaultTolerance = (
    Math.abs(dx) <= FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE.dx
    && Math.abs(dy) <= FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE.dy
    && Math.abs(dw) <= FLASK_VISUAL_ALIGN_DEFAULT_TOLERANCE.dw
  )

  return {
    matched: true,
    reason: 'matched',
    score: round4(best.rawScore),
    searchScope,
    hasLitFlask: best.yellowRatio >= YELLOW_LIT_SHIFT_RATIO_THRESHOLD,
    slotScores: best.slotScores.map(round4),
    barRect: {
      left: Math.round(client.left + calibration.barLeft * scale),
      top: Math.round(client.bottom - calibration.barTopFromBottom * scale),
      right: Math.round(client.left + (calibration.barLeft + calibration.barWidth) * scale),
      bottom: Math.round(client.bottom - calibration.barBottomFromBottom * scale)
    },
    calibration,
    offsetNormalized: { dx, dy, dw },
    withinDefaultTolerance
  }
}
