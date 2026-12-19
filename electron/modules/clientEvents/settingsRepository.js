import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

export function sanitizeClientEventSettings(value = {}) {
  const source = value && typeof value === 'object' ? value : {}
  const logPath = path.basename(String(source.logPath || '')).toLowerCase() === 'client.txt' ? path.resolve(String(source.logPath)) : ''
  const enabled = typeof source.enabled === 'boolean' ? source.enabled : true
  return { version: 1, enabled, logPath }
}

export class ClientEventSettingsRepository {
  constructor(filePath) { this.filePath = path.resolve(filePath); this.value = null; this.persisted = false }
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
    this.value = sanitizeClientEventSettings({ ...(await this.get()), ...patch })
    await mkdir(path.dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.tmp`
    await writeFile(temporary, JSON.stringify(this.value, null, 2), 'utf8')
    await rename(temporary, this.filePath)
    this.persisted = true
    return structuredClone(this.value)
  }
}

export function deriveClientLogPath(executablePath) {
  const value = String(executablePath || '').trim()
  return value ? path.join(path.dirname(value), 'logs', 'Client.txt') : ''
}
