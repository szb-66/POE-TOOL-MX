import { createDefaultActionRegistry } from './actionProviders.js'
import {
  MANUAL_SOURCE_GROUPS,
  createManualSession,
  createSeededRng,
  normalizeSessionAux,
  pendingSplitReason,
  restoreSessionAux
} from './manual/sessionState.js'
import { executeManualBeastcraft, executeSelectManualSplitResult, listManualBeastcrafts } from './manual/beastcraft.js'
import { executeManualBenchCraft, executeManualEssence, listManualBenchCrafts, listManualEssences } from './manual/essenceAndBench.js'
import { executeManualFossils, listManualFossils } from './manual/fossil.js'
import { executeManualHarvestCraft, listManualHarvestCrafts } from './manual/harvest.js'
import { executeManualEldritchCraft, listManualEldritchCrafts } from './manual/eldritch.js'
import {
  executeClearManualAwakenerDonor,
  executeConfigureManualAwakenerDonor,
  executeManualInfluenceCraft,
  listManualAwakenerDonorCandidates,
  listManualInfluenceCrafts
} from './manual/influence.js'
import { executeManualVeiledCraft, executeSelectManualVeiledOption, listManualVeiledCrafts } from './manual/veiled.js'
import { executeManualCurrency, inspectManualCurrencies, previewManualCurrency } from './manual/currency.js'

export {
  MANUAL_SOURCE_GROUPS,
  createManualSession,
  createSeededRng,
  inspectManualCurrencies,
  listManualAwakenerDonorCandidates,
  listManualBeastcrafts,
  listManualBenchCrafts,
  listManualEldritchCrafts,
  listManualEssences,
  listManualFossils,
  listManualHarvestCrafts,
  listManualInfluenceCrafts,
  listManualVeiledCrafts,
  previewManualCurrency
}

function manualCatalogs(dataset, session, registry) {
  const catalogs = {
    currencies: inspectManualCurrencies(dataset, session, registry),
    essences: listManualEssences(dataset, session),
    benchCrafts: listManualBenchCrafts(dataset, session),
    fossils: listManualFossils(dataset, session),
    harvest: listManualHarvestCrafts(dataset, session),
    eldritch: listManualEldritchCrafts(dataset, session),
    influence: listManualInfluenceCrafts(dataset, session),
    veiled: listManualVeiledCrafts(dataset, session),
    beastcraft: listManualBeastcrafts(dataset, session, { beastLevel: session.beastLevel }, registry)
  }
  const reason = pendingSplitReason(session)
  const blockingReason = reason || (session.state.mirrored ? '镜像物品不能被修改' : '')
  if (!blockingReason) return catalogs
  for (const [name, catalog] of Object.entries(catalogs)) {
    if (['currencies', 'beastcraft'].includes(name)) continue
    if (Array.isArray(catalog?.items)) catalog.items = catalog.items.map((entry) => ({ ...entry, canApply: false, selectable: false, unavailableReason: blockingReason }))
    if (Array.isArray(catalog?.resonators)) catalog.resonators = catalog.resonators.map((entry) => ({ ...entry, canApply: false, unavailableReason: blockingReason }))
    if ('executableCount' in (catalog ?? {})) catalog.executableCount = 0
    if ('canUnveil' in (catalog ?? {})) { catalog.canUnveil = false; catalog.unveilUnavailableReason = blockingReason }
  }
  return catalogs
}

function withCatalogs(dataset, result, registry) {
  return { ...result, ...manualCatalogs(dataset, result.session, registry) }
}

export function applyManualBeastcraft(dataset, inputSession, recipeId, input = {}, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualBeastcraft(dataset, inputSession, recipeId, input, registry), registry)
}

export function selectManualSplitResult(dataset, inputSession, itemId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeSelectManualSplitResult(inputSession, itemId), registry)
}

export function applyManualFossils(dataset, inputSession, input, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualFossils(dataset, inputSession, input), registry)
}

export function applyManualEldritchCraft(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualEldritchCraft(dataset, inputSession, actionId), registry)
}

export function applyManualHarvestCraft(dataset, inputSession, craftId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualHarvestCraft(dataset, inputSession, craftId), registry)
}

export function configureManualAwakenerDonor(dataset, inputSession, input) {
  return withCatalogs(dataset, executeConfigureManualAwakenerDonor(dataset, inputSession, input), createDefaultActionRegistry())
}

export function clearManualAwakenerDonor(dataset, inputSession, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeClearManualAwakenerDonor(inputSession), registry)
}

export function applyManualInfluenceCraft(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualInfluenceCraft(dataset, inputSession, actionId), registry)
}

export function applyManualVeiledCraft(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualVeiledCraft(dataset, inputSession, actionId), registry)
}

export function selectManualVeiledOption(dataset, inputSession, modifierId, tierId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeSelectManualVeiledOption(dataset, inputSession, modifierId, tierId), registry)
}

export function applyManualCurrency(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualCurrency(dataset, inputSession, actionId, registry), registry)
}

export function applyManualEssence(dataset, inputSession, essenceId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualEssence(dataset, inputSession, essenceId), registry)
}

export function applyManualBenchCraft(dataset, inputSession, benchCraftId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualBenchCraft(dataset, inputSession, benchCraftId, registry), registry)
}

export function undoManualAction(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const record = session.history.pop()
  if (!record) return { session, ...manualCatalogs(dataset, session, registry) }
  session.state = record.before
  session.rngState = record.rngBefore
  if (record.variantBefore) session.variant = structuredClone(record.variantBefore)
  if ('donorBefore' in record) session.awakenerDonor = structuredClone(record.donorBefore)
  if (record.auxBefore) restoreSessionAux(session, record.auxBefore)
  session.future.unshift(record)
  return { session, event: { summary: `已撤销：${record.event.actionName}` }, ...manualCatalogs(dataset, session, registry) }
}

export function redoManualAction(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const record = session.future.shift()
  if (!record) return { session, ...manualCatalogs(dataset, session, registry) }
  session.state = record.after
  session.rngState = record.rngAfter
  if (record.variantAfter) session.variant = structuredClone(record.variantAfter)
  if ('donorAfter' in record) session.awakenerDonor = structuredClone(record.donorAfter)
  if (record.auxAfter) restoreSessionAux(session, record.auxAfter)
  session.history.push(record)
  return { session, event: { ...structuredClone(record.event), summary: `已重做：${record.event.actionName}` }, ...manualCatalogs(dataset, session, registry) }
}

export function resetManualSession(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  session.state = structuredClone(session.initialState)
  if (session.initialVariant) session.variant = structuredClone(session.initialVariant)
  session.awakenerDonor = structuredClone(session.initialAwakenerDonor ?? null)
  session.activeItemId = `item:${(Number(session.seed) >>> 0).toString(16)}:0`
  session.pendingSplitResults = []
  session.imprint = null
  session.foreseeing = false
  session.beastLevel = 83
  session.rngState = session.seed
  session.history = []
  session.future = []
  return { session, event: { summary: '已重置为初始底材' }, ...manualCatalogs(dataset, session, registry) }
}
