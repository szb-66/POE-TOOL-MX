import { BrowserWindow, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultMapTrackerOverlayBounds, shouldShowMapTrackerOverlay } from './overlayPolicy.js'
import { OverlayDragPassthroughController, OverlayDragSession, getFixedOverlayDragBounds, isPointInLeftOverlayDragHandle } from '../window/overlayDrag.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../window/createAppWindow.js'
import { BASE_MAP_TRACKER_OVERLAY_SIZE, clampOverlayFontScaleFactor, resolveMapTrackerOverlaySize } from '../../../shared/overlayFontScale.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
// 固定尺寸常量：拖动钳制必须使用确定性目标尺寸而非 getBounds()，否则 Windows DPI 往返漂移会让窗口越拖越大
export const MAP_TRACKER_OVERLAY_SIZE = BASE_MAP_TRACKER_OVERLAY_SIZE

function buildOverlaySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null
  const { summary: _omitSummary, ...light } = snapshot
  return light
}

export class MapTrackerOverlayManager {
  constructor({ service } = {}) { this.service = service; this.window = null; this.snapshot = null; this.loaded = false; this.fontScaleFactor = 1; this.dragSession = new OverlayDragSession(); this.unsubscribe = service.onSnapshot((value) => this.update(value)) }
  getOverlaySize() { return resolveMapTrackerOverlaySize(this.fontScaleFactor) }
  defaultBounds() { return defaultMapTrackerOverlayBounds(screen.getPrimaryDisplay().workArea, this.getOverlaySize()) }
  getWindow() { return this.window && !this.window.isDestroyed() ? this.window : null }
  setDragging(dragging) { this.dragPassthrough?.setDragging(dragging) }
  setFontScale(factor) {
    const next = clampOverlayFontScaleFactor(factor)
    if (next === this.fontScaleFactor) return true
    this.fontScaleFactor = next
    if (this.window && !this.window.isDestroyed()) {
      const bounds = this.window.getBounds()
      const display = screen.getDisplayNearestPoint?.(bounds) || screen.getPrimaryDisplay()
      this.window.setBounds(getFixedOverlayDragBounds(bounds, display.workArea, this.getOverlaySize()), false)
      this.dragPassthrough?.sync?.()
    }
    return true
  }
  ensureWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window
    const position = this.snapshot?.settings?.overlay || {}; const defaults = this.defaultBounds(); const size = this.getOverlaySize()
    const rawPoint = { x: Number.isFinite(position.x) ? position.x : defaults.x, y: Number.isFinite(position.y) ? position.y : defaults.y }
    const display = screen.getDisplayNearestPoint?.(rawPoint) || screen.getPrimaryDisplay()
    const initialBounds = getFixedOverlayDragBounds(rawPoint, display.workArea, size)
    this.window = new BrowserWindow(createOverlayWindowOptions({ ...initialBounds, frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: true, show: false, focusable: false, webPreferences: { preload: path.resolve(moduleDir, '../../preload.cjs'), nodeIntegration: false, contextIsolation: true, webSecurity: true } }, { title: WINDOW_TITLES.MAP_TRACKER_OVERLAY }))
    lockWindowTitle(this.window, WINDOW_TITLES.MAP_TRACKER_OVERLAY)
    this.window.setAlwaysOnTop(true, 'screen-saver'); this.window.setIgnoreMouseEvents(true, { forward: false })
    this.dragPassthrough = new OverlayDragPassthroughController({
      getWindow: () => this.window,
      getCursorPoint: () => screen.getCursorScreenPoint(),
      isPointInHandle: (point, bounds, win) => Boolean(win?.isVisible()) && this.shouldShow() && isPointInLeftOverlayDragHandle(point, bounds)
    })
    this.window.webContents.on('did-finish-load', () => { this.loaded = true; this.send() })
    this.window.on('moved', () => { if (this.dragSession.active) return; if (!this.window || this.window.isDestroyed()) return; const [x, y] = this.window.getPosition(); void this.service.updateSettings({ overlay: { ...this.snapshot.settings.overlay, x, y } }) })
    this.window.on('closed', () => { this.window = null; this.loaded = false; this.dragPassthrough?.stop() })
    const devServerUrl = process.env.VITE_DEV_SERVER_URL
    if (process.env.NODE_ENV === 'development' && devServerUrl) void this.window.loadURL(`${devServerUrl}#/map-tracker-overlay`)
    else void this.window.loadFile(path.resolve(moduleDir, '../../../dist/index.html'), { hash: '/map-tracker-overlay' })
    return this.window
  }
  shouldShow() { return shouldShowMapTrackerOverlay(this.snapshot) }
  send() { if (this.loaded && this.window && !this.window.isDestroyed()) this.window.webContents.send('map-tracker:snapshot', this.snapshot) }
  update(snapshot) {
    this.snapshot = structuredClone(buildOverlaySnapshot(snapshot))
    this.send()
    if (this.shouldShow()) {
      const win = this.ensureWindow()
      if (!win.isVisible()) {
        win.setAlwaysOnTop?.(true, 'screen-saver')
        win.showInactive()
      }
      this.dragPassthrough?.start()
    } else {
      this.dragPassthrough?.stop()
      this.window?.hide()
    }
  }
  async control(action) {
    if (action === 'show') this.update(this.service.snapshot({ allowStaleSummary: true }))
    else if (action === 'hide') { this.dragPassthrough?.stop(); this.window?.hide() }
    else if (action === 'reset') { const bounds = this.defaultBounds(); this.ensureWindow().setBounds(bounds); await this.service.updateSettings({ overlay: { ...this.snapshot.settings.overlay, x: bounds.x, y: bounds.y } }) }
    return { available: true, visible: Boolean(this.window?.isVisible()) }
  }
  destroy() { this.unsubscribe?.(); this.unsubscribe = null; this.dragPassthrough?.stop(); if (this.window && !this.window.isDestroyed()) this.window.destroy(); this.window = null }
}
