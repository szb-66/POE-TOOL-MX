import { analyzeResistanceProfile as defaultAnalyzeResistanceProfile } from './resistanceMechanics.js'
import { detectMercenaryBuildProfile as defaultDetectMercenaryBuildProfile } from '../../../shared/pobAdvisor.js'
import { resolveBuildMechanics } from './buildMechanics.js'

// ============================================================================
// BuildHealthModel v2.4 — Production Client Integration Module
// Strictly displayOnly: NEVER participates in candidate filtering, weights,
// sorting, tie-breaking, or valuePerDivine calculation!
// ============================================================================

export const MODEL_VERSION = '2.4.0'

export const DEFAULT_PILLAR_WEIGHTS = Object.freeze({
  survivability: 45,
  recovery: 20,
  resources: 15,
  offense: 20
})

export const FUSION_ALPHA = 0.15
export const DISPLAY_SCORE_FLOOR = 10

export const STAGE_PROFILES = Object.freeze({
  campaign: {
    id: 'campaign',
    anchorLevel: 56,
    labelZh: '剧情期 (Lv.1–67)',
    physMaxHit: { low: 2500, target: 4500, high: 7500 },
    eleMaxHit: { low: 4500, target: 9000, high: 16000 },
    chaosMaxHit: { low: 1500, target: 3000, high: 6000 },
    poolTarget: 2200,
    dpsTarget: { mapping: 80_000, pinnacle: 120_000 },
    chaosResTarget: -20,
    chaosResDanger: -60,
    recoveryRateTarget: 180
  },
  early_maps: {
    id: 'early_maps',
    anchorLevel: 72,
    labelZh: '白黄图期 (Lv.68–82)',
    physMaxHit: { low: 5500, target: 9500, high: 16000 },
    eleMaxHit: { low: 10000, target: 19000, high: 32000 },
    chaosMaxHit: { low: 3500, target: 7000, high: 13000 },
    poolTarget: 3800,
    dpsTarget: { mapping: 400_000, pinnacle: 700_000 },
    chaosResTarget: 15,
    chaosResDanger: -30,
    recoveryRateTarget: 380
  },
  red_maps: {
    id: 'red_maps',
    anchorLevel: 85,
    labelZh: '红图期 (Lv.83–91)',
    physMaxHit: { low: 8500, target: 15000, high: 26000 },
    eleMaxHit: { low: 16000, target: 30000, high: 52000 },
    chaosMaxHit: { low: 6000, target: 12000, high: 22000 },
    poolTarget: 4600,
    dpsTarget: { mapping: 1_500_000, pinnacle: 2_500_000 },
    chaosResTarget: 45,
    chaosResDanger: -10,
    recoveryRateTarget: 600
  },
  endgame: {
    id: 'endgame',
    anchorLevel: 92,
    labelZh: '终局期 (Lv.92+)',
    physMaxHit: { low: 11000, target: 20000, high: 35000 },
    eleMaxHit: { low: 22000, target: 42000, high: 75000 },
    chaosMaxHit: { low: 8500, target: 16000, high: 30000 },
    poolTarget: 5500,
    dpsTarget: { mapping: 3_000_000, pinnacle: 6_000_000 },
    chaosResTarget: 60,
    chaosResDanger: 0,
    recoveryRateTarget: 825
  }
})

const ORDERED_STAGES = [
  STAGE_PROFILES.campaign,
  STAGE_PROFILES.early_maps,
  STAGE_PROFILES.red_maps,
  STAGE_PROFILES.endgame
]

// Exact normalized base skill names (after stripping leading "Vaal " and trailing " of ...").
// Prevents substring collisions like "tornado" falsely matching "Tornado Shot"!
export const EXACT_NON_ATTACK_SKILLS = new Set([
  'winter orb', 'righteous fire', 'forbidden rite', 'ice nova', 'arc', 'hexblast',
  'ice trap', 'seismic trap', 'explosive trap', 'wave of conviction', 'ice spear',
  'spark', 'ball lightning', 'fireball', 'blazing salvo', 'flameblast', 'frostbolt',
  'frostblink', 'vortex', 'creeping frost', 'cold snap', 'blade vortex', 'ethereal knives',
  'bladefall', 'blade blast', 'reap', 'exsanguinate', 'detonate dead', 'volatile dead',
  'cremation', 'armageddon brand', 'storm brand', 'penance brand', 'wintertide brand',
  'essence drain', 'contagion', 'bane', 'soulrend', 'blight', "death's oath",
  'raise spectre', 'raise zombie', 'summon raging spirit', 'summon skeleton',
  'summon skeletons', 'summon carrion golem', 'summon stone golem', 'summon flame golem',
  'summon ice golem', 'summon lightning golem', 'summon chaos golem', 'animate weapon',
  'animate guardian', 'absolution', 'herald of agony', 'tempest shield',
  'flame link', 'destructive link', 'intuitive link', 'protective link', 'soul link', 'vampiric link',
  'purifying flame', 'holy flame totem', 'shockwave totem', 'dark pact', 'discharge',
  'crackling lance', 'eye of winter', 'freezing pulse', 'glacial cascade', 'incinerate',
  'lightning tendrils', 'rolling magma', 'orb of storms', 'pyroclast mine', 'icicle mine',
  'storm call', 'voltaxic burst', 'hydrosphere', 'tornado', 'caustic arrow', 'toxic rain'
])

export const EXACT_ATTACK_SKILLS = new Set([
  'boneshatter', 'lightning arrow', 'tornado shot', 'splitting steel', 'cyclone',
  'smite', 'molten strike', 'lightning strike', 'frost blades', 'flicker strike',
  'kinetic blast', 'power siphon', 'elemental hit', 'ice shot', 'rain of arrows',
  'barrage', 'lacerate', 'cleave', 'ground slam', 'earthshatter', 'sunder',
  'dual strike', 'double strike', 'heavy strike', 'viper strike', 'pestilent strike',
  'venom gyre', 'cobra lash', 'spectral helix', 'spectral throw', 'spectral shield throw',
  'shield crush', 'reave', 'blade flurry', 'perforate', 'bladestorm', 'shattering steel',
  'lancing steel', 'scourge arrow', 'burning arrow', 'explosive arrow', 'galvanic arrow',
  'artillery ballista', 'shrapnel ballista', 'siege ballista', 'kinetic bolt', 'frenzy',
  'puncture', 'split arrow', 'wild strike', 'infernal blow', 'glacial hammer',
  'tectonic slam', 'consecrated path', 'volcanic fissure', 'rage vortex', 'sweep',
  'leap slam', 'whirling blades', 'shield charge', 'dominating blow'
])

const GUARD_SKILL_RE = /^(?:Vaal\s+)?(?:Molten Shell|Steelskin|Immortal Call|Arcane Cloak|Bone Armour|Frost Shield)$/i

export function normalizeBaseSkillName(rawName) {
  const s = String(rawName || '').trim().toLowerCase()
  if (!s) return ''
  return s
    .replace(/^vaal\s+/, '')
    .replace(/\s+of\s+.+$/, '')
    .trim()
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

export function isFiniteNum(v) {
  return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
}

export function num(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1)
}

function lerpTriplet(a, b, t) {
  return {
    low: lerp(a.low, b.low, t),
    target: lerp(a.target, b.target, t),
    high: lerp(a.high, b.high, t)
  }
}

export function smoothRatioScore(x, low, target, high) {
  const v = Math.max(0, num(x, 0))
  if (v <= 0) return 0
  if (v <= low) return 0.40 * (v / Math.max(1e-9, low))
  if (v <= target) return 0.40 + 0.45 * ((v - low) / Math.max(1e-9, target - low))
  if (v <= high) return 0.85 + 0.15 * ((v - target) / Math.max(1e-9, high - target))
  return 1.0
}

const WEIBULL_A = 2.12
const WEIBULL_B = 0.65
const WEIBULL_SAT_RATIO = 3.5
const WEIBULL_DENOM = 1 - Math.exp(-WEIBULL_A * Math.pow(WEIBULL_SAT_RATIO, WEIBULL_B))

export function smoothWeibullDpsScore(dps, targetDps) {
  const v = Math.max(0, num(dps, 0))
  if (v <= 0) return 0
  const r = v / Math.max(1, targetDps)
  if (r >= WEIBULL_SAT_RATIO) return 1.0
  const raw = 1 - Math.exp(-WEIBULL_A * Math.pow(r, WEIBULL_B))
  return clamp(raw / WEIBULL_DENOM, 0, 1)
}

export function fuseScoreUnclamped(rawScore, viabilityCap, alpha = FUSION_ALPHA) {
  const r = clamp(num(rawScore, 0), 0, 100)
  const c = clamp(num(viabilityCap, 100), 0, 100)
  return (1 - alpha) * Math.min(r, c) + alpha * ((r * c) / 100)
}

export function fuseScoreWithCap(rawScore, viabilityCap, alpha = FUSION_ALPHA) {
  return clamp(fuseScoreUnclamped(rawScore, clamp(num(viabilityCap, 100), DISPLAY_SCORE_FLOOR, 100), alpha), DISPLAY_SCORE_FLOOR, 100)
}

export function resolveDiscreteStageId(level) {
  const lvl = Number(level)
  if (!Number.isFinite(lvl) || lvl <= 0) return 'endgame'
  if (lvl < 68) return 'campaign'
  if (lvl <= 82) return 'early_maps'
  if (lvl <= 91) return 'red_maps'
  return 'endgame'
}

export function resolveStageProfile(snapshot, options = {}) {
  const mode = options.stageMode || 'smooth'
  const explicitStage = options.stage || null
  if (mode === 'locked' || (explicitStage && STAGE_PROFILES[explicitStage])) {
    const picked = STAGE_PROFILES[explicitStage] || STAGE_PROFILES[resolveDiscreteStageId(snapshot?.summary?.level)]
    return { ...picked, mode: 'locked' }
  }
  const lvl = Number(snapshot?.summary?.level)
  const bandId = resolveDiscreteStageId(lvl)
  if (mode === 'discrete' || !Number.isFinite(lvl) || lvl <= 0) {
    return { ...STAGE_PROFILES[bandId], mode: 'discrete' }
  }
  if (lvl <= ORDERED_STAGES[0].anchorLevel) {
    return { ...ORDERED_STAGES[0], id: bandId, labelZh: STAGE_PROFILES[bandId].labelZh, mode: 'smooth' }
  }
  if (lvl >= ORDERED_STAGES[ORDERED_STAGES.length - 1].anchorLevel) {
    return { ...ORDERED_STAGES[ORDERED_STAGES.length - 1], id: bandId, labelZh: STAGE_PROFILES[bandId].labelZh, mode: 'smooth' }
  }
  let lo = ORDERED_STAGES[0]
  let hi = ORDERED_STAGES[1]
  for (let i = 0; i < ORDERED_STAGES.length - 1; i++) {
    if (lvl >= ORDERED_STAGES[i].anchorLevel && lvl <= ORDERED_STAGES[i + 1].anchorLevel) {
      lo = ORDERED_STAGES[i]
      hi = ORDERED_STAGES[i + 1]
      break
    }
  }
  const t = (lvl - lo.anchorLevel) / Math.max(1, hi.anchorLevel - lo.anchorLevel)
  return {
    id: bandId,
    labelZh: STAGE_PROFILES[bandId].labelZh,
    mode: 'smooth',
    interpolatedLevel: lvl,
    physMaxHit: lerpTriplet(lo.physMaxHit, hi.physMaxHit, t),
    eleMaxHit: lerpTriplet(lo.eleMaxHit, hi.eleMaxHit, t),
    chaosMaxHit: lerpTriplet(lo.chaosMaxHit, hi.chaosMaxHit, t),
    poolTarget: lerp(lo.poolTarget, hi.poolTarget, t),
    dpsTarget: {
      mapping: lerp(lo.dpsTarget.mapping, hi.dpsTarget.mapping, t),
      pinnacle: lerp(lo.dpsTarget.pinnacle, hi.dpsTarget.pinnacle, t)
    },
    chaosResTarget: lerp(lo.chaosResTarget, hi.chaosResTarget, t),
    chaosResDanger: lerp(lo.chaosResDanger, hi.chaosResDanger, t),
    recoveryRateTarget: lerp(lo.recoveryRateTarget, hi.recoveryRateTarget, t)
  }
}

function getMagebloodCount(slots = []) {
  const belt = slots.find(s => s?.slotName === 'Belt' && s?.equipped !== false)
  if (!belt) return 0
  const text = `${belt.name || ''} ${belt.nameZh || ''} ${(belt.mods || []).join('\n')} ${belt.raw || ''}`
  const m = text.match(/leftmost\s+(\d+)\s+magic\s+utility\s+flasks?\s+constantly\s+apply/i)
  if (m) return clamp(Number(m[1]) || 0, 0, 4)
  if (/mageblood|法师之血/i.test(text)) return 4
  return 0
}

function isTincture(f) {
  if (!f) return false
  if (f.isTincture === true || String(f.itemType || '').toLowerCase() === 'tincture') return true
  return /\btincture\b|酊剂/i.test(`${f.baseName || ''} ${f.name || ''} ${f.raw || ''}`)
}

function isLifeFlask(f) {
  return Boolean(f && /\blife\s+flask\b|生命药剂/i.test(`${f.baseName || ''} ${f.name || ''}`))
}

function isManaFlask(f) {
  return Boolean(f && /\b(?:mana|hybrid)\s+flask\b|魔力药剂|复合药剂/i.test(`${f.baseName || ''} ${f.name || ''}`))
}

function isUtilityFlask(f) {
  return Boolean(f && !isTincture(f) && !isLifeFlask(f) && !isManaFlask(f))
}

const CANNOT_BE_EVADED_RE = /hits\s+can['’]?t\s+be\s+evaded|hits\s+cannot\s+be\s+evaded/i

/**
 * Construct an accurate post-swap snapshot view by replacing (or stripping when rawText is absent)
 * the mutated equipment/jewel slot so text-corpus detectors NEVER read stale mods from an unequipped item.
 */
export function buildPostSwapSnapshot(baseSnapshot, { slotName = '', rawText = null, metrics = null } = {}) {
  const base = baseSnapshot && typeof baseSnapshot === 'object' ? baseSnapshot : {}
  const targetSlot = String(slotName || '').trim()
  const hasReplacementText = typeof rawText === 'string' && rawText.trim().length > 0
  const next = { ...base }
  if (metrics && typeof metrics === 'object') {
    next.metrics = metrics
  }
  if (!targetSlot) return next

  const replacementEntry = hasReplacementText
    ? {
        slotName: targetSlot,
        equipped: true,
        name: '',
        baseName: '',
        mods: [],
        raw: rawText
      }
    : null

  let replacedInSlots = false
  if (Array.isArray(base.slots)) {
    const nextSlots = []
    for (const s of base.slots) {
      if (s && s.slotName === targetSlot) {
        replacedInSlots = true
        if (replacementEntry) nextSlots.push(replacementEntry)
      } else {
        nextSlots.push(s)
      }
    }
    if (!replacedInSlots && replacementEntry && !/^Jewel\s+\d+$/i.test(targetSlot) && !/Abyssal Socket/i.test(targetSlot)) {
      nextSlots.push(replacementEntry)
    }
    next.slots = nextSlots
  }

  let replacedInJewels = false
  if (Array.isArray(base.jewels)) {
    const nextJewels = []
    for (const j of base.jewels) {
      if (j && j.slotName === targetSlot) {
        replacedInJewels = true
        if (replacementEntry) nextJewels.push(replacementEntry)
      } else {
        nextJewels.push(j)
      }
    }
    if (!replacedInJewels && replacementEntry && (/^Jewel\s+\d+$/i.test(targetSlot) || /Abyssal Socket/i.test(targetSlot))) {
      nextJewels.push(replacementEntry)
    }
    next.jewels = nextJewels
  }

  return next
}

function collectTextCorpus(snapshot) {
  const parts = []
  for (const s of [...(snapshot?.slots || []), ...(snapshot?.jewels || [])]) {
    if (!s || s.equipped === false) continue
    parts.push(s.name || '', s.baseName || '', ...(s.mods || []), s.raw || '')
  }
  for (const p of snapshot?.allocatedPassives || []) {
    parts.push(p?.name || '', ...(p?.stats || []))
  }
  for (const ks of snapshot?.metrics?.allocatedKeystones || []) {
    parts.push(String(ks || ''))
  }
  for (const grp of snapshot?.skills || []) {
    if (!grp || grp.enabled === false) continue
    for (const g of grp.gems || []) {
      if (!g || g.enabled === false) continue
      parts.push(g.name || '')
    }
  }
  return parts.join('\n').toLowerCase()
}

function detectGuardSkillsEnabled(snapshot) {
  const guardNames = []
  for (const grp of snapshot?.skills || []) {
    if (!grp || grp.enabled === false || grp.slotEnabled === false) continue
    for (const g of grp.gems || []) {
      if (!g || g.enabled === false) continue
      if (g.isGuard || GUARD_SKILL_RE.test(String(g.name || '').trim())) {
        guardNames.push(g.name)
      }
    }
  }
  return guardNames
}

function detectSpecialRecovery(snapshot, corpus, mech = null) {
  const bm = mech || resolveBuildMechanics(snapshot)
  const hasAegis = /aegis aurora|replenishes energy shield by .* armour when you block/i.test(corpus)
  const hasRecoverOnBlock = /recover \d+% of (?:life|energy shield) when you block|the surrender/i.test(corpus)
  const hasGhostDance = bm.ghostDance || /\bghost dance\b/i.test(corpus)
  const hasWickedWard = bm.wickedWard || /\bwicked ward\b/i.test(corpus)
  const hasEternalYouth = bm.eternalYouth || /\beternal youth\b/i.test(corpus)
  const hasAgnostic = bm.theAgnostic || /\bthe agnostic\b/i.test(corpus)
  const hasDissolution = bm.dissolutionOfTheFlesh || /dissolution of the flesh/i.test(corpus)
  const hasTaintedPact = Boolean(snapshot?.metrics?.defenseMechanics?.taintedPact) || /tainted pact/i.test(corpus)
  const hasRecoup = /damage taken recouped as (?:life|energy shield)/i.test(corpus)
  const hasGainOnHit = /life gained for each enemy hit|energy shield gained for each enemy hit|gain \d+ (?:life|energy shield) per enemy hit/i.test(corpus)
  const hasSelfBurn = /(?:^|\n)\s*(?:vaal\s+)?righteous fire\s*(?:$|\n)|death's oath/i.test(corpus)
  const hasOlroth = /olroth's resolve|ward does not break during effect/i.test(corpus)
  const hasVaalPact = bm.vaalPact
  const hasOverleechLife = bm.canLeechLifeOnFullLife
  const hasOverleechEs = bm.canLeechEsOnFullEs
  return {
    hasAegis,
    hasRecoverOnBlock,
    hasGhostDance,
    hasWickedWard,
    hasEternalYouth,
    hasAgnostic,
    hasDissolution,
    hasTaintedPact,
    hasRecoup,
    hasGainOnHit,
    hasSelfBurn,
    hasOlroth,
    hasVaalPact,
    hasOverleechLife,
    hasOverleechEs
  }
}

function fallbackAnalyzeResistanceProfile(snapshot) {
  const m = snapshot?.metrics || {}
  const dm = m.defenseMechanics || {}
  const bm = resolveBuildMechanics(snapshot)
  const corpus = collectTextCorpus(snapshot)
  const exemptSet = new Set(Array.isArray(dm.exemptResists) ? dm.exemptResists : [])

  const chaosInoculation = Boolean(bm.chaosInoculation)
  const doryaniPrototype = Boolean(dm.ignoreLightningRes || /doryani's prototype|lightning resistance does not affect lightning damage taken/i.test(corpus))
  const divineFlesh = Boolean(bm.divineFlesh || dm.divineFlesh || /\bdivine flesh\b/i.test(corpus))
  const temperedByWar = Boolean(bm.hasKeystone('Tempered by War') || dm.temperedByWar || /\btempered by war\b/i.test(corpus))
  const transcendence = Boolean(bm.transcendence || dm.transcendence || /\btranscendence\b/i.test(corpus))
  const fourthVow = Boolean((num(dm.armourAppliesToChaos, 0) > 0) || /the fourth vow|armour also applies to chaos damage/i.test(corpus))
  const taintedPact = Boolean(dm.taintedPact || /tainted pact/i.test(corpus))
  const curseImmune = Boolean(bm.ailmentImmunities?.curse || dm.curseImmune || /unaffected by curses|immune to curses/i.test(corpus))
  const chaosDoesNotBypassES = Boolean(dm.chaosDoesNotBypassES || /shavronne's wrappings|ivory tower|coruscating elixir|chaos damage does not bypass energy shield/i.test(corpus))

  const hasSublimeFire = /sublime vision/i.test(corpus) && /purity of fire/i.test(corpus)
  const hasDawnbreaker = /dawnbreaker/i.test(corpus)
  if (chaosInoculation || taintedPact) exemptSet.add('chaos')
  if (doryaniPrototype) exemptSet.add('lightning')
  if (temperedByWar && hasSublimeFire && hasDawnbreaker) {
    exemptSet.add('cold')
    exemptSet.add('lightning')
  }

  const names = {
    fire: { nameZh: '火焰抗性', shortZh: '火抗' },
    cold: { nameZh: '冰霜抗性', shortZh: '冰抗' },
    lightning: { nameZh: '闪电抗性', shortZh: '电抗' },
    chaos: { nameZh: '混沌抗性', shortZh: '混抗' }
  }
  const elements = {}
  for (const k of ['fire', 'cold', 'lightning', 'chaos']) {
    const val = isFiniteNum(m[`${k}Res`]) ? Number(m[`${k}Res`]) : 0
    const mx = isFiniteNum(m[`${k}ResMax`]) ? Number(m[`${k}ResMax`]) : (k === 'chaos' && chaosInoculation ? 100 : 75)
    const hasOver = isFiniteNum(m[`${k}ResOverCap`])
    const over = hasOver ? Math.max(0, Number(m[`${k}ResOverCap`])) : 0
    const exempt = exemptSet.has(k)
    elements[k] = {
      key: k,
      ...names[k],
      value: val,
      max: mx,
      overCap: over,
      hasOverCap: hasOver,
      overrideFixed: dm.overrideRes?.[k] !== undefined,
      exempt,
      badgeText: exempt ? (k === 'chaos' && chaosInoculation ? 'CI 免疫' : (k === 'lightning' && doryaniPrototype ? '多里亚尼豁免' : '机制豁免')) : '',
      exemptionReason: exempt ? '机制豁免该项抗性要求' : ''
    }
  }
  return {
    elements,
    flags: {
      chaosInoculation,
      doryaniPrototype,
      divineFlesh,
      temperedByWar,
      transcendence,
      fourthVow,
      taintedPact,
      curseImmune,
      chaosDoesNotBypassES
    }
  }
}

function fallbackDetectMercenary(snapshot, mercConfig = null) {
  const asc = String(snapshot?.summary?.ascendClassName || '').toLowerCase()
  const skills = snapshot?.skills || []
  let hasOffLink = false
  for (const grp of skills) {
    if (!grp || grp.enabled === false) continue
    for (const g of grp.gems || []) {
      if (g && g.enabled !== false && /^(?:Flame|Destructive|Intuitive)\s+Link$/i.test(String(g.name || '').trim())) {
        hasOffLink = true
      }
    }
  }
  const m = snapshot?.metrics || {}
  const lowSelfDps = Math.max(num(m.primaryDps, 0), num(m.minionTotalDps, 0)) < 50_000
  const isCarryConfigured = Boolean(mercConfig?.enabled && mercConfig?.role === 'carry')
  const isMercenaryCarryArchetype = Boolean(isCarryConfigured || (lowSelfDps && (asc === 'luminary' || hasOffLink)))
  return {
    isMercenaryCarryArchetype,
    isCarryConfigured,
    needsMercenaryConfig: isMercenaryCarryArchetype && !isCarryConfigured
  }
}

export function resolveHitDamageShiftRow(elemKey, m, flags, corpus) {
  const luaRow = m?.defenseMechanics?.damageShift?.hit?.[elemKey]
  if (luaRow && typeof luaRow === 'object') {
    const raw = {
      fire: Math.max(0, num(luaRow.fire, 0)),
      cold: Math.max(0, num(luaRow.cold, 0)),
      lightning: Math.max(0, num(luaRow.lightning, 0)),
      chaos: Math.max(0, num(luaRow.chaos, 0)),
      physical: Math.max(0, num(luaRow.physical, 0))
    }
    const sum = raw.fire + raw.cold + raw.lightning + raw.chaos + raw.physical
    if (sum > 0.5) {
      return {
        known: true,
        row: {
          fire: raw.fire / sum,
          cold: raw.cold / sum,
          lightning: raw.lightning / sum,
          chaos: raw.chaos / sum,
          physical: raw.physical / sum
        }
      }
    }
  }
  const row = { fire: 0, cold: 0, lightning: 0, chaos: 0, physical: 0 }
  row[elemKey] = 100
  let inferred = false
  if (elemKey !== 'chaos' && elemKey !== 'physical') {
    if (flags.divineFlesh) {
      const amt = Math.min(row[elemKey], 50)
      row[elemKey] -= amt
      row.chaos += amt
      inferred = true
    }
    if (flags.temperedByWar && (elemKey === 'cold' || elemKey === 'lightning')) {
      const amt = Math.min(row[elemKey], 50)
      row[elemKey] -= amt
      row.fire += amt
      inferred = true
    }
    if ((elemKey === 'cold' || elemKey === 'lightning') && /sublime vision/i.test(corpus) && /purity of fire/i.test(corpus)) {
      const amt = Math.min(row[elemKey], 30)
      row[elemKey] -= amt
      row.fire += amt
      inferred = true
    }
    if ((elemKey === 'cold' || elemKey === 'lightning') && /dawnbreaker/i.test(corpus)) {
      const amt = Math.min(row[elemKey], 20)
      row[elemKey] -= amt
      row.fire += amt
      inferred = true
    }
  }
  const hasExplicitShiftText = new RegExp(`of\\s+${elemKey}\\s+damage.*taken\\s+as`, 'i').test(corpus)
  return {
    known: inferred || !hasExplicitShiftText,
    row: {
      fire: row.fire / 100,
      cold: row.cold / 100,
      lightning: row.lightning / 100,
      chaos: row.chaos / 100,
      physical: row.physical / 100
    }
  }
}

export function normalizeMaxHitForResistance(rawMaxHit, elemKey, resVal, reqFloor, m, flags, corpus) {
  if (rawMaxHit <= 0 || resVal >= reqFloor) return Math.max(0, rawMaxHit)
  const { known, row } = resolveHitDamageShiftRow(elemKey, m, flags, corpus)
  if (!known) return rawMaxHit

  const resMap = {
    fire: clamp(num(m.fireRes, 0), -200, 90) / 100,
    cold: clamp(num(m.coldRes, 0), -200, 90) / 100,
    lightning: clamp(num(m.lightningRes, 0), -200, 90) / 100,
    chaos: flags.chaosInoculation ? 1.0 : clamp(num(m.chaosRes, 0), -200, 90) / 100,
    physical: 0
  }
  let dActual = 0
  let dNorm = 0
  for (const ch of ['fire', 'cold', 'lightning', 'chaos', 'physical']) {
    const f = row[ch] || 0
    if (f <= 0) continue
    const rAct = ch === elemKey ? clamp(resVal, -200, 90) / 100 : resMap[ch]
    const rNrm = ch === elemKey ? clamp(reqFloor, -200, 90) / 100 : resMap[ch]
    dActual += f * Math.max(0.05, 1 - rAct)
    dNorm += f * Math.max(0.05, 1 - rNrm)
  }
  if (dNorm <= 1e-6 || dActual <= dNorm) return rawMaxHit
  return rawMaxHit * (dActual / dNorm)
}

/**
 * Exact, non-fabricating Hit Chance classification:
 *   1. Uses explicit Lua `m.isAttackSkill` when present.
 *   2. Uses exact normalized skill dictionaries (`EXACT_NON_ATTACK_SKILLS` / `EXACT_ATTACK_SKILLS`)
 *      so "Tornado Shot" is Attack and "Frostblink" / "Tornado" are Non-Attack.
 *   3. When `m.isAttackSkill` is missing AND the skill is unlisted, REFUSES to fabricate
 *      certainty from PoB's default `hitChance = 100` (returns 'unknown', independent of
 *      numeric hitChance so 99 -> 100 can NEVER trigger a status-flip inversion!).
 *   4. On confirmed Attack skills, numeric 0 -> 'applicable' (score 0); undefined -> 'unknown'.
 */
export function detectHitApplicable(snapshot, corpus = null, mercProfile = null) {
  const m = snapshot?.metrics || {}
  const resolvedCorpus = typeof corpus === 'string' ? corpus : collectTextCorpus(snapshot)
  const resolvedMerc = mercProfile || defaultDetectMercenaryBuildProfile(snapshot, null)
  if (resolvedMerc.isMercenaryCarryArchetype) {
    if (!resolvedMerc.isCarryConfigured) return { applicable: false, status: 'unknown', reason: '佣兵主 C 未配置' }
    if (m.mercenaryIsAttackSkill === false) return { applicable: false, status: 'na', reason: '佣兵主技能非攻击命中模型' }
    if (!isFiniteNum(m.mercenaryHitChance)) return { applicable: false, status: 'unknown', reason: '佣兵命中率字段缺失' }
    return { applicable: true, status: 'applicable', value: clamp(Number(m.mercenaryHitChance), 0, 100), isMerc: true }
  }
  const mainGroup = (snapshot?.skills || []).find(g => g?.isMain && g.enabled !== false)
  const fallbackMainGem = mainGroup?.gems?.find(g => g && g.enabled !== false && !g.isSupport)?.name || ''
  const mainSkillName = String(snapshot?.summary?.mainSkillName || fallbackMainGem || '').trim()
  const baseSkill = normalizeBaseSkillName(mainSkillName)
  const gemBaseSkill = normalizeBaseSkillName(fallbackMainGem)

  if ((!mainGroup && !mainSkillName) && isFiniteNum(m.primaryDps) && num(m.primaryDps, 0) < 100) {
    return { applicable: false, status: 'na', reason: '未检测到有效主力攻击技能' }
  }
  if (m.activeDpsField === 'MinionDPS' || m.isMinionSkill === true) {
    return { applicable: false, status: 'na', reason: '召唤流派不考核角色攻击命中率' }
  }
  const bmHit = resolveBuildMechanics(snapshot)
  const hasRT = bmHit.resoluteTechnique
  const hitValFinite = m.hitChanceKnown !== false && isFiniteNum(m.hitChance) ? Number(m.hitChance) : null
  // Authoritative "Hits can't be Evaded" exemption:
  // 1) Respect Lua `m.cannotBeEvaded` when present (never overridden by stale text corpus).
  // 2) Never let text corpus exempt an attack skill whose actual calculated hitChance is < 99.5%.
  const hasCannotBeEvaded = m.cannotBeEvaded === true
    ? (hitValFinite === null || hitValFinite >= 99.5)
    : (
        m.cannotBeEvaded === false
          ? false
          : (CANNOT_BE_EVADED_RE.test(resolvedCorpus) && (hitValFinite === null || hitValFinite >= 99.5))
      )
  if (hasRT || hasCannotBeEvaded) {
    return { applicable: false, status: 'exempt', reason: '必中 / 无法被闪避机制生效' }
  }
  if (m.isAttackSkill === false || (m.isSpellSkill === true && m.isAttackSkill !== true)) {
    return { applicable: false, status: 'na', reason: '法术/非攻击技能不考核命中率' }
  }
  if ((!mainSkillName || /^技能组|^default attack/i.test(mainSkillName)) && isFiniteNum(m.primaryDps) && num(m.primaryDps, 0) < 100 && m.isAttackSkill !== true) {
    return { applicable: false, status: 'na', reason: '未装配有效主技能，暂不按默认普攻判定命中' }
  }

  const hasTriggerAttack = Boolean(m.triggerProfile && m.triggerProfile.isApplicable === true)
  let confirmedAttack = false
  if (m.isAttackSkill === true || hasTriggerAttack) {
    confirmedAttack = true
  } else if (EXACT_NON_ATTACK_SKILLS.has(baseSkill) || (gemBaseSkill && EXACT_NON_ATTACK_SKILLS.has(gemBaseSkill))) {
    return { applicable: false, status: 'na', reason: '法术/持续/链接技能不考核攻击命中率' }
  } else if (EXACT_ATTACK_SKILLS.has(baseSkill) || (gemBaseSkill && EXACT_ATTACK_SKILLS.has(gemBaseSkill))) {
    confirmedAttack = true
  } else {
    // Missing Lua isAttackSkill & unlisted skill: DO NOT fabricate certainty from PoB default hitChance=100!
    return {
      applicable: false,
      status: 'unknown',
      reason: '快照缺少 Lua isAttackSkill 且技能未在内置词表中，无法确认命中率是否适用（不编造 100% 确定值）',
      unconfirmedHitValue: (m.hitChanceKnown !== false && isFiniteNum(m.hitChance)) ? clamp(Number(m.hitChance), 0, 100) : null
    }
  }

  if (confirmedAttack) {
    if (m.hitChanceKnown === false || !isFiniteNum(m.hitChance)) {
      return { applicable: false, status: 'unknown', reason: '攻击命中率字段缺失或未计算（不编造默认值）' }
    }
    return { applicable: true, status: 'applicable', value: clamp(Number(m.hitChance), 0, 100), isMerc: false }
  }
  return { applicable: false, status: 'unknown', reason: '无法确认命中模型' }
}

/**
 * Unified Monotonic Resource Blocker & CastPool Evaluator.
 * Guarantees strict monotonicity across manaUnreserved (-Inf -> -45 -> -0.5 -> 0 -> +mainCost -> +Inf)
 * and effCastPool, for both normal and Eldritch Battery builds, and for mainCost = 0 or > 0!
 */
export function evaluateUnifiedResourceContinuum({ bloodMagic, mana, manaUnreserved, effCastPool, mainCost }) {
  if (bloodMagic) {
    return {
      overReserved: false,
      uncastable: false,
      unifiedBlockerPenalty: 0,
      castPoolStatus: 'exempt',
      castPoolScore01: 1.0
    }
  }
  if (!isFiniteNum(manaUnreserved)) {
    return {
      overReserved: false,
      uncastable: false,
      unifiedBlockerPenalty: 0,
      castPoolStatus: 'unknown',
      castPoolScore01: null
    }
  }

  const unres = Number(manaUnreserved)
  const overReserved = unres < -0.5
  const overPct = overReserved ? Math.abs(unres) / Math.max(100, num(mana, 500)) : 0
  const uncastable = mainCost > 0 && effCastPool < mainCost

  // Unified monotonic viability penalty:
  //   - Cast deficit alone (effCastPool < mainCost): 16 + 20 * shortRatio  (in [16, 36])
  //   - Reservation overflow alone (mainCost=0 or EB covers cast): 22 + 30*(1 - exp(-4*overPct))  (in [22, 52])
  //   - Both overReserved AND uncastable (non-EB manaUnres < -0.5 with mainCost > 0):
  //       strictly >= castPenalty(effCastPool=0)=36, smoothly increases with overPct:
  //       max(overReservePen, castPen) + 6 + 10*(1 - exp(-4*overPct))  capped at 54!
  const castShortRatio = uncastable ? clamp((mainCost - Math.max(0, effCastPool)) / mainCost, 0, 1) : 0
  const castPen = uncastable ? (16 + 20 * castShortRatio) : 0
  const overReservePen = overReserved ? (22 + 30 * (1 - Math.exp(-4 * overPct))) : 0

  let unifiedBlockerPenalty = 0
  if (overReserved && uncastable) {
    unifiedBlockerPenalty = Math.min(54, Math.max(overReservePen, castPen) + 6 + 10 * (1 - Math.exp(-4 * overPct)))
  } else if (overReserved) {
    unifiedBlockerPenalty = Math.min(52, overReservePen)
  } else if (uncastable) {
    unifiedBlockerPenalty = castPen
  }

  // Unified monotonic castPool Pillar-3a score:
  //   - If uncastable (effCastPool < mainCost):
  //       effCastPool <= 0 -> 0.0 (so -80 -> -45 -> 0 NEVER drops!),
  //       0 < effCastPool < mainCost -> 0.45 * (effCastPool / mainCost) (in (0, 0.45))
  //   - Else if overReserved (mainCost=0 or EB makes skill castable despite aura overflow):
  //       0.35 * exp(-5 * overPct) (in [0.05, 0.35], strictly < 0.80 when unres reaches 0!)
  //   - Else (healthy):
  //       mainCost > 0 -> 0.80 + 0.20 * clamp((effCastPool / mainCost) - 1, 0, 1)
  //       mainCost === 0 -> 1.0
  let castPoolScore01 = 1.0
  if (uncastable) {
    castPoolScore01 = effCastPool <= 0 ? 0.0 : (0.45 * clamp(effCastPool / mainCost, 0, 1))
  } else if (overReserved) {
    castPoolScore01 = clamp(0.35 * Math.exp(-5 * overPct), 0.05, 0.35)
  } else if (mainCost > 0) {
    castPoolScore01 = 0.80 + 0.20 * clamp((effCastPool / mainCost) - 1.0, 0, 1)
  }

  return {
    overReserved,
    uncastable,
    unifiedBlockerPenalty,
    castPoolStatus: 'applicable',
    castPoolScore01
  }
}

function aggregateWeightedItems(items) {
  let activeWeight = 0
  let totalDefinedWeight = 0
  let weightedSum = 0
  let unknownWeight = 0
  for (const it of items) {
    if (it.status === 'na' || it.status === 'exempt') continue
    totalDefinedWeight += it.weight
    if (it.status === 'unknown') {
      unknownWeight += it.weight
      continue
    }
    activeWeight += it.weight
    weightedSum += it.weight * clamp(it.score01, 0, 1)
  }
  if (activeWeight <= 0) {
    return {
      score01: null,
      status: totalDefinedWeight > 0 ? 'unknown' : 'na',
      coverage: 0,
      unknownWeight,
      items
    }
  }
  return {
    score01: weightedSum / activeWeight,
    status: 'applicable',
    coverage: totalDefinedWeight > 0 ? activeWeight / totalDefinedWeight : 1,
    unknownWeight,
    items
  }
}

export function evaluateBuildHealthV2(snapshot = {}, options = {}) {
  const m = snapshot?.metrics || {}
  const slots = snapshot?.slots || []
  const flasks = snapshot?.flasks || []
  const skills = snapshot?.skills || []
  const scenario = options.scenario === 'mapping' ? 'mapping' : 'pinnacle'
  const stage = resolveStageProfile(snapshot, options)
  const weights = {
    ...DEFAULT_PILLAR_WEIGHTS,
    ...(options.weights || {})
  }
  const mercenaryConfig = options.mercenaryConfig || null

  const analyzeRes = options.analyzeResistanceProfile || defaultAnalyzeResistanceProfile
  const detectMerc = options.detectMercenaryBuildProfile || defaultDetectMercenaryBuildProfile

  const mech = resolveBuildMechanics(snapshot)
  let resProfile = options.resistanceProfile || analyzeRes(snapshot)
  const hasAuthoritativeCi = Boolean(
    m.mechanicFlags?.chaosInoculation === true ||
    mech.hasKeystone('Chaos Inoculation') ||
    (m.chaosMaxHitInfinite === true && isFiniteNum(m.life) && Number(m.life) <= 1)
  )
  const explicitNonCi = m.chaosInoculation === false && !hasAuthoritativeCi
  let productionAdapterCiOverrideApplied = false
  if (explicitNonCi && resProfile?.flags?.chaosInoculation) {
    const nextFlags = { ...resProfile.flags, chaosInoculation: false }
    const nextElements = { ...resProfile.elements }
    const rawChaosEl = nextElements.chaos
    const explicitChaosExempt = Array.isArray(m.defenseMechanics?.exemptResists) && m.defenseMechanics.exemptResists.includes('chaos')
    if (rawChaosEl && rawChaosEl.exempt && !nextFlags.taintedPact && !explicitChaosExempt) {
      nextElements.chaos = {
        ...rawChaosEl,
        exempt: false,
        badgeText: '',
        exemptionReason: ''
      }
    }
    resProfile = { ...resProfile, flags: nextFlags, elements: nextElements }
    productionAdapterCiOverrideApplied = true
  }
  const { elements, flags } = resProfile
  const mercProfile = detectMerc(snapshot, mercenaryConfig)
  const corpus = collectTextCorpus(snapshot)
  const specialRec = detectSpecialRecovery(snapshot, corpus, mech)

  const blockers = []
  const defects = []
  const opportunities = []
  const exemptions = []
  const unknowns = []
  const conditionalFlags = []
  const addFinding = (bucket, entry) => bucket.push(entry)

  const magebloodCount = getMagebloodCount(slots)
  const activeUtilityFlasks = flasks.filter(f => isUtilityFlask(f) && f.active !== false)
  const hasNonPermanentUtilityFlasks = activeUtilityFlasks.length > magebloodCount
  const hasTempResFlask = hasNonPermanentUtilityFlasks && activeUtilityFlasks.slice(magebloodCount).some(f => {
    const txt = `${f.baseName || ''} ${f.name || ''} ${(f.mods || []).join(' ')}`
    return /ruby|sapphire|topaz|bismuth|amethyst|elemental resistances|chaos resistance/i.test(txt)
  })
  const guardSkills = detectGuardSkillsEnabled(snapshot)
  if (guardSkills.length > 0) {
    conditionalFlags.push({
      code: 'GUARD_SKILL_ACTIVE',
      label: `防卫技能开启（${guardSkills.join('/')}）`,
      detail: '当前面板包含防卫技能峰值，请结合关闭防卫技能的开关对照态核对空档期承伤。'
    })
  }
  if (hasNonPermanentUtilityFlasks) {
    conditionalFlags.push({
      code: 'TEMP_UTILITY_FLASKS',
      label: hasTempResFlask ? '含非永久抗性功能药剂' : '含非永久功能药剂增益',
      detail: '未对药剂做假设覆盖率折算；请通过「关闭临时药水」开关对照核对无药水底线。'
    })
  }

  // =========================================================================
  // Smooth Mode-Switch-Free Defensive Pool Model (EB without MoM fixed!)
  // =========================================================================
  const isCi = explicitNonCi
    ? false
    : Boolean(flags.chaosInoculation || mech.chaosInoculation)
  // Resolve Mind over Matter actual share (0..99%) matching PoB 3.30 CalcDefence.lua:2380 (`sharedMindOverMatter`).
  // - Authoritative path: m.mindOverMatterPct from Lua output.sharedMindOverMatter
  // - Legacy / old-online fallback when mindOverMatterPct is absent:
  //   keystone Mind Over Matter (40%) + gear/jewel/flask "% of Damage is taken from Mana before Life" mods.
  const hasEB = Boolean(mech.eldritchBattery)
  let momPct = 0
  if (m.mindOverMatterKnown !== false && isFiniteNum(m.mindOverMatterPct)) {
    momPct = clamp(Number(m.mindOverMatterPct), 0, 99)
  } else if (m.mindOverMatterKnown === true && m.mindOverMatter === false) {
    momPct = 0
  } else if (m.mechanicFlags && isFiniteNum(m.mechanicFlags.mindOverMatterPct) && Number(m.mechanicFlags.mindOverMatterPct) > 0) {
    momPct = clamp(Number(m.mechanicFlags.mindOverMatterPct), 0, 99)
  } else {
    let inferredPct = mech.hasKeystone('Mind Over Matter') ? 40 : 0
    const modSources = [
      ...slots.flatMap(s => Array.isArray(s?.mods) ? s.mods : []),
      ...(snapshot?.jewels || []).flatMap(j => Array.isArray(j?.mods) ? j.mods : []),
      ...flasks.filter(f => f?.active !== false).flatMap(f => Array.isArray(f?.mods) ? f.mods : [])
    ]
    for (const line of modSources) {
      const match = String(line || '').match(/(\d+(?:\.\d+)?)%\s+of\s+damage\s+is\s+taken\s+from\s+mana\s+before\s+life/i)
      if (match) inferredPct += Number(match[1]) || 0
    }
    if (inferredPct <= 0 && m.mindOverMatter === true) {
      inferredPct = 40
    }
    momPct = clamp(inferredPct, 0, 99)
  }
  const momRatio = clamp(momPct / 100, 0, 0.99)
  const hasMoM = momRatio > 0

  const lifeVal = Math.max(0, num(m.life, 0))
  const lifeUnres = isFiniteNum(m.lifeUnreserved) ? Math.max(0, Number(m.lifeUnreserved)) : lifeVal
  const esVal = Math.max(0, num(m.energyShield, 0))
  const wardVal = Math.max(0, num(m.ward, 0))
  const manaUnresKnown = m.manaUnreservedKnown !== false && isFiniteNum(m.manaUnreserved)
  const manaUnres = manaUnresKnown ? Number(m.manaUnreserved) : 0

  // Defensive ES & MoM buffer pool (exact PoB CalcDefence.lua:2383 ratio, ZERO double counting):
  //   - Without EB/Agnostic/DivineFlesh: ES protects Life directly -> defensiveEsPool = esVal; MoM draws ONLY from unreserved Mana.
  //   - With EB + MoM: ES protects Mana (defensiveEsPool = 0), so (unreserved Mana + ES) fund MoM capped by L * r / (1 - r).
  //   - With EB WITHOUT MoM (momPct = 0): ES only pays skill costs -> defensiveEsPool = 0, momBufferPool = 0.
  //   - Under Petrified Blood: incorporate PoB's authoritative lifeHitPool when higher than unreserved life.
  const esBypassedForLife = Boolean(hasEB || mech.theAgnostic || mech.allDamageBypassesEs)
  const effectiveLifePool = isCi
    ? 0
    : (mech.petrifiedBlood && isFiniteNum(m.lifeHitPool) && Number(m.lifeHitPool) > lifeUnres
        ? Number(m.lifeHitPool)
        : lifeUnres)
  const defensiveEsPool = esBypassedForLife ? 0 : esVal
  const availableMomResource = (manaUnresKnown ? Math.max(0, manaUnres) : 0) + (hasEB ? esVal : 0)
  const maxMomByRatio = (hasMoM && effectiveLifePool > 0)
    ? effectiveLifePool * (momRatio / (1 - momRatio))
    : 0
  const momBufferPool = hasMoM ? Math.min(availableMomResource, maxMomByRatio) : 0
  const primaryPool = effectiveLifePool + defensiveEsPool + wardVal * 1.6 + momBufferPool

  // Display-only archetype tag (ZERO scoring branches!)
  const isLowLifeTag = !isCi && !esBypassedForLife && lifeVal > 0 && lifeUnres <= lifeVal * 0.45 && esVal >= 1500
  const primaryPoolType = isCi
    ? 'ci_es'
    : (isLowLifeTag
        ? 'low_life_es'
        : (wardVal >= 1000 && specialRec.hasOlroth
            ? 'ward'
            : (hasMoM && (manaUnres + (hasEB ? esVal : 0)) >= 800
                ? (hasEB ? 'eb_mom' : 'mom')
                : (!esBypassedForLife && lifeUnres >= 1500 && esVal >= 1500 ? 'hybrid' : 'life'))))

  // Unified mode-switch-free net regen & leech (respects EB/Agnostic/DivineFlesh & explicit Lua *Known flags!)
  const hasNetLife = m.netLifeRegenKnown !== false && isFiniteNum(m.netLifeRegen)
  const hasNetEs = m.netEsRegenKnown !== false && isFiniteNum(m.netEsRegen)
  const unifiedNetRegen = isCi
    ? (hasNetEs ? Number(m.netEsRegen) : null)
    : (esBypassedForLife
        ? (hasNetLife ? Number(m.netLifeRegen) : null) // Under EB/DivineFlesh/Agnostic, ES degen does not kill Life
        : (hasNetLife || hasNetEs
            ? (hasNetLife ? Number(m.netLifeRegen) : 0) + (hasNetEs ? Math.min(0, Number(m.netEsRegen)) : 0)
            : null))
  const unifiedLeech = (isCi ? 0 : Math.max(0, num(m.lifeLeechRate, 0))) + (esBypassedForLife ? 0 : Math.max(0, num(m.esLeechRate, 0)))

  // =========================================================================
  // Layer 1: Viability Blockers -> Continuous Ceiling
  // =========================================================================
  let viabilityPenaltySum = 0

  // B1. Attribute Deficit
  let totalAttrDeficit = 0
  const attrDeficitParts = []
  for (const [label, cur, req] of [['力量', m.str, m.reqStr], ['敏捷', m.dex, m.reqDex], ['智慧', m.int, m.reqInt]]) {
    if (isFiniteNum(cur) && isFiniteNum(req) && Number(req) > 0 && Number(cur) < Number(req)) {
      const diff = Number(req) - Number(cur)
      totalAttrDeficit += diff
      attrDeficitParts.push(`${label} ${Math.floor(Number(cur))}/${Math.ceil(Number(req))}`)
    }
  }
  if (totalAttrDeficit > 0) {
    const pen = Math.min(45, 22 + totalAttrDeficit * 0.4)
    viabilityPenaltySum += pen
    addFinding(blockers, {
      code: 'ATTR_DEFICIT',
      pillar: 'resources',
      title: '角色属性不满足装备或宝石需求',
      detail: attrDeficitParts.join('；'),
      impactPoints: Number(pen.toFixed(2))
    })
  }

  // B2 + B3 Unified Monotonic Resource Continuum (Fixes -45 -> 0 cliff & respects manaUnreservedKnown=false!)
  const effCastPoolKnown = Boolean(m.bloodMagic)
    ? (isFiniteNum(m.effectiveCastPool) || isFiniteNum(m.lifeUnreserved) || isFiniteNum(m.life))
    : (hasEB ? (manaUnresKnown || isFiniteNum(m.energyShield)) : manaUnresKnown)
  const effCastPool = effCastPoolKnown
    ? (isFiniteNum(m.effectiveCastPool) && (Boolean(m.bloodMagic) || manaUnresKnown)
        ? Number(m.effectiveCastPool)
        : (m.bloodMagic ? lifeUnres : (hasEB ? (manaUnresKnown ? manaUnres : 0) + esVal : manaUnres)))
    : undefined
  const mainCost = Math.max(0, num(m.manaCost, 0))
  const auxMaxCost = Math.max(mainCost, num(m.maxActiveSkillManaCost, 0))
  const resContinuum = evaluateUnifiedResourceContinuum({
    bloodMagic: Boolean(m.bloodMagic),
    mana: m.mana,
    manaUnreserved: manaUnresKnown ? m.manaUnreserved : undefined,
    effCastPool,
    mainCost
  })
  if (resContinuum.unifiedBlockerPenalty > 0) {
    viabilityPenaltySum += resContinuum.unifiedBlockerPenalty
  }
  if (resContinuum.overReserved) {
    addFinding(blockers, {
      code: 'MANA_OVER_RESERVED',
      pillar: 'resources',
      title: `魔力保留溢出（剩余 ${Math.round(Number(m.manaUnreserved))}）`,
      detail: resContinuum.uncastable
        ? `已启用光环超过 100% 魔力上限，且当前可用施法资源低于主技能消耗（${Math.round(effCastPool)} < ${Math.round(mainCost)}）。`
        : '已启用光环超过 100% 魔力上限，实战无法同时开启全部光环。',
      impactPoints: Number(resContinuum.unifiedBlockerPenalty.toFixed(2))
    })
  }
  if (resContinuum.uncastable && !resContinuum.overReserved) {
    addFinding(blockers, {
      code: 'SKILL_UNCASTABLE',
      pillar: 'resources',
      title: `可用施法资源低于主技能消耗（${Math.round(effCastPool)} < ${Math.round(mainCost)}）`,
      detail: '实战将无法正常施放核心主力技能。',
      impactPoints: Number(resContinuum.unifiedBlockerPenalty.toFixed(2))
    })
  } else if (!m.bloodMagic && !resContinuum.overReserved && !resContinuum.uncastable && auxMaxCost > mainCost && effCastPoolKnown && effCastPool < auxMaxCost) {
    addFinding(opportunities, {
      code: 'AUX_SKILL_MANA_TIGHT',
      pillar: 'resources',
      title: `部分辅助技能估算蓝耗（${Math.round(auxMaxCost)}）高于当前可用施法池（${Math.round(effCastPool)}）`,
      detail: '若该技能属于元素使自动重召魔像、进图前预开技能或由触发/活栓支付，可安全忽略。'
    })
  }

  // B4. Non-Exempt Elemental Resistance Below min(75, resMax)
  const eleKeys = ['fire', 'cold', 'lightning']
  let eleGapSum = 0
  const eleBlockerParts = []
  const eleMaxCapOppParts = []
  const dotExposedElements = []

  for (const key of eleKeys) {
    const el = elements[key]
    const rawRes = isFiniteNum(m[`${key}Res`]) ? Number(m[`${key}Res`]) : el.value
    if (el.exempt) {
      addFinding(exemptions, {
        code: `RES_EXEMPT_${key.toUpperCase()}`,
        pillar: 'survivability',
        title: `${el.nameZh}击中抗性已豁免（${el.badgeText || '机制豁免'}）`,
        detail: el.exemptionReason || '该元素击中伤害已通过机制豁免或 100% 转移。'
      })
      const luaDotRow = m.defenseMechanics?.damageShift?.dot?.[key]
      const dotSelfPct = luaDotRow ? num(luaDotRow[key], 100) : (key === 'lightning' && flags.doryaniPrototype ? 100 : 0)
      if ((key === 'lightning' && flags.doryaniPrototype && rawRes < 50) || (luaDotRow && dotSelfPct > 1 && rawRes < 50)) {
        dotExposedElements.push({ key, shortZh: el.shortZh, res: rawRes, dotSelfPct })
      }
      continue
    }
    if (!isFiniteNum(m[`${key}Res`])) continue
    const reqFloor = Math.min(75, el.max)
    if (rawRes < reqFloor - 0.1) {
      const gap = reqFloor - rawRes
      eleGapSum += gap
      eleBlockerParts.push(`${el.shortZh} ${Math.round(rawRes)}% / ${reqFloor}%`)
    } else if (rawRes < el.max - 0.1 && el.max > 75) {
      eleMaxCapOppParts.push(`${el.shortZh} ${Math.round(rawRes)}% / 上限 ${el.max}%（再补 ${Math.ceil(el.max - rawRes)}% 吃满最大抗）`)
    }
  }

  if (eleGapSum > 0) {
    const pen = Math.min(68, 17 * Math.log1p(eleGapSum / 5.5))
    viabilityPenaltySum += pen
    addFinding(blockers, {
      code: 'ELE_RES_BELOW_75',
      pillar: 'survivability',
      title: '元素抗性未达基础满抗线',
      detail: `${eleBlockerParts.join('；')}（总缺口 ${Math.round(eleGapSum)}%）`,
      impactPoints: Number(pen.toFixed(2))
    })
  }
  if (eleMaxCapOppParts.length > 0) {
    addFinding(opportunities, {
      code: 'ELE_MAX_RES_HEADROOM',
      pillar: 'survivability',
      title: '已突破 75% 最大元素抗性，可补满吃尽减伤收益',
      detail: eleMaxCapOppParts.join('；')
    })
  }
  if (dotExposedElements.length > 0) {
    addFinding(defects, {
      code: 'ELEMENTAL_DOT_EXPOSED',
      pillar: 'survivability',
      title: `存在击中豁免但持续伤害暴露风险（${dotExposedElements.map(d => `${d.shortZh} ${Math.round(d.res)}%`).join('；')}）`,
      detail: '护甲或仅限击中转伤无法减免元素持续伤害（如塑界者光束、吸蓝环、地面电持续），请留意走位或转伤覆盖。'
    })
  }

  // B5. Divine Flesh Chaos Res Below min(75, chaosMax)
  const chaosEl = elements.chaos
  if (flags.divineFlesh && !chaosEl.exempt && isFiniteNum(m.chaosRes)) {
    const reqChaos = Math.min(75, chaosEl.max)
    const cVal = Number(m.chaosRes)
    if (cVal < reqChaos - 0.1) {
      const gap = reqChaos - cVal
      const pen = Math.min(48, 15 * Math.log1p(gap / 6))
      viabilityPenaltySum += pen
      addFinding(blockers, {
        code: 'DIVINE_FLESH_CHAOS_UNCAP',
        pillar: 'survivability',
        title: `神圣血肉下混沌抗性未达基础满抗（${Math.round(cVal)}% / ${reqChaos}%）`,
        detail: '50% 元素伤害转由混沌抗性承接，缺混抗会放大全元素承伤。',
        impactPoints: Number(pen.toFixed(2))
      })
    } else if (cVal < chaosEl.max - 0.1 && chaosEl.max > 75) {
      addFinding(opportunities, {
        code: 'DIVINE_FLESH_MAX_CHAOS_HEADROOM',
        pillar: 'survivability',
        title: `神圣血肉混沌抗性可进一步吃满上限（${Math.round(cVal)}% / ${chaosEl.max}%）`,
        detail: `再补 ${Math.ceil(chaosEl.max - cVal)}% 混沌抗性即可吃满最大混抗。`
      })
    }
  }

  // B6. Severe Uncovered Self-Burn Net Degen
  if (unifiedNetRegen !== null && unifiedNetRegen < -20) {
    const absDegen = Math.abs(unifiedNetRegen)
    const degenRatio = absDegen / Math.max(stage.poolTarget, primaryPool)
    const coveredBySpecial = specialRec.hasAgnostic || specialRec.hasEternalYouth || specialRec.hasDissolution || specialRec.hasTaintedPact
    if (specialRec.hasSelfBurn && !coveredBySpecial && absDegen > Math.max(50, stage.poolTarget * 0.015)) {
      const pen = Math.min(42, 16 + degenRatio * 220)
      viabilityPenaltySum += pen
      addFinding(blockers, {
        code: 'SELF_BURN_UNCOVERED',
        pillar: 'recovery',
        title: `常驻自伤净秒回为负（${Math.round(unifiedNetRegen)}/s）`,
        detail: '正火/自伤光环在当前抗性与回复下处于持续失血/失盾状态。',
        impactPoints: Number(pen.toFixed(2))
      })
    }
  }

  // B7. Completely Non-Functional Offense
  const isMercUnconfigured = mercProfile.isMercenaryCarryArchetype && mercProfile.needsMercenaryConfig
  const hasDpsField = isFiniteNum(m.primaryDps)
  if (hasDpsField && Number(m.primaryDps) <= 100 && !isMercUnconfigured) {
    viabilityPenaltySum += 28
    const ksLowerSet = new Set((m.allocatedKeystones || []).map(k => String(k || '').trim().toLowerCase()))
    const mainGroupObj = (snapshot?.skills || []).find(g => g && g.isMain)
      || (snapshot?.skills || []).find(g => g && Number(g.index) === Number(snapshot?.summary?.mainSocketGroup))
    const hasAuthoritativeProxy =
      typeof m.mainSkillIsProxy === 'boolean' ||
      typeof m.isTotemSkill === 'boolean' ||
      typeof m.isTrapSkill === 'boolean' ||
      typeof m.isMineSkill === 'boolean'
    let mainSkillUsesProxy = false
    if (hasAuthoritativeProxy) {
      mainSkillUsesProxy =
        m.mainSkillIsProxy === true ||
        m.isTotemSkill === true ||
        m.isTrapSkill === true ||
        m.isMineSkill === true
    } else {
      const mainSkillSelfText = `${snapshot?.summary?.mainSkillName || ''} ${mainGroupObj?.activeSkillName || ''}`
      const enabledSupportGems = (mainGroupObj?.gems || []).filter(g => g && g.enabled !== false && g.isSupport === true)
      const legacyUntypedSupportGems = (mainGroupObj?.gems || []).filter(g => g && g.enabled !== false && g.isSupport === undefined)
      const supportText = enabledSupportGems.map(g => g.name || '').join(' ')
      const legacyProxySupportText = legacyUntypedSupportGems.map(g => g.name || '').join(' ')
      mainSkillUsesProxy =
        /\b(?:totem|ballista|trap|mine)\b/i.test(`${mainSkillSelfText} ${supportText}`) ||
        /\b(?:spell totem|ballista totem|ranged attack totem|trap|blastchain mine|high-impact mine|remote mine|locus mine)(?:\s+support)?\b/i.test(legacyProxySupportText)
    }
    let noDpsDetail = '主技能组可能未正确装配、未勾选或处于失效状态，请核对主技能选择。'
    const hasFireOutput =
      Number(m.fireHitAverage) > 0 ||
      Number(m.fireDotDps) > 0 ||
      Number(m.igniteDps) > 0
    if (
      ksLowerSet.has('ancestral bond') &&
      m.isMinionSkill !== true &&
      !mainSkillUsesProxy
    ) {
      noDpsDetail = '检测到基石「先祖魂约（Ancestral Bond：自身技能无法造成伤害）」处于生效状态，但当前主技能组未启用图腾/陷阱/地雷辅助，请核对法术图腾等辅助宝石或主技能选择。'
    } else if (mech.avatarOfFire && !hasFireOutput) {
      noDpsDetail = '检测到基石「火之化身（Avatar of Fire：仅能造成火焰伤害）」处于生效状态，导致非火焰伤害全部归零；请检查技能伤害类型或转火比例，或确认是否误点了火之化身。'
    } else if (ksLowerSet.has('voracious flame') && !hasFireOutput) {
      noDpsDetail = '检测到基石「吞噬烈焰（Voracious Flame：无法造成非火焰伤害）」处于生效状态，导致非火焰伤害归零；若使用好战的信仰（Militant Faith）等永恒珠宝转化该基石，请核对珠宝槽位、范围（Radius）与词缀是否被 PoB 正确解析。'
    } else if (mech.dealNoDamage && (mech.dealNoDamage.physical || mech.dealNoDamage.fire || mech.dealNoDamage.cold || mech.dealNoDamage.lightning || mech.dealNoDamage.chaos)) {
      const blockedTypes = Object.entries(mech.dealNoDamage).filter(([, v]) => v).map(([k]) => ({ physical: '物理', fire: '火焰', cold: '冰霜', lightning: '闪电', chaos: '混沌' }[k] || k))
      noDpsDetail = `检测到装备/辅助存在伤害禁止限制（无法造成${blockedTypes.join('/')}伤害，如残暴辅助或专属暗金词缀），导致当前主技能伤害归零，请检查辅助宝石与装备词缀冲突。`
    }
    addFinding(blockers, {
      code: 'NO_EFFECTIVE_DPS',
      pillar: 'offense',
      title: `未检测到有效主力输出（当前 DPS ${Math.round(Number(m.primaryDps))}）`,
      detail: noDpsDetail,
      impactPoints: 28
    })
  }

  // =========================================================================
  // Pillar 1: Survivability & Mitigation (45 pts)
  // =========================================================================
  const survItems = []

  // 1a. Elemental Resistance (weight 10)
  const checkedEleKeys = eleKeys.filter(k => !elements[k].exempt)
  const knownEleKeys = checkedEleKeys.filter(k => isFiniteNum(m[`${k}Res`]))
  if (checkedEleKeys.length === 0) {
    survItems.push({ id: 'eleRes', weight: 10, status: 'exempt', score01: 1 })
  } else if (knownEleKeys.length === 0) {
    survItems.push({ id: 'eleRes', weight: 10, status: 'unknown', score01: null })
  } else {
    let minEleScore = 1.0
    const lowOvercapNotes = []
    for (const k of knownEleKeys) {
      const el = elements[k]
      const reqFloor = Math.min(75, el.max)
      const activeVal = Number(m[`${k}Res`])
      let s
      if (activeVal < reqFloor) {
        const deficit = reqFloor - activeVal
        s = 0.90 * Math.exp(-deficit / 35)
      } else {
        const hasOver = el.hasOverCap && !el.overrideFixed
        const effectiveOvercap = flags.curseImmune
          ? 25
          : (hasOver ? Math.max(0, (activeVal + el.overCap) - reqFloor) : 15)
        s = 0.90 + 0.10 * clamp(effectiveOvercap / 20, 0, 1)
        if (!flags.curseImmune && hasOver && effectiveOvercap < 15) {
          lowOvercapNotes.push(`${el.shortZh}溢出 +${Math.round(effectiveOvercap)}%`)
        }
      }
      minEleScore = Math.min(minEleScore, s)
    }
    if (lowOvercapNotes.length > 0 && eleGapSum <= 0) {
      addFinding(opportunities, {
        code: 'ELE_OVERCAP_THIN',
        pillar: 'survivability',
        title: '元素抗性溢出余量偏薄（防诅咒/曝晒建议留 15%+）',
        detail: lowOvercapNotes.join('；')
      })
    }
    survItems.push({ id: 'eleRes', weight: 10, status: 'applicable', score01: minEleScore })
  }

  // 1b. Chaos Resistance (weight 6)
  if (isCi || chaosEl.exempt) {
    addFinding(exemptions, {
      code: 'CHAOS_RES_EXEMPT',
      pillar: 'survivability',
      title: `混沌抗性已豁免（${chaosEl.badgeText || '机制豁免'}）`,
      detail: chaosEl.exemptionReason || '混沌伤害已由机制免疫或转接。'
    })
    survItems.push({ id: 'chaosRes', weight: 6, status: 'exempt', score01: 1 })
  } else if (isFiniteNum(m.chaosRes)) {
    const cVal = Number(m.chaosRes)
    const targetC = flags.divineFlesh ? Math.min(75, chaosEl.max) : stage.chaosResTarget
    const dangerC = flags.divineFlesh ? 0 : stage.chaosResDanger
    const fvBonus = (flags.fourthVow && num(m.armour, 0) > 0) ? clamp(num(m.armour, 0) / 35000, 0, 1) * 0.30 : 0
    let cScore
    if (cVal <= dangerC) {
      cScore = 0.45 * clamp((cVal + 60) / Math.max(1, dangerC + 60), 0.05, 1)
    } else if (cVal <= targetC) {
      cScore = 0.45 + 0.47 * ((cVal - dangerC) / Math.max(1, targetC - dangerC))
    } else {
      cScore = 0.92 + 0.08 * clamp((cVal - targetC) / Math.max(1, 75 - targetC), 0, 1)
    }
    cScore = clamp(cScore + fvBonus * (1 - cScore), 0, 1)
    if (cVal < 0 && stage.id !== 'campaign') {
      addFinding(defects, {
        code: 'CHAOS_RES_NEGATIVE',
        pillar: 'survivability',
        title: `混沌抗性为负（${Math.round(cVal)}%）`,
        detail: flags.chaosDoesNotBypassES
          ? '虽有防穿盾机制，但负混抗仍会导致护盾被混沌伤害快速击穿。'
          : '高阶地图与终局环境混沌伤害极易瞬秒负混抗角色。'
      })
    } else if (cVal < targetC - 0.1 && !flags.divineFlesh && !(flags.fourthVow && num(m.armour, 0) >= 25000)) {
      addFinding(defects, {
        code: 'CHAOS_RES_LOW',
        pillar: 'survivability',
        title: `混沌抗性偏低（${Math.round(cVal)}%，当前口径建议 ≥ ${Math.round(targetC)}%）`,
        detail: '补高混沌抗性可显著降低毒伤与混沌爆发猝死率。'
      })
    }
    survItems.push({ id: 'chaosRes', weight: 6, status: 'applicable', score01: cScore })
  } else {
    survItems.push({ id: 'chaosRes', weight: 6, status: 'unknown', score01: null })
  }

  // 1c. Shift-Aware Resistance-Normalized MaxHit (Phys 9 + Ele 7 + Chaos 4 = 20)
  if (isFiniteNum(m.physMaxHit)) {
    const pHit = Math.max(0, Number(m.physMaxHit))
    const pScore = smoothRatioScore(pHit, stage.physMaxHit.low, stage.physMaxHit.target, stage.physMaxHit.high)
    if (pHit < stage.physMaxHit.low) {
      addFinding(defects, {
        code: 'PHYS_MAX_HIT_LOW',
        pillar: 'survivability',
        title: `物理单次最大承伤偏低（${Math.round(pHit).toLocaleString()}）`,
        detail: `${stage.labelZh}建议物理一击线 ≥ ${Math.round(stage.physMaxHit.target).toLocaleString()}（警戒线 ${Math.round(stage.physMaxHit.low).toLocaleString()}）。`
      })
    }
    survItems.push({ id: 'physMaxHit', weight: 9, status: 'applicable', score01: pScore })
  } else {
    survItems.push({ id: 'physMaxHit', weight: 9, status: 'unknown', score01: null })
  }

  const eleHitVals = []
  const rawLowEleHits = []
  for (const k of eleKeys) {
    const el = elements[k]
    if (el.exempt || m[`${k}MaxHitInfinite`]) continue
    const rawH = m[`${k}MaxHit`]
    if (!isFiniteNum(rawH)) continue
    const rawNum = Math.max(0, Number(rawH))
    const resVal = isFiniteNum(m[`${k}Res`]) ? Number(m[`${k}Res`]) : el.value
    const reqFloor = Math.min(75, el.max)
    const normH = normalizeMaxHitForResistance(rawNum, k, resVal, reqFloor, m, flags, corpus)
    eleHitVals.push(normH)
    if (rawNum < stage.eleMaxHit.low && resVal >= reqFloor) {
      rawLowEleHits.push(`${el.shortZh.replace('抗', '')} ${Math.round(rawNum).toLocaleString()}`)
    }
  }
  if (eleHitVals.length > 0) {
    const minNormEleHit = Math.min(...eleHitVals)
    const eScore = smoothRatioScore(minNormEleHit, stage.eleMaxHit.low, stage.eleMaxHit.target, stage.eleMaxHit.high)
    if (rawLowEleHits.length > 0) {
      addFinding(defects, {
        code: 'ELE_MAX_HIT_LOW',
        pillar: 'survivability',
        title: `元素单次最大承伤偏低（${rawLowEleHits.join(' / ')}）`,
        detail: `${stage.labelZh}建议元素一击线 ≥ ${Math.round(stage.eleMaxHit.target).toLocaleString()}。`
      })
    }
    survItems.push({ id: 'eleMaxHit', weight: 7, status: 'applicable', score01: eScore })
  } else if (checkedEleKeys.length === 0) {
    survItems.push({ id: 'eleMaxHit', weight: 7, status: 'exempt', score01: 1 })
  } else {
    survItems.push({ id: 'eleMaxHit', weight: 7, status: 'unknown', score01: null })
  }

  if (isCi || chaosEl.exempt || m.chaosMaxHitInfinite) {
    survItems.push({ id: 'chaosMaxHit', weight: 4, status: 'exempt', score01: 1 })
  } else if (isFiniteNum(m.chaosMaxHit)) {
    const rawC = Math.max(0, Number(m.chaosMaxHit))
    const cRes = isFiniteNum(m.chaosRes) ? Number(m.chaosRes) : 0
    const normC = normalizeMaxHitForResistance(rawC, 'chaos', cRes, 0, m, flags, corpus)
    const cmScore = smoothRatioScore(normC, stage.chaosMaxHit.low, stage.chaosMaxHit.target, stage.chaosMaxHit.high)
    if (rawC < stage.chaosMaxHit.low && cRes >= 0) {
      addFinding(defects, {
        code: 'CHAOS_MAX_HIT_LOW',
        pillar: 'survivability',
        title: `混沌单次最大承伤偏低（${Math.round(rawC).toLocaleString()}）`,
        detail: `${stage.labelZh}建议混沌一击线 ≥ ${Math.round(stage.chaosMaxHit.target).toLocaleString()}。`
      })
    }
    survItems.push({ id: 'chaosMaxHit', weight: 4, status: 'applicable', score01: cmScore })
  } else {
    survItems.push({ id: 'chaosMaxHit', weight: 4, status: 'unknown', score01: null })
  }

  if (flags.doryaniPrototype && isFiniteNum(m.armour) && Number(m.armour) < 25000) {
    addFinding(defects, {
      code: 'DORYANI_LOW_ARMOUR',
      pillar: 'survivability',
      title: `多里亚尼原型护甲偏低（${Math.round(Number(m.armour)).toLocaleString()}）`,
      detail: '负电抗下依靠护甲承接闪电击中，护甲不足时极易被闪电伤害击穿。'
    })
  }

  // 1d. Archetype Defense Substitution Layers (weight 9) — Top-3 Order Statistics
  const supp = clamp(num(m.spellSuppressionChance, 0), 0, 100)
  const spellDodge = clamp(num(m.spellDodgeChance, 0), 0, 75)
  const lSupp = mech.acrobatics
    ? (0.60 * (spellDodge / 75) + 0.40 * Math.pow(spellDodge / 75, 2))
    : (0.60 * (supp / 100) + 0.40 * Math.pow(supp / 100, 2))

  const atkBlk = clamp(num(m.attackBlockChance, 0), 0, 90)
  const splBlk = clamp(num(m.spellBlockChance, 0), 0, 90)
  const hasBlkRec = specialRec.hasAegis || specialRec.hasRecoverOnBlock
  const rawBlkScore = 0.50 * clamp(atkBlk / 75, 0, 1) + 0.50 * clamp(splBlk / 75, 0, 1)
  const blkMitFactor = mech.glancingBlows
    ? clamp(1 - (Number(mech.blockDamageTakenPct) || 65) / 100, 0.25, 1)
    : 1.0
  const blkRecoveryBoost = hasBlkRec ? (mech.glancingBlows ? 0.32 : 0.12) : 0
  const lBlock = clamp(rawBlkScore * blkMitFactor + blkRecoveryBoost * clamp((atkBlk + splBlk) / 100, 0, 1), 0, 1)

  const avgMaxEle = checkedEleKeys.length > 0
    ? checkedEleKeys.reduce((acc, k) => acc + Math.max(75, elements[k].max), 0) / checkedEleKeys.length
    : Math.max(75, elements.fire.max)
  const lMaxRes = clamp(0.15 + 0.85 * clamp((avgMaxEle - 75) / 15, 0, 1), 0, 1)

  const armourVal = Math.max(0, num(m.armour, 0))
  const luaPhysHitRow = m.defenseMechanics?.damageShift?.hit?.physical
  let physShiftPct = luaPhysHitRow ? clamp(100 - num(luaPhysHitRow.physical, 100), 0, 100) : 0
  if (physShiftPct <= 0) {
    const shiftMatches = [...corpus.matchAll(/(\d+)%\s+of\s+physical\s+damage(?:\s+from\s+hits)?\s+taken\s+as\s+(?:fire|cold|lightning|chaos)/gi)]
    physShiftPct = clamp(shiftMatches.reduce((sum, match) => sum + Number(match[1] || 0), 0), 0, 100)
  }
  const lArmourPhys = flags.transcendence
    ? clamp(physShiftPct / 75, 0, 1)
    : clamp(0.70 * smoothRatioScore(armourVal, 10000, 30000, 60000) + 0.50 * clamp(physShiftPct / 60, 0, 1), 0, 1)

  const evaVal = Math.max(0, num(m.evasion, 0))
  const evaLayerPart = mech.cannotEvade
    ? 0
    : smoothRatioScore(evaVal, 10000, 28000, 55000) * (specialRec.hasGhostDance && !esBypassedForLife ? 1.12 : 1.0)
  const lEvasion = clamp(
    evaLayerPart +
    (wardVal > 0 ? clamp(wardVal / 1800, 0, 1) * (specialRec.hasOlroth ? 0.95 : 0.65) : 0),
    0,
    1
  )

  const lPool = smoothRatioScore(primaryPool, stage.poolTarget * 0.65, stage.poolTarget * 1.15, stage.poolTarget * 1.85)

  const layerScores = [
    { id: 'suppression', label: mech.acrobatics ? '法术躲避' : '法术压制', score: lSupp },
    { id: 'block', label: '双格挡', score: lBlock },
    { id: 'maxRes', label: '高最大抗性', score: lMaxRes },
    { id: 'armourPhys', label: '护甲/物转', score: lArmourPhys },
    { id: 'evasionWard', label: '闪避/鬼舞/结界', score: lEvasion },
    { id: 'deepPool', label: '高血/盾池深度', score: lPool }
  ].sort((a, b) => b.score - a.score)

  const defenseLayerScore = 0.48 * layerScores[0].score + 0.34 * layerScores[1].score + 0.18 * layerScores[2].score
  let finalLayerScore = flags.doryaniPrototype
    ? Math.min(defenseLayerScore, 0.35 + 0.65 * smoothRatioScore(armourVal, 15000, 35000, 60000))
    : defenseLayerScore
  if (dotExposedElements.length > 0) {
    const worstDotRes = Math.min(...dotExposedElements.map(d => d.res))
    const dotFactor = clamp(1 - clamp((50 - worstDotRes) / 250, 0, 1) * 0.15, 0.85, 1.0)
    finalLayerScore *= dotFactor
  }

  survItems.push({ id: 'defenseLayers', weight: 9, status: 'applicable', score01: finalLayerScore })

  if (mech.acrobatics) {
    if (spellDodge < 75) {
      addFinding(opportunities, {
        code: 'SPELL_DODGE_INCOMPLETE',
        pillar: 'survivability',
        title: `移形换影法术躲避未满（${Math.round(spellDodge)}% / 75%）`,
        detail: `距 75% 法术躲避上限还差 ${Math.ceil(75 - spellDodge)}%，建议通过堆叠更多法术压制或法术躲避补满。`
      })
    }
  } else if (supp >= 25 && supp < 100) {
    const hasStrongAltSpellDef = splBlk >= 45 || avgMaxEle >= 82 || defensiveEsPool >= 8500
    if (!hasStrongAltSpellDef) {
      addFinding(opportunities, {
        code: 'SUPPRESSION_INCOMPLETE',
        pillar: 'survivability',
        title: `法术压制未满（${Math.round(supp)}%，距 100% 还差 ${Math.ceil(100 - supp)}%）`,
        detail: '补满 100% 法术压制可将法术承伤稳定减半，消除未压制时的随机爆发风险。'
      })
    }
  }

  const hasFreeze = Boolean(m.freezeImmune || num(m.freezeAvoidChance, 0) >= 100 || m.actionSpeedCannotBeSlowed || /purity of elements|arctic armour|unstoppable|one step ahead|cannot be frozen|dream fragments/i.test(corpus))
  const hasCb = Boolean(m.corruptedBloodImmune || /corrupted blood cannot be inflicted|immune to corrupted blood|staunching|alleviation|assuaging/i.test(corpus))
  if (stage.id === 'red_maps' || stage.id === 'endgame') {
    if (!hasFreeze) {
      addFinding(unknowns, {
        code: 'FREEZE_IMMUNITY_UNVERIFIED',
        pillar: 'survivability',
        title: '未在 PoB 中检出常驻免冻来源（若已启用惊海之王万神殿可忽略）',
        detail: 'PoB 导出快照不包含游戏内万神殿状态，故不扣分，仅提示核对。'
      })
    }
    if (!hasCb) {
      addFinding(opportunities, {
        code: 'CB_IMMUNITY_MISSING',
        pillar: 'survivability',
        title: '建议配置腐化之血（CB）免疫或解流血药水',
        detail: '可通过腐化珠宝基底、防护专精或药水后缀低成本解决。'
      })
    }
  }

  // 1e. Permanent / Critical Minion Survivability (conditional: ONLY active when protected minions are known;
  //     0 impact on non-minion builds, temporary/undamagable/MI minions, or legacy online snapshots!)
  const resolveProtectedMinionsForHealth = () => {
    const out = []
    const seen = new Set()
    const list = Array.isArray(snapshot?.minionSurvivalList) ? snapshot.minionSurvivalList : []
    for (const item of list) {
      if (
        item &&
        item.known === true &&
        item.protected === true &&
        item.hasMinionInstability !== true &&
        item.tier !== 'exempt' &&
        item.tier !== 'temporary' &&
        item.tier !== 'auto_resummon' &&
        item.tier !== 'utility_golem'
      ) {
        const k = item.key || item.skillName || String(out.length)
        if (!seen.has(k)) {
          seen.add(k)
          out.push(item)
        }
      }
    }
    if (
      out.length === 0 &&
      m.minionSurvivalKnown === true &&
      m.minionSurvivalProtected === true &&
      m.hasMinionInstability !== true &&
      m.minionSurvivalTier !== 'exempt' &&
      m.minionSurvivalTier !== 'temporary' &&
      m.minionSurvivalTier !== 'auto_resummon' &&
      m.minionSurvivalTier !== 'utility_golem'
    ) {
      out.push({
        key: 'main',
        skillName: snapshot?.summary?.mainSkillName || '',
        skillNameZh: snapshot?.summary?.mainSkillNameZh || snapshot?.summary?.mainSkillName || '主力召唤物',
        isMain: true,
        tier: m.minionSurvivalTier || 'permanent',
        protected: true,
        known: true,
        life: num(m.minionLife, 0),
        energyShield: num(m.minionEnergyShield, 0),
        ehp: num(m.minionEhp, 0),
        physMaxHit: num(m.minionPhysMaxHit, 0),
        fireRes: num(m.minionFireRes, 0),
        fireResMax: num(m.minionFireResMax, 75),
        coldRes: num(m.minionColdRes, 0),
        coldResMax: num(m.minionColdResMax, 75),
        lightningRes: num(m.minionLightningRes, 0),
        lightningResMax: num(m.minionLightningResMax, 75),
        chaosRes: num(m.minionChaosRes, 0),
        chaosResMax: num(m.minionChaosResMax, 75)
      })
    }
    return out
  }

  const protectedMinions = resolveProtectedMinionsForHealth()
  if (protectedMinions.length > 0) {
    const mPoolTargets = stage.id === 'campaign'
      ? { low: 2200, target: 4500, high: 8000 }
      : (stage.id === 'early_maps'
          ? { low: 6000, target: 11000, high: 20000 }
          : (stage.id === 'red_maps'
              ? { low: 10000, target: 18000, high: 32000 }
              : { low: 12000, target: 22000, high: 42000 }))
    const mPhysTargets = stage.id === 'campaign'
      ? { low: 3000, target: 6000, high: 12000 }
      : (stage.id === 'early_maps'
          ? { low: 8000, target: 14000, high: 26000 }
          : (stage.id === 'red_maps'
              ? { low: 13000, target: 22000, high: 40000 }
              : { low: 15000, target: 28000, high: 52000 }))

    let worstMinionScore = 1.0
    let maxMinionEleGap = 0
    const mEleParts = []
    const mNegChaosParts = []
    const mFragileParts = []

    for (const mn of protectedMinions) {
      const mLabel = mn.skillNameZh || mn.skillName || '召唤物'
      const fMax = Math.min(75, num(mn.fireResMax, 75))
      const cMax = Math.min(75, num(mn.coldResMax, 75))
      const lMax = Math.min(75, num(mn.lightningResMax, 75))
      const fVal = num(mn.fireRes, 0)
      const cVal = num(mn.coldRes, 0)
      const lVal = num(mn.lightningRes, 0)
      const gaps = [
        ['火', Math.max(0, fMax - fVal), fVal, fMax],
        ['冰', Math.max(0, cMax - cVal), cVal, cMax],
        ['闪', Math.max(0, lMax - lVal), lVal, lMax]
      ]
      let worstElGap = 0
      const thisMissing = []
      for (const [zh, g, v, mx] of gaps) {
        if (g > 0.5) {
          worstElGap = Math.max(worstElGap, g)
          thisMissing.push(`${zh}${Math.round(v)}/${Math.round(mx)}%`)
        }
      }
      if (worstElGap > 0) {
        maxMinionEleGap = Math.max(maxMinionEleGap, worstElGap)
        mEleParts.push(`${mLabel}（${thisMissing.join('/')}）`)
      }
      const eleS = worstElGap > 0 ? (0.90 * Math.exp(-worstElGap / 30)) : 1.0

      const chVal = num(mn.chaosRes, 0)
      const chaosS = chVal <= 0
        ? (0.45 * clamp((chVal + 60) / 60, 0.05, 1))
        : (0.45 + 0.55 * clamp(chVal / 40, 0, 1))
      if (chVal < 0 && stage.id !== 'campaign') {
        mNegChaosParts.push(`${mLabel} ${Math.round(chVal)}%`)
      }

      const mPool = Math.max(0, num(mn.life, 0)) + Math.max(0, num(mn.energyShield, 0))
      const mPhys = Math.max(0, num(mn.physMaxHit, 0))
      const poolS = smoothRatioScore(mPool, mPoolTargets.low, mPoolTargets.target, mPoolTargets.high)
      const physS = mPhys > 0 ? smoothRatioScore(mPhys, mPhysTargets.low, mPhysTargets.target, mPhysTargets.high) : poolS
      if (stage.id !== 'campaign' && (mPool < mPoolTargets.low || (mPhys > 0 && mPhys < mPhysTargets.low))) {
        mFragileParts.push(`${mLabel}（血盾 ${Math.round(mPool).toLocaleString()}）`)
      }

      const thisScore = 0.45 * eleS + 0.20 * chaosS + 0.35 * (0.5 * poolS + 0.5 * physS)
      worstMinionScore = Math.min(worstMinionScore, thisScore)
    }

    if (maxMinionEleGap > 0) {
      const mPen = Math.min(32, 10 * Math.log1p(maxMinionEleGap / 6))
      viabilityPenaltySum += mPen
      addFinding(blockers, {
        code: 'MINION_ELE_RES_UNCAP',
        pillar: 'survivability',
        title: '常驻召唤物元素抗性未满',
        detail: `${mEleParts.join('；')}（最大缺口 ${Math.round(maxMinionEleGap)}%）`,
        impactPoints: Number(mPen.toFixed(2))
      })
    }
    if (mNegChaosParts.length > 0) {
      addFinding(defects, {
        code: 'MINION_CHAOS_RES_NEGATIVE',
        pillar: 'survivability',
        title: `常驻召唤物混沌抗性为负（${mNegChaosParts.join('；')}）`,
        detail: '负混抗常驻召唤物在毒伤与混沌爆发环境下极易暴毙。'
      })
    }
    if (mFragileParts.length > 0) {
      addFinding(defects, {
        code: 'MINION_SURVIVAL_FRAGILE',
        pillar: 'survivability',
        title: `常驻召唤物承伤偏脆（${mFragileParts.join('；')}）`,
        detail: '建议提升召唤宝石等级、补充召唤物最大生命天赋或肉盾/召唤物生命辅助。'
      })
    }

    survItems.push({ id: 'minionSurvival', weight: 8, status: 'applicable', score01: worstMinionScore })
  }

  const survAgg = aggregateWeightedItems(survItems)

  // =========================================================================
  // Pillar 2: Recovery & Sustain (20 pts) — Smooth, Zero Mode-Switch, EB-aware!
  // =========================================================================
  const recItems = []
  const hasLifeLeechPos = isFiniteNum(m.lifeLeechRate) && Number(m.lifeLeechRate) > 0
  const hasEsLeechOrRechargePos = (isFiniteNum(m.esLeechRate) && Number(m.esLeechRate) > 0)
    || (isFiniteNum(m.energyShieldRecharge) && Number(m.energyShieldRecharge) > 0)
  // Respect explicit netLifeRegenKnown / netEsRegenKnown: unknown placeholder 0 must NOT
  // masquerade as known zero recovery! Effective zero (known=true, value=0) still evaluates normally.
  const hasLifeRecData = hasNetLife || (m.netLifeRegenKnown !== false && isFiniteNum(m.lifeLeechRate)) || hasLifeLeechPos
  const hasEsRecData = hasNetEs || (m.netEsRegenKnown !== false && (isFiniteNum(m.esLeechRate) || isFiniteNum(m.energyShieldRecharge))) || hasEsLeechOrRechargePos
  const hasAnyRecData = isCi
    ? hasEsRecData
    : (hasEB && !hasMoM ? hasLifeRecData : (hasLifeRecData || hasEsRecData))

  let recoveryBreakdown = null
  if (hasAnyRecData) {
    const baseLeechWeight = scenario === 'pinnacle' ? 0.85 : 0.95
    const lifeLeechWeight = specialRec.hasOverleechLife ? Math.min(1.0, baseLeechWeight + 0.10) : baseLeechWeight
    const esLeechWeight = specialRec.hasOverleechEs ? Math.min(1.0, baseLeechWeight + 0.10) : baseLeechWeight
    const rechargeWeight = (specialRec.hasWickedWard || specialRec.hasGhostDance) ? 0.75 : 0.45
    const esRechargeContrib = Math.max(0, num(m.energyShieldRecharge, 0)) * rechargeWeight

    // Under Eternal Youth, ES Recharge applies to Life instead of ES!
    const rawUncondLife = (hasNetLife ? Math.max(0, Number(m.netLifeRegen)) : 0) + (specialRec.hasEternalYouth ? esRechargeContrib : 0)
    const rawCondLife = Math.max(0, num(m.lifeLeechRate, 0)) * lifeLeechWeight

    const rawUncondEs = (hasNetEs ? Math.max(0, Number(m.netEsRegen)) : 0) + (specialRec.hasEternalYouth ? 0 : esRechargeContrib)
    const rawCondEs = Math.max(0, num(m.esLeechRate, 0)) * esLeechWeight

    const rawUncondMana = Math.max(0, num(m.netManaRegen, 0)) * 0.55
    const rawCondMana = Math.max(0, num(m.manaLeechRate, 0)) * baseLeechWeight * 0.55

    const lifeCap = isCi ? 0 : effectiveLifePool * 0.45
    const esCap = defensiveEsPool * 0.45 // 0 when EB / The Agnostic / Divine Flesh!
    const momCap = hasMoM ? momBufferPool * 0.45 : 0

    // Under EB + MoM, ES recovery replenishes the MoM buffer; under EB without MoM, ES recovery is mana-sustain only!
    const rawUncondMoM = hasMoM ? (rawUncondMana + (hasEB ? rawUncondEs * 0.55 : 0)) : 0
    const rawCondMoM = hasMoM ? (rawCondMana + (hasEB ? rawCondEs * 0.55 : 0)) : 0

    const effLifeTotal = Math.min(rawUncondLife + rawCondLife, lifeCap)
    const effEsTotal = Math.min(rawUncondEs + rawCondEs, esCap)
    const effMoMTotal = Math.min(rawUncondMoM + rawCondMoM, momCap)

    const effLifeUncond = Math.min(rawUncondLife, lifeCap)
    const effEsUncond = Math.min(rawUncondEs, esCap)
    const effMoMUncond = Math.min(rawUncondMoM, momCap)

    let specialUncondRate = 0
    let specialCondRate = 0
    if (specialRec.hasRecoup) specialUncondRate += stage.poolTarget * 0.045
    if (specialRec.hasDissolution) specialUncondRate += stage.poolTarget * 0.15
    if (specialRec.hasOlroth && wardVal > 0) specialUncondRate += wardVal * 0.45

    const blkRamp = clamp((splBlk + atkBlk) / 100, 0, 1)
    if (specialRec.hasAegis && !esBypassedForLife) specialCondRate += stage.poolTarget * 0.14 * blkRamp
    else if (specialRec.hasRecoverOnBlock) specialCondRate += stage.poolTarget * 0.10 * blkRamp
    if (specialRec.hasGhostDance && !esBypassedForLife) specialCondRate += stage.poolTarget * 0.06 * clamp(evaVal / 15000, 0, 1)
    if (specialRec.hasGainOnHit) specialCondRate += stage.poolTarget * 0.055
    if (specialRec.hasAgnostic) specialCondRate += Math.min(Math.max(0, manaUnres) * 0.20, stage.poolTarget * 0.16)
    if (!isCi && !specialRec.hasVaalPact && flasks.some(isLifeFlask)) {
      specialCondRate += Math.min(stage.poolTarget * 0.045, effectiveLifePool * 0.045)
    }

    const unconditionalRate = effLifeUncond + effEsUncond + effMoMUncond + specialUncondRate
    const effRecoveryRate = effLifeTotal + effEsTotal + effMoMTotal + specialUncondRate + specialCondRate
    const conditionalRate = Math.max(0, effRecoveryRate - unconditionalRate)
    const conditionalSharePct = effRecoveryRate > 0 ? Math.round((conditionalRate / effRecoveryRate) * 100) : 0

    recoveryBreakdown = {
      totalRate: Math.round(effRecoveryRate),
      unconditionalRate: Math.round(unconditionalRate),
      conditionalRate: Math.round(conditionalRate),
      conditionalSharePct
    }

    const recTarget = stage.recoveryRateTarget
    const recScore = smoothRatioScore(effRecoveryRate, recTarget * 0.35, recTarget, recTarget * 1.7)
    if (effRecoveryRate < recTarget * 0.40) {
      addFinding(defects, {
        code: 'RECOVERY_WEAK',
        pillar: 'recovery',
        title: `主承伤池回复偏弱（等效约 ${Math.round(effRecoveryRate)}/秒）`,
        detail: `${stage.labelZh}建议主池等效持续回复 ≥ ${Math.round(recTarget)}/秒，建议补充秒回、偷取、格挡回复或充能手段。`
      })
    } else if (
      conditionalSharePct >= 85 &&
      unconditionalRate < recTarget * 0.15 &&
      !specialRec.hasDissolution &&
      !specialRec.hasTaintedPact &&
      !specialRec.hasVaalPact &&
      !specialRec.hasOverleechLife &&
      !specialRec.hasOverleechEs
    ) {
      addFinding(opportunities, {
        code: 'RECOVERY_CONDITIONAL_HEAVY',
        pillar: 'recovery',
        title: `回复高度依赖战斗条件手段（条件占比 ${conditionalSharePct}%）`,
        detail: `常驻回复约 ${Math.round(unconditionalRate)}/秒，战斗条件回复（偷取/击中/格挡/药水）约 ${Math.round(conditionalRate)}/秒，Boss 无目标阶段需留意地面持续伤。`
      })
    }
    recItems.push({ id: 'primaryRecovery', weight: 14, status: 'applicable', score01: recScore })
  } else {
    recItems.push({ id: 'primaryRecovery', weight: 14, status: 'unknown', score01: null })
  }

  // 2b. Unified Net Degen Stability (weight 6)
  if (unifiedNetRegen !== null) {
    if (unifiedNetRegen >= 0) {
      recItems.push({ id: 'degenStability', weight: 6, status: 'applicable', score01: 1.0 })
    } else {
      const absD = Math.abs(unifiedNetRegen)
      const lossRatio = absD / Math.max(stage.poolTarget, primaryPool)
      const leechCover = unifiedLeech > 0 ? clamp(unifiedLeech / Math.max(1, absD), 0, 1.5) : 0
      const exemptSustain = specialRec.hasAgnostic || specialRec.hasEternalYouth || specialRec.hasDissolution || specialRec.hasTaintedPact
      let stabScore
      if (exemptSustain) {
        stabScore = 1.0
      } else if (!specialRec.hasSelfBurn && leechCover >= 1.0) {
        stabScore = clamp(1.0 - Math.max(0, lossRatio - 0.015) * 2.8, 0.72, 1.0)
        if (lossRatio >= 0.04) {
          addFinding(defects, {
            code: 'DOWNTIME_DEGEN_RISK',
            pillar: 'recovery',
            title: `脱战/转阶段存在持续掉血/掉盾（${Math.round(unifiedNetRegen)}/s，战斗期由偷取覆盖）`,
            detail: '无目标可偷取的 Boss 转阶段或跑图空档期主池会持续流失，请留意维持回复或关闭自伤技能。'
          })
        }
      } else {
        stabScore = clamp(Math.exp(-lossRatio * 18), 0.05, 0.95)
        if (absD > 20 && !specialRec.hasSelfBurn) {
          addFinding(defects, {
            code: 'NET_DEGEN_UNCOVERED',
            pillar: 'recovery',
            title: `主承伤池常驻净秒回为负（${Math.round(unifiedNetRegen)}/s）`,
            detail: '当前缺少足够回复或偷取覆盖持续流失。'
          })
        }
      }
      recItems.push({ id: 'degenStability', weight: 6, status: 'applicable', score01: stabScore })
    }
  } else {
    recItems.push({ id: 'degenStability', weight: 6, status: 'unknown', score01: null })
  }

  const recAgg = aggregateWeightedItems(recItems)

  // =========================================================================
  // Pillar 3: Resources & Mechanics (15 pts)
  // =========================================================================
  const resItems = []

  // 3a. Unified Monotonic Reservation & Cast Pool Headroom (weight 7)
  resItems.push({
    id: 'castPool',
    weight: 7,
    status: resContinuum.castPoolStatus,
    score01: resContinuum.castPoolScore01
  })

  // 3b. Sustained Resource Economy (weight 5)
  const mainNameLower = String(snapshot?.summary?.mainSkillName || '').toLowerCase()
  const isIntermittentSkill = /winter orb|blade vortex|brand|totem|ballista|trap|mine|raise |summon |animate |skeleton|zombie|spectre|righteous fire|death's oath|caustic arrow|essence drain|bane|vortex|tempest shield|link$/i.test(mainNameLower)
    || m.activeDpsField === 'MinionDPS'
    || m.activeDpsField === 'TotemDPS'
    || m.isTotemSkill === true
    || m.isTrapSkill === true
    || m.isMineSkill === true
  const castDutyCycle = isIntermittentSkill ? 0.38 : 1.0
  if (m.bloodMagic || mainCost <= 0) {
    resItems.push({ id: 'manaSustain', weight: 5, status: 'exempt', score01: 1 })
  } else if (isFiniteNum(m.speed) && (isFiniteNum(m.netManaRegen) || isFiniteNum(m.manaLeechRate) || hasEB)) {
    const rawRate = Number(m.speed)
    if (rawRate <= 0) {
      resItems.push({ id: 'manaSustain', weight: 5, status: 'applicable', score01: 1.0 })
    } else {
      const rate = Math.min(12, Math.max(0.5, rawRate))
      const spendPerSec = mainCost * rate * castDutyCycle
      const manaSupply = Math.max(0, num(m.netManaRegen, 0)) + Math.max(0, num(m.manaLeechRate, 0))
      const ebSupply = hasEB
        ? Math.max(0, num(m.netEsRegen, 0)) + Math.max(0, num(m.esLeechRate, 0)) + num(m.energyShieldRecharge, 0) * 0.5
        : 0
      const flaskSupply = flasks.some(isManaFlask) ? 140 : 0
      const totalSupply = manaSupply + ebSupply + flaskSupply
      const sustRatio = totalSupply / Math.max(1, spendPerSec)
      const msScore = smoothRatioScore(sustRatio, 0.45, 0.95, 1.30)
      if (sustRatio < 0.70 && spendPerSec >= 35) {
        addFinding(defects, {
          code: 'MANA_SUSTAIN_TIGHT',
          pillar: 'resources',
          title: `持续施法耗蓝偏紧（主技能约 ${Math.round(spendPerSec)}/s vs 回复约 ${Math.round(totalSupply)}/s）`,
          detail: '长时间站桩输出可能出现缺蓝卡手，可通过戒指减蓝耗、蓝偷取或清晰/启迪优化。'
        })
      }
      resItems.push({ id: 'manaSustain', weight: 5, status: 'applicable', score01: msScore })
    }
  } else {
    resItems.push({ id: 'manaSustain', weight: 5, status: 'unknown', score01: null })
  }

  // 3c. Attributes & Curse/Mechanic Integrity (weight 3)
  let mechIntegrityScore = 1.0
  if (totalAttrDeficit > 0) {
    mechIntegrityScore *= clamp(0.45 * Math.exp(-totalAttrDeficit / 40), 0.1, 0.45)
  }
  const curseProf = snapshot?.curseProfile
  if (curseProf && !curseProf.noCurseLimit && Array.isArray(curseProf.activeCurses)) {
    const activeCurses = curseProf.activeCurses
    const activeMarks = activeCurses.filter(c => c.isMark)
    const lim = Math.max(1, Math.floor(num(curseProf.limit || m.curseLimit, 1)))
    if (activeMarks.length >= 2) {
      mechIntegrityScore *= 0.65
      addFinding(defects, {
        code: 'MARK_CONFLICT',
        pillar: 'offense',
        title: `同时启用了 ${activeMarks.length} 个印记技能（互斥顶掉）`,
        detail: '单个敌人最多承受 1 个印记，多余印记无效。'
      })
    } else if (activeCurses.length > lim) {
      const overflowRatio = (activeCurses.length - lim) / activeCurses.length
      mechIntegrityScore *= clamp(1 - overflowRatio * 0.55, 0.45, 0.85)
      addFinding(defects, {
        code: 'CURSE_OVERFLOW',
        pillar: 'offense',
        title: `敌方诅咒数量超出上限（${activeCurses.length} / ${lim}）`,
        detail: '多余诅咒会互相覆盖失效，建议补诅咒上限或精简诅咒。'
      })
    }
  }
  resItems.push({ id: 'mechIntegrity', weight: 3, status: 'applicable', score01: mechIntegrityScore })

  const resAgg = aggregateWeightedItems(resItems)

  // =========================================================================
  // Pillar 4: Offense & Reliability (20 pts: hit=4 / trigger=4 / dps=12)
  // Calibrated hit weight (4 vs 12) limits overlap with PoB hit-scaled primaryDps
  // while preserving combat reliability sensitivity (leech/fortify/crit consistency).
  // =========================================================================
  const offItems = []

  // 4a. Attack Hit Chance (weight 4)
  const hitInfo = detectHitApplicable(snapshot, corpus, mercProfile)
  if (hitInfo.status === 'applicable') {
    const hc = clamp(hitInfo.value, 0, 100)
    const hitScore = hc >= 99.5 ? 1.0 : clamp(Math.pow(hc / 100, 5.5), 0, 0.98)
    if (hc < 99.0) {
      addFinding(defects, {
        code: 'HIT_CHANCE_LOW',
        pillar: 'offense',
        title: `${hitInfo.isMerc ? '佣兵' : ''}攻击命中率未满（${hc.toFixed(1)}%）`,
        detail: '未满 100% 命中会损失击中可靠性（偷取/护体/暴击二次判定），且已同步体现在 PoB 实际 DPS 中。'
      })
    }
    offItems.push({ id: 'hitChance', weight: 4, status: 'applicable', score01: hitScore })
  } else {
    if (hitInfo.status === 'unknown' && !isMercUnconfigured) {
      addFinding(unknowns, {
        code: 'HIT_MODEL_UNVERIFIED',
        pillar: 'offense',
        title: '主技能命中模型待 Lua 显式字段确认（暂不编造命中确定值）',
        detail: hitInfo.unconfirmedHitValue != null && hitInfo.unconfirmedHitValue < 99
          ? `${hitInfo.reason}；面板读取到 hitChance=${hitInfo.unconfirmedHitValue.toFixed(1)}%，若为攻击技能请补齐命中。`
          : hitInfo.reason
      })
    }
    offItems.push({ id: 'hitChance', weight: 4, status: hitInfo.status, score01: null })
  }

  // 4b. Trigger Breakpoint Health (weight 4)
  const tp = m.triggerProfile && typeof m.triggerProfile === 'object' ? m.triggerProfile : null
  if (tp && tp.isApplicable === true && num(tp.triggerRateCap, 0) > 0) {
    const cap = Number(tp.triggerRateCap)
    const actual = num(tp.skillTriggerRate, cap)
    const src = num(tp.effectiveSourceRate, 0)
    const isOver = tp.isOverspeed === true || (src > cap * 1.015 && actual < cap * 0.92)
    const trigScore = isOver ? clamp(actual / cap, 0.25, 0.92) : 1.0
    if (isOver) {
      addFinding(defects, {
        code: 'TRIGGER_OVERSPEED',
        pillar: 'offense',
        title: `触发源攻速超档错帧（${src.toFixed(2)} > 上限 ${cap.toFixed(2)} 次/秒）`,
        detail: `实算触发率跌至 ${actual.toFixed(2)} 次/秒，损失约 ${Math.round((1 - actual / cap) * 100)}% 触发输出。`
      })
    }
    offItems.push({ id: 'triggerBreakpoint', weight: 4, status: 'applicable', score01: trigScore })
  } else {
    offItems.push({ id: 'triggerBreakpoint', weight: 4, status: 'na', score01: null })
  }

  // 4c. Stage-Matched Primary DPS Baseline (weight 12)
  if (isMercUnconfigured) {
    addFinding(unknowns, {
      code: 'MERCENARY_UNCONFIGURED',
      pillar: 'offense',
      title: '检测到佣兵主力输出流派，尚未添加佣兵配置',
      detail: '未配置佣兵前无法评估输出维度，当前健康分基于生存/恢复/资源计算。'
    })
    offItems.push({ id: 'dpsBaseline', weight: 12, status: 'unknown', score01: null })
  } else if (hasDpsField) {
    const targetDps = stage.dpsTarget[scenario]
    const dpsVal = Number(m.primaryDps)
    const dpsScore = smoothWeibullDpsScore(dpsVal, targetDps)
    if (dpsVal > 100 && dpsVal < targetDps * 0.25) {
      addFinding(defects, {
        code: 'DPS_LOW_FOR_STAGE',
        pillar: 'offense',
        title: `当前有效输出相对${stage.labelZh}偏低（${Math.round(dpsVal).toLocaleString()} DPS）`,
        detail: `${scenario === 'pinnacle' ? '终局 Boss' : '常规刷图'}舒适参考基线约 ${(targetDps / 1e4).toFixed(0)} 万+ DPS，输出偏低会拉长战斗时间、间接放大生存压力。`
      })
    }
    offItems.push({ id: 'dpsBaseline', weight: 12, status: 'applicable', score01: dpsScore })
  } else {
    offItems.push({ id: 'dpsBaseline', weight: 12, status: 'unknown', score01: null })
  }

  const offAgg = aggregateWeightedItems(offItems)

  // =========================================================================
  // Non-Penalty Optional Optimization Opportunities (Strictly 0 Deduction!)
  // =========================================================================
  const amulet = slots.find(s => s?.slotName === 'Amulet')
  if (amulet?.equipped && (!amulet.anoints || amulet.anoints.length === 0)) {
    addFinding(opportunities, {
      code: 'AMULET_NO_ANOINT',
      pillar: 'offense',
      title: '项链尚未涂油（Anoint）',
      detail: '确定性低/中成本提升，不影响当前构筑健康度。'
    })
  }
  const mainGroup = skills.find(g => g?.isMain)
  if (mainGroup && !mercProfile.isMercenaryCarryArchetype) {
    const lowGems = (mainGroup.gems || []).filter(g =>
      g && g.enabled && !g.isAwakened && !g.isReservation && !g.isItemGranted &&
      (num(g.level, 20) < num(g.maxLevel, 20) || num(g.quality, 20) < 20)
    )
    if (lowGems.length > 0) {
      addFinding(opportunities, {
        code: 'MAIN_GEMS_INCOMPLETE',
        pillar: 'offense',
        title: `主技能组有 ${lowGems.length} 颗宝石未达满级/20品质`,
        detail: '属于确定性养成提升空间，不计入构筑健康扣分。'
      })
    }
  }
  if (magebloodCount > 0) {
    const unwashed = flasks.filter(f => isUtilityFlask(f) && !f.isUnique).slice(0, magebloodCount).filter(f => {
      const txt = [...(f.enchantMods || []), ...(f.implicitMods || []), ...(f.mods || []), f.raw || ''].join('\n')
      return !(/([67]\d)%\s+increased\s+effect/i.test(txt) && /(2[5-9]|[3-9]\d)%\s+increased\s+effect/i.test(txt))
    })
    if (unwashed.length > 0 && flasks.some(f => (f.mods || []).length > 0 || (f.enchantMods || []).length > 0 || f.raw)) {
      addFinding(opportunities, {
        code: 'MAGEBLOOD_FLASKS_UNWASHED',
        pillar: 'survivability',
        title: `法血常驻药水尚有 ${unwashed.length} 瓶可洗满 70% 点燃附魔与 25% 效果前缀`,
        detail: '属于高收益打磨空间，绝不因穿上法血倒扣健康分。'
      })
    }
  } else {
    const lowQ = flasks.filter(f => f && !isTincture(f) && isFiniteNum(f.quality) && Number(f.quality) < 20)
    if (lowQ.length > 0) {
      addFinding(opportunities, {
        code: 'FLASK_QUALITY_LOW',
        pillar: 'survivability',
        title: `${lowQ.length} 瓶药剂未打满 20% 品质`,
        detail: '玻璃弹珠可免费延长药剂持续时间，属可选打磨项。'
      })
    }
  }
  const emptySockets = snapshot?.jewelAudit?.emptySockets || []
  if (emptySockets.length > 0) {
    addFinding(opportunities, {
      code: 'EMPTY_JEWEL_SOCKETS',
      pillar: 'offense',
      title: `检测到 ${emptySockets.length} 个空置珠宝孔`,
      detail: '补插珠宝可获得额外提升，属未兑现潜力。'
    })
  }
  const redundantClusters = snapshot?.jewelAudit?.redundantClusters || []
  if (redundantClusters.length > 0) {
    addFinding(opportunities, {
      code: 'REDUNDANT_CLUSTER_PASSIVES',
      pillar: 'offense',
      title: '星团存在可无损省出的冗余过路小点',
      detail: '退点后可转投更高收益节点。'
    })
  }
  if (m.isDotCapped || num(m.dotCapRatio, 0) >= 0.98) {
    addFinding(opportunities, {
      code: 'DOT_CAP_REACHED',
      pillar: 'offense',
      title: '持续伤害已触及 3,579 万/秒引擎上限',
      detail: '后续预算建议转向生存一击线、移速或清图范围。'
    })
  }

  // =========================================================================
  // Pillar Aggregation + Fusion (Exact Unclamped + Display Floor)
  // =========================================================================
  const pillars = {
    survivability: { weight: weights.survivability, ...survAgg, score100: survAgg.score01 != null ? Number((survAgg.score01 * 100).toFixed(1)) : null },
    recovery: { weight: weights.recovery, ...recAgg, score100: recAgg.score01 != null ? Number((recAgg.score01 * 100).toFixed(1)) : null },
    resources: { weight: weights.resources, ...resAgg, score100: resAgg.score01 != null ? Number((resAgg.score01 * 100).toFixed(1)) : null },
    offense: { weight: weights.offense, ...offAgg, score100: offAgg.score01 != null ? Number((offAgg.score01 * 100).toFixed(1)) : null }
  }

  let knownWeight = 0
  let totalWeight = 0
  let rawWeightedSum = 0
  let applicablePillarWeight = 0
  for (const p of Object.values(pillars)) {
    totalWeight += p.weight
    if (p.status === 'applicable' && p.score01 !== null) {
      knownWeight += p.weight * p.coverage
      rawWeightedSum += p.weight * p.score01
      applicablePillarWeight += p.weight
    }
  }

  const rawScoreExact = applicablePillarWeight > 0 ? (rawWeightedSum / applicablePillarWeight) * 100 : 100
  const viabilityCapExact = clamp(100 - viabilityPenaltySum, DISPLAY_SCORE_FLOOR, 100)
  const fusedUnclampedExact = blockers.length > 0
    ? fuseScoreUnclamped(rawScoreExact, viabilityCapExact, FUSION_ALPHA)
    : rawScoreExact
  const healthScoreExact = clamp(fusedUnclampedExact, DISPLAY_SCORE_FLOOR, 100)
  const healthScore = Number(healthScoreExact.toFixed(1))
  const healthScoreInt = Math.round(healthScore)

  const dataCoveragePct = Math.round((knownWeight / Math.max(1, totalWeight)) * 100)
  const confidenceLevel = (dataCoveragePct < 65 || conditionalFlags.length >= 2 || isMercUnconfigured)
    ? 'low'
    : (dataCoveragePct < 88 || conditionalFlags.length >= 1)
      ? 'medium'
      : 'high'

  const grade = blockers.length > 0
    ? (healthScoreInt < 55 ? '存在致命阻断' : '存在运转短板')
    : (healthScoreInt >= 88 ? '稳健完整' : (healthScoreInt >= 74 ? '可流畅运转' : '存在明显风险'))

  const legacyFindings = [
    ...blockers.map(b => ({ severity: 'critical', category: b.pillar, title: b.title, detail: b.detail, code: b.code })),
    ...defects.map(d => ({ severity: 'warning', category: d.pillar, title: d.title, detail: d.detail, code: d.code })),
    ...opportunities.map(o => ({ severity: 'info', category: o.pillar, title: o.title, detail: o.detail, code: o.code }))
  ]

  const subItemStatuses = {}
  for (const p of Object.values(pillars)) {
    for (const it of p.items || []) {
      subItemStatuses[it.id] = it.status
    }
  }

  return {
    modelVersion: MODEL_VERSION,
    healthScore,
    healthScoreInt,
    healthScoreExact,
    fusedUnclampedExact,
    rawPillarScoreExact: rawScoreExact,
    rawPillarScore: Number(rawScoreExact.toFixed(1)),
    viabilityCapExact,
    viabilityCap: Number(viabilityCapExact.toFixed(1)),
    floorSaturated: fusedUnclampedExact <= DISPLAY_SCORE_FLOOR,
    grade,
    stage: stage.id,
    stageMode: stage.mode,
    stageLabelZh: stage.labelZh,
    scenario,
    primaryPoolType,
    defensivePoolBreakdown: {
      effectiveLifePool: Math.round(effectiveLifePool),
      defensiveEsPool: Math.round(defensiveEsPool),
      mindOverMatterPct: Number(momPct.toFixed(1)),
      momBufferPool: Math.round(momBufferPool),
      wardPool: Math.round(wardVal),
      primaryPool: Math.round(primaryPool)
    },
    topDefenseLayers: layerScores.slice(0, 3).map(l => ({ id: l.id, label: l.label, score: Number((l.score * 100).toFixed(0)) })),
    recoveryBreakdown,
    pillars,
    subItemStatuses,
    dataCoveragePct,
    confidenceLevel,
    conditionalFlags,
    blockers,
    defects,
    opportunities,
    exemptions,
    unknowns,
    productionAdapterCiOverrideApplied,
    resistanceProfile: resProfile,
    findings: legacyFindings
  }
}

export function evaluateBuildHealthWithToggles(snapshot = {}, toggleStates = {}, options = {}) {
  const activeEval = evaluateBuildHealthV2(snapshot, options)
  const out = {
    active: activeEval,
    noTempFlasks: null,
    noGuard: null,
    conservative: null,
    contrasts: {
      flaskInflationPts: 0,
      guardInflationPts: 0,
      totalInflationPts: 0,
      flaskDroppedResBelowCap: false
    }
  }
  if (toggleStates?.noTempFlasks) {
    const nfSnap = { ...snapshot, metrics: toggleStates.noTempFlasks }
    out.noTempFlasks = evaluateBuildHealthV2(nfSnap, options)
    out.contrasts.flaskInflationPts = Number((activeEval.healthScoreExact - out.noTempFlasks.healthScoreExact).toFixed(1))
    const hadBlocker = activeEval.blockers.some(b => b.code === 'ELE_RES_BELOW_75')
    const nfBlocker = out.noTempFlasks.blockers.some(b => b.code === 'ELE_RES_BELOW_75')
    out.contrasts.flaskDroppedResBelowCap = !hadBlocker && nfBlocker
  }
  if (toggleStates?.noGuard) {
    const ngSnap = { ...snapshot, metrics: toggleStates.noGuard }
    out.noGuard = evaluateBuildHealthV2(ngSnap, options)
    out.contrasts.guardInflationPts = Number((activeEval.healthScoreExact - out.noGuard.healthScoreExact).toFixed(1))
  }
  if (toggleStates?.conservative) {
    const consSnap = { ...snapshot, metrics: toggleStates.conservative }
    out.conservative = evaluateBuildHealthV2(consSnap, options)
    out.contrasts.totalInflationPts = Number((activeEval.healthScoreExact - out.conservative.healthScoreExact).toFixed(1))
  }
  return out
}

// Critical blocker/viability fields: missing on EITHER side MUST reject comparability
// (NEVER mask away a real blocker on either before OR after!)
const CRITICAL_BLOCKER_KEYS = new Set([
  'manaUnreserved', 'effectiveCastPool', 'manaCost',
  'str', 'reqStr', 'dex', 'reqDex', 'int', 'reqInt',
  'fireRes', 'coldRes', 'lightningRes', 'chaosRes',
  'primaryDps',
  'netLifeRegen', 'netEsRegen', 'life', 'lifeUnreserved'
])

const COMPARABLE_METRIC_KEYS = [
  'primaryDps', 'life', 'lifeUnreserved', 'energyShield', 'ward', 'mana', 'manaUnreserved',
  'effectiveCastPool', 'manaCost', 'speed', 'armour', 'evasion',
  'fireRes', 'fireResMax', 'fireResOverCap', 'coldRes', 'coldResMax', 'coldResOverCap',
  'lightningRes', 'lightningResMax', 'lightningResOverCap', 'chaosRes', 'chaosResMax', 'chaosResOverCap',
  'spellSuppressionChance', 'attackBlockChance', 'spellBlockChance', 'hitChance', 'mercenaryHitChance',
  'physMaxHit', 'fireMaxHit', 'coldMaxHit', 'lightningMaxHit', 'chaosMaxHit',
  'str', 'reqStr', 'dex', 'reqDex', 'int', 'reqInt',
  'netLifeRegen', 'lifeLeechRate', 'netEsRegen', 'esLeechRate', 'energyShieldRecharge',
  'netManaRegen', 'manaLeechRate'
]

function setEqual(a = [], b = []) {
  const sa = new Set(a)
  const sb = new Set(b)
  if (sa.size !== sb.size) return false
  for (const x of sa) if (!sb.has(x)) return false
  return true
}

export function evaluateSwapHealthImpact(baseSnapshot, beforeMetrics, afterMetrics, delta = {}, options = {}) {
  const incomparableReasons = []
  const hasFullAfterSnapshot = Boolean(options.afterSnapshot)

  // Step 1: Symmetrically compute BOTH true unmasked evaluations first so callers
  // NEVER lose real before OR after scores/blockers/defects!
  const rawBeforeSnap = { ...baseSnapshot, metrics: beforeMetrics }
  const rawBeforeEval = evaluateBuildHealthV2(rawBeforeSnap, {
    ...options,
    resistanceProfile: undefined
  })
  const projectMinionSurvivalListForMetrics = (baseList, targetMetrics) => {
    if (!Array.isArray(baseList) || baseList.length === 0) return baseList
    const auxByKey = new Map(
      (Array.isArray(targetMetrics?.auxMinionSurvival) ? targetMetrics.auxMinionSurvival : [])
        .map(x => [x.key || x.skillName, x])
    )
    return baseList.map(entry => {
      if (!entry) return entry
      if (entry.isMain && targetMetrics?.minionSurvivalKnown === true) {
        return {
          ...entry,
          known: true,
          protected: targetMetrics.minionSurvivalProtected === true,
          hasMinionInstability: targetMetrics.hasMinionInstability === true,
          life: num(targetMetrics.minionLife, entry.life),
          energyShield: num(targetMetrics.minionEnergyShield, entry.energyShield),
          ehp: num(targetMetrics.minionEhp, entry.ehp),
          physMaxHit: num(targetMetrics.minionPhysMaxHit, entry.physMaxHit),
          fireRes: num(targetMetrics.minionFireRes, entry.fireRes),
          fireResMax: num(targetMetrics.minionFireResMax, entry.fireResMax),
          coldRes: num(targetMetrics.minionColdRes, entry.coldRes),
          coldResMax: num(targetMetrics.minionColdResMax, entry.coldResMax),
          lightningRes: num(targetMetrics.minionLightningRes, entry.lightningRes),
          lightningResMax: num(targetMetrics.minionLightningResMax, entry.lightningResMax),
          chaosRes: num(targetMetrics.minionChaosRes, entry.chaosRes),
          chaosResMax: num(targetMetrics.minionChaosResMax, entry.chaosResMax)
        }
      }
      const auxMatch = auxByKey.get(entry.key || entry.skillName)
      if (auxMatch && auxMatch.known === true) {
        return { ...entry, ...auxMatch, isMain: false }
      }
      return entry
    })
  }
  const rawAfterSnapBase = hasFullAfterSnapshot
    ? { ...options.afterSnapshot, metrics: afterMetrics }
    : buildPostSwapSnapshot(baseSnapshot, {
        slotName: options.slotName || '',
        rawText: options.replacementRawText ?? null,
        metrics: afterMetrics
      })
  const rawAfterSnap = hasFullAfterSnapshot
    ? rawAfterSnapBase
    : {
        ...rawAfterSnapBase,
        ...(Array.isArray(baseSnapshot?.minionSurvivalList)
          ? { minionSurvivalList: projectMinionSurvivalListForMetrics(baseSnapshot.minionSurvivalList, afterMetrics) }
          : {})
      }
  const rawAfterEval = evaluateBuildHealthV2(rawAfterSnap, {
    ...options,
    resistanceProfile: undefined
  })

  const bDM = beforeMetrics?.defenseMechanics || {}
  const aDM = afterMetrics?.defenseMechanics || {}
  const exemptChanged = !setEqual(bDM.exemptResists || [], aDM.exemptResists || [])
  const coreMechChanged =
    Boolean(beforeMetrics?.chaosInoculation) !== Boolean(afterMetrics?.chaosInoculation) ||
    Boolean(beforeMetrics?.bloodMagic) !== Boolean(afterMetrics?.bloodMagic) ||
    Boolean(beforeMetrics?.eldritchBattery) !== Boolean(afterMetrics?.eldritchBattery) ||
    Boolean(bDM.divineFlesh) !== Boolean(aDM.divineFlesh) ||
    Boolean(bDM.ignoreLightningRes) !== Boolean(aDM.ignoreLightningRes) ||
    Boolean(bDM.taintedPact) !== Boolean(aDM.taintedPact)

  if ((exemptChanged || coreMechChanged || options.exemptionSlotMutatedWithoutFullRecalc) && !hasFullAfterSnapshot) {
    incomparableReasons.push('换装改变了抗性豁免或核心防御机制，轻量快照未包含完整后态结构（需全量重算后方可对比健康分）')
  }

  // Rule A (Symmetric): Refuse comparability if ANY critical blocker/viability field
  // is missing on EITHER before OR after! Never mask critical fields away.
  const missingCriticalKeys = []
  const missingCriticalDetails = []
  const alignedBefore = { ...beforeMetrics }
  const alignedAfter = { ...afterMetrics }
  const maskedUnknownFields = []
  for (const k of COMPARABLE_METRIC_KEYS) {
    const knownFlag = `${k}Known`
    let bKnown = beforeMetrics?.[knownFlag] !== false && isFiniteNum(beforeMetrics?.[k])
    let aKnown = afterMetrics?.[knownFlag] !== false && isFiniteNum(afterMetrics?.[k])
    if (k === 'effectiveCastPool') {
      if (!beforeMetrics?.bloodMagic && !beforeMetrics?.eldritchBattery && beforeMetrics?.manaUnreservedKnown === false) bKnown = false
      if (!afterMetrics?.bloodMagic && !afterMetrics?.eldritchBattery && afterMetrics?.manaUnreservedKnown === false) aKnown = false
    }
    if (bKnown !== aKnown) {
      if (CRITICAL_BLOCKER_KEYS.has(k)) {
        missingCriticalKeys.push(k)
        missingCriticalDetails.push({ key: k, missingIn: bKnown ? 'after' : 'before' })
      } else {
        alignedBefore[k] = undefined
        alignedAfter[k] = undefined
        if (knownFlag in alignedBefore) alignedBefore[knownFlag] = false
        if (knownFlag in alignedAfter) alignedAfter[knownFlag] = false
        maskedUnknownFields.push(k)
      }
    }
  }
  if (missingCriticalKeys.length > 0) {
    const dirSummary = missingCriticalDetails.map(d => `${d.key}(${d.missingIn}缺失)`).join(', ')
    incomparableReasons.push(`关键运转/阻断字段在前后快照不对称缺失（${dirSummary}），拒绝掩码抹除已知风险`)
  }

  if (Boolean(beforeMetrics?.triggerProfile?.isApplicable) !== Boolean(afterMetrics?.triggerProfile?.isApplicable)) {
    alignedBefore.triggerProfile = null
    alignedAfter.triggerProfile = null
    maskedUnknownFields.push('triggerProfile')
  }

  // Smoothly align optional minionSurvivalKnown when only one side carries it (e.g. mixed legacy snapshots)
  const bMinionKnown = beforeMetrics?.minionSurvivalKnown === true && beforeMetrics?.minionSurvivalProtected === true
  const aMinionKnown = afterMetrics?.minionSurvivalKnown === true && afterMetrics?.minionSurvivalProtected === true
  if (bMinionKnown !== aMinionKnown && !Array.isArray(baseSnapshot?.minionSurvivalList)) {
    alignedBefore.minionSurvivalKnown = false
    alignedAfter.minionSurvivalKnown = false
  }

  if (!exemptChanged && !coreMechChanged && bDM.damageShift && !aDM.damageShift) {
    alignedAfter.defenseMechanics = { ...aDM, damageShift: bDM.damageShift }
  }

  const beforeEval = evaluateBuildHealthV2({ ...baseSnapshot, metrics: alignedBefore }, {
    ...options,
    resistanceProfile: undefined
  })
  const afterSnapForEval = hasFullAfterSnapshot
    ? { ...options.afterSnapshot, metrics: alignedAfter }
    : { ...rawAfterSnap, metrics: alignedAfter }
  const afterEval = evaluateBuildHealthV2(afterSnapForEval, {
    ...options,
    resistanceProfile: undefined
  })

  // Rule B (Symmetric): Even for non-critical masked fields, refuse comparability if
  // masking altered EITHER before OR after blockers/defects or shifted score by > 0.5 pts!
  if (maskedUnknownFields.length > 0) {
    const checkSide = (sideLabelZh, rawEv, maskedEv) => {
      const rawBlockerCodes = rawEv.blockers.map(b => b.code)
      const maskedBlockerCodes = maskedEv.blockers.map(b => b.code)
      const rawDefectCodes = rawEv.defects.map(d => d.code)
      const maskedDefectCodes = maskedEv.defects.map(d => d.code)
      const drift = Math.abs(maskedEv.healthScoreExact - rawEv.healthScoreExact)
      if (!setEqual(rawBlockerCodes, maskedBlockerCodes)) {
        incomparableReasons.push(`缺失字段掩码会改变${sideLabelZh}阻断项（${maskedUnknownFields.join(', ')}），拒绝掩盖已知风险`)
      } else if (!setEqual(rawDefectCodes, maskedDefectCodes) || drift > 0.5) {
        incomparableReasons.push(`缺失字段掩码使${sideLabelZh}原分或缺陷失真（偏移 ${drift.toFixed(2)} 分，字段：${maskedUnknownFields.join(', ')}），拒绝失真对比`)
      }
    }
    checkSide('前态', rawBeforeEval, beforeEval)
    checkSide('后态', rawAfterEval, afterEval)
  }

  if (!hasFullAfterSnapshot) {
    const statusFlips = []
    for (const [itemId, bStat] of Object.entries(beforeEval.subItemStatuses || {})) {
      const aStat = afterEval.subItemStatuses?.[itemId]
      if (bStat !== aStat && (bStat === 'unknown' || aStat === 'unknown' || bStat === 'na' || aStat === 'na')) {
        statusFlips.push(`${itemId}:${bStat}->${aStat}`)
      }
    }
    if (statusFlips.length > 0) {
      incomparableReasons.push(`前后子项适用/未知态不一致（${statusFlips.join(', ')}），暂不展示健康分差值`)
    }
  }

  const minCoverage = Math.min(
    beforeEval.dataCoveragePct,
    afterEval.dataCoveragePct,
    rawBeforeEval.dataCoveragePct,
    rawAfterEval.dataCoveragePct
  )
  if (minCoverage < 50) {
    incomparableReasons.push(`关键字段覆盖度过低（${minCoverage}% < 50%），暂不展示健康分差值`)
  }

  const comparable = incomparableReasons.length === 0
  const healthDeltaExact = comparable ? (afterEval.healthScoreExact - beforeEval.healthScoreExact) : null
  const healthDelta = comparable ? Number(healthDeltaExact.toFixed(1)) : null
  const pillarDeltas = comparable
    ? {
        survivability: (beforeEval.pillars?.survivability?.score100 != null && afterEval.pillars?.survivability?.score100 != null)
          ? Number((afterEval.pillars.survivability.score100 - beforeEval.pillars.survivability.score100).toFixed(1))
          : null,
        recovery: (beforeEval.pillars?.recovery?.score100 != null && afterEval.pillars?.recovery?.score100 != null)
          ? Number((afterEval.pillars.recovery.score100 - beforeEval.pillars.recovery.score100).toFixed(1))
          : null,
        resources: (beforeEval.pillars?.resources?.score100 != null && afterEval.pillars?.resources?.score100 != null)
          ? Number((afterEval.pillars.resources.score100 - beforeEval.pillars.resources.score100).toFixed(1))
          : null,
        offense: (beforeEval.pillars?.offense?.score100 != null && afterEval.pillars?.offense?.score100 != null)
          ? Number((afterEval.pillars.offense.score100 - beforeEval.pillars.offense.score100).toFixed(1))
          : null
      }
    : null

  const rawBeforeBlockers = rawBeforeEval.blockers.map(b => ({ code: b.code, label: b.title, impactPoints: b.impactPoints }))
  const rawAfterBlockers = rawAfterEval.blockers.map(b => ({ code: b.code, label: b.title, impactPoints: b.impactPoints }))
  const rawBeforeDefects = rawBeforeEval.defects.map(d => ({ code: d.code, label: d.title }))
  const rawAfterDefects = rawAfterEval.defects.map(d => ({ code: d.code, label: d.title }))

  const rawBeforeBlockerCodes = new Set(rawBeforeEval.blockers.map(x => x.code))
  const rawAfterBlockerCodes = new Set(rawAfterEval.blockers.map(x => x.code))
  const persistingBlockers = rawAfterEval.blockers
    .filter(b => rawBeforeBlockerCodes.has(b.code))
    .map(b => ({ code: b.code, label: b.title }))

  const repairedIssues = []
  const newBlockers = []
  const unverifiedBeforeBlockers = []

  if (comparable) {
    const beforeDefectCodes = new Set([...beforeEval.blockers, ...beforeEval.defects].map(x => x.code))
    const afterDefectCodes = new Set([...afterEval.blockers, ...afterEval.defects].map(x => x.code))
    for (const item of [...beforeEval.blockers, ...beforeEval.defects]) {
      if (!afterDefectCodes.has(item.code)) {
        repairedIssues.push({ code: item.code, label: `修复：${item.title}` })
      }
    }
    for (const item of afterEval.blockers) {
      if (!beforeDefectCodes.has(item.code)) {
        newBlockers.push({ code: item.code, label: item.title, confirmedInRawAfter: true, beforeStateUncertain: false })
      }
    }
  } else {
    // Even when incomparable: NEVER hide confirmed raw after blockers, and NEVER
    // falsely claim a before blocker was repaired when after may simply be missing data!
    for (const item of rawAfterEval.blockers) {
      if (!rawBeforeBlockerCodes.has(item.code)) {
        newBlockers.push({
          code: item.code,
          label: item.title,
          confirmedInRawAfter: true,
          beforeStateUncertain: true
        })
      }
    }
    for (const item of rawBeforeEval.blockers) {
      if (!rawAfterBlockerCodes.has(item.code)) {
        unverifiedBeforeBlockers.push({
          code: item.code,
          label: item.title,
          reason: '后态缺失或机制不可比，无法确认原阻断是否真正解除'
        })
      }
    }
  }

  const tradeoffs = []
  if (num(delta.physMaxHitPct, 0) <= -3) {
    tradeoffs.push({ code: 'PHYS_MAX_HIT_DROP', severity: delta.physMaxHitPct <= -8 ? 'moderate' : 'mild', label: `物理一击线 ${delta.physMaxHitPct.toFixed(1)}%` })
  }
  if (num(delta.eleMaxHitPct, 0) <= -3) {
    tradeoffs.push({ code: 'ELE_MAX_HIT_DROP', severity: delta.eleMaxHitPct <= -8 ? 'moderate' : 'mild', label: `元素一击线 ${delta.eleMaxHitPct.toFixed(1)}%` })
  }
  for (const [k, zh] of [['fire', '火抗'], ['cold', '冰抗'], ['lightning', '闪抗']]) {
    if (isFiniteNum(beforeMetrics?.[`${k}ResOverCap`]) && isFiniteNum(afterMetrics?.[`${k}ResOverCap`])) {
      const bOver = num(beforeMetrics[`${k}ResOverCap`], 0) + Math.max(0, num(beforeMetrics[`${k}Res`], 0) - 75)
      const aOver = num(afterMetrics[`${k}ResOverCap`], 0) + Math.max(0, num(afterMetrics[`${k}Res`], 0) - 75)
      if (bOver >= 15 && aOver < 12 && num(afterMetrics[`${k}Res`], 0) >= Math.min(75, num(afterMetrics[`${k}ResMax`], 75))) {
        tradeoffs.push({ code: `OVERCAP_THIN_${k.toUpperCase()}`, severity: 'mild', label: `${zh}溢出 +${Math.round(bOver)}% → +${Math.round(aOver)}%` })
      }
    }
  }
  const afterIsCi = Boolean(rawAfterEval?.resistanceProfile?.flags?.chaosInoculation)
  if (!afterIsCi && isFiniteNum(beforeMetrics?.chaosRes) && isFiniteNum(afterMetrics?.chaosRes) && Number(beforeMetrics.chaosRes) - Number(afterMetrics.chaosRes) >= 6) {
    tradeoffs.push({ code: 'CHAOS_RES_DROP', severity: 'mild', label: `混抗 ${Math.round(beforeMetrics.chaosRes)}% → ${Math.round(afterMetrics.chaosRes)}%` })
  }
  if (isFiniteNum(beforeMetrics?.spellSuppressionChance) && isFiniteNum(afterMetrics?.spellSuppressionChance) && Number(beforeMetrics.spellSuppressionChance) - Number(afterMetrics.spellSuppressionChance) >= 5) {
    tradeoffs.push({ code: 'SUPP_DROP', severity: 'moderate', label: `法压 ${Math.round(beforeMetrics.spellSuppressionChance)}% → ${Math.round(afterMetrics.spellSuppressionChance)}%` })
  }
  const bNetLifeKnown = beforeMetrics?.netLifeRegenKnown !== false && isFiniteNum(beforeMetrics?.netLifeRegen)
  const aNetLifeKnown = afterMetrics?.netLifeRegenKnown !== false && isFiniteNum(afterMetrics?.netLifeRegen)
  if (bNetLifeKnown && aNetLifeKnown) {
    const bReg = Number(beforeMetrics.netLifeRegen)
    const aReg = Number(afterMetrics.netLifeRegen)
    if (bReg >= 150 && (bReg - aReg) >= 80 && aReg < bReg * 0.85) {
      tradeoffs.push({ code: 'REGEN_DROP', severity: 'mild', label: `净秒回 ${Math.round(bReg)}/s → ${Math.round(aReg)}/s` })
    }
  }
  if (
    beforeMetrics?.minionSurvivalKnown === true &&
    afterMetrics?.minionSurvivalKnown === true &&
    beforeMetrics?.minionSurvivalProtected === true &&
    afterMetrics?.hasMinionInstability !== true
  ) {
    const mLifePct = num(delta?.minionLifePct, 0)
    const mEhpPct = num(delta?.minionEhpPct, 0)
    if (mLifePct <= -6 || mEhpPct <= -10) {
      tradeoffs.push({
        code: 'MINION_SURVIVAL_DROP',
        severity: (mLifePct <= -12 || mEhpPct <= -18) ? 'moderate' : 'mild',
        label: `召唤生存 生命 ${mLifePct.toFixed(1)}% / EHP ${mEhpPct.toFixed(1)}%`
      })
    }
  }

  return {
    displayOnly: true,
    comparable,
    incomparableReasons,
    missingCriticalKeys,
    missingCriticalDetails,
    maskedUnknownFields,
    rawBeforeScore: rawBeforeEval.healthScore,
    rawBeforeScoreExact: rawBeforeEval.healthScoreExact,
    rawAfterScore: rawAfterEval.healthScore,
    rawAfterScoreExact: rawAfterEval.healthScoreExact,
    rawBeforeBlockers,
    rawAfterBlockers,
    rawBeforeDefects,
    rawAfterDefects,
    persistingBlockers,
    unverifiedBeforeBlockers,
    beforeScore: comparable ? beforeEval.healthScore : null,
    afterScore: comparable ? afterEval.healthScore : null,
    beforeScoreExact: comparable ? beforeEval.healthScoreExact : null,
    afterScoreExact: comparable ? afterEval.healthScoreExact : null,
    healthDelta,
    healthDeltaExact,
    pillarDeltas,
    repairedIssues,
    tradeoffs,
    newBlockers
  }
}

export const evaluateBuildHealth = evaluateBuildHealthV2

/**
 * Pure read-only decorator: attaches `swapHealthImpact` to an upgrade/trade/bundle card
 * WITHOUT mutating score, effectiveScore, passed, violations, warnings, or valuePerDivine.
 */
export function attachReadOnlySwapHealthImpact(card, baseSnapshot, beforeMetrics, afterMetrics, delta = {}, options = {}) {
  if (!card || typeof card !== 'object') return card
  let snap = baseSnapshot
  let before = beforeMetrics
  let after = afterMetrics
  let d = delta
  let opts = options
  if (
    before === undefined &&
    after === undefined &&
    baseSnapshot &&
    typeof baseSnapshot === 'object' &&
    ('snapshot' in baseSnapshot || 'before' in baseSnapshot || 'after' in baseSnapshot)
  ) {
    snap = baseSnapshot.snapshot
    before = baseSnapshot.before
    after = baseSnapshot.after
    d = baseSnapshot.delta || {}
    opts = baseSnapshot.options || (baseSnapshot.scenario ? { scenario: baseSnapshot.scenario } : {})
  }
  if (!snap || !before || !after) return card
  try {
    const resolvedSlotName = opts?.slotName || card.patch?.slotName || card.slotName || ''
    const resolvedRawText = opts?.replacementRawText !== undefined
      ? opts.replacementRawText
      : (typeof card.patch?.rawText === 'string' ? card.patch.rawText : null)
    const mergedOpts = {
      ...(opts || {}),
      ...(resolvedSlotName ? { slotName: resolvedSlotName } : {}),
      ...(resolvedRawText !== null ? { replacementRawText: resolvedRawText } : {})
    }
    const impact = evaluateSwapHealthImpact(snap, before, after, d, mergedOpts)
    return {
      ...card,
      swapHealthImpact: impact
    }
  } catch {
    return card
  }
}
