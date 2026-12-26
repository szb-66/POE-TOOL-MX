import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTradeCatalog } from '../electron/modules/priceCheck/catalog.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import {
  DEFAULT_PRICE_CHECK_SETTINGS,
  normalizePriceCheckSettings
} from '../src/utils/priceCheckSettings.js'
import {
  canLoadDistribution,
  createDistributionLoadController,
  shouldAutoLoadDistribution,
  shouldShowManualDistributionLoad
} from '../src/domains/priceCheck/priceCheckDistributionUi.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const catalogPath = path.join(repoRoot, 'electron/modules/priceCheck/catalog.json')

function makeSnapshot({
  status = 'ready',
  queryId = 'q1',
  fetched = 10,
  target = 100,
  complete = false,
  rateLimit = null
} = {}) {
  return {
    status,
    rateLimit,
    result: queryId
      ? {
          queryId,
          total: 200,
          distribution: { fetched, target, complete, usable: Math.min(fetched, 6), groups: [] }
        }
      : null
  }
}

test('查价设置归一化默认开启价格分布自动抓取并支持显式关闭', () => {
  assert.equal(DEFAULT_PRICE_CHECK_SETTINGS.autoLoadDistribution, true)
  assert.equal(normalizePriceCheckSettings({}).autoLoadDistribution, true)
  assert.equal(normalizePriceCheckSettings({ autoLoadDistribution: true }).autoLoadDistribution, true)
  assert.equal(normalizePriceCheckSettings({ autoLoadDistribution: false }).autoLoadDistribution, false)
})

test('默认/记忆停留在价格分布 Tab 且开启自动抓取时自动触发一次补抓且不重复发请求', async () => {
  let loadCalls = 0
  let resolveLoad
  const loadingStates = []
  const controller = createDistributionLoadController({
    loadDistribution: () => {
      loadCalls += 1
      return new Promise((resolve) => { resolveLoad = resolve })
    },
    onLoadingChange: (loading) => loadingStates.push(loading)
  })

  const first = makeSnapshot({ queryId: 'q1', fetched: 10, complete: false })
  const pending = controller.maybeAutoLoad({
    previewMode: false,
    resultView: 'distribution',
    autoLoadDistribution: true,
    snapshot: first
  })

  assert.equal(loadCalls, 1)
  assert.deepEqual(loadingStates, [true])

  // 抓取中途推送进度更新（20/100）时不得重复触发
  const second = makeSnapshot({ queryId: 'q1', fetched: 20, complete: false })
  const duplicate = await controller.maybeAutoLoad({
    previewMode: false,
    resultView: 'distribution',
    autoLoadDistribution: true,
    snapshot: second
  })
  assert.equal(duplicate, false)
  assert.equal(loadCalls, 1)

  resolveLoad()
  assert.equal(await pending, true)
  assert.deepEqual(loadingStates, [true, false])

  // 同一 queryId 已自动尝试过（例如遇到限流或已结束），不再自动死循环重试
  const rateLimited = makeSnapshot({
    queryId: 'q1',
    fetched: 20,
    complete: false,
    rateLimit: { code: 'RATE_LIMITED', details: { retryAfter: 5 } }
  })
  assert.equal(
    await controller.maybeAutoLoad({
      previewMode: false,
      resultView: 'distribution',
      autoLoadDistribution: true,
      snapshot: rateLimited
    }),
    false
  )
  assert.equal(loadCalls, 1)
  assert.equal(
    shouldShowManualDistributionLoad({
      snapshot: rateLimited,
      autoLoadDistribution: true,
      loading: false
    }),
    true
  )
})

test('关闭自动抓取开关时停留在首轮样本，仅手动点击才继续抓取', async () => {
  let loadCalls = 0
  const controller = createDistributionLoadController({
    loadDistribution: async () => { loadCalls += 1 }
  })
  const snapshot = makeSnapshot({ queryId: 'q-manual', fetched: 10, complete: false })

  // 停留在价格分布 Tab，但关闭了自动抓取
  const autoStarted = await controller.maybeAutoLoad({
    previewMode: false,
    resultView: 'distribution',
    autoLoadDistribution: false,
    snapshot
  })
  assert.equal(autoStarted, false)
  assert.equal(loadCalls, 0)
  assert.equal(
    shouldShowManualDistributionLoad({
      snapshot,
      autoLoadDistribution: false,
      loading: false
    }),
    true
  )

  // 手动点击「加载全部样本」
  const manualStarted = await controller.loadManually(snapshot)
  assert.equal(manualStarted, true)
  assert.equal(loadCalls, 1)

  // 抓满后不再显示手动加载按钮
  const completed = makeSnapshot({ queryId: 'q-manual', fetched: 100, complete: true })
  assert.equal(canLoadDistribution(completed), false)
  assert.equal(
    shouldShowManualDistributionLoad({
      snapshot: completed,
      autoLoadDistribution: false,
      loading: false
    }),
    false
  )
})

test('重新搜索或关闭窗口切换查询时隔离旧请求状态并自动补抓新查询', async () => {
  const resolvers = []
  const loadingStates = []
  const controller = createDistributionLoadController({
    loadDistribution: () => new Promise((resolve) => { resolvers.push(resolve) }),
    onLoadingChange: (loading) => loadingStates.push(loading)
  })

  // 查询 q1 开始补抓
  const p1 = controller.maybeAutoLoad({
    resultView: 'distribution',
    autoLoadDistribution: true,
    snapshot: makeSnapshot({ queryId: 'q1', fetched: 10, complete: false })
  })
  assert.equal(resolvers.length, 1)
  assert.equal(loadingStates.at(-1), true)

  // 用户点击重新搜索，状态先切为 loading
  await controller.maybeAutoLoad({
    resultView: 'distribution',
    autoLoadDistribution: true,
    snapshot: makeSnapshot({ status: 'loading', queryId: '' })
  })
  assert.equal(loadingStates.at(-1), false)

  // 新查询 q2 返回首轮 10 条，自动启动 q2 补抓
  const p2 = controller.maybeAutoLoad({
    resultView: 'distribution',
    autoLoadDistribution: true,
    snapshot: makeSnapshot({ queryId: 'q2', fetched: 10, complete: false })
  })
  assert.equal(resolvers.length, 2)
  assert.equal(loadingStates.at(-1), true)

  // 旧请求 q1 此时迟到结束，不得把 q2 的 loading 状态清掉
  resolvers[0]()
  await p1
  assert.equal(loadingStates.at(-1), true)

  // q2 真正结束后 loading 才归 false
  resolvers[1]()
  await p2
  assert.equal(loadingStates.at(-1), false)

  // 预览模式下不自动抓取
  assert.equal(
    shouldAutoLoadDistribution({
      previewMode: true,
      resultView: 'distribution',
      autoLoadDistribution: true,
      snapshot: makeSnapshot({ queryId: 'q3', fetched: 10, complete: false })
    }),
    false
  )
})

test('PriceCheckService 保留 autoLoadDistribution 选项、对并发 loadDistribution 单飞去重，并在浮窗关闭时取消在途抓取', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = Array.from({ length: 30 }, (_, index) => `id-${index}`)
  let fetchCalls = 0
  let onOverlayClose = null
  let notifyWaitStarted
  const waitStarted = new Promise((resolve) => { notifyWaitStarted = resolve })
  const entry = (id) => ({
    id,
    listing: { account: { name: id }, price: { amount: 2, currency: 'chaos' } }
  })

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'dist-query', total: ids.length, result: ids }),
      fetch: async (_queryId, batch) => {
        fetchCalls += 1
        return { result: batch.map(entry) }
      }
    },
    catalog,
    catalogStatus: status,
    now: () => 0,
    distributionWait: (_ms, signal) => new Promise((resolve, reject) => {
      notifyWaitStarted()
      signal.addEventListener('abort', () => reject(new DOMException('查询已取消', 'AbortError')), { once: true })
    }),
    overlay: {
      create() {},
      update() {},
      close() { onOverlayClose?.('pointer-leave') },
      setOnClose(fn) { onOverlayClose = fn }
    }
  })

  // 默认开启，且 updateSettings 可关闭并在 getStatus/runtime 中保留（不依赖修改规则包 sanitizer）
  assert.equal(service.getStatus().options.autoLoadDistribution, true)
  const updated = service.updateSettings({ autoLoadDistribution: false })
  assert.equal(updated.options.autoLoadDistribution, false)
  assert.equal(service.getStatus().options.autoLoadDistribution, false)

  service.updateRuntime({ enabled: true, options: { autoLoadDistribution: false } })
  assert.equal(service.getStatus().options.autoLoadDistribution, false)

  await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  assert.equal(fetchCalls, 1)
  assert.equal(service.latest.result.distribution.complete, false)

  // 并发两次 loadDistribution 必须复用同一在途任务，不发重复请求
  const req1 = service.loadDistribution().catch((error) => error)
  const req2 = service.loadDistribution().catch((error) => error)
  await waitStarted
  assert.equal(fetchCalls, 2)

  // 浮窗因鼠标移出等原因关闭时，应立即取消在途分布抓取
  onOverlayClose?.('pointer-leave')
  const [res1, res2] = await Promise.all([req1, req2])
  assert.equal(res1.name, 'AbortError')
  assert.equal(res2.name, 'AbortError')
  assert.equal(fetchCalls, 2)
})

test('首轮抓取已覆盖全部匹配结果（<= 10 条）时 distribution.complete 立即为 true', async () => {
  const { catalog, status } = await loadTradeCatalog(catalogPath)
  const ids = ['only-1', 'only-2', 'only-3']
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: {
      clearCache() {},
      search: async () => ({ id: 'small-query', total: ids.length, result: ids }),
      fetch: async (_queryId, batch) => ({
        result: batch.map((id) => ({
          id,
          listing: { account: { name: id }, price: { amount: 5, currency: 'chaos' } }
        }))
      })
    },
    catalog,
    catalogStatus: status
  })
  service.updateRuntime({ enabled: true })
  const checked = await service.check({ league: 'S30', text: '物品类别: 通货\n稀 有 度: 普通\n混沌石' })
  assert.equal(checked.result.distribution.fetched, 3)
  assert.equal(checked.result.distribution.complete, true)
})

test('查价设置页提供价格分布自动抓取开关，浮窗实时同步配置并保留手动加载入口', async () => {
  const [page, overlay] = await Promise.all([
    fs.readFile(path.join(repoRoot, 'src/domains/priceCheck/PriceCheckView.vue'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'src/domains/priceCheck/PriceCheckOverlayView.vue'), 'utf8')
  ])
  assert.match(page, /label="价格分布自动抓取"[\s\S]*store\.settings\.autoLoadDistribution[\s\S]*changeSetting\('autoLoadDistribution'/)
  assert.match(overlay, /onSettingsChanged\(\(snapshot\)[\s\S]*Object\.assign\(queryOptions, snapshot\.options\)/)
  assert.match(overlay, /autoLoadDistribution:\s*queryOptions\.autoLoadDistribution/)
  assert.match(overlay, /canLoadMoreDistribution[\s\S]*loadDistributionManually/)
  assert.match(overlay, /加载全部样本/)
  assert.match(overlay, /继续抓取/)
})
