import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  classifyReleaseVersion,
  compareSemver,
  isPrereleaseVersion,
  isValidSemver
} from '../shared/semver.js'
import { SHARED_SETTINGS_FIELDS } from '../shared/serverMode.js'
import {
  UPDATE_CHANNEL_BETA,
  UPDATE_CHANNEL_STABLE,
  normalizeUpdateChannel,
  resolveDefaultUpdateChannel
} from '../src/utils/applicationUpdate.js'
import {
  ApplicationUpdateService,
  isChannelNewerVersion,
  isStableNewerVersion
} from '../electron/modules/update/service.js'
import { InstalledUpdateRepository } from '../electron/modules/update/installedUpdateRepository.js'
import { AnalysisRulesManager, compareAppVersions } from '../electron/modules/analysisRules/manager.js'
import { buildSignedRulesRelease, createEmptyServerCatalogPatch } from '../shared/analysisRulesProtocol.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { validateReleaseNotesFile, validateReleaseVersion } from '../scripts/release/checkVersion.js'
import { injectReleaseNotes, resolveReleaseMetadataFile } from '../scripts/release/injectReleaseNotes.js'

const readRepo = relPath => fs.readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

/**
 * 模拟真实 electron-updater AppUpdater 行为：
 * - `channel` setter 会隐式将 `allowDowngrade = true`；
 * - `checkForUpdates()` 会按当前 `feedUrl` 与 `channel` 查询远端元数据，并更新内部 `updateInfoAndProvider`；
 * - `downloadUpdate()` 实际下载的是最后一次命中的 `updateInfoAndProvider`，用于验证选定通道与下载通道绝无竞态。
 */
class RealisticDualChannelUpdater extends EventEmitter {
  constructor(feeds = {}) {
    super()
    this._channel = null
    this.autoDownload = true
    this.autoInstallOnAppQuit = true
    this.allowDowngrade = false
    this.allowPrerelease = false
    this.feeds = feeds
    this.feedHistory = []
    this.checkHistory = []
    this.downloadedTargets = []
    this.updateInfoAndProvider = null
  }

  get channel() {
    return this._channel
  }

  set channel(value) {
    if (this._channel != null && (typeof value !== 'string' || !value)) {
      throw new Error(`Invalid channel: ${value}`)
    }
    this._channel = value
    // 复现 electron-updater AppUpdater.js:44 的真实副作用！
    this.allowDowngrade = true
  }

  setFeedURL(options) {
    this.currentFeed = { ...options }
    this.feedHistory.push({ ...options })
  }

  async checkForUpdates() {
    const key = `${this.currentFeed?.url || ''}|${this.channel || ''}`
    this.checkHistory.push({
      url: this.currentFeed?.url || '',
      channel: this.channel || '',
      allowDowngrade: this.allowDowngrade,
      allowPrerelease: this.allowPrerelease,
      autoDownload: this.autoDownload
    })
    this.emit('checking-for-update')
    const handler = this.feeds[key]
    if (!handler) {
      const err = Object.assign(
        new Error(`Cannot find channel "${this.channel}.yml" update info: HttpError: 404`),
        { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', statusCode: 404 }
      )
      this.emit('error', err)
      throw err
    }
    const response = typeof handler === 'function' ? await handler(this) : handler
    if (response instanceof Error) {
      this.emit('error', response)
      throw response
    }
    if (response.available) {
      this.updateInfoAndProvider = {
        url: this.currentFeed?.url,
        channel: this.channel,
        info: response.info
      }
      this.emit('update-available', response.info)
      return { isUpdateAvailable: true, updateInfo: response.info }
    }
    this.emit('update-not-available', response.info || { version: '' })
    return { isUpdateAvailable: false, updateInfo: response.info || { version: '' } }
  }

  async downloadUpdate() {
    if (!this.updateInfoAndProvider) {
      throw new Error('Please check update first')
    }
    this.downloadedTargets.push({
      url: this.updateInfoAndProvider.url,
      channel: this.updateInfoAndProvider.channel,
      version: this.updateInfoAndProvider.info.version,
      allowDowngrade: this.allowDowngrade,
      autoDownload: this.autoDownload
    })
    this.emit('update-downloaded', this.updateInfoAndProvider.info)
    return ['installer.exe']
  }

  quitAndInstall() {}
}

function createNoopScheduler() {
  return {
    setTimeout: () => ({ unref() {} }),
    clearTimeout() {},
    setInterval() {},
    clearInterval() {}
  }
}

test('SemVer 2.0 严格排序、预发布段比较与跨模块版本判定', () => {
  const ordered = [
    '2.11.0',
    '2.12.0-alpha.1',
    '2.12.0-beta.1',
    '2.12.0-beta.2',
    '2.12.0-beta.10',
    '2.12.0-beta.10.alpha',
    '2.12.0-rc.1',
    '2.12.0',
    '2.12.1'
  ]
  for (let i = 0; i < ordered.length - 1; i += 1) {
    assert.equal(compareSemver(ordered[i], ordered[i + 1]), -1, `${ordered[i]} < ${ordered[i + 1]}`)
    assert.equal(compareSemver(ordered[i + 1], ordered[i]), 1, `${ordered[i + 1]} > ${ordered[i]}`)
    assert.equal(compareAppVersions(ordered[i], ordered[i + 1]), -1)
    assert.equal(compareAppVersions(ordered[i + 1], ordered[i]), 1)
  }

  // 构建元数据不参与优先级比较
  assert.equal(compareSemver('2.12.0+build.1', '2.12.0+build.99'), 0)
  // 数字标识符小于字母标识符
  assert.equal(compareSemver('2.12.0-1', '2.12.0-alpha'), -1)

  assert.equal(isPrereleaseVersion('2.12.0-beta.1'), true)
  assert.equal(isPrereleaseVersion('2.12.0-rc.1'), true)
  assert.equal(isPrereleaseVersion('2.12.0'), false)
  assert.equal(isValidSemver('2.12.0-beta.1'), true)
  assert.equal(isValidSemver('2.12.0-01'), false)
  assert.equal(isValidSemver('bad'), false)

  // 稳定版升级判定：测试版升同号正式版允许，测试版不降级回旧正式版，稳定版不接受预发布
  assert.equal(isStableNewerVersion('2.12.0', '2.12.0-beta.1'), true)
  assert.equal(isStableNewerVersion('2.11.0', '2.12.0-beta.1'), false)
  assert.equal(isStableNewerVersion('2.12.0-beta.2', '2.12.0-beta.1'), false)
  assert.equal(isChannelNewerVersion('2.12.0-beta.2', '2.12.0-beta.1', 'beta'), true)
  assert.equal(isChannelNewerVersion('2.12.0-beta.10', '2.12.0-beta.2', 'beta'), true)
  assert.equal(isChannelNewerVersion('2.12.0', '2.12.0-beta.10', 'beta'), true)
})

test('AnalysisRulesManager 使用严谨 SemVer 比较：minAppVersion=2.12.0 拒绝下发给 2.12.0-beta.1', async t => {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'poe-rules-beta-semver-'))
  t.after(() => rm(userDataDir, { recursive: true, force: true }))

  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  const built = await bundleAnalysisEngine()
  const release = buildSignedRulesRelease({
    code: built.code,
    catalogPatches: {
      cn: createEmptyServerCatalogPatch(),
      international: createEmptyServerCatalogPatch()
    },
    releaseId: '20261230-01',
    ruleSeq: 2026123001,
    minAppVersion: '2.12.0',
    gameVersion: '3.30.0',
    notes: '要求正式版 2.12.0'
  }, privateKey)

  const baseUrl = 'https://rules.test.local'
  const fetchImpl = async (url) => {
    if (url === `${baseUrl}/resources/rules/v1/stable.json`) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['etag', '"etag-1"']]),
        json: async () => release.envelope
      }
    }
    return { ok: false, status: 404, headers: new Map(), json: async () => ({}) }
  }

  const manager = new AnalysisRulesManager({
    userDataPath: userDataDir,
    appVersion: '2.12.0-beta.1',
    publicKeyPem: publicKey,
    baseUrl,
    fetchImpl
  })
  await manager.init()
  const status = await manager.checkForUpdates()
  assert.equal(status.source, 'builtin')
  assert.match(status.lastError, /需要客户端 2\.12\.0 及以上版本/)
})

test('InstalledUpdateRepository 支持预发布版本号保存、读取与已读清理', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-installed-beta-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = new InstalledUpdateRepository({ userDataPath: root, now: () => 456 })

  await repo.save({ targetVersion: '2.12.0-beta.1', releaseNotes: '测试版更新说明' })
  assert.deepEqual(await repo.loadForVersion('2.12.0-beta.1'), {
    targetVersion: '2.12.0-beta.1',
    releaseNotes: '测试版更新说明'
  })
  assert.equal(await repo.loadForVersion('2.12.0'), null)
  assert.equal(await repo.acknowledge('2.12.0-beta.1'), true)
  assert.equal(await repo.read(), null)
})

test('首次默认通道策略与跨服共享配置字段', () => {
  assert.equal(resolveDefaultUpdateChannel('2.12.0-beta.1'), UPDATE_CHANNEL_BETA)
  assert.equal(resolveDefaultUpdateChannel('2.12.0-rc.2'), UPDATE_CHANNEL_BETA)
  assert.equal(resolveDefaultUpdateChannel('2.11.0'), UPDATE_CHANNEL_STABLE)
  assert.equal(resolveDefaultUpdateChannel(''), UPDATE_CHANNEL_STABLE)
  assert.equal(normalizeUpdateChannel(undefined, UPDATE_CHANNEL_BETA), UPDATE_CHANNEL_BETA)
  assert.equal(normalizeUpdateChannel('stable', UPDATE_CHANNEL_BETA), UPDATE_CHANNEL_STABLE)
  assert.equal(normalizeUpdateChannel('invalid', UPDATE_CHANNEL_STABLE), UPDATE_CHANNEL_STABLE)
  assert.ok(SHARED_SETTINGS_FIELDS.includes('updateChannel'))
})

test('首次 configure 即同步 feedURL 与 channel，且每次设置 channel 后 allowDowngrade 恒为 false', async () => {
  const updater = new RealisticDualChannelUpdater({
    'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download|latest': {
      available: false,
      info: { version: '2.11.0' }
    }
  })
  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.11.0',
    isPackaged: true,
    waitForConfigure: true,
    cleanup: async () => {}
  })

  // 即使 source 未变化（默认就是 cnb），首次 configure 也必须显式调 setFeedURL 并压住 channel setter 的 allowDowngrade 副作用
  const configured = service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })
  assert.equal(configured.channel, 'stable')
  assert.equal(updater.feedHistory.length, 1)
  assert.deepEqual(updater.feedHistory[0], {
    provider: 'generic',
    url: 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  })
  assert.equal(updater.channel, 'latest')
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.allowPrerelease, false)
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)

  // 切换到 beta 通道
  service.configure({ mode: 'manual', source: 'github', channel: 'beta' })
  assert.deepEqual(updater.feedHistory.at(-1), {
    provider: 'generic',
    url: 'https://github.com/szb-66/POE-TOOL-MX/releases/download/beta'
  })
  assert.equal(updater.channel, 'beta')
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.allowPrerelease, true)
  service.dispose()
})

test('测试版 2.12.0-beta.1 切回稳定版：面对 2.11.0 绝不降级，面对 2.12.0 正常合流升级', async () => {
  const stableUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  let stableVersion = '2.11.0'
  const updater = new RealisticDualChannelUpdater({
    [`${stableUrl}|latest`]: () => ({
      available: stableVersion === '2.12.0',
      info: { version: stableVersion, releaseNotes: `发布 ${stableVersion}` }
    })
  })
  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0-beta.1',
    isPackaged: true,
    cleanup: async () => {}
  })

  // 未配置时测试版默认 beta 通道
  assert.equal(service.snapshot().channel, 'beta')
  assert.equal(service.snapshot().currentIsPrerelease, true)

  // 用户主动切回稳定版
  service.configure({ mode: 'manual', source: 'cnb', channel: 'stable' })
  const resOld = await service.check()
  assert.equal(resOld.success, true)
  assert.equal(resOld.state.status, 'not-available')
  assert.equal(updater.allowDowngrade, false)

  // 更高正式版 2.12.0 发布后，正常合流升级
  stableVersion = '2.12.0'
  const resMerged = await service.check()
  assert.equal(resMerged.success, true)
  assert.equal(resMerged.state.status, 'available')
  assert.equal(resMerged.state.availableVersion, '2.12.0')
  assert.equal(resMerged.state.availableChannel, 'stable')
  assert.equal(resMerged.state.availableIsPrerelease, false)
  await service.download()
  assert.deepEqual(updater.downloadedTargets.at(-1), {
    url: stableUrl,
    channel: 'latest',
    version: '2.12.0',
    allowDowngrade: false,
    autoDownload: false
  })
  service.dispose()
})

test('Beta 通道自动合流正式版：latest.yml=2.12.0 高于 beta.yml=2.12.0-beta.2 时选出正式版并无竞态下载', async () => {
  const stableUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  const betaUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/beta'
  const updater = new RealisticDualChannelUpdater({
    [`${stableUrl}|latest`]: {
      available: true,
      info: { version: '2.12.0', releaseNotes: '正式版 2.12.0' }
    },
    [`${betaUrl}|beta`]: {
      available: true,
      info: { version: '2.12.0-beta.2', releaseNotes: '测试版 2.12.0-beta.2' }
    }
  })

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0-beta.1',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'beta' })

  const checked = await service.check()
  assert.equal(checked.success, true)
  assert.equal(checked.state.status, 'available')
  assert.equal(checked.state.availableVersion, '2.12.0')
  assert.equal(checked.state.availableChannel, 'stable')
  assert.equal(checked.state.availableIsPrerelease, false)
  assert.equal(checked.state.releaseNotes, '正式版 2.12.0')
  // 确保每次探测都压住了 allowDowngrade
  assert.ok(updater.checkHistory.every(entry => entry.allowDowngrade === false && entry.autoDownload === false))

  // 点击下载时必须下载稳定版源的 2.12.0，绝不会错下成 beta.2
  const downloaded = await service.download()
  assert.equal(downloaded.success, true)
  assert.equal(downloaded.state.status, 'downloaded')
  assert.deepEqual(updater.downloadedTargets, [{
    url: stableUrl,
    channel: 'latest',
    version: '2.12.0',
    allowDowngrade: false,
    autoDownload: false
  }])
  service.dispose()
})

test('Beta 通道常规测试版升级：beta.yml=2.12.0-beta.10 胜出并从 beta 源下载', async () => {
  const stableUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'
  const betaUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/download/beta'
  const updater = new RealisticDualChannelUpdater({
    [`${stableUrl}|latest`]: {
      available: false,
      info: { version: '2.11.0' }
    },
    [`${betaUrl}|beta`]: {
      available: true,
      info: { version: '2.12.0-beta.10', releaseNotes: 'Beta 10 修复' }
    }
  })

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.12.0-beta.2',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'github', channel: 'beta' })

  const checked = await service.check()
  assert.equal(checked.success, true)
  assert.equal(checked.state.status, 'available')
  assert.equal(checked.state.availableVersion, '2.12.0-beta.10')
  assert.equal(checked.state.availableChannel, 'beta')
  assert.equal(checked.state.availableIsPrerelease, true)

  await service.download()
  assert.deepEqual(updater.downloadedTargets, [{
    url: betaUrl,
    channel: 'beta',
    version: '2.12.0-beta.10',
    allowDowngrade: false,
    autoDownload: false
  }])
  service.dispose()
})

test('Beta 通道在 beta.yml 404 时平稳降级到 latest.yml 且不报错', async () => {
  const stableUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'

  // 场景 1：无新正式版 -> not-available 且 error 为空
  const updaterNoUpdate = new RealisticDualChannelUpdater({
    [`${stableUrl}|latest`]: { available: false, info: { version: '2.11.0' } }
    // beta feed 未配置 -> 自动返回 ERR_UPDATER_CHANNEL_FILE_NOT_FOUND (404)
  })
  const svc1 = new ApplicationUpdateService({
    updater: updaterNoUpdate,
    scheduler: createNoopScheduler(),
    currentVersion: '2.11.0',
    isPackaged: true,
    cleanup: async () => {}
  })
  svc1.configure({ mode: 'manual', source: 'cnb', channel: 'beta' })
  const res1 = await svc1.check()
  assert.equal(res1.success, true)
  assert.equal(res1.state.status, 'not-available')
  assert.equal(res1.state.error, '')
  svc1.dispose()

  // 场景 2：beta.yml 404 但 latest.yml 有更高正式版 -> 正常提示并从稳定版源下载
  const updaterWithStable = new RealisticDualChannelUpdater({
    [`${stableUrl}|latest`]: { available: true, info: { version: '2.12.0', releaseNotes: '正式版发布' } }
  })
  const svc2 = new ApplicationUpdateService({
    updater: updaterWithStable,
    scheduler: createNoopScheduler(),
    currentVersion: '2.11.0',
    isPackaged: true,
    cleanup: async () => {}
  })
  svc2.configure({ mode: 'manual', source: 'cnb', channel: 'beta' })
  const res2 = await svc2.check()
  assert.equal(res2.success, true)
  assert.equal(res2.state.status, 'available')
  assert.equal(res2.state.availableVersion, '2.12.0')
  assert.equal(res2.state.availableChannel, 'stable')
  assert.equal(res2.state.error, '')
  await svc2.download()
  assert.equal(updaterWithStable.downloadedTargets[0].url, stableUrl)
  svc2.dispose()
})

test('发版脚本校验与更新说明注入：支持稳定版与 beta/rc 预发布版', async t => {
  assert.deepEqual(validateReleaseVersion('2.12.0'), {
    version: '2.12.0',
    channel: 'stable',
    metadataFile: 'latest.yml',
    prerelease: false,
    prereleaseTag: ''
  })
  assert.deepEqual(validateReleaseVersion('2.12.0-beta.1'), {
    version: '2.12.0-beta.1',
    channel: 'beta',
    metadataFile: 'beta.yml',
    prerelease: true,
    prereleaseTag: 'beta'
  })
  assert.deepEqual(validateReleaseVersion('2.12.0-rc.2'), {
    version: '2.12.0-rc.2',
    channel: 'beta',
    metadataFile: 'beta.yml',
    prerelease: true,
    prereleaseTag: 'rc'
  })
  assert.throws(() => validateReleaseVersion('2.12.0-alpha.1'), /受支持的发布 semver/)
  assert.throws(() => validateReleaseVersion('2.12.0-beta'), /受支持的发布 semver/)

  assert.equal(resolveReleaseMetadataFile('2.12.0'), 'latest.yml')
  assert.equal(resolveReleaseMetadataFile('2.12.0-beta.1'), 'beta.yml')
  assert.equal(resolveReleaseMetadataFile('2.12.0-rc.1'), 'beta.yml')
  assert.equal(classifyReleaseVersion('2.12.0-beta.10').metadataFile, 'beta.yml')

  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-beta-release-scripts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'docs', 'release-notes'), { recursive: true })

  // 缺失与空说明文件均被拦截
  await assert.rejects(
    validateReleaseNotesFile({ projectRoot: root, version: '2.12.0-beta.1' }),
    /缺少版本更新说明文件/
  )
  await writeFile(path.join(root, 'docs', 'release-notes', 'v2.12.0-beta.1.md'), '   \n', 'utf8')
  await assert.rejects(
    validateReleaseNotesFile({ projectRoot: root, version: '2.12.0-beta.1' }),
    /版本更新说明文件为空/
  )
  await writeFile(path.join(root, 'docs', 'release-notes', 'v2.12.0-beta.1.md'), '## 测试版更新\n- 修复问题\n', 'utf8')
  assert.equal(
    await validateReleaseNotesFile({ projectRoot: root, version: '2.12.0-beta.1' }),
    'docs/release-notes/v2.12.0-beta.1.md'
  )

  // beta.yml 注入与 rc.yml -> beta.yml 回退注入
  const betaYml = path.join(root, 'beta.yml')
  await writeFile(betaYml, 'version: 2.12.0-beta.1\nfiles:\n  - url: setup.exe\n', 'utf8')
  await injectReleaseNotes({
    metadataPath: betaYml,
    notesPath: path.join(root, 'docs', 'release-notes', 'v2.12.0-beta.1.md'),
    expectedVersion: '2.12.0-beta.1'
  })
  assert.match(await readFile(betaYml, 'utf8'), /releaseNotes: \|-\n  ## 测试版更新\n  - 修复问题/)

  const rcYml = path.join(root, 'rc.yml')
  const rcTargetBetaYml = path.join(root, 'out-beta.yml')
  const rcNotes = path.join(root, 'docs', 'release-notes', 'v2.12.0-rc.1.md')
  await writeFile(rcYml, 'version: 2.12.0-rc.1\nfiles:\n  - url: setup.exe\n', 'utf8')
  await writeFile(rcNotes, 'RC 候选版说明\n', 'utf8')
  await injectReleaseNotes({
    metadataPath: rcTargetBetaYml,
    notesPath: rcNotes,
    expectedVersion: '2.12.0-rc.1',
    fallbackMetadataPaths: [rcYml]
  })
  assert.match(await readFile(rcTargetBetaYml, 'utf8'), /version: 2\.12\.0-rc\.1[\s\S]*releaseNotes: \|-\n  RC 候选版说明/)
})

test('界面接线与简洁护栏：通道切换同步主进程且 Beta 标识克制无常驻横幅', () => {
  const systemPanel = readRepo('src/domains/settings/panels/SystemSettingsPanel.vue')
  const settingsView = readRepo('src/domains/settings/SettingsView.vue')
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')

  assert.match(systemPanel, /更新通道/)
  assert.match(systemPanel, /value="stable">稳定版</)
  assert.match(systemPanel, /value="beta">测试版</)
  assert.match(systemPanel, /handleUpdateChannelChange/)
  assert.match(systemPanel, /currentVersionIsPrerelease/)
  assert.match(systemPanel, /availableVersionIsPrerelease/)
  assert.doesNotMatch(systemPanel, /<el-radio(?:-button)?\b[^>]*\slabel=/)

  assert.match(settingsView, /isPrereleaseBuild/)
  assert.match(settingsView, /beta-pill/)

  assert.match(titleBar, /currentVersionIsPrerelease/)
  assert.match(titleBar, /availableVersionIsPrerelease/)
  assert.match(titleBar, /beta-badge/)
  assert.match(titleBar, /update-entry-beta/)
})

test('Beta 通道主源连接中断时自动回退备用更新源并无竞态下载', async () => {
  const cnbStableUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/latest/download'
  const cnbBetaUrl = 'https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download/beta'
  const ghStableUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/latest/download'
  const ghBetaUrl = 'https://github.com/szb-66/POE-TOOL-MX/releases/download/beta'

  const updater = new RealisticDualChannelUpdater({
    [`${cnbStableUrl}|latest`]: new Error('net::ERR_CONNECTION_CLOSED'),
    [`${cnbBetaUrl}|beta`]: new Error('net::ERR_CONNECTION_CLOSED'),
    [`${ghStableUrl}|latest`]: { available: false, info: { version: '2.13.3' } },
    [`${ghBetaUrl}|beta`]: { available: true, info: { version: '2.13.5-beta.1', releaseNotes: 'Beta 备用源' } }
  })

  const service = new ApplicationUpdateService({
    updater,
    scheduler: createNoopScheduler(),
    currentVersion: '2.13.4',
    isPackaged: true,
    cleanup: async () => {}
  })
  service.configure({ mode: 'manual', source: 'cnb', channel: 'beta' })

  const checked = await service.check()
  assert.equal(checked.success, true)
  assert.equal(checked.fallbackSource, 'github')
  assert.equal(checked.state.status, 'available')
  assert.equal(checked.state.availableVersion, '2.13.5-beta.1')
  assert.equal(checked.state.source, 'cnb')

  await service.download()
  assert.deepEqual(updater.downloadedTargets, [{
    url: ghBetaUrl,
    channel: 'beta',
    version: '2.13.5-beta.1',
    allowDowngrade: false,
    autoDownload: false
  }])
  service.dispose()
})
