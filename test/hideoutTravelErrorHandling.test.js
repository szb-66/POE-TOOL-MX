import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CHAOS_ERROR_CODES,
  ChaosRecipeError,
  classifyHideoutTravelError,
  serializeChaosError
} from '../electron/modules/chaosRecipe/errors.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { TradeAdvisor } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { mapTradeRequestError } from '../electron/modules/pobAdvisor/tradeRequest.js'
import { PobAdvisorError, serializeAdvisorError } from '../electron/modules/pobAdvisor/runtime.js'
import { ChallengeMarketQueryService } from '../electron/modules/challenges/marketQueryService.js'
import {
  installIpcErrorDiagnostics,
  shouldIgnoreRuntimeError
} from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { classifyPriceCheckFailure } from '../shared/priceCheckFailure.js'
import { ADVISOR_ERROR_CODES } from '../shared/pobAdvisor.js'

const INTL_SERVER = { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com', language: 'en' }

const SAMPLE_NOT_IN_LEAGUE_MSG =
  'Invalid query; You must be online in the same league as the seller in order to secure and purchase the item'

function makeJsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    async text() {
      return JSON.stringify(payload)
    }
  }
}

test('PoeCnTradeClient.travelToHideout：精确翻译 HTTP 400/404 预期业务拒绝，普通 400/404 保持 API_INCOMPATIBLE，HTTP 5xx 归类为 UPSTREAM_UNAVAILABLE', async () => {
  const cases = [
    {
      status: 400,
      payload: { error: { code: 2, message: SAMPLE_NOT_IN_LEAGUE_MSG } },
      expectedCode: CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
      messageRe: /登录并进入同赛季角色/
    },
    {
      status: 400,
      payload: { error: { code: 2, message: 'The item is no longer available for purchase' } },
      expectedCode: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      messageRe: /已售出或已下架/
    },
    {
      status: 400,
      payload: { error: { code: 2, message: 'The item is currently being purchased by another player' } },
      expectedCode: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      messageRe: /正在被其他玩家购买|已被锁定/
    },
    {
      status: 400,
      payload: { error: { code: 2, message: 'Seller is currently offline' } },
      expectedCode: CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
      messageRe: /卖家当前不在线/
    },
    {
      status: 400,
      payload: { error: { code: 2, message: 'Hideout is full' } },
      expectedCode: CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
      messageRe: /目标区域已满/
    },
    {
      status: 404,
      payload: { error: { code: 1, message: 'Resource not found; 道具不可用' } },
      expectedCode: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      messageRe: /已售出或已下架/
    },
    {
      status: 404,
      payload: { error: { code: 1, message: 'Resource not found; Item not available' } },
      expectedCode: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      messageRe: /已售出或已下架/
    }
  ]

  for (const item of cases) {
    const client = new PoeCnTradeClient({
      server: INTL_SERVER,
      session: {
        async fetch() {
          return makeJsonResponse(item.payload, item.status)
        }
      }
    })
    await assert.rejects(
      () => client.travelToHideout('tok_case'),
      (error) => {
        assert.equal(error instanceof ChaosRecipeError, true)
        assert.equal(error.code, item.expectedCode)
        assert.match(error.message, item.messageRe)
        assert.equal(error.details?.status, item.status)
        assert.equal(error.details?.officialMessage, item.payload.error.message)
        return true
      }
    )
  }

  // 普通未识别 HTTP 400/404（例如令牌过期、未知参数、裸 404）保持 API_INCOMPATIBLE，绝不误吞
  const passthrough4xxCases = [
    { status: 400, payload: { error: { code: 2, message: 'Invalid query; Token has expired' } } },
    { status: 400, payload: { error: { code: 2, message: 'Invalid query; Unknown parameter foo' } } },
    { status: 404, payload: { error: { code: 1, message: 'Not Found' } } }
  ]

  for (const item of passthrough4xxCases) {
    const client = new PoeCnTradeClient({
      server: INTL_SERVER,
      session: {
        async fetch() {
          return makeJsonResponse(item.payload, item.status)
        }
      }
    })
    await assert.rejects(
      () => client.travelToHideout('tok_passthrough'),
      (error) => {
        assert.equal(error instanceof ChaosRecipeError, true)
        assert.equal(error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE)
        assert.equal(error.details?.status, item.status)
        return true
      }
    )
  }

  // 上游 5xx（含线上 HTTP 503 Temporarily Unavailable、500/502/504）归类为 UPSTREAM_UNAVAILABLE，而非误报 API_INCOMPATIBLE
  const upstream5xxCases = [
    { status: 500, payload: { error: { code: 0, message: SAMPLE_NOT_IN_LEAGUE_MSG } } },
    { status: 502, payload: { error: { code: 0, message: 'Bad Gateway' } } },
    {
      status: 503,
      payload: {
        error: {
          code: 0,
          message: 'Temporarily Unavailable; We could not complete your request at this time'
        }
      }
    },
    { status: 504, payload: { error: { code: 0, message: 'Gateway Timeout' } } }
  ]

  for (const item of upstream5xxCases) {
    const client = new PoeCnTradeClient({
      server: INTL_SERVER,
      session: {
        async fetch() {
          return makeJsonResponse(item.payload, item.status)
        }
      }
    })
    await assert.rejects(
      () => client.travelToHideout('tok_upstream_5xx'),
      (error) => {
        assert.equal(error instanceof ChaosRecipeError, true)
        assert.equal(error.code, CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE)
        assert.equal(error.details?.status, item.status)
        return true
      }
    )
  }

  // 直接校验 classifyHideoutTravelError 对非 400/404 与非业务错误返回 null
  assert.equal(classifyHideoutTravelError(new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, SAMPLE_NOT_IN_LEAGUE_MSG, { status: 429 })), null)
  assert.equal(classifyHideoutTravelError(new ChaosRecipeError(CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE, SAMPLE_NOT_IN_LEAGUE_MSG, { status: 500 })), null)
  assert.equal(classifyHideoutTravelError(new ChaosRecipeError(CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE, 'Temporarily Unavailable', { status: 503 })), null)
  assert.deepEqual(
    classifyPriceCheckFailure(new ChaosRecipeError(CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE, '国际服交易接口返回 HTTP 503：Temporarily Unavailable', { status: 503 })),
    { stage: 'query', reason: 'trade_api_http_error' }
  )
})

test('TradeAdvisor.travelToHideout：未在线/跨赛季与挂单失效不再误报 ENGINE_UNAVAILABLE，普通 400/500 保留上报', async () => {
  let fetchRefreshCount = 0
  let mode = 'not_in_league'

  const client = new PoeCnTradeClient({
    server: INTL_SERVER,
    session: {
      async fetch(url) {
        if (String(url).includes('/api/trade/fetch/')) {
          fetchRefreshCount += 1
          if (mode === 'sold_empty') return makeJsonResponse({ result: [] }, 200)
          return makeJsonResponse({ result: [{ id: 'L1', listing: { hideout_token: 'tok_refreshed' } }] }, 200)
        }
        if (mode === 'not_in_league') {
          return makeJsonResponse({ error: { code: 2, message: SAMPLE_NOT_IN_LEAGUE_MSG } }, 400)
        }
        if (mode === 'generic_400') {
          return makeJsonResponse({ error: { code: 2, message: 'Invalid query; Malformed request body' } }, 400)
        }
        if (mode === 'server_500') {
          return makeJsonResponse({ error: { code: 0, message: 'Internal Server Error' } }, 500)
        }
        return makeJsonResponse({ success: true }, 200)
      }
    }
  })

  const advisor = new TradeAdvisor({
    server: INTL_SERVER,
    priceCheckService: { getStatus: () => ({ league: 'Mirage', dcRate: 150 }) },
    auth: null,
    tradeClient: client,
    retryDelaysMs: [0]
  })

  // 1) 未在线/跨赛季：直接抛出 PLAYER_NOT_IN_LEAGUE + 友好中文提示，且不浪费一次 fetch 令牌刷新
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok_1', queryId: 'q1', listingId: 'L1' }),
    (error) => {
      assert.equal(error instanceof PobAdvisorError, true)
      assert.equal(error.code, ADVISOR_ERROR_CODES.PLAYER_NOT_IN_LEAGUE)
      assert.match(error.message, /登录并进入同赛季角色/)
      assert.equal(error.details?.status, 400)
      return true
    }
  )
  assert.equal(fetchRefreshCount, 0, '明确的玩家未在线/跨赛季拒绝不应触发无效的 token 刷新重试')

  // 2) 挂单已售出/无令牌：抛出 LISTING_UNAVAILABLE，不再错用 ENGINE_UNAVAILABLE
  mode = 'sold_empty'
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: '', queryId: 'q1', listingId: 'L_sold' }),
    (error) => {
      assert.equal(error instanceof PobAdvisorError, true)
      assert.equal(error.code, ADVISOR_ERROR_CODES.LISTING_UNAVAILABLE)
      assert.match(error.message, /已售出或暂不支持直接前往藏身处/)
      return true
    }
  )

  // 3) 普通未知 HTTP 400（刷新后仍报普通 400）：保留 ENGINE_UNAVAILABLE 供遥测排查接口异常
  mode = 'generic_400'
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok_bad', queryId: 'q1', listingId: 'L1' }),
    (error) => {
      assert.equal(error instanceof PobAdvisorError, true)
      assert.equal(error.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
      assert.match(error.message, /HTTP 400/)
      return true
    }
  )

  // 4) HTTP 500：精确归类为 UPSTREAM_UNAVAILABLE（与 priceCheck/challenges 对齐，不再误报为 ENGINE_UNAVAILABLE），且不误触发令牌刷新重试
  mode = 'server_500'
  const fetchBefore500 = fetchRefreshCount
  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok_500', queryId: 'q1', listingId: 'L1' }),
    (error) => {
      assert.equal(error instanceof PobAdvisorError, true)
      assert.equal(error.code, ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE)
      assert.match(error.message, /HTTP 500/)
      return true
    }
  )
  assert.equal(fetchRefreshCount, fetchBefore500, 'HTTP 500 不应触发 token 刷新重试')
})

test('PriceCheckService & ChallengeMarketQueryService：全仓藏身处入口对齐同源 HTTP 400 处理与零无效重试', async () => {
  // 1) PriceCheckService.travelToHideout
  let pcFetchCalls = 0
  let pcTelemetryErrors = []
  let pcDiagnosticsRecorded = []
  let pcMode = 'not_in_league'

  const pcClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    session: {
      async fetch(url) {
        if (String(url).includes('/api/trade/fetch/')) {
          pcFetchCalls += 1
          return makeJsonResponse({ result: [] }, 200)
        }
        if (pcMode === 'not_in_league') {
          return makeJsonResponse({ error: { code: 2, message: SAMPLE_NOT_IN_LEAGUE_MSG } }, 400)
        }
        return makeJsonResponse({ error: { code: 0, message: 'Server Error' } }, 500)
      }
    }
  })

  const pcService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Exile' }) },
    client: pcClient,
    catalog: { items: [], stats: [], currencyLabels: { chaos: '混沌石', divine: '神圣石' } },
    catalogStatus: { provider: 'official', gameVersion: '3.30.0', counts: { stats: 0 } },
    onTelemetryError: (code) => pcTelemetryErrors.push(code),
    errorDiagnostics: {
      recordRuntimeError: (payload) => pcDiagnosticsRecorded.push(payload)
    }
  })
  pcService.updateRuntime({ enabled: true, league: 'Mirage' })
  pcService.latest = {
    league: 'Mirage',
    result: { queryId: 'q_pc' },
    rawEntries: [{ id: 'l_pc', listing: { hideout_token: 'tok_pc' } }]
  }

  await assert.rejects(
    () => pcService.travelToHideout({ listingId: 'l_pc', queryId: 'q_pc' }),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE)
      assert.match(error.message, /登录并进入同赛季角色/)
      // 验证即便被传入 recordFailure 也不会污染 PRICE_CHECK_FAILED 遥测与 errorDiagnostics
      pcService.recordFailure('ipc', error)
      return true
    }
  )
  assert.equal(pcFetchCalls, 0)
  assert.deepEqual(pcTelemetryErrors, [])
  assert.deepEqual(pcDiagnosticsRecorded, [])

  // HTTP 500 归类为 UPSTREAM_UNAVAILABLE、不触发 token 刷新且记入遥测
  pcMode = 'server_500'
  await assert.rejects(
    () => pcService.travelToHideout({ listingId: 'l_pc', queryId: 'q_pc' }),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE)
      pcService.recordFailure('ipc', error)
      return true
    }
  )
  assert.equal(pcFetchCalls, 0)
  assert.equal(pcTelemetryErrors.includes('PRICE_CHECK_FAILED'), true)
  assert.equal(pcDiagnosticsRecorded.length, 1)

  // 2) ChallengeMarketQueryService.teleportToHideout
  let chFetchCalls = 0
  let chMode = 'not_in_league'
  const chClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    session: {
      async fetch(url) {
        if (String(url).includes('/api/trade/fetch/')) {
          chFetchCalls += 1
          return makeJsonResponse({ result: [] }, 200)
        }
        if (chMode === 'not_in_league') {
          return makeJsonResponse({ error: { code: 2, message: SAMPLE_NOT_IN_LEAGUE_MSG } }, 400)
        }
        if (chMode === 'server_503') {
          return makeJsonResponse({
            error: {
              code: 0,
              message: 'Temporarily Unavailable; We could not complete your request at this time'
            }
          }, 503)
        }
        return makeJsonResponse({ error: { code: 0, message: 'Server Error' } }, 500)
      }
    }
  })

  const chService = new ChallengeMarketQueryService({
    server: INTL_SERVER,
    tradeClient: chClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'Mirage', accountName: 'Exile' }) }
  })

  const chNotInLeague = await chService.teleportToHideout({
    hideoutToken: 'tok_ch',
    queryId: 'q_ch',
    listingId: 'l_ch'
  })
  assert.equal(chNotInLeague.ok, false)
  assert.equal(chNotInLeague.code, CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE)
  assert.match(chNotInLeague.message, /登录并进入同赛季角色/)
  assert.equal(chFetchCalls, 0)

  chMode = 'server_500'
  const chServer500 = await chService.teleportToHideout({
    hideoutToken: 'tok_ch',
    queryId: 'q_ch',
    listingId: 'l_ch'
  })
  assert.equal(chServer500.ok, false)
  assert.equal(chServer500.code, CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE)
  assert.equal(chFetchCalls, 0)

  // 线上回归样本：国际服 /api/trade/whisper 返回 HTTP 503 Temporarily Unavailable -> 归类 UPSTREAM_UNAVAILABLE 且零无效令牌刷新
  chMode = 'server_503'
  const chServer503 = await chService.teleportToHideout({
    hideoutToken: 'tok_ch',
    queryId: 'q_ch',
    listingId: 'l_ch'
  })
  assert.equal(chServer503.ok, false)
  assert.equal(chServer503.code, CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE)
  assert.match(chServer503.message, /HTTP 503：Temporarily Unavailable/)
  assert.equal(chFetchCalls, 0)

  // 3) 国服 HTTP 404「Resource not found; 道具不可用」：三处藏身处入口均归类为 LISTING_UNAVAILABLE + 友好提示 + 零无效刷新重试
  const CN_SERVER = { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com', language: 'zh' }
  let cnFetchCalls = 0
  const cnClient = new PoeCnTradeClient({
    server: CN_SERVER,
    session: {
      async fetch(url) {
        if (String(url).includes('/api/trade/fetch/')) {
          cnFetchCalls += 1
          return makeJsonResponse({ result: [] }, 200)
        }
        return makeJsonResponse({ error: { code: 1, message: 'Resource not found; 道具不可用' } }, 404)
      }
    }
  })

  const cnChallengeService = new ChallengeMarketQueryService({
    server: CN_SERVER,
    tradeClient: cnClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S28', accountName: 'ExileCN' }) }
  })
  const cnChallengeRes = await cnChallengeService.teleportToHideout({
    hideoutToken: 'tok_cn_404',
    queryId: 'q_cn',
    listingId: 'l_cn'
  })
  assert.equal(cnChallengeRes.ok, false)
  assert.equal(cnChallengeRes.code, CHAOS_ERROR_CODES.LISTING_UNAVAILABLE)
  assert.match(cnChallengeRes.message, /已售出或已下架/)
  assert.equal(cnFetchCalls, 0)

  const cnPcTelemetry = []
  const cnPcDiags = []
  const cnPcService = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'ExileCN' }) },
    client: cnClient,
    catalog: { items: [], stats: [], currencyLabels: { chaos: '混沌石', divine: '神圣石' } },
    catalogStatus: { provider: 'official', gameVersion: '3.30.0', counts: { stats: 0 } },
    onTelemetryError: (code) => cnPcTelemetry.push(code),
    errorDiagnostics: { recordRuntimeError: (payload) => cnPcDiags.push(payload) }
  })
  cnPcService.updateRuntime({ enabled: true, league: 'S28' })
  cnPcService.latest = {
    league: 'S28',
    result: { queryId: 'q_cn' },
    rawEntries: [{ id: 'l_cn', listing: { hideout_token: 'tok_cn_404' } }]
  }
  await assert.rejects(
    () => cnPcService.travelToHideout({ listingId: 'l_cn', queryId: 'q_cn' }),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.LISTING_UNAVAILABLE)
      assert.match(error.message, /已售出或已下架/)
      cnPcService.recordFailure('ipc', error)
      return true
    }
  )
  assert.deepEqual(cnPcTelemetry, [])
  assert.deepEqual(cnPcDiags, [])

  const cnAdvisor = new TradeAdvisor({
    server: CN_SERVER,
    priceCheckService: { getStatus: () => ({ league: 'S28', dcRate: 150 }) },
    auth: null,
    tradeClient: cnClient,
    retryDelaysMs: [0]
  })
  await assert.rejects(
    () => cnAdvisor.travelToHideout({ hideoutToken: 'tok_cn_404', queryId: 'q_cn', listingId: 'l_cn' }),
    (error) => {
      assert.equal(error instanceof PobAdvisorError, true)
      assert.equal(error.code, ADVISOR_ERROR_CODES.LISTING_UNAVAILABLE)
      assert.match(error.message, /已售出或已下架/)
      return true
    }
  )
  assert.equal(cnFetchCalls, 0)
})

test('installIpcErrorDiagnostics：藏身处预期业务拒绝被遥测豁免，普通 HTTP 400/500 与真正 ENGINE_UNAVAILABLE 仍上报', async () => {
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'PLAYER_NOT_IN_LEAGUE', message: '需要先在游戏内登录并进入同赛季角色' }), true)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'HIDEOUT_TRAVEL_PRECONDITION', message: '卖家当前不在线' }), true)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'LISTING_UNAVAILABLE', message: '该挂单已售出' }), true)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'LISTING_GONE', message: '该挂单已售出' }), true)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'ENGINE_UNAVAILABLE', message: 'PoB 引擎启动失败' }), false)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'API_INCOMPATIBLE', message: '国际服交易接口返回 HTTP 400：Malformed' }), false)
  assert.equal(shouldIgnoreRuntimeError({ errorCode: 'UPSTREAM_UNAVAILABLE', message: '国际服交易接口返回 HTTP 503：Temporarily Unavailable' }), false)

  const recorded = []
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, {
    recordRuntimeError(payload) {
      recorded.push(payload)
    }
  })

  fakeIpcMain.handle('pob-advisor:travel-to-hideout', async (_event, kind) => {
    if (kind === 'not_in_league') {
      return {
        success: false,
        error: serializeAdvisorError(new PobAdvisorError(
          ADVISOR_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
          '需要先在游戏内登录并进入同赛季角色，才能直接前往卖家藏身处'
        ))
      }
    }
    if (kind === 'listing_unavailable') {
      return {
        success: false,
        error: serializeAdvisorError(new PobAdvisorError(
          ADVISOR_ERROR_CODES.LISTING_UNAVAILABLE,
          '该挂单已售出或暂不支持直接前往藏身处，请重新试算市集'
        ))
      }
    }
    if (kind === 'generic_400') {
      return {
        success: false,
        error: serializeAdvisorError(new PobAdvisorError(
          ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
          '国际服交易接口返回 HTTP 400：Invalid query; Malformed request'
        ))
      }
    }
    return {
      success: false,
      error: serializeAdvisorError(new PobAdvisorError(
        ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
        '市集客户端未初始化'
      ))
    }
  })

  fakeIpcMain.handle('price-check-travel-to-hideout', async (_event, kind) => {
    if (kind === 'not_in_league') {
      return {
        success: false,
        error: serializeChaosError(new ChaosRecipeError(
          CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
          '需要先在游戏内登录并进入同赛季角色，才能直接前往卖家藏身处'
        ))
      }
    }
    return {
      success: false,
      error: serializeChaosError(new ChaosRecipeError(
        CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
        '国际服交易接口返回 HTTP 500：Internal Server Error',
        { status: 500 }
      ))
    }
  })

  fakeIpcMain.handle('challenges:teleport-hideout', async (_event, kind) => {
    if (kind === 'not_in_league') {
      return {
        ok: false,
        code: CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
        message: '需要先在游戏内登录并进入同赛季角色，才能直接前往卖家藏身处'
      }
    }
    if (kind === 'listing_unavailable') {
      return {
        ok: false,
        code: CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
        message: '该挂单已售出或已下架，请重新搜索后选择其他挂单'
      }
    }
    return {
      ok: false,
      code: CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
      message: '国际服交易接口返回 HTTP 503：Temporarily Unavailable; We could not complete your request at this time'
    }
  })

  await handlers.get('pob-advisor:travel-to-hideout')({}, 'not_in_league')
  await handlers.get('pob-advisor:travel-to-hideout')({}, 'listing_unavailable')
  await handlers.get('price-check-travel-to-hideout')({}, 'not_in_league')
  await handlers.get('challenges:teleport-hideout')({}, 'not_in_league')
  await handlers.get('challenges:teleport-hideout')({}, 'listing_unavailable')
  assert.equal(recorded.length, 0, '三处藏身处入口的预期业务拒绝均应豁免运行期报错上报')

  await handlers.get('pob-advisor:travel-to-hideout')({}, 'generic_400')
  await handlers.get('pob-advisor:travel-to-hideout')({}, 'engine_uninitialized')
  await handlers.get('price-check-travel-to-hideout')({}, 'server_500')
  await handlers.get('challenges:teleport-hideout')({}, 'server_503')

  assert.equal(recorded.length, 4)
  assert.deepEqual(
    recorded.map((r) => ({ moduleKey: r.moduleKey, errorCode: r.errorCode, stage: r.stage })),
    [
      { moduleKey: 'pob', errorCode: 'ENGINE_UNAVAILABLE', stage: 'ipc:pob-advisor:travel-to-hideout' },
      { moduleKey: 'pob', errorCode: 'ENGINE_UNAVAILABLE', stage: 'ipc:pob-advisor:travel-to-hideout' },
      { moduleKey: 'price_check', errorCode: 'UPSTREAM_UNAVAILABLE', stage: 'ipc:price-check-travel-to-hideout' },
      { moduleKey: 'challenges', errorCode: 'UPSTREAM_UNAVAILABLE', stage: 'ipc:challenges:teleport-hideout' }
    ]
  )
})

test('TradeAdvisor.travelToHideout 与 mapTradeRequestError：上游 HTTP 503 精确归类为 UPSTREAM_UNAVAILABLE（非 ENGINE_UNAVAILABLE）且零无效 token 刷新', async () => {
  const upstream503 = new ChaosRecipeError(
    CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
    '国服交易接口返回 HTTP 503：Temporarily Unavailable; 目前我们无法完成您的请求',
    { status: 503 }
  )

  const mapped = mapTradeRequestError(upstream503, {
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    operationLabel: '前往藏身处'
  })
  assert.ok(mapped instanceof PobAdvisorError)
  assert.equal(mapped.code, ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE)
  assert.match(mapped.message, /HTTP 503/)

  let fetchCount = 0
  let travelCount = 0
  const advisor = new TradeAdvisor({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient: {
      async travelToHideout() {
        travelCount += 1
        throw upstream503
      },
      async fetch() {
        fetchCount += 1
        return { result: [{ listing: { hideout_token: 'fresh-tok' } }] }
      }
    }
  })

  await assert.rejects(
    () => advisor.travelToHideout({ hideoutToken: 'tok-503', queryId: 'q1', listingId: 'l1' }),
    (err) => {
      assert.ok(err instanceof PobAdvisorError)
      assert.equal(err.code, ADVISOR_ERROR_CODES.UPSTREAM_UNAVAILABLE)
      assert.equal(err.details?.status, 503)
      return true
    }
  )
  assert.equal(travelCount, 1)
  assert.equal(fetchCount, 0, '上游 HTTP 503 不得触发无效 hideout_token 刷新重试')
})
