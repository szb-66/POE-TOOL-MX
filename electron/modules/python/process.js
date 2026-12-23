/**
 * Purpose: Python 进程管理模块，负责启动、终止和清理 Python 脚本进程
 * Inputs: 进程 ID、进程对象
 * Outputs: 进程状态、清理结果
 * Preconditions: Python 环境已正确配置
 * Edge cases: 进程不存在时静默处理；跨平台兼容（Windows/Linux/Mac）
 * Errors: 终止失败返回 false，不抛出异常
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { getSharedPythonLogBuffer } from '../system/diagnosticCollectors.js'

const execFileAsync = promisify(execFile)

let currentScriptProcess = null
let currentScriptMode = null
let pythonLogBufferOverride = null
let modifierReleaseHandler = null
const attachedStderrProcesses = new WeakSet()

export function setPythonLogBuffer(buffer) {
  pythonLogBufferOverride = buffer && typeof buffer.push === 'function' ? buffer : null
}

export function setModifierReleaseHandler(handler) {
  modifierReleaseHandler = typeof handler === 'function' ? handler : null
}

export async function releaseStuckModifierKeys({ handler = modifierReleaseHandler } = {}) {
  if (typeof handler !== 'function') return []
  try {
    const released = await handler()
    return Array.isArray(released) ? released : []
  } catch {
    // 兜底释放修饰键失败不应阻断进程停止主流程
    return []
  }
}

export function recordPythonStderr(source, chunk) {
  try {
    const buffer = pythonLogBufferOverride || getSharedPythonLogBuffer()
    buffer?.push?.(source, chunk)
  } catch {
    // 诊断日志记录绝不能影响 Python 进程主流程
  }
}

/**
 * Purpose: 强制终止 Python 进程及其所有子进程
 * Inputs: pid (number) - 进程 ID
 * Outputs: Promise<boolean> - 成功返回 true，失败返回 false
 * Preconditions: pid 必须是有效的正整数进程 ID
 * Edge cases: 进程不存在时返回 true（视为已清理）；跨平台使用不同命令
 * Errors: 命令执行失败返回 false，不抛出异常
 */
export async function killPythonProcessTree(pid) {
  const numericPid = Number(pid)
  if (!Number.isSafeInteger(numericPid) || numericPid <= 0) return false
  const pidText = String(numericPid)

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/F', '/T', '/PID', pidText], {
        windowsHide: true,
        timeout: 10000
      })
      return true
    } catch (error) {
      const detail = `${error?.message || ''}\n${error?.stderr || ''}\n${error?.stdout || ''}`
      // 进程不存在或已终止视为已清理
      if (error?.code === 128 || /not found|没有找到进程/i.test(detail)) {
        return true
      }
      return false
    }
  } else {
    try {
      await execFileAsync('pkill', ['-P', pidText], { timeout: 5000 }).catch(() => {})
      await execFileAsync('kill', ['-9', pidText], { timeout: 5000 })
      return true
    } catch (error) {
      if (error?.code === 1 || /No such process/i.test(`${error?.message || ''}${error?.stderr || ''}`)) {
        return true
      }
      return false
    }
  }
}

/**
 * Purpose: 获取当前正在执行的脚本进程
 * Inputs: 无
 * Outputs: Process 对象或 null
 */
export function getCurrentScriptProcess() {
  return currentScriptProcess
}

function hasProcessExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null
}

function waitForProcessExit(child, timeoutMs) {
  if (hasProcessExited(child)) return Promise.resolve(true)
  return new Promise(resolve => {
    let settled = false
    const finish = (exited) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener?.('exit', onExit)
      child.removeListener?.('close', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(hasProcessExited(child)), Math.max(0, Number(timeoutMs) || 0))
    timer.unref?.()
    child.once?.('exit', onExit)
    child.once?.('close', onExit)
  })
}

export async function stopPythonProcess(child, {
  killTree = killPythonProcessTree,
  gracefulTimeoutMs = 500,
  forceTimeoutMs = 500,
  releaseModifiers = false
} = {}) {
  if (hasProcessExited(child)) return true
  if (child?.isAttachPending) {
    if (typeof child.stop === 'function') {
      try { await child.stop() } catch { /* 挂起代理中止异常交由后续 kill 兜底 */ }
    } else {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
    }
    if (hasProcessExited(child)) return true
  }
  if (child?.isRemoteElevated && typeof child.stop === 'function') {
    try { await child.stop() } catch { /* 远程提权句柄可能已断开，继续走后续进程退出等待与兜底清理 */ }
    if (await waitForProcessExit(child, Math.max(gracefulTimeoutMs, 1500))) return true
  }
  const shouldReleaseLocalModifiers = !child?.isRemoteElevated && (
    releaseModifiers === true || typeof releaseModifiers === 'function'
  )
  const releaseLocalModifiers = async () => {
    if (!shouldReleaseLocalModifiers) return
    const fn = typeof releaseModifiers === 'function' ? releaseModifiers : modifierReleaseHandler
    if (typeof fn === 'function') {
      await releaseStuckModifierKeys({ handler: fn })
    }
  }
  if (child?.pid) {
    try {
      if (await killTree(child.pid)) {
        await releaseLocalModifiers()
        return true
      }
    } catch {
      // 进程树终止失败后继续尝试当前子进程句柄。
    }
  }

  try { child.kill('SIGTERM') } catch { /* 子进程可能已先一步退出 */ }
  if (await waitForProcessExit(child, gracefulTimeoutMs)) {
    await releaseLocalModifiers()
    return true
  }

  try { child.kill('SIGKILL') } catch { /* 子进程可能已先一步退出 */ }
  const exited = await waitForProcessExit(child, forceTimeoutMs)
  if (exited) await releaseLocalModifiers()
  return exited
}

export function getCurrentScriptMode() {
  return currentScriptMode
}

/**
 * Purpose: 设置当前正在执行的脚本进程
 * Inputs: process (Process) - 进程对象
 * Outputs: 无
 */
export function setCurrentScriptProcess(process, mode = null) {
  currentScriptProcess = process
  currentScriptMode = mode === 'items' || mode === 'map' ? mode : null
  if (process && typeof process.stderr?.on === 'function' && !attachedStderrProcesses.has(process)) {
    attachedStderrProcesses.add(process)
    const source = currentScriptMode ? `python-script:${currentScriptMode}` : 'python-script'
    process.stderr.on('data', (chunk) => recordPythonStderr(source, chunk))
  }
}

/**
 * Purpose: 清除当前脚本进程引用
 * Inputs: 无
 * Outputs: 无
 */
export function clearCurrentScriptProcess() {
  currentScriptProcess = null
  currentScriptMode = null
}

/**
 * Purpose: 清理本应用当前跟踪的 Python 进程和资源
 * Inputs: 无
 * Outputs: Promise<void> - 无返回值
 */
export async function cleanup() {
  if (!currentScriptProcess) return

  const target = currentScriptProcess
  const pid = target.pid
  try {
    const stopped = await stopPythonProcess(target, { killTree: killPythonProcessTree, releaseModifiers: true })
    if (!stopped) throw new Error(`无法终止 Python 进程树：${pid}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  } finally {
    clearCurrentScriptProcess()
  }
}
