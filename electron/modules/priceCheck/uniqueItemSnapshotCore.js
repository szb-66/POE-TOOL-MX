import { sha256Hex } from '../../../shared/pureSha256.js'

export const UNIQUE_ITEM_SNAPSHOT_SCHEMA_VERSION = 2
export const UNIQUE_ITEM_PLACEHOLDER_ID = 'placeholder'
export const UNIQUE_ITEM_IMAGE_SCHEME = 'price-check-image'

const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim()
const identityKey = (name, baseType) => `${cleanText(name)}\u0000${cleanText(baseType)}`

export function uniqueItemImageId(imageUrl) {
  const hash = sha256Hex(String(imageUrl || '')).slice(0, 20)
  return `unique-${hash}`
}

export function uniqueItemImageUrl(imageId = UNIQUE_ITEM_PLACEHOLDER_ID) {
  return `${UNIQUE_ITEM_IMAGE_SCHEME}://snapshot/${encodeURIComponent(imageId)}`
}

export function safeUniqueItemImageId(value) {
  return /^(?:placeholder|unique-[a-f0-9]{20})$/.test(String(value || ''))
    ? String(value)
    : UNIQUE_ITEM_PLACEHOLDER_ID
}

export function validateUniqueItemRecords(records, { requireSentinels = true, requireImageUrl = true } = {}) {
  if (!Array.isArray(records) || !records.length) throw new Error('传奇快照解析结果为空')
  const identities = new Set()
  for (const record of records) {
    if (!cleanText(record.name) || !cleanText(record.baseType)) throw new Error('传奇快照存在名称或底材缺失的记录')
    if (
      !Array.isArray(record.modifierMatchers) ||
      record.modifierMatchers.some((matcher) => !cleanText(matcher)) ||
      record.modifierMatchers.length !== new Set(record.modifierMatchers.map(cleanText)).size
    ) {
      throw new Error(`传奇 ${record.name} 的真实属性 matcher 无效`)
    }
    if (
      !/^unique-[a-f0-9]{20}$/.test(record.imageId || '') ||
      (requireImageUrl && !/^https:\/\/cdn\.poedb\.tw\/image\//i.test(record.imageUrl || ''))
    ) {
      throw new Error(`传奇 ${record.name} 缺少可信图片`)
    }
    const key = identityKey(record.name, record.baseType)
    if (identities.has(key)) throw new Error(`传奇快照存在重复身份：${record.name} ${record.baseType}`)
    identities.add(key)
  }
  if (requireSentinels) {
    for (const name of ['猎首', '法师之血', '意志交锋']) {
      if (!records.some((record) => record.name === name)) throw new Error(`传奇快照缺少哨兵：${name}`)
    }
    const willclash = records.find((record) => record.name === '意志交锋' && record.baseType === '黄金之面')
    if (
      willclash.modifierMatchers.length < 5 ||
      !willclash.modifierMatchers.includes('该装备的闪避与能量护盾提高 #%')
    ) throw new Error('传奇快照的意志交锋真实属性不完整')
  }
  return records
}

export function validateUniqueItemCatalog(catalog, { requireSentinels = true } = {}) {
  if (!catalog || catalog.schemaVersion !== UNIQUE_ITEM_SNAPSHOT_SCHEMA_VERSION) throw new Error('传奇图片目录 schema 不兼容')
  if (catalog.game !== 'poe1' || catalog.locale !== 'zh-CN' || !catalog.patch) throw new Error('传奇图片目录版本元数据无效')
  validateUniqueItemRecords(catalog.items, { requireImageUrl: false, requireSentinels })
  if (!catalog.images || catalog.images[UNIQUE_ITEM_PLACEHOLDER_ID] !== 'images/placeholder.svg') {
    throw new Error('传奇图片目录缺少占位图')
  }
  for (const record of catalog.items) {
    if (!catalog.images[record.imageId]) throw new Error(`传奇 ${record.name} 的图片未写入目录`)
  }
  return catalog
}

export function enrichOfficialItemsWithImages(items, catalog) {
  const snapshots = catalog?.items || []
  const snapshotByIdentity = new Map(snapshots.map((entry) => [
    identityKey(entry.name, entry.baseType),
    entry
  ]))
  const tieredMapSnapshotsByName = new Map()
  for (const snapshot of snapshots) {
    if (!/^地图[（(]\s*\d+\s*阶[）)]$/.test(cleanText(snapshot.baseType))) continue
    const name = cleanText(snapshot.name)
    const matches = tieredMapSnapshotsByName.get(name) || []
    matches.push(snapshot)
    tieredMapSnapshotsByName.set(name, matches)
  }
  const hasCurrentPatchCoverage = Boolean(catalog?.patch && catalog.patch !== 'fallback')
  return (items || []).map((entry) => {
    const exactSnapshot = snapshotByIdentity.get(identityKey(entry.name, entry.baseType))
    const mapSnapshots = entry.discriminator === 'map' && entry.category === 'map' && cleanText(entry.baseType) === '地图'
      ? tieredMapSnapshotsByName.get(cleanText(entry.name)) || []
      : []
    const snapshot = exactSnapshot || (mapSnapshots.length === 1 ? mapSnapshots[0] : null)
    const imageId = snapshot?.imageId || UNIQUE_ITEM_PLACEHOLDER_ID
    const uniqueSnapshotCovered = entry.unique === true && hasCurrentPatchCoverage && Boolean(snapshot)
    const { uniqueModifierMatchers: _oldMatchers, uniqueSnapshotCovered: _oldCoverage, ...baseEntry } = entry
    return {
      ...baseEntry,
      legacy: entry.unique === true && hasCurrentPatchCoverage && imageId === UNIQUE_ITEM_PLACEHOLDER_ID,
      imageId,
      imageUrl: uniqueItemImageUrl(imageId),
      ...(uniqueSnapshotCovered
        ? { uniqueSnapshotCovered: true, uniqueModifierMatchers: [...snapshot.modifierMatchers] }
        : {})
    }
  })
}

export function enrichInternationalItemsWithImages(items, catalog) {
  const slug = name => cleanText(name).replace(/['’]/g, '').replaceAll(' ', '_')
  const imagesByName = new Map()
  for (const snapshot of catalog?.items || []) {
    const name = cleanText(snapshot.englishSlug)
    if (!name || safeUniqueItemImageId(snapshot.imageId) !== snapshot.imageId) continue
    if (!imagesByName.has(name)) imagesByName.set(name, new Set())
    imagesByName.get(name).add(snapshot.imageId)
  }
  return (items || []).map(entry => {
    const images = entry.unique === true && imagesByName.get(slug(entry.name))
    const imageId = images?.size === 1 ? [...images][0] : UNIQUE_ITEM_PLACEHOLDER_ID
    const { uniqueModifierMatchers: _oldMatchers, uniqueSnapshotCovered: _oldCoverage, ...baseEntry } = entry
    return { ...baseEntry, imageId, imageUrl: uniqueItemImageUrl(imageId) }
  })
}

export function matchesUniqueModifier(text, matchers) {
  const value = cleanText(text)
  if (!value || !Array.isArray(matchers)) return false
  return matchers.some((matcher) => {
    const pattern = cleanText(matcher)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replaceAll('#', '[-+]?\\d+(?:\\.\\d+)?')
      .replace(/\\ /g, '\\s*')
    return pattern ? new RegExp(`^${pattern}$`).test(value) : false
  })
}
