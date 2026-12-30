/**
 * Purpose: 赛季挑战进度主进程按区服原子持久化仓库（challenges-state.json）。
 * Inputs: storagePath（由 serverMode.dataPath('challenges-state.json') 解析的按区服路径）。
 * Outputs: load() / save(state) 读写结构化挑战状态，彻底脱离渲染层 localStorage origin 隔离。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const RETRYABLE_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

async function retryFsOp(operation, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const delays = [40, 100, 200]
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (!RETRYABLE_FS_CODES.has(error?.code) || attempt >= delays.length) throw error
      await sleep(delays[attempt])
    }
  }
}

export class ChallengeStateRepository {
  constructor(filePath, { now = () => new Date().toISOString() } = {}) {
    this.filePath = String(filePath || '').trim()
    this.now = typeof now === 'function' ? now : () => new Date().toISOString()
    this.writeQueue = Promise.resolve()
  }

  _enqueue(operation) {
    const next = this.writeQueue.then(
      () => operation(),
      () => operation()
    )
    this.writeQueue = next.then(() => {}, () => {})
    return next
  }

  async load() {
    if (!this.filePath) {
      return { ok: true, exists: false, state: null }
    }
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!isPlainObject(parsed)) {
        return { ok: true, exists: false, state: null, corrupted: true }
      }
      return {
        ok: true,
        exists: true,
        state: parsed
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { ok: true, exists: false, state: null }
      }
      if (error instanceof SyntaxError) {
        return { ok: true, exists: false, state: null, corrupted: true }
      }
      throw error
    }
  }

  save(state) {
    if (!isPlainObject(state)) {
      return Promise.resolve({
        ok: false,
        code: 'INVALID_STATE',
        message: '挑战状态数据无效，无法保存'
      })
    }
    if (!this.filePath) {
      return Promise.resolve({
        ok: false,
        code: 'STORAGE_UNCONFIGURED',
        message: '挑战持久化路径未配置'
      })
    }
    const frozen = structuredClone(state)
    return this._enqueue(async () => {
      const savedAt = this.now()
      const payload = JSON.stringify({ ...frozen, persistedAt: savedAt }, null, 2)
      const dir = path.dirname(this.filePath)
      await fs.mkdir(dir, { recursive: true })
      const tmpFile = path.join(dir, `.${path.basename(this.filePath)}.${process.pid}.${randomUUID()}.tmp`)
      try {
        await fs.writeFile(tmpFile, payload, 'utf8')
        await retryFsOp(() => fs.rename(tmpFile, this.filePath))
        return {
          ok: true,
          savedAt,
          filePath: this.filePath
        }
      } catch (error) {
        await fs.unlink(tmpFile).catch(() => {})
        throw error
      }
    })
  }
}
