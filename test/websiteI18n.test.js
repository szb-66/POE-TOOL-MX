import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import * as cheerio from 'cheerio'

const repoRoot = path.resolve(import.meta.dirname, '..')
const websiteDir = path.join(repoRoot, 'website')

const CJK_RE = /[\u4e00-\u9fff]/
const ALLOWED_EN_CJK_SNIPPETS = [
  '闽ICP备2026048714号-1',
  '闽公网安备35020602004073号',
  '%APPDATA%\\流放助手'
]

function loadI18nApi(extraGlobals = {}) {
  const code = readFileSync(path.join(websiteDir, 'i18n.js'), 'utf8')
  const sandbox = {
    globalThis: {},
    window: {},
    URL,
    URLSearchParams
  }
  Object.defineProperties(sandbox, Object.getOwnPropertyDescriptors(extraGlobals))
  sandbox.globalThis = sandbox
  vm.runInNewContext(code, sandbox, { filename: 'i18n.js' })
  return sandbox.__POE_WEBSITE_I18N
}

function createCheerioDomAdapter(html) {
  const $ = cheerio.load(html)
  const wrapperCache = new WeakMap()
  const listenersMap = new WeakMap()

  function getListeners(node) {
    let map = listenersMap.get(node)
    if (!map) {
      map = new Map()
      listenersMap.set(node, map)
    }
    return map
  }

  function wrap(node) {
    if (!node) return null
    if (wrapperCache.has(node)) return wrapperCache.get(node)

    const $el = $(node)
    const styleStore = new Map()
    const wrapper = {
      __node: node,
      style: {
        setProperty(k, v) {
          styleStore.set(k, String(v))
        },
        get width() {
          return styleStore.get('width') || ''
        },
        set width(v) {
          styleStore.set('width', String(v))
        },
        get transform() {
          return styleStore.get('transform') || ''
        },
        set transform(v) {
          styleStore.set('transform', String(v))
        }
      },
      classList: {
        add(...cls) {
          for (const c of cls) $el.addClass(c)
        },
        remove(...cls) {
          for (const c of cls) $el.removeClass(c)
        },
        toggle(c, force) {
          if (typeof force === 'boolean') {
            if (force) $el.addClass(c)
            else $el.removeClass(c)
            return force
          }
          if ($el.hasClass(c)) {
            $el.removeClass(c)
            return false
          }
          $el.addClass(c)
          return true
        },
        contains(c) {
          return $el.hasClass(c)
        }
      },
      get dataset() {
        const out = {}
        const attribs = node.attribs || {}
        for (const [k, v] of Object.entries(attribs)) {
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
            out[camel] = v
          }
        }
        return out
      },
      get textContent() {
        return $el.text()
      },
      set textContent(val) {
        $el.text(String(val))
      },
      get innerHTML() {
        return $el.html() || ''
      },
      set innerHTML(val) {
        $el.html(String(val))
      },
      get href() {
        return $el.attr('href') || ''
      },
      set href(val) {
        $el.attr('href', String(val))
      },
      get src() {
        return $el.attr('src') || ''
      },
      set src(val) {
        $el.attr('src', String(val))
      },
      get alt() {
        return $el.attr('alt') || ''
      },
      set alt(val) {
        $el.attr('alt', String(val))
      },
      get offsetTop() {
        return 0
      },
      get offsetWidth() {
        return 100
      },
      get parentElement() {
        return node.parent && node.parent.type === 'tag' ? wrap(node.parent) : null
      },
      getAttribute(name) {
        const v = $el.attr(name)
        return v === undefined ? null : v
      },
      setAttribute(name, value) {
        $el.attr(name, String(value))
      },
      removeAttribute(name) {
        $el.removeAttr(name)
      },
      querySelector(sel) {
        const found = $el.find(sel).get(0)
        return found ? wrap(found) : null
      },
      querySelectorAll(sel) {
        return $el.find(sel).get().map(wrap)
      },
      closest(sel) {
        const found = $el.closest(sel).get(0)
        return found ? wrap(found) : null
      },
      replaceChildren(...nodes) {
        $el.empty()
        for (const child of nodes) {
          if (typeof child === 'string') {
            $el.append(cheerio.load('')('<span>').text(child).html())
          } else if (child && child.__textNode) {
            const safe = cheerio.load('')('<span>').text(child.value).html()
            $el.append(safe)
          } else if (child && child.__node) {
            $el.append(child.__node)
          }
        }
      },
      addEventListener(type, fn) {
        const map = getListeners(node)
        if (!map.has(type)) map.set(type, [])
        map.get(type).push(fn)
      },
      async dispatch(type, evt = {}) {
        const list = getListeners(node).get(type) || []
        for (const fn of list) {
          await fn(evt)
        }
      },
      click() {
        return this.dispatch('click', {
          preventDefault() {},
          stopPropagation() {}
        })
      },
      focus() {},
      showModal() {
        $el.attr('open', '')
      },
      close() {
        $el.removeAttr('open')
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 100, height: 100 }
      },
      getContext() {
        return null
      },
      animate() {}
    }

    wrapperCache.set(node, wrapper)
    return wrapper
  }

  const doc = {
    $,
    referrer: '',
    hidden: false,
    get title() {
      return $('title').text()
    },
    set title(val) {
      $('title').text(String(val))
    },
    get documentElement() {
      const root = wrap($('html').get(0))
      root.scrollHeight = 1000
      return root
    },
    get body() {
      return wrap($('body').get(0))
    },
    querySelector(sel) {
      const found = $(sel).get(0)
      return found ? wrap(found) : null
    },
    querySelectorAll(sel) {
      return $(sel).get().map(wrap)
    },
    getElementById(id) {
      const found = $(`#${id}`).get(0)
      return found ? wrap(found) : null
    },
    createElement(tag) {
      const el = $(`<${tag}></${tag}>`).get(0)
      return wrap(el)
    },
    createTextNode(text) {
      return { __textNode: true, value: String(text) }
    },
    addEventListener() {}
  }

  return doc
}

function bootWebsiteInVm({
  search = '',
  hash = '',
  navigatorLanguage = 'zh-CN',
  clipboardWriteImpl = async () => {},
  fetchImpl = null
} = {}) {
  const html = readFileSync(path.join(websiteDir, 'index.html'), 'utf8')
  const configCode = readFileSync(path.join(websiteDir, 'site-config.js'), 'utf8')
  const i18nCode = readFileSync(path.join(websiteDir, 'i18n.js'), 'utf8')
  const appCode = readFileSync(path.join(websiteDir, 'app.js'), 'utf8')

  const doc = createCheerioDomAdapter(html)
  const historyCalls = []
  const loc = {
    origin: 'https://poetool.cn',
    hostname: 'localhost',
    pathname: '/',
    search,
    hash
  }
  const hist = {
    replaceState(_state, _title, nextUrl) {
      historyCalls.push(nextUrl)
      const parsed = new URL(nextUrl, 'https://poetool.cn')
      loc.pathname = parsed.pathname
      loc.search = parsed.search
      loc.hash = parsed.hash
    }
  }

  const nav = {
    language: navigatorLanguage,
    languages: navigatorLanguage ? [navigatorLanguage] : [],
    webdriver: true,
    clipboard: {
      writeText: clipboardWriteImpl
    }
  }

  const mockWindow = {
    location: loc,
    history: hist,
    navigator: nav,
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 0,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener() {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
    fetch:
      fetchImpl ||
      (async () => ({
        ok: false,
        status: 404,
        async text() {
          return ''
        }
      }))
  }

  const sandbox = {
    window: mockWindow,
    document: doc,
    location: loc,
    history: hist,
    navigator: nav,
    URL,
    URLSearchParams,
    AbortController,
    fetch: mockWindow.fetch,
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ gridTemplateColumns: '1fr 1fr 1fr 1fr' }),
    globalThis: {}
  }
  sandbox.globalThis = sandbox

  vm.runInNewContext(configCode, sandbox, { filename: 'site-config.js' })
  vm.runInNewContext(i18nCode, sandbox, { filename: 'i18n.js' })
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' })

  return { doc, mockWindow, loc, historyCalls }
}

test('许可证已全面同步 PolyForm-NC-1.0（零 GPL-3.0 与免费开源残留），部署脚本包含 i18n.js 且严格零存储', () => {
  const html = readFileSync(path.join(websiteDir, 'index.html'), 'utf8')
  const i18nCode = readFileSync(path.join(websiteDir, 'i18n.js'), 'utf8')
  const appCode = readFileSync(path.join(websiteDir, 'app.js'), 'utf8')
  const configCode = readFileSync(path.join(websiteDir, 'site-config.js'), 'utf8')
  const deployPs1 = readFileSync(path.join(websiteDir, 'deploy', 'deploy-website.ps1'), 'utf8')

  // 1) 许可证同步：零 GPL-3.0 / 免费开源 / 开源免费残留
  assert.equal(/GPL-3\.0/i.test(html), false, 'index.html 不得残留 GPL-3.0')
  assert.equal(/GPL-3\.0/i.test(i18nCode), false, 'i18n.js 不得残留 GPL-3.0')
  assert.equal(/免费开源|开源免费/.test(html), false, 'index.html 不得残留「免费开源/开源免费」')
  assert.equal(/免费开源|开源免费/.test(i18nCode), false, 'i18n.js 不得残留「免费开源/开源免费」')
  assert.match(html, /PolyForm-NC-1\.0/)
  assert.match(html, /源码可用 · 个人免费 · 禁止商用/)
  assert.match(html, /data-license-link[^>]*LICENSE\.md/)
  assert.match(i18nCode, /Source-Available · Free for Non-Commercial Use/)

  // 2) 外链脚本顺序正确，无内联脚本与内联样式
  const i18nIdx = html.indexOf('<script src="i18n.js" defer></script>')
  const appIdx = html.indexOf('<script src="app.js" defer></script>')
  assert.ok(i18nIdx > 0, 'index.html 必须以 defer 方式引入 i18n.js')
  assert.ok(appIdx > i18nIdx, 'i18n.js 必须在 app.js 之前引入')
  assert.equal(/\sstyle\s*=/i.test(html), false)

  // 3) 部署脚本自动打包 i18n.js
  assert.match(deployPs1, /Copy-Item\s+\(Join-Path\s+\$websiteDir\s+"i18n\.js"\)\s+\$stageDir/)

  // 4) 严格零 Cookie / localStorage / sessionStorage / indexedDB
  for (const [name, content] of [
    ['index.html', html],
    ['i18n.js', i18nCode],
    ['app.js', appCode],
    ['site-config.js', configCode]
  ]) {
    assert.equal(/\bdocument\.cookie\b/.test(content), false, `${name} 禁止访问 document.cookie`)
    assert.equal(/\blocalStorage\b/.test(content), false, `${name} 禁止访问 localStorage`)
    assert.equal(/\bsessionStorage\b/.test(content), false, `${name} 禁止访问 sessionStorage`)
    assert.equal(/\bindexedDB\b/.test(content), false, `${name} 禁止访问 indexedDB`)
  }

  // 5) 在禁用一切存储的沙箱中运行语言决议与 URL 同步，确认不触碰存储
  const forbid = (name) => () => {
    throw new Error(`Forbidden storage access: ${name}`)
  }
  const api = loadI18nApi({
    get localStorage() {
      return forbid('localStorage')()
    },
    get sessionStorage() {
      return forbid('sessionStorage')()
    }
  })
  assert.equal(api.resolveInitialLang({ search: '?lang=en', navigator: { language: 'zh-CN' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'en-US' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'zh-CN' } }), 'zh-CN')
})

test('词典键 100% 对称覆盖全部 HTML data-i18n 引用，且英文词典无残留中文', () => {
  const html = readFileSync(path.join(websiteDir, 'index.html'), 'utf8')
  const $ = cheerio.load(html)
  const api = loadI18nApi()

  const zhKeys = Object.keys(api.TEXTS['zh-CN']).sort()
  const enKeys = Object.keys(api.TEXTS.en).sort()
  assert.deepEqual(enKeys, zhKeys, 'TEXTS 中英键集合必须 100% 对称')

  const zhRichKeys = Object.keys(api.RICH_TEXTS['zh-CN']).sort()
  const enRichKeys = Object.keys(api.RICH_TEXTS.en).sort()
  assert.deepEqual(enRichKeys, zhRichKeys, 'RICH_TEXTS 中英键集合必须 100% 对称')

  // 所有 HTML data-i18n* 引用的 key 必须在两套词典中均存在且非空
  const plainAttrs = ['data-i18n', 'data-i18n-aria-label', 'data-i18n-title', 'data-i18n-alt', 'data-i18n-caption']
  for (const attr of plainAttrs) {
    $(`[${attr}]`).each((_, el) => {
      const key = $(el).attr(attr)
      assert.ok(api.getText('zh-CN', key), `缺失中文词条: ${attr}="${key}"`)
      assert.ok(api.getText('en', key), `缺失英文词条: ${attr}="${key}"`)
    })
  }
  $('[data-i18n-rich]').each((_, el) => {
    const key = $(el).attr('data-i18n-rich')
    assert.ok(api.getRichText('zh-CN', key), `缺失中文富文本词条: ${key}`)
    assert.ok(api.getRichText('en', key), `缺失英文富文本词条: ${key}`)
  })

  // 英文纯文本词典严禁任何中文汉字残留
  for (const [key, val] of Object.entries(api.TEXTS.en)) {
    assert.equal(CJK_RE.test(val), false, `英文词条存在中文残留: ${key} => ${val}`)
  }

  // 英文富文本词典除系统目录 %APPDATA%\流放助手 外严禁中文残留
  for (const [key, segments] of Object.entries(api.RICH_TEXTS.en)) {
    for (const seg of segments) {
      if (ALLOWED_EN_CJK_SNIPPETS.includes(seg.text)) continue
      assert.equal(CJK_RE.test(seg.text), false, `英文富文本存在中文残留: ${key} => ${seg.text}`)
    }
  }

  // 英文演示舞台装备数据严禁中文残留
  const enShowcase = api.getShowcaseData('en')
  assert.deepEqual(Object.keys(enShowcase).sort(), ['awakened', 'mageblood', 'spinebow'])
  const serializedShowcase = JSON.stringify(enShowcase)
  assert.equal(CJK_RE.test(serializedShowcase), false, '英文演示舞台数据存在中文残留')
})

test('初始语言决议与 URL 同步：支持 ?lang=en/?lang=zh、navigator.language 自动匹配及保留其他查询参数与 hash', () => {
  const api = loadI18nApi()

  // 1) 无 URL 参数时按 navigator.language 自动匹配
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'zh-CN' } }), 'zh-CN')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'zh-TW' } }), 'zh-CN')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'en-US' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'en-GB' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '', navigator: { language: 'ja-JP' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '', navigator: {} }), 'zh-CN')

  // 2) URL 参数优先级高于 navigator.language
  assert.equal(api.resolveInitialLang({ search: '?lang=en', navigator: { language: 'zh-CN' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '?lang=zh', navigator: { language: 'en-US' } }), 'zh-CN')
  assert.equal(api.resolveInitialLang({ search: '?utm_source=bilibili&lang=en', navigator: { language: 'zh-CN' } }), 'en')
  assert.equal(api.resolveInitialLang({ search: '?lang=invalid', navigator: { language: 'en-US' } }), 'en')

  // 3) syncLangToUrl 使用 history.replaceState 同步 ?lang 并保留 utm 参数与 hash
  const calls = []
  const loc = { pathname: '/', search: '?utm_source=reddit&utm_campaign=launch', hash: '#download' }
  const hist = {
    replaceState(state, title, url) {
      calls.push({ state, title, url })
    }
  }
  assert.equal(api.syncLangToUrl('en', { location: loc, history: hist }), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/?utm_source=reddit&utm_campaign=launch&lang=en#download')

  assert.equal(api.syncLangToUrl('zh-CN', { location: { pathname: '/', search: '?lang=en', hash: '#faq' }, history: hist }), true)
  assert.equal(calls[1].url, '/?lang=zh#faq')
})

test('端到端双语切换：默认中文 / ?lang=en / navigator.language=en-US 无残留中文，且双向同步 URL 与完整 DOM', () => {
  // 1) 默认中文环境
  const zhBoot = bootWebsiteInVm({ navigatorLanguage: 'zh-CN' })
  assert.equal(zhBoot.mockWindow.__POE_GET_LANGUAGE(), 'zh-CN')
  assert.equal(zhBoot.doc.documentElement.getAttribute('lang'), 'zh-CN')
  assert.match(zhBoot.doc.title, /流放助手/)
  assert.match(zhBoot.doc.$('.hero-title').text(), /繁琐交给助手/)
  assert.match(zhBoot.doc.$('#showcaseTooltipInner').text(), /魔血/)
  assert.equal(zhBoot.doc.$('#changelog .timeline-item').length, 10)
  assert.match(zhBoot.doc.$('[data-github-all-releases-link]').text(), /查看更多历史版本记录 → GitHub Releases/)
  assert.equal(
    zhBoot.doc.$('[data-github-all-releases-link]').attr('href'),
    'https://github.com/szb-66/POE-TOOL-MX/releases'
  )

  // 2) 无参数但英文浏览器环境自动切 English
  const autoEnBoot = bootWebsiteInVm({ navigatorLanguage: 'en-US' })
  assert.equal(autoEnBoot.mockWindow.__POE_GET_LANGUAGE(), 'en')
  assert.equal(autoEnBoot.doc.documentElement.getAttribute('lang'), 'en')
  assert.match(autoEnBoot.doc.title, /Exile Helper/)
  assert.match(autoEnBoot.doc.$('meta[name="description"]').attr('content'), /PolyForm-NC-1\.0/)

  // 3) ?lang=en 强制英文，并校验全页可见文本除白名单外零中文残留
  const enBoot = bootWebsiteInVm({
    search: '?utm_source=reddit&lang=en',
    hash: '#download',
    navigatorLanguage: 'zh-CN'
  })
  assert.equal(enBoot.mockWindow.__POE_GET_LANGUAGE(), 'en')
  assert.equal(enBoot.doc.documentElement.getAttribute('lang'), 'en')
  assert.match(enBoot.doc.$('#showcaseTooltipInner').text(), /Mageblood/)
  assert.match(enBoot.doc.$('#showcaseMeta').text(), /43 online listings/)
  assert.equal(enBoot.doc.$('#changelog .timeline-item').length, 10)
  assert.match(enBoot.doc.$('[data-github-all-releases-link]').text(), /View full release history → GitHub Releases/)

  // 提取全页 body 文本（去除 script/style 以及语言按钮中的「中文」字样）检查无遗漏未翻译的中文
  const $clone = cheerio.load(enBoot.doc.$.html())
  $clone('script, style, [data-lang-option="zh-CN"]').remove()
  let bodyText = $clone('body').text()
  for (const allowed of ALLOWED_EN_CJK_SNIPPETS) {
    bodyText = bodyText.replaceAll(allowed, '')
  }
  const leftoverCjk = bodyText.match(/[\u4e00-\u9fff]+/g) || []
  assert.deepEqual(leftoverCjk, [], `英文模式页面正文发现未翻译中文残留: ${leftoverCjk.join(', ')}`)

  // 4) 点击切换按钮：EN -> 中文 -> EN，检查 DOM 与 URL replaceState 保留参数和 hash
  const zhBtn = enBoot.doc.querySelector('[data-lang-option="zh-CN"]')
  const enBtn = enBoot.doc.querySelector('[data-lang-option="en"]')
  zhBtn.click()
  assert.equal(enBoot.mockWindow.__POE_GET_LANGUAGE(), 'zh-CN')
  assert.equal(enBoot.doc.documentElement.getAttribute('lang'), 'zh-CN')
  assert.equal(zhBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(enBtn.getAttribute('aria-pressed'), 'false')
  assert.match(enBoot.doc.$('#showcaseTooltipInner').text(), /魔血/)
  assert.equal(enBoot.historyCalls[0], '/?utm_source=reddit&lang=zh#download')

  enBtn.click()
  assert.equal(enBoot.mockWindow.__POE_GET_LANGUAGE(), 'en')
  assert.equal(enBoot.doc.documentElement.getAttribute('lang'), 'en')
  assert.equal(enBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(zhBtn.getAttribute('aria-pressed'), 'false')
  assert.match(enBoot.doc.$('#showcaseTooltipInner').text(), /Mageblood/)
  assert.equal(enBoot.historyCalls[1], '/?utm_source=reddit&lang=en#download')
})

test('双语切换与 syncLatestRelease()、SHA-256 复制及失败回退提示完整联动', async () => {
  let clipboardError = null
  const copied = []
  const boot = bootWebsiteInVm({
    search: '?lang=en',
    navigatorLanguage: 'zh-CN',
    clipboardWriteImpl: async (text) => {
      if (clipboardError) throw clipboardError
      copied.push(text)
    },
    fetchImpl: async (url) => {
      if (url === '/latest.yml') {
        return {
          ok: true,
          async text() {
            return 'version: 2.12.0\npath: PoE-CN-Helper-2.12.0-win-x64-setup.exe\n'
          }
        }
      }
      return { ok: false, status: 404, async text() { return '' } }
    }
  })

  const synced = await boot.mockWindow.__POE_LATEST_SYNC_PROMISE
  assert.equal(synced.version, '2.12.0')

  const expectedCmd = 'Get-FileHash .\\PoE-CN-Helper-2.12.0-win-x64-setup.exe -Algorithm SHA256'
  const expectedUrl =
    'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/v2.12.0/PoE-CN-Helper-2.12.0-win-x64-setup.exe'

  // 同步后切中文再切英文，动态版本号、直链、安装包名与校验命令全部保持最新 2.12.0
  boot.doc.querySelector('[data-lang-option="zh-CN"]').click()
  assert.equal(boot.doc.$('[data-config-version]').first().text(), 'v2.12.0')
  assert.equal(boot.doc.$('#installerFileName').text(), 'PoE-CN-Helper-2.12.0-win-x64-setup.exe')
  assert.equal(boot.doc.$('#checksumCode').text(), expectedCmd)
  assert.equal(boot.doc.$('[data-cnb-download-link]').first().attr('href'), expectedUrl)
  assert.equal(boot.doc.$('#copyChecksumBtn').text().trim(), '复制 SHA-256 校验命令')

  // 中文模式点击复制 -> 成功提示中文
  await boot.doc.getElementById('copyChecksumBtn').click()
  assert.equal(copied[0], expectedCmd)
  assert.equal(boot.doc.$('#copyChecksumBtn').text().trim(), '已复制')
  assert.equal(boot.doc.$('#toastBanner').text().trim(), 'SHA-256 校验命令已复制')

  // 切回英文模式 -> 按钮立即重置为英文，且版本号仍保持 v2.12.0
  boot.doc.querySelector('[data-lang-option="en"]').click()
  assert.equal(boot.doc.$('[data-config-version]').first().text(), 'v2.12.0')
  assert.equal(boot.doc.$('#copyChecksumBtn').text().trim(), 'Copy SHA-256 Verify Command')

  // 英文模式点击复制 -> 成功提示英文
  await boot.doc.getElementById('copyChecksumBtn').click()
  assert.equal(boot.doc.$('#copyChecksumBtn').text().trim(), 'Copied')
  assert.equal(boot.doc.$('#toastBanner').text().trim(), 'SHA-256 verification command copied')

  // 英文模式复制失败 -> 回退英文提示
  clipboardError = new Error('Clipboard denied')
  await boot.doc.getElementById('copyChecksumBtn').click()
  assert.equal(boot.doc.$('#toastBanner').text().trim(), 'Please select and copy the command manually')

  // 中文模式复制失败 -> 回退中文提示
  boot.doc.querySelector('[data-lang-option="zh-CN"]').click()
  await boot.doc.getElementById('copyChecksumBtn').click()
  assert.equal(boot.doc.$('#toastBanner').text().trim(), '请手动选中命令行复制')
})
