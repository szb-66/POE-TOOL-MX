// The CN client formats several API strings differently from the fixed data:
// reference markup ("配置 [block_notable_2934|稳若泰山]"), full-width support
// suffixes ("赋予（辅）" vs "赋予(辅)"), support references inside modifiers, and
// cluster-jewel small passives that keep an English payload after a Chinese
// prefix. These are display-format differences, retried as variants before a
// value is reported as unknown.
const REFERENCE = /\[[^[\]|]*\|([^[\]]*)\]/gu

export const stripClientReferences = value => typeof value === 'string' ? value.replace(REFERENCE, '$1') : value

export const cleanClientMarkup = value => typeof value === 'string'
  ? stripClientReferences(value)
    .replace(/<[^>]+>\{([^}]+)\}/gu, '$1')
    .replace(/\[([^[\]|]+)\]/gu, '$1')
    .trim()
  : value

export function withPassiveNameVariants(translate, ambiguous = null) {
  return name => {
    if (typeof name !== 'string') return undefined
    const cleaned = cleanClientMarkup(name)
    if (ambiguous && (ambiguous.has(name) || ambiguous.has(cleaned))) return undefined
    const direct = translate(name)
    if (direct) return direct
    return cleaned && cleaned !== name ? translate(cleaned) : undefined
  }
}

export function withGemNameVariants(translate) {
  return name => {
    if (typeof name !== 'string') return undefined
    const direct = translate(name)
    if (direct) return direct
    const cleaned = cleanClientMarkup(name)
    const candidates = cleaned && cleaned !== name ? [cleaned, name] : [name]
    for (const candidate of candidates) {
      if (candidate !== name) {
        const cleanedHit = translate(candidate)
        if (cleanedHit) return cleanedHit
      }
      const halfWidth = candidate.replaceAll('（', '(').replaceAll('）', ')')
      if (halfWidth !== candidate) {
        const result = translate(halfWidth)
        if (result) return result
      }
      const fullWidth = candidate.replaceAll('(', '（').replaceAll(')', '）')
      if (fullWidth !== candidate) {
        const result = translate(fullWidth)
        if (result) return result
      }
    }
    return undefined
  }
}

// Some translated templates keep the client markup themselves, so the original
// text is always tried first and only an unmatched modifier is retried without it.
export function withReferenceFallback(translate) {
  return text => {
    const direct = translate(text)
    if (direct !== undefined) return direct
    if (typeof text !== 'string' || !text.includes('[') || !text.includes('|')) return undefined
    const stripped = stripClientReferences(text)
    return stripped === text ? undefined : translate(stripped)
  }
}

// Support references inside modifiers carry the localized gift suffix, while the
// reference table only stores the bare name ("法术图腾" rather than "法术图腾（辅）").
const GIFT_SUFFIX = /\s*[（(【](?:辅|强辅)】?[）)】]\s*$|\s*辅助$/u

export function withSupportNameVariants(translate) {
  return name => {
    if (typeof name !== 'string') return undefined
    const direct = translate(name)
    if (direct) return direct
    const cleaned = cleanClientMarkup(name)
    if (cleaned !== name) {
      const result = translate(cleaned)
      if (result) return result
    }
    const bare = cleaned.replace(GIFT_SUFFIX, '').trim()
    return bare === cleaned ? undefined : translate(bare)
  }
}

// Cluster jewels show the small-passive bonus as a Chinese prefix followed by the
// untranslated English stat; PoB expects the English "Added Small Passive Skills
// grant:" prefix instead of the Chinese one.
const SMALL_PASSIVE = /^增加的小天赋获得：(.+)$/u
const GRANTS_LEVEL_SKILL = /^赋予\s*(\d+)\s*级\s*(.+?)(?:技能)?$/u
const TIMELESS_MARKER = /范围[内中]的天赋被/u
const HAS_HAN = /\p{Script=Han}/u

export function normalizeTimelessJewelCandidates(text) {
  if (typeof text !== 'string' || !TIMELESS_MARKER.test(text)) return []
  // Compact spaces next to Han characters while preserving spaces around digits
  // (e.g. "用 123620 枚金币纪念 卡斯皮罗 范围内的天赋被 永恒帝国 抑制" ->
  //  "用 123620 枚金币纪念卡斯皮罗范围内的天赋被永恒帝国抑制").
  const compact = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/([\p{Script=Han}])[ \t]+(?=[\p{Script=Han}])/gu, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const splitMatch = /^(.+?)\s*(范围[内中]的天赋被.+)$/u.exec(compact)
  if (!splitMatch) return []
  const [, headRaw, tailRaw] = splitMatch
  const head = headRaw.trim()
  const tailVariants = new Set([tailRaw])
  if (tailRaw.includes('圣堂武僧')) tailVariants.add(tailRaw.replaceAll('圣堂武僧', '圣堂教团'))
  for (const t of [...tailVariants]) {
    if (t.includes('征服')) tailVariants.add(t.replaceAll('征服', '抑制'))
    if (t.includes('抑制')) tailVariants.add(t.replaceAll('抑制', '征服'))
  }
  for (const t of [...tailVariants]) {
    if (t.includes('范围内的')) tailVariants.add(t.replaceAll('范围内的', '范围中的'))
    if (t.includes('范围中的')) tailVariants.add(t.replaceAll('范围中的', '范围内的'))
  }
  const candidates = []
  for (const tail of tailVariants) {
    // cn-poe-utils templates have 0, 1, or 2 trailing spaces before \n depending on legion.
    candidates.push(`${head}\n${tail}`)
    candidates.push(`${head} \n${tail}`)
    candidates.push(`${head}  \n${tail}`)
    candidates.push(`${head} ${tail}`)
  }
  return [...new Set(candidates)]
}

export function durationVerbFallbackCandidates(text) {
  if (typeof text !== 'string') return []
  const candidates = []
  if (text.includes('持续时间缩短')) {
    candidates.push(text.replaceAll('持续时间缩短', '持续时间降低'))
    candidates.push(text.replaceAll('持续时间缩短', '持续时间减少'))
  }
  if (text.includes('持续时间延长')) {
    candidates.push(text.replaceAll('持续时间延长', '持续时间提高'))
    candidates.push(text.replaceAll('持续时间延长', '持续时间增加'))
  }
  return [...new Set(candidates.filter(candidate => candidate !== text))]
}

export function grantsSkillFallbackCandidates(text) {
  if (typeof text !== 'string') return null
  const match = GRANTS_LEVEL_SKILL.exec(text.trim())
  if (!match) return null
  const level = match[1]
  const skill = match[2].trim()
  if (!skill) return null
  return {
    level,
    skill,
    candidates: [...new Set([
      `赋予 ${level} 级${skill}技能`,
      `赋予 ${level} 级 ${skill}技能`,
      `赋予 ${level} 级${skill}`,
      `获得 ${level} 级的${skill}技能`,
      `获得 ${level} 级的${skill}`,
      `获得 ${level} 级的 ${skill} 技能`,
      `获得 ${level} 级的主动技能${skill}，且可被此道具上的技能石辅助`
    ].filter(candidate => candidate !== text))]
  }
}

export function clientModFallback(text, { translate, transSkill, textReplacements } = {}) {
  if (typeof text !== 'string' || !text) return undefined
  const stripped = stripClientReferences(text)
  const smallPassive = SMALL_PASSIVE.exec(stripped)
  if (smallPassive && !HAS_HAN.test(smallPassive[1])) {
    return `Added Small Passive Skills grant: ${smallPassive[1]}`
  }

  const tryTranslate = typeof translate === 'function' ? translate : null
  if (tryTranslate) {
    if (Array.isArray(textReplacements) && textReplacements.length) {
      for (const rule of textReplacements) {
        if (!rule || typeof rule.from !== 'string' || !rule.from || typeof rule.to !== 'string') continue
        for (const base of stripped !== text ? [text, stripped] : [text]) {
          if (!base.includes(rule.from)) continue
          const replaced = base.replaceAll(rule.from, rule.to)
          if (replaced !== base) {
            const hit = tryTranslate(replaced)
            if (hit !== undefined) return hit
          }
        }
      }
    }

    for (const candidate of normalizeTimelessJewelCandidates(stripped)) {
      const hit = tryTranslate(candidate)
      if (hit !== undefined) return hit
    }

    for (const candidate of durationVerbFallbackCandidates(stripped)) {
      const hit = tryTranslate(candidate)
      if (hit !== undefined) return hit
    }
  }

  const grants = grantsSkillFallbackCandidates(stripped)
  if (grants) {
    if (tryTranslate) {
      for (const candidate of grants.candidates) {
        const hit = tryTranslate(candidate)
        if (hit !== undefined) return hit
      }
    }
    if (typeof transSkill === 'function') {
      const translatedSkill = transSkill(grants.skill)
      if (translatedSkill && !HAS_HAN.test(translatedSkill) && !translatedSkill.endsWith(' Support')) {
        return `Grants Level ${grants.level} ${translatedSkill} Skill`
      }
    }
  }

  return undefined
}
