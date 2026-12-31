import fs from 'node:fs'
import { spawn } from 'node:child_process'

const MAX_STDERR_BYTES = 4096
const MAX_STDERR_SUMMARY_LENGTH = 240
const SAFE_SHORT_TOKEN = /^[a-z0-9][a-z0-9._:-]{0,63}$/i
const GAME_RUNNING_PRECONDITION_RE = /^请先(?:完全)?退出流放之路/
const LEGACY_PATCH_REPAIR_PRECONDITION_RE = /^旧汉化补丁(?:缺少可靠恢复依据|记录缺失或损坏)，请先(?:运行游戏目录内的 PackCheck\.exe|使用 Steam 验证游戏文件完整性)/

function safeToken(value) {
  const token = typeof value === 'string' ? value.trim() : ''
  return SAFE_SHORT_TOKEN.test(token) ? token : null
}

/**
 * 将原生汉化组件返回的两类明确用户前置条件提示（游戏/PackCheck 未退出、旧补丁缺少可靠恢复依据需修复）
 * 归类为预期前置码 LOCALIZATION_PRECONDITION；其余所有真实写包/校验/文件异常保持 LOCALIZATION_FAILED。
 */
export function classifyHelperPreconditionError(errorPayload, rawMessage = '') {
  const message = String(rawMessage || errorPayload?.message || '').trim()
  if (!message) return null
  const code = safeToken(errorPayload?.code)
  if (code && code !== 'LOCALIZATION_FAILED') return null
  const reasonCode = safeToken(errorPayload?.reasonCode)
  const errorType = safeToken(errorPayload?.errorType)
  const isUserPreconditionCandidate =
    errorType === 'UserError'
    || reasonCode === 'localization_user_error'
    || reasonCode === 'game_running'
    || reasonCode === 'legacy_patch_repair_required'
  if (!isUserPreconditionCandidate) return null
  if (GAME_RUNNING_PRECONDITION_RE.test(message)) {
    return { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'game_running' }
  }
  if (LEGACY_PATCH_REPAIR_PRECONDITION_RE.test(message)) {
    return { code: 'LOCALIZATION_PRECONDITION', reasonCode: 'legacy_patch_repair_required' }
  }
  return null
}

export function sanitizeHelperStderr(rawText) {
  const text = typeof rawText === 'string' ? rawText : ''
  if (!text.trim()) return ''
  return text
    .replace(/\\\\\?\\UNC\\[^\r\n"'`]+/gi, '[path]')
    .replace(/\\\\\?\\[A-Za-z]:\\[^\r\n"'`]+/gi, '[path]')
    .replace(/\\\\[^\s"'`]+/g, '[path]')
    .replace(/\b[A-Za-z]:[\\/][^\r\n"'`]+/g, '[path]')
    .replace(/(?:^|[\s(:=])\/(?:Users|home|tmp|var|etc|mnt|Volumes)\/[^\s"'`]+/gi, match => `${match[0] === '/' ? '' : match[0]}[path]`)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_STDERR_SUMMARY_LENGTH)
}

export function parseHelperStderrMeta(rawText) {
  const summary = sanitizeHelperStderr(rawText)
  if (!summary) return { summary: '', phase: null, reasonCode: null, errorType: null }
  const phaseMatch = summary.match(/^\[([a-z0-9_-]{1,32})\]/i)
  const reasonMatch = summary.match(/\breasonCode=([a-z0-9._:-]{1,64})\b/i)
  const structuredTypeMatch = summary.match(/^\[[a-z0-9_-]{1,32}\]\s+([A-Za-z][A-Za-z0-9_.]{1,63})\b/)
  const legacyTypeMatch = summary.match(/^([A-Za-z][A-Za-z0-9_.]{1,63}):/)
  return {
    summary,
    phase: safeToken(phaseMatch?.[1]),
    reasonCode: safeToken(reasonMatch?.[1]),
    errorType: safeToken(structuredTypeMatch?.[1] || legacyTypeMatch?.[1])
  }
}

export class LocalizationHelperClient {
  constructor({ executable, spawnImpl = spawn, timeoutMs = 15 * 60 * 1000 } = {}) {
    this.executable = executable
    this.spawnImpl = spawnImpl
    this.timeoutMs = timeoutMs
    this.pending = new Set()
  }
  available() { return Boolean(this.executable && fs.existsSync(this.executable)) }
  async waitForIdle() { await Promise.all(this.pending) }
  async run(operation, input, onProgress = () => {}) {
    if (!this.available()) {
      throw Object.assign(new Error('汉化资源读写组件尚未安装，请先完成组件构建与验证'), {
        code: 'LOCALIZATION_HELPER_UNAVAILABLE',
        reasonCode: 'helper_unavailable',
        phase: safeToken(operation) || 'unknown',
        errorType: 'HelperUnavailable'
      })
    }
    const defaultPhase = safeToken(operation) || 'unknown'
    return new Promise((resolve, reject) => {
      const child = this.spawnImpl(this.executable, [], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
      const closed = new Promise(resolve => child.once('close', resolve))
      this.pending.add(closed)
      void closed.then(() => this.pending.delete(closed))
      let buffer = ''
      let stderrBuffer = ''
      let stderrBytes = 0
      let result = null
      let finished = false
      const attachErrorMeta = (error, extras = {}) => {
        const stderrMeta = parseHelperStderrMeta(stderrBuffer)
        const errorPayload = result?.error && typeof result.error === 'object' ? result.error : null
        const phase = safeToken(extras.phase) || safeToken(errorPayload?.phase) || stderrMeta.phase || defaultPhase
        const reasonCode = safeToken(extras.reasonCode) || safeToken(errorPayload?.reasonCode) || stderrMeta.reasonCode || null
        const errorType = safeToken(extras.errorType) || safeToken(errorPayload?.errorType) || stderrMeta.errorType || null
        return Object.assign(error, {
          ...(extras.code ? { code: extras.code } : {}),
          phase,
          ...(reasonCode ? { reasonCode } : {}),
          ...(errorType ? { errorType } : {}),
          ...(Number.isInteger(extras.exitCode) ? { exitCode: extras.exitCode } : {}),
          ...(stderrMeta.summary ? { stderrSummary: stderrMeta.summary } : {})
        })
      }
      const finish = (error, data) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (error) reject(error); else resolve(data)
      }
      const timer = setTimeout(() => {
        child.kill()
        finish(attachErrorMeta(new Error('汉化资源处理超时，请重试刚才的操作以确认状态'), {
          code: 'LOCALIZATION_HELPER_TIMEOUT',
          reasonCode: 'helper_timeout',
          errorType: 'TimeoutError'
        }))
      }, this.timeoutMs)
      const fail = (error, extras = {}) => { child.kill(); finish(attachErrorMeta(error, extras)) }
      child.on('error', spawnError => finish(attachErrorMeta(new Error('无法启动汉化资源读写组件'), {
        code: 'LOCALIZATION_HELPER_SPAWN_FAILED',
        reasonCode: 'helper_spawn_failed',
        errorType: safeToken(spawnError?.code) || 'SpawnError'
      })))
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        buffer += chunk
        if (buffer.length > 8 * 1024 * 1024) return fail(new Error('汉化组件响应过大'), { code: 'LOCALIZATION_HELPER_PROTOCOL', reasonCode: 'helper_response_too_large' })
        let newline
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (!line) continue
          try {
            const event = JSON.parse(line)
            if (event.protocolVersion !== 1) throw new Error('汉化组件协议版本不兼容')
            if (event.type === 'progress') onProgress({ phase: String(event.phase || ''), completed: Number(event.completed) || 0, total: Number(event.total) || 0 })
            else if (event.type === 'result') { if (result) throw new Error('汉化组件返回重复结果'); result = event }
            else throw new Error('汉化组件返回未知消息')
          } catch (error) { return fail(error, { code: 'LOCALIZATION_HELPER_PROTOCOL', reasonCode: 'helper_protocol_error' }) }
        }
      })
      if (child.stderr) {
        child.stderr.on('data', chunk => {
          if (stderrBytes >= MAX_STDERR_BYTES) return
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
          const remaining = MAX_STDERR_BYTES - stderrBytes
          stderrBuffer += buf.subarray(0, remaining).toString('utf8')
          stderrBytes += Math.min(buf.length, remaining)
        })
      }
      child.on('close', code => {
        const exitCode = Number.isInteger(code) ? code : undefined
        if (buffer.trim()) return finish(attachErrorMeta(new Error('汉化组件响应不完整'), { code: 'LOCALIZATION_HELPER_PROTOCOL', reasonCode: 'helper_incomplete_response', exitCode }))
        if (!result) return finish(attachErrorMeta(new Error('汉化组件未返回完整结果，请重试刚才的操作以确认状态'), { code: 'LOCALIZATION_HELPER_EXIT', reasonCode: 'helper_no_result', exitCode }))
        if (code !== 0 || result.success !== true) {
          const rawMessage = result.error?.message || '汉化资源处理失败'
          const precondition = classifyHelperPreconditionError(result.error, rawMessage)
          return finish(attachErrorMeta(new Error(rawMessage), {
            code: precondition?.code || safeToken(result.error?.code) || 'LOCALIZATION_HELPER_ERROR',
            ...(precondition?.reasonCode ? { reasonCode: precondition.reasonCode } : {}),
            exitCode
          }))
        }
        finish(null, result.data)
      })
      child.stdin.on('error', () => fail(new Error('汉化组件输入通道中断'), { code: 'LOCALIZATION_HELPER_IO', reasonCode: 'helper_stdin_broken' }))
      child.stdin.end(`${JSON.stringify({ ...input, protocolVersion: 1, operation })}\n`)
    })
  }
}
