import { computeUniqueDustForTradeItem } from './disenchantDust.js'

const FRAME_RARITY_MAP = Object.freeze({
  0: 'normal',
  1: 'magic',
  2: 'rare',
  3: 'unique',
  4: 'gem',
  5: 'currency',
  6: 'card',
  9: 'unique'
})

const FLAG_LABELS = Object.freeze({
  corrupted: { cn: '已腐化', tw: '已汙染', en: 'Corrupted' },
  split: { cn: '已分裂', tw: '已分化', en: 'Split' },
  mirrored: { cn: '已复制', tw: '已複製', en: 'Mirrored' },
  synthesised: { cn: '忆境', tw: '追憶', en: 'Synthesised' },
  fractured: { cn: '破裂', tw: '破裂', en: 'Fractured' },
  unidentified: { cn: '未鉴定', tw: '未鑑定', en: 'Unidentified' },
  searing: { cn: '焚界', tw: '灼烙總督', en: 'Searing Exarch' },
  tangled: { cn: '灭界', tw: '吞噬天地', en: 'Eater of Worlds' },
  shaper: { cn: '塑界', tw: '塑者', en: 'Shaper' },
  elder: { cn: '裂界', tw: '尊師', en: 'Elder' },
  crusader: { cn: '圣战', tw: '聖戰', en: 'Crusader' },
  redeemer: { cn: '救赎', tw: '救贖', en: 'Redeemer' },
  hunter: { cn: '狩猎', tw: '狩獵', en: 'Hunter' },
  warlord: { cn: '督军', tw: '督軍', en: 'Warlord' }
})

const STAT_LABELS = Object.freeze({
  dps: { cn: '总 DPS', tw: '總 DPS', en: 'DPS' },
  pdps: { cn: '物理 DPS', tw: '物理 DPS', en: 'pDPS' },
  edps: { cn: '元素 DPS', tw: '元素 DPS', en: 'eDPS' },
  crit: { cn: '暴击率', tw: '暴擊率', en: 'Crit' },
  aps: { cn: '攻速', tw: '攻速', en: 'APS' },
  ar: { cn: '护甲', tw: '護甲', en: 'Armour' },
  ev: { cn: '闪避', tw: '閃避', en: 'Evasion' },
  es: { cn: '护盾', tw: '護盾', en: 'ES' },
  ward: { cn: '结界', tw: '保護', en: 'Ward' },
  percentile: { cn: '基底防御', tw: '基底防禦', en: 'Base %' }
})

const CLASSIC_INFLUENCE_KEYS = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']

const MOD_GROUP_SPECS = Object.freeze([
  { type: 'enchant', itemField: 'enchantMods', extKey: 'enchant' },
  { type: 'implicit', itemField: 'implicitMods', extKey: 'implicit' },
  { type: 'fractured', itemField: 'fracturedMods', extKey: 'fractured' },
  { type: 'explicit', itemField: 'explicitMods', extKey: 'explicit' },
  { type: 'mutated', itemField: 'mutatedMods', extKey: 'mutated' },
  { type: 'crafted', itemField: 'craftedMods', extKey: 'crafted' },
  { type: 'scourge', itemField: 'scourgeMods', extKey: 'scourge' },
  { type: 'crucible', itemField: 'crucibleMods', extKey: 'crucible' }
])

function resolveLang(language) {
  if (language === 'en' || language === 'tw' || language === 'cn') return language
  return 'cn'
}

export function cleanTradeDisplayText(value) {
  const str = String(value || '')
  if (!str) return ''
  return str
    .replace(/<<[^>]+>>/g, '')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/<[^<>]+>\{\{([^{}]*)\}\}/g, '$1')
    .replace(/<[^<>]+>\{([^{}]*)\}/g, '$1')
    .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .trim()
}

function round1(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.round(num * 10) / 10
}

function round0(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.round(num)
}

function extractQualityInfo(properties = []) {
  if (!Array.isArray(properties)) return { value: 0, label: '' }
  for (const prop of properties) {
    const rawName = cleanTradeDisplayText(prop?.name)
    const isQuality = Number(prop?.type) === 6
      || /^(?:Quality|品质|品質)(?:\s*[（(].*[）)])?$/i.test(rawName)
    if (!isQuality) continue
    const rawVal = cleanTradeDisplayText(prop?.values?.[0]?.[0])
    const match = rawVal.match(/\+?(\d+)\s*%?/)
    if (match) {
      const parsed = Number(match[1])
      if (Number.isFinite(parsed) && parsed >= 0) {
        return { value: parsed, label: rawName }
      }
    }
  }
  return { value: 0, label: '' }
}

function extractSocketsSummary(sockets = []) {
  if (!Array.isArray(sockets) || !sockets.length) return null
  const groupCounts = new Map()
  const parts = []
  let prevGroup = null
  for (const socket of sockets) {
    const group = Number(socket?.group ?? 0)
    const colour = String(socket?.sColour || socket?.attr || 'W').toUpperCase().slice(0, 1) || 'W'
    groupCounts.set(group, (groupCounts.get(group) || 0) + 1)
    if (prevGroup !== null) {
      parts.push(group === prevGroup ? '-' : ' ')
    }
    parts.push(colour)
    prevGroup = group
  }
  const maxLinks = Math.max(0, ...groupCounts.values())
  return {
    count: sockets.length,
    maxLinks,
    text: parts.join('')
  }
}

function extractPropertyNumber(properties = [], types = [], namePattern = null) {
  if (!Array.isArray(properties)) return null
  for (const prop of properties) {
    const typeMatch = types.length && types.includes(Number(prop?.type))
    const nameMatch = namePattern && namePattern.test(cleanTradeDisplayText(prop?.name))
    if (!typeMatch && !nameMatch) continue
    const raw = cleanTradeDisplayText(prop?.values?.[0]?.[0])
    const match = raw.match(/-?\d+(?:\.\d+)?/)
    if (match) {
      const parsed = Number(match[0])
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
  }
  return null
}

function extractStatsSummary(item, lang) {
  const ext = item?.extended && typeof item.extended === 'object' ? item.extended : {}
  const props = Array.isArray(item?.properties) ? item.properties : []
  const rows = []
  const push = (key, value, suffix = '') => {
    if (value == null || !(Number(value) > 0)) return
    rows.push({
      key,
      label: STAT_LABELS[key]?.[lang] || STAT_LABELS[key]?.cn || key,
      value: `${value}${suffix}`
    })
  }

  const dps = round1(ext.dps)
  const pdps = round1(ext.pdps)
  const edps = round1(ext.edps)
  if (dps) {
    if (pdps) push('pdps', pdps)
    if (edps) push('edps', edps)
    push('dps', dps)
    const crit = round1(extractPropertyNumber(props, [12], /^(?:Critical Strike Chance|攻击暴击率|暴擊率)$/i))
    const aps = round1(extractPropertyNumber(props, [13], /^(?:Attacks per Second|每秒攻击次数|每秒攻擊次數)$/i))
    if (crit) push('crit', crit, '%')
    if (aps) push('aps', aps)
  } else {
    const ar = round0(ext.ar ?? extractPropertyNumber(props, [16], /^(?:Armour|护甲|護甲)$/i))
    const ev = round0(ext.ev ?? extractPropertyNumber(props, [17], /^(?:Evasion Rating|闪避值|閃避值)$/i))
    const es = round0(ext.es ?? extractPropertyNumber(props, [18], /^(?:Energy Shield|能量护盾|能量護盾)$/i))
    const ward = round0(ext.ward ?? extractPropertyNumber(props, [54], /^(?:Ward|结界|保護)$/i))
    if (ar) push('ar', ar)
    if (ev) push('ev', ev)
    if (es) push('es', es)
    if (ward) push('ward', ward)
    const percentile = round0(ext.base_defence_percentile)
    if (percentile != null && (ar || ev || es || ward)) {
      push('percentile', percentile, '%')
    }
  }
  return rows
}

function extractFlags(item, lang) {
  const flags = []
  const push = (key, tone = 'neutral') => {
    flags.push({
      key,
      label: FLAG_LABELS[key]?.[lang] || FLAG_LABELS[key]?.cn || key,
      tone
    })
  }
  if (item?.identified === false) push('unidentified', 'danger')
  if (item?.corrupted) push('corrupted', 'danger')
  if (item?.duplicated || item?.mirrored) push('mirrored', 'info')
  if (item?.split) push('split', 'info')
  if (item?.fractured) push('fractured', 'warn')
  if (item?.synthesised) push('synthesised', 'info')
  if (item?.searing) push('searing', 'danger')
  if (item?.tangled) push('tangled', 'info')
  const influences = item?.influences && typeof item.influences === 'object' ? item.influences : null
  if (influences) {
    for (const key of CLASSIC_INFLUENCE_KEYS) {
      if (influences[key]) push(key, 'warn')
    }
  }
  return flags
}

function normalizeRawModEntries(item) {
  const buckets = Object.fromEntries(MOD_GROUP_SPECS.map((spec) => [spec.type, []]))
  for (const spec of MOD_GROUP_SPECS) {
    const rawList = item?.[spec.itemField]
    if (!Array.isArray(rawList)) continue
    for (const entry of rawList) {
      if (typeof entry === 'string') {
        const text = cleanTradeDisplayText(entry)
        if (text) buckets[spec.type].push(text)
      } else if (entry && typeof entry.description === 'string') {
        const text = cleanTradeDisplayText(entry.description)
        if (!text) continue
        let targetType = spec.type
        if (spec.type === 'explicit') {
          const flags = entry.flags && typeof entry.flags === 'object' ? entry.flags : entry
          const domain = String(entry.domain || '').toLowerCase()
          if (flags.mutated === true || domain === 'mutated') targetType = 'mutated'
          else if (flags.fractured === true || domain === 'fractured') targetType = 'fractured'
          else if (flags.crafted === true || domain === 'crafted') targetType = 'crafted'
          else if (flags.crucible === true || domain === 'crucible') targetType = 'crucible'
        }
        buckets[targetType].push(text)
      }
    }
  }
  return buckets
}

function formatRangePair(min, max) {
  const minNum = Number(min)
  const maxNum = Number(max)
  if (!Number.isFinite(minNum) || !Number.isFinite(maxNum)) return null
  if (Math.abs(minNum - maxNum) < 1e-9) return null
  const low = Math.min(minNum, maxNum)
  const high = Math.max(minNum, maxNum)
  const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))))
  return { min: low, max: high, text: `${fmt(low)}–${fmt(high)}` }
}

function extractTierLabel(modObjects = []) {
  const tiers = []
  for (const mod of modObjects) {
    const raw = String(mod?.tier || '').trim()
    if (!raw) continue
    // 常规装备词缀 tier 为 P1/S2/C1 等；传奇词缀多为空或单个 R，只保留有阶级意义的值
    if (/^[PSC]\d+$/i.test(raw)) {
      tiers.push(raw.toUpperCase())
    }
  }
  return [...new Set(tiers)].join('+')
}

function extractMagnitudesForHash(modObjects = [], statHash = '') {
  const matched = []
  for (const mod of modObjects) {
    const mags = Array.isArray(mod?.magnitudes) ? mod.magnitudes : []
    for (const mag of mags) {
      if (!mag || (statHash && mag.hash && mag.hash !== statHash)) continue
      matched.push(mag)
    }
  }
  if (!matched.length) return []

  // 若同一条复合词缀由多个 mod 叠加同一 hash（例如混合物理% + 纯物理%），累加其最小/最大边界
  if (modObjects.length > 1 && statHash && matched.length === modObjects.length) {
    let minSum = 0
    let maxSum = 0
    let valid = true
    for (const mag of matched) {
      const lo = Number(mag.min)
      const hi = Number(mag.max)
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        valid = false
        break
      }
      minSum += Math.min(lo, hi)
      maxSum += Math.max(lo, hi)
    }
    if (valid) {
      const merged = formatRangePair(minSum, maxSum)
      return merged ? [merged] : []
    }
  }

  const ranges = []
  for (const mag of matched) {
    const pair = formatRangePair(mag.min, mag.max)
    if (pair) ranges.push(pair)
  }
  return ranges
}

function computeRollPercent(text, ranges = []) {
  if (!ranges.length) return null
  const numbers = [...String(text || '').matchAll(/[+-]?\d+(?:\.\d+)?/g)]
    .map((m) => Number(m[0]))
    .filter((n) => Number.isFinite(n))
  if (!numbers.length) return null

  const ratios = []
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i]
    const val = numbers[i]
    if (val == null || range.max <= range.min) continue
    // 兼容官方“减少 X%”文案中数值取正而 magnitude 为负数的情况
    const candidateVal = (val > range.max && -val >= range.min && -val <= range.max) ? -val : val
    if (candidateVal < range.min - 1e-6 || candidateVal > range.max + 1e-6) continue
    const ratio = (candidateVal - range.min) / (range.max - range.min)
    ratios.push(Math.max(0, Math.min(1, ratio)))
  }
  if (!ratios.length) return null
  const avg = ratios.reduce((sum, r) => sum + r, 0) / ratios.length
  return Math.round(avg * 100)
}

function localizeTextLine(text, { localize = false, language = 'cn', resolver = null, tables = null } = {}) {
  if (!localize || !resolver || !text || language === 'en') return text
  try {
    const direct = resolver.localize(text, { locale: language, ...(tables ? { tables } : {}) })
    if (direct && direct !== text) return direct
    if (text.includes('\n')) {
      const parts = text.split('\n').map((part) => {
        const translated = resolver.localize(part, { locale: language, ...(tables ? { tables } : {}) })
        return translated || part
      })
      return parts.join('\n')
    }
  } catch {
    // 国际服汉化回填异常时安全回退原文，绝不阻塞查价结果展示
  }
  return text
}

function buildModGroups(item, { localize = false, language = 'cn', resolver = null } = {}) {
  const buckets = normalizeRawModEntries(item)
  const extMods = item?.extended?.mods && typeof item.extended.mods === 'object' ? item.extended.mods : {}
  const extHashes = item?.extended?.hashes && typeof item.extended.hashes === 'object' ? item.extended.hashes : {}

  const groups = []
  for (const spec of MOD_GROUP_SPECS) {
    const lines = buckets[spec.type]
    if (!lines.length) continue

    const groupExtMods = Array.isArray(extMods[spec.extKey]) ? extMods[spec.extKey] : []
    const groupHashes = Array.isArray(extHashes[spec.extKey]) ? extHashes[spec.extKey] : []
    const canAlignHashes = groupHashes.length === lines.length

    const mods = lines.map((rawText, index) => {
      const hashEntry = canAlignHashes && Array.isArray(groupHashes[index]) ? groupHashes[index] : null
      const statId = typeof hashEntry?.[0] === 'string' ? hashEntry[0] : ''
      const modIndices = Array.isArray(hashEntry?.[1]) ? hashEntry[1] : []
      const modObjects = modIndices
        .map((idx) => (Number.isInteger(idx) && idx >= 0 ? groupExtMods[idx] : null))
        .filter(Boolean)

      const tier = extractTierLabel(modObjects)
      const ranges = extractMagnitudesForHash(modObjects, statId)
      const rollPercent = computeRollPercent(rawText, ranges)
      const displayText = localizeTextLine(rawText, { localize, language, resolver })

      return {
        text: displayText,
        ...(displayText !== rawText ? { rawText } : {}),
        ...(statId ? { statId } : {}),
        ...(tier ? { tier } : {}),
        ...(ranges.length ? { ranges: ranges.map((r) => r.text) } : {}),
        ...(rollPercent != null ? { rollPercent } : {})
      }
    })

    groups.push({ type: spec.type, mods })
  }
  return groups
}

/**
 * 从官方 /api/trade/fetch 响应中的 entry.item 提取紧凑的挂单装备预览结构（0 额外请求）。
 */
export function buildListingItemPreview(entry, {
  serverMode = 'cn',
  language = 'cn',
  localizationResolver = null,
  dcRate = null,
  fallbackCategory = ''
} = {}) {
  const item = entry?.item
  if (!item || typeof item !== 'object') return null

  const lang = resolveLang(language)
  const shouldLocalize = serverMode === 'international' && lang !== 'en' && typeof localizationResolver?.localize === 'function'

  const rawName = cleanTradeDisplayText(item.name)
  const rawTypeLine = cleanTradeDisplayText(item.typeLine)
  const rawBaseType = cleanTradeDisplayText(item.baseType) || rawTypeLine

  const name = rawName
    ? localizeTextLine(rawName, { localize: shouldLocalize, language: lang, resolver: localizationResolver, tables: ['words'] })
    : ''
  const typeLine = rawTypeLine
    ? localizeTextLine(rawTypeLine, { localize: shouldLocalize, language: lang, resolver: localizationResolver, tables: ['baseitemtypes'] })
    : ''
  const baseType = rawBaseType
    ? localizeTextLine(rawBaseType, { localize: shouldLocalize, language: lang, resolver: localizationResolver, tables: ['baseitemtypes'] })
    : ''

  const frameType = Number.isInteger(Number(item.frameType)) ? Number(item.frameType) : 0
  const rarity = FRAME_RARITY_MAP[frameType] || 'normal'
  const qualityInfo = extractQualityInfo(item.properties)
  const sockets = extractSocketsSummary(item.sockets)
  const statsSummary = extractStatsSummary(item, lang)
  const flags = extractFlags(item, lang)
  const modGroups = buildModGroups(item, {
    localize: shouldLocalize,
    language: lang,
    resolver: localizationResolver
  })

  const price = entry?.listing?.price || {}
  const dust = computeUniqueDustForTradeItem(item, {
    priceAmount: price.amount,
    priceCurrency: price.currency,
    dcRate,
    fallbackCategory
  })

  const itemLevel = Number(item.ilvl) > 0 ? Math.floor(Number(item.ilvl)) : null
  const hasContent = Boolean(name || typeLine || modGroups.length || statsSummary.length || dust)
  if (!hasContent) return null

  return {
    frameType,
    rarity,
    ...(name ? { name } : {}),
    ...(typeLine ? { typeLine } : {}),
    ...(baseType && baseType !== typeLine ? { baseType } : {}),
    ...(itemLevel ? { itemLevel } : {}),
    ...(qualityInfo.value > 0 ? { quality: qualityInfo.value } : {}),
    ...(sockets ? { sockets } : {}),
    ...(statsSummary.length ? { statsSummary } : {}),
    ...(flags.length ? { flags } : {}),
    modGroups,
    ...(dust ? { dust } : {})
  }
}
