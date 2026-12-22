import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const RETRY_DELAYS_MS = [50, 100, 200]
const RETRYABLE_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

async function retryFileOperation(operation, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (!RETRYABLE_FS_CODES.has(error?.code) || attempt >= RETRY_DELAYS_MS.length) throw error
      await sleep(RETRY_DELAYS_MS[attempt])
    }
  }
}

export function sanitizeClientEventSettings(value = {}) {
  const source = value && typeof value === 'object' ? value : {}
  const logPath = path.basename(String(source.logPath || '')).toLowerCase() === 'client.txt' ? path.resolve(String(source.logPath)) : ''
  const enabled = typeof source.enabled === 'boolean' ? source.enabled : true
  return { version: 1, enabled, logPath }
}

export class ClientEventSettingsRepository {
  constructor(filePath, { replace = rename, sleep } = {}) {
    this.filePath = path.resolve(filePath)
    this.replace = replace
    this.sleep = sleep
    this.value = null
    this.persisted = false
  }
  async get() {
    if (!this.value) {
      try {
        this.value = sanitizeClientEventSettings(JSON.parse(await readFile(this.filePath, 'utf8')))
        this.persisted = true
      } catch {
        this.value = sanitizeClientEventSettings()
        this.persisted = false
      }
    }
    return structuredClone(this.value)
  }
  async hasSavedSettings() {
    await this.get()
    return this.persisted === true
  }
  async save(patch = {}) {
    const nextValue = sanitizeClientEventSettings({ ...(await this.get()), ...patch })
    await mkdir(path.dirname(this.filePath), { recursive: true })
    const temporary = path.join(
      path.dirname(this.filePath),
      `.${path.basename(this.filePath)}.${process.pid}.${randomUUID()}.tmp`
    )
    try {
      await writeFile(temporary, JSON.stringify(nextValue, null, 2), 'utf8')
      await retryFileOperation(() => this.replace(temporary, this.filePath), this.sleep)
    } catch (error) {
      await retryFileOperation(() => unlink(temporary), this.sleep).catch(() => {})
      throw error
    }
    this.value = nextValue
    this.persisted = true
    return structuredClone(this.value)
  }
}

export function deriveClientLogPath(executablePath) {
  const value = String(executablePath || '').trim()
  return value ? path.join(path.dirname(value), 'logs', 'Client.txt') : ''
}
