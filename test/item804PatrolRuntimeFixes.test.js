import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  shortestSafeExpression,
  expressionMatches
} from '../shared/compactExpression.js'
import { ADVISOR_ERROR_CODES } from '../shared/pobAdvisor.js'
import { classifyHeadlessLuaError } from '../electron/modules/pobAdvisor/runtime.js'
import { shouldIgnoreRuntimeError } from '../electron/modules/telemetry/errorDiagnosticsReporter.js'
import { extractRuntimeErrorPayload } from '../src/utils/runtimeErrorReporter.js'
import { PoeCnAuthService } from '../electron/modules/chaosRecipe/auth.js'
import { getServer } from '../shared/serverMode.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

test('[Item 804 #1] shortestSafeExpression 长中文词缀大量负例下语义精确且无 O(L^4*N) 卡顿', () => {
  // 1) 基本场景：有序双片段 + 多行负例（.* 不应跨行匹配）
  const multiLineExpr = shortestSafeExpression({
    source: '甲乙一丙丁',
    positives: ['甲乙一丙丁', '甲乙二丙丁'],
    negatives: ['甲乙其他\n其他丙丁', '丙丁在前面甲乙'],
    fallbackExpression: '^甲乙一丙丁$'
  })
  assert.equal(multiLineExpr, '甲乙.*丙丁')
  assert.equal(expressionMatches(multiLineExpr, '甲乙一丙丁'), true)
  assert.equal(expressionMatches(multiLineExpr, '甲乙其他\n其他丙丁'), false)

  // 2) 带 requiredPattern 时同样只编译一次且结果精确
  const requiredExpr = shortestSafeExpression({
    source: '暴击伤害加成提高',
    positives: ['暴击伤害加成提高 35%'],
    negatives: ['暴击伤害加成提高 15%', '攻击暴击伤害提高 35%'],
    fallbackExpression: '暴击伤害加成提高.*35%',
    requiredPattern: '35%'
  })
  assert.equal(expressionMatches(requiredExpr, '暴击伤害加成提高 35%'), true)
  assert.equal(expressionMatches(requiredExpr, '暴击伤害加成提高 15%'), false)
  assert.equal(expressionMatches(requiredExpr, '攻击暴击伤害提高 35%'), false)

  // 3) 高压性能回归：32 字词缀 + 500 条高重叠负例（原实现耗时数秒，优化后应 < 150ms）
  const source = '被你的击中施加的元素异常状态效果提高并且持续时间延长同时获得额外抗性穿透'
  const negatives = []
  for (let i = 0; i < 500; i += 1) {
    negatives.push(`被你的击中施加的元素异常状态${i}持续时间延长其他效果`)
    negatives.push(`额外抗性穿透${i}并且被你的击中施加的效果`)
  }
  const start = performance.now()
  const expr = shortestSafeExpression({
    source,
    positives: [source],
    negatives,
    fallbackExpression: `^${source}$`
  })
  const elapsedMs = performance.now() - start
  assert.equal(expressionMatches(expr, source), true)
  for (const neg of negatives) {
    assert.equal(expressionMatches(expr, neg), false, `表达式 ${expr} 不应误命中负例 ${neg}`)
  }
  assert.ok(elapsedMs < 150, `shortestSafeExpression 耗时过高：${elapsedMs.toFixed(1)}ms`)
})

test('[Item 804 #3] PoB 本地版本过旧（不支持 3_30 天赋树）映射为 POB_VERSION_OUTDATED 且双端遥测豁免', () => {
  const outdated = classifyHeadlessLuaError('POB_TREE_VERSION_UNSUPPORTED|3_30|3_29|2.67.0', '2.67.0')
  assert.equal(outdated.code, ADVISOR_ERROR_CODES.POB_VERSION_OUTDATED)
  assert.match(outdated.message, /2\.67\.0/)
  assert.match(outdated.message, /3\.30/)
  assert.match(outdated.message, /3\.29/)
  assert.equal(outdated.details.requestedTreeVersion, '3_30')
  assert.equal(outdated.details.latestSupportedTreeVersion, '3_29')

  // 双端遥测豁免
  assert.equal(shouldIgnoreRuntimeError({ error: outdated }), true)
  assert.equal(extractRuntimeErrorPayload({ moduleKey: 'pob', error: outdated, stage: 'analyze' }), null)

  // PoB Build:Init 中止时拦截，避免进入 runFrames 触发 DropDownControl.lua:149 空索引崩溃
  const aborted = classifyHeadlessLuaError('POB_BUILD_LOAD_ABORTED|Unknown Passive Tree Version: update required')
  assert.equal(aborted.code, ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT)
  assert.match(aborted.message, /Unknown Passive Tree Version/)

  // 其他未知 Lua 错误保持 ENGINE_UNAVAILABLE 且保留遥测上报
  const generic = classifyHeadlessLuaError('some unexpected lua failure')
  assert.equal(generic.code, ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE)
  assert.equal(shouldIgnoreRuntimeError({ error: generic }), false)

  // 确认 advisor_bridge.lua 已在 SetMode 前校验 treeVersions 并在 runFrames 前检查 abortSave
  const luaSource = fs.readFileSync(
    path.join(repoRoot, 'electron/modules/pobAdvisor/lua/advisor_bridge.lua'),
    'utf8'
  )
  assert.match(luaSource, /findUnsupportedTreeVersionInXml/)
  assert.match(luaSource, /POB_TREE_VERSION_UNSUPPORTED\|/)
  assert.match(luaSource, /preFrameBuild and preFrameBuild\.abortSave/)
})

test('[Item 804 #4] crafting_template.py 早退路径发送结构化失败事件，不再静默 code=0 触发 SCRIPT_INCOMPLETE', () => {
  const pyScriptPath = path.join(repoRoot, 'src/assets/scripts/crafting_template.py')
  const pyCode = `
import importlib.util, io, json, sys
from contextlib import redirect_stdout

spec = importlib.util.spec_from_file_location("crafting_template_test", ${JSON.stringify(pyScriptPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 禁用音频与硬件键鼠
mod.play_error_sound = lambda: None
mod.play_success_sound = lambda: None
mod.release_all_keys = lambda: None
mod.is_game_foreground = lambda: True

def extract_events(text):
    events = []
    for line in text.splitlines():
        if line.startswith("EVENT "):
            events.append(json.loads(line[6:]))
    return events

# 1) 物品坐标 (0, 0) 未配置 -> crafting-startup-failed + CONFIGURATION_MISSING + fatal_error_reason
mod.batch_config = {"enabled": False}
mod.item_position = {"x": 0, "y": 0}
mod.crafting_kind = "general"
mod.fatal_error_reason = None
buf = io.StringIO()
with redirect_stdout(buf):
    ret = mod._run_crafting()
assert ret is False, ret
assert mod.fatal_error_reason, "missing fatal_error_reason for unconfigured item_position"
ev1 = [e for e in extract_events(buf.getvalue()) if e.get("event") == "crafting-startup-failed"]
assert len(ev1) == 1 and ev1[0].get("code") == "CONFIGURATION_MISSING", ev1

# 2) 未启用任何制作模块 -> crafting-startup-failed + CONFIGURATION_MISSING
mod.item_position = {"x": 300, "y": 400}
mod.crafting_options = {"affix": {"enabled": False}, "socket": {"enabled": False}, "eldritch": {"enabled": False}}
mod.fatal_error_reason = None
buf = io.StringIO()
with redirect_stdout(buf):
    ret = mod._run_crafting()
assert ret is False, ret
assert mod.fatal_error_reason, "missing fatal_error_reason when no crafting module enabled"
ev2 = [e for e in extract_events(buf.getvalue()) if e.get("event") == "crafting-startup-failed"]
assert len(ev2) == 1 and ev2[0].get("code") == "CONFIGURATION_MISSING", ev2

# 3) 自动扫包模式 categoryIds 为空 -> crafting-batch-preflight-failed + BATCH_CONFIG_INVALID
mod.batch_config = {"enabled": True, "mode": "auto-scan", "categoryIds": []}
mod.fatal_error_reason = None
buf = io.StringIO()
with redirect_stdout(buf):
    ret = mod.preflight_batch_targets()
assert ret is False, ret
assert mod.fatal_error_reason, "missing fatal_error_reason for empty auto-scan categoryIds"
ev3 = [e for e in extract_events(buf.getvalue()) if e.get("event") == "crafting-batch-preflight-failed"]
assert len(ev3) == 1 and ev3[0].get("code") == "BATCH_CONFIG_INVALID", ev3

# 4) augment_single_affix_if_needed 无法确认词缀数 -> crafting-runtime-stopped + AFFIX_COUNT_UNAVAILABLE
mod.crafting_options = {"affix": {"enabled": True, "mode": "alteration", "enableAugmentation": True}}
mod.is_running = True
mod.fatal_error_reason = None
buf = io.StringIO()
with redirect_stdout(buf):
    ok, _ = mod.augment_single_affix_if_needed({"rarity": "魔法", "affixMatch": False, "alterationPlan": {"shouldAugment": None}})
assert ok is False, ok
assert mod.fatal_error_reason, "missing fatal_error_reason for AFFIX_COUNT_UNAVAILABLE"
ev4 = [e for e in extract_events(buf.getvalue()) if e.get("event") == "crafting-runtime-stopped"]
assert len(ev4) == 1 and ev4[0].get("code") == "AFFIX_COUNT_UNAVAILABLE", ev4

# 5) 预处理 apply_currency 失败且未停止 -> crafting-runtime-stopped + CURRENCY_APPLY_FAILED
mod.crafting_options = {"affix": {"enabled": True, "mode": "alteration"}, "checkInitialItem": False}
mod.is_running = True
mod.fatal_error_reason = None
mod.last_currency_error = None
mod.apply_currency = lambda _c: False
buf = io.StringIO()
with redirect_stdout(buf):
    ok = mod.craft_affixes({"rarity": "普通", "affixMatch": False})
assert ok is False, ok
assert mod.fatal_error_reason, "missing fatal_error_reason for CURRENCY_APPLY_FAILED"
ev5 = [e for e in extract_events(buf.getvalue()) if e.get("event") == "crafting-runtime-stopped"]
assert len(ev5) == 1 and ev5[0].get("code") == "CURRENCY_APPLY_FAILED", ev5

print("PY_CRAFTING_OK")
`
  const run = spawnSync('python', ['-c', pyCode], { encoding: 'utf8', timeout: 15000 })
  assert.equal(run.status, 0, `Python 回归脚本失败:\nstdout=${run.stdout}\nstderr=${run.stderr}`)
  assert.match(run.stdout, /PY_CRAFTING_OK/)
})

test('[Item 804 #5/#6] openWebLogin 早关窗 ERR_FAILED(-2) 不误报，真实加载失败不双报', async () => {
  let behavior = 'early-close-err-failed'
  class MockLoginWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.getURL = () => ''
    }
    removeMenu() {}
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed }
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
    async loadURL(url) {
      if (behavior === 'early-close-err-failed') {
        this.close()
        throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED', errno: -2 })
      }
      throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED', errno: -2 })
    }
  }
  const fakeSession = {
    cookies: Object.assign(new EventEmitter(), {
      get: async () => [],
      set: async () => {},
      remove: async () => {}
    }),
    fetch: async () => new Response('{}', { status: 200 }),
    clearStorageData: async () => {},
    clearCache: async () => {}
  }
  const auth = new PoeCnAuthService({
    session: fakeSession,
    server: getServer('cn'),
    BrowserWindow: MockLoginWindow,
    webLoginDebounceMs: 0
  })

  // 1) 早关窗引发的 ERR_FAILED (-2)：不抛错，按用户主动关闭处理
  behavior = 'early-close-err-failed'
  const closedRes = await auth.openWebLogin()
  assert.deepEqual(closedRes, { opened: false, existing: false, aborted: true })

  // 2) 窗口存活时的真实 ERR_FAILED (-2)：正常抛出并关闭窗口
  behavior = 'live-err-failed'
  await assert.rejects(() => auth.openWebLogin(), /ERR_FAILED/)
  assert.equal(auth.loginWindow, null)

  // 3) ChallengesView.vue 不再对 open_web_login 重复上报（由主进程 ipc:poe-account-open-web 统一采集）
  const challengesVue = fs.readFileSync(
    path.join(repoRoot, 'src/domains/challenges/ChallengesView.vue'),
    'utf8'
  )
  assert.equal(challengesVue.includes("stage: 'open_web_login'"), false)
})

test('openWebLogin 还原真实 Electron 关闭时序（close/webContents.destroyed 先于 closed 触发）不误报 ERR_FAILED(-2)', async () => {
  let mode = 'electron-close-order'
  const createdWindows = []
  class ElectronLifecycleMockWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.wcDestroyed = false
      this.shown = false
      this.focused = false
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.getURL = () => ''
      this.webContents.isDestroyed = () => this.wcDestroyed
      createdWindows.push(this)
    }
    removeMenu() {}
    show() { this.shown = true }
    focus() { this.focused = true }
    isDestroyed() { return this.destroyed }
    close() {
      if (this.destroyed) return
      // 真实 Electron 43 顺序：先 emit('close') -> webContents 销毁 -> loadURL 以 ERR_FAILED(-2) reject -> 下一个宏任务才 emit('closed') & isDestroyed=true
      this.emit('close')
      this.wcDestroyed = true
      this.webContents.emit('destroyed')
      setImmediate(() => {
        if (this.destroyed) return
        this.destroyed = true
        this.emit('closed')
      })
    }
    async loadURL(url) {
      if (mode === 'electron-close-order') {
        this.close()
        assert.equal(this.isDestroyed(), false, 'reject 瞬间 window.isDestroyed() 在真实 Electron 中仍为 false')
        throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED', errno: -2 })
      }
      if (mode === 'wc-destroyed-only') {
        // 极端时序：尚未收到 window close，但 webContents 已销毁
        this.wcDestroyed = true
        throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED', errno: -2 })
      }
      if (mode === 'live-err-failed') {
        throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED', errno: -2 })
      }
      if (mode === 'ok') {
        return
      }
    }
  }

  const fakeSession = {
    cookies: Object.assign(new EventEmitter(), {
      get: async () => [],
      set: async () => {},
      remove: async () => {}
    }),
    fetch: async () => new Response('{}', { status: 200 }),
    clearStorageData: async () => {},
    clearCache: async () => {}
  }
  const auth = new PoeCnAuthService({
    session: fakeSession,
    server: getServer('cn'),
    BrowserWindow: ElectronLifecycleMockWindow,
    webLoginDebounceMs: 0
  })

  // 1) 真实 Electron 关闭时序：close + webContents destroyed 在 closed 之前，catch 时 window.isDestroyed() 仍为 false，仍应按早关窗静默返回
  mode = 'electron-close-order'
  const res1 = await auth.openWebLogin()
  assert.deepEqual(res1, { opened: false, existing: false, aborted: true })
  const win1 = createdWindows.at(-1)
  // 正在关闭期间收到迟到的 ready-to-show 也不得重新 show
  win1.emit('ready-to-show')
  assert.equal(win1.shown, false)

  // 2) 上一窗口处于 closing（未触发 closed）时用户立即再次点击打开：应创建新窗口而非 focus 正在关闭的旧窗口
  mode = 'ok'
  const res2 = await auth.openWebLogin()
  assert.deepEqual(res2, { opened: true, existing: false })
  assert.equal(win1.focused, false)
  const win2 = createdWindows.at(-1)
  assert.notEqual(win2, win1)

  // 等待 win1 的延迟 closed 回调落地：不得误清当前新窗口 win2
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(auth.loginWindow, win2)
  assert.equal(win1.isDestroyed(), true)
  win2.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(auth.loginWindow, null)

  // 3) 仅 webContents 已销毁的竞态触发 ERR_FAILED (-2)：同样按已关闭处理不抛错
  mode = 'wc-destroyed-only'
  const res3 = await auth.openWebLogin()
  assert.deepEqual(res3, { opened: false, existing: false, aborted: true })
  createdWindows.at(-1).close()
  await new Promise(resolve => setImmediate(resolve))

  // 4) 窗口与 webContents 均真实存活时的 ERR_FAILED (-2)：必须继续抛出并关闭窗口，不误吞真实故障
  mode = 'live-err-failed'
  await assert.rejects(() => auth.openWebLogin(), /ERR_FAILED/)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(auth.loginWindow, null)
})
