import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepo = (relPath) => fs.readFileSync(path.join(repoRoot, relPath), 'utf8')

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function loadMainRuntimeWithHarness(t, harness) {
  const realRuntimePath = path.join(repoRoot, 'src/startup/mainRuntime.js').replace(/\\/g, '/')
  const realReadinessPath = path.join(repoRoot, 'src/startup/readiness.js').replace(/\\/g, '/')
  const harnessKey = `__MAIN_RUNTIME_TEST_HARNESS_${Date.now()}_${Math.random().toString(36).slice(2)}__`
  globalThis[harnessKey] = harness
  t.after(() => { delete globalThis[harnessKey] })

  const stubPlugin = {
    name: 'main-runtime-test-stubs',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id.endsWith('/src/startup/mainRuntime.js') || id === realRuntimePath) return null
      if (id.includes('startup/mainRuntime.js')) return null
      if (!importer) return null
      const normImporter = importer.replace(/\\/g, '/')
      if (!normImporter.includes('/src/startup/mainRuntime.js')) return null
      if (id === './readiness') return realReadinessPath
      if (id === 'vue') return null
      if (id.endsWith('.css') || id.endsWith('/css')) return '\0stub:css'
      return `\0stub:${id}`
    },
    load(id) {
      if (id === '\0stub:css') return ''
      if (id === '\0stub:vue') {
        return `export const defineComponent = (x) => x; export const h = () => ({}); export const ref = (v) => ({ value: v });`
      }
      if (id === '\0stub:element-plus') {
        return `export const ElCheckbox = {}; export const ElMessage = { warning() {}, error() {} }; export const ElMessageBox = { confirm: async () => {}, alert: async () => {} }; export const ElNotification = () => ({ close() {} });`
      }
      if (id === '\0stub:../components/common/ReleaseNotesContent.vue') {
        return `export default {};`
      }
      if (id === '\0stub:../api/electron') {
        return `export const electronApi = globalThis[${JSON.stringify(harnessKey)}].electronApi;`
      }
      if (id === '\0stub:../domains/settings/settingsStore') {
        return `export const useSettingsStore = () => globalThis[${JSON.stringify(harnessKey)}].settingsStore;`
      }
      if (id === '\0stub:../utils/scriptService') {
        return `
          export const initShortcuts = (...args) => globalThis[${JSON.stringify(harnessKey)}].initShortcuts(...args);
          export const disposeShortcuts = (...args) => globalThis[${JSON.stringify(harnessKey)}].disposeShortcuts(...args);
        `
      }
      if (id === '\0stub:../stores/poeAccount') {
        return `export const usePoeAccountStore = () => globalThis[${JSON.stringify(harnessKey)}].accountStore;`
      }
      if (id === '\0stub:../stores/applicationUpdate') {
        return `export const useApplicationUpdateStore = () => globalThis[${JSON.stringify(harnessKey)}].applicationUpdateStore;`
      }
      if (id === '\0stub:../stores/feedbackReplies') {
        return `export const useFeedbackRepliesStore = () => globalThis[${JSON.stringify(harnessKey)}].feedbackRepliesStore;`
      }
      if (id === '\0stub:../stores/serverMismatch') {
        return `export const useServerMismatchStore = () => globalThis[${JSON.stringify(harnessKey)}].serverMismatchStore;`
      }
      if (id === '\0stub:../domains/pobAdvisor/advisorStore') {
        return `export const usePobAdvisorStore = () => globalThis[${JSON.stringify(harnessKey)}].pobAdvisorStore;`
      }
      if (id === '\0stub:../stores/challenges') {
        return `export const useChallengesStore = () => globalThis[${JSON.stringify(harnessKey)}].challengesStore;`
      }
      if (id === '\0stub:../features/installFeatureRuntime') {
        return `export const installFeatureRuntime = (...args) => globalThis[${JSON.stringify(harnessKey)}].installFeatureRuntime(...args);`
      }
      return null
    }
  }

  const server = await createServer({
    configFile: false,
    root: repoRoot,
    plugins: [stubPlugin],
    ssr: { noExternal: ['element-plus', /^element-plus\//] },
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())

  const prevWindow = globalThis.window
  const windowListeners = new Map()
  globalThis.window = {
    electronAPI: {},
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set())
      windowListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn)
    }
  }
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })

  const mod = await server.ssrLoadModule('/src/startup/mainRuntime.js')
  const readiness = await server.ssrLoadModule('/src/startup/readiness.js')
  t.after(() => {
    mod.disposeMainRuntime()
    delete globalThis[mod.MAIN_RUNTIME_GLOBAL_STATE_KEY]
  })
  return { server, mod, readiness, windowListeners }
}

function createRuntimeHarness(overrides = {}) {
  const counts = {
    disposed: [],
    initShortcuts: 0,
    disposeShortcuts: 0,
    featureInit: 0,
    featureDispose: 0,
    updateStartupCheck: 0,
    updateDispose: 0
  }
  const makeListener = (name) => () => () => { counts.disposed.push(name) }

  const harness = {
    counts,
    electronApi: {
      mapTracker: { getStatus: async () => ({ success: true }) },
      window: {
        onCloseChoiceRequested: makeListener('close-choice'),
        onDevToolsVisibilityChanged: makeListener('devtools'),
        setDevToolsVisible: async () => {},
        setCloseBehavior: async () => {}
      },
      system: { onGameServerMismatchChanged: makeListener('server-mismatch') },
      priceCheck: { onNavigateMain: makeListener('price-check-nav') },
      overlayFontScale: { onChanged: makeListener('overlay-font-scale') },
      update: { configure: async () => {} }
    },
    settingsStore: {
      dpiMode: 'auto',
      debugMode: false,
      updateMode: 'manual',
      updateSource: 'cnb',
      updateChannel: 'stable',
      updateAutoDownload: false,
      windowCloseBehavior: 'ask',
      windowClosePromptSuppressed: false,
      gameForeground: true,
      dpiDetectionStatus: 'success',
      gameDisplayMode: 'windowed',
      refreshDpiScale: async () => ({}),
      refreshGameDisplayMode: async () => ({}),
      syncGameWindowTitles: async () => ({ success: true }),
      syncGameWindowProcessNames: async () => ({ success: true }),
      syncOverlayFontScale: async () => {},
      updateDebugMode: () => {},
      applyOverlayFontScaleConfig: () => {}
    },
    accountStore: {
      listenStatus: makeListener('account-status'),
      restore: async () => {}
    },
    applicationUpdateStore: {
      initialize: async () => () => { counts.updateDispose += 1; counts.disposed.push('app-update') },
      startupCheck: async () => { counts.updateStartupCheck += 1 },
      showInstalledUpdate: async () => {}
    },
    feedbackRepliesStore: {
      startupCheck: async () => {},
      listenRealtime: makeListener('feedback-realtime')
    },
    serverMismatchStore: {
      applyStatus: () => {},
      refresh: async () => {}
    },
    pobAdvisorStore: {
      installGlobalListeners: makeListener('pob-advisor'),
      probeBackgroundRecovery: async () => {}
    },
    challengesStore: {
      initGlobalAtlasPassivesListener: makeListener('challenges-atlas')
    },
    installFeatureRuntime: () => ({
      initialize: async () => {
        counts.featureInit += 1
        return []
      },
      dispose: () => {
        counts.featureDispose += 1
        counts.disposed.push('feature-runtime')
      }
    }),
    initShortcuts: async () => { counts.initShortcuts += 1 },
    disposeShortcuts: () => { counts.disposeShortcuts += 1; counts.disposed.push('shortcuts') },
    ...overrides
  }
  return harness
}

test('TitleBar.vue: 运行中脉冲圆点使用伪元素纯合成层动画，移除非合成 box-shadow 关键帧', () => {
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')
  const pulseKeyframe = titleBar.match(/@keyframes\s+titlebar-pulse\s*\{[\s\S]*?\n\}/)
  assert.ok(pulseKeyframe, 'TitleBar.vue 应保留 titlebar-pulse 关键帧')
  assert.doesNotMatch(pulseKeyframe[0], /box-shadow/, 'titlebar-pulse 不应再动画非合成属性 box-shadow')
  assert.match(pulseKeyframe[0], /transform:\s*scale\(/, 'titlebar-pulse 应使用 transform: scale()')
  assert.match(pulseKeyframe[0], /opacity:/, 'titlebar-pulse 应使用 opacity')

  assert.match(
    titleBar,
    /\.capsule-dot\.is-pulse\s*\{[\s\S]*?position:\s*relative;[\s\S]*?&::after\s*\{[\s\S]*?will-change:\s*transform,\s*opacity;[\s\S]*?animation:\s*titlebar-pulse\s+2s\s+ease-out\s+infinite;/,
    '.capsule-dot.is-pulse 应通过 ::after 伪元素与 will-change: transform, opacity 实现合成层扩散脉冲'
  )
  assert.match(
    titleBar,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.capsule-dot\.is-pulse::after\s*\{[\s\S]*?animation:\s*none;/,
    'prefers-reduced-motion 应关闭 ::after 动画'
  )
})

test('mainRuntime.js + App.vue: 具备 HMR dispose 注册与异步卸载竞态清理逻辑', () => {
  const runtimeSrc = readRepo('src/startup/mainRuntime.js')
  const appSrc = readRepo('src/App.vue')

  assert.match(runtimeSrc, /import\.meta\.hot\.dispose\(/, 'mainRuntime.js 必须注册 import.meta.hot.dispose')
  assert.match(runtimeSrc, /MAIN_RUNTIME_GLOBAL_STATE_KEY/, 'mainRuntime.js 应使用 globalThis 单实例状态跨 HMR 协调')
  assert.match(appSrc, /let isUnmounted = false/, 'App.vue 应追踪组件卸载状态处理异步挂载竞态')
  assert.match(appSrc, /runtimeModuleDispose\s*=\s*disposeMainRuntime/, 'App.vue 应在异步初始化在途期间保存模块级 dispose 以便卸载立即取消')
})

test('mainRuntime: 在途初始化期间被 dispose/卸载时立即中断，不执行后续快捷键注册、不误标 settled 并释放延迟返回的监听器', async (t) => {
  const titleGate = createDeferred()
  const updateInitGate = createDeferred()
  const harness = createRuntimeHarness()
  harness.settingsStore.syncGameWindowTitles = () => titleGate.promise
  harness.applicationUpdateStore.initialize = async () => {
    await updateInitGate.promise
    return () => {
      harness.counts.updateDispose += 1
      harness.counts.disposed.push('app-update-late')
    }
  }

  const { mod, readiness, windowListeners } = await loadMainRuntimeWithHarness(t, harness)
  const router = { push: async () => {} }

  const pending = mod.initializeMainRuntime({ router })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(windowListeners.get('focus')?.size || 0, 1, '启动初期应已挂载 focus 监听')

  // 模拟在 syncGameWindowTitles 尚未完成时 App.vue unmount 或 HMR dispose 触发
  mod.disposeMainRuntime()
  assert.equal(windowListeners.get('focus')?.size || 0, 0, 'dispose 应立即清理已挂载的 focus 监听')
  assert.equal(harness.counts.featureDispose, 1, 'dispose 应立即释放已安装的 featureRuntime')

  // 放行旧代际在途异步操作
  titleGate.resolve({ success: true })
  updateInitGate.resolve()
  const result = await pending

  assert.equal(result.cancelled, true, '被取代/取消的在途初始化应返回 cancelled: true')
  assert.equal(harness.counts.featureInit, 0, '已取消的旧代际不应进入 featureRuntime.initialize')
  assert.equal(harness.counts.initShortcuts, 0, '已取消的旧代际不应注册快捷键')
  assert.equal(harness.counts.updateStartupCheck, 0, '已取消的旧代际不应继续触发更新检查')
  assert.equal(harness.counts.updateDispose, 1, '旧代际延迟返回的 update disposer 应被立即释放')
  assert.equal(readiness.mainRuntimeState.value.settled, false, '已取消的旧代际不应把 readiness 标为 settled')
})

test('mainRuntime: 模拟 HMR 跨模块重载时自动清理旧实例并隔离旧在途任务，新实例正常完成且零泄漏', async (t) => {
  const firstFeatureGate = createDeferred()
  const harnessA = createRuntimeHarness()
  harnessA.installFeatureRuntime = () => ({
    initialize: async () => {
      harnessA.counts.featureInit += 1
      await firstFeatureGate.promise
      return []
    },
    dispose: () => {
      harnessA.counts.featureDispose += 1
      harnessA.counts.disposed.push('feature-runtime-A')
    }
  })

  const harnessB = createRuntimeHarness()

  // 使用两个独立 Vite 模块环境共享同一 globalThis 状态，模拟 HMR 重新求值 mainRuntime.js 生成新模块实例
  const instanceA = await loadMainRuntimeWithHarness(t, harnessA)
  const instanceB = await loadMainRuntimeWithHarness(t, harnessB)
  const router = { push: async () => {} }

  // 1) 实例 A 发起初始化并卡在 featureRuntime.initialize
  const pendingA = instanceA.mod.initializeMainRuntime({ router })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(harnessA.counts.featureInit, 1, '实例 A 应已进入 featureRuntime.initialize')

  // 2) HMR 生成的新模块实例 B 启动：即使 A 的 import.meta.hot.dispose 未显式触发，B 也应通过 globalThis 清理 A 并推进 generation
  const resultB = await instanceB.mod.initializeMainRuntime({ router })
  assert.equal(resultB.cancelled, undefined)
  assert.equal(harnessA.counts.featureDispose, 1, '实例 B 启动时应先清理旧实例 A 的 featureRuntime')
  assert.equal(harnessB.counts.featureInit, 1, '实例 B 应正常完成 featureRuntime.initialize')
  assert.equal(harnessB.counts.initShortcuts, 1, '实例 B 应注册一次快捷键')
  assert.equal(instanceB.readiness.mainRuntimeState.value.settled, true)

  // 3) 此时旧实例 A 的在途 featureRuntime.initialize 才返回：必须短路退出，不得注册快捷键，也不得在新代际已接管时二次 dispose 共享单例
  firstFeatureGate.resolve()
  const resultA = await pendingA
  assert.equal(resultA.cancelled, true, '旧实例 A 在途任务恢复后应感知代际过期并返回 cancelled')
  assert.equal(harnessA.counts.initShortcuts, 0, '旧实例 A 不得调用 initShortcuts')
  assert.equal(harnessA.counts.featureDispose, 1, '新代际 B 已接管时，旧实例 A 滞后返回不得再次调用 featureRuntime.dispose 误杀共享单例')
  assert.equal(harnessB.counts.disposeShortcuts, 0, '旧实例 A 退出不得误释放新实例 B 的快捷键')

  // 4) 释放实例 B 时正常逆序清理 B 的监听器
  resultB.dispose()
  assert.equal(harnessB.counts.disposeShortcuts, 1)
  assert.equal(harnessB.counts.featureDispose, 1)
})

test('mainRuntime: 旧代际在途初始化失败拒绝时不得误清或覆盖已启动的新代际运行态', async (t) => {
  const firstTitleGate = createDeferred()
  let callIndex = 0
  const harness = createRuntimeHarness()
  harness.settingsStore.syncGameWindowTitles = () => {
    callIndex += 1
    if (callIndex === 1) return firstTitleGate.promise
    return Promise.resolve({ success: true })
  }

  const { mod, readiness } = await loadMainRuntimeWithHarness(t, harness)
  const router = { push: async () => {} }

  const pendingFirst = mod.initializeMainRuntime({ router })
  await new Promise(resolve => setImmediate(resolve))

  // 卸载取消第 1 代并立即启动第 2 代
  mod.disposeMainRuntime()
  const secondResult = await mod.initializeMainRuntime({ router })
  assert.equal(readiness.mainRuntimeState.value.settled, true)
  assert.deepEqual(readiness.mainRuntimeState.value.warnings, [])
  assert.equal(harness.counts.initShortcuts, 1)

  // 此时第 1 代底层 IPC 拒绝：不得误清第 2 代监听器，也不得覆写 readiness warnings
  firstTitleGate.reject(new Error('stale ipc failure'))
  await assert.rejects(pendingFirst, /stale ipc failure/)

  assert.equal(readiness.mainRuntimeState.value.settled, true, '旧代际失败不得重置新代际 settled')
  assert.deepEqual(readiness.mainRuntimeState.value.warnings, [], '旧代际失败不得向新代际写入警告')
  assert.equal(harness.counts.disposeShortcuts, 0, '旧代际失败不得释放新代际快捷键')

  secondResult.dispose()
  assert.equal(harness.counts.disposeShortcuts, 1)
})

test('mainRuntime P1-1: 共享单例服务下，旧代际在 featureRuntime/initShortcuts/update 异步边界滞后返回不得误清已就绪新代际；纯卸载无接管时仍兜底释放', async (t) => {
  // 模拟真实模块级共享单例状态（bagService/combatService/mapMechanicRollerService/scriptService 全局快捷键/applicationUpdate）
  const shared = {
    featureActive: false,
    shortcutsActive: false,
    updateActive: false,
    featureDisposeCalls: 0,
    shortcutsDisposeCalls: 0,
    updateDisposeCalls: 0
  }

  const featureGateA = createDeferred()
  const shortcutsGateA = createDeferred()
  const updateGateA = createDeferred()

  const createSharedHarness = ({ waitFeature = null, waitShortcuts = null, waitUpdate = null } = {}) => {
    const h = createRuntimeHarness()
    h.installFeatureRuntime = () => ({
      initialize: async () => {
        if (waitFeature) await waitFeature.promise
        shared.featureActive = true
        return []
      },
      dispose: () => {
        shared.featureDisposeCalls += 1
        shared.featureActive = false
      }
    })
    h.initShortcuts = async () => {
      if (waitShortcuts) await waitShortcuts.promise
      shared.shortcutsActive = true
    }
    h.disposeShortcuts = () => {
      shared.shortcutsDisposeCalls += 1
      shared.shortcutsActive = false
    }
    h.applicationUpdateStore.initialize = async () => {
      if (waitUpdate) await waitUpdate.promise
      shared.updateActive = true
      return () => {
        shared.updateDisposeCalls += 1
        shared.updateActive = false
      }
    }
    return h
  }

  // --- 场景 1：旧代际 A 卡在 featureRuntime.initialize 与 update.initialize，HMR 新代际 B 接管并就绪 ---
  const instA1 = await loadMainRuntimeWithHarness(t, createSharedHarness({ waitFeature: featureGateA, waitUpdate: updateGateA }))
  const instB1 = await loadMainRuntimeWithHarness(t, createSharedHarness())
  const router = { push: async () => {} }

  const pendingA1 = instA1.mod.initializeMainRuntime({ router })
  await new Promise(resolve => setTimeout(resolve, 20))

  // HMR 触发：B 接管并完成全部共享单例初始化
  const resultB1 = await instB1.mod.initializeMainRuntime({ router })
  assert.equal(shared.featureActive, true)
  assert.equal(shared.shortcutsActive, true)
  assert.equal(shared.updateActive, true)
  const disposeCountsAfterB1 = {
    feature: shared.featureDisposeCalls,
    shortcuts: shared.shortcutsDisposeCalls,
    update: shared.updateDisposeCalls
  }

  // 放行旧代际 A1 的滞后异步操作：不得误清 B1 正在运行的共享单例
  featureGateA.resolve()
  updateGateA.resolve()
  const resA1 = await pendingA1
  assert.equal(resA1.cancelled, true)
  assert.equal(shared.featureActive, true, '旧代际 A1 滞后返回不得破坏新代际 B1 的 featureRuntime 共享单例')
  assert.equal(shared.shortcutsActive, true, '旧代际 A1 滞后返回不得破坏新代际 B1 的全局快捷键')
  assert.equal(shared.updateActive, true, '旧代际 A1 滞后返回不得破坏新代际 B1 的更新监听')
  assert.equal(shared.featureDisposeCalls, disposeCountsAfterB1.feature)
  assert.equal(shared.shortcutsDisposeCalls, disposeCountsAfterB1.shortcuts)
  assert.equal(shared.updateDisposeCalls, disposeCountsAfterB1.update)

  // --- 场景 2：旧代际卡在 initShortcuts()，HMR 新代际接管并就绪，随后旧 initShortcuts() 滞后返回 ---
  resultB1.dispose()
  const instA2 = await loadMainRuntimeWithHarness(t, createSharedHarness({ waitShortcuts: shortcutsGateA }))
  const instB2 = await loadMainRuntimeWithHarness(t, createSharedHarness())

  const pendingA2 = instA2.mod.initializeMainRuntime({ router })
  await new Promise(resolve => setTimeout(resolve, 20))

  const resultB2 = await instB2.mod.initializeMainRuntime({ router })
  assert.equal(shared.shortcutsActive, true)
  const shortcutsDisposeBeforeA2Finish = shared.shortcutsDisposeCalls

  shortcutsGateA.resolve()
  const resA2 = await pendingA2
  assert.equal(resA2.cancelled, true)
  assert.equal(shared.shortcutsActive, true, '旧代际 initShortcuts 滞后返回不得误清新代际全局快捷键')
  assert.equal(shared.shortcutsDisposeCalls, shortcutsDisposeBeforeA2Finish)

  // --- 场景 3：纯卸载（无新代际接管）时，滞后返回的 initShortcuts 与 update.initialize 仍必须兜底释放 ---
  resultB2.dispose()
  const shortcutsGateC = createDeferred()
  const updateGateC = createDeferred()
  const instC = await loadMainRuntimeWithHarness(t, createSharedHarness({ waitShortcuts: shortcutsGateC, waitUpdate: updateGateC }))

  const pendingC = instC.mod.initializeMainRuntime({ router })
  await new Promise(resolve => setTimeout(resolve, 20))

  // 纯卸载：无新代际接管（globalState.activeDispose === null）
  instC.mod.disposeMainRuntime()
  const shortcutsDisposeBeforeCFinish = shared.shortcutsDisposeCalls
  const updateDisposeBeforeCFinish = shared.updateDisposeCalls

  shortcutsGateC.resolve()
  updateGateC.resolve()
  const resC = await pendingC
  assert.equal(resC.cancelled, true)
  assert.equal(shared.shortcutsActive, false, '纯卸载场景下滞后返回的 initShortcuts 应触发兜底 disposeShortcuts')
  assert.equal(shared.updateActive, false, '纯卸载场景下滞后返回的 update.initialize 应触发兜底 dispose')
  assert.equal(shared.shortcutsDisposeCalls, shortcutsDisposeBeforeCFinish + 1)
  assert.equal(shared.updateDisposeCalls, updateDisposeBeforeCFinish + 1)
})

test('installFeatureRuntime: disposed 后旧实例在 waitForBackground/waitForAccount 异步边界滞后恢复不再挂载监听器，且重复 dispose 不二次清理共享单例', async (t) => {
  const realFeatureRuntimePath = path.join(repoRoot, 'src/features/installFeatureRuntime.js').replace(/\\/g, '/')
  const harnessKey = `__FEATURE_RUNTIME_TEST_HARNESS_${Date.now()}_${Math.random().toString(36).slice(2)}__`
  const calls = {
    mapTrackerListen: 0,
    mapTrackerRefresh: 0,
    priceListen: 0,
    priceSync: 0,
    chaosListen: 0,
    chaosInit: 0,
    startupEvents: [],
    disposeBagAutomation: 0,
    disposeCombatAssist: 0,
    disposeMapMechanicRoller: 0,
    shortcutSyncSets: []
  }

  globalThis[harnessKey] = {
    calls,
    featureStore: {
      enabledFeatures: [
        { id: 'map-tracker' },
        { id: 'price-check' },
        { id: 'bag' }
      ],
      isEnabled: () => true
    },
    noopStore: () => ({
      listen: () => () => {},
      initializeRuntime: async () => ({ success: true }),
      stop: async () => ({ success: true }),
      sync: async () => ({ success: true }),
      syncRuntime: async () => ({ success: true }),
      reset: () => {},
      disconnect: () => {},
      hideOverlay: async () => {},
      clearResults: () => {},
      settings: { enabled: true },
      automation: { status: 'idle' }
    }),
    mapTrackerStore: {
      listen: () => { calls.mapTrackerListen += 1; return () => {} },
      refresh: async () => { calls.mapTrackerRefresh += 1 }
    },
    priceStore: {
      settings: { enabled: true },
      listenOverlay: () => { calls.priceListen += 1; return () => {} },
      syncRuntime: async () => { calls.priceSync += 1 },
      refreshStatus: async () => {},
      clearResults: () => {}
    },
    chaosStore: {
      automation: { status: 'idle' },
      listenAutomation: () => { calls.chaosListen += 1; return () => {} },
      initializeRuntime: async () => { calls.chaosInit += 1; return { success: true } },
      syncRuntime: async () => ({ success: true })
    }
  }
  t.after(() => { delete globalThis[harnessKey] })

  const stubPlugin = {
    name: 'install-feature-runtime-test-stubs',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id.includes('installFeatureRuntime.js') || id === realFeatureRuntimePath) return null
      if (!importer || !importer.replace(/\\/g, '/').includes('/src/features/installFeatureRuntime.js')) return null
      return `\0frstub:${id}`
    },
    load(id) {
      const h = `globalThis[${JSON.stringify(harnessKey)}]`
      if (id === '\0frstub:@/api/electron.js') return `export const electronApi = { batchCrafting: { onScanRequested: () => () => {} }, script: { stop: async () => ({ success: true }) }, file: { watcher: { stop: async () => {} } }, window: { closeOverlay: async () => ({ success: true }) }, mapTracker: { controlOverlay: async () => ({ success: true }) }, chaosRecipe: { stopAutomation: async () => ({ success: true }), closeOverlay: async () => ({ success: true }) }, combat: { stopPortal: async () => ({ success: true }) }, priceCheck: { closeOverlay: async () => ({ success: true }) } };`
      if (id === '\0frstub:@/stores/featureModules.js') return `export const useFeatureModulesStore = () => ${h}.featureStore;`
      if (id === '\0frstub:@/stores/mapTracker.js') return `export const useMapTrackerStore = () => ${h}.mapTrackerStore;`
      if (id === '\0frstub:@/stores/priceCheck.js') return `export const usePriceCheckStore = () => ${h}.priceStore;`
      if (id === '\0frstub:@/stores/chaosRecipe.js') return `export const useChaosRecipeStore = () => ${h}.chaosStore;`
      if (id === '\0frstub:@/utils/bagService.js') return `export const initBagAutomation = async () => ({ success: true }); export const suspendNormalBagRuntime = async () => ({ success: true }); export const disposeBagAutomation = () => { ${h}.calls.disposeBagAutomation += 1; };`
      if (id === '\0frstub:@/utils/combatService.js') return `export const initCombatAssist = async () => {}; export const stopCombatAssist = async () => ({ success: true }); export const disposeCombatAssist = () => { ${h}.calls.disposeCombatAssist += 1; };`
      if (id === '\0frstub:@/utils/mapMechanicRollerService.js') return `export const initMapMechanicRoller = async () => {}; export const shutdownMapMechanicRoller = async () => ({ success: true }); export const disposeMapMechanicRoller = () => { ${h}.calls.disposeMapMechanicRoller += 1; };`
      if (id === '\0frstub:@/utils/scriptService.js') return `export const updateShortcuts = async () => ({ success: true });`
      if (id === '\0frstub:./featureRuntime.js') return `export const registerFeatureRuntimeAdapter = () => () => {}; export const setFeatureShortcutSynchronizer = (fn) => { ${h}.calls.shortcutSyncSets.push(fn); };`
      if (id === '\0frstub:@/utils/startupReporter.js') return `export const reportFeatureStartupEvent = (id, status) => { ${h}.calls.startupEvents.push([id, status]); };`
      if (id === '\0frstub:@/utils/serverContext.js') return `export const currentServer = { id: 'cn', capabilities: {} };`
      if (id.startsWith('\0frstub:')) {
        const exportMap = {
          '@/stores/bag.js': 'useBagStore',
          '@/stores/batchCrafting.js': 'useBatchCraftingStore',
          '@/stores/combat.js': 'useCombatStore',
          '@/stores/mapMechanicRoller.js': 'useMapMechanicRollerStore',
          '@/stores/junfeng.js': 'useJunfengStore',
          '@/stores/bestiary.js': 'useBestiaryStore',
          '@/stores/script.js': 'useScriptStore',
          '@/stores/stashPickup.js': 'useStashPickupStore',
          '@/stores/story.js': 'useStoryStore',
          '@/domains/faustus/faustusStore.js': 'useFaustusStore'
        }
        const raw = id.slice('\0frstub:'.length)
        const fnName = exportMap[raw]
        if (fnName) return `export const ${fnName} = () => ${h}.noopStore();`
      }
      return null
    }
  }

  const server = await createServer({
    configFile: false,
    root: repoRoot,
    plugins: [stubPlugin],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())

  const { installFeatureRuntime } = await server.ssrLoadModule('/src/features/installFeatureRuntime.js')
  const runtime = installFeatureRuntime({ router: { push: async () => {} } })

  const bgGate = createDeferred()
  const accountGate = createDeferred()
  const initPromise = runtime.initialize({
    waitForBackground: () => bgGate.promise,
    waitForAccount: () => accountGate.promise
  })
  await new Promise(resolve => setImmediate(resolve))

  // 释放旧实例（此时 map-tracker 仍在等 waitForBackground，price-check 与 recipe 仍在等 waitForAccount）
  runtime.dispose()
  assert.equal(calls.disposeBagAutomation, 1)
  assert.equal(calls.disposeCombatAssist, 1)
  assert.equal(calls.disposeMapMechanicRoller, 1)

  // 放行异步等待：旧实例必须感知 disposed，不得再挂载局部监听或调用共享服务
  bgGate.resolve()
  accountGate.resolve()
  await initPromise

  assert.equal(calls.mapTrackerListen, 0, 'disposed 后旧实例不得在 waitForBackground 后挂载 mapTracker 监听')
  assert.equal(calls.mapTrackerRefresh, 0)
  assert.equal(calls.priceListen, 0, 'disposed 后旧实例不得在 waitForAccount 后挂载 priceCheck 监听')
  assert.equal(calls.priceSync, 0)
  assert.equal(calls.chaosListen, 0, 'disposed 后旧实例不得在 waitForAccount 后挂载 chaosRecipe 监听')
  assert.equal(calls.chaosInit, 0)

  // 幂等防护：重复调用旧实例 dispose() 不得二次清理共享单例
  runtime.dispose()
  assert.equal(calls.disposeBagAutomation, 1, '重复 dispose 不得二次调用 disposeBagAutomation')
  assert.equal(calls.disposeCombatAssist, 1, '重复 dispose 不得二次调用 disposeCombatAssist')
  assert.equal(calls.disposeMapMechanicRoller, 1, '重复 dispose 不得二次调用 disposeMapMechanicRoller')
})
