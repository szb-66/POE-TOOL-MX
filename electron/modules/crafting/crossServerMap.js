import { activeSeason, seasonAsset } from '../season.js'
import fs from 'node:fs'
import { toSimplifiedChinese } from '../localization/opencc.js'

const MAP_URL = new URL('../../assets/crafting-cross-server-map.json', import.meta.url)
const PRICE_CHECK_CATALOG_URL = seasonAsset('cn', 'trade', new URL('../priceCheck/catalog.json', import.meta.url))
const CLUSTER_NOTABLE_CN_PATTERN = /^其中\s*1\s*个增加的天赋为/
const CLUSTER_NOTABLE_EN_PATTERN = /^1 Added Passive Skill is /
const CJK_RE = /[\u3400-\u9fff]/u

function detectEnPolarity(text = '') {
  const lower = String(text || '').toLowerCase()
  const hasPos = /\b(?:increased|more|faster|additional)\b/.test(lower)
  const hasNeg = /\b(?:reduced|less|slower|decreased)\b/.test(lower)
  if (hasPos && !hasNeg) return 1
  if (hasNeg && !hasPos) return -1
  return 0
}

function detectCnPolarity(text = '') {
  const s = String(text || '')
  const hasPos = /加快|提高|增加|延长|总增|额外|更快/.test(s)
  const hasNeg = /减慢|降低|减少|缩短|总降|减缓|更慢/.test(s)
  if (hasPos && !hasNeg) return 1
  if (hasNeg && !hasPos) return -1
  return 0
}

function isOppositePolarity(enText = '', cnText = '') {
  const ep = detectEnPolarity(enText)
  const cp = detectCnPolarity(cnText)
  return ep !== 0 && cp !== 0 && ep === -cp
}

let cachedIndex = null

function cleanEffectPattern(text = '') {
  return String(text || '')
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+\-]#/g, '#')
    .replace(/#+/g, '#')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

export function compactEffectKey(text = '') {
  const cleaned = cleanEffectPattern(text)
  if (!cleaned) return ''
  const simplified = CJK_RE.test(cleaned)
    ? toSimplifiedChinese(cleaned, { from: 'tw', to: 'cn' })
    : cleaned
  return simplified
    .replace(/，/g, ',')
    .replace(/：/g, ':')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/([+\-])#/g, '#')
    .split('\n')
    .map((line) => line
      // Collapse whitespace next to CJK characters, #, %, or punctuation while keeping spaces between Latin words
      .replace(/([\u3400-\u9fff#%:,()\-+])\s+/gu, '$1')
      .replace(/\s+([\u3400-\u9fff#%:,()\-+])/gu, '$1')
      .replace(/\s+/g, ' ')
      .trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

function generateCnPatternVariants(text = '') {
  const cleaned = cleanEffectPattern(text)
  if (!cleaned || !CJK_RE.test(cleaned)) return []
  const simplified = toSimplifiedChinese(cleaned, { from: 'tw', to: 'cn' })
  const out = new Set([cleaned, simplified])
  const seed = [...out]
  for (const s of seed) {
    // 1. 仅限全局「所有...技能石等级」语境下的「主动」词序与省略变体（绝不触碰辅助技能石/插槽中技能石）
    if (/^所有/.test(s) && /技能石等级/.test(s) && !/辅助|召唤灵体/.test(s)) {
      if (/主动法术技能石等级/.test(s)) {
        out.add(s.replace(/主动法术技能石等级/g, '法术主动技能石等级'))
        out.add(s.replace(/主动法术技能石等级/g, '法术技能石等级'))
      } else if (/法术主动技能石等级/.test(s)) {
        out.add(s.replace(/法术主动技能石等级/g, '主动法术技能石等级'))
        out.add(s.replace(/法术主动技能石等级/g, '法术技能石等级'))
      } else if (/法术技能石等级/.test(s)) {
        out.add(s.replace(/法术技能石等级/g, '法术主动技能石等级'))
        out.add(s.replace(/法术技能石等级/g, '主动法术技能石等级'))
      } else if (/主动技能石等级/.test(s)) {
        out.add(s.replace(/主动技能石等级/g, '技能石等级'))
      } else {
        out.add(s.replace(/技能石等级/g, '主动技能石等级'))
      }
    }
    // 2. 国服官中/台服简中常见同义措辞
    if (/冰冷抗性/.test(s)) out.add(s.replace(/冰冷抗性/g, '冰霜抗性'))
    if (/全域暴击加成/.test(s)) out.add(s.replace(/全域暴击加成/g, '全域暴击伤害加成'))
    if (/^每秒再生\s*#\s*生命$/.test(s)) out.add('生命每秒再生 #')
    if (/^生命每秒再生\s*#$/.test(s)) out.add('每秒再生 # 生命')
    if (/^增加\s*#%\s*召唤物所造成的伤害$/.test(s)) out.add('召唤生物的伤害提高 #%')
    if (/^召唤生物伤害提高\s*#%$/.test(s)) out.add('召唤生物的伤害提高 #%')
    if (/^击败敌人时有\s*#%\s*的几率获得猛攻状态[，,]\s*持续\s*#\s*秒$/.test(s)) {
      out.add('击败敌人时有 #% 的几率获得 # 秒猛攻状态')
    }
    if (/^该武器施加的中毒效果有\s*#%\s*的几率使中毒伤害总增\s*#%$/.test(s)) {
      out.add('使用此武器攻击所造成的中毒效果有 #% 的几率使中毒伤害总增 #%')
    }
    if (/^晕眩和格挡回复提高\s*#%$/.test(s)) out.add('晕眩回复和格挡回复提高 #%')
    if (/^#%\s*全部元素抗性$|^获得\s*#%\s*元素抗性$/.test(s)) out.add('#% 所有元素抗性')
    if (/^#\s*全能力$/.test(s)) out.add('# 全属性')
    if (/召唤物/.test(s)) out.add(s.replace(/召唤物/g, '召唤生物'))
  }
  return [...out]
}

export function loadCraftingCrossServerMap() {
  if (cachedIndex) return cachedIndex
  let raw = { modifiers: { cnToEn: {}, enToCn: {} }, bases: { cnToSourceIds: {}, sourceIdToCn: {} }, eldritch: [] }
  try {
    const cn = activeSeason('cn')
    const intl = activeSeason('international')
    const owner = cn?.modules.crossMap ? 'cn' : 'international'
    const candidate = JSON.parse(fs.readFileSync(seasonAsset(owner, 'crossMap', MAP_URL), 'utf8'))
    if ((!cn || candidate.patch === cn.patch) && (!intl || candidate.patch === intl.patch)) raw = candidate
  } catch {
    // Fallback to empty map when asset is unavailable
  }
  const cnToEn = new Map()
  const enToCn = new Map()
  for (const [k, v] of Object.entries(raw.modifiers?.cnToEn || {})) {
    cnToEn.set(k, v)
    const cleaned = cleanEffectPattern(k)
    if (cleaned && !cnToEn.has(cleaned)) cnToEn.set(cleaned, v)
  }
  for (const [k, v] of Object.entries(raw.modifiers?.enToCn || {})) {
    enToCn.set(k, v)
    const cleaned = cleanEffectPattern(k)
    if (cleaned && !enToCn.has(cleaned)) enToCn.set(cleaned, v)
    const lower = cleaned.toLowerCase()
    if (lower && !enToCn.has(lower)) enToCn.set(lower, v)
  }
  const cnToEnCompact = new Map()
  const enToCnCompact = new Map()

  const registerPair = (cnPattern, enPattern, overwrite = false) => {
    if (isOppositePolarity(enPattern, cnPattern)) return
    const cnClean = cleanEffectPattern(cnPattern)
    const enClean = cleanEffectPattern(enPattern)
    if (cnClean && enClean) {
      if (overwrite || !cnToEn.has(cnClean)) cnToEn.set(cnClean, enPattern)
      if (overwrite || !enToCn.has(enClean)) enToCn.set(enClean, cnPattern)
      const enLower = enClean.toLowerCase()
      if (enLower && (overwrite || !enToCn.has(enLower))) enToCn.set(enLower, cnPattern)
      const cnComp = compactEffectKey(cnClean)
      const enComp = compactEffectKey(enClean)
      if (cnComp && (overwrite || !cnToEnCompact.has(cnComp))) cnToEnCompact.set(cnComp, enPattern)
      if (enComp && (overwrite || !enToCnCompact.has(enComp))) enToCnCompact.set(enComp, cnPattern)
    }
    if (cnPattern && enPattern) {
      if (overwrite || !cnToEn.has(cnPattern)) cnToEn.set(cnPattern, enPattern)
      if (overwrite || !enToCn.has(enPattern)) enToCn.set(enPattern, cnPattern)
    }
  }

  for (const [cnPat, enPat] of cnToEn.entries()) {
    const cnComp = compactEffectKey(cnPat)
    const enComp = compactEffectKey(enPat)
    if (cnComp && !cnToEnCompact.has(cnComp)) cnToEnCompact.set(cnComp, enPat)
    if (enComp && !enToCnCompact.has(enComp)) enToCnCompact.set(enComp, cnPat)
  }
  for (const [enPat, cnPat] of enToCn.entries()) {
    const enComp = compactEffectKey(enPat)
    const cnComp = compactEffectKey(cnPat)
    if (enComp && !enToCnCompact.has(enComp)) enToCnCompact.set(enComp, cnPat)
    if (cnComp && !cnToEnCompact.has(cnComp)) cnToEnCompact.set(cnComp, enPat)
  }
  try {
    const catalog = JSON.parse(fs.readFileSync(PRICE_CHECK_CATALOG_URL, 'utf8'))
    for (const stat of catalog.stats || []) {
      const ids = stat?.ids
      if (!ids || (!ids.explicit && !ids.implicit && !ids.crafted && !ids.fractured)) continue
      const matchers = Array.isArray(stat.matchers) ? stat.matchers : []
      const refs = Array.isArray(stat.refs) ? stat.refs : []

      if (typeof stat.label === 'string' && CLUSTER_NOTABLE_CN_PATTERN.test(stat.label)) {
        const en = refs.find(value => CLUSTER_NOTABLE_EN_PATTERN.test(String(value || '')))
          || matchers.find(value => CLUSTER_NOTABLE_EN_PATTERN.test(String(value || '')))
        if (en) registerPair(stat.label, en, false)
        continue
      }

      // Supplement missing CN <-> EN modifier mappings strictly respecting `negatedMatchers` polarity
      // so opposite-polarity matchers (e.g. `#% increased Action Speed` vs `行动速度减慢 #%`) are NEVER cross-paired.
      const negatedSet = new Set(
        Array.isArray(stat.negatedMatchers)
          ? stat.negatedMatchers.map((m) => String(m || '').trim()).filter(Boolean)
          : []
      )
      const stripLocal = (raw) => String(raw || '').replace(/\s*(?:\((?:Local|区域)\)|（区域）)\s*$/i, '').trim()
      const preferSimplifiedCn = (list) => {
        if (!list.length) return ''
        const scored = list.map((raw, idx) => {
          const text = stripLocal(raw)
          let score = 0
          if (/加快|提高|降低|减慢|延长|缩短/.test(text)) score += 3
          if (/^(?:增加|减少)\s*#/.test(text)) score -= 2
          return { text, score, idx }
        })
        scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
        return scored[0]?.text || ''
      }
      const posCnList = matchers.filter((m) => typeof m === 'string' && m.trim() && CJK_RE.test(m) && !negatedSet.has(m.trim()))
      const posEnList = [...refs, ...matchers].filter((m) => typeof m === 'string' && m.trim() && !CJK_RE.test(m) && !negatedSet.has(m.trim()))
      const negCnList = matchers.filter((m) => typeof m === 'string' && m.trim() && CJK_RE.test(m) && negatedSet.has(m.trim()))
      const negEnList = [...refs, ...matchers].filter((m) => typeof m === 'string' && m.trim() && !CJK_RE.test(m) && negatedSet.has(m.trim()))

      const pickMatchingCn = (enText, cnList) => {
        const compatible = cnList.filter((cn) => !isOppositePolarity(enText, cn))
        return preferSimplifiedCn(compatible)
      }

      for (const rawEn of posEnList) {
        const cleanEn = stripLocal(rawEn)
        if (!cleanEn) continue
        const matchedCn = pickMatchingCn(cleanEn, posCnList)
        if (matchedCn) registerPair(matchedCn, cleanEn, false)
      }
      for (const rawEn of negEnList) {
        const cleanEn = stripLocal(rawEn)
        if (!cleanEn) continue
        const matchedCn = pickMatchingCn(cleanEn, negCnList)
        if (matchedCn) registerPair(matchedCn, cleanEn, false)
      }
    }
  } catch {
    // Fallback when priceCheck catalog is unavailable
  }

  const baseCnToSourceIds = new Map()
  const baseTwToSourceIds = new Map()
  const baseSourceIdToCn = new Map()
  for (const [cnName, sourceIds] of Object.entries(raw.bases?.cnToSourceIds || {})) {
    const key = String(cnName || '').trim().toLowerCase()
    if (!key || !Array.isArray(sourceIds) || !sourceIds.length) continue
    baseCnToSourceIds.set(key, [...sourceIds])
  }
  for (const [twName, sourceIds] of Object.entries(raw.bases?.twToSourceIds || {})) {
    const key = String(twName || '').trim().toLowerCase()
    if (!key || !Array.isArray(sourceIds) || !sourceIds.length) continue
    baseTwToSourceIds.set(key, [...sourceIds])
  }
  for (const [sourceId, cnName] of Object.entries(raw.bases?.sourceIdToCn || {})) {
    if (sourceId && cnName) baseSourceIdToCn.set(sourceId, cnName)
  }

  const baseAliasEntries = []
  const aliasEntryByLower = new Map()
  const pushAliasEntry = (rawName, sourceIds) => {
    const name = String(rawName || '').trim()
    if (!name || !Array.isArray(sourceIds) || !sourceIds.length) return
    const lower = name.toLowerCase()
    const existing = aliasEntryByLower.get(lower)
    if (existing) {
      for (const sid of sourceIds) {
        if (!existing.sourceIds.includes(sid)) existing.sourceIds.push(sid)
      }
      return
    }
    const entry = { name, lower, length: name.length, sourceIds: [...sourceIds] }
    aliasEntryByLower.set(lower, entry)
    baseAliasEntries.push(entry)
  }
  for (const [cnName, sourceIds] of Object.entries(raw.bases?.cnToSourceIds || {})) {
    pushAliasEntry(cnName, sourceIds)
  }
  for (const [twName, sourceIds] of Object.entries(raw.bases?.twToSourceIds || {})) {
    pushAliasEntry(twName, sourceIds)
  }
  baseAliasEntries.sort((a, b) => b.length - a.length)

  const eldritchByCanonicalKey = new Map()
  const eldritchByCnFamilyId = new Map()
  const eldritchByEnFamilyId = new Map()
  const eldritchByCnPattern = new Map()
  const eldritchByEnPattern = new Map()

  for (const pair of raw.eldritch || []) {
    eldritchByCanonicalKey.set(pair.canonicalKey, pair)
    if (pair.cnFamilyId) eldritchByCnFamilyId.set(pair.cnFamilyId, pair)
    if (pair.enFamilyId) eldritchByEnFamilyId.set(pair.enFamilyId, pair)
    const cnPatKey = `${pair.source}\u0000${pair.cnPattern}`
    const enPatKey = `${pair.source}\u0000${pair.enPattern}`
    if (!eldritchByCnPattern.has(cnPatKey)) eldritchByCnPattern.set(cnPatKey, pair)
    if (!eldritchByEnPattern.has(enPatKey)) eldritchByEnPattern.set(enPatKey, pair)
    if (!eldritchByCnPattern.has(pair.cnPattern)) eldritchByCnPattern.set(pair.cnPattern, pair)
    if (!eldritchByEnPattern.has(pair.enPattern)) eldritchByEnPattern.set(pair.enPattern, pair)
  }

  cachedIndex = {
    cnToEn,
    enToCn,
    cnToEnCompact,
    enToCnCompact,
    baseCnToSourceIds,
    baseTwToSourceIds,
    baseSourceIdToCn,
    baseAliasEntries,
    eldritchByCanonicalKey,
    eldritchByCnFamilyId,
    eldritchByEnFamilyId,
    eldritchByCnPattern,
    eldritchByEnPattern
  }
  return cachedIndex
}

export function lookupCrossServerBaseSourceIds(name) {
  const raw = String(name || '').trim()
  if (!raw) return []
  const map = loadCraftingCrossServerMap()
  const lower = raw.toLowerCase()
  const simplified = CJK_RE.test(raw)
    ? toSimplifiedChinese(raw, { from: 'tw', to: 'cn' }).trim().toLowerCase()
    : lower
  const isTraditional = simplified !== lower

  if (isTraditional) {
    const twDirect = map.baseTwToSourceIds.get(lower)
    if (twDirect?.length) return twDirect
  }
  const direct = map.baseCnToSourceIds.get(lower)
  if (direct?.length) return direct
  if (isTraditional) {
    const simpCn = map.baseCnToSourceIds.get(simplified)
    if (simpCn?.length) return simpCn
    const simpTw = map.baseTwToSourceIds.get(simplified)
    if (simpTw?.length) return simpTw
  }
  const twFallback = map.baseTwToSourceIds.get(lower)
  if (twFallback?.length) return twFallback
  return []
}

export function lookupAllCrossServerBaseSourceIds(name) {
  const raw = String(name || '').trim()
  if (!raw) return []
  const map = loadCraftingCrossServerMap()
  const lower = raw.toLowerCase()
  const simplified = CJK_RE.test(raw)
    ? toSimplifiedChinese(raw, { from: 'tw', to: 'cn' }).trim().toLowerCase()
    : lower
  const isTraditional = simplified !== lower
  const seen = new Set()
  const out = []
  const add = (list) => {
    for (const id of list || []) {
      if (!seen.has(id)) {
        seen.add(id)
        out.push(id)
      }
    }
  }
  if (isTraditional) {
    add(map.baseTwToSourceIds.get(lower))
    add(map.baseCnToSourceIds.get(simplified))
    add(map.baseTwToSourceIds.get(simplified))
    add(map.baseCnToSourceIds.get(lower))
  } else {
    add(map.baseCnToSourceIds.get(lower))
    add(map.baseTwToSourceIds.get(lower))
  }
  return out
}

export function getCrossServerBaseAliasEntries() {
  return loadCraftingCrossServerMap().baseAliasEntries
}

export function lookupCrossServerBaseCnName(sourceId) {
  if (!sourceId) return ''
  return loadCraftingCrossServerMap().baseSourceIdToCn.get(String(sourceId)) || ''
}

export function canonicalAffixPattern(pattern) {
  const cleaned = cleanEffectPattern(pattern)
  if (!cleaned) return ''
  const map = loadCraftingCrossServerMap()
  if (map.enToCn.has(pattern)) return pattern
  if (map.enToCn.has(cleaned)) return cleaned
  if (map.cnToEn.has(cleaned)) return map.cnToEn.get(cleaned)
  const comp = compactEffectKey(cleaned)
  if (map.cnToEnCompact.has(comp)) return map.cnToEnCompact.get(comp)
  for (const variant of generateCnPatternVariants(cleaned)) {
    if (map.cnToEn.has(variant)) return map.cnToEn.get(variant)
    const vComp = compactEffectKey(variant)
    if (map.cnToEnCompact.has(vComp)) return map.cnToEnCompact.get(vComp)
  }
  return ''
}

export function translateAffixPattern(pattern, targetLanguage = 'zh-CN') {
  const cleaned = cleanEffectPattern(pattern)
  if (!cleaned) return pattern
  const map = loadCraftingCrossServerMap()
  const comp = compactEffectKey(cleaned)
  if (targetLanguage === 'zh-CN') {
    if (map.cnToEn.has(pattern)) return pattern
    if (map.cnToEn.has(cleaned)) return cleaned
    if (map.enToCn.has(cleaned)) return map.enToCn.get(cleaned)
    const lower = cleaned.toLowerCase()
    if (map.enToCn.has(lower)) return map.enToCn.get(lower)
    if (map.enToCnCompact.has(comp)) return map.enToCnCompact.get(comp)
    return pattern
  }
  if (targetLanguage === 'en') {
    if (map.enToCn.has(pattern)) return pattern
    if (map.enToCn.has(cleaned)) return cleaned
    if (map.cnToEn.has(cleaned)) return map.cnToEn.get(cleaned)
    if (map.cnToEnCompact.has(comp)) return map.cnToEnCompact.get(comp)
    for (const variant of generateCnPatternVariants(cleaned)) {
      if (map.cnToEn.has(variant)) return map.cnToEn.get(variant)
      const vComp = compactEffectKey(variant)
      if (map.cnToEnCompact.has(vComp)) return map.cnToEnCompact.get(vComp)
    }
    return pattern
  }
  return pattern
}

export function expandAffixPatternsForMatching(condition) {
  if (!condition || typeof condition !== 'object') return []
  const map = loadCraftingCrossServerMap()
  const rawPatterns = [condition.effectPattern, condition.canonicalPattern].filter(Boolean)
  const out = new Set()
  for (const raw of rawPatterns) {
    out.add(raw)
    const cleaned = cleanEffectPattern(raw)
    if (!cleaned) continue
    out.add(cleaned)
    if (map.cnToEn.has(cleaned)) out.add(map.cnToEn.get(cleaned))
    if (map.enToCn.has(cleaned)) out.add(map.enToCn.get(cleaned))
  }
  return [...out].filter(Boolean)
}

export function findEldritchPair(target) {
  if (!target || typeof target !== 'object') return null
  const map = loadCraftingCrossServerMap()
  if (target.canonicalKey && map.eldritchByCanonicalKey.has(target.canonicalKey)) {
    return map.eldritchByCanonicalKey.get(target.canonicalKey)
  }
  if (target.familyId) {
    if (map.eldritchByCnFamilyId.has(target.familyId)) return map.eldritchByCnFamilyId.get(target.familyId)
    if (map.eldritchByEnFamilyId.has(target.familyId)) return map.eldritchByEnFamilyId.get(target.familyId)
  }
  const source = target.source || ''
  for (const raw of [target.effectPattern, target.canonicalPattern].filter(Boolean)) {
    const cleaned = cleanEffectPattern(raw)
    if (!cleaned) continue
    if (source && map.eldritchByCnPattern.has(`${source}\u0000${cleaned}`)) return map.eldritchByCnPattern.get(`${source}\u0000${cleaned}`)
    if (source && map.eldritchByEnPattern.has(`${source}\u0000${cleaned}`)) return map.eldritchByEnPattern.get(`${source}\u0000${cleaned}`)
    if (map.eldritchByCnPattern.has(cleaned)) return map.eldritchByCnPattern.get(cleaned)
    if (map.eldritchByEnPattern.has(cleaned)) return map.eldritchByEnPattern.get(cleaned)
  }
  return null
}

export function translateEldritchTarget(target, targetLanguage = 'zh-CN', displayTextResolver = null) {
  const pair = findEldritchPair(target)
  if (!pair) return target
  if (targetLanguage === 'zh-CN') {
    const pattern = pair.cnPattern
    return {
      ...target,
      canonicalKey: pair.canonicalKey,
      familyId: pair.cnFamilyId,
      effectPattern: pattern,
      displayName: pattern
    }
  }
  if (targetLanguage === 'en') {
    const pattern = pair.enPattern
    const displayName = displayTextResolver ? displayTextResolver(pattern) : pattern
    return {
      ...target,
      canonicalKey: pair.canonicalKey,
      familyId: pair.enFamilyId,
      effectPattern: displayName || pattern,
      displayName: displayName || pattern
    }
  }
  return target
}

export function expandEldritchPatternsForMatching(target) {
  if (!target || typeof target !== 'object') return []
  const pair = findEldritchPair(target)
  const out = new Set([target.effectPattern, target.canonicalPattern].filter(Boolean))
  if (pair) {
    if (pair.cnPattern) out.add(pair.cnPattern)
    if (pair.enPattern) out.add(pair.enPattern)
  }
  return [...out].filter(Boolean)
}
