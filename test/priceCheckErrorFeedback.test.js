import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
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
