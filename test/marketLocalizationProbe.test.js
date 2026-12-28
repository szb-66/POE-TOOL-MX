import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  MarketLocalizationService,
  DEFAULT_ACTIVE_POLL_MS,
  DEFAULT_IDLE_POLL_MIN_MS,
  DEFAULT_IDLE_POLL_MAX_MS
} from '../electron/modules/marketLocalization/service.js'
import {
  probeGameProcesses,
  parseTasklistGameProcesses,
  decodeTasklistStdout
} from '../electron/modules/localization/steam.js'
import {
  createClientProcessProbeClient,
  resolveClientProcessProbeScriptPath
} from '../electron/modules/clientEvents/processDetection.js'
import { detectPythonPath } from '../electron/modules/python/detector.js'
import { marketStructureProof } from './fixtures/marketRuntime.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

function createMarketFixture(t, extraOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-market-probe-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const executable = path.join(root, 'LocalizationHelper.exe')
  const catalogPath = path.join(root, 'catalog.json')
  fs.writeFileSync(executable, 'fixture')
  fs.writeFileSync(path.join(root, 'MarketLocalizationHook.dll'), 'fixture')
  const profilePath = path.join(root, 'market-compatibility.json')
  fs.writeFileSync(profilePath, JSON.stringify({
    schemaVersion: 1,
    game: 'poe1',
    buildId: '26694821',
    gameVersion: '3.30.0b',
    validatedInGame: true,
    sha256: '7f762cadbe0a7315091e105121010d2f35296db8046294e0bf49aacfff67db3c',
    ...marketStructureProof()
  }))
  fs.writeFileSync(path.join(root, 'market-dependencies.json'), JSON.stringify({
    protocolVersion: 1,
    dllSha256: createHash('sha256').update('fixture').digest('hex'),
    profileSha256: createHash('sha256').update(fs.readFileSync(profilePath)).digest('hex')
  }))
  fs.writeFileSync(catalogPath, JSON.stringify({
    schemaVersion: 1,
    game: 'poe1',
    sourceLocale: 'fr',
    buildId: '26694821',
    gameVersion: '3.30.0b',
    executableSha256: '7f762cadbe0a7315091e105121010d2f35296db8046294e0bf49aacfff67db3c',
    localizationReleaseId: 'release-one',
    rules: [{ section: 'filters', field: 'title', id: 'type', cn: '类型筛选', tw: '類型篩選' }]
  }))

  let clock = 10_000
  const timers = new Set()
  const scheduledDelays = []
  const calls = []
  let processes = []
  let probeCount = 0
  let snapshot = { state: 'active', pid: 4242, mode: 'simplified' }
  const host = {
    async request(operation, input) {
      calls.push([operation, input])
      return structuredClone(snapshot)
    },
    async close() {
      calls.push(['close'])
    }
  }
  const managed = {
    mode: 'simplified',
    gameDirectory: root,
    resourceVersion: 'release-one',
    mappingState: 'active'
  }
  const service = new MarketLocalizationService({
    executable,
    catalogPath,
    storageRoot: root,
    serverId: 'international',
    platform: 'win32',
    localization: { getStatus: () => ({ ...managed }) },
    processProbe: async () => {
      probeCount += 1
      return processes
    },
    hostFactory: () => host,
    now: () => clock,
    setTimeoutFn: (callback, delay) => {
      const timer = { callback, delay, unref() {} }
      timers.add(timer)
      scheduledDelays.push(delay)
      return timer
    },
    clearTimeoutFn: timer => {
      timers.delete(timer)
    },
    ...extraOptions
  })
  t.after(() => service.shutdown())

  return {
    service,
    timers,
    scheduledDelays,
    calls,
    get clock() { return clock },
    set clock(value) { clock = value },
    advanceClock(ms) { clock += ms },
    get probeCount() { return probeCount },
    set processes(value) { processes = value },
    set snapshot(value) { snapshot = value },
    async fireNextTimer() {
      const timer = [...timers][0]
      assert.ok(timer, 'expected an armed timer')
      timers.delete(timer)
      clock += Math.max(0, Number(timer.delay) || 0)
      timer.callback()
      await service.pollTask
      await flush()
      return timer.delay
    }
  }
}

test('源码级回归：steam.js 与 marketLocalization/service.js 彻底零 powershell.exe，且引导层完成常驻探针与前台事件接线', () => {
  const steamSrc = fs.readFileSync(new URL('../electron/modules/localization/steam.js', import.meta.url), 'utf8')
  const marketSrc = fs.readFileSync(new URL('../electron/modules/marketLocalization/service.js', import.meta.url), 'utf8')
  const createServicesSrc = fs.readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const registerAllIpcSrc = fs.readFileSync(new URL('../electron/bootstrap/registerAllIpc.js', import.meta.url), 'utf8')

  assert.doesNotMatch(steamSrc, /powershell\.exe|Get-Process|Get-CimInstance/i, 'steam.js 不得残留 PowerShell 进程拉起')
  assert.doesNotMatch(marketSrc, /powershell\.exe/i, 'marketLocalization/service.js 不得调用 powershell.exe')
  assert.match(createServicesSrc, /container\.marketLocalization\?\.setProbeClient\?\.\(clientProcessProbe\)/)
  assert.match(registerAllIpcSrc, /services\.marketLocalization\?\.notifyGameActivity\?\.\(\{\s*source:\s*'foreground',\s*game,\s*processName,\s*pid\s*\}\)/)
})

test('未附着游戏期间使用常驻 probeClient 零 powershell 轮询，并按 5s -> 7.5s -> 10s 温和退避', async t => {
  const probeClientCalls = []
  const fakeProbeClient = {
    async detectSessions() {
      probeClientCalls.push(Date.now())
      return []
    }
  }
  const f = createMarketFixture(t, {
    processProbe: null,
    probeClient: fakeProbeClient
  })

  await f.service.enable()
  assert.equal(f.service.getStatus().state, 'waiting')
  assert.equal(probeClientCalls.length, 1)
  assert.deepEqual(f.scheduledDelays, [DEFAULT_IDLE_POLL_MIN_MS])

  // 连续 3 次空闲退避：5000 -> 7500 -> 10000 -> 10000
  await f.fireNextTimer()
  assert.equal(f.scheduledDelays.at(-1), 7500)
  await f.fireNextTimer()
  assert.equal(f.scheduledDelays.at(-1), DEFAULT_IDLE_POLL_MAX_MS)
  await f.fireNextTimer()
  assert.equal(f.scheduledDelays.at(-1), DEFAULT_IDLE_POLL_MAX_MS)
  assert.equal(probeClientCalls.length, 4)
  assert.deepEqual(f.calls, [])
})

test('前台/进程事件驱动立即唤醒探测并附着 MarketHostClient，断开后清理并恢复温和退避', async t => {
  let subscriber = null
  let unsubscribed = 0
  const f = createMarketFixture(t, {
    subscribeGameEvents: listener => {
      subscriber = listener
      return () => {
        unsubscribed += 1
        subscriber = null
      }
    }
  })

  await f.service.enable()
  assert.equal(typeof subscriber, 'function', '启用后应注册游戏进程事件订阅')
  // 推至 10s 退避态
  await f.fireNextTimer()
  await f.fireNextTimer()
  assert.equal(f.scheduledDelays.at(-1), DEFAULT_IDLE_POLL_MAX_MS)
  assert.equal(f.timers.size, 1)

  // PoE2 或切出游戏事件不误唤醒
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: false, processName: 'chrome.exe', pid: 100 }), false)
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExile2Steam.exe', pid: 7777 }), false)
  assert.equal([...f.timers][0].delay, DEFAULT_IDLE_POLL_MAX_MS)

  // 游戏启动并切到前台，立刻取消 10s 长定时器并以 0ms 唤醒探测
  f.advanceClock(2000)
  f.processes = [4242]
  subscriber({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 4242 })
  assert.equal(f.timers.size, 1)
  assert.equal([...f.timers][0].delay, 0, '新游戏进程出现应立即缩短等待并触发探测')

  await f.fireNextTimer()
  assert.equal(f.service.getStatus().state, 'active')
  assert.equal(f.service.getStatus().pid, 4242)
  assert.deepEqual(f.calls.map(c => c[0]), ['enable'])
  assert.equal(f.scheduledDelays.at(-1), DEFAULT_ACTIVE_POLL_MS, '附着期间应保持 1s 本地管道心跳')

  // 活跃期间的前台切换不会打断管道心跳
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 4242 }), false)
  assert.equal([...f.timers][0].delay, DEFAULT_ACTIVE_POLL_MS)

  // 游戏退出后断开 host 清理状态，并重新进入 5s 起步温和退避
  f.snapshot = { state: 'disabled', reason: '游戏已退出' }
  f.processes = []
  await f.fireNextTimer()
  assert.equal(f.service.getStatus().state, 'waiting')
  assert.equal(f.service.getStatus().pid, null)
  assert.deepEqual(f.calls.map(c => c[0]), ['enable', 'status', 'close'])
  assert.equal(f.scheduledDelays.at(-1), DEFAULT_IDLE_POLL_MIN_MS)

  // 停止与销毁彻底释放定时器与事件监听
  await f.service.disable()
  assert.equal(unsubscribed, 1)
  assert.equal(subscriber, null)
  assert.equal(f.timers.size, 0)
  // 停止后再收到事件也不会重新调度任何定时器
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 9999 }), false)
  assert.equal(f.timers.size, 0)
})

test('blockedPids 过滤与事件冷却防抖：已阻塞旧进程切前台不触发重复探测，高频事件遵守最小冷却', async t => {
  const f = createMarketFixture(t, { eventTriggerMinIntervalMs: 1000 })
  f.processes = [5001]
  f.snapshot = { state: 'active', pid: 5001, mode: 'simplified' }
  await f.service.enable()
  // 首次 resume 模拟未加载组件，标记 5001 为 blocked
  f.service.hostFactory = () => ({
    async request(op) {
      f.calls.push([op])
      throw Object.assign(new Error('需重启游戏'), { code: 'MARKET_RESUME_UNAVAILABLE' })
    },
    async close() {
      f.calls.push(['close'])
    }
  })
  await f.fireNextTimer()
  assert.equal(f.service.getStatus().state, 'waiting')
  assert.equal(f.service.getStatus().restartRequired, true)
  const longDelay = [...f.timers][0].delay
  assert.ok(longDelay >= DEFAULT_IDLE_POLL_MIN_MS)

  // 旧 PID 反复切前台被直接忽略，不打断退避定时器
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 5001 }), false)
  assert.equal([...f.timers][0].delay, longDelay)

  // 新 PID 在刚探测完 300ms 时到达，应按剩余冷却 700ms 调度而非瞬间高频刷屏
  f.advanceClock(300)
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 6002 }), true)
  assert.equal([...f.timers][0].delay, 700)
})

test('shutdown 时彻底释放定时器与事件订阅，并中断进行中探测不泄漏后续调度', async t => {
  let releaseProbe
  const probeEntered = new Promise(resolve => {
    releaseProbe = resolve
  })
  let resolveSlowProbe
  let unsubscribed = 0
  let callIndex = 0

  const f = createMarketFixture(t, {
    processProbe: async () => {
      callIndex += 1
      if (callIndex === 1) return []
      releaseProbe()
      return await new Promise(resolve => {
        resolveSlowProbe = resolve
      })
    },
    subscribeGameEvents: () => () => {
      unsubscribed += 1
    }
  })

  await f.service.enable()
  // 启动第 2 次 tick 并悬停在 processProbe
  const timer = [...f.timers][0]
  f.timers.delete(timer)
  timer.callback()
  await probeEntered

  // 探测进行中收到事件，然后立刻 shutdown
  assert.equal(f.service.notifyGameActivity({ source: 'foreground', game: true, processName: 'PathOfExileSteam.exe', pid: 8888 }), true)
  const shuttingDown = f.service.shutdown()
  assert.equal(unsubscribed, 1, 'shutdown 应立即释放外部事件订阅')
  assert.equal(f.timers.size, 0, 'shutdown 应立即清除挂起定时器')

  resolveSlowProbe([8888])
  await shuttingDown
  await flush()
  assert.equal(f.timers.size, 0, 'shutdown 完成后绝不残留新定时器')
  assert.deepEqual(f.calls, [], 'shutdown 期间不应再附着新进程')
})

test('probeGameProcesses 降级链路与内置 client_process_probe.py 实测：零 PowerShell 且单 worker 复用', async t => {
  // 1. probeClient 故障时平滑降级到 tasklist.exe（绝不调用 powershell.exe）
  let probeClientAttempts = 0
  const fallbackBinaries = []
  const fallbackPids = await probeGameProcesses({
    platform: 'win32',
    probeClient: {
      async detectSessions() {
        probeClientAttempts += 1
        throw new Error('worker crashed')
      }
    },
    execFileImpl: async (file, args) => {
      fallbackBinaries.push({ file, args })
      return { stdout: '"PathOfExileSteam.exe","31337","Console","1","800,000 K"\r\n' }
    }
  })
  assert.equal(probeClientAttempts, 1, '应先尝试常驻 probeClient 再降级')
  assert.deepEqual(fallbackPids, [31337])
  assert.equal(fallbackBinaries.length, 1)
  assert.equal(fallbackBinaries[0].file, 'tasklist.exe')
  assert.equal(parseTasklistGameProcesses('ERROR: Access denied'), null)

  // 2. 在 Windows 本机且 Python 可用时，真实运行常驻 client_process_probe.py worker 连续 3 次探测
  if (process.platform !== 'win32') return
  const pythonPath = detectPythonPath()
  const scriptPath = resolveClientProcessProbeScriptPath()
  if (!pythonPath || !scriptPath) return

  const client = createClientProcessProbeClient({ pythonPath, scriptPath, timeoutMs: 8000 })
  t.after(() => client.close())
  const r1 = await probeGameProcesses({ platform: 'win32', probeClient: client })
  const r2 = await probeGameProcesses({ platform: 'win32', probeClient: client })
  const r3 = await probeGameProcesses({ platform: 'win32', probeClient: client })
  assert.ok(Array.isArray(r1) && Array.isArray(r2) && Array.isArray(r3))
  const stats = client.getStats()
  assert.equal(stats.spawnCount, 1, '连续 3 次探测必须复用同一个常驻轻量 worker，spawnCount === 1')
})

test('[P1-1] tasklist.exe fallback 使用 buffer 解码兼容 CP936/GBK 字节流与真实中文 Windows 输出', async () => {
  // 真实中文 Windows CP936/GBK 字节流："信息: 没有运行的任务匹配指定标准。\r\n"
  const gbkNoTasksBuffer = Buffer.from(
    'd0c5cfa23a20c3bbd3d0d4cbd0d0b5c4c8cecef1c6a5c5e4d6b8b6a8b1ead7bca1a30d0a',
    'hex'
  )
  assert.match(decodeTasklistStdout(gbkNoTasksBuffer), /^信息: 没有运行的任务匹配指定标准。/)

  let capturedOptions = null
  const noTasksResult = await probeGameProcesses({
    platform: 'win32',
    execFileImpl: async (file, args, options) => {
      assert.equal(file, 'tasklist.exe')
      assert.deepEqual(args, ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq PathOfExile*'])
      capturedOptions = options
      return { stdout: gbkNoTasksBuffer }
    }
  })
  assert.equal(capturedOptions?.encoding, 'buffer', 'tasklist.exe 必须按 buffer 读取以避免 CP936 乱码')
  assert.deepEqual(noTasksResult, [], 'CP936/GBK 无进程提示应稳定返回空数组 []')

  // 含非 UTF-8 GBK 字节（如本地化会话名）的进程 CSV 列表 + 排除 PoE2 + 去重
  const gbkSessionName = Buffer.from('bfd8d6c6cca8', 'hex') // GBK "控制台"
  const gbkProcessCsv = Buffer.concat([
    Buffer.from('"PathOfExileSteam.exe","24680","', 'ascii'),
    gbkSessionName,
    Buffer.from('","1","1,234,567 K"\r\n"PathOfExile2Steam.exe","99999","', 'ascii'),
    gbkSessionName,
    Buffer.from('","1","2,000,000 K"\r\n"PathOfExile_x64.exe","13579","', 'ascii'),
    gbkSessionName,
    Buffer.from('","1","987,654 K"\r\n', 'ascii')
  ])
  const parsedPids = await probeGameProcesses({
    platform: 'win32',
    execFileImpl: async () => ({ stdout: gbkProcessCsv })
  })
  assert.deepEqual(parsedPids, [24680, 13579])

  // GBK 错误输出："错误: 拒绝访问\r\n" 必须严格返回 null，不可误判为空进程列表
  const gbkErrorBuffer = Buffer.from('b4edcef33a20bedcbeb8b7c3ceca0d0a', 'hex')
  assert.match(decodeTasklistStdout(gbkErrorBuffer), /^错误:/)
  assert.equal(parseTasklistGameProcesses(gbkErrorBuffer), null)

  // 本机真实 Windows tasklist.exe fallback 端到端实跑（强制 probeClient 失败落到真实 tasklist.exe）
  if (process.platform === 'win32') {
    const liveFallback = await probeGameProcesses({
      platform: 'win32',
      probeClient: {
        async detectSessions() {
          throw new Error('force real tasklist fallback')
        }
      }
    })
    assert.ok(Array.isArray(liveFallback), '真实 Windows tasklist.exe fallback 必须返回数组而非 null')
    assert.ok(liveFallback.every(pid => Number.isSafeInteger(pid) && pid > 0))
  }
})

test('[P1-2] 从 error 态重新 enable() 会先清理旧 generation 定时器，后台轮询继续触发并恢复附着', async t => {
  const f = createMarketFixture(t)
  await f.service.enable()
  assert.equal(f.service.getStatus().state, 'waiting')
  assert.equal(f.timers.size, 1)

  // 制造一次探测失败，使服务进入 error 态（enabled=false, autoEnabled=true）并挂载旧 generation 的退避定时器
  f.processes = null
  await f.fireNextTimer()
  assert.equal(f.service.getStatus().state, 'error')
  assert.equal(f.service.getStatus().enabled, false)
  assert.equal(f.service.getStatus().autoEnabled, true)
  assert.equal(f.timers.size, 1)
  const staleTimer = [...f.timers][0]

  // 探测恢复正常后手动重新 enable()
  f.processes = []
  await f.service.enable()
  assert.equal(f.service.getStatus().state, 'waiting')
  assert.equal(f.service.getStatus().enabled, true)
  assert.equal(f.timers.size, 1, 're-enable 后必须挂载新 generation 的轮询定时器')
  const freshTimer = [...f.timers][0]
  assert.notEqual(freshTimer, staleTimer, '旧 generation 的残留定时器必须被清除而非阻塞新调度')

  // 新游戏进程启动，触发新定时器后后台轮询必须正常附着 MarketHostClient
  f.processes = [7070]
  f.snapshot = { state: 'active', pid: 7070, mode: 'simplified' }
  await f.fireNextTimer()
  assert.equal(f.service.getStatus().state, 'active')
  assert.equal(f.service.getStatus().pid, 7070)
  assert.deepEqual(f.calls.map(call => call[0]), ['enable'])
})
