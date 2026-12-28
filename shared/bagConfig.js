import { normalizeAutomationTiming } from './operationDelay.js'
import { INVENTORY_LAYOUT, normalizeEmptySlotThreshold, normalizeInventoryRegion } from './inventorySettings.js'

export { INVENTORY_LAYOUT }

export const BAG_BLACKLIST_FIELDS = Object.freeze(['name', 'baseName', 'category'])
export const BAG_BLACKLIST_MATCH_MODES = Object.freeze(['contains', 'exact'])
export const BAG_SPEED_MODES = Object.freeze(['adaptive', 'fixed'])

export const BAG_SPEED_MODE_LABELS = Object.freeze({
  adaptive: '自适应极限',
  fixed: '固定时序'
})

export function normalizeBagSpeedMode(value) {
  return value === 'fixed' ? 'fixed' : 'adaptive'
}

export const BAG_BLACKLIST_FIELD_LABELS = Object.freeze({
  name: '物品名称',
  baseName: '基底名称',
  category: '物品类别'
})

export const BAG_BLACKLIST_MATCH_MODE_LABELS = Object.freeze({
  contains: '模糊匹配',
  exact: '精确匹配'
})

const DEFAULT_REGION = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 })

function finiteNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function normalizeBagBlacklist(rules = []) {
  if (!Array.isArray(rules)) return []
  return rules
    .map((rule) => ({
      field: String(rule?.field || ''),
      keyword: String(rule?.keyword || '').trim(),
      matchMode: BAG_BLACKLIST_MATCH_MODES.includes(rule?.matchMode) ? rule.matchMode : 'contains',
      enabled: rule?.enabled !== false
    }))
    .filter((rule) => BAG_BLACKLIST_FIELDS.includes(rule.field) && rule.keyword.length > 0)
}

export function normalizeInventoryLayout(layout = {}) {
  const rawValue = layout.extraColumns
  const rawColumns = rawValue === undefined || rawValue === null || String(rawValue).trim() === ''
    ? Number.NaN
    : Number(rawValue)
  const extraColumns = Number.isFinite(rawColumns)
    ? Math.min(INVENTORY_LAYOUT.maxExtraColumns, Math.max(INVENTORY_LAYOUT.minExtraColumns, Math.trunc(rawColumns)))
    : INVENTORY_LAYOUT.defaultExtraColumns
  const excludedSlots = []
  const seen = new Set()
  if (Array.isArray(layout.excludedSlots)) {
    for (const slot of layout.excludedSlots) {
      const column = Number(slot?.column)
      const row = Number(slot?.row)
      if (!Number.isInteger(column) || !Number.isInteger(row)) continue
      const validColumn = (column >= 0 && column < INVENTORY_LAYOUT.nativeColumns) ||
        (column <= -1 && column >= -INVENTORY_LAYOUT.maxExtraColumns)
      if (!validColumn || row < 0 || row >= INVENTORY_LAYOUT.rows) continue
      const key = `${column}:${row}`
      if (seen.has(key)) continue
      seen.add(key)
      excludedSlots.push({ column, row })
    }
  }
  return {
    extraEnabled: Boolean(layout.extraEnabled),
    extraColumns,
    excludedSlots
  }
}

export function createDefaultBagSettings() {
  return {
    moduleEnabled: false,
    allflameReceiverEnabled: false,
    forceUniqueStash: false,
    visualOccupancyEnabled: false,
    speedMode: 'adaptive',
    templates: {
      stashTitle: '',
      inventoryTitle: '',
      junfengRewardTitle: '',
      allflameReceiverTitle: '',
      bestiaryBookmarkTitle: '',
      faustusMerchantTitle: '',
      stashRegion: { ...DEFAULT_REGION },
      inventoryRegion: { ...DEFAULT_REGION },
      junfengRewardRegion: { ...DEFAULT_REGION },
      allflameReceiverRegion: { ...DEFAULT_REGION },
      bestiaryBookmarkRegion: { ...DEFAULT_REGION },
      faustusMerchantRegion: { ...DEFAULT_REGION },
      stashCapture: null,
      inventoryCapture: null,
      junfengRewardCapture: null,
      allflameReceiverCapture: null,
      bestiaryBookmarkCapture: null,
      faustusMerchantCapture: null
    },
    matchThreshold: 0.8,
    blacklist: [],
    inventoryLayout: normalizeInventoryLayout()
  }
}

function normalizeRegion(region = {}) {
  return {
    left: finiteNumber(region.left, DEFAULT_REGION.left),
    top: finiteNumber(region.top, DEFAULT_REGION.top),
    right: finiteNumber(region.right, DEFAULT_REGION.right),
    bottom: finiteNumber(region.bottom, DEFAULT_REGION.bottom)
  }
}

function normalizeSize(size) {
  if (!size || typeof size !== 'object') return null
  const width = finiteNumber(size.width, 0)
  const height = finiteNumber(size.height, 0)
  return width > 0 && height > 0 ? { width, height } : null
}

function normalizeCaptureGameBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const left = finiteNumber(bounds.left ?? bounds.x, Number.NaN)
  const top = finiteNumber(bounds.top ?? bounds.y, Number.NaN)
  const right = bounds.right !== undefined
    ? finiteNumber(bounds.right, Number.NaN)
    : left + finiteNumber(bounds.width, Number.NaN)
  const bottom = bounds.bottom !== undefined
    ? finiteNumber(bounds.bottom, Number.NaN)
    : top + finiteNumber(bounds.height, Number.NaN)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const width = Math.round(right - left)
  const height = Math.round(bottom - top)
  if (width <= 0 || height <= 0) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  return {
    left: normLeft,
    top: normTop,
    right: normLeft + width,
    bottom: normTop + height,
    width,
    height
  }
}

export function normalizeCaptureMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return null
  const displayPhysicalSize = normalizeSize(metadata.displayPhysicalSize)
  const templateSize = normalizeSize(metadata.templateSize)
  const selectedRegion = metadata.selectedRegion ? normalizeRegion(metadata.selectedRegion) : null
  const scaleFactor = finiteNumber(metadata.scaleFactor, 0)
  if (!String(metadata.displayId ?? '') || !displayPhysicalSize || !templateSize || !selectedRegion || scaleFactor <= 0) return null
  const gameBounds = normalizeCaptureGameBounds(metadata.gameBounds)
  return {
    displayId: String(metadata.displayId),
    scaleFactor,
    displayPhysicalSize,
    templateSize,
    selectedRegion,
    ...(gameBounds ? { gameBounds } : {}),
    capturedAt: String(metadata.capturedAt || '')
  }
}

export function normalizeBagSettings(raw = {}) {
  const defaults = createDefaultBagSettings()
  const threshold = Number(raw.matchThreshold)
  return {
    moduleEnabled: Boolean(raw.moduleEnabled),
    allflameReceiverEnabled: Boolean(raw.allflameReceiverEnabled),
    forceUniqueStash: Boolean(raw.forceUniqueStash),
    visualOccupancyEnabled: Boolean(raw.visualOccupancyEnabled),
    speedMode: normalizeBagSpeedMode(raw.speedMode),
    templates: {
      stashTitle: String(raw.templates?.stashTitle || ''),
      inventoryTitle: String(raw.templates?.inventoryTitle || ''),
      junfengRewardTitle: String(raw.templates?.junfengRewardTitle || ''),
      allflameReceiverTitle: String(raw.templates?.allflameReceiverTitle || ''),
      bestiaryBookmarkTitle: String(raw.templates?.bestiaryBookmarkTitle || ''),
      faustusMerchantTitle: String(raw.templates?.faustusMerchantTitle || ''),
      stashRegion: normalizeRegion(raw.templates?.stashRegion),
      inventoryRegion: normalizeRegion(raw.templates?.inventoryRegion),
      junfengRewardRegion: normalizeRegion(raw.templates?.junfengRewardRegion),
      allflameReceiverRegion: normalizeRegion(raw.templates?.allflameReceiverRegion),
      bestiaryBookmarkRegion: normalizeRegion(raw.templates?.bestiaryBookmarkRegion),
      faustusMerchantRegion: normalizeRegion(raw.templates?.faustusMerchantRegion),
      stashCapture: normalizeCaptureMetadata(raw.templates?.stashCapture),
      inventoryCapture: normalizeCaptureMetadata(raw.templates?.inventoryCapture),
      junfengRewardCapture: normalizeCaptureMetadata(raw.templates?.junfengRewardCapture),
      allflameReceiverCapture: normalizeCaptureMetadata(raw.templates?.allflameReceiverCapture),
      bestiaryBookmarkCapture: normalizeCaptureMetadata(raw.templates?.bestiaryBookmarkCapture),
      faustusMerchantCapture: normalizeCaptureMetadata(raw.templates?.faustusMerchantCapture)
    },
    matchThreshold: Number.isFinite(threshold) ? Math.min(1, Math.max(0.1, threshold)) : defaults.matchThreshold,
    blacklist: normalizeBagBlacklist(raw.blacklist),
    inventoryLayout: normalizeInventoryLayout(raw.inventoryLayout)
  }
}

export function parseBagItemHeader(clipboardText) {
  const lines = String(clipboardText || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const categoryLine = lines.findIndex((line) => /^(物品类别|Item Class):/.test(line))
  const rarityLine = lines.findIndex((line) => /^(稀\s*有\s*度|Rarity):/.test(line))
  if (categoryLine < 0 || rarityLine < 0) return null

  const category = lines[categoryLine].replace(/^(物品类别|Item Class):\s*/, '').trim()
  const header = []
  for (let index = rarityLine + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === '--------') break
    if (!line.includes(':')) header.push(line)
  }
  if (!category || header.length === 0) return null
  const tierLine = lines.find(line => /^(?:Item Tier|物品阶级)[：:]/.test(line))
  const tierMatch = tierLine?.match(/^(?:Item Tier|物品阶级)[：:]\s*([0-9]+)\s*$/)
  const itemTier = tierMatch ? Number(tierMatch[1]) : 0

  return {
    category,
    name: header[0],
    baseName: header[1] || '',
    ...(Number.isSafeInteger(itemTier) && itemTier > 0 ? { itemTier } : {})
  }
}

export function findBagBlacklistMatch(item, rules = []) {
  if (!item) return null
  for (const rule of normalizeBagBlacklist(rules)) {
    if (!rule.enabled) continue
    const value = String(item[rule.field] || '').trim().toLocaleLowerCase()
    const keyword = rule.keyword.toLocaleLowerCase()
    if (value && (rule.matchMode === 'exact' ? value === keyword : value.includes(keyword))) return rule
  }
  return null
}

export function buildBagRuntimeConfig(bagSettings, settings) {
  const bag = normalizeBagSettings(bagSettings)
  return {
    moduleEnabled: bag.moduleEnabled,
    allflameReceiverEnabled: bag.allflameReceiverEnabled,
    forceUniqueStash: bag.forceUniqueStash,
    visualOccupancyEnabled: bag.visualOccupancyEnabled,
    speedMode: bag.speedMode,
    templates: bag.templates,
    matchThreshold: bag.matchThreshold,
    blacklist: bag.blacklist,
    ...normalizeAutomationTiming(settings),
    inventory: {
      startPos: {
        x: finiteNumber(settings?.inventory?.startPos?.x, 0),
        y: finiteNumber(settings?.inventory?.startPos?.y, 0)
      },
      slotSize: {
        w: finiteNumber(settings?.inventory?.slotSize?.w, 0),
        h: finiteNumber(settings?.inventory?.slotSize?.h, 0)
      },
      ...(normalizeInventoryRegion(settings?.inventory?.region)
        ? { region: normalizeInventoryRegion(settings.inventory.region) }
        : {}),
      emptySlotThreshold: normalizeEmptySlotThreshold(settings?.inventory?.emptySlotThreshold),
      layout: bag.inventoryLayout
    }
  }
}

export function validateBagRuntimeConfig(config) {
  const normalEnabled = Boolean(config.moduleEnabled)
  const receiverEnabled = Boolean(config.allflameReceiverEnabled)
  const validateNormal = normalEnabled || (!normalEnabled && !receiverEnabled)
  if (!config.templates.inventoryTitle) return '请先配置背包标题模板'
  if (validateNormal && !config.templates.stashTitle) return '请先配置仓库标题模板'
  if (receiverEnabled && !config.templates.allflameReceiverTitle) return '请先配置永火接收舱标题模板'
  const regions = [config.templates.inventoryRegion]
  if (validateNormal) regions.push(config.templates.stashRegion)
  if (receiverEnabled) regions.push(config.templates.allflameReceiverRegion)
  if (regions.some((region) => region.right <= region.left || region.bottom <= region.top)) return '模板匹配区域无效'
  const gridValues = [config.inventory.startPos.x, config.inventory.startPos.y, config.inventory.slotSize.w, config.inventory.slotSize.h]
  if (gridValues.some((value) => !Number.isFinite(value))) return '背包网格配置无效'
  if (config.inventory.startPos.x === 0 && config.inventory.startPos.y === 0) return '请先配置背包首格坐标'
  if (config.inventory.slotSize.w <= 0 || config.inventory.slotSize.h <= 0) return '背包单格宽高无效'
  return ''
}


export function captureKeyForTemplate(type) {
  if (type === 'stashTitle') return 'stashCapture'
  if (type === 'inventoryTitle') return 'inventoryCapture'
  if (type === 'junfengRewardTitle') return 'junfengRewardCapture'
  if (type === 'allflameReceiverTitle') return 'allflameReceiverCapture'
  if (type === 'bestiaryBookmarkTitle') return 'bestiaryBookmarkCapture'
  if (type === 'faustusMerchantTitle') return 'faustusMerchantCapture'
  throw new Error('不支持的模板目标')
}

const PHYSICAL_SIZE_ROUNDING_TOLERANCE_PX = 2

function displayPhysicalSize(display) {
  return display?.physicalSize || display?.displayPhysicalSize
}

function hasCompatiblePhysicalSize(physicalSize, expectedSize, tolerance = PHYSICAL_SIZE_ROUNDING_TOLERANCE_PX) {
  const width = Number(physicalSize?.width)
  const height = Number(physicalSize?.height)
  const expectedWidth = Number(expectedSize?.width)
  const expectedHeight = Number(expectedSize?.height)
  if (![width, height, expectedWidth, expectedHeight].every(Number.isFinite)) return false
  return Math.abs(width - expectedWidth) <= tolerance &&
    Math.abs(height - expectedHeight) <= tolerance
}

function hasCompatibleDisplayParameters(display, metadata, scaleTolerance = 0) {
  const physicalSize = displayPhysicalSize(display)
  return Math.abs(Number(display?.scaleFactor) - Number(metadata.scaleFactor)) <= scaleTolerance &&
    hasCompatiblePhysicalSize(physicalSize, metadata.displayPhysicalSize)
}

function displayContainsRegion(display, region) {
  const bounds = display?.physicalBounds || display?.displayPhysicalBounds
  if (!bounds) return null
  const left = Number(bounds.left ?? bounds.x)
  const top = Number(bounds.top ?? bounds.y)
  const right = Number(bounds.right ?? (left + Number(bounds.width)))
  const bottom = Number(bounds.bottom ?? (top + Number(bounds.height)))
  const edges = [left, top, right, bottom, region?.left, region?.top, region?.right, region?.bottom].map(Number)
  if (!edges.every(Number.isFinite)) return null
  return Number(region.left) >= left && Number(region.top) >= top &&
    Number(region.right) <= right && Number(region.bottom) <= bottom
}

export function resolveCaptureDisplay(metadata, displays, scaleTolerance = 0) {
  const tolerance = Math.max(0, Number(scaleTolerance) || 0)
  const compatible = displays.filter((display) => hasCompatibleDisplayParameters(display, metadata, tolerance))
  const exact = compatible.find((display) => String(display.id) === String(metadata.displayId))
  if (exact && displayContainsRegion(exact, metadata.selectedRegion) !== false) return exact

  const containing = compatible.filter((display) => displayContainsRegion(display, metadata.selectedRegion) === true)
  if (containing.length === 1) return containing[0]
  if (compatible.length === 1 && displayContainsRegion(compatible[0], metadata.selectedRegion) === null) return compatible[0]
  return null
}

function formatDisplayChangeReason(label, metadata, currentDisplay) {
  const savedScale = Math.round(Number(metadata?.scaleFactor) * 100)
  const currentScale = Math.round(Number(currentDisplay?.scaleFactor) * 100)
  const sameSize = hasCompatiblePhysicalSize(displayPhysicalSize(currentDisplay), metadata?.displayPhysicalSize)
  if (sameSize && Number.isFinite(savedScale) && Number.isFinite(currentScale) && savedScale !== currentScale) {
    return `${label}的显示环境已变化（缩放 ${savedScale}% → ${currentScale}%），请重新框选`
  }
  return `${label}的显示环境已变化，请重新框选`
}

export function validateTemplateCaptureEnvironment(label, templatePath, region, metadata, displays = []) {
  if (!metadata) return templatePath ? { error: '', warning: `${label}缺少采集环境信息，无法校验采集显示环境` } : { error: '', warning: '' }
  const exactDisplay = displays.find((item) => String(item.id) === String(metadata.displayId))
  const display = resolveCaptureDisplay(metadata, displays)
  if (!display) {
    const regionDisplays = displays.filter((item) => displayContainsRegion(item, metadata.selectedRegion) === true)
    const changedDisplay = exactDisplay || (regionDisplays.length === 1 ? regionDisplays[0] : null)
    return {
      error: changedDisplay
        ? formatDisplayChangeReason(label, metadata, changedDisplay)
        : `${label}的采集显示器已不存在，请重新框选`,
      warning: ''
    }
  }
  const regionWidth = Number(region?.right) - Number(region?.left)
  const regionHeight = Number(region?.bottom) - Number(region?.top)
  if (regionWidth < metadata.templateSize.width || regionHeight < metadata.templateSize.height) {
    return { error: `${label}的搜索区域小于模板尺寸，请重新框选或修正高级区域`, warning: '' }
  }
  return { error: '', warning: '' }
}

export function resolveBagDetectionStatus({
  enabled = false,
  matched = false,
  detecting = false,
  reloading = false,
  gameForeground = null,
  inventoryMatched = false,
  targetLabel = '仓库'
} = {}) {
  if (!enabled) return { type: 'info', text: '模块未启用' }
  if (matched) return { type: 'success', text: `${targetLabel}与背包已就绪` }
  if (!detecting) return { type: 'danger', text: '检测已停止' }
  if (inventoryMatched) return { type: 'warning', text: `已识别背包，等待打开${targetLabel}` }
  if (!reloading && gameForeground === false) return { type: 'info', text: '等待切回游戏窗口' }
  return { type: 'warning', text: `等待${targetLabel}与背包同时打开` }
}

export function hasEnabledBagBlacklistRules(blacklist = []) {
  if (!Array.isArray(blacklist)) return false
  return blacklist.some((rule) => rule && rule.enabled !== false && String(rule.keyword || '').trim().length > 0)
}

export function resolveBagStashChannelStatus({
  speedMode = 'adaptive',
  visualOccupancyEnabled = false,
  forceUniqueStash = false,
  blacklist = [],
  statisticsCollectionActive = false,
  emptySlotModelAvailable = true
} = {}) {
  const normalizedSpeedMode = normalizeBagSpeedMode(speedMode)
  const reasons = []
  if (normalizedSpeedMode !== 'adaptive' && !visualOccupancyEnabled) {
    reasons.push('固定时序')
  }
  if (!emptySlotModelAvailable) {
    reasons.push('空格识别模型未就绪')
  }
  if (statisticsCollectionActive) {
    reasons.push('自动入库收益统计')
  }
  if (hasEnabledBagBlacklistRules(blacklist)) {
    reasons.push('文字黑名单')
  }
  if (forceUniqueStash) {
    reasons.push('传奇强制入库')
  }

  if (reasons.length === 0) {
    return {
      mode: 'direct-click',
      directClick: true,
      reasons: [],
      tagType: 'success',
      label: '当前通道：极速直点'
    }
  }

  return {
    mode: 'clipboard',
    directClick: false,
    reasons,
    tagType: 'info',
    label: `当前通道：剪贴板识别（触发项：${reasons.join(' / ')}）`
  }
}
