/**
 * Purpose: 前台监视器，持续运行 Python 脚本检测系统前台窗口是否为游戏窗口，
 *          并在状态变化时回调主进程以注册或注销游戏快捷键。
 * Inputs: pythonPath/scriptPath/onStateChange/onFailure
 * Outputs: 控制器（stop/getState）
 * Edge cases: 进程异常退出自动重启（最多 3 次、2s 退避，恢复 ready 后重置重启计数）；Python 不可用时直接失败回调
 * Errors: 最终失败通过 onFailure 回调，不抛出异常
 */

import { spawn } from 'node:child_process'
import { stopPythonProcess } from '../python/process.js'
import { createEventLineParser } from '../python/pythonEventProcess.js'

const MAX_RESTARTS = 3
const RESTART_DELAY_MS = 2000

export { createEventLineParser }

export function startForegroundWatcher({
  pythonPath,
  scriptPath,
  onStateChange = () => {},
  onFailure = () => {},
  maxRestarts = MAX_RESTARTS,
  restartDelayMs = RESTART_DELAY_MS
}) {
  if (!pythonPath || !scriptPath) {
    const error = new Error('前台监视器缺少 Python 路径或脚本路径')
    queueMicrotask(() => onFailure(error))
    return {
      stop: async () => {},
      getState: () => ({ state: 'unavailable', game: false })
    }
  }

  let child = null
  let stopping = false
  let restarts = 0
  let restartTimer = null
  let state = { state: 'starting', game: false }

  function getState() {
    return { ...state }
  }

  function handleEvent(payload) {
    if (payload?.event !== 'foreground') return
    // 成功收到前台状态事件表示监视进程恢复健康，重置连续重启计数
    restarts = 0
    const game = Boolean(payload.game)
    const reason = String(payload.reason || '')
    const processName = String(payload.processName || '')
    const rawPid = Number(payload.pid)
    const pid = game && Number.isSafeInteger(rawPid) && rawPid > 0 ? rawPid : 0
    const rawBounds = payload.bounds
    const bounds = rawBounds && ['left', 'top', 'right', 'bottom'].every(key => Number.isFinite(Number(rawBounds[key])))
      ? Object.fromEntries(['left', 'top', 'right', 'bottom'].map(key => [key, Math.round(Number(rawBounds[key]))]))
      : null
    state = { state: 'ready', game, reason, processName }
    const foregroundState = { game, title: String(payload.title || ''), reason, processName }
    if (pid > 0) {
      state.pid = pid
      foregroundState.pid = pid
    }
    if (bounds) {
      state.bounds = bounds
      foregroundState.bounds = bounds
    }
    onStateChange(foregroundState)
  }

  function handleExit(error) {
    if (stopping || !child) return
    child = null
    state = { state: 'exited', game: false, error: error?.message || '前台监视进程退出' }
    if (restarts < maxRestarts) {
      restarts += 1
      restartTimer = setTimeout(spawnChild, restartDelayMs)
      restartTimer.unref?.()
    } else {
      onFailure(state.error)
    }
  }

  function spawnChild() {
    restartTimer = null
    if (stopping) return
    child = spawn(pythonPath, [scriptPath], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    })
    const parser = createEventLineParser(handleEvent)
    child.stdout?.on('data', parser)
    child.stderr?.on('data', (chunk) => {
      const msg = String(chunk || '').trim()
      if (msg) console.warn('[foreground-watcher]', msg.slice(0, 300))
    })
    child.once('error', handleExit)
    child.once('close', handleExit)
  }

  async function stop() {
    if (stopping) return
    stopping = true
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    if (child) {
      const target = child
      child = null
      await stopPythonProcess(target)
    }
  }

  spawnChild()
  return { stop, getState }
}
