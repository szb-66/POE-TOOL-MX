import { pathToFileURL } from 'node:url'
import {
  REPOE_URL,
  REPOE_BASES_URL,
  REPOE_INDEX_URL,
  MAP_FEASIBILITY_PATCH,
  SOURCES,
  descriptionLines,
  parseModsView,
  resolveRePoeModId,
  auditAdditionalRules,
  generateMapFeasibilityCatalog,
  writeCatalogAtomic
} from './lib/mapFeasibilityGenerator.js'

export const INTERNATIONAL_PATCH = MAP_FEASIBILITY_PATCH
export {
  REPOE_URL,
  REPOE_BASES_URL,
  REPOE_INDEX_URL,
  SOURCES,
  descriptionLines,
  parseModsView,
  resolveRePoeModId,
  auditAdditionalRules
}

export async function generateInternationalMapFeasibilityData(options = {}) {
  return generateMapFeasibilityCatalog({ server: 'international', patch: INTERNATIONAL_PATCH, ...options })
}

async function main() {
  const index = process.argv.indexOf('--game-version')
  const result = await generateInternationalMapFeasibilityData(index < 0 ? {} : { patch: process.argv[index + 1].split('.').slice(0, 2).join('.') })
  await writeCatalogAtomic(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), result)
  console.log(`Generated international ${result.sourceGameVersion} (${result.snapshotDate})`)
  console.log(result.pools.map(p => `${p.id}: ${p.mods.length}`).join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
