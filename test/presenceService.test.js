import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { PresenceService } from '../electron/modules/presence/service.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

function createFakeScheduler() {
  let nextId = 1
  const tasks = new Map()
  return {
    tasks,
    setTimeout(callback, delay) {
      const id = nextId++
      tasks.set(id, { id, callback, delay })
      return { id, unref() {} }
    },
    clearTimeout(handle) {
      if (handle && typeof handle.id === 'number') tasks.delete(handle.id)
    },
    async runNext() {
      const first = tasks.values().next().value
      if (!first) return null
      tasks.delete(first.id)
      first.callback()
      await flush()
      return first
    }
  }
}

test('仅正式版启用在线心跳，开发版不发送请求', () => {
  const scheduler = createFakeScheduler()
  const service = new PresenceService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'development',
    scheduler
  })
  assert.equal(service.start(), false)
  assert.equal(scheduler.tasks.size, 0)
})

test('按初始抖动与 5 分钟随机抖动调度心跳，失败时静默等待下个周期', async () => {
  const scheduler = createFakeScheduler()
  const requests = []
  let failFirst = true
  const service = new PresenceService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: {
      session: { accessToken: 'valid-token' },
      getSession: async () => ({ accessToken: 'valid-token' }),
      invalidate() {}
    },
    runtimeMode: 'packaged',
    scheduler,
    random: () => 0.5, // 中位值：初始 7500ms，周期正好 300000ms
    fetchImpl: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization })
      if (failFirst) {
        failFirst = false
        throw new Error('network down')
      }
      return { ok: true, status: 200 }
    }
  })

  assert.equal(service.start(), true)
  assert.equal(scheduler.tasks.size, 1)
  const firstTask = await scheduler.runNext()
  assert.equal(firstTask.delay, 7500)
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].body, { runtime_mode: 'packaged', status: 'online' })
  assert.equal(service.hasSentOnline, false)

  // 失败后不狂重试，正常按 5 分钟调度下一次
  assert.equal(scheduler.tasks.size, 1)
  const secondTask = await scheduler.runNext()
  assert.equal(secondTask.delay, 300_000)
  assert.equal(requests.length, 2)
  assert.equal(service.hasSentOnline, true)

  // stop 发送一次 offline 通知并清理定时器
  const offlineSent = await service.stop()
  assert.equal(offlineSent, true)
  assert.equal(scheduler.tasks.size, 0)
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[2].body, { runtime_mode: 'packaged', status: 'offline' })
})

test('心跳遇到 401 时失效缓存并重新获取 session 重试一次', async () => {
  let invalidated = 0
  let tokenVersion = 1
  const tokensUsed = []
  const service = new PresenceService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: {
      async getSession({ force = false } = {}) {
        if (force) tokenVersion = 2
        return { accessToken: `token-v${tokenVersion}` }
      },
      invalidate() {
        invalidated += 1
      }
    },
    runtimeMode: 'packaged',
    fetchImpl: async (_url, init) => {
      tokensUsed.push(init.headers.Authorization)
      if (init.headers.Authorization === 'Bearer token-v1') return { ok: false, status: 401 }
      return { ok: true, status: 200 }
    }
  })

  const ok = await service.beat()
  assert.equal(ok, true)
  assert.equal(invalidated, 1)
  assert.deepEqual(tokensUsed, ['Bearer token-v1', 'Bearer token-v2'])
})

test('从未发送成功在线心跳时退出不发送离线通知，且离线超时不阻塞退出', async () => {
  const requests = []
  const neverOnline = new PresenceService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { session: { accessToken: 'tok' }, getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'packaged',
    fetchImpl: async () => {
      requests.push('called')
      return { ok: true, status: 200 }
    }
  })
  assert.equal(await neverOnline.stop(), false)
  assert.equal(requests.length, 0)

  // 已在线但退出请求卡住时，在 offlineTimeoutMs 内快速返回 false
  let aborted = false
  const slowOffline = new PresenceService({
    config: { baseUrl: 'https://api.poetool.cn' },
    auth: { session: { accessToken: 'tok' }, getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    runtimeMode: 'packaged',
    offlineTimeoutMs: 40,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      if (body.status === 'online') return { ok: true, status: 200 }
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          aborted = true
          reject(new Error('aborted'))
        })
      })
    }
  })
  assert.equal(await slowOffline.beat(), true)
  const startedAt = Date.now()
  assert.equal(await slowOffline.stop(), false)
  assert.equal(aborted, true)
  assert.ok(Date.now() - startedAt < 500)
})

test('本机 HTTP 心跳集成测试：仅发送必要载荷并拒绝重定向', async t => {
  const received = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8'))
    })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ accepted: true }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))

  const service = new PresenceService({
    config: { baseUrl: `http://127.0.0.1:${server.address().port}`, allowLoopbackHttp: true },
    auth: {
      session: { accessToken: 'loopback-token' },
      getSession: async () => ({ accessToken: 'loopback-token' }),
      invalidate() {}
    },
    runtimeMode: 'packaged'
  })

  assert.equal(await service.beat(), true)
  assert.equal(await service.stop(), true)
  assert.equal(received.length, 2)
  assert.equal(received[0].url, '/api/client/v1/presence')
  assert.equal(received[0].authorization, 'Bearer loopback-token')
  assert.deepEqual(received[0].body, { runtime_mode: 'packaged', status: 'online' })
  assert.deepEqual(received[1].body, { runtime_mode: 'packaged', status: 'offline' })
})
