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

function formatCompactLifeZh(val) {
  const n = Number(val) || 0
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`
  return Math.round(n).toLocaleString()
}

/**
 * Format compact survivability status badges for protected permanent/critical minions
 * (and auto-resummon golems). Returns [] when none exist or on legacy online snapshots.
 */
export function formatMinionSurvivalBadges(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return []
  const m = snapshot.metrics || {}
  const rawList = Array.isArray(snapshot.minionSurvivalList) ? snapshot.minionSurvivalList : []
  let entries = rawList.filter(item =>
    item &&
    item.known === true &&
    item.hasMinionInstability !== true &&
    item.tier !== 'exempt' &&
    item.tier !== 'temporary' &&
    item.tier !== 'utility_golem'
  )

  if (
    entries.length === 0 &&
    m.minionSurvivalKnown === true &&
    m.minionSurvivalProtected === true &&
    m.hasMinionInstability !== true
  ) {
    entries = [{
      key: 'main',
      skillName: snapshot.summary?.mainSkillName || '',
      skillNameZh: snapshot.summary?.mainSkillNameZh || snapshot.summary?.mainSkillName || '主力召唤物',
      isMain: true,
      tier: m.minionSurvivalTier || 'permanent',
      protected: true,
      known: true,
      life: Number(m.minionLife) || 0,
      energyShield: Number(m.minionEnergyShield) || 0,
      ehp: Number(m.minionEhp) || 0,
      physMaxHit: Number(m.minionPhysMaxHit) || 0,
      eleMaxHit: Number(m.minionEleMaxHit) || 0,
      fireRes: Number(m.minionFireRes) || 0,
      fireResMax: Number(m.minionFireResMax) || 75,
      coldRes: Number(m.minionColdRes) || 0,
      coldResMax: Number(m.minionColdResMax) || 75,
      lightningRes: Number(m.minionLightningRes) || 0,
      lightningResMax: Number(m.minionLightningResMax) || 75,
      chaosRes: Number(m.minionChaosRes) || 0,
      chaosResMax: Number(m.minionChaosResMax) || 75,
      lifeRegen: Number(m.minionLifeRegen) || 0,
      esRegen: Number(m.minionEsRegen) || 0,
      armour: Number(m.minionArmour) || 0,
      blockChance: Number(m.minionBlockChance) || 0,
      spellBlockChance: Number(m.minionSpellBlockChance) || 0
    }]
  }

  return entries.map((item, idx) => {
    const name = String(item.skillNameZh || item.skillName || '召唤物')
    const fRes = Math.round(Number(item.fireRes) || 0)
    const fMax = Math.round(Number(item.fireResMax) || 75)
    const cRes = Math.round(Number(item.coldRes) || 0)
    const cMax = Math.round(Number(item.coldResMax) || 75)
    const lRes = Math.round(Number(item.lightningRes) || 0)
    const lMax = Math.round(Number(item.lightningResMax) || 75)
    const chRes = Math.round(Number(item.chaosRes) || 0)
    const life = Math.round(Number(item.life) || 0)
    const es = Math.round(Number(item.energyShield) || 0)
    const ehp = Math.round(Number(item.ehp) || 0)
    const physHit = Math.round(Number(item.physMaxHit) || 0)
    const eleHit = Math.round(Number(item.eleMaxHit) || 0)
    const regen = Math.round((Number(item.lifeRegen) || 0) + (Number(item.esRegen) || 0))
    const armour = Math.round(Number(item.armour) || 0)
    const atkBlk = Math.round(Number(item.blockChance) || 0)
    const splBlk = Math.round(Number(item.spellBlockChance) || 0)

    const minEle = Math.min(fRes, cRes, lRes)
    const minEleCap = Math.min(fMax, cMax, lMax)
    const eleUncapped = fRes < fMax - 0.5 || cRes < cMax - 0.5 || lRes < lMax - 0.5
    const pool = life + es
    const isAutoResummon = item.tier === 'auto_resummon'

    let statusTone = 'good'
    let statusLabel = '抗满稳健'
    if (isAutoResummon) {
      statusTone = 'info'
      statusLabel = '元素免疫 · 自动重召'
    } else if (eleUncapped || chRes < 0) {
      statusTone = 'danger'
      statusLabel = eleUncapped ? `元素抗 ${minEle}/${minEleCap}%` : `混抗 ${chRes}%`
    } else if ((item.tier === 'critical' && chRes < 20) || pool < 12000 || (physHit > 0 && physHit < 15000)) {
      statusTone = 'warn'
      statusLabel = pool < 12000 ? `血量偏低` : (chRes < 20 ? `混抗 ${chRes}%` : `承伤偏脆`)
    }

    const roleLabel = item.isMain ? '主力' : (isAutoResummon ? '元素免疫 · 自动重召' : '副召唤')
    const shortRes = isAutoResummon
      ? `元素免疫 / 混 ${chRes}%`
      : (eleUncapped ? `抗 ${minEle}/${minEleCap}%` : `全抗 ${minEle}% / 混 ${chRes}%`)
    const shortText = `${name} · 血 ${formatCompactLifeZh(pool)} · ${shortRes}`

    const tooltipLines = [
      `${name}（${roleLabel}${item.minionNameZh || item.minionName ? ` · ${item.minionNameZh || item.minionName}` : ''}）`,
      `生命 ${life.toLocaleString()}${es > 0 ? ` / 护盾 ${es.toLocaleString()}` : ''}${ehp > 0 ? ` · EHP ${formatCompactLifeZh(ehp)}` : ''}`,
      isAutoResummon
        ? `抗性：元素伤害免疫（原始霸主） · 混 ${chRes}%`
        : `抗性：火 ${fRes}/${fMax}% · 冰 ${cRes}/${cMax}% · 闪 ${lRes}/${lMax}% · 混 ${chRes}%`,
      `一击线：物理 ${physHit.toLocaleString()}${eleHit > 0 ? ` / 元素 ${eleHit.toLocaleString()}` : ''}`
    ]
    const extraParts = []
    if (regen > 0) extraParts.push(`秒回 ${regen.toLocaleString()}/s`)
    if (armour > 0) extraParts.push(`护甲 ${armour.toLocaleString()}`)
    if (atkBlk > 0 || splBlk > 0) extraParts.push(`格挡 ${atkBlk}%/${splBlk}%`)
    if (extraParts.length) tooltipLines.push(extraParts.join(' · '))
    if (isAutoResummon) {
      tooltipLines.push('已启用「原始霸主（Liege of the Primordial）」：免疫元素伤害且死亡 4 秒自动重召，免除红线拦截')
    } else {
      tooltipLines.push('已开启防暴毙自动守护（推荐与换装自动拦截掉抗/血量骤降方案）')
    }

    return {
      key: item.key || `${item.skillName || 'minion'}:${idx}`,
      name,
      roleLabel,
      statusTone,
      statusLabel,
      shortText,
      tooltip: tooltipLines.join('\n')
    }
  })
}

/**
 * Format a compact minion survivability delta badge for recommendation/trade cards.
 * Returns null when the card has no meaningful minion survivability change.
 */
export function formatMinionDeltaBadge(cardOrDelta) {
  const delta = cardOrDelta && typeof cardOrDelta === 'object'
    ? ('delta' in cardOrDelta ? cardOrDelta.delta : cardOrDelta)
    : null
  if (!delta || typeof delta !== 'object') return null

  const mainActive = delta.minionSurvivalActive === true
  const effPct = toFiniteNumber(delta.minionEffectiveSurvPct)
  const lifePct = toFiniteNumber(delta.minionLifePct) ?? 0
  const ehpPct = toFiniteNumber(delta.minionEhpPct) ?? 0
  const physPct = toFiniteNumber(delta.minionPhysMaxHitPct) ?? 0
  const fDiff = toFiniteNumber(delta.minionFireResDiff) ?? 0
  const cDiff = toFiniteNumber(delta.minionColdResDiff) ?? 0
  const lDiff = toFiniteNumber(delta.minionLightningResDiff) ?? 0
  const chDiff = toFiniteNumber(delta.minionChaosResDiff) ?? 0
  const minEleDiff = Math.min(fDiff, cDiff, lDiff)
  const maxEleDiff = Math.max(fDiff, cDiff, lDiff)

  const auxImpacts = Array.isArray(delta.auxMinionImpacts) ? delta.auxMinionImpacts : []
  const auxWorstLife = toFiniteNumber(delta.auxMinionWorstLifePct) ?? 0
  const auxWorstEhp = toFiniteNumber(delta.auxMinionWorstEhpPct) ?? 0
  const auxResDropped = delta.auxMinionResDropped === true

  const hasMainChange = mainActive && (
    (effPct !== null && Math.abs(effPct) >= 1.5) ||
    Math.abs(lifePct) >= 1.5 ||
    Math.abs(minEleDiff) >= 3 ||
    Math.abs(maxEleDiff) >= 3 ||
    Math.abs(chDiff) >= 5
  )
  const hasAuxChange = auxImpacts.length > 0 && (
    auxResDropped ||
    Math.abs(auxWorstLife) >= 3 ||
    Math.abs(auxWorstEhp) >= 5
  )

  if (!hasMainChange && !hasAuxChange) return null

  const primaryPct = effPct !== null ? effPct : lifePct
  let text = ''
  let tone = 'neu'
  if (hasMainChange) {
    if (minEleDiff <= -3) {
      text = `召唤抗性 ${minEleDiff}%`
      tone = 'down'
    } else if (Math.abs(primaryPct) >= 1.0) {
      const sign = primaryPct > 0 ? '+' : ''
      text = `召唤生存 ${sign}${primaryPct.toFixed(1)}%`
      tone = primaryPct >= 1.5 ? 'up' : (primaryPct <= -6 ? 'down' : 'warn')
    } else if (maxEleDiff >= 3) {
      text = `召唤抗性 +${maxEleDiff}%`
      tone = 'up'
    } else if (chDiff >= 5) {
      text = `召唤混抗 +${chDiff}%`
      tone = 'up'
    } else {
      text = `召唤混抗 ${chDiff}%`
      tone = 'warn'
    }
  } else if (auxResDropped) {
    text = '副召唤抗性↓'
    tone = 'down'
  } else {
    const sign = auxWorstLife > 0 ? '+' : ''
    text = `副召唤 ${sign}${auxWorstLife.toFixed(1)}%`
    tone = auxWorstLife <= -8 ? 'down' : (auxWorstLife < 0 ? 'warn' : 'up')
  }

  const tooltipLines = []
  if (hasMainChange) {
    const parts = []
    if (Math.abs(lifePct) >= 0.1) parts.push(`生命 ${lifePct > 0 ? '+' : ''}${lifePct.toFixed(1)}%`)
    if (Math.abs(ehpPct) >= 0.1) parts.push(`EHP ${ehpPct > 0 ? '+' : ''}${ehpPct.toFixed(1)}%`)
    if (Math.abs(physPct) >= 0.1) parts.push(`物理一击线 ${physPct > 0 ? '+' : ''}${physPct.toFixed(1)}%`)
    if (parts.length) tooltipLines.push(`主力召唤物：${parts.join(' · ')}`)
    const resParts = []
    if (fDiff !== 0) resParts.push(`火 ${fDiff > 0 ? '+' : ''}${fDiff}%`)
    if (cDiff !== 0) resParts.push(`冰 ${cDiff > 0 ? '+' : ''}${cDiff}%`)
    if (lDiff !== 0) resParts.push(`闪 ${lDiff > 0 ? '+' : ''}${lDiff}%`)
    if (chDiff !== 0) resParts.push(`混 ${chDiff > 0 ? '+' : ''}${chDiff}%`)
    if (resParts.length) tooltipLines.push(`召唤物抗性变化：${resParts.join(' / ')}`)
  }
  if (hasAuxChange) {
    for (const aux of auxImpacts.slice(0, 3)) {
      const nm = aux.skillNameZh || aux.skillName || '副召唤'
      const lp = toFiniteNumber(aux.lifePct) ?? 0
      const ep = toFiniteNumber(aux.ehpPct) ?? 0
      const rNote = aux.eleUncap ? ' · 元素抗跌破上限' : ''
      tooltipLines.push(`副召唤「${nm}」：生命 ${lp > 0 ? '+' : ''}${lp.toFixed(1)}% · EHP ${ep > 0 ? '+' : ''}${ep.toFixed(1)}%${rNote}`)
    }
  }

  return {
    text,
    tone,
    tooltip: tooltipLines.join('\n')
  }
}

/**
 * Format multi-totem DPS breakdown subtext & tooltip.
 * Distinguishes pure linear totem stacking (e.g. Storm Burst Totem: single x N = total)
 * from mixed hit + non-stackable DoT totems (e.g. Fireball Totem: Hit x N + Ignite x 1)
 * so the UI never shows misleading "single x N" arithmetic when total != single x N.
 */
export function formatTotemDpsBreakdown(metrics = {}, formatCompact = null) {
  const m = metrics && typeof metrics === 'object' ? metrics : {}
  const rawCount = Number(m.totemCount || 1)
  const count = Number.isFinite(rawCount) && rawCount > 1 ? Math.round(rawCount) : 1
  const totalDps = Number(m.primaryDps) || 0
  const isTotemScaled = m.activeDpsField === 'TotemDPS' && count > 1 && totalDps > 0
  if (!isTotemScaled) {
    return {
      isTotemScaled: false,
      isLinear: false,
      count: 1,
      singleDps: totalDps,
      totalDps,
      shortText: '',
      tooltip: '',
      scopePrefix: ''
    }
  }
  const explicitSingle = Number(m.totemDps)
  const singleDps = Number.isFinite(explicitSingle) && explicitSingle > 0 ? explicitSingle : (totalDps / count)
  const fmt = typeof formatCompact === 'function'
    ? formatCompact
    : (v => {
        const n = Number(v) || 0
        if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`
        if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`
        return Math.round(n).toLocaleString()
      })
  const hasAuthoritativeFlag =
    typeof m.totemHasNonStackingDot === 'boolean' ||
    typeof m.totemScalingIsLinear === 'boolean'
  let isLinear = false
  if (hasAuthoritativeFlag) {
    isLinear = m.totemHasNonStackingDot !== true && m.totemScalingIsLinear !== false
  } else {
    const expectedLinear = singleDps * count
    isLinear = totalDps > 0 && Math.abs(totalDps - expectedLinear) / totalDps <= 0.001
  }
  if (isLinear) {
    return {
      isTotemScaled: true,
      isLinear: true,
      count,
      singleDps,
      totalDps,
      shortText: `单图腾 ${fmt(singleDps)} × ${count} 图腾`,
      tooltip: `单图腾 DPS：${Math.round(singleDps).toLocaleString()} × ${count} 图腾 = 总 DPS ${Math.round(totalDps).toLocaleString()}`,
      scopePrefix: `单图腾 ${fmt(singleDps)} × ${count} 图腾（按图腾上限自动汇总，与天赋/换装试算同口径）。`
    }
  }
  return {
    isTotemScaled: true,
    isLinear: false,
    count,
    singleDps,
    totalDps,
    shortText: `${count} 图腾总计（单图腾 ${fmt(singleDps)}，不可叠加持续伤计 1 倍）`,
    tooltip: `${count} 图腾总 DPS：${Math.round(totalDps).toLocaleString()}（单图腾 ${Math.round(singleDps).toLocaleString()}；击中/可叠加伤害按 ${count} 图腾汇总，点燃/流血等不可叠加持续伤计 1 倍）`,
    scopePrefix: `${count} 图腾总计（单图腾 ${fmt(singleDps)}，击中/可叠加伤害按 ${count} 图腾汇总，不可叠加持续伤计 1 倍，与天赋/换装试算同口径）。`
  }
}
