/**
 * 文件职责：按需常驻预热入库 Worker 管理器，模块启用期间复用 Python 进程与空格模型，禁用或退出时立即销毁。
 * 主要入口：BagStashWorkerManager（warmup / startRun / cancelRun / dispose / hasActiveRun / isReady）
 * 关键依赖：node:crypto、./orchestrator.js 的事件流解析器及外部注入的 spawnWorker。
 */

import { randomUUID } from 'node:crypto'
import { createEventLineParser } from './orchestrator.js'

const TERMINAL_STASH_EVENTS = new Set(['stash-completed', 'stash-aborted', 'stash-error'])

export class BagStashWorkerManager {
  constructor({
    spawnWorker,
    readyTimeoutMs = 8000,
    cancelGraceMs = 600,
    onLog = () => {},
    onStderr = () => {}
  } = {}) {
    this._spawnWorker = spawnWorker
    this._readyTimeoutMs = Math.max(500, Number(readyTimeoutMs) || 8000)
    this._cancelGraceMs = Math.max(20, Number(cancelGraceMs) || 600)
    this._onLog = onLog
    this._onStderr = onStderr
    this._child = null
    this._ready = false
    this._warmingPromise = null
    this._activeRun = null
    this._cancelTimer = null
    this._disposed = false
    this._elevated = null
  }

  get pid() {
    return this._child?.pid ?? null
  }

  get isElevated() {
    if (this._child) {
      return Boolean(this._child.isRemoteElevated || this._child.constructor?.name === 'RemoteElevatedChild')
    }
    return this._elevated
  }

  isAlive() {
    return Boolean(this._child && !this._child.killed && this._child.exitCode === null)
  }

  isReady() {
    return this._ready && this.isAlive()
  }

  hasActiveRun() {
    return Boolean(this._activeRun)
  }

  _clearCancelTimer() {
    if (this._cancelTimer) {
      clearTimeout(this._cancelTimer)
      this._cancelTimer = null
    }
  }

  _killChild(child) {
    if (!child || child.killed) return
    try { child.kill('SIGTERM') } catch { /* Worker 进程可能已先一步退出 */ }
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        try { child.kill('SIGKILL') } catch { /* Worker 进程可能已退出 */ }
      }
    }, 1000)
    timer.unref?.()
  }

  _detachChild(child, { code = null, error = null } = {}) {
    if (this._child !== child) return
    this._clearCancelTimer()
    this._child = null
    this._ready = false
    const run = this._activeRun
    this._activeRun = null
    if (run && !run.settled) {
      run.settled = true
      run.onClose?.({
        code,
        unexpected: true,
        error: error ? String(error.message || error) : ''
      })
    }
  }

  async warmup() {
    if (this.isReady()) return { ready: true, pid: this.pid }
    if (this._warmingPromise) return this._warmingPromise
    this._disposed = false

    const pending = new Promise((resolve, reject) => {
      let settled = false
      let child = null
      let stderrTail = ''
      const finish = (err, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err) reject(err)
        else resolve(value)
      }

      const timer = setTimeout(() => {
        if (child) this._killChild(child)
        this._detachChild(child)
        finish(new Error('常驻入库进程预热超时'))
      }, this._readyTimeoutMs)
      timer.unref?.()

      Promise.resolve()
        .then(() => this._spawnWorker())
        .then((spawned) => {
          child = spawned
          if (this._disposed) {
            this._killChild(child)
            finish(new Error('常驻入库进程已停止'))
            return
          }
          this._child = child
          this._ready = false
          this._elevated = Boolean(child?.isRemoteElevated || child?.constructor?.name === 'RemoteElevatedChild')

          const parser = createEventLineParser((event) => {
            if (event.event === 'worker-ready') {
              this._ready = true
              this._elevated = Boolean(child?.isRemoteElevated || child?.constructor?.name === 'RemoteElevatedChild')
              finish(null, { ready: true, pid: child.pid ?? null, modelPreloaded: Boolean(event.modelPreloaded) })
              return
            }
            if (event.event === 'worker-error') {
              const reason = String(event.reason || '常驻入库进程初始化失败')
              finish(new Error(reason))
              return
            }
            const run = this._activeRun
            if (!run) return
            if (event.runId && event.runId !== run.runId) return
            run.onEvent?.(event)
            if (TERMINAL_STASH_EVENTS.has(event.event)) {
              this._clearCancelTimer()
              this._activeRun = null
              if (!run.settled) {
                run.settled = true
                run.onClose?.({ code: 0, unexpected: false, terminal: true })
              }
            }
          }, (line) => this._onLog(line))

          child.stdout?.setEncoding?.('utf8')
          child.stdout?.on('data', parser)
          child.stderr?.setEncoding?.('utf8')
          child.stderr?.on('data', (chunk) => {
            const text = String(chunk || '')
            stderrTail = `${stderrTail}${text}`.slice(-2000)
            this._onStderr(text)
          })
          child.on('error', (err) => {
            this._detachChild(child, { code: 1, error: err })
            finish(err)
          })
          child.on('close', (code) => {
            const detail = stderrTail.trim() || `常驻入库进程退出（退出码 ${code ?? 'unknown'}）`
            this._detachChild(child, { code, error: code === 0 ? null : new Error(detail) })
            finish(new Error(detail))
          })
        })
        .catch((err) => {
          finish(err)
        })
    })

    const wrapped = pending.finally(() => {
      if (this._warmingPromise === wrapped) this._warmingPromise = null
    })
    this._warmingPromise = wrapped
    return wrapped
  }

  async startRun({ config, onEvent = () => {}, onClose = () => {} } = {}) {
    if (this._activeRun) throw new Error('常驻入库进程已有进行中的任务')
    await this.warmup()
    if (!this.isReady() || !this._child?.stdin) {
      throw new Error('常驻入库进程未就绪')
    }
    const runId = randomUUID()
    const run = { runId, onEvent, onClose, settled: false }
    const child = this._child
    this._activeRun = run
    try {
      const line = JSON.stringify({ cmd: 'run-stash', runId, config }) + '\n'
      child.stdin.write(line, (writeError) => {
        if (writeError && this._activeRun === run && this._child === child) {
          this._killChild(child)
          this._detachChild(child, { code: 1, error: writeError })
        }
      })
      return { runId, pid: this.pid }
    } catch (error) {
      this._activeRun = null
      this._killChild(child)
      this._detachChild(child, { code: 1, error })
      throw error
    }
  }

  cancelRun(reason = 'user-stopped') {
    const run = this._activeRun
    if (!run) return false
    const child = this._child
    if (child?.stdin && !child.stdin.destroyed) {
      try {
        child.stdin.write(JSON.stringify({ cmd: 'cancel', runId: run.runId, reason }) + '\n')
      } catch {
        /* stdin 管道已关闭时交由后续超时强杀清理 */
      }
    }
    this._clearCancelTimer()
    this._cancelTimer = setTimeout(() => {
      if (this._activeRun === run && this._child === child) {
        this._killChild(child)
        this._detachChild(child, { code: null })
      }
    }, this._cancelGraceMs)
    this._cancelTimer.unref?.()
    return true
  }

  dispose({ gracefulMs = 0 } = {}) {
    this._disposed = true
    this._clearCancelTimer()
    const child = this._child
    this._child = null
    this._ready = false
    this._elevated = null
    const run = this._activeRun
    this._activeRun = null
    if (run && !run.settled) {
      run.settled = true
      run.onClose?.({ code: 0, unexpected: false, disposed: true })
    }
    if (child) {
      const waitMs = Math.max(0, Number(gracefulMs) || 0)
      try {
        if (child.stdin && !child.stdin.destroyed) {
          if (run) {
            child.stdin.write(JSON.stringify({ cmd: 'cancel', runId: run.runId, reason: 'disposed' }) + '\n')
          }
          child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n')
          child.stdin.end()
        }
      } catch {
        /* 关闭握手失败时交由后续 SIGTERM/SIGKILL 兜底终止 */
      }
      if (waitMs > 0 && child.exitCode === null && !child.killed) {
        // 给持有 Ctrl 的入库子进程留出优雅释放修饰键与退出的窗口，超时后再强杀。
        const timer = setTimeout(() => {
          if (child.exitCode === null && !child.killed) {
            this._killChild(child)
          }
        }, waitMs)
        timer.unref?.()
      } else {
        this._killChild(child)
      }
    }
  }
}
