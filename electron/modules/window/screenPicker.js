/**
 * Purpose: 屏幕坐标与区域框选会话控制器，负责多屏窗口创建、按需截屏与单次结算。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  WINDOW_TITLES,
  createBaseWebPreferences,
  createOverlayWindowOptions,
  lockWindowTitle
} from './createAppWindow.js'
import {
  dipRectangleToPhysical,
  getDisplayPhysicalBounds,
  getRectangleSize,
  hasUsefulPixelVariance,
  isRegionLargeEnough,
  normalizePickerPresentation,
  physicalRectangleToImageCrop,
  resolveCaptureSources,
  toGlobalDipPoint
} from './coordinates.js'

const windowDir = path.dirname(fileURLToPath(import.meta.url))
const PICKER_HTML_PATH = path.join(windowDir, 'picker/screenPicker.html')
const PICKER_PRELOAD_PATH = path.join(windowDir, 'picker/pickerPreload.cjs')
const PICKER_HIDE_SETTLE_MS = 50

function normalizeMinimumRegionSize(raw) {
  const width = Number(raw?.width)
  const height = Number(raw?.height)
  return {
    width: Number.isFinite(width) && width >= 1 ? Math.round(width) : 20,
    height: Number.isFinite(height) && height >= 1 ? Math.round(height) : 10
  }
}

function encodePickerContextArg(context) {
  const payload = {
    mode: context.mode,
    purpose: context.purpose || '',
    grid: context.grid,
    title: context.title,
    hint: context.hint,
    scaleFactor: context.scaleFactor,
    minimumSize: context.minimumSize
  }
  return `--screen-picker-context=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function screenPickerFailure(error, fallbackCode = 'SCREEN_CAPTURE_FAILED') {
  return {
    success: false,
    canceled: false,
    error: {
      code: error?.code || fallbackCode,
      message: error?.message || String(error || '屏幕捕获失败'),
      ...(error?.details ? { details: error.details } : {})
    }
  }
}

function pickerBusyFailure() {
  return screenPickerFailure(Object.assign(
    new Error('已有其他屏幕选取会话正在进行'),
    { code: 'PICKER_BUSY' }
  ))
}

export function createScreenPickerController({
  BrowserWindow,
  screen,
  desktopCapturer,
  installExternalLinkPolicy,
  minimizeMainWindowForAutomation,
  getWindowActivation,
  describeGameActivationFailure
}) {
  let screenPickerSession = null
  let pickerPreparing = false

  function physicalDisplayBounds(display) {
    return getDisplayPhysicalBounds(display, process.platform, (point) => screen.dipToScreenPoint(point))
  }

  async function captureDisplays(displays) {
    const maximum = displays.reduce((size, display) => {
      const physical = physicalDisplayBounds(display)
      return { width: Math.max(size.width, physical.width), height: Math.max(size.height, physical.height) }
    }, { width: 1, height: 1 })
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: maximum })
    const resolved = resolveCaptureSources(displays, sources)
    const screenshots = new Map()
    displays.forEach((display) => {
      const source = resolved.get(String(display.id))
      screenshots.set(String(display.id), source.thumbnail)
    })
    return screenshots
  }

  async function captureSingleDisplay(display) {
    const screenshots = await captureDisplays([display])
    return screenshots.get(String(display.id)) || null
  }

  function settleScreenPicker(result) {
    const session = screenPickerSession
    if (!session || session.settled) return

    session.settled = true
    screenPickerSession = null

    session.windows.forEach(win => {
      if (!win.isDestroyed()) win.close()
    })
    session.screenshots.clear()
    session.resolve(result)
  }

  function revealPickerWindows() {
    const session = screenPickerSession
    if (!session || session.settled || !session.revealed || session.capturing) return
    session.readyWindows.forEach(win => {
      if (!win.isDestroyed()) win.show()
    })
  }

  function createScreenPickerSession(mode, screenshots = new Map(), options = {}) {
    if (screenPickerSession) {
      return mode === screenPickerSession.mode
        ? screenPickerSession.promise
        : Promise.resolve(pickerBusyFailure())
    }

    let resolveSession
    const promise = new Promise(resolve => {
      resolveSession = resolve
    })

    screenPickerSession = {
      mode,
      promise,
      resolve: resolveSession,
      windows: [],
      contexts: new Map(),
      displays: new Map(),
      screenshots,
      options,
      captureImage: options.captureImage !== false,
      capturing: false,
      settled: false,
      revealed: false,
      readyWindows: new Set()
    }

    return promise
  }

  function openScreenPickerWindows(mode, displays) {
    const session = screenPickerSession
    if (!session || session.mode !== mode) return

    try {
      displays.forEach(display => {
        const physicalBounds = physicalDisplayBounds(display)
        const displayId = String(display.id)
        const context = {
          mode,
          purpose: session.options?.purpose || '',
          grid: session.options?.grid,
          title: session.options?.title,
          hint: session.options?.hint,
          displayId,
          scaleFactor: display.scaleFactor,
          displayDipBounds: display.bounds,
          displayPhysicalBounds: physicalBounds,
          minimumSize: normalizeMinimumRegionSize(session.options?.minimumSize)
        }
        const pickerWindow = new BrowserWindow(createOverlayWindowOptions({
          ...display.bounds,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          alwaysOnTop: true,
          skipTaskbar: true,
          focusable: true,
          resizable: false,
          movable: false,
          fullscreenable: false,
          show: false,
          webPreferences: createBaseWebPreferences(PICKER_PRELOAD_PATH, {
            additionalArguments: [encodePickerContextArg(context)]
          })
        }, { title: WINDOW_TITLES.SCREEN_PICKER }))
        lockWindowTitle(pickerWindow, WINDOW_TITLES.SCREEN_PICKER)

        session.windows.push(pickerWindow)
        session.displays.set(displayId, display)
        session.contexts.set(pickerWindow.webContents.id, context)
        pickerWindow.setAlwaysOnTop(true, 'screen-saver')
        pickerWindow.once('ready-to-show', () => {
          if (pickerWindow.isDestroyed()) return
          session.readyWindows.add(pickerWindow)
          revealPickerWindows()
        })
        pickerWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
          if (isMainFrame === false) return
          settleScreenPicker(screenPickerFailure(Object.assign(
            new Error(`框选窗口加载失败：${errorDescription || errorCode}`),
            { code: 'PICKER_LOAD_FAILED', details: { errorCode } }
          )))
        })
        pickerWindow.on('closed', () => settleScreenPicker({ canceled: true }))
        installExternalLinkPolicy(pickerWindow.webContents, () => {})
        pickerWindow.loadFile(PICKER_HTML_PATH)
      })
    } catch (error) {
      settleScreenPicker(screenPickerFailure(error, 'PICKER_LOAD_FAILED'))
    }
  }

  async function preparePickerSession() {
    const minimized = minimizeMainWindowForAutomation()
    const [activation] = await Promise.all([
      getWindowActivation()?.activateGame({ source: 'screen-picker' }),
      minimized
    ])
    if (!activation?.success) {
      throw Object.assign(new Error(activation?.message || describeGameActivationFailure(activation || activation?.code)), {
        code: activation?.code || 'game-activation-unavailable'
      })
    }
  }

  async function runScreenPicker(mode, options = {}) {
    options = { ...options, ...normalizePickerPresentation(options) }
    if (screenPickerSession) return createScreenPickerSession(mode)
    if (pickerPreparing) return pickerBusyFailure()
    pickerPreparing = true
    try {
      const displays = screen.getAllDisplays()
      const promise = createScreenPickerSession(mode, new Map(), options)
      openScreenPickerWindows(mode, displays)
      try {
        await preparePickerSession()
      } catch (error) {
        settleScreenPicker(screenPickerFailure(error))
        return await promise
      }
      const session = screenPickerSession
      if (session && !session.settled) session.revealed = true
      revealPickerWindows()
      return await promise
    } finally {
      pickerPreparing = false
      await getWindowActivation()?.activateMain({ source: `screen-picker:${mode}` })
    }
  }

  function pickScreenCoordinate() {
    return runScreenPicker('point')
  }

  function pickScreenRegion(options = {}) {
    return runScreenPicker('region', options)
  }

  function getScreenPickerContext(sender) {
    return screenPickerSession?.contexts.get(sender.id) || null
  }

  function submitCoordinatePickerPoint(sender, clientPoint) {
    const session = screenPickerSession
    if (!session || session.mode !== 'point') return false

    const pickerWindow = BrowserWindow.fromWebContents(sender)
    if (!pickerWindow || !session.windows.includes(pickerWindow)) return false

    const globalDipPoint = toGlobalDipPoint(pickerWindow.getBounds(), clientPoint)
    const physicalPoint = process.platform === 'win32'
      ? screen.dipToScreenPoint(globalDipPoint)
      : globalDipPoint

    settleScreenPicker({
      success: true,
      canceled: false,
      x: physicalPoint.x,
      y: physicalPoint.y
    })
    return true
  }

  async function submitScreenPickerRegion(sender, clientRectangle) {
    const session = screenPickerSession
    if (!session || session.settled || session.capturing || session.mode !== 'region') return false
    const pickerWindow = BrowserWindow.fromWebContents(sender)
    const context = session.contexts.get(sender.id)
    if (!pickerWindow || !context || !session.windows.includes(pickerWindow)) return false
    const convert = process.platform === 'win32' ? (point) => screen.dipToScreenPoint(point) : (point) => point
    const selectedRegion = dipRectangleToPhysical(pickerWindow.getBounds(), clientRectangle, convert)
    const selectedSize = getRectangleSize(selectedRegion)
    const minimumSize = normalizeMinimumRegionSize(context.minimumSize)
    if (!isRegionLargeEnough(selectedRegion, minimumSize) || selectedSize.width < minimumSize.width || selectedSize.height < minimumSize.height) return false

    if (!session.captureImage) {
      settleScreenPicker({
        success: true,
        canceled: false,
        displayId: context.displayId,
        scaleFactor: context.scaleFactor,
        displayPhysicalBounds: context.displayPhysicalBounds,
        selectedRegion
      })
      return true
    }

    session.capturing = true
    try {
      let screenshot = session.screenshots.get(context.displayId)
      if (!screenshot || screenshot.isEmpty()) {
        session.windows.forEach(win => {
          if (!win.isDestroyed()) win.hide()
        })
        await waitMs(PICKER_HIDE_SETTLE_MS)
        if (session.settled) return false
        await session.options?.beforeCapture?.()
        try {
          if (session.settled) return false
          const targetDisplay = session.displays.get(context.displayId)
          if (!targetDisplay) throw new Error('选区所在显示器不可用')
          screenshot = await captureSingleDisplay(targetDisplay)
          if (session.settled) return false
          if (screenshot) session.screenshots.set(context.displayId, screenshot)
        } finally {
          await session.options?.afterCapture?.()
        }
        if (session.settled) return false
      }
      if (!screenshot || screenshot.isEmpty()) throw new Error('选区截图不可用')
      const imageSize = screenshot.getSize()
      const crop = physicalRectangleToImageCrop(selectedRegion, context.displayPhysicalBounds, imageSize)
      let template = screenshot.crop({ x: crop.x, y: crop.y, width: crop.width, height: crop.height })
      if (template.isEmpty()) throw new Error('选区截图为空')
      if (crop.width !== crop.targetSize.width || crop.height !== crop.targetSize.height) {
        template = template.resize({ ...crop.targetSize, quality: 'best' })
      }
      if (!hasUsefulPixelVariance(template.toBitmap())) throw new Error('选区图像信息过少，请框选包含清晰文字的区域')
      const actualSize = template.getSize()
      const size = actualSize.width > 0 && actualSize.height > 0 ? actualSize : crop.targetSize
      settleScreenPicker({
        success: true,
        canceled: false,
        displayId: context.displayId,
        scaleFactor: context.scaleFactor,
        displayPhysicalBounds: context.displayPhysicalBounds,
        selectedRegion,
        templateSize: size,
        png: template.toPNG()
      })
    } catch (error) {
      if (!session.settled) settleScreenPicker(screenPickerFailure(error))
    }
    return true
  }

  function cancelCoordinatePicker(sender = null) {
    if (sender) {
      const session = screenPickerSession
      if (!session || session.settled || !session.contexts.has(sender.id)) return
    }
    settleScreenPicker({ canceled: true })
  }

  return {
    pickScreenCoordinate,
    pickScreenRegion,
    getScreenPickerContext,
    submitCoordinatePickerPoint,
    submitScreenPickerRegion,
    cancelCoordinatePicker
  }
}
