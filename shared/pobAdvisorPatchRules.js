export const POB_ADVISOR_PATCH_SCHEMA_VERSION = 1

export const DEFAULT_DIAGNOSTIC_THRESHOLDS = Object.freeze({
  physMaxHitLow: 10000,
  eleMaxHitLow: 12000,
  chaosMaxHitLow: 6000,
  dotCapRatioWarn: 0.98,
  dotCapRatioNear: 0.85,
  dotPrimaryShareMin: 0.60,
  triggerNextBreakpointMaxExtraCdr: 6,
  triggerOverspeedToleranceRatio: 0.92
})

export const DEFAULT_BASELINE_PRICES = Object.freeze({
  dcRate: 150,
  oils: Object.freeze({
    ClearOil: 0.5,
    SepiaOil: 0.5,
    AmberOil: 1,
    VerdantOil: 1,
    TealOil: 1,
    AzureOil: 1.5,
    IndigoOil: 3,
    VioletOil: 4,
    CrimsonOil: 6,
    BlackOil: 10,
    OpalescentOil: 18,
    SilverOil: 55,
    GoldenOil: 90,
    TaintedOil: 45,
    ReflectiveOil: 85
  }),
  currencies: Object.freeze({
    chaos: 1,
    divine: 150,
    exalted: 15,
    vaal: 1,
    gcp: 2,
    regret: 1,
    scouring: 0.5,
    alchemy: 0.2,
    regal: 0.5,
    lesserEmber: 1.5,
    greaterEmber: 4,
    grandEmber: 12,
    lesserIchor: 1.5,
    greaterIchor: 4,
    grandIchor: 12,
    harvestResSwap: 4
  })
})

const VALID_OIL_KEYS = new Set(Object.keys(DEFAULT_BASELINE_PRICES.oils))
const VALID_CURRENCY_KEYS = new Set(Object.keys(DEFAULT_BASELINE_PRICES.currencies))

const DIAGNOSTIC_THRESHOLD_BOUNDS = Object.freeze({
  physMaxHitLow: { min: 1000, max: 500000 },
  eleMaxHitLow: { min: 1000, max: 500000 },
  chaosMaxHitLow: { min: 500, max: 500000 },
  dotCapRatioWarn: { min: 0.8, max: 1.0 },
  dotCapRatioNear: { min: 0.5, max: 0.99 },
  dotPrimaryShareMin: { min: 0.1, max: 1.0 },
  triggerNextBreakpointMaxExtraCdr: { min: 1, max: 30 },
  triggerOverspeedToleranceRatio: { min: 0.5, max: 0.99 }
})

const LOCALIZATION_OVERRIDE_SECTIONS = Object.freeze([
  'classes',
  'skills',
  'passives',
  'items',
  'stats'
])

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cleanString(value, maxLength = 300) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength || trimmed.includes('\0')) return ''
  return trimmed
}

function normalizeUniqueNameKey(raw) {
  return cleanString(raw, 160).toLowerCase().replace(/^foulborn\s+/i, '').trim()
}

function normalizeSupportNameKey(raw) {
  return cleanString(raw, 160)
    .toLowerCase()
    .replace(/^awakened\s+/i, '')
    .replace(/\s+support$/i, '')
    .trim()
}

function normalizeKeystoneKey(raw) {
  return cleanString(raw, 160).toLowerCase()
}

function sanitizeStringList(rawList, { maxLength = 200, maxItems = 500, normalizer = null } = {}) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const item of rawList) {
    const cleaned = normalizer ? normalizer(item) : cleanString(item, maxLength)
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= maxItems) break
  }
  return out
}

function sanitizeAddRemoveList(raw, options = {}) {
  if (!isPlainObject(raw)) return { add: [], remove: [] }
  return {
    add: sanitizeStringList(raw.add, options),
    remove: sanitizeStringList(raw.remove, options)
  }
}

function sanitizeCoreMechanicUniques(raw) {
  if (!isPlainObject(raw)) return { add: {}, remove: [] }
  const add = {}
  if (isPlainObject(raw.add)) {
    let count = 0
    for (const [key, val] of Object.entries(raw.add)) {
      const normKey = normalizeUniqueNameKey(key)
      const reason = cleanString(val, 240)
      if (!normKey || !reason) continue
      add[normKey] = reason
      count += 1
      if (count >= 500) break
    }
  }
  const remove = sanitizeStringList(raw.remove, {
    maxLength: 160,
    maxItems: 500,
    normalizer: normalizeUniqueNameKey
  })
  return { add, remove }
}

function sanitizeDisruptiveAddKeystones(raw) {
  if (!isPlainObject(raw)) return { add: {}, remove: [] }
  const add = {}
  if (isPlainObject(raw.add)) {
    let count = 0
    for (const [key, val] of Object.entries(raw.add)) {
      const canonical = cleanString(key, 160)
      const normKey = normalizeKeystoneKey(canonical)
      if (!normKey) continue
      if (isPlainObject(val)) {
        const displayName = cleanString(val.name, 160) || canonical
        const nameZh = cleanString(val.nameZh, 120) || displayName
        const reason = cleanString(val.reason, 240) || '云端规则标记的颠覆性基石，禁止自动顺路新增'
        add[normKey] = { name: displayName, nameZh, reason }
      } else if (typeof val === 'string') {
        const reason = cleanString(val, 240) || '云端规则标记的颠覆性基石，禁止自动顺路新增'
        add[normKey] = { name: canonical, nameZh: canonical, reason }
      } else if (val === true) {
        add[normKey] = { name: canonical, nameZh: canonical, reason: '云端规则标记的颠覆性基石，禁止自动顺路新增' }
      } else {
        continue
      }
      count += 1
      if (count >= 200) break
    }
  }
  const remove = sanitizeStringList(raw.remove, {
    maxLength: 160,
    maxItems: 200,
    normalizer: normalizeKeystoneKey
  })
  return { add, remove }
}

function sanitizeLocalizationOverrides(raw) {
  const result = {
    classes: {},
    skills: {},
    passives: {},
    items: {},
    stats: {}
  }
  if (!isPlainObject(raw)) return result
  for (const section of LOCALIZATION_OVERRIDE_SECTIONS) {
    const bucket = raw[section]
    if (!isPlainObject(bucket)) continue
    let count = 0
    for (const [en, zh] of Object.entries(bucket)) {
      const cleanEn = cleanString(en, 300)
      const cleanZh = cleanString(zh, 300)
      if (!cleanEn || !cleanZh) continue
      result[section][cleanEn] = cleanZh
      count += 1
      if (count >= 1000) break
    }
  }
  return result
}

function sanitizeDiagnosticThresholds(raw) {
  const out = {}
  if (!isPlainObject(raw)) return out
  for (const [key, bounds] of Object.entries(DIAGNOSTIC_THRESHOLD_BOUNDS)) {
    if (raw[key] === undefined || raw[key] === null) continue
    const val = Number(raw[key])
    if (!Number.isFinite(val)) continue
    if (val < bounds.min || val > bounds.max) continue
    out[key] = val
  }
  return out
}

function sanitizePositivePrice(raw, min = 0.01, max = 100000) {
  if (raw === undefined || raw === null || raw === '') return null
  const val = Number(raw)
  if (!Number.isFinite(val) || val < min || val > max) return null
  return Number(val.toFixed(4))
}

function sanitizeBaselinePrices(raw) {
  const out = {}
  if (!isPlainObject(raw)) return out
  const dcRate = sanitizePositivePrice(raw.dcRate, 10, 10000)
  if (dcRate != null) out.dcRate = dcRate

  if (isPlainObject(raw.oils)) {
    const oils = {}
    for (const [key, val] of Object.entries(raw.oils)) {
      if (!VALID_OIL_KEYS.has(key)) continue
      const cleaned = sanitizePositivePrice(val, 0.01, 50000)
      if (cleaned != null) oils[key] = cleaned
    }
    if (Object.keys(oils).length > 0) out.oils = oils
  }

  if (isPlainObject(raw.currencies)) {
    const currencies = {}
    for (const [key, val] of Object.entries(raw.currencies)) {
      if (!VALID_CURRENCY_KEYS.has(key)) continue
      const cleaned = sanitizePositivePrice(val, 0.01, 50000)
      if (cleaned != null) currencies[key] = cleaned
    }
    if (Object.keys(currencies).length > 0) out.currencies = currencies
  }

  return out
}

export function createEmptyPobAdvisorPatchSnapshot() {
  return {
    schemaVersion: POB_ADVISOR_PATCH_SCHEMA_VERSION,
    coreMechanicUniques: { add: {}, remove: [] },
    uniqueMechanicPatterns: { add: [], remove: [] },
    protectedUtilitySupports: { add: [], remove: [] },
    blacklistedCandidateSupports: { add: [], remove: [] },
    disruptiveAddKeystones: { add: {}, remove: [] },
    localizationOverrides: {
      classes: {},
      skills: {},
      passives: {},
      items: {},
      stats: {}
    },
    diagnosticThresholds: {},
    baselinePrices: {}
  }
}

export function sanitizePobAdvisorPatchSnapshot(raw) {
  const empty = createEmptyPobAdvisorPatchSnapshot()
  if (!isPlainObject(raw)) return empty

  const snapshot = {
    schemaVersion: POB_ADVISOR_PATCH_SCHEMA_VERSION,
    coreMechanicUniques: sanitizeCoreMechanicUniques(raw.coreMechanicUniques),
    uniqueMechanicPatterns: sanitizeAddRemoveList(raw.uniqueMechanicPatterns, {
      maxLength: 240,
      maxItems: 300,
      normalizer: item => cleanString(item, 240).toLowerCase()
    }),
    protectedUtilitySupports: sanitizeAddRemoveList(raw.protectedUtilitySupports, {
      maxLength: 160,
      maxItems: 300,
      normalizer: normalizeSupportNameKey
    }),
    blacklistedCandidateSupports: sanitizeAddRemoveList(raw.blacklistedCandidateSupports, {
      maxLength: 160,
      maxItems: 300,
      normalizer: normalizeSupportNameKey
    }),
    disruptiveAddKeystones: sanitizeDisruptiveAddKeystones(raw.disruptiveAddKeystones),
    localizationOverrides: sanitizeLocalizationOverrides(raw.localizationOverrides),
    diagnosticThresholds: sanitizeDiagnosticThresholds(raw.diagnosticThresholds),
    baselinePrices: sanitizeBaselinePrices(raw.baselinePrices)
  }

  const ruleVersion = cleanString(raw.ruleVersion, 160)
  if (ruleVersion) snapshot.ruleVersion = ruleVersion

  return snapshot
}

export function isEmptyPobAdvisorPatch(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return true
  const hasCoreUniques = (snapshot.coreMechanicUniques?.add && Object.keys(snapshot.coreMechanicUniques.add).length > 0) ||
    (Array.isArray(snapshot.coreMechanicUniques?.remove) && snapshot.coreMechanicUniques.remove.length > 0)
  const hasPatterns = (Array.isArray(snapshot.uniqueMechanicPatterns?.add) && snapshot.uniqueMechanicPatterns.add.length > 0) ||
    (Array.isArray(snapshot.uniqueMechanicPatterns?.remove) && snapshot.uniqueMechanicPatterns.remove.length > 0)
  const hasProtected = (Array.isArray(snapshot.protectedUtilitySupports?.add) && snapshot.protectedUtilitySupports.add.length > 0) ||
    (Array.isArray(snapshot.protectedUtilitySupports?.remove) && snapshot.protectedUtilitySupports.remove.length > 0)
  const hasBlacklisted = (Array.isArray(snapshot.blacklistedCandidateSupports?.add) && snapshot.blacklistedCandidateSupports.add.length > 0) ||
    (Array.isArray(snapshot.blacklistedCandidateSupports?.remove) && snapshot.blacklistedCandidateSupports.remove.length > 0)
  const hasKeystones = (snapshot.disruptiveAddKeystones?.add && Object.keys(snapshot.disruptiveAddKeystones.add).length > 0) ||
    (Array.isArray(snapshot.disruptiveAddKeystones?.remove) && snapshot.disruptiveAddKeystones.remove.length > 0)
  const hasLoc = LOCALIZATION_OVERRIDE_SECTIONS.some(
    section => snapshot.localizationOverrides?.[section] && Object.keys(snapshot.localizationOverrides[section]).length > 0
  )
  const hasThresholds = snapshot.diagnosticThresholds && Object.keys(snapshot.diagnosticThresholds).length > 0
  const bp = snapshot.baselinePrices
  const hasBaselinePrices = Boolean(
    bp && typeof bp === 'object' && (
      bp.dcRate != null ||
      (bp.oils && Object.keys(bp.oils).length > 0) ||
      (bp.currencies && Object.keys(bp.currencies).length > 0)
    )
  )
  return !hasCoreUniques && !hasPatterns && !hasProtected && !hasBlacklisted && !hasKeystones && !hasLoc && !hasThresholds && !hasBaselinePrices
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`
}

export function computePobAdvisorPatchFingerprint(snapshot) {
  const normalized = sanitizePobAdvisorPatchSnapshot(snapshot)
  if (isEmptyPobAdvisorPatch(normalized)) return 'builtin:empty'
  // Intentionally omit volatile metadata like ruleVersion so unchanged patch payloads
  // avoid redundant Lua/JS cache rebuilds.
  return canonicalStringify({
    schemaVersion: normalized.schemaVersion,
    coreMechanicUniques: normalized.coreMechanicUniques,
    uniqueMechanicPatterns: normalized.uniqueMechanicPatterns,
    protectedUtilitySupports: normalized.protectedUtilitySupports,
    blacklistedCandidateSupports: normalized.blacklistedCandidateSupports,
    disruptiveAddKeystones: normalized.disruptiveAddKeystones,
    localizationOverrides: normalized.localizationOverrides,
    diagnosticThresholds: normalized.diagnosticThresholds,
    baselinePrices: normalized.baselinePrices
  })
}

export function resolveDiagnosticThresholds(overrides = null) {
  const cleaned = sanitizeDiagnosticThresholds(overrides)
  return {
    ...DEFAULT_DIAGNOSTIC_THRESHOLDS,
    ...cleaned
  }
}

export function resolveBaselinePrices(overrides = null) {
  const cleaned = sanitizeBaselinePrices(overrides)
  const dcRate = cleaned.dcRate ?? cleaned.currencies?.divine ?? DEFAULT_BASELINE_PRICES.dcRate
  const currencies = {
    ...DEFAULT_BASELINE_PRICES.currencies,
    ...(cleaned.currencies || {}),
    divine: cleaned.currencies?.divine ?? dcRate
  }
  return {
    dcRate,
    oils: {
      ...DEFAULT_BASELINE_PRICES.oils,
      ...(cleaned.oils || {})
    },
    currencies
  }
}
