import { toSimplifiedChinese } from '../localization/opencc.js'

const DATASET_INDEX_CACHE = new WeakMap()

export function normalizeBaseNameKey(value = '') {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function addBaseNameKey(map, rawName, base) {
  const key = normalizeBaseNameKey(rawName)
  if (!key) return
  const bucket = map.get(key)
  if (bucket) {
    if (!bucket.includes(base)) bucket.push(base)
  } else {
    map.set(key, [base])
  }
}

function buildDatasetIndex(dataset) {
  const basesById = new Map()
  const basesByName = new Map()
  const modifiersById = new Map()
  const modifiersByGoalId = new Map()
  const modifiersByProfileId = new Map()
  const tiersById = new Map()
  const craftedOptionsById = new Map()
  const eldritchFamiliesById = new Map()
  const corruptedFamiliesByItemClass = new Map()

  for (const base of dataset?.bases ?? []) {
    if (!base?.id) continue
    basesById.set(base.id, base)
    addBaseNameKey(basesByName, base.name, base)
    addBaseNameKey(basesByName, base.displayName, base)
    if (base.sourceId) {
      addBaseNameKey(basesByName, base.sourceId, base)
      addBaseNameKey(basesByName, String(base.sourceId).replace(/_/g, ' '), base)
    }
    if (base.name) {
      const simplified = toSimplifiedChinese(base.name, { from: 'tw', to: 'cn' })
      if (simplified && simplified !== base.name) addBaseNameKey(basesByName, simplified, base)
    }
  }

  const modifiers = Array.isArray(dataset?.modifiers)
    ? dataset.modifiers
    : (dataset?.modifierFamilies ?? []).flatMap((family) => family?.entries ?? [])

  for (const modifier of modifiers) {
    if (!modifier?.id) continue
    modifiersById.set(modifier.id, modifier)
    if (modifier.goalId && !modifiersByGoalId.has(modifier.goalId)) {
      modifiersByGoalId.set(modifier.goalId, modifier)
    }
    if (modifier.modifierProfileId) {
      const profileList = modifiersByProfileId.get(modifier.modifierProfileId)
      if (profileList) profileList.push(modifier)
      else modifiersByProfileId.set(modifier.modifierProfileId, [modifier])
    }
    for (const tier of modifier.tiers ?? []) {
      if (tier?.id && !tiersById.has(tier.id)) {
        tiersById.set(tier.id, { modifier, tier })
      }
    }
    for (const option of modifier.craftedOptions ?? []) {
      if (option?.id && !craftedOptionsById.has(option.id)) {
        craftedOptionsById.set(option.id, { modifier, option })
      }
      if (option?.optionId && !craftedOptionsById.has(option.optionId)) {
        craftedOptionsById.set(option.optionId, { modifier, option })
      }
    }
  }

  for (const family of dataset?.eldritchImplicitFamilies ?? []) {
    if (family?.id) eldritchFamiliesById.set(family.id, family)
  }

  for (const family of dataset?.corruptedImplicitFamilies ?? []) {
    for (const itemClass of family?.itemClasses ?? []) {
      const bucket = corruptedFamiliesByItemClass.get(itemClass)
      if (bucket) bucket.push(family)
      else corruptedFamiliesByItemClass.set(itemClass, [family])
    }
  }

  return Object.freeze({
    basesById,
    basesByName,
    modifiersById,
    modifiersByGoalId,
    modifiersByProfileId,
    tiersById,
    craftedOptionsById,
    eldritchFamiliesById,
    corruptedFamiliesByItemClass
  })
}

export function getDatasetIndex(dataset) {
  if (!dataset || typeof dataset !== 'object') {
    return buildDatasetIndex(null)
  }
  const cached = DATASET_INDEX_CACHE.get(dataset)
  if (cached) return cached
  const created = buildDatasetIndex(dataset)
  DATASET_INDEX_CACHE.set(dataset, created)
  return created
}

export function findBaseById(dataset, baseId) {
  if (!baseId) return null
  return getDatasetIndex(dataset).basesById.get(baseId) ?? null
}

export function findBasesByName(dataset, name) {
  const key = normalizeBaseNameKey(name)
  if (!key) return []
  const index = getDatasetIndex(dataset)
  const direct = index.basesByName.get(key)
  if (direct?.length) return direct
  const simplified = normalizeBaseNameKey(toSimplifiedChinese(name, { from: 'tw', to: 'cn' }))
  return simplified && simplified !== key ? (index.basesByName.get(simplified) ?? []) : []
}

export function findBaseByName(dataset, name, { requiredLevel = null, itemClass = null } = {}) {
  const matches = findBasesByName(dataset, name)
  if (!matches.length) return null
  if (matches.length === 1) return matches[0]
  const byClass = itemClass ? matches.filter((entry) => entry.itemClass === itemClass) : matches
  const pool = byClass.length ? byClass : matches
  if (requiredLevel != null) {
    const exact = pool.find((entry) => entry.requiredLevel === Number(requiredLevel))
    if (exact) return exact
  }
  return pool[0]
}

export function findModifierById(dataset, modifierId) {
  if (!modifierId) return null
  return getDatasetIndex(dataset).modifiersById.get(modifierId) ?? null
}

export function findModifierByGoalId(dataset, goalId) {
  if (!goalId) return null
  return getDatasetIndex(dataset).modifiersByGoalId.get(goalId) ?? null
}

export function getModifiersByProfileId(dataset, profileId) {
  if (!profileId) return []
  return getDatasetIndex(dataset).modifiersByProfileId.get(profileId) ?? []
}

export function findTierById(dataset, tierId) {
  if (!tierId) return null
  return getDatasetIndex(dataset).tiersById.get(tierId) ?? null
}

export function findEldritchFamilyById(dataset, familyId) {
  if (!familyId) return null
  return getDatasetIndex(dataset).eldritchFamiliesById.get(familyId) ?? null
}

export function getCorruptedFamiliesByItemClass(dataset, itemClass) {
  if (!itemClass) return []
  return getDatasetIndex(dataset).corruptedFamiliesByItemClass.get(itemClass) ?? []
}
