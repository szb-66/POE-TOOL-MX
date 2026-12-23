import { createDefaultActionRegistry } from './actionProviders.js'
import { findBaseById } from './datasetIndex.js'
import { computeItemDisplayStats } from './localStatCalculator.js'
import {
  MANUAL_SOURCE_GROUPS,
  createManualSession,
  createSeededRng,
  normalizeSessionAux,
  pendingSplitReason,
  recombinatorDestroyedReason,
  restoreSessionAux
} from './manual/sessionState.js'
import { executeManualRecombinatorAction, listManualRecombinatorState } from './manual/recombinator.js'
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
import {
  executeManualVeiledCraft,
  executeOpenManualVeiledUnveil,
  executeSelectManualVeiledOption,
  listManualVeiledCrafts
} from './manual/veiled.js'
import {
  executeManualCurrency,
  inspectManualCurrencies,
  previewManualCurrency,
  switchMirrorSource
} from './manual/currency.js'
import { executeManualEdit } from './manual/itemEditor.js'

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
  listManualRecombinatorState,
  listManualVeiledCrafts,
  previewManualCurrency
}

export const MANUAL_TAB_NAMES = Object.freeze([
  'currency',
  'essence',
  'bench',
  'fossils',
  'harvest',
  'eldritch',
  'veiled',
  'influence',
  'beast',
  'recombinator'
])

const TAB_ALIASES = Object.freeze({
  currency: 'currency',
  currencies: 'currency',
  essence: 'essence',
  essences: 'essence',
  bench: 'bench',
  benchCrafts: 'bench',
  benchcrafts: 'bench',
  fossils: 'fossils',
  fossil: 'fossils',
  harvest: 'harvest',
  eldritch: 'eldritch',
  veiled: 'veiled',
  influence: 'influence',
  beast: 'beast',
  beastcraft: 'beast',
  recombinator: 'recombinator',
  recombine: 'recombinator'
})

const DOMAIN_ALIASES = Object.freeze({
  currency: 'currency',
  currencies: 'currency',
  essence: 'essence',
  essences: 'essence',
  bench: 'bench',
  benchcraft: 'bench',
  fossil: 'fossil',
  fossils: 'fossil',
  harvest: 'harvest',
  eldritch: 'eldritch',
  influence: 'influence',
  veiled: 'veiled',
  beastcraft: 'beastcraft',
  beast: 'beastcraft',
  split: 'split',
  recombinator: 'recombinator',
  recombine: 'recombinator'
})

export function normalizeManualTab(tab) {
  if (tab == null || tab === '') return 'currency'
  const key = String(tab).trim()
  const resolved = TAB_ALIASES[key] ?? TAB_ALIASES[key.toLowerCase()]
  if (!resolved) throw new Error(`未知制作页签：${tab}`)
  return resolved
}

export function normalizeManualDomain(domain) {
  const key = String(domain ?? '').trim().toLowerCase()
  const resolved = DOMAIN_ALIASES[key]
  if (!resolved) throw new Error(`未知制作域：${domain}`)
  return resolved
}

function applyBlockingOverlay(tabName, catalog, session) {
  if (tabName === 'recombinator') return catalog
  const destroyedReason = recombinatorDestroyedReason(session)
  if (destroyedReason) {
    if (Array.isArray(catalog)) {
      return catalog.map((entry) => ({ ...entry, canApply: false, unavailableReason: destroyedReason }))
    }
    if (catalog && typeof catalog === 'object') {
      if (Array.isArray(catalog.items)) {
        catalog.items = catalog.items.map((entry) => ({
          ...entry,
          canApply: false,
          selectable: false,
          unavailableReason: destroyedReason
        }))
      }
      if (Array.isArray(catalog.resonators)) {
        catalog.resonators = catalog.resonators.map((entry) => ({
          ...entry,
          canApply: false,
          unavailableReason: destroyedReason
        }))
      }
      if ('executableCount' in catalog) catalog.executableCount = 0
      if ('canUnveil' in catalog) {
        catalog.canUnveil = false
        catalog.unveilUnavailableReason = destroyedReason
      }
      if ('canOpenUnveil' in catalog) {
        catalog.canOpenUnveil = false
        catalog.openUnveilUnavailableReason = destroyedReason
      }
    }
    return catalog
  }
  if (['currency', 'currencies', 'beast', 'beastcraft'].includes(tabName)) return catalog
  const reason = pendingSplitReason(session)
  const blockingReason = reason || (session.state.mirrored ? '镜像物品不能被修改' : '')
  if (!blockingReason || !catalog || typeof catalog !== 'object') return catalog
  if (Array.isArray(catalog.items)) {
    catalog.items = catalog.items.map((entry) => ({
      ...entry,
      canApply: false,
      selectable: false,
      unavailableReason: blockingReason
    }))
  }
  if (Array.isArray(catalog.resonators)) {
    catalog.resonators = catalog.resonators.map((entry) => ({
      ...entry,
      canApply: false,
      unavailableReason: blockingReason
    }))
  }
  if ('executableCount' in catalog) catalog.executableCount = 0
  if ('canUnveil' in catalog) {
    catalog.canUnveil = false
    catalog.unveilUnavailableReason = blockingReason
  }
  if ('canOpenUnveil' in catalog) {
    catalog.canOpenUnveil = false
    catalog.openUnveilUnavailableReason = blockingReason
  }
  return catalog
}

export function getManualSingleTabCatalog(dataset, session, tab = 'currency', params = {}, registry = createDefaultActionRegistry()) {
  const normalizedTab = normalizeManualTab(tab)
  let catalog
  switch (normalizedTab) {
    case 'currency':
      catalog = inspectManualCurrencies(dataset, session, registry)
      break
    case 'essence':
      catalog = listManualEssences(dataset, session)
      break
    case 'bench':
      catalog = listManualBenchCrafts(dataset, session)
      break
    case 'fossils':
      catalog = listManualFossils(dataset, session)
      break
    case 'harvest':
      catalog = listManualHarvestCrafts(dataset, session)
      break
    case 'eldritch':
      catalog = listManualEldritchCrafts(dataset, session)
      break
    case 'veiled':
      catalog = listManualVeiledCrafts(dataset, session)
      break
    case 'influence':
      catalog = listManualInfluenceCrafts(dataset, session)
      break
    case 'beast':
      catalog = listManualBeastcrafts(dataset, session, { beastLevel: params?.beastLevel ?? session.beastLevel }, registry)
      break
    case 'recombinator':
      catalog = listManualRecombinatorState(dataset, session, params)
      break
  }
  return {
    tab: normalizedTab,
    catalog: applyBlockingOverlay(normalizedTab, catalog, session)
  }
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
    beastcraft: listManualBeastcrafts(dataset, session, { beastLevel: session.beastLevel }, registry),
    recombinator: listManualRecombinatorState(dataset, session)
  }
  for (const [name, catalog] of Object.entries(catalogs)) {
    applyBlockingOverlay(name, catalog, session)
  }
  return catalogs
}

function withCatalogs(dataset, result, registry) {
  return { ...result, ...manualCatalogs(dataset, result.session, registry) }
}

function ensureInitialItemLevel(session, fallbackLevel) {
  if (!Number.isFinite(Number(session.initialItemLevel))) {
    const level = Number.isFinite(Number(fallbackLevel)) ? fallbackLevel : session.itemLevel
    if (Number.isFinite(Number(level))) session.initialItemLevel = Math.trunc(Number(level))
  }
  return session
}

export function executeManualDomainAction(dataset, inputSession, { domain, actionId = '', payload = {} } = {}, registry = createDefaultActionRegistry()) {
  const normalizedDomain = normalizeManualDomain(domain)
  const safePayload = payload && typeof payload === 'object' ? payload : {}
  let result

  switch (normalizedDomain) {
    case 'currency':
      if (actionId === 'currency:switch-mirror-source' || actionId === 'session:switch-mirror-source') {
        result = switchMirrorSource(dataset, inputSession)
      } else {
        result = executeManualCurrency(dataset, inputSession, actionId, registry)
      }
      break
    case 'essence':
      result = executeManualEssence(dataset, inputSession, actionId)
      break
    case 'bench':
      result = executeManualBenchCraft(dataset, inputSession, actionId, registry)
      break
    case 'fossil': {
      const fossilIds = Array.isArray(safePayload.fossilIds) ? safePayload.fossilIds : []
      const sockets = safePayload.sockets != null ? safePayload.sockets : fossilIds.length
      result = executeManualFossils(dataset, inputSession, { sockets, fossilIds })
      break
    }
    case 'harvest':
      result = executeManualHarvestCraft(dataset, inputSession, actionId)
      break
    case 'eldritch':
      result = executeManualEldritchCraft(dataset, inputSession, actionId)
      break
    case 'influence':
      if (actionId === 'influence:configure-donor') {
        result = executeConfigureManualAwakenerDonor(dataset, inputSession, safePayload)
      } else if (actionId === 'influence:clear-donor') {
        result = executeClearManualAwakenerDonor(inputSession)
      } else {
        result = executeManualInfluenceCraft(dataset, inputSession, actionId)
      }
      break
    case 'veiled':
      if (actionId === 'veiled:open-unveil') {
        result = executeOpenManualVeiledUnveil(dataset, inputSession)
      } else if (actionId === 'veiled:select-option' || actionId === 'veiled:unveil') {
        result = executeSelectManualVeiledOption(dataset, inputSession, safePayload.modifierId, safePayload.tierId)
      } else {
        result = executeManualVeiledCraft(dataset, inputSession, actionId)
      }
      break
    case 'beastcraft': {
      const recipeId = String(actionId || '').startsWith('beast:') ? String(actionId).slice(6) : String(actionId || '')
      if (recipeId === 'select-split-result') {
        result = executeSelectManualSplitResult(inputSession, safePayload.itemId)
      } else {
        result = executeManualBeastcraft(dataset, inputSession, recipeId, safePayload, registry)
      }
      break
    }
    case 'split':
      if (!actionId || actionId === 'split:select-result') {
        result = executeSelectManualSplitResult(inputSession, safePayload.itemId)
      } else {
        result = executeSelectManualSplitResult(inputSession, safePayload.itemId ?? actionId)
      }
      break
    case 'recombinator':
      result = executeManualRecombinatorAction(dataset, inputSession, actionId, safePayload)
      break
  }

  ensureInitialItemLevel(result.session, inputSession?.initialItemLevel ?? inputSession?.itemLevel)
  return result
}

const NON_PREVIEWABLE_ACTIONS = new Set([
  'currency:switch-mirror-source',
  'session:switch-mirror-source',
  'influence:configure-donor',
  'influence:clear-donor',
  'split:select-result',
  'beast:select-split-result',
  'select-split-result',
  'recombinator:stash-to-partner',
  'recombinator:copy-main-to-partner',
  'recombinator:swap',
  'recombinator:import-partner-clipboard',
  'recombinator:create-partner',
  'recombinator:partner-add-affix',
  'recombinator:partner-remove-affix',
  'recombinator:partner-toggle-fractured',
  'recombinator:clear-partner',
  'recombinator:recover-destroyed'
])

export function previewManualAction(dataset, inputSession, { domain, actionId = '', payload = {} } = {}, registry = createDefaultActionRegistry()) {
  let normalizedDomain = String(domain ?? '')
  try {
    normalizedDomain = normalizeManualDomain(domain)
  } catch (error) {
    return { ok: false, domain: normalizedDomain, actionId: String(actionId ?? ''), preview: null, reason: error.message }
  }

  const session = normalizeSessionAux(structuredClone(inputSession))
  if (!session.foreseeing) {
    return {
      ok: false,
      domain: normalizedDomain,
      actionId: String(actionId ?? ''),
      preview: null,
      reason: '当前物品没有希内科拉预见状态'
    }
  }
  if (normalizedDomain === 'split' || NON_PREVIEWABLE_ACTIONS.has(String(actionId ?? ''))) {
    return {
      ok: false,
      domain: normalizedDomain,
      actionId: String(actionId ?? ''),
      preview: null,
      reason: '该操作不支持希内科拉预见预览'
    }
  }

  try {
    const result = executeManualDomainAction(dataset, session, { domain: normalizedDomain, actionId, payload }, registry)
    const base = findBaseById(dataset, result.session.baseId) || result.session.base
    const computedStats = computeItemDisplayStats(result.session.state, base, { dataset })
    return {
      ok: true,
      domain: normalizedDomain,
      actionId: String(actionId ?? ''),
      preview: {
        state: structuredClone(result.session.state),
        computedStats,
        variant: structuredClone(result.session.variant),
        event: structuredClone(result.event ?? null)
      },
      reason: ''
    }
  } catch (error) {
    return {
      ok: false,
      domain: normalizedDomain,
      actionId: String(actionId ?? ''),
      preview: null,
      reason: error?.message || '当前操作无法预见预览'
    }
  }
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

export function openManualVeiledUnveil(dataset, inputSession, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeOpenManualVeiledUnveil(dataset, inputSession), registry)
}

export function selectManualVeiledOption(dataset, inputSession, modifierId, tierId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeSelectManualVeiledOption(dataset, inputSession, modifierId, tierId), registry)
}

export function applyManualCurrency(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualCurrency(dataset, inputSession, actionId, registry), registry)
}

export function switchManualMirrorSource(dataset, inputSession, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, switchMirrorSource(dataset, inputSession), registry)
}

export function applyManualEssence(dataset, inputSession, essenceId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualEssence(dataset, inputSession, essenceId), registry)
}

export function applyManualBenchCraft(dataset, inputSession, benchCraftId, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualBenchCraft(dataset, inputSession, benchCraftId, registry), registry)
}

export function applyManualRecombinatorAction(dataset, inputSession, actionId, payload = {}, registry = createDefaultActionRegistry()) {
  return withCatalogs(dataset, executeManualRecombinatorAction(dataset, inputSession, actionId, payload), registry)
}

export function applyManualEdit(dataset, inputSession, editOp, registry = createDefaultActionRegistry()) {
  const result = executeManualEdit(dataset, inputSession, editOp)
  ensureInitialItemLevel(result.session, inputSession?.initialItemLevel ?? inputSession?.itemLevel)
  return withCatalogs(dataset, result, registry)
}

export function executeUndoManualAction(inputSession) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const record = session.history.pop()
  if (!record) return { session, event: null, changed: false }
  session.state = structuredClone(record.before)
  session.rngState = record.rngBefore
  if (record.variantBefore) session.variant = structuredClone(record.variantBefore)
  if ('donorBefore' in record) session.awakenerDonor = structuredClone(record.donorBefore)
  if (record.baseIdBefore) session.baseId = record.baseIdBefore
  if (record.baseBefore) session.base = structuredClone(record.baseBefore)
  if (Number.isFinite(Number(record.itemLevelBefore))) session.itemLevel = Math.trunc(Number(record.itemLevelBefore))
  if (record.auxBefore) {
    restoreSessionAux(session, record.auxBefore)
    if (record.auxBefore.mirrorSourceItem === undefined && 'mirrorSourceItemBefore' in record) {
      session.mirrorSourceItem = structuredClone(record.mirrorSourceItemBefore)
    }
  } else {
    if ('mirrorSourceItemBefore' in record) session.mirrorSourceItem = structuredClone(record.mirrorSourceItemBefore)
    if (Array.isArray(record.unveilOptionsBefore)) session.pendingUnveilOptions = structuredClone(record.unveilOptionsBefore)
  }
  normalizeSessionAux(session)
  session.future.unshift(record)
  return {
    session,
    event: {
      actionId: 'session:undo',
      actionName: '撤销',
      operation: 'undo',
      costs: [],
      summary: `已撤销：${record.event?.actionName || '上一步操作'}`
    },
    changed: true
  }
}

export function executeRedoManualAction(inputSession) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const record = session.future.shift()
  if (!record) return { session, event: null, changed: false }
  session.state = structuredClone(record.after)
  session.rngState = record.rngAfter
  if (record.variantAfter) session.variant = structuredClone(record.variantAfter)
  if ('donorAfter' in record) session.awakenerDonor = structuredClone(record.donorAfter)
  if (record.baseIdAfter) session.baseId = record.baseIdAfter
  if (record.baseAfter) session.base = structuredClone(record.baseAfter)
  if (Number.isFinite(Number(record.itemLevelAfter))) session.itemLevel = Math.trunc(Number(record.itemLevelAfter))
  if (record.auxAfter) {
    restoreSessionAux(session, record.auxAfter)
    if (record.auxAfter.mirrorSourceItem === undefined && 'mirrorSourceItemAfter' in record) {
      session.mirrorSourceItem = structuredClone(record.mirrorSourceItemAfter)
    }
  } else {
    if ('mirrorSourceItemAfter' in record) session.mirrorSourceItem = structuredClone(record.mirrorSourceItemAfter)
    if (Array.isArray(record.unveilOptionsAfter)) session.pendingUnveilOptions = structuredClone(record.unveilOptionsAfter)
  }
  normalizeSessionAux(session)
  session.history.push(record)
  return {
    session,
    event: {
      ...structuredClone(record.event),
      summary: `已重做：${record.event?.actionName || '上一步操作'}`
    },
    changed: true
  }
}

export function executeResetManualSession(inputSession) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  session.state = structuredClone(session.initialState)
  if (session.initialBaseId) session.baseId = session.initialBaseId
  if (session.initialBase) session.base = structuredClone(session.initialBase)
  if (session.initialVariant) session.variant = structuredClone(session.initialVariant)
  if (Number.isFinite(Number(session.initialItemLevel))) session.itemLevel = Math.trunc(Number(session.initialItemLevel))
  session.awakenerDonor = structuredClone(session.initialAwakenerDonor ?? null)
  session.recombinatorPartner = structuredClone(session.initialRecombinatorPartner ?? null)
  session.recombinatorDestroyed = false
  session.activeItemId = `item:${(Number(session.seed) >>> 0).toString(16)}:0`
  session.pendingSplitResults = []
  session.pendingUnveilOptions = null
  session.mirrorSourceItem = null
  session.imprint = null
  session.foreseeing = false
  session.beastLevel = 83
  session.rngState = session.seed
  session.history = []
  session.future = []
  normalizeSessionAux(session)
  return {
    session,
    event: {
      actionId: 'session:reset',
      actionName: '重置底材',
      operation: 'reset',
      costs: [],
      summary: '已重置为初始底材'
    }
  }
}

export function undoManualAction(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const result = executeUndoManualAction(inputSession)
  if (!result.changed) return { session: result.session, ...manualCatalogs(dataset, result.session, registry) }
  return { session: result.session, event: result.event, ...manualCatalogs(dataset, result.session, registry) }
}

export function redoManualAction(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const result = executeRedoManualAction(inputSession)
  if (!result.changed) return { session: result.session, ...manualCatalogs(dataset, result.session, registry) }
  return { session: result.session, event: result.event, ...manualCatalogs(dataset, result.session, registry) }
}

export function resetManualSession(dataset, inputSession, registry = createDefaultActionRegistry()) {
  const result = executeResetManualSession(inputSession)
  return { session: result.session, event: result.event, ...manualCatalogs(dataset, result.session, registry) }
}
