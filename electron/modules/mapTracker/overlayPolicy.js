import { BASE_MAP_TRACKER_OVERLAY_SIZE } from '../../../shared/overlayFontScale.js'

export function shouldShowMapTrackerOverlay(snapshot) {
  return Boolean(snapshot?.foreground && snapshot?.settings?.enabled && snapshot?.settings?.overlay?.enabled === true)
}

export function defaultMapTrackerOverlayBounds(workArea, size = BASE_MAP_TRACKER_OVERLAY_SIZE) {
  return { ...size, x: workArea.x + workArea.width - size.width - 24, y: workArea.y + 24 }
}
