import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { getServer } from '../shared/serverMode.js'
import { CHAOS_ERROR_CODES } from '../electron/modules/chaosRecipe/errors.js'
import {
  PoeCnTradeClient,
  buildTradeRequestHeaders,
  isRetryableTradeClientError
} from '../electron/modules/priceCheck/client.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  InternationalDcRateService,
  resolveDcRateFetchImpl
} from '../electron/modules/faustus/internationalDcRate.js'

const FORBIDDEN_PROXY_TERMS = /VPN|梯子|科学上网/i

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': 'application/json', ...extraHeaders }),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body)
  }
}

function createSampleUniqueText() {
  return [
    'Item Class: Belts',
    'Rarity: Unique',
    'Headhunter',
    'Leather Belt',
    '--------',
    'Item Level: 84'
  ].join('\n')
}

function createSampleCatalog() {
  return {
    stats: [],
    items: [{
      name: 'Headhunter',
      baseType: 'Leather Belt',
      type: 'Leather Belt',
      text: 'Headhunter Leather Belt',
      unique: true,
      category: 'accessory.belt'
    }],
    staticItems: [],
    currencyLabels: { chaos: 'Chaos Orb', divine: 'Divine Orb' }
  }
}

test('国际服腰带目录允许大类和精确子类，错误子类、底材或传奇名不发请求', async () => {
  const searches = []
  for (const category of ['accessory', 'accessory.belt', 'accessory.ring', 'armour']) {
    const catalog = createSampleCatalog()
    catalog.items[0].category = category
    catalog.items.push({ category, type: 'Heavy Belt', baseType: 'Heavy Belt', unique: false })
    const service = new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true }) },
      client: {
        server: getServer('international'),
        async search(league, payload) {
          searches.push(payload.query.type)
          return { id: 'belt', total: 0, result: [] }
        }
      },
      catalog,
      catalogStatus: { ready: true }
    })
    service.runtime.enabled = true
    const check = text => service.check({ text, league: 'Covens' })
    const text = createSampleUniqueText()
    if (category === 'accessory' || category === 'accessory.belt') {
      await check(text)
      await assert.rejects(check(text.replace('Leather Belt', 'Heavy Belt')), /未匹配国际服交易目录/)
      await assert.rejects(check(text.replace('Unique\nHeadhunter\nLeather Belt', 'Normal\nInvalid Belt')), /未匹配国际服交易目录/)
      await assert.rejects(check(text.replace('Headhunter', 'Invalid Unique')), /未匹配国际服交易目录/)
    } else {
      await assert.rejects(check(text), /未匹配国际服交易目录/)
    }
  }
  assert.deepEqual(searches, ['Leather Belt', 'Leather Belt'])
})

function makeListing(id, amount = 10) {
  return {
    id,
    listing: {
      indexed: '2026-12-20T15:00:00Z',
      account: { name: `seller_${id}`, lastCharacterName: `char_${id}`, online: {} },
      price: { type: '~price', amount, currency: 'divine' }
    },
    item: { ilvl: 84, name: 'Headhunter', typeLine: 'Leather Belt' }
  }
}

test('PoeCnTradeClient：GET 请求移除多余 Content-Type 并补齐规范头且保留默认 UA，超时窗口放宽至 20-22s', async () => {
  const intlServer = getServer('international')
  const calls = []
  const session = {
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body })
      if (String(url).includes('/search/')) {
        return jsonResponse({ id: 'q12345', result: ['a1', 'a2'], total: 2 })
      }
      if (String(url).includes('/fetch/')) {
        return jsonResponse({ result: [makeListing('a1'), makeListing('a2')] })
      }
      return jsonResponse({ result: [] })
    }
  }
  const client = new PoeCnTradeClient({ session, server: intlServer, retryDelayMs: 0 })
  assert.ok(client.requestTimeoutMs >= 20_000 && client.requestTimeoutMs <= 22_000)

  await client.search('Covens', { query: { status: { option: 'available' } } })
  await client.fetch('q12345', ['a1', 'a2'], { league: 'Covens' })
  await client.getStats()
  await client.getItems()

  assert.equal(calls.length, 4)

  // POST search: 含 Content-Type、赛季 Referer、Accept-Language，绝不覆写 User-Agent
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['Content-Type'], 'application/json')
  assert.equal(calls[0].headers.Referer, 'https://www.pathofexile.com/trade/search/Covens')
  assert.equal(calls[0].headers['Accept-Language'], 'en-US,en;q=0.9')
  assert.equal(Object.hasOwn(calls[0].headers, 'User-Agent'), false)

  // GET fetch: 无多余 Content-Type，含赛季 Referer、Accept-Language，绝不覆写 User-Agent
  assert.equal(calls[1].method, 'GET')
  assert.equal(Object.hasOwn(calls[1].headers, 'Content-Type'), false)
  assert.equal(calls[1].headers.Referer, 'https://www.pathofexile.com/trade/search/Covens')
  assert.equal(calls[1].headers['Accept-Language'], 'en-US,en;q=0.9')
  assert.equal(Object.hasOwn(calls[1].headers, 'User-Agent'), false)

  // GET stats & items: 无多余 Content-Type，含默认 trade Referer
  for (const call of [calls[2], calls[3]]) {
    assert.equal(call.method, 'GET')
    assert.equal(Object.hasOwn(call.headers, 'Content-Type'), false)
    assert.equal(call.headers.Referer, 'https://www.pathofexile.com/trade')
    assert.equal(Object.hasOwn(call.headers, 'User-Agent'), false)
  }

  // 国服请求头语言应为 zh-CN
  const cnHeaders = buildTradeRequestHeaders({ server: getServer('cn'), hasBody: false })
  assert.equal(cnHeaders['Accept-Language'], 'zh-CN,zh;q=0.9')
  assert.equal(Object.hasOwn(cnHeaders, 'Content-Type'), false)
})

test('PoeCnTradeClient：可重试传输错误自动清理坏死连接池并轻量重试 1 次后成功', async () => {
  const intlServer = getServer('international')
  const retryableErrors = [
    new Error('net::ERR_CONNECTION_CLOSED'),
    new Error('net::ERR_CONNECTION_RESET'),
    new Error('net::ERR_CONNECTION_TIMED_OUT'),
    new Error('net::ERR_NETWORK_CHANGED'),
    new Error('net::ERR_PROXY_CONNECTION_FAILED'),
    Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    new DOMException('The operation was aborted.', 'AbortError')
  ]

  for (const firstError of retryableErrors) {
    let fetchCalls = 0
    let reloadCalls = 0
    let closeCalls = 0
    const session = {
      forceReloadProxyConfig: async () => { reloadCalls += 1 },
      closeAllConnections: async () => { closeCalls += 1 },
      fetch: async () => {
        fetchCalls += 1
        if (fetchCalls === 1) throw firstError
        return jsonResponse({ id: 'okQuery1', result: ['id1'], total: 1 })
      }
    }
    const client = new PoeCnTradeClient({ session, server: intlServer, retryDelayMs: 0 })
    const result = await client.search('Covens', { query: { tag: firstError.message } })
    assert.equal(result.id, 'okQuery1')
    assert.equal(fetchCalls, 2)
    assert.equal(reloadCalls, 1)
    assert.equal(closeCalls, 1)
  }

  // 连续两次传输失败：最多重试 1 次（总计 2 次调用）并抛出含「网络代理 / 加速器」的 NETWORK_ERROR
  let failedCalls = 0
  let closeAllCount = 0
  const alwaysFailClient = new PoeCnTradeClient({
    server: intlServer,
    retryDelayMs: 0,
    session: {
      forceReloadProxyConfig: async () => {},
      closeAllConnections: async () => { closeAllCount += 1 },
      fetch: async () => {
        failedCalls += 1
        throw new Error('net::ERR_CONNECTION_TIMED_OUT')
      }
    }
  })
  await assert.rejects(
    alwaysFailClient.fetch('okQuery1', ['id1'], { league: 'Covens' }),
    (err) => err?.code === CHAOS_ERROR_CODES.NETWORK_ERROR
      && /网络代理 \/ 加速器/.test(err.message)
      && !FORBIDDEN_PROXY_TERMS.test(err.message)
  )
  assert.equal(failedCalls, 2)
  assert.equal(closeAllCount, 1)
})

test('PoeCnTradeClient：严格不重试 429 / 403 / 401 / 400、用户主动取消与 whisper 写请求', async () => {
  const intlServer = getServer('international')

  for (const [status, expectedCode] of [
    [429, CHAOS_ERROR_CODES.RATE_LIMITED],
    [403, 'ACCESS_DENIED'],
    [401, CHAOS_ERROR_CODES.SESSION_EXPIRED],
    [400, CHAOS_ERROR_CODES.API_INCOMPATIBLE]
  ]) {
    let calls = 0
    let cleaned = 0
    const client = new PoeCnTradeClient({
      server: intlServer,
      retryDelayMs: 0,
      session: {
        forceReloadProxyConfig: async () => { cleaned += 1 },
        closeAllConnections: async () => { cleaned += 1 },
        fetch: async () => {
          calls += 1
          return jsonResponse({ error: { message: `status ${status}` } }, status, status === 429 ? { 'retry-after': '5' } : {})
        }
      }
    })
    await assert.rejects(
      client.search('Covens', { query: { status } }),
      (err) => err?.code === expectedCode
    )
    assert.equal(calls, 1, `HTTP ${status} 不得重试`)
    assert.equal(cleaned, 0, `HTTP ${status} 不得清理连接池`)
  }

  // 用户主动取消（会话切换 / 关闭浮窗）绝不重试，即使正在重试退避中也会立刻中止
  let cancelCalls = 0
  let cancelReloads = 0
  const cancelController = new AbortController()
  const cancelClient = new PoeCnTradeClient({
    server: intlServer,
    retryDelayMs: 200,
    session: {
      forceReloadProxyConfig: async () => {
        cancelReloads += 1
        cancelController.abort()
      },
      closeAllConnections: async () => {},
      fetch: async () => {
        cancelCalls += 1
        throw new Error('net::ERR_CONNECTION_CLOSED')
      }
    }
  })
  await assert.rejects(
    cancelClient.search('Covens', { query: {} }, { signal: cancelController.signal }),
    (err) => err?.name === 'AbortError'
  )
  assert.equal(cancelCalls, 1)
  assert.equal(cancelReloads, 1)

  // whisper 传送指令属于副作用 POST，即使断连也绝不重试
  let whisperCalls = 0
  const whisperClient = new PoeCnTradeClient({
    server: intlServer,
    retryDelayMs: 0,
    session: {
      fetch: async () => {
        whisperCalls += 1
        throw new Error('net::ERR_CONNECTION_CLOSED')
      }
    }
  })
  await assert.rejects(
    whisperClient.travelToHideout('hideout-token-1'),
    (err) => err?.code === CHAOS_ERROR_CODES.NETWORK_ERROR
  )
  assert.equal(whisperCalls, 1)

  assert.equal(isRetryableTradeClientError(new Error('net::ERR_CONNECTION_CLOSED'), { signal: { aborted: true } }), false)
})

test('InternationalDcRateService：优先走注入的 Electron fetch/session/net 且不传 redirect:manual，纯 Node 自动回退', async () => {
  const seenOptions = []
  const mockResponse = (url) => {
    if (url.includes('/leagues')) {
      return { ok: true, status: 200, json: async () => [{ id: 'Covens', name: 'Covens' }] }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        core: { primary: 'chaos' },
        items: [{ id: 'divine', name: 'Divine Orb' }],
        lines: [{ id: 'divine', primaryValue: 231.9 }]
      })
    }
  }

  // 1. 注入 Electron net.fetch
  const netCalls = []
  const netService = new InternationalDcRateService({
    net: {
      fetch: async (url, options) => {
        netCalls.push(String(url))
        seenOptions.push(options)
        return mockResponse(String(url))
      }
    }
  })
  const rateFromNet = await netService.fetchRate()
  assert.equal(rateFromNet.league, 'Covens')
  assert.equal(rateFromNet.chaosPerDivine, 232)
  assert.equal(netCalls.length, 2)
  for (const opts of seenOptions) {
    assert.equal(opts.redirect, undefined)
    assert.equal(opts.method, 'GET')
  }

  // 2. 注入 Electron session.fetch
  let sessionCalls = 0
  const sessionService = new InternationalDcRateService({
    session: {
      fetch: async (url) => {
        sessionCalls += 1
        return mockResponse(String(url))
      }
    }
  })
  const rateFromSession = await sessionService.fetchRate({ league: 'Covens' })
  assert.equal(rateFromSession.chaosPerDivine, 232)
  assert.ok(sessionCalls >= 1)

  // 3. 无注入时平滑回退 globalThis.fetch
  assert.equal(resolveDcRateFetchImpl(), globalThis.fetch)

  // 4. createServices.js 已向 InternationalDcRateService 注入 electronNetFetch
  const createServicesSrc = await fs.readFile(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(createServicesSrc, /new InternationalDcRateService\(\{[\s\S]*?fetchImpl:\s*electronNetFetch/)
})

test('PriceCheckService：快速两阶段流转无慢提示，慢响应 >5s 实时推送中性提示并在完成/取消时清理定时器', async () => {
  // 场景 A：快速响应（< 阈值）—— 一阶段 -> 二阶段 -> ready，全程不出现慢响应提示
  {
    let clock = 10_000
    const snapshots = []
    let releaseSearch
    let releaseFetch
    const allIds = Array.from({ length: 13 }, (_, idx) => `id${idx + 1}`)
    const service = new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
      client: {
        server: getServer('international'),
        clearCache: () => {},
        search: () => new Promise((resolve) => {
          releaseSearch = () => {
            clock += 80
            resolve({ id: 'fastQ1', total: 13, result: allIds })
          }
        }),
        fetch: () => new Promise((resolve) => {
          releaseFetch = () => {
            clock += 60
            resolve({ result: allIds.slice(0, 10).map((id, i) => makeListing(id, 10 + i)) })
          }
        })
      },
      catalog: createSampleCatalog(),
      catalogStatus: { ready: true },
      overlay: {
        create: (snap) => snapshots.push(structuredClone(snap)),
        update: (snap) => snapshots.push(structuredClone(snap)),
        close: () => {}
      },
      now: () => clock,
      slowQueryThresholdMs: 200
    })
    service.runtime.enabled = true

    const checkPromise = service.check({ text: createSampleUniqueText(), league: 'Covens' })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(snapshots.at(-1)?.status, 'loading')
    assert.equal(snapshots.at(-1)?.loadingProgress?.stage, 'searching')
    assert.equal(snapshots.at(-1)?.loadingProgress?.slow, false)
    assert.equal(snapshots.at(-1)?.loadingProgress?.slowHint, '')

    releaseSearch()
    await new Promise((r) => setTimeout(r, 15))
    const stage2Snap = snapshots.at(-1)
    assert.equal(stage2Snap?.status, 'loading')
    assert.equal(stage2Snap?.loadingProgress?.stage, 'fetching')
    assert.equal(stage2Snap?.loadingProgress?.matchedTotal, 13)
    assert.equal(stage2Snap?.loadingProgress?.fetchingCount, 10)
    assert.equal(stage2Snap?.loadingProgress?.message, '已找到 13 个挂单，正在拉取前 10 条详情…')
    assert.equal(stage2Snap?.loadingProgress?.slow, false)
    assert.equal(stage2Snap?.loadingProgress?.slowHint, '')

    releaseFetch()
    await checkPromise
    const readySnap = snapshots.at(-1)
    assert.equal(readySnap?.status, 'ready')
    assert.equal(readySnap?.loadingProgress, null)
    assert.equal(service.loadingSlowTimer, null)
    assert.equal(snapshots.some((s) => Boolean(s.loadingProgress?.slowHint)), false)
  }

  // 场景 B：一阶段慢响应（> 阈值）—— 先推送一阶段中性提示，二阶段保留带搜索秒数的提示，ready 后清除
  {
    let clock = 50_000
    const snapshots = []
    let releaseSearch
    let releaseFetch
    const allIds = Array.from({ length: 13 }, (_, idx) => `slow${idx + 1}`)
    const service = new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
      client: {
        server: getServer('international'),
        clearCache: () => {},
        search: () => new Promise((resolve) => {
          releaseSearch = () => {
            clock += 7200
            resolve({ id: 'slowQ1', total: 13, result: allIds })
          }
        }),
        fetch: () => new Promise((resolve) => {
          releaseFetch = () => {
            clock += 6900
            resolve({ result: allIds.slice(0, 10).map((id, i) => makeListing(id, 15 + i)) })
          }
        })
      },
      catalog: createSampleCatalog(),
      catalogStatus: { ready: true },
      overlay: {
        create: (snap) => snapshots.push(structuredClone(snap)),
        update: (snap) => snapshots.push(structuredClone(snap)),
        close: () => {}
      },
      now: () => clock,
      slowQueryThresholdMs: 40
    })
    service.runtime.enabled = true

    const checkPromise = service.check({ text: createSampleUniqueText(), league: 'Covens' })
    await new Promise((r) => setTimeout(r, 70))

    const stage1SlowSnap = snapshots.at(-1)
    assert.equal(stage1SlowSnap?.status, 'loading')
    assert.equal(stage1SlowSnap?.loadingProgress?.stage, 'searching')
    assert.equal(stage1SlowSnap?.loadingProgress?.slow, true)
    assert.equal(
      stage1SlowSnap?.loadingProgress?.slowHint,
      '官方市集当前响应较慢，可能处于高峰拥堵或受网络代理 / 加速器节点影响'
    )
    assert.doesNotMatch(stage1SlowSnap?.loadingProgress?.slowHint || '', FORBIDDEN_PROXY_TERMS)

    releaseSearch()
    await new Promise((r) => setTimeout(r, 20))
    const stage2SlowSnap = snapshots.at(-1)
    assert.equal(stage2SlowSnap?.status, 'loading')
    assert.equal(stage2SlowSnap?.loadingProgress?.stage, 'fetching')
    assert.equal(stage2SlowSnap?.loadingProgress?.message, '已找到 13 个挂单，正在拉取前 10 条详情…')
    assert.equal(stage2SlowSnap?.loadingProgress?.slow, true)
    assert.equal(
      stage2SlowSnap?.loadingProgress?.slowHint,
      '官方市集响应较慢（搜索耗时 7.2 秒），也可尝试切换网络代理 / 加速器节点'
    )
    assert.doesNotMatch(stage2SlowSnap?.loadingProgress?.slowHint || '', FORBIDDEN_PROXY_TERMS)

    releaseFetch()
    await checkPromise
    assert.equal(snapshots.at(-1)?.status, 'ready')
    assert.equal(snapshots.at(-1)?.loadingProgress, null)
    assert.equal(service.loadingSlowTimer, null)
  }

  // 场景 C：等待期间关闭浮窗/取消请求——立刻清理定时器，超时后不产生残留推送
  {
    const snapshots = []
    const service = new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
      client: {
        server: getServer('international'),
        clearCache: () => {},
        search: (_league, _query, { signal }) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('查询已取消', 'AbortError')), { once: true })
        }),
        fetch: async () => ({ result: [] })
      },
      catalog: createSampleCatalog(),
      catalogStatus: { ready: true },
      overlay: {
        create: (snap) => snapshots.push(structuredClone(snap)),
        update: (snap) => snapshots.push(structuredClone(snap)),
        close: () => {}
      },
      slowQueryThresholdMs: 40
    })
    service.runtime.enabled = true

    const checkPromise = service.check({ text: createSampleUniqueText(), league: 'Covens' })
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(service.loadingSlowTimer !== null)
    const countBeforeClose = snapshots.length

    service.closeOverlay()
    assert.equal(service.loadingSlowTimer, null)
    await assert.rejects(checkPromise, (err) => err?.name === 'AbortError')

    // 等待超过 slowQueryThresholdMs，确认没有残留定时器继续推送
    await new Promise((r) => setTimeout(r, 70))
    assert.equal(snapshots.length, countBeforeClose)
  }

  // 场景 D：一阶段快速返回（< 阈值），但二阶段拉取超过阈值 -> 二阶段中途自动补上中性慢响应提示
  {
    let clock = 80_000
    const snapshots = []
    let releaseFetch
    const allIds = Array.from({ length: 13 }, (_, idx) => `stage2_${idx + 1}`)
    const service = new PriceCheckService({
      auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
      client: {
        server: getServer('international'),
        clearCache: () => {},
        search: async () => {
          clock += 20
          return { id: 'stage2SlowQ1', total: 13, result: allIds }
        },
        fetch: () => new Promise((resolve) => {
          releaseFetch = () => {
            clock += 5500
            resolve({ result: allIds.slice(0, 10).map((id, i) => makeListing(id, 12 + i)) })
          }
        })
      },
      catalog: createSampleCatalog(),
      catalogStatus: { ready: true },
      overlay: {
        create: (snap) => snapshots.push(structuredClone(snap)),
        update: (snap) => snapshots.push(structuredClone(snap)),
        close: () => {}
      },
      now: () => clock,
      slowQueryThresholdMs: 40
    })
    service.runtime.enabled = true

    const checkPromise = service.check({ text: createSampleUniqueText(), league: 'Covens' })
    await new Promise((r) => setTimeout(r, 10))
    const stage2Initial = snapshots.at(-1)
    assert.equal(stage2Initial?.loadingProgress?.stage, 'fetching')
    assert.equal(stage2Initial?.loadingProgress?.slow, false)
    assert.equal(stage2Initial?.loadingProgress?.slowHint, '')

    await new Promise((r) => setTimeout(r, 60))
    const stage2Delayed = snapshots.at(-1)
    assert.equal(stage2Delayed?.loadingProgress?.stage, 'fetching')
    assert.equal(stage2Delayed?.loadingProgress?.slow, true)
    assert.equal(
      stage2Delayed?.loadingProgress?.slowHint,
      '官方市集当前响应较慢，可能处于高峰拥堵或受网络代理 / 加速器节点影响'
    )
    assert.doesNotMatch(stage2Delayed?.loadingProgress?.slowHint || '', FORBIDDEN_PROXY_TERMS)

    releaseFetch()
    await checkPromise
    assert.equal(snapshots.at(-1)?.status, 'ready')
    assert.equal(snapshots.at(-1)?.loadingProgress, null)
    assert.equal(service.loadingSlowTimer, null)
  }
})
