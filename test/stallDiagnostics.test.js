import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { ErrorDiagnosticsReporter } from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { cleanEvidence, rendererFrames, stallReport } from '../electron/modules/telemetry/stallEvidence.js'
import { installStallMonitor } from '../electron/modules/telemetry/stallMonitor.js'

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
