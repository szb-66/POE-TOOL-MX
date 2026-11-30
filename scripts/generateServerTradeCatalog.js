import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { getServer } from '../shared/serverMode.js'
import {
  generateServerTradeCatalog as generateCatalogCore,
  writeServerTradeCatalog
} from '../electron/modules/priceCheck/catalogGenerator.js'
import { refreshOfficialTradeCatalog } from './generateTradeCatalog.js'

export { writeServerTradeCatalog }

export function generateServerTradeCatalog(options) {
  return generateCatalogCore({
    ...options,
    refreshCnCatalog: options?.refreshCnCatalog ?? refreshOfficialTradeCatalog
  })
}

async function main() {
  const args = process.argv.slice(2)
  const value = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined
  const server = getServer(args.includes('--server') ? value('--server') : 'cn')
  const baseCatalog = JSON.parse(await readFile(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
  const result = await generateServerTradeCatalog({ server: server.id, gameVersion: value('--game-version'), baseCatalog })
  const output = args.includes('--output') ? value('--output') : `electron/modules/priceCheck/catalog${server.id === 'cn' ? '' : '.international'}.json`
  await writeServerTradeCatalog(output, result.catalog)
  console.log(JSON.stringify({ server: server.id, gameVersion: result.catalog.gameVersion, stats: result.catalog.stats.length, items: result.catalog.items.length }))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1 })
