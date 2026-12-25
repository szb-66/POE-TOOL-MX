const LAYOUT_KEYS = ['left', 'top', 'width', 'height']

function normalizeLayout(layout = {}) {
  return {
    stacked: Boolean(layout.stacked),
    left: Number(layout.left) || 0,
    top: Number(layout.top) || 0,
    width: Number(layout.width) || 0,
    height: Number(layout.height) || 0
  }
}

function normalizeInteractiveRects(rects = []) {
  if (!Array.isArray(rects)) return []
  const normalized = []
  for (const rect of rects) {
    if (!rect || typeof rect !== 'object') continue
    const x = Math.round(Number(rect.x) || 0)
    const y = Math.round(Number(rect.y) || 0)
    const width = Math.round(Number(rect.width) || 0)
    const height = Math.round(Number(rect.height) || 0)
    if (width <= 0 || height <= 0) continue
    normalized.push({ x, y, width, height })
  }
  return normalized
}

export function storyOverlayLayoutsEqual(first, second) {
  if (!first || !second || first.stacked !== second.stacked) return false
  return LAYOUT_KEYS.every(key => first[key] === second[key])
}

export function storyOverlayInteractiveRectsEqual(first, second) {
  if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) return false
  for (let i = 0; i < first.length; i += 1) {
    const a = first[i]
    const b = second[i]
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) return false
  }
  return true
}

export function createStoryOverlayGeometryReporter({ resize, updateLayout, syncInteractiveRects }) {
  let lastHeight = null
  let lastLayout = null
  let lastInteractiveRects = null

  return ({ height, layout, interactiveRects }) => {
    const nextHeight = Math.round(Number(height))
    if (Number.isFinite(nextHeight) && nextHeight > 0 && nextHeight !== lastHeight) {
      lastHeight = nextHeight
      resize(nextHeight)
    }

    if (layout) {
      const nextLayout = normalizeLayout(layout)
      if (!storyOverlayLayoutsEqual(lastLayout, nextLayout)) {
        lastLayout = nextLayout
        updateLayout(nextLayout)
      }
    }

    if (typeof syncInteractiveRects === 'function' && interactiveRects !== undefined) {
      const nextRects = normalizeInteractiveRects(interactiveRects)
      if (!storyOverlayInteractiveRectsEqual(lastInteractiveRects, nextRects)) {
        lastInteractiveRects = nextRects
        syncInteractiveRects(nextRects)
      }
    }
  }
}
