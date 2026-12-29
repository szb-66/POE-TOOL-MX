import { seasonAsset, activeSeason } from '../season.js'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { enrichInternationalItemsWithImages } from './uniqueItemSnapshotCore.js'
import {
  validateTradeCatalog,
  tradeCatalogStatus,
  applyInternationalPseudoRules,
  emptyInternationalTradeCatalog
} from './catalogCore.js'

export * from './catalogCore.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_TRADE_CATALOG_PATH = seasonAsset('cn', 'trade', path.join(moduleDir, 'catalog.json'))
const sharedCatalogCache = new Map()
const sharedCatalogPending = new Map()

function resolveCatalogFilePath(file = DEFAULT_TRADE_CATALOG_PATH) {
  if (file instanceof URL) return path.resolve(fileURLToPath(file))
  return path.resolve(String(file || DEFAULT_TRADE_CATALOG_PATH))
}

export function getCachedTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH) {
  return sharedCatalogCache.get(resolveCatalogFilePath(file))?.catalog || null
}

export async function loadSharedTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH) {
  const resolved = resolveCatalogFilePath(file)
  const fileStat = await stat(resolved)
  const signature = `${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}`
  const cached = sharedCatalogCache.get(resolved)
  if (cached && cached.signature === signature) return cached.catalog
  const pendingKey = `${resolved}\u0000${signature}`
  const existingPending = sharedCatalogPending.get(pendingKey)
  if (existingPending) return existingPending
  const task = (async () => {
    const catalog = validateTradeCatalog(JSON.parse(await readFile(resolved, 'utf8')))
    sharedCatalogCache.set(resolved, { signature, catalog })
    return catalog
  })().finally(() => {
    if (sharedCatalogPending.get(pendingKey) === task) sharedCatalogPending.delete(pendingKey)
  })
  sharedCatalogPending.set(pendingKey, task)
  return task
}

export async function loadTradeCatalog(file = DEFAULT_TRADE_CATALOG_PATH, now = Date.now()) {
  const shared = await loadSharedTradeCatalog(file)
  return { catalog: { ...shared }, status: tradeCatalogStatus(shared, now) }
}

export async function loadInternationalTradeCatalog({ baseCatalog, cacheFile, bundledFile = seasonAsset('international', 'trade', path.join(moduleDir, 'catalog.international.json')), uniqueItemCatalog = null, now = Date.now() }) {
  for (const [file, provider] of [[cacheFile, 'cached'], [bundledFile, 'bundled']]) {
    if (!file) continue
    try {
      const bundle = await loadTradeCatalog(file, now)
      const { catalog, status } = bundle
      const season = activeSeason('international')
      if (season?.modules.trade && season.patch !== catalog.gameVersion) continue
      if (catalog.provider !== 'poe-international' || catalog.locale !== 'en' ||
          catalog.manifest?.server !== 'international' || catalog.manifest.language !== 'en' ||
          catalog.manifest.gameVersion !== catalog.gameVersion) continue
      catalog.items = enrichInternationalItemsWithImages(catalog.items, uniqueItemCatalog)
      applyInternationalPseudoRules(catalog, baseCatalog)
      return { catalog, status: { ...status, provider, degraded: status.stale, loading: false,
        warning: status.stale ? '国际服交易目录快照已过期，请刷新官方目录' : '' } }
    } catch { /* 缓存损坏时继续读取国际服内置快照，绝不加载国服目录。 */ }
  }
  const catalog = emptyInternationalTradeCatalog(baseCatalog)
  return { catalog, status: { ...tradeCatalogStatus(catalog, now), provider: 'unavailable', degraded: true,
    loading: false, warning: '国际服交易目录不可用，请登录后刷新官方目录' } }
}
