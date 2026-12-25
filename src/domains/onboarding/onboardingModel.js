import { availableFeatureCatalog } from '../../features/featureCatalog.js'

export const ONBOARDING_STORAGE_KEY = 'onboarding:v1'
export const ONBOARDING_STORAGE_VERSION = 1

/**
 * 全新安装默认仅将过期赛季收纳在侧边栏「更多」中，
 * 其余当前区服支持的常规功能模块均默认在侧边栏展示。
 */
export const DEFAULT_COLLAPSED_FEATURE_IDS = Object.freeze(['puzzle'])

const DEFAULT_COLLAPSED_SET = new Set(DEFAULT_COLLAPSED_FEATURE_IDS)

export const PLAYSTYLE_PACKS = Object.freeze([
  Object.freeze({
    id: 'daily-farming',
    title: '日常刷图推荐',
    badge: '默认推荐',
    description: '悬停查价、极速存仓、战斗喝药、洗图与刷图计时，覆盖日常刷图全链路',
    defaultSelected: true,
    featureIds: Object.freeze(['price-check', 'bag', 'combat', 'map', 'map-tracker', 'tools', 'pob-export'])
  }),
  Object.freeze({
    id: 'equipment-crafting',
    title: '装备打造',
    badge: '做装进阶',
    description: '自动洗词缀做装、做装模拟估算与商城/地图搜索正则生成',
    defaultSelected: false,
    featureIds: Object.freeze(['items', 'craft-planner', 'regex'])
  }),
  Object.freeze({
    id: 'trade-and-mechanics',
    title: '交易与特色玩法',
    badge: '搬砖/玩法',
    description: '浮士德通货市集、混沌配方、高价底材、仓库资产盘点、圣所与开荒剧情',
    defaultSelected: false,
    featureIds: Object.freeze(['faustus', 'recipe', 'valuable-bases', 'stash-valuation', 'sanctum', 'story'])
  })
])

export const DEFAULT_PLAYSTYLE_PACK_IDS = Object.freeze(
  PLAYSTYLE_PACKS.filter(pack => pack.defaultSelected).map(pack => pack.id)
)

const VALID_PACK_ID_SET = new Set(PLAYSTYLE_PACKS.map(pack => pack.id))

const EXISTING_USER_DIRECT_KEYS = Object.freeze([
  'featureModules:v1',
  'poeCnAccountSettings',
  'server:international:poeCnAccountSettings',
  'poeAccountSettings',
  'server:international:poeAccountSettings',
  'bagSettings',
  'server:international:bagSettings',
  'chaosRecipeSettings',
  'server:international:chaosRecipeSettings',
  'priceCheckSettings',
  'server:international:priceCheckSettings',
  'stashPickupSettings',
  'server:international:stashPickupSettings',
  'junfengHighlightSettings',
  'server:international:junfengHighlightSettings',
  'mapTrackerSettings',
  'server:international:mapTrackerSettings',
  'interfaceDetectionSettings',
  'server:international:interfaceDetectionSettings'
])

const EXISTING_USER_PRESET_KEYS = Object.freeze([
  'itemPresets',
  'essencePresets',
  'harvestPresets',
  'mapPresets',
  'chartPresets',
  'heistPresets',
  'storyGuide:v1',
  'vendorRegexPresets',
  'mapRegexPresets',
  'beastRegexPresets'
])

const SETTINGS_KEYS = Object.freeze([
  'settings',
  'server:international:settings'
])

function safeParseJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function hasConfiguredCoordinate(point) {
  return Boolean(point && typeof point === 'object' && Number.isFinite(point.x) && Number.isFinite(point.y))
}

function hasConfiguredSettingsObject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  if (data.globalShortcuts && typeof data.globalShortcuts === 'object' && Object.keys(data.globalShortcuts).length > 0) {
    return true
  }
  if (typeof data.windowCloseBehavior === 'string' && data.windowCloseBehavior.trim().length > 0) {
    return true
  }
  if (data.windowClosePromptSuppressed === true) return true
  if (typeof data.shortcutScopeEnabled === 'boolean') return true
  if (typeof data.operationTimingVersion === 'number' || typeof data.operationDelayMs === 'number' || typeof data.timingMode === 'string') return true
  if (typeof data.updateMode === 'string' && data.updateMode.trim().length > 0) return true
  if (data.combatAssist && typeof data.combatAssist === 'object' && Object.keys(data.combatAssist).length > 0) return true
  if (data.overlaySettings && typeof data.overlaySettings === 'object' && Object.keys(data.overlaySettings).length > 0) return true
  if (data.stashTabSelection && typeof data.stashTabSelection === 'object' && Object.keys(data.stashTabSelection).length > 0) return true
  if (hasConfiguredCoordinate(data.itemPosition)) return true
  if (data.currencyPositions && typeof data.currencyPositions === 'object') {
    if (Object.values(data.currencyPositions).some(hasConfiguredCoordinate)) return true
  }
  return false
}

function hasNonEmptyPresetValue(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false
  const parsed = safeParseJson(raw)
  if (Array.isArray(parsed)) return parsed.length > 0
  if (parsed && typeof parsed === 'object') return Object.keys(parsed).length > 0
  return false
}

/**
 * 检测本地存储中是否存在老用户历史配置痕迹。
 * 若命中则静默跳过新手向导，绝不打扰或覆盖现有侧边栏配置。
 */
export function detectExistingUserProfile(storage) {
  if (!storage || typeof storage.getItem !== 'function') return false

  for (const key of EXISTING_USER_DIRECT_KEYS) {
    const raw = storage.getItem(key)
    if (typeof raw === 'string' && raw.trim().length > 0) return true
  }

  for (const key of EXISTING_USER_PRESET_KEYS) {
    if (hasNonEmptyPresetValue(storage.getItem(key))) return true
  }

  for (const key of SETTINGS_KEYS) {
    const parsed = safeParseJson(storage.getItem(key))
    if (hasConfiguredSettingsObject(parsed)) return true
  }

  return false
}

export function createEmptyOnboardingState() {
  return {
    version: ONBOARDING_STORAGE_VERSION,
    completed: false,
    completedAt: null,
    skippedReason: '',
    selectedPackIds: []
  }
}

export function normalizeOnboardingState(value) {
  if (!value || typeof value !== 'object' || value.version !== ONBOARDING_STORAGE_VERSION) {
    return createEmptyOnboardingState()
  }
  const selectedPackIds = Array.isArray(value.selectedPackIds)
    ? [...new Set(value.selectedPackIds.filter(id => typeof id === 'string' && VALID_PACK_ID_SET.has(id)))]
    : []
  const skippedReason = ['existing-user', 'user-skipped', 'completed'].includes(value.skippedReason)
    ? value.skippedReason
    : ''
  return {
    version: ONBOARDING_STORAGE_VERSION,
    completed: value.completed === true,
    completedAt: typeof value.completedAt === 'string' && value.completedAt.trim() ? value.completedAt : null,
    skippedReason,
    selectedPackIds
  }
}

export function onboardingStorageKeyForServer(serverId = 'cn') {
  return serverId && serverId !== 'cn'
    ? `server:${serverId}:${ONBOARDING_STORAGE_KEY}`
    : ONBOARDING_STORAGE_KEY
}

export function readOnboardingState(storage, { serverId = null } = {}) {
  if (!storage || typeof storage.getItem !== 'function') return createEmptyOnboardingState()
  const keys = [ONBOARDING_STORAGE_KEY]
  if (serverId) {
    const scopedKey = onboardingStorageKeyForServer(serverId)
    if (!keys.includes(scopedKey)) keys.push(scopedKey)
  }
  let fallback = null
  for (const key of keys) {
    try {
      const raw = storage.getItem(key)
      if (raw == null) continue
      const normalized = normalizeOnboardingState(JSON.parse(raw))
      if (normalized.completed) return normalized
      if (!fallback) fallback = normalized
    } catch {
      // 忽略损坏的持久化项，继续回退检查其余键
    }
  }
  return fallback || createEmptyOnboardingState()
}

export function saveOnboardingState(state, storage, { serverIds = null } = {}) {
  if (!storage || typeof storage.setItem !== 'function') return false
  const normalized = normalizeOnboardingState(state)
  const payload = JSON.stringify(normalized)
  const keys = new Set([ONBOARDING_STORAGE_KEY])
  if (Array.isArray(serverIds)) {
    for (const serverId of serverIds) {
      if (typeof serverId === 'string' && serverId.trim()) {
        keys.add(onboardingStorageKeyForServer(serverId.trim()))
      }
    }
  }
  try {
    for (const key of keys) {
      storage.setItem(key, payload)
    }
    return true
  } catch {
    return false
  }
}

function resolveFeatureSupported(feature, { capabilities = null, isSupported = null } = {}) {
  if (typeof isSupported === 'function') return Boolean(isSupported(feature.id))
  if (capabilities && Object.hasOwn(capabilities, feature.id)) {
    return capabilities[feature.id]?.available !== false
  }
  return true
}

export function collectFeatureIdsForPacks(selectedPackIds = DEFAULT_PLAYSTYLE_PACK_IDS) {
  const requested = new Set(Array.isArray(selectedPackIds) ? selectedPackIds : [])
  const enabled = new Set()
  for (const pack of PLAYSTYLE_PACKS) {
    if (!requested.has(pack.id)) continue
    for (const featureId of pack.featureIds) enabled.add(featureId)
  }
  return enabled
}

/**
 * 计算全新安装或恢复默认侧边栏时应收纳到「更多」中的功能 ID 列表。
 * 自动过滤当前区服不支持的功能，避免跨服残留无效禁用项。
 */
export function computeDefaultDisabledFeatureIds(
  catalog = availableFeatureCatalog(),
  options = {}
) {
  const disabled = []
  for (const feature of catalog) {
    if (!resolveFeatureSupported(feature, options)) continue
    if (DEFAULT_COLLAPSED_SET.has(feature.id)) disabled.push(feature.id)
  }
  return disabled
}

/**
 * 根据所选玩法包计算应禁用的功能 ID 列表。
 * 自动过滤当前区服不支持的功能，避免跨服残留无效禁用项。
 */
export function computeDisabledFeatureIdsForPacks(
  selectedPackIds = DEFAULT_PLAYSTYLE_PACK_IDS,
  catalog = availableFeatureCatalog(),
  options = {}
) {
  const enabledSet = collectFeatureIdsForPacks(selectedPackIds)
  const disabled = []
  for (const feature of catalog) {
    if (!resolveFeatureSupported(feature, options)) continue
    if (!enabledSet.has(feature.id)) disabled.push(feature.id)
  }
  return disabled
}

/**
 * 计算所选玩法包将在侧边栏展示的导航功能预览列表。
 */
export function computeEnabledNavigationPreview(
  selectedPackIds = DEFAULT_PLAYSTYLE_PACK_IDS,
  catalog = availableFeatureCatalog(),
  options = {}
) {
  const enabledSet = collectFeatureIdsForPacks(selectedPackIds)
  return catalog.filter(feature => (
    feature.navigation
    && Boolean(feature.route)
    && resolveFeatureSupported(feature, options)
    && enabledSet.has(feature.id)
  ))
}
