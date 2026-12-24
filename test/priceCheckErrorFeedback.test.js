import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'
import {
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_TITLE_MAX_LENGTH,
  buildPriceCheckFeedbackDraft,
  formatAnalysisRulesSummary,
  formatAnalysisRulesTag,
  formatPriceCheckErrorEntry,
  formatPriceCheckErrorLog
} from '../src/domains/priceCheck/priceCheckErrorReport.js'
import { useFeedbackDraftStore } from '../src/stores/feedbackDraft.js'
import { useAnalysisRulesStore } from '../src/stores/analysisRules.js'
import { electronApi } from '../src/api/electron.js'
import { searchSettingsItems } from '../src/domains/settings/settingsSearchIndex.js'
import { createPriceCheckErrorLog } from '../electron/modules/priceCheck/errorLog.js'
import { reportPriceCheckError } from '../electron/modules/priceCheck/errorReport.js'
import { createDiagnosticsSnapshot, sanitizeDiagnosticEvent } from '../electron/modules/system/diagnostics.js'
import { collectRecentPriceCheckErrors, collectSubsystemStatuses } from '../electron/modules/system/diagnosticCollectors.js'
import {
  CONSECUTIVE_TRIGGER_FEEDBACK_ERROR_CODES,
  ERROR_FEEDBACK_MIN_OCCURRENCES,
  NON_REPORTABLE_ERROR_CODES,
  SECOND_TRIGGER_FEEDBACK_ERROR_CODES,
  createRuntimeErrorFeedbackCounter,
  evaluateErrorFeedbackVisibility,
  shouldShowErrorFeedbackButton
} from '../shared/errorFeedbackPolicy.js'

const source = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('buildPriceCheckFeedbackDraft 正确拼接云端规则版本、环境与物品原始文本', () => {
  const entry = {
    id: 'err-101',
    stage: 'parse',
    stageLabel: '解析物品文本',
    code: 'UNSUPPORTED_ITEM',
    failureCode: 'PARSE_EMPTY_BASE',
    message: '无法识别新赛季底材名称',
    league: 'S28 幻境',
    itemName: '星辰之冠',
    itemRarity: '稀有',
    itemCategory: '头部',
    itemBaseType: '灵能王冠',
    itemText: '物品类别: 头部\n稀有度: 稀有\n星辰之冠\n灵能王冠\n--------\n+92 最大生命',
    rules: {
      source: 'cloud',
      releaseId: '20261202-01',
      ruleSeq: 2026120201,
      gameVersion: '3.30.0'
    }
  }

  const draft = buildPriceCheckFeedbackDraft(entry, null, {
    appVersion: '2.2.0',
    server: '国服'
  })

  assert.equal(draft.category, 'bug')
  assert.equal(draft.title, '[物品分析异常] 星辰之冠')
  assert.ok(draft.title.length <= FEEDBACK_TITLE_MAX_LENGTH)
  assert.equal(draft.truncated, false)
  assert.match(draft.description, /云端热更 · 20261202-01 \(seq 2026120201\)/)
  assert.match(draft.description, /游戏版本 3\.30\.0/)
  assert.match(draft.description, /客户端 2\.2\.0 · 国服 · 联赛 S28 幻境/)
  assert.match(draft.description, /解析物品文本 · 错误码 UNSUPPORTED_ITEM（失败码 PARSE_EMPTY_BASE）/)
  assert.match(draft.description, /无法识别新赛季底材名称/)
  assert.match(draft.description, /物品类别: 头部[\s\S]*\+92 最大生命/)
  assert.equal(draft.itemTextAttachment?.content, entry.itemText)
  assert.match(draft.itemTextAttachment?.fileName || '', /^price-check-item-.*\.txt$/)
})

test('buildPriceCheckFeedbackDraft 在记录缺少 rules 时回退到全局规则状态', () => {
  const entry = {
    code: 'STAT_UNMATCHED',
    stageLabel: '匹配交易词缀',
    message: '词缀未匹配',
    itemText: '物品类别: 戒指\n珊瑚戒指'
  }
  const fallbackRules = {
    source: 'builtin',
    builtinReleaseId: 'builtin-2.2.0',
    builtinRuleSeq: 2026120100,
    fallbackReason: '规则沙箱执行超时'
  }

  const draft = buildPriceCheckFeedbackDraft(entry, fallbackRules)

  assert.equal(draft.title, '[物品分析异常] STAT_UNMATCHED')
  assert.match(draft.description, /安装包内置 · builtin-2\.2\.0 \(seq 2026120100\)/)
  assert.match(draft.description, /已熔断回退：规则沙箱执行超时/)
  assert.match(draft.description, /珊瑚戒指/)
})

test('buildPriceCheckFeedbackDraft 严格限制标题不超过 80 字且不破坏代理对', () => {
  const longName = `${'超长物品名称测试'.repeat(12)}🔥✨`
  const draft = buildPriceCheckFeedbackDraft({
    itemName: longName,
    code: 'PARSE_ERROR'
  })

  assert.ok(draft.title.startsWith('[物品分析异常] '))
  assert.ok(draft.title.length <= FEEDBACK_TITLE_MAX_LENGTH)
  assert.ok([...draft.title].length <= FEEDBACK_TITLE_MAX_LENGTH)
  assert.ok(draft.title.endsWith('…'))
})

test('buildPriceCheckFeedbackDraft 超长报错信息优先压缩元数据，确保完整物品原始文本不被截断', () => {
  const itemText = Array.from({ length: 65 }, (_, i) => `词缀行 ${String(i + 1).padStart(2, '0')}: +${i + 10} 最大生命与元素抗性词缀说明`).join('\n')
  assert.ok(itemText.length > 1600 && itemText.length < 1820, `unexpected length ${itemText.length}`)

  const draft = buildPriceCheckFeedbackDraft({
    itemName: '长文本测试装备',
    itemRarity: '稀有',
    itemCategory: '胸甲',
    itemBaseType: '星界板甲',
    stageLabel: '生成查价模型',
    code: 'MODEL_ERROR',
    message: '超长错误详情说明 '.repeat(80),
    itemText
  }, {
    source: 'cloud',
    releaseId: '20261202-02',
    ruleSeq: 2026120202
  })

  assert.equal(draft.truncated, false)
  assert.ok(draft.description.length <= FEEDBACK_DESCRIPTION_MAX_LENGTH)
  assert.ok([...draft.description].length <= FEEDBACK_DESCRIPTION_MAX_LENGTH)
  assert.ok(draft.description.includes(itemText), '应优先完整保留物品原始文本')
})

test('buildPriceCheckFeedbackDraft 在物品原始文本本身超长时安全截断到 2000 字内并保留完整附件文本', () => {
  const hugeItemText = Array.from({ length: 120 }, (_, i) => `词缀条目 ${String(i + 1).padStart(3, '0')}: 增加 12% 火焰伤害与额外效果描述`).join('\n')
  assert.ok(hugeItemText.length > 2500)

  const draft = buildPriceCheckFeedbackDraft({
    itemName: '超大文本物品',
    code: 'PARSE_OVERFLOW',
    itemText: hugeItemText
  })

  assert.equal(draft.truncated, true)
  assert.ok(draft.description.length <= FEEDBACK_DESCRIPTION_MAX_LENGTH)
  assert.ok([...draft.description].length <= FEEDBACK_DESCRIPTION_MAX_LENGTH)
  assert.match(draft.description, /超出 2000 字上限已截断/)
  assert.equal(draft.itemTextAttachment?.content, hugeItemText)
})

test('buildPriceCheckFeedbackDraft 对空对象与缺失字段安全兜底', () => {
  const draft = buildPriceCheckFeedbackDraft(null, null)

  assert.equal(draft.category, 'bug')
  assert.equal(draft.title, '[物品分析异常] 未知物品')
  assert.equal(draft.truncated, false)
  assert.equal(draft.itemTextAttachment, null)
  assert.match(draft.description, /安装包内置（版本未知）/)
  assert.match(draft.description, /本次错误没有可用的物品原始文本/)
  assert.ok(draft.description.length <= FEEDBACK_DESCRIPTION_MAX_LENGTH)
})

test('formatPriceCheckErrorLog 与 formatPriceCheckErrorEntry 导出包含分析规则版本信息', () => {
  assert.equal(formatAnalysisRulesTag({ source: 'cloud', releaseId: '20261202-01' }), '云端规则 20261202-01')
  assert.equal(formatAnalysisRulesTag({ source: 'builtin' }), '内置规则')
  assert.equal(
    formatAnalysisRulesTag({ source: 'builtin', builtinReleaseId: 'b1', fallbackReason: 'timeout' }),
    '内置规则 b1（已熔断回退）'
  )
  assert.match(
    formatAnalysisRulesSummary({ source: 'cloud', releaseId: '20261202-01', ruleSeq: 2026120201 }),
    /云端热更 · 20261202-01 \(seq 2026120201\)/
  )

  const report = formatPriceCheckErrorLog({
    appVersion: '2.2.0',
    server: '国际服',
    startedAt: '2026-12-02T09:00:00.000Z',
    rules: {
      source: 'builtin',
      builtinReleaseId: 'builtin-2.2.0',
      builtinRuleSeq: 100
    },
    entries: [
      {
        id: 'err-1',
        timestamp: '2026-12-02T09:05:00.000Z',
        stageLabel: '解析物品文本',
        code: 'PARSE_FAILED',
        message: '解析失败',
        itemText: 'Rarity: Rare\nTest Ring',
        rules: {
          source: 'cloud',
          releaseId: '20261202-01',
          ruleSeq: 2026120201,
          gameVersion: '3.30.0'
        }
      },
      {
        id: 'err-2',
        timestamp: '2026-12-02T09:06:00.000Z',
        stageLabel: '查询官方交易接口',
        code: 'QUERY_ERROR',
        message: '查询失败',
        itemText: 'Rarity: Unique\nHeadhunter'
      }
    ]
  })

  assert.match(report, /- 分析规则：安装包内置 · builtin-2\.2\.0 \(seq 100\)/)
  assert.match(report, /- 分析规则：云端热更 · 20261202-01 \(seq 2026120201\) · 游戏版本 3\.30\.0/)
  const singleEntry = formatPriceCheckErrorEntry({
    timestamp: '2026-12-02T09:05:00.000Z',
    stageLabel: '解析物品文本',
    code: 'PARSE_FAILED',
    message: '解析失败',
    rules: { source: 'cloud', releaseId: '20261202-09', ruleSeq: 9 }
  })
  assert.match(singleEntry, /- 分析规则：云端热更 · 20261202-09 \(seq 9\)/)
})

test('feedbackDraft store 支持设置并一次性消费查价错误预填草稿', () => {
  setActivePinia(createPinia())
  const store = useFeedbackDraftStore()
  assert.equal(store.hasDraft, false)

  const created = store.setDraftFromPriceCheckError(
    { id: 'err-9', itemName: '测试护身符', code: 'PARSE_ERR', itemText: '物品类别: 护身符\n测试护身符' },
    { source: 'cloud', releaseId: '20261202-01', ruleSeq: 1 }
  )
  assert.equal(store.hasDraft, true)
  assert.equal(created.category, 'bug')
  assert.equal(created.title, '[物品分析异常] 测试护身符')

  const consumed = store.consumeDraft()
  assert.equal(consumed.title, '[物品分析异常] 测试护身符')
  assert.equal(store.hasDraft, false)
  assert.equal(store.consumeDraft(), null)
})

test('analysisRules store 兼容无 electron 环境并在接入接口时支持状态加载、检查、重置与推送订阅', async (t) => {
  const original = electronApi.analysisRules
  t.after(() => {
    if (original === undefined) delete electronApi.analysisRules
    else electronApi.analysisRules = original
  })

  // 1. 无 analysisRules 接口（浏览器预览降级）
  delete electronApi.analysisRules
  setActivePinia(createPinia())
  const fallbackStore = useAnalysisRulesStore()
  assert.equal(fallbackStore.available, false)
  const fallbackStatus = await fallbackStore.loadStatus()
  assert.equal(fallbackStatus.source, 'builtin')
  assert.equal(fallbackStore.initialized, true)

  // 2. 接入约定契约接口
  let listener = null
  let unsubscribed = false
  electronApi.analysisRules = {
    getStatus: async () => ({
      source: 'builtin',
      releaseId: 'builtin-1',
      ruleSeq: 1,
      builtinReleaseId: 'builtin-1',
      builtinRuleSeq: 1,
      status: 'idle'
    }),
    checkUpdate: async () => ({
      source: 'cloud',
      releaseId: '20261202-01',
      ruleSeq: 2026120201,
      gameVersion: '3.30.0',
      notes: '修复国际服底材',
      status: 'updated',
      lastCheckedAt: '2026-12-02T09:10:00.000Z',
      lastError: '',
      fallbackReason: ''
    }),
    resetBuiltin: async () => ({
      source: 'builtin',
      releaseId: 'builtin-1',
      ruleSeq: 1,
      status: 'idle',
      lastError: '',
      fallbackReason: ''
    }),
    onStatusChanged: (cb) => {
      listener = cb
      return () => { unsubscribed = true }
    }
  }

  setActivePinia(createPinia())
  const store = useAnalysisRulesStore()
  assert.equal(store.available, true)
  await store.loadStatus()
  assert.equal(store.status.source, 'builtin')
  assert.equal(typeof listener, 'function')

  await store.checkUpdate()
  assert.equal(store.isCloud, true)
  assert.equal(store.status.releaseId, '20261202-01')

  listener({ source: 'builtin', status: 'fallback', fallbackReason: '沙箱超时' })
  assert.equal(store.isCloud, false)
  assert.equal(store.isFallback, true)
  assert.equal(store.status.fallbackReason, '沙箱超时')

  await store.resetToBuiltin()
  assert.equal(store.status.source, 'builtin')
  assert.equal(store.isFallback, false)

  store.dispose()
  assert.equal(unsubscribed, true)
})

test('系统设置、查价页、错误日志弹窗与反馈页完成双入口与一键反馈闭环接入', () => {
  const systemPanel = source('../src/domains/settings/panels/SystemSettingsPanel.vue')
  const priceCheckView = source('../src/domains/priceCheck/PriceCheckView.vue')
  const errorDialog = source('../src/domains/priceCheck/PriceCheckErrorLogDialog.vue')
  const feedbackView = source('../src/domains/settings/FeedbackSettings.vue')
  const statusCard = source('../src/components/common/AnalysisRulesStatusCard.vue')

  assert.match(systemPanel, /data-setting-section="analysis-rules"/)
  assert.match(systemPanel, /物品分析规则热更新/)
  assert.match(systemPanel, /<AnalysisRulesStatusCard\s*\/>/)
  assert.ok(systemPanel.indexOf('data-setting-section="updates"') < systemPanel.indexOf('data-setting-section="analysis-rules"'))

  const ruleSearch = searchSettingsItems('规则热更新')
  assert.equal(ruleSearch[0]?.tab, 'system')
  assert.equal(ruleSearch[0]?.sectionId, 'analysis-rules')

  assert.match(priceCheckView, /<AnalysisRulesStatusCard\s+compact\s*\/>/)
  assert.match(statusCard, /云端热更/)
  assert.match(statusCard, /安装包内置/)
  assert.match(statusCard, /检查规则更新/)
  assert.match(statusCard, /切回内置规则/)

  assert.match(errorDialog, /一键反馈此物品/)
  assert.match(errorDialog, /setDraftFromPriceCheckError/)
  assert.match(errorDialog, /settingsRoute\('feedback'\)/)
  assert.match(errorDialog, /formatAnalysisRulesTag/)

  assert.match(feedbackView, /useFeedbackDraftStore/)
  assert.match(feedbackView, /consumeDraft/)
  assert.match(feedbackView, /已自动带入物品分析错误上下文，可直接补充说明后提交/)

  const overlayView = source('../src/domains/priceCheck/PriceCheckOverlayView.vue')
  assert.match(overlayView, /report-error-btn/)
  assert.match(overlayView, /一键上报错误/)
  assert.match(overlayView, /reportCurrentError/)
  assert.match(statusCard, /解除熔断并重试/)
  assert.match(statusCard, /visibleLastError/)
})

test('reportPriceCheckError 支持从查价报错直接一键提交并防止重复上报', async () => {
  const errorLog = createPriceCheckErrorLog()
  const recorded = errorLog.record({
    stage: 'parse',
    error: Object.assign(new Error('有 1 行中文未匹配当前汉化资源：可透過限定通貨調整'), { code: 'LOCALIZATION_UNRESOLVED' }),
    league: 'Covens',
    itemText: '物品类别: 地图\n稀 有 度: 稀有\n梦魇地图\n--------\n可透過限定通貨調整',
    rules: { source: 'builtin', releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
  })

  const reportedMap = new Map()
  const service = {
    getErrorLogEntry: (id) => ({
      entry: errorLog.get(id),
      appVersion: '2.2.0',
      server: '国际服',
      rules: { source: 'builtin', releaseId: 'builtin-2.2.0', ruleSeq: 2026120200, gameVersion: '3.30.0' }
    }),
    getReportedFeedbackId: (id) => reportedMap.get(id) || '',
    markErrorReported: (id, feedbackId) => reportedMap.set(id, feedbackId)
  }

  const submittedPayloads = []
  const feedback = {
    submit: async (payload) => {
      submittedPayloads.push(payload)
      return { success: true, id: 'rec-1', feedbackId: 'FB-20261202-01' }
    }
  }

  const first = await reportPriceCheckError(service, feedback, recorded.id)
  assert.equal(first.success, true)
  assert.equal(first.data.feedbackId, 'FB-20261202-01')
  assert.equal(first.data.alreadyReported, false)
  assert.equal(submittedPayloads.length, 1)
  assert.equal(submittedPayloads[0].category, 'bug')
  assert.match(submittedPayloads[0].description, /可透過限定通貨調整/)
  assert.match(submittedPayloads[0].description, /LOCALIZATION_UNRESOLVED/)

  // 重复点击不会二次提交
  const second = await reportPriceCheckError(service, feedback, recorded.id)
  assert.equal(second.success, true)
  assert.equal(second.data.alreadyReported, true)
  assert.equal(second.data.feedbackId, 'FB-20261202-01')
  assert.equal(submittedPayloads.length, 1)

  // 反馈服务不可用时给出清晰失败原因
  const unavailable = await reportPriceCheckError({
    ...service,
    getReportedFeedbackId: () => ''
  }, null, recorded.id)
  assert.equal(unavailable.success, false)
  assert.equal(unavailable.error.code, 'FEEDBACK_SERVICE_UNAVAILABLE')
})

test('错误反馈共享策略保持禁止反馈集合，并对明确原因错误按同运行同功能同错误码第 2 次独立触发收敛', async (t) => {
  const overlayView = source('../src/domains/priceCheck/PriceCheckOverlayView.vue')
  const errorDialog = source('../src/domains/priceCheck/PriceCheckErrorLogDialog.vue')
  const match = overlayView.match(/const NON_REPORTABLE_ERROR_CODES = new Set\(\[([\s\S]*?)\]\)/)
  assert.ok(match, '应定义 NON_REPORTABLE_ERROR_CODES 集合')
  for (const code of ['RATE_LIMITED', 'QUERY_TOO_COMPLEX', 'UNAUTHENTICATED', 'PRICE_CHECK_DISABLED', 'UNSUPPORTED_POE2_ITEM', 'LOCALIZATION_UNAVAILABLE']) {
    assert.match(match[1], new RegExp(`['"]${code}['"]`), `NON_REPORTABLE_ERROR_CODES 应包含 ${code}`)
    assert.equal(NON_REPORTABLE_ERROR_CODES.has(code), true)
    assert.equal(shouldShowErrorFeedbackButton({ feature: 'priceCheck', errorCode: code, occurrenceCount: 1 }), false)
    assert.equal(shouldShowErrorFeedbackButton({ feature: 'priceCheck', errorCode: code, occurrenceCount: 5 }), false)
  }
  assert.equal(ERROR_FEEDBACK_MIN_OCCURRENCES, 2)
  assert.match(overlayView, /shouldShowErrorFeedbackButton/)
  assert.match(overlayView, /errorFeedbackCount/)
  assert.match(errorDialog, /shouldShowErrorFeedbackButton/)
  assert.match(errorDialog, /canFeedbackEntry/)

  // 明确原因且有操作提示的错误：第 1 次隐藏、第 2 次独立触发起显示
  for (const code of SECOND_TRIGGER_FEEDBACK_ERROR_CODES) {
    assert.equal(shouldShowErrorFeedbackButton({ feature: 'priceCheck', errorCode: code, occurrenceCount: 1 }), false, `${code} 首次应隐藏`)
    assert.equal(shouldShowErrorFeedbackButton({ feature: 'priceCheck', errorCode: code, occurrenceCount: 2 }), true, `${code} 第二次应显示`)
  }
  assert.equal(SECOND_TRIGGER_FEEDBACK_ERROR_CODES.has('GAME_NOT_FOREGROUND'), true)
  assert.equal(SECOND_TRIGGER_FEEDBACK_ERROR_CODES.has('CLIPBOARD_CAPTURE_EMPTY'), true)

  // 未知或原因不明报错：沿用原策略，第 1 次即显示
  for (const code of ['API_INCOMPATIBLE', 'ACCESS_DENIED', 'INVALID_REQUEST', 'LOCALIZATION_UNRESOLVED', 'IDENTITY_UNRESOLVED', 'PARSE_FAILED', 'SOME_UNKNOWN_ERROR']) {
    assert.equal(shouldShowErrorFeedbackButton({ feature: 'priceCheck', errorCode: code, occurrenceCount: 1 }), true, `${code} 首次应显示`)
  }

  // 同一次运行中按「功能 + 错误码」严格隔离，不同错误互不影响
  const counter = createRuntimeErrorFeedbackCounter()
  assert.equal(counter.recordTrigger('priceCheck', 'GAME_NOT_FOREGROUND'), 1)
  assert.equal(counter.recordTrigger('priceCheck', 'CLIPBOARD_CAPTURE_EMPTY'), 1)
  assert.equal(counter.recordTrigger('otherFeature', 'GAME_NOT_FOREGROUND'), 1)
  assert.equal(counter.getCount('priceCheck', 'GAME_NOT_FOREGROUND'), 1)
  assert.equal(counter.getCount('priceCheck', 'CLIPBOARD_CAPTURE_EMPTY'), 1)
  assert.equal(counter.recordTrigger('priceCheck', 'GAME_NOT_FOREGROUND'), 2)
  assert.equal(counter.getCount('priceCheck', 'GAME_NOT_FOREGROUND'), 2)
  assert.equal(counter.getCount('priceCheck', 'CLIPBOARD_CAPTURE_EMPTY'), 1)

  // 实际渲染查价浮窗验证按钮显隐与重绘/浮窗重建不丢状态
  const [{ fileURLToPath }, { createSSRApp, h }, { renderToString }, { load }, vuePlugin] = await Promise.all([
    import('node:url'),
    import('vue'),
    import('vue/server-renderer'),
    import('cheerio'),
    import('@vitejs/plugin-vue')
  ])
  const server = await createServer({
    configFile: false,
    plugins: [vuePlugin.default()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(async () => { await server.close() })
  const { default: PriceCheckOverlayView } = await server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')

  const renderErrorOverlay = async (previewState) => {
    const app = createSSRApp({
      render: () => h(PriceCheckOverlayView, { previewMode: true, previewState })
    })
    app.use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  const fgFirst = await renderErrorOverlay({
    status: 'error',
    error: { code: 'GAME_NOT_FOREGROUND', message: '游戏窗口当前不在前台', details: { exitCode: 23, foregroundBranch: 'title_mismatch', foregroundStage: 'copy', foregroundWindowKind: 'helper_overlay' } },
    errorFeedbackCount: 1
  })
  assert.match(fgFirst('.error-state-text').text(), /游戏窗口当前不在前台/)
  assert.equal(fgFirst('.report-error-btn').length, 0, 'GAME_NOT_FOREGROUND 首次应照常提示并隐藏反馈按钮')

  const fgSecond = await renderErrorOverlay({
    status: 'error',
    error: { code: 'GAME_NOT_FOREGROUND', message: '游戏窗口当前不在前台', details: { exitCode: 23 } },
    errorFeedbackCount: 2
  })
  assert.equal(fgSecond('.report-error-btn').length, 1, 'GAME_NOT_FOREGROUND 第二次独立触发应显示反馈按钮')
  assert.equal(fgSecond('.report-error-btn.report-error-btn--subtle').length, 1, 'preferReport=false 时反馈按钮应降级为次级样式')
  assert.equal(fgSecond('.report-error-btn').attr('data-report-priority'), 'subtle')

  const unknownFirst = await renderErrorOverlay({
    status: 'error',
    error: { code: 'API_INCOMPATIBLE', message: '交易接口响应异常' },
    errorFeedbackCount: 1
  })
  assert.equal(unknownFirst('.report-error-btn').length, 1, '原因不明错误首次应沿用原策略显示反馈按钮')
  assert.equal(unknownFirst('.report-error-btn.report-error-btn--subtle').length, 0, 'preferReport=true 时应保持主按钮样式')
  assert.equal(unknownFirst('.report-error-btn').attr('data-report-priority'), 'primary')

  const forbiddenSecond = await renderErrorOverlay({
    status: 'error',
    error: { code: 'RATE_LIMITED', message: '请求频率受限' },
    errorFeedbackCount: 3
  })
  assert.equal(forbiddenSecond('.report-error-btn').length, 0, '原本禁止反馈的错误即使多次触发也保持隐藏')

  // CLIPBOARD_CAPTURE_EMPTY 按连续触发次数门禁，且降级为次级样式避免与「关闭并返回游戏」主按钮视觉竞争
  assert.equal(CONSECUTIVE_TRIGGER_FEEDBACK_ERROR_CODES.has('CLIPBOARD_CAPTURE_EMPTY'), true)
  const sporadicPolicy = evaluateErrorFeedbackVisibility({
    feature: 'priceCheck',
    errorCode: 'CLIPBOARD_CAPTURE_EMPTY',
    occurrenceCount: 6,
    consecutiveCount: 1
  })
  assert.equal(sporadicPolicy.visible, false, 'CLIPBOARD_CAPTURE_EMPTY 整日累计多次但非连续时应隐藏上报按钮')
  assert.equal(sporadicPolicy.consecutiveCount, 1)
  assert.equal(shouldShowErrorFeedbackButton({
    feature: 'priceCheck',
    errorCode: 'CLIPBOARD_CAPTURE_EMPTY',
    occurrenceCount: 6,
    consecutiveCount: 2
  }), true, 'CLIPBOARD_CAPTURE_EMPTY 连续 2 次时应允许展示上报按钮')
  assert.equal(shouldShowErrorFeedbackButton({
    feature: 'priceCheck',
    errorCode: 'GAME_NOT_FOREGROUND',
    occurrenceCount: 2,
    consecutiveCount: 1
  }), true, '非连续门禁错误码仍按累计触发次数判断不受影响')

  const emptySporadic = await renderErrorOverlay({
    status: 'error',
    error: {
      code: 'CLIPBOARD_CAPTURE_EMPTY',
      message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
      details: { feedbackOccurrenceCount: 6, consecutiveCount: 1 }
    },
    errorFeedbackCount: 6,
    consecutiveCaptureEmptyCount: 1
  })
  assert.equal(emptySporadic('.error-primary-btn').text().trim(), '关闭并返回游戏')
  assert.equal(emptySporadic('.report-error-btn').length, 0, 'CLIPBOARD_CAPTURE_EMPTY 仅偶发 1 次（非连续）时即使累计多次也应隐藏上报按钮')

  const emptyConsecutive = await renderErrorOverlay({
    status: 'error',
    error: {
      code: 'CLIPBOARD_CAPTURE_EMPTY',
      message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
      details: { feedbackOccurrenceCount: 6, consecutiveCount: 2 }
    },
    errorFeedbackCount: 6,
    consecutiveCaptureEmptyCount: 2
  })
  assert.equal(emptyConsecutive('.error-primary-btn').text().trim(), '关闭并返回游戏')
  assert.equal(emptyConsecutive('.report-error-btn').length, 1, 'CLIPBOARD_CAPTURE_EMPTY 连续 2 次时应展示上报入口')
  assert.equal(emptyConsecutive('.report-error-btn.report-error-btn--subtle').length, 1, 'CLIPBOARD_CAPTURE_EMPTY 上报按钮应为弱化次级样式')
  assert.equal(emptyConsecutive('.report-error-btn').attr('data-report-priority'), 'subtle')

  const emptyDetailsOnlyConsecutive = await renderErrorOverlay({
    status: 'error',
    error: {
      code: 'CLIPBOARD_CAPTURE_EMPTY',
      message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
      details: { consecutiveCount: 2 }
    },
    errorFeedbackCount: 2
  })
  assert.equal(emptyDetailsOnlyConsecutive('.report-error-btn.report-error-btn--subtle').length, 1, '仅 details.consecutiveCount=2 时也应按连续次数展示弱化上报按钮')
})

test('前台校验失败最小脱敏诊断贯通 recentEvents、basic/detailed 诊断快照与错误草稿且首次即记录', async () => {
  const fgError = {
    code: 'GAME_NOT_FOREGROUND',
    message: '游戏窗口当前不在前台',
    details: {
      exitCode: 23,
      foregroundBranch: 'title_mismatch',
      foregroundStage: 'copy',
      foregroundWindowKind: 'helper_overlay',
      copyChannel: 'elevated-resident',
      windowTitle: '敏感标题-不应出现',
      processName: 'secret.exe',
      path: 'C:\\Users\\Alice\\secret.exe'
    }
  }

  const sanitizedEvent = sanitizeDiagnosticEvent({
    timestamp: '2026-12-21T13:38:36.008Z',
    sessionId: '22222222-2222-4222-8222-222222222222',
    appVersion: '2.6.5',
    area: 'priceCheck',
    operation: 'query',
    outcome: 'failed',
    reasonCode: 'foreground_lost',
    stageCode: 'capture',
    metadata: {
      errorCode: 'GAME_NOT_FOREGROUND',
      exitCode: 23,
      foregroundBranch: 'title_mismatch',
      foregroundStage: 'copy',
      foregroundWindowKind: 'helper_overlay',
      copyChannel: 'elevated-resident',
      windowTitle: '敏感标题-不应出现'
    }
  })
  assert.deepEqual(sanitizedEvent?.metadata, {
    errorCode: 'GAME_NOT_FOREGROUND',
    exitCode: 23,
    foregroundBranch: 'title_mismatch',
    foregroundStage: 'copy',
    foregroundWindowKind: 'helper_overlay',
    copyChannel: 'elevated-resident'
  })

  // 非白名单枚举值应被丢弃，防止自由文本或路径混入
  const rejectedEvent = sanitizeDiagnosticEvent({
    timestamp: '2026-12-21T13:38:36.008Z',
    sessionId: '22222222-2222-4222-8222-222222222222',
    appVersion: '2.6.5',
    area: 'priceCheck',
    operation: 'query',
    outcome: 'failed',
    reasonCode: 'foreground_lost',
    stageCode: 'capture',
    metadata: {
      errorCode: 'GAME_NOT_FOREGROUND',
      foregroundBranch: 'C:\\Users\\Alice\\leak',
      foregroundStage: 'raw-title',
      foregroundWindowKind: 'chrome.exe',
      copyChannel: 'unknown-channel'
    }
  })
  assert.deepEqual(rejectedEvent?.metadata, { errorCode: 'GAME_NOT_FOREGROUND' })

  const mockPriceCheck = {
    getStatus: () => ({
      enabled: true,
      league: 'S31赛季',
      authenticated: true,
      errorCount: 1,
      lastForegroundFailure: {
        foregroundBranch: 'title_mismatch',
        foregroundStage: 'copy',
        foregroundWindowKind: 'helper_overlay',
        copyChannel: 'elevated-resident',
        windowTitle: '敏感标题-不应出现',
        timestamp: '2026-12-21T13:38:35.944Z'
      }
    }),
    getErrorLog: () => ({
      entries: [{
        id: 'price-check-error-1',
        timestamp: '2026-12-21T13:38:35.944Z',
        stage: 'capture',
        stageLabel: '读取游戏物品',
        code: 'GAME_NOT_FOREGROUND',
        message: '游戏窗口当前不在前台',
        details: fgError.details
      }]
    })
  }

  const subsystems = await collectSubsystemStatuses({ priceCheck: mockPriceCheck })
  const collectedErrors = await collectRecentPriceCheckErrors(mockPriceCheck)

  const basicSnap = createDiagnosticsSnapshot({
    tier: 'basic',
    subsystems,
    recentEvents: [sanitizedEvent]
  })
  assert.deepEqual(basicSnap.subsystems.priceCheck.lastForegroundFailure, {
    foregroundBranch: 'title_mismatch',
    foregroundStage: 'copy',
    foregroundWindowKind: 'helper_overlay',
    copyChannel: 'elevated-resident',
    timestamp: '2026-12-21T13:38:35.944Z'
  })
  assert.doesNotMatch(JSON.stringify(basicSnap), /敏感标题|secret\.exe|Alice/)

  const detailedSnap = createDiagnosticsSnapshot({
    tier: 'detailed',
    subsystems,
    recentEvents: [sanitizedEvent],
    priceCheckErrors: collectedErrors
  })
  assert.deepEqual(detailedSnap.priceCheckErrors[0]?.details, {
    exitCode: 23,
    foregroundBranch: 'title_mismatch',
    foregroundStage: 'copy',
    foregroundWindowKind: 'helper_overlay',
    copyChannel: 'elevated-resident'
  })
  assert.doesNotMatch(JSON.stringify(detailedSnap), /敏感标题|secret\.exe|Alice/)

  const draft = buildPriceCheckFeedbackDraft({
    stageLabel: '读取游戏物品',
    code: 'GAME_NOT_FOREGROUND',
    message: '游戏窗口当前不在前台',
    details: fgError.details
  })
  assert.match(draft.description, /前台诊断：阶段 copy · 分支 title_mismatch · 窗口类别 helper_overlay · 通道 elevated-resident/)
  assert.doesNotMatch(draft.description, /敏感标题|secret\.exe|Alice/)
})

test('priceCheck store 按错误码区分本地配置/解析拦截与网络失败，避免 LOCALIZATION_UNAVAILABLE 误标为 request_failed/network', async (t) => {
  const storage = new Map()
  const previousStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key)
  }
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  t.after(async () => {
    await server.close()
    globalThis.localStorage = previousStorage
  })

  const [
    { electronApi: viteApi },
    { classifyPriceCheckDiagnosticFailure, usePriceCheckStore },
    { useFeatureModulesStore }
  ] = await Promise.all([
    server.ssrLoadModule('/src/api/electron.js'),
    server.ssrLoadModule('/src/stores/priceCheck.js'),
    server.ssrLoadModule('/src/stores/featureModules.js')
  ])

  const locUnavailable = classifyPriceCheckDiagnosticFailure({ code: 'LOCALIZATION_UNAVAILABLE' })
  assert.deepEqual(locUnavailable, {
    reasonCode: 'invalid_configuration',
    stageCode: 'configuration',
    metadata: { errorCode: 'LOCALIZATION_UNAVAILABLE' }
  })

  // 确认上报事件经诊断白名单清洗后在 findings 中归类为 configuration / invalid_configuration
  const sanitizedEvent = sanitizeDiagnosticEvent({
    timestamp: '2026-12-16T02:12:48.000Z',
    sessionId: '22222222-2222-4222-8222-222222222222',
    appVersion: '2.2.0',
    area: 'priceCheck',
    operation: 'query',
    outcome: 'failed',
    ...locUnavailable
  })
  assert.ok(sanitizedEvent)
  assert.equal(sanitizedEvent.reasonCode, 'invalid_configuration')
  assert.equal(sanitizedEvent.stageCode, 'configuration')
  assert.deepEqual(sanitizedEvent.metadata, { errorCode: 'LOCALIZATION_UNAVAILABLE' })

  const snapshot = createDiagnosticsSnapshot({
    tier: 'detailed',
    recentEvents: [sanitizedEvent]
  })
  assert.equal(snapshot.findings.length, 1)
  assert.equal(snapshot.findings[0].reasonCode, 'invalid_configuration')
  assert.equal(snapshot.findings[0].stageCode, 'configuration')
  assert.equal(snapshot.findings[0].suggestedCheckCode, 'check_configuration')

  // PoE2 物品、未解析中文词缀等本地解析拦截归入 parsing / data_invalid
  for (const code of ['UNSUPPORTED_POE2_ITEM', 'UNSUPPORTED_ITEM', 'LOCALIZATION_UNRESOLVED', 'LOCALIZATION_AMBIGUOUS', 'IDENTITY_UNRESOLVED', 'PARSE_FAILED']) {
    const classified = classifyPriceCheckDiagnosticFailure({ code })
    assert.equal(classified.reasonCode, 'data_invalid', `${code} 应归类为 data_invalid`)
    assert.equal(classified.stageCode, 'parsing', `${code} 应归类为 parsing`)
    assert.deepEqual(classified.metadata, { errorCode: code })
  }

  // 前台丢失、未登录、非 HTTP 响应解析异常与真实网络故障均应准确归类
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'GAME_NOT_FOREGROUND' }), {
    reasonCode: 'foreground_lost',
    stageCode: 'capture',
    metadata: { errorCode: 'GAME_NOT_FOREGROUND' }
  })
  const captureEmpty = classifyPriceCheckDiagnosticFailure({
    code: 'CLIPBOARD_CAPTURE_EMPTY',
    details: { elapsedMs: 806, retryCount: 1, timeoutMs: 800, clipboardState: 'sentinel' }
  })
  assert.deepEqual(captureEmpty, {
    reasonCode: 'clipboard_capture_empty',
    stageCode: 'capture',
    metadata: { errorCode: 'CLIPBOARD_CAPTURE_EMPTY', durationMs: 806, retryCount: 1, timeoutMs: 800 }
  })
  const sanitizedCaptureEmpty = sanitizeDiagnosticEvent({
    timestamp: '2026-12-21T08:51:35.540Z',
    sessionId: '22222222-2222-4222-8222-222222222222',
    appVersion: '2.6.5',
    area: 'priceCheck',
    operation: 'query',
    outcome: 'failed',
    ...captureEmpty
  })
  assert.ok(sanitizedCaptureEmpty)
  assert.equal(sanitizedCaptureEmpty.reasonCode, 'clipboard_capture_empty')
  assert.equal(sanitizedCaptureEmpty.stageCode, 'capture')
  assert.deepEqual(sanitizedCaptureEmpty.metadata, {
    errorCode: 'CLIPBOARD_CAPTURE_EMPTY',
    durationMs: 806,
    retryCount: 1,
    timeoutMs: 800
  })
  const captureEmptySnapshot = createDiagnosticsSnapshot({
    tier: 'detailed',
    recentEvents: [sanitizedCaptureEmpty]
  })
  assert.equal(captureEmptySnapshot.findings.length, 1)
  assert.equal(captureEmptySnapshot.findings[0].reasonCode, 'clipboard_capture_empty')
  assert.equal(captureEmptySnapshot.findings[0].stageCode, 'capture')
  assert.equal(captureEmptySnapshot.findings[0].suggestedCheckCode, 'check_clipboard_capture')
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'UNAUTHENTICATED' }), {
    reasonCode: 'authentication_required',
    stageCode: 'authentication',
    metadata: { errorCode: 'UNAUTHENTICATED' }
  })
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'API_INCOMPATIBLE' }), {
    reasonCode: 'response_parse_failed',
    stageCode: 'parsing',
    metadata: { errorCode: 'API_INCOMPATIBLE' }
  })
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'API_INCOMPATIBLE', details: { status: 502 } }), {
    reasonCode: 'request_failed',
    stageCode: 'network',
    metadata: { errorCode: 'API_INCOMPATIBLE', httpStatus: 502 }
  })
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'NETWORK_ERROR' }), {
    reasonCode: 'request_failed',
    stageCode: 'network',
    metadata: { errorCode: 'NETWORK_ERROR' }
  })
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'REQUEST_TIMEOUT' }), {
    reasonCode: 'network_timeout',
    stageCode: 'network',
    metadata: { errorCode: 'REQUEST_TIMEOUT' }
  })
  assert.deepEqual(classifyPriceCheckDiagnosticFailure({ code: 'RATE_LIMITED' }), {
    reasonCode: 'rate_limited',
    stageCode: 'network',
    metadata: { errorCode: 'RATE_LIMITED' }
  })

  // 端到端验证 checkHoveredItem() 捕获不同异常时向诊断系统上报正确事件
  const recordedEvents = []
  const origRecord = viteApi.system.recordDiagnosticEvent
  const origCapture = viteApi.priceCheck.capture
  const origGetErrorLog = viteApi.priceCheck.getErrorLog
  t.after(() => {
    viteApi.system.recordDiagnosticEvent = origRecord
    viteApi.priceCheck.capture = origCapture
    viteApi.priceCheck.getErrorLog = origGetErrorLog
  })
  viteApi.system.recordDiagnosticEvent = async (event) => {
    recordedEvents.push(event)
    return { recorded: true }
  }
  viteApi.priceCheck.getErrorLog = async () => ({ success: true, data: { count: 0, entries: [] } })

  setActivePinia(createPinia())
  useFeatureModulesStore().enable('price-check')
  const store = usePriceCheckStore()
  store.settings.enabled = true
  store.status = { enabled: true }

  const cases = [
    { error: { code: 'LOCALIZATION_UNAVAILABLE', message: '国际服未启用内置汉化' }, reasonCode: 'invalid_configuration', stageCode: 'configuration' },
    { error: { code: 'CLIPBOARD_CAPTURE_EMPTY', message: '没有从游戏捕获到物品，请确认鼠标正悬停在物品上', details: { elapsedMs: 805, retryCount: 1, timeoutMs: 800, clipboardState: 'sentinel' } }, reasonCode: 'clipboard_capture_empty', stageCode: 'capture' },
    { error: { code: 'UNSUPPORTED_POE2_ITEM', message: '暂不支持流放之路 2 物品' }, reasonCode: 'data_invalid', stageCode: 'parsing' },
    { error: { code: 'NETWORK_ERROR', message: '无法连接国际服交易接口' }, reasonCode: 'request_failed', stageCode: 'network' }
  ]
  for (const item of cases) {
    viteApi.priceCheck.capture = async () => ({ success: false, error: item.error })
    await assert.rejects(store.checkHoveredItem({ configurationGuideBypass: true }))
  }
  assert.equal(recordedEvents.length, 4)
  assert.deepEqual(
    recordedEvents.map(({ area, operation, outcome, reasonCode, stageCode, metadata }) => ({ area, operation, outcome, reasonCode, stageCode, metadata })),
    [
      { area: 'priceCheck', operation: 'query', outcome: 'failed', reasonCode: 'invalid_configuration', stageCode: 'configuration', metadata: { errorCode: 'LOCALIZATION_UNAVAILABLE' } },
      { area: 'priceCheck', operation: 'query', outcome: 'failed', reasonCode: 'clipboard_capture_empty', stageCode: 'capture', metadata: { errorCode: 'CLIPBOARD_CAPTURE_EMPTY', durationMs: 805, retryCount: 1, timeoutMs: 800 } },
      { area: 'priceCheck', operation: 'query', outcome: 'failed', reasonCode: 'data_invalid', stageCode: 'parsing', metadata: { errorCode: 'UNSUPPORTED_POE2_ITEM' } },
      { area: 'priceCheck', operation: 'query', outcome: 'failed', reasonCode: 'request_failed', stageCode: 'network', metadata: { errorCode: 'NETWORK_ERROR' } }
    ]
  )
})
