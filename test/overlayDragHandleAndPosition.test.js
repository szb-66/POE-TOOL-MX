import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import {
  POE_HUD_INVENTORY_GOLD_TOP,
  POE_HUD_INVENTORY_PANEL_LEFT_FROM_RIGHT,
  POE_HUD_REFERENCE_HEIGHT,
  POE_HUD_STASH_CONTROL_LEFT,
  POE_HUD_STASH_CONTROL_TOP
} from '../shared/poeHudGeometry.js'
import {
  CHAOS_CONTROL_DIP_SIZE,
  placeControlInDip
} from '../electron/modules/chaosRecipe/controlOverlayPosition.js'
import {
  BAG_OVERLAY_HANDLE_INSET,
  BAG_OVERLAY_SIZE,
  createBagOverlayController,
  getBagOverlayBounds,
  getDefaultBagOverlayBounds
} from '../electron/modules/window/bagOverlay.js'
import {
  OverlayDragPassthroughController,
  isPointInInteractiveRects
} from '../electron/modules/window/overlayDrag.js'
import { SanctumControlOverlay } from '../electron/modules/sanctum/controlOverlay.js'
import { collectVisibleInteractiveRects } from '../src/utils/overlayInteractiveRects.js'

const readSource = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function makeDpiApi(scaleFactor, displays = []) {
  return {
    screenToDipPoint: ({ x, y }) => ({ x: x / scaleFactor, y: y / scaleFactor }),
    dipToScreenPoint: ({ x, y }) => ({ x: Math.round(x * scaleFactor), y: Math.round(y * scaleFactor) }),
    screenToDipRect: (rect) => ({
      x: Math.round(rect.x / scaleFactor),
      y: Math.round(rect.y / scaleFactor),
      width: Math.round(rect.width / scaleFactor),
      height: Math.round(rect.height / scaleFactor)
    }),
    displays
  }
}

test('多分辨率/超宽屏/不同 DPI 与窗口偏移下，两处按钮组默认位置均落在游戏可视范围内且相对比例对齐 PoE HUD', () => {
  const cases = [
    {
      name: '1080P @ 100%',
      phys: { left: 0, top: 0, width: 1920, height: 1080 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 1920, height: 1080 },
      workAreaDip: { x: 0, y: 0, width: 1920, height: 1040 }
    },
    {
      name: '1440P @ 100%',
      phys: { left: 0, top: 0, width: 2560, height: 1440 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 2560, height: 1440 },
      workAreaDip: { x: 0, y: 0, width: 2560, height: 1400 }
    },
    {
      name: '1440P @ 125%',
      phys: { left: 0, top: 0, width: 2560, height: 1440 },
      scale: 1.25,
      displayDip: { x: 0, y: 0, width: 2048, height: 1152 },
      workAreaDip: { x: 0, y: 0, width: 2048, height: 1112 }
    },
    {
      name: '4K @ 100%',
      phys: { left: 0, top: 0, width: 3840, height: 2160 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 3840, height: 2160 },
      workAreaDip: { x: 0, y: 0, width: 3840, height: 2120 }
    },
    {
      name: '4K @ 150%',
      phys: { left: 0, top: 0, width: 3840, height: 2160 },
      scale: 1.5,
      displayDip: { x: 0, y: 0, width: 2560, height: 1440 },
      workAreaDip: { x: 0, y: 0, width: 2560, height: 1400 }
    },
    {
      name: '4K @ 200%',
      phys: { left: 0, top: 0, width: 3840, height: 2160 },
      scale: 2,
      displayDip: { x: 0, y: 0, width: 1920, height: 1080 },
      workAreaDip: { x: 0, y: 0, width: 1920, height: 1040 }
    },
    {
      name: '21:9 超宽屏 3440×1440 @ 100%',
      phys: { left: 0, top: 0, width: 3440, height: 1440 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 3440, height: 1440 },
      workAreaDip: { x: 0, y: 0, width: 3440, height: 1400 }
    },
    {
      name: '21:9 超宽屏 2560×1080 @ 100%',
      phys: { left: 0, top: 0, width: 2560, height: 1080 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 2560, height: 1080 },
      workAreaDip: { x: 0, y: 0, width: 2560, height: 1040 }
    },
    {
      name: '窗口模式 1600×900 偏移 (160, 90) @ 100%',
      phys: { left: 160, top: 90, width: 1600, height: 900 },
      scale: 1,
      displayDip: { x: 0, y: 0, width: 1920, height: 1080 },
      workAreaDip: { x: 0, y: 0, width: 1920, height: 1040 }
    },
    {
      name: '负坐标副屏窗口模式 (-1760, 80, 1600×900) @ 100%',
      phys: { left: -1760, top: 80, width: 1600, height: 900 },
      scale: 1,
      displayDip: { x: -1920, y: 0, width: 1920, height: 1080 },
      workAreaDip: { x: -1920, y: 0, width: 1920, height: 1040 }
    }
  ]

  for (const scenario of cases) {
    const gameBounds = {
      left: scenario.phys.left,
      top: scenario.phys.top,
      right: scenario.phys.left + scenario.phys.width,
      bottom: scenario.phys.top + scenario.phys.height,
      width: scenario.phys.width,
      height: scenario.phys.height
    }
    const displays = [{
      id: 1,
      primary: true,
      bounds: scenario.displayDip,
      workArea: scenario.workAreaDip
    }]
    const api = makeDpiApi(scenario.scale, displays)
    const gameDip = api.screenToDipRect({
      x: gameBounds.left,
      y: gameBounds.top,
      width: gameBounds.width,
      height: gameBounds.height
    })
    const hudScale = gameDip.height / POE_HUD_REFERENCE_HEIGHT

    // 1. 左侧仓库底部按钮组
    const stashBar = placeControlInDip(gameBounds, null, api, CHAOS_CONTROL_DIP_SIZE)
    assert.equal(stashBar.x, gameDip.x + Math.round(POE_HUD_STASH_CONTROL_LEFT * hudScale), `${scenario.name} 仓库条 X`)
    assert.equal(stashBar.y, gameDip.y + Math.round(POE_HUD_STASH_CONTROL_TOP * hudScale), `${scenario.name} 仓库条 Y`)
    assert.ok(stashBar.x >= gameDip.x && stashBar.x + stashBar.width <= gameDip.x + gameDip.width, `${scenario.name} 仓库条水平不越界`)
    assert.ok(stashBar.y >= gameDip.y && stashBar.y + stashBar.height <= gameDip.y + gameDip.height, `${scenario.name} 仓库条垂直不越界`)
    // 仓库条顶缘位于文件夹仓库网格底缘（790·s）下方、底缘位于底部搜索框附近且不越出游戏底缘
    assert.ok(stashBar.y >= gameDip.y + Math.floor(790 * hudScale), `${scenario.name} 仓库条不遮挡仓库物品格`)

    // 2. 右侧背包自动入库按钮
    const bagBtn = getBagOverlayBounds(null, displays, BAG_OVERLAY_SIZE, {
      gameBounds,
      coordinateApi: api,
      anchor: 'inventory'
    })
    const expectedBagX = gameDip.x + gameDip.width - Math.round(POE_HUD_INVENTORY_PANEL_LEFT_FROM_RIGHT * hudScale) - BAG_OVERLAY_HANDLE_INSET
    const expectedBagY = gameDip.y + Math.round(POE_HUD_INVENTORY_GOLD_TOP * hudScale) - BAG_OVERLAY_SIZE.height
    assert.equal(bagBtn.x, expectedBagX, `${scenario.name} 入库按钮 X`)
    assert.equal(bagBtn.y, expectedBagY, `${scenario.name} 入库按钮 Y`)
    assert.ok(bagBtn.x >= gameDip.x && bagBtn.x + bagBtn.width <= gameDip.x + gameDip.width, `${scenario.name} 入库按钮水平不越界`)
    assert.ok(bagBtn.y >= gameDip.y && bagBtn.y + bagBtn.height <= gameDip.y + gameDip.height, `${scenario.name} 入库按钮垂直不越界`)
    // 按钮本体（跳过左侧抓手缩进）左缘对齐道具面板左内缘、底缘位于金币条上沿（544·s）上方
    assert.equal(bagBtn.x + BAG_OVERLAY_HANDLE_INSET, gameDip.x + gameDip.width - Math.round(648 * hudScale), `${scenario.name} 按钮本体对齐道具面板左缘`)
    assert.equal(bagBtn.y + bagBtn.height, gameDip.y + Math.round(POE_HUD_INVENTORY_GOLD_TOP * hudScale), `${scenario.name} 按钮底缘对齐金币条上方`)

    // 3. 圣所控制浮窗（同套定位工具 right-center 锚点）
    const sanctumBtn = getDefaultBagOverlayBounds(displays, { width: 260, height: 56 }, {
      gameBounds,
      coordinateApi: api,
      anchor: 'right-center'
    })
    assert.ok(sanctumBtn.x >= gameDip.x && sanctumBtn.x + sanctumBtn.width <= gameDip.x + gameDip.width, `${scenario.name} 圣所按钮水平不越界`)
    assert.ok(sanctumBtn.y >= gameDip.y && sanctumBtn.y + sanctumBtn.height <= gameDip.y + gameDip.height, `${scenario.name} 圣所按钮垂直不越界`)
  }
})

test('旧的高分辨率自定义坐标切换到 1080P 或小屏时会被严格钳制/拉回可见屏幕内', () => {
  const displays1080 = [{
    id: 1,
    primary: true,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 }
  }]
  const game1080 = { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 }
  const api1080 = makeDpiApi(1, displays1080)

  // 1. 左侧仓库按钮组：4K 时代保存的大物理偏移在 1080P 下被严格钳制到游戏可见客户区内
  const clampedStash = placeControlInDip(game1080, { x: 3200, y: 1900 }, api1080, CHAOS_CONTROL_DIP_SIZE)
  assert.deepEqual(
    { x: clampedStash.x, y: clampedStash.y, width: clampedStash.width, height: clampedStash.height },
    { x: 1920 - CHAOS_CONTROL_DIP_SIZE.width, y: 1080 - CHAOS_CONTROL_DIP_SIZE.height, width: 560, height: 88 }
  )

  // 窗口模式游戏被拖到屏幕右外侧露出一半时，仍钳制回显示器可见区域内
  const halfOffscreenGame = { left: 1200, top: 80, right: 2800, bottom: 980, width: 1600, height: 900 }
  const clampedHalf = placeControlInDip(halfOffscreenGame, { x: 1100, y: 500 }, api1080, CHAOS_CONTROL_DIP_SIZE)
  assert.ok(clampedHalf.x + clampedHalf.width <= 1920, '半出屏游戏窗口下按钮组右缘不得越出显示器')
  assert.ok(clampedHalf.x >= 1200, '半出屏游戏窗口下按钮组保持在游戏可见部分内')

  // 2. 右侧背包自动入库按钮：
  // 2a. 半出屏旧坐标（例如 4K@150% 的 1850, 1020 在 1080P workArea 1920×1040 下只露出一小截）-> 严格钳制到完全可见
  const clampedHalfBag = getBagOverlayBounds({ x: 1850, y: 1020 }, displays1080, BAG_OVERLAY_SIZE, {
    gameBounds: game1080,
    coordinateApi: api1080
  })
  assert.deepEqual(clampedHalfBag, {
    x: 1920 - BAG_OVERLAY_SIZE.width,
    y: 1040 - BAG_OVERLAY_SIZE.height,
    width: BAG_OVERLAY_SIZE.width,
    height: BAG_OVERLAY_SIZE.height
  })

  // 2b. 完全出屏的旧 4K 坐标（例如 4K@100% 的 2510, 1024）切换到 1080P 单屏 -> 自动回退到 1080P 背包金币上方可视位置
  const recoveredBag = getBagOverlayBounds({ x: 2510, y: 1024 }, displays1080, BAG_OVERLAY_SIZE, {
    gameBounds: game1080,
    coordinateApi: api1080
  })
  assert.deepEqual(recoveredBag, { x: 1238, y: 480, width: 188, height: 64 })
  assert.ok(recoveredBag.x >= 0 && recoveredBag.x + recoveredBag.width <= 1920)
  assert.ok(recoveredBag.y >= 0 && recoveredBag.y + recoveredBag.height <= 1040)
})

test('背包入库浮窗在未自定义位置时跟随 gameBounds 动态对齐且不污染持久化配置，且命中态切换可靠通知 hover 复位', (t) => {
  let cursor = { x: 10, y: 10 }
  const savedWrites = []
  const hoverEvents = []
  const windows = []
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 }
  }

  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.ignoreCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        id: 31,
        isLoadingMainFrame: () => false,
        send(channel, payload) {
          if (channel === 'bag-stash-overlay-hover') hoverEvents.push(payload)
        }
      })
      windows.push(this)
    }
    getBounds() { return { ...this.bounds } }
    setBounds(b) {
      this.bounds = { ...b }
      this.emit('move')
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore, options) { this.ignoreCalls.push({ ignore, options }) }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    loadURL() {}
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const ctrl = createBagOverlayController({
    BrowserWindow: MockWindow,
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor,
      screenToDipPoint: (p) => p,
      dipToScreenPoint: (p) => p,
      screenToDipRect: (_win, r) => r
    },
    loadWindowState: () => ({}),
    saveWindowState: (patch) => savedWrites.push(patch),
    installExternalLinkPolicy: () => {}
  })
  t.after(() => ctrl.closeBagStashOverlayWindow())

  // 1. 窗口模式游戏 (1600×900 偏移 160, 90) 到达后，自动定位到游戏内金币上方，不触发持久化写入
  ctrl.updateBagStashOverlay(
    { visible: true, stashing: false, disabled: false, label: '自动入库' },
    { gameBounds: { left: 160, top: 90, right: 1760, bottom: 990, width: 1600, height: 900 } }
  )
  const win = windows[0]
  assert.deepEqual(win.getBounds(), { x: 1186, y: 479, width: 188, height: 64 })
  assert.equal(savedWrites.length, 0, '程序自动适配默认位置不应覆盖用户自定义坐标')

  // 2. 上报无缝交互矩形（抓手 [4, 6, 28, 52] + gap 4px + 按钮 [36, 6, 146, 52]，pad=2 后无缝衔接）
  const mockRoot = {
    querySelectorAll: () => [
      { getBoundingClientRect: () => ({ left: 4.3, top: 6.2, right: 32.3, bottom: 58.2, width: 28, height: 52 }) },
      { getBoundingClientRect: () => ({ left: 36.3, top: 6.2, right: 182.3, bottom: 58.2, width: 146, height: 52 }) }
    ]
  }
  const rects = collectVisibleInteractiveRects(mockRoot, '.drag-handle, button', 2)
  assert.equal(rects.length, 2)
  assert.ok(rects[0].x + rects[0].width >= rects[1].x, '子像素下抓手与按钮矩形应无缝拼接')
  ctrl.setBagStashOverlayInteractiveRects(rects)

  // 光标初始在窗口外 -> 穿透 + hover=false
  assert.equal(win.ignoreCalls.at(-1).ignore, true)
  assert.equal(hoverEvents.at(-1), false)

  // 光标移入按钮本体 -> 取消穿透 + hover=true
  cursor = { x: 1186 + 100, y: 479 + 30 }
  ctrl.setBagStashOverlayDragging(false)
  assert.equal(win.ignoreCalls.at(-1).ignore, false)
  assert.equal(hoverEvents.at(-1), true)

  // 光标从按钮横穿 4px gap 移到抓手 -> 全程命中不掉穿透、不闪烁隐藏
  const hoverCountBeforeMove = hoverEvents.length
  for (const offsetX of [36, 35, 34, 33, 32, 20, 12]) {
    cursor = { x: 1186 + offsetX, y: 479 + 16 }
    assert.equal(isPointInInteractiveRects(cursor, win.getBounds(), rects), true, `offsetX=${offsetX} 应持续命中`)
    ctrl.setBagStashOverlayDragging(false)
  }
  assert.equal(hoverEvents.length, hoverCountBeforeMove, '从按钮平滑移到抓手期间不应闪断 hover')

  // 光标移出按钮组 -> 立刻恢复穿透并推送 hover=false 防止抓手常亮卡住
  cursor = { x: 100, y: 100 }
  ctrl.setBagStashOverlayDragging(false)
  assert.deepEqual(win.ignoreCalls.at(-1), { ignore: true, options: { forward: false } })
  assert.equal(hoverEvents.at(-1), false)

  // 拖拽中即使光标跑出按钮区，也保持可交互与 hover=true；松手且光标在外时立刻复位为 false
  ctrl.setBagStashOverlayDragging(true)
  assert.equal(win.ignoreCalls.at(-1).ignore, false)
  assert.equal(hoverEvents.at(-1), true)
  ctrl.setBagStashOverlayDragging(false)
  assert.equal(win.ignoreCalls.at(-1).ignore, true)
  assert.equal(hoverEvents.at(-1), false)

  // 绝不允许 forward: true
  assert.equal(win.ignoreCalls.some((c) => c.options?.forward === true), false)
})

test('OverlayDragPassthroughController 停止（隐藏/关闭）时将先前高亮的 hover 态可靠复位为 false', () => {
  let cursor = { x: 150, y: 150 }
  const interactiveLog = []
  const ignoreLog = []
  const fakeWindow = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 100, width: 200, height: 80 }),
    setIgnoreMouseEvents: (ignore, opts) => ignoreLog.push({ ignore, opts })
  }
  const ctrl = new OverlayDragPassthroughController({
    getWindow: () => fakeWindow,
    getCursorPoint: () => cursor,
    isPointInHandle: (pt, b) => isPointInInteractiveRects(pt, b, [{ x: 0, y: 0, width: 200, height: 80 }]),
    onInteractiveChange: (interactive) => interactiveLog.push(interactive),
    intervalMs: 60000
  })

  ctrl.start()
  assert.deepEqual(interactiveLog, [true])
  assert.deepEqual(ignoreLog, [{ ignore: false, opts: { forward: false } }])

  // 鼠标还在按钮上时直接隐藏浮窗调用 stop() -> 必须通知渲染层复位 hover=false
  ctrl.stop()
  assert.deepEqual(interactiveLog, [true, false])
})

test('圣所控制浮窗也同步支持穿透命中态 hover 通知与默认防出屏钳制', (t) => {
  let cursor = { x: 10, y: 10 }
  const hoverEvents = []
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const switches = new Set()
  const windows = []
  class MockWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        id: 41,
        isLoadingMainFrame: () => false,
        send(ch, val) {
          if (ch === 'sanctum:controlHover') hoverEvents.push(val)
        }
      })
      windows.push(this)
    }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...b } }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setAlwaysOnTop() {}
    setContentProtection() {}
    setIgnoreMouseEvents() {}
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    loadURL() {}
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }
  const now = Date.now()
  const overlay = new SanctumControlOverlay({
    service: {
      enabled: true,
      state: { controlOverlayBounds: { x: 2500, y: 1500 } },
      getState: () => ({ enabled: true, running: true, observation: { foreground: true, interfaceMatched: true, receivedAt: now } }),
      subscribe: () => () => {},
      persist: () => {}
    },
    detection: { subscribe: () => () => {}, registerConsumer() {}, unregisterConsumer() {}, getState: () => ({}) },
    automationLock: { subscribe: () => () => {}, getState: () => ({}) },
    BrowserWindowClass: MockWindow,
    screenApi: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor
    },
    commandLine: {
      hasSwitch: (k) => switches.has(k),
      appendSwitch: (k) => switches.add(k),
      removeSwitch: (k) => switches.delete(k)
    }
  })
  t.after(() => overlay.destroy())

  const win = windows[0]
  const bounds = win.getBounds()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 1920, '越界旧坐标应回退到 1080P 可见屏幕内')
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 1040)

  cursor = { x: bounds.x + 50, y: bounds.y + 20 }
  overlay.passthrough.sync()
  assert.equal(hoverEvents.at(-1), true)
  cursor = { x: 0, y: 0 }
  overlay.passthrough.sync()
  assert.equal(hoverEvents.at(-1), false)
})

test('三处独立悬浮按钮组件抓手默认透明隐藏、悬浮/拖拽平滑显现且不引起布局跳动', () => {
  const views = [
    ['ChaosRecipeControlOverlayView', '../src/domains/shop/ChaosRecipeControlOverlayView.vue', /onControlHover/],
    ['BagStashOverlayView', '../src/domains/bag/BagStashOverlayView.vue', /onOverlayHover/],
    ['SanctumControlOverlayView', '../src/domains/sanctum/SanctumControlOverlayView.vue', /onSanctumControlHover/]
  ]
  for (const [name, rel, hoverHookPattern] of views) {
    const src = readSource(rel)
    assert.match(src, hoverHookPattern, `${name} 应订阅主进程穿透命中态 hover 事件`)
    assert.match(src, /'is-visible':\s*isInteractive/, `${name} 抓手应绑定 is-visible 状态类`)
    assert.match(src, /\.drag-handle\s*\{[^}]*align-self:\s*stretch;[^}]*opacity:\s*0;[^}]*transition:\s*opacity/s, `${name} 抓手应撑满高度、平时 opacity: 0 隐藏且不占/不改列宽防止按钮跳动`)
    assert.match(src, /\.drag-handle\.is-visible\s*\{\s*opacity:\s*1;\s*\}/, `${name} 悬停或拖拽时抓手应显现`)
    assert.match(src, /onDraggingChange/, `${name} 拖拽态应联动保持抓手可见`)
  }
})
