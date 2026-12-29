import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_GAME_WINDOW_PROCESS_NAMES,
  DEFAULT_GAME_WINDOW_TITLES,
  GAME_WINDOW_DEFAULTS_SCHEMA_VERSION,
  isExcludedPoe2WindowTitle,
  isGameWindowCandidate,
  isGameWindowProcessName,
  isGameWindowTitle,
  mergeBuiltinGameWindowProcessNames,
  mergeBuiltinGameWindowTitles
} from '../shared/gameWindowTitles.js'
import { SERVERS } from '../shared/serverMode.js'
import { detectGameServerMismatch } from '../shared/gameServerMismatch.js'
import {
  DEFAULT_GAME_NOT_RUNNING_MESSAGE,
  GAME_WINDOW_DIAGNOSTIC_REASONS,
  POE2_UNSUPPORTED_MESSAGE,
  diagnoseUnmatchedGameWindows
} from '../shared/gameWindowDiagnostics.js'
import { GameWindowTitleRegistry } from '../electron/modules/system/gameWindowTitles.js'
import { createCachedGameDpiDetector, detectGameDpi } from '../electron/modules/system/gameDpi.js'
import { evaluateGameWindow } from '../electron/modules/system/health.js'
import {
  WINDOW_ACTIVATION_CODES,
  WindowActivationService,
  activateWindowsGameWindow,
  refineUnmatchedActivationFailure
} from '../electron/modules/window/activation.js'
import { OnboardingTelemetryService } from '../electron/modules/onboardingTelemetry/service.js'
import { evaluateGameConnection } from '../src/stores/globalActivity.js'
import { detectClientProcesses } from '../electron/modules/clientEvents/processDetection.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepo = relative => readFileSync(path.join(ROOT, relative), 'utf8')

function resolvePythonBin() {
  const candidates = [
    process.env.POE_PYTHON_PATH,
    path.join(ROOT, 'build', 'python-runtime', 'python.exe'),
    'python',
    'python3'
  ].filter(Boolean)
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-c', 'print("ok")'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
      return bin
    } catch {
      continue
    }
  }
  return null
}

// =========================================================================
// 1. P0-1: 15 秒缓存失效、force: true 透传、并发竞态修复、状态同步与后台检测
// =========================================================================

test('P0-1: createCachedGameDpiDetector 缓存与 invalidate 配合 force:true 立即读取最新结果', async () => {
  let now = 1000
  let calls = 0
  let nextResult = { found: false, error: DEFAULT_GAME_NOT_RUNNING_MESSAGE }
  const detector = createCachedGameDpiDetector(async () => {
    calls += 1
    return nextResult
  }, { cacheDurationMs: 15000, now: () => now })

  // 首次返回未找到并缓存
  const first = await detector()
  assert.equal(first.found, false)
  assert.equal(calls, 1)

  // 3 秒后未失效仍命中旧缓存
  now += 3000
  nextResult = { found: true, dpi: 144, scaleFactor: 1.5, windowTitle: '流放之路', displayMode: 'borderless' }
  const cached = await detector()
  assert.equal(cached.found, false)
  assert.equal(calls, 1)

  // 手动刷新先 invalidate 再探测，立刻拿到最新结果
  detector.invalidate()
  const fresh = await detector()
  assert.equal(fresh.found, true)
  assert.equal(fresh.windowTitle, '流放之路')
  assert.equal(calls, 2)
})

test('P0-1: 前端刷新入口与主进程 IPC 全部消除缓存竞态与状态割裂，并启用待连接低频轮询', () => {
  const settingsStore = readRepo('src/domains/settings/settingsStore.js')
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')
  const systemPanel = readRepo('src/domains/settings/panels/SystemSettingsPanel.vue')
  const palette = readRepo('src/components/Layout/QuickCommandPalette.vue')
  const mainRuntime = readRepo('src/startup/mainRuntime.js')
  const scriptService = readRepo('src/utils/scriptService.js')
  const systemIpc = readRepo('electron/modules/ipc/system.js')

  // settingsStore 支持 force/silent 透传并在 refreshDpiScale 中同步 applyGameDisplayMode
  assert.match(settingsStore, /async function refreshDpiScale\(\{\s*force = false,\s*silent = false\s*\} = \{\}\)/)
  assert.match(settingsStore, /async function refreshGameDisplayMode\(\{\s*force = false\s*\} = \{\}\)/)
  assert.match(settingsStore, /detectGameDpi\(force \? \{ force: true \} : undefined\)/)
  assert.match(settingsStore, /async function refreshDpiScale[\s\S]*?applyGameDisplayMode\(result\)/)

  // TitleBar 串行先 force:true 刷新再同步 serverMismatch，不再 Promise.allSettled 并发竞态
  assert.match(titleBar, /refreshDpiScale\(\{\s*force:\s*true\s*\}\)/)
  assert.match(titleBar, /refreshGameDisplayMode\(\{\s*force:\s*true\s*\}\)/)
  assert.doesNotMatch(titleBar, /Promise\.allSettled\(\[\s*settingsStore\.refreshDpiScale\(\)/)

  // 设置页、命令面板均传 force: true
  assert.match(systemPanel, /refreshDpiScale\(\{\s*force:\s*true\s*\}\)/)
  assert.match(palette, /refreshDpiScale\(\{\s*force:\s*true\s*\}\)/)

  // ipc/system.js 更新标题或进程名后立刻 invalidate 15s 缓存
  assert.match(systemIpc, /system-update-game-window-titles[\s\S]*?gameWindowTitles\.update\(titles\)[\s\S]*?detectDpi\.invalidate\(\)/)
  assert.match(systemIpc, /system-update-game-window-process-names[\s\S]*?gameWindowTitles\.updateProcessNames\(processNames\)[\s\S]*?detectDpi\.invalidate\(\)/)

  // mainRuntime focus 同步全部状态 + 待连接 8s 低频静默自动检测 + visibilitychange 启停
  assert.match(mainRuntime, /GAME_WAIT_POLL_INTERVAL_MS\s*=\s*8000/)
  assert.match(mainRuntime, /visibilitychange/)
  assert.match(mainRuntime, /syncGameWindowState\(\{\s*force:\s*true,\s*silent:\s*true\s*\}\)/)
  assert.match(scriptService, /refreshGameDisplayMode\(\{\s*force:\s*Boolean\(state\.gameForeground\)\s*\}\)/)
})

// =========================================================================
// 2. P0-2: OpenProcess(0x1000) 失败时 CreateToolhelp32Snapshot 免句柄降级打通提权
// =========================================================================

test('P0-2: 全部窗口枚举/查询脚本具备 CreateToolhelp32Snapshot 免句柄降级', () => {
  for (const relative of [
    'src/assets/elevated-automation-host/activate_game_window.py',
    'electron/modules/system/gameDpi.js',
    'electron/modules/window/activation.js',
    'src/assets/scripts/poe_runtime_common.py'
  ]) {
    const content = readRepo(relative)
    assert.match(content, /CreateToolhelp32Snapshot/, `${relative} 缺少 CreateToolhelp32Snapshot`)
    assert.match(content, /Process32FirstW/, `${relative} 缺少 Process32FirstW`)
    assert.match(content, /Process32NextW/, `${relative} 缺少 Process32NextW`)
  }
})

test('P0-2: Python 实测 OpenProcess 返回 ACCESS_DENIED 时 Toolhelp32 降级恢复 exit 24 提权分流', () => {
  const pythonBin = resolvePythonBin()
  assert.ok(pythonBin, '测试环境应具备可用 Python 3 解释器')

  const hostDir = path.join(ROOT, 'src', 'assets', 'elevated-automation-host')
  const scriptsDir = path.join(ROOT, 'src', 'assets', 'scripts')
  const output = execFileSync(pythonBin, ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(hostDir)})
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
import activate_game_window as act
import poe_runtime_common as common

# 1. 模拟 OpenProcess(0x1000) 返回 NULL（ACCESS_DENIED=5） -> open_and_query 返回 ("", "")
#    Toolhelp32 降级查到 PathOfExile_x64Tencent.exe
exe_path, proc_name = act.resolve_process_identity_with_fallback(
    4321,
    open_and_query=lambda _pid: ("", ""),
    toolhelp_lookup=lambda pid: "PathOfExile_x64Tencent.exe" if pid == 4321 else "",
)

# 2. 降级得到合法游戏进程名后进入候选池并触发 is_elevated -> True -> 返回退出码 24 (privilege-mismatch)，而非 23！
code_elevated, selected_elevated, _ = act.select_candidate_or_failure_code(
    visible_windows=[{
        "hwnd": 9001,
        "title": "流放之路",
        "processName": proc_name,
        "pid": 4321,
        "minimized": False,
        "foreground": False,
        "area": 1920 * 1080,
    }],
    titles=["流放之路", "Path of Exile"],
    process_names=["PathOfExile_x64.exe", "PathOfExile_x64Tencent.exe"],
    current_elevated=False,
    is_elevated_fn=lambda pid: True if pid == 4321 else False,
)

# 3. 仅运行 PoE 2 时返回专用退出码 27
code_poe2, _, meta_poe2 = act.select_candidate_or_failure_code(
    visible_windows=[{
        "hwnd": 9002,
        "title": "流放之路：降临",
        "processName": "PathOfExile2_x64.exe",
        "pid": 5432,
        "minimized": False,
        "foreground": True,
        "area": 2560 * 1440,
    }],
    titles=["流放之路", "Path of Exile"],
    process_names=["PathOfExile_x64.exe"],
    current_elevated=False,
    is_elevated_fn=lambda _pid: False,
)

# 4. poe_runtime_common.query_process_image_name 在 OpenProcess 返回 0 时走 Toolhelp32 降级
class FakeKernel32:
    def OpenProcess(self, *_args):
        return 0
class FakeApi:
    kernel32 = FakeKernel32()

orig_get_api = common.get_win32_api
orig_toolhelp = common.query_process_name_via_toolhelp
try:
    common.get_win32_api = lambda: FakeApi()
    common.query_process_name_via_toolhelp = lambda pid, api=None: "pathofexile_x64.exe" if pid == 7788 else ""
    common_fallback_name = common.query_process_image_name(7788)
finally:
    common.get_win32_api = orig_get_api
    common.query_process_name_via_toolhelp = orig_toolhelp

print(json.dumps({
    "proc_name": proc_name,
    "code_elevated": code_elevated,
    "code_poe2": code_poe2,
    "poe2_reason": meta_poe2.get("reason") if meta_poe2 else "",
    "common_fallback_name": common_fallback_name,
}, ensure_ascii=False))
`], { encoding: 'utf8', windowsHide: true, timeout: 5000 })

  const result = JSON.parse(output.trim())
  assert.equal(result.proc_name, 'PathOfExile_x64Tencent.exe')
  assert.equal(result.code_elevated, 24, '句柄保护但 Toolhelp32 匹配成功时必须返回 24 触发提权，绝不能返回 23')
  assert.equal(result.code_poe2, 27, '仅运行 PoE 2 应返回专用退出码 27')
  assert.equal(result.poe2_reason, 'poe2-unsupported')
  assert.equal(result.common_fallback_name, 'pathofexile_x64.exe')
})

// =========================================================================
// 3. P0-3 & P1-5: 诊断分流（PoE 2 / 区服错配 / 云游戏 / 未知进程 / 浏览器排除）与遥测门控
// =========================================================================

test('P0-3 & P1-5: diagnoseUnmatchedGameWindows 与 detectGameDpi 精准分流并排除浏览器误报', async () => {
  // 1) 流放之路 2
  const poe2 = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    currentServerId: 'cn',
    execFileImpl: async () => ({
      stdout: JSON.stringify([
        { title: '流放之路：降临', processName: 'PathOfExile2_x64.exe', foreground: true, minimized: false, area: 2560 * 1440, dpi: 96 }
      ])
    })
  })
  assert.equal(poe2.found, false)
  assert.equal(poe2.poe2Detected, true)
  assert.equal(poe2.diagnosticReason, GAME_WINDOW_DIAGNOSTIC_REASONS.POE2_UNSUPPORTED)
  assert.equal(poe2.error, POE2_UNSUPPORTED_MESSAGE)

  // 2) 浏览器观看流放之路 1/2 B 站视频绝不误报为 PoE 2 或未知进程
  const browserOnly = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    currentServerId: 'cn',
    execFileImpl: async () => ({
      stdout: JSON.stringify([
        { title: '流放之路：降临 实机演示 - 哔哩哔哩 - Google Chrome', processName: 'chrome.exe', foreground: true, minimized: false, area: 1920 * 1080, dpi: 96 },
        { title: '流放之路 S28 开荒攻略 - Microsoft Edge', processName: 'msedge.exe', foreground: false, minimized: false, area: 1920 * 1080, dpi: 96 },
        { title: '流放之路 新手教学', processName: 'bilibili.exe', foreground: false, minimized: false, area: 1280 * 720, dpi: 96 }
      ])
    })
  })
  assert.equal(browserOnly.found, false)
  assert.equal(browserOnly.poe2Detected, false)
  assert.equal(browserOnly.diagnosticReason, GAME_WINDOW_DIAGNOSTIC_REASONS.NOT_RUNNING)
  assert.equal(browserOnly.error, DEFAULT_GAME_NOT_RUNNING_MESSAGE)

  // 3) 国际服助手运行国服客户端 -> 区服错配明确提示
  const mismatch = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    currentServerId: 'international',
    gameWindowTitles: SERVERS.international.windowTitles,
    execFileImpl: async () => ({
      stdout: JSON.stringify([
        { title: '流放之路', processName: 'PathOfExile_x64.exe', foreground: true, minimized: false, area: 1920 * 1080, dpi: 96 }
      ])
    })
  })
  assert.equal(mismatch.found, false)
  assert.equal(mismatch.diagnosticReason, GAME_WINDOW_DIAGNOSTIC_REASONS.SERVER_MISMATCH)
  assert.equal(mismatch.error, '检测到正在运行国服游戏客户端，当前助手为国际服模式，请在顶部切换区服')

  // 4) 云游戏 / 远程串流容器（START.exe / CloudGame / Parsec / WeGame 等）
  for (const proc of ['START.exe', 'CloudGameClient.exe', 'Parsec.exe', 'Moonlight.exe', 'SunloginClient.exe', 'ToDesk.exe', 'WeGame.exe']) {
    const cloud = diagnoseUnmatchedGameWindows({
      candidates: [{ title: '流放之路', processName: proc, foreground: true, minimized: false, area: 1920 * 1080 }]
    })
    assert.equal(cloud.reason, GAME_WINDOW_DIAGNOSTIC_REASONS.CLOUD_GAME_UNSUPPORTED, `${proc} 应识别为云游戏/串流`)
    assert.equal(cloud.message, `检测到云游戏或远程串流窗口（${proc}），流放助手需在本地运行《流放之路 1》客户端`)
  }

  // 5) 未知本地进程（标题匹配但进程名不在白名单）
  const unknownProc = diagnoseUnmatchedGameWindows({
    candidates: [{ title: 'Path of Exile', processName: 'PathOfExile_Custom.exe', foreground: true, minimized: false, area: 1920 * 1080 }]
  })
  assert.equal(unknownProc.reason, GAME_WINDOW_DIAGNOSTIC_REASONS.PROCESS_NOT_WHITELISTED)
  assert.equal(
    unknownProc.message,
    '检测到标题匹配窗口但进程名（PathOfExile_Custom.exe）不在默认白名单，可在「设置 → 系统 → 游戏窗口名称」中添加'
  )

  // 6) 健康检查面板与顶栏胶囊正确展示诊断态
  const healthPoe2 = evaluateGameWindow(poe2)
  assert.equal(healthPoe2.status, 'attention')
  assert.equal(healthPoe2.diagnosticReason, 'poe2-unsupported')
  assert.match(healthPoe2.text, /流放之路 2/)

  const capsulePoe2 = evaluateGameConnection({
    poe2Detected: true,
    diagnosticReason: 'poe2-unsupported',
    diagnosticMessage: POE2_UNSUPPORTED_MESSAGE,
    diagnosticWindowTitle: '流放之路：降临'
  })
  assert.equal(capsulePoe2.tone, 'warning')
  assert.equal(capsulePoe2.label, '不支持流放2')
  assert.equal(capsulePoe2.windowTitle, '流放之路：降临')

  const capsuleCloud = evaluateGameConnection({
    diagnosticReason: 'cloud-game-unsupported',
    diagnosticProcessName: 'START.exe',
    diagnosticWindowTitle: '流放之路'
  })
  assert.equal(capsuleCloud.tone, 'warning')
  assert.equal(capsuleCloud.label, '不支持云游戏')
  assert.match(capsuleCloud.detail, /START\.exe/)
})

test('P0-3 & P1-5: WindowActivationService 精细分流且 PoE 2 / 区服错配不污染 GAME_NOT_DETECTED 遥测', async () => {
  const notFoundEvents = []
  const registry = {
    getTitles: () => [...SERVERS.international.windowTitles],
    getProcessNames: () => [...DEFAULT_GAME_WINDOW_PROCESS_NAMES]
  }

  let mockExitCode = 27
  let mockStdout = JSON.stringify({
    reason: 'poe2-unsupported',
    windowTitle: 'Path of Exile 2',
    processName: 'PathOfExile2Steam.exe',
    candidates: [{ title: 'Path of Exile 2', processName: 'PathOfExile2Steam.exe', foreground: true, minimized: false, area: 2560 * 1440 }]
  })

  const service = new WindowActivationService({
    gameWindowRegistry: registry,
    pythonPathProvider: () => 'python.exe',
    currentServerIdProvider: () => 'international',
    platform: 'win32',
    onGameNotFound: payload => notFoundEvents.push(payload),
    execFileImpl: (_bin, _args, _opts, cb) => {
      cb(Object.assign(new Error('exit'), { code: mockExitCode }), mockStdout)
    }
  })

  // 1) PoE 2 -> poe2-unsupported，不计入 GAME_NOT_DETECTED
  const poe2Res = await service.activateGame({ source: 'screen-picker' })
  assert.equal(poe2Res.success, false)
  assert.equal(poe2Res.code, WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED)
  assert.equal(service.gameFailureMessage(poe2Res.code), POE2_UNSUPPORTED_MESSAGE)
  assert.equal(notFoundEvents.length, 0)

  // 2) 国际服助手开了国服客户端 -> server-mismatch，不计入 GAME_NOT_DETECTED
  mockExitCode = 23
  mockStdout = JSON.stringify({
    candidates: [{ title: '流放之路', processName: 'PathOfExile_x64.exe', foreground: true, minimized: false, area: 1920 * 1080 }]
  })
  const mismatchRes = await service.activateGame({ source: 'screen-picker' })
  assert.equal(mismatchRes.success, false)
  assert.equal(mismatchRes.code, WINDOW_ACTIVATION_CODES.SERVER_MISMATCH)
  assert.equal(
    service.gameFailureMessage(mismatchRes.code),
    '检测到正在运行国服游戏客户端，当前助手为国际服模式，请在顶部切换区服'
  )
  assert.equal(notFoundEvents.length, 0)

  // 3) 云游戏容器 -> cloud-game-unsupported，动态展示进程名
  mockStdout = JSON.stringify({
    candidates: [{ title: 'Path of Exile', processName: 'Parsec.exe', foreground: true, minimized: false, area: 1920 * 1080 }]
  })
  const cloudRes = await service.activateGame({ source: 'screen-picker' })
  assert.equal(cloudRes.code, WINDOW_ACTIVATION_CODES.CLOUD_GAME_UNSUPPORTED)
  assert.equal(
    service.gameFailureMessage(cloudRes.code),
    '检测到云游戏或远程串流窗口（Parsec.exe），流放助手需在本地运行《流放之路 1》客户端'
  )

  // 4) 未知进程 -> process-not-whitelisted，动态展示进程名
  mockStdout = JSON.stringify({
    candidates: [{ title: 'Path of Exile', processName: 'MyPoeFork.exe', foreground: true, minimized: false, area: 1920 * 1080 }]
  })
  const unknownRes = await service.activateGame({ source: 'screen-picker' })
  assert.equal(unknownRes.code, WINDOW_ACTIVATION_CODES.PROCESS_NOT_WHITELISTED)
  assert.equal(
    service.gameFailureMessage(unknownRes.code),
    '检测到标题匹配窗口但进程名（MyPoeFork.exe）不在默认白名单，可在「设置 → 系统 → 游戏窗口名称」中添加'
  )

  // 5) 真正未启动游戏 -> game-not-found 且正常触发 onGameNotFound
  mockStdout = JSON.stringify({ candidates: [] })
  const notRunningRes = await service.activateGame({ source: 'screen-picker' })
  assert.equal(notRunningRes.code, WINDOW_ACTIVATION_CODES.GAME_NOT_FOUND)
  assert.equal(service.gameFailureMessage(notRunningRes.code), DEFAULT_GAME_NOT_RUNNING_MESSAGE)
  assert.equal(notFoundEvents.length, 1)

  // 6) refineUnmatchedActivationFailure 直接单测覆盖无 candidates 时的 PoE 2 兜底
  const barePoe2 = refineUnmatchedActivationFailure({ code: WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED, stdout: '' })
  assert.equal(barePoe2.code, WINDOW_ACTIVATION_CODES.POE2_UNSUPPORTED)
  assert.equal(barePoe2.message, POE2_UNSUPPORTED_MESSAGE)

  // 7) activateWindowsGameWindow 支持传入 currentServerId
  const directRes = await activateWindowsGameWindow({
    pythonPath: 'python.exe',
    titles: SERVERS.international.windowTitles,
    processNames: DEFAULT_GAME_WINDOW_PROCESS_NAMES,
    currentServerId: 'international',
    execFileImpl: (_bin, _args, _opts, cb) => {
      cb(Object.assign(new Error('exit'), { code: 23 }), JSON.stringify({
        candidates: [{ title: '流放之路', processName: 'PathOfExile_x64Tencent.exe', foreground: true, minimized: false, area: 1920 * 1080 }]
      }))
    }
  })
  assert.equal(directRes.code, WINDOW_ACTIVATION_CODES.SERVER_MISMATCH)
  assert.match(directRes.message, /国服.*国际服/)
})

test('P0-3: registerAllIpc 严格仅在 game === true 时记录 game_detected 遥测里程碑', () => {
  const registerAllIpc = readRepo('electron/bootstrap/registerAllIpc.js')
  assert.match(
    registerAllIpc,
    /if\s*\(game === true\)\s*\{\s*try\s*\{\s*services\.onboardingTelemetryService\?\.recordMilestone\?\.\('game_detected'\)/
  )
  assert.doesNotMatch(
    registerAllIpc,
    /if\s*\(game \|\| normalizedTitle\.includes\('流放之路'\)\)[\s\S]{0,120}game_detected/
  )
})

// =========================================================================
// 4. P1-4: 白名单扩充、全仓库同步与老配置升级增量合并
// =========================================================================

test('P1-4: 默认白名单补齐 Tencent/KG/Garena/TW 与繁体流亡黯道，且仍排除流亡黯道 2', async () => {
  const expectedNewProcesses = [
    'PathOfExile_x64Tencent.exe',
    'PathOfExileTencent.exe',
    'PathOfExile_KG.exe',
    'PathOfExile_x64_KG.exe',
    'PathOfExile_x64KG.exe',
    'PathOfExile_x64Garena.exe',
    'PathOfExileGarena.exe',
    'PathOfExileTW.exe',
    'PathOfExile_x64TW.exe'
  ]
  for (const proc of expectedNewProcesses) {
    assert.ok(DEFAULT_GAME_WINDOW_PROCESS_NAMES.includes(proc), `缺少默认进程名: ${proc}`)
    assert.equal(isGameWindowProcessName(proc), true)
    assert.equal(isGameWindowCandidate('流亡黯道', proc), true)
  }

  assert.ok(DEFAULT_GAME_WINDOW_TITLES.includes('流亡黯道'))
  assert.ok(SERVERS.cn.windowTitles.includes('流亡黯道'))
  assert.ok(SERVERS.international.windowTitles.includes('流亡黯道'))
  assert.equal(isGameWindowTitle('流亡黯道'), true)
  assert.equal(isExcludedPoe2WindowTitle('流亡黯道 2'), true)
  assert.equal(isGameWindowTitle('流亡黯道 2'), false)
  assert.equal(isGameWindowTitle('流亡黯道2'), false)

  // Tencent 客户端在国际服模式下能触发国服错配
  const tencentMismatch = detectGameServerMismatch({
    currentServerId: 'international',
    candidates: [{ title: '流放之路', processName: 'PathOfExile_x64Tencent.exe' }]
  })
  assert.equal(tencentMismatch.mismatch, true)
  assert.equal(tencentMismatch.detectedServerId, 'cn')

  // tasklist 进程正则支持新变体
  const pids = await detectClientProcesses({
    platform: 'win32',
    execFileImpl: (_bin, _args, _opts, cb) => cb(null, [
      '"PathOfExile_x64Tencent.exe","101"',
      '"PathOfExile_x64_KG.exe","102"',
      '"PathOfExile_x64Garena.exe","103"',
      '"PathOfExile_x64TW.exe","104"',
      '"PathOfExile2_x64.exe","999"'
    ].join('\r\n'))
  })
  assert.deepEqual(pids, [101, 102, 103, 104])

  // 全仓库 Python 与 JS 同步副本均已包含新增进程名
  for (const relative of [
    'electron/modules/elevatedAutomation/privilege.js',
    'electron/modules/clientEvents/pathDetection.js',
    'src/assets/scripts/poe_runtime_common.py',
    'src/assets/scripts/bag_auto_stash_template.py',
    'src/assets/scripts/chaos_recipe_pick_template.py',
    'src/assets/scripts/faustus_market_repricing.py',
    'src/assets/scripts/stash_tab_selector.py'
  ]) {
    const text = readRepo(relative).toLowerCase()
    assert.ok(text.includes('pathofexile_x64tencent.exe'), `${relative} 缺少 PathOfExile_x64Tencent.exe`)
    assert.ok(text.includes('pathofexile_x64_kg.exe'), `${relative} 缺少 PathOfExile_x64_KG.exe`)
    assert.ok(text.includes('pathofexile_x64garena.exe'), `${relative} 缺少 PathOfExile_x64Garena.exe`)
    assert.ok(text.includes('pathofexile_x64tw.exe'), `${relative} 缺少 PathOfExile_x64TW.exe`)
  }
})

test('P1-4: 老用户升级增量合并新增内置白名单，保留用户自定义项且尊重当前版本手动删除', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'poe-window-upgrade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filePath = path.join(dir, 'game-window-titles.json')

  // 写入旧版 v2 配置（仅含旧 6 个进程 + 1 个自定义进程 + 1 个自定义标题）
  writeFileSync(filePath, JSON.stringify({
    version: 2,
    titles: ['流放之路', 'Path of Exile', 'MyCustomPoE'],
    processNames: ['PathOfExile.exe', 'PathOfExile_x64.exe', 'MyCustomClient.exe']
  }, null, 2), 'utf8')

  const registry = new GameWindowTitleRegistry({ userDataPath: dir })
  registry.initialize()

  // 保留自定义项，同时自动并入新增默认项
  const upgradedTitles = registry.getTitles()
  assert.equal(upgradedTitles[0], '流放之路')
  assert.ok(upgradedTitles.includes('MyCustomPoE'))
  assert.ok(upgradedTitles.includes('流亡黯道'))

  const upgradedProcesses = registry.getProcessNames()
  assert.ok(upgradedProcesses.includes('MyCustomClient.exe'))
  assert.ok(upgradedProcesses.includes('PathOfExile_x64Tencent.exe'))
  assert.ok(upgradedProcesses.includes('PathOfExile_x64_KG.exe'))
  assert.ok(upgradedProcesses.includes('PathOfExile_x64TW.exe'))

  const persisted = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(persisted.version, GAME_WINDOW_DEFAULTS_SCHEMA_VERSION)

  // 升级到 v3 后用户主动删减列表，下次重启尊重用户选择不再强制回填
  registry.update(['流放之路'])
  registry.updateProcessNames(['PathOfExile_x64.exe', 'MyCustomClient.exe'])
  const reloaded = new GameWindowTitleRegistry({ userDataPath: dir })
  reloaded.initialize()
  assert.deepEqual(reloaded.getTitles(), ['流放之路'])
  assert.deepEqual(reloaded.getProcessNames(), ['PathOfExile_x64.exe', 'MyCustomClient.exe'])

  // 纯函数直接校验
  const mergedTitles = mergeBuiltinGameWindowTitles(['Path of Exile'], { schemaVersion: 2 })
  assert.equal(mergedTitles.migrated, true)
  assert.ok(mergedTitles.titles.includes('流亡黯道'))
  const mergedProcsV3 = mergeBuiltinGameWindowProcessNames(['PathOfExile_x64.exe'], { schemaVersion: GAME_WINDOW_DEFAULTS_SCHEMA_VERSION })
  assert.equal(mergedProcsV3.migrated, false)
  assert.deepEqual(mergedProcsV3.processNames, ['PathOfExile_x64.exe'])
})

// =========================================================================
// 5. P1-6: 最小化切回助手时不将已知 display_mode 覆写为 unknown
// =========================================================================

test('P1-6: ipc/system.js 启用 preserveKnownDisplayMode 且已知显示模式不被 unknown 覆写', t => {
  const systemIpc = readRepo('electron/modules/ipc/system.js')
  assert.match(
    systemIpc,
    /onboardingTelemetry\?\.updateEnv\?\.\(\s*\{\s*display_mode:\s*mapGameDpiDisplayMode\(result\.displayMode\)[\s\S]*?\},\s*\{[\s\S]*?preserveKnownDisplayMode:\s*true[\s\S]*?\}\s*\)/
  )

  const dir = mkdtempSync(path.join(tmpdir(), 'poe-onboarding-display-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const service = new OnboardingTelemetryService({
    config: { baseUrl: 'https://telemetry.example.test' },
    userDataPath: dir,
    runtimeMode: 'packaged',
    clientVersion: '2.6.0',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
  })

  // 先识别到 borderless
  assert.equal(service.updateEnv({ display_mode: 'borderless' }, { preserveKnownDisplayMode: true }), true)
  assert.equal(service.envCurrent.display_mode, 'borderless')

  // 游戏最小化返回 unknown，启用 preserveKnownDisplayMode 后不被覆写
  assert.equal(service.updateEnv({ display_mode: 'unknown' }, { preserveKnownDisplayMode: true }), false)
  assert.equal(service.envCurrent.display_mode, 'borderless')

  // 若用户实际切到了 windowed，仍允许正常更新为新的有效显示模式
  assert.equal(service.updateEnv({ display_mode: 'windowed' }, { preserveKnownDisplayMode: true }), true)
  assert.equal(service.envCurrent.display_mode, 'windowed')
})

test('detectGameDpi 在 execFile 空 stderr 失败时保留 code/signal/killed 诊断摘要', async () => {
  const crashErr = Object.assign(new Error('Command failed: python.exe -c ...'), {
    code: 3221225477,
    signal: 'SIGTERM',
    killed: true
  })
  const crashed = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    execFileImpl: async () => { throw crashErr }
  })
  assert.equal(crashed.found, false)
  assert.match(crashed.error, /^识别游戏窗口 DPI 失败：\[code=3221225477, signal=SIGTERM, killed=true\] Command failed:/)

  const codeOnlyErr = Object.assign(new Error('Command failed: python.exe -c ...'), {
    code: 1,
    signal: null,
    killed: false
  })
  const codeOnly = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    execFileImpl: async () => { throw codeOnlyErr }
  })
  assert.equal(codeOnly.found, false)
  assert.equal(codeOnly.error, '识别游戏窗口 DPI 失败：[code=1] Command failed: python.exe -c ...')

  const plain = await detectGameDpi({
    pythonPath: 'python.exe',
    platform: 'win32',
    execFileImpl: async () => { throw new Error('spawn ENOENT') }
  })
  assert.equal(plain.found, false)
  assert.equal(plain.error, '识别游戏窗口 DPI 失败：spawn ENOENT')
})
