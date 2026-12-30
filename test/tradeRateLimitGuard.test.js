import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'

import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import {
  PoeCnTradeClient,
  parseRateLimitHeaders,
  resolveRateLimitScope
} from '../electron/modules/priceCheck/client.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { ValuableBasesMarketPricer } from '../electron/modules/valuableBases/marketPricing.js'
import { BeastMarketService } from '../electron/modules/beastMarket/service.js'
import { createPobTradeRequester } from '../electron/modules/pobAdvisor/tradeRequest.js'
import { TradeAdvisor } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { StashValuationService } from '../electron/modules/stashValuation/service.js'
import { PriceTaskRunner } from '../electron/modules/cnPriceDb/priceTaskRunner.js'
import { ChallengeMarketQueryService } from '../electron/modules/challenges/marketQueryService.js'
import { ADVISOR_ERROR_CODES } from '../shared/pobAdvisor.js'
import { serverContext } from '../shared/serverMode.js'
import {
  formatPriceCheckRateLimit,
  formatRateLimitDuration
} from '../src/domains/priceCheck/priceCheckErrorGuide.js'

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

function makeJsonResponse(payload, { status = 200, headers = {} } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => map.get(String(name || '').toLowerCase()) ?? null
    },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  }
}

test('限流规则解析与透传：区分 ip / account / mixed / unknown，HTTP 429 与本地冷却门禁一致透传', async () => {
  assert.equal(resolveRateLimitScope(['ip']), 'ip')
  assert.equal(resolveRateLimitScope(['Account']), 'account')
  assert.equal(resolveRateLimitScope(['ip', 'account']), 'mixed')
  assert.equal(resolveRateLimitScope([]), 'unknown')

  const mixedHeaders = new Headers({
    'x-rate-limit-rules': 'Account,Ip',
    'x-rate-limit-account': '5:10:60',
    'x-rate-limit-account-state': '6:10:60',
    'x-rate-limit-ip': '45:300:3600',
    'x-rate-limit-ip-state': '46:300:3348'
  })
  const parsedMixed = parseRateLimitHeaders(mixedHeaders, 10_000)
  assert.deepEqual([...parsedMixed.activePenaltyRules].sort(), ['account', 'ip'])
  assert.equal(parsedMixed.rateLimitScope, 'mixed')
  assert.equal(parsedMixed.maxActivePenaltySec, 3348)

  // 1. 国际服 IP 限流（3348s）-> 首次 429 与后续 localCooldown 均透传 rateLimitRules=['ip'] & rateLimitScope='ip'
  let now = 100_000
  let fetchCalls = 0
  const ipClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async () => {
        fetchCalls += 1
        if (fetchCalls === 1) {
          return makeJsonResponse(
            { error: { message: 'Rate limit exceeded' } },
            {
              status: 429,
              headers: {
                'retry-after': '3348',
                'x-rate-limit-rules': 'Account,Ip',
                'x-rate-limit-account': '5:10:60',
                'x-rate-limit-account-state': '1:10:0',
                'x-rate-limit-ip': '45:300:3600',
                'x-rate-limit-ip-state': '46:300:3348'
              }
            }
          )
        }
        return makeJsonResponse({ id: 'ok-after-cooldown', total: 0, result: [] })
      }
    }
  })

  await assert.rejects(
    () => ipClient.search('Mirage', { query: {} }),
    (err) => {
      assert.equal(err.code, CHAOS_ERROR_CODES.RATE_LIMITED)
      assert.equal(err.details.retryAfter, 3348)
      assert.equal(err.details.localCooldown, undefined)
      assert.deepEqual(err.details.rateLimitRules, ['ip'])
      assert.equal(err.details.rateLimitScope, 'ip')
      return true
    }
  )
  assert.equal(fetchCalls, 1)

  now += 48_000
  await assert.rejects(
    () => ipClient.search('Mirage', { query: {} }),
    (err) => {
      assert.equal(err.code, CHAOS_ERROR_CODES.RATE_LIMITED)
      assert.equal(err.details.localCooldown, true)
      assert.equal(err.details.retryAfter, 3300)
      assert.deepEqual(err.details.rateLimitRules, ['ip'])
      assert.equal(err.details.rateLimitScope, 'ip')
      return true
    }
  )
  assert.equal(fetchCalls, 1, '本地冷却期严禁再次打网')

  // 冷却到期后恢复并清空冷却元数据
  now += 3_300_000
  const recovered = await ipClient.search('Mirage', { query: {} })
  assert.equal(recovered.id, 'ok-after-cooldown')
  assert.equal(ipClient.getRateLimitCooldownInfo('search'), null)

  // 2. 账号限流（account）-> 同样在 HTTP 429 与本地冷却门禁准确透传
  let accNow = 200_000
  const accClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => accNow,
    session: {
      fetch: async () => makeJsonResponse(
        { error: { message: 'Rate limit exceeded' } },
        {
          status: 429,
          headers: {
            'retry-after': '45',
            'x-rate-limit-rules': 'Account,Ip',
            'x-rate-limit-account': '5:10:60',
            'x-rate-limit-account-state': '6:10:45',
            'x-rate-limit-ip': '45:300:3600',
            'x-rate-limit-ip-state': '10:300:0'
          }
        }
      )
    }
  })

  await assert.rejects(
    () => accClient.search('Mirage', { query: {} }),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details.rateLimitScope === 'account' && err.details.rateLimitRules.includes('account')
  )
  accNow += 5_000
  await assert.rejects(
    () => accClient.search('Mirage', { query: {} }),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details.localCooldown === true && err.details.retryAfter === 40 && err.details.rateLimitScope === 'account'
  )
})

test('浮窗限流提示文案与分钟化倒计时：国际服 IP 限流提示切节点、账号限流区分提示与 SSR 渲染验收', async (t) => {
  // 1. 分钟化倒计时边界
  assert.equal(formatRateLimitDuration(45), '45 秒')
  assert.equal(formatRateLimitDuration(120), '120 秒')
  assert.equal(formatRateLimitDuration(121), '约 2 分钟（121 秒）')
  assert.equal(formatRateLimitDuration(3348), '约 56 分钟（3348 秒）')

  // 2. 国际服命中 ip 规则
  const intlIpMsg = formatPriceCheckRateLimit(
    { code: 'RATE_LIMITED', details: { retryAfter: 3348, rateLimitRules: ['ip'], rateLimitScope: 'ip' } },
    { serverId: 'international' }
  )
  assert.match(intlIpMsg, /当前出口 IP 已被国际服市集限流（常见于共享加速器\/代理节点），建议切换节点后重试/)
  assert.match(intlIpMsg, /约 56 分钟（3348 秒）/)

  // 3. 国际服未标明规则但惩罚 >= 300s 且未命中 account：仍提示切节点
  const intlLongUnknownMsg = formatPriceCheckRateLimit(
    { code: 'RATE_LIMITED', details: { retryAfter: 600, rateLimitRules: [], rateLimitScope: 'unknown' } },
    { serverId: 'international' }
  )
  assert.match(intlLongUnknownMsg, /当前出口 IP 已被国际服市集限流（常见于共享加速器\/代理节点），建议切换节点后重试/)
  assert.match(intlLongUnknownMsg, /约 10 分钟（600 秒）/)

  // 4. 命中 account 规则（即使在国际服且 >= 300s）：提示账号请求过频，不误导切节点
  const intlAccountMsg = formatPriceCheckRateLimit(
    { code: 'RATE_LIMITED', details: { retryAfter: 360, rateLimitRules: ['account'], rateLimitScope: 'account' } },
    { serverId: 'international' }
  )
  assert.match(intlAccountMsg, /当前账号短时间内请求过频，请稍后再试/)
  assert.match(intlAccountMsg, /约 6 分钟（360 秒）/)
  assert.doesNotMatch(intlAccountMsg, /切换节点/)

  // 5. 国服未区分规则时保持简洁官方限流提示并支持分钟化
  const cnLongMsg = formatPriceCheckRateLimit(
    { code: 'RATE_LIMITED', details: { retryAfter: 300 } },
    { serverId: 'cn' }
  )
  assert.match(cnLongMsg, /官方接口限制请求频率/)
  assert.match(cnLongMsg, /约 5 分钟（300 秒）/)
  assert.doesNotMatch(cnLongMsg, /国际服/)

  // 6. SSR 渲染 PriceCheckOverlayView.vue 核验国际服模式真实输出
  const server = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(async () => { await server.close() })

  const [{ currentServer }, { default: PriceCheckOverlayView }] = await Promise.all([
    server.ssrLoadModule('/src/utils/serverContext.js'),
    server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')
  ])
  const prevServerId = currentServer.id
  currentServer.id = 'international'
  t.after(() => { currentServer.id = prevServerId })

  const app = createSSRApp({
    render: () => h(PriceCheckOverlayView, {
      previewMode: true,
      previewState: {
        status: 'error',
        error: {
          code: 'RATE_LIMITED',
          message: '国际服交易接口已限制请求频率，请在 3348 秒后重试',
          details: { retryAfter: 3348, rateLimitRules: ['ip'], rateLimitScope: 'ip', localCooldown: true }
        }
      }
    })
  })
  app.use(createPinia())
  for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
    app.component(name, { render() { return h('div', this.$slots.default?.()) } })
  }
  const $ = load(await renderToString(app))
  const renderedText = $('.error-state-text').text().trim()
  assert.match(renderedText, /当前出口 IP 已被国际服市集限流（常见于共享加速器\/代理节点），建议切换节点后重试/)
  assert.match(renderedText, /约 56 分钟（3348 秒）/)
})

test('PriceCheckService.getStatus() 无后台 D:C 刷新副作用；poe.ninja 不通时杜绝后台 12 请求风暴且冷却 >= 10 分钟', async () => {
  let now = 1_000_000
  let providerCalls = 0
  let exchangeCalls = 0
  let searchCalls = 0
  let fetchCalls = 0
  let authStatus = { authenticated: false, accountName: '' }
  const authListeners = new Set()

  const service = new PriceCheckService({
    server: INTL_SERVER,
    now: () => now,
    distributionWait: async () => {},
    auth: {
      getStatus: () => ({ ...authStatus }),
      registerCacheClearer: () => {},
      subscribe: (fn) => {
        authListeners.add(fn)
        return () => authListeners.delete(fn)
      }
    },
    client: {
      server: INTL_SERVER,
      clearCache() {},
      isRateLimited: () => false,
      isForegroundBusy: () => false,
      getRecommendedDelayMs: () => 0,
      exchange: async () => {
        exchangeCalls += 1
        return { id: 'ex-empty', total: 0, result: {} }
      },
      search: async () => {
        searchCalls += 1
        return { id: 's-empty', total: 0, result: [] }
      },
      fetch: async () => {
        fetchCalls += 1
        return { result: [] }
      }
    },
    catalog: { items: [], stats: [], currencyLabels: {} },
    catalogStatus: { provider: 'bundled', counts: { stats: 0 } },
    dcRateProvider: async () => {
      providerCalls += 1
      throw new Error('poe.ninja unreachable')
    }
  })

  // 1. 直接设置赛季后反复调用只读 getStatus()（即便跨过多个冷却周期）：零网络副作用
  service.runtime.league = 'Mirage'
  for (let i = 0; i < 5; i += 1) {
    now += 120_000
    service.getStatus()
  }
  await new Promise((r) => setImmediate(r))
  assert.equal(providerCalls, 0, '只读 getStatus() 绝不可触发 dcRateProvider')
  assert.equal(exchangeCalls + searchCalls + fetchCalls, 0, '只读 getStatus() 绝不可触发官方市集请求')

  // 2. 显式赛季变更 updateRuntime：仅尝试 dcRateProvider，绝不静默回退官方市集
  service.updateRuntime({ enabled: true, league: 'Settlers' })
  if (service.dcRatePending) await service.dcRatePending
  assert.equal(providerCalls, 1)
  assert.equal(exchangeCalls + searchCalls + fetchCalls, 0, '后台刷新关闭 allowTradeSampleFallback，poe.ninja 不通时零市集请求')

  // 反复 getStatus() 依然零副作用
  now += 5 * 60_000
  service.getStatus()
  service.getStatus()
  await new Promise((r) => setImmediate(r))
  assert.equal(providerCalls, 1)
  assert.equal(exchangeCalls + searchCalls + fetchCalls, 0)

  // 3. 登录完成事件触发一次后台刷新（仍不打官方市集）
  authStatus = { authenticated: true, accountName: 'ExileOne' }
  for (const fn of authListeners) fn({ ...authStatus })
  if (service.dcRatePending) await service.dcRatePending
  assert.equal(providerCalls, 2)
  assert.equal(exchangeCalls + searchCalls + fetchCalls, 0)

  // 4. 显式调用 refreshDcRate（允许兜底采样）：最多 1 次轻量 exchange('online')，且失败后冷却 >= 10 分钟
  now += 2 * 60_000
  await service.refreshDcRate('Settlers')
  assert.equal(providerCalls, 3)
  assert.equal(exchangeCalls, 1, '静默兜底最多仅发 1 次轻量 exchange')
  assert.equal(searchCalls, 0, '静默兜底不得再级联 search/fetch 连发 12 请求')
  assert.equal(fetchCalls, 0)

  // 仅过 2 分钟（已过 60s provider 冷却，但未满 10 分钟市集采样冷却）：可重试 poe.ninja，但不重复打官方市集
  now += 2 * 60_000
  await service.refreshDcRate('Settlers')
  assert.equal(providerCalls, 4)
  assert.equal(exchangeCalls, 1, '市集采样失败冷却 10 分钟内不得重复打官方市集')
})

test('两处批量核价（值钱底材改造 & 野兽行情）遇短 429（retryAfter <= 15s）立即中止并保留已核结果与倒计时', async () => {
  // 1. ValuableBasesMarketPricer.runBatchAltChecks
  let vbSearchCalls = 0
  const vbWaits = []
  const vbProgress = []
  const vbPricer = new ValuableBasesMarketPricer({
    server: CN_SERVER,
    getAuthStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'me' }),
    getCatalog: () => ({
      stats: [{
        label: '移动速度提高 #%',
        matchers: ['移动速度提高 #%'],
        ids: { explicit: 'explicit.stat_2250533757' }
      }]
    }),
    waitImpl: async (ms) => { vbWaits.push(ms) },
    client: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => {
        vbSearchCalls += 1
        if (vbSearchCalls === 1) return { id: 'qvb1', total: 3, result: ['id1', 'id2', 'id3'] }
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '国服交易接口已限制请求频率，请在 5 秒后重试', {
          retryAfter: 5,
          retryAt: Date.now() + 5000
        })
      },
      fetch: async () => ({
        result: [
          { id: 'id1', listing: { account: { name: 's1' }, price: { amount: 50, currency: 'chaos' } }, item: { ilvl: 85 } },
          { id: 'id2', listing: { account: { name: 's2' }, price: { amount: 60, currency: 'chaos' } }, item: { ilvl: 85 } },
          { id: 'id3', listing: { account: { name: 's3' }, price: { amount: 70, currency: 'chaos' } }, item: { ilvl: 85 } }
        ]
      })
    }
  })

  const makeComboItem = (id, title) => ({
    combo: { id, title, baseNameCn: '水银药剂', baseNameEn: 'Quicksilver Flask', minItemLevel: 85 },
    resolvedTargets: [{ groupId: 'FlaskIncreasedMovementSpeed', effectKey: '移动速度提高 #%', minValues: [12] }],
    itemClass: 'Utility Flasks'
  })

  const vbRes = await vbPricer.runBatchAltChecks({
    items: [makeComboItem('c1', '组合1'), makeComboItem('c2', '组合2'), makeComboItem('c3', '组合3')],
    rarityMode: 'magic',
    league: 'S31赛季',
    chaosPerDivine: 200,
    onProgress: (ev) => vbProgress.push(ev)
  })
  assert.equal(vbSearchCalls, 2, '第 2 项触发短 429 后应立即中止，不得继续查第 3 项')
  assert.equal(vbWaits.some((ms) => ms >= 5000), false, '遇短 429 不得等待几秒后继续连打')
  assert.ok(vbRes.results.c1, '第 1 项已核结果必须保留')
  assert.equal(vbRes.results.c3, undefined)
  assert.equal(vbRes.errors.c2?.code, CHAOS_ERROR_CODES.RATE_LIMITED)
  assert.equal(vbRes.rateLimited, true)
  assert.equal(vbRes.retryAfterSec, 5)
  assert.ok(vbRes.retryAtMs > 0)
  assert.equal(vbProgress.at(-1)?.rateLimited, true)
  assert.equal(vbProgress.at(-1)?.retryAfterSec, 5)

  // 2. BeastMarketService.batchCheckBeasts
  let beastSearchCalls = 0
  const beastWaits = []
  const beastProgress = []
  const beastService = new BeastMarketService({
    server: serverContext('cn'),
    auth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'me' }) },
    waitImpl: async (ms) => { beastWaits.push(ms) },
    cnPriceDbProvider: {
      async fetchLeaguePrices() { return { provider: 'cn-price-db', chaosPerDivine: 200, snapshotAvailable: true, indexes: { exactByName: {} } } },
      getCachedSnapshotSync() { return { schemaVersion: 1, currency: { divineChaosRate: 200 }, crowdsourcedByKeyByLeague: {} } }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => {
        beastSearchCalls += 1
        if (beastSearchCalls === 1) return { id: 'qb1', total: 3, result: ['b1', 'b2', 'b3'] }
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '国服交易接口已限制请求频率，请在 6 秒后重试', {
          retryAfter: 6,
          retryAt: Date.now() + 6000
        })
      },
      fetch: async () => ({
        result: [
          { id: 'b1', listing: { account: { name: 'a1' }, price: { amount: 100, currency: 'chaos' } } },
          { id: 'b2', listing: { account: { name: 'a2' }, price: { amount: 120, currency: 'chaos' } } },
          { id: 'b3', listing: { account: { name: 'a3' }, price: { amount: 140, currency: 'chaos' } } }
        ]
      })
    }
  })
  beastService.onProgress((ev) => beastProgress.push(ev))

  const beastRes = await beastService.batchCheckBeasts({
    beastIds: ['Black_Mórrigan', 'Wild_Bristle_Matron', 'Craicic_Croaker'],
    mode: 'explicit',
    force: true,
    league: 'S31赛季'
  })
  assert.equal(beastSearchCalls, 2, '野兽批量核价第 2 只遇短 429 必须立即中止，不得继续查第 3 只')
  assert.equal(beastWaits.some((ms) => ms >= 6000), false, '野兽批量核价遇短 429 不得等待后继续连打')
  assert.equal(beastRes.checkedCount, 1)
  assert.ok(beastRes.results.Black_Mórrigan, '第 1 只已核野兽结果必须保留')
  assert.equal(beastRes.results.Craicic_Croaker, undefined)
  assert.equal(beastRes.errors.Wild_Bristle_Matron?.code, CHAOS_ERROR_CODES.RATE_LIMITED)
  assert.equal(beastRes.rateLimited, true)
  assert.equal(beastRes.retryAfterSec, 6)
  assert.ok(beastRes.retryAtMs > 0)
  assert.equal(beastProgress.at(-1)?.rateLimited, true)
  assert.equal(beastProgress.at(-1)?.retryAfterSec, 6)
})

test('PoB 寻装前台活跃标记：请求期间触发前台抢占、异常后 finally 必释放，并兼容无此方法的 mock', async () => {
  let fgEvents = 0
  let busyDuringFetch = false
  let now = 500_000

  const realClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async (url) => {
        busyDuringFetch = realClient.isForegroundBusy()
        if (url.includes('/search/')) {
          return makeJsonResponse({ id: 'q-pob-1', total: 1, result: ['item1'] })
        }
        return makeJsonResponse(
          { error: { message: 'Rate limit exceeded' } },
          {
            status: 429,
            headers: {
              'retry-after': '120',
              'x-rate-limit-rules': 'Ip',
              'x-rate-limit-ip': '15:60:120',
              'x-rate-limit-ip-state': '16:60:120'
            }
          }
        )
      }
    }
  })
  realClient.onForegroundActivity(() => { fgEvents += 1 })

  const requester = createPobTradeRequester({ tradeClient: realClient, server: INTL_SERVER, retryDelaysMs: [0] })
  assert.equal(realClient.isForegroundBusy(), false)

  const searchRes = await requester.search('Mirage', { query: { name: "Watcher's Eye" } })
  assert.equal(searchRes.id, 'q-pob-1')
  assert.equal(busyDuringFetch, true, 'PoB 发起 search 期间 tradeClient.isForegroundBusy() 必须为 true')
  assert.equal(realClient.isForegroundBusy(), false, '请求完成后 finally 必须释放前台活跃计数')
  assert.equal(fgEvents, 1, 'PoB 发起请求必须触发前台抢占监听以中止后台任务')
  assert.equal(realClient.msSinceForegroundActivity(), 0)

  // 请求抛出 HTTP 429 时：finally 依然可靠释放，且透传 rateLimitRules/rateLimitScope
  busyDuringFetch = false
  await assert.rejects(
    () => requester.fetch('q-pob-1', ['item1'], { league: 'Mirage' }),
    (err) => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED)
      assert.deepEqual(err.details?.rateLimitRules, ['ip'])
      assert.equal(err.details?.rateLimitScope, 'ip')
      return true
    }
  )
  assert.equal(busyDuringFetch, true)
  assert.equal(realClient.isForegroundBusy(), false, '抛错后 finally 仍必须将 activeForegroundCount 归零')
  assert.equal(realClient.getRateLimitCooldownInfo('fetch')?.rateLimitScope, 'ip')

  // 兼容无 _beginForegroundActivity / _endForegroundActivity 的极简 mock tradeClient
  const minimalMockClient = {
    origin: 'https://www.pathofexile.com',
    session: {
      fetch: async () => makeJsonResponse({ id: 'q-minimal', total: 0, result: [] })
    }
  }
  const minimalRequester = createPobTradeRequester({ tradeClient: minimalMockClient, server: INTL_SERVER, retryDelaysMs: [0] })
  const minimalRes = await minimalRequester.search('Mirage', { query: {} })
  assert.equal(minimalRes.id, 'q-minimal')
})

test('长滑窗耗尽保护：getRecommendedDelayMs 按真实剩余滑窗返回且不影响正常未耗尽前台速度，调用方识别后主动退避', async () => {
  let now = 1_000_000
  const client = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: { fetch: async () => makeJsonResponse({ id: 'q-fast', total: 0, result: [] }) }
  })

  // 1. 正常未耗尽滑窗：保持基础延迟（绝不拖慢正常查价）
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Account,Ip',
    'x-rate-limit-account': '5:10:60,15:60:300,30:300:1800',
    'x-rate-limit-account-state': '1:10:0,3:60:0,5:300:0'
  }), now)
  assert.equal(client.getRecommendedDelayMs('search'), 850)

  // 2. 60s 长滑窗桶耗尽（remaining === 0）：不再截断为 12s，返回真实剩余滑窗 55000ms
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Account',
    'x-rate-limit-account': '5:10:60,15:60:300',
    'x-rate-limit-account-state': '2:10:0,15:60:0'
  }), now)
  now += 5_000
  assert.equal(client.getRecommendedDelayMs('search'), 55_000)

  // 3. 300s 超长滑窗桶耗尽：返回真实剩余滑窗 290000ms
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '30:300:1800',
    'x-rate-limit-ip-state': '30:300:0'
  }), now)
  now += 10_000
  assert.equal(client.getRecommendedDelayMs('search'), 290_000)

  // 4. PriceTaskRunner 在长滑窗耗尽时直接退避，不领取派单、不打网
  let claimCalls = 0
  const runner = new PriceTaskRunner({
    server: INTL_SERVER,
    enabledOverride: true,
    cloudClient: {
      request: async () => {
        claimCalls += 1
        return { ok: true, tasks: [] }
      }
    },
    tradeClient: client,
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'Mirage', accountName: 'me' }) },
    getLeague: () => 'Mirage',
    now: () => now
  })
  const cycleRes = await runner.runOnce()
  assert.equal(cycleRes.outcome, 'trade_rate_limited')
  assert.equal(claimCalls, 0, '长滑窗耗尽时后台派单应直接退避，绝不领取任务或撞 429')

  // 5. ChallengeMarketQueryService 识别长等待直接抛 RATE_LIMITED（localCooldown），不死等 290s
  let challengeSearchCalls = 0
  const challengeSvc = new ChallengeMarketQueryService({
    server: INTL_SERVER,
    auth: { getStatus: () => ({ authenticated: true, league: 'Mirage', accountName: 'me' }) },
    now: () => now,
    waitImpl: async () => { throw new Error('不应进入 290s 盲等') },
    tradeClient: {
      getRecommendedDelayMs: () => client.getRecommendedDelayMs('search'),
      isRateLimited: () => false,
      search: async () => {
        challengeSearchCalls += 1
        return { id: 'never', result: [] }
      },
      fetch: async () => ({ result: [] })
    }
  })
  await assert.rejects(
    () => challengeSvc._executeSearchAndFetch(
      { query: {} },
      {
        league: 'Mirage',
        accountName: 'me',
        chaosPerDivine: 200
      }
    ),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details?.localCooldown === true && err.details?.retryAfter === 290
  )
  assert.equal(challengeSearchCalls, 0)
})

test('盲审 P1-1 回归：TradeAdvisor 在长滑窗耗尽或 429 冷却期立即抛 TRADE_RATE_LIMITED，绝不静默死等', async () => {
  let now = 2_000_000
  let fetchCalls = 0
  const client = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async () => {
        fetchCalls += 1
        return makeJsonResponse({ id: 'q-never', total: 0, result: [] })
      }
    }
  })

  const advisor = new TradeAdvisor({
    tradeClient: client,
    server: INTL_SERVER,
    now: () => now,
    waitImpl: async () => { throw new Error('超长等待必须直接拦截，不应进入 waitImpl 死等') }
  })

  // 1. 60s 长滑窗耗尽：executeSearchAndFetch（hasPriorSearch=true）直接抛 TRADE_RATE_LIMITED，不等待 55s
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Account',
    'x-rate-limit-account': '15:60:300',
    'x-rate-limit-account-state': '15:60:0'
  }), now)
  now += 5_000
  await assert.rejects(
    () => advisor.executeSearchAndFetch({
      league: 'Mirage',
      queryPayload: { query: {} },
      maxFetch: 10,
      seenListingIds: new Set(),
      slotName: 'Gloves',
      routeLabel: 'Path A',
      hasPriorSearch: true
    }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED && err.details?.localCooldown === true && err.details?.retryAfter === 55
  )
  assert.equal(fetchCalls, 0)

  // 2. 429 冷却期（3348s IP 限流）：直接透传 rateLimitRules=['ip'] 与 rateLimitScope='ip'
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '45:300:3600',
    'x-rate-limit-ip-state': '46:300:3348'
  }), now)
  await assert.rejects(
    () => advisor.executeSearchAndFetch({
      league: 'Mirage',
      queryPayload: { query: {} },
      maxFetch: 10,
      seenListingIds: new Set(),
      slotName: 'Gloves',
      routeLabel: 'Path A',
      hasPriorSearch: true
    }),
    (err) => (
      err.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED &&
      err.details?.localCooldown === true &&
      err.details?.retryAfter === 3348 &&
      err.details?.rateLimitScope === 'ip' &&
      Array.isArray(err.details?.rateLimitRules) &&
      err.details.rateLimitRules.includes('ip')
    )
  )
  assert.equal(fetchCalls, 0)

  // 3. scanTopSlots 槽位间冷却期检测长滑窗耗尽：第 1 槽完成后不死等 290s，立即抛 TRADE_RATE_LIMITED
  let slotScanCalls = 0
  const topAdvisor = new TradeAdvisor({
    tradeClient: {
      origin: INTL_SERVER.origin,
      isRateLimited: () => false,
      getRecommendedDelayMs: () => (slotScanCalls >= 1 ? 290_000 : 0)
    },
    server: INTL_SERVER,
    now: () => now,
    waitImpl: async () => { throw new Error('scanTopSlots 不应死等 290s') }
  })
  topAdvisor.scanSlot = async ({ slotName }) => {
    slotScanCalls += 1
    return { slotName, ok: true }
  }
  await assert.rejects(
    () => topAdvisor.scanTopSlots({
      runtime: {},
      session: {
        localOptimizations: {
          slotWeights: [
            { slotName: 'Gloves', potentialScore: 10 },
            { slotName: 'Boots', potentialScore: 8 }
          ]
        }
      },
      league: 'Mirage',
      count: 2
    }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED && err.details?.retryAfter === 290
  )
  assert.equal(slotScanCalls, 1)

  // 4. fetch 第二批（offset > 0）遇到 fetch 长滑窗耗尽：立即抛 TRADE_RATE_LIMITED，不死等
  let fetchBatchCalls = 0
  const fetchClient = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async (url) => {
        if (url.includes('/search/')) {
          return makeJsonResponse({
            id: 'q-fetch-limit',
            total: 12,
            result: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'a12']
          })
        }
        fetchBatchCalls += 1
        return makeJsonResponse(
          { result: [{ id: 'a1' }] },
          {
            headers: {
              'x-rate-limit-rules': 'Account',
              'x-rate-limit-account': '12:60:300',
              'x-rate-limit-account-state': '12:60:0'
            }
          }
        )
      }
    }
  })
  const fetchAdvisor = new TradeAdvisor({
    tradeClient: fetchClient,
    server: INTL_SERVER,
    now: () => now,
    waitImpl: async () => { throw new Error('fetch 长滑窗耗尽不应死等 60s') }
  })
  await assert.rejects(
    () => fetchAdvisor.executeSearchAndFetch({
      league: 'Mirage',
      queryPayload: { query: {} },
      maxFetch: 12,
      seenListingIds: new Set(),
      slotName: 'Ring 1',
      routeLabel: 'Path A',
      hasPriorSearch: false
    }),
    (err) => err.code === ADVISOR_ERROR_CODES.TRADE_RATE_LIMITED && err.details?.retryAfter === 60
  )
  assert.equal(fetchBatchCalls, 1)
})

test('盲审 P1-2 回归：StashValuationService 查实价遇限流/长滑窗立即抛 RATE_LIMITED 并释放 liveMarketQueue', async () => {
  let now = 3_000_000
  let searchCalls = 0
  let waitCalls = 0
  const client = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async (url) => {
        if (url.includes('/search/')) {
          searchCalls += 1
          return makeJsonResponse({ id: 'q-stash-ok', total: 3, result: ['s1', 's2', 's3'] })
        }
        return makeJsonResponse({
          result: [
            { id: 's1', listing: { account: { name: 'u1' }, price: { amount: 50, currency: 'chaos' } } },
            { id: 's2', listing: { account: { name: 'u2' }, price: { amount: 55, currency: 'chaos' } } },
            { id: 's3', listing: { account: { name: 'u3' }, price: { amount: 60, currency: 'chaos' } } }
          ]
        })
      }
    }
  })

  const snapshot = {
    league: 'Mirage',
    chaosPerDivine: 200,
    items: [
      {
        valuationKey: 'unique:mageblood',
        name: 'Mageblood',
        category: 'unique',
        confidence: 'unpriced',
        marketQuery: { kind: 'unique', name: 'Mageblood', type: 'Heavy Belt' }
      },
      {
        valuationKey: 'unique:headhunter',
        name: 'Headhunter',
        category: 'unique',
        confidence: 'unpriced',
        marketQuery: { kind: 'unique', name: 'Headhunter', type: 'Leather Belt' }
      }
    ]
  }
  const savedOverrides = {}
  const repo = {
    getLatestSnapshot: async () => snapshot,
    setOverride: async (_league, key, val) => { savedOverrides[key] = val },
    saveSnapshot: async () => {}
  }

  const service = new StashValuationService({
    server: INTL_SERVER,
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Me' }), registerCacheClearer() {} },
    stashClient: { getCachedTabs: () => [] },
    priceProvider: { loadCachedCatalog: async () => null },
    repository: repo,
    tradeClient: client,
    now: () => now,
    waitImpl: async (ms) => {
      waitCalls += 1
      if (ms > 12_000) throw new Error(`不应死等 ${ms}ms`)
    }
  })

  // 1. 处于 IP 限流冷却（3348s）时立即抛 RATE_LIMITED（透传 ip 规则）且不卡 liveMarketQueue
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '45:300:3600',
    'x-rate-limit-ip-state': '46:300:3348'
  }), now)
  await assert.rejects(
    () => service.queryItemMarketPrice({ league: 'Mirage', valuationKey: 'unique:mageblood' }),
    (err) => (
      err.code === CHAOS_ERROR_CODES.RATE_LIMITED &&
      err.details?.localCooldown === true &&
      err.details?.retryAfter === 3348 &&
      err.details?.rateLimitScope === 'ip' &&
      err.details?.rateLimitRules?.includes('ip')
    )
  )
  assert.equal(searchCalls, 0)
  assert.equal(waitCalls, 0)

  // 2. 冷却结束后改为长滑窗耗尽（remaining=0, 60s）同样立即拒绝，不阻塞队列
  now += 3_349_000
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Account',
    'x-rate-limit-account': '15:60:300',
    'x-rate-limit-account-state': '15:60:0'
  }), now)
  await assert.rejects(
    () => service.queryItemMarketPrice({ league: 'Mirage', valuationKey: 'unique:mageblood' }),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details?.localCooldown === true && err.details?.retryAfter === 60
  )
  assert.equal(searchCalls, 0)

  // 3. 窗口恢复后，同一 liveMarketQueue 保持健康并能立即正常查询下一件物品
  now += 61_000
  const okRes = await service.queryItemMarketPrice({ league: 'Mirage', valuationKey: 'unique:headhunter' })
  assert.equal(searchCalls, 1)
  assert.equal(okRes.chaosValue, 55)
})

test('盲审 P1-3 回归：PriceCheckService.sampleLeagueDcRate 手动路径遇限流或长滑窗耗尽立即抛 RATE_LIMITED，不死等不锁 dcSamplePending', async () => {
  let now = 4_000_000
  let waitCalls = 0
  let exchangeCalls = 0

  const client = new PoeCnTradeClient({
    server: INTL_SERVER,
    now: () => now,
    session: {
      fetch: async (url) => {
        if (url.includes('/exchange/')) {
          exchangeCalls += 1
          return makeJsonResponse({
            id: 'ex-ids-only',
            total: 12,
            result: ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8', 'i9', 'i10', 'i11', 'i12']
          })
        }
        return makeJsonResponse(
          { result: [{ id: 'i1', listing: { account: { name: 's1' }, price: { amount: 200, currency: 'chaos' } } }] },
          {
            headers: {
              'x-rate-limit-rules': 'Account',
              'x-rate-limit-account': '12:60:300',
              'x-rate-limit-account-state': '12:60:0'
            }
          }
        )
      }
    }
  })

  const service = new PriceCheckService({
    server: INTL_SERVER,
    now: () => now,
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Exile' }), registerCacheClearer: () => {} },
    client,
    catalog: { items: [], stats: [], currencyLabels: {} },
    catalogStatus: { provider: 'bundled', counts: { stats: 0 } },
    distributionWait: async (ms) => {
      waitCalls += 1
      if (ms > 12_000) throw new Error(`sampleLeagueDcRate 不应死等 ${ms}ms`)
    }
  })

  // 1. 429 冷却期（3348s IP 限流）手动采样：立即抛 RATE_LIMITED（透传 ip 规则）并释放 dcSamplePending
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '45:300:3600',
    'x-rate-limit-ip-state': '46:300:3348'
  }), now)
  await assert.rejects(
    () => service.sampleLeagueDcRate({ league: 'Mirage', silent: false }),
    (err) => (
      err.code === CHAOS_ERROR_CODES.RATE_LIMITED &&
      err.details?.localCooldown === true &&
      err.details?.retryAfter === 3348 &&
      err.details?.rateLimitScope === 'ip' &&
      err.details?.rateLimitRules?.includes('ip')
    )
  )
  assert.equal(exchangeCalls, 0)
  assert.equal(waitCalls, 0)
  assert.equal(service.dcSamplePending.size, 0, '抛错后 dcSamplePending 必须立即释放')

  // 2. 长滑窗耗尽（remaining=0, 60s）手动采样：立即抛 RATE_LIMITED
  now += 3_349_000
  client.recordRateLimitHeaders('search', new Headers({
    'x-rate-limit-rules': 'Account',
    'x-rate-limit-account': '15:60:300',
    'x-rate-limit-account-state': '15:60:0'
  }), now)
  await assert.rejects(
    () => service.sampleLeagueDcRate({ league: 'Mirage', silent: false }),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details?.localCooldown === true && err.details?.retryAfter === 60
  )
  assert.equal(exchangeCalls, 0)

  // 3. exchange 成功后，fetch 第二批（secondWait）遇到 60s 长滑窗耗尽：立即抛 RATE_LIMITED，不死等
  now += 61_000
  await assert.rejects(
    () => service.sampleLeagueDcRate({ league: 'Mirage', silent: false }),
    (err) => err.code === CHAOS_ERROR_CODES.RATE_LIMITED && err.details?.localCooldown === true && err.details?.retryAfter === 60
  )
  assert.equal(exchangeCalls, 1)
  assert.equal(service.dcSamplePending.size, 0)
})
