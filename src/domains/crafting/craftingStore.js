import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { electronApi } from '../../api/electron.js'
import { readPersistentTab, writePersistentTab } from '../../utils/tabPersistence.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from '../../utils/diagnostics.js'
import { recordFeatureUsage } from '../../utils/featureUsage.js'
import { affixDiffSignature } from './displayFormat.js'

export const CRAFT_TABS = Object.freeze([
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

const CRAFT_TAB_STORAGE_KEY = 'crafting.activeActionTab'

function emptyTabDefaults() {
  return {
    currency: [],
    essence: { items: [], unresolvedCount: 0 },
    bench: { items: [], unresolvedCount: 0 },
    fossils: { items: [], resonators: [], supportedCount: 0 },
    harvest: { items: [], categories: [], total: 0, executableCount: 0 },
    eldritch: { items: [], total: 0, executableCount: 0, dominance: { source: null, affixType: null, label: '无支配' } },
    influence: { items: [], total: 0, executableCount: 0, donor: null, influenceLabels: {} },
    veiled: {
      items: [],
      total: 0,
      executableCount: 0,
      pending: null,
      unveilOpened: false,
      options: [],
      availableFamilyCount: 0,
      canOpenUnveil: false,
      openUnveilUnavailableReason: '',
      canUnveil: false,
      unveilUnavailableReason: ''
    },
    beast: { items: [], total: 0, executableCount: 0, beastLevel: 83, pendingSplitResults: [], imprint: null, foreseeing: false },
    recombinator: {
      modelLabel: '3.30 社区实测模型',
      destroyed: false,
      destroyedReason: '',
      itemA: null,
      itemB: null,
      sameClassBases: [],
      inputValidation: { valid: false, errors: [], warnings: [] },
      unpredictable: { valid: false, errors: [], warnings: [], affixKeepProbabilities: {}, sideCountDistributions: { prefix: {}, suffix: {} } },
      predictable: { valid: false, errors: [], warnings: [], selectedKeys: [], successProbability: 0, destroyProbability: 0 }
    }
  }
}

export const useCraftingStore = defineStore('crafting-simulator', () => {
  const defaults = emptyTabDefaults()
  const status = ref(null)
  const categories = ref([])
  const bases = ref([])
  const baseTotal = ref(0)
  const catalog = ref({ groups: [], sourceCoverage: {}, totalFamilies: 0 })

  // Lightweight ManualSessionView managed in main process via sessionId
  const session = ref(null)
  const activeTab = ref(readPersistentTab(CRAFT_TAB_STORAGE_KEY, [...CRAFT_TABS], 'currency'))
  const tabLoading = ref(false)

  // On-demand per-tab catalogs
  const currencies = ref(defaults.currency)
  const essences = ref(defaults.essence)
  const benchCrafts = ref(defaults.bench)
  const fossils = ref(defaults.fossils)
  const harvest = ref(defaults.harvest)
  const eldritch = ref(defaults.eldritch)
  const influence = ref(defaults.influence)
  const veiled = ref(defaults.veiled)
  const beastcraft = ref(defaults.beast)
  const recombinator = ref(defaults.recombinator)
  const awakenerDonorOptions = ref({ bases: [], influences: [], candidates: [] })

  const lastEvent = ref(null)
  const lastDiagnostics = ref(null)
  const editMode = ref(false)
  const recentAffixSignatures = ref(new Set())
  const highlightToken = ref(0)

  const updateProgress = ref(null)
  const updateError = ref('')
  const updating = ref(false)
  const applying = ref(false)

  const loadedTabVersions = new Map()
  const previewCache = new Map()
  let stopUpdateEvents = null
  let searchBasesRequestId = 0
  let catalogRequestId = 0
  let tabRequestId = 0
  let highlightTimer = null

  const sessionId = computed(() => session.value?.sessionId ?? '')
  const currentState = computed(() => session.value?.state ?? null)
  const computedStats = computed(() => session.value?.computedStats ?? null)
  const canUndo = computed(() => Boolean(session.value?.canUndo))
  const canRedo = computed(() => Boolean(session.value?.canRedo))
  const historySummary = computed(() => session.value?.historySummary ?? [])
  const historyCount = computed(() => Number(session.value?.historyCount ?? historySummary.value.length))
  const costTotals = computed(() => session.value?.costTotals ?? [])
  const snapshots = computed(() => session.value?.snapshots ?? [])
  const hasMirrorSource = computed(() => Boolean(session.value?.hasMirrorSource))
  const foreseeing = computed(() => Boolean(session.value?.foreseeing))
  const pendingSplitResults = computed(() => session.value?.pendingSplitResults ?? [])
  const recombinatorPartner = computed(() => session.value?.recombinatorPartner ?? null)
  const recombinatorDestroyed = computed(() => Boolean(session.value?.recombinatorDestroyed))

  function assignTabCatalog(tab, payload) {
    if (!payload) return
    const data = payload?.tabCatalog ?? payload?.catalog ?? payload
    switch (tab) {
      case 'currency':
        currencies.value = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])
        break
      case 'essence':
        essences.value = data
        break
      case 'bench':
        benchCrafts.value = data
        break
      case 'fossils':
        fossils.value = data
        break
      case 'harvest':
        harvest.value = data
        break
      case 'eldritch':
        eldritch.value = data
        break
      case 'influence':
        influence.value = data
        break
      case 'veiled':
        veiled.value = data
        break
      case 'beast':
        beastcraft.value = data
        break
      case 'recombinator':
        recombinator.value = data
        break
    }
  }

  function resetTabCaches() {
    const fresh = emptyTabDefaults()
    currencies.value = fresh.currency
    essences.value = fresh.essence
    benchCrafts.value = fresh.bench
    fossils.value = fresh.fossils
    harvest.value = fresh.harvest
    eldritch.value = fresh.eldritch
    influence.value = fresh.influence
    veiled.value = fresh.veiled
    beastcraft.value = fresh.beast
    recombinator.value = fresh.recombinator
    loadedTabVersions.clear()
    previewCache.clear()
  }

  function computeChangedAffixSignatures(prevState, nextState) {
    if (!prevState || !nextState) return new Set()
    const prevCounts = new Map()
    for (const affix of [...(prevState.prefixes ?? []), ...(prevState.suffixes ?? [])]) {
      const sig = affixDiffSignature(affix)
      prevCounts.set(sig, (prevCounts.get(sig) || 0) + 1)
    }
    const changed = new Set()
    for (const affix of [...(nextState.prefixes ?? []), ...(nextState.suffixes ?? [])]) {
      const sig = affixDiffSignature(affix)
      const count = prevCounts.get(sig) || 0
      if (count > 0) prevCounts.set(sig, count - 1)
      else changed.add(sig)
    }
    return changed
  }

  function triggerAffixHighlight(changedSet) {
    clearTimeout(highlightTimer)
    recentAffixSignatures.value = changedSet
    if (changedSet.size > 0) {
      highlightToken.value += 1
      highlightTimer = setTimeout(() => {
        recentAffixSignatures.value = new Set()
      }, 1500)
    }
  }

  function assignView(view, { fallbackEvent = null, resetCaches = false, highlightDiff = true } = {}) {
    if (!view) return null
    const prevSession = session.value
    const sameSession = Boolean(prevSession && prevSession.sessionId === view.sessionId)
    const prevVersion = prevSession?.stateVersion
    const nextVersion = view.stateVersion

    if (resetCaches || !sameSession) {
      resetTabCaches()
    } else if (prevVersion !== nextVersion) {
      loadedTabVersions.clear()
      previewCache.clear()
    }

    if (highlightDiff && sameSession && prevSession?.state && view.state) {
      triggerAffixHighlight(computeChangedAffixSignatures(prevSession.state, view.state))
    } else {
      triggerAffixHighlight(new Set())
    }

    session.value = view
    if (view.recombinatorDestroyed) {
      editMode.value = false
    }
    if (view.activeTab && view.tabCatalog != null) {
      assignTabCatalog(view.activeTab, view.tabCatalog)
      loadedTabVersions.set(view.activeTab, nextVersion)
    }
    if (view.event !== undefined) {
      lastEvent.value = view.event ?? fallbackEvent
    } else if (fallbackEvent) {
      lastEvent.value = fallbackEvent
    }
    return view
  }

  async function initialize() {
    stopUpdateEvents?.()
    stopUpdateEvents = electronApi.crafting.onUpdateProgress((progress) => { updateProgress.value = progress })
    updateError.value = ''
    try {
      const [nextStatus, nextCategories] = await Promise.all([
        electronApi.crafting.getStatus(),
        electronApi.crafting.listCategories()
      ])
      status.value = nextStatus
      categories.value = nextCategories
    } catch (error) {
      updateError.value = error?.message || '模拟数据加载失败'
      throw error
    }
  }

  async function searchBases(input) {
    const requestId = ++searchBasesRequestId
    const result = await electronApi.crafting.searchBases(input)
    if (requestId !== searchBasesRequestId) return result
    bases.value = result.items
    baseTotal.value = result.total
    return result
  }

  async function loadCatalog(input) {
    const requestId = ++catalogRequestId
    if (!input?.baseId) {
      catalog.value = { groups: [], sourceCoverage: {}, totalFamilies: 0 }
      return catalog.value
    }
    const result = await electronApi.crafting.searchModifierCatalog(input)
    if (requestId !== catalogRequestId) return result
    catalog.value = result
    return catalog.value
  }

  async function loadTabCatalog(tab = activeTab.value, params = {}, { force = false } = {}) {
    if (!sessionId.value) return null
    const targetTab = CRAFT_TABS.includes(tab) ? tab : 'currency'
    const currentVersion = session.value?.stateVersion
    if (!force && loadedTabVersions.get(targetTab) === currentVersion) {
      return null
    }
    const reqId = ++tabRequestId
    tabLoading.value = true
    try {
      const result = await electronApi.crafting.getManualTabCatalog(sessionId.value, targetTab, params)
      if (reqId !== tabRequestId || !session.value) return result
      assignTabCatalog(targetTab, result)
      loadedTabVersions.set(targetTab, result?.stateVersion ?? session.value.stateVersion)
      return result
    } finally {
      if (reqId === tabRequestId) tabLoading.value = false
    }
  }

  async function setActiveTab(tab, params = {}) {
    const normalized = writePersistentTab(CRAFT_TAB_STORAGE_KEY, tab, [...CRAFT_TABS], 'currency')
    activeTab.value = normalized
    if (sessionId.value) {
      await loadTabCatalog(normalized, params)
    }
    return normalized
  }

  async function disposeActiveSession() {
    const currentId = sessionId.value
    if (!currentId) return
    try {
      await electronApi.crafting.disposeManualSession?.(currentId)
    } catch {
      // Ignore cleanup errors for already-evicted sessions
    }
  }

  async function createSession(input) {
    await disposeActiveSession()
    const payload = {
      ...input,
      activeTab: activeTab.value
    }
    const view = await electronApi.crafting.createManualSessionV2(payload)
    lastDiagnostics.value = null
    editMode.value = false
    assignView(view, {
      fallbackEvent: { summary: `已创建 ${view.base?.displayName || view.base?.name || '底材'}` },
      resetCaches: true,
      highlightDiff: false
    })
    await loadCatalog({ baseId: view.baseId, itemLevel: view.itemLevel })
    recordFeatureUsage('craft_planner', { throttleMs: 30_000 })
    return view
  }

  async function importClipboard(rawText, options = {}) {
    await disposeActiveSession()
    const result = await electronApi.crafting.importClipboardSession(rawText, {
      ...options,
      activeTab: activeTab.value
    })
    const { diagnostics = null, ...view } = result
    lastDiagnostics.value = diagnostics
    editMode.value = false
    assignView(view, {
      fallbackEvent: {
        summary: diagnostics?.unmappedCount
          ? `已导入 ${view.base?.displayName || view.base?.name || '装备'}（${diagnostics.matchedCount} 条词缀已识别，${diagnostics.unmappedCount} 条未映射保留为只读）`
          : `已导入 ${view.base?.displayName || view.base?.name || '装备'}`
      },
      resetCaches: true,
      highlightDiff: false
    })
    await loadCatalog({ baseId: view.baseId, itemLevel: view.itemLevel })
    recordFeatureUsage('craft_planner', { throttleMs: 30_000 })
    return { view, diagnostics }
  }

  async function exportSessionText(options = {}) {
    if (!sessionId.value) throw new Error('尚未创建装备会话')
    const result = await electronApi.crafting.exportManualSessionText(sessionId.value, options)
    return typeof result === 'string' ? result : String(result?.text || '')
  }

  async function runSessionMutation(fn) {
    if (!sessionId.value || applying.value) return null
    applying.value = true
    try {
      const prevIlvl = session.value?.itemLevel
      const view = await fn(sessionId.value)
      assignView(view)
      if (view) recordFeatureUsage('craft_planner', { throttleMs: 30_000 })
      if (view && prevIlvl !== view.itemLevel) {
        void loadCatalog({ baseId: view.baseId, itemLevel: view.itemLevel })
      }
      return view
    } finally {
      applying.value = false
    }
  }

  function applyAction({ domain, actionId, payload = {} }) {
    return runSessionMutation((id) => electronApi.crafting.applyManualAction(id, {
      domain,
      actionId,
      payload,
      activeTab: activeTab.value
    }))
  }

  function applyCurrency(actionId) {
    return applyAction({ domain: 'currency', actionId })
  }

  function switchMirrorSource() {
    return applyAction({ domain: 'currency', actionId: 'currency:switch-mirror-source' })
  }

  function applyEssence(essenceId) {
    return applyAction({ domain: 'essence', actionId: essenceId })
  }

  function applyBenchCraft(benchCraftId) {
    return applyAction({ domain: 'bench', actionId: benchCraftId })
  }

  function applyFossils(input) {
    return applyAction({ domain: 'fossil', actionId: 'fossil:apply', payload: input })
  }

  function applyHarvestCraft(craftId) {
    return applyAction({ domain: 'harvest', actionId: craftId })
  }

  function applyEldritchCraft(actionId) {
    return applyAction({ domain: 'eldritch', actionId })
  }

  async function loadAwakenerDonorOptions(input = {}) {
    if (!sessionId.value) return awakenerDonorOptions.value
    awakenerDonorOptions.value = await electronApi.crafting.listAwakenerDonorCandidatesV2(sessionId.value, input)
    return awakenerDonorOptions.value
  }

  function configureAwakenerDonor(input) {
    return applyAction({ domain: 'influence', actionId: 'influence:configure-donor', payload: input })
  }

  function clearAwakenerDonor() {
    return applyAction({ domain: 'influence', actionId: 'influence:clear-donor' })
  }

  function applyInfluenceCraft(actionId) {
    return applyAction({ domain: 'influence', actionId })
  }

  function applyVeiledCraft(actionId) {
    return applyAction({ domain: 'veiled', actionId })
  }

  function openVeiledUnveil() {
    return applyAction({ domain: 'veiled', actionId: 'veiled:open-unveil' })
  }

  function selectVeiledOption(modifierId, tierId) {
    return applyAction({ domain: 'veiled', actionId: 'veiled:select-option', payload: { modifierId, tierId } })
  }

  async function loadBeastcrafts(beastLevel = beastcraft.value?.beastLevel || 83) {
    if (!sessionId.value) return beastcraft.value
    await loadTabCatalog('beast', { beastLevel }, { force: true })
    return beastcraft.value
  }

  function applyBeastcraft(recipeId, beastLevel = beastcraft.value?.beastLevel || 83) {
    return applyAction({ domain: 'beastcraft', actionId: recipeId, payload: { beastLevel } })
  }

  function selectSplitResult(itemId) {
    return applyAction({ domain: 'split', actionId: 'split:select-result', payload: { itemId } })
  }

  async function refreshRecombinatorPreview(selectedKeys = []) {
    if (!sessionId.value) return recombinator.value
    await loadTabCatalog('recombinator', { selectedKeys: [...selectedKeys] }, { force: true })
    return recombinator.value
  }

  function stashToRecombinatorPartner(resetMain = true) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:stash-to-partner', payload: { resetMain } })
  }

  function copyToRecombinatorPartner() {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:copy-main-to-partner' })
  }

  function swapRecombinatorItems() {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:swap' })
  }

  function importRecombinatorPartnerClipboard(rawText) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:import-partner-clipboard', payload: { rawText } })
  }

  function createRecombinatorPartner(input) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:create-partner', payload: input })
  }

  function partnerAddAffix(input) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:partner-add-affix', payload: input })
  }

  function partnerRemoveAffix(affixType, index) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:partner-remove-affix', payload: { affixType, index } })
  }

  function partnerToggleFractured(affixType, index) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:partner-toggle-fractured', payload: { affixType, index } })
  }

  function clearRecombinatorPartner() {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:clear-partner' })
  }

  function executeUnpredictableRecombine() {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:execute-unpredictable' })
  }

  function executePredictableRecombine(selectedKeys = []) {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:execute-predictable', payload: { selectedKeys } })
  }

  function recoverDestroyedRecombinator() {
    return applyAction({ domain: 'recombinator', actionId: 'recombinator:recover-destroyed' })
  }

  async function previewAction({ domain, actionId, payload = {} }) {
    if (!sessionId.value || !foreseeing.value) return { ok: false, preview: null, reason: '未处于希内科拉预见状态' }
    const cacheKey = `${session.value?.stateVersion}:${domain}:${actionId}:${JSON.stringify(payload || {})}`
    if (previewCache.has(cacheKey)) {
      return previewCache.get(cacheKey)
    }
    const result = await electronApi.crafting.previewManualAction(sessionId.value, { domain, actionId, payload })
    previewCache.set(cacheKey, result)
    return result
  }

  function applyEdit(editOp) {
    return runSessionMutation((id) => electronApi.crafting.applyManualEdit(id, editOp, {
      activeTab: activeTab.value
    }))
  }

  function undo() {
    return runSessionMutation((id) => electronApi.crafting.undoManualActionV2(id, {
      activeTab: activeTab.value
    }))
  }

  function redo() {
    return runSessionMutation((id) => electronApi.crafting.redoManualActionV2(id, {
      activeTab: activeTab.value
    }))
  }

  function reset() {
    return runSessionMutation((id) => electronApi.crafting.resetManualSessionV2(id, {
      activeTab: activeTab.value
    }))
  }

  async function saveSnapshot(name = '') {
    if (!sessionId.value) throw new Error('尚未创建装备会话')
    const result = await electronApi.crafting.saveManualSnapshot(sessionId.value, name)
    if (result?.sessionId) {
      assignView(result, { highlightDiff: false })
    } else if (Array.isArray(result?.snapshots) && session.value) {
      session.value = { ...session.value, snapshots: result.snapshots }
    }
    return result
  }

  function restoreSnapshot(snapshotId) {
    return runSessionMutation((id) => electronApi.crafting.restoreManualSnapshot(id, snapshotId, {
      activeTab: activeTab.value
    }))
  }

  async function deleteSnapshot(snapshotId) {
    if (!sessionId.value) return null
    const result = await electronApi.crafting.deleteManualSnapshot(sessionId.value, snapshotId)
    if (result?.sessionId) {
      assignView(result, { highlightDiff: false })
    } else if (Array.isArray(result?.snapshots) && session.value) {
      session.value = { ...session.value, snapshots: result.snapshots }
    }
    return result
  }

  async function updateData() {
    updating.value = true
    updateError.value = ''
    updateProgress.value = { phase: 'start', completed: 0, total: 1 }
    try {
      await electronApi.crafting.updateData()
      status.value = await electronApi.crafting.getStatus()
      if (session.value) {
        loadedTabVersions.clear()
        previewCache.clear()
        await Promise.all([
          loadCatalog({ baseId: session.value.baseId, itemLevel: session.value.itemLevel }),
          loadTabCatalog(activeTab.value, {}, { force: true })
        ])
      }
      void reportDiagnosticRecovery('crafting', 'data_update')
    } catch (error) {
      updateError.value = error?.message || '更新失败'
      void reportDiagnosticFailure('crafting', 'data_update', error, 'data_unavailable')
      throw error
    } finally {
      updating.value = false
    }
  }

  async function cancelUpdate() {
    await electronApi.crafting.cancelUpdate()
  }

  function dispose() {
    stopUpdateEvents?.()
    stopUpdateEvents = null
    clearTimeout(highlightTimer)
    searchBasesRequestId += 1
    catalogRequestId += 1
    tabRequestId += 1
    void disposeActiveSession()
  }

  return {
    status,
    categories,
    bases,
    baseTotal,
    catalog,
    session,
    sessionId,
    activeTab,
    tabLoading,
    currencies,
    essences,
    benchCrafts,
    fossils,
    harvest,
    eldritch,
    influence,
    veiled,
    beastcraft,
    recombinator,
    recombinatorPartner,
    recombinatorDestroyed,
    awakenerDonorOptions,
    lastEvent,
    lastDiagnostics,
    editMode,
    recentAffixSignatures,
    highlightToken,
    updateProgress,
    updateError,
    updating,
    applying,
    currentState,
    computedStats,
    canUndo,
    canRedo,
    historySummary,
    historyCount,
    costTotals,
    snapshots,
    hasMirrorSource,
    foreseeing,
    pendingSplitResults,
    initialize,
    searchBases,
    loadCatalog,
    setActiveTab,
    loadTabCatalog,
    createSession,
    importClipboard,
    exportSessionText,
    applyAction,
    applyCurrency,
    switchMirrorSource,
    applyEssence,
    applyBenchCraft,
    applyFossils,
    applyHarvestCraft,
    applyEldritchCraft,
    loadAwakenerDonorOptions,
    configureAwakenerDonor,
    clearAwakenerDonor,
    applyInfluenceCraft,
    applyVeiledCraft,
    openVeiledUnveil,
    selectVeiledOption,
    loadBeastcrafts,
    applyBeastcraft,
    selectSplitResult,
    refreshRecombinatorPreview,
    stashToRecombinatorPartner,
    copyToRecombinatorPartner,
    swapRecombinatorItems,
    importRecombinatorPartnerClipboard,
    createRecombinatorPartner,
    partnerAddAffix,
    partnerRemoveAffix,
    partnerToggleFractured,
    clearRecombinatorPartner,
    executeUnpredictableRecombine,
    executePredictableRecombine,
    recoverDestroyedRecombinator,
    previewAction,
    applyEdit,
    undo,
    redo,
    reset,
    saveSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    updateData,
    cancelUpdate,
    dispose
  }
})
