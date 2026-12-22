/**
 * Pure display formatter for read-only PoB swapHealthImpact & healthModel (v2.4).
 *
 * Strictly display-only:
 * - Never renders a numeric health delta when comparable !== true or healthDelta == null.
 * - Always preserves rawBeforeScore / rawAfterScore context in tooltips and surfaces
 *   newBlockers, unverifiedBeforeBlockers, repairedIssues, and tradeoffs symmetrically.
 * - Gracefully returns null for legacy cached cards/reports without swapHealthImpact / healthModel.
 */

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function summarizeIssueList(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter(item => item && (item.label || item.title || item.code))
    .map(item => ({
      code: String(item.code || ''),
      title: String(item.label || item.title || item.code || ''),
      detail: String(item.detail || item.reason || ''),
      severity: String(item.severity || 'critical')
    }))
}

function summarizeTradeoffs(list) {
  if (!Array.isArray(list)) return []
  return list
    .map(item => {
      if (typeof item === 'string') return item.trim()
      if (item && typeof item === 'object') return String(item.label || item.title || '').trim()
      return ''
    })
    .filter(Boolean)
}

export function formatSwapHealthDisplay(impactOrCard) {
  if (!impactOrCard || typeof impactOrCard !== 'object') return null
  const impact = 'comparable' in impactOrCard
    ? impactOrCard
    : impactOrCard.swapHealthImpact
  if (!impact || typeof impact !== 'object' || typeof impact.comparable !== 'boolean') {
    return null
  }

  const comparable = impact.comparable === true
  const delta = comparable ? toFiniteNumber(impact.healthDelta) : null
  const beforeScore = comparable ? toFiniteNumber(impact.beforeScore) : null
  const afterScore = comparable ? toFiniteNumber(impact.afterScore) : null
  const rawBeforeScore = toFiniteNumber(impact.rawBeforeScore)
  const rawAfterScore = toFiniteNumber(impact.rawAfterScore)

  const newBlockers = summarizeIssueList(impact.newBlockers)
  const repairedIssues = summarizeIssueList(impact.repairedIssues || impact.resolvedBlockers)
  const unverifiedBeforeBlockers = summarizeIssueList(impact.unverifiedBeforeBlockers)
  const tradeoffs = summarizeTradeoffs(impact.tradeoffs)
  const incomparableReasons = Array.isArray(impact.incomparableReasons)
    ? impact.incomparableReasons.map(r => String(r || '').trim()).filter(Boolean)
    : []

  const hasRisks = newBlockers.length > 0 || unverifiedBeforeBlockers.length > 0 || tradeoffs.length > 0
  const hasSignificantDelta = comparable && delta !== null && Math.abs(delta) >= 0.05

  // Hide badge only when comparable, completely flat, and no blockers/tradeoffs/repairs exist
  if (comparable && !hasSignificantDelta && !hasRisks && repairedIssues.length === 0) {
    return null
  }

  let badgeText = ''
  let badgeTone = 'neu'
  if (comparable && delta !== null) {
    const sign = delta > 0 ? '+' : ''
    badgeText = Math.abs(delta) >= 0.05
      ? `健康 ${sign}${delta.toFixed(1)}`
      : '健康 持平'
    if (newBlockers.length > 0 || delta <= -0.5) badgeTone = 'down'
    else if (delta <= -0.05) badgeTone = 'warn'
    else if (delta >= 0.1 || repairedIssues.length > 0) badgeTone = 'up'
    else badgeTone = 'neu'
  } else {
    // CRITICAL INVARIANT: never show a numeric delta when incomparable
    badgeText = '健康分不可比'
    badgeTone = (newBlockers.length > 0 || unverifiedBeforeBlockers.length > 0) ? 'down' : 'warn'
  }

  const tooltipLines = []
  if (comparable && beforeScore !== null && afterScore !== null && delta !== null) {
    const sign = delta >= 0 ? '+' : ''
    tooltipLines.push(`同口径构筑健康分：${beforeScore.toFixed(1)} → ${afterScore.toFixed(1)}（${sign}${delta.toFixed(1)}，仅展示不影响排序）`)
    const pd = impact.pillarDeltas || {}
    const pillarParts = [
      ['生存', pd.survivability ?? pd.survival],
      ['回复', pd.recovery],
      ['资源', pd.resources ?? pd.resource],
      ['输出', pd.offense]
    ]
      .filter(([, v]) => v !== null && v !== undefined && Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.1)
      .map(([label, v]) => `${label} ${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(1)}`)
    if (pillarParts.length) {
      tooltipLines.push(`分维变化：${pillarParts.join(' · ')}`)
    }
  } else {
    tooltipLines.push('换装前后关键字段或评估口径不一致，拒绝直接作差（不展示虚假分差）')
    if (incomparableReasons.length) {
      tooltipLines.push(`原因：${incomparableReasons.join('；')}`)
    }
    if (rawBeforeScore !== null && rawAfterScore !== null) {
      tooltipLines.push(`原始独立评估参考：换前 ${rawBeforeScore.toFixed(1)} / 换后 ${rawAfterScore.toFixed(1)}（不可直接相减）`)
    }
  }

  if (newBlockers.length) {
    tooltipLines.push(`新增阻断风险：${newBlockers.map(b => b.title).join('、')}`)
  }
  if (unverifiedBeforeBlockers.length) {
    tooltipLines.push(`换前存在但换后缺字段未核实：${unverifiedBeforeBlockers.map(b => b.title).join('、')}`)
  }
  if (repairedIssues.length) {
    tooltipLines.push(`修复原有问题：${repairedIssues.map(b => b.title).join('、')}`)
  }
  if (tradeoffs.length) {
    tooltipLines.push(`潜在代价：${tradeoffs.join('；')}`)
  }

  const riskLines = []
  if (newBlockers.length) {
    riskLines.push({
      tone: 'danger',
      text: `新增风险：${newBlockers.map(b => b.detail ? `${b.title}（${b.detail}）` : b.title).join('；')}`
    })
  }
  if (unverifiedBeforeBlockers.length) {
    riskLines.push({
      tone: 'warn',
      text: `未核实原有风险（换后字段缺失）：${unverifiedBeforeBlockers.map(b => b.title).join('、')}`
    })
  }
  if (repairedIssues.length) {
    const cleanRepairs = repairedIssues.map(b => b.title.replace(/^修复[：:]\s*/, ''))
    riskLines.push({
      tone: 'ok',
      text: `修复问题：${cleanRepairs.join('、')}`
    })
  }
  if (tradeoffs.length) {
    riskLines.push({
      tone: 'warn',
      text: `换装代价：${tradeoffs.join('；')}`
    })
  }

  return {
    comparable,
    badgeText,
    badgeTone,
    delta,
    beforeScore,
    afterScore,
    rawBeforeScore,
    rawAfterScore,
    tooltip: tooltipLines.join('\n'),
    newBlockers,
    repairedIssues,
    unverifiedBeforeBlockers,
    tradeoffs,
    incomparableReasons,
    riskLines,
    hasRisks
  }
}

function normalizeWeightPct(rawWeight, fallback) {
  const n = toFiniteNumber(rawWeight)
  if (n === null) return fallback
  return n <= 1 ? Math.round(n * 100) : Math.round(n)
}

export function formatHealthPillarSummary(healthModel) {
  if (!healthModel || typeof healthModel !== 'object' || !healthModel.pillars) return null
  const p = healthModel.pillars
  const entries = [
    { key: 'survivability', label: '生存', node: p.survivability || p.survival, fallbackWeight: 42 },
    { key: 'recovery', label: '回复', node: p.recovery, fallbackWeight: 16 },
    { key: 'resources', label: '资源', node: p.resources || p.resource, fallbackWeight: 17 },
    { key: 'offense', label: '输出', node: p.offense, fallbackWeight: 25 }
  ].map(({ key, label, node, fallbackWeight }) => {
    const score = toFiniteNumber(node?.score100 ?? node?.score)
    const weightPct = normalizeWeightPct(node?.weight, fallbackWeight)
    return {
      key,
      label,
      score: score ?? 0,
      weightPct,
      scoreText: score !== null ? score.toFixed(1) : '—',
      tone: score === null ? 'neu' : (score < 55 ? 'danger' : (score < 78 ? 'warn' : 'good'))
    }
  })

  const stageFallbackLabels = {
    early: '开荒/过渡期',
    yellow_red: '黄红图攻坚',
    endgame: 'T16 终局刷图',
    pinnacle: '终局首领 (Pinnacle)'
  }

  const conditionalLabels = Array.isArray(healthModel.conditionalFlags)
    ? healthModel.conditionalFlags.map(f => String(f?.title || f?.label || '').trim()).filter(Boolean)
    : []

  return {
    modelVersion: String(healthModel.modelVersion || '2.4.0'),
    grade: String(healthModel.grade || ''),
    stage: String(healthModel.stage || ''),
    stageLabelZh: String(healthModel.stageLabelZh || stageFallbackLabels[healthModel.stage] || healthModel.stage || ''),
    dataCoveragePct: toFiniteNumber(healthModel.dataCoveragePct),
    rawPillarScore: toFiniteNumber(healthModel.rawPillarScore),
    blockerCount: Array.isArray(healthModel.blockers) ? healthModel.blockers.length : 0,
    blockerCap: toFiniteNumber(healthModel.viabilityCap),
    pillars: entries,
    blockers: Array.isArray(healthModel.blockers) ? healthModel.blockers : [],
    defects: Array.isArray(healthModel.defects) ? healthModel.defects : [],
    opportunities: Array.isArray(healthModel.opportunities) ? healthModel.opportunities : [],
    exemptions: Array.isArray(healthModel.exemptions) ? healthModel.exemptions : [],
    unknowns: Array.isArray(healthModel.unknowns) ? healthModel.unknowns : [],
    conditionalLabels
  }
}

/**
 * Align the top-bar header badge & tone with healthModel v2.4 blockers/defects
 * whenever healthModel is present, preventing contradictions like
 * "构筑健康 · 0 红线" alongside "存在致命阻断".
 */
export function resolveDiagnosticsHeaderVerdict(diagnostics = null, healthSummary = null) {
  const diag = diagnostics || { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] }
  const score = Number(diag.healthScore ?? 100)
  const hasHealthModel = Boolean(healthSummary)
  const findings = Array.isArray(diag.findings) ? diag.findings : []
  const legacyCriticalFindings = findings.filter(f => f?.severity === 'critical')
  const legacyWarningCount = findings.length
    ? findings.filter(f => f?.severity === 'warning').length
    : Number(diag.warningCount || 0)
  const legacyCriticalCount = findings.length
    ? legacyCriticalFindings.length
    : Number(diag.criticalCount || 0)

  const criticalCount = hasHealthModel
    ? (Array.isArray(healthSummary.blockers) ? healthSummary.blockers.length : 0)
    : legacyCriticalCount
  const warningCount = hasHealthModel
    ? (Array.isArray(healthSummary.defects) ? healthSummary.defects.length : 0)
    : legacyWarningCount

  const criticalTitles = hasHealthModel
    ? (healthSummary.blockers || []).map(b => String(b?.title || b?.label || b?.code || '').trim()).filter(Boolean)
    : legacyCriticalFindings.map(f => String(f?.title || '').trim()).filter(Boolean)

  let tone = 'good'
  if (criticalCount > 0 || score < 60) tone = 'danger'
  else if (warningCount > 0 || score < 85) tone = 'warn'

  let verdictTag = ''
  if (criticalCount > 0) {
    verdictTag = hasHealthModel
      ? `存在 ${criticalCount} 项关键阻断`
      : `存在 ${criticalCount} 项严重红线`
  } else if (warningCount > 0) {
    verdictTag = hasHealthModel
      ? `0 阻断 · ${warningCount} 项待优化`
      : `0 红线 · ${warningCount} 项待优化`
  } else if (hasHealthModel && score < 74) {
    verdictTag = '0 阻断 · 存在明显风险'
  } else {
    verdictTag = hasHealthModel ? '构筑健康 · 0 阻断' : '构筑健康 · 0 红线'
  }

  return {
    criticalCount,
    warningCount,
    criticalTitles,
    tone,
    verdictTag
  }
}
