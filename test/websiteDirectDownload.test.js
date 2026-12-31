import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const repoRoot = path.resolve(import.meta.dirname, '..')
const websiteDir = path.join(repoRoot, 'website')

function extractAnchorsWithAttr(html, attrName) {
  const regex = new RegExp(`<a\\b([^>]*\\b${attrName}\\b[^>]*)>([\\s\\S]*?)<\\/a>`, 'gi')
  const matches = []
  let m
  while ((m = regex.exec(html)) !== null) {
    const attrText = m[1]
    const innerText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const attrs = {}
    const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*"([^"]*)")?/g
    let am
    while ((am = attrRe.exec(attrText)) !== null) {
      attrs[am[1]] = am[2] === undefined ? '' : am[2]
    }
    matches.push({ attrs, text: innerText })
  }
  return matches
}

function loadSiteConfig() {
  const code = readFileSync(path.join(websiteDir, 'site-config.js'), 'utf8')
  const sandbox = { window: {} }
  vm.runInNewContext(code, sandbox, { filename: 'site-config.js' })
  return sandbox.window.POETOOL_SITE_CONFIG
}

function loadReleaseUtils() {
  const code = readFileSync(path.join(websiteDir, 'app.js'), 'utf8')
  const sandbox = {
    globalThis: {},
    URL,
    AbortController,
    setTimeout,
    clearTimeout
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(code, sandbox, { filename: 'app.js' })
  return sandbox.__POE_WEBSITE_RELEASE_UTILS
}

function createMockElement(initial = {}) {
  const attrs = new Map(Object.entries(initial.attrs || {}))
  let innerHtmlTouched = false
  return {
    textContent: initial.textContent || '',
    get innerHTML() {
      return ''
    },
    set innerHTML(_v) {
      innerHtmlTouched = true
    },
    get innerHtmlTouched() {
      return innerHtmlTouched
    },
    setAttribute(name, value) {
      attrs.set(name, String(value))
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null
    },
    removeAttribute(name) {
      attrs.delete(name)
    },
    get href() {
      return attrs.get('href') || ''
    },
    set href(value) {
      attrs.set('href', String(value))
    }
  }
}

function createMockDom(siteConfig = loadSiteConfig()) {
  const initialVersionTag = siteConfig.version
  const initialPlainVersion = initialVersionTag.replace(/^v/i, '')
  const initialInstaller = `PoE-CN-Helper-${initialPlainVersion}-win-x64-setup.exe`
  const initialUrl = siteConfig.cnbDirectDownloadUrl
  const initialChecksum = `Get-FileHash .\\${initialInstaller} -Algorithm SHA256`

  const downloadLinks = [
    createMockElement({ attrs: { href: initialUrl } }),
    createMockElement({ attrs: { href: initialUrl } }),
    createMockElement({ attrs: { href: initialUrl } })
  ]
  const versionSpans = [
    createMockElement({ textContent: initialVersionTag }),
    createMockElement({ textContent: initialVersionTag })
  ]
  const timelineVersionPill = createMockElement({ textContent: initialVersionTag })
  const installerEl = createMockElement({ textContent: initialInstaller })
  const checksumCode = createMockElement({ textContent: initialChecksum })
  const copyChecksumBtn = createMockElement({
    attrs: { 'data-copy': initialChecksum }
  })

  const byId = {
    installerFileName: installerEl,
    checksumCode,
    copyChecksumBtn
  }

  const doc = {
    querySelectorAll(selector) {
      if (selector === '[data-cnb-download-link]') return downloadLinks
      if (selector === '[data-config-version]') return versionSpans
      return []
    },
    getElementById(id) {
      return byId[id] || null
    }
  }

  return {
    doc,
    downloadLinks,
    versionSpans,
    timelineVersionPill,
    installerEl,
    checksumCode,
    copyChecksumBtn
  }
}

test('website 静态直链保底、发布页入口、时间线隔离与备案信息完整', () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const siteConfig = loadSiteConfig()
  const html = readFileSync(path.join(websiteDir, 'index.html'), 'utf8')

  const expectedInstaller = `PoE-CN-Helper-${pkg.version}-win-x64-setup.exe`
  const expectedDirectUrl = `https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v${pkg.version}/${expectedInstaller}`

  assert.equal(siteConfig.version, `v${pkg.version}`)
  assert.equal(siteConfig.cnbReleasesUrl, 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases')
  assert.equal(siteConfig.cnbDownloadBaseUrl, 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download')
  assert.equal(siteConfig.cnbDirectDownloadUrl, expectedDirectUrl)
  assert.equal(siteConfig.cnbLatestYmlUrl, '/latest.yml')

  // 3 处主下载按钮默认直链 .exe 且不带 target="_blank"，并具备对应埋点 actionKey
  const downloadBtns = extractAnchorsWithAttr(html, 'data-cnb-download-link')
  assert.equal(downloadBtns.length, 3)
  assert.deepEqual(
    downloadBtns.map((btn) => btn.attrs['data-site-action']),
    ['download_cnb_header', 'download_cnb_hero', 'download_cnb_vault']
  )
  for (const btn of downloadBtns) {
    assert.equal(btn.attrs.href, expectedDirectUrl)
    assert.equal(btn.attrs.target, undefined)
  }

  // 页脚保留发布列表页入口并带 target="_blank" rel="noopener noreferrer"
  const releasePageLinks = extractAnchorsWithAttr(html, 'data-cnb-link')
  assert.equal(releasePageLinks.length, 1)
  assert.equal(releasePageLinks[0].attrs['data-site-action'], 'open_cnb_releases_page')
  assert.equal(releasePageLinks[0].attrs.href, 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases')
  assert.equal(releasePageLinks[0].attrs.target, '_blank')
  assert.equal(releasePageLinks[0].attrs.rel, 'noopener noreferrer')
  assert.match(releasePageLinks[0].text, /CNB 镜像发布页/)

  // B 站个人主页配置干净无追踪参数，且顶栏/移动端菜单与页脚入口安全属性完整
  assert.equal(siteConfig.bilibiliUrl, 'https://space.bilibili.com/268636758')
  const bilibiliLinks = extractAnchorsWithAttr(html, 'data-bilibili-link')
  assert.equal(bilibiliLinks.length, 2)
  assert.deepEqual(
    bilibiliLinks.map((link) => link.attrs['data-site-action']),
    ['click_bilibili_header', 'click_bilibili_footer']
  )
  for (const link of bilibiliLinks) {
    assert.equal(link.attrs.href, 'https://space.bilibili.com/268636758')
    assert.equal(link.attrs.target, '_blank')
    assert.equal(link.attrs.rel, 'noopener noreferrer')
    assert.equal(link.attrs.style, undefined)
    assert.match(link.text, /B站主页/)
  }

  // 严格遵守生产级 CSP：禁止内联 style 属性与内联脚本文本
  assert.equal(/\sstyle\s*=/i.test(html), false, 'index.html 不得包含内联 style 属性')
  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
    (m) => !/\bsrc\s*=/i.test(m[1]) || m[2].trim().length > 0
  )
  assert.equal(inlineScripts.length, 0, 'index.html 不得包含内联脚本')

  // 时间线中的固定版本徽章不得带 data-config-version，防止追新误改历史更新日志
  const changelogSection = html.match(/<section[^>]*id="changelog"[\s\S]*?<\/section>/)?.[0] || ''
  assert.ok(changelogSection.length > 0, '应存在更新历程 section')
  assert.equal(changelogSection.includes('data-config-version'), false)
  assert.match(changelogSection, new RegExp(`<span class="ver-pill ver-pill--latest">v${pkg.version.replace(/\./g, '\\.')}<\\/span>`))

  // 官网版本记录限保留最近 10 条，底部引导去 GitHub Releases 查看更多
  const timelineItems = changelogSection.match(/<article\b[^>]*class="[^"]*\btimeline-item\b[^"]*"/g) || []
  assert.equal(timelineItems.length, 10, '官网版本更新历程应严格保留最近 10 条')
  assert.equal(changelogSection.includes('>v2.6.4<'), false, '超过 10 条的旧版本不应继续堆叠在官网')
  assert.equal(changelogSection.includes('>v2.0.0<'), false, '超过 10 条的旧版本不应继续堆叠在官网')
  assert.equal(siteConfig.githubAllReleasesUrl, 'https://github.com/szb-66/POE-TOOL-MX/releases')

  const moreReleaseLinks = extractAnchorsWithAttr(changelogSection, 'data-github-all-releases-link')
  assert.equal(moreReleaseLinks.length, 1, '版本更新历程底部应包含 1 处 GitHub Releases 查看更多入口')
  assert.equal(moreReleaseLinks[0].attrs.href, 'https://github.com/szb-66/POE-TOOL-MX/releases')
  assert.equal(moreReleaseLinks[0].attrs.target, '_blank')
  assert.equal(moreReleaseLinks[0].attrs.rel, 'noopener noreferrer')
  assert.match(moreReleaseLinks[0].text, /GitHub Releases/)

  // 备案信息保持原样
  assert.match(html, /id="icpLink"[^>]*>[\s\S]*?闽ICP备2026048714号-1[\s\S]*?<\/a>/)
  assert.match(html, /id="mpsText">闽公网安备35020602004073号<\/span>/)
})

test('enforceChangelogLimit 在运行时兜底截断超过 10 条的历史版本条目', () => {
  const utils = loadReleaseUtils()
  assert.equal(utils.MAX_CHANGELOG_ITEMS, 10)
  assert.equal(utils.DEFAULT_GITHUB_ALL_RELEASES_URL, 'https://github.com/szb-66/POE-TOOL-MX/releases')

  const removedIds = []
  const itemsWithRemove = Array.from({ length: 12 }, (_, idx) => ({
    id: `v${idx}`,
    remove() {
      removedIds.push(this.id)
    }
  }))
  const trimmedCount = utils.enforceChangelogLimit({
    querySelectorAll(sel) {
      return sel === '#changelog .timeline .timeline-item' ? itemsWithRemove : []
    }
  })
  assert.equal(trimmedCount, 2)
  assert.deepEqual(removedIds, ['v10', 'v11'])

  // 仅支持 setAttribute 的轻量 DOM 适配器回退为 hidden 属性
  const hiddenIds = []
  const itemsWithHidden = Array.from({ length: 11 }, (_, idx) => ({
    id: `h${idx}`,
    setAttribute(name) {
      if (name === 'hidden') hiddenIds.push(this.id)
    }
  }))
  const trimmedHidden = utils.enforceChangelogLimit({
    querySelectorAll(sel) {
      return sel === '#changelog .timeline .timeline-item' ? itemsWithHidden : []
    }
  }, 10)
  assert.equal(trimmedHidden, 1)
  assert.deepEqual(hiddenIds, ['h10'])
})

test('parseLatestYml 正确解析顶层字段并忽略缩进与 releaseNotes 内容', () => {
  const utils = loadReleaseUtils()
  const sampleYaml = [
    'version: 2.6.0',
    'files:',
    '  - url: PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    '    sha512: abcdef==',
    '    size: 242259202',
    'path: PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    "releaseDate: '2026-12-20T08:00:00.000Z'",
    'releaseNotes: |-',
    '  # 流放助手 v2.6.0',
    '  version: 9.9.9',
    '  path: PoE-CN-Helper-9.9.9-win-x64-setup.exe'
  ].join('\r\n')

  assert.deepEqual({ ...utils.parseLatestYml(sampleYaml) }, {
    version: '2.6.0',
    path: 'PoE-CN-Helper-2.6.0-win-x64-setup.exe'
  })

  const quotedPrerelease = [
    "version: '2.6.1-rc.2'",
    'path: "PoE-CN-Helper-2.6.1-rc.2-win-x64-setup.exe"'
  ].join('\n')
  assert.deepEqual({ ...utils.parseLatestYml(quotedPrerelease) }, {
    version: '2.6.1-rc.2',
    path: 'PoE-CN-Helper-2.6.1-rc.2-win-x64-setup.exe'
  })
})

test('parseLatestYml 与 URL 白名单严格拦截 XSS、命令注入、路径穿越与非法外域', () => {
  const utils = loadReleaseUtils()

  const maliciousPayloads = [
    // XSS 注入
    'version: 2.6.0<script>alert(1)</script>\npath: PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'version: 2.6.0\npath: PoE-CN-Helper-2.6.0"><img src=x>-setup.exe',
    // PowerShell 命令注入
    'version: 2.6.0\npath: PoE-CN-Helper-2.6.0;calc.exe-setup.exe',
    'version: 2.6.0\npath: PoE-CN-Helper-2.6.0$(whoami)-setup.exe',
    'version: 2.6.0\npath: PoE-CN-Helper-2.6.0`whoami`-setup.exe',
    // 路径穿越 / 斜杠 / 非预期后缀
    'version: 2.6.0\npath: PoE-CN-Helper-..-setup.exe',
    'version: 2.6.0\npath: ../../PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'version: 2.6.0/../evil\npath: PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'version: 2.6.0\npath: evil.exe',
    'version: 2.6.0\npath: https://evil.com/PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'version: 2.6.0\npath: javascript:alert(1)',
    // 缺失字段 / 重复顶层字段 / 超大体积
    'version: 2.6.0\n',
    'path: PoE-CN-Helper-2.6.0-win-x64-setup.exe\n',
    'version: 2.6.0\nversion: 2.7.0\npath: PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    `version: 2.6.0\npath: PoE-CN-Helper-2.6.0-win-x64-setup.exe\n# ${'a'.repeat(300000)}`
  ]

  for (const payload of maliciousPayloads) {
    assert.equal(utils.parseLatestYml(payload), null, `应拒绝恶意 payload: ${payload.slice(0, 80)}`)
  }

  // URL 白名单校验
  assert.equal(
    utils.isSafeCnbDownloadUrl(
      'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe'
    ),
    true
  )
  const badUrls = [
    'http://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'https://evil.com/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'https://cnb.cool.evil.com/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'https://cnb.cool:8443/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe',
    'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.6.0/PoE-CN-Helper-2.6.0-win-x64-setup.exe?next=https://evil.com',
    'javascript:alert(1)'
  ]
  for (const url of badUrls) {
    assert.equal(utils.isSafeCnbDownloadUrl(url), false, `应拒绝非法 URL: ${url}`)
  }
})

test('syncLatestRelease 拉取新版本后安全更新全部下载链接、版本号与校验命令，不改时间线', async () => {
  const utils = loadReleaseUtils()
  const siteConfig = loadSiteConfig()
  const dom = createMockDom(siteConfig)

  let capturedUrl = null
  let capturedOptions = null
  const result = await utils.syncLatestRelease({
    siteConfig,
    doc: dom.doc,
    fetchImpl: async (url, options) => {
      capturedUrl = url
      capturedOptions = options
      return {
        ok: true,
        async text() {
          return 'version: 2.7.0\npath: PoE-CN-Helper-2.7.0-win-x64-setup.exe\n'
        }
      }
    }
  })

  assert.equal(capturedUrl, '/latest.yml')
  assert.equal(capturedOptions.method, 'GET')
  assert.equal(capturedOptions.cache, 'no-cache')
  assert.equal(capturedOptions.credentials, 'same-origin')
  assert.ok(capturedOptions.signal instanceof AbortSignal)

  const expectedUrl =
    'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.7.0/PoE-CN-Helper-2.7.0-win-x64-setup.exe'
  const expectedChecksum = 'Get-FileHash .\\PoE-CN-Helper-2.7.0-win-x64-setup.exe -Algorithm SHA256'

  assert.deepEqual({ ...result }, {
    version: '2.7.0',
    path: 'PoE-CN-Helper-2.7.0-win-x64-setup.exe',
    downloadUrl: expectedUrl
  })
  for (const link of dom.downloadLinks) {
    assert.equal(link.href, expectedUrl)
    assert.equal(link.innerHtmlTouched, false)
  }
  for (const span of dom.versionSpans) {
    assert.equal(span.textContent, 'v2.7.0')
    assert.equal(span.innerHtmlTouched, false)
  }
  assert.equal(dom.installerEl.textContent, 'PoE-CN-Helper-2.7.0-win-x64-setup.exe')
  assert.equal(dom.checksumCode.textContent, expectedChecksum)
  assert.equal(dom.copyChecksumBtn.getAttribute('data-copy'), expectedChecksum)
  assert.equal(dom.installerEl.innerHtmlTouched, false)
  assert.equal(dom.checksumCode.innerHtmlTouched, false)
  assert.equal(dom.timelineVersionPill.textContent, siteConfig.version)
})

test('syncLatestRelease 在网络失败、非 200、超时与恶意响应下静默回退到默认静态直链', async () => {
  const utils = loadReleaseUtils()
  const siteConfig = loadSiteConfig()
  const initialUrl = siteConfig.cnbDirectDownloadUrl
  const initialVersionTag = siteConfig.version
  const initialInstaller = `PoE-CN-Helper-${initialVersionTag.replace(/^v/i, '')}-win-x64-setup.exe`

  // 1) 网络异常
  const dom1 = createMockDom(siteConfig)
  const res1 = await utils.syncLatestRelease({
    siteConfig,
    doc: dom1.doc,
    fetchImpl: async () => {
      throw new Error('ECONNRESET')
    }
  })
  assert.equal(res1, null)
  assert.equal(dom1.downloadLinks[0].href, initialUrl)
  assert.equal(dom1.versionSpans[0].textContent, initialVersionTag)

  // 2) HTTP 502
  const dom2 = createMockDom(siteConfig)
  const res2 = await utils.syncLatestRelease({
    siteConfig,
    doc: dom2.doc,
    fetchImpl: async () => ({ ok: false, status: 502, async text() { return 'Bad Gateway' } })
  })
  assert.equal(res2, null)
  assert.equal(dom2.downloadLinks[0].href, initialUrl)

  // 3) 超时 AbortController 中断
  const dom3 = createMockDom(siteConfig)
  let aborted = false
  const res3 = await utils.syncLatestRelease({
    siteConfig,
    doc: dom3.doc,
    timeoutMs: 30,
    fetchImpl: (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted = true
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        })
      })
  })
  assert.equal(aborted, true)
  assert.equal(res3, null)
  assert.equal(dom3.downloadLinks[0].href, initialUrl)

  // 4) 恶意内容静默丢弃
  const dom4 = createMockDom(siteConfig)
  const res4 = await utils.syncLatestRelease({
    siteConfig,
    doc: dom4.doc,
    fetchImpl: async () => ({
      ok: true,
      async text() {
        return 'version: 2.9.0\npath: PoE-CN-Helper-2.9.0;rm -rf /-setup.exe\n'
      }
    })
  })
  assert.equal(res4, null)
  assert.equal(dom4.downloadLinks[0].href, initialUrl)
  assert.equal(dom4.installerEl.textContent, initialInstaller)
})

test('Nginx 配置收紧 CSP 为 connect-src self，并具备防 SSRF 白名单、resolver 与 5 分钟缓存', () => {
  const nginxConf = readFileSync(path.join(websiteDir, 'deploy', 'nginx-poetool-website.conf'), 'utf8')
  const deployPs1 = readFileSync(path.join(websiteDir, 'deploy', 'deploy-website.ps1'), 'utf8')

  // CSP 全部为 connect-src 'self'，不再包含 connect-src 'none' 或任意外域
  assert.equal(nginxConf.includes("connect-src 'none'"), false)
  const cspMatches = nginxConf.match(/add_header Content-Security-Policy "([^"]+)" always;/g) || []
  assert.equal(cspMatches.length, 2)
  for (const headerLine of cspMatches) {
    assert.match(headerLine, /connect-src 'self';/)
    assert.equal(headerLine.includes('https://'), false)
  }

  // 同源反代 /latest.yml、resolver、Origin 剥离、5 分钟缓存与内部 302 转发
  assert.match(nginxConf, /proxy_cache_path\s+\/var\/cache\/nginx\/poe_website_latest\b/)
  assert.match(nginxConf, /location\s*=\s*\/latest\.yml\s*\{/)
  assert.match(nginxConf, /resolver\s+127\.0\.0\.53\b/)
  assert.match(nginxConf, /proxy_set_header\s+Origin\s+"";/)
  assert.match(nginxConf, /proxy_cache_valid\s+200\s+5m;/)
  assert.match(nginxConf, /proxy_intercept_errors\s+on;/)
  assert.match(nginxConf, /error_page\s+301\s+302\s+307\s*=\s*@cnb_latest_redirect;/)
  assert.match(nginxConf, /location\s+@cnb_latest_redirect\s*\{\s*internal;/)
  assert.match(nginxConf, /proxy_ssl_server_name\s+on;/)
  assert.match(nginxConf, /proxy_ssl_verify\s+on;/)

  // 提取 Nginx 重定向白名单正则并验证防 SSRF 效果
  const regexMatch = nginxConf.match(/if \(\$cnb_redirect_url ~\* "([^"]+)"\)/)
  assert.ok(regexMatch, '缺少 @cnb_latest_redirect 的 Location 白名单正则')
  const redirectWhitelistRe = new RegExp(regexMatch[1], 'i')

  assert.equal(redirectWhitelistRe.test('https://asset.cnb.cool/assets/t/3RbL1f32fAFmCjYjEAw5ovqWmKH'), true)
  assert.equal(redirectWhitelistRe.test('https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download/latest.yml'), true)

  const ssrfLocations = [
    'http://asset.cnb.cool/assets/t/abc',
    'https://evil.com/assets/t/abc',
    'https://asset.cnb.cool.evil.com/assets/t/abc',
    'https://asset.cnb.cool@evil.com/assets/t/abc',
    'https://asset.cnb.cool:8443/assets/t/abc',
    'https://127.0.0.1/latest.yml',
    'https://169.254.169.254/latest/meta-data/',
    'https://asset.cnb.cool/assets/t/abc def',
    ''
  ]
  for (const loc of ssrfLocations) {
    assert.equal(redirectWhitelistRe.test(loc), false, `SSRF Location 不应被放行: ${loc}`)
  }

  // 同源匿名埋点反代 /v1/site-ping 与独立限流区，不放宽 CSP
  assert.match(nginxConf, /limit_req_zone\s+\$binary_remote_addr\s+zone=poe_site_ping:10m\s+rate=5r\/s;/)
  assert.match(nginxConf, /location\s*=\s*\/v1\/site-ping\s*\{/)
  assert.match(nginxConf, /proxy_pass\s+http:\/\/127\.0\.0\.1:4317\/api\/site\/v1\/ingest;/)

  // 部署脚本同步创建缓存目录并部署 nginx 配置
  assert.match(deployPs1, /\/var\/cache\/nginx\/poe_website_latest/)
  assert.match(deployPs1, /nginx-poetool-website\.conf/)
  assert.match(deployPs1, /nginx -t && systemctl reload nginx/)
})

test('B 站主页链接白名单校验与 [data-bilibili-link] 动态绑定安全有效', () => {
  const utils = loadReleaseUtils()
  const fallbackUrl = 'https://space.bilibili.com/268636758'

  // 合法 B 站 HTTPS 链接放行
  assert.equal(utils.isSafeBilibiliUrl('https://space.bilibili.com/268636758'), true)
  assert.equal(utils.isSafeBilibiliUrl('https://space.bilibili.com/268636758/video'), true)
  assert.equal(utils.isSafeBilibiliUrl('https://www.bilibili.com/video/BV1xx411c7mD'), true)

  // 非法协议、外域、凭据、端口、路径穿越与空路径严格拦截
  const invalidUrls = [
    'http://space.bilibili.com/268636758',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://evil.com/268636758',
    'https://space.bilibili.com.evil.com/268636758',
    'https://space.bilibili.com@evil.com/268636758',
    'https://space.bilibili.com:8443/268636758',
    'https://space.bilibili.com/',
    'https://space.bilibili.com/../268636758',
    'https://space.bilibili.com/268636758\n',
    '',
    null
  ]
  for (const url of invalidUrls) {
    assert.equal(utils.isSafeBilibiliUrl(url), false, `应拒绝非法 B 站 URL: ${String(url)}`)
  }

  // 合法配置同步更新全部 [data-bilibili-link] 且不触碰 innerHTML
  const navLink = createMockElement({ attrs: { href: fallbackUrl } })
  const footerLink = createMockElement({ attrs: { href: fallbackUrl } })
  const doc = {
    querySelectorAll(selector) {
      return selector === '[data-bilibili-link]' ? [navLink, footerLink] : []
    }
  }

  const updated = utils.applyBilibiliLinks({ bilibiliUrl: 'https://space.bilibili.com/268636758/video' }, doc)
  assert.equal(updated, true)
  for (const el of [navLink, footerLink]) {
    assert.equal(el.href, 'https://space.bilibili.com/268636758/video')
    assert.equal(el.getAttribute('target'), '_blank')
    assert.equal(el.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(el.innerHtmlTouched, false)
  }

  // 恶意配置静默拦截，保留既有安全 href
  const rejected = utils.applyBilibiliLinks({ bilibiliUrl: 'javascript:alert(1)' }, doc)
  assert.equal(rejected, false)
  assert.equal(navLink.href, 'https://space.bilibili.com/268636758/video')
  assert.equal(footerLink.href, 'https://space.bilibili.com/268636758/video')
})
