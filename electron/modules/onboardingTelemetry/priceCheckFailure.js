import { eventMetadata } from './eventMetadata.js'
import {
  isValidPriceCheckFailureReason,
  isValidPriceCheckFailureStage
} from '../../../shared/priceCheckFailure.js'

const ALLOWED_SERVER_MODES = new Set(['cn', 'international'])

/**
 * 严格白名单构造查价失败明细事件（仅 6 个低基数字段，严禁携带任何物品原文或错误消息文本）。
 */
export function sanitizePriceCheckFailureEvent(raw) {
  const metadata = eventMetadata(raw)
  if (!metadata) return null
  const serverMode = String(raw?.server_mode || '').trim().toLowerCase()
  if (!ALLOWED_SERVER_MODES.has(serverMode)) return null
  const stage = String(raw?.stage || '').trim().toLowerCase()
  if (!isValidPriceCheckFailureStage(stage)) return null
  const reason = String(raw?.reason || '').trim().toLowerCase()
  if (!isValidPriceCheckFailureReason(reason)) return null
  return {
    ...metadata,
    server_mode: serverMode,
    stage,
    reason
  }
}
