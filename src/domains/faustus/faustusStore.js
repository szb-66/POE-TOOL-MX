import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '@/api/electron.js'
import { usePoeAccountStore } from '@/stores/poeAccount.js'
import { currentServer } from '@/utils/serverContext.js'
import { createFaustusConfigRepository, createFaustusRunSnapshot } from '../../../shared/faustusConfig.js'
import {
  FAUSTUS_CURRENCY,
  createFaustusWithdrawRule,
  getFaustusWithdrawOverlapHint,
  normalizeFaustusConfig,
  validateFaustusConfig
} from '../../../shared/faustusPricing.js'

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
  const config = ref(repository.load())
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
  let dcRateRequestId = 0
  let unsubscribe = null

  const validation = computed(() => validateFaustusConfig(config.value))
  const withdrawOverlapHint = computed(() => getFaustusWithdrawOverlapHint(config.value))
  const running = computed(() => ['preparing', 'running', 'stopping'].includes(state.value.status))
  const hasPendingAutoDcRate = computed(() => {
    const latest = dcRate.value.latestValue
    if (!latest) return false
    return config.value.chaosPerDivineSource === 'manual'
      && String(config.value.chaosPerDivine || '').trim() !== String(latest)
  })

  function persist(value = config.value, options = {}) {
    config.value = repository.save(value, options)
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

  function handleEvent(event) {
    if (!event || typeof event !== 'object') return
    if (event.type === 'state') state.value = { ...state.value, ...event.state }
    if (event.type === 'item') logs.value = [event.item, ...logs.value].slice(0, 500)
  }

  async function connect() {
    unsubscribe?.()
    unsubscribe = electronApi.faustus.onEvent(handleEvent)
    try { state.value = unwrap(await electronApi.faustus.getStatus()) } catch { /* Electron 初始化稍后由事件同步 */ }
  }

  function disconnect() {
    unsubscribe?.()
    unsubscribe = null
  }

  return {
    config, state, logs, busy, validation, withdrawOverlapHint, running,
    isInternational, dcRate, hasPendingAutoDcRate,
    updateConfig, updateManualChaosPerDivine, updateAutoWithdraw, setAutoWithdrawEnabled,
    addWithdrawRule, updateWithdrawRule, removeWithdrawRule, updateMaxPrice,
    syncInternationalDcRate, applyFetchedDcRate, selectDcRateLeague,
    updateBand, addBand, removeBand,
    calibrateGrid, start, stop, connect, disconnect
  }
})
