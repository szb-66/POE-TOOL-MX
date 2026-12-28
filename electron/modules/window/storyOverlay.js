/**
 * Purpose: 剧情浮窗（StoryOverlay）窗口管理、拖拽穿透、分隔条比例与透明度控制。
 */
import {
  OVERLAY_PRELOAD_PATH,
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  destroyWindowIfAlive,
  loadAppRoute,
  lockWindowTitle
} from './createAppWindow.js'
import {
  DEFAULT_STORY_DIVIDER_RATIO,
  getStoryDividerGripBounds,
  getStoryDividerRatioFromGrip,
  isPointInStoryDividerGrip,
  isPointInStoryInteractiveRects,
  normalizeStoryDividerRatio,
  normalizeStoryInteractiveRects,
  storyInteractiveRectsEqual,
  storyOverlayBoundsEqual
} from './storyGrip.js'
import { STORY_TIMER_ONLY_WIDTH, getStoryOverlayRequestedWidth } from './storyOverlayWidth.js'
import { clampOverlayFontScaleFactor, resolveStoryTimerOnlyWidth } from '../../../shared/overlayFontScale.js'
import {
  OverlayDragPassthroughController,
  STORY_OVERLAY_DRAG_HIT_TOP,
  getFixedOverlayDragBounds,
  isPointInCenteredOverlayDragHandle
} from './overlayDrag.js'

export function createStoryOverlayController({
  BrowserWindow,
  screen,
  loadWindowState,
  saveWindowState,
  installExternalLinkPolicy
}) {
  let storyOverlayWindow = null
  let storyOverlaySnapshot = null
  let storyOverlaySize = { width: 860, height: 152 }
  let storyOverlayContentWidth = 860
  let storyOverlayLayout = null
  let storyOverlayInteractiveRects = []
  let storyOverlayDividerRatio = DEFAULT_STORY_DIVIDER_RATIO
  let storyOverlayOpacity = 100
  let storyOverlayFontScale = 1

  const storyOverlayDragPassthrough = new OverlayDragPassthroughController({
    getWindow: () => storyOverlayWindow,
    getCursorPoint: () => screen.getCursorScreenPoint(),
    isPointInHandle: (point, bounds) => storyOverlayOpacity > 0 && storyOverlayWindow?.isVisible() &&
      (isPointInCenteredOverlayDragHandle(point, bounds, STORY_OVERLAY_DRAG_HIT_TOP) ||
        isPointInStoryDividerGrip(point, bounds, storyOverlayLayout, storyOverlayDividerRatio) ||
        isPointInStoryInteractiveRects(point, bounds, storyOverlayInteractiveRects))
  })

  function getStoryOverlayBounds(width, height) {
    const saved = loadWindowState().storyOverlayBounds
    const displays = screen.getAllDisplays()
    const matchedDisplay = saved && displays.find(display => {
      const bounds = display.workArea
      return saved.x + 80 >= bounds.x && saved.x < bounds.x + bounds.width &&
        saved.y + 40 >= bounds.y && saved.y < bounds.y + bounds.height
    })
    if (matchedDisplay) {
      const area = matchedDisplay.workArea
      const clampedWidth = Math.min(width, area.width)
      const clampedHeight = Math.min(height, area.height)
      const maxX = Math.max(area.x, area.x + area.width - clampedWidth)
      const maxY = Math.max(area.y, area.y + area.height - clampedHeight)
      return {
        x: Math.max(area.x, Math.min(maxX, Math.round(saved.x))),
        y: Math.max(area.y, Math.min(maxY, Math.round(saved.y))),
        width: clampedWidth,
        height: clampedHeight
      }
    }
    const primary = screen.getPrimaryDisplay().workArea
    const clampedWidth = Math.min(width, primary.width)
    const clampedHeight = Math.min(height, primary.height)
    const maxX = Math.max(primary.x, primary.x + primary.width - clampedWidth)
    return {
      x: Math.max(primary.x, Math.min(maxX, Math.round(primary.x + (primary.width - clampedWidth) / 2))),
      y: primary.y + 20,
      width: clampedWidth,
      height: clampedHeight
    }
  }

  function publishStoryDividerRatio() {
    if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return
    storyOverlayWindow.webContents.send('story-overlay-divider-ratio', storyOverlayDividerRatio)
  }

  function setStoryOverlayOpacity(opacity) {
    const number = Number(opacity)
    storyOverlayOpacity = Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 100
    const nativeOpacity = storyOverlayOpacity / 100
    if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
      storyOverlayWindow.setOpacity(nativeOpacity)
      if (storyOverlayOpacity === 0) {
        storyOverlayDragPassthrough.stop()
        if (storyOverlayWindow.isVisible?.()) storyOverlayWindow.hide()
        return true
      } else if (!storyOverlayWindow.isVisible?.() && !storyOverlayWindow.webContents?.isLoadingMainFrame?.()) {
        storyOverlayWindow.setAlwaysOnTop?.(true, 'screen-saver')
        storyOverlayWindow.showInactive()
        storyOverlayDragPassthrough.start()
        return true
      }
    }
    if (storyOverlayOpacity === 0) {
      storyOverlayDragPassthrough.stop()
      return true
    }
    storyOverlayDragPassthrough.sync()
    return true
  }

  function resizeStoryOverlay(size) {
    if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
    const display = screen.getDisplayMatching(storyOverlayWindow.getBounds())
    const maxHeight = Math.max(180, Math.floor(display.workArea.height * 0.7))
    const bounds = storyOverlayWindow.getBounds()
    const requestedHeight = typeof size === 'object' ? size?.height : size
    const requestedWidth = typeof size === 'object' ? size?.width : null
    const nextHeight = requestedHeight == null
      ? storyOverlaySize.height
      : Math.max(52, Math.min(maxHeight, Math.round(Number(requestedHeight) || 152)))
    if (requestedWidth != null) {
      storyOverlayContentWidth = Math.max(320, Math.min(1200, Math.round(Number(requestedWidth) || 860)))
    }
    const minTimerOnlyWidth = resolveStoryTimerOnlyWidth(storyOverlayFontScale)
    const maxWidth = Math.max(minTimerOnlyWidth, display.workArea.width)
    const desiredWidth = getStoryOverlayRequestedWidth(storyOverlaySnapshot, storyOverlayContentWidth, storyOverlayFontScale)
    const nextWidth = Math.max(minTimerOnlyWidth, Math.min(maxWidth, desiredWidth))
    storyOverlaySize = { width: nextWidth, height: nextHeight }
    const maxX = display.workArea.x + display.workArea.width - nextWidth
    const maxY = display.workArea.y + display.workArea.height - nextHeight
    const nextX = Math.max(display.workArea.x, Math.min(maxX, bounds.x))
    const nextY = Math.max(display.workArea.y, Math.min(maxY, bounds.y))
    const nextBounds = { ...bounds, x: nextX, y: nextY, width: nextWidth, height: nextHeight }
    if (storyOverlayBoundsEqual(bounds, nextBounds)) return true
    storyOverlayWindow.setBounds(nextBounds)
    storyOverlayDragPassthrough.sync()
    return true
  }

  function setStoryOverlayFontScale(factor) {
    const next = clampOverlayFontScaleFactor(factor)
    if (next === storyOverlayFontScale) return true
    storyOverlayFontScale = next
    if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
      resizeStoryOverlay({})
    }
    return true
  }

  function createStoryOverlayWindow(initialSnapshot = null, options = {}) {
    const configuredWidth = typeof options === 'object' ? options?.width : options
    const requestedOpacity = typeof options === 'object' ? options?.opacity : storyOverlayOpacity
    if (typeof options === 'object' && options?.fontScale != null) {
      storyOverlayFontScale = clampOverlayFontScaleFactor(options.fontScale)
    }
    if (requestedOpacity != null) {
      const number = Number(requestedOpacity)
      storyOverlayOpacity = Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 100
    }
    storyOverlayDividerRatio = normalizeStoryDividerRatio(loadWindowState().storyOverlayDividerRatio)
    storyOverlayContentWidth = Math.max(320, Math.min(1200, Math.round(Number(configuredWidth) || storyOverlayContentWidth || 860)))
    if (initialSnapshot) storyOverlaySnapshot = initialSnapshot
    if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
      resizeStoryOverlay({ width: configuredWidth })
      setStoryOverlayOpacity(storyOverlayOpacity)
      if (storyOverlayOpacity > 0) {
        storyOverlayWindow.setAlwaysOnTop?.(true, 'screen-saver')
        storyOverlayWindow.showInactive()
        storyOverlayDragPassthrough.start()
      } else {
        storyOverlayDragPassthrough.stop()
        if (storyOverlayWindow.isVisible?.()) storyOverlayWindow.hide()
      }
      if (initialSnapshot) storyOverlayWindow.webContents.send('story-overlay-state', initialSnapshot)
      publishStoryDividerRatio()
      return storyOverlayWindow
    }

    const width = getStoryOverlayRequestedWidth(storyOverlaySnapshot, storyOverlayContentWidth, storyOverlayFontScale)
    const height = 152
    const initialBounds = getStoryOverlayBounds(width, height)
    storyOverlaySize = { width: initialBounds.width, height: initialBounds.height }
    storyOverlayWindow = new BrowserWindow(createOverlayWindowOptions({
      ...initialBounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      show: false,
      webPreferences: createBaseWebPreferences(OVERLAY_PRELOAD_PATH)
    }, { title: WINDOW_TITLES.STORY_OVERLAY }))
    lockWindowTitle(storyOverlayWindow, WINDOW_TITLES.STORY_OVERLAY)
    installExternalLinkPolicy(storyOverlayWindow.webContents, () => {})
    storyOverlayWindow.setAlwaysOnTop(true, 'screen-saver')
    loadAppRoute(storyOverlayWindow, { hash: '/story-overlay' })

    storyOverlayWindow.setIgnoreMouseEvents(true, { forward: false })
    storyOverlayWindow.setOpacity(storyOverlayOpacity / 100)
    const overlayWindow = storyOverlayWindow
    overlayWindow.webContents.once('did-finish-load', () => {
      if (storyOverlayWindow !== overlayWindow || overlayWindow.isDestroyed()) return
      if (initialSnapshot) overlayWindow.webContents.send('story-overlay-state', initialSnapshot)
      if (storyOverlayOpacity > 0) {
        overlayWindow.setAlwaysOnTop?.(true, 'screen-saver')
        overlayWindow.showInactive()
        storyOverlayDragPassthrough.start()
      } else {
        storyOverlayDragPassthrough.stop()
        if (overlayWindow.isVisible?.()) overlayWindow.hide()
      }
      publishStoryDividerRatio()
    })

    let saveTimer
    overlayWindow.on('move', () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        if (storyOverlayWindow !== overlayWindow || overlayWindow.isDestroyed()) return
        const { x, y } = overlayWindow.getBounds()
        saveWindowState({ storyOverlayBounds: { x, y } })
      }, 250)
    })
    overlayWindow.on('closed', () => {
      clearTimeout(saveTimer)
      if (storyOverlayWindow !== overlayWindow) return
      storyOverlayWindow = null
      storyOverlayInteractiveRects = []
      storyOverlayDragPassthrough.stop()
    })
    return storyOverlayWindow
  }

  function setStoryOverlayDragging(dragging) {
    storyOverlayDragPassthrough.setDragging(dragging)
  }

  function getStoryOverlayDividerBounds() {
    if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return null
    return getStoryDividerGripBounds(storyOverlayWindow.getBounds(), storyOverlayLayout, storyOverlayDividerRatio)
  }

  function setStoryOverlayDividerDragging(dragging) {
    storyOverlayDragPassthrough.setDragging(dragging)
    if (!dragging) saveWindowState({ storyOverlayDividerRatio })
  }

  function moveStoryOverlayDividerTo(point) {
    if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
    const currentBounds = getStoryOverlayDividerBounds()
    const x = Number(point?.x)
    if (!currentBounds || !Number.isFinite(x)) return false
    storyOverlayDividerRatio = getStoryDividerRatioFromGrip(
      { ...currentBounds, x },
      storyOverlayWindow.getBounds(),
      storyOverlayLayout
    )
    publishStoryDividerRatio()
    return true
  }

  function moveStoryOverlayTo(point) {
    if (!storyOverlayWindow || storyOverlayWindow.isDestroyed()) return false
    const display = screen.getDisplayNearestPoint(point)
    const nextBounds = getFixedOverlayDragBounds(point, display.workArea, storyOverlaySize)
    storyOverlayWindow.setBounds(nextBounds, false)
    return true
  }

  function updateStoryOverlayLayout(layout) {
    const numeric = key => Math.max(0, Number(layout?.[key]) || 0)
    const nextLayout = {
      stacked: Boolean(layout?.stacked),
      left: numeric('left'),
      top: numeric('top'),
      width: numeric('width'),
      height: numeric('height')
    }
    if (storyOverlayLayout && storyOverlayLayout.stacked === nextLayout.stacked &&
      storyOverlayLayout.left === nextLayout.left && storyOverlayLayout.top === nextLayout.top &&
      storyOverlayLayout.width === nextLayout.width && storyOverlayLayout.height === nextLayout.height) return true
    storyOverlayLayout = nextLayout
    storyOverlayDragPassthrough.sync()
    return true
  }

  function updateStoryOverlayInteractiveRects(rects) {
    const nextRects = normalizeStoryInteractiveRects(rects)
    if (storyInteractiveRectsEqual(storyOverlayInteractiveRects, nextRects)) return true
    storyOverlayInteractiveRects = nextRects
    storyOverlayDragPassthrough.sync()
    return true
  }

  function updateStoryOverlay(snapshot) {
    storyOverlaySnapshot = snapshot || null
    if (storyOverlayWindow && !storyOverlayWindow.isDestroyed()) {
      resizeStoryOverlay({})
      storyOverlayWindow.webContents.send('story-overlay-state', storyOverlaySnapshot)
    }
    return true
  }

  function getStoryOverlaySnapshot() {
    return storyOverlaySnapshot
  }

  function getStoryOverlayDividerRatio() {
    return storyOverlayDividerRatio
  }

  function closeStoryOverlayWindow() {
    const overlayWindow = storyOverlayWindow
    storyOverlayWindow = null
    storyOverlayInteractiveRects = []
    storyOverlayDragPassthrough.stop()
    destroyWindowIfAlive(overlayWindow)
  }

  function getStoryOverlayWindow() {
    return storyOverlayWindow
  }

  return {
    createStoryOverlayWindow,
    resizeStoryOverlay,
    setStoryOverlayDragging,
    getStoryOverlayDividerBounds,
    setStoryOverlayDividerDragging,
    moveStoryOverlayDividerTo,
    moveStoryOverlayTo,
    setStoryOverlayOpacity,
    setStoryOverlayFontScale,
    updateStoryOverlayLayout,
    updateStoryOverlayInteractiveRects,
    updateStoryOverlay,
    getStoryOverlaySnapshot,
    getStoryOverlayDividerRatio,
    closeStoryOverlayWindow,
    getStoryOverlayWindow
  }
}
