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
import { suspectedCurrencyIssue } from '../src/domains/configurationGuide/configurationIssues.js'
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

function createPythonIpcHarness(t) {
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
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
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
      startFileWatcher: () => {},
      stopFileWatcher: () => {}
    },
    { server: getServer('cn') }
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
