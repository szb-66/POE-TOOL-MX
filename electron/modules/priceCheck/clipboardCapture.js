import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import {
  execOperationProcess,
  getElevatedAutomation,
  resolveBundledScriptPath,
  spawnOperationProcess
} from '../elevatedAutomation/index.js'

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const CLIPBOARD_CAPTURE_SENTINEL_PATTERN = /^__poe_price_check_[0-9a-f-]+__$/i

let clipboardCaptureSequence = 0
let activeClipboardCapture = null

export function isClipboardCaptureSentinel(text) {
  return typeof text === 'string' && CLIPBOARD_CAPTURE_SENTINEL_PATTERN.test(text.trim())
}

function mapGuardExitCode(code, message = '') {
  const numericCode = Number(code)
  if (numericCode === 23) {
    return new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', { exitCode: 23 })
  }
  if (numericCode === 24) {
    return new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '游戏以管理员权限运行，请批准管理员授权后再执行查价', { exitCode: 24 })
  }
  return new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `无法向游戏发送复制按键：${message || code || 'unknown'}`, {
    ...(Number.isFinite(numericCode) ? { exitCode: numericCode } : {})
  })
}

export function priceCopyScriptPath() {
  return resolveBundledScriptPath('price_copy_helper.py', {
    isPackaged: Boolean(process.resourcesPath && !process.defaultApp),
    resourcesPath: process.resourcesPath
  })
}

function runWindowsInputScript(pythonPath, action, { scriptPath = priceCopyScriptPath, execFileImpl = execFile } = {}) {
  if (process.platform !== 'win32' || !pythonPath) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境无法向游戏发送复制按键')
  }
  return new Promise((resolve, reject) => {
    execFileImpl(pythonPath, [scriptPath(), action], { windowsHide: true, timeout: 3000 }, (error) => {
      if (!error) return resolve()
      reject(mapGuardExitCode(error.code, error.message))
    })
  })
}

export class WindowsClipboardInputHelper {
  constructor({ spawnImpl = spawn, platform = process.platform, scriptPath = priceCopyScriptPath } = {}) {
    this.spawnImpl = spawnImpl
    this.platform = platform
    this.scriptPath = scriptPath
    this.child = null
    this.pythonPath = ''
    this.buffer = ''
    this.nextId = 1
    this.pending = new Map()
  }

  isRunningFor(pythonPath) {
    return Boolean(this.child && !this.child.killed && this.pythonPath === pythonPath)
  }

  warm(pythonPath) {
    if (this.platform !== 'win32' || !pythonPath) return false
    if (this.isRunningFor(pythonPath)) return true
    this.dispose()
    try {
      const child = this.spawnImpl(pythonPath, ['-u', this.scriptPath(), 'resident'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      })
      this.child = child
      this.pythonPath = pythonPath
      this.buffer = ''
      child.stdout?.on('data', (chunk) => this.handleStdout(chunk))
      const onStop = (reason) => {
        if (this.child === child) {
          this.child = null
          this.pythonPath = ''
          this.buffer = ''
        }
        this.rejectAll(reason instanceof Error ? reason : new Error('复制助手进程已退出'))
      }
      child.stdin?.on?.('error', onStop)
      child.once('error', onStop)
      child.once('close', () => onStop())
      child.unref?.()
      return true
    } catch {
      this.child = null
      this.pythonPath = ''
      return false
    }
  }

  handleStdout(chunk) {
    this.buffer += String(chunk)
    const lines = this.buffer.split(/\r?\n/)
    this.buffer = lines.pop() || ''
    for (const line of lines) {
      if (!line.trim()) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      const entry = this.pending.get(message.id)
      if (!entry) continue
      this.pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.ok) entry.resolve()
      else entry.reject(mapGuardExitCode(message.code, message.message))
    }
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  request(pythonPath, action, { timeoutMs = 2000 } = {}) {
    if (this.platform !== 'win32' || !pythonPath) {
      return Promise.reject(new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境无法向游戏发送复制按键'))
    }
    if (!this.isRunningFor(pythonPath) && !this.warm(pythonPath)) {
      return Promise.reject(new Error('无法启动常驻复制助手'))
    }
    const child = this.child
    if (!child?.stdin || child.stdin.destroyed) {
      this.dispose()
      return Promise.reject(new Error('常驻复制助手输入管道不可用'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.dispose()
        reject(new Error('常驻复制助手响应超时'))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(`${JSON.stringify({ id, action })}\n`)
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        this.dispose()
        reject(error)
      }
    })
  }

  dispose() {
    const child = this.child
    this.child = null
    this.pythonPath = ''
    this.buffer = ''
    this.rejectAll(new Error('复制助手已关闭'))
    if (!child) return
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write('{"action":"quit"}\n')
        child.stdin.end()
      }
    } catch { /* 关闭子进程标准输入流失败时继续强杀子进程 */ }
    try {
      if (!child.killed) child.kill()
    } catch { /* 子进程可能已退出，忽略重复结束错误 */ }
  }
}

const sharedWindowsHelper = new WindowsClipboardInputHelper()
let sharedElevatedHelper = null
let sharedElevatedBroker = null

function isElevationRequiredError(error) {
  return error instanceof ChaosRecipeError && Number(error?.details?.exitCode) === 24
}

function getSharedElevatedHelper(broker) {
  if (!broker) return null
  if (sharedElevatedHelper && sharedElevatedBroker === broker) return sharedElevatedHelper
  sharedElevatedHelper?.dispose()
  sharedElevatedBroker = broker
  sharedElevatedHelper = new WindowsClipboardInputHelper({
    spawnImpl: (pythonPath) => spawnOperationProcess({
      operationId: 'price.copy-item',
      pythonPath,
      scriptPath: priceCopyScriptPath(),
      args: ['resident'],
      stdin: 'pipe',
      resident: true,
      forceElevated: true,
      broker
    })
  })
  return sharedElevatedHelper
}

async function runViaElevatedPriceCopy(pythonPath, mode, { forceElevated = false } = {}) {
  const result = await execOperationProcess({
    operationId: 'price.copy-item',
    pythonPath,
    scriptPath: priceCopyScriptPath(),
    args: [mode],
    timeoutMs: 65_000,
    forceElevated
  })
  if (!result) return null
  if (result.exitCode === 0) return true
  if (Number(result.exitCode) === 24 && !forceElevated) {
    return runViaElevatedPriceCopy(pythonPath, mode, { forceElevated: true })
  }
  throw mapGuardExitCode(result.exitCode, result.stderr)
}

async function requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage) {
  const helper = getSharedElevatedHelper(broker)
  const timeoutMs = broker.hasActiveConnection() ? 3000 : 65_000
  try {
    return await helper.request(pythonPath, action, { timeoutMs })
  } catch (error) {
    if (error instanceof ChaosRecipeError) throw error
    if (['ELEVATION_CANCELLED', 'ELEVATION_BLOCKED_BY_AV', 'ELEVATED_BROKER_CLOSED', 'ELEVATED_RUNTIME_UNAVAILABLE'].includes(error?.code)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, error.message)
    }
    try {
      const handled = await runViaElevatedPriceCopy(pythonPath, action, { forceElevated: true })
      if (handled) return
    } catch (fallbackError) {
      if (fallbackError instanceof ChaosRecipeError) throw fallbackError
      if (fallbackError?.code === 'ELEVATION_CANCELLED' || fallbackError?.code === 'ELEVATION_BLOCKED_BY_AV') {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, fallbackError.message)
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, fallbackError?.message || fallbackMessage)
    }
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, error?.message || fallbackMessage)
  }
}

async function requestWindowsClipboardAction(pythonPath, action, fallbackMessage) {
  if (process.platform !== 'win32' || !pythonPath) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境无法向游戏发送复制按键')
  }
  const broker = getElevatedAutomation()
  if (broker?.hasActiveConnection()) {
    return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage)
  }
  try {
    return await sharedWindowsHelper.request(pythonPath, action)
  } catch (error) {
    if (broker && isElevationRequiredError(error)) {
      return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage)
    }
    if (error instanceof ChaosRecipeError) throw error
    try {
      return await runWindowsInputScript(pythonPath, action)
    } catch (fallbackError) {
      if (broker && isElevationRequiredError(fallbackError)) {
        return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage)
      }
      throw fallbackError
    }
  }
}

export function warmWindowsClipboardHelper(pythonPath) {
  const broker = getElevatedAutomation()
  if (broker?.hasActiveConnection()) {
    return getSharedElevatedHelper(broker).warm(pythonPath)
  }
  return sharedWindowsHelper.warm(pythonPath)
}

export function disposeWindowsClipboardHelper() {
  sharedWindowsHelper.dispose()
  sharedElevatedHelper?.dispose()
  sharedElevatedHelper = null
  sharedElevatedBroker = null
}

export async function assertWindowsGameForeground(pythonPath) {
  return requestWindowsClipboardAction(pythonPath, 'check', '无法检测游戏前景窗口')
}

export async function sendWindowsCopy(pythonPath) {
  return requestWindowsClipboardAction(pythonPath, 'copy', '无法向游戏发送复制按键')
}

export async function captureFreshClipboardText({
  clipboard,
  sendCopy,
  timeoutMs = 800,
  pollMs = 10,
  releaseDelayMs = 0,
  retryCopyAfterMs = 0
}) {
  const previousCapture = activeClipboardCapture
  let previous = ''
  let shouldRestorePrevious = false
  if (previousCapture) {
    previousCapture.canceled = true
    if (previousCapture.shouldRestorePrevious && !isClipboardCaptureSentinel(previousCapture.previous)) {
      previous = previousCapture.previous
      shouldRestorePrevious = true
    }
  } else {
    const rawPrevious = clipboard.readText()
    if (!isClipboardCaptureSentinel(rawPrevious)) {
      previous = rawPrevious
      shouldRestorePrevious = true
    }
  }

  const sentinel = `__poe_price_check_${randomUUID()}__`
  const capture = {
    id: ++clipboardCaptureSequence,
    canceled: false,
    sentinel,
    previous,
    shouldRestorePrevious
  }
  activeClipboardCapture = capture

  const isActive = () => !capture.canceled && activeClipboardCapture === capture
  const assertActive = () => {
    if (!isActive()) throw new DOMException('查询已取消', 'AbortError')
  }
  const restorePreviousIfOwned = (expectedText) => {
    if (!isActive()) return
    const currentText = clipboard.readText()
    const matchesExpected = expectedText === sentinel
      ? (currentText === sentinel || isClipboardCaptureSentinel(currentText))
      : currentText === expectedText
    if (!matchesExpected) return
    if (capture.shouldRestorePrevious && !isClipboardCaptureSentinel(capture.previous)) {
      clipboard.writeText(capture.previous)
    } else if (expectedText === sentinel) {
      clipboard.writeText('')
    }
  }

  clipboard.writeText(sentinel)
  try {
    if (releaseDelayMs > 0) {
      await wait(releaseDelayMs)
      assertActive()
    }
    await sendCopy()
    assertActive()
    const startedAt = Date.now()
    const deadline = startedAt + timeoutMs
    let retried = false
    do {
      assertActive()
      const current = clipboard.readText()
      if (current && current !== sentinel && !isClipboardCaptureSentinel(current)) {
        restorePreviousIfOwned(current)
        return current
      }
      if (!retried && retryCopyAfterMs > 0 && Date.now() - startedAt >= retryCopyAfterMs && Date.now() < deadline) {
        retried = true
        await sendCopy()
        assertActive()
        const afterRetry = clipboard.readText()
        if (afterRetry && afterRetry !== sentinel && !isClipboardCaptureSentinel(afterRetry)) {
          restorePreviousIfOwned(afterRetry)
          return afterRetry
        }
      }
      await wait(pollMs)
    } while (Date.now() < deadline)
    assertActive()
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '没有从游戏捕获到物品，请确认鼠标正悬停在物品上')
  } catch (error) {
    restorePreviousIfOwned(sentinel)
    throw error
  } finally {
    if (activeClipboardCapture === capture) {
      activeClipboardCapture = null
    }
  }
}

export async function capturePoeItemText(options) {
  await options.assertForeground?.()
  return captureFreshClipboardText({
    ...options,
    sendCopy: () => options.sendCopy()
  })
}
