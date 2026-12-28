import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getServer } from '../../../shared/serverMode.js'
import {
  buildCraftingRuntimeConfig,
  buildMapRollingRuntimeConfig
} from '../../../shared/craftingRuntimeConfig.js'
import { normalizeBatchRecoveryCheckpoint } from '../crafting/batchRecovery.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'
import { normalizeInventoryRegion } from '../../../shared/inventorySettings.js'

const TEMPLATE_FILES = Object.freeze({
  items: 'crafting_template.py',
  map: 'map_rolling_template.py'
})
const TEMPLATE_IDS = Object.freeze({
  items: 'crafting.items',
  map: 'crafting.maps'
})
const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const failure = message => Object.assign(new Error(message), { code: 'INVALID_SCRIPT_REQUEST' })

export function resolveBundledCraftingTemplatePath(mode) {
  const filename = TEMPLATE_FILES[mode]
  if (!filename) throw failure('无效的制作任务类型')
  const candidates = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, filename))
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'assets', 'scripts', filename))
  }
  candidates.push(path.resolve(moduleDir, '../../../src/assets/scripts', filename))
  const found = candidates.find(candidate => {
    try {
      return fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
  if (!found) throw failure(`内置制作模板不存在：${filename}`)
  return found
}

function validateAutoScanBatchConfig(batchConfig) {
  if (!record(batchConfig) || batchConfig.mode !== 'auto-scan') return null
  const categoryIds = [...new Set((Array.isArray(batchConfig.categoryIds) ? batchConfig.categoryIds : []).map(String).filter(Boolean))]
  if (!categoryIds.length) throw failure('自动扫包批量制作至少需要选择一个物品类别')
  const inventory = batchConfig.inventory
  const validGrid = [inventory?.startPos?.x, inventory?.startPos?.y, inventory?.slotSize?.w, inventory?.slotSize?.h]
    .every(value => Number.isFinite(Number(value)) && Number(value) > 0)
  if (!validGrid) throw failure('自动扫包批量制作需要完整的背包网格配置')
  const region = normalizeInventoryRegion(inventory?.region)
  return {
    enabled: true,
    mode: 'auto-scan',
    batchId: String(batchConfig.batchId || `auto-${Date.now()}`),
    categoryIds,
    inventory: {
      startPos: { x: Math.round(Number(inventory.startPos.x)), y: Math.round(Number(inventory.startPos.y)) },
      slotSize: { w: Math.round(Number(inventory.slotSize.w)), h: Math.round(Number(inventory.slotSize.h)) },
      ...(region ? { region } : {})
    },
    itemFootprints: itemFootprintRegistry.snapshot()
  }
}

// Complete validation and structured config construction before the caller stops any existing task.
// Renderer script text, paths, language and communication files are never trusted.
export function prepareTrustedScriptRequest({ event, config, mainWindow, overlayWindow = null, filePaths, server = getServer(), localizationSnapshot = null, pythonRules = null, expandMapAffixTerm = null, adaptiveProfile = null, environmentKey = 'default', gameClientRect = null }) {
  const authorized = [mainWindow, overlayWindow].some(window =>
    window && !window.isDestroyed() && window.webContents && !window.webContents.isDestroyed?.() && event?.sender === window.webContents)
  if (!authorized) {
    throw failure('仅主窗口或制作浮窗可启动制作或地图任务')
  }
  if (!record(config) || !['items', 'map'].includes(config.mode)) throw failure('无效的制作任务类型')
  if (!record(config.generationConfig) || !record(config.preset)) throw failure('缺少可信脚本生成参数，请重载助手后重试')
  if (config.mode === 'map' && !record(config.preset.map)) throw failure('缺少地图制作预设')
  if (config.mode === 'items' && config.craftingKind != null && !['general', 'essence', 'harvest'].includes(config.craftingKind)) throw failure('无效的物品制作类型')
  const selectedServer = getServer(server.id)
  const craftingKind = config.mode === 'items' ? config.craftingKind || 'general' : null
  const preset = structuredClone(config.preset)
  preset.localizationRevision = selectedServer.id === 'international' ? localizationSnapshot?.revision || '' : ''
  if (config.mode === 'map' && (preset.map.targetKind === 'chart' || preset.map.activeKind === 'chart')) {
    throw failure('S30 海图制作已下线，请选择异界地图或契约蓝图')
  }
  const generationConfig = {
    ...structuredClone(config.generationConfig),
    filePaths: { ...filePaths },
    serverId: selectedServer.id,
    language: selectedServer.language,
    localizationSnapshot: selectedServer.id === 'international' ? localizationSnapshot : null,
    pythonRules: pythonRules || localizationSnapshot?.pythonRules || null,
    expandMapAffixTerm: typeof expandMapAffixTerm === 'function' ? expandMapAffixTerm : null,
    adaptiveProfile: adaptiveProfile && typeof adaptiveProfile === 'object' ? adaptiveProfile : null,
    environmentKey: String(environmentKey || 'default'),
    gameClientRect: gameClientRect && typeof gameClientRect === 'object' ? gameClientRect : null,
    preset,
    craftingKind: craftingKind || 'general',
    ...(config.mode === 'map' ? { mapConfig: preset.map } : {})
  }
  const autoScanBatch = config.mode === 'items' && generationConfig.batchConfig?.mode === 'auto-scan'
    ? validateAutoScanBatchConfig(generationConfig.batchConfig)
    : null
  if (autoScanBatch) {
    generationConfig.batchConfig = autoScanBatch
  } else {
    const hasBatch = generationConfig.batchConfig != null
    const hasCheckpoint = config.batchRecoveryContext != null
    if (hasBatch !== hasCheckpoint) throw failure('批量生成目标与恢复检查点必须同时提供')
    if (hasCheckpoint) {
      const checkpoint = normalizeBatchRecoveryCheckpoint({
        ...config.batchRecoveryContext,
        usageSessionId: config.usageSessionId,
        completedIds: config.batchRecoveryContext.completedIds || [],
        skippedIds: config.batchRecoveryContext.skippedIds || [],
        currentItemId: '',
        recoverable: false
      })
      if (config.mode !== 'items' || !checkpoint.valid || JSON.stringify(config.batchRecoveryContext) !== JSON.stringify(generationConfig.batchConfig)) {
        throw failure(checkpoint.error || '批量恢复检查点与生成目标不一致')
      }
    }
  }
  const templateId = TEMPLATE_IDS[config.mode]
  const templatePath = resolveBundledCraftingTemplatePath(config.mode)
  const runtimeConfig = config.mode === 'items'
    ? buildCraftingRuntimeConfig(generationConfig)
    : buildMapRollingRuntimeConfig(generationConfig)
  const configFileName = `${config.mode === 'items' ? 'crafting' : 'map_rolling'}_runtime_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`
  return {
    mode: config.mode,
    craftingKind,
    preset,
    generationConfig,
    runtimeConfig,
    templateId,
    templatePath,
    configPath: path.join(filePaths.tempDir, configFileName),
    requireStashTabOcr: Boolean(generationConfig.stashTabSelection?.enabled)
  }
}
