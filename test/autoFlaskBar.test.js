import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  AUTO_FLASK_DEFAULT_KEYS,
  AUTO_FLASK_SLOT_COUNT,
  createDefaultCombatAreaGate,
  createDefaultCombatAssist,
  evaluateCombatAreaGate,
  findAutoFlaskLoopKeyConflicts,
  formatAutoFlaskAlignmentStatus,
  formatAutoFlaskResolution,
  formatCombatAreaGateStatus,
  getAutoFlaskServerAlignmentRecord,
  getAutoFlaskServerCalibration,
  hasEnabledAutoFlaskSlot,
  hasEnabledLoopItem,
  hasEnabledPotionEngineTask,
  hasEnabledPotionResource,
  migrateLegacyCombatAssist,
  normalizeAutoFlaskAlignmentRecord,
  normalizeCombatAssist,
  setAutoFlaskServerAlignment,
  validateAutoFlaskAssist,
  validateCombatAssist,
  validateLoopAssist,
  validatePortalAssist,
  validatePotionAssist,
  validatePotionEngineConfig
} from '../shared/combatAssist.js'
import {
  POE_HUD_FLASK_BAR_DEFAULTS,
  POE_HUD_FLASK_BAR_MAX_HEIGHT,
  POE_HUD_FLASK_BAR_MIN_HEIGHT,
  POE_HUD_FLASK_SLOT_MAX_WIDTH,
  POE_HUD_FLASK_SLOT_MIN_WIDTH,
  POE_HUD_REFERENCE_HEIGHT,
  buildCalibrationFromFlaskSlotRects,
  buildFlaskSlotRectsFromCalibration,
  calibrateFlaskBarFromPickedRegion,
  deriveAllFlaskSlotRectsFromSingleSlot,
  estimateFlaskBarGeometry,
  normalizeFlaskBarCalibration,
  normalizeFlaskSlotRect,
  normalizeGameClientRect,
  stageRectToFlaskSlotRect
} from '../shared/poeHudGeometry.js'
import { isRegionLargeEnough } from '../electron/modules/window/coordinates.js'
import { createScreenPickerController } from '../electron/modules/window/screenPicker.js'
import { parseClientLogLine } from '../electron/modules/clientEvents/parser.js'
import { normalizeAutomationTiming, pythonAutomationTiming } from '../shared/operationDelay.js'
import { createEventLineParser, createTailBuffer } from '../electron/modules/python/pythonEventProcess.js'
import { writeJsonFileSyncSafe } from '../electron/modules/watcher/tempJsonFile.js'
import {
  collectCombatConfigurationIssues,
  CONFIGURATION_ACTIONS
} from '../src/domains/configurationGuide/configurationIssues.js'
import { evaluateCombatStatus } from '../src/domains/dashboard/dashboardStatus.js'
import { pythonPath as PYTHON_EXE } from './helpers/python.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readSource = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8')

test('autoFlask schema 默认值、旧配置平滑迁移与 A/B 编组规范化', () => {
  const defaults = createDefaultCombatAssist()
  assert.equal(defaults.autoFlask.calibration, null)
  assert.equal(defaults.autoFlask.slots.length, AUTO_FLASK_SLOT_COUNT)
  assert.deepEqual(
    defaults.autoFlask.slots.map(slot => [slot.index, slot.enabled, slot.key, slot.group]),
    AUTO_FLASK_DEFAULT_KEYS.map((key, idx) => [idx, false, key, 'independent'])
  )

  // 老用户配置不含 autoFlask：迁移后完整保留历史 potion / loop / portal，同时自动补齐 5 个默认关闭槽位
  const migrated = migrateLegacyCombatAssist({
    autoPauseInSafeZone: true,
    potion: {
      health: { enabled: true, point: { x: 114, y: 962 }, threshold: 70, keys: ['1'] },
      mana: { enabled: false, point: { x: 0, y: 0 }, threshold: 80, keys: [] }
    },
    loop: { tickMs: 50, items: [{ id: 'old-1', key: 'q', intervalMs: 4200, enabled: true }] },
    portal: { openKey: 'T', clickPoint: { x: 960, y: 486 }, waitMs: 450 }
  })
  assert.equal(migrated.potion.health.enabled, true)
  assert.equal(migrated.loop.items[0].key, 'q')
  assert.equal(migrated.portal.openKey, 'T')
  assert.equal(migrated.autoFlask.slots.length, 5)
  assert.equal(hasEnabledAutoFlaskSlot(migrated), false)

  // A/B 编组规范化与非法 group 回退到 independent
  const normalized = normalizeCombatAssist({
    autoFlask: {
      calibration: { barLeft: 312.345, barWidth: 215.678, barTopFromBottom: 12.1, barBottomFromBottom: 4.6 },
      slots: [
        { index: 0, enabled: false, key: '1', group: 'INVALID' },
        { index: 1, enabled: true, key: '2', group: 'A' },
        { index: 2, enabled: true, key: '3', group: 'A' },
        { index: 3, enabled: true, key: '4', group: 'B' },
        { index: 4, enabled: true, key: 'F', group: 'independent' }
      ]
    }
  })
  assert.deepEqual(normalized.autoFlask.calibration, {
    barLeft: 312.35,
    barWidth: 215.68,
    barTopFromBottom: 12.1,
    barBottomFromBottom: 4.6
  })
  assert.deepEqual(
    normalized.autoFlask.slots.map(slot => [slot.index, slot.enabled, slot.key, slot.group]),
    [
      [0, false, '1', 'independent'],
      [1, true, '2', 'A'],
      [2, true, '3', 'A'],
      [3, true, '4', 'B'],
      [4, true, 'F', 'independent']
    ]
  )
  assert.equal(hasEnabledAutoFlaskSlot(normalized), true)
  assert.equal(hasEnabledPotionEngineTask(normalized), true)
  assert.equal(validateAutoFlaskAssist(normalized).isValid, true)
  assert.equal(validatePotionEngineConfig(normalized).isValid, true)
  assert.equal(validateCombatAssist(normalized).isValid, true)
  assert.equal(collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: normalized }).ok, true)

  // 仅开启自动喝药但按键为空时给出清晰校验错误
  const missingKey = normalizeCombatAssist({
    autoFlask: {
      slots: [{ index: 1, enabled: true, key: '', group: 'independent' }]
    }
  })
  assert.equal(validateAutoFlaskAssist(missingKey).isValid, false)
  assert.equal(validateCombatAssist(missingKey).isValid, false)
  assert.deepEqual(
    collectCombatConfigurationIssues({ actionId: CONFIGURATION_ACTIONS.start, config: missingKey }).issues.map(i => i.id),
    ['combat.auto-flask.slots']
  )
})

test('国服/国际服归一化药剂栏几何换算与框选反算（frame 与 bar 双模式，跨分辨率自动跟随）', () => {
  const viewports = [
    { label: '1080p', rect: { left: 0, top: 0, width: 1920, height: 1080 } },
    { label: '1440p', rect: { left: 0, top: 0, width: 2560, height: 1440 } },
    { label: '21:9 超宽', rect: { left: 0, top: 0, width: 3440, height: 1440 } },
    { label: '4K 窗口偏移', rect: { left: 0, top: 40, width: 3840, height: 2036 } }
  ]

  for (const { label, rect } of viewports) {
    const cn = estimateFlaskBarGeometry(rect, { serverId: 'cn' })
    const intl = estimateFlaskBarGeometry(rect, { serverId: 'international' })
    assert.ok(cn && intl, `${label} 应推算国服与国际服几何`)
    assert.equal(cn.slots.length, 5)
    assert.equal(intl.slots.length, 5)
    const expectedDelta = Math.round((POE_HUD_FLASK_BAR_DEFAULTS.cn.barLeft - POE_HUD_FLASK_BAR_DEFAULTS.international.barLeft) * cn.scale)
    assert.ok(Math.abs((cn.barRegion.left - intl.barRegion.left) - expectedDelta) <= 1, `${label} 国服相对国际服横向偏移应精确匹配`)
    for (let i = 0; i < 5; i += 1) {
      const slot = cn.slots[i]
      assert.ok(slot.sampleRegion.left >= slot.slotRegion.left && slot.sampleRegion.right <= slot.slotRegion.right, `${label} 槽 ${i + 1} 核心区应在槽内`)
      assert.ok(slot.slotRegion.left >= rect.left && slot.slotRegion.right <= rect.left + rect.width)
      assert.ok(slot.slotRegion.top >= rect.top && slot.slotRegion.bottom <= rect.top + rect.height)
      if (i > 0) assert.ok(slot.slotRegion.left > cn.slots[i - 1].slotRegion.right, `${label} 相邻槽位不应重叠`)
    }
  }

  // 1. 框选 5 槽药剂栏外框（frame 模式）反算并在 1440p 下保持等比跟随
  const rect1080 = { left: 0, top: 0, width: 1920, height: 1080 }
  const pickedFrame = { left: 320, top: 970, right: 540, bottom: 1076 }
  const calFrame = calibrateFlaskBarFromPickedRegion(pickedFrame, rect1080)
  assert.equal(calFrame.valid, true)
  assert.equal(calFrame.mode, 'frame')
  assert.equal(calFrame.calibration.barLeft, 320)
  assert.equal(calFrame.calibration.barWidth, 220)
  const applied1440 = estimateFlaskBarGeometry({ left: 0, top: 0, width: 2560, height: 1440 }, { calibration: calFrame.calibration })
  assert.equal(applied1440.source, 'custom')
  assert.equal(applied1440.barRegion.left, Math.round(320 * (1440 / 1080)))
  assert.equal(applied1440.barRegion.width, Math.round(220 * (1440 / 1080)))

  // 2. 框选底部黄色进度条带（bar 模式）反算
  const pickedBar = { left: 260, top: 1068, right: 480, bottom: 1075 }
  const calBar = calibrateFlaskBarFromPickedRegion(pickedBar, rect1080)
  assert.equal(calBar.valid, true)
  assert.equal(calBar.mode, 'bar')
  assert.equal(calBar.calibration.barLeft, 260)
  assert.equal(calBar.calibration.barWidth, 220)
  assert.equal(calBar.calibration.barTopFromBottom, 12)
  assert.equal(calBar.calibration.barBottomFromBottom, 5)

  // 3. 异常框选（过窄或超范围）安全拒绝
  assert.equal(calibrateFlaskBarFromPickedRegion({ left: 300, top: 1060, right: 330, bottom: 1075 }, rect1080).valid, false)
  assert.equal(normalizeFlaskBarCalibration({ barLeft: 10, barWidth: 50, barTopFromBottom: 10, barBottomFromBottom: 9 }), null)
  assert.equal(normalizeFlaskBarCalibration({ barLeft: 313, barWidth: 420, barTopFromBottom: 10, barBottomFromBottom: 3.5 }), null)

  // 4. 复现用户 1920×1111 实机含左右石柱外框手动框选（总宽 249px ≈ 242.7@1080p，中心与真实 5 槽重合）：
  //    frame 模式应保持水平中心不变并居中收敛到标准 217@1080p，误差 < 1px，且垂直对齐新默认 3.5..10.0
  const rect1111 = { left: 0, top: 41, width: 1920, height: 1111 }
  const scale1111 = 1111 / 1080
  const userOuterFrame = {
    left: Math.round((313 - 12.82) * scale1111),
    top: 41 + 1111 - Math.round(108 * scale1111),
    right: Math.round((313 + 217 + 12.82) * scale1111),
    bottom: 41 + 1111 - Math.round(3.2 * scale1111)
  }
  const fixedFrame = calibrateFlaskBarFromPickedRegion(userOuterFrame, rect1111)
  assert.equal(fixedFrame.valid, true)
  assert.equal(fixedFrame.mode, 'frame')
  assert.equal(fixedFrame.calibration.barWidth, 217)
  assert.ok(Math.abs(fixedFrame.calibration.barLeft - 313) < 1, `frame 去石柱后 barLeft 误差应 < 1px，实际 ${fixedFrame.calibration.barLeft}`)
  assert.equal(fixedFrame.calibration.barBottomFromBottom, 3)
  assert.equal(fixedFrame.calibration.barTopFromBottom, 9.2)

  // 5. bar 模式略宽带入部分石柱（242@1080p）居中收敛至 217；精准 bar 框选（217/220）保持原值零回归
  const slightlyWideBar = {
    left: Math.round((313 - 12.5) * scale1111),
    top: 41 + 1111 - Math.round(9.2 * scale1111),
    right: Math.round((313 + 217 + 12.5) * scale1111),
    bottom: 41 + 1111 - Math.round(3 * scale1111)
  }
  const fixedBar = calibrateFlaskBarFromPickedRegion(slightlyWideBar, rect1111)
  assert.equal(fixedBar.valid, true)
  assert.equal(fixedBar.mode, 'bar')
  assert.equal(fixedBar.calibration.barWidth, 217)
  assert.ok(Math.abs(fixedBar.calibration.barLeft - 313) < 1)

  // 6. 复现图 2/图 3 超高宽条（高 34@1080p × 宽 230@1080p，aspectRatio=0.148 <= 0.16）：
  //    新规则按 normHeight <= 14 判定 bar，因此 34@1080p 必须强制走 frame 模式并锁定底部 [3.0..9.2]，杜绝半瓶高绿框
  const tallStripPicked = {
    left: Math.round(313 * scale1111),
    top: 41 + 1111 - Math.round(37 * scale1111),
    right: Math.round((313 + 230) * scale1111),
    bottom: 41 + 1111 - Math.round(3 * scale1111)
  }
  const fixedTallStrip = calibrateFlaskBarFromPickedRegion(tallStripPicked, rect1111)
  assert.equal(fixedTallStrip.valid, true)
  assert.equal(fixedTallStrip.mode, 'frame')
  assert.equal(fixedTallStrip.calibration.barBottomFromBottom, 3)
  assert.equal(fixedTallStrip.calibration.barTopFromBottom, 9.2)

  // 7. 高度上限收紧至 16@1080p：历史落盘的 35@1080p 超高畸形校准自动自愈清零并清除对应旧 manual 记录
  assert.equal(normalizeFlaskBarCalibration({ barLeft: 313, barWidth: 217, barTopFromBottom: 38.5, barBottomFromBottom: 3.5 }), null)
  assert.ok(normalizeFlaskBarCalibration({ barLeft: 313, barWidth: 217, barTopFromBottom: 19, barBottomFromBottom: 3 }))
  const healedCombat = normalizeCombatAssist({
    autoFlask: {
      calibrationsByServer: {
        cn: { barLeft: 313, barWidth: 217, barTopFromBottom: 39, barBottomFromBottom: 3.2 },
        international: { barLeft: 256, barWidth: 217, barTopFromBottom: 9.2, barBottomFromBottom: 3.0 }
      },
      alignmentRecordsByServer: {
        cn: { mode: 'manual', resolution: '1920×1111', verifiedAt: '2026-12-29T08:00:00.000Z' },
        international: { mode: 'manual', resolution: '1920×1080', verifiedAt: '2026-12-29T08:00:00.000Z' }
      }
    }
  })
  assert.equal(getAutoFlaskServerCalibration(healedCombat.autoFlask, 'cn'), null, '历史超高畸形校准应自动自愈回退默认')
  assert.equal(getAutoFlaskServerAlignmentRecord(healedCombat.autoFlask, 'cn'), null, '自愈后应清除失效 manual 记录')
  assert.equal(getAutoFlaskServerCalibration(healedCombat.autoFlask, 'international')?.barLeft, 256, '正常的国际服校准不应受影响')

  // 8. 向后兼容可选 slotRects[5] 单槽独立校准、一键推算全 5 槽与预览图比例反算
  const baseSlots = buildFlaskSlotRectsFromCalibration(null, 'cn')
  assert.equal(baseSlots.length, 5)
  baseSlots[4] = { left: 496.5, width: 32.5, topFromBottom: 9.5, bottomFromBottom: 2.8 }
  const perSlotCal = buildCalibrationFromFlaskSlotRects(baseSlots)
  assert.ok(perSlotCal && Array.isArray(perSlotCal.slotRects) && perSlotCal.slotRects.length === 5)
  assert.equal(perSlotCal.barLeft, baseSlots[0].left)
  assert.equal(perSlotCal.slotRects[4].left, 496.5)
  const derived5 = deriveAllFlaskSlotRectsFromSingleSlot(1, { left: 358, width: 32, topFromBottom: 9.0, bottomFromBottom: 3.0 })
  assert.equal(derived5.length, 5)
  assert.equal(derived5[1].left, 358)
  assert.ok(derived5[0].left < derived5[1].left && derived5[4].left > derived5[3].left)
  const fromStage = stageRectToFlaskSlotRect(
    { leftRatio: 0.1, rightRatio: 0.22, topRatio: 0.4, bottomRatio: 0.95 },
    { left: 290, top: 975, right: 575, bottom: 1111 },
    rect1111
  )
  assert.ok(fromStage && (fromStage.topFromBottom - fromStage.bottomFromBottom) <= POE_HUD_FLASK_BAR_MAX_HEIGHT, '预览图拉框高度应温和钳制 <= 16@1080p')
  assert.equal(normalizeFlaskSlotRect({ left: 313, width: 32, topFromBottom: 25, bottomFromBottom: 3 }), null, '单槽高度超 16 应拒绝')
})

test('自动喝药与主动触发同键冲突温和检测（不阻断启停）', () => {
  const cfg = normalizeCombatAssist({
    autoFlask: {
      slots: [
        { index: 0, enabled: false, key: '1', group: 'independent' },
        { index: 1, enabled: true, key: '2', group: 'A' },
        { index: 2, enabled: true, key: 'Q', group: 'A' }
      ]
    },
    loop: {
      items: [
        { id: 'l1', key: '1', intervalMs: 3000, enabled: true }, // 槽 1 未开启 -> 不算冲突
        { id: 'l2', key: '2', intervalMs: 4000, enabled: true }, // 冲突
        { id: 'l3', key: 'q', intervalMs: 4500, enabled: true }, // 大小写无关冲突
        { id: 'l4', key: '3', intervalMs: 4500, enabled: false } // 未开启 -> 不算冲突
      ]
    }
  })
  assert.deepEqual(findAutoFlaskLoopKeyConflicts(cfg), ['2', 'Q'])
  // 冲突仅温和提示，不阻断统一启停校验
  assert.equal(validateCombatAssist(cfg).isValid, true)
})

test('Client.txt 主动退回登录/选角界面识别，严禁误判正常切图与玩家聊天', () => {
  const line = body => `2026/12/28 02:15:00 123456 abcd [INFO Client 999] ${body}`

  // 1. 主动退回登录/选角与断连 -> disconnected
  for (const body of [
    'Connecting to login server at 127.0.0.1:20481',
    'Async connecting to sea.login.pathofexile.com:20481',
    '[SCENE] Set Source [Login]',
    '[SCENE] Set Source [SelectCharacter]',
    '[SCENE] Set Source [CharacterSelect]',
    'SelectCharacterState: entered',
    'LoginState: waiting'
  ]) {
    const parsed = parseClientLogLine(line(body))
    assert.equal(parsed?.type, 'game-state', body)
    assert.equal(parsed?.state, 'disconnected', body)
    assert.equal(parsed?.reason, 'logout', body)
  }

  const dc = parseClientLogLine(line('Disconnected from server'))
  assert.equal(dc?.state, 'disconnected')
  assert.equal(dc?.reason, 'disconnect')

  // 2. 正常切图与战斗日志严禁误判为 logout/disconnected
  assert.equal(parseClientLogLine(line('Got Instance Details from login server')), null)
  assert.equal(parseClientLogLine(line('[SCENE] Set Source [MapWorldsCemetery]')), null)
  assert.equal(parseClientLogLine(line('Connecting to instance server at 127.0.0.1:6112'))?.state, 'loading')
  assert.equal(parseClientLogLine(line('Generating level 83 area "MapWorldsCemetery" with seed 1'))?.type, 'area-entered')

  // 3. 玩家聊天引用这些关键词严禁误判
  for (const chat of [
    ': #玩家: Connecting to login server',
    ': @路人: [SCENE] Set Source [Login]',
    ': 路人: SelectCharacterState'
  ]) {
    assert.equal(parseClientLogLine(line(chat)), null, chat)
  }

  // 4. 门禁状态机与格式化文案
  const logoutGate = evaluateCombatAreaGate({
    enabled: true,
    clientState: 'started',
    gameState: 'disconnected',
    gameStateReason: 'logout'
  })
  assert.equal(logoutGate.paused, true)
  assert.equal(logoutGate.reason, 'logout')
  assert.equal(formatCombatAreaGateStatus(logoutGate), '已退回登录/选角')

  const deadGate = evaluateCombatAreaGate({
    enabled: true,
    clientState: 'started',
    gameState: 'in-game',
    areaId: 'MapWorldsBeach',
    playerDead: true
  })
  assert.equal(deadGate.paused, true)
  assert.equal(deadGate.reason, 'player-dead')
  assert.equal(formatCombatAreaGateStatus(deadGate), '角色已死亡（复活后自动恢复）')
})

test('IPC 仅开启自动喝药启停透传 server_id，以及 player-death 死亡暂停与三路自动恢复状态机', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-auto-flask-ipc-'))
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))

  const handlers = new Map()
  const launches = []
  const statusEvents = []
  const snapshotListeners = new Set()
  const eventListeners = new Set()

  let clientSnapshot = { enabled: true, state: 'started', gameState: 'in-game', gameStateReason: 'area-ready' }
  let clientContext = { areaId: 'MapWorldsBeach' }

  const moduleUrl = new URL('../electron/modules/ipc/combat.js', import.meta.url)
  const sandbox = {
    fs, path, URL, Buffer, Date, Math, Map, WeakSet, Set, setTimeout, clearTimeout, structuredClone, process, console,
    app: { isPackaged: false },
    fileURLToPath,
    createEventLineParser,
    createTailBuffer,
    writeJsonFileSyncSafe,
    createDefaultCombatAreaGate,
    evaluateCombatAreaGate,
    getAutoFlaskServerCalibration,
    normalizeCombatAssist,
    validateLoopAssist,
    validatePortalAssist,
    validatePotionAssist,
    validatePotionEngineConfig,
    normalizeAutomationTiming,
    pythonAutomationTiming,
    getElevatedAutomation: () => null,
    shouldRecordMechanicOcrFailure: () => false,
    MapMechanicRollerManager: null,
    ipcMain: { handle: (name, cb) => handlers.set(name, cb) },
    spawnOperationProcess: ({ pythonPath, scriptPath, args = [], fallbackSpawn }) => fallbackSpawn(pythonPath, [scriptPath, ...args]),
    stopPythonProcess: async (proc) => { proc.killed = true; proc.exitCode = 0; return true },
    spawn: (_python, args) => {
      const configPath = args[4]
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.pid = launches.length + 700
      child.exitCode = null
      child.killed = false
      launches.push({ args, configPath, config, child })
      return child
    }
  }
  const source = fs.readFileSync(moduleUrl, 'utf8')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function)/g, '')
    .replaceAll('import.meta.url', JSON.stringify(moduleUrl.href))
  vm.runInNewContext(`${source}\nglobalThis.__api = { registerCombatHandlers, cleanupCombatProcesses }`, sandbox)

  sandbox.__api.registerCombatHandlers(
    { detectPythonPath: () => 'fake-python', killPythonProcessTree: async () => true },
    {
      activateGameWindow: async () => ({ success: true }),
      describeGameActivationFailure: () => '',
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: { send: (ch, payload) => { if (ch === 'combat-status') statusEvents.push(payload) } }
      })
    },
    { getFilePaths: () => ({ tempDir }) },
    {
      server: { getContext: () => ({ id: 'international', capabilities: { combat: { gameInputAvailable: true } } }) },
      clientEvents: {
        snapshot: () => ({ ...clientSnapshot }),
        currentContext: () => (clientSnapshot.gameState === 'in-game' && clientContext ? { ...clientContext } : null),
        onSnapshot: listener => { snapshotListeners.add(listener); return () => snapshotListeners.delete(listener) },
        onEvent: listener => { eventListeners.add(listener); return () => eventListeners.delete(listener) }
      }
    }
  )

  const emitLogEvent = event => {
    for (const listener of eventListeners) listener(event)
  }

  // 1. 仅开启自动喝药（被动血蓝均关闭）即可成功启动 potion 进程，且透传 server_id='international'
  const autoOnlyConfig = normalizeCombatAssist({
    autoFlask: {
      slots: [
        { index: 0, enabled: false, key: '1', group: 'independent' },
        { index: 1, enabled: true, key: '2', group: 'A' },
        { index: 2, enabled: true, key: '3', group: 'A' }
      ]
    }
  })
  const started = await handlers.get('combat-start-potion')({}, { config: autoOnlyConfig })
  assert.equal(started.success, true)
  assert.equal(launches.length, 1)
  assert.equal(launches[0].config.server_id, 'international')
  assert.equal(launches[0].config.paused_by_area, false)
  assert.equal(launches[0].config.paused_by_death, false)

  // 2. 历史恢复的 player-death 不应触发暂停
  emitLogEvent({ type: 'player-death', recovered: true })
  assert.equal(JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8')).paused_by_death, false)

  // 3. 实时 player-death -> 进入死亡暂停态（paused_by_area=true, paused_by_death=true）
  emitLogEvent({ type: 'player-death', recovered: false })
  let runtimeJson = JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8'))
  assert.equal(runtimeJson.paused_by_area, true)
  assert.equal(runtimeJson.paused_by_death, true)
  assert.equal(statusEvents.at(-1)?.areaGate?.reason, 'player-dead')

  // 4. 恢复路径 A：复活后 Python 上报 flask_bar_active -> 立即解除死亡暂停
  launches[0].child.stdout.emit('data', Buffer.from(`EVENT ${JSON.stringify({ event: 'flask_bar_active', slot: 1 })}\n`))
  runtimeJson = JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8'))
  assert.equal(runtimeJson.paused_by_area, false)
  assert.equal(runtimeJson.paused_by_death, false)

  // 5. 恢复路径 B：再次死亡后切图（area-entered）自动恢复
  emitLogEvent({ type: 'player-death' })
  assert.equal(JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8')).paused_by_death, true)
  emitLogEvent({ type: 'area-entered', areaId: 'MapWorldsCemetery' })
  assert.equal(JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8')).paused_by_death, false)

  // 6. 恢复路径 C：再次死亡后停止并重新启动自动恢复
  emitLogEvent({ type: 'player-death' })
  assert.equal(JSON.parse(fs.readFileSync(launches[0].configPath, 'utf8')).paused_by_death, true)
  await handlers.get('combat-stop-potion')({})
  const restarted = await handlers.get('combat-start-potion')({}, { config: autoOnlyConfig })
  assert.equal(restarted.success, true)
  assert.equal(restarted.areaGate.reason, 'combat-area')
  assert.equal(restarted.areaGate.paused, false)

  await sandbox.__api.cleanupCombatProcesses()
})

test('combatService 仅开启自动喝药统一启停与仪表盘状态摘要', async () => {
  const storageMap = new Map()
  const serverStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  const calls = { startPotion: 0, stopPotion: 0, startLoop: 0, stopLoop: 0 }
  let potionRunning = false
  let loopRunning = false
  const combatStore = {
    running: false,
    loopRunning: false,
    lastError: '',
    loopLastError: '',
    areaGate: createDefaultCombatAreaGate(),
    applyStatus(status = {}) {
      if (status.areaGate) this.areaGate = status.areaGate
      if (status.event === 'area-gate') return
      if (status.origin === 'loop') {
        if (typeof status.running === 'boolean') this.loopRunning = status.running
      } else if (typeof status.running === 'boolean') {
        this.running = status.running
      }
    }
  }
  const settingsStore = {
    operationDelayMs: 40,
    fixedTiming: {},
    combatAssist: normalizeCombatAssist({
      autoFlask: {
        slots: [{ index: 1, enabled: true, key: '2', group: 'independent' }]
      }
    })
  }
  const combatText = readSource('src/utils/combatService.js')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')
    .replace(/export\s+async\s+function\s+/g, 'async function ')
    .replace(/export\s+function\s+/g, 'function ')
  const scope = {
    ElMessage: { success() {}, warning() {}, error() {}, info() {} },
    electronApi: {
      combat: {
        onStatus: () => () => {},
        getPotionStatus: async () => ({ running: potionRunning }),
        getLoopStatus: async () => ({ running: loopRunning }),
        updatePotionConfig: async () => ({ success: true }),
        startPotion: async () => { calls.startPotion++; potionRunning = true; return { success: true, processId: 301 } },
        stopPotion: async () => { calls.stopPotion++; potionRunning = false; return { success: true } },
        startLoop: async () => { calls.startLoop++; loopRunning = true; return { success: true, processId: 302 } },
        stopLoop: async () => { calls.stopLoop++; loopRunning = false; return { success: true } }
      }
    },
    useSettingsStore: () => settingsStore,
    useCombatStore: () => combatStore,
    hasEnabledLoopItem,
    hasEnabledPotionEngineTask,
    hasEnabledPotionResource,
    validateCombatAssist,
    validatePotionAssist,
    validatePotionEngineConfig,
    validateLoopAssist,
    reportDiagnosticFailure() {},
    reportDiagnosticRecovery() {},
    recordFeatureUsage() {},
    runWithConfigurationGuide: async () => false,
    canUseGameInput: () => true,
    serverStorage,
    collectCombatConfigurationIssues: ({ actionId, config }) => collectCombatConfigurationIssues({ actionId, config }),
    CONFIGURATION_ACTIONS,
    CONFIGURATION_MODULES: { combat: 'combat' },
    console
  }
  vm.runInNewContext(`${combatText}\nglobalThis.exports = { startCombatAssist, stopCombatAssist, syncRunningCombatAssist }`, scope)

  assert.equal(await scope.exports.startCombatAssist(), true)
  assert.equal(calls.startPotion, 1)
  assert.equal(calls.startLoop, 0)
  assert.equal(combatStore.running, true)

  // 仪表盘状态摘要：仅自动喝药 vs 被动+自动+主动触发
  assert.equal(evaluateCombatStatus({
    validation: { errors: [] },
    running: true,
    focused: true,
    passiveEnabled: false,
    autoFlaskEnabled: true,
    autoFlaskTriggers: 5
  }).statusText, '自动喝药 · 游戏窗口前台')

  assert.equal(evaluateCombatStatus({
    validation: { errors: [] },
    running: true,
    focused: true,
    passiveEnabled: true,
    autoFlaskEnabled: true,
    loopRunning: true,
    loopFocused: true
  }).statusText, '被动喝药 + 自动喝药 + 主动触发 · 游戏窗口前台')
})

test('前端页面布局顺序、命名统一、无坐标/色值输入框且未新增喝药快捷键', () => {
  const combatView = readSource('src/domains/combat/CombatView.vue')
  const idxSettings = combatView.indexOf('data-module="combat-settings"')
  const idxPassive = combatView.indexOf('data-module="passive-potion"')
  const idxAuto = combatView.indexOf('data-module="auto-flask"')
  const idxActive = combatView.indexOf('data-module="active-potion"')
  assert.ok(idxSettings >= 0 && idxPassive > idxSettings && idxAuto > idxPassive && idxActive > idxAuto, '四卡顺序必须为 喝药配置 -> 被动喝药 -> 自动喝药 -> 主动触发')
  assert.doesNotMatch(combatView, /主动喝药/)

  const autoCard = combatView.slice(idxAuto, idxActive)
  assert.match(autoCard, /对齐预览 \/ 校准/)
  assert.match(autoCard, /class="auto-flask-grid"/)
  assert.match(autoCard, /药剂\{\{\s*slot\.index \+ 1\s*\}\}/)
  assert.match(autoCard, /<el-switch[\s\S]*?v-model="slot\.enabled"/)
  assert.match(autoCard, /<el-select[\s\S]*?v-model="slot\.group"/)
  assert.match(autoCard, /独立续杯/)
  assert.match(autoCard, /A 组轮换/)
  assert.match(autoCard, /B 组轮换/)
  assert.doesNotMatch(autoCard, /KeyCaptureInput|<el-tag\b/i, '自动喝药卡片应保持 5 列精简布局，不展示按键输入框或顶栏多余标签')
  assert.doesNotMatch(autoCard, /HEX|#[0-9a-fA-F]{6}|CoordinateConfigurationField|<select\b/i, '自动喝药卡片不得出现原生下拉框、手动坐标或 HEX 色值输入框')
  assert.ok(autoCard.indexOf('auto-flask-conflict-alert') > autoCard.indexOf('auto-flask-grid'), '同键冲突提醒条应置于 5 列网格下方')
  assert.match(combatView, /\.auto-flask-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/)

  const dialog = readSource('src/domains/combat/AutoFlaskCalibrationDialog.vue')
  assert.match(dialog, /CalibrationVisualExample[\s\S]*?guide-key="combat\.auto-flask\.bar"[\s\S]*?variant="thumb"/)
  assert.match(dialog, /进入《流放之路 1》游戏画面.*5 个药瓶.*可见/)
  assert.match(dialog, /最左侧高亮为续喝触发区/)
  assert.match(dialog, /按当前槽对齐其余 4 槽/)
  assert.match(dialog, /画面未拍到药剂栏？全屏重选/)
  const footerIdx = dialog.indexOf('<template #footer>')
  const dialogEndIdx = dialog.indexOf('</el-dialog>')
  assert.ok(footerIdx >= 0 && dialogEndIdx > footerIdx, '校准弹窗应包含 footer 按钮区')
  const footerHtml = dialog.slice(footerIdx, dialogEndIdx)
  assert.match(footerHtml, /<el-button\b[^>]*type="primary"[^>]*@click="capturePreview\(\)"[^>]*>[\s\S]*?自动对齐[\s\S]*?<\/el-button>/, '自动对齐应作为主要按钮 (type="primary")')
  assert.match(footerHtml, /重新自动对齐/)
  const manualBtnMatch = footerHtml.match(/<el-button\b[^>]*@click="enterManualEdit"[^>]*>[\s\S]*?手动对齐[\s\S]*?<\/el-button>/)
  assert.ok(manualBtnMatch, '手动对齐应作为备选按钮进入画布编辑态')
  assert.doesNotMatch(manualBtnMatch[0], /type="primary"/, '手动对齐不得作为 primary 主按钮')
  assert.match(footerHtml, /保存校准/)
  assert.match(footerHtml, /恢复默认/)
  assert.doesNotMatch(dialog, /CoordinateConfigurationField|HEX/i)

  // P0/P1 契约：框选传 captureImage: false 与 minimumSize: { width: 60, height: 3 }，并优先读取 picked.selectedRegion
  assert.match(dialog, /pickScreenRegion\?\.\(\{[\s\S]*?captureImage:\s*false[\s\S]*?minimumSize:\s*\{\s*width:\s*60,\s*height:\s*3\s*\}/)
  assert.match(dialog, /const region = picked\.selectedRegion \|\| picked\.region \|\| picked/)

  const shortcutConfig = readSource('src/utils/shortcutConfig.js')
  assert.doesNotMatch(shortcutConfig, /autoFlask|flaskBar/i, '不应新增喝药专属全局快捷键')
})

test('screenPicker 支持自定义 minimumSize 放行 1080p 7px 药剂进度条带（captureImage:false），且缺省保持 20×10 零回归', async () => {
  const bar1080 = { left: 308, top: 1068, right: 524, bottom: 1075 }
  const tooThin = { left: 308, top: 1070, right: 524, bottom: 1072 }
  assert.equal(isRegionLargeEnough(bar1080, { width: 60, height: 3 }), true)
  assert.equal(isRegionLargeEnough(tooThin, { width: 60, height: 3 }), false)
  assert.equal(isRegionLargeEnough(bar1080), false, '未传 minimumSize 时应保持默认 20×10 零回归')

  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1920, height: options.height ?? 1080 }
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), { id: instances.length + 1 })
      instances.push(this)
    }
    static fromWebContents(sender) {
      return instances.find(win => win.webContents === sender) || null
    }
    setTitle() {}
    setAlwaysOnTop() {}
    getBounds() { return { ...this.bounds } }
    isDestroyed() { return this.destroyed }
    show() {}
    hide() {}
    loadFile() {}
    close() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    }
  }

  let captureCalls = 0
  const controller = createScreenPickerController({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => [{ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
      dipToScreenPoint: pt => ({ x: Math.round(pt.x), y: Math.round(pt.y) })
    },
    desktopCapturer: {
      getSources: async () => { captureCalls += 1; return [] }
    },
    installExternalLinkPolicy: () => {},
    minimizeMainWindowForAutomation: async () => {},
    getWindowActivation: () => ({
      activateGame: async () => ({ success: true }),
      activateMain: async () => ({ success: true })
    }),
    describeGameActivationFailure: () => ''
  })

  // 1. 传入 captureImage: false + minimumSize: { width: 60, height: 3 }
  const pickPromise = controller.pickScreenRegion({
    title: '框选 1~5 号药剂栏外框或底部进度条带',
    captureImage: false,
    minimumSize: { width: 60, height: 3 }
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  const win1 = instances.at(-1)
  assert.ok(win1)
  const ctxArg = (win1.options.webPreferences?.additionalArguments || []).find(arg => arg.startsWith('--screen-picker-context='))
  assert.ok(ctxArg, '应通过 --screen-picker-context 透传 minimumSize 给覆盖层')
  const parsedCtx = JSON.parse(Buffer.from(ctxArg.slice('--screen-picker-context='.length), 'base64url').toString('utf8'))
  assert.deepEqual(parsedCtx.minimumSize, { width: 60, height: 3 })

  // 过矮（2px）被拦截
  assert.equal(await controller.submitScreenPickerRegion(win1.webContents, tooThin), false)
  // 7px 高进度条带放行并直接返回 selectedRegion，且不触发截屏方差校验
  assert.equal(await controller.submitScreenPickerRegion(win1.webContents, bar1080), true)
  const pickedResult = await pickPromise
  assert.equal(pickedResult.success, true)
  assert.equal(pickedResult.canceled, false)
  assert.deepEqual(pickedResult.selectedRegion, bar1080)
  assert.equal(captureCalls, 0, 'captureImage: false 不应触发 desktopCapturer 截屏')

  // 2. 缺省未传 minimumSize 的既有调用方仍维持默认 20×10 拦截 7px 高选区（零回归）
  const defaultPromise = controller.pickScreenRegion({ captureImage: false })
  await new Promise(resolve => setTimeout(resolve, 10))
  const win2 = instances.at(-1)
  assert.equal(await controller.submitScreenPickerRegion(win2.webContents, bar1080), false, '缺省调用应拒绝 <10px 高度')
  assert.equal(await controller.submitScreenPickerRegion(win2.webContents, { left: 308, top: 1060, right: 524, bottom: 1075 }), true)
  const defaultResult = await defaultPromise
  assert.equal(defaultResult.success, true)
  assert.deepEqual(defaultResult.selectedRegion, { left: 308, top: 1060, right: 524, bottom: 1075 })
})

test('AutoFlaskCalibrationDialog 真实消费 { success: true, selectedRegion } 并透传 captureImage:false 与 minimumSize', async () => {
  const sfc = readSource('src/domains/combat/AutoFlaskCalibrationDialog.vue')
  const scriptMatch = sfc.match(/<script setup>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch)
  const pickFnMatch = scriptMatch[1].match(/async function pickFlaskBarRegion\(\)[\s\S]*?\n\}/)
  assert.ok(pickFnMatch)

  const pickCalls = []
  const emitted = []
  const previewCalls = []
  const messages = []
  const busy = { value: false }
  const pickingRegion = { value: false }
  const errorMessage = { value: '' }
  const manualEditing = { value: false }

  const boundsCalls = []
  const sandbox = {
    busy,
    pickingRegion,
    errorMessage,
    manualEditing,
    electronApi: {
      window: {
        getGameClientBounds: async (opts) => {
          boundsCalls.push(opts)
          return { success: true, clientRect: { left: 0, top: 0, width: 1920, height: 1080 } }
        },
        pickScreenRegion: async (options) => {
          pickCalls.push(options)
          return {
            success: true,
            canceled: false,
            displayId: '1',
            scaleFactor: 1,
            selectedRegion: { left: 312, top: 1068, right: 528, bottom: 1075 }
          }
        }
      }
    },
    calibrateFlaskBarFromPickedRegion,
    formatAutoFlaskResolution,
    buildAlignmentRecord: (mode, rect) => ({ mode, resolution: formatAutoFlaskResolution(rect), verifiedAt: '2026-12-29T09:00:00.000Z' }),
    commitAlignment: (nextCal, nextRecord) => {
      emitted.push(['update:alignment-record', nextRecord ? { ...nextRecord } : null])
      emitted.push(['update:calibration', nextCal ? { ...nextCal } : null])
    },
    ElMessage: { success: text => messages.push(text) },
    capturePreview: async (cal, opts) => { previewCalls.push([cal, opts]) }
  }

  vm.runInNewContext(`${pickFnMatch[0]}\nglobalThis.__pick = pickFlaskBarRegion`, sandbox)
  await sandbox.__pick()

  assert.equal(errorMessage.value, '', '不应出现解析失败报错')
  assert.equal(boundsCalls.length, 2, '框选前后应各读取一次 strictClientRect 客户区防止移动窗口漂移')
  assert.deepEqual(JSON.parse(JSON.stringify(boundsCalls[0])), { strictClientRect: true })
  assert.deepEqual(JSON.parse(JSON.stringify(boundsCalls[1])), { strictClientRect: true })
  assert.equal(pickCalls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(pickCalls[0])), {
    title: '紧贴 1~5 号药剂主体或底部进度条带框选',
    captureImage: false,
    minimumSize: { width: 60, height: 3 }
  })
  assert.equal(emitted.length, 2)
  assert.equal(emitted[0][0], 'update:alignment-record')
  assert.deepEqual(emitted[0][1], {
    mode: 'manual',
    resolution: '1920×1080',
    verifiedAt: '2026-12-29T09:00:00.000Z'
  })
  assert.equal(emitted[1][0], 'update:calibration')
  assert.deepEqual(emitted[1][1], {
    barLeft: 312,
    barWidth: 216,
    barTopFromBottom: 12,
    barBottomFromBottom: 5
  })
  assert.deepEqual(JSON.parse(JSON.stringify(previewCalls)), [[emitted[1][1], { alignMode: 'refine', sourceMode: 'manual' }]])
  assert.equal(messages.length, 1)
})

test('AutoFlaskCalibrationDialog 打开与重开不自动截屏/框选，仅主动点击触发且恢复默认原地重算叠加框', async () => {
  const sfc = readSource('src/domains/combat/AutoFlaskCalibrationDialog.vue')
  const scriptMatch = sfc.match(/<script setup>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch)

  const scriptBody = scriptMatch[1]
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\r?\n/gm, '')

  const customCalibration = {
    barLeft: 320,
    barWidth: 220,
    barTopFromBottom: 12,
    barBottomFromBottom: 5
  }
  const propsState = {
    modelValue: false,
    calibration: { ...customCalibration },
    alignmentRecord: { mode: 'manual', resolution: '1920×1111', verifiedAt: '2026-12-29T08:00:00.000Z' },
    slots: [
      { index: 0, enabled: false, key: '1', group: 'independent' },
      { index: 1, enabled: true, key: '2', group: 'A' },
      { index: 2, enabled: true, key: '3', group: 'A' },
      { index: 3, enabled: false, key: '4', group: 'independent' },
      { index: 4, enabled: false, key: '5', group: 'independent' }
    ]
  }
  const watchers = []
  const emitted = []
  const messages = []
  const calls = { bounds: 0, capture: [], pick: [] }
  const currentServer = { id: 'cn' }

  let nextFlaskAlignment = {
    matched: true,
    score: 0.72,
    withinDefaultTolerance: true,
    calibration: { barLeft: 313, barWidth: 217, barTopFromBottom: 9.2, barBottomFromBottom: 3.0 },
    offsetNormalized: { dx: 0, dy: 0, dw: 0 }
  }
  const sandbox = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    watch: (source, cb) => { watchers.push({ source, cb }) },
    onBeforeUnmount: () => {},
    defineProps: () => propsState,
    defineEmits: () => (event, payload) => {
      const cloned = payload && typeof payload === 'object' ? JSON.parse(JSON.stringify(payload)) : payload
      emitted.push([event, cloned])
      if (event === 'update:calibration') propsState.calibration = cloned
      if (event === 'update:alignment-record') propsState.alignmentRecord = cloned
    },
    ElMessage: { success: text => messages.push(text) },
    currentServer,
    CalibrationVisualExample: {},
    POE_HUD_FLASK_BAR_MAX_HEIGHT,
    POE_HUD_FLASK_BAR_MIN_HEIGHT,
    POE_HUD_FLASK_SLOT_MAX_WIDTH,
    POE_HUD_FLASK_SLOT_MIN_WIDTH,
    POE_HUD_REFERENCE_HEIGHT,
    buildCalibrationFromFlaskSlotRects,
    buildFlaskSlotRectsFromCalibration,
    calibrateFlaskBarFromPickedRegion,
    deriveAllFlaskSlotRectsFromSingleSlot,
    estimateFlaskBarGeometry,
    normalizeGameClientRect,
    formatAutoFlaskAlignmentStatus,
    formatAutoFlaskResolution,
    electronApi: {
      window: {
        getGameClientBounds: async () => {
          calls.bounds += 1
          return { success: true, clientRect: { left: 0, top: 0, width: 1920, height: 1080 } }
        },
        captureRegionPreview: async (options) => {
          calls.capture.push(options)
          return {
            success: true,
            previewUrl: 'data:image/png;base64,iVBORw0KGgo=',
            captureRegion: {
              left: Math.max(0, options.region.left - 24),
              top: Math.max(0, options.region.top - 24),
              right: Math.min(1920, options.region.right + 24),
              bottom: Math.min(1080, options.region.bottom + 24)
            },
            flaskAlignment: nextFlaskAlignment
          }
        },
        pickScreenRegion: async (options) => {
          calls.pick.push(options)
          return {
            success: true,
            canceled: false,
            selectedRegion: { left: 314, top: 1068, right: 530, bottom: 1075 }
          }
        }
      }
    }
  }

  vm.runInNewContext(
    `${scriptBody}\nglobalThis.__api = { capturePreview, pickFlaskBarRegion, enterManualEdit, cancelManualEdit, saveManualEdit, selectSlot, nudgeSelectedSlot, alignOtherSlotsFromSelected, resetCalibration, preview, errorMessage, overlaySlots, isAligned, statusTagText, alignedPlaceholderHint, manualEditing, selectedSlotIndex, draftSlotRects }`,
    sandbox
  )

  const triggerModelValue = (open) => {
    const prev = propsState.modelValue
    propsState.modelValue = open
    for (const w of watchers) {
      const val = typeof w.source === 'function' ? w.source() : w.source?.value
      if (val === open && prev !== open) w.cb(open, prev)
    }
  }

  // 1. 已校准状态下首次打开弹窗：严禁自动调用任何截屏或框选，仅清空残留错误
  sandbox.__api.errorMessage.value = '上次失败残留'
  triggerModelValue(true)
  assert.equal(calls.bounds, 0, '打开弹窗时不得自动探测游戏窗口')
  assert.equal(calls.capture.length, 0, '打开弹窗时严禁自动调用 captureRegionPreview')
  assert.equal(calls.pick.length, 0, '打开弹窗时严禁自动调用 pickScreenRegion')
  assert.equal(sandbox.__api.errorMessage.value, '', '打开弹窗时应清理上次残留报错')
  assert.equal(sandbox.__api.preview.value, null)
  assert.equal(sandbox.__api.isAligned.value, true)
  assert.equal(sandbox.__api.statusTagText.value, '已对齐（自定义校准 · 1920×1111）')
  assert.match(sandbox.__api.alignedPlaceholderHint.value, /上次对齐配置已持久保存（分辨率 1920×1111），重启后直接生效，无需重复对齐/)

  // 2. 关闭后再次打开弹窗：同样零截屏、零隐藏界面
  triggerModelValue(false)
  triggerModelValue(true)
  assert.equal(calls.capture.length, 0)
  assert.equal(calls.pick.length, 0)

  // 3. 已有歪斜自定义校准时点击「重新自动对齐」（传入 DOM 事件对象）：
  //    必须以区服默认几何为先验执行视觉对齐并传入 clampBounds，命中默认容差时自动清除旧歪斜校准
  await sandbox.__api.capturePreview({ type: 'click', target: {} })
  assert.equal(calls.capture.length, 1, '仅在主动点击时调用一次 captureRegionPreview')
  assert.deepEqual(calls.capture[0].clampBounds, { left: 0, top: 0, width: 1920, height: 1080 }, '预览截图必须透传 clampBounds 防止底部越界白条')
  assert.equal(calls.capture[0].flaskVisualAlign?.mode, 'auto')
  assert.equal(calls.capture[0].flaskVisualAlign?.calibration, null, '重新自动对齐必须以默认几何为先验，不得死锁沿用旧歪斜校准')
  assert.equal(propsState.calibration, null, '视觉匹配在默认容差内时应自动清除旧歪斜自定义校准')
  assert.equal(propsState.alignmentRecord?.mode, 'auto-default', '命中默认容差时应持久化 auto-default 验证记录')
  assert.equal(propsState.alignmentRecord?.resolution, '1920×1080')
  assert.ok(propsState.alignmentRecord?.verifiedAt)
  assert.equal(sandbox.__api.isAligned.value, true)
  assert.equal(sandbox.__api.statusTagText.value, '已对齐（自动定位 · 1920×1080）')
  assert.equal(sandbox.__api.preview.value?.geometry?.source, 'default')
  assert.equal(sandbox.__api.overlaySlots.value.length, 5)

  // 3a. 模拟重启后未截图再打开弹窗：即使 calibration=null，仍清晰回显「已对齐（自动定位 · 1920×1080）」与无需重复对齐提示
  sandbox.__api.preview.value = null
  assert.equal(sandbox.__api.isAligned.value, true)
  assert.equal(sandbox.__api.statusTagText.value, '已对齐（自动定位 · 1920×1080）')
  assert.match(sandbox.__api.alignedPlaceholderHint.value, /上次对齐配置已持久保存（分辨率 1920×1080），重启后直接生效，无需重复对齐/)

  // 3b. 视觉匹配检测到真实偏移（如超宽屏黑边）：自动写入精准对齐校准并记录 auto-custom
  nextFlaskAlignment = {
    matched: true,
    score: 0.74,
    withinDefaultTolerance: false,
    calibration: { barLeft: 340, barWidth: 217, barTopFromBottom: 10, barBottomFromBottom: 3.5 },
    offsetNormalized: { dx: 27, dy: 0 }
  }
  await sandbox.__api.capturePreview()
  assert.deepEqual(propsState.calibration, { barLeft: 340, barWidth: 217, barTopFromBottom: 10, barBottomFromBottom: 3.5 })
  assert.equal(propsState.alignmentRecord?.mode, 'auto-custom')
  assert.equal(sandbox.__api.statusTagText.value, '已对齐（自定义校准 · 1920×1080）')
  assert.equal(sandbox.__api.preview.value?.geometry?.source, 'custom')

  // 3c. 画面被遮挡/加载屏未识别到 5 槽：给出明确提示且不乱写畸形校准或覆盖既有对齐记录
  const prevCalibrationBeforeOccluded = propsState.calibration
  const prevRecordBeforeOccluded = propsState.alignmentRecord
  nextFlaskAlignment = { matched: false, reason: 'not-found', score: 0 }
  await sandbox.__api.capturePreview()
  assert.match(sandbox.__api.errorMessage.value, /未能从当前画面清晰识别 5 个药剂进度槽/)
  assert.deepEqual(propsState.calibration, prevCalibrationBeforeOccluded, '未识别到 5 槽时不得写入畸形校准')
  assert.deepEqual(propsState.alignmentRecord, prevRecordBeforeOccluded, '未识别到 5 槽时不得覆盖既有对齐记录')

  // 4. 截取过静态预览后关闭再重开：保留静态图且绝不重新自动截屏
  const capturesBeforeReopen = calls.capture.length
  triggerModelValue(false)
  triggerModelValue(true)
  assert.equal(calls.capture.length, capturesBeforeReopen, '重开弹窗时不得重新自动触发截屏')
  assert.ok(sandbox.__api.preview.value?.previewUrl)

  // 5. 点击「恢复默认」：不调用 captureRegionPreview，一并清除自定义校准与对齐记录，并原地按默认参数重算叠加框
  sandbox.__api.resetCalibration()
  assert.equal(calls.capture.length, capturesBeforeReopen, '恢复默认不应触发多余的切屏重截')
  assert.equal(emitted.at(-2)?.[0], 'update:alignment-record')
  assert.equal(emitted.at(-2)?.[1], null)
  assert.equal(emitted.at(-1)?.[0], 'update:calibration')
  assert.equal(emitted.at(-1)?.[1], null)
  assert.equal(propsState.alignmentRecord, null)
  assert.equal(sandbox.__api.isAligned.value, false)
  assert.equal(sandbox.__api.statusTagText.value, '国服默认自动定位')
  assert.equal(sandbox.__api.preview.value?.geometry?.source, 'default', '已有静态预览图时应原地按默认参数更新叠加框')

  // 6. 点击「手动对齐」：已有预览图时零切屏直接进入画布 5 矩形编辑态，支持单槽微调、按当前槽推算其余 4 槽并保存 slotRects
  const capturesBeforeCanvasEdit = calls.capture.length
  await sandbox.__api.enterManualEdit()
  assert.equal(calls.capture.length, capturesBeforeCanvasEdit, '已有实机预览图时进入画布编辑不得重新切屏截屏')
  assert.equal(sandbox.__api.manualEditing.value, true)
  assert.equal(sandbox.__api.draftSlotRects.value.length, 5)
  assert.equal(sandbox.__api.selectedSlotIndex.value, 1, '应默认选中首个已启用槽位（槽 2）')
  const origSlot2Left = sandbox.__api.draftSlotRects.value[1].left
  sandbox.__api.nudgeSelectedSlot(2, -1)
  assert.equal(sandbox.__api.draftSlotRects.value[1].left, origSlot2Left + 2, '方向键应精确 1px 微调当前槽位')
  sandbox.__api.alignOtherSlotsFromSelected()
  assert.equal(sandbox.__api.draftSlotRects.value[1].left, origSlot2Left + 2)
  assert.ok(sandbox.__api.draftSlotRects.value[0].left < sandbox.__api.draftSlotRects.value[1].left)
  sandbox.__api.saveManualEdit()
  assert.equal(sandbox.__api.manualEditing.value, false)
  assert.equal(propsState.alignmentRecord?.mode, 'manual')
  assert.ok(Array.isArray(propsState.calibration?.slotRects) && propsState.calibration.slotRects.length === 5, '画布保存应持久化向后兼容的 slotRects[5]')

  // 7. 兜底全屏框选（pickFlaskBarRegion）：触发框选并在保存成功后截取最新预览（refine 模式）
  nextFlaskAlignment = { matched: false, reason: 'not-found', score: 0 }
  await sandbox.__api.pickFlaskBarRegion()
  assert.equal(calls.pick.length, 1)
  assert.equal(calls.capture.length, capturesBeforeCanvasEdit + 1, '全屏框选成功后自动截取一次预览展示最新对齐效果')
  assert.equal(calls.capture.at(-1).flaskVisualAlign?.mode, 'refine')
  assert.equal(propsState.alignmentRecord?.mode, 'manual')
  assert.equal(sandbox.__api.preview.value?.geometry?.source, 'custom')
})

test('Python 视觉自动喝药全链路：暖黄检测、末端残余、消失防抖、HUD 守卫、A/B 编组轮换、空按退避、聊天守卫与死亡复活探测', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-auto-flask-py-'))
  const cfgPath = path.join(tempDir, 'potion_auto_flask.json')
  try {
    const exampleWebp = path.join(ROOT, 'src/assets/images/title-calibration/flask-bar-example.webp')
    const customSlotRects = buildCalibrationFromFlaskSlotRects([
      { left: 312.5, width: 32, topFromBottom: 9.0, bottomFromBottom: 3.0 },
      { left: 358.8, width: 32, topFromBottom: 9.4, bottomFromBottom: 3.1 },
      { left: 405.1, width: 31.8, topFromBottom: 9.0, bottomFromBottom: 3.0 },
      { left: 451.4, width: 32, topFromBottom: 9.2, bottomFromBottom: 2.9 },
      { left: 497.2, width: 32.5, topFromBottom: 9.2, bottomFromBottom: 3.0 }
    ])
    const parityCases = [
      ['cn', { left: 0, top: 0, width: 1920, height: 1080 }, null],
      ['international', { left: 0, top: 0, width: 1920, height: 1080 }, null],
      ['cn', { left: 0, top: 41, width: 1920, height: 1111 }, null],
      ['cn', { left: 0, top: 41, width: 1920, height: 1111 }, customSlotRects],
      ['international', { left: 0, top: 41, width: 1920, height: 1111 }, null],
      ['cn', { left: 0, top: 0, width: 1920, height: 1200 }, null],
      ['cn', { left: 0, top: 0, width: 2560, height: 1080 }, null],
      ['cn', { left: 0, top: 0, width: 2560, height: 1440 }, null],
      ['cn', { left: 0, top: 0, width: 2560, height: 1440 }, customSlotRects],
      ['international', { left: 0, top: 0, width: 2560, height: 1440 }, null],
      ['cn', { left: 0, top: 0, width: 3440, height: 1440 }, null],
      ['international', { left: 0, top: 0, width: 3440, height: 1440 }, null],
      ['cn', { left: 0, top: 0, width: 2880, height: 1620 }, null],
      ['cn', { left: 0, top: 0, width: 3840, height: 2036 }, null],
      ['cn', { left: 0, top: 0, width: 3840, height: 2160 }, null],
      ['cn', { left: 0, top: 0, width: 3840, height: 2160 }, customSlotRects],
      ['international', { left: 0, top: 0, width: 3840, height: 2160 }, null]
    ].map(([serverId, rect, calibration]) => {
      const geo = estimateFlaskBarGeometry(rect, { serverId, calibration })
      const cap = geo.captureRegion
      return {
        serverId,
        rect,
        calibration,
        captureRegion: [cap.left, cap.top, cap.right, cap.bottom],
        slotBoxes: geo.slots.map(s => [
          s.slotRegion.left - cap.left,
          s.slotRegion.top - cap.top,
          s.slotRegion.right - cap.left,
          s.slotRegion.bottom - cap.top
        ]),
        coreBoxes: geo.slots.map(s => [
          s.sampleRegion.left - cap.left,
          s.sampleRegion.top - cap.top,
          s.sampleRegion.right - cap.left,
          s.sampleRegion.bottom - cap.top
        ])
      }
    })
    const pythonCheck = `
import copy, importlib.util, json, threading, time
import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 0. JS 与 Python 两端在 1080p / 1111p / 1440p / 2036p / 4K（含单槽独立 slotRects）0px 严格一致
for case in json.loads(r'''${JSON.stringify(parityCases)}'''):
    lay = mod.compute_flask_bar_layout(case["rect"], server_id=case["serverId"], calibration=case.get("calibration"))
    cap = lay["capture_region"]
    assert [cap["left"], cap["top"], cap["right"], cap["bottom"]] == case["captureRegion"], (case, cap)
    assert [list(b) for b in lay["slot_boxes"]] == case["slotBoxes"], (case, lay["slot_boxes"])
    assert [list(b) for b in lay["core_boxes"]] == case["coreBoxes"], (case, lay["core_boxes"])

# 0b. Python 端同步拦截历史超高畸形校准（>16@1080p 返回 None 回退默认）
assert mod.normalize_flask_bar_calibration({"barLeft": 313, "barWidth": 217, "barTopFromBottom": 39.0, "barBottomFromBottom": 3.5}) is None
assert mod.AutoFlaskController().debounce_frames == 2

def wait_until(predicate, timeout=3.0, step=0.01, desc="condition"):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(step)
    assert predicate(), f"等待超时 ({timeout}s): {desc}"

# 1. 暖黄进度条最左侧末端检测：1080p 剩 <=1px / 4K 剩 <=3px 触发、抗盒高留白、抗噪连通性、白色数字防误判
def make_patch(w=6, h=6, fill_bgr=(8, 8, 8), bar_cols=0, bar_rows=4, bar_bgr=(153, 215, 249)):
    arr = np.full((h, w, 3), fill_bgr, dtype=np.uint8)
    if bar_cols > 0 and bar_rows > 0:
        y0 = max(0, (h - bar_rows) // 2)
        arr[y0:y0 + bar_rows, :bar_cols] = bar_bgr
    return arr

assert mod.detect_warm_yellow_bar(make_patch(w=6, h=6, bar_cols=6, bar_rows=4), scale=1.0)[0] is True, "1080p #F9D799 全亮应命中"
assert mod.detect_warm_yellow_bar(make_patch(w=6, h=6, bar_cols=3, bar_rows=4, bar_bgr=(110, 178, 215)), scale=1.0)[0] is True, "1080p 容差暖黄应命中"
assert mod.detect_warm_yellow_bar(make_patch(w=6, h=6, bar_cols=2, bar_rows=4), scale=1.0)[0] is True, "1080p 最左剩 2px 仍维持激活"
assert mod.detect_warm_yellow_bar(make_patch(w=6, h=6, bar_cols=1, bar_rows=4), scale=1.0)[0] is False, "1080p 最左剩 <=1px 应触发续喝"
assert mod.detect_warm_yellow_bar(make_patch(w=6, h=14, bar_cols=3, bar_rows=5), scale=1.0)[0] is True, "略高手动微调盒(14px含5px黄条)应稳定命中"
assert mod.detect_warm_yellow_bar(make_patch(w=12, h=12, bar_cols=4, bar_rows=8), scale=2.0)[0] is True, "4K 最左剩 4px 仍维持激活"
assert mod.detect_warm_yellow_bar(make_patch(w=12, h=12, bar_cols=3, bar_rows=8), scale=2.0)[0] is False, "4K 最左剩 <=3px 应触发续喝"
# 对角不连通 2px 噪点必须被二维连通校验拒收
diag_noise = np.full((8, 6, 3), (8, 8, 8), dtype=np.uint8)
diag_noise[0:2, 0] = (153, 215, 249)
diag_noise[5:7, 1] = (153, 215, 249)
assert mod.detect_warm_yellow_bar(diag_noise, scale=1.0)[0] is False, "不连通对角残噪绝不可误判激活"
assert mod.detect_warm_yellow_bar(make_patch(bar_cols=0), scale=1.0)[0] is False, "全暗底槽应判熄灭"
assert mod.detect_warm_yellow_bar(make_patch(bar_cols=6, bar_bgr=(242, 244, 246)), scale=1.0)[0] is False, "纯白数字像素绝不可误判为黄条"
assert mod.detect_warm_yellow_bar(make_patch(bar_cols=6, bar_bgr=(40, 45, 210)), scale=1.0)[0] is False, "纯红色像素绝不可误判为黄条"

# 2. 实机示例图 flask-bar-example.webp 精准检测（槽 2 亮起，其余 4 槽熄灭）与 HUD 守卫
img_bgr = np.array(Image.open(r"${exampleWebp}").convert("RGB"))[:, :, ::-1].copy()
# flask-bar-example.webp 裁自 2036p 实机图 (x=45..660, y=60..332)，槽 1 黑色槽左缘在 crop 内 x=148，客户区底边在 crop 内 y=268
layout = mod.compute_flask_bar_layout({"left": 0, "top": 0, "right": 3840, "bottom": 2036}, server_id="cn")
cap = layout["capture_region"]
offset_x = int(round(mod.FLASK_BAR_DEFAULTS["cn"]["barLeft"] * (2036 / 1080))) - 148
offset_y = 2036 - 268
roi_real = img_bgr[cap["top"] - offset_y:cap["bottom"] - offset_y, cap["left"] - offset_x:cap["right"] - offset_x].copy()
vis_real, actives_real = mod.inspect_flask_bar_frame(roi_real, layout)
assert vis_real is True and actives_real == [False, True, False, False, False], (vis_real, actives_real)
for idx, (cx0, cy0, cx1, cy1) in enumerate(layout["core_boxes"]):
    act_i, metrics_i = mod.detect_warm_yellow_bar(roi_real[cy0:cy1, cx0:cx1], scale=layout["scale"])
    if idx == 1:
        assert act_i is True and metrics_i["max_run_ratio"] == 1.0, (idx, act_i, metrics_i)
    else:
        assert act_i is False and metrics_i["max_run_ratio"] == 0.0, (idx, act_i, metrics_i)

roi_all_off = roi_real.copy()
sl, st, sr, sb = layout["slot_boxes"][1]
roi_all_off[st:sb, sl:sr] = 8
vis_off, actives_off = mod.inspect_flask_bar_frame(roi_all_off, layout)
assert vis_off is True and actives_off == [False, False, False, False, False], (vis_off, actives_off)

assert mod.inspect_flask_bar_frame(np.zeros_like(roi_real), layout)[0] is False, "纯黑屏应触发 HUD 守卫"
assert mod.inspect_flask_bar_frame((roi_all_off.astype(np.float32) * 0.25).astype(np.uint8), layout)[0] is False, "ESC 压暗遮罩应触发 HUD 守卫"
assert mod.inspect_flask_bar_frame(np.full_like(roi_real, 128), layout)[0] is False, "均匀灰全屏界面应触发 HUD 守卫"

# 3. AutoFlaskController：连续 3 帧消失防抖、A/B 编组无缝轮换、组保护窗与充能耗尽空按退避
ctrl = mod.AutoFlaskController(
    debounce_frames=3,
    base_cooldown_ms=800,
    backoff_cooldown_ms=2000,
    verify_window_ms=1000,
    unverified_threshold=2,
    group_guard_ms=700,
)
slots_cfg = [
    {"index": 0, "enabled": False, "key": "1", "group": "independent"},
    {"index": 1, "enabled": True, "key": "2", "group": "A"},
    {"index": 2, "enabled": True, "key": "3", "group": "A"},
    {"index": 3, "enabled": True, "key": "4", "group": "B"},
    {"index": 4, "enabled": True, "key": "5", "group": "independent"},
]

# 3a. 连续 2 帧消失不触发，中间闪亮一次重置防抖
assert ctrl.evaluate(slots_cfg, [False, False, False, True, False], 1000) == []
assert ctrl.evaluate(slots_cfg, [False, False, False, True, False], 1025) == []
assert ctrl.evaluate(slots_cfg, [False, True, False, True, True], 1050) == []  # 重置防抖
assert ctrl.evaluate(slots_cfg, [False, False, False, True, False], 1075) == []
assert ctrl.evaluate(slots_cfg, [False, False, False, True, False], 1100) == []

# 3b. 第 3 帧确认消失：独立槽 5 与 A 组首个槽 2 触发；A 组仅触发 1 瓶，绝不双按 2 和 3
t1 = ctrl.evaluate(slots_cfg, [False, False, False, True, False], 1125)
assert t1 == [(4, "5", "independent"), (1, "2", "A")], f"应触发槽 5 与 A 组槽 2: {t1}"
ctrl.record_triggered(4, "independent", 1125, slots_cfg)
ctrl.record_triggered(1, "A", 1125, slots_cfg)

# 3c. A 组保护窗 700ms 内，即使槽 2 和槽 3 都未亮也不应立即触发槽 3
for step_ms in (1200, 1400, 1700):
    assert ctrl.evaluate(slots_cfg, [False, False, False, True, True], step_ms) == []

# 3d. A 组保护窗过去且槽 2 仍亮着 -> 同组槽 3 不触发
assert ctrl.evaluate(slots_cfg, [False, True, False, True, True], 1900) == []
# 槽 2 熄灭连续 3 帧 -> 游标轮换到槽 3
assert ctrl.evaluate(slots_cfg, [False, False, False, True, True], 1925) == []
assert ctrl.evaluate(slots_cfg, [False, False, False, True, True], 1950) == []
t2 = ctrl.evaluate(slots_cfg, [False, False, False, True, True], 1975)
assert t2 == [(2, "3", "A")], f"A 组应按游标轮换触发槽 3: {t2}"
ctrl.record_triggered(2, "A", 1975, slots_cfg)

# 3e. 充能耗尽空按退避：独立槽 5 连续触发 2 次后 1 秒内均未见黄条亮起 -> 退避至 2000ms；黄条亮起立即恢复 800ms
ctrl_bo = mod.AutoFlaskController(debounce_frames=1, base_cooldown_ms=800, backoff_cooldown_ms=2000, verify_window_ms=1000, unverified_threshold=2)
one_slot = [{"index": 4, "enabled": True, "key": "5", "group": "independent"}]
assert ctrl_bo.evaluate(one_slot, [False]*5, 1000) == [(4, "5", "independent")]
ctrl_bo.record_triggered(4, "independent", 1000, one_slot)
assert ctrl_bo.evaluate(one_slot, [False]*5, 1799) == []  # 800ms 基础冷却未到
assert ctrl_bo.evaluate(one_slot, [False]*5, 1800) == [(4, "5", "independent")]  # 第 2 次触发
ctrl_bo.record_triggered(4, "independent", 1800, one_slot)
assert ctrl_bo.slots[4].consecutive_unverified == 1
assert ctrl_bo.evaluate(one_slot, [False]*5, 2800) == []  # 第 2 次在 1000ms 后仍未见黄条 -> 立即进入 2000ms 退避（需等到 3800ms）
assert ctrl_bo.slots[4].backoff_active is True
assert ctrl_bo.evaluate(one_slot, [False]*5, 3799) == []
assert ctrl_bo.evaluate(one_slot, [False]*5, 3800) == [(4, "5", "independent")]  # 退避 2000ms 轻试探
ctrl_bo.record_triggered(4, "independent", 3800, one_slot)
# 黄条亮起 -> 立刻恢复 800ms 基础冷却
assert ctrl_bo.evaluate(one_slot, [False, False, False, False, True], 3900) == []
assert ctrl_bo.slots[4].backoff_active is False
assert ctrl_bo.slots[4].consecutive_unverified == 0
assert ctrl_bo.evaluate(one_slot, [False]*5, 4600) == [(4, "5", "independent")]

# 4. ChatInputGuard：Enter 切换、打字续期、Esc/鼠标点击立即恢复、空闲超时自动自恢复绝不锁死
guard = mod.ChatInputGuard(idle_timeout_ms=3500, max_duration_ms=15000)
pressed = set()
reader = lambda vk: 0x8000 if vk in pressed else 0
assert guard.update(1000, focused=True, paused=False, key_state_reader=reader) is False
pressed = {0x0D}  # 按 Enter 开启聊天
assert guard.update(1100, focused=True, paused=False, key_state_reader=reader) is True
pressed = set()
assert guard.update(1500, focused=True, paused=False, key_state_reader=reader) is True
pressed = {0x41}  # 打字 'A' 续期
assert guard.update(3500, focused=True, paused=False, key_state_reader=reader) is True
pressed = set()
assert guard.update(6900, focused=True, paused=False, key_state_reader=reader) is True
assert guard.update(7100, focused=True, paused=False, key_state_reader=reader) is False, "超过空闲阈值应自动自恢复不锁死"
# 再次按 Enter 后按鼠标左键立即恢复
pressed = {0x0D}
assert guard.update(8000, focused=True, paused=False, key_state_reader=reader) is True
pressed = {0x01}
assert guard.update(8100, focused=True, paused=False, key_state_reader=reader) is False, "点击鼠标应立即退出聊天态"

# 5. run_potion 端到端集成：仅自动喝药触发 + 与被动喝药独立限流 + 死亡暂停下检测黄条亮起上报 flask_bar_active
events = []
sent = []
state = {"roi": roi_all_off}

class FakeCapturer:
    def grab_bgr(self, _rect):
        return state["roi"]
    def close(self):
        pass

mod.signal.signal = lambda *a, **k: None
mod.is_game_foreground = lambda: True
mod.foreground_game_client_state = lambda: (True, "Path of Exile", "game-foreground", "pathofexile.exe", {"left": 0, "top": 0, "right": 3840, "bottom": 2036}, None)
mod.is_blocking_modifier_pressed = lambda reader=None: False
mod._create_flask_capturer = lambda: FakeCapturer()
mod.send_sequence = lambda keys, **kwargs: (sent.extend(keys), len(keys))[1]
mod.emit = lambda event, **payload: events.append((event, payload))
mod.ChatInputGuard.update = lambda self, *a, **k: False

# 5a. 死亡暂停下（paused_by_area=True, paused_by_death=True）：观测到槽 2 亮起上报 flask_bar_active 且绝不发键
cfg_dead = {
    "server_id": "cn",
    "paused_by_area": True,
    "paused_by_death": True,
    "potion": {"scanIntervalMs": 15, "health": {"enabled": False}, "mana": {"enabled": False}},
    "autoFlask": {
        "scanIntervalMs": 15,
        "slots": [{"index": 1, "enabled": True, "key": "2", "group": "independent"}]
    }
}
state["roi"] = roi_real
with open(r"${cfgPath}", "w", encoding="utf-8") as f:
    json.dump(cfg_dead, f)
t = threading.Thread(target=mod.run_potion, args=(copy.deepcopy(cfg_dead), r"${cfgPath}"), daemon=True)
t.start()
wait_until(lambda: any(e == "flask_bar_active" and p.get("slot") == 1 for e, p in events), desc="死亡暂停态检测到黄条亮起应上报 flask_bar_active")
assert sent == [], f"死亡暂停态下绝不可发键: {sent}"

# 5b. 切回战斗态且槽 2 熄灭 -> 正常触发 '2' 并上报 triggered(resource='auto_flask')
state["roi"] = roi_all_off
cfg_live = copy.deepcopy(cfg_dead)
cfg_live["paused_by_area"] = False
cfg_live["paused_by_death"] = False
cfg_live["_revision"] = 2
with open(r"${cfgPath}", "w", encoding="utf-8") as f:
    json.dump(cfg_live, f)
import os
st_now = os.stat(r"${cfgPath}").st_mtime_ns
os.utime(r"${cfgPath}", ns=(st_now + 30_000_000, st_now + 30_000_000))
wait_until(lambda: any(e == "triggered" and p.get("resource") == "auto_flask" and p.get("key") == "2" for e, p in events), desc="恢复战斗后应触发自动喝药槽 2")
mod.stop_running()
t.join(timeout=3)
assert "2" in sent
print("OK")
`
    const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 25000 })
    assert.equal(output.trim(), 'OK')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('autoFlask 按区服隔离校准与验证记录、老配置单份 calibration 自动迁移与 Python 端跨服隔离', () => {
  // 1. 老配置仅有国服单份 calibration（barLeft >= 284）：自动迁移到 cn，绝不污染 international
  const legacyCn = normalizeCombatAssist({
    autoFlask: {
      calibration: { barLeft: 318.2, barWidth: 217, barTopFromBottom: 10, barBottomFromBottom: 3.5 }
    }
  })
  assert.deepEqual(getAutoFlaskServerCalibration(legacyCn.autoFlask, 'cn'), {
    barLeft: 318.2,
    barWidth: 217,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5
  })
  assert.equal(getAutoFlaskServerCalibration(legacyCn.autoFlask, 'international'), null)

  // 2. 老配置仅有国际服单份 calibration（barLeft < 284）：自动迁移到 international，绝不污染 cn
  const legacyIntl = normalizeCombatAssist({
    autoFlask: {
      calibration: { barLeft: 256.5, barWidth: 217, barTopFromBottom: 10, barBottomFromBottom: 3.5 }
    }
  })
  assert.deepEqual(getAutoFlaskServerCalibration(legacyIntl.autoFlask, 'international'), {
    barLeft: 256.5,
    barWidth: 217,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5
  })
  assert.equal(getAutoFlaskServerCalibration(legacyIntl.autoFlask, 'cn'), null)

  // 3. 国服写入 auto-default（calibration=null + alignmentRecord），国际服写入 manual 自定义校准，重启后严格隔离且均保留
  let autoFlask = createDefaultCombatAssist().autoFlask
  autoFlask = setAutoFlaskServerAlignment(autoFlask, 'cn', {
    calibration: null,
    alignmentRecord: { mode: 'auto-default', resolution: '3840x2160', verifiedAt: '2026-12-29T09:00:00.000Z' }
  })
  autoFlask = setAutoFlaskServerAlignment(autoFlask, 'international', {
    calibration: { barLeft: 262, barWidth: 217, barTopFromBottom: 10, barBottomFromBottom: 3.5 },
    alignmentRecord: { mode: 'manual', resolution: { width: 1920, height: 1111 }, verifiedAt: '2026-12-29T09:05:00.000Z' }
  })

  // 模拟落盘后重启重新 normalizeCombatAssist
  const restored = normalizeCombatAssist(JSON.parse(JSON.stringify({ autoFlask })))
  assert.equal(getAutoFlaskServerCalibration(restored.autoFlask, 'cn'), null)
  assert.deepEqual(getAutoFlaskServerAlignmentRecord(restored.autoFlask, 'cn'), {
    mode: 'auto-default',
    resolution: '3840×2160',
    verifiedAt: '2026-12-29T09:00:00.000Z'
  })
  assert.equal(
    formatAutoFlaskAlignmentStatus({
      calibration: getAutoFlaskServerCalibration(restored.autoFlask, 'cn'),
      alignmentRecord: getAutoFlaskServerAlignmentRecord(restored.autoFlask, 'cn')
    }).label,
    '已对齐（自动定位 · 3840×2160）'
  )

  assert.deepEqual(getAutoFlaskServerCalibration(restored.autoFlask, 'international'), {
    barLeft: 262,
    barWidth: 217,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5
  })
  assert.deepEqual(getAutoFlaskServerAlignmentRecord(restored.autoFlask, 'international'), {
    mode: 'manual',
    resolution: '1920×1111',
    verifiedAt: '2026-12-29T09:05:00.000Z'
  })
  assert.equal(
    formatAutoFlaskAlignmentStatus({
      calibration: getAutoFlaskServerCalibration(restored.autoFlask, 'international'),
      alignmentRecord: getAutoFlaskServerAlignmentRecord(restored.autoFlask, 'international')
    }).label,
    '已对齐（自定义校准 · 1920×1111）'
  )

  // 4. 在国服恢复默认仅清国服，不得影响国际服已保存校准
  const cnReset = setAutoFlaskServerAlignment(restored.autoFlask, 'cn', { calibration: null, alignmentRecord: null })
  assert.equal(getAutoFlaskServerAlignmentRecord(cnReset, 'cn'), null)
  assert.deepEqual(getAutoFlaskServerCalibration(cnReset, 'international'), {
    barLeft: 262,
    barWidth: 217,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5
  })
  assert.equal(getAutoFlaskServerAlignmentRecord(cnReset, 'international')?.mode, 'manual')

  // 5. Python 端 _resolve_auto_flask_calibration 严格按 server_id 读取
  const pyOut = execFileSync(PYTHON_EXE, ['-c', `
import importlib.util, json
spec = importlib.util.spec_from_file_location("combat_assist", r"${path.join(ROOT, 'src/assets/scripts/combat_assist_template.py')}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = json.loads(r'''${JSON.stringify(restored.autoFlask)}''')
assert mod._resolve_auto_flask_calibration(cfg, "cn") is None
assert mod._resolve_auto_flask_calibration(cfg, "international")["barLeft"] == 262
print("OK")
`], { encoding: 'utf8', timeout: 15000 })
  assert.equal(pyOut.trim(), 'OK')
})

test('自动喝药对齐变更立即同步落盘（绕过 150ms 防抖与异步 IPC 窗口），刚对齐立刻重启不丢失', async () => {
  // 1. 验证 CombatView.vue 对齐更新绕过 150ms 防抖并透传 immediateLocalPersist: true，且喝药页回显简洁状态
  const combatView = readSource('src/domains/combat/CombatView.vue')
  assert.match(combatView, /auto-flask-alignment-status/)
  assert.match(combatView, /function flushAutoFlaskAlignmentImmediately\(\)[\s\S]*?clearTimeout\(saveTimer\)[\s\S]*?saveCombatConfig\(\{\s*immediateLocalPersist:\s*true\s*\}\)/)

  // 2. 验证 settingsStore.updateCombatAssist 在 immediateLocalPersist: true 下于异步 IPC 完成前已同步写入 localStorage
  const storeSource = readSource('src/domains/settings/settingsStore.js')
  const fnMatch = storeSource.match(/function updateCombatAssist\(config,\s*\{\s*immediateLocalPersist = false\s*\}\s*=\s*\{\}\)\s*\{[\s\S]*?\n  \}/)
  assert.ok(fnMatch, 'settingsStore 应实现支持 immediateLocalPersist 的 updateCombatAssist')

  let resolvePotionIpc
  const pendingPotionPromise = new Promise(resolve => { resolvePotionIpc = resolve })
  const storageMap = new Map()
  const combatAssist = { value: createDefaultCombatAssist() }
  const saveCalls = []
  const sandbox = {
    combatAssist,
    combatConfigRevision: 0,
    combatCommitQueue: Promise.resolve(),
    normalizeCombatAssist,
    saveSettings: () => {
      const payload = JSON.stringify({ combatAssist: combatAssist.value })
      storageMap.set('settings', payload)
      saveCalls.push(JSON.parse(payload))
    },
    electronApi: {
      combat: {
        updatePotionConfig: () => pendingPotionPromise,
        updateLoopConfig: async () => ({ success: true })
      }
    },
    console
  }
  vm.runInNewContext(`${fnMatch[0]}\nglobalThis.__update = updateCombatAssist`, sandbox)

  const nextCombat = createDefaultCombatAssist()
  nextCombat.autoFlask = setAutoFlaskServerAlignment(nextCombat.autoFlask, 'cn', {
    calibration: null,
    alignmentRecord: { mode: 'auto-default', resolution: '3840×2160', verifiedAt: '2026-12-29T09:10:00.000Z' }
  })

  // 发起保存但故意不 resolve 异步 IPC，模拟用户在对齐成功瞬间立刻重启应用
  const pendingCommit = sandbox.__update(nextCombat, { immediateLocalPersist: true })
  assert.equal(saveCalls.length, 1, 'immediateLocalPersist: true 应在等待异步 IPC 返回前立即同步落盘')
  const persistedBeforeIpc = normalizeCombatAssist(JSON.parse(storageMap.get('settings')).combatAssist)
  assert.deepEqual(getAutoFlaskServerAlignmentRecord(persistedBeforeIpc.autoFlask, 'cn'), {
    mode: 'auto-default',
    resolution: '3840×2160',
    verifiedAt: '2026-12-29T09:10:00.000Z'
  })

  // 正常完成 IPC 后仍保持一致
  resolvePotionIpc({ success: true, config: persistedBeforeIpc, revision: 1 })
  const commitResult = await pendingCommit
  assert.equal(commitResult.success, true)
  assert.equal(getAutoFlaskServerAlignmentRecord(combatAssist.value.autoFlask, 'cn')?.mode, 'auto-default')
})
