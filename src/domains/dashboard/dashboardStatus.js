import { formatCombatAreaGateStatus } from '../../utils/combatConfig.js'

export const DASHBOARD_STATES = Object.freeze({
  ERROR: 'error',
  RUNNING: 'running',
  ATTENTION: 'attention',
  READY: 'ready'
})

export const DASHBOARD_STATE_LABELS = Object.freeze({
  disabled: '未添加',
  error: '异常',
  running: '运行中',
  attention: '待校准',
  ready: '可用'
})

export const ITEM_CRAFTING_MODE_OPTIONS = Object.freeze([
  { value: 'alteration', label: '改造石模式' },
  { value: 'chaos', label: '混沌石模式' },
  { value: 'alchemy', label: '点金石模式' }
])

export const MAP_ROLLING_METHOD_OPTIONS = Object.freeze([
  { value: 'alchemy', label: '点金石' },
  { value: 'chaos', label: '混沌石' }
])

export const RECOVERY_MODE_OPTIONS = Object.freeze([
  { value: 'duration', label: '持续回复' },
  { value: 'instant', label: '立即回复' }
])

const cleanIssues = (issues = []) => issues.map(item => String(item || '').trim()).filter(Boolean)

export function evaluateShortcutHealth({
  status = 'pending',
  error = '',
  scopeEnabled = true,
  scopeAvailable = true,
  gameForeground = false
} = {}) {
  if (status === 'pending') return { status: 'pending', text: '全局快捷键等待初始化' }
  if (status === 'error') return { status: 'error', text: error || '全局快捷键注册失败' }
  if (status === 'attention') return { status: 'attention', text: error || '部分快捷键注册失败' }
  if (!scopeEnabled) return { status: 'ready', text: '全局快捷键已注册（未限制窗口）' }
  if (!scopeAvailable) return { status: 'attention', text: '前台监视不可用，快捷键已全局生效' }
  if (gameForeground) return { status: 'ready', text: '全局快捷键已注册（游戏前台）' }
  return { status: 'ready', text: '快捷键已就绪（切回游戏后生效）' }
}

export function createModuleStatus({
  id,
  title,
  route,
  description,
  error = '',
  running = false,
  issues = [],
  readyText = '已就绪',
  runningText = '运行中',
  metrics = []
}) {
  const normalizedIssues = cleanIssues(issues)
  const normalizedError = String(error || '').trim()
  const state = normalizedError
    ? DASHBOARD_STATES.ERROR
    : running
      ? DASHBOARD_STATES.RUNNING
      : normalizedIssues.length
        ? DASHBOARD_STATES.ATTENTION
        : DASHBOARD_STATES.READY

  return {
    id,
    title,
    route,
    description,
    state,
    statusText: normalizedError || (running ? runningText : normalizedIssues[0] || readyText),
    issues: normalizedIssues,
    metrics
  }
}

export function evaluateItemsStatus(input = {}) {
  const occupied = input.scriptRunning && input.scriptMode !== 'items'
  return createModuleStatus({
    id: 'items',
    title: '制作',
    route: '/items',
    description: input.batchEnabled
      ? '本地扫描原生背包，并按当前预设逐件处理所选类别物品。'
      : '按当前预设自动完成词缀、古灵隐式与插槽制作。',
    error: input.lastError && input.lastMode === 'items' ? input.lastError : '',
    running: input.scriptRunning && input.scriptMode === 'items',
    issues: input.validation?.errors,
    readyText: occupied
      ? (input.scriptMode === 'map' ? '当前正在自动洗图，请先停止后再启动做装' : '共享脚本正在运行')
      : '已就绪，可随时启动',
    runningText: input.batchEnabled
      ? (input.batchProgress?.mode === 'auto-scan' || (!input.batchHasSnapshot && !input.batchProgress?.total)
          ? `自动扫包批量制作中 · 已完成 ${input.batchProgress?.completed || 0} 件`
          : `背包批量制作中 · ${input.batchProgress?.completed || 0}/${input.batchProgress?.total || input.batchCount || 0}`)
      : '物品制作脚本运行中',
    metrics: input.batchEnabled
      ? (input.batchHasSnapshot
          ? [{ label: '背包候选', value: `${input.batchCount || 0} 件` }]
          : [{ label: '批量模式', value: '自动扫包' }])
      : []
  })
}

export function evaluateMapStatus(input = {}) {
  const occupied = input.scriptRunning && input.scriptMode !== 'map'
  return createModuleStatus({
    id: 'map',
    title: '地图洗练',
    route: '/map',
    description: `依据${input.targetLabel || '异界地图'}预设自动洗练并筛选结果。`,
    error: input.lastError && input.lastMode === 'map' ? input.lastError : '',
    running: input.scriptRunning && input.scriptMode === 'map',
    issues: input.validation?.errors,
    readyText: occupied
      ? (input.scriptMode === 'items' ? '当前正在自动做装（共享脚本正被制作模块占用）' : '共享脚本正在运行')
      : '已就绪，可随时启动',
    runningText: '地图洗练脚本运行中',
    metrics: [{ label: '洗练目标', value: input.targetLabel || '异界地图' }]
  })
}

export function evaluateBagStatus(input = {}) {
  const benignReasons = new Set(['', 'user-stopped', 'process-ended'])
  const runtimeError = input.moduleEnabled && !input.isDetecting && !benignReasons.has(input.lastStopReason)
    ? input.lastStopReason
    : ''
  const runningText = input.isStashing
    ? `自动入库中 · ${Math.round(Number(input.progress) || 0)}%`
    : input.isMatched
      ? '仓库与背包已就绪'
      : '正在检测仓库与背包'

  return createModuleStatus({
    id: 'bag',
    title: '存取',
    route: '/bag',
    description: '管理背包入库、仓库取件与君锋镇取件。',
    error: runtimeError,
    running: input.moduleEnabled && (input.isDetecting || input.isStashing),
    issues: input.configError ? [input.configError] : [],
    readyText: '配置完整，模块已关闭',
    runningText
  })
}

export function evaluateMapTrackerStatus(input = {}) {
  const settings = input.snapshot?.settings || {}
  const active = input.snapshot?.activeRun
  const summary = input.snapshot?.summary || {}
  const issues = []
  if (!input.clientReady) issues.push('Client.txt 日志监听尚未就绪')
  const todayChaos = Number(summary.todayNetChaos ?? summary.todayGrossChaos) || 0
  const todayDivine = Number(summary.todayNetDivine ?? summary.todayGrossDivine) || 0
  const displayUnit = settings.valuation?.displayUnit === 'chaos' ? 'chaos' : 'divine'
  const rate = Number(summary.chaosPerDivine) || 0
  const todayProfitLabel = todayChaos === 0
    ? '0 C'
    : (displayUnit === 'divine' && rate > 0 ? `${todayDivine.toFixed(2)} D` : `${Math.round(todayChaos)} C`)
  return createModuleStatus({
    id: 'mapTracker', title: '地图追踪', route: '/', description: '自动记录每张地图有效用时、入库掉落归属与刷图收益效率。',
    error: input.snapshot?.errors?.[0] || input.error || '', running: Boolean(settings.enabled), issues: settings.enabled ? issues : [],
    readyText: '默认关闭，启用后自动计时并记录掉落',
    runningText: active ? `${active.areaName || active.areaId} · T${active.mapTier ?? '—'}` : '等待进入地图',
    metrics: [
      { label: '当前计时', value: formatMapTrackerDuration(active?.activeDurationMs || 0) },
      { label: '今日地图', value: Number(summary.todayCount) || 0 },
      { label: '今日收益', value: todayProfitLabel },
      { label: '平均耗时', value: formatMapTrackerDuration(summary.averageDurationMs || 0) }
    ]
  })
}

export function formatMapTrackerDuration(value) {
  const seconds = Math.max(0, Math.floor(Number(value) / 1000)); const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export function evaluateCombatStatus(input = {}) {
  const potionRunning = Boolean(input.running)
  const loopRunning = Boolean(input.loopRunning)
  const running = potionRunning || loopRunning
  const parts = []
  if (potionRunning) {
    const hasPassiveFlag = input.passiveEnabled !== undefined
    const hasAutoFlag = input.autoFlaskEnabled !== undefined
    const showPassive = hasPassiveFlag ? Boolean(input.passiveEnabled) : !hasAutoFlag
    const showAuto = hasAutoFlag ? Boolean(input.autoFlaskEnabled) : false
    if (showPassive) parts.push(input.protectedMode ? '被动喝药 · 频率保护' : '被动喝药')
    if (showAuto) parts.push('自动喝药')
    if (!showPassive && !showAuto) parts.push(input.protectedMode ? '被动喝药 · 频率保护' : '被动喝药')
  }
  if (loopRunning) parts.push('主动触发')
  const focusOk = potionRunning && loopRunning
    ? Boolean(input.focused && input.loopFocused)
    : potionRunning
      ? Boolean(input.focused)
      : Boolean(input.loopFocused)
  const areaPauseText = formatCombatAreaGateStatus(input.areaGate)
  const runtimeStateText = areaPauseText || (focusOk ? '游戏窗口前台' : '等待游戏窗口')
  const runningText = parts.length
    ? `${parts.join(' + ')} · ${runtimeStateText}`
    : ''
  const metrics = [
    { label: '被动喝药', value: Number(input.healthTriggers) + Number(input.manaTriggers) || 0 },
    ...(Number(input.autoFlaskTriggers) > 0 || input.autoFlaskEnabled
      ? [{ label: '自动喝药', value: Number(input.autoFlaskTriggers) || 0 }]
      : []),
    { label: '主动触发', value: Number(input.loopTriggers) || 0 }
  ]
  return createModuleStatus({
    id: 'combat',
    title: '战斗辅助',
    route: '/combat',
    description: '支持被动血蓝药、进度条视觉自动喝药与定时主动触发。',
    error: input.lastError || input.loopLastError,
    running,
    issues: input.validation?.errors,
    readyText: '配置完整，可启动',
    runningText,
    metrics
  })
}

export function evaluateMechanicRollerStatus(input = {}) {
  const enabled = Boolean(input.enabled)
  const shortcut = String(input.shortcut || '').trim()
  const issues = []
  if (enabled) {
    if (input.validation && !input.validation.isValid) {
      issues.push(...(input.validation.errors || ['玩法洗词规则配置无效']))
    }
    if (!shortcut) {
      issues.push('请先设置玩法洗词启停热键')
    }
  }
  const activeRunning = Boolean(input.running || input.status === 'running' || input.status === 'starting')
  const runningText = activeRunning
    ? (input.status === 'starting' ? '正在启动洗词引擎…' : '洗词中')
    : input.workerReady
      ? '模型已常驻就绪'
      : input.workerWarming
        ? '模型加载中…'
        : '已启用 · 待命'
  const modelStateValue = !enabled
    ? '未加载'
    : input.workerReady
      ? '常驻就绪'
      : input.workerWarming
        ? '加载中…'
        : '按需加载'

  return createModuleStatus({
    id: 'mechanicRoller',
    title: '玩法洗词',
    route: '/combat?tab=mechanic',
    description: '常驻识别保险箱、花园根须等地图玩法词缀并自动循环洗词。',
    error: enabled ? input.lastError : '',
    running: enabled && !issues.length,
    issues,
    readyText: '未开启 · 开启后常驻加载识别模型',
    runningText,
    metrics: [
      { label: '启停热键', value: shortcut || '未设置' },
      { label: '模型状态', value: modelStateValue }
    ]
  })
}

export function evaluateStoryStatus(input = {}) {
  const validSteps = (input.chapters || []).flatMap(chapter =>
    (chapter.steps || []).filter(step => String(step.text || '').trim())
  )
  const issues = []
  if (!validSteps.length) issues.push('请至少配置一个非空剧情步骤')
  if (validSteps.length && !String(input.currentStep?.text || '').trim()) issues.push('请选择一个非空剧情步骤作为当前步骤')

  return createModuleStatus({
    id: 'story',
    title: '剧情指引',
    route: '/story',
    description: '通过可置顶浮窗展示当前、上一步和下一步剧情。',
    running: input.overlayVisible,
    issues,
    readyText: '剧情流程已就绪，浮窗未显示',
    runningText: '剧情浮窗显示中',
    metrics: [
      { label: '当前章节', value: input.currentChapter?.name || '未选择' },
      { label: '有效步骤', value: validSteps.length }
    ]
  })
}

export function evaluateShopStatus(input = {}) {
  const issues = []
  if (!input.authenticated) issues.push('请先在设置页登录国服账号')
  if (!input.league) issues.push('请选择国服赛季')
  if (!Number(input.selectedTabCount)) issues.push('请至少选择一个仓库页')
  if (!input.snapshot) issues.push('尚未刷新商店配方仓库数据')

  const automationRunning = ['running', 'paused'].includes(input.automationStatus)
  const running = Boolean(input.enabled || automationRunning)
  const error = input.error || (input.automationEvent === 'error' ? input.automationError : '')
  const runningText = input.automationStatus === 'running'
    ? `自动取件中 · ${input.activeRecipeLabel || '当前配方'}`
    : input.automationStatus === 'paused'
      ? `自动取件已暂停 · ${input.activeRecipeLabel || '当前配方'}`
      : '游戏内商店配方控制已开启'
  const available = !input.snapshot
    ? '待刷新'
    : input.activeRecipeKind === 'set'
      ? `${Number(input.fullSetCount) || 0} 套`
      : `${Number(input.candidateCount) || 0} 件`

  return createModuleStatus({
    id: 'shop',
    title: '商店配方',
    route: '/bag?tab=pickup&section=recipe',
    description: '计算七种商店配方并控制游戏内自动取件。',
    error,
    running,
    issues,
    readyText: '商店配方仓库数据已加载',
    runningText,
    metrics: [
      { label: '可取数量', value: available },
      { label: '预计奖励', value: input.snapshot ? (Number(input.rewardTotal) || 0) : '待刷新' }
    ]
  })
}

export function evaluatePriceCheckStatus(input = {}) {
  const issues = []
  if (!input.authenticated) issues.push(`请在设置页登录${input.serverLabel || '国服'}账号`)
  if (!input.league) issues.push('请在设置页选择全局赛季')
  if (!input.shortcut) issues.push('请先设置查价快捷键')
  if (!input.catalog) issues.push('交易目录尚未加载')
  else if (input.catalog.degraded) issues.push('官方交易目录不可用，当前使用内置目录')

  return createModuleStatus({
    id: 'priceCheck',
    title: `${input.serverLabel || '国服'}查价`,
    route: '/price-check',
    description: input.shortcut
      ? `在游戏内按 ${input.shortcut} 查询当前服务器官方市集挂单。`
      : '设置游戏内查价快捷键后查询当前服务器官方市集挂单。',
    error: input.error,
    running: Boolean(input.enabled && !issues.length),
    issues,
    readyText: input.enabled ? '查价器等待物品' : '查价器已关闭',
    runningText: input.latest ? '查价器已启用 · 最近查询完成' : '查价器已启用',
    metrics: [
      { label: '账号', value: input.authenticated ? (input.accountName || '已登录') : '未登录' },
      { label: '全局赛季', value: input.league || '未设置' },
      { label: '交易目录', value: !input.catalog ? '未加载' : input.catalog.degraded ? '内置降级' : '官方可用' },
      { label: '最近查询', value: input.latest?.updatedAt ? new Date(input.latest.updatedAt).toLocaleTimeString() : '暂无' }
    ]
  })
}

export function evaluateCraftingStatus(input = {}) {
  const manifest = input.status?.manifest
  const deferred = !input.status && !input.updateError
  const issues = []
  if (!input.status && !deferred) issues.push('模拟数据状态尚未加载')
  else if (!deferred && !manifest && !input.status?.source) issues.push('未找到可用的模拟数据目录')

  return createModuleStatus({
    id: 'crafting',
    title: '模拟',
    route: '/craft-planner',
    description: '使用离线 POE1 数据模拟通货与各类工艺。',
    error: input.updateError,
    running: false,
    issues,
    readyText: deferred ? '首次进入时加载' : input.session ? '存在进行中的模拟会话' : '模拟数据可用',
    metrics: [
      { label: '数据版本', value: deferred ? '按需加载' : manifest?.patch || input.status?.patch || '未知' },
      { label: '制作会话', value: input.session ? '可继续' : '未开始' }
    ]
  })
}

export function summarizeModules(modules = []) {
  return modules.reduce((summary, module) => {
    if (module?.state in summary) summary[module.state] += 1
    return summary
  }, { error: 0, running: 0, attention: 0, ready: 0 })
}
