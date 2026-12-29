/**
 * PoE 3.30 异界天赋盘 Pinia Store：
 * 负责策略配盘求解、多方案持久化（同步保存 hash、语义配置与 treeVersion）、
 * 官方链接导入导出、手动点亮/取消/撤销、33 变体切换、双语切换与迷你悬浮参考窗实时同步。
 */

import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../api/electron.js'
import { currentServer } from '../utils/serverContext.js'
import { effectiveGameLanguage } from '../utils/gameLanguageState.js'
import {
  MAIN_STRATEGIES,
  SECONDARY_MODULES,
  STRATEGY_BY_ID,
  SECONDARY_BY_ID,
  analyzeAtlasRisks,
  decodeAtlasTreeUrl,
  encodeAtlasTreeUrl,
  extractRecommendedVariantMap,
  resolveAtlasMapSetup,
  resolveVariantSelections,
  solveAtlasPlan,
  summarizeAtlasStats,
  toggleAtlasNode
} from '../utils/atlasTree/index.js'
import { loadAtlasGraphAsync } from '../utils/atlasTree/loader.js'

export const ATLAS_TREE_STORAGE_KEY = 'poe_atlas_tree_state_v1'
export const ATLAS_TREE_OVERLAY_PREVIEW_KEY = 'poe_atlas_tree_overlay_snapshot_v1'
export const ATLAS_TREE_VERSION = '3.30'
export const MAX_UNDO_STEPS = 40

const DEFAULT_STRATEGY_ID = 'strongboxes'
const DEFAULT_BUDGET = 125

function resolveDefaultLang() {
  const effective = effectiveGameLanguage?.value || ''
  if (effective === 'en') return 'en'
  if (effective === 'zh-CN' || effective === 'zh-TW') return 'zh'
  return currentServer?.id === 'international' ? 'en' : 'zh'
}

function resolveDefaultServerId() {
  return currentServer?.id === 'international' ? 'intl' : 'cn'
}

function getSafeStorage(customStorage = null) {
  if (customStorage) return customStorage
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value))
}

function createPlanId() {
  return `atlas_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

function sanitizeNodeIdList(ids, graph = null) {
  const out = []
  const seen = new Set()
  for (const raw of ids || []) {
    const id = String(raw)
    if (seen.has(id)) continue
    if (graph && (!graph.allocatableSet.has(id) || id === graph.startNodeId)) continue
    seen.add(id)
    out.push(id)
  }
  out.sort((a, b) => Number(a) - Number(b))
  return out
}

function sanitizeVariantMap(variants, allocatedSet = null, graph = null) {
  const clean = {}
  if (!variants || typeof variants !== 'object') return clean
  for (const [rawId, rawEffect] of Object.entries(variants)) {
    const id = String(rawId)
    const eff = Number(rawEffect)
    if (!Number.isInteger(eff) || eff <= 0) continue
    if (allocatedSet && !allocatedSet.has(id)) continue
    if (graph) {
      const node = graph.getNode(id)
      if (!node || !node.isVariant || !node.variantEffects.some((ef) => ef.effect === eff)) continue
    }
    clean[id] = eff
  }
  return clean
}

function computeBoardMetrics(graph, allocatedNodeIds) {
  if (!graph) {
    return {
      majorPoints: 0,
      corePoints: 0,
      travelPoints: 0,
      travelRatio: 0,
      usedWormholePairs: []
    }
  }
  const allocatedSet = new Set(allocatedNodeIds)
  const usedPoints = allocatedNodeIds.length

  const activeClusterGroups = new Set()
  for (const id of allocatedNodeIds) {
    const node = graph.getNode(id)
    if (node && (node.isNotable || node.isKeystone || node.isVariant)) {
      activeClusterGroups.add(node.group)
    }
  }

  let majorPoints = 0
  let corePoints = 0
  let travelPoints = 0
  for (const id of allocatedNodeIds) {
    const node = graph.getNode(id)
    if (!node) continue
    const isMajor = Boolean(node.isNotable || node.isKeystone || node.isVariant)
    if (isMajor) majorPoints += 1
    if (
      isMajor ||
      (!node.isWormhole && activeClusterGroups.has(node.group) && graph.clusters.get(node.clusterId)?.masteryNodeId)
    ) {
      corePoints += 1
    } else {
      travelPoints += 1
    }
  }

  const travelRatio = usedPoints > 0 ? Number((travelPoints / usedPoints).toFixed(4)) : 0
  const usedWormholePairs = graph.wormholePairs.filter(
    ([a, b]) => allocatedSet.has(a) && allocatedSet.has(b)
  )

  return { majorPoints, corePoints, travelPoints, travelRatio, usedWormholePairs }
}

export const useAtlasTreeStore = defineStore('atlasTree', () => {
  const graph = shallowRef(null)
  const loading = ref(false)
  const loaded = ref(false)
  const loadError = ref('')

  const lang = ref(resolveDefaultLang())
  const langManuallyOverridden = ref(false)

  // 当前工作台状态
  const mode = ref('guided') // 'guided' | 'manual'
  const budget = ref(DEFAULT_BUDGET)
  const mainStrategyId = ref(DEFAULT_STRATEGY_ID)
  const secondaryModuleIds = ref([...(STRATEGY_BY_ID.get(DEFAULT_STRATEGY_ID)?.defaultSecondaryIds || [])])
  const preferredVariants = ref({})

  const allocatedNodeIds = ref([])
  const excludedNodeIds = ref([])
  const variants = ref({})
  const customMapSetup = ref(null)
  const externalPlanSource = ref('')
  const undoStack = ref([])

  const conflictNotes = ref([])
  const activeModules = ref([])
  const trimmedModules = ref([])
  const solveMs = ref(0)

  // 多方案持久化
  const plans = ref([])
  const activePlanId = ref('')

  // 迷你悬浮参考窗状态
  const overlayOpen = ref(false)
  const overlayOpacity = ref(92)
  const overlayClickThrough = ref(false)

  // 当前服实时变体行情（只读复用主进程价格库，绝不阻塞打开）
  const variantMarket = ref({
    ready: false,
    serverId: resolveDefaultServerId() === 'intl' ? 'international' : 'cn',
    league: '',
    provider: '',
    updatedAt: '',
    fetchedAt: 0,
    fromCache: false,
    refreshing: false,
    pricedNodeCount: 0,
    nodes: {},
    itemPrices: {}
  })
  const variantMarketLoading = ref(false)
  const marketRecommendedVariants = computed(() => extractRecommendedVariantMap(variantMarket.value))

  let customStorageRef = null
  let overlayStatusUnsubscribe = null
  let variantMarketUnsubscribe = null
  let accountStatusUnsubscribe = null
  let lastAccountLeague = ''

  const allocatedSet = computed(() => new Set(allocatedNodeIds.value))
  const excludedSet = computed(() => new Set(excludedNodeIds.value))
  const usedPoints = computed(() => allocatedNodeIds.value.length)
  const maxTotalPoints = computed(() => graph.value?.totalPoints || 150)
  const remainingPoints = computed(() => Math.max(0, budget.value - usedPoints.value))

  const boardMetrics = computed(() => computeBoardMetrics(graph.value, allocatedNodeIds.value))
  const majorPoints = computed(() => boardMetrics.value.majorPoints)
  const corePoints = computed(() => boardMetrics.value.corePoints)
  const travelPoints = computed(() => boardMetrics.value.travelPoints)
  const travelRatio = computed(() => boardMetrics.value.travelRatio)
  const usedWormholePairs = computed(() => boardMetrics.value.usedWormholePairs)

  const statsSummary = computed(() => {
    if (!graph.value) return []
    return summarizeAtlasStats(allocatedNodeIds.value, variants.value, graph.value, lang.value)
  })

  const riskWarnings = computed(() => {
    if (!graph.value) return []
    return analyzeAtlasRisks(allocatedNodeIds.value, variants.value, graph.value, lang.value)
  })

  const encodedLink = computed(() => {
    try {
      return encodeAtlasTreeUrl({
        allocatedNodeIds: allocatedNodeIds.value,
        variants: variants.value,
        serverId: resolveDefaultServerId()
      })
    } catch {
      return { hash: '', url: '', cnUrl: '', intlUrl: '', nodeCount: 0, variantCount: 0 }
    }
  })

  const activePlan = computed(() => plans.value.find((p) => p.id === activePlanId.value) || null)

  const activeStrategy = computed(() => STRATEGY_BY_ID.get(mainStrategyId.value) || null)

  const mapSetup = computed(() => resolveAtlasMapSetup({
    strategy: activeStrategy.value,
    customMapSetup: mode.value === 'manual' ? customMapSetup.value : null,
    mode: mode.value,
    allocatedNodeIds: allocatedNodeIds.value,
    itemPrices: variantMarket.value?.itemPrices || {},
    lang: lang.value
  }))

  const overlaySnapshot = computed(() => ({
    treeVersion: ATLAS_TREE_VERSION,
    planName: activePlan.value?.name || (activeStrategy.value ? (lang.value === 'en' ? activeStrategy.value.nameEn : activeStrategy.value.name) : '异界天赋'),
    lang: lang.value,
    budget: budget.value,
    usedPoints: usedPoints.value,
    maxPoints: maxTotalPoints.value,
    allocatedNodeIds: [...allocatedNodeIds.value],
    variants: { ...variants.value },
    hash: encodedLink.value.hash
  }))

  function pushUndoSnapshot() {
    undoStack.value.push({
      mode: mode.value,
      budget: budget.value,
      mainStrategyId: mainStrategyId.value,
      secondaryModuleIds: [...secondaryModuleIds.value],
      allocatedNodeIds: [...allocatedNodeIds.value],
      excludedNodeIds: [...excludedNodeIds.value],
      variants: { ...variants.value },
      preferredVariants: { ...preferredVariants.value },
      customMapSetup: customMapSetup.value ? clonePlain(customMapSetup.value) : null,
      externalPlanSource: externalPlanSource.value
    })
    if (undoStack.value.length > MAX_UNDO_STEPS) {
      undoStack.value.shift()
    }
  }

  function persistState() {
    const storage = getSafeStorage(customStorageRef)
    if (!storage) return
    try {
      const payload = {
        schemaVersion: 1,
        treeVersion: ATLAS_TREE_VERSION,
        lang: lang.value,
        langManuallyOverridden: langManuallyOverridden.value,
        activePlanId: activePlanId.value,
        plans: plans.value
      }
      storage.setItem(ATLAS_TREE_STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // ignore storage quota errors
    }
  }

  function persistOverlayPreviewSnapshot() {
    const storage = getSafeStorage(customStorageRef)
    if (!storage) return
    try {
      storage.setItem(ATLAS_TREE_OVERLAY_PREVIEW_KEY, JSON.stringify(overlaySnapshot.value))
    } catch {
      // ignore storage errors
    }
  }

  function syncOverlayIfOpen() {
    persistOverlayPreviewSnapshot()
    if (!overlayOpen.value) return
    void electronApi.atlasTreeOverlay.update(clonePlain(overlaySnapshot.value)).catch(() => {})
  }

  function syncActivePlanRecord() {
    if (!activePlanId.value) return
    const idx = plans.value.findIndex((p) => p.id === activePlanId.value)
    if (idx === -1) return
    const prev = plans.value[idx]
    plans.value[idx] = {
      ...prev,
      treeVersion: ATLAS_TREE_VERSION,
      hash: encodedLink.value.hash,
      mode: mode.value,
      budget: budget.value,
      mainStrategyId: mainStrategyId.value,
      secondaryModuleIds: [...secondaryModuleIds.value],
      preferredVariants: { ...preferredVariants.value },
      allocatedNodeIds: [...allocatedNodeIds.value],
      excludedNodeIds: [...excludedNodeIds.value],
      variants: { ...variants.value },
      customMapSetup: customMapSetup.value ? clonePlain(customMapSetup.value) : null,
      sourceLabel: externalPlanSource.value || '',
      updatedAt: new Date().toISOString()
    }
    persistState()
  }

  function runGuidedSolve({ preserveUndo = false } = {}) {
    if (!graph.value) return null
    if (preserveUndo) pushUndoSnapshot()
    mode.value = 'guided'
    customMapSetup.value = null
    externalPlanSource.value = ''
    const result = solveAtlasPlan(graph.value, {
      budget: budget.value,
      mainStrategyId: mainStrategyId.value,
      secondaryModuleIds: secondaryModuleIds.value,
      excludedNodeIds: excludedNodeIds.value,
      preferredVariants: preferredVariants.value,
      marketRecommendedVariants: marketRecommendedVariants.value,
      lang: lang.value
    })
    allocatedNodeIds.value = result.allocatedNodeIds
    variants.value = result.variants
    conflictNotes.value = result.conflictNotes
    activeModules.value = result.activeModules
    trimmedModules.value = result.trimmedModules
    solveMs.value = result.solveMs

    // 将互斥消解后的副模块同步回界面选择状态，避免冲突项一直挂在选中态
    const removedSet = new Set(
      result.trimmedModules
        .filter((m) => m.reason === 'mutual_exclusion')
        .map((m) => m.id)
    )
    if (removedSet.size > 0) {
      secondaryModuleIds.value = secondaryModuleIds.value.filter((id) => !removedSet.has(id))
    }

    syncActivePlanRecord()
    syncOverlayIfOpen()
    return result
  }

  function applyMarketVariantsToCurrentBoard() {
    if (!graph.value || allocatedNodeIds.value.length === 0) return false
    const marketRecs = marketRecommendedVariants.value
    if (!marketRecs || Object.keys(marketRecs).length === 0) return false

    const nextVariants = { ...variants.value }
    let changed = false
    for (const id of allocatedNodeIds.value) {
      const node = graph.value.getNode(id)
      if (!node || !node.isVariant || !node.variantEffects?.length) continue
      // 严格尊重用户手动改选或导入链接锁定的变体，绝不悄悄覆盖
      if (Object.prototype.hasOwnProperty.call(preferredVariants.value, id)) continue
      const marketEff = Number(marketRecs[id])
      if (!Number.isInteger(marketEff) || marketEff <= 0) continue
      if (!node.variantEffects.some((ef) => ef.effect === marketEff)) continue
      if (Number(nextVariants[id]) !== marketEff) {
        nextVariants[id] = marketEff
        changed = true
      }
    }

    if (changed) {
      variants.value = nextVariants
      syncActivePlanRecord()
      syncOverlayIfOpen()
    }
    return changed
  }

  function applyVariantMarketSnapshot(payload) {
    if (!payload || typeof payload !== 'object') return false
    variantMarket.value = {
      ready: Boolean(payload.ready),
      serverId: payload.serverId === 'international' ? 'international' : 'cn',
      league: String(payload.league || ''),
      provider: String(payload.provider || ''),
      updatedAt: String(payload.updatedAt || ''),
      fetchedAt: Number(payload.fetchedAt) || 0,
      fromCache: Boolean(payload.fromCache),
      refreshing: Boolean(payload.refreshing),
      pricedNodeCount: Number(payload.pricedNodeCount) || 0,
      nodes: payload.nodes && typeof payload.nodes === 'object' ? payload.nodes : {},
      itemPrices: payload.itemPrices && typeof payload.itemPrices === 'object' ? payload.itemPrices : {}
    }
    return applyMarketVariantsToCurrentBoard()
  }

  async function loadVariantMarketPrices({ force = false, fetcherOverride = null } = {}) {
    const fetcher = typeof fetcherOverride === 'function'
      ? fetcherOverride
      : electronApi.atlasTree?.getVariantMarketPrices
    if (typeof fetcher !== 'function') return variantMarket.value
    if (force) variantMarketLoading.value = true
    try {
      const data = await fetcher({ force: Boolean(force) })
      if (data && typeof data === 'object') {
        applyVariantMarketSnapshot(data)
      }
    } catch {
      // 离线或价格库不可用时静默回退静态默认推荐，绝不抛出报错
    } finally {
      if (force) variantMarketLoading.value = false
    }
    return variantMarket.value
  }

  function bindMarketListeners() {
    if (!variantMarketUnsubscribe && typeof electronApi.atlasTree?.onVariantMarketUpdated === 'function') {
      variantMarketUnsubscribe = electronApi.atlasTree.onVariantMarketUpdated((payload) => {
        applyVariantMarketSnapshot(payload)
      })
    }
    if (!accountStatusUnsubscribe && typeof electronApi.poeCnAccount?.onStatusChanged === 'function') {
      accountStatusUnsubscribe = electronApi.poeCnAccount.onStatusChanged((status) => {
        const nextLeague = String(status?.league || '').trim()
        if (nextLeague && nextLeague !== lastAccountLeague) {
          lastAccountLeague = nextLeague
          void loadVariantMarketPrices({ force: false })
        }
      })
    }
  }

  function hydratePlanIntoWorkspace(plan) {
    if (!plan || !graph.value) return
    undoStack.value = []
    mode.value = plan.mode === 'manual' ? 'manual' : 'guided'
    budget.value = Math.max(20, Math.min(150, Number(plan.budget) || DEFAULT_BUDGET))
    mainStrategyId.value = STRATEGY_BY_ID.has(plan.mainStrategyId) ? plan.mainStrategyId : DEFAULT_STRATEGY_ID
    secondaryModuleIds.value = (plan.secondaryModuleIds || []).filter((id) => SECONDARY_BY_ID.has(id))
    preferredVariants.value = { ...(plan.preferredVariants || {}) }
    excludedNodeIds.value = sanitizeNodeIdList(plan.excludedNodeIds || [], graph.value)
    customMapSetup.value = plan.customMapSetup && typeof plan.customMapSetup === 'object'
      ? clonePlain(plan.customMapSetup)
      : null
    externalPlanSource.value = String(plan.sourceLabel || '')

    if (mode.value === 'manual' && plan.hash) {
      const decoded = decodeAtlasTreeUrl(plan.hash, graph.value)
      if (decoded.ok) {
        allocatedNodeIds.value = sanitizeNodeIdList(decoded.connectedNodeIds || decoded.allocatedNodeIds, graph.value)
        const lockedManualVariants = { ...preferredVariants.value, ...decoded.variants }
        preferredVariants.value = lockedManualVariants
        variants.value = resolveVariantSelections(graph.value, allocatedNodeIds.value, {
          mainStrategyId: mainStrategyId.value,
          secondaryModuleIds: secondaryModuleIds.value,
          preferredVariants: lockedManualVariants,
          marketRecommendedVariants: marketRecommendedVariants.value
        })
        conflictNotes.value = decoded.warnings || []
        activeModules.value = []
        trimmedModules.value = []
        syncOverlayIfOpen()
        return
      }
    }

    if (mode.value === 'manual' && Array.isArray(plan.allocatedNodeIds)) {
      allocatedNodeIds.value = sanitizeNodeIdList(plan.allocatedNodeIds, graph.value)
      const lockedManualVariants = { ...preferredVariants.value, ...(plan.variants || {}) }
      preferredVariants.value = lockedManualVariants
      variants.value = resolveVariantSelections(graph.value, allocatedNodeIds.value, {
        mainStrategyId: mainStrategyId.value,
        secondaryModuleIds: secondaryModuleIds.value,
        preferredVariants: lockedManualVariants,
        marketRecommendedVariants: marketRecommendedVariants.value
      })
      conflictNotes.value = []
      activeModules.value = []
      trimmedModules.value = []
      syncOverlayIfOpen()
      return
    }

    runGuidedSolve()
  }

  function restorePersistedPlans() {
    const storage = getSafeStorage(customStorageRef)
    let restored = null
    if (storage) {
      try {
        const raw = storage.getItem(ATLAS_TREE_STORAGE_KEY)
        if (raw) restored = JSON.parse(raw)
      } catch {
        restored = null
      }
    }

    if (restored && typeof restored === 'object') {
      if (restored.langManuallyOverridden && (restored.lang === 'zh' || restored.lang === 'en')) {
        lang.value = restored.lang
        langManuallyOverridden.value = true
      } else {
        lang.value = resolveDefaultLang()
      }
      if (Array.isArray(restored.plans) && restored.plans.length > 0) {
        plans.value = restored.plans.map((p) => ({
          id: String(p.id || createPlanId()),
          name: String(p.name || '未命名方案'),
          treeVersion: String(p.treeVersion || ATLAS_TREE_VERSION),
          hash: String(p.hash || ''),
          mode: p.mode === 'manual' ? 'manual' : 'guided',
          budget: Number(p.budget) || DEFAULT_BUDGET,
          mainStrategyId: STRATEGY_BY_ID.has(p.mainStrategyId) ? p.mainStrategyId : DEFAULT_STRATEGY_ID,
          secondaryModuleIds: Array.isArray(p.secondaryModuleIds)
            ? p.secondaryModuleIds.filter((id) => SECONDARY_BY_ID.has(id))
            : [],
          preferredVariants: p.preferredVariants && typeof p.preferredVariants === 'object' ? { ...p.preferredVariants } : {},
          allocatedNodeIds: Array.isArray(p.allocatedNodeIds) ? [...p.allocatedNodeIds] : [],
          excludedNodeIds: Array.isArray(p.excludedNodeIds) ? [...p.excludedNodeIds] : [],
          variants: p.variants && typeof p.variants === 'object' ? { ...p.variants } : {},
          customMapSetup: p.customMapSetup && typeof p.customMapSetup === 'object' ? clonePlain(p.customMapSetup) : null,
          sourceLabel: String(p.sourceLabel || ''),
          updatedAt: p.updatedAt || new Date().toISOString()
        }))
        const matched = plans.value.find((p) => p.id === restored.activePlanId) || plans.value[0]
        activePlanId.value = matched.id
        hydratePlanIntoWorkspace(matched)
        return
      }
    }

    // 首次使用：创建一个默认 3.30 策略方案
    const defaultPlan = {
      id: createPlanId(),
      name: '默认方案 · 保险箱暴富',
      treeVersion: ATLAS_TREE_VERSION,
      hash: '',
      mode: 'guided',
      budget: DEFAULT_BUDGET,
      mainStrategyId: DEFAULT_STRATEGY_ID,
      secondaryModuleIds: [...(STRATEGY_BY_ID.get(DEFAULT_STRATEGY_ID)?.defaultSecondaryIds || [])],
      preferredVariants: {},
      allocatedNodeIds: [],
      excludedNodeIds: [],
      variants: {},
      updatedAt: new Date().toISOString()
    }
    plans.value = [defaultPlan]
    activePlanId.value = defaultPlan.id
    hydratePlanIntoWorkspace(defaultPlan)
  }

  async function ensureLoaded({
    graphOverride = null,
    storageOverride = null,
    marketFetcherOverride = null,
    skipAutoMarketLoad = false
  } = {}) {
    if (storageOverride) customStorageRef = storageOverride
    if (loaded.value && graph.value) {
      if (!skipAutoMarketLoad) {
        void loadVariantMarketPrices({ force: false, fetcherOverride: marketFetcherOverride })
      }
      return graph.value
    }
    loading.value = true
    loadError.value = ''
    try {
      graph.value = graphOverride || await loadAtlasGraphAsync()
      restorePersistedPlans()
      loaded.value = true
      bindOverlayListeners()
      bindMarketListeners()
      if (!skipAutoMarketLoad) {
        void loadVariantMarketPrices({ force: false, fetcherOverride: marketFetcherOverride })
      }
      return graph.value
    } catch (err) {
      loadError.value = err?.message || '加载 3.30 异界天赋数据失败'
      throw err
    } finally {
      loading.value = false
    }
  }

  function setBudget(points) {
    const next = Math.max(20, Math.min(maxTotalPoints.value, Math.round(Number(points) || DEFAULT_BUDGET)))
    if (next === budget.value && mode.value === 'guided') return
    if (next !== budget.value) {
      pushUndoSnapshot()
    }
    budget.value = next
    if (mode.value === 'guided') {
      runGuidedSolve({ preserveUndo: false })
    } else {
      syncActivePlanRecord()
      syncOverlayIfOpen()
    }
  }

  function selectMainStrategy(strategyId, { applyDefaultSecondaries = true } = {}) {
    if (!STRATEGY_BY_ID.has(strategyId)) return
    pushUndoSnapshot()
    const strategy = STRATEGY_BY_ID.get(strategyId)
    mainStrategyId.value = strategyId
    if (applyDefaultSecondaries && Array.isArray(strategy.defaultSecondaryIds)) {
      secondaryModuleIds.value = [...strategy.defaultSecondaryIds]
    }
    runGuidedSolve({ preserveUndo: false })
  }

  function toggleSecondaryModule(moduleId) {
    if (!SECONDARY_BY_ID.has(moduleId)) return
    pushUndoSnapshot()
    const exists = secondaryModuleIds.value.includes(moduleId)
    if (exists) {
      secondaryModuleIds.value = secondaryModuleIds.value.filter((id) => id !== moduleId)
    } else {
      // 新点选的副模块置前，确保互斥消解时优先保留用户最新点选的势力/模块
      secondaryModuleIds.value = [moduleId, ...secondaryModuleIds.value]
    }
    runGuidedSolve({ preserveUndo: false })
  }

  function switchToManualMode() {
    mode.value = 'manual'
    syncActivePlanRecord()
  }

  function reapplyGuidedStrategy() {
    pushUndoSnapshot()
    runGuidedSolve({ preserveUndo: false })
  }

  function toggleNode(nodeId) {
    if (!graph.value) return { changed: false, action: 'unloaded' }
    const id = String(nodeId)
    const wasExcluded = excludedSet.value.has(id)
    const nextExcluded = wasExcluded
      ? excludedNodeIds.value.filter((exId) => exId !== id)
      : excludedNodeIds.value
    const result = toggleAtlasNode(graph.value, allocatedSet.value, id, {
      maxPoints: maxTotalPoints.value,
      excludedNodeIds: nextExcluded
    })
    if (!result.changed) return result

    pushUndoSnapshot()
    mode.value = 'manual'
    if (wasExcluded) {
      excludedNodeIds.value = nextExcluded
    }
    allocatedNodeIds.value = result.allocated
    variants.value = resolveVariantSelections(graph.value, result.allocated, {
      mainStrategyId: mainStrategyId.value,
      secondaryModuleIds: secondaryModuleIds.value,
      preferredVariants: { ...preferredVariants.value, ...variants.value },
      marketRecommendedVariants: marketRecommendedVariants.value
    })
    conflictNotes.value = []
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return result
  }

  function toggleExcludeNode(nodeId) {
    if (!graph.value) return { changed: false, action: 'unloaded' }
    const id = String(nodeId)
    if (id === graph.value.startNodeId || !graph.value.allocatableSet.has(id)) {
      return { changed: false, action: 'noop' }
    }

    if (excludedSet.value.has(id)) {
      pushUndoSnapshot()
      excludedNodeIds.value = excludedNodeIds.value.filter((exId) => exId !== id)
      syncActivePlanRecord()
      syncOverlayIfOpen()
      return { changed: true, action: 'unexclude', nodeId: id }
    }

    pushUndoSnapshot()
    excludedNodeIds.value = sanitizeNodeIdList([...excludedNodeIds.value, id], graph.value)

    let removed = []
    if (allocatedSet.value.has(id)) {
      const removeRes = toggleAtlasNode(graph.value, allocatedSet.value, id, {
        maxPoints: maxTotalPoints.value
      })
      if (removeRes.changed) {
        mode.value = 'manual'
        allocatedNodeIds.value = removeRes.allocated
        removed = removeRes.removed
        variants.value = resolveVariantSelections(graph.value, removeRes.allocated, {
          mainStrategyId: mainStrategyId.value,
          secondaryModuleIds: secondaryModuleIds.value,
          preferredVariants: { ...preferredVariants.value, ...variants.value },
          marketRecommendedVariants: marketRecommendedVariants.value
        })
        conflictNotes.value = []
      }
    }

    syncActivePlanRecord()
    syncOverlayIfOpen()
    return { changed: true, action: 'exclude', nodeId: id, removed }
  }

  function clearExcludedNodes() {
    if (excludedNodeIds.value.length === 0) return false
    pushUndoSnapshot()
    excludedNodeIds.value = []
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return true
  }

  function setVariantEffect(nodeId, effectId) {
    if (!graph.value) return false
    const id = String(nodeId)
    const eff = Number(effectId)
    const node = graph.value.getNode(id)
    if (!node || !node.isVariant) return false
    if (!node.variantEffects.some((ef) => ef.effect === eff)) return false

    if (!allocatedSet.value.has(id)) {
      const wasExcluded = excludedSet.value.has(id)
      const nextExcluded = wasExcluded
        ? excludedNodeIds.value.filter((exId) => exId !== id)
        : excludedNodeIds.value
      const addRes = toggleAtlasNode(graph.value, allocatedSet.value, id, {
        maxPoints: maxTotalPoints.value,
        excludedNodeIds: nextExcluded
      })
      if (!addRes.changed) return false

      pushUndoSnapshot()
      mode.value = 'manual'
      if (wasExcluded) excludedNodeIds.value = nextExcluded
      allocatedNodeIds.value = addRes.allocated
      preferredVariants.value = { ...preferredVariants.value, [id]: eff }
      variants.value = resolveVariantSelections(graph.value, addRes.allocated, {
        mainStrategyId: mainStrategyId.value,
        secondaryModuleIds: secondaryModuleIds.value,
        preferredVariants: { ...preferredVariants.value, ...variants.value, [id]: eff },
        marketRecommendedVariants: marketRecommendedVariants.value
      })
      conflictNotes.value = []
      syncActivePlanRecord()
      syncOverlayIfOpen()
      return true
    }

    pushUndoSnapshot()
    preferredVariants.value = { ...preferredVariants.value, [id]: eff }
    variants.value = { ...variants.value, [id]: eff }
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return true
  }

  /**
   * 解除某变体大点的手动改选锁定，并立即按当前服实时行情推荐项（最高价 / 屏蔽最低价）选中。
   * 若该节点尚未点亮，则同步按最短路径点亮并应用行情推荐项。
   */
  function applyMarketRecommendedVariant(nodeId) {
    if (!graph.value) return false
    const id = String(nodeId)
    const node = graph.value.getNode(id)
    if (!node || !node.isVariant) return false
    const recEff = Number(marketRecommendedVariants.value?.[id])
    if (!Number.isInteger(recEff) || recEff <= 0) return false
    if (!node.variantEffects.some((ef) => ef.effect === recEff)) return false

    if (!allocatedSet.value.has(id)) {
      const wasExcluded = excludedSet.value.has(id)
      const nextExcluded = wasExcluded
        ? excludedNodeIds.value.filter((exId) => exId !== id)
        : excludedNodeIds.value
      const addRes = toggleAtlasNode(graph.value, allocatedSet.value, id, {
        maxPoints: maxTotalPoints.value,
        excludedNodeIds: nextExcluded
      })
      if (!addRes.changed) return false

      pushUndoSnapshot()
      mode.value = 'manual'
      if (wasExcluded) excludedNodeIds.value = nextExcluded
      allocatedNodeIds.value = addRes.allocated
      const nextPreferred = { ...preferredVariants.value }
      delete nextPreferred[id]
      preferredVariants.value = nextPreferred
      const resolved = resolveVariantSelections(graph.value, addRes.allocated, {
        mainStrategyId: mainStrategyId.value,
        secondaryModuleIds: secondaryModuleIds.value,
        preferredVariants: { ...nextPreferred, ...variants.value },
        marketRecommendedVariants: marketRecommendedVariants.value
      })
      resolved[id] = recEff
      variants.value = resolved
      conflictNotes.value = []
      syncActivePlanRecord()
      syncOverlayIfOpen()
      return true
    }

    pushUndoSnapshot()
    if (Object.prototype.hasOwnProperty.call(preferredVariants.value, id)) {
      const nextPreferred = { ...preferredVariants.value }
      delete nextPreferred[id]
      preferredVariants.value = nextPreferred
    }
    variants.value = { ...variants.value, [id]: recEff }
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return true
  }

  function undo() {
    if (undoStack.value.length === 0) return false
    const prev = undoStack.value.pop()
    mode.value = prev.mode
    budget.value = prev.budget
    mainStrategyId.value = prev.mainStrategyId
    secondaryModuleIds.value = [...prev.secondaryModuleIds]
    allocatedNodeIds.value = [...prev.allocatedNodeIds]
    excludedNodeIds.value = Array.isArray(prev.excludedNodeIds) ? [...prev.excludedNodeIds] : []
    variants.value = { ...prev.variants }
    preferredVariants.value = { ...prev.preferredVariants }
    customMapSetup.value = prev.customMapSetup ? clonePlain(prev.customMapSetup) : null
    externalPlanSource.value = String(prev.externalPlanSource || '')
    conflictNotes.value = []
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return true
  }

  function clearBoard() {
    if (!graph.value) return
    if (allocatedNodeIds.value.length === 0) return
    pushUndoSnapshot()
    mode.value = 'manual'
    allocatedNodeIds.value = []
    variants.value = {}
    customMapSetup.value = null
    externalPlanSource.value = ''
    conflictNotes.value = []
    activeModules.value = []
    trimmedModules.value = []
    syncActivePlanRecord()
    syncOverlayIfOpen()
  }

  function importOfficialUrl(rawInput) {
    if (!graph.value) {
      return { ok: false, error: '天赋数据尚未加载完成', warnings: [] }
    }
    const decoded = decodeAtlasTreeUrl(rawInput, graph.value)
    if (!decoded.ok) return decoded

    pushUndoSnapshot()
    mode.value = 'manual'
    const nextIds = sanitizeNodeIdList(decoded.connectedNodeIds || decoded.allocatedNodeIds, graph.value)
    const nextIdSet = new Set(nextIds)
    allocatedNodeIds.value = nextIds
    if (excludedNodeIds.value.length > 0) {
      excludedNodeIds.value = excludedNodeIds.value.filter((id) => !nextIdSet.has(id))
    }
    const resolvedVariants = resolveVariantSelections(graph.value, nextIds, {
      preferredVariants: decoded.variants
    })
    variants.value = resolvedVariants
    preferredVariants.value = { ...preferredVariants.value, ...resolvedVariants }
    if (nextIds.length > budget.value && nextIds.length <= maxTotalPoints.value) {
      budget.value = nextIds.length
    }
    conflictNotes.value = decoded.warnings || []
    activeModules.value = []
    trimmedModules.value = []
    syncActivePlanRecord()
    syncOverlayIfOpen()
    return decoded
  }

  /**
   * 载入外部规划方案（如「挑战」波次推荐的联合异界天赋盘与丝线配套）。
   * 保留原有已保存方案与撤销栈，支持用户载入后继续右键排除、微调或一键打开悬浮参考窗。
   */
  function applyExternalPlan({
    name = '',
    allocatedNodeIds: nextNodeIds = [],
    variants: nextVariants = {},
    budget: nextBudget = null,
    customMapSetup: nextCustomMapSetup = null,
    sourceLabel = ''
  } = {}) {
    if (!graph.value) {
      return { ok: false, error: '天赋数据尚未加载完成' }
    }
    const cleanIds = sanitizeNodeIdList(nextNodeIds, graph.value)
    const cleanIdSet = new Set(cleanIds)
    const resolvedBudget = Math.max(
      20,
      Math.min(
        maxTotalPoints.value,
        Math.round(Number(nextBudget) || Math.max(cleanIds.length, DEFAULT_BUDGET))
      )
    )
    const resolvedVariants = resolveVariantSelections(graph.value, cleanIds, {
      preferredVariants: nextVariants && typeof nextVariants === 'object' ? nextVariants : {}
    })

    pushUndoSnapshot()
    mode.value = 'manual'
    budget.value = resolvedBudget
    allocatedNodeIds.value = cleanIds
    excludedNodeIds.value = excludedNodeIds.value.filter((id) => !cleanIdSet.has(id))
    variants.value = resolvedVariants
    preferredVariants.value = { ...resolvedVariants }
    customMapSetup.value = nextCustomMapSetup && typeof nextCustomMapSetup === 'object'
      ? clonePlain(nextCustomMapSetup)
      : null
    externalPlanSource.value = String(sourceLabel || '').trim()
    conflictNotes.value = []
    activeModules.value = []
    trimmedModules.value = []

    const planName = String(name || '').trim() || externalPlanSource.value || '挑战跟跑方案'
    const sourcePrefix = externalPlanSource.value ? externalPlanSource.value.split(' · ')[0] : ''
    const existing = plans.value.find((p) => {
      if (sourcePrefix && typeof p.sourceLabel === 'string' && p.sourceLabel) {
        return p.sourceLabel.split(' · ')[0] === sourcePrefix
      }
      return p.name === planName
    })
    if (existing) {
      existing.name = planName
      existing.sourceLabel = externalPlanSource.value
      activePlanId.value = existing.id
      syncActivePlanRecord()
    } else {
      const plan = {
        id: createPlanId(),
        name: planName,
        treeVersion: ATLAS_TREE_VERSION,
        hash: encodedLink.value.hash,
        mode: 'manual',
        budget: budget.value,
        mainStrategyId: mainStrategyId.value,
        secondaryModuleIds: [...secondaryModuleIds.value],
        preferredVariants: { ...preferredVariants.value },
        allocatedNodeIds: [...allocatedNodeIds.value],
        excludedNodeIds: [...excludedNodeIds.value],
        variants: { ...variants.value },
        customMapSetup: customMapSetup.value ? clonePlain(customMapSetup.value) : null,
        sourceLabel: externalPlanSource.value,
        updatedAt: new Date().toISOString()
      }
      plans.value = [plan, ...plans.value]
      activePlanId.value = plan.id
      persistState()
    }

    syncOverlayIfOpen()
    return {
      ok: true,
      planId: activePlanId.value,
      usedPoints: cleanIds.length,
      budget: budget.value,
      hash: encodedLink.value.hash
    }
  }

  function setLang(nextLang) {
    const normalized = nextLang === 'en' ? 'en' : 'zh'
    lang.value = normalized
    langManuallyOverridden.value = true
    persistState()
    syncOverlayIfOpen()
  }

  function createPlan(name = '') {
    const strategy = activeStrategy.value
    const fallbackName = strategy
      ? `${strategy.name} (${budget.value}点)`
      : `自定义方案 ${plans.value.length + 1}`
    const planName = String(name || '').trim() || fallbackName
    const plan = {
      id: createPlanId(),
      name: planName,
      treeVersion: ATLAS_TREE_VERSION,
      hash: encodedLink.value.hash,
      mode: mode.value,
      budget: budget.value,
      mainStrategyId: mainStrategyId.value,
      secondaryModuleIds: [...secondaryModuleIds.value],
      preferredVariants: { ...preferredVariants.value },
      allocatedNodeIds: [...allocatedNodeIds.value],
      excludedNodeIds: [...excludedNodeIds.value],
      variants: { ...variants.value },
      customMapSetup: customMapSetup.value ? clonePlain(customMapSetup.value) : null,
      sourceLabel: externalPlanSource.value || '',
      updatedAt: new Date().toISOString()
    }
    plans.value = [plan, ...plans.value]
    activePlanId.value = plan.id
    persistState()
    syncOverlayIfOpen()
    return plan
  }

  function saveCurrentPlan() {
    if (!activePlanId.value) {
      return createPlan()
    }
    syncActivePlanRecord()
    return activePlan.value
  }

  function selectPlan(planId) {
    const found = plans.value.find((p) => p.id === planId)
    if (!found) return false
    activePlanId.value = found.id
    hydratePlanIntoWorkspace(found)
    persistState()
    return true
  }

  function renamePlan(planId, nextName) {
    const trimmed = String(nextName || '').trim()
    if (!trimmed) return false
    const found = plans.value.find((p) => p.id === planId)
    if (!found) return false
    found.name = trimmed
    found.updatedAt = new Date().toISOString()
    persistState()
    syncOverlayIfOpen()
    return true
  }

  function deletePlan(planId) {
    if (plans.value.length <= 1) return false
    const idx = plans.value.findIndex((p) => p.id === planId)
    if (idx === -1) return false
    plans.value.splice(idx, 1)
    if (activePlanId.value === planId) {
      const next = plans.value[0]
      activePlanId.value = next.id
      hydratePlanIntoWorkspace(next)
    }
    persistState()
    return true
  }

  function applyOverlayStatus(status) {
    if (!status || typeof status !== 'object') return
    if ('open' in status) overlayOpen.value = Boolean(status.open)
    if (Number.isFinite(Number(status.opacity))) overlayOpacity.value = Number(status.opacity)
    if ('clickThrough' in status) overlayClickThrough.value = Boolean(status.clickThrough)
  }

  function bindOverlayListeners() {
    if (overlayStatusUnsubscribe) return
    overlayStatusUnsubscribe = electronApi.atlasTreeOverlay.onStatus((status) => {
      applyOverlayStatus(status)
    })
    void electronApi.atlasTreeOverlay.getState().then((state) => {
      applyOverlayStatus(state)
    }).catch(() => {})
  }

  async function openOverlay() {
    persistOverlayPreviewSnapshot()
    const res = await electronApi.atlasTreeOverlay.open(clonePlain(overlaySnapshot.value), {
      opacity: overlayOpacity.value,
      clickThrough: overlayClickThrough.value
    })
    applyOverlayStatus({ open: true, ...res })
    return res
  }

  async function closeOverlay() {
    const res = await electronApi.atlasTreeOverlay.close()
    applyOverlayStatus({ open: false, clickThrough: false, ...res })
    return res
  }

  async function toggleOverlay() {
    return overlayOpen.value ? closeOverlay() : openOverlay()
  }

  async function setOverlayOpacity(opacity) {
    const next = Math.max(40, Math.min(100, Math.round(Number(opacity) || 92)))
    overlayOpacity.value = next
    const res = await electronApi.atlasTreeOverlay.setOpacity(next)
    applyOverlayStatus(res)
    return res
  }

  async function setOverlayClickThrough(enabled) {
    const next = Boolean(enabled)
    overlayClickThrough.value = next
    const res = await electronApi.atlasTreeOverlay.setClickThrough(next)
    applyOverlayStatus(res)
    return res
  }

  return {
    graph,
    loading,
    loaded,
    loadError,
    lang,
    mode,
    budget,
    mainStrategyId,
    secondaryModuleIds,
    preferredVariants,
    allocatedNodeIds,
    allocatedSet,
    excludedNodeIds,
    excludedSet,
    variants,
    customMapSetup,
    externalPlanSource,
    undoStack,
    conflictNotes,
    activeModules,
    trimmedModules,
    solveMs,
    plans,
    activePlanId,
    activePlan,
    activeStrategy,
    mapSetup,
    usedPoints,
    maxTotalPoints,
    remainingPoints,
    majorPoints,
    corePoints,
    travelPoints,
    travelRatio,
    usedWormholePairs,
    statsSummary,
    riskWarnings,
    encodedLink,
    overlaySnapshot,
    overlayOpen,
    overlayOpacity,
    overlayClickThrough,
    variantMarket,
    variantMarketLoading,
    marketRecommendedVariants,
    mainStrategies: MAIN_STRATEGIES,
    secondaryModules: SECONDARY_MODULES,
    ensureLoaded,
    loadVariantMarketPrices,
    applyVariantMarketSnapshot,
    setBudget,
    selectMainStrategy,
    toggleSecondaryModule,
    switchToManualMode,
    reapplyGuidedStrategy,
    toggleNode,
    toggleExcludeNode,
    clearExcludedNodes,
    setVariantEffect,
    applyMarketRecommendedVariant,
    undo,
    clearBoard,
    importOfficialUrl,
    applyExternalPlan,
    setLang,
    createPlan,
    saveCurrentPlan,
    selectPlan,
    renamePlan,
    deletePlan,
    openOverlay,
    closeOverlay,
    toggleOverlay,
    setOverlayOpacity,
    setOverlayClickThrough,
    syncOverlayIfOpen,
    bindOverlayListeners
  }
})
