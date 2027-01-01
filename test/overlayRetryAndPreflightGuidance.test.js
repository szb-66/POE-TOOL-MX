import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h, computed, ref, watch, effectScope, nextTick } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { parse } from '@vue/compiler-sfc'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createPinia, setActivePinia } from 'pinia'
import * as operationLog from '../src/domains/overlay/craftingOperationLog.js'
import { extractFailureDetail, resolveRetryFailureState } from '../src/domains/overlay/overlayRetryState.js'
import { sanitizeOverlayGuideRequest } from '../shared/configurationGuideRequest.js'
import {
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES,
  suspectedCurrencyIssue,
  suspectedInventoryGridIssue,
  suspectedStashTabIssue
} from '../src/domains/configurationGuide/configurationIssues.js'
import { isCorrectableConfigurationFailure, configurationIssuesFromFailure } from '../src/domains/configurationGuide/configurationFailures.js'
import { ErrorDiagnosticsReporter, installIpcErrorDiagnostics } from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { createDiagnosticsSnapshot } from '../electron/modules/system/diagnostics.js'
import { parseScriptEventLine, waitForScriptStartup } from '../electron/modules/python/scriptEvents.js'
import { CraftingCurrencyUsageLedger } from '../electron/modules/python/currencyUsageLedger.js'
import { batchRecoveryStore } from '../electron/modules/crafting/batchRecovery.js'
import { prepareTrustedScriptRequest } from '../electron/modules/python/trustedScript.js'
import { isSmartExaltedEnabled } from '../shared/affixConfig.js'
import {
  buildCraftingRuntimeConfig,
  buildMapRollingRuntimeConfig,
  hasRelativeCraftingPositions
} from '../shared/craftingRuntimeConfig.js'
import { withDefaultNativeThreadEnv } from '../electron/modules/python/launcher.js'
import { getServer } from '../shared/serverMode.js'

const readSource = (relativePath) => fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')

function createWindowStub() {
  const sent = []
  return {
    sent,
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel, payload) => sent.push({ channel, payload })
    }
  }
}

function createPythonIpcHarness(t, { errorDiagnostics = null, wrapIpcDiagnostics = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-python-ipc-preflight-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const files = {
    tempDir: directory,
    itemInfoFile: path.join(directory, 'item_info.txt'),
    itemInfoResultFile: path.join(directory, 'item_info_result.json')
  }
  const mainWin = createWindowStub()
  const overlayWin = createWindowStub()
  const handlers = new Map()
  const fakeIpcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  if (wrapIpcDiagnostics && errorDiagnostics) {
    installIpcErrorDiagnostics(fakeIpcMain, () => errorDiagnostics)
  }
  let current = null
  let lastChild = null
  let resolveChildReady
  const childReady = new Promise((resolve) => { resolveChildReady = resolve })

  const sandbox = {
    Buffer,
    console,
    fs,
    path,
    process,
    setTimeout,
    clearTimeout,
    Promise,
    WeakSet,
    ipcMain: fakeIpcMain,
    parseScriptEventLine,
    waitForScriptStartup,
    CraftingCurrencyUsageLedger,
    batchRecoveryStore,
    prepareTrustedScriptRequest,
    isSmartExaltedEnabled,
    buildCraftingRuntimeConfig,
    buildMapRollingRuntimeConfig,
    hasRelativeCraftingPositions,
    withDefaultNativeThreadEnv,
    getGameClientPhysicalBounds: async () => null,
    sharedAutomationSpeedProfileService: { getSnapshot: () => ({ environmentKey: 'default', profile: null }), record: () => null },
    handlePipeParseRequest: () => false,
    normalizeMapStatsSnapshot: (value) => value,
    getElevatedAutomation: () => null,
    resolveCraftingPythonAsync: async () => 'compatible-python',
    stopPythonProcess: async (child) => {
      if (child && !child._closed) {
        child._closed = true
        child.exitCode = 2
        child.emit('close', 2)
      }
      return true
    },
    createOverlayDispatcher: (_win, _getOverlay, initial) => {
      overlayWin.webContents.send('update-overlay', { reset: true, ...initial })
      return {
        readyPromise: Promise.resolve(),
        send: (channel, payload) => overlayWin.webContents.send(channel, payload)
      }
    },
    createPythonProcess: () => {
      const child = new EventEmitter()
      child.pid = 789
      child.exitCode = null
      child.signalCode = null
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.stdin = { destroyed: false, writable: true, write: () => {} }
      child.kill = () => {}
      lastChild = child
      resolveChildReady?.(child)
      return { process: child, started: Promise.resolve(child) }
    }
  }

  const ipcSource = readSource('../electron/modules/ipc/python.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function)/g, '')
  vm.runInNewContext(`${ipcSource}\nglobalThis.register = registerPythonHandlers`, sandbox)
  sandbox.register(
    {
      detectPythonPath: () => 'compatible-python',
      resolvePythonRuntime: () => ({ ready: true, found: true }),
      killPythonProcessTree: async () => true,
      getCurrentScriptProcess: () => current,
      getCurrentScriptMode: () => 'items',
      setCurrentScriptProcess: (child) => { current = child },
      clearCurrentScriptProcess: () => { current = null }
    },
    {
      getMainWindow: () => mainWin,
      getOverlayWindow: () => overlayWin,
      activateGameWindow: async () => ({ success: true })
    },
    {
      getFilePaths: () => files,
      getCurrentConfig: () => null,
      startFileWatcher: () => {},
      stopFileWatcher: () => {}
    },
    { server: getServer('cn'), ...(errorDiagnostics ? { errorDiagnostics } : {}) }
  )

  return {
    mainWin,
    overlayWin,
    handlers,
    childReady,
    getLastChild: () => lastChild
  }
}

function buildItemRequest() {
  return {
    mode: 'items',
    craftingKind: 'general',
    preset: {
      moduleTwo: { enabled: true, mode: 'alteration', groups: [{ name: 'g1', mods: [{ text: '+1' }] }] }
    },
    generationConfig: {
      globalShortcuts: { end: 'Alt+3' },
      currencyPositions: {
        alteration: { x: 100, y: 200 },
        augmentation: { x: 120, y: 240 }
      },
      itemPosition: { x: 300, y: 400 },
      dpiScale: 1
    }
  }
}

function buildMapRequest() {
  return {
    mode: 'map',
    preset: {
      map: {
        targetKind: 'atlas',
        method: 'chaos',
        autoStash: false,
        exalted: { enabled: true, timing: 'afterMatch' },
        vaal: { enabled: false },
        match: { blacklist: [], whitelist: [], requiredMods: [], mandatoryStats: {}, optionalStats: {}, selectedCount: 1 }
      }
    },
    generationConfig: {
      globalShortcuts: { end: 'Alt+3' },
      currencyPositions: {
        wisdom: { x: 80, y: 200 },
        scouring: { x: 100, y: 200 },
        alchemy: { x: 120, y: 200 },
        chaos: { x: 140, y: 200 },
        exalted: { x: 160, y: 200 }
      },
      inventory: { startPos: { x: 500, y: 500 }, slotSize: 50, rows: 5, cols: 12 },
      dpiScale: 1
    }
  }
}

test('浮窗重试：通货 A 失败后重试卡在通货 B，必须保留通货 B 详情与重定位目标而非回滚通货 A', () => {
  const currencyADetail = {
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    configurationIssueId: 'currency.alteration',
    currency: 'alteration',
    expected: '改造石',
    actual: '蜕变石',
    position: { x: 100, y: 200 }
  }
  const currencyBDetail = {
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    configurationIssueId: 'currency.augmentation',
    currency: 'augmentation',
    expected: '增幅石',
    actual: '混沌石',
    position: { x: 120, y: 240 }
  }
  const snapshotA = {
    itemInfo: null,
    usageSessionId: 'usage-1',
    currencyUsage: {},
    mapStats: null,
    stopMode: 'items',
    stopCraftingKind: 'general',
    stopTermination: 'abnormal',
    recovery: null,
    activeBatchMode: null,
    batchRecovery: null,
    batchProgress: null,
    failureDetail: currencyADetail,
    reason: '通货位置错误：需要改造石，实际检测到蜕变石'
  }

  // 1) IPC 返回透传了新一轮通货 B 的 failureDetail
  const fromResult = resolveRetryFailureState({
    snapshot: snapshotA,
    result: {
      success: false,
      error: '通货位置错误：需要增幅石，实际检测到混沌石',
      ...currencyBDetail
    },
    currentFailureDetail: currencyBDetail,
    currentStopReason: '通货位置错误：需要增幅石，实际检测到混沌石',
    receivedNewReset: true,
    receivedNewFailure: true
  })
  assert.deepEqual(fromResult.snapshot.failureDetail, currencyBDetail)
  assert.equal(fromResult.stopReason, '通货位置错误：需要增幅石，实际检测到混沌石')

  // 2) 仅 stdout 先推送了通货 B，result 未重复携带详情时，也必须保留通货 B
  const fromStdout = resolveRetryFailureState({
    snapshot: snapshotA,
    result: { success: false, error: '通货位置错误：需要增幅石，实际检测到混沌石' },
    currentFailureDetail: currencyBDetail,
    currentStopReason: '通货位置错误：需要增幅石，实际检测到混沌石',
    receivedNewReset: true,
    receivedNewFailure: true
  })
  assert.deepEqual(fromStdout.snapshot.failureDetail, currencyBDetail)

  // 3) 新一轮已重置并进入执行，但发生非通货定位失败（如窗口失焦），不得把旧通货 A 恢复出来
  const nonConfigFailure = resolveRetryFailureState({
    snapshot: snapshotA,
    result: { success: false, error: '无法激活游戏窗口，请确认《流放之路》已启动且窗口可见' },
    currentFailureDetail: null,
    currentStopReason: '无法激活游戏窗口，请确认《流放之路》已启动且窗口可见',
    receivedNewReset: true,
    receivedNewFailure: true
  })
  assert.equal(nonConfigFailure.snapshot.failureDetail, null)
  assert.match(nonConfigFailure.stopReason, /无法激活游戏窗口/)

  // 4) 启动前即被拦截（如互斥锁占用），未进入新一轮执行，应保留旧快照与旧通货 A 以便继续重定位
  const blockedBeforeStart = resolveRetryFailureState({
    snapshot: snapshotA,
    result: { success: false, busy: true, code: 'AUTOMATION_LOCK_BUSY', error: '另一项自动化正在运行：背包入库' },
    currentFailureDetail: currencyADetail,
    currentStopReason: snapshotA.reason,
    receivedNewReset: false,
    receivedNewFailure: false
  })
  assert.deepEqual(blockedBeforeStart.snapshot.failureDetail, currencyADetail)
  assert.equal(blockedBeforeStart.stopReason, '另一项自动化正在运行：背包入库')

  assert.equal(extractFailureDetail({ error: 'no issue id' }), null)
})

test('OverlayView 端到端行为：通货 A 失败后点击重试并触发通货 B 失败，浮窗与重新定位请求更新为通货 B', async (t) => {
  const source = readSource('../src/domains/overlay/OverlayView.vue')
  const body = parse(source).descriptor.scriptSetup.content.replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
  const scope = effectScope()
  const handlers = {}
  const relocateRequests = []
  let mounted
  const api = {
    window: { armOverlayOutsideClickClose: () => {}, disarmOverlayOutsideClickClose: () => {} },
    batchCrafting: { getRecovery: async () => ({ success: true, checkpoint: null }) },
    configurationGuide: {
      openFromOverlay: async (req) => {
        relocateRequests.push(req)
        return { success: true }
      }
    },
    events: {
      onUpdateOverlay: (cb) => { handlers.update = cb },
      onScriptStopped: (cb) => { handlers.stop = cb },
      onPythonOutput: (cb) => { handlers.output = cb }
    }
  }
  const state = scope.run(() => vm.runInNewContext(
    `${body}\n;({failureDetail,stopReason,canRelocate,canRetry,handleRetry,handleRelocate})`,
    {
      computed,
      ref,
      watch,
      onMounted: (cb) => { mounted = cb },
      onBeforeUnmount: () => {},
      electronApi: api,
      useSettingsStore: () => ({ overlaySettings: {}, loadSettings: () => {} }),
      usePresetStore: () => ({ loadPresets: () => {} }),
      useOverlayFontScale: () => ({ scaleFactor: ref(1), scalePercent: ref(100) }),
      resolveCraftingOverlayLogHeights: () => ({ collapsed: 30, expanded: 156 }),
      normalizeCurrencyUsage: (v) => v,
      isCorrectableConfigurationFailure: (detail) => Boolean(detail?.configurationIssueId),
      ...operationLog,
      extractFailureDetail,
      resolveRetryFailureState,
      retryAutomationWithLatestConfig: async () => {
        handlers.update({ reset: true })
        handlers.output({
          type: 'stdout',
          data: `EVENT ${JSON.stringify({
            event: 'currency-preflight-failed',
            mode: 'items',
            craftingKind: 'general',
            currency: 'augmentation',
            expected: '增幅石',
            actual: '混沌石',
            position: { x: 120, y: 240 },
            failureCode: 'CURRENCY_TYPE_MISMATCH',
            configurationIssueId: 'currency.augmentation',
            reason: '通货位置错误：需要增幅石，实际检测到混沌石'
          })}\n`
        })
        await nextTick()
        return {
          success: false,
          error: '通货位置错误：需要增幅石，实际检测到混沌石',
          failureCode: 'CURRENCY_TYPE_MISMATCH',
          configurationIssueId: 'currency.augmentation',
          currency: 'augmentation',
          expected: '增幅石',
          actual: '混沌石',
          position: { x: 120, y: 240 }
        }
      },
      startCrafting: () => {},
      startMapRolling: () => {}
    }
  ))
  t.after(() => scope.stop())
  await mounted()

  // 首次失败：通货 A（改造石）
  handlers.output({
    type: 'stdout',
    data: `EVENT ${JSON.stringify({
      event: 'currency-preflight-failed',
      mode: 'items',
      craftingKind: 'general',
      currency: 'alteration',
      expected: '改造石',
      actual: '蜕变石',
      position: { x: 100, y: 200 },
      failureCode: 'CURRENCY_TYPE_MISMATCH',
      configurationIssueId: 'currency.alteration',
      reason: '通货位置错误：需要改造石，实际检测到蜕变石'
    })}\n`
  })
  await handlers.stop({
    mode: 'items',
    termination: 'abnormal',
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    configurationIssueId: 'currency.alteration',
    currency: 'alteration',
    expected: '改造石',
    actual: '蜕变石',
    error: '通货位置错误：需要改造石，实际检测到蜕变石'
  })
  await nextTick()
  assert.equal(state.failureDetail.value?.configurationIssueId, 'currency.alteration')
  assert.equal(state.canRetry.value, true)
  assert.equal(state.canRelocate.value, true)

  // 点击重试，触发通货 B（增幅石）失败
  await state.handleRetry()
  await nextTick()
  assert.equal(state.failureDetail.value?.configurationIssueId, 'currency.augmentation')
  assert.equal(state.failureDetail.value?.expected, '增幅石')
  assert.equal(state.failureDetail.value?.actual, '混沌石')
  assert.equal(state.stopReason.value, '通货位置错误：需要增幅石，实际检测到混沌石')

  // 点击「重新定位」，应携带通货 B 的完整上下文
  await state.handleRelocate()
  assert.equal(relocateRequests.length, 1)
  assert.deepEqual({ ...relocateRequests[0] }, {
    moduleId: 'items',
    actionId: 'start',
    focusIssueId: 'currency.augmentation',
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    expected: '增幅石',
    actual: '混沌石',
    reason: '通货位置错误：需要增幅石，实际检测到混沌石'
  })
})

test('python.js 启动通货预检失败：不双发 error 状态，且 script-stopped 与返回值完整透传失败详情', async (t) => {
  const harness = createPythonIpcHarness(t)
  const pending = harness.handlers.get('generate-and-execute-script')(
    { sender: harness.overlayWin.webContents },
    buildItemRequest()
  )

  // 等待进程创建完成
  const child = await Promise.race([
    harness.childReady,
    pending.then((res) => { throw new Error(`未启动子进程，提前返回: ${JSON.stringify(res)}`) })
  ])
  assert.ok(child, '应已启动 Python 进程')
  // 等待 stdout 监听器绑定完成
  await new Promise((resolve) => setImmediate(resolve))

  const eventPayload = {
    event: 'currency-preflight-failed',
    mode: 'items',
    craftingKind: 'general',
    termination: 'abnormal',
    currency: 'augmentation',
    expected: '增幅石',
    actual: '混沌石',
    position: { x: 120, y: 240 },
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    configurationIssueId: 'currency.augmentation',
    reason: '通货位置错误：需要增幅石，实际检测到混沌石'
  }
  child.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify(eventPayload)}\n`, 'utf8'))

  const result = await pending
  assert.equal(result.success, false)
  assert.equal(result.error, eventPayload.reason)
  assert.equal(result.failureCode, 'CURRENCY_TYPE_MISMATCH')
  assert.equal(result.configurationIssueId, 'currency.augmentation')
  assert.equal(result.currency, 'augmentation')
  assert.equal(result.expected, '增幅石')
  assert.equal(result.actual, '混沌石')
  assert.deepEqual({ ...result.position }, { x: 120, y: 240 })

  const errorStatuses = harness.mainWin.sent.filter(
    (item) => item.channel === 'script-status-changed' && item.payload?.status === 'error'
  )
  assert.equal(errorStatuses.length, 1, '单次启动预检失败仅应发送 1 次 error 状态，避免 process_exit 双倍计数')

  const stoppedEvents = harness.overlayWin.sent.filter((item) => item.channel === 'script-stopped')
  assert.equal(stoppedEvents.length, 1)
  assert.equal(stoppedEvents[0].payload.failureCode, 'CURRENCY_TYPE_MISMATCH')
  assert.equal(stoppedEvents[0].payload.configurationIssueId, 'currency.augmentation')
  assert.equal(stoppedEvents[0].payload.currency, 'augmentation')
  assert.equal(stoppedEvents[0].payload.expected, '增幅石')
  assert.equal(stoppedEvents[0].payload.actual, '混沌石')
  assert.deepEqual({ ...stoppedEvents[0].payload.position }, { x: 120, y: 240 })
})

test('sanitizeOverlayGuideRequest 与 suspectedCurrencyIssue 透传并格式化通货预检上下文', () => {
  // 无可选上下文时仍严格保持 3 个字段
  assert.deepEqual(
    sanitizeOverlayGuideRequest({
      moduleId: 'items',
      actionId: 'start',
      focusIssueId: 'currency.alteration'
    }),
    {
      moduleId: 'items',
      actionId: 'start',
      focusIssueId: 'currency.alteration'
    }
  )

  // 携带有效上下文时透传白名单字段，剥离非法 code 与未知键
  assert.deepEqual(
    sanitizeOverlayGuideRequest({
      moduleId: 'items',
      actionId: 'start',
      focusIssueId: 'currency.augmentation',
      failureCode: 'CURRENCY_TYPE_MISMATCH',
      expected: '增幅石',
      actual: '混沌石',
      reason: '通货位置错误：需要增幅石，实际检测到混沌石',
      unknownKey: 'drop-me'
    }),
    {
      moduleId: 'items',
      actionId: 'start',
      focusIssueId: 'currency.augmentation',
      failureCode: 'CURRENCY_TYPE_MISMATCH',
      expected: '增幅石',
      actual: '混沌石',
      reason: '通货位置错误：需要增幅石，实际检测到混沌石'
    }
  )

  const mismatchIssue = suspectedCurrencyIssue('items', 'start', 'augmentation', {
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    expected: '增幅石',
    actual: '混沌石'
  })
  assert.equal(mismatchIssue.message, '请先确认游戏已切到通货仓库页，再重新抓取该通货坐标')
  assert.doesNotMatch(mismatchIssue.message, /预期：|混沌石|增幅石/)
  assert.deepEqual(mismatchIssue.detail, {
    failureCode: 'CURRENCY_TYPE_MISMATCH',
    expected: '增幅石',
    actual: '混沌石'
  })

  const missingItemIssue = suspectedCurrencyIssue('items', 'start', 'alteration', {
    failureCode: 'CURRENCY_NOT_FOUND',
    expected: '改造石',
    actual: '未检测到物品'
  })
  assert.equal(missingItemIssue.message, '请先确认游戏已切到通货仓库页，再重新抓取该通货坐标')
  assert.doesNotMatch(missingItemIssue.message, /预期：|未检测到物品/)
  assert.deepEqual(missingItemIssue.detail, {
    failureCode: 'CURRENCY_NOT_FOUND',
    expected: '改造石',
    actual: '未检测到物品'
  })

  // 无上下文默认保持原兼容文案
  const plainIssue = suspectedCurrencyIssue('items', 'start', 'wisdom')
  assert.equal(plainIssue.message, '请重新抓取知识卷轴坐标后再重试')
  assert.equal(plainIssue.detail, undefined)
})

test('OverlayFailureBanner SSR 渲染在通货定位失败时展示预期/实际与仓库页指引', async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const { default: OverlayFailureBanner } = await vite.ssrLoadModule('/src/domains/overlay/components/OverlayFailureBanner.vue')

  const renderBanner = (props) => {
    const app = createSSRApp({
      render: () => h(OverlayFailureBanner, props)
    })
    app.component('el-button', {
      render() {
        return h('button', this.$slots.default?.())
      }
    })
    return renderToString(app)
  }

  // 主文案已明确包含预期与实际检测信息时，隐藏重复的“预期/实际”副行，仅保留下一步指引
  const currencyHtml = await renderBanner({
    stopReason: '通货位置错误：需要增幅石，实际检测到混沌石',
    failureDetail: {
      failureCode: 'CURRENCY_TYPE_MISMATCH',
      configurationIssueId: 'currency.augmentation',
      currency: 'augmentation',
      expected: '增幅石',
      actual: '混沌石'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true
  })
  assert.doesNotMatch(currencyHtml, /class="failure-detail"/)
  assert.doesNotMatch(currencyHtml, /预期：增幅石/)
  assert.match(currencyHtml, /请确认游戏已切到通货仓库页，或点击下方「重新定位」更新该通货坐标/)
  assert.match(currencyHtml, /重新定位/)

  // 主文案包含“没有可复制物品”和“仓库页”时，同样隐藏重复副行且下一步指引自动避重
  const missingHtml = await renderBanner({
    stopReason: '改造石坐标下没有可复制物品，请确认已切换到正确仓库页',
    failureDetail: {
      failureCode: 'CURRENCY_NOT_FOUND',
      configurationIssueId: 'currency.alteration',
      currency: 'alteration',
      expected: '改造石',
      actual: '未检测到物品'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true
  })
  assert.doesNotMatch(missingHtml, /class="failure-detail"/)
  assert.match(missingHtml, /若已在通货仓库页，点击下方「重新定位」更新该通货坐标/)

  // 主文案为笼统兜底提示时，仍保留“预期/实际”副行，不丢失关键信息
  const genericHtml = await renderBanner({
    stopReason: '通货启动预检失败',
    failureDetail: {
      failureCode: 'CURRENCY_TYPE_MISMATCH',
      configurationIssueId: 'currency.augmentation',
      currency: 'augmentation',
      expected: '增幅石',
      actual: '混沌石'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true
  })
  assert.match(genericHtml, /预期：增幅石/)
  assert.match(genericHtml, /实际：混沌石/)

  const gridHtml = await renderBanner({
    stopReason: '背包内未检测到地图',
    failureDetail: {
      failureCode: 'MAP_NOT_FOUND_IN_INVENTORY',
      configurationIssueId: 'inventory.grid'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true
  })
  assert.doesNotMatch(gridHtml, /通货仓库页/)
  assert.match(gridHtml, /重新定位背包网格/)

  const stashTabHtml = await renderBanner({
    stopReason: '未找到通货仓库页；请确认已返回根目录且名称映射正确',
    failureDetail: {
      failureCode: 'target-not-found',
      configurationIssueId: 'stash-tab.currency'
    },
    isStopped: true,
    canRelocate: true,
    canRetry: true
  })
  assert.match(stashTabHtml, /检查仓库页设置/)
})

test('Item 733 P1 端到端闭环：浮窗点击检查仓库页设置 -> IPC 白名单放行 -> ConfigurationGuideDialog 打开 stash-tab.currency 引导', async (t) => {
  // 1) sanitizeOverlayGuideRequest 放行 stash-tab.currency 与 5 类可纠偏仓库页失败码（自动将连字符归一化）
  for (const [rawCode, normalized] of [
    ['target-not-found', 'TARGET_NOT_FOUND'],
    ['target-name-empty', 'TARGET_NAME_EMPTY'],
    ['target-not-unique', 'TARGET_NOT_UNIQUE'],
    ['display-environment-changed', 'DISPLAY_ENVIRONMENT_CHANGED'],
    ['dpi-environment-changed', 'DPI_ENVIRONMENT_CHANGED'],
    ['TARGET_NOT_FOUND', 'TARGET_NOT_FOUND']
  ]) {
    const sanitized = sanitizeOverlayGuideRequest({
      moduleId: 'map',
      actionId: 'start',
      focusIssueId: 'stash-tab.currency',
      failureCode: rawCode,
      reason: '未找到通货仓库页；请确认已返回根目录且名称映射正确'
    })
    assert.deepEqual(sanitized, {
      moduleId: 'map',
      actionId: 'start',
      focusIssueId: 'stash-tab.currency',
      failureCode: normalized,
      reason: '未找到通货仓库页；请确认已返回根目录且名称映射正确'
    })
  }
  assert.equal(
    sanitizeOverlayGuideRequest({ moduleId: 'map', actionId: 'start', focusIssueId: 'stash-tab.invalid' }),
    null
  )

  // 2) 真实挂载 configurationGuide IPC + OverlayView + ConfigurationGuideDialog 走通全链路
  const ipcHandlers = new Map()
  const mainWin = createWindowStub()
  mainWin.minimize = () => { mainWin.minimized = true }
  const overlayWin = createWindowStub()
  overlayWin.hidden = false
  overlayWin.shown = false
  overlayWin.hide = () => { overlayWin.hidden = true }
  overlayWin.show = () => { overlayWin.shown = true }
  overlayWin.focus = () => {}

  const guideIpcSource = readSource('../electron/modules/ipc/configurationGuide.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function)/g, '')
  const guideSandbox = {
    ipcMain: { handle: (channel, fn) => ipcHandlers.set(channel, fn) },
    sanitizeOverlayGuideRequest
  }
  vm.runInNewContext(`${guideIpcSource}\nglobalThis.register = registerConfigurationGuideHandlers`, guideSandbox)
  guideSandbox.register(
    { getMainWindow: () => mainWin, getOverlayWindow: () => overlayWin },
    { windowActivation: { activateMain: async () => ({ success: true }) } }
  )

  // 3) 挂载 OverlayView 接收 stash-tab-selection-failed 并点击「检查仓库页设置」
  const overlaySource = readSource('../src/domains/overlay/OverlayView.vue')
  const overlayBody = parse(overlaySource).descriptor.scriptSetup.content
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
  const overlayScope = effectScope()
  const overlayEvents = {}
  let overlayMounted
  const openFromOverlayHandler = ipcHandlers.get('configuration-guide:open-from-overlay')
  const returnToOverlayHandler = ipcHandlers.get('configuration-guide:return-to-overlay')

  const overlayState = overlayScope.run(() => vm.runInNewContext(
    `${overlayBody}\n;({failureDetail,stopReason,canRelocate,handleRelocate})`,
    {
      computed,
      ref,
      watch,
      onMounted: (cb) => { overlayMounted = cb },
      onBeforeUnmount: () => {},
      electronApi: {
        window: { armOverlayOutsideClickClose: () => {}, disarmOverlayOutsideClickClose: () => {} },
        batchCrafting: { getRecovery: async () => ({ success: true, checkpoint: null }) },
        configurationGuide: {
          openFromOverlay: async (req) => openFromOverlayHandler({ sender: overlayWin.webContents }, req)
        },
        events: {
          onUpdateOverlay: (cb) => { overlayEvents.update = cb },
          onScriptStopped: (cb) => { overlayEvents.stop = cb },
          onPythonOutput: (cb) => { overlayEvents.output = cb }
        }
      },
      useSettingsStore: () => ({ overlaySettings: {}, loadSettings: () => {} }),
      usePresetStore: () => ({ loadPresets: () => {} }),
      useOverlayFontScale: () => ({ scaleFactor: ref(1), scalePercent: ref(100) }),
      resolveCraftingOverlayLogHeights: () => ({ collapsed: 30, expanded: 156 }),
      normalizeCurrencyUsage: (v) => v,
      isCorrectableConfigurationFailure,
      ...operationLog,
      extractFailureDetail,
      resolveRetryFailureState,
      retryAutomationWithLatestConfig: async () => ({ success: false }),
      startCrafting: () => {},
      startMapRolling: () => {}
    }
  ))
  t.after(() => overlayScope.stop())
  await overlayMounted()

  // 4) 挂载 ConfigurationGuideDialog 监听主窗口收到的 configuration-guide:requested
  const dialogSource = readSource('../src/domains/configurationGuide/ConfigurationGuideDialog.vue')
  const dialogBody = parse(dialogSource).descriptor.scriptSetup.content
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
  const dialogScope = effectScope()
  const openedGuides = []
  let onRequestedCb = null
  let dialogMounted

  dialogScope.run(() => vm.runInNewContext(
    `${dialogBody}\n;({openOverlayCorrectionGuide})`,
    {
      computed,
      defineAsyncComponent: () => ({}),
      onMounted: (cb) => { dialogMounted = cb },
      onUnmounted: () => {},
      watch,
      Check: {},
      useConfigurationGuideStore: () => ({
        visible: false,
        busy: false,
        displayIssues: [],
        issues: [],
        focusedIssueId: '',
        totalCount: 0,
        completedCount: 0,
        open: (payload) => openedGuides.push(payload),
        cancel: async () => {},
        markIssueConfigured: () => {},
        refresh: () => {}
      }),
      electronApi: {
        configurationGuide: {
          onRequested: (cb) => { onRequestedCb = cb; return () => {} },
          returnToOverlay: async () => returnToOverlayHandler({ sender: mainWin.webContents })
        }
      },
      useSettingsStore: () => ({
        itemPosition: {},
        inventory: {},
        currencyPositions: {},
        stashTabSelection: { enabled: true, names: { currency: '通货' } }
      }),
      usePresetStore: () => ({
        mapRollingKind: 'atlas',
        currentItemPreset: null,
        currentMapPreset: null,
        currentHeistPreset: null
      }),
      usePoeAccountStore: () => ({
        status: { authenticated: true, accountName: 'tester' },
        settings: { league: 'S30' }
      }),
      getActiveMapRollingConfig: () => null,
      getActiveServerContext: () => ({ id: 'cn' }),
      collectCraftingConfigurationIssues: () => ({ ok: true, issues: [] }),
      collectMapConfigurationIssues: () => ({ ok: true, issues: [] }),
      suspectedCurrencyIssue,
      suspectedInventoryGridIssue,
      suspectedStashTabIssue,
      CONFIGURATION_ACTIONS,
      CONFIGURATION_MODULES
    }
  ))
  t.after(() => dialogScope.stop())
  dialogMounted()

  // 触发地图制作 stash-tab-selection-failed（target-not-found）
  const stashFailEvent = {
    event: 'stash-tab-selection-failed',
    mode: 'map',
    termination: 'abnormal',
    code: 'target-not-found',
    failureCode: 'target-not-found',
    configurationIssueId: 'stash-tab.currency',
    reason: '未找到通货仓库页；请确认已返回根目录且名称映射正确'
  }
  overlayEvents.output({ type: 'stdout', data: `EVENT ${JSON.stringify(stashFailEvent)}\n` })
  await overlayEvents.stop({
    mode: 'map',
    termination: 'abnormal',
    errorCode: 'target-not-found',
    failureCode: 'target-not-found',
    configurationIssueId: 'stash-tab.currency',
    error: stashFailEvent.reason
  })
  await nextTick()

  assert.equal(overlayState.failureDetail.value?.configurationIssueId, 'stash-tab.currency')
  assert.equal(overlayState.canRelocate.value, true)

  // 点击浮窗「检查仓库页设置」按钮
  await overlayState.handleRelocate()
  assert.equal(overlayWin.hidden, true, 'IPC 放行后应隐藏浮窗')
  assert.equal(overlayState.stopReason.value, stashFailEvent.reason, '不应被 GUIDE_REQUEST_REJECTED 覆盖')

  const requestedMsgs = mainWin.sent.filter((item) => item.channel === 'configuration-guide:requested')
  assert.equal(requestedMsgs.length, 1, '应向主窗口下发 1 次 configuration-guide:requested')
  assert.equal(requestedMsgs[0].payload.focusIssueId, 'stash-tab.currency')
  assert.equal(requestedMsgs[0].payload.failureCode, 'TARGET_NOT_FOUND')

  // 主窗口 ConfigurationGuideDialog 收到事件后弹出通货仓库页纠偏引导
  onRequestedCb(requestedMsgs[0].payload)
  assert.equal(openedGuides.length, 1, 'ConfigurationGuideDialog 必须打开 stash-tab.currency 引导而非丢弃')
  assert.equal(openedGuides[0].title, '检查通货仓库页识别设置')
  assert.equal(openedGuides[0].focusIssueId, 'stash-tab.currency')
  assert.equal(openedGuides[0].forcedIssues.length, 1)
  assert.equal(openedGuides[0].forcedIssues[0].id, 'stash-tab.currency')
  assert.equal(openedGuides[0].forcedIssues[0].editorId, 'stash-tab.currency')
  assert.equal(openedGuides[0].forcedIssues[0].state, 'suspect')
  assert.match(openedGuides[0].forcedIssues[0].message, /未找到通货仓库页/)

  // 引导完成/取消返回浮窗
  const retRes = await openedGuides[0].execute()
  assert.equal(retRes.success, true)
  assert.equal(overlayWin.shown, true)
})

test('useDashboard moduleDiagnosticReason 与 diagnostics 去重：items 错误态不再派生 unknown_failure 噪音', async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const [{ moduleDiagnosticReason }, { useScriptStore }] = await Promise.all([
    vite.ssrLoadModule('/src/domains/dashboard/useDashboard.js'),
    vite.ssrLoadModule('/src/stores/script.js')
  ])

  assert.equal(moduleDiagnosticReason({ id: 'items', state: 'attention' }), 'invalid_configuration')
  assert.equal(moduleDiagnosticReason({ id: 'items', state: 'error' }), 'process_exit')
  assert.equal(moduleDiagnosticReason({ id: 'map', state: 'error' }), 'process_exit')
  assert.equal(
    moduleDiagnosticReason({ id: 'items', state: 'error' }, { scriptErrorReasonCode: 'foreground_lost' }),
    'foreground_lost'
  )
  assert.equal(moduleDiagnosticReason({ id: 'items', state: 'ready' }), null)

  setActivePinia(createPinia())
  const scriptStore = useScriptStore()
  scriptStore.applyStatus({ status: 'error', mode: 'items', error: '通货位置错误' })
  assert.equal(scriptStore.lastErrorReasonCode, 'process_exit')

  const snapshot = createDiagnosticsSnapshot({
    tier: 'basic',
    appVersion: '2.6.4',
    modules: [
      { id: 'items', state: 'error', reasonCode: moduleDiagnosticReason({ id: 'items', state: 'error' }, { scriptErrorReasonCode: scriptStore.lastErrorReasonCode }) }
    ],
    recentEvents: [
      {
        timestamp: '2026-12-22T06:27:49.786Z',
        sessionId: '11111111-1111-4111-8111-111111111111',
        appVersion: '2.6.4',
        area: 'items',
        operation: 'script_runtime',
        outcome: 'failed',
        reasonCode: 'process_exit',
        stageCode: 'runtime',
        repeatCount: 1
      }
    ]
  })

  const itemsFindings = snapshot.findings.filter((item) => item.area === 'items')
  assert.equal(itemsFindings.length, 1)
  assert.equal(itemsFindings[0].reasonCode, 'process_exit')
  assert.equal(itemsFindings[0].confidence, 'direct')
  assert.equal(snapshot.findings.some((item) => item.reasonCode === 'unknown_failure'), false)
})

test('Item 742 端到端：python.js + ErrorDiagnosticsReporter 对通货耗尽与空槽 0 上报，真实剪贴板锁死精准单次上报且不误导重定位', async (t) => {
  // 1) 空槽预检失败（CURRENCY_NOT_FOUND + configurationIssueId）：IPC 透传结构化 code/errorCode/failureCode 且 0 遥测上报
  const emptyReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.1',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => emptyReporter.stop())
  const emptyHarness = createPythonIpcHarness(t, { errorDiagnostics: emptyReporter, wrapIpcDiagnostics: true })
  const emptyPending = emptyHarness.handlers.get('generate-and-execute-script')(
    { sender: emptyHarness.overlayWin.webContents },
    buildItemRequest()
  )
  const emptyChild = await emptyHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  emptyChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'currency-preflight-failed',
    mode: 'items',
    craftingKind: 'general',
    termination: 'abnormal',
    currency: 'alteration',
    expected: '改造石',
    actual: '未检测到物品',
    position: { x: 100, y: 200 },
    code: 'CURRENCY_NOT_FOUND',
    failureCode: 'CURRENCY_NOT_FOUND',
    configurationIssueId: 'currency.alteration',
    reason: '改造石位置未检测到物品（可能已用完或未切到通货仓库页）'
  })}\n`, 'utf8'))
  const emptyRes = await emptyPending
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(emptyRes.success, false)
  assert.equal(emptyRes.code, 'CURRENCY_NOT_FOUND')
  assert.equal(emptyRes.errorCode, 'CURRENCY_NOT_FOUND')
  assert.equal(emptyRes.failureCode, 'CURRENCY_NOT_FOUND')
  assert.equal(emptyRes.configurationIssueId, 'currency.alteration')
  assert.equal(emptyReporter.runtimeErrorPending.size, 0, '改造石空槽预检失败不得误报为 IPC_FAILED 或运行期故障')

  // 2) 真实剪贴板锁死（CLIPBOARD_LOCKED，无 configurationIssueId）：精准上报 1 次、不双报、且不误导重新定位坐标
  const lockedReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.1',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => lockedReporter.stop())
  const lockedHarness = createPythonIpcHarness(t, { errorDiagnostics: lockedReporter, wrapIpcDiagnostics: true })
  const lockedPending = lockedHarness.handlers.get('generate-and-execute-script')(
    { sender: lockedHarness.overlayWin.webContents },
    buildItemRequest()
  )
  const lockedChild = await lockedHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  lockedChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'currency-preflight-failed',
    mode: 'items',
    craftingKind: 'general',
    termination: 'abnormal',
    currency: 'alteration',
    expected: '改造石',
    actual: '剪贴板被占用',
    position: { x: 100, y: 200 },
    code: 'CLIPBOARD_LOCKED',
    failureCode: 'CLIPBOARD_LOCKED',
    reason: '系统剪贴板持续被其他软件占用，无法验证改造石位置，请暂时关闭剪贴板同步/历史工具后重试'
  })}\n`, 'utf8'))
  const lockedRes = await lockedPending
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(lockedRes.success, false)
  assert.equal(lockedRes.code, 'CLIPBOARD_LOCKED')
  assert.equal(lockedRes.errorCode, 'CLIPBOARD_LOCKED')
  assert.equal(lockedRes.failureCode, 'CLIPBOARD_LOCKED')
  assert.equal(lockedRes.configurationIssueId, undefined)
  assert.equal(lockedRes.telemetryReported, true)
  assert.equal(lockedReporter.runtimeErrorPending.size, 1, '真实剪贴板锁死必须且只能上报 1 次')
  const [lockedEntry] = [...lockedReporter.runtimeErrorPending.values()]
  assert.equal(lockedEntry.item.errorCode, 'CLIPBOARD_LOCKED')
  assert.equal(lockedEntry.item.stage, 'currency-preflight-failed')
  assert.deepEqual(
    configurationIssuesFromFailure({
      moduleId: 'items',
      actionId: 'start',
      failureCode: 'CLIPBOARD_LOCKED',
      configurationIssueId: 'currency.alteration',
      message: lockedRes.error
    }),
    [],
    'CLIPBOARD_LOCKED 属于系统临时故障，纵深防御不得映射为可重定位配置问题'
  )

  // 3) 运行期通货耗尽停机（crafting-runtime-stopped + CURRENCY_DEPLETED）：0 遥测上报
  const depletedReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.1',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => depletedReporter.stop())
  const depletedHarness = createPythonIpcHarness(t, { errorDiagnostics: depletedReporter, wrapIpcDiagnostics: true })
  const startPending = depletedHarness.handlers.get('generate-and-execute-script')(
    { sender: depletedHarness.overlayWin.webContents },
    buildItemRequest()
  )
  const runChild = await depletedHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  runChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-startup-succeeded',
    mode: 'items',
    craftingKind: 'general'
  })}\n`, 'utf8'))
  const startRes = await startPending
  assert.equal(startRes.success, true)

  runChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-runtime-stopped',
    mode: 'items',
    craftingKind: 'general',
    termination: 'abnormal',
    code: 'CURRENCY_DEPLETED',
    reason: '改造石已用完，已自动停止制作'
  })}\n`, 'utf8'))
  runChild.exitCode = 2
  runChild.emit('close', 2)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(depletedReporter.runtimeErrorPending.size, 0, 'CURRENCY_DEPLETED 正常自动停机不得上报为运行期报错')

  // 4) 洗图通货预检空槽/错位（CURRENCY_NOT_FOUND / CURRENCY_TYPE_MISMATCH）与手动停止后尾随 crafting-runtime-stopped：均 0 遥测上报
  const mapPreflightCases = [
    {
      currency: 'exalted',
      expected: '崇高石',
      actual: '未检测到物品',
      code: 'CURRENCY_NOT_FOUND',
      reason: '崇高石位置未检测到物品（可能已用完或未切到通货仓库页）'
    },
    {
      currency: 'alchemy',
      expected: '点金石',
      actual: '点金石碎片',
      code: 'CURRENCY_TYPE_MISMATCH',
      reason: '通货位置错误：需要点金石，实际检测到点金石碎片'
    },
    {
      currency: 'wisdom',
      expected: '知识卷轴',
      actual: '创伤之回忆',
      code: 'CURRENCY_TYPE_MISMATCH',
      reason: '通货位置错误：需要知识卷轴，实际检测到创伤之回忆'
    }
  ]

  for (const preflightCase of mapPreflightCases) {
    const mapPreflightReporter = new ErrorDiagnosticsReporter({
      appVersion: '2.13.1',
      runtimeMode: 'packaged',
      getServerMode: () => 'cn',
      debounceMs: 60_000
    })
    t.after(() => mapPreflightReporter.stop())
    const mapHarness = createPythonIpcHarness(t, { errorDiagnostics: mapPreflightReporter, wrapIpcDiagnostics: true })
    const mapPending = mapHarness.handlers.get('generate-and-execute-script')(
      { sender: mapHarness.overlayWin.webContents },
      buildMapRequest()
    )
    const mapChild = await mapHarness.childReady
    await new Promise((resolve) => setImmediate(resolve))
    mapChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
      event: 'currency-preflight-failed',
      mode: 'map',
      termination: 'abnormal',
      currency: preflightCase.currency,
      expected: preflightCase.expected,
      actual: preflightCase.actual,
      position: { x: 100, y: 200 },
      code: preflightCase.code,
      failureCode: preflightCase.code,
      configurationIssueId: `currency.${preflightCase.currency}`,
      reason: preflightCase.reason
    })}\n`, 'utf8'))
    mapChild.exitCode = 2
    mapChild.emit('close', 2)
    const mapRes = await mapPending
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(mapRes.success, false)
    assert.equal(mapRes.code, preflightCase.code)
    assert.equal(mapRes.errorCode, preflightCase.code)
    assert.equal(mapRes.failureCode, preflightCase.code)
    assert.equal(mapRes.configurationIssueId, `currency.${preflightCase.currency}`)
    assert.equal(mapPreflightReporter.runtimeErrorPending.size, 0, `${preflightCase.code} 预期通货预检提示不得上报 IPC_FAILED`)
  }

  // 5) 手动停止（crafting-manual-stopped）后若脚本收尾误吐 crafting-runtime-stopped，主进程不得覆盖为 abnormal 也不得上报遥测
  const manualStopReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.1',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => manualStopReporter.stop())
  const manualHarness = createPythonIpcHarness(t, { errorDiagnostics: manualStopReporter, wrapIpcDiagnostics: true })
  const manualStartPending = manualHarness.handlers.get('generate-and-execute-script')(
    { sender: manualHarness.overlayWin.webContents },
    buildMapRequest()
  )
  const manualChild = await manualHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  manualChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-startup-succeeded',
    mode: 'map'
  })}\n`, 'utf8'))
  const manualStartRes = await manualStartPending
  assert.equal(manualStartRes.success, true)

  manualChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-manual-stopped',
    mode: 'map',
    termination: 'manual',
    reason: '用户主动停止地图或海图洗练'
  })}\n`, 'utf8'))
  manualChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-runtime-stopped',
    mode: 'map',
    termination: 'abnormal',
    code: 'MAP_REREAD_FAILED',
    failureCode: 'MAP_REREAD_FAILED',
    reason: '使用混沌石失败'
  })}\n`, 'utf8'))
  manualChild.exitCode = 0
  manualChild.emit('close', 0)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(manualStopReporter.runtimeErrorPending.size, 0, '手动停止后的尾随 crafting-runtime-stopped 不得上报遥测')
  const stoppedEvents = manualHarness.overlayWin.sent.filter((entry) => entry.channel === 'script-stopped')
  assert.equal(stoppedEvents.length, 1, '手动停止后不应再重复发送异常 script-stopped')
  assert.equal(stoppedEvents[0].payload.termination, 'manual')

  // 6) 启动门禁完成前手动停止（crafting-manual-stopped 或 stop-script）与尾随 crafting-startup-failed / 非零退出竞态，
  //    绝不得被 on('close') 污染为 SCRIPT_EXIT_FAILED 并通过 ipc:generate-and-execute-script 误报遥测
  const startupManualReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.5',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => startupManualReporter.stop())
  const startupManualHarness = createPythonIpcHarness(t, { errorDiagnostics: startupManualReporter, wrapIpcDiagnostics: true })
  const startupManualPending = startupManualHarness.handlers.get('generate-and-execute-script')(
    { sender: startupManualHarness.overlayWin.webContents },
    buildItemRequest()
  )
  const startupManualChild = await startupManualHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  startupManualChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-manual-stopped',
    mode: 'items',
    termination: 'manual',
    reason: '用户主动停止制作'
  })}\nEVENT ${JSON.stringify({
    event: 'crafting-startup-failed',
    mode: 'items',
    termination: 'abnormal',
    code: 'ITEM_READ_FAILED',
    reason: '无法读取待制作物品：读取物品信息失败（多次重试后游戏仍未响应 Ctrl+C，请检查物品位置、窗口遮挡或通货是否粘滞）'
  })}\n`, 'utf8'))
  startupManualChild.exitCode = 2
  startupManualChild.emit('close', 2)
  const startupManualRes = await startupManualPending
  assert.equal(startupManualRes.success, false)
  assert.equal(startupManualRes.cancelled, true)
  assert.equal(startupManualRes.code, 'USER_STOPPED')
  assert.equal(startupManualRes.errorCode, 'USER_STOPPED')
  assert.equal(startupManualReporter.runtimeErrorPending.size, 0, '启动期手动停止后尾随 startup-failed + exitCode=2 不得误报 SCRIPT_EXIT_FAILED')
  const startupManualStopped = startupManualHarness.overlayWin.sent.filter((entry) => entry.channel === 'script-stopped')
  assert.equal(startupManualStopped.length, 1)
  assert.equal(startupManualStopped[0].payload.termination, 'manual')

  // 7) 启动门禁期间通过 stop-script 主动停止并竞态收到 crafting-startup-failed + exitCode=2，同样不得误报 SCRIPT_EXIT_FAILED
  const startupStopScriptReporter = new ErrorDiagnosticsReporter({
    appVersion: '2.13.5',
    runtimeMode: 'packaged',
    getServerMode: () => 'cn',
    debounceMs: 60_000
  })
  t.after(() => startupStopScriptReporter.stop())
  const startupStopHarness = createPythonIpcHarness(t, { errorDiagnostics: startupStopScriptReporter, wrapIpcDiagnostics: true })
  const startupStopPending = startupStopHarness.handlers.get('generate-and-execute-script')(
    { sender: startupStopHarness.overlayWin.webContents },
    buildItemRequest()
  )
  const startupStopChild = await startupStopHarness.childReady
  await new Promise((resolve) => setImmediate(resolve))
  const stopCallPending = startupStopHarness.handlers.get('stop-script')({ sender: startupStopHarness.overlayWin.webContents })
  startupStopChild.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({
    event: 'crafting-startup-failed',
    mode: 'items',
    termination: 'abnormal',
    code: 'ITEM_READ_FAILED',
    reason: '无法读取待制作物品：读取物品信息失败（多次重试后游戏仍未响应 Ctrl+C，请检查物品位置、窗口遮挡或通货是否粘滞）'
  })}\n`, 'utf8'))
  startupStopChild.exitCode = 2
  startupStopChild.emit('close', 2)
  await stopCallPending
  const startupStopRes = await startupStopPending
  assert.equal(startupStopRes.success, false)
  assert.equal(startupStopRes.cancelled, true)
  assert.equal(startupStopRes.code, 'USER_STOPPED')
  assert.equal(startupStopRes.errorCode, 'USER_STOPPED')
  assert.equal(startupStopScriptReporter.runtimeErrorPending.size, 0, 'stop-script 期间尾随 startup-failed + exitCode=2 不得误报 SCRIPT_EXIT_FAILED')
})
