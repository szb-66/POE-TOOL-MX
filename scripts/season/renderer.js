import fs from 'node:fs'
import path from 'node:path'
import { seasonAsset } from '../../electron/modules/season.js'

export function seasonDataPlugin(root) {
  const directory = path.join(root, 'electron/season')
  return {
    name: 'season-snapshots',
    enforce: 'pre',
    load(id) {
      const [file, query] = id.split('?')
      const relative = path.relative(root, file).replaceAll('\\', '/')
      const key = {
        'src/domains/story/skillCatalog.json': ['cn', 'skills'],
        'src/domains/story/skillCatalog.international.json': ['international', 'skills'],
        'src/data/mapFeasibilityData.json': ['cn', 'maps'],
        'src/data/internationalMapFeasibilityData.json': ['international', 'maps'],
        'src/assets/data/atlas-tree-3.30.json': [query === 'international' ? 'international' : 'cn', 'atlas'],
        'src/assets/data/challenges-3.30.json': [query === 'international' ? 'international' : 'cn', 'challenges']
      }[relative]
      if (!key) return null
      const source = seasonAsset(...key, null, directory)
      if (!source) return null
      this.addWatchFile(source)
      return fs.readFileSync(source, 'utf8')
    }
  }
}
