import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import {
  ApplicationUpdateService,
  DEFAULT_CHECK_INTERVAL_MS,
  DEFAULT_CHECK_JITTER_MS,
  DEFAULT_RESUME_COOLDOWN_MS,
  UPDATE_CHECK_NO_CACHE_HEADERS,
  classifyUpdateErrorCode,
  isFallbackEligibleUpdateError,
  sanitizeUpdateError
} from '../electron/modules/update/service.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'

const source = relativePath => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

class FakeUpdater extends EventEmitter {
  constructor() {
    super()
    this.checkCalls = 0
    this.downloadCalls = 0
    this.installCalls = 0
    this.feedURLs = []
    this.observedHeaders = []
    this.observedAutoDownload = []
    this.checkImplementation = async () => {
      this.emit('update-not-available', { version: '2.6.1' })
    }
    this.downloadImplementation = async () => {}
  }

  checkForUpdates() {
    this.checkCalls += 1
    this.observedHeaders.push(this.requestHeaders ? { ...this.requestHeaders } : null)
    this.observedAutoDownload.push(this.autoDownload)
    return this.checkImplementation()
  }

  downloadUpdate() {
    this.downloadCalls += 1
    return this.downloadImplementation()
  }

  quitAndInstall() {
    this.installCalls += 1
  }

  setFeedURL(options) {
    this.feedURLs.push(options)
  }
}

class FakeMainWindow extends EventEmitter {
  constructor() {
    super()
    this.focusCalls = 0
    this.showCalls = 0
    this.alwaysOnTopCalls = 0
    this.sentMessages = []
    this.webContents = {
      isDestroyed: () => false,
      send: (channel, payload) => {
        this.sentMessages.push({ channel, payload })
      }
    }
  }

  isDestroyed() { return false }
  show() { this.showCalls += 1 }
  focus() { this.focusCalls += 1 }
  setAlwaysOnTop() { this.alwaysOnTopCalls += 1 }
}

function createFakeScheduler() {
  const timeouts = new Map()
  let nextId = 0
  return {
    timeouts,
    setTimeout(callback, delay) {
      const id = ++nextId
      const handle = {
        id,
        delay,
        unreffed: false,
        unref() { this.unreffed = true; return this },
        callback: async () => {
          timeouts.delete(id)
          return callback()
        }
      }
      timeouts.set(id, handle)
      return handle
    },
    clearTimeout(handle) {
      if (handle && typeof handle === 'object') timeouts.delete(handle.id)
      else timeouts.delete(handle)
    },
    setInterval() {
      throw new Error('周期调度应使用带随机抖动与 unref 的递归 setTimeout，不应使用 setInterval')
    },
    clearInterval() {}
  }
}

function createClock(initial = 1_700_000_000_000) {
  let current = initial
  return {
    now: () => current,
    advance(ms) { current += ms }
  }
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve))
}

test('默认配置为 2 小时周期检查（含抖动与 unref）与 30 分钟冷却，退出清理不残留定时器', async () => {
  assert.equal(DEFAULT_CHECK_INTERVAL_MS, 2 * 60 * 60 * 1000)
  assert.equal(DEFAULT_RESUME_COOLDOWN_MS, 30 * 60 * 1000)
  assert.ok(DEFAULT_CHECK_JITTER_MS > 0)

  const updater = new FakeUpdater()
  const scheduler = createFakeScheduler()
  const clock = createClock()
  const service = new ApplicationUpdateService({
    updater,
    scheduler,
    now: clock.now,
    random: () => 0.5,
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })

  service.configure({ mode: 'manual', source: 'cnb' })
  assert.equal(scheduler.timeouts.size, 1)
  const first = [...scheduler.timeouts.values()][0]
  assert.equal(first.delay, DEFAULT_CHECK_INTERVAL_MS + Math.floor(0.5 * DEFAULT_CHECK_JITTER_MS))
  assert.equal(first.unreffed, true)

  await first.callback()
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 1)
  // 完成后自动安排下一轮定时检查
  assert.equal(scheduler.timeouts.size, 1)

  service.dispose()
  assert.equal(scheduler.timeouts.size, 0)
})

test('主窗口 show/restore/focus 与系统睡眠唤醒遵守 30 分钟冷却，手动检查穿透冷却', async () => {
  const updater = new FakeUpdater()
  const scheduler = createFakeScheduler()
  const clock = createClock()
  const mainWindow = new FakeMainWindow()
  const powerMonitor = new EventEmitter()

  const service = new ApplicationUpdateService({
    updater,
    scheduler,
    now: clock.now,
    checkIntervalMs: 2 * 60 * 60 * 1000,
    checkJitterMs: 0,
    resumeCooldownMs: 30 * 60 * 1000,
    powerResumeDelayMs: 500,
    waitForConfigure: true,
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })

  service.attachMainWindow(mainWindow)
  service.attachPowerMonitor(powerMonitor)

  // configure 完成前不抢跑（防止用错默认下载源）
  mainWindow.emit('show')
  mainWindow.emit('focus')
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 0)

  // 同步配置并执行启动检查
  service.configure({ mode: 'manual', source: 'cnb' })
  await service.check({ automatic: true, trigger: 'startup' })
  assert.equal(updater.checkCalls, 1)

  // 10 分钟后窗口切回与唤醒均命中 30 分钟冷却，直接跳过
  clock.advance(10 * 60 * 1000)
  mainWindow.emit('show')
  mainWindow.emit('restore')
  mainWindow.emit('focus')
  powerMonitor.emit('resume')
  const resumeTimerEarly = [...scheduler.timeouts.values()].find(item => item.delay === 500)
  assert.ok(resumeTimerEarly && resumeTimerEarly.unreffed)
  await resumeTimerEarly.callback()
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 1)

  // 手动检查穿透 30 分钟冷却，立即执行
  const manualResult = await service.check({ automatic: false, trigger: 'manual' })
  assert.equal(manualResult.success, true)
  assert.equal(updater.checkCalls, 2)

  // 再过 29 分钟仍被冷却拦截
  clock.advance(29 * 60 * 1000)
  mainWindow.emit('focus')
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 2)

  // 满 30 分钟后，窗口切回触发一次静默检查
  clock.advance(1 * 60 * 1000)
  mainWindow.emit('restore')
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 3)

  // 再过 30 分钟后，系统睡眠唤醒经短暂网络恢复延迟触发一次静默检查
  clock.advance(30 * 60 * 1000)
  powerMonitor.emit('resume')
  const resumeTimerReady = [...scheduler.timeouts.values()].find(item => item.delay === 500)
  assert.ok(resumeTimerReady)
  await resumeTimerReady.callback()
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 4)

  // dispose 后解绑窗口与电源监听
  service.dispose()
  clock.advance(60 * 60 * 1000)
  mainWindow.emit('focus')
  powerMonitor.emit('resume')
  await flushMicrotasks()
  assert.equal(updater.checkCalls, 4)
})

test('并发单飞去重：show + restore + focus 连发及手动并发仅触发一次检查请求', async () => {
  const updater = new FakeUpdater()
  const scheduler = createFakeScheduler()
  const clock = createClock()
  const mainWindow = new FakeMainWindow()
  let finishCheck
  updater.checkImplementation = () => new Promise(resolve => { finishCheck = resolve })

  const service = new ApplicationUpdateService({
    updater,
    scheduler,
    now: clock.now,
    checkJitterMs: 0,
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.attachMainWindow(mainWindow)

  // 模拟从托盘/最小化恢复瞬间同时连发三个事件
  mainWindow.emit('restore')
  mainWindow.emit('show')
  mainWindow.emit('focus')
  const manualWhileChecking = await service.check()
  assert.equal(manualWhileChecking.busy, true)
  assert.equal(manualWhileChecking.deduped, true)
  assert.equal(updater.checkCalls, 1)

  updater.emit('update-not-available', { version: '2.6.1' })
  finishCheck()
  await flushMicrotasks()
  assert.equal(service.snapshot().status, 'not-available')
  service.dispose()
})

test('状态守卫：下载中、已下载待安装或安装中时，后台自动检查跳过且不覆盖状态', async () => {
  const updater = new FakeUpdater()
  const scheduler = createFakeScheduler()
  const clock = createClock()
  const service = new ApplicationUpdateService({
    updater,
    scheduler,
    now: clock.now,
    checkJitterMs: 0,
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })

  // 先发现新版本
  updater.checkImplementation = async () => updater.emit('update-available', { version: '2.6.2', releaseNotes: '新特性' })
  await service.check()
  assert.equal(service.snapshot().status, 'available')
  assert.equal(updater.checkCalls, 1)

  // 场景 1：正在下载中 -> 后台自动检查跳过
  let finishDownload
  updater.downloadImplementation = () => new Promise(resolve => { finishDownload = resolve })
  const downloading = service.download()
  updater.emit('download-progress', { percent: 55, transferred: 55, total: 100, bytesPerSecond: 10 })
  clock.advance(45 * 60 * 1000)
  const skippedDuringDownload = await service.check({ automatic: true, respectCooldown: true, trigger: 'window-focus' })
  assert.equal(skippedDuringDownload.skipped, true)
  assert.equal(updater.checkCalls, 1)
  assert.equal(service.snapshot().status, 'downloading')
  assert.equal(service.snapshot().progress.percent, 55)

  // 场景 2：已下载完毕待安装 -> 后台定时与唤醒检查均跳过且不覆盖 downloaded 状态
  updater.emit('update-downloaded', { version: '2.6.2' })
  finishDownload()
  await downloading
  assert.equal(service.snapshot().status, 'downloaded')

  clock.advance(3 * 60 * 60 * 1000)
  const skippedWhenDownloaded = await service.check({ automatic: true, trigger: 'periodic' })
  assert.equal(skippedWhenDownloaded.skipped, true)
  assert.equal(updater.checkCalls, 1)
  assert.equal(service.snapshot().status, 'downloaded')
  assert.equal(service.snapshot().availableVersion, '2.6.2')
  service.dispose()
})

test('防缓存请求头仅在 checkForUpdates 期间生效并自动还原，且不破坏 CNB/GitHub 源切换', async () => {
  const updater = new FakeUpdater()
  updater.requestHeaders = { 'X-Existing': 'keep-me' }
  const service = new ApplicationUpdateService({
    updater,
    scheduler: createFakeScheduler(),
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })

  await service.check({ automatic: true, trigger: 'startup' })
  assert.deepEqual(updater.observedHeaders[0], {
    'X-Existing': 'keep-me',
    ...UPDATE_CHECK_NO_CACHE_HEADERS
  })
  // 检查完成后恢复原 requestHeaders，避免大安装包下载被迫绕过 CDN 边缘缓存
  assert.deepEqual(updater.requestHeaders, { 'X-Existing': 'keep-me' })

  // 切到 GitHub 源仍能正常拼接防缓存头并清空旧冷却
  service.configure({ mode: 'manual', source: 'github' })
  assert.deepEqual(updater.feedURLs.at(-1), {
    provider: 'generic',
    url: 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'
  })
  const afterSwitch = await service.triggerActivityCheck('window-focus')
  assert.equal(afterSwitch.success, true)
  assert.equal(updater.checkCalls, 2)
  assert.equal(updater.observedHeaders[1]['Cache-Control'], 'no-cache')
  assert.equal(updater.observedHeaders[1].Pragma, 'no-cache')
  service.dispose()
})

test('铁律校验：后台检出新版本只更新状态通知渲染层，绝不自动下载，绝不抢占焦点，且网络失败不破坏已有提示', async () => {
  const updater = new FakeUpdater()
  const scheduler = createFakeScheduler()
  const clock = createClock()
  const mainWindow = new FakeMainWindow()
  const service = new ApplicationUpdateService({
    updater,
    scheduler,
    now: clock.now,
    checkJitterMs: 0,
    currentVersion: '2.6.1',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.attachMainWindow(mainWindow)
  service.on('state-changed', state => {
    mainWindow.webContents.send('update-state-changed', state)
  })

  updater.checkImplementation = async () => {
    updater.emit('checking-for-update')
    updater.emit('update-available', {
      version: '2.6.2',
      releaseDate: '2026-12-19T08:00:00Z',
      releaseNotes: '新增运行期静默检查'
    })
  }

  const res = await service.triggerActivityCheck('window-focus')
  assert.equal(res.success, true)
  assert.equal(service.snapshot().status, 'available')
  assert.equal(service.snapshot().availableVersion, '2.6.2')
  // 铁律 1：绝不后台自动下载
  assert.deepEqual(updater.observedAutoDownload, [false])
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.downloadCalls, 0)
  assert.equal(updater.installCalls, 0)
  // 铁律 2：绝不抢占窗口焦点
  assert.equal(mainWindow.showCalls, 0)
  assert.equal(mainWindow.focusCalls, 0)
  assert.equal(mainWindow.alwaysOnTopCalls, 0)
  // 仅通过 IPC 通知渲染层，且未把状态闪烁为 checking
  assert.ok(mainWindow.sentMessages.some(msg => msg.channel === 'update-state-changed' && msg.payload.status === 'available'))
  assert.ok(mainWindow.sentMessages.every(msg => msg.payload.status !== 'checking'))

  // 再次后台静默检查若网络失败，必须静默保留已有的 available 提示与版本信息
  clock.advance(40 * 60 * 1000)
  updater.checkImplementation = async () => {
    const err = new Error('net::ERR_INTERNET_DISCONNECTED')
    updater.emit('error', err)
    throw err
  }
  const failedBg = await service.triggerActivityCheck('window-focus')
  assert.equal(failedBg.success, false)
  assert.equal(failedBg.silent, true)
  assert.equal(service.snapshot().status, 'available')
  assert.equal(service.snapshot().availableVersion, '2.6.2')
  assert.equal(service.snapshot().error, '')
  service.dispose()
})

test('生命周期接线、门禁与渲染层轻量提示契约完备', () => {
  const createServices = source('../electron/bootstrap/createServices.js')
  const lifecycle = source('../electron/bootstrap/lifecycle.js')
  const registerAllIpc = source('../electron/bootstrap/registerAllIpc.js')
  const updateService = source('../electron/modules/update/service.js')
  const titleBar = source('../src/components/Layout/TitleBar.vue')
  const settingsPanel = source('../src/domains/settings/panels/SystemSettingsPanel.vue')

  assert.match(createServices, /waitForConfigure:\s*true/)
  assert.match(lifecycle, /services\?\.applicationUpdate\?\.attachMainWindow\?\.\(window\)/)
  assert.match(registerAllIpc, /services\.applicationUpdate\?\.attachPowerMonitor\?\.\(powerMonitor\)/)
  assert.doesNotMatch(updateService, /checkForUpdatesAndNotify|new Notification|showMessageBox|setAlwaysOnTop/)
  assert.match(titleBar, /update-entry-dot/)
  assert.match(titleBar, /发现新版本 v/)
  assert.doesNotMatch(settingsPanel, /检查策略|每 2 小时|30 分钟/)

  // 国服与国际服均放行 update- 系列通道
  for (const serverId of ['cn', 'international']) {
    const context = { id: serverId, capabilities: {} }
    for (const channel of ['update-get-state', 'update-configure', 'update-check', 'update-download', 'update-restart-install', 'update-acknowledge-installed']) {
      assert.equal(serverChannelFailure(context, channel, false, []), null)
    }
  }
})

test('Item 812：update-check 遇到 net::ERR_CONNECTION_CLOSED / HTTP 5xx 时自动回退备用更新源并保留首选配置', async () => {
  const cnbUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  const githubUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'

  // 1) 主源 CNB 连接中断 -> 自动回退 GitHub 源并检出新版本，且不闪现 error 状态
  const updater = new FakeUpdater()
  const downloadedUrls = []
  let activeUrl = ''
  updater.setFeedURL = (options) => {
    activeUrl = options.url
    updater.feedURLs.push(options)
  }
  updater.checkImplementation = async () => {
    if (activeUrl === cnbUrl) {
      const err = new Error('net::ERR_CONNECTION_CLOSED')
      updater.emit('error', err)
      throw err
    }
    updater.emit('update-available', { version: '2.13.4', releaseNotes: '修复更新回退' })
  }
  updater.downloadImplementation = async () => {
    downloadedUrls.push(activeUrl)
    updater.emit('update-downloaded', { version: '2.13.4' })
  }

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createFakeScheduler(),
    currentVersion: '2.13.3',
    isPackaged: true,
    cleanup: async () => {}
  })
  const observedStatuses = []
  service.on('state-changed', snapshot => observedStatuses.push(snapshot.status))
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })

  const res = await service.check({ automatic: false, trigger: 'manual' })
  assert.equal(res.success, true)
  assert.equal(res.fallbackSource, 'github')
  assert.equal(updater.checkCalls, 2)
  assert.equal(service.snapshot().status, 'available')
  assert.equal(service.snapshot().availableVersion, '2.13.4')
  assert.equal(service.snapshot().source, 'cnb')
  assert.equal(service.snapshot().error, '')
  assert.equal(observedStatuses.includes('error'), false)

  // 后续下载直接复用已命中的备用源 GitHub，无源不一致竞态
  const dl = await service.download()
  assert.equal(dl.success, true)
  assert.deepEqual(downloadedUrls, [githubUrl])
  service.dispose()

  // 2) 主源 GitHub HTTP 502 -> 自动回退 CNB 源成功
  const updater2 = new FakeUpdater()
  let activeUrl2 = ''
  updater2.setFeedURL = (options) => {
    activeUrl2 = options.url
    updater2.feedURLs.push(options)
  }
  updater2.checkImplementation = async () => {
    if (activeUrl2 === githubUrl) {
      const err = Object.assign(new Error('HttpError: 502 Bad Gateway'), { statusCode: 502 })
      updater2.emit('error', err)
      throw err
    }
    updater2.emit('update-not-available', { version: '2.13.4' })
  }
  const service2 = new ApplicationUpdateService({
    updater: updater2,
    scheduler: createFakeScheduler(),
    currentVersion: '2.13.4',
    isPackaged: true,
    cleanup: async () => {}
  })
  service2.configure({ mode: 'manual', source: 'github', channel: 'stable' })
  const res2 = await service2.check({ automatic: true, trigger: 'startup' })
  assert.equal(res2.success, true)
  assert.equal(res2.fallbackSource, 'cnb')
  assert.equal(updater2.checkCalls, 2)
  assert.equal(service2.snapshot().status, 'not-available')
  assert.equal(service2.snapshot().source, 'github')
  service2.dispose()
})

test('Item 812：双源均失败时恢复主源配置、输出标准错误码与友好中文提示；本机断网/解析异常不无效回退', async () => {
  const cnbUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  const githubUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'

  // 1) 主备双源均网络失败 -> 归类 NETWORK_ERROR、恢复主源 feed、UI 展示中文提示并保留诊断 token
  const updater = new FakeUpdater()
  let activeUrl = ''
  updater.setFeedURL = (options) => {
    activeUrl = options.url
    updater.feedURLs.push(options)
  }
  updater.checkImplementation = async () => {
    const err = activeUrl === cnbUrl
      ? new Error('net::ERR_CONNECTION_CLOSED')
      : new Error('net::ERR_TIMED_OUT')
    updater.emit('error', err)
    throw err
  }
  const service = new ApplicationUpdateService({
    updater,
    scheduler: createFakeScheduler(),
    currentVersion: '2.13.3',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })

  const manualRes = await service.check({ automatic: false, trigger: 'manual' })
  assert.equal(manualRes.success, false)
  assert.equal(manualRes.code, 'NETWORK_ERROR')
  assert.equal(manualRes.errorCode, 'NETWORK_ERROR')
  assert.equal(manualRes.fallbackAttempted, true)
  assert.equal(updater.checkCalls, 2)
  assert.equal(activeUrl, cnbUrl, '双源失败后应恢复首选源 feed')
  assert.match(manualRes.error, /连接更新源中断.*切换下载源.*net::ERR_CONNECTION_CLOSED/)
  assert.equal(service.snapshot().status, 'error')
  assert.equal(service.snapshot().error, manualRes.error)

  // 2) 本机断网 ERR_INTERNET_DISCONNECTED -> 不尝试备用源，保留 token 供遥测离线去噪
  const offlineUpdater = new FakeUpdater()
  offlineUpdater.checkImplementation = async () => {
    const err = new Error('net::ERR_INTERNET_DISCONNECTED')
    offlineUpdater.emit('error', err)
    throw err
  }
  const offlineSvc = new ApplicationUpdateService({
    updater: offlineUpdater,
    scheduler: createFakeScheduler(),
    currentVersion: '2.13.3',
    isPackaged: true,
    cleanup: async () => {}
  })
  offlineSvc.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })
  const offlineRes = await offlineSvc.check({ automatic: true, trigger: 'startup' })
  assert.equal(offlineRes.success, false)
  assert.equal(offlineRes.silent, true)
  assert.equal(offlineRes.errorCode, 'NETWORK_ERROR')
  assert.equal(offlineRes.fallbackAttempted, undefined)
  assert.equal(offlineUpdater.checkCalls, 1)
  assert.match(offlineRes.error, /网络连接已断开.*net::ERR_INTERNET_DISCONNECTED/)

  // 3) 非网络/5xx 解析错误 -> 不触发回退，归类 UPDATE_CHECK_FAILED 且保留脱敏原消息
  const parseErr = new Error('Cannot parse latest.yml: unexpected token')
  assert.equal(isFallbackEligibleUpdateError(parseErr), false)
  assert.equal(classifyUpdateErrorCode(parseErr, 'UPDATE_CHECK_FAILED'), 'UPDATE_CHECK_FAILED')
  assert.equal(sanitizeUpdateError(parseErr), 'Cannot parse latest.yml: unexpected token')

  // 4) HTTP 503 -> 归类 UPSTREAM_UNAVAILABLE 并给出中文提示
  const upstreamErr = Object.assign(new Error('HttpError: 503 Service Unavailable'), { statusCode: 503 })
  assert.equal(isFallbackEligibleUpdateError(upstreamErr), true)
  assert.equal(classifyUpdateErrorCode(upstreamErr), 'UPSTREAM_UNAVAILABLE')
  assert.match(sanitizeUpdateError(upstreamErr), /更新源服务暂时不可用.*HTTP 503/)

  service.dispose()
  offlineSvc.dispose()
})
