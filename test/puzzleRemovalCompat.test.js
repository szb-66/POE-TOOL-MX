import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { normalizeBagSettings, buildBagRuntimeConfig } from '../shared/bagConfig.js'
import { ALLOWED_FEATURE_IDS, isValidFeatureId } from '../shared/featureUsageCatalog.js'
import { serverContext } from '../shared/serverMode.js'
import {
  FEATURE_MODULE_STORAGE_KEY,
  availableFeatureCatalog,
  featureById
} from '../src/features/featureCatalog.js'
import {
  normalizeFeatureModuleState,
  readFeatureModuleState
} from '../src/features/featureModuleRepository.js'
import {
  mergeGlobalShortcutSettings,
  normalizeGlobalShortcutSettings
} from '../src/utils/shortcutConfig.js'
import { detectExistingUserProfile } from '../src/domains/onboarding/onboardingModel.js'
import { usePresetStore } from '../src/stores/preset.js'
import { textSimilarity } from '../shared/textSimilarity.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  }
}

const readRepo = relative => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

test('老用户残留的 puzzle / legacy_league 功能开关、排序、热键与永火配置全部静默兼容', () => {
  // 1. 功能目录不再包含 puzzle，且老用户 featureModules:v1 残留项被静默过滤，保留其他合法设置
  assert.equal(featureById('puzzle'), null)
  assert.equal(availableFeatureCatalog().some(item => item.id === 'puzzle'), false)
  assert.equal(isValidFeatureId('legacy_league'), false)
  assert.equal(ALLOWED_FEATURE_IDS.has('legacy_league'), false)

  const legacyModuleStorage = createMemoryStorage({
    [FEATURE_MODULE_STORAGE_KEY]: JSON.stringify({
      version: 1,
      disabledFeatureIds: ['puzzle', 'legacy_league', 'sanctum'],
      featureOrder: ['puzzle', 'bag', 'legacy_league', 'map', 'price-check']
    })
  })
  assert.deepEqual(readFeatureModuleState(legacyModuleStorage), {
    version: 1,
    disabledFeatureIds: ['sanctum'],
    featureOrder: ['bag', 'map', 'price-check']
  })
  assert.deepEqual(
    normalizeFeatureModuleState({ version: 1, disabledFeatureIds: ['puzzle'], featureOrder: ['puzzle'] }),
    { version: 1, disabledFeatureIds: [] }
  )

  // 2. 老用户 settings.json / globalShortcuts 中残留过期热键键名被静默忽略，现役热键完整保留
  const legacyShortcuts = {
    itemStart: 'F1',
    mapStart: 'F2',
    end: 'F12',
    puzzleAnalyze: 'Alt+7',
    puzzleStart: 'Alt+8',
    puzzleAutoPlace: 'Alt+9'
  }
  const mergedShortcuts = mergeGlobalShortcutSettings(legacyShortcuts)
  assert.equal(mergedShortcuts.itemStart, 'F1')
  assert.equal(mergedShortcuts.mapStart, 'F2')
  assert.equal(mergedShortcuts.end, 'F12')
  for (const obsoleteKey of ['puzzleAnalyze', 'puzzleStart', 'puzzleAutoPlace']) {
    assert.equal(obsoleteKey in mergedShortcuts, false, `过期热键 ${obsoleteKey} 应被静默忽略`)
    assert.equal(obsoleteKey in normalizeGlobalShortcutSettings(legacyShortcuts), false)
  }

  // 3. 老用户 bagSettings 中残留永火接收舱字段被静默丢弃，普通仓库入库不受影响
  const normalizedBag = normalizeBagSettings({
    moduleEnabled: true,
    allflameReceiverEnabled: true,
    templates: {
      stashTitle: 'stash.png',
      inventoryTitle: 'inventory.png',
      allflameReceiverTitle: 'receiver.png',
      stashRegion: { left: 1, top: 2, right: 30, bottom: 40 },
      inventoryRegion: { left: 5, top: 6, right: 50, bottom: 60 },
      allflameReceiverRegion: { left: 9, top: 9, right: 99, bottom: 99 }
    }
  })
  assert.equal(normalizedBag.moduleEnabled, true)
  assert.equal('allflameReceiverEnabled' in normalizedBag, false)
  assert.equal('allflameReceiverTitle' in normalizedBag.templates, false)
  assert.equal('allflameReceiverRegion' in normalizedBag.templates, false)
  const bagRuntime = buildBagRuntimeConfig(normalizedBag, {
    inventory: { startPos: { x: 10, y: 20 }, slotSize: { w: 40, h: 40 } }
  })
  assert.equal(bagRuntime.moduleEnabled, true)
  assert.equal('allflameReceiverEnabled' in bagRuntime, false)

  // 4. 老用户仅保留 chartPresets 痕迹时仍识别为老用户，避免误弹首次新手引导
  assert.equal(
    detectExistingUserProfile(createMemoryStorage({ chartPresets: JSON.stringify([{ id: 'c1', name: '旧海图预设' }]) })),
    true
  )
})

test('老用户停留在已移除的 /puzzle 路由或旧 chart 预设时安全回退，现役模块完好无损', t => {
  // 1. 路由表与前置守卫均将 /puzzle 与 /puzzle/* 安全重定向回首页 /
  const routerSource = readRepo('src/router/index.js')
  assert.match(routerSource, /path:\s*'\/puzzle',\s*\r?\n\s*redirect:\s*\{\s*path:\s*'\/',\s*replace:\s*true\s*\}/)
  assert.match(routerSource, /path:\s*'\/puzzle\/:pathMatch\(\.\*\)\*',\s*\r?\n\s*redirect:\s*\{\s*path:\s*'\/',\s*replace:\s*true\s*\}/)
  assert.match(routerSource, /to\.path === '\/puzzle' \|\| to\.path\.startsWith\('\/puzzle\/'\)/)

  // 2. 老用户 mapRollingKind 为 'chart' 时自动安全回退到 'atlas'
  const prevLocalStorage = globalThis.localStorage
  t.after(() => {
    if (prevLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevLocalStorage
  })
  globalThis.localStorage = createMemoryStorage({
    mapRollingKind: 'chart',
    chartPresets: JSON.stringify([{ id: 'legacy-chart', name: '旧海图', chart: { method: 'chaos' } }])
  })
  setActivePinia(createPinia())
  const presetStore = usePresetStore()
  assert.equal(presetStore.mapRollingKind, 'atlas')
  presetStore.setMapRollingKind('chart')
  assert.equal(presetStore.mapRollingKind, 'atlas')
  presetStore.setMapRollingKind('heist')
  assert.equal(presetStore.mapRollingKind, 'heist')

  // 3. 现役模块与抽取的共享依赖完好无损
  assert.equal(textSimilarity('禁忌圣所', '禁忌圣所'), 1)
  assert.equal(existsSync(new URL('../electron/modules/window/recognitionFeedbackOverlay.js', import.meta.url)), true)
  assert.equal(existsSync(new URL('../src/domains/overlay/RecognitionFeedbackOverlayView.vue', import.meta.url)), true)
  assert.equal(existsSync(new URL('../src/domains/puzzle', import.meta.url)), false)
  assert.equal(existsSync(new URL('../electron/modules/puzzle', import.meta.url)), false)
  assert.equal(existsSync(new URL('../shared/chartModsData.js', import.meta.url)), false)

  // 4. index.html standalonePaths 已切换为 /recognition-feedback-overlay 且不再残留旧海图浮窗路径
  const indexHtml = readRepo('index.html')
  const standaloneMatch = indexHtml.match(/const standalonePaths = new Set\(\[([\s\S]*?)\]\)/)
  assert.ok(standaloneMatch, 'index.html 应定义 standalonePaths')
  const standaloneBlock = standaloneMatch[1]
  assert.match(standaloneBlock, /'\/recognition-feedback-overlay'/)
  assert.doesNotMatch(standaloneBlock, /'\/puzzle-overlay'/)
  assert.doesNotMatch(standaloneBlock, /'\/chart-recognition-feedback'/)

  for (const serverId of ['cn', 'international']) {
    const ctx = serverContext(serverId)
    assert.equal('puzzle' in ctx.capabilities, false)
    assert.equal(ctx.capabilities.map?.available, true)
    assert.equal(ctx.capabilities.bag?.available, true)
    assert.equal(ctx.capabilities['price-check']?.available, true)
    assert.equal(ctx.capabilities.sanctum?.available, true)
  }

  // 5. src/api/electron.js 中 mockApi / electronApi 无重复顶层键（防止迁徙后重复 overlay 键覆盖 onRecognitionFeedbackUpdated）
  const electronApiSrc = readRepo('src/api/electron.js')
  const lines = electronApiSrc.split(/\r?\n/)
  const seenKeys = { mock: new Set(), real: new Set() }
  let section = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^const mockApi = \{/.test(line)) { section = 'mock'; continue }
    if (/^export const electronApi = isElectron \? \{/.test(line)) { section = 'real'; continue }
    if (/^\}$/.test(line) || /^\} : mockApi/.test(line)) { section = null; continue }
    if (!section) continue
    const match = line.match(/^  ([A-Za-z0-9_$]+)\s*:/)
    if (!match) continue
    const key = match[1]
    assert.equal(seenKeys[section].has(key), false, `src/api/electron.js (${section}) 存在重复顶层键 ${key}（第 ${i + 1} 行）`)
    seenKeys[section].add(key)
  }
  assert.match(electronApiSrc, /overlay:\s*\{[\s\S]*?onRecognitionFeedbackUpdated:[\s\S]*?updateSettings:/)

  // 6. preload.cjs 与 overlayPreload.cjs 对称暴露 onRecognitionFeedbackUpdated 且无旧海图通道残留
  for (const rel of ['electron/preload.cjs', 'electron/overlayPreload.cjs']) {
    const preloadSrc = readRepo(rel)
    assert.match(preloadSrc, /onRecognitionFeedbackUpdated[\s\S]{0,160}'recognition-feedback-updated'/, `${rel} 必须暴露 onRecognitionFeedbackUpdated`)
    assert.doesNotMatch(preloadSrc, /onChartRecognitionFeedbackUpdated|chart-recognition-feedback-updated/, `${rel} 不得残留旧海图反馈通道`)
  }
})
