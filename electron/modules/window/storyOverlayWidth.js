import {
  BASE_STORY_TIMER_COLUMN_WIDTH,
  BASE_STORY_TIMER_ONLY_WIDTH,
  resolveStoryTimerColumnWidth,
  resolveStoryTimerOnlyWidth
} from '../../../shared/overlayFontScale.js'

export const STORY_TIMER_COLUMN_WIDTH = BASE_STORY_TIMER_COLUMN_WIDTH
export const STORY_TIMER_ONLY_WIDTH = BASE_STORY_TIMER_ONLY_WIDTH

export function getStoryOverlayRequestedWidth(snapshot = {}, contentWidth = 460, fontScaleFactor = 1) {
  const storyEnabled = snapshot?.modules?.story !== false
  const skillsEnabled = snapshot?.modules?.skills !== false
  const timerEnabled = snapshot?.timer?.enabled === true
  const timerOnlyWidth = resolveStoryTimerOnlyWidth(fontScaleFactor)
  const timerColumnWidth = resolveStoryTimerColumnWidth(fontScaleFactor)
  if (!storyEnabled && !skillsEnabled) return timerEnabled ? timerOnlyWidth : contentWidth
  return contentWidth + (timerEnabled ? timerColumnWidth : 0)
}
