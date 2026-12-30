/**
 * PoE 3.30 赛季挑战跟跑 Pinia Store：
 * - 按服独立持久化（serverStorage）同步进度、手动覆盖、可用异界点数预算与玩法偏好；
 * - 零重复轮询，直接复用 useAtlasTreeStore 的异界天赋图与实时 itemPrices；
 * - 封装双服一键同步（国服直拉 / 国际服 CF 弹窗提示 / 未登录快捷登录）、
 *   一键载入异界天赋大盘、打开游戏内只读悬浮天赋窗与复制官方 v6 链接。
 */

import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { CRAFTING_SEASON_BASELINE } from '../../shared/seasonBaseline.js'
import { serverStorage } from '../../shared/serverStorage.js'
import { buildChallengeGuidePlan } from '../../shared/challengePlanner.js'
import {
  CHALLENGE_STRATEGY_SPECS,
  MAVEN_INVITATION_GROUPS,
  findMavenInvitationGroup,
  buildDirectTradeUrl,
  findChallengeItemSpec,
  getMarketSpecForSubItem
} from '../../shared/challengeMarketSpecs.js'
import { ATLAS_CATEGORY_MAX, MAVEN_SPECIAL_GROUP_IDS } from '../../shared/atlasPassivesParser.js'
import { electronApi } from '../api/electron.js'
import { currentServer, getActiveServerContext } from '../utils/serverContext.js'
import { effectiveGameLanguage } from '../utils/gameLanguageState.js'
import { useAtlasTreeStore } from './atlasTree.js'
import { usePoeAccountStore } from './poeAccount.js'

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

function emptyAtlasProgress() {
  return {
    hasData: false,
    source: '',
    updatedAt: '',
    logTime: '',
    totalPoints: null,
    allocatedPoints: null,
    categories: {
      atlasObjectives: { current: 0, max: ATLAS_CATEGORY_MAX.atlasObjectives },
      uniqueMaps: { current: 0, max: ATLAS_CATEGORY_MAX.uniqueMaps },
      nightmareMaps: { current: 0, max: ATLAS_CATEGORY_MAX.nightmareMaps },
      mavenInvitations: { current: 0, max: ATLAS_CATEGORY_MAX.mavenInvitations },
      eldritchBosses: { current: 0, max: ATLAS_CATEGORY_MAX.eldritchBosses }
    },
    atlasMavenPoints: { current: 0, max: 5 },
    completedMavenGroups: {},
    witnessedMavenTargets: {},
    eldritchQuests: {}
  }
}

function normalizeAtlasProgressState(raw) {
  const base = emptyAtlasProgress()
  if (!raw || typeof raw !== 'object') return base
  const cats = raw.categories && typeof raw.categories === 'object' ? raw.categories : {}
  const clampPair = (entry, fallbackMax) => {
    const max = Math.max(1, Math.trunc(Number(entry?.max) || fallbackMax))
    const current = Math.max(0, Math.min(max, Math.trunc(Number(entry?.current) || 0)))
    return { current, max }
  }
  const normalizedCats = {
    atlasObjectives: clampPair(cats.atlasObjectives, ATLAS_CATEGORY_MAX.atlasObjectives),
    uniqueMaps: clampPair(cats.uniqueMaps, ATLAS_CATEGORY_MAX.uniqueMaps),
    nightmareMaps: clampPair(cats.nightmareMaps, ATLAS_CATEGORY_MAX.nightmareMaps),
    mavenInvitations: clampPair(cats.mavenInvitations, ATLAS_CATEGORY_MAX.mavenInvitations),
    eldritchBosses: clampPair(cats.eldritchBosses, ATLAS_CATEGORY_MAX.eldritchBosses)
  }
  const completedMavenGroups = {}
  if (raw.completedMavenGroups && typeof raw.completedMavenGroups === 'object') {
    for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
      if (typeof raw.completedMavenGroups[gid] === 'boolean') {
        completedMavenGroups[gid] = raw.completedMavenGroups[gid]
      }
    }
  }
  const witnessedMavenTargets = {}
  if (raw.witnessedMavenTargets && typeof raw.witnessedMavenTargets === 'object') {
    for (const [k, v] of Object.entries(raw.witnessedMavenTargets)) {
      if (v === true) witnessedMavenTargets[String(k)] = true
    }
  }
  const totalNum = Number(raw.totalPoints)
  const allocNum = Number(raw.allocatedPoints)
  return {
    hasData: Boolean(raw.hasData),
    source: String(raw.source || ''),
    updatedAt: String(raw.updatedAt || ''),
    logTime: String(raw.logTime || ''),
    totalPoints: Number.isFinite(totalNum) && totalNum >= 0 ? Math.trunc(totalNum) : null,
    allocatedPoints: Number.isFinite(allocNum) && allocNum >= 0 ? Math.trunc(allocNum) : null,
    categories: normalizedCats,
    atlasMavenPoints: clampPair(raw.atlasMavenPoints, 5),
    completedMavenGroups,
    witnessedMavenTargets,
    eldritchQuests: raw.eldritchQuests && typeof raw.eldritchQuests === 'object' ? { ...raw.eldritchQuests } : {}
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

const SUB_ITEM_STRATEGY_MAP = Object.freeze({
  '19.2': 'ch19_25_corrupted_card',
  '20.2': 'ch20_unique',
  '20.3': 'ch20_influence',
  '20.4': 'ch20_influenced_set',
  '25.3': 'ch25_tainted_currency',
  '25.5': 'ch19_25_corrupted_card'
})

function resolveStrategyChallengeIndex(strategyId) {
  return CHALLENGE_STRATEGY_SPECS[strategyId]?.challengeIndex ?? null
}

function buildBackendQueryKey({ strategyId = '', specId = '', specificInfluence = '', groupId = '', missingTargetIds = null } = {}) {
  if (strategyId === 'maven_invitation_missing') {
    const cleanGroup = String(groupId || '').trim().toLowerCase()
    const cleanTargets = Array.isArray(missingTargetIds)
      ? missingTargetIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
      : []
    if (cleanGroup && cleanTargets.length === 1) {
      return `${strategyId}:${cleanGroup}:${cleanTargets[0]}`
    }
    return cleanGroup ? `${strategyId}:${cleanGroup}` : strategyId
  }
  if (strategyId) {
    return specificInfluence ? `${strategyId}:${String(specificInfluence).toLowerCase()}` : strategyId
  }
  return specId ? `item:${specId}` : 'custom'
}

function countQueriedSetSlots(sets) {
  if (!Array.isArray(sets)) return 0
  return sets.reduce((sum, s) => sum + (Number(s?.queriedSlots) || 0), 0)
}

function mergePartialMarketResult(prevResult, nextPartial, { preserveProgress = false } = {}) {
  if (!nextPartial || typeof nextPartial !== 'object') return prevResult || null
  if (!prevResult || typeof prevResult !== 'object') {
    return { ...nextPartial, partial: true }
  }
  const merged = { ...prevResult, ...nextPartial, partial: true }
  for (const key of ['recipes', 'items', 'sets', 'screenedInfluences', 'prunedOutInfluences']) {
    if (
      Array.isArray(nextPartial[key]) &&
      nextPartial[key].length === 0 &&
      Array.isArray(prevResult[key]) &&
      prevResult[key].length > 0
    ) {
      merged[key] = prevResult[key]
    }
  }
  if (preserveProgress && Array.isArray(prevResult.sets) && prevResult.sets.length > 0 && Array.isArray(nextPartial.sets)) {
    const prevSlots = countQueriedSetSlots(prevResult.sets)
    const nextSlots = countQueriedSetSlots(nextPartial.sets)
    if (nextSlots < prevSlots) {
      merged.sets = prevResult.sets
      if (
        Array.isArray(prevResult.prunedOutInfluences) &&
        prevResult.prunedOutInfluences.length > 0 &&
        !(nextPartial.prunedOutInfluences?.length > 0)
      ) {
        merged.prunedOutInfluences = prevResult.prunedOutInfluences
      }
    }
  }
  return merged
}

export const useChallengesStore = defineStore('challenges', () => {
  const atlasTreeStore = useAtlasTreeStore()
  const accountStore = usePoeAccountStore()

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
  const atlasProgress = ref(emptyAtlasProgress())
  const scanningAtlasPassives = ref(false)
  const preferredMechanics = ref([])
  const excludedMechanics = ref([])

  // 按需市集比价/查价状态（绝对手动点击触发，按 queryKey 索引）
  const marketQueries = ref({})
  const expandedKey = ref('')
  const openMarketKeys = ref({})
  const teleportingListingId = ref('')
  const activeMarketServerId = ref(getActiveServerContext()?.id || 'cn')
  const backendKeyToUiKey = new Map()
  let unsubscribeMarketProgress = null
  let unsubscribeLeagueChange = null
  let unsubscribeAtlasPassives = null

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
          atlasProgress: atlasProgress.value,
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
      atlasProgress.value = normalizeAtlasProgressState(parsed.atlasProgress)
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
      atlasProgress: atlasProgress.value?.hasData ? atlasProgress.value : null,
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
    mappingWaveCount: 0,
    targetedWaveCount: 0,
    totalRespecPoints: 0,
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

  function applyAtlasPassivesSnapshot(parsed, { source = 'log' } = {}) {
    if (!parsed || typeof parsed !== 'object') return false
    const prev = atlasProgress.value || emptyAtlasProgress()
    const nextCompletedGroups = { ...(prev.completedMavenGroups || {}) }
    const nextWitnessed = { ...(prev.witnessedMavenTargets || {}) }

    if (parsed.mavenGroupPoints && typeof parsed.mavenGroupPoints === 'object') {
      for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
        const entry = parsed.mavenGroupPoints[gid]
        if (!entry) continue
        const isDone = entry.max > 0 && entry.current >= entry.max
        nextCompletedGroups[gid] = isDone
      }
    } else if (Array.isArray(parsed.completedMavenGroups)) {
      for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
        nextCompletedGroups[gid] = parsed.completedMavenGroups.includes(gid)
      }
    }

    const cats = parsed.categories || {}
    const clampPair = (entry, fallbackMax) => {
      const max = Math.max(1, Math.trunc(Number(entry?.max) || fallbackMax))
      const current = Math.max(0, Math.min(max, Math.trunc(Number(entry?.current) || 0)))
      return { current, max }
    }

    const normalizedCats = {
      atlasObjectives: clampPair(cats.atlasObjectives, ATLAS_CATEGORY_MAX.atlasObjectives),
      uniqueMaps: clampPair(cats.uniqueMaps, ATLAS_CATEGORY_MAX.uniqueMaps),
      nightmareMaps: clampPair(cats.nightmareMaps, ATLAS_CATEGORY_MAX.nightmareMaps),
      mavenInvitations: clampPair(cats.mavenInvitations, ATLAS_CATEGORY_MAX.mavenInvitations),
      eldritchBosses: clampPair(cats.eldritchBosses, ATLAS_CATEGORY_MAX.eldritchBosses)
    }

    const computedTotal =
      normalizedCats.atlasObjectives.current +
      normalizedCats.uniqueMaps.current +
      normalizedCats.nightmareMaps.current +
      normalizedCats.mavenInvitations.current +
      normalizedCats.eldritchBosses.current
    const totalPoints = Number.isFinite(Number(parsed.totalPoints))
      ? Math.max(0, Math.min(150, Math.trunc(Number(parsed.totalPoints))))
      : computedTotal
    const allocatedPoints = Number.isFinite(Number(parsed.allocatedPoints))
      ? Math.max(0, Math.min(150, Math.trunc(Number(parsed.allocatedPoints))))
      : totalPoints

    atlasProgress.value = {
      hasData: true,
      source,
      updatedAt: new Date().toISOString(),
      logTime: String(parsed.logTime || ''),
      totalPoints,
      allocatedPoints,
      categories: normalizedCats,
      atlasMavenPoints: clampPair(parsed.atlasMavenPoints, 5),
      completedMavenGroups: nextCompletedGroups,
      witnessedMavenTargets: nextWitnessed,
      eldritchQuests: parsed.eldritchQuests && typeof parsed.eldritchQuests === 'object' ? { ...parsed.eldritchQuests } : {}
    }
    persistState()
    return true
  }

  async function scanAtlasPassivesFromLog({ scanImpl = null } = {}) {
    if (scanningAtlasPassives.value) return { ok: false, code: 'IN_FLIGHT' }
    scanningAtlasPassives.value = true
    try {
      const invokeScan = typeof scanImpl === 'function'
        ? scanImpl
        : () => electronApi.challenges.scanAtlasPassives()
      const res = await invokeScan()
      if (res?.ok && res.data) {
        applyAtlasPassivesSnapshot(res.data, { source: 'log' })
      }
      return res || { ok: false, code: 'SCAN_FAILED', message: '读取日志失败' }
    } catch (error) {
      return { ok: false, code: 'EXCEPTION', message: error?.message || '读取日志失败' }
    } finally {
      scanningAtlasPassives.value = false
    }
  }

  function setAtlasCategoryCurrent(categoryKey, value) {
    const key = String(categoryKey || '').trim()
    if (!Object.prototype.hasOwnProperty.call(ATLAS_CATEGORY_MAX, key)) return
    const prev = atlasProgress.value || emptyAtlasProgress()
    const max = prev.categories?.[key]?.max || ATLAS_CATEGORY_MAX[key]
    const nextVal = Math.max(0, Math.min(max, Math.trunc(Number(value) || 0)))
    const nextCats = {
      ...prev.categories,
      [key]: { current: nextVal, max }
    }
    const nextTotal =
      nextCats.atlasObjectives.current +
      nextCats.uniqueMaps.current +
      nextCats.nightmareMaps.current +
      nextCats.mavenInvitations.current +
      nextCats.eldritchBosses.current
    atlasProgress.value = {
      ...prev,
      hasData: true,
      source: 'manual',
      updatedAt: new Date().toISOString(),
      totalPoints: nextTotal,
      allocatedPoints: prev.allocatedPoints ?? nextTotal,
      categories: nextCats
    }
    persistState()
  }

  function toggleMavenGroupCompleted(groupId, nextCompleted = null) {
    const group = findMavenInvitationGroup(groupId)
    if (!group) return
    const prev = atlasProgress.value || emptyAtlasProgress()
    const curDone = Boolean(prev.completedMavenGroups?.[group.id])
    const targetDone = typeof nextCompleted === 'boolean' ? nextCompleted : !curDone
    const nextCompletedGroups = {
      ...(prev.completedMavenGroups || {}),
      [group.id]: targetDone
    }
    const nextCats = { ...prev.categories }
    if (prev.hasData) {
      const atlasPts = prev.atlasMavenPoints?.current ?? 5
      const specialPts = MAVEN_SPECIAL_GROUP_IDS.reduce(
        (sum, gid) => sum + (nextCompletedGroups[gid] ? 2 : 0),
        0
      )
      const mavenMax = nextCats.mavenInvitations?.max || ATLAS_CATEGORY_MAX.mavenInvitations
      nextCats.mavenInvitations = {
        current: Math.min(mavenMax, atlasPts + specialPts),
        max: mavenMax
      }
    }
    const nextTotal = prev.hasData
      ? (
        nextCats.atlasObjectives.current +
        nextCats.uniqueMaps.current +
        nextCats.nightmareMaps.current +
        nextCats.mavenInvitations.current +
        nextCats.eldritchBosses.current
      )
      : prev.totalPoints
    atlasProgress.value = {
      ...prev,
      updatedAt: new Date().toISOString(),
      totalPoints: nextTotal,
      categories: nextCats,
      completedMavenGroups: nextCompletedGroups
    }
    persistState()
  }

  function toggleMavenTargetWitnessed(targetId, nextWitnessed = null) {
    const key = String(targetId || '').trim().toLowerCase()
    if (!key) return
    const prev = atlasProgress.value || emptyAtlasProgress()
    const nextMap = { ...(prev.witnessedMavenTargets || {}) }
    const targetState = typeof nextWitnessed === 'boolean' ? nextWitnessed : !Boolean(nextMap[key])
    if (targetState) nextMap[key] = true
    else delete nextMap[key]
    atlasProgress.value = {
      ...prev,
      witnessedMavenTargets: nextMap
    }
    persistState()
  }

  function getMissingMavenTargetIds(groupId) {
    const group = findMavenInvitationGroup(groupId)
    if (!group) return []
    const witnessed = atlasProgress.value?.witnessedMavenTargets || {}
    return group.targets.filter((t) => !witnessed[t.id]).map((t) => t.id)
  }

  async function queryMavenGroupMissing(
    groupId,
    { missingTargetIds = null, queryKey = '', forceRefresh = false, queryImpl = null } = {}
  ) {
    const group = findMavenInvitationGroup(groupId)
    if (!group) return { ok: false, code: 'UNKNOWN_MAVEN_GROUP', message: '未知的贤主之邀分组' }
    const targets = Array.isArray(missingTargetIds) && missingTargetIds.length > 0
      ? missingTargetIds
      : getMissingMavenTargetIds(group.id)
    if (targets.length === 0) {
      return { ok: false, code: 'ALL_WITNESSED', message: '该组所有目标均已勾选见证，无需查价' }
    }
    const resolvedUiKey = String(queryKey || '').trim() || (
      targets.length === 1
        ? `maven:${group.id}:${targets[0]}`
        : `maven:${group.id}`
    )
    return runMarketQuery({
      strategyId: 'maven_invitation_missing',
      queryKey: resolvedUiKey,
      options: {
        groupId: group.id,
        missingTargetIds: targets
      },
      forceRefresh,
      queryImpl
    })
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

  function initMarketProgressListener({ onProgressSubscribe = null, onAtlasPassivesSubscribe = null, onAtlasPassivesApplied = null } = {}) {
    if (!unsubscribeMarketProgress) {
      const subscribe = typeof onProgressSubscribe === 'function'
        ? onProgressSubscribe
        : (cb) => electronApi.challenges?.onMarketProgress?.(cb)
      const unsub = subscribe((payload) => {
        if (!payload || typeof payload !== 'object') return
        const backendKey = String(payload.queryKey || '').trim()
        const uiKey = backendKeyToUiKey.get(backendKey) || backendKey
        if (!uiKey) return
        const prev = marketQueries.value[uiKey]
        if (!prev || prev.status !== 'loading') return
        marketQueries.value = {
          ...marketQueries.value,
          [uiKey]: {
            ...prev,
            progress: {
              stage: String(payload.stage || ''),
              current: Number(payload.current) || 0,
              total: Number(payload.total) || 0,
              message: String(payload.message || ''),
              partialResult: payload.partialResult || prev.progress?.partialResult || null
            },
            result: payload.partialResult
              ? mergePartialMarketResult(prev.result, payload.partialResult, { preserveProgress: Boolean(prev.isResuming) })
              : prev.result
          }
        }
      })
      if (typeof unsub === 'function') unsubscribeMarketProgress = unsub
    }
    if (!unsubscribeAtlasPassives) {
      const subscribeAtlas = typeof onAtlasPassivesSubscribe === 'function'
        ? onAtlasPassivesSubscribe
        : (cb) => electronApi.challenges?.onAtlasPassivesUpdated?.(cb)
      const unsubAtlas = subscribeAtlas((payload) => {
        const data = payload?.data || payload
        if (data && applyAtlasPassivesSnapshot(data, { source: 'log' })) {
          onAtlasPassivesApplied?.(data)
        }
      })
      if (typeof unsubAtlas === 'function') unsubscribeAtlasPassives = unsubAtlas
    }
    if (!unsubscribeLeagueChange && typeof accountStore?.onLeagueChanged === 'function') {
      unsubscribeLeagueChange = accountStore.onLeagueChanged(() => {
        void resetMarketState({ cancelInFlight: true })
      })
    }
  }

  function disposeMarketListeners() {
    if (typeof unsubscribeMarketProgress === 'function') {
      unsubscribeMarketProgress()
      unsubscribeMarketProgress = null
    }
    if (typeof unsubscribeAtlasPassives === 'function') {
      unsubscribeAtlasPassives()
      unsubscribeAtlasPassives = null
    }
    if (typeof unsubscribeLeagueChange === 'function') {
      unsubscribeLeagueChange()
      unsubscribeLeagueChange = null
    }
  }

  async function resetMarketState({ cancelInFlight = true, cancelImpl = null } = {}) {
    if (cancelInFlight) {
      try {
        const invokeCancel = typeof cancelImpl === 'function'
          ? cancelImpl
          : (key) => electronApi.challenges?.cancelMarketQuery?.(key)
        await invokeCancel('all')
      } catch {
        // ignore cancel errors during reset/switch
      }
    }
    marketQueries.value = {}
    openMarketKeys.value = {}
    expandedKey.value = ''
    teleportingListingId.value = ''
    backendKeyToUiKey.clear()
    activeMarketServerId.value = getActiveServerContext()?.id || 'cn'
  }

  function ensureSameServerForMarket() {
    const curId = getActiveServerContext()?.id || 'cn'
    if (curId !== activeMarketServerId.value) {
      void resetMarketState({ cancelInFlight: true })
      activeMarketServerId.value = curId
    }
    return curId
  }

  function resolveCurrentMarketLeague() {
    const serverId = getActiveServerContext()?.id || 'cn'
    const fromAccount = String(accountStore?.settings?.league || '').trim()
    if (fromAccount) return fromAccount
    const fromAtlas = String(atlasTreeStore?.variantMarket?.league || '').trim()
    if (fromAtlas) return fromAtlas
    const fromSynced = String(syncedSeason.value?.value || syncedSeason.value?.label || '').trim()
    if (fromSynced && !/^\d+$/.test(fromSynced)) return fromSynced
    return serverId === 'international'
      ? (catalog.value?.leagueId || 'Covens')
      : `${CRAFTING_SEASON_BASELINE.season}赛季`
  }

  function getCompletedSubItemIds(challengeIndex) {
    const idx = Number(challengeIndex)
    if (!Number.isFinite(idx)) return []
    const ch = challenges.value.find((c) => c.index === idx)
    if (!ch || !Array.isArray(ch.subItems)) return []
    return ch.subItems.filter((s) => s.completed).map((s) => s.id)
  }

  function getMarketEntry(queryKey) {
    const key = String(queryKey || '').trim()
    return key ? (marketQueries.value[key] || null) : null
  }

  function isMarketPanelOpen(queryKey) {
    const key = String(queryKey || '').trim()
    return Boolean(key && openMarketKeys.value[key])
  }

  function closeMarketPanel(queryKey) {
    const key = String(queryKey || '').trim()
    if (!key) return
    const next = { ...openMarketKeys.value }
    delete next[key]
    openMarketKeys.value = next
    if (expandedKey.value === key) {
      const remaining = Object.keys(next)
      expandedKey.value = remaining.length ? remaining[remaining.length - 1] : ''
    }
  }

  /**
   * 仅用户手动点击触发的按需官方市集比价/查价入口。
   */
  async function runMarketQuery({
    strategyId = '',
    specId = '',
    subItemId = '',
    queryKey = '',
    options = {},
    forceRefresh = false,
    queryImpl = null,
    cancelImpl = null
  } = {}) {
    initMarketProgressListener()
    ensureSameServerForMarket()

    const safeOptions = options && typeof options === 'object' ? options : {}
    let resolvedStrategyId = String(strategyId || '').trim()
    let resolvedSpecId = String(specId || '').trim()
    const cleanSubId = String(subItemId || '').trim()

    if (!resolvedStrategyId && !resolvedSpecId && cleanSubId) {
      if (SUB_ITEM_STRATEGY_MAP[cleanSubId]) {
        resolvedStrategyId = SUB_ITEM_STRATEGY_MAP[cleanSubId]
      } else {
        resolvedSpecId = `sub:${cleanSubId}`
      }
    }

    const specificInfluence = String(safeOptions.specificInfluence || safeOptions.influence || '').trim().toLowerCase()
    const groupId = String(safeOptions.groupId || '').trim().toLowerCase()
    const missingTargetIds = Array.isArray(safeOptions.missingTargetIds)
      ? [...new Set(safeOptions.missingTargetIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))]
      : null
    const uiKey = String(queryKey || '').trim() || (
      resolvedStrategyId
        ? resolvedStrategyId
        : (resolvedSpecId ? `item:${resolvedSpecId}` : 'custom')
    )
    const backendKey = buildBackendQueryKey({
      strategyId: resolvedStrategyId,
      specId: resolvedSpecId,
      specificInfluence,
      groupId,
      missingTargetIds
    })

    const existing = marketQueries.value[uiKey]
    if (existing?.status === 'loading') {
      // 同键重复点击防抖；若是 #20.4 切换单势力或贤主组目标变化则先取消旧查询再发新查询
      const sameParams =
        existing.specificInfluence === specificInfluence &&
        existing.groupId === groupId &&
        JSON.stringify(existing.missingTargetIds || null) === JSON.stringify(missingTargetIds || null)
      if (sameParams && !forceRefresh) {
        openMarketKeys.value = { ...openMarketKeys.value, [uiKey]: true }
        expandedKey.value = uiKey
        return { ok: false, code: 'IN_FLIGHT', queryKey: uiKey }
      }
      await cancelMarketQuery(uiKey, { cancelImpl })
    }

    openMarketKeys.value = { ...openMarketKeys.value, [uiKey]: true }
    expandedKey.value = uiKey
    backendKeyToUiKey.set(backendKey, uiKey)
    backendKeyToUiKey.set(uiKey, uiKey)

    const chIdx = resolveStrategyChallengeIndex(resolvedStrategyId)
    const completedSubItemIds = Array.isArray(safeOptions.completedSubItemIds)
      ? safeOptions.completedSubItemIds
      : (chIdx ? getCompletedSubItemIds(chIdx) : [])

    const sameRequestContext =
      existing?.specificInfluence === specificInfluence &&
      existing?.groupId === groupId &&
      JSON.stringify(existing?.missingTargetIds || null) === JSON.stringify(missingTargetIds || null)

    const isResuming = Boolean(
      !forceRefresh &&
      sameRequestContext &&
      existing?.result?.partial
    )

    marketQueries.value = {
      ...marketQueries.value,
      [uiKey]: {
        status: 'loading',
        strategyId: resolvedStrategyId,
        specId: resolvedSpecId,
        specificInfluence,
        groupId,
        missingTargetIds,
        backendKey,
        isResuming,
        progress: {
          stage: 'starting',
          current: 0,
          total: 0,
          message: isResuming
            ? (lang.value === 'en' ? 'Resuming cached progress...' : '正在复用已查结果，补查剩余项…')
            : (lang.value === 'en' ? 'Querying official trade...' : '正在连接官方市集查价…'),
          partialResult: isResuming ? (existing?.result || null) : null
        },
        result: sameRequestContext ? (existing?.result || null) : null,
        error: null,
        updatedAt: existing?.updatedAt || ''
      }
    }

    try {
      const invokeQuery = typeof queryImpl === 'function'
        ? queryImpl
        : (payload) => electronApi.challenges.queryMarket(payload)

      const res = await invokeQuery({
        strategyId: resolvedStrategyId || undefined,
        specId: resolvedSpecId || undefined,
        completedSubItemIds,
        specificInfluence: specificInfluence || undefined,
        groupId: groupId || undefined,
        missingTargetIds: missingTargetIds || undefined,
        topK: safeOptions.topK || undefined,
        forceRefresh: Boolean(forceRefresh),
        league: safeOptions.league || undefined,
        lang: lang.value
      })

      const latest = marketQueries.value[uiKey]
      // 若期间切服重置或已启动新查询（backendKey 已变），忽略过期的旧回调
      if (!latest || latest.backendKey !== backendKey) {
        return res || { ok: false, code: 'STALE' }
      }

      if (res?.ok) {
        const updatedAt = String(res.checkedAt || new Date().toISOString())
        marketQueries.value = {
          ...marketQueries.value,
          [uiKey]: {
            ...latest,
            status: 'done',
            isResuming: false,
            progress: null,
            result: res,
            error: null,
            updatedAt
          }
        }
        return res
      }

      if (res?.code === 'CANCELLED') {
        const partial = res.partialResult || latest.progress?.partialResult || null
        marketQueries.value = {
          ...marketQueries.value,
          [uiKey]: {
            ...latest,
            status: partial ? 'done' : 'idle',
            isResuming: false,
            progress: null,
            result: partial
              ? {
                  ...mergePartialMarketResult(latest.isResuming ? latest.result : null, partial, { preserveProgress: Boolean(latest.isResuming) }),
                  cancelled: true
                }
              : latest.result,
            error: null
          }
        }
        return res
      }

      const partial = res?.partialResult || latest.progress?.partialResult || null
      const retryAfter = Number(res?.retryAfter) || null
      const errorCode = String(res?.code || 'QUERY_FAILED')
      const retryAvailableAt = errorCode === 'RATE_LIMITED' && retryAfter && retryAfter > 0
        ? Date.now() + retryAfter * 1000
        : null
      marketQueries.value = {
        ...marketQueries.value,
        [uiKey]: {
          ...latest,
          status: 'error',
          isResuming: false,
          progress: null,
          result: partial
            ? mergePartialMarketResult(latest.isResuming ? latest.result : null, partial, { preserveProgress: Boolean(latest.isResuming) })
            : latest.result,
          error: {
            code: errorCode,
            message: String(res?.message || (lang.value === 'en' ? 'Market query failed' : '市集查价失败')),
            retryAfter,
            retryAvailableAt
          }
        }
      }
      return res || { ok: false, code: 'QUERY_FAILED', message: '市集查价失败' }
    } catch (error) {
      const latest = marketQueries.value[uiKey]
      if (latest && latest.backendKey === backendKey) {
        marketQueries.value = {
          ...marketQueries.value,
          [uiKey]: {
            ...latest,
            status: 'error',
            isResuming: false,
            progress: null,
            error: {
              code: String(error?.code || 'EXCEPTION'),
              message: String(error?.message || '市集查价失败'),
              retryAfter: null,
              retryAvailableAt: null
            }
          }
        }
      }
      return { ok: false, code: 'EXCEPTION', message: error?.message || '市集查价失败' }
    } finally {
      if (backendKeyToUiKey.get(backendKey) === uiKey) {
        backendKeyToUiKey.delete(backendKey)
      }
    }
  }

  async function cancelMarketQuery(queryKey = '', { cancelImpl = null } = {}) {
    const key = String(queryKey || '').trim()
    const entry = key ? marketQueries.value[key] : null
    const target = entry?.backendKey || key || 'all'
    const invokeCancel = typeof cancelImpl === 'function'
      ? cancelImpl
      : (k) => electronApi.challenges?.cancelMarketQuery?.(k)
    try {
      return await invokeCancel(target)
    } catch (error) {
      return { ok: false, code: 'CANCEL_FAILED', message: error?.message || '取消失败' }
    }
  }

  async function openTradeUrl(url, { openImpl = null } = {}) {
    const cleanUrl = String(url || '').trim()
    if (!cleanUrl) return { ok: false, code: 'EMPTY_URL', message: '缺少市集链接' }
    const invokeOpen = typeof openImpl === 'function'
      ? openImpl
      : (u) => electronApi.challenges.openTradeUrl(u)
    return await invokeOpen(cleanUrl)
  }

  /**
   * L0 零官方 API 请求：直接拼出官方市集 URL 并用默认浏览器打开。
   */
  async function openDirectTrade({ specId = '', subItemId = '', spec = null, exchangeSlug = '', openImpl = null } = {}) {
    const resolvedSpec = spec
      || (specId ? findChallengeItemSpec(specId) : null)
      || (subItemId ? getMarketSpecForSubItem(subItemId) : null)
    const serverId = getActiveServerContext()?.id || 'cn'
    const league = resolveCurrentMarketLeague()
    const url = buildDirectTradeUrl({
      serverId,
      league,
      spec: resolvedSpec,
      exchangeSlug
    })
    if (!url) return { ok: false, code: 'NO_URL', message: '无法构造当前区服市集链接' }
    return await openTradeUrl(url, { openImpl })
  }

  async function teleportToHideout(listing, { teleportImpl = null } = {}) {
    if (!listing || typeof listing !== 'object') {
      return { ok: false, code: 'INVALID_LISTING', message: '无效的挂单数据' }
    }
    const lockId = String(listing.listingId || listing.hideoutToken || listing.whisperToken || 'active')
    if (teleportingListingId.value) {
      return { ok: false, code: 'IN_FLIGHT', message: '正在前往藏身处，请稍候' }
    }
    teleportingListingId.value = lockId
    try {
      const invokeTeleport = typeof teleportImpl === 'function'
        ? teleportImpl
        : (payload) => electronApi.challenges.teleportToHideout(payload)
      const res = await invokeTeleport({
        hideoutToken: String(listing.hideoutToken || ''),
        whisperToken: String(listing.whisperToken || ''),
        queryId: String(listing.queryId || ''),
        listingId: String(listing.listingId || '')
      })
      return res || { ok: false, code: 'TELEPORT_FAILED', message: '前往卖家藏身处失败' }
    } catch (error) {
      return { ok: false, code: 'EXCEPTION', message: error?.message || '前往卖家藏身处失败' }
    } finally {
      teleportingListingId.value = ''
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
    atlasProgress,
    scanningAtlasPassives,
    preferredMechanics,
    excludedMechanics,
    marketQueries,
    expandedKey,
    openMarketKeys,
    teleportingListingId,
    activeMarketServerId,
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
    applyAtlasPassivesSnapshot,
    scanAtlasPassivesFromLog,
    setAtlasCategoryCurrent,
    toggleMavenGroupCompleted,
    toggleMavenTargetWitnessed,
    getMissingMavenTargetIds,
    queryMavenGroupMissing,
    getMechanicPreference,
    setMechanicPreference,
    clearMechanicPreferences,
    syncFromOfficial,
    loadWaveIntoAtlasTree,
    openWaveInAtlasOverlay,
    copyWaveOfficialUrl,
    initMarketProgressListener,
    disposeMarketListeners,
    resetMarketState,
    resolveCurrentMarketLeague,
    getCompletedSubItemIds,
    getMarketEntry,
    isMarketPanelOpen,
    closeMarketPanel,
    runMarketQuery,
    cancelMarketQuery,
    openTradeUrl,
    openDirectTrade,
    teleportToHideout
  }
})
