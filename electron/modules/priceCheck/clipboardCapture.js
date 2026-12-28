import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { sanitizeForegroundDiagnostic } from '../../../shared/foregroundDiagnostic.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import {
  execOperationProcess,
  getElevatedAutomation,
  resolveBundledScriptPath,
  spawnOperationProcess
} from '../elevatedAutomation/index.js'

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

export const DEFAULT_COPY_HOLD_MS = 10
export const RETRY_COPY_HOLD_MS = 16
export { recoverGbkSignedCharMojibake }

const CLIPBOARD_CAPTURE_SENTINEL_PATTERN = /^__poe_price_check_[0-9a-f-]+__$/i

function normalizeCopyHoldMs(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  return Math.max(5, Math.min(100, Math.round(numeric)))
}

let clipboardCaptureSequence = 0
let activeClipboardCapture = null

export function isClipboardCaptureSentinel(text) {
  return typeof text === 'string' && CLIPBOARD_CAPTURE_SENTINEL_PATTERN.test(text.trim())
}

function parseGuardDiagnosticStdout(stdout = '') {
  const lines = String(stdout || '').split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line || !line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object') {
        return {
          foregroundBranch: parsed.foregroundBranch,
          foregroundWindowKind: parsed.foregroundWindowKind
        }
      }
    } catch {
      continue
    }
  }
  return {}
}

function defaultStageForAction(action) {
  return action === 'check' ? 'check' : (action === 'copy' ? 'copy' : 'unknown')
}

function mapGuardExitCode(code, message = '', diagnostic = null) {
  const numericCode = Number(code)
  if (numericCode === 23) {
    const safeDiag = sanitizeForegroundDiagnostic(diagnostic)
    return new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', {
      exitCode: 23,
      ...safeDiag
    })
  }
  if (numericCode === 24) {
    return new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '游戏以管理员权限运行，请批准管理员授权后再执行查价', { exitCode: 24 })
  }
  return new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, `无法向游戏发送复制按键：${message || code || 'unknown'}`, {
    ...(Number.isFinite(numericCode) ? { exitCode: numericCode } : {})
  })
}

function attachForegroundStage(error, stage) {
  if (!error || error?.code !== CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND) return error
  const safeDiag = sanitizeForegroundDiagnostic(error.details, { fallbackStage: stage })
  if (safeDiag.foregroundStage === 'unknown' && stage) {
    safeDiag.foregroundStage = stage
  }
  try {
    error.details = {
      ...(error.details && typeof error.details === 'object' ? error.details : {}),
      exitCode: Number(error?.details?.exitCode) || 23,
      ...safeDiag
    }
  } catch { /* 冻结错误对象不影响抛出 */ }
  return error
}

export function priceCopyScriptPath() {
  return resolveBundledScriptPath('price_copy_helper.py', {
    isPackaged: Boolean(process.resourcesPath && !process.defaultApp),
    resourcesPath: process.resourcesPath
  })
}

function runWindowsInputScript(pythonPath, action, { scriptPath = priceCopyScriptPath, execFileImpl = execFile, holdMs, stage } = {}) {
  if (process.platform !== 'win32' || !pythonPath) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境无法向游戏发送复制按键')
  }
  const normalizedHoldMs = action === 'copy' ? normalizeCopyHoldMs(holdMs) : null
  const args = normalizedHoldMs !== null
    ? [scriptPath(), action, String(normalizedHoldMs)]
    : [scriptPath(), action]
  return new Promise((resolve, reject) => {
    execFileImpl(pythonPath, args, { windowsHide: true, timeout: 3000 }, (error, stdout = '') => {
      if (!error) return resolve()
      const parsed = parseGuardDiagnosticStdout(stdout)
      reject(mapGuardExitCode(error.code, error.message, {
        ...parsed,
        foregroundStage: stage || defaultStageForAction(action),
        copyChannel: 'local-oneshot'
      }))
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
      else {
        entry.reject(mapGuardExitCode(message.code, message.message, {
          foregroundBranch: message.foregroundBranch,
          foregroundStage: entry.stage || defaultStageForAction(entry.action),
          foregroundWindowKind: message.foregroundWindowKind,
          copyChannel: entry.channel
        }))
      }
    }
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  request(pythonPath, action, { timeoutMs = 2000, holdMs, stage, channel } = {}) {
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
    const normalizedHoldMs = action === 'copy' ? normalizeCopyHoldMs(holdMs) : null
    const requestPayload = normalizedHoldMs !== null
      ? { id, action, holdMs: normalizedHoldMs }
      : { id, action }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.dispose()
        reject(new Error('常驻复制助手响应超时'))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        resolve,
        reject,
        timer,
        action,
        stage: stage || defaultStageForAction(action),
        channel: channel || ''
      })
      try {
        child.stdin.write(`${JSON.stringify(requestPayload)}\n`)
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

async function runViaElevatedPriceCopy(pythonPath, mode, { forceElevated = false, holdMs, stage } = {}) {
  const normalizedHoldMs = mode === 'copy' ? normalizeCopyHoldMs(holdMs) : null
  const args = normalizedHoldMs !== null ? [mode, String(normalizedHoldMs)] : [mode]
  const result = await execOperationProcess({
    operationId: 'price.copy-item',
    pythonPath,
    scriptPath: priceCopyScriptPath(),
    args,
    timeoutMs: 65_000,
    forceElevated
  })
  if (!result) return null
  if (result.exitCode === 0) return true
  if (Number(result.exitCode) === 24 && !forceElevated) {
    return runViaElevatedPriceCopy(pythonPath, mode, { forceElevated: true, holdMs, stage })
  }
  const parsed = parseGuardDiagnosticStdout(result.stdout)
  throw mapGuardExitCode(result.exitCode, result.stderr, {
    ...parsed,
    foregroundStage: stage || defaultStageForAction(mode),
    copyChannel: 'elevated-oneshot'
  })
}

async function requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage, { holdMs, stage, onElevationBlocked = null } = {}) {
  const helper = getSharedElevatedHelper(broker)
  const timeoutMs = broker.hasActiveConnection() ? 3000 : 65_000
  const effectiveStage = stage || defaultStageForAction(action)
  try {
    await helper.request(pythonPath, action, { timeoutMs, holdMs, stage: effectiveStage, channel: 'elevated-resident' })
    return { channel: 'elevated-resident' }
  } catch (error) {
    if (error instanceof ChaosRecipeError) {
      if (isElevationRequiredError(error)) {
        try { onElevationBlocked?.('uipi_denied') } catch { /* ignore telemetry failure */ }
      }
      throw error
    }
    if (['ELEVATION_CANCELLED', 'ELEVATION_BLOCKED_BY_AV', 'ELEVATED_BROKER_CLOSED', 'ELEVATED_RUNTIME_UNAVAILABLE'].includes(error?.code)) {
      if (error.code !== 'ELEVATION_CANCELLED') {
        try { onElevationBlocked?.(error.code) } catch { /* ignore telemetry failure */ }
      }
      const preservedCode = error.code === 'ELEVATION_BLOCKED_BY_AV'
        ? 'ELEVATION_BLOCKED_BY_AV'
        : CHAOS_ERROR_CODES.INVALID_REQUEST
      throw new ChaosRecipeError(preservedCode, error.message, { originalCode: error.code })
    }
    try {
      const handled = await runViaElevatedPriceCopy(pythonPath, action, { forceElevated: true, holdMs, stage: effectiveStage })
      if (handled) return { channel: 'elevated-oneshot' }
    } catch (fallbackError) {
      if (fallbackError instanceof ChaosRecipeError) {
        if (isElevationRequiredError(fallbackError)) {
          try { onElevationBlocked?.('uipi_denied') } catch { /* ignore telemetry failure */ }
        }
        throw fallbackError
      }
      if (fallbackError?.code === 'ELEVATION_CANCELLED' || fallbackError?.code === 'ELEVATION_BLOCKED_BY_AV') {
        if (fallbackError.code !== 'ELEVATION_CANCELLED') {
          try { onElevationBlocked?.(fallbackError.code) } catch { /* ignore telemetry failure */ }
        }
        const preservedCode = fallbackError.code === 'ELEVATION_BLOCKED_BY_AV'
          ? 'ELEVATION_BLOCKED_BY_AV'
          : CHAOS_ERROR_CODES.INVALID_REQUEST
        throw new ChaosRecipeError(preservedCode, fallbackError.message, { originalCode: fallbackError.code })
      }
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, fallbackError?.message || fallbackMessage)
    }
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, error?.message || fallbackMessage)
  }
}

async function requestWindowsClipboardAction(pythonPath, action, fallbackMessage, options = {}) {
  if (process.platform !== 'win32' || !pythonPath) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境无法向游戏发送复制按键')
  }
  const effectiveStage = options?.stage || defaultStageForAction(action)
  const onElevationBlocked = typeof options?.onElevationBlocked === 'function' ? options.onElevationBlocked : null
  const broker = getElevatedAutomation()
  if (broker?.hasActiveConnection()) {
    return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage, { ...options, stage: effectiveStage, onElevationBlocked })
  }
  try {
    await sharedWindowsHelper.request(pythonPath, action, {
      holdMs: options?.holdMs,
      stage: effectiveStage,
      channel: 'local-resident'
    })
    return { channel: 'local-resident' }
  } catch (error) {
    if (isElevationRequiredError(error)) {
      if (broker) {
        return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage, { ...options, stage: effectiveStage, onElevationBlocked })
      }
      try { onElevationBlocked?.('uipi_denied') } catch { /* ignore telemetry failure */ }
    }
    if (error instanceof ChaosRecipeError) throw error
    try {
      await runWindowsInputScript(pythonPath, action, { holdMs: options?.holdMs, stage: effectiveStage })
      return { channel: 'local-oneshot' }
    } catch (fallbackError) {
      if (isElevationRequiredError(fallbackError)) {
        if (broker) {
          return requestElevatedClipboardAction(broker, pythonPath, action, fallbackMessage, { ...options, stage: effectiveStage, onElevationBlocked })
        }
        try { onElevationBlocked?.('uipi_denied') } catch { /* ignore telemetry failure */ }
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

export async function sendWindowsCopy(pythonPath, options = {}) {
  return requestWindowsClipboardAction(pythonPath, 'copy', '无法向游戏发送复制按键', options)
}

export async function diagnoseWindowsClipboardEmpty(pythonPath) {
  if (process.platform !== 'win32' || !pythonPath) return null
  try {
    await requestWindowsClipboardAction(pythonPath, 'check', '无法检测游戏前景窗口', { stage: 'empty_diagnose' })
    return {
      emptyCause: 'item_not_hovered',
      foregroundWindowKind: 'game',
      foregroundBranch: 'matched',
      privilegeMismatch: false
    }
  } catch (error) {
    if (isElevationRequiredError(error) || error?.code === 'ELEVATION_BLOCKED_BY_AV' || error?.details?.originalCode === 'ELEVATION_CANCELLED') {
      return {
        emptyCause: 'privilege_mismatch',
        foregroundWindowKind: 'game',
        foregroundBranch: 'elevation_required',
        privilegeMismatch: true
      }
    }
    if (error?.code === CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND || Number(error?.details?.exitCode) === 23) {
      const safeDiag = sanitizeForegroundDiagnostic(error?.details, { fallbackStage: 'empty_diagnose' })
      const isHelperOverlay = safeDiag.foregroundWindowKind === 'helper_overlay'
      return {
        emptyCause: isHelperOverlay ? 'helper_overlay_focused' : 'game_focus_lost',
        foregroundWindowKind: safeDiag.foregroundWindowKind,
        foregroundBranch: safeDiag.foregroundBranch,
        privilegeMismatch: false
      }
    }
    return null
  }
}

function buildClipboardEmptyAttribution(diagnosis) {
  if (!diagnosis || typeof diagnosis !== 'object') {
    return {
      message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
      details: {}
    }
  }
  const emptyCause = String(diagnosis.emptyCause || '').trim()
  const details = {}
  if (emptyCause) details.emptyCause = emptyCause
  if (diagnosis.foregroundWindowKind) details.foregroundWindowKind = diagnosis.foregroundWindowKind
  if (diagnosis.foregroundBranch) details.foregroundBranch = diagnosis.foregroundBranch
  if (diagnosis.privilegeMismatch === true) details.privilegeMismatch = true

  if (emptyCause === 'privilege_mismatch') {
    return {
      message: '未捕获到物品：检测到游戏以管理员权限运行而助手未提权，复制按键被系统拦截，请批准管理员授权或以管理员身份运行流放助手',
      details
    }
  }
  if (emptyCause === 'helper_overlay_focused') {
    return {
      message: '未捕获到物品：查价或助手悬浮窗当前占用了焦点，请关闭浮窗切回游戏后将鼠标悬停在物品上重试',
      details
    }
  }
  if (emptyCause === 'game_focus_lost') {
    return {
      message: '未捕获到物品：检测到游戏窗口已失去焦点（当前前台非游戏窗口），请切回游戏并将鼠标悬停在物品上重试',
      details
    }
  }
  return {
    message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
    details
  }
}

function normalizeRetryDelaysMs({ retryCopyDelaysMs, retryCopyAfterMs, timeoutMs }) {
  if (Array.isArray(retryCopyDelaysMs) && retryCopyDelaysMs.length > 0) {
    return [...new Set(
      retryCopyDelaysMs
        .map((value) => Math.round(Number(value)))
        .filter((value) => Number.isFinite(value) && value > 0 && value < timeoutMs)
    )].sort((a, b) => a - b)
  }
  if (retryCopyAfterMs > 0 && retryCopyAfterMs < timeoutMs) {
    return [Math.round(retryCopyAfterMs)]
  }
  return []
}

function readCopyChannel(result) {
  const value = typeof result === 'string' ? result : result?.channel
  if (['local-resident', 'local-oneshot', 'elevated-resident', 'elevated-oneshot'].includes(value)) {
    return value
  }
  return ''
}

export async function captureFreshClipboardText({
  clipboard,
  sendCopy,
  diagnoseEmpty = null,
  timeoutMs = 800,
  pollMs = 10,
  releaseDelayMs = 0,
  retryCopyAfterMs = 0,
  retryCopyDelaysMs = null,
  copyHoldMs = DEFAULT_COPY_HOLD_MS,
  retryCopyHoldMs = RETRY_COPY_HOLD_MS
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
    let firstCopyResult
    try {
      firstCopyResult = await sendCopy({ attempt: 1, retry: false, holdMs: copyHoldMs })
    } catch (error) {
      throw attachForegroundStage(error, 'copy')
    }
    assertActive()
    let copyChannel = readCopyChannel(firstCopyResult)
    const startedAt = Date.now()
    const deadline = startedAt + timeoutMs
    const retryDelays = normalizeRetryDelaysMs({ retryCopyDelaysMs, retryCopyAfterMs, timeoutMs })
    let retryCount = 0
    const performRetryCopy = async () => {
      retryCount += 1
      const effectiveRetryHoldMs = retryCount >= 2 ? Math.max(retryCopyHoldMs, 24) : retryCopyHoldMs
      let retryCopyResult
      try {
        retryCopyResult = await sendCopy({
          attempt: retryCount + 1,
          retry: true,
          holdMs: effectiveRetryHoldMs
        })
      } catch (error) {
        throw attachForegroundStage(error, 'copy_retry')
      }
      assertActive()
      const retryChannel = readCopyChannel(retryCopyResult)
      if (retryChannel) copyChannel = retryChannel
      const afterRetry = clipboard.readText()
      if (afterRetry && afterRetry !== sentinel && !isClipboardCaptureSentinel(afterRetry)) {
        restorePreviousIfOwned(afterRetry)
        return recoverGbkSignedCharMojibake(afterRetry)
      }
      return null
    }
    do {
      assertActive()
      const current = clipboard.readText()
      if (current && current !== sentinel && !isClipboardCaptureSentinel(current)) {
        restorePreviousIfOwned(current)
        return recoverGbkSignedCharMojibake(current)
      }
      if (retryCount < retryDelays.length && Date.now() - startedAt >= retryDelays[retryCount]) {
        const retryText = await performRetryCopy()
        if (retryText !== null) return retryText
      }
      await wait(pollMs)
    } while (Date.now() < deadline)
    assertActive()
    let finalText = clipboard.readText()
    if (finalText && finalText !== sentinel && !isClipboardCaptureSentinel(finalText)) {
      restorePreviousIfOwned(finalText)
      return recoverGbkSignedCharMojibake(finalText)
    }
    // 防止单次事件循环抖动导致尚未补发重试即直接越过 deadline 丢掉兜底重试机会
    if (retryCount === 0 && retryDelays.length > 0) {
      const retryText = await performRetryCopy()
      if (retryText !== null) return retryText
      const graceMs = Math.min(Math.max(pollMs * 2, 20), Math.max(20, timeoutMs - retryDelays[0]))
      const graceDeadline = Date.now() + graceMs
      while (Date.now() < graceDeadline) {
        await wait(pollMs)
        assertActive()
        finalText = clipboard.readText()
        if (finalText && finalText !== sentinel && !isClipboardCaptureSentinel(finalText)) {
          restorePreviousIfOwned(finalText)
          return recoverGbkSignedCharMojibake(finalText)
        }
      }
    }
    const clipboardState = (finalText === sentinel || isClipboardCaptureSentinel(finalText)) ? 'sentinel' : 'empty'
    let diagnosis = null
    if (typeof diagnoseEmpty === 'function') {
      try {
        diagnosis = await diagnoseEmpty()
      } catch {
        diagnosis = null
      }
      assertActive()
    }
    const attribution = buildClipboardEmptyAttribution(diagnosis)
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY,
      attribution.message,
      {
        elapsedMs: Math.max(0, Date.now() - startedAt),
        timeoutMs,
        retryCount,
        clipboardState,
        ...(copyChannel ? { copyChannel } : {}),
        ...attribution.details
      }
    )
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
  try {
    await options.assertForeground?.()
  } catch (error) {
    throw attachForegroundStage(error, 'check')
  }
  return captureFreshClipboardText({
    ...options,
    sendCopy: (meta) => options.sendCopy(meta)
  })
}
