import { ADVISOR_SCENARIOS, normalizeScenario } from '../../../shared/pobAdvisor.js'
import { resolveBuildMechanics } from './buildMechanics.js'

const DEFENSIVE_MOD_LINE_RE = /resistance|damage\s+(?:from\s+hits\s+|over\s+time\s+)?taken\s+as|reduced\s+(?:fire|cold|lightning|chaos|elemental)\s+damage\s+taken|chance\s+to\s+avoid\s+(?:being\s+)?(?:chilled|frozen|shocked|ignited|elemental\s+ailments)|cannot\s+be\s+(?:chilled|frozen|shocked|ignited)|reduced\s+effect\s+of\s+(?:chill|shock|ignite|non-damaging\s+ailments)\s+on\s+you|(?:unaffected|immune)\s+by\s+(?:chill|shock|freeze|ignite|withered)/i

function isDefensiveModLine(line) {
  return DEFENSIVE_MOD_LINE_RE.test(String(line || ''))
}

function isTinctureItem(flask) {
  if (!flask) return false
  if (flask.isTincture === true || String(flask.itemType || '').toLowerCase() === 'tincture') return true
  return /\btincture\b|酊剂/i.test(`${flask.baseName || ''} ${flask.name || ''}`)
}

function collectStructuredCorpus(snapshot) {
  const itemNames = []
  const offensiveMods = []
  const enabledSkills = []
  const mainGroupSkills = []
  const mainGroupGemNames = []
  const passiveNames = []

  for (const slot of snapshot?.slots || []) {
    if (slot?.equipped === false) continue
    if (slot.name) itemNames.push(String(slot.name))
    for (const mod of slot.mods || []) {
      if (mod && !isDefensiveModLine(mod)) offensiveMods.push(String(mod))
    }
  }
  for (const jewel of snapshot?.jewels || []) {
    if (jewel.name) itemNames.push(String(jewel.name))
    for (const mod of jewel.mods || []) {
      if (mod && !isDefensiveModLine(mod)) offensiveMods.push(String(mod))
    }
  }
  for (const flask of snapshot?.flasks || []) {
    if (flask.name) itemNames.push(String(flask.name))
    if (flask.baseName) itemNames.push(String(flask.baseName))
    for (const mod of flask.mods || []) {
      if (mod && !isDefensiveModLine(mod)) offensiveMods.push(String(mod))
    }
  }
  for (const p of snapshot?.allocatedPassives || []) {
    if (p?.name) passiveNames.push(String(p.name))
    for (const stat of p?.stats || []) {
      if (stat && !isDefensiveModLine(stat)) offensiveMods.push(String(stat))
    }
  }
  for (const ks of snapshot?.metrics?.allocatedKeystones || []) {
    if (ks) passiveNames.push(String(ks))
  }
  if (snapshot?.summary?.ascendClassName) {
    passiveNames.push(String(snapshot.summary.ascendClassName))
  }
  if (snapshot?.summary?.mainSkillName) {
    mainGroupSkills.push(String(snapshot.summary.mainSkillName))
  }

  for (const group of snapshot?.skills || []) {
    if (group?.enabled === false) continue
    for (const gem of group.gems || []) {
      if (gem?.enabled !== false && gem?.name) {
        const name = String(gem.name)
        enabledSkills.push(name)
        if (group.isMain) {
          mainGroupSkills.push(name)
          mainGroupGemNames.push(name)
        }
      }
    }
  }

  const skillsText = enabledSkills.join('\n').toLowerCase()
  const mainSkillsText = mainGroupSkills.join('\n').toLowerCase()
  const modsText = offensiveMods.join('\n').toLowerCase()
  const namesText = itemNames.join('\n').toLowerCase()
  const passivesText = passiveNames.join('\n').toLowerCase()
  const generalCorpus = [namesText, modsText, skillsText, passivesText].filter(Boolean).join('\n')

  return {
    skillsText,
    mainSkillsText,
    mainGroupGemNames,
    modsText,
    namesText,
    passivesText,
    generalCorpus
  }
}

function detectChillSource(snapshot, c) {
  const m = snapshot?.metrics || {}
  // Guaranteed external chill applicators (independent of main skill Elemental Focus / damage type)
  const hasExternalChill =
    /\bsummon skitterbots\b|\bskitterbots\b|\bvortex\b|\bcreeping frost\b|\bcold snap\b|\bbonechill\b|\bsiphoning trap\b|\bwintertide brand\b/i.test(c.skillsText) ||
    /\baquamarine flask\b/i.test(c.namesText) ||
    /\bshaper of winter\b|\bchilling presence\b/i.test(`${c.passivesText}\n${c.modsText}`) ||
    /chilled ground|chills nearby enemies|nearby enemies are chilled|all damage(?: with hits)? can chill|hits always chill/i.test(c.modsText)

  if (hasExternalChill) return true

  // Prefer native PoB main-skill chill capability when present (accounts for Elemental Focus, Brutality, Secrets of Suffering, Cold hits, etc.)
  if (typeof m.mainCanChill === 'boolean') {
    return m.mainCanChill
  }
  if (Number(m.coldHitAverage) > 0) {
    return !/\belemental focus\b|\bbrutality\b/i.test(c.mainSkillsText)
  }

  // Fallback for pure-JS snapshots without Lua mainCanChill:
  // Only inspect main skill / main group gems and explicit offensive cold damage mods (never resistance / taken-as lines).
  if (/\belemental focus\b|\bbrutality\b/i.test(c.mainSkillsText)) {
    return false
  }
  const hasColdMainSkill = /\b(?:ice|frost|cold|winter|glacial|freezing|icicle|eye of winter|arctic|hatred|hypothermia|ice bite|cold penetration)\b/i.test(c.mainSkillsText)
  const hasOffensiveColdMod = /adds\s+\d+\s+to\s+\d+\s+cold damage|converted to cold damage|as extra cold damage|chance to chill/i.test(c.modsText)
  return hasColdMainSkill || hasOffensiveColdMod
}

function detectShockSource(snapshot, c) {
  const m = snapshot?.metrics || {}
  const hasExternalShock =
    /\bsummon skitterbots\b|\bskitterbots\b|\bovercharge\b|\bshock nova\b|\bstorm brand\b|\borb of storms\b|\bgalvanic field\b/i.test(c.skillsText) ||
    /\bvessel of vinktar\b/i.test(c.namesText) ||
    /\bshaper of storms\b/i.test(`${c.passivesText}\n${c.modsText}`) ||
    /shocked ground|nearby enemies are shocked|all damage(?: with hits)? can shock|hits always shock/i.test(c.modsText)

  if (hasExternalShock) return true

  if (typeof m.mainCanShock === 'boolean') {
    return m.mainCanShock
  }
  if (Number(m.lightningHitAverage) > 0) {
    return !/\belemental focus\b|\bbrutality\b/i.test(c.mainSkillsText)
  }

  if (/\belemental focus\b|\bbrutality\b/i.test(c.mainSkillsText)) {
    return false
  }
  const hasLightningMainSkill = /\b(?:lightning|arc|spark|ball lightning|storm|shock|smite|wrath|lightning penetration|static strike|crackling lance|divine ire|penance brand|galvanic|thunder|voltaxic)\b/i.test(c.mainSkillsText)
  const hasOffensiveLightningMod = /adds\s+\d+\s+to\s+\d+\s+lightning damage|converted to lightning damage|as extra lightning damage|chance to shock/i.test(c.modsText)
  return hasLightningMainSkill || hasOffensiveLightningMod
}

function detectWitherSource(c) {
  // Never match bare "chaos" across gear/resistances — require an actual Wither source
  if (/\bwither\b|\bwithering step\b|\bwithering touch\b/i.test(c.skillsText)) {
    return true
  }
  if (/\bwithering presence\b|\bnature's reprisal\b|\bunnatural strength\b|\boverwhelming malice\b/i.test(`${c.passivesText}\n${c.modsText}`)) {
    return true
  }
  if (/\bunholy might\b|\bsin's rebirth\b/i.test(`${c.modsText}\n${c.namesText}\n${c.passivesText}`)) {
    return true
  }
  // Explicit withered application mod lines (exclude "The Writhing Jar" / "Withering Jar" worm flask)
  const cleanedMods = c.modsText.replace(/withering jar/gi, '')
  if (/\b(?:inflict|apply|applies|inflicts|chance to)\b[^\n]*\bwithered\b|\bwithered on hit\b|\bwithering\b/i.test(cleanedMods)) {
    return true
  }
  return false
}

function detectRageSource(snapshot, c) {
  const m = snapshot?.metrics || {}
  const maxFromMetrics = Number(m.maximumRage)
  const defaultRage = Number.isFinite(maxFromMetrics) && maxFromMetrics >= 1 ? Math.floor(maxFromMetrics) : 30
  if (m.canGainRage === true) {
    return { hasRage: true, defaultRage, maxRage: Math.max(30, defaultRage) }
  }
  const hasRageSkill = /\brage(?:\s+support)?\b|\bberserk\b|\bvengeful cry\b|\brage vortex\b/i.test(c.skillsText)
  const hasRagePassive = /\bcrave the slaughter\b|\brite of ruin\b|\bwar bringer\b|\bchainbreaker\b|\bvengeful commander\b|\bberserking\b/i.test(c.passivesText)
  const hasRageMod = /(?:gain|grants?)\s+(?:\d+\s+)?rage\s+on\s+(?:melee\s+|attack\s+)?hit|rage\s+on\s+(?:melee\s+|attack\s+)?hit|regenerate\s+[\d.]+\s+rage\s+per\s+second|gain\s+\d+\s+rage\s+when\s+you\s+warcry|inherent\s+loss\s+of\s+rage|kaom's spirit|redblade banner/i.test(`${c.modsText}\n${c.namesText}`)
  if (m.canGainRage === false) {
    // Respect PoB Lua negative signal unless explicit rage mod/skill exists on secondary setup
    const hasExplicit = hasRageSkill || hasRageMod
    return { hasRage: hasExplicit, defaultRage, maxRage: Math.max(30, defaultRage) }
  }
  const hasRage = hasRageSkill || hasRagePassive || hasRageMod
  return { hasRage, defaultRage, maxRage: Math.max(30, defaultRage) }
}

function detectTrinitySource(c) {
  // Strictly match elemental Trinity / Greater Trinity — NEVER Unholy Trinity (不洁三体不吃元素三体共鸣)
  return (c.mainGroupGemNames || []).some(name =>
    /^(?:greater\s+)?trinity(?:\s+support)?$/i.test(String(name || '').trim())
  )
}

function detectFortifySource(snapshot, c) {
  const m = snapshot?.metrics || {}
  if (m.canFortify === true) return true
  if (/\bfortify(?:\s+support)?\b|\bvigilant strike\b/i.test(c.skillsText)) return true
  if (/\bfortitude\b|\boverlord\b/i.test(c.passivesText)) return true
  if (
    /fortify\s+on\s+melee\s+hit|melee\s+hits\s+(?:have\s+[^\n]*chance\s+to\s+)?fortify|fortification\s+on\s+melee\s+hit|you\s+have\s+\d+\s+fortification|gain\s+\d+\s+fortification|grants?\s+fortify|kingmaker/i.test(`${c.modsText}\n${c.namesText}`)
  ) {
    return true
  }
  return false
}

function detectElusiveSource(snapshot, c) {
  const m = snapshot?.metrics || {}
  if (m.canBeElusive === true) return true
  if (/\bnightblade(?:\s+support)?\b|\bwithering step\b/i.test(c.skillsText)) return true
  if (/\bmistwalker\b|\bno witnesses\b|\bfrom the shadows\b/i.test(c.passivesText)) return true
  if (/(?:gain|grants?)\s+elusive|elusive\s+on\s+(?:critical\s+strike|kill)|chance\s+to\s+gain\s+elusive/i.test(c.modsText)) {
    return true
  }
  return false
}

function detectTailwindSource(c) {
  if (/\bgathering winds\b/i.test(c.passivesText)) return true
  if (/(?:you\s+have|gain|grants?)\s+tailwind|tailwind\s+(?:on\s+critical\s+strike|if\s+you\s+have\s+dealt\s+a\s+critical)/i.test(c.modsText)) {
    return true
  }
  return false
}

function detectLeechSources(snapshot, c, mech = null) {
  const m = snapshot?.metrics || {}
  const bm = mech || resolveBuildMechanics(snapshot)
  const combined = `${c.modsText}\n${c.passivesText}`
  const hasLifeLeech =
    bm.canLeechLifeOnFullLife === true ||
    m.hasLifeLeech === true ||
    Number(m.lifeLeechRate) > 0 ||
    /\blife leech(?:\s+support)?\b/i.test(c.skillsText) ||
    /leeched\s+as\s+life|\bbrutal fervour\b|\blust for carnage\b|\bvitality void\b/i.test(combined)
  const hasEsLeech =
    bm.canLeechEsOnFullEs === true ||
    m.hasEsLeech === true ||
    Number(m.esLeechRate) > 0 ||
    /\benergy leech(?:\s+support)?\b/i.test(c.skillsText) ||
    /leeched\s+as\s+energy\s+shield|\bghost reaver\b|\bsoul drinker\b|\bethereal feast\b|\blight eater\b|\bvoracious\b/i.test(combined)
  const hasManaLeech =
    m.hasManaLeech === true ||
    Number(m.manaLeechRate) > 0 ||
    /\bmana leech(?:\s+support)?\b/i.test(c.skillsText) ||
    /leeched\s+as\s+mana|\bessence sap\b|\bspirit void\b|\bfuel the fight\b|\bclever thief\b/i.test(combined)
  return {
    hasLeech: hasLifeLeech || hasEsLeech || hasManaLeech,
    hasLifeLeech,
    hasEsLeech,
    hasManaLeech,
    overleechLife: bm.canLeechLifeOnFullLife === true,
    overleechEs: bm.canLeechEsOnFullEs === true
  }
}

function detectFeedingFrenzySource(c) {
  return (
    /\bfeeding frenzy(?:\s+support)?\b/i.test(c.skillsText) ||
    /grants?\s+feeding\s+frenzy|minions\s+have\s+feeding\s+frenzy/i.test(c.modsText)
  )
}

function hasLegacyUnmoddedRalakesh(snapshot) {
  const slots = Array.isArray(snapshot?.slots) ? snapshot.slots : []
  for (const slot of slots) {
    if (!slot || slot.equipped === false) continue
    const label = `${slot.name || ''} ${slot.baseName || ''}`
    if (!/\bralakesh(?:'s impatience)?\b/i.test(label)) continue
    const nonEmptyMods = Array.isArray(slot.mods)
      ? slot.mods.map(m => String(m || '').trim()).filter(Boolean)
      : []
    if (nonEmptyMods.length === 0) return true
  }
  return false
}

function detectFrenzyChargeSource(snapshot, c) {
  const hasCountAsMaxFrenzy =
    /count\s+as\s+having\s+maximum\s+number\s+of\s+frenzy\s+charges/i.test(c.modsText) ||
    hasLegacyUnmoddedRalakesh(snapshot)
  if (hasCountAsMaxFrenzy) return true

  const blocksFrenzyGain =
    /\binner conviction\b/i.test(c.passivesText) ||
    /(?:^|[\n.;,])\s*(?:you\s+)?gain\s+\w+\s+charges\s+instead\s+of\s+frenzy\s+charges\b|cannot\s+gain\s+frenzy\s+charges|maximum\s+frenzy\s+charges\s+is\s+0/i.test(c.modsText)
  if (blocksFrenzyGain) return false

  const cleanedCorpus = c.generalCorpus.replace(
    /grants?\s+\w+\s+charges\s+instead\s+of\s+frenzy\s+charges/gi,
    ''
  )
  return /blood rage|frenzy charge|ice bite|poacher's mark|raider|way of the poacher/i.test(cleanedCorpus)
}

export function inferSmartConfig(snapshot, { scenario = 'pinnacle', hasSavedConfig = false, userOverrides = {} } = {}) {
  const normalizedScenario = normalizeScenario(scenario)
  const scenarioInfo = ADVISOR_SCENARIOS[normalizedScenario]
  const mech = resolveBuildMechanics(snapshot)
  const c = collectStructuredCorpus(snapshot)
  const corpus = c.generalCorpus
  const existingConfig = snapshot?.config || {}
  const flasks = snapshot?.flasks || []
  const hasUtilityFlasks = flasks.some(f => !isTinctureItem(f) && !/life flask|mana flask/i.test(f.baseName || ''))
  const anyFlaskActive = flasks.some(f => f.active)

  const inferred = {}
  const assumptions = []

  // 1. Enemy preset (always explicit so player knows whether calculating mapping or boss)
  const enemyIsBoss = userOverrides.enemyIsBoss ?? (hasSavedConfig && existingConfig.enemyIsBoss ? existingConfig.enemyIsBoss : scenarioInfo.enemyIsBoss)
  inferred.enemyIsBoss = enemyIsBoss
  assumptions.push({
    key: 'enemyIsBoss',
    label: enemyIsBoss === 'Pinnacle' ? '终局 Boss 目标' : '常规刷图目标',
    type: 'select',
    value: enemyIsBoss,
    reason: hasSavedConfig && !userOverrides.enemyIsBoss ? '沿用存档配置' : '场景预设'
  })

  // 2. Utility Flasks toggle
  const hasExplicitFlaskOverride = userOverrides.activateUtilityFlasks !== undefined
  const activateUtilityFlasks = hasExplicitFlaskOverride
    ? Boolean(userOverrides.activateUtilityFlasks)
    : (!hasSavedConfig && hasUtilityFlasks && !anyFlaskActive ? true : anyFlaskActive)
  const luaActivateUtilityFlasks = hasExplicitFlaskOverride
    ? activateUtilityFlasks
    : (!hasSavedConfig && hasUtilityFlasks && !anyFlaskActive ? true : null)
  if (hasUtilityFlasks) {
    assumptions.push({
      key: 'activateUtilityFlasks',
      label: '开启功能药剂',
      type: 'boolean',
      value: activateUtilityFlasks,
      reason: hasExplicitFlaskOverride
        ? '手动设置'
        : (anyFlaskActive ? '构筑已启用药剂' : '自动推导（防抗性/暴击误判）')
    })
  }

  // 3. Detect reliable combat mechanics when no saved config exists (still user-toggleable)
  const detectors = [
    {
      key: 'usePowerCharges',
      label: '满暴击球',
      detect: () => {
        if (mech.neverCrit) {
          return /ralakesh|forbidden power|void battery|badge of the brotherhood|minimum power charges|power charge on kill|gain a power charge when/i.test(corpus)
        }
        return /power charge on critical|power charge|ralakesh|forbidden power|assassin's mark|void battery|badge of the brotherhood/i.test(corpus)
      }
    },
    {
      key: 'useFrenzyCharges',
      label: '满狂怒球',
      detect: () => detectFrenzyChargeSource(snapshot, c)
    },
    {
      key: 'useEnduranceCharges',
      label: '满耐力球',
      detect: () => /enduring cry|endurance charge|ralakesh|unflinching|enduring composure|disciple of the unyielding/i.test(corpus)
    },
    {
      key: 'buffOnslaught',
      label: '猛攻',
      detect: () => /onslaught|silver flask|graceful assault|perserverance|perseverance/i.test(corpus)
    },
    {
      key: 'buffFortification',
      label: '护体',
      detect: () => detectFortifySource(snapshot, c)
    },
    {
      key: 'buffElusive',
      label: '灵巧',
      detect: () => detectElusiveSource(snapshot, c)
    },
    {
      key: 'buffTailwind',
      label: '顺风',
      detect: () => detectTailwindSource(c)
    },
    {
      key: 'feedingFrenzyFeedingFrenzyActive',
      label: '狂噬 Buff',
      detect: () => detectFeedingFrenzySource(c)
    },
    {
      key: 'conditionEnemyChilled',
      label: '敌人冰缓',
      detect: () => detectChillSource(snapshot, c)
    },
    {
      key: 'conditionEnemyShocked',
      label: '敌人感电',
      detect: () => detectShockSource(snapshot, c)
    },
    {
      key: 'conditionEnemyMoving',
      label: '敌人移动/流血增伤',
      detect: () => {
        // Under Crimson Dance, moving does NOT deal extra bleed damage — do not auto-assume moving!
        if (mech.crimsonDance) return false
        return false
      }
    }
  ]

  for (const item of detectors) {
    if (item.key === 'conditionEnemyMoving' && !existingConfig[item.key] && userOverrides[item.key] === undefined) {
      continue
    }
    const detected = item.detect()
    const current = userOverrides[item.key] !== undefined
      ? Boolean(userOverrides[item.key])
      : (hasSavedConfig ? Boolean(existingConfig[item.key]) : detected)

    if (current || detected || existingConfig[item.key]) {
      inferred[item.key] = current
      assumptions.push({
        key: item.key,
        label: item.label,
        type: 'boolean',
        value: current,
        reason: userOverrides[item.key] !== undefined
          ? '手动设置'
          : (hasSavedConfig ? '沿用存档配置' : '根据装备/技能自动推导')
      })
    }
  }

  // 4. Leeching state (syncs generic conditionLeeching + specific Life / ES / Mana leech flags)
  const leech = detectLeechSources(snapshot, c, mech)
  const existingAnyLeech = Boolean(
    existingConfig.conditionLeeching ||
    existingConfig.conditionLeechingLife ||
    existingConfig.conditionLeechingEnergyShield ||
    existingConfig.conditionLeechingMana
  )
  const hasExplicitLeech = userOverrides.conditionLeeching !== undefined
  const leechActive = hasExplicitLeech
    ? Boolean(userOverrides.conditionLeeching)
    : (hasSavedConfig ? existingAnyLeech : leech.hasLeech)
  if (leechActive || leech.hasLeech || existingAnyLeech || hasExplicitLeech) {
    inferred.conditionLeeching = leechActive
    if (leech.hasLifeLeech || existingConfig.conditionLeechingLife || userOverrides.conditionLeechingLife !== undefined) {
      inferred.conditionLeechingLife = userOverrides.conditionLeechingLife !== undefined
        ? Boolean(userOverrides.conditionLeechingLife)
        : leechActive
    }
    if (leech.hasEsLeech || existingConfig.conditionLeechingEnergyShield || userOverrides.conditionLeechingEnergyShield !== undefined) {
      inferred.conditionLeechingEnergyShield = userOverrides.conditionLeechingEnergyShield !== undefined
        ? Boolean(userOverrides.conditionLeechingEnergyShield)
        : leechActive
    }
    if (leech.hasManaLeech || existingConfig.conditionLeechingMana || userOverrides.conditionLeechingMana !== undefined) {
      inferred.conditionLeechingMana = userOverrides.conditionLeechingMana !== undefined
        ? Boolean(userOverrides.conditionLeechingMana)
        : leechActive
    }
    const leechTags = []
    if (leech.hasLifeLeech) leechTags.push('生命')
    if (leech.hasEsLeech) leechTags.push('护盾')
    if (leech.hasManaLeech) leechTags.push('魔力')
    assumptions.push({
      key: 'conditionLeeching',
      label: leechTags.length ? `偷取中（${leechTags.join('/')}）` : '偷取中',
      type: 'boolean',
      value: leechActive,
      reason: hasExplicitLeech
        ? '手动设置'
        : (hasSavedConfig ? '沿用存档配置' : '检测到生命/护盾/魔力偷取来源')
    })
  }

  // 5. Rage stacks (only when build actually has a Rage source)
  const rageInfo = detectRageSource(snapshot, c)
  const hasExplicitRage = userOverrides.multiplierRage !== undefined
  const rageStacks = hasExplicitRage
    ? Math.max(0, Math.floor(Number(userOverrides.multiplierRage) || 0))
    : (hasSavedConfig && existingConfig.multiplierRage != null
      ? Math.max(0, Math.floor(Number(existingConfig.multiplierRage) || 0))
      : (rageInfo.hasRage && !hasSavedConfig ? rageInfo.defaultRage : 0))
  if (rageStacks > 0 || rageInfo.hasRage || hasExplicitRage || Number(existingConfig.multiplierRage) > 0) {
    inferred.multiplierRage = rageStacks
    assumptions.push({
      key: 'multiplierRage',
      label: `盛怒 (${rageStacks})`,
      shortLabel: '盛怒',
      type: 'number',
      value: rageStacks > 0,
      numericValue: rageStacks,
      numericOn: rageInfo.defaultRage,
      min: 0,
      max: Math.max(50, rageInfo.maxRage, rageStacks),
      reason: hasExplicitRage ? '手动设置' : (hasSavedConfig ? '沿用存档配置' : '检测到获怒来源')
    })
  }

  // 6. Trinity Resonance (strictly Trinity / Greater Trinity — never Unholy Trinity)
  const hasTrinity = detectTrinitySource(c)
  const hasExplicitResonance = userOverrides.configResonanceCount !== undefined
  const resonanceCount = hasExplicitResonance
    ? Math.max(0, Math.min(50, Math.floor(Number(userOverrides.configResonanceCount) || 0)))
    : (hasSavedConfig && existingConfig.configResonanceCount != null
      ? Math.max(0, Math.min(50, Math.floor(Number(existingConfig.configResonanceCount) || 0)))
      : (hasTrinity && !hasSavedConfig ? 50 : 0))
  if (resonanceCount > 0 || hasTrinity || hasExplicitResonance || Number(existingConfig.configResonanceCount) > 0) {
    inferred.configResonanceCount = resonanceCount
    assumptions.push({
      key: 'configResonanceCount',
      label: `三体共鸣 (${resonanceCount})`,
      shortLabel: '三体共鸣',
      type: 'number',
      value: resonanceCount > 0,
      numericValue: resonanceCount,
      numericOn: 50,
      min: 0,
      max: 50,
      reason: hasExplicitResonance ? '手动设置' : (hasSavedConfig ? '沿用存档配置' : '主技能连接三体辅助')
    })
  }

  // 7. Wither stacks detector (only when build actually has a Wither source)
  const hasWither = detectWitherSource(c)
  const hasExplicitWither = userOverrides.multiplierWitheredStackCount !== undefined
  const witherStacks = hasExplicitWither
    ? Math.max(0, Math.min(15, Math.floor(Number(userOverrides.multiplierWitheredStackCount) || 0)))
    : (hasSavedConfig && existingConfig.multiplierWitheredStackCount
      ? Math.max(0, Math.min(15, Math.floor(Number(existingConfig.multiplierWitheredStackCount) || 0)))
      : (hasWither && !hasSavedConfig ? 10 : 0))
  if (witherStacks > 0 || hasWither || hasExplicitWither) {
    inferred.multiplierWitheredStackCount = witherStacks
    assumptions.push({
      key: 'multiplierWitheredStackCount',
      label: `枯萎层数 (${witherStacks})`,
      shortLabel: '枯萎层数',
      type: 'number',
      value: witherStacks > 0,
      numericValue: witherStacks,
      numericOn: 10,
      min: 0,
      max: 15,
      reason: hasExplicitWither ? '手动设置' : (hasSavedConfig ? '沿用存档配置' : '检测到凋零/枯萎机制')
    })
  }

  return {
    configOverrides: inferred,
    activateUtilityFlasks: luaActivateUtilityFlasks,
    assumptions
  }
}
