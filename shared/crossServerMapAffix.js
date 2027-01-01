import data from './crossServerMapAffixData.js'
import { stripDetailedNumericAnnotation } from './itemModifierText.js'
import {
  expandCnMapAffixAliasesForTerm,
  getCnMapAffixEquivalentTerms
} from './mapAffixCnAliases.js'

const UNSIGNED_HASH_RE = /(?<![+-])#/g
const SIGNED_PLACEHOLDER_RE = /[+-]?#/g

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function shapeSignedText(value) {
  return stripDetailedNumericAnnotation(normalizeText(value))
    .replace(/\(-(\d+(?:\.\d+)?)\s*[—–-]\s*-(\d+(?:\.\d+)?)\)/g, '-#')
    .replace(/\(\+(\d+(?:\.\d+)?)\s*[—–-]\s*\+(\d+(?:\.\d+)?)\)/g, '+#')
    .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
}

function isSignedShapeCompatible(querySigned, candidateSigned) {
  if (querySigned === candidateSigned) return true
  const queryTokens = querySigned.match(SIGNED_PLACEHOLDER_RE) || []
  const candidateTokens = candidateSigned.match(SIGNED_PLACEHOLDER_RE) || []
  if (queryTokens.length !== candidateTokens.length) return false
  for (let i = 0; i < queryTokens.length; i += 1) {
    const token = queryTokens[i]
    if (token !== '#' && token !== candidateTokens[i]) return false
  }
  return true
}

function isTemplateOrNumberless(text) {
  return text.includes('#') || !/\d/.test(text)
}

function expandUnsignedHashSigns(term) {
  if (typeof term !== 'string' || !term.includes('#')) return []
  const matches = [...term.matchAll(UNSIGNED_HASH_RE)]
  if (!matches.length || matches.length > 2) return []
  let variants = ['']
  let lastIndex = 0
  for (const match of matches) {
    const prefix = term.slice(lastIndex, match.index)
    const next = []
    for (const base of variants) {
      next.push(`${base}${prefix}#`, `${base}${prefix}+#`, `${base}${prefix}-#`)
    }
    variants = next
    lastIndex = match.index + 1
  }
  const tail = term.slice(lastIndex)
  return variants.map(variant => `${variant}${tail}`).filter(variant => variant !== term)
}

function buildKindIndex(rows) {
  const byId = new Map()
  const exactLookup = new Map()
  const shapeBuckets = new Map()

  const registerExact = (text, id) => {
    const cleaned = normalizeText(text)
    if (!cleaned) return
    const exactKey = cleaned.toLocaleLowerCase('zh-CN')
    if (!exactLookup.has(exactKey)) exactLookup.set(exactKey, id)
  }

  const registerShapeOnly = (text, id) => {
    const cleaned = normalizeText(text)
    if (!cleaned) return
    const signedShape = shapeSignedText(cleaned).toLocaleLowerCase('zh-CN')
    const unsignedShape = signedShape.replace(/[+-]#/g, '#')
    if (!unsignedShape || unsignedShape === '#') return
    let bucket = shapeBuckets.get(unsignedShape)
    if (!bucket) {
      bucket = []
      shapeBuckets.set(unsignedShape, bucket)
    }
    if (!bucket.some(entry => entry.id === id && entry.signedShape === signedShape)) {
      bucket.push({ id, signedShape })
    }
  }

  const registerTemplate = (text, id) => {
    const cleaned = normalizeText(text)
    if (!cleaned) return
    registerExact(cleaned, id)
    registerShapeOnly(cleaned, id)
  }

  for (const row of rows) {
    byId.set(row.id, row)
    registerExact(row.id, row.id)
    registerTemplate(row.cn, row.id)
    for (const alias of getCnMapAffixEquivalentTerms(row.cn)) {
      registerTemplate(alias, row.id)
    }
    for (const alias of expandCnMapAffixAliasesForTerm(row.cn)) {
      registerTemplate(alias, row.id)
    }
    registerShapeOnly(row.cnExample, row.id)
    registerShapeOnly(row.cnUberExample, row.id)
    for (const variant of row.cnVariants || []) {
      registerShapeOnly(variant, row.id)
    }
    registerTemplate(row.en, row.id)
    registerTemplate(row.enPattern, row.id)
    registerShapeOnly(row.enUberExample, row.id)
    for (const variant of row.enVariants || []) {
      registerShapeOnly(variant, row.id)
    }
  }

  return { byId, exactLookup, shapeBuckets }
}

function lookupInIndex(index, text) {
  const cleaned = normalizeText(text)
  if (!cleaned) return ''
  const exactHit = index.exactLookup.get(cleaned.toLocaleLowerCase('zh-CN'))
  if (exactHit) return exactHit
  const querySigned = shapeSignedText(cleaned).toLocaleLowerCase('zh-CN')
  const unsignedKey = querySigned.replace(/[+-]#/g, '#')
  const bucket = index.shapeBuckets.get(unsignedKey)
  if (!bucket) return ''
  const matched = bucket.find(entry => isSignedShapeCompatible(querySigned, entry.signedShape))
  return matched ? matched.id : ''
}

const INDEX_CACHE = Object.create(null)

function getIndex(targetKind) {
  if (targetKind !== 'atlas' && targetKind !== 'heist') return null
  if (!INDEX_CACHE[targetKind]) {
    INDEX_CACHE[targetKind] = buildKindIndex(data[targetKind])
  }
  return INDEX_CACHE[targetKind]
}

export function findCanonicalMapAffixId(term, targetKind = 'atlas', localizedCatalog = null) {
  const index = getIndex(targetKind)
  if (!index) return ''
  const cleaned = normalizeText(term)
  if (!cleaned) return ''
  // Concrete fixed-number terms (e.g. "Monsters fire 2 additional Projectiles") must NOT be widened to "#".
  if (!isTemplateOrNumberless(cleaned)) return ''
  const directHit = lookupInIndex(index, cleaned)
  if (directHit) return directHit

  if (localizedCatalog && localizedCatalog.size > 0) {
    const lower = cleaned.toLocaleLowerCase('zh-CN')
    const querySigned = shapeSignedText(cleaned).toLocaleLowerCase('zh-CN')
    const unsignedKey = querySigned.replace(/[+-]#/g, '#')
    for (const [enText, meta] of localizedCatalog.entries()) {
      const candidates = [meta?.displayText, ...(meta?.aliases || [])].filter(Boolean)
      const matchedCandidate = candidates.some((text) => {
        const candidateLower = normalizeText(text).toLocaleLowerCase('zh-CN')
        if (candidateLower === lower) return true
        const candidateSigned = shapeSignedText(text).toLocaleLowerCase('zh-CN')
        if (candidateSigned.replace(/[+-]#/g, '#') !== unsignedKey) return false
        return isSignedShapeCompatible(querySigned, candidateSigned)
      })
      if (matchedCandidate) {
        const hit = lookupInIndex(index, enText)
        if (hit) return hit
      }
    }
  }
  return ''
}

export function resolveMapAffixTermForLanguage(term, targetKind = 'atlas', targetLanguage = 'zh-CN', localizedCatalog = null) {
  const index = getIndex(targetKind)
  if (!index || typeof term !== 'string') return term
  const canonicalId = findCanonicalMapAffixId(term, targetKind, localizedCatalog)
  if (!canonicalId) return term
  const row = index.byId.get(canonicalId)
  if (!row) return term
  if (targetLanguage === 'zh-CN') return row.cn || term
  if (targetLanguage === 'en') {
    const localized = localizedCatalog?.get?.(row.en) || localizedCatalog?.get?.(row.enPattern)
    return localized?.displayText || row.en || term
  }
  return term
}

export function translateMapAffixList(terms, targetKind = 'atlas', targetLanguage = 'zh-CN', localizedCatalog = null) {
  if (!Array.isArray(terms)) return []
  return terms.map(term => resolveMapAffixTermForLanguage(term, targetKind, targetLanguage, localizedCatalog))
}

export function expandMapAffixTermForMatching(term, targetKind = 'atlas') {
  if (!term) return []
  const cnAliases = expandCnMapAffixAliasesForTerm(term)
  const signedVariants = expandUnsignedHashSigns(term)
  const index = getIndex(targetKind)
  if (!index) return [...new Set([term, ...cnAliases, ...signedVariants].filter(Boolean))]
  const canonicalId = findCanonicalMapAffixId(term, targetKind)
  if (!canonicalId) return [...new Set([term, ...cnAliases, ...signedVariants].filter(Boolean))]
  const row = index.byId.get(canonicalId)
  if (!row) return [...new Set([term, ...cnAliases, ...signedVariants].filter(Boolean))]
  const rowCnAliases = expandCnMapAffixAliasesForTerm(row.cn)
  return [...new Set([term, row.cn, ...cnAliases, ...rowCnAliases, row.enPattern, row.en, ...signedVariants].filter(Boolean))]
}
