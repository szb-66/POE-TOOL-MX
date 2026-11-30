import { createEligibleModifierTierResolver } from '../craftState.js'
import { normalizeCraftState } from '../model.js'
import { validateBaseVariant } from '../variantRules.js'
import { createSockets, isBaseDefenceEntry, naturalSocketLimit, rollBaseEntries, rollBaseEntriesWithDefencePercentile, singletonLinks } from '../equipmentPropertyRules.js'
import { CATALYST_LABELS } from '../catalystRules.js'
import { VAAL_OUTCOME_LABELS } from '../vaalRules.js'

export const SCOURING_COST = { resourceId: 'currency:scouring', resourceName: '重铸石', amount: 1 }

export const MANUAL_SOURCE_GROUPS = [
  ['base', '基础'], ['shaper', '塑界者'], ['elder', '裂界者'], ['crusader', '圣战'],
  ['redeemer', '救赎者'], ['hunter', '狩猎者'], ['warlord', '督军'], ['delve', '地心探险'],
  ['incursion', '穿越'], ['veiled', '隐匿'], ['crafted', '工艺台'], ['essence', '精华']
].map(([id, label]) => ({ id, label }))

export function createSeededRng(seed = 1) {
  let value = (Number(seed) >>> 0) || 1
  const rng = () => {
    value ^= value << 13
    value ^= value >>> 17
    value ^= value << 5
    return (value >>> 0) / 0x100000000
  }
  rng.state = () => value >>> 0
  return rng
}

export function normalizeVariant(value = {}) {
  return {
    kind: String(value.kind || 'normal'),
    influences: Array.isArray(value.influences) ? value.influences.map(String) : [],
    fracturedTierId: value.fracturedTierId ? String(value.fracturedTierId) : null,
    implicits: Array.isArray(value.implicits) ? value.implicits.map(String) : []
  }
}

export function createManualSession(dataset, input) {
  const base = dataset.bases.find((entry) => entry.id === input?.baseId)
  if (!base) throw new Error('所选底材不存在')
  const itemLevel = Math.max(1, Math.min(100, Math.trunc(Number(input.itemLevel) || 1)))
  if (itemLevel < base.requiredLevel) throw new Error(`物品等级不能低于底材需求等级 ${base.requiredLevel}`)
  const variant = normalizeVariant(input.variant)
  const validity = validateBaseVariant(base, variant)
  if (!validity.valid) throw new Error(validity.errors.map((entry) => entry.message).join('；'))
  const seed = (Number(input.seed) >>> 0) || 1
  const initialRng = createSeededRng(seed ^ 0x9e3779b9)
  const sockets = naturalSocketLimit(base, itemLevel) ? createSockets(1, base.requirements, initialRng) : []
  const baseDefence = rollBaseEntriesWithDefencePercentile(base.baseStats, initialRng)
  const initialState = normalizeCraftState({
    rarity: 'normal', influences: variant.influences, implicits: variant.implicits, quality: 0,
    baseDefencePercentile: baseDefence.percentile, baseStats: baseDefence.entries, baseImplicits: rollBaseEntries(base.implicitModifiers, initialRng),
    sockets, links: singletonLinks(sockets)
  })
  return {
    baseId: base.id,
    base: {
      id: base.id, name: base.name, displayName: base.displayName, itemClass: base.itemClass, categoryPath: base.categoryPath,
      maxAffixes: base.maxAffixes, requiredLevel: base.requiredLevel, requirements: base.requirements,
      qualityType: base.qualityType, socketLimit: base.socketLimit
    },
    itemLevel,
    variant,
    initialVariant: structuredClone(variant),
    seed,
    rngState: seed,
    state: structuredClone(initialState),
    initialState,
    awakenerDonor: null,
    initialAwakenerDonor: null,
    activeItemId: `item:${((Number(input.seed) >>> 0) || 1).toString(16)}:0`,
    pendingSplitResults: [],
    imprint: null,
    foreseeing: false,
    beastLevel: 83,
    history: [],
    future: []
  }
}

export function normalizeSessionAux(session) {
  session.activeItemId = String(session.activeItemId || `item:${(Number(session.seed) >>> 0).toString(16)}:0`)
  session.pendingSplitResults = Array.isArray(session.pendingSplitResults) ? session.pendingSplitResults.map((entry) => ({
    itemId: String(entry.itemId), state: normalizeCraftState(entry.state), variant: normalizeVariant(entry.variant ?? session.variant)
  })) : []
  session.imprint = session.imprint && typeof session.imprint === 'object' ? {
    itemId: String(session.imprint.itemId), state: normalizeCraftState(session.imprint.state), variant: normalizeVariant(session.imprint.variant)
  } : null
  session.foreseeing = Boolean(session.foreseeing)
  session.beastLevel = Math.max(68, Math.min(100, Math.trunc(Number(session.beastLevel) || 83)))
  return session
}

export function captureSessionAux(session) {
  normalizeSessionAux(session)
  return structuredClone({
    activeItemId: session.activeItemId,
    pendingSplitResults: session.pendingSplitResults,
    imprint: session.imprint,
    foreseeing: session.foreseeing
  })
}

export function restoreSessionAux(session, snapshot) {
  const value = snapshot ?? {}
  session.activeItemId = value.activeItemId
  session.pendingSplitResults = value.pendingSplitResults
  session.imprint = value.imprint
  session.foreseeing = value.foreseeing
  return normalizeSessionAux(session)
}

export function pendingSplitReason(session) {
  return session.pendingSplitResults?.length ? '请先选择一件分裂产物继续制作' : ''
}

export function consumeForeseeing(session) {
  const consumed = Boolean(session.foreseeing)
  session.foreseeing = false
  return consumed
}

export function beginItemMutation(inputSession) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const reason = pendingSplitReason(session)
  if (reason) throw new Error(reason)
  if (session.state.mirrored) throw new Error('镜像物品不能被修改')
  const auxBefore = captureSessionAux(session)
  consumeForeseeing(session)
  return { session, auxBefore }
}

export function actionContext(dataset, session, rng, poolItemLevel = session.itemLevel) {
  const base = dataset.bases.find((entry) => entry.id === session.baseId)
  const request = { baseId: session.baseId, itemLevel: poolItemLevel, variant: session.variant, targets: [] }
  return { dataset, base, request, state: session.state, rng, rollValueRng: rng, resolveEligibleModifierTiers: createEligibleModifierTierResolver(dataset, base, poolItemLevel, session.variant) }
}

export function hasMetaCraft(state) {
  return [...state.prefixes, ...state.suffixes].some((entry) => entry.metaCraft) || Object.values(state.meta ?? {}).some(Boolean)
}

export function selectByIndex(entries, rng) {
  return entries[Math.min(entries.length - 1, Math.floor(rng() * entries.length))]
}

export function summarize(before, after, action) {
  const beforeAffixes = [...before.prefixes, ...before.suffixes]
  const afterAffixes = [...after.prefixes, ...after.suffixes]
  const beforeIds = new Set(beforeAffixes.map((entry) => `${entry.tierId}:${entry.rolledValues?.join(',')}`))
  const afterIds = new Set(afterAffixes.map((entry) => `${entry.tierId}:${entry.rolledValues?.join(',')}`))
  const socketSignature = (state) => state.sockets.map((socket) => socket.color).join('-') || '无孔'
  const linkSignature = (state) => state.links.map((group) => group.length).join('+') || '无连接'
  const implicitSignature = (state) => [
    ...state.baseImplicits.map((entry) => entry.rolledText),
    ...['exarch', 'eater'].map((source) => state.eldritchImplicits[source]?.rolledText).filter(Boolean),
    state.vaalImplicit?.rolledText
  ]
  const baseDefenceSignature = (state) => state.baseStats.filter(isBaseDefenceEntry).map((entry) => ({ label: entry.label, values: entry.rolledValues, text: entry.rolledText }))
  const baseDefenceBefore = baseDefenceSignature(before)
  const baseDefenceAfter = baseDefenceSignature(after)
  const baseDefenceRolled = action.id === 'currency:sacred'
  const baseDefenceChanged = before.baseDefencePercentile !== after.baseDefencePercentile || JSON.stringify(baseDefenceBefore) !== JSON.stringify(baseDefenceAfter)
  const changes = []
  const catalystLabel = (quality) => quality?.type ? `${CATALYST_LABELS[quality.type] || quality.type} ${quality.amount}%` : '无催化剂品质'
  if (before.rarity !== after.rarity) changes.push(`${before.rarity} → ${after.rarity}`)
  if (before.corrupted !== after.corrupted) changes.push(after.corrupted ? '物品已腐化' : '腐化已移除')
  if (before.corruptionOutcome !== after.corruptionOutcome && after.corruptionOutcome) changes.push(`结果：${VAAL_OUTCOME_LABELS[after.corruptionOutcome]}`)
  if (before.quality !== after.quality) changes.push(`品质 ${before.quality}% → ${after.quality}%`)
  if (baseDefenceRolled || baseDefenceChanged) changes.push(`基础防御 ${before.baseDefencePercentile ?? '无'}% → ${after.baseDefencePercentile ?? '无'}%`)
  if (JSON.stringify(before.catalystQuality) !== JSON.stringify(after.catalystQuality)) changes.push(`催化剂品质 ${catalystLabel(before.catalystQuality)} → ${catalystLabel(after.catalystQuality)}`)
  if (socketSignature(before) !== socketSignature(after)) changes.push(`孔色 ${socketSignature(before)} → ${socketSignature(after)}`)
  if (linkSignature(before) !== linkSignature(after)) changes.push(`连接 ${linkSignature(before)} → ${linkSignature(after)}`)
  if (JSON.stringify(implicitSignature(before)) !== JSON.stringify(implicitSignature(after))) changes.push('固有词缀数值已重掷')
  if (beforeAffixes.length !== afterAffixes.length) changes.push(`词缀 ${beforeAffixes.length} → ${afterAffixes.length}`)
  return {
    actionId: action.id,
    actionName: action.name,
    rarityBefore: before.rarity,
    rarityAfter: after.rarity,
    corruptionOutcome: after.corruptionOutcome,
    corruptionOutcomeLabel: after.corruptionOutcome ? VAAL_OUTCOME_LABELS[after.corruptionOutcome] : '',
    corruptionReplacedImplicit: structuredClone(after.corruptionReplacedImplicit),
    added: afterAffixes.filter((entry) => !beforeIds.has(`${entry.tierId}:${entry.rolledValues?.join(',')}`)),
    removed: beforeAffixes.filter((entry) => !afterIds.has(`${entry.tierId}:${entry.rolledValues?.join(',')}`)),
    qualityChange: before.quality === after.quality ? null : { before: before.quality, after: after.quality },
    baseDefenceChange: baseDefenceRolled || baseDefenceChanged ? {
      percentileBefore: before.baseDefencePercentile, percentileAfter: after.baseDefencePercentile,
      before: baseDefenceBefore, after: baseDefenceAfter
    } : null,
    catalystQualityChange: JSON.stringify(before.catalystQuality) === JSON.stringify(after.catalystQuality) ? null : {
      before: structuredClone(before.catalystQuality), after: structuredClone(after.catalystQuality),
      beforeLabel: catalystLabel(before.catalystQuality), afterLabel: catalystLabel(after.catalystQuality)
    },
    socketChange: socketSignature(before) === socketSignature(after) ? null : { before: socketSignature(before), after: socketSignature(after) },
    linkChange: linkSignature(before) === linkSignature(after) ? null : { before: linkSignature(before), after: linkSignature(after) },
    implicitChange: JSON.stringify(implicitSignature(before)) === JSON.stringify(implicitSignature(after)) ? null : { before: implicitSignature(before), after: implicitSignature(after) },
    summary: `${action.name}：${changes.join('，') || '状态未改变'}`
  }
}
