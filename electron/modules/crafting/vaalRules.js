import { renderRangeText, rollRange } from './equipmentPropertyRules.js'
import { getCorruptedFamiliesByItemClass } from './datasetIndex.js'
import { CRAFTING_SEASON_BASELINE } from '../../../shared/seasonBaseline.js'

export const VAAL_MODEL_VERSION = `${CRAFTING_SEASON_BASELINE.game}-${CRAFTING_SEASON_BASELINE.patch}-vaal-v1`
export const VAAL_OUTCOMES = Object.freeze(['implicit', 'white-sockets', 'rare-reforge', 'no-change'])
export const VAAL_OUTCOME_LABELS = Object.freeze({
  implicit: '腐化隐式', 'white-sockets': '白色插槽', 'rare-reforge': '稀有重铸', 'no-change': '仅腐化'
})

export function rollVaalOutcome(rng = Math.random) {
  return VAAL_OUTCOMES[Math.min(VAAL_OUTCOMES.length - 1, Math.floor(rng() * VAAL_OUTCOMES.length))]
}

export function corruptedImplicitCandidates(dataset, base, itemLevel) {
  return getCorruptedFamiliesByItemClass(dataset, base?.itemClass).flatMap((family) =>
    family.tiers
      .filter((tier) => tier.requiredLevel <= itemLevel && Number(tier.weights?.[base.itemClass]) > 0)
      .map((tier) => ({ family, tier, weight: Number(tier.weights[base.itemClass]) }))
  )
}

function pickWeighted(entries, rng) {
  const total = entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.weight) || 0), 0)
  if (!(total > 0)) return null
  let target = rng() * total
  for (const entry of entries) {
    target -= Math.max(0, Number(entry.weight) || 0)
    if (target <= 0) return entry
  }
  return entries.at(-1)
}

export function rollCorruptedImplicit(dataset, base, itemLevel, rng = Math.random) {
  const selected = pickWeighted(corruptedImplicitCandidates(dataset, base, itemLevel), rng)
  if (!selected) return null
  const valueRanges = structuredClone(selected.tier.values ?? [])
  const rolledValues = valueRanges.map((range) => rollRange(range, rng))
  return {
    source: 'vaal', familyId: selected.family.id, tierId: selected.tier.id, tier: selected.tier.tier,
    name: selected.family.name, text: selected.tier.text, rolledText: renderRangeText(selected.tier.text, rolledValues),
    valueRanges, rolledValues, displayTags: structuredClone(selected.tier.displayTags ?? selected.family.displayTags ?? []),
    weight: selected.weight
  }
}

export function replaceImplicitWithVaal(state, implicit, rng = Math.random) {
  const normalEntries = [
    ...(state.baseImplicits ?? []).map((entry) => ({
      source: 'base',
      id: String(entry.id ?? entry.tierId ?? entry.rolledText ?? entry.text ?? 'base-implicit'),
      text: String(entry.rolledText ?? entry.text ?? '')
    })),
    ...(state.implicits ?? []).map((entry) => ({
      source: entry === '物品会被商贩高价购买' ? 'gilded' : 'synthesized',
      id: String(entry),
      text: String(entry)
    }))
  ]
  let replaced = null
  if (normalEntries.length) {
    // 瓦尔腐化隐式会替换装备上全部普通/综合基底隐式
    state.baseImplicits = []
    state.implicits = []
    replaced = {
      source: normalEntries[0].source,
      id: normalEntries[0].id,
      text: normalEntries.map((entry) => entry.text).filter(Boolean).join('；') || normalEntries[0].id
    }
  } else {
    const eldritchEntries = ['exarch', 'eater']
      .filter((source) => state.eldritchImplicits?.[source])
      .map((source) => ({ source, entry: state.eldritchImplicits[source] }))
    if (eldritchEntries.length) {
      // 双古灵基底时仅随机替换其中 1 条，单古灵时替换该条
      const selected = eldritchEntries[Math.min(eldritchEntries.length - 1, Math.floor(rng() * eldritchEntries.length))]
      replaced = {
        source: selected.source,
        id: String(selected.entry.id ?? selected.entry.tierId ?? selected.source),
        text: String(selected.entry.rolledText ?? selected.entry.text ?? '')
      }
      state.eldritchImplicits[selected.source] = null
    }
  }
  state.vaalImplicit = structuredClone(implicit)
  return replaced
}

export function whitenSockets(state, rng = Math.random) {
  if (!state.sockets.length) return []
  const candidates = state.sockets.map((socket, index) => ({ socket, index })).filter(({ socket }) => socket.color !== 'W')
  if (!candidates.length) return []
  const first = candidates[Math.min(candidates.length - 1, Math.floor(rng() * candidates.length))]
  const changed = [first.index]
  first.socket.color = 'W'
  state.sockets.forEach((socket, index) => {
    if (index !== first.index && socket.color !== 'W' && rng() < 0.1) { socket.color = 'W'; changed.push(index) }
  })
  return changed
}
