import { ADVISOR_SCENARIOS, normalizeScenario } from '../../../shared/pobAdvisor.js'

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
        if (group.isMain) mainGroupSkills.push(name)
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

export function inferSmartConfig(snapshot, { scenario = 'pinnacle', hasSavedConfig = false, userOverrides = {} } = {}) {
  const normalizedScenario = normalizeScenario(scenario)
  const scenarioInfo = ADVISOR_SCENARIOS[normalizedScenario]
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
      detect: () => /power charge on critical|power charge|ralakesh|forbidden power|assassin's mark|void battery|badge of the brotherhood/i.test(corpus)
    },
    {
      key: 'useFrenzyCharges',
      label: '满狂怒球',
      detect: () => /blood rage|frenzy charge|ralakesh|ice bite|poacher's mark|raider|way of the poacher/i.test(corpus)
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
      key: 'conditionEnemyChilled',
      label: '敌人冰缓',
      detect: () => detectChillSource(snapshot, c)
    },
    {
      key: 'conditionEnemyShocked',
      label: '敌人感电',
      detect: () => detectShockSource(snapshot, c)
    }
  ]

  for (const item of detectors) {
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

  // Wither stacks detector (only when build actually has a Wither source)
  const hasWither = detectWitherSource(c)
  const hasExplicitWither = userOverrides.multiplierWitheredStackCount !== undefined
  const witherStacks = hasExplicitWither
    ? Number(userOverrides.multiplierWitheredStackCount)
    : (hasSavedConfig && existingConfig.multiplierWitheredStackCount
      ? Number(existingConfig.multiplierWitheredStackCount)
      : (hasWither && !hasSavedConfig ? 10 : 0))
  if (witherStacks > 0 || hasWither || hasExplicitWither) {
    inferred.multiplierWitheredStackCount = witherStacks
    assumptions.push({
      key: 'multiplierWitheredStackCount',
      label: `枯萎层数 (${witherStacks})`,
      type: 'boolean',
      value: witherStacks > 0,
      numericOn: 10,
      reason: hasExplicitWither ? '手动设置' : (hasSavedConfig ? '沿用存档配置' : '检测到凋零/枯萎机制')
    })
  }

  return {
    configOverrides: inferred,
    activateUtilityFlasks: luaActivateUtilityFlasks,
    assumptions
  }
}
