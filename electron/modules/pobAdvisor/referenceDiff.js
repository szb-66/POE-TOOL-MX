import { filterAwakenedGemCards, isAwakenedGemName, slotLabel } from '../../../shared/pobAdvisor.js'
import { attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { attachReadOnlySwapHealthImpact } from './healthModel.js'
import { CostEstimator, formatOilRecipeZh } from './costEstimator.js'
import {
  analyzeReferenceRepairability,
  computeReferenceSwapDeficit,
  formatDeficitSummary,
  generateReferenceRescueVariants,
  inspectCraftability
} from './craftSimulator.js'
import { pobLocalizer } from './localizer.js'
import {
  buildReferenceTradeSearchSpec,
  loadReferenceTradeCatalogs
} from './referenceTrade.js'
import { analyzeResistanceProfile } from './resistanceMechanics.js'

const MAX_BLOCKED_BUNDLE_ANCHORS = 5
const MAX_PARTNERS_PER_ANCHOR = 3
const MAX_TOTAL_BUNDLE_PROBES = 20
const LOW_COST_ANOINT_MAX_DIVINE = 0.5

const RESCUE_VIOLATION_CODES = new Set([
  'RES_UNCAP',
  'RES_DROP',
  'CHAOS_RES_UNCAP',
  'ATTR_DEFICIT',
  'SUPPRESSION_UNCAP',
  'HIT_UNCAP',
  'MANA_OVER_RESERVED',
  'MANA_INSUFFICIENT'
])

const COMPLEMENTARY_AURA_PROFILES = Object.freeze({
  'purity of elements': { fire: 34, cold: 34, lightning: 34 },
  'purity of fire': { fire: 41 },
  'purity of ice': { cold: 41 },
  'purity of lightning': { lightning: 41 },
  'enlighten': { manaReservation: 45, manaCost: 30 },
  'precision': { hitChance: 4 },
  'clarity': { manaCost: 20 }
})

function normalizeRawForCompare(raw) {
  return String(raw || '')
    .replace(/^Unique ID:.*$/gim, '')
    .replace(/\r\n/g, '\n')
    .trim()
}

function normalizeGemKey(name) {
  return String(name || '')
    .replace(/^Awakened\s+/i, '')
    .replace(/\s+Support$/i, '')
    .trim()
    .toLowerCase()
}

function normalizeSupportForCurrentLeague(gem) {
  const rawName = String(gem?.name || '').trim()
  if (!isAwakenedGemName(rawName)) {
    return {
      name: rawName,
      level: gem?.level,
      quality: gem?.quality
    }
  }
  const baseName = rawName.replace(/^Awakened\s+/i, '').trim()
  const isExceptional = /^(Empower|Enhance|Enlighten)(\s+Support)?$/i.test(baseName)
  return {
    name: baseName,
    level: isExceptional ? Math.min(Number(gem?.level) || 3, 3) : 20,
    quality: Math.min(Number(gem?.quality) || 20, 20)
  }
}

function flaskLabel(slotName) {
  const m = String(slotName || '').match(/^Flask\s+(\d+)$/i)
  return m ? `药剂槽 ${m[1]}` : (slotName || '药剂')
}

function buildJewelSignature(jewel) {
  const name = String(jewel?.name || jewel?.baseName || '').trim().toLowerCase()
  const mods = (jewel?.mods || []).map(m => String(m || '').trim().toLowerCase()).sort().join('|')
  return `${name}::${mods}`
}

const TIMELESS_JEWEL_NAMES_RE = /^(?:Glorious Vanity|Lethal Pride|Brutal Restraint|Militant Faith|Elegant Hubris|Heroic Tragedy|Festering Vengeance|Extinguishing Grasp|Baleful Dominion|Destructive Aspiration|Reclaimed Malevolence)$/i
const TIMELESS_JEWEL_MOD_RE = /Passives (?:in radius|affected) are Conquered by|Limited to:\s*1 Historic|Bathed in the blood of \d+ sacrificed in the name of|Carved to glorify \d+ new faithful converted by High Templar|Commanded leadership over \d+ warriors under|Commissioned \d+ coins to commemorate|Denoted service of \d+ dekhara in the akhara of|Remembrancing \d+ songworthy deeds by the line of|Subjugating \d+ souls in the thrall of|Binding \d+ souls to phylacteries to sustain/i

function parseJewelSocketNodeId(jewel) {
  const direct = Number(jewel?.nodeId ?? jewel?.socketNodeId)
  if (Number.isInteger(direct) && direct > 0) return direct
  const m = String(jewel?.slotName || '').match(/^Jewel\s+(\d+)$/i)
  if (m) {
    const parsed = Number.parseInt(m[1], 10)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return null
}

function isTimelessJewelEntry(jewel) {
  if (!jewel || typeof jewel !== 'object') return false
  if (jewel.isTimeless === true) return true
  const baseName = String(jewel.baseName || '').trim()
  const name = String(jewel.name || '').trim()
  if (/^Timeless Jewel$/i.test(baseName) || TIMELESS_JEWEL_NAMES_RE.test(name)) {
    return true
  }
  if (TIMELESS_JEWEL_MOD_RE.test(String(jewel.raw || ''))) {
    return true
  }
  if (Array.isArray(jewel.mods) && jewel.mods.some(m => TIMELESS_JEWEL_MOD_RE.test(String(m || '')))) {
    return true
  }
  return false
}

function buildReferenceBossOnlyOverrides(configOverrides) {
  if (!configOverrides || typeof configOverrides !== 'object') return {}
  // Only align Boss/Mapping enemy preset when loading Reference PoB so current build's
  // charges/wither/debuff overrides do not distort the reference build's own baseline.
  if (configOverrides.enemyIsBoss !== undefined) {
    return { enemyIsBoss: configOverrides.enemyIsBoss }
  }
  return {}
}

function computeEffectiveElementalRes(metrics, key) {
  const val = Number(metrics?.[`${key}Res`]) || 0
  const max = Number(metrics?.[`${key}ResMax`]) || 75
  const overCap = metrics?.[`${key}ResOverCap`]
  if (val < max) return val
  if (overCap != null && Number.isFinite(Number(overCap))) {
    return max + Number(overCap)
  }
  return val
}

function computePartnerGainVector(before = {}, after = {}) {
  const fire = computeEffectiveElementalRes(after, 'fire') - computeEffectiveElementalRes(before, 'fire')
  const cold = computeEffectiveElementalRes(after, 'cold') - computeEffectiveElementalRes(before, 'cold')
  const lightning = computeEffectiveElementalRes(after, 'lightning') - computeEffectiveElementalRes(before, 'lightning')
  const chaos = (Number(after.chaosRes) || 0) - (Number(before.chaosRes) || 0)
  const str = (Number(after.str) || 0) - (Number(before.str) || 0)
  const dex = (Number(after.dex) || 0) - (Number(before.dex) || 0)
  const int = (Number(after.int) || 0) - (Number(before.int) || 0)
  const suppression = (Number(after.spellSuppressionChance) || 0) - (Number(before.spellSuppressionChance) || 0)
  const hitChance = (Number(after.hitChance) || 0) - (Number(before.hitChance) || 0)
  const manaReservation = (Number(after.manaUnreserved) || 0) - (Number(before.manaUnreserved) || 0)
  const beforePool = Number(before.effectiveCastPool ?? before.manaUnreserved) || 0
  const afterPool = Number(after.effectiveCastPool ?? after.manaUnreserved) || 0
  const manaCostSavings = (Number(before.manaCost) || 0) - (Number(after.manaCost) || 0)
  const manaCost = (afterPool - beforePool) + manaCostSavings

  return {
    fire,
    cold,
    lightning,
    chaos,
    str,
    dex,
    int,
    suppression,
    hitChance,
    manaReservation,
    manaCost
  }
}

function addGainVectors(a = {}, b = {}) {
  return {
    fire: (Number(a.fire) || 0) + (Number(b.fire) || 0),
    cold: (Number(a.cold) || 0) + (Number(b.cold) || 0),
    lightning: (Number(a.lightning) || 0) + (Number(b.lightning) || 0),
    chaos: (Number(a.chaos) || 0) + (Number(b.chaos) || 0),
    str: (Number(a.str) || 0) + (Number(b.str) || 0),
    dex: (Number(a.dex) || 0) + (Number(b.dex) || 0),
    int: (Number(a.int) || 0) + (Number(b.int) || 0),
    suppression: (Number(a.suppression) || 0) + (Number(b.suppression) || 0),
    hitChance: (Number(a.hitChance) || 0) + (Number(b.hitChance) || 0),
    manaReservation: (Number(a.manaReservation) || 0) + (Number(b.manaReservation) || 0),
    manaCost: (Number(a.manaCost) || 0) + (Number(b.manaCost) || 0)
  }
}

function scorePartnerCoverage(deficit, gain) {
  if (!deficit || !gain) return { coveredRatio: 0, score: 0, matchedDims: 0 }
  const dims = [
    ['fireResGap', 'fire', 1.2],
    ['coldResGap', 'cold', 1.2],
    ['lightningResGap', 'lightning', 1.2],
    ['chaosResGap', 'chaos', 1.0],
    ['strGap', 'str', 1.1],
    ['dexGap', 'dex', 1.1],
    ['intGap', 'int', 1.1],
    ['suppressionGap', 'suppression', 1.0],
    ['hitChanceGap', 'hitChance', 0.9],
    ['manaReservationGap', 'manaReservation', 1.15],
    ['manaCostGap', 'manaCost', 1.0]
  ]

  let totalWeight = 0
  let coveredWeight = 0
  let matchedDims = 0
  for (const [defKey, gainKey, weight] of dims) {
    const need = Number(deficit[defKey]) || 0
    if (need <= 0) continue
    totalWeight += weight
    const supply = Number(gain[gainKey]) || 0
    if (supply > 0) {
      matchedDims++
      const ratio = Math.min(1, supply / need)
      coveredWeight += weight * ratio
    }
  }
  if (totalWeight <= 0 || matchedDims === 0) {
    return { coveredRatio: 0, score: 0, matchedDims: 0 }
  }
  const coveredRatio = coveredWeight / totalWeight
  return {
    coveredRatio,
    score: Number((coveredRatio * 100 + matchedDims * 6).toFixed(2)),
    matchedDims
  }
}

function patchesAreBundleCompatible(patchA, patchB) {
  if (!patchA || !patchB) return false
  if (patchA.type === 'setAnoint' && patchB.type === 'setAnoint') return false
  if (
    (patchA.type === 'setAnoint' && patchB.type === 'equipItem' && patchB.slotName === 'Amulet') ||
    (patchB.type === 'setAnoint' && patchA.type === 'equipItem' && patchA.slotName === 'Amulet')
  ) {
    return false
  }
  if (patchA.slotName && patchB.slotName && patchA.slotName === patchB.slotName) {
    return false
  }
  if (
    (patchA.type === 'upgradeGem' || patchA.type === 'replaceGem') &&
    (patchB.type === 'upgradeGem' || patchB.type === 'replaceGem') &&
    patchA.groupIndex === patchB.groupIndex &&
    patchA.gemIndex === patchB.gemIndex
  ) {
    return false
  }
  if (patchA.type === 'addSkillGroup' && patchB.type === 'addSkillGroup') {
    const namesA = new Set((patchA.gems || []).map(g => normalizeGemKey(g.name)))
    for (const g of patchB.gems || []) {
      if (namesA.has(normalizeGemKey(g.name))) return false
    }
  }
  return true
}

function collectComplementaryAuraPartners(currentSnapshot, refSnapshot) {
  const curActiveGems = new Map()
  for (const group of currentSnapshot?.skills || []) {
    if (!group?.enabled) continue
    for (const gem of group.gems || []) {
      if (!gem?.enabled || !gem.name) continue
      const key = normalizeGemKey(gem.name)
      const prev = curActiveGems.get(key)
      if (!prev || (Number(gem.level) || 0) > (Number(prev.level) || 0)) {
        curActiveGems.set(key, { groupIndex: group.index, gem })
      }
    }
  }

  const partners = []
  const seenKeys = new Set()

  for (const refGroup of refSnapshot?.skills || []) {
    if (!refGroup?.enabled || refGroup.isMain) continue
    const enabledGems = (refGroup.gems || []).filter(g => g?.enabled && g.name && !isAwakenedGemName(g.name))
    if (!enabledGems.length) continue

    // Case 1: Enlighten upgrade inside an existing reservation aura group
    const refEnlighten = enabledGems.find(g => normalizeGemKey(g.name) === 'enlighten')
    if (refEnlighten) {
      const curEnl = curActiveGems.get('enlighten')
      if (curEnl && (Number(refEnlighten.level) || 0) > (Number(curEnl.gem.level) || 0)) {
        const key = `enlighten:${curEnl.groupIndex}:${curEnl.gem.gemIndex}`
        if (!seenKeys.has(key)) {
          seenKeys.add(key)
          partners.push({
            id: `partner:aura:${key}`,
            subType: 'aura',
            slotName: '',
            shortLabel: `参考启蒙 Lv.${refEnlighten.level}`,
            displayName: `启蒙 Lv.${refEnlighten.level}`,
            gain: { ...COMPLEMENTARY_AURA_PROFILES.enlighten },
            baseScore: 0,
            patch: {
              type: 'upgradeGem',
              groupIndex: curEnl.groupIndex,
              gemIndex: curEnl.gem.gemIndex,
              gemName: curEnl.gem.name,
              level: Math.min(Number(refEnlighten.level) || 3, 4),
              quality: Math.min(Number(refEnlighten.quality) || 0, 20)
            }
          })
        }
      }
    }

    // Case 2: Missing resistance/utility aura present in reference build (e.g. Purity of Elements/Fire/Ice/Lightning)
    for (const rg of enabledGems) {
      if (rg.isSupport) continue
      const key = normalizeGemKey(rg.name)
      const profile = COMPLEMENTARY_AURA_PROFILES[key]
      if (!profile || curActiveGems.has(key) || seenKeys.has(key)) continue
      seenKeys.add(key)
      const auraZh = pobLocalizer.skill(rg.name)
      const groupGems = [
        {
          name: rg.name,
          level: Math.min(Number(rg.level) || 20, 21),
          quality: Math.min(Number(rg.quality) || 0, 20),
          enabled: true,
          enableGlobal1: true,
          enableGlobal2: false
        }
      ]
      if (refEnlighten) {
        groupGems.push({
          name: refEnlighten.name,
          level: Math.min(Number(refEnlighten.level) || 3, 4),
          quality: Math.min(Number(refEnlighten.quality) || 0, 20),
          enabled: true,
          enableGlobal1: true,
          enableGlobal2: false
        })
      }
      partners.push({
        id: `partner:aura:add:${key}`,
        subType: 'aura',
        slotName: '',
        shortLabel: `参考光环「${auraZh}」`,
        displayName: refEnlighten ? `${auraZh} + 启蒙` : auraZh,
        gain: { ...profile },
        baseScore: 0,
        patch: {
          type: 'addSkillGroup',
          label: `参考光环：${auraZh}`,
          gems: groupGems
        }
      })
    }
  }

  return partners
}

function estimateSupportSwapCost(estimator, supportDiffSummary, league) {
  const addedList = Array.isArray(supportDiffSummary?.added) ? supportDiffSummary.added.filter(Boolean) : []
  if (!addedList.length) {
    const single = estimator.estimateGemUpgradeCost({ kind: 'replaceSupport' }, { league })
    return single
  }
  const estimates = addedList.map((gem) => estimator.estimateGemUpgradeCost({
    kind: 'replaceSupport',
    toGem: gem.nameSpec || gem.name || '',
    toLevel: Number(gem.level) || 20,
    toQuality: gem.quality != null && gem.quality !== '' ? Number(gem.quality) : 20
  }, { league }))
  const dcRate = estimates[0]?.dcRate || estimator.resolveDcRate(league)
  const totalChaos = Number(estimates.reduce((sum, item) => sum + (Number(item?.chaos) || 0), 0).toFixed(2))
  const totalDivine = totalChaos > 0 ? Number((totalChaos / dcRate).toFixed(4)) : 0
  const rank = (c) => (c === 'live' ? 2 : (c === 'cached' ? 1 : 0))
  const minConfRank = estimates.reduce((min, item) => Math.min(min, rank(item?.confidence)), 2)
  const confidence = minConfRank >= 2 ? 'live' : (minConfRank === 1 ? 'cached' : 'baseline')
  const breakdown = estimates.flatMap((item) => item?.breakdown || [])
  return {
    chaos: totalChaos,
    divine: totalDivine,
    dcRate,
    displayText: totalChaos >= dcRate * 0.75
      ? `约 ${Number(totalDivine.toFixed(1))}D`
      : `约 ${Math.round(totalChaos)}C`,
    confidence,
    breakdown
  }
}

function estimateReferenceGemCost(estimator, curGem, refGem, league) {
  let kind = 'levelMax'
  if (refGem.name !== curGem.name) {
    kind = 'replaceSupport'
  } else if ((Number(refGem.level) || 0) >= 21 && (Number(curGem.level) || 0) < 21) {
    kind = 'level21'
  } else if ((Number(refGem.quality) || 0) > 20 && (Number(curGem.quality) || 0) <= 20) {
    kind = 'quality23'
  } else if ((Number(refGem.level) || 0) <= (Number(curGem.level) || 0) && (Number(refGem.quality) || 0) > (Number(curGem.quality) || 0)) {
    kind = 'quality20'
  }
  return estimator.estimateGemUpgradeCost({
    kind,
    fromGem: curGem.nameSpec || curGem.name || '',
    toGem: refGem.nameSpec || refGem.name || '',
    fromLevel: Number(curGem.level) || 1,
    toLevel: Number(refGem.level) || 20,
    fromQuality: Number(curGem.quality) || 0,
    toQuality: refGem.quality != null && refGem.quality !== '' ? Number(refGem.quality) : 20
  }, { league })
}

function estimateNormalFlaskCost(estimator, league) {
  const dcRateInfo = estimator.resolveDcRateInfo(league)
  const chaos = 5
  const divine = Number((chaos / dcRateInfo.value).toFixed(4))
  return {
    chaos,
    divine,
    dcRate: dcRateInfo.value,
    displayText: '约 5C',
    confidence: 'baseline',
    breakdown: [{ key: 'flask_roll', label: '常规功能药剂洗词缀估算', count: 1, unitChaos: chaos, chaos, confidence: 'baseline' }]
  }
}

function classifyRoadmapStep(card) {
  if (!card) return 'bundle_and_system'
  if (card.subType === 'passiveDiff' || card.isCluster || !card.patch) {
    return 'bundle_and_system'
  }
  if (!card.passed) {
    return 'bundle_and_system'
  }
  if (card.subType === 'supportSet' || card.subType === 'gem') {
    return 'quick_wins'
  }
  if (card.subType === 'flask' && !card.isUnique) {
    return 'quick_wins'
  }
  if (card.subType === 'anoint') {
    const costDivine = Number(card.costEstimate?.divine ?? card.totalCostDivine)
    const isLowOrMid = (Number.isFinite(costDivine) && costDivine <= LOW_COST_ANOINT_MAX_DIVINE) ||
      (card.oilCostTier && card.oilCostTier !== 'high')
    return isLowOrMid ? 'quick_wins' : 'solo_upgrades'
  }
  return 'solo_upgrades'
}

function sortRoadmapCards(cards, { stepKey = 'solo_upgrades' } = {}) {
  return [...cards].sort((a, b) => {
    if (stepKey === 'bundle_and_system') {
      const aResolved = Boolean(a.bundleSwap?.passed)
      const bResolved = Boolean(b.bundleSwap?.passed)
      if (aResolved !== bResolved) return Number(bResolved) - Number(aResolved)
      const aHasPatch = Boolean(a.patch)
      const bHasPatch = Boolean(b.patch)
      if (aHasPatch !== bHasPatch) return Number(bHasPatch) - Number(aHasPatch)
      const aEff = aResolved ? (a.bundleSwap?.effectiveScore ?? a.effectiveScore ?? 0) : (a.effectiveScore ?? a.score ?? 0)
      const bEff = bResolved ? (b.bundleSwap?.effectiveScore ?? b.effectiveScore ?? 0) : (b.effectiveScore ?? b.score ?? 0)
      if (bEff !== aEff) return bEff - aEff
      return (b.score ?? 0) - (a.score ?? 0)
    }
    if (Boolean(b.passed) !== Boolean(a.passed)) return Number(b.passed) - Number(a.passed)
    const ea = a.effectiveScore ?? a.score ?? 0
    const eb = b.effectiveScore ?? b.score ?? 0
    if (eb !== ea) return eb - ea
    return (b.score ?? 0) - (a.score ?? 0)
  })
}

function buildReferenceRoadmap(cards = []) {
  const buckets = {
    quick_wins: [],
    solo_upgrades: [],
    bundle_and_system: []
  }

  for (const card of cards) {
    const stepKey = classifyRoadmapStep(card)
    card.roadmapStep = stepKey
    buckets[stepKey].push(card)
  }

  const quickWins = sortRoadmapCards(buckets.quick_wins, { stepKey: 'quick_wins' })
  const soloUpgrades = sortRoadmapCards(buckets.solo_upgrades, { stepKey: 'solo_upgrades' })
  const bundleAndSystem = sortRoadmapCards(buckets.bundle_and_system, { stepKey: 'bundle_and_system' })

  const craftRescuedCount = soloUpgrades.filter(c => c.craftRescued).length
  const bundleResolvedCount = bundleAndSystem.filter(c => c.bundleSwap?.passed).length

  return {
    steps: [
      {
        stepKey: 'quick_wins',
        stepNumber: 1,
        title: '第一步：零 / 低成本立即可抄',
        subtitle: '主技能辅助连法、宝石等级/品质、低成本圣油涂油与常规功能药剂调整',
        items: quickWins
      },
      {
        stepKey: 'solo_upgrades',
        stepNumber: 2,
        title: '第二步：主力单件独立推进',
        subtitle: '每件均可单独更换不崩抗性/属性（含已通过庄园/工艺台微调自救的参考稀有装）',
        items: soloUpgrades
      },
      {
        stepKey: 'bundle_and_system',
        stepNumber: 3,
        title: '第三步：需捆绑联动 / 体系切换',
        subtitle: '已探测配平的捆绑换装组合、仍需补齐缺口的核心大件，以及星团珠宝/基石天赋差异',
        items: bundleAndSystem
      }
    ],
    counts: {
      quickWins: quickWins.length,
      soloUpgrades: soloUpgrades.length,
      bundleAndSystem: bundleAndSystem.length,
      craftRescued: craftRescuedCount,
      bundleResolved: bundleResolvedCount
    }
  }
}

function computePassiveDiffCards(currentSnapshot, refSnapshot) {
  const curPassives = Array.isArray(currentSnapshot?.allocatedPassives) ? currentSnapshot.allocatedPassives : []
  const refPassives = Array.isArray(refSnapshot?.allocatedPassives) ? refSnapshot.allocatedPassives : []
  if (!refPassives.length) return { cards: [], passiveDiffs: [] }

  const curIds = new Set(curPassives.map(p => Number(p.id)))
  const curMasteryEffects = new Set(curPassives.filter(p => p.type === 'Mastery' && p.effectId).map(p => Number(p.effectId)))

  const missingKeystones = []
  const missingMasteries = []
  const missingNotables = []

  for (const p of refPassives) {
    if (p.type === 'Mastery') {
      if (p.effectId && !curMasteryEffects.has(Number(p.effectId))) {
        missingMasteries.push({
          id: p.id,
          effectId: p.effectId,
          type: 'Mastery',
          nameEn: p.name,
          nameZh: pobLocalizer.passive(p.name),
          statsZh: (p.stats || []).map(s => pobLocalizer.modLine(s))
        })
      }
      continue
    }
    if (!curIds.has(Number(p.id))) {
      const entry = {
        id: p.id,
        type: p.type,
        nameEn: p.name,
        nameZh: pobLocalizer.passive(p.name),
        statsZh: (p.stats || []).map(s => pobLocalizer.modLine(s))
      }
      if (p.type === 'Keystone') missingKeystones.push(entry)
      else if (p.type === 'Notable') missingNotables.push(entry)
    }
  }

  const passiveDiffs = [...missingKeystones, ...missingMasteries, ...missingNotables]
  const cards = []

  if (missingKeystones.length) {
    const names = missingKeystones.map(k => k.nameZh).join('、')
    cards.push({
      id: `ref:passive:keystones:${missingKeystones.map(k => k.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'keystone',
      passiveEntries: missingKeystones,
      title: `参考关键基石差异（${missingKeystones.length} 项）：${names}`,
      subtitle: missingKeystones.slice(0, 2).map(k => `${k.nameZh}：${k.statsZh[0] || ''}`).join('；'),
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.4,
      effectiveScore: 0.4,
      passed: true,
      violations: [],
      warnings: ['基石差异仅供参考，切换前请核对流派运转模型'],
      patch: null
    })
  }

  if (missingMasteries.length) {
    const summaryList = missingMasteries.slice(0, 4).map(m => `${m.nameZh}（${m.statsZh[0] || ''}）`)
    cards.push({
      id: `ref:passive:masteries:${missingMasteries.slice(0, 4).map(m => m.effectId || m.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'mastery',
      passiveEntries: missingMasteries,
      title: `参考专精选择差异（未点 ${missingMasteries.length} 项）`,
      subtitle: summaryList.join('；'),
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.35,
      effectiveScore: 0.35,
      passed: true,
      violations: [],
      warnings: [],
      patch: null
    })
  }

  if (missingNotables.length) {
    const topNames = missingNotables.slice(0, 8).map(n => n.nameZh).join('、')
    const suffix = missingNotables.length > 8 ? ` 等 ${missingNotables.length} 个核心大点` : ''
    cards.push({
      id: `ref:passive:notables:${missingNotables.slice(0, 6).map(n => n.id).join('_')}`,
      category: 'reference',
      subType: 'passiveDiff',
      passiveDiffKind: 'notable',
      passiveEntries: missingNotables,
      title: `参考核心大点差异（未点 ${missingNotables.length} 个）`,
      subtitle: `${topNames}${suffix}`,
      delta: { dpsPct: 0, ehpPct: 0 },
      score: 0.3,
      effectiveScore: 0.3,
      passed: true,
      violations: [],
      warnings: [],
      patch: null
    })
  }

  return { cards, passiveDiffs }
}

export async function runReferenceDiff(runtime, {
  currentXml,
  currentSnapshot,
  referenceXml,
  configOverrides,
  activateUtilityFlasks,
  mainSocketGroup,
  mainActiveSkill = null,
  mainSkillPart = null,
  skillOverrides = [],
  fullDpsGroupIndices = null,
  minionConfig = null,
  mercenaryConfig = null,
  preferences = {},
  resistanceProfile = null,
  server = null,
  league = '',
  costEstimator = null,
  intlCatalog = null,
  cnCatalog = null,
  enableCraftRescue = true,
  enableBundleProbe = true,
  expectedPobVersion = null,
  signal,
  onProgress
}) {
  if (!referenceXml) return null
  const isOnline = runtime?.mode === 'online'
  const resolvedResistanceProfile = resistanceProfile || (currentSnapshot ? analyzeResistanceProfile(currentSnapshot) : null)
  const guardOptions = {
    ...(resolvedResistanceProfile ? { resistanceProfile: resolvedResistanceProfile } : {}),
    ...(currentSnapshot ? { snapshot: currentSnapshot } : {})
  }
  const estimator = costEstimator || new CostEstimator(server ? { server } : {})
  const statusOption = preferences?.tradeOnlineStatus || 'instant'

  onProgress?.({ phase: 'reference', percent: 88, message: '正在解析参考 PoB 并批量借装试算全维度差距…' })
  const loadRefParams = {
    xml: referenceXml,
    configOverrides: buildReferenceBossOnlyOverrides(configOverrides),
    autoSelectMainSkill: true
  }
  const [refSnapshotRaw, catalogs] = await Promise.all([
    isOnline
      ? runtime.loadBuildXml(loadRefParams, { expectedPobVersion, onProgress, signal })
      : runtime.call('loadBuildXml', loadRefParams, { signal }),
    loadReferenceTradeCatalogs({ intlCatalog, cnCatalog })
  ])
  const refSnapshot = pobLocalizer.localizeSnapshot(refSnapshotRaw)

  const currentSlotMap = new Map((currentSnapshot.slots || []).map(s => [s.slotName, s]))
  const currentFlaskMap = new Map((currentSnapshot.flasks || []).map(f => [f.slotName, f]))

  // 1. Collect slot candidates (equipment + flasks)
  const slotCandidates = []
  const slotMetaById = new Map()

  for (const refSlot of refSnapshot.slots || []) {
    if (!refSlot.equipped || !refSlot.raw) continue
    const curSlot = currentSlotMap.get(refSlot.slotName)
    if (curSlot?.raw && normalizeRawForCompare(curSlot.raw) === normalizeRawForCompare(refSlot.raw)) {
      continue
    }
    const id = `ref-slot-${refSlot.slotName}`
    slotCandidates.push({ id, slotName: refSlot.slotName, rawText: refSlot.raw })
    slotMetaById.set(id, { kind: 'slot', refSlot, curSlot })
  }

  // Match flasks by slotName (avoiding duplicates of identical flask raw text across slots)
  const currentFlaskRawSet = new Set(
    (currentSnapshot.flasks || [])
      .filter(f => f?.raw)
      .map(f => normalizeRawForCompare(f.raw))
  )
  for (const refFlask of refSnapshot.flasks || []) {
    if (!refFlask?.raw || !refFlask.slotName) continue
    const normRef = normalizeRawForCompare(refFlask.raw)
    if (currentFlaskRawSet.has(normRef)) continue
    const curFlask = currentFlaskMap.get(refFlask.slotName)
    const id = `ref-flask-${refFlask.slotName}`
    slotCandidates.push({
      id,
      slotName: refFlask.slotName,
      rawText: refFlask.raw,
      activate: activateUtilityFlasks !== false
    })
    slotMetaById.set(id, { kind: 'flask', refFlask, curFlask })
  }

  // 2. Collect Jewel, Cluster Jewel & Timeless Jewel diffs
  const curJewels = Array.isArray(currentSnapshot.jewels) ? currentSnapshot.jewels : []
  const refJewels = Array.isArray(refSnapshot.jewels) ? refSnapshot.jewels : []
  const curJewelRawSet = new Set(curJewels.filter(j => j.raw).map(j => normalizeRawForCompare(j.raw)))
  const curJewelSigSet = new Set(curJewels.map(buildJewelSignature))
  const curJewelBySlot = new Map(curJewels.map(j => [j.slotName, j]))
  const curJewelByNodeId = new Map()
  const allocatedSocketNodeIds = new Set()
  for (const cj of curJewels) {
    const nid = parseJewelSocketNodeId(cj)
    if (nid != null) {
      allocatedSocketNodeIds.add(nid)
      curJewelByNodeId.set(nid, cj)
    }
  }
  for (const es of currentSnapshot?.jewelAudit?.emptySockets || []) {
    if (es?.kind === 'abyssal') continue
    const nid = parseJewelSocketNodeId(es)
    if (nid != null) {
      allocatedSocketNodeIds.add(nid)
    }
  }

  const jewelDiffs = []
  const jewelMetaById = new Map()
  const clusterJewelDiffCards = []
  const timelessUnallocatedDiffCards = []

  for (let i = 0; i < refJewels.length; i++) {
    const rj = refJewels[i]
    if (!rj?.raw) continue
    const isTimeless = isTimelessJewelEntry(rj)
    const refNodeId = parseJewelSocketNodeId(rj)
    const refSlotName = refNodeId != null ? `Jewel ${refNodeId}` : (rj.slotName || '')
    const matchedCur = (refNodeId != null ? curJewelByNodeId.get(refNodeId) : null) || curJewelBySlot.get(refSlotName) || null
    const refNormRaw = normalizeRawForCompare(rj.raw)
    const refSig = buildJewelSignature(rj)

    if (isTimeless) {
      // Timeless Jewels depend strictly on socket position: only skip if already socketed in the same nodeId
      if (
        matchedCur &&
        (normalizeRawForCompare(matchedCur.raw) === refNormRaw || buildJewelSignature(matchedCur) === refSig)
      ) {
        continue
      }
    } else if (curJewelRawSet.has(refNormRaw) || curJewelSigSet.has(refSig)) {
      continue
    }

    const refNameZh = pobLocalizer.itemName(rj.name || rj.baseName)
    const modsZh = (rj.mods || []).map(m => pobLocalizer.modLine(m))
    if (rj.isCluster) {
      const tradeSearch = rj.isUnique
        ? buildReferenceTradeSearchSpec({
            isUnique: true,
            isCluster: true,
            subType: 'jewel',
            slotName: rj.slotName || '',
            itemType: rj.baseName || 'Jewel',
            nameEn: rj.name || rj.baseName,
            baseNameEn: rj.baseName || '',
            rawText: rj.raw,
            modsEn: rj.mods || [],
            server,
            league,
            statusOption,
            intlCatalog: catalogs.intlCatalog,
            cnCatalog: catalogs.cnCatalog
          })
        : null
      clusterJewelDiffCards.push({
        id: `ref:cluster:${rj.slotName || i}:${rj.name || rj.baseName}`,
        category: 'reference',
        subType: 'jewel',
        isCluster: true,
        isUnique: Boolean(rj.isUnique),
        title: `参考星团珠宝差异：${refNameZh}`,
        subtitle: modsZh.slice(0, 3).join('；') || '参考构筑配置了该星团珠宝',
        mods: modsZh,
        tradeSearch,
        delta: { dpsPct: 0, ehpPct: 0 },
        score: 0.45,
        effectiveScore: 0.45,
        passed: true,
        violations: [],
        warnings: ['星团珠宝涉及天赋扩展拓扑，建议结合天赋树一并抄录'],
        patch: null
      })
      continue
    }

    if (isTimeless) {
      const hasExactAllocatedSocket = refNodeId != null && allocatedSocketNodeIds.has(refNodeId)
      if (!hasExactAllocatedSocket) {
        const tradeSearch = buildReferenceTradeSearchSpec({
          isUnique: true,
          isCluster: false,
          subType: 'jewel',
          slotName: refSlotName || 'Jewel 1',
          itemType: rj.baseName || 'Timeless Jewel',
          nameEn: rj.name || rj.baseName,
          baseNameEn: rj.baseName || 'Timeless Jewel',
          rawText: rj.raw,
          modsEn: rj.mods || [],
          server,
          league,
          statusOption,
          intlCatalog: catalogs.intlCatalog,
          cnCatalog: catalogs.cnCatalog
        })
        const socketHint = refNodeId != null ? `需先点出天赋珠宝孔 #${refNodeId}` : '需先点出参考构筑对应的天赋珠宝孔'
        timelessUnallocatedDiffCards.push({
          id: `ref:timeless:unallocated:${refSlotName || i}:${rj.name || rj.baseName}`,
          category: 'reference',
          subType: 'jewel',
          isCluster: false,
          isTimeless: true,
          isUnique: true,
          requiresSocketAllocation: true,
          slotName: refSlotName,
          socketNodeId: refNodeId,
          title: `参考永恒珠宝差异：${refNameZh}`,
          subtitle: modsZh.length ? `${socketHint} · ${modsZh.slice(0, 2).join('；')}` : `${socketHint}后再装备`,
          mods: modsZh,
          tradeSearch,
          delta: { dpsPct: 0, ehpPct: 0 },
          score: 0.45,
          effectiveScore: 0.45,
          passed: true,
          violations: [],
          warnings: [`永恒珠宝范围征服效果强依赖具体孔位，当前未点出对应天赋珠宝孔${refNodeId != null ? `（#${refNodeId}）` : ''}，无法跨孔试算，请先点出该孔位后再装备`],
          patch: null
        })
        continue
      }

      const id = `ref-jewel-${i}`
      jewelDiffs.push({
        id,
        slotName: refSlotName,
        socketNodeId: refNodeId,
        requireExactSocket: true,
        rawText: rj.raw
      })
      jewelMetaById.set(id, {
        refJewel: rj,
        curJewel: matchedCur,
        refNameZh,
        modsZh,
        isTimeless: true,
        socketNodeId: refNodeId
      })
      continue
    }

    const id = `ref-jewel-${i}`
    const hasExactAllocatedSocket = refNodeId != null && allocatedSocketNodeIds.has(refNodeId)
    const targetSlot = matchedCur ? (matchedCur.slotName || refSlotName) : (hasExactAllocatedSocket ? refSlotName : '')
    jewelDiffs.push({
      id,
      slotName: targetSlot,
      socketNodeId: targetSlot ? refNodeId : null,
      rawText: rj.raw
    })
    jewelMetaById.set(id, { refJewel: rj, curJewel: matchedCur || null, refNameZh, modsZh, isTimeless: false, socketNodeId: refNodeId })
  }

  // 3. Collect Amulet Anoint diff
  const refAmulet = (refSnapshot.slots || []).find(s => s.slotName === 'Amulet')
  const curAmulet = currentSlotMap.get('Amulet')
  const refAnoint = refAmulet?.anoints?.[0] || ''
  const curAnoint = curAmulet?.anoints?.[0] || ''
  const anointNodeName = refAnoint && refAnoint !== curAnoint && curAmulet?.equipped ? refAnoint : ''

  // 4. Collect Main Skill Gem Upgrades + Support Setup Swap
  const curMain = (currentSnapshot.skills || []).find(g => g.isMain)
  const refMain = (refSnapshot.skills || []).find(g => g.isMain)
  const gemUpgrades = []
  const gemMetaById = new Map()
  let mainSupportSwap = null
  let supportDiffSummary = null

  if (curMain && refMain) {
    const refGemMap = new Map()
    for (const g of refMain.gems || []) {
      refGemMap.set(normalizeGemKey(g.name), g)
    }
    for (const cg of curMain.gems || []) {
      const rg = refGemMap.get(normalizeGemKey(cg.name))
      if (!rg) continue
      // Awakened support gems are removed in current league: never recommend upgrading into or leveling Awakened gems
      if (isAwakenedGemName(rg.name) || isAwakenedGemName(cg.name)) continue
      const needsUpgrade = rg.name !== cg.name || rg.level > cg.level || rg.quality > cg.quality
      if (!needsUpgrade) continue
      const id = `ref-gem-${cg.gemIndex}-${rg.name}`
      gemUpgrades.push({
        id,
        groupIndex: curMain.index,
        gemIndex: cg.gemIndex,
        gemName: rg.name,
        level: rg.level,
        quality: rg.quality
      })
      gemMetaById.set(id, { curGem: cg, refGem: rg, groupIndex: curMain.index })
    }

    const curSupports = (curMain.gems || []).filter(g => g.isSupport && g.enabled && g.name)
    const refSupports = (refMain.gems || [])
      .filter(g => g.isSupport && g.enabled && g.name)
      .map(normalizeSupportForCurrentLeague)
    if (refSupports.length > 0) {
      const curSet = new Set(curSupports.map(g => normalizeGemKey(g.name)))
      const refSet = new Set(refSupports.map(g => normalizeGemKey(g.name)))
      const added = refSupports.filter(g => !curSet.has(normalizeGemKey(g.name)))
      const removed = curSupports.filter(g => !refSet.has(normalizeGemKey(g.name)))
      if (added.length > 0 || removed.length > 0) {
        mainSupportSwap = {
          groupIndex: curMain.index,
          supports: refSupports.map(g => ({
            name: g.name,
            level: g.level,
            quality: g.quality
          }))
        }
        supportDiffSummary = { added, removed, refSupports }
      }
    }
  }

  // 5. Execute single-load batch evaluation in Lua (5x+ faster than per-item reloads)
  const batchParams = {
    xml: currentXml,
    configOverrides,
    activateUtilityFlasks,
    mainSocketGroup,
    mainActiveSkill,
    ...(mainSkillPart ? { mainSkillPart } : {}),
    skillOverrides,
    ...(Array.isArray(fullDpsGroupIndices) ? { fullDpsGroupIndices } : {}),
    minionConfig,
    mercenaryConfig,
    objective: preferences?.objective || 'balanced',
    slotCandidates,
    jewelDiffs,
    mainSupportSwap,
    anointNodeName,
    gemUpgrades
  }
  const batchRes = isOnline
    ? await runtime.evaluateReferenceDiffBatch(batchParams, { expectedPobVersion, onProgress, signal })
    : await runtime.call('evaluateReferenceDiffBatch', batchParams, { signal })

  const items = []
  const evalStateByCardId = new Map()

  // 5a. Process equipment & flask results
  for (const outcome of batchRes?.slotResults || []) {
    if (!outcome?.ok) continue
    const meta = slotMetaById.get(outcome.id)
    if (!meta) continue

    if (meta.kind === 'slot') {
      const { refSlot, curSlot } = meta
      const check = evaluateConstraints({
        before: outcome.before,
        after: outcome.after,
        delta: outcome.delta,
        slotInfo: curSlot,
        isReferenceReplacement: true,
        allowUniqueReplacement: true,
        options: {
          ...guardOptions,
          slotName: refSlot.slotName,
          replacementRawText: refSlot.raw
        },
        preferences
      })
      const repairabilityTips = !check.passed
        ? analyzeReferenceRepairability({
            rawText: refSlot.raw,
            slotName: refSlot.slotName,
            violations: check.violations,
            slotInfo: curSlot
          })
        : []
      const warnings = [...(check.warnings || [])]
      const refTitle = refSlot.nameZh || pobLocalizer.itemName(refSlot.name || refSlot.baseName)
      const curTitle = curSlot?.equipped ? (curSlot.nameZh || pobLocalizer.itemName(curSlot.name || curSlot.baseName)) : ''
      const tradeSearch = buildReferenceTradeSearchSpec({
        isUnique: Boolean(refSlot.isUnique),
        subType: 'slot',
        slotName: refSlot.slotName,
        itemType: refSlot.itemType || '',
        nameEn: refSlot.name || refSlot.baseName,
        baseNameEn: refSlot.baseName || '',
        rawText: refSlot.raw,
        modsEn: refSlot.mods || [],
        server,
        league,
        statusOption,
        intlCatalog: catalogs.intlCatalog,
        cnCatalog: catalogs.cnCatalog
      })
      const card = attachReadOnlySwapHealthImpact({
        id: `ref:slot:${refSlot.slotName}`,
        category: 'reference',
        subType: 'slot',
        slotName: refSlot.slotName,
        slotLabel: slotLabel(refSlot.slotName),
        title: `抄作业替换【${slotLabel(refSlot.slotName)}】：${refTitle}`,
        subtitle: curSlot?.equipped
          ? `当前：${curTitle} → 参考：${refTitle}`
          : `当前未装备 → 参考：${refTitle}`,
        itemNameZh: refTitle,
        isUnique: Boolean(refSlot.isUnique),
        mods: refSlot.modsZh || (refSlot.mods || []).map(m => pobLocalizer.modLine(m)),
        tradeSearch,
        repairabilityTips,
        craftRescued: false,
        craftingSteps: [],
        bundleSwap: null,
        bundlePatches: null,
        remainingDeficitSummary: '',
        delta: outcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings,
        patch: {
          type: 'equipItem',
          slotName: refSlot.slotName,
          rawText: refSlot.raw
        }
      }, { snapshot: currentSnapshot, before: outcome.before, after: outcome.after, scenario: preferences?.scenario })
      items.push(card)
      evalStateByCardId.set(card.id, {
        card,
        kind: 'slot',
        refSlot,
        curSlot,
        before: outcome.before,
        after: outcome.after,
        shortLabel: `参考${slotLabel(refSlot.slotName)}`,
        displayName: refTitle
      })
    } else if (meta.kind === 'flask') {
      const { refFlask, curFlask } = meta
      const check = evaluateConstraints({
        before: outcome.before,
        after: outcome.after,
        delta: outcome.delta,
        isReferenceReplacement: true,
        allowUniqueReplacement: true,
        options: guardOptions,
        preferences
      })
      const refName = refFlask.nameZh || refFlask.baseNameZh || pobLocalizer.itemName(refFlask.name || refFlask.baseName)
      const curName = curFlask ? (curFlask.nameZh || curFlask.baseNameZh || pobLocalizer.itemName(curFlask.name || curFlask.baseName)) : ''
      const flaskPatch = {
        type: 'equipFlask',
        slotName: refFlask.slotName,
        rawText: refFlask.raw,
        activate: activateUtilityFlasks !== false
      }
      const tradeSearch = buildReferenceTradeSearchSpec({
        isUnique: Boolean(refFlask.isUnique),
        subType: 'flask',
        slotName: refFlask.slotName,
        itemType: 'Flask',
        nameEn: refFlask.name || refFlask.baseName,
        baseNameEn: refFlask.baseName || '',
        rawText: refFlask.raw,
        modsEn: refFlask.mods || [],
        server,
        league,
        statusOption,
        intlCatalog: catalogs.intlCatalog,
        cnCatalog: catalogs.cnCatalog
      })

      // Keep track of all flasks as potential bundle partners even if solo gain is small
      const flaskId = `ref:flask:${refFlask.slotName}`
      const flaskState = {
        kind: 'flask',
        before: outcome.before,
        after: outcome.after,
        shortLabel: `参考${flaskLabel(refFlask.slotName)}（${refName}）`,
        displayName: refName,
        patch: flaskPatch,
        slotName: refFlask.slotName,
        subType: 'flask',
        baseScore: check.effectiveScore ?? check.score
      }

      if (check.score <= 0.15 && check.passed) {
        evalStateByCardId.set(flaskId, { ...flaskState, card: null })
        continue
      }

      const normalFlaskCost = !refFlask.isUnique ? estimateNormalFlaskCost(estimator, league) : null
      const baseCard = {
        id: flaskId,
        category: 'reference',
        subType: 'flask',
        slotName: refFlask.slotName,
        slotLabel: flaskLabel(refFlask.slotName),
        title: `抄作业药剂【${flaskLabel(refFlask.slotName)}】：${refName}`,
        subtitle: curName ? `当前：${curName} → 参考：${refName}` : `参考药剂：${refName}`,
        isUnique: Boolean(refFlask.isUnique),
        mods: refFlask.modsZh || (refFlask.mods || []).map(m => pobLocalizer.modLine(m)),
        tradeSearch,
        ...(normalFlaskCost ? { costEstimate: normalFlaskCost, costDisplayText: normalFlaskCost.displayText } : {}),
        delta: outcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings: check.warnings,
        patch: flaskPatch
      }
      const card = attachReadOnlySwapHealthImpact(
        normalFlaskCost
          ? attachValueMetrics(baseCard, null, { totalCostDivine: normalFlaskCost.divine })
          : baseCard,
        { snapshot: currentSnapshot, before: outcome.before, after: outcome.after, scenario: preferences?.scenario }
      )
      items.push(card)
      evalStateByCardId.set(card.id, { ...flaskState, card })
    }
  }

  // 5b. Process jewel results + cluster jewel diffs + unallocated timeless jewel diffs
  for (const outcome of batchRes?.jewelResults || []) {
    const meta = jewelMetaById.get(outcome?.id)
    if (!meta) continue
    const { refJewel, curJewel, refNameZh, modsZh, isTimeless, socketNodeId } = meta
    const tradeSearch = buildReferenceTradeSearchSpec({
      isUnique: Boolean(refJewel.isUnique),
      isCluster: false,
      subType: 'jewel',
      slotName: outcome?.slotName || refJewel.slotName || 'Jewel 1',
      itemType: refJewel.baseName || 'Jewel',
      nameEn: refJewel.name || refJewel.baseName,
      baseNameEn: refJewel.baseName || '',
      rawText: refJewel.raw,
      modsEn: refJewel.mods || [],
      server,
      league,
      statusOption,
      intlCatalog: catalogs.intlCatalog,
      cnCatalog: catalogs.cnCatalog
    })
    if (!outcome?.ok) {
      // Even if no socket was available for simulation, expose notable unique / timeless jewels for reference
      if (isTimeless || refJewel.isUnique) {
        const socketHint = socketNodeId != null ? `需先点出天赋珠宝孔 #${socketNodeId}` : '当前无对应可用珠宝孔，需先分配珠宝孔后再装备'
        items.push({
          id: isTimeless
            ? `ref:timeless:unallocated:${refJewel.slotName || outcome.id}:${refJewel.name || refJewel.baseName}`
            : `ref:jewel:info:${refJewel.slotName || outcome.id}`,
          category: 'reference',
          subType: 'jewel',
          isUnique: true,
          isCluster: false,
          isTimeless: Boolean(isTimeless),
          requiresSocketAllocation: Boolean(isTimeless),
          slotName: refJewel.slotName || '',
          socketNodeId: socketNodeId ?? null,
          title: isTimeless ? `参考永恒珠宝差异：${refNameZh}` : `参考暗金珠宝差异：${refNameZh}`,
          subtitle: isTimeless
            ? (modsZh.length ? `${socketHint} · ${modsZh.slice(0, 2).join('；')}` : `${socketHint}后再装备`)
            : (modsZh.slice(0, 3).join('；') || '参考构筑装备了该暗金珠宝'),
          mods: modsZh,
          tradeSearch,
          delta: { dpsPct: 0, ehpPct: 0 },
          score: isTimeless ? 0.45 : 0.4,
          effectiveScore: isTimeless ? 0.45 : 0.4,
          passed: true,
          violations: [],
          warnings: [
            isTimeless
              ? `永恒珠宝范围征服效果强依赖具体孔位，当前未点出对应天赋珠宝孔${socketNodeId != null ? `（#${socketNodeId}）` : ''}，无法跨孔试算，请先点出该孔位后再装备`
              : '当前无对应可用珠宝孔，需先分配珠宝孔后再装备'
          ],
          patch: null
        })
      }
      continue
    }
    const check = evaluateConstraints({
      before: outcome.before,
      after: outcome.after,
      delta: outcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score <= 0.2 && check.passed && !refJewel.isUnique) continue
    const curNameZh = curJewel ? pobLocalizer.itemName(curJewel.name || curJewel.baseName) : ''
    const jewelCard = attachReadOnlySwapHealthImpact({
      id: `ref:jewel:${outcome.slotName}:${refJewel.name || refJewel.baseName}`,
      category: 'reference',
      subType: 'jewel',
      slotName: outcome.slotName,
      socketNodeId: socketNodeId ?? null,
      isUnique: Boolean(refJewel.isUnique),
      isCluster: false,
      isTimeless: Boolean(isTimeless),
      title: `抄作业珠宝：${refNameZh}`,
      subtitle: curNameZh
        ? `替换「${curNameZh}」· ${modsZh.slice(0, 2).join('；')}`
        : (modsZh.slice(0, 2).join('；') || `插入孔位 ${outcome.slotName}`),
      mods: modsZh,
      tradeSearch,
      delta: outcome.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: {
        type: 'equipJewel',
        slotName: outcome.slotName,
        nodeId: socketNodeId || refJewel.nodeId || null,
        rawText: refJewel.raw
      }
    }, { snapshot: currentSnapshot, before: outcome.before, after: outcome.after, scenario: preferences?.scenario })
    items.push(jewelCard)
    evalStateByCardId.set(jewelCard.id, {
      card: jewelCard,
      kind: 'jewel',
      before: outcome.before,
      after: outcome.after,
      shortLabel: `参考珠宝「${refNameZh}」`,
      displayName: refNameZh,
      patch: jewelCard.patch,
      slotName: outcome.slotName,
      subType: 'jewel'
    })
  }
  items.push(...clusterJewelDiffCards, ...timelessUnallocatedDiffCards)

  // 5c. Process Main Skill Support Setup Swap
  const supOutcome = batchRes?.mainSupportSwapResult
  if (supOutcome?.ok && supportDiffSummary) {
    const check = evaluateConstraints({
      before: supOutcome.before,
      after: supOutcome.after,
      delta: supOutcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score > 0.25 || !check.passed) {
      const addedZh = supportDiffSummary.added.map(g => pobLocalizer.skill(g.name))
      const removedZh = supportDiffSummary.removed.map(g => pobLocalizer.skill(g.name))
      const subParts = []
      if (addedZh.length) subParts.push(`新增：${addedZh.join('、')}`)
      if (removedZh.length) subParts.push(`替换掉：${removedZh.join('、')}`)
      const supCost = estimateSupportSwapCost(estimator, supportDiffSummary, league)
      items.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
        id: `ref:supports:${supOutcome.groupIndex}`,
        category: 'reference',
        subType: 'supportSet',
        title: `抄作业主技能辅助组合（${supportDiffSummary.refSupports.length} 辅）`,
        subtitle: subParts.join(' · ') || '同步参考构筑的主技能辅助连法',
        addedSupports: addedZh,
        removedSupports: removedZh,
        costEstimate: supCost,
        costDisplayText: supCost.displayText,
        delta: supOutcome.delta,
        score: check.score,
        effectiveScore: check.effectiveScore ?? check.score,
        mechanicPenalty: check.mechanicPenalty || 0,
        passed: check.passed,
        violations: check.violations,
        warnings: check.warnings,
        patch: supOutcome.patch
      }, null, { totalCostDivine: supCost.divine }), {
        snapshot: currentSnapshot,
        before: supOutcome.before,
        after: supOutcome.after,
        scenario: preferences?.scenario
      }))
    }
  }

  // 5d. Process Amulet Anoint
  const anointOutcome = batchRes?.anointResult
  if (anointOutcome?.ok && anointNodeName) {
    const check = evaluateConstraints({
      before: anointOutcome.before,
      after: anointOutcome.after,
      delta: anointOutcome.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    const refAnointZh = pobLocalizer.passive(anointNodeName)
    const curAnointZh = curAnoint ? pobLocalizer.passive(curAnoint) : ''
    const recipe = Array.isArray(anointOutcome.recipe) ? anointOutcome.recipe : []
    const anointCost = recipe.length ? estimator.estimateAnointCost(recipe, { league }) : null
    const anointSubParts = [
      curAnointZh ? `当前「${curAnointZh}」→ 参考「${refAnointZh}」` : `当前未涂油 → 参考「${refAnointZh}」`,
      anointCost?.recipeSummary || (recipe.length ? `配方：${formatOilRecipeZh(recipe)}` : '')
    ].filter(Boolean)
    const anointPatch = anointOutcome.patch || { type: 'setAnoint', nodeName: anointNodeName }
    const baseAnointCard = {
      id: `ref:anoint:${anointNodeName}`,
      category: 'reference',
      subType: 'anoint',
      title: `抄作业涂油：${refAnointZh}`,
      subtitle: anointSubParts.join(' · '),
      recipe,
      oilCostTier: anointOutcome.oilCostTier || '',
      ...(anointCost ? { costEstimate: anointCost, costDisplayText: anointCost.displayText } : {}),
      delta: anointOutcome.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: anointPatch
    }
    const anointCard = attachReadOnlySwapHealthImpact(
      anointCost
        ? attachValueMetrics(baseAnointCard, null, { totalCostDivine: anointCost.divine })
        : baseAnointCard,
      { snapshot: currentSnapshot, before: anointOutcome.before, after: anointOutcome.after, scenario: preferences?.scenario }
    )
    items.push(anointCard)
    evalStateByCardId.set(anointCard.id, {
      card: anointCard,
      kind: 'anoint',
      before: anointOutcome.before,
      after: anointOutcome.after,
      shortLabel: `参考涂油「${refAnointZh}」`,
      displayName: refAnointZh,
      patch: anointPatch,
      slotName: '',
      subType: 'anoint'
    })
  }

  // 5e. Process Gem Upgrades
  for (const gOut of batchRes?.gemUpgradeResults || []) {
    if (!gOut?.ok) continue
    const meta = gemMetaById.get(gOut.id)
    if (!meta) continue
    const { curGem, refGem } = meta
    const check = evaluateConstraints({
      before: gOut.before,
      after: gOut.after,
      delta: gOut.delta,
      isReferenceReplacement: true,
      allowUniqueReplacement: true,
      options: guardOptions,
      preferences
    })
    if (check.score <= 0.2 && check.passed) continue
    const rgZh = pobLocalizer.skill(refGem.name)
    const cgZh = pobLocalizer.skill(curGem.name)
    const gemCost = estimateReferenceGemCost(estimator, curGem, refGem, league)
    items.push(attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: `ref:gem:${curGem.gemIndex}:${refGem.name}:${refGem.level}:${refGem.quality}`,
      category: 'reference',
      subType: 'gem',
      title: `抄作业宝石升级：${rgZh} (${refGem.level}/${refGem.quality})`,
      subtitle: `当前 ${cgZh} (${curGem.level}/${curGem.quality})`,
      costEstimate: gemCost,
      costDisplayText: gemCost.displayText,
      delta: gOut.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: gOut.patch
    }, null, { totalCostDivine: gemCost.divine }), {
      snapshot: currentSnapshot,
      before: gOut.before,
      after: gOut.after,
      scenario: preferences?.scenario
    }))
  }

  // 5f. Process Key Passive / Mastery Diffs
  const { cards: passiveDiffCards, passiveDiffs } = computePassiveDiffCards(currentSnapshot, refSnapshot)
  items.push(...passiveDiffCards)

  // ===========================================================================
  // 6. Phase 4 Step 1: Craft-Rescue Simulation for Blocked Reference Rare Gear
  //    (Harvest res swap + Bench craft + Eldritch implicit inheritance)
  // ===========================================================================
  let craftRescueElapsedMs = 0
  if (enableCraftRescue) {
    const rescueCandidates = []
    const rescueMetaByCandId = new Map()

    for (const state of evalStateByCardId.values()) {
      const card = state.card
      if (!card || state.kind !== 'slot' || card.passed || card.isUnique) continue
      const rawScore = Number(card.effectiveScore ?? card.score) || 0
      if (rawScore <= 0.25) continue
      if (!card.violations?.some(v => RESCUE_VIOLATION_CODES.has(v?.code))) continue
      const craftability = inspectCraftability(null, { text: state.refSlot.raw }, state.refSlot.slotName)
      if (!craftability.canModify) continue

      const variants = generateReferenceRescueVariants({
        rawText: state.refSlot.raw,
        slotName: state.refSlot.slotName,
        curSlot: state.curSlot,
        before: state.before,
        after: state.after,
        violations: card.violations,
        resistanceProfile: resolvedResistanceProfile
      })
      for (const variant of variants) {
        const candId = `${card.id}::${variant.variantId}`
        rescueCandidates.push({
          id: candId,
          slotName: state.refSlot.slotName,
          rawText: variant.rawText
        })
        rescueMetaByCandId.set(candId, { state, card, variant })
      }
    }

    if (rescueCandidates.length > 0) {
      onProgress?.({ phase: 'reference', percent: 94, message: `正在对 ${rescueCandidates.length} 个参考稀有装微调方案进行庄园/工艺自救实算…` })
      const rescueStart = Date.now()
      let rescueRes = null
      try {
        rescueRes = isOnline
          ? await runtime.evaluateCandidateItems({
              xml: currentXml,
              configOverrides,
              activateUtilityFlasks,
              mainSocketGroup,
              mainActiveSkill,
              ...(mainSkillPart ? { mainSkillPart } : {}),
              skillOverrides,
              ...(Array.isArray(fullDpsGroupIndices) ? { fullDpsGroupIndices } : {}),
              minionConfig,
              mercenaryConfig,
              candidates: rescueCandidates
            }, { expectedPobVersion, taskKind: 'reference', onProgress, signal })
          : await runtime.call('evaluateCandidateItems', {
              useCurrentBuild: true,
              candidates: rescueCandidates
            }, { signal })
      } catch (err) {
        if (err?.code === 'CANCELLED' || err?.code === 'POB_VERSION_MISMATCH' || err?.name === 'AbortError') throw err
        rescueRes = null
      }
      craftRescueElapsedMs = Date.now() - rescueStart

      const bestByCardId = new Map()
      for (const outcome of rescueRes?.results || []) {
        if (!outcome?.ok) continue
        const meta = rescueMetaByCandId.get(outcome.id)
        if (!meta) continue
        const check = evaluateConstraints({
          before: outcome.before,
          after: outcome.after,
          delta: outcome.delta,
          slotInfo: meta.state.curSlot,
          isReferenceReplacement: true,
          allowUniqueReplacement: true,
          options: {
            ...guardOptions,
            slotName: meta.state.refSlot?.slotName || meta.state.curSlot?.slotName || '',
            replacementRawText: meta.variant?.rawText ?? null
          },
          preferences
        })
        const effScore = Number(check.effectiveScore ?? check.score) || 0
        if (!check.passed || effScore <= 0) continue

        const costEstimate = estimator.estimateCraftingStepsCost(meta.variant.craftingSteps, { league })
        const candidatePick = {
          outcome,
          check,
          effScore,
          variant: meta.variant,
          costEstimate
        }
        const prev = bestByCardId.get(meta.card.id)
        if (
          !prev ||
          candidatePick.effScore > prev.effScore + 0.15 ||
          (Math.abs(candidatePick.effScore - prev.effScore) <= 0.15 &&
            (candidatePick.costEstimate.chaos < prev.costEstimate.chaos ||
              (candidatePick.costEstimate.chaos === prev.costEstimate.chaos &&
                candidatePick.variant.craftingSteps.length < prev.variant.craftingSteps.length)))
        ) {
          bestByCardId.set(meta.card.id, candidatePick)
        }
      }

      for (const [cardId, best] of bestByCardId.entries()) {
        const state = evalStateByCardId.get(cardId)
        if (!state?.card) continue
        const card = state.card
        const stepSummary = best.variant.craftingSteps.map(s => s.label).join(' + ')
        const upgraded = attachReadOnlySwapHealthImpact(attachValueMetrics({
          ...card,
          passed: true,
          craftRescued: true,
          rescueBadge: '工艺微调后可抄',
          craftingSteps: best.variant.craftingSteps,
          rescueSummary: stepSummary,
          costEstimate: best.costEstimate,
          costDisplayText: best.costEstimate.displayText,
          priceText: best.costEstimate.displayText,
          originalViolations: card.violations || [],
          violations: [],
          warnings: best.check.warnings || [],
          delta: best.outcome.delta,
          score: best.check.score,
          effectiveScore: best.check.effectiveScore ?? best.check.score,
          mechanicPenalty: best.check.mechanicPenalty || 0,
          patch: {
            type: 'equipItem',
            slotName: state.refSlot.slotName,
            rawText: best.variant.rawText
          }
        }, null, {
          craftCostDivine: best.costEstimate.divine,
          totalCostDivine: best.costEstimate.divine
        }), {
          snapshot: currentSnapshot,
          before: best.outcome.before,
          after: best.outcome.after,
          scenario: preferences?.scenario
        })

        const idx = items.indexOf(card)
        if (idx >= 0) items[idx] = upgraded
        state.card = upgraded
        state.after = best.outcome.after
        state.before = best.outcome.before
      }
    }
  }

  // ===========================================================================
  // 7. Phase 4 Step 2: Complementary Bundle Swap Detection
  //    (For single-swap-blocked core uniques & unrescued rares)
  // ===========================================================================
  let bundleProbeElapsedMs = 0
  let bundleEvaluatedCount = 0

  const blockedAnchors = []
  for (const state of evalStateByCardId.values()) {
    const card = state.card
    if (!card || card.passed || !card.patch) continue
    if (!['slot', 'jewel'].includes(card.subType)) continue
    const deficit = computeReferenceSwapDeficit(state.before, state.after, resolvedResistanceProfile)
    if (!deficit.hasAny) continue
    card.remainingDeficitSummary = formatDeficitSummary(deficit, card.violations)
    const rawScore = Number(card.effectiveScore ?? card.score) || 0
    if (rawScore > 0.5) {
      blockedAnchors.push({ state, card, deficit, rawScore })
    }
  }
  blockedAnchors.sort((a, b) => b.rawScore - a.rawScore)
  const targetAnchors = blockedAnchors.slice(0, MAX_BLOCKED_BUNDLE_ANCHORS)

  if (enableBundleProbe && targetAnchors.length > 0) {
    // Build complementary partner pool from all other reference diffs (slots, flasks, anoint, jewels, auras)
    const partnerPool = []
    for (const [id, state] of evalStateByCardId.entries()) {
      const patch = state.card?.patch || state.patch
      if (!patch || !state.before || !state.after) continue
      partnerPool.push({
        id,
        subType: state.card?.subType || state.subType || state.kind,
        slotName: state.card?.slotName || state.slotName || '',
        shortLabel: state.shortLabel,
        displayName: state.displayName,
        gain: computePartnerGainVector(state.before, state.after),
        baseScore: Number(state.card?.effectiveScore ?? state.card?.score ?? state.baseScore ?? 0),
        patch
      })
    }
    partnerPool.push(...collectComplementaryAuraPartners(currentSnapshot, refSnapshot))

    const bundleRequests = []
    const bundleMetaById = new Map()

    for (const anchor of targetAnchors) {
      const scoredPartners = partnerPool
        .filter(p => p.id !== anchor.card.id && patchesAreBundleCompatible(anchor.card.patch, p.patch))
        .map(p => ({
          partner: p,
          coverage: scorePartnerCoverage(anchor.deficit, p.gain)
        }))
        .filter(entry => entry.coverage.matchedDims > 0 && entry.coverage.score > 0)
        .sort((a, b) => {
          if (b.coverage.score !== a.coverage.score) return b.coverage.score - a.coverage.score
          return b.partner.baseScore - a.partner.baseScore
        })

      const topPartners = scoredPartners.slice(0, MAX_PARTNERS_PER_ANCHOR)
      if (!topPartners.length) continue

      // 2-item bundles: [anchor + partner_i]
      for (let i = 0; i < topPartners.length; i++) {
        if (bundleRequests.length >= MAX_TOTAL_BUNDLE_PROBES) break
        const p = topPartners[i].partner
        const bId = `bundle:${anchor.card.id}:p2:${i}`
        bundleRequests.push({
          id: bId,
          patches: [anchor.card.patch, p.patch]
        })
        bundleMetaById.set(bId, { anchor, partners: [p] })
      }

      // Optional 3-item bundle: [anchor + partnerA + partnerB] when no single partner fully covers all deficits
      if (topPartners.length >= 2 && topPartners[0].coverage.coveredRatio < 0.98 && bundleRequests.length < MAX_TOTAL_BUNDLE_PROBES) {
        let bestPair = null
        let bestPairCov = topPartners[0].coverage.coveredRatio
        for (let i = 0; i < topPartners.length; i++) {
          for (let j = i + 1; j < topPartners.length; j++) {
            const pA = topPartners[i].partner
            const pB = topPartners[j].partner
            if (!patchesAreBundleCompatible(pA.patch, pB.patch)) continue
            const combinedGain = addGainVectors(pA.gain, pB.gain)
            const cov = scorePartnerCoverage(anchor.deficit, combinedGain)
            if (cov.coveredRatio > bestPairCov + 0.05) {
              bestPairCov = cov.coveredRatio
              bestPair = [pA, pB]
            }
          }
        }
        if (bestPair) {
          const bId = `bundle:${anchor.card.id}:p3:0`
          bundleRequests.push({
            id: bId,
            patches: [anchor.card.patch, bestPair[0].patch, bestPair[1].patch]
          })
          bundleMetaById.set(bId, { anchor, partners: bestPair })
        }
      }
    }

    if (bundleRequests.length > 0) {
      onProgress?.({ phase: 'reference', percent: 97, message: `正在探测 ${bundleRequests.length} 组互补槽位捆绑换装联算…` })
      const probeStart = Date.now()
      let bundleRes = null
      try {
        bundleRes = isOnline
          ? await runtime.evaluateMultiPatchBundles({
              xml: currentXml,
              configOverrides,
              activateUtilityFlasks,
              mainSocketGroup,
              mainActiveSkill,
              ...(mainSkillPart ? { mainSkillPart } : {}),
              skillOverrides,
              ...(Array.isArray(fullDpsGroupIndices) ? { fullDpsGroupIndices } : {}),
              minionConfig,
              mercenaryConfig,
              objective: preferences?.objective || 'balanced',
              bundles: bundleRequests
            }, { expectedPobVersion, onProgress, signal })
          : await runtime.call('evaluateMultiPatchBundles', {
              useCurrentBuild: true,
              objective: preferences?.objective || 'balanced',
              bundles: bundleRequests
            }, { signal })
      } catch (err) {
        if (err?.code === 'CANCELLED' || err?.code === 'POB_VERSION_MISMATCH' || err?.name === 'AbortError') throw err
        bundleRes = null
      }
      bundleProbeElapsedMs = Number(bundleRes?.elapsedMs) || (Date.now() - probeStart)
      bundleEvaluatedCount = bundleRequests.length

      const bestBundleByAnchorId = new Map()
      for (const outcome of bundleRes?.results || []) {
        if (!outcome?.ok) continue
        const meta = bundleMetaById.get(outcome.id)
        if (!meta) continue
        const check = evaluateConstraints({
          before: outcome.before,
          after: outcome.after,
          delta: outcome.delta,
          slotInfo: meta.anchor.state.curSlot,
          isReferenceReplacement: true,
          allowUniqueReplacement: true,
          options: guardOptions,
          preferences
        })
        const effScore = Number(check.effectiveScore ?? check.score) || 0
        if (!check.passed || effScore <= 0) continue

        const candidate = {
          outcome,
          check,
          effScore,
          partners: meta.partners
        }
        const prev = bestBundleByAnchorId.get(meta.anchor.card.id)
        if (
          !prev ||
          candidate.effScore > prev.effScore + 0.3 ||
          (Math.abs(candidate.effScore - prev.effScore) <= 0.3 && candidate.partners.length < prev.partners.length)
        ) {
          bestBundleByAnchorId.set(meta.anchor.card.id, candidate)
        }
      }

      for (const anchor of targetAnchors) {
        const best = bestBundleByAnchorId.get(anchor.card.id)
        if (!best) continue
        const partnerLabels = best.partners.map(p => p.shortLabel)
        const patches = [anchor.card.patch, ...best.partners.map(p => p.patch)]
        anchor.card.bundleSwap = attachReadOnlySwapHealthImpact({
          passed: true,
          partnerCount: best.partners.length,
          partners: best.partners.map(p => ({
            id: p.id,
            subType: p.subType,
            slotName: p.slotName || '',
            slotLabel: p.shortLabel,
            title: p.displayName,
            patch: p.patch
          })),
          partnerLabels,
          label: `建议与【${partnerLabels.join(' + ')}】捆绑更换`,
          delta: best.outcome.delta,
          score: best.check.score,
          effectiveScore: best.check.effectiveScore ?? best.check.score,
          warnings: best.check.warnings || [],
          patches
        }, {
          snapshot: currentSnapshot,
          before: best.outcome.before,
          after: best.outcome.after,
          scenario: preferences?.scenario
        })
        anchor.card.bundlePatches = patches
        anchor.card.remainingDeficitSummary = ''
      }
    }
  }

  // Sort flat items array (preserving backwards-compatible ordering)
  items.sort((a, b) => {
    if (Boolean(b.passed) !== Boolean(a.passed)) return Number(b.passed) - Number(a.passed)
    const bBundle = Boolean(b.bundleSwap?.passed)
    const aBundle = Boolean(a.bundleSwap?.passed)
    if (bBundle !== aBundle) return Number(bBundle) - Number(aBundle)
    const ea = a.effectiveScore ?? a.score ?? 0
    const eb = b.effectiveScore ?? b.score ?? 0
    if (eb !== ea) return eb - ea
    return (b.score ?? 0) - (a.score ?? 0)
  })

  const sanitizedItems = filterAwakenedGemCards(items)
  const roadmap = buildReferenceRoadmap(sanitizedItems)

  return {
    referenceSummary: refSnapshot.summary,
    referenceMetrics: refSnapshot.metrics,
    dpsGapPct: currentSnapshot.metrics.primaryDps > 0
      ? Number((((refSnapshot.metrics.primaryDps - currentSnapshot.metrics.primaryDps) / currentSnapshot.metrics.primaryDps) * 100).toFixed(1))
      : 0,
    ehpGapPct: currentSnapshot.metrics.ehp > 0
      ? Number((((refSnapshot.metrics.ehp - currentSnapshot.metrics.ehp) / currentSnapshot.metrics.ehp) * 100).toFixed(1))
      : 0,
    passiveDiffs,
    items: sanitizedItems,
    roadmap,
    timings: {
      craftRescueElapsedMs,
      bundleProbeElapsedMs,
      bundleEvaluatedCount
    }
  }
}
