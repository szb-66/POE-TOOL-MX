import {
  normalizeAutomationTiming,
  pythonAutomationTiming
} from './operationDelay.js'
import { normalizeEmptySlotThreshold, normalizeInventoryRegion } from './inventorySettings.js'
import {
  normalizeHudRelativeMeta,
  resolveHudRelativePoint,
  resolveHudRelativeRegion
} from './poeHudGeometry.js'
import {
  buildCraftingCurrencyPreflight,
  buildMapCurrencyPreflight,
  currencyExpectedNames
} from './currencyPreflight.js'
import { eldritchCurrencyType } from './eldritchConfig.js'
import { enabledAffixGroupItemLevelRequirements } from './affixConfig.js'
import { getServer } from './serverMode.js'
import { CRAFTING_CURRENCY_BY_KEY } from './craftingCurrencyCatalog.js'
import { expandMapAffixTermForMatching } from './crossServerMapAffix.js'
import { DEFAULT_LOCALIZED_CURRENCY_ALIASES, sanitizePythonRulesSnapshot } from './currencyIdentityRules.js'

const STOP_SHORTCUT_PATTERN = /^(?:(?:ctrl|control|alt|shift|commandorcontrol|cmdorctrl|meta|super)\+)*(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|num(?:pad)?[0-9]|space|enter|return|esc|escape|tab|up|down|left|right|pageup|pagedown|home|end|insert)$/i

function resolveExpandedMapTerms(term, targetKind, expandMapAffixTerm) {
  if (typeof expandMapAffixTerm === 'function') {
    try {
      const candidate = expandMapAffixTerm(term, targetKind)
      if (Array.isArray(candidate)) {
        const cleaned = [...new Set(candidate.filter(item => typeof item === 'string' && item.trim()))]
        if (cleaned.length > 0) return cleaned
      }
    } catch {
      // 规则展开异常时安全回退到本地内置展开，不阻断洗图启动。
    }
  }
  return expandMapAffixTermForMatching(term, targetKind)
}

function buildMapTermExpansions(mapConfig = {}, expandMapAffixTerm = null) {
  const targetKind = ['chart', 'heist'].includes(mapConfig.targetKind) ? mapConfig.targetKind : 'atlas'
  const match = mapConfig.match || {}
  const terms = [...new Set([
    ...(match.blacklist || []),
    ...(match.requiredMods || []),
    ...(match.whitelist || [])
  ].filter(term => typeof term === 'string' && term))]
  return Object.fromEntries(terms.map(term => [term, resolveExpandedMapTerms(term, targetKind, expandMapAffixTerm)]))
}

// 国际服客户端可能已安装汉化但助手侧词库未激活（或由其他工具汉化），复制文本仍是中文。
// 因此通货身份始终接受助手内置的中文名，再叠加目标服规范名、当前词库别名与热更自定义别名。
export function runtimeCurrencyNames(serverId, snapshot, pythonRules = null) {
  const customAliases = pythonRules?.currencyAliases && typeof pythonRules.currencyAliases === 'object'
    ? pythonRules.currencyAliases
    : {}
  return Object.fromEntries(Object.entries(currencyExpectedNames(serverId)).map(([id, name]) => {
    const aliases = Object.entries(snapshot?.nameAliases || {})
      .filter(([, canonical]) => canonical === name)
      .map(([alias]) => alias)
    const hotAliases = Array.isArray(customAliases[id]) ? customAliases[id] : []
    const defaultLocalizedAliases = Array.isArray(DEFAULT_LOCALIZED_CURRENCY_ALIASES[id])
      ? DEFAULT_LOCALIZED_CURRENCY_ALIASES[id]
      : []
    return [id, [...new Set([name, CRAFTING_CURRENCY_BY_KEY.get(id)?.name, ...defaultLocalizedAliases, ...aliases, ...hotAliases].filter(Boolean))]]
  }))
}

function validateFilePath(value) {
  if (typeof value !== 'string' || !value || /["\r\n\0]/.test(value)) {
    throw new Error('脚本通信路径无效')
  }
  return value
}

function normalizeSocketCount(value = 0) {
  const count = Number(value)
  if (!Number.isInteger(count) || count < 0 || count > 6) {
    throw new Error('插槽数量必须是 0 至 6 的整数')
  }
  return count
}

export function toPynputHotkey(shortcut) {
  if (!shortcut) return null
  const parts = String(shortcut).split('+').map(p => p.trim())
  return parts.map(part => {
    const lower = part.toLowerCase()
    switch (lower) {
      case 'commandorcontrol':
      case 'cmdorctrl':
      case 'control':
      case 'ctrl':
        return '<ctrl>'
      case 'alt':
        return '<alt>'
      case 'shift':
        return '<shift>'
      case 'meta':
      case 'super':
      case 'cmd':
        return '<cmd>'
      case 'space':
        return '<space>'
      case 'enter':
      case 'return':
        return '<enter>'
      case 'esc':
      case 'escape':
        return '<esc>'
      case 'tab':
        return '<tab>'
      case 'up':
        return '<up>'
      case 'down':
        return '<down>'
      case 'left':
        return '<left>'
      case 'right':
        return '<right>'
      default:
        if (/^f\d+$/.test(lower)) return `<${lower}>`
        return lower
    }
  }).join('+')
}

export function normalizeStopShortcut(globalShortcuts) {
  const stopShortcut = String(globalShortcuts?.end || '').trim()
  if (!stopShortcut) throw new Error('全局紧急停止快捷键不能为空')
  if (!STOP_SHORTCUT_PATTERN.test(stopShortcut)) {
    throw new Error('全局紧急停止快捷键格式无效')
  }
  return {
    stop: stopShortcut,
    pynputStop: toPynputHotkey(stopShortcut)
  }
}

function resolveStoredPointForRuntime(point, gameClientRect = null) {
  if (!point || typeof point !== 'object') return { x: 0, y: 0 }
  const resolved = resolveHudRelativePoint(point, gameClientRect)
  if (resolved) {
    return {
      x: Math.floor(resolved.x),
      y: Math.floor(resolved.y)
    }
  }
  return {
    x: Math.floor(Number(point.x) || 0),
    y: Math.floor(Number(point.y) || 0)
  }
}

function normalizeCurrencyPositions(currencyPositions, gameClientRect = null) {
  const safeCurrencyPositions = {}
  if (currencyPositions && typeof currencyPositions === 'object') {
    for (const [key, val] of Object.entries(currencyPositions)) {
      if (val && typeof val === 'object') {
        safeCurrencyPositions[key] = resolveStoredPointForRuntime(val, gameClientRect)
      }
    }
  }
  return safeCurrencyPositions
}

export function hasRelativeCraftingPositions(config = {}) {
  if (!config || typeof config !== 'object') return false
  if (normalizeHudRelativeMeta(config.itemPosition?.relative)) return true
  if (normalizeHudRelativeMeta(config.actionPosition?.relative)) return true
  if (normalizeHudRelativeMeta(config.inventory?.region?.relative, { requireSize: true })) return true
  if (normalizeHudRelativeMeta(config.batchConfig?.inventory?.region?.relative, { requireSize: true })) return true
  if (config.currencyPositions && typeof config.currencyPositions === 'object') {
    for (const val of Object.values(config.currencyPositions)) {
      if (normalizeHudRelativeMeta(val?.relative)) return true
    }
  }
  return false
}

function resolveRuntimeInventoryGrid(inventory = {}, { cols = 12, rows = 5, gameClientRect = null } = {}) {
  const safeCols = Math.max(1, Math.trunc(Number(cols) || 12))
  const safeRows = Math.max(1, Math.trunc(Number(rows) || 5))
  const storedRegion = normalizeInventoryRegion(inventory?.region)
  const resolved = storedRegion?.relative && gameClientRect
    ? resolveHudRelativeRegion(storedRegion, gameClientRect)
    : null
  if (resolved?.source === 'relative') {
    const region = {
      left: resolved.left,
      top: resolved.top,
      right: resolved.right,
      bottom: resolved.bottom
    }
    const width = region.right - region.left
    const height = region.bottom - region.top
    return {
      resolvedFromRelative: true,
      startPos: {
        x: Math.round(region.left + width / (safeCols * 2)),
        y: Math.round(region.top + height / (safeRows * 2))
      },
      slotSize: {
        w: Math.round(width / safeCols),
        h: Math.round(height / safeRows)
      },
      region
    }
  }
  const plainRegion = storedRegion
    ? { left: storedRegion.left, top: storedRegion.top, right: storedRegion.right, bottom: storedRegion.bottom }
    : null
  return {
    resolvedFromRelative: false,
    startPos: {
      x: Math.floor(Number(inventory?.startPos?.x) || 0),
      y: Math.floor(Number(inventory?.startPos?.y) || 0)
    },
    slotSize: {
      w: Math.floor(Number(inventory?.slotSize?.w) || 0),
      h: Math.floor(Number(inventory?.slotSize?.h) || 0)
    },
    region: plainRegion
  }
}

function normalizeDpiScaleFactor(dpiScale) {
  return Math.min(3, Math.max(1, Number(dpiScale) || 1))
}

function normalizeBatchConfig(batchConfig, affixItemLevelRequirements, gameClientRect = null) {
  let safeBatchConfig
  if (batchConfig?.enabled) {
    if (batchConfig.mode === 'auto-scan') {
      const resolvedInventory = resolveRuntimeInventoryGrid(batchConfig.inventory, {
        cols: 12,
        rows: 5,
        gameClientRect
      })
      safeBatchConfig = {
        enabled: true,
        mode: 'auto-scan',
        batchId: String(batchConfig.batchId || ''),
        categoryIds: [...new Set((batchConfig.categoryIds || []).map(String).filter(Boolean))],
        completedIds: [],
        skippedIds: [],
        targets: [],
        inventory: {
          startPos: resolvedInventory.startPos,
          slotSize: resolvedInventory.slotSize,
          ...(resolvedInventory.region ? { region: resolvedInventory.region } : {})
        }
      }
    } else {
      safeBatchConfig = {
        enabled: true,
        mode: 'snapshot',
        batchId: String(batchConfig.batchId || ''),
        scanId: String(batchConfig.scanId || ''),
        snapshotFingerprint: String(batchConfig.snapshotFingerprint || ''),
        recovering: Boolean(batchConfig.recovering),
        completedIds: (batchConfig.completedIds || []).map(String),
        skippedIds: (batchConfig.skippedIds || []).map(String),
        targets: (batchConfig.targets || []).map((target) => ({
          id: String(target.id || ''),
          categoryId: String(target.categoryId || ''),
          baseType: String(target.baseType || ''),
          displayName: String(target.displayName || target.baseType || ''),
          x: Number(target.x),
          y: Number(target.y),
          width: Number(target.width),
          height: Number(target.height),
          footprintSource: String(target.footprintSource || ''),
          position: {
            x: Math.floor(Number(target.position?.x) || 0),
            y: Math.floor(Number(target.position?.y) || 0)
          }
        }))
      }
    }
  } else {
    safeBatchConfig = { enabled: false, mode: 'snapshot', targets: [] }
  }

  safeBatchConfig.affixItemLevelRequirements = affixItemLevelRequirements
  return safeBatchConfig
}

/**
 * 构建物品制作固定 Python 模板的结构化 JSON 运行配置。
 */
export function buildCraftingRuntimeConfig(config = {}) {
  const {
    serverId = 'cn',
    language = getServer(serverId).language,
    globalShortcuts,
    currencyPositions,
    timingMode,
    operationDelayMs,
    fixedTiming = {},
    adaptiveProfile = null,
    environmentKey = 'default',
    itemPosition,
    actionPosition = { x: 0, y: 0 },
    craftingKind = 'general',
    preset = {},
    batchConfig = null,
    filePaths,
    stashTabSelection = { enabled: false },
    dpiScale = 1.0,
    localizationSnapshot = null,
    pythonRules = null,
    expandMapAffixTerm = null,
    gameClientRect = null
  } = config

  getServer(serverId)
  if (!['en', 'zh-CN'].includes(language)) throw new Error('不支持的物品文本语言')
  if (!['general', 'essence', 'harvest'].includes(craftingKind)) throw new Error('无效的物品制作类型')

  const itemInfoFile = validateFilePath(filePaths?.itemInfoFile || 'temp/item_info.txt')
  const itemInfoResultFile = validateFilePath(filePaths?.itemInfoResultFile || 'temp/item_info_result.json')
  const normalizedTiming = normalizeAutomationTiming({ timingMode, operationDelayMs, fixedTiming })
  const normalizedStashTabSelection = {
    ...stashTabSelection,
    ...pythonAutomationTiming(normalizedTiming),
    environment_key: String(environmentKey || 'default'),
    ...(adaptiveProfile && typeof adaptiveProfile === 'object' ? { adaptive_profile: structuredClone(adaptiveProfile) } : {})
  }
  const shortcuts = normalizeStopShortcut(globalShortcuts)
  const safeCurrencyPositions = normalizeCurrencyPositions(currencyPositions, gameClientRect)
  const safeItemPosition = resolveStoredPointForRuntime(itemPosition, gameClientRect)
  const safeActionPosition = resolveStoredPointForRuntime(actionPosition, gameClientRect)

  const moduleTwo = preset?.moduleTwo || {}
  const affixMode = ['alteration', 'chaos', 'alchemy'].includes(moduleTwo.mode) ? moduleTwo.mode : 'alteration'
  const affixEnabled = Boolean(moduleTwo.enabled)

  const moduleThree = preset?.moduleThree || {}
  const socketEnabled = Boolean(moduleThree.enabled)
  const socketCfg = socketEnabled
    ? {
        enabled: true,
        socket: {
          enabled: Boolean(moduleThree.socket?.enabled),
          count: normalizeSocketCount(moduleThree.socket?.count)
        },
        link: {
          enabled: Boolean(moduleThree.link?.enabled),
          count: normalizeSocketCount(moduleThree.link?.count)
        },
        color: {
          enabled: Boolean(moduleThree.color?.enabled),
          red: normalizeSocketCount(moduleThree.color?.red),
          green: normalizeSocketCount(moduleThree.color?.green),
          blue: normalizeSocketCount(moduleThree.color?.blue)
        }
      }
    : {
        enabled: false,
        socket: { enabled: false, count: 0 },
        link: { enabled: false, count: 0 },
        color: { enabled: false, red: 0, green: 0, blue: 0 }
      }

  const moduleEldritch = preset?.moduleEldritch || {}
  const eldritchEnabled = Boolean(moduleEldritch.enabled)
  const eldritchCfg = {
    enabled: eldritchEnabled,
    currency: eldritchEnabled ? eldritchCurrencyType(moduleEldritch) : ''
  }

  const affixItemLevelRequirements = craftingKind !== 'general' || affixEnabled
    ? enabledAffixGroupItemLevelRequirements(moduleTwo.affixGroups)
    : []

  const resolvedPythonRules = sanitizePythonRulesSnapshot(pythonRules || localizationSnapshot?.pythonRules || null)
  const normalizedBatch = normalizeBatchConfig(batchConfig, affixItemLevelRequirements, gameClientRect)
  const effectiveItemPosition = normalizedBatch.enabled && normalizedBatch.mode === 'auto-scan' && !normalizeHudRelativeMeta(itemPosition?.relative)
    ? normalizedBatch.inventory.startPos
    : safeItemPosition

  return {
    schemaVersion: 1,
    mode: 'items',
    serverId,
    language,
    dpiScaleFactor: normalizeDpiScaleFactor(dpiScale),
    filePaths: {
      itemInfoFile,
      itemInfoResultFile
    },
    timing: {
      timingMode: normalizedTiming.timingMode,
      operationDelayMs: normalizedTiming.operationDelayMs,
      fixedTiming: { ...normalizedTiming.fixedTiming },
      environmentKey: String(environmentKey || 'default'),
      ...(adaptiveProfile && typeof adaptiveProfile === 'object' ? { adaptiveProfile: structuredClone(adaptiveProfile) } : {})
    },
    shortcuts,
    positions: {
      currencies: safeCurrencyPositions,
      item: effectiveItemPosition,
      action: safeActionPosition
    },
    requiredCurrencyTypes: buildCraftingCurrencyPreflight(preset),
    currencyExpectedNames: runtimeCurrencyNames(language === 'en' ? 'international' : 'cn', localizationSnapshot, resolvedPythonRules),
    localizationSnapshot: localizationSnapshot && typeof localizationSnapshot === 'object' ? localizationSnapshot : {},
    pythonRules: resolvedPythonRules,
    stashTabSelection: normalizedStashTabSelection,
    craftingKind,
    batchConfig: normalizedBatch,
    crafting: {
      checkInitialItem: preset?.checkInitialItem !== false,
      affix: {
        enabled: affixEnabled,
        mode: affixMode,
        enableAugmentation: Boolean(moduleTwo.enableAugmentation),
        enableRegal: Boolean(moduleTwo.enableRegal || moduleTwo.enableAlterationExalted),
        enableExalted: Boolean(moduleTwo.enableExalted),
        enableAlterationExalted: Boolean(moduleTwo.enableAlterationExalted),
        enableAlchemyExalted: Boolean(moduleTwo.enableAlchemyExalted)
      },
      socket: socketCfg,
      eldritch: eldritchCfg
    }
  }
}

/**
 * 构建洗图固定 Python 模板的结构化 JSON 运行配置。
 */
export function buildMapRollingRuntimeConfig(config = {}) {
  const {
    serverId = 'cn',
    language = getServer(serverId).language,
    globalShortcuts,
    currencyPositions,
    inventory,
    timingMode,
    operationDelayMs,
    fixedTiming = {},
    adaptiveProfile = null,
    environmentKey = 'default',
    mapConfig = {},
    recovery = null,
    filePaths,
    stashTabSelection = { enabled: false },
    dpiScale = 1.0,
    localizationSnapshot = null,
    pythonRules = null,
    expandMapAffixTerm = null,
    gameClientRect = null
  } = config

  getServer(serverId)
  if (!['en', 'zh-CN'].includes(language)) throw new Error('不支持的物品文本语言')

  const itemInfoFile = validateFilePath(filePaths?.itemInfoFile || 'temp/item_info.txt')
  const itemInfoResultFile = validateFilePath(filePaths?.itemInfoResultFile || 'temp/item_info_result.json')
  const normalizedTiming = normalizeAutomationTiming({ timingMode, operationDelayMs, fixedTiming })
  const normalizedStashTabSelection = {
    ...stashTabSelection,
    ...pythonAutomationTiming(normalizedTiming),
    environment_key: String(environmentKey || 'default'),
    ...(adaptiveProfile && typeof adaptiveProfile === 'object' ? { adaptive_profile: structuredClone(adaptiveProfile) } : {})
  }
  const shortcuts = normalizeStopShortcut(globalShortcuts)
  const safeCurrencyPositions = normalizeCurrencyPositions(currencyPositions, gameClientRect)

  const grid = mapConfig.grid || {}
  const gridCols = grid.cols || 12
  const gridRows = grid.rows || 5
  const resolvedInventory = resolveRuntimeInventoryGrid(inventory, {
    cols: gridCols,
    rows: gridRows,
    gameClientRect
  })
  const finalGridConfig = {
    rows: gridRows,
    cols: gridCols,
    startX: resolvedInventory.startPos.x,
    startY: resolvedInventory.startPos.y,
    offsetX: resolvedInventory.slotSize.w,
    offsetY: resolvedInventory.slotSize.h,
    ...(resolvedInventory.region ? { region: resolvedInventory.region } : {}),
    emptySlotThreshold: normalizeEmptySlotThreshold(inventory?.emptySlotThreshold)
  }

  const runtimeMapConfig = {
    ...mapConfig,
    serverId,
    match: {
      ...(mapConfig.match || {}),
      termExpansions: buildMapTermExpansions(mapConfig, expandMapAffixTerm)
    }
  }

  const resolvedPythonRules = sanitizePythonRulesSnapshot(pythonRules || localizationSnapshot?.pythonRules || null)

  return {
    schemaVersion: 1,
    mode: 'map',
    serverId,
    language,
    dpiScaleFactor: normalizeDpiScaleFactor(dpiScale),
    filePaths: {
      itemInfoFile,
      itemInfoResultFile
    },
    timing: {
      timingMode: normalizedTiming.timingMode,
      operationDelayMs: normalizedTiming.operationDelayMs,
      fixedTiming: { ...normalizedTiming.fixedTiming },
      environmentKey: String(environmentKey || 'default'),
      ...(adaptiveProfile && typeof adaptiveProfile === 'object' ? { adaptiveProfile: structuredClone(adaptiveProfile) } : {})
    },
    shortcuts,
    positions: {
      currencies: safeCurrencyPositions
    },
    requiredCurrencyTypes: buildMapCurrencyPreflight(mapConfig),
    currencyExpectedNames: runtimeCurrencyNames(language === 'en' ? 'international' : 'cn', localizationSnapshot, resolvedPythonRules),
    localizationSnapshot: localizationSnapshot && typeof localizationSnapshot === 'object' ? localizationSnapshot : {},
    pythonRules: resolvedPythonRules,
    stashTabSelection: normalizedStashTabSelection,
    gridConfig: finalGridConfig,
    mapConfig: runtimeMapConfig,
    recoveryConfig: recovery && typeof recovery === 'object' ? recovery : {}
  }
}
