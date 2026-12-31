/**
 * Purpose: 国际服第三方词缀/汉化导致报错时，判断是否展示「流放助手自带游戏汉化」轻量提示的共享纯函数。
 * Inputs: serverId、LocalizationService.getStatus() 快照或主进程预计算的 ownLocalizationApplied、报错原因与错误码。
 * Outputs: 是否已纯净启用自带汉化、错误是否归因于第三方词缀/汉化兼容、以及统一的轻量中性提示文案。
 */

export const BUILTIN_LOCALIZATION_HINT_TEXT = '使用流放助手自带「游戏汉化」可大幅减少词缀兼容性出错'
export const BUILTIN_LOCALIZATION_LINK_LABEL = '前往游戏汉化'

export const THIRD_PARTY_AFFIX_ERROR_CODES = Object.freeze([
  'AFFIX_PATCH_UNSUPPORTED',
  'AFFIX_PATCH_SUSPECTED',
  'GREEN_COLOR_MASK',
  'LOCALIZATION_UNRESOLVED',
  'LOCALIZATION_HEADER_UNRESOLVED',
  'LOCALIZATION_AMBIGUOUS',
  'LOCALIZATION_TEMPLATE_INCOMPATIBLE',
  'LOCALIZATION_STATS_PARTIAL',
  'LOCALIZATION_LINES_IGNORED'
])

const THIRD_PARTY_AFFIX_ERROR_CODE_SET = new Set(THIRD_PARTY_AFFIX_ERROR_CODES)
const PARSE_FAILURE_STAGES = new Set(['parse', 'model', 'resolve'])

function unwrapLocalizationStatus(input) {
  if (!input || typeof input !== 'object') return null
  if (
    input.data
    && typeof input.data === 'object'
    && ('mode' in input.data || 'mappingState' in input.data || 'scan' in input.data || 'supported' in input.data)
  ) {
    return input.data
  }
  return input
}

function hasNonEmptySignalList(value) {
  return Array.isArray(value) && value.some(item => typeof item === 'string' && item.trim().length > 0)
}

/**
 * 精准判断当前国际服客户端是否已纯净启用「流放助手自带游戏汉化」（简体或受管繁体）。
 *
 * 刻意区别于 effectiveGameLanguage === 'zh-CN'：
 * - 仅缓存了只读查价词库（resourceVersion / readOnlyRevision）不代表已应用自带汉化；
 * - 检测到第三方补丁信号（thirdPartyPatchSignals）或外部还原（externalRevertDetected）视为未纯净启用；
 * - mappingState === 'unavailable' 或国服（supported !== true）均返回 false；
 * - 仅另一客户端启用（otherClientActive）不代表当前选中客户端已启用。
 */
export function isOwnBuiltinLocalizationApplied(localizationStatus) {
  const status = unwrapLocalizationStatus(localizationStatus)
  if (!status || status.supported !== true) return false
  if (status.serverId && String(status.serverId).trim().toLowerCase() !== 'international') return false
  if (status.mappingState === 'unavailable') return false
  if (status.scan?.externalRevertDetected === true) return false
  if (
    hasNonEmptySignalList(status.thirdPartyPatchSignals)
    || hasNonEmptySignalList(status.scan?.thirdPartyPatchSignals)
  ) {
    return false
  }
  const mode = status.mode || (status.scan?.applied === true ? status.scan?.mode : null)
  return mode === 'simplified' || mode === 'traditional'
}

/**
 * 判断错误码是否属于第三方词缀/汉化文本兼容类报错。
 * 刻意排除 LOCALIZATION_UNAVAILABLE（离线缺词库）、LOCALIZATION_CHANGED（资源刚切换）、
 * LOCALIZATION_HELPER_UNAVAILABLE / LOCALIZATION_OWNER_REQUIRED 等非词缀兼容错误。
 */
export function isThirdPartyAffixErrorCode(errorCode) {
  const normalized = String(errorCode || '').trim().toUpperCase()
  return Boolean(normalized && THIRD_PARTY_AFFIX_ERROR_CODE_SET.has(normalized))
}

/**
 * 统一判定是否应在报错信息或补丁提示下方展示「自带游戏汉化」轻量提示。
 *
 * 当 isErrorContext 为 true（报错卡片上下文）时：
 * - 明确归因于 affix_patch_suspected 或命中 THIRD_PARTY_AFFIX_ERROR_CODES 时展示；
 * - 仅当 failureStage 属于 parse/model/resolve 且存在 affixPatchHint 时才借用补丁线索；
 * - 若为市集查询/限流/网络/鉴权/条件过复杂等非解析报错，绝不在错误卡片误显（由顶部补丁条独立展示）。
 */
export function shouldShowBuiltinLocalizationHint({
  serverId = '',
  ownLocalizationApplied = null,
  localizationStatus = null,
  failureReason = '',
  failureStage = '',
  errorCode = '',
  hasAffixPatchHint = false,
  isErrorContext = false
} = {}) {
  if (String(serverId || '').trim().toLowerCase() !== 'international') return false
  if (ownLocalizationApplied === true) return false
  if (localizationStatus != null && isOwnBuiltinLocalizationApplied(localizationStatus)) return false

  if (String(failureReason || '').trim().toLowerCase() === 'affix_patch_suspected') return true
  if (isThirdPartyAffixErrorCode(errorCode)) return true

  if (hasAffixPatchHint === true) {
    if (!isErrorContext) return true
    const normalizedStage = String(failureStage || '').trim().toLowerCase()
    return PARSE_FAILURE_STAGES.has(normalizedStage)
  }
  return false
}

/**
 * 主窗口查价页（PriceCheckView）轻量提示判定：
 * 以当前 store.failure / store.error 为准，仅当 overlayState 处于 error 态且与当前报错同源时，
 * 才读取 overlayState 的 failureReason / failureStage / affixPatchHint，避免陈旧 overlayState 污染新报错。
 */
export function shouldShowPriceCheckViewLocalizationHint({
  serverId = '',
  localizationStatus = null,
  error = '',
  failure = null,
  overlayState = null
} = {}) {
  const currentErrorCode = String(failure?.failureCode || failure?.code || '').trim()
  const currentErrorMessage = String(failure?.message || error || '').trim()
  if (!currentErrorCode && !currentErrorMessage) return false

  const overlayErrorCode = String(overlayState?.error?.code || '').trim()
  const overlayErrorMessage = String(overlayState?.error?.message || '').trim()
  const overlayMatchesCurrentFailure = Boolean(
    overlayState?.status === 'error'
    && (
      (currentErrorCode && overlayErrorCode && currentErrorCode.toUpperCase() === overlayErrorCode.toUpperCase())
      || (!currentErrorCode && currentErrorMessage && overlayErrorMessage && currentErrorMessage === overlayErrorMessage)
    )
    && (!currentErrorMessage || !overlayErrorMessage || currentErrorMessage === overlayErrorMessage)
  )

  return shouldShowBuiltinLocalizationHint({
    serverId,
    localizationStatus,
    isErrorContext: true,
    errorCode: currentErrorCode || (overlayMatchesCurrentFailure ? overlayErrorCode : ''),
    failureReason: overlayMatchesCurrentFailure ? (overlayState?.failureReason || '') : '',
    failureStage: overlayMatchesCurrentFailure ? (overlayState?.failureStage || '') : '',
    hasAffixPatchHint: overlayMatchesCurrentFailure
      && Boolean(overlayState?.affixPatchHint?.message || overlayState?.model?.affixPatchHint?.message)
  })
}
