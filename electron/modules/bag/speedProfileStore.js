/**
 * 文件职责：背包自动入库本机速度画像持久化，按无隐私显示/窗口环境键隔离并做 EMA 合并。
 * 主要入口：buildBagEnvironmentKey、BagSpeedProfileStore（get / record / reset）
 * 关键依赖：node:fs、node:path、node:crypto，读写 userData 目录下的 JSON 持久化文件。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const SCHEMA_VERSION = 1
const MAX_PROFILES = 64
const MOVE_DELAY_MIN_MS = 6
const MOVE_DELAY_MAX_MS = 120
const COPY_MS_MIN = 2
const COPY_MS_MAX = 150
const EMA_ALPHA = 0.35
const FAST_RECOVERY_EMA_ALPHA = 0.55
const FAST_RECOVERY_DELTA_MS = 4.0

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function finiteNumber(value) {
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

export function buildBagEnvironmentKey({ display = null, gameBounds = null } = {}) {
  const physical = display?.physicalSize || display?.displayPhysicalSize || {}
  const dw = Math.max(0, Math.round(Number(physical.width) || 0))
  const dh = Math.max(0, Math.round(Number(physical.height) || 0))
  const scale = Math.round((Number(display?.scaleFactor) || 1) * 100)
  const gw = Math.max(0, Math.round(Number(gameBounds?.width) || 0))
  const gh = Math.max(0, Math.round(Number(gameBounds?.height) || 0))
  const dpi = Math.max(0, Math.round(Number(gameBounds?.dpi) || 0))
  if (!dw && !dh && !gw && !gh) return 'default'
  const raw = `d:${dw}x${dh}@${scale}|g:${gw}x${gh}@${dpi}`
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

function normalizeProfileEntry(environmentKey, entry = {}) {
  const stableMoveDelayMs = finiteNumber(entry?.stableMoveDelayMs)
  if (stableMoveDelayMs === null) return null
  const emaCopyMs = finiteNumber(entry?.emaCopyMs)
  const sampleRuns = Math.max(1, Math.trunc(Number(entry?.sampleRuns) || 1))
  const lastRunHadAnomaly = Boolean(entry?.lastRunHadAnomaly)
  return {
    environmentKey: String(environmentKey || entry?.environmentKey || 'default'),
    stableMoveDelayMs: Math.round(clamp(stableMoveDelayMs, MOVE_DELAY_MIN_MS, MOVE_DELAY_MAX_MS) * 10) / 10,
    emaCopyMs: emaCopyMs === null ? null : Math.round(clamp(emaCopyMs, COPY_MS_MIN, COPY_MS_MAX) * 10) / 10,
    sampleRuns,
    lastRunHadAnomaly,
    // 兼容历史 bag-speed-profiles.json 中残留的 directClickUsed 字段，避免旧文件加载报错
    ...(Object.hasOwn(entry || {}, 'directClickUsed') ? { directClickUsed: Boolean(entry.directClickUsed) } : {}),
    updatedAt: String(entry?.updatedAt || '')
  }
}

export class BagSpeedProfileStore {
  constructor({ filePath, fsImpl = fs, now = () => new Date().toISOString() } = {}) {
    this.filePath = String(filePath || '')
    this.fs = fsImpl
    this.now = now
    this._loaded = false
    this._profiles = new Map()
  }

  _ensureLoaded() {
    if (this._loaded) return
    this._loaded = true
    this._profiles.clear()
    if (!this.filePath) return
    try {
      if (!this.fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== SCHEMA_VERSION) return
      const entries = parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {}
      for (const [key, value] of Object.entries(entries)) {
        const normalized = normalizeProfileEntry(key, value)
        if (normalized) this._profiles.set(normalized.environmentKey, normalized)
      }
    } catch {
      this._profiles.clear()
    }
  }

  _persist() {
    if (!this.filePath) return
    const dir = path.dirname(this.filePath)
    this.fs.mkdirSync(dir, { recursive: true })
    const ordered = [...this._profiles.values()]
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, MAX_PROFILES)
    this._profiles = new Map(ordered.map(item => [item.environmentKey, item]))
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      profiles: Object.fromEntries(ordered.map(item => [item.environmentKey, item]))
    }
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      this.fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8')
      this.fs.renameSync(tempPath, this.filePath)
    } catch (error) {
      try { this.fs.unlinkSync(tempPath) } catch { /* 临时文件可能尚未写入或已被移除 */ }
      throw error
    }
  }

  get(environmentKey = 'default') {
    this._ensureLoaded()
    const key = String(environmentKey || 'default')
    const found = this._profiles.get(key)
    return found ? { ...found } : null
  }

  list() {
    this._ensureLoaded()
    return [...this._profiles.values()].map(item => ({ ...item }))
  }

  record(environmentKey, summary = {}) {
    this._ensureLoaded()
    const key = String(environmentKey || summary?.environmentKey || 'default')
    const converged = finiteNumber(summary?.convergedMoveDelayMs)
    if (converged === null) return this.get(key)

    const slotCount = Math.max(0, Math.trunc(Number(summary?.slotCount) || 0))
    const tailRetries = Math.max(0, Math.trunc(Number(summary?.tailRetries) || 0))
    const anomalyCount = Math.max(0, Math.trunc(Number(summary?.anomalyCount) || 0))
    const hadAnomaly = Boolean(summary?.hadAnomaly) || anomalyCount > 0 || tailRetries > 0
    const observedMove = clamp(converged, MOVE_DELAY_MIN_MS, MOVE_DELAY_MAX_MS)
    const observedCopy = finiteNumber(summary?.p95CopyMs)
    const previous = this._profiles.get(key)

    let nextMove = observedMove
    if (previous) {
      // 存在尾帧大比例残留时允许较快上浮基线；零异常且本轮显著收敛更快时加速回落，帮助历史高延迟老档案快速回到最优区。
      const residualRatio = slotCount > 0 ? tailRetries / slotCount : 0
      const fastRecovery = !hadAnomaly && (previous.stableMoveDelayMs - observedMove) >= FAST_RECOVERY_DELTA_MS
      const alpha = residualRatio >= 0.25
        ? 0.5
        : (fastRecovery ? FAST_RECOVERY_EMA_ALPHA : EMA_ALPHA)
      nextMove = previous.stableMoveDelayMs * (1 - alpha) + observedMove * alpha
    }

    let nextCopy = previous?.emaCopyMs ?? null
    if (observedCopy !== null) {
      const clampedCopy = clamp(observedCopy, COPY_MS_MIN, COPY_MS_MAX)
      nextCopy = nextCopy === null ? clampedCopy : nextCopy * (1 - EMA_ALPHA) + clampedCopy * EMA_ALPHA
    }

    const updated = normalizeProfileEntry(key, {
      environmentKey: key,
      stableMoveDelayMs: nextMove,
      emaCopyMs: nextCopy,
      sampleRuns: (previous?.sampleRuns || 0) + 1,
      lastRunHadAnomaly: hadAnomaly,
      updatedAt: this.now()
    })
    if (!updated) return this.get(key)
    this._profiles.set(key, updated)
    try {
      this._persist()
    } catch {
      // 持久化失败不影响内存状态或本次入库完成。
    }
    return { ...updated }
  }

  reset(environmentKey = '') {
    this._ensureLoaded()
    if (environmentKey) this._profiles.delete(String(environmentKey))
    else this._profiles.clear()
    try {
      this._persist()
    } catch {
      // 忽略磁盘写入失败，确保内存画像已清除。
    }
    return true
  }
}
