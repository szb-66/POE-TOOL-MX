import {
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_TITLE_MAX_LENGTH,
  buildPriceCheckErrorContext,
  buildPriceCheckFeedbackDraft
} from '../../../shared/priceCheckErrorReport.js'
import { redactDiagnosticText, sanitizeDiagnosticValue } from '../system/diagnostics.js'

const ok = (data = {}) => ({ success: true, data })

function clipText(value, maxLength) {
  const text = String(value || '')
  if ([...text].length <= maxLength) return text
  let out = ''
  let count = 0
  for (const ch of text) {
    if (count >= maxLength) break
    out += ch
    count += 1
  }
  return out
}

export async function reportPriceCheckError(service, feedback, entryId = '', { buildDiagnostics = null } = {}) {
  const record = service?.getErrorLogEntry?.(String(entryId || ''))
  if (!record?.entry) {
    return {
      success: false,
      error: { code: 'PRICE_CHECK_ERROR_NOT_FOUND', message: '暂无可上报的查价错误记录', details: {} }
    }
  }
  const existingFeedbackId = service.getReportedFeedbackId?.(record.entry.id)
  if (existingFeedbackId) {
    return ok({
      entryId: record.entry.id,
      feedbackId: existingFeedbackId,
      alreadyReported: true
    })
  }
  if (!feedback || typeof feedback.submit !== 'function') {
    return {
      success: false,
      error: { code: 'FEEDBACK_SERVICE_UNAVAILABLE', message: '反馈服务暂不可用，请稍后重试', details: {} }
    }
  }
  const draft = buildPriceCheckFeedbackDraft(record.entry, record.rules, {
    appVersion: record.appVersion,
    server: record.server
  })
  const title = clipText(redactDiagnosticText(draft.title), FEEDBACK_TITLE_MAX_LENGTH)
  const description = clipText(redactDiagnosticText(draft.description), FEEDBACK_DESCRIPTION_MAX_LENGTH)
  const sanitizedContext = sanitizeDiagnosticValue(buildPriceCheckErrorContext(record.entry, record.rules, {
    appVersion: record.appVersion,
    server: record.server
  }))
  const contextBody = Buffer.from(`${JSON.stringify(sanitizedContext, null, 2)}\n`, 'utf8')

  const result = await feedback.submit({
    category: draft.category,
    title,
    description,
    contact: '',
    diagnosticTier: 'basic',
    attachmentTokens: []
  }, {
    ...(typeof buildDiagnostics === 'function' ? { buildDiagnostics } : {}),
    systemAttachments: [
      {
        name: 'price-check-error-context.json',
        mimeType: 'application/json',
        body: contextBody,
        kind: 'price-check-error'
      }
    ]
  })
  if (!result?.success) {
    return {
      success: false,
      error: {
        code: result?.errorCode || 'FEEDBACK_SUBMIT_FAILED',
        message: result?.error || '错误上报失败，请稍后重试',
        details: {}
      }
    }
  }
  service.markErrorReported?.(record.entry.id, result.feedbackId)
  return ok({
    entryId: record.entry.id,
    id: result.id || '',
    feedbackId: result.feedbackId || '',
    alreadyReported: false
  })
}
