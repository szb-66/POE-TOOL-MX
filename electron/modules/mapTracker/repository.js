import { mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createMapRun, migrateLegacyMapTrackerSettings, normalizeMapTrackerSettings } from './model.js'

const SCHEMA_VERSION = 1
const DEFAULT_MAX_CORRUPT_BACKUPS = 3
const RETRYABLE_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const IGNORABLE_SYNC_ERROR_CODES = new Set(['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EROFS'])
const BLANK_OR_NULL_PATTERN = /^[\s\u0000]*$/
// Legacy experience records are excluded before normalization, including null fields.
const hasLegacyExperience = (run) => Object.keys(run || {}).some((key) => key.startsWith('experience'))
const EDITABLE_FIELDS = new Set(['areaName', 'costChaos', 'manualAdjustments'])

function safeSegment(value) {
  const result = String(value || 'standard')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80)
  return result || 'standard'
}

function monthOf(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('地图记录时间无效')
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function listMonthKeysBetween(fromMs, toMs) {
  const start = new Date(Math.min(fromMs, toMs))
  const end = new Date(Math.max(fromMs, toMs))
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return []
  const months = []
  let year = start.getUTCFullYear()
  let month = start.getUTCMonth()
  const endYear = end.getUTCFullYear()
  const endMonth = end.getUTCMonth()
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month + 1).padStart(2, '0')}`)
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
    if (months.length > 120) break
  }
  return months
}

const mutationQueues = new Map()
function serializeMutation(filePath, operation) {
  const absolute = path.resolve(filePath)
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  const result = (mutationQueues.get(key) || Promise.resolve()).then(operation)
  const tail = result.catch(() => {}).finally(() => {
    if (mutationQueues.get(key) === tail) mutationQueues.delete(key)
  })
  mutationQueues.set(key, tail)
  return result
}

async function retryFileOperation(operation, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const delays = [50, 100, 200]
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!RETRYABLE_FS_CODES.has(error?.code) || attempt === delays.length) throw error
      await sleep(delays[attempt])
    }
  }
}

let atomicWriteSeq = 0
let corruptBackupSeq = 0

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cloneFallback(fallback) {
  if (fallback === null || fallback === undefined || typeof fallback !== 'object') return fallback
  return structuredClone(fallback)
}

function isCompatibleWithFallback(parsed, fallback) {
  if (fallback === null || fallback === undefined) return true
  if (Array.isArray(fallback)) return Array.isArray(parsed)
  if (isPlainObject(fallback)) return isPlainObject(parsed)
  return typeof parsed === typeof fallback
}

function isValidActiveRunEnvelope(value) {
  return isPlainObject(value) && isPlainObject(value.run)
}

function formatCorruptTimestamp(nowMs = Date.now()) {
  const date = new Date(nowMs)
  const iso = Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
  const compact = iso.replace(/[-:]/g, '').replace('.', '')
  corruptBackupSeq = (corruptBackupSeq + 1) % 10_000
  return `${compact}-${String(corruptBackupSeq).padStart(4, '0')}`
}

async function pruneCorruptBackups(filePath, { keepFileName = '', maxBackups = DEFAULT_MAX_CORRUPT_BACKUPS, sleep } = {}) {
  const limit = Math.max(1, Number.isInteger(maxBackups) ? maxBackups : DEFAULT_MAX_CORRUPT_BACKUPS)
  const dir = path.dirname(filePath)
  const prefix = `${path.basename(filePath)}.corrupt-`
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  const backups = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  const excess = backups.length - limit
  if (excess <= 0) return
  const removable = backups.filter((name) => name !== keepFileName).slice(0, excess)
  for (const name of removable) {
    await retryFileOperation(() => unlink(path.join(dir, name)), sleep).catch(() => {})
  }
}

async function quarantineCorruptFile(filePath, {
  reason = 'corrupt_json',
  error = null,
  maxBackups = DEFAULT_MAX_CORRUPT_BACKUPS,
  sleep,
  now = () => Date.now(),
  onCorrupt = null
} = {}) {
  const dir = path.dirname(filePath)
  const baseName = path.basename(filePath)
  const backupName = `${baseName}.corrupt-${formatCorruptTimestamp(now())}`
  const backupPath = path.join(dir, backupName)
  try {
    await retryFileOperation(() => rename(filePath, backupPath), sleep)
  } catch (renameError) {
    if (renameError?.code === 'ENOENT') {
      return { quarantined: false, backupPath: null, backupName: null }
    }
    console.warn(
      `[MapTrackerRepository] 隔离损坏文件失败 (${baseName}, reason=${reason}): ${renameError?.message || renameError}`
    )
    return { quarantined: false, backupPath: null, backupName: null }
  }

  await pruneCorruptBackups(filePath, { keepFileName: backupName, maxBackups, sleep })
  const detail = error?.message ? ` (${error.message})` : ''
  console.warn(
    `[MapTrackerRepository] 检测到损坏 JSON 文件 ${baseName} [${reason}]${detail}，已隔离备份为 ${backupName} 并回退默认状态`
  )
  try {
    onCorrupt?.({
      filePath,
      fileName: baseName,
      backupPath,
      backupName,
      reason,
      errorMessage: error?.message || null
    })
  } catch {
    // 忽略诊断回调异常，确保自愈回退不受阻断
  }
  return { quarantined: true, backupPath, backupName }
}

async function writeFileAndSync(filePath, content) {
  const handle = await open(filePath, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    try {
      await handle.sync()
    } catch (error) {
      if (!IGNORABLE_SYNC_ERROR_CODES.has(error?.code)) throw error
    }
  } finally {
    await handle.close()
  }
}

async function atomicWrite(filePath, value, { replace = rename, sleep, compact = false } = {}) {
  const content = compact ? JSON.stringify(value) : JSON.stringify(value, null, 2)
  if (typeof content !== 'string') {
    throw new TypeError('JSON 写入内容无法序列化')
  }
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.tmp-${process.pid}-${++atomicWriteSeq}`
  )
  try {
    await writeFileAndSync(temporary, content)
    await retryFileOperation(() => replace(temporary, filePath), sleep)
  } catch (error) {
    await retryFileOperation(() => unlink(temporary), sleep).catch(() => {})
    throw error
  }
}

async function readJson(filePath, fallback, {
  recoverCorrupt = false,
  validate = null,
  maxCorruptBackups = DEFAULT_MAX_CORRUPT_BACKUPS,
  sleep,
  now,
  onCorrupt = null
} = {}) {
  let raw
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return cloneFallback(fallback)
    throw error
  }

  if (recoverCorrupt && BLANK_OR_NULL_PATTERN.test(raw)) {
    await quarantineCorruptFile(filePath, {
      reason: 'empty_or_null_bytes',
      maxBackups: maxCorruptBackups,
      sleep,
      now,
      onCorrupt
    })
    return cloneFallback(fallback)
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    if (!recoverCorrupt) throw error
    await quarantineCorruptFile(filePath, {
      reason: 'syntax_error',
      error,
      maxBackups: maxCorruptBackups,
      sleep,
      now,
      onCorrupt
    })
    return cloneFallback(fallback)
  }

  if (recoverCorrupt) {
    const structureValid = typeof validate === 'function'
      ? Boolean(validate(parsed))
      : isCompatibleWithFallback(parsed, fallback)
    if (!structureValid) {
      await quarantineCorruptFile(filePath, {
        reason: 'invalid_structure',
        maxBackups: maxCorruptBackups,
        sleep,
        now,
        onCorrupt
      })
      return cloneFallback(fallback)
    }
  }

  return parsed
}

function compareRuns(a, b, direction = 'desc') {
  const value = String(a.startedAt).localeCompare(String(b.startedAt)) || String(a.id).localeCompare(String(b.id))
  return direction === 'asc' ? value : -value
}

export function csvEscape(value) {
  const text = Array.isArray(value) ? value.join(' | ') : value == null ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function runsToCsv(runs) {
  const hasValuation = runs.some((run) => Object.hasOwn(run || {}, 'grossChaos'))
  const columns = hasValuation
    ? ['startedAt', 'endedAt', 'areaName', 'areaId', 'areaLevel', 'mapTier', 'activeDurationMs', 'deaths', 'portalsUsed', 'lootCount', 'grossChaos', 'costChaos', 'netChaos', 'grossDivine', 'netDivine', 'character', 'endReason']
    : ['startedAt', 'endedAt', 'areaName', 'areaId', 'areaLevel', 'mapTier', 'activeDurationMs', 'deaths', 'portalsUsed', 'character', 'endReason']
  const rows = runs.map((run) => columns.map((key) => {
    const value = key === 'character' ? run.character?.name || '' : run[key]
    return csvEscape(value)
  }).join(','))
  return `\uFEFF${columns.join(',')}\r\n${rows.join('\r\n')}${rows.length ? '\r\n' : ''}`
}

export class MapTrackerRepository {
  constructor(userDataPath, { maxCorruptBackups = DEFAULT_MAX_CORRUPT_BACKUPS, onCorrupt = null, now = () => Date.now() } = {}) {
    this.root = path.join(path.resolve(userDataPath), 'map-tracker')
    this.settingsPath = path.join(this.root, 'settings.json')
    this.activePath = path.join(this.root, 'active-run.json')
    this.maxCorruptBackups = maxCorruptBackups
    this.onCorrupt = typeof onCorrupt === 'function' ? onCorrupt : null
    this.now = typeof now === 'function' ? now : () => Date.now()
  }

  setCorruptHandler(handler) {
    this.onCorrupt = typeof handler === 'function' ? handler : null
  }

  corruptReadOptions(validate = null) {
    return {
      recoverCorrupt: true,
      validate,
      maxCorruptBackups: this.maxCorruptBackups,
      now: this.now,
      onCorrupt: (event) => {
        if (typeof this.onCorrupt === 'function') {
          this.onCorrupt({ ...event, relativePath: this.relative(event.filePath) })
        }
      }
    }
  }

  shardPath(run) {
    return path.join(this.root, 'runs', safeSegment(run.league), `${monthOf(run.startedAt)}.json`)
  }

  relative(filePath) {
    return path.relative(this.root, filePath).replaceAll('\\', '/')
  }

  async saveStashEvent(event) {
    const frozen = structuredClone(event)
    if (!frozen.id || !Number.isFinite(Date.parse(frozen.recordedAt))) {
      throw new Error('入库事件标识或时间无效')
    }
    const filePath = path.join(this.root, 'stash-events', `${monthOf(frozen.recordedAt)}.json`)
    return serializeMutation(filePath, async () => {
      const shard = await readJson(filePath, { schemaVersion: SCHEMA_VERSION, events: [] })
      if (shard.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.events)) {
        throw new Error('入库记录分片损坏')
      }
      const existing = shard.events.find((item) => item.id === frozen.id)
      if (existing) return existing
      shard.events.push(frozen)
      await atomicWrite(filePath, shard, { compact: true })
      return frozen
    })
  }

  async saveStashEvents(events = []) {
    if (!Array.isArray(events) || events.length === 0) return []
    const prepared = events.map((event, index) => {
      const frozen = structuredClone(event)
      if (!frozen?.id || !Number.isFinite(Date.parse(frozen.recordedAt))) {
        throw new Error('入库事件标识或时间无效')
      }
      return {
        index,
        frozen,
        filePath: path.join(this.root, 'stash-events', `${monthOf(frozen.recordedAt)}.json`)
      }
    })
    const byFile = new Map()
    for (const entry of prepared) {
      let group = byFile.get(entry.filePath)
      if (!group) {
        group = []
        byFile.set(entry.filePath, group)
      }
      group.push(entry)
    }
    const results = new Array(prepared.length)
    for (const [filePath, group] of byFile) {
      await serializeMutation(filePath, async () => {
        const shard = await readJson(filePath, { schemaVersion: SCHEMA_VERSION, events: [] })
        if (shard.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.events)) {
          throw new Error('入库记录分片损坏')
        }
        const byId = new Map()
        for (const item of shard.events) {
          if (item?.id) byId.set(item.id, item)
        }
        let added = false
        for (const entry of group) {
          const existing = byId.get(entry.frozen.id)
          if (existing) {
            results[entry.index] = existing
          } else {
            shard.events.push(entry.frozen)
            byId.set(entry.frozen.id, entry.frozen)
            results[entry.index] = entry.frozen
            added = true
          }
        }
        if (added) {
          await atomicWrite(filePath, shard, { compact: true })
        }
      })
    }
    return results
  }

  async getStashEventsForRange(fromMs, toMs) {
    const months = listMonthKeysBetween(fromMs, toMs)
    const events = []
    const errors = []
    for (const month of months) {
      try {
        const shard = await readJson(path.join(this.root, 'stash-events', `${month}.json`), { schemaVersion: SCHEMA_VERSION, events: [] })
        if (shard.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.events)) throw new Error('schema')
        for (const event of shard.events) {
          const ts = Date.parse(event.recordedAt)
          if (Number.isFinite(ts) && ts >= fromMs && ts <= toMs) events.push(event)
        }
      } catch {
        errors.push(`入库记录分片损坏：${month}`)
      }
    }
    return { events, errors }
  }

  async getStashEvents(now = Date.now(), { fromMs = null } = {}) {
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    const defaultFrom = Math.min(start.getTime(), now - 24 * 3_600_000)
    const effectiveFrom = Number.isFinite(fromMs) ? Math.min(defaultFrom, fromMs) : defaultFrom
    return this.getStashEventsForRange(effectiveFrom, now)
  }

  async getStashEventsForRuns(runs = []) {
    if (!Array.isArray(runs) || runs.length === 0) return { events: [], errors: [] }
    const months = new Set()
    const runIdSet = new Set()
    for (const run of runs) {
      if (!run?.id) continue
      runIdSet.add(run.id)
      if (run.startedAt) months.add(monthOf(run.startedAt))
      if (run.endedAt) months.add(monthOf(run.endedAt))
    }
    const events = []
    const errors = []
    for (const month of months) {
      try {
        const shard = await readJson(path.join(this.root, 'stash-events', `${month}.json`), { schemaVersion: SCHEMA_VERSION, events: [] })
        if (shard.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.events)) throw new Error('schema')
        for (const event of shard.events) {
          if (event?.runId && runIdSet.has(event.runId)) events.push(event)
        }
      } catch {
        errors.push(`入库记录分片损坏：${month}`)
      }
    }
    return { events, errors }
  }

  async clearLegacyLoot() {
    const errors = []
    for (const filePath of [this.activePath, ...await this.listShardPaths()]) {
      try {
        await serializeMutation(filePath, async () => {
          const isActive = filePath === this.activePath
          const data = await readJson(
            filePath,
            null,
            isActive ? this.corruptReadOptions(isValidActiveRunEnvelope) : undefined
          )
          if (!data) return
          const runs = isActive ? [data.run] : data.runs
          if (!Array.isArray(runs)) throw new Error('schema')
          let changed = false
          for (const run of runs) {
            if (run && Object.hasOwn(run, 'loot')) {
              delete run.loot
              changed = true
            }
          }
          if (changed) await atomicWrite(filePath, data)
        })
      } catch {
        errors.push(`旧入库数据清理失败：${this.relative(filePath)}`)
      }
    }
    return errors
  }

  async getSettings({ persistMigration = false } = {}) {
    const raw = await readJson(this.settingsPath, null, this.corruptReadOptions(isPlainObject))
    if (!raw) return normalizeMapTrackerSettings()
    const { settings, migrated } = migrateLegacyMapTrackerSettings(raw)
    if (persistMigration && migrated) {
      return serializeMutation(this.settingsPath, async () => {
        const latestRaw = await readJson(this.settingsPath, null, this.corruptReadOptions(isPlainObject))
        if (!latestRaw) return normalizeMapTrackerSettings()
        const latest = migrateLegacyMapTrackerSettings(latestRaw)
        if (latest.migrated) await atomicWrite(this.settingsPath, latest.settings)
        return latest.settings
      })
    }
    return settings
  }

  async saveSettings(patch) {
    const frozen = structuredClone(patch)
    return serializeMutation(this.settingsPath, async () => {
      const current = await this.getSettings()
      const merged = {
        ...current,
        ...frozen,
        enhancements: { ...current.enhancements, ...(frozen.enhancements || {}) },
        overlay: { ...current.overlay, ...(frozen.overlay || {}) },
        valuation: {
          ...current.valuation,
          ...(frozen.valuation || {}),
          overrides: frozen.valuation && Object.hasOwn(frozen.valuation, 'overrides')
            ? frozen.valuation.overrides
            : current.valuation.overrides,
          excludedKeys: frozen.valuation && Object.hasOwn(frozen.valuation, 'excludedKeys')
            ? frozen.valuation.excludedKeys
            : current.valuation.excludedKeys
        }
      }
      const value = normalizeMapTrackerSettings(merged)
      await atomicWrite(this.settingsPath, value)
      return value
    })
  }

  async getActiveRun() {
    const value = await readJson(this.activePath, null, this.corruptReadOptions(isValidActiveRunEnvelope))
    return value?.run ? createMapRun(value.run) : null
  }

  async saveActiveRun(run) {
    const frozen = structuredClone(createMapRun(run))
    return serializeMutation(this.activePath, async () => {
      await atomicWrite(this.activePath, { schemaVersion: SCHEMA_VERSION, run: frozen })
      return frozen
    })
  }

  async clearActiveRun() {
    return serializeMutation(this.activePath, () =>
      retryFileOperation(() => unlink(this.activePath)).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    )
  }

  async saveRun(run) {
    const normalized = structuredClone(createMapRun(run))
    const filePath = this.shardPath(normalized)
    return serializeMutation(filePath, async () => {
      const shard = await readJson(filePath, { schemaVersion: SCHEMA_VERSION, runs: [] })
      if (shard.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.runs)) {
        throw new Error(`地图记录分片损坏：${this.relative(filePath)}`)
      }
      const runs = shard.runs.filter((item) => item.id !== normalized.id)
      runs.push(normalized)
      await atomicWrite(filePath, { schemaVersion: SCHEMA_VERSION, runs })
      return normalized
    })
  }

  async listShardPaths(filters = {}) {
    const base = path.join(this.root, 'runs')
    const leagues = filters.league
      ? [safeSegment(filters.league)]
      : await readdir(base, { withFileTypes: true })
          .then((items) => items.filter((item) => item.isDirectory()).map((item) => item.name))
          .catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)))
    const minMonth = filters.minMonth || null
    const maxMonth = filters.maxMonth || null
    const paths = []
    for (const league of leagues) {
      const dir = path.join(base, league)
      const files = await readdir(dir, { withFileTypes: true })
        .catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)))
      for (const item of files) {
        if (!item.isFile() || !/^\d{4}-\d{2}\.json$/.test(item.name)) continue
        const month = item.name.slice(0, 7)
        if (minMonth && month < minMonth) continue
        if (maxMonth && month > maxMonth) continue
        paths.push(path.join(dir, item.name))
      }
    }
    return paths
  }

  async recentRuns(fromMs) {
    const minMonth = Number.isFinite(fromMs) ? monthOf(fromMs - 24 * 3_600_000) : null
    return this.all({ minMonth })
  }

  async all(filters = {}) {
    const errors = []
    const runs = []
    const fromMs = filters.from ? Date.parse(filters.from) : NaN
    const toMs = filters.to ? Date.parse(filters.to) : NaN
    const shardFilters = {
      league: filters.league,
      minMonth: filters.minMonth || (Number.isFinite(fromMs) ? monthOf(fromMs - 24 * 3_600_000) : null),
      maxMonth: filters.maxMonth || (Number.isFinite(toMs) ? monthOf(toMs + 24 * 3_600_000) : null)
    }
    for (const filePath of await this.listShardPaths(shardFilters)) {
      try {
        const shard = await readJson(filePath, null)
        if (shard?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.runs)) throw new Error('schema')
        runs.push(...shard.runs.filter((run) => !hasLegacyExperience(run)).map(createMapRun))
      } catch {
        errors.push(`地图记录分片损坏：${this.relative(filePath)}`)
      }
    }
    const needle = String(filters.map || '').trim().toLocaleLowerCase()
    const filtered = runs.filter((run) => {
      if (filters.league && run.league !== filters.league) return false
      const runMs = Date.parse(run.startedAt)
      if (Number.isFinite(fromMs) && (!Number.isFinite(runMs) || runMs < fromMs)) return false
      if (Number.isFinite(toMs) && (!Number.isFinite(runMs) || runMs > toMs)) return false
      if (needle && !`${run.areaName} ${run.areaId}`.toLocaleLowerCase().includes(needle)) return false
      return true
    })
    filtered.sort((a, b) => compareRuns(a, b, filters.direction))
    return { runs: filtered, errors }
  }

  async query(filters = {}) {
    const { runs, errors } = await this.all(filters)
    const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize) || 25))
    const totalPages = Math.max(1, Math.ceil(runs.length / pageSize))
    const page = Math.min(totalPages, Math.max(1, Number(filters.page) || 1))
    return {
      items: runs.slice((page - 1) * pageSize, page * pageSize),
      total: runs.length,
      page,
      pageSize,
      errors
    }
  }

  async findShard(id) {
    for (const filePath of await this.listShardPaths()) {
      let shard
      try {
        shard = await readJson(filePath, null)
      } catch {
        continue
      }
      if (shard?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(shard.runs)) continue
      const index = shard.runs.findIndex((run) => run.id === id && !hasLegacyExperience(run))
      if (index >= 0) return { filePath, shard, index }
    }
    throw new Error('未找到地图记录')
  }

  async editRun(id, patch = {}) {
    patch = structuredClone(patch)
    const located = await this.findShard(String(id || ''))
    return serializeMutation(located.filePath, async () => {
      const found = await this.findShard(String(id || ''))
      const allowed = {}
      for (const [key, value] of Object.entries(patch || {})) {
        if (EDITABLE_FIELDS.has(key)) allowed[key] = value
      }
      found.shard.runs[found.index] = createMapRun({
        ...found.shard.runs[found.index],
        ...allowed,
        id: found.shard.runs[found.index].id
      })
      await atomicWrite(found.filePath, found.shard)
      return found.shard.runs[found.index]
    })
  }

  async deleteRun(id) {
    const located = await this.findShard(String(id || ''))
    return serializeMutation(located.filePath, async () => {
      const found = await this.findShard(String(id || ''))
      const [removed] = found.shard.runs.splice(found.index, 1)
      await atomicWrite(found.filePath, found.shard)
      return createMapRun(removed)
    })
  }

  async exportCsv(filters, filePath, enrichRuns = null) {
    const { runs, errors } = await this.all(filters)
    if (errors.length) throw new Error('存在损坏分片，无法完整导出')
    const rows = typeof enrichRuns === 'function' ? await enrichRuns(runs) : runs
    await writeFile(path.resolve(filePath), runsToCsv(rows), 'utf8')
    return { count: rows.length }
  }
}

export { atomicWrite, atomicWrite as writeJson, DEFAULT_MAX_CORRUPT_BACKUPS, readJson, safeSegment }
