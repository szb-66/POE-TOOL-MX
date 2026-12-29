import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { seasonAsset } from '../season.js'
import { buildWikiItemSourceIndex } from '../../../shared/itemSource.js'

const DEFAULT_CATALOG_PATH = fileURLToPath(new URL('./itemSourceCatalog.json', import.meta.url))

const indexCacheByPath = new Map()

export function resolveItemSourceCatalogPath(serverId = 'cn', { fallback = DEFAULT_CATALOG_PATH, seasonDir } = {}) {
  try {
    return seasonAsset(serverId, 'itemSource', fallback, seasonDir)
  } catch {
    return fallback
  }
}

export function loadWikiItemSourceIndex(serverId = 'cn', { catalogPath = '', seasonDir } = {}) {
  const targetPath = catalogPath
    ? path.resolve(catalogPath)
    : resolveItemSourceCatalogPath(serverId, { fallback: DEFAULT_CATALOG_PATH, seasonDir })

  if (indexCacheByPath.has(targetPath)) {
    return indexCacheByPath.get(targetPath)
  }

  try {
    if (!fs.existsSync(targetPath)) {
      indexCacheByPath.set(targetPath, null)
      return null
    }
    const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8'))
    const index = buildWikiItemSourceIndex(raw)
    indexCacheByPath.set(targetPath, index)
    return index
  } catch {
    indexCacheByPath.set(targetPath, null)
    return null
  }
}

export function clearWikiItemSourceIndexCache() {
  indexCacheByPath.clear()
}
