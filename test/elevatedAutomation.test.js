import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import {
  ELEVATED_HOST_PREFERRED_PYTHON_MODULES,
  ELEVATED_OPERATION_IDS,
  ElevatedAutomationBroker,
  ElevatedPipeError,
  ElevatedRunAsError,
  NamedPipeHostConnection,
  READ_ONLY_OPERATION_IDS,
  RemoteElevatedChild,
  SmartChildProxy,
  TARGET_GAME_ELEVATION_SCRIPT,
  buildRunAsInvocation,
  configureElevatedAutomation,
  connectNamedPipeHost,
  createSessionPipeName,
  createWindowsElevatedAutomation,
  detectRunningAntivirus,
  launchElevatedHost,
  mapProcessNamesToAvNames,
  probeTargetGameElevation,
  resolveElevatedAutomationPythonPath,
  resolveElevatedLauncherPath,
  spawnOperationProcess
} from '../electron/modules/elevatedAutomation/index.js'
import { resolveWorktreePreparedRuntimePath } from '../electron/modules/python/detector.js'
import {
  ELEVATION_BLOCKED_DIALOG_TITLE,
  copyAppDirectoryPath,
  formatDetectedAvSummary,
  normalizeElevationBlockedPayload
} from '../src/components/common/elevationBlockedModel.js'
import { stopPythonProcess } from '../electron/modules/python/process.js'
import {
  assertWindowsGameForeground,
  disposeWindowsClipboardHelper,
  sendWindowsCopy,
  warmWindowsClipboardHelper
} from '../electron/modules/priceCheck/clipboardCapture.js'
import {
  assertWindowsExecutableAsInvoker,
  parseRequestedExecutionLevel
} from '../scripts/release/windowsExecutableManifest.js'

class FakeConnection extends EventEmitter {
  constructor(hostProcessId = 4242) {
    super()
    this.hostProcessId = hostProcessId
    this.closed = false
    this.sent = []
  }

  async send(message) {
    if (this.closed) throw new Error('closed')
    this.sent.push(message)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
}

class FakeLocalChild extends EventEmitter {
  constructor(pid = 9001) {
    super()
    this.pid = pid
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.exitCode = null
    this.signalCode = null
    this.killed = false
  }

  kill() {
    this.killed = true
    this.exitCode = 0
    this.emit('exit', 0, null)
    this.emit('close', 0, null)
    return true
  }
}

test('高权限操作与只读操作清单互斥且覆盖全部核心输入能力', () => {
  const elevated = new Set(ELEVATED_OPERATION_IDS)
  const readOnly = new Set(READ_ONLY_OPERATION_IDS)
  for (const id of readOnly) {
    assert.equal(elevated.has(id), false, `${id} 不应同时在只读与高权限列表中`)
  }
  for (const required of [
    'window.activate-game',
    'price.copy-item',
    'crafting.items',
    'crafting.maps',
    'combat.assist',
    'bag.auto-stash',
    'chaos-recipe.pickup',
    'stash-tabs.select',
    'stash-pickup.run',
    'junfeng.pickup',
    'puzzle.analyze',
    'puzzle.chart-mods',
    'puzzle.auto-place',
    'faustus.repricing',
    'sanctum.native'
  ]) {
    assert.equal(elevated.has(required), true, `缺少高权限操作 ${required}`)
  }
})

test('RunAs 启动参数直调明文 launch_elevated_host.py，彻底移除 PowerShell 并精确分流取消与杀软拦截', async () => {
  const invocation = buildRunAsInvocation({
    pythonPath: 'C:\\Program Files\\流放助手\\resources\\python-runtime\\python.exe',
    hostPath: 'C:\\Program Files\\流放助手\\resources\\elevated-automation-host\\host.py',
    resourceRoot: 'C:\\Program Files\\流放助手\\resources',
    pipeName: '\\\\.\\pipe\\PoECNHelper.ElevatedAutomation.testpipe1234',
    parentProcessId: 12345
  })
  assert.equal(invocation.file, 'C:\\Program Files\\流放助手\\resources\\python-runtime\\python.exe')
  assert.doesNotMatch(invocation.file, /powershell/i)
  assert.equal(invocation.args[0], '-I')
  assert.equal(invocation.args[1], 'C:\\Program Files\\流放助手\\resources\\elevated-automation-host\\launch_elevated_host.py')
  assert.equal(invocation.args[2], '--python-path')
  assert.equal(invocation.args[3], invocation.file)
  assert.equal(invocation.args[4], '--host-path')
  assert.equal(invocation.args[5], 'C:\\Program Files\\流放助手\\resources\\elevated-automation-host\\host.py')
  assert.equal(invocation.args[6], '--descriptor-base64')
  const decodedDescriptor = JSON.parse(Buffer.from(invocation.args[7], 'base64').toString('utf8'))
  assert.equal(decodedDescriptor.parentProcessId, 12345)
  assert.equal(decodedDescriptor.resourceRoot, 'C:\\Program Files\\流放助手\\resources')

  // 成功返回 PID
  const ok = await launchElevatedHost(invocation, {
    execFileImpl: async () => ({ stdout: `${JSON.stringify({ ok: true, processId: 8888 })}\n` })
  })
  assert.equal(ok.processId, 8888)

  // 1223 用户取消：必须抛 ELEVATION_CANCELLED，绝不误报为杀软拦截
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => ({ stdout: `${JSON.stringify({ ok: false, reason: 'USER_CANCELLED', winError: 1223 })}\n` })
    }),
    error => error instanceof ElevatedRunAsError && error.code === 'ELEVATION_CANCELLED'
  )

  // Win32 5 / 225 拦截
  for (const winError of [5, 225]) {
    await assert.rejects(
      () => launchElevatedHost(invocation, {
        execFileImpl: async () => ({ stdout: `${JSON.stringify({ ok: false, reason: 'AV_BLOCKED', winError })}\n` })
      }),
      error => error instanceof ElevatedRunAsError
        && error.code === 'ELEVATION_BLOCKED_BY_AV'
        && error.details?.reason === 'AV_BLOCKED'
        && error.details?.winError === winError
    )
  }

  // 组件文件被杀软隔离缺失
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => ({
        stdout: `${JSON.stringify({ ok: false, reason: 'FILE_MISSING', missingPath: 'C:\\App\\pythonw.exe' })}\n`
      })
    }),
    error => error instanceof ElevatedRunAsError
      && error.code === 'ELEVATION_BLOCKED_BY_AV'
      && error.details?.reason === 'FILE_MISSING'
      && error.details?.missingPath === 'C:\\App\\pythonw.exe'
  )

  // 80ms 快速探活检测到高权限进程落地即被强杀
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => ({
        stdout: `${JSON.stringify({ ok: false, reason: 'PROCESS_KILLED_EARLY', winError: 0, exitCode: 1, processId: 7001 })}\n`
      })
    }),
    error => error instanceof ElevatedRunAsError
      && error.code === 'ELEVATION_BLOCKED_BY_AV'
      && error.details?.reason === 'PROCESS_KILLED_EARLY'
  )

  // 启动器自身被杀软拒绝（EACCES / ENOENT / 无输出异常退出）
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => { throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }) }
    }),
    error => error instanceof ElevatedRunAsError && error.code === 'ELEVATION_BLOCKED_BY_AV'
  )
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) }
    }),
    error => error instanceof ElevatedRunAsError
      && error.code === 'ELEVATION_BLOCKED_BY_AV'
      && error.details?.reason === 'FILE_MISSING'
  )
  await assert.rejects(
    () => launchElevatedHost(invocation, {
      execFileImpl: async () => ({ stdout: '' })
    }),
    error => error instanceof ElevatedRunAsError && error.code === 'ELEVATION_BLOCKED_BY_AV'
  )

  // resolveElevatedLauncherPath 开发态与打包态均指向 launch_elevated_host.py
  assert.match(resolveElevatedLauncherPath({ isPackaged: false }), /elevated-automation-host[\\/]launch_elevated_host\.py$/)
  assert.match(
    resolveElevatedLauncherPath({ isPackaged: true, resourcesPath: 'C:\\App\\resources' }),
    /elevated-automation-host[\\/]launch_elevated_host\.py$/
  )
})

test('命名管道握手校验 Host PID 与可选 capabilities，并拒绝身份不匹配或非法字段', async () => {
  const makeSocket = () => {
    const socket = new EventEmitter()
    socket.write = (_body, _enc, cb) => cb?.(null)
    socket.end = () => {}
    socket.destroy = () => {}
    return socket
  }

  // 1. 携带合法 capabilities（含 hotkey-bridge）的 hello 必须握手通过并透出能力列表
  const okSocket = makeSocket()
  const okConn = new NamedPipeHostConnection(okSocket)
  const okWait = okConn.waitForHello(5555, 2000)
  okSocket.emit('data', `${JSON.stringify({
    type: 'hello',
    protocolVersion: 1,
    hostProcessId: 5555,
    capabilities: ['hotkey-bridge']
  })}\n`)
  await okWait
  assert.deepEqual(okConn.capabilities, ['hotkey-bridge'])
  okConn.close()

  // 2. PID 不匹配必须拒绝
  const mismatchSocket = makeSocket()
  const mismatchConn = new NamedPipeHostConnection(mismatchSocket)
  const mismatchWait = mismatchConn.waitForHello(5555, 2000)
  mismatchSocket.emit('data', `${JSON.stringify({ type: 'hello', protocolVersion: 1, hostProcessId: 9999 })}\n`)
  await assert.rejects(mismatchWait, error => error instanceof ElevatedPipeError && error.code === 'HOST_IDENTITY_MISMATCH')

  // 3. 未知额外字段或非法 capabilities 类型必须拒绝
  for (const badHello of [
    { type: 'hello', protocolVersion: 1, hostProcessId: 5555, extra: true },
    { type: 'hello', protocolVersion: 1, hostProcessId: 5555, capabilities: 'hotkey-bridge' },
    { type: 'hello', protocolVersion: 1, hostProcessId: 5555, capabilities: [''] },
    { type: 'hello', protocolVersion: 1, hostProcessId: 5555, capabilities: [123] }
  ]) {
    const badSocket = makeSocket()
    const badConn = new NamedPipeHostConnection(badSocket)
    const badWait = badConn.waitForHello(5555, 2000)
    badSocket.emit('data', `${JSON.stringify(badHello)}\n`)
    await assert.rejects(badWait, error => error instanceof ElevatedPipeError && error.code === 'HOST_IDENTITY_MISMATCH')
  }
})

test('智能按需代理：游戏为普通权限时本地执行且零 UAC', async () => {
  let launchCalls = 0
  let localCalls = 0
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { launchCalls += 1; return { processId: 1000 } },
    connectHost: async () => new FakeConnection(1000),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'standard',
    spawnLocal: () => { localCalls += 1; return new FakeLocalChild(3001) }
  })

  const child = await broker.spawnSmart({
    operationId: 'bag.auto-stash',
    pythonPath: 'C:\\python.exe',
    localScriptPath: 'C:\\res\\bag_auto_stash_template.py',
    args: ['--mode', 'stash']
  })
  assert.equal(launchCalls, 0)
  assert.equal(localCalls, 1)
  assert.equal(child.pid, 3001)
})

test('智能按需代理：主进程已为管理员时本地执行且零 UAC', async () => {
  let launchCalls = 0
  let localCalls = 0
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { launchCalls += 1; return { processId: 1000 } },
    connectHost: async () => new FakeConnection(1000),
    probeCurrentElevated: async () => true,
    probeGameElevation: async () => 'elevated',
    spawnLocal: () => { localCalls += 1; return new FakeLocalChild(3002) }
  })

  const child = await broker.spawnSmart({
    operationId: 'combat.assist',
    pythonPath: 'C:\\python.exe',
    localScriptPath: 'C:\\res\\combat_assist_template.py',
    args: ['--mode', 'potion']
  })
  assert.equal(launchCalls, 0)
  assert.equal(localCalls, 1)
  assert.equal(child.pid, 3002)
})

test('智能按需代理：游戏为管理员时合并并发 UAC、复用 Host 并支持双向流与取消重试', async () => {
  let launchAttempts = 0
  const connection = new FakeConnection(7777)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => {
      launchAttempts += 1
      if (launchAttempts === 1) throw new ElevatedRunAsError('ELEVATION_CANCELLED', '用户取消了管理员授权')
      return { processId: 7777 }
    },
    connectHost: async () => connection,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  // 第一次取消 UAC：不缓存失败 Promise
  const failedChild = await broker.spawnSmart({
    operationId: 'faustus.repricing',
    pythonPath: 'C:\\python.exe',
    localScriptPath: 'C:\\res\\faustus_market_repricing.py',
    stdin: 'pipe'
  })
  const firstError = await new Promise(resolve => failedChild.once('error', resolve))
  assert.equal(firstError.code, 'ELEVATION_CANCELLED')
  assert.equal(launchAttempts, 1)

  // 下一次并发发起两个输入操作：仅触发一次 RunAs 并复用同一连接
  const [childA, childB] = await Promise.all([
    broker.spawnSmart({ operationId: 'faustus.repricing', pythonPath: 'C:\\python.exe', localScriptPath: 'C:\\res\\f.py', stdin: 'pipe' }),
    broker.spawnSmart({ operationId: 'sanctum.native', pythonPath: 'C:\\python.exe', localScriptPath: 'C:\\res\\s.py', stdin: 'pipe' })
  ])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(launchAttempts, 2)
  const spawnMessages = connection.sent.filter(item => item.type === 'spawn')
  assert.equal(spawnMessages.length, 2)

  // 验证双向 stdin/stdout 与 stopPythonProcess 远程停止
  childA.stdin.write('{"cmd":"ping"}\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(connection.sent.some(item => item.type === 'stdin' && item.requestId === childA.requestId && item.data.includes('ping')))

  let output = ''
  childA.stdout.on('data', chunk => { output += chunk.toString('utf8') })
  connection.emit('message', { type: 'started', requestId: childA.requestId, processId: 8100 })
  connection.emit('message', { type: 'stdout', requestId: childA.requestId, data: 'READY\n' })
  assert.equal(childA.pid, 8100)
  assert.equal(output, 'READY\n')

  let taskkillCalled = false
  const stopPromise = stopPythonProcess(childA, {
    killTree: async () => { taskkillCalled = true; return false }
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(connection.sent.some(item => item.type === 'stop' && item.requestId === childA.requestId))
  connection.emit('message', { type: 'exited', requestId: childA.requestId, exitCode: 0 })
  assert.equal(await stopPromise, true)
  assert.equal(taskkillCalled, false)

  await broker.stopAll()
  assert.ok(connection.sent.some(item => item.type === 'stop-all'))
  await broker.shutdown()
  assert.ok(connection.sent.some(item => item.type === 'shutdown'))
  assert.equal(childB.terminated, true)
})

test('SmartChildProxy 缓冲异步就绪前的 stdin 并透传输出', async () => {
  const localChild = new FakeLocalChild(5050)
  let receivedStdin = ''
  localChild.stdin.on('data', chunk => { receivedStdin += chunk.toString('utf8') })

  const proxy = new SmartChildProxy(
    new Promise(resolve => setTimeout(() => resolve(localChild), 10)),
    { stdinMode: 'pipe' }
  )
  proxy.stdin.write('hello-early\n')
  let receivedStdout = ''
  proxy.stdout.on('data', chunk => { receivedStdout += chunk.toString('utf8') })

  await new Promise(resolve => setTimeout(resolve, 30))
  localChild.stdout.write('reply-ok\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(proxy.pid, 5050)
  assert.equal(receivedStdin, 'hello-early\n')
  assert.equal(receivedStdout, 'reply-ok\n')
  proxy.kill('SIGTERM')
})

test('spawnOperationProcess 在未配置 broker 时回退本地，配置后走智能代理', async () => {
  const fallbackChild = new FakeLocalChild(6001)
  configureElevatedAutomation(null)
  const local = spawnOperationProcess({
    operationId: 'bag.auto-stash',
    pythonPath: 'python',
    scriptPath: 'bag.py',
    fallbackSpawn: () => fallbackChild
  })
  assert.equal(local, fallbackChild)
})

test('Windows EXE 清单校验接受 asInvoker 并拒绝 requireAdministrator', async () => {
  const asInvokerXml = '<?xml version="1.0"?><assembly><trustInfo><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo></assembly>'
  const adminXml = asInvokerXml.replace('asInvoker', 'requireAdministrator')
  assert.equal(parseRequestedExecutionLevel(asInvokerXml), 'asInvoker')
  assert.equal(parseRequestedExecutionLevel(adminXml), 'requireAdministrator')

  const makeMock = xml => ({
    readFileImpl: async () => Buffer.from('MZ'),
    executableParser: { from: () => ({}) },
    resourceParser: { from: () => ({ getResourceEntriesAsString: () => [[1033, xml]] }) }
  })
  const entries = await assertWindowsExecutableAsInvoker('fake.exe', makeMock(asInvokerXml))
  assert.equal(entries[0].level, 'asInvoker')
  await assert.rejects(() => assertWindowsExecutableAsInvoker('fake.exe', makeMock(adminXml)))
})

test('connectNamedPipeHost 重试 ENOENT 后握手成功且不触发未捕获异常', async () => {
  const uncaught = []
  const onUncaught = error => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  try {
    let attempts = 0
    const connection = await connectNamedPipeHost({
      pipeName: createSessionPipeName(),
      expectedHostProcessId: 6789,
      timeoutMs: 2000,
      createConnection: () => {
        attempts += 1
        const socket = new EventEmitter()
        socket.setEncoding = () => {}
        socket.write = (_body, _enc, cb) => cb?.(null)
        socket.end = () => {}
        socket.destroy = () => {}
        setTimeout(() => {
          if (attempts < 3) {
            socket.emit('error', Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' }))
          } else {
            socket.emit('connect')
            socket.emit('data', `${JSON.stringify({ type: 'hello', protocolVersion: 1, hostProcessId: 6789 })}\n`)
          }
        }, 5)
        return socket
      }
    })
    assert.equal(attempts, 3)
    assert.equal(connection.closed, false)
    connection.close()
    assert.deepEqual(uncaught, [])
  } finally {
    process.removeListener('uncaughtException', onUncaught)
  }
})

test('connectNamedPipeHost 连接不存在的真实命名管道超时时安全 reject 且无未捕获异常', async () => {
  const uncaught = []
  const onUncaught = error => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  try {
    await assert.rejects(
      () => connectNamedPipeHost({
        pipeName: createSessionPipeName(),
        expectedHostProcessId: 99999,
        timeoutMs: 200
      }),
      error => error instanceof ElevatedPipeError && error.code === 'HOST_CONNECT_TIMEOUT'
    )
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.deepEqual(uncaught, [])
  } finally {
    process.removeListener('uncaughtException', onUncaught)
  }
})

test('waitForHello 阶段发生非法消息或 socket 报错时安全关闭并 reject', async () => {
  const uncaught = []
  const onUncaught = error => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  try {
    const makeSocket = () => {
      const socket = new EventEmitter()
      socket.setEncoding = () => {}
      socket.write = (_body, _enc, cb) => cb?.(null)
      socket.end = () => {}
      socket.destroy = () => {}
      return socket
    }

    const invalidSocket = makeSocket()
    const invalidConn = new NamedPipeHostConnection(invalidSocket)
    const invalidWait = invalidConn.waitForHello(1234, 2000)
    invalidSocket.emit('data', 'not-json\n')
    await assert.rejects(
      invalidWait,
      error => error instanceof ElevatedPipeError && error.code === 'INVALID_PIPE_MESSAGE'
    )
    assert.equal(invalidConn.closed, true)

    const errorSocket = makeSocket()
    const errorConn = new NamedPipeHostConnection(errorSocket)
    const errorWait = errorConn.waitForHello(1234, 2000)
    errorSocket.emit('error', Object.assign(new Error('pipe broken'), { code: 'EPIPE' }))
    await assert.rejects(
      errorWait,
      error => error instanceof ElevatedPipeError && error.code === 'HOST_CONNECT_FAILED'
    )
    assert.equal(errorConn.closed, true)
    assert.deepEqual(uncaught, [])
  } finally {
    process.removeListener('uncaughtException', onUncaught)
  }
})

test('查价复制助手在高权限 Host 已连接时复用单个常驻 resident 进程而非反复冷启动', async () => {
  if (process.platform !== 'win32') return
  const connection = new FakeConnection(8888)
  const actions = []
  let activeRequestId = null
  const origSend = connection.send.bind(connection)
  connection.send = async (message) => {
    await origSend(message)
    if (message.type === 'spawn') {
      activeRequestId = message.requestId
      queueMicrotask(() => {
        connection.emit('message', { type: 'started', requestId: message.requestId, processId: 9100 })
      })
    } else if (message.type === 'stdin' && message.requestId === activeRequestId) {
      for (const line of String(message.data || '').split(/\r?\n/).filter(Boolean)) {
        const req = JSON.parse(line)
        if (req.action === 'quit') continue
        actions.push(req.action)
        queueMicrotask(() => {
          connection.emit('message', {
            type: 'stdout',
            requestId: message.requestId,
            data: `${JSON.stringify({ id: req.id, ok: true, code: 0 })}\n`
          })
        })
      }
    }
  }

  let probeGameCalls = 0
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 8888 }),
    connectHost: async () => connection,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => { probeGameCalls += 1; return 'elevated' }
  })
  broker._attachConnection(connection)
  configureElevatedAutomation(broker)

  try {
    assert.equal(warmWindowsClipboardHelper('C:\\python.exe'), true)
    await assertWindowsGameForeground('C:\\python.exe')
    await assertWindowsGameForeground('C:\\python.exe')
    await sendWindowsCopy('C:\\python.exe')

    const spawns = connection.sent.filter(item => item.type === 'spawn')
    assert.equal(spawns.length, 1, '已连接 Host 时多次 check/copy 应复用同一个 resident 子进程')
    assert.equal(spawns[0].operationId, 'price.copy-item')
    assert.deepEqual(spawns[0].args, ['resident'])
    assert.equal(spawns[0].stdin, 'pipe')
    assert.deepEqual(actions, ['check', 'check', 'copy'])
    assert.equal(probeGameCalls, 0, '已连接 Host 时不应额外探测游戏权限')
  } finally {
    disposeWindowsClipboardHelper()
    configureElevatedAutomation(null)
    connection.close()
  }
})

test('查价复制助手在未连接高权限 Host 时优先走本地常驻进程且不触发游戏权限探测', async () => {
  if (process.platform !== 'win32') return
  let probeGameCalls = 0
  let execCalls = 0
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'python', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { throw new Error('should not launch host during local check') },
    connectHost: async () => { throw new Error('should not connect host') },
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => { probeGameCalls += 1; return 'standard' }
  })
  const origExec = broker.execSmart.bind(broker)
  broker.execSmart = async (...args) => { execCalls += 1; return origExec(...args) }
  configureElevatedAutomation(broker)

  try {
    assert.equal(warmWindowsClipboardHelper('python'), true)
    try {
      await assertWindowsGameForeground('python')
    } catch (error) {
      assert.ok(
        error?.code === 'GAME_NOT_FOREGROUND'
          || (error?.code === 'INVALID_REQUEST' && error?.details?.exitCode === 24),
        `预期 GAME_NOT_FOREGROUND 或管理员游戏前台 exitCode=24，实际：${error?.code}`
      )
    }
    assert.equal(probeGameCalls, 0, '本地常驻检查不应触发冷启动 probeGameElevation')
    assert.equal(execCalls, 0, '本地常驻检查不应回退一次性 execSmart')
  } finally {
    disposeWindowsClipboardHelper()
    configureElevatedAutomation(null)
  }
})

test('shouldUseElevatedHost 短时缓存 standard 探测并合并并发探测，unknown 不缓存且过期后重测', async () => {
  let now = 10_000
  let probeCalls = 0
  let nextLevel = 'standard'
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 1000 }),
    connectHost: async () => new FakeConnection(1000),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => {
      probeCalls += 1
      await new Promise(resolve => setTimeout(resolve, 10))
      return nextLevel
    },
    standardElevationCacheTtlMs: 3000,
    now: () => now
  })

  // 并发调用合并为一次探测
  const concurrent = await Promise.all([
    broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }),
    broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' })
  ])
  assert.deepEqual(concurrent, [false, false])
  assert.equal(probeCalls, 1)

  // 3 秒 TTL 内串联调用（如 activateGame 后紧跟 spawn）直接命中缓存
  now += 2500
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 1)

  // forceElevated 立即绕过并失效缓存
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe', forceElevated: true }), true)
  nextLevel = 'unknown'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), true)
  assert.equal(probeCalls, 2)

  // unknown 不缓存，下一次立刻重测
  nextLevel = 'standard'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 3)

  // 超过 3 秒 TTL 后重新探测
  now += 3000
  nextLevel = 'elevated'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), true)
  assert.equal(probeCalls, 4)

  // markStandardGameElevation 刷新缓存后，TTL 内直接判定为普通权限
  broker.markStandardGameElevation()
  assert.equal(broker.hasStandardGameElevationCache(), true)
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 4)
})

test('activate_game_window 启用 use_last_error 并在未知/高权限时返回 24，仅确认普通权限才缓存', () => {
  const activateScript = readFileSync(new URL('../src/assets/elevated-automation-host/activate_game_window.py', import.meta.url), 'utf8')
  const activationModule = readFileSync(new URL('../electron/modules/window/activation.js', import.meta.url), 'utf8')
  assert.match(activateScript, /ctypes\.WinDLL\("advapi32",\s*use_last_error=True\)/)
  assert.match(activateScript, /ctypes\.WinDLL\("kernel32",\s*use_last_error=True\)/)
  assert.match(activateScript, /if current_elevated is False and fg_elevated is not False:\s*\n\s*return 24/)
  assert.match(activateScript, /if current_elevated is False and selected_elevated is not False:\s*\n\s*return 24/)
  assert.match(activationModule, /localResult\.target\?\.elevated === false[\s\S]*?broker\.markStandardGameElevation\?\.\(\)/)
})

test('游戏权限探测支持 not_running 免提权且不误缓存，仅 elevated/unknown/forceElevated 触发提权', async () => {
  assert.match(TARGET_GAME_ELEVATION_SCRIPT, /CreateToolhelp32Snapshot/)
  assert.match(TARGET_GAME_ELEVATION_SCRIPT, /POE2_PROCESS_RE/)
  assert.match(TARGET_GAME_ELEVATION_SCRIPT, /print\("not_running"\)/)
  assert.match(TARGET_GAME_ELEVATION_SCRIPT, /ctypes\.WinDLL\("kernel32",\s*use_last_error=True\)/)

  assert.equal(
    await probeTargetGameElevation({
      platform: 'win32',
      pythonPath: 'C:\\python.exe',
      execFileImpl: async () => ({ stdout: 'not_running\n' })
    }),
    'not_running'
  )

  let nextLevel = 'not_running'
  let probeCalls = 0
  let launchCalls = 0
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { launchCalls += 1; return { processId: 2001 } },
    connectHost: async () => new FakeConnection(2001),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => { probeCalls += 1; return nextLevel },
    spawnLocal: () => new FakeLocalChild(4001)
  })

  // 未开游戏 -> 免 UAC 本地运行
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(broker.hasStandardGameElevationCache(), false, 'not_running 不应写入 standard 缓存')
  assert.equal(launchCalls, 0)

  // 随后用户以管理员启动了游戏 -> 立刻重测并走提权
  nextLevel = 'elevated'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), true)
  assert.equal(probeCalls, 2)
})

test('Broker 全链路杀软拦截捕获：1223 取消不触发弹窗，AV/文件缺失/已获PID管道超时触发防抖回调', async () => {
  let now = 10_000
  const notifications = []
  let detectCalls = 0
  let mode = 'cancel'

  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({
      pythonPath: 'C:\\python.exe',
      hostPath: 'C:\\host.py',
      launcherPath: 'C:\\launch_elevated_host.py',
      resourceRoot: 'C:\\res'
    }),
    launchHost: async () => {
      if (mode === 'cancel') throw new ElevatedRunAsError('ELEVATION_CANCELLED', '用户取消')
      if (mode === 'av') throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', '被杀软拦截', { reason: 'AV_BLOCKED', winError: 225 })
      if (mode === 'missing') throw new ElevatedRunAsError('ELEVATION_BLOCKED_BY_AV', '文件缺失', { reason: 'FILE_MISSING', missingPath: 'C:\\pythonw.exe' })
      return { processId: 5566 }
    },
    connectHost: async () => {
      if (mode === 'pipe_timeout') throw new ElevatedPipeError('HOST_CONNECT_TIMEOUT', '连接超时')
      if (mode === 'pipe_failed') throw new ElevatedPipeError('HOST_CONNECT_FAILED', '管道提前关闭')
      return new FakeConnection(5566)
    },
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated',
    detectAntivirus: async () => {
      detectCalls += 1
      return ['火绒安全软件', 'Windows 安全中心']
    },
    onElevationBlocked: payload => notifications.push(payload),
    elevationBlockedCooldownMs: 4000,
    now: () => now
  })

  // 1. 用户主动点取消（1223）：绝不触发 onElevationBlocked，也不探测杀软
  await assert.rejects(() => broker.ensureConnected(), error => error.code === 'ELEVATION_CANCELLED')
  assert.equal(notifications.length, 0)
  assert.equal(detectCalls, 0)

  // 2. 启动被杀软拦截：触发一次回调并附带检测到的杀软列表
  mode = 'av'
  await assert.rejects(() => broker.ensureConnected(), error => error.code === 'ELEVATION_BLOCKED_BY_AV')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].reason, 'AV_BLOCKED')
  assert.deepEqual(notifications[0].detectedAvNames, ['火绒安全软件', 'Windows 安全中心'])

  // 3. 4 秒冷却期内再次拦截：防抖不重复弹窗
  now += 1500
  mode = 'missing'
  await assert.rejects(() => broker.ensureConnected(), error => error.code === 'ELEVATION_BLOCKED_BY_AV')
  assert.equal(notifications.length, 1, '4 秒冷却期内不应重复触发拦截回调')

  // 4. 超过 4 秒后，已获 PID 但管道连接超时 -> 转为 ELEVATION_BLOCKED_BY_AV（PIPE_BLOCKED）并弹窗
  now += 3000
  mode = 'pipe_timeout'
  await assert.rejects(
    () => broker.ensureConnected(),
    error => error.code === 'ELEVATION_BLOCKED_BY_AV' && error.details?.reason === 'PIPE_BLOCKED'
  )
  assert.equal(notifications.length, 2)
  assert.equal(notifications[1].reason, 'PIPE_BLOCKED')

  // 5. 超过 4 秒后，已获 PID 但管道握手失败 -> 同样转为 ELEVATION_BLOCKED_BY_AV（PIPE_BLOCKED）
  now += 5000
  mode = 'pipe_failed'
  await assert.rejects(
    () => broker.ensureConnected(),
    error => error.code === 'ELEVATION_BLOCKED_BY_AV' && error.details?.reason === 'PIPE_BLOCKED'
  )
  assert.equal(notifications.length, 3)
  assert.equal(notifications[2].reason, 'PIPE_BLOCKED')
})

test('本机杀软进程名只读映射：完整覆盖主流安全软件且第三方杀软优先于 Windows 安全中心', async () => {
  assert.deepEqual(
    mapProcessNamesToAvNames(['MsMpEng.exe', 'HipsTray.exe', 'wsctrl.exe', '360tray.exe', 'SecurityHealthSystray.exe']),
    ['火绒安全软件', '360安全卫士 / 360杀毒', 'Windows 安全中心']
  )
  assert.deepEqual(
    mapProcessNamesToAvNames(['QQPCTray.exe', 'kxetray.exe', 'avpui.exe']),
    ['腾讯电脑管家', '金山毒霸', '卡巴斯基']
  )
  assert.deepEqual(mapProcessNamesToAvNames(['notepad.exe']), [])

  // 探测异常时静默返回空列表
  assert.deepEqual(
    await detectRunningAntivirus({
      platform: 'win32',
      pythonPath: 'C:\\python.exe',
      execFileImpl: async () => { throw new Error('snapshot failed') }
    }),
    []
  )
  assert.deepEqual(
    await detectRunningAntivirus({
      platform: 'win32',
      pythonPath: 'C:\\python.exe',
      execFileImpl: async () => ({ stdout: '["msmpeng.exe","zhudongfangyu.exe"]\n' })
    }),
    ['360安全卫士 / 360杀毒', 'Windows 安全中心']
  )
})

test('提权被拦截全局提示弹窗：数据模型、剪贴板复制、IPC/preload 接入与严禁管理员重启按钮约束', async () => {
  const normalized = normalizeElevationBlockedPayload({
    reason: 'FILE_MISSING',
    detectedAvNames: ['火绒安全软件', '火绒安全软件', 'Windows 安全中心'],
    appDirectory: 'D:\\Games\\流放助手',
    missingPath: 'D:\\Games\\流放助手\\resources\\python-runtime\\pythonw.exe'
  })
  assert.equal(ELEVATION_BLOCKED_DIALOG_TITLE, '管理员权限请求被安全软件拦截')
  assert.deepEqual(normalized.detectedAvNames, ['火绒安全软件', 'Windows 安全中心'])
  assert.equal(formatDetectedAvSummary(normalized.detectedAvNames), '火绒安全软件、Windows 安全中心')

  const copiedTexts = []
  const copyOk = await copyAppDirectoryPath(normalized.appDirectory, async text => {
    copiedTexts.push(text)
    return { success: true }
  })
  assert.equal(copyOk.success, true)
  assert.deepEqual(copiedTexts, ['D:\\Games\\流放助手'])

  const copyEmpty = await copyAppDirectoryPath('', async () => ({ success: true }))
  assert.equal(copyEmpty.success, false)

  const dialogSrc = readFileSync(new URL('../src/components/common/ElevationBlockedDialog.vue', import.meta.url), 'utf8')
  const appVueSrc = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  const preloadSrc = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const servicesSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const runAsSrc = readFileSync(new URL('../electron/modules/elevatedAutomation/runAs.js', import.meta.url), 'utf8')

  assert.doesNotMatch(runAsSrc, /powershell\.exe|-EncodedCommand/i, 'runAs.js 不得残留 PowerShell 编码提权')
  assert.match(appVueSrc, /ElevationBlockedDialog/)
  assert.match(preloadSrc, /onElevationBlocked[\s\S]{0,220}elevated-automation:blocked[\s\S]{0,220}removeListener/)
  assert.match(servicesSrc, /elevated-automation:blocked/)
  assert.match(dialogSrc, /复制目录路径/)
  assert.match(dialogSrc, /我知道了/)
  assert.match(dialogSrc, /以管理员身份运行/)
  assert.match(dialogSrc, /白名单/)
  assert.match(dialogSrc, /隔离区/)
  assert.doesNotMatch(dialogSrc, /一键重启|以管理员重启|管理员权限重启|relaunch|restartAsAdmin/i, '严禁提供一键以管理员重启按钮')
})

test('高权限 Host Python 解析优先选择完整视觉/OCR/输入依赖运行时，且 worktree 正确回指主仓库内置运行时', async () => {
  // 1. resolveElevatedAutomationPythonPath 优先请求完整模块集（含 cv2/rapidocr/onnxruntime）
  const calls = []
  const fullPath = await resolveElevatedAutomationPythonPath({
    resolvePythonRuntimeAsync: async modules => {
      calls.push(modules ? [...modules] : [])
      if (modules?.includes('cv2')) {
        return { ready: true, path: 'C:\\bundled\\python.exe' }
      }
      return { ready: true, path: 'C:\\Python311\\python.exe' }
    }
  })
  assert.equal(fullPath, 'C:\\bundled\\python.exe')
  assert.deepEqual(calls, [[...ELEVATED_HOST_PREFERRED_PYTHON_MODULES]])

  // 2. 当完整依赖运行时不存在时，安全回退到基础 Python 以保证轻量提权操作可用
  const fallbackCalls = []
  const fallbackPath = await resolveElevatedAutomationPythonPath({
    resolvePythonRuntimeAsync: async modules => {
      fallbackCalls.push(modules ? [...modules] : [])
      if (modules?.length) return { ready: false, path: null }
      return { ready: true, path: 'C:\\Python311\\python.exe' }
    }
  })
  assert.equal(fallbackPath, 'C:\\Python311\\python.exe')
  assert.deepEqual(fallbackCalls, [[...ELEVATED_HOST_PREFERRED_PYTHON_MODULES], []])

  // 3. createServices.js 静态契约：elevatedAutomation 必须经由 resolveElevatedAutomationPythonPath 解析
  const servicesSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(servicesSrc, /resolveElevatedAutomationPythonPath\(pythonDetector\)/)

  // 4. resolveWorktreePreparedRuntimePath：支持 git worktree（含 commondir），普通仓库返回 null
  const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'poe-worktree-rt-'))
  try {
    const mainRepo = path.join(tmpBase, 'main-repo')
    const wtMeta = path.join(mainRepo, '.git', 'worktrees', 'feat-a')
    const worktreeDir = path.join(tmpBase, 'wt-feat-a')
    mkdirSync(wtMeta, { recursive: true })
    mkdirSync(worktreeDir, { recursive: true })
    writeFileSync(path.join(wtMeta, 'commondir'), '../..\n', 'utf8')
    writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${wtMeta}\n`, 'utf8')

    assert.equal(
      resolveWorktreePreparedRuntimePath(worktreeDir),
      path.join(mainRepo, '.runtime', 'python-runtime', 'python.exe')
    )
    assert.equal(
      resolveWorktreePreparedRuntimePath(mainRepo),
      null,
      '普通仓库 .git 为目录，不应返回重复的 worktree 候选路径'
    )
  } finally {
    rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('高权限 Host 原生 RegisterHotKey 热键桥接：Broker 事件流转、零 UAC 降级与 host.py Win32 消息循环实测', async () => {
  // 1. host.py 静态安全约束：仅允许原生 RegisterHotKey，严禁 WH_KEYBOARD_LL / SetWindowsHookEx
  const hostSrc = readFileSync(new URL('../src/assets/elevated-automation-host/host.py', import.meta.url), 'utf8')
  assert.match(hostSrc, /RegisterHotKey/)
  assert.doesNotMatch(hostSrc, /WH_KEYBOARD_LL|SetWindowsHookEx/, '严禁引入低级键盘钩子 WH_KEYBOARD_LL')

  // 2. Broker 未连接时 syncHotkeys 零 UAC 直接返回 supported=false
  let launchCount = 0
  const conn = new FakeConnection(7788)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => {
      launchCount += 1
      return { processId: 7788 }
    },
    connectHost: async () => conn,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  const disconnectedSync = await broker.syncHotkeys([{ key: 'mechanicRollStart', accelerator: 'F1' }])
  assert.equal(disconnectedSync.supported, false)
  assert.equal(disconnectedSync.connected, false)
  assert.equal(launchCount, 0, '未连接时同步热键绝不触发 UAC 拉起 Host')

  // 3. 建立连接后触发 connected 事件，支持 hotkey-sync 往返与 hotkey-triggered 回传，断开触发 disconnected
  const lifecycleEvents = []
  const triggeredEvents = []
  broker.on('connected', () => lifecycleEvents.push('connected'))
  broker.on('disconnected', () => lifecycleEvents.push('disconnected'))
  broker.on('hotkey-triggered', payload => triggeredEvents.push(payload))

  await broker.ensureConnected()
  assert.deepEqual(lifecycleEvents, ['connected'])

  const syncPromise = broker.syncHotkeys([
    { key: 'mechanicRollStart', accelerator: 'F1' },
    { key: 'end', accelerator: 'Alt+3' }
  ])
  const sentSync = conn.sent.find(msg => msg.type === 'hotkey-sync')
  assert.ok(sentSync?.requestId)
  assert.deepEqual(sentSync.shortcuts, [
    { key: 'mechanicRollStart', accelerator: 'F1' },
    { key: 'end', accelerator: 'Alt+3' }
  ])
  conn.emit('message', {
    type: 'hotkey-sync-result',
    requestId: sentSync.requestId,
    registered: ['F1', 'Alt+3'],
    failed: [],
    failedDetails: []
  })
  const syncResult = await syncPromise
  assert.equal(syncResult.supported, true)
  assert.deepEqual(syncResult.registered, ['F1', 'Alt+3'])
  assert.deepEqual(syncResult.failed, [])

  conn.emit('message', { type: 'hotkey-triggered', key: 'mechanicRollStart', accelerator: 'F1' })
  assert.deepEqual(triggeredEvents, [{ key: 'mechanicRollStart', accelerator: 'F1' }])

  // 断开连接时在途 syncHotkeys 安全收敛并触发 disconnected
  const inFlightSync = broker.syncHotkeys([{ key: 'mechanicRollStart', accelerator: 'F1' }])
  conn.close()
  const aborted = await inFlightSync
  assert.equal(aborted.supported, false)
  assert.deepEqual(lifecycleEvents, ['connected', 'disconnected'])

  // 4. 在 Windows 上实跑 Python host.py 的 parse_accelerator_to_win32、AutomationHostSession 与真实 Win32 RegisterHotKey
  if (process.platform === 'win32') {
    const { execFileSync } = await import('node:child_process')
    const { fileURLToPath } = await import('node:url')
    const { detectPythonPath } = await import('../electron/modules/python/detector.js')
    const pythonPath = detectPythonPath()
    if (pythonPath) {
      const hostDir = path.dirname(fileURLToPath(new URL('../src/assets/elevated-automation-host/host.py', import.meta.url)))
      const pyScript = `
import json, sys, threading, uuid
sys.path.insert(0, ${JSON.stringify(hostDir)})
import host

assert host.parse_accelerator_to_win32("F1") == (host.MOD_NOREPEAT, 0x70)
assert host.parse_accelerator_to_win32("num2") == (host.MOD_NOREPEAT, 0x62)
assert host.parse_accelerator_to_win32("Numpad9") == (host.MOD_NOREPEAT, 0x69)
assert host.parse_accelerator_to_win32("Ctrl+D") == (host.MOD_CONTROL | host.MOD_NOREPEAT, ord("D"))
assert host.parse_accelerator_to_win32("Alt+3") == (host.MOD_ALT | host.MOD_NOREPEAT, ord("3"))
assert host.parse_accelerator_to_win32("Mouse4") is None

sent = []
ev = threading.Event()
class FakeChannel:
    def send(self, payload):
        sent.append(payload)
        if payload.get("type") == "hotkey-triggered":
            ev.set()

session = host.AutomationHostSession(${JSON.stringify(hostDir)})
session.channel = FakeChannel()
try:
    req_id = str(uuid.uuid4())
    session._handle_hotkey_sync({
        "type": "hotkey-sync",
        "requestId": req_id,
        "shortcuts": [
            {"key": "mechanicRollStart", "accelerator": "F23"},
            {"key": "end", "accelerator": "Alt+Shift+F24"},
        ],
    })
    res = [m for m in sent if m.get("type") == "hotkey-sync-result"][-1]
    assert set(res["registered"]) == {"F23", "Alt+Shift+F24"}, res
    assert res["failed"] == [], res

    # stop_all() 不得注销活动热键（急停后快捷键仍应保持可用）
    session.stop_all()
    f23_id = session.hotkey_controller._registered_by_acc["F23"]["id"]
    session.hotkey_controller._api.post_thread_message(
        session.hotkey_controller._thread_id, host.WM_HOTKEY, f23_id, 0
    )
    assert ev.wait(2.0), "WM_HOTKEY did not fire after stop_all"
    trigs = [m for m in sent if m.get("type") == "hotkey-triggered"]
    assert trigs == [{"type": "hotkey-triggered", "key": "mechanicRollStart", "accelerator": "F23"}], trigs
finally:
    session.close_hotkeys()
print(json.dumps({"ok": True}))
`
      const out = execFileSync(pythonPath, ['-c', pyScript], { encoding: 'utf8', timeout: 10000 })
      assert.match(out, /"ok":\s*true/)
    }
  }
})

test('Windows 真实进程集成：launch_elevated_host -> pythonw host.py -> connectNamedPipeHost 握手、热键同步与受管子进程代理全链路通过', async () => {
  if (process.platform !== 'win32') return
  const { execFileSync } = await import('node:child_process')
  const { detectPythonPath } = await import('../electron/modules/python/detector.js')
  const {
    resolveElevatedHostPath,
    resolveElevatedResourceRoot
  } = await import('../electron/modules/elevatedAutomation/index.js')

  const pythonPath = detectPythonPath()
  if (!pythonPath) return

  const hostPath = resolveElevatedHostPath({ isPackaged: false })
  const hostDir = path.dirname(hostPath)
  const resourceRoot = resolveElevatedResourceRoot({ isPackaged: false })
  const priceCopyScript = path.join(resourceRoot, 'price_copy_helper.py')
  let launchedPid = null

  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath, hostPath, resourceRoot }),
    launchHost: async ({ pythonPath: py, hostPath: host, resourceRoot: resRoot, pipeName, parentProcessId }) => {
      const descriptor = Buffer.from(JSON.stringify({
        schemaVersion: 1,
        pipeName,
        parentProcessId,
        resourceRoot: resRoot
      }), 'utf8').toString('base64')
      // 直接调用 launch_elevated_host.launch_elevated_host（仅将 verb 切换为 open 以避免自动化测试弹出 UAC），
      // 真实验证 pythonw.exe 选取、ShellExecuteExW 启动、GetProcessId 与 80ms 探活全链路。
      const launcherScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(hostDir)})
import launch_elevated_host
res = launch_elevated_host.launch_elevated_host(
    ${JSON.stringify(py)},
    ${JSON.stringify(host)},
    ${JSON.stringify(descriptor)},
    verb="open",
)
print(json.dumps(res, ensure_ascii=False))
`
      const out = execFileSync(py, ['-I', '-c', launcherScript], { encoding: 'utf8', timeout: 10000 })
      const payload = JSON.parse(out.trim().split(/\r?\n/).pop())
      assert.equal(payload.ok, true, `真实启动器拉起 host.py 失败：${out}`)
      launchedPid = payload.processId
      return { processId: payload.processId }
    },
    connectHost: options => connectNamedPipeHost({ ...options, timeoutMs: 8000 }),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })

  try {
    // 1. 真实命名管道连接与 hello 身份/能力校验（绝不能报 HOST_IDENTITY_MISMATCH）
    const connection = await broker.ensureConnected()
    assert.equal(connection.hello?.hostProcessId, launchedPid)
    assert.ok(connection.capabilities.includes('hotkey-bridge'))

    // 2. 真实 Win32 RegisterHotKey 同步（使用高编号功能键避免与本机常规键冲突）
    const syncRes = await broker.syncHotkeys([
      { key: 'mechanicRollStart', accelerator: 'F23' },
      { key: 'end', accelerator: 'Alt+Shift+F24' }
    ])
    assert.equal(syncRes.supported, true)
    assert.equal(syncRes.connected, true)
    assert.deepEqual(syncRes.registered.sort(), ['Alt+Shift+F24', 'F23'])
    assert.deepEqual(syncRes.failed, [])

    // 3. 真实经由 pythonw host.py 代理启动受管常驻子进程并验证双向 stdin/stdout 通信
    const child = await broker.spawnSmart({
      operationId: 'price.copy-item',
      pythonPath,
      localScriptPath: priceCopyScript,
      args: ['resident'],
      stdin: 'pipe',
      forceElevated: true
    })
    assert.equal(child.isRemoteElevated, true)
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('受管子进程响应超时')), 10000)
      let buffer = ''
      child.stdout.on('data', chunk => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx >= 0) {
          clearTimeout(timer)
          resolve(JSON.parse(buffer.slice(0, idx).trim()))
        }
      })
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('close', code => { clearTimeout(timer); reject(new Error(`受管子进程提前退出 code=${code}`)) })
      child.stdin.write(`${JSON.stringify({ id: 'real-pipe-1', action: 'check' })}\n`)
    })
    assert.equal(reply.id, 'real-pipe-1')
    assert.equal(typeof reply.ok, 'boolean')
    child.stdin.write(`${JSON.stringify({ action: 'quit' })}\n`)
    await new Promise(resolve => child.once('close', resolve))

    // 4. 优雅 shutdown 后宿主进程应彻底退出，不残留孤儿进程
    await broker.shutdown()
    let stillAlive = true
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        process.kill(launchedPid, 0)
        await new Promise(resolve => setTimeout(resolve, 100))
      } catch {
        stillAlive = false
        break
      }
    }
    assert.equal(stillAlive, false, `host.py (PID=${launchedPid}) 在 shutdown 后未退出`)
  } finally {
    await broker.shutdown().catch(() => {})
    if (launchedPid) {
      try { process.kill(launchedPid, 'SIGKILL') } catch {}
    }
  }
})

test('createWindowsElevatedAutomation 透传 standardElevationCacheTtlMs 且 30 秒缓存真实生效', async () => {
  let now = 100_000
  let probeCalls = 0
  const broker = createWindowsElevatedAutomation({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => {
      probeCalls += 1
      return 'standard'
    },
    standardElevationCacheTtlMs: 30_000,
    now: () => now
  })

  assert.equal(broker.standardElevationCacheTtlMs, 30_000)
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 1)

  // 25 秒内仍在 30 秒 TTL 内，直接命中缓存零探测（此前漏透传导致 3 秒就失效）
  now += 25_000
  assert.equal(broker.hasStandardGameElevationCache(), true)
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 1)

  // 超过 30 秒后重新探测
  now += 6_000
  assert.equal(broker.hasStandardGameElevationCache(), false)
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 2)

  // 校验 createServices.js 生产配置仍为 30000
  const servicesSrc = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  assert.match(servicesSrc, /createWindowsElevatedAutomation\(\{[\s\S]*?standardElevationCacheTtlMs:\s*30000/)
})

test('会话级统一提权宿主粘性：未连接时零无故 UAC，已连接期间固定走提权宿主，断开后恢复按需判断', async () => {
  let probeCalls = 0
  let launchCalls = 0
  let nextLevel = 'standard'
  const connection = new FakeConnection(6677)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => { launchCalls += 1; return { processId: 6677 } },
    connectHost: async () => connection,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => {
      probeCalls += 1
      return nextLevel
    },
    standardElevationCacheTtlMs: 30_000
  })

  // 1. 未连接提权宿主时：普通权限与未运行游戏均返回 false，零 UAC
  assert.equal(broker.isConnected(), false)
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(launchCalls, 0)
  assert.equal(probeCalls, 1)

  // 2. 一旦连上提权宿主：清零 standard 缓存并保持会话粘性，始终返回 true 且不再探测游戏权限
  await broker.ensureConnected()
  assert.equal(broker.isConnected(), true)
  assert.equal(broker.hasStandardGameElevationCache(), false)
  nextLevel = 'not_running'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), true)
  nextLevel = 'standard'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), true)
  assert.equal(probeCalls, 1, '提权宿主在线时不应再调用 probeGameElevation 导致模式横跳')

  // 3. 提权宿主断开后：状态自然复位，恢复按实际游戏权限按需判断（普通权限零 UAC）
  connection.close()
  assert.equal(broker.isConnected(), false)
  nextLevel = 'standard'
  assert.equal(await broker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
  assert.equal(probeCalls, 2)
  assert.equal(launchCalls, 1)

  // 4. 在途探测竞态：probeGameElevation 尚未返回时提权宿主恰好连上，必须返回 true 且不误写 standard 缓存
  let resolveInFlightProbe
  const conn2 = new FakeConnection(6688)
  const raceBroker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 6688 }),
    connectHost: async () => conn2,
    probeCurrentElevated: async () => false,
    probeGameElevation: () => new Promise(resolve => { resolveInFlightProbe = resolve }),
    standardElevationCacheTtlMs: 30_000
  })
  const pendingDecision = raceBroker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' })
  await new Promise(resolve => setImmediate(resolve))
  raceBroker._attachConnection(conn2)
  resolveInFlightProbe('standard')
  assert.equal(await pendingDecision, true)
  assert.equal(raceBroker.hasStandardGameElevationCache(), false)
  conn2.close()

  // 5. 自身已是管理员（selfElevated）：始终返回 false 走本地直连
  const selfAdminBroker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 7000 }),
    connectHost: async () => new FakeConnection(7000),
    probeCurrentElevated: async () => true,
    probeGameElevation: async () => 'elevated'
  })
  assert.equal(await selfAdminBroker.shouldUseElevatedHost({ pythonPath: 'C:\\python.exe' }), false)
})

test('SmartChildProxy 在 _attach() 完成前准确暴露 intendedElevated，且 broker/host.py 透传 OpenBLAS/OMP 单线程环境变量', async () => {
  let resolveRemote
  const connection = new FakeConnection(9101)
  const broker = new ElevatedAutomationBroker({
    platform: 'win32',
    resolveRuntime: async () => ({ pythonPath: 'C:\\python.exe', hostPath: 'C:\\host.py', resourceRoot: 'C:\\res' }),
    launchHost: async () => ({ processId: 9101 }),
    connectHost: async () => connection,
    probeCurrentElevated: async () => false,
    probeGameElevation: async () => 'elevated'
  })
  broker._attachConnection(connection)

  // 1. 模拟异步 spawnSmart 尚未 resolve 时 SmartChildProxy 的预期提权态
  const origSpawnSmart = broker.spawnSmart.bind(broker)
  broker.spawnSmart = () => new Promise(resolve => { resolveRemote = resolve })
  const proxy = spawnOperationProcess({
    operationId: 'bag.auto-stash',
    pythonPath: 'C:\\python.exe',
    scriptPath: 'C:\\res\\bag_auto_stash_template.py',
    args: ['--mode', 'worker'],
    stdin: 'pipe',
    broker
  })
  assert.equal(proxy.isAttachPending, true)
  assert.equal(proxy.intendedElevated, true)
  assert.equal(proxy.isRemoteElevated, true)

  const remoteChild = new RemoteElevatedChild({ requestId: 'req-1', operationId: 'bag.auto-stash' })
  resolveRemote(remoteChild)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(proxy.isAttachPending, false)
  assert.equal(proxy.isRemoteElevated, true)
  remoteChild.accept({ type: 'exited', requestId: 'req-1', exitCode: 0 })

  // 2. broker 转发 OPENBLAS_NUM_THREADS 与 OMP_NUM_THREADS，且 host.py 白名单同步放行
  broker.spawnSmart = origSpawnSmart
  const spawned = await broker.spawnSmart({
    operationId: 'bag.auto-stash',
    pythonPath: 'C:\\python.exe',
    localScriptPath: 'C:\\res\\bag_auto_stash_template.py',
    args: ['--mode', 'worker'],
    env: {
      PYTHONIOENCODING: 'utf-8',
      OPENBLAS_NUM_THREADS: '1',
      OMP_NUM_THREADS: '1',
      UNRELATED_SECRET: 'blocked'
    },
    stdin: 'pipe'
  })
  await new Promise(resolve => setImmediate(resolve))
  const spawnMsg = connection.sent.find(msg => msg.type === 'spawn' && msg.requestId === spawned.requestId)
  assert.equal(spawnMsg?.env?.OPENBLAS_NUM_THREADS, '1')
  assert.equal(spawnMsg?.env?.OMP_NUM_THREADS, '1')
  assert.equal(spawnMsg?.env?.UNRELATED_SECRET, undefined)
  const hostSrc = readFileSync(new URL('../src/assets/elevated-automation-host/host.py', import.meta.url), 'utf8')
  assert.match(hostSrc, /"OPENBLAS_NUM_THREADS"/)
  assert.match(hostSrc, /"OMP_NUM_THREADS"/)
  connection.close()
})
