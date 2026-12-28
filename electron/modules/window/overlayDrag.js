export const OVERLAY_DRAG_HIT_WIDTH = 72
export const OVERLAY_DRAG_HIT_HEIGHT = 24
export const STORY_OVERLAY_DRAG_HIT_TOP = 4
export const MAP_TRACKER_DRAG_HIT_WIDTH = 22

function finitePoint(point) {
  const screenX = Number(point?.screenX)
  const screenY = Number(point?.screenY)
  return Number.isFinite(screenX) && Number.isFinite(screenY)
    ? { screenX, screenY }
    : null
}

export function isPointInCenteredOverlayDragHandle(point, bounds, topOffset = 0) {
  const left = bounds.x + (bounds.width - OVERLAY_DRAG_HIT_WIDTH) / 2
  const top = bounds.y + topOffset
  return point.x >= left && point.x < left + OVERLAY_DRAG_HIT_WIDTH &&
    point.y >= top && point.y < top + OVERLAY_DRAG_HIT_HEIGHT
}

export function isPointInLeftOverlayDragHandle(point, bounds, hitWidth = MAP_TRACKER_DRAG_HIT_WIDTH) {
  if (!point || !bounds) return false
  return point.x >= bounds.x && point.x < bounds.x + hitWidth &&
    point.y >= bounds.y && point.y < bounds.y + bounds.height
}

export function normalizeInteractiveRects(rects, limit = 32) {
  if (!Array.isArray(rects)) return []
  const normalized = []
  for (const rect of rects) {
    if (normalized.length >= limit) break
    if (!rect || typeof rect !== 'object') continue
    const x = Number(rect.x)
    const y = Number(rect.y)
    const width = Number(rect.width)
    const height = Number(rect.height)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) continue
    if (width <= 0 || height <= 0) continue
    normalized.push({
      x: Math.max(0, Math.floor(x)),
      y: Math.max(0, Math.floor(y)),
      width: Math.ceil(width),
      height: Math.ceil(height)
    })
  }
  return normalized
}

export function interactiveRectsEqual(left = [], right = []) {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const a = left[i]
    const b = right[i]
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) return false
  }
  return true
}

export function isPointInInteractiveRects(point, bounds, rects, { fallbackAllWhenEmpty = true } = {}) {
  if (!point || !bounds) return false
  if (!Array.isArray(rects) || rects.length === 0) {
    if (!fallbackAllWhenEmpty) return false
    return point.x >= bounds.x && point.x < bounds.x + bounds.width &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height
  }
  for (const rect of rects) {
    const left = bounds.x + rect.x
    const top = bounds.y + rect.y
    if (
      point.x >= left && point.x < left + rect.width &&
      point.y >= top && point.y < top + rect.height
    ) {
      return true
    }
  }
  return false
}

export function getFixedOverlayDragBounds(point, workArea, size) {
  const width = Math.max(1, Math.round(Number(size?.width) || 1))
  const height = Math.max(1, Math.round(Number(size?.height) || 1))
  const minX = Math.round(workArea.x)
  const minY = Math.round(workArea.y)
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width))
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height))
  return {
    x: Math.max(minX, Math.min(maxX, Math.round(point.x))),
    y: Math.max(minY, Math.min(maxY, Math.round(point.y))),
    width,
    height
  }
}

export function resolveGameBoundsInDip(gameBounds, coordinateApi = null) {
  if (!gameBounds || typeof gameBounds !== 'object') return null
  const left = Number(gameBounds.left ?? gameBounds.x)
  const top = Number(gameBounds.top ?? gameBounds.y)
  const width = gameBounds.width !== undefined
    ? Number(gameBounds.width)
    : Number(gameBounds.right) - left
  const height = gameBounds.height !== undefined
    ? Number(gameBounds.height)
    : Number(gameBounds.bottom) - top
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  const right = left + width
  const bottom = top + height

  const toDip = coordinateApi?.screenToDipPoint || ((point) => point)
  const toDipRect = typeof coordinateApi?.screenToDipRect === 'function'
    ? coordinateApi.screenToDipRect
    : null
  const rect = toDipRect
    ? toDipRect({
        x: Math.round(left),
        y: Math.round(top),
        width: Math.round(width),
        height: Math.round(height)
      })
    : null
  if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0) {
    return {
      x: rect.x,
      y: rect.y,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
      physicalWidth: width,
      physicalHeight: height
    }
  }
  const topLeft = toDip({ x: left, y: top })
  const bottomRight = toDip({ x: right, y: bottom })
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: Math.max(1, bottomRight.x - topLeft.x),
    height: Math.max(1, bottomRight.y - topLeft.y),
    physicalWidth: width,
    physicalHeight: height
  }
}

export function rectIntersection(a, b) {
  if (!a || !b) return null
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function resolveVisibleClampRect(targetRect, displays = [], size = null) {
  if (!targetRect) return null
  if (!Array.isArray(displays) || displays.length === 0) {
    return { x: targetRect.x, y: targetRect.y, width: targetRect.width, height: targetRect.height }
  }
  let bestDisplay = null
  let bestArea = -1
  for (const display of displays) {
    const areaRect = display?.bounds || display?.workArea
    if (!areaRect) continue
    const inter = rectIntersection(targetRect, areaRect)
    const area = inter ? inter.width * inter.height : 0
    if (area > bestArea) {
      bestArea = area
      bestDisplay = display
    }
  }
  if (!bestDisplay || bestArea <= 0) {
    const primary = displays.find((d) => d?.primary) || displays[0]
    return primary?.workArea || primary?.bounds || {
      x: targetRect.x, y: targetRect.y, width: targetRect.width, height: targetRect.height
    }
  }
  const workArea = bestDisplay.workArea || bestDisplay.bounds
  const fullBounds = bestDisplay.bounds || workArea
  const coversBeyondWorkArea = Boolean(fullBounds && workArea && (
    targetRect.x < workArea.x ||
    targetRect.y < workArea.y ||
    targetRect.x + targetRect.width > workArea.x + workArea.width ||
    targetRect.y + targetRect.height > workArea.y + workArea.height
  ))
  const screenRect = coversBeyondWorkArea ? fullBounds : workArea
  const inter = rectIntersection(targetRect, screenRect)
  const minW = Math.max(1, Math.round(Number(size?.width) || 1))
  const minH = Math.max(1, Math.round(Number(size?.height) || 1))
  if (inter && inter.width >= Math.min(minW, screenRect.width) && inter.height >= Math.min(minH, screenRect.height)) {
    return inter
  }
  return screenRect
}

export class OverlayDragPassthroughController {
  constructor({ getWindow, getCursorPoint, isPointInHandle, onInteractiveChange = null, intervalMs = 32 }) {
    this.getWindow = getWindow
    this.getCursorPoint = getCursorPoint
    this.isPointInHandle = isPointInHandle
    this.onInteractiveChange = typeof onInteractiveChange === 'function' ? onInteractiveChange : null
    this.intervalMs = intervalMs
    this.timer = null
    this.enabled = true
    this.dragging = false
    this.ignoring = null
  }

  notifyInteractiveChange(interactive, window) {
    if (!this.onInteractiveChange) return
    if (!window || window.isDestroyed()) return
    this.onInteractiveChange(Boolean(interactive), window)
  }

  sync() {
    const window = this.getWindow()
    if (!window || window.isDestroyed()) return
    const overHandle = this.enabled && !this.dragging &&
      this.isPointInHandle(this.getCursorPoint(), window.getBounds(), window)
    const ignore = this.enabled && !this.dragging && !overHandle
    if (ignore === this.ignoring) return
    this.ignoring = ignore
    // 禁用 forward: true，杜绝 Electron 在 Windows 主进程挂载 WH_MOUSE_LL 全局低级鼠标钩子导致整机鼠标假死
    window.setIgnoreMouseEvents(ignore, { forward: false })
    this.notifyInteractiveChange(!ignore, window)
  }

  start() {
    if (this.timer == null) {
      this.timer = setInterval(() => this.sync(), this.intervalMs)
      this.timer.unref?.()
    }
    this.sync()
  }

  stop() {
    if (this.timer != null) clearInterval(this.timer)
    this.timer = null
    const wasInteractive = this.ignoring === false
    this.dragging = false
    this.ignoring = null
    if (wasInteractive) {
      this.notifyInteractiveChange(false, this.getWindow())
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled)
    this.sync()
  }

  setDragging(dragging) {
    this.dragging = Boolean(dragging)
    this.sync()
  }
}

export class OverlayDragSession {
  constructor() {
    this.active = null
  }

  begin(senderId, pointer, windowBounds) {
    const start = finitePoint(pointer)
    const x = Number(windowBounds?.x)
    const y = Number(windowBounds?.y)
    if (!start || !Number.isFinite(x) || !Number.isFinite(y)) {
      this.active = null
      return false
    }
    this.active = {
      senderId,
      start,
      window: { x, y }
    }
    return true
  }

  move(senderId, pointer) {
    const current = finitePoint(pointer)
    if (!this.active || this.active.senderId !== senderId || !current) return null
    return {
      x: Math.round(this.active.window.x + current.screenX - this.active.start.screenX),
      y: Math.round(this.active.window.y + current.screenY - this.active.start.screenY)
    }
  }

  end(senderId) {
    if (!this.active || this.active.senderId !== senderId) return false
    this.active = null
    return true
  }
}
