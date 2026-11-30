import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { electronApi } from '../../api/electron.js'
import { reportDiagnosticFailure, reportDiagnosticRecovery } from '../../utils/diagnostics.js'

export const useCraftingStore = defineStore('crafting-simulator', () => {
  const status = ref(null)
  const categories = ref([])
  const bases = ref([])
  const baseTotal = ref(0)
  const catalog = ref({ groups: [], sourceCoverage: {}, totalFamilies: 0 })
  const session = ref(null)
  const currencies = ref([])
  const essences = ref({ items: [], unresolvedCount: 0 })
  const benchCrafts = ref({ items: [], unresolvedCount: 0 })
  const fossils = ref({ items: [], resonators: [], supportedCount: 0 })
  const harvest = ref({ items: [], categories: [], total: 0, executableCount: 0 })
  const eldritch = ref({ items: [], total: 0, executableCount: 0, dominance: { source: null, affixType: null, label: '无支配' } })
  const influence = ref({ items: [], total: 0, executableCount: 0, donor: null, influenceLabels: {} })
  const veiled = ref({ items: [], total: 0, executableCount: 0, pending: null, options: [], canUnveil: false, unveilUnavailableReason: '' })
  const beastcraft = ref({ items: [], total: 0, executableCount: 0, beastLevel: 83, pendingSplitResults: [], imprint: null, foreseeing: false })
  const awakenerDonorOptions = ref({ bases: [], influences: [], candidates: [] })
  const lastEvent = ref(null)
  const updateProgress = ref(null)
  const updateError = ref('')
  const updating = ref(false)
  const applying = ref(false)
  let stopUpdateEvents = null
  let searchBasesRequestId = 0
  let catalogRequestId = 0

  const currentState = computed(() => session.value?.state ?? null)
  const canUndo = computed(() => Boolean(session.value?.history?.length))
  const canRedo = computed(() => Boolean(session.value?.future?.length))

  async function initialize() {
    stopUpdateEvents?.()
    stopUpdateEvents = electronApi.crafting.onUpdateProgress((progress) => { updateProgress.value = progress })
    updateError.value = ''
    try {
      const [nextStatus, nextCategories] = await Promise.all([
        electronApi.crafting.getStatus(), electronApi.crafting.listCategories()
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

  function assignSessionResult(result, fallbackEvent = null) {
    session.value = result.session
    currencies.value = result.currencies
    essences.value = result.essences
    benchCrafts.value = result.benchCrafts
    fossils.value = result.fossils
    harvest.value = result.harvest
    eldritch.value = result.eldritch
    influence.value = result.influence
    veiled.value = result.veiled
    beastcraft.value = result.beastcraft
    lastEvent.value = result.event ?? fallbackEvent
    return result
  }

  async function createSession(input) {
    const result = await electronApi.crafting.createManualSession(input)
    assignSessionResult(result, { summary: `已创建 ${result.session.base.displayName || result.session.base.name}` })
    await loadCatalog({ baseId: result.session.baseId, itemLevel: result.session.itemLevel })
    return result
  }

  async function applySessionResult(promise) {
    if (!session.value) return
    const result = await promise
    return assignSessionResult(result)
  }

  async function runManualAction(action) {
    if (!session.value || applying.value) return
    applying.value = true
    try {
      return await applySessionResult(action(session.value))
    } finally {
      applying.value = false
    }
  }

  function applyCurrency(actionId) {
    return runManualAction((current) => electronApi.crafting.applyManualCurrency(current, actionId))
  }

  function applyEssence(essenceId) {
    return runManualAction((current) => electronApi.crafting.applyManualEssence(current, essenceId))
  }

  function applyBenchCraft(benchCraftId) {
    return runManualAction((current) => electronApi.crafting.applyManualBenchCraft(current, benchCraftId))
  }

  function applyFossils(input) {
    return runManualAction((current) => electronApi.crafting.applyManualFossils(current, input))
  }

  function applyHarvestCraft(craftId) {
    return runManualAction((current) => electronApi.crafting.applyManualHarvestCraft(current, craftId))
  }

  function applyEldritchCraft(actionId) {
    return runManualAction((current) => electronApi.crafting.applyManualEldritchCraft(current, actionId))
  }

  async function loadAwakenerDonorOptions(input = {}) {
    if (!session.value) return awakenerDonorOptions.value
    awakenerDonorOptions.value = await electronApi.crafting.listAwakenerDonorCandidates(session.value, input)
    return awakenerDonorOptions.value
  }

  function configureAwakenerDonor(input) {
    return runManualAction((current) => electronApi.crafting.configureAwakenerDonor(current, input))
  }

  function clearAwakenerDonor() {
    return runManualAction((current) => electronApi.crafting.clearAwakenerDonor(current))
  }

  function applyInfluenceCraft(actionId) {
    return runManualAction((current) => electronApi.crafting.applyManualInfluenceCraft(current, actionId))
  }

  function applyVeiledCraft(actionId) {
    return runManualAction((current) => electronApi.crafting.applyManualVeiledCraft(current, actionId))
  }

  function selectVeiledOption(modifierId, tierId) {
    return runManualAction((current) => electronApi.crafting.selectManualVeiledOption(current, modifierId, tierId))
  }

  async function loadBeastcrafts(beastLevel = beastcraft.value.beastLevel) {
    if (!session.value) return beastcraft.value
    beastcraft.value = await electronApi.crafting.listManualBeastcrafts(session.value, { beastLevel })
    return beastcraft.value
  }

  function applyBeastcraft(recipeId, beastLevel = beastcraft.value.beastLevel) {
    return runManualAction((current) => electronApi.crafting.applyManualBeastcraft(current, recipeId, { beastLevel }))
  }

  function selectSplitResult(itemId) {
    return runManualAction((current) => electronApi.crafting.selectManualSplitResult(current, itemId))
  }

  function undo() {
    return runManualAction((current) => electronApi.crafting.undoManualAction(current))
  }

  function redo() {
    return runManualAction((current) => electronApi.crafting.redoManualAction(current))
  }

  function reset() {
    return runManualAction((current) => electronApi.crafting.resetManualSession(current))
  }

  async function updateData() {
    updating.value = true
    updateError.value = ''
    updateProgress.value = { phase: 'start', completed: 0, total: 1 }
    try {
      await electronApi.crafting.updateData()
      status.value = await electronApi.crafting.getStatus()
      const currentSession = session.value
      if (currentSession) {
        const [
          ,
          nextEssences,
          nextBenchCrafts,
          nextFossils,
          nextHarvest,
          nextEldritch,
          nextInfluence,
          nextVeiled,
          nextBeastcraft
        ] = await Promise.all([
          loadCatalog({ baseId: currentSession.baseId, itemLevel: currentSession.itemLevel }),
          electronApi.crafting.listManualEssences(currentSession),
          electronApi.crafting.listManualBenchCrafts(currentSession),
          electronApi.crafting.listManualFossils(currentSession),
          electronApi.crafting.listManualHarvestCrafts(currentSession),
          electronApi.crafting.listManualEldritchCrafts(currentSession),
          electronApi.crafting.listManualInfluenceCrafts(currentSession),
          electronApi.crafting.listManualVeiledCrafts(currentSession),
          electronApi.crafting.listManualBeastcrafts(currentSession, { beastLevel: beastcraft.value.beastLevel })
        ])
        if (session.value === currentSession) {
          essences.value = nextEssences
          benchCrafts.value = nextBenchCrafts
          fossils.value = nextFossils
          harvest.value = nextHarvest
          eldritch.value = nextEldritch
          influence.value = nextInfluence
          veiled.value = nextVeiled
          beastcraft.value = nextBeastcraft
        }
      }
      void reportDiagnosticRecovery('crafting', 'data_update')
    } catch (error) {
      updateError.value = error?.message || '更新失败'
      void reportDiagnosticFailure('crafting', 'data_update', error, 'data_unavailable')
      throw error
    } finally { updating.value = false }
  }

  async function cancelUpdate() { await electronApi.crafting.cancelUpdate() }
  function dispose() {
    stopUpdateEvents?.()
    stopUpdateEvents = null
    searchBasesRequestId += 1
    catalogRequestId += 1
  }

  return {
    status, categories, bases, baseTotal, catalog, session, currencies, essences, benchCrafts, fossils, harvest, eldritch, influence, veiled, beastcraft, awakenerDonorOptions, lastEvent,
    updateProgress, updateError, updating, applying, currentState, canUndo, canRedo,
    initialize, searchBases, loadCatalog, createSession, applyCurrency, applyEssence, applyBenchCraft, applyFossils, applyHarvestCraft, applyEldritchCraft,
    loadAwakenerDonorOptions, configureAwakenerDonor, clearAwakenerDonor, applyInfluenceCraft, applyVeiledCraft, selectVeiledOption, loadBeastcrafts, applyBeastcraft, selectSplitResult, undo, redo, reset,
    updateData, cancelUpdate, dispose
  }
})
