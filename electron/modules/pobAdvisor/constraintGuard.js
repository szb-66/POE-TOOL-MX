import { ADVISOR_OBJECTIVES, normalizeObjective } from '../../../shared/pobAdvisor.js'
import { resolveResistanceGuardContext } from './resistanceMechanics.js'

export const SYNERGY_SCORE_THRESHOLD = 5.0
export const SYNERGY_MECHANIC_PENALTY = 3.0

export const HARD_MECHANIC_KEYSTONES = Object.freeze({
  'Chaos Inoculation': {
    nameZh: '混沌免疫',
    reason: '移除后失去混沌免疫且生命防御底层模型失效'
  },
  'Blood Magic': {
    nameZh: '祭血术',
    reason: '移除后失去生命施法底层模型'
  }
})

export const SOFT_SYNERGY_KEYSTONES = Object.freeze({
  'Divine Shield': {
    nameZh: '神威之盾',
    summary: '与心灵升华/护甲联动的受击物理抵消转持续回盾'
  },
  'Mind Over Matter': {
    nameZh: '心灵升华',
    summary: '魔力/护盾分摊受击伤害并与持续回复联动'
  },
  'Ghost Dance': {
    nameZh: '鬼舞',
    summary: '受击按闪避值瞬间回复能量护盾'
  },
  'Wicked Ward': {
    nameZh: '邪恶结界',
    summary: '能量护盾充能启动后 4 秒内不被伤害打断'
  },
  'Glancing Blows': {
    nameZh: '扫视一击',
    summary: '双倍格挡率并配合格挡回血/回盾机制'
  },
  'Vaal Pact': {
    nameZh: '瓦尔冥约',
    summary: '强化生命偷取回复模型'
  },
  "Zealot's Oath": {
    nameZh: '狂热誓言',
    summary: '生命秒回转化为能量护盾回复'
  },
  'Necromantic Aegis': {
    nameZh: '灵能神盾',
    summary: '将盾牌属性全额赋予召唤生物'
  },
  'Minion Instability': {
    nameZh: '召唤物不稳定',
    summary: '召唤物低血自爆核心伤害机制'
  },
  'Unwavering Stance': {
    nameZh: '烈士意志',
    summary: '免疫晕眩以保障施法与走位连续性'
  },
  'Elemental Overload': {
    nameZh: '元素超载',
    summary: '暴击触发 40% 更多元素伤害'
  },
  'Elemental Equilibrium': {
    nameZh: '元素之相',
    summary: '异元素击中触发元素曝晒降抗'
  },
  'Pain Attunement': {
    nameZh: '苦痛灵曲',
    summary: '低血状态 30% 更多法术伤害'
  },
  'Eldritch Battery': {
    nameZh: '异能魔力',
    summary: '能量护盾覆盖魔力消耗（常与心灵升华/满保留联动）'
  }
})

const HARD_KEYSTONE_LOOKUP = new Map(
  Object.keys(HARD_MECHANIC_KEYSTONES).map(name => [name.toLowerCase(), name])
)

const SOFT_SYNERGY_LOOKUP = new Map(
  Object.keys(SOFT_SYNERGY_KEYSTONES).map(name => [name.toLowerCase(), name])
)

function collectKeystoneSet(metrics) {
  const set = new Set()
  if (Array.isArray(metrics?.allocatedKeystones)) {
    for (const raw of metrics.allocatedKeystones) {
      const name = String(raw || '').trim()
      if (name) set.add(name.toLowerCase())
    }
  }
  if (metrics?.chaosInoculation) set.add('chaos inoculation')
  if (metrics?.bloodMagic) set.add('blood magic')
  if (metrics?.eldritchBattery) set.add('eldritch battery')
  return set
}

function computeEffectiveCastPool(metrics, hasEB) {
  if (!metrics) return 0
  if (metrics.bloodMagic) {
    if (metrics.lifeUnreserved != null && Number.isFinite(Number(metrics.lifeUnreserved))) {
      return Number(metrics.lifeUnreserved)
    }
    if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
      return Number(metrics.effectiveCastPool)
    }
    return Number(metrics.life) || 0
  }
  if (hasEB) {
    const manaUnres = Number(metrics.manaUnreserved) || 0
    const es = Number(metrics.energyShield) || 0
    if (metrics.manaUnreserved != null || metrics.energyShield != null) {
      return manaUnres + es
    }
    if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
      return Number(metrics.effectiveCastPool)
    }
    return 0
  }
  if (metrics.manaUnreserved != null && Number.isFinite(Number(metrics.manaUnreserved))) {
    return Number(metrics.manaUnreserved)
  }
  if (metrics.effectiveCastPool != null && Number.isFinite(Number(metrics.effectiveCastPool))) {
    return Number(metrics.effectiveCastPool)
  }
  return 0
}

export function scoreDelta(delta, objective = 'balanced') {
  const pref = ADVISOR_OBJECTIVES[normalizeObjective(objective)]
  const dpsPct = Number(delta?.dpsPct) || 0
  const ehpPct = Number(delta?.ehpPct) || 0
  return Number((dpsPct * pref.dpsWeight + ehpPct * pref.ehpWeight).toFixed(2))
}

export function evaluateConstraints({
  before = {},
  after = {},
  delta = {},
  slotInfo = null,
  isReferenceReplacement = false,
  isTradeUpgrade = false,
  allowUniqueReplacement = null,
  removedSynergyKeystones = null,
  options = {},
  preferences = {}
} = {}) {
  const violations = []
  const warnings = []
  const unlocked = new Set(preferences.unlockedUniqueSlots || [])

  // 1. Unique slot policy:
  //    - Trade upgrades, reference replacements, unlocked slots, or explicit allowUniqueReplacement
  //      are NOT hard-blocked by UNIQUE_LOCKED; if slotInfo.hasUniqueMechanic is true, emit a risk warning.
  //    - Otherwise keep UNIQUE_LOCKED for backwards compatibility with callers enforcing strict unique locks.
  const canReplaceUnique = allowUniqueReplacement != null
    ? Boolean(allowUniqueReplacement)
    : Boolean(
        options?.allowUniqueReplacement ||
        isReferenceReplacement ||
        isTradeUpgrade ||
        unlocked.has(slotInfo?.slotName)
      )

  if (slotInfo?.isUnique) {
    if (!canReplaceUnique) {
      violations.push({
        code: 'UNIQUE_LOCKED',
        message: `${slotInfo.slotName} 为暗金装备「${slotInfo.name || slotInfo.baseName}」，默认锁定以防破坏核心机制（可手动解锁）`
      })
    } else if (slotInfo.hasUniqueMechanic && !isReferenceReplacement) {
      const displayName = slotInfo.name || slotInfo.baseName || slotInfo.slotName
      const reasonText = slotInfo.uniqueMechanicReason ? `（${slotInfo.uniqueMechanicReason}）` : ''
      warnings.push(`替换核心机制暗金「${displayName}」${reasonText}可能改变构筑运转手感，请核对机制影响`)
    }
  }

  // 2. Attribute requirements guard
  const attrChecks = [
    ['力量', after.str, after.reqStr, before.str, before.reqStr],
    ['敏捷', after.dex, after.reqDex, before.dex, before.reqDex],
    ['智慧', after.int, after.reqInt, before.int, before.reqInt]
  ]
  for (const [label, aVal, aReq, bVal, bReq] of attrChecks) {
    if (aVal < aReq && (bVal >= bReq || (aReq - aVal) > (bReq - bVal))) {
      violations.push({
        code: 'ATTR_DEFICIT',
        message: `${label}不足：缺 ${Math.ceil(aReq - aVal)} 点（${Math.floor(aVal)}/${Math.ceil(aReq)}）`
      })
    }
  }

  // 3. Elemental resistance cap guard (re-evaluate exemption on post-change `after`; intercept lost exemptions)
  const resGuard = resolveResistanceGuardContext(before, after, options)
  const resChecks = [
    ['火抗', before.fireRes, before.fireResMax || 75, after.fireRes, after.fireResMax || 75, resGuard.beforeExemptFire, resGuard.exemptFire],
    ['冰抗', before.coldRes, before.coldResMax || 75, after.coldRes, after.coldResMax || 75, resGuard.beforeExemptCold, resGuard.exemptCold],
    ['闪抗', before.lightningRes, before.lightningResMax || 75, after.lightningRes, after.lightningResMax || 75, resGuard.beforeExemptLightning, resGuard.exemptLightning]
  ]
  for (const [label, bVal, bMax, aVal, aMax, beforeExempt, afterExempt] of resChecks) {
    if (afterExempt) continue
    if (beforeExempt) {
      if (aVal < aMax - 0.5) {
        violations.push({
          code: 'RES_UNCAP',
          message: `失去抗性豁免机制后${label}未达上限（${Math.round(aVal)}% / ${Math.round(aMax)}%，缺 ${Math.ceil(aMax - aVal)}%）`
        })
      }
      continue
    }
    if (bVal >= bMax - 0.5 && aVal < aMax - 0.5) {
      violations.push({
        code: 'RES_UNCAP',
        message: `${label}跌破上限（${Math.round(aVal)}% / ${Math.round(aMax)}%，缺 ${Math.ceil(aMax - aVal)}%）`
      })
    } else if (bVal < bMax - 0.5 && aVal < bVal - 3) {
      violations.push({
        code: 'RES_DROP',
        message: `${label}进一步下降 ${Math.round(bVal - aVal)}%`
      })
    }
  }
  if (resGuard.doryaniPrototype && Number(after.lightningRes) > Number(before.lightningRes) + 15) {
    warnings.push(`多里亚尼原型生效中：该方案使闪电抗性上升 ${Math.round(after.lightningRes - before.lightningRes)}%，可能削弱附近敌人降电抗收益`)
  }

  // 4. Chaos resistance guard (skip only when post-change `after` remains exempted; intercept lost exemption)
  if (!resGuard.exemptChaos && !after.chaosInoculation) {
    const afterChaosMax = Number(after.chaosResMax) || 75
    if (resGuard.beforeExemptChaos && !before.chaosInoculation) {
      if (after.chaosRes < 0 || (resGuard.afterDivineFlesh && after.chaosRes < afterChaosMax - 0.5)) {
        violations.push({
          code: 'CHAOS_RES_UNCAP',
          message: `失去混沌抗性豁免机制后混沌抗性不足（${Math.round(after.chaosRes)}%）`
        })
      } else if (after.chaosRes < 40) {
        warnings.push(`失去混沌抗性豁免机制后混沌抗性偏低（当前 ${Math.round(after.chaosRes)}%）`)
      }
    } else if (!before.chaosInoculation) {
      if (before.chaosRes >= 74.5 && after.chaosRes < 74.5) {
        violations.push({
          code: 'CHAOS_RES_UNCAP',
          message: `混沌抗性跌破满抗（${Math.round(after.chaosRes)}%）`
        })
      } else if (after.chaosRes < before.chaosRes - 8) {
        warnings.push(`混沌抗性下降 ${Math.round(before.chaosRes - after.chaosRes)}%（当前 ${Math.round(after.chaosRes)}%）`)
      }
    }
  }

  // 5. Mana / Life reservation & effective cast pool guard (fixes Eldritch Battery removal loophole)
  const beforeKeystones = collectKeystoneSet(before)
  const afterKeystones = collectKeystoneSet(after)
  const beforeHasEB = beforeKeystones.has('eldritch battery')
  const afterHasEB = afterKeystones.has('eldritch battery')
  const removedEB = beforeHasEB && !afterHasEB

  const beforeCastPool = computeEffectiveCastPool(before, beforeHasEB)
  const afterCastPool = computeEffectiveCastPool(after, afterHasEB)
  const reqBeforeCost = Math.max(Number(before.manaCost) || 0, Number(before.maxActiveSkillManaCost) || 0)
  const reqAfterCost = Math.max(Number(after.manaCost) || 0, Number(after.maxActiveSkillManaCost) || 0)

  const overReserved = !after.bloodMagic && (Number(after.manaUnreserved) || 0) < 0 && (Number(before.manaUnreserved) || 0) >= 0
  if (overReserved) {
    violations.push({
      code: 'MANA_OVER_RESERVED',
      message: `魔力保留爆负（剩余 ${Math.round(after.manaUnreserved)}）`
    })
  }

  let manaInsufficientTriggered = false
  if (
    !after.bloodMagic &&
    reqAfterCost > 0 &&
    afterCastPool < reqAfterCost &&
    (beforeCastPool >= reqBeforeCost || beforeHasEB) &&
    (!overReserved || removedEB)
  ) {
    manaInsufficientTriggered = true
    violations.push({
      code: 'MANA_INSUFFICIENT',
      message: removedEB
        ? `移除异能魔力后，剩余魔力（${Math.round(after.manaUnreserved || 0)}）不足以施放技能（需 ${Math.round(reqAfterCost)}）`
        : `可用施法资源不足（${Math.round(afterCastPool)} < ${Math.round(reqAfterCost)}）`
    })
  }

  // 6. Layer 1 Hard Mechanic Integrity Guard (CI / Blood Magic removal)
  for (const [lowerName, canonicalName] of HARD_KEYSTONE_LOOKUP.entries()) {
    if (beforeKeystones.has(lowerName) && !afterKeystones.has(lowerName)) {
      const meta = HARD_MECHANIC_KEYSTONES[canonicalName]
      violations.push({
        code: 'HARD_MECHANIC_BROKEN',
        keystone: canonicalName,
        message: `禁止移除核心运转基石「${meta.nameZh}（${canonicalName}）」：${meta.reason}`
      })
    }
  }

  // 7. Accuracy / Spell Suppression cap guard
  if (before.hitChance >= 99.5 && after.hitChance < 99.0) {
    violations.push({
      code: 'HIT_UNCAP',
      message: `命中率跌破 100%（降至 ${after.hitChance.toFixed(1)}%）`
    })
  }
  if (before.spellSuppressionChance >= 99.5 && after.spellSuppressionChance < 99.0) {
    violations.push({
      code: 'SUPPRESSION_UNCAP',
      message: `法术压制跌破 100%（降至 ${Math.round(after.spellSuppressionChance)}%）`
    })
  }

  // 8. Mechanic Limits Guard (Spectre / Curse / Totem)
  const configuredSpectres = Number(before?.configuredSpectreCount || 0)
  const beforeSpectreLimit = Number(before?.spectreLimit || 0)
  const afterSpectreLimit = Number(after?.spectreLimit || 0)
  if (configuredSpectres > 0 && beforeSpectreLimit > 0) {
    const requiredLimit = Math.min(beforeSpectreLimit, configuredSpectres)
    if (afterSpectreLimit < requiredLimit) {
      violations.push({
        code: 'SPECTRE_LIMIT_DROP',
        message: `灵体上限不足：当前已配置 ${configuredSpectres} 只灵体，改动后上限将降至 ${afterSpectreLimit} 只`
      })
    }
  } else if (
    before?.spectreLimit != null &&
    after?.spectreLimit != null &&
    beforeSpectreLimit > 0 &&
    afterSpectreLimit < beforeSpectreLimit
  ) {
    violations.push({
      code: 'LIMIT_REGRESSION',
      limitType: 'spectre',
      message: `灵体上限意外下降（${beforeSpectreLimit} → ${afterSpectreLimit}）`
    })
  }

  const limitChecks = [
    ['curse', '诅咒上限', before?.curseLimit, after?.curseLimit],
    ['totem', '图腾上限', before?.totemLimit, after?.totemLimit]
  ]
  for (const [limitType, label, bLim, aLim] of limitChecks) {
    if (bLim != null && aLim != null) {
      const bNum = Number(bLim)
      const aNum = Number(aLim)
      if (Number.isFinite(bNum) && Number.isFinite(aNum) && bNum > 0 && aNum < bNum) {
        violations.push({
          code: 'LIMIT_REGRESSION',
          limitType,
          message: `${label}意外下降（${bNum} → ${aNum}）`
        })
      }
    }
  }

  const objective = normalizeObjective(preferences.objective)
  const dpsPct = Number(delta?.dpsPct) || 0
  const ehpPct = Number(delta?.ehpPct) || 0

  // 9. Trade upgrade anti-regression guard: prevent recommending gear that sacrifices core DPS/EHP
  if (isTradeUpgrade) {
    if (objective === 'dps') {
      if (dpsPct <= 0.2) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `极限输出模式下输出未正提升（DPS ${dpsPct >= 0 ? '+' : ''}${dpsPct.toFixed(1)}%）`
        })
      }
      if (ehpPct < -10) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `有效生命池（EHP）大幅下降 ${Math.abs(ehpPct).toFixed(1)}%`
        })
      }
    } else if (objective === 'ehp') {
      if (ehpPct <= 0.2) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `生存抗揍模式下生存未正提升（EHP ${ehpPct >= 0 ? '+' : ''}${ehpPct.toFixed(1)}%）`
        })
      }
      if (dpsPct < -10) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `输出（DPS）大幅下降 ${Math.abs(dpsPct).toFixed(1)}%`
        })
      }
    } else {
      // balanced mode: forbid major DPS or EHP regression when recommending a gear swap
      if (dpsPct < -3) {
        violations.push({
          code: 'DPS_REGRESSION',
          message: `输出（DPS）下降 ${Math.abs(dpsPct).toFixed(1)}%，超出均衡换装容忍范围`
        })
      }
      if (ehpPct < -5) {
        violations.push({
          code: 'EHP_REGRESSION',
          message: `有效生命池（EHP）下降 ${Math.abs(ehpPct).toFixed(1)}%，超出均衡换装容忍范围`
        })
      }
    }
  }

  const score = scoreDelta(delta, objective)

  // 10. Layer 2 Soft Synergy Mechanic Guard (Divine Shield, MoM, Ghost Dance, etc.)
  const explicitRemoved = [
    ...(Array.isArray(removedSynergyKeystones) ? removedSynergyKeystones : []),
    ...(Array.isArray(options?.removedSynergyKeystones) ? options.removedSynergyKeystones : [])
  ]
  const removedSynergyMap = new Map()
  for (const [lowerName, canonicalName] of SOFT_SYNERGY_LOOKUP.entries()) {
    if (canonicalName === 'Eldritch Battery' && manaInsufficientTriggered) continue
    if (beforeKeystones.has(lowerName) && !afterKeystones.has(lowerName)) {
      removedSynergyMap.set(canonicalName, SOFT_SYNERGY_KEYSTONES[canonicalName])
    }
  }
  for (const rawName of explicitRemoved) {
    const trimmed = String(rawName || '').trim()
    if (!trimmed) continue
    const canonicalName = SOFT_SYNERGY_LOOKUP.get(trimmed.toLowerCase()) || trimmed
    if (canonicalName === 'Eldritch Battery' && manaInsufficientTriggered) continue
    if (!removedSynergyMap.has(canonicalName)) {
      removedSynergyMap.set(
        canonicalName,
        SOFT_SYNERGY_KEYSTONES[canonicalName] || {
          nameZh: canonicalName,
          summary: '实战协同机制难以完全量化在静态面板中'
        }
      )
    }
  }

  const removedSynergyList = [...removedSynergyMap.entries()].map(([name, meta]) => ({
    name,
    ...meta
  }))

  let mechanicPenalty = 0
  if (removedSynergyList.length > 0) {
    const descList = removedSynergyList
      .map(item => `「${item.nameZh}」（${item.summary}）`)
      .join('、')
    if (score < SYNERGY_SCORE_THRESHOLD) {
      violations.push({
        code: 'SYNERGY_MECHANIC_GUARD',
        keystones: removedSynergyList.map(i => i.name),
        message: `禁止以小幅收益拆毁协同机制${descList}：该机制无法完全反映在 PoB 静态面板中（当前综合净提升 ${score.toFixed(1)}% < ${SYNERGY_SCORE_THRESHOLD.toFixed(1)}% 门槛）`
      })
    } else {
      mechanicPenalty = Number(Math.min(6.0, SYNERGY_MECHANIC_PENALTY * removedSynergyList.length).toFixed(2))
      warnings.push(
        `注意：将移除协同机制${descList}，该机制的实战回复/联动无法完全反映在 PoB 静态面板中，请权衡是否以机制换取更高面板（排序已计入 -${mechanicPenalty.toFixed(1)} 机制折损）`
      )
    }
  }

  // Non-blocking warnings for build-feel / mechanics
  if (before.triggerRate > 0 && after.triggerRate > 0 && after.triggerRate < before.triggerRate * 0.96) {
    warnings.push(`触发频率下降（${before.triggerRate.toFixed(2)} -> ${after.triggerRate.toFixed(2)} 次/秒），请核对冷却/攻速档位`)
  }
  if (ehpPct < -5 && !violations.some(v => v.code === 'EHP_REGRESSION')) {
    warnings.push(`有效生命池（EHP）下降 ${Math.abs(ehpPct).toFixed(1)}%`)
  }
  if (dpsPct < -3 && objective !== 'ehp' && !violations.some(v => v.code === 'DPS_REGRESSION')) {
    warnings.push(`输出（DPS）下降 ${Math.abs(dpsPct).toFixed(1)}%`)
  }

  const effectiveScore = Number((score - mechanicPenalty).toFixed(2))

  return {
    passed: violations.length === 0,
    violations,
    warnings,
    score,
    mechanicPenalty,
    effectiveScore,
    removedSynergyKeystones: removedSynergyList.map(i => i.name)
  }
}

export function attachValueMetrics(item, priceDivine) {
  const safePrice = Number(priceDivine)
  const validPrice = Number.isFinite(safePrice) && safePrice > 0 ? safePrice : null
  const valuePerDivine = validPrice && item.score > 0
    ? Number((item.score / validPrice).toFixed(2))
    : null
  return {
    ...item,
    priceDivine: validPrice,
    valuePerDivine
  }
}
