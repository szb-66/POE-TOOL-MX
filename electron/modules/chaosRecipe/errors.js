export const CHAOS_ERROR_CODES = Object.freeze({
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  NO_LEAGUE: 'NO_LEAGUE',
  API_INCOMPATIBLE: 'API_INCOMPATIBLE',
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
  NETWORK_ERROR: 'NETWORK_ERROR'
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
