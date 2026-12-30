/**
 * Purpose: 一键聚焦游戏窗口、粘贴发送 /atlaspassives 并实时等待 ClientLogTailer 回读最新明细。
 *
 * 标准三步（严格遵守高权限 UIPI 边界）：
 * 1. 调用 WindowActivationService.activateGame()（已注册 operationId: window.activate-game）聚焦可信游戏窗口；
 * 2. 备份剪贴板并写入 /atlaspassives，调用已注册高权限脚本 price_copy_helper.py chat-paste
 *    （operationId: price.copy-item）严格执行：回车开聊 → Ctrl+V 粘贴 → 回车发送，并留足帧余量；
 * 3. 安全恢复原剪贴板，等待 ClientEventsService 捕获本次发送后的最新 atlas-passives 块后切回助手主窗口。
 */
import { execFile } from 'node:child_process'
import { execOperationProcess, getElevatedAutomation } from '../elevatedAutomation/index.js'
import { priceCopyScriptPath } from '../priceCheck/clipboardCapture.js'
import { WINDOW_ACTIVATION_CODES } from '../window/activation.js'

export const ATLAS_PASSIVES_CHAT_COMMAND = '/atlaspassives'
export const DEFAULT_POST_ACTIVATE_DELAY_MS = 80
export const DEFAULT_POST_PASTE_RESTORE_DELAY_MS = 60
export const DEFAULT_RESPONSE_TIMEOUT_MS = 4500

const CHAT_PASTE_OPERATION_ID = 'price.copy-item'

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function runLocalChatPaste({ pythonPath, scriptPath, execFileImpl = execFile, timeoutMs = 6000 }) {
  return new Promise((resolve) => {
    try {
      execFileImpl(
        pythonPath,
        [scriptPath, 'chat-paste'],
        {
          windowsHide: true,
          timeout: timeoutMs,
          encoding: 'utf8',
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1'
          }
        },
        (error, stdout = '', stderr = '') => {
          if (!error) return resolve({ exitCode: 0, stdout, stderr })
          const exitCode = typeof error.code === 'number' && Number.isInteger(error.code) && error.code !== 0
            ? error.code
            : 1
          resolve({ exitCode, stdout, stderr: stderr || error.message || '' })
        }
      )
    } catch (error) {
      resolve({ exitCode: 1, stdout: '', stderr: error?.message || 'exec failed' })
    }
  })
}

async function defaultExecChatPaste({
  pythonPath,
  broker = getElevatedAutomation(),
  scriptPath = priceCopyScriptPath(),
  execFileImpl = execFile
} = {}) {
  if (!pythonPath) {
    return { ok: false, code: 'PYTHON_UNAVAILABLE', message: '本机自动化运行环境不可用，无法向游戏发送指令' }
  }

  const runViaBroker = async (forceElevated) => {
    try {
      const result = await execOperationProcess({
        operationId: CHAT_PASTE_OPERATION_ID,
        pythonPath,
        scriptPath,
        args: ['chat-paste'],
        timeoutMs: 65_000,
        forceElevated,
        broker
      })
      if (!result) return null
      if (result.exitCode === 0) return { ok: true, channel: 'elevated' }
      if (Number(result.exitCode) === 24 && !forceElevated) {
        return runViaBroker(true)
      }
      if (Number(result.exitCode) === 23) {
        return { ok: false, code: 'GAME_NOT_FOREGROUND', message: '游戏窗口未能保持在前台，已取消发送 /atlaspassives' }
      }
      if (Number(result.exitCode) === 24) {
        return { ok: false, code: 'PRIVILEGE_MISMATCH', message: '游戏以管理员权限运行，请批准管理员授权后再试' }
      }
      return { ok: false, code: 'CHAT_SEND_FAILED', message: `向游戏发送指令失败（退出码 ${result.exitCode}）` }
    } catch (error) {
      if (error?.code === 'ELEVATION_CANCELLED') {
        return {
          ok: false,
          code: 'PRIVILEGE_MISMATCH',
          uacCancelled: true,
          message: '您取消了管理员授权，无法向管理员权限游戏发送指令'
        }
      }
      if (error?.code === 'ELEVATION_BLOCKED_BY_AV') {
        return {
          ok: false,
          code: 'ELEVATION_BLOCKED',
          message: '管理员权限请求疑似被杀毒软件拦截，请以管理员身份运行流放助手或手动复制发送'
        }
      }
      return { ok: false, code: 'CHAT_SEND_FAILED', message: error?.message || '高权限发送指令失败' }
    }
  }

  if (broker?.hasActiveConnection?.()) {
    const elevated = await runViaBroker(false)
    if (elevated) return elevated
  }

  const localResult = await runLocalChatPaste({ pythonPath, scriptPath, execFileImpl })
  if (localResult.exitCode === 0) {
    return { ok: true, channel: 'local' }
  }
  if (localResult.exitCode === 24 && broker) {
    const retried = await runViaBroker(true)
    if (retried) return retried
  }
  if (localResult.exitCode === 23) {
    return { ok: false, code: 'GAME_NOT_FOREGROUND', message: '游戏窗口未能保持在前台，已取消发送 /atlaspassives' }
  }
  if (localResult.exitCode === 24) {
    return { ok: false, code: 'PRIVILEGE_MISMATCH', message: '游戏以管理员权限运行，请以管理员身份运行流放助手或批准管理员授权' }
  }
  return { ok: false, code: 'CHAT_SEND_FAILED', message: `向游戏发送指令失败（退出码 ${localResult.exitCode}）` }
}

function mapActivationErrorCode(code) {
  switch (code) {
    case WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND:
      return 'GAME_NOT_FOUND'
    case WINDOW_ACTIVATION_CODES.SERVER_MISMATCH:
      return 'SERVER_MISMATCH'
    case WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED:
      return 'POE2_UNSUPPORTED'
    case WINDOW_ACTIVATION_CODES.PRIVILEGE_MISMATCH:
      return 'PRIVILEGE_MISMATCH'
    case WINDOW_ACTIVATION_CODES.ELEVATION_BLOCKED:
      return 'ELEVATION_BLOCKED'
    case WINDOW_ACTIVATION_CODES.FOCUS_REFUSED:
      return 'FOCUS_REFUSED'
    case WINDOW_ACTIVATION_CODES.PYTHON_UNAVAILABLE:
      return 'PYTHON_UNAVAILABLE'
    default:
      return 'ACTIVATION_FAILED'
  }
}

export class AtlasPassivesRefreshService {
  constructor({
    windowActivation = null,
    clientEvents = null,
    clipboard = null,
    pythonPathProvider = () => '',
    execChatPaste = defaultExecChatPaste,
    waitImpl = defaultWait,
    postActivateDelayMs = DEFAULT_POST_ACTIVATE_DELAY_MS,
    postPasteRestoreDelayMs = DEFAULT_POST_PASTE_RESTORE_DELAY_MS,
    responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS,
    platform = process.platform,
    now = () => new Date().toISOString()
  } = {}) {
    this.windowActivation = windowActivation
    this.clientEvents = clientEvents
    this.clipboard = clipboard
    this.pythonPathProvider = typeof pythonPathProvider === 'function' ? pythonPathProvider : () => ''
    this.execChatPaste = typeof execChatPaste === 'function' ? execChatPaste : defaultExecChatPaste
    this.waitImpl = typeof waitImpl === 'function' ? waitImpl : defaultWait
    this.postActivateDelayMs = Math.max(0, Number(postActivateDelayMs) || 0)
    this.postPasteRestoreDelayMs = Math.max(0, Number(postPasteRestoreDelayMs) || 0)
    this.responseTimeoutMs = Math.max(200, Number(responseTimeoutMs) || DEFAULT_RESPONSE_TIMEOUT_MS)
    this.platform = platform
    this.now = typeof now === 'function' ? now : () => new Date().toISOString()
    this.inFlightPromise = null
  }

  refreshAtlasPassives() {
    if (this.inFlightPromise) {
      return Promise.resolve({
        ok: false,
        code: 'IN_FLIGHT',
        message: '正在向游戏发送 /atlaspassives，请稍候'
      })
    }
    const task = this._runRefresh().finally(() => {
      if (this.inFlightPromise === task) this.inFlightPromise = null
    })
    this.inFlightPromise = task
    return task
  }

  async _runRefresh() {
    if (this.platform !== 'win32') {
      return {
        ok: false,
        code: 'PLATFORM_UNSUPPORTED',
        fallbackCopy: true,
        message: '当前系统不支持自动向游戏发送指令，请复制 /atlaspassives 到游戏聊天框发送'
      }
    }
    if (!this.windowActivation || typeof this.windowActivation.activateGame !== 'function') {
      return {
        ok: false,
        code: 'WINDOW_ACTIVATION_UNAVAILABLE',
        fallbackCopy: true,
        message: '窗口聚焦服务不可用，请复制 /atlaspassives 到游戏聊天框发送'
      }
    }
    if (!this.clientEvents || typeof this.clientEvents.onEvent !== 'function') {
      return {
        ok: false,
        code: 'CLIENT_EVENTS_UNAVAILABLE',
        message: '日志服务未启用，无法监听 Client.txt 返回结果'
      }
    }
    if (!this.clipboard || typeof this.clipboard.writeText !== 'function') {
      return {
        ok: false,
        code: 'CLIPBOARD_UNAVAILABLE',
        message: '剪贴板服务不可用，无法发送 /atlaspassives'
      }
    }

    // 尽量提前确认日志监听在线（已启动时几乎零耗时）
    if (typeof this.clientEvents.ensureStarted === 'function') {
      await this.clientEvents.ensureStarted().catch(() => null)
    }

    const baselineRevision = typeof this.clientEvents.getAtlasPassivesRevision === 'function'
      ? this.clientEvents.getAtlasPassivesRevision()
      : 0

    let unsubscribe = null
    let timeoutTimer = null
    let resolveSnapshot = null
    let capturedEvent = null
    const snapshotPromise = new Promise((resolve) => {
      resolveSnapshot = resolve
    })

    unsubscribe = this.clientEvents.onEvent((event) => {
      if (event?.type !== 'atlas-passives' || !event.data) return
      const eventRevision = Number(event.revision)
      if (Number.isFinite(eventRevision) && eventRevision <= baselineRevision) return
      if (!capturedEvent) {
        capturedEvent = event
        resolveSnapshot?.(event)
      }
    })

    let activatedGame = false
    let previousClipboard = ''
    let clipboardOwned = false
    const restoreClipboardIfOwned = () => {
      if (!clipboardOwned) return
      clipboardOwned = false
      try {
        const current = typeof this.clipboard.readText === 'function'
          ? this.clipboard.readText()
          : ATLAS_PASSIVES_CHAT_COMMAND
        if (current === ATLAS_PASSIVES_CHAT_COMMAND) {
          this.clipboard.writeText(previousClipboard)
        }
      } catch {
        // 恢复剪贴板异常不影响主流程返回
      }
    }

    try {
      // 第一步：聚焦游戏窗口
      const activation = await this.windowActivation.activateGame({
        source: 'challenges-atlas-passives'
      })
      if (!activation?.success) {
        const mappedCode = mapActivationErrorCode(activation?.code)
        return {
          ok: false,
          code: mappedCode,
          fallbackCopy: mappedCode === 'GAME_NOT_FOUND',
          uacCancelled: Boolean(activation?.uacCancelled),
          message: this.windowActivation.gameFailureMessage?.(activation) || activation?.message || '无法聚焦游戏窗口'
        }
      }
      activatedGame = true

      // 聚焦成功后再次确认日志服务已定位到 Client.txt，避免切窗发指令却无日志监听
      let logStatus = await this.clientEvents.getStatus?.().catch(() => null)
      if (!logStatus?.logPath || !['started', 'resyncing'].includes(logStatus.state)) {
        if (typeof this.clientEvents.ensureStarted === 'function') {
          await this.clientEvents.ensureStarted().catch(() => null)
          logStatus = await this.clientEvents.getStatus?.().catch(() => null)
        }
      }
      if (!logStatus?.logPath || !['started', 'resyncing'].includes(logStatus.state)) {
        return {
          ok: false,
          code: logStatus?.logPath ? 'LOG_NOT_READY' : 'LOG_NOT_FOUND',
          message: logStatus?.logPath
            ? '游戏日志监听尚未就绪（Client.txt 暂不可访问或已停止），请检查日志设置后重试'
            : '未定位到游戏 Client.txt 日志文件，请先在设置中确认日志路径'
        }
      }

      if (this.postActivateDelayMs > 0) {
        await this.waitImpl(this.postActivateDelayMs)
      }

      // 第二步 & 第三步：保护原剪贴板 → 写入 /atlaspassives → 回车开聊 → Ctrl+V 粘贴 → 回车发送
      try {
        previousClipboard = typeof this.clipboard.readText === 'function' ? String(this.clipboard.readText() ?? '') : ''
      } catch {
        previousClipboard = ''
      }
      this.clipboard.writeText(ATLAS_PASSIVES_CHAT_COMMAND)
      clipboardOwned = true

      const pythonPath = String(this.pythonPathProvider() || '').trim()
      const pasteRes = await this.execChatPaste({ pythonPath })

      if (this.postPasteRestoreDelayMs > 0) {
        await this.waitImpl(this.postPasteRestoreDelayMs)
      }
      restoreClipboardIfOwned()

      if (!pasteRes?.ok) {
        return {
          ok: false,
          code: pasteRes?.code || 'CHAT_SEND_FAILED',
          uacCancelled: Boolean(pasteRes?.uacCancelled),
          message: pasteRes?.message || '向游戏聊天框发送 /atlaspassives 失败'
        }
      }

      // 等待 ClientLogTailer 捕获本次发送后的最新 /atlaspassives 块
      const resultEvent = capturedEvent || await Promise.race([
        snapshotPromise,
        new Promise((resolve) => {
          timeoutTimer = setTimeout(() => resolve(null), this.responseTimeoutMs)
          timeoutTimer.unref?.()
        })
      ])

      if (resultEvent?.data) {
        return {
          ok: true,
          data: resultEvent.data,
          revision: Number(resultEvent.revision) || null,
          receivedAt: resultEvent.receivedAt || this.now(),
          refreshedAt: this.now()
        }
      }

      return {
        ok: false,
        code: 'TIMEOUT',
        sent: true,
        message: '已向游戏发送 /atlaspassives，但等待日志返回超时（请确认角色已进入游戏内画面，而非登录或选角界面）'
      }
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      try { unsubscribe?.() } catch { /* ignore */ }
      restoreClipboardIfOwned()
      if (activatedGame && typeof this.windowActivation.activateMain === 'function') {
        await this.windowActivation.activateMain({ source: 'challenges-atlas-passives' }).catch(() => null)
      }
    }
  }
}
