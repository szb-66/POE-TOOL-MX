import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import {
  DEFAULT_QUICK_SESSION_IDS,
  QUICK_SESSION_STORAGE_KEY,
  loadQuickSessionIds,
  normalizeQuickSessionIds,
  runQuickSessionStart,
  runQuickSessionStop,
  saveQuickSessionIds,
  useQuickSessionStore
} from '../src/stores/quickSession.js'
import {
  DEFAULT_EMERGENCY_STOP_SHORTCUT,
  collectActiveTasks,
  evaluateGameConnection,
  formatEmergencyStopFeedback,
  useGlobalActivityStore
} from '../src/stores/globalActivity.js'
import { DASHBOARD_MODULE_GROUPS, groupDashboardModules } from '../src/domains/dashboard/dashboardGroups.js'
import { evaluateMechanicRollerStatus } from '../src/domains/dashboard/dashboardStatus.js'
import {
  GAME_NOT_RUNNING_HEALTH_ITEM,
  collapseAttentionHealthItems,
  healthActionForItem
} from '../src/domains/dashboard/healthActions.js'
import { createApplicationTrayController } from '../electron/modules/lifecycle/tray.js'
import { WINDOW_CLOSE_BEHAVIOR_TRAY } from '../shared/windowCloseBehavior.js'

function withStorage(t, initial = {}) {
  const map = new Map(Object.entries(initial))
  const prev = globalThis.localStorage
  globalThis.localStorage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  }
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return map
}

function readRepo(relPath) {
  return readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
}

test('quickSession: 组合规范化与持久化读写正确处理默认值与非法项', t => {
  const storage = withStorage(t)

  assert.deepEqual(loadQuickSessionIds(globalThis.localStorage), [...DEFAULT_QUICK_SESSION_IDS])
  assert.deepEqual(
    normalizeQuickSessionIds(['combat', 'unknown', 'bag', 'combat', 'priceCheck']),
    ['combat', 'bag', 'priceCheck']
  )

  saveQuickSessionIds(['bag', 'mapTracker', 'invalid'], globalThis.localStorage)
  assert.deepEqual(loadQuickSessionIds(globalThis.localStorage), ['bag', 'mapTracker'])
  assert.ok(storage.get(QUICK_SESSION_STORAGE_KEY).includes('"version":1'))
})

test('quickSession: 一键开刷在单项未校准时跳过并保留校准入口，其余就绪项正常启动', async () => {
  const started = []
  let calibrated = false
  const report = await runQuickSessionStart({
    selectedIds: ['combat', 'bag', 'mapTracker', 'priceCheck'],
    adapters: {
      combat: {
        label: '战斗喝药',
        isRunning: () => false,
        validate: () => ({ ok: true, errors: [] }),
        start: async () => { started.push('combat'); return true }
      },
      bag: {
        label: '背包入库',
        isRunning: () => false,
        validate: () => ({ ok: false, errors: ['请框选仓库标题模板'] }),
        start: async () => { started.push('bag'); return true },
        calibrate: () => { calibrated = true }
      },
      mapTracker: {
        label: '地图追踪',
        isRunning: () => true,
        validate: () => ({ ok: true, errors: [] }),
        start: async () => { started.push('mapTracker'); return true }
      },
      priceCheck: {
        label: '悬停查价',
        isRunning: () => false,
        validate: () => ({ ok: true, errors: [] }),
        start: async () => { started.push('priceCheck'); return true }
      }
    }
  })

  assert.deepEqual(started, ['combat', 'priceCheck'])
  assert.deepEqual(report.started.map(item => item.id), ['combat', 'priceCheck'])
  assert.deepEqual(report.alreadyRunning.map(item => item.id), ['mapTracker'])
  assert.equal(report.needsCalibration.length, 1)
  assert.equal(report.needsCalibration[0].id, 'bag')
  assert.equal(report.needsCalibration[0].reason, '请框选仓库标题模板')
  assert.equal(report.failed.length, 0)

  report.needsCalibration[0].calibrate()
  assert.equal(calibrated, true)
})

test('quickSession: 一键收工仅停止运行中项且单项失败不影响其他项', async () => {
  const stopped = []
  const report = await runQuickSessionStop({
    selectedIds: ['combat', 'bag', 'priceCheck'],
    adapters: {
      combat: {
        label: '战斗喝药',
        isRunning: () => true,
        stop: async () => { stopped.push('combat'); return true }
      },
      bag: {
        label: '背包入库',
        isRunning: () => false,
        stop: async () => { stopped.push('bag'); return true }
      },
      priceCheck: {
        label: '悬停查价',
        isRunning: () => true,
        stop: async () => { throw new Error('关闭查价热键失败') }
      }
    }
  })

  assert.deepEqual(stopped, ['combat'])
  assert.deepEqual(report.stopped.map(item => item.id), ['combat'])
  assert.equal(report.failed.length, 1)
  assert.equal(report.failed[0].id, 'priceCheck')
  assert.match(report.failed[0].error, /关闭查价热键失败/)
})

test('quickSession: 已关闭状态下幂等一键收工不调用 stop 且不报错', async () => {
  const stopCalls = []
  const report = await runQuickSessionStop({
    selectedIds: ['combat', 'bag', 'mapTracker', 'priceCheck'],
    adapters: {
      combat: { label: '战斗喝药', isRunning: () => false, stop: async () => { stopCalls.push('combat'); return true } },
      bag: { label: '背包入库', isRunning: () => false, stop: async () => { stopCalls.push('bag'); return true } },
      mapTracker: { label: '地图追踪', isRunning: () => false, stop: async () => { stopCalls.push('mapTracker'); return { settings: { enabled: false } } } },
      priceCheck: { label: '悬停查价', isRunning: () => false, stop: async () => { stopCalls.push('priceCheck'); return { success: true } } }
    }
  })

  assert.deepEqual(stopCalls, [])
  assert.deepEqual(report.stopped, [])
  assert.deepEqual(report.failed, [])
})

test('quickSession Store: 切换组合、运行状态统计与收工清理报告', async t => {
  withStorage(t)
  setActivePinia(createPinia())
  const store = useQuickSessionStore()

  let combatRunning = false
  let bagRunning = false
  store.registerAdapters({
    combat: {
      isRunning: () => combatRunning,
      getIssueText: () => '',
      validate: () => ({ ok: true, errors: [] }),
      start: async () => { combatRunning = true; return true },
      stop: async () => { combatRunning = false; return true }
    },
    bag: {
      isRunning: () => bagRunning,
      getIssueText: () => '缺少仓库标题模板',
      validate: () => ({ ok: false, errors: ['缺少仓库标题模板'] }),
      start: async () => { bagRunning = true; return true },
      stop: async () => { bagRunning = false; return true }
    }
  })

  store.setSelectedIds(['combat', 'bag'])
  const startResult = await store.startSession()
  assert.equal(startResult.started.length, 1)
  assert.equal(startResult.needsCalibration.length, 1)
  assert.equal(store.runningCount, 1)
  assert.equal(store.hasRunning, true)
  assert.equal(store.allSelectedRunning, false)
  assert.equal(store.lastReport.needsCalibration[0].id, 'bag')

  const stopResult = await store.stopSession()
  assert.deepEqual(stopResult.stopped.map(item => item.id), ['combat'])
  assert.equal(store.runningCount, 0)
  assert.equal(store.lastReport, null)
})

test('globalActivity: 游戏连接状态正确区分区服不匹配、独占全屏、已连接、最小化与等待中', () => {
  const mismatch = evaluateGameConnection({
    mismatch: true,
    mismatchMessage: '检测到国际服客户端',
    gameDisplayMode: 'borderless'
  })
  assert.equal(mismatch.tone, 'warning')
  assert.equal(mismatch.label, '区服不匹配')
  assert.equal(mismatch.action, 'switch-server')

  const exclusive = evaluateGameConnection({
    gameDisplayMode: 'exclusive',
    dpiWindowTitle: 'Path of Exile'
  })
  assert.equal(exclusive.tone, 'warning')
  assert.equal(exclusive.label, '全屏提醒')
  assert.match(exclusive.detail, /独占全屏/)

  const connected = evaluateGameConnection({
    gameDisplayMode: 'borderless',
    gameForeground: true,
    dpiDetectionStatus: 'success',
    dpiWindowTitle: '流放之路'
  })
  assert.equal(connected.tone, 'success')
  assert.equal(connected.label, '游戏已连接')
  assert.match(connected.detail, /无边框窗口/)
  assert.match(connected.detail, /游戏在前台/)

  const minimized = evaluateGameConnection({ gameDisplayMode: 'unknown' })
  assert.equal(minimized.tone, 'idle')
  assert.equal(minimized.label, '游戏已最小化')

  const idle = evaluateGameConnection({})
  assert.equal(idle.tone, 'idle')
  assert.equal(idle.label, '等待游戏')
})

test('globalActivity: 运行任务聚合覆盖主要自动化与伴随模块', () => {
  const tasks = collectActiveTasks({
    script: { isRunning: true, mode: 'map' },
    combat: { running: true, loopRunning: true },
    bag: { moduleEnabled: true, isDetecting: true, isStashing: true, stashProgress: 42 },
    stashPickup: { running: true, settings: { enabled: true } },
    junfeng: { running: false, settings: { enabled: true } },
    mapTracker: { enabled: true, activeRun: { areaName: '猩红神殿', mapTier: 16 } },
    priceCheck: { settings: { enabled: true } },
    chaosRecipe: { settings: { enabled: true }, automation: { status: 'running' } },
    faustus: { running: true, state: { processed: 3, total: 10 } },
    sanctum: { state: { enabled: true, running: true } }
  })

  assert.deepEqual(
    tasks.map(task => task.id),
    [
      'script-map',
      'combat',
      'bag',
      'stash-pickup',
      'junfeng',
      'map-tracker',
      'price-check',
      'chaos-recipe',
      'faustus',
      'sanctum'
    ]
  )
  assert.equal(tasks.find(t => t.id === 'combat').detail, '自动喝药 + 主动触发')
  assert.equal(tasks.find(t => t.id === 'map-tracker').label, '地图追踪')
  assert.match(tasks.find(t => t.id === 'map-tracker').detail, /猩红神殿.*T16/)
  assert.equal(tasks.find(t => t.id === 'faustus').detail, '进度 3/10')
})

test('globalActivity Store: 动态急停键同步与急停反馈格式化', async () => {
  setActivePinia(createPinia())
  const store = useGlobalActivityStore()
  assert.equal(store.emergencyStopShortcut, DEFAULT_EMERGENCY_STOP_SHORTCUT)

  store.bindSources({
    settings: {
      globalShortcuts: { end: 'F9' },
      gameForeground: true,
      gameDisplayMode: 'windowed',
      dpiDetectionStatus: 'success',
      dpiWindowTitle: '流放之路'
    },
    combat: { running: true, loopRunning: false }
  })

  assert.equal(store.emergencyStopShortcut, 'F9')
  assert.equal(store.gameConnection.tone, 'success')
  assert.equal(store.activeTaskCount, 1)

  const stoppedFeedback = await store.triggerEmergencyStop({
    stopApi: async () => ({ success: true, stopped: [{ id: 'potion', label: '自动喝药' }], failed: [] })
  })
  assert.equal(stoppedFeedback.level, 'success')
  assert.equal(stoppedFeedback.message, '已急停：自动喝药')

  const idleFeedback = formatEmergencyStopFeedback({ success: true, stopped: [], failed: [] })
  assert.equal(idleFeedback.level, 'info')
  assert.equal(idleFeedback.message, '当前没有运行中的自动化任务')

  const failedFeedback = formatEmergencyStopFeedback({
    success: false,
    stopped: [],
    failed: [{ id: 'script', label: '制作/地图', error: '超时' }]
  })
  assert.equal(failedFeedback.level, 'error')
  assert.match(failedFeedback.message, /制作\/地图/)
})

test('tray: 托盘右键菜单包含「紧急停止全部任务」并展示区服 Tooltip，未传回调时保持向后兼容', async () => {
  let stopCalls = []
  let capturedTooltip = ''
  let capturedMenu = []
  const trayController = createApplicationTrayController({
    app: { quit() {} },
    icon: { kind: 'icon' },
    serverLabel: '国际服',
    createTray: () => ({
      setToolTip(value) { capturedTooltip = value },
      setContextMenu(menu) { capturedMenu = menu },
      on() {},
      destroy() {}
    }),
    createMenu: template => template,
    getMainWindow: () => ({ isDestroyed: () => false, isMinimized: () => false, isVisible: () => true, hide() {}, show() {}, restore() {} }),
    onEmergencyStop: async reason => {
      stopCalls.push(reason)
      return { success: true, stopped: [{ id: 'script', label: '制作/地图' }], failed: [] }
    }
  })

  trayController.setBehavior(WINDOW_CLOSE_BEHAVIOR_TRAY)
  assert.equal(capturedTooltip, '流放助手（国际服）')

  const stopItem = capturedMenu.find(item => item.label === '紧急停止全部任务')
  assert.ok(stopItem, '托盘菜单应包含「紧急停止全部任务」')
  stopItem.click()
  await Promise.resolve()
  assert.deepEqual(stopCalls, ['tray'])

  // 兼容旧调用方式（无 serverLabel / 无 onEmergencyStop）
  let legacyTooltip = ''
  let legacyMenu = []
  const legacyTray = createApplicationTrayController({
    app: { quit() {} },
    icon: { kind: 'icon' },
    createTray: () => ({
      setToolTip(value) { legacyTooltip = value },
      setContextMenu(menu) { legacyMenu = menu },
      on() {},
      destroy() {}
    }),
    createMenu: template => template,
    getMainWindow: () => null
  })
  legacyTray.setBehavior(WINDOW_CLOSE_BEHAVIOR_TRAY)
  assert.equal(legacyTooltip, '流放助手')
  const legacyStop = legacyMenu.find(item => item.label === '紧急停止全部任务')
  assert.doesNotThrow(() => legacyStop.click())
  const result = await legacyTray.triggerEmergencyStop()
  assert.equal(result.success, true)
})

test('跨模块契约: TitleBar、首页快捷启动台、一键校准闭环与 createServices 托盘急停接入完整', () => {
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')
  const dashboardView = readRepo('src/domains/dashboard/DashboardView.vue')
  const moduleCard = readRepo('src/domains/dashboard/components/ModuleStatusCard.vue')
  const useDashboard = readRepo('src/domains/dashboard/useDashboard.js')
  const createServices = readRepo('electron/bootstrap/createServices.js')

  // 契约 1: TitleBar 派发自定义事件且不直接导入 QuickCommandPalette
  assert.match(titleBar, /exile-open-command-palette/)
  assert.doesNotMatch(titleBar, /QuickCommandPalette/)

  // 契约 2: TitleBar 胶囊 no-drag、不直接展示急停快捷键提示，弹窗内保留急停按钮
  assert.match(titleBar, /\.status-capsule\s*\{\s*-webkit-app-region: no-drag/)
  assert.doesNotMatch(titleBar, /capsule-kbd/)
  assert.match(titleBar, /立即全部急停/)
  assert.match(titleBar, /刷新检测/)

  // 契约 3: 首页去重页内大标题、玩家向分组展示名、快捷启动台、一键校准、折叠未开启模块与紧凑绿条
  assert.doesNotMatch(dashboardView, /<h1\b/)
  assert.match(dashboardView, /<QuickSessionBar\s*\/>/)
  assert.match(dashboardView, /disabled-modules-bar/)
  assert.match(dashboardView, /compact: !healthHasIssues/)
  assert.deepEqual(DASHBOARD_MODULE_GROUPS.map(group => group.displayTitle), ['刷图伴随', '洗图与做装'])
  assert.equal(groupDashboardModules([{ id: 'bag' }, { id: 'items' }])[0].displayTitle, '刷图伴随')
  assert.match(moduleCard, /待校准/)
  assert.match(useDashboard, /label: '去校准'/)
  assert.match(useDashboard, /configurationGuideStore\.open/)

  // 契约 4: createServices 延迟初始化急停协调器接入托盘
  assert.match(createServices, /createEmergencyStopCoordinator/)
  assert.match(createServices, /onEmergencyStop:/)
  assert.match(createServices, /serverLabel: serverMode\.server\?\.label/)
})

test('dashboard: 首页刷图伴随新增玩法洗词卡片、状态评估与线性图标契约完整', () => {
  const detectionGroup = DASHBOARD_MODULE_GROUPS.find(group => group.id === 'detection')
  assert.deepEqual(detectionGroup.moduleIds, ['bag', 'combat', 'mechanicRoller', 'shop', 'priceCheck'])

  const grouped = groupDashboardModules([
    { id: 'bag' },
    { id: 'combat' },
    { id: 'mechanicRoller' },
    { id: 'shop' },
    { id: 'priceCheck' },
    { id: 'map' },
    { id: 'items' }
  ])
  assert.deepEqual(grouped[0].modules.map(item => item.id), ['bag', 'combat', 'mechanicRoller', 'shop', 'priceCheck'])

  // 关闭态
  const offStatus = evaluateMechanicRollerStatus({
    enabled: false,
    validation: { isValid: true, errors: [] },
    workerReady: false,
    shortcut: 'Alt+R'
  })
  assert.equal(offStatus.id, 'mechanicRoller')
  assert.equal(offStatus.title, '玩法洗词')
  assert.equal(offStatus.route, '/combat?tab=mechanic')
  assert.equal(offStatus.state, 'ready')
  assert.match(offStatus.statusText, /未开启/)
  assert.equal(offStatus.metrics.find(m => m.label === '模型状态')?.value, '未加载')

  // 开启但缺少热键 -> attention
  const attentionStatus = evaluateMechanicRollerStatus({
    enabled: true,
    validation: { isValid: true, errors: [] },
    shortcut: ''
  })
  assert.equal(attentionStatus.state, 'attention')
  assert.match(attentionStatus.statusText, /热键/)

  // 开启且模型加载中
  const warmingStatus = evaluateMechanicRollerStatus({
    enabled: true,
    validation: { isValid: true, errors: [] },
    shortcut: 'Alt+R',
    workerWarming: true,
    workerReady: false
  })
  assert.equal(warmingStatus.state, 'running')
  assert.match(warmingStatus.statusText, /模型加载中/)
  assert.equal(warmingStatus.metrics.find(m => m.label === '模型状态')?.value, '加载中…')

  // 开启且模型已常驻
  const readyWorkerStatus = evaluateMechanicRollerStatus({
    enabled: true,
    validation: { isValid: true, errors: [] },
    shortcut: 'Alt+R',
    workerReady: true
  })
  assert.equal(readyWorkerStatus.state, 'running')
  assert.match(readyWorkerStatus.statusText, /模型已常驻就绪/)
  assert.equal(readyWorkerStatus.metrics.find(m => m.label === '模型状态')?.value, '常驻就绪')

  // 运行中（洗词中）
  const rollingStatus = evaluateMechanicRollerStatus({
    enabled: true,
    validation: { isValid: true, errors: [] },
    shortcut: 'Alt+R',
    running: true,
    status: 'running',
    workerReady: true
  })
  assert.equal(rollingStatus.state, 'running')
  assert.equal(rollingStatus.statusText, '洗词中')

  // 错误态
  const errorStatus = evaluateMechanicRollerStatus({
    enabled: true,
    validation: { isValid: true, errors: [] },
    shortcut: 'Alt+R',
    lastError: '模型初始化失败'
  })
  assert.equal(errorStatus.state, 'error')
  assert.equal(errorStatus.statusText, '模型初始化失败')

  // 图标与交互接线契约
  const dashboardView = readRepo('src/domains/dashboard/DashboardView.vue')
  const useDashboard = readRepo('src/domains/dashboard/useDashboard.js')
  assert.match(dashboardView, /MagicStick/)
  assert.match(dashboardView, /mechanicRoller:\s*MagicStick/)
  assert.match(useDashboard, /mechanicRoller:\s*'combat'/)
  assert.match(useDashboard, /id:\s*'mechanic-preset'/)
  assert.match(useDashboard, /id:\s*'mechanic-strategy'/)
  assert.match(useDashboard, /id:\s*'mechanic-auto-trigger'/)
  assert.match(useDashboard, /label:\s*'洗出自动开启'/)
  assert.match(useDashboard, /target\.autoTriggerOnMatch\s*=\s*Boolean\(value\)/)
  assert.match(useDashboard, /启用洗词/)
  assert.match(useDashboard, /关闭洗词/)
  assert.match(useDashboard, /setMapMechanicRollerEnabled/)
  assert.match(useDashboard, /getMechanicRollerStatus\(\)/)
})

test('dashboard health: 未开启游戏时合并 DPI 与显示模式告警为单条「未开启游戏」，已运行与独立异常按需展示', () => {
  const readyBase = [
    { id: 'python', label: 'Python', status: 'ready', text: '内置运行时 · 3.13.14', action: null },
    { id: 'shortcuts', label: '快捷键', status: 'ready', text: '快捷键已就绪（切回游戏后生效）', action: null }
  ]

  // 1. 游戏未开启：DPI 与游戏显示模式两条合并为单条「未开启游戏」，仅保留重新检测（action: null）
  const notRunningItems = [
    ...readyBase,
    {
      id: 'dpi',
      label: '游戏窗口 / DPI',
      status: 'attention',
      text: '未检测到运行中的《流放之路 1》客户端，请先启动游戏进入画面后再试',
      action: healthActionForItem({ id: 'dpi', status: 'attention' })
    },
    {
      id: 'gameDisplayMode',
      label: '游戏显示模式',
      status: 'attention',
      text: '未检测到游戏窗口，无法判断显示模式',
      action: null
    }
  ]
  const collapsedNotRunning = collapseAttentionHealthItems(notRunningItems, {
    gameDiagnosticReason: 'not-running',
    hasSpecificDiagnostic: false,
    serverMismatch: false,
    gameDisplayMode: null
  })
  assert.deepEqual(collapsedNotRunning, [{ ...GAME_NOT_RUNNING_HEALTH_ITEM }])
  assert.equal(collapsedNotRunning.length, 1)
  assert.equal(collapsedNotRunning[0].label, '未开启游戏')
  assert.equal(collapsedNotRunning[0].text, '未检测到运行中的《流放之路 1》客户端')
  assert.equal(collapsedNotRunning[0].action, null)

  // 1b. 手动 DPI 模式下仅显示模式报未检测到游戏窗口时，同样收拢为单条「未开启游戏」
  const manualDpiNotRunning = collapseAttentionHealthItems([
    ...readyBase,
    { id: 'dpi', label: '游戏窗口 / DPI', status: 'ready', text: '手动倍率 1.25', action: null },
    {
      id: 'gameDisplayMode',
      label: '游戏显示模式',
      status: 'attention',
      text: '未检测到游戏窗口，无法判断显示模式',
      action: null
    }
  ], { gameDiagnosticReason: 'not-running' })
  assert.deepEqual(manualDpiNotRunning, [{ ...GAME_NOT_RUNNING_HEALTH_ITEM }])

  // 2. 游戏未开启但同时存在其他独立异常时，独立异常原样保留，仅合并未开启游戏条目
  const mixedItems = [
    {
      id: 'python',
      label: 'Python',
      status: 'error',
      text: '未找到可用的 Python 3',
      action: healthActionForItem({ id: 'python', status: 'error' })
    },
    ...notRunningItems.slice(2),
    {
      id: 'displays',
      label: '显示器',
      status: 'attention',
      text: '1 台 · 110% · 建议重新校准非标准缩放',
      action: healthActionForItem({ id: 'displays', status: 'attention' })
    },
    {
      id: 'affixPatch',
      label: '客户端词缀/画面补丁',
      status: 'attention',
      text: '检测到词缀补丁',
      action: null
    }
  ]
  const collapsedMixed = collapseAttentionHealthItems(mixedItems, {
    gameDiagnosticReason: 'not-running'
  })
  assert.deepEqual(collapsedMixed.map(item => item.id), ['python', 'gameNotRunning', 'displays', 'affixPatch'])
  assert.equal(collapsedMixed[0].action?.label, '查看排障')
  assert.equal(collapsedMixed[1].action, null)
  assert.equal(collapsedMixed[2].action?.label, '查看排障')

  // 3. 游戏已运行且存在真实显示模式异常（独占全屏）时，按需展示「游戏显示模式」
  const exclusiveRunning = collapseAttentionHealthItems([
    ...readyBase,
    { id: 'dpi', label: '游戏窗口 / DPI', status: 'ready', text: '已识别游戏窗口 · 1.25', action: null },
    {
      id: 'gameDisplayMode',
      label: '游戏显示模式',
      status: 'attention',
      text: '独占全屏 · 浮窗可能被游戏遮挡，建议在游戏中改为无边框全屏或窗口模式',
      action: null
    }
  ], { gameDisplayMode: 'exclusive' })
  assert.deepEqual(exclusiveRunning.map(item => item.id), ['gameDisplayMode'])
  assert.equal(exclusiveRunning[0].label, '游戏显示模式')

  // 4. 游戏已运行但无法读取 DPI 时，保留「游戏窗口 / DPI」与「调整 DPI」按钮，不误合并为未开启游戏
  const dpiReadFailed = collapseAttentionHealthItems([
    ...readyBase,
    {
      id: 'dpi',
      label: '游戏窗口 / DPI',
      status: 'attention',
      text: '无法读取游戏窗口 DPI',
      action: healthActionForItem({ id: 'dpi', status: 'attention' })
    },
    {
      id: 'gameDisplayMode',
      label: '游戏显示模式',
      status: 'attention',
      text: '未检测到游戏窗口，无法判断显示模式',
      action: null
    }
  ], { gameDiagnosticReason: '', gameDisplayMode: null })
  assert.deepEqual(dpiReadFailed.map(item => item.id), ['dpi', 'gameDisplayMode'])
  assert.equal(dpiReadFailed[0].action?.label, '调整 DPI')

  // 5. PoE2 / 区服错配等特定诊断不被误归为「未开启游戏」
  const poe2Diagnostic = collapseAttentionHealthItems([
    ...readyBase,
    {
      id: 'dpi',
      label: '游戏窗口 / DPI',
      status: 'attention',
      text: '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》',
      action: healthActionForItem({ id: 'dpi', status: 'attention' })
    },
    {
      id: 'gameDisplayMode',
      label: '游戏显示模式',
      status: 'attention',
      text: '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》',
      action: null
    }
  ], { gameDiagnosticReason: 'poe2-unsupported', hasSpecificDiagnostic: true })
  assert.deepEqual(poe2Diagnostic.map(item => item.id), ['dpi', 'gameDisplayMode'])

  // 6. 游戏已运行且一切正常时不显示任何告警
  const allReady = collapseAttentionHealthItems([
    ...readyBase,
    { id: 'dpi', label: '游戏窗口 / DPI', status: 'ready', text: '已识别游戏窗口 · 1', action: null },
    { id: 'gameDisplayMode', label: '游戏显示模式', status: 'ready', text: '无边框窗口 · 浮窗可正常显示', action: null }
  ], { gameDisplayMode: 'borderless' })
  assert.deepEqual(allReady, [])

  // 7. useDashboard 接入契约
  const useDashboard = readRepo('src/domains/dashboard/useDashboard.js')
  assert.match(useDashboard, /collapseAttentionHealthItems\(healthItems\.value/)
})
