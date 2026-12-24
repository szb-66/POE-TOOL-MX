import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CRAFTING_SEASON_BASELINE } from '../../../shared/seasonBaseline.js'
import { DEFAULT_VISCERA_NAME_TEMPLATES, splitVisceraName } from '../localization/viscera.js'

export const ITEM_FOOTPRINT_SCHEMA_VERSION = 1
const moduleDir = path.dirname(fileURLToPath(import.meta.url))
const bundledCatalogPath = path.resolve(moduleDir, '../../assets/item-footprints.json')
const VISCERA_CATEGORY_KEYS = new Set(['viscera', '内脏', '脏器', '臟器'])
const FOOTPRINT_VISCERA_TEMPLATES = Object.freeze(DEFAULT_VISCERA_NAME_TEMPLATES.map((template) => ({
  ...template,
  tw: template.grade === 'greater' ? '高階 {0}' : '低階 {0}'
})))

export function normalizeFootprintText(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN')
}

export function createFootprintKey(category, name) {
  const normalizedName = normalizeFootprintText(name)
  if (!normalizedName) return ''
  return `${normalizeFootprintText(category) || '*'}\u001f${normalizedName}`
}

function validFootprint(width, height) {
  const w = Number(width)
  const h = Number(height)
  return Number.isInteger(w) && Number.isInteger(h) && w >= 1 && w <= 12 && h >= 1 && h <= 12
    ? { width: w, height: h }
    : null
}

export function loadBundledFootprintCatalog(catalogPath = bundledCatalogPath, gameVersion = CRAFTING_SEASON_BASELINE.patch) {
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'))
    if (parsed?.schemaVersion !== ITEM_FOOTPRINT_SCHEMA_VERSION ||
        parsed?.gameVersion !== gameVersion ||
        !Array.isArray(parsed.categories) || !Array.isArray(parsed.items)) {
      throw new Error('invalid item footprint catalog')
    }
    return {
      schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION,
      gameVersion: String(parsed.gameVersion || ''),
      generatedAt: String(parsed.generatedAt || ''),
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      ...(parsed.compatibilityMode ? { compatibilityMode: parsed.compatibilityMode, dimensionSourceVersion: parsed.dimensionSourceVersion } : {}),
      audit: parsed.audit && typeof parsed.audit === 'object' ? parsed.audit : {},
      categories: parsed.categories.filter((entry) =>
        Array.isArray(entry?.aliases) && entry.aliases.some(normalizeFootprintText) &&
        validFootprint(entry.width, entry.height)
      ),
      items: parsed.items.filter((entry) =>
        (entry?.name || entry?.baseName) && validFootprint(entry.width, entry.height)
      )
    }
  } catch {
    return { schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION, categories: [], items: [] }
  }
}

export class ItemFootprintRegistry {
  constructor(catalog = loadBundledFootprintCatalog()) {
    this.preferApiDimensions = catalog.compatibilityMode === 'known-items-only'
    this.items = new Map()
    this.categories = new Map()
    this.categoryGroups = new Map()
    this.keysByName = new Map()
    this.conflicts = new Set()
    this.loadCatalog(catalog)
  }

  loadCatalog(catalog) {
    if (catalog?.schemaVersion !== ITEM_FOOTPRINT_SCHEMA_VERSION) return
    for (const entry of catalog.categories || []) {
      const footprint = validFootprint(entry.width, entry.height)
      if (!footprint) continue
      const group = new Set((entry.aliases || []).map(normalizeFootprintText).filter(Boolean))
      for (const key of group) {
        this.categories.set(key, { key, ...footprint, source: 'bundled' })
        this.categoryGroups.set(key, group)
      }
    }
    for (const entry of catalog.items || []) {
      this.register({
        categories: [entry.category],
        names: [entry.baseName || entry.name],
        width: entry.width,
        height: entry.height,
        source: 'bundled'
      })
    }
  }

  register({ categories = [], names = [], width, height, source = 'stash-api' } = {}) {
    const footprint = validFootprint(width, height)
    if (!footprint) return false
    const categoryList = [...new Set((Array.isArray(categories) ? categories : [categories])
      .map(normalizeFootprintText).filter(Boolean))]
    const nameList = [...new Set((Array.isArray(names) ? names : [names])
      .map(normalizeFootprintText).filter(Boolean))]
    if (!nameList.length) return false
    const keysForName = new Map(nameList.map((name) => [name, new Set([
      ...(this.keysByName.get(name) || []),
      createFootprintKey('', name),
      ...categoryList.map((category) => createFootprintKey(category, name))
    ].filter(Boolean))]))
    const keys = [...new Set([...keysForName.values()].flatMap((values) => [...values]))]
    const hasConflict = keys.some((key) => {
      const existing = this.items.get(key)
      const apiOverridesLegacy = this.preferApiDimensions && source === 'stash-api' && existing?.source === 'bundled'
      return this.conflicts.has(key) || (existing && !apiOverridesLegacy && (existing.width !== footprint.width || existing.height !== footprint.height))
    })
    if (hasConflict) {
      for (const key of keys) {
        this.items.delete(key)
        this.conflicts.add(key)
      }
      for (const [name, values] of keysForName) this.keysByName.set(name, values)
      const groups = categoryList.map((category) => this.categoryGroups.get(category)).filter(Boolean)
      for (const group of groups) for (const alias of group) this.categories.delete(alias)
      return true
    }
    for (const key of keys) this.items.set(key, { key, ...footprint, source })
    for (const [name, values] of keysForName) this.keysByName.set(name, values)
    return true
  }

  registerStashItem(raw = {}) {
    return this.register({
      categories: [
        raw.itemClass,
        raw.category,
        raw.extended?.category,
        ...(Array.isArray(raw.extended?.subcategories) ? raw.extended.subcategories : [])
      ],
      names: [raw.baseType, raw.typeLine],
      width: raw.w ?? raw.width,
      height: raw.h ?? raw.height,
      source: 'stash-api'
    })
  }

  resolve(category, name) {
    const normalizedName = normalizeFootprintText(name)
    if (!normalizedName) return null
    const normalizedCategory = normalizeFootprintText(category)
    const lookupItem = (candidateName) => {
      const keys = [
        createFootprintKey(normalizedCategory, candidateName),
        createFootprintKey('', candidateName)
      ].filter(Boolean)
      for (const key of keys) {
        if (this.conflicts.has(key)) return { conflict: true }
        const item = this.items.get(key)
        if (item) return { footprint: { width: item.width, height: item.height, source: item.source } }
      }
      return null
    }
    const direct = lookupItem(normalizedName)
    if (direct?.conflict) return null
    if (direct?.footprint) return direct.footprint
    if (!normalizedCategory || VISCERA_CATEGORY_KEYS.has(normalizedCategory)) {
      const graded = splitVisceraName(name, FOOTPRINT_VISCERA_TEMPLATES, ['en', 'cn', 'tw'])
      const gradedBase = normalizeFootprintText(graded?.baseName)
      if (gradedBase && gradedBase !== normalizedName) {
        const gradedMatch = lookupItem(gradedBase)
        if (gradedMatch?.conflict) return null
        if (gradedMatch?.footprint) return gradedMatch.footprint
      }
    }
    const categoryEntry = this.categories.get(normalizedCategory)
    return categoryEntry
      ? { width: categoryEntry.width, height: categoryEntry.height, source: categoryEntry.source }
      : null
  }

  snapshot() {
    return {
      schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION,
      ...(this.preferApiDimensions ? { strictKnownItems: true } : {}),
      items: Object.fromEntries([...this.items].map(([key, value]) => [key, { ...value }])),
      categories: Object.fromEntries([...this.categories].map(([key, value]) => [key, { ...value }]))
    }
  }
}

export function loadServerFootprintCatalog({ serverId = 'cn', gameVersion = CRAFTING_SEASON_BASELINE.patch } = {}) {
  if (!['cn', 'international'].includes(serverId)) throw new Error('无效的占位目录服务器')
  if (serverId === 'cn') return loadBundledFootprintCatalog(bundledCatalogPath, gameVersion)
  const file = path.resolve(moduleDir, '../../assets/item-footprints.international.json')
  const empty = { schemaVersion: ITEM_FOOTPRINT_SCHEMA_VERSION, categories: [], items: [] }
  try {
    const metadata = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (metadata.server !== serverId || metadata.locale !== 'en' || metadata.compatibilityMode !== 'known-items-only') return empty
    return loadBundledFootprintCatalog(file, gameVersion)
  } catch { return empty }
}

export let itemFootprintRegistry = new ItemFootprintRegistry()

// 模式切换会重启进程；初始化时替换整个目录，所有 ESM 消费者共享本服实时尺寸。
export function configureItemFootprintRegistry(options) {
  itemFootprintRegistry = new ItemFootprintRegistry(loadServerFootprintCatalog(options))
  return itemFootprintRegistry
}
