import {
  CLASSIC_INFLUENCE_KEYS,
  VALUABLE_BASE_MIN_REFERENCE_CHAOS,
  buildBaseItemKey,
  normalizeClassicInfluences,
  parseBaseItemKey,
  slugifyBaseTypeEn
} from '../../../shared/stashValuation.js'
import { findBeastCatalogEntry } from '../../../shared/beastMarketCatalog.js'
import { mergeCrowdsourcedMaps } from '../cnPriceDb/crowdsourcedPriceProvider.js'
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
const AREA_LEVEL_PROP_NAMES = Object.freeze(['area level', '区域等级', '區域等級'])
const LEVEL_PROP_NAMES = Object.freeze(['level', '等级', '等級'])
const QUALITY_PROP_NAMES = Object.freeze(['quality', '品质', '品質'])

const BEAST_SERVER_SLUG_OVERRIDES = Object.freeze({
  Craicic_Croaker: 'craicic-chimeral'
})

function slugifyCrowdsourcedPart(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

function extractIconFilename(iconUrl = '') {
  const raw = String(iconUrl || '').trim()
  if (!raw) return ''
  const noQuery = raw.split(/[?#]/)[0]
  const last = noQuery.split('/').pop() || ''
  try {
    return decodeURIComponent(last).toLowerCase()
  } catch {
    return last.toLowerCase()
  }
}

const WATCHERS_EYE_NAMES = new Set(["watcher's eye", '守望之眼', '看守之眼'])
const CORRUPTED_UNID_BLINDBOX_KEYS = new Set(['unid:the-adorned', 'unid:skin-of-the-lords'])

const UNID_BLINDBOX_NAME_TO_KEY = Object.freeze({
  '崇高愿景': 'unid:sublime-vision',
  '崇高願景': 'unid:sublime-vision',
  'sublime vision': 'unid:sublime-vision',
  '无所遁形': 'unid:impossible-escape',
  '無所遁形': 'unid:impossible-escape',
  'impossible escape': 'unid:impossible-escape',
  '禁断之肉': 'unid:forbidden-flesh',
  '禁斷之肉': 'unid:forbidden-flesh',
  '禁忌血肉': 'unid:forbidden-flesh',
  'forbidden flesh': 'unid:forbidden-flesh',
  '禁断之火': 'unid:forbidden-flame',
  '禁斷之火': 'unid:forbidden-flame',
  '禁忌火焰': 'unid:forbidden-flame',
  'forbidden flame': 'unid:forbidden-flame',
  '命运的拘束': 'unid:bound-by-destiny',
  '命運的拘束': 'unid:bound-by-destiny',
  'bound by destiny': 'unid:bound-by-destiny',
  '再造恶意': 'unid:reclaimed-malevolence',
  '再造惡意': 'unid:reclaimed-malevolence',
  'reclaimed malevolence': 'unid:reclaimed-malevolence',
  '禁断的军帽': 'unid:forbidden-shako',
  '禁斷的軍帽': 'unid:forbidden-shako',
  'forbidden shako': 'unid:forbidden-shako',
  '意义的光辉': 'unid:the-light-of-meaning',
  '意義的光輝': 'unid:the-light-of-meaning',
  'the light of meaning': 'unid:the-light-of-meaning',
  '君主之肤': 'unid:skin-of-the-lords',
  '君主之膚': 'unid:skin-of-the-lords',
  'skin of the lords': 'unid:skin-of-the-lords',
  '天神之音': 'unid:voices',
  'voices': 'unid:voices',
  '妄想症': 'unid:megalomaniac',
  'megalomaniac': 'unid:megalomaniac',
  '浮华': 'unid:the-adorned',
  '浮華': 'unid:the-adorned',
  'the adorned': 'unid:the-adorned',
  '恐惧之平衡': 'unid:the-balance-of-terror',
  '恐懼之平衡': 'unid:the-balance-of-terror',
  'the balance of terror': 'unid:the-balance-of-terror',
  '悖论': 'unid:paradoxica',
  '悖論': 'unid:paradoxica',
  'paradoxica': 'unid:paradoxica',
  '奥尔之兴': 'unid:auls-uprising',
  '奧爾之興': 'unid:auls-uprising',
  "aul's uprising": 'unid:auls-uprising',
  '人格分裂': 'unid:split-personality',
  'split personality': 'unid:split-personality',
  '库勒马克藤杖': 'unid:cane-of-kulemak',
  '庫勒馬克藤杖': 'unid:cane-of-kulemak',
  'cane of kulemak': 'unid:cane-of-kulemak',
  '隐逝': 'unid:impresence',
  '隱逝': 'unid:impresence',
  'impresence': 'unid:impresence',
  '泯光寿衣': 'unid:shroud-of-the-lightless',
  '泯光壽衣': 'unid:shroud-of-the-lightless',
  'shroud of the lightless': 'unid:shroud-of-the-lightless',
  '光彩夺目': 'unid:glorious-vanity',
  '光彩奪目': 'unid:glorious-vanity',
  'glorious vanity': 'unid:glorious-vanity',
  '致命的骄傲': 'unid:lethal-pride',
  '致命的驕傲': 'unid:lethal-pride',
  'lethal pride': 'unid:lethal-pride',
  '残酷的约束': 'unid:brutal-restraint',
  '殘酷的約束': 'unid:brutal-restraint',
  'brutal restraint': 'unid:brutal-restraint',
  '好战的信仰': 'unid:militant-faith',
  '好戰的信仰': 'unid:militant-faith',
  'militant faith': 'unid:militant-faith',
  '优雅的狂妄': 'unid:elegant-hubris',
  '優雅的狂妄': 'unid:elegant-hubris',
  'elegant hubris': 'unid:elegant-hubris',
  '英勇悲剧': 'unid:heroic-tragedy',
  '英勇悲劇': 'unid:heroic-tragedy',
  'heroic tragedy': 'unid:heroic-tragedy'
})

// 全游戏 100% 唯一暗金底材（无 icon/name 亦可无歧义定位未鉴定盲盒）
const UNIQUE_BASE_ONLY_UNID_KEY = Object.freeze({
  '大型星团珠宝': 'unid:voices',
  '大型星團珠寶': 'unid:voices',
  'large cluster jewel': 'unid:voices',
  '中型星团珠宝': 'unid:megalomaniac',
  '中型星團珠寶': 'unid:megalomaniac',
  'medium cluster jewel': 'unid:megalomaniac',
  '瓦尔细剑': 'unid:paradoxica',
  '瓦爾細劍': 'unid:paradoxica',
  'vaal rapier': 'unid:paradoxica'
})

// 经 GGG CDN 唯一性核验的 icon 文件名 + 必须匹配的底材集合（排除任何碰撞图标，绝不猜错）
const UNID_ICON_UNIQUE_RULES = Object.freeze({
  'sublimevision.png': { key: 'unid:sublime-vision', bases: ['三相珠宝', '三相珠寶', 'prismatic jewel'] },
  'elderjewel.png': { key: 'watchers_eye', bases: ['三相珠宝', '三相珠寶', 'prismatic jewel'] },
  'mindborepearl.png': { key: 'unid:impossible-escape', bases: ['翠绿珠宝', '翠綠珠寶', 'viridian jewel'] },
  'puzzlepiecejewel_greattangle.png': { key: 'unid:forbidden-flesh', bases: ['钴蓝珠宝', '鈷藍珠寶', 'cobalt jewel'] },
  'puzzlepiecejewel_cleansingfire.png': { key: 'unid:forbidden-flame', bases: ['赤红珠宝', '赤紅珠寶', 'crimson jewel'] },
  'boundbydestiny.png': { key: 'unid:bound-by-destiny', bases: ['三相珠宝', '三相珠寶', 'prismatic jewel'] },
  'glintingdespaircombined.png': { key: 'unid:reclaimed-malevolence', bases: ['三相珠宝', '三相珠寶', 'prismatic jewel'] },
  'theepiphany.png': { key: 'unid:forbidden-shako', bases: ['大礼帽', '大禮帽', 'great crown'], disallowReplica: true },
  'afflictionjewel.png': { key: 'unid:the-light-of-meaning', bases: ['三相珠宝', '三相珠寶', 'prismatic jewel'] },
  'uniquejewelbase3.png': { key: 'unid:voices', bases: ['大型星团珠宝', '大型星團珠寶', 'large cluster jewel'] },
  'uniquejewelbase2.png': { key: 'unid:megalomaniac', bases: ['中型星团珠宝', '中型星團珠寶', 'medium cluster jewel'] },
  'trialmasterjew.png': { key: 'unid:the-adorned', bases: ['赤红珠宝', '赤紅珠寶', 'crimson jewel'], requireCorrupted: true },
  'unique19.png': { key: 'unid:the-balance-of-terror', bases: ['钴蓝珠宝', '鈷藍珠寶', 'cobalt jewel'] },
  'assassinationunique2.png': { key: 'unid:paradoxica', bases: ['瓦尔细剑', '瓦爾細劍', 'vaal rapier'], disallowReplica: true },
  'ahn artifact.png': { key: 'unid:auls-uprising', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'uniquejewelbase1.png': { key: 'unid:split-personality', bases: ['赤红珠宝', '赤紅珠寶', 'crimson jewel'] },
  'catarinastaff.png': { key: 'unid:cane-of-kulemak', bases: ['蛇纹长杖', '蛇紋長杖', 'serpentine staff'] },
  'elderchaos.png': { key: 'unid:impresence', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'eldercold.png': { key: 'unid:impresence', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'elderfire.png': { key: 'unid:impresence', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'elderlightning.png': { key: 'unid:impresence', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'elderphysical.png': { key: 'unid:impresence', bases: ['黑曜护身符', '黑曜護身符', 'onyx amulet'] },
  'abyssbody.png': { key: 'unid:shroud-of-the-lightless', bases: ['禁礼之甲', '禁禮之甲', 'carnal armour'], disallowReplica: true },
  'vaalcivilization.png': { key: 'unid:glorious-vanity', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] },
  'karuicivilization.png': { key: 'unid:lethal-pride', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] },
  'marakethcivilization.png': { key: 'unid:brutal-restraint', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] },
  'templarcivilization.png': { key: 'unid:militant-faith', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] },
  'eternalempirecivilization.png': { key: 'unid:elegant-hubris', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] },
  'expeditoncivilization.png': { key: 'unid:heroic-tragedy', bases: ['永恒珠宝', '永恆珠寶', 'timeless jewel'] }
})

const T17_MAP_NAME_TO_KEY = Object.freeze({
  '堡垒': 'map:fortress',
  '堡壘': 'map:fortress',
  'fortress': 'map:fortress',
  'fortress map': 'map:fortress',
  '灵祭塔庙': 'map:ziggurat',
  '靈祭塔廟': 'map:ziggurat',
  'ziggurat': 'map:ziggurat',
  'ziggurat map': 'map:ziggurat',
  '憎恶': 'map:abomination',
  '憎惡': 'map:abomination',
  'abomination': 'map:abomination',
  'abomination map': 'map:abomination',
  '城塞': 'map:citadel',
  'citadel': 'map:citadel',
  'citadel map': 'map:citadel',
  '圣殿': 'map:sanctuary',
  '聖殿': 'map:sanctuary',
  'sanctuary': 'map:sanctuary',
  'sanctuary map': 'map:sanctuary',
  '梦魇地图': 'map:nightmare',
  '夢魘地圖': 'map:nightmare',
  'nightmare map': 'map:nightmare'
})

const T17_SHARED_CROWDSOURCED_KEYS = Object.freeze([
  'map:fortress',
  'map:ziggurat',
  'map:abomination',
  'map:citadel',
  'map:sanctuary',
  'map:nightmare'
])

const LOGBOOK_FACTION_RULES = Object.freeze([
  { id: 'mercenaries', label: '黑镰佣兵', pattern: /黑镰佣兵|黑鐮傭兵|black scythe mercenaries|mercenaries/i },
  { id: 'knights', label: '烈日骑士', pattern: /烈日骑士|烈日騎士|knights of the sun|knights/i },
  { id: 'druids', label: '裂环祭司', pattern: /裂环祭司|裂環祭司|druids of the broken circle|druids/i }
])

const GEM_VARIANT_KEY_RE = /^gem:([a-z0-9-]+):l(\d+):q(\d+):c([01])(?::d(alt_[xyz]))?$/i

function formatCrowdsourcedValuatorEntry(raw, fallbackCategory = 'other') {
  if (!raw || typeof raw !== 'object') return null
  const chaosValue = Number(raw.chaosValue ?? raw.chaos)
  if (!Number.isFinite(chaosValue) || !(chaosValue > 0)) return null
  const conf = String(raw.confidence || 'crowdsourced').trim().toLowerCase()
  return {
    name: String(raw.nameZh || raw.nameEn || raw.itemKey || '').trim(),
    engname: String(raw.nameEn || '').trim(),
    baseType: String(raw.nameZh || raw.nameEn || '').trim(),
    category: String(raw.category || fallbackCategory || 'other').trim() || fallbackCategory,
    chaosValue: Number(chaosValue.toFixed(4)),
    change7d: null,
    icon: resolveIconUrl(raw.icon || ''),
    detailsId: String(raw.itemKey || ''),
    listingCount: Number.isFinite(Number(raw.sellerCount))
      ? Number(raw.sellerCount)
      : (Number.isFinite(Number(raw.reporterCount)) ? Number(raw.reporterCount) : null),
    lowConfidence: conf === 'single_reporter' || conf === 'low',
    lastObservedAt: String(raw.updatedAt || '').trim(),
    source: 'cn-price-db:crowdsourced'
  }
}

function parseEntryTimestampMs(entry) {
  const raw = String(entry?.lastObservedAt || entry?.updatedAt || '').trim()
  if (!raw) return 0
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 严格判定 Stash API / 刷图事件中的未鉴定暗金是否可 100% 唯一映射到具体盲盒键。
 * 绝不猜错：无明确名称、非唯一底材、或 icon 不在无碰撞规则表内时一律返回 null。
 */
export function resolveUnidentifiedUniqueBlindboxKey(item = {}) {
  const corrupted = Boolean(item.corrupted)
  const isReplica = Boolean(item.replica)
  const ilvl = Math.trunc(Number(item.ilvl) || 0)
  const nameKey = normalizeNameKey(item.name)
  const baseKey = normalizeNameKey(item.baseType || item.typeLine)

  // 1. 若明确带有暗金名称（且不等于底材），直接按名称表精确映射
  if (nameKey && nameKey !== baseKey) {
    if (WATCHERS_EYE_NAMES.has(nameKey)) {
      if (corrupted) return null
      if (ilvl === 85) return 'unid:watchers-eye-ilvl85'
      if (ilvl >= 86) return 'unid:watchers-eye-ilvl86'
      return null
    }
    const byName = UNID_BLINDBOX_NAME_TO_KEY[nameKey]
    if (byName) {
      if (CORRUPTED_UNID_BLINDBOX_KEYS.has(byName)) {
        return corrupted ? byName : null
      }
      return corrupted ? null : byName
    }
  }

  // 2. Stash API 未鉴定暗金 name 通常为空：通过 100% 唯一 icon 文件名 + 底材 + !replica 交叉校验
  const iconFile = extractIconFilename(item.icon)
  if (iconFile && UNID_ICON_UNIQUE_RULES[iconFile]) {
    const rule = UNID_ICON_UNIQUE_RULES[iconFile]
    if (rule.disallowReplica && isReplica) return null
    if (!baseKey || !rule.bases.includes(baseKey)) return null
    if (rule.key === 'watchers_eye') {
      if (corrupted) return null
      if (ilvl === 85) return 'unid:watchers-eye-ilvl85'
      if (ilvl >= 86) return 'unid:watchers-eye-ilvl86'
      return null
    }
    if (rule.requireCorrupted) {
      return corrupted ? rule.key : null
    }
    return corrupted ? null : rule.key
  }

  // 3. 100% 全游戏唯一暗金底材（大型星团珠宝 / 中型星团珠宝 / 非仿品瓦尔细剑）
  if (!corrupted && !isReplica && baseKey && UNIQUE_BASE_ONLY_UNID_KEY[baseKey]) {
    return UNIQUE_BASE_ONLY_UNID_KEY[baseKey]
  }

  return null
}

const CROWDSOURCED_UNIQUE_PREFIXES = Object.freeze(['unique:', 'unique6l:', 'unique_map:'])

function buildCrowdsourcedLookupIndex(crowdsourcedByKey) {
  if (!crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  const uniqueByPrefix = new Map(CROWDSOURCED_UNIQUE_PREFIXES.map((prefix) => [prefix, new Map()]))
  const gem1BySlug = new Map()
  const gem1ByName = new Map()
  const gemVariantsByName = new Map()
  const gemVariantsBySlug = new Map()
  const beastByName = new Map()

  const pushBucket = (map, key, item) => {
    if (!key) return
    let list = map.get(key)
    if (!list) {
      list = []
      map.set(key, list)
    }
    list.push(item)
  }

  let order = 0
  for (const [key, raw] of Object.entries(crowdsourcedByKey)) {
    if (!raw || typeof raw !== 'object') continue
    const idx = order++

    for (const prefix of CROWDSOURCED_UNIQUE_PREFIXES) {
      if (!key.startsWith(prefix)) continue
      const zh = normalizeNameKey(raw.nameZh)
      const en = normalizeNameKey(raw.nameEn)
      if (zh || en) {
        const entry = formatCrowdsourcedValuatorEntry(raw, 'unique')
        if (entry) {
          const hit = { itemKey: raw.itemKey || key, entry }
          const bucket = uniqueByPrefix.get(prefix)
          if (zh && !bucket.has(zh)) bucket.set(zh, hit)
          if (en && !bucket.has(en)) bucket.set(en, hit)
        }
      }
      break
    }

    if (key.startsWith('gem1:')) {
      const entry = formatCrowdsourcedValuatorEntry(raw, 'gem')
      if (entry) {
        const rec = { order: idx, itemKey: raw.itemKey || key, entry }
        const entrySlug = key.slice(5).toLowerCase()
        if (entrySlug && !gem1BySlug.has(entrySlug)) gem1BySlug.set(entrySlug, rec)
        const keys = [
          normalizeNameKey(raw.nameZh),
          normalizeNameKey(stripGemDisplayQualifier(raw.nameZh)),
          normalizeNameKey(raw.nameEn),
          normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
        ]
        for (const nameKey of keys) {
          if (nameKey && !gem1ByName.has(nameKey)) gem1ByName.set(nameKey, rec)
        }
      }
    } else {
      const m = key.match(GEM_VARIANT_KEY_RE)
      if (m) {
        const entry = formatCrowdsourcedValuatorEntry(raw, 'gem')
        if (entry) {
          const [, entrySlug, lvStr, qStr, cStr, entryDisc] = m
          const rec = {
            order: idx,
            itemKey: raw.itemKey || key,
            entry,
            entryLevel: Number(lvStr),
            entryQuality: Number(qStr),
            entryCorrupted: cStr === '1',
            entryDisc: entryDisc || ''
          }
          const nameKeys = new Set([
            normalizeNameKey(raw.nameZh),
            normalizeNameKey(stripGemDisplayQualifier(raw.nameZh)),
            normalizeNameKey(raw.nameEn),
            normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
          ])
          for (const nameKey of nameKeys) pushBucket(gemVariantsByName, nameKey, rec)
          if (!entryDisc) pushBucket(gemVariantsBySlug, entrySlug.toLowerCase(), rec)
        }
      }
    }

    const keyLower = key.toLowerCase()
    if (keyLower.startsWith('beast:') || raw.kind === 'beast' || raw.category === 'beast') {
      const zh = normalizeNameKey(raw.nameZh)
      const en = normalizeNameKey(raw.nameEn)
      if (zh || en) {
        const entry = formatCrowdsourcedValuatorEntry(raw, 'beast')
        if (entry) {
          const rec = { order: idx, itemKey: raw.itemKey || key, entry }
          if (zh && !beastByName.has(zh)) beastByName.set(zh, rec)
          if (en && !beastByName.has(en)) beastByName.set(en, rec)
        }
      }
    }
  }

  return {
    uniqueByPrefix,
    gem1BySlug,
    gem1ByName,
    gemVariantsByName,
    gemVariantsBySlug,
    beastByName
  }
}

function matchCrowdsourcedUniqueByPrefix(crowdsourcedByKey, { prefix = 'unique:', name = '', baseType = '' } = {}, crowdsourcedIndex = null) {
  if (!crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  const nameKey = normalizeNameKey(name)
  const slug = slugifyCrowdsourcedPart(name)
  if (slug && crowdsourcedByKey[`${prefix}${slug}`]) {
    const raw = crowdsourcedByKey[`${prefix}${slug}`]
    const entry = formatCrowdsourcedValuatorEntry(raw, 'unique')
    if (entry) return { itemKey: raw.itemKey || `${prefix}${slug}`, entry }
  }
  if (!nameKey) return null
  const indexedBucket = crowdsourcedIndex?.uniqueByPrefix?.get(prefix)
  if (indexedBucket) {
    return indexedBucket.get(nameKey) || null
  }
  for (const [key, raw] of Object.entries(crowdsourcedByKey)) {
    if (!key.startsWith(prefix)) continue
    const zh = normalizeNameKey(raw?.nameZh)
    const en = normalizeNameKey(raw?.nameEn)
    if (zh === nameKey || en === nameKey) {
      const entry = formatCrowdsourcedValuatorEntry(raw, 'unique')
      if (entry) return { itemKey: raw.itemKey || key, entry }
    }
  }
  return null
}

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

function matchUniqueItem(item, catalog, crowdsourcedByKey = null, crowdsourcedIndex = null) {
  if (!item.identified) {
    const unidKey = resolveUnidentifiedUniqueBlindboxKey(item)
    const crowdHit = unidKey && crowdsourcedByKey
      ? formatCrowdsourcedValuatorEntry(crowdsourcedByKey[unidKey], 'unique')
      : null
    if (unidKey && crowdHit) {
      const ilvlNote = unidKey.endsWith('-ilvl85')
        ? '未鉴定盲盒 · ilvl 85'
        : (unidKey.endsWith('-ilvl86') ? '未鉴定盲盒 · ilvl 86+' : '未鉴定盲盒')
      return {
        matched: true,
        entry: crowdHit,
        category: 'unique',
        confidence: 'estimated',
        valuationKey: unidKey,
        displayName: crowdHit.name || item.name || item.baseType || item.typeLine,
        displayVariant: ilvlNote
      }
    }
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
    const mapCandidates = catalog.indexes?.uniqueMaps?.[nameKey] || []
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
    if (!corrupted && crowdsourcedByKey) {
      const crowdMapHit = matchCrowdsourcedUniqueByPrefix(crowdsourcedByKey, {
        prefix: 'unique_map:',
        name: item.name,
        baseType: item.baseType || item.typeLine
      }, crowdsourcedIndex)
      if (crowdMapHit) {
        return {
          matched: true,
          entry: crowdMapHit.entry,
          category: 'map',
          confidence: 'estimated',
          valuationKey: crowdMapHit.itemKey,
          displayName: item.name || crowdMapHit.entry.name,
          displayVariant: item.baseType || ''
        }
      }
    }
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

  const links = linkBucket(item.maxLinks)
  const corrupted = Boolean(item.corrupted)

  // 6L 未腐化暗金优先匹配 unique6l:<slug> 众包实价
  if (links >= 6 && !corrupted && crowdsourcedByKey) {
    const crowd6L = matchCrowdsourcedUniqueByPrefix(crowdsourcedByKey, {
      prefix: 'unique6l:',
      name: item.name,
      baseType: item.baseType || item.typeLine
    }, crowdsourcedIndex)
    if (crowd6L) {
      const variantParts = [
        item.baseType && item.baseType !== item.name ? item.baseType : '',
        '6L',
        item.isRelic ? '烫金' : ''
      ].filter(Boolean)
      return {
        matched: true,
        entry: crowd6L.entry,
        category: 'unique',
        confidence: 'estimated',
        valuationKey: crowd6L.itemKey,
        displayName: item.name || crowd6L.entry.name,
        displayVariant: variantParts.join(' · ')
      }
    }
  }

  const rawCandidates = catalog.indexes?.uniques?.[`${nameKey}::${baseKey}`]
    || catalog.indexes?.uniques?.[nameKey]
    || []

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

  const crowdUnique = (!corrupted && links < 5 && crowdsourcedByKey)
    ? matchCrowdsourcedUniqueByPrefix(crowdsourcedByKey, {
        prefix: 'unique:',
        name: item.name,
        baseType: item.baseType || item.typeLine
      }, crowdsourcedIndex)
    : null

  if (!rawCandidates.length) {
    if (crowdUnique) {
      const variantParts = [
        item.baseType && item.baseType !== item.name ? item.baseType : '',
        item.isRelic ? '烫金' : ''
      ].filter(Boolean)
      return {
        matched: true,
        entry: crowdUnique.entry,
        category: 'unique',
        confidence: 'estimated',
        valuationKey: crowdUnique.itemKey,
        displayName: item.name || crowdUnique.entry.name,
        displayVariant: variantParts.join(' · ')
      }
    }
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
    if (crowdUnique) {
      return {
        matched: true,
        entry: crowdUnique.entry,
        category: 'unique',
        confidence: 'estimated',
        valuationKey: crowdUnique.itemKey,
        displayName: item.name || crowdUnique.entry.name,
        displayVariant: item.baseType && item.baseType !== item.name ? item.baseType : ''
      }
    }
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

function stripGemDisplayQualifier(raw = '') {
  return String(raw || '')
    .replace(/[（(]\s*(?:Lv\s*\d+|\d+\s*级|\d+\s*級|\d+\/\d+[^）)]*)\s*[）)]/gi, '')
    .trim()
}

function matchCrowdsourcedSkillGem(item, crowdsourcedByKey, { gemName, nameKey, level, quality, corrupted }, crowdsourcedIndex = null) {
  if (!crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  const slug = slugifyCrowdsourcedPart(gemName)
  if (crowdsourcedIndex) {
    let best = null
    const consider = (rec) => {
      if (rec && (!best || rec.order < best.order)) best = rec
    }
    if (level === 1 && !corrupted) {
      if (slug) consider(crowdsourcedIndex.gem1BySlug.get(slug))
      if (nameKey) consider(crowdsourcedIndex.gem1ByName.get(nameKey))
    }
    const inspectVariants = (list) => {
      if (!list) return
      for (const rec of list) {
        if (best && rec.order >= best.order) continue
        if (rec.entryCorrupted !== corrupted || rec.entryLevel !== level) continue
        const qualityMatched = rec.entryQuality === quality
          || (rec.entryQuality === 0 && (quality === 0 || rec.entryLevel <= 5))
          || (rec.entryQuality === 20 && quality >= 20 && quality < 23)
        if (qualityMatched) best = rec
      }
    }
    if (nameKey) inspectVariants(crowdsourcedIndex.gemVariantsByName.get(nameKey))
    if (slug) inspectVariants(crowdsourcedIndex.gemVariantsBySlug.get(slug))
    return best ? { itemKey: best.itemKey, entry: best.entry } : null
  }
  for (const [key, raw] of Object.entries(crowdsourcedByKey)) {
    if (!raw || typeof raw !== 'object') continue
    if (key.startsWith('gem1:')) {
      if (level !== 1 || corrupted) continue
      const entrySlug = key.slice(5).toLowerCase()
      const zh = normalizeNameKey(raw.nameZh)
      const zhStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameZh))
      const en = normalizeNameKey(raw.nameEn)
      const enStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
      if (
        (slug && entrySlug === slug)
        || (zh && zh === nameKey)
        || (zhStripped && zhStripped === nameKey)
        || (en && en === nameKey)
        || (enStripped && enStripped === nameKey)
      ) {
        const entry = formatCrowdsourcedValuatorEntry(raw, 'gem')
        if (entry) return { itemKey: raw.itemKey || key, entry }
      }
      continue
    }
    const m = key.match(GEM_VARIANT_KEY_RE)
    if (!m) continue
    const [, entrySlug, lvStr, qStr, cStr, entryDisc] = m
    const entryLevel = Number(lvStr)
    const entryQuality = Number(qStr)
    const entryCorrupted = cStr === '1'
    if (entryCorrupted !== corrupted || entryLevel !== level) continue

    const zh = normalizeNameKey(raw.nameZh)
    const zhStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameZh))
    const en = normalizeNameKey(raw.nameEn)
    const enStripped = normalizeNameKey(stripGemDisplayQualifier(raw.nameEn))
    // 转质宝石（带 discriminator）严禁仅靠裸底材 slug 命中，必须完整展示名（zh/en）一致
    const nameMatched = entryDisc
      ? ((zh && zh === nameKey) || (zhStripped && zhStripped === nameKey) || (en && en === nameKey) || (enStripped && enStripped === nameKey))
      : ((slug && entrySlug.toLowerCase() === slug) || (zh && zh === nameKey) || (zhStripped && zhStripped === nameKey) || (en && en === nameKey) || (enStripped && enStripped === nameKey))
    if (!nameMatched) continue

    const qualityMatched = entryQuality === quality
      || (entryQuality === 0 && (quality === 0 || entryLevel <= 5))
      || (entryQuality === 20 && quality >= 20 && quality < 23)
    if (!qualityMatched) continue

    const entry = formatCrowdsourcedValuatorEntry(raw, 'gem')
    if (entry) return { itemKey: raw.itemKey || key, entry }
  }
  return null
}

function selectGemIndexCandidate(candidates, { level, quality, corrupted }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null

  // 1. 严格腐化态隔离：绝不跨腐化匹配（未腐化同档通常显著贵于腐化档，跨腐化易高估废瓦宝石）
  const sameCorrupt = candidates.filter((entry) => Boolean(entry.corrupted) === corrupted)
  if (sameCorrupt.length === 0) return null

  // 2. 先匹配精确档位，再在同档位内优先 !lowConfidence，避免精确低置信条目被高阶条目反杀
  const exactMatches = sameCorrupt.filter(
    (entry) => (Number(entry.gemLevel) || 1) === level && (Number(entry.gemQuality) || 0) === quality
  )
  if (exactMatches.length > 0) {
    const reliableExact = exactMatches.filter((entry) => !entry.lowConfidence)
    const exactPool = reliableExact.length > 0 ? reliableExact : exactMatches
    exactPool.sort((a, b) => {
      const listDiff = (b.listingCount || 0) - (a.listingCount || 0)
      if (listDiff !== 0) return listDiff
      return (a.chaosValue || 0) - (b.chaosValue || 0)
    })
    return { entry: exactPool[0], approximateMatch: false }
  }

  // 3. 无精确档位时，仅允许同腐化态内向下保守匹配（<= level && <= quality），彻底禁止向上跨级/跨品回退
  const eligible = sameCorrupt.filter(
    (entry) => (Number(entry.gemLevel) || 1) <= level && (Number(entry.gemQuality) || 0) <= quality
  )
  if (eligible.length === 0) return null

  const reliableEligible = eligible.filter((entry) => !entry.lowConfidence)
  const eligiblePool = reliableEligible.length > 0 ? reliableEligible : eligible
  eligiblePool.sort((a, b) => {
    const lvlDiff = (Number(b.gemLevel) || 1) - (Number(a.gemLevel) || 1)
    if (lvlDiff !== 0) return lvlDiff
    const qualDiff = (Number(b.gemQuality) || 0) - (Number(a.gemQuality) || 0)
    if (qualDiff !== 0) return qualDiff
    const listDiff = (b.listingCount || 0) - (a.listingCount || 0)
    if (listDiff !== 0) return listDiff
    return (a.chaosValue || 0) - (b.chaosValue || 0)
  })
  return { entry: eligiblePool[0], approximateMatch: true }
}

function matchSkillGem(item, catalog, crowdsourcedByKey = null, crowdsourcedIndex = null) {
  const gemName = item.baseType || item.typeLine || item.name
  const nameKey = normalizeNameKey(gemName)
  const level = readPropertyNumber(item.properties, LEVEL_PROP_NAMES) ?? 1
  const quality = readPropertyNumber(item.properties, QUALITY_PROP_NAMES) ?? 0
  const corrupted = Boolean(item.corrupted)
  const variantLabel = `${level}/${quality}${corrupted ? 'c' : ''}`

  const buildUnpricedGemResult = (reason = '价格库暂无该技能宝石报价') => ({
    matched: false,
    category: 'gem',
    valuationKey: `unpriced:gem:${nameKey}:${variantLabel}`,
    displayName: gemName,
    displayVariant: variantLabel,
    unpricedReason: reason,
    marketQuery: gemName ? {
      kind: 'gem',
      category: 'gem',
      name: gemName,
      baseType: gemName,
      gemLevel: level,
      gemQuality: quality,
      corrupted
    } : null
  })

  const buildCrowdGemResult = (hit) => ({
    matched: true,
    entry: hit.entry,
    category: 'gem',
    confidence: 'estimated',
    approximateMatch: false,
    lowConfidence: Boolean(hit.entry?.lowConfidence),
    valuationKey: hit.itemKey,
    displayName: gemName,
    displayVariant: variantLabel
  })

  const crowdHit = matchCrowdsourcedSkillGem(item, crowdsourcedByKey, {
    gemName,
    nameKey,
    level,
    quality,
    corrupted
  }, crowdsourcedIndex)

  const candidates = catalog.indexes?.gems?.[nameKey] || []
  if (!candidates.length) {
    return crowdHit ? buildCrowdGemResult(crowdHit) : buildUnpricedGemResult()
  }

  const selected = selectGemIndexCandidate(candidates, { level, quality, corrupted })

  if (selected && !selected.approximateMatch) {
    if (crowdHit && parseEntryTimestampMs(crowdHit.entry) >= parseEntryTimestampMs(selected.entry)) {
      return buildCrowdGemResult(crowdHit)
    }
    return {
      matched: true,
      entry: selected.entry,
      category: 'gem',
      confidence: 'estimated',
      approximateMatch: false,
      lowConfidence: Boolean(selected.entry?.lowConfidence),
      valuationKey: `gem:${nameKey}:${level}:${quality}:${corrupted ? 1 : 0}`,
      displayName: gemName,
      displayVariant: variantLabel
    }
  }

  if (crowdHit) {
    return buildCrowdGemResult(crowdHit)
  }

  if (selected) {
    return {
      matched: true,
      entry: selected.entry,
      category: 'gem',
      confidence: 'estimated',
      approximateMatch: true,
      lowConfidence: true,
      valuationKey: `gem:${nameKey}:${level}:${quality}:${corrupted ? 1 : 0}`,
      displayName: gemName,
      displayVariant: variantLabel
    }
  }

  return buildUnpricedGemResult('价格库暂无该档位技能宝石报价')
}

function matchMapItem(item, catalog, crowdsourcedByKey = null) {
  const tier = readPropertyNumber(item.properties, MAP_TIER_PROP_NAMES)
  const baseKey = normalizeNameKey(item.baseType || item.typeLine)
  const typeKey = normalizeNameKey(item.typeLine)
  const nameKey = normalizeNameKey(item.name)

  // 3.30 无阶级 T17 梦魇地图（tier === null）
  if (tier === null) {
    const t17Keys = [baseKey, typeKey, nameKey].filter(Boolean)
    let specificKey = ''
    let isT17 = false
    for (const k of t17Keys) {
      const mapped = T17_MAP_NAME_TO_KEY[k]
      if (mapped) {
        isT17 = true
        if (mapped !== 'map:nightmare' && !specificKey) specificKey = mapped
      }
    }
    if (!isT17) return null
    if (!item.corrupted && crowdsourcedByKey) {
      const probeOrder = specificKey
        ? [specificKey, ...T17_SHARED_CROWDSOURCED_KEYS.filter((k) => k !== specificKey)]
        : T17_SHARED_CROWDSOURCED_KEYS
      for (const candidateKey of probeOrder) {
        const crowdEntry = formatCrowdsourcedValuatorEntry(crowdsourcedByKey[candidateKey], 'map')
        if (crowdEntry) {
          return {
            matched: true,
            entry: crowdEntry,
            category: 'map',
            confidence: 'estimated',
            valuationKey: candidateKey,
            displayName: item.baseType || item.typeLine || crowdEntry.name,
            displayVariant: 'T17'
          }
        }
      }
    }
    return {
      matched: false,
      category: 'map',
      valuationKey: `unpriced:map:${baseKey}:t17:c${item.corrupted ? 1 : 0}`,
      displayName: item.baseType || item.typeLine || 'Nightmare Map',
      displayVariant: ['T17', item.corrupted ? '已腐化' : ''].filter(Boolean).join(' · '),
      unpricedReason: '价格库暂无 T17 梦魇地图报价'
    }
  }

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
    const crowdEntry = (!item.corrupted && crowdsourcedByKey)
      ? formatCrowdsourcedValuatorEntry(crowdsourcedByKey[`map:blight-ravaged:t${tier}`], 'map')
      : null
    const indexEntry = catalog.indexes?.blightedRavagedMaps?.[String(tier)] || null
    const entry = crowdEntry && (!indexEntry || parseEntryTimestampMs(crowdEntry) >= parseEntryTimestampMs(indexEntry))
      ? crowdEntry
      : indexEntry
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
    const crowdEntry = (!item.corrupted && crowdsourcedByKey)
      ? formatCrowdsourcedValuatorEntry(crowdsourcedByKey[`map:blighted:t${tier}`], 'map')
      : null
    const indexEntry = catalog.indexes?.blightedMaps?.[String(tier)] || null
    const entry = crowdEntry && (!indexEntry || parseEntryTimestampMs(crowdEntry) >= parseEntryTimestampMs(indexEntry))
      ? crowdEntry
      : indexEntry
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

  const candidates = catalog.indexes?.maps?.[baseKey] || []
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

function matchCapturedBeastItem(item, catalog, crowdsourcedByKey = null, crowdsourcedIndex = null) {
  const nameCandidates = [item.baseType, item.typeLine, item.name].filter(Boolean)
  let beastEntry = null
  for (const cand of nameCandidates) {
    const found = findBeastCatalogEntry(cand)
    if (found) {
      beastEntry = found
      break
    }
  }
  const descrText = String(item.descrText || '')
  const isBeastByDescr = /bestiary|猎魔笔记|魔物园|狩獵誌/i.test(descrText)
  if (!beastEntry && !isBeastByDescr) return null

  const candidateKeys = []
  const addKey = (k) => {
    const clean = String(k || '').trim()
    if (clean && !candidateKeys.includes(clean)) candidateKeys.push(clean)
  }
  if (beastEntry) {
    const overrideSlug = BEAST_SERVER_SLUG_OVERRIDES[beastEntry.id]
    if (overrideSlug) addKey(`beast:${overrideSlug}`)
    const slugId = slugifyCrowdsourcedPart(beastEntry.id)
    if (slugId) addKey(`beast:${slugId}`)
    const slugEn = slugifyCrowdsourcedPart(beastEntry.enName)
    if (slugEn) addKey(`beast:${slugEn}`)
    addKey(`beast:${beastEntry.id}`)
    addKey(`beast:${String(beastEntry.id).toLowerCase()}`)
    addKey(`exact:beast:${beastEntry.cnName}`)
    addKey(`exact:invitation:${beastEntry.cnName}`)
  }
  for (const cand of nameCandidates) {
    const slug = slugifyCrowdsourcedPart(cand)
    if (slug) addKey(`beast:${slug}`)
  }

  if (crowdsourcedByKey && typeof crowdsourcedByKey === 'object') {
    for (const key of candidateKeys) {
      const raw = crowdsourcedByKey[key] || crowdsourcedByKey[key.toLowerCase()]
      const entry = formatCrowdsourcedValuatorEntry(raw, 'beast')
      if (entry) {
        return {
          matched: true,
          entry,
          category: 'beast',
          confidence: 'exact',
          valuationKey: raw.itemKey || key,
          displayName: beastEntry ? (catalog?.provider === 'poe.ninja' ? beastEntry.enName : beastEntry.cnName) : (entry.name || nameCandidates[0]),
          displayVariant: ''
        }
      }
    }
    const normalizedSet = new Set(nameCandidates.map((c) => normalizeNameKey(c)))
    if (beastEntry) {
      normalizedSet.add(normalizeNameKey(beastEntry.cnName))
      normalizedSet.add(normalizeNameKey(beastEntry.enName))
    }
    if (crowdsourcedIndex?.beastByName) {
      let best = null
      for (const norm of normalizedSet) {
        if (!norm) continue
        const rec = crowdsourcedIndex.beastByName.get(norm)
        if (rec && (!best || rec.order < best.order)) best = rec
      }
      if (best) {
        return {
          matched: true,
          entry: best.entry,
          category: 'beast',
          confidence: 'exact',
          valuationKey: best.itemKey,
          displayName: beastEntry ? (catalog?.provider === 'poe.ninja' ? beastEntry.enName : beastEntry.cnName) : (best.entry.name || nameCandidates[0]),
          displayVariant: ''
        }
      }
    } else {
      for (const [key, raw] of Object.entries(crowdsourcedByKey)) {
        const keyLower = key.toLowerCase()
        if (!keyLower.startsWith('beast:') && raw?.kind !== 'beast' && raw?.category !== 'beast') continue
        const zh = normalizeNameKey(raw?.nameZh)
        const en = normalizeNameKey(raw?.nameEn)
        if ((zh && normalizedSet.has(zh)) || (en && normalizedSet.has(en))) {
          const entry = formatCrowdsourcedValuatorEntry(raw, 'beast')
          if (entry) {
            return {
              matched: true,
              entry,
              category: 'beast',
              confidence: 'exact',
              valuationKey: raw.itemKey || key,
              displayName: beastEntry ? (catalog?.provider === 'poe.ninja' ? beastEntry.enName : beastEntry.cnName) : (entry.name || nameCandidates[0]),
              displayVariant: ''
            }
          }
        }
      }
    }
  }

  const exactMap = catalog.indexes?.exactByName || {}
  const exactLookup = [...nameCandidates]
  if (beastEntry) exactLookup.push(beastEntry.cnName, beastEntry.enName)
  for (const cand of exactLookup) {
    const exact = exactMap[normalizeNameKey(cand)]
    if (exact && exact.source !== 'cn-price-db:currency' && Number(exact.chaosValue) > 0) {
      return {
        matched: true,
        entry: exact,
        category: 'beast',
        confidence: 'exact',
        valuationKey: `exact:${normalizeNameKey(exact.name)}`,
        displayName: exact.name,
        displayVariant: ''
      }
    }
  }

  return null
}

function matchCrowdsourcedSpecialItem(item, crowdsourcedByKey = null) {
  if (!crowdsourcedByKey || typeof crowdsourcedByKey !== 'object') return null
  if (item.corrupted) return null

  const baseKey = normalizeNameKey(item.baseType || item.typeLine)
  const areaLevel = readPropertyNumber(item.properties, AREA_LEVEL_PROP_NAMES)
    ?? (Number(item.areaLevel) > 0 ? Math.trunc(Number(item.areaLevel)) : null)
    ?? (Number(item.ilvl) > 0 ? Math.trunc(Number(item.ilvl)) : null)

  // 83+ 禁域典籍
  if (baseKey === '禁域典籍' || baseKey === 'forbidden tome') {
    if (areaLevel === null || areaLevel < 83) return null
    const raw = crowdsourcedByKey['sanctum:forbidden-tome:83']
    const entry = formatCrowdsourcedValuatorEntry(raw, 'seasonal')
    if (!entry) return null
    return {
      matched: true,
      entry,
      category: 'seasonal',
      confidence: 'estimated',
      valuationKey: 'sanctum:forbidden-tome:83',
      displayName: item.baseType || item.typeLine || entry.name,
      displayVariant: `Lv${areaLevel}`
    }
  }

  // 83+ 先祖秘藏日志
  if (baseKey === '先祖秘藏日志' || baseKey === '探险日志' || baseKey === 'expedition logbook') {
    if (areaLevel === null || areaLevel < 83) return null
    const textParts = []
    if (Array.isArray(item.logbookMods)) {
      for (const mod of item.logbookMods) {
        if (mod?.faction?.id) textParts.push(String(mod.faction.id))
        if (mod?.faction?.name) textParts.push(String(mod.faction.name))
      }
    }
    if (Array.isArray(item.factions)) {
      for (const f of item.factions) textParts.push(String(f || ''))
    }
    for (const prop of Array.isArray(item.properties) ? item.properties : []) {
      textParts.push(String(prop?.name || ''), ...(Array.isArray(prop?.values) ? prop.values.map(String) : []))
    }
    for (const line of [...(item.implicitMods || []), ...(item.explicitMods || [])]) {
      textParts.push(String(line || ''))
    }
    const combinedText = textParts.join('\n')
    let best = null
    for (const rule of LOGBOOK_FACTION_RULES) {
      if (!rule.pattern.test(combinedText)) continue
      const key = `logbook:83:${rule.id}`
      const raw = crowdsourcedByKey[key]
      const entry = formatCrowdsourcedValuatorEntry(raw, 'seasonal')
      if (entry && (!best || entry.chaosValue > best.entry.chaosValue)) {
        best = { key, entry, label: rule.label }
      }
    }
    if (!best) return null
    return {
      matched: true,
      entry: best.entry,
      category: 'seasonal',
      confidence: 'estimated',
      valuationKey: best.key,
      displayName: `${item.baseType || item.typeLine || '先祖秘藏日志'} · ${best.label}`,
      displayVariant: `Lv${areaLevel}`
    }
  }

  return null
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

function isEligibleForBaseValuation(item) {
  if (!item) return false
  if (item.frameType !== 0 && item.frameType !== 1 && item.frameType !== 2) return false
  if (item.corrupted || item.mirrored || item.fractured || item.synthesised || item.split) return false
  const ilvl = Math.trunc(Number(item.ilvl) || 0)
  if (ilvl <= 0) return false
  const rawBase = String(item.baseType || item.typeLine || '').trim()
  if (!rawBase || CLUSTER_BASES.has(normalizeNameKey(rawBase))) return false
  return true
}

/**
 * 批量估值前一次性预建共享上下文（底材索引 + 众包 O(1) 查表索引），
 * 供 valuateStashItems 与 MapTracker 批处理复用，彻底消除逐件 O(M) 重建热点。
 */
export function createValuationBatchContext(catalog, options = null) {
  const catalogCrowd = catalog?.crowdsourcedByKey && typeof catalog.crowdsourcedByKey === 'object'
    ? catalog.crowdsourcedByKey
    : null
  const extraCrowd = options?.crowdsourcedByKey && typeof options.crowdsourcedByKey === 'object'
    ? options.crowdsourcedByKey
    : null
  const mergedCrowdsourcedByKey = extraCrowd
    ? (extraCrowd === catalogCrowd ? catalogCrowd : mergeCrowdsourcedMaps(catalogCrowd || {}, extraCrowd))
    : catalogCrowd
  const baseContext = (
    catalog?.indexes?.bases || mergedCrowdsourcedByKey || options?.referenceBaseEntries
  )
    ? buildBaseValuationContext({
        catalog,
        serverId: options?.serverId,
        crowdsourcedByKey: mergedCrowdsourcedByKey,
        referenceBaseEntries: options?.referenceBaseEntries,
        baseMapper: options?.baseMapper,
        minBaseChaos: options?.minBaseChaos
      })
    : null
  const crowdsourcedIndex = mergedCrowdsourcedByKey
    ? buildCrowdsourcedLookupIndex(mergedCrowdsourcedByKey)
    : null
  return {
    mergedCrowdsourcedByKey,
    baseContext,
    crowdsourcedIndex
  }
}

export function matchSingleItem(item, catalog, options = null) {
  const exactMap = catalog.indexes?.exactByName || {}
  const batchContext = options?.batchContext || null
  const mergedCrowdsourcedByKey = batchContext
    ? batchContext.mergedCrowdsourcedByKey
    : (options?.crowdsourcedByKey
        ? mergeCrowdsourcedMaps(catalog?.crowdsourcedByKey || {}, options.crowdsourcedByKey)
        : (catalog?.crowdsourcedByKey && typeof catalog.crowdsourcedByKey === 'object' ? catalog.crowdsourcedByKey : null))
  const crowdsourcedIndex = batchContext?.crowdsourcedIndex || options?.crowdsourcedIndex || null

  // 0. 已捕获红兽（可能为 frameType 3 传奇或 2 稀有，优先于普通暗金/非标分支）
  const beastResult = matchCapturedBeastItem(item, catalog, mergedCrowdsourcedByKey, crowdsourcedIndex)
  if (beastResult) return beastResult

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

  // 2. 暗金装备 / 烫金暗金（含可 100% 唯一确定的未鉴定盲盒、6L 暗金与众包暗金）
  if (item.frameType === 3 || item.frameType === 9) {
    return matchUniqueItem(item, catalog, mergedCrowdsourcedByKey, crowdsourcedIndex)
  }

  // 3. 技能宝石（含众包变体宝石）
  if (item.frameType === 4) {
    return matchSkillGem(item, catalog, mergedCrowdsourcedByKey, crowdsourcedIndex)
  }

  // 4. 异界地图（含 3.30 无阶级 T17 梦魇地图与菌潮/毁灭地图）
  const mapResult = matchMapItem(item, catalog, mergedCrowdsourcedByKey)
  if (mapResult) return mapResult

  // 4.5. 83+ 禁域典籍 & 83+ 先祖秘藏日志
  const specialResult = matchCrowdsourcedSpecialItem(item, mergedCrowdsourcedByKey)
  if (specialResult) return specialResult

  // 5. 星团珠宝
  const clusterResult = matchClusterJewel(item, catalog)
  if (clusterResult) return clusterResult

  // 6. 洁净高价装备底材（先 O(1) 守卫拦截不合格物品，再复用批内 baseContext）
  if (isEligibleForBaseValuation(item)) {
    const baseContext = batchContext?.baseContext ?? options?.baseContext ?? (
      (catalog?.indexes?.bases || mergedCrowdsourcedByKey || options?.referenceBaseEntries)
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
  }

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
  const batchContext = createValuationBatchContext(catalog, {
    serverId,
    crowdsourcedByKey,
    referenceBaseEntries,
    baseMapper,
    minBaseChaos
  })

  const lookupZh = (name, baseType) => {
    if (!(enToZhMap instanceof Map) || enToZhMap.size === 0) return ''
    return enToZhMap.get(normalizeNameKey(name))
      || (baseType ? enToZhMap.get(normalizeNameKey(baseType)) : '')
      || ''
  }

  const matchOptions = { batchContext }

  for (const result of Array.isArray(tabResults) ? tabResults : []) {
    const tab = result?.tab || {}
    const items = Array.isArray(result?.items) ? result.items : []
    for (const rawItem of items) {
      const matched = matchSingleItem(rawItem, catalog, matchOptions)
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
          lowConfidence: Boolean(matched.lowConfidence || matched.approximateMatch || matched.entry?.lowConfidence),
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
