export function toGlobalDipPoint(windowBounds, clientPoint) {
  return {
    x: Math.round(windowBounds.x + Number(clientPoint.x || 0)),
    y: Math.round(windowBounds.y + Number(clientPoint.y || 0))
  }
}

export const MIN_REGION_SIZE = Object.freeze({ width: 20, height: 10 })
export const TEMPLATE_SEARCH_MARGIN = 12

export function resolveCaptureSources(displays = [], sources = []) {
  const usableSources = sources.filter(source => source?.thumbnail && !source.thumbnail.isEmpty())
  const resolved = new Map()
  for (const display of displays) {
    const source = usableSources.find(candidate => String(candidate.display_id) === String(display.id))
    if (source) resolved.set(String(display.id), source)
  }
  if (resolved.size === displays.length) return resolved
  if (displays.length === 1 && usableSources.length === 1) {
    return new Map([[String(displays[0].id), usableSources[0]]])
  }
  const error = new Error(`无法匹配屏幕截图源（显示器 ${displays.length}，截图源 ${sources.length}，可用 ${usableSources.length}）`)
  error.code = 'CAPTURE_SOURCE_NOT_FOUND'
  error.details = {
    displayCount: displays.length,
    sourceCount: sources.length,
    usableSourceCount: usableSources.length,
    matchedDisplayCount: resolved.size
  }
  throw error
}

function finite(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function normalizeRectangle(start, end) {
  const startX = finite(start?.x)
  const startY = finite(start?.y)
  const endX = finite(end?.x)
  const endY = finite(end?.y)
  return {
    left: Math.min(startX, endX),
    top: Math.min(startY, endY),
    right: Math.max(startX, endX),
    bottom: Math.max(startY, endY)
  }
}

export function clampRectangle(rectangle, bounds) {
  const leftEdge = finite(bounds?.x ?? bounds?.left)
  const topEdge = finite(bounds?.y ?? bounds?.top)
  const rightEdge = finite(bounds?.right, leftEdge + finite(bounds?.width))
  const bottomEdge = finite(bounds?.bottom, topEdge + finite(bounds?.height))
  const left = Math.max(leftEdge, Math.min(rightEdge, finite(rectangle?.left)))
  const top = Math.max(topEdge, Math.min(bottomEdge, finite(rectangle?.top)))
  const right = Math.max(leftEdge, Math.min(rightEdge, finite(rectangle?.right)))
  const bottom = Math.max(topEdge, Math.min(bottomEdge, finite(rectangle?.bottom)))
  return normalizeRectangle({ x: left, y: top }, { x: right, y: bottom })
}

export function getRectangleSize(rectangle) {
  return {
    width: Math.max(0, Math.round(finite(rectangle?.right) - finite(rectangle?.left))),
    height: Math.max(0, Math.round(finite(rectangle?.bottom) - finite(rectangle?.top)))
  }
}

export function isRegionLargeEnough(rectangle, minimum = MIN_REGION_SIZE) {
  const size = getRectangleSize(rectangle)
  return size.width >= minimum.width && size.height >= minimum.height
}

export function dipRectangleToPhysical(windowDipBounds, clientRectangle, dipToScreenPoint) {
  const topLeft = dipToScreenPoint(toGlobalDipPoint(windowDipBounds, {
    x: clientRectangle.left,
    y: clientRectangle.top
  }))
  const bottomRight = dipToScreenPoint(toGlobalDipPoint(windowDipBounds, {
    x: clientRectangle.right,
    y: clientRectangle.bottom
  }))
  return normalizeRectangle(topLeft, bottomRight)
}

export function physicalRectangleToDipBounds(region, platform, screenToDipRect = rectangle => rectangle) {
  const physical = {
    x: Math.round(finite(region?.left)),
    y: Math.round(finite(region?.top)),
    width: Math.max(1, Math.round(finite(region?.right) - finite(region?.left))),
    height: Math.max(1, Math.round(finite(region?.bottom) - finite(region?.top)))
  }
  const converted = platform === 'win32' ? screenToDipRect(physical) : physical
  const left = Math.round(finite(converted?.x))
  const top = Math.round(finite(converted?.y))
  const right = Math.round(finite(converted?.x) + finite(converted?.width, 1))
  const bottom = Math.round(finite(converted?.y) + finite(converted?.height, 1))
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top)
  }
}

export function getDisplayPhysicalBounds(display, platform, dipToScreenPoint = (point) => point) {
  const bounds = display?.bounds || {}
  const windows = platform === 'win32'
  const topLeft = windows
    ? dipToScreenPoint({ x: finite(bounds.x), y: finite(bounds.y) })
    : { x: finite(bounds.x), y: finite(bounds.y) }
  const scaleFactor = windows ? finite(display?.scaleFactor, 1) : 1
  return {
    x: finite(topLeft?.x),
    y: finite(topLeft?.y),
    width: Math.round(finite(bounds.width) * scaleFactor),
    height: Math.round(finite(bounds.height) * scaleFactor)
  }
}

export function expandSearchRegion(selectedRegion, displayPhysicalBounds, margin = TEMPLATE_SEARCH_MARGIN) {
  return clampRectangle({
    left: finite(selectedRegion?.left) - margin,
    top: finite(selectedRegion?.top) - margin,
    right: finite(selectedRegion?.right) + margin,
    bottom: finite(selectedRegion?.bottom) + margin
  }, displayPhysicalBounds)
}

function normalizeOptionalBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const left = finite(bounds.left ?? bounds.x, Number.NaN)
  const top = finite(bounds.top ?? bounds.y, Number.NaN)
  const right = bounds.right !== undefined
    ? finite(bounds.right, Number.NaN)
    : left + finite(bounds.width, Number.NaN)
  const bottom = bounds.bottom !== undefined
    ? finite(bounds.bottom, Number.NaN)
    : top + finite(bounds.height, Number.NaN)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  const normRight = Math.round(right)
  const normBottom = Math.round(bottom)
  if (normRight <= normLeft || normBottom <= normTop) return null
  return { left: normLeft, top: normTop, right: normRight, bottom: normBottom }
}

export function intersectPhysicalBounds(firstBounds, secondBounds) {
  const a = normalizeOptionalBounds(firstBounds)
  const b = normalizeOptionalBounds(secondBounds)
  if (a && b) {
    const left = Math.max(a.left, b.left)
    const top = Math.max(a.top, b.top)
    const right = Math.min(a.right, b.right)
    const bottom = Math.min(a.bottom, b.bottom)
    if (right > left && bottom > top) {
      return { left, top, right, bottom }
    }
    return a
  }
  return a || b || null
}

/**
 * 计算预览截图外扩 padding 后的物理截取区域，按显示器边界与可选游戏客户区边界（clampBounds）交集严格钳制。
 */
export function computeClampedPreviewCaptureRegion(region, {
  padding = 28,
  displayBounds = null,
  clampBounds = null
} = {}) {
  const target = normalizeOptionalBounds(region)
  if (!target) return null
  const pad = Math.max(0, Math.min(120, Math.round(finite(padding, 28))))
  const effectiveBounds = intersectPhysicalBounds(displayBounds, clampBounds)
  const rawLeft = target.left - pad
  const rawTop = target.top - pad
  const rawRight = target.right + pad
  const rawBottom = target.bottom + pad
  if (!effectiveBounds) {
    return { left: rawLeft, top: rawTop, right: rawRight, bottom: rawBottom }
  }
  const left = Math.max(effectiveBounds.left, Math.min(effectiveBounds.right - 1, rawLeft))
  const top = Math.max(effectiveBounds.top, Math.min(effectiveBounds.bottom - 1, rawTop))
  const right = Math.max(left + 1, Math.min(effectiveBounds.right, rawRight))
  const bottom = Math.max(top + 1, Math.min(effectiveBounds.bottom, rawBottom))
  return { left, top, right, bottom }
}

export function physicalRectangleToImageCrop(selectedRegion, displayPhysicalBounds, imageSize) {
  const displayWidth = finite(displayPhysicalBounds?.width)
  const displayHeight = finite(displayPhysicalBounds?.height)
  const imageWidth = finite(imageSize?.width)
  const imageHeight = finite(imageSize?.height)
  if (displayWidth <= 0 || displayHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    throw new Error('截图或显示器尺寸无效')
  }
  const local = clampRectangle({
    left: finite(selectedRegion?.left) - finite(displayPhysicalBounds?.x),
    top: finite(selectedRegion?.top) - finite(displayPhysicalBounds?.y),
    right: finite(selectedRegion?.right) - finite(displayPhysicalBounds?.x),
    bottom: finite(selectedRegion?.bottom) - finite(displayPhysicalBounds?.y)
  }, { x: 0, y: 0, width: displayWidth, height: displayHeight })
  const scaleX = imageWidth / displayWidth
  const scaleY = imageHeight / displayHeight
  const x = Math.max(0, Math.floor(local.left * scaleX))
  const y = Math.max(0, Math.floor(local.top * scaleY))
  return {
    x,
    y,
    width: Math.max(1, Math.min(imageWidth - x, Math.ceil(local.right * scaleX) - x)),
    height: Math.max(1, Math.min(imageHeight - y, Math.ceil(local.bottom * scaleY) - y)),
    targetSize: getRectangleSize(local)
  }
}

export function hasUsefulPixelVariance(bitmap, minimumRange = 8) {
  if (!bitmap || bitmap.length < 4) return false
  let minimum = 255
  let maximum = 0
  const stride = Math.max(4, Math.floor(bitmap.length / 4096 / 4) * 4)
  for (let index = 0; index < bitmap.length; index += stride) {
    for (let channel = 0; channel < 3 && index + channel < bitmap.length; channel += 1) {
      const value = bitmap[index + channel]
      minimum = Math.min(minimum, value)
      maximum = Math.max(maximum, value)
    }
  }
  return maximum - minimum >= minimumRange
}

export function normalizePickerPresentation(options = {}) {
  const grid = options.grid
  if (grid != null && (!Number.isInteger(grid.columns) || !Number.isInteger(grid.rows) || grid.columns < 1 || grid.columns > 24 || grid.rows < 1 || grid.rows > 24)) throw new Error('框选网格行列数无效')
  return { grid: grid ? { columns: grid.columns, rows: grid.rows } : undefined,
    title: typeof options.title === 'string' ? options.title.slice(0, 120) : undefined,
    hint: typeof options.hint === 'string' ? options.hint.slice(0, 240) : undefined }
}
