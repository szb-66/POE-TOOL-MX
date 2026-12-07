import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  FeedbackValidationError,
  MAX_ATTACHMENT_BYTES,
  MAX_MANUAL_ATTACHMENTS,
  MAX_TOTAL_BYTES,
  TEXT_ATTACHMENT_MIME_TYPES,
  assertAttachmentCollection,
  assertAttachmentSize,
  assertSafeFileHeader,
  assertValidImageMagic,
  attachmentMimeType,
  createFeedbackId,
  createMessageObjectKey,
  createObjectKey,
  isImageMimeType,
  normalizeBufferAttachmentMeta,
  normalizeMimeType,
  resolveSubmitDiagnosticTier,
  sanitizeAttachmentName,
  validateDiagnosticCaptureInput,
  validateFeedbackInput,
  validateFeedbackReply,
  validatePuzzleEvidenceReferenceInput
} from './validation.js'
import { isFeedbackConfigured } from './config.js'
import { assemblePuzzleEvidenceAttachments } from './evidenceAttachments.js'
import { hasActiveFeedbackConversation } from './eventStream.js'

const SELECTION_TTL_MS = 30 * 60 * 1000
const DATA_URL_BASE64_PATTERN = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i

function isIndeterminateNetworkError(error) {
  return error instanceof TypeError ||
    error?.code === 'FEEDBACK_NETWORK_ERROR' ||
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError'
}

function feedbackFailure(error) {
  const known = {
    FEEDBACK_BUSY: '反馈正在提交，请勿重复操作',
    FEEDBACK_SERVICE_UNAVAILABLE: '反馈服务暂不可用，请稍后重试',
    FEEDBACK_ATTACHMENT_CHANGED: '附件在选择后发生变化，请重新选择',
    FEEDBACK_ATTACHMENT_MISSING: '附件已被删除或无法读取，请重新选择',
    FEEDBACK_DIAGNOSTICS_FAILED: '脱敏诊断生成失败，请稍后重试',
    FEEDBACK_NETWORK_ERROR: '网络连接失败，请检查网络后重试'
  }
  const code = isIndeterminateNetworkError(error)
    ? 'FEEDBACK_NETWORK_ERROR'
    : String(error?.code || 'FEEDBACK_SUBMIT_FAILED')
  return {
    success: false,
    error: (error instanceof FeedbackValidationError && error.message)
      ? error.message
      : (known[code] || error?.message || '反馈提交失败，请稍后重试'),
    errorCode: code
  }
}

function fileFingerprint(stat) {
  return { size: stat.size, mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs, ino: stat.ino }
}

function fingerprintMatches(left, right) {
  return left.size === right.size && left.mtimeMs === right.mtimeMs &&
    left.birthtimeMs === right.birthtimeMs && left.ino === right.ino
}

function sanitizeRendererContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return {}
  return {
    ...(Array.isArray(context.modules) ? { modules: context.modules } : {}),
    ...(Array.isArray(context.rendererHealth) ? { rendererHealth: context.rendererHealth } : {})
  }
}

function buildImagePreviewDataUrl(body, mimeType) {
  const mime = normalizeMimeType(mimeType)
  if (!isImageMimeType(mime) || !Buffer.isBuffer(body) || !body.length || body.length > MAX_ATTACHMENT_BYTES) {
    return null
  }
  return `data:${mime};base64,${body.toString('base64')}`
}

function decodeBufferPayload({ dataBase64, data, mimeType } = {}) {
  let effectiveMime = normalizeMimeType(mimeType)
  if (Buffer.isBuffer(data)) {
    return { body: data, mimeType: effectiveMime }
  }
  if (data instanceof Uint8Array) {
    return { body: Buffer.from(data.buffer, data.byteOffset, data.byteLength), mimeType: effectiveMime }
  }
  if (typeof dataBase64 === 'string' && dataBase64.trim()) {
    let raw = dataBase64.trim()
    const match = raw.match(DATA_URL_BASE64_PATTERN)
    if (match) {
      if (!effectiveMime) effectiveMime = normalizeMimeType(match[1])
      raw = match[2]
    }
    const compact = raw.replace(/\s+/g, '')
    if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '粘贴的图片数据格式无效')
    }
    return { body: Buffer.from(compact, 'base64'), mimeType: effectiveMime }
  }
  throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '附件内容为空或格式无效')
}

function normalizeExtraSystemAttachment(item) {
  if (!item || typeof item !== 'object') {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '系统附件格式无效')
  }
  const body = Buffer.isBuffer(item.body)
    ? item.body
    : (item.body instanceof Uint8Array
      ? Buffer.from(item.body.buffer, item.body.byteOffset, item.body.byteLength)
      : (typeof item.content === 'string' ? Buffer.from(item.content, 'utf8') : null))
  if (!body || !body.length) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '系统附件内容为空')
  }
  const meta = normalizeBufferAttachmentMeta({
    name: item.name,
    mimeType: item.mimeType || 'application/json',
    defaultStem: 'system-attachment'
  })
  assertAttachmentSize(body.length)
  assertSafeFileHeader(body.subarray(0, 8))
  return {
    name: meta.name,
    safeName: meta.safeName,
    mimeType: meta.mimeType,
    size: body.length,
    body,
    systemKind: String(item.kind || item.systemKind || 'diagnostics')
  }
}

export class FeedbackService {
  constructor({
    config,
    auth,
    cloud,
    appVersion,
    locale = Intl.DateTimeFormat().resolvedOptions().locale,
    logger = console,
    fileSystem = { lstat, readFile },
    failureEvidence = null,
    eventStream = null,
    buildDiagnostics = null
  }) {
    this.config = config
    this.auth = auth
    this.cloud = cloud
    this.appVersion = appVersion
    this.locale = locale
    this.logger = logger
    this.fileSystem = fileSystem
    this.failureEvidence = failureEvidence
    this.eventStream = eventStream
    this.buildDiagnostics = typeof buildDiagnostics === 'function' ? buildDiagnostics : null
    this.selections = new Map()
    this.pendingSubmitUploads = new Map()
    this.pendingReplyUploads = new Map()
    this.submitting = false
    this.replying = false
  }

  setEventStream(eventStream) {
    this.eventStream = eventStream || null
  }

  setDiagnosticsBuilder(buildDiagnostics) {
    this.buildDiagnostics = typeof buildDiagnostics === 'function' ? buildDiagnostics : null
  }

  syncEventStream(hasActive) {
    if (!this.eventStream?.syncActiveState) return
    try {
      this.eventStream.syncActiveState(Boolean(hasActive))
    } catch (error) {
      this.logger.warn?.('feedback event stream sync failed', {
        reasonCode: String(error?.code || 'SSE_SYNC_FAILED')
      })
    }
  }

  async refreshEventStreamState({ fallbackActive = true } = {}) {
    if (!this.eventStream?.syncActiveState) return
    if (typeof this.cloud?.listFeedback === 'function') {
      try {
        const items = await this.cloud.listFeedback()
        this.syncEventStream(hasActiveFeedbackConversation(items))
        return
      } catch {
        // 拉取失败时按兜底状态驱动，不阻断提交或追问流程
      }
    }
    this.syncEventStream(fallbackActive)
  }

  status() {
    return { available: isFeedbackConfigured(this.config) }
  }

  async getPuzzleEvidenceSummary() {
    return this.failureEvidence?.getSummary?.() || { success: true, evidence: null }
  }

  async discardPuzzleEvidence(referenceId) {
    if (!this.failureEvidence?.clear) return { success: true, cleared: false }
    return this.failureEvidence.clear(referenceId)
  }

  purgeExpiredSelections() {
    const cutoff = Date.now() - SELECTION_TTL_MS
    for (const [token, item] of this.selections) {
      if (item.selectedAt < cutoff) this.selections.delete(token)
    }
  }

  async registerAttachments(filePaths = [], { strictMagic = false } = {}) {
    this.purgeExpiredSelections()
    if (!Array.isArray(filePaths)) throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '附件选择结果无效')
    if (filePaths.length > MAX_MANUAL_ATTACHMENTS) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_COUNT', '最多选择 5 个附件')
    }
    const entries = []
    for (const filePath of filePaths) {
      if (typeof filePath !== 'string' || !filePath.trim()) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '附件路径无效')
      }
      try {
        const stat = await this.fileSystem.lstat(filePath)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('not_file')
        const name = path.basename(filePath)
        const mimeType = attachmentMimeType(name)
        const size = assertAttachmentSize(stat.size)
        let previewDataUrl = null
        if (strictMagic || isImageMimeType(mimeType)) {
          try {
            const body = await this.fileSystem.readFile(filePath)
            assertSafeFileHeader(body.subarray(0, 8))
            if (isImageMimeType(mimeType)) {
              assertValidImageMagic(body, mimeType)
              previewDataUrl = buildImagePreviewDataUrl(body, mimeType)
            }
          } catch (readError) {
            if (readError instanceof FeedbackValidationError) throw readError
            if (strictMagic) throw readError
          }
        }
        entries.push({
          source: 'file',
          path: filePath,
          name,
          safeName: sanitizeAttachmentName(name),
          mimeType,
          size,
          fingerprint: fileFingerprint(stat),
          previewDataUrl
        })
      } catch (error) {
        if (error instanceof FeedbackValidationError) throw error
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_MISSING', '附件已被删除或无法读取，请重新选择')
      }
    }
    assertAttachmentCollection(entries)
    return entries.map(entry => {
      const token = randomUUID()
      const { previewDataUrl, ...stored } = entry
      this.selections.set(token, { ...stored, token, selectedAt: Date.now() })
      return { token, name: entry.name, size: entry.size, mimeType: entry.mimeType, previewDataUrl }
    })
  }

  async registerDroppedFiles(filePaths = []) {
    if (!Array.isArray(filePaths) || !filePaths.length) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '未检测到有效的拖拽文件')
    }
    for (const filePath of filePaths) {
      if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath)) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '拖拽文件路径无效')
      }
    }
    return this.registerAttachments(filePaths, { strictMagic: true })
  }

  registerBufferAttachment({ name, mimeType, dataBase64, data } = {}) {
    this.purgeExpiredSelections()
    const decoded = decodeBufferPayload({ dataBase64, data, mimeType })
    const body = decoded.body
    if (!body || !body.length) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '附件内容为空')
    }
    const meta = normalizeBufferAttachmentMeta({
      name,
      mimeType: decoded.mimeType,
      defaultStem: isImageMimeType(decoded.mimeType) ? 'clipboard-screenshot' : 'attachment'
    })
    assertAttachmentSize(body.length)
    assertSafeFileHeader(body.subarray(0, 8))
    if (isImageMimeType(meta.mimeType)) {
      assertValidImageMagic(body, meta.mimeType)
    }
    const token = randomUUID()
    this.selections.set(token, {
      source: 'buffer',
      name: meta.name,
      safeName: meta.safeName,
      mimeType: meta.mimeType,
      size: body.length,
      body,
      token,
      selectedAt: Date.now()
    })
    return {
      token,
      name: meta.name,
      size: body.length,
      mimeType: meta.mimeType,
      previewDataUrl: buildImagePreviewDataUrl(body, meta.mimeType)
    }
  }

  registerTextAttachment({ name, content, mimeType = 'text/plain' } = {}) {
    this.purgeExpiredSelections()
    if (typeof content !== 'string' || !content.length) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '文本附件内容不能为空')
    }
    const normalizedMime = normalizeMimeType(mimeType || 'text/plain')
    if (!TEXT_ATTACHMENT_MIME_TYPES.has(normalizedMime)) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '不支持该类型的文本附件')
    }
    const body = Buffer.from(content, 'utf8')
    return this.registerBufferAttachment({
      name: name || 'attachment.txt',
      mimeType: normalizedMime,
      data: body
    })
  }

  async resolveAttachments(tokens = []) {
    this.purgeExpiredSelections()
    if (!Array.isArray(tokens) || tokens.length > MAX_MANUAL_ATTACHMENTS || new Set(tokens).size !== tokens.length) {
      throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_COUNT', '附件数量无效，请重新选择')
    }
    const resolved = []
    for (const token of tokens) {
      const selected = this.selections.get(String(token))
      if (!selected) throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_MISSING', '附件选择已失效，请重新选择')
      if (selected.source === 'buffer') {
        assertAttachmentSize(selected.body?.length)
        assertSafeFileHeader(selected.body.subarray(0, 8))
        resolved.push({ ...selected })
        continue
      }
      let stat
      try { stat = await this.fileSystem.lstat(selected.path) } catch {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_MISSING', '附件已被删除或无法读取，请重新选择')
      }
      if (!stat.isFile() || stat.isSymbolicLink() || !fingerprintMatches(selected.fingerprint, fileFingerprint(stat))) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_CHANGED', '附件在选择后发生变化，请重新选择')
      }
      attachmentMimeType(selected.name)
      assertAttachmentSize(stat.size)
      let body
      try { body = await this.fileSystem.readFile(selected.path) } catch {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_MISSING', '附件已被删除或无法读取，请重新选择')
      }
      assertSafeFileHeader(body.subarray(0, 8))
      resolved.push({ ...selected, body })
    }
    assertAttachmentCollection(resolved)
    return resolved
  }

  async rollback(objectKeys) {
    const failures = []
    for (const objectKey of [...objectKeys].reverse()) {
      try { await this.cloud.deleteObject(objectKey) } catch (error) {
        failures.push(String(error?.code || 'ROLLBACK_DELETE_FAILED'))
      }
    }
    if (failures.length) this.logger.warn?.('feedback rollback incomplete', { reasonCodes: failures })
  }

  async lookupSubmittedFeedback(feedbackRecordId, feedbackId) {
    if (typeof this.cloud.getFeedback === 'function') {
      return await this.cloud.getFeedback(feedbackRecordId)
    }
    if (typeof this.cloud.listFeedback === 'function') {
      const items = await this.cloud.listFeedback()
      return (Array.isArray(items) ? items : []).find(
        item => item?.id === feedbackRecordId || item?.feedback_id === feedbackId
      ) || null
    }
    return undefined
  }

  async reconcileIndeterminateSubmit({ error, feedbackRecordId, feedbackId, uploaded }) {
    if (!isIndeterminateNetworkError(error)) return { state: 'not-applicable' }
    if (typeof this.cloud.getFeedback !== 'function' && typeof this.cloud.listFeedback !== 'function') {
      return { state: 'not-applicable' }
    }
    try {
      const existing = await this.lookupSubmittedFeedback(feedbackRecordId, feedbackId)
      if (!existing) return { state: 'not-saved' }
      const referenced = new Set((Array.isArray(existing.attachments) ? existing.attachments : [])
        .map(item => item?.objectKey).filter(Boolean))
      await this.rollback(uploaded.filter(objectKey => !referenced.has(objectKey)))
      return { state: 'saved', existing }
    } catch {
      return { state: 'unknown' }
    }
  }

  async reconcilePendingSubmits() {
    if (!this.pendingSubmitUploads.size) return
    if (typeof this.cloud.getFeedback !== 'function' && typeof this.cloud.listFeedback !== 'function') return
    for (const [feedbackRecordId, pending] of [...this.pendingSubmitUploads.entries()]) {
      try {
        const existing = await this.lookupSubmittedFeedback(feedbackRecordId, pending.feedbackId)
        if (existing) {
          const referenced = new Set((Array.isArray(existing.attachments) ? existing.attachments : [])
            .map(item => item?.objectKey).filter(Boolean))
          await this.rollback(pending.uploaded.filter(objectKey => !referenced.has(objectKey)))
        } else {
          await this.rollback(pending.uploaded)
        }
        this.pendingSubmitUploads.delete(feedbackRecordId)
      } catch {
        // 仍处于离线状态时保留记录，待网络恢复后再对账清理。
      }
    }
  }

  async cleanupSubmittedEvidence(puzzleFailureEvidenceId) {
    if (!puzzleFailureEvidenceId) return
    try {
      const cleanup = await this.failureEvidence.clear(puzzleFailureEvidenceId)
      if (!cleanup?.success) this.logger.warn?.('puzzle evidence cleanup after feedback failed', { reasonCode: cleanup?.errorCode || 'EVIDENCE_CLEAR_FAILED' })
    } catch (error) {
      this.logger.warn?.('puzzle evidence cleanup after feedback failed', { reasonCode: String(error?.code || 'EVIDENCE_CLEAR_FAILED') })
    }
  }

  async reconcileIndeterminateReply({ error, feedbackId, clientMessageId, uploaded }) {
    if (!isIndeterminateNetworkError(error) || typeof this.cloud.listMessages !== 'function') {
      return { state: 'not-applicable' }
    }
    try {
      const existing = (await this.cloud.listMessages(feedbackId))
        .find(item => item.client_message_id === clientMessageId)
      if (!existing) return { state: 'not-saved' }
      const referenced = new Set((Array.isArray(existing.attachments) ? existing.attachments : [])
        .map(item => item?.objectKey).filter(Boolean))
      await this.rollback(uploaded.filter(objectKey => !referenced.has(objectKey)))
      return { state: 'saved', existing }
    } catch {
      return { state: 'unknown' }
    }
  }

  replyAttemptKey(feedbackId, clientMessageId) {
    return `${feedbackId}:${clientMessageId}`
  }

  async reconcilePendingReply(form, attachmentTokens) {
    const key = this.replyAttemptKey(form.feedbackId, form.clientMessageId)
    const pending = this.pendingReplyUploads.get(key)
    if (!pending?.length) return null
    const existing = (await this.cloud.listMessages(form.feedbackId))
      .find(item => item.client_message_id === form.clientMessageId)
    if (existing) {
      const referenced = new Set((Array.isArray(existing.attachments) ? existing.attachments : [])
        .map(item => item?.objectKey).filter(Boolean))
      await this.rollback(pending.filter(objectKey => !referenced.has(objectKey)))
      this.pendingReplyUploads.delete(key)
      for (const token of attachmentTokens) this.selections.delete(String(token))
      return existing
    }
    await this.rollback(pending)
    this.pendingReplyUploads.delete(key)
    return null
  }

  async buildDiagnosticsAttachment({ buildDiagnostics, tier, captureId = null, rendererContext = {} }) {
    const builder = typeof buildDiagnostics === 'function' ? buildDiagnostics : this.buildDiagnostics
    if (typeof builder !== 'function') {
      throw new FeedbackValidationError('FEEDBACK_DIAGNOSTICS_FAILED', '脱敏诊断生成失败')
    }
    try {
      const payload = {
        tier,
        ...(captureId ? { captureId } : {}),
        ...rendererContext
      }
      const snapshot = await builder(payload)
      const body = Buffer.from(`${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
      assertAttachmentSize(body.length)
      return {
        name: 'poe-cn-helper-diagnostics.json',
        safeName: 'poe-cn-helper-diagnostics.json',
        mimeType: 'application/json',
        size: body.length,
        body,
        diagnostic: true,
        systemKind: 'diagnostics'
      }
    } catch (error) {
      if (error instanceof FeedbackValidationError) throw error
      throw new FeedbackValidationError(
        'FEEDBACK_DIAGNOSTICS_FAILED',
        tier === 'detailed' ? '详细诊断生成失败，请取消勾选详细诊断后重试' : '脱敏诊断生成失败，请稍后重试'
      )
    }
  }

  async submit(input = {}, { buildDiagnostics, onProgress = () => {}, systemAttachments: extraSystemAttachments = [] } = {}) {
    if (this.submitting) return feedbackFailure({ code: 'FEEDBACK_BUSY' })
    this.submitting = true
    const uploaded = []
    try {
      if (!isFeedbackConfigured(this.config)) throw new FeedbackValidationError('FEEDBACK_SERVICE_UNAVAILABLE', '反馈服务暂不可用')
      const form = validateFeedbackInput(input)
      const diagnosticCaptureId = validateDiagnosticCaptureInput(input)
      const diagnosticTier = resolveSubmitDiagnosticTier(input)
      const puzzleFailureEvidenceId = validatePuzzleEvidenceReferenceInput(input)
      const rendererContext = sanitizeRendererContext(input.rendererContext)
      await this.reconcilePendingSubmits()
      const attachments = await this.resolveAttachments(input.attachmentTokens || [])
      const normalizedExtraSystem = (Array.isArray(extraSystemAttachments) ? extraSystemAttachments : [])
        .map(normalizeExtraSystemAttachment)

      const hasDiagnosticsBuilder = typeof buildDiagnostics === 'function' || typeof this.buildDiagnostics === 'function'
      const requireDiagnostics = hasDiagnosticsBuilder || diagnosticTier === 'detailed' || input.includeDiagnostics === true || Boolean(diagnosticCaptureId) || Boolean(puzzleFailureEvidenceId)
      let diagnostics = null
      if (requireDiagnostics) {
        diagnostics = await this.buildDiagnosticsAttachment({
          buildDiagnostics,
          tier: diagnosticTier,
          captureId: diagnosticCaptureId,
          rendererContext
        })
      }

      let systemAttachments = diagnostics ? [diagnostics] : []
      if (puzzleFailureEvidenceId) {
        if (!diagnostics || !this.failureEvidence?.readEvidence) {
          throw new FeedbackValidationError('FEEDBACK_EVIDENCE_UNAVAILABLE', '海图识别失败证据已失效，请重新复现或取消勾选海图证据')
        }
        try {
          const evidence = await this.failureEvidence.readEvidence(puzzleFailureEvidenceId)
          systemAttachments = assemblePuzzleEvidenceAttachments({
            diagnostics,
            evidence,
            manualBytes: attachments.reduce((sum, item) => sum + item.size, 0) +
              normalizedExtraSystem.reduce((sum, item) => sum + item.size, 0)
          })
        } catch (error) {
          if (error instanceof FeedbackValidationError) throw error
          throw new FeedbackValidationError('FEEDBACK_EVIDENCE_UNAVAILABLE', '海图识别失败证据已失效，请重新复现或取消勾选海图证据')
        }
      }
      const uploadItems = [...attachments, ...normalizedExtraSystem, ...systemAttachments]
      const totalBytes = uploadItems.reduce((sum, item) => sum + item.size, 0)
      if (totalBytes > MAX_TOTAL_BYTES) throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TOTAL', '附件合计不能超过 30MB')

      onProgress({ phase: 'authenticating' })
      const session = await this.auth.getSession()
      const feedbackId = createFeedbackId()
      const feedbackRecordId = randomUUID()
      const metadata = []
      for (let index = 0; index < uploadItems.length; index += 1) {
        const item = uploadItems[index]
        onProgress({ phase: 'uploading', index: index + 1, total: uploadItems.length, fileName: item.name })
        const objectKey = createObjectKey({ uid: session.uid, feedbackId, fileName: item.safeName })
        await this.cloud.uploadObject({ objectKey, body: item.body, mimeType: item.mimeType })
        uploaded.push(objectKey)
        metadata.push({
          name: item.name,
          size: item.size,
          mimeType: item.mimeType,
          objectKey,
          kind: item.systemKind || (item.diagnostic ? 'diagnostics' : 'manual')
        })
      }

      onProgress({ phase: 'saving' })
      const effectiveTier = diagnostics ? diagnosticTier : 'none'
      try {
        await this.cloud.createFeedback({
          id: feedbackRecordId,
          feedback_id: feedbackId,
          category: form.category,
          title: form.title,
          description: form.description,
          contact: form.contact,
          attachments: metadata,
          diagnostics_included: Boolean(diagnostics),
          diagnostics_tier: effectiveTier,
          status: 'new',
          app_version: String(this.appVersion || 'unknown'),
          platform: process.platform,
          arch: process.arch,
          locale: String(this.locale || 'zh-CN'),
          schema_version: 1
        })
      } catch (error) {
        const reconciliation = await this.reconcileIndeterminateSubmit({
          error,
          feedbackRecordId,
          feedbackId,
          uploaded
        })
        if (reconciliation.state === 'saved') {
          uploaded.length = 0
          for (const token of input.attachmentTokens || []) this.selections.delete(String(token))
          await this.cleanupSubmittedEvidence(puzzleFailureEvidenceId)
          this.syncEventStream(true)
          onProgress({ phase: 'complete', feedbackId })
          return { success: true, id: feedbackRecordId, feedbackId, diagnosticsTier: effectiveTier, reconciled: true }
        }
        if (reconciliation.state === 'unknown') {
          if (uploaded.length) {
            this.pendingSubmitUploads.set(feedbackRecordId, { feedbackId, uploaded: [...uploaded] })
          }
          uploaded.length = 0
        }
        throw error
      }
      for (const token of input.attachmentTokens || []) this.selections.delete(String(token))
      await this.cleanupSubmittedEvidence(puzzleFailureEvidenceId)
      this.syncEventStream(true)
      onProgress({ phase: 'complete', feedbackId })
      return { success: true, id: feedbackRecordId, feedbackId, diagnosticsTier: effectiveTier }
    } catch (error) {
      if (uploaded.length) await this.rollback(uploaded)
      return feedbackFailure(error)
    } finally {
      this.submitting = false
    }
  }

  safeAttachment(attachment, signedByPath) {
    const objectKey = typeof attachment?.objectKey === 'string' && attachment.objectKey ? attachment.objectKey : null
    return {
      name: typeof attachment?.name === 'string' && attachment.name.trim() ? attachment.name.trim() : '附件',
      kind: typeof attachment?.kind === 'string' ? attachment.kind : 'file',
      mimeType: typeof attachment?.mimeType === 'string' ? attachment.mimeType : 'application/octet-stream',
      size: Number.isFinite(attachment?.size) && attachment.size >= 0 ? attachment.size : 0,
      objectKey,
      downloadUrl: (objectKey && signedByPath.get(objectKey)) || null
    }
  }

  async signConversationAttachments(items) {
    const objectKeys = items.flatMap(item => Array.isArray(item.attachments) ? item.attachments : []).map(item => item?.objectKey).filter(Boolean)
    const signedByPath = await this.cloud.signedDownloadUrls(objectKeys)
    return items.map(item => ({ ...item, attachments: (Array.isArray(item.attachments) ? item.attachments : []).map(attachment => this.safeAttachment(attachment, signedByPath)) }))
  }

  async listConversations() {
    try {
      if (!isFeedbackConfigured(this.config)) throw new FeedbackValidationError('FEEDBACK_SERVICE_UNAVAILABLE', '反馈服务暂不可用')
      const [feedbackItems, messages] = await Promise.all([this.cloud.listFeedback(), this.cloud.listMessages()])
      const summaryByFeedback = new Map()
      for (const message of messages) {
        const value = summaryByFeedback.get(message.feedback_id) || { messageCount: 0, adminReplyCount: 0, lastMessageAuthor: 'user', lastMessageAt: null }
        value.messageCount += 1
        if (message.author_role === 'admin') value.adminReplyCount += 1
        value.lastMessageAuthor = message.author_role
        value.lastMessageAt = message.created_at
        summaryByFeedback.set(message.feedback_id, value)
      }
      const items = feedbackItems.map(item => {
        const summary = summaryByFeedback.get(item.id) || { messageCount: 0, adminReplyCount: 0, lastMessageAuthor: 'user', lastMessageAt: item.created_at }
        const replyState = !summary.adminReplyCount ? 'waiting' : summary.lastMessageAuthor === 'user' ? 'followed_up' : 'replied'
        const diagnosticsTier = item.diagnostics_tier || (item.diagnostics_included ? 'legacy' : 'none')
        const lastActivityAt = item.last_activity_at || summary.lastMessageAt || item.created_at
        return {
          id: item.id,
          feedbackId: item.feedback_id,
          category: item.category,
          title: item.title,
          description: item.description,
          status: item.status || 'new',
          diagnosticsTier,
          diagnosticsIncluded: Boolean(item.diagnostics_included || diagnosticsTier !== 'none'),
          createdAt: item.created_at,
          lastActivityAt,
          ...summary,
          replyState
        }
      }).sort((left, right) => (
        Date.parse(right.lastActivityAt || right.lastMessageAt || right.createdAt) -
        Date.parse(left.lastActivityAt || left.lastMessageAt || left.createdAt)
      ))
      this.syncEventStream(hasActiveFeedbackConversation(items))
      return { success: true, items }
    } catch (error) { return feedbackFailure(error) }
  }

  async conversation(feedbackId) {
    try {
      if (!isFeedbackConfigured(this.config)) throw new FeedbackValidationError('FEEDBACK_SERVICE_UNAVAILABLE', '反馈服务暂不可用')
      const [feedback, messages] = await Promise.all([this.cloud.getFeedback(feedbackId), this.cloud.listMessages(feedbackId)])
      if (!feedback) throw new FeedbackValidationError('FEEDBACK_NOT_FOUND', '反馈不存在或无权访问')
      const [root, ...signedMessages] = await this.signConversationAttachments([feedback, ...messages])
      const diagnosticsTier = root.diagnostics_tier || (root.diagnostics_included ? 'legacy' : 'none')
      const lastActivityAt = root.last_activity_at || signedMessages.at(-1)?.created_at || root.created_at
      return {
        success: true,
        conversation: {
          feedback: {
            id: root.id,
            feedbackId: root.feedback_id,
            category: root.category,
            title: root.title,
            body: root.description,
            status: root.status || 'new',
            diagnosticsTier,
            diagnosticsIncluded: Boolean(root.diagnostics_included || diagnosticsTier !== 'none'),
            createdAt: root.created_at,
            lastActivityAt,
            attachments: root.attachments
          },
          messages: signedMessages.map(message => ({
            id: message.id,
            authorRole: message.author_role,
            body: message.body,
            clientMessageId: message.client_message_id,
            createdAt: message.created_at,
            attachments: message.attachments
          }))
        }
      }
    } catch (error) { return feedbackFailure(error) }
  }

  async previewAttachment({ feedbackId, objectKey, downloadUrl, mimeType } = {}) {
    try {
      if (!isFeedbackConfigured(this.config)) throw new FeedbackValidationError('FEEDBACK_SERVICE_UNAVAILABLE', '反馈服务暂不可用')
      const declaredMime = normalizeMimeType(mimeType)
      if (declaredMime && !isImageMimeType(declaredMime)) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '仅支持在线预览图片附件')
      }
      const cleanObjectKey = typeof objectKey === 'string' && objectKey.trim() ? objectKey.trim() : ''
      let effectiveUrl = typeof downloadUrl === 'string' && downloadUrl.trim() ? downloadUrl.trim() : ''
      if (!effectiveUrl && cleanObjectKey) {
        const signed = await this.cloud.signedDownloadUrls([cleanObjectKey])
        effectiveUrl = signed.get(cleanObjectKey) || ''
      }
      if (!effectiveUrl) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_NOT_FOUND', '附件预览地址不可用，请刷新后重试')
      }
      let downloaded
      try {
        downloaded = await this.cloud.downloadAttachmentBuffer({
          downloadUrl: effectiveUrl,
          maxBytes: MAX_ATTACHMENT_BYTES
        })
      } catch (error) {
        const expired = error?.status === 403 || error?.status === 401 || error?.status === 410
        if (expired && cleanObjectKey && typeof this.cloud.signedDownloadUrls === 'function') {
          const refreshed = await this.cloud.signedDownloadUrls([cleanObjectKey])
          const refreshedUrl = refreshed.get(cleanObjectKey) || ''
          if (!refreshedUrl) throw error
          effectiveUrl = refreshedUrl
          downloaded = await this.cloud.downloadAttachmentBuffer({
            downloadUrl: effectiveUrl,
            maxBytes: MAX_ATTACHMENT_BYTES
          })
        } else {
          throw error
        }
      }
      const responseMime = normalizeMimeType(downloaded.contentType)
      const effectiveMime = isImageMimeType(responseMime) ? responseMime : declaredMime
      if (!isImageMimeType(effectiveMime)) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '仅支持在线预览图片附件')
      }
      assertAttachmentSize(downloaded.body.length)
      assertSafeFileHeader(downloaded.body.subarray(0, 8))
      assertValidImageMagic(downloaded.body, effectiveMime)
      return {
        success: true,
        feedbackId: feedbackId || null,
        mimeType: effectiveMime,
        size: downloaded.body.length,
        downloadUrl: effectiveUrl,
        dataUrl: `data:${effectiveMime};base64,${downloaded.body.toString('base64')}`
      }
    } catch (error) {
      return feedbackFailure(error)
    }
  }

  async reply(input = {}, { buildDiagnostics, onProgress = () => {} } = {}) {
    if (this.replying) return feedbackFailure({ code: 'FEEDBACK_BUSY' })
    this.replying = true
    const uploaded = []
    try {
      if (!isFeedbackConfigured(this.config)) throw new FeedbackValidationError('FEEDBACK_SERVICE_UNAVAILABLE', '反馈服务暂不可用')
      const form = validateFeedbackReply(input)
      const rendererContext = sanitizeRendererContext(input.rendererContext)
      const pendingExisting = await this.reconcilePendingReply(form, input.attachmentTokens || [])
      if (pendingExisting) {
        void this.refreshEventStreamState({ fallbackActive: true })
        onProgress({ phase: 'complete' })
        return { success: true, clientMessageId: form.clientMessageId, duplicate: true }
      }
      const attachments = await this.resolveAttachments(input.attachmentTokens || [])
      let diagnostics = null
      if (form.diagnosticTier !== 'none') {
        diagnostics = await this.buildDiagnosticsAttachment({
          buildDiagnostics,
          tier: form.diagnosticTier,
          rendererContext
        })
      }
      const uploadItems = diagnostics ? [...attachments, diagnostics] : attachments
      const totalBytes = uploadItems.reduce((sum, item) => sum + item.size, 0)
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TOTAL', '附件合计不能超过 30MB')
      }

      onProgress({ phase: 'authenticating' })
      const session = await this.auth.getSession()
      const metadata = []
      for (let index = 0; index < uploadItems.length; index += 1) {
        const item = uploadItems[index]
        onProgress({ phase: 'uploading', index: index + 1, total: uploadItems.length, fileName: item.name })
        const objectKey = createMessageObjectKey({ uid: session.uid, feedbackId: form.feedbackId, clientMessageId: form.clientMessageId, fileName: item.safeName })
        await this.cloud.uploadObject({ objectKey, body: item.body, mimeType: item.mimeType })
        uploaded.push(objectKey)
        metadata.push({
          name: item.name,
          size: item.size,
          mimeType: item.mimeType,
          objectKey,
          kind: item.systemKind || (item.diagnostic ? 'diagnostics' : 'manual')
        })
      }
      onProgress({ phase: 'saving' })
      let saved
      try {
        saved = await this.cloud.createMessage({
          feedback_id: form.feedbackId,
          author_role: 'user',
          body: form.body,
          attachments: metadata,
          client_message_id: form.clientMessageId,
          schema_version: 1
        })
      } catch (error) {
        const reconciliation = await this.reconcileIndeterminateReply({
          error,
          feedbackId: form.feedbackId,
          clientMessageId: form.clientMessageId,
          uploaded
        })
        if (reconciliation.state === 'saved') {
          uploaded.length = 0
          for (const token of input.attachmentTokens || []) this.selections.delete(String(token))
          void this.refreshEventStreamState({ fallbackActive: true })
          onProgress({ phase: 'complete' })
          return { success: true, clientMessageId: form.clientMessageId, duplicate: true }
        }
        if (reconciliation.state === 'unknown') {
          this.pendingReplyUploads.set(
            this.replyAttemptKey(form.feedbackId, form.clientMessageId),
            [...uploaded]
          )
          uploaded.length = 0
        }
        throw error
      }
      if (saved?.duplicate && uploaded.length) {
        await this.rollback(uploaded)
        uploaded.length = 0
      }
      for (const token of input.attachmentTokens || []) this.selections.delete(String(token))
      this.pendingReplyUploads.delete(this.replyAttemptKey(form.feedbackId, form.clientMessageId))
      void this.refreshEventStreamState({ fallbackActive: true })
      onProgress({ phase: 'complete' })
      return { success: true, clientMessageId: form.clientMessageId, diagnosticsTier: form.diagnosticTier }
    } catch (error) {
      if (uploaded.length) await this.rollback(uploaded)
      return feedbackFailure(error)
    } finally { this.replying = false }
  }
}
