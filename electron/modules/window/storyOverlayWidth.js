import {
  BASE_STORY_TIMER_COLUMN_WIDTH,
  BASE_STORY_TIMER_ONLY_WIDTH,
  clampOverlayFontScaleFactor,
  resolveStoryTimerOnlyWidth
} from '../../../shared/overlayFontScale.js'

export const DEFAULT_STORY_OVERLAY_CONTENT_WIDTH = 860
export const STORY_TIMER_COLUMN_WIDTH = BASE_STORY_TIMER_COLUMN_WIDTH
export const STORY_TIMER_ONLY_WIDTH = BASE_STORY_TIMER_ONLY_WIDTH

export function getStoryOverlayRequestedWidth(snapshot = {}, contentWidth = DEFAULT_STORY_OVERLAY_CONTENT_WIDTH, fontScaleFactor = 1) {
  const storyEnabled = snapshot?.modules?.story !== false
  const skillsEnabled = snapshot?.modules?.skills !== false
  const timerEnabled = snapshot?.timer?.enabled === true
  const timerOnlyWidth = resolveStoryTimerOnlyWidth(fontScaleFactor)
  if (!storyEnabled && !skillsEnabled) return timerEnabled ? timerOnlyWidth : contentWidth
  const factor = clampOverlayFontScaleFactor(fontScaleFactor)
  if (factor <= 1) return contentWidth
  return Math.round(contentWidth * (1 + (factor - 1) * 0.36))
}
