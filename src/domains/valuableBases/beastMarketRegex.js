import { currentServer } from '../../utils/serverContext.js'
import {
  cleanBeastRegexConfig,
  generateBeastRegex,
  normalizeBeastRegexId
} from '../regex/beastRegex.js'
import { REGEX_LENGTH_LIMIT } from '../regex/regexResult.js'

export const BESTIARY_REGEX_SOFT_LIMIT = 100
export const BESTIARY_REGEX_HARD_LIMIT = REGEX_LENGTH_LIMIT

export const BEAST_THRESHOLD_PRESETS = Object.freeze([
  Object.freeze({ id: '10', label: '≥ 10C', chaos: 10 }),
  Object.freeze({ id: '30', label: '≥ 30C', chaos: 30 }),
  Object.freeze({ id: '100', label: '≥ 100C', chaos: 100 }),
  Object.freeze({ id: '1d', label: '≥ 1D', divine: 1 })
])

export const BEAST_REGEX_SYNC_PRESET_NAMES = Object.freeze({
  keep: '行情同步 · 留高价',
  clear: '行情同步 · 清低价'
})

/**
 * 解析当前阈值设置对应的最低混沌石阈值。
 * - 预设 `1d` 在缺少有效 D:C 汇率时回退 150C 兜底，但会在结果中返回 usedFallbackRate 以便前端提示；
 * - 自定义支持 `chaos` / `divine` 双单位。
 */
export function resolveBeastThresholdChaos({
  preset = '10',
  customValue = 0,
  customUnit = 'chaos',
  chaosPerDivine = 0
} = {}) {
  const rate = Number(chaosPerDivine) > 0 ? Number(chaosPerDivine) : 0
  if (preset === '1d') {
    const effectiveRate = rate > 0 ? rate : 150
    return {
      minChaos: Number(effectiveRate.toFixed(2)),
      usedFallbackRate: rate <= 0
    }
  }
  if (preset === 'custom') {
    const raw = Number(customValue)
    if (!Number.isFinite(raw) || raw <= 0) {
      return { minChaos: 0, usedFallbackRate: false }
    }
    if (customUnit === 'divine') {
      const effectiveRate = rate > 0 ? rate : 150
      return {
        minChaos: Number((raw * effectiveRate).toFixed(2)),
        usedFallbackRate: rate <= 0
      }
    }
    return { minChaos: Number(raw.toFixed(2)), usedFallbackRate: false }
  }
  const presetNum = Number(preset)
  return {
    minChaos: Number.isFinite(presetNum) && presetNum > 0 ? presetNum : 0,
    usedFallbackRate: false
  }
}

/**
 * 根据本服已定价野兽与最低阈值筛选应自动勾选的野兽 ID 列表。
 * 严禁把未核价（待核价）野兽纳入自动勾选。
 */
export function selectBeastIdsByThreshold(beasts = [], minChaos = 0) {
  const threshold = Number(minChaos)
  if (!Array.isArray(beasts) || !Number.isFinite(threshold) || threshold < 0) return []
  const selected = []
  const seen = new Set()
  for (const item of beasts) {
    if (!item || !item.isPriced) continue
    const price = Number(item.chaosValue)
    if (!Number.isFinite(price) || price <= 0) continue
    if (price < threshold) continue
    const canonicalId = normalizeBeastRegexId(item.id || item.cnName || item.enName)
    if (canonicalId && !seen.has(canonicalId)) {
      seen.add(canonicalId)
      selected.push(canonicalId)
    }
  }
  return selected
}

/**
 * 将已选野兽集合构造为与「正则 → 野兽」完全同口径的配置对象。
 * - mode === 'keep'：留高价（正向包含） -> includeIds
 * - mode === 'clear'：清低价（! 反向排除） -> excludeIds
 */
export function buildBeastRegexConfigFromSelection({
  selectedIds = [],
  mode = 'keep',
  language = currentServer.language
} = {}) {
  const normalized = [...new Set(
    (Array.isArray(selectedIds) ? selectedIds : [])
      .map((id) => normalizeBeastRegexId(id))
      .filter(Boolean)
  )]
  const effectiveMode = mode === 'clear' ? 'clear' : 'keep'
  return cleanBeastRegexConfig({
    priceRange: { min: null, max: null, currencies: [] },
    includeIds: effectiveMode === 'keep' ? normalized : [],
    excludeIds: effectiveMode === 'clear' ? normalized : []
  }, language)
}

/**
 * 生成野兽行情联动正则（100% 复用 generateBeastRegex 与 compileCompactExpressions），
 * 并附加猎魔笔记搜索框 100 字符软上限预警与 250 字符硬上限状态。
 */
export function buildBeastMarketRegex({
  selectedIds = [],
  mode = 'keep',
  language = currentServer.language,
  aliases = null
} = {}) {
  const effectiveMode = mode === 'clear' ? 'clear' : 'keep'
  const config = buildBeastRegexConfigFromSelection({
    selectedIds,
    mode: effectiveMode,
    language
  })
  const generated = generateBeastRegex(config, language, aliases)
  const overHardLimit = Boolean(generated.overLimit)
  const overSoftLimit = generated.length > BESTIARY_REGEX_SOFT_LIMIT
  const softLimitWarning = overSoftLimit && !overHardLimit
    ? `当前正则 ${generated.length} 字符，超出猎魔笔记搜索框约 ${BESTIARY_REGEX_SOFT_LIMIT} 字符上限，建议调高阈值或减少勾选（仍可复制）`
    : ''

  return {
    ...generated,
    mode: effectiveMode,
    config,
    selectedCount: effectiveMode === 'clear' ? config.excludeIds.length : config.includeIds.length,
    softLimit: BESTIARY_REGEX_SOFT_LIMIT,
    hardLimit: BESTIARY_REGEX_HARD_LIMIT,
    overSoftLimit,
    overHardLimit,
    softLimitWarning,
    canCopy: Boolean(generated.regex)
  }
}

/**
 * 同步当前勾选的野兽集合到 useRegexPresetStore（新建或更新专用「行情同步」预设，绝不覆盖用户其他预设）。
 */
export function syncBeastSelectionToRegexStore({
  selectedIds = [],
  mode = 'keep',
  presetStore,
  language = currentServer.language,
  presetName = ''
} = {}) {
  if (!presetStore) {
    throw new Error('野兽正则预设 Store 未就绪')
  }
  const effectiveMode = mode === 'clear' ? 'clear' : 'keep'
  const beastRegex = buildBeastRegexConfigFromSelection({
    selectedIds,
    mode: effectiveMode,
    language
  })
  const targetName = String(presetName || BEAST_REGEX_SYNC_PRESET_NAMES[effectiveMode]).trim()

  const presets = Array.isArray(presetStore.beastRegexPresets)
    ? presetStore.beastRegexPresets
    : (Array.isArray(presetStore.beastRegexPresets?.value) ? presetStore.beastRegexPresets.value : [])

  const existing = presets.find((entry) => entry && entry.id !== 'default' && entry.name === targetName)
  let presetId = ''
  let created = false

  if (existing) {
    presetStore.switchTo('beast', existing.id)
    presetId = existing.id
  } else {
    const added = presetStore.add('beast', targetName)
    presetId = added.id
    created = true
  }

  presetStore.update('beast', { beastRegex })
  if (typeof presetStore.save === 'function') {
    presetStore.save()
  }

  return {
    presetId,
    presetName: targetName,
    created,
    mode: effectiveMode,
    count: effectiveMode === 'clear' ? beastRegex.excludeIds.length : beastRegex.includeIds.length,
    beastRegex
  }
}

/**
 * 解析 /regex?tab=beast 路由参数到合法的正则子 Tab。
 */
export function resolveRegexRouteTab(queryTab, validTabs = ['vendor', 'map', 'beast']) {
  const normalized = String(queryTab || '').trim()
  return Array.isArray(validTabs) && validTabs.includes(normalized) ? normalized : ''
}
