import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import {
  REPOE_URL,
  REPOE_BASES_URL,
  REPOE_INDEX_URL,
  MAP_FEASIBILITY_PATCH,
  SOURCES,
  descriptionLines,
  parseModsView,
  chartRows,
  joinChartRows,
  auditAdditionalRules,
  generateMapFeasibilityCatalog,
  writeCatalogAtomic
} from './lib/mapFeasibilityGenerator.js'

export {
  REPOE_URL,
  REPOE_BASES_URL,
  REPOE_INDEX_URL,
  MAP_FEASIBILITY_PATCH,
  SOURCES,
  descriptionLines,
  parseModsView,
  chartRows,
  joinChartRows,
  auditAdditionalRules
}

export async function generateCnMapFeasibilityData(options = {}) {
  return generateMapFeasibilityCatalog({ server: 'cn', ...options })
}

async function fetchSharedRePoe(patch = MAP_FEASIBILITY_PATCH) {
  const sources = []
  async function get(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    const text = await response.text()
    sources.push({ url, sha256: createHash('sha256').update(text).digest('hex') })
    return text
  }
  const mods = JSON.parse(await get(REPOE_URL))
  const index = await get(REPOE_INDEX_URL)
  const version = index.match(/PoE version\s+(\d+\.\d+(?:\.\d+)*)/i)?.[1]
  if (!version?.startsWith(`${patch}.`)) {
    throw new Error(`RePoE 版本与目标基线 ${patch} 不一致: ${version || 'unknown'}`)
  }
  const bases = JSON.parse(await get(REPOE_BASES_URL))
  return { mods, version, bases, sources }
}

async function main() {
  const syncAll = process.argv.includes('--all')
  if (syncAll) {
    const sharedRePoe = await fetchSharedRePoe(MAP_FEASIBILITY_PATCH)
    const usPageCache = new Map()
    const cnResult = await generateMapFeasibilityCatalog({ server: 'cn', sharedRePoe, usPageCache })
    await writeCatalogAtomic(new URL('../src/data/mapFeasibilityData.json', import.meta.url), cnResult)
    console.log(`Generated cn ${cnResult.sourceGameVersion} (${cnResult.snapshotDate})`)
    console.log(cnResult.pools.map(p => `  cn/${p.id}: ${p.mods.length}`).join('\n'))

    const intlResult = await generateMapFeasibilityCatalog({ server: 'international', sharedRePoe, usPageCache })
    await writeCatalogAtomic(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), intlResult)
    console.log(`Generated international ${intlResult.sourceGameVersion} (${intlResult.snapshotDate})`)
    console.log(intlResult.pools.map(p => `  intl/${p.id}: ${p.mods.length}`).join('\n'))
    return
  }

  const index = process.argv.indexOf('--game-version')
  const result = await generateCnMapFeasibilityData(index < 0 ? {} : { patch: process.argv[index + 1].split('.').slice(0, 2).join('.') })
  await writeCatalogAtomic(new URL('../src/data/mapFeasibilityData.json', import.meta.url), result)
  console.log(`Generated cn ${result.sourceGameVersion} (${result.snapshotDate})`)
  console.log(result.pools.map(p => `${p.id}: ${p.mods.length}`).join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
