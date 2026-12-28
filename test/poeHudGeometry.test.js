import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
  POE_HUD_STASH_GRID,
  estimateNativeInventoryGrid,
  estimateOrbSamplePoints,
  estimatePanelTitleRegions,
  estimatePortalClickPoint,
  estimateStashGridRegion,
  normalizeGameClientRect
} from '../shared/poeHudGeometry.js'
import { validateInventoryGridRegion } from '../shared/inventorySettings.js'
import { createInventoryGridPreviewController } from '../electron/modules/window/inventoryGridPreviewOverlay.js'
import { ClientEventSettingsRepository } from '../electron/modules/clientEvents/settingsRepository.js'
import { ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'

const TEST_VIEWPORTS = [
  { label: '1080p 16:9', rect: { left: 0, top: 0, width: 1920, height: 1080 } },
  { label: '1920x1200 16:10', rect: { left: 0, top: 0, width: 1920, height: 1200 } },
  { label: '2560x1440 2K', rect: { left: 0, top: 0, width: 2560, height: 1440 } },
  { label: '3440x1440 21:9 超宽屏', rect: { left: 0, top: 0, width: 3440, height: 1440 } },
  { label: '3840x2160 4K', rect: { left: 0, top: 0, width: 3840, height: 2160 } },
  { label: '窗口化偏移 1600x900', rect: { left: 160, top: 90, right: 1760, bottom: 990 } }
]

test('poeHudGeometry: 跨分辨率/超宽屏/4K/窗口偏移原生 12×5 背包推算均通过比例校验', () => {
  assert.equal(normalizeGameClientRect({ left: 0, top: 0, width: 300, height: 200 }), null)

  for (const { label, rect } of TEST_VIEWPORTS) {
    const client = normalizeGameClientRect(rect)
    assert.ok(client, `${label} 应规范化成功`)

    const inv = estimateNativeInventoryGrid(rect)
    assert.ok(inv, `${label} 应推算出背包网格`)
    const check = validateInventoryGridRegion(inv.region)
    assert.equal(check.valid, true, `${label} 推算背包网格必须通过 validateInventoryGridRegion`)
    assert.ok(inv.region.left >= client.left && inv.region.right <= client.right, `${label} 背包 X 应在客户区内`)
    assert.ok(inv.region.top >= client.top && inv.region.bottom <= client.bottom, `${label} 背包 Y 应在客户区内`)
    // 右侧锚定校验：背包左缘必定在客户区右半侧
    assert.ok(inv.region.left > client.left + client.width * 0.5, `${label} 背包应右锚定`)
  }
})

test('poeHudGeometry: 仓库网格、标题区、血蓝球采样点与传送门中心推算精确且边界安全', () => {
  for (const { label, rect } of TEST_VIEWPORTS) {
    const client = normalizeGameClientRect(rect)
    const rootStash = estimateStashGridRegion(rect, 'root')
    const folderStash = estimateStashGridRegion(rect, 'folder')
    assert.ok(rootStash && folderStash, `${label} 应推算出普通与文件夹仓库网格`)
    assert.ok(folderStash.top > rootStash.top, `${label} 文件夹内仓库顶缘应低于普通仓库`)
    assert.ok(Math.abs(rootStash.width - rootStash.height) <= 2, `${label} 普通仓库应近似 1:1 正方形`)
    assert.ok(rootStash.right < client.left + client.width * 0.55, `${label} 仓库应左锚定`)

    const titles = estimatePanelTitleRegions(rect)
    assert.ok(titles?.stashTitle && titles?.inventoryTitle, `${label} 应推算双标题区`)
    assert.ok(titles.stashTitle.bottom < rootStash.top, `${label} 仓库标题区必须在仓库网格上方`)
    assert.ok(titles.inventoryTitle.left > client.left + client.width * 0.5, `${label} 背包标题区应右锚定`)
    const s = client.height / 1080
    assert.equal(titles.stashTitle.top, Math.round(client.top + 54 * s), `${label} 标题区顶缘应对准金色标题牌而非上方装饰徽章`)
    assert.equal(titles.stashTitle.bottom, Math.round(client.top + 84 * s), `${label} 标题区底缘应紧贴标题牌下缘`)
    assert.equal(titles.stashTitle.left, Math.round(client.left + 235 * s), `${label} 仓库标题区左缘应居中对准 STASH/仓库 牌`)
    assert.equal(titles.stashTitle.right, Math.round(client.left + 425 * s), `${label} 仓库标题区右缘应居中对准 STASH/仓库 牌`)
    assert.equal(titles.inventoryTitle.left, Math.round(client.right - 425 * s), `${label} 背包标题区左缘应右锚定对准 INVENTORY/背包 牌`)
    assert.equal(titles.inventoryTitle.right, Math.round(client.right - 235 * s), `${label} 背包标题区右缘应右锚定对准 INVENTORY/背包 牌`)

    const orbs = estimateOrbSamplePoints(rect)
    assert.ok(orbs?.health && orbs?.mana, `${label} 应推算血蓝球采样点`)
    assert.ok(orbs.health.x < client.left + client.width * 0.25, `${label} 生命球应在左下角`)
    assert.ok(orbs.mana.x > client.right - client.width * 0.25, `${label} 魔力球应在右下角`)
    assert.equal(orbs.health.y, orbs.mana.y, `${label} 血蓝球采样点应同高`)
    assert.ok(orbs.health.y > client.top + client.height * 0.8 && orbs.health.y < client.bottom, `${label} 血蓝球应在底部`)

    const portal = estimatePortalClickPoint(rect)
    assert.equal(portal.x, Math.round(client.left + client.width / 2), `${label} 传送门 X 应居中`)
    assert.equal(portal.y, Math.round(client.top + client.height * 0.45), `${label} 传送门 Y 应在 45% 处`)
  }
})

test('poeHudGeometry: 4K 窗口化实机客户区与 1080p/4K 普通仓库 12×12 几何精确对齐 53·s 单格且不切进页签栏', () => {
  assert.equal(POE_HUD_STASH_GRID.left, 16)
  assert.equal(POE_HUD_STASH_GRID.rootTop, 131.5)
  assert.equal(POE_HUD_STASH_GRID.size, 636)

  // 1080p 基准：12×12 单格 53px -> 636×636
  const fhd = estimateStashGridRegion({ left: 0, top: 0, width: 1920, height: 1080 }, 'root')
  assert.equal(fhd.left, 16)
  assert.equal(fhd.top, 132)
  assert.equal(fhd.width, 636)
  assert.equal(fhd.height, 636)

  // 4K 窗口化实机客户区（3840×2037，顶部标题栏 40px）：单格 100px -> 1200×1200
  const win4k = estimateStashGridRegion({ left: 0, top: 40, width: 3840, height: 2037 }, 'root')
  assert.equal(win4k.left, 30)
  assert.equal(win4k.top, 288)
  assert.equal(win4k.right, 1230)
  assert.equal(win4k.bottom, 1488)
  assert.equal(win4k.width, 1200)
  assert.equal(win4k.height, 1200)

  // 4K 无边框全屏（3840×2160）：1272×1272
  const full4k = estimateStashGridRegion({ left: 0, top: 0, width: 3840, height: 2160 }, 'root')
  assert.equal(full4k.left, 32)
  assert.equal(full4k.top, 263)
  assert.equal(full4k.width, 1272)
  assert.equal(full4k.height, 1272)
})

test('previewCalibrationOverlay 扩展模式（12×12 仓库网格与标点）严禁 forward:true 且自动销毁', async () => {
  const created = []
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.ignoreMouseCalls = []
      this.listeners = new Map()
      this.webContents = { isDestroyed: () => this.destroyed }
      created.push(this)
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push({ ignore, opts }) }
    setBounds() {}
    showInactive() {}
    loadFile() {}
    isDestroyed() { return this.destroyed }
    once(event, fn) { this.listeners.set(`once:${event}`, fn) }
    on(event, fn) { this.listeners.set(`on:${event}`, fn) }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.listeners.get('on:closed')?.()
    }
  }

  const controller = createInventoryGridPreviewController({
    BrowserWindow: FakeBrowserWindow,
    screen: { screenToDipRect: (_w, rect) => rect },
    installExternalLinkPolicy: () => {},
    getMainWindow: () => null,
    platform: 'win32'
  })

  const stashRes = controller.previewCalibrationOverlay({
    mode: 'grid',
    region: { left: 16, top: 128, right: 648, bottom: 760 },
    cols: 12,
    rows: 12,
    title: '普通仓库 12×12 网格预览',
    durationMs: 1000
  })
  assert.equal(stashRes.success, true)
  assert.deepEqual(created[0].ignoreMouseCalls, [{ ignore: true, opts: { forward: false } }])

  const ptsRes = controller.previewCalibrationOverlay({
    mode: 'points',
    points: [{ x: 114, y: 962, label: '生命球', color: '#ef4444' }],
    durationMs: 1000
  })
  assert.equal(ptsRes.success, true)
  assert.equal(created[0].destroyed, true, '开启新预览应先销毁旧窗口')
  assert.deepEqual(created[1].ignoreMouseCalls, [{ ignore: true, opts: { forward: false } }])

  controller.closeInventoryGridPreview()
  assert.equal(created[1].destroyed, true)
})

test('ClientEventsService 全新用户自动探测并挂接 Client.txt，用户显式关闭后重启保持关闭', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-autohook-'))
  const logFile = path.join(root, 'Client.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')
  await writeFile(logFile, '', 'utf8')

  class FakeTailer {
    constructor(options) { this.options = options }
    async start() { this.options.onState({ state: 'started' }) }
    stop() { this.options.onState({ state: 'stopped' }) }
  }

  // 1. 全新用户（无 settings 文件）且自动探测到有效 Client.txt -> 默认 enabled: true 并自动启用监听
  const repo1 = new ClientEventSettingsRepository(settingsFile)
  const svc1 = new ClientEventsService({ settings: repo1, detectPath: async () => logFile, Tailer: FakeTailer })
  const status1 = await svc1.initialize()
  assert.equal(status1.enabled, true)
  assert.equal(status1.logPath, logFile)
  assert.equal(status1.state, 'started')
  assert.equal(svc1.detectTimer, null)

  // 2. 用户显式关闭后，重启不应再强行自动开启，也不调度后台重探测
  await svc1.updateSettings({ enabled: false })
  await svc1.stop(false)

  let detectCallsAfterDisable = 0
  const repo2 = new ClientEventSettingsRepository(settingsFile)
  const svc2 = new ClientEventsService({
    settings: repo2,
    detectPath: async () => { detectCallsAfterDisable += 1; return logFile },
    Tailer: FakeTailer,
    detectRetryIntervalMs: 25
  })
  const status2 = await svc2.initialize()
  assert.equal(status2.enabled, false)
  assert.equal(status2.state, 'stopped')
  assert.equal(detectCallsAfterDisable, 0)
  assert.equal(svc2.detectTimer, null)
  await svc2.stop(false)
})

test('ClientEventsService 先开助手后开游戏时后台自动探测挂接 Client.txt，stop 时彻底清理定时器', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-delayed-'))
  const logFile = path.join(root, 'Client.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')

  let gameStarted = false
  class FakeTailer {
    constructor(options) { this.options = options }
    async start() { this.options.onState({ state: 'started' }) }
    stop() { this.options.onState({ state: 'stopped' }) }
  }

  const repo = new ClientEventSettingsRepository(settingsFile)
  const svc = new ClientEventsService({
    settings: repo,
    detectPath: async () => (gameStarted ? logFile : ''),
    Tailer: FakeTailer,
    detectRetryIntervalMs: 25
  })

  const snapshots = []
  svc.onSnapshot(snap => snapshots.push(snap))

  // 1. 先开助手（游戏未启动）：默认 enabled: true，进入 waiting 并开启后台定时重探测
  const initial = await svc.initialize()
  assert.equal(initial.enabled, true)
  assert.equal(initial.logPath, '')
  assert.equal(initial.state, 'waiting')
  assert.ok(svc.detectTimer, 'waiting 状态应安排后台轻量重探测定时器')

  // 2. 模拟用户稍后启动游戏并生成 Client.txt -> 后台定时器自动探测挂接进入 started
  await writeFile(logFile, '', 'utf8')
  gameStarted = true

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('等待后台自动挂接 Client.txt 超时')), 2000)
    const unsubscribe = svc.onSnapshot(snap => {
      if (snap.state === 'started' && snap.logPath === logFile) {
        clearTimeout(deadline)
        unsubscribe()
        resolve()
      }
    })
  })

  const attached = await svc.getStatus()
  assert.equal(attached.enabled, true)
  assert.equal(attached.state, 'started')
  assert.equal(attached.logPath, logFile)
  assert.equal(svc.detectTimer, null, '成功挂接后应停止后台重探测定时器')
  assert.equal((await repo.get()).logPath, logFile, '探测到的 Client.txt 路径应落盘持久化')
  assert.ok(snapshots.some(snap => snap.state === 'started' && snap.logPath === logFile))

  await svc.stop(false)
  assert.equal(svc.detectTimer, null)

  // 3. waiting 状态直接 stop() 时应彻底清理定时器且不再触发后续探测
  const waitingSvc = new ClientEventsService({
    settings: new ClientEventSettingsRepository(path.join(root, 'waiting-only.json')),
    detectPath: async () => '',
    Tailer: FakeTailer,
    detectRetryIntervalMs: 25
  })
  const waitingStatus = await waitingSvc.initialize()
  assert.equal(waitingStatus.state, 'waiting')
  assert.ok(waitingSvc.detectTimer)
  await waitingSvc.stop(false)
  assert.equal(waitingSvc.detectTimer, null)
})

test('国服与国际服 IPC 策略均放行窗口客户区边界、校准预览与一键标题截取通道', () => {
  const cn = serverContext('cn')
  const intl = serverContext('international')
  for (const channel of [
    'window-get-game-client-bounds',
    'window-preview-calibration',
    'window-close-calibration-preview',
    'window-capture-region-preview',
    'capture-bag-templates-auto'
  ]) {
    assert.equal(serverChannelFailure(cn, channel, false, []), null, `国服应放行 ${channel}`)
    assert.equal(serverChannelFailure(intl, channel, false, []), null, `国际服应放行 ${channel}`)
  }
})

function decodePreviewContext(win) {
  const arg = (win?.options?.webPreferences?.additionalArguments || [])
    .find(item => typeof item === 'string' && item.startsWith('--inventory-grid-preview-context='))
  assert.ok(arg, '预览窗口应通过 additionalArguments 传入上下文')
  const raw = arg.slice('--inventory-grid-preview-context='.length)
  return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
}

test('previewCalibrationOverlay points 模式按显示器边界居中钳制且十字准星保持 0px 绝对坐标精度', () => {
  const created = []
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.listeners = new Map()
      this.webContents = { isDestroyed: () => this.destroyed }
      created.push(this)
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setBounds() {}
    showInactive() {}
    loadFile() {}
    isDestroyed() { return this.destroyed }
    once(event, fn) { this.listeners.set(`once:${event}`, fn) }
    on(event, fn) { this.listeners.set(`on:${event}`, fn) }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.listeners.get('on:closed')?.()
    }
  }

  // 模拟 4K 200% 缩放（物理 3840x2160 -> DIP 1920x1080，workArea 高度 1040）
  const controller = createInventoryGridPreviewController({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      screenToDipRect: (_w, rect) => ({
        x: Math.round(rect.x / 2),
        y: Math.round(rect.y / 2),
        width: Math.max(1, Math.round(rect.width / 2)),
        height: Math.max(1, Math.round(rect.height / 2))
      }),
      getDisplayNearestPoint: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        bounds: { x: 0, y: 0, width: 1920, height: 1080 }
      })
    },
    installExternalLinkPolicy: () => {},
    getMainWindow: () => null,
    platform: 'win32'
  })

  // 1. 4K 右下魔力球采样点 (3612, 1924) -> DIP (1806, 962)
  const rightOrb = controller.previewCalibrationOverlay({
    mode: 'points',
    points: [{ x: 3612, y: 1924, label: '魔力球采样点', color: '#3b82f6' }],
    durationMs: 1000
  })
  assert.equal(rightOrb.success, true)
  assert.equal(rightOrb.bounds.width, 280)
  assert.ok(rightOrb.bounds.x >= 0 && rightOrb.bounds.x + rightOrb.bounds.width <= 1920, '右缘标点预览窗口不得超出屏幕右边界')
  assert.ok(rightOrb.bounds.y >= 0 && rightOrb.bounds.y + rightOrb.bounds.height <= 1040, '预览窗口不得超出工作区底边界')
  const rightCtx = decodePreviewContext(created[0])
  assert.equal(rightOrb.bounds.x + rightCtx.points[0].x, 1806, '右缘标点绝对 DIP X 必须 0px 偏差')
  assert.equal(rightOrb.bounds.y + rightCtx.points[0].y, 962, '右缘标点绝对 DIP Y 必须 0px 偏差')

  // 2. 4K 左下生命球采样点 (228, 1924) -> DIP (114, 962)
  const leftOrb = controller.previewCalibrationOverlay({
    mode: 'points',
    points: [{ x: 228, y: 1924, label: '生命球采样点', color: '#ef4444' }],
    durationMs: 1000
  })
  assert.equal(leftOrb.success, true)
  assert.equal(leftOrb.bounds.x, 0, '左缘标点预览窗口应钳制在屏幕左缘内')
  const leftCtx = decodePreviewContext(created[1])
  assert.equal(leftOrb.bounds.x + leftCtx.points[0].x, 114, '左缘标点绝对 DIP X 必须 0px 偏差')
  assert.equal(leftOrb.bounds.y + leftCtx.points[0].y, 962, '左缘标点绝对 DIP Y 必须 0px 偏差')

  // 3. 标点位于任务栏区域（超出 workArea 但在 bounds 内）时回退至 full bounds，不裁掉标点
  const taskbarPt = controller.previewCalibrationOverlay({
    mode: 'points',
    points: [{ x: 3612, y: 2110, label: '底缘点', color: '#10b981' }],
    durationMs: 1000
  })
  assert.equal(taskbarPt.success, true)
  assert.ok(taskbarPt.bounds.y + taskbarPt.bounds.height <= 1080)
  const taskbarCtx = decodePreviewContext(created[2])
  assert.equal(taskbarPt.bounds.x + taskbarCtx.points[0].x, 1806)
  assert.equal(taskbarPt.bounds.y + taskbarCtx.points[0].y, 1055)
  assert.ok(taskbarCtx.points[0].y >= 0 && taskbarCtx.points[0].y <= taskbarPt.bounds.height)

  controller.closeInventoryGridPreview()
})

test('ClientEventsService attachTailer 启动异常时回滚清理 this.tailer 且不中断后续自动重探测', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-client-rollback-'))
  const logFile = path.join(root, 'Client.txt')
  const settingsFile = path.join(root, 'client-events-settings.json')

  let attempt = 0
  let stoppedBrokenCount = 0
  class FlakyTailer {
    constructor(options) { this.options = options }
    async start() {
      attempt += 1
      if (attempt === 1) {
        throw new Error('simulated transient start failure')
      }
      this.options.onState({ state: 'started' })
    }
    stop() {
      stoppedBrokenCount += 1
      // 模拟 stop() 触发 onState('stopped')，验证回滚门控不会污染 waiting 状态
      this.options.onState({ state: 'stopped' })
    }
  }

  let logReady = false
  const repo = new ClientEventSettingsRepository(settingsFile)
  const svc = new ClientEventsService({
    settings: repo,
    detectPath: async () => (logReady ? logFile : ''),
    Tailer: FlakyTailer,
    detectRetryIntervalMs: 25
  })

  const initial = await svc.initialize()
  assert.equal(initial.state, 'waiting')
  assert.equal(svc.tailer, null)

  await writeFile(logFile, '', 'utf8')
  logReady = true

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('首次启动失败回滚后未能在后续重探测中自动恢复')), 2000)
    const unsubscribe = svc.onSnapshot(snap => {
      if (snap.state === 'started' && snap.logPath === logFile) {
        clearTimeout(deadline)
        unsubscribe()
        resolve()
      }
    })
  })

  assert.equal(attempt, 2, '首次 tailer.start() 抛错后应继续重探测并在第 2 次成功挂接')
  assert.equal(stoppedBrokenCount, 1, '失败的 tailer 应在回滚阶段被安全 stop()')
  assert.equal((await svc.getStatus()).state, 'started')
  await svc.stop(false)
})

test('ConfigurationIssueEditor: 混沌配方启用时自动定位仓库网格会同步后台运行时', () => {
  const editorPath = new URL('../src/domains/configurationGuide/ConfigurationIssueEditor.vue', import.meta.url)
  assert.equal(existsSync(editorPath), true)
  const source = readFileSync(editorPath, 'utf8')
  const fnMatch = source.match(/async function autoLocateStashGrid\([\s\S]*?\n\}/)
  assert.ok(fnMatch, '应存在 autoLocateStashGrid 函数')
  assert.match(fnMatch[0], /interfaceStore\.setStashGridCalibration\(/, '应先保存共享仓库网格校准')
  assert.match(
    fnMatch[0],
    /if\s*\(\s*props\.issue\.moduleId\s*===\s*'shop'\s*&&\s*chaos\.settings\.enabled\s*\)\s*\{\s*await\s+chaos\.syncRuntime\(\)\s*\}/,
    '当混沌配方已启用时，自动定位仓库网格后必须同步 chaosRecipe 后台运行时'
  )
})

test('一键截取在确认前不写盘，重试、取消和错误目标均不能覆盖原模板', async t => {
  const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')
  const root = await mkdtemp(path.join(os.tmpdir(), 'title-capture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const controller = new BagRuntimeController({ app: { getPath: () => root, isPackaged: true } })
  let reloads = 0
  controller.reloadDetectionForTemplateChange = async () => { reloads++ }
  const bounds = { left: 0, top: 0, width: 1920, height: 1080, right: 1920, bottom: 1080 }
  const templateDir = path.join(root, 'templates')
  await mkdir(templateDir)
  for (const [type, file] of [['stashTitle', 'stash_title.png'], ['inventoryTitle', 'inventory_title.png']]) {
    const original = path.join(templateDir, file)
    await writeFile(original, 'original')
    let count = 0
    const window = {
      capturePhysicalRegions: async regions => ({
        success: true,
        items: { [type]: { png: Buffer.from('image-' + ++count), selectedRegion: regions[type], displayPhysicalBounds: bounds } }
      })
    }
    const run = (action, token, target = type) => controller.handleTitleCapture(window, { templateDir }, {},
      { action, token, type: target }, async () => ({ success: true, clientRect: bounds }))
    assert.equal((await controller.handleTitleCapture(window, { templateDir }, {}, [type])).success, false, '旧版数组入参必须被拒绝且不写盘')
    assert.equal((await controller.handleTitleCapture(window, { templateDir }, {}, null)).success, false, '空入参必须返回结构化错误而非抛异常')
    assert.equal(readFileSync(original, 'utf8'), 'original')
    const first = await run('preview')
    assert.match(first.previewUrl, /^data:image\/png;base64,/)
    await run('discard', first.token)
    assert.equal((await run('confirm', first.token)).success, false)
    const expired = await run('preview')
    controller.pendingTitle.time -= 301000
    assert.equal((await run('confirm', expired.token)).success, false)
    const second = await run('preview')
    const last = await run('preview')
    controller.stashWorkerRunActive = true
    assert.equal((await run('confirm', last.token)).success, false)
    controller.stashWorkerRunActive = false
    assert.equal((await run('confirm', second.token)).success, false)
    assert.equal((await run('confirm', last.token, type === 'stashTitle' ? 'inventoryTitle' : 'stashTitle')).success, false)
    assert.equal(readFileSync(original, 'utf8'), 'original')
    assert.equal((await run('confirm', last.token)).success, true)
    assert.equal(readFileSync(original, 'utf8'), 'image-4')
    assert.equal((await run('confirm', last.token)).success, false)
  }
  assert.equal(reloads, 2)
})
