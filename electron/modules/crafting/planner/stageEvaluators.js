import * as actionProviders from '../actionProviders.js'
import { eligibleModifierTiers, qualifyingCraftedOptions, valuesMeetThreshold } from '../craftState.js'
import {
  findEldritchFamilyById,
  findModifierByGoalId,
  findModifierById,
  findTierById,
  getModifiersByProfileId
} from '../datasetIndex.js'
import {
  ELDRITCH_CURRENCY_DEFINITIONS,
  ELDRITCH_ITEM_CLASSES,
  ELDRITCH_SOURCE_LABELS,
  ELDRITCH_TIER_LABELS,
  conflictUpgradeChance,
  eldritchImplicitCandidates
} from '../eldritchRules.js'
import { CHAOTIC_RESONATORS, FOSSIL_DEFINITIONS, fossilWeightMultiplier } from '../fossilRules.js'
import { blockedByRollMeta } from '../harvestRules.js'
import { BEAST_ASPECT_RECIPES } from '../beastcraftRules.js'
import { DOMINANCE_ITEM_CLASSES } from '../influenceRules.js'
import { isSyndicateMemberVeiledEntry } from '../veiledRules.js'
import { craftedOptionMatchesBase, modifierCanSpawn, modifierMatchesBase } from '../variantRules.js'
import {
  formatCleanTierTag,
  normalizeSimplifiedCnText,
  stripSingleTierNumericRange,
  translateAffixTextToCn,
  translateResourceNameToCn
} from './displayLocalizer.js'

const WEAPON_ITEM_CLASSES = new Set([
  'Claw', 'Dagger', 'RuneDagger', 'Wand', 'OneHandSword', 'ThrustingOneHandSword',
  'OneHandAxe', 'OneHandMace', 'Sceptre', 'Bow', 'Staff', 'Warstaff',
  'TwoHandSword', 'TwoHandAxe', 'TwoHandMace'
])

const ARMOUR_SHIELD_QUIVER_CLASSES = new Set([
  'BodyArmour', 'Helmet', 'Gloves', 'Boots', 'Shield', 'Quiver'
])

const JEWELLERY_CLASSES = new Set(['Ring', 'Amulet', 'Belt'])

const RESOURCE_NAME_TO_CANONICAL = new Map([
  ['混沌石', 'currency:chaos'],
  ['chaos orb', 'currency:chaos'],
  ['神圣石', 'currency:divine'],
  ['divine orb', 'currency:divine'],
  ['崇高石', 'currency:exalted'],
  ['exalted orb', 'currency:exalted'],
  ['改造石', 'currency:alteration'],
  ['orb of alteration', 'currency:alteration'],
  ['增幅石', 'currency:augmentation'],
  ['orb of augmentation', 'currency:augmentation'],
  ['富豪石', 'currency:regal'],
  ['regal orb', 'currency:regal'],
  ['点金石', 'currency:alchemy'],
  ['orb of alchemy', 'currency:alchemy'],
  ['重铸石', 'currency:scouring'],
  ['orb of scouring', 'currency:scouring'],
  ['蜕变石', 'currency:transmutation'],
  ['orb of transmutation', 'currency:transmutation'],
  ['无效石', 'currency:annulment'],
  ['剥离石', 'currency:annulment'],
  ['orb of annulment', 'currency:annulment'],
  ['圣玉', 'currency:sacred'],
  ['崇神石', 'currency:sacred'],
  ['sacred orb', 'currency:sacred'],
  ['祝福石', 'currency:blessed'],
  ['blessed orb', 'currency:blessed'],
  ['破溃宝珠', 'currency:fracturing'],
  ['fracturing orb', 'currency:fracturing'],
  ['瓦尔宝珠', 'currency:vaal'],
  ['vaal orb', 'currency:vaal'],
  ['玻璃弹珠', 'currency:glassblowers-bauble'],
  ["glassblower's bauble", 'currency:glassblowers-bauble'],
  ['宝石匠的棱镜', 'currency:gemcutters-prism'],
  ["gemcutter's prism", 'currency:gemcutters-prism'],
  ['护甲片', 'currency:armourers-scrap'],
  ["armourer's scrap", 'currency:armourers-scrap'],
  ['磨刀石', 'currency:blacksmith-whetstone'],
  ["blacksmith's whetstone", 'currency:blacksmith-whetstone'],
  ['秽生增幅石', 'currency:foulborn-augmentation'],
  ['foulborn orb of augmentation', 'currency:foulborn-augmentation'],
  ['秽生富豪石', 'currency:foulborn-regal'],
  ['foulborn regal orb', 'currency:foulborn-regal'],
  ['秽生崇高石', 'currency:foulborn-exalted'],
  ['foulborn exalted orb', 'currency:foulborn-exalted'],
  ['加密混沌石', 'currency:veiled-chaos-orb'],
  ['veiled chaos orb', 'currency:veiled-chaos-orb'],
  ['加密崇高石', 'currency:veiled-exalted-orb'],
  ['veiled exalted orb', 'currency:veiled-exalted-orb'],
  ['统御宝珠', 'currency:orb-of-dominance'],
  ['orb of dominance', 'currency:orb-of-dominance'],
  ['觉醒者之石', 'currency:awakeners-orb'],
  ["awakener's orb", 'currency:awakeners-orb'],
  ['冲突石', 'currency:orb-of-conflict'],
  ['orb of conflict', 'currency:orb-of-conflict'],
  ['古灵混沌石', 'currency:eldritch-chaos'],
  ['eldritch chaos orb', 'currency:eldritch-chaos'],
  ['古灵崇高石', 'currency:eldritch-exalted'],
  ['eldritch exalted orb', 'currency:eldritch-exalted'],
  ['古灵无效石', 'currency:eldritch-annulment'],
  ['eldritch orb of annulment', 'currency:eldritch-annulment'],
  ['狂野紫晶命能', 'resource:harvest:wild-crystallised-lifeforce'],
  ['wild crystallised lifeforce', 'resource:harvest:wild-crystallised-lifeforce'],
  ['活性黄晶命能', 'resource:harvest:vivid-crystallised-lifeforce'],
  ['vivid crystallised lifeforce', 'resource:harvest:vivid-crystallised-lifeforce'],
  ['原始蓝晶命能', 'resource:harvest:primal-crystallised-lifeforce'],
  ['primal crystallised lifeforce', 'resource:harvest:primal-crystallised-lifeforce'],
  ['神圣白晶命能', 'resource:harvest:sacred-crystallised-lifeforce'],
  ['sacred crystallised lifeforce', 'resource:harvest:sacred-crystallised-lifeforce']
])

const RESOURCE_CROSS_ALIASES = new Map([
  ['resource:harvest:wild-crystallised-lifeforce', ['lifeforce:wild', 'lifeforce:wild-crystallised-lifeforce', 'currency:wild-crystallised-lifeforce', 'harvest:wild-lifeforce']],
  ['lifeforce:wild', ['resource:harvest:wild-crystallised-lifeforce', 'lifeforce:wild-crystallised-lifeforce']],
  ['resource:harvest:vivid-crystallised-lifeforce', ['lifeforce:vivid', 'lifeforce:vivid-crystallised-lifeforce', 'currency:vivid-crystallised-lifeforce', 'harvest:vivid-lifeforce']],
  ['lifeforce:vivid', ['resource:harvest:vivid-crystallised-lifeforce', 'lifeforce:vivid-crystallised-lifeforce']],
  ['resource:harvest:primal-crystallised-lifeforce', ['lifeforce:primal', 'lifeforce:primal-crystallised-lifeforce', 'currency:primal-crystallised-lifeforce', 'harvest:primal-lifeforce']],
  ['lifeforce:primal', ['resource:harvest:primal-crystallised-lifeforce', 'lifeforce:primal-crystallised-lifeforce']],
  ['resource:harvest:sacred-crystallised-lifeforce', ['lifeforce:sacred', 'lifeforce:sacred-crystallised-lifeforce', 'currency:sacred-crystallised-lifeforce', 'harvest:sacred-lifeforce']],
  ['lifeforce:sacred', ['resource:harvest:sacred-crystallised-lifeforce', 'lifeforce:sacred-crystallised-lifeforce']],
  ['currency:veiled-chaos-orb', ['currency:veiled-chaos', 'veiled:chaos']],
  ['currency:veiled-chaos', ['currency:veiled-chaos-orb']],
  ['currency:veiled-exalted-orb', ['currency:veiled-exalted', 'veiled:exalted']],
  ['currency:veiled-exalted', ['currency:veiled-exalted-orb']],
  ['currency:orb-of-conflict', ['currency:conflict', 'eldritch:conflict']],
  ['currency:orb-of-dominance', ['currency:dominance', 'influence:orb-of-dominance']],
  ['currency:awakeners-orb', ['currency:awakener', 'influence:awakeners-orb']],
  ['beast:the-black-morrigan', ['beast:black-morrigan']]
])

const CANONICAL_RESOURCE_LABELS = new Map([
  ['currency:chaos', '混沌石'],
  ['currency:divine', '神圣石'],
  ['currency:exalted', '崇高石'],
  ['currency:alteration', '改造石'],
  ['currency:augmentation', '增幅石'],
  ['currency:regal', '富豪石'],
  ['currency:alchemy', '点金石'],
  ['currency:scouring', '重铸石'],
  ['currency:transmutation', '蜕变石'],
  ['currency:annulment', '剥离石'],
  ['currency:sacred', '圣玉'],
  ['currency:blessed', '祝福石'],
  ['currency:fracturing', '破溃宝珠'],
  ['currency:foulborn-augmentation', '秽生增幅石'],
  ['currency:foulborn-regal', '秽生富豪石'],
  ['currency:foulborn-exalted', '秽生崇高石'],
  ['currency:veiled-chaos-orb', '加密混沌石'],
  ['currency:veiled-exalted-orb', '加密崇高石'],
  ['currency:orb-of-dominance', '统御宝珠'],
  ['currency:awakeners-orb', '觉醒者之石'],
  ['currency:orb-of-conflict', '冲突石'],
  ['currency:eldritch-chaos', '古灵混沌石'],
  ['currency:eldritch-exalted', '古灵崇高石'],
  ['currency:eldritch-annulment', '古灵无效石'],
  ['resource:harvest:wild-crystallised-lifeforce', '狂野紫晶命能'],
  ['resource:harvest:vivid-crystallised-lifeforce', '活性黄晶命能'],
  ['resource:harvest:primal-crystallised-lifeforce', '原始蓝晶命能'],
  ['resource:harvest:sacred-crystallised-lifeforce', '神圣白晶命能'],
  ['beast:wild-bristle-matron', '荒野鬃毛母兽'],
  ['beast:craicic-chimeral', '深海奇美拉'],
  ['beast:farric-wolf-alpha', '大地狼首领'],
  ['beast:farric-lynx-alpha', '大地山猫首领']
])

export function createFastRng(seed = 0x9e3779b9) {
  let state = (Number(seed) >>> 0) || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x100000000
  }
}

export function canonicalResourceId(resourceId, resourceName = '') {
  const id = String(resourceId || '').trim()
  const nameKey = String(resourceName || '').trim().toLowerCase()
  if (id.startsWith('resource:') && !id.startsWith('resource:harvest:')) {
    const byName = RESOURCE_NAME_TO_CANONICAL.get(nameKey)
    if (byName) return byName
  }
  if (!id && nameKey) {
    return RESOURCE_NAME_TO_CANONICAL.get(nameKey) || id
  }
  if (RESOURCE_NAME_TO_CANONICAL.has(nameKey) && id.startsWith('resource:harvest:')) {
    return RESOURCE_NAME_TO_CANONICAL.get(nameKey)
  }
  return id
}

export function canonicalResourceName(resourceId, fallbackName = '') {
  return fallbackName || CANONICAL_RESOURCE_LABELS.get(resourceId) || resourceId
}

export function inferResourceCategory(resourceId) {
  const id = String(resourceId || '')
  if (id.startsWith('base:')) return 'base'
  if (id.startsWith('essence:')) return 'essence'
  if (id.startsWith('fossil:')) return 'fossil'
  if (id.startsWith('resonator:')) return 'resonator'
  if (id.startsWith('beast:')) return 'beast'
  if (id.startsWith('resource:harvest:') || id.startsWith('lifeforce:') || id.startsWith('harvest:')) return 'harvest'
  if (id.includes('eldritch') || id === 'currency:orb-of-conflict') return 'eldritch'
  if (
    id === 'currency:orb-of-dominance'
    || id === 'currency:awakeners-orb'
    || id.endsWith('-exalted') && ['crusader', 'redeemer', 'hunter', 'warlord'].some((inf) => id.includes(inf))
  ) {
    return 'influence'
  }
  return 'currency'
}

export function resolveUnitChaos(resourceId, resourceName = '', priceMap = {}, priceSources = null) {
  if (!priceMap || typeof priceMap !== 'object') {
    return { valid: false, unitChaos: null, resolvedId: resourceId, priceSource: 'missing' }
  }
  const canonicalId = canonicalResourceId(resourceId, resourceName)
  const candidates = [
    resourceId,
    canonicalId,
    ...(RESOURCE_CROSS_ALIASES.get(canonicalId) ?? []),
    ...(RESOURCE_CROSS_ALIASES.get(resourceId) ?? [])
  ].filter(Boolean)

  for (const key of candidates) {
    const val = Number(priceMap[key])
    if (Number.isFinite(val) && val > 0) {
      return {
        valid: true,
        unitChaos: val,
        resolvedId: canonicalId || key,
        priceSource: priceSources?.[key] || priceSources?.[canonicalId] || 'snapshot'
      }
    }
  }

  if (canonicalId === 'currency:chaos' && Object.keys(priceMap).length > 0) {
    return { valid: true, unitChaos: 1, resolvedId: 'currency:chaos', priceSource: 'fixed' }
  }

  return {
    valid: false,
    unitChaos: null,
    resolvedId: canonicalId || resourceId,
    priceSource: 'missing'
  }
}

export function sumCosts(costLists) {
  const acc = new Map()
  for (const entry of (costLists || []).flat()) {
    if (!entry) continue
    const amount = Number(entry.amount) || 0
    if (!(amount > 0)) continue
    const id = canonicalResourceId(entry.resourceId, entry.resourceName)
    const existing = acc.get(id)
    if (existing) {
      existing.amount += amount
    } else {
      acc.set(id, {
        resourceId: id,
        resourceName: canonicalResourceName(id, entry.resourceName),
        amount,
        ...(entry.priceSource ? { priceSource: entry.priceSource } : {}),
        ...(Number.isFinite(entry.fixedUnitChaos) ? { fixedUnitChaos: entry.fixedUnitChaos } : {})
      })
    }
  }
  return [...acc.values()]
}

export function scaleCosts(costs, factor) {
  const mult = Number(factor) || 0
  if (!(mult > 0)) return []
  return (costs || []).map((entry) => ({
    ...entry,
    amount: (Number(entry.amount) || 0) * mult
  }))
}

export function priceCostList(costs, priceMap = {}, priceSources = null) {
  const merged = sumCosts([costs])
  const missing = []
  const details = []
  let totalChaos = 0

  for (const entry of merged) {
    if (Number.isFinite(entry.fixedUnitChaos) && entry.fixedUnitChaos >= 0) {
      const subtotalChaos = entry.amount * entry.fixedUnitChaos
      totalChaos += subtotalChaos
      details.push({
        resourceId: entry.resourceId,
        resourceName: entry.resourceName,
        category: inferResourceCategory(entry.resourceId),
        expectedAmount: entry.amount,
        unitChaos: entry.fixedUnitChaos,
        subtotalChaos,
        priceSource: entry.priceSource || 'override'
      })
      continue
    }

    const resolved = resolveUnitChaos(entry.resourceId, entry.resourceName, priceMap, priceSources)
    if (!resolved.valid) {
      missing.push({
        resourceId: resolved.resolvedId,
        resourceName: translateResourceNameToCn(canonicalResourceName(resolved.resolvedId, entry.resourceName))
      })
      continue
    }
    const subtotalChaos = entry.amount * resolved.unitChaos
    totalChaos += subtotalChaos
    details.push({
      resourceId: resolved.resolvedId,
      resourceName: canonicalResourceName(resolved.resolvedId, entry.resourceName),
      category: inferResourceCategory(resolved.resolvedId),
      expectedAmount: entry.amount,
      unitChaos: resolved.unitChaos,
      subtotalChaos,
      priceSource: entry.priceSource || resolved.priceSource || 'snapshot'
    })
  }

  return {
    valid: missing.length === 0,
    totalChaos,
    missing,
    details
  }
}

export function resolve330MetaCraftCost(metaId, base) {
  const benchDefs = actionProviders.BENCH_META_CRAFTS ?? []
  const definition = benchDefs.find((entry) => entry.id === metaId)
  if (definition && typeof actionProviders.metaCraftCostForBase === 'function') {
    const dynamicCost = actionProviders.metaCraftCostForBase(definition, base)
    if (Array.isArray(dynamicCost) && dynamicCost.length) {
      return sumCosts([dynamicCost])
    }
  }

  if (metaId === 'lock-1-prefix' || metaId === 'lock-1-suffix') {
    return [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: 1 }]
  }
  if (metaId === 'lock-2-prefixes' || metaId === 'lock-2-suffixes' || metaId === 'multimod') {
    return [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: 2 }]
  }
  if (metaId === 'cannot-roll-attack' || metaId === 'cannot-roll-caster') {
    return [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: 1 }]
  }
  if (metaId === 'lock-prefixes' || metaId === 'lock-suffixes') {
    const itemClass = base?.itemClass || ''
    if (WEAPON_ITEM_CLASSES.has(itemClass)) {
      return [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:sacred', resourceName: '圣玉', amount: 1 }
      ]
    }
    if (ARMOUR_SHIELD_QUIVER_CLASSES.has(itemClass)) {
      return [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:blessed', resourceName: '祝福石', amount: 4 }
      ]
    }
    if (JEWELLERY_CLASSES.has(itemClass)) {
      return [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:exalted', resourceName: '崇高石', amount: 8 }
      ]
    }
    return [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 }]
  }
  return [{ resourceId: 'currency:divine', resourceName: '神圣石', amount: 2 }]
}

export function apply330FoulbornFilter(entries) {
  if (typeof actionProviders.foulbornTierFilter === 'function') {
    return actionProviders.foulbornTierFilter(entries)
  }
  const byMod = new Map()
  for (const entry of entries || []) {
    const id = entry.modifier.id
    let list = byMod.get(id)
    if (!list) {
      list = []
      byMod.set(id, list)
    }
    list.push(entry)
  }
  const kept = new Set()
  for (const list of byMod.values()) {
    const sorted = [...list].sort((a, b) => a.tier.tier - b.tier.tier)
    const n = sorted.length
    const k = n <= 6 ? Math.ceil(n / 2) : Math.floor(n / 2) + 1
    for (let i = 0; i < Math.min(n, k); i += 1) {
      kept.add(sorted[i])
    }
  }
  return (entries || []).filter((entry) => kept.has(entry))
}

function scopedModifiersForBase(dataset, base) {
  if (base?.modifierProfileId) {
    const scoped = getModifiersByProfileId(dataset, base.modifierProfileId)
    const defaults = base.modifierProfileId === 'default' ? [] : getModifiersByProfileId(dataset, 'default')
    if (scoped.length || defaults.length) {
      return defaults.length ? [...scoped, ...defaults] : scoped
    }
  }
  return dataset.modifiers ?? []
}

const benchBlockRawCache = new WeakMap()

const statEffectKeyCache = new Map()

export function normalizeStatEffectKey(text) {
  const raw = String(text || '')
  const cached = statEffectKeyCache.get(raw)
  if (cached !== undefined) return cached
  const normalized = raw
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/\r\n/g, '\n')
    .replace(/\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?\s*[—–]\s*[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\+#/g, '#')
    .replace(/#+/g, '#')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  if (statEffectKeyCache.size < 8192) statEffectKeyCache.set(raw, normalized)
  return normalized
}

const DUAL_STAT_TEMPLATE_EXPANSIONS = Object.freeze({
  '#% 火焰与冰霜抗性': ['#% 火焰抗性', '#% 冰霜抗性'],
  '#% 冰霜与闪电抗性': ['#% 冰霜抗性', '#% 闪电抗性'],
  '#% 火焰与闪电抗性': ['#% 火焰抗性', '#% 闪电抗性'],
  '#% 火焰与混沌抗性': ['#% 火焰抗性', '#% 混沌抗性'],
  '#% 冰霜与混沌抗性': ['#% 冰霜抗性', '#% 混沌抗性'],
  '#% 闪电与混沌抗性': ['#% 闪电抗性', '#% 混沌抗性'],
  '#% 全元素抗性': ['#% 火焰抗性', '#% 冰霜抗性', '#% 闪电抗性'],
  '# 力量和敏捷': ['# 力量', '# 敏捷'],
  '# 力量与敏捷': ['# 力量', '# 敏捷'],
  '# 力量和智慧': ['# 力量', '# 智慧'],
  '# 力量与智慧': ['# 力量', '# 智慧'],
  '# 敏捷与智慧': ['# 敏捷', '# 智慧'],
  '# 敏捷和智慧': ['# 敏捷', '# 智慧'],
  '# 全属性': ['# 力量', '# 敏捷', '# 智慧']
})

export function areSplitMergedTemplatesEquivalent(tplA, tplB) {
  if (!tplA || !tplB) return false
  if (tplA === tplB) return true
  const linesA = tplA.split('\n')
  const linesB = tplB.split('\n')
  let single = null
  let pair = null
  if (linesA.length === 1 && linesB.length === 2) {
    single = linesA[0]
    pair = linesB
  } else if (linesA.length === 2 && linesB.length === 1) {
    single = linesB[0]
    pair = linesA
  } else {
    return false
  }
  const [l1, l2] = pair
  if (!l1 || !l2 || l1 === l2) return false
  let preLen = 0
  const minLen = Math.min(l1.length, l2.length)
  while (preLen < minLen && l1[preLen] === l2[preLen]) preLen += 1
  let sufLen = 0
  while (sufLen < minLen - preLen && l1[l1.length - 1 - sufLen] === l2[l2.length - 1 - sufLen]) sufLen += 1
  const pre = l1.slice(0, preLen)
  const suf = sufLen > 0 ? l1.slice(l1.length - sufLen) : ''
  const m1 = l1.slice(preLen, l1.length - sufLen)
  const m2 = l2.slice(preLen, l2.length - sufLen)
  if (!m1 || !m2) return false
  return (
    single === `${pre}${m1}和${m2}${suf}`
    || single === `${pre}${m1}与${m2}${suf}`
    || single === `${pre}${m2}和${m1}${suf}`
    || single === `${pre}${m2}与${m1}${suf}`
  )
}

export function valuesMeetThresholdEquivalent(actualValues, requiredValues) {
  const a = Array.isArray(actualValues) ? actualValues : []
  const r = Array.isArray(requiredValues) ? requiredValues : []
  if (a.length === r.length) return valuesMeetThreshold(a, r)
  if (a.length === 1 && r.length === 2) {
    return valuesMeetThreshold([a[0]], [r[0]]) && valuesMeetThreshold([a[0]], [r[1]])
  }
  if (a.length === 2 && r.length === 1) {
    return valuesMeetThreshold([a[0]], [r[0]]) && valuesMeetThreshold([a[1]], [r[0]])
  }
  return false
}

export function expandDualStatEffects(text, values = []) {
  const tpl = normalizeStatEffectKey(text)
  const expanded = DUAL_STAT_TEMPLATE_EXPANSIONS[tpl]
  if (!expanded || !Array.isArray(values) || values.length !== 1) return []
  return expanded.map((effectTemplate) => ({
    effectTemplate,
    values
  }))
}

export function findDualStatBenchCraftsForPair(dataset, base, itemLevel, specA, specB, priceMap = {}) {
  if (!base || !specA || !specB || specA.affixType !== specB.affixType) return []
  const matches = []
  for (const mod of (dataset.modifiers ?? [])) {
    if (mod.affixType !== specA.affixType || !mod.craftedOptions?.length) continue
    for (const option of mod.craftedOptions) {
      if (!craftedOptionMatchesBase(option, base)) continue
      const comps = expandDualStatEffects(option.text, option.values)
      if (!comps.length) continue
      const satA = comps.some((c) => c.effectTemplate === specA.effectTemplate && (specA.anyTier || valuesMeetThreshold(c.values, specA.requiredValues)))
      const satB = comps.some((c) => c.effectTemplate === specB.effectTemplate && (specB.anyTier || valuesMeetThreshold(c.values, specB.requiredValues)))
      if (!satA || !satB) continue
      const cost = sumCosts([option.cost])
      const priced = priceCostList(cost, priceMap)
      matches.push({
        modifier: mod,
        option,
        cost,
        chaosCost: priced.valid ? priced.totalChaos : Infinity,
        pricedValid: priced.valid
      })
    }
  }
  matches.sort((a, b) => a.chaosCost - b.chaosCost || (a.option.tier - b.option.tier))
  return matches
}

export function resolveExplicitTargetSpec(dataset, base, itemLevel, target, priceMap = {}, options = {}) {
  const anyTier = Boolean(options?.anyTier || target?.anyTier)
  const aspectId = String(target?.goalId || target?.modifierId || target?.minTierId || '')
  if (aspectId.startsWith('beast-aspect:')) {
    const parts = aspectId.split(':')
    const aspect = parts[1]
    const requestedLevel = Number(String(target?.minTierId || aspectId).split(':')[2]) || Number(parts[2]) || 20
    const level = anyTier ? 20 : requestedLevel
    const recipe = BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect && entry.level === level)
      || BEAST_ASPECT_RECIPES.find((entry) => entry.aspect === aspect)
    if (!recipe) return null
    return {
      id: target.id || aspectId,
      goalId: `beast-aspect:${recipe.aspect}:${recipe.level}`,
      modifierId: `beast-aspect:${recipe.aspect}:${recipe.level}`,
      minTierId: `beast-aspect:${recipe.aspect}:${recipe.level}`,
      anyTier,
      resolvedItemLevel: itemLevel,
      isAspect: true,
      aspectRecipe: recipe,
      affixType: 'suffix',
      groupId: 'beast-aspect',
      equivalentGroupIds: ['beast-aspect'],
      name: recipe.label,
      tierName: anyTier ? '任意等级' : `等级 ${recipe.level}`,
      text: recipe.effect,
      requiredValues: [{ min: recipe.level, max: recipe.level }],
      effectTemplate: normalizeStatEffectKey(recipe.effect),
      influences: [],
      optionalInfluences: [],
      alternativeInfluences: [],
      canSatisfyWithoutInfluence: true,
      tags: ['aspect'],
      isElevated: false,
      isVeiledOnly: false,
      isFracturedOnSource: Boolean(target.isFracturedOnSource),
      isCraftedOnSource: false,
      qualifyingBenchOption: null,
      matchingEssences: [],
      providerChannels: ['野兽'],
      modifier: null,
      canonicalNaturalModifier: null,
      requiredTier: null
    }
  }

  const rawModifier = findModifierById(dataset, target?.modifierId)
    ?? findModifierByGoalId(dataset, target?.goalId)
    ?? (target?.minTierId ? findTierById(dataset, target.minTierId)?.modifier : null)
  if (!rawModifier) return null

  const scopedMods = base ? scopedModifiersForBase(dataset, base) : (dataset.modifiers ?? [])
  const rawTpl = normalizeStatEffectKey(rawModifier.effectKey || rawModifier.tiers?.[0]?.text || rawModifier.craftedOptions?.[0]?.text)
  let requiredTier = rawModifier.tiers.find((entry) => entry.id === target.minTierId)
    ?? rawModifier.craftedOptions?.find((entry) => entry.id === target.minTierId || entry.optionId === target.minTierId)
    ?? null
  if (!requiredTier && target?.minTierId) {
    const byId = findTierById(dataset, target.minTierId)
    if (byId?.tier) {
      requiredTier = byId.tier
    } else {
      for (const cand of (dataset.modifiers ?? [])) {
        if (cand.affixType !== rawModifier.affixType || !cand.craftedOptions?.length) continue
        const foundOpt = cand.craftedOptions.find((entry) => entry.id === target.minTierId || entry.optionId === target.minTierId)
        if (foundOpt) {
          requiredTier = foundOpt
          break
        }
      }
    }
  }
  if (!requiredTier) requiredTier = rawModifier.tiers[0] ?? rawModifier.craftedOptions?.[0] ?? null
  if (!requiredTier) return null

  const tierOwnerMod = (target?.minTierId && findTierById(dataset, target.minTierId)?.modifier) || rawModifier
  const anyTierCandidates = anyTier
    ? (rawModifier.tiers ?? []).filter((t) => Number(t.weight || 0) > 0)
    : []
  if (anyTier && anyTierCandidates.length > 0) {
    const spawnableAtIlvl = anyTierCandidates
      .filter((t) => Number(t.requiredLevel || 1) <= itemLevel)
      .sort((a, b) => (Number(a.requiredLevel || 1) - Number(b.requiredLevel || 1)) || ((Number(b.tier) || 0) - (Number(a.tier) || 0)))
    const lowestReqTier = [...anyTierCandidates]
      .sort((a, b) => (Number(a.requiredLevel || 1) - Number(b.requiredLevel || 1)) || ((Number(b.tier) || 0) - (Number(a.tier) || 0)))[0]
    requiredTier = spawnableAtIlvl[0] || lowestReqTier || requiredTier
  } else if (anyTier && rawModifier.craftedOptions?.length) {
    const cheapestCrafted = [...rawModifier.craftedOptions]
      .filter((opt) => !base || craftedOptionMatchesBase(opt, base))
      .sort((a, b) => (Number(a.requiredLevel || 1) - Number(b.requiredLevel || 1)) || ((Number(b.tier) || 0) - (Number(a.tier) || 0)))[0]
    if (cheapestCrafted) requiredTier = cheapestCrafted
  }

  const requiredValues = structuredClone(requiredTier.values ?? [])
  const effectTemplate = normalizeStatEffectKey(rawModifier.effectKey || requiredTier.text) || rawTpl
  const hasAnyNonElevatedTier = (tierOwnerMod.tiers ?? []).some((t) => Number(t.weight || 0) > 0)
  const isElevated = Boolean(
    (!anyTier || !hasAnyNonElevatedTier)
    && tierOwnerMod.influences?.length
    && requiredTier.tier === 1
    && Number(requiredTier.weight) === 0
    && DOMINANCE_ITEM_CLASSES.includes(base?.itemClass)
  )

  const normalVariant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }

  // Effect-First Discovery: find ALL modifiers on this base providing the exact same effectTemplate across ALL sources!
  // P1-3c: Also include same-group split/merged equivalent templates (e.g. 2-line crafted minion atk/cast speed <-> 1-line natural merged)!
  const isEquivalentCandMod = (cand, candTpl) => (
    cand.goalId === rawModifier.goalId
    || candTpl === effectTemplate
    || Boolean(cand.groupId && rawModifier.groupId && cand.groupId === rawModifier.groupId && areSplitMergedTemplatesEquivalent(candTpl, effectTemplate))
  )

  const sameEffectMods = scopedMods.filter((cand) => {
    if (cand.affixType !== rawModifier.affixType) return false
    const candTpl = normalizeStatEffectKey(cand.effectKey || cand.tiers?.[0]?.text || cand.craftedOptions?.[0]?.text)
    return isEquivalentCandMod(cand, candTpl)
  })

  // Find cheapest qualifying bench craft option (exact same effect, split/merged same-group, OR dual-stat bench craft!)
  const benchCandidates = []
  const seenBenchKey = new Set()
  const collectBench = (mod, isDualMatch = false) => {
    for (const option of mod.craftedOptions ?? []) {
      if (base && !craftedOptionMatchesBase(option, base)) continue
      const key = `${mod.id}:${option.id || option.optionId || option.text}`
      if (seenBenchKey.has(key)) continue
      let ok = false
      if (!isDualMatch) {
        ok = anyTier ? true : valuesMeetThresholdEquivalent(option.values, requiredValues)
      } else {
        const comps = expandDualStatEffects(option.text, option.values)
        ok = comps.some((c) => c.effectTemplate === effectTemplate && (anyTier || valuesMeetThreshold(c.values, requiredValues)))
      }
      if (!ok) continue
      seenBenchKey.add(key)
      const localizedOptionText = translateAffixTextToCn(option.text || '') || option.text
      const priced = priceCostList(option.cost, priceMap)
      benchCandidates.push({
        modifier: mod,
        option: {
          ...option,
          rawText: option.text,
          text: localizedOptionText
        },
        cost: sumCosts([option.cost]),
        chaosCost: priced.valid ? priced.totalChaos : Infinity,
        pricedValid: priced.valid,
        isDualMatch
      })
    }
  }
  collectBench(rawModifier, false)
  for (const other of (dataset.modifiers ?? [])) {
    if (other === rawModifier || other.affixType !== rawModifier.affixType || !other.craftedOptions?.length) continue
    const otherTpl = normalizeStatEffectKey(other.effectKey || other.tiers?.[0]?.text || other.craftedOptions?.[0]?.text)
    if (isEquivalentCandMod(other, otherTpl)) {
      collectBench(other, false)
    } else if (DUAL_STAT_TEMPLATE_EXPANSIONS[otherTpl]?.includes(effectTemplate)) {
      collectBench(other, true)
    }
  }
  benchCandidates.sort((a, b) => {
    if (a.isDualMatch !== b.isDualMatch) return a.isDualMatch ? 1 : -1
    return a.chaosCost - b.chaosCost || (a.option.tier - b.option.tier)
  })
  const qualifyingBenchOption = benchCandidates[0] || null

  // Find ALL matching essences on this base (ALWAYS check normal base — never restrict by source influence!)
  const matchingEssences = []
  if (base) {
    for (const essMod of scopedMods) {
      if (essMod.source !== 'essence' || essMod.affixType !== rawModifier.affixType) continue
      if (!modifierMatchesBase(essMod, base, normalVariant)) continue
      const essTpl = normalizeStatEffectKey(essMod.effectKey || essMod.tiers?.[0]?.text)
      if (!isEquivalentCandMod(essMod, essTpl)) continue
      for (const tier of essMod.tiers ?? []) {
        if (!tier.sourceItem) continue
        if (Number(tier.sourceItem.minimumItemLevel || 1) > itemLevel) continue
        if (!anyTier && !valuesMeetThresholdEquivalent(tier.values, requiredValues)) continue
        const cnEssenceName = translateResourceNameToCn(tier.sourceItem.name) || tier.sourceItem.name
        const cnTierText = translateAffixTextToCn(tier.text || '') || tier.text
        const cost = [{ resourceId: `essence:${tier.sourceItem.id}`, resourceName: cnEssenceName, amount: 1 }]
        const priced = priceCostList(cost, priceMap)
        matchingEssences.push({
          essenceId: tier.sourceItem.id,
          essenceName: cnEssenceName,
          rawEssenceName: tier.sourceItem.name,
          essenceTier: tier.sourceItem.tier,
          canReforgeRare: Boolean(tier.sourceItem.canReforgeRare),
          randomModifierLevelCap: tier.sourceItem.randomModifierLevelCap ?? null,
          modifier: essMod,
          tier: {
            ...tier,
            rawText: tier.text,
            text: cnTierText
          },
          cost,
          chaosCost: priced.valid ? priced.totalChaos : Infinity,
          pricedValid: priced.valid
        })
      }
    }
    matchingEssences.sort((a, b) => {
      if (a.canReforgeRare !== b.canReforgeRare) return a.canReforgeRare ? -1 : 1
      return a.chaosCost - b.chaosCost || b.essenceTier - a.essenceTier
    })
  }

  // Scan ALL natural / delve / influenced pools independently to separate:
  // (1) Non-influenced natural/delve fulfillment (works on clean/fractured/eldritch bases!)
  // (2) Influenced fulfillment by influence (discovers alternative influences too!)
  let hasNonInfluencedNatural = false
  let nonInfluencedWeight = 0
  let totalNormalSideWeight = 0
  let canonicalNaturalModifier = null
  const qualifyingInfluenceSet = new Set()
  const influencedWeightByInf = new Map()

  if (base) {
    for (const cand of scopedMods) {
      if (cand.affixType !== rawModifier.affixType) continue
      if (!['natural', 'delve'].includes(cand.source)) continue
      const candInfs = cand.influences ?? []
      const candTpl = normalizeStatEffectKey(cand.effectKey || cand.tiers?.[0]?.text)
      const sameStat = isEquivalentCandMod(cand, candTpl)

      if (candInfs.length === 0) {
        if (!modifierCanSpawn(cand, base, itemLevel, normalVariant)) continue
        for (const tier of cand.tiers ?? []) {
          if (tier.requiredLevel <= itemLevel && tier.weight > 0) {
            totalNormalSideWeight += tier.weight
            if (sameStat && (anyTier || valuesMeetThresholdEquivalent(tier.values, requiredValues))) {
              hasNonInfluencedNatural = true
              nonInfluencedWeight += tier.weight
              if (cand.source === 'natural' && !canonicalNaturalModifier) {
                canonicalNaturalModifier = cand
              }
            }
          }
        }
      } else if (sameStat) {
        for (const inf of candInfs) {
          const infVar = { kind: 'influenced', influences: [inf], fracturedTierId: null, implicits: [] }
          if (!modifierCanSpawn(cand, base, itemLevel, infVar)) continue
          for (const tier of cand.tiers ?? []) {
            const elevOk = isElevated && tier.tier === 1 && Number(tier.weight) === 0
              && (cand.tiers ?? []).some((t2) => t2.tier === 2 && t2.requiredLevel <= itemLevel)
            if ((tier.requiredLevel <= itemLevel && tier.weight > 0) || elevOk) {
              if (anyTier || valuesMeetThresholdEquivalent(tier.values, requiredValues)) {
                qualifyingInfluenceSet.add(inf)
                influencedWeightByInf.set(inf, (influencedWeightByInf.get(inf) || 0) + Math.max(0, Number(tier.weight) || 0))
              }
            }
          }
        }
      }
    }
  }

  // Check if any non-syndicate veiled modifier can unveil this effect on a normal base at >= requiredValues
  let hasVeiledUnveil = false
  const matchingVeiledModifiers = []
  if (base) {
    for (const cand of scopedMods) {
      if (cand.source !== 'veiled' || cand.affixType !== rawModifier.affixType) continue
      if (!modifierMatchesBase(cand, base, normalVariant)) continue
      const candTpl = normalizeStatEffectKey(cand.effectKey || cand.tiers?.[0]?.text)
      const sameStat = isEquivalentCandMod(cand, candTpl)
      if (!sameStat) continue
      const tiers = (cand.tiers ?? []).filter(
        (tier) => tier.requiredLevel <= itemLevel && tier.weight > 0 && !isSyndicateMemberVeiledEntry(cand, tier) && (anyTier || valuesMeetThresholdEquivalent(tier.values, requiredValues))
      )
      if (tiers.length) {
        hasVeiledUnveil = true
        matchingVeiledModifiers.push({ modifier: cand, tiers })
      }
    }
  }

  // Effect-First Influence Resolution:
  // If ANY non-influenced source (natural/delve/essence/veiled/bench) can satisfy the threshold on a normal base,
  // DO NOT lock this target to an influence! (Unlocks normal bases, Eldritch currencies, Fracturing, Harvest Aug!)
  const canSatisfyWithoutInfluence = !isElevated && (
    hasNonInfluencedNatural
    || hasVeiledUnveil
    || matchingEssences.length > 0
    || Boolean(qualifyingBenchOption)
  )
  const alternativeInfluences = [...qualifyingInfluenceSet]
  let resolvedInfluences = []
  if (!canSatisfyWithoutInfluence) {
    if (alternativeInfluences.length > 0) {
      const origInf = rawModifier.influences?.[0]
      resolvedInfluences = origInf && alternativeInfluences.includes(origInf)
        ? [origInf]
        : [alternativeInfluences[0]]
    } else if (rawModifier.influences?.length) {
      resolvedInfluences = [...rawModifier.influences]
    }
  }

  const hasNaturalRoll = hasNonInfluencedNatural || (!canSatisfyWithoutInfluence && qualifyingInfluenceSet.size > 0 && !isElevated)
  const naturalWeight = hasNonInfluencedNatural
    ? nonInfluencedWeight
    : (resolvedInfluences.length ? (influencedWeightByInf.get(resolvedInfluences[0]) || 0) : 0)

  // Promote canonical natural modifier when the pasted/selected source was essence/crafted/delve/influenced
  // but an identical-effect natural non-influenced modifier exists on this base!
  const effectiveModifier = (canSatisfyWithoutInfluence && canonicalNaturalModifier)
    ? canonicalNaturalModifier
    : rawModifier
  const equivalentGroupIds = [...new Set([
    effectiveModifier.groupId,
    rawModifier.groupId,
    ...sameEffectMods.map((m) => m.groupId)
  ].filter(Boolean))]

  // Union tags across ALL equivalent modifiers (so Essence/Crafted targets still carry Harvest/Fossil tags!)
  const allTags = [...new Set([
    ...(effectiveModifier.tags ?? []),
    ...(rawModifier.tags ?? []),
    ...sameEffectMods.filter((m) => !m.influences?.length || !canSatisfyWithoutInfluence).flatMap((m) => m.tags ?? []),
    ...(requiredTier.displayTags ?? []).map((entry) => entry.id)
  ])].filter(Boolean)

  const providerChannels = []
  if (hasNonInfluencedNatural) providerChannels.push('自然')
  if (matchingEssences.length) providerChannels.push('精华')
  if (hasVeiledUnveil) providerChannels.push('隐匿')
  if (qualifyingBenchOption) providerChannels.push('工艺')
  if (alternativeInfluences.length && (!canSatisfyWithoutInfluence || isElevated)) providerChannels.push('势力')

  const isPureCraftedOnly = Boolean(qualifyingBenchOption) && !isElevated && !hasNaturalRoll && !hasVeiledUnveil && !matchingEssences.length
  const localizedTierText = translateAffixTextToCn(requiredTier.text || effectiveModifier.effectKey || effectiveModifier.name || '')
    || requiredTier.text
    || effectiveModifier.name
  const rawLocalizedDisplayName = String(localizedTierText || effectiveModifier.name || '')
    .replace(/\r?\n/g, ' / ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const localizedDisplayName = anyTier
    ? (stripSingleTierNumericRange(rawLocalizedDisplayName) || rawLocalizedDisplayName)
    : rawLocalizedDisplayName
  const cleanTierTag = anyTier ? '任意 T 级' : formatCleanTierTag(requiredTier.name, requiredTier.tier, { isElevated })

  return {
    id: target.id || `${effectiveModifier.goalId}:${requiredTier.id}`,
    goalId: effectiveModifier.goalId,
    modifierId: effectiveModifier.id,
    sourceModifierId: rawModifier.id,
    minTierId: requiredTier.id,
    originalMinTierId: target?.minTierId || requiredTier.id,
    anyTier,
    resolvedItemLevel: itemLevel,
    isAspect: false,
    aspectRecipe: null,
    affixType: effectiveModifier.affixType,
    groupId: effectiveModifier.groupId,
    equivalentGroupIds,
    name: localizedDisplayName,
    rawName: effectiveModifier.name,
    tierName: cleanTierTag,
    rawTierName: requiredTier.name || `T${requiredTier.tier}`,
    tierNumber: Number(requiredTier.tier) || 1,
    text: localizedTierText,
    rawText: requiredTier.text,
    requiredValues,
    effectTemplate,
    influences: resolvedInfluences,
    optionalInfluences: alternativeInfluences,
    alternativeInfluences: canSatisfyWithoutInfluence ? [] : alternativeInfluences,
    canSatisfyWithoutInfluence,
    tags: allTags,
    source: effectiveModifier.source,
    isElevated,
    hasNaturalRoll,
    naturalWeight,
    naturalShare: totalNormalSideWeight > 0 ? naturalWeight / totalNormalSideWeight : 0,
    hasVeiledUnveil,
    matchingVeiledModifiers,
    isVeiledOnly: hasVeiledUnveil && !hasNaturalRoll && !matchingEssences.length && !qualifyingBenchOption,
    isDropOnly: !isElevated && !hasNaturalRoll && !hasVeiledUnveil && !matchingEssences.length && !qualifyingBenchOption,
    isFracturedOnSource: Boolean(target.isFracturedOnSource),
    isCraftedOnSource: Boolean(isPureCraftedOnly),
    qualifyingBenchOption,
    matchingEssences,
    providerChannels,
    modifier: effectiveModifier,
    canonicalNaturalModifier,
    requiredTier
  }
}

export function entrySatisfiesTargetSpec(modifier, tier, spec) {
  if (!modifier || !tier || !spec) return false
  if (spec.isAspect) return false
  if (modifier.affixType !== spec.affixType) return false
  const sameGoal = modifier.goalId === spec.goalId
    || modifier.id === spec.modifierId
    || (spec.sourceModifierId && modifier.id === spec.sourceModifierId)
  const candTpl = normalizeStatEffectKey(modifier.effectKey || tier.text)
  const sameSplitMerged = Boolean(
    modifier.groupId
    && spec.groupId
    && modifier.groupId === spec.groupId
    && areSplitMergedTemplatesEquivalent(candTpl, spec.effectTemplate)
  )
  const sameEffect = sameGoal || candTpl === spec.effectTemplate || sameSplitMerged
  if (sameEffect) {
    if (spec.anyTier) return true
    return valuesMeetThresholdEquivalent(tier.values ?? [], spec.requiredValues)
  }
  // Dual-stat / hybrid crafted or unveiled affixes (e.g. "+(13-15)% 火焰与混沌抗性", "+(17-20)% 火焰与冰霜抗性")
  if (modifier.source === 'crafted' || modifier.source === 'veiled') {
    const comps = expandDualStatEffects(tier.text || modifier.effectKey, tier.values ?? [])
    return comps.some((c) => c.effectTemplate === spec.effectTemplate && (spec.anyTier || valuesMeetThreshold(c.values, spec.requiredValues)))
  }
  return false
}

export function affixSatisfiesTargetSpec(affix, spec, dataset) {
  if (!affix || !spec) return false
  if (affix._modifier && affix._tier && !spec.isAspect) {
    return entrySatisfiesTargetSpec(affix._modifier, affix._tier, spec)
  }
  if (spec.isAspect) {
    if (affix.groupId !== 'beast-aspect') return false
    const parts = String(affix.modifierId || affix.goalId || '').split(':')
    if (parts[1] !== spec.aspectRecipe.aspect) return false
    if (spec.anyTier) return true
    const level = Number(parts[2]) || 0
    return level >= spec.aspectRecipe.level
  }
  if (affix.affixType && affix.affixType !== spec.affixType) return false
  const mod = findModifierById(dataset, affix.modifierId) ?? findModifierByGoalId(dataset, affix.goalId)
  if (mod) {
    const tier = mod.tiers.find((entry) => entry.id === affix.tierId)
      ?? mod.craftedOptions?.find((entry) => entry.id === affix.tierId || entry.optionId === affix.optionId)
    if (tier) return entrySatisfiesTargetSpec(mod, tier, spec)
  }
  if (Array.isArray(affix.valueRanges) && affix.valueRanges.length) {
    const sameId = affix.goalId === spec.goalId
      || affix.modifierId === spec.modifierId
      || (spec.sourceModifierId && affix.modifierId === spec.sourceModifierId)
    const affixTpl = normalizeStatEffectKey(affix.text || affix.rolledText)
    const sameSplitMerged = Boolean(
      affix.groupId
      && spec.groupId
      && affix.groupId === spec.groupId
      && areSplitMergedTemplatesEquivalent(affixTpl, spec.effectTemplate)
    )
    const sameText = sameId || affixTpl === spec.effectTemplate || sameSplitMerged
    if (sameText && (spec.anyTier || valuesMeetThresholdEquivalent(affix.valueRanges, spec.requiredValues))) return true
    if (affix.source === 'crafted' || affix.source === 'veiled') {
      const comps = expandDualStatEffects(affix.text || affix.rolledText, affix.valueRanges)
      if (comps.some((c) => c.effectTemplate === spec.effectTemplate && (spec.anyTier || valuesMeetThreshold(c.values, spec.requiredValues)))) {
        return true
      }
    }
  }
  return false
}

export function computeCombinedPoolAddProbability(
  dataset,
  base,
  itemLevel,
  variant,
  state,
  targetSpec,
  {
    forcedType = null,
    sources = ['natural'],
    tag = null,
    foulborn = false,
    influenceFilter = null,
    poolItemLevel = itemLevel,
    resolver = null
  } = {}
) {
  const maxPrefix = state.rarity === 'magic' ? 1 : base.maxAffixes.prefix
  const maxSuffix = state.rarity === 'magic' ? 1 : base.maxAffixes.suffix
  const openTypes = []
  if (state.prefixes.length < maxPrefix) openTypes.push('prefix')
  if (state.suffixes.length < maxSuffix) openTypes.push('suffix')
  if (!openTypes.length) return { probability: 0, hitWeight: 0, totalWeight: 0 }
  if (forcedType && !openTypes.includes(forcedType)) return { probability: 0, hitWeight: 0, totalWeight: 0 }
  const targetList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
  if (!targetList.length) return { probability: 0, hitWeight: 0, totalWeight: 0 }
  const targetSides = new Set(targetList.map((s) => s.affixType))
  if (!openTypes.some((t) => targetSides.has(t))) return { probability: 0, hitWeight: 0, totalWeight: 0 }

  const poolTransform = foulborn ? apply330FoulbornFilter : null
  let pool = resolver && poolItemLevel === itemLevel
    ? resolver(state, { sources, tag, affixType: forcedType, poolTransform })
    : eligibleModifierTiers(dataset, base, poolItemLevel, variant, state, { sources, tag, affixType: forcedType, poolTransform })

  pool = pool.filter((entry) => openTypes.includes(entry.modifier.affixType) && !blockedByRollMeta(state, entry.modifier))
  if (influenceFilter) {
    pool = pool.filter((entry) => entry.modifier.influences?.includes(influenceFilter))
  }
  if (!pool.length) return { probability: 0, hitWeight: 0, totalWeight: 0 }

  let totalWeight = 0
  let hitWeight = 0
  for (const entry of pool) {
    const w = Math.max(0, Number(entry.weight) || 0)
    totalWeight += w
    if (targetList.some((sp) => entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
      hitWeight += w
    }
  }
  return {
    probability: totalWeight > 0 ? hitWeight / totalWeight : 0,
    hitWeight,
    totalWeight
  }
}

export function listCandidateBlockingBenchCrafts(dataset, base, itemLevel, occupiedGroups, priceMap = {}) {
  let byBase = benchBlockRawCache.get(dataset)
  if (!byBase) {
    byBase = new Map()
    benchBlockRawCache.set(dataset, byBase)
  }
  const cacheKey = `${base.id}`
  let rawOptions = byBase.get(cacheKey)
  if (!rawOptions) {
    rawOptions = []
    for (const modifier of (dataset.modifiers ?? [])) {
      if (!modifier.craftedOptions?.length) continue
      for (const option of modifier.craftedOptions) {
        if (!craftedOptionMatchesBase(option, base)) continue
        if ((option.cost ?? []).some((c) => canonicalResourceId(c.resourceId, c.resourceName) === 'currency:divine')) continue
        rawOptions.push({ modifier, option, cost: sumCosts([option.cost]) })
      }
    }
    byBase.set(cacheKey, rawOptions)
  }

  const bestBySideAndGroup = new Map()
  for (const { modifier, option, cost } of rawOptions) {
    if (occupiedGroups.has(modifier.groupId)) continue
    const priced = priceCostList(cost, priceMap)
    if (!priced.valid || priced.totalChaos > 15) continue
    const key = `${modifier.affixType}:${modifier.groupId}`
    const prev = bestBySideAndGroup.get(key)
    if (!prev || priced.totalChaos < prev.chaosCost) {
      bestBySideAndGroup.set(key, {
        modifier,
        option,
        affixType: modifier.affixType,
        groupId: modifier.groupId,
        name: modifier.name,
        text: option.text,
        cost,
        chaosCost: priced.totalChaos
      })
    }
  }
  return [...bestBySideAndGroup.values()]
}

export function findOptimalBenchBlockForSlam(
  dataset,
  base,
  itemLevel,
  variant,
  state,
  targetSpec,
  priceMap,
  {
    slamCost = [],
    forcedType = null,
    sources = ['natural'],
    foulborn = false,
    influenceFilter = null,
    removeBlockAfter = false,
    resolver = null
  } = {}
) {
  const slamPriced = priceCostList(slamCost, priceMap)
  const slamChaos = slamPriced.valid ? slamPriced.totalChaos : 10
  const baseProb = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, state, targetSpec, {
    forcedType, sources, foulborn, influenceFilter, resolver
  })

  let best = {
    blockCraft: null,
    probability: baseProb.probability,
    unblockedProbability: baseProb.probability,
    hitWeight: baseProb.hitWeight,
    totalWeight: baseProb.totalWeight,
    attemptCosts: sumCosts([slamCost]),
    blockingTip: ''
  }

  const existingCrafts = [...state.prefixes, ...state.suffixes].filter((a) => a.source === 'crafted').length
  const canCraftBlock = state.meta?.multimod ? existingCrafts < 3 : existingCrafts === 0
  if (!canCraftBlock) return best

  const targetList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
  if (!targetList.length) return best
  const primarySide = targetList[0].affixType

  const occupiedGroups = new Set([...state.prefixes, ...state.suffixes].map((a) => a.groupId))
  for (const sp of targetList) {
    if (sp.groupId) occupiedGroups.add(sp.groupId)
    for (const eg of sp.equivalentGroupIds || []) occupiedGroups.add(eg)
  }
  const candidates = listCandidateBlockingBenchCrafts(dataset, base, itemLevel, occupiedGroups, priceMap)
  const scourCost = removeBlockAfter ? [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }] : []
  const scourChaos = removeBlockAfter ? (resolveUnitChaos('currency:scouring', '重铸石', priceMap).unitChaos || 0.5) : 0

  let bestExpectedChaos = baseProb.probability > 0 ? slamChaos / baseProb.probability : Infinity

  for (const cand of candidates) {
    const sideKey = cand.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    if (state[sideKey].length >= base.maxAffixes[cand.affixType]) continue
    // Ensure target side still has at least 1 open slot after adding the block!
    const targetSideCountAfter = (primarySide === 'prefix' ? state.prefixes.length : state.suffixes.length)
      + (cand.affixType === primarySide ? 1 : 0)
    if (targetSideCountAfter >= base.maxAffixes[primarySide]) continue

    const testState = {
      ...state,
      prefixes: cand.affixType === 'prefix'
        ? [...state.prefixes, { groupId: cand.groupId, source: 'crafted', affixType: 'prefix' }]
        : state.prefixes,
      suffixes: cand.affixType === 'suffix'
        ? [...state.suffixes, { groupId: cand.groupId, source: 'crafted', affixType: 'suffix' }]
        : state.suffixes
    }
    const prob = computeCombinedPoolAddProbability(dataset, base, itemLevel, variant, testState, targetSpec, {
      forcedType, sources, foulborn, influenceFilter, resolver
    })
    if (!(prob.probability > baseProb.probability + 1e-6)) continue
    const attemptChaos = slamChaos + cand.chaosCost + scourChaos
    const expectedChaos = attemptChaos / prob.probability
    if (expectedChaos < bestExpectedChaos) {
      const blockTextCn = String(translateAffixTextToCn(cand.text || cand.name || '') || cand.text || cand.name || '').replace(/\r?\n/g, ' / ')
      bestExpectedChaos = expectedChaos
      best = {
        blockCraft: { ...cand, text: blockTextCn, displayText: blockTextCn },
        probability: prob.probability,
        unblockedProbability: baseProb.probability,
        hitWeight: prob.hitWeight,
        totalWeight: prob.totalWeight,
        attemptCosts: sumCosts([cand.cost, slamCost, scourCost]),
        blockingTip: `先在工艺台附魔【${blockTextCn}】阻塞高权重词缀池，命中率从 ${(baseProb.probability * 100).toFixed(2)}% 提升至 ${(prob.probability * 100).toFixed(2)}%`
      }
    }
  }

  return best
}

export function exactVeiledThreeChoiceProbability(entries, targetSpec) {
  const targetList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
  if (!targetList.length) return 0
  const families = actionProviders.bucketModifierFamilies(entries)
  if (families.length < 3) return 0

  // Compute total weight and hit share within each family (union across multi-target veiledPoolSpecs!)
  const famWeights = []
  const famHitShares = []
  let totalWeight = 0
  let anyTarget = false

  for (const fam of families) {
    const w = Math.max(0, Number(fam.weight) || 0)
    if (!(w > 0)) continue
    let hitW = 0
    for (const entry of fam.entries) {
      if (targetList.some((sp) => entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
        hitW += Math.max(0, Number(entry.weight) || 0)
      }
    }
    if (hitW > 0) anyTarget = true
    famWeights.push(w)
    famHitShares.push(hitW / w)
    totalWeight += w
  }

  if (!anyTarget || famWeights.length < 3 || !(totalWeight > 0)) return 0

  // Exact probability that at least one of the 3 drawn families yields a hit
  // Usually only 1 family matches targetSpec, so events are mutually exclusive per family;
  // To be 100% general even if 2 veiled families satisfy targetSpec, compute 1 - P(all 3 draws miss)!
  const n = famWeights.length
  let missProb = 0
  for (let i = 0; i < n; i += 1) {
    const missI = 1 - famHitShares[i]
    if (missI <= 0) continue
    const p1 = (famWeights[i] / totalWeight) * missI
    const rem1 = totalWeight - famWeights[i]
    if (!(rem1 > 0)) continue
    for (let j = 0; j < n; j += 1) {
      if (j === i) continue
      const missJ = 1 - famHitShares[j]
      if (missJ <= 0) continue
      const p2 = p1 * (famWeights[j] / rem1) * missJ
      const rem2 = rem1 - famWeights[j]
      if (!(rem2 > 0)) continue
      for (let k = 0; k < n; k += 1) {
        if (k === i || k === j) continue
        const missK = 1 - famHitShares[k]
        if (missK <= 0) continue
        missProb += p2 * (famWeights[k] / rem2) * missK
      }
    }
  }

  return Math.max(0, Math.min(1, 1 - missProb))
}

export function findOptimalBenchBlockForUnveil(
  dataset,
  base,
  itemLevel,
  variant,
  stateWithPendingVeil,
  affixType,
  targetSpec,
  priceMap = {},
  extraOccupiedGroups = null
) {
  const baseEntries = eligibleModifierTiers(dataset, base, itemLevel, variant, stateWithPendingVeil, {
    sources: ['veiled'],
    affixType
  }).filter(({ modifier, tier }) => !isSyndicateMemberVeiledEntry(modifier, tier))

  const unblockedProb = exactVeiledThreeChoiceProbability(baseEntries, targetSpec)
  let best = {
    blockCraft: null,
    probability: unblockedProb,
    unblockedProbability: unblockedProb,
    blockCosts: [],
    blockingTip: ''
  }

  const sideKey = affixType === 'prefix' ? 'prefixes' : 'suffixes'
  const existingCrafts = [...stateWithPendingVeil.prefixes, ...stateWithPendingVeil.suffixes]
    .filter((a) => a.source === 'crafted').length
  const canCraft = stateWithPendingVeil.meta?.multimod ? existingCrafts < 3 : existingCrafts === 0
  if (!canCraft || stateWithPendingVeil[sideKey].length >= base.maxAffixes[affixType]) {
    return best
  }

  const targetList = Array.isArray(targetSpec) ? targetSpec.filter(Boolean) : (targetSpec ? [targetSpec] : [])
  const occupiedGroups = new Set([...stateWithPendingVeil.prefixes, ...stateWithPendingVeil.suffixes].map((a) => a.groupId))
  if (extraOccupiedGroups) {
    for (const g of extraOccupiedGroups) {
      if (g) occupiedGroups.add(g)
    }
  }
  for (const sp of targetList) {
    if (sp.groupId) occupiedGroups.add(sp.groupId)
    for (const eg of sp.equivalentGroupIds || []) occupiedGroups.add(eg)
  }
  const candidates = listCandidateBlockingBenchCrafts(dataset, base, itemLevel, occupiedGroups, priceMap)
    .filter((cand) => cand.affixType === affixType)

  for (const cand of candidates) {
    const filtered = baseEntries.filter(({ modifier }) => modifier.groupId !== cand.groupId)
    if (actionProviders.bucketModifierFamilies(filtered).length < 3) continue
    const prob = exactVeiledThreeChoiceProbability(filtered, targetSpec)
    if (prob > best.probability + 1e-6) {
      const blockTextCn = String(translateAffixTextToCn(cand.text || cand.name || '') || cand.text || cand.name || '').replace(/\r?\n/g, ' / ')
      best = {
        blockCraft: { ...cand, text: blockTextCn, displayText: blockTextCn },
        probability: prob,
        unblockedProbability: unblockedProb,
        blockCosts: sumCosts([cand.cost, [{ resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }]]),
        blockingTip: `打开揭露前先在工艺台附魔【${blockTextCn}】阻塞高权重揭露组，三选一命中率从 ${(unblockedProb * 100).toFixed(1)}% 提升至 ${(prob * 100).toFixed(1)}%`
      }
    }
  }

  return best
}

function normalizeResistanceSwapEffect(effectKey) {
  return String(effectKey || '')
    .replaceAll('火焰', '{element}')
    .replaceAll('冰霜', '{element}')
    .replaceAll('闪电', '{element}')
    .replace(/\b(?:fire|cold|lightning)\b/gi, '{element}')
    .toLowerCase()
}

export function evaluateResistanceSwapOption(dataset, base, itemLevel, variant, targetSpec, occupiedGroupIds, priceMap = {}) {
  if (!targetSpec || targetSpec.isAspect || targetSpec.isFracturedOnSource || !targetSpec.modifier) {
    return { applicable: false, siblings: [] }
  }
  const mod = targetSpec.modifier
  if (mod.source !== 'natural' || !mod.tags?.includes('resistance')) {
    return { applicable: false, siblings: [] }
  }
  const elements = ['fire', 'cold', 'lightning']
  const matchedElements = elements.filter((el) => mod.tags.includes(el))
  if (matchedElements.length !== 1) {
    return { applicable: false, siblings: [] }
  }
  const targetElement = matchedElements[0]
  const targetNormEffect = normalizeResistanceSwapEffect(mod.effectKey || targetSpec.text)
  const maxTierNum = targetSpec.anyTier ? Infinity : (Number(targetSpec.requiredTier?.tier) || 1)
  const siblings = []

  for (const sibElement of elements) {
    if (sibElement === targetElement) continue
    const convertCraft = (dataset.crafts ?? []).find(
      (craft) => craft.provider === 'harvest'
        && craft.effectKind === 'convert_resistance'
        && craft.params?.fromTag === sibElement
        && craft.params?.toTag === targetElement
    )
    if (!convertCraft) continue
    const convertPriced = priceCostList(convertCraft.cost, priceMap)
    if (!convertPriced.valid) continue

    const sibModifier = scopedModifiersForBase(dataset, base).find(
      (cand) => cand.source === 'natural'
        && cand.affixType === mod.affixType
        && !occupiedGroupIds.has(cand.groupId)
        && cand.tags?.includes('resistance')
        && cand.tags?.includes(sibElement)
        && elements.filter((el) => cand.tags.includes(el)).length === 1
        && modifierCanSpawn(cand, base, itemLevel, variant)
        && normalizeResistanceSwapEffect(cand.effectKey || cand.tiers?.[0]?.text) === targetNormEffect
    )
    if (!sibModifier) continue

    const eligibleTiers = (sibModifier.tiers ?? []).filter(
      (tier) => tier.requiredLevel <= itemLevel && tier.weight > 0 && tier.tier <= maxTierNum
    )
    if (!eligibleTiers.length) continue

    siblings.push({
      element: sibElement,
      modifier: sibModifier,
      eligibleTiers,
      eligibleTierIds: new Set(eligibleTiers.map((t) => t.id)),
      weight: eligibleTiers.reduce((s, t) => s + t.weight, 0),
      convertCraft,
      convertCost: sumCosts([convertCraft.cost]),
      convertCostChaos: convertPriced.totalChaos
    })
  }

  return {
    applicable: siblings.length > 0,
    targetElement,
    siblings
  }
}

/**
 * 匹配池（N 选 K）语义层的花园元素抗性互转分析器（P1-7#4）。
 * 规则严格遵循 PoE 1 庄园 convert_resistance：
 * - 仅将「未在匹配池或必选目标中出现、且未被其他词缀组占用」的外部同系列元素抗性作为等价转换源；
 * - 若三系抗性已全部直接在匹配池中，无需转抗（直接命中零成本）；
 * - 若匹配池/必选目标仅包含 1~2 系元素抗性（如必选火抗 + 可选池，或可选池 [火抗, 混抗, 敏捷]），
 *   则外部 1~2 系同阶抗性可作为等价命中目标，按精确条件概率计入花园转抗命能成本。
 */
export function evaluatePoolResistanceSwapOption(dataset, base, itemLevel, variant, goalSpec, occupiedGroupIds = new Set(), priceMap = {}) {
  if (!goalSpec) return { applicable: false, siblings: [] }
  const requiredSpecs = Array.isArray(goalSpec.requiredSpecs) ? goalSpec.requiredSpecs : []
  const activePools = (goalSpec.pools || []).filter((p) => Number(p?.optionalMinCount) > 0)
  const allCandidates = [
    ...requiredSpecs,
    ...activePools.flatMap((p) => p.specs || [])
  ]
  const elements = ['fire', 'cold', 'lightning']
  const singleResSpecs = []
  const seenGroup = new Set()
  for (const sp of allCandidates) {
    if (!sp || sp.isAspect || sp.isFracturedOnSource || !sp.modifier) continue
    if (sp.modifier.source !== 'natural' || !sp.modifier.tags?.includes('resistance')) continue
    const matchedEls = elements.filter((el) => sp.modifier.tags.includes(el))
    if (matchedEls.length !== 1) continue
    if (seenGroup.has(sp.groupId)) continue
    seenGroup.add(sp.groupId)
    singleResSpecs.push({
      spec: sp,
      element: matchedEls[0],
      normEffect: normalizeResistanceSwapEffect(sp.modifier.effectKey || sp.text),
      isRequired: requiredSpecs.includes(sp)
    })
  }
  if (!singleResSpecs.length) return { applicable: false, siblings: [] }

  // 按归一化抗性词缀效果分组（通常为标准三系元素抗性）
  const byEffect = new Map()
  for (const entry of singleResSpecs) {
    const key = `${entry.spec.affixType}:${entry.normEffect}`
    if (!byEffect.has(key)) byEffect.set(key, [])
    byEffect.get(key).push(entry)
  }

  for (const group of byEffect.values()) {
    // 若三系元素抗性均已存在于目标/匹配池中，全部均可直接命中，无需转抗
    if (group.length >= 3) continue
    group.sort((a, b) => Number(b.isRequired) - Number(a.isRequired))
    const targetSpecs = group.map((g) => g.spec)
    const presentGroupSet = new Set(targetSpecs.map((s) => s.groupId))
    const externalOccupied = new Set([...occupiedGroupIds].filter((g) => !presentGroupSet.has(g)))
    for (const gid of presentGroupSet) externalOccupied.add(gid)

    // 针对每个目标抗性评估外部兄弟元素，合并按源元素分组（同一外部元素可能可转入 1 或 2 个池内目标抗性）
    const sibByElement = new Map()
    for (const gEntry of group) {
      const otherOccupied = new Set([...externalOccupied])
      otherOccupied.delete(gEntry.spec.groupId)
      const opt = evaluateResistanceSwapOption(dataset, base, itemLevel, variant, gEntry.spec, otherOccupied, priceMap)
      if (!opt.applicable) continue
      for (const sib of opt.siblings) {
        if (presentGroupSet.has(sib.modifier.groupId)) continue
        const clonedTierIds = new Set(sib.eligibleTierIds)
        const targetEntry = {
          targetSpec: gEntry.spec,
          targetElement: gEntry.element,
          eligibleTiers: Array.isArray(sib.eligibleTiers) ? [...sib.eligibleTiers] : [],
          eligibleTierIds: clonedTierIds,
          convertCraft: sib.convertCraft,
          convertCost: sib.convertCost,
          convertCostChaos: sib.convertCostChaos
        }
        const prev = sibByElement.get(sib.element)
        if (!prev) {
          sibByElement.set(sib.element, {
            ...sib,
            eligibleTierIds: new Set(clonedTierIds),
            targetSpec: gEntry.spec,
            targetElement: gEntry.element,
            targets: [targetEntry]
          })
        } else {
          prev.targets.push(targetEntry)
          // 合并可转换的最高允许阶级并集到聚合对象独立 Set 中（严禁污染任意 targetEntry.eligibleTierIds）
          for (const tid of clonedTierIds) prev.eligibleTierIds.add(tid)
          prev.targets.sort((a, b) => a.convertCostChaos - b.convertCostChaos)
          const cheapest = prev.targets[0]
          prev.targetSpec = cheapest.targetSpec
          prev.targetElement = cheapest.targetElement
          prev.convertCraft = cheapest.convertCraft
          prev.convertCost = cheapest.convertCost
          prev.convertCostChaos = cheapest.convertCostChaos
        }
      }
    }

    const siblings = [...sibByElement.values()]
    if (siblings.length > 0) {
      return {
        applicable: true,
        isPoolSwap: true,
        targetSpec: targetSpecs[0],
        targetSpecs,
        targetElement: group[0].element,
        siblings
      }
    }
  }

  return { applicable: false, siblings: [] }
}

export function solveOptimalAnnulmentRescue({
  rollCostChaos,
  pClean,
  blockedOutcomes = [],
  annulCostChaos
}) {
  const cleanProb = Math.max(0, Number(pClean) || 0)
  const validBlocked = (blockedOutcomes || []).filter((b) => b.prob > 0 && b.helpfulJunk > 0)
  const pBlockedTotal = validBlocked.reduce((s, b) => s + b.prob, 0)

  if (!(cleanProb + pBlockedTotal > 0)) {
    return {
      useRescue: false,
      effectiveHitProbability: 0,
      expectedRolls: Infinity,
      expectedAnnulsPerSuccess: 0,
      expectedChaos: Infinity
    }
  }

  const noRescueChaos = cleanProb > 0 ? rollCostChaos / cleanProb : Infinity
  if (!validBlocked.length || !Number.isFinite(annulCostChaos) || annulCostChaos < 0) {
    return {
      useRescue: false,
      effectiveHitProbability: cleanProb,
      expectedRolls: cleanProb > 0 ? 1 / cleanProb : Infinity,
      expectedAnnulsPerSuccess: 0,
      expectedChaos: noRescueChaos
    }
  }

  // Fixed-point policy iteration on continuation cost V
  let V = Number.isFinite(noRescueChaos) ? noRescueChaos : (rollCostChaos + annulCostChaos * 3) / Math.max(1e-6, pBlockedTotal * 0.25)

  const evaluateSubchain = (uH, uN, kV, needed, currentV, memo) => {
    if (needed <= 0) return { cost: 0, winProb: 1, annuls: 0, act: true }
    if (uH < needed) return { cost: currentV, winProb: 0, annuls: 0, act: false }
    const key = `${uH}:${uN}:${kV}:${needed}`
    if (memo.has(key)) return memo.get(key)
    const total = uH + uN + kV
    const helpRes = needed > 1
      ? evaluateSubchain(uH - 1, uN, kV, needed - 1, currentV, memo)
      : { cost: 0, winProb: 1, annuls: 0 }
    let neutralRes = { cost: currentV, winProb: 0, annuls: 0 }
    if (uN > 0) {
      neutralRes = evaluateSubchain(uH, uN - 1, kV, needed, currentV, memo)
    }
    const annulCost = annulCostChaos + (uH / total) * helpRes.cost + (uN / total) * neutralRes.cost + (kV / total) * currentV
    let res
    if (annulCost < currentV - 1e-9) {
      res = {
        cost: annulCost,
        winProb: (uH / total) * helpRes.winProb + (uN / total) * neutralRes.winProb,
        annuls: 1 + (uH / total) * helpRes.annuls + (uN / total) * neutralRes.annuls,
        act: true
      }
    } else {
      res = { cost: currentV, winProb: 0, annuls: 0, act: false }
    }
    memo.set(key, res)
    return res
  }

  let rescuedProb = 0
  let expectedAnnulsPerRoll = 0
  let anyAct = false

  for (let iter = 0; iter < 15; iter += 1) {
    const memo = new Map()
    rescuedProb = 0
    expectedAnnulsPerRoll = 0
    anyAct = false
    for (const outcome of validBlocked) {
      const needed = Math.max(1, Number(outcome.neededRemovals) || 1)
      const sub = evaluateSubchain(outcome.helpfulJunk, outcome.neutralJunk || 0, outcome.vulnerableTargets || 0, needed, V, memo)
      if (sub.act) {
        anyAct = true
        rescuedProb += outcome.prob * sub.winProb
        expectedAnnulsPerRoll += outcome.prob * sub.annuls
      }
    }
    const effP = cleanProb + rescuedProb
    if (!(effP > 0)) break
    const nextV = (rollCostChaos + expectedAnnulsPerRoll * annulCostChaos) / effP
    if (Math.abs(nextV - V) < 1e-7) {
      V = nextV
      break
    }
    V = nextV
  }

  const effectiveHitProbability = cleanProb + rescuedProb
  if (!anyAct || !(effectiveHitProbability > cleanProb) || V >= noRescueChaos - 1e-6) {
    return {
      useRescue: false,
      effectiveHitProbability: cleanProb,
      expectedRolls: cleanProb > 0 ? 1 / cleanProb : Infinity,
      expectedAnnulsPerSuccess: 0,
      expectedChaos: noRescueChaos
    }
  }

  const expectedRolls = 1 / effectiveHitProbability
  return {
    useRescue: true,
    effectiveHitProbability,
    expectedRolls,
    expectedAnnulsPerSuccess: expectedAnnulsPerRoll * expectedRolls,
    expectedChaos: V
  }
}

export function solveLinearSystem(matrix, rhs) {
  const n = rhs.length
  const A = matrix.map((row, i) => [...row, rhs[i]])

  for (let col = 0; col < n; col += 1) {
    let pivot = col
    let maxAbs = Math.abs(A[col][col])
    for (let row = col + 1; row < n; row += 1) {
      const val = Math.abs(A[row][col])
      if (val > maxAbs) {
        maxAbs = val
        pivot = row
      }
    }
    if (maxAbs < 1e-14) return null
    if (pivot !== col) {
      const tmp = A[col]
      A[col] = A[pivot]
      A[pivot] = tmp
    }
    const diag = A[col][col]
    for (let j = col; j <= n; j += 1) {
      A[col][j] /= diag
    }
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue
      const factor = A[row][col]
      if (Math.abs(factor) < 1e-15) continue
      for (let j = col; j <= n; j += 1) {
        A[row][j] -= factor * A[col][j]
      }
    }
  }

  return A.map((row) => row[n])
}

function solveEldritchDirectRollAttempts(dataset, base, itemLevel, source, tier, targetFamilyId) {
  const candidates = eldritchImplicitCandidates(dataset, base, itemLevel, source, tier)
  const targetIdx = candidates.findIndex((c) => c.family.id === targetFamilyId)
  if (targetIdx < 0) return null

  const weights = candidates.map((c) => Math.max(0, Number(c.weight) || 0))
  const totalWeight = weights.reduce((s, w) => s + w, 0)
  const targetWeight = weights[targetIdx]
  if (!(targetWeight > 0) || !(totalWeight > 0)) return null

  const otherIndices = candidates.map((_, idx) => idx).filter((idx) => idx !== targetIdx && weights[idx] > 0)
  if (!otherIndices.length) {
    return {
      candidates,
      targetIdx,
      hitProbFirst: 1,
      expectedFromNull: 1,
      expectedFromSelf: Infinity,
      expectedFromOtherAvg: 1
    }
  }

  // Exact excludeFamilyId linear system: E_i - sum_{j != i, j != *} (w_j / (W - w_i)) E_j = 1
  const m = otherIndices.length
  const M = Array.from({ length: m }, () => new Array(m).fill(0))
  const rhs = new Array(m).fill(1)

  for (let r = 0; r < m; r += 1) {
    const i = otherIndices[r]
    const denom = totalWeight - weights[i]
    M[r][r] = 1
    if (denom > 0) {
      for (let c = 0; c < m; c += 1) {
        if (c === r) continue
        const j = otherIndices[c]
        M[r][c] = -weights[j] / denom
      }
    }
  }

  const E = solveLinearSystem(M, rhs)
  if (!E) {
    const naive = totalWeight / targetWeight
    return {
      candidates,
      targetIdx,
      hitProbFirst: targetWeight / totalWeight,
      expectedFromNull: naive,
      expectedFromSelf: 1 + naive,
      expectedFromOtherAvg: naive
    }
  }

  let sumNull = 0
  let sumSelf = 0
  const denomSelf = totalWeight - targetWeight
  for (let r = 0; r < m; r += 1) {
    const j = otherIndices[r]
    sumNull += (weights[j] / totalWeight) * E[r]
    if (denomSelf > 0) {
      sumSelf += (weights[j] / denomSelf) * E[r]
    }
  }

  return {
    candidates,
    targetIdx,
    hitProbFirst: targetWeight / totalWeight,
    expectedFromNull: 1 + sumNull,
    expectedFromSelf: denomSelf > 0 ? 1 + sumSelf : Infinity,
    expectedFromOtherAvg: sumSelf
  }
}

function eldritchDirectDefinition(source, tier) {
  return ELDRITCH_CURRENCY_DEFINITIONS.find(
    (entry) => entry.kind === 'implicit' && entry.source === source && entry.tier === tier
  ) || null
}

function solveSingleEldritchSideMarkov(dataset, base, itemLevel, source, familyId, targetTier, priceMap, seed = 2026330) {
  const family = findEldritchFamilyById(dataset, familyId)
  if (!family || family.source !== source || !family.itemClasses.includes(base.itemClass)) {
    return { valid: false, error: `底材不支持古灵隐式 ${familyId}` }
  }
  const otherSource = source === 'exarch' ? 'eater' : 'exarch'
  const T = Math.max(1, Math.min(6, Math.trunc(Number(targetTier) || 1)))

  const targetRolls = {}
  const targetDefs = {}
  const targetOrbPrices = {}
  const dummyDefs = {}
  const dummyOrbPrices = {}
  const dummyCandidateCounts = {}
  const missingPrices = []

  for (let t = 1; t <= 4; t += 1) {
    const tDef = eldritchDirectDefinition(source, t)
    const dDef = eldritchDirectDefinition(otherSource, t)
    targetDefs[t] = tDef
    dummyDefs[t] = dDef

    const tRoll = solveEldritchDirectRollAttempts(dataset, base, itemLevel, source, t, familyId)
    if (tRoll) {
      targetRolls[t] = tRoll
      const p = resolveUnitChaos(tDef.resourceId, tDef.name, priceMap)
      if (p.valid) targetOrbPrices[t] = p.unitChaos
      else if (t === Math.min(4, T)) missingPrices.push({ resourceId: tDef.resourceId, resourceName: tDef.name })
    }

    const dCands = eldritchImplicitCandidates(dataset, base, itemLevel, otherSource, t)
    dummyCandidateCounts[t] = dCands.length
    if (dCands.length > 0) {
      const dp = resolveUnitChaos(dDef.resourceId, dDef.name, priceMap)
      if (dp.valid) dummyOrbPrices[t] = dp.unitChaos
      else if (T >= 5 && t === 1) missingPrices.push({ resourceId: dDef.resourceId, resourceName: dDef.name })
    }
  }

  const conflictDef = ELDRITCH_CURRENCY_DEFINITIONS.find((e) => e.kind === 'conflict')
  const conflictPriceRes = resolveUnitChaos(conflictDef.resourceId, conflictDef.name, priceMap)
  const conflictPrice = conflictPriceRes.valid ? conflictPriceRes.unitChaos : null
  if (T >= 5 && !conflictPriceRes.valid) {
    missingPrices.push({ resourceId: conflictDef.resourceId, resourceName: conflictDef.name })
  }

  if (missingPrices.length && !Object.keys(targetOrbPrices).some((k) => Number(k) >= T)) {
    return { valid: false, unpriced: true, missingPrices }
  }

  // Build 49-state MDP over (a in 0..6, b in 0..6)
  // State index = a * 7 + b
  const stateIdx = (a, b) => a * 7 + b
  const numStates = 49
  const isGoal = (a) => a >= T

  const listActions = (a, b) => {
    if (isGoal(a)) return [{ kind: 'goal', cost: 0, resources: [], transitions: [{ next: stateIdx(a, b), prob: 1 }] }]
    const actions = []

    // 1. Roll target side directly to tier s in 1..4
    for (let s = 1; s <= 4; s += 1) {
      if (s === a) continue
      const roll = targetRolls[s]
      const unitC = targetOrbPrices[s]
      if (!roll || !Number.isFinite(unitC)) continue
      const orbs = a === 0 ? roll.expectedFromNull : roll.expectedFromSelf
      if (!Number.isFinite(orbs)) continue
      actions.push({
        kind: 'roll-target',
        tier: s,
        clearFirst: false,
        cost: orbs * unitC,
        resources: [{ resourceId: targetDefs[s].resourceId, resourceName: targetDefs[s].name, amount: orbs }],
        transitions: [{ next: stateIdx(s, b), prob: 1 }]
      })

      // Optional: if a > 0 and s > 1 and T1 orb is cheaper, click 1x T1 orb to clear self exclusion first!
      if (a > 0 && s > 1 && Number.isFinite(targetOrbPrices[1]) && targetRolls[1]?.candidates.length >= 2) {
        const orbsAfterClear = roll.expectedFromOtherAvg
        const clearCost = targetOrbPrices[1] + orbsAfterClear * unitC
        if (clearCost < orbs * unitC - 1e-9) {
          actions.push({
            kind: 'roll-target',
            tier: s,
            clearFirst: true,
            cost: clearCost,
            resources: [
              { resourceId: targetDefs[1].resourceId, resourceName: targetDefs[1].name, amount: 1 },
              { resourceId: targetDefs[s].resourceId, resourceName: targetDefs[s].name, amount: orbsAfterClear }
            ],
            transitions: [{ next: stateIdx(s, b), prob: 1 }]
          })
        }
      }
    }

    // 2. Apply 1 dummy orb of tier d in 1..4 (only needed if Conflict can be used!)
    if (conflictPrice != null) {
      for (let d = 1; d <= 4; d += 1) {
        if (d === b) continue
        const minCands = b === 0 ? 1 : 2
        if ((dummyCandidateCounts[d] || 0) < minCands || !Number.isFinite(dummyOrbPrices[d])) continue
        actions.push({
          kind: 'set-dummy',
          tier: d,
          cost: dummyOrbPrices[d],
          resources: [{ resourceId: dummyDefs[d].resourceId, resourceName: dummyDefs[d].name, amount: 1 }],
          transitions: [{ next: stateIdx(a, d), prob: 1 }]
        })
      }
    }

    // 3. Use Orb of Conflict (requires a >= 1 && b >= 1)
    if (a >= 1 && b >= 1 && conflictPrice != null) {
      const pUp = conflictUpgradeChance(a, b)
      const upState = stateIdx(Math.min(6, a + 1), Math.max(0, b - 1))
      const downState = stateIdx(Math.max(0, a - 1), Math.min(6, b + 1))
      actions.push({
        kind: 'conflict',
        pUp,
        cost: conflictPrice,
        resources: [{ resourceId: conflictDef.resourceId, resourceName: conflictDef.name, amount: 1 }],
        transitions: [
          { next: upState, prob: pUp },
          { next: downState, prob: 1 - pUp }
        ]
      })
    }

    return actions
  }

  const actionsByState = Array.from({ length: numStates }, (_, idx) => {
    const a = Math.floor(idx / 7)
    const b = idx % 7
    return listActions(a, b)
  })

  // Value iteration to warm-start optimal policy
  const V = new Array(numStates).fill(1e12)
  const policy = new Array(numStates).fill(0)
  for (let idx = 0; idx < numStates; idx += 1) {
    if (isGoal(Math.floor(idx / 7))) V[idx] = 0
  }

  for (let iter = 0; iter < 300; iter += 1) {
    let maxDiff = 0
    for (let idx = 0; idx < numStates; idx += 1) {
      const a = Math.floor(idx / 7)
      if (isGoal(a)) continue
      const acts = actionsByState[idx]
      let bestVal = 1e12
      let bestAct = 0
      for (let k = 0; k < acts.length; k += 1) {
        const act = acts[k]
        let q = act.cost
        for (const tr of act.transitions) q += tr.prob * V[tr.next]
        if (q < bestVal) {
          bestVal = q
          bestAct = k
        }
      }
      const diff = Math.abs(bestVal - V[idx])
      if (diff > maxDiff) maxDiff = diff
      V[idx] = bestVal
      policy[idx] = bestAct
    }
    if (maxDiff < 1e-10) break
  }

  if (!(V[0] < 1e11)) {
    return {
      valid: false,
      unpriced: missingPrices.length > 0,
      missingPrices,
      error: '无法构造到达目标古灵隐式阶级的有效路径'
    }
  }

  // Exact Policy Iteration using Gaussian Elimination on reachable states from (0, 0)
  const solvePolicyMatrix = () => {
    const M = Array.from({ length: numStates }, (_, r) => {
      const row = new Array(numStates).fill(0)
      row[r] = 1
      return row
    })
    const rhs = new Array(numStates).fill(0)
    for (let idx = 0; idx < numStates; idx += 1) {
      const a = Math.floor(idx / 7)
      if (isGoal(a)) continue
      const act = actionsByState[idx][policy[idx]]
      if (!act || V[idx] >= 1e11) continue
      rhs[idx] = act.cost
      for (const tr of act.transitions) {
        M[idx][tr.next] -= tr.prob
      }
    }
    return solveLinearSystem(M, rhs)
  }

  for (let pIter = 0; pIter < 12; pIter += 1) {
    const exactV = solvePolicyMatrix()
    if (!exactV) break
    for (let idx = 0; idx < numStates; idx += 1) {
      if (Number.isFinite(exactV[idx]) && exactV[idx] >= 0) V[idx] = exactV[idx]
    }
    let improved = false
    for (let idx = 0; idx < numStates; idx += 1) {
      const a = Math.floor(idx / 7)
      if (isGoal(a)) continue
      const acts = actionsByState[idx]
      let bestVal = V[idx]
      let bestAct = policy[idx]
      for (let k = 0; k < acts.length; k += 1) {
        const act = acts[k]
        let q = act.cost
        for (const tr of act.transitions) q += tr.prob * V[tr.next]
        if (q < bestVal - 1e-10) {
          bestVal = q
          bestAct = k
        }
      }
      if (bestAct !== policy[idx]) {
        policy[idx] = bestAct
        improved = true
      }
    }
    if (!improved) break
  }

  // Solve exact expected resource amounts using (I - P_pi) R_res = c_{pi, res}
  const resourceIds = new Set()
  const resourceNames = new Map()
  for (let idx = 0; idx < numStates; idx += 1) {
    const act = actionsByState[idx][policy[idx]]
    for (const r of act?.resources ?? []) {
      resourceIds.add(r.resourceId)
      resourceNames.set(r.resourceId, r.resourceName)
    }
  }

  const expectedResources = []
  for (const resId of resourceIds) {
    const M = Array.from({ length: numStates }, (_, r) => {
      const row = new Array(numStates).fill(0)
      row[r] = 1
      return row
    })
    const rhs = new Array(numStates).fill(0)
    for (let idx = 0; idx < numStates; idx += 1) {
      const a = Math.floor(idx / 7)
      if (isGoal(a) || V[idx] >= 1e11) continue
      const act = actionsByState[idx][policy[idx]]
      if (!act) continue
      for (const r of act.resources) {
        if (r.resourceId === resId) rhs[idx] += r.amount
      }
      for (const tr of act.transitions) {
        M[idx][tr.next] -= tr.prob
      }
    }
    const sol = solveLinearSystem(M, rhs)
    const amt = sol ? sol[0] : 0
    if (amt > 1e-9) {
      expectedResources.push({
        resourceId: resId,
        resourceName: resourceNames.get(resId) || resId,
        amount: amt
      })
    }
  }

  // Extract human-readable policy summary using ONLY states reachable from (0, 0) along the optimal policy
  const firstAction = actionsByState[0][policy[0]]
  let startTargetTier = firstAction?.kind === 'roll-target' ? firstAction.tier : Math.min(4, T)
  let dummyTierUsed = 1
  const reachable = new Set([0])
  const queue = [0]
  let reachableConflict = false
  let foundDummyTier = null
  while (queue.length > 0) {
    const cur = queue.shift()
    const a = Math.floor(cur / 7)
    if (isGoal(a) || V[cur] >= 1e11) continue
    const act = actionsByState[cur]?.[policy[cur]]
    if (!act) continue
    if (act.kind === 'conflict') reachableConflict = true
    if (act.kind === 'set-dummy' && foundDummyTier === null) foundDummyTier = act.tier
    for (const tr of act.transitions ?? []) {
      if (tr.prob > 1e-12 && !reachable.has(tr.next)) {
        reachable.add(tr.next)
        queue.push(tr.next)
      }
    }
  }
  if (firstAction?.kind === 'set-dummy') {
    dummyTierUsed = firstAction.tier
    const nextAct = actionsByState[stateIdx(0, dummyTierUsed)]?.[policy[stateIdx(0, dummyTierUsed)]]
    if (nextAct?.kind === 'roll-target') startTargetTier = nextAct.tier
  } else if (foundDummyTier !== null) {
    dummyTierUsed = foundDummyTier
  }
  const conflictExpectedAmount = expectedResources.find((r) => r.resourceId === 'currency:orb-of-conflict')?.amount || 0
  const usesConflict = conflictExpectedAmount > 1e-6 && reachableConflict

  const rng = createFastRng(seed)
  const trialCosts = []
  const sampleDirectOrbs = (tier, fromSelf) => {
    const roll = targetRolls[tier]
    if (!roll) return 1
    const cands = roll.candidates
    const weights = cands.map((c) => Math.max(0, Number(c.weight) || 0))
    const totalW = weights.reduce((s, w) => s + w, 0)
    let currentIdx = fromSelf ? roll.targetIdx : -1
    let count = 0
    while (count < 10000) {
      count += 1
      const exclW = currentIdx >= 0 ? weights[currentIdx] : 0
      const denom = totalW - exclW
      if (!(denom > 0)) return count
      let pick = rng() * denom
      let chosen = 0
      for (let i = 0; i < cands.length; i += 1) {
        if (i === currentIdx) continue
        pick -= weights[i]
        if (pick <= 0) {
          chosen = i
          break
        }
      }
      if (chosen === roll.targetIdx) return count
      currentIdx = chosen
    }
    return count
  }

  for (let trial = 0; trial < 3000; trial += 1) {
    let a = 0
    let b = 0
    let cost = 0
    let steps = 0
    while (!isGoal(a) && steps < 1000) {
      steps += 1
      const act = actionsByState[stateIdx(a, b)][policy[stateIdx(a, b)]]
      if (!act || act.kind === 'goal') break
      if (act.kind === 'roll-target') {
        if (act.clearFirst && a > 0) {
          cost += targetOrbPrices[1]
          // After clearing self, we are on a random non-self family
          const roll = targetRolls[act.tier]
          const cands = roll.candidates
          const weights = cands.map((c) => Math.max(0, Number(c.weight) || 0))
          const totalW = weights.reduce((s, w) => s + w, 0)
          const nonTargetDenom = totalW - weights[roll.targetIdx]
          let pick = rng() * nonTargetDenom
          let currentIdx = 0
          for (let i = 0; i < cands.length; i += 1) {
            if (i === roll.targetIdx) continue
            pick -= weights[i]
            if (pick <= 0) { currentIdx = i; break }
          }
          let orbs = 0
          while (orbs < 10000) {
            orbs += 1
            const denom = totalW - weights[currentIdx]
            let p2 = rng() * denom
            let chosen = 0
            for (let i = 0; i < cands.length; i += 1) {
              if (i === currentIdx) continue
              p2 -= weights[i]
              if (p2 <= 0) { chosen = i; break }
            }
            if (chosen === roll.targetIdx) break
            currentIdx = chosen
          }
          cost += orbs * targetOrbPrices[act.tier]
        } else {
          cost += sampleDirectOrbs(act.tier, a > 0) * targetOrbPrices[act.tier]
        }
        a = act.tier
      } else if (act.kind === 'set-dummy') {
        cost += dummyOrbPrices[act.tier]
        b = act.tier
      } else if (act.kind === 'conflict') {
        cost += conflictPrice
        if (rng() < act.pUp) {
          a = Math.min(6, a + 1)
          b = Math.max(0, b - 1)
        } else {
          a = Math.max(0, a - 1)
          b = Math.min(6, b + 1)
        }
      }
    }
    trialCosts.push(cost)
  }
  trialCosts.sort((x, y) => x - y)

  const conflictAmount = expectedResources.find((r) => r.resourceId === 'currency:orb-of-conflict')?.amount || 0
  const primaryOrbAmount = expectedResources
    .filter((r) => r.resourceId !== 'currency:orb-of-conflict')
    .reduce((s, r) => s + r.amount, 0)

  const tierObj = family.tiers.find((t) => t.tier === T)
  const eldritchDisplay = normalizeSimplifiedCnText(
    translateAffixTextToCn(tierObj?.text || family.name || '', { eldritch: { familyId, source } })
  ).replace(/\r?\n/g, ' / ')
  const sourceLabel = ELDRITCH_SOURCE_LABELS[source]
  const tierLabel = ELDRITCH_TIER_LABELS[T]
  const startOrbName = targetDefs[startTargetTier]?.name || '古灵通货'
  const dummyOrbName = dummyDefs[dummyTierUsed]?.name || '对侧古灵通货'

  const methodLabel = usesConflict
    ? `${startOrbName} + ${dummyOrbName}垫阶 + 冲突石升${tierLabel}(T${T})`
    : `${startOrbName}直刷${tierLabel}(T${T})`

  const actionSummary = usesConflict
    ? `先用【${startOrbName}】洗出目标${sourceLabel}隐式「${eldritchDisplay}」，对侧上 1 颗【${dummyOrbName}】铺垫阶级，再用【冲突石】循环升阶至${tierLabel}（T${T}，期望消耗 ${conflictAmount.toFixed(1)} 颗冲突石）`
    : `直接使用【${startOrbName}】反复点出${tierLabel}${sourceLabel}隐式「${eldritchDisplay}」（期望 ${primaryOrbAmount.toFixed(1)} 颗）`

  const optimalPolicy = Array.from({ length: 7 }, (_, a) =>
    Array.from({ length: 7 }, (__, b) => {
      const act = actionsByState[stateIdx(a, b)]?.[policy[stateIdx(a, b)]]
      if (!act) return { kind: 'goal' }
      return {
        kind: act.kind,
        ...(act.tier != null ? { tier: act.tier } : {}),
        ...(act.clearFirst ? { clearFirst: true } : {})
      }
    })
  )

  return {
    valid: true,
    source,
    familyId,
    targetTier: T,
    usesConflict,
    startTargetTier,
    dummyTierUsed,
    optimalPolicy,
    expectedChaos: V[0],
    p50Chaos: trialCosts[Math.floor(trialCosts.length * 0.5)] ?? V[0],
    p90Chaos: trialCosts[Math.floor(trialCosts.length * 0.9)] ?? V[0] * 2.3,
    expectedConflicts: conflictAmount,
    expectedAttempts: usesConflict ? Math.max(1, conflictAmount) : Math.max(1, primaryOrbAmount),
    hitProbability: usesConflict
      ? 1 / Math.max(1, conflictAmount)
      : (targetRolls[startTargetTier]?.hitProbFirst ?? (1 / Math.max(1, primaryOrbAmount))),
    resources: expectedResources,
    methodLabel,
    actionSummary,
    successCondition: `获得 ≥${tierLabel}(T${T}) ${sourceLabel}隐式：${eldritchDisplay}`,
    failureFallback: usesConflict
      ? `若冲突石降阶跌破最优阈值则补点【${startOrbName}】，若对侧垫子归零则补 1 颗【${dummyOrbName}】继续冲突`
      : `未命中目标隐式则继续使用【${startOrbName}】`
  }
}

export function solveEldritchImplicits(dataset, base, itemLevel, eldritchTargets, priceMap = {}, seed = 2026330) {
  const exarchReq = eldritchTargets?.exarch?.enabled !== false && eldritchTargets?.exarch?.familyId
    ? eldritchTargets.exarch
    : null
  const eaterReq = eldritchTargets?.eater?.enabled !== false && eldritchTargets?.eater?.familyId
    ? eldritchTargets.eater
    : null

  if (!exarchReq && !eaterReq) {
    return { active: false, valid: true, expectedChaos: 0, p50Chaos: 0, p90Chaos: 0, resources: [], stages: [] }
  }

  if (!ELDRITCH_ITEM_CLASSES.includes(base?.itemClass)) {
    return {
      active: true,
      valid: false,
      error: `底材类别 ${base?.itemClass || '未知'} 不支持古灵隐式（仅头盔、手套、鞋子、胸甲支持）`
    }
  }

  const activeReqs = [
    ...(exarchReq ? [{ source: 'exarch', ...exarchReq }] : []),
    ...(eaterReq ? [{ source: 'eater', ...eaterReq }] : [])
  ]

  // Single side
  if (activeReqs.length === 1) {
    const req = activeReqs[0]
    const reqTier = req.tier ?? req.minTier ?? 1
    const solved = solveSingleEldritchSideMarkov(dataset, base, itemLevel, req.source, req.familyId, reqTier, priceMap, seed)
    if (!solved.valid) return { active: true, ...solved }
    return {
      active: true,
      valid: true,
      expectedChaos: solved.expectedChaos,
      p50Chaos: solved.p50Chaos,
      p90Chaos: solved.p90Chaos,
      resources: solved.resources,
      stages: [solved]
    }
  }

  // Dual side: sort higher tier first so any Orb of Conflict elevation runs FIRST before finishing the <= T4 second side!
  const sorted = [...activeReqs].sort((a, b) => (Number(b.tier ?? b.minTier) || 1) - (Number(a.tier ?? a.minTier) || 1))
  const first = sorted[0]
  const second = sorted[1]
  const firstTier = Math.max(1, Math.min(6, Math.trunc(Number(first.tier ?? first.minTier) || 1)))
  const secondTier = Math.max(1, Math.min(6, Math.trunc(Number(second.tier ?? second.minTier) || 1)))

  if (secondTier <= 4) {
    const s1 = solveSingleEldritchSideMarkov(dataset, base, itemLevel, first.source, first.familyId, firstTier, priceMap, seed)
    if (!s1.valid) return { active: true, ...s1 }
    // Second side <= T4 MUST NOT use Orb of Conflict because first side is already finished!
    // Force direct roll on second side across tiers [secondTier..4]
    let bestDirect = null
    const missing2 = []
    for (let t = secondTier; t <= 4; t += 1) {
      const def = eldritchDirectDefinition(second.source, t)
      const roll = solveEldritchDirectRollAttempts(dataset, base, itemLevel, second.source, t, second.familyId)
      if (!roll) continue
      const p = resolveUnitChaos(def.resourceId, def.name, priceMap)
      if (!p.valid) {
        if (t === secondTier) missing2.push({ resourceId: def.resourceId, resourceName: def.name })
        continue
      }
      // After s1, second side might have a dummy implicit (not target family with high prob -> approx expectedFromNull)
      const orbs = roll.expectedFromNull
      const expC = orbs * p.unitChaos
      if (!bestDirect || expC < bestDirect.expectedChaos) {
        const fam = findEldritchFamilyById(dataset, second.familyId)
        const tierObj = fam?.tiers.find((x) => x.tier === t)
        const secondEldDisplay = normalizeSimplifiedCnText(
          translateAffixTextToCn(tierObj?.text || fam?.name || '', { eldritch: { familyId: second.familyId, source: second.source } })
        ).replace(/\r?\n/g, ' / ')
        const q50 = Math.max(1, Math.ceil(Math.log(0.5) / Math.log(Math.max(1e-9, 1 - roll.hitProbFirst)))) * p.unitChaos
        const q90 = Math.max(1, Math.ceil(Math.log(0.1) / Math.log(Math.max(1e-9, 1 - roll.hitProbFirst)))) * p.unitChaos
        bestDirect = {
          valid: true,
          source: second.source,
          familyId: second.familyId,
          targetTier: secondTier,
          usesConflict: false,
          expectedChaos: expC,
          p50Chaos: q50,
          p90Chaos: q90,
          expectedAttempts: orbs,
          hitProbability: roll.hitProbFirst,
          resources: [{ resourceId: def.resourceId, resourceName: def.name, amount: orbs }],
          methodLabel: `${def.name}直刷${ELDRITCH_TIER_LABELS[t]}(T${t})`,
          actionSummary: `第一侧完成后，使用【${def.name}】单独洗出${ELDRITCH_SOURCE_LABELS[second.source]}隐式「${secondEldDisplay}」（不影响已完成侧，期望 ${orbs.toFixed(1)} 颗）`,
          successCondition: `获得 ≥${ELDRITCH_TIER_LABELS[secondTier]}(T${secondTier}) ${ELDRITCH_SOURCE_LABELS[second.source]}隐式`,
          failureFallback: `未命中则继续点【${def.name}】`
        }
      }
    }
    if (!bestDirect) {
      return { active: true, valid: false, unpriced: missing2.length > 0, missingPrices: missing2, error: '第二侧古灵隐式无法直刷或缺少价格' }
    }
    return {
      active: true,
      valid: true,
      expectedChaos: s1.expectedChaos + bestDirect.expectedChaos,
      p50Chaos: s1.p50Chaos + bestDirect.p50Chaos,
      p90Chaos: s1.p90Chaos + bestDirect.p90Chaos,
      resources: sumCosts([s1.resources, bestDirect.resources]),
      stages: [s1, bestDirect]
    }
  }

  // Both sides require T5+ (only T5 + T5 is physically reachable!):
  // Direct Embers/Ichors cap at T4 (Exceptional), so after any direct roll a + b <= 6 + 4 = 10.
  // Orb of Conflict maps (a, b) -> (min(6, a+1), b-1) or (a-1, min(6, b+1)), preserving a' + b' <= a + b <= 10.
  // Therefore T6 + T6 (sum 12) and T6 + T5 (sum 11) are mathematically unreachable in PoE 1.
  if (firstTier + secondTier > 10) {
    return {
      active: true,
      valid: false,
      error: `古灵余烬/溶液直接附魔上限为卓越(T4)，且冲突石每次升一侧 1 阶必降另一侧 1 阶，双侧隐式总阶数恒满足 ≤ 10，无法同时达成 T${firstTier} + T${secondTier}（常规冲突工艺最高仅可达 T6 + T4 或 T5 + T5）`
    }
  }

  // Both are T5: push `first` to T6, then roll `second` to T4 and Conflict -> (T5, T5) with p = conflictUpgradeChance(4, 6) = 0.72!
  const pushTo6 = solveSingleEldritchSideMarkov(dataset, base, itemLevel, first.source, first.familyId, 6, priceMap, seed)
  if (!pushTo6.valid) return { active: true, ...pushTo6 }
  const def4 = eldritchDirectDefinition(second.source, 4)
  const roll4 = solveEldritchDirectRollAttempts(dataset, base, itemLevel, second.source, 4, second.familyId)
  const p4 = def4 ? resolveUnitChaos(def4.resourceId, def4.name, priceMap) : { valid: false }
  const conflictDef = ELDRITCH_CURRENCY_DEFINITIONS.find((e) => e.kind === 'conflict')
  const pConf = resolveUnitChaos(conflictDef.resourceId, conflictDef.name, priceMap)
  if (!roll4 || !p4.valid || !pConf.valid) {
    return { active: true, valid: false, unpriced: true, missingPrices: [], error: '缺少双 T5 古灵隐式所需卓越通货或冲突石价格' }
  }
  const pSuccess = conflictUpgradeChance(4, 6) // 0.72; on failure (0.28), first side stays min(6, 6+1) = 6!! So we never lose T6 on first side!!
  const roll4Cost = roll4.expectedFromNull * p4.unitChaos
  const attempts = 1 / pSuccess
  const step2Chaos = attempts * (roll4Cost + pConf.unitChaos)
  const step2Res = [
    { resourceId: def4.resourceId, resourceName: def4.name, amount: attempts * roll4.expectedFromNull },
    { resourceId: conflictDef.resourceId, resourceName: conflictDef.name, amount: attempts }
  ]
  const step2Stage = {
    valid: true,
    source: second.source,
    familyId: second.familyId,
    targetTier: 5,
    usesConflict: true,
    expectedChaos: step2Chaos,
    p50Chaos: roll4Cost + pConf.unitChaos,
    p90Chaos: Math.ceil(Math.log(0.1) / Math.log(1 - pSuccess)) * (roll4Cost + pConf.unitChaos),
    expectedAttempts: attempts,
    hitProbability: pSuccess,
    resources: step2Res,
    methodLabel: `${def4.name}刷 T4 + 冲突石冲双 T5 (72%)`,
    actionSummary: `第一侧升至完美(T6)后，用【${def4.name}】洗出第二侧卓越(T4)并点 1 颗【冲突石】：72% 概率直接达成双精美(T5+T5)；若失败第一侧仍保持 T6，仅需重刷第二侧 T4 再点冲突石`,
    successCondition: '两侧同时达到精美(T5)古灵隐式',
    failureFallback: `若冲突石未升第二侧（第一侧保持 T6 不掉），重新用【${def4.name}】刷出 T4 再点冲突石`
  }
  return {
    active: true,
    valid: true,
    expectedChaos: pushTo6.expectedChaos + step2Chaos,
    p50Chaos: pushTo6.p50Chaos + step2Stage.p50Chaos,
    p90Chaos: pushTo6.p90Chaos + step2Stage.p90Chaos,
    resources: sumCosts([pushTo6.resources, step2Res]),
    stages: [pushTo6, step2Stage]
  }
}

export function rankTopFossilCombos(dataset, base, itemLevel, variant, targetSpecs, priceMap = {}, maxResults = 6, goalSpec = null) {
  const isPoolGoal = Boolean(
    goalSpec
    && Array.isArray(goalSpec.pools)
    && goalSpec.pools.some((p) => Number(p?.optionalMinCount) > 0)
  )
  const effectiveTargets = isPoolGoal
    ? [
        ...(goalSpec.requiredSpecs || []),
        ...goalSpec.pools.filter((p) => Number(p?.optionalMinCount) > 0).flatMap((p) => p.specs || [])
      ]
    : (targetSpecs || [])
  if (!effectiveTargets.length) return []
  const needsGem = effectiveTargets.some((t) => t.modifier?.source === 'delve' || t.tags?.includes('gem'))

  let baseP = 0
  let baseS = 0
  const preOccupiedGroups = new Set()
  if (variant?.kind === 'fractured' && variant?.fracturedTierId) {
    const loc = findTierById(dataset, variant.fracturedTierId)
    if (loc?.modifier) {
      if (loc.modifier.affixType === 'prefix') baseP = 1
      else baseS = 1
      if (loc.modifier.groupId) preOccupiedGroups.add(loc.modifier.groupId)
    }
  }

  const emptyState = {
    rarity: 'rare',
    prefixes: baseP ? [{ groupId: [...preOccupiedGroups][0], fractured: true }] : [],
    suffixes: baseS ? [{ groupId: [...preOccupiedGroups][0], fractured: true }] : [],
    influences: variant?.influences ?? [],
    meta: {}
  }
  const sources = needsGem ? ['natural', 'delve', ...(variant?.influences ?? [])] : ['natural', ...(variant?.influences ?? [])]
  const rawPool = eligibleModifierTiers(dataset, base, itemLevel, variant, emptyState, { sources })
  if (!rawPool.length) return []

  const maxP = base?.maxAffixes?.prefix ?? 3
  const maxS = base?.maxAffixes?.suffix ?? 3
  const rareCountDist = (maxP + maxS) <= 4
    ? [{ total: 3, p: 0.65 }, { total: 4, p: 0.35 }]
    : [{ total: 4, p: 8 / 12 }, { total: 5, p: 3 / 12 }, { total: 6, p: 1 / 12 }]

  if (isPoolGoal) {
    const requiredSpecs = goalSpec.requiredSpecs || []
    const activePools = goalSpec.pools.filter((p) => Number(p?.optionalMinCount) > 0)

    // Group optional pool specs by unique groupId within each pool
    const poolSlots = []
    const poolSlotRange = []
    for (let pi = 0; pi < activePools.length; pi += 1) {
      const pool = activePools[pi]
      const byGroup = new Map()
      for (const sp of pool.specs || []) {
        const gid = sp.groupId || sp.modifier?.groupId || sp.goalId
        if (!byGroup.has(gid)) {
          byGroup.set(gid, {
            poolIdx: pi,
            side: pool.side,
            groupId: gid,
            specs: [],
            eqGroups: new Set([gid])
          })
        }
        const slot = byGroup.get(gid)
        slot.specs.push(sp)
        for (const eg of sp.equivalentGroupIds || []) slot.eqGroups.add(eg)
      }
      const start = poolSlots.length
      for (const slot of byGroup.values()) poolSlots.push(slot)
      poolSlotRange.push({ start, end: poolSlots.length, pool })
    }

    const reqGroupIds = requiredSpecs.map((sp) => sp.groupId || sp.modifier?.groupId || sp.goalId)
    const compiledPool = []
    const baseSlotHitW = new Float64Array(poolSlots.length)
    for (const entry of rawPool) {
      const isDelve = entry.modifier.source === 'delve'
      const isDelveGem = isDelve && entry.modifier.tags.includes('gem')
      const isPrefix = entry.modifier.affixType === 'prefix'
      const gid = entry.modifier.groupId || entry.modifier.id
      const reqGroupIdxs = []
      const reqHitIdxs = []
      for (let i = 0; i < requiredSpecs.length; i += 1) {
        if (entry.modifier.affixType !== requiredSpecs[i].affixType) continue
        if (gid === reqGroupIds[i] || requiredSpecs[i].equivalentGroupIds?.includes(gid)) {
          reqGroupIdxs.push(i)
        }
        if (entrySatisfiesTargetSpec(entry.modifier, entry.tier, requiredSpecs[i])) {
          reqHitIdxs.push(i)
          if (!reqGroupIdxs.includes(i)) reqGroupIdxs.push(i)
        }
      }
      const slotGroupIdxs = []
      const slotHitIdxs = []
      for (let si = 0; si < poolSlots.length; si += 1) {
        const slot = poolSlots[si]
        if (entry.modifier.affixType !== slot.side) continue
        if (slot.eqGroups.has(gid)) slotGroupIdxs.push(si)
        if (slot.specs.some((sp) => entrySatisfiesTargetSpec(entry.modifier, entry.tier, sp))) {
          slotHitIdxs.push(si)
          if (!slotGroupIdxs.includes(si)) slotGroupIdxs.push(si)
          if (!isDelve) baseSlotHitW[si] += entry.weight
        }
      }
      compiledPool.push({
        modifier: entry.modifier,
        tier: entry.tier,
        weight: entry.weight,
        isDelve,
        isDelveGem,
        isPrefix,
        gid,
        reqGroupIdxs,
        reqHitIdxs,
        slotGroupIdxs,
        slotHitIdxs
      })
    }

    // Candidate fossils: allow "drop weak pool mod" (弃车保帅)!
    // Reject a fossil ONLY if it blocks any requiredSpec OR leaves a pool with < optionalMinCount surviving unique groupIds.
    const candidateFossils = []
    for (const def of FOSSIL_DEFINITIONS) {
      if (!def.supported) continue
      if (['bloodstained', 'fractured', 'hollow', 'glyphic', 'tangled', 'gilded'].includes(def.special)) continue
      if (def.special === 'faceted' && !needsGem) continue
      const res = resolveUnitChaos(`fossil:${def.id}`, def.name, priceMap)
      if (!res.valid) continue
      const blocksReq = requiredSpecs.some((spec) =>
        spec.modifier && fossilWeightMultiplier(spec.modifier, spec.requiredTier || spec.modifier.tiers[0], [def]) === 0
      )
      if (blocksReq) continue
      let poolsSurvive = true
      for (let pi = 0; pi < activePools.length; pi += 1) {
        const { start, end, pool } = poolSlotRange[pi]
        let survivingUnique = 0
        for (let si = start; si < end; si += 1) {
          const slot = poolSlots[si]
          const anyAlive = slot.specs.some((sp) =>
            sp.modifier && fossilWeightMultiplier(sp.modifier, sp.requiredTier || sp.modifier.tiers[0], [def]) > 0
          )
          if (anyAlive) survivingUnique += 1
        }
        if (survivingUnique < pool.optionalMinCount) {
          poolsSurvive = false
          break
        }
      }
      if (!poolsSurvive) continue
      candidateFossils.push({ def, unitChaos: res.unitChaos })
    }
    if (!candidateFossils.length) return []

    const resonatorPriceBySockets = new Map()
    for (const res of CHAOTIC_RESONATORS) {
      const p = resolveUnitChaos(`resonator:${res.id}`, res.name, priceMap)
      if (p.valid) resonatorPriceBySockets.set(res.sockets, { resonator: res, unitChaos: p.unitChaos })
    }

    // Dynamic-OR side hit probability for draws <= 3 with required targets + 1..3 pools on that side
    const evalSidePoolHitProb = (sideTotalW, groupCount, sideReqList, sidePoolList, draws) => {
      const r = sideReqList.length
      const pCount = sidePoolList.length
      const minSlots = r + sidePoolList.reduce((s, p) => s + p.minK, 0)
      if (minSlots === 0) return 1
      if (draws < minSlots || groupCount < minSlots) return 0
      for (const req of sideReqList) {
        if (!(req.hitW > 0) || !(req.groupW > 0)) return 0
      }
      let sumSpecialGroupW = sideReqList.reduce((s, x) => s + x.groupW, 0)
      let specialGroupCount = r
      for (const pl of sidePoolList) {
        if (pl.slots.length < pl.minK) return 0
        sumSpecialGroupW += pl.totalGroupW
        specialGroupCount += pl.slots.length
      }
      const otherGroups = Math.max(0, groupCount - specialGroupCount)
      const otherTotalW = Math.max(0, sideTotalW - sumSpecialGroupW)

      // State key: reqHitMask + reqBurnMask + per-pool (hits, used)
      let dp = new Map()
      const initKey = `0:0:${sidePoolList.map(() => '0,0').join(';')}`
      dp.set(initKey, 1)

      for (let step = 0; step < draws; step += 1) {
        const next = new Map()
        const addP = (k, v) => { if (v > 1e-15) next.set(k, (next.get(k) || 0) + v) }
        for (const [key, curP] of dp) {
          const [rHitStr, rBurnStr, poolStr] = key.split(':')
          const rHit = Number(rHitStr)
          const rBurn = Number(rBurnStr)
          const pStates = pCount > 0
            ? poolStr.split(';').map((seg) => seg.split(',').map(Number))
            : []

          let drawnSpecial = 0
          let remReqW = 0
          for (let i = 0; i < r; i += 1) {
            if ((rHit | rBurn) & (1 << i)) drawnSpecial += 1
            else remReqW += sideReqList[i].groupW
          }
          let remPoolW = 0
          for (let pi = 0; pi < pCount; pi += 1) {
            const [, used] = pStates[pi]
            drawnSpecial += used
            const pl = sidePoolList[pi]
            const remCnt = Math.max(0, pl.slots.length - used)
            if (remCnt > 0) remPoolW += pl.totalGroupW * (remCnt / pl.slots.length)
          }
          const junkDrawn = Math.max(0, step - drawnSpecial)
          const remOtherW = (otherGroups > 0 && junkDrawn < otherGroups)
            ? otherTotalW * ((otherGroups - junkDrawn) / otherGroups)
            : 0
          const denom = remReqW + remPoolW + remOtherW
          if (!(denom > 0)) {
            addP(key, curP)
            continue
          }

          if (remOtherW > 0) {
            addP(key, curP * (remOtherW / denom))
          }
          for (let i = 0; i < r; i += 1) {
            if ((rHit | rBurn) & (1 << i)) continue
            const req = sideReqList[i]
            const missW = Math.max(0, req.groupW - req.hitW)
            if (req.hitW > 0) addP(`${rHit | (1 << i)}:${rBurn}:${poolStr}`, curP * (req.hitW / denom))
            if (missW > 0) addP(`${rHit}:${rBurn | (1 << i)}:${poolStr}`, curP * (missW / denom))
          }
          for (let pi = 0; pi < pCount; pi += 1) {
            const [hits, used] = pStates[pi]
            const pl = sidePoolList[pi]
            const remCnt = Math.max(0, pl.slots.length - used)
            if (remCnt <= 0) continue
            const wPool = pl.totalGroupW * (remCnt / pl.slots.length)
            const hitRatio = pl.totalGroupW > 0 ? Math.min(1, pl.totalHitW / pl.totalGroupW) : 0
            const wHit = wPool * hitRatio
            const wMiss = Math.max(0, wPool - wHit)
            if (wHit > 0) {
              const ns = pStates.map((st, idx) => (idx === pi ? [Math.min(pl.minK, st[0] + 1), st[1] + 1] : st))
              addP(`${rHit}:${rBurn}:${ns.map((x) => `${x[0]},${x[1]}`).join(';')}`, curP * (wHit / denom))
            }
            if (wMiss > 0) {
              const ns = pStates.map((st, idx) => (idx === pi ? [st[0], st[1] + 1] : st))
              addP(`${rHit}:${rBurn}:${ns.map((x) => `${x[0]},${x[1]}`).join(';')}`, curP * (wMiss / denom))
            }
          }
        }
        dp = next
      }

      const fullReqMask = (1 << r) - 1
      let hitProb = 0
      for (const [key, curP] of dp) {
        const [rHitStr, , poolStr] = key.split(':')
        if (Number(rHitStr) !== fullReqMask) continue
        if (pCount === 0) {
          hitProb += curP
          continue
        }
        const pStates = poolStr.split(';').map((seg) => seg.split(',').map(Number))
        if (pStates.every((st, pi) => st[0] >= sidePoolList[pi].minK)) {
          hitProb += curP
        }
      }
      return Math.max(0, Math.min(1, hitProb))
    }

    const computeSideDrawDistPool = (totalWP, gP, totalWS, gS) => {
      const maxDrawP = Math.min(maxP - baseP, gP)
      const maxDrawS = Math.min(maxS - baseS, gS)
      const stride = 4
      const finalDist = new Float64Array(16)
      const maxExtra = Math.max(...rareCountDist.map((d) => d.total)) - (baseP + baseS)
      let dp = new Float64Array(16)
      dp[0] = 1
      for (let step = 0; step <= maxExtra; step += 1) {
        const curTotal = baseP + baseS + step
        for (const entry of rareCountDist) {
          if (entry.total === curTotal) {
            for (let idx = 0; idx < 16; idx += 1) finalDist[idx] += dp[idx] * entry.p
          }
        }
        if (step === maxExtra) break
        const next = new Float64Array(16)
        for (let kp = 0; kp <= maxDrawP; kp += 1) {
          const ks = step - kp
          if (ks < 0 || ks > maxDrawS) continue
          const p = dp[kp * stride + ks]
          if (!(p > 1e-15)) continue
          const canP = kp < maxDrawP
          const canS = ks < maxDrawS
          if (!canP && !canS) {
            next[kp * stride + ks] += p
            continue
          }
          const remWP = canP ? totalWP * ((gP - kp) / Math.max(1, gP)) : 0
          const remWS = canS ? totalWS * ((gS - ks) / Math.max(1, gS)) : 0
          const denom = remWP + remWS
          if (!(denom > 0)) {
            next[kp * stride + ks] += p
            continue
          }
          if (canP && remWP > 0) next[(kp + 1) * stride + ks] += p * (remWP / denom)
          if (canS && remWS > 0) next[kp * stride + (ks + 1)] += p * (remWS / denom)
        }
        dp = next
      }
      return finalDist
    }

    const scorePoolCombo = (fossilEntries, allowEmpty = false) => {
      const sockets = fossilEntries.length
      let resInfo = null
      if (!allowEmpty) {
        resInfo = resonatorPriceBySockets.get(sockets)
        if (!resInfo) return null
      }
      const fossils = fossilEntries.map((e) => e.def)
      const hasFaceted = fossils.some((f) => f.special === 'faceted')
      if (!allowEmpty && requiredSpecs.some((s) => s.modifier?.source === 'delve') && !hasFaceted) return null

      let totalWP = 0
      let totalWS = 0
      const groupsP = new Set()
      const groupsS = new Set()
      const reqHitW = new Float64Array(requiredSpecs.length)
      const reqGroupW = new Float64Array(requiredSpecs.length)
      const slotHitW = new Float64Array(poolSlots.length)
      const slotGroupW = new Float64Array(poolSlots.length)

      for (let idx = 0; idx < compiledPool.length; idx += 1) {
        const entry = compiledPool[idx]
        if (entry.isDelve && (!hasFaceted || !entry.isDelveGem)) continue
        const mult = fossils.length ? fossilWeightMultiplier(entry.modifier, entry.tier, fossils) : 1
        if (!(mult > 0)) continue
        const w = entry.weight * mult
        if (entry.isPrefix) {
          totalWP += w
          groupsP.add(entry.gid)
        } else {
          totalWS += w
          groupsS.add(entry.gid)
        }
        for (const i of entry.reqGroupIdxs) reqGroupW[i] += w
        for (const i of entry.reqHitIdxs) reqHitW[i] += w
        for (const si of entry.slotGroupIdxs) slotGroupW[si] += w
        for (const si of entry.slotHitIdxs) slotHitW[si] += w
      }

      for (let i = 0; i < requiredSpecs.length; i += 1) {
        if (!(reqHitW[i] > 0) || !(reqGroupW[i] > 0)) return null
      }

      const pReqList = []
      const sReqList = []
      for (let i = 0; i < requiredSpecs.length; i += 1) {
        const item = { groupW: reqGroupW[i], hitW: reqHitW[i] }
        if (requiredSpecs[i].affixType === 'prefix') pReqList.push(item)
        else sReqList.push(item)
      }

      const pPoolList = []
      const sPoolList = []
      const blockedPoolSpecs = []
      let survivingPoolSpecCount = 0

      for (let pi = 0; pi < activePools.length; pi += 1) {
        const { start, end, pool } = poolSlotRange[pi]
        const surviving = []
        for (let si = start; si < end; si += 1) {
          const slot = poolSlots[si]
          if (slotHitW[si] > 0 && slotGroupW[si] > 0) {
            surviving.push({ groupW: slotGroupW[si], hitW: slotHitW[si], slot })
            survivingPoolSpecCount += slot.specs.length
          } else if (baseSlotHitW[si] > 0 || slot.specs.some((sp) => sp.hasNaturalRoll)) {
            for (const sp of slot.specs) blockedPoolSpecs.push(sp)
          }
        }
        if (surviving.length < pool.optionalMinCount) return null
        const plObj = {
          minK: pool.optionalMinCount,
          slots: surviving,
          totalGroupW: surviving.reduce((s, x) => s + x.groupW, 0),
          totalHitW: surviving.reduce((s, x) => s + x.hitW, 0)
        }
        if (pool.side === 'prefix') pPoolList.push(plObj)
        else sPoolList.push(plObj)
      }

      const gP = groupsP.size
      const gS = groupsS.size
      let targetSideOtherGroups = 0
      let targetSideOtherW = 0
      if (pReqList.length > 0 || pPoolList.length > 0) {
        const pSpecialG = pReqList.length + pPoolList.reduce((s, pl) => s + pl.slots.length, 0)
        const pSpecialW = pReqList.reduce((s, x) => s + x.groupW, 0) + pPoolList.reduce((s, pl) => s + pl.totalGroupW, 0)
        targetSideOtherGroups += Math.max(0, gP - pSpecialG)
        targetSideOtherW += Math.max(0, totalWP - pSpecialW)
      }
      if (sReqList.length > 0 || sPoolList.length > 0) {
        const sSpecialG = sReqList.length + sPoolList.reduce((s, pl) => s + pl.slots.length, 0)
        const sSpecialW = sReqList.reduce((s, x) => s + x.groupW, 0) + sPoolList.reduce((s, pl) => s + pl.totalGroupW, 0)
        targetSideOtherGroups += Math.max(0, gS - sSpecialG)
        targetSideOtherW += Math.max(0, totalWS - sSpecialW)
      }

      const pHitByK = [0, 1, 2, 3].map((k) => evalSidePoolHitProb(totalWP, gP, pReqList, pPoolList, k))
      const sHitByK = [0, 1, 2, 3].map((k) => evalSidePoolHitProb(totalWS, gS, sReqList, sPoolList, k))
      const drawDist = computeSideDrawDistPool(totalWP, gP, totalWS, gS)

      let approxJointProb = 0
      for (let kp = 0; kp <= 3; kp += 1) {
        const pp = pHitByK[kp]
        if (!(pp > 0)) continue
        for (let ks = 0; ks <= 3; ks += 1) {
          const sp = sHitByK[ks]
          if (!(sp > 0)) continue
          const dp = drawDist[kp * 4 + ks]
          if (dp > 0) approxJointProb += dp * pp * sp
        }
      }
      if (!(approxJointProb > 0)) return null
      if (allowEmpty) {
        return { approxJointProb, targetSideOtherGroups, targetSideOtherW }
      }

      const attemptChaos = resInfo.unitChaos + fossilEntries.reduce((s, f) => s + f.unitChaos, 0)
      const estExpectedChaos = attemptChaos / Math.max(1e-12, approxJointProb)
      return {
        sockets,
        resonator: resInfo.resonator,
        fossils,
        attemptChaos,
        approxJointProb,
        estExpectedChaos,
        targetSideOtherGroups,
        targetSideOtherW,
        blockedPoolSpecs,
        survivingPoolSpecCount,
        costs: [
          { resourceId: `resonator:${resInfo.resonator.id}`, resourceName: resInfo.resonator.name, amount: 1 },
          ...fossils.map((f) => ({ resourceId: `fossil:${f.id}`, resourceName: f.name, amount: 1 }))
        ]
      }
    }

    const baseBaseline = scorePoolCombo([], true)
    const baseOtherGroups = baseBaseline?.targetSideOtherGroups ?? 999
    const baseOtherW = baseBaseline?.targetSideOtherW ?? 1e9

    const allScored = []
    const singleScored = []
    for (let i = 0; i < candidateFossils.length; i += 1) {
      const s = scorePoolCombo([candidateFossils[i]])
      if (s) {
        allScored.push(s)
        singleScored.push({ f: candidateFossils[i], s })
      }
    }

    const singleByCost = [...singleScored]
      .sort((a, b) => a.s.estExpectedChaos - b.s.estExpectedChaos)
      .slice(0, 10)
    const singleByBlocking = [...singleScored]
      .filter((x) => x.s.targetSideOtherGroups < baseOtherGroups || x.s.targetSideOtherW < baseOtherW * 0.85)
      .sort((a, b) =>
        (a.s.targetSideOtherGroups - b.s.targetSideOtherGroups)
        || (a.s.targetSideOtherW - b.s.targetSideOtherW)
        || (a.s.estExpectedChaos - b.s.estExpectedChaos)
      )
      .slice(0, 10)

    const topSingleSet = new Set()
    const topSingle = []
    for (const x of [...singleByCost, ...singleByBlocking]) {
      if (topSingleSet.has(x.f)) continue
      topSingleSet.add(x.f)
      topSingle.push(x.f)
      if (topSingle.length >= 18) break
    }

    const selectBeam = (scoredList, costLimit, blockLimit) => {
      const byCost = [...scoredList].sort((a, b) => a.s.estExpectedChaos - b.s.estExpectedChaos).slice(0, costLimit)
      const byBlock = [...scoredList]
        .sort((a, b) =>
          (a.s.targetSideOtherGroups - b.s.targetSideOtherGroups)
          || (a.s.targetSideOtherW - b.s.targetSideOtherW)
          || (a.s.estExpectedChaos - b.s.estExpectedChaos)
        )
        .slice(0, blockLimit)
      const seen = new Set()
      const out = []
      for (const item of [...byCost, ...byBlock]) {
        if (seen.has(item)) continue
        seen.add(item)
        out.push(item)
      }
      return out
    }

    const twoSocketScored = []
    for (let i = 0; i < topSingle.length; i += 1) {
      for (let j = i + 1; j < topSingle.length; j += 1) {
        const s = scorePoolCombo([topSingle[i], topSingle[j]])
        if (s) {
          allScored.push(s)
          twoSocketScored.push({ combo: [topSingle[i], topSingle[j]], s })
        }
      }
    }

    const seenSignatures = new Set()
    const threeSocketScored = []
    for (const { combo } of selectBeam(twoSocketScored, 10, 8)) {
      for (const extra of topSingle) {
        if (combo.includes(extra)) continue
        const next = [...combo, extra]
        const sig = next.map((x) => x.def.id).sort().join('+')
        if (seenSignatures.has(sig)) continue
        seenSignatures.add(sig)
        const s = scorePoolCombo(next)
        if (s) {
          allScored.push(s)
          threeSocketScored.push({ combo: next, s })
        }
      }
    }

    for (const { combo } of selectBeam(threeSocketScored, 8, 6)) {
      for (const extra of topSingle) {
        if (combo.includes(extra)) continue
        const next = [...combo, extra]
        const sig = next.map((x) => x.def.id).sort().join('+')
        if (seenSignatures.has(sig)) continue
        seenSignatures.add(sig)
        const s = scorePoolCombo(next)
        if (s) allScored.push(s)
      }
    }

    allScored.sort((a, b) => a.estExpectedChaos - b.estExpectedChaos)
    const topRes = allScored.slice(0, maxResults)
    const topBlockCombos = [...allScored]
      .sort((a, b) =>
        (a.targetSideOtherGroups - b.targetSideOtherGroups)
        || (a.estExpectedChaos - b.estExpectedChaos)
      )
      .slice(0, 2)
    for (const bc of topBlockCombos) {
      if (!topRes.includes(bc) && topRes.length >= 2) {
        topRes[topRes.length - 1] = bc
        topRes.sort((a, b) => a.estExpectedChaos - b.estExpectedChaos)
      }
    }
    return topRes
  }

  // Pre-compile pool entries with target bitmask & side/group metadata for fast exact side-wise scoring!
  const pTargetIdxs = []
  const sTargetIdxs = []
  const targetGroupIds = targetSpecs.map((sp) => sp.groupId || sp.modifier?.groupId || sp.goalId)
  for (let i = 0; i < targetSpecs.length; i += 1) {
    if (targetSpecs[i].affixType === 'prefix') pTargetIdxs.push(i)
    else sTargetIdxs.push(i)
  }

  const compiledPool = []
  for (const entry of rawPool) {
    const isDelve = entry.modifier.source === 'delve'
    const isDelveGem = isDelve && entry.modifier.tags.includes('gem')
    const isPrefix = entry.modifier.affixType === 'prefix'
    const gid = entry.modifier.groupId || entry.modifier.id
    let hitMask = 0
    let groupMask = 0
    for (let i = 0; i < targetSpecs.length; i += 1) {
      if (entry.modifier.affixType !== targetSpecs[i].affixType) continue
      if (gid === targetGroupIds[i] || (targetSpecs[i].equivalentGroupIds?.includes(gid))) {
        groupMask |= (1 << i)
      }
      if (entrySatisfiesTargetSpec(entry.modifier, entry.tier, targetSpecs[i])) {
        hitMask |= (1 << i)
        groupMask |= (1 << i)
      }
    }
    compiledPool.push({
      modifier: entry.modifier,
      tier: entry.tier,
      weight: entry.weight,
      isDelve,
      isDelveGem,
      isPrefix,
      gid,
      hitMask,
      groupMask
    })
  }

  // Filter usable fossils (exclude destructive/corrupting/unpredictable specials like bloodstained, fractured, hollow, glyphic, tangled, gilded)
  const candidateFossils = []
  for (const def of FOSSIL_DEFINITIONS) {
    if (!def.supported) continue
    if (['bloodstained', 'fractured', 'hollow', 'glyphic', 'tangled', 'gilded'].includes(def.special)) continue
    if (def.special === 'faceted' && !needsGem) continue
    const res = resolveUnitChaos(`fossil:${def.id}`, def.name, priceMap)
    if (!res.valid) continue
    // Never pick a fossil that blocks ANY target modifier!
    const blocksTarget = targetSpecs.some((spec) =>
      spec.modifier && fossilWeightMultiplier(spec.modifier, spec.requiredTier || spec.modifier.tiers[0], [def]) === 0
    )
    if (blocksTarget) continue
    candidateFossils.push({ def, unitChaos: res.unitChaos })
  }

  if (!candidateFossils.length) return []

  const resonatorPriceBySockets = new Map()
  for (const res of CHAOTIC_RESONATORS) {
    const p = resolveUnitChaos(`resonator:${res.id}`, res.name, priceMap)
    if (p.valid) resonatorPriceBySockets.set(res.sockets, { resonator: res, unitChaos: p.unitChaos })
  }

  // Exact without-replacement side hit probability for m <= 3 targets drawn across `draws` picks from `groupCount` ModGroups.
  // Explicitly captures deterministic ModGroup exhaustion when `draws >= groupCount`!
  const evalSideHitProb = (sideTotalW, groupCount, sideTargets, draws) => {
    const m = sideTargets.length
    if (m === 0) return 1
    if (draws < m || groupCount < m) return 0
    let tierRatioProd = 1
    let sumTargetGroupW = 0
    for (let i = 0; i < m; i += 1) {
      const { groupW, hitW } = sideTargets[i]
      if (!(hitW > 0) || !(groupW > 0)) return 0
      tierRatioProd *= Math.min(1, hitW / groupW)
      sumTargetGroupW += groupW
    }
    // Exhaustion: drawing >= total surviving ModGroups guarantees hitting EVERY surviving ModGroup!
    if (draws >= groupCount) {
      return tierRatioProd
    }
    const otherGroups = Math.max(0, groupCount - m)
    const otherTotalW = Math.max(0, sideTotalW - sumTargetGroupW)
    const fullMask = (1 << m) - 1
    let dp = new Float64Array(1 << m)
    dp[0] = 1
    for (let step = 0; step < draws; step += 1) {
      const next = new Float64Array(1 << m)
      for (let mask = 0; mask <= fullMask; mask += 1) {
        const curP = dp[mask]
        if (!(curP > 1e-15)) continue
        let hitCount = 0
        let remTargetW = 0
        for (let i = 0; i < m; i += 1) {
          if (mask & (1 << i)) hitCount += 1
          else remTargetW += sideTargets[i].groupW
        }
        const junkDrawn = step - hitCount
        if (junkDrawn > otherGroups) continue
        const remOtherW = otherGroups > 0
          ? otherTotalW * ((otherGroups - junkDrawn) / otherGroups)
          : 0
        const denom = remOtherW + remTargetW
        if (!(denom > 0)) continue
        if (remOtherW > 0 && junkDrawn < otherGroups) {
          next[mask] += curP * (remOtherW / denom)
        }
        for (let i = 0; i < m; i += 1) {
          if (mask & (1 << i)) continue
          next[mask | (1 << i)] += curP * (sideTargets[i].groupW / denom)
        }
      }
      dp = next
    }
    return dp[fullMask] * tierRatioProd
  }

  // Exact 6-step slot DP computing (kp, ks) distribution under PoE 1 4/5/6 rare affix count + side weight / exhaustion dynamics!
  const computeSideDrawDist = (totalWP, gP, totalWS, gS) => {
    const maxDrawP = Math.min(maxP - baseP, gP)
    const maxDrawS = Math.min(maxS - baseS, gS)
    const stride = 4
    const finalDist = new Float64Array(16)
    const maxExtra = Math.max(...rareCountDist.map((d) => d.total)) - (baseP + baseS)

    let dp = new Float64Array(16)
    dp[0] = 1
    for (let step = 0; step <= maxExtra; step += 1) {
      const curTotal = baseP + baseS + step
      for (const entry of rareCountDist) {
        if (entry.total === curTotal) {
          for (let idx = 0; idx < 16; idx += 1) finalDist[idx] += dp[idx] * entry.p
        }
      }
      if (step === maxExtra) break
      const next = new Float64Array(16)
      for (let kp = 0; kp <= maxDrawP; kp += 1) {
        const ks = step - kp
        if (ks < 0 || ks > maxDrawS) continue
        const p = dp[kp * stride + ks]
        if (!(p > 1e-15)) continue
        const canP = kp < maxDrawP
        const canS = ks < maxDrawS
        if (!canP && !canS) {
          next[kp * stride + ks] += p
          continue
        }
        const remWP = canP ? totalWP * ((gP - kp) / Math.max(1, gP)) : 0
        const remWS = canS ? totalWS * ((gS - ks) / Math.max(1, gS)) : 0
        const denom = remWP + remWS
        if (!(denom > 0)) {
          next[kp * stride + ks] += p
          continue
        }
        if (canP && remWP > 0) next[(kp + 1) * stride + ks] += p * (remWP / denom)
        if (canS && remWS > 0) next[kp * stride + (ks + 1)] += p * (remWS / denom)
      }
      dp = next
    }
    return finalDist
  }

  const scoreCombo = (fossilEntries, allowEmpty = false) => {
    const sockets = fossilEntries.length
    let resInfo = null
    if (!allowEmpty) {
      resInfo = resonatorPriceBySockets.get(sockets)
      if (!resInfo) return null
    }
    const fossils = fossilEntries.map((e) => e.def)
    const hasFaceted = fossils.some((f) => f.special === 'faceted')
    if (!allowEmpty && targetSpecs.some((s) => s.modifier?.source === 'delve') && !hasFaceted) return null

    let totalWP = 0
    let totalWS = 0
    const groupsP = new Set()
    const groupsS = new Set()
    const hitWeights = new Float64Array(targetSpecs.length)
    const groupWeights = new Float64Array(targetSpecs.length)

    for (let idx = 0; idx < compiledPool.length; idx += 1) {
      const entry = compiledPool[idx]
      if (entry.isDelve && (!hasFaceted || !entry.isDelveGem)) continue
      const mult = fossils.length ? fossilWeightMultiplier(entry.modifier, entry.tier, fossils) : 1
      if (!(mult > 0)) continue
      const w = entry.weight * mult
      if (entry.isPrefix) {
        totalWP += w
        groupsP.add(entry.gid)
      } else {
        totalWS += w
        groupsS.add(entry.gid)
      }
      if (entry.groupMask) {
        let gm = entry.groupMask
        while (gm) {
          const bit = gm & -gm
          const tIdx = Math.clz32(bit) ^ 31
          groupWeights[tIdx] += w
          gm ^= bit
        }
      }
      if (entry.hitMask) {
        let hm = entry.hitMask
        while (hm) {
          const bit = hm & -hm
          const tIdx = Math.clz32(bit) ^ 31
          hitWeights[tIdx] += w
          hm ^= bit
        }
      }
    }

    for (let i = 0; i < targetSpecs.length; i += 1) {
      if (!(hitWeights[i] > 0) || !(groupWeights[i] > 0)) return null
    }

    const gP = groupsP.size
    const gS = groupsS.size
    const pTargets = pTargetIdxs.map((i) => ({ groupW: groupWeights[i], hitW: hitWeights[i] }))
    const sTargets = sTargetIdxs.map((i) => ({ groupW: groupWeights[i], hitW: hitWeights[i] }))

    // Compute blocking metrics specifically on the target-bearing side(s)!
    let targetSideOtherGroups = 0
    let targetSideOtherW = 0
    if (pTargets.length > 0) {
      targetSideOtherGroups += Math.max(0, gP - pTargets.length)
      targetSideOtherW += Math.max(0, totalWP - pTargets.reduce((s, t) => s + t.groupW, 0))
    }
    if (sTargets.length > 0) {
      targetSideOtherGroups += Math.max(0, gS - sTargets.length)
      targetSideOtherW += Math.max(0, totalWS - sTargets.reduce((s, t) => s + t.groupW, 0))
    }

    // Precompute side hit probs for k = 0..3
    const pHitByK = [0, 1, 2, 3].map((k) => evalSideHitProb(totalWP, gP, pTargets, k))
    const sHitByK = [0, 1, 2, 3].map((k) => evalSideHitProb(totalWS, gS, sTargets, k))
    const drawDist = computeSideDrawDist(totalWP, gP, totalWS, gS)

    let approxJointProb = 0
    for (let kp = 0; kp <= 3; kp += 1) {
      const pp = pHitByK[kp]
      if (!(pp > 0)) continue
      for (let ks = 0; ks <= 3; ks += 1) {
        const sp = sHitByK[ks]
        if (!(sp > 0)) continue
        const dp = drawDist[kp * 4 + ks]
        if (dp > 0) approxJointProb += dp * pp * sp
      }
    }
    if (!(approxJointProb > 0)) return null

    if (allowEmpty) {
      return { approxJointProb, targetSideOtherGroups, targetSideOtherW }
    }

    const attemptChaos = resInfo.unitChaos + fossilEntries.reduce((s, f) => s + f.unitChaos, 0)
    const estExpectedChaos = attemptChaos / Math.max(1e-12, approxJointProb)

    return {
      sockets,
      resonator: resInfo.resonator,
      fossils,
      attemptChaos,
      approxJointProb,
      estExpectedChaos,
      targetSideOtherGroups,
      targetSideOtherW,
      costs: [
        { resourceId: `resonator:${resInfo.resonator.id}`, resourceName: resInfo.resonator.name, amount: 1 },
        ...fossils.map((f) => ({ resourceId: `fossil:${f.id}`, resourceName: f.name, amount: 1 }))
      ]
    }
  }

  const baseBaseline = scoreCombo([], true)
  const baseOtherGroups = baseBaseline?.targetSideOtherGroups ?? 999
  const baseOtherW = baseBaseline?.targetSideOtherW ?? 1e9

  const allScored = []
  const singleScored = []
  // 1-socket
  for (let i = 0; i < candidateFossils.length; i += 1) {
    const s = scoreCombo([candidateFossils[i]])
    if (s) {
      allScored.push(s)
      singleScored.push({ f: candidateFossils[i], s })
    }
  }

  // P0-2: Union of top cost-efficient single fossils AND top pure-blocking single fossils on target side(s)!
  const singleByCost = [...singleScored]
    .sort((a, b) => a.s.estExpectedChaos - b.s.estExpectedChaos)
    .slice(0, 10)
  const singleByBlocking = [...singleScored]
    .filter((x) => x.s.targetSideOtherGroups < baseOtherGroups || x.s.targetSideOtherW < baseOtherW * 0.85)
    .sort((a, b) =>
      (a.s.targetSideOtherGroups - b.s.targetSideOtherGroups)
      || (a.s.targetSideOtherW - b.s.targetSideOtherW)
      || (a.s.estExpectedChaos - b.s.estExpectedChaos)
    )
    .slice(0, 10)

  const topSingleSet = new Set()
  const topSingle = []
  for (const x of [...singleByCost, ...singleByBlocking]) {
    if (topSingleSet.has(x.f)) continue
    topSingleSet.add(x.f)
    topSingle.push(x.f)
    if (topSingle.length >= 18) break
  }

  const selectBeamSeeds = (scoredList, costLimit, blockLimit) => {
    const byCost = [...scoredList].sort((a, b) => a.s.estExpectedChaos - b.s.estExpectedChaos).slice(0, costLimit)
    const byBlock = [...scoredList]
      .sort((a, b) =>
        (a.s.targetSideOtherGroups - b.s.targetSideOtherGroups)
        || (a.s.targetSideOtherW - b.s.targetSideOtherW)
        || (a.s.estExpectedChaos - b.s.estExpectedChaos)
      )
      .slice(0, blockLimit)
    const seen = new Set()
    const out = []
    for (const item of [...byCost, ...byBlock]) {
      if (seen.has(item)) continue
      seen.add(item)
      out.push(item)
    }
    return out
  }

  // 2-socket (all pairs of topSingle)
  const twoSocketScored = []
  for (let i = 0; i < topSingle.length; i += 1) {
    for (let j = i + 1; j < topSingle.length; j += 1) {
      const s = scoreCombo([topSingle[i], topSingle[j]])
      if (s) {
        allScored.push(s)
        twoSocketScored.push({ combo: [topSingle[i], topSingle[j]], s })
      }
    }
  }

  // 3-socket beam from top cost pairs U top blocking pairs
  const seenSignatures = new Set()
  const threeSocketScored = []
  for (const { combo } of selectBeamSeeds(twoSocketScored, 10, 8)) {
    for (const extra of topSingle) {
      if (combo.includes(extra)) continue
      const next = [...combo, extra]
      const sig = next.map((x) => x.def.id).sort().join('+')
      if (seenSignatures.has(sig)) continue
      seenSignatures.add(sig)
      const s = scoreCombo(next)
      if (s) {
        allScored.push(s)
        threeSocketScored.push({ combo: next, s })
      }
    }
  }

  // 4-socket beam from top cost triples U top blocking triples
  for (const { combo } of selectBeamSeeds(threeSocketScored, 10, 8)) {
    for (const extra of topSingle) {
      if (combo.includes(extra)) continue
      const next = [...combo, extra]
      const sig = next.map((x) => x.def.id).sort().join('+')
      if (seenSignatures.has(sig)) continue
      seenSignatures.add(sig)
      const s = scoreCombo(next)
      if (s) allScored.push(s)
    }
  }

  allScored.sort((a, b) => a.estExpectedChaos - b.estExpectedChaos)
  const topRes = allScored.slice(0, maxResults)
  // Also ensure the minimal-ModGroup blocking combo(s) get evaluated by exact DP even if slightly outside cost-rank cutoff
  const topBlockCombos = [...allScored]
    .sort((a, b) =>
      (a.targetSideOtherGroups - b.targetSideOtherGroups)
      || (a.estExpectedChaos - b.estExpectedChaos)
    )
    .slice(0, 2)
  for (const bc of topBlockCombos) {
    if (!topRes.includes(bc) && topRes.length >= 2) {
      topRes[topRes.length - 1] = bc
      topRes.sort((a, b) => a.estExpectedChaos - b.estExpectedChaos)
    }
  }
  return topRes
}
