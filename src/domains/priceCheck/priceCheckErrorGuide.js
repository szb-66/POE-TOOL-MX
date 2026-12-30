/**
 * Purpose: 查价浮窗 14 项失败子码精准提示与一步动作映射（严守中性事实与简洁克制原则）。
 */
import { classifyPriceCheckFailure, isValidPriceCheckFailureReason } from '../../../shared/priceCheckFailure.js'

function resolveTargetServer(error, currentServerId = 'cn') {
  const detectedId = String(error?.details?.detectedServerId || '').trim().toLowerCase()
  const targetId = (detectedId === 'cn' || detectedId === 'international')
    ? detectedId
    : (currentServerId === 'international' ? 'cn' : 'international')
  const rawLabel = String(error?.details?.detectedServerLabel || '').trim()
  const targetLabel = rawLabel || (targetId === 'international' ? '国际服' : '国服')
  return { targetId, targetLabel }
}

/**
 * 格式化限流倒计时：> 120 秒转为易读分钟格式（如「约 56 分钟（3348 秒）」），否则保留秒数。
 */
export function formatRateLimitDuration(retryAfterSec) {
  const seconds = Math.max(0, Math.ceil(Number(retryAfterSec) || 0))
  if (seconds > 120) {
    const minutes = Math.max(1, Math.round(seconds / 60))
    return `约 ${minutes} 分钟（${seconds} 秒）`
  }
  return `${seconds} 秒`
}

/**
 * 格式化查价浮窗限流提示，区分国际服 IP 限流（建议切节点）与账号限流，保持文案简洁克制。
 */
export function formatPriceCheckRateLimit(error, { serverId = 'cn' } = {}) {
  if (!error) return ''
  const details = (error?.details && typeof error.details === 'object') ? error.details : {}
  const rawRetry = details.retryAfter
  const retryAfter = (rawRetry === undefined || rawRetry === null || rawRetry === '') ? NaN : Number(rawRetry)
  const hasRetryAfter = Number.isFinite(retryAfter) && retryAfter >= 0
  const seconds = hasRetryAfter ? Math.max(0, Math.ceil(retryAfter)) : null
  const durationText = hasRetryAfter ? formatRateLimitDuration(seconds) : ''
  const padSpace = hasRetryAfter && seconds <= 120 ? ' ' : ''

  const rules = Array.isArray(details.rateLimitRules)
    ? details.rateLimitRules.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean)
    : []
  const scope = String(details.rateLimitScope || '').trim().toLowerCase()
  const hasIp = scope === 'ip' || scope === 'mixed' || rules.includes('ip')
  const hasAccount = scope === 'account' || scope === 'mixed' || rules.includes('account')
  const isInternational = String(serverId || '').trim().toLowerCase() === 'international'

  if (isInternational && (hasIp || (hasRetryAfter && seconds >= 300 && !hasAccount))) {
    const base = '当前出口 IP 已被国际服市集限流（常见于共享加速器/代理节点），建议切换节点后重试'
    return hasRetryAfter ? `${base}，或等待${padSpace}${durationText}` : base
  }

  if (hasAccount) {
    const base = '当前账号短时间内请求过频，请稍后再试'
    return hasRetryAfter ? `${base}（剩余${padSpace}${durationText}）` : base
  }

  return hasRetryAfter
    ? `官方接口限制请求频率，请在${padSpace}${durationText}后重试`
    : '官方接口限制请求频率，但未提供恢复时间'
}

/**
 * 返回浮窗错误态结构化展示：
 * - reason: 14 项标准子码之一
 * - message: 简洁明确的一句话原因（affix_patch_suspected 严守纯中性客观事实表述）
 * - primaryAction / secondaryAction: { type, label, ... } | null
 * - preferReport: 是否鼓励展示一键上报按钮
 */
export function buildPriceCheckErrorGuide({
  error = null,
  failureReason = '',
  failureStage = '',
  currentServerId = 'cn',
  hasModel = false,
  hasLastItemText = false,
  enabledMercenaryGroupCount = 0
} = {}) {
  if (!error) {
    return {
      reason: 'unknown',
      message: '',
      primaryAction: null,
      secondaryAction: null,
      preferReport: false
    }
  }

  const classified = isValidPriceCheckFailureReason(failureReason)
    ? { stage: failureStage || 'unknown', reason: failureReason }
    : classifyPriceCheckFailure(error, { stage: failureStage })
  const reason = classified.reason
  const rawMessage = String(error?.message || '').trim()

  switch (reason) {
    case 'clipboard_empty': {
      const emptyCause = String(error?.details?.emptyCause || '').trim()
      const message = emptyCause === 'privilege_mismatch'
        ? '未读取到物品：检测到游戏以管理员权限运行而助手未提权，复制按键被系统拦截，请批准管理员授权或以管理员身份运行流放助手'
        : emptyCause === 'helper_overlay_focused'
          ? '未读取到物品：查价或助手悬浮窗当前占用了焦点，请关闭浮窗切回游戏并将鼠标悬停在物品上重试'
          : emptyCause === 'game_focus_lost'
            ? '未读取到物品：检测到游戏窗口已失去焦点，请切回游戏并将鼠标停留在物品上重试'
            : '未读取到物品文本，请将鼠标停留在游戏内物品上重试'
      return {
        reason,
        message,
        primaryAction: { type: 'close-return-game', label: '关闭并返回游戏' },
        secondaryAction: null,
        preferReport: false
      }
    }
    case 'game_not_foreground':
      return {
        reason,
        message: '游戏窗口当前不在前台，切回游戏后按查价热键即可',
        primaryAction: null,
        secondaryAction: null,
        preferReport: false
      }
    case 'server_mismatch': {
      const { targetId, targetLabel } = resolveTargetServer(error, currentServerId)
      return {
        reason,
        message: `检测到正在运行${targetLabel}客户端`,
        primaryAction: {
          type: 'switch-server',
          label: `切换至${targetLabel}并重启`,
          targetServerId: targetId,
          targetServerLabel: targetLabel
        },
        secondaryAction: null,
        preferReport: false
      }
    }
    case 'unauthenticated':
      return {
        reason,
        message: '尚未登录当前区服账号',
        primaryAction: { type: 'open-account', label: '前往账号设置' },
        secondaryAction: null,
        preferReport: false
      }
    case 'session_expired':
      return {
        reason,
        message: '市集登录会话已过期',
        primaryAction: { type: 'open-account', label: '前往账号设置' },
        secondaryAction: null,
        preferReport: false
      }
    case 'league_missing':
      return {
        reason,
        message: '尚未选择目标赛季',
        primaryAction: { type: 'open-league', label: '选择赛季' },
        secondaryAction: null,
        preferReport: false
      }
    case 'unsupported_item':
      return {
        reason,
        message: rawMessage || '当前物品类型暂不支持自动查价',
        primaryAction: null,
        secondaryAction: null,
        preferReport: false
      }
    case 'affix_patch_suspected':
      // 严守中性客观事实提醒，不写“建议还原/停用/更换”等说教文案，不加还原指引按钮
      return {
        reason,
        message: '检测到非原生词缀文本格式，当前查价词库可能无法完全匹配',
        primaryAction: null,
        secondaryAction: null,
        preferReport: true
      }
    case 'parse_failed':
      return {
        reason,
        message: rawMessage || '物品文本解析失败',
        primaryAction: null,
        secondaryAction: null,
        preferReport: true
      }
    case 'query_too_complex':
      return {
        reason,
        message: '筛选条件过多，超出市集单次查询限制',
        primaryAction: enabledMercenaryGroupCount > 0
          ? { type: 'clear-mercenary', label: `清空已选技能组（${enabledMercenaryGroupCount}）` }
          : (hasModel ? { type: 'simplify-retry', label: '精简筛选重试' } : null),
        secondaryAction: enabledMercenaryGroupCount > 0 && hasModel
          ? { type: 'simplify-retry', label: '精简筛选重试' }
          : null,
        preferReport: false
      }
    case 'trade_api_timeout':
      return {
        reason,
        message: '市集接口请求超时，请稍后重试',
        primaryAction: hasModel
          ? { type: 'rerun', label: '重试' }
          : (hasLastItemText
              ? { type: 'retry-capture', label: '重试' }
              : { type: 'close-return-game', label: '关闭并返回游戏' }),
        secondaryAction: null,
        preferReport: false
      }
    case 'trade_api_http_error':
      return {
        reason,
        message: rawMessage || '官方市集接口返回异常',
        primaryAction: hasModel
          ? { type: 'rerun', label: '重试' }
          : (hasLastItemText
              ? { type: 'retry-capture', label: '重试' }
              : { type: 'close-return-game', label: '关闭并返回游戏' }),
        secondaryAction: hasModel ? { type: 'open-official', label: '打开网页市集' } : null,
        preferReport: true
      }
    case 'network_error':
      return {
        reason,
        message: '无法连接到市集服务器，请检查网络或代理',
        primaryAction: hasModel
          ? { type: 'rerun', label: '重试' }
          : (hasLastItemText
              ? { type: 'retry-capture', label: '重试' }
              : { type: 'close-return-game', label: '关闭并返回游戏' }),
        secondaryAction: null,
        preferReport: false
      }
    case 'unknown':
    default:
      return {
        reason: 'unknown',
        message: rawMessage || '查价失败，请稍后重试',
        primaryAction: null,
        secondaryAction: null,
        preferReport: true
      }
  }
}
