import { defineComponent, h, ref } from 'vue'
import { ElCheckbox, ElMessage, ElMessageBox, ElNotification } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import ReleaseNotesContent from '../components/common/ReleaseNotesContent.vue'
import { electronApi } from '../api/electron'
import { useSettingsStore } from '../domains/settings/settingsStore'
import { disposeShortcuts, initShortcuts } from '../utils/scriptService'
import { usePoeAccountStore } from '../stores/poeAccount'
import { useApplicationUpdateStore } from '../stores/applicationUpdate'
import { useFeedbackRepliesStore } from '../stores/feedbackReplies'
import { useServerMismatchStore } from '../stores/serverMismatch'
import { usePobAdvisorStore } from '../domains/pobAdvisor/advisorStore'
import { useChallengesStore } from '../stores/challenges'
import { markMainRuntimeSettled, resetMainRuntimeReadiness } from './readiness'
import { installFeatureRuntime } from '../features/installFeatureRuntime'

export const MAIN_RUNTIME_GLOBAL_STATE_KEY = '__POE_EXILE_HELPER_MAIN_RUNTIME_STATE__'

let initializationPromise = null
let activeDisposers = []
let activeGeneration = 0

function getGlobalMainRuntimeState() {
  const root = globalThis
  if (!root[MAIN_RUNTIME_GLOBAL_STATE_KEY] || typeof root[MAIN_RUNTIME_GLOBAL_STATE_KEY] !== 'object') {
    root[MAIN_RUNTIME_GLOBAL_STATE_KEY] = {
      generation: 0,
      activeDispose: null,
      activeInitialization: null
    }
  }
  return root[MAIN_RUNTIME_GLOBAL_STATE_KEY]
}

function disposeCurrentModuleRuntime() {
  disposeActiveRuntime()
}

function addDisposer(candidate, isStale = null) {
  if (typeof candidate !== 'function') return candidate
  if (typeof isStale === 'function' && isStale()) {
    try { candidate() } catch {}
    return candidate
  }
  activeDisposers.push(candidate)
  return candidate
}

function disposeActiveRuntime({ expectedGeneration = null } = {}) {
  const globalState = getGlobalMainRuntimeState()
  if (expectedGeneration !== null && activeGeneration !== expectedGeneration) {
    return
  }
  const previousGlobalDispose = globalState.activeDispose
  if (expectedGeneration === null || globalState.generation === expectedGeneration) {
    globalState.generation += 1
    globalState.activeDispose = null
    globalState.activeInitialization = null
  }
  const disposers = activeDisposers.splice(0).reverse()
  for (const dispose of disposers) {
    try { dispose() } catch {}
  }
  initializationPromise = null
  activeGeneration = 0
  resetMainRuntimeReadiness()
  if (typeof previousGlobalDispose === 'function' && previousGlobalDispose !== disposeCurrentModuleRuntime) {
    try { previousGlobalDispose() } catch {}
  }
}

async function settleSubsystem(name, operation, warnings) {
  try {
    await operation()
  } catch (error) {
    warnings.push({ name, error: String(error?.message || error) })
  }
}

async function startMainRuntime({ router }, onGenerationAssigned = null) {
  const globalState = getGlobalMainRuntimeState()
  if (typeof globalState.activeDispose === 'function') {
    try { globalState.activeDispose() } catch {}
  }
  const generation = globalState.generation + 1
  globalState.generation = generation
  globalState.activeDispose = disposeCurrentModuleRuntime
  activeGeneration = generation
  if (typeof onGenerationAssigned === 'function') onGenerationAssigned(generation)

  const isStale = () => generation !== globalState.generation || activeGeneration !== generation
  const registerDisposer = (candidate) => addDisposer(candidate, isStale)
  const cancelledResult = () => ({ warnings: [], dispose: () => {}, cancelled: true })

  const warnings = []
  const backgroundReady = settleSubsystem('background-services', async () => {
    const result = await electronApi.mapTracker.getStatus({ waitForReady: true })
    if (result?.success === false) throw new Error(result.error?.message || '后台服务初始化失败')
  }, warnings)
  const settingsStore = useSettingsStore()
  let closeChoiceOpen = false

  registerDisposer(electronApi.window.onCloseChoiceRequested(async () => {
    if (closeChoiceOpen) return
    closeChoiceOpen = true
    const rememberChoice = ref(false)
    const CloseChoiceContent = defineComponent({
      name: 'WindowCloseChoiceContent',
      setup() {
        return () => h('div', { class: 'window-close-choice' }, [
          h('p', '请选择关闭主窗口后的操作。'),
          h('p', { style: 'color: var(--el-text-color-secondary);' }, '以后可以在“设置 → 系统 → 系统设置”中修改。'),
          h(ElCheckbox, {
            modelValue: rememberChoice.value,
            'onUpdate:modelValue': value => { rememberChoice.value = value === true }
          }, () => '不再提示')
        ])
      }
    })
    const content = h(CloseChoiceContent)

    const resolveChoice = async (behavior) => {
      if (rememberChoice.value) settingsStore.rememberWindowCloseChoice(behavior)
      const result = await electronApi.window.resolveCloseChoice({ behavior, remember: rememberChoice.value })
      if (!result?.success) throw new Error(result?.error || '关闭选择处理失败')
    }

    try {
      await ElMessageBox.confirm(content, '关闭流放助手', {
        confirmButtonText: '最小化到托盘',
        cancelButtonText: '直接退出',
        distinguishCancelAndClose: true,
        closeOnClickModal: false,
        type: 'info'
      })
      await resolveChoice('tray')
    } catch (action) {
      try {
        if (action === 'cancel') {
          await resolveChoice('exit')
        } else {
          await electronApi.window.cancelCloseChoice()
          if (action instanceof Error) ElMessage.error(action.message)
        }
      } catch (error) {
        await electronApi.window.cancelCloseChoice().catch(() => {})
        ElMessage.error(error?.message || '关闭选择处理失败')
      }
    } finally {
      closeChoiceOpen = false
    }
  }))

  const serverMismatchStore = useServerMismatchStore()
  registerDisposer(electronApi.system.onGameServerMismatchChanged?.((state) => {
    serverMismatchStore.applyStatus(state)
  }))
  registerDisposer(electronApi.priceCheck.onNavigateMain?.((route) => {
    if (route && router) void router.push(route)
  }))
  registerDisposer(electronApi.window.onNavigateMain?.((route) => {
    if (route && router) void router.push(route)
  }))

  const syncGameWindowState = async ({ force = false, silent = false } = {}) => {
    try {
      const response = settingsStore.dpiMode === 'auto'
        ? await settingsStore.refreshDpiScale({ force, silent })
        : await settingsStore.refreshGameDisplayMode({ force })
      const raw = response?.result ?? response
      if (raw?.serverMismatch) {
        serverMismatchStore.applyStatus(raw.serverMismatch)
      } else {
        await serverMismatchStore.refresh({ force })
      }
    } catch { /* ignore focus/background probe failure */ }
  }

  const refreshGameWindowOnFocus = () => {
    void syncGameWindowState({ force: true })
  }
  window.addEventListener('focus', refreshGameWindowOnFocus)
  registerDisposer(() => window.removeEventListener('focus', refreshGameWindowOnFocus))

  // 等待游戏连接期间、主窗口可见且未隐藏时，每 8 秒低频静默探测一次，真正实现“启动《流放之路》后自动连接”
  const GAME_WAIT_POLL_INTERVAL_MS = 8000
  let waitingPollInFlight = false
  let waitingPollTimer = null
  const isWaitingForGame = () => (
    !settingsStore.gameForeground
    && settingsStore.dpiDetectionStatus !== 'success'
    && !settingsStore.gameDisplayMode
  )
  const stopWaitingPoll = () => {
    if (waitingPollTimer !== null) {
      clearInterval(waitingPollTimer)
      waitingPollTimer = null
    }
  }
  const runWaitingPollTick = async () => {
    if (waitingPollInFlight || isStale()) return
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    if (!isWaitingForGame()) return
    waitingPollInFlight = true
    try {
      await syncGameWindowState({ force: true, silent: true })
    } finally {
      waitingPollInFlight = false
    }
  }
  const startWaitingPoll = () => {
    if (waitingPollTimer !== null) return
    waitingPollTimer = setInterval(() => {
      void runWaitingPollTick()
    }, GAME_WAIT_POLL_INTERVAL_MS)
  }
  const handleVisibilityChange = () => {
    if (isStale()) return
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      startWaitingPoll()
      if (isWaitingForGame()) void runWaitingPollTick()
    } else {
      stopWaitingPoll()
    }
  }
  if (typeof document !== 'undefined') {
    if (document.visibilityState === 'visible') startWaitingPoll()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    registerDisposer(() => document.removeEventListener('visibilitychange', handleVisibilityChange))
  } else {
    startWaitingPoll()
  }
  registerDisposer(stopWaitingPoll)

  // 先接收生命周期事件，再查询当前状态，避免同步期间漏掉进程事件。
  const accountStore = usePoeAccountStore()
  registerDisposer(accountStore.listenStatus())
  const accountReady = settleSubsystem('account', () => accountStore.restore(), warnings)
  const featureRuntime = installFeatureRuntime({ router })
  registerDisposer(() => featureRuntime.dispose())
  registerDisposer(electronApi.window.onDevToolsVisibilityChanged?.((visible) => {
    settingsStore.updateDebugMode(visible)
  }))
  registerDisposer(electronApi.overlayFontScale?.onChanged?.((config) => {
    settingsStore.applyOverlayFontScaleConfig(config, { persist: true })
  }))

  const applicationUpdateStore = useApplicationUpdateStore()
  const updateReady = (async () => {
    let updateConfigured = false
    try {
      await electronApi.update.configure({
        mode: settingsStore.updateMode,
        source: settingsStore.updateSource,
        channel: settingsStore.updateChannel,
        autoDownload: settingsStore.updateAutoDownload
      })
      updateConfigured = true
    } catch (error) {
      warnings.push({ name: 'application-update-configure', error: String(error?.message || error) })
    }
    if (isStale()) return
    try {
      const disposeUpdate = await applicationUpdateStore.initialize()
      if (isStale()) {
        if (!globalState.activeDispose) {
          try { disposeUpdate?.() } catch {}
        }
        return
      }
      registerDisposer(disposeUpdate)
      if (updateConfigured) void applicationUpdateStore.startupCheck()
      void applicationUpdateStore.showInstalledUpdate(({ targetVersion, releaseNotes }) => ElMessageBox.alert(
        h(ReleaseNotesContent, {
          source: releaseNotes || '本版本暂无更新说明',
          version: targetVersion || ''
        }),
        `已更新至 v${targetVersion}`,
        {
          confirmButtonText: '我知道了',
          dangerouslyUseHTMLString: false,
          customClass: 'installed-update-dialog'
        }
      ).catch(action => {
        if (action !== 'close' && action !== 'cancel') throw action
      })).catch(() => {})
    } catch (error) {
      warnings.push({ name: 'application-update-state', error: String(error?.message || error) })
    }
  })()

  const notifyFeedbackReplies = items => {
    if (isStale() || !Array.isArray(items) || !items.length) return
    const message = items.length === 1
      ? `反馈「${items[0].title}」有新回复，点击查看`
      : `${items.length} 条反馈有新回复，点击查看`
    const notification = ElNotification({
      title: '反馈新回复',
      message,
      type: 'info',
      onClick: () => {
        notification.close()
        router.push({ path: '/settings', query: { tab: 'feedback', feedbackId: items[0].id } })
      }
    })
  }

  // 反馈未读回复启动检查与条件式 SSE 实时推送：静默运行，失败不打扰用户（spec 要求）。
  void useFeedbackRepliesStore().startupCheck({
    notify: notifyFeedbackReplies
  })
  registerDisposer(useFeedbackRepliesStore().listenRealtime({
    notify: notifyFeedbackReplies
  }))

  // BD 优化建议全局任务监听：切页/最小化期间持续同步进度、阶段结果与断线恢复，完成轻提示不抢焦点。
  const pobAdvisorStore = usePobAdvisorStore()
  registerDisposer(pobAdvisorStore.installGlobalListeners({
    onTaskFinishedNotify: finished => {
      if (isStale() || !finished || finished.cancelled) return
      const isSuccess = Boolean(finished.success)
      const notification = ElNotification({
        title: isSuccess ? 'BD 优化计算完成' : 'BD 优化计算未完成',
        message: isSuccess
          ? `${finished.resultSummary || '构筑分析与推荐已更新'}，点击查看结果`
          : (finished.error?.message || '计算过程出现异常，点击查看详情'),
        type: isSuccess ? 'success' : 'warning',
        duration: 5000,
        onClick: () => {
          notification.close()
          void router.push({ path: '/pob-export', query: { tab: 'advisor' } })
        }
      })
    }
  }))
  void pobAdvisorStore.probeBackgroundRecovery()

  // 赛季挑战 /atlaspassives 全局常驻监听：任意页面下在游戏输入 /atlaspassives 或获得新异界点数均实时同步并落盘
  const challengesStore = useChallengesStore()
  registerDisposer(challengesStore.initGlobalAtlasPassivesListener())

  const titleSync = await settingsStore.syncGameWindowTitles()
  if (isStale()) return cancelledResult()
  if (!titleSync.success) {
    warnings.push({ name: 'game-window-titles', error: titleSync.error })
    ElMessage.warning(`游戏窗口名称同步失败：${titleSync.error}`)
  }
  const processNameSync = await settingsStore.syncGameWindowProcessNames()
  if (isStale()) return cancelledResult()
  if (!processNameSync.success) {
    warnings.push({ name: 'game-window-processes', error: processNameSync.error })
    ElMessage.warning(`游戏客户端进程名同步失败：${processNameSync.error}`)
  }

  await Promise.all([
    accountReady,
    updateReady,
    backgroundReady,
    settleSubsystem('dpi', () => (isStale() ? undefined : settingsStore.refreshDpiScale()), warnings),
    settleSubsystem('server-mismatch', () => (isStale() ? undefined : serverMismatchStore.refresh()), warnings),
    (async () => {
      if (isStale()) return
      // 快捷键可触发后台操作，必须在持久化功能配置恢复完成后注册；
      // 背包检测/玩法洗词等不依赖地图跟踪器或账号的模块无需被 backgroundReady/accountReady 阻塞。
      await settleSubsystem('feature-modules', async () => {
        warnings.push(...await featureRuntime.initialize({
          waitForBackground: () => backgroundReady,
          waitForAccount: () => accountReady
        }))
      }, warnings)
      if (isStale()) {
        if (!globalState.activeDispose) {
          try { featureRuntime.dispose() } catch {}
        }
        return
      }
      registerDisposer(() => disposeShortcuts())
      await settleSubsystem('shortcuts', () => initShortcuts(), warnings)
      if (isStale()) {
        if (!globalState.activeDispose) {
          try { disposeShortcuts() } catch {}
        }
      }
    })(),
    settleSubsystem('devtools', () => (isStale() ? undefined : electronApi.window.setDevToolsVisible(settingsStore.debugMode)), warnings),
    settleSubsystem('overlay-font-scale', () => (isStale() ? undefined : settingsStore.syncOverlayFontScale()), warnings),
    settleSubsystem('window-close', () => (isStale() ? undefined : electronApi.window.setCloseBehavior({
      behavior: settingsStore.windowCloseBehavior,
      promptSuppressed: settingsStore.windowClosePromptSuppressed
    })), warnings)
  ])

  if (isStale()) return cancelledResult()

  markMainRuntimeSettled(warnings)
  return {
    warnings,
    dispose: () => disposeActiveRuntime({ expectedGeneration: generation })
  }
}

export function initializeMainRuntime(options) {
  if (!initializationPromise) {
    let runGeneration = 0
    initializationPromise = startMainRuntime(options, (gen) => { runGeneration = gen }).catch((error) => {
      const globalState = getGlobalMainRuntimeState()
      if (runGeneration && globalState.generation === runGeneration && activeGeneration === runGeneration) {
        disposeActiveRuntime({ expectedGeneration: runGeneration })
        markMainRuntimeSettled([{ name: 'main-runtime', error: String(error?.message || error) }])
      }
      throw error
    })
    getGlobalMainRuntimeState().activeInitialization = initializationPromise
  }
  return initializationPromise
}

export function disposeMainRuntime() {
  disposeActiveRuntime()
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposeActiveRuntime()
  })
}
