import { seasonAsset, activeSeason } from '../season.js'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeCraftingDataset } from './model.js'
import { findBaseById } from './datasetIndex.js'
import { craftedOptionMatchesBase, modifierMatchesBase, validateBaseVariant } from './variantRules.js'
import { MANUAL_SOURCE_GROUPS } from './manualCrafting.js'
import {
  expandProfileScope,
  remapAffixMinTierForTiers
} from '../../../shared/affixConfig.js'
import { getServer } from '../../../shared/serverMode.js'
import { resolveEffectiveGameLanguage } from '../../../shared/gameLanguage.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import { getCachedTradeCatalog, loadSharedTradeCatalog } from '../priceCheck/catalog.js'
import {
  canonicalAffixPattern,
  expandAffixPatternsForMatching,
  findEldritchPair,
  translateAffixPattern,
  translateEldritchTarget
} from './crossServerMap.js'
import {
  translateAffixFallback,
  translateDisplayTags,
  translateResourceName
} from './manualLocalization.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_BUILTIN_ROOT = seasonAsset('cn', 'crafting', path.resolve(dirname, '../../assets/crafting-data'))
export const DEFAULT_INTERNATIONAL_BUILTIN_ROOT = seasonAsset('international', 'crafting', path.resolve(dirname, '../../assets/crafting-data-international'))
const CLUSTER_NOTABLES_PATH = path.resolve(dirname, '../../assets/cluster-notables.json')
const DEFAULT_BUILTIN_IMAGE_INDEX_CACHE = new Map()
const DEFAULT_BUILTIN_IMAGE_INDEX_PENDING = new Map()

function getCachedSharedBuiltinImageIndex(rootDir = DEFAULT_BUILTIN_ROOT) {
  const key = rootDir ? path.resolve(rootDir) : ''
  if (!key) return null
  const loaded = getLoadedCraftingDataset(key)
  if (loaded?.images && typeof loaded.images === 'object') {
    DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.set(key, loaded.images)
    return loaded.images
  }
  return DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.get(key) || null
}

async function loadSharedBuiltinImageIndexAsync(rootDir = DEFAULT_BUILTIN_ROOT) {
  const key = rootDir ? path.resolve(rootDir) : ''
  if (!key) return null
  const loaded = getLoadedCraftingDataset(key)
  if (loaded?.images && typeof loaded.images === 'object') {
    DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.set(key, loaded.images)
    return loaded.images
  }
  if (DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.has(key)) {
    return DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.get(key)
  }
  if (DEFAULT_BUILTIN_IMAGE_INDEX_PENDING.has(key)) {
    return DEFAULT_BUILTIN_IMAGE_INDEX_PENDING.get(key)
  }
  const task = readFile(path.join(key, 'dataset.json'), 'utf8')
    .then((text) => {
      const parsed = JSON.parse(text)
      const index = parsed?.images && typeof parsed.images === 'object' ? parsed.images : null
      DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.set(key, index)
      return index
    })
    .catch(() => {
      DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.set(key, null)
      return null
    })
    .finally(() => {
      if (DEFAULT_BUILTIN_IMAGE_INDEX_PENDING.get(key) === task) {
        DEFAULT_BUILTIN_IMAGE_INDEX_PENDING.delete(key)
      }
    })
  DEFAULT_BUILTIN_IMAGE_INDEX_PENDING.set(key, task)
  return task
}

function resolveSafeImagePath(rootDir, relative) {
  if (!rootDir || !relative) return null
  const normalizedRoot = path.resolve(rootDir)
  const resolved = path.resolve(normalizedRoot, relative)
  return resolved.startsWith(`${normalizedRoot}${path.sep}`) ? resolved : null
}

const ITEM_CLASS_LABELS = {
  Claw: '爪', Dagger: '匕首', RuneDagger: '符文匕首', Wand: '法杖',
  OneHandSword: '单手剑', ThrustingOneHandSword: '细剑', OneHandAxe: '单手斧',
  OneHandMace: '单手锤', Sceptre: '短杖', Bow: '弓', Staff: '长杖', Warstaff: '战杖',
  TwoHandSword: '双手剑', TwoHandAxe: '双手斧', TwoHandMace: '双手锤',
  Quiver: '箭袋', Shield: '盾牌', Gloves: '手套', Boots: '鞋子', BodyArmour: '胸甲',
  Helmet: '头盔', Amulet: '项链', Ring: '戒指', Belt: '腰带', Jewel: '珠宝', AbyssJewel: '深渊珠宝',
  Flask: '药剂'
}

const PROFILE_LABELS = {
  Life_Flasks: '生命药剂 / 复合药剂',
  Mana_Flasks: '魔力药剂 / 复合药剂',
  Hybrid_Flasks: '复合药剂',
  Utility_Flasks: '功能药剂',
  Crimson_Jewel: '赤红珠宝',
  Viridian_Jewel: '翠绿珠宝',
  Cobalt_Jewel: '钴蓝珠宝',
  Prismatic_Jewel: '三相珠宝',
  Murderous_Eye_Jewel: '凶残之凝珠宝',
  Searching_Eye_Jewel: '锐利之凝珠宝',
  Hypnotic_Eye_Jewel: '安睡之凝珠宝',
  Ghastly_Eye_Jewel: '苍白之凝珠宝',
  Large_Cluster_Jewel: '大型星团珠宝',
  Medium_Cluster_Jewel: '中型星团珠宝',
  Small_Cluster_Jewel: '小型星团珠宝'
}

const AFFIX_SOURCE_LABELS = {
  natural: '基础',
  crafted: '工艺台',
  enchant: '附魔',
  clusterNotable: '星团核心',
  essence: '精华',
  delve: '地心探险',
  incursion: '穿越',
  veiled: '隐匿',
  shaper: '塑界者',
  elder: '裂界者',
  crusader: '圣战',
  redeemer: '救赎者',
  hunter: '狩猎者',
  warlord: '督军'
}

function effectPattern(text = '') {
  return String(text)
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/#+/g, '#')
    .trim()
}

function localizationFragments(value) {
  const lines = String(value ?? '').split(/\r?\n/)
  const fragments = []
  // 词库中的一个译文可能覆盖连续多行，并嵌在更长的词缀中。
  for (let start = 0; start < lines.length; start += 1) {
    for (let end = lines.length; end > start; end -= 1) {
      fragments.push({ start, end, text: lines.slice(start, end).join('\n') })
    }
  }
  return fragments
}

const AFFIX_ALIAS_PATTERN = /[\u3400-\u9fff]/u
const HAS_LATIN_PATTERN = /[A-Za-z]/
const SYNTHETIC_TIER_NAME_PATTERN = /^T\d+\s+/
const RANGE_PROBE_PATTERN = /\(\s*([+\-]?\d+(?:\.\d+)?)\s*[—–-]\s*([+\-]?\d+(?:\.\d+)?)\s*\)/g
const RANGE_FRAGMENT_PATTERN = /\(\s*[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\s*\)/
const DICTIONARY_BATCH_CHUNK_SIZE = 400
const DICTIONARY_FALLBACK_CHUNK_SIZE = 40
const AFFIX_BUILD_YIELD_EVERY = 300
const EMPTY_ALIASES = Object.freeze([])
const dictionaryHostCache = new WeakMap()

function getDictionaryHostCache(dictionary) {
  let cache = dictionaryHostCache.get(dictionary)
  if (!cache) {
    cache = {
      localize: new Map(),
      aliases: new Map()
    }
    dictionaryHostCache.set(dictionary, cache)
  }
  return cache
}

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve))
}

function buildRangeProbeCandidates(text) {
  RANGE_PROBE_PATTERN.lastIndex = 0
  if (!RANGE_PROBE_PATTERN.test(text)) return null
  RANGE_PROBE_PATTERN.lastIndex = 0
  const inRangeTokens = []
  const inRangeProbed = text.replace(RANGE_PROBE_PATTERN, (full, minVal, maxVal) => {
    const compactRange = `(${minVal}—${maxVal})`
    const token = `${maxVal}${compactRange}`
    inRangeTokens.push({ token, full })
    return token
  })
  RANGE_PROBE_PATTERN.lastIndex = 0
  const fallbackRanges = []
  const fallbackProbed = text.replace(RANGE_PROBE_PATTERN, (full) => {
    const token = String(987600 + fallbackRanges.length)
    fallbackRanges.push({ token, full })
    return token
  })
  return { inRangeProbed, inRangeTokens, fallbackProbed, fallbackRanges }
}

function isTranslatedText(source, translated) {
  return Boolean(translated && translated !== source && AFFIX_ALIAS_PATTERN.test(translated))
}

function collectDisplayFragments(values) {
  const unique = new Set()
  for (const value of values) {
    if (!value) continue
    const source = String(value)
    if (!HAS_LATIN_PATTERN.test(source) || AFFIX_ALIAS_PATTERN.test(source)) continue
    for (const { text } of localizationFragments(source)) {
      if (text && HAS_LATIN_PATTERN.test(text) && !AFFIX_ALIAS_PATTERN.test(text)) {
        unique.add(text)
      }
    }
  }
  return [...unique]
}

function collectAliasFragments(values, { skipRangeFragments = false } = {}) {
  const unique = new Set()
  for (const value of values) {
    if (!value) continue
    const source = String(value)
    if (!HAS_LATIN_PATTERN.test(source)) continue
    for (const { text } of localizationFragments(source)) {
      if (!text || !HAS_LATIN_PATTERN.test(text)) continue
      if (skipRangeFragments && RANGE_FRAGMENT_PATTERN.test(text)) continue
      unique.add(text)
    }
  }
  return [...unique]
}
const isCraftableBase = (base) => Boolean(base) && !/Flask$/i.test(base.itemClass || '') && base.category !== '药剂'
const CLUSTER_NOTABLE_CN_PATTERN = /^其中\s*1\s*个增加的天赋为/
const CLUSTER_NOTABLE_EN_PATTERN = /^1 Added Passive Skill is /
const ITEM_STAT_TOKENS = /\{(\d+)(?::([^}]+))?\}|#/g
let affixLanguageAliasCache = null
let clusterNotableCatalogCache = null
let clusterNotableMetadataCache = null
let clusterNotableMetadataPending = null
const sharedDatasetCache = new Map()
const sharedDatasetPending = new Map()
let sharedInternationalItemStatPatterns = null

export function shapeItemStatPattern(text) {
  return String(text)
    .replace(ITEM_STAT_TOKENS, '#')
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+\-]#/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function extractItemStatPatterns(dataset) {
  const patterns = new Set()
  for (const family of dataset?.modifierFamilies ?? []) {
    for (const entry of family?.entries ?? []) {
      if (entry?.effectKey) patterns.add(shapeItemStatPattern(entry.effectKey))
      for (const tier of entry?.tiers ?? []) {
        if (tier?.text) patterns.add(shapeItemStatPattern(tier.text))
      }
    }
  }
  for (const family of [...(dataset?.eldritchImplicitFamilies ?? []), ...(dataset?.corruptedImplicitFamilies ?? [])]) {
    if (family?.effectKey) patterns.add(shapeItemStatPattern(family.effectKey))
    for (const tier of family?.tiers ?? []) {
      if (tier?.text) patterns.add(shapeItemStatPattern(tier.text))
    }
  }
  return patterns
}

export function registerInternationalItemStatPatterns(dataset) {
  if (!dataset || typeof dataset !== 'object') return null
  sharedInternationalItemStatPatterns = extractItemStatPatterns(dataset)
  return sharedInternationalItemStatPatterns
}

export function getSharedInternationalItemStatPatterns() {
  return sharedInternationalItemStatPatterns
}

export function getLoadedCraftingDataset(root = DEFAULT_BUILTIN_ROOT) {
  const resolvedFile = path.join(path.resolve(root), 'dataset.json')
  return sharedDatasetCache.get(resolvedFile)?.dataset || null
}

function affixAliasKey(value = '') {
  return String(value)
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/#+/g, '#')
    .replace(/\s+/g, '')
    .trim()
    .toLocaleLowerCase('zh-CN')
}

function simplifyChinese(value) {
  return toSimplifiedChinese(value, { from: 'tw', to: 'cn' })
}

async function loadClusterNotableMetadata() {
  if (clusterNotableMetadataCache) return clusterNotableMetadataCache
  if (clusterNotableMetadataPending) return clusterNotableMetadataPending
  clusterNotableMetadataPending = readFile(CLUSTER_NOTABLES_PATH, 'utf8')
    .then((text) => {
      clusterNotableMetadataCache = JSON.parse(text)
      return clusterNotableMetadataCache
    })
    .catch(() => {
      // 元数据不可用时退化为无等级与无前后缀限制。
      clusterNotableMetadataCache = {}
      return clusterNotableMetadataCache
    })
    .finally(() => {
      clusterNotableMetadataPending = null
    })
  return clusterNotableMetadataPending
}

async function preloadCraftingReferenceData() {
  await Promise.allSettled([
    loadSharedTradeCatalog(),
    loadClusterNotableMetadata()
  ])
}

// 国际服的词缀目录是英文的。价格查询目录同时保存了同一效果的英文与简繁中文写法，
// 用它建立只读的搜索别名，词缀联想不再依赖当前是否成功应用了受管汉化。
function internationalAffixAliases() {
  const catalog = getCachedTradeCatalog()
  if (!catalog) return new Map()
  if (affixLanguageAliasCache?.catalog === catalog) return affixLanguageAliasCache.aliases
  const aliases = new Map()
  for (const stat of catalog.stats ?? []) {
    const texts = [stat.label, ...(Array.isArray(stat.matchers) ? stat.matchers : [])]
      .filter(value => typeof value === 'string' && value.trim())
    const localized = texts.filter(value => AFFIX_ALIAS_PATTERN.test(value))
    const canonical = texts.filter(value => !AFFIX_ALIAS_PATTERN.test(value))
    if (!localized.length || !canonical.length) continue
    for (const english of canonical) {
      const key = affixAliasKey(english)
      if (!key) continue
      const bucket = aliases.get(key) ?? new Set()
      localized.forEach(value => bucket.add(value.replace(/\s+/g, ' ').trim()))
      aliases.set(key, bucket)
    }
  }
  affixLanguageAliasCache = { catalog, aliases }
  return aliases
}

function clusterNotableCatalogEntries() {
  const catalog = getCachedTradeCatalog()
  if (!catalog) return []
  const metadata = clusterNotableMetadataCache || {}
  if (clusterNotableCatalogCache?.catalog === catalog && clusterNotableCatalogCache.metadata === metadata) {
    return clusterNotableCatalogCache.entries
  }
  const entries = []
  const seen = new Set()
  for (const stat of catalog.stats ?? []) {
    const id = stat?.ids?.explicit
    const cn = typeof stat?.label === 'string' ? stat.label.replace(/\s+/g, ' ').trim() : ''
    if (!id || !CLUSTER_NOTABLE_CN_PATTERN.test(cn)) continue
    const matchers = (Array.isArray(stat.matchers) ? stat.matchers : [])
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => value.replace(/\s+/g, ' ').trim())
    const refs = Array.isArray(stat.refs) ? stat.refs : []
    const en = (refs.find(value => CLUSTER_NOTABLE_EN_PATTERN.test(String(value || '')))
      || matchers.find(value => CLUSTER_NOTABLE_EN_PATTERN.test(value))
      || '').replace(/\s+/g, ' ').trim()
    if (!en || seen.has(en)) continue
    seen.add(en)
    const aliases = [...new Set([cn, en, ...matchers])]
    const meta = metadata[en] || {}
    const requiredLevel = Number.isInteger(meta.requiredLevel) && meta.requiredLevel > 0 ? meta.requiredLevel : null
    const affixType = meta.affixType === 'prefix' || meta.affixType === 'suffix' ? meta.affixType : ''
    entries.push({ id, cn, en, aliases, requiredLevel, affixType })
  }
  clusterNotableCatalogCache = { catalog, metadata, entries }
  return entries
}

function selectAffixSuggestions(rows, query, limit, { fallbackChinese = false, preferredProfileIds = [] } = {}) {
  const needle = String(query).trim().toLocaleLowerCase('zh-CN')
  const folded = value => value.replace(/的/g, '')
  const needles = [...new Set([needle, simplifyChinese(needle).toLocaleLowerCase('zh-CN'), folded(needle), folded(simplifyChinese(needle).toLocaleLowerCase('zh-CN'))])].filter(Boolean)
  const contains = values => !needle || needles.some(value => values.includes(value))
  const starts = values => Boolean(needle) && needles.some(value => values.startsWith(value))
  const displayName = row => fallbackChinese && row.fallbackDisplayName ? row.fallbackDisplayName : row.displayName
  const aliasRank = values => {
    if (!needle || !values) return Number.MAX_SAFE_INTEGER
    let best = Number.MAX_SAFE_INTEGER
    for (const value of needles) {
      const index = values.indexOf(value)
      if (index >= 0) best = Math.min(best, index)
    }
    return best === Number.MAX_SAFE_INTEGER ? best : 1 + best
  }
  const preferredScope = expandProfileScope(preferredProfileIds)
  const preferredSet = new Set(preferredScope)
  const rowMatchesPreferred = (row) => {
    if (!preferredSet.size) return false
    const rowScope = expandProfileScope(row.profileIds, row.profileId)
    return rowScope.some((id) => preferredSet.has(id))
  }
  const suggestions = rows.filter(row => contains(row.searchable) || contains(row.searchableFolded))
  for (const row of suggestions) {
    row.sortRank = starts(`${displayName(row)} ${row.effectPattern}`.toLocaleLowerCase('zh-CN')) ? 0 : aliasRank(row.aliasText)
    row.matchesContext = rowMatchesPreferred(row)
  }
  suggestions.sort((a, b) => {
    const contextDiff = (b.matchesContext ? 1 : 0) - (a.matchesContext ? 1 : 0)
    return contextDiff || a.sortRank - b.sortRank || displayName(a).localeCompare(displayName(b), 'zh-CN') || a.applicableLabel.localeCompare(b.applicableLabel, 'zh-CN')
  })
  const size = Math.max(1, Math.min(100, Number(limit) || 50))
  const items = suggestions.slice(0, size).map(({ searchable, searchableFolded, aliasText, sortRank, fallbackDisplayName, matchesContext, ...row }) => {
    const localizedName = fallbackChinese && fallbackDisplayName ? fallbackDisplayName : row.displayName
    const displayPattern = fallbackChinese && fallbackDisplayName ? fallbackDisplayName : (row.displayPattern || '')
    return {
      ...row,
      displayName: localizedName,
      displayPattern,
      ...(preferredSet.size ? { matchesContext: Boolean(matchesContext) } : {})
    }
  })
  return { items, total: suggestions.length }
}

async function exists(target) {
  try { await access(target); return true } catch { return false }
}

/**
 * 流式对 dataset.json 原始字节执行无空白规范化 SHA-256 校验，
 * 与生成器中 `JSON.stringify({ ...dataset, manifest: { ...manifest, checksum: '' } })` 等价，
 * 避免对 70+ MB 对象树再次 JSON.stringify 造成的内存翻倍与主线程阻塞。
 */
export async function verifyDatasetFileChecksum(filePath, expectedChecksum) {
  if (!expectedChecksum || ['development', 'test'].includes(expectedChecksum)) return true
  if (typeof expectedChecksum !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedChecksum)) return false
  const normalizedExpected = expectedChecksum.toLowerCase()
  const hash = createHash('sha256')
  const needle = Buffer.from(`"checksum":"${expectedChecksum}"`, 'utf8')
  const replacement = Buffer.from('"checksum":""', 'utf8')
  const scratch = Buffer.allocUnsafe(1024 * 1024)
  let inString = false
  let escaped = false
  let pending = Buffer.alloc(0)
  let replaced = false
  let firstChunk = true

  for await (const chunk of createReadStream(filePath, { highWaterMark: scratch.length })) {
    let start = 0
    if (firstChunk) {
      firstChunk = false
      if (chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
        start = 3
      }
    }
    const target = chunk.length <= scratch.length ? scratch : Buffer.allocUnsafe(chunk.length)
    let written = 0
    for (let index = start; index < chunk.length; index += 1) {
      const byte = chunk[index]
      if (inString) {
        target[written] = byte
        written += 1
        if (escaped) escaped = false
        else if (byte === 0x5c) escaped = true
        else if (byte === 0x22) inString = false
      } else {
        if (byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09) continue
        if (byte === 0x22) inString = true
        target[written] = byte
        written += 1
      }
    }
    const part = target.subarray(0, written)
    if (replaced) {
      hash.update(part)
    } else {
      const combined = pending.length ? Buffer.concat([pending, part]) : part
      const matchIndex = combined.indexOf(needle)
      if (matchIndex >= 0) {
        hash.update(combined.subarray(0, matchIndex))
        hash.update(replacement)
        hash.update(combined.subarray(matchIndex + needle.length))
        pending = Buffer.alloc(0)
        replaced = true
      } else {
        const keep = Math.min(combined.length, needle.length - 1)
        if (combined.length > keep) hash.update(combined.subarray(0, combined.length - keep))
        pending = Buffer.from(combined.subarray(combined.length - keep))
      }
    }
  }
  if (pending.length) hash.update(pending)
  return replaced && hash.digest('hex') === normalizedExpected
}

export async function loadSharedCraftingDataset(root) {
  const resolvedRoot = path.resolve(root)
  const file = path.join(resolvedRoot, 'dataset.json')
  const fileStat = await stat(file)
  const signature = `${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}`
  const cached = sharedDatasetCache.get(file)
  if (cached && cached.signature === signature) {
    if (cached.dataset.manifest?.server === 'international' || cached.dataset.manifest?.locale === 'en') {
      if (!sharedInternationalItemStatPatterns) registerInternationalItemStatPatterns(cached.dataset)
    }
    return { root: resolvedRoot, dataset: cached.dataset }
  }
  const pendingKey = `${file}\u0000${signature}`
  const existingPending = sharedDatasetPending.get(pendingKey)
  if (existingPending) return existingPending
  const task = (async () => {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!(await verifyDatasetFileChecksum(file, raw.manifest?.checksum))) {
      throw new Error('数据快照 checksum 不匹配')
    }
    const dataset = normalizeCraftingDataset(raw)
    sharedDatasetCache.set(file, { signature, dataset })
    if (dataset.images && typeof dataset.images === 'object') {
      DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.set(resolvedRoot, dataset.images)
    }
    if (dataset.manifest?.server === 'international' || dataset.manifest?.locale === 'en') {
      registerInternationalItemStatPatterns(dataset)
    }
    return { root: resolvedRoot, dataset }
  })().finally(() => {
    if (sharedDatasetPending.get(pendingKey) === task) sharedDatasetPending.delete(pendingKey)
  })
  sharedDatasetPending.set(pendingKey, task)
  return task
}

async function loadDatasetRoot(root) {
  return loadSharedCraftingDataset(root)
}

function parsePatchVersion(patch) {
  const match = String(patch ?? '').trim().match(/^(\d+)\.(\d+)(?:\.(\d+))?/)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
}

function isPatchAtLeast(patch, minimum = '3.29.0') {
  const current = parsePatchVersion(patch)
  const floor = parsePatchVersion(minimum)
  if (!current || !floor) return false
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== floor[index]) return current[index] > floor[index]
  }
  return true
}

export class CraftingDataRepository {
  constructor({ builtinRoot, userDataRoot = null, server = getServer(), localizationRuntime = null } = {}) {
    this.server = server
    this.localizationRuntime = localizationRuntime
    this.builtinRoot = path.resolve(builtinRoot || (server.id === 'international' ? DEFAULT_INTERNATIONAL_BUILTIN_ROOT : DEFAULT_BUILTIN_ROOT))
    this.userDataRoot = userDataRoot ? path.resolve(userDataRoot) : null
    this.active = null
    this.lastError = null
  }

  async load(root) {
    const loaded = await loadDatasetRoot(root)
    const manifest = loaded.dataset.manifest
    if (manifest.locale !== this.server.language || (manifest.server && manifest.server !== this.server.id)) throw new Error('制作数据服务器或语言不匹配')
    if (this.server.id === 'international' && (manifest.server !== 'international' || !isPatchAtLeast(manifest.patch, '3.29.0'))) {
      throw new Error('国际服制作数据缺少有效版本基线（需 3.29.0 及以上）')
    }
    const active = activeSeason(this.server.id)
    if (active?.modules.crafting && (manifest.patch !== active.patch || manifest.league !== active.leagueId)) throw new Error('做装缓存版本与活动赛季不匹配')
    return loaded
  }

  async initialize() {
    const referencePreload = preloadCraftingReferenceData()
    const sharedImagePreload = path.resolve(this.builtinRoot) !== path.resolve(DEFAULT_BUILTIN_ROOT)
      ? loadSharedBuiltinImageIndexAsync(DEFAULT_BUILTIN_ROOT)
      : Promise.resolve(null)
    const localizationPreload = this.ensureLocalizationReady().catch(() => null)
    try {
      if (this.userDataRoot) {
        try {
          const pointer = JSON.parse(await readFile(path.join(this.userDataRoot, 'active.json'), 'utf8'))
          const candidate = path.resolve(this.userDataRoot, pointer.directory)
          if (!candidate.startsWith(`${this.userDataRoot}${path.sep}`)) throw new Error('活动数据目录越界')
          this.active = await this.load(candidate)
          return this.getStatus()
        } catch (error) {
          this.lastError = error.code === 'ENOENT' ? null : error.message
        }
      }
      this.active = await this.load(this.builtinRoot)
      return this.getStatus()
    } finally {
      await Promise.allSettled([referencePreload, sharedImagePreload, localizationPreload])
    }
  }

  ensureReady() {
    if (!this.active) throw new Error('做装数据尚未初始化')
    return this.active
  }

  getDataset() {
    return this.ensureReady().dataset
  }

  getDictionary() {
    return this.localizedDictionary || null
  }

  _readLocalizationRuntimeState() {
    const runtime = this.localizationRuntime
    if (this.server.id !== 'international' || !runtime) {
      return {
        active: false,
        revision: '',
        status: null,
        hasStatus: false,
        effectiveLanguage: 'en',
        supportsAsyncReady: false,
        isReady: false
      }
    }
    const status = typeof runtime.statusProvider === 'function'
      ? runtime.statusProvider()
      : (runtime.statusProvider || null)
    const hasStatus = Boolean(status && typeof status === 'object')
    const supportsAsyncReady = typeof runtime.ensureReadyAsync === 'function'
      && typeof runtime.revisionProvider === 'function'
    const revision = supportsAsyncReady
      ? String(runtime.revisionProvider() || '')
      : ''
    const isReady = supportsAsyncReady
      ? Boolean(revision && runtime.cachedRevision === revision && runtime.dictionary)
      : Boolean(runtime.dictionary)
    const effectiveLanguage = hasStatus
      ? resolveEffectiveGameLanguage({
          serverId: this.server.id,
          localizationStatus: status
        })
      : ((revision || isReady) ? 'zh-CN' : 'en')
    return {
      active: true,
      revision,
      status,
      hasStatus,
      effectiveLanguage,
      supportsAsyncReady,
      isReady
    }
  }

  _resolveReadyRuntimeDictionary({ triggerAsyncWarmup = true } = {}) {
    const runtime = this.localizationRuntime
    if (this.server.id !== 'international' || !runtime) return null
    const supportsAsyncReady = typeof runtime.ensureReadyAsync === 'function'
      && typeof runtime.revisionProvider === 'function'
    if (supportsAsyncReady) {
      const revision = String(runtime.revisionProvider() || '')
      if (!revision) return null
      if (runtime.cachedRevision === revision && runtime.dictionary) {
        return runtime.dictionary
      }
      const rawEntries = typeof runtime.entriesProvider === 'function'
        ? (runtime.entriesProvider() || [])
        : []
      // 大规模词库（>= 200 条，如正式 177k 词库）严禁在同步路径触发 createLocalizationDictionary，
      // 避免阻塞 Electron 主进程事件循环；改为触发后台时间片异步构建并由调用方优雅退化。
      if (Array.isArray(rawEntries) && rawEntries.length >= 200) {
        if (triggerAsyncWarmup) {
          void runtime.ensureReadyAsync().catch(() => null)
        }
        return null
      }
      const localized = runtime.current()
      return localized?.revision && runtime.dictionary ? runtime.dictionary : null
    }
    const localized = runtime.current()
    return localized?.revision && runtime.dictionary ? runtime.dictionary : null
  }

  async ensureLocalizationReady({ forClipboard = false } = {}) {
    if (this.server.id !== 'international' || !this.localizationRuntime) {
      return this.refreshLocalization()
    }
    const state = this._readLocalizationRuntimeState()
    // 纯英文国际服不因本地存在只读缓存而构建重型词典；仅剪贴板遇到中文文本（forClipboard=true）时按需异步构建。
    if (!forClipboard && state.effectiveLanguage === 'en') {
      this.localizedDictionary = null
      this.localizationEnabled = false
      this.localizationLocale = null
      return null
    }
    if (state.supportsAsyncReady && state.revision && !state.isReady) {
      await this.localizationRuntime.ensureReadyAsync()
    }
    return forClipboard ? this.getClipboardDictionary() : this.refreshLocalization()
  }

  getClipboardDictionary() {
    if (this.server.id !== 'international' || !this.localizationRuntime) return null
    return this._resolveReadyRuntimeDictionary({ triggerAsyncWarmup: true })
  }

  isLocalizationActive() {
    return Boolean(this.server.id === 'international' && this.localizationEnabled)
  }

  refreshLocalization() {
    if (this.server.id !== 'international' || !this.localizationRuntime) {
      this.localizedDictionary = null
      this.localizationEnabled = false
      this.localizationLocale = null
      return null
    }
    const state = this._readLocalizationRuntimeState()
    // 纯英文国际服保持模拟器纯英文展示与搜索，不主动拉取只读词库，也不因本地存在只读缓存而强切中文或同步建库。
    if (state.effectiveLanguage === 'en' && (state.hasStatus || state.supportsAsyncReady)) {
      this.localizedDictionary = null
      this.localizationEnabled = false
      this.localizationLocale = null
      return null
    }
    const dictionary = this._resolveReadyRuntimeDictionary({ triggerAsyncWarmup: true })
    const hasDictionary = Boolean(dictionary)
    const effectiveLanguage = state.hasStatus
      ? state.effectiveLanguage
      : ((hasDictionary || state.revision) ? 'zh-CN' : 'en')
    if (effectiveLanguage === 'en') {
      this.localizedDictionary = null
      this.localizationEnabled = false
      this.localizationLocale = null
      return null
    }
    if (!hasDictionary && !state.revision && typeof this.localizationRuntime.ensureDictionary === 'function') {
      void this.localizationRuntime.ensureDictionary().catch(() => null)
    }
    this.localizedDictionary = dictionary
    this.localizationEnabled = true
    this.localizationLocale = effectiveLanguage === 'zh-TW' ? 'tw' : 'cn'
    return this.localizedDictionary
  }

  _cachedLocalize(dictionary, text, locale = '') {
    const source = String(text ?? '')
    if (!dictionary || typeof dictionary.localize !== 'function' || !source || !HAS_LATIN_PATTERN.test(source)) {
      return source
    }
    const cache = getDictionaryHostCache(dictionary).localize
    const key = `${locale}\u0000${source}`
    if (cache.has(key)) return cache.get(key)
    const translated = locale ? dictionary.localize(source, { locale }) : dictionary.localize(source)
    const normalized = typeof translated === 'string' ? translated : source
    cache.set(key, normalized)
    return normalized
  }

  _cachedAliasesFor(dictionary, text) {
    const source = String(text ?? '')
    if (!dictionary || typeof dictionary.aliasesFor !== 'function' || !source || !HAS_LATIN_PATTERN.test(source)) {
      return EMPTY_ALIASES
    }
    const cache = getDictionaryHostCache(dictionary).aliases
    if (cache.has(source)) return cache.get(source)
    const aliases = dictionary.aliasesFor(source)
    const normalized = Array.isArray(aliases) ? aliases : EMPTY_ALIASES
    cache.set(source, normalized)
    return normalized
  }

  _warmDictionaryLocalizeSync(dictionary, texts, locale = '') {
    if (!dictionary || typeof dictionary.localize !== 'function' || !texts.length) return
    const cache = getDictionaryHostCache(dictionary).localize
    const missing = []
    for (const raw of texts) {
      const source = String(raw ?? '')
      if (!source || !HAS_LATIN_PATTERN.test(source)) continue
      const key = `${locale}\u0000${source}`
      if (!cache.has(key)) missing.push(source)
    }
    if (!missing.length) return
    const options = locale ? { locale } : undefined
    if (typeof dictionary.localizeBatch === 'function') {
      for (let offset = 0; offset < missing.length; offset += DICTIONARY_BATCH_CHUNK_SIZE) {
        const chunk = missing.slice(offset, offset + DICTIONARY_BATCH_CHUNK_SIZE)
        const results = options ? dictionary.localizeBatch(chunk, options) : dictionary.localizeBatch(chunk)
        for (let i = 0; i < chunk.length; i += 1) {
          const item = chunk[i]
          const translated = Array.isArray(results) && typeof results[i] === 'string' ? results[i] : item
          cache.set(`${locale}\u0000${item}`, translated)
        }
      }
      return
    }
    for (const item of missing) {
      const translated = options ? dictionary.localize(item, options) : dictionary.localize(item)
      cache.set(`${locale}\u0000${item}`, typeof translated === 'string' ? translated : item)
    }
  }

  async _warmDictionaryLocalizeAsync(dictionary, texts, locale = '') {
    if (!dictionary || typeof dictionary.localize !== 'function' || !texts.length) return
    const cache = getDictionaryHostCache(dictionary).localize
    const missing = []
    for (const raw of texts) {
      const source = String(raw ?? '')
      if (!source || !HAS_LATIN_PATTERN.test(source)) continue
      const key = `${locale}\u0000${source}`
      if (!cache.has(key)) missing.push(source)
    }
    if (!missing.length) return
    const options = locale ? { locale } : undefined
    if (typeof dictionary.localizeBatch === 'function') {
      for (let offset = 0; offset < missing.length; offset += DICTIONARY_BATCH_CHUNK_SIZE) {
        const chunk = missing.slice(offset, offset + DICTIONARY_BATCH_CHUNK_SIZE)
        const results = options ? dictionary.localizeBatch(chunk, options) : dictionary.localizeBatch(chunk)
        for (let i = 0; i < chunk.length; i += 1) {
          const item = chunk[i]
          const translated = Array.isArray(results) && typeof results[i] === 'string' ? results[i] : item
          cache.set(`${locale}\u0000${item}`, translated)
        }
        if (offset + DICTIONARY_BATCH_CHUNK_SIZE < missing.length) await yieldToEventLoop()
      }
      return
    }
    for (let offset = 0; offset < missing.length; offset += DICTIONARY_FALLBACK_CHUNK_SIZE) {
      const end = Math.min(missing.length, offset + DICTIONARY_FALLBACK_CHUNK_SIZE)
      for (let i = offset; i < end; i += 1) {
        const item = missing[i]
        const translated = options ? dictionary.localize(item, options) : dictionary.localize(item)
        cache.set(`${locale}\u0000${item}`, typeof translated === 'string' ? translated : item)
      }
      if (end < missing.length) await yieldToEventLoop()
    }
  }

  async _warmDictionaryAliasesAsync(dictionary, texts) {
    if (!dictionary || typeof dictionary.aliasesFor !== 'function' || !texts.length) return
    const cache = getDictionaryHostCache(dictionary).aliases
    const missing = []
    for (const raw of texts) {
      const source = String(raw ?? '')
      if (!source || !HAS_LATIN_PATTERN.test(source) || cache.has(source)) continue
      missing.push(source)
    }
    if (!missing.length) return
    if (typeof dictionary.aliasesForBatch === 'function') {
      for (let offset = 0; offset < missing.length; offset += DICTIONARY_BATCH_CHUNK_SIZE) {
        const chunk = missing.slice(offset, offset + DICTIONARY_BATCH_CHUNK_SIZE)
        const results = dictionary.aliasesForBatch(chunk)
        for (let i = 0; i < chunk.length; i += 1) {
          const aliases = Array.isArray(results) && Array.isArray(results[i]) ? results[i] : EMPTY_ALIASES
          cache.set(chunk[i], aliases)
        }
        if (offset + DICTIONARY_BATCH_CHUNK_SIZE < missing.length) await yieldToEventLoop()
      }
      return
    }
    for (let offset = 0; offset < missing.length; offset += DICTIONARY_FALLBACK_CHUNK_SIZE) {
      const end = Math.min(missing.length, offset + DICTIONARY_FALLBACK_CHUNK_SIZE)
      for (let i = offset; i < end; i += 1) {
        const item = missing[i]
        const aliases = dictionary.aliasesFor(item)
        cache.set(item, Array.isArray(aliases) ? aliases : EMPTY_ALIASES)
      }
      if (end < missing.length) await yieldToEventLoop()
    }
  }

  _warmDictionaryForDisplaySync(dictionary, values) {
    if (!dictionary) return
    const locale = this.localizationLocale || 'cn'
    const fragments = collectDisplayFragments(values)
    if (!fragments.length) return
    this._warmDictionaryLocalizeSync(dictionary, fragments, locale)
    let unresolved = fragments.filter((text) => !isTranslatedText(text, this._cachedLocalize(dictionary, text, locale)))
    if (locale === 'tw' && unresolved.length) {
      this._warmDictionaryLocalizeSync(dictionary, unresolved, 'cn')
      unresolved = unresolved.filter((text) => !isTranslatedText(text, this._cachedLocalize(dictionary, text, 'cn')))
    }
    if (unresolved.length) {
      this._warmDictionaryLocalizeSync(dictionary, unresolved, '')
    }
  }

  async _warmDictionaryProbeSetAsync(dictionary, texts, locale) {
    if (!texts.length) return []
    await this._warmDictionaryLocalizeAsync(dictionary, texts, locale)
    let unresolved = texts.filter((text) => !isTranslatedText(text, this._cachedLocalize(dictionary, text, locale)))
    if (locale === 'tw' && unresolved.length) {
      await this._warmDictionaryLocalizeAsync(dictionary, unresolved, 'cn')
      unresolved = unresolved.filter((text) => !isTranslatedText(text, this._cachedLocalize(dictionary, text, 'cn')))
    }
    if (unresolved.length) {
      await this._warmDictionaryLocalizeAsync(dictionary, unresolved, '')
      unresolved = unresolved.filter((text) => !isTranslatedText(text, this._cachedLocalize(dictionary, text, '')))
    }
    return unresolved
  }

  async _warmDictionaryForDisplayAsync(dictionary, values) {
    if (!dictionary) return
    const locale = this.localizationLocale || 'cn'
    const fragments = collectDisplayFragments(values)
    if (!fragments.length) return
    const unresolved = await this._warmDictionaryProbeSetAsync(dictionary, fragments, locale)
    if (!unresolved.length) return
    const rangeCandidates = []
    for (const text of unresolved) {
      const probe = buildRangeProbeCandidates(text)
      if (probe) rangeCandidates.push(probe)
    }
    if (!rangeCandidates.length) return
    const inRangeSet = [...new Set(rangeCandidates.map((entry) => entry.inRangeProbed))]
    await this._warmDictionaryProbeSetAsync(dictionary, inRangeSet, locale)
    const fallbackSet = []
    const fallbackSeen = new Set()
    for (const entry of rangeCandidates) {
      const localized = this._localizeWithDictionary(dictionary, entry.inRangeProbed)
      if (localized && localized !== entry.inRangeProbed) continue
      if (!fallbackSeen.has(entry.fallbackProbed)) {
        fallbackSeen.add(entry.fallbackProbed)
        fallbackSet.push(entry.fallbackProbed)
      }
    }
    if (fallbackSet.length) {
      await this._warmDictionaryProbeSetAsync(dictionary, fallbackSet, locale)
    }
  }

  _localizeWithDictionary(dictionary, text, { allowAnyLocaleFallback = true } = {}) {
    if (!dictionary || !text) return text
    const locale = this.localizationLocale || 'cn'
    let translated = this._cachedLocalize(dictionary, text, locale)
    if (isTranslatedText(text, translated)) {
      return locale === 'cn' ? simplifyChinese(translated) : translated
    }
    if (locale === 'tw') {
      translated = this._cachedLocalize(dictionary, text, 'cn')
      if (isTranslatedText(text, translated)) return translated
    }
    if (!allowAnyLocaleFallback) return text
    translated = this._cachedLocalize(dictionary, text, '')
    if (isTranslatedText(text, translated)) {
      return locale === 'cn' ? simplifyChinese(translated) : translated
    }
    return text
  }

  _localizeRangeWithDictionary(dictionary, text, options = {}) {
    const probe = buildRangeProbeCandidates(text)
    if (!probe) return text
    let localized = this._localizeWithDictionary(dictionary, probe.inRangeProbed, options)
    if (localized && localized !== probe.inRangeProbed) {
      for (const { token, full } of probe.inRangeTokens) {
        localized = localized.replace(token, full)
      }
      return localized
    }
    localized = this._localizeWithDictionary(dictionary, probe.fallbackProbed, options)
    if (localized && localized !== probe.fallbackProbed) {
      for (const { token, full } of probe.fallbackRanges) {
        localized = localized.replace(token, full)
      }
      return localized
    }
    return text
  }

  searchText(...values) {
    const dictionary = this.getDictionary()
    if (!dictionary) return values.join(' ').toLocaleLowerCase('zh-CN')
    return values.flatMap(value => localizationFragments(value)
      .flatMap(({ text }) => [text, ...this._cachedAliasesFor(dictionary, text)]))
      .join(' ').toLocaleLowerCase('zh-CN')
  }

  displayText(value, { allowFallback = false, eldritch = null } = {}) {
    if (!this.isLocalizationActive() || !value) return value
    const source = String(value)
    const locale = this.localizationLocale || 'cn'
    if (AFFIX_ALIAS_PATTERN.test(source)) {
      return locale === 'cn' ? simplifyChinese(source) : source
    }
    const dictionary = this.getDictionary()
    const result = []
    let nextLine = 0
    for (const { start, end, text } of localizationFragments(source)) {
      if (start !== nextLine) continue
      let translated = text
      if (dictionary) {
        // In simplified Chinese mode, prefer strict `cn` dictionary match before falling back to
        // canonical simplified Chinese affix tables (`translateAffixFallback`), so ambiguous multi-row
        // dictionary entries do not leak Traditional Chinese (`tw`) phrasing into CN UI.
        const allowAnyBeforeFallback = !(locale === 'cn' && allowFallback)
        translated = this._localizeWithDictionary(dictionary, text, { allowAnyLocaleFallback: allowAnyBeforeFallback })
        if (translated === text) {
          translated = this._localizeRangeWithDictionary(dictionary, text, { allowAnyLocaleFallback: allowAnyBeforeFallback })
        }
      }
      if (translated === text && allowFallback) {
        translated = translateAffixFallback(text, {
          eldritch,
          catalog: getCachedTradeCatalog(),
          allowLineSplit: end === start + 1
        })
      }
      if (translated === text && dictionary && locale === 'cn' && allowFallback) {
        translated = this._localizeWithDictionary(dictionary, text, { allowAnyLocaleFallback: true })
        if (translated === text) {
          translated = this._localizeRangeWithDictionary(dictionary, text, { allowAnyLocaleFallback: true })
        }
      }
      if (translated === text && end > start + 1) continue
      result.push(locale === 'cn' && AFFIX_ALIAS_PATTERN.test(translated) ? simplifyChinese(translated) : translated)
      nextLine = end
    }
    return result.join('\n')
  }

  displayTierName(tierName) {
    if (!this.isLocalizationActive() || !tierName) return tierName
    const source = String(tierName).trim()
    if (!source || AFFIX_ALIAS_PATTERN.test(source)) return source
    const match = source.match(/^(T\d+)\s+(.+)$/)
    if (match) {
      const [, prefix, rest] = match
      const localized = translateResourceName(rest, (value, opts) => this.displayText(value, opts))
      if (localized && localized !== rest && AFFIX_ALIAS_PATTERN.test(localized)) {
        return `${prefix} ${localized}`
      }
      const fallback = this.displayText(rest, { allowFallback: false })
      if (fallback && fallback !== rest && AFFIX_ALIAS_PATTERN.test(fallback)) {
        return `${prefix} ${fallback}`
      }
      return source
    }
    return this.displayText(source, { allowFallback: false }) || source
  }

  displayModifierName(modifier) {
    const fallbackName = typeof modifier === 'string' ? modifier : (modifier?.name || '')
    if (!this.isLocalizationActive() || !fallbackName) return fallbackName
    const source = typeof modifier === 'string' ? modifier : (modifier?.effectKey || modifier?.name || '')
    const translated = this.displayText(source, { allowFallback: true })
    return translated && AFFIX_ALIAS_PATTERN.test(translated) ? translated : fallbackName
  }

  displayFamilyName(family, entries = []) {
    const fallbackName = family?.name || ''
    if (!this.isLocalizationActive() || !fallbackName) return fallbackName
    const direct = this.displayText(fallbackName, { allowFallback: false })
    if (direct && direct !== fallbackName && AFFIX_ALIAS_PATTERN.test(direct)) return direct
    const sample = entries?.[0]?.effectKey || entries?.[0]?.tiers?.[0]?.text || entries?.[0]?.name || ''
    const pattern = effectPattern(sample)
    if (pattern) {
      const translated = this.displayText(pattern, { allowFallback: true })
      if (translated && translated !== pattern && AFFIX_ALIAS_PATTERN.test(translated)) {
        return translated.replace(/\r?\n/g, ' / ')
      }
    }
    return fallbackName
  }

  affixAliasText(...values) {
    if (this.server.id !== 'international' || this.getDictionary()) return []
    const aliases = internationalAffixAliases()
    if (!aliases.size) return []
    const result = []
    for (const value of values) {
      const text = String(value ?? '')
      if (!text.trim()) continue
      const keys = text.includes('\n') ? [text, ...text.split(/\r?\n/)] : [text]
      for (const keyText of keys) {
        const bucket = aliases.get(affixAliasKey(keyText))
        if (bucket) result.push(...bucket)
      }
    }
    return [...new Set(result)]
  }

  affixAliasesForTexts(texts = []) {
    if (this.server.id !== 'international') return []
    const aliases = internationalAffixAliases()
    if (!aliases.size) return []
    return texts.map((text) => {
      const values = [...(aliases.get(affixAliasKey(String(text))) ?? [])]
      return {
        text: String(text),
        aliases: values,
        displayText: values.find((value) => value.includes('#')) || values[0] || String(text)
      }
    })
  }

  getStatus() {
    const { root, dataset } = this.ensureReady()
    return {
      ...dataset.manifest,
      source: root === this.builtinRoot ? 'builtin' : 'updated',
      stale: dataset.manifest.league === 'current' || dataset.manifest.league === 'Fixture',
      warning: this.lastError,
      counts: {
        bases: dataset.bases.filter(isCraftableBase).length,
        modifiers: dataset.modifierFamilies.length,
        modifierEntries: dataset.modifiers.length,
        crafts: dataset.crafts.length,
        eldritchImplicitFamilies: dataset.eldritchImplicitFamilies.length,
        corruptedImplicitFamilies: (dataset.corruptedImplicitFamilies ?? []).length
      }
    }
  }

  listCategories() {
    const roots = new Map()
    this.getDataset().bases.filter(isCraftableBase).forEach((base) => {
      let level = roots
      base.categoryPath.forEach((segment, index) => {
        const isLeaf = index === base.categoryPath.length - 1
        const key = isLeaf ? `${segment}\u0000${base.modifierProfileId}` : segment
        const node = level.get(key) ?? { name: segment || ITEM_CLASS_LABELS[base.itemClass] || base.itemClass, count: 0, childrenMap: new Map() }
        node.count += 1
        if (isLeaf) node.itemClass = base.modifierProfileId
        level.set(key, node)
        level = node.childrenMap
      })
    })
    const serialize = (nodes) => [...nodes.values()].map((node) => ({
      name: node.name,
      count: node.count,
      ...(node.itemClass ? { itemClass: node.itemClass } : {}),
      ...(node.childrenMap.size ? { children: serialize(node.childrenMap) } : {})
    })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    return serialize(roots)
  }

  searchBases({ query = '', category = '', itemClass = '', page = 1, pageSize = 30 } = {}) {
    this.refreshLocalization()
    const needle = String(query).trim().toLocaleLowerCase('zh-CN')
    const size = Math.max(1, Math.min(100, Number(pageSize) || 30))
    const currentPage = Math.max(1, Number(page) || 1)
    const filtered = this.getDataset().bases.filter((base) => {
      return isCraftableBase(base) && (!category || base.categoryPath[0] === category) && (!itemClass || base.modifierProfileId === itemClass) && (!needle || this.searchText(base.name, base.displayName, base.sourceId).includes(needle))
    }).sort((a, b) => a.requiredLevel - b.requiredLevel || a.name.localeCompare(b.name, 'zh-CN'))
    const offset = (currentPage - 1) * size
    return { items: filtered.slice(offset, offset + size).map((base) => ({ ...base, displayName: this.displayText(base.name, { allowFallback: false }), canonicalName: base.name, imageUrl: `crafting-image://snapshot/${encodeURIComponent(base.imageId)}` })), total: filtered.length, page: currentPage, pageSize: size }
  }

  searchModifiers({ baseId, itemLevel = 100, variant = { kind: 'normal' }, query = '', affixType = '', page = 1, pageSize = 50 } = {}) {
    this.refreshLocalization()
    const base = findBaseById(this.getDataset(), baseId)
    if (!base) throw new Error('底材不存在')
    const validity = validateBaseVariant(base, variant)
    if (!validity.valid) return { items: [], total: 0, errors: validity.errors }
    const needle = String(query).trim().toLocaleLowerCase('zh-CN')
    const filtered = this.getDataset().modifierFamilies.map((family) => {
      const entries = family.entries.filter((modifier) => ['natural', 'crafted', 'fractured'].includes(modifier.source) && modifierMatchesBase(modifier, base, variant)).map((modifier) => ({
        ...modifier,
        tiers: modifier.tiers.map((tier) => {
          const craftedClassAllowed = craftedOptionMatchesBase(tier, base)
          const available = tier.requiredLevel <= itemLevel && (tier.weight > 0 || (modifier.source === 'crafted' && craftedClassAllowed))
          return { ...tier, available, unavailableReason: available ? '' : tier.requiredLevel > itemLevel ? `需要物品等级 ${tier.requiredLevel}` : '不参与天然生成' }
        })
      }))
      const searchable = this.searchText(family.name, ...entries.flatMap((entry) => [entry.name, ...entry.tiers.map((tier) => tier.text), ...entry.displayTags.map((tag) => tag.label)]))
      const totalWeight = entries.flatMap((entry) => entry.tiers).filter((tier) => tier.available).reduce((sum, tier) => sum + tier.weight, 0)
      const hasAvailable = entries.some((entry) => entry.tiers.some((tier) => tier.available))
      const displayTags = [...new Map(entries.flatMap((entry) => [
        ...(entry.displayTags ?? []),
        ...entry.tiers.flatMap((tier) => tier.displayTags ?? [])
      ]).map((tag) => [tag.id, tag])).values()]
      return { ...family, entries, displayTags, subitemCount: entries.reduce((sum, entry) => sum + entry.tiers.length, 0), totalWeight, hasAvailable, searchable }
    }).filter((family) => family.entries.length && (!affixType || family.affixType === affixType) && (!needle || family.searchable.includes(needle)))
      .map(({ searchable, ...family }) => family)
    const size = Math.max(1, Math.min(100, Number(pageSize) || 50))
    const currentPage = Math.max(1, Number(page) || 1)
    const offset = (currentPage - 1) * size
    return { items: filtered.slice(offset, offset + size), total: filtered.length, page: currentPage, pageSize: size, errors: [] }
  }

  _buildDedupSearchable(dictionary, rawTerms, aliasLookupTerms, extraTerms = [], { skipRangeFragments = false } = {}) {
    const tokens = new Set()
    const addToken = (value) => {
      const normalized = String(value ?? '').trim()
      if (normalized) tokens.add(normalized.toLocaleLowerCase('zh-CN'))
    }
    for (const term of rawTerms) {
      if (!term) continue
      const source = String(term)
      addToken(source)
      if (dictionary && source.includes('\n')) {
        for (const { text } of localizationFragments(source)) addToken(text)
      }
    }
    if (dictionary) {
      for (const term of aliasLookupTerms) {
        if (!term) continue
        const source = String(term)
        if (!HAS_LATIN_PATTERN.test(source)) continue
        for (const { text } of localizationFragments(source)) {
          if (!text) continue
          addToken(text)
          if (!HAS_LATIN_PATTERN.test(text)) continue
          if (skipRangeFragments && RANGE_FRAGMENT_PATTERN.test(text)) continue
          for (const alias of this._cachedAliasesFor(dictionary, text)) addToken(alias)
        }
      }
    }
    for (const extra of extraTerms) addToken(extra)
    return [...tokens].join(' ')
  }

  async _buildAffixSuggestionsRows(dataset, dictionary) {
    const profileLabels = new Map()
    dataset.bases.forEach((base) => {
      const label = base.categoryPath?.join(' / ') || ITEM_CLASS_LABELS[base.itemClass] || base.itemClass
      if (!profileLabels.has(base.modifierProfileId)) profileLabels.set(base.modifierProfileId, label)
    })
    Object.entries(PROFILE_LABELS).forEach(([profile, label]) => profileLabels.set(profile, label))

    const normalizeSuggestionTiers = (rawTiers, source) => {
      const list = Array.isArray(rawTiers) ? rawTiers : []
      // 过滤掉与可自然洗出阶混在一起的 weight=0 尊崇/旧版阶（例如势力尊崇 T0），
      // 避免把真实的 T1/T2/T3 全部顺延错位 +1。工艺台/精华/无权重测试数据不受影响。
      const hasRollableWeight = source !== 'crafted' && source !== 'essence'
        && list.some((tier) => Number(tier?.weight) > 0)
      const effective = hasRollableWeight
        ? list.filter((tier) => tier?.weight == null || Number(tier.weight) > 0)
        : list
      const deduped = [...new Map(effective.map((tier) => [Number(tier.tier), {
        tier: Number(tier.tier),
        name: tier.name,
        requiredLevel: Number(tier.requiredLevel) || 1,
        text: tier.text
      }])).values()].filter((tier) => tier.tier > 0).sort((a, b) => a.tier - b.tier)
      if (source === 'essence') return deduped
      return deduped.map((tier, index) => {
        const nextTier = index + 1
        const rawName = String(tier.name || '').trim()
        const normalizedName = rawName
          ? (/^T\d+\b/.test(rawName) ? rawName.replace(/^T\d+\b/, `T${nextTier}`) : rawName)
          : `T${nextTier}`
        return {
          ...tier,
          tier: nextTier,
          name: normalizedName
        }
      })
    }

    const mergedDrafts = new Map()
    const addDraft = (modifier, tiers, source, suffix = '') => {
      if (!tiers.length) return
      const pattern = effectPattern(modifier.effectKey || modifier.name || tiers[0]?.text)
      if (!pattern) return
      const sourceDomain = modifier.influences?.[0] || source
      const sourceLabel = AFFIX_SOURCE_LABELS[sourceDomain] || sourceDomain
      const applicableLabel = profileLabels.get(modifier.modifierProfileId)
        || modifier.itemClasses?.map((itemClass) => ITEM_CLASS_LABELS[itemClass] || itemClass).join(' / ')
        || modifier.modifierProfileId
      const normalizedTiers = normalizeSuggestionTiers(tiers, source)
      if (!normalizedTiers.length) return
      const tierSignature = normalizedTiers.map((tier) => `${tier.tier}:${tier.requiredLevel}:${effectPattern(tier.text)}`).join('|')
      const key = `${pattern}\u0000${modifier.affixType}\u0000${tierSignature}`
      let draft = mergedDrafts.get(key)
      if (!draft) {
        draft = {
          key,
          id: `${modifier.id}:${sourceDomain}${suffix}`,
          modifierId: modifier.id,
          effectPattern: pattern,
          firstTierText: normalizedTiers[0]?.text || tiers[0]?.text || pattern,
          affixType: modifier.affixType,
          source: sourceDomain,
          sourceLabels: new Set(),
          profileId: modifier.modifierProfileId,
          profileIds: new Set(),
          applicableLabels: new Set(),
          tiers: normalizedTiers,
          rawTerms: new Set(),
          aliasLookupTerms: new Set(),
          aliasFallbackTexts: new Set()
        }
        mergedDrafts.set(key, draft)
      }
      if (modifier.modifierProfileId) draft.profileIds.add(modifier.modifierProfileId)
      for (const label of String(sourceLabel || '').split(' / ')) {
        if (label) draft.sourceLabels.add(label)
      }
      for (const label of String(applicableLabel || '').split(' / ')) {
        if (label) draft.applicableLabels.add(label)
      }
      draft.rawTerms.add(pattern)
      if (modifier.name) draft.rawTerms.add(modifier.name)
      if (sourceLabel) draft.rawTerms.add(sourceLabel)
      if (applicableLabel) draft.rawTerms.add(applicableLabel)
      if (dictionary) {
        draft.aliasLookupTerms.add(pattern)
        if (modifier.name) draft.aliasLookupTerms.add(modifier.name)
        if (sourceLabel && HAS_LATIN_PATTERN.test(sourceLabel)) draft.aliasLookupTerms.add(sourceLabel)
        if (applicableLabel && HAS_LATIN_PATTERN.test(applicableLabel)) draft.aliasLookupTerms.add(applicableLabel)
      }
      for (const tier of normalizedTiers) {
        const tierName = tier.name ? String(tier.name) : ''
        const strippedTierName = tierName.replace(/^T\d+\s*/, '')
        if (tierName) draft.rawTerms.add(tierName)
        if (strippedTierName) draft.rawTerms.add(strippedTierName)
        if (tier.text) draft.rawTerms.add(tier.text)
        if (dictionary) {
          if (tierName && !SYNTHETIC_TIER_NAME_PATTERN.test(tierName)) draft.aliasLookupTerms.add(tierName)
          if (strippedTierName) draft.aliasLookupTerms.add(strippedTierName)
          if (tier.text) draft.aliasLookupTerms.add(tier.text)
        } else if (tier.text) {
          draft.aliasFallbackTexts.add(tier.text)
        }
      }
      for (const tag of modifier.displayTags ?? []) {
        if (!tag?.label) continue
        draft.rawTerms.add(tag.label)
        if (dictionary) draft.aliasLookupTerms.add(tag.label)
      }
    }

    const modifiers = dataset.modifiers ?? []
    for (let index = 0; index < modifiers.length; index += 1) {
      const modifier = modifiers[index]
      addDraft(modifier, modifier.tiers ?? [], modifier.source)
      if (modifier.craftedOptions?.length) addDraft(modifier, modifier.craftedOptions, 'crafted', ':crafted')
      if (index > 0 && index % 1500 === 0) await yieldToEventLoop()
    }

    const hasClusterJewel = dataset.bases.some((base) => /Cluster_Jewel$/i.test(base.modifierProfileId || ''))
      || modifiers.some((modifier) => /Cluster_Jewel$/i.test(modifier.modifierProfileId || ''))
    const notableEntries = hasClusterJewel ? clusterNotableCatalogEntries() : []
    const isInternational = this.server.id === 'international'

    if (dictionary) {
      const displayInputs = []
      const aliasLookupAll = new Set()
      for (const draft of mergedDrafts.values()) {
        displayInputs.push(draft.effectPattern)
        if (draft.firstTierText !== draft.effectPattern) displayInputs.push(draft.firstTierText)
        for (const term of draft.aliasLookupTerms) aliasLookupAll.add(term)
      }
      if (isInternational) {
        for (const notable of notableEntries) {
          displayInputs.push(notable.en)
          aliasLookupAll.add(notable.en)
        }
      }
      await this._warmDictionaryForDisplayAsync(dictionary, displayInputs)
      const aliasFragments = collectAliasFragments(aliasLookupAll, { skipRangeFragments: true })
      await this._warmDictionaryAliasesAsync(dictionary, aliasFragments)
    }

    const merged = new Map()
    let assembled = 0
    for (const draft of mergedDrafts.values()) {
      const pattern = draft.effectPattern
      const displayName = this.displayText(pattern)
      const patternAliases = this.affixAliasText(pattern)
      const fallbackDisplayName = patternAliases.find((alias) => alias.includes('#')) || patternAliases[0] || ''
      const aliasList = patternAliases.length
        ? patternAliases
        : (draft.aliasFallbackTexts.size ? this.affixAliasText(...draft.aliasFallbackTexts) : [])
      const aliasText = [...new Set(aliasList.map((entry) => String(entry).toLocaleLowerCase('zh-CN')))].join(' ')
      if (displayName) draft.rawTerms.add(displayName)
      const searchable = this._buildDedupSearchable(
        dictionary,
        draft.rawTerms,
        draft.aliasLookupTerms,
        aliasText ? [aliasText] : [],
        { skipRangeFragments: true }
      )
      merged.set(draft.key, {
        searchable,
        searchableFolded: searchable.replace(/的/g, ''),
        aliasText,
        displayPattern: dictionary ? displayName : '',
        fallbackDisplayName,
        id: draft.id,
        modifierId: draft.modifierId,
        displayName,
        effectPattern: pattern,
        canonicalPattern: canonicalAffixPattern(pattern),
        exampleText: this.displayText(draft.firstTierText),
        canonicalDisplayName: pattern,
        affixType: draft.affixType,
        source: draft.source,
        sourceLabel: [...draft.sourceLabels].join(' / '),
        profileId: draft.profileId,
        profileIds: [...draft.profileIds],
        applicableLabel: [...draft.applicableLabels].join(' / '),
        tiers: draft.tiers
      })
      assembled += 1
      if (assembled % AFFIX_BUILD_YIELD_EVERY === 0) await yieldToEventLoop()
    }

    if (notableEntries.length) {
      for (const notable of notableEntries) {
        const pattern = isInternational ? notable.en : notable.cn
        const localized = isInternational ? this.displayText(pattern) : notable.cn
        const displayName = isInternational && dictionary && !AFFIX_ALIAS_PATTERN.test(localized)
          ? notable.cn
          : localized
        const localizedAliases = notable.aliases.filter((alias) => AFFIX_ALIAS_PATTERN.test(alias))
        const patternAliases = isInternational && !dictionary ? localizedAliases : []
        const fallbackDisplayName = patternAliases.find((alias) => !alias.includes('【')) || patternAliases[0] || ''
        const aliasText = (isInternational ? localizedAliases : notable.aliases).join(' ').toLocaleLowerCase('zh-CN')
        const applicableLabel = '星团珠宝'
        const sourceLabel = AFFIX_SOURCE_LABELS.clusterNotable
        const rawTerms = [displayName, pattern, notable.cn, notable.en, sourceLabel, applicableLabel]
        const aliasLookupTerms = dictionary ? [pattern, notable.en] : []
        const searchable = this._buildDedupSearchable(
          dictionary,
          rawTerms,
          aliasLookupTerms,
          aliasText ? [aliasText] : [],
          { skipRangeFragments: true }
        )
        const tiers = notable.requiredLevel
          ? [{ tier: 1, name: '核心天赋', requiredLevel: notable.requiredLevel, text: displayName }]
          : []
        const tierSignature = tiers.map((tier) => `${tier.tier}:${tier.requiredLevel}:${effectPattern(tier.text)}`).join('|')
        const key = `${pattern}\u0000${notable.affixType}\u0000${tierSignature}`
        const row = {
          searchable,
          searchableFolded: searchable.replace(/的/g, ''),
          aliasText,
          displayPattern: dictionary ? displayName : '',
          fallbackDisplayName,
          id: `cluster-notable:${notable.id}`,
          modifierId: notable.id,
          displayName,
          effectPattern: pattern,
          canonicalPattern: notable.en,
          exampleText: displayName,
          canonicalDisplayName: pattern,
          affixType: notable.affixType,
          source: 'clusterNotable',
          sourceLabel,
          profileId: 'Cluster_Jewel',
          profileIds: ['Cluster_Jewel'],
          applicableLabel,
          tiers
        }
        const current = merged.get(key)
        if (!current) {
          merged.set(key, row)
        } else {
          const labels = new Set(`${current.applicableLabel} / ${row.applicableLabel}`.split(' / ').filter(Boolean))
          current.applicableLabel = [...labels].join(' / ')
          current.profileIds = [...new Set([...(current.profileIds ?? []), ...(row.profileIds ?? [])])]
          current.sourceLabel = [...new Set(`${current.sourceLabel} / ${row.sourceLabel}`.split(' / ').filter(Boolean))].join(' / ')
          current.searchable = `${current.searchable} ${row.searchable}`.trim()
          current.searchableFolded = current.searchable.replace(/的/g, '')
          current.aliasText = `${current.aliasText} ${row.aliasText}`.trim()
          current.displayPattern ||= row.displayPattern
          current.fallbackDisplayName ||= row.fallbackDisplayName
        }
      }
    }

    const rows = [...merged.values()]
    const variantCounts = new Map()
    for (const row of rows) {
      const groupKey = `${row.effectPattern}\u0000${row.affixType}\u0000${row.source}`
      variantCounts.set(groupKey, (variantCounts.get(groupKey) ?? 0) + 1)
    }
    for (const row of rows) {
      const groupKey = `${row.effectPattern}\u0000${row.affixType}\u0000${row.source}`
      row.variantCount = variantCounts.get(groupKey) ?? 1
    }
    return rows
  }

  async _getAffixSuggestionsRows() {
    await this.ensureLocalizationReady().catch(() => null)
    this.refreshLocalization()
    const dataset = this.getDataset()
    const dictionary = this.getDictionary()
    const locale = this.localizationLocale || null
    const localizationEnabled = Boolean(this.localizationEnabled)
    if (
      this.affixSuggestionsCache?.dataset === dataset
      && this.affixSuggestionsCache.dictionary === dictionary
      && this.affixSuggestionsCache.locale === locale
      && this.affixSuggestionsCache.localizationEnabled === localizationEnabled
    ) {
      return { rows: this.affixSuggestionsCache.rows, dictionary }
    }
    let pending = this.affixSuggestionsPending
    if (
      !pending
      || pending.dataset !== dataset
      || pending.dictionary !== dictionary
      || pending.locale !== locale
      || pending.localizationEnabled !== localizationEnabled
    ) {
      const entry = { dataset, dictionary, locale, localizationEnabled, promise: null }
      entry.promise = this._buildAffixSuggestionsRows(dataset, dictionary)
        .then((rows) => {
          this.affixSuggestionsCache = { dataset, dictionary, locale, localizationEnabled, rows }
          return rows
        })
        .finally(() => {
          if (this.affixSuggestionsPending === entry) this.affixSuggestionsPending = null
        })
      this.affixSuggestionsPending = entry
      pending = entry
    }
    const rows = await pending.promise
    return { rows, dictionary }
  }

  async searchAffixSuggestions({ query = '', limit = 50, preferredProfileIds = [] } = {}) {
    const { rows, dictionary } = await this._getAffixSuggestionsRows()
    const fallbackChinese = this.server.id === 'international' && !dictionary && AFFIX_ALIAS_PATTERN.test(String(query))
    return selectAffixSuggestions(rows, query, limit, { fallbackChinese, preferredProfileIds })
  }

  resolveCatalogAffixType(condition) {
    if (!condition || typeof condition !== 'object') return null
    if (condition.affixType === 'prefix' || condition.affixType === 'suffix') return condition.affixType
    if (condition.kind !== 'catalog') return null
    try {
      this.refreshLocalization()
      const dataset = this.getDataset()
      const dictionary = this.getDictionary()
      const locale = this.localizationLocale || null
      if (
        this.catalogAffixTypeCache?.dataset !== dataset
        || this.catalogAffixTypeCache?.dictionary !== dictionary
        || this.catalogAffixTypeCache?.locale !== locale
      ) {
        const index = new Map()
        const register = (rawPattern, affixType) => {
          const normalized = effectPattern(rawPattern)
          if (!normalized || (affixType !== 'prefix' && affixType !== 'suffix')) return
          let set = index.get(normalized)
          if (!set) {
            set = new Set()
            index.set(normalized, set)
          }
          set.add(affixType)
        }
        const uniquePatterns = new Set()
        const entries = []
        for (const modifier of dataset.modifiers ?? []) {
          const affixType = modifier?.affixType
          if (affixType !== 'prefix' && affixType !== 'suffix') continue
          const pattern = effectPattern(modifier.effectKey || modifier.name || modifier.tiers?.[0]?.text || '')
          if (!pattern) continue
          entries.push([pattern, affixType])
          if (dictionary && HAS_LATIN_PATTERN.test(pattern) && !AFFIX_ALIAS_PATTERN.test(pattern)) {
            uniquePatterns.add(pattern)
          }
        }
        if (dictionary && uniquePatterns.size) {
          this._warmDictionaryForDisplaySync(dictionary, [...uniquePatterns])
        }
        for (const [pattern, affixType] of entries) {
          register(pattern, affixType)
          const canonical = canonicalAffixPattern(pattern)
          if (canonical) register(canonical, affixType)
          const displayed = this.displayText(pattern)
          if (displayed && displayed !== pattern) register(displayed, affixType)
        }
        for (const notable of clusterNotableCatalogEntries()) {
          if (!notable.affixType) continue
          register(notable.cn, notable.affixType)
          register(notable.en, notable.affixType)
        }
        this.catalogAffixTypeCache = { dataset, dictionary, locale, index }
      }
      const types = new Set()
      for (const candidate of expandAffixPatternsForMatching(condition)) {
        const normalized = effectPattern(candidate)
        const found = this.catalogAffixTypeCache.index.get(normalized)
        if (found) found.forEach((entry) => types.add(entry))
      }
      return types.size === 1 ? [...types][0] : null
    } catch {
      return null
    }
  }

  async _buildEldritchSuggestionsRows(dataset, dictionary, selectedSource, selectedTier) {
    const candidates = []
    for (const family of dataset.eldritchImplicitFamilies ?? []) {
      if (family.source !== selectedSource) continue
      const tierEntry = family.tiers.find((entry) => entry.tier === selectedTier)
      if (!tierEntry) continue
      const itemClasses = family.itemClasses.filter((itemClass) => Number(tierEntry.weights?.[itemClass]) > 0)
      if (!itemClasses.length) continue
      const pattern = effectPattern(family.effectKey || tierEntry.text)
      candidates.push({ family, tierEntry, itemClasses, pattern })
    }

    if (dictionary && candidates.length) {
      const displayInputs = []
      const aliasLookupAll = new Set()
      for (const entry of candidates) {
        displayInputs.push(entry.pattern)
        if (entry.tierEntry.text && entry.tierEntry.text !== entry.pattern) {
          displayInputs.push(entry.tierEntry.text)
        }
        for (const t of (entry.family.tiers || [])) {
          if (t?.text && t.text !== entry.pattern && t.text !== entry.tierEntry.text) {
            displayInputs.push(t.text)
          }
        }
        aliasLookupAll.add(entry.pattern)
        if (entry.tierEntry.text) aliasLookupAll.add(entry.tierEntry.text)
      }
      await this._warmDictionaryForDisplayAsync(dictionary, displayInputs)
      const aliasFragments = collectAliasFragments(aliasLookupAll, { skipRangeFragments: true })
      await this._warmDictionaryAliasesAsync(dictionary, aliasFragments)
    }

    const localizedActive = this.isLocalizationActive()
    const rows = []
    for (let index = 0; index < candidates.length; index += 1) {
      const { family, tierEntry, itemClasses, pattern } = candidates[index]
      const eldritchHint = { familyId: family.id, source: selectedSource }
      const translatedName = this.displayText(pattern, { allowFallback: true, eldritch: eldritchHint })
        || String(family.name || pattern.replaceAll('#', '')).replace(/\s+/g, ' ').trim()
      const fallbackName = localizedActive ? '' : this.affixAliasText(pattern).find((alias) => alias.includes('#')) || ''
      const displayName = fallbackName || translatedName
      const displayPattern = localizedActive ? translatedName : fallbackName
      const applicableLabel = itemClasses.map((itemClass) => ITEM_CLASS_LABELS[itemClass] || itemClass).join(' / ')
      const searchable = this._buildDedupSearchable(
        dictionary,
        [displayName, pattern, tierEntry.text, applicableLabel],
        dictionary ? [displayName, pattern, tierEntry.text, applicableLabel] : [],
        [],
        { skipRangeFragments: true }
      )
      const pair = findEldritchPair({ familyId: family.id, source: selectedSource, effectPattern: pattern })
      const tiers = (family.tiers || []).map((t) => ({
        tier: Number(t.tier) || 1,
        tierId: String(t.id || `${selectedSource}:${family.id}:t${t.tier}`),
        text: this.displayText(t.text, { allowFallback: true, eldritch: eldritchHint }) || t.text
      }))
      rows.push({
        searchable,
        itemClasses,
        item: {
          familyId: family.id,
          ...(pair ? { canonicalKey: pair.canonicalKey } : {}),
          displayName,
          displayPattern,
          effectPattern: pattern,
          tierId: String(tierEntry.id || `${selectedSource}:${family.id}:t${selectedTier}`),
          exampleText: this.displayText(tierEntry.text, { allowFallback: true, eldritch: eldritchHint }),
          applicableLabel,
          itemClasses,
          source: selectedSource,
          tier: selectedTier,
          tiers
        }
      })
      if (index > 0 && index % AFFIX_BUILD_YIELD_EVERY === 0) await yieldToEventLoop()
    }
    rows.sort((a, b) => a.item.displayName.localeCompare(b.item.displayName, 'zh-CN') || a.item.applicableLabel.localeCompare(b.item.applicableLabel, 'zh-CN'))
    return rows
  }

  async searchEldritchImplicitSuggestions({ query = '', source = 'exarch', tier = 1, itemClass = '', limit = 50 } = {}) {
    await this.ensureLocalizationReady().catch(() => null)
    this.refreshLocalization()
    const dataset = this.getDataset()
    const dictionary = this.getDictionary()
    const locale = this.localizationLocale || null
    const localizationEnabled = Boolean(this.localizationEnabled)
    const selectedSource = source === 'eater' ? 'eater' : 'exarch'
    const selectedTier = Math.max(1, Math.min(6, Math.trunc(Number(tier)) || 1))
    const bucketKey = `${selectedSource}:${selectedTier}`

    if (
      !this.eldritchSuggestionsCache
      || this.eldritchSuggestionsCache.dataset !== dataset
      || this.eldritchSuggestionsCache.dictionary !== dictionary
      || this.eldritchSuggestionsCache.locale !== locale
      || this.eldritchSuggestionsCache.localizationEnabled !== localizationEnabled
    ) {
      this.eldritchSuggestionsCache = {
        dataset,
        dictionary,
        locale,
        localizationEnabled,
        buckets: new Map(),
        pending: new Map()
      }
    }

    const cacheState = this.eldritchSuggestionsCache
    let rows = cacheState.buckets.get(bucketKey)
    if (!rows) {
      let pending = cacheState.pending.get(bucketKey)
      if (!pending) {
        pending = this._buildEldritchSuggestionsRows(dataset, dictionary, selectedSource, selectedTier)
          .then((built) => {
            cacheState.buckets.set(bucketKey, built)
            return built
          })
          .finally(() => {
            if (cacheState.pending.get(bucketKey) === pending) cacheState.pending.delete(bucketKey)
          })
        cacheState.pending.set(bucketKey, pending)
      }
      rows = await pending
    }

    const classFilter = String(itemClass || '').trim()
    const scopedRows = classFilter
      ? rows.filter((entry) => Array.isArray(entry.itemClasses) && entry.itemClasses.includes(classFilter))
      : rows
    const needle = String(query).trim().toLocaleLowerCase('zh-CN')
    const matched = needle ? scopedRows.filter((entry) => entry.searchable.includes(needle)) : scopedRows
    const size = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 50))
    return { items: matched.slice(0, size).map((entry) => entry.item), total: matched.length }
  }

  resolveCrossServerConditions({ affixConditions = [], eldritchTargets = [] } = {}) {
    this.refreshLocalization()
    const targetLanguage = this.server.language
    const dictionary = this.getDictionary()
    const resolvedAffixConditions = (Array.isArray(affixConditions) ? affixConditions : []).map((condition) => {
      if (!condition || typeof condition !== 'object' || condition.kind !== 'catalog') return condition
      const sourcePattern = condition.canonicalPattern || condition.effectPattern || ''
      const canonical = canonicalAffixPattern(sourcePattern) || condition.canonicalPattern || ''
      const translatedPattern = translateAffixPattern(sourcePattern, targetLanguage)
      if (!translatedPattern) return condition
      let displayPattern = translatedPattern
      if (targetLanguage === 'en') {
        const existingPattern = String(condition.effectPattern || '').trim()
        const localizedByDictionary = dictionary ? this.displayText(translatedPattern) : ''
        if (localizedByDictionary && AFFIX_ALIAS_PATTERN.test(localizedByDictionary)) {
          displayPattern = localizedByDictionary
        } else if (AFFIX_ALIAS_PATTERN.test(existingPattern)) {
          displayPattern = existingPattern
        } else if (dictionary) {
          const fallbackZh = translateAffixPattern(translatedPattern, 'zh-CN')
          if (fallbackZh && AFFIX_ALIAS_PATTERN.test(fallbackZh)) displayPattern = fallbackZh
        }
      }
      const resolvedAffixType = condition.affixType === 'prefix' || condition.affixType === 'suffix'
        ? condition.affixType
        : this.resolveCatalogAffixType(condition)
      return {
        ...condition,
        ...(canonical ? { canonicalPattern: canonical } : {}),
        ...(resolvedAffixType ? { affixType: resolvedAffixType } : {}),
        effectPattern: displayPattern,
        keyword: displayPattern,
        displayName: displayPattern
      }
    })
    const resolvedEldritchTargets = (Array.isArray(eldritchTargets) ? eldritchTargets : []).map((target) => {
      if (!target || typeof target !== 'object') return target
      return translateEldritchTarget(
        target,
        targetLanguage,
        targetLanguage === 'en' && dictionary ? (pattern) => this.displayText(pattern) : null
      )
    })
    return { affixConditions: resolvedAffixConditions, eldritchTargets: resolvedEldritchTargets }
  }

  async resolveCrossServerConditionsWithVariants({ affixConditions = [], eldritchTargets = [] } = {}) {
    await this.ensureLocalizationReady().catch(() => null)
    const resolved = this.resolveCrossServerConditions({ affixConditions, eldritchTargets })
    const hasCatalog = resolved.affixConditions.some((condition) => condition?.kind === 'catalog' && condition?.effectPattern)
    if (!hasCatalog) {
      return { ...resolved, affixTierVariants: resolved.affixConditions.map(() => []) }
    }
    let rows = []
    try {
      const loaded = await this._getAffixSuggestionsRows()
      rows = loaded.rows || []
    } catch {
      return { ...resolved, affixTierVariants: resolved.affixConditions.map(() => []) }
    }

    const byPattern = new Map()
    const registerRow = (rawPattern, row) => {
      const key = effectPattern(rawPattern)
      if (!key) return
      let bucket = byPattern.get(key)
      if (!bucket) {
        bucket = []
        byPattern.set(key, bucket)
      }
      if (!bucket.includes(row)) bucket.push(row)
    }
    for (const row of rows) {
      registerRow(row.effectPattern, row)
      if (row.displayPattern) registerRow(row.displayPattern, row)
      if (row.canonicalPattern) registerRow(row.canonicalPattern, row)
      if (row.displayName) registerRow(row.displayName, row)
    }

    const toVariant = (row) => ({
      id: row.id,
      modifierId: row.modifierId,
      profileId: row.profileId,
      profileIds: Array.isArray(row.profileIds) && row.profileIds.length
        ? [...row.profileIds]
        : (row.profileId ? [row.profileId] : []),
      applicableLabel: row.applicableLabel,
      source: row.source,
      sourceLabel: row.sourceLabel,
      tiers: (row.tiers || []).map((tier) => ({ ...tier }))
    })

    const tierSig = (tiers) => (Array.isArray(tiers) ? tiers : [])
      .map((tier) => `${Number(tier?.tier) || 0}:${Number(tier?.requiredLevel) || 0}:${String(tier?.text || '').trim()}`)
      .join('|')

    const affixTierVariants = []
    const hydratedConditions = resolved.affixConditions.map((condition) => {
      if (!condition || typeof condition !== 'object' || condition.kind !== 'catalog' || condition.source === 'clusterNotable') {
        affixTierVariants.push([])
        return condition
      }
      const lookupKeys = [
        condition.effectPattern,
        condition.canonicalPattern,
        condition.displayName
      ].map(effectPattern).filter(Boolean)
      const matchedRowsSet = new Set()
      for (const key of lookupKeys) {
        for (const row of byPattern.get(key) || []) matchedRowsSet.add(row)
      }
      let candidates = [...matchedRowsSet].filter((row) => row.source !== 'clusterNotable')
      if (condition.affixType) {
        const sameType = candidates.filter((row) => row.affixType === condition.affixType)
        if (sameType.length) candidates = sameType
      }
      if (condition.source) {
        const sameSource = candidates.filter((row) => row.source === condition.source)
        if (sameSource.length) candidates = sameSource
      }
      const variants = candidates.map(toVariant)
      affixTierVariants.push(variants)
      if (!variants.length) return condition

      const conditionProfiles = new Set(expandProfileScope(condition.profileIds, condition.profileId))
      let matchedVariant = null
      if (conditionProfiles.size) {
        matchedVariant = variants.find((variant) => expandProfileScope(variant.profileIds, variant.profileId).some((id) => conditionProfiles.has(id))) || null
      }
      if (!matchedVariant && condition.applicableLabel) {
        matchedVariant = variants.find((variant) => variant.applicableLabel === condition.applicableLabel) || null
      }
      if (!matchedVariant && Array.isArray(condition.tiers) && condition.tiers.length) {
        const currentSig = tierSig(condition.tiers)
        matchedVariant = variants.find((variant) => tierSig(variant.tiers) === currentSig) || null
      }
      if (!matchedVariant && variants.length === 1) {
        matchedVariant = variants[0]
      }
      if (!matchedVariant) return condition

      const currentTiers = Array.isArray(condition.tiers) ? condition.tiers : []
      const shouldRefreshTiers = !currentTiers.length || tierSig(currentTiers) !== tierSig(matchedVariant.tiers)
      const nextTiers = shouldRefreshTiers ? matchedVariant.tiers : currentTiers
      const nextMinTier = shouldRefreshTiers
        ? remapAffixMinTierForTiers(currentTiers, condition.minTier, nextTiers)
        : condition.minTier

      return {
        ...condition,
        profileId: condition.profileId || matchedVariant.profileId,
        profileIds: matchedVariant.profileIds,
        applicableLabel: condition.applicableLabel || matchedVariant.applicableLabel,
        tiers: nextTiers,
        minTier: nextMinTier
      }
    })

    return {
      ...resolved,
      affixConditions: hydratedConditions,
      affixTierVariants
    }
  }

  searchModifierCatalog({ baseId, itemLevel = 100, query = '' } = {}) {
    this.refreshLocalization()
    const dataset = this.getDataset()
    const base = findBaseById(dataset, baseId)
    if (!base) throw new Error('底材不存在')
    const needle = String(query).trim().toLocaleLowerCase('zh-CN')
    const influenceIds = new Set(MANUAL_SOURCE_GROUPS.slice(1, 7).map((entry) => entry.id))
    const sourceDomain = (modifier) => modifier.influences?.[0] || (modifier.source === 'natural' ? 'base' : modifier.source)
    const variantFor = (domain) => influenceIds.has(domain)
      ? { kind: 'influenced', influences: [domain], fracturedTierId: null, implicits: [] }
      : { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
    const localizedActive = this.isLocalizationActive()
    const familyRows = []
    dataset.modifierFamilies.forEach((family) => {
      const byDomain = new Map()
      family.entries.forEach((modifier) => {
        const domain = sourceDomain(modifier)
        if (modifierMatchesBase(modifier, base, variantFor(domain))) {
          const tiers = modifier.tiers.map((tier) => {
            const essenceAvailable = domain === 'essence' && tier.sourceItem && itemLevel >= tier.sourceItem.minimumItemLevel
            const available = domain === 'essence' ? Boolean(essenceAvailable) : tier.requiredLevel <= itemLevel && tier.weight > 0
            const unavailableReason = available ? '' : domain === 'essence'
              ? !tier.sourceItem ? '精华来源无法识别' : `该精华要求装备物品等级至少为 ${tier.sourceItem.minimumItemLevel}`
              : tier.requiredLevel > itemLevel ? `需要物品等级 ${tier.requiredLevel}` : '不参与该来源的随机生成'
            const localizedText = this.displayText(tier.text, { allowFallback: true }) || tier.text
            const localizedName = this.displayTierName(tier.name) || tier.name
            const localizedModName = this.displayModifierName(modifier) || modifier.name
            return {
              ...tier,
              displayTags: localizedActive ? translateDisplayTags(tier.displayTags) : tier.displayTags,
              displayText: localizedText,
              displayName: localizedName,
              modifierId: modifier.id,
              goalId: modifier.goalId,
              modifierName: modifier.name,
              modifierDisplayName: localizedModName,
              affixType: modifier.affixType,
              sourceDomain: domain,
              available,
              unavailableReason
            }
          })
          const entries = byDomain.get(domain) ?? []
          entries.push({
            ...modifier,
            displayTags: localizedActive ? translateDisplayTags(modifier.displayTags) : modifier.displayTags,
            displayName: this.displayModifierName(modifier) || modifier.name,
            sourceDomain: domain,
            tiers
          })
          byDomain.set(domain, entries)
        }
        if (modifier.craftedOptions?.length) {
          const matchingOptions = modifier.craftedOptions.filter((tier) => craftedOptionMatchesBase(tier, base))
          if (matchingOptions.length) {
            const tiers = matchingOptions.map((tier) => {
              const available = tier.requiredLevel <= itemLevel
              const localizedText = this.displayText(tier.text, { allowFallback: true }) || tier.text
              const localizedName = this.displayTierName(tier.name) || tier.name
              const localizedModName = this.displayModifierName(modifier) || modifier.name
              return {
                ...tier,
                displayTags: localizedActive ? translateDisplayTags(tier.displayTags) : tier.displayTags,
                displayText: localizedText,
                displayName: localizedName,
                modifierId: modifier.id,
                modifierProfileId: modifier.modifierProfileId || '',
                goalId: modifier.goalId,
                modifierName: modifier.name,
                modifierDisplayName: localizedModName,
                affixType: modifier.affixType,
                sourceDomain: 'crafted',
                available,
                unavailableReason: available ? '' : `需要物品等级 ${tier.requiredLevel}`
              }
            })
            const entries = byDomain.get('crafted') ?? []
            entries.push({
              ...modifier,
              displayTags: localizedActive ? translateDisplayTags(modifier.displayTags) : modifier.displayTags,
              displayName: this.displayModifierName(modifier) || modifier.name,
              source: 'crafted',
              sourceDomain: 'crafted',
              tiers
            })
            byDomain.set('crafted', entries)
          }
        }
      })
      byDomain.forEach((entries, domain) => {
        const displayName = this.displayFamilyName(family, entries) || family.name
        const aliasTerms = needle && AFFIX_ALIAS_PATTERN.test(needle)
          ? this.affixAliasText(family.name, ...entries.flatMap((entry) => [entry.name, ...entry.tiers.map((tier) => tier.text)]))
          : []
        const searchable = [
          this.searchText(
            family.name,
            displayName,
            effectPattern(family.name),
            ...entries.flatMap((entry) => [
              entry.name,
              entry.displayName,
              effectPattern(entry.name),
              ...entry.tiers.flatMap((tier) => [tier.name, tier.displayName, tier.text, tier.displayText, effectPattern(tier.text)])
            ])
          ),
          ...aliasTerms
        ].join(' ').toLocaleLowerCase('zh-CN')
        const tiers = entries.flatMap((entry) => entry.tiers)
        const rawDisplayTags = [...new Map(entries.flatMap((entry) => [...(entry.displayTags ?? []), ...entry.tiers.flatMap((tier) => tier.displayTags ?? [])]).map((tag) => [tag.id, tag])).values()]
        const displayTags = localizedActive ? translateDisplayTags(rawDisplayTags) : rawDisplayTags
        familyRows.push({
          id: `${family.id}:${domain}`, familyId: family.id, name: family.name, displayName, groupId: family.groupId,
          affixType: family.affixType, sourceDomain: domain, entries, tiers, displayTags,
          subitemCount: tiers.length,
          availableCount: tiers.filter((tier) => tier.available).length,
          totalWeight: tiers.reduce((sum, tier) => sum + Number(tier.weight || 0), 0),
          searchable
        })
      })
    })
    const poolTotals = new Map()
    for (const family of familyRows) {
      const poolKey = `${family.sourceDomain}:${family.affixType}`
      poolTotals.set(poolKey, (poolTotals.get(poolKey) ?? 0) + family.totalWeight)
    }
    for (const family of familyRows) {
      const globalTotalWeight = poolTotals.get(`${family.sourceDomain}:${family.affixType}`) ?? 0
      family.globalTotalWeight = globalTotalWeight
      family.probability = globalTotalWeight > 0 ? family.totalWeight / globalTotalWeight : 0
      family.tiers = family.tiers.map((tier) => ({
        ...tier,
        probability: globalTotalWeight > 0 ? Number(tier.weight || 0) / globalTotalWeight : 0
      }))
      const tierById = new Map(family.tiers.map((tier) => [tier.id, tier]))
      family.entries = family.entries.map((entry) => ({
        ...entry,
        tiers: entry.tiers.map((tier) => tierById.get(tier.id) ?? tier)
      }))
    }
    // Deduplicate cross-profile crafted families (e.g. Gloves matching 37 identical profile copies),
    // preferring modifiers whose modifierProfileId matches the selected base.
    const craftedBestBySig = new Map()
    const profileRank = (fam) => {
      const profiles = new Set((fam.entries || []).map((e) => e.modifierProfileId || ''))
      if (base.modifierProfileId && profiles.has(base.modifierProfileId)) return 0
      if (profiles.has('default')) return 1
      return 2
    }
    const dedupedFamilyRows = []
    for (const family of familyRows) {
      if (family.sourceDomain !== 'crafted') {
        dedupedFamilyRows.push(family)
        continue
      }
      const effectSig = [...new Set(family.tiers.map((t) => effectPattern(t.text || t.displayText || '')))].sort().join('|')
      const sig = `${family.affixType}|${family.groupId || ''}|${effectSig}`
      const rank = profileRank(family)
      const prev = craftedBestBySig.get(sig)
      if (!prev || rank < prev.rank || (rank === prev.rank && family.availableCount > prev.family.availableCount)) {
        craftedBestBySig.set(sig, { rank, family })
      }
    }
    for (const { family } of craftedBestBySig.values()) {
      dedupedFamilyRows.push(family)
    }

    const visibleFamilyRows = dedupedFamilyRows.filter((family) => !needle || family.searchable.includes(needle))
      .map(({ searchable, ...family }) => family)
    const groups = MANUAL_SOURCE_GROUPS.map((source) => {
      const families = visibleFamilyRows.filter((family) => family.sourceDomain === source.id)
      return {
        ...source,
        covered: families.length > 0,
        coverageMessage: families.length ? '' : '当前数据快照未覆盖此来源',
        prefix: families.filter((family) => family.affixType === 'prefix'),
        suffix: families.filter((family) => family.affixType === 'suffix')
      }
    })
    return {
      baseProfileId: base.modifierProfileId || '',
      groups,
      sourceCoverage: Object.fromEntries(groups.map((group) => [group.id, group.covered])),
      totalFamilies: visibleFamilyRows.length
    }
  }

  resolveImage(imageId) {
    const { root, dataset } = this.ensureReady()
    const direct = resolveSafeImagePath(root, dataset.images?.[imageId])
    if (direct) return direct
    // 国际服离线做装包仅含 placeholder，回退复用国服内置离线底材图片资产（同源底材图片跨服一致）
    if (imageId && imageId !== 'placeholder' && path.resolve(root) !== path.resolve(DEFAULT_BUILTIN_ROOT)) {
      const sharedImages = getCachedSharedBuiltinImageIndex(DEFAULT_BUILTIN_ROOT)
      return resolveSafeImagePath(DEFAULT_BUILTIN_ROOT, sharedImages?.[imageId])
    }
    return null
  }

  async activateStaged(stagingRoot) {
    if (!this.userDataRoot) throw new Error('未配置用户数据目录')
    const loaded = await this.load(stagingRoot)
    await mkdir(this.userDataRoot, { recursive: true })
    const versionName = `version-${Date.now()}`
    const destination = path.join(this.userDataRoot, versionName)
    await rename(stagingRoot, destination)
    const previousDirectory = this.active?.root.startsWith(`${this.userDataRoot}${path.sep}`) ? path.basename(this.active.root) : null
    const pointer = { directory: versionName, previousDirectory, activatedAt: new Date().toISOString() }
    const temporaryPointer = path.join(this.userDataRoot, 'active.next.json')
    await writeFile(temporaryPointer, JSON.stringify(pointer, null, 2))
    await rename(temporaryPointer, path.join(this.userDataRoot, 'active.json'))
    this.active = { root: destination, dataset: loaded.dataset }
    this.lastError = null
    return this.getStatus()
  }

  async imageInfo(imageId) {
    let file = this.resolveImage(imageId)
    if (!file && imageId && imageId !== 'placeholder') {
      const { root } = this.ensureReady()
      const defaultKey = path.resolve(DEFAULT_BUILTIN_ROOT)
      if (path.resolve(root) !== defaultKey && !DEFAULT_BUILTIN_IMAGE_INDEX_CACHE.has(defaultKey)) {
        await loadSharedBuiltinImageIndexAsync(DEFAULT_BUILTIN_ROOT)
        file = this.resolveImage(imageId)
      }
    }
    if (!file || !(await exists(file))) return null
    return { file, size: (await stat(file)).size }
  }
}
