import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectPythonPath } from '../python/detector.js'
import { withDefaultNativeThreadEnv } from '../python/launcher.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))

export const PROCESS_PROBE_TIMEOUT_MS = 10000
const messages = {
  timeout: '游戏进程查询超时（10 秒），请稍后重新开始',
  spawn: '无法启动进程探测程序查询游戏进程，请检查系统环境后重试',
  execution: '游戏进程查询命令执行失败，请稍后重新开始',
  parse: '游戏进程查询结果无法解析，请稍后重新开始',
  unknown: '游戏进程探测暂不可用，请稍后重新开始'
}

export class ProcessProbeError extends Error {
  constructor(code = 'unknown', { elapsedMs = 0, exitCode = null, signal = null } = {}) {
    super(messages[code] || messages.unknown)
    this.name = 'ProcessProbeError'
    this.code = code
    this.elapsedMs = elapsedMs
    this.exitCode = exitCode
    this.signal = signal
  }
}

function isVirtualAsarPath(targetPath) {
  const normalized = String(targetPath || '').replaceAll('\\', '/')
  if (!normalized) return false
  return /(?:^|\/)[^/]+\.asar(?:\/|$)/i.test(normalized) && !/\.asar\.unpacked(?:\/|$)/i.test(normalized)
}

function isRealFilesystemFile(candidate, { existsSync = fs.existsSync, statSync = fs.statSync } = {}) {
  if (!candidate || isVirtualAsarPath(candidate)) return false
  try {
    return Boolean(existsSync(candidate) && statSync(candidate).isFile())
  } catch {
    return false
  }
}

export function resolveClientProcessProbeScriptPath(
  appLike = null,
  {
    resourcesPath = process.resourcesPath,
    existsSync = fs.existsSync,
    statSync = fs.statSync
  } = {}
) {
  const candidates = []
  if (typeof resourcesPath === 'string' && resourcesPath) {
    candidates.push(path.join(resourcesPath, 'client_process_probe.py'))
    candidates.push(path.join(resourcesPath, 'app.asar.unpacked', 'src', 'assets', 'scripts', 'client_process_probe.py'))
  }
  candidates.push(path.resolve(moduleDir, '../../../src/assets/scripts/client_process_probe.py'))
  if (typeof appLike?.getAppPath === 'function') {
    candidates.push(path.join(appLike.getAppPath(), 'src/assets/scripts/client_process_probe.py'))
  }
  const found = candidates.find(candidate => isRealFilesystemFile(candidate, { existsSync, statSync }))
  if (found) return found
  return candidates.find(candidate => !isVirtualAsarPath(candidate)) || ''
}

function parseSessionsPayload(value) {
  const entries = Array.isArray(value) ? value : [value]
  if (entries.some(item => !Number.isInteger(item?.id) || item.id <= 0)) throw new Error('invalid sessions')
  return entries.map(item => {
    const session = {
      id: item.id,
      startedAt: Number.isFinite(Date.parse(item.startedAt)) ? item.startedAt : null
    }
    if (Object.prototype.hasOwnProperty.call(item, 'executablePath')) {
      const rawPath = typeof item.executablePath === 'string' ? item.executablePath.trim() : ''
      session.executablePath = rawPath || null
    }
    return session
  })
}

function parseExecutablePathPayload(value) {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object') {
    if (value.executablePath === null || value.executablePath === undefined) return ''
    if (typeof value.executablePath === 'string') return value.executablePath.trim()
  }
  throw new Error('invalid executablePath')
}

function parseExistsPayload(value) {
  if (typeof value?.exists !== 'boolean') throw new Error('invalid presence')
  return value.exists
}

function probeEnv() {
  return {
    ...withDefaultNativeThreadEnv(process.env),
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  }
}

function resolveExecutable(pythonPath, hasCustomExecFile) {
  const direct = String(pythonPath || '').trim()
  if (direct) return direct
  try {
    const detected = detectPythonPath?.()
    if (detected) return detected
  } catch {
    // 探测失败交由下方统一处理
  }
  return hasCustomExecFile ? 'python' : ''
}

function queryJson(executable, args, execFileImpl, parse, { timeoutMs = PROCESS_PROBE_TIMEOUT_MS } = {}) {
  const started = performance.now()
  const effectiveTimeout = Math.max(1000, Number(timeoutMs) || PROCESS_PROBE_TIMEOUT_MS)
  return new Promise((resolve, reject) => {
    const fail = (code, error) => reject(new ProcessProbeError(code, {
      elapsedMs: Math.round(performance.now() - started),
      exitCode: error?.code ?? null,
      signal: error?.signal ?? null
    }))
    if (!executable) {
      fail('spawn', { code: 'ENOENT', syscall: 'spawn python' })
      return
    }
    try {
      execFileImpl(executable, args, { windowsHide: true, timeout: effectiveTimeout, env: probeEnv() }, (error, output) => {
        if (error) {
          return fail(
            error.killed ? 'timeout' : typeof error.code === 'string' && error.syscall?.startsWith('spawn') ? 'spawn' : 'execution',
            error
          )
        }
        try {
          resolve(parse(JSON.parse(String(output))))
        } catch {
          fail('parse')
        }
      })
    } catch (error) {
      fail('spawn', error)
    }
  })
}

/**
 * 常驻轻量 Win32 进程探测客户端：
 * 复用单个纯标准库 Python 子进程，经 stdin/stdout NDJSON 执行 CreateToolhelp32Snapshot 查询，
 * 彻底消除周期性冷启动子进程（零 PowerShell / 零 .NET CLR 启动）。
 */
export function createClientProcessProbeClient({
  platform = process.platform,
  getPythonPath = null,
  pythonPath = '',
  scriptPath = '',
  spawnImpl = spawn,
  timeoutMs = PROCESS_PROBE_TIMEOUT_MS
} = {}) {
  let child = null
  let stdoutBuffer = ''
  let closed = false
  let requestSeq = 0
  let queue = Promise.resolve()
  let activeRequest = null
  let spawnCount = 0

  function resolveRuntime() {
    const exe = String((typeof getPythonPath === 'function' ? getPythonPath() : pythonPath) || '').trim()
      || resolveExecutable('', false)
    const script = String(scriptPath || '').trim() || resolveClientProcessProbeScriptPath()
    return { exe, script }
  }

  function teardownChild(reasonError = null) {
    const running = child
    child = null
    stdoutBuffer = ''
    if (running) {
      try { running.stdin?.destroy?.() } catch {}
      try { running.kill?.() } catch {}
    }
    if (activeRequest && reasonError) {
      const pending = activeRequest
      activeRequest = null
      clearTimeout(pending.timer)
      pending.reject(reasonError)
    }
  }

  function handleStdoutChunk(chunk) {
    stdoutBuffer += String(chunk || '')
    const lines = stdoutBuffer.split(/\r?\n/)
    stdoutBuffer = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || !activeRequest) continue
      const pending = activeRequest
      let message
      try {
        message = JSON.parse(line)
      } catch {
        activeRequest = null
        clearTimeout(pending.timer)
        pending.reject(new ProcessProbeError('parse', { elapsedMs: Math.round(performance.now() - pending.started) }))
        continue
      }
      if (message?.id !== pending.id) continue
      activeRequest = null
      clearTimeout(pending.timer)
      if (message.ok === true) {
        pending.resolve(message.data)
      } else {
        pending.reject(new ProcessProbeError('execution', { elapsedMs: Math.round(performance.now() - pending.started) }))
      }
    }
  }

  function ensureWorker(startedAt) {
    if (child && child.exitCode === null && child.signalCode === null && !child.killed) {
      return child
    }
    const { exe, script } = resolveRuntime()
    if (!exe || !script) {
      throw new ProcessProbeError('spawn', {
        elapsedMs: Math.round(performance.now() - startedAt),
        exitCode: 'ENOENT'
      })
    }
    let spawned
    try {
      spawned = spawnImpl(exe, [script, '--mode', 'worker', '--parent-pid', String(process.pid)], {
        shell: false,
        windowsHide: true,
        env: probeEnv(),
        stdio: ['pipe', 'pipe', 'ignore']
      })
    } catch (error) {
      throw new ProcessProbeError('spawn', {
        elapsedMs: Math.round(performance.now() - startedAt),
        exitCode: error?.code ?? null,
        signal: error?.signal ?? null
      })
    }
    spawnCount += 1
    child = spawned
    stdoutBuffer = ''
    spawned.stdin?.on?.('error', () => {})
    spawned.stdout?.setEncoding?.('utf8')
    spawned.stdout?.on?.('data', chunk => {
      if (child !== spawned) return
      handleStdoutChunk(chunk)
    })
    spawned.once?.('error', error => {
      if (child !== spawned) return
      const errCode = typeof error?.code === 'string' && error?.syscall?.startsWith('spawn') ? 'spawn' : 'execution'
      teardownChild(new ProcessProbeError(errCode, {
        elapsedMs: activeRequest ? Math.round(performance.now() - activeRequest.started) : 0,
        exitCode: error?.code ?? null,
        signal: error?.signal ?? null
      }))
    })
    spawned.once?.('exit', (code, signal) => {
      if (child !== spawned) return
      teardownChild(new ProcessProbeError('execution', {
        elapsedMs: activeRequest ? Math.round(performance.now() - activeRequest.started) : 0,
        exitCode: code ?? null,
        signal: signal ?? null
      }))
    })
    return spawned
  }

  function sendCommand(payload, parse) {
    if (platform !== 'win32') return Promise.resolve(null)
    if (closed) {
      return Promise.reject(new ProcessProbeError('unknown'))
    }
    const run = () => new Promise((resolve, reject) => {
      const started = performance.now()
      let worker
      try {
        worker = ensureWorker(started)
      } catch (error) {
        reject(error)
        return
      }
      const id = ++requestSeq
      const effectiveTimeout = Math.max(50, Number(timeoutMs) || PROCESS_PROBE_TIMEOUT_MS)
      const timer = setTimeout(() => {
        if (activeRequest?.id !== id) return
        teardownChild(new ProcessProbeError('timeout', {
          elapsedMs: Math.round(performance.now() - started),
          signal: 'SIGTERM'
        }))
      }, effectiveTimeout)
      timer.unref?.()
      activeRequest = {
        id,
        started,
        timer,
        resolve: data => {
          try {
            resolve(parse(data))
          } catch {
            reject(new ProcessProbeError('parse', { elapsedMs: Math.round(performance.now() - started) }))
          }
        },
        reject
      }
      try {
        worker.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, writeErr => {
          if (!writeErr) return
          if (activeRequest?.id !== id) return
          teardownChild(new ProcessProbeError('execution', {
            elapsedMs: Math.round(performance.now() - started),
            exitCode: writeErr?.code ?? null
          }))
        })
      } catch (writeErr) {
        if (activeRequest?.id === id) {
          teardownChild(new ProcessProbeError('execution', {
            elapsedMs: Math.round(performance.now() - started),
            exitCode: writeErr?.code ?? null
          }))
        }
      }
    })

    const chained = queue.then(run, run)
    queue = chained.catch(() => {})
    return chained
  }

  return {
    detectSessions: (processNames = null) => {
      const names = Array.isArray(processNames) && processNames.length > 0 ? processNames : null
      return sendCommand(
        names ? { cmd: 'sessions', processNames: names } : { cmd: 'sessions' },
        parseSessionsPayload
      )
    },
    detectExecutablePath: (processNames = null) => {
      const names = Array.isArray(processNames) && processNames.length > 0 ? processNames : null
      return sendCommand(
        names ? { cmd: 'executable-path', processNames: names } : { cmd: 'executable-path' },
        parseExecutablePathPayload
      )
    },
    detectExists: (processId) => {
      if (platform !== 'win32' || !Number.isInteger(processId) || processId <= 0) return Promise.resolve(null)
      return sendCommand({ cmd: 'exists', pid: processId }, parseExistsPayload)
    },
    releaseModifiers: ({ allowOneShotFallback = true, execFileImpl = execFile } = {}) => {
      if (platform !== 'win32') return Promise.resolve([])
      // 若常驻探测 worker 已在线则零成本复用管道；若未启动（例如用户关闭了 ClientEventsService），
      // 走短生命周期单次命令并在完成后立即退出，绝不因此将常驻探针拉起驻留后台。
      const workerAlive = Boolean(child && child.exitCode === null && child.signalCode === null && !child.killed)
      if (workerAlive && !closed) {
        return sendCommand({ cmd: 'release-modifiers' }, data => (
          Array.isArray(data?.released) ? data.released : []
        ))
      }
      if (!allowOneShotFallback) return Promise.resolve([])
      const { exe, script } = resolveRuntime()
      if (!exe || !script) return Promise.resolve([])
      return new Promise(resolve => {
        try {
          execFileImpl(
            exe,
            [script, '--mode', 'release-modifiers'],
            { windowsHide: true, timeout: 3000, env: probeEnv() },
            (error, output) => {
              if (error) return resolve([])
              try {
                const parsed = JSON.parse(String(output || '{}'))
                resolve(Array.isArray(parsed?.released) ? parsed.released : [])
              } catch {
                resolve([])
              }
            }
          )
        } catch {
          resolve([])
        }
      })
    },
    stopWorker() {
      const running = child
      if (running && running.exitCode === null && !running.killed) {
        try { running.stdin?.write?.('{"id":0,"cmd":"shutdown"}\n') } catch {}
      }
      teardownChild(new ProcessProbeError('unknown'))
    },
    close() {
      closed = true
      const running = child
      if (running && running.exitCode === null && !running.killed) {
        try { running.stdin?.write?.('{"id":0,"cmd":"shutdown"}\n') } catch {}
      }
      teardownChild(new ProcessProbeError('unknown'))
    },
    resetForReuse() {
      closed = false
    },
    getStats: () => ({
      alive: Boolean(child && child.exitCode === null && child.signalCode === null && !child.killed),
      pid: child?.pid ?? null,
      spawnCount
    })
  }
}

// No window/focus inference: tasklist checks whether the known client PID exists.
export function detectClientProcesses({ platform = process.platform, execFileImpl = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(null)
  return new Promise(resolve => {
    execFileImpl('tasklist.exe', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq PathOfExile*'], { windowsHide: true, timeout: 3000 }, (error, output) => {
      if (error) return resolve(null)
      const ids = []
      for (const line of String(output).split(/\r?\n/)) {
        const match = line.match(/^"(PathOfExile(?:_x64)?(?:Steam|EGS|Tencent|_?KG|Garena|TW)?\.exe)","(\d+)"/i)
        if (match) ids.push(Number(match[2]))
      }
      resolve(ids)
    })
  })
}

// Creation time prevents recycled PIDs from identifying an older game session.
export function detectClientProcessSessions({
  platform = process.platform,
  execFileImpl = null,
  pythonPath = '',
  scriptPath = '',
  probeClient = null,
  processNames = null
} = {}) {
  if (platform !== 'win32') return Promise.resolve(null)
  const normalizedNames = Array.isArray(processNames)
    ? processNames.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim())
    : []
  if (probeClient && !execFileImpl) {
    return normalizedNames.length > 0
      ? probeClient.detectSessions(normalizedNames)
      : probeClient.detectSessions()
  }
  const hasCustomExecFile = typeof execFileImpl === 'function'
  const executable = resolveExecutable(pythonPath, hasCustomExecFile)
  const resolvedScript = String(scriptPath || '').trim() || resolveClientProcessProbeScriptPath()
  const args = [resolvedScript, '--mode', 'sessions']
  for (const name of normalizedNames) {
    args.push('--process-name', name)
  }
  return queryJson(executable, args, execFileImpl || execFile, parseSessionsPayload)
}

// Independent PID presence check: no StartTime access and no focus inference.
export function detectClientProcessExists(processId, {
  platform = process.platform,
  execFileImpl = null,
  pythonPath = '',
  scriptPath = '',
  probeClient = null
} = {}) {
  if (platform !== 'win32' || !Number.isInteger(processId) || processId <= 0) return Promise.resolve(null)
  if (probeClient && !execFileImpl) return probeClient.detectExists(processId)
  const hasCustomExecFile = typeof execFileImpl === 'function'
  const executable = resolveExecutable(pythonPath, hasCustomExecFile)
  const resolvedScript = String(scriptPath || '').trim() || resolveClientProcessProbeScriptPath()
  return queryJson(
    executable,
    [resolvedScript, '--mode', 'exists', '--pid', String(processId)],
    execFileImpl || execFile,
    parseExistsPayload
  )
}

// Lightweight executable path lookup reusing the persistent Win32 probe worker (zero PowerShell).
export function detectClientExecutablePath({
  platform = process.platform,
  execFileImpl = null,
  pythonPath = '',
  scriptPath = '',
  probeClient = null,
  processNames = null,
  timeoutMs = PROCESS_PROBE_TIMEOUT_MS
} = {}) {
  if (platform !== 'win32') return Promise.resolve('')
  const normalizedNames = Array.isArray(processNames)
    ? processNames.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim())
    : []
  if (probeClient && !execFileImpl) {
    if (typeof probeClient.detectExecutablePath === 'function') {
      return probeClient.detectExecutablePath(normalizedNames.length > 0 ? normalizedNames : null)
    }
    if (typeof probeClient.detectSessions === 'function') {
      return Promise.resolve(probeClient.detectSessions()).then(sessions => {
        if (!Array.isArray(sessions)) return ''
        const allowedSet = normalizedNames.length > 0
          ? new Set(normalizedNames.map(name => name.toLowerCase()))
          : null
        for (const session of sessions) {
          const exePath = typeof session?.executablePath === 'string' ? session.executablePath.trim() : ''
          if (!exePath) continue
          if (allowedSet) {
            const base = exePath.split(/[\\/]/).pop()?.toLowerCase() || ''
            if (base && !allowedSet.has(base)) continue
          }
          return exePath
        }
        return ''
      })
    }
  }
  const hasCustomExecFile = typeof execFileImpl === 'function'
  const executable = resolveExecutable(pythonPath, hasCustomExecFile)
  const resolvedScript = String(scriptPath || '').trim() || resolveClientProcessProbeScriptPath()
  const args = [resolvedScript, '--mode', 'executable-path']
  for (const name of normalizedNames) {
    args.push('--process-name', name)
  }
  return queryJson(
    executable,
    args,
    execFileImpl || execFile,
    parseExecutablePathPayload,
    { timeoutMs }
  )
}
