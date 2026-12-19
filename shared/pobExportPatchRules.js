export const POB_EXPORT_PATCH_SCHEMA_VERSION = 1

export const POB_EXPORT_BASE_CATEGORIES = Object.freeze([
  'amulets',
  'belts',
  'bodyArmours',
  'boots',
  'flasks',
  'gloves',
  'helmets',
  'jewels',
  'quivers',
  'rings',
  'shields',
  'tinctures',
  'weapons'
])

export const POB_EXPORT_ALLOWED_DATA_CATEGORIES = Object.freeze([
  ...POB_EXPORT_BASE_CATEGORIES,
  'gemSkills',
  'transfiguredSkills',
  'hybridSkills',
  'indexableSupports',
  'anointed',
  'keystones',
  'ascendant',
  'properties',
  'attributes',
  'requirements',
  'requirementSuffixes',
  'strings',
  'tattoos'
])

const ALLOWED_DATA_CATEGORY_SET = new Set(POB_EXPORT_ALLOWED_DATA_CATEGORIES)
const BASE_CATEGORY_SET = new Set(POB_EXPORT_BASE_CATEGORIES)

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cleanString(value, maxLength = 512) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength || trimmed.includes('\0')) return ''
  return trimmed
}

function sanitizeUniqueEntry(raw) {
  if (!isPlainObject(raw)) return null
  const zh = cleanString(raw.zh, 200)
  const en = cleanString(raw.en, 200)
  if (!zh || !en) return null
  const entry = { zh, en }
  if (Array.isArray(raw.matchMods)) {
    const matchMods = raw.matchMods
      .map(item => cleanString(item, 300))
      .filter(Boolean)
    if (matchMods.length) entry.matchMods = matchMods
  }
  return entry
}

function sanitizeDataEntry(category, raw) {
  if (!isPlainObject(raw)) return null
  const zh = cleanString(raw.zh, 300)
  const en = cleanString(raw.en, 300)
  if (!zh || !en) return null
  const entry = { zh, en }
  if (BASE_CATEGORY_SET.has(category)) {
    const itemType = cleanString(raw.itemType, 64)
    if (itemType) entry.itemType = itemType
    if (raw.replaceUniques === true) entry.replaceUniques = true
    if (Array.isArray(raw.uniques)) {
      const uniques = raw.uniques.map(sanitizeUniqueEntry).filter(Boolean)
      if (uniques.length) entry.uniques = uniques
    }
  }
  return entry
}

function sanitizeStatEntry(raw) {
  if (!isPlainObject(raw)) return null
  const zh = cleanString(raw.zh, 500)
  const en = cleanString(raw.en, 500)
  if (!zh || !en) return null
  const entry = { zh, en }
  if (isPlainObject(raw.refs)) {
    const refs = {}
    for (const [k, v] of Object.entries(raw.refs)) {
      if (!/^\d+$/.test(k)) continue
      const refVal = cleanString(v, 100)
      if (refVal) refs[k] = refVal
    }
    if (Object.keys(refs).length) entry.refs = refs
  }
  return entry
}

function sanitizeTextReplacement(raw) {
  if (!isPlainObject(raw)) return null
  const from = cleanString(raw.from, 300)
  if (!from) return null
  if (typeof raw.to !== 'string' || raw.to.length > 300 || raw.to.includes('\0')) return null
  return { from, to: raw.to }
}

export function createEmptyPobExportPatchSnapshot() {
  return {
    schemaVersion: POB_EXPORT_PATCH_SCHEMA_VERSION,
    addOrReplaceData: {},
    stats: [],
    textReplacements: []
  }
}

export function sanitizePobExportPatchSnapshot(raw) {
  const empty = createEmptyPobExportPatchSnapshot()
  if (!isPlainObject(raw)) return empty

  const addOrReplaceData = {}
  if (isPlainObject(raw.addOrReplaceData)) {
    for (const [category, list] of Object.entries(raw.addOrReplaceData)) {
      if (!ALLOWED_DATA_CATEGORY_SET.has(category) || !Array.isArray(list)) continue
      const cleaned = list.map(item => sanitizeDataEntry(category, item)).filter(Boolean)
      if (cleaned.length) addOrReplaceData[category] = cleaned
    }
  }

  const stats = Array.isArray(raw.stats)
    ? raw.stats.map(sanitizeStatEntry).filter(Boolean)
    : []

  const textReplacements = Array.isArray(raw.textReplacements)
    ? raw.textReplacements.map(sanitizeTextReplacement).filter(Boolean)
    : []

  const snapshot = {
    schemaVersion: POB_EXPORT_PATCH_SCHEMA_VERSION,
    addOrReplaceData,
    stats,
    textReplacements
  }

  const ruleVersion = cleanString(raw.ruleVersion, 160)
  if (ruleVersion) snapshot.ruleVersion = ruleVersion

  return snapshot
}

export function isEmptyPobExportPatch(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return true
  const hasData = snapshot.addOrReplaceData && Object.keys(snapshot.addOrReplaceData).length > 0
  const hasStats = Array.isArray(snapshot.stats) && snapshot.stats.length > 0
  const hasReplacements = Array.isArray(snapshot.textReplacements) && snapshot.textReplacements.length > 0
  return !hasData && !hasStats && !hasReplacements
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`
}

export function computePobExportPatchFingerprint(snapshot) {
  const normalized = sanitizePobExportPatchSnapshot(snapshot)
  if (isEmptyPobExportPatch(normalized)) return 'builtin:empty'
  // Fingerprint intentionally tracks patch content (not volatile metadata) so
  // identical rule content keeps the warm translator cache without rebuilding.
  return canonicalStringify({
    schemaVersion: normalized.schemaVersion,
    addOrReplaceData: normalized.addOrReplaceData,
    stats: normalized.stats,
    textReplacements: normalized.textReplacements
  })
}
