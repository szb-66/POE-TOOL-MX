import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const repoRoot = path.resolve(import.meta.dirname, '..')
const websiteDir = path.join(repoRoot, 'website')

const EXPECTED_ACTION_KEYS = [
  'download_cnb_header',
  'download_cnb_hero',
  'download_cnb_vault',
  'download_github_release',
  'open_cnb_releases_page',
  'copy_sha256',
  'click_bilibili_header',
  'click_bilibili_footer',
  'click_github_repo'
]

function loadSiteConfig() {
  const code = readFileSync(path.join(websiteDir, 'site-config.js'), 'utf8')
  const sandbox = { window: {} }
  vm.runInNewContext(code, sandbox, { filename: 'site-config.js' })
  return sandbox.window.POETOOL_SITE_CONFIG
}

function loadAnalyticsUtils(extraGlobals = {}) {
  const code = readFileSync(path.join(websiteDir, 'app.js'), 'utf8')
  const sandbox = {
    globalThis: {},
    URL,
    URLSearchParams,
    Blob,
    AbortController,
    setTimeout,
    clearTimeout
  }
  Object.defineProperties(sandbox, Object.getOwnPropertyDescriptors(extraGlobals))
  sandbox.globalThis = sandbox
  vm.runInNewContext(code, sandbox, { filename: 'app.js' })
  return {
    releaseUtils: sandbox.__POE_WEBSITE_RELEASE_UTILS,
    analyticsUtils: sandbox.__POE_WEBSITE_ANALYTICS_UTILS
  }
}

function parseAttributes(attrText) {
  const attrs = {}
  const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*"([^"]*)")?/g
  let match
  while ((match = attrRe.exec(attrText)) !== null) {
    attrs[match[1]] = match[2] === undefined ? '' : match[2]
  }
  return attrs
}

function extractTagsWithAttr(html, attrName) {
  const regex = new RegExp(`<(a|button)\\b([^>]*\\b${attrName}\\b[^>]*)>`, 'gi')
  const results = []
  let match
  while ((match = regex.exec(html)) !== null) {
    results.push({
      tag: match[1].toLowerCase(),
      attrs: parseAttributes(match[2])
    })
  }
  return results
}

function createInteractiveElement(attrs = {}) {
  const attrMap = new Map(Object.entries(attrs))
  const listeners = new Map()
  return {
    textContent: '',
    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null
    },
    setAttribute(name, value) {
      attrMap.set(name, String(value))
    },
    removeAttribute(name) {
      attrMap.delete(name)
    },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push({ fn, opts })
    },
    click(event = null) {
      const evt = event || {
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {
          this.propagationStopped = true
        }
      }
      for (const entry of listeners.get('click') || []) {
        entry.fn(evt)
      }
      return evt
    },
    getListenerCount(type) {
      return (listeners.get(type) || []).length
    }
  }
}

class MockBlob {
  constructor(parts, options = {}) {
    this.parts = parts
    this.type = options.type || ''
    this.text = parts.map((p) => String(p)).join('')
  }
}

test('官网 HTML 9 处核心转化与外链埋点全覆盖、与后台白名单 100% 对齐且无内联脚本样式', () => {
  const html = readFileSync(path.join(websiteDir, 'index.html'), 'utf8')
  const { analyticsUtils } = loadAnalyticsUtils()

  assert.deepEqual([...analyticsUtils.SITE_ANALYTICS_ACTION_KEYS], EXPECTED_ACTION_KEYS)
  assert.equal(analyticsUtils.SITE_PING_URL, '/v1/site-ping')
  assert.equal(analyticsUtils.SITE_ANALYTICS_THROTTLE_MS, 1500)

  const taggedElements = extractTagsWithAttr(html, 'data-site-action')
  assert.equal(taggedElements.length, 10)

  const actionKeysInHtml = taggedElements.map((el) => el.attrs['data-site-action'])
  const uniqueKeysInHtml = new Set(actionKeysInHtml)
  assert.deepEqual([...uniqueKeysInHtml].sort(), [...EXPECTED_ACTION_KEYS].sort())

  // 逐一核对每类入口与其专属 actionKey 绑定关系
  const headerCnb = taggedElements.filter((el) => el.attrs['data-site-action'] === 'download_cnb_header')
  const heroCnb = taggedElements.filter((el) => el.attrs['data-site-action'] === 'download_cnb_hero')
  const vaultCnb = taggedElements.filter((el) => el.attrs['data-site-action'] === 'download_cnb_vault')
  assert.equal(headerCnb.length, 1)
  assert.equal(heroCnb.length, 1)
  assert.equal(vaultCnb.length, 1)
  assert.ok('data-cnb-download-link' in headerCnb[0].attrs)
  assert.ok('data-cnb-download-link' in heroCnb[0].attrs)
  assert.ok('data-cnb-download-link' in vaultCnb[0].attrs)

  const ghRelease = taggedElements.filter((el) => el.attrs['data-site-action'] === 'download_github_release')
  assert.equal(ghRelease.length, 1)
  assert.ok('data-github-release-link' in ghRelease[0].attrs)

  const cnbReleasesPage = taggedElements.filter((el) => el.attrs['data-site-action'] === 'open_cnb_releases_page')
  assert.equal(cnbReleasesPage.length, 1)
  assert.ok('data-cnb-link' in cnbReleasesPage[0].attrs)

  const copyBtn = taggedElements.filter((el) => el.attrs['data-site-action'] === 'copy_sha256')
  assert.equal(copyBtn.length, 1)
  assert.equal(copyBtn[0].tag, 'button')
  assert.equal(copyBtn[0].attrs.id, 'copyChecksumBtn')

  const biliHeader = taggedElements.filter((el) => el.attrs['data-site-action'] === 'click_bilibili_header')
  const biliFooter = taggedElements.filter((el) => el.attrs['data-site-action'] === 'click_bilibili_footer')
  assert.equal(biliHeader.length, 1)
  assert.equal(biliFooter.length, 1)
  assert.ok('data-bilibili-link' in biliHeader[0].attrs)
  assert.ok('data-bilibili-link' in biliFooter[0].attrs)

  const ghRepos = taggedElements.filter((el) => el.attrs['data-site-action'] === 'click_github_repo')
  assert.equal(ghRepos.length, 2)
  for (const el of ghRepos) {
    assert.ok('data-github-repo-link' in el.attrs)
  }

  // 无内联样式与无内联脚本门禁
  assert.equal(/\sstyle\s*=/i.test(html), false)
  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
    (m) => !/\bsrc\s*=/i.test(m[1]) || m[2].trim().length > 0
  )
  assert.equal(inlineScripts.length, 0)
})

test('官网静态源码与运行时严格零 Cookie、零 localStorage、零 sessionStorage 读写', () => {
  const filesToCheck = ['app.js', 'site-config.js', 'index.html']
  for (const file of filesToCheck) {
    const content = readFileSync(path.join(websiteDir, file), 'utf8')
    assert.equal(/\bdocument\.cookie\b/.test(content), false, `${file} 不得访问 document.cookie`)
    assert.equal(/\blocalStorage\b/.test(content), false, `${file} 不得访问 localStorage`)
    assert.equal(/\bsessionStorage\b/.test(content), false, `${file} 不得访问 sessionStorage`)
    assert.equal(/\bindexedDB\b/.test(content), false, `${file} 不得访问 indexedDB`)
  }

  // 运行时在禁止存储访问的沙箱中执行完整埋点流程，确认绝不触碰任何存储
  const forbidAccess = (name) => () => {
    throw new Error(`Forbidden privacy storage access: ${name}`)
  }
  const { analyticsUtils } = loadAnalyticsUtils({
    get localStorage() {
      return forbidAccess('localStorage')()
    },
    get sessionStorage() {
      return forbidAccess('sessionStorage')()
    }
  })

  const sent = []
  const doc = {
    referrer: 'https://www.bilibili.com/video/BV1test',
    get cookie() {
      return forbidAccess('document.cookie')()
    },
    set cookie(_v) {
      forbidAccess('document.cookie')()
    },
    querySelectorAll() {
      return [createInteractiveElement({ 'data-site-action': 'download_cnb_hero' })]
    }
  }
  const tracker = analyticsUtils.createSiteAnalyticsTracker({
    siteConfig: loadSiteConfig(),
    doc,
    location: { hostname: 'poetool.cn', pathname: '/', search: '?utm_source=bilibili' },
    navigator: {
      webdriver: false,
      sendBeacon(url, blob) {
        sent.push({ url, payload: JSON.parse(blob.text) })
        return true
      }
    },
    BlobCtor: MockBlob
  })

  assert.equal(tracker.trackPageview(), true)
  assert.equal(tracker.trackAction('download_cnb_hero'), true)
  assert.equal(sent.length, 2)
})

test('域名与 webdriver 门禁：仅 poetool.cn / www.poetool.cn 且非 webdriver 激活，其余静默跳过', () => {
  const { analyticsUtils } = loadAnalyticsUtils()

  assert.equal(
    analyticsUtils.isAnalyticsEnabled({ location: { hostname: 'poetool.cn' }, navigator: { webdriver: false } }),
    true
  )
  assert.equal(
    analyticsUtils.isAnalyticsEnabled({ location: { hostname: 'www.poetool.cn' }, navigator: {} }),
    true
  )
  assert.equal(
    analyticsUtils.isAnalyticsEnabled({ location: { hostname: 'POETOOL.CN' }, navigator: { webdriver: undefined } }),
    true
  )

  const disabledCases = [
    { location: { hostname: 'poetool.cn' }, navigator: { webdriver: true } },
    { location: { hostname: 'www.poetool.cn' }, navigator: { webdriver: true } },
    { location: { hostname: 'localhost' }, navigator: { webdriver: false } },
    { location: { hostname: '127.0.0.1' }, navigator: { webdriver: false } },
    { location: { hostname: '' }, navigator: { webdriver: false } },
    { location: { hostname: 'poetool.cn.evil.com' }, navigator: { webdriver: false } },
    { location: { hostname: 'evil-poetool.cn' }, navigator: { webdriver: false } },
    { location: { hostname: 'api.poetool.cn' }, navigator: { webdriver: false } },
    { location: null, navigator: { webdriver: false } }
  ]

  for (const ctx of disabledCases) {
    assert.equal(analyticsUtils.isAnalyticsEnabled(ctx), false)
    let sendCalls = 0
    const tracker = analyticsUtils.createSiteAnalyticsTracker({
      siteConfig: loadSiteConfig(),
      doc: { referrer: '' },
      location: ctx.location,
      navigator: {
        ...(ctx.navigator || {}),
        sendBeacon() {
          sendCalls += 1
          return true
        }
      },
      fetchImpl() {
        sendCalls += 1
        return Promise.resolve({ ok: true })
      },
      BlobCtor: MockBlob
    })
    assert.equal(tracker.trackPageview(), false)
    assert.equal(tracker.trackAction('download_cnb_hero'), false)
    assert.equal(sendCalls, 0)
  }
})

test('pageview 上报协议 100% 字节级对齐（含 referrer、UTM、默认路径与超长字段安全截断）', () => {
  const { analyticsUtils } = loadAnalyticsUtils()
  const siteConfig = loadSiteConfig()
  const plainVersion = siteConfig.version.replace(/^v/i, '')

  const beaconCalls = []
  const tracker = analyticsUtils.createSiteAnalyticsTracker({
    siteConfig,
    doc: { referrer: 'https://www.bilibili.com/video/BV1xx411c7mD' },
    location: {
      hostname: 'poetool.cn',
      pathname: '/',
      search: '?utm_source=bilibili&utm_medium=video&utm_campaign=v291&ignored=1'
    },
    navigator: {
      webdriver: false,
      sendBeacon(url, blob) {
        beaconCalls.push({ url, blob })
        return true
      }
    },
    BlobCtor: MockBlob
  })

  assert.equal(tracker.trackPageview(), true)
  // 首屏仅上报 1 次，重复调用静默跳过
  assert.equal(tracker.trackPageview(), false)
  assert.equal(beaconCalls.length, 1)
  assert.equal(beaconCalls[0].url, '/v1/site-ping')
  assert.equal(beaconCalls[0].blob.type, 'application/json')
  assert.deepEqual(JSON.parse(beaconCalls[0].blob.text), {
    type: 'pageview',
    pagePath: '/',
    appVersion: plainVersion,
    referrer: 'https://www.bilibili.com/video/BV1xx411c7mD',
    utmSource: 'bilibili',
    utmMedium: 'video',
    utmCampaign: 'v291'
  })

  // 空路径/空 referrer/无 UTM 正常回退默认值
  const emptyPayload = analyticsUtils.buildAnalyticsPayload({
    type: 'pageview',
    pagePath: '',
    appVersion: 'v2.9.1',
    referrer: '',
    search: ''
  })
  assert.deepEqual(
    { ...emptyPayload },
    {
      type: 'pageview',
      pagePath: '/',
      appVersion: '2.9.1',
      referrer: '',
      utmSource: '',
      utmMedium: '',
      utmCampaign: ''
    }
  )

  // 超长 referrer 与 UTM 自动安全截断，确保不超过 Nginx client_max_body_size 2k
  const hugePayload = analyticsUtils.buildAnalyticsPayload({
    type: 'action',
    actionKey: 'download_cnb_hero',
    pagePath: `/${'p'.repeat(500)}`,
    appVersion: '2.9.1',
    referrer: `https://www.bilibili.com/${'r'.repeat(2000)}`,
    search: `?utm_source=${'s'.repeat(500)}&utm_medium=${'m'.repeat(500)}&utm_campaign=${'c'.repeat(500)}`
  })
  const serializedBytes = Buffer.byteLength(JSON.stringify(hugePayload), 'utf8')
  assert.ok(serializedBytes < 2048, `序列化载荷应小于 2k 限制，实际为 ${serializedBytes}B`)
})

test('9 个 actionKey、syncLatestRelease 版本切换与 1500ms 节流去重完整生效', () => {
  const { analyticsUtils } = loadAnalyticsUtils()
  const siteConfig = loadSiteConfig()
  const initialVersion = siteConfig.version.replace(/^v/i, '')

  let nowMs = 10000
  const sentEvents = []
  const elements = EXPECTED_ACTION_KEYS.map((key) => createInteractiveElement({ 'data-site-action': key }))
  // 加入一个非法 actionKey 元素验证会被忽略
  const invalidEl = createInteractiveElement({ 'data-site-action': 'unknown_action' })
  const mockDoc = {
    referrer: 'https://www.bilibili.com/',
    querySelectorAll(selector) {
      return selector === '[data-site-action]' ? [...elements, invalidEl] : []
    }
  }

  const tracker = analyticsUtils.createSiteAnalyticsTracker({
    siteConfig,
    doc: mockDoc,
    location: {
      hostname: 'www.poetool.cn',
      pathname: '/',
      search: '?utm_source=bilibili&utm_medium=video&utm_campaign=v291'
    },
    navigator: {
      webdriver: false,
      sendBeacon(url, blob) {
        sentEvents.push({ url, payload: JSON.parse(blob.text) })
        return true
      }
    },
    BlobCtor: MockBlob,
    now: () => nowMs
  })

  // 仅绑定 9 个合法元素，重复 bindDocument 不重复注册监听
  assert.equal(tracker.bindDocument(mockDoc), 9)
  assert.equal(tracker.bindDocument(mockDoc), 0)
  assert.equal(invalidEl.getListenerCount('click'), 0)

  // 同步前触发全部 9 个动作，携带 site-config.js 版本号
  for (const el of elements) {
    const evt = el.click()
    assert.equal(evt.defaultPrevented, false)
    assert.equal(evt.propagationStopped, false)
  }
  assert.equal(sentEvents.length, 9)
  assert.deepEqual(
    sentEvents.map((e) => e.payload.actionKey),
    EXPECTED_ACTION_KEYS
  )
  for (const e of sentEvents) {
    assert.equal(e.url, '/v1/site-ping')
    assert.equal(e.payload.type, 'action')
    assert.equal(e.payload.appVersion, initialVersion)
    assert.equal(e.payload.pagePath, '/')
    assert.equal(e.payload.referrer, 'https://www.bilibili.com/')
    assert.equal(e.payload.utmSource, 'bilibili')
    assert.equal(e.payload.utmMedium, 'video')
    assert.equal(e.payload.utmCampaign, 'v291')
  }

  // 1500ms 节流验证：1499ms 内同 key 被拦截，满 1500ms 恢复放行
  nowMs += 500
  elements[1].click() // download_cnb_hero (+500ms) -> throttled
  nowMs += 999
  elements[1].click() // download_cnb_hero (+1499ms) -> throttled
  assert.equal(sentEvents.length, 9)

  // 模拟 syncLatestRelease() 更新为 2.10.0 后再触发，携带最新真实版本
  tracker.setAppVersion('2.10.0')
  assert.equal(tracker.getAppVersion(), '2.10.0')
  nowMs += 1 // 恰好达到 1500ms
  elements[1].click() // download_cnb_hero -> allowed
  assert.equal(sentEvents.length, 10)
  assert.equal(sentEvents[9].payload.actionKey, 'download_cnb_hero')
  assert.equal(sentEvents[9].payload.appVersion, '2.10.0')

  // 不同 actionKey 互不影响节流
  elements[0].click() // download_cnb_header (+1500ms) -> allowed
  assert.equal(sentEvents.length, 11)
  assert.equal(sentEvents[10].payload.actionKey, 'download_cnb_header')
  assert.equal(sentEvents[10].payload.appVersion, '2.10.0')
  elements[0].click() // download_cnb_header (+0ms) -> throttled
  assert.equal(sentEvents.length, 11)
})

test('发送降级与静默容错：sendBeacon 返回 false 或异常时降级 fetch keepalive，网络失败绝不阻断下载', async () => {
  const { analyticsUtils } = loadAnalyticsUtils()
  const payload = analyticsUtils.buildAnalyticsPayload({
    type: 'action',
    actionKey: 'download_cnb_vault',
    pagePath: '/',
    appVersion: '2.9.1',
    referrer: '',
    search: ''
  })

  // 1) sendBeacon 返回 false -> 降级 fetch(keepalive: true)
  const fetchCalls = []
  const okFallback = analyticsUtils.sendAnalyticsPayload(payload, {
    navigator: {
      sendBeacon() {
        return false
      }
    },
    fetchImpl(url, options) {
      fetchCalls.push({ url, options })
      return Promise.resolve({ ok: true })
    },
    BlobCtor: MockBlob
  })
  assert.equal(okFallback, true)
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, '/v1/site-ping')
  assert.equal(fetchCalls[0].options.method, 'POST')
  assert.equal(fetchCalls[0].options.keepalive, true)
  assert.deepEqual({ ...fetchCalls[0].options.headers }, { 'Content-Type': 'application/json' })
  assert.deepEqual(JSON.parse(fetchCalls[0].options.body), { ...payload })

  // 2) sendBeacon 不可用 -> 直接降级 fetch
  const fetchCalls2 = []
  const okNoBeacon = analyticsUtils.sendAnalyticsPayload(payload, {
    navigator: {},
    fetchImpl(url, options) {
      fetchCalls2.push({ url, options })
      return Promise.resolve({ ok: true })
    },
    BlobCtor: MockBlob
  })
  assert.equal(okNoBeacon, true)
  assert.equal(fetchCalls2.length, 1)

  // 3) sendBeacon 抛错 + fetch 异步 reject -> 静默吞错且不产生未处理 rejection，也不影响下载点击回调
  let unhandledRejection = null
  const onUnhandled = (err) => {
    unhandledRejection = err
  }
  process.once('unhandledRejection', onUnhandled)

  try {
    const downloadBtn = createInteractiveElement({ 'data-site-action': 'download_cnb_vault' })
    let downloadContinued = false
    const mockDoc = {
      referrer: '',
      querySelectorAll(sel) {
        return sel === '[data-site-action]' ? [downloadBtn] : []
      }
    }
    const tracker = analyticsUtils.createSiteAnalyticsTracker({
      siteConfig: loadSiteConfig(),
      doc: mockDoc,
      location: { hostname: 'poetool.cn', pathname: '/', search: '' },
      navigator: {
        webdriver: false,
        sendBeacon() {
          throw new Error('QuotaExceededError')
        }
      },
      fetchImpl() {
        return Promise.reject(new Error('Network offline'))
      },
      BlobCtor: MockBlob
    })

    tracker.bindDocument(mockDoc)
    downloadBtn.addEventListener('click', () => {
      downloadContinued = true
    })

    const evt = downloadBtn.click()
    assert.equal(downloadContinued, true)
    assert.equal(evt.defaultPrevented, false)
    assert.equal(evt.propagationStopped, false)

    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(unhandledRejection, null, 'fetch reject 必须被静默吞错，不得泄漏 unhandledRejection')
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }

  // 4) sendBeacon 与 fetch 同步双双抛错 -> 返回 false，不抛异常
  assert.doesNotThrow(() => {
    const res = analyticsUtils.sendAnalyticsPayload(payload, {
      navigator: {
        sendBeacon() {
          throw new Error('beacon boom')
        }
      },
      fetchImpl() {
        throw new Error('fetch boom')
      },
      BlobCtor: MockBlob
    })
    assert.equal(res, false)
  })
})

test('浏览器完整加载 app.js 端到端验证：首屏 pageview + syncLatestRelease 后点击携带最新版本', async () => {
  const siteConfig = loadSiteConfig()
  const code = readFileSync(path.join(websiteDir, 'app.js'), 'utf8')
  const heroBtn = createInteractiveElement({
    'data-cnb-download-link': '',
    'data-site-action': 'download_cnb_hero',
    href: siteConfig.cnbDirectDownloadUrl
  })
  const versionSpan = createInteractiveElement()
  const lightbox = {
    querySelector: () => createInteractiveElement(),
    addEventListener() {},
    showModal() {},
    close() {}
  }

  const beaconPayloads = []
  const mockDoc = {
    referrer: 'https://www.bilibili.com/video/BV1e2e',
    hidden: false,
    documentElement: { scrollHeight: 1000 },
    body: { classList: { add() {}, remove() {} } },
    addEventListener() {},
    querySelectorAll(sel) {
      if (sel === '[data-site-action]') return [heroBtn]
      if (sel === '[data-cnb-download-link]') return [heroBtn]
      if (sel === '[data-config-version]') return [versionSpan]
      return []
    },
    querySelector() {
      return null
    },
    getElementById(id) {
      if (id === 'lightbox') return lightbox
      if (id === 'lightboxClose' || id === 'lightboxBackdrop') return createInteractiveElement()
      return null
    }
  }

  const mockWindow = {
    POETOOL_SITE_CONFIG: siteConfig,
    location: {
      origin: 'https://poetool.cn',
      hostname: 'poetool.cn',
      pathname: '/',
      search: '?utm_source=bilibili&utm_medium=video&utm_campaign=v291'
    },
    navigator: {
      webdriver: false,
      sendBeacon(url, blob) {
        beaconPayloads.push({ url, payload: JSON.parse(blob.text) })
        return true
      }
    },
    Blob: MockBlob,
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 0,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener() {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
    fetch: async (url) => {
      if (url === '/latest.yml') {
        return {
          ok: true,
          async text() {
            return 'version: 2.11.0\npath: PoE-CN-Helper-2.11.0-win-x64-setup.exe\n'
          }
        }
      }
      return { ok: true, async text() { return '' } }
    }
  }

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    navigator: mockWindow.navigator,
    location: mockWindow.location,
    Blob: MockBlob,
    URL,
    URLSearchParams,
    AbortController,
    fetch: mockWindow.fetch,
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ gridTemplateColumns: '1fr' }),
    globalThis: {}
  }
  sandbox.globalThis = sandbox

  vm.runInNewContext(code, sandbox, { filename: 'app.js' })

  // 1) 首屏加载即刻发送 1 次 pageview（携带初始版本）
  assert.equal(beaconPayloads.length, 1)
  assert.equal(beaconPayloads[0].url, '/v1/site-ping')
  assert.equal(beaconPayloads[0].payload.type, 'pageview')
  assert.equal(beaconPayloads[0].payload.appVersion, siteConfig.version.replace(/^v/i, ''))
  assert.equal(beaconPayloads[0].payload.utmSource, 'bilibili')

  // 2) 等待 syncLatestRelease() 同步为 2.11.0 后点击下载按钮，携带最新版本号
  const synced = await mockWindow.__POE_LATEST_SYNC_PROMISE
  assert.equal(synced.version, '2.11.0')
  heroBtn.click()
  assert.equal(beaconPayloads.length, 2)
  assert.equal(beaconPayloads[1].url, '/v1/site-ping')
  assert.equal(beaconPayloads[1].payload.type, 'action')
  assert.equal(beaconPayloads[1].payload.actionKey, 'download_cnb_hero')
  assert.equal(beaconPayloads[1].payload.appVersion, '2.11.0')
})

test('Nginx /v1/site-ping 同源反代配置上下文、限流、方法限制、超时与 CSP 全部合规', () => {
  const nginxConf = readFileSync(path.join(websiteDir, 'deploy', 'nginx-poetool-website.conf'), 'utf8')

  // 1) 全文件花括号配对检查
  let depth = 0
  for (const ch of nginxConf) {
    if (ch === '{') depth += 1
    if (ch === '}') depth -= 1
    assert.ok(depth >= 0, 'Nginx 配置出现未配对的 }')
  }
  assert.equal(depth, 0, 'Nginx 配置花括号未闭合')

  // 2) limit_req_zone 必须在顶层 http 上下文（首个 server { 之前）
  const firstServerIdx = nginxConf.indexOf('server {')
  const limitReqZoneMatch = nginxConf.match(
    /limit_req_zone\s+\$binary_remote_addr\s+zone=poe_site_ping:10m\s+rate=5r\/s;/
  )
  assert.ok(limitReqZoneMatch, '缺少顶层 poe_site_ping 限流区声明')
  assert.ok(limitReqZoneMatch.index < firstServerIdx, 'limit_req_zone 必须声明在 server {} 外部的 http 上下文')

  // 3) 提取 location = /v1/site-ping 块，验证其位于 443 server 块内且指令完整
  const httpsServerIdx = nginxConf.indexOf('listen 443 ssl http2;')
  assert.ok(httpsServerIdx > 0)
  const sitePingBlockMatch = nginxConf.match(/location\s*=\s*\/v1\/site-ping\s*\{([\s\S]*?)\n    \}/)
  assert.ok(sitePingBlockMatch, '缺少 location = /v1/site-ping 配置块')
  assert.ok(sitePingBlockMatch.index > httpsServerIdx, 'location = /v1/site-ping 必须位于 443 HTTPS server 块内')

  const block = sitePingBlockMatch[1]
  assert.match(block, /limit_except\s+POST\s*\{\s*deny\s+all;\s*\}/)
  assert.match(block, /limit_req\s+zone=poe_site_ping\s+burst=20\s+nodelay;/)
  assert.match(block, /limit_req_status\s+429;/)
  assert.match(block, /client_max_body_size\s+2k;/)
  assert.match(block, /access_log\s+off;/)
  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:4317\/api\/site\/v1\/ingest;/)
  assert.match(block, /proxy_connect_timeout\s+2s;/)
  assert.match(block, /proxy_read_timeout\s+2s;/)
  assert.match(block, /proxy_set_header\s+X-Real-IP\s+\$remote_addr;/)
  assert.match(block, /proxy_set_header\s+Host\s+\$host;/)
  assert.match(block, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme;/)

  // 4) 严禁放宽 CSP：仍保持 connect-src 'self' 且无外域 https://
  const cspMatches = nginxConf.match(/add_header Content-Security-Policy "([^"]+)" always;/g) || []
  assert.equal(cspMatches.length, 2)
  for (const line of cspMatches) {
    assert.match(line, /connect-src 'self';/)
    assert.equal(line.includes('https://'), false)
  }
})
