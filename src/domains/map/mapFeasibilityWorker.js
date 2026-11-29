import { analyzeMapFeasibility } from './mapFeasibility.js'

const catalogCache = new Map()

async function loadCatalog(serverId) {
  const key = serverId === 'international' ? 'international' : 'cn'
  if (catalogCache.has(key)) return catalogCache.get(key)
  const mod = key === 'international'
    ? await import('../../data/internationalMapFeasibilityData.json')
    : await import('../../data/mapFeasibilityData.json')
  const catalog = mod.default || mod
  catalogCache.set(key, catalog)
  return catalog
}

self.onmessage = async ({ data }) => {
  const catalog = await loadCatalog(data.input?.serverId)
  self.postMessage({ id: data.id, result: analyzeMapFeasibility({ ...data.input, catalog }) })
}
