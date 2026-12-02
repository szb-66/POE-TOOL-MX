import { ADVISOR_SCENARIOS, normalizeScenario } from '../../../shared/pobAdvisor.js'

function collectAllText(snapshot) {
  const parts = []
  for (const slot of snapshot?.slots || []) {
    if (slot.name) parts.push(slot.name)
    for (const mod of slot.mods || []) parts.push(mod)
  }
  for (const group of snapshot?.skills || []) {
    if (!group.enabled) continue
    for (const gem of group.gems || []) {
      if (gem.enabled && gem.name) parts.push(gem.name)
    }
  }
  for (const flask of snapshot?.flasks || []) {
    if (flask.baseName) parts.push(flask.baseName)
    for (const mod of flask.mods || []) parts.push(mod)
  }
  return parts.join('\n').toLowerCase()
}

export function inferSmartConfig(snapshot, { scenario = 'pinnacle', hasSavedConfig = false, userOverrides = {} } = {}) {
  const normalizedScenario = normalizeScenario(scenario)
  const scenarioInfo = ADVISOR_SCENARIOS[normalizedScenario]
  const corpus = collectAllText(snapshot)
  const existingConfig = snapshot?.config || {}
  const flasks = snapshot?.flasks || []
  const hasUtilityFlasks = flasks.some(f => !/life flask|mana flask/i.test(f.baseName || ''))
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
      detect: () => /cold|winter orb|ice|frost|chill|skitterbots/i.test(corpus)
    },
    {
      key: 'conditionEnemyShocked',
      label: '敌人感电',
      detect: () => /skitterbots|lightning|shock/i.test(corpus)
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

  // Wither stacks detector
  const hasWither = /wither|withering step|unholy might|chaos/i.test(corpus)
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
      reason: hasExplicitWither ? '手动设置' : (hasSavedConfig ? '沿用存档配置' : '检测到混沌/枯萎机制')
    })
  }

  return {
    configOverrides: inferred,
    activateUtilityFlasks: luaActivateUtilityFlasks,
    assumptions
  }
}
