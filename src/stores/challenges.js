/**
 * PoE 3.30 赛季挑战跟跑 Pinia Store：
 * - 按服独立持久化（serverStorage）同步进度、手动覆盖、可用异界点数预算与玩法偏好；
 * - 零重复轮询，直接复用 useAtlasTreeStore 的异界天赋图与实时 itemPrices；
 * - 封装双服一键同步（国服直拉 / 国际服 CF 弹窗提示 / 未登录快捷登录）、
 *   一键载入异界天赋大盘、打开游戏内只读悬浮天赋窗与复制官方 v6 链接。
 */

import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { CRAFTING_SEASON_BASELINE } from '../../shared/seasonBaseline.js'
import { serverStorage } from '../../shared/serverStorage.js'
import {
  buildChallengeGuidePlan,
  createLockedPlanSnapshot,
  isValidLockedPlanSnapshot,
  reorderLockedPlanWaves
} from '../../shared/challengePlanner.js'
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
export const ATLAS_PASSIVES_COMMAND = '/atlaspassives'

export function parseAtlasLogTimeMs(logTime) {
  const raw = String(logTime || '').trim()
  if (!raw) return null
  const m = raw.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/)
  if (m) {
    const ms = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6])
    ).getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(raw.replaceAll('/', '-').replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}

export function compareAtlasLogTimes(left, right) {
  const a = String(left || '').trim()
  const b = String(right || '').trim()
  if (!a || !b) return null
  const aMs = parseAtlasLogTimeMs(a)
  const bMs = parseAtlasLogTimeMs(b)
  if (aMs !== null && bMs !== null) {
    if (aMs === bMs) return 0
    return aMs > bMs ? 1 : -1
  }
  if (a === b) return 0
  return a > b ? 1 : -1
}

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
    manualCompletedMavenGroups: {},
    manualUpdatedAt: '',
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
  const manualCompletedMavenGroups = {}
  if (raw.manualCompletedMavenGroups && typeof raw.manualCompletedMavenGroups === 'object') {
    for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
      const entry = raw.manualCompletedMavenGroups[gid]
      if (typeof entry === 'boolean') {
        manualCompletedMavenGroups[gid] = {
          completed: entry,
          updatedAt: String(raw.manualUpdatedAt || raw.updatedAt || '')
        }
      } else if (entry && typeof entry === 'object' && typeof entry.completed === 'boolean') {
        manualCompletedMavenGroups[gid] = {
          completed: entry.completed,
          updatedAt: String(entry.updatedAt || raw.manualUpdatedAt || raw.updatedAt || '')
        }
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
    manualCompletedMavenGroups,
    manualUpdatedAt: String(raw.manualUpdatedAt || ''),
    witnessedMavenTargets,
    eldritchQuests: raw.eldritchQuests && typeof raw.eldritchQuests === 'object' ? { ...raw.eldritchQuests } : {}
  }
}

function hasEffectiveAtlasProgress(ap) {
  if (!ap || typeof ap !== 'object') return false
  if (ap.hasData) return true
  if (ap.completedMavenGroups && Object.keys(ap.completedMavenGroups).length > 0) return true
  if (ap.witnessedMavenTargets && Object.keys(ap.witnessedMavenTargets).length > 0) return true
  if (ap.categories && Object.values(ap.categories).some((c) => Number(c?.current || 0) > 0)) return true
  if (Number(ap.atlasMavenPoints?.current || 0) > 0) return true
  if (ap.eldritchQuests && Object.values(ap.eldritchQuests).some((q) => Number(q?.current || 0) > 0)) return true
  return false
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
  const refreshingAtlasPassives = ref(false)
  const atlasPassivesAward = ref({
    pendingAwardPoints: 0,
    lastAwardAt: '',
    lastAwardLogTime: ''
  })
  const atlasClientGameState = ref('unknown')
  const preferredMechanics = ref([])
  const excludedMechanics = ref([])
  const pinnedWaveOrder = ref([])
  const lockedPlan = shallowRef(null)
  let isInternalOrderSync = false

  // 按需市集比价/查价状态（绝对手动点击触发，按 queryKey 索引）
  const marketQueries = ref({})
  const expandedKey = ref('')
  const openMarketKeys = ref({})
  const teleportingListingId = ref('')
  const activeMarketServerId = ref(getActiveServerContext()?.id || 'cn')
  const subItemL1Prices = shallowRef({})
  let subItemL1LoadedServerId = ''
  let subItemL1LoadPromise = null
  const backendKeyToUiKey = new Map()
  let unsubscribeMarketProgress = null
  let unsubscribeLeagueChange = null
  let unsubscribeAtlasPassives = null
  let unsubscribeAtlasPassivesAwarded = null
  let unsubscribeClientSnapshot = null
  let atlasPassivesAppliedCallback = null
  let lastAppliedLiveRevision = 0

  let storageRef = serverStorage
  let stateApiRef = null
  let useMainPersistence = false
  let stateHydrated = false
  let hydrationPromise = null
  let persistQueue = Promise.resolve()
  let latestPendingPersistPayload = null
  let persistScheduled = false
  const dirtyDomainsBeforeHydrate = new Set()
  const dirtyAtlasCategoriesBeforeHydrate = new Set()

  function normalizeSeasonTag(raw) {
    const str = String(raw || '').trim()
    if (!str) return ''
    let decoded = str
    try {
      decoded = decodeURIComponent(str)
    } catch {
      decoded = str
    }
    return decoded
      .trim()
      .replace(/^S\d+/i, '')
      .replace(/赛季$|League$/i, '')
      .trim()
      .toLowerCase()
  }

  function extractMappingWaveIds(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.waves)) return []
    return snapshot.waves
      .filter((w) => w && w.waveKind === 'mapping')
      .map((w) => String(w.id))
  }

  function setPinnedWaveOrderSilently(nextOrder) {
    const clean = Array.isArray(nextOrder)
      ? [...new Set(nextOrder.map(String).filter(Boolean))]
      : []
    isInternalOrderSync = true
    try {
      pinnedWaveOrder.value = clean
    } finally {
      isInternalOrderSync = false
    }
  }

  function buildPersistedPayload() {
    return {
      schemaVersion: CHALLENGES_SCHEMA_VERSION,
      syncedAt: syncedAt.value,
      syncedAccountName: syncedAccountName.value,
      syncedSeason: syncedSeason.value,
      syncedData: syncedData.value,
      manualOverrides: manualOverrides.value,
      atlasBudgetOverride: atlasBudgetOverride.value,
      atlasProgress: atlasProgress.value,
      preferredMechanics: preferredMechanics.value,
      excludedMechanics: excludedMechanics.value,
      pinnedWaveOrder: pinnedWaveOrder.value,
      lockedPlan: lockedPlan.value
    }
  }

  function applyPersistedPayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return false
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
    if (isValidLockedPlanSnapshot(parsed.lockedPlan)) {
      lockedPlan.value = safeClone(parsed.lockedPlan)
      setPinnedWaveOrderSilently(extractMappingWaveIds(lockedPlan.value))
    } else {
      lockedPlan.value = null
      setPinnedWaveOrderSilently(
        Array.isArray(parsed.pinnedWaveOrder) ? parsed.pinnedWaveOrder : []
      )
    }
    return true
  }

  function readLegacyLocalStoragePayload() {
    if (!storageRef || typeof storageRef.getItem !== 'function') return null
    try {
      const raw = storageRef.getItem(CHALLENGES_STORAGE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  function resolveStateApi() {
    if (stateApiRef) return stateApiRef
    if (typeof electronApi?.challenges?.loadState === 'function' && typeof electronApi?.challenges?.saveState === 'function') {
      return electronApi.challenges
    }
    return null
  }

  function scheduleMainPersist() {
    if (persistScheduled) return
    const api = useMainPersistence ? resolveStateApi() : null
    if (!api || typeof api.saveState !== 'function') return
    persistScheduled = true
    persistQueue = persistQueue.then(async () => {
      try {
        while (latestPendingPersistPayload) {
          const nextPayload = latestPendingPersistPayload
          latestPendingPersistPayload = null
          try {
            await api.saveState(nextPayload)
          } catch {
            // ignore transient IPC write errors
          }
        }
      } finally {
        persistScheduled = false
      }
      if (latestPendingPersistPayload) {
        scheduleMainPersist()
      }
    })
  }

  function persistState(domain = 'all') {
    // 异步水合完成前禁止覆盖 localStorage（保护老用户待迁移数据）或回写空壳覆盖主进程文件
    if (!stateHydrated) {
      dirtyDomainsBeforeHydrate.add(String(domain || 'all'))
      return
    }
    const payload = safeClone(buildPersistedPayload())
    const api = useMainPersistence ? resolveStateApi() : null
    if (api && typeof api.saveState === 'function') {
      latestPendingPersistPayload = payload
      scheduleMainPersist()
      return
    }
    if (!storageRef || typeof storageRef.setItem !== 'function') return
    try {
      storageRef.setItem(CHALLENGES_STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // ignore storage quota errors
    }
  }

  async function flushPendingPersist() {
    while (true) {
      const pending = persistQueue
      await pending
      if (!latestPendingPersistPayload && pending === persistQueue) break
    }
  }

  function restorePersistedState() {
    const legacy = readLegacyLocalStoragePayload()
    if (legacy) applyPersistedPayload(legacy)
  }

  function mergePreHydrateDirtyState(dirtyDomains, preHydrate) {
    if (!dirtyDomains || dirtyDomains.size === 0 || !preHydrate) return
    const all = dirtyDomains.has('all')

    if ((all && preHydrate.syncedAt) || dirtyDomains.has('synced')) {
      syncedAt.value = preHydrate.syncedAt
      syncedAccountName.value = preHydrate.syncedAccountName
      syncedSeason.value = preHydrate.syncedSeason
      syncedData.value = preHydrate.syncedData
    }

    if (dirtyDomains.has('manualOverrides:reset')) {
      manualOverrides.value = emptyManualOverrides()
    } else if (all || dirtyDomains.has('manualOverrides')) {
      manualOverrides.value = {
        challenges: {
          ...(manualOverrides.value?.challenges || {}),
          ...(preHydrate.manualOverrides?.challenges || {})
        },
        subItems: {
          ...(manualOverrides.value?.subItems || {}),
          ...(preHydrate.manualOverrides?.subItems || {})
        }
      }
    }

    if (dirtyDomains.has('atlasBudget') || (all && preHydrate.atlasBudgetOverride !== null)) {
      atlasBudgetOverride.value = preHydrate.atlasBudgetOverride
    }

    if (dirtyDomains.has('atlasProgress') || (all && (
      preHydrate.atlasProgress?.hasData ||
      preHydrate.atlasProgress?.updatedAt ||
      Object.keys(preHydrate.atlasProgress?.completedMavenGroups || {}).length > 0 ||
      Object.keys(preHydrate.atlasProgress?.witnessedMavenTargets || {}).length > 0
    ))) {
      const loadedAp = atlasProgress.value || emptyAtlasProgress()
      const dirtyAp = preHydrate.atlasProgress || emptyAtlasProgress()
      const mergedCompleted = {
        ...(loadedAp.completedMavenGroups || {}),
        ...(dirtyAp.completedMavenGroups || {})
      }
      const mergedManual = {
        ...(loadedAp.manualCompletedMavenGroups || {}),
        ...(dirtyAp.manualCompletedMavenGroups || {})
      }
      const mergedWitnessed = {
        ...(loadedAp.witnessedMavenTargets || {}),
        ...(dirtyAp.witnessedMavenTargets || {})
      }
      const baseAp = (dirtyAp.hasData && (!loadedAp.hasData || dirtyAp.source !== 'manual'))
        ? dirtyAp
        : loadedAp
      const nextCats = safeClone(baseAp.categories || emptyAtlasProgress().categories)
      if (loadedAp.hasData && dirtyAp.source === 'manual' && dirtyAtlasCategoriesBeforeHydrate.size > 0) {
        for (const catKey of dirtyAtlasCategoriesBeforeHydrate) {
          if (dirtyAp.categories?.[catKey]) {
            nextCats[catKey] = { ...dirtyAp.categories[catKey] }
          }
        }
      }
      const nextHasData = Boolean(loadedAp.hasData || dirtyAp.hasData)
      if (nextHasData) {
        const atlasPts = baseAp.atlasMavenPoints?.current ?? 5
        const specialPts = MAVEN_SPECIAL_GROUP_IDS.reduce(
          (sum, gid) => sum + (mergedCompleted[gid] ? 2 : 0),
          0
        )
        const mavenMax = nextCats.mavenInvitations?.max || ATLAS_CATEGORY_MAX.mavenInvitations
        nextCats.mavenInvitations = {
          current: Math.min(mavenMax, atlasPts + specialPts),
          max: mavenMax
        }
      }
      const nextTotal = nextHasData
        ? (
          nextCats.atlasObjectives.current +
          nextCats.uniqueMaps.current +
          nextCats.nightmareMaps.current +
          nextCats.mavenInvitations.current +
          nextCats.eldritchBosses.current
        )
        : baseAp.totalPoints
      atlasProgress.value = normalizeAtlasProgressState({
        ...baseAp,
        hasData: nextHasData,
        updatedAt: dirtyAp.updatedAt || loadedAp.updatedAt,
        manualUpdatedAt: dirtyAp.manualUpdatedAt || loadedAp.manualUpdatedAt,
        totalPoints: nextTotal,
        categories: nextCats,
        completedMavenGroups: mergedCompleted,
        manualCompletedMavenGroups: mergedManual,
        witnessedMavenTargets: mergedWitnessed
      })
    }

    if (dirtyDomains.has('preferences')) {
      preferredMechanics.value = preHydrate.preferredMechanics
      excludedMechanics.value = preHydrate.excludedMechanics
    }
    if (dirtyDomains.has('lockedPlan') && isValidLockedPlanSnapshot(preHydrate.lockedPlan)) {
      lockedPlan.value = safeClone(preHydrate.lockedPlan)
      setPinnedWaveOrderSilently(extractMappingWaveIds(lockedPlan.value))
    } else if (dirtyDomains.has('waveOrder')) {
      const nextOrder = Array.isArray(preHydrate.pinnedWaveOrder)
        ? [...new Set(preHydrate.pinnedWaveOrder.map(String).filter(Boolean))]
        : []
      if (isValidLockedPlanSnapshot(lockedPlan.value) && nextOrder.length > 0) {
        lockedPlan.value = reorderLockedPlanWaves(lockedPlan.value, nextOrder)
        setPinnedWaveOrderSilently(extractMappingWaveIds(lockedPlan.value))
      } else {
        setPinnedWaveOrderSilently(nextOrder)
      }
    }
  }

  async function hydratePersistedState({
    storageOverride = null,
    stateApiOverride = null,
    force = false
  } = {}) {
    if (storageOverride) storageRef = storageOverride
    if (stateApiOverride) stateApiRef = stateApiOverride
    if (stateHydrated && !force) return true
    if (hydrationPromise && !force) return hydrationPromise

    const run = (async () => {
      // 单测若只显式注入了 storageOverride 而未注入 stateApiOverride，则保持本地存储模式，避免误走无界 IPC
      const api = (storageOverride && !stateApiOverride) ? null : resolveStateApi()
      let loadedState = null
      let migratedFromLegacy = false
      let mainAvailable = false

      if (api && typeof api.loadState === 'function') {
        try {
          const res = await api.loadState()
          if (res?.ok) {
            mainAvailable = true
            if (res.exists && res.state && typeof res.state === 'object') {
              loadedState = res.state
            } else {
              const legacy = readLegacyLocalStoragePayload()
              if (legacy) {
                loadedState = legacy
                migratedFromLegacy = true
              }
            }
          }
        } catch {
          // 回退本地存储
        }
      }

      if (!mainAvailable) {
        loadedState = readLegacyLocalStoragePayload()
      }

      const dirtyDomains = new Set(dirtyDomainsBeforeHydrate)
      const preHydrateMemory = dirtyDomains.size > 0 ? safeClone(buildPersistedPayload()) : null
      dirtyDomainsBeforeHydrate.clear()

      useMainPersistence = mainAvailable
      if (loadedState) {
        applyPersistedPayload(loadedState)
      }
      if (dirtyDomains.size > 0 && preHydrateMemory) {
        mergePreHydrateDirtyState(dirtyDomains, preHydrateMemory)
      }
      dirtyAtlasCategoriesBeforeHydrate.clear()
      stateHydrated = true

      if (useMainPersistence && (migratedFromLegacy || dirtyDomains.size > 0)) {
        persistState('all')
        await flushPendingPersist()
      } else if (!useMainPersistence && dirtyDomains.size > 0) {
        persistState('all')
      }
      return true
    })()

    hydrationPromise = run
    try {
      return await run
    } finally {
      if (hydrationPromise === run) hydrationPromise = null
    }
  }

  /**
   * 仅从本地 L1 行情库读取 N 选 M 可买门票/地图/内脏/通货估算成本（0 官服请求，离线/失败优雅回退静态默认权重）。
   * 注意：刷新本地 L1 价格绝不触发重排或改写已锁定计划（lockedPlan）。
   */
  async function loadSubItemL1Prices({ force = false, l1Impl = null } = {}) {
    const serverId = getActiveServerContext()?.id || 'cn'
    if (
      !force &&
      !l1Impl &&
      subItemL1LoadedServerId === serverId &&
      Object.keys(subItemL1Prices.value || {}).length > 0
    ) {
      return subItemL1Prices.value
    }
    if (subItemL1LoadPromise && !force && !l1Impl) {
      return subItemL1LoadPromise
    }

    const run = (async () => {
      try {
        const invokeL1 = typeof l1Impl === 'function'
          ? l1Impl
          : (opts) => electronApi.challenges?.getMarketL1?.(opts)
        if (typeof invokeL1 !== 'function') return subItemL1Prices.value
        const res = await invokeL1({
          plannerSubItemPrices: true,
          league: resolveCurrentMarketLeague(),
          lang: lang.value
        })
        // 若期间已切服则丢弃过期回调
        if ((getActiveServerContext()?.id || 'cn') !== serverId) {
          return subItemL1Prices.value
        }
        if (res?.ok && res.subItemPrices && typeof res.subItemPrices === 'object') {
          const clean = {}
          for (const [k, v] of Object.entries(res.subItemPrices)) {
            const num = Number(v)
            if (Number.isFinite(num) && num > 0) clean[String(k)] = num
          }
          subItemL1Prices.value = clean
          subItemL1LoadedServerId = serverId
        }
      } catch {
        // 离线或无本地行情库时静默回退静态默认权重，绝不阻断页面加载
      }
      return subItemL1Prices.value
    })()

    if (!l1Impl) subItemL1LoadPromise = run
    try {
      return await run
    } finally {
      if (subItemL1LoadPromise === run) subItemL1LoadPromise = null
    }
  }

  async function ensureLoaded({
    catalogOverride = null,
    rulesOverride = null,
    graphOverride = null,
    storageOverride = null,
    stateApiOverride = null,
    skipAutoMarketLoad = false,
    l1Impl = null
  } = {}) {
    if (storageOverride) storageRef = storageOverride
    if (stateApiOverride) stateApiRef = stateApiOverride
    if (loaded.value && catalog.value && rules.value) {
      await hydratePersistedState({ storageOverride, stateApiOverride })
      if (!atlasTreeStore.loaded) {
        await atlasTreeStore.ensureLoaded({ graphOverride, skipAutoMarketLoad })
      } else if (!skipAutoMarketLoad && !atlasTreeStore.variantMarket?.ready) {
        void atlasTreeStore.loadVariantMarketPrices({ force: false })
      }
      const hasLocked = isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)
      if (!skipAutoMarketLoad) {
        if (hasLocked) {
          void loadSubItemL1Prices({ force: false, l1Impl })
        } else {
          await loadSubItemL1Prices({ force: false, l1Impl })
        }
      }
      ensureLockedPlanInitialized({ persist: true })
      return true
    }

    loading.value = true
    loadError.value = ''
    try {
      await hydratePersistedState({ storageOverride, stateApiOverride })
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
      const hasLocked = isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)
      if (!skipAutoMarketLoad) {
        if (hasLocked) {
          void loadSubItemL1Prices({ force: false, l1Impl })
        } else {
          await loadSubItemL1Prices({ force: false, l1Impl })
        }
      }
      ensureLockedPlanInitialized({ persist: true })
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
    const activeLocked = isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)
      ? lockedPlan.value
      : null
    return buildChallengeGuidePlan({
      catalog: catalog.value,
      rules: rules.value,
      progressState: {
        synced: syncedData.value,
        manualOverrides: manualOverrides.value
      },
      atlasGraph: atlasTreeStore.graph,
      itemPrices: itemPrices.value,
      subItemPrices: subItemL1Prices.value,
      atlasBudget: atlasBudgetOverride.value,
      atlasProgress: hasEffectiveAtlasProgress(atlasProgress.value) ? atlasProgress.value : null,
      preferredMechanics: preferredMechanics.value,
      excludedMechanics: excludedMechanics.value,
      preferredWaveOrder: pinnedWaveOrder.value,
      lockedPlan: activeLocked,
      lang: lang.value,
      serverId: resolveAtlasServerId()
    })
  })

  const challenges = computed(() => plan.value?.challenges || [])
  const quickSteps = computed(() => plan.value?.quickSteps || [])
  const uncoveredTargets = computed(() => plan.value?.uncoveredTargets || [])
  const boardGroups = computed(() => plan.value?.boardGroups || [])
  const waves = computed(() => plan.value?.waves || [])
  const targetedWaves = computed(() => waves.value.filter((w) => w.waveKind === 'targeted'))
  const summary = computed(() => plan.value?.summary || {
    totalChallenges: 40,
    completedChallenges: 0,
    remainingChallenges: 40,
    resolvedAtlasBudget: atlasBudgetOverride.value ?? 150,
    budgetSource: 'default',
    lockedAtlasBudget: atlasBudgetOverride.value ?? 150,
    lockedBudgetSource: 'default',
    quickStepCount: 0,
    uncoveredCount: 0,
    waveCount: 0,
    boardGroupCount: 0,
    completedBoardGroupCount: 0,
    mappingWaveCount: 0,
    completedMappingWaveCount: 0,
    targetedWaveCount: 0,
    completedTargetedWaveCount: 0,
    totalRespecPoints: 0,
    estimatedTotalMaps: 0,
    estimatedSoloMaps: 0,
    savedMaps: 0,
    totalEstimatedThreadChaos: null
  })

  function sameStringArray(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false
    }
    return true
  }

  function sortedUniqueStrings(list) {
    return Array.isArray(list)
      ? [...new Set(list.map(String).filter(Boolean))].sort()
      : []
  }

  function regenerateAndLockPlan({ persist = true } = {}) {
    if (!catalog.value || !rules.value) return null
    const freshPlan = buildChallengeGuidePlan({
      catalog: catalog.value,
      rules: rules.value,
      progressState: {
        synced: syncedData.value,
        manualOverrides: manualOverrides.value
      },
      atlasGraph: atlasTreeStore.graph,
      itemPrices: itemPrices.value,
      subItemPrices: subItemL1Prices.value,
      atlasBudget: atlasBudgetOverride.value,
      atlasProgress: hasEffectiveAtlasProgress(atlasProgress.value) ? atlasProgress.value : null,
      preferredMechanics: preferredMechanics.value,
      excludedMechanics: excludedMechanics.value,
      preferredWaveOrder: [],
      lockedPlan: null,
      lang: lang.value,
      serverId: resolveAtlasServerId()
    })
    const snapshot = createLockedPlanSnapshot(freshPlan, {
      preferredMechanics: preferredMechanics.value,
      excludedMechanics: excludedMechanics.value
    })
    lockedPlan.value = snapshot
    setPinnedWaveOrderSilently(extractMappingWaveIds(snapshot))
    if (persist) persistState('lockedPlan')
    return snapshot
  }

  function ensureLockedPlanInitialized({ persist = true } = {}) {
    if (!loaded.value || !stateHydrated || !catalog.value || !rules.value) return false
    if (isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)) {
      const lockedOrder = extractMappingWaveIds(lockedPlan.value)
      if (!sameStringArray(pinnedWaveOrder.value, lockedOrder)) {
        setPinnedWaveOrderSilently(lockedOrder)
      }
      return true
    }
    regenerateAndLockPlan({ persist })
    return Boolean(lockedPlan.value)
  }

  function reorderWaves(nextMappingWaveIds = []) {
    const cleanIds = Array.isArray(nextMappingWaveIds)
      ? [...new Set(nextMappingWaveIds.map((id) => String(id || '').trim()).filter(Boolean))]
      : []
    if (!isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)) {
      setPinnedWaveOrderSilently(cleanIds)
      persistState('waveOrder')
      return [...pinnedWaveOrder.value]
    }
    const reordered = reorderLockedPlanWaves(lockedPlan.value, cleanIds)
    lockedPlan.value = reordered
    const nextOrder = extractMappingWaveIds(reordered)
    setPinnedWaveOrderSilently(nextOrder)
    persistState('lockedPlan')
    return [...nextOrder]
  }

  // 兼容直接赋值给 store.pinnedWaveOrder 的顺序微调入口：仅更新锁定快照中的波次顺序，绝不重算内容与天赋盘
  watch(
    pinnedWaveOrder,
    (nextOrder) => {
      if (isInternalOrderSync) return
      if (!loaded.value || !stateHydrated) return
      if (!isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)) return
      if (!Array.isArray(nextOrder) || nextOrder.length === 0) return
      const currentOrder = extractMappingWaveIds(lockedPlan.value)
      if (sameStringArray(currentOrder, nextOrder)) return
      reorderWaves(nextOrder)
    },
    { flush: 'sync' }
  )

  const effectiveAtlasBudget = computed(() => summary.value.resolvedAtlasBudget)
  const syncedAtlasPoints = computed(() => {
    const raw = Number(syncedData.value?.atlasPoints)
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null
  })
  const atlasLogTotalPoints = computed(() => {
    if (!atlasProgress.value?.hasData) return null
    const raw = Number(atlasProgress.value?.totalPoints)
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null
  })
  const hasSyncedPointsAhead = computed(() => (
    syncedAtlasPoints.value !== null
    && atlasLogTotalPoints.value !== null
    && syncedAtlasPoints.value > atlasLogTotalPoints.value
  ))
  const hasPendingAtlasAward = computed(() => (
    Number(atlasPassivesAward.value?.pendingAwardPoints) > 0
  ))
  const atlasProgressNeedsRefresh = computed(() => (
    hasSyncedPointsAhead.value || hasPendingAtlasAward.value
  ))
  const manualOverrideCount = computed(() => (
    Object.keys(manualOverrides.value.challenges || {}).length +
    Object.keys(manualOverrides.value.subItems || {}).length
  ))
  const preferenceCount = computed(() => (
    preferredMechanics.value.length + excludedMechanics.value.length
  ))
  const hasPendingPreferenceChanges = computed(() => {
    if (!lockedPlan.value) return false
    const appliedPref = sortedUniqueStrings(lockedPlan.value.appliedPreferences?.preferred || [])
    const appliedExcl = sortedUniqueStrings(lockedPlan.value.appliedPreferences?.excluded || [])
    const curPref = sortedUniqueStrings(preferredMechanics.value)
    const curExcl = sortedUniqueStrings(excludedMechanics.value)
    return !sameStringArray(appliedPref, curPref) || !sameStringArray(appliedExcl, curExcl)
  })
  const hasPendingBudgetChange = computed(() => {
    if (!lockedPlan.value) return false
    const lockedBudget = Number(lockedPlan.value.resolvedAtlasBudget || 150)
    const targetBudget = Number(effectiveAtlasBudget.value || 150)
    if (targetBudget === lockedBudget) return false
    return atlasBudgetOverride.value !== null || lockedPlan.value.budgetSource === 'user'
  })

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
    persistState('manualOverrides')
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
    persistState('manualOverrides')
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
    persistState('manualOverrides')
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
    persistState('manualOverrides')
  }

  function resetAllManualOverrides() {
    manualOverrides.value = emptyManualOverrides()
    persistState('manualOverrides:reset')
  }

  function setAtlasBudget(points) {
    const num = Number(points)
    if (!Number.isFinite(num)) return
    atlasBudgetOverride.value = Math.max(20, Math.min(150, Math.round(num)))
    persistState('atlasBudget')
  }

  function resetAtlasBudget() {
    atlasBudgetOverride.value = null
    persistState('atlasBudget')
  }

  function applyAtlasPassivesSnapshot(parsed, { source = 'log', force = false, resetManual = false } = {}) {
    if (!parsed || typeof parsed !== 'object') {
      return { applied: false, stale: false, reason: 'invalid', logTime: '' }
    }
    const prev = atlasProgress.value || emptyAtlasProgress()
    const parsedLogTime = String(parsed.logTime || '').trim()
    const prevLogTime = String(prev.logTime || '').trim()
    const parsedLogMs = parseAtlasLogTimeMs(parsedLogTime)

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
    const parsedTotalPoints = Number.isFinite(Number(parsed.totalPoints))
      ? Math.max(0, Math.min(150, Math.trunc(Number(parsed.totalPoints))))
      : computedTotal
    const parsedAllocatedPoints = Number.isFinite(Number(parsed.allocatedPoints))
      ? Math.max(0, Math.min(150, Math.trunc(Number(parsed.allocatedPoints))))
      : parsedTotalPoints

    const currentSyncedPoints = syncedAtlasPoints.value || 0
    const prevTotalPoints = prev.hasData && Number.isFinite(Number(prev.totalPoints))
      ? Math.trunc(Number(prev.totalPoints))
      : 0

    // 防倒退校验 1：日志时间与当前快照相同或更早时，拒绝覆写手动勾选与进度
    if (!force && prev.hasData && prevLogTime && parsedLogTime) {
      const cmp = compareAtlasLogTimes(parsedLogTime, prevLogTime)
      if (cmp !== null && cmp <= 0) {
        const reason = cmp === 0 ? 'same_log_time' : 'older_log_time'
        return {
          applied: false,
          stale: true,
          reason,
          logTime: parsedLogTime,
          prevLogTime,
          parsedTotalPoints,
          currentPoints: prevTotalPoints,
          syncedAtlasPoints: currentSyncedPoints,
          message: `日志仍是旧的 /atlaspassives 记录（${parsedLogTime}），已保留现有进度与手动勾选`
        }
      }
    }

    // 防倒退校验 2：日志总点数低于已有进度或官网 #33 已同步点数时，判定为过期快照拒绝静默倒退
    const floorPoints = Math.max(prevTotalPoints, currentSyncedPoints)
    if (!force && floorPoints > 0 && parsedTotalPoints < floorPoints) {
      return {
        applied: false,
        stale: true,
        reason: 'points_regressed',
        logTime: parsedLogTime,
        prevLogTime,
        parsedTotalPoints,
        currentPoints: prevTotalPoints,
        syncedAtlasPoints: currentSyncedPoints,
        expectedMinPoints: floorPoints,
        message: `日志点数（${parsedTotalPoints} 点${parsedLogTime ? ` · ${parsedLogTime}` : ''}）低于已知进度（${floorPoints} 点），已判定为过期快照并保留现有进度`
      }
    }

    // 防误清校验 3：分离并保护手动勾选态；日志中的已完成 true 单调合并，未完成 false 仅在日志明确晚于手动修改时才覆盖
    const nextCompletedGroups = { ...(prev.completedMavenGroups || {}) }
    const prevManualGroups = prev.manualCompletedMavenGroups && typeof prev.manualCompletedMavenGroups === 'object'
      ? prev.manualCompletedMavenGroups
      : {}
    const nextManualGroups = resetManual ? {} : safeClone(prevManualGroups)
    const nextWitnessed = { ...(prev.witnessedMavenTargets || {}) }
    const preservedManualGroups = []

    const hasGroupMap = parsed.mavenGroupPoints && typeof parsed.mavenGroupPoints === 'object'
    const hasCompletedArr = Array.isArray(parsed.completedMavenGroups)
    if (hasGroupMap || hasCompletedArr) {
      for (const gid of MAVEN_SPECIAL_GROUP_IDS) {
        let logDone = null
        if (hasGroupMap) {
          const entry = parsed.mavenGroupPoints[gid]
          if (!entry) continue
          logDone = entry.max > 0 && entry.current >= entry.max
        } else {
          logDone = parsed.completedMavenGroups.includes(gid)
        }

        const manualEntry = prevManualGroups[gid]
        const manualUpdatedAtMs = Date.parse(String(manualEntry?.updatedAt || prev.manualUpdatedAt || ''))
        const logStrictlyNewerThanManual = Boolean(
          parsedLogMs !== null && Number.isFinite(manualUpdatedAtMs) && parsedLogMs > manualUpdatedAtMs
        )

        if (logDone === true) {
          // 日志已完成始终单调合并
          nextCompletedGroups[gid] = true
          delete nextManualGroups[gid]
        } else if (!resetManual && manualEntry?.completed === true && !logStrictlyNewerThanManual) {
          // 用户手动勾选且不早于该日志时间，保护不被清回 false
          nextCompletedGroups[gid] = true
          preservedManualGroups.push(gid)
        } else {
          nextCompletedGroups[gid] = false
          if (resetManual || logStrictlyNewerThanManual) {
            delete nextManualGroups[gid]
          }
        }
      }
    }

    const normalizedAtlasMaven = clampPair(parsed.atlasMavenPoints, 5)
    let effectiveTotalPoints = parsedTotalPoints
    if (preservedManualGroups.length > 0) {
      const specialPts = MAVEN_SPECIAL_GROUP_IDS.reduce(
        (sum, gid) => sum + (nextCompletedGroups[gid] ? 2 : 0),
        0
      )
      const mavenMax = normalizedCats.mavenInvitations.max || ATLAS_CATEGORY_MAX.mavenInvitations
      normalizedCats.mavenInvitations = {
        current: Math.min(mavenMax, normalizedAtlasMaven.current + specialPts),
        max: mavenMax
      }
      const recomputedTotal =
        normalizedCats.atlasObjectives.current +
        normalizedCats.uniqueMaps.current +
        normalizedCats.nightmareMaps.current +
        normalizedCats.mavenInvitations.current +
        normalizedCats.eldritchBosses.current
      effectiveTotalPoints = Math.min(150, Math.max(parsedTotalPoints, recomputedTotal))
    }

    atlasProgress.value = {
      hasData: true,
      source,
      updatedAt: new Date().toISOString(),
      logTime: parsedLogTime,
      totalPoints: effectiveTotalPoints,
      allocatedPoints: parsedAllocatedPoints,
      categories: normalizedCats,
      atlasMavenPoints: normalizedAtlasMaven,
      completedMavenGroups: nextCompletedGroups,
      manualCompletedMavenGroups: nextManualGroups,
      manualUpdatedAt: Object.keys(nextManualGroups).length > 0 ? String(prev.manualUpdatedAt || '') : '',
      witnessedMavenTargets: nextWitnessed,
      eldritchQuests: parsed.eldritchQuests && typeof parsed.eldritchQuests === 'object' ? { ...parsed.eldritchQuests } : {}
    }

    // 较新的 /atlaspassives 快照已包含之前获得的点数，清理待刷新徽标
    const awardLogTime = atlasPassivesAward.value?.lastAwardLogTime
    const awardCmp = compareAtlasLogTimes(parsedLogTime, awardLogTime)
    if (!awardLogTime || awardCmp === null || awardCmp >= 0) {
      atlasPassivesAward.value = {
        pendingAwardPoints: 0,
        lastAwardAt: '',
        lastAwardLogTime: ''
      }
    }

    persistState('atlasProgress')
    return {
      applied: true,
      stale: false,
      reason: 'applied',
      logTime: parsedLogTime,
      parsedTotalPoints: effectiveTotalPoints,
      preservedManualGroups
    }
  }

  async function scanAtlasPassivesFromLog({ scanImpl = null } = {}) {
    if (scanningAtlasPassives.value) return { ok: false, code: 'IN_FLIGHT' }
    scanningAtlasPassives.value = true
    try {
      await hydratePersistedState()
      const invokeScan = typeof scanImpl === 'function'
        ? scanImpl
        : () => electronApi.challenges.scanAtlasPassives()
      const res = await invokeScan()
      if (res?.ok && res.data) {
        const applyRes = applyAtlasPassivesSnapshot(res.data, { source: 'log' })
        return {
          ...res,
          applied: applyRes.applied,
          stale: applyRes.stale,
          applyReason: applyRes.reason,
          ...(applyRes.stale ? { message: applyRes.message } : {})
        }
      }
      return res || { ok: false, code: 'SCAN_FAILED', message: '读取日志失败' }
    } catch (error) {
      return { ok: false, code: 'EXCEPTION', message: error?.message || '读取日志失败' }
    } finally {
      scanningAtlasPassives.value = false
    }
  }

  async function copyAtlasPassivesCommand({ copyImpl = null } = {}) {
    if (typeof copyImpl === 'function') {
      return Boolean(await copyImpl(ATLAS_PASSIVES_COMMAND))
    }
    try {
      await electronApi.writeClipboardText(ATLAS_PASSIVES_COMMAND)
      return true
    } catch {
      try {
        await navigator?.clipboard?.writeText?.(ATLAS_PASSIVES_COMMAND)
        return true
      } catch {
        return false
      }
    }
  }

  async function refreshAtlasPassives({ refreshImpl = null, copyImpl = null } = {}) {
    if (refreshingAtlasPassives.value) return { ok: false, code: 'IN_FLIGHT', message: '正在刷新异界天赋点数，请稍候' }
    refreshingAtlasPassives.value = true
    try {
      await hydratePersistedState()
      const invokeRefresh = typeof refreshImpl === 'function'
        ? refreshImpl
        : () => electronApi.challenges.refreshAtlasPassives()
      const res = await invokeRefresh()
      if (res?.ok && res.data) {
        const rev = Number(res.revision) || 0
        // 本次主动向游戏发送 /atlaspassives 拿回的实时新快照（revision > baselineRevision）为当前游戏实时真相，
        // 允许纠偏此前误勾/手调偏高的本地状态（非 force 历史扫描/缓存回放仍受防倒退保护）
        const applyRes = applyAtlasPassivesSnapshot(res.data, {
          source: 'log',
          force: true,
          resetManual: true
        })
        if (rev > 0 && applyRes.applied) {
          lastAppliedLiveRevision = rev
        }
        return {
          ...res,
          applied: applyRes.applied,
          stale: applyRes.stale,
          applyReason: applyRes.reason,
          ...(applyRes.stale ? { message: applyRes.message } : {})
        }
      }
      if (res?.fallbackCopy) {
        const copied = await copyAtlasPassivesCommand({ copyImpl })
        return {
          ...res,
          copied
        }
      }
      return res || { ok: false, code: 'REFRESH_FAILED', message: '刷新 /atlaspassives 失败' }
    } catch (error) {
      return { ok: false, code: 'EXCEPTION', message: error?.message || '刷新 /atlaspassives 失败' }
    } finally {
      refreshingAtlasPassives.value = false
    }
  }

  function recordAtlasPassivesAwarded(payload = {}) {
    const points = Math.max(0, Math.trunc(Number(payload.points) || 0))
    const pending = Math.max(0, Math.trunc(Number(payload.pendingAwardPoints) || 0))
    const awardLogTime = String(payload.lastAwardLogTime || payload.logTime || '').trim()
    const currentLogTime = String(atlasProgress.value?.logTime || '').trim()
    if (currentLogTime && awardLogTime) {
      const cmp = compareAtlasLogTimes(awardLogTime, currentLogTime)
      if (cmp !== null && cmp < 0) {
        return false
      }
    }
    const nextPending = pending > 0
      ? pending
      : (Number(atlasPassivesAward.value?.pendingAwardPoints) || 0) + points
    if (nextPending <= 0) return false
    atlasPassivesAward.value = {
      pendingAwardPoints: nextPending,
      lastAwardAt: String(payload.lastAwardAt || payload.receivedAt || new Date().toISOString()),
      lastAwardLogTime: awardLogTime || atlasPassivesAward.value?.lastAwardLogTime || ''
    }
    return true
  }

  async function syncAtlasPassivesCacheFromMain({ cacheImpl = null } = {}) {
    await hydratePersistedState()
    try {
      const invokeCache = typeof cacheImpl === 'function'
        ? cacheImpl
        : () => electronApi.challenges?.getAtlasPassivesCache?.()
      const res = await invokeCache()
      if (!res?.ok || !res.data) return false
      const cache = res.data
      if (cache.gameState) {
        atlasClientGameState.value = String(cache.gameState)
      }
      if (cache.latestSnapshot?.data) {
        const rev = Number(cache.latestSnapshot.revision) || 0
        if (!(rev > 0 && rev === lastAppliedLiveRevision)) {
          const applyRes = applyAtlasPassivesSnapshot(cache.latestSnapshot.data, { source: 'log' })
          if (applyRes.applied && rev > 0) {
            lastAppliedLiveRevision = rev
          }
        }
      }
      if (Number(cache.pendingAwardPoints) > 0) {
        recordAtlasPassivesAwarded({
          pendingAwardPoints: cache.pendingAwardPoints,
          lastAwardAt: cache.lastAwardAt,
          lastAwardLogTime: cache.lastAwardLogTime
        })
      }
      return true
    } catch {
      return false
    }
  }

  function setAtlasCategoryCurrent(categoryKey, value) {
    const key = String(categoryKey || '').trim()
    if (!Object.prototype.hasOwnProperty.call(ATLAS_CATEGORY_MAX, key)) return
    if (!stateHydrated) dirtyAtlasCategoriesBeforeHydrate.add(key)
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
    const nowIso = new Date().toISOString()
    atlasProgress.value = {
      ...prev,
      hasData: true,
      source: 'manual',
      updatedAt: nowIso,
      manualUpdatedAt: nowIso,
      totalPoints: nextTotal,
      allocatedPoints: prev.allocatedPoints ?? nextTotal,
      categories: nextCats
    }
    persistState('atlasProgress')
  }

  function toggleMavenGroupCompleted(groupId, nextCompleted = null) {
    const group = findMavenInvitationGroup(groupId)
    if (!group) return
    const prev = atlasProgress.value || emptyAtlasProgress()
    const curDone = Boolean(prev.completedMavenGroups?.[group.id])
    const targetDone = typeof nextCompleted === 'boolean' ? nextCompleted : !curDone
    const nowIso = new Date().toISOString()
    const nextCompletedGroups = {
      ...(prev.completedMavenGroups || {}),
      [group.id]: targetDone
    }
    const nextManualGroups = {
      ...(prev.manualCompletedMavenGroups || {}),
      [group.id]: {
        completed: targetDone,
        updatedAt: nowIso
      }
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
      updatedAt: nowIso,
      manualUpdatedAt: nowIso,
      totalPoints: nextTotal,
      categories: nextCats,
      completedMavenGroups: nextCompletedGroups,
      manualCompletedMavenGroups: nextManualGroups
    }
    persistState('atlasProgress')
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
      updatedAt: new Date().toISOString(),
      witnessedMavenTargets: nextMap
    }
    persistState('atlasProgress')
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
    // 仅保存偏好本身，严禁私自改写已锁定的波次与异界天赋盘；需应用新偏好时由用户点击「重排顺序」并确认
    persistState('preferences')
  }

  function clearMechanicPreferences() {
    preferredMechanics.value = []
    excludedMechanics.value = []
    persistState('preferences')
  }

  function replanWaveOrder() {
    regenerateAndLockPlan({ persist: true })
    return [...pinnedWaveOrder.value]
  }

  async function requestReplanOrder({ confirmImpl = null, l1Impl = null, skipAutoMarketLoad = false } = {}) {
    if (typeof confirmImpl === 'function') {
      const confirmed = await confirmImpl()
      if (!confirmed) {
        return { ok: false, cancelled: true, replanned: false }
      }
    }
    if (!skipAutoMarketLoad && (typeof l1Impl === 'function' || Object.keys(subItemL1Prices.value || {}).length === 0)) {
      await loadSubItemL1Prices({ force: Boolean(l1Impl), l1Impl })
    }
    const waveOrder = replanWaveOrder()
    return { ok: true, cancelled: false, replanned: true, waveOrder }
  }

  async function syncFromOfficial({ interactive = true, syncImpl = null } = {}) {
    if (syncing.value) return { ok: false, code: 'IN_FLIGHT' }
    syncing.value = true
    syncError.value = ''
    needsLoginPrompt.value = false
    syncStatusText.value = currentServer.id === 'international' ? '验证中...' : '同步中...'

    try {
      await hydratePersistedState()
      const invokeSync = typeof syncImpl === 'function'
        ? syncImpl
        : (opts) => electronApi.challenges.sync(opts)

      const res = await invokeSync({
        serverMode: currentServer.id,
        interactive: Boolean(interactive),
        catalog: catalog.value ? safeClone(catalog.value) : null
      })

      if (res?.ok) {
        const prevSeasonTag = normalizeSeasonTag(syncedSeason.value?.label || syncedSeason.value?.value)
        const nextSeasonObj = res.season ? { value: res.season.value || '', label: res.season.label || '' } : null
        const nextSeasonTag = normalizeSeasonTag(nextSeasonObj?.label || nextSeasonObj?.value)
        const seasonChanged = Boolean(prevSeasonTag && nextSeasonTag && prevSeasonTag !== nextSeasonTag)

        syncedAt.value = String(res.syncedAt || new Date().toISOString())
        syncedAccountName.value = String(res.accountName || '')
        syncedSeason.value = nextSeasonObj
        syncedData.value = {
          challenges: res.synced?.challenges ? safeClone(res.synced.challenges) : {},
          subItems: res.synced?.subItems ? safeClone(res.synced.subItems) : {},
          atlasPoints: Number.isFinite(Number(res.atlasPoints)) && Number(res.atlasPoints) > 0
            ? Number(res.atlasPoints)
            : (Number.isFinite(Number(res.synced?.atlasPoints)) && Number(res.synced.atlasPoints) > 0
                ? Number(res.synced.atlasPoints)
                : null)
        }
        // 仅在赛季切换或尚无有效锁定快照时重新生成并锁定；正常同步进度严格保留原锁定方案，零重排、零改内容、零换天赋盘
        if (seasonChanged || !isValidLockedPlanSnapshot(lockedPlan.value, catalog.value)) {
          regenerateAndLockPlan({ persist: false })
        }
        persistState('synced')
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

  async function loadBoardGroupIntoAtlasTree(group) {
    const atlasPlan = group?.atlasPlan || group?.atlasTree
    if (!atlasPlan?.allocatedNodeIds?.length) {
      return { ok: false, error: '该方案组无可用异界天赋盘' }
    }
    const primaryWave = Array.isArray(group?.waves) && group.waves.length > 0 ? group.waves[0] : null
    await atlasTreeStore.ensureLoaded()
    return atlasTreeStore.applyExternalPlan({
      name: `挑战 · ${group.title || group.titleCn || '刷图方案'}`,
      allocatedNodeIds: atlasPlan.allocatedNodeIds,
      variants: atlasPlan.variants || {},
      budget: atlasPlan.budget || effectiveAtlasBudget.value,
      customMapSetup: primaryWave ? buildWaveCustomMapSetup(primaryWave) : null,
      sourceLabel: `挑战跟跑 · 方案 ${group.order || 1}`
    })
  }

  async function openBoardGroupInAtlasOverlay(group) {
    const applied = await loadBoardGroupIntoAtlasTree(group)
    if (!applied?.ok) return applied
    await atlasTreeStore.openOverlay()
    return { ok: true, ...applied }
  }

  async function copyBoardGroupOfficialUrl(group) {
    const atlasPlan = group?.atlasPlan || group?.atlasTree
    const url = String(atlasPlan?.officialUrl || '').trim()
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

  function setAtlasPassivesAppliedCallback(callback = null) {
    atlasPassivesAppliedCallback = typeof callback === 'function' ? callback : null
  }

  function initGlobalAtlasPassivesListener({
    onAtlasPassivesSubscribe = null,
    onAtlasPassivesAwardedSubscribe = null,
    onClientSnapshotSubscribe = null,
    cacheImpl = null,
    stateApiOverride = null,
    storageOverride = null
  } = {}) {
    if (!unsubscribeAtlasPassives) {
      const subscribeAtlas = typeof onAtlasPassivesSubscribe === 'function'
        ? onAtlasPassivesSubscribe
        : (cb) => electronApi.challenges?.onAtlasPassivesUpdated?.(cb)
      const unsubAtlas = subscribeAtlas((payload) => {
        const data = payload?.data || payload
        const rev = Number(payload?.revision) || 0
        if (!data) return
        // 主动一键刷新进行中交由 refreshAtlasPassives() 统一以实时权威快照落地，避免被非 force 路径抢先拦截或半应用
        if (refreshingAtlasPassives.value) return
        void hydratePersistedState({ stateApiOverride, storageOverride }).then(() => {
          if (refreshingAtlasPassives.value) return
          if (rev > 0 && rev === lastAppliedLiveRevision) return
          const applyRes = applyAtlasPassivesSnapshot(data, { source: 'log' })
          if (applyRes.applied) {
            if (rev > 0) lastAppliedLiveRevision = rev
            atlasPassivesAppliedCallback?.(data)
          }
        })
      })
      if (typeof unsubAtlas === 'function') unsubscribeAtlasPassives = unsubAtlas
    }

    if (!unsubscribeAtlasPassivesAwarded) {
      const subscribeAward = typeof onAtlasPassivesAwardedSubscribe === 'function'
        ? onAtlasPassivesAwardedSubscribe
        : (cb) => electronApi.challenges?.onAtlasPassivesAwarded?.(cb)
      const unsubAward = subscribeAward((payload) => {
        if (!payload || typeof payload !== 'object') return
        void hydratePersistedState({ stateApiOverride, storageOverride }).then(() => {
          recordAtlasPassivesAwarded(payload)
        })
      })
      if (typeof unsubAward === 'function') unsubscribeAtlasPassivesAwarded = unsubAward
    }

    if (!unsubscribeClientSnapshot) {
      const subscribeClient = typeof onClientSnapshotSubscribe === 'function'
        ? onClientSnapshotSubscribe
        : (cb) => electronApi.clientEvents?.onSnapshot?.(cb)
      const unsubClient = subscribeClient((snapshot) => {
        if (snapshot && typeof snapshot === 'object' && snapshot.gameState) {
          atlasClientGameState.value = String(snapshot.gameState)
        }
      })
      if (typeof unsubClient === 'function') unsubscribeClientSnapshot = unsubClient
    }

    void hydratePersistedState({ stateApiOverride, storageOverride }).then(() => {
      void syncAtlasPassivesCacheFromMain({ cacheImpl })
    })

    return () => disposeGlobalAtlasPassivesListener()
  }

  function disposeGlobalAtlasPassivesListener() {
    if (typeof unsubscribeAtlasPassives === 'function') {
      unsubscribeAtlasPassives()
      unsubscribeAtlasPassives = null
    }
    if (typeof unsubscribeAtlasPassivesAwarded === 'function') {
      unsubscribeAtlasPassivesAwarded()
      unsubscribeAtlasPassivesAwarded = null
    }
    if (typeof unsubscribeClientSnapshot === 'function') {
      unsubscribeClientSnapshot()
      unsubscribeClientSnapshot = null
    }
  }

  function initMarketProgressListener({
    onProgressSubscribe = null,
    onAtlasPassivesSubscribe = null,
    onAtlasPassivesAwardedSubscribe = null,
    onAtlasPassivesApplied = null
  } = {}) {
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
    if (typeof onAtlasPassivesApplied === 'function') {
      setAtlasPassivesAppliedCallback(onAtlasPassivesApplied)
    }
    initGlobalAtlasPassivesListener({
      onAtlasPassivesSubscribe,
      onAtlasPassivesAwardedSubscribe
    })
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
    if (typeof unsubscribeLeagueChange === 'function') {
      unsubscribeLeagueChange()
      unsubscribeLeagueChange = null
    }
    // 页面卸载仅移除页面级提示回调，保留应用级 /atlaspassives 常驻监听，切页不丢日志事件
    atlasPassivesAppliedCallback = null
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
    subItemL1Prices.value = {}
    subItemL1LoadedServerId = ''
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
    refreshingAtlasPassives,
    atlasPassivesAward,
    atlasClientGameState,
    preferredMechanics,
    excludedMechanics,
    pinnedWaveOrder,
    lockedPlan,
    marketQueries,
    expandedKey,
    openMarketKeys,
    teleportingListingId,
    activeMarketServerId,
    subItemL1Prices,
    lang,
    itemPrices,
    plan,
    challenges,
    quickSteps,
    uncoveredTargets,
    boardGroups,
    waves,
    targetedWaves,
    summary,
    effectiveAtlasBudget,
    syncedAtlasPoints,
    atlasLogTotalPoints,
    hasSyncedPointsAhead,
    hasPendingAtlasAward,
    atlasProgressNeedsRefresh,
    manualOverrideCount,
    preferenceCount,
    hasPendingPreferenceChanges,
    hasPendingBudgetChange,
    hydratePersistedState,
    flushPendingPersist,
    ensureLoaded,
    loadSubItemL1Prices,
    toggleChallenge,
    toggleSubItem,
    resetChallengeOverride,
    resetSubItemOverride,
    resetAllManualOverrides,
    setAtlasBudget,
    resetAtlasBudget,
    applyAtlasPassivesSnapshot,
    scanAtlasPassivesFromLog,
    refreshAtlasPassives,
    copyAtlasPassivesCommand,
    recordAtlasPassivesAwarded,
    syncAtlasPassivesCacheFromMain,
    setAtlasCategoryCurrent,
    toggleMavenGroupCompleted,
    toggleMavenTargetWitnessed,
    getMissingMavenTargetIds,
    queryMavenGroupMissing,
    getMechanicPreference,
    setMechanicPreference,
    clearMechanicPreferences,
    reorderWaves,
    replanWaveOrder,
    requestReplanOrder,
    syncFromOfficial,
    loadBoardGroupIntoAtlasTree,
    openBoardGroupInAtlasOverlay,
    copyBoardGroupOfficialUrl,
    loadWaveIntoAtlasTree,
    openWaveInAtlasOverlay,
    copyWaveOfficialUrl,
    setAtlasPassivesAppliedCallback,
    initGlobalAtlasPassivesListener,
    disposeGlobalAtlasPassivesListener,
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
