import { slotLabel } from '../../../shared/pobAdvisor.js'
import { attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { CostEstimator } from './costEstimator.js'
import { attachReadOnlySwapHealthImpact } from './healthModel.js'
import { resolveBuildMechanics } from './buildMechanics.js'
import {
  applyBenchCraft,
  BENCH_CRAFTS,
  canUseAffix,
  inspectCraftability,
  parsePobRawSections,
  rebuildPobRaw,
  stripTags
} from './craftSimulator.js'

const ELDRITCH_SLOTS = new Set(['Helmet', 'Body Armour', 'Gloves', 'Boots'])
const SELF_CRAFT_MIN_SCORE = 0.35

/**
 * Authentic PoE 3.30 Lesser (Tier 1) Eldritch Implicits verified against PoB Data/ModEldritch.lua.
 */
export const LESSER_ELDRITCH_IMPLICITS = Object.freeze({
  Helmet: Object.freeze({
    exarch: Object.freeze([
      { id: 'helm_exarch_cast', mod: '8% increased Cast Speed', labelZh: '+8% 施法速度', profile: ['spell', 'cast'] },
      { id: 'helm_exarch_max_light', mod: '+1% to maximum Lightning Resistance', labelZh: '+1% 最大闪电抗性', profile: ['ehp', 'all'] },
      { id: 'helm_exarch_spell_crit', mod: '29% increased Spell Critical Strike Chance', labelZh: '+29% 法术暴击率', profile: ['spell', 'crit'] },
      { id: 'helm_exarch_minion_life', mod: 'Minions have 15% increased maximum Life', labelZh: '召唤生物最大生命 +15%', profile: ['minion'] }
    ]),
    eater: Object.freeze([
      { id: 'helm_eater_mre', mod: '7% increased Mana Reservation Efficiency of Skills', labelZh: '+7% 技能魔力保留效能', profile: ['all', 'mana'] },
      { id: 'helm_eater_phys_fire', mod: '6% of Physical Damage from Hits taken as Fire Damage', labelZh: '6% 承受物理击中伤转火焰', profile: ['ehp', 'all'] },
      { id: 'helm_eater_spell_dmg', mod: '15% increased Spell Damage', labelZh: '+15% 法术伤害', profile: ['spell'] }
    ])
  }),
  'Body Armour': Object.freeze({
    exarch: Object.freeze([
      { id: 'body_exarch_aura', mod: '10% increased effect of Non-Curse Auras from your Skills', labelZh: '+10% 非诅咒光环效果', profile: ['all'] },
      { id: 'body_exarch_max_fire', mod: '+1% to maximum Fire Resistance', labelZh: '+1% 最大火焰抗性', profile: ['ehp', 'all'] },
      { id: 'body_exarch_atk_crit_multi', mod: '+20% to Critical Strike Multiplier for Attack Damage', labelZh: '+20% 攻击暴击伤害加成', profile: ['attack', 'crit'] },
      { id: 'body_exarch_spell_crit_multi', mod: '+20% to Critical Strike Multiplier for Spell Damage', labelZh: '+20% 法术暴击伤害加成', profile: ['spell', 'crit'] }
    ]),
    eater: Object.freeze([
      { id: 'body_eater_phys_fire', mod: '10% of Physical Damage from Hits taken as Fire Damage', labelZh: '10% 承受物理击中伤转火焰', profile: ['ehp', 'all'] },
      { id: 'body_eater_es', mod: '7% increased maximum Energy Shield', labelZh: '+7% 最大能量护盾', profile: ['es'] },
      { id: 'body_eater_block', mod: '5% Chance to Block Attack Damage', labelZh: '+5% 攻击格挡几率', profile: ['ehp', 'block'] },
      { id: 'body_eater_all_res', mod: '+6% to all Elemental Resistances', labelZh: '+6% 全元素抗性', profile: ['resGap'] }
    ])
  }),
  Gloves: Object.freeze({
    exarch: Object.freeze([
      { id: 'gloves_exarch_atk_spd', mod: '8% increased Attack Speed', labelZh: '+8% 攻击速度', profile: ['attack', 'all'] },
      { id: 'gloves_exarch_minion_dmg', mod: 'Minions deal 15% increased Damage', labelZh: '召唤生物伤害 +15%', profile: ['minion'] },
      { id: 'gloves_exarch_fire_dot', mod: '+6% to Fire Damage over Time Multiplier', labelZh: '+6% 火焰持续伤害加成', profile: ['dot'] },
      { id: 'gloves_exarch_chaos_dot', mod: '+6% to Chaos Damage over Time Multiplier', labelZh: '+6% 混沌持续伤害加成', profile: ['dot'] },
      { id: 'gloves_exarch_max_cold', mod: '+1% to maximum Cold Resistance', labelZh: '+1% 最大冰霜抗性', profile: ['ehp', 'all'] }
    ]),
    eater: Object.freeze([
      { id: 'gloves_eater_supp', mod: '+5% chance to Suppress Spell Damage', labelZh: '+5% 法术压制率', profile: ['ehp', 'suppression', 'all'] },
      { id: 'gloves_eater_fire_exp', mod: 'Inflict Fire Exposure on Hit, applying -11% to Fire Resistance', labelZh: '击中施加火焰曝晒（-11% 火抗）', profile: ['fire', 'ele', 'all'] },
      { id: 'gloves_eater_cold_exp', mod: 'Inflict Cold Exposure on Hit, applying -11% to Cold Resistance', labelZh: '击中施加冰霜曝晒（-11% 冰抗）', profile: ['cold', 'ele'] },
      { id: 'gloves_eater_light_exp', mod: 'Inflict Lightning Exposure on Hit, applying -11% to Lightning Resistance', labelZh: '击中施加闪电曝晒（-11% 闪抗）', profile: ['lightning', 'ele'] }
    ])
  }),
  Boots: Object.freeze({
    exarch: Object.freeze([
      { id: 'boots_exarch_action', mod: '4% increased Action Speed', labelZh: '+4% 行动速度', profile: ['all'] },
      { id: 'boots_exarch_ms', mod: '5% increased Movement Speed', labelZh: '+5% 移动速度', profile: ['all'] },
      { id: 'boots_exarch_max_fire', mod: '+1% to maximum Fire Resistance', labelZh: '+1% 最大火焰抗性', profile: ['ehp'] },
      { id: 'boots_exarch_chaos_res', mod: '+7% to Chaos Resistance', labelZh: '+7% 混沌抗性', profile: ['chaosGap', 'ehp'] }
    ]),
    eater: Object.freeze([
      { id: 'boots_eater_phys_extra_fire', mod: 'Gain 4% of Physical Damage as Extra Fire Damage', labelZh: '获得 4% 物理伤的额外火焰伤害', profile: ['attack', 'phys', 'all'] },
      { id: 'boots_eater_life_regen', mod: '7% increased Life Regeneration rate', labelZh: '+7% 生命回复速率', profile: ['ehp', 'life', 'all'] },
      { id: 'boots_eater_cdr', mod: '5% increased Cooldown Recovery Rate', labelZh: '+5% 冷却回复速度', profile: ['trigger'] },
      { id: 'boots_eater_ignite_faster', mod: 'Ignites you inflict deal Damage 5% Faster', labelZh: '点燃伤害加速 5%', profile: ['dot'] },
      { id: 'boots_eater_poison_faster', mod: 'Poisons you inflict deal Damage 5% Faster', labelZh: '中毒伤害加速 5%', profile: ['dot'] }
    ])
  })
})

function detectExistingEldritchState(slot, rawText) {
  const sections = parsePobRawSections(rawText)
  let exarchLine = null
  let eaterLine = null

  for (const entry of sections.implicitEntries) {
    if (entry.isEnchant) continue
    if (entry.tags.has('exarch')) exarchLine = entry.rawLine
    else if (entry.tags.has('eater')) eaterLine = entry.rawLine
  }

  const hasSearingHeader = Boolean(slot?.searing) || /^Searing Exarch Item$/im.test(rawText)
  const hasEaterHeader = Boolean(slot?.tangled) || /^Eater of Worlds Item$/im.test(rawText)
  const hasExarch = Boolean(exarchLine) || (hasSearingHeader && !hasEaterHeader && sections.implicitEntries.some(e => !e.isEnchant))
  const hasEater = Boolean(eaterLine) || (hasEaterHeader && !hasSearingHeader && sections.implicitEntries.some(e => !e.isEnchant))

  // If both headers exist on item without explicit {exarch}/{eater} tags, infer 2 non-enchant implicits
  const nonEnchantImplicits = sections.implicitEntries.filter(e => !e.isEnchant)
  const bothImplied = hasSearingHeader && hasEaterHeader && nonEnchantImplicits.length >= 2

  return {
    hasExarch: hasExarch || bothImplied,
    hasEater: hasEater || bothImplied,
    exarchEntry: exarchLine ? { rawLine: exarchLine } : (hasExarch && nonEnchantImplicits[0] ? nonEnchantImplicits[0] : null),
    eaterEntry: eaterLine ? { rawLine: eaterLine } : (hasEater && (nonEnchantImplicits[1] || nonEnchantImplicits[0]) ? (nonEnchantImplicits[1] || nonEnchantImplicits[0]) : null)
  }
}

/**
 * Inject one missing Eldritch implicit (exarch or eater) while preserving any existing
 * enchants and any existing implicit of the opposite Eldritch boss.
 */
export function injectSingleEldritchImplicit(rawText, source, modText, existingState = null) {
  const sections = parsePobRawSections(rawText)
  if (sections.implicitsIdx < 0) return null
  const cleanMod = stripTags(modText).text
  if (!cleanMod) return null

  const state = existingState || detectExistingEldritchState(null, rawText)
  const preservedEnchants = sections.implicitEntries.filter(e => e.isEnchant)
  const nextEldritch = []

  if (source === 'exarch') {
    nextEldritch.push({ rawLine: `{exarch}${cleanMod}`, text: cleanMod, tags: new Set(['exarch']), isEnchant: false })
    if (state.hasEater && state.eaterEntry?.rawLine) {
      const eLine = state.eaterEntry.rawLine.startsWith('{') ? state.eaterEntry.rawLine : `{eater}${stripTags(state.eaterEntry.rawLine).text}`
      nextEldritch.push({ rawLine: eLine, text: stripTags(eLine).text, tags: new Set(['eater']), isEnchant: false })
    }
  } else {
    if (state.hasExarch && state.exarchEntry?.rawLine) {
      const xLine = state.exarchEntry.rawLine.startsWith('{') ? state.exarchEntry.rawLine : `{exarch}${stripTags(state.exarchEntry.rawLine).text}`
      nextEldritch.push({ rawLine: xLine, text: stripTags(xLine).text, tags: new Set(['exarch']), isEnchant: false })
    }
    nextEldritch.push({ rawLine: `{eater}${cleanMod}`, text: cleanMod, tags: new Set(['eater']), isEnchant: false })
  }

  const headerLines = [...sections.headerLines]
  if ((source === 'exarch' || state.hasExarch) && !headerLines.some(l => /^Searing Exarch Item$/i.test(l.trim()))) {
    headerLines.push('Searing Exarch Item')
  }
  if ((source === 'eater' || state.hasEater) && !headerLines.some(l => /^Eater of Worlds Item$/i.test(l.trim()))) {
    headerLines.push('Eater of Worlds Item')
  }

  return rebuildPobRaw({
    headerLines,
    implicitEntries: [...preservedEnchants, ...nextEldritch],
    explicitEntries: sections.explicitEntries,
    footerLines: sections.footerLines
  })
}

function inferBuildProfile(snapshot, resistanceProfile = null) {
  const m = snapshot?.metrics || {}
  const mech = resolveBuildMechanics(snapshot)
  const exemptSet = new Set(resistanceProfile?.exemptElementalKeys || [])
  const fireDeficit = exemptSet.has('fire') ? 0 : Math.max(0, (Number(m.fireResMax) || 75) - (Number(m.fireRes) || 0))
  const coldDeficit = exemptSet.has('cold') ? 0 : Math.max(0, (Number(m.coldResMax) || 75) - (Number(m.coldRes) || 0))
  const lightningDeficit = exemptSet.has('lightning') ? 0 : Math.max(0, (Number(m.lightningResMax) || 75) - (Number(m.lightningRes) || 0))
  const chaosDeficit = (mech.chaosInoculation || resistanceProfile?.exemptChaos)
    ? 0
    : Math.max(0, 20 - (Number(m.chaosRes) || 0))

  const strDeficit = Math.max(0, (Number(m.reqStr) || 0) - (Number(m.str) || 0))
  const dexDeficit = Math.max(0, (Number(m.reqDex) || 0) - (Number(m.dex) || 0))
  const intDeficit = Math.max(0, (Number(m.reqInt) || 0) - (Number(m.int) || 0))

  const isMinion = m.activeDpsField === 'MinionDPS' || (Number(m.minionDps) || 0) > (Number(m.totalDps) || 0) * 0.5 || m.isMinionSkill === true
  const hitDeficit = !mech.resoluteTechnique &&
    m.cannotBeEvaded !== true &&
    m.isAttackSkill !== false &&
    !isMinion &&
    (Number(m.hitChance) || 100) < 98.5 &&
    Number(m.hitChance) > 0

  const esBypassed = mech.eldritchBattery || mech.theAgnostic || mech.divineFlesh || mech.allDamageBypassesEs
  const isCiOrEs = mech.chaosInoculation || (!esBypassed && (Number(m.energyShield) || 0) > (Number(m.life) || 0) * 0.9)
  const protectedMinionList = (Array.isArray(snapshot?.minionSurvivalList) ? snapshot.minionSurvivalList : [])
    .filter(x =>
      x &&
      x.known === true &&
      x.protected === true &&
      x.hasMinionInstability !== true &&
      x.tier !== 'utility_golem' &&
      x.tier !== 'auto_resummon' &&
      x.tier !== 'exempt' &&
      x.tier !== 'temporary'
    )
  const minionHasEleGap = protectedMinionList.some(x =>
    (Number(x.fireRes) || 0) < (Number(x.fireResMax) || 75) - 0.5 ||
    (Number(x.coldRes) || 0) < (Number(x.coldResMax) || 75) - 0.5 ||
    (Number(x.lightningRes) || 0) < (Number(x.lightningResMax) || 75) - 0.5
  ) || (
    m.minionSurvivalKnown === true &&
    m.minionSurvivalProtected === true &&
    m.hasMinionInstability !== true &&
    (
      (Number(m.minionFireRes) || 0) < (Number(m.minionFireResMax) || 75) - 0.5 ||
      (Number(m.minionColdRes) || 0) < (Number(m.minionColdResMax) || 75) - 0.5 ||
      (Number(m.minionLightningRes) || 0) < (Number(m.minionLightningResMax) || 75) - 0.5
    )
  )
  const minionNeedsSurvival = minionHasEleGap || protectedMinionList.some(x =>
    (Number(x.chaosRes) || 0) < 20 ||
    ((Number(x.life) || 0) + (Number(x.energyShield) || 0)) < 12000 ||
    ((Number(x.physMaxHit) || 0) > 0 && (Number(x.physMaxHit) || 0) < 15000)
  ) || (
    m.minionSurvivalKnown === true &&
    m.minionSurvivalProtected === true &&
    m.hasMinionInstability !== true &&
    (
      (Number(m.minionChaosRes) || 0) < 20 ||
      ((Number(m.minionLife) || 0) + (Number(m.minionEnergyShield) || 0)) < 12000 ||
      ((Number(m.minionPhysMaxHit) || 0) > 0 && (Number(m.minionPhysMaxHit) || 0) < 15000)
    )
  )
  const isDot = (Number(m.totalDotDps) || 0) > (Number(m.totalDps) || 0) * 0.45
  const isCrit = mech.neverCrit ? false : (mech.perfectAgony || (Number(m.critChance) || 0) >= 25)
  const noCritMulti = Boolean(mech.noCritMultiplier && !mech.perfectAgony)
  const isTrigger = (Number(m.triggerRate) || 0) > 0
  const needsSuppression = !mech.acrobatics && (Number(m.spellSuppressionChance) || 0) >= 30 && (Number(m.spellSuppressionChance) || 0) < 100
  const effCastPool = mech.eldritchBattery
    ? (Number(m.manaUnreserved) || 0) + (Number(m.energyShield) || 0)
    : (Number(m.manaUnreserved) || 0)
  const hasManaIssue = !mech.bloodMagic && effCastPool < Math.max(40, (Number(m.manaCost) || 0) * 1.5)

  return {
    eleDeficits: [
      { el: 'fire', deficit: fireDeficit },
      { el: 'cold', deficit: coldDeficit },
      { el: 'lightning', deficit: lightningDeficit }
    ].filter(d => d.deficit >= 1).sort((a, b) => b.deficit - a.deficit),
    chaosDeficit,
    attrDeficits: [
      { key: 'str', deficit: strDeficit },
      { key: 'dex', deficit: dexDeficit },
      { key: 'int', deficit: intDeficit }
    ].filter(d => d.deficit >= 1).sort((a, b) => b.deficit - a.deficit),
    hitDeficit,
    isCiOrEs,
    esBypassed,
    isMinion,
    minionHasEleGap,
    minionNeedsSurvival,
    isDot,
    isCrit,
    neverCrit: mech.neverCrit,
    noCritMulti,
    perfectAgony: mech.perfectAgony,
    acrobatics: mech.acrobatics,
    vaalPact: mech.vaalPact,
    noLifeRegen: mech.noLifeRegen,
    avatarOfFire: mech.avatarOfFire,
    necromanticAegis: mech.necromanticAegis,
    isTrigger,
    needsSuppression,
    hasManaIssue,
    mech
  }
}

function isSlotShield(slot, rawText = '') {
  const itemType = String(slot?.itemType || '').trim().toLowerCase()
  if (itemType === 'shield') return true
  if (itemType && itemType !== 'weapon 2') return false
  const text = `${slot?.baseName || ''} ${slot?.name || ''} ${rawText || ''}`
  return /\b(?:shield|buckler|bundle)\b|盾|圆盾|鸢盾|塔盾|魔盾|刺盾/i.test(text) || /Chance to Block:/i.test(text)
}

function craftMatchesSlotItemType(craft, slot, rawText = '') {
  if (!Array.isArray(craft?.itemTypes) || craft.itemTypes.length === 0) return true
  if (craft.itemTypes.includes('Shield')) {
    return isSlotShield(slot, rawText)
  }
  const slotType = String(slot?.itemType || '').trim().toLowerCase()
  return craft.itemTypes.some(t => String(t).toLowerCase() === slotType)
}

function selectSelfCraftBenchCandidates(slot, rawText, craftability, buildProfile, slotWeightEntry, objective) {
  if (!craftability.canBenchCraft) return []
  const slotName = slot.slotName
  const picked = []
  const seenIds = new Set()
  const tryAdd = (craft) => {
    if (!craft || seenIds.has(craft.id)) return
    if (!craft.slots.includes(slotName)) return
    if (!craftMatchesSlotItemType(craft, slot, rawText)) return
    if (!canUseAffix(craftability, craft.affix)) return
    const applied = applyBenchCraft(rawText, craft, craftability)
    if (!applied) return
    seenIds.add(craft.id)
    picked.push({
      id: `bench:${craft.id}`,
      rawText: applied.rawText,
      craftingSteps: [applied.step],
      summaryZh: craft.labelZh
    })
  }

  // 1. Prioritize actual character resistance / attribute / accuracy deficits
  if (buildProfile.eleDeficits.length > 0 && canUseAffix(craftability, 'suffix')) {
    if (buildProfile.eleDeficits.length >= 2) {
      const pair = [buildProfile.eleDeficits[0].el, buildProfile.eleDeficits[1].el].sort().join('_')
      const dualId = pair === 'cold_fire'
        ? 'res_fire_cold'
        : (pair === 'fire_lightning' ? 'res_fire_lightning' : 'res_cold_lightning')
      tryAdd(BENCH_CRAFTS.find(c => c.id === dualId))
    }
    tryAdd(BENCH_CRAFTS.find(c => c.id === `res_${buildProfile.eleDeficits[0].el}`))
  }

  if (buildProfile.attrDeficits.length > 0 && canUseAffix(craftability, 'suffix')) {
    tryAdd(BENCH_CRAFTS.find(c => c.id === `attr_${buildProfile.attrDeficits[0].key}`))
  }

  if (buildProfile.hitDeficit && canUseAffix(craftability, 'suffix')) {
    tryAdd(BENCH_CRAFTS.find(c => c.id === 'accuracy'))
  }

  if (buildProfile.chaosDeficit >= 10 && canUseAffix(craftability, 'suffix')) {
    tryAdd(BENCH_CRAFTS.find(c => c.id === 'res_fire_chaos'))
  }

  // 1b. Prioritize minion elemental res / life bench craft when protected minions are fragile or uncapped
  //     Strictly follows PoE Data/ModMaster.lua: both are SUFFIXes (Ring/Amulet hybrid res, Shield 20% / Ring 15% life)
  if (buildProfile.minionHasEleGap && canUseAffix(craftability, 'suffix')) {
    tryAdd(BENCH_CRAFTS.find(c => c.id === 'minion_res_jewellery'))
  }
  if (buildProfile.minionNeedsSurvival && canUseAffix(craftability, 'suffix')) {
    tryAdd(BENCH_CRAFTS.find(c => c.id === 'minion_life_shield'))
    tryAdd(BENCH_CRAFTS.find(c => c.id === 'minion_life_ring'))
  }

  // 2. High-value offensive / defensive bench crafts tailored to build & slot weights
  const weightEntries = Array.isArray(slotWeightEntry?.statWeights) ? slotWeightEntry.statWeights : []
  const eligible = BENCH_CRAFTS.filter(c =>
    c.slots.includes(slotName) &&
    craftMatchesSlotItemType(c, slot, rawText) &&
    canUseAffix(craftability, c.affix) &&
    !seenIds.has(c.id) &&
    !c.id.startsWith('res_') &&
    !c.id.startsWith('attr_')
  )

  const isNecroAegisShield = Boolean(buildProfile.necromanticAegis && isSlotShield(slot, rawText))
  const scored = eligible.map(craft => {
    // Hard mechanic suppressions for irrelevant bench crafts
    if (buildProfile.neverCrit && craft.id.includes('crit')) return { craft, score: -1 }
    if (buildProfile.noCritMulti && craft.id.includes('crit_multi')) return { craft, score: -1 }
    if (buildProfile.esBypassed && craft.id.startsWith('es_')) return { craft, score: -1 }
    if (buildProfile.mech?.chaosInoculation && craft.id.startsWith('life_')) return { craft, score: -1 }
    if (buildProfile.mech?.resoluteTechnique && craft.id === 'accuracy') return { craft, score: -1 }

    let score = 0
    for (const w of weightEntries) {
      const idStr = `${w?.id || ''} ${w?.label || ''} ${w?.labelZh || ''}`.toLowerCase()
      const val = Number(w?.gainScore ?? w?.weight) || 0
      if (val > 0 && Array.isArray(craft.statKeywords) && craft.statKeywords.some(kw => idStr.includes(kw.toLowerCase()))) {
        score = Math.max(score, val)
      }
    }
    if (score === 0) {
      if (isNecroAegisShield) {
        if (craft.id.includes('minion')) score = 1.4
        else if (craft.id.startsWith('life_') || craft.id.startsWith('es_')) score = 0.05
        else score = 0.25
      } else if (craft.id === 'ms_boots') score = 0.8
      else if (craft.id.startsWith('life_')) score = buildProfile.isCiOrEs ? 0.05 : (objective === 'ehp' ? 1.1 : 0.85)
      else if (craft.id.startsWith('es_')) score = buildProfile.isCiOrEs ? 1.15 : 0.35
      else if (craft.id.startsWith('phys_taken_as_')) score = objective === 'ehp' ? 1.0 : 0.75
      else if (craft.id === 'minion_res_jewellery' || craft.id === 'minion_life_shield' || craft.id === 'minion_life_ring') {
        score = buildProfile.minionNeedsSurvival ? 1.35 : (buildProfile.isMinion ? 0.65 : 0.02)
      } else if (craft.id.includes('minion')) score = buildProfile.isMinion ? 1.1 : 0.05
      else if (craft.id.includes('dot_multi')) score = buildProfile.perfectAgony ? 0.05 : (buildProfile.isDot ? 1.05 : 0.1)
      else if (craft.id.includes('crit')) score = buildProfile.perfectAgony ? 1.2 : (buildProfile.isCrit ? 1.0 : 0.35)
      else if (craft.id.includes('speed') || craft.id.includes('dmg') || craft.id.includes('edwa')) {
        score = objective === 'dps' ? 1.0 : 0.75
      } else if (craft.id === 'mana_cost_minus') {
        score = buildProfile.hasManaIssue ? 0.9 : 0.2
      } else {
        score = 0.25
      }
    }
    return { craft, score }
  }).filter(x => x.score >= 0).sort((a, b) => b.score - a.score)

  for (const { craft } of scored) {
    if (picked.length >= 4) break
    tryAdd(craft)
  }

  return picked
}

function selectEldritchCandidatesForSlot(slot, rawText, craftability, buildProfile, objective) {
  if (!craftability.canEldritch || !ELDRITCH_SLOTS.has(slot.slotName)) return []
  const slotPool = LESSER_ELDRITCH_IMPLICITS[slot.slotName]
  if (!slotPool) return []

  const existingState = detectExistingEldritchState(slot, rawText)
  if (existingState.hasExarch && existingState.hasEater) return []

  const pickFromBoss = (source, list, maxCount = 2) => {
    const filteredList = list.filter(entry => {
      const id = entry.id || ''
      const prof = entry.profile || []
      if (buildProfile.neverCrit && prof.includes('crit')) return false
      if (buildProfile.noCritMulti && id.includes('crit_multi')) return false
      if (buildProfile.esBypassed && prof.includes('es')) return false
      if ((buildProfile.vaalPact || buildProfile.noLifeRegen || buildProfile.mech?.chaosInoculation) && id === 'boots_eater_life_regen') return false
      if (buildProfile.avatarOfFire && (id === 'gloves_eater_cold_exp' || id === 'gloves_eater_light_exp')) return false
      if (buildProfile.acrobatics && id === 'gloves_eater_supp') return false
      return true
    })
    const scored = filteredList.map(entry => {
      let score = 0.3
      const prof = entry.profile || []
      if (prof.includes('all')) score += 0.35
      if (prof.includes('ehp') && objective === 'ehp') score += 0.5
      if (prof.includes('minion') && buildProfile.isMinion) score += 0.8
      if (entry.id === 'helm_exarch_minion_life' && buildProfile.minionNeedsSurvival) score += 0.6
      if (prof.includes('minion') && !buildProfile.isMinion && !buildProfile.minionNeedsSurvival) score -= 0.4
      if (prof.includes('dot') && buildProfile.isDot && !buildProfile.perfectAgony) score += 0.65
      if (prof.includes('crit') && (buildProfile.isCrit || buildProfile.perfectAgony)) score += 0.55
      if (prof.includes('es') && buildProfile.isCiOrEs) score += 0.65
      if (prof.includes('es') && !buildProfile.isCiOrEs) score -= 0.25
      if (prof.includes('suppression') && buildProfile.needsSuppression) score += 0.7
      if (prof.includes('resGap') && buildProfile.eleDeficits.length > 0) score += 0.8
      if (prof.includes('chaosGap') && buildProfile.chaosDeficit >= 10) score += 0.65
      if (prof.includes('trigger') && buildProfile.isTrigger) score += 0.7
      if (prof.includes('mana') && buildProfile.hasManaIssue) score += 0.5
      return { entry, score }
    }).sort((a, b) => b.score - a.score)

    const out = []
    for (const { entry } of scored.slice(0, maxCount)) {
      const nextRaw = injectSingleEldritchImplicit(rawText, source, entry.mod, existingState)
      if (!nextRaw || nextRaw.trim() === rawText.trim()) continue
      const bossZh = source === 'exarch' ? '红王次级余烬' : '蓝王次级溶液'
      out.push({
        id: `eldritch:${entry.id}`,
        source,
        rawText: nextRaw,
        craftingSteps: [{
          type: 'eldritch',
          tier: 'lesser',
          source,
          sources: [source],
          expectedRolls: 4,
          implicits: [entry.mod],
          label: `${bossZh}：${entry.labelZh}`
        }],
        summaryZh: `${bossZh} ${entry.labelZh}`
      })
    }
    return out
  }

  const results = []
  if (!existingState.hasExarch) {
    results.push(...pickFromBoss('exarch', slotPool.exarch || [], 2))
  }
  if (!existingState.hasEater) {
    results.push(...pickFromBoss('eater', slotPool.eater || [], 2))
  }
  return results
}

/**
 * Generate deduplicated low-cost self-craft candidates for all currently equipped
 * non-corrupted, non-mirrored Rare items (Crafting Bench + missing Lesser Eldritch implicits).
 */
export function buildSelfCraftCandidates({
  snapshot,
  slotWeights = [],
  resistanceProfile = null,
  objective = 'balanced'
} = {}) {
  const slots = Array.isArray(snapshot?.slots) ? snapshot.slots : []
  const weightBySlot = new Map((Array.isArray(slotWeights) ? slotWeights : []).map(w => [w.slotName, w]))
  const buildProfile = inferBuildProfile(snapshot, resistanceProfile)

  const candidates = []
  for (const slot of slots) {
    if (!slot || !slot.equipped || slot.isUnique) continue
    const rarity = String(slot.rarity || '').toUpperCase()
    if (rarity && rarity !== 'RARE') continue
    if (slot.corrupted) continue
    const rawText = String(slot.raw || '').trim()
    if (!rawText) continue

    const craftability = inspectCraftability(null, { text: rawText, rarity: slot.rarity || 'RARE' }, slot.slotName)
    if (!craftability.canModify) continue
    if (slot.hasSpecialInfluence) {
      craftability.canEldritch = false
    }

    const slotWeightEntry = weightBySlot.get(slot.slotName) || null
    const benchCands = selectSelfCraftBenchCandidates(slot, rawText, craftability, buildProfile, slotWeightEntry, objective)
    const eldritchCands = selectEldritchCandidatesForSlot(slot, rawText, craftability, buildProfile, objective)

    const seenRaw = new Set([rawText])
    for (const c of [...benchCands, ...eldritchCands]) {
      const clean = c.rawText.trim()
      if (!clean || seenRaw.has(clean)) continue
      seenRaw.add(clean)
      candidates.push({
        id: `selfCraft::${slot.slotName}::${c.id}`,
        slotName: slot.slotName,
        slotInfo: slot,
        variantId: c.id,
        rawText: clean,
        craftingSteps: c.craftingSteps,
        summaryZh: c.summaryZh
      })
    }
  }

  return candidates
}

/**
 * Run a single-batch Headless PoB evaluation of all low-cost self-craft probes across
 * equipped rare slots, enforce constraintGuard, estimate currency cost, and pick the
 * strongest valid self-craft upgrade per slot.
 */
export async function runSelfCraftProbe(runtime, {
  snapshot,
  slotWeights = [],
  preferences = {},
  resistanceProfile = null,
  costEstimator = null,
  league = '',
  buildContext = null,
  expectedPobVersion = null,
  onProgress = null,
  signal = null
} = {}) {
  const objective = preferences?.objective || 'balanced'
  const estimator = costEstimator || new CostEstimator()
  const candidates = buildSelfCraftCandidates({
    snapshot,
    slotWeights,
    resistanceProfile,
    objective
  })

  const isOnline = runtime?.mode === 'online'
  if (!candidates.length || (!isOnline && typeof runtime?.call !== 'function')) {
    return { items: [], bySlot: {}, intercepted: [], evaluatedCount: 0 }
  }

  const candidateList = candidates.map(c => ({
    id: c.id,
    slotName: c.slotName,
    rawText: c.rawText
  }))

  const evalResponse = isOnline
    ? await runtime.evaluateCandidateItems({
        ...(buildContext || {}),
        candidates: candidateList
      }, {
        expectedPobVersion,
        taskKind: 'selfCraft',
        onProgress,
        signal
      })
    : await runtime.call('evaluateCandidateItems', {
        useCurrentBuild: true,
        objective,
        candidates: candidateList
      }, { signal })

  const candById = new Map(candidates.map(c => [c.id, c]))
  const guardOptions = {
    ...(resistanceProfile ? { resistanceProfile } : {}),
    ...(snapshot ? { snapshot } : {})
  }
  const passedBySlot = new Map()
  const intercepted = []

  for (const outcome of evalResponse?.results || []) {
    const meta = candById.get(outcome.id)
    if (!meta || !outcome.ok) continue

    const check = evaluateConstraints({
      before: outcome.before,
      after: outcome.after,
      delta: outcome.delta,
      slotInfo: meta.slotInfo,
      isTradeUpgrade: true,
      options: {
        ...guardOptions,
        slotName: meta.slotName,
        replacementRawText: meta.rawText
      },
      preferences
    })

    const costEstimate = estimator.estimateCraftingStepsCost(meta.craftingSteps, { league })
    const sLabel = slotLabel(meta.slotName)
    const stepSummary = meta.craftingSteps.map(s => s.label).join(' + ')
    const card = attachReadOnlySwapHealthImpact(attachValueMetrics({
      id: `selfCraft:${meta.slotName}:${meta.variantId}`,
      category: 'selfCraft',
      subType: meta.craftingSteps.some(s => s.type === 'eldritch') ? 'eldritch' : 'bench',
      slotName: meta.slotName,
      slotLabel: sLabel,
      itemName: meta.slotInfo?.name || meta.slotInfo?.baseName || '',
      title: `${sLabel}低成本自改：${meta.summaryZh}`,
      subtitle: `${stepSummary} · 估算花费 ${costEstimate.displayText}`,
      craftingSteps: meta.craftingSteps,
      costEstimate,
      costDisplayText: costEstimate.displayText,
      priceText: costEstimate.displayText,
      delta: outcome.delta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      mechanicPenalty: check.mechanicPenalty || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: {
        type: 'equipItem',
        slotName: meta.slotName,
        rawText: meta.rawText
      }
    }, null, {
      craftCostDivine: costEstimate.divine,
      totalCostDivine: costEstimate.divine
    }), snapshot, outcome.before, outcome.after, outcome.delta, {
      scenario: preferences?.scenario || 'pinnacle'
    })

    if (!check.passed) {
      intercepted.push(card)
      continue
    }

    if (card.effectiveScore < SELF_CRAFT_MIN_SCORE) continue

    const prev = passedBySlot.get(meta.slotName)
    if (!prev || card.effectiveScore > prev.effectiveScore + 0.1 ||
      (Math.abs(card.effectiveScore - prev.effectiveScore) <= 0.1 && (card.costEstimate?.chaos ?? 999) < (prev.costEstimate?.chaos ?? 999))) {
      passedBySlot.set(meta.slotName, card)
    }
  }

  const items = [...passedBySlot.values()].sort((a, b) => {
    const diff = (b.effectiveScore ?? b.score ?? 0) - (a.effectiveScore ?? a.score ?? 0)
    if (diff !== 0) return diff
    return (b.valuePerDivine ?? 0) - (a.valuePerDivine ?? 0)
  })
  const bySlot = Object.fromEntries(items.map(card => [card.slotName, card]))

  return {
    items,
    bySlot,
    intercepted,
    evaluatedCount: candidates.length
  }
}
