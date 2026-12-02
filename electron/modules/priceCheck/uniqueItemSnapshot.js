import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  UNIQUE_ITEM_SNAPSHOT_SCHEMA_VERSION,
  UNIQUE_ITEM_PLACEHOLDER_ID,
  UNIQUE_ITEM_IMAGE_SCHEME,
  safeUniqueItemImageId,
  validateUniqueItemCatalog
} from './uniqueItemSnapshotCore.js'

export * from './uniqueItemSnapshotCore.js'

const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const defaultRoot = path.resolve(moduleDir, '..', '..', 'assets', 'unique-items')

export async function loadUniqueItemCatalog(root = defaultRoot) {
  const catalog = validateUniqueItemCatalog(JSON.parse(await readFile(path.join(root, 'catalog.json'), 'utf8')))
  return { root, catalog }
}

export class UniqueItemImageRepository {
  constructor(root = defaultRoot) {
    this.root = root
    this.catalog = null
  }

  async load() {
    const loaded = await loadUniqueItemCatalog(this.root)
    this.catalog = loaded.catalog
    return this.catalog
  }

  useFallback() {
    this.catalog = {
      schemaVersion: UNIQUE_ITEM_SNAPSHOT_SCHEMA_VERSION,
      game: 'poe1',
      locale: 'zh-CN',
      patch: 'fallback',
      generatedAt: new Date(0).toISOString(),
      sources: [],
      items: [],
      images: { [UNIQUE_ITEM_PLACEHOLDER_ID]: 'images/placeholder.svg' }
    }
    return this.catalog
  }

  imageInfo(imageId) {
    if (!this.catalog || safeUniqueItemImageId(imageId) !== imageId) return null
    const relativeFile = this.catalog.images[imageId]
    if (!relativeFile) return null
    const file = path.resolve(this.root, relativeFile)
    const imageRoot = path.resolve(this.root, 'images')
    if (file !== imageRoot && !file.startsWith(`${imageRoot}${path.sep}`)) return null
    return { file, url: pathToFileURL(file).toString() }
  }
}

export function registerUniqueItemImageProtocol({ protocol, net, repository }) {
  protocol.handle(UNIQUE_ITEM_IMAGE_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'snapshot' || url.search || url.hash) return new Response('Bad request', { status: 400 })
      const imageId = decodeURIComponent(url.pathname.replace(/^\//, ''))
      const info = repository.imageInfo(imageId)
      if (!info) return new Response('Not found', { status: 404 })
      return net.fetch(info.url)
    } catch {
      return new Response('Bad request', { status: 400 })
    }
  })
}
