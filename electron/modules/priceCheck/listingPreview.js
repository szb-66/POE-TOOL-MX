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
  percentile: { cn: '基底防御', tw: '基底防禦', en: 'Base %' },
  mapTier: { cn: '地图阶级', tw: '地圖階級', en: 'Tier' },
  iiq: { cn: '数量', tw: '數量', en: 'IIQ' },
  iir: { cn: '稀有度', tw: '稀有度', en: 'IIR' },
  packSize: { cn: '怪群', tw: '怪群', en: 'Pack' },
  gemLevel: { cn: '宝石等级', tw: '寶石等級', en: 'Level' },
  stackSize: { cn: '堆叠', tw: '堆疊', en: 'Stack' }
})

const AFFIX_LABELS = Object.freeze({
  prefix: { cn: '前缀', tw: '前綴', en: 'P' },
  suffix: { cn: '后缀', tw: '後綴', en: 'S' },
  crafted: { cn: '工艺', tw: '工藝', en: 'Craft' }
})

const REQUIREMENT_KEY_LABELS = Object.freeze({
  level: { cn: '等级', tw: '等級', en: 'Level' },
  等级: { cn: '等级', tw: '等級', en: 'Level' },
  等級: { cn: '等级', tw: '等級', en: 'Level' },
  str: { cn: '力量', tw: '力量', en: 'Str' },
  strength: { cn: '力量', tw: '力量', en: 'Str' },
  力量: { cn: '力量', tw: '力量', en: 'Str' },
  dex: { cn: '敏捷', tw: '敏捷', en: 'Dex' },
  dexterity: { cn: '敏捷', tw: '敏捷', en: 'Dex' },
  敏捷: { cn: '敏捷', tw: '敏捷', en: 'Dex' },
  int: { cn: '智慧', tw: '智慧', en: 'Int' },
  intelligence: { cn: '智慧', tw: '智慧', en: 'Int' },
  智慧: { cn: '智慧', tw: '智慧', en: 'Int' },
  class: { cn: '职业', tw: '職業', en: 'Class' },
  职业: { cn: '职业', tw: '職業', en: 'Class' },
  職業: { cn: '职业', tw: '職業', en: 'Class' }
})

const BINDING_EXACT_LABELS = Object.freeze({
  'account-bound': { cn: '账号绑定', tw: '帳號綁定', en: 'Account-bound' },
  '账号绑定': { cn: '账号绑定', tw: '帳號綁定', en: 'Account-bound' },
  '帳號綁定': { cn: '账号绑定', tw: '帳號綁定', en: 'Account-bound' },
  'cannot be traded or modified': { cn: '无法被交易或修改属性', tw: '無法被交易或修改屬性', en: 'Cannot be traded or modified' },
  '无法被交易或修改属性': { cn: '无法被交易或修改属性', tw: '無法被交易或修改屬性', en: 'Cannot be traded or modified' },
  '無法被交易或修改屬性': { cn: '无法被交易或修改属性', tw: '無法被交易或修改屬性', en: 'Cannot be traded or modified' }
})

const CLASSIC_INFLUENCE_KEYS = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']

const MOD_GROUP_SPECS = Object.freeze([
  { type: 'enchant', itemField: 'enchantMods', extKey: 'enchant' },
  { type: 'implicit', itemField: 'implicitMods', extKey: 'implicit' },
  { type: 'utility', itemField: 'utilityMods', extKey: 'utility' },
  { type: 'fractured', itemField: 'fracturedMods', extKey: 'fractured' },
  { type: 'explicit', itemField: 'explicitMods', extKey: 'explicit' },
  { type: 'veiled', itemField: 'veiledMods', extKey: 'veiled' },
  { type: 'mutated', itemField: 'mutatedMods', extKey: 'mutated' },
  { type: 'crafted', itemField: 'craftedMods', extKey: 'crafted' },
  { type: 'scourge', itemField: 'scourgeMods', extKey: 'scourge' },
  { type: 'crucible', itemField: 'crucibleMods', extKey: 'crucible' }
])

const CJK_PATTERN = /[\u3400-\u9fff]/u
const REDUCED_SIGN_PATTERN = /(?:\breduced\b|\bless\b|降低|减少|減少|总降|總降)/i
const NUMBER_TOKEN_PATTERN = /[+-]?\d+(?:\.\d+)?/g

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

export function normalizeTradeStatId(hash) {
  const raw = String(hash || '').trim()
  if (!raw) return ''
  return raw.startsWith('stat.') ? raw.slice(5) : raw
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

function formatNumericValue(num) {
  return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)))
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

function displayLines(value) {
  return (Array.isArray(value) ? value : [value])
    .filter(line => typeof line === 'string')
    .map(cleanTradeDisplayText)
    .filter(Boolean)
}

function localizeRequirementKey(rawName, lang, locCtx) {
  const cleaned = cleanTradeDisplayText(rawName)
  if (!cleaned) return ''
  const canonicalKey = cleaned.replace(/\s*[:：]\s*$/, '').trim().toLowerCase()
  const mapped = REQUIREMENT_KEY_LABELS[canonicalKey]
  if (mapped) return mapped[lang] || mapped.cn
  if (locCtx?.localize && lang !== 'en') {
    const hostHit = locCtx.listingLocalizer?.localizeRequirementTerm?.(cleaned, { locale: lang })
    if (hostHit && hostHit !== cleaned) return hostHit
    const fallback = localizeTextLine(cleaned, {
      ...locCtx,
      tables: ['heistjobs', 'characters', 'npcs', 'clientstrings']
    })
    if (fallback && fallback !== cleaned) return fallback
  }
  return cleaned.replace(/\s*[:：]\s*$/, '').trim()
}

function localizeRequirementValue(rawVal, lang, locCtx) {
  const cleaned = cleanTradeDisplayText(rawVal)
  if (!cleaned) return ''
  if (/^[+-]?\d+(?:\.\d+)?%?$/.test(cleaned)) return cleaned
  if (locCtx?.localize && lang !== 'en') {
    const hostHit = locCtx.listingLocalizer?.localizeRequirementTerm?.(cleaned, { locale: lang })
    if (hostHit && hostHit !== cleaned) return hostHit
    const fallback = localizeTextLine(cleaned, {
      ...locCtx,
      tables: ['heistjobs', 'characters', 'npcs', 'clientstrings']
    })
    if (fallback && fallback !== cleaned) return fallback
  }
  return cleaned
}

function formatRequirementRow(row, lang, locCtx) {
  const rawName = cleanTradeDisplayText(row?.name)
  if (!rawName) return null
  const values = Array.isArray(row?.values) ? row.values : []
  const cleanedValues = values
    .map((pair) => cleanTradeDisplayText(Array.isArray(pair) ? pair[0] : pair))
    .filter(Boolean)

  // displayMode === 3 或含 {0} 占位符模板（例如赏金猎人「Level {0} in {1}」->「欺诈（等级2）」）
  if (Number(row?.displayMode) === 3 || /\{\d+\}/.test(rawName)) {
    let template = rawName
    if (locCtx?.localize && lang !== 'en') {
      const tplHit = locCtx.listingLocalizer?.localizeRequirementTemplate?.(rawName, { locale: lang })
        || localizeTextLine(rawName, { ...locCtx, tables: ['clientstrings'] })
      if (tplHit && tplHit !== rawName) template = tplHit
    }
    const localizedArgs = cleanedValues.map((val) => localizeRequirementValue(val, lang, locCtx))
    const rendered = template
      .replace(/\{(\d+)\}/g, (token, idxStr) => {
        const idx = Number(idxStr)
        return localizedArgs[idx] != null ? localizedArgs[idx] : token
      })
      .replace(/^(?:Requires\s+|需要\s*)/i, '')
      .trim()
    if (rendered) {
      return { name: rendered, value: '' }
    }
  }

  // 纯文本需求（无 values），如「欺诈（等级 2）」或「Level 2 in Deception」
  if (!cleanedValues.length) {
    let text = rawName
    if (locCtx?.localize && lang !== 'en') {
      const heistMatch = rawName.match(/^Level\s+(\d+)\s+in\s+(.+)$/i)
      if (heistMatch) {
        const job = localizeRequirementValue(heistMatch[2], lang, locCtx)
        const tpl = locCtx.listingLocalizer?.localizeRequirementTemplate?.('Level {0} in {1}', { locale: lang })
          || localizeTextLine('Level {0} in {1}', { ...locCtx, tables: ['clientstrings'] })
        if (tpl && tpl !== 'Level {0} in {1}' && job) {
          text = tpl.replace(/\{0\}/g, heistMatch[1]).replace(/\{1\}/g, job)
        }
      }
      if (text === rawName) {
        const localized = localizeRequirementValue(rawName, lang, locCtx)
        if (localized && localized !== rawName) text = localized
      }
    }
    return { name: text, value: '' }
  }

  const name = localizeRequirementKey(rawName, lang, locCtx)
  const value = cleanedValues
    .map((val) => localizeRequirementValue(val, lang, locCtx))
    .filter(Boolean)
    .join(' / ')
  if (!name) return null
  return { name, value }
}

function localizeFlavourLines(lines, { localize = false, language = 'cn', resolver = null, listingLocalizer = null } = {}) {
  if (!lines.length || !localize || language === 'en') return lines
  if (listingLocalizer?.localizeFlavourText) {
    try {
      const hit = listingLocalizer.localizeFlavourText(lines, { locale: language })
      if (Array.isArray(hit) && hit.length && hit.join('\n') !== lines.join('\n')) {
        return hit
      }
    } catch { /* 安全回退 */ }
  }
  if (resolver && typeof resolver.localize === 'function') {
    try {
      const joined = lines.join('\n')
      const whole = resolver.localize(joined, { locale: language, tables: ['flavourtext'] })
      if (whole && whole !== joined) {
        return displayLines(whole.split(/\r?\n/))
      }
      const perLine = lines.map((line) => {
        const translated = resolver.localize(line, { locale: language, tables: ['flavourtext'] })
        return translated || line
      })
      if (perLine.join('\n') !== joined) return perLine
    } catch { /* 安全回退 */ }
  }
  return lines
}

function localizeReminderLine(note, { localize = false, language = 'cn', resolver = null, listingLocalizer = null } = {}) {
  if (!note || !localize || language === 'en') return note
  if (listingLocalizer?.localizeReminderText) {
    try {
      const hit = listingLocalizer.localizeReminderText(note, { locale: language })
      if (hit && hit !== note) return hit
    } catch { /* 安全回退 */ }
  }
  if (resolver && typeof resolver.localize === 'function') {
    try {
      const direct = resolver.localize(note, { locale: language, tables: ['remindertext'] })
      if (direct && direct !== note) return direct
      const wrapped = /^[（(][\s\S]+[）)]$/u.test(note) ? note : `(${note})`
      if (wrapped !== note) {
        const wrappedHit = resolver.localize(wrapped, { locale: language, tables: ['remindertext'] })
        if (wrappedHit && wrappedHit !== wrapped) {
          return wrappedHit.replace(/^[（(]([\s\S]+)[）)]$/u, '$1').trim() || wrappedHit
        }
      }
    } catch { /* 安全回退 */ }
  }
  return note
}

function localizeAffixName(name, { localize = false, language = 'cn', resolver = null, listingLocalizer = null } = {}) {
  if (!name || !localize || language === 'en') return name
  if (listingLocalizer?.localizeModName) {
    try {
      const hit = listingLocalizer.localizeModName(name, { locale: language })
      if (hit && hit !== name) return hit
    } catch { /* 安全回退 */ }
  }
  if (resolver && typeof resolver.localize === 'function') {
    try {
      const hit = resolver.localize(name, { locale: language, tables: ['mods'] })
      if (hit && hit !== name) return hit
    } catch { /* 安全回退 */ }
  }
  return name
}

// 只转发市集确实提供的展示字段，不根据账号、物品类别或腐化状态猜测绑定。
function listingDetails(item, { localize = false, language = 'cn', resolver = null, listingLocalizer = null } = {}) {
  const locCtx = { localize, language, resolver, listingLocalizer }
  const requirements = []
  for (const row of Array.isArray(item.requirements) ? item.requirements : []) {
    const formatted = formatRequirementRow(row, language, locCtx)
    if (formatted) requirements.push(formatted)
  }

  const bindingLabel = /^出售[获獲]得通[货貨](?:\s*[:：]\s*|$)/
  let bindingText = ''
  for (const prop of Array.isArray(item.properties) ? item.properties : []) {
    const cleanedName = cleanTradeDisplayText(prop?.name)
    if (!cleanedName) continue
    if (bindingLabel.test(cleanedName)) {
      const bindingValue = cleanedName.replace(bindingLabel, '').trim() || cleanTradeDisplayText(prop?.values?.[0]?.[0])
      if (bindingValue) {
        const prefix = cleanedName.split(/[:：]/)[0].trim()
        bindingText = `${prefix}：${bindingValue}`
        break
      }
    }
    const exactBinding = BINDING_EXACT_LABELS[cleanedName.toLowerCase()]
    if (exactBinding) {
      bindingText = exactBinding[language] || exactBinding.cn
      break
    }
  }

  const rawFlavourText = displayLines(item.flavourText)
  const flavourText = rawFlavourText.length && item.identified !== false
    ? localizeFlavourLines(rawFlavourText, locCtx)
    : []
  return {
    ...(requirements.length ? { requirements } : {}),
    ...(bindingText ? { bindingText } : {}),
    ...(flavourText.length ? { flavourText } : {})
  }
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
    if (!rows.length) {
      const mapTier = round0(extractPropertyNumber(props, [1], /^(?:Map Tier|地图阶级|地圖階級)$/i))
      if (mapTier) {
        push('mapTier', mapTier)
        const iiq = round0(extractPropertyNumber(props, [2], /^(?:Item Quantity|物品数量|物品數量)$/i))
        const iir = round0(extractPropertyNumber(props, [3], /^(?:Item Rarity|物品稀有度|物品稀有度)$/i))
        const pack = round0(extractPropertyNumber(props, [4], /^(?:Monster Pack Size|怪群数量|怪群大小|怪物群大小)$/i))
        if (iiq) push('iiq', `+${iiq}`, '%')
        if (iir) push('iir', `+${iir}`, '%')
        if (pack) push('packSize', `+${pack}`, '%')
      } else if (Number(item?.frameType) === 4) {
        const gemLevel = round0(extractPropertyNumber(props, [5], /^(?:Level|等级|等級)$/i))
        if (gemLevel) push('gemLevel', gemLevel)
      }
      if (!rows.length && Number(item?.stackSize) > 1) {
        const maxStack = Number(item?.maxStackSize) > 0 ? `/${Math.floor(item.maxStackSize)}` : ''
        rows.push({
          key: 'stackSize',
          label: STAT_LABELS.stackSize[lang] || STAT_LABELS.stackSize.cn,
          value: `${Math.floor(item.stackSize)}${maxStack}`
        })
      }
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
    for (let sourceIndex = 0; sourceIndex < rawList.length; sourceIndex += 1) {
      const entry = rawList[sourceIndex]
      if (typeof entry === 'string') {
        const rawText = cleanTradeDisplayText(entry)
        if (rawText) {
          buckets[spec.type].push({
            rawText,
            statId: '',
            mods: null,
            flags: null,
            domain: spec.type,
            sourceIndex
          })
        }
      } else if (entry && typeof entry.description === 'string') {
        const rawText = cleanTradeDisplayText(entry.description)
        if (!rawText) continue
        const flags = entry.flags && typeof entry.flags === 'object' ? entry.flags : entry
        const domain = String(entry.domain || '').toLowerCase()
        let targetType = spec.type
        if (spec.type === 'explicit') {
          if (flags.mutated === true || domain === 'mutated') targetType = 'mutated'
          else if (flags.fractured === true || domain === 'fractured') targetType = 'fractured'
          else if (flags.crafted === true || domain === 'crafted') targetType = 'crafted'
          else if (flags.crucible === true || domain === 'crucible') targetType = 'crucible'
          else if (flags.scourge === true || domain === 'scourge') targetType = 'scourge'
        }
        buckets[targetType].push({
          rawText,
          statId: normalizeTradeStatId(entry.hash),
          reminders: displayLines(entry.reminderText),
          mods: Array.isArray(entry.mods) ? entry.mods : null,
          flags,
          domain: domain || targetType,
          sourceIndex
        })
      }
    }
  }
  return buckets
}

function formatRangeText(low, high) {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return ''
  if (Math.abs(high - low) < 1e-9) return ''
  const sep = (low < 0 || high < 0) ? '~' : '-'
  return `${formatNumericValue(low)}${sep}${formatNumericValue(high)}`
}

function buildMagnitudeSlot(min, max) {
  const minNum = Number(min)
  const maxNum = Number(max)
  if (!Number.isFinite(minNum) || !Number.isFinite(maxNum)) return null
  const low = Math.min(minNum, maxNum)
  const high = Math.max(minNum, maxNum)
  const fixed = Math.abs(high - low) < 1e-9
  return {
    min: low,
    max: high,
    fixed,
    text: fixed ? '' : formatRangeText(low, high)
  }
}

function extractMagnitudeSlots(modObjects = [], statId = '') {
  const normalizedTarget = normalizeTradeStatId(statId)
  const perModSlots = []

  for (const mod of modObjects) {
    const mags = Array.isArray(mod?.magnitudes) ? mod.magnitudes : []
    const slots = []
    for (const mag of mags) {
      if (!mag) continue
      const magHash = normalizeTradeStatId(mag.hash)
      if (normalizedTarget && magHash && magHash !== normalizedTarget) continue
      const slot = buildMagnitudeSlot(mag.min, mag.max)
      if (slot) slots.push(slot)
    }
    if (slots.length) perModSlots.push(slots)
  }

  if (!perModSlots.length) return []

  // 若一条词缀由多个 mod 叠加同一属性（如纯物理% + 混合物理%），按槽位累加上下界
  if (perModSlots.length > 1) {
    const slotCount = perModSlots[0].length
    const sameShape = slotCount > 0 && perModSlots.every((slots) => slots.length === slotCount)
    if (sameShape) {
      const merged = []
      for (let i = 0; i < slotCount; i += 1) {
        let minSum = 0
        let maxSum = 0
        for (const slots of perModSlots) {
          minSum += slots[i].min
          maxSum += slots[i].max
        }
        const combined = buildMagnitudeSlot(minSum, maxSum)
        if (combined) merged.push(combined)
      }
      return merged
    }
  }

  return perModSlots.flat()
}

function inferCraftedAffix(modObjects = []) {
  for (const mod of modObjects) {
    const rawTier = String(mod?.tier || '').trim().toUpperCase()
    if (rawTier.startsWith('P')) return 'prefix'
    if (rawTier.startsWith('S')) return 'suffix'
  }
  for (const mod of modObjects) {
    const name = String(mod?.name || '').trim()
    if (!name) continue
    if (/^of\s+/i.test(name)) return 'suffix'
    return 'prefix'
  }
  return null
}

function extractTierMeta(modObjects = [], groupType = 'explicit', lang = 'cn') {
  const parsed = []
  for (const mod of modObjects) {
    const raw = String(mod?.tier || '').trim().toUpperCase()
    const match = raw.match(/^([PS])(\d+)$/)
    if (!match) continue
    parsed.push({
      affix: match[1] === 'P' ? 'prefix' : 'suffix',
      letter: match[1],
      rank: Number(match[2]),
      code: `${match[1]}${Number(match[2])}`
    })
  }

  if (groupType === 'crafted') {
    const craftedAffix = parsed[0]?.affix || inferCraftedAffix(modObjects)
    const craftWord = AFFIX_LABELS.crafted[lang] || AFFIX_LABELS.crafted.cn
    let badgeLabel = craftWord
    if (craftedAffix) {
      if (lang === 'en') {
        badgeLabel = craftedAffix === 'prefix' ? 'Prefix Craft' : 'Suffix Craft'
      } else {
        const affixWord = AFFIX_LABELS[craftedAffix][lang] || AFFIX_LABELS[craftedAffix].cn
        badgeLabel = `${affixWord}·${craftWord}`
      }
    }
    return {
      craftedAffix: craftedAffix || null,
      craftedBadgeLabel: badgeLabel
    }
  }

  if (!parsed.length) return null

  const prefixes = parsed.filter((item) => item.affix === 'prefix').sort((a, b) => a.rank - b.rank)
  const suffixes = parsed.filter((item) => item.affix === 'suffix').sort((a, b) => a.rank - b.rank)
  const bestRank = Math.min(...parsed.map((item) => item.rank))

  const formatSingleSide = (list, affix) => {
    const tierCodes = list.map((item) => `T${item.rank}`).join('+')
    if (lang === 'en') {
      return list.map((item) => item.code).join('+')
    }
    const word = AFFIX_LABELS[affix][lang] || AFFIX_LABELS[affix].cn
    return `${word} ${tierCodes}`
  }

  let affixType = 'mixed'
  let tier = ''
  let tierLabel = ''
  if (prefixes.length && !suffixes.length) {
    affixType = 'prefix'
    tier = prefixes.map((item) => item.code).join('+')
    tierLabel = formatSingleSide(prefixes, 'prefix')
  } else if (suffixes.length && !prefixes.length) {
    affixType = 'suffix'
    tier = suffixes.map((item) => item.code).join('+')
    tierLabel = formatSingleSide(suffixes, 'suffix')
  } else {
    affixType = 'mixed'
    tier = [...prefixes, ...suffixes].map((item) => item.code).join('+')
    tierLabel = `${formatSingleSide(prefixes, 'prefix')} / ${formatSingleSide(suffixes, 'suffix')}`
  }

  return {
    tier,
    tierLabel,
    tierRank: bestRank,
    affixType
  }
}

function computeSlotRollPercent(val, slot, textForSign = '') {
  if (!slot || slot.fixed || slot.max <= slot.min || !Number.isFinite(val)) return null
  const isReducedText = REDUCED_SIGN_PATTERN.test(textForSign)
  let candidate = val
  if (isReducedText && val > 0 && -val >= slot.min - 1e-6 && -val <= slot.max + 1e-6) {
    candidate = -val
  } else if (val > slot.max + 1e-6 && -val >= slot.min - 1e-6 && -val <= slot.max + 1e-6) {
    candidate = -val
  }
  if (candidate < slot.min - 1e-6 || candidate > slot.max + 1e-6) return null
  const ratio = (candidate - slot.min) / (slot.max - slot.min)
  return Math.round(Math.max(0, Math.min(1, ratio)) * 100)
}

function numberFitsSlot(num, slot, isReducedText) {
  if (!Number.isFinite(num) || !slot) return false
  const tol = Math.max(0.15, (slot.max - slot.min) * 0.25)
  if (num >= slot.min - tol && num <= slot.max + tol) return true
  if (isReducedText && -num >= slot.min - tol && -num <= slot.max + tol) return true
  if (slot.min < 0 && -num >= slot.min - tol && -num <= slot.max + tol) return true
  return false
}

function buildInlineRangeSegments(displayText, slots = [], rawText = '') {
  const text = String(displayText || '')
  if (!text || !slots.length) {
    return {
      segments: text ? [{ text }] : [],
      inlineText: text,
      rollPercent: null
    }
  }

  const matches = []
  for (const match of text.matchAll(NUMBER_TOKEN_PATTERN)) {
    const raw = match[0]
    const num = Number(raw)
    if (!Number.isFinite(num)) continue
    matches.push({
      index: match.index,
      end: match.index + raw.length,
      raw,
      num
    })
  }

  if (!matches.length) {
    return {
      segments: [{ text }],
      inlineText: text,
      rollPercent: null
    }
  }

  const signContext = `${rawText} ${text}`
  const isReducedText = REDUCED_SIGN_PATTERN.test(signContext)
  const bindings = new Map() // matchIndex -> slot

  if (matches.length === slots.length) {
    for (let i = 0; i < slots.length; i += 1) {
      bindings.set(i, slots[i])
    }
  } else if (matches.length > slots.length) {
    // 文本含固定描述数字（如“每 10 点力量提高 2%”）：按顺序优先绑定落在区间内的数值
    let searchStart = 0
    for (let s = 0; s < slots.length; s += 1) {
      const slot = slots[s]
      const remainingSlots = slots.length - 1 - s
      const maxCandidateIdx = matches.length - 1 - remainingSlots
      let chosen = -1
      for (let m = searchStart; m <= maxCandidateIdx; m += 1) {
        if (numberFitsSlot(matches[m].num, slot, isReducedText)) {
          chosen = m
          break
        }
      }
      if (chosen >= 0) {
        bindings.set(chosen, slot)
        searchStart = chosen + 1
      }
    }
  } else {
    // 数值数量少于槽位数量时，仅尝试按非固定槽位匹配
    const dynamicSlots = slots.filter((slot) => !slot.fixed && slot.text)
    if (dynamicSlots.length === matches.length) {
      for (let i = 0; i < matches.length; i += 1) {
        bindings.set(i, dynamicSlots[i])
      }
    } else {
      let searchStart = 0
      for (const slot of dynamicSlots) {
        let chosen = -1
        for (let m = searchStart; m < matches.length; m += 1) {
          if (numberFitsSlot(matches[m].num, slot, isReducedText)) {
            chosen = m
            break
          }
        }
        if (chosen >= 0) {
          bindings.set(chosen, slot)
          searchStart = chosen + 1
        }
      }
    }
  }

  const segments = []
  const rollPercents = []
  let cursor = 0

  for (let mIdx = 0; mIdx < matches.length; mIdx += 1) {
    const slot = bindings.get(mIdx)
    if (!slot || slot.fixed || !slot.text) continue
    const match = matches[mIdx]
    const slotRoll = computeSlotRollPercent(match.num, slot, signContext)
    if (slotRoll != null) rollPercents.push(slotRoll)

    if (match.end > cursor) {
      segments.push({ text: text.slice(cursor, match.end) })
    }
    segments.push({
      text: `(${slot.text})`,
      isRange: true,
      ...(slotRoll != null ? { rollPercent: slotRoll } : {})
    })
    cursor = match.end
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) })
  }
  if (!segments.length) {
    segments.push({ text })
  }

  const avgRoll = rollPercents.length
    ? Math.round(rollPercents.reduce((sum, r) => sum + r, 0) / rollPercents.length)
    : null

  return {
    segments,
    inlineText: segments.map((seg) => seg.text).join(''),
    rollPercent: avgRoll
  }
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildCatalogStatMatcherMap(catalog) {
  const map = new Map()
  const stats = Array.isArray(catalog?.stats) ? catalog.stats : []
  const register = (id, template) => {
    const cleanId = normalizeTradeStatId(id)
    const cleanTemplate = cleanTradeDisplayText(template)
    if (!cleanId || !cleanTemplate) return
    const regexStr = `^${escapeRegExp(cleanTemplate).replace(/\\#/g, '[+-]?\\d+(?:\\.\\d+)?')}$`
    try {
      const regex = new RegExp(regexStr, 'i')
      if (!map.has(cleanId)) map.set(cleanId, [])
      map.get(cleanId).push(regex)
    } catch { /* 忽略异常模板 */ }
  }
  for (const stat of stats) {
    if (stat?.id && stat?.text) {
      register(stat.id, stat.text)
    }
    if (stat?.ids && typeof stat.ids === 'object' && Array.isArray(stat.matchers)) {
      for (const rawId of Object.values(stat.ids)) {
        const id = String(rawId || '').split('|')[0]
        for (const matcher of stat.matchers) {
          register(id, matcher)
        }
      }
    }
  }
  return map
}

function alignLegacyHashesForLines(entries, groupHashes, catalogMatcherMap) {
  if (!Array.isArray(groupHashes) || !groupHashes.length) return new Array(entries.length).fill(null)
  if (groupHashes.length === entries.length) return groupHashes

  const aligned = new Array(entries.length).fill(null)
  const usedHashIndices = new Set()

  // 先用 catalog 模板精准匹配每行对应的 hashEntry
  if (catalogMatcherMap?.size) {
    for (let i = 0; i < entries.length; i += 1) {
      const rawText = entries[i].rawText
      for (let h = 0; h < groupHashes.length; h += 1) {
        if (usedHashIndices.has(h)) continue
        const hashEntry = groupHashes[h]
        const statId = normalizeTradeStatId(hashEntry?.[0])
        const patterns = catalogMatcherMap.get(statId)
        if (!patterns?.length) continue
        if (patterns.some((re) => re.test(rawText))) {
          aligned[i] = hashEntry
          usedHashIndices.add(h)
          break
        }
      }
    }
  }
  return aligned
}

function localizeTextLine(text, { localize = false, language = 'cn', resolver = null, listingLocalizer = null, tables = null, ids = null } = {}) {
  if (!localize || !text || language === 'en') return text
  if (listingLocalizer) {
    try {
      const translated = listingLocalizer.localizeMod(text, {
        locale: language,
        ...(tables ? { tables } : {}),
        ...(ids ? { ids } : {})
      })
      if (translated && translated !== text) return translated
    } catch { /* 安全回退 resolver */ }
  }
  if (!resolver || typeof resolver.localize !== 'function') return text
  try {
    const opts = {
      locale: language,
      ...(tables ? { tables } : {}),
      ...(ids ? { ids } : {})
    }
    const direct = resolver.localize(text, opts)
    if (direct && direct !== text) return direct
    if (text.includes('\n')) {
      const parts = text.split('\n').map((part) => {
        const translated = resolver.localize(part, opts)
        return translated || part
      })
      return parts.join('\n')
    }
  } catch {
    // 国际服汉化回填异常时安全回退原文，绝不阻塞查价结果展示
  }
  return text
}

function detectTwoTonedBootsMetadataId(item) {
  const ext = item?.extended && typeof item.extended === 'object' ? item.extended : {}
  const props = Array.isArray(item?.properties) ? item.properties : []
  const ar = round0(ext.ar ?? extractPropertyNumber(props, [16], /^(?:Armour|护甲|護甲)$/i)) || 0
  const ev = round0(ext.ev ?? extractPropertyNumber(props, [17], /^(?:Evasion Rating|闪避值|閃避值)$/i)) || 0
  const es = round0(ext.es ?? extractPropertyNumber(props, [18], /^(?:Energy Shield|能量护盾|能量護盾)$/i)) || 0

  if (ev > 0 && es > 0 && ar === 0) return 'Metadata/Items/Armours/Boots/BootsAtlas1'
  if (ar > 0 && ev > 0 && es === 0) return 'Metadata/Items/Armours/Boots/BootsAtlas2'
  if (ar > 0 && es > 0 && ev === 0) return 'Metadata/Items/Armours/Boots/BootsAtlas3'

  const implicits = Array.isArray(item?.implicitMods) ? item.implicitMods : []
  const implicitText = implicits
    .map((m) => cleanTradeDisplayText(typeof m === 'string' ? m : m?.description))
    .join(' ')
  if (/Cold\s+and\s+Lightning|冰霜[与與和]闪电|冰霜[与與和]閃電/i.test(implicitText)) {
    return 'Metadata/Items/Armours/Boots/BootsAtlas1'
  }
  if (/Fire\s+and\s+Cold|火焰[与與和]冰霜/i.test(implicitText)) {
    return 'Metadata/Items/Armours/Boots/BootsAtlas2'
  }
  if (/Fire\s+and\s+Lightning|火焰[与與和]闪电|火焰[与與和]閃電/i.test(implicitText)) {
    return 'Metadata/Items/Armours/Boots/BootsAtlas3'
  }

  const icon = String(item?.icon || '')
  if (/TwoTonedBoots3B\.png/i.test(icon)) return 'Metadata/Items/Armours/Boots/BootsAtlas3'
  if (/TwoTonedBoots2B\.png/i.test(icon)) return 'Metadata/Items/Armours/Boots/BootsAtlas2'
  if (/TwoTonedBoots\.png/i.test(icon)) return 'Metadata/Items/Armours/Boots/BootsAtlas1'
  return null
}

function localizeBaseType(rawText, item, { localize = false, language = 'cn', resolver = null, listingLocalizer = null } = {}) {
  if (!localize || !rawText || language === 'en') return rawText
  if (!listingLocalizer && !resolver) return rawText

  // 1. 异色鞋 (Two-Toned Boots) 三种底材变体精确消歧优先于泛化主干
  if (/^Two-Toned Boots$/i.test(rawText)) {
    const metadataId = detectTwoTonedBootsMetadataId(item)
    if (metadataId) {
      const exact = listingLocalizer?.localizeBaseType?.(rawText, { locale: language, ids: [metadataId] })
        || localizeTextLine(rawText, {
          localize,
          language,
          resolver,
          tables: ['baseitemtypes'],
          ids: [metadataId]
        })
      if (exact && exact !== rawText) {
        return exact.replace(/\s*\(/g, '（').replace(/\)/g, '）')
      }
    }
    const generic = localizeTextLine(rawText, { localize, language, resolver, listingLocalizer, tables: ['achievementitems'] })
    if (generic && generic !== rawText) return generic
  }

  // 2. 宿主侧高性能底材查表（支持前缀/阶数拆解，且兼容旧云端规则包）
  if (listingLocalizer) {
    try {
      const hostBase = listingLocalizer.localizeBaseType(rawText, { locale: language })
      if (hostBase && hostBase !== rawText) return hostBase
    } catch { /* 安全回退 */ }
  }

  // 3. 常规精确查表
  const direct = localizeTextLine(rawText, { localize, language, resolver, tables: ['baseitemtypes'] })
  if (direct && direct !== rawText) return direct

  // 4. 通用多候选底材回退（例如带尾空格重复项或同主干多括号变体）
  if (typeof resolver?.aliasesFor === 'function') {
    try {
      const aliases = resolver.aliasesFor(rawText)
        .map((a) => String(a || '').trim())
        .filter((a) => a && a !== rawText && CJK_PATTERN.test(a))
      const unique = [...new Set(aliases)]
      if (unique.length === 1) return unique[0]
      if (unique.length > 1) {
        const stripped = [...new Set(unique.map((a) => a.replace(/\s*[（(][^()（）]+[）)]$/u, '').trim()).filter(Boolean))]
        if (stripped.length === 1) return stripped[0]
        // 同时存在简/繁共同主干时按目标语言优先选择（例如“异色鞋”与“異色鞋”）
        const exactBase = stripped.find((s) => unique.includes(s))
        if (exactBase && language === 'cn') return exactBase
      }
    } catch { /* 安全回退原文 */ }
  }

  return rawText
}

function isCorruptedImplicitEntry(item, spec, entry, modObjects = []) {
  if (spec?.type !== 'implicit') return false
  if (entry?.flags?.corrupted === true) return true
  const entryDomain = String(entry?.domain || '').trim().toLowerCase()
  if (entryDomain === 'corrupted' || entryDomain === 'vaal') return true
  if (!item?.corrupted) return false

  for (const mod of modObjects) {
    if (!mod || typeof mod !== 'object') continue
    if (mod.corrupted === true || mod.flags?.corrupted === true) return true
    const modDomain = String(mod.domain || '').trim().toLowerCase()
    if (modDomain === 'corrupted' || modDomain === 'vaal') return true
    const tier = String(mod.tier || '').trim()
    const name = cleanTradeDisplayText(mod.name)
    if (/^C\d*$/i.test(tier)) return true
    if (/corrupt|vaal|腐化|汙染|污染/i.test(`${tier} ${name}`)) return true
    const isEldritchOrSynth = Boolean(item.synthesised)
      || Boolean(item.searing || item.tangled)
      || /^[PSE]\d+$/i.test(tier)
      || /eldritch|exarch|eater|searing|tangled|synth|焚界|灭界|滅界|忆境|追憶/i.test(name)
    if (!isEldritchOrSynth && Boolean(name)) return true
  }
  return false
}

function buildModGroups(item, { localize = false, language = 'cn', resolver = null, listingLocalizer = null, catalog = null } = {}) {
  const buckets = normalizeRawModEntries(item)
  const extMods = item?.extended?.mods && typeof item.extended.mods === 'object' ? item.extended.mods : {}
  const extHashes = item?.extended?.hashes && typeof item.extended.hashes === 'object' ? item.extended.hashes : {}
  let catalogMatcherMap = null

  const groups = []
  for (const spec of MOD_GROUP_SPECS) {
    const entries = buckets[spec.type]
    if (!entries.length) continue

    const groupExtMods = Array.isArray(extMods[spec.extKey]) ? extMods[spec.extKey] : []
    const groupHashes = Array.isArray(extHashes[spec.extKey]) ? extHashes[spec.extKey] : []
    const needsLegacyAlign = entries.some((entry) => !entry.mods && !entry.statId) && groupHashes.length > 0
    if (needsLegacyAlign && groupHashes.length !== entries.length && catalogMatcherMap === null) {
      catalogMatcherMap = buildCatalogStatMatcherMap(catalog)
    }
    const alignedHashes = needsLegacyAlign
      ? alignLegacyHashesForLines(entries, groupHashes, catalogMatcherMap)
      : []

    const mods = entries.map((entry, index) => {
      const hashEntry = alignedHashes[index]
      const statId = entry.statId || normalizeTradeStatId(hashEntry?.[0])

      // 优先使用新版官方 API 对象自带的 entry.mods；否则回退到旧版 extended.mods + extended.hashes
      let modObjects = []
      if (Array.isArray(entry.mods) && entry.mods.length) {
        modObjects = entry.mods
      } else {
        const modIndices = Array.isArray(hashEntry?.[1]) ? hashEntry[1] : []
        modObjects = modIndices
          .map((idx) => (Number.isInteger(idx) && idx >= 0 ? groupExtMods[idx] : null))
          .filter(Boolean)
      }

      const locCtx = { localize, language, resolver, listingLocalizer }
      const tierMeta = extractTierMeta(modObjects, spec.type, language)
      const slots = extractMagnitudeSlots(modObjects, statId)
      const displayText = localizeTextLine(entry.rawText, locCtx)
      const inline = buildInlineRangeSegments(displayText, slots, entry.rawText)
      const dynamicRanges = slots.filter((s) => !s.fixed && s.text).map((s) => s.text)
      const names = [...new Set(modObjects.flatMap(mod => displayLines(mod?.name)).map(name => localizeAffixName(name, locCtx)))]
      const reminders = entry.reminders?.length
        ? entry.reminders.map(note => localizeReminderLine(note, locCtx))
        : []
      const corruptedImplicit = isCorruptedImplicitEntry(item, spec, entry, modObjects)

      return {
        text: displayText,
        ...(names.length && item.identified !== false ? { affixNames: names } : {}),
        ...(reminders.length ? { reminders } : {}),
        ...(corruptedImplicit ? { corruptedImplicit: true } : {}),
        inlineText: inline.inlineText,
        segments: inline.segments,
        ...(displayText !== entry.rawText ? { rawText: entry.rawText } : {}),
        ...(statId ? { statId } : {}),
        ...(tierMeta?.tier ? { tier: tierMeta.tier } : {}),
        ...(tierMeta?.tierLabel ? { tierLabel: tierMeta.tierLabel } : {}),
        ...(tierMeta?.tierRank != null ? { tierRank: tierMeta.tierRank } : {}),
        ...(tierMeta?.affixType ? { affixType: tierMeta.affixType } : {}),
        ...(tierMeta?.craftedAffix ? { craftedAffix: tierMeta.craftedAffix } : {}),
        ...(tierMeta?.craftedBadgeLabel ? { craftedBadgeLabel: tierMeta.craftedBadgeLabel } : {}),
        ...(dynamicRanges.length ? { ranges: dynamicRanges } : {}),
        ...(inline.rollPercent != null ? { rollPercent: inline.rollPercent } : {})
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
  listingLocalizer = null,
  catalog = null,
  dcRate = null,
  fallbackCategory = ''
} = {}) {
  const item = entry?.item
  if (!item || typeof item !== 'object') return null

  const lang = resolveLang(language)
  const shouldLocalize = serverMode === 'international'
    && lang !== 'en'
    && (Boolean(listingLocalizer) || typeof localizationResolver?.localize === 'function')

  const rawName = cleanTradeDisplayText(item.name)
  const rawTypeLine = cleanTradeDisplayText(item.typeLine)
  const rawBaseType = cleanTradeDisplayText(item.baseType) || rawTypeLine

  const localizeItemName = (value) => {
    if (!value || !shouldLocalize) return value
    if (listingLocalizer) {
      try {
        const hit = listingLocalizer.localizeName(value, { locale: lang })
        if (hit && hit !== value) return hit
      } catch { /* 安全回退 */ }
    }
    return localizeTextLine(value, { localize: shouldLocalize, language: lang, resolver: localizationResolver, tables: ['words'] })
  }

  const name = rawName ? localizeItemName(rawName) : ''
  const typeLine = rawTypeLine
    ? localizeBaseType(rawTypeLine, item, { localize: shouldLocalize, language: lang, resolver: localizationResolver, listingLocalizer })
    : ''
  const baseType = rawBaseType
    ? localizeBaseType(rawBaseType, item, { localize: shouldLocalize, language: lang, resolver: localizationResolver, listingLocalizer })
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
    resolver: localizationResolver,
    listingLocalizer,
    catalog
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
    ...listingDetails(item, {
      localize: shouldLocalize,
      language: lang,
      resolver: localizationResolver,
      listingLocalizer
    }),
    ...(flags.length ? { flags } : {}),
    modGroups,
    ...(dust ? { dust } : {})
  }
}
