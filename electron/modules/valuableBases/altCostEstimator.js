import { seasonAsset } from '../season.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_BUILTIN_ROOT,
  DEFAULT_INTERNATIONAL_BUILTIN_ROOT,
  getLoadedCraftingDataset
} from '../crafting/dataRepository.js'
import { getCachedTradeCatalog } from '../priceCheck/catalog.js'
import { eligibleModifierTiers } from '../crafting/craftState.js'
import { findBaseById, findBaseByName } from '../crafting/datasetIndex.js'
import { canonicalAffixPattern } from '../crafting/crossServerMap.js'
import { translateAffixFallback } from '../crafting/manualLocalization.js'
import { EXTRA_BASE_TRANSLATIONS, getValuableBaseMapper, getValuableBaseMapperAsync } from './baseMapper.js'
import { runValuableBasesAssetWorker } from './assetWorkerClient.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const CN_DATASET_FILE = path.join(DEFAULT_BUILTIN_ROOT, 'dataset.json')
const EN_DATASET_FILE = path.join(DEFAULT_INTERNATIONAL_BUILTIN_ROOT, 'dataset.json')
const CN_PRICE_CATALOG_FILE = seasonAsset('cn', 'trade', path.resolve(dirname, '../priceCheck/catalog.json'))
const CJK_RE = /[\u3400-\u9fff]/u

const ITEM_CLASS_CN_LABELS = Object.freeze({
  BodyArmour: '胸甲',
  Helmet: '头盔',
  Gloves: '手套',
  Boots: '鞋子',
  Shield: '盾牌',
  Claw: '爪',
  Dagger: '匕首',
  RuneDagger: '符文匕首',
  Wand: '法杖',
  OneHandSword: '单手剑',
  ThrustingOneHandSword: '细剑',
  OneHandAxe: '单手斧',
  OneHandMace: '单手锤',
  Sceptre: '短杖',
  Bow: '弓',
  Staff: '长杖',
  Warstaff: '战杖',
  TwoHandSword: '双手剑',
  TwoHandAxe: '双手斧',
  TwoHandMace: '双手锤',
  Quiver: '箭袋',
  Amulet: '项链',
  Ring: '戒指',
  Belt: '腰带',
  Jewel: '珠宝',
  AbyssJewel: '深渊珠宝',
  UtilityFlask: '功能药剂',
  LifeFlask: '生命药剂',
  ManaFlask: '魔力药剂',
  HybridFlask: '复合药剂',
  Tincture: '酊剂',
  FishingRod: '鱼竿'
})

const FLASK_PROFILE_MAP = Object.freeze({
  UtilityFlask: 'Utility_Flasks',
  LifeFlask: 'Life_Flasks',
  ManaFlask: 'Mana_Flasks',
  HybridFlask: 'Life_Flasks'
})

const datasetCache = new Map()
const datasetPendingCache = new Map()
const cnPoolLookupCache = new Map()
let cnCatalogCache = undefined
let cnCatalogPending = null

function hasCjk(value = '') {
  return CJK_RE.test(String(value || ''))
}

function getCnCatalogSync() {
  if (cnCatalogCache !== undefined) return cnCatalogCache
  const shared = getCachedTradeCatalog(CN_PRICE_CATALOG_FILE)
  if (shared) {
    cnCatalogCache = shared
    return cnCatalogCache
  }
  try {
    cnCatalogCache = JSON.parse(fs.readFileSync(CN_PRICE_CATALOG_FILE, 'utf8'))
  } catch {
    cnCatalogCache = null
  }
  return cnCatalogCache
}

export async function loadCnCatalogAsync() {
  if (cnCatalogCache !== undefined) return cnCatalogCache
  const shared = getCachedTradeCatalog(CN_PRICE_CATALOG_FILE)
  if (shared) {
    cnCatalogCache = shared
    return cnCatalogCache
  }
  if (cnCatalogPending) return cnCatalogPending
  const task = (async () => {
    try {
      const loaded = await runValuableBasesAssetWorker({
        task: 'loadCnCatalog',
        cnCatalogPath: CN_PRICE_CATALOG_FILE
      })
      cnCatalogCache = loaded || null
      return cnCatalogCache
    } catch {
      try {
        const raw = await fsp.readFile(CN_PRICE_CATALOG_FILE, 'utf8')
        await new Promise((resolve) => setImmediate(resolve))
        cnCatalogCache = JSON.parse(raw)
      } catch {
        cnCatalogCache = null
      }
      return cnCatalogCache
    }
  })().finally(() => {
    if (cnCatalogPending === task) cnCatalogPending = null
  })
  cnCatalogPending = task
  return task
}

function stripLocalQualifier(text = '') {
  return String(text || '')
    .split('\n')
    .map((line) => line.replace(/\s*[（(](?:区域|局部|local)[)）]\s*$/i, '').trim())
    .join('\n')
    .trim()
}

function fallbackTranslateToCn(text = '') {
  const source = String(text || '').trim()
  if (!source || hasCjk(source)) return source
  const translated = translateAffixFallback(source, { catalog: getCnCatalogSync() })
  return stripLocalQualifier(translated || source)
}

function buildTierSignature(affixType, groupId, tiers = []) {
  const sig = [...(Array.isArray(tiers) ? tiers : [])]
    .sort((a, b) => Number(a.tier) - Number(b.tier))
    .map((t) => `${Number(t.tier)}:${Number(t.requiredLevel) || 1}:${Number(t.weight) || 0}`)
    .join(',')
  return `${affixType}|${groupId || ''}|${sig}`
}

function getCnNaturalPoolLookup({ baseId = '', baseNameCn = '', baseNameEn = '', itemLevel = 84 } = {}) {
  const key = `${baseId || baseNameCn || baseNameEn}|${itemLevel}`
  if (cnPoolLookupCache.has(key)) return cnPoolLookupCache.get(key)
  let lookup = null
  try {
    const cnDs = loadCraftingDatasetSync('cn')
    const cnBase = resolveBaseForDataset(cnDs, { baseId, baseNameCn, baseNameEn })
    if (cnBase) {
      const pool = getNaturalAltPool(cnDs, cnBase, itemLevel)
      const byModSide = { prefix: new Map(), suffix: new Map() }
      const bySignature = new Map()
      const byEffectKey = { prefix: new Map(), suffix: new Map() }
      const byGroup = { prefix: new Map(), suffix: new Map() }

      const ingest = (side, entries) => {
        for (const entry of entries) {
          const mod = entry.modifier
          if (!byModSide[side].has(mod.id)) {
            byModSide[side].set(mod.id, { modifier: mod, entries: [] })
          }
          byModSide[side].get(mod.id).entries.push(entry)
        }
        for (const bucket of byModSide[side].values()) {
          const tiers = bucket.entries.map((entry) => ({
            tier: Number(entry.tier.tier),
            requiredLevel: Number(entry.tier.requiredLevel) || 1,
            text: String(entry.tier.text || ''),
            weight: Number(entry.weight) || 0
          })).sort((a, b) => a.tier - b.tier)
          const item = {
            modifier: bucket.modifier,
            effectKey: String(bucket.modifier.effectKey || ''),
            groupId: String(bucket.modifier.groupId || ''),
            affixType: side,
            tiers,
            tierByNumber: new Map(tiers.map((t) => [t.tier, t]))
          }
          const sig = buildTierSignature(side, item.groupId, tiers)
          if (!bySignature.has(sig)) bySignature.set(sig, [])
          bySignature.get(sig).push(item)

          const normKey = normalizeEffectKey(item.effectKey)
          if (normKey) {
            if (!byEffectKey[side].has(normKey)) byEffectKey[side].set(normKey, [])
            byEffectKey[side].get(normKey).push(item)
          }
          if (item.groupId) {
            if (!byGroup[side].has(item.groupId)) byGroup[side].set(item.groupId, [])
            byGroup[side].get(item.groupId).push(item)
          }
        }
      }

      ingest('prefix', pool.prefix)
      ingest('suffix', pool.suffix)
      lookup = { bySignature, byEffectKey, byGroup }
    }
  } catch {
    lookup = null
  }
  if (cnPoolLookupCache.size > 400) cnPoolLookupCache.clear()
  cnPoolLookupCache.set(key, lookup)
  return lookup
}

function matchCnPoolModifier(cnLookup, { affixType, groupId, cnEffectKey = '', tiers = [] } = {}) {
  if (!cnLookup) return null
  const side = affixType === 'suffix' ? 'suffix' : 'prefix'
  const wantedCn = normalizeEffectKey(cnEffectKey)
  if (wantedCn && hasCjk(cnEffectKey)) {
    const byKey = cnLookup.byEffectKey[side].get(wantedCn) || []
    const exactGroup = groupId ? byKey.find((c) => c.groupId === groupId) : null
    if (exactGroup) return exactGroup
    if (byKey.length === 1) return byKey[0]
  }
  const sig = buildTierSignature(side, groupId, tiers)
  const bySig = cnLookup.bySignature.get(sig) || []
  if (bySig.length === 1) return bySig[0]
  if (groupId) {
    const byGrp = cnLookup.byGroup[side].get(groupId) || []
    if (byGrp.length === 1) return byGrp[0]
  }
  return null
}

function resolveCategoryLabel(category = '', itemClass = '') {
  const cat = String(category || '').trim()
  if (cat && hasCjk(cat)) return cat
  return ITEM_CLASS_CN_LABELS[itemClass] || cat || itemClass || '其他'
}

function flattenDataset(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (Array.isArray(raw.modifiers) && raw.modifiers.length) return raw
  const modifiers = (raw.modifierFamilies ?? []).flatMap((family) => family?.entries ?? [])
  return { ...raw, modifiers }
}

export function loadCraftingDatasetSync(serverId = 'cn') {
  const key = serverId === 'international' ? 'international' : 'cn'
  if (datasetCache.has(key)) return datasetCache.get(key)
  const root = key === 'international' ? DEFAULT_INTERNATIONAL_BUILTIN_ROOT : DEFAULT_BUILTIN_ROOT
  const loaded = getLoadedCraftingDataset(root)
  if (loaded) {
    const flattened = flattenDataset(loaded)
    datasetCache.set(key, flattened)
    return flattened
  }
  const file = key === 'international' ? EN_DATASET_FILE : CN_DATASET_FILE
  const parsed = flattenDataset(JSON.parse(fs.readFileSync(file, 'utf8')))
  datasetCache.set(key, parsed)
  return parsed
}

export async function loadCraftingDatasetAsync(serverId = 'cn') {
  const key = serverId === 'international' ? 'international' : 'cn'
  if (datasetCache.has(key)) return datasetCache.get(key)
  const root = key === 'international' ? DEFAULT_INTERNATIONAL_BUILTIN_ROOT : DEFAULT_BUILTIN_ROOT
  const loaded = getLoadedCraftingDataset(root)
  if (loaded) {
    const flattened = flattenDataset(loaded)
    datasetCache.set(key, flattened)
    return flattened
  }
  if (datasetPendingCache.has(key)) return datasetPendingCache.get(key)
  const file = key === 'international' ? EN_DATASET_FILE : CN_DATASET_FILE
  const task = (async () => {
    try {
      const workerResult = await runValuableBasesAssetWorker({
        task: 'loadAltDataset',
        datasetPath: file
      })
      const parsed = flattenDataset(workerResult)
      if (parsed?.bases?.length) {
        datasetCache.set(key, parsed)
        return parsed
      }
    } catch {
      // 工作线程不可用时平滑降级到异步读盘，避免阻塞事件循环
    }
    const raw = await fsp.readFile(file, 'utf8')
    await new Promise((resolve) => setImmediate(resolve))
    const parsed = flattenDataset(JSON.parse(raw))
    datasetCache.set(key, parsed)
    return parsed
  })().finally(() => {
    if (datasetPendingCache.get(key) === task) datasetPendingCache.delete(key)
  })
  datasetPendingCache.set(key, task)
  return task
}

export async function preloadAltCostEstimatorAssetsAsync({
  serverId = 'cn',
  includeEnFallback = false,
  includeCnFallback = false
} = {}) {
  const tasks = [
    loadCraftingDatasetAsync(serverId),
    getValuableBaseMapperAsync()
  ]
  if (includeEnFallback && serverId !== 'international') {
    tasks.push(loadCraftingDatasetAsync('international'))
  }
  if (includeCnFallback || serverId === 'international') {
    if (serverId === 'international') {
      tasks.push(loadCraftingDatasetAsync('cn'))
    }
    tasks.push(loadCnCatalogAsync())
  }
  await Promise.all(tasks)
}

function normalizeEffectKey(value = '') {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * 将底材归一化用于改造自然词缀池查询（主要处理药剂底材的 modifierProfileId 命名差异）。
 */
export function normalizeBaseForAltPool(base) {
  if (!base || typeof base !== 'object') return null
  const mappedProfile = FLASK_PROFILE_MAP[base.itemClass]
  if (!mappedProfile) return base
  return {
    ...base,
    modifierProfileId: mappedProfile,
    maxAffixes: { prefix: 1, suffix: 1 }
  }
}

/**
 * 在给定数据集中解析底材。若国服数据集缺少药剂底材条目，回退读取国际服药剂底材结构并保留中文名，
 * 词缀池权重仍严格来自目标数据集本身。
 */
export function resolveBaseForDataset(dataset, { baseId = '', baseNameCn = '', baseNameEn = '' } = {}, fallbackEnDataset = null) {
  const flat = flattenDataset(dataset)
  let base = (baseId ? findBaseById(flat, baseId) : null)
    || (baseNameCn ? findBaseByName(flat, baseNameCn) : null)
    || (baseNameEn ? findBaseByName(flat, baseNameEn) : null)

  if (!base) {
    const enDs = fallbackEnDataset ? flattenDataset(fallbackEnDataset) : loadCraftingDatasetSync('international')
    const enBase = (baseId ? findBaseById(enDs, baseId) : null)
      || (baseNameEn ? findBaseByName(enDs, baseNameEn) : null)
    if (enBase && FLASK_PROFILE_MAP[enBase.itemClass]) {
      const extra = EXTRA_BASE_TRANSLATIONS[enBase.name]
      base = {
        ...enBase,
        name: extra?.cn || baseNameCn || enBase.name,
        displayName: extra?.cn || baseNameCn || enBase.name
      }
    }
  }
  return normalizeBaseForAltPool(base)
}

export function getNaturalAltPool(dataset, base, itemLevel) {
  const flat = flattenDataset(dataset)
  const normalizedBase = normalizeBaseForAltPool(base)
  if (!flat || !normalizedBase) return { prefix: [], suffix: [], prefixTotalWeight: 0, suffixTotalWeight: 0 }

  const emptyState = { rarity: 'magic', prefixes: [], suffixes: [], influences: [], implicits: [], meta: {} }
  const pool = eligibleModifierTiers(flat, normalizedBase, itemLevel, { kind: 'normal' }, emptyState, { source: 'natural' })
  const prefix = []
  const suffix = []
  let prefixTotalWeight = 0
  let suffixTotalWeight = 0
  for (const entry of pool) {
    const w = Math.max(0, Number(entry.weight) || 0)
    if (!(w > 0)) continue
    if (entry.modifier.affixType === 'prefix') {
      prefix.push(entry)
      prefixTotalWeight += w
    } else if (entry.modifier.affixType === 'suffix') {
      suffix.push(entry)
      suffixTotalWeight += w
    }
  }
  return { prefix, suffix, prefixTotalWeight, suffixTotalWeight }
}

/**
 * 在底材自然词缀池中解析一条改造目标词缀，返回命中的 modifier 与全部达标 tiers（要求 tier <= minTier 且 weight > 0）。
 */
export function resolveTargetModifierInPool(pool, target, { cnPoolLookup = null } = {}) {
  const sideEntries = target.affixType === 'suffix' ? pool.suffix : pool.prefix
  const sideTotalWeight = target.affixType === 'suffix' ? pool.suffixTotalWeight : pool.prefixTotalWeight

  const wantedKeys = new Set([
    normalizeEffectKey(target.cnEffectKey),
    normalizeEffectKey(target.enEffectKey),
    normalizeEffectKey(target.effectKey)
  ].filter(Boolean))

  // 按 modifier 聚合该侧全部合法条目
  const byModId = new Map()
  for (const entry of sideEntries) {
    const mod = entry.modifier
    if (!byModId.has(mod.id)) {
      byModId.set(mod.id, { modifier: mod, entries: [] })
    }
    byModId.get(mod.id).entries.push(entry)
  }

  let matched = null
  // 1. 精确匹配 effectKey + groupId（如有）
  for (const candidate of byModId.values()) {
    const modKey = normalizeEffectKey(candidate.modifier.effectKey)
    if (wantedKeys.has(modKey) && (!target.groupId || candidate.modifier.groupId === target.groupId)) {
      matched = candidate
      break
    }
  }
  // 2. 精确匹配 effectKey
  if (!matched) {
    for (const candidate of byModId.values()) {
      if (wantedKeys.has(normalizeEffectKey(candidate.modifier.effectKey))) {
        matched = candidate
        break
      }
    }
  }
  // 3. 仅当该 groupId 在本侧唯一时，按 groupId 回退匹配
  if (!matched && target.groupId) {
    const sameGroup = [...byModId.values()].filter((c) => c.modifier.groupId === target.groupId)
    if (sameGroup.length === 1) matched = sameGroup[0]
  }

  if (!matched) {
    return {
      valid: false,
      error: `目标词缀 ${target.labelCn || target.cnEffectKey || target.enEffectKey || target.groupId} 不在该底材的自然改造词缀池中`
    }
  }

  const minTier = Math.max(1, Math.trunc(Number(target.minTier) || 1))
  const qualifyingEntries = matched.entries.filter((entry) => Number(entry.tier.tier) <= minTier && Number(entry.weight) > 0)
  if (!qualifyingEntries.length) {
    return {
      valid: false,
      error: `目标词缀 ${matched.modifier.effectKey} 在当前物等下无法出到 T${minTier} 或权重为 0`
    }
  }

  const targetWeight = qualifyingEntries.reduce((sum, entry) => sum + Number(entry.weight), 0)
  const lowestQualifyingTier = [...qualifyingEntries].sort((a, b) => Number(b.tier.tier) - Number(a.tier.tier))[0].tier
  const bestTier = [...qualifyingEntries].sort((a, b) => Number(a.tier.tier) - Number(b.tier.tier))[0].tier

  // 构造可带入 /items 通用改造页面的标准目录词缀结构
  const allTiers = (matched.modifier.tiers || [])
    .filter((tier) => Number(tier.weight) > 0)
    .map((tier) => ({
      tier: Number(tier.tier),
      name: String(tier.name || `T${tier.tier}`),
      requiredLevel: Number(tier.requiredLevel) || 1,
      text: String(tier.text || '')
    }))
    .sort((a, b) => a.tier - b.tier)

  const minValues = (lowestQualifyingTier.values || []).map((range) => Number(range?.min)).filter((v) => Number.isFinite(v))

  const modIsCn = hasCjk(matched.modifier.effectKey)
  let cnEffectKey = modIsCn ? matched.modifier.effectKey : ''
  let enEffectKey = modIsCn
    ? (target.enEffectKey || canonicalAffixPattern(matched.modifier.effectKey) || '')
    : matched.modifier.effectKey
  let bestTierTextCn = modIsCn ? String(bestTier.text || '') : ''
  let thresholdTierTextCn = modIsCn ? String(lowestQualifyingTier.text || '') : ''
  let cnMatched = null

  if (!modIsCn) {
    const poolTiersForSig = matched.entries.map((entry) => ({
      tier: Number(entry.tier.tier),
      requiredLevel: Number(entry.tier.requiredLevel) || 1,
      weight: Number(entry.weight) || 0
    }))
    cnMatched = matchCnPoolModifier(cnPoolLookup, {
      affixType: matched.modifier.affixType,
      groupId: matched.modifier.groupId,
      cnEffectKey: target.cnEffectKey,
      tiers: poolTiersForSig
    })
    if (cnMatched) {
      cnEffectKey = cnMatched.effectKey
      bestTierTextCn = cnMatched.tierByNumber.get(Number(bestTier.tier))?.text || ''
      thresholdTierTextCn = cnMatched.tierByNumber.get(Number(lowestQualifyingTier.tier))?.text || ''
    }
    if (!bestTierTextCn) bestTierTextCn = fallbackTranslateToCn(bestTier.text)
    if (!thresholdTierTextCn) thresholdTierTextCn = fallbackTranslateToCn(lowestQualifyingTier.text)
    if (!cnEffectKey) {
      cnEffectKey = (target.cnEffectKey && hasCjk(target.cnEffectKey))
        ? target.cnEffectKey
        : fallbackTranslateToCn(matched.modifier.effectKey)
    }
  } else if (!enEffectKey) {
    enEffectKey = matched.modifier.effectKey
  }

  const localizedTiers = allTiers.map((tier) => ({
    ...tier,
    textCn: modIsCn
      ? tier.text
      : (cnMatched?.tierByNumber.get(tier.tier)?.text || fallbackTranslateToCn(tier.text))
  }))

  return {
    valid: true,
    modifier: matched.modifier,
    affixType: matched.modifier.affixType,
    groupId: matched.modifier.groupId,
    effectKey: matched.modifier.effectKey,
    cnEffectKey,
    enEffectKey,
    minTier,
    bestTierText: bestTier.text,
    bestTierTextCn,
    thresholdTierText: lowestQualifyingTier.text,
    thresholdTierTextCn,
    requiredLevel: Number(lowestQualifyingTier.requiredLevel) || 1,
    targetWeight,
    sideTotalWeight,
    sideProbability: sideTotalWeight > 0 ? targetWeight / sideTotalWeight : 0,
    minValues,
    tiers: localizedTiers,
    craftItemCondition: {
      kind: 'catalog',
      keyword: matched.modifier.effectKey,
      displayName: matched.modifier.effectKey,
      effectPattern: matched.modifier.effectKey,
      canonicalPattern: enEffectKey || target.enEffectKey || matched.modifier.effectKey,
      affixType: matched.modifier.affixType,
      source: 'natural',
      sourceLabel: '基础',
      profileId: matched.modifier.modifierProfileId || '',
      minTier,
      tiers: allTiers
    }
  }
}

/**
 * 使用与 crafting/actionProviders.js 一致的 PoE1 改造石概率模型计算闭式数学期望：
 * - 单次改造 50% 出 1 词缀（25% 前缀 / 25% 后缀），50% 出 2 词缀（1 前 + 1 后）
 * - 单目标（前缀 pP）：
 *   - 仅改造：hit = 0.75 * pP, E[alt] = 1 / (0.75 * pP)
 *   - 改造+增幅（单后时补增幅）：hit = pP, E[alt] = 1 / pP, E[aug] = 0.25 / pP
 * - 双目标（前缀 pP + 后缀 pS）：
 *   - 仅改造：hit = 0.50 * pP * pS, E[alt] = 1 / (0.50 * pP * pS)
 *   - 改造+增幅（单中其一时补增幅）：hit = pP * pS, E[alt] = 1 / (pP * pS), E[aug] = 0.25 * (pP + pS) / (pP * pS)
 */
export function estimateAlterationCost({
  dataset,
  baseId = '',
  baseNameCn = '',
  baseNameEn = '',
  minItemLevel = 84,
  targets = [],
  currencyPrices = {}
} = {}) {
  const flat = flattenDataset(dataset)
  const base = resolveBaseForDataset(flat, { baseId, baseNameCn, baseNameEn })
  if (!base) {
    return { valid: false, errors: [`底材不存在：${baseNameCn || baseNameEn || baseId}`] }
  }
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 2) {
    return { valid: false, errors: ['改造目标数量须为 1 至 2 条'] }
  }

  const itemLevel = Math.max(1, Math.trunc(Number(minItemLevel) || 84))
  const pool = getNaturalAltPool(flat, base, itemLevel)
  const sampleMod = pool.prefix[0]?.modifier || pool.suffix[0]?.modifier
  const needCnLookup = Boolean(sampleMod && !hasCjk(sampleMod.effectKey))
  const cnPoolLookup = needCnLookup
    ? getCnNaturalPoolLookup({ baseId: base.id || baseId, baseNameCn, baseNameEn: baseNameEn || base.name, itemLevel })
    : null
  const resolvedTargets = []
  const errors = []

  for (const target of targets) {
    const resolved = resolveTargetModifierInPool(pool, target, { cnPoolLookup })
    if (!resolved.valid) {
      errors.push(resolved.error)
    } else {
      resolvedTargets.push({ ...target, resolved })
    }
  }

  const prefixTargets = resolvedTargets.filter((item) => item.resolved.affixType === 'prefix')
  const suffixTargets = resolvedTargets.filter((item) => item.resolved.affixType === 'suffix')
  if (prefixTargets.length > 1 || suffixTargets.length > 1) {
    errors.push('魔法物品不能同时拥有两条前缀或两条后缀')
  }

  if (errors.length > 0) {
    return { valid: false, errors, base, resolvedTargets }
  }

  const altChaos = Number(currencyPrices.alterationChaos) > 0 ? Number(currencyPrices.alterationChaos) : 0
  const augChaos = Number(currencyPrices.augmentationChaos) > 0 ? Number(currencyPrices.augmentationChaos) : 0
  const chaosPerDivine = Number(currencyPrices.chaosPerDivine) > 0 ? Number(currencyPrices.chaosPerDivine) : 0

  const hasBothSides = pool.prefixTotalWeight > 0 && pool.suffixTotalWeight > 0

  let altOnlyHitProb = 0
  let altAugHitProb = 0
  let expectedAltsOnly = Infinity
  let expectedAltsWithAug = Infinity
  let expectedAugsWithAug = 0

  if (resolvedTargets.length === 1) {
    const p = resolvedTargets[0].resolved.sideProbability
    const singleRollProb = hasBothSides ? 0.75 * p : p
    altOnlyHitProb = singleRollProb
    altAugHitProb = p
    expectedAltsOnly = p > 0 ? 1 / singleRollProb : Infinity
    expectedAltsWithAug = p > 0 ? 1 / p : Infinity
    expectedAugsWithAug = hasBothSides && p > 0 ? 0.25 / p : 0
  } else {
    const pP = prefixTargets[0].resolved.sideProbability
    const pS = suffixTargets[0].resolved.sideProbability
    const joint = pP * pS
    altOnlyHitProb = 0.5 * joint
    altAugHitProb = joint
    expectedAltsOnly = joint > 0 ? 1 / (0.5 * joint) : Infinity
    expectedAltsWithAug = joint > 0 ? 1 / joint : Infinity
    expectedAugsWithAug = joint > 0 ? (0.25 * (pP + pS)) / joint : 0
  }

  const altOnlyChaos = altChaos > 0 && Number.isFinite(expectedAltsOnly)
    ? Number((expectedAltsOnly * altChaos).toFixed(2))
    : null
  const altAugChaos = altChaos > 0 && Number.isFinite(expectedAltsWithAug)
    ? Number((expectedAltsWithAug * altChaos + expectedAugsWithAug * (augChaos || altChaos * 0.2)).toFixed(2))
    : null

  const recommendAltAug = altAugChaos !== null && altOnlyChaos !== null
    ? altAugChaos <= altOnlyChaos
    : true

  const primaryChaos = recommendAltAug ? altAugChaos : altOnlyChaos
  const primaryDivine = primaryChaos !== null && chaosPerDivine > 0
    ? Number((primaryChaos / chaosPerDivine).toFixed(3))
    : null

  return {
    valid: true,
    errors: [],
    base: {
      id: base.id,
      name: base.name,
      itemClass: base.itemClass,
      modifierProfileId: base.modifierProfileId
    },
    itemLevel,
    poolStats: {
      prefixTotalWeight: pool.prefixTotalWeight,
      suffixTotalWeight: pool.suffixTotalWeight
    },
    resolvedTargets: resolvedTargets.map((item) => ({
      groupId: item.resolved.groupId,
      affixType: item.resolved.affixType,
      effectKey: item.resolved.effectKey,
      cnEffectKey: item.resolved.cnEffectKey || item.cnEffectKey || item.resolved.effectKey,
      enEffectKey: item.resolved.enEffectKey || item.enEffectKey || item.resolved.effectKey,
      labelCn: (item.labelCn && hasCjk(item.labelCn))
        ? item.labelCn
        : (item.resolved.bestTierTextCn || item.resolved.cnEffectKey || item.labelCn || item.resolved.effectKey),
      labelEn: item.labelEn || item.resolved.enEffectKey || item.resolved.effectKey,
      minTier: item.resolved.minTier,
      bestTierText: item.resolved.bestTierText,
      bestTierTextCn: item.resolved.bestTierTextCn || item.resolved.bestTierText,
      thresholdTierText: item.resolved.thresholdTierText,
      thresholdTierTextCn: item.resolved.thresholdTierTextCn || item.resolved.thresholdTierText,
      requiredLevel: item.resolved.requiredLevel,
      targetWeight: item.resolved.targetWeight,
      sideTotalWeight: item.resolved.sideTotalWeight,
      sideProbability: Number(item.resolved.sideProbability.toFixed(6)),
      minValues: item.resolved.minValues,
      craftItemCondition: item.resolved.craftItemCondition
    })),
    estimate: {
      recommendedStrategy: recommendAltAug ? 'altAug' : 'altOnly',
      altOnly: {
        hitProbability: Number(altOnlyHitProb.toFixed(6)),
        expectedAlts: Number.isFinite(expectedAltsOnly) ? Math.ceil(expectedAltsOnly) : null,
        exactExpectedAlts: Number.isFinite(expectedAltsOnly) ? Number(expectedAltsOnly.toFixed(1)) : null,
        totalChaos: altOnlyChaos
      },
      altAug: {
        hitProbability: Number(altAugHitProb.toFixed(6)),
        expectedAlts: Number.isFinite(expectedAltsWithAug) ? Math.ceil(expectedAltsWithAug) : null,
        exactExpectedAlts: Number.isFinite(expectedAltsWithAug) ? Number(expectedAltsWithAug.toFixed(1)) : null,
        expectedAugs: Number.isFinite(expectedAugsWithAug) ? Math.ceil(expectedAugsWithAug) : null,
        exactExpectedAugs: Number.isFinite(expectedAugsWithAug) ? Number(expectedAugsWithAug.toFixed(1)) : null,
        totalChaos: altAugChaos
      },
      estimatedChaos: primaryChaos,
      estimatedDivine: primaryDivine
    }
  }
}

/**
 * 供「新增自定义改造组合」弹窗搜索底材（涵盖全部可改造装备、星团与功能/生命/魔力药剂）。
 */
export function searchAltCraftableBases(dataset, { query = '', limit = 40 } = {}) {
  const flat = flattenDataset(dataset)
  const enDs = loadCraftingDatasetSync('international')
  const mapper = getValuableBaseMapper()
  const needle = String(query || '').trim().toLowerCase()

  const seenIds = new Set()
  const candidates = []

  for (const base of flat.bases || []) {
    if (!base?.id || seenIds.has(base.id)) continue
    seenIds.add(base.id)
    const mapped = mapper.baseById.get(base.id)
    candidates.push({
      baseId: base.id,
      baseNameCn: mapped?.cn || base.name,
      baseNameEn: mapped?.en || base.name,
      itemClass: base.itemClass,
      category: resolveCategoryLabel(base.category, base.itemClass),
      requiredLevel: Number(base.requiredLevel) || 1
    })
  }

  // 补齐国服 dataset 中缺失的药剂底材
  for (const enBase of enDs.bases || []) {
    if (!enBase?.id || seenIds.has(enBase.id) || !FLASK_PROFILE_MAP[enBase.itemClass]) continue
    seenIds.add(enBase.id)
    const extra = EXTRA_BASE_TRANSLATIONS[enBase.name]
    candidates.push({
      baseId: enBase.id,
      baseNameCn: extra?.cn || enBase.name,
      baseNameEn: enBase.name,
      itemClass: enBase.itemClass,
      category: '药剂',
      requiredLevel: Number(enBase.requiredLevel) || 1
    })
  }

  const filtered = needle
    ? candidates.filter((item) =>
        item.baseNameCn.toLowerCase().includes(needle)
        || item.baseNameEn.toLowerCase().includes(needle)
        || item.itemClass.toLowerCase().includes(needle)
        || item.category.toLowerCase().includes(needle)
      )
    : candidates

  filtered.sort((a, b) => b.requiredLevel - a.requiredLevel || a.baseNameCn.localeCompare(b.baseNameCn, 'zh-CN'))
  return filtered.slice(0, Math.max(1, Math.min(100, Number(limit) || 40)))
}

/**
 * 供「新增自定义改造组合」弹窗查询指定底材在指定物等下的全部合法 natural 改造词缀。
 */
export function listNaturalAltModifiersForBase(dataset, { baseId = '', baseNameCn = '', baseNameEn = '', itemLevel = 84, query = '' } = {}) {
  const flat = flattenDataset(dataset)
  const base = resolveBaseForDataset(flat, { baseId, baseNameCn, baseNameEn })
  if (!base) return { base: null, prefixes: [], suffixes: [] }

  const resolvedItemLevel = Math.max(1, Math.trunc(Number(itemLevel) || 84))
  const pool = getNaturalAltPool(flat, base, resolvedItemLevel)
  const sampleMod = pool.prefix[0]?.modifier || pool.suffix[0]?.modifier
  const needCnLookup = Boolean(sampleMod && !hasCjk(sampleMod.effectKey))
  const cnPoolLookup = needCnLookup
    ? getCnNaturalPoolLookup({ baseId: base.id || baseId, baseNameCn, baseNameEn: baseNameEn || base.name, itemLevel: resolvedItemLevel })
    : null
  const needle = String(query || '').trim().toLowerCase()

  const groupSide = (entries, totalWeight) => {
    const map = new Map()
    for (const entry of entries) {
      const mod = entry.modifier
      if (!map.has(mod.id)) {
        map.set(mod.id, {
          modifierId: mod.id,
          groupId: mod.groupId,
          affixType: mod.affixType,
          effectKey: mod.effectKey,
          tiers: [],
          totalWeight: 0
        })
      }
      const bucket = map.get(mod.id)
      bucket.tiers.push({
        tier: Number(entry.tier.tier),
        name: String(entry.tier.name || `T${entry.tier.tier}`),
        requiredLevel: Number(entry.tier.requiredLevel) || 1,
        text: String(entry.tier.text || ''),
        weight: Number(entry.weight) || 0
      })
      bucket.totalWeight += Number(entry.weight) || 0
    }
    return [...map.values()]
      .map((item) => {
        item.tiers.sort((a, b) => a.tier - b.tier)
        const modIsCn = hasCjk(item.effectKey)
        const cnMatched = !modIsCn
          ? matchCnPoolModifier(cnPoolLookup, {
              affixType: item.affixType,
              groupId: item.groupId,
              tiers: item.tiers
            })
          : null
        const tiers = item.tiers.map((tier) => ({
          ...tier,
          textCn: modIsCn
            ? tier.text
            : (cnMatched?.tierByNumber.get(tier.tier)?.text || fallbackTranslateToCn(tier.text))
        }))
        const bestTier = tiers[0]
        const cnEffectKey = modIsCn
          ? item.effectKey
          : (cnMatched?.effectKey || fallbackTranslateToCn(item.effectKey))
        const enEffectKey = modIsCn
          ? (canonicalAffixPattern(item.effectKey) || item.effectKey)
          : item.effectKey
        const bestTierText = bestTier?.text || item.effectKey
        const bestTierTextCn = bestTier?.textCn || cnEffectKey || bestTierText
        return {
          ...item,
          tiers,
          cnEffectKey,
          enEffectKey,
          bestTier: bestTier?.tier || 1,
          bestTierText,
          bestTierTextCn,
          bestTierProbability: totalWeight > 0 && bestTier ? Number((bestTier.weight / totalWeight).toFixed(6)) : 0
        }
      })
      .filter((item) => !needle
        || item.effectKey.toLowerCase().includes(needle)
        || item.cnEffectKey.toLowerCase().includes(needle)
        || item.enEffectKey.toLowerCase().includes(needle)
        || item.bestTierText.toLowerCase().includes(needle)
        || item.bestTierTextCn.toLowerCase().includes(needle)
        || item.groupId.toLowerCase().includes(needle)
      )
      .sort((a, b) => a.bestTierProbability - b.bestTierProbability || a.cnEffectKey.localeCompare(b.cnEffectKey, 'zh-CN'))
  }

  return {
    base: {
      baseId: base.id,
      name: base.name,
      itemClass: base.itemClass
    },
    poolStats: {
      prefixTotalWeight: pool.prefixTotalWeight,
      suffixTotalWeight: pool.suffixTotalWeight
    },
    prefixes: groupSide(pool.prefix, pool.prefixTotalWeight),
    suffixes: groupSide(pool.suffix, pool.suffixTotalWeight)
  }
}
