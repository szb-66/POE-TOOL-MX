import { computed, ref, shallowRef } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import { electronApi } from '../api/electron.js'
import { DISPLAY_MODE_LABELS, describeGameDisplayMode } from '../../shared/gameDisplayMode.js'

export const DEFAULT_EMERGENCY_STOP_SHORTCUT = 'Alt+3'

export function evaluateGameConnection(input = {}) {
  const mismatch = Boolean(input.mismatch)
  const displayMode = input.gameDisplayMode || null
  const displayModeLabel = displayMode
    ? (displayMode === 'unknown' ? '游戏窗口已最小化' : (DISPLAY_MODE_LABELS[displayMode] || String(displayMode)))
    : '未检测到'
  const displayModeInfo = describeGameDisplayMode(displayMode)
  const windowTitle = String(input.dpiWindowTitle || input.shortcutScopeWindowTitle || input.mismatchWindowTitle || '').trim()
  const scalePercent = Number.isFinite(Number(input.dpiScale)) && Number(input.dpiScale) > 0
    ? `${Math.round(Number(input.dpiScale) * 100)}%`
    : '100%'

  if (mismatch) {
    const targetLabel = String(input.detectedServerLabel || '').trim()
    return {
      tone: 'warning',
      label: '区服不匹配',
      detail: String(input.mismatchMessage || '').trim() || `检测到${targetLabel || '其他区服'}游戏窗口`,
      action: 'switch-server',
      actionLabel: targetLabel ? `切换至${targetLabel}并重启` : '切换区服',
      detectedServerId: input.detectedServerId || null,
      detectedServerLabel: targetLabel,
      displayModeLabel,
      displayModeHint: displayModeInfo?.text || '',
      windowTitle
    }
  }

  if (displayMode === 'exclusive') {
    return {
      tone: 'warning',
      label: '全屏提醒',
      detail: displayModeInfo?.text || '当前为独占全屏，浮窗可能被遮挡，建议改为无边框窗口',
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '查看显示设置',
      displayModeLabel,
      displayModeHint: displayModeInfo?.text || '',
      windowTitle
    }
  }

  const connectedByMode = Boolean(displayMode && displayMode !== 'unknown')
  const connected = Boolean(input.gameForeground) || input.dpiDetectionStatus === 'success' || connectedByMode
  if (connected) {
    const modePart = connectedByMode ? displayModeLabel : `缩放 ${scalePercent}`
    const focusPart = input.gameForeground ? '游戏在前台' : '游戏在后台'
    return {
      tone: 'success',
      label: '游戏已连接',
      detail: `${modePart} · ${focusPart}`,
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '窗口与显示设置',
      displayModeLabel,
      displayModeHint: displayModeInfo?.text || `当前按 ${scalePercent} 缩放识别`,
      windowTitle
    }
  }

  if (displayMode === 'unknown') {
    return {
      tone: 'idle',
      label: '游戏已最小化',
      detail: displayModeInfo?.text || '游戏窗口已最小化，还原后可继续检测显示模式',
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '窗口与显示设置',
      displayModeLabel,
      displayModeHint: displayModeInfo?.text || '',
      windowTitle
    }
  }

  if (input.dpiDetectionStatus === 'detecting') {
    return {
      tone: 'idle',
      label: '检测游戏中',
      detail: '正在识别游戏窗口与显示模式…',
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '窗口与显示设置',
      displayModeLabel: '检测中',
      displayModeHint: '',
      windowTitle
    }
  }

  const diagnosticReason = String(input.diagnosticReason || '').trim()
  const diagnosticMessage = String(input.diagnosticMessage || input.dpiDetectionError || '').trim()
  const diagnosticWindowTitle = String(input.diagnosticWindowTitle || windowTitle || '').trim()
  const diagnosticProcessName = String(input.diagnosticProcessName || '').trim()

  if (input.poe2Detected || diagnosticReason === 'poe2-unsupported') {
    return {
      tone: 'warning',
      label: '不支持流放2',
      detail: diagnosticMessage || '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》',
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '窗口与识别设置',
      displayModeLabel: '不适用（流放2）',
      displayModeHint: '请启动《流放之路 1》客户端后点击刷新检测',
      windowTitle: diagnosticWindowTitle
    }
  }

  if (diagnosticReason === 'cloud-game-unsupported') {
    return {
      tone: 'warning',
      label: '不支持云游戏',
      detail: diagnosticMessage || `检测到云游戏或远程串流窗口${diagnosticProcessName ? `（${diagnosticProcessName}）` : ''}，流放助手需在本地运行《流放之路 1》客户端`,
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '窗口与识别设置',
      displayModeLabel: '云游戏 / 串流',
      displayModeHint: '请在本地运行《流放之路 1》客户端后重新检测',
      windowTitle: diagnosticWindowTitle
    }
  }

  if (diagnosticReason === 'process-not-whitelisted') {
    return {
      tone: 'warning',
      label: '进程未在白名单',
      detail: diagnosticMessage || `检测到标题匹配窗口但进程名${diagnosticProcessName ? `（${diagnosticProcessName}）` : ''}不在默认白名单，可在「设置 → 系统 → 游戏窗口名称」中添加`,
      actionRoute: { path: '/settings', query: { tab: 'system' } },
      actionLabel: '前往添加进程名',
      displayModeLabel: '未授权进程',
      displayModeHint: diagnosticProcessName ? `检测到进程：${diagnosticProcessName}` : '可在「设置 → 系统 → 游戏窗口名称」中添加该进程名',
      windowTitle: diagnosticWindowTitle
    }
  }

  return {
    tone: 'idle',
    label: '等待游戏',
    detail: '尚未检测到游戏窗口，启动《流放之路 1》后会自动连接',
    actionRoute: { path: '/settings', query: { tab: 'system' } },
    actionLabel: '窗口与识别设置',
    displayModeLabel: '未检测到',
    displayModeHint: '请确认游戏以窗口化或无边框全屏运行（仅支持《流放之路 1》）',
    windowTitle: ''
  }
}

export function collectActiveTasks(sources = {}) {
  const tasks = []

  const script = sources.script
  if (script?.isRunning) {
    if (script.mode === 'map') {
      tasks.push({
        id: 'script-map',
        label: '地图洗练脚本',
        detail: '正在自动洗练地图',
        route: '/map',
        activeInput: true
      })
    } else {
      const kindLabel = script.craftingKind === 'essence'
        ? '精华制作'
        : script.craftingKind === 'harvest'
          ? '花园工艺'
          : '物品制作'
      tasks.push({
        id: 'script-items',
        label: `${kindLabel}脚本`,
        detail: '正在自动制作物品',
        route: '/items',
        activeInput: true
      })
    }
  }

  const combat = sources.combat
  if (combat?.running || combat?.loopRunning) {
    const parts = []
    if (combat.running) parts.push('自动喝药')
    if (combat.loopRunning) parts.push('主动触发')
    tasks.push({
      id: 'combat',
      label: '刷图喝药',
      detail: parts.join(' + '),
      route: '/combat',
      activeInput: true
    })
  }

  const mechanicRoller = sources.mapMechanicRoller
  if (mechanicRoller?.running) {
    tasks.push({
      id: 'map-mechanic-roller',
      label: '玩法洗词',
      detail: `已操作 ${Number(mechanicRoller.operations) || 0} 次`,
      route: '/combat',
      activeInput: true
    })
  }

  const bag = sources.bag
  if (bag?.isStashing || (bag?.moduleEnabled && bag?.isDetecting)) {
    tasks.push({
      id: 'bag',
      label: bag.isStashing ? '背包自动入库' : '背包入库监测',
      detail: bag.isStashing
        ? `入库进度 ${Math.round(Number(bag.stashProgress) || 0)}%`
        : (bag.isStashMatched ? '仓库与背包已就绪' : '等待打开仓库与背包'),
      route: '/bag',
      activeInput: Boolean(bag.isStashing)
    })
  }

  const stashPickup = sources.stashPickup
  if (stashPickup?.running || stashPickup?.settings?.enabled) {
    tasks.push({
      id: 'stash-pickup',
      label: stashPickup.running ? '仓库自动取件中' : '仓库取件',
      detail: stashPickup.running ? '正在执行自动取件' : '游戏内取件控制已开启',
      route: '/bag',
      activeInput: Boolean(stashPickup.running)
    })
  }

  const junfeng = sources.junfeng
  if (junfeng?.running || junfeng?.settings?.enabled) {
    tasks.push({
      id: 'junfeng',
      label: junfeng.running ? '君锋镇取件中' : '君锋镇取件',
      detail: junfeng.running ? '正在执行奖励拾取' : '游戏内取件控制已开启',
      route: '/bag',
      activeInput: Boolean(junfeng.running)
    })
  }

  const bestiary = sources.bestiary
  if (bestiary?.running || bestiary?.settings?.enabled) {
    const isDropAll = bestiary.state?.mode === 'drop-all'
    const dropCount = Number(bestiary.state?.droppedCount ?? bestiary.state?.withdrawnCount) || 0
    tasks.push({
      id: 'bestiary',
      label: bestiary.running ? (isDropAll ? '魔物园丢弃中' : '魔物园取件中') : '魔物园取件',
      detail: bestiary.running
        ? (isDropAll ? `已丢弃 ${dropCount} 次` : `已取出 ${Number(bestiary.state?.withdrawnCount) || 0} 只`)
        : '猎魔笔记监测中',
      route: '/bag',
      activeInput: Boolean(bestiary.running)
    })
  }

  const mapTracker = sources.mapTracker
  if (mapTracker?.enabled) {
    const activeRun = mapTracker.activeRun
    tasks.push({
      id: 'map-tracker',
      label: '地图追踪',
      detail: activeRun
        ? `${activeRun.areaName || activeRun.areaId || '地图中'}${activeRun.mapTier != null ? ` · T${activeRun.mapTier}` : ''}`
        : '等待进入地图',
      route: '/',
      activeInput: false
    })
  }

  const priceCheck = sources.priceCheck
  if (priceCheck?.settings?.enabled) {
    tasks.push({
      id: 'price-check',
      label: '悬停查价',
      detail: '查价热键监听中',
      route: '/price-check',
      activeInput: false
    })
  }

  const chaosRecipe = sources.chaosRecipe
  const chaosStatus = chaosRecipe?.automation?.status
  if (chaosRecipe?.settings?.enabled || ['running', 'paused'].includes(chaosStatus)) {
    tasks.push({
      id: 'chaos-recipe',
      label: '商店配方',
      detail: chaosStatus === 'running'
        ? '自动取件中'
        : chaosStatus === 'paused'
          ? '自动取件已暂停'
          : '游戏内配方控制已开启',
      route: { path: '/bag', query: { tab: 'pickup', section: 'recipe' } },
      activeInput: chaosStatus === 'running'
    })
  }

  const faustus = sources.faustus
  if (faustus?.running || faustus?.overlaySettings?.enabled) {
    tasks.push({
      id: 'faustus',
      label: faustus.running ? '浮士德改价中' : '浮士德改价',
      detail: faustus.running
        ? (faustus.state?.total > 0
            ? `进度 ${Number(faustus.state.processed) || 0}/${Number(faustus.state.total)}`
            : '正在执行市集改价')
        : '商人面板监测中',
      route: '/faustus',
      activeInput: Boolean(faustus.running)
    })
  }

  const sanctum = sources.sanctum
  if (sanctum?.state?.running || sanctum?.state?.enabled) {
    tasks.push({
      id: 'sanctum',
      label: '圣所辅助',
      detail: sanctum.state.running ? '正在识别与分析房间' : '圣所浮窗监听中',
      route: '/sanctum',
      activeInput: Boolean(sanctum.state.running)
    })
  }

  const pobAdvisor = sources.pobAdvisor
  if (pobAdvisor?.hasActiveTask) {
    tasks.push({
      id: 'pob-advisor',
      label: pobAdvisor.activeTaskMode === 'online' ? '在线 BD 优化计算' : '本地 BD 优化计算',
      detail: pobAdvisor.globalTaskSummary || '后台计算中…',
      route: { path: '/pob-export', query: { tab: 'advisor' } },
      activeInput: false
    })
  }

  return tasks
}

export function formatEmergencyStopFeedback(result) {
  if (!result || typeof result !== 'object') {
    return {
      success: false,
      level: 'error',
      message: '紧急停止失败：主进程未返回结果',
      stopped: [],
      failed: []
    }
  }
  const stopped = Array.isArray(result.stopped) ? result.stopped : []
  const failed = Array.isArray(result.failed) ? result.failed : []
  if (failed.length) {
    const names = failed.map(item => item?.label || item?.id || '未知任务').join('、')
    return {
      success: false,
      level: 'error',
      message: `紧急停止部分失败：${names}`,
      stopped,
      failed
    }
  }
  if (stopped.length) {
    const names = stopped.map(item => item?.label || item?.id || '自动化任务').join('、')
    return {
      success: true,
      level: 'success',
      message: `已急停：${names}`,
      stopped,
      failed
    }
  }
  return {
    success: true,
    level: 'info',
    message: '当前没有运行中的自动化任务',
    stopped,
    failed
  }
}

export const useGlobalActivityStore = defineStore('globalActivity', () => {
  const boundSources = shallowRef({})
  const emergencyStopping = ref(false)
  const lastStopFeedback = ref(null)

  function bindSources(sources = {}) {
    boundSources.value = { ...boundSources.value, ...sources }
  }

  function resolveSource(key, piniaId = key) {
    if (boundSources.value[key]) return boundSources.value[key]
    return getActivePinia()?._s?.get(piniaId) || null
  }

  const emergencyStopShortcut = computed(() => {
    const settings = resolveSource('settings', 'settings')
    const configured = String(settings?.globalShortcuts?.end || '').trim()
    return configured || DEFAULT_EMERGENCY_STOP_SHORTCUT
  })

  const gameConnection = computed(() => {
    const settings = resolveSource('settings', 'settings')
    const mismatchStore = resolveSource('serverMismatch', 'serverMismatch')
    return evaluateGameConnection({
      mismatch: mismatchStore?.mismatch,
      mismatchMessage: mismatchStore?.message,
      mismatchWindowTitle: mismatchStore?.windowTitle,
      detectedServerId: mismatchStore?.detectedServerId,
      detectedServerLabel: mismatchStore?.detectedServerLabel,
      dpiMode: settings?.dpiMode,
      dpiScale: settings?.dpiScale,
      dpiDetectionStatus: settings?.dpiDetectionStatus,
      dpiWindowTitle: settings?.dpiWindowTitle,
      dpiDetectionError: settings?.dpiDetectionError,
      gameForeground: settings?.gameForeground,
      gameDisplayMode: settings?.gameDisplayMode,
      shortcutScopeWindowTitle: settings?.shortcutScopeWindowTitle,
      diagnosticReason: settings?.gameDiagnosticReason,
      diagnosticMessage: settings?.gameDiagnosticMessage,
      diagnosticProcessName: settings?.gameDiagnosticProcessName,
      diagnosticWindowTitle: settings?.gameDiagnosticWindowTitle,
      poe2Detected: settings?.poe2Detected
    })
  })

  const activeTasks = computed(() => collectActiveTasks({
    script: resolveSource('script', 'script'),
    combat: resolveSource('combat', 'combat'),
    bag: resolveSource('bag', 'bag'),
    stashPickup: resolveSource('stashPickup', 'stashPickup'),
    junfeng: resolveSource('junfeng', 'junfeng'),
    mapTracker: resolveSource('mapTracker', 'mapTracker'),
    priceCheck: resolveSource('priceCheck', 'priceCheck'),
    chaosRecipe: resolveSource('chaosRecipe', 'chaosRecipe'),
    faustus: resolveSource('faustus', 'faustus'),
    sanctum: resolveSource('sanctum', 'sanctum'),
    pobAdvisor: resolveSource('pobAdvisor', 'pobAdvisor')
  }))

  const activeTaskCount = computed(() => activeTasks.value.length)
  const hasActiveTasks = computed(() => activeTaskCount.value > 0)

  async function triggerEmergencyStop({ stopApi = electronApi.emergencyStopAll } = {}) {
    if (emergencyStopping.value) {
      return { success: false, busy: true, level: 'info', message: '正在执行紧急停止…', stopped: [], failed: [] }
    }
    emergencyStopping.value = true
    try {
      const raw = await stopApi()
      const feedback = formatEmergencyStopFeedback(raw)
      lastStopFeedback.value = feedback
      return feedback
    } catch (error) {
      const feedback = {
        success: false,
        level: 'error',
        message: `紧急停止失败：${error?.message || String(error)}`,
        stopped: [],
        failed: [{ id: 'emergency-stop', label: '紧急停止', error: error?.message || String(error) }]
      }
      lastStopFeedback.value = feedback
      return feedback
    } finally {
      emergencyStopping.value = false
    }
  }

  return {
    emergencyStopShortcut,
    gameConnection,
    activeTasks,
    activeTaskCount,
    hasActiveTasks,
    emergencyStopping,
    lastStopFeedback,
    bindSources,
    triggerEmergencyStop
  }
})
