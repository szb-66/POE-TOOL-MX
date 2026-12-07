import fs from 'node:fs'
import path from 'node:path'
import {
  PRICE_CHECK_RARITY_VALUES,
  PRICE_CHECK_STATE_FILTERS,
  PRICE_CHECK_STATE_VALUES
} from '../../../shared/priceCheckMetadata.js'
import {
  AUTO_LEARNABLE_STAT_TYPES,
  HABIT_KINDS,
  HABIT_PIN_MODES,
  formatHabitScopeLabel,
  formatRarityHabitLabel,
  formatStateHabitLabel,
  formatStatTypeHabitLabel,
  makeRarityHabitKey,
  makeStateHabitKey,
  normalizeStatDisplayLabel,
  parseRarityHabitKey,
  parseStateHabitKey,
  resolveHabitScope,
  resolveStatHabitKey,
  resolveStatTypeHabitKey
} from '../../../shared/priceCheckSelectionHabits.js'

const HABITS_SCHEMA_VERSION = 1
const DECAY_FACTOR = 0.78
const SCORE_CLAMP = 4
const STREAK_CONFIRM_COUNT = 2
const STREAK_MIN_SCORE = 1.2
const STRONG_SCORE_THRESHOLD = 1.75
const STATE_STREAK_MIN_SCORE = 1.2
const STATE_MARGIN_THRESHOLD = 0.5
const MAX_LEARNED_STATS_PER_SCOPE = 200
const MAX_LEARNED_OTHER_PER_SCOPE = 64
const MAX_RECENT_SESSIONS = 40

const ALLOWED_STATE_VALUES = new Set(PRICE_CHECK_STATE_VALUES)
const ALLOWED_RARITY_VALUES = new Set(PRICE_CHECK_RARITY_VALUES)
const VALID_STATE_KEYS = new Set(PRICE_CHECK_STATE_FILTERS.map(({ key }) => key))

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function safeText(value, max = 160) {
  return String(value || '').trim().slice(0, max)
}

function createEmptyBucket() {
  return {
    stat: {},
    statType: {},
    property: {},
    identity: {},
    state: {},
    rarity: {}
  }
}

function createEmptyScope(label = '') {
  return {
    label: safeText(label, 120),
    pins: createEmptyBucket(),
    learned: createEmptyBucket()
  }
}

function createEmptyData() {
  return {
    version: HABITS_SCHEMA_VERSION,
    learningEnabled: true,
    updatedAt: 0,
    scopes: {}
  }
}

import { decideLearnedBoolean, decideLearnedRarityValue, decideLearnedStateValue } from './selectionHabitsCore.js'
export { decideLearnedBoolean, decideLearnedRarityValue, decideLearnedStateValue }

function applyBooleanObservation(previous, enabled, label, now) {
  const prev = previous && typeof previous === 'object' ? previous : null
  const prevScore = Number(prev?.score) || 0
  const target = enabled ? 1 : -1
  const score = Math.round(clamp(prevScore * DECAY_FACTOR + target, -SCORE_CLAMP, SCORE_CLAMP) * 1000) / 1000
  const streakCount = prev && prev.streakValue === enabled
    ? Math.min((Number(prev.streakCount) || 0) + 1, 20)
    : 1
  return {
    score,
    streakValue: Boolean(enabled),
    streakCount,
    samples: Math.min((Number(prev?.samples) || 0) + 1, 9999),
    label: safeText(label || prev?.label, 140),
    updatedAt: now
  }
}

function applyOptionObservation(previous, value, label, now, allowedValues) {
  const prev = previous && typeof previous === 'object' ? previous : null
  const prevScores = prev?.scores && typeof prev.scores === 'object' ? prev.scores : {}
  const nextScores = {}
  for (const candidate of allowedValues) {
    const decayed = (Number(prevScores[candidate]) || 0) * DECAY_FACTOR
    const updated = candidate === value ? decayed + 1 : decayed
    nextScores[candidate] = Math.round(clamp(updated, 0, SCORE_CLAMP) * 1000) / 1000
  }
  const streakCount = prev && prev.lastValue === value
    ? Math.min((Number(prev.streakCount) || 0) + 1, 20)
    : 1
  return {
    scores: nextScores,
    lastValue: value,
    streakCount,
    samples: Math.min((Number(prev?.samples) || 0) + 1, 9999),
    label: safeText(label || prev?.label, 140),
    updatedAt: now
  }
}

function sanitizePinEntry(kind, raw) {
  if (!raw || typeof raw !== 'object') return null
  if (kind === 'state' || kind === 'rarity') {
    const allowed = kind === 'rarity' ? ALLOWED_RARITY_VALUES : ALLOWED_STATE_VALUES
    const value = allowed.has(raw.value) ? raw.value : null
    if (!value) return null
    return {
      mode: HABIT_PIN_MODES.VALUE,
      value,
      label: safeText(raw.label, 140),
      updatedAt: Number(raw.updatedAt) || 0
    }
  }
  if (raw.mode !== HABIT_PIN_MODES.ALWAYS && raw.mode !== HABIT_PIN_MODES.NEVER) return null
  return {
    mode: raw.mode,
    label: safeText(raw.label, 140),
    updatedAt: Number(raw.updatedAt) || 0
  }
}

function sanitizeLearnedEntry(kind, raw) {
  if (!raw || typeof raw !== 'object') return null
  if (kind === 'state' || kind === 'rarity') {
    const values = kind === 'rarity' ? PRICE_CHECK_RARITY_VALUES : PRICE_CHECK_STATE_VALUES
    const allowed = kind === 'rarity' ? ALLOWED_RARITY_VALUES : ALLOWED_STATE_VALUES
    const lastValue = allowed.has(raw.lastValue) ? raw.lastValue : 'any'
    const scores = Object.fromEntries(values.map((val) => [
      val,
      Math.round(clamp(Number(raw.scores?.[val]) || 0, 0, SCORE_CLAMP) * 1000) / 1000
    ]))
    return {
      scores,
      lastValue,
      streakCount: Math.max(0, Math.min(20, Math.floor(Number(raw.streakCount) || 0))),
      samples: Math.max(0, Math.min(9999, Math.floor(Number(raw.samples) || 0))),
      label: safeText(raw.label, 140),
      updatedAt: Number(raw.updatedAt) || 0
    }
  }
  if (typeof raw.streakValue !== 'boolean') return null
  return {
    score: Math.round(clamp(Number(raw.score) || 0, -SCORE_CLAMP, SCORE_CLAMP) * 1000) / 1000,
    streakValue: raw.streakValue,
    streakCount: Math.max(0, Math.min(20, Math.floor(Number(raw.streakCount) || 0))),
    samples: Math.max(0, Math.min(9999, Math.floor(Number(raw.samples) || 0))),
    label: safeText(raw.label, 140),
    updatedAt: Number(raw.updatedAt) || 0
  }
}

function sanitizeData(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyData()
  const data = createEmptyData()
  data.learningEnabled = raw.learningEnabled !== false
  data.updatedAt = Number(raw.updatedAt) || 0
  if (!raw.scopes || typeof raw.scopes !== 'object') return data
  for (const [scopeKey, rawScope] of Object.entries(raw.scopes)) {
    const cleanScopeKey = safeText(scopeKey, 80)
    if (!cleanScopeKey || !rawScope || typeof rawScope !== 'object') continue
    const scope = createEmptyScope(rawScope.label || formatHabitScopeLabel(cleanScopeKey))
    for (const kind of HABIT_KINDS) {
      const rawPins = rawScope.pins?.[kind]
      if (rawPins && typeof rawPins === 'object') {
        for (const [entryKey, rawEntry] of Object.entries(rawPins)) {
          const cleanKey = safeText(entryKey, 160)
          if (!cleanKey) continue
          const entry = sanitizePinEntry(kind, rawEntry)
          if (entry) scope.pins[kind][cleanKey] = entry
        }
      }
      const rawLearned = rawScope.learned?.[kind]
      if (rawLearned && typeof rawLearned === 'object') {
        for (const [entryKey, rawEntry] of Object.entries(rawLearned)) {
          const cleanKey = safeText(entryKey, 160)
          if (!cleanKey) continue
          const entry = sanitizeLearnedEntry(kind, rawEntry)
          if (entry) scope.learned[kind][cleanKey] = entry
        }
      }
    }
    if (!isScopeEmpty(scope)) data.scopes[cleanScopeKey] = scope
  }
  return data
}

function isScopeEmpty(scope) {
  if (!scope) return true
  for (const kind of HABIT_KINDS) {
    if (Object.keys(scope.pins?.[kind] || {}).length > 0) return false
    if (Object.keys(scope.learned?.[kind] || {}).length > 0) return false
  }
  return true
}

function pruneLearnedBucket(bucket, maxEntries) {
  const keys = Object.keys(bucket)
  if (keys.length <= maxEntries) return
  keys.sort((a, b) => (Number(bucket[a]?.updatedAt) || 0) - (Number(bucket[b]?.updatedAt) || 0))
  const removeCount = keys.length - maxEntries
  for (let i = 0; i < removeCount; i += 1) {
    delete bucket[keys[i]]
  }
}

function extractSearchObservations(model) {
  const scope = resolveHabitScope(model)
  const observations = {
    scope,
    stat: new Map(),
    statType: new Map(),
    property: new Map(),
    identity: new Map(),
    state: new Map(),
    rarity: new Map()
  }

  // 1. Stats + statType grouped observation
  const groupStats = new Map()
  for (const stat of model.stats || []) {
    const statKey = resolveStatHabitKey(stat)
    if (!statKey) continue
    const enabled = Boolean(stat.enabled)
    const label = normalizeStatDisplayLabel(stat)
    const systemEnabled = typeof stat.autoSelection?.systemEnabled === 'boolean'
      ? stat.autoSelection.systemEnabled
      : null
    observations.stat.set(statKey, { enabled, label, systemEnabled })

    const statTypeKey = resolveStatTypeHabitKey(stat)
    if (statTypeKey && AUTO_LEARNABLE_STAT_TYPES.has(statTypeKey)) {
      const group = groupStats.get(statTypeKey) || { total: 0, enabledCount: 0, systemEnabledCount: 0, hasSystemMeta: true }
      group.total += 1
      if (enabled) group.enabledCount += 1
      if (typeof systemEnabled === 'boolean') {
        if (systemEnabled) group.systemEnabledCount += 1
      } else {
        group.hasSystemMeta = false
      }
      groupStats.set(statTypeKey, group)
    }
  }
  for (const [statTypeKey, group] of groupStats.entries()) {
    if (group.total <= 0) continue
    const systemUniform = group.hasSystemMeta
      ? (group.systemEnabledCount === group.total ? true : (group.systemEnabledCount === 0 ? false : null))
      : null
    if (group.enabledCount === group.total) {
      observations.statType.set(statTypeKey, {
        enabled: true,
        systemEnabled: systemUniform,
        label: formatStatTypeHabitLabel(statTypeKey)
      })
    } else if (group.enabledCount === 0) {
      observations.statType.set(statTypeKey, {
        enabled: false,
        systemEnabled: systemUniform,
        label: formatStatTypeHabitLabel(statTypeKey)
      })
    }
  }

  // 2. Properties
  for (const property of model.properties || []) {
    const id = safeText(property?.id, 64)
    if (!id) continue
    const systemEnabled = typeof property.autoSelection?.systemEnabled === 'boolean'
      ? property.autoSelection.systemEnabled
      : null
    observations.property.set(id, {
      enabled: Boolean(property.enabled),
      systemEnabled,
      label: safeText(property.label || id, 80)
    })
  }

  // 3. Toggleable identity name / baseType
  const identity = model.identity
  const item = model.item
  const canToggleIdentity = Boolean(
    identity?.category &&
    item?.rarity !== '传奇' &&
    identity.category !== 'map' &&
    identity.category !== 'chart' &&
    !identity.displayName &&
    (identity.name || item?.name)
  )
  if (canToggleIdentity) {
    const systemEnabled = typeof model.identityAutoSelection?.systemEnabled === 'boolean'
      ? model.identityAutoSelection.systemEnabled
      : null
    observations.identity.set('nameEnabled', {
      enabled: identity.nameEnabled !== false,
      systemEnabled,
      label: '保留具体底材名称'
    })
  }

  // 4. State filters (context-aware by item fact)
  const facts = model.facts || {}
  const stateFilters = model.stateFilters || {}
  const stateMeta = model.stateFiltersAutoSelection || {}
  for (const { key } of PRICE_CHECK_STATE_FILTERS) {
    if (!VALID_STATE_KEYS.has(key)) continue
    const value = stateFilters[key]
    if (!ALLOWED_STATE_VALUES.has(value)) continue
    const factValue = Boolean(facts[key])
    const habitKey = makeStateHabitKey(key, factValue)
    const meta = stateMeta[key]
    const systemValue = ALLOWED_STATE_VALUES.has(meta?.systemValue) ? meta.systemValue : null
    // Only learn state filter when user changed it away from system default or when already being tracked
    observations.state.set(habitKey, {
      value,
      systemValue,
      label: formatStateHabitLabel(habitKey)
    })
  }

  // 5. Rarity filter (context-aware by item original rarity)
  const rarityHabitKey = makeRarityHabitKey(model.item?.rarity)
  if (rarityHabitKey && ALLOWED_RARITY_VALUES.has(model.rarityFilter)) {
    const rarityMeta = model.rarityFilterAutoSelection
    const systemValue = ALLOWED_RARITY_VALUES.has(rarityMeta?.systemValue) ? rarityMeta.systemValue : null
    observations.rarity.set(rarityHabitKey, {
      value: model.rarityFilter,
      systemValue,
      label: formatRarityHabitLabel(rarityHabitKey)
    })
  }

  return observations
}

export class PriceCheckSelectionHabitStore {
  constructor({ filePath = null, now = () => Date.now() } = {}) {
    this.filePath = filePath ? String(filePath) : null
    this.now = now
    this.data = createEmptyData()
    this.sessionSnapshots = new Map()
    if (this.filePath) this.load()
  }

  load() {
    if (!this.filePath) return
    try {
      if (!fs.existsSync(this.filePath)) {
        this.data = createEmptyData()
        return
      }
      const text = fs.readFileSync(this.filePath, 'utf8')
      this.data = sanitizeData(JSON.parse(text))
    } catch {
      this.data = createEmptyData()
    }
  }

  save() {
    if (!this.filePath) return
    try {
      const dir = path.dirname(this.filePath)
      fs.mkdirSync(dir, { recursive: true })
      const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tempPath, JSON.stringify(this.data, null, 2), 'utf8')
      fs.renameSync(tempPath, this.filePath)
    } catch {
      /* 持久化失败时不阻断主查价流程 */
    }
  }

  ensureScope(scopeKey, label = '') {
    const cleanKey = safeText(scopeKey, 80)
    if (!cleanKey) return null
    if (!this.data.scopes[cleanKey]) {
      this.data.scopes[cleanKey] = createEmptyScope(label || formatHabitScopeLabel(cleanKey))
    } else if (label && !this.data.scopes[cleanKey].label) {
      this.data.scopes[cleanKey].label = safeText(label, 120)
    }
    return this.data.scopes[cleanKey]
  }

  cleanupScopeIfEmpty(scopeKey) {
    if (this.data.scopes[scopeKey] && isScopeEmpty(this.data.scopes[scopeKey])) {
      delete this.data.scopes[scopeKey]
    }
  }

  getProfile() {
    return {
      learningEnabled: this.data.learningEnabled,
      scopes: structuredClone(this.data.scopes)
    }
  }

  getScopeProfile(scopeKey) {
    const scope = this.data.scopes[String(scopeKey || '')]
    return {
      learningEnabled: this.data.learningEnabled,
      scope: scope ? structuredClone(scope) : null
    }
  }

  setLearningEnabled(enabled) {
    const next = Boolean(enabled)
    if (this.data.learningEnabled === next) return this.getSnapshot()
    this.data.learningEnabled = next
    this.data.updatedAt = this.now()
    this.save()
    return this.getSnapshot()
  }

  setPin({ scopeKey, scopeLabel = '', kind, key, mode = null, value = null, label = '' } = {}) {
    const cleanScope = safeText(scopeKey, 80)
    const cleanKind = HABIT_KINDS.includes(kind) ? kind : ''
    const cleanKey = safeText(key, 160)
    if (!cleanScope || !cleanKind || !cleanKey) {
      throw new Error('无效的查价固定参数')
    }
    if (mode == null || mode === '' || mode === 'clear') {
      const existingScope = this.data.scopes[cleanScope]
      if (existingScope?.pins?.[cleanKind]?.[cleanKey]) {
        delete existingScope.pins[cleanKind][cleanKey]
        this.cleanupScopeIfEmpty(cleanScope)
        this.data.updatedAt = this.now()
        this.save()
      }
      return this.getSnapshot()
    }
    const scope = this.ensureScope(cleanScope, scopeLabel)
    const now = this.now()
    if (cleanKind === 'state') {
      const parsed = parseStateHabitKey(cleanKey)
      if (!parsed || !VALID_STATE_KEYS.has(parsed.stateKey) || !ALLOWED_STATE_VALUES.has(value)) {
        throw new Error('无效的状态过滤固定值')
      }
      scope.pins.state[cleanKey] = {
        mode: HABIT_PIN_MODES.VALUE,
        value,
        label: safeText(label || formatStateHabitLabel(cleanKey), 140),
        updatedAt: now
      }
    } else if (cleanKind === 'rarity') {
      const parsed = parseRarityHabitKey(cleanKey)
      if (!parsed || !ALLOWED_RARITY_VALUES.has(value)) {
        throw new Error('无效的稀有度过滤固定值')
      }
      scope.pins.rarity[cleanKey] = {
        mode: HABIT_PIN_MODES.VALUE,
        value,
        label: safeText(label || formatRarityHabitLabel(cleanKey), 140),
        updatedAt: now
      }
    } else {
      if (mode !== HABIT_PIN_MODES.ALWAYS && mode !== HABIT_PIN_MODES.NEVER) {
        throw new Error('无效的固定模式')
      }
      const fallbackLabel = cleanKind === 'statType'
        ? formatStatTypeHabitLabel(cleanKey)
        : (cleanKind === 'identity' ? '保留具体底材名称' : cleanKey)
      scope.pins[cleanKind][cleanKey] = {
        mode,
        label: safeText(label || scope.learned?.[cleanKind]?.[cleanKey]?.label || fallbackLabel, 140),
        updatedAt: now
      }
    }
    this.data.updatedAt = now
    this.save()
    return this.getSnapshot()
  }

  removeEntry({ scopeKey, bucket = 'learned', kind, key } = {}) {
    const cleanScope = safeText(scopeKey, 80)
    const cleanBucket = bucket === 'pins' ? 'pins' : 'learned'
    const cleanKind = HABIT_KINDS.includes(kind) ? kind : ''
    const cleanKey = safeText(key, 160)
    if (!cleanScope || !cleanKind || !cleanKey) return this.getSnapshot()
    const scope = this.data.scopes[cleanScope]
    if (scope?.[cleanBucket]?.[cleanKind]?.[cleanKey]) {
      delete scope[cleanBucket][cleanKind][cleanKey]
      this.cleanupScopeIfEmpty(cleanScope)
      this.data.updatedAt = this.now()
      this.save()
    }
    return this.getSnapshot()
  }

  reset({ scopeKey = null, includePins = true } = {}) {
    const now = this.now()
    if (scopeKey) {
      const cleanScope = safeText(scopeKey, 80)
      const scope = this.data.scopes[cleanScope]
      if (scope) {
        if (includePins) {
          delete this.data.scopes[cleanScope]
        } else {
          scope.learned = createEmptyBucket()
          this.cleanupScopeIfEmpty(cleanScope)
        }
        this.data.updatedAt = now
        this.save()
      }
      return this.getSnapshot()
    }
    if (includePins) {
      this.data.scopes = {}
    } else {
      for (const [key, scope] of Object.entries(this.data.scopes)) {
        scope.learned = createEmptyBucket()
        if (isScopeEmpty(scope)) delete this.data.scopes[key]
      }
    }
    this.sessionSnapshots.clear()
    this.data.updatedAt = now
    this.save()
    return this.getSnapshot()
  }

  /**
   * Record a user-submitted search (`rerun`) in `auto` mode.
   * Deduplicates repeated reruns within the same capture session by restoring
   * the pre-session baseline for that scope before applying the latest submitted state.
   */
  recordSearch({ sessionId = null, model, options = {} } = {}) {
    if (!this.data.learningEnabled) return { recorded: false, snapshot: null }
    if ((options?.initialSelection || 'auto') !== 'auto') return { recorded: false, snapshot: null }
    if (!model || typeof model !== 'object' || model.identityResolution?.required) {
      return { recorded: false, snapshot: null }
    }

    const observations = extractSearchObservations(model)
    const scopeKey = observations.scope.key
    if (!scopeKey) return { recorded: false, snapshot: null }

    const sessionKey = sessionId ? `${sessionId}:${scopeKey}` : null
    let baseLearned
    if (sessionKey && this.sessionSnapshots.has(sessionKey)) {
      baseLearned = structuredClone(this.sessionSnapshots.get(sessionKey))
    } else {
      const existing = this.data.scopes[scopeKey]?.learned
      baseLearned = existing ? structuredClone(existing) : createEmptyBucket()
      if (sessionKey) {
        this.sessionSnapshots.set(sessionKey, structuredClone(baseLearned))
        if (this.sessionSnapshots.size > MAX_RECENT_SESSIONS) {
          const oldest = this.sessionSnapshots.keys().next().value
          this.sessionSnapshots.delete(oldest)
        }
      }
    }

    const now = this.now()
    let changed = false

    const applyBoolMap = (kind, obsMap, skipUnchangedSystem = false) => {
      for (const [entryKey, obs] of obsMap.entries()) {
        const prev = baseLearned[kind][entryKey]
        if (skipUnchangedSystem && !prev && obs.systemEnabled === obs.enabled) {
          continue
        }
        baseLearned[kind][entryKey] = applyBooleanObservation(prev, obs.enabled, obs.label, now)
        changed = true
      }
    }

    // Only start tracking an entry when user deviates from system default OR the entry already exists
    // (avoids polluting the habit store with untouched system-default rows).
    applyBoolMap('stat', observations.stat, true)
    applyBoolMap('statType', observations.statType, true)
    applyBoolMap('property', observations.property, true)
    applyBoolMap('identity', observations.identity, true)

    for (const [entryKey, obs] of observations.state.entries()) {
      const prev = baseLearned.state[entryKey]
      if (!prev && obs.systemValue != null && obs.value === obs.systemValue) continue
      baseLearned.state[entryKey] = applyOptionObservation(prev, obs.value, obs.label, now, PRICE_CHECK_STATE_VALUES)
      changed = true
    }

    for (const [entryKey, obs] of observations.rarity.entries()) {
      const prev = baseLearned.rarity[entryKey]
      if (!prev && obs.systemValue != null && obs.value === obs.systemValue) continue
      baseLearned.rarity[entryKey] = applyOptionObservation(prev, obs.value, obs.label, now, PRICE_CHECK_RARITY_VALUES)
      changed = true
    }

    if (!changed) return { recorded: false, snapshot: null }

    pruneLearnedBucket(baseLearned.stat, MAX_LEARNED_STATS_PER_SCOPE)
    pruneLearnedBucket(baseLearned.statType, MAX_LEARNED_OTHER_PER_SCOPE)
    pruneLearnedBucket(baseLearned.property, MAX_LEARNED_OTHER_PER_SCOPE)
    pruneLearnedBucket(baseLearned.identity, MAX_LEARNED_OTHER_PER_SCOPE)
    pruneLearnedBucket(baseLearned.state, MAX_LEARNED_OTHER_PER_SCOPE)
    pruneLearnedBucket(baseLearned.rarity, MAX_LEARNED_OTHER_PER_SCOPE)

    const scope = this.ensureScope(scopeKey, observations.scope.label)
    scope.learned = baseLearned
    this.data.updatedAt = now
    this.save()
    return { recorded: true, snapshot: this.getSnapshot() }
  }

  getSnapshot() {
    const scopes = Object.entries(this.data.scopes)
      .map(([scopeKey, scope]) => {
        const pins = []
        const learned = []
        for (const kind of HABIT_KINDS) {
          for (const [key, entry] of Object.entries(scope.pins?.[kind] || {})) {
            pins.push({
              scopeKey,
              kind,
              key,
              mode: entry.mode,
              value: entry.value ?? null,
              label: entry.label || (kind === 'statType'
                ? formatStatTypeHabitLabel(key)
                : (kind === 'rarity' ? formatRarityHabitLabel(key) : key)),
              updatedAt: entry.updatedAt || 0
            })
          }
          for (const [key, entry] of Object.entries(scope.learned?.[kind] || {})) {
            const isOptionKind = kind === 'state' || kind === 'rarity'
            const decision = kind === 'state'
              ? decideLearnedStateValue(entry)
              : (kind === 'rarity' ? decideLearnedRarityValue(entry) : decideLearnedBoolean(entry))
            const active = decision !== null
            // Include active habits and recently accumulating entries (at least 1 sample with non-trivial lean)
            if (!active && (Number(entry.samples) || 0) <= 0) continue
            learned.push({
              scopeKey,
              kind,
              key,
              decision,
              active,
              score: isOptionKind ? (entry.scores?.[entry.lastValue] || 0) : (Number(entry.score) || 0),
              streakCount: Number(entry.streakCount) || 0,
              streakValue: isOptionKind ? entry.lastValue : entry.streakValue,
              samples: Number(entry.samples) || 0,
              label: entry.label || (kind === 'statType'
                ? formatStatTypeHabitLabel(key)
                : (kind === 'rarity' ? formatRarityHabitLabel(key) : key)),
              updatedAt: entry.updatedAt || 0
            })
          }
        }
        pins.sort((a, b) => (b.updatedAt - a.updatedAt) || a.key.localeCompare(b.key))
        learned.sort((a, b) => Number(b.active) - Number(a.active) || (b.updatedAt - a.updatedAt))
        return {
          scopeKey,
          label: scope.label || formatHabitScopeLabel(scopeKey),
          pinCount: pins.length,
          activeLearnedCount: learned.filter((item) => item.active).length,
          learnedCount: learned.length,
          pins,
          learned
        }
      })
      .sort((a, b) => (b.pinCount + b.activeLearnedCount) - (a.pinCount + a.activeLearnedCount) || a.scopeKey.localeCompare(b.scopeKey))

    return {
      version: HABITS_SCHEMA_VERSION,
      learningEnabled: this.data.learningEnabled,
      updatedAt: this.data.updatedAt,
      totalPins: scopes.reduce((sum, item) => sum + item.pinCount, 0),
      totalActiveLearned: scopes.reduce((sum, item) => sum + item.activeLearnedCount, 0),
      scopes
    }
  }
}
