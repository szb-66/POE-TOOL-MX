import { extractForegroundDiagnosticFields } from './foregroundDiagnostic.js'

const SOURCE_LABELS = Object.freeze({
  capture: '自动查价（快捷键捕获）',
  manual: '历史文本查询',
  rerun: '重新查询或选择候选'
})

export const FEEDBACK_TITLE_MAX_LENGTH = 80
export const FEEDBACK_DESCRIPTION_MAX_LENGTH = 2000
const FEEDBACK_TITLE_PREFIX = '[物品分析异常] '

function text(value, fallback = '') {
  if (value == null) return fallback
  const normalized = String(value)
  return normalized || fallback
}

function sliceToFit(value, maxLength) {
  const input = String(value || '')
  if (maxLength <= 0) return ''
  if (input.length <= maxLength) return input
  let output = ''
  for (const ch of input) {
    if (output.length + ch.length > maxLength) break
    output += ch
  }
  return output
}

function truncateWithEllipsis(value, maxLength) {
  const input = String(value || '')
  if (input.length <= maxLength) return input
  if (maxLength <= 1) return sliceToFit(input, maxLength)
  return `${sliceToFit(input, maxLength - 1)}…`
}

export function normalizeAnalysisRulesInfo(rules) {
  if (!rules || typeof rules !== 'object') return null
  const source = rules.source === 'cloud' ? 'cloud' : (rules.source === 'builtin' ? 'builtin' : '')
  const releaseId = text(rules.releaseId).trim()
  const builtinReleaseId = text(rules.builtinReleaseId).trim()
  const ruleSeq = Number.isFinite(Number(rules.ruleSeq)) ? Number(rules.ruleSeq) : 0
  const builtinRuleSeq = Number.isFinite(Number(rules.builtinRuleSeq)) ? Number(rules.builtinRuleSeq) : 0
  const gameVersion = text(rules.gameVersion).trim()
  const fallbackReason = text(rules.fallbackReason).trim()
  if (!source && !releaseId && !builtinReleaseId && !ruleSeq && !builtinRuleSeq && !fallbackReason) {
    return null
  }
  return {
    source: source || 'builtin',
    releaseId: releaseId || (source === 'builtin' ? builtinReleaseId : ''),
    builtinReleaseId,
    ruleSeq,
    builtinRuleSeq,
    gameVersion,
    fallbackReason
  }
}

export function formatAnalysisRulesTag(rules) {
  const info = normalizeAnalysisRulesInfo(rules)
  if (!info) return '内置规则'
  if (info.source === 'cloud') {
    const version = info.releaseId || (info.ruleSeq > 0 ? `#${info.ruleSeq}` : '')
    return version ? `云端规则 ${version}` : '云端规则'
  }
  const version = info.releaseId || info.builtinReleaseId || (info.ruleSeq > 0 ? `#${info.ruleSeq}` : (info.builtinRuleSeq > 0 ? `#${info.builtinRuleSeq}` : ''))
  const base = version ? `内置规则 ${version}` : '内置规则'
  return info.fallbackReason ? `${base}（已熔断回退）` : base
}

export function formatAnalysisRulesSummary(rules) {
  const info = normalizeAnalysisRulesInfo(rules)
  if (!info) return '安装包内置（版本未知）'
  const sourceText = info.source === 'cloud' ? '云端热更' : '安装包内置'
  const version = info.releaseId || info.builtinReleaseId || '默认'
  const seq = info.ruleSeq > 0 ? info.ruleSeq : info.builtinRuleSeq
  const parts = [`${sourceText} · ${version}${seq > 0 ? ` (seq ${seq})` : ''}`]
  if (info.gameVersion) parts.push(`游戏版本 ${info.gameVersion}`)
  if (info.fallbackReason) parts.push(`已熔断回退：${info.fallbackReason}`)
  return parts.join(' · ')
}

function buildItemTextFileName(entry) {
  const rawName = text(entry?.itemName || entry?.itemBaseType || entry?.code, 'item')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  const safeName = sliceToFit(rawName || 'item', 36)
  return `price-check-item-${safeName}.txt`
}

function jsonBlock(value) {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function sourceLabel(value) {
  return SOURCE_LABELS[value] || '自动查价'
}

function itemHeadline(entry) {
  const parts = [entry.itemRarity, entry.itemCategory, entry.itemBaseType].filter(Boolean)
  return [entry.itemName, parts.length ? `（${parts.join(' · ')}）` : ''].filter(Boolean).join('')
}

export function formatPriceCheckErrorEntry(entry, index = 0, fallbackRules = null) {
  const lines = []
  const repeat = Number(entry.repeatCount) > 1 ? ` · 重复 ${entry.repeatCount} 次` : ''
  lines.push(`## ${index + 1}. ${text(entry.timestamp, '未知时间')} · ${text(entry.stageLabel, '未知阶段')}${repeat}`)
  lines.push('')
  lines.push(`- 错误代码：${text(entry.code, 'PRICE_CHECK_FAILED')}`)
  lines.push(`- 错误信息：${text(entry.message, '查价失败')}`)
  if (entry.failureCode) lines.push(`- 失败码：${entry.failureCode}`)
  if (entry.configurationIssueId) lines.push(`- 配置项：${entry.configurationIssueId}`)
  lines.push(`- 联赛：${text(entry.league, '未设置')}`)
  lines.push(`- 来源：${sourceLabel(entry.source)}`)
  const rules = normalizeAnalysisRulesInfo(entry.rules) || normalizeAnalysisRulesInfo(fallbackRules)
  if (rules) {
    lines.push(`- 分析规则：${formatAnalysisRulesSummary(rules)}`)
  }
  if (entry.catalog?.gameVersion || entry.catalog?.provider) {
    lines.push(`- 交易目录：${text(entry.catalog.provider, '未知')} · ${text(entry.catalog.gameVersion, '未知版本')}${entry.catalog.degraded ? '（内置降级）' : ''}${entry.catalog.stale ? '（可能过期）' : ''}`)
  }
  const headline = itemHeadline(entry)
  if (headline) lines.push(`- 物品：${headline}`)
  if (Array.isArray(entry.details?.queriedStatIds) && entry.details.queriedStatIds.length) {
    lines.push(`- 请求词缀 ID：${entry.details.queriedStatIds.join(', ')}`)
  }
  lines.push('')

  if (entry.options && Object.keys(entry.options).length) {
    lines.push('### 查询选项')
    lines.push('')
    lines.push('```json')
    lines.push(jsonBlock(entry.options))
    lines.push('```')
    lines.push('')
  }

  lines.push('### 物品完整文本')
  lines.push('')
  lines.push('~~~text')
  lines.push(entry.itemText || '（本次错误没有可用的物品原始文本）')
  lines.push('~~~')
  lines.push('')

  if (entry.item) {
    lines.push('### 解析后的物品')
    lines.push('')
    lines.push('```json')
    lines.push(jsonBlock(entry.item))
    lines.push('```')
    lines.push('')
  }

  if (entry.model) {
    lines.push('### 查价模型')
    lines.push('')
    lines.push('```json')
    lines.push(jsonBlock(entry.model))
    lines.push('```')
    lines.push('')
  }

  if (entry.query) {
    lines.push('### 官方查询')
    lines.push('')
    lines.push('```json')
    lines.push(jsonBlock(entry.query))
    lines.push('```')
    lines.push('')
  }

  if (entry.details && Object.keys(entry.details).length) {
    lines.push('### 错误详情')
    lines.push('')
    lines.push('```json')
    lines.push(jsonBlock(entry.details))
    lines.push('```')
    lines.push('')
  }

  if (entry.stack) {
    lines.push('### 调用栈')
    lines.push('')
    lines.push('~~~text')
    lines.push(entry.stack)
    lines.push('~~~')
    lines.push('')
  }

  return lines.join('\n')
}

export function selectPriceCheckErrorEntries(entries = [], selectedIds = null) {
  const list = Array.isArray(entries) ? entries : []
  if (selectedIds == null) return list
  const idSet = new Set(Array.from(selectedIds, id => String(id || '')).filter(Boolean))
  if (!idSet.size) return []
  return list.filter(entry => idSet.has(String(entry?.id || '')))
}

export function formatPriceCheckErrorLog(snapshot = {}, { selectedIds = null } = {}) {
  const entries = selectPriceCheckErrorEntries(snapshot.entries, selectedIds)
  const snapshotRules = normalizeAnalysisRulesInfo(snapshot.rules)
  const lines = [
    '# 流放助手 · 查价错误记录',
    '',
    '请根据以下报错、物品完整文本、解析结果和查价模型定位问题，并给出修复方案。',
    '',
    `- 应用版本：${text(snapshot.appVersion, '未知')}`,
    `- 服务器：${text(snapshot.server, '未知')}`,
    ...(snapshotRules ? [`- 分析规则：${formatAnalysisRulesSummary(snapshotRules)}`] : []),
    `- 记录开始：${text(snapshot.startedAt, '未知')}`,
    `- 导出时间：${new Date().toISOString()}`,
    `- 错误数量：${entries.length}`
  ]
  if (!entries.length) {
    lines.push('', '本次启动后还没有查价报错。')
    return lines.join('\n')
  }
  lines.push('', '---', '')
  lines.push(entries.map((entry, index) => formatPriceCheckErrorEntry(entry, index, snapshotRules)).join('\n---\n\n'))
  return lines.join('\n')
}

export function buildPriceCheckFeedbackDraft(entry = {}, fallbackRules = null, context = {}) {
  const safeEntry = entry && typeof entry === 'object' ? entry : {}
  const safeContext = context && typeof context === 'object' ? context : {}
  const rules = normalizeAnalysisRulesInfo(safeEntry.rules) || normalizeAnalysisRulesInfo(fallbackRules)

  const rawSubject = text(
    safeEntry.itemName || safeEntry.itemBaseType || safeEntry.code || safeEntry.stageLabel,
    '未知物品'
  ).replace(/\s+/g, ' ').trim() || '未知物品'
  const title = truncateWithEllipsis(`${FEEDBACK_TITLE_PREFIX}${rawSubject}`, FEEDBACK_TITLE_MAX_LENGTH)

  const rulesLine = `规则版本：${formatAnalysisRulesSummary(rules)}`
  const appVersion = text(safeContext.appVersion || safeEntry.appVersion, '未知')
  const server = text(safeContext.server || safeEntry.server, '未知')
  const league = text(safeEntry.league, '未设置')
  const envLine = `运行环境：客户端 ${appVersion} · ${server} · 联赛 ${league}`
  const stageText = text(safeEntry.stageLabel || safeEntry.stage, '未知阶段')
  const codeText = text(safeEntry.code, 'PRICE_CHECK_FAILED')
  const failurePart = safeEntry.failureCode && safeEntry.failureCode !== codeText ? `（失败码 ${safeEntry.failureCode}）` : ''
  const stageLine = `报错阶段：${stageText} · 错误码 ${codeText}${failurePart}`
  const rawMessage = text(safeEntry.message, '查价失败').replace(/\r\n?/g, '\n').trim() || '查价失败'
  const headline = itemHeadline(safeEntry)
  const rawItemText = text(safeEntry.itemText).replace(/\r\n?/g, '\n').trim()

  const itemHeader = '--- 物品原始文本 ---'
  const itemBody = rawItemText || '（本次错误没有可用的物品原始文本）'
  const itemSection = `${itemHeader}\n${itemBody}`

  const queriedStatIds = Array.isArray(safeEntry.details?.queriedStatIds)
    ? safeEntry.details.queriedStatIds.filter(Boolean).slice(0, 16)
    : []
  const fgDiag = extractForegroundDiagnosticFields(safeEntry.details)
  const fgParts = [
    fgDiag.foregroundStage ? `阶段 ${fgDiag.foregroundStage}` : '',
    fgDiag.foregroundBranch ? `分支 ${fgDiag.foregroundBranch}` : '',
    fgDiag.foregroundWindowKind ? `窗口类别 ${fgDiag.foregroundWindowKind}` : '',
    fgDiag.copyChannel ? `通道 ${fgDiag.copyChannel}` : ''
  ].filter(Boolean)
  const fullHeaderLines = [
    rulesLine,
    envLine,
    stageLine,
    `错误信息：${truncateWithEllipsis(rawMessage, 300)}`,
    ...(fgParts.length ? [`前台诊断：${fgParts.join(' · ')}`] : []),
    ...(headline ? [`物品信息：${headline}`] : []),
    ...(queriedStatIds.length ? [`请求词缀 ID：${queriedStatIds.join(', ')}`] : [])
  ]
  const fullCandidate = `${fullHeaderLines.join('\n')}\n\n${itemSection}`

  let description = ''
  let truncated = false

  if (fullCandidate.length <= FEEDBACK_DESCRIPTION_MAX_LENGTH) {
    description = fullCandidate
  } else {
    const compactHeaderLines = [
      rulesLine,
      envLine,
      stageLine,
      `错误信息：${truncateWithEllipsis(rawMessage, 100)}`
    ]
    const compactCandidate = `${compactHeaderLines.join('\n')}\n\n${itemSection}`
    if (compactCandidate.length <= FEEDBACK_DESCRIPTION_MAX_LENGTH) {
      description = compactCandidate
    } else {
      const minimalHeader = [rulesLine, envLine, stageLine].join('\n')
      const prefix = `${minimalHeader}\n\n${itemHeader}\n`
      const suffix = '\n…（物品原始文本超出 2000 字上限已截断，可在上方一键复制完整原始文本）'
      const remaining = FEEDBACK_DESCRIPTION_MAX_LENGTH - prefix.length - suffix.length
      if (remaining > 0) {
        description = `${prefix}${sliceToFit(itemBody, remaining)}${suffix}`
      } else {
        description = truncateWithEllipsis(prefix, FEEDBACK_DESCRIPTION_MAX_LENGTH)
      }
      truncated = true
    }
  }

  return {
    category: 'bug',
    title,
    description,
    truncated,
    itemTextAttachment: rawItemText
      ? {
          fileName: buildItemTextFileName(safeEntry),
          content: rawItemText
        }
      : null,
    sourceEntryId: text(safeEntry.id),
    rules
  }
}

export function buildPriceCheckErrorContext(entry = {}, fallbackRules = null, context = {}) {
  const safeEntry = entry && typeof entry === 'object' ? entry : {}
  const safeContext = context && typeof context === 'object' ? context : {}
  const rules = normalizeAnalysisRulesInfo(safeEntry.rules) || normalizeAnalysisRulesInfo(fallbackRules)
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    appVersion: text(safeContext.appVersion || safeEntry.appVersion, 'unknown'),
    server: text(safeContext.server || safeEntry.server, 'unknown'),
    entry: {
      id: text(safeEntry.id),
      timestamp: text(safeEntry.timestamp),
      stage: text(safeEntry.stage),
      stageLabel: text(safeEntry.stageLabel),
      code: text(safeEntry.code, 'PRICE_CHECK_FAILED'),
      failureCode: text(safeEntry.failureCode),
      configurationIssueId: text(safeEntry.configurationIssueId),
      message: text(safeEntry.message, '查价失败'),
      league: text(safeEntry.league),
      source: text(safeEntry.source),
      repeatCount: Number(safeEntry.repeatCount) > 0 ? Number(safeEntry.repeatCount) : 1,
      itemName: text(safeEntry.itemName),
      itemRarity: text(safeEntry.itemRarity),
      itemCategory: text(safeEntry.itemCategory),
      itemBaseType: text(safeEntry.itemBaseType),
      itemText: text(safeEntry.itemText),
      rules,
      catalog: safeEntry.catalog || null,
      options: safeEntry.options || null,
      item: safeEntry.item || null,
      model: safeEntry.model || null,
      query: safeEntry.query || null,
      details: safeEntry.details || null,
      stack: text(safeEntry.stack)
    }
  }
}
