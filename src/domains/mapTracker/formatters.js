const MINUTE = 60_000
const HOUR = 3_600_000

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatTotalDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  if (totalSeconds === 0) return '0s'
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function formatNumber(value, decimals = 2) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '0'
  const abs = Math.abs(num)
  if (abs === 0) return '0'
  if (abs >= 1000) return num.toLocaleString('zh-CN', { maximumFractionDigits: 1 })
  if (decimals === 0 || Number.isInteger(num)) return String(Math.round(num))
  return num.toFixed(decimals).replace(/\.?0+$/, '')
}

/**
 * 按当前首选显示单位（divine / chaos）格式化金额。
 * 当 D:C 汇率不可用时自动回退为 C 显示。
 */
export function formatMoney(chaos, {
  unit = 'divine',
  chaosPerDivine = 0,
  signed = false,
  autoSmallChaos = false
} = {}) {
  const value = Number(chaos) || 0
  const rate = Number(chaosPerDivine) || 0
  const prefix = signed && value > 0 ? '+' : ''
  const useDivine = unit === 'divine' && rate > 0
  if (useDivine) {
    const divine = value / rate
    if (autoSmallChaos && Math.abs(value) > 0 && Math.abs(divine) < 0.25) {
      return `${prefix}${formatNumber(value, 1)} C`
    }
    return `${prefix}${formatNumber(divine, 2)} D`
  }
  return `${prefix}${formatNumber(value, Math.abs(value) < 10 ? 1 : 0)} C`
}

export function formatRatePerHour(chaosPerHour, { unit = 'divine', chaosPerDivine = 0 } = {}) {
  const value = Number(chaosPerHour) || 0
  if (value === 0) return unit === 'divine' && chaosPerDivine > 0 ? '0 D/h' : '0 C/h'
  return `${formatMoney(value, { unit, chaosPerDivine })}/h`
}

export function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

export function formatClockTime(value) {
  if (value == null) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatRelativeAge(iso, now = Date.now()) {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diff = Math.max(0, now - ts)
  if (diff < MINUTE) return '刚刚'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`
  if (diff < 24 * HOUR) return `${Math.floor(diff / HOUR)} 小时前`
  return formatDateTime(iso)
}

/**
 * 将本地日期范围 ['YYYY-MM-DD', 'YYYY-MM-DD'] 转换为精确的本地零点/末点 ISO 字符串，
 * 修复东八区拼 Z 导致的 8 小时偏移问题。
 */
export function localDateRangeToIso(dateRange) {
  if (!Array.isArray(dateRange) || dateRange.length !== 2 || !dateRange[0] || !dateRange[1]) {
    return { from: '', to: '' }
  }
  const parseDay = (text, endOfDay) => {
    const match = String(text).match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!match) return ''
    const date = endOfDay
      ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 999)
      : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0)
    return Number.isNaN(date.getTime()) ? '' : date.toISOString()
  }
  return {
    from: parseDay(dateRange[0], false),
    to: parseDay(dateRange[1], true)
  }
}

export function formatTierAndLevel(row = {}) {
  const parts = []
  if (Number.isInteger(row.mapTier)) parts.push(`T${row.mapTier}`)
  if (Number.isInteger(row.areaLevel)) parts.push(`Lv.${row.areaLevel}`)
  return parts.join(' · ') || '—'
}

export function formatEndReason(value) {
  return {
    manual: '手动结束',
    disabled: '关闭追踪',
    'next-map': '进入新地图',
    'app-exit': '应用退出',
    'area-left': '离开地图',
    disconnect: '游戏断线',
    'process-exit': '游戏退出',
    'session-changed': '切换会话'
  }[value] || value || '未记录'
}

export function itemDisplayName(item = {}) {
  const zh = String(item.zhName || '').trim()
  const en = String(item.name || item.baseType || '未知物品').trim()
  if (zh && zh !== en) return zh
  return en
}

export function itemSubLabel(item = {}) {
  const zh = String(item.zhName || '').trim()
  const en = String(item.name || '').trim()
  const variant = String(item.displayVariant || '').trim()
  const parts = []
  if (zh && en && zh !== en) parts.push(en)
  if (variant && variant !== en && variant !== zh) parts.push(variant)
  else if (item.baseType && item.baseType !== en && item.baseType !== zh) parts.push(item.baseType)
  return parts.join(' · ')
}
