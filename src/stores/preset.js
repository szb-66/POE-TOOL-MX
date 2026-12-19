import { serverStorage as localStorage } from '../../shared/serverStorage.js'
/**
 * Purpose: 预设管理 Store，负责物品和地图预设的存储、加载和保存
 * Inputs: 通过函数调用传入预设数据
 * Outputs: 预设对象、操作结果
 * Preconditions: localStorage 可用
 * Edge cases: localStorage 不可用时静默失败；预设不存在时返回默认预设
 * Errors: 保存失败时静默处理，不抛出异常
 */

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  cleanMigratedHeistConfig,
  createDefaultHeistConfig,
  cleanMigratedChartConfig,
  cleanMigratedMapConfig,
  createDefaultChartConfig,
  createDefaultMapConfig,
  restoreMapProfileAffixesForServer
} from '../utils/mapPresetMigration.js'
import { getActiveServerContext } from '../utils/serverContext.js'
import { getCurrentLocalizationStatus } from '../utils/gameLanguageState.js'
import { resolveEffectiveGameLanguage } from '../../shared/gameLanguage.js'
import {
  createDefaultItemPreset,
  normalizeItemPreset
} from '../utils/itemPreset.js'
import {
  createDefaultSpecializedPreset,
  normalizeCraftingInitialChecks,
  normalizeItemCraftingKind,
  normalizeSpecializedPreset
} from '../utils/specializedCraftingPreset.js'
import {
  createBuiltinItemPresets,
  createBuiltinMapPresets,
  mergeMissingBuiltinPresets
} from '../utils/builtinCommunityPresets.js'

let specializedPresetIdSequence = 0

export const usePresetStore = defineStore('preset', () => {
  // 物品预设
  const itemPresets = ref([createDefaultItemPreset()])
  const essencePresets = ref([createDefaultSpecializedPreset('essence')])
  const harvestPresets = ref([createDefaultSpecializedPreset('harvest')])

  // 地图预设
  const mapPresets = ref([
    {
      id: 'default',
      name: '默认预设',
      map: createDefaultMapConfig()
    }
  ])

  // 航海海图预设与异界地图预设完全独立
  const chartPresets = ref([
    {
      id: 'default',
      name: '默认预设',
      chart: createDefaultChartConfig()
    }
  ])

  const heistPresets = ref([
    {
      id: 'default',
      name: '默认预设',
      heist: createDefaultHeistConfig()
    }
  ])

  const currentItemPresetId = ref('default')
  const currentEssencePresetId = ref('default')
  const currentHarvestPresetId = ref('default')
  const itemCraftingKind = ref('general')
  const craftingInitialChecks = ref(normalizeCraftingInitialChecks())
  const currentMapPresetId = ref('default')
  const currentChartPresetId = ref('default')
  const currentHeistPresetId = ref('default')
  const mapRollingKind = ref('atlas')

  const currentItemPreset = computed(() => {
    return itemPresets.value.find(p => p.id === currentItemPresetId.value) || itemPresets.value[0]
  })
  const currentEssencePreset = computed(() => essencePresets.value.find(p => p.id === currentEssencePresetId.value) || essencePresets.value[0])
  const currentHarvestPreset = computed(() => harvestPresets.value.find(p => p.id === currentHarvestPresetId.value) || harvestPresets.value[0])

  const currentMapPreset = computed(() => {
    return mapPresets.value.find(p => p.id === currentMapPresetId.value) || mapPresets.value[0]
  })

  const currentChartPreset = computed(() => {
    return chartPresets.value.find(p => p.id === currentChartPresetId.value) || chartPresets.value[0]
  })

  const currentHeistPreset = computed(() => {
    return heistPresets.value.find(p => p.id === currentHeistPresetId.value) || heistPresets.value[0]
  })

  // 统一的 currentPreset 访问器 (为了保持部分向后兼容性或根据上下文切换)
  // 但最好在视图层明确使用 currentItemPreset 或 currentMapPreset
  
  function addItemPreset(name) {
    const newPreset = {
      ...createDefaultItemPreset('', ''),
      id: `preset_${Date.now()}`,
      name: name || `预设${itemPresets.value.length}`
    }
    itemPresets.value.push(newPreset)
    currentItemPresetId.value = newPreset.id
    savePresets('item')
    return newPreset
  }

  function addSpecializedPreset(kind, name) {
    const collection = kind === 'essence' ? essencePresets : harvestPresets
    const currentId = kind === 'essence' ? currentEssencePresetId : currentHarvestPresetId
    const newPreset = createDefaultSpecializedPreset(
      kind,
      `${kind}_preset_${Date.now()}_${++specializedPresetIdSequence}`,
      name || `预设${collection.value.length}`
    )
    collection.value.push(newPreset)
    currentId.value = newPreset.id
    savePresets(kind === 'essence' ? 'essence' : 'harvest')
    return newPreset
  }

  const addEssencePreset = name => addSpecializedPreset('essence', name)
  const addHarvestPreset = name => addSpecializedPreset('harvest', name)

  function addMapPreset(name) {
    const newPreset = {
      id: `map_preset_${Date.now()}`,
      name: name || `预设${mapPresets.value.length}`,
      map: createDefaultMapConfig()
    }
    mapPresets.value.push(newPreset)
    currentMapPresetId.value = newPreset.id
    savePresets('map')
    return newPreset
  }

  function addChartPreset(name) {
    const newPreset = {
      id: `chart_preset_${Date.now()}`,
      name: name || `预设${chartPresets.value.length}`,
      chart: createDefaultChartConfig()
    }
    chartPresets.value.push(newPreset)
    currentChartPresetId.value = newPreset.id
    savePresets('chart')
    return newPreset
  }

  function addHeistPreset(name) {
    const newPreset = {
      id: `heist_preset_${Date.now()}`,
      name: name || `预设${heistPresets.value.length}`,
      heist: createDefaultHeistConfig()
    }
    heistPresets.value.push(newPreset)
    currentHeistPresetId.value = newPreset.id
    savePresets('heist')
    return newPreset
  }

  function deleteItemPreset(id) {
    if (id === 'default') return false
    const index = itemPresets.value.findIndex(p => p.id === id)
    if (index > -1) {
      itemPresets.value.splice(index, 1)
      if (currentItemPresetId.value === id) {
        currentItemPresetId.value = 'default'
      }
      savePresets('item')
      return true
    }
    return false
  }

  function deleteSpecializedPreset(kind, id) {
    if (id === 'default') return false
    const collection = kind === 'essence' ? essencePresets : harvestPresets
    const currentId = kind === 'essence' ? currentEssencePresetId : currentHarvestPresetId
    const index = collection.value.findIndex(preset => preset.id === id)
    if (index < 0) return false
    collection.value.splice(index, 1)
    if (currentId.value === id) currentId.value = 'default'
    savePresets(kind === 'essence' ? 'essence' : 'harvest')
    return true
  }

  const deleteEssencePreset = id => deleteSpecializedPreset('essence', id)
  const deleteHarvestPreset = id => deleteSpecializedPreset('harvest', id)

  function deleteMapPreset(id) {
    if (id === 'default') return false
    const index = mapPresets.value.findIndex(p => p.id === id)
    if (index > -1) {
      mapPresets.value.splice(index, 1)
      if (currentMapPresetId.value === id) {
        currentMapPresetId.value = 'default'
      }
      savePresets('map')
      return true
    }
    return false
  }

  function deleteChartPreset(id) {
    if (id === 'default') return false
    const index = chartPresets.value.findIndex(p => p.id === id)
    if (index > -1) {
      chartPresets.value.splice(index, 1)
      if (currentChartPresetId.value === id) currentChartPresetId.value = 'default'
      savePresets('chart')
      return true
    }
    return false
  }

  function deleteHeistPreset(id) {
    if (id === 'default') return false
    const index = heistPresets.value.findIndex(p => p.id === id)
    if (index > -1) {
      heistPresets.value.splice(index, 1)
      if (currentHeistPresetId.value === id) currentHeistPresetId.value = 'default'
      savePresets('heist')
      return true
    }
    return false
  }

  function switchItemPreset(id) {
    const preset = itemPresets.value.find(p => p.id === id)
    if (preset) {
      currentItemPresetId.value = id
      savePresets('item')
      return true
    }
    return false
  }

  function switchSpecializedPreset(kind, id) {
    const collection = kind === 'essence' ? essencePresets : harvestPresets
    const currentId = kind === 'essence' ? currentEssencePresetId : currentHarvestPresetId
    if (!collection.value.some(preset => preset.id === id)) return false
    currentId.value = id
    savePresets(kind === 'essence' ? 'essence' : 'harvest')
    return true
  }

  const switchEssencePreset = id => switchSpecializedPreset('essence', id)
  const switchHarvestPreset = id => switchSpecializedPreset('harvest', id)

  function setItemCraftingKind(kind) {
    itemCraftingKind.value = normalizeItemCraftingKind(kind)
    savePresets('craftingMeta')
  }

  function updateCraftingInitialCheck(kind, value) {
    const normalizedKind = normalizeItemCraftingKind(kind)
    craftingInitialChecks.value = { ...craftingInitialChecks.value, [normalizedKind]: Boolean(value) }
    savePresets('craftingMeta')
  }

  function switchMapPreset(id) {
    const preset = mapPresets.value.find(p => p.id === id)
    if (preset) {
      currentMapPresetId.value = id
      savePresets('map')
      return true
    }
    return false
  }

  function switchChartPreset(id) {
    const preset = chartPresets.value.find(p => p.id === id)
    if (preset) {
      currentChartPresetId.value = id
      savePresets('chart')
      return true
    }
    return false
  }

  function switchHeistPreset(id) {
    const preset = heistPresets.value.find(p => p.id === id)
    if (preset) {
      currentHeistPresetId.value = id
      savePresets('heist')
      return true
    }
    return false
  }

  function setMapRollingKind(kind) {
    mapRollingKind.value = kind === 'heist' ? 'heist' : 'atlas'
    savePresets('mapRollingKind')
  }

  function updateCurrentItemPreset(data) {
    const preset = currentItemPreset.value
    if (preset) {
      const next = { ...preset, ...data }
      if (data.moduleEldritch?.enabled) {
        next.moduleTwo = { ...next.moduleTwo, enabled: false }
        next.moduleThree = { ...next.moduleThree, enabled: false }
      } else if (data.moduleTwo?.enabled || data.moduleThree?.enabled) {
        next.moduleEldritch = { ...next.moduleEldritch, enabled: false }
      }
      Object.assign(preset, normalizeItemPreset(next))
      savePresets('item')
    }
  }

  function updateCurrentSpecializedPreset(kind, data) {
    const preset = kind === 'essence' ? currentEssencePreset.value : currentHarvestPreset.value
    if (!preset) return
    Object.assign(preset, normalizeSpecializedPreset(kind, { ...preset, ...data }))
    savePresets(kind === 'essence' ? 'essence' : 'harvest')
  }

  const updateCurrentEssencePreset = data => updateCurrentSpecializedPreset('essence', data)
  const updateCurrentHarvestPreset = data => updateCurrentSpecializedPreset('harvest', data)

  function resolveBuiltinPresetLanguage() {
    const activeServer = getActiveServerContext()
    if (activeServer.id === 'cn') return 'zh-CN'
    const lang = resolveEffectiveGameLanguage({
      serverId: activeServer.id,
      localizationStatus: getCurrentLocalizationStatus()
    })
    return lang === 'zh-CN' ? 'zh-CN' : 'en'
  }

  function updateCurrentMapPreset(data) {
    const preset = currentMapPreset.value
    if (preset) {
      const activeServerId = getActiveServerContext().id
      const nextData = data?.map && activeServerId === 'cn'
        ? { ...data, map: restoreMapProfileAffixesForServer(data.map, 'atlas', activeServerId).profile }
        : data
      Object.assign(preset, nextData)
      savePresets('map')
    }
  }

  function updateCurrentChartPreset(data) {
    const preset = currentChartPreset.value
    if (preset) {
      Object.assign(preset, data)
      savePresets('chart')
    }
  }

  function updateCurrentHeistPreset(data) {
    const preset = currentHeistPreset.value
    if (preset) {
      const activeServerId = getActiveServerContext().id
      const nextData = data?.heist && activeServerId === 'cn'
        ? { ...data, heist: restoreMapProfileAffixesForServer(data.heist, 'heist', activeServerId).profile }
        : data
      Object.assign(preset, nextData)
      savePresets('heist')
    }
  }

  function importBuiltinPresets(type) {
    const builtinLanguage = resolveBuiltinPresetLanguage()
    const activeServerId = getActiveServerContext().id
    if (type === 'item') {
      const merged = mergeMissingBuiltinPresets(itemPresets.value, createBuiltinItemPresets(builtinLanguage))
      if (merged.addedCount > 0) {
        itemPresets.value = merged.presets.map(normalizeItemPreset)
        savePresets('item')
      }
      return merged
    }
    if (type === 'map') {
      const merged = mergeMissingBuiltinPresets(mapPresets.value, createBuiltinMapPresets(builtinLanguage))
      if (merged.addedCount > 0) {
        mapPresets.value = merged.presets.map(preset => ({
          ...preset,
          map: restoreMapProfileAffixesForServer(
            cleanMigratedMapConfig(preset?.map || {}),
            'atlas',
            activeServerId
          ).profile
        }))
        savePresets('map')
      }
      return merged
    }
    return { presets: [], added: [], addedCount: 0 }
  }

  const DOMAIN_WRITERS = {
    item: () => {
      safeWriteItem('itemPresets', JSON.stringify(itemPresets.value))
      safeWriteItem('currentItemPresetId', currentItemPresetId.value)
    },
    essence: () => {
      safeWriteItem('essencePresets', JSON.stringify(essencePresets.value))
      safeWriteItem('currentEssencePresetId', currentEssencePresetId.value)
    },
    harvest: () => {
      safeWriteItem('harvestPresets', JSON.stringify(harvestPresets.value))
      safeWriteItem('currentHarvestPresetId', currentHarvestPresetId.value)
    },
    craftingMeta: () => {
      safeWriteItem('itemCraftingKind', itemCraftingKind.value)
      safeWriteItem('craftingInitialChecks', JSON.stringify(craftingInitialChecks.value))
    },
    map: () => {
      safeWriteItem('mapPresets', JSON.stringify(mapPresets.value))
      safeWriteItem('currentMapPresetId', currentMapPresetId.value)
    },
    chart: () => {
      safeWriteItem('chartPresets', JSON.stringify(chartPresets.value))
      safeWriteItem('currentChartPresetId', currentChartPresetId.value)
    },
    heist: () => {
      safeWriteItem('heistPresets', JSON.stringify(heistPresets.value))
      safeWriteItem('currentHeistPresetId', currentHeistPresetId.value)
    },
    mapRollingKind: () => {
      safeWriteItem('mapRollingKind', mapRollingKind.value)
    }
  }

  function safeWriteItem(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch (error) {
      console.warn(`[preset] 保存存储键 "${key}" 失败:`, error)
    }
  }

  function safeReadRaw(key) {
    try {
      return localStorage.getItem(key)
    } catch (error) {
      console.warn(`[preset] 读取存储键 "${key}" 失败:`, error)
      return null
    }
  }

  function safeReadJson(key, { expectArray = false } = {}) {
    const raw = safeReadRaw(key)
    if (raw == null || raw === '') return { present: false, ok: false, value: null }
    try {
      const parsed = JSON.parse(raw)
      if (expectArray && !Array.isArray(parsed)) {
        console.warn(`[preset] 存储键 "${key}" 期望数组，已降级为默认值`)
        return { present: true, ok: false, value: null }
      }
      if (!expectArray && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
        console.warn(`[preset] 存储键 "${key}" 期望对象，已降级为默认值`)
        return { present: true, ok: false, value: null }
      }
      return { present: true, ok: true, value: parsed }
    } catch (error) {
      console.warn(`[preset] 解析存储键 "${key}" 失败，已降级为默认值:`, error)
      return { present: true, ok: false, value: null }
    }
  }

  function savePresets(domains = null) {
    const targets = domains == null
      ? Object.keys(DOMAIN_WRITERS)
      : (Array.isArray(domains) ? domains : [domains])
    for (const domain of targets) {
      DOMAIN_WRITERS[domain]?.()
    }
  }

  function loadPresets() {
    const migratedDomains = new Set()
    const activeServerId = getActiveServerContext().id
    const builtinLanguage = resolveBuiltinPresetLanguage()

    const savedItemPresets = safeReadJson('itemPresets', { expectArray: true })
    const savedCurrentItemId = safeReadRaw('currentItemPresetId')
    const oldPresets = savedItemPresets.present ? { present: false, ok: false, value: null } : safeReadJson('presets', { expectArray: true })
    const oldCurrentId = savedItemPresets.present ? null : safeReadRaw('currentPresetId')

    if (savedItemPresets.ok) {
      itemPresets.value = savedItemPresets.value
    } else if (!savedItemPresets.present && oldPresets.ok) {
      const loaded = oldPresets.value.map(preset => {
        const copy = preset && typeof preset === 'object' ? { ...preset } : {}
        delete copy.map
        delete copy.moduleOne
        delete copy.shortcuts
        return copy
      })
      itemPresets.value = loaded
      migratedDomains.add('item')
    } else {
      itemPresets.value = [createDefaultItemPreset(), ...createBuiltinItemPresets(builtinLanguage)]
    }

    if (savedCurrentItemId) {
      currentItemPresetId.value = savedCurrentItemId
    } else if (oldCurrentId && itemPresets.value.find(p => p?.id === oldCurrentId)) {
      currentItemPresetId.value = oldCurrentId
    }

    const legacyCurrentPreset = itemPresets.value.find(preset => preset?.id === currentItemPresetId.value) || itemPresets.value[0]
    const legacyInitialCheck = typeof legacyCurrentPreset?.checkInitialItem === 'boolean'
      ? legacyCurrentPreset.checkInitialItem
      : legacyCurrentPreset?.moduleTwo?.checkInitialAffixes !== false
    const savedInitialChecks = safeReadJson('craftingInitialChecks')
    craftingInitialChecks.value = normalizeCraftingInitialChecks(
      savedInitialChecks.ok ? savedInitialChecks.value : {},
      legacyInitialCheck
    )
    if (!savedInitialChecks.present && savedItemPresets.ok && (
      typeof legacyCurrentPreset?.checkInitialItem === 'boolean' ||
      typeof legacyCurrentPreset?.moduleTwo?.checkInitialAffixes === 'boolean'
    )) {
      migratedDomains.add('craftingMeta')
    }

    itemPresets.value = itemPresets.value.map(normalizeItemPreset)
    if (!itemPresets.value.length) itemPresets.value = [createDefaultItemPreset()]
    if (!itemPresets.value.some(preset => preset.id === currentItemPresetId.value)) currentItemPresetId.value = itemPresets.value[0].id

    const savedEssencePresets = safeReadJson('essencePresets', { expectArray: true })
    const savedCurrentEssenceId = safeReadRaw('currentEssencePresetId')
    essencePresets.value = savedEssencePresets.ok
      ? savedEssencePresets.value.map(preset => normalizeSpecializedPreset('essence', preset))
      : [createDefaultSpecializedPreset('essence')]
    if (!essencePresets.value.length) essencePresets.value = [createDefaultSpecializedPreset('essence')]
    currentEssencePresetId.value = essencePresets.value.some(preset => preset.id === savedCurrentEssenceId)
      ? savedCurrentEssenceId
      : essencePresets.value[0].id

    const savedHarvestPresets = safeReadJson('harvestPresets', { expectArray: true })
    const savedCurrentHarvestId = safeReadRaw('currentHarvestPresetId')
    harvestPresets.value = savedHarvestPresets.ok
      ? savedHarvestPresets.value.map(preset => normalizeSpecializedPreset('harvest', preset))
      : [createDefaultSpecializedPreset('harvest')]
    if (!harvestPresets.value.length) harvestPresets.value = [createDefaultSpecializedPreset('harvest')]
    currentHarvestPresetId.value = harvestPresets.value.some(preset => preset.id === savedCurrentHarvestId)
      ? savedCurrentHarvestId
      : harvestPresets.value[0].id

    const savedItemCraftingKind = safeReadRaw('itemCraftingKind')
    itemCraftingKind.value = normalizeItemCraftingKind(savedItemCraftingKind)

    const savedMapPresets = safeReadJson('mapPresets', { expectArray: true })
    const savedCurrentMapId = safeReadRaw('currentMapPresetId')
    let loadedMapPresets = null
    let mapAffixesRestored = false
    if (savedMapPresets.ok) {
      loadedMapPresets = savedMapPresets.value
      mapPresets.value = loadedMapPresets.map(preset => {
        const rawMap = preset?.map ? { ...preset.map } : {}
        if (rawMap.chisel) delete rawMap.chisel
        if (rawMap.binding) delete rawMap.binding
        // 国服恒定还原跨服共享或存量污染的已知英文地图词缀为标准简体中文；国际服保留用户实际保存的中/英文原文。
        const cleaned = cleanMigratedMapConfig(rawMap)
        const restored = restoreMapProfileAffixesForServer(cleaned, 'atlas', activeServerId)
        if (restored.changed) mapAffixesRestored = true
        return { ...preset, map: restored.profile }
      })
      if (mapAffixesRestored || loadedMapPresets.some(preset => preset?.map?.chart || preset?.map?.activeKind)) {
        migratedDomains.add('map')
      }
    } else {
      mapPresets.value = [
        { id: 'default', name: '默认预设', map: createDefaultMapConfig() },
        ...createBuiltinMapPresets(builtinLanguage)
      ]
    }
    if (!mapPresets.value.length) {
      mapPresets.value = [{ id: 'default', name: '默认预设', map: createDefaultMapConfig() }]
    }
    if (savedCurrentMapId && mapPresets.value.some(preset => preset.id === savedCurrentMapId)) {
      currentMapPresetId.value = savedCurrentMapId
    } else {
      currentMapPresetId.value = mapPresets.value[0].id
    }

    const savedChartPresets = safeReadJson('chartPresets', { expectArray: true })
    const savedCurrentChartId = safeReadRaw('currentChartPresetId')
    if (savedChartPresets.ok) {
      chartPresets.value = savedChartPresets.value.map(preset => ({
        ...preset,
        chart: cleanMigratedChartConfig(preset?.chart || {})
      }))
    } else if (!savedChartPresets.present && loadedMapPresets?.some(preset => preset?.map?.chart)) {
      chartPresets.value = loadedMapPresets.map(preset => ({
        id: preset.id,
        name: preset.name,
        chart: cleanMigratedChartConfig(preset.map?.chart || {}, preset.map?.grid || {})
      }))
      migratedDomains.add('chart')
    } else {
      chartPresets.value = [{ id: 'default', name: '默认预设', chart: createDefaultChartConfig() }]
    }
    if (!chartPresets.value.length) {
      chartPresets.value = [{ id: 'default', name: '默认预设', chart: createDefaultChartConfig() }]
    }
    if (savedCurrentChartId && chartPresets.value.some(preset => preset.id === savedCurrentChartId)) {
      currentChartPresetId.value = savedCurrentChartId
    } else if (!savedChartPresets.present && chartPresets.value.some(preset => preset.id === currentMapPresetId.value)) {
      currentChartPresetId.value = currentMapPresetId.value
    } else {
      currentChartPresetId.value = chartPresets.value[0].id
    }

    const savedHeist = safeReadJson('heistPresets', { expectArray: true })
    const loadedHeist = savedHeist.ok ? savedHeist.value : []
    let heistAffixesRestored = false
    heistPresets.value = loadedHeist.map(p => {
      const cleaned = cleanMigratedHeistConfig(p?.heist)
      const restored = restoreMapProfileAffixesForServer(cleaned, 'heist', activeServerId)
      if (restored.changed) heistAffixesRestored = true
      return {
        ...p,
        heist: restored.profile
      }
    })
    if (!heistPresets.value.some(p => p.id === 'default')) {
      heistPresets.value.unshift({ id: 'default', name: '默认预设', heist: createDefaultHeistConfig() })
    }
    const savedHeistId = safeReadRaw('currentHeistPresetId')
    currentHeistPresetId.value = heistPresets.value.some(p => p.id === savedHeistId) ? savedHeistId : 'default'
    const heistMigrated = savedHeist.ok && (
      heistAffixesRestored
      || loadedHeist.some(p => Number(p?.heist?.match?.affixRulesVersion || 1) < 2)
    )
    if (heistMigrated) migratedDomains.add('heist')

    // 航海海图制作已迁入“过期赛季”独立管理；地图制作页仅保留异界地图与契约蓝图，旧 chart 状态自动回退为 atlas。
    const savedMapRollingKind = safeReadRaw('mapRollingKind')
    mapRollingKind.value = savedMapRollingKind === 'heist' ? 'heist' : 'atlas'
    if (savedMapRollingKind === 'chart') migratedDomains.add('mapRollingKind')

    if (migratedDomains.size > 0) {
      savePresets([...migratedDomains])
    }
  }

  // 初始化时加载
  loadPresets()

  return {
    itemPresets,
    essencePresets,
    harvestPresets,
    mapPresets,
    chartPresets,
    heistPresets,
    currentItemPresetId,
    currentEssencePresetId,
    currentHarvestPresetId,
    itemCraftingKind,
    craftingInitialChecks,
    currentMapPresetId,
    currentChartPresetId,
    currentHeistPresetId,
    mapRollingKind,
    currentItemPreset,
    currentEssencePreset,
    currentHarvestPreset,
    currentMapPreset,
    currentChartPreset,
    currentHeistPreset,
    // 兼容旧代码的别名，逐步替换
    presets: itemPresets,
    currentPresetId: currentItemPresetId,
    currentPreset: currentItemPreset,
    addPreset: addItemPreset,
    deletePreset: deleteItemPreset,
    switchPreset: switchItemPreset,
    updateCurrentPreset: updateCurrentItemPreset,
    
    // 新方法
    addItemPreset,
    addEssencePreset,
    addHarvestPreset,
    addMapPreset,
    addChartPreset,
    addHeistPreset,
    deleteItemPreset,
    deleteEssencePreset,
    deleteHarvestPreset,
    deleteMapPreset,
    deleteChartPreset,
    deleteHeistPreset,
    switchItemPreset,
    switchEssencePreset,
    switchHarvestPreset,
    setItemCraftingKind,
    updateCraftingInitialCheck,
    switchMapPreset,
    switchChartPreset,
    switchHeistPreset,
    setMapRollingKind,
    updateCurrentItemPreset,
    updateCurrentEssencePreset,
    updateCurrentHarvestPreset,
    updateCurrentMapPreset,
    updateCurrentChartPreset,
    updateCurrentHeistPreset,
    importBuiltinPresets,
    savePresets,
    loadPresets
  }
})
