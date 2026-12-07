import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FeedbackService } from '../electron/modules/feedback/service.js'
import { FeedbackCloudClient } from '../electron/modules/feedback/cloudClient.js'
import { safeCloudError } from '../electron/modules/feedback/auth.js'
import { submitFeedbackWithDiagnostics } from '../electron/modules/feedback/submission.js'
import {
  FeedbackEventStreamClient,
  hasActiveFeedbackConversation,
  isActiveFeedbackConversation,
  parseSseBlock
} from '../electron/modules/feedback/eventStream.js'
import {
  FeedbackValidationError,
  resolveReplyDiagnosticTier,
  resolveSubmitDiagnosticTier
} from '../electron/modules/feedback/validation.js'
import { reportPriceCheckError } from '../electron/modules/priceCheck/errorReport.js'
import { createPriceCheckErrorLog } from '../electron/modules/priceCheck/errorLog.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'

const config = { baseUrl: 'https://feedback.example.test' }
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const validInput = {
  category: 'bug',
  title: '分层诊断与附件测试',
  description: '用于验证基础诊断必带、详细诊断按需、剪贴板/拖拽/文本附件、预览与 SSE。',
  contact: '',
  attachmentTokens: []
}

function createService(cloud, overrides = {}) {
  return new FeedbackService({
    config,
    auth: { getSession: async () => ({ uid: 'uid-1', accessToken: 'token-123' }) },
    cloud,
    appVersion: '2.3.0',
    locale: 'zh-CN',
    logger: { warn() {} },
    ...overrides
  })
}

test('resolveSubmitDiagnosticTier 与 resolveReplyDiagnosticTier 语义清晰', () => {
  assert.equal(resolveSubmitDiagnosticTier({}), 'basic')
  assert.equal(resolveSubmitDiagnosticTier({ includeDiagnostics: false }), 'basic')
  assert.equal(resolveSubmitDiagnosticTier({ diagnosticTier: 'basic' }), 'basic')
  assert.equal(resolveSubmitDiagnosticTier({ diagnosticTier: 'detailed' }), 'detailed')
  assert.equal(resolveSubmitDiagnosticTier({ includeDiagnostics: true }), 'detailed')
  assert.equal(resolveSubmitDiagnosticTier({ diagnosticCaptureId: '11111111-1111-4111-8111-111111111111' }), 'detailed')

  assert.equal(resolveReplyDiagnosticTier({}), 'none')
  assert.equal(resolveReplyDiagnosticTier({ diagnosticTier: 'basic' }), 'basic')
  assert.equal(resolveReplyDiagnosticTier({ diagnosticTier: 'detailed' }), 'detailed')
  assert.throws(() => resolveReplyDiagnosticTier({ diagnosticTier: 'invalid' }), FeedbackValidationError)
})

test('submitFeedbackWithDiagnostics 透传 tier/captureId/rendererContext 且海图证据默认解耦', async () => {
  const captureId = '11111111-1111-4111-8111-111111111111'
  const evidenceId = '22222222-2222-4222-8222-222222222222'
  let capturedBuildPayload = null
  let savedDocument = null
  let readEvidenceCalled = false
  const streamStates = []

  const service = createService({
    uploadObject: async () => {},
    deleteObject: async () => {},
    createFeedback: async doc => { savedDocument = doc }
  }, {
    failureEvidence: {
      readEvidence: async () => { readEvidenceCalled = true; return null },
      clear: async () => ({ success: true })
    },
    eventStream: { syncActiveState: value => streamStates.push(value) }
  })

  const rendererContext = {
    modules: [{ id: 'priceCheck', state: 'attention', reasonCode: 'catalog_degraded' }],
    rendererHealth: [{ id: 'dpi', status: 'ready' }]
  }

  const result = await submitFeedbackWithDiagnostics({
    feedback: service,
    input: {
      ...validInput,
      diagnosticTier: 'detailed',
      diagnosticCaptureId: captureId,
      puzzleFailureEvidenceId: evidenceId,
      // 未显式 includePuzzleEvidence: true，不应自动捆绑海图证据
      rendererContext
    },
    diagnostics: {
      resolveCapture: async id => ({ captureId: id, status: 'completed' }),
      cancelCapture: async () => ({ success: true })
    },
    buildDiagnostics: async payload => {
      capturedBuildPayload = payload
      return { schemaVersion: 4, tier: payload.tier }
    }
  })

  assert.equal(result.success, true)
  assert.equal(readEvidenceCalled, false)
  assert.deepEqual(capturedBuildPayload, {
    tier: 'detailed',
    captureId,
    modules: rendererContext.modules,
    rendererHealth: rendererContext.rendererHealth
  })
  assert.equal(savedDocument.diagnostics_included, true)
  assert.equal(savedDocument.diagnostics_tier, 'detailed')
  assert.deepEqual(savedDocument.attachments.map(item => item.kind), ['diagnostics'])
  assert.deepEqual(streamStates, [true])
})

test('剪贴板图片、文本附件与拖拽文件支持安全校验、预览 DataURL 与提交上传', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'poe-feedback-attachments-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const droppedImage = path.join(root, 'shot.jpg')
  const fakePng = path.join(root, 'fake.png')
  const mzTxt = path.join(root, 'bad.txt')
  await writeFile(droppedImage, JPEG_HEADER)
  await writeFile(fakePng, Buffer.from('not-a-real-png-file'))
  await writeFile(mzTxt, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]))

  const uploaded = []
  let savedDocument = null
  const service = createService({
    uploadObject: async item => { uploaded.push(item) },
    deleteObject: async () => {},
    createFeedback: async doc => { savedDocument = doc }
  })

  // 1. 剪贴板 PNG 贴图
  const pasted = service.registerBufferAttachment({
    name: 'clipboard.png',
    mimeType: 'image/png',
    dataBase64: PNG_HEADER.toString('base64')
  })
  assert.equal(pasted.mimeType, 'image/png')
  assert.ok(pasted.previewDataUrl.startsWith('data:image/png;base64,'))

  // 伪造图片头被拒绝
  assert.throws(() => service.registerBufferAttachment({
    name: 'spoof.png',
    mimeType: 'image/png',
    dataBase64: Buffer.from('hello world').toString('base64')
  }), error => error.code === 'FEEDBACK_ATTACHMENT_TYPE')

  // 可执行文件头被拒绝
  assert.throws(() => service.registerBufferAttachment({
    name: 'evil.png',
    mimeType: 'image/png',
    dataBase64: Buffer.from([0x4d, 0x5a, 0x00, 0x00]).toString('base64')
  }), error => error.code === 'FEEDBACK_ATTACHMENT_UNSAFE')

  // 2. 文本附件
  const textAttachment = service.registerTextAttachment({
    name: 'price-check-item.txt',
    content: '物品类别: 戒指\n稀有度: 稀有\n测试物品文本',
    mimeType: 'text/plain'
  })
  assert.equal(textAttachment.mimeType, 'text/plain')
  assert.equal(textAttachment.previewDataUrl, null)

  // 3. 拖拽文件（合法图片 + 拒绝相对路径、伪造图片头、MZ 可执行头）
  const dropped = await service.registerDroppedFiles([droppedImage])
  assert.equal(dropped.length, 1)
  assert.ok(dropped[0].previewDataUrl.startsWith('data:image/jpeg;base64,'))

  await assert.rejects(() => service.registerDroppedFiles(['relative/path.png']), error => error.code === 'FEEDBACK_ATTACHMENT_INVALID')
  await assert.rejects(() => service.registerDroppedFiles([fakePng]), error => error.code === 'FEEDBACK_ATTACHMENT_TYPE')
  await assert.rejects(() => service.registerDroppedFiles([mzTxt]), error => error.code === 'FEEDBACK_ATTACHMENT_UNSAFE')

  // 提交合并上传（3 手动 + 1 基础诊断）
  const result = await service.submit({
    ...validInput,
    attachmentTokens: [pasted.token, textAttachment.token, dropped[0].token]
  }, {
    buildDiagnostics: async payload => ({ schemaVersion: 4, tier: payload.tier })
  })
  assert.equal(result.success, true)
  assert.equal(uploaded.length, 4)
  assert.deepEqual(savedDocument.attachments.map(item => item.kind), ['manual', 'manual', 'manual', 'diagnostics'])
})

test('追问回复支持补传基础或详细诊断且不占 5 个手动附件名额', async () => {
  const feedbackId = '11111111-1111-4111-8111-111111111111'
  const clientMessageId = '22222222-2222-4222-8222-222222222222'
  let savedMessage = null
  let receivedDiagPayload = null
  const streamStates = []

  const service = createService({
    uploadObject: async () => {},
    deleteObject: async () => {},
    listFeedback: async () => [{ id: feedbackId, status: 'in_progress' }],
    createMessage: async doc => { savedMessage = doc; return doc }
  }, {
    eventStream: { syncActiveState: value => streamStates.push(value) }
  })

  const tokens = Array.from({ length: 5 }, (_, index) => service.registerTextAttachment({
    name: `note-${index + 1}.txt`,
    content: `content-${index + 1}`
  }).token)

  const rendererContext = { modules: [{ id: 'localization', state: 'ready' }], rendererHealth: [] }
  const result = await service.reply({
    feedbackId,
    clientMessageId,
    body: '已按要求补传详细诊断',
    attachmentTokens: tokens,
    diagnosticTier: 'detailed',
    rendererContext
  }, {
    buildDiagnostics: async payload => {
      receivedDiagPayload = payload
      return { schemaVersion: 4, tier: payload.tier }
    }
  })

  assert.equal(result.success, true)
  assert.equal(result.diagnosticsTier, 'detailed')
  assert.deepEqual(receivedDiagPayload, { tier: 'detailed', ...rendererContext })
  assert.equal(savedMessage.attachments.length, 6)
  assert.deepEqual(savedMessage.attachments.map(item => item.kind), ['manual', 'manual', 'manual', 'manual', 'manual', 'diagnostics'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(streamStates, [true])
})

test('previewAttachment 同源拉取图片、校验魔数并在 403 过期时自动重新签发一次', async t => {
  let origin = ''
  let expiredDownloads = 0
  let freshDownloads = 0
  let resignCalls = 0
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin)
    if (url.pathname === '/api/client/v1/attachments/download-urls') {
      resignCalls += 1
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify([{ path: 'uid/FB-1/shot.png', fullSignedURL: '/objects/fresh.png' }]))
      return
    }
    if (url.pathname === '/objects/expired.png') {
      expiredDownloads += 1
      response.writeHead(403, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ code: 'EXPIRED' }))
      return
    }
    if (url.pathname === '/objects/fresh.png') {
      freshDownloads += 1
      response.writeHead(200, { 'Content-Type': 'image/png' })
      response.end(PNG_HEADER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
  t.after(() => new Promise(resolve => server.close(resolve)))

  const localConfig = { baseUrl: origin, allowLoopbackHttp: true }
  const auth = { getSession: async () => ({ uid: 'uid', accessToken: 'tok' }), invalidate() {} }
  const cloud = new FeedbackCloudClient({ config: localConfig, auth })
  const service = new FeedbackService({ config: localConfig, auth, cloud, appVersion: '2.3.0', logger: { warn() {} } })

  const preview = await service.previewAttachment({
    feedbackId: 'fb-1',
    objectKey: 'uid/FB-1/shot.png',
    downloadUrl: `${origin}/objects/expired.png`,
    mimeType: 'image/png'
  })
  assert.equal(preview.success, true)
  assert.equal(expiredDownloads, 1)
  assert.equal(resignCalls, 1)
  assert.equal(freshDownloads, 1)
  assert.equal(preview.dataUrl, `data:image/png;base64,${PNG_HEADER.toString('base64')}`)

  // 非图片 MIME 拒绝预览
  const nonImage = await service.previewAttachment({
    downloadUrl: `${origin}/objects/fresh.png`,
    mimeType: 'application/json'
  })
  assert.equal(nonImage.success, false)
  assert.equal(nonImage.errorCode, 'FEEDBACK_ATTACHMENT_TYPE')

  // 跨域地址拒绝预览
  const crossOrigin = await service.previewAttachment({
    downloadUrl: 'https://evil.example/a.png',
    mimeType: 'image/png'
  })
  assert.equal(crossOrigin.success, false)
})

test('safeCloudError 映射明确业务错误码为中文且不泄露服务端内部细节', () => {
  assert.match(safeCloudError({ code: 'FEEDBACK_INVALID_INPUT' }, 400).message, /格式有误/)
  assert.match(safeCloudError({ code: 'FEEDBACK_ATTACHMENT_TOO_LARGE' }, 400).message, /10MB/)
  assert.match(safeCloudError({ code: 'FEEDBACK_ATTACHMENT_COUNT' }, 400).message, /数量超过上限/)
  assert.match(safeCloudError({ code: 'FEEDBACK_ATTACHMENT_TYPE' }, 400).message, /不支持/)
  assert.match(safeCloudError({ code: 'FEEDBACK_ATTACHMENT_TOTAL' }, 400).message, /30MB/)
  assert.match(safeCloudError({ code: 'FEEDBACK_REPLY_RATE_LIMITED' }, 429).message, /追问发送过于频繁/)
  assert.match(safeCloudError({ code: 'FEEDBACK_RATE_LIMITED' }, 429).message, /反馈提交过于频繁/)
  assert.match(safeCloudError({ code: 'UNKNOWN_SERVER_503', message: '/var/secret' }, 503).message, /维护或暂不可用/)
  assert.doesNotMatch(safeCloudError({ code: 'UNKNOWN_SERVER_503', message: '/var/secret' }, 503).message, /secret/)
})

test('条件式 SSE 活跃工单判定、401 刷新、事件解析、退避重连与无活跃工单断开', async t => {
  const now = Date.parse('2026-12-06T12:00:00.000Z')
  assert.equal(isActiveFeedbackConversation({ status: 'new', lastActivityAt: '2026-01-01T00:00:00Z' }, now), true)
  assert.equal(isActiveFeedbackConversation({ status: 'in_progress', lastActivityAt: '2026-01-01T00:00:00Z' }, now), true)
  assert.equal(isActiveFeedbackConversation({ status: 'closed', lastActivityAt: '2026-12-06T11:00:00Z' }, now), false)
  assert.equal(isActiveFeedbackConversation({ status: 'resolved', lastActivityAt: '2026-12-03T12:00:00Z' }, now), true)
  assert.equal(isActiveFeedbackConversation({ status: 'resolved', lastActivityAt: '2026-11-20T12:00:00Z' }, now), false)
  assert.equal(hasActiveFeedbackConversation([{ status: 'closed', lastActivityAt: '2026-12-06T11:00:00Z' }], now), false)

  assert.deepEqual(parseSseBlock(': ping\nevent: feedback_reply\ndata: {"feedbackId":"1"}\n'), {
    event: 'feedback_reply',
    data: '{"feedbackId":"1"}'
  })

  // 真实本机 HTTP SSE 服务联调：401 刷新一次 + 推送 reply/status 事件 + syncActiveState(false) 断开
  let connections = 0
  const receivedHeaders = []
  let activeResponse = null
  let origin = ''
  const server = createServer((request, response) => {
    receivedHeaders.push(request.headers)
    connections += 1
    if (request.headers.authorization === 'Bearer stale-token') {
      response.writeHead(401, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ code: 'UNAUTHORIZED' }))
      return
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    })
    activeResponse = response
    response.write(': ping\n\n')
    response.write('event: connected\ndata: {"ok":true}\n\n')
    response.write('event: feedback_reply\ndata: {"feedbackId":"fb-uuid-1","messageId":"m-1","createdAt":"2026-12-06T12:00:00Z"}\n\n')
    response.write('event: feedback_status\ndata: {"feedbackId":"fb-uuid-1","status":"in_progress","updatedAt":"2026-12-06T12:01:00Z"}\n\n')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
  t.after(() => {
    try { activeResponse?.end() } catch {}
    return new Promise(resolve => server.close(resolve))
  })

  let invalidated = 0
  const tokens = ['stale-token', 'fresh-token']
  const events = []
  const stream = new FeedbackEventStreamClient({
    config: { baseUrl: origin, allowLoopbackHttp: true },
    auth: {
      invalidate() { invalidated += 1 },
      async getSession() { return { uid: 'uid-1', accessToken: tokens.shift() || 'fresh-token' } }
    },
    onEvent: payload => events.push(payload),
    logger: { warn() {} }
  })

  // 无活跃工单时不连接
  assert.equal(stream.syncActiveState(false), false)
  assert.equal(connections, 0)

  // 有活跃工单时连接并消费事件
  assert.equal(stream.syncActiveState(true), true)
  await new Promise(resolve => {
    const check = () => (events.length >= 2 ? resolve() : setTimeout(check, 15))
    check()
  })

  assert.equal(invalidated, 1)
  assert.equal(connections, 2)
  assert.equal(receivedHeaders[1].origin, undefined)
  assert.equal(receivedHeaders[1].authorization, 'Bearer fresh-token')
  assert.deepEqual(events, [
    { type: 'feedback_reply', feedbackId: 'fb-uuid-1', messageId: 'm-1', createdAt: '2026-12-06T12:00:00Z' },
    { type: 'feedback_status', feedbackId: 'fb-uuid-1', status: 'in_progress', updatedAt: '2026-12-06T12:01:00Z' }
  ])

  stream.syncActiveState(false)
  assert.equal(stream.state.active, false)
  stream.stop()

  // 验证指数退避序列（含抖动）
  const timers = []
  const backoffStream = new FeedbackEventStreamClient({
    config,
    auth: { getSession: async () => ({ uid: 'u', accessToken: 't' }) },
    fetchImpl: async () => new Response('', { status: 503 }),
    scheduler: {
      setTimeout: (cb, delay) => { const item = { cb, delay, unref() {} }; timers.push(item); return item },
      clearTimeout: () => {}
    },
    random: () => 0.5, // jitterFactor = 1.0
    logger: { warn() {} }
  })
  assert.equal(backoffStream.nextBackoffDelayMs(), 3000)
  assert.equal(backoffStream.nextBackoffDelayMs(), 6000)
  assert.equal(backoffStream.nextBackoffDelayMs(), 15000)
  assert.equal(backoffStream.nextBackoffDelayMs(), 30000)
  assert.equal(backoffStream.nextBackoffDelayMs(), 60000)
  assert.equal(backoffStream.nextBackoffDelayMs(), 60000)
})

test('reportPriceCheckError 默认附带基础诊断与脱敏 price-check-error-context.json 附件', async () => {
  const errorLog = createPriceCheckErrorLog()
  const recorded = errorLog.record({
    stage: 'query',
    error: Object.assign(new Error('查询失败：C:\\Users\\Alice\\secret.log POESESSID=abc123456 user@example.com'), { code: 'QUERY_FAILED' }),
    league: 'Keepers',
    itemText: '物品类别: 戒指\n稀有度: 稀有\n测试戒指\nBearer my-secret-token-xyz',
    query: { query: { name: '测试戒指', stats: [] } },
    rules: { source: 'cloud', releaseId: '20261206-01', ruleSeq: 128, gameVersion: '3.30.0' }
  })

  const uploaded = []
  let savedDocument = null
  const feedbackService = createService({
    uploadObject: async item => uploaded.push(item),
    deleteObject: async () => {},
    createFeedback: async doc => { savedDocument = doc }
  })

  let diagPayload = null
  const service = {
    getErrorLogEntry: id => ({
      entry: errorLog.get(id),
      appVersion: '2.3.0',
      server: '国际服',
      rules: { source: 'cloud', releaseId: '20261206-01', ruleSeq: 128, gameVersion: '3.30.0' }
    }),
    getReportedFeedbackId: () => '',
    markErrorReported: () => {}
  }

  const response = await reportPriceCheckError(service, feedbackService, recorded.id, {
    buildDiagnostics: async payload => {
      diagPayload = payload
      return { schemaVersion: 4, tier: payload.tier }
    }
  })

  assert.equal(response.success, true)
  assert.deepEqual(diagPayload, { tier: 'basic' })
  assert.equal(savedDocument.diagnostics_included, true)
  assert.equal(savedDocument.diagnostics_tier, 'basic')
  assert.doesNotMatch(savedDocument.description, /Alice|abc123456|user@example\.com|my-secret-token-xyz/)
  assert.deepEqual(savedDocument.attachments.map(item => item.kind), ['price-check-error', 'diagnostics'])
  assert.equal(savedDocument.attachments[0].name, 'price-check-error-context.json')

  const contextJson = uploaded[0].body.toString('utf8')
  assert.doesNotMatch(contextJson, /Alice|abc123456|user@example\.com|my-secret-token-xyz/)
  const parsedContext = JSON.parse(contextJson)
  assert.equal(parsedContext.entry.code, 'QUERY_FAILED')
  assert.equal(parsedContext.entry.query.query.name, '测试戒指')
})

test('serverIpcPolicy 放行全部新增反馈与诊断预览 IPC 且 preload/bootstrap 装配一致', () => {
  const newChannels = [
    'feedback:add-clipboard-image',
    'feedback:register-dropped-files',
    'feedback:add-text-attachment',
    'feedback:preview-attachment',
    'feedback:realtime-event',
    'system-preview-diagnostics'
  ]
  for (const channel of newChannels) {
    assert.equal(serverChannelFailure({ id: 'cn', capabilities: {} }, channel, false, []), null, `cn should allow ${channel}`)
    assert.equal(serverChannelFailure({ id: 'international', capabilities: {} }, channel, false, []), null, `intl should allow ${channel}`)
  }

  const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  const feedbackIpc = readFileSync(new URL('../electron/modules/ipc/feedback.js', import.meta.url), 'utf8')
  const createServices = readFileSync(new URL('../electron/bootstrap/createServices.js', import.meta.url), 'utf8')
  const registerAllIpc = readFileSync(new URL('../electron/bootstrap/registerAllIpc.js', import.meta.url), 'utf8')

  for (const needle of [
    'previewDiagnostics', 'system-preview-diagnostics',
    'addFeedbackClipboardImage', 'feedback:add-clipboard-image',
    'registerFeedbackDroppedFiles', 'feedback:register-dropped-files',
    'addFeedbackTextAttachment', 'feedback:add-text-attachment',
    'previewFeedbackAttachment', 'feedback:preview-attachment',
    'onFeedbackRealtimeEvent', 'feedback:realtime-event'
  ]) {
    assert.ok(preload.includes(needle), `preload missing ${needle}`)
  }
  for (const needle of [
    'feedback:add-clipboard-image',
    'feedback:register-dropped-files',
    'feedback:add-text-attachment',
    'feedback:preview-attachment'
  ]) {
    assert.ok(feedbackIpc.includes(needle), `ipc/feedback.js missing ${needle}`)
  }
  assert.match(createServices, /createPythonLogBuffer/)
  assert.match(createServices, /setSharedPythonLogBuffer/)
  assert.match(createServices, /FeedbackEventStreamClient/)
  assert.match(createServices, /feedbackEventStream\?\.stop\(\)/)
  assert.match(registerAllIpc, /diagnosticProviders:/)
  assert.match(registerAllIpc, /pythonLogBuffer: services\.pythonLogBuffer/)
  assert.match(registerAllIpc, /disableGpu: Boolean\(lifecycle\.startupSafeMode\) \|\| process\.argv\.includes\('--disable-gpu'\)/)
})
