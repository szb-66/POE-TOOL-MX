import { buildPriceCheckFeedbackDraft } from '../../../shared/priceCheckErrorReport.js'

const ok = (data = {}) => ({ success: true, data })

export async function reportPriceCheckError(service, feedback, entryId = '') {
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
  const result = await feedback.submit({
    category: draft.category,
    title: draft.title,
    description: draft.description,
    contact: '',
    includeDiagnostics: false,
    attachmentTokens: []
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
