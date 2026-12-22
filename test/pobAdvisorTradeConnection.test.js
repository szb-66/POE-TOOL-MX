import test from 'node:test'
import assert from 'node:assert/strict'
import { ADVISOR_ERROR_CODES } from '../shared/pobAdvisor.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import { CostEstimator } from '../electron/modules/pobAdvisor/costEstimator.js'
import { TradeAdvisor, buildDisplayMods } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import {
  buildPobTradeHeaders,
  classifyTradeNetworkError,
  createPobTradeRequester,
  formatTradeNetworkError,
  isRetryableTradeTransportError,
  mapTradeRequestError
} from '../electron/modules/pobAdvisor/tradeRequest.js'

const INTL_SERVER = Object.freeze({
  id: 'international',
  label: '国际服',
  language: 'en',
  origin: 'https://www.pathofexile.com'
})

const CN_SERVER = Object.freeze({
  id: 'cn',
  label: '国服',
  language: 'zh-CN',
  origin: 'https://poe.game.qq.com'
})

const FORBIDDEN_PROXY_TERMS = /VPN|科学上网|梯子/i

function makeJsonResponse(payload, { status = 200, headers = {} } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => headerMap.get(String(name || '').toLowerCase()) ?? null
    },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  }
}

test('错误分类与文案规范：国际服 ERR_CONNECTION_CLOSED / RESET / TIMED_OUT / PROXY / TLS / DNS 均保留技术原因且严守文案红线', () => {
  const cases = [
    {
      error: new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '无法连接国际服交易接口：net::ERR_CONNECTION_CLOSED'),
      expectedKind: 'interrupted',
      expectedTag: 'net::ERR_CONNECTION_CLOSED',
      retryable: true,
      expectGameOnlyHint: true
    },
    {
      error: new TypeError('net::ERR_CONNECTION_RESET'),
      expectedKind: 'interrupted',
      expectedTag: 'net::ERR_CONNECTION_RESET',
      retryable: true,
      expectGameOnlyHint: true
    },
    {
      error: new TypeError('net::ERR_TIMED_OUT'),
      expectedKind: 'timeout',
      expectedTag: 'net::ERR_TIMED_OUT',
      retryable: true,
      expectGameOnlyHint: true
    },
    {
      error: new TypeError('net::ERR_SSL_PROTOCOL_ERROR'),
      expectedKind: 'tls',
      expectedTag: 'net::ERR_SSL_PROTOCOL_ERROR',
      retryable: false,
      expectGameOnlyHint: true
    },
    {
      error: new TypeError('net::ERR_PROXY_CONNECTION_FAILED'),
      expectedKind: 'proxy',
      expectedTag: 'net::ERR_PROXY_CONNECTION_FAILED',
      retryable: false,
      expectGameOnlyHint: false
    },
    {
      error: new TypeError('net::ERR_NAME_NOT_RESOLVED'),
      expectedKind: 'dns',
      expectedTag: 'net::ERR_NAME_NOT_RESOLVED',
      retryable: false,
      expectGameOnlyHint: true
    }
  ]

  for (const item of cases) {
    const classified = classifyTradeNetworkError(item.error)
    assert.ok(classified, `应识别网络错误: ${item.expectedTag}`)
    assert.equal(classified.kind, item.expectedKind)
    assert.equal(classified.tag, item.expectedTag)
    assert.equal(isRetryableTradeTransportError(item.error), item.retryable)

    const intlMessage = formatTradeNetworkError(item.error, { server: INTL_SERVER })
    assert.ok(intlMessage.includes(item.expectedTag), `国际服提示必须保留技术原因 ${item.expectedTag}: ${intlMessage}`)
    assert.ok(intlMessage.includes('网络代理 / 加速器'), `国际服提示必须统一使用「网络代理 / 加速器」: ${intlMessage}`)
    assert.equal(FORBIDDEN_PROXY_TERMS.test(intlMessage), false, `国际服提示严禁出现禁用词: ${intlMessage}`)
    if (item.expectGameOnlyHint) {
      assert.ok(intlMessage.includes('仅加速游戏本体进程无法连接国际服网页交易接口'), `国际服提示应点明仅加速游戏进程无效: ${intlMessage}`)
    }

    const cnMessage = formatTradeNetworkError(item.error, { server: CN_SERVER })
    assert.ok(cnMessage.includes(item.expectedTag), `国服提示应保留技术原因: ${cnMessage}`)
    assert.equal(FORBIDDEN_PROXY_TERMS.test(cnMessage), false, `国服提示严禁出现禁用词: ${cnMessage}`)
    assert.equal(cnMessage.includes('国际服'), false, `国服提示不应提及国际服: ${cnMessage}`)
  }
})

test('Session 请求头合规性：POST 带 Content-Type，GET 不带多余 Content-Type，均补齐 Referer/Origin/Accept-Language 且绝不覆写 User-Agent', async () => {
  const captured = []
  const fakeSession = {
    fetch: async (url, init) => {
      captured.push({ url, init })
      if (url.includes('/api/trade/search/')) {
        return makeJsonResponse(
          { id: 'H4sI_test_query-id', total: 1, result: ['abc123'] },
          { headers: { 'x-rate-limit-rules': 'Ip', 'x-rate-limit-ip': '5:10:60', 'x-rate-limit-ip-state': '1:10:0' } }
        )
      }
      return makeJsonResponse({ result: [{ id: 'abc123', item: { name: "Watcher's Eye" } }] })
    }
  }

  const client = new PoeCnTradeClient({ session: fakeSession, server: INTL_SERVER })
  const requester = createPobTradeRequester({ tradeClient: client, server: INTL_SERVER, retryDelaysMs: [0, 0] })

  const searchRes = await requester.search('Covens', { query: { name: "Watcher's Eye" } })
  assert.equal(searchRes.id, 'H4sI_test_query-id')
  assert.ok(client.getRateLimitState('search')?.buckets?.length > 0, '应同步回写共享 tradeClient 的限流状态')

  const fetchRes = await requester.fetch(searchRes.id, ['abc123'], { league: 'Covens' })
  assert.equal(fetchRes.result.length, 1)

  assert.equal(captured.length, 2)
  const postHeaders = captured[0].init.headers
  assert.equal(postHeaders.Origin, 'https://www.pathofexile.com')
  assert.equal(postHeaders.Referer, 'https://www.pathofexile.com/trade/search/Covens')
  assert.equal(postHeaders['Content-Type'], 'application/json')
  assert.equal(postHeaders['X-Requested-With'], 'XMLHttpRequest')
  assert.equal(postHeaders['Accept-Language'], 'en-US,en;q=0.9')
  assert.equal(postHeaders['User-Agent'], undefined, '国际服绝不能覆写 User-Agent 以免破坏 Cloudflare cf_clearance')

  const getHeaders = captured[1].init.headers
  assert.equal(getHeaders.Referer, 'https://www.pathofexile.com/trade/search/Covens')
  assert.equal(getHeaders['Content-Type'], undefined, 'GET 请求不应发送多余的 Content-Type 头')
  assert.equal(getHeaders['User-Agent'], undefined)

  const cnHeaders = buildPobTradeHeaders({ origin: CN_SERVER.origin, server: CN_SERVER, league: 'S31', hasBody: true })
  assert.equal(cnHeaders['Accept-Language'], 'zh-CN,zh;q=0.9')
  assert.equal(cnHeaders['User-Agent'], undefined)
})

test('坏死连接清理与轻量重试：首次 ERR_CONNECTION_CLOSED 刷新代理配置与连接池后第二次成功', async () => {
  let fetchCalls = 0
  let closeCalls = 0
  let reloadProxyCalls = 0
  const progressEvents = []

  const fakeSession = {
    closeAllConnections: async () => { closeCalls++ },
    forceReloadProxyConfig: async () => { reloadProxyCalls++ },
    fetch: async () => {
      fetchCalls++
      if (fetchCalls === 1) {
        throw new TypeError('net::ERR_CONNECTION_CLOSED')
      }
      return makeJsonResponse({ id: 'q-recovered', total: 2, result: ['id1', 'id2'] })
    }
  }

  const client = new PoeCnTradeClient({ session: fakeSession, server: INTL_SERVER })
  const requester = createPobTradeRequester({ tradeClient: client, server: INTL_SERVER, retryDelaysMs: [0, 0] })

  const res = await requester.search('Covens', { query: { name: "Watcher's Eye" } }, {
    slotName: 'Jewel 44169',
    onProgress: (ev) => progressEvents.push(ev)
  })

  assert.equal(res.id, 'q-recovered')
  assert.equal(fetchCalls, 2, '应在 1 次重试后成功')
  assert.equal(reloadProxyCalls, 1, '重试前应刷新系统代理配置')
  assert.equal(closeCalls, 1, '重试前应清空已坏死连接池')
  assert.equal(progressEvents.length, 1)
  assert.equal(progressEvents[0].phase, 'trade-retry')
})

test('重试耗尽与不盲目重试边界：连续 ERR_CONNECTION_CLOSED 抛国际服指引；429/401/403/AbortError 绝不重试', async () => {
  // 1. 连续 3 次 ERR_CONNECTION_CLOSED -> 抛含网络代理/加速器指引的 PobAdvisorError
  let closedCalls = 0
  let closeConnCalls = 0
  const closedClient = new PoeCnTradeClient({
    session: {
      closeAllConnections: async () => { closeConnCalls++ },
      fetch: async () => {
        closedCalls++
        throw new TypeError('net::ERR_CONNECTION_CLOSED')
      }
    },
    server: INTL_SERVER
  })
  const closedRequester = createPobTradeRequester({ tradeClient: closedClient, server: INTL_SERVER, retryDelaysMs: [0, 0] })

  await assert.rejects(
    () => closedRequester.search('Covens', { query: {} }),
    (err) => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
      assert.ok(err.message.includes('net::ERR_CONNECTION_CLOSED'))
      assert.ok(err.message.includes('网络代理 / 加速器'))
      assert.ok(err.message.includes('仅加速游戏本体进程无法连接国际服网页交易接口'))
      assert.equal(FORBIDDEN_PROXY_TERMS.test(err.message), false)
      assert.equal(err.details?.attempts, 3)
      assert.equal(err.details?.retried, true)
      return true
    }
  )
  assert.equal(closedCalls, 3, '默认最多尝试 3 次（首次 + 2 次重试）')
  assert.equal(closeConnCalls, 2, '仅在重试前清理连接池 2 次')

  // 2. HTTP 429 限流 -> 绝不重试，且写回共享 blockedUntil
  let rateCalls = 0
  const rateClient = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        rateCalls++
        return makeJsonResponse({ error: { message: 'Rate limit exceeded' } }, { status: 429, headers: { 'retry-after': '12' } })
      }
    },
    server: INTL_SERVER,
    now: () => 1_000_000
  })
  const rateRequester = createPobTradeRequester({ tradeClient: rateClient, server: INTL_SERVER, retryDelaysMs: [0, 0] })

  await assert.rejects(
    () => rateRequester.search('Covens', { query: {} }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED && err.details?.retryAfter === 12
  )
  assert.equal(rateCalls, 1, 'HTTP 429 绝不能自动重试')
  assert.equal(rateClient.blockedUntil.get('search'), 1_012_000, 'HTTP 429 冷却时间必须同步回共享 tradeClient')

  // 3. HTTP 401 会话过期 -> 绝不重试
  let authCalls = 0
  const authClient = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        authCalls++
        return makeJsonResponse('Unauthorized', { status: 401 })
      }
    },
    server: INTL_SERVER
  })
  const authRequester = createPobTradeRequester({ tradeClient: authClient, server: INTL_SERVER, retryDelaysMs: [0, 0] })
  await assert.rejects(
    () => authRequester.search('Covens', { query: {} }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED
  )
  assert.equal(authCalls, 1, 'HTTP 401 绝不能自动重试')

  // 4. HTTP 403 -> 绝不重试，且文案遵守红线
  let deniedCalls = 0
  const deniedClient = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        deniedCalls++
        return makeJsonResponse('Forbidden', { status: 403 })
      }
    },
    server: INTL_SERVER
  })
  const deniedRequester = createPobTradeRequester({ tradeClient: deniedClient, server: INTL_SERVER, retryDelaysMs: [0, 0] })
  await assert.rejects(
    () => deniedRequester.search('Covens', { query: {} }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_UNAUTHENTICATED && !FORBIDDEN_PROXY_TERMS.test(err.message)
  )
  assert.equal(deniedCalls, 1, 'HTTP 403 绝不能自动重试')

  // 5. 用户主动取消 -> 绝不重试
  const controller = new AbortController()
  let abortCalls = 0
  const abortClient = new PoeCnTradeClient({
    session: {
      fetch: async () => {
        abortCalls++
        controller.abort()
        throw new DOMException('Aborted', 'AbortError')
      }
    },
    server: INTL_SERVER
  })
  const abortRequester = createPobTradeRequester({ tradeClient: abortClient, server: INTL_SERVER, retryDelaysMs: [500, 1000] })
  await assert.rejects(
    () => abortRequester.search('Covens', { query: {} }, { signal: controller.signal }),
    (err) => err.code === ADVISOR_ERROR_CODES.CANCELLED
  )
  assert.equal(abortCalls, 1, '用户取消绝不能重试')
})

test('守望之眼「试算在售」全链路：首次 ERR_CONNECTION_CLOSED 自动重试恢复 + PoE 1 最新对象化词缀数组完整兼容', async () => {
  let searchAttempts = 0
  let fetchAttempts = 0
  let closeConnCalls = 0

  const objectModListing = {
    id: '82caeacf25587299486144512b9af6ae',
    listing: {
      method: 'psapi',
      hideout_token: 'tok-we-live-1',
      price: { amount: 8, currency: 'divine' },
      account: { name: 'IntlSeller' }
    },
    item: {
      frameType: 3,
      name: "Watcher's Eye",
      typeLine: 'Prismatic Jewel',
      baseType: 'Prismatic Jewel',
      ilvl: 87,
      explicitMods: [
        { description: '4% increased maximum Energy Shield', domain: 'explicit', hash: 'stat.explicit.stat_2482852589' },
        { description: '5% increased maximum Life', domain: 'explicit', hash: 'stat.explicit.stat_983749596' },
        { description: '5% increased maximum Mana', domain: 'explicit', hash: 'stat.explicit.stat_2748665614' },
        { description: '8% additional Physical Damage Reduction while affected by Determination', domain: 'explicit', hash: 'stat.explicit.stat_1873457881' },
        { description: '+753 to Armour while affected by Determination', domain: 'explicit', hash: 'stat.explicit.stat_3742808908' }
      ]
    }
  }

  const fakeSession = {
    closeAllConnections: async () => { closeConnCalls++ },
    fetch: async (url) => {
      if (url.includes('/api/trade/search/')) {
        searchAttempts++
        if (searchAttempts === 1) throw new TypeError('net::ERR_CONNECTION_CLOSED')
        return makeJsonResponse({ id: 'H4sI_we_covens', total: 1, result: [objectModListing.id] })
      }
      if (url.includes('/api/trade/fetch/')) {
        fetchAttempts++
        if (fetchAttempts === 1) throw new TypeError('net::ERR_CONNECTION_RESET')
        return makeJsonResponse({ result: [objectModListing] })
      }
      throw new Error(`unexpected url: ${url}`)
    }
  }

  const client = new PoeCnTradeClient({ session: fakeSession, server: INTL_SERVER })
  const advisor = new TradeAdvisor({
    tradeClient: client,
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: { value: 150 } }) },
    auth: { getStatus: () => ({ league: 'Covens' }) },
    server: INTL_SERVER,
    costEstimator: new CostEstimator({ server: INTL_SERVER }),
    retryDelaysMs: [0, 0]
  })

  const runtime = {
    call: async (method, params) => {
      assert.equal(method, 'evaluateCandidateItems')
      assert.equal(params.candidates.length, 1)
      assert.ok(params.candidates[0].rawText.includes('8% additional Physical Damage Reduction while affected by Determination'))
      assert.ok(params.candidates[0].rawText.includes('+753 to Armour while affected by Determination'))
      return {
        results: [{
          id: params.candidates[0].id,
          ok: true,
          before: { fullDps: 5_000_000, ehp: 80_000, life: 4500, es: 0, fireRes: 75, coldRes: 75, lightRes: 75, chaosRes: 30, fireResOverCap: 20, coldResOverCap: 20, lightResOverCap: 20 },
          after: { fullDps: 5_000_000, ehp: 96_000, life: 4720, es: 0, fireRes: 75, coldRes: 75, lightRes: 75, chaosRes: 30, fireResOverCap: 20, coldResOverCap: 20, lightResOverCap: 20 },
          delta: { fullDpsPct: 0, ehpPct: 20, lifeDiff: 220, esDiff: 0 }
        }]
      }
    }
  }

  const session = {
    effectiveXml: '<PathOfBuilding></PathOfBuilding>',
    league: 'Covens',
    smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
    snapshot: { summary: { mainSocketGroup: 1, mainActiveSkill: 1 } },
    diagnostics: {},
    preferences: { objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 50, tradeOnlineStatus: 'instant' },
    localOptimizations: {
      watchersEye: {
        targetMode: 'empty_socket',
        targetSlotName: 'Jewel 44169',
        targetNodeId: 44169
      }
    }
  }

  const result = await advisor.scanWatchersEyeListings({
    runtime,
    session,
    comboId: 'we:double:DeterminationPhysicalDamageReduction+DeterminationAdditionalArmour',
    statIds: ['explicit.stat_1873457881', 'explicit.stat_3742808908'],
    label: '坚定物理减伤 + 坚定护甲',
    league: 'Covens'
  })

  assert.equal(searchAttempts, 2, 'search 首次断连后应自动重试成功')
  assert.equal(fetchAttempts, 2, 'fetch 首次重置后应自动重试成功')
  assert.equal(closeConnCalls, 2, '两次重试前均应清理坏死连接池')
  assert.equal(result.totalMatched, 1)
  assert.equal(result.recommended.length, 1)
  assert.equal(result.recommended[0].mods.some(line => line.includes('[object Object]')), false)
  assert.ok(result.recommended[0].mods.length >= 5)

  // 验证 buildDisplayMods fallback（translated 为 null 时也能正确解析对象化词缀与 domain 标签）
  const fallbackMods = buildDisplayMods({
    item: {
      enchantMods: [{ description: 'Allocates Whispers of Doom', domain: 'enchant' }],
      explicitMods: [
        { description: '+80 to maximum Life', domain: 'explicit' },
        { description: '+45% to Fire Resistance', domain: 'fractured' },
        { description: '+22% to Chaos Resistance', domain: 'crafted' },
        { description: '10% increased Attack Speed', flags: { mutated: true } }
      ]
    }
  }, null)
  assert.equal(fallbackMods.length, 5)
  assert.equal(fallbackMods.some(line => line.includes('[object Object]')), false)
  assert.ok(fallbackMods[0].startsWith('[附魔]'))
  assert.ok(fallbackMods[2].startsWith('[分裂]'))
  assert.ok(fallbackMods[3].startsWith('[工艺]'))
  assert.ok(fallbackMods[4].startsWith('[变异]'))
})

test('fetch 阶段失败与前往藏身处网络失败同样映射到可读的国际服代理诊断提示', async () => {
  const advisor = new TradeAdvisor({
    tradeClient: {
      origin: INTL_SERVER.origin,
      getRecommendedDelayMs: () => 0,
      search: async () => ({ id: 'q-fetch-fail', total: 1, result: ['abc123'] }),
      fetch: async () => {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '无法连接国际服交易接口：net::ERR_CONNECTION_CLOSED')
      },
      travelToHideout: async () => {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '无法连接国际服交易接口：net::ERR_CONNECTION_CLOSED')
      }
    },
    priceCheckService: { getStatus: () => ({ league: 'Covens', dcRate: { value: 150 } }) },
    auth: { getStatus: () => ({ league: 'Covens' }) },
    server: INTL_SERVER,
    retryDelaysMs: [0]
  })

  await assert.rejects(
    () => advisor.executeSearchAndFetch({
      league: 'Covens',
      queryPayload: { query: {} },
      maxFetch: 5,
      seenListingIds: new Set(),
      slotName: 'Jewel 44169',
      routeLabel: '守望之眼在售试算'
    }),
    (err) => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
      assert.ok(err.message.includes('net::ERR_CONNECTION_CLOSED'))
      assert.ok(err.message.includes('网络代理 / 加速器'))
      assert.equal(FORBIDDEN_PROXY_TERMS.test(err.message), false)
      return true
    }
  )

  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok-123' }),
    (err) => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
      assert.ok(err.message.includes('net::ERR_CONNECTION_CLOSED'))
      assert.ok(err.message.includes('网络代理 / 加速器'))
      assert.equal(FORBIDDEN_PROXY_TERMS.test(err.message), false)
      return true
    }
  )

  const mappedTimeout = mapTradeRequestError(
    new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '连接国际服交易接口超时，请稍后重试'),
    { server: INTL_SERVER, attempts: 3 }
  )
  assert.equal(mappedTimeout.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
  assert.ok(mappedTimeout.message.includes('网络代理 / 加速器'))
  assert.equal(mappedTimeout.details?.networkKind, 'timeout')
})

test('[Spec-P2-2] classifyTradeNetworkError inspects details.causeCode/causeName and ChaosRecipeError preserves cause chain so fatal DNS/proxy/TLS errors are never misclassified as retryable fetch failed', () => {
  const dnsWrapped = new ChaosRecipeError(
    CHAOS_ERROR_CODES.NETWORK_ERROR,
    '无法连接国际服交易接口：fetch failed',
    { rawMessage: 'fetch failed', causeCode: 'ENOTFOUND', causeName: 'Error' }
  )
  const dnsClass = classifyTradeNetworkError(dnsWrapped)
  assert.equal(dnsClass?.kind, 'dns')
  assert.equal(dnsClass?.tag, 'ENOTFOUND')
  assert.equal(dnsClass?.retryable, false)
  assert.equal(isRetryableTradeTransportError(dnsWrapped), false)

  const proxyWrapped = new ChaosRecipeError(
    CHAOS_ERROR_CODES.NETWORK_ERROR,
    '无法连接国际服交易接口：fetch failed',
    { rawMessage: 'fetch failed', causeCode: 'ECONNREFUSED', causeName: 'Error' }
  )
  const proxyClass = classifyTradeNetworkError(proxyWrapped)
  assert.equal(proxyClass?.kind, 'proxy')
  assert.equal(proxyClass?.retryable, false)

  const tlsWrapped = new ChaosRecipeError(
    CHAOS_ERROR_CODES.NETWORK_ERROR,
    '无法连接国际服交易接口：fetch failed',
    { rawMessage: 'fetch failed', causeCode: 'CERT_HAS_EXPIRED', causeName: 'Error' }
  )
  const tlsClass = classifyTradeNetworkError(tlsWrapped)
  assert.equal(tlsClass?.kind, 'tls')
  assert.equal(tlsClass?.retryable, false)

  const timeoutByCauseName = new ChaosRecipeError(
    CHAOS_ERROR_CODES.NETWORK_ERROR,
    '无法连接国际服交易接口：fetch failed',
    { rawMessage: 'fetch failed', causeName: 'ConnectTimeoutError' }
  )
  const timeoutClass = classifyTradeNetworkError(timeoutByCauseName)
  assert.equal(timeoutClass?.kind, 'timeout')
  assert.equal(timeoutClass?.retryable, true)

  const rootCause = Object.assign(new Error('getaddrinfo EAI_AGAIN www.pathofexile.com'), { code: 'EAI_AGAIN' })
  const withCause = new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '无法连接国际服交易接口：fetch failed', {}, { cause: rootCause })
  assert.equal(withCause.cause, rootCause)
  assert.equal(classifyTradeNetworkError(withCause)?.kind, 'dns')
  assert.equal(isRetryableTradeTransportError(withCause), false)
})
