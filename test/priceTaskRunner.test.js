import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'

import { getServer } from '../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import {
  CrowdsourcedPriceProvider,
  crowdsourcedSnapshotUrl
} from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import {
  DEFAULT_RATE_LIMIT_BACKOFF_MS,
  PriceTaskRunner,
  buildTaskTradeQuery,
  summarizeTaskListings
} from '../electron/modules/cnPriceDb/priceTaskRunner.js'

function makeListing(id, sellerAccount, charName, amount, currency = 'chaos') {
  return {
    id,
    listing: {
      indexed: '2026-12-30T08:00:00Z',
      whisper: `@${charName} Hi, I would like to buy your item for ${amount} ${currency}`,
      price: { type: '~price', amount, currency },
      account: { name: sellerAccount, lastCharacterName: charName }
    },
    item: { icon: 'https://web.poecdn.com/image/sample.png' }
  }
}

test('buildTaskTradeQuery 覆盖全部 8 种 strategy（含盲盒、希望之线、T17、脑层、强辅、普通暗金与已捕获野兽）', () => {
  // 1. trade_unidentified（守望之眼 3 词）
  const unidQ = buildTaskTradeQuery({
    itemKey: 'unid:watchers-eye-ilvl86',
    querySpec: {
      strategy: 'trade_unidentified',
      nameZh: '守望之眼',
      nameEn: "Watcher's Eye",
      typeZh: '三相珠宝',
      typeEn: 'Prismatic Jewel',
      identified: false,
      ilvlMin: 86,
      ilvlMax: null,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(unidQ.query.status.option, 'securable')
  assert.equal(unidQ.query.name, '守望之眼')
  assert.equal(unidQ.query.type, '三相珠宝')
  assert.equal(unidQ.query.filters.misc_filters.filters.identified.option, 'false')
  assert.equal(unidQ.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(unidQ.query.filters.misc_filters.filters.ilvl.min, 86)
  assert.equal(unidQ.query.filters.trade_filters.filters.price.option, 'chaos_divine')
  assert.equal(unidQ.query.filters.trade_filters.filters.collapse.option, 'true')

  // 2. trade_special（希望之线巨大圈 vs 非巨大圈）
  const massiveQ = buildTaskTradeQuery({
    itemKey: 'special:thread-of-hope:massive',
    querySpec: {
      strategy: 'trade_special',
      nameZh: '希望之线',
      nameEn: 'Thread of Hope',
      typeZh: '赤红珠宝',
      typeEn: 'Crimson Jewel',
      identified: true,
      corrupted: false,
      variant: 'massive'
    }
  }, { serverId: 'international' })
  assert.equal(massiveQ.query.status.option, 'available')
  assert.equal(massiveQ.query.stats[0].type, 'and')
  assert.equal(massiveQ.query.stats[0].filters[0].id, 'explicit.stat_3642528642')
  assert.equal(massiveQ.query.stats[0].filters[0].value.option, 5)

  const nonMassiveQ = buildTaskTradeQuery({
    itemKey: 'special:thread-of-hope:non-massive',
    querySpec: {
      strategy: 'trade_special',
      nameZh: '希望之线',
      nameEn: 'Thread of Hope',
      typeZh: '赤红珠宝',
      typeEn: 'Crimson Jewel',
      identified: true,
      corrupted: false,
      variant: 'non-massive'
    }
  }, { serverId: 'cn' })
  assert.equal(nonMassiveQ.query.stats.find((g) => g.type === 'not')?.filters[0]?.value?.option, 5)

  // 3. map_t17（严禁携带 map_tier=17）
  const t17Q = buildTaskTradeQuery({
    itemKey: 'map:ziggurat',
    querySpec: {
      strategy: 'map_t17',
      nameZh: '灵祭塔庙',
      nameEn: 'Ziggurat Map',
      typeZh: '梦魇地图',
      typeEn: 'Nightmare Map',
      tradeCategory: 'map',
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(t17Q.query.type, '梦魇地图')
  assert.equal(t17Q.query.filters.map_filters, undefined)
  assert.equal(t17Q.query.filters.type_filters.filters.category.option, 'map')

  // 4. unique_map（脑层：仅 name，不传 type）
  const cortexQ = buildTaskTradeQuery({
    itemKey: 'unique_map:cortex',
    querySpec: {
      strategy: 'unique_map',
      nameZh: '脑层',
      nameEn: 'Cortex',
      typeZh: null,
      typeEn: null
    }
  }, { serverId: 'cn' })
  assert.equal(cortexQ.query.name, '脑层')
  assert.equal(cortexQ.query.type, undefined)
  assert.equal(cortexQ.query.filters.type_filters.filters.rarity.option, 'unique')

  // 5. catalog_gem_lv1
  const gemQ = buildTaskTradeQuery({
    itemKey: 'gem1:awakened-multistrike-support',
    querySpec: {
      strategy: 'catalog_gem_lv1',
      nameZh: '多重打击（强辅）',
      nameEn: 'Awakened Multistrike Support',
      typeZh: '多重打击（强辅）',
      typeEn: 'Awakened Multistrike Support',
      gemLevel: 1,
      corrupted: false
    }
  }, { serverId: 'international' })
  assert.equal(gemQ.query.type, 'Awakened Multistrike Support')
  assert.deepEqual(gemQ.query.filters.misc_filters.filters.gem_level, { min: 1, max: 1 })
  assert.equal(gemQ.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 6. catalog_unique
  const uniqueQ = buildTaskTradeQuery({
    itemKey: 'unique:progenesis',
    querySpec: {
      strategy: 'catalog_unique',
      nameZh: '茁育助长',
      nameEn: 'Progenesis',
      typeZh: '紫晶药剂',
      typeEn: 'Amethyst Flask',
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(uniqueQ.query.name, '茁育助长')
  assert.equal(uniqueQ.query.type, '紫晶药剂')
  assert.equal(uniqueQ.query.filters.type_filters.filters.rarity.option, 'unique')

  // 7. beast（仅 type + monster.beast，严禁发 query.name 或 rarity）
  const beastQ = buildTaskTradeQuery({
    itemKey: 'beast:black-morrigan',
    querySpec: {
      strategy: 'beast',
      nameZh: '黑羽之莫丽根',
      nameEn: 'Black Mórrigan',
      typeZh: '黑羽之莫丽根',
      typeEn: 'Black Mórrigan',
      tradeCategory: 'monster.beast'
    }
  }, { serverId: 'cn' })
  assert.equal(beastQ.query.name, undefined)
  assert.equal(beastQ.query.type, '黑羽之莫丽根')
  assert.equal(beastQ.query.filters.type_filters.filters.category.option, 'monster.beast')
  assert.equal(beastQ.query.filters.type_filters.filters.rarity, undefined)

  // 8. catalog_exact
  const exactQ = buildTaskTradeQuery({
    itemKey: 'exact:screaming-invitation',
    querySpec: {
      strategy: 'catalog_exact',
      nameZh: '咆哮的邀请',
      nameEn: 'Screaming Invitation',
      typeZh: '咆哮的邀请',
      typeEn: 'Screaming Invitation'
    }
  }, { serverId: 'cn' })
  assert.equal(exactQ.query.type, '咆哮的邀请')
})

test('CrowdsourcedPriceProvider: 双服 URL、ETag 304、磁盘持久化、本地叠加层与优雅降级', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'crowdsourced-prices-'))
  try {
    let nowMs = Date.parse('2026-12-30T08:00:00.000Z')
    let mode = 'ok'
    const seenUrls = []
    const seenEtags = []

    const provider = new CrowdsourcedPriceProvider({
      realm: 'cn',
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      cacheDir: tmpDir,
      now: () => nowMs,
      fetchImpl: async (url, opts) => {
        seenUrls.push(url)
        seenEtags.push(opts?.headers?.['If-None-Match'] || '')
        if (mode === '304') {
          return new Response(null, { status: 304, headers: { etag: '"c1"' } })
        }
        if (mode === '404') {
          return new Response('not found', { status: 404 })
        }
        return new Response(JSON.stringify({
          schemaVersion: 1,
          generatedAt: '2026-12-30T08:00:00.000Z',
          realms: {
            cn: {
              leagues: {
                'S31赛季': {
                  updatedAt: '2026-12-30T07:58:00.000Z',
                  chaosPerDivine: 330,
                  itemsByKey: {
                    'unid:sublime-vision': {
                      itemKey: 'unid:sublime-vision',
                      kind: 'unidentified_unique',
                      category: 'unique',
                      nameZh: '崇高愿景',
                      nameEn: 'Sublime Vision',
                      chaosValue: 18000,
                      divineValue: 54.5,
                      sellerCount: 8,
                      reporterCount: 3,
                      confidence: 'crowdsourced',
                      updatedAt: '2026-12-30T07:55:00.000Z'
                    }
                  }
                }
              }
            }
          }
        }), { status: 200, headers: { etag: '"c1"' } })
      }
    })

    assert.equal(
      crowdsourcedSnapshotUrl({ baseUrl: 'https://api.poetool.cn' }, 'international'),
      'https://api.poetool.cn/resources/market-prices/v1/crowdsourced.json?realm=international'
    )

    const first = await provider.fetchLeagueItems({ league: 'S31' })
    assert.equal(seenUrls[0], 'https://api.poetool.cn/resources/market-prices/v1/crowdsourced.json?realm=cn')
    assert.equal(first.available, true)
    assert.equal(first.itemsByKey['unid:sublime-vision']?.chaosValue, 18000)

    // 超过 15 分钟携带 If-None-Match 收到 304
    nowMs += 16 * 60 * 1000
    mode = '304'
    const notMod = await provider.fetchLeagueItems({ league: 'S31赛季' })
    assert.equal(notMod.notModified, true)
    assert.equal(seenEtags[1], '"c1"')

    // 本地叠加层合并（更新的时间戳覆盖旧快照值）
    provider.mergeLocalObservation('S31赛季', {
      itemKey: 'unid:sublime-vision',
      chaosValue: 19200,
      sellerCount: 9,
      updatedAt: '2026-12-30T08:20:00.000Z'
    })
    assert.equal(provider.getCachedLeagueItemsSync('S31赛季').itemsByKey['unid:sublime-vision']?.chaosValue, 19200)

    // 全新实例遇 404 不抛错，优雅返回空或读取已有磁盘缓存
    const coldNoCache = new CrowdsourcedPriceProvider({
      realm: 'international',
      config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
      fetchImpl: async () => new Response('not found', { status: 404 })
    })
    const degraded = await coldNoCache.fetchLeagueItems({ league: 'Covens' })
    assert.equal(degraded.available, false)
    assert.deepEqual(degraded.itemsByKey, {})
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('PriceTaskRunner: 领单/查价/回传全链路、本机缓存写入与绝不外传 POESESSID/Cookie/PII 强断言', async () => {
  const SECRET_POESESSID = 'poesessid_super_secret_token_99887766'
  const MY_ACCOUNT = 'MyPrivateGameAccount'
  const cloudCalls = []
  const ingested = []
  const crowdsourcedProvider = new CrowdsourcedPriceProvider({ realm: 'cn' })

  let nowMs = Date.parse('2026-12-30T09:00:00.000Z')
  const tradeClient = new PoeCnTradeClient({
    server: getServer('cn'),
    now: () => nowMs,
    session: {
      // 本地 Electron session 才持有 POESESSID，且仅请求 poe.game.qq.com
      fetch: async (url) => {
        assert.ok(url.startsWith('https://poe.game.qq.com/api/trade/'), `Trade 请求必须走官方域名：${url}`)
        if (url.includes('/search/')) {
          return new Response(JSON.stringify({ id: 'qTask1', total: 24, result: ['r1', 'r2', 'r3', 'r4'] }), { status: 200 })
        }
        return new Response(JSON.stringify({
          result: [
            makeListing('r1', MY_ACCOUNT, 'MyChar', 10, 'divine'), // 本人挂单，本地必须剔除
            makeListing('r2', 'SellerAlpha', 'CharAlpha', 50, 'divine'),
            makeListing('r3', 'SellerBeta', 'CharBeta', 52, 'divine'),
            makeListing('r4', 'SellerGamma', 'CharGamma', 54, 'divine')
          ]
        }), { status: 200 })
      }
    }
  })

  const runner = new PriceTaskRunner({
    server: getServer('cn'),
    config: { baseUrl: 'https://api.poetool.cn', allowLoopbackHttp: false },
    feedbackAuth: {
      getSession: async () => ({ uid: '11111111-2222-3333-4444-555555555555', accessToken: 'feedback_jwt_only' })
    },
    fetchImpl: async (url, options) => {
      cloudCalls.push({ url, headers: options?.headers, body: JSON.parse(options?.body || '{}') })
      if (url.endsWith('/price-tasks/claim')) {
        return new Response(JSON.stringify({
          ok: true,
          serverTime: '2026-12-30T09:00:00.000Z',
          nextPollAfterSec: 720,
          tasks: [{
            leaseId: 'lease-abc-1',
            itemKey: 'unid:sublime-vision',
            kind: 'unidentified_unique',
            category: 'unique',
            nameZh: '崇高愿景',
            nameEn: 'Sublime Vision',
            priority: 1,
            ttlMinutes: 60,
            querySpec: {
              strategy: 'trade_unidentified',
              nameZh: '崇高愿景',
              nameEn: 'Sublime Vision',
              typeZh: '三相珠宝',
              typeEn: 'Prismatic Jewel',
              tradeCategory: null,
              identified: false,
              ilvlMin: null,
              ilvlMax: null,
              gemLevel: null,
              corrupted: false,
              variant: null
            }
          }]
        }), { status: 200 })
      }
      if (url.endsWith('/price-tasks/report')) {
        return new Response(JSON.stringify({ ok: true, accepted: 1, rejected: 0 }), { status: 200 })
      }
      throw new Error(`Unexpected cloud URL: ${url}`)
    },
    tradeClient,
    tradeAuth: {
      getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: MY_ACCOUNT, cookie: SECRET_POESESSID })
    },
    crowdsourcedPriceProvider: crowdsourcedProvider,
    bossProfitService: {
      ingestExternalPriceResult: async (payload) => { ingested.push(payload) }
    },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 300,
    appVersion: '2.7.0',
    runtimeMode: 'development',
    enabledOverride: true,
    now: () => nowMs,
    waitImpl: async () => {}
  })

  const cycleResult = await runner.runOnce()
  assert.equal(cycleResult.outcome, 'completed')
  assert.equal(cycleResult.completed, 1)
  assert.equal(cycleResult.nextDelayMs, 720_000, '应遵循服务端返回的 nextPollAfterSec')

  // 核对 claim & report 协议契约
  assert.equal(cloudCalls.length, 2)
  assert.equal(cloudCalls[0].url, 'https://api.poetool.cn/api/client/v1/price-tasks/claim')
  assert.deepEqual(cloudCalls[0].body, {
    runtime_mode: 'packaged',
    device_id: '11111111-2222-3333-4444-555555555555',
    app_version: '2.7.0',
    realm: 'cn',
    league: 'S31赛季',
    max_tasks: 2
  })

  assert.equal(cloudCalls[1].url, 'https://api.poetool.cn/api/client/v1/price-tasks/report')
  assert.equal(cloudCalls[1].body.runtime_mode, 'packaged')
  assert.equal(cloudCalls[1].body.realm, 'cn')
  assert.equal(cloudCalls[1].body.league, 'S31赛季')
  assert.equal(cloudCalls[1].body.results.length, 1)

  const reported = cloudCalls[1].body.results[0]
  assert.equal(reported.leaseId, 'lease-abc-1')
  assert.equal(reported.itemKey, 'unid:sublime-vision')
  assert.equal(reported.status, 'ok')
  assert.equal(reported.priceChaos, 15600) // 中位数 52D * 300 = 15600C（剔除本人 10D 后）
  assert.equal(reported.priceDivine, 52)
  assert.equal(reported.chaosPerDivine, 300)
  assert.equal(reported.sellerCount, 3)
  assert.equal(reported.listingCount, 24)
  assert.deepEqual(reported.samplePricesChaos, [15000, 15600, 16200])
  assert.equal(reported.currency, 'divine')
  assert.equal(reported.fetchedAt, '2026-12-30T09:00:00.000Z')

  // 本机缓存立即受益
  assert.equal(crowdsourcedProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['unid:sublime-vision']?.chaosValue, 15600)
  assert.equal(ingested.length, 1)
  assert.equal(ingested[0].itemKey, 'unid:sublime-vision')
  assert.equal(ingested[0].chaosValue, 15600)

  // 红线硬断言：所有发往 api.poetool.cn 的请求头和请求体绝不含 POESESSID / Cookie / 账号名 / 角色名 / 私聊文本
  const serializedCloud = JSON.stringify(cloudCalls)
  for (const forbidden of [
    SECRET_POESESSID,
    'POESESSID',
    'Cookie',
    'cookie',
    MY_ACCOUNT,
    'MyChar',
    'SellerAlpha',
    'CharAlpha',
    'Hi, I would like to buy'
  ]) {
    assert.equal(serializedCloud.includes(forbidden), false, `禁止向云端外传敏感字段：${forbidden}`)
  }

  // 非打包默认关闭
  const devDisabled = new PriceTaskRunner({
    server: getServer('cn'),
    runtimeMode: 'development'
  })
  assert.equal(devDisabled.isEnabled(), false)
  assert.equal(devDisabled.start(), false)
})

test('PriceTaskRunner: 用户手动查价永远绝对优先（近 15 秒空闲保护 + 在途任务即时抢占中止）', async () => {
  let nowMs = 1_760_000_000_000
  let releaseBackgroundSearch = null
  const cloudCalls = []

  const tradeClient = new PoeCnTradeClient({
    server: getServer('cn'),
    now: () => nowMs,
    session: {
      fetch: async (url, opts) => {
        // 前台用户查价请求立刻返回；后台任务请求挂起直到被中止
        if (url.includes('/search/S31')) {
          const body = JSON.parse(opts.body)
          if (body?.query?.type === '用户手动查价物品') {
            return new Response(JSON.stringify({ id: 'fg1', total: 5, result: ['f1'] }), { status: 200 })
          }
          return await new Promise((resolve, reject) => {
            releaseBackgroundSearch = resolve
            opts.signal?.addEventListener('abort', () => {
              reject(opts.signal.reason || new DOMException('Aborted', 'AbortError'))
            }, { once: true })
          })
        }
        return new Response(JSON.stringify({ result: [] }), { status: 200 })
      }
    }
  })

  const runner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        cloudCalls.push({ pathname, body })
        if (pathname === '/price-tasks/claim') {
          return {
            ok: true,
            nextPollAfterSec: 900,
            tasks: [{
              leaseId: 'lease-preempt-1',
              itemKey: 'exact:screaming-invitation',
              querySpec: { strategy: 'catalog_exact', nameZh: '咆哮的邀请', typeZh: '咆哮的邀请' }
            }]
          }
        }
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient,
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31', accountName: 'Me' }) },
    getLeague: () => 'S31',
    enabledOverride: true,
    deviceId: 'dev-uuid-1',
    now: () => nowMs,
    waitImpl: async () => {}
  })

  // 挂载前台抢占监听
  runner.start()
  // 清理启动定时器，直接驱动 runOnce
  if (runner.pollTimer) {
    clearTimeout(runner.pollTimer)
    runner.pollTimer = null
  }

  // 1. 后台任务开始执行（挂起在 search）
  const bgPromise = runner.runOnce()
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(releaseBackgroundSearch, '后台任务应已进入市集查询')

  // 2. 用户发起前台悬停查价 -> 立即抢占中止后台任务
  await tradeClient.search('S31', { query: { type: '用户手动查价物品' }, sort: { price: 'asc' } })
  const bgResult = await bgPromise
  assert.equal(bgResult.outcome, 'preempted')
  assert.equal(cloudCalls.filter((c) => c.pathname === '/price-tasks/report').length, 0, '被用户抢占中止不应上报虚假 error')

  // 3. 距上次用户查价不足 15 秒，下一轮静默领单立即让路跳过
  nowMs += 5_000
  const skipped = await runner.runOnce()
  assert.equal(skipped.outcome, 'user_busy')
  assert.equal(cloudCalls.length, 1, '用户刚查价不足 15 秒不得发 claim 请求')

  // 4. 超过 15 秒后恢复空闲判定
  nowMs += 15_000
  assert.equal(runner.isUserCurrentlyBusy(), false)
  runner.stop()
})

test('PriceTaskRunner: 遇 429 立即上报 rate_limited 释放租约并静默退避 30 分钟；冷启动免 leaseId 补传严守 sellerCount >= 3', async () => {
  let nowMs = 1_760_000_000_000
  const cloudCalls = []
  let searchCalls = 0

  const runner = new PriceTaskRunner({
    server: getServer('international'),
    cloudClient: {
      request: async (pathname, { body }) => {
        cloudCalls.push({ pathname, body })
        if (pathname === '/price-tasks/claim') {
          return {
            ok: true,
            nextPollAfterSec: 900,
            tasks: [
              {
                leaseId: 'lease-rl-1',
                itemKey: 'unid:forbidden-flesh',
                querySpec: { strategy: 'trade_unidentified', nameEn: 'Forbidden Flesh', typeEn: 'Cobalt Jewel' }
              },
              {
                leaseId: 'lease-rl-2',
                itemKey: 'unid:forbidden-flame',
                querySpec: { strategy: 'trade_unidentified', nameEn: 'Forbidden Flame', typeEn: 'Crimson Jewel' }
              }
            ]
          }
        }
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => {
        searchCalls += 1
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '429', { retryAfter: 60 })
      },
      fetch: async () => ({ result: [] })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: 'IntlUser' }) },
    getLeague: () => 'Covens',
    enabledOverride: true,
    deviceId: 'dev-uuid-2',
    now: () => nowMs,
    waitImpl: async () => {}
  })

  const res = await runner.runOnce()
  assert.equal(res.outcome, 'rate_limited')
  assert.equal(res.nextDelayMs, DEFAULT_RATE_LIMIT_BACKOFF_MS)
  assert.equal(searchCalls, 1, '首条遇 429 立即停止批次，绝不继续查第 2 条')

  const reportCall = cloudCalls.find((c) => c.pathname === '/price-tasks/report')
  assert.ok(reportCall)
  assert.equal(reportCall.body.results[0].leaseId, 'lease-rl-1')
  assert.equal(reportCall.body.results[0].status, 'rate_limited')

  // 退避 30 分钟内再次 runOnce 必须直接跳过，不发 claim
  nowMs += 10 * 60 * 1000
  const duringBackoff = await runner.runOnce()
  assert.equal(duringBackoff.outcome, 'rate_limit_backoff')
  assert.equal(cloudCalls.filter((c) => c.pathname === '/price-tasks/claim').length, 1)

  // reportBackfillObservation：sellerCount < 3 被拦截；sellerCount >= 3 允许 leaseId=null 上报
  const rejectedLowSellers = await runner.reportBackfillObservation({
    league: 'Covens',
    itemKey: 'unique_map:cortex',
    priceChaos: 60,
    sellerCount: 2,
    listingCount: 2
  })
  assert.equal(rejectedLowSellers, false)

  const acceptedBackfill = await runner.reportBackfillObservation({
    league: 'Covens',
    itemKey: 'unique_map:cortex',
    priceChaos: 60,
    priceDivine: 0.3,
    chaosPerDivine: 200,
    sellerCount: 5,
    listingCount: 18,
    samplePricesChaos: [55, 58, 60, 62, 65],
    currency: 'chaos'
  })
  assert.equal(acceptedBackfill, true)
  const backfillCall = cloudCalls.at(-1)
  assert.equal(backfillCall.pathname, '/price-tasks/report')
  assert.equal(backfillCall.body.results[0].leaseId, null)
  assert.equal(backfillCall.body.results[0].status, 'ok')
  assert.equal(backfillCall.body.results[0].sellerCount, 5)
})

test('summarizeTaskListings 正确统计最多 10 个独立卖家样本并剔除自身账号', () => {
  const entries = [
    makeListing('0', 'SelfAcc', 'SelfChar', 1, 'chaos'),
    ...Array.from({ length: 8 }, (_, idx) => makeListing(`id${idx}`, `Seller${idx}`, `Char${idx}`, 100 + idx * 10, 'chaos'))
  ]
  const summary = summarizeTaskListings(entries, {
    accountName: 'SelfAcc',
    chaosPerDivine: 200,
    total: 50,
    nowMs: Date.parse('2026-12-30T10:00:00.000Z')
  })
  assert.equal(summary.status, 'ok')
  assert.equal(summary.sellerCount, 8)
  assert.equal(summary.samplePricesChaos.length, 8)
  assert.equal(summary.priceChaos, 135)
  assert.equal(summary.priceDivine, 0.675)
  assert.equal(summary.listingCount, 50)
})
