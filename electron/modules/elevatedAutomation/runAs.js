import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const PIPE_PATTERN = /^\\\\\.\\pipe\\PoECNHelper\.ElevatedAutomation\.[A-Za-z0-9._-]{8,128}$/u
const AV_SPAWN_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM'])
const AV_WIN_ERRORS = new Set([2, 3, 5, 225, 226, 577, 1260])

export const ELEVATION_BLOCKED_BY_AV_MESSAGE =
  '管理员权限请求疑似被杀毒软件拦截，请切回流放助手查看解决方法，或尝试以管理员身份运行流放助手'

export class ElevatedRunAsError extends Error {
  constructor(code, message, details = undefined) {
    super(message)
    this.name = 'ElevatedRunAsError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function absoluteWindowsPath(value, label) {
  if (typeof value !== 'string' || !path.win32.isAbsolute(value) || /[\0\r\n"]/u.test(value)) {
    throw new ElevatedRunAsError('INVALID_RUNAS_PATH', `${label}必须是固定 Windows 绝对路径`)
  }
  return path.win32.normalize(value)
}

function utf8Base64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64')
}

export function createSessionPipeName() {
  return `\\\\.\\pipe\\PoECNHelper.ElevatedAutomation.${randomUUID().replaceAll('-', '')}`
}

export function buildRunAsInvocation({
  pythonPath,
  hostPath,
  launcherPath = null,
  resourceRoot,
  pipeName,
  parentProcessId
} = {}) {
  const python = absoluteWindowsPath(pythonPath, 'Python 路径')
  const host = absoluteWindowsPath(hostPath, 'Host 路径')
  const launcher = absoluteWindowsPath(
    launcherPath || path.win32.join(path.win32.dirname(host), 'launch_elevated_host.py'),
    '提权启动脚本路径'
  )
  const resources = absoluteWindowsPath(resourceRoot, '资源根')
  if (!PIPE_PATTERN.test(pipeName)) throw new ElevatedRunAsError('INVALID_PIPE_NAME', '命名管道名称无效')
  if (!Number.isSafeInteger(parentProcessId) || parentProcessId <= 0 || parentProcessId > 0xffffffff) {
    throw new ElevatedRunAsError('INVALID_PARENT_PROCESS', '父进程标识无效')
  }
  const descriptor = utf8Base64(JSON.stringify({
    schemaVersion: 1,
    pipeName,
    parentProcessId,
    resourceRoot: resources
  }))
  return Object.freeze({
    file: python,
    args: Object.freeze([
      '-I',
      launcher,
      '--python-path',
      python,
      '--host-path',
      host,
      '--descriptor-base64',
      descriptor
    ]),
    options: Object.freeze({
      windowsHide: true,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 1024 * 1024
    })
  })
}

function parseLauncherJson(stdout) {
  const cleaned = String(stdout || '').replace(/\0+/gu, '').trim()
  if (!cleaned) return null
  const lines = cleaned.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index])
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // 忽略非 JSON 杂项日志行，继续向上查找结构化结果
    }
  }
  return null
}

function cancelled(error) {
  const code = Number(error?.code ?? error?.errno)
  const message = `${error?.message || ''}\n${error?.stderr || ''}`
  return code === 1223 || /(?:cancel(?:led|ed)|operation was canceled|用户取消|操作已取消)/iu.test(message)
}

function isTimeoutError(error) {
  return error?.code === 'ETIMEDOUT'
    || (error?.killed === true && error?.signal === 'SIGTERM' && /timed?\s*out/iu.test(String(error?.message || '')))
}

function interpretLauncherPayload(payload) {
  if (payload.ok === true) {
    const processId = Number(payload.processId)
    if (!Number.isSafeInteger(processId) || processId <= 0 || processId > 0xffffffff) {
      throw new ElevatedRunAsError('HOST_PID_UNAVAILABLE', '高权限自动化 Host 未返回有效进程标识')
    }
    return { processId }
  }

  const reason = String(payload.reason || '')
  const winError = Number(payload.winError || 0)

  if (reason === 'USER_CANCELLED' || winError === 1223) {
    throw new ElevatedRunAsError(
      'ELEVATION_CANCELLED',
      '用户取消了管理员授权，无法向管理员权限游戏发送操作；请重新触发并在系统弹窗中点“是”，或右键以管理员身份运行流放助手',
      {
        reason: 'USER_CANCELLED',
        winError: 1223
      }
    )
  }

  if (reason === 'FILE_MISSING') {
    throw new ElevatedRunAsError(
      'ELEVATION_BLOCKED_BY_AV',
      '高权限自动化组件文件缺失，可能已被安全软件隔离，请切回流放助手查看解决方法',
      {
        reason: 'FILE_MISSING',
        missingPath: String(payload.missingPath || '')
      }
    )
  }

  if (reason === 'AV_BLOCKED' || AV_WIN_ERRORS.has(winError)) {
    throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', ELEVATION_BLOCKED_BY_AV_MESSAGE, {
      reason: 'AV_BLOCKED',
      winError
    })
  }

  if (reason === 'PROCESS_KILLED_EARLY') {
    throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', ELEVATION_BLOCKED_BY_AV_MESSAGE, {
      reason: 'PROCESS_KILLED_EARLY',
      winError,
      exitCode: Number(payload.exitCode || 0),
      processId: Number(payload.processId || 0)
    })
  }

  if (reason === 'HOST_PID_UNAVAILABLE') {
    throw new ElevatedRunAsError('HOST_PID_UNAVAILABLE', '高权限自动化 Host 未返回有效进程标识', {
      reason,
      winError
    })
  }

  throw new ElevatedRunAsError('ELEVATION_FAILED', '无法启动高权限自动化 Host', {
    reason: reason || 'SHELL_EXECUTE_FAILED',
    winError
  })
}

export async function launchElevatedHost(invocation, { execFileImpl = execFileAsync } = {}) {
  try {
    const result = await execFileImpl(invocation.file, invocation.args, invocation.options)
    const payload = parseLauncherJson(result?.stdout)
    if (!payload) {
      throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', ELEVATION_BLOCKED_BY_AV_MESSAGE, {
        reason: 'AV_BLOCKED',
        launcherError: 'LAUNCHER_NO_OUTPUT',
        stdout: String(result?.stdout || '').slice(0, 300),
        stderr: String(result?.stderr || '').slice(0, 300)
      })
    }
    return interpretLauncherPayload(payload)
  } catch (error) {
    if (error instanceof ElevatedRunAsError) throw error

    const payloadFromError = parseLauncherJson(error?.stdout)
    if (payloadFromError) {
      return interpretLauncherPayload(payloadFromError)
    }

    if (cancelled(error)) {
      throw new ElevatedRunAsError(
        'ELEVATION_CANCELLED',
        '用户取消了管理员授权，无法向管理员权限游戏发送操作；请重新触发并在系统弹窗中点“是”，或右键以管理员身份运行流放助手',
        {
          reason: 'USER_CANCELLED',
          winError: 1223
        }
      )
    }

    if (isTimeoutError(error)) {
      throw new ElevatedRunAsError('ELEVATION_FAILED', '等待管理员授权超时', {
        reason: 'ELEVATION_TIMEOUT',
        rawMessage: error?.message || ''
      })
    }

    const codeStr = typeof error?.code === 'string' ? error.code : ''
    const numericCode = Number(error?.code ?? error?.errno)
    if (
      AV_SPAWN_ERROR_CODES.has(codeStr)
      || AV_WIN_ERRORS.has(numericCode)
      || error?.killed === true
      || Boolean(error?.signal)
      || (Number.isInteger(error?.code) && error.code !== 0)
    ) {
      const isMissing = codeStr === 'ENOENT'
      throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', ELEVATION_BLOCKED_BY_AV_MESSAGE, {
        reason: isMissing ? 'FILE_MISSING' : 'AV_BLOCKED',
        ...(isMissing ? { missingPath: invocation?.file || '' } : {}),
        errorCode: error?.code ?? null,
        signal: error?.signal ?? null,
        stderr: String(error?.stderr || '').slice(0, 300),
        rawMessage: error?.message || ''
      })
    }

    throw new ElevatedRunAsError('ELEVATION_FAILED', '无法启动高权限自动化 Host', {
      reason: error?.message || '未知错误'
    })
  }
}
