import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'vite'
import { createPinia, setActivePinia } from 'pinia'
import { CHAOS_ERROR_CODES } from '../electron/modules/chaosRecipe/errors.js'
import {
  DEFAULT_COPY_HOLD_MS,
  RETRY_COPY_HOLD_MS,
  WindowsClipboardInputHelper,
  captureFreshClipboardText,
  isClipboardCaptureSentinel
} from '../electron/modules/priceCheck/clipboardCapture.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'

const SAMPLE_SENTINEL = '__poe_price_check_1323cff3-43fd-4fc6-8a61-21318e437aa3__'
const SAMPLE_CHAOS_ITEM = '物品类别: 通货\n稀 有 度: 普通\n混沌石\n--------'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('isClipboardCaptureSentinel 仅匹配内部查价剪贴板哨兵文本', () => {
  assert.equal(isClipboardCaptureSentinel(SAMPLE_SENTINEL), true)
  assert.equal(isClipboardCaptureSentinel(`  ${SAMPLE_SENTINEL.toUpperCase()} \n`), true)
  assert.equal(isClipboardCaptureSentinel(''), false)
  assert.equal(isClipboardCaptureSentinel(null), false)
  assert.equal(isClipboardCaptureSentinel(SAMPLE_CHAOS_ITEM), false)
  assert.equal(isClipboardCaptureSentinel(`${SAMPLE_SENTINEL}\n额外正文`), false)
})

test('captureFreshClipboardText 并发双触发时取消旧捕获，不把新哨兵当物品返回并保留最外层原剪贴板', async () => {
  let clipboardValue = '用户原剪贴板'
  const clipboard = {
    readText: () => clipboardValue,
    writeText: (next) => { clipboardValue = next }
  }
  const firstSend = deferred()
  const secondSend = deferred()
  let copyCall = 0

  const first = captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 200,
    sendCopy: async () => {
      copyCall += 1
      return firstSend.promise
    }
  })

  assert.equal(isClipboardCaptureSentinel(clipboardValue), true)
  const firstSentinel = clipboardValue

  const second = captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 200,
    sendCopy: async () => {
      copyCall += 1
      await secondSend.promise
      clipboardValue = SAMPLE_CHAOS_ITEM
    }
  })

  assert.equal(isClipboardCaptureSentinel(clipboardValue), true)
  assert.notEqual(clipboardValue, firstSentinel)

  firstSend.resolve()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(isClipboardCaptureSentinel(clipboardValue), true, '旧捕获被取消时不得提前改写新捕获的剪贴板')

  secondSend.resolve()
  const captured = await second
  assert.equal(captured, SAMPLE_CHAOS_ITEM)
  assert.equal(copyCall, 2)
  assert.equal(clipboardValue, '用户原剪贴板')
})

test('captureFreshClipboardText 并发三连触发在成功与超时路径下均不逃逸哨兵也不污染剪贴板', async () => {
  let clipboardValue = '最外层文本'
  const clipboard = {
    readText: () => clipboardValue,
    writeText: (next) => { clipboardValue = next }
  }
  const sends = [deferred(), deferred(), deferred()]
  let index = 0

  const startCapture = (timeoutMs = 200, onFinish = null) => captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs,
    sendCopy: async () => {
      const current = index++
      await sends[current].promise
      if (onFinish) onFinish()
    }
  })

  const first = startCapture(200)
  const second = startCapture(200)
  const third = startCapture(200, () => { clipboardValue = SAMPLE_CHAOS_ITEM })

  sends[0].resolve()
  sends[1].resolve()
  await assert.rejects(first, { name: 'AbortError' })
  await assert.rejects(second, { name: 'AbortError' })

  sends[2].resolve()
  const result = await third
  assert.equal(result, SAMPLE_CHAOS_ITEM)
  assert.equal(clipboardValue, '最外层文本')

  // 三连触发全部未捕获到物品时，也不得将前次哨兵写回剪贴板或误返哨兵
  const timeoutSends = [deferred(), deferred(), deferred()]
  let timeoutIndex = 0
  const startTimeoutCapture = () => captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 20,
    sendCopy: async () => {
      const current = timeoutIndex++
      await timeoutSends[current].promise
    }
  })

  const t1 = startTimeoutCapture()
  const t2 = startTimeoutCapture()
  const t3 = startTimeoutCapture()
  timeoutSends.forEach((gate) => gate.resolve())

  await assert.rejects(t1, { name: 'AbortError' })
  await assert.rejects(t2, { name: 'AbortError' })
  await assert.rejects(t3, /没有从游戏捕获到物品/)
  assert.equal(clipboardValue, '最外层文本')
  assert.equal(isClipboardCaptureSentinel(clipboardValue), false)
})

test('captureFreshClipboardText 忽略轮询期间出现的其他哨兵且不将残留哨兵写回剪贴板', async () => {
  let clipboardValue = SAMPLE_SENTINEL
  const clipboard = {
    readText: () => clipboardValue,
    writeText: (next) => { clipboardValue = next }
  }

  await assert.rejects(captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 25,
    sendCopy: async () => {
      clipboardValue = '__poe_price_check_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee__'
    }
  }), /没有从游戏捕获到物品/)
  assert.equal(isClipboardCaptureSentinel(clipboardValue), false)
})

test('beginHotkeyCapture 在进行中及短防抖窗内抑制连发且不打断首次查价', async () => {
  const { catalog, status } = await loadTradeCatalog()
  let now = 1000
  let captureCalls = 0
  let activeGate = deferred()
  const states = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    now: () => now,
    captureClipboard: () => {
      captureCalls += 1
      return activeGate.promise
    },
    overlay: {
      captureHotkeyCursor: () => ({ x: 100, y: 100 }),
      create: (snapshot) => states.push(structuredClone(snapshot))
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季', shortcut: 'Ctrl+D' })

  // 场景 A：第 1 次热键发起捕获后尚未结束，30ms/60ms 连发均被抑制
  assert.equal(service.beginHotkeyCapture(), true)
  const firstRun = service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })

  now += 30
  assert.equal(service.beginHotkeyCapture(), true)
  const secondRun = service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })

  now += 30
  assert.equal(service.beginHotkeyCapture(), true)
  const thirdRun = service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })

  assert.equal(captureCalls, 1, '进行中连发快捷键不得重复调用 captureClipboard')
  await assert.rejects(secondRun, { name: 'AbortError' })
  await assert.rejects(thirdRun, { name: 'AbortError' })

  activeGate.resolve(SAMPLE_CHAOS_ITEM)
  await firstRun
  assert.equal(states.at(-1)?.status, 'ready-to-query')
  assert.equal(service.getErrorLog().count, 0)

  // 场景 B：刚完成捕获但仍在 150ms 短防抖窗内，同样抑制连发
  now += 40 // 距首次触发共 100ms < 150ms
  assert.equal(service.beginHotkeyCapture(), true)
  assert.equal(captureCalls, 1, '短防抖窗内不应再次触发 captureClipboard')
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { name: 'AbortError' }
  )

  // 超过 150ms 防抖窗后，恢复正常新一轮捕获
  now += 100 // 距首次触发共 200ms >= 150ms
  activeGate = deferred()
  assert.equal(service.beginHotkeyCapture(), true)
  assert.equal(captureCalls, 2)
  const nextRun = service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })
  activeGate.resolve(SAMPLE_CHAOS_ITEM)
  await nextRun
  assert.equal(service.getErrorLog().count, 0)
})

test('captureAndCheck / parse / check 入口兜底拦截哨兵文本且不写入 errorLog', async () => {
  const { catalog, status } = await loadTradeCatalog()
  const overlays = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => SAMPLE_SENTINEL,
    overlay: {
      create: (snapshot) => overlays.push(structuredClone(snapshot))
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季' })
  await new Promise((resolve) => setImmediate(resolve))

  assert.throws(
    () => service.parse(SAMPLE_SENTINEL),
    (error) => error?.code === CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY && /没有从游戏捕获到物品/.test(error.message)
  )
  assert.equal(service.getErrorLog().count, 0)

  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    (error) => error?.code === CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY && /没有从游戏捕获到物品/.test(error.message)
  )
  assert.equal(service.getErrorLog().count, 0, '捕获到哨兵文本时不得记入 errorLog')
  assert.equal(overlays.at(-1)?.status, 'error')
  assert.equal(overlays.at(-1)?.errorEntryId, '')

  await assert.rejects(
    service.check({ text: SAMPLE_SENTINEL, league: 'S31赛季', queryImmediately: false }),
    (error) => error?.code === CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY && /没有从游戏捕获到物品/.test(error.message)
  )
  assert.equal(service.getErrorLog().count, 0, '直接传入哨兵文本到 check 时不得按 parse 错误记入 errorLog')
  assert.equal(overlays.at(-1)?.errorEntryId, '')
})

test('priceCheck store 遇到 CANCELED 时不上报 request_failed 诊断事件', async (t) => {
  const previousStorage = globalThis.localStorage
  const storage = new Map([['priceCheckSettings', JSON.stringify({ enabled: true })]])
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  }
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  t.after(async () => {
    await server.close()
    globalThis.localStorage = previousStorage
  })

  const { electronApi } = await server.ssrLoadModule('/src/api/electron.js')
  const { usePriceCheckStore } = await server.ssrLoadModule('/src/stores/priceCheck.js')
  const { useFeatureModulesStore } = await server.ssrLoadModule('/src/stores/featureModules.js')
  setActivePinia(createPinia())
  useFeatureModulesStore().enable('price-check')

  const store = usePriceCheckStore()
  store.status = { enabled: true }

  const diagnosticEvents = []
  electronApi.system.recordDiagnosticEvent = async (event) => {
    diagnosticEvents.push(event)
    return { recorded: true }
  }
  electronApi.priceCheck.getErrorLog = async () => ({
    success: true,
    data: { startedAt: '', appVersion: '', server: '', count: 0, entries: [] }
  })

  electronApi.priceCheck.capture = async () => ({
    success: false,
    error: { code: 'CANCELED', message: '查价已取消', details: {} }
  })
  await assert.rejects(
    store.checkHoveredItem({ configurationGuideBypass: true }),
    (error) => error?.code === 'CANCELED'
  )
  assert.equal(diagnosticEvents.length, 0, 'CANCELED 不应上报 request_failed 诊断失败')
  assert.equal(store.error, '')
  assert.equal(store.failure, null)

  electronApi.priceCheck.capture = async () => ({
    success: false,
    error: { code: 'NETWORK_ERROR', message: '网络异常', details: {} }
  })
  await assert.rejects(
    store.checkHoveredItem({ configurationGuideBypass: true }),
    (error) => error?.code === 'NETWORK_ERROR'
  )
  assert.equal(diagnosticEvents.length, 1)
  assert.equal(diagnosticEvents[0].reasonCode, 'request_failed')
  assert.equal(store.error, '网络异常')
})

test('captureFreshClipboardText 超时抛 CLIPBOARD_CAPTURE_EMPTY，记录脱敏明细且不泄露剪贴板原文，重试提升按键保持时长', async () => {
  const secretClipboard = '绝密用户剪贴板原文-SECRET-TOKEN-999'
  let value = secretClipboard
  const clipboard = {
    readText: () => value,
    writeText: (next) => { value = next }
  }
  const attempts = []

  let caught = null
  try {
    await captureFreshClipboardText({
      clipboard,
      pollMs: 2,
      timeoutMs: 35,
      retryCopyAfterMs: 10,
      sendCopy: async (meta) => {
        attempts.push(meta)
        return { channel: 'local-resident' }
      }
    })
  } catch (error) {
    caught = error
  }

  assert.ok(caught, '超时应抛出异常')
  assert.equal(caught.code, CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY)
  assert.equal(caught.message, '没有从游戏捕获到物品，请确认鼠标正悬停在物品上')
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[0], { attempt: 1, retry: false, holdMs: DEFAULT_COPY_HOLD_MS })
  assert.deepEqual(attempts[1], { attempt: 2, retry: true, holdMs: RETRY_COPY_HOLD_MS })
  assert.equal(caught.details.retryCount, 1)
  assert.equal(caught.details.timeoutMs, 35)
  assert.equal(caught.details.clipboardState, 'sentinel')
  assert.equal(caught.details.copyChannel, 'local-resident')
  assert.ok(Number.isFinite(caught.details.elapsedMs) && caught.details.elapsedMs >= 0)
  assert.doesNotMatch(JSON.stringify(caught.details), /SECRET-TOKEN-999|绝密用户剪贴板原文/)
  assert.equal(value, secretClipboard, '超时后应恢复用户原剪贴板')

  // 超时时剪贴板为空串应标记 clipboardState='empty'
  value = ''
  let emptyErr = null
  try {
    await captureFreshClipboardText({
      clipboard,
      pollMs: 2,
      timeoutMs: 12,
      retryCopyAfterMs: 0,
      sendCopy: async () => {
        value = ''
        return { channel: 'elevated-resident' }
      }
    })
  } catch (error) {
    emptyErr = error
  }
  assert.equal(emptyErr?.code, CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY)
  assert.equal(emptyErr?.details?.clipboardState, 'empty')
  assert.equal(emptyErr?.details?.retryCount, 0)
  assert.equal(emptyErr?.details?.copyChannel, 'elevated-resident')
})

test('WindowsClipboardInputHelper.request 兼容旧无 holdMs 协议并在 copy 时透传可选 holdMs', async () => {
  const sentPayloads = []
  const helper = new WindowsClipboardInputHelper({
    platform: 'win32',
    spawnImpl: () => {
      const child = new EventEmitter()
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdin = {
        destroyed: false,
        write(chunk) {
          for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
            const payload = JSON.parse(line)
            if (payload.action === 'quit') return
            sentPayloads.push(payload)
            queueMicrotask(() => child.stdout.emit('data', `${JSON.stringify({ id: payload.id, ok: true, code: 0 })}\n`))
          }
        },
        end() { this.destroyed = true }
      }
      child.kill = () => { child.killed = true }
      return child
    }
  })

  await helper.request('python.exe', 'check')
  await helper.request('python.exe', 'copy')
  await helper.request('python.exe', 'copy', { holdMs: 16 })
  helper.dispose()

  assert.deepEqual(sentPayloads, [
    { id: 1, action: 'check' },
    { id: 2, action: 'copy' },
    { id: 3, action: 'copy', holdMs: 16 }
  ])
})

test('PriceCheckService 追踪连续 CLIPBOARD_CAPTURE_EMPTY 次数并在成功或其它错误后归零', async () => {
  const { catalog, status } = await loadTradeCatalog()
  const overlays = []
  let mode = 'empty'
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => {
      if (mode === 'empty') {
        const { ChaosRecipeError } = await import('../electron/modules/chaosRecipe/errors.js')
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY,
          '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
          { elapsedMs: 802, timeoutMs: 800, retryCount: 1, clipboardState: 'sentinel', copyChannel: 'local-resident' }
        )
      }
      if (mode === 'foreground') {
        const { ChaosRecipeError } = await import('../electron/modules/chaosRecipe/errors.js')
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', { exitCode: 23 })
      }
      return SAMPLE_CHAOS_ITEM
    },
    overlay: {
      create: (snapshot) => overlays.push(structuredClone(snapshot))
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季' })
  await new Promise((resolve) => setImmediate(resolve))

  // 第 1 次捕获为空：streak = 1
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY }
  )
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 1)
  assert.equal(overlays.at(-1)?.error?.details?.consecutiveCount, 1)

  // 第 2 次连续捕获为空：streak = 2
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY }
  )
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 2)
  assert.equal(overlays.at(-1)?.error?.details?.consecutiveCount, 2)

  // 捕获成功后归零，下一次再空重新从 1 开始
  mode = 'item'
  await service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 0)

  mode = 'empty'
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY }
  )
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 1)

  // 出现其他错误后归零，再遇捕获为空仍从 1 开始
  mode = 'foreground'
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND }
  )
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 0)

  mode = 'empty'
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY }
  )
  assert.equal(overlays.at(-1)?.consecutiveCaptureEmptyCount, 1)
})

test('WindowsClipboardInputHelper 透传前台校验失败最小脱敏诊断并拒绝敏感自由文本', async () => {
  const replies = [
    {
      code: 23,
      foregroundBranch: 'title_mismatch',
      foregroundWindowKind: 'helper_overlay',
      windowTitle: '绝密标题',
      processName: 'secret.exe',
      path: 'C:\\Users\\Alice\\secret.exe'
    },
    {
      code: 23,
      foregroundBranch: 'not_an_allowed_branch',
      foregroundWindowKind: 'C:\\Users\\Alice\\Window'
    }
  ]
  const helper = new WindowsClipboardInputHelper({
    platform: 'win32',
    spawnImpl: () => {
      const child = new EventEmitter()
      child.killed = false
      child.stdout = new EventEmitter()
      child.stdin = {
        destroyed: false,
        write(chunk) {
          for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
            const payload = JSON.parse(line)
            if (payload.action === 'quit') return
            const reply = replies.shift()
            queueMicrotask(() => child.stdout.emit('data', `${JSON.stringify({ id: payload.id, ok: false, ...reply })}\n`))
          }
        },
        end() { this.destroyed = true }
      }
      child.kill = () => { child.killed = true }
      return child
    }
  })

  let firstErr = null
  try {
    await helper.request('python.exe', 'copy', { stage: 'copy', channel: 'elevated-resident' })
  } catch (error) {
    firstErr = error
  }
  assert.equal(firstErr?.code, CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND)
  assert.deepEqual(firstErr?.details, {
    exitCode: 23,
    foregroundBranch: 'title_mismatch',
    foregroundStage: 'copy',
    foregroundWindowKind: 'helper_overlay',
    copyChannel: 'elevated-resident'
  })
  assert.doesNotMatch(JSON.stringify(firstErr?.details), /绝密标题|secret\.exe|Alice/)

  let secondErr = null
  try {
    await helper.request('python.exe', 'copy', { stage: 'copy_retry', channel: 'local-resident' })
  } catch (error) {
    secondErr = error
  }
  helper.dispose()
  assert.equal(secondErr?.code, CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND)
  assert.deepEqual(secondErr?.details, {
    exitCode: 23,
    foregroundBranch: 'unknown',
    foregroundStage: 'copy_retry',
    foregroundWindowKind: 'unknown',
    copyChannel: 'local-resident'
  })
})

test('captureFreshClipboardText 内部重试遇到 GAME_NOT_FOREGROUND 标记 copy_retry 且只计 1 次独立触发', async () => {
  const { ChaosRecipeError } = await import('../electron/modules/chaosRecipe/errors.js')
  const { catalog, status } = await loadTradeCatalog()
  const overlays = []
  let value = 'orig'
  const clipboard = { readText: () => value, writeText: (next) => { value = next } }

  let copyAttempts = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    captureClipboard: () => captureFreshClipboardText({
      clipboard,
      pollMs: 2,
      timeoutMs: 1000,
      retryCopyAfterMs: 10,
      sendCopy: async (meta) => {
        copyAttempts += 1
        if (meta.retry) {
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', {
            exitCode: 23,
            foregroundBranch: 'title_mismatch',
            foregroundWindowKind: 'other'
          })
        }
        return { channel: 'local-resident' }
      }
    }),
    overlay: {
      create: (snapshot) => overlays.push(structuredClone(snapshot)),
      update: (snapshot) => overlays.push(structuredClone(snapshot))
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季' })
  await new Promise((resolve) => setImmediate(resolve))

  // 第 1 次独立触发：内部执行了 2 次 sendCopy，但仅应记为 1 次独立触发，且首次即写入诊断记录
  let err1 = null
  try {
    await service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })
  } catch (error) {
    err1 = error
  }
  assert.equal(copyAttempts, 2)
  assert.equal(err1?.code, CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND)
  assert.equal(err1?.details?.foregroundStage, 'copy_retry')
  assert.equal(err1?.details?.foregroundBranch, 'title_mismatch')
  assert.equal(err1?.details?.foregroundWindowKind, 'other')
  assert.equal(overlays.at(-1)?.errorFeedbackCount, 1)
  assert.equal(service.getErrorLog().count, 1)
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 1)
  assert.equal(service.getStatus().lastForegroundFailure?.foregroundStage, 'copy_retry')
  assert.equal(service.getStatus().lastForegroundFailure?.foregroundBranch, 'title_mismatch')
  assert.equal(service.getStatus().lastForegroundFailure?.foregroundWindowKind, 'other')

  // 重绘（updateOverlay）与 clear() 不重复计数、不丢计数
  service.updateOverlay({ catalog: status })
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 1)
  service.clear()
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 1)

  // 第 2 次独立触发：计数升至 2
  await assert.rejects(
    service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }),
    { code: CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND }
  )
  assert.equal(overlays.at(-1)?.errorFeedbackCount, 2)
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 2)
})

test('PriceCheckService 不同错误码隔离计数且浮窗销毁重建不重复计数也不丢计数', async () => {
  const { ChaosRecipeError } = await import('../electron/modules/chaosRecipe/errors.js')
  const { catalog, status } = await loadTradeCatalog()
  let currentOverlaySnapshot = null
  let overlayInstanceId = 1
  const overlays = []
  let mode = 'fg'

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { clearCache() {} },
    catalog,
    catalogStatus: status,
    captureClipboard: async () => {
      if (mode === 'fg') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', {
          exitCode: 23,
          foregroundBranch: 'title_mismatch',
          foregroundStage: 'copy',
          foregroundWindowKind: 'helper_overlay'
        })
      }
      if (mode === 'empty') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY, '没有从游戏捕获到物品，请确认鼠标正悬停在物品上', {
          elapsedMs: 800,
          timeoutMs: 800,
          retryCount: 1,
          clipboardState: 'sentinel'
        })
      }
      if (mode === 'net') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '连接国服交易接口超时，请稍后重试', { timeout: true })
      }
      return SAMPLE_CHAOS_ITEM
    },
    overlay: {
      create: (snapshot) => {
        currentOverlaySnapshot = structuredClone(snapshot)
        overlays.push({ instanceId: overlayInstanceId, snapshot: structuredClone(snapshot) })
      },
      update: (snapshot) => {
        currentOverlaySnapshot = { ...(currentOverlaySnapshot || {}), ...structuredClone(snapshot) }
        overlays.push({ instanceId: overlayInstanceId, snapshot: structuredClone(currentOverlaySnapshot) })
      },
      getState: () => (currentOverlaySnapshot ? structuredClone(currentOverlaySnapshot) : null),
      destroy: () => {
        currentOverlaySnapshot = null
        overlayInstanceId += 1
      }
    }
  })

  service.updateRuntime({ enabled: true, league: 'S31赛季' })
  await new Promise((resolve) => setImmediate(resolve))

  // 1. 不同错误各独立触发 1 次：彼此完全隔离，各自为 1
  mode = 'fg'
  await assert.rejects(service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }), { code: 'GAME_NOT_FOREGROUND' })
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 1)

  // 模拟浮窗渲染异常销毁重建（重绘同快照）：计数保持为 1，不增加也不归零
  const savedBeforeRebuild = service.overlay.getState()
  service.destroyOverlay()
  assert.equal(overlayInstanceId, 2)
  service.createOverlay(savedBeforeRebuild)
  assert.equal(overlays.at(-1).instanceId, 2)
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 1)
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 1)

  mode = 'empty'
  await assert.rejects(service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }), { code: 'CLIPBOARD_CAPTURE_EMPTY' })
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 1)

  mode = 'net'
  await assert.rejects(service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }), { code: 'NETWORK_ERROR' })
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 1)

  // 2. 中间即使有成功查价与再次浮窗重建，同运行内再次触发同一错误码仍从 1 升至 2
  mode = 'item'
  await service.captureAndCheck({ league: 'S31赛季', queryImmediately: false })
  service.destroyOverlay()

  mode = 'fg'
  await assert.rejects(service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }), { code: 'GAME_NOT_FOREGROUND' })
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 2)
  assert.equal(service.getErrorLog().errorFeedbackCounts.GAME_NOT_FOREGROUND, 2)
  assert.equal(service.getErrorLog().errorFeedbackCounts.CLIPBOARD_CAPTURE_EMPTY, 1)
  assert.equal(service.getErrorLog().errorFeedbackCounts.NETWORK_ERROR, 1)

  // 3. 再次触发 CLIPBOARD_CAPTURE_EMPTY：仅该错误码升至 2，NETWORK_ERROR 仍为 1
  mode = 'empty'
  await assert.rejects(service.captureAndCheck({ league: 'S31赛季', queryImmediately: false }), { code: 'CLIPBOARD_CAPTURE_EMPTY' })
  assert.equal(overlays.at(-1).snapshot.errorFeedbackCount, 2)
  assert.equal(service.getErrorLog().errorFeedbackCounts.CLIPBOARD_CAPTURE_EMPTY, 2)
  assert.equal(service.getErrorLog().errorFeedbackCounts.NETWORK_ERROR, 1)
})
