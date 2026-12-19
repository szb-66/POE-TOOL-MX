import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const MAX_SNAPSHOTS_PER_LEAGUE = 60

function safeFileSegment(value) {
  return String(value || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'default'
}

function defaultLeaguePreferences() {
  return {
    selectedTabIds: null, // null 表示尚未初始化，首次列出仓库页时触发智能预选
    overrides: {},
    excludedKeys: [],
    displayUnit: 'divine',
    excludeEstimated: false,
    minUnitChaos: 0,
    autoSaveSnapshot: true,
    sellCompareMinTotalChaos: 20,
    sellCompareCustomRate: null
  }
}

export class StashValuationRepository {
  constructor(storageRoot) {
    this.storageRoot = String(storageRoot || '')
    this.preferencesCache = null
    this.preferencesWriteQueue = Promise.resolve()
  }

  get preferencesFile() {
    return path.join(this.storageRoot, 'preferences.json')
  }

  snapshotsFile(league) {
    return path.join(this.storageRoot, 'snapshots', `${safeFileSegment(league)}.json`)
  }

  async ensureRoot() {
    if (!this.storageRoot) return
    await fs.mkdir(this.storageRoot, { recursive: true })
  }

  async loadAllPreferences() {
    if (this.preferencesCache) return this.preferencesCache
    try {
      const raw = JSON.parse(await fs.readFile(this.preferencesFile, 'utf8'))
      this.preferencesCache = raw && typeof raw === 'object' ? raw : { version: 1, byLeague: {} }
      if (!this.preferencesCache.byLeague || typeof this.preferencesCache.byLeague !== 'object') {
        this.preferencesCache.byLeague = {}
      }
    } catch {
      this.preferencesCache = { version: 1, byLeague: {} }
    }
    return this.preferencesCache
  }

  _enqueuePreferencesWrite(operation) {
    const next = this.preferencesWriteQueue.then(
      () => operation(),
      () => operation()
    )
    this.preferencesWriteQueue = next.then(() => {}, () => {})
    return next
  }

  async persistPreferences() {
    if (!this.storageRoot || !this.preferencesCache) return
    await this.ensureRoot()
    const payload = JSON.stringify(this.preferencesCache, null, 2)
    const tmpFile = `${this.preferencesFile}.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(tmpFile, payload, 'utf8')
      await fs.rename(tmpFile, this.preferencesFile)
    } catch (error) {
      await fs.unlink(tmpFile).catch(() => {})
      throw error
    }
  }

  async getLeaguePreferences(league) {
    const key = String(league || '').trim()
    const all = await this.loadAllPreferences()
    const stored = key && all.byLeague[key] ? all.byLeague[key] : {}
    return {
      ...defaultLeaguePreferences(),
      ...stored,
      overrides: { ...(stored.overrides || {}) },
      excludedKeys: Array.isArray(stored.excludedKeys) ? [...stored.excludedKeys] : []
    }
  }

  async _updateLeaguePreferencesUnlocked(league, patch = {}) {
    const key = String(league || '').trim()
    if (!key) return defaultLeaguePreferences()
    const all = await this.loadAllPreferences()
    const current = await this.getLeaguePreferences(key)
    const next = { ...current }

    if (patch.selectedTabIds !== undefined) {
      next.selectedTabIds = Array.isArray(patch.selectedTabIds)
        ? [...new Set(patch.selectedTabIds.map(String).filter(Boolean))]
        : null
    }
    if (patch.displayUnit === 'chaos' || patch.displayUnit === 'divine') {
      next.displayUnit = patch.displayUnit
    }
    if (typeof patch.excludeEstimated === 'boolean') {
      next.excludeEstimated = patch.excludeEstimated
    }
    if (patch.minUnitChaos !== undefined) {
      const num = Number(patch.minUnitChaos)
      next.minUnitChaos = Number.isFinite(num) && num >= 0 ? num : 0
    }
    if (typeof patch.autoSaveSnapshot === 'boolean') {
      next.autoSaveSnapshot = patch.autoSaveSnapshot
    }
    if (patch.sellCompareMinTotalChaos !== undefined) {
      const num = Number(patch.sellCompareMinTotalChaos)
      next.sellCompareMinTotalChaos = Number.isFinite(num) && num >= 0 ? num : 20
    }
    if (patch.sellCompareCustomRate !== undefined) {
      if (patch.sellCompareCustomRate === null || patch.sellCompareCustomRate === '') {
        next.sellCompareCustomRate = null
      } else {
        const num = Number(patch.sellCompareCustomRate)
        next.sellCompareCustomRate = Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : null
      }
    }
    if (patch.overrides && typeof patch.overrides === 'object') {
      next.overrides = { ...patch.overrides }
    }
    if (Array.isArray(patch.excludedKeys)) {
      next.excludedKeys = [...new Set(patch.excludedKeys.map(String).filter(Boolean))]
    }

    all.byLeague[key] = next
    await this.persistPreferences()
    return this.getLeaguePreferences(key)
  }

  updateLeaguePreferences(league, patch = {}) {
    return this._enqueuePreferencesWrite(() => this._updateLeaguePreferencesUnlocked(league, patch))
  }

  setOverride(league, valuationKey, chaosValue) {
    const key = String(valuationKey || '').trim()
    const value = Number(chaosValue)
    if (!key || !Number.isFinite(value) || value <= 0) {
      return Promise.reject(Object.assign(new Error('覆盖单价必须为大于 0 的数字'), { code: 'INVALID_REQUEST' }))
    }
    return this._enqueuePreferencesWrite(async () => {
      const prefs = await this.getLeaguePreferences(league)
      prefs.overrides[key] = {
        chaosValue: Number(value.toFixed(4)),
        updatedAt: new Date().toISOString()
      }
      return this._updateLeaguePreferencesUnlocked(league, { overrides: prefs.overrides })
    })
  }

  removeOverride(league, valuationKey) {
    const key = String(valuationKey || '').trim()
    return this._enqueuePreferencesWrite(async () => {
      const prefs = await this.getLeaguePreferences(league)
      delete prefs.overrides[key]
      return this._updateLeaguePreferencesUnlocked(league, { overrides: prefs.overrides })
    })
  }

  setExcluded(league, valuationKey, excluded) {
    const key = String(valuationKey || '').trim()
    if (!key) {
      return Promise.reject(Object.assign(new Error('缺少物品标识'), { code: 'INVALID_REQUEST' }))
    }
    return this._enqueuePreferencesWrite(async () => {
      const prefs = await this.getLeaguePreferences(league)
      const set = new Set(prefs.excludedKeys)
      if (excluded) set.add(key)
      else set.delete(key)
      return this._updateLeaguePreferencesUnlocked(league, { excludedKeys: [...set] })
    })
  }

  async readSnapshotsRaw(league) {
    const key = String(league || '').trim()
    if (!key || !this.storageRoot) return []
    try {
      const parsed = JSON.parse(await fs.readFile(this.snapshotsFile(key), 'utf8'))
      return Array.isArray(parsed?.snapshots) ? parsed.snapshots : []
    } catch {
      return []
    }
  }

  async writeSnapshotsRaw(league, snapshots) {
    const key = String(league || '').trim()
    if (!key || !this.storageRoot) return
    const file = this.snapshotsFile(key)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ version: 1, league: key, snapshots }), 'utf8')
  }

  async saveSnapshot(league, snapshot) {
    const list = await this.readSnapshotsRaw(league)
    const filtered = list.filter((entry) => entry.id !== snapshot.id)
    filtered.unshift(snapshot)
    const trimmed = filtered.slice(0, MAX_SNAPSHOTS_PER_LEAGUE)
    await this.writeSnapshotsRaw(league, trimmed)
    return snapshot
  }

  async listSnapshotSummaries(league) {
    const list = await this.readSnapshotsRaw(league)
    return list.map((snap) => ({
      id: snap.id,
      label: snap.label || '',
      league: snap.league,
      createdAt: snap.createdAt,
      priceUpdatedAt: snap.priceUpdatedAt || '',
      chaosPerDivine: snap.chaosPerDivine || 0,
      selectedTabCount: Array.isArray(snap.selectedTabs) ? snap.selectedTabs.length : 0,
      itemTypeCount: Array.isArray(snap.items) ? snap.items.length : 0,
      summary: snap.summary || null
    }))
  }

  async getLatestSnapshot(league) {
    const list = await this.readSnapshotsRaw(league)
    return list[0] || null
  }

  async getSnapshot(league, snapshotId) {
    const id = String(snapshotId || '').trim()
    if (!id) return null
    const list = await this.readSnapshotsRaw(league)
    return list.find((snap) => snap.id === id) || null
  }

  async deleteSnapshot(league, snapshotId) {
    const id = String(snapshotId || '').trim()
    const list = await this.readSnapshotsRaw(league)
    const next = list.filter((snap) => snap.id !== id)
    await this.writeSnapshotsRaw(league, next)
    return next.length !== list.length
  }

  async renameSnapshot(league, snapshotId, label) {
    const id = String(snapshotId || '').trim()
    const text = String(label || '').trim().slice(0, 60)
    const list = await this.readSnapshotsRaw(league)
    const target = list.find((snap) => snap.id === id)
    if (!target) return null
    target.label = text
    await this.writeSnapshotsRaw(league, list)
    return target
  }
}
