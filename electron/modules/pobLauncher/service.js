import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { detectClientProcessSessions } from '../clientEvents/processDetection.js'
import { PHASES, errorMessage, diagnostic, resolvePobLauncherErrorCode } from './errors.js'
import { MANAGEMENT, stat, readJson, writeJson, safePath, joinRelativePrefix, listFiles, isUserFile, recover, commitFiles } from './files.js'
import { resolveRelease, download, extractArchive, createElectronNetFetch } from './download.js'
import {
  STANDARD_PORTABLE_DIR,
  createEmptyPobLayout,
  detectDefaultPobInstall,
  resolvePobLayout,
  samePobVersion
} from './layout.js'

export { createElectronNetFetch }

export const PROGRAMS = { charm: 'PoeCharm3.exe', pob: `${STANDARD_PORTABLE_DIR}/Path of Building.exe` }
export const POB_PROCESS_NAMES = Object.freeze(['PoeCharm3.exe', 'Path of Building.exe', 'Update.exe'])
const POB_PROCESS_NAME_SET = new Set(POB_PROCESS_NAMES.map(name => name.toLowerCase()))
const IGNORED_LOCK_SCAN_DIRS = new Set([
  MANAGEMENT.toLowerCase(),
  'data',
  'builds',
  'build',
  'logs',
  'screenshots',
  'user',
  'profiles',
  'node_modules',
  '.git'
])
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true })
const POWERSHELL_PROCESS_QUERY =
  "$ErrorActionPreference='SilentlyContinue'; try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}; $items=@(); try { $items=@(Get-CimInstance Win32_Process -Filter \"Name='PoeCharm3.exe' OR Name='Path of Building.exe' OR Name='Update.exe'\" -ErrorAction Stop | Select-Object ExecutablePath) } catch { $items=@(Get-Process -Name 'PoeCharm3','Path of Building','Update' -ErrorAction SilentlyContinue | ForEach-Object { $p=$null; try { $p=$_.Path } catch {}; [pscustomobject]@{ ExecutablePath=$p } }) }; ConvertTo-Json -InputObject @($items) -Compress"
const exec = promisify(execFile)

function createCodeError(code, message, options = undefined) {
  return Object.assign(new Error(message, options), { code })
}

function isPathInsideAnyDir(file, dirs) {
  const normalizedFile = path.resolve(String(file || '')).toLowerCase()
  return dirs.some(dir => {
    if (!dir) return false
    const relative = path.relative(path.resolve(dir).toLowerCase(), normalizedFile)
    return Boolean(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  })
}

function decodeWithEncoding(bytes, encoding) {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(bytes)
  } catch {
    return null
  }
}

function decodeWindowsCommandOutput(stdout) {
  if (typeof stdout === 'string') return stdout.replace(/^\uFEFF/, '')
  if (!stdout || !(Buffer.isBuffer(stdout) || stdout instanceof Uint8Array)) {
    return String(stdout ?? '').replace(/^\uFEFF/, '')
  }
  const bytes = Buffer.isBuffer(stdout)
    ? stdout
    : Buffer.from(stdout.buffer, stdout.byteOffset, stdout.byteLength)
  try {
    return UTF8_STRICT_DECODER.decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    const decoded = decodeWithEncoding(bytes, 'gb18030') ?? decodeWithEncoding(bytes, 'big5') ?? bytes.toString('utf8')
    return decoded.replace(/^\uFEFF/, '')
  }
}

function resolveWindowsSystemBinary(subpath, fallback, { env = process.env, existsSyncImpl = fsSync.existsSync } = {}) {
  const systemRoot = String(env?.SystemRoot || env?.SYSTEMROOT || env?.windir || env?.WINDIR || '').trim()
  if (systemRoot) {
    const candidate = path.win32.join(systemRoot, subpath)
    try {
      if (existsSyncImpl(candidate)) return candidate
    } catch { /* fallback to PATH command */ }
  }
  return fallback
}

function parseTasklistMatches(stdout) {
  const text = decodeWindowsCommandOutput(stdout).trim()
  if (!text) return null
  let validRows = 0
  const matched = new Set()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^"([^"]+)","(\d+)"(?:,|$)/)
    if (!match) continue
    validRows += 1
    const imageName = match[1].trim().toLowerCase()
    if (POB_PROCESS_NAME_SET.has(imageName)) matched.add(imageName)
  }
  return validRows > 0 ? [...matched] : null
}

function parsePowerShellProcessOutput(stdout) {
  const text = decodeWindowsCommandOutput(stdout).trim()
  if (!text) return []
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('unexpected powershell process payload')
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  return items
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      executablePath: typeof item.ExecutablePath === 'string' ? item.ExecutablePath.trim() : ''
    }))
}

async function collectTargetExecutableCandidates(root, { layout = null, watchDirs = [], readdirImpl = fs.readdir } = {}) {
  const candidateDirs = [...watchDirs]
  if (root) {
    candidateDirs.push(path.join(root, STANDARD_PORTABLE_DIR))
    try {
      const entries = await readdirImpl(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry?.isDirectory?.() || entry?.isSymbolicLink?.()) continue
        const name = String(entry.name || '')
        if (!name || name.startsWith('.') || IGNORED_LOCK_SCAN_DIRS.has(name.toLowerCase())) continue
        candidateDirs.push(path.join(root, name))
      }
    } catch { /* ignore unreadable root listing; watchDirs still checked directly */ }
  }
  const files = []
  const seen = new Set()
  const addFile = candidate => {
    const trimmed = String(candidate || '').trim()
    if (!trimmed) return
    const resolved = path.resolve(trimmed)
    const key = resolved.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    files.push(resolved)
  }
  addFile(layout?.charm?.exePath)
  addFile(layout?.pob?.exePath)
  for (const dir of candidateDirs) {
    if (!dir) continue
    for (const exeName of POB_PROCESS_NAMES) {
      addFile(path.join(dir, exeName))
    }
  }
  return files
}

async function probeTargetExecutableLocks(root, {
  layout = null,
  watchDirs = [],
  lstatImpl = fs.lstat,
  readdirImpl = fs.readdir,
  openFileImpl = fs.open
} = {}) {
  const candidates = await collectTargetExecutableCandidates(root, { layout, watchDirs, readdirImpl })
  let checkedCount = 0
  let inconclusive = false
  let lastError = null
  for (const candidate of candidates) {
    let info
    try {
      info = await lstatImpl(candidate)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue
      inconclusive = true
      lastError = error
      continue
    }
    if (!info || info.isSymbolicLink?.() || !info.isFile?.()) continue
    checkedCount += 1
    let handle = null
    try {
      handle = await openFileImpl(candidate, 'r+')
    } catch (error) {
      if (error?.code === 'EBUSY') return { status: 'locked', file: candidate }
      if (error?.code === 'ENOENT') continue
      inconclusive = true
      lastError = error
    } finally {
      if (handle && typeof handle.close === 'function') {
        try { await handle.close() } catch { /* ignore close failure */ }
      }
    }
  }
  if (inconclusive) return { status: 'inconclusive', error: lastError, checkedCount }
  return { status: 'unlocked', checkedCount }
}

async function evaluateProcessEntries(entries, watchDirs, lockProbe) {
  let hasUnresolvedPath = false
  for (const processInfo of entries) {
    const file = typeof processInfo?.executablePath === 'string'
      ? processInfo.executablePath.trim()
      : (typeof processInfo?.ExecutablePath === 'string' ? processInfo.ExecutablePath.trim() : '')
    if (!file) {
      hasUnresolvedPath = true
      continue
    }
    if (isPathInsideAnyDir(file, watchDirs)) return true
  }
  if (!hasUnresolvedPath) return false
  const lockResult = await lockProbe()
  if (lockResult.status === 'locked') return true
  if (lockResult.status === 'unlocked') return false
  throw createCodeError(
    'POB_PROCESS_PATH_UNRESOLVED',
    '无法确认进程路径，请关闭 PoB 后重试',
    lockResult.error ? { cause: lockResult.error } : undefined
  )
}

export async function isRunning(root, {
  layout = null,
  probeClient = null,
  detectSessionsImpl = null,
  execFileImpl = null,
  openFileImpl = fs.open,
  lstatImpl = fs.lstat,
  readdirImpl = fs.readdir,
  existsSyncImpl = fsSync.existsSync,
  platform = process.platform,
  env = process.env
} = {}) {
  if (platform !== 'win32') throw new Error('PoB 启动助手仅支持 Windows')
  const watchDirs = [...new Set([root, layout?.pob?.exeDir, layout?.pob?.dataDir].filter(Boolean))]
  let cachedLockResult = null
  const lockProbe = async () => {
    if (!cachedLockResult) {
      cachedLockResult = await probeTargetExecutableLocks(root, {
        layout,
        watchDirs,
        lstatImpl,
        readdirImpl,
        openFileImpl
      })
    }
    return cachedLockResult
  }

  let lastProbeError = null

  // 1. 优先复用轻量 Win32 进程探针（CreateToolhelp32Snapshot + QueryFullProcessImageNameW，零 PowerShell/WMI）
  if (typeof detectSessionsImpl === 'function') {
    try {
      const sessions = await detectSessionsImpl(POB_PROCESS_NAMES)
      if (Array.isArray(sessions)) return await evaluateProcessEntries(sessions, watchDirs, lockProbe)
    } catch (error) {
      if (error?.code === 'POB_PROCESS_PATH_UNRESOLVED') throw error
      lastProbeError = error
    }
  } else if (probeClient && typeof probeClient.detectSessions === 'function') {
    try {
      const sessions = await probeClient.detectSessions(POB_PROCESS_NAMES)
      if (Array.isArray(sessions)) return await evaluateProcessEntries(sessions, watchDirs, lockProbe)
    } catch (error) {
      if (error?.code === 'POB_PROCESS_PATH_UNRESOLVED') throw error
      lastProbeError = error
    }
  } else if (!execFileImpl) {
    try {
      const sessions = await detectClientProcessSessions({ platform, processNames: POB_PROCESS_NAMES })
      if (Array.isArray(sessions)) return await evaluateProcessEntries(sessions, watchDirs, lockProbe)
    } catch (error) {
      if (error?.code === 'POB_PROCESS_PATH_UNRESOLVED') throw error
      lastProbeError = error
    }
  }

  const runExec = execFileImpl || exec

  // 2. 原生 tasklist.exe 轻量存在性预检（零 PowerShell、零 WMI；无同名进程直接判定未运行）
  try {
    const tasklistExe = resolveWindowsSystemBinary('System32\\tasklist.exe', 'tasklist.exe', { env, existsSyncImpl })
    const output = await runExec(tasklistExe, ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'buffer',
      maxBuffer: 4 * 1024 * 1024
    })
    const matched = parseTasklistMatches(output?.stdout)
    if (Array.isArray(matched)) {
      if (matched.length === 0) return false
    } else {
      lastProbeError = new Error('tasklist output unrecognized')
    }
  } catch (error) {
    lastProbeError = error
  }

  // 3. 加固版 PowerShell 路径查询（绝对路径回退 + ConstrainedLanguageMode 容错 + Get-CimInstance/Get-Process 双通道）
  try {
    const powershellExe = resolveWindowsSystemBinary(
      'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'powershell.exe',
      { env, existsSyncImpl }
    )
    const output = await runExec(
      powershellExe,
      ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_PROCESS_QUERY],
      { windowsHide: true, timeout: 15000, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
    )
    const entries = parsePowerShellProcessOutput(output?.stdout)
    return await evaluateProcessEntries(entries, watchDirs, lockProbe)
  } catch (error) {
    if (error?.code === 'POB_PROCESS_PATH_UNRESOLVED') throw error
    lastProbeError = error
  }

  // 4. 目标目录可执行文件写锁兜底探测（纯 fs，抗 WMI 损坏、PATH 缺失与杀软拦截外部进程）
  const lockResult = await lockProbe()
  if (lockResult.status === 'locked') return true
  if (lockResult.status === 'unlocked') return false

  const cause = lockResult.error || lastProbeError
  throw createCodeError(
    'POB_PROCESS_CHECK_FAILED',
    '无法检查 PoB 运行状态，请稍后重试',
    cause ? { cause } : undefined
  )
}

export function launchProgram(root, { target = 'charm', executable = '', cwd = '' } = {}) {
  const exePath = executable || path.join(root, target === 'pob' ? PROGRAMS.pob : PROGRAMS.charm)
  const workDir = cwd || (target === 'pob' ? path.dirname(exePath) : root)
  const label = target === 'pob' ? 'Path of Building' : 'PoeCharm'
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, [], { cwd: workDir, detached: true, stdio: 'ignore', shell: false })
    child.once('error', error => reject(new Error(`${label} 启动失败（${error.code || '未知错误'}）`)))
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

function normalizeStartTarget(input) {
  if (input == null || input === '') return 'auto'
  const raw = typeof input === 'string'
    ? input
    : (typeof input === 'object' ? input.target : '')
  const normalized = String(raw || 'auto').trim().toLowerCase()
  if (!['auto', 'charm', 'pob'].includes(normalized)) {
    throw new Error('不支持的启动目标')
  }
  return normalized
}

function normalizeInstallTarget(options) {
  if (options == null || options === '') return 'bundle'
  const raw = typeof options === 'string'
    ? options
    : (typeof options === 'object' ? options.target : '')
  const normalized = String(raw || 'bundle').trim().toLowerCase()
  if (!['bundle', 'pob', 'charm'].includes(normalized)) {
    throw new Error('不支持的安装目标')
  }
  return normalized
}

export class PobLauncherService extends EventEmitter {
  constructor({ userData, fetchImpl, resolve, fetchArchive, extract = extractArchive,
    running = isRunning, launch = launchProgram, beforeWrite,
    layoutOptions = undefined, detectDefaultInstall = detectDefaultPobInstall,
    probeClient = null } = {}) {
    super()
    this.configFile = path.join(userData, 'pob-launcher.json')
    this.logFile = path.join(userData, 'logs', 'pob-launcher.log')
    this.logPending = Promise.resolve()
    const defaultResolve = (component, options = {}) =>
      resolveRelease(component, { ...(fetchImpl ? { fetchImpl } : {}), ...options })
    const defaultFetchArchive = (release, destination, onProgress, options = {}) =>
      download(release, destination, onProgress, { ...(fetchImpl ? { fetchImpl } : {}), ...options })
    Object.assign(this, {
      fetchImpl,
      resolve: resolve || defaultResolve,
      fetchArchive: fetchArchive || defaultFetchArchive,
      extract,
      running,
      launch,
      beforeWrite,
      layoutOptions,
      detectDefaultInstall,
      probeClient
    })
    this._layout = createEmptyPobLayout('')
    this.directoryCleared = false
    this.state = {
      directory: '',
      detectedOfficialDirectory: '',
      layoutKind: 'empty',
      charm: { installed: false, version: '' },
      pob: {
        installed: false,
        version: '',
        headlessReady: false,
        installKind: 'none',
        updatable: false,
        relativePrefix: null
      },
      busy: false,
      phase: 'idle',
      progress: null,
      message: '',
      error: '',
      errorCode: '',
      warning: '',
      operationId: '',
      operation: '',
      revision: 0,
      stopping: false,
      cancellable: false,
      supported: process.platform === 'win32'
    }
    this.loaded = false
  }
  snapshot() { return structuredClone(this.state) }
  getLayout() { return structuredClone(this._layout) }
  report(error, event = 'failure') {
    const record = diagnostic(error, { event, operationId: this.state.operationId, phase: this.state.phase })
    this.logPending = this.logPending.then(async () => {
      await fs.mkdir(path.dirname(this.logFile), { recursive: true })
      await fs.appendFile(this.logFile, `${JSON.stringify(record)}\n`)
    }).catch(() => {})
  }
  patch(values) {
    Object.assign(this.state, values, { revision: this.state.revision + 1 })
    for (const listener of this.rawListeners('state')) {
      try { listener.call(this, this.snapshot()) } catch (error) { this.report(error, 'notification') }
    }
    return this.snapshot()
  }
  stop(operationId) {
    if (!this.state.busy || operationId !== this.state.operationId || !this.state.cancellable) {
      return { success: false, error: '当前操作不可停止或已结束', state: this.snapshot() }
    }
    if (!this.state.stopping) {
      this.patch({ stopping: true, message: '正在停止，请等待清理或回滚完成' })
      this.controller.abort(new DOMException('用户已停止操作', 'AbortError'))
    }
    return { success: true, state: this.snapshot() }
  }
  async probeDefaultOfficialDirectory() {
    if (typeof this.detectDefaultInstall !== 'function') return ''
    try {
      const detected = this.detectDefaultInstall(this.layoutOptions)
      if (!detected?.root) return ''
      return await safePath(detected.root)
    } catch {
      return ''
    }
  }
  async load() {
    if (this.loaded) return
    const config = await readJson(this.configFile, null)
    const hasConfiguredDirectory = Boolean(config && typeof config.directory === 'string' && config.directory.trim())
    this.directoryCleared = Boolean(
      config && (
        config.cleared === true ||
        (Object.prototype.hasOwnProperty.call(config, 'directory') && !hasConfiguredDirectory)
      )
    )
    if (hasConfiguredDirectory) {
      this.state.directory = config.directory.trim()
    } else if (!this.directoryCleared) {
      const detected = await this.probeDefaultOfficialDirectory()
      if (detected) {
        this.state.directory = detected
      }
    }
    this.loaded = true
  }
  async detect() {
    const root = this.state.directory
    let versions = {}
    let layout = createEmptyPobLayout('')
    if (root) {
      await safePath(root)
      versions = await readJson(await safePath(root, `${MANAGEMENT}/versions.json`), {})
      layout = resolvePobLayout(root, this.layoutOptions)
    }
    this._layout = layout
    const charmVersion = layout.charm.installed && typeof versions.charm === 'string' ? versions.charm : ''
    const savedPobVersion = typeof versions.pob === 'string' ? versions.pob.trim() : ''
    const pobVersion = layout.pob.installed ? (savedPobVersion || layout.pob.manifestVersion || '') : ''
    const detectedOfficialDirectory = root ? '' : await this.probeDefaultOfficialDirectory()
    this.state.layoutKind = layout.layoutKind
    this.state.detectedOfficialDirectory = detectedOfficialDirectory
    this.state.charm = { installed: layout.charm.installed, version: charmVersion }
    this.state.pob = {
      installed: layout.pob.installed,
      version: pobVersion,
      headlessReady: layout.pob.headlessReady,
      installKind: layout.pob.installKind,
      updatable: layout.pob.updatable,
      relativePrefix: layout.pob.relativePrefix
    }
    return this.snapshot()
  }
  async recoverIfNeeded() {
    const root = this.state.directory
    if (root && await stat(await safePath(root, `${MANAGEMENT}/journal.json`))) {
      await this.assertStopped()
      this.patch({ phase: 'recovering', message: '正在恢复上次中断的更新' })
      if (await recover(root)) this.patch({ message: '已恢复上次中断的更新，原安装已还原' })
    }
  }
  async run(operation, kind = '', preserveOutcome = false) {
    if (this.state.busy) return { success: false, error: '已有操作进行中，请稍候', state: this.snapshot() }
    this.controller = new AbortController()
    const signal = this.controller.signal
    const outcome = preserveOutcome ? { phase: this.state.phase, error: this.state.error, errorCode: this.state.errorCode,
      operationId: this.state.operationId, operation: this.state.operation } : null
    this.patch(preserveOutcome ? { busy: true } : { busy: true, error: '', errorCode: '', warning: '', progress: null, operation: kind,
      operationId: randomUUID(), stopping: false, cancellable: Boolean(kind), phase: 'idle' })
    try {
      await this.load()
      await operation(signal)
      this.patch(outcome || { phase: 'idle', progress: null })
    } catch (error) {
      this.report(error)
      const cancelled = signal.aborted && error?.name === 'AbortError'
      const phase = this.state.phase
      const formattedError = errorMessage(error, { phase })
      const message = kind ? `${PHASES[phase] || '操作'}失败：${formattedError}` : formattedError
      const errorCode = cancelled ? '' : resolvePobLauncherErrorCode(error, { phase })
      this.patch(cancelled ? { phase: 'cancelled', progress: null, message: '已停止，原安装和用户文件已保留', error: '', errorCode: '' } :
        { phase: 'error', progress: null, error: message, errorCode })
    } finally {
      this.patch({ busy: false, stopping: false, cancellable: false })
      this.controller = null
    }
    return {
      success: this.state.phase === 'idle',
      cancelled: this.state.phase === 'cancelled',
      error: this.state.error,
      ...(this.state.errorCode ? { code: this.state.errorCode, errorCode: this.state.errorCode } : {}),
      state: this.snapshot()
    }
  }
  async getState() {
    if (this.state.busy) return { success: true, state: this.snapshot() }
    return this.run(async () => { await this.recoverIfNeeded(); await this.detect() }, '', true)
  }
  async setDirectory(value) {
    return this.run(async () => { await this.configureDirectory(value) })
  }
  async configureDirectory(value) {
    if (typeof value !== 'string') throw new Error('请选择有效目录')
    const input = value.trim()
    if (input && (!path.isAbsolute(input) || path.parse(input).root === path.resolve(input))) throw new Error('请选择完整的工具目录，不能使用磁盘根目录')
    const directory = input ? await safePath(path.resolve(input)) : ''
    if (directory && !(await stat(directory))?.isDirectory()) throw new Error('目录不存在，请先创建目录或通过选择目录新建')
    this.state.directory = directory
    this.directoryCleared = !directory
    await writeJson(this.configFile, { directory, cleared: !directory })
    this.patch({ message: directory ? '已关联目录' : '已清空关联，安装文件保留' })
    await this.recoverIfNeeded()
    await this.detect()
  }
  async pickDirectory(picker) {
    return this.run(async () => {
      const selected = await picker()
      if (selected) await this.configureDirectory(selected)
    })
  }
  async assertStopped() {
    const runningOptions = {
      layout: this._layout,
      ...(this.probeClient ? { probeClient: this.probeClient } : {})
    }
    if (await this.running(this.state.directory, runningOptions)) {
      throw createCodeError('POB_ALREADY_RUNNING', '请先关闭此目录中的 PoeCharm、PoB 和更新程序，再重试')
    }
  }
  async start(targetInput = 'auto') {
    return this.run(async () => {
      const requestedTarget = normalizeStartTarget(targetInput)
      await this.recoverIfNeeded()
      await this.detect()
      let effectiveTarget = requestedTarget
      if (effectiveTarget === 'auto') {
        if (this.state.charm.installed && this.state.pob.installed) effectiveTarget = 'charm'
        else if (this.state.pob.installed) effectiveTarget = 'pob'
        else if (this.state.charm.installed) throw createCodeError('POB_NOT_INSTALLED', '缺少 PoB 组件，请先点击「补装 PoB」')
        else throw createCodeError('POB_NOT_INSTALLED', '请先安装或关联 PoB / PoeCharm 目录')
      } else if (effectiveTarget === 'charm') {
        if (!this.state.charm.installed) throw new Error('当前目录未安装 PoeCharm，请先安装中文版或启动英文原版 PoB')
        if (!this.state.pob.installed) throw createCodeError('POB_NOT_INSTALLED', '缺少 PoB 组件，请先点击「补装 PoB」')
      } else if (effectiveTarget === 'pob') {
        if (!this.state.pob.installed) throw createCodeError('POB_NOT_INSTALLED', '当前目录未安装 Path of Building，请先安装或关联目录')
      }
      if (await this.running(this.state.directory, {
        layout: this._layout,
        target: effectiveTarget,
        ...(this.probeClient ? { probeClient: this.probeClient } : {})
      })) {
        this.patch({ message: '此目录中的 PoB 已在运行' })
        return
      }
      const executable = effectiveTarget === 'pob'
        ? (this._layout.pob.exePath || path.join(this.state.directory, PROGRAMS.pob))
        : (this._layout.charm.exePath || path.join(this.state.directory, PROGRAMS.charm))
      const cwd = effectiveTarget === 'pob'
        ? (this._layout.pob.exeDir || path.dirname(executable))
        : this.state.directory
      await this.launch(this.state.directory, { target: effectiveTarget, executable, cwd, layout: this._layout })
      this.patch({ message: effectiveTarget === 'pob' ? '已启动 Path of Building（英文原版）' : '已启动 PoeCharm' })
    })
  }
  async install(mode = 'install', picker, options = {}) {
    return this.run(async signal => {
      if (!['install', 'update'].includes(mode)) throw new Error('不支持的操作')
      const target = mode === 'install' ? normalizeInstallTarget(options) : 'bundle'
      if (!this.state.directory && mode === 'install' && picker) {
        const selected = await picker()
        signal.throwIfAborted()
        if (!selected) return
        await this.configureDirectory(selected)
      }
      const root = this.state.directory
      if (!root) throw new Error('请先选择安装目录')
      await this.recoverIfNeeded()
      await this.detect()

      if (this.state.pob.installKind === 'installed') {
        throw new Error(
          mode === 'update'
            ? '官方安装版请使用 PoB 内置更新，暂不支持用便携版覆盖更新'
            : '当前目录为官方安装版 PoB，请勿使用便携版覆盖；如需中文版请另选空目录'
        )
      }

      let components = []
      let pobPrefix = `${STANDARD_PORTABLE_DIR}/`

      if (mode === 'update') {
        if (!this.state.pob.installed) {
          throw createCodeError('POB_NOT_INSTALLED', this.state.charm.installed ? '请先点击补装 PoB 补齐组件' : '请先点击安装补齐组件')
        }
        if (!this.state.pob.updatable) {
          throw new Error('官方安装版请使用 PoB 内置更新，暂不支持用便携版覆盖更新')
        }
        components = this.state.charm.installed ? ['charm', 'pob'] : ['pob']
        pobPrefix = this.state.pob.relativePrefix ?? `${STANDARD_PORTABLE_DIR}/`
      } else if (target === 'pob') {
        if (this.state.pob.installed) {
          this.patch({ message: 'PoB Portable 已安装，可直接启动' })
          return
        }
        components = ['pob']
        pobPrefix = this.state.charm.installed ? `${STANDARD_PORTABLE_DIR}/` : ''
      } else if (target === 'charm') {
        if (this.state.charm.installed) {
          this.patch({ message: 'PoeCharm 已安装' })
          return
        }
        if (this.state.pob.installed && this.state.pob.relativePrefix === '') {
          throw new Error('当前目录为纯英文 PoB 根目录，如需中文版请另选空目录安装')
        }
        components = ['charm']
        pobPrefix = this.state.pob.relativePrefix ?? `${STANDARD_PORTABLE_DIR}/`
      } else {
        if (this.state.charm.installed && this.state.pob.installed) {
          this.patch({ message: '两个组件已安装，可直接启动' })
          return
        }
        if (!this.state.charm.installed && this.state.pob.installed) {
          if (this.state.pob.relativePrefix === '') {
            this.patch({ message: '英文原版 PoB Portable 已安装，可直接启动或更新' })
            return
          }
          components = ['charm']
          pobPrefix = this.state.pob.relativePrefix ?? `${STANDARD_PORTABLE_DIR}/`
        } else if (this.state.charm.installed && !this.state.pob.installed) {
          components = ['pob']
          pobPrefix = `${STANDARD_PORTABLE_DIR}/`
        } else {
          components = ['charm', 'pob']
          pobPrefix = `${STANDARD_PORTABLE_DIR}/`
        }
      }

      await this.assertStopped()
      this.patch({ phase: 'checking', message: '正在查询官方版本' })
      const releases = []
      for (const component of components) {
        signal.throwIfAborted()
        const release = await this.resolve(component, { signal })
        signal.throwIfAborted()
        if (!this.state[component].installed || !samePobVersion(this.state[component].version, release.version)) {
          releases.push({ component, ...release })
        }
      }
      if (!releases.length) {
        const upToDateMsg = mode === 'update'
          ? (components.length === 1 && components[0] === 'pob' ? 'PoB Portable 已是最新版本' : '两个组件均已是最新版本')
          : '两个组件已安装，可直接启动'
        this.patch({ message: upToDateMsg })
        return
      }
      const base = await safePath(root, MANAGEMENT)
      await fs.mkdir(base, { recursive: true })
      const stage = await fs.mkdtemp(path.join(base, 'stage-'))
      let committed = false
      try {
        const entryMap = new Map()
        const versions = { charm: this.state.charm.version, pob: this.state.pob.version }
        const pobTopDir = pobPrefix ? pobPrefix.split('/')[0].toLowerCase() : ''
        for (const release of releases) {
          const { component } = release
          const label = component === 'charm' ? 'PoeCharm' : 'PoB Portable'
          this.patch({ phase: 'downloading', message: `正在下载 ${label}`, progress: null })
          const archive = path.join(stage, `${component}.zip`)
          let lastUpdate = 0
          const operationId = this.state.operationId
          const reportProgress = progress => {
            if (signal.aborted || this.state.operationId !== operationId) return
            const phase = progress.phase || 'downloading'
            const determinacyChanged = (this.state.progress?.percent == null) !== (progress.percent == null)
            if (this.state.phase !== phase || determinacyChanged || Date.now() - lastUpdate > 150 || progress.percent === 100) {
              lastUpdate = Date.now()
              this.patch({ phase, message: `${label} · ${PHASES[phase]}`, progress })
            }
          }
          await this.fetchArchive(release, archive, progress => {
            reportProgress(progress)
          }, { signal })
          signal.throwIfAborted()
          this.patch({ phase: 'verifying', message: `${label} · 校验`, progress: null })
          const extracted = path.join(stage, component)
          await this.extract(archive, extracted, { signal, onProgress: reportProgress })
          signal.throwIfAborted()
          let source = extracted
          const executable = component === 'charm' ? PROGRAMS.charm : 'Path of Building.exe'
          if (!(await stat(path.join(source, executable)))?.isFile()) {
            const children = await fs.readdir(source, { withFileTypes: true })
            const candidates = []
            for (const child of children) {
              if (child.isDirectory() && (await stat(path.join(source, child.name, executable)))?.isFile()) candidates.push(child.name)
            }
            if (candidates.length !== 1) throw new Error(`${label} 安装包目录结构无效`)
            source = path.join(source, candidates[0])
          }
          const executableHeader = await fs.open(path.join(source, executable), 'r')
          try {
            const bytes = Buffer.alloc(2); await executableHeader.read(bytes, 0, 2, 0)
            if (bytes.toString() !== 'MZ') throw new Error(`${label} 程序校验失败`)
          } finally { await executableHeader.close() }
          for (const file of await listFiles(source, '', signal)) {
            signal.throwIfAborted()
            const topSegment = file.split('/')[0].toLowerCase()
            if (topSegment === MANAGEMENT) continue
            // PoeCharm's archive must not overwrite the separately managed PoB tree.
            if (component === 'charm' && (topSegment === STANDARD_PORTABLE_DIR.toLowerCase() || (pobTopDir && topSegment === pobTopDir))) continue
            const relative = component === 'charm'
              ? joinRelativePrefix('', file)
              : joinRelativePrefix(pobPrefix, file)
            // Seed shipped defaults on a new installation; never replace existing user data.
            if (isUserFile(file) && await stat(await safePath(root, relative))) continue
            entryMap.set(relative.toLowerCase(), { relative, source: path.join(source, file) })
          }
          versions[component] = release.version
        }
        const entries = [...entryMap.values()]
        await writeJson(path.join(stage, 'versions.json'), versions)
        entries.push({ relative: `${MANAGEMENT}/versions.json`, source: path.join(stage, 'versions.json') })
        await this.assertStopped()
        this.patch({ phase: 'installing', message: '正在备份并替换程序文件', progress: null })
        await commitFiles(root, entries, { signal, beforeWrite: this.beforeWrite, beforeCommit: () => this.assertStopped(),
          onRollback: () => this.patch({ phase: 'recovering', cancellable: false, progress: null, message: '正在回滚，请稍候' }),
          onCommitted: () => { committed = true; this.patch({ cancellable: false, stopping: false }) },
          onWarning: error => { this.report(error, 'cleanup'); this.patch({ warning: '更新已提交，管理记录清理失败；重新检测时会重试清理' }) },
          onProgress: (done, total, step = 'write') => {
            if (done === 1 || done % 25 === 0 || done === total) {
              const message = step === 'backup' ? '正在备份旧文件' : '正在替换程序文件'
              const percent = step === 'backup' && done === total ? 100 : Math.min(99, Math.floor(done / total * 100))
              this.patch({ message, progress: { received: done, total, unit: 'files', percent } })
            }
          } })
        try { await this.detect() } catch (error) { this.report(error, 'detect'); this.patch({ warning: '程序已更新，但状态检测失败，请重新检测' }) }
        let doneMessage = `${mode === 'update' ? '更新' : '安装'}完成，可启动 PoeCharm；备份保存在所选目录的 ${MANAGEMENT}/backups`
        if (mode === 'install' && this.state.charm.installed && this.state.pob.installed && components.length === 1 && components[0] === 'pob') {
          doneMessage = `PoB Portable 补装完成，可启动 PoeCharm 或英文原版 PoB；备份保存在所选目录的 ${MANAGEMENT}/backups`
        } else if (!this.state.charm.installed && this.state.pob.installed) {
          doneMessage = `${mode === 'update' ? '更新' : '安装'}完成，可启动 Path of Building（英文原版）；备份保存在所选目录的 ${MANAGEMENT}/backups`
        }
        this.patch({ message: doneMessage })
      } finally {
        // stage is generated beneath the verified management directory, never a caller-provided deletion target.
        if (path.dirname(stage) === base && path.basename(stage).startsWith('stage-')) {
          try { await fs.rm(stage, { recursive: true, force: true }) }
          catch (error) { this.report(error, 'cleanup'); this.patch({ warning: `${committed ? '程序已更新；' : ''}暂存文件清理失败，可稍后重试，安装文件未因此改变` }) }
        }
      }
    }, mode)
  }
}
