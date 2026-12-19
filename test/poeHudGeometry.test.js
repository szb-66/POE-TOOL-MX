import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, writeFile } from 'node:fs/promises'
import {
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

  // 1. 全新用户（无 settings 文件）且自动探测到有效 Client.txt -> 自动启用监听
  const repo1 = new ClientEventSettingsRepository(settingsFile)
  const svc1 = new ClientEventsService({ settings: repo1, detectPath: async () => logFile, Tailer: FakeTailer })
  const status1 = await svc1.initialize()
  assert.equal(status1.enabled, true)
  assert.equal(status1.logPath, logFile)
  assert.equal(status1.state, 'started')

  // 2. 用户显式关闭后，重启不应再强行自动开启
  await svc1.updateSettings({ enabled: false })
  await svc1.stop(false)

  const repo2 = new ClientEventSettingsRepository(settingsFile)
  const svc2 = new ClientEventsService({ settings: repo2, detectPath: async () => logFile, Tailer: FakeTailer })
  const status2 = await svc2.initialize()
  assert.equal(status2.enabled, false)
  assert.equal(status2.state, 'stopped')
  await svc2.stop(false)
})

test('国服与国际服 IPC 策略均放行窗口客户区边界、校准预览与一键标题截取通道', () => {
  const cn = serverContext('cn')
  const intl = serverContext('international')
  for (const channel of [
    'window-get-game-client-bounds',
    'window-preview-calibration',
    'window-close-calibration-preview',
    'capture-bag-templates-auto'
  ]) {
    assert.equal(serverChannelFailure(cn, channel, false, []), null, `国服应放行 ${channel}`)
    assert.equal(serverChannelFailure(intl, channel, false, []), null, `国际服应放行 ${channel}`)
  }
})
