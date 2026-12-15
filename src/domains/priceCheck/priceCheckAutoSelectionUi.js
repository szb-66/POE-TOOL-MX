import {
  AUTO_LEARNABLE_STAT_TYPES,
  HABIT_PIN_MODES,
  HABIT_SOURCES,
  formatRarityHabitLabel,
  formatRarityValueLabel,
  formatStateHabitLabel,
  formatStateValueLabel,
  formatStatTypeHabitLabel,
  makeRarityHabitKey,
  makeStateHabitKey,
  normalizeStatDisplayLabel,
  resolveHabitScope,
  resolveStatHabitKey,
  resolveStatTypeHabitKey
} from '../../../shared/priceCheckSelectionHabits.js'

export function formatAutoSelectionReason(autoSelection) {
  if (!autoSelection?.reason) return ''
  if (autoSelection.source === HABIT_SOURCES.PINNED || autoSelection.source === HABIT_SOURCES.LEARNED) {
    return autoSelection.reason
  }
  return `${autoSelection.enabled ? '自动预选' : '未自动预选'}：${autoSelection.reason}`
}

export function formatPropertyTooltip(property, translate = (value) => value) {
  const title = translate(property?.label || '')
  const reason = formatAutoSelectionReason(property?.autoSelection)
  return reason ? `${title}\n${reason}` : title
}

export function formatStatTooltip(stat, translate = (value) => value) {
  const sourceLines = (stat?.sources || [])
    .map((source) => source.displayText || translate(source.text))
    .filter(Boolean)
  const reason = formatAutoSelectionReason(stat?.autoSelection)
  return [...sourceLines, ...(reason ? [reason] : [])].join('\n')
}

export function formatIdentityTooltip(canToggle, autoSelection, { isBaseType = false } = {}) {
  const base = canToggle
    ? (isBaseType ? '选中或取消底材名称筛选' : '选中或取消具体物品名称')
    : (isBaseType ? '无法识别物品大类，必须保留底材名称' : '无法识别物品大类，必须保留具体名称')
  const reason = formatAutoSelectionReason(autoSelection)
  return reason ? `${base}\n${reason}` : base
}

export function formatStateFilterTooltip(label, meta) {
  const base = String(label || '')
  if (!meta?.reason) return base
  if (meta.source === HABIT_SOURCES.PINNED || meta.source === HABIT_SOURCES.LEARNED) {
    return `${base}\n${meta.reason}（右键可固定/取消）`
  }
  return `${base}\n默认：${formatStateValueLabel(meta.systemValue)}（右键可固定）`
}

export function formatRarityFilterTooltip(label, meta, canHabit = true) {
  const base = String(label || '')
  if (!meta?.reason) return base
  if (!canHabit) {
    return `${base}\n默认：${formatRarityValueLabel(meta.systemValue)}`
  }
  if (meta.source === HABIT_SOURCES.PINNED || meta.source === HABIT_SOURCES.LEARNED) {
    return `${base}\n${meta.reason}（右键可固定/取消）`
  }
  return `${base}\n默认：${formatRarityValueLabel(meta.systemValue)}（右键可固定）`
}

export function nextPinMode(currentItemPinMode) {
  if (currentItemPinMode === HABIT_PIN_MODES.ALWAYS) return HABIT_PIN_MODES.NEVER
  if (currentItemPinMode === HABIT_PIN_MODES.NEVER) return null
  return HABIT_PIN_MODES.ALWAYS
}

export function formatPinButtonTitle(autoSelection) {
  const itemMode = autoSelection?.itemPinMode ?? (autoSelection?.pinScope === 'item' ? autoSelection?.pinMode : null)
  if (itemMode === HABIT_PIN_MODES.ALWAYS) return '已固定：总是勾选（点击切换为“总是不选”，右键更多选项）'
  if (itemMode === HABIT_PIN_MODES.NEVER) return '已固定：总是不选（点击取消固定，右键更多选项）'
  if (autoSelection?.pinScope === 'statType' && autoSelection?.pinMode) {
    const label = autoSelection.pinMode === HABIT_PIN_MODES.ALWAYS ? '总是勾选' : '总是不选'
    return `受整类固定影响（${label}）；点击为单条固定，右键管理整类`
  }
  if (autoSelection?.source === HABIT_SOURCES.LEARNED) {
    return `${autoSelection.reason || '来自自动学习习惯'}（点击固定为“总是勾选”，右键更多选项）`
  }
  return '点击固定为“总是勾选”，右键打开更多固定选项'
}

export function restoreAutoSelectionForStats(stats = []) {
  for (const stat of stats) {
    if (!stat) continue
    if (stat.autoSelection && typeof stat.autoSelection.enabled === 'boolean') {
      stat.enabled = stat.autoSelection.enabled
    } else {
      stat.enabled = false
    }
  }
}

export function clearSelectionForStats(stats = []) {
  for (const stat of stats) {
    if (stat) stat.enabled = false
  }
}

export const priceCheckHabitUi = Object.freeze({
  AUTO_LEARNABLE_STAT_TYPES,
  HABIT_PIN_MODES,
  HABIT_SOURCES,
  formatRarityHabitLabel,
  formatRarityValueLabel,
  formatStateHabitLabel,
  formatStateValueLabel,
  formatStatTypeHabitLabel,
  makeRarityHabitKey,
  makeStateHabitKey,
  normalizeStatDisplayLabel,
  resolveHabitScope,
  resolveStatHabitKey,
  resolveStatTypeHabitKey,
  formatIdentityTooltip,
  formatPinButtonTitle,
  formatRarityFilterTooltip,
  formatStateFilterTooltip,
  nextPinMode
})
