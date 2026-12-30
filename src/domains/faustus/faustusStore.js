import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '@/api/electron.js'
import { usePoeAccountStore } from '@/stores/poeAccount.js'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection.js'
import { useFeatureModulesStore } from '@/stores/featureModules.js'
import { useBagStore } from '@/stores/bag.js'
import { useSettingsStore } from '@/domains/settings/settingsStore.js'
import { currentServer } from '@/utils/serverContext.js'
import { createFaustusConfigRepository, createFaustusRunSnapshot } from '../../../shared/faustusConfig.js'
import {
  createFaustusOverlaySettingsRepository,
  normalizeFaustusOverlaySettings,
  validateFaustusOverlayDetection
} from '../../../shared/faustusOverlayConfig.js'
import {
  FAUSTUS_CURRENCY,
  createFaustusWithdrawRule,
  getFaustusWithdrawOverlapHint,
  normalizeFaustusConfig,
  validateFaustusConfig
} from '../../../shared/faustusPricing.js'
import {
  FAUSTUS_BATCH_ITEM_STATUS,
  createFaustusBatchListingConfigRepository,
  isHighValueWarningItem,
  isHighVarianceIdentifiedUnique,
  normalizeFaustusBatchListingConfig,
  recalculateBatchListingItems
} from '../../../shared/faustusBatchListing.js'

function unwrap(response, fallback = '浮士德操作失败') {
  if (response?.success) return response.data
  throw Object.assign(new Error(response?.error?.message || fallback), { code: response?.error?.code || 'FAUSTUS_ERROR' })
}

function bandId() {
  return globalThis.crypto?.randomUUID?.() || `band-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function newBand() {
  return {
    id: bandId(),
    start: '',
    rangeCurrency: FAUSTUS_CURRENCY.chaos,
    retainPercent: '90',
    outputCurrency: FAUSTUS_CURRENCY.chaos
  }
}

export const useFaustusStore = defineStore('faustus', () => {
  const repository = createFaustusConfigRepository()
  const overlayRepository = createFaustusOverlaySettingsRepository()
  const batchListingRepository = createFaustusBatchListingConfigRepository()

  const activeTab = ref('reprice')
  const config = ref(repository.load())
  const overlaySettings = ref(overlayRepository.load())
  const state = ref({ status: 'idle', reasonCode: '', processed: 0, total: 0 })
  const logs = ref([])
  const busy = ref(false)
  const isInternational = computed(() => currentServer.id === 'international')
  const dcRate = ref({
    loading: false,
    league: '',
    leagues: [],
    latestValue: null,
    rawValue: null,
    updatedAt: '',
    source: 'poe.ninja',
    error: ''
  })

  // 批量上架状态
  const batchListingConfig = ref(batchListingRepository.load())
  const batchListingItems = ref([])
  const batchListingMeta = ref({
    scanId: '',
    scannedAt: '',
    chaosPerDivine: 0,
    league: '',
    inventory: null,
    summary: null,
    issues: []
  })
  const batchListingState = ref({
    status: 'idle',
    phase: '',
    reasonCode: '',
    errorMessage: '',
    processed: 0,
    total: 0,
    listedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    remainingIds: []
  })
  const batchListingBusy = ref(false)
  const batchScanProgress = ref({ scanned: 0, total: 60 })

  let dcRateRequestId = 0
  let viewUnsubscribe = null
  let featureUnsubscribe = null
  let onOpenBatchPreview = null

  const validation = computed(() => validateFaustusConfig(config.value))
  const withdrawOverlapHint = computed(() => getFaustusWithdrawOverlapHint(config.value))
  const running = computed(() => ['preparing', 'running', 'stopping'].includes(state.value.status))
  const batchListingRunning = computed(() => ['scanning', 'preparing', 'listing'].includes(batchListingState.value.status))
  const anyTaskRunning = computed(() => running.value || batchListingRunning.value)
  const hasPendingAutoDcRate = computed(() => {
    const latest = dcRate.value.latestValue
    if (!latest) return false
    return config.value.chaosPerDivineSource === 'manual'
      && String(config.value.chaosPerDivine || '').trim() !== String(latest)
  })

  const effectiveChaosPerDivine = computed(() => {
    const configured = Number(config.value.chaosPerDivine)
    if (Number.isFinite(configured) && configured > 0) return configured
    const fetched = Number(dcRate.value.latestValue)
    if (Number.isFinite(fetched) && fetched > 0) return fetched
    const fromScan = Number(batchListingMeta.value.chaosPerDivine)
    return Number.isFinite(fromScan) && fromScan > 0 ? fromScan : 0
  })

  const batchListingSelectedItems = computed(() => (
    batchListingItems.value.filter(item => (
      item
      && item.selected
      && item.status !== FAUSTUS_BATCH_ITEM_STATUS.LISTED
      && Number.isSafeInteger(Number(item.price))
      && Number(item.price) >= 1
      && (item.currency === FAUSTUS_CURRENCY.chaos || item.currency === FAUSTUS_CURRENCY.divine)
    ))
  ))

  const batchListingStats = computed(() => {
    const items = batchListingItems.value
    let selected = 0
    let pending = 0
    let listed = 0
    let remaining = 0
    let highValue = 0
    for (const item of items) {
      if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) listed += 1
      else if (item.status === FAUSTUS_BATCH_ITEM_STATUS.REMAINING) remaining += 1
      if (item.pricingStatus === 'pending' && !(Number.isSafeInteger(Number(item.price)) && Number(item.price) >= 1)) {
        pending += 1
      }
      if (item.isHighValueWarning) highValue += 1
      if (
        item.selected
        && item.status !== FAUSTUS_BATCH_ITEM_STATUS.LISTED
        && Number.isSafeInteger(Number(item.price))
        && Number(item.price) >= 1
      ) {
        selected += 1
      }
    }
    return {
      total: items.length,
      selected,
      pending,
      listed,
      remaining,
      highValue
    }
  })

  function setActiveTab(tab) {
    activeTab.value = tab === 'batch-list' ? 'batch-list' : 'reprice'
  }

  function readInterfaceDetectionSnapshot() {
    try {
      const interfaceStore = useInterfaceDetectionStore()
      return {
        templates: JSON.parse(JSON.stringify(interfaceStore.templates || {})),
        matchThreshold: interfaceStore.matchThreshold
      }
    } catch {
      return { templates: {}, matchThreshold: 0.8 }
    }
  }

  function readInventorySnapshot() {
    let inventory = null
    let excludedSlots = []
    try {
      const settingsStore = useSettingsStore()
      if (settingsStore?.inventory) {
        inventory = JSON.parse(JSON.stringify(settingsStore.inventory))
      }
    } catch { /* ignore in isolated test */ }
    try {
      const bagStore = useBagStore()
      if (Array.isArray(bagStore?.inventoryLayout?.excludedSlots)) {
        excludedSlots = JSON.parse(JSON.stringify(bagStore.inventoryLayout.excludedSlots))
      }
    } catch { /* ignore in isolated test */ }
    return { inventory, excludedSlots }
  }

  function isFaustusFeatureEnabled() {
    try {
      return useFeatureModulesStore().isEnabled('faustus')
    } catch {
      return true
    }
  }

  function persistOverlay(value = overlaySettings.value) {
    overlaySettings.value = overlayRepository.save(value)
  }

  function buildRuntimePayload(overrides = {}) {
    const { templates, matchThreshold } = readInterfaceDetectionSnapshot()
    const { inventory, excludedSlots } = readInventorySnapshot()
    const mergedOverlay = normalizeFaustusOverlaySettings({
      ...overlaySettings.value,
      ...(overrides || {})
    })
    return {
      ...mergedOverlay,
      enabled: isFaustusFeatureEnabled() && Boolean(mergedOverlay.enabled),
      templates,
      matchThreshold,
      config: JSON.parse(JSON.stringify(config.value)),
      inventory,
      excludedSlots,
      batchListingConfig: JSON.parse(JSON.stringify(batchListingConfig.value)),
      ...(overrides && Object.hasOwn(overrides, 'templates') ? { templates: overrides.templates } : {}),
      ...(overrides && Object.hasOwn(overrides, 'matchThreshold') ? { matchThreshold: overrides.matchThreshold } : {}),
      ...(overrides && Object.hasOwn(overrides, 'config') ? { config: overrides.config } : {}),
      ...(overrides && Object.hasOwn(overrides, 'inventory') ? { inventory: overrides.inventory } : {}),
      ...(overrides && Object.hasOwn(overrides, 'excludedSlots') ? { excludedSlots: overrides.excludedSlots } : {}),
      ...(overrides && Object.hasOwn(overrides, 'batchListingConfig') ? { batchListingConfig: overrides.batchListingConfig } : {})
    }
  }

  function checkOverlayDetection(overrides = {}) {
    const { templates } = readInterfaceDetectionSnapshot()
    return validateFaustusOverlayDetection({
      overlaySettings: { ...overlaySettings.value, ...(overrides || {}) },
      templates
    })
  }

  async function syncRuntime(overrides = {}) {
    if (typeof electronApi.faustus.updateRuntime !== 'function') return state.value
    const requested = buildRuntimePayload(overrides)
    const result = unwrap(await electronApi.faustus.updateRuntime(requested), '同步浮士德浮窗运行态失败')
    if (result && typeof result === 'object') {
      state.value = { ...state.value, ...result }
    }
    return state.value
  }

  async function setOverlayEnabled(value) {
    const enabled = Boolean(value)
    if (enabled) {
      const check = checkOverlayDetection({ enabled: true })
      if (!check.ready) {
        throw Object.assign(new Error(check.reason), {
          failureCode: check.failureCode,
          configurationIssueId: check.configurationIssueId
        })
      }
    }
    await syncRuntime({ enabled })
    persistOverlay({ ...overlaySettings.value, enabled })
  }

  async function setOverlayDetectionMode(mode) {
    if (running.value) {
      throw Object.assign(new Error('浮士德批量改价正在运行，请先停止任务后再切换界面识别方式'), {
        code: 'FAUSTUS_RUNNING'
      })
    }
    const nextMode = mode === 'custom' ? 'custom' : 'default'
    const wasEnabled = Boolean(overlaySettings.value.enabled)
    const check = checkOverlayDetection({ detectionMode: nextMode })
    if (wasEnabled && !check.ready) {
      persistOverlay({ ...overlaySettings.value, enabled: false, detectionMode: nextMode })
      await syncRuntime({ enabled: false, detectionMode: nextMode })
      return { disabledForConfiguration: true, reason: check.reason }
    }
    persistOverlay({ ...overlaySettings.value, detectionMode: nextMode })
    if (overlaySettings.value.enabled) {
      await syncRuntime()
    }
    return { disabledForConfiguration: false, reason: '' }
  }

  async function resetOverlayPosition() {
    unwrap(await electronApi.faustus.resetOverlayPosition(), '重置浮士德浮窗位置失败')
  }

  async function initializeRuntime({ preserveEnabledOnFailure = false, restoreEnabled = true } = {}) {
    if (!restoreEnabled) {
      overlaySettings.value = normalizeFaustusOverlaySettings({ ...overlaySettings.value, enabled: false })
    }
    try {
      await syncRuntime()
      return { success: true }
    } catch (error) {
      if (!preserveEnabledOnFailure) {
        persistOverlay({ ...overlaySettings.value, enabled: false })
        try {
          await syncRuntime({ enabled: false })
        } catch {}
      }
      return { success: false, error: error?.message || String(error) }
    }
  }

  function persist(value = config.value, options = {}) {
    config.value = repository.save(value, options)
    if (overlaySettings.value.enabled) {
      void syncRuntime().catch(() => {})
    }
  }

  function updateConfig(patch, { sortBands = true } = {}) {
    persist(normalizeFaustusConfig({ ...config.value, ...patch }, { sortBands }), { sortBands })
  }

  function updateManualChaosPerDivine(value = config.value.chaosPerDivine) {
    const trimmed = String(value ?? '').trim()
    updateConfig({
      chaosPerDivine: trimmed,
      chaosPerDivineSource: trimmed ? 'manual' : 'auto'
    }, { sortBands: true })
  }

  function updateAutoWithdraw(patch) {
    updateConfig({
      autoWithdraw: { ...config.value.autoWithdraw, ...patch }
    }, { sortBands: false })
  }

  function setAutoWithdrawEnabled(enabled) {
    const nextEnabled = Boolean(enabled)
    const currentRules = Array.isArray(config.value.autoWithdraw?.rules) ? config.value.autoWithdraw.rules : []
    const rules = nextEnabled && currentRules.length === 0
      ? [createFaustusWithdrawRule()]
      : currentRules
    updateAutoWithdraw({ enabled: nextEnabled, rules })
  }

  function addWithdrawRule(overrides = {}) {
    const currentRules = Array.isArray(config.value.autoWithdraw?.rules) ? config.value.autoWithdraw.rules : []
    updateAutoWithdraw({ rules: [...currentRules, createFaustusWithdrawRule(overrides)] })
  }

  function updateWithdrawRule(index, patch) {
    const currentRules = Array.isArray(config.value.autoWithdraw?.rules) ? config.value.autoWithdraw.rules : []
    const rules = currentRules.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item))
    updateAutoWithdraw({ rules })
  }

  function removeWithdrawRule(index) {
    const currentRules = Array.isArray(config.value.autoWithdraw?.rules) ? config.value.autoWithdraw.rules : []
    updateAutoWithdraw({ rules: currentRules.filter((_item, itemIndex) => itemIndex !== index) })
  }

  function updateMaxPrice(patch) {
    updateConfig({
      maxPrice: { ...config.value.maxPrice, ...patch }
    }, { sortBands: false })
  }

  function resolvePreferredLeague(explicitLeague = '') {
    const direct = String(explicitLeague || '').trim()
    if (direct) return direct
    if (isInternational.value) {
      const saved = String(config.value.dcRateLeague || '').trim()
      if (saved) return saved
    }
    try {
      const accountStore = usePoeAccountStore()
      const accountLeague = String(accountStore.settings?.league || '').trim()
      if (accountLeague) return accountLeague
    } catch { /* account store may be unavailable in isolated tests */ }
    return ''
  }

  async function syncInternationalDcRate({ league = '', force = false } = {}) {
    const requestId = ++dcRateRequestId
    dcRate.value = { ...dcRate.value, loading: true, error: '' }
    try {
      const targetLeague = resolvePreferredLeague(league)
      const data = unwrap(
        await electronApi.faustus.fetchDcRate({ league: targetLeague, force: Boolean(force) }),
        isInternational.value ? '获取国际服神圣石比例失败' : '获取国服神圣石比例失败'
      )
      if (requestId !== dcRateRequestId) return data
      const rounded = Math.max(1, Math.round(Number(data.chaosPerDivine)))
      dcRate.value = {
        loading: false,
        league: String(data.league || targetLeague),
        leagues: Array.isArray(data.leagues) ? data.leagues : [],
        latestValue: rounded,
        rawValue: Number(data.rawChaosPerDivine) || rounded,
        updatedAt: String(data.updatedAt || ''),
        source: String(data.source || (isInternational.value ? 'poe.ninja' : 'cn-price-db')),
        error: ''
      }
      const currentText = String(config.value.chaosPerDivine || '').trim()
      const shouldAutoFill = !currentText || config.value.chaosPerDivineSource === 'auto'
      if (shouldAutoFill) {
        updateConfig({
          chaosPerDivine: String(rounded),
          chaosPerDivineSource: 'auto'
        }, { sortBands: true })
      }
      return data
    } catch (error) {
      if (requestId !== dcRateRequestId) return null
      dcRate.value = {
        ...dcRate.value,
        loading: false,
        error: error?.message || (isInternational.value ? '无法从 poe.ninja 获取比例，请手动填写' : '无法从国服价格库获取比例，请手动填写')
      }
      return null
    }
  }

  function applyFetchedDcRate() {
    if (!dcRate.value.latestValue) return false
    updateConfig({
      chaosPerDivine: String(dcRate.value.latestValue),
      chaosPerDivineSource: 'auto'
    }, { sortBands: true })
    return true
  }

  async function selectDcRateLeague(league) {
    if (!isInternational.value) return null
    const normalized = String(league || '').trim()
    updateConfig({ dcRateLeague: normalized }, { sortBands: false })
    return syncInternationalDcRate({ league: normalized, force: false })
  }

  function updateBand(index, patch, { sortBands = true } = {}) {
    const bands = config.value.bands.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item)
    updateConfig({ bands }, { sortBands })
  }

  function addBand() {
    updateConfig({ bands: [...config.value.bands, newBand()] }, { sortBands: false })
  }

  function removeBand(index) {
    updateConfig({ bands: config.value.bands.filter((_item, itemIndex) => itemIndex !== index) }, { sortBands: true })
  }

  async function calibrateGrid() {
    busy.value = true
    try {
      const result = unwrap(await electronApi.faustus.pickGridRegion(), '市集网格校准失败')
      if (!result?.canceled) updateConfig({ gridCalibration: result }, { sortBands: false })
      return result
    } finally { busy.value = false }
  }

  function saveAutoLocatedGrid({ estimated, scaleFactor = 1, displayId = '' } = {}) {
    if (!estimated || typeof estimated !== 'object') {
      throw Object.assign(new Error('无效的浮士德网格推算结果'), { code: 'INVALID_GRID_ESTIMATE' })
    }
    const safeScale = Number(scaleFactor) > 0 ? Number(scaleFactor) : 1
    const calibration = {
      left: Number(estimated.left),
      top: Number(estimated.top),
      right: Number(estimated.right),
      bottom: Number(estimated.bottom),
      displayId: String(displayId || 'auto'),
      scaleFactor: safeScale,
      capturedAt: new Date().toISOString(),
      ...(estimated.relative ? { relative: estimated.relative } : {})
    }
    updateConfig({ gridCalibration: calibration }, { sortBands: false })
    return config.value.gridCalibration
  }

  async function start() {
    const snapshot = createFaustusRunSnapshot(config.value)
    if (!snapshot.gridCalibration) throw Object.assign(new Error('请先校准市集网格'), { code: 'MISSING_GRID_CALIBRATION' })
    busy.value = true
    logs.value = []
    state.value = { status: 'preparing', stage: 'preparing', reasonCode: '', processed: 0, total: 0 }
    try {
      state.value = unwrap(await electronApi.faustus.start({ config: snapshot }), '启动浮士德改价失败')
      return state.value
    } catch (error) {
      if (state.value.status === 'preparing') state.value = { ...state.value, status: 'failed', stage: '', reasonCode: 'start_failed' }
      throw error
    } finally { busy.value = false }
  }

  async function stop() {
    state.value = { ...state.value, status: 'stopping' }
    state.value = unwrap(await electronApi.faustus.stop('user'), '停止浮士德改价失败')
    return state.value
  }

  // ==================== 批量上架（12×12 商人商店） ====================
  function updateBatchListingConfig(patch = {}, { recalculate = true } = {}) {
    const merged = normalizeFaustusBatchListingConfig({
      ...batchListingConfig.value,
      ...(patch || {})
    })
    batchListingConfig.value = batchListingRepository.save(merged)
    if (recalculate && batchListingItems.value.length > 0) {
      batchListingItems.value = recalculateBatchListingItems(
        batchListingItems.value,
        batchListingConfig.value,
        { chaosPerDivine: effectiveChaosPerDivine.value, preserveManual: true }
      )
    }
    if (overlaySettings.value.enabled) {
      void syncRuntime().catch(() => {})
    }
    return batchListingConfig.value
  }

  function applyScanPayload(payload) {
    if (!payload || typeof payload !== 'object') return
    batchListingItems.value = Array.isArray(payload.items) ? payload.items : []
    batchListingMeta.value = {
      scanId: String(payload.scanId || ''),
      scannedAt: String(payload.scannedAt || ''),
      chaosPerDivine: Number(payload.chaosPerDivine) || 0,
      league: String(payload.league || ''),
      inventory: payload.inventory || null,
      summary: payload.summary || null,
      issues: Array.isArray(payload.issues) ? payload.issues : []
    }
    batchListingState.value = {
      status: 'idle',
      phase: '',
      reasonCode: '',
      errorMessage: '',
      processed: 0,
      total: batchListingItems.value.length,
      listedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingIds: []
    }
  }

  async function scanBackpackForListing() {
    if (anyTaskRunning.value) {
      throw new Error('浮士德任务正在运行中，请先停止后再扫描背包')
    }
    const { inventory, excludedSlots } = readInventorySnapshot()
    const league = resolvePreferredLeague()
    batchListingBusy.value = true
    batchScanProgress.value = { scanned: 0, total: 60 }
    try {
      const payload = unwrap(
        await electronApi.faustus.scanBatchListing({
          config: JSON.parse(JSON.stringify(batchListingConfig.value)),
          ...(inventory ? { inventory } : {}),
          excludedSlots,
          ...(effectiveChaosPerDivine.value > 0 ? { chaosPerDivine: effectiveChaosPerDivine.value } : {}),
          ...(league ? { league } : {}),
          triggerSource: 'main'
        }),
        '扫描背包物品失败'
      )
      applyScanPayload(payload)
      return payload
    } finally {
      batchListingBusy.value = false
    }
  }

  async function stopBatchListingScan() {
    await electronApi.faustus.stopBatchListingScan?.('user')
  }

  async function priceCheckBatchItem(itemId) {
    const index = batchListingItems.value.findIndex(entry => entry.id === itemId)
    if (index < 0) return null
    const target = batchListingItems.value[index]
    if (!target.rawText) {
      target.priceCheckError = '缺少物品文本，请重新扫描'
      return null
    }
    if (target.checkingPrice) return null
    target.checkingPrice = true
    target.priceCheckError = ''
    try {
      const league = resolvePreferredLeague(batchListingMeta.value.league)
      const data = unwrap(
        await electronApi.faustus.priceCheckBatchItem({
          itemId: target.id,
          rawText: target.rawText,
          league,
          stackSize: target.stackSize || 1,
          config: JSON.parse(JSON.stringify(batchListingConfig.value)),
          ...(effectiveChaosPerDivine.value > 0 ? { chaosPerDivine: effectiveChaosPerDivine.value } : {})
        }),
        '单件查价失败'
      )
      const current = batchListingItems.value.find(entry => entry.id === itemId)
      if (!current) return data
      if (data?.unitChaos) {
        current.unitChaos = data.unitChaos
        current.totalChaos = data.totalChaos
        current.totalDivine = data.totalDivine
        current.priceSource = 'live_trade'
        current.priceSourceLabel = `官方实价 (${data.totalListings || data.sampleCount || 0}单)`
        if (data.suggestedPrice) {
          current.price = data.suggestedPrice
          current.currency = data.suggestedCurrency || FAUSTUS_CURRENCY.chaos
          current.suggestedPrice = data.suggestedPrice
          current.suggestedCurrency = current.currency
          current.pricingStatus = 'priced'
          current.manualEdited = true
          const warn = isHighValueWarningItem({
            item: current,
            quote: current.quoteHighVolatility ? { highVolatility: true } : null,
            totalChaos: data.totalChaos,
            chaosPerDivine: data.chaosPerDivine || effectiveChaosPerDivine.value,
            config: batchListingConfig.value
          })
          current.isHighValueWarning = warn.warning
          current.highValueWarningReason = warn.reason
          current.selected = !warn.warning
          current.pricingNote = warn.warning ? warn.reason : ''
        }
      } else {
        current.priceCheckError = data?.missingDcRate
          ? '市集存在神圣石挂单但当前缺少 D:C 汇率，请先同步汇率或手动填写价格'
          : '当前市集暂无匹配在售挂单，请手动填写价格'
      }
      return data
    } catch (error) {
      const current = batchListingItems.value.find(entry => entry.id === itemId)
      if (current) {
        current.priceCheckError = error?.message || '查价失败'
      }
      throw error
    } finally {
      const current = batchListingItems.value.find(entry => entry.id === itemId)
      if (current) current.checkingPrice = false
    }
  }

  function updateBatchItemPrice(itemId, rawValue) {
    const target = batchListingItems.value.find(entry => entry.id === itemId)
    if (!target) return
    const text = String(rawValue ?? '').trim()
    if (!text) {
      target.price = null
      target.selected = false
      target.manualEdited = true
      return
    }
    const parsed = Math.floor(Number(text))
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      target.price = parsed
      target.manualEdited = true
      target.priceCheckError = ''
      if (target.pricingStatus === 'pending') target.pricingStatus = 'manual'
      if (!target.isHighValueWarning && target.status !== FAUSTUS_BATCH_ITEM_STATUS.LISTED) {
        target.selected = true
      }
    }
  }

  function updateBatchItemCurrency(itemId, currency) {
    const target = batchListingItems.value.find(entry => entry.id === itemId)
    if (!target) return
    if (currency !== FAUSTUS_CURRENCY.chaos && currency !== FAUSTUS_CURRENCY.divine) return
    target.currency = currency
    target.manualEdited = true
  }

  function toggleBatchItemSelected(itemId, selected) {
    const target = batchListingItems.value.find(entry => entry.id === itemId)
    if (!target || target.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) return
    target.selected = Boolean(selected)
  }

  function applyFixedPriceToAll() {
    const amount = batchListingConfig.value.fixedPriceAmount
    const currency = batchListingConfig.value.fixedPriceCurrency
    for (const item of batchListingItems.value) {
      if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) continue
      const quoteProxy = item.quoteHighVolatility ? { highVolatility: true } : null
      const highVariance = Boolean(item.highVarianceUnique || isHighVarianceIdentifiedUnique(item, quoteProxy))
      const warn = isHighValueWarningItem({
        item,
        quote: quoteProxy,
        totalChaos: item.totalChaos ?? item.quoteTotalChaos,
        chaosPerDivine: effectiveChaosPerDivine.value,
        config: batchListingConfig.value
      })
      const blockedBySafety = warn.warning || highVariance
      item.highVarianceUnique = highVariance
      item.price = amount
      item.currency = currency
      item.pricingStatus = 'fixed'
      item.priceSourceLabel = item.priceSource === 'live_trade' ? item.priceSourceLabel : '统一固定价'
      item.isHighValueWarning = blockedBySafety
      item.highValueWarningReason = warn.reason || (highVariance ? '高方差已鉴定传奇，统一固定价下默认不勾选以防误卖，请先核对后手动勾选' : '')
      item.manualEdited = true
      item.selected = !blockedBySafety
    }
  }

  function selectPricedOnly() {
    for (const item of batchListingItems.value) {
      if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) {
        item.selected = false
        continue
      }
      const hasValidPrice = Number.isSafeInteger(Number(item.price)) && Number(item.price) >= 1
      const highVarianceBlocked = Boolean(item.highVarianceUnique && item.priceSource !== 'live_trade')
      item.selected = hasValidPrice && !item.isHighValueWarning && !highVarianceBlocked
    }
  }

  function clearBatchSelection() {
    for (const item of batchListingItems.value) {
      item.selected = false
    }
  }

  async function startBatchListing() {
    const selected = batchListingSelectedItems.value
    if (selected.length === 0) {
      throw new Error('请至少勾选一件已填正整数价格的物品')
    }
    const { inventory } = readInventorySnapshot()
    for (const item of selected) {
      item.status = FAUSTUS_BATCH_ITEM_STATUS.LISTING
      item.reasonCode = ''
    }
    batchListingBusy.value = true
    try {
      const result = unwrap(
        await electronApi.faustus.startBatchListing({
          items: selected.map(item => ({
            id: item.id,
            slot: item.slot,
            price: Number(item.price),
            currency: item.currency,
            itemName: item.itemName,
            stackSize: item.stackSize || 1
          })),
          config: JSON.parse(JSON.stringify(batchListingConfig.value)),
          ...(config.value.gridCalibration ? { gridCalibration: JSON.parse(JSON.stringify(config.value.gridCalibration)) } : {}),
          ...(batchListingMeta.value.inventory || inventory ? { inventory: batchListingMeta.value.inventory || inventory } : {})
        }),
        '启动浮士德批量上架失败'
      )
      batchListingState.value = { ...batchListingState.value, ...result }
      return result
    } catch (error) {
      for (const item of selected) {
        if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTING) {
          item.status = FAUSTUS_BATCH_ITEM_STATUS.PENDING
        }
      }
      throw error
    } finally {
      batchListingBusy.value = false
    }
  }

  async function stopBatchListing() {
    const result = unwrap(await electronApi.faustus.stopBatchListing('user'), '停止批量上架失败')
    batchListingState.value = { ...batchListingState.value, ...result }
    for (const item of batchListingItems.value) {
      if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTING) {
        item.status = FAUSTUS_BATCH_ITEM_STATUS.PENDING
      }
    }
    return result
  }

  function handleEvent(event) {
    if (!event || typeof event !== 'object') return
    if (event.type === 'state') {
      const wasRunning = ['preparing', 'running', 'stopping'].includes(state.value.status)
      const nextStatus = event.state?.status
      if (!wasRunning && (nextStatus === 'preparing' || nextStatus === 'running')) {
        logs.value = []
      }
      state.value = { ...state.value, ...event.state }
      return
    }
    if (event.type === 'item') {
      logs.value = [event.item, ...logs.value].slice(0, 500)
      return
    }
    if (event.type === 'batch-list-state') {
      batchListingState.value = { ...batchListingState.value, ...(event.state || {}) }
      if (!['preparing', 'listing'].includes(batchListingState.value.status)) {
        for (const item of batchListingItems.value) {
          if (item.status === FAUSTUS_BATCH_ITEM_STATUS.LISTING) {
            item.status = FAUSTUS_BATCH_ITEM_STATUS.PENDING
          }
        }
      }
      return
    }
    if (event.type === 'batch-list-scan-progress') {
      batchScanProgress.value = {
        scanned: Number(event.scanned) || 0,
        total: Number(event.total) || 60
      }
      return
    }
    if (event.type === 'batch-list-item' && event.item) {
      const target = batchListingItems.value.find(entry => entry.id === event.item.id)
      if (target) {
        target.status = event.item.status || target.status
        target.reasonCode = event.item.reasonCode || ''
        if (target.status === FAUSTUS_BATCH_ITEM_STATUS.LISTED) {
          target.selected = false
        } else if (target.status === FAUSTUS_BATCH_ITEM_STATUS.REMAINING) {
          target.selected = true
        }
      }
      return
    }
    if (event.type === 'batch-list-shop-full') {
      const remainingSet = new Set(Array.isArray(event.remainingIds) ? event.remainingIds : [])
      for (const item of batchListingItems.value) {
        if (remainingSet.has(item.id)) {
          item.status = FAUSTUS_BATCH_ITEM_STATUS.REMAINING
          item.reasonCode = 'shop_full'
          item.selected = true
        }
      }
      return
    }
    if (event.type === 'batch-list-preview-ready' && event.payload) {
      applyScanPayload(event.payload)
      activeTab.value = 'batch-list'
      onOpenBatchPreview?.(event.payload)
      return
    }
    if (event.type === 'batch-list-scan-error') {
      batchListingState.value = {
        ...batchListingState.value,
        status: 'failed',
        phase: '',
        reasonCode: 'scan_failed',
        errorMessage: String(event.error?.message || '扫描背包失败')
      }
      activeTab.value = 'batch-list'
      onOpenBatchPreview?.(null)
    }
  }

  function listen({ onBatchPreviewReady = null } = {}) {
    featureUnsubscribe?.()
    viewUnsubscribe?.()
    viewUnsubscribe = null
    onOpenBatchPreview = typeof onBatchPreviewReady === 'function' ? onBatchPreviewReady : null
    featureUnsubscribe = electronApi.faustus.onEvent(handleEvent)
    void Promise.resolve(electronApi.faustus.getStatus())
      .then(res => { if (res?.success && res.data) state.value = { ...state.value, ...res.data } })
      .catch(() => {})
    void Promise.resolve(electronApi.faustus.getBatchListingStatus?.())
      .then(res => { if (res?.success && res.data) batchListingState.value = { ...batchListingState.value, ...res.data } })
      .catch(() => {})
    return () => {
      featureUnsubscribe?.()
      featureUnsubscribe = null
      onOpenBatchPreview = null
    }
  }

  async function connect() {
    if (!featureUnsubscribe) {
      viewUnsubscribe?.()
      viewUnsubscribe = electronApi.faustus.onEvent(handleEvent)
    }
    try { state.value = unwrap(await electronApi.faustus.getStatus()) } catch { /* Electron 初始化稍后由事件同步 */ }
    try {
      const batchRes = await electronApi.faustus.getBatchListingStatus?.()
      if (batchRes?.success && batchRes.data) {
        batchListingState.value = { ...batchListingState.value, ...batchRes.data }
      }
    } catch { /* ignore */ }
    if (overlaySettings.value.enabled) {
      void syncRuntime().catch(() => {})
    }
  }

  function disconnect() {
    viewUnsubscribe?.()
    viewUnsubscribe = null
  }

  return {
    activeTab, setActiveTab,
    config, overlaySettings, state, logs, busy, validation, withdrawOverlapHint, running,
    isInternational, dcRate, hasPendingAutoDcRate, effectiveChaosPerDivine,
    batchListingConfig, batchListingItems, batchListingMeta, batchListingState,
    batchListingBusy, batchScanProgress, batchListingRunning, anyTaskRunning,
    batchListingSelectedItems, batchListingStats,
    updateConfig, updateManualChaosPerDivine, updateAutoWithdraw, setAutoWithdrawEnabled,
    addWithdrawRule, updateWithdrawRule, removeWithdrawRule, updateMaxPrice,
    syncInternationalDcRate, applyFetchedDcRate, selectDcRateLeague,
    updateBand, addBand, removeBand,
    checkOverlayDetection, persistOverlay, syncRuntime, setOverlayEnabled, setOverlayDetectionMode,
    resetOverlayPosition, initializeRuntime,
    calibrateGrid, saveAutoLocatedGrid, start, stop,
    updateBatchListingConfig, scanBackpackForListing, stopBatchListingScan,
    priceCheckBatchItem, updateBatchItemPrice, updateBatchItemCurrency, toggleBatchItemSelected,
    applyFixedPriceToAll, selectPricedOnly, clearBatchSelection,
    startBatchListing, stopBatchListing,
    listen, connect, disconnect
  }
})
