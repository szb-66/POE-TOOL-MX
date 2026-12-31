import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { getServer } from '../shared/serverMode.js'
import { PoeCnAuthService } from '../electron/modules/chaosRecipe/auth.js'
import {
  CHAOS_ERROR_CODES,
  assertNoStashPayloadError,
  parsePoeApiErrorPayload
} from '../electron/modules/chaosRecipe/errors.js'
import { PoeCnStashClient } from '../electron/modules/chaosRecipe/stashClient.js'
import { StashValuationClient } from '../electron/modules/stashValuation/stashClient.js'
import {
  installIpcErrorDiagnostics,
  shouldIgnoreRuntimeError
} from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { configurationIssueFromFailure } from '../src/domains/configurationGuide/configurationFailures.js'

function fakeSession(fetchImpl) {
  const cookies = new EventEmitter()
  cookies.get = async () => []
  cookies.set = async () => {}
  cookies.remove = async () => {}
  return {
    fetch: fetchImpl,
    cookies,
    clearStorageData: async () => {},
    clearCache: async () => {}
  }
}

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' }
})

test('PoeCnStashClient：国际服 get-stash-items 返回 HTTP 404 时映射为 STASH_NOT_FOUND 且不误判 API_INCOMPATIBLE', async () => {
  const calls = []
  const session = fakeSession(async (url, options) => {
    calls.push({ url: String(url), headers: options?.headers || {} })
    return jsonResponse({ error: { code: 1, message: 'Resource not found' } }, 404)
  })
  const client = new PoeCnStashClient({
    session,
    server: getServer('international'),
    getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
  })

  await assert.rejects(
    client.listTabs('Standard'),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.STASH_NOT_FOUND)
      assert.match(error.message, /Standard/)
      assert.match(error.message, /国际服/)
      assert.equal(error.details?.status, 404)
      assert.equal(error.details?.league, 'Standard')
      assert.equal(error.details?.apiErrorCode, 1)
      assert.equal(error.details?.apiErrorMessage, 'Resource not found')
      return true
    }
  )

  // 验证 accountName 的 #1234 被正确 URL 编码且国际服不覆写 User-Agent
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /accountName=Exile%231234/)
  assert.equal('User-Agent' in calls[0].headers, false)

  // 空赛季提示文案按服务器区分
  await assert.rejects(
    client.listTabs(''),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.NO_LEAGUE)
      assert.equal(error.message, '请选择国际服赛季')
      return true
    }
  )
})

test('PoeCnStashClient：fetchTab 404 与 HTTP 200 内嵌 Resource not found 均映射为 STASH_NOT_FOUND，HTTP 500 归类 UPSTREAM_UNAVAILABLE', async () => {
  let mode = 'tab404'
  const session = fakeSession(async () => {
    if (mode === 'tab404') {
      return jsonResponse({ error: { code: 1, message: 'Resource not found' } }, 404)
    }
    if (mode === 'okPayloadNotFound') {
      return jsonResponse({ error: { code: 1, message: 'Resource not found' } }, 200)
    }
    return jsonResponse({ error: { code: 99, message: 'Internal Error' } }, 500)
  })
  const client = new PoeCnStashClient({
    session,
    server: getServer('international'),
    getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
  })

  await assert.rejects(
    client.fetchTab('Covens', { id: 'tab-1', index: 3, name: 'Dump', supported: true }),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.STASH_NOT_FOUND)
      assert.match(error.message, /Dump/)
      assert.equal(error.details?.tabIndex, 3)
      return true
    }
  )

  mode = 'okPayloadNotFound'
  await assert.rejects(
    client.listTabs('Hardcore'),
    (error) => error.code === CHAOS_ERROR_CODES.STASH_NOT_FOUND
  )

  mode = 'server500'
  await assert.rejects(
    client.listTabs('Covens'),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE)
      assert.equal(error.details?.status, 500)
      assert.equal(error.details?.apiErrorCode, 99)
      return true
    }
  )
})

test('StashValuationClient：同步对齐国际服不覆写 User-Agent 与 HTTP 404 映射为 STASH_NOT_FOUND', async () => {
  const intlCalls = []
  const intlClient = new StashValuationClient({
    session: fakeSession(async (url, options) => {
      intlCalls.push({ url: String(url), headers: options?.headers || {} })
      if (String(url).includes('league=Broken502')) {
        return jsonResponse({ error: { code: 0, message: 'Bad Gateway' } }, 502)
      }
      return jsonResponse({ error: { code: 1, message: 'Resource not found' } }, 404)
    }),
    server: getServer('international'),
    getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#5678' })
  })

  await assert.rejects(
    intlClient.listTabs('Standard'),
    (error) => {
      assert.equal(error.code, CHAOS_ERROR_CODES.STASH_NOT_FOUND)
      assert.match(error.message, /Standard/)
      assert.equal(error.details?.status, 404)
      assert.equal(error.details?.apiErrorCode, 1)
      return true
    }
  )
  assert.equal(intlCalls.length, 1)
  assert.equal('User-Agent' in intlCalls[0].headers, false)
  assert.match(intlCalls[0].url, /accountName=Exile%235678/)

  await assert.rejects(
    intlClient.listTabs('Broken502'),
    (error) => error.code === CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE && error.details?.status === 502
  )

  const cnCalls = []
  const cnClient = new StashValuationClient({
    session: fakeSession(async (url, options) => {
      cnCalls.push({ url: String(url), headers: options?.headers || {} })
      return jsonResponse({ tabs: [{ id: 't1', n: '通货', type: 'CurrencyStash', i: 0 }] }, 200)
    }),
    server: getServer('cn'),
    getAuthStatus: () => ({ authenticated: true, accountName: '国服账号' })
  })
  const cnTabs = await cnClient.listTabs('S30 永火之咒')
  assert.equal(cnTabs.length, 1)
  assert.match(cnCalls[0].headers['User-Agent'], /exile-helper/i)
})

test('PoeCnAuthService：若 /api/profile 拆分返回 name 与 discriminator 时自动补齐 #discriminator', async () => {
  const intl = getServer('international')
  const authSplit = new PoeCnAuthService({
    session: fakeSession(async () => jsonResponse({ uuid: 'u-1', name: 'Exile', discriminator: '4321' })),
    server: intl,
    BrowserWindow: class {}
  })
  const statusSplit = await authSplit.validate('web')
  assert.equal(statusSplit.accountName, 'Exile#4321')

  const authCombined = new PoeCnAuthService({
    session: fakeSession(async () => jsonResponse({ uuid: 'u-2', name: 'Exile#9999', discriminator: '9999' })),
    server: intl,
    BrowserWindow: class {}
  })
  const statusCombined = await authCombined.validate('web')
  assert.equal(statusCombined.accountName, 'Exile#9999')
})

test('ErrorDiagnosticsReporter 与配置纠错：STASH_NOT_FOUND 归类为预期业务态不触发故障上报，且指向赛季纠错', async () => {
  assert.equal(
    shouldIgnoreRuntimeError({ errorCode: 'STASH_NOT_FOUND', message: '未找到仓库数据' }),
    true
  )
  assert.equal(
    shouldIgnoreRuntimeError({ errorCode: 'UPSTREAM_UNAVAILABLE', message: '国际服接口返回 HTTP 500' }),
    false
  )

  const recorded = []
  const handlers = new Map()
  const fakeIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn)
    }
  }
  installIpcErrorDiagnostics(fakeIpcMain, {
    recordRuntimeError: (entry) => { recorded.push(entry) }
  })

  fakeIpcMain.handle('chaos-recipe-list-tabs', async (_e, league) => {
    if (league === 'Standard') {
      return {
        success: false,
        error: { code: CHAOS_ERROR_CODES.STASH_NOT_FOUND, message: '未找到当前账号在「Standard」赛季的国际服仓库数据' }
      }
    }
    return {
      success: false,
      error: { code: CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE, message: '国际服接口返回 HTTP 500' }
    }
  })

  await handlers.get('chaos-recipe-list-tabs')({}, 'Standard')
  assert.equal(recorded.length, 0)

  await handlers.get('chaos-recipe-list-tabs')({}, 'Broken')
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].errorCode, 'UPSTREAM_UNAVAILABLE')
  assert.equal(recorded[0].moduleKey, 'stash_trade')

  const issue = configurationIssueFromFailure({
    moduleId: 'shop',
    actionId: 'start',
    failureCode: CHAOS_ERROR_CODES.STASH_NOT_FOUND,
    message: '未找到当前账号在「Standard」赛季的国际服仓库数据'
  })
  assert.ok(issue)
  assert.equal(issue.id, 'account.league')
})

test('P1 回归：网关 HTML 404、空 body 404 与非 code=1 错误码 404 保持 API_INCOMPATIBLE 且不被遥测吞掉', async () => {
  const cases = [
    {
      label: 'HTML 404',
      response: () => new Response('<!DOCTYPE html><html><title>404 Not Found</title></html>', {
        status: 404,
        headers: { 'content-type': 'text/html' }
      })
    },
    {
      label: '空 body 404',
      response: () => new Response('', { status: 404 })
    },
    {
      label: '非 code=1 错误码 404',
      response: () => jsonResponse({ error: { code: 2, message: 'Invalid query' } }, 404)
    },
    {
      label: 'code="" 非缺资源 404',
      response: () => jsonResponse({ error: { code: '', message: 'Endpoint removed' } }, 404)
    }
  ]

  for (const item of cases) {
    const chaosClient = new PoeCnStashClient({
      session: fakeSession(async () => item.response()),
      server: getServer('international'),
      getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
    })
    await assert.rejects(
      chaosClient.listTabs('Standard'),
      (error) => {
        assert.equal(error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${item.label} listTabs 应保持 API_INCOMPATIBLE`)
        assert.equal(error.details?.status, 404)
        return true
      }
    )
    await assert.rejects(
      chaosClient.fetchTab('Standard', { id: 't1', index: 0, name: 'Dump', supported: true }),
      (error) => {
        assert.equal(error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${item.label} fetchTab 应保持 API_INCOMPATIBLE`)
        assert.equal(error.details?.status, 404)
        return true
      }
    )

    const valuationClient = new StashValuationClient({
      session: fakeSession(async () => item.response()),
      server: getServer('international'),
      getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
    })
    await assert.rejects(
      valuationClient.listTabs('Standard'),
      (error) => {
        assert.equal(error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${item.label} valuation listTabs 应保持 API_INCOMPATIBLE`)
        assert.equal(error.details?.status, 404)
        return true
      }
    )
    await assert.rejects(
      valuationClient.fetchTabWithRetry('Standard', { id: 't1', index: 0, name: 'Dump' }, 'Exile#1234'),
      (error) => {
        assert.equal(error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${item.label} valuation fetchTab 应保持 API_INCOMPATIBLE`)
        assert.equal(error.details?.status, 404)
        return true
      }
    )
  }

  // 端到端验证：HTML 404 经 IPC 包装后仍被遥测采集，而 code=1 Resource not found 404 被过滤
  const recorded = []
  const handlers = new Map()
  const fakeIpcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  installIpcErrorDiagnostics(fakeIpcMain, {
    recordRuntimeError: (entry) => { recorded.push(entry) }
  })

  const htmlClient = new PoeCnStashClient({
    session: fakeSession(async () => new Response('<html>404 Not Found</html>', { status: 404 })),
    server: getServer('international'),
    getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
  })
  const notFoundClient = new PoeCnStashClient({
    session: fakeSession(async () => jsonResponse({ error: { code: 1, message: 'Resource not found' } }, 404)),
    server: getServer('international'),
    getAuthStatus: () => ({ authenticated: true, accountName: 'Exile#1234' })
  })

  fakeIpcMain.handle('chaos-recipe-list-tabs', async (_e, mode) => {
    try {
      const client = mode === 'html404' ? htmlClient : notFoundClient
      return { success: true, data: await client.listTabs('Standard') }
    } catch (error) {
      return { success: false, error: error.toJSON() }
    }
  })

  const resNotFound = await handlers.get('chaos-recipe-list-tabs')({}, 'resource404')
  assert.equal(resNotFound.success, false)
  assert.equal(resNotFound.error.code, CHAOS_ERROR_CODES.STASH_NOT_FOUND)
  assert.equal(recorded.length, 0)

  const resHtml = await handlers.get('chaos-recipe-list-tabs')({}, 'html404')
  assert.equal(resHtml.success, false)
  assert.equal(resHtml.error.code, CHAOS_ERROR_CODES.API_INCOMPATIBLE)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].errorCode, CHAOS_ERROR_CODES.API_INCOMPATIBLE)
  assert.equal(recorded[0].moduleKey, 'stash_trade')
})

test('P2 回归：parsePoeApiErrorPayload 不把 null/空串/布尔值误转为 0，且默认 serverLabel 不拼接“官网官网”', () => {
  assert.equal(parsePoeApiErrorPayload(JSON.stringify({ error: { code: null, message: '' } })), null)
  assert.equal(parsePoeApiErrorPayload(JSON.stringify({ error: { code: '', message: '' } })), null)
  assert.equal(parsePoeApiErrorPayload(JSON.stringify({ error: { code: false, message: '' } })), null)
  assert.equal(parsePoeApiErrorPayload(JSON.stringify({ error: { code: true, message: '' } })), null)
  assert.deepEqual(
    parsePoeApiErrorPayload(JSON.stringify({ error: { code: null, message: 'Resource not found' } })),
    { code: undefined, message: 'Resource not found' }
  )
  assert.deepEqual(
    parsePoeApiErrorPayload(JSON.stringify({ error: { code: 0, message: 'Zero code' } })),
    { code: 0, message: 'Zero code' }
  )
  assert.deepEqual(
    parsePoeApiErrorPayload(JSON.stringify({ error: { code: '1', message: 'Resource not found' } })),
    { code: 1, message: 'Resource not found' }
  )

  assert.throws(
    () => assertNoStashPayloadError({ error: { code: 6, message: 'Forbidden' } }),
    (error) => {
      assert.equal(error.code, 'ACCESS_DENIED')
      assert.doesNotMatch(error.message, /官网官网/)
      assert.match(error.message, /^官网拒绝访问仓库接口/)
      return true
    }
  )
  assert.throws(
    () => assertNoStashPayloadError({ error: { code: 6, message: 'Forbidden' } }, { serverLabel: '国际服' }),
    (error) => {
      assert.equal(error.code, 'ACCESS_DENIED')
      assert.match(error.message, /^国际服官网拒绝访问仓库接口/)
      return true
    }
  )
})
