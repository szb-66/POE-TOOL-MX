import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import vm from 'node:vm'
import { createPinia, setActivePinia } from 'pinia'
import { createServer, loadConfigFromFile } from 'vite'
import * as chaosPosition from '../electron/modules/chaosRecipe/controlOverlayPosition.js'
import * as chaosLayout from '../electron/modules/chaosRecipe/layout.js'
import * as chaosEngine from '../electron/modules/chaosRecipe/engine.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import { OverlayDragSession } from '../electron/modules/window/overlayDrag.js'
import { WINDOW_TITLES, createOverlayWindowOptions, lockWindowTitle } from '../electron/modules/window/createAppWindow.js'
import { normalizeAutomationTiming } from '../shared/operationDelay.js'
import { formatJunfengButtonLabel } from '../electron/modules/junfeng/progress.js'

import {
  INTERFACE_DETECTION_MODULE_REQUIREMENTS,
  INTERFACE_DETECTION_SETTINGS_GROUPS,
  INTERFACE_TEMPLATE_DEFINITIONS,
  INTERFACE_TEMPLATE_TYPES,
  SANCTUM_PUBLIC_TITLE_DEFINITIONS,
  isInterfaceTemplateConfigured
} from '../shared/interfaceDetectionCatalog.js'
import { captureKeyForTemplate, createDefaultBagSettings } from '../shared/bagConfig.js'
import { BAG_TEMPLATE_TARGETS } from '../electron/modules/bag/templateCapture.js'
import { TITLE_KEYS } from '../electron/modules/interfaceDetection/titleRegistry.js'
import { BagRuntimeController } from '../electron/modules/bag/sessionController.js'
import { resolveCalibrationGuideMeta } from '../src/components/configuration/calibrationGuideMeta.js'

const readRepo = (relPath) => readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

async function createViteTestServer(t) {
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' })
  const server = await createServer({
    ...config,
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())
  return server
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
    removeItem(key) { map.delete(key) }
  }
}

function withServerStorage(t, { initial = {}, serverId = 'cn' } = {}) {
  const prevStorage = globalThis.localStorage
  const prevWindow = globalThis.window
  const storage = createMemoryStorage(initial)
  globalThis.localStorage = storage
  globalThis.window = {
    ...(prevWindow || {}),
    electronAPI: {
      ...(prevWindow?.electronAPI || {}),
      serverContext: { id: serverId }
    }
  }
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })
  return storage
}

function stubAllDetectionApis(t, electronApi) {
  const originals = {
    bagInterface: electronApi.bag.updateInterfaceConfig,
    bagUpdateRuntime: electronApi.bag.updateRuntimeConfig,
    bagStopStash: electronApi.bag.stopStash,
    bagStopDetection: electronApi.bag.stopDetection,
    junfengRuntime: electronApi.junfeng.updateRuntime,
    bestiaryRuntime: electronApi.bestiary.updateRuntime,
    faustusRuntime: electronApi.faustus.updateRuntime,
    chaosDetection: electronApi.chaosRecipe.updateDetectionConfig,
    chaosRuntime: electronApi.chaosRecipe.updateRuntime,
    stashPickupRuntime: electronApi.stashPickup.updateRuntime
  }
  const calls = {
    bagInterface: [],
    bagUpdateRuntime: [],
    bagStopStash: 0,
    bagStopDetection: 0,
    junfengRuntime: [],
    bestiaryRuntime: [],
    faustusRuntime: [],
    chaosDetection: [],
    chaosRuntime: [],
    stashPickupRuntime: []
  }
  electronApi.bag.updateInterfaceConfig = async (payload) => { calls.bagInterface.push(payload); return { success: true } }
  electronApi.bag.updateRuntimeConfig = async (payload) => { calls.bagUpdateRuntime.push(payload); return { success: true } }
  electronApi.bag.stopStash = async () => { calls.bagStopStash += 1; return { success: true } }
  electronApi.bag.stopDetection = async () => { calls.bagStopDetection += 1; return { success: true } }
  electronApi.junfeng.updateRuntime = async (payload) => { calls.junfengRuntime.push(payload); return { success: true, data: { status: 'idle' } } }
  electronApi.bestiary.updateRuntime = async (payload) => { calls.bestiaryRuntime.push(payload); return { success: true, data: { status: 'idle' } } }
  electronApi.faustus.updateRuntime = async (payload) => { calls.faustusRuntime.push(payload); return { success: true, data: { status: 'idle' } } }
  electronApi.chaosRecipe.updateDetectionConfig = async (payload) => { calls.chaosDetection.push(payload); return { success: true, data: {} } }
  electronApi.chaosRecipe.updateRuntime = async (payload) => { calls.chaosRuntime.push(payload); return { success: true, data: { enabled: payload.enabled } } }
  electronApi.stashPickup.updateRuntime = async (payload) => { calls.stashPickupRuntime.push(payload); return { success: true, data: { status: 'idle' } } }
  t.after(() => {
    electronApi.bag.updateInterfaceConfig = originals.bagInterface
    electronApi.bag.updateRuntimeConfig = originals.bagUpdateRuntime
    electronApi.bag.stopStash = originals.bagStopStash
    electronApi.bag.stopDetection = originals.bagStopDetection
    electronApi.junfeng.updateRuntime = originals.junfengRuntime
    electronApi.bestiary.updateRuntime = originals.bestiaryRuntime
    electronApi.faustus.updateRuntime = originals.faustusRuntime
    electronApi.chaosRecipe.updateDetectionConfig = originals.chaosDetection
    electronApi.chaosRecipe.updateRuntime = originals.chaosRuntime
    electronApi.stashPickup.updateRuntime = originals.stashPickupRuntime
  })
  return calls
}

test('全应用界面识别模板清单一致性：统一目录、后端目标表、配置默认值与设置页分组 100% 对齐', () => {
  const defaultTemplates = createDefaultBagSettings().templates
  const backendTargets = Object.keys(BAG_TEMPLATE_TARGETS).sort()
  const catalogTypes = [...INTERFACE_TEMPLATE_TYPES].sort()

  assert.deepEqual(catalogTypes, backendTargets, '统一模板目录应与后端 BAG_TEMPLATE_TARGETS 严格一致')

  for (const def of INTERFACE_TEMPLATE_DEFINITIONS) {
    assert.ok(Object.hasOwn(defaultTemplates, def.type), `bagConfig 默认模板缺少 ${def.type}`)
    assert.ok(Object.hasOwn(defaultTemplates, def.regionKey), `bagConfig 默认区域缺少 ${def.regionKey}`)
    assert.ok(Object.hasOwn(defaultTemplates, def.captureKey), `bagConfig 默认采集元数据缺少 ${def.captureKey}`)
    assert.equal(captureKeyForTemplate(def.type), def.captureKey, `captureKeyForTemplate(${def.type}) 应匹配`)
    const guideMeta = resolveCalibrationGuideMeta(def.guideKey)
    assert.ok(guideMeta && guideMeta.title && guideMeta.doLabel && guideMeta.dontLabel, `模板 ${def.type} 缺少视觉示例元数据 ${def.guideKey}`)
  }

  // 设置页分组必须覆盖全部 6 个模板与全部 3 个圣所公共标题，且无重复
  const groupedTemplates = INTERFACE_DETECTION_SETTINGS_GROUPS.flatMap(group => group.templateTypes || [])
  assert.equal(new Set(groupedTemplates).size, groupedTemplates.length, '设置页分组不应重复声明模板')
  assert.deepEqual([...groupedTemplates].sort(), catalogTypes, '设置页分组必须覆盖全部 6 个界面识别模板')

  const sanctumKeys = SANCTUM_PUBLIC_TITLE_DEFINITIONS.map(item => item.key)
  for (const key of sanctumKeys) {
    assert.ok(TITLE_KEYS.includes(key), `圣所标题 ${key} 应注册在 InterfaceTitleRegistry.TITLE_KEYS`)
  }
  const sanctumGroup = INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'sanctum')
  assert.ok(sanctumGroup, '设置页必须包含圣所分组')
  assert.deepEqual(sanctumGroup.sanctumTitleKeys, sanctumKeys)

  const legacyGroup = INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'legacy-season')
  assert.ok(legacyGroup?.archived, 'S30 永火接收舱应归档默认折叠')
  assert.deepEqual(legacyGroup.templateTypes, ['allflameReceiverTitle'])
})

test('模块内入口与设置统一管理一致性：每个依赖模块页均提供模板入口且遵守视觉示例规范', () => {
  const bagView = readRepo('src/domains/bag/BagView.vue')
  const chaosPanel = readRepo('src/domains/shop/ChaosRecipePanel.vue')
  const faustusView = readRepo('src/domains/faustus/FaustusView.vue')
  const allflameTab = readRepo('src/domains/puzzle/AllflameReceiverTab.vue')
  const sanctumCalib = readRepo('src/domains/sanctum/SanctumLiveCalibration.vue')
  const settingsPanel = readRepo('src/domains/settings/InterfaceDetectionSettings.vue')
  const collapsible = readRepo('src/components/configuration/ModuleInterfaceTemplatesCollapsible.vue')

  // 1. 存取 → 入库：仓库标题 + 背包标题
  const inboundMatch = bagView.match(/<template v-if="activeTab === 'inbound'">([\s\S]*?)<\/template>\s*<template v-else>/)
  assert.ok(inboundMatch, 'BagView 应包含 inbound 页签')
  assert.match(inboundMatch[1], /ModuleInterfaceTemplatesCollapsible[\s\S]*?'stashTitle',\s*'inventoryTitle'/, '存取 → 入库必须提供仓库标题与背包标题模板入口')

  // 2. 存取 → 取件：仓库取件（仓库+背包）、君锋镇（奖励+背包）、魔物园（书签）
  const pickupMatch = bagView.match(/<template v-else>([\s\S]*?)<\/template>\s*<\/PrimaryPageShell>/)
  assert.ok(pickupMatch, 'BagView 应包含 pickup 页签')
  assert.match(pickupMatch[1], /ModuleInterfaceTemplatesCollapsible[\s\S]*?'stashTitle',\s*'inventoryTitle'/, '仓库自动取件必须提供仓库与背包标题模板入口')
  assert.match(pickupMatch[1], /type="junfengRewardTitle"[\s\S]*?show-guide/, '君锋镇取件必须提供君锋镇奖励标题模板入口')
  assert.match(pickupMatch[1], /ModuleInterfaceTemplatesCollapsible[\s\S]*?'inventoryTitle'/, '君锋镇取件必须提供共享背包标题模板入口')
  assert.match(pickupMatch[1], /type="bestiaryBookmarkTitle"[\s\S]*?show-guide/, '魔物园取件必须提供猎魔笔记模板入口')

  // 3. 商店配方：仓库标题 + 背包标题
  assert.match(chaosPanel, /ModuleInterfaceTemplatesCollapsible[\s\S]*?'stashTitle',\s*'inventoryTitle'/, '商店配方必须提供仓库与背包标题模板入口')

  // 4. 浮士德：商人面板模板
  assert.match(faustusView, /type="faustusMerchantTitle"[\s\S]*?show-guide/, '浮士德必须提供商人面板模板入口')

  // 5. 过期赛季 S30 永火接收舱：永火接收舱标题 + 背包标题
  assert.match(allflameTab, /type="allflameReceiverTitle"[\s\S]*?show-guide/)
  assert.match(allflameTab, /ModuleInterfaceTemplatesCollapsible[\s\S]*?'inventoryTitle'/)

  // 6. 圣所：3 个公共标题
  for (const key of INTERFACE_DETECTION_MODULE_REQUIREMENTS.sanctum.sanctumTitles) {
    assert.ok(sanctumCalib.includes(`'${key}'`), `SanctumLiveCalibration 应包含 ${key}`)
  }

  // 7. 复用组件强制开启 show-guide 与 show-reset
  assert.match(collapsible, /<TemplateCaptureConfigurationField[\s\S]*?show-guide[\s\S]*?:show-reset="showReset"/)

  // 8. 设置 → 界面识别统一消费目录并支持模式切换、圣所标题、全部重置
  assert.match(settingsPanel, /INTERFACE_DETECTION_SETTINGS_GROUPS/)
  assert.match(settingsPanel, /SANCTUM_PUBLIC_TITLE_DEFINITIONS/)
  assert.match(settingsPanel, /useBestiaryStore/)
  assert.match(settingsPanel, /useFaustusStore/)
  assert.match(settingsPanel, /useSanctumStore/)
  assert.match(settingsPanel, /resetInterfaceTemplatesAndReconcile/)
  assert.match(settingsPanel, /onActivated\(syncSanctumState\)/)
  assert.match(settingsPanel, /watch\(\(\) => props\.active/)
  assert.match(settingsPanel, /sanctumStore\.ensureSubscribed\(\)/)
  assert.match(settingsPanel, /currentServer\.capabilities\?\.puzzle\?\.available/)
  assert.match(settingsPanel, /保留共享仓库网格校准、匹配阈值以及禁忌圣所公共标题/)
  assert.match(settingsPanel, /<CalibrationVisualExample\b/)
  assert.match(settingsPanel, /<TemplateCaptureConfigurationField[\s\S]*?show-guide[\s\S]*?show-reset/)

  // 9. P2-1 子页签深链与视图响应
  const settingsView = readRepo('src/domains/settings/SettingsView.vue')
  const sanctumView = readRepo('src/domains/sanctum/SanctumView.vue')
  const puzzleView = readRepo('src/domains/puzzle/PuzzleView.vue')
  assert.match(settingsView, /<InterfaceDetectionSettings :active="activeTab === 'detection'" \/>/)
  assert.match(bagView, /route\.query\.tab/)
  assert.match(sanctumView, /route\.query\.tab/)
  assert.match(puzzleView, /route\.query\.tab/)
  assert.equal(INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'junfeng')?.route, '/bag?tab=pickup')
  assert.equal(INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'bestiary')?.route, '/bag?tab=pickup')
  assert.equal(INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'sanctum')?.route, '/sanctum?tab=calibration')
  assert.equal(INTERFACE_DETECTION_SETTINGS_GROUPS.find(g => g.id === 'legacy-season')?.route, '/puzzle?tab=s30-allflame')
})

test('单一数据源双向同步、跨服隔离、重启持久化与 P2 清空模板跨模块状态一致化', async (t) => {
  const server = await createViteTestServer(t)
  const { electronApi } = await server.ssrLoadModule('/src/api/electron.js')
  const { useInterfaceDetectionStore } = await server.ssrLoadModule('/src/stores/interfaceDetection.js')
  const { useBagStore } = await server.ssrLoadModule('/src/stores/bag.js')
  const { useStashPickupStore } = await server.ssrLoadModule('/src/stores/stashPickup.js')
  const { useJunfengStore } = await server.ssrLoadModule('/src/stores/junfeng.js')
  const { useBestiaryStore } = await server.ssrLoadModule('/src/stores/bestiary.js')
  const { useChaosRecipeStore } = await server.ssrLoadModule('/src/stores/chaosRecipe.js')
  const { useFaustusStore } = await server.ssrLoadModule('/src/domains/faustus/faustusStore.js')
  const {
    clearInterfaceTemplateAndReconcile,
    resetInterfaceTemplatesAndReconcile
  } = await server.ssrLoadModule('/src/utils/interfaceDetectionReconcile.js')

  // Part 1: 单一数据源双向同步 + 跨服隔离 + 重启恢复
  {
    const storage = withServerStorage(t, { serverId: 'cn' })
    const calls = stubAllDetectionApis(t, electronApi)
    setActivePinia(createPinia())

    const interfaceStore = useInterfaceDetectionStore()
    const bagStore = useBagStore()

    interfaceStore.applyTemplateCapture('stashTitle', {
      path: 'C:/cn/stash_title.png',
      region: { left: 100, top: 20, right: 260, bottom: 70 },
      metadata: null
    })

    assert.equal(bagStore.templates.stashTitle, 'C:/cn/stash_title.png')
    assert.equal(isInterfaceTemplateConfigured(interfaceStore.templates, 'stashTitle'), true)

    // 已推送给全部 6 个后端消费者通道
    assert.equal(calls.bagInterface.length, 1)
    assert.equal(calls.junfengRuntime.length, 1)
    assert.equal(calls.bestiaryRuntime.length, 1)
    assert.equal(calls.faustusRuntime.length, 1)
    assert.equal(calls.chaosDetection.length, 1)
    assert.equal(calls.stashPickupRuntime.length, 1)

    // 重建 Pinia（模拟重启恢复）
    setActivePinia(createPinia())
    const restartedCn = useInterfaceDetectionStore()
    assert.equal(restartedCn.templates.stashTitle, 'C:/cn/stash_title.png')
    assert.deepEqual(restartedCn.templates.stashRegion, { left: 100, top: 20, right: 260, bottom: 70 })

    // 切换国际服：跨服隔离不串用国服模板
    globalThis.window.electronAPI.serverContext = { id: 'international' }
    setActivePinia(createPinia())
    const intlStore = useInterfaceDetectionStore()
    assert.equal(intlStore.templates.stashTitle, '')
    assert.equal(isInterfaceTemplateConfigured(intlStore.templates, 'stashTitle'), false)
    assert.ok(storage.getItem('interfaceDetectionSettings'), '国服存储键应仍完整保留')
  }

  // Part 2: P2 修复验证 —— 清空单条或全部自定义模板时，受影响模块自动停用并同步，不误伤默认推荐模式模块
  {
    const region = { left: 10, top: 10, right: 120, bottom: 60 }
    withServerStorage(t, {
      serverId: 'cn',
      initial: {
        interfaceDetectionSettings: JSON.stringify({
          templates: {
            stashTitle: 's.png',
            inventoryTitle: 'i.png',
            junfengRewardTitle: 'j.png',
            allflameReceiverTitle: 'a.png',
            bestiaryBookmarkTitle: 'b.png',
            faustusMerchantTitle: 'f.png',
            stashRegion: region,
            inventoryRegion: region,
            junfengRewardRegion: region,
            allflameReceiverRegion: region,
            bestiaryBookmarkRegion: region,
            faustusMerchantRegion: region
          },
          matchThreshold: 0.8
        }),
        allflameReceiverLegacyMigrated: '1',
        'allflameReceiverLegacyMigrated:v1': '1',
        bagSettings: JSON.stringify({ moduleEnabled: true, allflameReceiverEnabled: true }),
        stashPickupSettings: JSON.stringify({ enabled: true }),
        chaosRecipeSettings: JSON.stringify({ enabled: true }),
        junfengHighlightSettings: JSON.stringify({ enabled: true }),
        bestiaryWithdrawSettings: JSON.stringify({ enabled: true, detectionMode: 'custom' }),
        faustusOverlaySettings: JSON.stringify({ enabled: true, detectionMode: 'default' })
      }
    })
    const calls = stubAllDetectionApis(t, electronApi)
    setActivePinia(createPinia())

    const interfaceStore = useInterfaceDetectionStore()
    const bagStore = useBagStore()
    const stashPickupStore = useStashPickupStore()
    const chaosStore = useChaosRecipeStore()
    const junfengStore = useJunfengStore()
    const bestiaryStore = useBestiaryStore()
    const faustusStore = useFaustusStore()

    // 1. 清空魔物园自定义模板（custom + enabled）-> 自动暂停魔物园
    const resBestiary = await clearInterfaceTemplateAndReconcile('bestiaryBookmarkTitle')
    assert.equal(resBestiary.cleared, true)
    assert.deepEqual(resBestiary.disabledModules, ['魔物园自动取件'])
    assert.equal(interfaceStore.templates.bestiaryBookmarkTitle, '')
    assert.equal(bestiaryStore.settings.enabled, false)
    assert.equal(calls.bestiaryRuntime.some(item => item.enabled === false), true)

    // 2. 清空浮士德自定义模板（default + enabled）-> 不误停浮士德悬浮按钮
    const resFaustusDefault = await clearInterfaceTemplateAndReconcile('faustusMerchantTitle')
    assert.equal(resFaustusDefault.cleared, true)
    assert.deepEqual(resFaustusDefault.disabledModules, [])
    assert.equal(faustusStore.overlaySettings.enabled, true)

    // 切到 custom 并配置后再次清空 -> 必须自动暂停浮士德悬浮按钮
    interfaceStore.applyTemplateCapture('faustusMerchantTitle', { path: 'f2.png', region })
    await faustusStore.setOverlayDetectionMode('custom')
    assert.equal(faustusStore.overlaySettings.enabled, true)
    const resFaustusCustom = await clearInterfaceTemplateAndReconcile('faustusMerchantTitle')
    assert.deepEqual(resFaustusCustom.disabledModules, ['浮士德悬浮按钮'])
    assert.equal(faustusStore.overlaySettings.enabled, false)

    // 3. 清空仓库标题模板 -> 自动停用背包安全入库、仓库取件、商店配方；永火与君锋镇保持启用
    const resStash = await clearInterfaceTemplateAndReconcile('stashTitle')
    assert.deepEqual(resStash.disabledModules, ['背包安全入库', '仓库自动取件', '商店配方'])
    assert.equal(bagStore.moduleEnabled, false)
    assert.equal(bagStore.allflameReceiverEnabled, true)
    assert.equal(stashPickupStore.settings.enabled, false)
    assert.equal(chaosStore.settings.enabled, false)
    assert.equal(junfengStore.settings.enabled, true)

    // 4. 清空背包标题模板 -> 同步停用永火接收舱与君锋镇
    const resInventory = await clearInterfaceTemplateAndReconcile('inventoryTitle')
    assert.deepEqual(resInventory.disabledModules, ['永火接收舱入库', '君锋镇取出高亮'])
    assert.equal(bagStore.allflameReceiverEnabled, false)
    assert.equal(junfengStore.settings.enabled, false)
    assert.ok(calls.bagStopDetection >= 1)

    // 5. 重置全部模板 -> 清空全部模板并保持干净状态
    const resAll = await resetInterfaceTemplatesAndReconcile()
    assert.equal(resAll.cleared, true)
    for (const type of INTERFACE_TEMPLATE_TYPES) {
      assert.equal(interfaceStore.templates[type], '')
    }
  }
})

test('P0-1 回归：自动化任务运行期间严格拦截清空/重置模板与切换识别模式且 0 破坏运行中任务', async (t) => {
  const server = await createViteTestServer(t)
  const { electronApi } = await server.ssrLoadModule('/src/api/electron.js')
  const { useInterfaceDetectionStore } = await server.ssrLoadModule('/src/stores/interfaceDetection.js')
  const { useBagStore } = await server.ssrLoadModule('/src/stores/bag.js')
  const { useStashPickupStore } = await server.ssrLoadModule('/src/stores/stashPickup.js')
  const { useJunfengStore } = await server.ssrLoadModule('/src/stores/junfeng.js')
  const { useBestiaryStore } = await server.ssrLoadModule('/src/stores/bestiary.js')
  const { useChaosRecipeStore } = await server.ssrLoadModule('/src/stores/chaosRecipe.js')
  const { useFaustusStore } = await server.ssrLoadModule('/src/domains/faustus/faustusStore.js')
  const {
    clearInterfaceTemplateAndReconcile,
    resetInterfaceTemplatesAndReconcile
  } = await server.ssrLoadModule('/src/utils/interfaceDetectionReconcile.js')

  const region = { left: 10, top: 10, right: 120, bottom: 60 }
  const initialData = () => ({
    interfaceDetectionSettings: JSON.stringify({
      templates: {
        stashTitle: 's.png',
        inventoryTitle: 'i.png',
        junfengRewardTitle: 'j.png',
        allflameReceiverTitle: 'a.png',
        bestiaryBookmarkTitle: 'b.png',
        faustusMerchantTitle: 'f.png',
        stashRegion: region,
        inventoryRegion: region,
        junfengRewardRegion: region,
        allflameReceiverRegion: region,
        bestiaryBookmarkRegion: region,
        faustusMerchantRegion: region
      },
      matchThreshold: 0.75
    }),
    'allflameReceiverLegacyMigrated:v1': '1',
    bagSettings: JSON.stringify({ moduleEnabled: true, allflameReceiverEnabled: true }),
    stashPickupSettings: JSON.stringify({ enabled: true }),
    chaosRecipeSettings: JSON.stringify({ enabled: true }),
    junfengHighlightSettings: JSON.stringify({ enabled: true }),
    bestiaryWithdrawSettings: JSON.stringify({ enabled: true, detectionMode: 'custom' }),
    faustusOverlaySettings: JSON.stringify({ enabled: true, detectionMode: 'custom' })
  })

  const scenarios = [
    {
      name: '背包安全入库运行中',
      templateType: 'stashTitle',
      expectedModule: '背包安全入库',
      activate: ({ bagStore }) => { bagStore.isStashing = true }
    },
    {
      name: '仓库自动取件运行中',
      templateType: 'stashTitle',
      expectedModule: '仓库自动取件',
      activate: ({ stashPickupStore }) => { stashPickupStore.state.status = 'running' }
    },
    {
      name: '商店配方运行中',
      templateType: 'inventoryTitle',
      expectedModule: '商店配方',
      activate: ({ chaosStore }) => { chaosStore.automation.status = 'running' }
    },
    {
      name: '商店配方暂停中',
      templateType: 'stashTitle',
      expectedModule: '商店配方',
      activate: ({ chaosStore }) => { chaosStore.automation.status = 'paused' }
    },
    {
      name: '君锋镇取件运行中',
      templateType: 'junfengRewardTitle',
      expectedModule: '君锋镇取出高亮',
      activate: ({ junfengStore }) => { junfengStore.state.status = 'running' }
    },
    {
      name: '魔物园取件运行中',
      templateType: 'bestiaryBookmarkTitle',
      expectedModule: '魔物园自动取件',
      activate: ({ bestiaryStore }) => { bestiaryStore.state.status = 'running' }
    },
    {
      name: '浮士德改价运行中',
      templateType: 'faustusMerchantTitle',
      expectedModule: '浮士德批量改价',
      activate: ({ faustusStore }) => { faustusStore.state.status = 'running' }
    }
  ]

  for (const scenario of scenarios) {
    const storage = withServerStorage(t, { serverId: 'cn', initial: initialData() })
    const calls = stubAllDetectionApis(t, electronApi)
    setActivePinia(createPinia())

    const stores = {
      interfaceStore: useInterfaceDetectionStore(),
      bagStore: useBagStore(),
      stashPickupStore: useStashPickupStore(),
      chaosStore: useChaosRecipeStore(),
      junfengStore: useJunfengStore(),
      bestiaryStore: useBestiaryStore(),
      faustusStore: useFaustusStore()
    }
    scenario.activate(stores)

    const beforeStored = storage.getItem('interfaceDetectionSettings')
    const singleRes = await clearInterfaceTemplateAndReconcile(scenario.templateType)
    assert.equal(singleRes.cleared, false, `${scenario.name}: 单条清空应被拦截`)
    assert.equal(singleRes.blocked, true, `${scenario.name}: blocked 应为 true`)
    assert.ok(singleRes.runningModules.includes(scenario.expectedModule), `${scenario.name}: 应指明运行中模块`)
    assert.match(singleRes.reason, /停止/, `${scenario.name}: 应给出清晰中文停止提示`)
    assert.equal(storage.getItem('interfaceDetectionSettings'), beforeStored, `${scenario.name}: 不得落盘修改模板`)

    const allRes = await resetInterfaceTemplatesAndReconcile()
    assert.equal(allRes.cleared, false, `${scenario.name}: 重置全部模板应被拦截`)
    assert.equal(allRes.blocked, true, `${scenario.name}: 重置全部模板 blocked 应为 true`)
    assert.ok(allRes.runningModules.includes(scenario.expectedModule))

    // 确认零破坏：未调用任何停止/更新 IPC
    assert.equal(calls.bagStopStash, 0, `${scenario.name}: 不得调用 stopStash`)
    assert.equal(calls.bagStopDetection, 0, `${scenario.name}: 不得调用 stopDetection`)
    assert.equal(calls.bagInterface.length, 0, `${scenario.name}: 不得推送 bagInterface`)
    assert.equal(calls.stashPickupRuntime.length, 0)
    assert.equal(calls.junfengRuntime.length, 0)
    assert.equal(calls.bestiaryRuntime.length, 0)
    assert.equal(calls.faustusRuntime.length, 0)
    assert.equal(calls.chaosRuntime.length, 0)
    assert.equal(calls.chaosDetection.length, 0)
  }

  // 模式切换运行中拦截（魔物园 & 浮士德）
  withServerStorage(t, { serverId: 'cn', initial: initialData() })
  stubAllDetectionApis(t, electronApi)
  setActivePinia(createPinia())
  const bestiaryStore = useBestiaryStore()
  const faustusStore = useFaustusStore()
  bestiaryStore.state.status = 'running'
  faustusStore.state.status = 'running'
  await assert.rejects(() => bestiaryStore.setDetectionMode('default'), /魔物园自动取件正在运行/)
  assert.equal(bestiaryStore.settings.detectionMode, 'custom')
  await assert.rejects(() => faustusStore.setOverlayDetectionMode('default'), /浮士德批量改价正在运行/)
  assert.equal(faustusStore.overlaySettings.detectionMode, 'custom')
})

test('P1-1 与 P2-4 回归：「重置全部模板」保留共享仓库网格校准与匹配阈值；异常降级持久化 disabled 状态', async (t) => {
  const server = await createViteTestServer(t)
  const { electronApi } = await server.ssrLoadModule('/src/api/electron.js')
  const { useInterfaceDetectionStore } = await server.ssrLoadModule('/src/stores/interfaceDetection.js')
  const { useStashPickupStore } = await server.ssrLoadModule('/src/stores/stashPickup.js')
  const { useJunfengStore } = await server.ssrLoadModule('/src/stores/junfeng.js')
  const { useBestiaryStore } = await server.ssrLoadModule('/src/stores/bestiary.js')
  const { useFaustusStore } = await server.ssrLoadModule('/src/domains/faustus/faustusStore.js')
  const {
    resetInterfaceTemplatesAndReconcile,
    reconcileModulesForClearedTemplates
  } = await server.ssrLoadModule('/src/utils/interfaceDetectionReconcile.js')

  const region = { left: 10, top: 10, right: 120, bottom: 60 }
  const rootGrid = { left: 33, top: 210, right: 1226, bottom: 1406, displayId: 'd1', scaleFactor: 1, capturedAt: '2026-12-26T00:00:00.000Z' }
  const folderGrid = { left: 35, top: 266, right: 1224, bottom: 1462, displayId: 'd1', scaleFactor: 1, capturedAt: '2026-12-26T00:00:00.000Z' }

  // P1-1: 默认 resetInterfaceTemplatesAndReconcile() 仅清空模板，保留 stashGridCalibration 与 matchThreshold
  withServerStorage(t, {
    serverId: 'cn',
    initial: {
      interfaceDetectionSettings: JSON.stringify({
        templates: {
          stashTitle: 's.png',
          inventoryTitle: 'i.png',
          junfengRewardTitle: 'j.png',
          stashRegion: region,
          inventoryRegion: region,
          junfengRewardRegion: region
        },
        matchThreshold: 0.75,
        stashGridCalibration: { root: rootGrid, folder: folderGrid }
      })
    }
  })
  const calls = stubAllDetectionApis(t, electronApi)
  setActivePinia(createPinia())
  const interfaceStore = useInterfaceDetectionStore()

  const res = await resetInterfaceTemplatesAndReconcile()
  assert.equal(res.cleared, true)
  for (const type of INTERFACE_TEMPLATE_TYPES) {
    assert.equal(interfaceStore.templates[type], '', `${type} 应已清空`)
  }
  assert.equal(interfaceStore.matchThreshold, 0.75, '重置全部模板必须保留原匹配阈值')
  assert.deepEqual(interfaceStore.stashGridCalibration.root, rootGrid, '重置全部模板必须保留文件夹外仓库网格校准')
  assert.deepEqual(interfaceStore.stashGridCalibration.folder, folderGrid, '重置全部模板必须保留文件夹内仓库网格校准')
  assert.equal(calls.chaosDetection.at(-1)?.calibrationChanged, false)

  // 系统级完整重置（includeCalibrationAndThreshold: true）才清空网格校准与阈值
  await resetInterfaceTemplatesAndReconcile({ includeCalibrationAndThreshold: true, skipRunningGuard: true })
  assert.equal(interfaceStore.matchThreshold, 0.8)
  assert.deepEqual(interfaceStore.stashGridCalibration, { root: null, folder: null })

  // P2-4: 异常降级分支必须同步持久化 enabled=false，重启后不复活
  withServerStorage(t, {
    serverId: 'cn',
    initial: {
      stashPickupSettings: JSON.stringify({ enabled: true }),
      junfengHighlightSettings: JSON.stringify({ enabled: true }),
      bestiaryWithdrawSettings: JSON.stringify({ enabled: true, detectionMode: 'custom' }),
      faustusOverlaySettings: JSON.stringify({ enabled: true, detectionMode: 'custom' })
    }
  })
  const originals = {
    stash: electronApi.stashPickup.updateRuntime,
    junfeng: electronApi.junfeng.updateRuntime,
    bestiary: electronApi.bestiary.updateRuntime,
    faustus: electronApi.faustus.updateRuntime
  }
  electronApi.stashPickup.updateRuntime = async () => { throw new Error('ipc down') }
  electronApi.junfeng.updateRuntime = async () => { throw new Error('ipc down') }
  electronApi.bestiary.updateRuntime = async () => { throw new Error('ipc down') }
  electronApi.faustus.updateRuntime = async () => { throw new Error('ipc down') }
  t.after(() => {
    electronApi.stashPickup.updateRuntime = originals.stash
    electronApi.junfeng.updateRuntime = originals.junfeng
    electronApi.bestiary.updateRuntime = originals.bestiary
    electronApi.faustus.updateRuntime = originals.faustus
  })

  setActivePinia(createPinia())
  useStashPickupStore()
  useJunfengStore()
  useBestiaryStore()
  useFaustusStore()

  await reconcileModulesForClearedTemplates(['stashTitle', 'junfengRewardTitle', 'bestiaryBookmarkTitle', 'faustusMerchantTitle'])

  // 重建 Pinia 模拟重启，确认全部持久化为 false
  setActivePinia(createPinia())
  assert.equal(useStashPickupStore().settings.enabled, false)
  assert.equal(useJunfengStore().settings.enabled, false)
  assert.equal(useBestiaryStore().settings.enabled, false)
  assert.equal(useFaustusStore().overlaySettings.enabled, false)
})

test('P1-2 回归：更新模板或匹配阈值后，商店配方控制条缓存同步更新并传入 automation.start', async () => {
  const overlaySource = readRepo('electron/modules/chaosRecipe/controlOverlay.js')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('const moduleDir = path.dirname(fileURLToPath(import.meta.url))', "const moduleDir = '.'")
    .replace('export class ChaosRecipeControlOverlay', 'class ChaosRecipeControlOverlay')
  class FakeWindow extends EventEmitter {
    constructor(bounds) {
      super()
      this.bounds = bounds
      this.destroyed = false
      this.visible = false
      this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {}, isLoadingMainFrame: () => false })
    }
    getBounds() { return { ...this.bounds } }
    setBounds(bounds) { this.bounds = bounds }
    isDestroyed() { return this.destroyed }
    setAlwaysOnTop() {}
    isVisible() { return this.visible }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadFile() {}
    destroy() { this.destroyed = true }
    close() { this.destroyed = true; this.emit('closed') }
  }
  const Control = vm.runInNewContext(`${overlaySource}\nChaosRecipeControlOverlay`, {
    ...chaosPosition,
    ...chaosLayout,
    ...chaosEngine,
    createLoadAwarePublisher,
    OverlayDragSession,
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle,
    installExternalLinkPolicy: () => {},
    normalizeAutomationTiming,
    formatJunfengButtonLabel,
    path,
    structuredClone,
    performance,
    console: { debug() {} },
    app: { isPackaged: false },
    process: { platform: 'win32', env: {} },
    BrowserWindow: FakeWindow,
    screen: { dipToScreenPoint: p => p, screenToDipPoint: p => p }
  })

  const control = new Control({ getMainWindow: () => null })
  const startedWith = []
  const service = {
    control,
    getAuthStatus: () => ({ authenticated: true }),
    createPlan: () => ({ kind: 'set', setCount: 1, recipeLabel: '混沌石', tabs: [] }),
    automation: {
      getStatus: () => ({ status: 'idle' }),
      start: async (_plan, options) => { startedWith.push(options); return { status: 'running' } }
    },
    overlay: { getState: () => ({ status: 'closed' }) }
  }
  control.attachService(service)
  control.setRuntime({
    enabled: true,
    templates: { stashTitle: 'old_stash.png', inventoryTitle: 'old_inv.png' },
    matchThreshold: 0.7
  })

  const handlers = new Map()
  const ipcCode = readRepo('electron/modules/ipc/chaosRecipe.js')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('export function registerChaosRecipeHandlers', 'function registerChaosRecipeHandlers')
  const register = vm.runInNewContext(`${ipcCode}\nregisterChaosRecipeHandlers`, {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
    CHAOS_ERROR_CODES: {},
    ChaosRecipeError: Error,
    serializeChaosError: err => ({ message: err?.message || String(err) }),
    resolveStashGridLayout: chaosLayout.resolveStashGridLayout,
    selectAllSingleRecipeItems: chaosEngine.selectAllSingleRecipeItems
  })
  register(service, {}, {
    interfaceDetection: {
      getState: () => ({ running: true }),
      updateConfig: () => ({ running: true })
    }
  })

  await handlers.get('interface-detection-update-config')({}, {
    templatesChanged: true,
    templates: { stashTitle: 'new_stash.png', inventoryTitle: 'new_inv.png' },
    matchThreshold: 0.9
  })

  assert.equal(control.runtime.templates.stashTitle, 'new_stash.png')
  assert.equal(control.runtime.templates.inventoryTitle, 'new_inv.png')
  assert.equal(control.runtime.matchThreshold, 0.9)

  await handlers.get('chaos-recipe-control-action')({})
  assert.equal(startedWith.length, 1)
  assert.equal(startedWith[0].templates.stashTitle, 'new_stash.png')
  assert.equal(startedWith[0].templates.inventoryTitle, 'new_inv.png')
  assert.equal(startedWith[0].matchThreshold, 0.9)
  control.cleanup()
})

test('P1-3 回归：sanctumStore.ensureSubscribed 支持 KeepAlive 下实时接收圣所标题更新且不误启模块', async (t) => {
  const server = await createViteTestServer(t)
  const { useSanctumStore } = await server.ssrLoadModule('/src/domains/sanctum/sanctumStore.js')

  let pushedListener = null
  let setModuleEnabledCalls = 0
  const prevWindow = globalThis.window
  globalThis.window = {
    electronAPI: {
      onSanctumState: (cb) => {
        pushedListener = cb
        return () => { pushedListener = null }
      },
      sanctum: {
        getState: async () => ({ success: true, data: { enabled: false, publicTitles: { templates: {}, issues: {} } } }),
        setModuleEnabled: async () => { setModuleEnabledCalls += 1; return { success: true, data: {} } }
      }
    }
  }
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })

  setActivePinia(createPinia())
  const sanctumStore = useSanctumStore()
  sanctumStore.ensureSubscribed()
  assert.equal(setModuleEnabledCalls, 0, 'ensureSubscribed 不应自动启用圣所模块')
  assert.ok(typeof pushedListener === 'function', '应已建立 sanctum:state 实时监听')

  // 模拟圣所校准页在后台更新 sanctum-map 公共标题后广播事件
  pushedListener({
    enabled: true,
    publicTitles: {
      templates: {
        'sanctum-map': { png: 'iVBORw0KGgoAAAANSUhEUg==', environment: { width: 1920, height: 1080, dpi: 96 } }
      },
      issues: {}
    }
  })
  assert.equal(sanctumStore.state.enabled, true)
  assert.ok(sanctumStore.state.publicTitles.templates['sanctum-map'], '设置页应实时同步最新圣所公共标题')

  // 模拟圣所清空该标题后广播事件
  pushedListener({
    enabled: true,
    publicTitles: { templates: {}, issues: {} }
  })
  assert.equal(sanctumStore.state.publicTitles.templates['sanctum-map'], undefined)
})

test('主进程 IPC 与 BagRuntimeController 完整透传全部 6 个模板且未运行态允许清空模板', async () => {
  const handlers = new Map()
  const code = readRepo('electron/modules/ipc/chaosRecipe.js')
    .replace(/^import [\s\S]*? from ['"][^'"]+['"]\r?\n/gm, '')
    .replace('export function registerChaosRecipeHandlers', 'function registerChaosRecipeHandlers')
  const register = vm.runInNewContext(`${code}\nregisterChaosRecipeHandlers`, {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
    CHAOS_ERROR_CODES: {},
    ChaosRecipeError: Error,
    serializeChaosError: err => ({ message: err?.message || String(err) }),
    resolveStashGridLayout: () => ({}),
    selectAllSingleRecipeItems: () => ({})
  })
  const received = []
  register({ control: { setCalibration() {} } }, {}, {
    interfaceDetection: {
      updateConfig: (payload) => { received.push(payload); return { running: false } }
    }
  })

  await handlers.get('interface-detection-update-config')({}, {
    templates: {
      stashTitle: 's.png',
      inventoryTitle: 'i.png',
      junfengRewardTitle: 'j.png',
      allflameReceiverTitle: 'a.png',
      bestiaryBookmarkTitle: 'b.png',
      faustusMerchantTitle: 'f.png',
      bestiaryBookmarkRegion: { left: 1, top: 2, right: 30, bottom: 40 },
      faustusMerchantRegion: { left: 5, top: 6, right: 50, bottom: 60 }
    },
    matchThreshold: 0.85
  })
  assert.equal(received.length, 1)
  assert.equal(received[0].templates.bestiary_bookmark_title, 'b.png')
  assert.equal(received[0].templates.faustus_merchant_title, 'f.png')
  assert.deepEqual(received[0].templates.bestiary_bookmark_region, { left: 1, top: 2, right: 30, bottom: 40 })
  assert.deepEqual(received[0].templates.faustus_merchant_region, { left: 5, top: 6, right: 50, bottom: 60 })

  const controller = new BagRuntimeController({ app: { isPackaged: false }, nativeImage: {}, screen: {} })
  controller.moduleRunning = false
  controller.latestConfig = {
    module_enabled: false,
    allflame_receiver_enabled: false,
    templates: { stash_title: 'old_stash.png', inventory_title: 'old_inv.png' },
    match_threshold: 0.8
  }
  const result = await controller.updateInterfaceConfig({
    templates: { stashTitle: '', inventoryTitle: '' },
    matchThreshold: 0.8
  })
  assert.equal(result.success, true)
  assert.equal(controller.latestConfig.templates.stash_title, '')
  assert.equal(controller.latestConfig.templates.inventory_title, '')
})

test('界面识别相关 Vue 组件均可正常通过 Vite 编译转换', async (t) => {
  const server = await createViteTestServer(t)
  const files = [
    '/src/components/configuration/TemplateCaptureConfigurationField.vue',
    '/src/components/configuration/ModuleInterfaceTemplatesCollapsible.vue',
    '/src/domains/settings/InterfaceDetectionSettings.vue',
    '/src/domains/bag/BagView.vue',
    '/src/domains/shop/ChaosRecipePanel.vue',
    '/src/domains/puzzle/AllflameReceiverTab.vue',
    '/src/domains/faustus/FaustusView.vue'
  ]
  for (const rel of files) {
    const transformed = await server.transformRequest(rel)
    assert.ok(transformed?.code, `${rel} Vite 编译应成功`)
  }
})
