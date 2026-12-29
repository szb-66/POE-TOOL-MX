/**
 * PoE 双服官网赛季挑战进度自动同步服务（Electron 主进程）。
 *
 * 严格遵循合规与安全约束：
 * - 国服复用 `persist:poe-cn-auth` 纯后台 `session.fetch` 直拉 `/account/view-profile/<slug>/challenges`；
 * - 国际服复用 `persist:poe-international-auth` 且不覆写 Chromium User-Agent，优先后台 `session.fetch`；
 *   若遇 Cloudflare 403 / `cf-mitigated: challenge` 且 `interactive === true`，弹出可见内置窗口由用户
 *   正常完成验证，待页面渲染出 `.achievement-list .achievement` 自动提取 HTML、关闭窗口并解析返回；
 * - 严禁绕过 Cloudflare / CAPTCHA，严禁打印任何 Cookie / POESESSID / cf_clearance 明文。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getServer, requireServerId } from '../../../shared/serverMode.js'
import {
  extractProfileChallengesUrl,
  isCloudflareChallengeResponse,
  isLoginRequiredHtml,
  parseChallengeProfileHtml,
  selectTargetSeasonOption
} from '../../../shared/challengeProfileParser.js'
import { isPoeCnAllowedUrl } from '../chaosRecipe/http.js'
import { seasonAsset } from '../season.js'
import { lockWindowTitle } from '../window/createAppWindow.js'

const DEFAULT_FETCH_TIMEOUT_MS = 18_000
const DEFAULT_INTERACTIVE_TIMEOUT_MS = 180_000
const DEFAULT_POLL_INTERVAL_MS = 800

const moduleDir = path.dirname(fileURLToPath(import.meta.url))

function loadDefaultChallengeCatalog(serverId = 'cn') {
  const candidates = []
  try {
    const staged = seasonAsset(serverId, 'challenges', null)
    if (staged) candidates.push(staged)
  } catch {
    /* fallback to bundled catalog */
  }
  candidates.push(
    path.resolve(moduleDir, '../../../src/assets/data/challenges-3.30.json'),
    path.resolve(process.cwd(), 'src/assets/data/challenges-3.30.json')
  )
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

function buildHeaders(server, accept) {
  return {
    Accept: accept,
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    // 与 chaosRecipe/http.js 保持一致：国际服绝不覆写 Chromium UA，以免破坏 cf_clearance 绑定
    ...(server.id === 'international'
      ? {}
      : { 'User-Agent': 'OAuth exile-helper/1.0.0 (contact: local-desktop-app)' })
  }
}

async function fetchTextWithSession(targetSession, url, server, { accept = 'text/html,application/xhtml+xml', timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {}) {
  const response = await targetSession.fetch(url, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
    headers: buildHeaders(server, accept)
  })
  const text = await response.text()
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    text
  }
}

function extractAccountName(profilePayload) {
  const profile = profilePayload?.profile || profilePayload
  return String(
    profile?.name || profile?.accountName || profile?.account || profile?.uuid || ''
  ).trim()
}

function appendSeasonQuery(baseUrl, seasonValue) {
  const url = new URL(baseUrl)
  if (seasonValue) {
    url.searchParams.set('season', String(seasonValue))
  }
  return url.toString()
}

export class ChallengeSyncService {
  constructor({
    sessionApi = null,
    defaultSession = null,
    BrowserWindow = null,
    parentWindow = () => null,
    server = getServer('cn'),
    catalog = null,
    fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    interactiveTimeoutMs = DEFAULT_INTERACTIVE_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
  } = {}) {
    this.sessionApi = sessionApi
    this.defaultSession = defaultSession
    this.BrowserWindow = BrowserWindow
    this.parentWindow = parentWindow
    this.defaultServer = server
    this.catalog = catalog || loadDefaultChallengeCatalog()
    this.fetchTimeoutMs = fetchTimeoutMs
    this.interactiveTimeoutMs = interactiveTimeoutMs
    this.pollIntervalMs = pollIntervalMs
    this.activeSyncWindow = null
  }

  resolveServer(serverMode) {
    if (!serverMode) return this.defaultServer || getServer('cn')
    const id = serverMode === 'intl' ? 'international' : serverMode
    return getServer(requireServerId(id))
  }

  resolveSession(server) {
    if (this.sessionApi && typeof this.sessionApi.fromPartition === 'function') {
      return this.sessionApi.fromPartition(server.partition)
    }
    if (this.defaultSession) return this.defaultSession
    throw new Error('缺少可用的 Electron Session 实例')
  }

  getCatalog(serverId = this.defaultServer?.id || 'cn') {
    if (!this.catalog) {
      this.catalog = loadDefaultChallengeCatalog(serverId)
    }
    return this.catalog
  }

  dispose() {
    if (this.activeSyncWindow && !this.activeSyncWindow.isDestroyed?.()) {
      try { this.activeSyncWindow.close() } catch { /* ignore */ }
    }
    this.activeSyncWindow = null
  }

  /**
   * 同步指定服务器的赛季挑战进度。
   */
  async syncChallenges({ serverMode = null, interactive = true, catalog = null } = {}) {
    const server = this.resolveServer(serverMode)
    const targetCatalog = catalog || this.getCatalog(server.id)
    let targetSession
    try {
      targetSession = this.resolveSession(server)
    } catch (error) {
      return {
        ok: false,
        code: 'SESSION_UNAVAILABLE',
        serverId: server.id,
        message: error.message || '无法初始化同步会话'
      }
    }

    // 1. 调用 /api/profile 校验登录态与账号名
    let accountName = ''
    let profileCloudflareBlocked = false
    try {
      const profileRes = await fetchTextWithSession(
        targetSession,
        `${server.origin}/api/profile`,
        server,
        { accept: 'application/json', timeoutMs: this.fetchTimeoutMs }
      )
      if (isCloudflareChallengeResponse({ status: profileRes.status, headers: profileRes.headers, html: profileRes.text })) {
        profileCloudflareBlocked = true
      } else if (profileRes.status === 401 || isLoginRequiredHtml(profileRes.text)) {
        return {
          ok: false,
          code: 'NOT_LOGGED_IN',
          serverId: server.id,
          message: `请先登录${server.label}官网账号后再同步挑战进度`
        }
      } else if (profileRes.ok) {
        try {
          const json = JSON.parse(profileRes.text)
          accountName = extractAccountName(json)
        } catch {
          return {
            ok: false,
            code: 'NOT_LOGGED_IN',
            serverId: server.id,
            message: `请先登录${server.label}官网账号后再同步挑战进度`
          }
        }
        if (!accountName) {
          return {
            ok: false,
            code: 'NOT_LOGGED_IN',
            serverId: server.id,
            message: `未检测到已登录的${server.label}账号`
          }
        }
      } else {
        return {
          ok: false,
          code: 'HTTP_ERROR',
          serverId: server.id,
          status: profileRes.status,
          message: `${server.label}账号接口返回 HTTP ${profileRes.status}`
        }
      }
    } catch (error) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        serverId: server.id,
        message: `连接${server.label}官网失败：${error.message || '网络异常'}`
      }
    }

    // 2. 请求 /my-account 提取规范 /account/view-profile/<slug>/challenges 链接
    let challengesUrl = ''
    let needInteractive = profileCloudflareBlocked

    if (!needInteractive) {
      try {
        const accountRes = await fetchTextWithSession(
          targetSession,
          `${server.origin}/my-account`,
          server,
          { accept: 'text/html,application/xhtml+xml', timeoutMs: this.fetchTimeoutMs }
        )
        if (isCloudflareChallengeResponse({ status: accountRes.status, headers: accountRes.headers, html: accountRes.text })) {
          needInteractive = true
        } else if (accountRes.status === 401 || isLoginRequiredHtml(accountRes.text)) {
          return {
            ok: false,
            code: 'NOT_LOGGED_IN',
            serverId: server.id,
            message: `${server.label}登录会话已失效，请重新登录`
          }
        } else if (accountRes.ok) {
          challengesUrl = extractProfileChallengesUrl(accountRes.text, server.origin)
        }
      } catch (error) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          serverId: server.id,
          message: `获取${server.label}个人资料页失败：${error.message || '网络异常'}`
        }
      }
    }

    if (!challengesUrl && accountName) {
      challengesUrl = `${server.origin}/account/view-profile/${encodeURIComponent(accountName)}/challenges`
    }

    // 3. 优先后台 session.fetch 拉取挑战页面并锁定当前 3.30 常规赛季
    if (!needInteractive && challengesUrl) {
      try {
        let pageRes = await fetchTextWithSession(
          targetSession,
          challengesUrl,
          server,
          { accept: 'text/html,application/xhtml+xml', timeoutMs: this.fetchTimeoutMs }
        )
        if (isCloudflareChallengeResponse({ status: pageRes.status, headers: pageRes.headers, html: pageRes.text })) {
          needInteractive = true
        } else if (pageRes.status === 401 || isLoginRequiredHtml(pageRes.text)) {
          return {
            ok: false,
            code: 'NOT_LOGGED_IN',
            serverId: server.id,
            message: `${server.label}登录会话已失效，请重新登录`
          }
        } else if (!pageRes.ok) {
          return {
            ok: false,
            code: 'HTTP_ERROR',
            serverId: server.id,
            status: pageRes.status,
            message: `读取${server.label}挑战页失败（HTTP ${pageRes.status}）`
          }
        } else {
          let parsed = parseChallengeProfileHtml(pageRes.text, targetCatalog)
          if (parsed.ok) {
            const seasonDecision = selectTargetSeasonOption(parsed.seasons, {
              serverId: server.id,
              seasonCn: targetCatalog?.seasonCn || '巫会',
              seasonEn: targetCatalog?.seasonEn || 'Covens'
            })
            if (seasonDecision.needsSwitch && seasonDecision.matched?.value) {
              const switchedUrl = appendSeasonQuery(challengesUrl, seasonDecision.matched.value)
              pageRes = await fetchTextWithSession(
                targetSession,
                switchedUrl,
                server,
                { accept: 'text/html,application/xhtml+xml', timeoutMs: this.fetchTimeoutMs }
              )
              if (isCloudflareChallengeResponse({ status: pageRes.status, headers: pageRes.headers, html: pageRes.text })) {
                needInteractive = true
              } else if (pageRes.ok) {
                const switchedParsed = parseChallengeProfileHtml(pageRes.text, targetCatalog)
                if (switchedParsed.ok) parsed = switchedParsed
              }
            }
          }

          if (!needInteractive) {
            if (!parsed.ok) {
              return {
                ok: false,
                code: parsed.code || 'PARSE_FAILED',
                serverId: server.id,
                accountName,
                message: parsed.message || '解析挑战进度页面失败'
              }
            }
            return {
              ...parsed,
              serverId: server.id,
              accountName,
              source: 'background_fetch',
              syncedAt: new Date().toISOString()
            }
          }
        }
      } catch (error) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          serverId: server.id,
          message: `拉取${server.label}挑战页面失败：${error.message || '网络异常'}`
        }
      }
    }

    // 4. 遇 Cloudflare 验证拦截：仅在 interactive === true 时合规弹出可见内置窗口由用户正常完成验证
    if (needInteractive) {
      if (!interactive) {
        return {
          ok: false,
          code: 'CLOUDFLARE_CHALLENGE',
          serverId: server.id,
          accountName,
          message: `${server.label}触发 Cloudflare 安全验证，请点击手动同步并在弹窗中完成验证`
        }
      }
      if (!this.BrowserWindow) {
        return {
          ok: false,
          code: 'INTERACTIVE_UNAVAILABLE',
          serverId: server.id,
          accountName,
          message: '当前运行环境无法打开验证窗口'
        }
      }
      const startUrl = challengesUrl || `${server.origin}/my-account`
      return this.runInteractiveChallengeSync({
        server,
        targetSession,
        startUrl,
        accountName,
        targetCatalog
      })
    }

    return {
      ok: false,
      code: 'PROFILE_URL_NOT_FOUND',
      serverId: server.id,
      accountName,
      message: `未在${server.label}个人主页找到挑战页面链接`
    }
  }

  /**
   * 弹出可见内置 BrowserWindow（共享同服登录分区），由用户正常通过 Cloudflare 验证后自动提取挑战 HTML 并关窗。
   */
  runInteractiveChallengeSync({ server, targetSession, startUrl, accountName = '', targetCatalog }) {
    if (this.activeSyncWindow && !this.activeSyncWindow.isDestroyed?.()) {
      try { this.activeSyncWindow.close() } catch { /* ignore */ }
      this.activeSyncWindow = null
    }

    return new Promise((resolve) => {
      let settled = false
      let pollTimer = null
      let timeoutTimer = null
      let switchedToChallenges = false
      let switchedSeason = false

      let win = null
      const finish = (result, shouldCloseWindow = true) => {
        if (settled) return
        settled = true
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
        if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null }
        if (this.activeSyncWindow === win) {
          this.activeSyncWindow = null
        }
        if (shouldCloseWindow && win && !win.isDestroyed?.()) {
          try { win.close() } catch { /* ignore */ }
        }
        resolve(result)
      }

      const title = `流放助手 - 同步${server.label}赛季挑战进度`
      win = new this.BrowserWindow({
        width: 1040,
        height: 760,
        parent: this.parentWindow?.() || undefined,
        modal: false,
        show: true,
        title,
        webPreferences: {
          session: targetSession,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true
        }
      })
      lockWindowTitle(win, title)
      this.activeSyncWindow = win
      win.removeMenu?.()

      win.webContents.setWindowOpenHandler?.(({ url }) => (
        isPoeCnAllowedUrl(url, server) ? { action: 'allow' } : { action: 'deny' }
      ))
      win.webContents.on?.('will-navigate', (event, url) => {
        if (!isPoeCnAllowedUrl(url, server)) event.preventDefault()
      })

      win.once('closed', () => {
        finish({
          ok: false,
          code: 'CANCELLED',
          serverId: server.id,
          accountName,
          message: '同步窗口已关闭，已取消同步'
        }, false)
      })

      let checking = false
      const inspectWindowPage = async () => {
        if (settled || checking || win.isDestroyed?.()) return
        checking = true
        try {
          const snapshot = await win.webContents.executeJavaScript(`(() => {
            const count = document.querySelectorAll('.achievement-list .achievement').length;
            const html = document.documentElement ? document.documentElement.outerHTML : '';
            return { url: location.href, count, html };
          })()`, true)

          if (settled || !snapshot) return
          const currentUrl = String(snapshot.url || '')
          const html = String(snapshot.html || '')

          if (isCloudflareChallengeResponse({ html })) {
            return // 等待用户正常完成 Cloudflare 验证
          }

          if (snapshot.count > 0) {
            const parsed = parseChallengeProfileHtml(html, targetCatalog)
            if (parsed.ok) {
              const seasonDecision = selectTargetSeasonOption(parsed.seasons, {
                serverId: server.id,
                seasonCn: targetCatalog?.seasonCn || '巫会',
                seasonEn: targetCatalog?.seasonEn || 'Covens'
              })
              if (!switchedSeason && seasonDecision.needsSwitch && seasonDecision.matched?.value) {
                switchedSeason = true
                const targetUrl = appendSeasonQuery(currentUrl, seasonDecision.matched.value)
                void win.loadURL(targetUrl).catch(() => {})
                return
              }
              finish({
                ...parsed,
                serverId: server.id,
                accountName,
                source: 'interactive_window',
                syncedAt: new Date().toISOString()
              })
            }
            return
          }

          // 1. 若过盾后被重定向至 /login 或返回登录拦截页，立即收尾返回 NOT_LOGGED_IN
          const isLoginUrl = /\/login(?:[/?#]|$)/i.test(currentUrl)
          const isChallengesPage = /\/account\/view-profile\/[^/?#]+\/challenges(?:[/?#]|$)/i.test(currentUrl)
          const profileOverviewMatch = !isChallengesPage
            ? currentUrl.match(/^(https?:\/\/[^/]+\/account\/view-profile\/[^/?#]+)\/?(?:[?#].*)?$/i)
            : null
          const isMyAccountPage = /\/my-account(?:[/?#]|$)/i.test(currentUrl)

          if (isLoginUrl || (!profileOverviewMatch && isLoginRequiredHtml(html))) {
            finish({
              ok: false,
              code: 'NOT_LOGGED_IN',
              serverId: server.id,
              accountName,
              message: `请先登录${server.label}官网账号后再同步挑战进度`
            })
            return
          }

          // 2. 若起始或过盾后落在 /my-account 或 /account/view-profile/<slug> 概览页（不含 /challenges），自动跳转至 /challenges
          if (!switchedToChallenges && (isMyAccountPage || profileOverviewMatch)) {
            const preferredSeason = server.id === 'international'
              ? (targetCatalog?.seasonEn || 'Covens')
              : (targetCatalog?.seasonCn || '巫会')
            let extracted = extractProfileChallengesUrl(html, server.origin)
            if (!extracted && profileOverviewMatch) {
              extracted = `${profileOverviewMatch[1]}/challenges`
            }
            if (extracted) {
              switchedToChallenges = true
              const targetUrl = appendSeasonQuery(extracted, preferredSeason)
              void win.loadURL(targetUrl).catch(() => {})
            }
          }
        } catch {
          // 页面跳转或渲染中，等待下一次轮询
        } finally {
          checking = false
        }
      }

      win.webContents.on?.('did-finish-load', () => {
        void inspectWindowPage()
      })
      pollTimer = setInterval(() => {
        void inspectWindowPage()
      }, this.pollIntervalMs)
      pollTimer?.unref?.()

      timeoutTimer = setTimeout(() => {
        finish({
          ok: false,
          code: 'TIMEOUT',
          serverId: server.id,
          accountName,
          message: `等待${server.label}验证超时，请重新点击同步`
        })
      }, this.interactiveTimeoutMs)
      timeoutTimer?.unref?.()

      void Promise.resolve(win.loadURL(startUrl)).catch((error) => {
        finish({
          ok: false,
          code: 'NETWORK_ERROR',
          serverId: server.id,
          accountName,
          message: `打开${server.label}挑战页失败：${error?.message || '网络异常'}`
        })
      })
    })
  }
}
