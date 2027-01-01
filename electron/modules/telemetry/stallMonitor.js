import { Worker } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { pages, phases, rendererFrames, stallReport } from './stallEvidence.js'

const WM_ENTERMENULOOP = 0x0211
const WM_EXITMENULOOP = 0x0212
const WM_ENTERSIZEMOVE = 0x0231
const WM_EXITSIZEMOVE = 0x0232

let monitor
export function beginMapSummary(stage, rows) { return monitor?.beginMap(stage, rows) }
export function observeStallWindow(win, overlay = false) { monitor?.observe(win, overlay) }
export function observeStallMenu(menu) { return monitor?.observeMenu?.(menu) || (() => {}) }
export function pauseStallMonitor(reason = 'modal') { return monitor?.pause?.(reason) || (() => {}) }
export async function withStallMonitorPaused(reason, task) {
  const fn = typeof reason === 'function' ? reason : task
  const label = typeof reason === 'function' ? 'modal' : reason
  const release = pauseStallMonitor(label)
  try {
    return await fn()
  } finally {
    release()
  }
}
export function disposeStallMonitor() { monitor?.dispose?.() }
export function bagDisplay(visible) { monitor?.display(visible) }
export function bagClick(sender, timing) { return monitor?.click(sender, timing) }

export function installStallMonitor({ app, powerMonitor, reporter, isShuttingDown }) {
  if (!reporter?.isEnabled()) return
  const clientVersion = typeof reporter.clientVersion === 'string' && reporter.clientVersion.trim()
    ? reporter.clientVersion.trim()
    : (typeof app?.getVersion === 'function' ? String(app.getVersion() || '').trim() : '')
  let worker
  try {
    worker = new Worker(new URL('./stallWorker.js', import.meta.url), {
      workerData: {
        file: path.join(app.getPath('userData'), 'stall-pending.json'),
        clientVersion
      }
    })
  } catch { return }
  const windows = new Set()
  const sessions = new Set()
  const indexUrl = pathToFileURL(path.join(app.getAppPath(), 'dist', 'index.html')).href
  // Electron supports one onHeadersReceived listener per session. Keep this as the
  // shared registration point. Opt in only the two monitored local main frames.
  function allowStacks(session) {
    if (sessions.has(session)) return
    sessions.add(session)
    session.webRequest.onHeadersReceived({ urls: ['file://*/*'], types: ['mainFrame'] }, (details, callback) => {
      if (details.url.split('#')[0] !== indexUrl || ![...windows].some(w => w.contents.id === details.webContentsId)) {
        return callback({})
      }
      callback({ responseHeaders: {
        ...details.responseHeaders, 'Document-Policy': ['include-js-call-stacks-in-crash-reports']
      } })
    })
  }
  const pauseReasons = new Set()
  const modalMenus = new Set()
  const modalScopes = new Set()
  const menuDisposers = new Set()
  const windowDisposers = new Set()
  const isPaused = () => pauseReasons.size > 0 || modalMenus.size > 0 || modalScopes.size > 0
  let stopped = false
  let page = 'other'
  let bag
  let lastTick = Date.now()
  let sequence = 0
  const post = msg => {
    if (!stopped) worker.postMessage(msg)
  }
  worker.unref()
  worker.on('error', dispose)
  worker.on('message', async ({ data, replay }) => {
    if (!reporter.isEnabled() || isShuttingDown()) return
    const report = stallReport(data, replay)
    if (!report) return
    const ack = () => post({ type: 'ack', at: data.at })
    const result = await reporter.recordRuntimeError({ ...report, onDelivered: ack })
    if (result.reason === 'deduplicated') ack()
  })

  function beginMap(stage, rows) {
    if (isPaused() || stopped) return
    const at = Date.now()
    post({ type: 'mapStart', at, stage, rows })
    return () => post({ type: 'mapEnd', at: Date.now() })
  }

  function updateContext() {
    post({ type: 'context', context: context() })
  }

  function context() {
    const times = {}
    if (bag) {
      for (const key of phases) {
        if (Number.isFinite(bag[key])) times[key] = Math.max(0, bag[key] - bag.request)
      }
    }
    return { page, times }
  }
  function emit(kind, ms, extra) {
    if (!isPaused() && !isShuttingDown()) {
      const data = { ...context(), kind, ms, at: Date.now(), ...extra }
      if (kind.startsWith('BAG_')) data.page = 'bag-stash-overlay'
      post({ type: 'event', data })
    }
  }

  function display(visible) {
    if (isPaused() || Boolean(visible) === Boolean(bag)) return
    bag = visible ? { request: Date.now() } : undefined
    updateContext()
  }

  function click(sender, timing) {
    if (!bag || ![...windows].some(w => w.overlay && w.contents === sender)) return
    const ipc = Date.now()
    const click = validTime(timing?.click, bag.request, ipc)
    const input = validTime(timing?.input, bag.request, click)
    const run = bag = { request: bag.request, show: bag.show, paint: bag.paint, input, click, ipc }
    updateContext()
    return phase => {
      if (run !== bag || run.progress || run.cancelled) return
      if (phase === 'cancel') {
        run.cancelled = true
        return
      }
      run[phase] = Date.now()
      updateContext()
      if (phase === 'progress' && (run.progress - input >= 4000 || ipc - input >= 3000)) {
        emit('BAG_START_SLOW', run.progress - input)
      }
    }
  }

  function reset(w) {
    w.ping = null
    w.reported = false
    w.native = false
  }

  function check(w, at) {
    const { win, contents, overlay } = w
    if (win.isDestroyed() || contents.isDestroyed() || !win.isVisible() || win.isMinimized() || !w.ready) {
      reset(w)
      return
    }
    if (!w.ping) {
      const id = ++sequence
      w.ping = { id, at }
      try { contents.send('stall:ping', id) } catch { reset(w) }
      return
    }
    const ping = w.ping
    const ms = at - ping.at
    if (w.reported || (!w.native && ms < 4000)) return
    w.reported = true
    const kind = w.native ? 'RENDERER_UNRESPONSIVE' : 'RENDERER_STALL'
    const location = overlay ? 'bag-stash-overlay' : page
    let done = false
    const finish = stack => {
      if (done || w.ping !== ping || stopped) return
      done = true
      emit(kind, ms, { page: location, frames: rendererFrames(stack) })
    }
    ping.finish = finish
    setTimeout(finish, 500).unref()
    try {
      Promise.resolve(contents.mainFrame.collectJavaScriptCallStack()).then(finish, () => finish())
    } catch { finish() }
  }

  function observe(win, overlay) {
    const contents = win.webContents
    const w = { win, contents, overlay, ready: false }
    windows.add(w)
    allowStacks(contents.session)
    contents.ipc.on('stall:pong', (event, id) => {
      if (event.senderFrame !== contents.mainFrame || !w.ping || w.ping.id !== id) return
      w.ping.finish?.()
      reset(w)
    })
    if (!overlay) {
      contents.ipc.on('stall:page', (event, value) => {
        if (event.senderFrame !== contents.mainFrame) return
        page = pages.includes(value) ? value : 'other'
        updateContext()
      })
    } else {
      win.on('show', () => {
        if (!bag) return
        bag.show = Date.now()
        updateContext()
      })
      contents.ipc.on('stall:paint', event => {
        if (!bag || bag.paint || event.senderFrame !== contents.mainFrame) return
        bag.paint = Date.now()
        updateContext()
        if (bag.paint - bag.request >= 3000) emit('BAG_DISPLAY_SLOW', bag.paint - bag.request)
      })
    }
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        w.ready = false
        reset(w)
      }
    })
    contents.on('did-finish-load', () => { w.ready = true })
    for (const name of ['hide', 'minimize', 'restore', 'show']) win.on(name, () => reset(w))
    let sizeMoveRelease = null
    let menuLoopRelease = null
    const enterSizeMove = () => {
      if (!sizeMoveRelease) sizeMoveRelease = pause('win32-sizemove')
      else resetWatchdog()
    }
    const exitSizeMove = () => {
      if (sizeMoveRelease) {
        const release = sizeMoveRelease
        sizeMoveRelease = null
        release()
      } else {
        resetWatchdog()
      }
    }
    const enterMenuLoop = () => {
      if (!menuLoopRelease) menuLoopRelease = pause('win32-menuloop')
      else resetWatchdog()
    }
    const exitMenuLoop = () => {
      if (menuLoopRelease) {
        const release = menuLoopRelease
        menuLoopRelease = null
        release()
      } else {
        resetWatchdog()
      }
    }
    const onWillMoveOrResize = () => resetWatchdog()
    const onMovedOrResized = () => exitSizeMove()
    const onSystemContextMenu = () => resetWatchdog()
    win.on('will-move', onWillMoveOrResize)
    win.on('will-resize', onWillMoveOrResize)
    win.on('moved', onMovedOrResized)
    win.on('resized', onMovedOrResized)
    win.on('system-context-menu', onSystemContextMenu)
    const hookedMessages = []
    if (typeof win.hookWindowMessage === 'function') {
      const hookMessage = (message, handler) => {
        try {
          if (typeof win.isWindowMessageHooked === 'function' && win.isWindowMessageHooked(message)) return
          win.hookWindowMessage(message, handler)
          hookedMessages.push(message)
        } catch { /* non-Windows or destroyed native handle */ }
      }
      hookMessage(WM_ENTERSIZEMOVE, enterSizeMove)
      hookMessage(WM_EXITSIZEMOVE, exitSizeMove)
      hookMessage(WM_ENTERMENULOOP, enterMenuLoop)
      hookMessage(WM_EXITMENULOOP, exitMenuLoop)
    }
    win.on('unresponsive', () => {
      if (!isPaused() && Date.now() - lastTick < 1500 && !isShuttingDown()) {
        const at = Date.now()
        w.ping ??= { at, id: ++sequence }
        w.native = true
        check(w, at)
      }
    })
    win.on('responsive', () => {
      w.ping?.finish?.()
      reset(w)
    })
    let cleanedUp = false
    const cleanupWindow = () => {
      if (cleanedUp) return
      cleanedUp = true
      windowDisposers.delete(cleanupWindow)
      if (sizeMoveRelease) {
        const release = sizeMoveRelease
        sizeMoveRelease = null
        release()
      }
      if (menuLoopRelease) {
        const release = menuLoopRelease
        menuLoopRelease = null
        release()
      }
      for (const message of hookedMessages.splice(0)) {
        try {
          if (!win.isDestroyed?.() && typeof win.unhookWindowMessage === 'function') {
            win.unhookWindowMessage(message)
          }
        } catch { /* ignore native unhook errors on teardown */ }
      }
      win.off?.('will-move', onWillMoveOrResize)
      win.off?.('will-resize', onWillMoveOrResize)
      win.off?.('moved', onMovedOrResized)
      win.off?.('resized', onMovedOrResized)
      win.off?.('system-context-menu', onSystemContextMenu)
      reset(w)
      windows.delete(w)
      if (overlay) bag = undefined
    }
    windowDisposers.add(cleanupWindow)
    win.once('closed', cleanupWindow)
  }

  function resetWatchdog() {
    windows.forEach(reset)
    post({ type: 'reset' })
    lastTick = Date.now()
  }

  function clear() {
    bag = undefined
    resetWatchdog()
  }

  function observeMenu(menu) {
    if (stopped || !menu || typeof menu.on !== 'function') return () => {}
    const onShow = () => {
      modalMenus.add(menu)
      resetWatchdog()
    }
    const onClose = () => {
      modalMenus.delete(menu)
      resetWatchdog()
    }
    menu.on('menu-will-show', onShow)
    menu.on('menu-will-close', onClose)
    let released = false
    const release = () => {
      if (released) return
      released = true
      modalMenus.delete(menu)
      menuDisposers.delete(release)
      menu.off?.('menu-will-show', onShow)
      menu.off?.('menu-will-close', onClose)
      menu.removeListener?.('menu-will-show', onShow)
      menu.removeListener?.('menu-will-close', onClose)
    }
    menuDisposers.add(release)
    return release
  }

  function pause(reason = 'modal') {
    if (stopped) return () => {}
    const token = { reason: String(reason || 'modal') }
    modalScopes.add(token)
    resetWatchdog()
    let released = false
    return () => {
      if (released) return
      released = true
      modalScopes.delete(token)
      if (!stopped) resetWatchdog()
    }
  }

  const onSuspend = () => { pauseReasons.add('suspend'); clear() }
  const onResume = () => { pauseReasons.delete('suspend'); clear() }
  const onLockScreen = () => { pauseReasons.add('lock-screen'); clear() }
  const onUnlockScreen = () => { pauseReasons.delete('lock-screen'); clear() }
  const onShutdown = () => dispose({ discardIncident: true })
  const onBeforeQuit = () => dispose()
  powerMonitor?.on?.('suspend', onSuspend)
  powerMonitor?.on?.('resume', onResume)
  powerMonitor?.on?.('lock-screen', onLockScreen)
  powerMonitor?.on?.('unlock-screen', onUnlockScreen)
  powerMonitor?.on?.('shutdown', onShutdown)
  const timer = setInterval(() => {
    if (isShuttingDown() || !reporter.isEnabled()) return dispose()
    if (isPaused()) return
    const at = Date.now()
    if (at - lastTick > 1500 || at < lastTick) windows.forEach(reset)
    lastTick = at
    post({ type: 'heartbeat', at, context: context() })
    for (const w of windows) check(w, at)
    if (bag && !bag.paint && !bag.displayLate && at - bag.request >= 12000) {
      bag.displayLate = true
      emit('BAG_DISPLAY_SLOW', at - bag.request)
    }
    // Prefer the actual first progress over a partial sample at the 4s threshold.
    // Still report a missing response if the worker never sends one.
    if (bag?.input && !bag.progress && !bag.startLate && !bag.cancelled && at - bag.input >= 12000) {
      emit('BAG_START_SLOW', at - bag.input)
      bag.startLate = true
    }
  }, 750)
  timer.unref()
  function dispose({ discardIncident = false } = {}) {
    if (stopped) return
    const shouldDiscardIncident = Boolean(discardIncident || isPaused())
    stopped = true
    monitor = undefined
    clearInterval(timer)
    for (const release of [...menuDisposers]) release()
    for (const cleanupWindow of [...windowDisposers]) cleanupWindow()
    modalMenus.clear()
    modalScopes.clear()
    pauseReasons.clear()
    powerMonitor?.off?.('suspend', onSuspend)
    powerMonitor?.off?.('resume', onResume)
    powerMonitor?.off?.('lock-screen', onLockScreen)
    powerMonitor?.off?.('unlock-screen', onUnlockScreen)
    powerMonitor?.off?.('shutdown', onShutdown)
    app?.off?.('before-quit', onBeforeQuit)
    app?.removeListener?.('before-quit', onBeforeQuit)
    for (const session of sessions) session.webRequest.onHeadersReceived(null)
    if (shouldDiscardIncident) {
      try {
        worker.postMessage({ type: 'shutdown', discardIncident: true })
        const killTimer = setTimeout(() => { void worker.terminate() }, 250)
        killTimer.unref?.()
      } catch {
        void worker.terminate()
      }
    } else {
      void worker.terminate()
    }
  }
  app.once('before-quit', onBeforeQuit)
  monitor = { observe, observeMenu, pause, display, click, beginMap, dispose }
  return dispose
}

function validTime(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : max
}
