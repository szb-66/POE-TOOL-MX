import path from 'node:path'
import { randomBytes } from 'node:crypto'

export const MAX_MANUAL_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_TOTAL_BYTES = 30 * 1024 * 1024

export const FEEDBACK_CATEGORIES = new Set(['bug', 'operation', 'data', 'suggestion', 'other'])
export const DIAGNOSTIC_TIERS = new Set(['basic', 'detailed'])
export const REPLY_DIAGNOSTIC_TIERS = new Set(['none', 'basic', 'detailed'])
export const PREVIEW_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const TEXT_ATTACHMENT_MIME_TYPES = new Set(['text/plain', 'application/json', 'text/markdown'])

const EXTENSION_BY_MIME = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'text/plain': '.txt',
  'application/json': '.json',
  'text/markdown': '.md'
})

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const MIME_BY_EXTENSION = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.txt': 'text/plain', '.log': 'text/plain', '.json': 'application/json', '.md': 'text/markdown',
  '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.zip': 'application/zip', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar'
})

const DANGEROUS_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.cjs',
  '.wsf', '.wsh', '.scr', '.msi', '.dll', '.sys', '.sh', '.bash', '.zsh', '.py', '.pyw', '.jar', '.lnk'
])

export class FeedbackValidationError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'FeedbackValidationError'
    this.code = code
  }
}

function textLength(value) {
  return [...String(value || '').trim()].length
}

export function isImageMimeType(mimeType) {
  return PREVIEW_IMAGE_MIME_TYPES.has(String(mimeType || '').split(';')[0].trim().toLowerCase())
}

export function normalizeMimeType(mimeType) {
  return String(mimeType || '').split(';')[0].trim().toLowerCase()
}

export function validateFeedbackInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new FeedbackValidationError('FEEDBACK_INVALID_INPUT', '反馈内容格式不正确')
  }
  const category = String(input.category || '')
  const title = String(input.title || '').trim()
  const description = String(input.description || '').trim()
  const contact = String(input.contact || '').trim()
  if (!FEEDBACK_CATEGORIES.has(category)) {
    throw new FeedbackValidationError('FEEDBACK_CATEGORY_INVALID', '请选择反馈类型')
  }
  if (!textLength(title)) {
    throw new FeedbackValidationError('FEEDBACK_TITLE_INVALID', '请输入标题')
  }
  if (textLength(title) > 80) {
    throw new FeedbackValidationError('FEEDBACK_TITLE_INVALID', '标题不能超过 80 个字符')
  }
  if (!textLength(description)) {
    throw new FeedbackValidationError('FEEDBACK_DESCRIPTION_INVALID', '请输入详细描述')
  }
  if (textLength(description) > 2000) {
    throw new FeedbackValidationError('FEEDBACK_DESCRIPTION_INVALID', '详细描述不能超过 2000 个字符')
  }
  if (textLength(contact) > 200) {
    throw new FeedbackValidationError('FEEDBACK_CONTACT_INVALID', '联系方式不能超过 200 个字符')
  }
  return { category, title, description, contact: contact || null }
}

export function resolveSubmitDiagnosticTier(input = {}) {
  const captureId = input?.diagnosticCaptureId
  if (typeof captureId === 'string' && captureId.trim()) return 'detailed'
  const rawTier = input?.diagnosticTier
  if (rawTier === 'detailed') return 'detailed'
  if (rawTier === 'basic') return 'basic'
  if (rawTier === undefined || rawTier === null || rawTier === '') {
    if (input?.includeDiagnostics === true) return 'detailed'
    return 'basic'
  }
  return 'basic'
}

export function resolveReplyDiagnosticTier(input = {}) {
  const rawTier = input?.diagnosticTier
  if (rawTier === undefined || rawTier === null || rawTier === '') return 'none'
  const normalized = String(rawTier).trim().toLowerCase()
  if (!REPLY_DIAGNOSTIC_TIERS.has(normalized)) {
    throw new FeedbackValidationError('FEEDBACK_DIAGNOSTIC_TIER_INVALID', '追问诊断级别参数无效')
  }
  return normalized
}

export function validateDiagnosticCaptureInput(input = {}) {
  const captureId = input?.diagnosticCaptureId
  if (captureId === undefined || captureId === null || captureId === '') return null
  if (input.includeDiagnostics === false || input.diagnosticTier === 'basic' || input.diagnosticTier === 'none') {
    throw new FeedbackValidationError('FEEDBACK_DIAGNOSTIC_CAPTURE_REQUIRES_CONSENT', '诊断会话只能在附带详细脱敏诊断时提交')
  }
  if (typeof captureId !== 'string' || !UUID_PATTERN.test(captureId)) {
    throw new FeedbackValidationError('FEEDBACK_DIAGNOSTIC_CAPTURE_INVALID', '诊断会话标识无效，请重新开始诊断')
  }
  return captureId.toLowerCase()
}

export function attachmentMimeType(fileName) {
  const extension = path.extname(String(fileName || '')).toLowerCase()
  if (DANGEROUS_EXTENSIONS.has(extension)) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_UNSAFE', '不允许上传可执行文件或脚本')
  }
  const mimeType = MIME_BY_EXTENSION[extension]
  if (!mimeType) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '该文件类型不支持上传')
  }
  return mimeType
}

export function sanitizeAttachmentName(fileName) {
  const base = path.basename(String(fileName || '')).normalize('NFKC')
  const extension = path.extname(base).toLowerCase()
  const stem = base.slice(0, base.length - extension.length)
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80)
  return `${stem || 'attachment'}${extension}`
}

export function normalizeBufferAttachmentMeta({ name, mimeType, defaultStem = 'attachment' } = {}) {
  const normalizedMime = normalizeMimeType(mimeType)
  const expectedExt = EXTENSION_BY_MIME[normalizedMime]
  if (!expectedExt) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '该文件类型不支持上传')
  }
  const rawBase = path.basename(String(name || '').trim())
  const existingExt = path.extname(rawBase).toLowerCase()
  if (existingExt && DANGEROUS_EXTENSIONS.has(existingExt)) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_UNSAFE', '不允许上传可执行文件或脚本')
  }
  let displayName = rawBase
  if (!displayName) {
    displayName = `${defaultStem}${expectedExt}`
  } else if (!existingExt || MIME_BY_EXTENSION[existingExt] !== normalizedMime) {
    const stem = existingExt ? displayName.slice(0, displayName.length - existingExt.length) : displayName
    displayName = `${stem || defaultStem}${expectedExt}`
  }
  attachmentMimeType(displayName)
  return {
    name: displayName,
    safeName: sanitizeAttachmentName(displayName),
    mimeType: normalizedMime
  }
}

export function assertAttachmentSize(size) {
  const bytes = Number(size)
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_INVALID', '无法读取附件大小')
  }
  if (bytes > MAX_ATTACHMENT_BYTES) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TOO_LARGE', '单个附件不能超过 10MB')
  }
  return bytes
}

export function assertAttachmentCollection(items, { manual = true } = {}) {
  const list = Array.isArray(items) ? items : []
  if (manual && list.length > MAX_MANUAL_ATTACHMENTS) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_COUNT', '最多选择 5 个附件')
  }
  const total = list.reduce((sum, item) => sum + assertAttachmentSize(item.size), 0)
  if (total > MAX_TOTAL_BYTES) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TOTAL', '附件合计不能超过 30MB')
  }
  return total
}

export function assertSafeFileHeader(buffer) {
  if (!Buffer.isBuffer(buffer)) return
  const unsafe = (
    (buffer[0] === 0x4d && buffer[1] === 0x5a) ||
    (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) ||
    (buffer[0] === 0x23 && buffer[1] === 0x21) ||
    (buffer.length >= 4 && ['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe'].includes(buffer.subarray(0, 4).toString('hex')))
  )
  if (unsafe) throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_UNSAFE', '不允许上传可执行文件或脚本')
}

export function assertValidImageMagic(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '图片内容无效或已损坏')
  }
  const mime = normalizeMimeType(mimeType)
  let valid = false
  if (mime === 'image/png') {
    valid = buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
      buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  } else if (mime === 'image/jpeg') {
    valid = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  } else if (mime === 'image/gif') {
    valid = buffer.subarray(0, 4).toString('ascii') === 'GIF8'
  } else if (mime === 'image/webp') {
    valid = buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  if (!valid) {
    throw new FeedbackValidationError('FEEDBACK_ATTACHMENT_TYPE', '图片文件头校验失败，请检查文件格式')
  }
}

export function createFeedbackId(date = new Date(), random = randomBytes(4).toString('hex').toUpperCase()) {
  const day = date.toISOString().slice(0, 10).replaceAll('-', '')
  return `FB-${day}-${String(random).replace(/[^A-Z0-9]/gi, '').slice(0, 8).toUpperCase().padEnd(8, '0')}`
}

function safeSegment(value, fallback) {
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96) || fallback
}

export function createObjectKey({ uid, feedbackId, fileName, id = randomBytes(8).toString('hex') }) {
  return `${safeSegment(uid, 'anonymous')}/${safeSegment(feedbackId, 'feedback')}/${safeSegment(id, 'file')}-${sanitizeAttachmentName(fileName)}`
}

export function validatePuzzleEvidenceReferenceInput(input = {}) {
  if (input?.includePuzzleEvidence !== true) return null
  const referenceId = input?.puzzleFailureEvidenceId
  if (referenceId === undefined || referenceId === null || referenceId === '') return null
  if (typeof referenceId !== 'string' || !UUID_PATTERN.test(referenceId)) {
    throw new FeedbackValidationError('FEEDBACK_EVIDENCE_UNAVAILABLE', '海图识别失败证据已失效，请重新复现或取消勾选海图证据')
  }
  return referenceId.toLowerCase()
}

export function createMessageObjectKey({ uid, feedbackId, clientMessageId, fileName, id = randomBytes(8).toString('hex') }) {
  return `${safeSegment(uid, 'anonymous')}/${safeSegment(feedbackId, 'feedback')}/messages/${safeSegment(clientMessageId, 'message')}/${safeSegment(id, 'file')}-${sanitizeAttachmentName(fileName)}`
}

export function validateFeedbackReply(input = {}) {
  const clientMessageId = String(input.clientMessageId || '').toLowerCase()
  const body = String(input.body || '').trim()
  if (!UUID_PATTERN.test(clientMessageId)) throw new FeedbackValidationError('FEEDBACK_CLIENT_MESSAGE_ID_INVALID', '回复标识无效，请重试')
  const length = textLength(body)
  if (length < 1 || length > 2000) throw new FeedbackValidationError('FEEDBACK_REPLY_INVALID', '回复内容需为 1–2000 个字符')
  const feedbackId = String(input.feedbackId || '').toLowerCase()
  if (!UUID_PATTERN.test(feedbackId)) throw new FeedbackValidationError('FEEDBACK_NOT_FOUND', '反馈不存在或无权访问')
  const diagnosticTier = resolveReplyDiagnosticTier(input)
  return { feedbackId, clientMessageId, body, diagnosticTier }
}

export function formatAttachmentSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
