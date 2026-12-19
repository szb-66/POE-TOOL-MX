import { getServer } from '../../../shared/serverMode.js'
import { isPoeCnAllowedUrl } from '../chaosRecipe/http.js'
import { lockWindowTitle } from './createAppWindow.js'

const OFFICIAL_TRADE_URL_PATTERN = /^https:\/\/(?:poe\.game\.qq\.com|www\.pathofexile\.com)\/trade\//i

export function isAllowedOfficialTradeUrl(url) {
  const raw = String(url || '').trim()
  if (!OFFICIAL_TRADE_URL_PATTERN.test(raw)) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' && parsed.pathname.startsWith('/trade/')
  } catch {
    return false
  }
}

/**
 * 共享主进程已登录交易 Session 的内置官方市集窗口管理器。
 * 点击「打开市集」时复用助手内已登录的 Electron session（persist:poe-cn-auth / persist:poe-international-auth），
 * 避免系统默认浏览器缺少 Cookie 被腾讯/官网重定向到登录页，同时在顶栏保留复制链接与外部浏览器打开入口。
 */
export class TradeBrowserWindowManager {
  constructor({
    BrowserWindow,
    Menu = null,
    clipboard = null,
    shell = null,
    session,
    server = getServer(),
    icon = undefined
  }) {
    this.BrowserWindow = BrowserWindow
    this.Menu = Menu
    this.clipboard = clipboard
    this.shell = shell
    this.session = session
    this.server = server
    this.icon = icon
    this.window = null
    this.childWindows = new Set()
    this.currentUrl = ''
  }

  getCurrentUrl(window = this.window) {
    try {
      const liveUrl = window && !window.isDestroyed?.() ? window.webContents?.getURL?.() : ''
      if (liveUrl && /^https:\/\//i.test(liveUrl)) return liveUrl
    } catch {
      // 忽略窗口销毁过程中的读取异常
    }
    return this.currentUrl
  }

  attachToolbarMenu(window) {
    if (!this.Menu || typeof this.Menu.buildFromTemplate !== 'function' || typeof window.setMenu !== 'function') {
      return
    }
    const menu = this.Menu.buildFromTemplate([
      {
        label: '← 后退',
        click: () => {
          if (window.isDestroyed?.()) return
          const wc = window.webContents
          if (wc?.navigationHistory?.canGoBack?.() ?? wc?.canGoBack?.()) {
            wc.goBack?.()
          }
        }
      },
      {
        label: '→ 前进',
        click: () => {
          if (window.isDestroyed?.()) return
          const wc = window.webContents
          if (wc?.navigationHistory?.canGoForward?.() ?? wc?.canGoForward?.()) {
            wc.goForward?.()
          }
        }
      },
      {
        label: '刷新',
        click: () => {
          if (!window.isDestroyed?.()) window.webContents?.reload?.()
        }
      },
      {
        label: '复制市集链接',
        click: () => {
          const url = this.getCurrentUrl(window)
          if (url) this.clipboard?.writeText?.(url)
        }
      },
      {
        label: '外部浏览器打开',
        click: () => {
          const url = this.getCurrentUrl(window)
          if (url && isPoeCnAllowedUrl(url, this.server)) {
            void this.shell?.openExternal?.(url)
          }
        }
      }
    ])
    window.setMenu(menu)
  }

  createWindow() {
    const title = `流放助手 - ${this.server.label}官方市集`
    const window = new this.BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 960,
      minHeight: 640,
      show: false,
      autoHideMenuBar: false,
      title,
      ...(this.icon ? { icon: this.icon } : {}),
      webPreferences: {
        session: this.session,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true
      }
    })
    lockWindowTitle(window, title)
    this.attachToolbarMenu(window)

    window.webContents?.setWindowOpenHandler?.(({ url }) => {
      if (isPoeCnAllowedUrl(url, this.server)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 1120,
            height: 780,
            webPreferences: {
              session: this.session,
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
              webSecurity: true
            }
          }
        }
      }
      if (/^https:\/\//i.test(String(url || ''))) {
        void this.shell?.openExternal?.(url)
      }
      return { action: 'deny' }
    })

    window.webContents?.on?.('did-create-window', (childWindow) => {
      if (!childWindow || childWindow.isDestroyed?.()) return
      this.childWindows.add(childWindow)
      childWindow.webContents?.on?.('will-navigate', (event, url) => {
        if (!isPoeCnAllowedUrl(url, this.server)) {
          event.preventDefault()
        }
      })
      childWindow.webContents?.setWindowOpenHandler?.(({ url }) => {
        if (/^https:\/\//i.test(String(url || ''))) {
          void this.shell?.openExternal?.(url)
        }
        return { action: 'deny' }
      })
      childWindow.once?.('closed', () => {
        this.childWindows.delete(childWindow)
      })
    })

    window.webContents?.on?.('will-navigate', (event, url) => {
      if (!isPoeCnAllowedUrl(url, this.server)) {
        event.preventDefault()
      }
    })

    window.webContents?.on?.('did-navigate', (_event, url) => {
      if (/^https:\/\//i.test(String(url || ''))) {
        this.currentUrl = url
      }
    })

    window.once?.('ready-to-show', () => {
      if (!window.isDestroyed?.()) {
        window.show?.()
        window.focus?.()
      }
    })

    window.once?.('closed', () => {
      if (this.window === window) {
        this.window = null
      }
    })

    this.window = window
    return window
  }

  async open(url) {
    const raw = String(url || '').trim()
    if (!isAllowedOfficialTradeUrl(raw)) {
      throw new Error('仅允许打开官方市集链接')
    }
    this.currentUrl = raw

    const existing = this.window && !this.window.isDestroyed?.()
    const window = existing ? this.window : this.createWindow()

    if (existing) {
      if (window.isMinimized?.()) window.restore?.()
      window.show?.()
      window.focus?.()
    }

    try {
      await window.loadURL(raw)
    } catch (error) {
      const code = error?.code || ''
      const errno = Number(error?.errno)
      if (code === 'ERR_ABORTED' || errno === -3 || /ERR_ABORTED/i.test(String(error?.message || ''))) {
        return { opened: true, url: this.currentUrl || raw, mode: 'in-app', reused: Boolean(existing), superseded: true }
      }
      throw error
    }
    if (!window.isDestroyed?.()) {
      window.show?.()
      window.focus?.()
    }
    return { opened: true, url: raw, mode: 'in-app', reused: Boolean(existing) }
  }

  close() {
    for (const child of Array.from(this.childWindows)) {
      this.childWindows.delete(child)
      if (child && !child.isDestroyed?.()) {
        child.close?.()
      }
    }
    const window = this.window
    this.window = null
    if (window && !window.isDestroyed?.()) {
      window.close?.()
    }
  }
}
