/**
 * PoE 3.30 赛季挑战跟跑 Pinia Store：
 * - 按服独立持久化（serverStorage）同步进度、手动覆盖、可用异界点数预算与玩法偏好；
 * - 零重复轮询，直接复用 useAtlasTreeStore 的异界天赋图与实时 itemPrices；
 * - 封装双服一键同步（国服直拉 / 国际服 CF 弹窗提示 / 未登录快捷登录）、
 *   一键载入异界天赋大盘、打开游戏内只读悬浮天赋窗与复制官方 v6 链接。
 */

import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { serverStorage } from '../../shared/serverStorage.js'
import { buildChallengeGuidePlan } from '../../shared/challengePlanner.js'
import { electronApi } from '../api/electron.js'
import { currentServer } from '../utils/serverContext.js'
import { effectiveGameLanguage } from '../utils/gameLanguageState.js'
import { useAtlasTreeStore } from './atlasTree.js'

export const CHALLENGES_STORAGE_KEY = 'poe_challenges_state_v1'
export const CHALLENGES_SCHEMA_VERSION = 1

export const PREFERENCE_MECHANIC_GROUPS = Object.freeze([
  Object.freeze({
    id: 'threads',
    label: '丝线机制（#9 / #13 / #36）',
    labelEn: 'Thread Mechanics (#9 / #13 / #36)',
    items: Object.freeze([
      { id: 'bestiary', label: '猎魔', labelEn: 'Bestiary' },
      { id: 'breach', label: '裂隙', labelEn: 'Breach' },
      { id: 'abyss', label: '深渊', labelEn: 'Abyss' },
      { id: 'betrayal', label: '背叛者', labelEn: 'Betrayal' },
      { id: 'ritual', label: '驱灵仪式', labelEn: 'Ritual' },
      { id: 'legion', label: '军团', labelEn: 'Legion' },
      { id: 'blight', label: '菌潮', labelEn: 'Blight' },
      { id: 'expedition', label: '先祖秘藏', labelEn: 'Expedition' },
      { id: 'incursion', label: '穿越', labelEn: 'Incursion' },
      { id: 'ultimatum', label: '致命贪婪', labelEn: 'Ultimatum' }
    ])
  }),
  Object.freeze({
    id: 'non_threads',
    label: '无丝线机制（#8 / #12）',
    labelEn: 'Zero-Thread Mechanics (#8 / #12)',
    items: Object.freeze([
      { id: 'strongboxes', label: '保险箱', labelEn: 'Strongboxes' },
      { id: 'essence', label: '精华', labelEn: 'Essence' },
      { id: 'shrines', label: '神龛', labelEn: 'Shrines' },
      { id: 'torment', label: '罪魂', labelEn: 'Torment' },
      { id: 'rogue_exiles', label: '盗贼流放者', labelEn: 'Rogue Exiles' },
      { id: 'sacred_flora', label: '神圣植物', labelEn: 'Sacred Flora' },
      { id: 'settlers', label: '君锋矿脉', labelEn: 'Settlers' },
      { id: 'mercenaries', label: '佣兵', labelEn: 'Mercenaries' }
    ])
  }),
  Object.freeze({
    id: 'influence',
    label: '古灵与势力（#32）',
    labelEn: 'Influence (#32)',
    items: Object.freeze([
      { id: 'eater_of_worlds', label: '灭界者（蓝王）', labelEn: 'Eater of Worlds' },
      { id: 'searing_exarch', label: '焚界者（红王）', labelEn: 'Searing Exarch' },
      { id: 'maven', label: '贤主见证', labelEn: 'Maven Witness' }
    ])
  })
])

function resolveLang() {
  const effective = effectiveGameLanguage?.value || ''
  if (effective === 'en') return 'en'
  if (effective === 'zh-CN' || effective === 'zh-TW') return 'zh'
  return currentServer?.id === 'international' ? 'en' : 'zh'
}

function resolveAtlasServerId() {
  return currentServer?.id === 'international' ? 'intl' : 'cn'
}

function emptySyncedData() {
  return {
    challenges: {},
    subItems: {},
    atlasPoints: null
  }
}

function emptyManualOverrides() {
  return {
    challenges: {},
    subItems: {}
  }
}

function safeClone(val) {
  return JSON.parse(JSON.stringify(val))
}

function buildWaveCustomMapSetup(wave) {
  const setup = wave?.mapSetup
  if (!setup) return null
  const threads = (setup.threads || []).map((t) => ({
    kind: 'fixed',
    id: t.id,
    count: t.count
  }))
  const extras = (setup.extras || []).map((e) => ({
    id: e.id,
    count: e.count,
    optional: Boolean(e.optional)
  }))
  return {
    threads,
    extras,
    influence: setup.influenceId || 'any',
    mapHint: setup.mapHint || '',
    mapHintEn: setup.mapHint || ''
  }
}

export const useChallengesStore = defineStore('challenges', () => {
  const atlasTreeStore = useAtlasTreeStore()

  const catalog = shallowRef(null)
  const rules = shallowRef(null)
  const loading = ref(false)
  const loaded = ref(false)
  const loadError = ref('')

  // 官网同步状态
  const syncing = ref(false)
  const syncStatusText = ref('')
  const syncError = ref('')
  const needsLoginPrompt = ref(false)
  const syncedAt = ref('')
  const syncedAccountName = ref('')
  const syncedSeason = ref(null)
  const syncedData = ref(emptySyncedData())

  // 本地手动覆盖与偏好
  const manualOverrides = ref(emptyManualOverrides())
  const atlasBudgetOverride = ref(null) // null 表示自动采用 #33 同步点数或默认 150
  const preferredMechanics = ref([])
  const excludedMechanics = ref([])

  let storageRef = serverStorage

  function persistState() {
    if (!storageRef || typeof storageRef.setItem !== 'function') return
    try {
      storageRef.setItem(
        CHALLENGES_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: CHALLENGES_SCHEMA_VERSION,
          syncedAt: syncedAt.value,
          syncedAccountName: syncedAccountName.value,
          syncedSeason: syncedSeason.value,
          syncedData: syncedData.value,
          manualOverrides: manualOverrides.value,
          atlasBudgetOverride: atlasBudgetOverride.value,
          preferredMechanics: preferredMechanics.value,
          excludedMechanics: excludedMechanics.value
        })
      )
    } catch {
      // ignore storage quota errors
    }
  }

  function restorePersistedState() {
    if (!storageRef || typeof storageRef.getItem !== 'function') return
    try {
      const raw = storageRef.getItem(CHALLENGES_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return

      syncedAt.value = String(parsed.syncedAt || '')
      syncedAccountName.value = String(parsed.syncedAccountName || '')
      syncedSeason.value = parsed.syncedSeason && typeof parsed.syncedSeason === 'object'
        ? { value: String(parsed.syncedSeason.value || ''), label: String(parsed.syncedSeason.label || '') }
        : null
      syncedData.value = {
        challenges: parsed.syncedData?.challenges && typeof parsed.syncedData.challenges === 'object'
          ? { ...parsed.syncedData.challenges }
          : {},
        subItems: parsed.syncedData?.subItems && typeof parsed.syncedData.subItems === 'object'
          ? { ...parsed.syncedData.subItems }
          : {},
        atlasPoints: Number.isFinite(Number(parsed.syncedData?.atlasPoints)) && Number(parsed.syncedData.atlasPoints) > 0
          ? Number(parsed.syncedData.atlasPoints)
          : null
      }
      manualOverrides.value = {
        challenges: parsed.manualOverrides?.challenges && typeof parsed.manualOverrides.challenges === 'object'
          ? { ...parsed.manualOverrides.challenges }
          : {},
        subItems: parsed.manualOverrides?.subItems && typeof parsed.manualOverrides.subItems === 'object'
          ? { ...parsed.manualOverrides.subItems }
          : {}
      }
      atlasBudgetOverride.value =
        parsed.atlasBudgetOverride !== null &&
        parsed.atlasBudgetOverride !== undefined &&
        Number.isFinite(Number(parsed.atlasBudgetOverride))
          ? Math.max(20, Math.min(150, Math.floor(Number(parsed.atlasBudgetOverride))))
          : null
      preferredMechanics.value = Array.isArray(parsed.preferredMechanics)
        ? [...new Set(parsed.preferredMechanics.map(String).filter(Boolean))]
        : []
      excludedMechanics.value = Array.isArray(parsed.excludedMechanics)
        ? [...new Set(parsed.excludedMechanics.map(String).filter(Boolean))]
        : []
    } catch {
      // ignore corrupted state
    }
  }

  async function ensureLoaded({
    catalogOverride = null,
    rulesOverride = null,
    graphOverride = null,
    storageOverride = null,
    skipAutoMarketLoad = false
  } = {}) {
    if (storageOverride) storageRef = storageOverride
    if (loaded.value && catalog.value && rules.value) {
      if (!atlasTreeStore.loaded) {
        await atlasTreeStore.ensureLoaded({ graphOverride, skipAutoMarketLoad })
      } else if (!skipAutoMarketLoad && !atlasTreeStore.variantMarket?.ready) {
        void atlasTreeStore.loadVariantMarketPrices({ force: false })
      }
      return true
    }

    loading.value = true
    loadError.value = ''
    try {
      restorePersistedState()
      const [catMod, rulesMod] = await Promise.all([
        catalogOverride
          ? Promise.resolve(catalogOverride)
          : import('../assets/data/challenges-3.30.json'),
        rulesOverride
          ? Promise.resolve(rulesOverride)
          : import('../assets/data/challenge-rules-3.30.json'),
        atlasTreeStore.ensureLoaded({ graphOverride, skipAutoMarketLoad })
      ])
      catalog.value = catMod?.default || catMod
      rules.value = rulesMod?.default || rulesMod
      loaded.value = true
      return true
    } catch (error) {
      loadError.value = error?.message || '加载 3.30 赛季挑战数据失败'
      throw error
    } finally {
      loading.value = false
    }
  }

  const lang = computed(() => resolveLang())
  const itemPrices = computed(() => atlasTreeStore.variantMarket?.itemPrices || {})

  const plan = computed(() => {
    if (!catalog.value || !rules.value) return null
    return buildChallengeGuidePlan({
      catalog: catalog.value,
      rules: rules.value,
      progressState: {
        synced: syncedData.value,
        manualOverrides: manualOverrides.value
      },
      atlasGraph: atlasTreeStore.graph,
      itemPrices: itemPrices.value,
      atlasBudget: atlasBudgetOverride.value,
      preferredMechanics: preferredMechanics.value,
      excludedMechanics: excludedMechanics.value,
      lang: lang.value,
      serverId: resolveAtlasServerId()
    })
  })

  const challenges = computed(() => plan.value?.challenges || [])
  const quickSteps = computed(() => plan.value?.quickSteps || [])
  const waves = computed(() => plan.value?.waves || [])
  const summary = computed(() => plan.value?.summary || {
    totalChallenges: 40,
    completedChallenges: 0,
    remainingChallenges: 40,
    resolvedAtlasBudget: atlasBudgetOverride.value ?? 150,
    budgetSource: 'default',
    quickStepCount: 0,
    waveCount: 0,
    estimatedTotalMaps: 0,
    estimatedSoloMaps: 0,
    savedMaps: 0,
    totalEstimatedThreadChaos: null
  })

  const effectiveAtlasBudget = computed(() => summary.value.resolvedAtlasBudget)
  const manualOverrideCount = computed(() => (
    Object.keys(manualOverrides.value.challenges || {}).length +
    Object.keys(manualOverrides.value.subItems || {}).length
  ))
  const preferenceCount = computed(() => (
    preferredMechanics.value.length + excludedMechanics.value.length
  ))

  function toggleChallenge(index, nextCompleted = null) {
    const idxKey = String(index)
    const currentItem = challenges.value.find((c) => c.index === Number(index))
    const targetState = typeof nextCompleted === 'boolean'
      ? nextCompleted
      : !(currentItem?.completed)

    const nextChallenges = { ...manualOverrides.value.challenges }
    const nextSubItems = { ...manualOverrides.value.subItems }

    // 单子项挑战（如 #33）大项与唯一子项同源，切换大项时清理子项冗余覆盖
    const isSingleSub = (currentItem?.subItems || []).length === 1
    if (isSingleSub) {
      delete nextSubItems[currentItem.subItems[0].id]
    }

    // 同步态下如果勾选结果刚好与同步态一致且无子项覆盖，则清理冗余覆盖保持干净
    const syncEntry = syncedData.value.challenges?.[idxKey]
    const syncSubEntry = isSingleSub
      ? syncedData.value.subItems?.[currentItem.subItems[0].id]
      : null
    const hasSyncedState = Boolean(syncEntry || syncSubEntry)
    const syncedCompleted = Boolean(syncEntry?.completed) || Boolean(syncSubEntry?.completed)
    const hasSubOverrides = (currentItem?.subItems || []).some((s) =>
      Object.prototype.hasOwnProperty.call(nextSubItems, s.id)
    )
    if (hasSyncedState && syncedCompleted === targetState && !hasSubOverrides) {
      delete nextChallenges[idxKey]
    } else if (!hasSyncedState && targetState === false && !hasSubOverrides) {
      delete nextChallenges[idxKey]
    } else {
      nextChallenges[idxKey] = targetState
    }

    manualOverrides.value = {
      challenges: nextChallenges,
      subItems: nextSubItems
    }
    persistState()
  }

  function toggleSubItem(challengeIndex, subId, nextCompleted = null) {
    const idxKey = String(challengeIndex)
    const key = String(subId)
    const parent = challenges.value.find((c) => c.index === Number(challengeIndex))
    const sub = parent?.subItems?.find((s) => s.id === key)
    const targetState = typeof nextCompleted === 'boolean' ? nextCompleted : !(sub?.completed)

    const nextChallenges = { ...manualOverrides.value.challenges }
    const nextSubItems = { ...manualOverrides.value.subItems }

    // 如果父项有整项手动覆盖，先解除父项强覆写以便由子项汇总驱动
    if (Object.prototype.hasOwnProperty.call(nextChallenges, idxKey)) {
      delete nextChallenges[idxKey]
    }

    const syncSub = syncedData.value.subItems?.[key]
    const syncParent = syncedData.value.challenges?.[idxKey]
    const catalogCh = catalog.value?.challenges?.find((c) => c.index === Number(challengeIndex))
    const isSingleSub = (parent?.subItems?.length || 0) === 1
    const isAllRequired =
      Boolean(catalogCh) &&
      (catalogCh.subItems?.length || 0) > 0 &&
      catalogCh.subItems.length === Number(catalogCh.requiredCount || 0)
    const hasSyncedSubState = Boolean(
      syncSub || (syncParent && (isSingleSub || (isAllRequired && syncParent.completed)))
    )
    const syncDone = Boolean(syncSub?.completed) || Boolean(
      !syncSub && syncParent?.completed && (isSingleSub || isAllRequired)
    )

    if ((hasSyncedSubState && syncDone === targetState) || (!hasSyncedSubState && targetState === false)) {
      delete nextSubItems[key]
    } else {
      nextSubItems[key] = targetState
    }

    manualOverrides.value = {
      challenges: nextChallenges,
      subItems: nextSubItems
    }
    persistState()
  }

  function resetChallengeOverride(index) {
    const idxKey = String(index)
    const parent = challenges.value.find((c) => c.index === Number(index))
    const nextChallenges = { ...manualOverrides.value.challenges }
    const nextSubItems = { ...manualOverrides.value.subItems }
    delete nextChallenges[idxKey]
    for (const sub of parent?.subItems || []) {
      delete nextSubItems[sub.id]
    }
    manualOverrides.value = {
      challenges: nextChallenges,
      subItems: nextSubItems
    }
    persistState()
  }

  function resetSubItemOverride(subId) {
    const key = String(subId)
    if (!Object.prototype.hasOwnProperty.call(manualOverrides.value.subItems, key)) return
    const nextSubItems = { ...manualOverrides.value.subItems }
    delete nextSubItems[key]
    manualOverrides.value = {
      challenges: { ...manualOverrides.value.challenges },
      subItems: nextSubItems
    }
    persistState()
  }

  function resetAllManualOverrides() {
    manualOverrides.value = emptyManualOverrides()
    persistState()
  }

  function setAtlasBudget(points) {
    const num = Number(points)
    if (!Number.isFinite(num)) return
    atlasBudgetOverride.value = Math.max(20, Math.min(150, Math.round(num)))
    persistState()
  }

  function resetAtlasBudget() {
    atlasBudgetOverride.value = null
    persistState()
  }

  function getMechanicPreference(mechanicId) {
    if (preferredMechanics.value.includes(mechanicId)) return 'preferred'
    if (excludedMechanics.value.includes(mechanicId)) return 'excluded'
    return 'neutral'
  }

  function setMechanicPreference(mechanicId, mode = 'neutral') {
    const id = String(mechanicId || '').trim()
    if (!id) return
    const nextPref = preferredMechanics.value.filter((item) => item !== id)
    const nextExcl = excludedMechanics.value.filter((item) => item !== id)
    if (mode === 'preferred') nextPref.push(id)
    else if (mode === 'excluded') nextExcl.push(id)
    preferredMechanics.value = nextPref
    excludedMechanics.value = nextExcl
    persistState()
  }

  function clearMechanicPreferences() {
    preferredMechanics.value = []
    excludedMechanics.value = []
    persistState()
  }

  async function syncFromOfficial({ interactive = true, syncImpl = null } = {}) {
    if (syncing.value) return { ok: false, code: 'IN_FLIGHT' }
    syncing.value = true
    syncError.value = ''
    needsLoginPrompt.value = false
    syncStatusText.value = currentServer.id === 'international' ? '验证中...' : '同步中...'

    try {
      const invokeSync = typeof syncImpl === 'function'
        ? syncImpl
        : (opts) => electronApi.challenges.sync(opts)

      const res = await invokeSync({
        serverMode: currentServer.id,
        interactive: Boolean(interactive),
        catalog: catalog.value ? safeClone(catalog.value) : null
      })

      if (res?.ok) {
        syncedAt.value = String(res.syncedAt || new Date().toISOString())
        syncedAccountName.value = String(res.accountName || '')
        syncedSeason.value = res.season ? { value: res.season.value || '', label: res.season.label || '' } : null
        syncedData.value = {
          challenges: res.synced?.challenges ? safeClone(res.synced.challenges) : {},
          subItems: res.synced?.subItems ? safeClone(res.synced.subItems) : {},
          atlasPoints: Number.isFinite(Number(res.atlasPoints)) && Number(res.atlasPoints) > 0
            ? Number(res.atlasPoints)
            : (Number.isFinite(Number(res.synced?.atlasPoints)) && Number(res.synced.atlasPoints) > 0
                ? Number(res.synced.atlasPoints)
                : null)
        }
        persistState()
        return res
      }

      if (res?.code === 'NOT_LOGGED_IN') {
        needsLoginPrompt.value = true
        syncError.value = res.message || '尚未登录当前区服官网账号'
      } else if (res?.code === 'CANCELLED') {
        syncError.value = ''
      } else {
        syncError.value = res?.message || '同步赛季挑战进度失败'
      }
      return res || { ok: false, code: 'UNKNOWN', message: '同步失败' }
    } catch (error) {
      syncError.value = error?.message || '同步赛季挑战进度失败'
      return { ok: false, code: 'EXCEPTION', message: syncError.value }
    } finally {
      syncing.value = false
      syncStatusText.value = ''
    }
  }

  async function loadWaveIntoAtlasTree(wave) {
    if (!wave?.atlasPlan?.allocatedNodeIds?.length) {
      return { ok: false, error: '该波次无需专属异界天赋盘' }
    }
    await atlasTreeStore.ensureLoaded()
    return atlasTreeStore.applyExternalPlan({
      name: `挑战 · ${wave.title}`,
      allocatedNodeIds: wave.atlasPlan.allocatedNodeIds,
      variants: wave.atlasPlan.variants || {},
      budget: wave.atlasPlan.budget || effectiveAtlasBudget.value,
      customMapSetup: buildWaveCustomMapSetup(wave),
      sourceLabel: `挑战跟跑 · 波次 ${wave.order}`
    })
  }

  async function openWaveInAtlasOverlay(wave) {
    const applied = await loadWaveIntoAtlasTree(wave)
    if (!applied?.ok) return applied
    await atlasTreeStore.openOverlay()
    return { ok: true, ...applied }
  }

  async function copyWaveOfficialUrl(wave) {
    const url = String(wave?.atlasPlan?.officialUrl || '').trim()
    if (!url) return false
    try {
      await electronApi.writeClipboardText(url)
      return true
    } catch {
      try {
        await navigator?.clipboard?.writeText?.(url)
        return true
      } catch {
        return false
      }
    }
  }

  return {
    catalog,
    rules,
    loading,
    loaded,
    loadError,
    syncing,
    syncStatusText,
    syncError,
    needsLoginPrompt,
    syncedAt,
    syncedAccountName,
    syncedSeason,
    syncedData,
    manualOverrides,
    atlasBudgetOverride,
    preferredMechanics,
    excludedMechanics,
    lang,
    itemPrices,
    plan,
    challenges,
    quickSteps,
    waves,
    summary,
    effectiveAtlasBudget,
    manualOverrideCount,
    preferenceCount,
    ensureLoaded,
    toggleChallenge,
    toggleSubItem,
    resetChallengeOverride,
    resetSubItemOverride,
    resetAllManualOverrides,
    setAtlasBudget,
    resetAtlasBudget,
    getMechanicPreference,
    setMechanicPreference,
    clearMechanicPreferences,
    syncFromOfficial,
    loadWaveIntoAtlasTree,
    openWaveInAtlasOverlay,
    copyWaveOfficialUrl
  }
})
