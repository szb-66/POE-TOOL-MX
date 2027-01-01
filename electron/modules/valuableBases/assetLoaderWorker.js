import fs from 'node:fs'
import { parentPort } from 'node:worker_threads'

function readJsonSafe(filePath) {
  if (!filePath) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function extractNaturalModifiers(raw) {
  if (!raw || typeof raw !== 'object') return null
  const rawModifiers = Array.isArray(raw.modifiers) && raw.modifiers.length
    ? raw.modifiers
    : (raw.modifierFamilies ?? []).flatMap((family) => family?.entries ?? [])
  const naturalModifiers = rawModifiers.filter((mod) => !mod?.source || mod.source === 'natural')
  return {
    bases: Array.isArray(raw.bases) ? raw.bases : [],
    modifiers: naturalModifiers
  }
}

function extractMapperAssets({ cnDatasetPath = '', enDatasetPath = '', cnCatalogPath = '' } = {}) {
  const cnDs = readJsonSafe(cnDatasetPath)
  const enDs = readJsonSafe(enDatasetPath)
  const cnCatalog = readJsonSafe(cnCatalogPath)

  const cnBases = Array.isArray(cnDs?.bases)
    ? cnDs.bases.map((base) => ({
        id: base.id,
        name: base.name,
        itemClass: base.itemClass,
        imageId: base.imageId
      }))
    : []
  const cnImages = cnDs?.images && typeof cnDs.images === 'object' ? cnDs.images : null
  const enBases = Array.isArray(enDs?.bases)
    ? enDs.bases.map((base) => ({
        id: base.id,
        name: base.name,
        itemClass: base.itemClass
      }))
    : []
  const enchantStats = []
  if (Array.isArray(cnCatalog?.stats)) {
    for (const stat of cnCatalog.stats) {
      const enchantId = stat?.ids?.enchant
      if (!enchantId || !enchantId.startsWith('enchant.stat_3948993189|')) continue
      enchantStats.push({
        enchantId,
        label: stat.label,
        refs: Array.isArray(stat.refs) ? stat.refs : [],
        matchers: Array.isArray(stat.matchers) ? stat.matchers : []
      })
    }
  }
  return { cnBases, cnImages, enBases, enchantStats }
}

function runTask(payload) {
  const task = String(payload?.task || '')
  if (task === 'extractMapperAssets') {
    return extractMapperAssets(payload)
  }
  if (task === 'loadAltDataset') {
    return extractNaturalModifiers(readJsonSafe(payload.datasetPath))
  }
  if (task === 'loadCnCatalog') {
    return readJsonSafe(payload.cnCatalogPath)
  }
  throw new Error(`Unsupported valuableBases worker task: ${task}`)
}

if (parentPort) {
  parentPort.on('message', (message) => {
    const id = message?.id
    try {
      const result = runTask(message?.payload || {})
      parentPort.postMessage({ id, ok: true, result })
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  })
}
