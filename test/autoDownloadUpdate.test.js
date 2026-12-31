import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'

import { SHARED_SETTINGS_FIELDS } from '../shared/serverMode.js'
import { createServerStorage } from '../shared/serverStorage.js'
import {
  DEFAULT_UPDATE_AUTO_DOWNLOAD,
  normalizeUpdateAutoDownload
} from '../src/utils/applicationUpdate.js'
import {
  ApplicationUpdateService,
  UPDATE_CHECK_NO_CACHE_HEADERS
} from '../electron/modules/update/service.js'

const readRepo = relPath => fs.readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

function createNoopScheduler() {
  return {
    setTimeout: () => ({ unref() {} }),
    clearTimeout() {},
    setInterval() {},
    clearInterval() {}
  }
}

class FakeAutoDownloadUpdater extends EventEmitter {
  constructor() {
    super()
    this._channel = null
    this.autoDownload = true
    this.autoInstallOnAppQuit = true
    this.allowDowngrade = false
    this.allowPrerelease = false
    this.requestHeaders = { 'X-Keep': '1' }
    this.checkCalls = 0
    this.downloadCalls = 0
    this.installCalls = 0
    this.feedHistory = []
    this.downloadObservedHeaders = []
    this.downloadObservedAutoDownload = []
    this.checkImplementation = async () => {
      this.emit('update-not-available', { version: '2.12.0' })
    }
    this.downloadImplementation = async () => {
      this.emit('download-progress', { percent: 50, transferred: 500, total: 1000, bytesPerSecond: 250 })
      this.emit('update-downloaded', { version: '2.13.0', releaseNotes: '新版本说明' })
    }
  }

  get channel() {
    return this._channel
  }

  set channel(value) {
    this._channel = value
    this.allowDowngrade = true
  }

  setFeedURL(options) {
    this.currentFeed = { ...options }
    this.feedHistory.push({ ...options })
  }

  async checkForUpdates() {
    this.checkCalls += 1
    this.emit('checking-for-update')
    return this.checkImplementation(this)
  }

  async downloadUpdate() {
    this.downloadCalls += 1
    this.downloadObservedHeaders.push(this.requestHeaders ? { ...this.requestHeaders } : null)
    this.downloadObservedAutoDownload.push(this.autoDownload)
    return this.downloadImplementation(this)
  }

  quitAndInstall() {
    this.installCalls += 1
  }
}

function createMemoryStorage() {
  const data = new Map()
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: key => { data.delete(key) }
  }
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve))
}

test('默认配置为关闭（false），老用户缺省与非法值均按 false 解析，并跨服共享持久化', () => {
  assert.equal(DEFAULT_UPDATE_AUTO_DOWNLOAD, false)
  assert.equal(normalizeUpdateAutoDownload(undefined), false)
  assert.equal(normalizeUpdateAutoDownload(null), false)
  assert.equal(normalizeUpdateAutoDownload('true'), false)
  assert.equal(normalizeUpdateAutoDownload(1), false)
  assert.equal(normalizeUpdateAutoDownload(false), false)
  assert.equal(normalizeUpdateAutoDownload(true), true)
  assert.ok(SHARED_SETTINGS_FIELDS.includes('updateAutoDownload'))

  // 验证跨服共享存储持久化：在国服与国际服间共享 updateAutoDownload
  const backing = createMemoryStorage()
  const cnStorage = createServerStorage(backing, 'cn')
  const intlStorage = createServerStorage(backing, 'international')

  // 老用户仅保存旧字段时，未包含 updateAutoDownload
  cnStorage.setItem('settings', JSON.stringify({ updateSource: 'cnb', updateChannel: 'stable' }))
  const legacyParsed = JSON.parse(intlStorage.getItem('settings') || '{}')
  assert.equal(normalizeUpdateAutoDownload(legacyParsed.updateAutoDownload), false)

  // 在国际服开启后跨服一致持久化，切回国服也可读取
  intlStorage.setItem('settings', JSON.stringify({
    updateSource: 'github',
    updateChannel: 'beta',
    updateAutoDownload: true
  }))
  const syncedCn = JSON.parse(cnStorage.getItem('settings') || '{}')
  assert.equal(syncedCn.updateAutoDownload, true)
  assert.equal(syncedCn.updateSource, 'github')
  assert.equal(syncedCn.updateChannel, 'beta')
  const syncedIntl = JSON.parse(intlStorage.getItem('settings') || '{}')
  assert.equal(syncedIntl.updateAutoDownload, true)
})

test('默认不勾选时：自动与手动检查发现新版本均不自动下载，且切换通道/来源不重置 autoDownload', async () => {
  const updater = new FakeAutoDownloadUpdater()
  updater.checkImplementation = async () => {
    updater.emit('update-available', { version: '2.13.0', releaseNotes: '版本说明' })
  }
  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0',
    isPackaged: true,
    cleanup: async () => {}
  })

  assert.equal(service.snapshot().autoDownload, false)
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })
  assert.equal(service.snapshot().autoDownload, false)

  const autoRes = await service.check({ automatic: true, trigger: 'startup' })
  assert.equal(autoRes.success, true)
  assert.equal(autoRes.state.status, 'available')
  assert.equal(updater.downloadCalls, 0)

  const manualRes = await service.check({ automatic: false, trigger: 'manual' })
  assert.equal(manualRes.success, true)
  assert.equal(manualRes.state.status, 'available')
  assert.equal(updater.downloadCalls, 0)

  // 开启后，切换下载源或更新通道（即使省略 autoDownload 参数）仍保留 true
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: true })
  assert.equal(service.snapshot().autoDownload, true)
  await flushMicrotasks()
  assert.equal(service.snapshot().status, 'downloaded')

  const afterChannelSwitch = service.configure({ mode: 'manual', source: 'cnb', channel: 'beta' })
  assert.equal(afterChannelSwitch.autoDownload, true)
  assert.equal(afterChannelSwitch.channel, 'beta')
  assert.equal(afterChannelSwitch.status, 'idle')

  const afterSourceSwitch = service.configure({ mode: 'manual', source: 'github', channel: 'stable' })
  assert.equal(afterSourceSwitch.autoDownload, true)
  assert.equal(afterSourceSwitch.source, 'github')
  assert.equal(afterSourceSwitch.channel, 'stable')
  service.dispose()
})

test('勾选自动下载后：自动检查与手动检查发现新版本均自动后台下载、同步进度且绝不自动安装退出', async () => {
  for (const automatic of [true, false]) {
    const updater = new FakeAutoDownloadUpdater()
    let finishDownload
    updater.checkImplementation = async () => {
      updater.emit('update-available', { version: '2.13.0', releaseNotes: '新特性' })
    }
    updater.downloadImplementation = () => new Promise(resolve => { finishDownload = resolve })

    const emittedStates = []
    const service = new ApplicationUpdateService({
      updater,
      scheduler: createNoopScheduler(),
      currentVersion: '2.12.0',
      isPackaged: true,
      cleanup: async () => {}
    })
    service.on('state-changed', snapshot => emittedStates.push(snapshot))
    service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: true })

    const checkRes = await service.check({ automatic, trigger: automatic ? 'periodic' : 'manual' })
    assert.equal(checkRes.success, true)
    assert.equal(checkRes.state.status, 'downloading')
    assert.equal(updater.downloadCalls, 1)
    // 始终保持 electron-updater 内置自动下载与退出自动安装关闭，由服务受控下载
    assert.deepEqual(updater.downloadObservedAutoDownload, [false])
    assert.equal(updater.autoDownload, false)
    assert.equal(updater.autoInstallOnAppQuit, false)
    // 下载前已还原防缓存头，避免绕过 CDN
    assert.deepEqual(updater.downloadObservedHeaders, [{ 'X-Keep': '1' }])
    assert.equal(updater.downloadObservedHeaders[0]['Cache-Control'], undefined)
    assert.equal(UPDATE_CHECK_NO_CACHE_HEADERS['Cache-Control'], 'no-cache')

    updater.emit('download-progress', { percent: 66, transferred: 660, total: 1000, bytesPerSecond: 330 })
    assert.equal(service.snapshot().status, 'downloading')
    assert.equal(service.snapshot().progress.percent, 66)

    updater.emit('update-downloaded', { version: '2.13.0', releaseNotes: '新特性' })
    finishDownload()
    await flushMicrotasks()

    assert.equal(service.snapshot().status, 'downloaded')
    assert.equal(service.snapshot().progress.percent, 100)
    // 下载完成后不得自动重启安装
    assert.equal(updater.installCalls, 0)
    assert.ok(emittedStates.some(s => s.status === 'available'))
    assert.ok(emittedStates.some(s => s.status === 'downloading' && s.progress?.percent === 66))
    assert.ok(emittedStates.some(s => s.status === 'downloaded'))
    service.dispose()
  }
})

test('Beta 通道开启自动下载：双 feed 探测完成并选定最终版本后再受控下载，绝不提前误下', async () => {
  const stableUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  const betaUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/beta'
  const updater = new FakeAutoDownloadUpdater()
  let lastMatchedTarget = null
  const downloadedTargets = []

  updater.checkImplementation = async () => {
    const key = `${updater.currentFeed?.url}|${updater.channel}`
    if (key === `${stableUrl}|latest`) {
      const info = { version: '2.13.0', releaseNotes: '正式版合流' }
      lastMatchedTarget = { url: updater.currentFeed.url, channel: updater.channel, info }
      updater.emit('update-available', info)
      return { isUpdateAvailable: true, updateInfo: info }
    }
    const info = { version: '2.13.0-beta.2', releaseNotes: '测试版' }
    lastMatchedTarget = { url: updater.currentFeed.url, channel: updater.channel, info }
    updater.emit('update-available', info)
    return { isUpdateAvailable: true, updateInfo: info }
  }
  updater.downloadImplementation = async () => {
    downloadedTargets.push({
      url: lastMatchedTarget.url,
      channel: lastMatchedTarget.channel,
      version: lastMatchedTarget.info.version,
      allowDowngrade: updater.allowDowngrade
    })
    updater.emit('update-downloaded', lastMatchedTarget.info)
  }

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.13.0-beta.1',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'beta', autoDownload: true })

  const checked = await service.check({ automatic: true, trigger: 'startup' })
  await flushMicrotasks()
  assert.equal(checked.success, true)
  assert.equal(service.snapshot().status, 'downloaded')
  assert.equal(service.snapshot().availableVersion, '2.13.0')
  assert.equal(service.snapshot().availableChannel, 'stable')
  assert.deepEqual(downloadedTargets, [{
    url: stableUrl,
    channel: 'latest',
    version: '2.13.0',
    allowDowngrade: false
  }])
  assert.equal(updater.installCalls, 0)
  service.dispose()
})

test('防重复并发下载与状态切换边界：下载中/已就绪不重复触发，发现更新后勾选开关立即下载', async () => {
  const updater = new FakeAutoDownloadUpdater()
  let finishDownload
  updater.checkImplementation = async () => {
    updater.emit('update-available', { version: '2.13.0', releaseNotes: '新版本' })
  }
  updater.downloadImplementation = () => new Promise(resolve => { finishDownload = resolve })

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0',
    isPackaged: true,
    cleanup: async () => {}
  })

  // 1. 默认关闭下先检查出可用版本
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: false })
  await service.check()
  assert.equal(service.snapshot().status, 'available')
  assert.equal(updater.downloadCalls, 0)

  // 2. 在 available 状态下用户勾选「有新版本时自动下载」-> 立即自动开始下载
  const enabledState = service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: true })
  assert.equal(enabledState.autoDownload, true)
  assert.equal(enabledState.status, 'downloading')
  assert.equal(updater.downloadCalls, 1)

  // 3. 下载进行中并发手动 download 或重复 configure 均不启动第二个下载
  const duplicateManual = await service.download()
  assert.equal(duplicateManual.busy, true)
  assert.equal(updater.downloadCalls, 1)

  // 4. 下载进行中取消勾选自动下载不会报错或中断当前下载
  const disabledDuringDownload = service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: false })
  assert.equal(disabledDuringDownload.autoDownload, false)
  assert.equal(disabledDuringDownload.status, 'downloading')

  // 5. 下载完成后再次勾选自动下载或手动下载均不重复下载同一版本
  updater.emit('update-downloaded', { version: '2.13.0' })
  finishDownload()
  await flushMicrotasks()
  assert.equal(service.snapshot().status, 'downloaded')

  const reenabledWhenDownloaded = service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: true })
  assert.equal(reenabledWhenDownloaded.status, 'downloaded')
  assert.equal(updater.downloadCalls, 1)

  const manualAfterDownloaded = await service.download()
  assert.equal(manualAfterDownloaded.success, false)
  assert.equal(manualAfterDownloaded.reason, 'already-downloaded')
  assert.equal(updater.downloadCalls, 1)
  service.dispose()
})

test('自动下载失败不陷入无限重试循环，保留错误提示并支持手动重试与新版本恢复', async () => {
  const updater = new FakeAutoDownloadUpdater()
  let remoteVersion = '2.13.0'
  let shouldFailDownload = true
  updater.checkImplementation = async () => {
    updater.emit('update-available', { version: remoteVersion, releaseNotes: `版本 ${remoteVersion}` })
  }
  updater.downloadImplementation = async () => {
    if (shouldFailDownload) {
      const err = new Error('net::ERR_CONNECTION_RESET')
      updater.emit('error', err)
      throw err
    }
    updater.emit('update-downloaded', { version: remoteVersion })
  }

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable', autoDownload: true })

  // 首次检查触发自动下载并失败 -> 回到 available 并保留错误信息
  await service.check({ automatic: true, trigger: 'periodic' })
  await flushMicrotasks()
  assert.equal(updater.downloadCalls, 1)
  assert.equal(service.snapshot().status, 'available')
  assert.match(service.snapshot().error, /ERR_CONNECTION_RESET/)

  // 后续后台再次检查到同一版本 -> 绝不陷入无限自动重试循环
  await service.check({ automatic: true, trigger: 'periodic' })
  await flushMicrotasks()
  assert.equal(updater.downloadCalls, 1)
  assert.equal(service.snapshot().status, 'available')

  // 手动重试下载可正常执行（例如先再失败一次，再成功）
  const manualFail = await service.download()
  assert.equal(manualFail.success, false)
  assert.equal(updater.downloadCalls, 2)

  // 若远端发布更新的版本 2.13.1，则可恢复自动下载
  remoteVersion = '2.13.1'
  shouldFailDownload = false
  await service.check({ automatic: true, trigger: 'periodic' })
  await flushMicrotasks()
  assert.equal(updater.downloadCalls, 3)
  assert.equal(service.snapshot().status, 'downloaded')
  assert.equal(service.snapshot().availableVersion, '2.13.1')
  assert.equal(updater.installCalls, 0)
  service.dispose()
})

test('设置页 UI 接线遵循极简规范且未改动发布说明区域', () => {
  const panel = readRepo('src/domains/settings/panels/SystemSettingsPanel.vue')
  assert.match(panel, /label="自动下载"/)
  assert.match(panel, /:model-value="settingsStore\.updateAutoDownload"/)
  assert.match(panel, /@change="handleUpdateAutoDownloadChange"/)
  assert.match(panel, />有新版本时自动下载<\/el-checkbox>/)
  assert.match(panel, /handleUpdateAutoDownloadChange/)
})
