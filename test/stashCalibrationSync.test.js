import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createPinia, setActivePinia } from 'pinia'
import { useChaosRecipeStore } from '../src/stores/chaosRecipe.js'
import { useInterfaceDetectionStore } from '../src/stores/interfaceDetection.js'
import { electronApi } from '../src/api/electron.js'
import * as position from '../electron/modules/chaosRecipe/controlOverlayPosition.js'
import * as layout from '../electron/modules/chaosRecipe/layout.js'
import * as engine from '../electron/modules/chaosRecipe/engine.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import { OverlayDragSession } from '../electron/modules/window/overlayDrag.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../electron/modules/window/createAppWindow.js'
import { normalizeAutomationTiming } from '../shared/operationDelay.js'
import { formatJunfengButtonLabel } from '../electron/modules/junfeng/progress.js'

const ROOT_REGION = {
  left: 33,
  top: 210,
  right: 1226,
  bottom: 1406,
  displayId: 'display-1',
  scaleFactor: 1,
  capturedAt: '2026-12-26T00:00:00.000Z'
}

const FOLDER_REGION = {
  left: 35,
  top: 266,
  right: 1224,
  bottom: 1462,
  displayId: 'display-1',
  scaleFactor: 1,
  capturedAt: '2026-12-26T00:00:00.000Z'
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
    removeItem(key) { map.delete(key) }
  }
}

function withStorage(t, initial = {}) {
  const prev = globalThis.localStorage
  const storage = createMemoryStorage(initial)
  globalThis.localStorage = storage
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return storage
}

function createControlOverlayClass() {
  const source = readFileSync(new URL('../electron/modules/chaosRecipe/controlOverlay.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('const moduleDir = path.dirname(fileURLToPath(import.meta.url))', "const moduleDir = '.'")
    .replace('export class ChaosRecipeControlOverlay', 'class ChaosRecipeControlOverlay')
  class Window extends EventEmitter {
    constructor(bounds) {
      super()
      this.bounds = bounds
      this.destroyed = false
      this.visible = false
      this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {}, isLoadingMainFrame: () => false })
    }
    getBounds() { return { ...this.bounds } }
    setBounds(bounds) { this.bounds = bounds }
    isDestroyed() { return this.destroyed }
    setAlwaysOnTop() {}
    isVisible() { return this.visible }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    destroy() { this.destroyed = true }
    close() { this.destroyed = true; this.emit('closed') }
  }
  return vm.runInNewContext(`${source}\nChaosRecipeControlOverlay`, {
    ...position,
    ...layout,
    ...engine,
    createLoadAwarePublisher,
    OverlayDragSession,
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle,
    installExternalLinkPolicy: () => {},
    normalizeAutomationTiming,
    formatJunfengButtonLabel,
    path,
    structuredClone,
    performance,
    console: { debug() {} },
    app: { isPackaged: false },
    process: { platform: 'win32', env: {} },
    BrowserWindow: Window,
    screen: {
      dipToScreenPoint: ({ x, y }) => ({ x, y }),
      screenToDipPoint: ({ x, y }) => ({ x, y })
    }
  })
}

function loadChaosRecipeIpcHandlers(service, shared) {
  const handlers = new Map()
  const code = readFileSync(new URL('../electron/modules/ipc/chaosRecipe.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('export function registerChaosRecipeHandlers', 'function registerChaosRecipeHandlers')
  const register = vm.runInNewContext(`${code}\nregisterChaosRecipeHandlers`, {
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      on: () => {}
    },
    CHAOS_ERROR_CODES: {},
    ChaosRecipeError: Error,
    serializeChaosError: (error) => ({ message: error?.message || String(error) }),
    resolveStashGridLayout: layout.resolveStashGridLayout,
    selectAllSingleRecipeItems: engine.selectAllSingleRecipeItems
  })
  register(service, {}, shared)
  return handlers
}

test('chaosRecipe: 切换配方与修改设置不会用遗留空 calibration 覆盖共享仓库校准', async (t) => {
  withStorage(t, {
    interfaceDetectionSettings: JSON.stringify({
      templates: { stashTitle: 's.png', inventoryTitle: 'i.png' },
      matchThreshold: 0.8,
      stashGridCalibration: { root: ROOT_REGION, folder: FOLDER_REGION }
    }),
    chaosRecipeSettings: JSON.stringify({
      enabled: true,
      selectedTabIds: ['tab-1'],
      activeRecipeId: 'chaos',
      calibration: { root: null, folder: null }
    })
  })
  setActivePinia(createPinia())

  const originalUpdateRuntime = electronApi.chaosRecipe.updateRuntime
  const pushed = []
  electronApi.chaosRecipe.updateRuntime = async (payload) => {
    pushed.push(payload)
    return { success: true, data: { enabled: payload.enabled } }
  }
  t.after(() => { electronApi.chaosRecipe.updateRuntime = originalUpdateRuntime })

  const store = useChaosRecipeStore()
  await store.setActiveRecipe('fusing')
  await store.updateSetting('includeIdentified', true)

  assert.equal(pushed.length, 2)
  assert.equal(pushed[0].activeRecipeId, 'fusing')
  assert.deepEqual(pushed[0].calibration, { root: ROOT_REGION, folder: FOLDER_REGION })
  assert.equal(pushed[1].includeIdentified, true)
  assert.deepEqual(pushed[1].calibration, { root: ROOT_REGION, folder: FOLDER_REGION })
})

test('interfaceDetection: 保存共享仓库网格校准时同步通知商店配方控制与仓库取件且不重推模板', (t) => {
  withStorage(t, {
    interfaceDetectionSettings: JSON.stringify({
      templates: { stashTitle: 's.png', inventoryTitle: 'i.png' },
      matchThreshold: 0.8,
      stashGridCalibration: { root: null, folder: null }
    })
  })
  setActivePinia(createPinia())

  const original = {
    bag: electronApi.bag.updateInterfaceConfig,
    junfeng: electronApi.junfeng.updateRuntime,
    chaosDetection: electronApi.chaosRecipe.updateDetectionConfig,
    stashPickup: electronApi.stashPickup.updateRuntime
  }
  const calls = { bag: [], junfeng: [], chaosDetection: [], stashPickup: [] }
  electronApi.bag.updateInterfaceConfig = (payload) => { calls.bag.push(payload); return Promise.resolve({ success: true }) }
  electronApi.junfeng.updateRuntime = (payload) => { calls.junfeng.push(payload); return Promise.resolve({ success: true }) }
  electronApi.chaosRecipe.updateDetectionConfig = (payload) => { calls.chaosDetection.push(payload); return Promise.resolve({ success: true }) }
  electronApi.stashPickup.updateRuntime = (payload) => { calls.stashPickup.push(payload); return Promise.resolve({ success: true }) }
  t.after(() => {
    electronApi.bag.updateInterfaceConfig = original.bag
    electronApi.junfeng.updateRuntime = original.junfeng
    electronApi.chaosRecipe.updateDetectionConfig = original.chaosDetection
    electronApi.stashPickup.updateRuntime = original.stashPickup
  })

  const interfaceStore = useInterfaceDetectionStore()
  interfaceStore.setStashGridCalibration('root', ROOT_REGION)

  assert.equal(calls.bag.length, 0)
  assert.equal(calls.junfeng.length, 0)
  assert.equal(calls.stashPickup.length, 1)
  assert.deepEqual(calls.stashPickup[0].calibration.root, ROOT_REGION)
  assert.equal(calls.chaosDetection.length, 1)
  assert.equal(calls.chaosDetection[0].templatesChanged, false)
  assert.equal(calls.chaosDetection[0].calibrationChanged, true)
  assert.deepEqual(calls.chaosDetection[0].calibration.root, ROOT_REGION)
  assert.deepEqual(calls.chaosDetection[0].stashGridCalibration.root, ROOT_REGION)
})

test('主进程 IPC 与 ChaosRecipeControlOverlay: 校准文件夹外仓库后浮窗立刻由需要校准转为就绪且不重启检测器', async () => {
  const Control = createControlOverlayClass()
  const control = new Control({ getMainWindow: () => null })
  const service = {
    control,
    getAuthStatus: () => ({ authenticated: true }),
    snapshot: {
      tabs: [{ id: 'tab-1', name: '通货与链接', inFolder: false, columns: 12 }],
      recipes: {
        fusing: {
          id: 'fusing',
          label: '链结石',
          kind: 'single',
          candidates: [
            { id: 'item-1', tabId: 'tab-1' },
            { id: 'item-2', tabId: 'tab-1' }
          ],
          candidateCount: 2,
          rewardTotal: 2
        }
      }
    },
    automation: { getStatus: () => ({ status: 'idle' }) },
    overlay: { getState: () => ({ status: 'closed' }) }
  }
  control.attachService(service)
  control.attachStashPickup({ runtime: { enabled: true }, getStatus: () => ({ status: 'idle' }) })
  control.detection = {
    foreground: true,
    ready: true,
    gameBounds: { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 }
  }

  control.setRuntime({
    enabled: true,
    league: 'S30',
    selectedTabIds: ['tab-1'],
    activeRecipeId: 'fusing',
    selectedItemIds: ['item-1', 'item-2'],
    selectedItemIdsByRecipe: { fusing: ['item-1', 'item-2'] },
    calibration: { root: null, folder: null }
  })

  const before = control.getState()
  assert.equal(before.canStashPickup, true)
  assert.equal(before.canRun, false)
  assert.equal(before.actionLabel, '需要校准')
  assert.equal(before.previewLabel, '需要校准')
  assert.equal(before.statusMessage, '链结石 2 件 · 缺少文件夹外仓库校准')

  let templateConfigUpdates = 0
  const handlers = loadChaosRecipeIpcHandlers(service, {
    interfaceDetection: {
      getState: () => ({ running: true, ready: true }),
      updateConfig: () => { templateConfigUpdates += 1; return { running: true } }
    }
  })

  const updateDetectionConfig = handlers.get('interface-detection-update-config')
  const response = await updateDetectionConfig({}, {
    templatesChanged: false,
    calibrationChanged: true,
    calibration: { root: ROOT_REGION, folder: FOLDER_REGION },
    stashGridCalibration: { root: ROOT_REGION, folder: FOLDER_REGION }
  })
  assert.equal(response.success, true)
  assert.equal(templateConfigUpdates, 0)

  const after = control.getState()
  assert.equal(after.canRun, true)
  assert.equal(after.canPreview, true)
  assert.equal(after.actionLabel, '取出配方')
  assert.equal(after.previewLabel, '预览高亮')
  assert.equal(after.statusMessage, '链结石 2 件 · 操作已就绪')

  // 重置清空校准后应重新提示需要校准
  await updateDetectionConfig({}, {
    templatesChanged: true,
    calibrationChanged: true,
    templates: {},
    calibration: { root: null, folder: null },
    stashGridCalibration: { root: null, folder: null }
  })
  assert.equal(templateConfigUpdates, 1)
  const resetState = control.getState()
  assert.equal(resetState.canRun, false)
  assert.equal(resetState.actionLabel, '需要校准')
  assert.equal(resetState.statusMessage, '链结石 2 件 · 缺少文件夹外仓库校准')

  control.cleanup()
})

test('ChaosRecipeControlOverlay.setRuntime: 传入空 calibration 时若带有共享 stashGridCalibration 仍会保留有效校准', () => {
  const Control = createControlOverlayClass()
  const control = new Control({ getMainWindow: () => null })
  control.setRuntime({
    enabled: true,
    calibration: { root: null, folder: null },
    stashGridCalibration: { root: ROOT_REGION, folder: FOLDER_REGION }
  })
  assert.deepEqual(control.runtime.calibration, { root: ROOT_REGION, folder: FOLDER_REGION })
  control.cleanup()
})
