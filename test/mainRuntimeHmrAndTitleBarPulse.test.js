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

  // 3) 此时旧实例 A 的在途 featureRuntime.initialize 才返回：必须短路退出，不得注册快捷键或污染 B
  firstFeatureGate.resolve()
  const resultA = await pendingA
  assert.equal(resultA.cancelled, true, '旧实例 A 在途任务恢复后应感知代际过期并返回 cancelled')
  assert.equal(harnessA.counts.initShortcuts, 0, '旧实例 A 不得调用 initShortcuts')
  assert.equal(harnessA.counts.featureDispose, 2, '旧实例 A 在途 featureRuntime 完成后应再次兜底 dispose')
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
