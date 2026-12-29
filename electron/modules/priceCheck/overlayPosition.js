const CURSOR_OFFSET = 18
const ANCHOR_RADIUS = 64
export const PRICE_CHECK_SIDE_WING_WIDTH = 286
export const PRICE_CHECK_SIDE_WING_GAP = 8
export const PRICE_CHECK_SIDE_WING_EXTRA_WIDTH = PRICE_CHECK_SIDE_WING_WIDTH + PRICE_CHECK_SIDE_WING_GAP

export function getPriceCheckOverlayBounds(cursor, workArea, width) {
  const minX = workArea.x
  const minY = workArea.y
  const maxX = workArea.x + workArea.width - width
  const preferredX = cursor.x + CURSOR_OFFSET
  const flippedX = cursor.x - width - CURSOR_OFFSET
  return {
    x: Math.round(Math.max(minX, Math.min(
      preferredX + width <= workArea.x + workArea.width ? preferredX : flippedX,
      maxX
    ))),
    y: Math.round(minY),
    width,
    height: Math.round(workArea.height)
  }
}

/**
 * 计算同窗侧翼展开/收起后的窗口几何，确保：
 * 1. 优先向剩余空间充足的一侧展开，尽量保持主查价面板原地不动；
 * 2. 展开与收起结果始终 clamp 在当前显示器 workArea 内（4K / 多屏兼容）；
 * 3. 主面板宽度 mainWidth 与侧翼附加宽度 wingExtraWidth 严格分离。
 */
export function getPriceCheckOverlayWingBounds({
  mainBounds = {},
  workArea = {},
  expanded = false,
  wingExtraWidth = PRICE_CHECK_SIDE_WING_EXTRA_WIDTH,
  preferredSide = ''
} = {}) {
  const areaX = Math.round(Number(workArea.x) || 0)
  const areaY = Math.round(Number(workArea.y) || 0)
  const areaWidth = Math.max(1, Math.round(Number(workArea.width) || 1920))
  const areaHeight = Math.max(1, Math.round(Number(workArea.height) || 1040))

  const rawMainWidth = Math.max(1, Math.round(Number(mainBounds.width) || Math.min(640, areaWidth)))
  const mainWidth = Math.min(rawMainWidth, areaWidth)
  const rawMainX = Number.isFinite(Number(mainBounds.x)) ? Math.round(Number(mainBounds.x)) : areaX
  const mainX = Math.round(Math.max(areaX, Math.min(rawMainX, areaX + areaWidth - mainWidth)))

  if (!expanded) {
    return {
      x: mainX,
      y: areaY,
      width: mainWidth,
      height: areaHeight,
      wingSide: null,
      wingExtraWidth: 0,
      mainWidth
    }
  }

  const requestedExtra = Math.max(
    0,
    Math.round(Number(wingExtraWidth) > 0 ? Number(wingExtraWidth) : PRICE_CHECK_SIDE_WING_EXTRA_WIDTH)
  )
  const totalWidth = Math.min(areaWidth, mainWidth + requestedExtra)
  const effectiveExtra = Math.max(0, totalWidth - mainWidth)
  if (effectiveExtra <= 0) {
    return {
      x: mainX,
      y: areaY,
      width: mainWidth,
      height: areaHeight,
      wingSide: null,
      wingExtraWidth: 0,
      mainWidth
    }
  }

  const availableRight = (areaX + areaWidth) - (mainX + mainWidth)
  const availableLeft = mainX - areaX
  let wingSide = 'right'
  if (preferredSide === 'right' && availableRight >= effectiveExtra) {
    wingSide = 'right'
  } else if (preferredSide === 'left' && availableLeft >= effectiveExtra) {
    wingSide = 'left'
  } else if (availableRight >= effectiveExtra) {
    wingSide = 'right'
  } else if (availableLeft >= effectiveExtra) {
    wingSide = 'left'
  } else {
    wingSide = availableRight >= availableLeft ? 'right' : 'left'
  }

  const desiredX = wingSide === 'left' ? mainX - effectiveExtra : mainX
  const clampedX = Math.round(Math.max(areaX, Math.min(desiredX, areaX + areaWidth - totalWidth)))

  return {
    x: clampedX,
    y: areaY,
    width: totalWidth,
    height: areaHeight,
    wingSide,
    wingExtraWidth: effectiveExtra,
    mainWidth
  }
}

export function cursorInsideBounds(cursor, bounds) {
  return cursor.x >= bounds.x &&
    cursor.x <= bounds.x + bounds.width &&
    cursor.y >= bounds.y &&
    cursor.y <= bounds.y + bounds.height
}

/**
 * 计算独立伴随侧翼窗的精确屏幕几何，主查价窗自身位置与尺寸全程不动：
 * 1. 优先向剩余空间充足的一侧展开（右侧优先，空间不足自动切左侧）；
 * 2. 高度优先适应内容，最大不超过当前显示器 workArea.height；
 * 3. 始终 clamp 在当前显示器 workArea 内（4K / 多屏兼容）。
 */
export function getPriceCheckSideWingWindowBounds({
  mainBounds = {},
  workArea = {},
  wingWidth = PRICE_CHECK_SIDE_WING_WIDTH,
  wingGap = PRICE_CHECK_SIDE_WING_GAP,
  wingHeight = 360,
  preferredSide = ''
} = {}) {
  const areaX = Math.round(Number(workArea.x) || 0)
  const areaY = Math.round(Number(workArea.y) || 0)
  const areaWidth = Math.max(1, Math.round(Number(workArea.width) || 1920))
  const areaHeight = Math.max(1, Math.round(Number(workArea.height) || 1040))

  const mainX = Number.isFinite(Number(mainBounds.x)) ? Math.round(Number(mainBounds.x)) : areaX
  const mainY = Number.isFinite(Number(mainBounds.y)) ? Math.round(Number(mainBounds.y)) : areaY
  const mainWidth = Math.max(1, Math.round(Number(mainBounds.width) || 560))

  const width = Math.min(
    areaWidth,
    Math.max(120, Math.round(Number(wingWidth) > 0 ? Number(wingWidth) : PRICE_CHECK_SIDE_WING_WIDTH))
  )
  const gap = Math.max(0, Math.round(Number.isFinite(Number(wingGap)) ? Number(wingGap) : PRICE_CHECK_SIDE_WING_GAP))
  const needed = width + gap

  const availableRight = (areaX + areaWidth) - (mainX + mainWidth)
  const availableLeft = mainX - areaX
  let wingSide = 'right'
  if (preferredSide === 'right' && availableRight >= needed) {
    wingSide = 'right'
  } else if (preferredSide === 'left' && availableLeft >= needed) {
    wingSide = 'left'
  } else if (availableRight >= needed) {
    wingSide = 'right'
  } else if (availableLeft >= needed) {
    wingSide = 'left'
  } else {
    wingSide = availableRight >= availableLeft ? 'right' : 'left'
  }

  const desiredX = wingSide === 'left' ? mainX - gap - width : mainX + mainWidth + gap
  const clampedX = Math.round(Math.max(areaX, Math.min(desiredX, areaX + areaWidth - width)))
  const minHeight = Math.min(80, areaHeight)
  const requestedHeight = Math.round(Number(wingHeight) > 0 ? Number(wingHeight) : 360)
  const height = Math.max(minHeight, Math.min(areaHeight, requestedHeight))
  const clampedY = Math.round(Math.max(areaY, Math.min(mainY, areaY + areaHeight - height)))

  return {
    x: clampedX,
    y: clampedY,
    width,
    height,
    wingSide,
    wingExtraWidth: width + gap,
    mainWidth
  }
}

/**
 * 判断光标是否位于「主查价窗 + 已展开伴随侧翼窗 + 两者之间桥接缝隙」构成的统一交互区内。
 */
export function cursorInsidePriceCheckZone(cursor, mainBounds, wingBounds = null) {
  if (!cursor || !mainBounds) return false
  if (cursorInsideBounds(cursor, mainBounds)) return true
  if (!wingBounds) return false
  if (cursorInsideBounds(cursor, wingBounds)) return true
  // 覆盖主窗与侧翼之间的水平缝隙（仅限侧翼垂直高度范围内），确保鼠标横移过缝隙不误判离区
  const bridgeMinX = Math.min(mainBounds.x, wingBounds.x)
  const bridgeMaxX = Math.max(mainBounds.x + mainBounds.width, wingBounds.x + wingBounds.width)
  return cursor.x >= bridgeMinX &&
    cursor.x <= bridgeMaxX &&
    cursor.y >= wingBounds.y &&
    cursor.y <= wingBounds.y + wingBounds.height
}

export function hasLeftPriceCheckIntent(cursor, anchor, bounds, enteredWindow = false) {
  if (cursorInsideBounds(cursor, bounds)) return false
  if (enteredWindow) return true
  const deltaX = cursor.x - anchor.x
  const deltaY = cursor.y - anchor.y
  return deltaX * deltaX + deltaY * deltaY > ANCHOR_RADIUS * ANCHOR_RADIUS
}
