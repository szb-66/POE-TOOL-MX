import { getServer } from '../../../shared/serverMode.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from './errors.js'
import { isPoeCnAllowedUrl, requestPoeCnJson } from './http.js'
import { lockWindowTitle } from '../window/createAppWindow.js'

const LOGIN_ROUTE_PATTERN = /^\/(?:login|logout|user\/login|create-account|recover-account)(?:\/|$)/i

function serverCookieHosts(server) {
  const hostname = new URL(server.origin).hostname.toLowerCase()
  return hostname.startsWith('www.') ? [hostname, hostname.slice(4)] : [hostname]
}

export function isMatchingServerCookieDomain(cookieDomain, server = getServer()) {
  const normalized = String(cookieDomain || '').replace(/^\./, '').toLowerCase()
  if (!normalized) return false
  return serverCookieHosts(server).includes(normalized)
}

export function shouldValidateWebLoginNavigation(value, server = getServer()) {
  try {
    const url = new URL(String(value || ''))
    if (url.protocol !== 'https:') return false
    if (!serverCookieHosts(server).includes(url.hostname.toLowerCase())) return false
    return !LOGIN_ROUTE_PATTERN.test(url.pathname)
  } catch {
    return false
  }
}

export function isLoadUrlAbortedError(error) {
  if (!error || typeof error !== 'object') return false
  const code = typeof error.code === 'string' ? error.code.trim().toUpperCase() : ''
  if (code) return code === 'ERR_ABORTED'
  const errno = error.errno
  if (errno !== undefined && errno !== null && errno !== '') {
    return Number(errno) === -3
  }
  const message = String(error.message || '')
  return /\bERR_ABORTED\b/i.test(message)
}

function isWebContentsDestroyed(window) {
  try {
    return Boolean(window?.webContents?.isDestroyed?.())
  } catch {
    return true
  }
}

function profileSummary(payload, mode, serverLabel = '官网') {
  const profile = payload?.profile || payload
  const uuid = String(profile?.uuid || '').trim()
  const rawName = String(
    profile?.name || profile?.accountName || profile?.account || uuid
  ).trim()
  const discriminator = String(profile?.discriminator || '').trim().replace(/^#/, '')
  const accountName = rawName && discriminator && !rawName.includes('#') && rawName !== uuid
    ? `${rawName}#${discriminator}`
    : rawName
  if (!accountName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, `${serverLabel}账号资料缺少可识别的账号名`)
  }
  return { authenticated: true, mode, accountName }
}

export class PoeCnAuthService {
  constructor({ session, BrowserWindow, parentWindow = () => null, webLoginDebounceMs = 250, server = getServer() }) {
    this.server = server
    this.session = session
    this.BrowserWindow = BrowserWindow
    this.parentWindow = parentWindow
    this.webLoginDebounceMs = webLoginDebounceMs
    this.status = { authenticated: false, mode: null, accountName: '' }
    this.loginWindow = null
    this.loginWindowClosing = false
    this.loginCookieListener = null
    this.loginWebContentsListeners = []
    this.loginValidationTimer = null
    this.loginValidation = null
    this.loginValidationRetrigger = false
    this.webLoginGeneration = 0
    this.cacheClearers = new Set()
    this.statusListeners = new Set()
  }

  getStatus() {
    return { ...this.status }
  }

  setStatus(status) {
    this.status = {
      authenticated: Boolean(status?.authenticated),
      mode: status?.mode || null,
      accountName: String(status?.accountName || '')
    }
    const snapshot = this.getStatus()
    for (const listener of this.statusListeners) {
      try { listener(snapshot) } catch { /* account broadcasts must not block authentication */ }
    }
    return snapshot
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  registerCacheClearer(clearer) {
    if (typeof clearer !== 'function') return () => {}
    this.cacheClearers.add(clearer)
    return () => this.cacheClearers.delete(clearer)
  }

  clearFeatureCaches() {
    for (const clearer of this.cacheClearers) {
      try { clearer() } catch { /* cache cleanup must not block logout */ }
    }
  }

  async validate(mode = this.status.mode || 'session') {
    const profile = await requestPoeCnJson(this.session, `${this.server.origin}/api/profile`)
    return this.setStatus(profileSummary(profile, mode, this.server.label))
  }

  async restore() {
    try {
      return await this.validate('session')
    } catch {
      return this.setStatus({ authenticated: false, mode: null, accountName: '' })
    }
  }

  async clearServerSessionCookies() {
    if (typeof this.session?.cookies?.get !== 'function' || typeof this.session?.cookies?.remove !== 'function') {
      return
    }
    const existing = await this.session.cookies.get({ name: 'POESESSID' })
    for (const cookie of existing || []) {
      if (!isMatchingServerCookieDomain(cookie?.domain, this.server)) continue
      const host = String(cookie.domain || '').replace(/^\./, '')
      if (!host) continue
      const cookieUrl = `https://${host}${cookie.path || '/'}`
      await this.session.cookies.remove(cookieUrl, cookie.name).catch(() => {})
    }
  }

  async setSessionToken(token) {
    const value = String(token || '').trim()
    if (!/^[a-zA-Z0-9_-]{16,256}$/.test(value)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, 'POESESSID 格式无效')
    }
    await this.clearServerSessionCookies()
    await this.session.cookies.set({
      url: this.server.origin,
      name: 'POESESSID',
      value,
      domain: new URL(this.server.origin).hostname,
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax'
    })
    try {
      return await this.validate('token')
    } catch (error) {
      await this.logout()
      throw error
    }
  }

  cleanupWebLoginWatcher() {
    if (this.loginValidationTimer) {
      clearTimeout(this.loginValidationTimer)
      this.loginValidationTimer = null
    }
    this.loginValidationRetrigger = false
    if (this.loginCookieListener) {
      this.session.cookies.removeListener?.('changed', this.loginCookieListener)
      this.loginCookieListener = null
    }
    if (this.loginWebContentsListeners.length) {
      for (const { webContents, event, listener } of this.loginWebContentsListeners) {
        webContents?.removeListener?.(event, listener)
      }
      this.loginWebContentsListeners = []
    }
  }

  scheduleWebLoginValidation(window) {
    if (this.loginWindow !== window || this.loginWindowClosing || window.isDestroyed()) return
    if (this.loginValidation?.generation === this.webLoginGeneration) {
      this.loginValidationRetrigger = true
      return
    }
    if (this.loginValidationTimer) clearTimeout(this.loginValidationTimer)
    this.loginValidationTimer = setTimeout(() => {
      this.loginValidationTimer = null
      void this.finishWebLogin().catch(() => {
        // 登录页面可能分多次写入 Cookie 或重定向；只有资料验证成功才自动关闭窗口。
      })
    }, this.webLoginDebounceMs)
  }

  watchWebLoginCookies(window) {
    this.cleanupWebLoginWatcher()
    this.loginCookieListener = (_event, cookie, _cause, removed) => {
      if (
        removed ||
        cookie?.name !== 'POESESSID' ||
        !isMatchingServerCookieDomain(cookie?.domain, this.server) ||
        this.loginWindow !== window ||
        window.isDestroyed()
      ) return
      this.scheduleWebLoginValidation(window)
    }
    this.session.cookies.on?.('changed', this.loginCookieListener)

    const webContents = window.webContents
    if (webContents?.on) {
      const bindNavListener = (event, listener) => {
        webContents.on(event, listener)
        this.loginWebContentsListeners.push({ webContents, event, listener })
      }
      const handleNavUrl = (url, isMainFrame = true) => {
        if (isMainFrame === false) return
        if (this.loginWindow !== window || window.isDestroyed()) return
        if (!shouldValidateWebLoginNavigation(url, this.server)) return
        this.scheduleWebLoginValidation(window)
      }
      bindNavListener('did-navigate', (_event, url) => handleNavUrl(url, true))
      bindNavListener('did-navigate-in-page', (_event, url, isMainFrame) => handleNavUrl(url, isMainFrame))
      bindNavListener('did-redirect-navigation', (_event, url, _isInPlace, isMainFrame) => handleNavUrl(url, isMainFrame))
      bindNavListener('did-finish-load', () => handleNavUrl(webContents.getURL?.(), true))
    }
  }

  finishWebLogin() {
    const generation = this.webLoginGeneration
    if (this.loginValidation?.generation === generation) return this.loginValidation.promise
    this.loginValidationRetrigger = false
    const validation = { generation, promise: null }
    let succeeded = false
    validation.promise = (async () => {
      const profile = await requestPoeCnJson(this.session, `${this.server.origin}/api/profile`)
      if (generation !== this.webLoginGeneration) throw new DOMException('网页登录验证已取消', 'AbortError')
      const result = this.setStatus(profileSummary(profile, 'web', this.server.label))
      succeeded = true
      this.cleanupWebLoginWatcher()
      const window = this.loginWindow
      if (window && !window.isDestroyed()) window.close()
      return result
    })().finally(() => {
      if (this.loginValidation === validation) this.loginValidation = null
      if (
        !succeeded &&
        this.loginValidationRetrigger &&
        generation === this.webLoginGeneration &&
        this.loginWindow &&
        !this.loginWindow.isDestroyed()
      ) {
        this.loginValidationRetrigger = false
        this.scheduleWebLoginValidation(this.loginWindow)
      }
    })
    this.loginValidation = validation
    return validation.promise
  }

  async openWebLogin() {
    if (
      this.loginWindow &&
      !this.loginWindowClosing &&
      !this.loginWindow.isDestroyed() &&
      !isWebContentsDestroyed(this.loginWindow)
    ) {
      this.loginWindow.focus()
      return { opened: true, existing: true }
    }
    const loginTitle = `流放助手 - 登录${this.server.label}流放之路`
    const window = new this.BrowserWindow({
      width: 1080,
      height: 760,
      parent: this.parentWindow() || undefined,
      modal: false,
      show: false,
      title: loginTitle,
      webPreferences: {
        session: this.session,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true
      }
    })
    lockWindowTitle(window, loginTitle)
    this.loginWindow = window
    this.loginWindowClosing = false
    const generation = this.webLoginGeneration + 1
    this.webLoginGeneration = generation
    let closing = false
    const markClosing = () => {
      closing = true
      if (this.loginWindow === window) {
        this.loginWindowClosing = true
      }
    }
    const isWindowClosedOrClosing = () => (
      closing ||
      window.isDestroyed() ||
      isWebContentsDestroyed(window) ||
      this.loginWindow !== window ||
      this.webLoginGeneration !== generation
    )
    this.watchWebLoginCookies(window)
    window.removeMenu?.()
    window.webContents.setWindowOpenHandler(({ url }) => (
      isPoeCnAllowedUrl(url, this.server) ? { action: 'allow' } : { action: 'deny' }
    ))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isPoeCnAllowedUrl(url, this.server)) event.preventDefault()
    })
    window.once('ready-to-show', () => {
      if (!isWindowClosedOrClosing()) window.show()
    })
    window.once('close', markClosing)
    window.webContents.once?.('destroyed', markClosing)
    window.once('closed', () => {
      closing = true
      if (this.loginWindow === window) {
        this.loginWindowClosing = false
        this.webLoginGeneration += 1
        this.cleanupWebLoginWatcher()
        this.loginWindow = null
      }
    })
    try {
      await window.loadURL(`${this.server.origin}/login`)
    } catch (error) {
      const closed = isWindowClosedOrClosing()
      if (isLoadUrlAbortedError(error) || closed) {
        return { opened: !closed, existing: false, aborted: true }
      }
      if (!window.isDestroyed()) window.close()
      throw error
    }
    return { opened: !isWindowClosedOrClosing(), existing: false }
  }

  async completeWebLogin() {
    if (this.loginValidationTimer) {
      clearTimeout(this.loginValidationTimer)
      this.loginValidationTimer = null
    }
    return this.finishWebLogin()
  }

  async logout() {
    this.webLoginGeneration += 1
    this.setStatus({ authenticated: false, mode: null, accountName: '' })
    this.clearFeatureCaches()
    this.cleanupWebLoginWatcher()
    if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.close()
    await this.session.clearStorageData({
      origin: this.server.origin,
      storages: ['cookies', 'localstorage', 'cachestorage', 'serviceworkers']
    })
    await this.clearServerSessionCookies()
    await this.session.clearCache()
    return this.getStatus()
  }

  async expire() {
    return this.logout()
  }
}

export { PoeCnAuthService as PoeAccountAuthService }
