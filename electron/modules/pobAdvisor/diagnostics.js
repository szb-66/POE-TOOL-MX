import { pobLocalizer } from './localizer.js'

export function runDiagnostics(snapshot) {
  const m = snapshot?.metrics || {}
  const slots = snapshot?.slots || []
  const flasks = snapshot?.flasks || []
  const skills = snapshot?.skills || []
  const findings = []

  const add = (severity, category, title, detail, suggestion = '') => {
    findings.push({ severity, category, title, detail, suggestion })
  }

  // 1. Elemental Resistances
  const eleChecks = [
    { name: '火焰抗性', val: m.fireRes, max: m.fireResMax || 75, over: m.fireResOverCap },
    { name: '冰霜抗性', val: m.coldRes, max: m.coldResMax || 75, over: m.coldResOverCap },
    { name: '闪电抗性', val: m.lightningRes, max: m.lightningResMax || 75, over: m.lightningResOverCap }
  ]
  const uncappedEle = eleChecks.filter(r => r.val < r.max)
  if (uncappedEle.length) {
    add(
      'critical',
      'defense',
      '元素抗性未达上限',
      uncappedEle.map(r => `${r.name} ${Math.round(r.val)}% / ${Math.round(r.max)}%（差 ${Math.ceil(r.max - r.val)}%）`).join('；'),
      '优先通过戒指/腰带/工艺台或药剂补满元素抗性，这是防止暴毙的第一优先级。'
    )
  } else {
    const lowOvercap = eleChecks.filter(r => r.over < 15)
    if (lowOvercap.length) {
      add(
        'warning',
        'defense',
        '元素抗性溢出偏低',
        lowOvercap.map(r => `${r.name} 仅溢出 ${Math.round(r.over)}%`).join('；'),
        '遇到元素要害诅咒或曝晒图词缀时可能掉抗，建议留出 15%~30% 溢出。'
      )
    } else {
      add('ok', 'defense', '元素抗性已满且留有余量', `火 ${Math.round(m.fireRes)}% / 冰 ${Math.round(m.coldRes)}% / 闪 ${Math.round(m.lightningRes)}%`)
    }
  }

  // 2. Chaos Resistance
  if (!m.chaosInoculation) {
    if (m.chaosRes < 0) {
      add(
        'critical',
        'defense',
        `混沌抗性为负（${Math.round(m.chaosRes)}%）`,
        '高阶异界图与 T17 中混沌伤害极易瞬秒负混抗角色。',
        '建议在戒指、鞋、头盔或紫晶药剂上至少补至 20%~75%。'
      )
    } else if (m.chaosRes < 40) {
      add(
        'warning',
        'defense',
        `混沌抗性偏低（${Math.round(m.chaosRes)}%）`,
        '当前混沌抗性尚未达到舒适区间，面对混沌怪群存在猝死风险。',
        '换装时优先选择带混沌抗性的后缀。'
      )
    } else {
      add('ok', 'defense', `混沌抗性良好（${Math.round(m.chaosRes)}%）`, '混沌伤害承压能力达标。')
    }
  } else {
    add('ok', 'defense', '混沌免疫（CI）已生效', `当前能量护盾 ${Math.round(m.energyShield).toLocaleString()}`)
  }

  // 3. Attribute Requirements
  const attrDeficits = []
  const attrTight = []
  for (const [label, cur, req] of [['力量', m.str, m.reqStr], ['敏捷', m.dex, m.reqDex], ['智慧', m.int, m.reqInt]]) {
    if (cur < req) attrDeficits.push(`${label} ${Math.round(cur)} / 需求 ${Math.round(req)}`)
    else if (req > 0 && cur - req < 12) attrTight.push(`${label} 仅富余 ${Math.floor(cur - req)} 点`)
  }
  if (attrDeficits.length) {
    add('critical', 'attributes', '角色属性不满足装备或宝石需求', attrDeficits.join('；'), '需先通过项链/戒指/天赋大点补足属性，否则部分装备或宝石会失效。')
  } else if (attrTight.length) {
    add('warning', 'attributes', '属性余量紧张', attrTight.join('；'), '换装时请留意不要丢失关键属性，约束守卫将自动帮你拦截缺属性方案。')
  }

  // 4. Hit Chance (attacks)
  if (m.hitChance > 0 && m.hitChance < 99.5) {
    add(
      m.hitChance < 95 ? 'critical' : 'warning',
      'offense',
      `攻击命中率未满（${m.hitChance.toFixed(1)}%）`,
      '未满命中率不仅直接按比例损失输出，还会二次惩罚暴击判定。',
      '可通过精准光环、手套/头盔/戒指命中词缀或天赋命中专精补至 100%。'
    )
  }

  // 5. Spell Suppression
  if (m.spellSuppressionChance >= 25 && m.spellSuppressionChance < 100) {
    add(
      'warning',
      'defense',
      `法术压制未满（${Math.round(m.spellSuppressionChance)}%）`,
      `距离 100% 稳定减半法伤还差 ${Math.ceil(100 - m.spellSuppressionChance)}%。`,
      '未满 100% 时仍存在吃满法术暴毙风险，优先在闪避基底防具或天赋补满。'
    )
  } else if (m.spellSuppressionChance >= 100) {
    add('ok', 'defense', '法术压制已满（100%）', '法术伤害稳定减半。')
  }

  // 6. Mana Reservation & Cost
  if (!m.bloodMagic && m.manaUnreserved < 0) {
    const activeVaalAuras = []
    for (const g of skills) {
      for (const gem of g.gems || []) {
        if (gem.enabled && gem.isVaal && gem.isReservation && gem.enableGlobal2) {
          activeVaalAuras.push(gem.nameZh || pobLocalizer.skill(gem.name))
        }
      }
    }
    const effNote = `PoB 当前识别到的魔力保留效能：+${Math.round(m.manaEfficiency || 0)}%（总魔力 ${Math.round(m.mana || 0)}，已保留 ${Math.round(m.manaReservedPct || 0)}%）。`
    const hint = activeVaalAuras.length
      ? `检测到瓦尔光环「${activeVaalAuras.join('、')}」开启了常驻保留；若仅白嫖瓦尔技能，请在上方切换为“仅用瓦尔”。也可展开魔力保留明细核对启蒙/古灵/星团保留是否生效。`
      : '可在上方「光环与战斗技能开关」中关闭不常驻的光环，并对照「魔力保留明细」核对启蒙、头盔古灵、星团珠宝或专精保留词缀。'
    add('critical', 'resource', `魔力保留溢出（剩余 ${Math.round(m.manaUnreserved)}）`, `当前勾选开启的光环超过了 100% 魔力上限。${effNote}`, hint)
  } else if (!m.bloodMagic && !m.eldritchBattery && m.manaCost > 0 && m.manaUnreserved < m.manaCost) {
    add('warning', 'resource', `未保留魔力低于主技能蓝耗（${Math.round(m.manaUnreserved)} < ${Math.round(m.manaCost)}）`, '实战可能出现卡蓝无法施放主技能的情况。', '通过戒指 -魔力消耗工艺台词缀、补保留或调整光环开关解决。')
  }

  // 7. Physical Max Hit
  if (m.physMaxHit > 0 && m.physMaxHit < 10000) {
    add(
      'warning',
      'defense',
      `物理单次最大承伤偏低（${Math.round(m.physMaxHit).toLocaleString()}）`,
      '面对高额物理猛击（如塑界者猛击/T17 物理怪）抗风险能力较弱。',
      '可考虑补充物理转元素承伤、护甲/耐力球或防御光环。'
    )
  }

  // 8. Amulet Anoint check
  const amulet = slots.find(s => s.slotName === 'Amulet')
  if (amulet?.equipped && (!amulet.anoints || amulet.anoints.length === 0)) {
    const amuletTitle = amulet.nameZh || pobLocalizer.itemName(amulet.name || amulet.baseName)
    add('warning', 'gear', '项链尚未涂油（Anoint）', `当前项链「${amuletTitle}」未检测到涂油天赋。`, '可在下方「天赋与涂油」中查看 PoB 全量试算的最高性价比涂油方案。')
  }

  // 9. Flask quality & duplicate mods
  const lowQualityFlasks = flasks.filter(f => f.quality < 20)
  if (lowQualityFlasks.length) {
    add(
      'warning',
      'flask',
      `${lowQualityFlasks.length} 瓶药剂未打满 20% 品质`,
      lowQualityFlasks.map(f => `${f.baseNameZh || pobLocalizer.itemName(f.baseName)} (${f.quality}%)`).join('、'),
      '使用玻璃弹珠打满品质可免费延长药剂持续时间。'
    )
  }
  const modCounts = new Map()
  for (const flask of flasks) {
    for (const mod of flask.mods || []) {
      const normalized = mod.replace(/\d+/g, '#').toLowerCase()
      if (/increased armour during effect|increased evasion rating during effect|increased movement speed during effect|increased critical strike chance during effect|additional elemental resistances during effect/.test(normalized)) {
        modCounts.set(normalized, (modCounts.get(normalized) || 0) + 1)
      }
    }
  }
  const dupFlaskMods = [...modCounts.entries()].filter(([, count]) => count > 1)
  if (dupFlaskMods.length) {
    add('warning', 'flask', `检测到 ${dupFlaskMods.length} 组药剂后缀效果重复`, '同类药剂百分比后缀（如移速/护甲/闪避/暴击/抗性）生效期间无法叠加，仅取最高值。', '建议洗掉重复后缀替换为免流血、减诅咒效果或其他有效词缀。')
  }

  // 10. Main skill gem completeness (skip intentional low-level utility/reservation/Vaal gems)
  const mainGroup = skills.find(g => g.isMain)
  if (mainGroup) {
    const lowGems = (mainGroup.gems || []).filter(g =>
      g.enabled && !g.isAwakened && !g.isReservation && !(g.isVaal && !g.enableGlobal2) && (g.level < 20 || g.quality < 20)
    )
    if (lowGems.length) {
      add(
        'warning',
        'gems',
        `主技能组有 ${lowGems.length} 颗宝石未达 20/20`,
        lowGems.map(g => `${g.nameZh || pobLocalizer.skill(g.name)} (${g.level}/${g.quality})`).join('、'),
        '优先补齐品质或等级，通常是成本最低的确定性提升。'
      )
    }
  }

  const order = { critical: 0, warning: 1, ok: 2 }
  findings.sort((a, b) => order[a.severity] - order[b.severity])
  const healthScore = Math.max(
    10,
    Math.min(
      100,
      100 - findings.filter(f => f.severity === 'critical').length * 22 - findings.filter(f => f.severity === 'warning').length * 8
    )
  )
  return {
    healthScore,
    criticalCount: findings.filter(f => f.severity === 'critical').length,
    warningCount: findings.filter(f => f.severity === 'warning').length,
    findings
  }
}
