import { DATA } from 'cn-poe-utils/data/poe'
import { DATA as POB_DATA } from 'cn-poe-utils/data/pob'
import { readFileSync } from 'node:fs'
import { seasonAsset } from '../season.js'
const compatibility = JSON.parse(readFileSync(seasonAsset('cn', 'pob', new URL('../../assets/pob-export/compatibility.json', import.meta.url)), 'utf8'))
import {
  POB_EXPORT_BASE_CATEGORIES,
  isEmptyPobExportPatch,
  sanitizePobExportPatchSnapshot
} from '../../../shared/pobExportPatchRules.js'

// Merge before constructing any translator or serializer indices. Base records
// include their unique associations; replacing that same identity avoids duplicates.
for (const [category, entries] of Object.entries(compatibility.data)) {
  const index = new Map(DATA[category].map((entry, i) => [`${entry.zh}\0${entry.en}`, i]))
  for (const entry of entries) {
    const i = index.get(`${entry.zh}\0${entry.en}`)
    if (i === undefined) DATA[category].push(entry)
    else DATA[category][i] = entry
  }
}
POB_DATA.tree.classes = compatibility.pob.classes
POB_DATA.tree.jewelSlots = compatibility.pob.jewelSlots
// Slot names and relic/viscera rarities follow PoB 2.68.1 Classes/ImportTab.lua.
Object.assign(POB_DATA.slotMap, {
  Ring3: 'Ring 3', BrequelGrafts: 'Graft 1', BrequelGrafts2: 'Graft 2',
  VisceraHead: 'Head', VisceraBody: 'Body', VisceraArm: 'Arm', VisceraLeg: 'Leg'
})
Object.assign(POB_DATA.rarityMap, { 9: 'RELIC', 10: 'RELIC', 15: 'NORMAL' })

const BASE_CATEGORY_SET = new Set(POB_EXPORT_BASE_CATEGORIES)
// Lazily snapshots only categories mutated by a cloud patch, keeping startup overhead at zero.
const baselineCategories = new Map()
const mutatedCategories = new Set()

function ensureCategoryBaseline(category) {
  if (!baselineCategories.has(category) && Array.isArray(DATA[category])) {
    baselineCategories.set(category, structuredClone(DATA[category]))
  }
}

export function resetPobExportDataToBaseline() {
  for (const category of mutatedCategories) {
    const baseline = baselineCategories.get(category)
    if (baseline && Array.isArray(DATA[category])) {
      DATA[category].splice(0, DATA[category].length, ...structuredClone(baseline))
    }
  }
  mutatedCategories.clear()
}

export function applyPobExportPatchToData(rawPatch) {
  resetPobExportDataToBaseline()
  const patch = sanitizePobExportPatchSnapshot(rawPatch)
  if (isEmptyPobExportPatch(patch)) return patch

  for (const [category, entries] of Object.entries(patch.addOrReplaceData)) {
    if (!Array.isArray(DATA[category]) || !entries.length) continue
    ensureCategoryBaseline(category)
    mutatedCategories.add(category)
    const index = new Map(DATA[category].map((entry, i) => [`${entry.zh}\0${entry.en}`, i]))
    for (const rawEntry of entries) {
      const key = `${rawEntry.zh}\0${rawEntry.en}`
      const existingIdx = index.get(key)
      if (existingIdx === undefined) {
        const created = { zh: rawEntry.zh, en: rawEntry.en }
        if (rawEntry.itemType) created.itemType = rawEntry.itemType
        if (rawEntry.uniques?.length) created.uniques = structuredClone(rawEntry.uniques)
        DATA[category].push(created)
        index.set(key, DATA[category].length - 1)
      } else if (BASE_CATEGORY_SET.has(category)) {
        const current = structuredClone(DATA[category][existingIdx])
        if (rawEntry.itemType) current.itemType = rawEntry.itemType
        if (rawEntry.uniques?.length) {
          if (rawEntry.replaceUniques) {
            current.uniques = structuredClone(rawEntry.uniques)
          } else {
            const uniques = Array.isArray(current.uniques) ? [...current.uniques] : []
            const uniqueIdx = new Map(uniques.map((u, idx) => [`${u.zh}\0${u.en}`, idx]))
            for (const u of rawEntry.uniques) {
              const uKey = `${u.zh}\0${u.en}`
              const pos = uniqueIdx.get(uKey)
              if (pos === undefined) {
                uniques.push(structuredClone(u))
                uniqueIdx.set(uKey, uniques.length - 1)
              } else {
                uniques[pos] = structuredClone(u)
              }
            }
            current.uniques = uniques
          }
        }
        DATA[category][existingIdx] = current
      } else {
        DATA[category][existingIdx] = { zh: rawEntry.zh, en: rawEntry.en }
      }
    }
  }

  if (patch.stats.length && Array.isArray(DATA.stats)) {
    ensureCategoryBaseline('stats')
    mutatedCategories.add('stats')
    const statIndex = new Map(DATA.stats.map((entry, i) => [entry.zh, i]))
    for (const stat of patch.stats) {
      const next = { zh: stat.zh, en: stat.en, ...(stat.refs ? { refs: { ...stat.refs } } : {}) }
      const existingIdx = statIndex.get(stat.zh)
      if (existingIdx === undefined) {
        DATA.stats.push(next)
        statIndex.set(stat.zh, DATA.stats.length - 1)
      } else {
        DATA.stats[existingIdx] = next
      }
    }
  }

  return patch
}

export const pobIdentities = compatibility.pob
export const pobGameVersion = compatibility.gameVersion
