import {
  DEFAULT_BROWSER_NOT_FOUND_CODE,
  DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
  isDefaultBrowserNotFoundError
} from '../window/externalLinks.js'

export const CHAOS_ERROR_CODES = Object.freeze({
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  NO_LEAGUE: 'NO_LEAGUE',
  API_INCOMPATIBLE: 'API_INCOMPATIBLE',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  STASH_NOT_FOUND: 'STASH_NOT_FOUND',
  RATE_LIMITED: 'RATE_LIMITED',
  UNSUPPORTED_TAB: 'UNSUPPORTED_TAB',
  CALIBRATION_REQUIRED: 'CALIBRATION_REQUIRED',
  ITEM_MISMATCH: 'ITEM_MISMATCH',
  INVENTORY_FULL: 'INVENTORY_FULL',
  GAME_NOT_FOREGROUND: 'GAME_NOT_FOREGROUND',
  CLIPBOARD_CAPTURE_EMPTY: 'CLIPBOARD_CAPTURE_EMPTY',
  INTERFACE_LOST: 'INTERFACE_LOST',
  AUTOMATION_RUNNING: 'AUTOMATION_RUNNING',
  INVALID_REQUEST: 'INVALID_REQUEST',
  QUERY_TOO_COMPLEX: 'QUERY_TOO_COMPLEX',
  NETWORK_ERROR: 'NETWORK_ERROR',
  PLAYER_NOT_IN_LEAGUE: 'PLAYER_NOT_IN_LEAGUE',
  HIDEOUT_TRAVEL_PRECONDITION: 'HIDEOUT_TRAVEL_PRECONDITION',
  LISTING_UNAVAILABLE: 'LISTING_UNAVAILABLE',
  MARKET_PRICE_UNAVAILABLE: 'MARKET_PRICE_UNAVAILABLE',
  DEFAULT_BROWSER_NOT_FOUND: DEFAULT_BROWSER_NOT_FOUND_CODE
})

export class ChaosRecipeError extends Error {
  constructor(code, message, details = {}, options = undefined) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ChaosRecipeError'
    this.code = code
    this.details = details
  }

  toJSON() {
    return { code: this.code, message: this.message, details: this.details }
  }
}

export function serializeChaosError(error) {
  if (error instanceof ChaosRecipeError) return error.toJSON()
  if (isDefaultBrowserNotFoundError(error)) {
    return {
      code: CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND,
      message: DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
      details: {}
    }
  }
  return {
    code: CHAOS_ERROR_CODES.NETWORK_ERROR,
    message: error?.message || '国服混沌配方服务发生未知错误',
    details: {}
  }
}

const RESOURCE_NOT_FOUND_MESSAGE_RE = /resource\s+not\s+found|未找到资源|资源不存在/i

function parseNumericApiErrorCode(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const num = Number(trimmed)
    return Number.isFinite(num) ? num : undefined
  }
  return undefined
}

function formatOfficialSiteLabel(serverLabel = '官网') {
  const label = String(serverLabel || '').trim() || '官网'
  return label.endsWith('官网') ? label : `${label}官网`
}

export function parsePoeApiErrorPayload(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  try {
    const parsed = JSON.parse(text)
    const err = parsed?.error
    if (!err || typeof err !== 'object') return null
    const code = parseNumericApiErrorCode(err.code)
    const message = typeof err.message === 'string' ? err.message.trim() : ''
    if (code === undefined && !message) return null
    return { code, message }
  } catch {
    return null
  }
}

export function isStashResourceNotFoundSignal({ apiErrorCode, apiErrorMessage } = {}) {
  const code = parseNumericApiErrorCode(apiErrorCode)
  if (code === 1) return true
  const message = typeof apiErrorMessage === 'string' ? apiErrorMessage.trim() : ''
  return Boolean(message && RESOURCE_NOT_FOUND_MESSAGE_RE.test(message))
}

export function isStashNotFoundHttpError(error) {
  if (!error || error.code === CHAOS_ERROR_CODES.STASH_NOT_FOUND) return false
  if (error.details?.status !== 404) return false
  return isStashResourceNotFoundSignal({
    apiErrorCode: error.details?.apiErrorCode,
    apiErrorMessage: error.details?.apiErrorMessage
  })
}

export function createStashNotFoundError({ serverLabel = '官网', league = '', tab = null, apiErrorCode, apiErrorMessage } = {}) {
  const message = tab
    ? `未找到「${league}」赛季的仓库页「${tab?.name || tab?.index}」，可能仓库页已变动或当前赛季无仓库数据，请刷新仓库页列表后重试`
    : `未找到当前账号在「${league}」赛季的${serverLabel}仓库数据，请确认已在该赛季创建角色并开启仓库，或切换正确赛季后重试`
  return new ChaosRecipeError(
    CHAOS_ERROR_CODES.STASH_NOT_FOUND,
    message,
    {
      status: 404,
      league,
      ...(tab ? { tabIndex: tab?.index } : {}),
      ...(apiErrorCode !== undefined ? { apiErrorCode } : {}),
      ...(apiErrorMessage ? { apiErrorMessage } : {})
    }
  )
}

export function assertNoStashPayloadError(payload, { serverLabel = '官网', league = '', tab = null } = {}) {
  const err = payload?.error
  if (!err || typeof err !== 'object') return
  const code = parseNumericApiErrorCode(err.code)
  const message = typeof err.message === 'string' ? err.message.trim() : ''
  if (isStashResourceNotFoundSignal({ apiErrorCode: code, apiErrorMessage: message })) {
    throw createStashNotFoundError({ serverLabel, league, tab, apiErrorCode: code, apiErrorMessage: message })
  }
  if (code === 6 || /forbidden|private|hidden|隐私|隐藏/i.test(message)) {
    throw new ChaosRecipeError('ACCESS_DENIED', `${formatOfficialSiteLabel(serverLabel)}拒绝访问仓库接口，请重新登录或检查会话状态`, {
      status: 403,
      ...(code !== undefined ? { apiErrorCode: code } : {}),
      ...(message ? { apiErrorMessage: message } : {})
    })
  }
}

export function isUpstreamHttpUnavailableStatus(status) {
  const code = Number(status)
  return Number.isInteger(code) && code >= 500 && code < 600
}

export function resolveOfficialHttpErrorCode(status) {
  return isUpstreamHttpUnavailableStatus(status)
    ? CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE
    : CHAOS_ERROR_CODES.API_INCOMPATIBLE
}

export const HIDEOUT_EXPECTED_ERROR_CODES = Object.freeze(new Set([
  CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
  CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
  CHAOS_ERROR_CODES.LISTING_UNAVAILABLE
]))

const HIDEOUT_NON_BUSINESS_ERROR_CODES = new Set([
  CHAOS_ERROR_CODES.RATE_LIMITED,
  'TRADE_RATE_LIMITED',
  CHAOS_ERROR_CODES.SESSION_EXPIRED,
  CHAOS_ERROR_CODES.UNAUTHENTICATED,
  'TRADE_UNAUTHENTICATED',
  'ACCESS_DENIED',
  'CANCELLED',
  'CANCELED',
  CHAOS_ERROR_CODES.UPSTREAM_UNAVAILABLE,
  CHAOS_ERROR_CODES.NETWORK_ERROR
])

const HIDEOUT_PLAYER_NOT_IN_LEAGUE_PATTERNS = [
  /\byou\s+must\s+be\s+online\s+in\s+the\s+same\s+league\b/i,
  /\bmust\s+be\s+(?:logged\s+in|online)\b.{0,40}\bsame\s+league\b/i,
  /\byou\s+must\s+be\s+(?:online|in[- ]game)\b.{0,60}\b(?:secure|purchase|buy|travel|hideout|whisper)\b/i,
  /\bnot\s+online\s+in\s+the\s+same\s+league\b/i,
  /\byou\s+are\s+not\s+(?:currently\s+)?(?:online|in[- ]game)\b/i,
  /必须(?:在游戏内)?(?:登录|在线).{0,20}(?:同(?:一)?赛季|相同赛季)|(?:当前角色)?未在(?:游戏内)?在线|未进入同(?:一)?赛季/i
]

const HIDEOUT_LISTING_RESERVED_PATTERNS = [
  /\b(?:currently\s+being\s+purchased|already\s+(?:been\s+)?secured|currently\s+reserved|item\s+is\s+reserved)\b/i,
  /正在被(?:其他玩家)?购买|已被锁定|正在交易中/i
]

const HIDEOUT_LISTING_SOLD_PATTERNS = [
  /\b(?:item|listing)\s+(?:is\s+)?no\s+longer\s+(?:available|listed|exists?)\b/i,
  /\bno\s+longer\s+available(?:\s+for\s+purchase)?\b/i,
  /\b(?:item|listing)\s+(?:is\s+)?(?:not\s+available|unavailable|not\s+found)\b/i,
  /\b(?:item|listing)\s+(?:has\s+)?already\s+(?:been\s+)?sold\b/i,
  /\blisting\s+(?:was\s+)?not\s+found\b/i,
  /\bcannot\s+be\s+(?:secured|purchased)\b/i,
  /(?:该)?(?:道具|物品|商品|挂单)(?:已)?(?:不可用|不再可用|已售出|已下架|已失效|不存在)|已下架/i
]

const HIDEOUT_SELLER_OFFLINE_PATTERNS = [
  /\b(?:seller|player|target\s+player|account)\s+is\s+(?:currently\s+)?(?:not\s+online|offline)\b/i,
  /卖家(?:当前)?不在线|对方(?:当前)?不在线|玩家(?:当前)?不在线/i
]

const HIDEOUT_AREA_UNAVAILABLE_PATTERNS = [
  /\b(?:hideout|area|instance)\s+is\s+full\b/i,
  /\bcannot\s+(?:travel\s+to|enter|join)\s+(?:this\s+|the\s+)?hideout\b/i,
  /\byou\s+do\s+not\s+have\s+permission\s+to\s+(?:enter|travel|visit)\b/i,
  /藏身处已满|区域已满|无法进入(?:该|卖家)?藏身处|不允许进入藏身处/i
]

export function isExpectedHideoutTravelError(error) {
  return Boolean(error && HIDEOUT_EXPECTED_ERROR_CODES.has(String(error.code || '').trim()))
}

/**
 * 识别 `/api/trade/whisper`（前往卖家藏身处 / 异步市集购买）返回的明确预期业务拒绝（HTTP 400/404），
 * 转换为准确的业务错误码与中文用户提示。
 * 对未识别的普通 HTTP 400/404、令牌过期、5xx、网络错误等一律返回 null，确保真实故障不被误吞。
 */
export function classifyHideoutTravelError(error) {
  if (!error || typeof error !== 'object') return null
  const rawCode = String(error.code || '').trim()
  if (HIDEOUT_EXPECTED_ERROR_CODES.has(rawCode)) {
    return {
      code: rawCode,
      message: String(error.message || '').trim() || '当前无法前往卖家藏身处',
      reason: String(error.details?.hideoutPrecondition || rawCode.toLowerCase()),
      details: error.details && typeof error.details === 'object' ? { ...error.details } : {}
    }
  }
  if (error.name === 'AbortError' || HIDEOUT_NON_BUSINESS_ERROR_CODES.has(rawCode)) {
    return null
  }

  const rawStatus = error?.details?.status ?? error?.status
  const status = rawStatus === undefined || rawStatus === null || rawStatus === '' ? null : Number(rawStatus)
  if (status !== null && Number.isFinite(status) && status !== 400 && status !== 404) {
    return null
  }

  const officialMessage = String(
    error?.details?.officialMessage ||
    error?.details?.apiErrorMessage ||
    ''
  ).trim()
  const message = String(error?.message || '').trim()
  const combined = [officialMessage, message].filter(Boolean).join('\n')
  if (!combined) return null

  const buildResult = (code, friendlyMessage, reason) => ({
    code,
    message: friendlyMessage,
    reason,
    details: {
      ...(error.details && typeof error.details === 'object' ? error.details : {}),
      ...(status !== null && Number.isFinite(status) ? { status } : {}),
      ...(officialMessage ? { officialMessage } : {}),
      hideoutPrecondition: reason
    }
  })

  if (HIDEOUT_PLAYER_NOT_IN_LEAGUE_PATTERNS.some((re) => re.test(combined))) {
    return buildResult(
      CHAOS_ERROR_CODES.PLAYER_NOT_IN_LEAGUE,
      '需要先在游戏内登录并进入同赛季角色，才能直接前往卖家藏身处',
      'player_not_in_league'
    )
  }
  if (HIDEOUT_LISTING_RESERVED_PATTERNS.some((re) => re.test(combined))) {
    return buildResult(
      CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      '该挂单正在被其他玩家购买或已被锁定，请尝试其他挂单',
      'listing_reserved'
    )
  }
  if (HIDEOUT_LISTING_SOLD_PATTERNS.some((re) => re.test(combined))) {
    return buildResult(
      CHAOS_ERROR_CODES.LISTING_UNAVAILABLE,
      '该挂单已售出或已下架，请重新搜索后选择其他挂单',
      'listing_sold_or_removed'
    )
  }
  if (HIDEOUT_SELLER_OFFLINE_PATTERNS.some((re) => re.test(combined))) {
    return buildResult(
      CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
      '卖家当前不在线，暂时无法前往其藏身处',
      'seller_offline'
    )
  }
  if (HIDEOUT_AREA_UNAVAILABLE_PATTERNS.some((re) => re.test(combined))) {
    return buildResult(
      CHAOS_ERROR_CODES.HIDEOUT_TRAVEL_PRECONDITION,
      '暂时无法进入该卖家藏身处（目标区域已满或卖家限制访问），请稍后重试或选择其他挂单',
      'hideout_unavailable'
    )
  }
  return null
}

export function toHideoutTravelChaosError(error) {
  if (error instanceof ChaosRecipeError && isExpectedHideoutTravelError(error)) {
    return error
  }
  const classified = classifyHideoutTravelError(error)
  if (!classified) return null
  return new ChaosRecipeError(classified.code, classified.message, classified.details, { cause: error })
}

export function isRecoverableHideoutTokenError(error) {
  if (!error || typeof error !== 'object') return false
  if (classifyHideoutTravelError(error)) return false
  const rawStatus = error?.details?.status ?? error?.status
  const status = rawStatus === undefined || rawStatus === null || rawStatus === '' ? null : Number(rawStatus)
  if (status !== null && Number.isFinite(status) && status > 0) {
    return status === 400 || status === 404
  }
  return error.code === CHAOS_ERROR_CODES.API_INCOMPATIBLE
}
