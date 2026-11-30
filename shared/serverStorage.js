import { SHARED_SETTINGS_FIELDS, serverStorageKey } from './serverMode.js'
import { migrateCrossServerPresets } from './crossServerPresetMigration.js'

export function createServerStorage(storage, serverId = 'cn') {
  migrateCrossServerPresets(storage)
  const readObject = key => {
    try { return JSON.parse(storage.getItem(key) || '{}') || {} } catch { return {} }
  }
  const keyFor = key => serverStorageKey(String(key), serverId)
  return {
    getItem(key) {
      if (key !== 'settings' || serverId === 'cn') return storage?.getItem(keyFor(key)) ?? null
      const shared = readObject('settings')
      const own = readObject(keyFor(key))
      return JSON.stringify({ ...own, ...Object.fromEntries(SHARED_SETTINGS_FIELDS.filter(k => Object.hasOwn(shared, k)).map(k => [k, shared[k]])) })
    },
    setItem(key, value) {
      if (!storage) return
      if (key !== 'settings' || serverId === 'cn') return storage.setItem(keyFor(key), value)
      let settings
      try {
        settings = JSON.parse(value)
      } catch (error) {
        console.warn('[serverStorage] 解析 settings JSON 失败，已跳过拆分写入:', error)
        return
      }
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        console.warn('[serverStorage] settings 值非对象，已跳过拆分写入')
        return
      }
      const shared = readObject('settings')
      for (const field of SHARED_SETTINGS_FIELDS) if (Object.hasOwn(settings, field)) shared[field] = settings[field]
      storage.setItem('settings', JSON.stringify(shared))
      storage.setItem(keyFor(key), JSON.stringify(Object.fromEntries(Object.entries(settings).filter(([k]) => !SHARED_SETTINGS_FIELDS.includes(k)))))
    },
    removeItem(key) { storage?.removeItem(keyFor(key)) }
  }
}

// 按 (storage, serverId) 缓存包装器实例，避免每次读写都重复构造并触发迁移检查。
let cachedStorage = null
let cachedServerId = null
let cachedWrapper = null

const current = () => {
  const storage = globalThis.localStorage
  const serverId = globalThis.window?.electronAPI?.serverContext?.id || 'cn'
  if (cachedWrapper && cachedStorage === storage && cachedServerId === serverId) {
    return cachedWrapper
  }
  cachedStorage = storage
  cachedServerId = serverId
  cachedWrapper = createServerStorage(storage, serverId)
  return cachedWrapper
}
export const serverStorage = {
  available: () => Boolean(globalThis.localStorage),
  getItem: key => current().getItem(key),
  setItem: (key, value) => current().setItem(key, value),
  removeItem: key => current().removeItem(key)
}
