import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { CraftingDataRepository } from './dataRepository.js'
import { CraftingPriceService, extractBaseNamesFromDatasetBase } from './priceService.js'
import { CraftingMarketQuoteService } from './marketQuoteService.js'
import { listRequiredCraftingResources } from './resourceCatalog.js'
import { CraftingDataUpdater } from './updater.js'
import { CraftingTaskManager } from './taskManager.js'
import { ManualSessionManager } from './manualSessionManager.js'
import {
  localizeManualView,
  localizePreviewResult,
  localizeTabCatalog,
  translateDisplayTags,
  translateResourceName
} from './manualLocalization.js'
import { getServer } from '../../../shared/serverMode.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { applyManualBeastcraft, applyManualBenchCraft, applyManualCurrency, applyManualEdit, applyManualEldritchCraft, applyManualEssence, applyManualFossils, applyManualHarvestCraft, applyManualInfluenceCraft, applyManualVeiledCraft, clearManualAwakenerDonor, configureManualAwakenerDonor, createManualSession, inspectManualCurrencies, listManualAwakenerDonorCandidates, listManualBeastcrafts, listManualBenchCrafts, listManualEldritchCrafts, listManualEssences, listManualFossils, listManualHarvestCrafts, listManualInfluenceCrafts, listManualVeiledCrafts, openManualVeiledUnveil, previewManualAction, previewManualCurrency, redoManualAction, resetManualSession, selectManualSplitResult, selectManualVeiledOption, switchManualMirrorSource, undoManualAction } from './manualCrafting.js'
import { evaluateSmartExaltedPlan } from './exaltedAdvisor.js'

export class CraftingService {
  constructor({
    storageRoot,
    protocol,
    net,
    fetchImpl = fetch,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    crowdsourcedPriceProvider = null,
    priceCheckService = null,
    getLeague = () => '',
    server = getServer(),
    localizationRuntime = null
  }) {
    this.storageRoot = storageRoot
    this.protocol = protocol
    this.net = net
    this.server = server
    this.getLeague = typeof getLeague === 'function' ? getLeague : () => ''
    this.priceCheckService = priceCheckService
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider || null
    this.repository = new CraftingDataRepository({ userDataRoot: path.join(storageRoot, 'datasets'), server, localizationRuntime })
    this.prices = new CraftingPriceService({
      storageRoot: path.join(storageRoot, 'prices'),
      fetchImpl,
      cnPriceDbProvider,
      poeNinjaPriceProvider,
      crowdsourcedPriceProvider: this.crowdsourcedPriceProvider,
      priceCheckService,
      server,
      getLeague: this.getLeague,
      getRequiredResources: () => this.requiredPriceResources()
    })
    this.marketQuotes = new CraftingMarketQuoteService({
      getDataset: () => this.repository.getDataset(),
      getPriceCheckService: () => this.priceCheckService,
      getPriceSnapshot: () => {
        try {
          return this.prices.getSnapshot()
        } catch {
          return null
        }
      },
      getLeague: this.getLeague,
      getServer: () => this.repository.server || this.server
    })
    this.updater = new CraftingDataUpdater({ repository: this.repository, storageRoot: path.join(storageRoot, 'datasets'), fetchImpl })
    this.tasks = new CraftingTaskManager()
    this.manualSessions = new ManualSessionManager({
      getDataset: () => this.repository.getDataset()
    })
    this.ready = null
    this.pricesReady = null
  }

  setMarketQuoteDependencies({ priceCheckService = undefined, poeNinjaPriceProvider = undefined, crowdsourcedPriceProvider = undefined } = {}) {
    if (priceCheckService !== undefined) {
      this.priceCheckService = priceCheckService
      this.prices.setPriceCheckService(priceCheckService)
    }
    if (poeNinjaPriceProvider !== undefined && poeNinjaPriceProvider !== null) {
      this.prices.setPoeNinjaPriceProvider(poeNinjaPriceProvider)
    }
    if (crowdsourcedPriceProvider !== undefined) {
      this.crowdsourcedPriceProvider = crowdsourcedPriceProvider
      this.prices.setCrowdsourcedPriceProvider?.(crowdsourcedPriceProvider)
    }
  }

  async initialize() {
    if (!this.ready) this.ready = this.repository.initialize()
    const status = await this.ready
    await this.repository.ensureLocalizationReady().catch(() => null)
    return status
  }

  ensureLocalizationReady(options = {}) {
    return this.repository.ensureLocalizationReady(options)
  }

  initializePrices() {
    if (!this.pricesReady) this.pricesReady = this.initialize().then(() => this.prices.initialize())
    return this.pricesReady
  }

  searchEldritchImplicitSuggestions(input) {
    return this.repository.searchEldritchImplicitSuggestions(input)
  }

  affixAliasesForTexts(texts) {
    return this.repository.affixAliasesForTexts(texts)
  }

  resolveCatalogAffixType(condition) {
    return this.repository.resolveCatalogAffixType(condition)
  }

  getSmartExaltedContext() {
    let dataset = null
    try {
      dataset = this.repository.getDataset()
    } catch {
      dataset = null
    }
    return { dataset }
  }

  evaluateSmartExaltedPlan(itemInfo, affixGroupsOrRequired, options = {}) {
    const context = this.getSmartExaltedContext()
    return evaluateSmartExaltedPlan(itemInfo, affixGroupsOrRequired, {
      ...context,
      resolveAffixType: (condition) => this.resolveCatalogAffixType(condition),
      ...options
    })
  }

  naturalBaseImplicitTexts(baseName) {
    try {
      const name = String(baseName || '').trim()
      if (!name) return []
      const base = this.repository.getDataset().bases.find((entry) => entry.name === name || entry.displayName === name)
      return (base?.implicitModifiers ?? []).map((implicit) => implicit.text).filter(Boolean)
    } catch {
      return []
    }
  }

  createManualSession(input) {
    const session = createManualSession(this.repository.getDataset(), input)
    return { session, currencies: inspectManualCurrencies(this.repository.getDataset(), session), essences: listManualEssences(this.repository.getDataset(), session), benchCrafts: listManualBenchCrafts(this.repository.getDataset(), session), fossils: listManualFossils(this.repository.getDataset(), session), harvest: listManualHarvestCrafts(this.repository.getDataset(), session), eldritch: listManualEldritchCrafts(this.repository.getDataset(), session), influence: listManualInfluenceCrafts(this.repository.getDataset(), session), veiled: listManualVeiledCrafts(this.repository.getDataset(), session), beastcraft: listManualBeastcrafts(this.repository.getDataset(), session) }
  }

  applyManualCurrency(session, actionId) { return applyManualCurrency(this.repository.getDataset(), session, actionId) }
  listManualEssences(session) { return listManualEssences(this.repository.getDataset(), session) }
  applyManualEssence(session, essenceId) { return applyManualEssence(this.repository.getDataset(), session, essenceId) }
  listManualBenchCrafts(session) { return listManualBenchCrafts(this.repository.getDataset(), session) }
  applyManualBenchCraft(session, benchCraftId) { return applyManualBenchCraft(this.repository.getDataset(), session, benchCraftId) }
  listManualFossils(session) { return listManualFossils(this.repository.getDataset(), session) }
  applyManualFossils(session, input) { return applyManualFossils(this.repository.getDataset(), session, input) }
  listManualHarvestCrafts(session) { return listManualHarvestCrafts(this.repository.getDataset(), session) }
  applyManualHarvestCraft(session, craftId) { return applyManualHarvestCraft(this.repository.getDataset(), session, craftId) }
  listManualEldritchCrafts(session) { return listManualEldritchCrafts(this.repository.getDataset(), session) }
  applyManualEldritchCraft(session, actionId) { return applyManualEldritchCraft(this.repository.getDataset(), session, actionId) }
  listManualInfluenceCrafts(session) { return listManualInfluenceCrafts(this.repository.getDataset(), session) }
  listManualAwakenerDonorCandidates(session, input) { return listManualAwakenerDonorCandidates(this.repository.getDataset(), session, input) }
  configureManualAwakenerDonor(session, input) { return configureManualAwakenerDonor(this.repository.getDataset(), session, input) }
  clearManualAwakenerDonor(session) { return clearManualAwakenerDonor(this.repository.getDataset(), session) }
  applyManualInfluenceCraft(session, actionId) { return applyManualInfluenceCraft(this.repository.getDataset(), session, actionId) }
  listManualVeiledCrafts(session) { return listManualVeiledCrafts(this.repository.getDataset(), session) }
  applyManualVeiledCraft(session, actionId) { return applyManualVeiledCraft(this.repository.getDataset(), session, actionId) }
  selectManualVeiledOption(session, modifierId, tierId) { return selectManualVeiledOption(this.repository.getDataset(), session, modifierId, tierId) }
  openManualVeiledUnveil(session) { return openManualVeiledUnveil(this.repository.getDataset(), session) }
  switchManualMirrorSource(session) { return switchManualMirrorSource(this.repository.getDataset(), session) }
  listManualBeastcrafts(session, input) { return listManualBeastcrafts(this.repository.getDataset(), session, input) }
  applyManualBeastcraft(session, recipeId, input) { return applyManualBeastcraft(this.repository.getDataset(), session, recipeId, input) }
  selectManualSplitResult(session, itemId) { return selectManualSplitResult(this.repository.getDataset(), session, itemId) }
  previewManualCurrency(session, actionId) { return previewManualCurrency(this.repository.getDataset(), session, actionId) }
  undoManualAction(session) { return undoManualAction(this.repository.getDataset(), session) }
  redoManualAction(session) { return redoManualAction(this.repository.getDataset(), session) }
  resetManualSession(session) { return resetManualSession(this.repository.getDataset(), session) }

  _localizationContext() {
    if (this.repository.server?.id !== 'international') return null
    this.repository.refreshLocalization()
    if (!this.repository.isLocalizationActive()) return null
    return {
      translateText: (value, options) => this.repository.displayText(value, options),
      translateAffix: (value, options) => this.repository.displayText(value, { allowFallback: true, ...options }),
      translateBaseName: (value) => this.repository.displayText(value, { allowFallback: false }),
      translateTierName: (value) => this.repository.displayTierName(value),
      translateModName: (value) => this.repository.displayModifierName(value),
      translateResourceName: (value) => translateResourceName(value, (text, opts) => this.repository.displayText(text, opts))
    }
  }

  _resolveInternationalClipboardText(rawText) {
    let sourceText = recoverGbkSignedCharMojibake(String(rawText ?? ''))
    assertSupportedPoe1ItemText(sourceText)
    if (this.repository.server?.id === 'international' && /[\u3400-\u9fff]/u.test(sourceText)) {
      this.repository.refreshLocalization()
      const dictionary = this.repository.getClipboardDictionary?.() || this.repository.getDictionary()
      if (dictionary) {
        try {
          const catalogProvider = this.repository.localizationRuntime?.catalogProvider
          const catalog = typeof catalogProvider === 'function' ? catalogProvider() : (catalogProvider || null)
          const resolved = dictionary.resolve(sourceText, {
            catalog,
            allowUnresolvedModifiers: true
          })
          if (resolved?.text) sourceText = resolved.text
        } catch {
          // 汉化文本整体解析失败时回退原始文本，交由跨服映射与未映射占位逻辑处理
        }
      }
    }
    return sourceText
  }

  _localizeManualView(view) {
    if (!view) return view
    const ctx = this._localizationContext()
    if (!ctx) return view
    return localizeManualView(view, ctx)
  }

  _localizeTabCatalogResult(result) {
    if (!result) return result
    const ctx = this._localizationContext()
    if (!ctx) return result
    return {
      ...result,
      tabCatalog: localizeTabCatalog(result.tab, result.tabCatalog, ctx)
    }
  }

  _localizePreviewResult(result) {
    if (!result) return result
    const ctx = this._localizationContext()
    if (!ctx) return result
    return localizePreviewResult(result, ctx)
  }

  _localizeDonorCandidates(result) {
    if (!result) return result
    const ctx = this._localizationContext()
    if (!ctx) return result
    return {
      ...result,
      bases: (result.bases ?? []).map((base) => ({
        ...base,
        displayName: ctx.translateBaseName(base.name) || base.displayName
      })),
      candidates: (result.candidates ?? []).map((entry) => ({
        ...entry,
        displayText: ctx.translateAffix(entry.text) || entry.text,
        ...(entry.tierName ? { displayTierName: ctx.translateTierName(entry.tierName) } : {}),
        ...(Array.isArray(entry.displayTags) ? { displayTags: translateDisplayTags(entry.displayTags) } : {})
      }))
    }
  }

  // V2 sessionId-managed manual crafting API
  createManualSessionV2(input) { return this._localizeManualView(this.manualSessions.createSession(input)) }
  importClipboardSession(rawText, options) {
    const sourceText = this._resolveInternationalClipboardText(rawText)
    return this._localizeManualView(this.manualSessions.importClipboardSession(sourceText, options))
  }
  exportManualSessionText(sessionId, options) { return this.manualSessions.exportSessionText(sessionId, options) }
  disposeManualSession(sessionId) { return this.manualSessions.disposeSession(sessionId) }
  getManualTabCatalog(sessionId, tab, params) { return this._localizeTabCatalogResult(this.manualSessions.getTabCatalog(sessionId, tab, params)) }
  applyManualAction(sessionId, input) {
    const normalizedInput = input && typeof input === 'object' ? { ...input } : {}
    if (
      String(normalizedInput.domain || '').toLowerCase() === 'recombinator'
      && normalizedInput.actionId === 'recombinator:import-partner-clipboard'
      && typeof normalizedInput.payload?.rawText === 'string'
    ) {
      normalizedInput.payload = {
        ...normalizedInput.payload,
        rawText: this._resolveInternationalClipboardText(normalizedInput.payload.rawText)
      }
    }
    return this._localizeManualView(this.manualSessions.applyAction(sessionId, normalizedInput))
  }
  previewManualAction(sessionId, input) {
    if (typeof sessionId === 'string') return this._localizePreviewResult(this.manualSessions.previewAction(sessionId, input))
    return previewManualAction(this.repository.getDataset(), sessionId, input)
  }
  applyManualEdit(sessionId, editOp, options) {
    if (typeof sessionId === 'string') return this._localizeManualView(this.manualSessions.applyEdit(sessionId, editOp, options))
    return applyManualEdit(this.repository.getDataset(), sessionId, editOp)
  }
  undoManualActionV2(sessionId, options) { return this._localizeManualView(this.manualSessions.undo(sessionId, options)) }
  redoManualActionV2(sessionId, options) { return this._localizeManualView(this.manualSessions.redo(sessionId, options)) }
  resetManualSessionV2(sessionId, options) { return this._localizeManualView(this.manualSessions.reset(sessionId, options)) }
  saveManualSnapshot(sessionId, name, options) { return this._localizeManualView(this.manualSessions.saveSnapshot(sessionId, name, options)) }
  restoreManualSnapshot(sessionId, snapshotId, options) { return this._localizeManualView(this.manualSessions.restoreSnapshot(sessionId, snapshotId, options)) }
  deleteManualSnapshot(sessionId, snapshotId, options) { return this._localizeManualView(this.manualSessions.deleteSnapshot(sessionId, snapshotId, options)) }
  listAwakenerDonorCandidatesV2(sessionId, input) { return this._localizeDonorCandidates(this.manualSessions.listAwakenerDonorCandidates(sessionId, input)) }

  async parseOptimizerTarget(rawText) {
    await this.initialize()
    if (this.repository.server?.id === 'international' && /[\u3400-\u9fff]/u.test(String(rawText ?? ''))) {
      await this.repository.ensureLocalizationReady({ forClipboard: true }).catch(() => null)
    }
    const resolvedText = this._resolveInternationalClipboardText(rawText)
    const { parseFinishedItemTarget } = await import('./planner/targetParser.js')
    return parseFinishedItemTarget(this.repository.getDataset(), resolvedText, this._localizationContext())
  }

  async quoteOptimizerMarket(request = {}) {
    await this.initialize()
    await this.initializePrices().catch(() => null)
    return this.marketQuotes.quote(request)
  }

  async refreshMissingBeasts(resourceIds = [], options = {}) {
    await this.initializePrices().catch(() => null)
    return this.prices.refreshMissingBeasts(resourceIds, options)
  }

  resolveOnDemandBeastResourceIds(request = {}) {
    const ids = new Set()
    const targets = Array.isArray(request?.explicitTargets) ? request.explicitTargets : []
    for (const t of targets) {
      if (!t || t.enabled === false) continue
      const text = `${t.goalId || ''} ${t.modifierId || ''} ${t.name || ''} ${t.text || ''}`
      if (/猫之势|aspect\s+of\s+the\s+cat|farrul/i.test(text)) ids.add('beast:farrul-first-of-the-plains')
      if (/蛛之势|蜘蛛之势|aspect\s+of\s+the\s+spider|fenumus/i.test(text)) ids.add('beast:fenumus-first-of-the-night')
      if (/鸟之势|鸟类之势|aspect\s+of\s+the\s+avian|saqawal/i.test(text)) ids.add('beast:saqawal-first-of-the-sky')
      if (/蟹之势|螃蟹之势|aspect\s+of\s+the\s+crab|craiceann/i.test(text)) ids.add('beast:craiceann-first-of-the-deep')
    }
    const extraIds = Array.isArray(request?.onDemandBeastIds) ? request.onDemandBeastIds : []
    for (const id of extraIds) {
      if (typeof id === 'string' && id.startsWith('beast:')) ids.add(id)
    }
    return [...ids]
  }

  async prepareValueModeBaseQuotes(request = {}, priceMap = {}, { maxQuotes = 4, signal, onProgress } = {}) {
    if (!request?.valueMode || !request?.baseId) return {}
    if (signal?.aborted) return {}

    const authStatus = this.priceCheckService?.auth?.getStatus?.()
    const canQueryOfficialMarket = Boolean(
      this.priceCheckService
      && typeof this.priceCheckService.quoteInstantMarket === 'function'
      && (!authStatus || authStatus.authenticated !== false)
    )
    const canLookupBaseCost = typeof this.prices?.lookupBaseCost === 'function'
    if (!canQueryOfficialMarket && !canLookupBaseCost) {
      return {}
    }

    await this.initialize()
    if (signal?.aborted) return {}
    const dataset = this.repository.getDataset()
    const base = (dataset?.bases || []).find((b) => b.id === request.baseId)
    if (!base) return {}

    const { deriveItemLevelBreakpoints } = await import('./planner/valueModeHelper.js')
    const breakpoints = deriveItemLevelBreakpoints(
      dataset,
      base,
      request.itemLevel,
      request,
      priceMap,
      { maxBreakpoints: Math.max(1, Math.min(5, maxQuotes)) }
    )
    if (!breakpoints.length) return {}

    const quotesByIlvl = {}
    const league = String(request.league || this.getLeague?.() || '').trim()
    const { baseTypeEn, baseTypeCn, sourceId } = extractBaseNamesFromDatasetBase(base)
    const targets = breakpoints.slice(0, maxQuotes)
    for (let idx = 0; idx < targets.length; idx += 1) {
      if (signal?.aborted) break
      const bp = targets[idx]
      const bpVariant = bp.variantForMarketQuote || { kind: 'normal', influences: [] }

      // 0ms crowdsourced / override / poe.ninja base cost check BEFORE hitting official trade API
      if (canLookupBaseCost) {
        const crowdHit = this.prices.lookupBaseCost({
          baseTypeEn,
          baseTypeCn,
          sourceId,
          itemLevel: bp.itemLevel,
          influences: Array.isArray(bpVariant.influences) ? bpVariant.influences : [],
          variant: bpVariant,
          league
        })
        if (crowdHit && Number(crowdHit.chaosValue) > 0 && crowdHit.confidence !== 'single_reporter') {
          quotesByIlvl[String(bp.itemLevel)] = {
            quoteStatus: 'ok',
            referenceChaos: crowdHit.chaosValue,
            referenceDivine: crowdHit.divineValue ?? null,
            matchedTotal: 1,
            tradeUrl: '',
            source: crowdHit.source === 'override' ? 'override' : 'crowdsourced',
            itemKey: crowdHit.itemKey,
            confidence: crowdHit.confidence,
            minItemLevel: bp.marketMinIlvl,
            maxItemLevel: bp.marketMaxIlvl
          }
          continue
        }
      }

      if (!canQueryOfficialMarket) {
        continue
      }

      onProgress?.({
        phase: 'quick',
        completed: idx,
        total: targets.length,
        message: `正在查询各档底材市集实价 (${idx + 1}/${targets.length})…`
      })
      const quote = await this.marketQuotes.quote({
        kind: 'base',
        baseId: request.baseId,
        itemLevel: bp.itemLevel,
        minItemLevel: bp.marketMinIlvl,
        maxItemLevel: bp.marketMaxIlvl,
        variant: bpVariant,
        league,
        valueMode: true
      }, { signal }).catch(() => ({
        ok: false,
        quoteStatus: 'error',
        referenceChaos: null,
        referenceDivine: null,
        matchedTotal: 0,
        tradeUrl: ''
      }))
      if (signal?.aborted) break
      quotesByIlvl[String(bp.itemLevel)] = {
        quoteStatus: quote?.quoteStatus || 'error',
        referenceChaos: quote?.referenceChaos ?? null,
        referenceDivine: quote?.referenceDivine ?? null,
        matchedTotal: Number(quote?.matchedTotal) || 0,
        tradeUrl: quote?.tradeUrl || '',
        minItemLevel: bp.marketMinIlvl,
        maxItemLevel: bp.marketMaxIlvl
      }
      if (quote?.quoteStatus === 'auth_required' || quote?.quoteStatus === 'rate_limited') {
        break
      }
    }
    return quotesByIlvl
  }

  requiredPriceResources() {
    const dataset = this.repository.getDataset()
    const resources = new Map()
    const addEntry = (entry) => {
      if (entry?.resourceId && entry?.resourceName && !resources.has(entry.resourceId)) {
        resources.set(entry.resourceId, entry)
      }
    }
    const addCosts = (costs) => (costs || []).forEach(addEntry)

    // 1. 全品类标准做装耗材目录（基础/秽生/古灵/势力/隐匿通货、精华、化石、共振器、命能、野兽、催化剂等）
    for (const catalogEntry of listRequiredCraftingResources({ locale: 'zh-CN' })) {
      addEntry(catalogEntry)
    }

    // 2. 数据集内置工艺与工艺台选项消耗
    dataset.crafts.forEach((craft) => addCosts(craft.cost))
    dataset.modifierFamilies.forEach((family) => family.entries.forEach((modifier) => {
      modifier.craftedOptions.forEach((option) => addCosts(option.cost))
    }))
    return [...resources.values()]
  }

  registerImageProtocol() {
    this.protocol.handle('crafting-image', async (request) => {
      try {
        const url = new URL(request.url)
        const imageId = decodeURIComponent(url.pathname.replace(/^\//, ''))
        await this.initialize()
        const info = await this.repository.imageInfo(imageId)
        if (!info) return new Response('Not found', { status: 404 })
        return this.net.fetch(pathToFileURL(info.file).toString())
      } catch {
        return new Response('Bad request', { status: 400 })
      }
    })
  }

  cleanup() {
    this.updater.cancel()
    this.tasks.cleanup()
    this.manualSessions.clear()
    this.marketQuotes.clearCache()
  }
}
