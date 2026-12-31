/**
 * Purpose: 查价失败 14 项低基数互斥子码与阶段分类纯函数（严格对齐双仓共享契约 v1.0，严禁携带物品原文）。
 */

export const PRICE_CHECK_FAILURE_STAGES = Object.freeze([
  'capture',
  'precondition',
  'parse',
  'model',
  'query',
  'catalog',
  'resolve',
  'unknown'
])

export const ALLOWED_PRICE_CHECK_FAILURE_STAGES = new Set(PRICE_CHECK_FAILURE_STAGES)

export const PRICE_CHECK_FAILURE_REASONS = Object.freeze([
  'clipboard_empty',
  'game_not_foreground',
  'server_mismatch',
  'unauthenticated',
  'session_expired',
  'league_missing',
  'unsupported_item',
  'affix_patch_suspected',
  'parse_failed',
  'query_too_complex',
  'trade_api_timeout',
  'trade_api_http_error',
  'network_error',
  'unknown'
])

export const ALLOWED_PRICE_CHECK_FAILURE_REASONS = new Set(PRICE_CHECK_FAILURE_REASONS)

const RICH_TEXT_TAG_PATTERN = /<\/?(?:color|size|b|i|u|font|span)(?:=[^>\r\n]{1,32})?>/i
const PATCH_HEADER_DECORATION_PATTERN = /[▲▽★☆◆◇■□●○]|【(?:T\d+|前|后|前缀|后缀|前\d+|后\d+|复合|大师|工艺|基底)[^】]{0,12}】|\[(?:T\d+|前T?\d*|后T?\d*|前缀|后缀)\]|《(?:前|后|前缀|后缀)》/u

export function normalizePriceCheckFailureStage(stage) {
  const raw = String(stage || '').trim().toLowerCase()
  if (ALLOWED_PRICE_CHECK_FAILURE_STAGES.has(raw)) return raw
  if (raw === 'identity') return 'model'
  if (raw === 'load-more' || raw === 'distribution' || raw === 'official') return 'query'
  return 'unknown'
}

export function isValidPriceCheckFailureStage(stage) {
  return typeof stage === 'string' && ALLOWED_PRICE_CHECK_FAILURE_STAGES.has(stage)
}

export function isValidPriceCheckFailureReason(reason) {
  return typeof reason === 'string' && ALLOWED_PRICE_CHECK_FAILURE_REASONS.has(reason)
}

/**
 * 检测物品剪贴板文本中是否存在明显非原生词缀补丁特征（富文本标签、特殊装饰符号、非原生等阶/前后缀标注）。
 * 对原生 PoE 1 简/繁/英基础与详细词缀文本零误报。
 */
export function hasSuspectedAffixPatchText(itemText = '') {
  if (typeof itemText !== 'string' || !itemText.trim()) return false
  if (RICH_TEXT_TAG_PATTERN.test(itemText)) return true
  const lines = itemText.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed === '--------') continue
    if (PATCH_HEADER_DECORATION_PATTERN.test(trimmed)) return true
  }
  return false
}

export function classifyPriceCheckFailure(error, context = {}) {
  const stage = normalizePriceCheckFailureStage(context?.stage ?? error?.stage)
  const rawCode = String(error?.code || '').trim()
  const upperCode = rawCode.toUpperCase()
  const lowerCode = rawCode.toLowerCase()
  const failureCode = String(error?.failureCode || '').trim().toUpperCase()
  const message = String(error?.message || '').trim()
  const details = (error?.details && typeof error.details === 'object') ? error.details : {}
  const officialMessage = String(details.officialMessage || '').trim()
  const status = Number(details.status ?? error?.status)
  const itemText = typeof context?.itemText === 'string' ? context.itemText : ''
  const affixPatchFlag = Boolean(
    context?.affixPatchSuspected === true
    || context?.affixPatch?.suspected === true
    || context?.affixPatch?.nonNative === true
    || details.affixPatchSuspected === true
    || details.affixPatch === true
    || upperCode === 'AFFIX_PATCH_SUSPECTED'
  )

  // 1. 捕获与前台/区服前置异常
  if (lowerCode === 'server-mismatch' || upperCode === 'SERVER_MISMATCH') {
    return { stage: stage === 'unknown' ? 'precondition' : stage, reason: 'server_mismatch' }
  }
  if (upperCode === 'CLIPBOARD_CAPTURE_EMPTY' || /没有从游戏捕获到物品|未读取到物品文本|剪贴板为空/.test(message)) {
    return { stage: stage === 'unknown' ? 'capture' : stage, reason: 'clipboard_empty' }
  }
  if (upperCode === 'GAME_NOT_FOREGROUND' || Number(details.exitCode) === 23) {
    return { stage: stage === 'unknown' ? 'capture' : stage, reason: 'game_not_foreground' }
  }

  // 2. 登录态与赛季前置异常
  if (upperCode === 'UNAUTHENTICATED' || /请先登录|尚未登录/.test(message)) {
    return { stage: stage === 'unknown' ? 'precondition' : stage, reason: 'unauthenticated' }
  }
  if (upperCode === 'SESSION_EXPIRED' || status === 401 || /登录会话已失效|会话已过期/.test(message)) {
    return { stage: stage === 'unknown' ? 'query' : stage, reason: 'session_expired' }
  }
  if (
    upperCode === 'LEAGUE_MISSING'
    || upperCode === 'NO_LEAGUE'
    || (stage === 'precondition' && /选择.*赛季|缺少.*赛季|尚未选择.*赛季|有效.*赛季/.test(message))
    || /请选择有效.*赛季|请选择(?:国服|国际服)?赛季/.test(message)
  ) {
    return { stage: stage === 'unknown' ? 'precondition' : stage, reason: 'league_missing' }
  }

  // 3. 不支持物品类型
  if (
    upperCode === 'UNSUPPORTED_POE2_ITEM'
    || upperCode === 'UNSUPPORTED_ITEM'
    || /不支持.*(?:查价|流放之路\s*2|物品)|暂不支持自动查价/.test(message)
  ) {
    return { stage: stage === 'unknown' ? 'parse' : stage, reason: 'unsupported_item' }
  }

  // 4. 非原生词缀补丁与解析/建模失败
  if (details.clipboardMojibake === true) {
    return { stage: stage === 'unknown' ? 'parse' : stage, reason: 'parse_failed' }
  }
  if (
    affixPatchFlag
    || (['parse', 'model', 'resolve', 'unknown'].includes(stage) && hasSuspectedAffixPatchText(itemText))
  ) {
    return { stage: stage === 'unknown' ? 'parse' : stage, reason: 'affix_patch_suspected' }
  }
  if (
    upperCode === 'IDENTITY_UNRESOLVED'
    || upperCode === 'ITEM_PARSE_FAILED'
    || failureCode === 'UNKNOWN_ITEM_BASE_TYPE'
    || ['parse', 'model', 'resolve'].includes(stage)
    || /无法解析|解析失败|无法识别物品|无法确定物品身份|缺少物品文本|不认识物品底材/.test(message)
    || /unknown item(?:\s+base\s+type|\s+name)?/i.test(officialMessage)
  ) {
    return { stage: stage === 'unknown' ? 'parse' : stage, reason: 'parse_failed' }
  }

  // 5. 查询复杂度超限
  if (
    upperCode === 'QUERY_TOO_COMPLEX'
    || /查询条件过多|筛选条件过多|query is too complex|maximum number of filters/i.test(message)
  ) {
    return { stage: stage === 'unknown' ? 'query' : stage, reason: 'query_too_complex' }
  }

  // 6. 超时 / HTTP 异常 / 网络异常
  const isTimeout = Boolean(
    details.timeout === true
    || error?.name === 'TimeoutError'
    || error?.name === 'ConnectTimeoutError'
    || error?.name === 'HeadersTimeoutError'
    || error?.name === 'BodyTimeoutError'
    || /超时|timed?\s*out|ETIMEDOUT/i.test(message)
  )
  if (isTimeout && (upperCode === 'NETWORK_ERROR' || upperCode === 'TIMEOUT' || stage === 'query' || stage === 'catalog' || stage === 'unknown')) {
    return { stage: stage === 'unknown' ? 'query' : stage, reason: 'trade_api_timeout' }
  }
  if (
    upperCode === 'ACCESS_DENIED'
    || upperCode === 'API_INCOMPATIBLE'
    || upperCode === 'UPSTREAM_UNAVAILABLE'
    || (Number.isInteger(status) && status >= 400 && status !== 401 && status !== 429)
    || /HTTP\s*[45]\d\d|拒绝访问|没有返回可识别的\s*JSON|响应结构不兼容|响应缺少查询编号/i.test(message)
  ) {
    return { stage: stage === 'unknown' ? 'query' : stage, reason: 'trade_api_http_error' }
  }
  if (
    upperCode === 'NETWORK_ERROR'
    || /无法连接.*交易接口|网络|fetch failed|failed to fetch|ECONN|ENOTFOUND|ERR_CONNECTION|ERR_PROXY|ERR_TUNNEL|DNS|TLS|SSL/i.test(message)
  ) {
    return { stage: stage === 'unknown' ? 'query' : stage, reason: 'network_error' }
  }

  return { stage, reason: 'unknown' }
}
