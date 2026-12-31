import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter, once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { ErrorDiagnosticsReporter } from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { cleanEvidence, rendererFrames, stallReport } from '../electron/modules/telemetry/stallEvidence.js'
import {
  disposeStallMonitor,
  installStallMonitor,
  observeStallMenu,
  observeStallWindow,
  pauseStallMonitor,
  withStallMonitorPaused
} from '../electron/modules/telemetry/stallMonitor.js'

const example = { kind: 'RENDERER_STALL', at: Date.now(), ms: 4400, page: 'challenges' }

test('卡顿证据不接受自由文本、函数名、URL、路径或伪造的本地日志字段', () => {
  const frames = rendererFrames('at privateName (file:///C:/Users/alice/private.js:37:12)\nat https://example.com/token.js:1:1')
  assert.match(frames.join(','), /^[a-f0-9]{8}:37:12$/)
  const data = cleanEvidence({
    ...example, page: 'alice', frames: [...frames, 'privateName'], note: 'privateNote',
    times: { input: 13, token: 1234, paint: 'private' },
    map: { stage: 'private', rows: 10, count: 1, total: 1 }
  })
  assert.deepEqual(data.times, { input: 13 })
  assert.doesNotMatch(JSON.stringify(data), /alice|private|Users|token|example/)
  assert.equal(stallReport({ ...example, kind: 'user text' }), undefined)
  assert.equal(installStallMonitor({ reporter: { isEnabled: () => false } }), undefined)
})

test('连续重算与未确认的卡顿跨 Worker 重启保留，重复事件限频，过期记录不回放', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stall-test-'))
  const file = path.join(dir, 'journal')
  const spawn = () => new Worker(new URL('../electron/modules/telemetry/stallWorker.js', import.meta.url), { workerData: { file } })
  let worker
  t.after(async () => {
    await worker?.terminate()
    await rm(dir, { force: true, recursive: true })
  })
  await writeFile(file, JSON.stringify([{ ...example, at: Date.now() - 90000000 }]))
  worker = spawn()
  const at = Date.now()
  for (let i = 0; i < 5; i++) {
    worker.postMessage({ type: 'mapStart', at: at - 5000 + i * 1000, rows: 300 + i, stage: 'stash' })
    worker.postMessage({ type: 'mapEnd', at: at - 4000 + i * 1000 })
  }
  const first = once(worker, 'message')
  worker.postMessage({ type: 'event', data: example })
  worker.postMessage({ type: 'event', data: { ...example, at: Date.now() } })
  const [event] = await first
  assert.equal(event.replay, false)
  assert.match(stallReport(event.data).message, /map=stash rows=304 runs=5 sumMs=5000/)
  worker.postMessage({ type: 'event', data: { ...example, kind: 'BAG_START_SLOW' } })
  assert.equal((await once(worker, 'message'))[0].data.kind, 'BAG_START_SLOW')
  await worker.terminate()
  worker = spawn()
  const [replay] = await once(worker, 'message')
  assert.equal(replay.replay, true)
  assert.deepEqual(replay.data, event.data)
  worker.postMessage({ type: 'ack', at: replay.data.at })
  worker.postMessage({ type: 'event', data: { ...example, kind: 'BAG_DISPLAY_SLOW' } })
  while ((await once(worker, 'message'))[0].data.kind !== 'BAG_DISPLAY_SLOW') { /* drain replay */ }
  const pending = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(pending.map(x => x.kind), ['BAG_START_SLOW', 'BAG_DISPLAY_SLOW'])
})

test('仅 HTTP 成功后确认本地证据，离线重试和 24 小时去重沿用异常通道', async t => {
  let status = 503
  let receipts = 0
  const reporter = new ErrorDiagnosticsReporter({
    runtimeMode: 'packaged',
    config: { baseUrl: 'http://127.0.0.1:44317', allowLoopbackHttp: true },
    auth: { getSession: async () => ({ accessToken: 'test' }) },
    fetchImpl: async () => ({ status })
  })
  t.after(() => reporter.stop())
  const report = stallReport(example, true)
  await reporter.recordRuntimeError({ ...report, onDelivered: () => receipts++ })
  await reporter.flush()
  assert.equal(receipts, 0)
  status = 200
  await reporter.flush()
  assert.equal(receipts, 1)
  assert.equal((await reporter.recordRuntimeError(report)).reason, 'deduplicated')
})

test('installStallMonitor：锁屏/托盘原生菜单/窗口拖拽模态事件与提前退出清理均安全暂停或停止监控且完整解绑', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stall-monitor-lifecycle-'))
  t.after(async () => {
    disposeStallMonitor()
    await rm(dir, { force: true, recursive: true })
  })

  const appEmitter = new EventEmitter()
  const fakeApp = Object.assign(appEmitter, {
    getPath: () => dir,
    getAppPath: () => dir
  })
  const powerMonitor = new EventEmitter()
  const recorded = []
  const reporter = {
    isEnabled: () => true,
    recordRuntimeError: async payload => {
      recorded.push(payload)
      return { queued: true }
    }
  }

  const dispose = installStallMonitor({
    app: fakeApp,
    powerMonitor,
    reporter,
    isShuttingDown: () => false
  })
  assert.equal(typeof dispose, 'function')
  assert.equal(powerMonitor.listenerCount('suspend'), 1)
  assert.equal(powerMonitor.listenerCount('resume'), 1)
  assert.equal(powerMonitor.listenerCount('lock-screen'), 1)
  assert.equal(powerMonitor.listenerCount('unlock-screen'), 1)
  assert.equal(powerMonitor.listenerCount('shutdown'), 1)

  const menu = new EventEmitter()
  const unwatchMenu = observeStallMenu(menu)
  assert.equal(menu.listenerCount('menu-will-show'), 1)
  assert.equal(menu.listenerCount('menu-will-close'), 1)
  menu.emit('menu-will-show')
  menu.emit('menu-will-close')

  const win = new EventEmitter()
  const contents = new EventEmitter()
  contents.ipc = new EventEmitter()
  contents.session = { webRequest: { onHeadersReceived() {} } }
  contents.id = 1
  contents.isDestroyed = () => false
  contents.send = () => {}
  win.webContents = contents
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.isMinimized = () => false
  observeStallWindow(win, false)
  assert.equal(win.listenerCount('will-move'), 1)
  assert.equal(win.listenerCount('moved'), 1)
  assert.equal(win.listenerCount('will-resize'), 1)
  assert.equal(win.listenerCount('resized'), 1)
  win.emit('will-move')
  win.emit('moved')

  powerMonitor.emit('lock-screen')
  powerMonitor.emit('unlock-screen')

  // 托盘菜单销毁与 disposeStallMonitor 均应清理全部监听器，且不残留未确认误报
  unwatchMenu()
  assert.equal(menu.listenerCount('menu-will-show'), 0)
  assert.equal(menu.listenerCount('menu-will-close'), 0)

  disposeStallMonitor()
  assert.equal(powerMonitor.listenerCount('suspend'), 0)
  assert.equal(powerMonitor.listenerCount('resume'), 0)
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0)
  assert.equal(powerMonitor.listenerCount('unlock-screen'), 0)
  assert.equal(powerMonitor.listenerCount('shutdown'), 0)
  assert.deepEqual(recorded, [])
})

test('withStallMonitorPaused / pauseStallMonitor：支持嵌套模态对话框暂停、异常必释放且全仓 showOpenDialog/showSaveDialog 均已接入守卫', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stall-modal-pause-'))
  t.after(async () => {
    disposeStallMonitor()
    await rm(dir, { force: true, recursive: true })
  })

  // 未安装 monitor 时调用应安全透传结果与异常
  assert.equal(await withStallMonitorPaused('native-dialog', async () => 'uninstalled-ok'), 'uninstalled-ok')
  await assert.rejects(() => withStallMonitorPaused('native-dialog', async () => { throw new Error('boom') }), /boom/)

  const appEmitter = new EventEmitter()
  const fakeApp = Object.assign(appEmitter, { getPath: () => dir, getAppPath: () => dir })
  const powerMonitor = new EventEmitter()
  const reporter = { isEnabled: () => true, recordRuntimeError: async () => ({ queued: true }) }
  installStallMonitor({ app: fakeApp, powerMonitor, reporter, isShuttingDown: () => false })

  // 嵌套并发暂停与幂等释放不应抛错
  const releaseOuter = pauseStallMonitor('native-dialog')
  const innerValue = await withStallMonitorPaused('native-dialog', async () => {
    const releaseNested = pauseStallMonitor('native-dialog')
    releaseNested()
    releaseNested()
    return 42
  })
  assert.equal(innerValue, 42)
  await assert.rejects(
    () => withStallMonitorPaused('native-dialog', async () => { throw new Error('dialog-failed') }),
    /dialog-failed/
  )
  releaseOuter()
  releaseOuter()

  // 核验全仓关键原生文件/目录模态对话框均经过 withStallMonitorPaused 包裹
  const guardedFiles = [
    'electron/modules/ipc/localization.js',
    'electron/modules/ipc/pobLauncher.js',
    'electron/modules/ipc/configTransfer.js',
    'electron/modules/ipc/feedback.js',
    'electron/modules/ipc/mapTracker.js',
    'electron/modules/ipc/window.js',
    'electron/modules/ipc/system.js',
    'electron/bootstrap/createServices.js'
  ]
  for (const rel of guardedFiles) {
    const source = await readFile(path.resolve(rel), 'utf8')
    const lines = source.split(/\r?\n/)
    for (const line of lines) {
      if (/dialog\.show(?:Open|Save|Message)Dialog/.test(line)) {
        assert.match(line, /withStallMonitorPaused/, `${rel} 存在未接入 stallMonitor 暂停守卫的原生对话框调用：${line.trim()}`)
      }
    }
  }
})
