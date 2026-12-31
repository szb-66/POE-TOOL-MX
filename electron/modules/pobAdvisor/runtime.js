import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { ADVISOR_ERROR_CODES } from '../../../shared/pobAdvisor.js'
import { resolvePobLayout } from '../pobLauncher/layout.js'
import { resolvePythonRuntimeAsync } from '../python/detector.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const IDLE_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_CALL_TIMEOUT_MS = 30_000
const STARTUP_TIMEOUT_MS = 25_000

function unpackAsarPath(targetPath) {
  if (!targetPath) return targetPath
  return targetPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1')
}

export class PobAdvisorError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'PobAdvisorError'
    this.code = code
    this.details = details
  }
}

function formatTreeVersionLabel(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  return text.replace(/_/g, '.')
}

export function classifyHeadlessLuaError(rawError, pobVersion = '') {
  const text = String(rawError || '').trim()
  const outdatedMatch = text.match(/POB_TREE_VERSION_UNSUPPORTED\|([^|\r\n]*)\|([^|\r\n]*)\|([^|\r\n]*)/)
  if (outdatedMatch) {
    const requestedTreeVersion = String(outdatedMatch[1] || '').trim()
    const latestSupportedTreeVersion = String(outdatedMatch[2] || '').trim()
    const detectedPobVersion = String(outdatedMatch[3] || pobVersion || '').trim()
    const versionPart = detectedPobVersion ? `（v${detectedPobVersion.replace(/^v/i, '')}）` : ''
    const supportedPart = latestSupportedTreeVersion ? `，当前仅支持至 ${formatTreeVersionLabel(latestSupportedTreeVersion)}` : ''
    const requestedPart = requestedTreeVersion ? `（${formatTreeVersionLabel(requestedTreeVersion)}）` : ''
    return new PobAdvisorError(
      ADVISOR_ERROR_CODES.POB_VERSION_OUTDATED,
      `当前本地 Path of Building${versionPart}尚未支持该构筑的天赋树版本${requestedPart}${supportedPart}，请先在「角色导出与启动」中更新本地 PoB，或切换为在线计算模式`,
      {
        requestedTreeVersion,
        latestSupportedTreeVersion,
        pobVersion: detectedPobVersion
      }
    )
  }
  const abortedMatch = text.match(/POB_BUILD_LOAD_ABORTED\|([^\r\n]+)/)
  if (abortedMatch) {
    const detail = String(abortedMatch[1] || '').trim()
    return new PobAdvisorError(
      ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      `本地 PoB 无法加载该构筑档案：${detail}`,
      { pobDetail: detail }
    )
  }
  return new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, text || 'PoB 计算失败')
}

export function serializeAdvisorError(error) {
  if (error instanceof PobAdvisorError) {
    return { code: error.code, message: error.message, details: error.details || {} }
  }
  return {
    code: error?.code || ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
    message: error?.message || 'PoB 计算引擎发生未知错误',
    details: error?.details || {}
  }
}

export function resolvePobRuntimeLayout(pobLauncherState, options = undefined) {
  const root = typeof pobLauncherState === 'string'
    ? pobLauncherState.trim()
    : String(pobLauncherState?.directory || '').trim()
  return resolvePobLayout(root, options)
}

export function resolvePobPortableDir(pobLauncherState, options = undefined) {
  const layout = resolvePobRuntimeLayout(pobLauncherState, options)
  return layout.pob.headlessReady ? layout.pob.dataDir : ''
}

export class HeadlessPobRuntime {
  constructor({
    getPobLauncherState,
    resolvePython = null,
    lutCacheDir = '',
    layoutOptions = undefined,
    hostScriptPath = unpackAsarPath(path.join(moduleDir, 'host', 'pob_luajit_host.py')),
    bridgeLuaPath = unpackAsarPath(path.join(moduleDir, 'lua', 'advisor_bridge.lua')),
    idleTimeoutMs = IDLE_TIMEOUT_MS
  }) {
    this.getPobLauncherState = getPobLauncherState
    this.resolvePython = resolvePython
    this.lutCacheDir = String(lutCacheDir || '').trim()
    this.layoutOptions = layoutOptions
    this.hostScriptPath = hostScriptPath
    this.bridgeLuaPath = bridgeLuaPath
    this.idleTimeoutMs = idleTimeoutMs

    this.proc = null
    this.rl = null
    this.activePobDir = ''
    this.activePobRuntimeDir = ''
    this.pobVersion = ''
    this.readyPromise = null
    this.queue = Promise.resolve()
    this.pending = new Map()
    this.requestSeq = 0
    this.idleTimer = null
    this.stderrTail = []
    this.syncedRulePatchFingerprint = ''
  }

  async resolvePythonExecutable() {
    if (typeof this.resolvePython === 'function') {
      return await this.resolvePython()
    }
    const info = await resolvePythonRuntimeAsync([])
    if (!info?.ready || !info?.path) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '未找到可用的内置 Python 运行时，无法启动 PoB 计算引擎')
    }
    return info.path
  }

  async inspectEnvironment() {
    const launcherResult = await this.getPobLauncherState()
    const state = launcherResult?.state || launcherResult || {}
    const layout = resolvePobRuntimeLayout(state, this.layoutOptions)
    const pobDir = layout.pob.headlessReady ? layout.pob.dataDir : ''
    const pobRuntimeDir = layout.pob.headlessReady ? layout.pob.runtimeDir : ''
    let pythonPath = ''
    let pythonOk = false
    try {
      pythonPath = await this.resolvePythonExecutable()
      pythonOk = Boolean(pythonPath)
    } catch {
      pythonOk = false
    }
    return {
      pobInstalled: Boolean(pobDir),
      pobDir,
      pobRuntimeDir,
      pobInstallKind: layout.pob.installKind,
      pobBuildsDirs: layout.pob.buildsDirs,
      charmTranslateDir: layout.charm.translateDir,
      layoutKind: layout.layoutKind,
      pobVersion: this.pobVersion || state?.pob?.version || layout.pob.manifestVersion || '',
      pythonReady: pythonOk,
      ready: Boolean(pobDir && pobRuntimeDir && pythonOk && fs.existsSync(this.hostScriptPath) && fs.existsSync(this.bridgeLuaPath)),
      directory: state?.directory || ''
    }
  }

  touchIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.idleTimeoutMs > 0) {
      this.idleTimer = setTimeout(() => {
        if (this.pending.size === 0) this.dispose()
      }, this.idleTimeoutMs)
      this.idleTimer.unref?.()
    }
  }

  rejectAllPending(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  async ensureStarted() {
    const env = await this.inspectEnvironment()
    if (!env.pobInstalled) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.POB_NOT_INSTALLED,
        '尚未检测到可用的本地 Path of Building，请先在「角色导出与启动」中安装或关联目录'
      )
    }
    if (!env.pythonReady) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '内置运行时不可用，无法启动 PoB 计算引擎')
    }
    const targetRuntimeDir = env.pobRuntimeDir || env.pobDir
    if (
      this.proc &&
      !this.proc.killed &&
      this.activePobDir === env.pobDir &&
      this.activePobRuntimeDir === targetRuntimeDir &&
      this.readyPromise
    ) {
      return await this.readyPromise
    }
    if (this.proc) {
      this.dispose()
    }

    const pythonExe = await this.resolvePythonExecutable()
    this.activePobDir = env.pobDir
    this.activePobRuntimeDir = targetRuntimeDir
    this.stderrTail = []
    this.syncedRulePatchFingerprint = ''

    const resolvedLutCacheDir = this.lutCacheDir || String(process.env.POB_LUT_CACHE_DIR || '').trim()
    const childEnv = { ...process.env }
    if (resolvedLutCacheDir) {
      childEnv.POB_LUT_CACHE_DIR = resolvedLutCacheDir
    }
    const hostArgs = ['-u', this.hostScriptPath, env.pobDir, this.bridgeLuaPath]
    if (targetRuntimeDir && targetRuntimeDir !== env.pobDir) {
      hostArgs.push(targetRuntimeDir)
    }
    const child = spawn(pythonExe, hostArgs, {
      cwd: env.pobDir,
      env: childEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = child

    child.stderr.on('data', chunk => {
      const text = String(chunk || '').trim()
      if (!text) return
      this.stderrTail.push(text)
      if (this.stderrTail.length > 20) this.stderrTail.shift()
    })

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    this.rl = rl

    this.readyPromise = new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.dispose()
        reject(new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_TIMEOUT, 'Headless PoB 引擎启动超时，请重试'))
      }, STARTUP_TIMEOUT_MS)

      const fail = err => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      }

      rl.on('line', line => {
        const trimmed = line.trim()
        if (!trimmed) return
        let msg
        try {
          msg = JSON.parse(trimmed)
        } catch {
          return
        }
        if (msg.event === 'ready') {
          this.pobVersion = msg.pobVersion || ''
          if (!settled) {
            settled = true
            clearTimeout(timer)
            this.touchIdleTimer()
            resolve({ pobVersion: this.pobVersion })
          }
          return
        }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)
          this.pending.delete(msg.id)
          clearTimeout(entry.timer)
          this.touchIdleTimer()
          if (msg.ok) {
            entry.resolve(msg.result)
          } else {
            entry.reject(classifyHeadlessLuaError(msg.error, this.pobVersion))
          }
        }
      })

      child.once('error', error => {
        const wrapped = new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, `PoB 引擎启动失败：${error.message}`)
        fail(wrapped)
        this.rejectAllPending(wrapped)
      })

      child.once('exit', code => {
        const detail = this.stderrTail.slice(-3).join(' | ')
        const wrapped = new PobAdvisorError(
          ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE,
          `PoB 计算进程已退出（code=${code}）${detail ? `：${detail}` : ''}`
        )
        if (this.proc === child) {
          this.proc = null
          this.rl = null
          this.readyPromise = null
          this.syncedRulePatchFingerprint = ''
        }
        fail(wrapped)
        this.rejectAllPending(wrapped)
      })
    })

    return await this.readyPromise
  }

  call(method, params = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, signal } = {}) {
    const run = async () => {
      if (signal?.aborted) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消')
      }
      await this.ensureStarted()
      if (signal?.aborted) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消')
      }
      const id = `req_${++this.requestSeq}`
      return await new Promise((resolve, reject) => {
        const onAbort = () => {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '操作已取消'))
        }
        const timer = setTimeout(() => {
          this.pending.delete(id)
          signal?.removeEventListener('abort', onAbort)
          // Recycle stuck worker so subsequent calls stay healthy
          this.dispose()
          reject(new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_TIMEOUT, `PoB 计算超时（${method}）`))
        }, timeoutMs)

        signal?.addEventListener('abort', onAbort, { once: true })
        this.pending.set(id, {
          timer,
          resolve: value => {
            signal?.removeEventListener('abort', onAbort)
            resolve(value)
          },
          reject: err => {
            signal?.removeEventListener('abort', onAbort)
            reject(err)
          }
        })
        try {
          this.proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
        } catch (error) {
          this.pending.delete(id)
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          this.dispose()
          reject(new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, `无法向 PoB 引擎发送请求：${error.message}`))
        }
      })
    }

    const next = this.queue.then(run, run)
    this.queue = next.catch(() => {})
    return next
  }

  dispose() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.rejectAllPending(new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, 'PoB 计算引擎已关闭'))
    if (this.rl) {
      try { this.rl.close() } catch { /* ignore */ }
      this.rl = null
    }
    if (this.proc) {
      const child = this.proc
      this.proc = null
      this.readyPromise = null
      this.syncedRulePatchFingerprint = ''
      try { child.stdin?.end() } catch { /* ignore */ }
      try { child.kill() } catch { /* ignore */ }
    }
  }
}
