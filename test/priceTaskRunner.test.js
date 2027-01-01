import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'

import { getServer } from '../shared/serverMode.js'
import { isChallengeCurrencyIsolatedLeague, isSsfLeague } from '../shared/leagueScope.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { PoeCnTradeClient } from '../electron/modules/priceCheck/client.js'
import {
  CrowdsourcedPriceProvider,
  attachCrowdsourcedToCatalog,
  crowdsourcedSnapshotUrl,
  normalizeCrowdsourcedEntry
} from '../electron/modules/cnPriceDb/crowdsourcedPriceProvider.js'
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_RATE_LIMIT_BACKOFF_MS,
  PriceTaskRunner,
  SUPPORTED_PRICE_TASK_KINDS,
  SUPPORTED_PRICE_TASK_STRATEGIES,
  buildTaskTradeQuery,
  summarizeTaskListings
} from '../electron/modules/cnPriceDb/priceTaskRunner.js'
import { PoeNinjaPriceProvider } from '../electron/modules/stashValuation/priceProvider.js'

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
    max_tasks: 2,
    supported_kinds: [...SUPPORTED_PRICE_TASK_KINDS],
    supported_strategies: [...SUPPORTED_PRICE_TASK_STRATEGIES]
  })
  assert.ok(cloudCalls[0].body.supported_kinds.includes('base'))
  assert.ok(cloudCalls[0].body.supported_strategies.includes('base_type'))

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

test('P1-1 回归：summarizeTaskListings 在无 D:C 汇率且存在神圣石挂单时严禁污染或误报 empty', () => {
  // 情形 A：前 10 条混入 3 条低价混沌石钓鱼单（100c/200c/300c）+ 7 条神圣石真实挂单（50D~56D）
  const mixedEntries = [
    makeListing('c1', 'Fish1', 'FishChar1', 100, 'chaos'),
    makeListing('c2', 'Fish2', 'FishChar2', 200, 'chaos'),
    makeListing('c3', 'Fish3', 'FishChar3', 300, 'chaos'),
    ...Array.from({ length: 7 }, (_, i) => makeListing(`d${i}`, `DivSeller${i}`, `DivChar${i}`, 50 + i, 'divine'))
  ]
  const mixedRes = summarizeTaskListings(mixedEntries, {
    chaosPerDivine: 0,
    total: 85,
    nowMs: Date.parse('2026-12-30T10:00:00.000Z')
  })
  assert.equal(mixedRes.status, 'error', '混入神圣石挂单且无汇率时严禁返回 ok 污染共享库')
  assert.equal(mixedRes.errorReason, 'missing_dc_rate')
  assert.equal(mixedRes.skippedDivineBecauseNoRate, 7)
  assert.equal(mixedRes.priceChaos, null)
  assert.equal(mixedRes.priceDivine, null)
  assert.equal(mixedRes.samplePricesChaos, null)
  assert.equal(mixedRes.sellerCount, null)

  // 情形 B：全部为神圣石标价挂单（total=120）且无 D:C 汇率，严禁误报 status='empty' 触发服务端无货退避
  const allDivineEntries = [
    makeListing('d1', 'S1', 'C1', 50, 'divine'),
    makeListing('d2', 'S2', 'C2', 52, 'divine'),
    makeListing('d3', 'S3', 'C3', 55, 'divine')
  ]
  const allDivineRes = summarizeTaskListings(allDivineEntries, {
    chaosPerDivine: 0,
    total: 120,
    nowMs: Date.parse('2026-12-30T10:00:00.000Z')
  })
  assert.equal(allDivineRes.status, 'error', '全神圣石挂单缺汇率时严禁误报 empty')
  assert.equal(allDivineRes.errorReason, 'missing_dc_rate')
  assert.equal(allDivineRes.skippedDivineBecauseNoRate, 3)
  assert.equal(allDivineRes.priceChaos, null)
  assert.equal(allDivineRes.samplePricesChaos, null)

  // 情形 C：纯混沌石标价（或仅剔除本人神圣石挂单后其余均为混沌石）在无 D:C 汇率时仍可正常汇总
  const pureChaosWithSelfDivine = [
    makeListing('self1', 'SelfAcc', 'SelfChar', 10, 'divine'),
    makeListing('c1', 'S1', 'C1', 100, 'chaos'),
    makeListing('c2', 'S2', 'C2', 110, 'chaos'),
    makeListing('c3', 'S3', 'C3', 120, 'chaos')
  ]
  const chaosOk = summarizeTaskListings(pureChaosWithSelfDivine, {
    accountName: 'SelfAcc',
    chaosPerDivine: 0,
    total: 18,
    nowMs: Date.parse('2026-12-30T10:00:00.000Z')
  })
  assert.equal(chaosOk.status, 'ok')
  assert.equal(chaosOk.priceChaos, 110)
  assert.equal(chaosOk.sellerCount, 3)
})

test('P1-1 回归：PriceTaskRunner 冷启动自动异步预热双服 D:C 汇率，并在仍无汇率时拒写共享库与本地缓存', async () => {
  const nowMs = Date.parse('2026-12-30T11:00:00.000Z')
  const makeTask = (leaseId = 'lease-warm-1') => ({
    leaseId,
    itemKey: 'unid:sublime-vision',
    kind: 'unidentified_unique',
    category: 'unique',
    nameZh: '崇高愿景',
    nameEn: 'Sublime Vision',
    querySpec: {
      strategy: 'trade_unidentified',
      nameZh: '崇高愿景',
      nameEn: 'Sublime Vision',
      typeZh: '三相珠宝',
      typeEn: 'Prismatic Jewel',
      identified: false,
      corrupted: false
    }
  })

  // 1. 国服冷启动内存无 D:C 汇率 -> 自动轻拉 cnPriceDbProvider.fetchCurrencySummary 成功换算 50D~54D
  let cnRateFetchCount = 0
  const cnReports = []
  const cnRunner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          return { ok: true, nextPollAfterSec: 900, tasks: [makeTask('lease-cn-1')] }
        }
        cnReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qCn1', total: 30, result: ['r1', 'r2', 'r3'] }),
      fetch: async () => ({
        result: [
          makeListing('r1', 'S1', 'C1', 50, 'divine'),
          makeListing('r2', 'S2', 'C2', 52, 'divine'),
          makeListing('r3', 'S3', 'C3', 54, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    cnPriceDbProvider: {
      fetchCurrencySummary: async ({ league }) => {
        cnRateFetchCount += 1
        assert.equal(league, 'S31赛季')
        return { isolated: false, divineChaosRate: 320 }
      }
    },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 0,
    enabledOverride: true,
    deviceId: 'dev-cn-warm',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const cnRes = await cnRunner.runOnce()
  assert.equal(cnRes.outcome, 'completed')
  assert.equal(cnRes.completed, 1)
  assert.equal(cnRateFetchCount, 1, '内存缺汇率时应自动异步轻拉一次国服价格库汇率')
  assert.equal(cnReports[0].results[0].status, 'ok')
  assert.equal(cnReports[0].results[0].chaosPerDivine, 320)
  assert.equal(cnReports[0].results[0].priceChaos, 16640) // 52D * 320

  // 2. 国服主库失败时降级 crowdsourcedPriceProvider.fetchLeagueItems 预热汇率
  let crowdFallbackCalls = 0
  const cnFallbackReports = []
  const cnFallbackRunner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          return { ok: true, nextPollAfterSec: 900, tasks: [makeTask('lease-cn-2')] }
        }
        cnFallbackReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qCn2', total: 20, result: ['r1', 'r2', 'r3'] }),
      fetch: async () => ({
        result: [
          makeListing('r1', 'S1', 'C1', 10, 'divine'),
          makeListing('r2', 'S2', 'C2', 11, 'divine'),
          makeListing('r3', 'S3', 'C3', 12, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    cnPriceDbProvider: {
      fetchCurrencySummary: async () => { throw new Error('network error') }
    },
    crowdsourcedPriceProvider: {
      fetchLeagueItems: async () => {
        crowdFallbackCalls += 1
        return { available: true, chaosPerDivine: 310, itemsByKey: {} }
      }
    },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 0,
    enabledOverride: true,
    deviceId: 'dev-cn-fallback',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const cnFallbackRes = await cnFallbackRunner.runOnce()
  assert.equal(cnFallbackRes.completed, 1)
  assert.equal(crowdFallbackCalls, 1)
  assert.equal(cnFallbackReports[0].results[0].chaosPerDivine, 310)
  assert.equal(cnFallbackReports[0].results[0].priceChaos, 3410) // 11D * 310

  // 3. 国际服冷启动内存无汇率 -> 通过 PoeNinjaPriceProvider.fetchDivineChaosRate 仅发 1 次 Currency 轻请求
  const ninjaUrls = []
  const intlNinjaProvider = new PoeNinjaPriceProvider({
    now: () => nowMs,
    fetchImpl: async (url) => {
      ninjaUrls.push(url)
      return new Response(JSON.stringify({
        core: { primary: 'chaos', rates: { divine: 1 / 215 } },
        items: [{ id: 'divine', name: 'Divine Orb' }],
        lines: [{ id: 'divine', primaryValue: 215 }]
      }), { status: 200 })
    }
  })
  const intlReports = []
  const intlRunner = new PriceTaskRunner({
    server: getServer('international'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          return { ok: true, nextPollAfterSec: 900, tasks: [makeTask('lease-intl-1')] }
        }
        intlReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qIntl1', total: 40, result: ['r1', 'r2', 'r3'] }),
      fetch: async () => ({
        result: [
          makeListing('r1', 'S1', 'C1', 20, 'divine'),
          makeListing('r2', 'S2', 'C2', 22, 'divine'),
          makeListing('r3', 'S3', 'C3', 24, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'Covens', accountName: 'IntlMe' }) },
    poeNinjaPriceProvider: intlNinjaProvider,
    getLeague: () => 'Covens',
    getChaosPerDivine: () => 0,
    enabledOverride: true,
    deviceId: 'dev-intl-warm',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const intlRes = await intlRunner.runOnce()
  assert.equal(intlRes.completed, 1)
  assert.equal(ninjaUrls.length, 1, '国际服预热汇率仅发 1 次 Currency 轻请求，不得拉取全量端点')
  assert.match(ninjaUrls[0], /type=Currency/)
  assert.equal(intlReports[0].results[0].status, 'ok')
  assert.equal(intlReports[0].results[0].chaosPerDivine, 215)
  assert.equal(intlReports[0].results[0].priceChaos, 4730) // 22D * 215

  // 4. 普通挑战赛季全源不可达仍拿不到有效 D:C 汇率，且存在 divine + 低价 chaos 混合挂单：
  // 必须上报 status='error'（绝不报 ok 或 empty），绝不写入本地众包缓存与 bossProfitService
  const poisonedIngestCalls = []
  const unreachableCrowdProvider = new CrowdsourcedPriceProvider({ realm: 'cn' })
  unreachableCrowdProvider.fetchLeagueItems = async () => ({ available: false, chaosPerDivine: 0, itemsByKey: {} })
  const unreachableReports = []
  const unreachableRunner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          return { ok: true, nextPollAfterSec: 900, tasks: [makeTask('lease-norate-1')] }
        }
        unreachableReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qNoRate1', total: 50, result: ['c1', 'c2', 'd1', 'd2', 'd3'] }),
      fetch: async () => ({
        result: [
          makeListing('c1', 'Fish1', 'FC1', 100, 'chaos'),
          makeListing('c2', 'Fish2', 'FC2', 200, 'chaos'),
          makeListing('d1', 'Div1', 'DC1', 50, 'divine'),
          makeListing('d2', 'Div2', 'DC2', 52, 'divine'),
          makeListing('d3', 'Div3', 'DC3', 54, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    cnPriceDbProvider: {
      fetchCurrencySummary: async () => { throw new Error('network down') }
    },
    crowdsourcedPriceProvider: unreachableCrowdProvider,
    bossProfitService: {
      ingestExternalPriceResult: async (payload) => { poisonedIngestCalls.push(payload) }
    },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 0,
    enabledOverride: true,
    deviceId: 'dev-norate-guard',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const noRateRes = await unreachableRunner.runOnce()
  assert.equal(noRateRes.outcome, 'completed')
  assert.equal(noRateRes.completed, 0, '缺汇率触发防污染守卫时不得计入 completed')
  assert.equal(unreachableReports.length, 1)
  assert.equal(unreachableReports[0].results[0].status, 'error')
  assert.equal(unreachableReports[0].results[0].priceChaos, null)
  assert.equal(unreachableReports[0].results[0].samplePricesChaos, null)
  assert.equal(unreachableCrowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['unid:sublime-vision'], undefined)
  assert.equal(poisonedIngestCalls.length, 0)
})

test('isSsfLeague 与 PriceTaskRunner 领单前守卫：拦截独狼赛季与无本区汇率隔离赛季', async () => {
  // 1. isSsfLeague 覆盖中/繁/英独狼赛季且不误伤普通挑战/非独狼永久/专家赛季
  for (const ssfLeague of [
    'S31赛季（独狼）',
    'S31賽季（獨狼）',
    '永久（独狼）',
    'SSF Standard',
    'SSF Hardcore',
    'SSF Covens',
    'HC SSF Settlers',
    'Solo Self-Found'
  ]) {
    assert.equal(isSsfLeague(ssfLeague), true, `${ssfLeague} 必须识别为独狼赛季`)
    assert.equal(isChallengeCurrencyIsolatedLeague(ssfLeague), true, `${ssfLeague} 必须同时属于隔离赛季`)
  }
  for (const nonSsfLeague of [
    '',
    null,
    undefined,
    'S31赛季',
    '永久',
    '永久区',
    '标准区',
    'S31专家赛季',
    'S31无情赛季',
    'Standard',
    'Hardcore',
    'Ruthless',
    'Covens',
    'Crossfire'
  ]) {
    assert.equal(isSsfLeague(nonSsfLeague), false, `${String(nonSsfLeague)} 不应误判为独狼赛季`)
  }

  const nowMs = Date.parse('2026-12-31T05:00:00.000Z')
  const makeTask = (leaseId = 'lease-guard-1') => ({
    leaseId,
    itemKey: 'unid:sublime-vision',
    kind: 'unidentified_unique',
    category: 'unique',
    nameZh: '崇高愿景',
    nameEn: 'Sublime Vision',
    querySpec: {
      strategy: 'trade_unidentified',
      nameZh: '崇高愿景',
      nameEn: 'Sublime Vision',
      typeZh: '三相珠宝',
      typeEn: 'Prismatic Jewel',
      identified: false,
      corrupted: false
    }
  })

  // 2. 国服与国际服独狼赛季：直接跳过领单，不调用 claim/trade/getChaosPerDivine，也不回传 backfill
  for (const { serverId, league } of [
    { serverId: 'cn', league: 'S31赛季（独狼）' },
    { serverId: 'cn', league: 'S31賽季（獨狼）' },
    { serverId: 'international', league: 'SSF Covens' },
    { serverId: 'international', league: 'Solo Self-Found' }
  ]) {
    let claimCalls = 0
    let searchCalls = 0
    let rateCalls = 0
    const ssfRunner = new PriceTaskRunner({
      server: getServer(serverId),
      cloudClient: {
        request: async () => {
          claimCalls += 1
          return { ok: true, tasks: [makeTask()] }
        }
      },
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        isRateLimited: () => false,
        search: async () => {
          searchCalls += 1
          return { id: 'never', total: 0, result: [] }
        },
        fetch: async () => ({ result: [] })
      },
      tradeAuth: { getStatus: () => ({ authenticated: true, league, accountName: 'SsfPlayer' }) },
      getLeague: () => league,
      getChaosPerDivine: () => {
        rateCalls += 1
        return 300
      },
      enabledOverride: true,
      deviceId: `dev-ssf-${serverId}`,
      now: () => nowMs,
      waitImpl: async () => {}
    })

    const res = await ssfRunner.runOnce()
    assert.equal(res.outcome, 'unsupported_league', `${league} 必须直接跳过`)
    assert.equal(res.nextDelayMs, DEFAULT_POLL_INTERVAL_MS)
    assert.equal(claimCalls, 0, `${league} 严禁发起 /price-tasks/claim`)
    assert.equal(searchCalls, 0, `${league} 严禁发起市集查询`)
    assert.equal(rateCalls, 0, `${league} 无需解析汇率`)

    const backfillOk = await ssfRunner.reportBackfillObservation({
      league,
      itemKey: 'unique_map:cortex',
      priceChaos: 60,
      sellerCount: 5
    })
    assert.equal(backfillOk, false, `${league} 不得回传共享市集观测`)
    assert.equal(claimCalls, 0)
  }

  // 3. 国服隔离赛季（永久 / 专家）无有效本区汇率：领单前直接跳过，不调用 claim 也不套用挑战区汇率
  for (const isolatedLeague of ['永久', 'S31专家赛季']) {
    let claimCalls = 0
    let searchCalls = 0
    let cnFetchCalls = 0
    const noRateIsolatedRunner = new PriceTaskRunner({
      server: getServer('cn'),
      cloudClient: {
        request: async () => {
          claimCalls += 1
          return { ok: true, tasks: [makeTask()] }
        }
      },
      tradeClient: {
        getRecommendedDelayMs: () => 0,
        isRateLimited: () => false,
        search: async () => {
          searchCalls += 1
          return { id: 'never', total: 0, result: [] }
        },
        fetch: async () => ({ result: [] })
      },
      tradeAuth: { getStatus: () => ({ authenticated: true, league: isolatedLeague, accountName: 'IsoPlayer' }) },
      cnPriceDbProvider: {
        fetchCurrencySummary: async () => {
          cnFetchCalls += 1
          return { isolated: false, divineChaosRate: 330 }
        }
      },
      getLeague: () => isolatedLeague,
      getChaosPerDivine: () => 0,
      enabledOverride: true,
      deviceId: 'dev-iso-skip',
      now: () => nowMs,
      waitImpl: async () => {}
    })

    const res = await noRateIsolatedRunner.runOnce()
    assert.equal(res.outcome, 'missing_dc_rate', `${isolatedLeague} 无本区汇率时应在领单前跳过`)
    assert.equal(res.nextDelayMs, DEFAULT_POLL_INTERVAL_MS)
    assert.equal(claimCalls, 0, `${isolatedLeague} 无有效汇率时严禁调用 /price-tasks/claim`)
    assert.equal(searchCalls, 0, `${isolatedLeague} 无有效汇率时严禁查市集`)
    assert.equal(cnFetchCalls, 0, `${isolatedLeague} 严禁套用挑战赛季公共汇率`)
  }

  // 4. 国服隔离赛季（永久）存在有效本区正数汇率（如本地采样/手动 > 0）：允许正常领单、查价并回传
  let permClaimCalls = 0
  let permRateCalls = 0
  const permReports = []
  const permWithRateRunner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          permClaimCalls += 1
          return { ok: true, nextPollAfterSec: 600, tasks: [makeTask('lease-perm-ok')] }
        }
        permReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qPerm1', total: 15, result: ['d1', 'd2', 'd3'] }),
      fetch: async () => ({
        result: [
          makeListing('d1', 'S1', 'C1', 10, 'divine'),
          makeListing('d2', 'S2', 'C2', 11, 'divine'),
          makeListing('d3', 'S3', 'C3', 12, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: '永久', accountName: 'Me' }) },
    getLeague: () => '永久',
    getChaosPerDivine: () => {
      permRateCalls += 1
      return 280
    },
    enabledOverride: true,
    deviceId: 'dev-perm-ok',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const permOkRes = await permWithRateRunner.runOnce()
  assert.equal(permOkRes.outcome, 'completed')
  assert.equal(permOkRes.completed, 1)
  assert.equal(permClaimCalls, 1)
  assert.equal(permRateCalls, 1, '领单前解析出的有效本区汇率应在执行阶段直接复用，避免重复解析')
  assert.equal(permReports.length, 1)
  assert.equal(permReports[0].league, '永久')
  assert.equal(permReports[0].results[0].status, 'ok')
  assert.equal(permReports[0].results[0].chaosPerDivine, 280)
  assert.equal(permReports[0].results[0].priceChaos, 3080) // 11D * 280

  // 5. 普通挑战赛季（S31赛季）：不受拦截影响，正常领单与回报
  let normalClaimCalls = 0
  const normalReports = []
  const normalRunner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          normalClaimCalls += 1
          return { ok: true, nextPollAfterSec: 600, tasks: [makeTask('lease-s31-ok')] }
        }
        normalReports.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'qS31', total: 20, result: ['d1', 'd2', 'd3'] }),
      fetch: async () => ({
        result: [
          makeListing('d1', 'S1', 'C1', 20, 'divine'),
          makeListing('d2', 'S2', 'C2', 21, 'divine'),
          makeListing('d3', 'S3', 'C3', 22, 'divine')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 350,
    enabledOverride: true,
    deviceId: 'dev-s31-ok',
    now: () => nowMs,
    waitImpl: async () => {}
  })
  const normalRes = await normalRunner.runOnce()
  assert.equal(normalRes.outcome, 'completed')
  assert.equal(normalRes.completed, 1)
  assert.equal(normalClaimCalls, 1)
  assert.equal(normalReports.length, 1)
  assert.equal(normalReports[0].league, 'S31赛季')
  assert.equal(normalReports[0].results[0].status, 'ok')
  assert.equal(normalReports[0].results[0].priceChaos, 7350) // 21D * 350
})

test('PriceTaskRunner: base_type 洁净查询（势力排他 + 非腐化/分裂/追忆/镜像）与领单回传 + mergeLocalObservation 闭环', async () => {
  // 1. 无势力底材：国服 securable + type 中文无 name + 6 经典势力全排他
  const plainCnQ = buildTaskTradeQuery({
    itemKey: 'base:opal-ring:ilvl84',
    kind: 'base',
    nameZh: '蛋白石戒指',
    nameEn: 'Opal Ring',
    querySpec: {
      strategy: 'base_type',
      typeZh: '蛋白石戒指',
      typeEn: 'Opal Ring',
      ilvlMin: 84,
      influences: []
    }
  }, { serverId: 'cn' })
  assert.equal(plainCnQ.query.status.option, 'securable')
  assert.equal(plainCnQ.query.type, '蛋白石戒指')
  assert.equal(plainCnQ.query.name, undefined)
  assert.equal(plainCnQ.query.filters.type_filters.filters.rarity.option, 'nonunique')
  assert.equal(plainCnQ.query.filters.misc_filters.filters.ilvl.min, 84)
  assert.equal(plainCnQ.query.filters.misc_filters.filters.corrupted.option, 'false')
  assert.equal(plainCnQ.query.filters.misc_filters.filters.fractured_item.option, 'false')
  assert.equal(plainCnQ.query.filters.misc_filters.filters.synthesised_item.option, 'false')
  assert.equal(plainCnQ.query.filters.misc_filters.filters.mirrored.option, 'false')
  assert.equal(plainCnQ.query.filters.misc_filters.filters.split.option, 'false')
  assert.equal(plainCnQ.query.filters.trade_filters.filters.collapse.option, 'true')
  assert.equal(plainCnQ.query.filters.trade_filters.filters.price.option, 'chaos_divine')
  assert.equal(plainCnQ.query.stats[0].filters.length, 0)
  const plainNotGroup = plainCnQ.query.stats.find((g) => g.type === 'not')
  assert.equal(plainNotGroup.filters.length, 6, '无势力底材必须通过 not 组排除全部 6 种经典势力')

  // 2. 单势力底材：国际服 available + 正向 Shaper + 其余 5 势力排他
  const shaperIntlQ = buildTaskTradeQuery({
    itemKey: 'base:twilight-regalia:ilvl86:shaper',
    kind: 'base',
    querySpec: {
      strategy: 'base_type',
      typeZh: '暮光法衣',
      typeEn: 'Twilight Regalia',
      ilvlMin: 86,
      influences: ['shaper']
    }
  }, { serverId: 'international' })
  assert.equal(shaperIntlQ.query.status.option, 'available')
  assert.equal(shaperIntlQ.query.type, 'Twilight Regalia')
  assert.deepEqual(shaperIntlQ.query.stats[0].filters, [{ id: 'pseudo.pseudo_has_shaper_influence' }])
  const shaperNotGroup = shaperIntlQ.query.stats.find((g) => g.type === 'not')
  assert.equal(shaperNotGroup.filters.length, 5)
  assert.equal(shaperNotGroup.filters.some((f) => f.id === 'pseudo.pseudo_has_shaper_influence'), false)

  // 3. 端到端领单执行 base_type：声明 supported_kinds/supported_strategies、查市集、写本地 crowdsourced 缓存并上报 /price-tasks/report
  const cloudCalls = []
  const crowdProvider = new CrowdsourcedPriceProvider({ realm: 'cn' })
  const seenTradeQueries = []
  const nowMs = Date.parse('2026-12-30T11:00:00.000Z')

  const runner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        cloudCalls.push({ pathname, body })
        if (pathname === '/price-tasks/claim') {
          return {
            ok: true,
            nextPollAfterSec: 600,
            tasks: [{
              leaseId: 'lease-base-1',
              itemKey: 'base:opal-ring:ilvl84:shaper',
              kind: 'base',
              category: 'base',
              nameZh: '蛋白石戒指',
              nameEn: 'Opal Ring',
              querySpec: {
                strategy: 'base_type',
                typeZh: '蛋白石戒指',
                typeEn: 'Opal Ring',
                ilvlMin: 84,
                influences: ['shaper']
              }
            }]
          }
        }
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async (_league, queryPayload) => {
        seenTradeQueries.push(queryPayload)
        return { id: 'qBase1', total: 14, result: ['b1', 'b2', 'b3', 'b4'] }
      },
      fetch: async () => ({
        result: [
          makeListing('b1', 'S1', 'C1', 80, 'chaos'),
          makeListing('b2', 'S2', 'C2', 90, 'chaos'),
          makeListing('b3', 'S3', 'C3', 100, 'chaos'),
          makeListing('b4', 'S4', 'C4', 110, 'chaos')
        ]
      })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    crowdsourcedPriceProvider: crowdProvider,
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 300,
    enabledOverride: true,
    deviceId: 'dev-base-1',
    now: () => nowMs,
    waitImpl: async () => {}
  })

  const res = await runner.runOnce()
  assert.equal(res.outcome, 'completed')
  assert.equal(res.completed, 1)
  assert.equal(seenTradeQueries[0].query.type, '蛋白石戒指')
  assert.equal(seenTradeQueries[0].query.filters.misc_filters.filters.fractured_item.option, 'false')

  const claimBody = cloudCalls.find((c) => c.pathname === '/price-tasks/claim').body
  assert.ok(claimBody.supported_kinds.includes('base'))
  assert.ok(claimBody.supported_strategies.includes('base_type'))

  const reportBody = cloudCalls.find((c) => c.pathname === '/price-tasks/report').body
  assert.equal(reportBody.results[0].itemKey, 'base:opal-ring:ilvl84:shaper')
  assert.equal(reportBody.results[0].status, 'ok')
  assert.equal(reportBody.results[0].priceChaos, 95)

  const cached = crowdProvider.getCachedLeagueItemsSync('S31赛季').itemsByKey['base:opal-ring:ilvl84:shaper']
  assert.ok(cached)
  assert.equal(cached.chaosValue, 95)
  assert.equal(cached.kind, 'base')
})

test('Item 708 Slice A: 5 项新派单策略能力声明、精确 Trade API 载荷、_writeBackLocalCache 回退与双服隔离', async () => {
  // 1. 能力声明包含全部 14 种策略（既有 8 种 + base_type + 新增 5 种）
  for (const strategy of ['gem_variant', 'blighted_map', 'logbook', 'sanctum_tome', 'unique_6l', 'base_type']) {
    assert.ok(SUPPORTED_PRICE_TASK_STRATEGIES.includes(strategy), `缺少策略声明: ${strategy}`)
  }

  // 2. gem_variant：普通 20/20（字段名必须是 quality 而非 gem_quality）
  const gem2020 = buildTaskTradeQuery({
    itemKey: 'gem:lightning-strike:l20:q20:c0',
    querySpec: {
      strategy: 'gem_variant',
      nameZh: '闪电打击',
      nameEn: 'Lightning Strike',
      typeZh: '闪电打击',
      typeEn: 'Lightning Strike',
      tradeCategory: 'gem',
      gemLevel: 20,
      gemQuality: 20,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(gem2020.query.type, '闪电打击')
  assert.equal(gem2020.query.filters.type_filters.filters.category.option, 'gem')
  assert.deepEqual(gem2020.query.filters.misc_filters.filters.gem_level, { min: 20, max: 20 })
  assert.deepEqual(gem2020.query.filters.misc_filters.filters.quality, { min: 20 })
  assert.equal(gem2020.query.filters.misc_filters.filters.gem_quality, undefined)
  assert.equal(gem2020.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 2b. gem_variant：启蒙 Lv3（gemQuality === 0 时不发 quality 下限）
  const enlightenLv3 = buildTaskTradeQuery({
    itemKey: 'gem:enlighten-support:l3:q0:c0',
    querySpec: {
      strategy: 'gem_variant',
      nameZh: '启蒙（辅）(3级)',
      nameEn: 'Enlighten Support (Lv3)',
      typeZh: '启蒙（辅）',
      typeEn: 'Enlighten Support',
      gemLevel: 3,
      gemQuality: 0,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(enlightenLv3.query.type, '启蒙（辅）')
  assert.deepEqual(enlightenLv3.query.filters.misc_filters.filters.gem_level, { min: 3, max: 3 })
  assert.equal(enlightenLv3.query.filters.misc_filters.filters.quality, undefined)

  // 2c. gem_variant：转质宝石必须传 type: { option: baseType, discriminator }
  const transfigured = buildTaskTradeQuery({
    itemKey: 'gem:penance-brand:l20:q20:c0:dalt_x',
    querySpec: {
      strategy: 'gem_variant',
      nameZh: '辐照之忏悔烙印',
      nameEn: 'Penance Brand of Dissipation',
      typeZh: '忏悔烙印',
      typeEn: 'Penance Brand',
      discriminator: 'alt_x',
      gemLevel: 20,
      gemQuality: 20,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.deepEqual(transfigured.query.type, { option: '忏悔烙印', discriminator: 'alt_x' })
  assert.deepEqual(transfigured.query.filters.misc_filters.filters.quality, { min: 20 })

  // 2d. gem_variant：瓦尔宝石传完整「瓦尔：」名 + corrupted: 'true'
  const vaalGem = buildTaskTradeQuery({
    itemKey: 'gem:vaal-grace:l21:q20:c1',
    querySpec: {
      strategy: 'gem_variant',
      nameZh: '瓦尔：优雅',
      nameEn: 'Vaal Grace',
      typeZh: '瓦尔：优雅',
      typeEn: 'Vaal Grace',
      gemLevel: 21,
      gemQuality: 20,
      corrupted: true
    }
  }, { serverId: 'cn' })
  assert.equal(vaalGem.query.type, '瓦尔：优雅')
  assert.equal(vaalGem.query.filters.misc_filters.filters.corrupted.option, 'true')

  // 3. blighted_map：严禁传 query.type，区分 map_blighted 与 map_uberblighted
  const blightedT16 = buildTaskTradeQuery({
    itemKey: 'map:blighted:t16',
    querySpec: {
      strategy: 'blighted_map',
      nameZh: '菌潮地图 (T16)',
      nameEn: 'Blighted Map (T16)',
      mapTier: 16,
      blightType: 'blighted',
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(blightedT16.query.type, undefined, 'blighted_map 严禁传 query.type')
  assert.equal(blightedT16.query.filters.type_filters.filters.category.option, 'map')
  assert.deepEqual(blightedT16.query.filters.map_filters.filters.map_tier, { min: 16, max: 16 })
  assert.equal(blightedT16.query.filters.map_filters.filters.map_blighted.option, 'true')
  assert.equal(blightedT16.query.filters.map_filters.filters.map_uberblighted, undefined)
  assert.equal(blightedT16.query.filters.misc_filters.filters.corrupted.option, 'false')

  const uberBlighted = buildTaskTradeQuery({
    itemKey: 'map:blight-ravaged:t16',
    querySpec: {
      strategy: 'blighted_map',
      mapTier: 16,
      blightType: 'blight-ravaged',
      corrupted: false
    }
  }, { serverId: 'international' })
  assert.equal(uberBlighted.query.type, undefined)
  assert.equal(uberBlighted.query.filters.map_filters.filters.map_uberblighted.option, 'true')
  assert.equal(uberBlighted.query.filters.map_filters.filters.map_blighted, undefined)

  // 4. logbook：type + category: 'logbook' + area_level >= 83 + factionStatId + corrupted: 'false'
  const logbookQ = buildTaskTradeQuery({
    itemKey: 'logbook:83:mercenaries',
    querySpec: {
      strategy: 'logbook',
      typeZh: '先祖秘藏日志',
      typeEn: 'Expedition Logbook',
      tradeCategory: 'logbook',
      areaLevelMin: 83,
      factionStatId: 'pseudo.pseudo_logbook_faction_mercenaries',
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(logbookQ.query.type, '先祖秘藏日志')
  assert.equal(logbookQ.query.filters.type_filters.filters.category.option, 'logbook')
  assert.deepEqual(logbookQ.query.filters.map_filters.filters.area_level, { min: 83 })
  assert.deepEqual(logbookQ.query.stats[0].filters, [{ id: 'pseudo.pseudo_logbook_faction_mercenaries', disabled: false }])
  assert.equal(logbookQ.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 5. sanctum_tome：type + category: 'sanctum.research' + area_level >= 83 + corrupted: 'false'
  const tomeQ = buildTaskTradeQuery({
    itemKey: 'sanctum:forbidden-tome:83',
    querySpec: {
      strategy: 'sanctum_tome',
      typeZh: '禁域典籍',
      typeEn: 'Forbidden Tome',
      tradeCategory: 'sanctum.research',
      areaLevelMin: 83,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(tomeQ.query.type, '禁域典籍')
  assert.equal(tomeQ.query.filters.type_filters.filters.category.option, 'sanctum.research')
  assert.deepEqual(tomeQ.query.filters.map_filters.filters.area_level, { min: 83 })
  assert.equal(tomeQ.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 6. unique_6l：name + type + rarity: 'unique' + socket_filters.links.min: 6 + corrupted: 'false'
  const unique6lQ = buildTaskTradeQuery({
    itemKey: 'unique6l:lightning-coil',
    querySpec: {
      strategy: 'unique_6l',
      nameZh: '雷语',
      nameEn: 'Lightning Coil',
      typeZh: '荒野锁铠',
      typeEn: 'Desert Brigandine',
      linksMin: 6,
      corrupted: false
    }
  }, { serverId: 'cn' })
  assert.equal(unique6lQ.query.name, '雷语')
  assert.equal(unique6lQ.query.type, '荒野锁铠')
  assert.equal(unique6lQ.query.filters.type_filters.filters.rarity.option, 'unique')
  assert.deepEqual(unique6lQ.query.filters.socket_filters.filters.links, { min: 6 })
  assert.equal(unique6lQ.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 7. normalizeCrowdsourcedEntry 透传可选 variant / ilvlMin；_writeBackLocalCache 回退 typeZh/typeEn
  const normalized = normalizeCrowdsourcedEntry({
    itemKey: 'base:opal-ring:ilvl84:shaper',
    chaosValue: 120,
    variant: 'shaper',
    ilvlMin: 84
  })
  assert.equal(normalized.variant, 'shaper')
  assert.equal(normalized.ilvlMin, 84)

  const crowdCn = new CrowdsourcedPriceProvider({ realm: 'cn' })
  const runner = new PriceTaskRunner({
    server: getServer('cn'),
    crowdsourcedPriceProvider: crowdCn,
    enabledOverride: true
  })
  const writeCases = [
    { itemKey: 'gem:penance-brand:l20:q20:c0:dalt_x', kind: 'gem', category: 'gem', querySpec: { typeZh: '忏悔烙印', typeEn: 'Penance Brand', variant: 'alt_x' }, priceChaos: 350 },
    { itemKey: 'unique6l:lightning-coil', kind: 'unique', category: 'unique', querySpec: { typeZh: '荒野锁铠', typeEn: 'Desert Brigandine', variant: '6l' }, priceChaos: 520 },
    { itemKey: 'map:blighted:t16', kind: 'map', category: 'map', querySpec: { typeZh: '菌潮地图 (T16)', typeEn: 'Blighted Map (T16)' }, priceChaos: 18 },
    { itemKey: 'logbook:83:mercenaries', kind: 'exact', category: 'seasonal', querySpec: { typeZh: '先祖秘藏日志', typeEn: 'Expedition Logbook' }, priceChaos: 42 },
    { itemKey: 'sanctum:forbidden-tome:83', kind: 'exact', category: 'seasonal', querySpec: { typeZh: '禁域典籍', typeEn: 'Forbidden Tome' }, priceChaos: 25 },
    { itemKey: 'base:opal-ring:ilvl86', kind: 'base', category: 'base', querySpec: { typeZh: '蛋白石戒指', typeEn: 'Opal Ring', ilvlMin: 86 }, priceChaos: 110 }
  ]
  for (const c of writeCases) {
    await runner._writeBackLocalCache({
      league: 'S31赛季',
      task: { itemKey: c.itemKey, kind: c.kind, category: c.category, querySpec: c.querySpec },
      reportItem: { itemKey: c.itemKey, priceChaos: c.priceChaos, priceDivine: null, sellerCount: 5, fetchedAt: '2026-12-30T12:00:00.000Z' }
    })
    const hit = crowdCn.getCachedLeagueItemsSync('S31赛季').itemsByKey[c.itemKey]
    assert.ok(hit, `${c.itemKey} 应写入 localOverlay`)
    assert.equal(hit.chaosValue, c.priceChaos)
    assert.equal(hit.nameZh, c.querySpec.typeZh, 'nameZh 缺省时应安全回退 querySpec.typeZh')
    assert.equal(hit.nameEn, c.querySpec.typeEn, 'nameEn 缺省时应安全回退 querySpec.typeEn')
  }

  // 8. attachCrowdsourcedToCatalog 双服严格隔离（绝不跨服混用）
  const cnCatalog = { provider: 'cn-price-db', league: 'S31赛季', chaosPerDivine: 200, indexes: {}, crowdsourcedByKey: {} }
  const intlCatalog = { provider: 'poe.ninja', league: 'S31赛季', chaosPerDivine: 150, indexes: {}, crowdsourcedByKey: {} }
  const attachedCn = attachCrowdsourcedToCatalog(cnCatalog, crowdCn, 'S31赛季')
  assert.equal(attachedCn.crowdsourcedByKey['sanctum:forbidden-tome:83']?.chaosValue, 25)
  const crossServerBlocked = attachCrowdsourcedToCatalog(intlCatalog, crowdCn, 'S31赛季')
  assert.equal(crossServerBlocked.crowdsourcedByKey['sanctum:forbidden-tome:83'], undefined, '国际服 catalog 严禁合并 cn provider')
})

test('CrowdsourcedPriceProvider & PriceTaskRunner: emptyByKey 解析、过期过滤、正价覆盖与主动派单 empty 本地写回', async () => {
  let nowMs = Date.parse('2026-12-31T08:00:00.000Z')
  const snapshotPayload = {
    schemaVersion: 1,
    generatedAt: '2026-12-31T07:59:00.000Z',
    realms: {
      cn: {
        leagues: {
          'S31赛季': {
            updatedAt: '2026-12-31T07:58:00.000Z',
            chaosPerDivine: 210,
            itemsByKey: {
              'unid:sublime-vision': {
                itemKey: 'unid:sublime-vision',
                kind: 'unidentified_unique',
                category: 'unique',
                nameZh: '崇高愿景',
                nameEn: 'Sublime Vision',
                chaosValue: 18000,
                divineValue: 85.71,
                sellerCount: 6,
                reporterCount: 2,
                confidence: 'crowdsourced',
                updatedAt: '2026-12-31T07:50:00.000Z'
              }
            },
            emptyByKey: {
              'unid:impossible-escape': {
                itemKey: 'unid:impossible-escape',
                kind: 'unidentified_unique',
                category: 'unique',
                nameZh: '无所遁形',
                nameEn: 'Impossible Escape',
                status: 'no_listings',
                checkedAt: '2026-12-31T07:40:00.000Z',
                expiresAt: '2026-12-31T09:40:00.000Z',
                emptyCount: 2
              },
              'unid:expired-item': {
                itemKey: 'unid:expired-item',
                kind: 'unidentified_unique',
                category: 'unique',
                nameZh: '过期空单',
                nameEn: 'Expired Empty',
                status: 'no_listings',
                checkedAt: '2026-12-31T05:00:00.000Z',
                expiresAt: '2026-12-31T07:00:00.000Z',
                emptyCount: 1
              },
              'unid:sublime-vision': {
                itemKey: 'unid:sublime-vision',
                kind: 'unidentified_unique',
                category: 'unique',
                nameZh: '崇高愿景',
                nameEn: 'Sublime Vision',
                status: 'no_listings',
                checkedAt: '2026-12-31T07:45:00.000Z',
                expiresAt: '2026-12-31T09:45:00.000Z',
                emptyCount: 1
              }
            }
          }
        }
      }
    }
  }

  const provider = new CrowdsourcedPriceProvider({
    realm: 'cn',
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify(snapshotPayload), {
      status: 200,
      headers: { etag: '"crowd-empty-1"' }
    })
  })

  const res = await provider.fetchLeagueItems({ league: 'S31赛季', force: true })
  assert.equal(res.emptyByKey['unid:impossible-escape']?.status, 'no_listings')
  assert.equal(res.emptyByKey['unid:impossible-escape']?.emptyCount, 2)
  assert.equal(res.emptyByKey['unid:expired-item'], undefined, '超过 expiresAt 的无挂单条目应自动过滤')
  assert.equal(res.emptyByKey['unid:sublime-vision'], undefined, '已有有效正价的条目不得同时出现在 emptyByKey')

  // 本地 mergeLocalEmptyObservation 30m TTL + 写正价自动清除
  assert.equal(provider.mergeLocalEmptyObservation('S31赛季', {
    itemKey: 'unid:progenesis',
    nameZh: '原初之源',
    nameEn: 'Progenesis',
    status: 'no_listings'
  }), true)
  const syncWithLocalEmpty = provider.getCachedLeagueItemsSync('S31赛季')
  assert.equal(syncWithLocalEmpty.emptyByKey['unid:progenesis']?.status, 'no_listings')

  const attached = attachCrowdsourcedToCatalog(
    { provider: 'cn-price-db', league: 'S31赛季', chaosPerDivine: 210, indexes: {}, crowdsourcedByKey: {} },
    provider,
    'S31赛季'
  )
  assert.equal(attached.emptyByKey['unid:impossible-escape']?.status, 'no_listings')
  assert.equal(attached.emptyByKey['unid:progenesis']?.status, 'no_listings')

  // 写入正价时自动清除同 key 的本地空单覆盖与快照空单
  provider.mergeLocalObservation('S31赛季', {
    itemKey: 'unid:progenesis',
    chaosValue: 12000,
    sellerCount: 5
  })
  const syncAfterPriced = provider.getCachedLeagueItemsSync('S31赛季')
  assert.equal(syncAfterPriced.itemsByKey['unid:progenesis']?.chaosValue, 12000)
  assert.equal(syncAfterPriced.emptyByKey['unid:progenesis'], undefined, '写入正价后必须自动清除同 key 的无挂单状态')

  // 推进时间超过 2 小时，后端下发的 unid:impossible-escape（expiresAt=09:40）自动失效
  nowMs = Date.parse('2026-12-31T09:45:00.000Z')
  assert.equal(provider.getCachedLeagueItemsSync('S31赛季').emptyByKey['unid:impossible-escape'], undefined)

  // PriceTaskRunner 主动派单查出 0 挂单（status === 'empty'）同步写回 crowdsourcedPriceProvider 与 bossProfitService
  const bossEmptyIngests = []
  const reportedPayloads = []
  const runner = new PriceTaskRunner({
    server: getServer('cn'),
    cloudClient: {
      request: async (pathname, { body }) => {
        if (pathname === '/price-tasks/claim') {
          return {
            ok: true,
            nextPollAfterSec: 600,
            tasks: [{
              leaseId: 'lease-empty-1',
              itemKey: 'unid:impossible-escape',
              kind: 'unidentified_unique',
              category: 'unique',
              nameZh: '无所遁形',
              nameEn: 'Impossible Escape',
              querySpec: {
                strategy: 'trade_unidentified',
                nameZh: '无所遁形',
                nameEn: 'Impossible Escape',
                typeZh: '翠绿珠宝',
                typeEn: 'Viridian Jewel',
                identified: false,
                corrupted: false
              }
            }]
          }
        }
        reportedPayloads.push(body)
        return { ok: true, accepted: 1, rejected: 0 }
      }
    },
    tradeClient: {
      getRecommendedDelayMs: () => 0,
      isRateLimited: () => false,
      search: async () => ({ id: 'q-empty-dispatch', total: 0, result: [] }),
      fetch: async () => ({ result: [] })
    },
    tradeAuth: { getStatus: () => ({ authenticated: true, league: 'S31赛季', accountName: 'Me' }) },
    crowdsourcedPriceProvider: provider,
    bossProfitService: {
      ingestExternalEmptyResult: async (payload) => { bossEmptyIngests.push(payload) }
    },
    getLeague: () => 'S31赛季',
    getChaosPerDivine: () => 210,
    enabledOverride: true,
    deviceId: 'dev-empty-1',
    now: () => nowMs,
    waitImpl: async () => {}
  })

  const runRes = await runner.runOnce()
  assert.equal(runRes.outcome, 'completed')
  assert.equal(reportedPayloads.length, 1)
  assert.equal(reportedPayloads[0].results[0].status, 'empty')
  assert.equal(provider.getCachedLeagueItemsSync('S31赛季').emptyByKey['unid:impossible-escape']?.status, 'no_listings')
  assert.equal(bossEmptyIngests.length, 1)
  assert.equal(bossEmptyIngests[0].itemKey, 'unid:impossible-escape')

  // 推进 31 分钟，本地 empty overlay 自动过期
  nowMs += 31 * 60 * 1000
  assert.equal(provider.getCachedLeagueItemsSync('S31赛季').emptyByKey['unid:impossible-escape'], undefined)
})

test('buildTaskTradeQuery 自动修正 8 项天生腐化未鉴定盲盒及临峰的 corrupted=true 过滤', () => {
  const corruptedUnidTasks = [
    ['unid:impossible-escape', '无所遁形', 'Impossible Escape'],
    ['unid:forbidden-flesh', '禁断之肉', 'Forbidden Flesh'],
    ['unid:forbidden-flame', '禁断之火', 'Forbidden Flame'],
    ['unid:skin-of-the-lords', '君主之肤', 'Skin of the Lords'],
    ['unid:voices', '天神之音', 'Voices'],
    ['unid:megalomaniac', '妄想症', 'Megalomaniac'],
    ['unid:split-personality', '人格分裂', 'Split Personality'],
    ['unid:the-adorned', '浮华', 'The Adorned']
  ]
  for (const [itemKey, nameZh, nameEn] of corruptedUnidTasks) {
    // 即使旧版后台 querySpec 误传 corrupted: false，客户端仍必须自动修正为 corrupted: 'true'
    const q = buildTaskTradeQuery({
      itemKey,
      nameZh,
      nameEn,
      querySpec: { strategy: 'trade_unidentified', nameZh, nameEn, identified: false, corrupted: false }
    }, { serverId: 'cn' })
    assert.equal(q.query.filters.misc_filters.filters.identified.option, 'false', `${itemKey} 必须未鉴定`)
    assert.equal(q.query.filters.misc_filters.filters.corrupted.option, 'true', `${itemKey} 必须自动修正为 corrupted=true`)
  }

  // 非天生腐化盲盒（如崇高愿景）保持 corrupted: 'false'
  const sublimeQ = buildTaskTradeQuery({
    itemKey: 'unid:sublime-vision',
    nameZh: '崇高愿景',
    nameEn: 'Sublime Vision',
    querySpec: { strategy: 'trade_unidentified', nameZh: '崇高愿景', nameEn: 'Sublime Vision', identified: false, corrupted: false }
  }, { serverId: 'cn' })
  assert.equal(sublimeQ.query.filters.misc_filters.filters.corrupted.option, 'false')

  // 天生腐化传奇临峰自动修正为 corrupted: 'true'
  const utmostQ = buildTaskTradeQuery({
    itemKey: 'unique:the-utmost',
    nameZh: '临峰',
    nameEn: 'The Utmost',
    querySpec: { strategy: 'catalog_unique', nameZh: '临峰', nameEn: 'The Utmost', corrupted: false }
  }, { serverId: 'cn' })
  assert.equal(utmostQ.query.filters.misc_filters.filters.corrupted.option, 'true')
})
