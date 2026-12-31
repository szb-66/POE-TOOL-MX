import {
  isCatalogEntryAvailableForProvider,
  isCatalogStatQueryable,
  resolveCatalogStat
} from './catalogCore.js'
import { resolvePriceCheckCategory } from '../../../shared/priceCheckMetadata.js'
import { isTrarthusGemName, normalizeGemIdentityKey, resolveCnGemActiveSkillAlias } from '../../../shared/vaalGemRules.js'

export const SPECIAL_DISCRIMINATORS = ['alt_x', 'alt_y', 'alt_z', 'blighted', 'uberblighted', 'scrying_orb']
export const isLogbookStat = (stat) => /^pseudo\.pseudo_logbook_(?:area|faction)_/.test(stat.id)
export const isTempleRoomStat = (stat) => /^pseudo\.pseudo_temple_/.test(String(stat?.id || ''))

export function resolveSpecialItemIdentity(item, catalog) {
  const category = resolvePriceCheckCategory(item.category)?.category
  const catalogCategory = category?.startsWith('gem.') ? 'gem' : category
  const allowed = catalogCategory === 'gem' ? ['alt_x', 'alt_y', 'alt_z']
    : catalogCategory === 'map' ? ['blighted', 'uberblighted']
      : catalogCategory === 'currency' ? ['scrying_orb'] : []
  if (!allowed.length) return null

  const displayNames = new Set([item.baseName, item.name].filter(Boolean))
  let displayName = item.baseName || item.name
  if (catalogCategory === 'gem') {
    if (item.vaalBaseSkillName && displayName && !/[（(]/.test(displayName)) {
      displayNames.add(`${displayName} (${item.vaalBaseSkillName})`)
    }
    for (const candidate of [...displayNames]) {
      const aliased = resolveCnGemActiveSkillAlias(candidate)
      if (aliased) displayNames.add(aliased)
    }
  }
  if (catalogCategory === 'map' && item.blightType) {
    displayName = `${item.blightType === 'uberblighted' ? '菌潮灭绝' : '菌潮'}地图（${item.areaName || '未知'}）`
    displayNames.add(displayName)
    displayNames.add(`${item.blightType === 'uberblighted' ? 'Blight-ravaged' : 'Blighted'} Map (${item.areaName || 'Unknown'})`)
  }
  const normalizedDisplayNames = catalogCategory === 'gem'
    ? new Set([...displayNames].map(normalizeGemIdentityKey).filter(Boolean))
    : null
  const candidates = (catalog.items || []).filter((entry) => entry.category === catalogCategory &&
    allowed.includes(entry.discriminator) && (!item.blightType || entry.discriminator === item.blightType) &&
    (displayNames.has(entry.text) || (normalizedDisplayNames && normalizedDisplayNames.has(normalizeGemIdentityKey(entry.text)))))
  if (!candidates.length && !item.blightType &&
    !(catalogCategory === 'gem' && (item.gemVariant || [...displayNames].some(isTrarthusGemName)))) return null
  const unique = [...new Map(candidates.map((entry) => [`${entry.baseType}\0${entry.discriminator}`, entry])).values()]
  if (unique.length !== 1) throw new Error(`无法唯一识别特殊物品“${displayName}”，已阻止按普通版本误查`)
  return { type: unique[0].baseType, discriminator: unique[0].discriminator, displayName: unique[0].text }
}

export function addLogbookStats(model, regions, catalog, enabled) {
  const seen = new Set()
  const english = catalog?.locale === 'en'
  for (const region of regions || []) {
    for (const [kind, enKind, text] of [['区域', 'Area', region.area], ['派系', 'Faction', region.faction]]) {
      const label = `有日志${kind}：${text}`
      const lookup = english ? `Has Logbook ${enKind}: ${text}` : label
      const resolution = resolveCatalogStat(catalog, lookup, 'pseudo')
      const match = resolution.match
      if (!match || !isLogbookStat(match)) {
        if (seen.has(label)) continue
        seen.add(label)
        model.unknownStats.push({ key: `logbook:${label}`, type: 'pseudo', text: label,
          reason: '官方交易目录无法唯一映射该日志区域或派系', candidates: [] })
        continue
      }
      if (seen.has(match.id)) continue
      seen.add(match.id)
      model.stats.push({ key: match.id, id: match.id, type: 'pseudo', text: kind === '区域' ? text : label,
        label, enabled, values: [], valueMultiplier: 1, sources: [], refs: match.refs || [] })
    }
  }
}

function findCatalogPseudoStatById(catalog, id) {
  if (!catalog || !id) return null
  for (const entry of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) continue
    const ids = Array.isArray(entry.ids?.pseudo) ? entry.ids.pseudo : [entry.ids?.pseudo]
    if (ids.includes(id) && isCatalogStatQueryable(catalog, id, catalog.provider, catalog.gameVersion, entry)) {
      return entry
    }
  }
  return null
}

export function addChronicleRoomStats(model, chronicleRooms, catalog, enabled) {
  if (!chronicleRooms) return
  const seen = new Set()
  const english = catalog?.locale === 'en'
  for (const room of chronicleRooms.open || []) {
    if (!room?.resolved) {
      if (!room?.text || seen.has(`unknown:${room.text}`)) continue
      seen.add(`unknown:${room.text}`)
      model.unknownStats.push({
        key: `temple:${room.text}`,
        type: 'pseudo',
        text: room.text,
        reason: '官方交易目录无法唯一映射该阿佐亚特神庙房间',
        candidates: []
      })
      continue
    }
    if (!room.id) continue
    if (seen.has(room.id)) continue
    seen.add(room.id)
    const entry = findCatalogPseudoStatById(catalog, room.id)
    if (catalog && !entry) {
      model.unknownStats.push({
        key: `temple:${room.text}`,
        type: 'pseudo',
        text: room.text,
        reason: '当前交易目录缺少该阿佐亚特神庙房间过滤项',
        candidates: []
      })
      continue
    }
    const label = entry?.label || (english
      ? `Has Room: ${room.tier > 0 ? `${room.en} (Tier ${room.tier})` : room.en}`
      : `内有房间：${room.cn}${room.tier > 0 ? `（${room.tier} 阶）` : ''}`)
    model.stats.push({
      key: room.id,
      id: room.id,
      type: 'pseudo',
      text: room.text,
      label,
      enabled,
      values: [],
      valueMultiplier: 1,
      sources: [],
      refs: entry?.refs || []
    })
  }
}
