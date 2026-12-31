/**
 * Purpose: 为制作与洗图 Python 子进程提供低延迟 stdin/stdout 管道解析桥接。
 * Inputs: stdout 中的 `PARSE_REQ <json>` 请求行与 `map-stats-updated` 事件。
 * Outputs: 向子进程 stdin 写回 `PARSE_RES <json>\n`，并将规范化结果分发至浮窗/主窗口。
 * Preconditions: 子进程以 `stdin: 'pipe'` 启动，并设置 `POE_PARSE_TRANSPORT=pipe`。
 * Edge cases: stdin 关闭或写入失败时静默返回 false；畸形请求返回带 error 字段的响应避免子进程死等。
 */

import { evaluateClipboardItem } from '../item/evaluateClipboardItem.js'
import {
  evaluateCurrencyIdentity as builtinEvaluateCurrencyIdentity,
  evaluateEssenceIdentity as builtinEvaluateEssenceIdentity
} from '../../../shared/currencyIdentityRules.js'

export const PARSE_REQ_PREFIX = 'PARSE_REQ '
export const PARSE_RES_PREFIX = 'PARSE_RES '

function callOptionalAnalysisRule(analysisRules, methodName, fallbackFn, ...args) {
  if (analysisRules && typeof analysisRules.callOptional === 'function') {
    return analysisRules.callOptional(methodName, ...args)
  }
  if (
    analysisRules &&
    typeof analysisRules.call === 'function' &&
    typeof analysisRules.getEngine?.()?.[methodName] === 'function'
  ) {
    return analysisRules.call(methodName, ...args)
  }
  return fallbackFn(...args)
}

export function parsePipeRequestLine(line) {
  const text = String(line || '')
  if (!text.startsWith(PARSE_REQ_PREFIX)) return null
  try {
    const payload = JSON.parse(text.slice(PARSE_REQ_PREFIX.length))
    if (!payload || typeof payload !== 'object') return null
    const kind = typeof payload.kind === 'string' && payload.kind ? payload.kind : 'item'
    return {
      kind,
      clipboard: typeof payload.clipboard === 'string' ? payload.clipboard : '',
      requestId: Number.isSafeInteger(payload.requestId) ? payload.requestId : null,
      currency: typeof payload.currency === 'string' ? payload.currency : '',
      expectedNames: payload.expectedNames ?? null,
      itemLanguage: typeof payload.itemLanguage === 'string' ? payload.itemLanguage : 'zh-CN',
      expectedName: typeof payload.expectedName === 'string' ? payload.expectedName : '',
      canonicalEssenceNames: Array.isArray(payload.canonicalEssenceNames) ? payload.canonicalEssenceNames : [],
      essenceNames: Array.isArray(payload.essenceNames) ? payload.essenceNames : []
    }
  } catch {
    return { invalid: true, kind: 'item', clipboard: '', requestId: null }
  }
}

export function normalizeMapStatsSnapshot(raw = null) {
  if (!raw || typeof raw !== 'object') return null
  return {
    processedCount: Number(raw.processedCount ?? raw.processed_count ?? 0) || 0,
    qualifiedCount: Number(raw.qualifiedCount ?? raw.qualified_count ?? 0) || 0,
    blacklistStats: { ...(raw.blacklistStats || raw.blacklist_stats || {}) },
    whitelistStats: { ...(raw.whitelistStats || raw.whitelist_stats || {}) }
  }
}

export function handlePipeParseRequest({
  line,
  config = null,
  mode = '',
  localizationRuntime = null,
  crafting = null,
  mapStats = null,
  analysisRules = null,
  onboardingTelemetry = null,
  errorDiagnostics = null,
  unmatchedCnLinesReporter = null,
  writeResponse,
  onResult
} = {}) {
  const request = parsePipeRequestLine(line)
  if (!request) return false
  let evaluated
  if (request.invalid) {
    evaluated = { result: { error: '管道解析请求格式无效', requestId: null }, notifyOverlay: false }
  } else if (request.kind === 'currency_identity') {
    try {
      const outcome = callOptionalAnalysisRule(
        analysisRules,
        'evaluateCurrencyIdentity',
        builtinEvaluateCurrencyIdentity,
        request.clipboard,
        {
          currency: request.currency,
          expectedNames: request.expectedNames
        }
      )
      evaluated = {
        result: {
          requestId: request.requestId,
          kind: 'currency_identity',
          ...outcome
        },
        notifyOverlay: false
      }
    } catch (error) {
      evaluated = {
        result: {
          requestId: request.requestId,
          kind: 'currency_identity',
          matched: false,
          error: error?.message || '通货身份解析失败'
        },
        notifyOverlay: false
      }
    }
  } else if (request.kind === 'essence_identity') {
    try {
      const outcome = callOptionalAnalysisRule(
        analysisRules,
        'evaluateEssenceIdentity',
        builtinEvaluateEssenceIdentity,
        request.clipboard,
        {
          itemLanguage: request.itemLanguage,
          expectedName: request.expectedName,
          canonicalEssenceNames: request.canonicalEssenceNames,
          essenceNames: request.essenceNames
        }
      )
      evaluated = {
        result: {
          requestId: request.requestId,
          kind: 'essence_identity',
          ...outcome
        },
        notifyOverlay: false
      }
    } catch (error) {
      evaluated = {
        result: {
          requestId: request.requestId,
          kind: 'essence_identity',
          matched: false,
          error: error?.message || '精华身份解析失败'
        },
        notifyOverlay: false
      }
    }
  } else {
    evaluated = evaluateClipboardItem({
      clipboardText: request.clipboard,
      config,
      requestId: request.requestId,
      localizationRuntime,
      crafting,
      mapStats: normalizeMapStatsSnapshot(mapStats),
      analysisRules
    })
    const errorCode = evaluated?.errorCode || evaluated?.result?.errorCode || ''
    if (errorCode === 'LOCALIZATION_UNAVAILABLE') {
      try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNAVAILABLE') } catch { /* ignore telemetry failure */ }
    } else if (errorCode === 'LOCALIZATION_UNRESOLVED' || errorCode === 'LOCALIZATION_HEADER_UNRESOLVED') {
      try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNRESOLVED') } catch { /* ignore telemetry failure */ }
      const lines = Array.isArray(evaluated?.unresolvedLines)
        ? evaluated.unresolvedLines
        : (Array.isArray(evaluated?.result?.errorDetails?.lines) ? evaluated.result.errorDetails.lines : [])
      const reporter = unmatchedCnLinesReporter || errorDiagnostics
      if (lines.length && typeof reporter?.recordUnmatchedCnLines === 'function') {
        const featureKey = mode === 'map' || (!mode && Boolean(config?.map)) ? 'map_roll' : 'item_craft'
        try {
          void reporter.recordUnmatchedCnLines({
            lines,
            featureKey,
            itemCategory: evaluated?.itemCategory || '',
            errorCode
          })
        } catch { /* ignore telemetry failure */ }
      }
    } else if (!errorCode && !evaluated?.result?.error) {
      const partialLines = Array.isArray(evaluated?.unresolvedLines)
        ? evaluated.unresolvedLines
        : (Array.isArray(evaluated?.result?.unresolvedModifierLines) ? evaluated.result.unresolvedModifierLines : [])
      const reporter = unmatchedCnLinesReporter || errorDiagnostics
      if (partialLines.length && typeof reporter?.recordUnmatchedCnLines === 'function') {
        const featureKey = mode === 'map' || (!mode && Boolean(config?.map)) ? 'map_roll' : 'item_craft'
        try {
          void reporter.recordUnmatchedCnLines({
            lines: partialLines,
            featureKey,
            itemCategory: evaluated?.itemCategory || evaluated?.result?.category || '',
            errorCode: 'LOCALIZATION_STATS_PARTIAL'
          })
        } catch { /* ignore telemetry failure */ }
      }
    }
  }

  try {
    writeResponse?.(`${PARSE_RES_PREFIX}${JSON.stringify(evaluated.result)}\n`)
  } catch {
    return true
  }
  if (evaluated.notifyOverlay) {
    onResult?.(evaluated.result, config)
  }
  return true
}
