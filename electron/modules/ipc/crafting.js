import { createRequire } from 'node:module'
import {
  buildPlanPricingContext,
  extractBaseNamesFromDatasetBase,
  formatPricingSnapshotWarning
} from '../crafting/priceService.js'
import {
  safeId,
  safeQuery,
  sanitizeExplicitTargetsPoolFields as sanitizeExplicitTargetsPoolFieldsCore,
  sanitizeTargetPoolsPayload as sanitizeTargetPoolsPayloadCore
} from './craftingSanitizers.js'

export function sanitizeTargetPoolsPayload(rawPools) {
  return sanitizeTargetPoolsPayloadCore(rawPools)
}

export function sanitizeExplicitTargetsPoolFields(rawTargets) {
  return sanitizeExplicitTargetsPoolFieldsCore(rawTargets)
}

function safeOptionalId(value) {
  if (value === undefined || value === null || value === '') return ''
  return safeId(value)
}

function safeTabOptions(options = {}) {
  if (!options || typeof options !== 'object') return {}
  return {
    ...(options.activeTab ? { activeTab: safeId(options.activeTab) } : {})
  }
}

function safeActionPayload(domain, payload) {
  if (!payload || typeof payload !== 'object') return {}
  const key = String(domain || '').toLowerCase()
  if (key === 'fossil' || key === 'fossils') {
    const fossilIds = Array.isArray(payload.fossilIds) ? payload.fossilIds.map(safeId) : []
    return {
      sockets: payload.sockets != null ? Math.trunc(Number(payload.sockets)) : fossilIds.length,
      fossilIds
    }
  }
  if (key === 'veiled') {
    return {
      ...(payload.modifierId ? { modifierId: safeId(payload.modifierId) } : {}),
      ...(payload.tierId ? { tierId: safeId(payload.tierId) } : {})
    }
  }
  if (key === 'influence') {
    return {
      ...(payload.baseId ? { baseId: safeId(payload.baseId) } : {}),
      ...(payload.itemLevel !== undefined ? { itemLevel: payload.itemLevel } : {}),
      ...(payload.influence ? { influence: safeId(payload.influence) } : {}),
      ...(payload.modifierId ? { modifierId: safeId(payload.modifierId) } : {}),
      ...(payload.tierId ? { tierId: safeId(payload.tierId) } : {}),
      ...(payload.seed !== undefined ? { seed: payload.seed } : {})
    }
  }
  if (key === 'split') {
    return {
      ...(payload.itemId ? { itemId: safeId(payload.itemId) } : {})
    }
  }
  if (key === 'beastcraft' || key === 'beast') {
    return {
      ...(payload.beastLevel !== undefined ? { beastLevel: payload.beastLevel } : {}),
      ...(payload.itemId ? { itemId: safeId(payload.itemId) } : {})
    }
  }
  if (key === 'recombinator' || key === 'recombine') {
    return {
      ...(payload.resetMain !== undefined ? { resetMain: Boolean(payload.resetMain) } : {}),
      ...(typeof payload.rawText === 'string' ? { rawText: payload.rawText.slice(0, 64_000) } : {}),
      ...(payload.baseId ? { baseId: safeId(payload.baseId) } : {}),
      ...(payload.itemLevel !== undefined ? { itemLevel: Math.trunc(Number(payload.itemLevel) || 84) } : {}),
      ...(payload.rarity && ['magic', 'rare'].includes(payload.rarity) ? { rarity: payload.rarity } : {}),
      ...(payload.modifierId ? { modifierId: safeId(payload.modifierId) } : {}),
      ...(payload.tierId ? { tierId: safeId(payload.tierId) } : {}),
      ...(payload.affixType && ['prefix', 'suffix'].includes(payload.affixType) ? { affixType: payload.affixType } : {}),
      ...(payload.index !== undefined ? { index: Math.trunc(Number(payload.index)) } : {}),
      ...(payload.fractured !== undefined ? { fractured: Boolean(payload.fractured) } : {}),
      ...(Array.isArray(payload.selectedKeys)
        ? { selectedKeys: payload.selectedKeys.slice(0, 12).map((k) => String(k).slice(0, 220)) }
        : {}),
      ...(Array.isArray(payload.affixes)
        ? {
            affixes: payload.affixes.slice(0, 8).map((a) => ({
              ...(a?.tierId ? { tierId: safeId(a.tierId) } : {}),
              ...(a?.fractured !== undefined ? { fractured: Boolean(a.fractured) } : {})
            }))
          }
        : {}),
      ...(payload.variant && typeof payload.variant === 'object' ? { variant: payload.variant } : {})
    }
  }
  return {}
}

function senderAlive(sender) {
  return sender && !sender.isDestroyed()
}

function safePlanOptions(input = {}) {
  const integer = (value, fallback, min, max) => Math.max(min, Math.min(max, Math.trunc(Number(value) || fallback)))
  return {
    seed: integer(input.seed, 20260721, 1, 0x7fffffff),
    quickSamples: integer(input.quickSamples, 10_000, 100, 50_000),
    refineMinimum: integer(input.refineMinimum, 100_000, 1_000, 500_000),
    refineMaximum: integer(input.refineMaximum, 500_000, 1_000, 500_000),
    confidenceRelativeWidth: Math.max(0.01, Math.min(0.2, Number(input.confidenceRelativeWidth) || 0.05))
  }
}

export function registerCraftingHandlers(service, { ipcMain: injectedIpcMain } = {}) {
  const ipcMain = injectedIpcMain || createRequire(import.meta.url)('electron').ipcMain
  ipcMain.handle('crafting-get-status', async () => { await service.initialize(); return service.repository.getStatus() })
  ipcMain.handle('crafting-list-categories', async () => { await service.initialize(); return service.repository.listCategories() })
  ipcMain.handle('crafting-search-bases', async (_event, input = {}) => {
    await service.initialize()
    return service.repository.searchBases({ query: safeQuery(input.query), category: safeQuery(input.category, 40), itemClass: safeQuery(input.itemClass, 60), page: input.page, pageSize: input.pageSize })
  })
  ipcMain.handle('crafting-search-modifiers', async (_event, input = {}) => {
    await service.initialize()
    const affixType = ['prefix', 'suffix'].includes(input.affixType) ? input.affixType : ''
    return service.repository.searchModifiers({ ...input, affixType, baseId: safeId(input.baseId), query: safeQuery(input.query), pageSize: Math.min(100, Number(input.pageSize) || 50) })
  })
  ipcMain.handle('crafting-search-modifier-catalog', async (_event, input = {}) => {
    await service.initialize()
    return service.repository.searchModifierCatalog({ baseId: safeId(input.baseId), itemLevel: input.itemLevel, query: safeQuery(input.query) })
  })
  ipcMain.handle('crafting-search-affix-suggestions', async (_event, input = {}) => {
    await service.initialize()
    const preferredProfileIds = Array.isArray(input.preferredProfileIds)
      ? input.preferredProfileIds.slice(0, 40).map((entry) => safeOptionalId(entry)).filter(Boolean)
      : []
    return await service.repository.searchAffixSuggestions({
      query: safeQuery(input.query),
      limit: Math.min(100, Number(input.limit) || 50),
      preferredProfileIds
    })
  })
  ipcMain.handle('crafting-search-affix-aliases', async (_event, input = {}) => {
    const texts = Array.isArray(input.texts)
      ? input.texts.filter((text) => typeof text === 'string' && text.trim()).slice(0, 2000)
      : []
    return { items: service.affixAliasesForTexts(texts) }
  })
  ipcMain.handle('crafting-search-eldritch-implicit-suggestions', async (_event, input = {}) => {
    await service.initialize()
    return await service.searchEldritchImplicitSuggestions({
      query: safeQuery(input.query),
      source: input.source === 'eater' ? 'eater' : 'exarch',
      tier: Math.max(1, Math.min(6, Math.trunc(Number(input.tier)) || 1)),
      itemClass: safeOptionalId(input.itemClass),
      limit: Math.min(100, Number(input.limit) || 50)
    })
  })
  ipcMain.handle('crafting-resolve-cross-server-conditions', async (_event, input = {}) => {
    await service.initialize()
    return await service.repository.resolveCrossServerConditionsWithVariants({
      affixConditions: Array.isArray(input.affixConditions) ? input.affixConditions.slice(0, 500) : [],
      eldritchTargets: Array.isArray(input.eldritchTargets) ? input.eldritchTargets.slice(0, 200) : []
    })
  })
  ipcMain.handle('crafting-create-manual-session', async (_event, input = {}) => { await service.initialize(); return service.createManualSession(input) })
  ipcMain.handle('crafting-apply-manual-currency', async (_event, session, actionId) => { await service.initialize(); return service.applyManualCurrency(session, safeId(actionId)) })
  ipcMain.handle('crafting-list-manual-essences', async (_event, session) => { await service.initialize(); return service.listManualEssences(session) })
  ipcMain.handle('crafting-apply-manual-essence', async (_event, session, essenceId) => { await service.initialize(); return service.applyManualEssence(session, safeId(essenceId)) })
  ipcMain.handle('crafting-list-manual-bench-crafts', async (_event, session) => { await service.initialize(); return service.listManualBenchCrafts(session) })
  ipcMain.handle('crafting-apply-manual-bench-craft', async (_event, session, benchCraftId) => { await service.initialize(); return service.applyManualBenchCraft(session, safeId(benchCraftId)) })
  ipcMain.handle('crafting-list-manual-fossils', async (_event, session) => { await service.initialize(); return service.listManualFossils(session) })
  ipcMain.handle('crafting-apply-manual-fossils', async (_event, session, input = {}) => {
    await service.initialize()
    return service.applyManualFossils(session, { sockets: Math.trunc(Number(input.sockets)), fossilIds: Array.isArray(input.fossilIds) ? input.fossilIds.map(safeId) : [] })
  })
  ipcMain.handle('crafting-list-manual-harvest-crafts', async (_event, session) => { await service.initialize(); return service.listManualHarvestCrafts(session) })
  ipcMain.handle('crafting-apply-manual-harvest-craft', async (_event, session, craftId) => { await service.initialize(); return service.applyManualHarvestCraft(session, safeId(craftId)) })
  ipcMain.handle('crafting-list-manual-eldritch-crafts', async (_event, session) => { await service.initialize(); return service.listManualEldritchCrafts(session) })
  ipcMain.handle('crafting-apply-manual-eldritch-craft', async (_event, session, actionId) => { await service.initialize(); return service.applyManualEldritchCraft(session, safeId(actionId)) })
  ipcMain.handle('crafting-list-manual-influence-crafts', async (_event, session) => { await service.initialize(); return service.listManualInfluenceCrafts(session) })
  ipcMain.handle('crafting-list-awakener-donor-candidates', async (_event, session, input = {}) => {
    await service.initialize()
    return service.listManualAwakenerDonorCandidates(session, { baseId: input.baseId ? safeId(input.baseId) : '', itemLevel: input.itemLevel, influence: input.influence ? safeId(input.influence) : '' })
  })
  ipcMain.handle('crafting-configure-awakener-donor', async (_event, session, input = {}) => {
    await service.initialize()
    return service.configureManualAwakenerDonor(session, { baseId: safeId(input.baseId), itemLevel: input.itemLevel, influence: safeId(input.influence), modifierId: safeId(input.modifierId), tierId: safeId(input.tierId), seed: input.seed })
  })
  ipcMain.handle('crafting-clear-awakener-donor', async (_event, session) => { await service.initialize(); return service.clearManualAwakenerDonor(session) })
  ipcMain.handle('crafting-apply-manual-influence-craft', async (_event, session, actionId) => { await service.initialize(); return service.applyManualInfluenceCraft(session, safeId(actionId)) })
  ipcMain.handle('crafting-list-manual-veiled-crafts', async (_event, session) => { await service.initialize(); return service.listManualVeiledCrafts(session) })
  ipcMain.handle('crafting-apply-manual-veiled-craft', async (_event, session, actionId) => { await service.initialize(); return service.applyManualVeiledCraft(session, safeId(actionId)) })
  ipcMain.handle('crafting-select-manual-veiled-option', async (_event, session, modifierId, tierId) => { await service.initialize(); return service.selectManualVeiledOption(session, safeId(modifierId), safeId(tierId)) })
  ipcMain.handle('crafting-list-manual-beastcrafts', async (_event, session, input = {}) => { await service.initialize(); return service.listManualBeastcrafts(session, { beastLevel: input.beastLevel }) })
  ipcMain.handle('crafting-apply-manual-beastcraft', async (_event, session, recipeId, input = {}) => { await service.initialize(); return service.applyManualBeastcraft(session, safeId(recipeId), { beastLevel: input.beastLevel }) })
  ipcMain.handle('crafting-select-manual-split-result', async (_event, session, itemId) => { await service.initialize(); return service.selectManualSplitResult(session, safeId(itemId)) })
  ipcMain.handle('crafting-preview-manual-currency', async (_event, session, actionId) => { await service.initialize(); return service.previewManualCurrency(session, safeId(actionId)) })
  ipcMain.handle('crafting-undo-manual-action', async (_event, session) => { await service.initialize(); return service.undoManualAction(session) })
  ipcMain.handle('crafting-redo-manual-action', async (_event, session) => { await service.initialize(); return service.redoManualAction(session) })
  ipcMain.handle('crafting-reset-manual-session', async (_event, session) => { await service.initialize(); return service.resetManualSession(session) })
  // V2 sessionId-managed manual crafting IPC channels
  ipcMain.handle('crafting-create-manual-session-v2', async (_event, input = {}) => {
    await service.initialize()
    return service.createManualSessionV2({
      ...input,
      ...(input?.baseId ? { baseId: safeId(input.baseId) } : {}),
      ...(input?.activeTab ? { activeTab: safeId(input.activeTab) } : {})
    })
  })
  ipcMain.handle('crafting-import-clipboard-session', async (_event, rawText, options = {}) => {
    await service.initialize()
    const text = String(rawText ?? '').slice(0, 64_000)
    if (/[\u3400-\u9fff]/u.test(text) && typeof service.ensureLocalizationReady === 'function') {
      await service.ensureLocalizationReady({ forClipboard: true }).catch(() => null)
    }
    return service.importClipboardSession(text, {
      ...safeTabOptions(options),
      ...(options?.seed !== undefined ? { seed: options.seed } : {}),
      ...(options?.fallbackItemLevel !== undefined ? { fallbackItemLevel: options.fallbackItemLevel } : {})
    })
  })
  ipcMain.handle('crafting-export-manual-session-text', async (_event, sessionId, options = {}) => {
    await service.initialize()
    return service.exportManualSessionText(safeId(sessionId), {
      ...(options?.itemName ? { itemName: safeQuery(options.itemName, 80) } : {})
    })
  })
  ipcMain.handle('crafting-dispose-manual-session', async (_event, sessionId) => {
    return service.disposeManualSession(safeId(sessionId))
  })
  ipcMain.handle('crafting-get-manual-tab-catalog', async (_event, sessionId, tab, params = {}) => {
    await service.initialize()
    const safeParams = params && typeof params === 'object'
      ? {
          ...(params.beastLevel !== undefined ? { beastLevel: params.beastLevel } : {}),
          ...(Array.isArray(params.selectedKeys)
            ? { selectedKeys: params.selectedKeys.slice(0, 12).map((k) => String(k).slice(0, 220)) }
            : {})
        }
      : {}
    return service.getManualTabCatalog(
      safeId(sessionId),
      tab ? safeId(tab) : 'currency',
      safeParams
    )
  })
  ipcMain.handle('crafting-apply-manual-action', async (_event, sessionId, input = {}) => {
    await service.initialize()
    const domain = safeId(input?.domain)
    const actionId = safeOptionalId(input?.actionId)
    const payload = safeActionPayload(domain, input?.payload)
    if (
      (domain.toLowerCase() === 'recombinator' || domain.toLowerCase() === 'recombine')
      && actionId === 'recombinator:import-partner-clipboard'
      && typeof payload.rawText === 'string'
      && /[\u3400-\u9fff]/u.test(payload.rawText)
      && typeof service.ensureLocalizationReady === 'function'
    ) {
      await service.ensureLocalizationReady({ forClipboard: true }).catch(() => null)
    }
    return service.applyManualAction(safeId(sessionId), {
      domain,
      actionId,
      payload,
      ...(input?.activeTab ? { activeTab: safeId(input.activeTab) } : {})
    })
  })
  ipcMain.handle('crafting-preview-manual-action', async (_event, sessionId, input = {}) => {
    await service.initialize()
    const domain = safeId(input?.domain)
    const actionId = safeOptionalId(input?.actionId)
    return service.previewManualAction(safeId(sessionId), {
      domain,
      actionId,
      payload: safeActionPayload(domain, input?.payload)
    })
  })
  ipcMain.handle('crafting-apply-manual-edit', async (_event, sessionId, editOp, options = {}) => {
    await service.initialize()
    return service.applyManualEdit(safeId(sessionId), editOp, safeTabOptions(options))
  })
  ipcMain.handle('crafting-undo-manual-action-v2', async (_event, sessionId, options = {}) => {
    await service.initialize()
    return service.undoManualActionV2(safeId(sessionId), safeTabOptions(options))
  })
  ipcMain.handle('crafting-redo-manual-action-v2', async (_event, sessionId, options = {}) => {
    await service.initialize()
    return service.redoManualActionV2(safeId(sessionId), safeTabOptions(options))
  })
  ipcMain.handle('crafting-reset-manual-session-v2', async (_event, sessionId, options = {}) => {
    await service.initialize()
    return service.resetManualSessionV2(safeId(sessionId), safeTabOptions(options))
  })
  ipcMain.handle('crafting-save-manual-snapshot', async (_event, sessionId, name = '', options = {}) => {
    await service.initialize()
    return service.saveManualSnapshot(safeId(sessionId), safeQuery(name, 80), safeTabOptions(options))
  })
  ipcMain.handle('crafting-restore-manual-snapshot', async (_event, sessionId, snapshotId, options = {}) => {
    await service.initialize()
    return service.restoreManualSnapshot(safeId(sessionId), safeId(snapshotId), safeTabOptions(options))
  })
  ipcMain.handle('crafting-delete-manual-snapshot', async (_event, sessionId, snapshotId, options = {}) => {
    await service.initialize()
    return service.deleteManualSnapshot(safeId(sessionId), safeId(snapshotId), safeTabOptions(options))
  })
  ipcMain.handle('crafting-list-awakener-donor-candidates-v2', async (_event, sessionId, input = {}) => {
    await service.initialize()
    return service.listAwakenerDonorCandidatesV2(safeId(sessionId), {
      baseId: input?.baseId ? safeId(input.baseId) : '',
      itemLevel: input?.itemLevel,
      influence: input?.influence ? safeId(input.influence) : ''
    })
  })
  ipcMain.handle('crafting-update-data', async (event) => {
    await service.initialize()
    return service.updater.update((progress) => { if (senderAlive(event.sender)) event.sender.send('crafting-update-progress', progress) })
  })
  ipcMain.handle('crafting-cancel-update', () => { service.updater.cancel(); return { success: true } })
  ipcMain.handle('crafting-get-prices', async () => { await service.initializePrices(); return service.prices.getSnapshot() })
  ipcMain.handle('crafting-refresh-prices', async (_event, force = false) => { await service.initializePrices(); return service.prices.refresh({ force: Boolean(force) }) })
  ipcMain.handle('crafting-set-price-override', async (_event, resourceId, value) => { await service.initializePrices(); return service.prices.setOverride(safeId(resourceId), value) })
  ipcMain.handle('crafting-remove-price-override', async (_event, resourceId) => { await service.initializePrices(); return service.prices.removeOverride(safeId(resourceId)) })
  ipcMain.handle('crafting-parse-optimizer-target', async (_event, rawText) => {
    await service.initialize()
    return service.parseOptimizerTarget(String(rawText ?? '').slice(0, 64_000))
  })
  ipcMain.handle('crafting-quote-optimizer-market', async (_event, request = {}) => {
    await service.initialize()
    const payload = request && typeof request === 'object' ? request : {}
    const sanitizedPools = sanitizeTargetPoolsPayload(payload.targetPools)
    const sanitizedTargets = sanitizeExplicitTargetsPoolFields(payload.explicitTargets)
    const valueMode = Boolean(payload.valueMode)
    const ignoreTierMin = Boolean(payload.ignoreTierMin || valueMode)
    const safeOptIlvl = (val) => {
      if (val === undefined || val === null || val === '') return undefined
      const n = Math.trunc(Number(val))
      return Number.isFinite(n) && n >= 1 && n <= 100 ? n : undefined
    }
    const minItemLevel = safeOptIlvl(payload.minItemLevel)
    const maxItemLevel = safeOptIlvl(payload.maxItemLevel)
    return service.quoteOptimizerMarket({
      ...payload,
      kind: payload.kind === 'base' ? 'base' : 'finished',
      ...(payload.baseId ? { baseId: safeId(payload.baseId) } : {}),
      ...(payload.league ? { league: safeQuery(payload.league, 80) } : {}),
      ...(valueMode ? { valueMode: true } : {}),
      ...(ignoreTierMin ? { ignoreTierMin: true } : {}),
      ...(minItemLevel !== undefined ? { minItemLevel } : {}),
      ...(maxItemLevel !== undefined ? { maxItemLevel } : {}),
      ...(payload.ignoreCraftedTargets !== undefined ? { ignoreCraftedTargets: Boolean(payload.ignoreCraftedTargets) } : {}),
      ...(payload.ignoreEldritchTargets !== undefined ? { ignoreEldritchTargets: Boolean(payload.ignoreEldritchTargets) } : {}),
      ...(typeof payload.itemText === 'string' ? { itemText: payload.itemText.slice(0, 64_000) } : {}),
      ...(sanitizedTargets !== undefined ? { explicitTargets: sanitizedTargets } : {}),
      ...(sanitizedPools !== undefined ? { targetPools: sanitizedPools } : {})
    })
  })
  ipcMain.handle('crafting-start-plan', async (event, request, options = {}) => {
    await service.initialize()
    await service.initializePrices()
    const snapshot = service.prices.getSnapshot()
    const { priceMap, priceSources, dcRate } = buildPlanPricingContext(snapshot)
    const dataset = service.repository.getDataset()
    const locCtx = service._localizationContext?.() || null
    let displayOverrides = null
    let autoBaseCostHit = null
    let effectiveBaseCostChaos = 0
    let effectiveBaseCostSource = ''
    let mergedBaseCostOverrides = request && typeof request === 'object' && request.baseCostOverrides && typeof request.baseCostOverrides === 'object'
      ? {
          ...request.baseCostOverrides,
          influencedBaseByInfluence: { ...(request.baseCostOverrides.influencedBaseByInfluence || {}) },
          influencedBasePriceSourceByInfluence: { ...(request.baseCostOverrides.influencedBasePriceSourceByInfluence || {}) }
        }
      : null

    if (request && typeof request === 'object' && request.baseId) {
      const targetBase = (dataset?.bases || []).find((b) => b.id === request.baseId)
      const translatedBase = targetBase && locCtx?.translateBaseName
        ? locCtx.translateBaseName(targetBase.name)
        : ''
      if (translatedBase) {
        displayOverrides = { baseName: translatedBase }
      }

      const manualBaseCostChaos = Number(request.baseCostChaos)
      const hasManualBaseCost = Number.isFinite(manualBaseCostChaos) && manualBaseCostChaos > 0
      const reqVariant = request.variant && typeof request.variant === 'object' ? request.variant : null
      const reqInfluences = Array.isArray(reqVariant?.influences) ? reqVariant.influences : []
      const singleInf = reqInfluences.length === 1 ? String(reqInfluences[0] || '').trim().toLowerCase() : ''
      const manualOverrideChaos = singleInf
        ? Number(request.baseCostOverrides?.influencedBaseByInfluence?.[singleInf])
        : Number(request.baseCostOverrides?.cleanBaseChaos)
      const hasManualOverrideForVariant = Number.isFinite(manualOverrideChaos) && manualOverrideChaos > 0

      if (hasManualBaseCost) {
        effectiveBaseCostChaos = manualBaseCostChaos
        effectiveBaseCostSource = String(request.baseCostSource || 'override')
      } else if (hasManualOverrideForVariant) {
        effectiveBaseCostChaos = manualOverrideChaos
        effectiveBaseCostSource = String(request.baseCostSource || 'override')
      } else if (targetBase && typeof service.prices?.lookupBaseCost === 'function') {
        const { baseTypeEn, baseTypeCn, sourceId } = extractBaseNamesFromDatasetBase(targetBase)
        autoBaseCostHit = service.prices.lookupBaseCost({
          baseTypeEn,
          baseTypeCn: translatedBase || baseTypeCn,
          sourceId,
          itemLevel: Number(request.itemLevel) || 84,
          influences: reqInfluences,
          variant: reqVariant,
          league: String(request.league || snapshot.league || '').trim()
        })
        if (autoBaseCostHit && Number(autoBaseCostHit.chaosValue) > 0) {
          effectiveBaseCostChaos = autoBaseCostHit.chaosValue
          effectiveBaseCostSource = autoBaseCostHit.source
          if (!mergedBaseCostOverrides) {
            mergedBaseCostOverrides = {
              influencedBaseByInfluence: {},
              influencedBasePriceSourceByInfluence: {}
            }
          }
          if (autoBaseCostHit.influences?.length === 1) {
            const inf = autoBaseCostHit.influences[0]
            mergedBaseCostOverrides.influencedBaseByInfluence[inf] = autoBaseCostHit.chaosValue
            mergedBaseCostOverrides.influencedBasePriceSourceByInfluence[inf] = autoBaseCostHit.source
          } else {
            mergedBaseCostOverrides.cleanBaseChaos = autoBaseCostHit.chaosValue
            mergedBaseCostOverrides.cleanBasePriceSource = autoBaseCostHit.source
          }
        }
      }
    }

    const baseCostIncluded = effectiveBaseCostChaos > 0
    const baseCostNotice = baseCostIncluded ? '底材参考价已自动计入' : '底材成本未计入'
    const priceWarning = formatPricingSnapshotWarning({
      serverId: snapshot.serverId,
      baseCostIncluded
    })

    const sanitizedPools = request && typeof request === 'object'
      ? sanitizeTargetPoolsPayload(request.targetPools)
      : undefined
    const sanitizedTargets = request && typeof request === 'object'
      ? sanitizeExplicitTargetsPoolFields(request.explicitTargets)
      : undefined
    const normalizedRequest = request && typeof request === 'object'
      ? {
          ...request,
          ...(request.mode === 'finished-item' ? { mode: 'finished-item' } : {}),
          ...(request.valueMode !== undefined ? { valueMode: Boolean(request.valueMode) } : {}),
          ...(sanitizedTargets !== undefined ? { explicitTargets: sanitizedTargets } : {}),
          ...(sanitizedPools !== undefined ? { targetPools: sanitizedPools } : {}),
          ...(displayOverrides ? { displayOverrides } : {}),
          ...(mergedBaseCostOverrides ? { baseCostOverrides: mergedBaseCostOverrides } : {}),
          ...(baseCostIncluded ? { baseCostChaos: effectiveBaseCostChaos, baseCostSource: effectiveBaseCostSource } : {}),
          ...(autoBaseCostHit?.itemKey ? { baseCostItemKey: autoBaseCostHit.itemKey } : {}),
          baseCostNotice,
          priceWarning
        }
      : request
    const onDemandBeastIds = typeof service.resolveOnDemandBeastResourceIds === 'function'
      ? service.resolveOnDemandBeastResourceIds(normalizedRequest).filter((id) => !(Number(priceMap?.[id]) > 0))
      : []
    if (onDemandBeastIds.length > 0 && typeof service.refreshMissingBeasts === 'function') {
      const updatedSnap = await service.refreshMissingBeasts(onDemandBeastIds, { league: snapshot.league }).catch(() => null)
      if (updatedSnap?.records) {
        const refreshedPricing = buildPlanPricingContext({
          records: updatedSnap.records,
          overrides: updatedSnap.overrides,
          dcRate: updatedSnap.dcRate
        })
        Object.assign(priceMap, refreshedPricing.priceMap)
        Object.assign(priceSources, refreshedPricing.priceSources)
      }
    }
    const shouldPrefetchValueModeBases = Boolean(
      normalizedRequest
      && typeof normalizedRequest === 'object'
      && normalizedRequest.valueMode === true
      && !normalizedRequest.valueModeBaseQuotes
      && typeof service.prepareValueModeBaseQuotes === 'function'
    )
    const prepareRequest = shouldPrefetchValueModeBases
      ? async ({ signal, onProgress }) => {
          const valueModeBaseQuotes = await service
            .prepareValueModeBaseQuotes(normalizedRequest, priceMap, { signal, onProgress })
            .catch(() => ({}))
          if (signal?.aborted) return normalizedRequest
          if (valueModeBaseQuotes && Object.keys(valueModeBaseQuotes).length > 0) {
            return { ...normalizedRequest, valueModeBaseQuotes }
          }
          return normalizedRequest
        }
      : null
    const taskId = service.tasks.start({
      request: normalizedRequest,
      dataset,
      priceMap,
      priceTime: snapshot.fetchedAt ? new Date(snapshot.fetchedAt).toISOString() : 'unknown',
      options: {
        ...safePlanOptions(options),
        dcRate,
        priceSources,
        baseCostChaos: effectiveBaseCostChaos,
        baseCostSource: effectiveBaseCostSource,
        baseCostNotice,
        priceWarning,
        ...(displayOverrides ? { displayOverrides } : {})
      },
      prepareRequest,
      onEvent: (message) => { if (senderAlive(event.sender)) event.sender.send('crafting-plan-event', message) }
    })
    return {
      taskId,
      baseCostChaos: effectiveBaseCostChaos,
      baseCostSource: effectiveBaseCostSource,
      baseCostNotice,
      priceWarning
    }
  })
  ipcMain.handle('crafting-cancel-plan', (_event, taskId) => ({ success: service.tasks.cancel(safeId(taskId)) }))
}
