export const STORY_DIVIDER_GRIP_WIDTH = 14
export const DEFAULT_STORY_DIVIDER_RATIO = 0.64
export const MIN_STORY_DIVIDER_RATIO = 0.4
export const MAX_STORY_DIVIDER_RATIO = 0.75

export function normalizeStoryDividerRatio(value) {
  const ratio = Number(value)
  if (!Number.isFinite(ratio)) return DEFAULT_STORY_DIVIDER_RATIO
  return Math.max(MIN_STORY_DIVIDER_RATIO, Math.min(MAX_STORY_DIVIDER_RATIO, ratio))
}

export function isPointInStoryDividerGrip(point, overlayBounds, layout, ratio) {
  const bounds = getStoryDividerGripBounds(overlayBounds, layout, ratio)
  if (!bounds) return false
  return point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= bounds.y && point.y < bounds.y + bounds.height
}

export function getStoryDividerGripBounds(overlayBounds, layout, ratio) {
  if (!layout || layout.stacked || layout.width <= 0 || layout.height <= 0) return null
  const normalized = normalizeStoryDividerRatio(ratio)
  return {
    x: Math.round(overlayBounds.x + layout.left + layout.width * normalized - STORY_DIVIDER_GRIP_WIDTH / 2),
    y: Math.round(overlayBounds.y + layout.top),
    width: STORY_DIVIDER_GRIP_WIDTH,
    height: Math.max(1, Math.round(layout.height))
  }
}

export function getStoryDividerRatioFromGrip(gripBounds, overlayBounds, layout) {
  if (!layout || layout.width <= 0) return DEFAULT_STORY_DIVIDER_RATIO
  const centerX = gripBounds.x + STORY_DIVIDER_GRIP_WIDTH / 2
  return normalizeStoryDividerRatio((centerX - overlayBounds.x - layout.left) / layout.width)
}

export function storyOverlayBoundsEqual(first, second) {
  return first.x === second.x && first.y === second.y &&
    first.width === second.width && first.height === second.height
}

export function normalizeStoryInteractiveRects(rects) {
  if (!Array.isArray(rects)) return []
  const normalized = []
  for (const rect of rects) {
    if (!rect || typeof rect !== 'object') continue
    const x = Number(rect.x)
    const y = Number(rect.y)
    const width = Number(rect.width)
    const height = Number(rect.height)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) continue
    if (width <= 0 || height <= 0) continue
    normalized.push({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    })
  }
  return normalized
}

export function storyInteractiveRectsEqual(first, second) {
  if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) return false
  for (let i = 0; i < first.length; i += 1) {
    const a = first[i]
    const b = second[i]
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) return false
  }
  return true
}

export function isPointInStoryInteractiveRects(point, overlayBounds, rects) {
  if (!point || !overlayBounds || !Array.isArray(rects) || !rects.length) return false
  for (const rect of rects) {
    const left = overlayBounds.x + rect.x
    const top = overlayBounds.y + rect.y
    if (point.x >= left && point.x < left + rect.width && point.y >= top && point.y < top + rect.height) {
      return true
    }
  }
  return false
}
