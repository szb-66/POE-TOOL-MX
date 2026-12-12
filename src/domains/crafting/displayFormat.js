export const formatProbability = (value, digits = 3) => {
  const percent = Math.max(0, Number(value) || 0) * 100
  return `${percent.toFixed(digits)}%`
}

export const effectLines = (entry) => {
  return String(entry?.displayText || entry?.rolledText || entry?.text || '')
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

export const formatValueRanges = (ranges = []) => {
  return ranges.map((range) => `[${range.min}-${range.max}]`).join(' 到 ')
}

export const affixTierSummary = (affix) => {
  if (!affix) return ''
  if (affix.unmapped || affix.source === 'unmapped') return '未映射（只读）'
  if (affix.veiled) return affix.displayName || affix.name || '未揭露'
  const rawName = String(affix.displayTierName || affix.tierName || affix.displayName || affix.name || '').trim()
  const tierLabel = /^T\d+\b/.test(rawName)
    ? rawName
    : (affix.tier != null ? `T${affix.tier} ${rawName}`.trim() : rawName)
  const ranges = formatValueRanges(affix.valueRanges || affix.values || [])
  return ranges ? `${tierLabel} ${ranges}` : tierLabel
}

export const affixCompactMeta = (affix) => {
  if (!affix) return ''
  if (affix.unmapped || affix.source === 'unmapped') return '导入未映射 · 占真实词缀位'
  if (affix.veiled) return '未揭露占位'
  const parts = []
  const rawTier = String(affix.displayTierName || affix.tierName || '').trim()
  const rawModName = String(affix.displayName || affix.name || '').trim()
  // Avoid repeating long stat templates containing '#' that duplicate the rolled text above
  const modName = rawModName.includes('#') ? '' : rawModName
  if (rawTier) {
    parts.push(rawTier)
    if (modName && !rawTier.includes(modName) && modName !== rawTier) parts.push(modName)
  } else if (affix.tier != null) {
    parts.push(`T${affix.tier}${modName ? ` ${modName}` : ''}`)
  } else if (modName) {
    parts.push(modName)
  }
  const ranges = formatValueRanges(affix.valueRanges || affix.values || [])
  if (ranges) parts.push(ranges)
  return parts.join(' · ')
}

export const rolledTextWithRanges = (entry) => {
  let text = String(entry?.displayText || entry?.rolledText || entry?.text || '')
  const values = entry?.displayValues || entry?.rolledValues || []
  const ranges = entry?.valueRanges || entry?.values || []
  values.forEach((value, index) => {
    const range = ranges[index]
    if (!range || Number(range.min) === Number(range.max)) return
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`(?<![\\d.])${escaped}(?![\\d.])`), `${value}(${range.min}-${range.max})`)
  })
  return text
}

export const affixDiffSignature = (affix) => {
  if (!affix) return ''
  const vals = Array.isArray(affix.rolledValues) ? affix.rolledValues.join(',') : ''
  return `${affix.affixType || ''}|${affix.tierId || affix.optionId || affix.modifierId || affix.text || ''}|${vals}|${affix.fractured ? 1 : 0}|${affix.veiled ? 1 : 0}|${affix.source || ''}`
}

export const formatDps = (value) => {
  const num = Number(value) || 0
  return num >= 100 ? num.toFixed(1) : num.toFixed(2)
}
