import {
  CLASSIC_INFLUENCE_KEYS,
  VALUABLE_BASE_MIN_REFERENCE_CHAOS,
  buildBaseItemKey,
  normalizeClassicInfluences,
  parseBaseItemKey,
  slugifyBaseTypeEn
} from '../../../shared/stashValuation.js'
import { INFLUENCE_LABELS, getValuableBaseMapper } from '../valuableBases/baseMapper.js'
import { normalizeNameKey, resolveIconUrl } from './priceProvider.js'

const CLASSIC_INFLUENCE_SET = new Set(CLASSIC_INFLUENCE_KEYS)

const CLUSTER_BASES = new Set([
  'small cluster jewel',
  'medium cluster jewel',
  'large cluster jewel',
  '小型星团珠宝',
  '中型星团珠宝',
  '大型星团珠宝'
])

const MAP_TIER_PROP_NAMES = Object.freeze(['map tier', '地图阶级', '地圖階級'])
const LEVEL_PROP_NAMES = Object.freeze(['level', '等级', '等級'])
const QUALITY_PROP_NAMES = Object.freeze(['quality', '品质', '品質'])

function readPropertyNumber(properties, targetNames) {
  if (!Array.isArray(properties)) return null
  const targets = Array.isArray(targetNames)
    ? targetNames.map((name) => String(name || '').toLowerCase())
    : [String(targetNames || '').toLowerCase()]
  for (const prop of properties) {
    const propName = String(prop?.name || '').trim().toLowerCase()
    if (!targets.includes(propName)) continue
    const raw = String(prop?.values?.[0] || '')
    const match = raw.match(/-?\d+/)
    if (match) return Number(match[0])
  }
  return null
}

function linkBucket(links) {
  const count = Number(links) || 0
  if (count >= 6) return 6
  if (count === 5) return 5
  return 0
}

function pickConservativeCandidate(candidates) {
  if (!candidates.length) return null
  const reliable = candidates.filter((entry) => !entry.lowConfidence)
  const pool = reliable.length > 0 ? reliable : candidates
  const plain = pool.filter((entry) => !entry.variant)
  if (plain.length > 0) {
    plain.sort((a, b) => (b.listingCount || 0) - (a.listingCount || 0))
    return plain[0]
  }
  // 全部候选均含变体时，取可靠池中的保守下限价，防止特殊变体高价误导总资产
  const sorted = [...pool].sort((a, b) => a.chaosValue - b.chaosValue)
  return sorted[0]
}

function matchUniqueItem(item, catalog) {
  if (!item.identified) {
    return {
      matched: false,
      category: 'unique',
      valuationKey: `unpriced:unid-unique:${normalizeNameKey(item.baseType || item.typeLine)}`,
      displayName: item.baseType || item.typeLine || 'Unidentified Unique',
      displayVariant: '未鉴定暗金',
      unpricedReason: '未鉴定暗金，无法确认具体条目'
    }
  }

  const nameKey = normalizeNameKey(item.name)
  const baseKey = normalizeNameKey(item.baseType || item.typeLine)
  const mapTier = readPropertyNumber(item.properties, MAP_TIER_PROP_NAMES)
  const isMap = baseKey.includes('map') || baseKey.includes('地图') || baseKey.includes('地圖') || mapTier !== null

  if (isMap) {
    const mapCandidates = catalog.indexes.uniqueMaps?.[nameKey] || []
    if (mapCandidates.length > 0) {
      const tierFiltered = mapTier !== null
        ? mapCandidates.filter((entry) => entry.mapTier == null || entry.mapTier === mapTier)
        : mapCandidates
      const picked = pickConservativeCandidate(tierFiltered.length > 0 ? tierFiltered : mapCandidates)
      if (picked) {
        return {
          matched: true,
          entry: picked,
          category: 'map',
          confidence: 'estimated',
          valuationKey: `unique-map:${nameKey}`,
          displayName: item.name || picked.name,
          displayVariant: item.baseType || ''
        }
      }
    }
    const corrupted = Boolean(item.corrupted)
    return {
      matched: false,
      category: 'map',
      valuationKey: `unpriced:unique-map:${nameKey}:t${mapTier || 0}:c${corrupted ? 1 : 0}`,
      displayName: item.name || item.baseType,
      displayVariant: [item.baseType || '', mapTier ? `T${mapTier}` : '', corrupted ? '已腐化' : ''].filter(Boolean).join(' · '),
      unpricedReason: '价格库暂无该传奇地图报价',
      marketQuery: item.name ? {
        kind: 'unique_map',
        category: 'map',
        name: item.name,
        baseType: item.baseType || item.typeLine || '',
        mapTier,
        corrupted
      } : null
    }
  }

  const rawCandidates = catalog.indexes.uniques?.[`${nameKey}::${baseKey}`]
    || catalog.indexes.uniques?.[nameKey]
    || []

  const links = linkBucket(item.maxLinks)
  const corrupted = Boolean(item.corrupted)
  const unpricedUniqueVariant = [
    item.baseType && item.name && item.baseType !== item.name ? item.baseType : '',
    links >= 5 ? `${links}L` : '',
    corrupted ? '已腐化' : ''
  ].filter(Boolean).join(' · ')
  const uniqueMarketQuery = item.name && (item.baseType || item.typeLine)
    ? {
        kind: 'unique',
        category: 'unique',
        name: item.name,
        baseType: item.baseType || item.typeLine,
        links,
        corrupted
      }
    : null

  if (!rawCandidates.length) {
    return {
      matched: false,
      category: 'unique',
      valuationKey: `unpriced:unique:${nameKey}:${baseKey}:${links}l:c${corrupted ? 1 : 0}`,
      displayName: item.name || item.baseType,
      displayVariant: unpricedUniqueVariant,
      unpricedReason: '价格库暂无该暗金报价',
      marketQuery: uniqueMarketQuery
    }
  }

  const linkMatched = rawCandidates.filter((entry) => linkBucket(entry.links) === links)
  const effectivePool = linkMatched.length > 0
    ? linkMatched
    : rawCandidates.filter((entry) => linkBucket(entry.links) === 0)
  const picked = pickConservativeCandidate(effectivePool.length > 0 ? effectivePool : rawCandidates)

  if (!picked) {
    return {
      matched: false,
      category: 'unique',
      valuationKey: `unpriced:unique:${nameKey}:${baseKey}:${links}l:c${corrupted ? 1 : 0}`,
      displayName: item.name || item.baseType,
      displayVariant: unpricedUniqueVariant,
      unpricedReason: '价格库暂无该暗金报价',
      marketQuery: uniqueMarketQuery
    }
  }

  const linkLabel = links >= 5 ? `${links}L` : ''
  const variantParts = [
    item.baseType && item.baseType !== item.name ? item.baseType : '',
    linkLabel,
    item.isRelic ? '烫金' : ''
  ].filter(Boolean)

  return {
    matched: true,
    entry: picked,
    category: 'unique',
    confidence: 'estimated',
    valuationKey: `unique:${nameKey}:${baseKey}:${links}l`,
    displayName: item.name || picked.name,
    displayVariant: variantParts.join(' · ')
  }
}

function matchSkillGem(item, catalog) {
  const gemName = item.baseType || item.typeLine || item.name
  const nameKey = normalizeNameKey(gemName)
  const level = readPropertyNumber(item.properties, LEVEL_PROP_NAMES) ?? 1
  const quality = readPropertyNumber(item.properties, QUALITY_PROP_NAMES) ?? 0
  const corrupted = Boolean(item.corrupted)
  const variantLabel = `${level}/${quality}${corrupted ? 'c' : ''}`

  const candidates = catalog.indexes.gems?.[nameKey] || []
  if (!candidates.length) {
    return {
      matched: false,
      category: 'gem',
      valuationKey: `unpriced:gem:${nameKey}:${variantLabel}`,
      displayName: gemName,
      displayVariant: variantLabel,
      unpricedReason: '价格库暂无该技能宝石报价',
      marketQuery: gemName ? {
        kind: 'gem',
        category: 'gem',
        name: gemName,
        baseType: gemName,
        gemLevel: level,
        gemQuality: quality,
        corrupted
      } : null
    }
  }

  const reliable = candidates.filter((entry) => !entry.lowConfidence)
  const pool = reliable.length > 0 ? reliable : candidates

  // 优先精确匹配腐化状态，再按最接近且不超过当前等级/品质的档位匹配
  const sameCorrupt = pool.filter((entry) => Boolean(entry.corrupted) === corrupted)
  const corruptPool = sameCorrupt.length > 0 ? sameCorrupt : pool.filter((entry) => !entry.corrupted)
  const searchPool = corruptPool.length > 0 ? corruptPool : pool

  const exact = searchPool.find(
    (entry) => (entry.gemLevel || 1) === level && (entry.gemQuality || 0) === quality
  )
  let picked = exact || null

  if (!picked) {
    const eligible = searchPool.filter(
      (entry) => (entry.gemLevel || 1) <= level && (entry.gemQuality || 0) <= quality
    )
    if (eligible.length > 0) {
      eligible.sort((a, b) => {
        const lvlDiff = (b.gemLevel || 1) - (a.gemLevel || 1)
        if (lvlDiff !== 0) return lvlDiff
        const qualDiff = (b.gemQuality || 0) - (a.gemQuality || 0)
        if (qualDiff !== 0) return qualDiff
        return (b.listingCount || 0) - (a.listingCount || 0)
      })
      picked = eligible[0]
    }
  }

  if (!picked) {
    // 仍无更低档位时（例如 1 级无品质宝石），仅当存在低价基础档（<= 1级或 <= 20级最低价）才取最低档
    const sorted = [...searchPool].sort((a, b) => {
      const distA = Math.abs((a.gemLevel || 1) - level) * 10 + Math.abs((a.gemQuality || 0) - quality)
      const distB = Math.abs((b.gemLevel || 1) - level) * 10 + Math.abs((b.gemQuality || 0) - quality)
      if (distA !== distB) return distA - distB
      return a.chaosValue - b.chaosValue
    })
    picked = sorted[0]
  }

  return {
    matched: Boolean(picked),
    entry: picked,
    category: 'gem',
    confidence: 'estimated',
    valuationKey: `gem:${nameKey}:${level}:${quality}:${corrupted ? 1 : 0}`,
    displayName: gemName,
    displayVariant: variantLabel
  }
}

function matchMapItem(item, catalog) {
  const tier = readPropertyNumber(item.properties, MAP_TIER_PROP_NAMES)
  if (tier === null) return null

  const typeText = `${item.typeLine || ''} ${item.baseType || ''}`.trim()
  const lowered = typeText.toLowerCase()
  const isBlightRavaged = lowered.includes('blight-ravaged')
    || lowered.includes('uberblighted')
    || typeText.includes('菌潮毁灭')
    || typeText.includes('菌潮毀滅')
    || typeText.includes('菌潮灭绝')
    || typeText.includes('菌潮滅絕')
  const isBlighted = !isBlightRavaged && (lowered.includes('blighted') || typeText.includes('菌潮'))
  const blightType = isBlightRavaged ? 'blight-ravaged' : (isBlighted ? 'blighted' : 'normal')

  if (isBlightRavaged) {
    const entry = catalog.indexes.blightedRavagedMaps?.[String(tier)]
    if (entry) {
      return {
        matched: true,
        entry,
        category: 'map',
        confidence: 'estimated',
        valuationKey: `map:blight-ravaged:t${tier}`,
        displayName: /[\u4e00-\u9fff]/.test(typeText) ? `菌潮毁灭地图 (T${tier})` : `Blight-ravaged Map (T${tier})`,
        displayVariant: item.baseType || ''
      }
    }
  }

  if (isBlighted) {
    const entry = catalog.indexes.blightedMaps?.[String(tier)]
    if (entry) {
      return {
        matched: true,
        entry,
        category: 'map',
        confidence: 'estimated',
        valuationKey: `map:blighted:t${tier}`,
        displayName: /[\u4e00-\u9fff]/.test(typeText) ? `菌潮地图 (T${tier})` : `Blighted Map (T${tier})`,
        displayVariant: item.baseType || ''
      }
    }
  }

  const baseKey = normalizeNameKey(item.baseType || item.typeLine)
  const candidates = catalog.indexes.maps?.[baseKey] || []
  if (candidates.length > 0) {
    const tierFiltered = candidates.filter((entry) => entry.mapTier == null || entry.mapTier === tier)
    const picked = pickConservativeCandidate(tierFiltered.length > 0 ? tierFiltered : candidates)
    if (picked) {
      return {
        matched: true,
        entry: picked,
        category: 'map',
        confidence: 'estimated',
        valuationKey: `map:${baseKey}:t${tier}`,
        displayName: item.baseType || item.typeLine,
        displayVariant: `T${tier}`
      }
    }
  }

  const mapBase = item.baseType || item.typeLine || ''
  const corrupted = Boolean(item.corrupted)
  return {
    matched: false,
    category: 'map',
    valuationKey: `unpriced:map:${blightType === 'normal' ? '' : `${blightType}:`}${baseKey}:t${tier}:c${corrupted ? 1 : 0}`,
    displayName: mapBase,
    displayVariant: [isBlightRavaged ? '菌潮毁灭' : (isBlighted ? '菌潮' : ''), `T${tier}`, corrupted ? '已腐化' : ''].filter(Boolean).join(' · '),
    unpricedReason: '价格库暂无该异界地图报价',
    marketQuery: mapBase ? {
      kind: 'map',
      category: 'map',
      name: mapBase,
      baseType: mapBase,
      mapTier: tier,
      blightType,
      corrupted
    } : null
  }
}

function matchClusterJewel(item, catalog) {
  const baseKey = normalizeNameKey(item.baseType || item.typeLine)
  if (!CLUSTER_BASES.has(baseKey)) return null

  const enchants = Array.isArray(item.enchantMods) ? item.enchantMods : []
  let passiveCount = null
  let grantText = ''
  for (const line of enchants) {
    const passivesMatch = line.match(/Adds\s+(\d+)\s+Passive Skills/i) || line.match(/增加\s*(\d+)\s*个(?:天赋技能|天賦技能)/)
    if (passivesMatch) passiveCount = Number(passivesMatch[1])
    const grantMatch = line.match(/Added Small Passive Skills grant:\s*(.+)$/i) || line.match(/增加的小天赋获得[:：]\s*(.+)$/)
    if (grantMatch) grantText = grantMatch[1].trim()
  }

  if (!grantText) return null
  const clusterKey = `${baseKey}::${normalizeNameKey(grantText)}`
  const candidates = catalog.indexes.clusters?.[clusterKey] || []
  if (!candidates.length) {
    return {
      matched: false,
      category: 'cluster',
      valuationKey: `unpriced:cluster:${baseKey}:${normalizeNameKey(grantText)}:${passiveCount || 0}`,
      displayName: item.baseType || item.typeLine,
      displayVariant: `${passiveCount ? `${passiveCount}天赋 · ` : ''}ilvl ${item.ilvl || '?'} · ${grantText}`,
      unpricedReason: '价格库暂无该星团组合报价'
    }
  }

  const passiveMatched = passiveCount
    ? candidates.filter((entry) => {
        const m = String(entry.variant || '').match(/(\d+)/)
        return m && Number(m[1]) === passiveCount
      })
    : candidates
  const pool = passiveMatched.length > 0 ? passiveMatched : candidates
  const ilvlEligible = pool.filter((entry) => (entry.levelRequired || 1) <= (item.ilvl || 1))
  const finalPool = ilvlEligible.length > 0 ? ilvlEligible : pool
  finalPool.sort((a, b) => (b.levelRequired || 0) - (a.levelRequired || 0))
  const picked = finalPool[0]

  return {
    matched: Boolean(picked),
    entry: picked,
    category: 'cluster',
    confidence: 'estimated',
    valuationKey: `cluster:${baseKey}:${normalizeNameKey(grantText)}:${passiveCount || 0}:ilvl${picked?.levelRequired || 1}`,
    displayName: `${item.baseType || item.typeLine} (${grantText})`,
    displayVariant: `${passiveCount ? `${passiveCount}天赋 · ` : ''}ilvl ${item.ilvl || '?'}`
  }
}

function parseOptionalReferenceInfluences(entry) {
  if (Array.isArray(entry?.influences)) {
    return { valid: true, influences: normalizeClassicInfluences(entry.influences) }
  }
  const rawVariant = String(entry?.variant || '').trim()
  if (!rawVariant) return { valid: true, influences: [] }
  const parts = rawVariant.split('/').map((part) => part.trim().toLowerCase()).filter(Boolean)
  for (const part of parts) {
    if (!CLASSIC_INFLUENCE_SET.has(part)) return { valid: false, influences: [] }
  }
  return { valid: true, influences: normalizeClassicInfluences(parts) }
}

function buildBaseValuationContext({
  catalog,
  serverId = '',
  crowdsourcedByKey = null,
  referenceBaseEntries = null,
  baseMapper = null,
  minBaseChaos = VALUABLE_BASE_MIN_REFERENCE_CHAOS
} = {}) {
  const effectiveServerId = serverId
    || (catalog?.provider === 'cn-price-db' ? 'cn' : 'international')
  const mapper = baseMapper || getValuableBaseMapper()
  const crowdBySlug = new Map()
  const refBySlug = new Map()
  const cnToBaseInfo = new Map()

  const registerCnAlias = (cnName, baseTypeEn, slug) => {
    const cnKey = normalizeNameKey(cnName)
    if (cnKey && slug && !cnToBaseInfo.has(cnKey)) {
      cnToBaseInfo.set(cnKey, { en: baseTypeEn || '', cn: String(cnName || '').trim(), slug })
    }
  }

  const mergedCrowd = {
    ...(catalog?.crowdsourcedByKey && typeof catalog.crowdsourcedByKey === 'object' ? catalog.crowdsourcedByKey : {}),
    ...(crowdsourcedByKey && typeof crowdsourcedByKey === 'object' ? crowdsourcedByKey : {})
  }
  for (const [rawKey, entry] of Object.entries(mergedCrowd)) {
    if (!entry || typeof entry !== 'object') continue
    const itemKey = String(entry.itemKey || rawKey || '').trim()
    const parsed = parseBaseItemKey(itemKey)
    if (!parsed) continue
    const chaosValue = Number(entry.chaosValue ?? entry.chaos)
    if (!Number.isFinite(chaosValue) || !(chaosValue > 0)) continue
    const list = crowdBySlug.get(parsed.slug) || []
    list.push({
      itemKey,
      slug: parsed.slug,
      minIlvl: parsed.minIlvl,
      influences: parsed.influences,
      influencesSig: parsed.influencesSig,
      chaosValue: Number(chaosValue.toFixed(4)),
      lowConfidence: Boolean(entry.confidence === 'low' || entry.confidence === 'single_reporter'),
      listingCount: Number.isFinite(Number(entry.sellerCount)) ? Number(entry.sellerCount) : (Number.isFinite(Number(entry.reporterCount)) ? Number(entry.reporterCount) : null),
      nameZh: String(entry.nameZh || '').trim(),
      nameEn: String(entry.nameEn || '').trim(),
      updatedAt: String(entry.updatedAt || '').trim(),
      source: entry.confidence === 'local_verified' ? 'local:verified-base' : 'cn-price-db:crowdsourced'
    })
    crowdBySlug.set(parsed.slug, list)
    if (entry.nameZh) {
      registerCnAlias(entry.nameZh, entry.nameEn || '', parsed.slug)
    }
  }

  const ingestReferenceList = (entries) => {
    for (const raw of Array.isArray(entries) ? entries : []) {
      if (!raw || typeof raw !== 'object') continue
      if (raw.kind && raw.kind !== 'base' && raw.kind !== 'baseType') continue
      const baseTypeEn = String(raw.baseTypeEn || raw.baseType || raw.name || '').trim()
      const slug = slugifyBaseTypeEn(baseTypeEn)
      const minIlvl = Math.trunc(Number(raw.minIlvl ?? raw.itemLevel ?? raw.levelRequired) || 0)
      const chaosValue = Number(raw.chaosValue)
      const parsedInf = parseOptionalReferenceInfluences(raw)
      if (!slug || !(minIlvl > 0) || !Number.isFinite(chaosValue) || !(chaosValue > 0) || !parsedInf.valid) continue
      const itemKey = buildBaseItemKey({ baseTypeEn, minIlvl, influences: parsedInf.influences })
      if (!itemKey) continue
      const list = refBySlug.get(slug) || []
      list.push({
        itemKey,
        slug,
        baseTypeEn,
        baseTypeCn: String(raw.baseTypeCn || '').trim(),
        minIlvl,
        influences: parsedInf.influences,
        influencesSig: parsedInf.influences.join('+'),
        chaosValue: Number(chaosValue.toFixed(4)),
        change7d: raw.change7d ?? null,
        listingCount: Number.isFinite(Number(raw.listingCount)) ? Number(raw.listingCount) : null,
        lowConfidence: Boolean(raw.lowConfidence),
        icon: resolveIconUrl(raw.icon || ''),
        detailsId: String(raw.detailsId || itemKey),
        source: String(raw.source || 'poe.ninja:BaseType')
      })
      refBySlug.set(slug, list)
      if (raw.baseTypeCn) {
        registerCnAlias(raw.baseTypeCn, baseTypeEn, slug)
      }
    }
  }

  const catalogBases = catalog?.indexes?.bases
  if (catalogBases && typeof catalogBases === 'object') {
    for (const entries of Object.values(catalogBases)) {
      ingestReferenceList(entries)
    }
  }
  if (Array.isArray(referenceBaseEntries) && referenceBaseEntries.length > 0) {
    ingestReferenceList(referenceBaseEntries)
  }

  return {
    serverId: effectiveServerId,
    mapper,
    crowdBySlug,
    refBySlug,
    cnToBaseInfo,
    minBaseChaos: Math.max(0, Number(minBaseChaos) || 0)
  }
}

function pickBestDownwardBaseCandidate(candidates = [], itemIlvl, influencesSig, minChaos = 0) {
  const eligible = (Array.isArray(candidates) ? candidates : []).filter(
    (entry) => entry.influencesSig === influencesSig
      && entry.minIlvl > 0
      && entry.minIlvl <= itemIlvl
      && entry.chaosValue >= minChaos
  )
  if (!eligible.length) return null
  eligible.sort((a, b) => {
    if (b.minIlvl !== a.minIlvl) return b.minIlvl - a.minIlvl
    const aLow = a.lowConfidence ? 1 : 0
    const bLow = b.lowConfidence ? 1 : 0
    if (aLow !== bLow) return aLow - bLow
    const countDiff = (b.listingCount || 0) - (a.listingCount || 0)
    if (countDiff !== 0) return countDiff
    return a.chaosValue - b.chaosValue
  })
  return eligible[0]
}

function formatBaseVariantLabel(minIlvl, influences = []) {
  const infLabels = (Array.isArray(influences) ? influences : [])
    .map((key) => INFLUENCE_LABELS[key]?.cn || key)
  return [`ilvl ${minIlvl}+`, ...infLabels].join(' · ')
}

function matchBaseItem(item, baseContext) {
  if (!baseContext) return null
  if (item.frameType !== 0 && item.frameType !== 1 && item.frameType !== 2) return null
  if (item.corrupted || item.mirrored || item.fractured || item.synthesised || item.split) return null

  const ilvl = Math.trunc(Number(item.ilvl) || 0)
  if (ilvl <= 0) return null

  const rawBase = String(item.baseType || item.typeLine || '').trim()
  if (!rawBase) return null
  if (CLUSTER_BASES.has(normalizeNameKey(rawBase))) return null

  const mapper = baseContext.mapper
  const rawLower = rawBase.toLowerCase()
  const mapped = mapper?.baseByEn?.get(rawLower) || mapper?.baseByCn?.get(rawLower) || null
  let baseTypeEn = mapped?.en || ''
  let baseTypeCn = mapped?.cn || ''
  let slug = baseTypeEn ? slugifyBaseTypeEn(baseTypeEn) : ''

  if (!slug) {
    if (/[\u4e00-\u9fff]/.test(rawBase)) {
      const aliasHit = baseContext.cnToBaseInfo?.get(normalizeNameKey(rawBase))
      if (!aliasHit?.slug) return null
      slug = aliasHit.slug
      baseTypeEn = aliasHit.en || ''
      baseTypeCn = aliasHit.cn || rawBase
    } else {
      baseTypeEn = rawBase
      slug = slugifyBaseTypeEn(baseTypeEn)
    }
  }
  if (!slug) return null

  const itemInfluences = normalizeClassicInfluences(item.influences)
  const infSig = itemInfluences.join('+')

  if (baseContext.serverId === 'cn') {
    const crowdPicked = pickBestDownwardBaseCandidate(
      baseContext.crowdBySlug.get(slug),
      ilvl,
      infSig,
      0
    )
    const refPicked = pickBestDownwardBaseCandidate(
      baseContext.refBySlug.get(slug),
      ilvl,
      infSig,
      baseContext.minBaseChaos
    )

    // 优先使用国服本服实价（众包或本地已核）；若参考榜存在更高等级档位且本服该档位尚无实价，则按待核价处理
    if (crowdPicked && (!refPicked || crowdPicked.minIlvl >= refPicked.minIlvl)) {
      const minIlvl = crowdPicked.minIlvl
      const resolvedEn = baseTypeEn || crowdPicked.nameEn || refPicked?.baseTypeEn || ''
      const resolvedCn = baseTypeCn || crowdPicked.nameZh || refPicked?.baseTypeCn || resolvedEn || rawBase
      const itemKey = crowdPicked.itemKey || buildBaseItemKey({ baseTypeEn: resolvedEn, minIlvl, influences: itemInfluences })
      return {
        matched: true,
        entry: {
          name: resolvedCn,
          engname: resolvedEn,
          baseType: resolvedCn,
          chaosValue: crowdPicked.chaosValue,
          change7d: null,
          icon: refPicked?.icon || '',
          detailsId: itemKey,
          listingCount: crowdPicked.listingCount ?? null,
          lowConfidence: Boolean(crowdPicked.lowConfidence),
          source: crowdPicked.source
        },
        category: 'base',
        confidence: 'estimated',
        valuationKey: itemKey,
        displayName: resolvedCn,
        zhNameOverride: resolvedCn,
        displayVariant: formatBaseVariantLabel(minIlvl, itemInfluences),
        marketQuery: {
          kind: 'base',
          category: 'base',
          itemKey,
          baseTypeEn: resolvedEn,
          baseTypeCn: resolvedCn,
          name: resolvedCn,
          baseType: resolvedCn,
          minIlvl,
          influences: itemInfluences
        }
      }
    }

    if (refPicked) {
      const minIlvl = refPicked.minIlvl
      const resolvedEn = baseTypeEn || refPicked.baseTypeEn || ''
      const resolvedCn = baseTypeCn || refPicked.baseTypeCn || resolvedEn || rawBase
      const itemKey = buildBaseItemKey({ baseTypeEn: resolvedEn, minIlvl, influences: itemInfluences })
      return {
        matched: false,
        pendingBaseVerification: true,
        referenceChaos: Number(refPicked.chaosValue.toFixed(2)),
        category: 'base',
        confidence: 'unpriced',
        valuationKey: itemKey,
        displayName: resolvedCn,
        zhNameOverride: resolvedCn,
        engnameOverride: resolvedEn,
        iconOverride: refPicked.icon || '',
        displayVariant: formatBaseVariantLabel(minIlvl, itemInfluences),
        unpricedReason: '未计入总资产，点击「查实价」获取国服市集实价',
        marketQuery: {
          kind: 'base',
          category: 'base',
          itemKey,
          baseTypeEn: resolvedEn,
          baseTypeCn: resolvedCn,
          name: resolvedCn,
          baseType: resolvedCn,
          minIlvl,
          influences: itemInfluences
        }
      }
    }

    return null
  }

  // 国际服：直接采用 poe.ninja BaseType（本服实价）≥ 15C 计入总资产，同时附带 marketQuery 支持单件核实价
  const intlPicked = pickBestDownwardBaseCandidate(
    baseContext.refBySlug.get(slug),
    ilvl,
    infSig,
    baseContext.minBaseChaos
  )
  if (!intlPicked) return null
  const minIlvl = intlPicked.minIlvl
  const resolvedEn = baseTypeEn || intlPicked.baseTypeEn || rawBase
  const resolvedCn = baseTypeCn || intlPicked.baseTypeCn || ''
  const itemKey = buildBaseItemKey({ baseTypeEn: resolvedEn, minIlvl, influences: itemInfluences })
  return {
    matched: true,
    entry: {
      name: resolvedEn,
      engname: resolvedEn,
      baseType: resolvedEn,
      chaosValue: intlPicked.chaosValue,
      change7d: intlPicked.change7d ?? null,
      icon: intlPicked.icon || '',
      detailsId: intlPicked.detailsId || itemKey,
      listingCount: intlPicked.listingCount ?? null,
      lowConfidence: Boolean(intlPicked.lowConfidence),
      source: intlPicked.source || 'poe.ninja:stash:BaseType'
    },
    category: 'base',
    confidence: 'estimated',
    valuationKey: itemKey,
    displayName: resolvedEn,
    zhNameOverride: resolvedCn,
    displayVariant: formatBaseVariantLabel(minIlvl, itemInfluences),
    marketQuery: {
      kind: 'base',
      category: 'base',
      itemKey,
      baseTypeEn: resolvedEn,
      baseTypeCn: resolvedCn || resolvedEn,
      name: resolvedEn,
      baseType: resolvedEn,
      minIlvl,
      influences: itemInfluences
    }
  }
}

export function matchSingleItem(item, catalog, options = null) {
  const exactMap = catalog.indexes?.exactByName || {}

  // 1. 优先尝试精确标准化物品（通货/精华/碎片/圣甲虫/命运卡/化石/圣油/雾玉/纹身/预兆/邀请/野兽等）
  const nameCandidates = [item.baseType, item.typeLine, item.name].filter(Boolean)
  if (item.frameType !== 3 && item.frameType !== 4 && item.frameType !== 9) {
    for (const candidate of nameCandidates) {
      const exact = exactMap[normalizeNameKey(candidate)]
      if (exact) {
        return {
          matched: true,
          entry: exact,
          category: exact.category,
          confidence: 'exact',
          valuationKey: `exact:${normalizeNameKey(exact.name)}`,
          displayName: exact.name,
          displayVariant: ''
        }
      }
    }
  }

  // 2. 暗金装备 / 烫金暗金
  if (item.frameType === 3 || item.frameType === 9) {
    return matchUniqueItem(item, catalog)
  }

  // 3. 技能宝石
  if (item.frameType === 4) {
    return matchSkillGem(item, catalog)
  }

  // 4. 异界地图（含菌潮图 / 菌潮毁灭图）
  const mapResult = matchMapItem(item, catalog)
  if (mapResult) return mapResult

  // 5. 星团珠宝
  const clusterResult = matchClusterJewel(item, catalog)
  if (clusterResult) return clusterResult

  // 6. 洁净高价装备底材（仅 frameType ∈ {0,1,2} 且无腐化/镜像/分裂/追忆/已分裂）
  const baseContext = options?.baseContext || (
    (catalog?.indexes?.bases || catalog?.crowdsourcedByKey || options?.crowdsourcedByKey || options?.referenceBaseEntries)
      ? buildBaseValuationContext({
          catalog,
          serverId: options?.serverId,
          crowdsourcedByKey: options?.crowdsourcedByKey,
          referenceBaseEntries: options?.referenceBaseEntries,
          baseMapper: options?.baseMapper,
          minBaseChaos: options?.minBaseChaos
        })
      : null
  )
  const baseResult = matchBaseItem(item, baseContext)
  if (baseResult) return baseResult

  // 7. 未命中物品（命运卡 / 固定通货碎片可按需查实价；稀有/魔法装备不自动估价）
  const fallbackName = item.name || item.baseType || item.typeLine || 'Unknown Item'
  const stdBase = item.baseType || item.typeLine || item.name || ''
  let fallbackCategory = 'unpriced'
  let marketQuery = null
  if (item.frameType === 6 && stdBase) {
    fallbackCategory = 'divination'
    marketQuery = {
      kind: 'divination_card',
      category: 'divination',
      name: stdBase,
      baseType: stdBase
    }
  } else if (item.frameType === 5 && stdBase) {
    if (/精华|精髓|essence of/i.test(stdBase)) fallbackCategory = 'essence'
    else if (/化石|共振器|fossil|resonator/i.test(stdBase)) fallbackCategory = 'fossil'
    else if (/圣油|\boil$/i.test(stdBase)) fallbackCategory = 'oil'
    else if (/催化剂|catalyst$/i.test(stdBase)) fallbackCategory = 'catalyst'
    else if (/雾魇宝珠|delirium orb/i.test(stdBase)) fallbackCategory = 'delirium'
    else fallbackCategory = 'currency'
    marketQuery = {
      kind: 'exact',
      category: fallbackCategory,
      name: stdBase,
      baseType: stdBase
    }
  } else if (item.frameType === 0 && stdBase && /(?:圣甲虫|碎片|裂隙石|邀请|徽印|星盘|丝线|圣物厅钥匙|scarab|fragment|breachstone|invitation|emblem|astrolabe|thread|reliquary key)/i.test(stdBase)) {
    const isScarab = /圣甲虫|scarab/i.test(stdBase)
    const isInvitation = /邀请|invitation/i.test(stdBase)
    const cat = isScarab ? 'scarab' : (isInvitation ? 'invitation' : 'fragment')
    fallbackCategory = cat
    marketQuery = {
      kind: 'exact',
      category: cat,
      name: stdBase,
      baseType: stdBase
    }
  }

  const reason = (item.frameType === 1 || item.frameType === 2)
    ? '魔法/稀有装备受词缀影响大，不自动估价'
    : '价格库暂无该物品报价'

  return {
    matched: false,
    category: fallbackCategory,
    valuationKey: `unpriced:${normalizeNameKey(fallbackName)}:${normalizeNameKey(item.baseType)}`,
    displayName: fallbackName,
    displayVariant: item.baseType && item.baseType !== fallbackName ? item.baseType : '',
    unpricedReason: reason,
    ...(marketQuery ? { marketQuery } : {})
  }
}

/**
 * 基于 LocalizationService 的 active entries 构建 EN -> ZH 物品名称映射表。
 */
export function buildEnToZhNameMap(entries = []) {
  const map = new Map()
  if (!Array.isArray(entries)) return map
  for (const entry of entries) {
    if (!entry || entry.kind !== 'dat') continue
    const en = String(entry.en || '').trim()
    const zh = String(entry.client || entry.cn || entry.tw || '').trim()
    if (!en || !zh || en === zh) continue
    if (/^\[DO NOT USE\]/i.test(en)) continue
    const table = String(entry.table || '').toLowerCase()
    const field = String(entry.field || '').toLowerCase()
    if (field !== 'name' && field !== 'text' && field !== 'text2') continue
    const priority = table.includes('baseitemtypes')
      ? 3
      : (table.includes('words') || table.includes('unique') || table.includes('skillgems'))
        ? 2
        : 1
    const key = normalizeNameKey(en)
    const prev = map.get(key)
    if (!prev || priority > prev.priority) {
      map.set(key, { zh, priority })
    }
  }
  const resolved = new Map()
  for (const [key, value] of map.entries()) resolved.set(key, value.zh)
  return resolved
}

/**
 * 将多个仓库页的原始物品匹配价格、按 valuationKey 跨页聚合，并附加中文译名。
 */
export function valuateStashItems({
  tabResults = [],
  priceCatalog,
  enToZhMap = null,
  serverId = '',
  crowdsourcedByKey = null,
  referenceBaseEntries = null,
  baseMapper = null,
  minBaseChaos = VALUABLE_BASE_MIN_REFERENCE_CHAOS
} = {}) {
  const catalog = priceCatalog || { chaosPerDivine: 0, indexes: { exactByName: {} } }
  const chaosPerDivine = Number(catalog.chaosPerDivine) || 0
  const aggregated = new Map()
  const baseContext = (
    catalog?.indexes?.bases || catalog?.crowdsourcedByKey || crowdsourcedByKey || referenceBaseEntries
  )
    ? buildBaseValuationContext({
        catalog,
        serverId,
        crowdsourcedByKey,
        referenceBaseEntries,
        baseMapper,
        minBaseChaos
      })
    : null

  const lookupZh = (name, baseType) => {
    if (!(enToZhMap instanceof Map) || enToZhMap.size === 0) return ''
    return enToZhMap.get(normalizeNameKey(name))
      || (baseType ? enToZhMap.get(normalizeNameKey(baseType)) : '')
      || ''
  }

  for (const result of Array.isArray(tabResults) ? tabResults : []) {
    const tab = result?.tab || {}
    const items = Array.isArray(result?.items) ? result.items : []
    for (const rawItem of items) {
      const matched = matchSingleItem(rawItem, catalog, baseContext ? { baseContext } : null)
      const key = matched.valuationKey
      const stackSize = Math.max(1, Number(rawItem.stackSize) || 1)
      const unitChaos = matched.matched && matched.entry ? Number(matched.entry.chaosValue) || 0 : 0
      const existing = aggregated.get(key)

      if (!existing) {
        const displayName = matched.displayName || rawItem.name || rawItem.baseType || rawItem.typeLine
        const zhName = matched.zhNameOverride || lookupZh(displayName, rawItem.baseType)
        const bidChaos = Number(matched.entry?.bidChaos) > 0 ? Number(Number(matched.entry.bidChaos).toFixed(4)) : null
        const askChaos = Number(matched.entry?.askChaos) > 0 ? Number(Number(matched.entry.askChaos).toFixed(4)) : null
        const rawDepth = matched.entry?.depthScore
        const depthScore = rawDepth !== null && rawDepth !== undefined && rawDepth !== '' && Number.isFinite(Number(rawDepth))
          ? Number(rawDepth)
          : null
        const sparkline = Array.isArray(matched.entry?.sparkline) ? matched.entry.sparkline : null
        aggregated.set(key, {
          valuationKey: key,
          name: displayName,
          zhName,
          engname: String(matched.entry?.engname || matched.engnameOverride || ''),
          baseType: rawItem.baseType || rawItem.typeLine || '',
          displayVariant: matched.displayVariant || '',
          category: matched.category || 'unpriced',
          confidence: matched.matched ? (matched.confidence || 'exact') : 'unpriced',
          lowConfidence: Boolean(matched.entry?.lowConfidence),
          listingCount: matched.entry?.listingCount ?? null,
          unpricedReason: matched.matched ? '' : (matched.unpricedReason || '暂无报价'),
          icon: resolveIconUrl(matched.entry?.icon || matched.iconOverride || rawItem.icon || ''),
          detailsId: matched.entry?.detailsId || '',
          exchangeType: matched.entry?.exchangeType || '',
          unitChaos: Number(unitChaos.toFixed(4)),
          unitDivine: chaosPerDivine > 0 && unitChaos > 0 ? Number((unitChaos / chaosPerDivine).toFixed(4)) : 0,
          bidChaos,
          askChaos,
          depthScore,
          change7d: matched.entry?.change7d ?? null,
          sparkline,
          stackSize,
          totalChaos: Number((unitChaos * stackSize).toFixed(4)),
          source: matched.entry?.source || '',
          ...(matched.pendingBaseVerification ? { pendingBaseVerification: true } : {}),
          ...(matched.referenceChaos > 0 ? { referenceChaos: matched.referenceChaos } : {}),
          ...(matched.marketQuery ? { marketQuery: matched.marketQuery } : {}),
          tabBreakdown: [
            {
              tabId: String(tab.id || rawItem.tabId || ''),
              tabName: String(tab.name || rawItem.tabName || ''),
              stackSize
            }
          ]
        })
      } else {
        existing.stackSize += stackSize
        existing.totalChaos = Number((existing.unitChaos * existing.stackSize).toFixed(4))
        const tabId = String(tab.id || rawItem.tabId || '')
        const tabEntry = existing.tabBreakdown.find((entry) => entry.tabId === tabId)
        if (tabEntry) {
          tabEntry.stackSize += stackSize
        } else {
          existing.tabBreakdown.push({
            tabId,
            tabName: String(tab.name || rawItem.tabName || ''),
            stackSize
          })
        }
      }
    }
  }

  const items = [...aggregated.values()].sort((a, b) => b.totalChaos - a.totalChaos)
  return {
    chaosPerDivine,
    items
  }
}
