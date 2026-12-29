/**
 * 全站统一的游戏客户端实际生效语言判定真源。
 *
 * 判定优先级（与 LocalizationService / CraftingDataRepository / GameLocalizationSettings 严格对齐）：
 * 1. 若调用方显式指定了国服（serverId === 'cn'），恒锁定简体中文（zh-CN），绝不受外部或历史英文状态污染；
 * 2. 若调用方显式指定了有效语言（zh-CN / zh-TW / en），直接采用；
 * 3. 默认国服（cn）恒为简体中文（zh-CN）；
 * 4. 国际服（international）综合受管汉化状态、production_Config.ini 配置语言与运行时可观测信号判定：
 *    - 受管官方繁体（mode === 'traditional' 或 scan.applied && scan.mode === 'traditional'）→ 'zh-TW'
 *    - 受管简体有效（mode === 'simplified' 且 mappingState !== 'unavailable'，或 resourceVersion/mappingState === 'active'）→ 'zh-CN'
 *    - production_Config.ini 明确配置为 zh-TW / zh-CN → 分别返回 'zh-TW' / 'zh-CN'
 *    - 运行时可观测语言信号（observedLanguage / status.observedLanguage）→ 直接采用
 *    - 检出第三方汉化补丁信号（thirdPartyPatchSignals 非空，如覆写英文原位的第三方简中包）→ 'zh-CN'
 *    - 未启用汉化且无中文配置/第三方/观测信号 → 'en'
 */

export const GAME_LANGUAGES = Object.freeze(['zh-CN', 'zh-TW', 'en'])

export const GAME_LANGUAGE_LABELS = Object.freeze({
  'zh-CN': '简体中文',
  'zh-TW': '繁体中文',
  en: 'English'
})

export function normalizeGameLanguage(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw) return ''
  if (raw === 'zh-cn' || raw === 'zh_cn' || raw === 'zh-hans' || raw === 'cn' || raw === 'simplified') {
    return 'zh-CN'
  }
  if (raw === 'zh-tw' || raw === 'zh_tw' || raw === 'zh-hant' || raw === 'tw' || raw === 'traditional') {
    return 'zh-TW'
  }
  if (raw === 'en' || raw === 'en-us' || raw === 'en_us' || raw === 'english') {
    return 'en'
  }
  return ''
}

function unwrapLocalizationStatus(input) {
  if (!input || typeof input !== 'object') return null
  if (input.data && typeof input.data === 'object' && ('mode' in input.data || 'mappingState' in input.data || 'scan' in input.data || 'supported' in input.data)) {
    return input.data
  }
  return input
}

export function resolveEffectiveGameLanguage({
  serverId,
  localizationStatus = null,
  explicitLanguage = '',
  observedLanguage = ''
} = {}) {
  const hasExplicitServer = typeof serverId === 'string' && serverId.trim().length > 0
  const normalizedServer = (hasExplicitServer ? serverId : 'cn').trim().toLowerCase()
  if (hasExplicitServer && (normalizedServer === 'cn' || normalizedServer === 'zh-cn')) {
    return 'zh-CN'
  }

  const explicit = normalizeGameLanguage(explicitLanguage)
  if (explicit) return explicit

  if (normalizedServer === 'cn' || normalizedServer === 'zh-cn') {
    return 'zh-CN'
  }

  if (normalizedServer === 'international') {
    const status = unwrapLocalizationStatus(localizationStatus)
    const normalizedObserved = normalizeGameLanguage(observedLanguage || status?.observedLanguage)
    if (!status) return normalizedObserved || 'en'

    const statusExplicit = normalizeGameLanguage(status.displayLanguage || status.preferredGameLanguage)
    if (statusExplicit) return statusExplicit

    const mappingUnavailable = status.mappingState === 'unavailable'
    const appliedMode = status.mode || (status.scan?.applied ? status.scan?.mode : null)
    const hasActiveDict = Boolean(status.resourceVersion) || status.mappingState === 'active'

    if (appliedMode === 'traditional') {
      return 'zh-TW'
    }
    if (!mappingUnavailable && (appliedMode === 'simplified' || hasActiveDict)) {
      return 'zh-CN'
    }

    const clientDict = status.clientDictionary && typeof status.clientDictionary === 'object'
      ? status.clientDictionary
      : null
    if (clientDict?.isEnglishOriginal === false) {
      const detectedLang = normalizeGameLanguage(clientDict.detectedLanguage)
      if (detectedLang === 'zh-TW' || detectedLang === 'zh-CN') {
        return detectedLang
      }
      if (String(clientDict.detectedSlot || '').toLowerCase() === 'traditional chinese') {
        return 'zh-TW'
      }
      return 'zh-CN'
    }

    const rawConfigLanguage = typeof status.configLanguage === 'string' && status.configLanguage.trim()
      ? status.configLanguage.trim()
      : (typeof status.scan?.configLanguage === 'string' ? status.scan.configLanguage.trim() : '')
    const configLang = normalizeGameLanguage(rawConfigLanguage)
    if (configLang === 'zh-TW' || configLang === 'zh-CN') {
      return configLang
    }

    if (normalizedObserved) {
      return normalizedObserved
    }

    if (clientDict?.isEnglishOriginal === true) {
      return 'en'
    }

    const thirdPartySignals = Array.isArray(status.thirdPartyPatchSignals) && status.thirdPartyPatchSignals.length
      ? status.thirdPartyPatchSignals
      : (Array.isArray(status.scan?.thirdPartyPatchSignals) ? status.scan.thirdPartyPatchSignals : [])
    if (thirdPartySignals.some(signal => typeof signal === 'string' && signal.trim())) {
      return 'zh-CN'
    }

    return 'en'
  }

  return 'zh-CN'
}

export function isChineseGameLanguage(language) {
  const norm = normalizeGameLanguage(language)
  return norm === 'zh-CN' || norm === 'zh-TW'
}

export function gameLanguageLabel(language) {
  const norm = normalizeGameLanguage(language) || 'zh-CN'
  return GAME_LANGUAGE_LABELS[norm] || norm
}
