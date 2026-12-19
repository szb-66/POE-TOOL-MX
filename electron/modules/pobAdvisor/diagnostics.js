import { pobLocalizer } from './localizer.js'
import { analyzeResistanceProfile } from './resistanceMechanics.js'

const CATEGORY_TO_GROUP = Object.freeze({
  defense: 'defense',
  resource: 'defense',
  offense: 'offense',
  gems: 'offense',
  attributes: 'equipment',
  gear: 'equipment',
  flask: 'equipment'
})

const KNOWN_LOW_MAX_LEVEL_GEMS = Object.freeze({
  portal: 1,
  'vaal breach': 1,
  'detonate mines': 1,
  convocation: 1,
  quickstep: 1,
  empower: 3,
  enhance: 3,
  enlighten: 3,
  'brand recall': 6,
  'blood and sand': 6,
  'greater chain': 3,
  'greater fork': 3,
  'greater multistrike': 3,
  'greater spell echo': 3,
  'greater spell cascade': 3,
  'greater unleash': 3,
  'greater ancestral call': 3,
  'greater devour': 3,
  'unholy trinity': 3,
  'invert the rules': 3,
  'overloaded intensity': 3,
  'vaal sacrifice': 3,
  'cast on ward break': 3,
  eclipse: 3,
  pyre: 3,
  bonespire: 3,
  foulgrasp: 3,
  hiveborn: 3,
  'scornful herald': 3,
  'cull the weak': 3,
  fissure: 3,
  hextoad: 3,
  hexpass: 3,
  'lethal dose': 3,
  companionship: 3,
  'divine sentinel': 3,
  annihilation: 3,
  invention: 3,
  'cooldown recovery': 3,
  voidstorm: 3,
  'void shockwave': 3,
  'eldritch blasphemy': 3,
  gluttony: 3,
  overheat: 3,
  congregation: 3,
  frostmage: 3,
  pacifism: 3,
  'bloodsoaked banner': 3,
  communion: 3,
  transfusion: 3,
  'coursing current': 3,
  crystalfall: 3
})

function isTinctureFlask(f) {
  if (!f) return false
  if (f.isTincture === true || String(f.itemType || '').toLowerCase() === 'tincture') return true
  return /\btincture\b|酊剂/i.test(`${f.baseName || ''} ${f.name || ''} ${f.raw || ''}`)
}

function isUtilityFlask(f) {
  if (!f || isTinctureFlask(f)) return false
  const text = `${f.baseName || ''} ${f.name || ''}`
  return !/\b(?:life|mana|hybrid)\s+flask\b|生命药剂|魔力药剂|复合药剂/i.test(text)
}

function isMagicUtilityFlask(f) {
  if (!isUtilityFlask(f)) return false
  if (f.isUnique) return false
  const rarity = String(f.rarity || '').toUpperCase()
  if (rarity === 'UNIQUE' || rarity === 'RELIC' || rarity === 'NORMAL') return false
  return rarity === 'MAGIC' || rarity === ''
}

function getMagebloodPermanentFlaskCount(slots = []) {
  const belt = slots.find(s => s?.slotName === 'Belt' && s?.equipped !== false)
  if (!belt) return 0
  const modText = [...(belt.mods || []), belt.raw || ''].join('\n')
  const match = modText.match(/leftmost\s+(\d+)\s+magic\s+utility\s+flasks?\s+constantly\s+apply/i)
  if (match) {
    return Math.max(0, Math.min(4, Number(match[1]) || 0))
  }
  const titleText = `${belt.name || ''} ${belt.nameZh || ''} ${belt.raw || ''}`
  if (/mageblood|法师之血/i.test(titleText)) {
    return 4
  }
  return 0
}

function parseFlaskSlotOrder(slotName, fallbackIdx) {
  const m = String(slotName || '').match(/(\d+)/)
  return m ? Number(m[1]) : fallbackIdx + 1
}

function resolveGemMaxLevel(g) {
  const explicit = Number(g?.maxLevel)
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit)
  const norm = String(g?.name || '').trim().toLowerCase().replace(/\s+support$/, '')
  if (KNOWN_LOW_MAX_LEVEL_GEMS[norm]) return KNOWN_LOW_MAX_LEVEL_GEMS[norm]
  if (g?.isExceptional) return 3
  return 20
}

function isQualityExpOnlyGem(g) {
  const name = `${g?.name || ''} ${g?.nameZh || ''}`
  return /\b(?:awakened\s+)?(?:empower|enlighten|enhance)(?:\s+support)?\b|赋予|启蒙|增幅/i.test(name)
}

function isCwdtGroup(group) {
  if (!group) return false
  if (group.hasCwdt === true) return true
  return (group.gems || []).some(g => g?.enabled !== false && /cast when damage taken|受伤时施放/i.test(`${g.name || ''} ${g.nameZh || ''}`))
}

export function runDiagnostics(snapshot) {
  const m = snapshot?.metrics || {}
  const slots = snapshot?.slots || []
  const flasks = snapshot?.flasks || []
  const skills = snapshot?.skills || []
  const findings = []

  const add = (severity, category, title, detail, suggestion = '', extra = {}) => {
    findings.push({
      severity,
      category,
      group: extra.group || CATEGORY_TO_GROUP[category] || 'defense',
      title,
      detail,
      suggestion,
      ...(extra.actionType ? { actionType: extra.actionType } : {})
    })
  }

  const resistanceProfile = analyzeResistanceProfile(snapshot)
  const { elements, flags, mechanics } = resistanceProfile

  // 1. Elemental Resistances (special-mechanic aware)
  const eleList = [elements.fire, elements.cold, elements.lightning]
  const checkedEle = eleList.filter(r => !r.exempt)
  const exemptEle = eleList.filter(r => r.exempt)

  const uncappedEle = checkedEle.filter(r => r.value < r.max)
  if (uncappedEle.length) {
    const eleSuggestion = (flags.valako || flags.tasalio) && uncappedEle.some(r => r.key !== 'fire')
      ? '酋长抗性联动已生效，优先堆叠火焰抗性 / 最大火焰抗性即可同步补足冰/闪抗。'
      : (flags.doryaniPrototype
          ? '优先通过戒指/手套/工艺台补满缺口元素抗性（注意避开增加闪电抗性的词缀）。'
          : (flags.meldingOfTheFlesh
              ? '梅尔丁之肉带来高额全抗惩罚，优先通过戒指/药剂/星团补满所有非豁免元素抗性。'
              : '优先通过戒指/腰带/工艺台或药剂补满元素抗性，这是防止暴毙的第一优先级。'))
    add(
      'critical',
      'defense',
      '元素抗性未达上限',
      uncappedEle.map(r => `${r.nameZh} ${r.value}% / ${r.max}%（差 ${Math.ceil(r.max - r.value)}%）`).join('；'),
      eleSuggestion
    )
  } else if (checkedEle.length > 0) {
    const lowOvercap = flags.curseImmune
      ? []
      : checkedEle.filter(r => !r.overrideFixed && r.hasOverCap && r.overCap < 15)
    if (lowOvercap.length) {
      add(
        'warning',
        'defense',
        '元素抗性溢出偏低',
        lowOvercap.map(r => `${r.nameZh} 仅溢出 ${r.overCap}%`).join('；'),
        '遇到元素要害诅咒或曝晒图词缀时可能掉抗，建议留出 15%~30% 溢出。'
      )
    } else {
      const checkedSummary = checkedEle.map(r => `${r.shortZh.replace('抗', '')} ${r.value}%`).join(' / ')
      const exemptNote = exemptEle.length
        ? `（${exemptEle.map(r => `${r.shortZh}已豁免`).join('、')}）`
        : ''
      add(
        'ok',
        'defense',
        '元素抗性已满且留有余量',
        `${checkedSummary}${exemptNote}`
      )
    }
  } else if (exemptEle.length > 0) {
    add(
      'info',
      'defense',
      '三元素抗性均受特殊机制豁免',
      exemptEle.map(r => `${r.nameZh}：${r.exemptionReason}`).join('；')
    )
  }

  // 1b. Special-mechanic advisories for exempted / transformed elemental resistances
  const hitOnlyRiskEle = exemptEle.filter(r => r.exemptionMode === 'hit_only_conversion' && (r.value < 0 || r.dotRiskWarn || r.status === 'warn'))
  if (hitOnlyRiskEle.length) {
    add(
      'warning',
      'defense',
      '击中已转伤但对应元素持续伤害仍有风险',
      hitOnlyRiskEle.map(r => `${r.nameZh} ${r.value}%（击中 100% 转换，但持续伤害仍有 ${r.dotRemainPct}% 未转）`).join('；'),
      '击中不会因该低抗暴毙，但面对对应元素持续伤害地面/点燃/冰霜地面时需及时走位或通过万神殿/药剂减缓。'
    )
  }

  const highConvNegEle = exemptEle.filter(r => r.exemptionMode === 'hit_full_dot_high' && r.value < 0)
  if (highConvNegEle.length) {
    add(
      'info',
      'defense',
      '高比例承伤转换已生效（豁免负抗红线）',
      highConvNegEle.map(r => `${r.nameZh} ${r.value}%（击中 100% 转出，持续伤害已转出 ${r.dotShiftOutPct}%，残留 ${r.dotRemainPct}%）`).join('；'),
      '核心抗性只需堆高承接转换的目标抗性，战斗中轻微留意残留的持续地面即可。'
    )
  }

  const fullConvEle = exemptEle.filter(r => r.exemptionMode === 'full_conversion')
  if (fullConvEle.length) {
    add(
      'info',
      'defense',
      `已识别全额承伤转换（${fullConvEle.map(r => r.shortZh).join('/')}自动豁免）`,
      fullConvEle.map(r => `${r.nameZh} ${r.value}%：${r.exemptionReason}`).join('；'),
      '换装与市集寻装已自动忽略已豁免抗性缺口，请将词缀预算集中到承接伤害的目标抗性上。'
    )
  }

  if (flags.doryaniPrototype) {
    if (Number(m.armour || 0) > 0 && Number(m.armour) < 20000) {
      add(
        'warning',
        'defense',
        `多里亚尼原型护甲偏低（${Math.round(m.armour).toLocaleString()}）`,
        '多里亚尼的原型依靠护甲替代闪电抗性减免闪电击中伤害，护甲偏低时承受高额电击风险较大。',
        '建议通过坚定光环、花岗岩药剂或高护甲防具将护甲拉升至 30,000 以上。'
      )
    }
    add(
      'info',
      'defense',
      '多里亚尼的原型已生效（负电抗豁免）',
      `当前闪电抗性 ${elements.lightning.value}%，护甲 ${Math.round(m.armour || 0).toLocaleString()} 承接闪电击中伤害。`,
      '注意护甲不减免闪电持续伤害（如法力虹吸怪），遭遇时请优先规避。'
    )
  }

  if (flags.veilOfTheNight) {
    add(
      'info',
      'defense',
      `${flags.veilOfTheNightItem ? '夜幕面纱' : '抗性锁零机制'}已生效`,
      '元素抗性被机制强制固定为 0%，已豁免未满红线。'
    )
  }
  if (flags.replicaVeilOfTheNight) {
    add(
      'info',
      'defense',
      `${flags.replicaVeilOfTheNightItem ? '仿品夜幕面纱' : '抗性锁零机制'}已生效`,
      '混沌抗性被机制强制固定为 0%，已豁免未满红线。'
    )
  }

  if (flags.meldingOfTheFlesh) {
    const sharedCap = Math.max(elements.fire.max, elements.cold.max, elements.lightning.max)
    if (sharedCap <= 78) {
      add(
        'warning',
        'defense',
        `梅尔丁之肉共享最大抗性偏低（${sharedCap}%）`,
        '梅尔丁之肉带来 -70%~-80% 全抗惩罚，若最高最大元素抗性未明显拉高则性价比不足。',
        '建议通过单系纯洁光环（如冰/火/雷纯洁）+ 盾牌/天赋/珠宝将单一元素最大抗性堆至 85%~90%。'
      )
    }
  }

  if (flags.wiseOak) {
    add(
      'info',
      'defense',
      '已装备智者橡木（The Wise Oak）',
      '未封顶元素抗性最高/最低项会直接影响穿透与减伤效果，调抗换装时留意三抗未封顶数值平衡。'
    )
  }

  // 2. Chaos Resistance (CI / Divine Flesh / Fourth Vow / Tainted Pact / Eternal Damnation / Shavronne aware)
  const chaos = elements.chaos
  if (flags.chaosInoculation) {
    add(
      'ok',
      'defense',
      '混沌免疫（CI）已生效',
      chaos.noteText
    )
  } else if (chaos.exemptionMode === 'tainted_pact') {
    add(
      'info',
      'defense',
      `污秽契约已生效（混沌抗性 ${chaos.value}% 豁免红线）`,
      '生命偷取期间混沌持续伤害会转为回复生命，但混沌击中伤害仍正常生效。',
      '请确保实战偷取覆盖率不断档，并留意高额混沌击中承伤。'
    )
  } else if (chaos.exempt) {
    add('info', 'defense', `混沌抗性已按特殊机制豁免（${chaos.badgeText}）`, chaos.noteText)
  } else if (flags.divineFlesh) {
    if (chaos.value < chaos.max) {
      add(
        'critical',
        'defense',
        `神圣血肉下混沌抗性未达上限（${chaos.value}% / ${chaos.max}%）`,
        `神圣血肉将 50% 元素伤害转为混沌伤害，混沌抗性尚差 ${Math.ceil(chaos.max - chaos.value)}% 会直接放大所有元素承伤。`,
        '第一优先级通过戒指/鞋/头盔/星团补满混沌抗性至最大上限。'
      )
    } else {
      add('ok', 'defense', `神圣血肉混沌抗性已满（${chaos.value}% / ${chaos.max}%）`, '承接 50% 元素转混伤害的防线已达标。')
    }
  } else if (chaos.value < 0) {
    const detail = flags.chaosDoesNotBypassES
      ? '虽有防穿盾机制保护生命，但负混沌抗性在高阶异界图与 T17 中仍会导致能量护盾被混沌伤害瞬间击穿。'
      : '高阶异界图与 T17 中混沌伤害极易瞬秒负混抗角色。'
    const tip = flags.eternalDamnation
      ? '永恒诅咒生效中，补高混沌抗性还可同步获得高额额外元素减伤，建议优先补至满抗。'
      : '建议在戒指、鞋、头盔或紫晶药剂上至少补至 20%~75%。'
    add('critical', 'defense', `混沌抗性为负（${chaos.value}%）`, detail, tip)
  } else if (flags.eternalDamnation && chaos.value < chaos.max) {
    add(
      'warning',
      'defense',
      `永恒诅咒下混沌抗性未满（${chaos.value}% / ${chaos.max}%）`,
      '永恒诅咒会将混沌抗性的一半转化为额外元素减伤，未满混抗会同时损失大量全元素坦度。',
      '换装与药剂优先把混沌抗性补满至上限。'
    )
  } else if (chaos.value < 40) {
    if (flags.fourthVow && Number(m.armour || 0) >= 25000) {
      add(
        'info',
        'defense',
        `第四誓言护甲承接混沌击中（混抗 ${chaos.value}%）`,
        `当前护甲 ${Math.round(m.armour).toLocaleString()} 可有效减免混沌击中，但混沌持续伤害（中毒/腐蚀地面）不受护甲减免。`,
        '若常刷高阶毒伤/腐蚀图，仍建议顺带补高混沌抗性。'
      )
    } else {
      add(
        'warning',
        'defense',
        `混沌抗性偏低（${chaos.value}%）`,
        '当前混沌抗性尚未达到舒适区间，面对混沌怪群存在猝死风险。',
        '换装时优先选择带混沌抗性的后缀。'
      )
    }
  } else {
    add('ok', 'defense', `混沌抗性良好（${chaos.value}%）`, '混沌伤害承压能力达标。')
  }

  // 3. Attribute Requirements (only flag genuine deficits where current < requirement; tight margin >= 0 is not a defect)
  const attrDeficits = []
  for (const [label, cur, req] of [['力量', m.str, m.reqStr], ['敏捷', m.dex, m.reqDex], ['智慧', m.int, m.reqInt]]) {
    if (cur != null && req != null && Number.isFinite(Number(cur)) && Number.isFinite(Number(req)) && Number(req) > 0 && Number(cur) < Number(req)) {
      attrDeficits.push(`${label} ${Math.round(Number(cur))} / 需求 ${Math.round(Number(req))}`)
    }
  }
  if (attrDeficits.length) {
    add('critical', 'attributes', '角色属性不满足装备或宝石需求', attrDeficits.join('；'), '需先通过项链/戒指/天赋大点补足属性，否则部分装备或宝石会失效。')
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
      : '可在上方「光环与战斗配置」中关闭不常驻的光环，并对照「魔力保留明细」核对启蒙、头盔古灵、星团珠宝或专精保留词缀。'
    add('critical', 'resource', `魔力保留溢出（剩余 ${Math.round(m.manaUnreserved)}）`, `当前勾选开启的光环超过了 100% 魔力上限。${effNote}`, hint, { actionType: 'auraConfig' })
  } else if (!m.bloodMagic && !m.eldritchBattery && m.manaCost > 0 && m.manaUnreserved < m.manaCost) {
    add('warning', 'resource', `未保留魔力低于主技能蓝耗（${Math.round(m.manaUnreserved)} < ${Math.round(m.manaCost)}）`, '实战可能出现卡蓝无法施放主技能的情况。', '通过戒指 -魔力消耗工艺台词缀、补保留或调整光环开关解决。', { actionType: 'auraConfig' })
  }

  // 7. Physical Max Hit
  if (m.physMaxHit > 0 && m.physMaxHit < 10000) {
    const physTip = flags.transcendence
      ? '超然（Transcendence）使护甲不再减免物理伤害，请通过物理转元素承伤、耐力球与防御光环补足物理承伤。'
      : '可考虑补充物理转元素承伤、护甲/耐力球或防御光环。'
    add(
      'warning',
      'defense',
      `物理单次最大承伤偏低（${Math.round(m.physMaxHit).toLocaleString()}）`,
      '面对高额物理猛击（如塑界者猛击/T17 物理怪）抗风险能力较弱。',
      physTip
    )
  }

  // 8. Amulet Anoint check (distinguish Corrupted Amulets / Talismans requiring Tainted Oil & strip placeholder 'Item')
  const amulet = slots.find(s => s.slotName === 'Amulet')
  if (amulet?.equipped && (!amulet.anoints || amulet.anoints.length === 0)) {
    const cleanedName = pobLocalizer.cleanDisplayItemName(amulet.nameZh || amulet.name, amulet.baseName, amulet.baseNameZh)
    const amuletTitle = cleanedName || amulet.baseNameZh || pobLocalizer.itemName(amulet.baseName) || '当前项链'
    const isTalisman = Boolean(amulet.isTalisman) || /\btalisman\b|魔符/i.test(`${amulet.baseName || ''} ${amulet.baseNameZh || ''} ${amulet.name || ''} ${amulet.raw || ''}`)
    const isCorrupted = Boolean(amulet.corrupted) || /^\s*corrupted\s*$/im.test(amulet.raw || '')
    if (isTalisman || isCorrupted) {
      const kindLabel = isTalisman ? '腐化魔符' : '已腐化项链'
      add(
        'warning',
        'gear',
        `${kindLabel}尚未涂油（需污秽圣油）`,
        `当前${kindLabel}「${amuletTitle}」未检测到涂油天赋。`,
        '已腐化项链 / 魔符无法直接使用常规圣油涂油，需额外消耗 1 瓶「污秽圣油（Tainted Oil）」方可涂油；可在「输出」分组中查看 PoB 全量试算的最优涂油方案。'
      )
    } else {
      add(
        'warning',
        'gear',
        '项链尚未涂油（Anoint）',
        `当前项链「${amuletTitle}」未检测到涂油天赋。`,
        '可在「输出」分组中查看 PoB 全量试算的最优涂油方案。'
      )
    }
  }

  // 9. Flask quality & duplicate mods (exempt Tinctures & Mageblood permanent Magic Utility Flasks)
  const magebloodCount = getMagebloodPermanentFlaskCount(slots)
  const orderedFlasks = flasks
    .map((f, idx) => ({ flask: f, order: parseFlaskSlotOrder(f?.slotName, idx) }))
    .sort((a, b) => a.order - b.order)
  let magebloodApplied = 0
  const lowQualityFlasks = []
  for (const { flask: f } of orderedFlasks) {
    if (!f) continue
    if (isTinctureFlask(f)) continue
    let magebloodExempt = false
    if (magebloodCount > 0 && isMagicUtilityFlask(f)) {
      magebloodApplied += 1
      if (magebloodApplied <= magebloodCount) {
        magebloodExempt = true
      }
    }
    if (!magebloodExempt && Number(f.quality ?? 0) < 20) {
      lowQualityFlasks.push(f)
    }
  }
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
    if (isTinctureFlask(flask)) continue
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

  // 10. Main skill gem completeness (respect real naturalMaxLevel, exempt Empower/Enlighten/Enhance 0% quality at max level, CWDT groups, and item-granted skills)
  const mainGroup = skills.find(g => g.isMain)
  if (mainGroup) {
    const groupHasCwdt = isCwdtGroup(mainGroup)
    const lowGems = []
    for (const g of mainGroup.gems || []) {
      if (!g || !g.enabled || g.isAwakened || g.isReservation || g.isItemGranted || (g.isVaal && !g.enableGlobal2)) {
        continue
      }
      const maxLevel = resolveGemMaxLevel(g)
      const levelLow = !groupHasCwdt && Number(g.level ?? 0) < maxLevel
      const qualityExempt = isQualityExpOnlyGem(g) && Number(g.level ?? 0) >= maxLevel
      const qualityLow = !qualityExempt && Number(g.quality ?? 0) < 20
      if (levelLow || qualityLow) {
        lowGems.push({ ...g, maxLevel })
      }
    }
    if (lowGems.length) {
      const allStandard20 = lowGems.every(g => g.maxLevel === 20)
      add(
        'warning',
        'gems',
        allStandard20
          ? `主技能组有 ${lowGems.length} 颗宝石未达 20/20`
          : `主技能组有 ${lowGems.length} 颗宝石未达满级/20品质`,
        lowGems.map(g => {
          const label = g.nameZh || pobLocalizer.skill(g.name)
          return g.maxLevel === 20
            ? `${label} (${g.level}/${g.quality})`
            : `${label} (${g.level}/${g.maxLevel}级, ${g.quality}%)`
        }).join('、'),
        '优先补齐品质或等级，通常是成本最低的确定性提升。'
      )
    }
  }

  const order = { critical: 0, warning: 1, info: 2, ok: 3 }
  findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9))
  const criticalCount = findings.filter(f => f.severity === 'critical').length
  const warningCount = findings.filter(f => f.severity === 'warning').length
  const healthScore = Math.max(
    10,
    Math.min(100, 100 - criticalCount * 22 - warningCount * 8)
  )

  return {
    healthScore,
    criticalCount,
    warningCount,
    resistanceProfile,
    mechanics,
    findings
  }
}
