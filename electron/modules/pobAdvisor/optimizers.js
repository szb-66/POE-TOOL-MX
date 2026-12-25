import { getRemainingLevelUpPoints, isAwakenedGemName } from '../../../shared/pobAdvisor.js'
import { attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { CostEstimator, formatOilRecipeZh } from './costEstimator.js'
import { attachReadOnlySwapHealthImpact } from './healthModel.js'
import { analyzeResistanceProfile } from './resistanceMechanics.js'
import { pobLocalizer } from './localizer.js'
import { runSelfCraftProbe } from './selfCraftAdvisor.js'
import { enrichSlotWeightsWithCurrentMods } from './slotMods.js'
import { enrichWatchersEyeReport } from './watchersEye.js'

const OIL_COST_TIER_LABELS = {
  low: '低成本圣油',
  mid: '中等成本圣油',
  high: '高成本（含金/银油）'
}

function formatRecipe(recipe) {
  return formatOilRecipeZh(recipe)
}

function buildItemId(prefix, parts) {
  return `${prefix}:${parts.map(p => String(p ?? '').replace(/[^a-zA-Z0-9_-]/g, '_')).join(':')}`
}

function localizedGemTitle(item) {
  const fromZh = pobLocalizer.skill(item.fromGem)
  const toZh = pobLocalizer.skill(item.toGem)
  const isMain = item.isMainGroup !== false
  const groupTag = !isMain && item.groupLabel ? `[${pobLocalizer.skill(item.groupLabel)}] ` : ''
  if (item.kind === 'quality20') return `${groupTag}${fromZh} 品质升至 20%`
  if (item.kind === 'levelMax') return `${groupTag}${fromZh} 升至 ${item.toLevel}/20`
  if (item.kind === 'level21') return `${groupTag}${fromZh} 升至 ${item.toLevel || 21}/20`
  if (item.kind === 'quality23') return `${groupTag}${fromZh} 升至 ${item.toLevel}/23`
  if (item.kind === 'replaceSupport') return `辅助替换：${fromZh} → ${toZh} (${item.toLevel || 20}/${item.toQuality ?? 20})`
  return `${groupTag}${toZh} (${item.toLevel}/${item.toQuality})`
}

function localizeTreeMap(rawTreeMap) {
  if (!rawTreeMap || !Array.isArray(rawTreeMap.nodes) || !rawTreeMap.nodes.length) return null
  return {
    bounds: rawTreeMap.bounds || null,
    classStarts: (rawTreeMap.classStarts || []).map(cls => ({
      id: cls.id,
      nameEn: cls.name || '',
      nameZh: pobLocalizer.className(cls.name) || cls.name || '',
      x: cls.x,
      y: cls.y,
      isActive: Boolean(cls.isActive)
    })),
    nodes: rawTreeMap.nodes.map(node => ({
      id: node.id,
      x: node.x,
      y: node.y,
      nameEn: node.name || '',
      nameZh: node.type === 'ClassStart'
        ? (pobLocalizer.className(node.name) || node.name || '')
        : pobLocalizer.passive(node.name),
      type: node.type || 'Normal',
      alloc: Boolean(node.alloc),
      cluster: Boolean(node.cluster),
      stats: (node.stats || []).map(s => pobLocalizer.modLine(s))
    })),
    edges: (rawTreeMap.edges || []).map(edge => ({
      a: edge.a,
      b: edge.b,
      alloc: Boolean(edge.alloc)
    }))
  }
}

function sortByPassedAndEffectiveScore(a, b) {
  if (Boolean(b.passed) !== Boolean(a.passed)) return Number(b.passed) - Number(a.passed)
  const ea = a.effectiveScore ?? a.score ?? 0
  const eb = b.effectiveScore ?? b.score ?? 0
  if (eb !== ea) return eb - ea
  return (b.score ?? 0) - (a.score ?? 0)
}

export function processGemsStage(gemsRaw, preferences = {}, { guardOptions = {}, estimator = new CostEstimator(), league = '', snapshot = null } = {}) {
  const effectiveGuardOptions = snapshot && !guardOptions.snapshot ? { ...guardOptions, snapshot } : guardOptions
  const gemCards = []
  const swapHealthOpts = { scenario: preferences?.scenario || 'pinnacle' }
  for (const item of [...(gemsRaw?.upgrades || []), ...(gemsRaw?.replacements || [])]) {
    if (item.kind === 'awakened' || isAwakenedGemName(item.toGem) || isAwakenedGemName(item.fromGem)) {
      continue
    }
    const check = evaluateConstraints({
      before: item.before,
      after: item.after,
      delta: item.delta,
      options: effectiveGuardOptions,
      preferences
    })
    const minionSurvBoost = item.delta?.minionSurvivalActive === true && (Number(item.delta?.minionLifePct) > 1.0 || Number(item.delta?.minionEhpPct) > 1.0)
    if (check.score <= 0.2 && check.passed && !minionSurvBoost) continue
    const fromZh = pobLocalizer.skill(item.fromGem)
    const toZh = pobLocalizer.skill(item.toGem)
    const isMainGroup = item.isMainGroup !== false
    const groupLabelZh = item.groupLabel ? pobLocalizer.skill(item.groupLabel) : ''
    const subtitleParts = []
    if (!isMainGroup && groupLabelZh) {
      subtitleParts.push(`技能组：${groupLabelZh}`)
    }
    if (item.kind === 'replaceSupport') {
      subtitleParts.push(`替换原辅助「${fromZh}」`)
    } else {
      subtitleParts.push(`${fromZh} (${item.fromLevel}/${item.fromQuality}) → ${toZh} (${item.toLevel}/${item.toQuality})`)
    }
    const gemCost = estimator.estimateGemUpgradeCost(item, { league })
    gemCards.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: buildItemId('gem', [item.kind, item.groupIndex, item.gemIndex, item.toGem, item.toLevel, item.toQuality]),
      category: 'gem',
      subType: item.kind,
      groupIndex: item.groupIndex,
      groupLabel: groupLabelZh,
      isMainGroup,
      title: localizedGemTitle(item),
      subtitle: subtitleParts.join(' · '),
      costEstimate: gemCost,
      costDisplayText: gemCost.displayText,
      delta: item.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: item.patch
    }, null, { totalCostDivine: gemCost.divine }), snapshot, item.before, item.after, item.delta, swapHealthOpts))
  }
  gemCards.sort(sortByPassedAndEffectiveScore)
  return gemCards
}

export function processAnointsStage(anointRaw, preferences = {}, { guardOptions = {}, estimator = new CostEstimator(), league = '', snapshot = null } = {}) {
  const effectiveGuardOptions = snapshot && !guardOptions.snapshot ? { ...guardOptions, snapshot } : guardOptions
  const currentAnointZh = anointRaw?.currentAnoint ? pobLocalizer.passive(anointRaw.currentAnoint) : null
  const anointCards = []
  const swapHealthOpts = { scenario: preferences?.scenario || 'pinnacle' }
  for (const item of anointRaw?.candidates || []) {
    const check = evaluateConstraints({
      before: item.before,
      after: item.after,
      delta: item.delta,
      options: effectiveGuardOptions,
      preferences
    })
    const nodeZh = pobLocalizer.passive(item.nodeName)
    const oilCostTier = item.oilCostTier || ''
    const oilCostLabel = OIL_COST_TIER_LABELS[oilCostTier] || ''
    const anointCost = estimator.estimateAnointCost(item.recipe || [], { league })
    const recipeText = anointCost.recipeSummary || (formatRecipe(item.recipe) ? `配方：${formatRecipe(item.recipe)}` : '')
    anointCards.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: buildItemId('anoint', [item.nodeId, item.nodeName]),
      category: 'anoint',
      title: `项链涂油：${nodeZh}`,
      subtitle: [
        currentAnointZh ? `替换当前「${currentAnointZh}」` : '当前未涂油',
        recipeText,
        !anointCost.recipeSummary ? oilCostLabel : ''
      ].filter(Boolean).join(' · '),
      stats: (item.stats || []).map(s => pobLocalizer.modLine(s)),
      recipe: item.recipe || [],
      recipeLabel: formatRecipe(item.recipe),
      recipeSummary: anointCost.recipeSummary || '',
      oilCostTier,
      oilCostLabel,
      costEstimate: anointCost,
      costDisplayText: anointCost.displayText,
      delta: item.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: item.patch
    }, null, { totalCostDivine: anointCost.divine }), snapshot, item.before, item.after, item.delta, swapHealthOpts))
  }
  anointCards.sort(sortByPassedAndEffectiveScore)
  return {
    currentAnoint: currentAnointZh,
    items: anointCards
  }
}

export function processPassivesStage(passiveRaw, snapshot, preferences = {}, { guardOptions = {}, estimator = new CostEstimator(), league = '' } = {}) {
  const effectiveGuardOptions = snapshot && !guardOptions.snapshot ? { ...guardOptions, snapshot } : guardOptions
  const passiveCards = []
  const swapHealthOpts = { scenario: preferences?.scenario || 'pinnacle' }
  const remainingLevelUpPoints = getRemainingLevelUpPoints(snapshot?.summary?.level)

  for (const mSwap of passiveRaw?.masterySwaps || []) {
    const check = evaluateConstraints({
      before: mSwap.before,
      after: mSwap.after,
      delta: mSwap.delta,
      options: effectiveGuardOptions,
      preferences
    })
    const nodeZh = pobLocalizer.passive(mSwap.nodeName)
    const oldStatsZh = (mSwap.oldStats || []).map(s => pobLocalizer.modLine(s))
    const newStatsZh = (mSwap.newStats || []).map(s => pobLocalizer.modLine(s))
    const masteryCost = estimator.estimatePassiveCost({ subType: 'mastery', patch: mSwap.patch }, { league })
    passiveCards.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: buildItemId('passive-mastery', [mSwap.nodeId, mSwap.effectId]),
      category: 'passive',
      subType: 'mastery',
      pointCost: 0,
      nodeId: mSwap.nodeId,
      oldStats: oldStatsZh,
      newStats: newStatsZh,
      title: `专精切换（${nodeZh}）：${newStatsZh[0] || '新专精效果'}`,
      subtitle: oldStatsZh.length
        ? `0 天赋点消耗 · 原效果：${oldStatsZh[0]}`
        : '0 天赋点消耗 · 同轮盘专精切换',
      costEstimate: masteryCost,
      costDisplayText: masteryCost.displayText,
      delta: mSwap.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: mSwap.patch
    }, null, { totalCostDivine: masteryCost.divine }), snapshot, mSwap.before, mSwap.after, mSwap.delta, swapHealthOpts))
  }

  for (const swap of passiveRaw?.swaps || []) {
    const removedSynergy = Array.isArray(swap.tradeoffNodes) && swap.tradeoffNodes.length
      ? swap.tradeoffNodes
      : (swap.tradeoffKeystone ? [swap.tradeoffKeystone] : undefined)
    const check = evaluateConstraints({
      before: swap.before,
      after: swap.after,
      delta: swap.delta,
      removedSynergyKeystones: removedSynergy,
      options: effectiveGuardOptions,
      preferences
    })
    const removeZh = pobLocalizer.passive(swap.removeNode)
    const addZh = pobLocalizer.passive(swap.addNode)
    const pointsFreed = Number(swap.pointsFreed) || (swap.patch?.removeNodeIds?.length || 1)
    const pointCost = Number(swap.pointCost) || (swap.patch?.addNodeIds?.length || 1)
    if (remainingLevelUpPoints !== null && (pointCost - pointsFreed) > remainingLevelUpPoints) {
      continue
    }
    const isMulti = pointsFreed > 1 || pointCost > 1
    const isTradeoff = Boolean(swap.isTradeoff || (check.removedSynergyKeystones?.length > 0))
    const tradeoffName = swap.tradeoffKeystone || check.removedSynergyKeystones?.[0] || ''
    const tradeoffNameZh = tradeoffName ? pobLocalizer.passive(tradeoffName) : ''

    const removeListZh = Array.isArray(swap.removeNodes) && swap.removeNodes.length
      ? swap.removeNodes.map(n => pobLocalizer.passive(n)).join(' / ')
      : removeZh
    const savedPoints = Math.max(0, pointsFreed - pointCost)
    const subtitleParts = []
    if (isMulti) {
      subtitleParts.push(`退 ${pointsFreed} 点（${removeListZh}）→ 投入 ${pointCost} 点`)
      if (savedPoints > 0) subtitleParts.push(`还净省 ${savedPoints} 点`)
    } else {
      subtitleParts.push('不增加总天赋点，1 点后悔石净赚提升')
    }
    if (isTradeoff && tradeoffNameZh) {
      subtitleParts.push(`涉及机制权衡「${tradeoffNameZh}」`)
    }

    const addIds = swap.patch?.addNodeIds || []
    const targetNodeId = addIds.length ? addIds[addIds.length - 1] : null

    const swapCost = estimator.estimatePassiveCost({
      subType: isMulti ? 'branchSwap' : 'swap',
      pointsFreed,
      patch: swap.patch
    }, { league })
    passiveCards.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: buildItemId('passive-swap', [...(swap.patch?.removeNodeIds || []), ...addIds]),
      category: 'passive',
      subType: isMulti ? 'branchSwap' : 'swap',
      pointsFreed,
      pointCost,
      targetNodeId,
      isTradeoff,
      tradeoffKeystone: tradeoffName,
      tradeoffKeystoneZh: tradeoffNameZh,
      title: isMulti
        ? `天赋分支重组（退 ${pointsFreed} 点 → 点「${addZh}」）`
        : `天赋改点：退「${removeZh}」→ 点「${addZh}」`,
      subtitle: subtitleParts.join(' · '),
      costEstimate: swapCost,
      costDisplayText: swapCost.displayText,
      delta: swap.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: targetNodeId != null ? { ...swap.patch, targetNodeId } : swap.patch
    }, null, { totalCostDivine: swapCost.divine }), snapshot, swap.before, swap.after, swap.delta, swapHealthOpts))
  }

  const rawNextNodes = Array.isArray(passiveRaw?.bestNextNodes) ? passiveRaw.bestNextNodes : []
  const eligibleNextNodes = remainingLevelUpPoints === null
    ? rawNextNodes
    : (remainingLevelUpPoints <= 0
        ? []
        : rawNextNodes.filter(nextNode => {
            const pathNodeIds = Array.isArray(nextNode?.pathNodeIds) && nextNode.pathNodeIds.length
              ? nextNode.pathNodeIds
              : (nextNode?.patch?.addNodeIds || [nextNode?.nodeId])
            const cost = Number(nextNode?.pointCost) || pathNodeIds.length || 1
            return cost <= remainingLevelUpPoints
          }))

  for (const nextNode of eligibleNextNodes.slice(0, 8)) {
    const check = evaluateConstraints({
      before: nextNode.before,
      after: nextNode.after,
      delta: nextNode.delta,
      options: effectiveGuardOptions,
      preferences
    })
    const nodeZh = pobLocalizer.passive(nextNode.nodeName)
    const statsZh = (nextNode.stats || []).map(s => pobLocalizer.modLine(s))
    const pathNodeIds = Array.isArray(nextNode.pathNodeIds) && nextNode.pathNodeIds.length
      ? nextNode.pathNodeIds
      : (nextNode.patch?.addNodeIds || [nextNode.nodeId])
    const pointCost = Number(nextNode.pointCost) || pathNodeIds.length || 1
    const gainPerPoint = nextNode.gainPerPoint != null
      ? Number(nextNode.gainPerPoint)
      : Number((check.score / Math.max(1, pointCost)).toFixed(2))
    const isMultiStep = pointCost > 1
    const isMasteryTarget = nextNode.nodeType === 'Mastery'

    const title = isMasteryTarget
      ? `升级加点（需 ${pointCost} 点）：点亮专精「${nodeZh}」`
      : (isMultiStep
          ? `升级加点（需 ${pointCost} 点）：走向「${nodeZh}」`
          : `升级加点推荐：${nodeZh}`)
    const subtitleParts = []
    if (isMultiStep) subtitleParts.push(`每点平均收益 +${gainPerPoint}`)
    if (statsZh.length) subtitleParts.push(statsZh.slice(0, 2).join('；'))
    else subtitleParts.push(isMultiStep ? `${pointCost} 步可达高价值大点` : '相邻可达高性价比天赋点')

    const nextCost = estimator.estimatePassiveCost({
      subType: isMultiStep ? 'multiNext' : 'next',
      pointCost,
      patch: nextNode.patch
    }, { league })
    passiveCards.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: buildItemId('passive-next', [nextNode.nodeId, nextNode.effectId || '']),
      category: 'passive',
      subType: isMultiStep ? 'multiNext' : 'next',
      nodeId: nextNode.nodeId,
      nodeType: nextNode.nodeType || 'Notable',
      pointCost,
      gainPerPoint,
      pathNodeIds,
      targetNodeId: nextNode.nodeId,
      title,
      subtitle: subtitleParts.join(' · '),
      costEstimate: nextCost,
      costDisplayText: nextCost.displayText,
      delta: nextNode.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: nextNode.patch
    }, null, { totalCostDivine: nextCost.divine }), snapshot, nextNode.before, nextNode.after, nextNode.delta, swapHealthOpts))
  }
  passiveCards.sort(sortByPassedAndEffectiveScore)

  return {
    items: passiveCards,
    weakNodes: passiveRaw?.weakNodes || [],
    bestNextNodes: eligibleNextNodes,
    remainingLevelUpPoints,
    masterySwaps: passiveRaw?.masterySwaps || [],
    treeMap: localizeTreeMap(passiveRaw?.treeMap)
  }
}

export async function processSlotWeightsStage(slotWeightsRaw, snapshot, { serverId = '' } = {}) {
  const localizedSlots = await enrichSlotWeightsWithCurrentMods(
    (slotWeightsRaw?.slots || []).map(slot => ({
      ...slot,
      slotGap: slot.slotGap || null,
      hasUniqueMechanic: Boolean(slot.hasUniqueMechanic),
      uniqueMechanicReason: slot.uniqueMechanicReason || '',
      baseNameZh: pobLocalizer.itemName(slot.baseName),
      itemNameZh: slot.isUnique
        ? pobLocalizer.itemName(slot.itemName)
        : (slot.itemName ? pobLocalizer.itemName(slot.itemName) : pobLocalizer.itemName(slot.baseName))
    })),
    snapshot?.slots || [],
    { serverId }
  )

  const jewelSnapshots = (snapshot?.jewels || []).map(j => ({
    ...j,
    equipped: true,
    itemType: j.isAbyssal ? 'AbyssJewel' : 'BaseJewel'
  }))
  const localizedJewelSlots = await enrichSlotWeightsWithCurrentMods(
    (slotWeightsRaw?.jewelSlots || []).map(slot => ({
      ...slot,
      slotGap: slot.slotGap || null,
      hasUniqueMechanic: Boolean(slot.hasUniqueMechanic),
      jewelLocked: Boolean(slot.jewelLocked),
      uniqueMechanicReason: slot.uniqueMechanicReason || '',
      parentItemNameZh: slot.parentItemName ? pobLocalizer.itemName(slot.parentItemName) : '',
      baseNameZh: pobLocalizer.itemName(slot.baseName),
      itemNameZh: slot.equipped
        ? (slot.isUnique
            ? pobLocalizer.itemName(slot.itemName)
            : (slot.itemName ? pobLocalizer.itemName(slot.itemName) : pobLocalizer.itemName(slot.baseName)))
        : ''
    })),
    jewelSnapshots,
    { serverId }
  )

  return {
    slotWeights: localizedSlots,
    jewelSlotWeights: localizedJewelSlots
  }
}

export async function processWatchersEyeStage(weRaw, { server = null, serverId = '', league = '', preferences = {}, resistanceProfile = null, snapshot = null } = {}) {
  if (!weRaw || typeof weRaw !== 'object') return null
  const effectiveServer = server || {
    id: serverId || 'cn',
    language: serverId === 'international' ? 'en' : 'zh-CN',
    origin: serverId === 'international' ? 'https://www.pathofexile.com' : 'https://poe.game.qq.com'
  }
  return await enrichWatchersEyeReport(weRaw, {
    server: effectiveServer,
    league,
    preferences,
    resistanceProfile,
    snapshot
  })
}

export async function runLocalOptimizers(runtime, snapshot, preferences = {}, { signal, onProgress, resistanceProfile = null, serverId = '', server = null, costEstimator = null, league = '' } = {}) {
  const objective = preferences?.objective || 'balanced'
  const resolvedResistanceProfile = resistanceProfile || (snapshot ? analyzeResistanceProfile(snapshot) : null)
  const guardOptions = {
    ...(resolvedResistanceProfile ? { resistanceProfile: resolvedResistanceProfile } : {}),
    ...(snapshot ? { snapshot } : {})
  }
  const estimator = costEstimator || new CostEstimator()

  // 1. All-skill-group gem upgrades & protected support replacements
  onProgress?.({ phase: 'gems', percent: 38, message: '正在用 PoB 试算全技能组宝石提升…' })
  const gemsRaw = await runtime.call('optimizeGems', {
    groupIndex: snapshot.summary.mainSocketGroup,
    objective
  }, { signal })
  const gemCards = processGemsStage(gemsRaw, preferences, { guardOptions, estimator, league, snapshot })

  // 2. Amulet anoints (objective-aware + pre-filtered in Lua + oil cost tier)
  onProgress?.({ phase: 'anoints', percent: 54, message: '正在用 PoB 全量遍历项链涂油方案…' })
  const anointRaw = await runtime.call('optimizeAnoints', { limit: 12, objective }, { signal })
  const anoints = processAnointsStage(anointRaw, preferences, { guardOptions, estimator, league, snapshot })

  // 3. Deep passive tree optimizer (mastery swaps, multi-step BFS, branch pruning, dual-layer mechanic guard)
  onProgress?.({ phase: 'passives', percent: 72, message: '正在用 PoB 深度计算专精切换、多步寻路与天赋分支重组…' })
  const passiveRaw = await runtime.call('analyzePassiveNodes', { limit: 8, objective }, { signal })
  const passives = processPassivesStage(passiveRaw, snapshot, preferences, { guardOptions, estimator, league })

  // 4. Three-stage marginal slot stat weights + slotGap + unique mechanic classification
  onProgress?.({ phase: 'weights', percent: 86, message: '正在用 PoB 分析各槽位脱装缺口与边际词缀权重…' })
  const slotWeightsRaw = await runtime.call('computeSlotStatWeights', {
    objective
  }, { signal })
  const { slotWeights: localizedSlots, jewelSlotWeights: localizedJewelSlots } = await processSlotWeightsStage(
    slotWeightsRaw,
    snapshot,
    { serverId }
  )

  // 4b. Watcher's Eye local fast single/double mod optimizer (< 1.5s, zero network requests)
  onProgress?.({ phase: 'watchersEye', percent: 90, message: '正在按当前常驻光环秒算守望之眼（三相珠宝）单/双词缀排行…' })
  let watchersEyeReport = null
  try {
    const weRaw = await runtime.call('optimizeWatchersEye', { objective }, { signal })
    watchersEyeReport = await processWatchersEyeStage(weRaw, {
      server,
      serverId,
      league,
      preferences,
      resistanceProfile: resolvedResistanceProfile,
      snapshot
    })
  } catch (err) {
    if (err?.code === 'CANCELLED' || err?.name === 'AbortError') throw err
  }

  // 5. Low-cost self-craft probe on currently equipped non-corrupted Rare gear
  onProgress?.({ phase: 'selfCraft', percent: 94, message: '正在用 PoB 探测当前装备低成本工艺与古灵自改空间…' })
  let selfCraftResult = { items: [], bySlot: {}, intercepted: [], evaluatedCount: 0 }
  try {
    selfCraftResult = await runSelfCraftProbe(runtime, {
      snapshot,
      slotWeights: localizedSlots,
      preferences,
      resistanceProfile: resolvedResistanceProfile,
      costEstimator: estimator,
      league,
      signal
    })
  } catch (err) {
    if (err?.code === 'CANCELLED' || err?.name === 'AbortError') throw err
  }

  return {
    gems: gemCards,
    anoints,
    passives,
    selfCrafts: selfCraftResult.items || [],
    selfCraftBySlot: selfCraftResult.bySlot || {},
    slotWeights: localizedSlots,
    jewelSlotWeights: localizedJewelSlots,
    watchersEye: watchersEyeReport
  }
}
