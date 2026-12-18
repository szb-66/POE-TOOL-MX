import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { OnboardingTelemetryService, OnboardingTelemetryStateStore } from '../electron/modules/onboardingTelemetry/service.js'
import { detectionFeature, probeGameDetection } from '../electron/modules/onboardingTelemetry/gameDetection.js'
import { configureElevatedAutomation } from '../electron/modules/elevatedAutomation/index.js'
import { WindowActivationService } from '../electron/modules/window/activation.js'
import { pythonPath } from './helpers/python.js'

const timestamp = '2026-12-18T04:00:00.000Z'
function harness(options = {}) {
  const requests = []
  const service = new OnboardingTelemetryService({
    runtimeMode: 'packaged', clientVersion: '2.6.1', now: () => Date.parse(timestamp),
    auth: { getSession: async () => ({ accessToken: 'fixture' }) },
    detectionProbe: async () => ({ process_match: 'matched', window_state: 'hidden', title: 'private' }),
    fetchImpl: async (_, { body }) => {
      assert.ok(Buffer.byteLength(body) < 32768)
      const payload = JSON.parse(body)
      requests.push(payload)
      return { ok: true, json: async () => ({
        acceptedGameDetectionEventIds: payload.game_detection_events?.map(event => event.event_id)
      }) }
    },
    ...options
  })
  return { service, requests }
}

test('普通及提权代理的未检测结果异步记录来源，等待探针时激活已返回，其他错误不记录明细', async t => {
  let resolveProbe
  const probe = new Promise(resolve => { resolveProbe = resolve })
  const { service, requests } = harness({ detectionProbe: () => probe })
  const options = {
    platform: 'win32', pythonPathProvider: () => 'private-path',
    gameWindowRegistry: { getProcessNames: () => ['private.exe'] },
    onGameNotFound: context => service.recordGameNotDetected(context)
  }
  const local = new WindowActivationService({
    ...options, execFileImpl: (_, args, opts, cb) => cb({ code: 23 }, '{"candidates":[]}')
  })
  assert.equal((await local.activateGame({ source: 'price-check-overlay-close' })).code, 'game-not-found')
  t.after(() => configureElevatedAutomation(null))
  configureElevatedAutomation({
    hasActiveConnection: () => true, isElevatedOperation: () => true,
    execSmart: async () => ({ exitCode: 23, stdout: '{"candidates":[]}' })
  })
  assert.equal((await new WindowActivationService(options).activateGame({ source: 'price-check-capture' })).code, 'game-not-found')
  service.recordError('OCR_FAILED')
  await service.flush()
  assert.deepEqual(requests[0].errors.map(e => [e.code, e.count]), [['GAME_NOT_DETECTED', 2], ['OCR_FAILED', 1]])
  assert.equal(requests.length, 1)
  resolveProbe({ process_match: 'matched', window_state: 'minimized', pid: 123, title: 'private' })
  await setImmediate()
  await service.flush()
  const events = requests[1].game_detection_events
  assert.deepEqual(events.map(e => e.feature_key), ['price_check_close', 'price_check'])
  assert.deepEqual(events[0], {
    event_id: events[0].event_id, occurred_at: timestamp, client_version: '2.6.1',
    feature_key: 'price_check_close', process_match: 'matched', window_state: 'minimized'
  })
  assert.match(events[0].event_id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  assert.doesNotMatch(JSON.stringify(requests), /private|pid/)
})

test('触发功能仅映射已知入口，未识别来源不原样上传', () => {
  const cases = {
    'chaos-recipe-resume': 'chaos_recipe', 'stash-pickup-start': 'stash', 'junfeng-preview': 'kingsmarch',
    'faustus-start': 'faustus', 'puzzle-border-probe': 'puzzle', 'sanctum-calibration': 'sanctum',
    'bag-auto-stash': 'deposit', 'batch-inventory-scan': 'batch_scan', 'combat-portal': 'combat',
    'generated-automation': 'script', 'screen-picker': 'selection', private: 'other', unknown: 'unknown'
  }
  for (const [source, expected] of Object.entries(cases)) assert.equal(detectionFeature(source), expected)
})

test('关闭统计不启动探针，超时或异常只记录未知', async () => {
  let calls = 0
  const detectionProbe = async () => { calls++; throw new Error('private-path') }
  const disabled = harness({ detectionProbe, runtimeMode: 'development' })
  assert.equal(disabled.service.recordGameNotDetected(), false)
  await setImmediate()
  assert.equal(calls, 0)
  const { service, requests } = harness({ detectionProbe })
  service.recordGameNotDetected()
  await setImmediate()
  await service.flush()
  assert.equal(calls, 1)
  const event = requests[1].game_detection_events[0]
  assert.deepEqual([event.feature_key, event.process_match, event.window_state], ['unknown', 'unknown', 'unknown'])
})

test('离线明细跨版本保留，逐批确认仅移除本批明确接受的 ID，磁盘扩展字段不外发', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'poe-detection-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateStore = new OnboardingTelemetryStateStore({ userDataPath: dir })
  const offline = harness({ stateStore, fetchImpl: async () => { throw new Error('offline') } })
  for (let i = 0; i < 51; i++) offline.service.recordGameNotDetected({ source: 'private' })
  await setImmediate()
  await offline.service.flush()
  const disk = JSON.parse(await readFile(stateStore.filePath, 'utf8'))
  assert.equal(disk.gameDetectionEvents.length, 51)
  assert.doesNotMatch(JSON.stringify(disk), /private/)
  const ids = disk.gameDetectionEvents.map(e => e.event_id)
  disk.gameDetectionEvents[0].path = 'private'
  disk.gameDetectionEvents[0].window_state = 'private'
  await writeFile(stateStore.filePath, JSON.stringify(disk))
  const partial = harness({ stateStore, clientVersion: '2.7.0', fetchImpl: async (_, { body }) => {
    assert.doesNotMatch(body, /private/)
    return { ok: true, json: async () => ({ acceptedGameDetectionEventIds: [ids[0], ids[0], ids[50], 1] }) }
  } })
  await partial.service.flush()
  const remaining = [ids[50], ...ids.slice(1, 50)]
  assert.deepEqual([...partial.service.gameDetectionEvents.keys()], remaining)
  const restarted = harness({ stateStore, clientVersion: '2.7.1' })
  await restarted.service.flush()
  assert.equal(restarted.requests.length, 1)
  assert.equal(restarted.requests[0].client_version, '2.7.1')
  assert.ok(restarted.requests[0].game_detection_events.every(e => e.client_version === '2.6.1'))
  assert.deepEqual(restarted.requests[0].game_detection_events.map(e => e.event_id), remaining)
  assert.equal((await stateStore.read()).gameDetectionEvents.size, 0)
})

test('旧服务端不确认时明细退避，不影响后续汇总，恢复后每批最多 50 条', async () => {
  let now = Date.parse(timestamp)
  const { service, requests } = harness({ now: () => now })
  const send = service.fetch
  service.fetch = async (...args) => { await send(...args); return { ok: true, json: async () => ({}) } }
  for (let i = 0; i < 101; i++) service.recordGameNotDetected()
  await setImmediate()
  await service.flush()
  await service.flush()
  assert.equal(requests.length, 2)
  assert.equal(service.gameDetectionEvents.size, 101)
  service.recordError('OCR_FAILED')
  await service.flush()
  assert.equal(requests.length, 3)
  assert.equal(requests[2].errors[0].code, 'OCR_FAILED')
  service.fetch = send
  now += 1_800_000
  await service.flush()
  assert.deepEqual(requests.slice(3).map(p => p.game_detection_events.length), [50, 50, 1])
  assert.equal(service.gameDetectionEvents.size, 0)
})

test('Windows 探针从进程快照识别自身，即使无可见窗口也能匹配', { skip: process.platform !== 'win32' }, async () => {
  const result = await probeGameDetection({ pythonPath, processNames: [process.execPath] })
  assert.equal(result?.process_match, 'matched')
  assert.deepEqual(Object.keys(result).sort(), ['process_match', 'window_state'])
})
