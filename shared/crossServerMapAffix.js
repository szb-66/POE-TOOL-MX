import data from './crossServerMapAffixData.js'
import {
  expandCnMapAffixAliasesForTerm,
  getCnMapAffixEquivalentTerms
} from './mapAffixCnAliases.js'

const VARIABLE_NUMBER = /[+-]?\(?[+-]?\d+(?:\.\d+)?(?:\s*[—–-]\s*[+-]?\d+(?:\.\d+)?)?\)?/g
const UNSIGNED_HASH_RE = /(?<![+-])#/g

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function shapeText(value) {
  return normalizeText(value)
    .replace(/\(-([\d.]+)[—–-]-([\d.]+)\)/g, '-($1—$2)')
    .replace(VARIABLE_NUMBER, '#')
    .replace(/[+-]#/g, '#')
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
  const lookup = new Map()

  const registerExact = (text, id) => {
    const cleaned = normalizeText(text)
    if (!cleaned) return
    const exactKey = `exact:${cleaned.toLocaleLowerCase('zh-CN')}`
    if (!lookup.has(exactKey)) lookup.set(exactKey, id)
  }

  const registerShapeOnly = (text, id) => {
    const cleaned = normalizeText(text)
    if (!cleaned) return
    const shaped = shapeText(cleaned)
    if (shaped && shaped !== '#') {
      const shapeKey = `shape:${shaped.toLocaleLowerCase('zh-CN')}`
      if (!lookup.has(shapeKey)) lookup.set(shapeKey, id)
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

  return { byId, lookup }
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
  const exactHit = index.lookup.get(`exact:${cleaned.toLocaleLowerCase('zh-CN')}`)
  if (exactHit) return exactHit
  const shapeHit = index.lookup.get(`shape:${shapeText(cleaned).toLocaleLowerCase('zh-CN')}`)
  if (shapeHit) return shapeHit

  if (localizedCatalog && localizedCatalog.size > 0) {
    const lower = cleaned.toLocaleLowerCase('zh-CN')
    const shaped = shapeText(cleaned).toLocaleLowerCase('zh-CN')
    for (const [enText, meta] of localizedCatalog.entries()) {
      const candidates = [meta?.displayText, ...(meta?.aliases || [])].filter(Boolean)
      if (candidates.some(text => normalizeText(text).toLocaleLowerCase('zh-CN') === lower || shapeText(text).toLocaleLowerCase('zh-CN') === shaped)) {
        const hit = index.lookup.get(`exact:${normalizeText(enText).toLocaleLowerCase('zh-CN')}`)
          || index.lookup.get(`shape:${shapeText(enText).toLocaleLowerCase('zh-CN')}`)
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
