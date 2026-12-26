export const OVERLAY_FONT_SCALE_MIN = 90
export const OVERLAY_FONT_SCALE_MAX = 150
export const OVERLAY_FONT_SCALE_DEFAULT = 100

export const OVERLAY_FONT_SCALE_PRESETS = Object.freeze([
  Object.freeze({ value: 90, label: '小', shortLabel: '90%' }),
  Object.freeze({ value: 100, label: '标准', shortLabel: '100%' }),
  Object.freeze({ value: 115, label: '适中', shortLabel: '115%' }),
  Object.freeze({ value: 130, label: '大号', shortLabel: '130%' }),
  Object.freeze({ value: 150, label: '特大', shortLabel: '150%' })
])

export const OVERLAY_FONT_SCALE_TARGETS = Object.freeze([
  'story',
  'priceCheck',
  'crafting',
  'mapTracker'
])

export const OVERLAY_FONT_SCALE_TARGET_META = Object.freeze([
  Object.freeze({ key: 'story', label: '剧情浮窗' }),
  Object.freeze({ key: 'priceCheck', label: '查价浮窗' }),
  Object.freeze({ key: 'crafting', label: '制作 / 洗图' }),
  Object.freeze({ key: 'mapTracker', label: '地图追踪' })
])

export const OVERLAY_FONT_SCALE_ROUTE_MAP = Object.freeze({
  '/story-overlay': 'story',
  '/price-check-overlay': 'priceCheck',
  '/overlay': 'crafting',
  '/map-tracker-overlay': 'mapTracker'
})

export const BASE_STORY_TIMER_COLUMN_WIDTH = 120
export const BASE_STORY_TIMER_ONLY_WIDTH = 160
export const BASE_CRAFTING_OVERLAY_SIZE = Object.freeze({ width: 300, height: 400 })
export const BASE_CRAFTING_LOG_HEIGHTS = Object.freeze({ collapsed: 30, expanded: 156 })
export const BASE_MAP_TRACKER_OVERLAY_SIZE = Object.freeze({ width: 240, height: 88 })

export function isOverlayFontScaleTarget(target) {
  return typeof target === 'string' && OVERLAY_FONT_SCALE_TARGETS.includes(target)
}

export function resolveOverlayFontScaleTargetForRoute(routePath = '') {
  return OVERLAY_FONT_SCALE_ROUTE_MAP[String(routePath || '')] || null
}

export function normalizeOverlayFontScale(value, fallback = OVERLAY_FONT_SCALE_DEFAULT) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback
  }
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  const clamped = Math.max(OVERLAY_FONT_SCALE_MIN, Math.min(OVERLAY_FONT_SCALE_MAX, Math.round(numeric)))
  return clamped
}

export function normalizeOverlayFontScaleOverride(value) {
  if (value === null || value === undefined || value === '' || value === 'global') {
    return null
  }
  return normalizeOverlayFontScale(value, null)
}

export function createDefaultOverlayFontScaleOverrides() {
  return {
    story: null,
    priceCheck: null,
    crafting: null,
    mapTracker: null
  }
}

export function normalizeOverlayFontScaleOverrides(overrides = {}) {
  const source = overrides && typeof overrides === 'object' ? overrides : {}
  const normalized = createDefaultOverlayFontScaleOverrides()
  for (const key of OVERLAY_FONT_SCALE_TARGETS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      normalized[key] = normalizeOverlayFontScaleOverride(source[key])
    }
  }
  return normalized
}

export function normalizeOverlayFontScaleConfig(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  return {
    global: normalizeOverlayFontScale(source.global ?? source.overlayFontScale, OVERLAY_FONT_SCALE_DEFAULT),
    overrides: normalizeOverlayFontScaleOverrides(source.overrides ?? source.overlayFontScaleOverrides)
  }
}

export function resolveOverlayFontScalePercent(config, target = null) {
  const normalized = normalizeOverlayFontScaleConfig(config)
  if (isOverlayFontScaleTarget(target) && normalized.overrides[target] != null) {
    return normalized.overrides[target]
  }
  return normalized.global
}

export function clampOverlayFontScaleFactor(factor = 1) {
  const numeric = Number(factor)
  if (!Number.isFinite(numeric)) return 1
  return Math.max(OVERLAY_FONT_SCALE_MIN / 100, Math.min(OVERLAY_FONT_SCALE_MAX / 100, numeric))
}

export function resolveOverlayFontScaleFactor(config, target = null) {
  return Number((resolveOverlayFontScalePercent(config, target) / 100).toFixed(4))
}

export function formatOverlayFontScaleLabel(percent) {
  const normalized = normalizeOverlayFontScale(percent)
  const preset = OVERLAY_FONT_SCALE_PRESETS.find(item => item.value === normalized)
  return preset ? `${preset.label} (${preset.value}%)` : `${normalized}%`
}

export function resolveStoryTimerColumnWidth(scaleFactor = 1) {
  const factor = clampOverlayFontScaleFactor(scaleFactor)
  if (factor <= 1) return BASE_STORY_TIMER_COLUMN_WIDTH
  return Math.round(BASE_STORY_TIMER_COLUMN_WIDTH * (1 + (factor - 1) * 0.72))
}

export function resolveStoryTimerOnlyWidth(scaleFactor = 1) {
  const factor = clampOverlayFontScaleFactor(scaleFactor)
  if (factor <= 1) return BASE_STORY_TIMER_ONLY_WIDTH
  return Math.round(BASE_STORY_TIMER_ONLY_WIDTH * (1 + (factor - 1) * 0.72))
}

export function resolveCraftingOverlaySize(scaleFactor = 1) {
  const factor = clampOverlayFontScaleFactor(scaleFactor)
  if (factor <= 1) return { ...BASE_CRAFTING_OVERLAY_SIZE }
  return {
    width: Math.round(BASE_CRAFTING_OVERLAY_SIZE.width * (1 + (factor - 1) * 0.68)),
    height: Math.round(BASE_CRAFTING_OVERLAY_SIZE.height * (1 + (factor - 1) * 0.75))
  }
}

export function resolveCraftingOverlayLogHeights(scaleFactor = 1) {
  const factor = clampOverlayFontScaleFactor(scaleFactor)
  if (factor <= 1) return { ...BASE_CRAFTING_LOG_HEIGHTS }
  return {
    collapsed: Math.round(BASE_CRAFTING_LOG_HEIGHTS.collapsed + (factor - 1) * 16),
    expanded: Math.round(BASE_CRAFTING_LOG_HEIGHTS.expanded + (factor - 1) * 84)
  }
}

export function resolveMapTrackerOverlaySize(scaleFactor = 1) {
  const factor = clampOverlayFontScaleFactor(scaleFactor)
  if (factor <= 1) return { ...BASE_MAP_TRACKER_OVERLAY_SIZE }
  return {
    width: Math.round(BASE_MAP_TRACKER_OVERLAY_SIZE.width * (1 + (factor - 1) * 0.75)),
    height: Math.round(BASE_MAP_TRACKER_OVERLAY_SIZE.height * (1 + (factor - 1) * 0.85))
  }
}
