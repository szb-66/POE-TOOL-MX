const CN_ITEM_CLASS_HEADERS = Object.freeze({
  BodyArmour: '胸甲',
  Helmet: '头部',
  Gloves: '手套',
  Boots: '鞋子',
  Shield: '盾',
  Ring: '戒指',
  Amulet: '护身符',
  Belt: '腰带',
  Quiver: '箭袋',
  Claw: '爪',
  Dagger: '匕首',
  RuneDagger: '符文匕首',
  Wand: '法杖',
  OneHandSword: '单手剑',
  ThrustingOneHandSword: '细剑',
  OneHandAxe: '单手斧',
  OneHandMace: '单手锤',
  Sceptre: '权杖',
  Bow: '弓',
  Staff: '长杖',
  Warstaff: '战杖',
  TwoHandSword: '双手剑',
  TwoHandAxe: '双手斧',
  TwoHandMace: '双手锤',
  Jewel: '珠宝',
  AbyssJewel: '深渊珠宝'
})

const EN_ITEM_CLASS_HEADERS = Object.freeze({
  BodyArmour: 'Body Armours',
  Helmet: 'Helmets',
  Gloves: 'Gloves',
  Boots: 'Boots',
  Shield: 'Shields',
  Ring: 'Rings',
  Amulet: 'Amulets',
  Belt: 'Belts',
  Quiver: 'Quivers',
  Claw: 'Claws',
  Dagger: 'Daggers',
  RuneDagger: 'Rune Daggers',
  Wand: 'Wands',
  OneHandSword: 'One Hand Swords',
  ThrustingOneHandSword: 'Thrusting One Hand Swords',
  OneHandAxe: 'One Hand Axes',
  OneHandMace: 'One Hand Maces',
  Sceptre: 'Sceptres',
  Bow: 'Bows',
  Staff: 'Staves',
  Warstaff: 'Warstaves',
  TwoHandSword: 'Two Hand Swords',
  TwoHandAxe: 'Two Hand Axes',
  TwoHandMace: 'Two Hand Maces',
  Jewel: 'Jewels',
  AbyssJewel: 'Abyss Jewels'
})

const CN_INFLUENCE_FOOTERS = Object.freeze({
  shaper: '塑界者物品',
  elder: '裂界者物品',
  crusader: '圣战者物品',
  redeemer: '救赎者物品',
  hunter: '狩猎者物品',
  warlord: '督军物品'
})

const EN_INFLUENCE_FOOTERS = Object.freeze({
  shaper: 'Shaper Item',
  elder: 'Elder Item',
  crusader: 'Crusader Item',
  redeemer: 'Redeemer Item',
  hunter: 'Hunter Item',
  warlord: 'Warlord Item'
})

const ASPECT_TRADE_NAMES = Object.freeze({
  cat: { cn: '猫之势', en: 'Aspect of the Cat' },
  avian: { cn: '鸟之势', en: 'Aspect of the Avian' },
  crab: { cn: '蟹之势', en: 'Aspect of the Crab' },
  spider: { cn: '蛛之势', en: 'Aspect of the Spider' }
})

const SPECIAL_FUNCTIONAL_BASES = Object.freeze([
  {
    keys: ['stygian vise', 'stygian_vise', '冥河腰带', '深渊腰带'],
    baseLabelCn: '冥河腰带',
    featureLabel: '深渊插槽',
    notice: '异底材参考，不含深渊插槽（原目标为冥河腰带专属基底），挂单非等价成品'
  },
  {
    keys: ['vermillion ring', 'vermillion_ring', '朱砂之戒'],
    baseLabelCn: '朱砂之戒',
    featureLabel: '最大生命提高基底',
    notice: '异底材参考，不含朱砂之戒最大生命提高专属基底，挂单非等价成品'
  },
  {
    keys: ['bone ring', 'bone_ring', '髓骨戒指'],
    baseLabelCn: '髓骨戒指',
    featureLabel: '召唤生物元素抗性基底',
    notice: '异底材参考，不含髓骨戒指召唤生物抗性专属基底，挂单非等价成品'
  },
  {
    keys: ['opal ring', 'opal_ring', '蛋白石戒指'],
    baseLabelCn: '蛋白石戒指',
    featureLabel: '元素伤害提高基底',
    notice: '异底材参考，不含蛋白石戒指元素伤害专属基底，挂单非等价成品'
  },
  {
    keys: ['steel ring', 'steel_ring', '合金戒指'],
    baseLabelCn: '合金戒指',
    featureLabel: '攻击物理点伤基底',
    notice: '异底材参考，不含合金戒指物理点伤专属基底，挂单非等价成品'
  },
  {
    keys: ['crystal belt', 'crystal_belt', '水晶腰带'],
    baseLabelCn: '水晶腰带',
    featureLabel: '最大能量护盾基底',
    notice: '异底材参考，不含水晶腰带能量护盾专属基底，挂单非等价成品'
  },
  {
    keys: ['blue pearl amulet', 'blue_pearl_amulet', '蓝玉护身符'],
    baseLabelCn: '蓝玉护身符',
    featureLabel: '魔力回复速度基底',
    notice: '异底材参考，不含蓝玉护身符魔力回复专属基底，挂单非等价成品'
  },
  {
    keys: ['two-toned boots', 'two_toned_boots', '异色鞋'],
    baseLabelCn: '异色鞋',
    featureLabel: '双抗性专属基底',
    notice: '异底材参考，不含异色鞋双抗性专属基底，挂单非等价成品'
  },
  {
    keys: ['convoking wand', 'convoking_wand', '召集法杖'],
    baseLabelCn: '召集法杖',
    featureLabel: '召唤生物专属基底',
    notice: '异底材参考，不含召集法杖召唤生物专属基底，挂单非等价成品'
  },
  {
    keys: ['cogwork ring', 'cogwork_ring', '齿轮戒指'],
    baseLabelCn: '齿轮戒指',
    featureLabel: '词缀槽位改造基底',
    notice: '异底材参考，不含齿轮戒指特殊词缀槽位机制，挂单非等价成品'
  },
  {
    keys: ['helical ring', 'helical_ring', '螺旋戒指'],
    baseLabelCn: '螺旋戒指',
    featureLabel: '词缀槽位强化基底',
    notice: '异底材参考，不含螺旋戒指特殊词缀槽位机制，挂单非等价成品'
  },
  {
    keys: ['simplex amulet', 'simplex_amulet', '单向护身符'],
    baseLabelCn: '单向护身符',
    featureLabel: '词缀效果放大基底',
    notice: '异底材参考，不含单向护身符专属机制，挂单非等价成品'
  },
  {
    keys: ['focused amulet', 'focused_amulet', '聚焦护身符'],
    baseLabelCn: '聚焦护身符',
    featureLabel: '词缀效果放大基底',
    notice: '异底材参考，不含聚焦护身符专属机制，挂单非等价成品'
  }
])

export function describeSpecialFunctionalBase(baseOrName) {
  if (!baseOrName) return null
  const candidates = (typeof baseOrName === 'string'
    ? [baseOrName]
    : [baseOrName.sourceId, baseOrName.name, baseOrName.displayName, baseOrName.baseName, baseOrName.displayBaseName]
  )
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean)
  if (!candidates.length) return null
  for (const entry of SPECIAL_FUNCTIONAL_BASES) {
    if (candidates.some((c) => entry.keys.includes(c))) {
      return {
        isSpecial: true,
        baseLabelCn: entry.baseLabelCn,
        featureLabel: entry.featureLabel,
        notice: entry.notice,
        keys: [...entry.keys]
      }
    }
  }
  return null
}

function listingMatchesTargetBase(listing, targetBaseKeys = []) {
  const rawType = String(listing?.baseType || listing?.item?.baseType || listing?.item?.typeLine || '').trim().toLowerCase()
  if (!rawType) return null
  return targetBaseKeys.some((key) => rawType === key || rawType.endsWith(` ${key}`))
}

const RANGE_TOKEN_RE = /\(\s*([+-]?\d+(?:\.\d+)?)\s*[—–-]\s*([+-]?\d+(?:\.\d+)?)\s*\)/g
const POEDB_SKILL_MARKUP_RE = /\[[^\]|]+\|([^\]]+)\]/g
const POEDB_INTERNAL_FLAG_LINE_RE = /^(?:grant focus skill|unique insanity do weird things)\s*\[\d+\]$/i
const CN_REDUNDANT_GRANT_LINE_RE = /^赋予\s+\d+\s+级\s+(?:狂野怒火|火焰爆破|幽鬼之灵|召唤幽狼)$/

const POEDB_LOCAL_SUPPORT_NAMES = Object.freeze({
  'added fire damage': 'Added Fire Damage',
  'additional accuracy': 'Additional Accuracy',
  'arcane surge': 'Arcane Surge',
  blind: 'Blind',
  brutality: 'Brutality',
  'cast on crit': 'Cast On Critical Strike',
  'cast on damage taken': 'Cast when Damage Taken',
  'cast on kill': 'Cast on Melee Kill',
  'cast while channelling': 'Cast while Channelling',
  'chance to bleed': 'Chance to Bleed',
  'cold penetration': 'Cold Penetration',
  'concentrated area': 'Concentrated Effect',
  'controlled destruction': 'Controlled Destruction',
  efficacy: 'Efficacy',
  'elemental focus': 'Elemental Focus',
  'elemental proliferation': 'Elemental Proliferation',
  'endurance charge on stun': 'Endurance Charge on Melee Stun',
  'faster attacks': 'Faster Attacks',
  'faster cast': 'Faster Casting',
  'faster projectiles': 'Faster Projectiles',
  'fire penetration': 'Fire Penetration',
  fortify: 'Fortify',
  hypothermia: 'Hypothermia',
  immolate: 'Immolate',
  'increased area': 'Increased Area of Effect',
  'increased burning damage': 'Burning Damage',
  'increased critical damage': 'Increased Critical Damage',
  'increased critical strikes': 'Increased Critical Strikes',
  'increased duration': 'More Duration',
  'increased minion damage': 'Minion Damage',
  'increased minion life': 'Minion Life',
  innervate: 'Innervate',
  'item rarity': 'Item Rarity',
  'lesser multiple projectiles': 'Multiple Projectiles',
  'lesser poison': 'Chance to Poison',
  'life leech': 'Life Leech',
  'lightning penetration': 'Lightning Penetration',
  maim: 'Maim',
  'mana leech': 'Mana Leech',
  'melee physical damage': 'Melee Physical Damage',
  'melee splash': 'Melee Splash',
  multicast: 'Spell Echo',
  multistrike: 'Multistrike',
  onslaught: 'Momentum',
  'parallel projectiles': 'Volley',
  poison: 'Critical Strike Affliction',
  'power charge on crit': 'Power Charge On Critical',
  'ranged attack totem': 'Ballista Totem',
  'reduced duration': 'Less Duration',
  'reduced mana cost': 'Inspiration',
  'remote mine': 'High-Impact Mine',
  ruthless: 'Ruthless',
  'slower projectiles': 'Slower Projectiles',
  'spell cascade': 'Spell Cascade',
  'spell totem': 'Spell Totem',
  'spirit strike': 'Ancestral Call',
  trap: 'Trap',
  'trap and mine damage': 'Trap and Mine Damage',
  'trap cooldown': 'Advanced Traps',
  'unbound ailments': 'Unbound Ailments',
  'weapon elemental damage': 'Elemental Damage with Attacks'
})

const POEDB_LOCAL_GRANT_SKILLS = Object.freeze({
  anger: 'Anger',
  clarity: 'Clarity',
  convocation: 'Convocation',
  'decoy totem': 'Decoy Totem',
  determination: 'Determination',
  discipline: 'Discipline',
  'enduring cry': 'Enduring Cry',
  envy: 'Envy',
  grace: 'Grace',
  haste: 'Haste',
  hatred: 'Hatred',
  'herald of ash': 'Herald of Ash',
  'herald of ice': 'Herald of Ice',
  'herald of thunder': 'Herald of Thunder',
  'rallying cry': 'Rallying Cry',
  vitality: 'Vitality',
  wrath: 'Wrath'
})

function normalizeSingleCraftingTradeLine(rawLine, { isEn = false } = {}) {
  let line = String(rawLine || '').trim()
  if (!line) return ''
  if (POEDB_INTERNAL_FLAG_LINE_RE.test(line)) return ''

  // Strip POEDB inline skill markup such as [FireBurstOnHit::20|Fire Burst] -> Fire Burst
  if (line.includes('[') && line.includes('|')) {
    line = line.replace(POEDB_SKILL_MARKUP_RE, '$1')
  }

  if (isEn) {
    // Translate POEDB English internal Shaper/Elder support & skill grant placeholders.
    // MUST include the "Support" suffix so official trade resolves to explicit.effect_*
    // (Shaper/Elder fixed support mod) and NEVER to explicit.indexable_support_* (Forbidden Shako).
    const supportMatch = line.match(/^local display socketed gems (?:get|supported by (?:level )?x)\s+(.+?)(?:\s+level)?\s*\[0\]$/i)
    if (supportMatch) {
      const key = supportMatch[1].trim().toLowerCase()
      const officialName = POEDB_LOCAL_SUPPORT_NAMES[key]
      if (officialName) return `Socketed Gems are Supported by Level 1 ${officialName} Support`
    }
    const grantMatch = line.match(/^local display grants (?:level x |skil(?:l)?\s+)?(.+?)(?:\s+level)?\s*\[0\]$/i)
    if (grantMatch) {
      const key = grantMatch[1].trim().toLowerCase()
      const officialSkill = POEDB_LOCAL_GRANT_SKILLS[key]
      if (officialSkill) return `Grants Level 1 ${officialSkill}`
    }

    // Align POEDB English singular/plural & article wording with official GGG Trade stat templates
    line = line
      .replace(/^Skills fire 1 additional Projectiles$/i, 'Skills fire an additional Projectile')
      .replace(/^Gain 1 Endurance Charges every 4 seconds while Stationary$/i, 'Gain an Endurance Charge every 4 seconds while Stationary')
      .replace(/^Gain (\d+) Endurance Charges every second if you've been Hit Recently$/i, "Gain $1 Endurance Charge every second if you've been Hit Recently")
      .replace(/^([+-]?\d+(?:\.\d+)?) metres to Melee Strike Range if you have Killed Recently$/i, '$1 metre to Melee Strike Range if you have Killed Recently')
      .replace(/^(While (?:a Unique Enemy|a Pinnacle Atlas Boss) is in your Presence, )?Non-Vaal Strike Skills target (\d+) additional nearby Enemies$/i, '$1Non-Vaal Strike Skills target $2 additional nearby Enemy')
      .replace(/^Drops Burning Ground while moving, dealing (\d+(?:\.\d+)?) Fire Damage per second for (\d+(?:\.\d+)?) seconds$/i, 'Drops Burning Ground while moving, dealing $1 Fire Damage per second for $2 second')
      .replace(/^You can apply an additional Curse$/i, 'You can apply 1 additional Curses')
      .replace(/^(While (?:a Unique Enemy|a Pinnacle Atlas Boss) is in your Presence, )?(Freezes|Ignites|Shocks) you inflict spread to other Enemies within (\d+(?:\.\d+)?) metres$/i, '$1$2 you inflict spread to other Enemies within $3 metre')
    return line
  }

  // Align POEDB CN wording differences with official CN Trade catalog matchers.
  // NOTE: Do NOT rewrite 「镶嵌的宝石被 # 级 X（辅） 辅助」 to 「插入的技能石被 # 级的X辅助」:
  // the former maps to Shaper/Elder explicit.effect_* while the latter maps to Forbidden Shako explicit.indexable_support_*.
  line = line
    .replace(/^生命每秒再生\s*([+-]?\d+(?:\.\d+)?)$/, '每秒再生 $1 生命')
    .replace(/^[減减]少\s*(\d+(?:\.\d+)?)%\s*你身上的冻结效果$/, '减少 $1% 你身上的冰冻效果')
    .replace(/^暴击时获得\s*1\s*充能$/, '暴击时获得 1 点充能')
  return line
}

/**
 * 将 POEDB 做装数据集词缀文本规范化为官方市集查价可识别的标准剪贴板文本：
 * - 清理 POEDB 内部技能标记 `[SkillId::Lvl|Name]` 与非词缀内部行（如 `grant focus skill [1]`）；
 * - 还原国际服 POEDB 未展开的 `local display ... [0]` 势力辅助/赋予技能行；
 * - 对齐 POEDB 与官方市集之间的单复数、冠词及国服简繁/语序差异。
 */
export function normalizeCraftingTradeModText(rawText, { isEn = false } = {}) {
  const rawLines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (!rawLines.length) return ''

  const hasNonGrantLine = rawLines.length > 1 && rawLines.some((l) => !CN_REDUNDANT_GRANT_LINE_RE.test(l))
  const out = []
  for (const rawLine of rawLines) {
    if (!isEn && hasNonGrantLine && CN_REDUNDANT_GRANT_LINE_RE.test(rawLine)) continue
    const normalized = normalizeSingleCraftingTradeLine(rawLine, { isEn })
    if (normalized) out.push(normalized)
  }
  return out.join('\n')
}

function defaultWaitWithAbort(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('询价已取消', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('询价已取消', 'AbortError'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function pickThresholdFromBounds(lowRaw, highRaw) {
  const a = Number(lowRaw)
  const b = Number(highRaw)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a
  if (a < 0 && b < 0) return Math.max(a, b)
  return Math.min(a, b)
}

/**
 * 将带范围的词缀模板文本（如 `+(90—99) 最大生命` 或 `非吟唱技能的总魔力消耗 (-7—-6)`）
 * 渲染为所选最低可接受 T 级的下限值文本，供 PriceCheckService 提取为官方市集 min 过滤门槛。
 */
export function renderTierThresholdText(rawText, valueRanges = []) {
  const source = String(rawText || '').trim()
  if (!source) return ''
  const ranges = Array.isArray(valueRanges) ? valueRanges : []
  let rangeCursor = 0
  let rendered = source.replace(RANGE_TOKEN_RE, (_full, left, right) => {
    const range = ranges[rangeCursor++]
    const chosen = range && Number.isFinite(Number(range.min)) && Number.isFinite(Number(range.max))
      ? pickThresholdFromBounds(range.min, range.max)
      : pickThresholdFromBounds(left, right)
    return String(chosen)
  })
  if (rendered.includes('#') && ranges.length > rangeCursor) {
    rendered = rendered.replace(/#/g, () => {
      const range = ranges[rangeCursor++]
      if (!range) return '1'
      const chosen = pickThresholdFromBounds(range.min, range.max)
      return Number.isFinite(chosen) ? String(chosen) : '1'
    })
  }
  return rendered
}

function collectDatasetModifiers(dataset) {
  if (Array.isArray(dataset?.modifiers) && dataset.modifiers.length) {
    return dataset.modifiers
  }
  if (Array.isArray(dataset?.modifierFamilies)) {
    return dataset.modifierFamilies.flatMap((family) => family?.entries || [])
  }
  return []
}

function findDatasetBase(dataset, request = {}) {
  const bases = Array.isArray(dataset?.bases) ? dataset.bases : []
  if (request.baseId) {
    const exact = bases.find((b) => b.id === request.baseId)
    if (exact) return exact
  }
  const baseName = String(request.baseName || request.displayBaseName || '').trim()
  if (baseName) {
    return bases.find((b) => b.name === baseName || b.displayName === baseName) || null
  }
  return null
}

function findTierByIdAcrossDataset(modifiers, tierId) {
  if (!tierId) return null
  for (const modifier of modifiers) {
    for (const tier of modifier?.tiers || []) {
      if (tier.id === tierId) return { modifier, tier, kind: 'tier' }
    }
    for (const option of modifier?.craftedOptions || []) {
      if (option.id === tierId || option.optionId === tierId || option.craftId === tierId) {
        return { modifier, tier: option, kind: 'crafted' }
      }
    }
  }
  return null
}

function resolveTargetGroupId(modifiers, target) {
  if (!target) return ''
  const explicitGid = String(target.groupId || '').trim()
  if (explicitGid) return explicitGid
  const modifier = modifiers.find((m) =>
    (target.modifierId && m.id === target.modifierId) ||
    (target.goalId && (m.goalId === target.goalId || m.id === target.goalId))
  ) || null
  return String(modifier?.groupId || '').trim()
}

function resolveExplicitTargetLine(modifiers, target, isEn = false) {
  if (!target || target.enabled === false || target.unmapped) return null

  const aspectId = String(target.minTierId || target.modifierId || target.goalId || '')
  const aspectMatch = aspectId.match(/^beast-aspect:(cat|avian|crab|spider):(20|30)$/)
  if (aspectMatch) {
    const names = ASPECT_TRADE_NAMES[aspectMatch[1]]
    const level = aspectMatch[2]
    if (names) {
      return {
        text: isEn ? `Grants Level ${level} ${names.en}` : `赋予 ${level} 级 ${names.cn}`,
        crafted: false
      }
    }
  }

  const modifier = modifiers.find((m) =>
    (target.modifierId && m.id === target.modifierId) ||
    (target.goalId && (m.goalId === target.goalId || m.id === target.goalId))
  ) || null

  let tierObj = null
  const modifierIsCraftedOnly = Boolean(
    modifier && (
      String(modifier.source || '').toLowerCase() === 'crafted'
      || (
        Array.isArray(modifier.craftedOptions)
        && modifier.craftedOptions.length > 0
        && !(modifier.tiers || []).some((t) => Number(t?.weight) > 0)
      )
    )
  )
  let isCraftedOnly = String(target.source || '').toLowerCase() === 'crafted' || Boolean(target.isCraftedOnSource) || modifierIsCraftedOnly

  if (modifier) {
    if (target.minTierId) {
      tierObj = (modifier.tiers || []).find((t) => t.id === target.minTierId) || null
      if (tierObj) isCraftedOnly = modifierIsCraftedOnly || Boolean(target.isCraftedOnSource)
      if (!tierObj) {
        const craftedOpt = (modifier.craftedOptions || []).find((o) =>
          o.id === target.minTierId || o.optionId === target.minTierId || o.craftId === target.minTierId
        )
        if (craftedOpt) {
          tierObj = craftedOpt
          isCraftedOnly = modifierIsCraftedOnly || !(modifier.tiers && modifier.tiers.length > 0) || Boolean(target.isCraftedOnSource)
        }
      }
    }
    if (!tierObj && Number(target.tierNumber) > 0) {
      tierObj = (modifier.tiers || []).find((t) => Number(t.tier) === Number(target.tierNumber)) || null
      if (tierObj) isCraftedOnly = modifierIsCraftedOnly || Boolean(target.isCraftedOnSource)
    }
    if (!tierObj && Array.isArray(modifier.tiers) && modifier.tiers.length > 0) {
      tierObj = modifier.tiers[0]
      isCraftedOnly = modifierIsCraftedOnly || Boolean(target.isCraftedOnSource)
    }
    if (!tierObj && Array.isArray(modifier.craftedOptions) && modifier.craftedOptions.length > 0) {
      tierObj = modifier.craftedOptions[0]
      isCraftedOnly = true
    }
  } else if (target.minTierId) {
    const found = findTierByIdAcrossDataset(modifiers, target.minTierId)
    if (found) {
      tierObj = found.tier
      isCraftedOnly = found.kind === 'crafted'
        || String(found.modifier?.source || '').toLowerCase() === 'crafted'
        || Boolean(target.isCraftedOnSource)
    }
  }

  const rawText = tierObj?.text || target.text || ''
  const rendered = normalizeCraftingTradeModText(
    renderTierThresholdText(rawText, tierObj?.values || target.values || []),
    { isEn }
  )
  if (!rendered) return null
  return {
    text: rendered,
    crafted: Boolean(isCraftedOnly)
  }
}

function resolveEldritchTargetLine(dataset, source, spec, { anyTier = false, isEn = false } = {}) {
  if (!spec || spec.enabled === false) return null
  const families = Array.isArray(dataset?.eldritchImplicitFamilies) ? dataset.eldritchImplicitFamilies : []
  const family = spec.familyId
    ? families.find((f) => f.id === spec.familyId)
    : families.find((f) => f.source === source && (f.tiers || []).some((t) => t.id === spec.tierId))
  const desiredTier = anyTier ? 1 : (Number(spec.minTier ?? spec.tier) || 1)
  const tierObj = anyTier
    ? (family?.tiers?.find((t) => Number(t.tier) === 1) || family?.tiers?.[0] || null)
    : (
        family?.tiers?.find((t) => (spec.tierId && t.id === spec.tierId) || Number(t.tier) === desiredTier)
        || family?.tiers?.find((t) => Number(t.tier) === desiredTier)
        || family?.tiers?.[0]
        || null
      )
  const rawText = tierObj?.text || spec.text || ''
  const rendered = normalizeCraftingTradeModText(
    renderTierThresholdText(rawText, tierObj?.values || []),
    { isEn }
  )
  return rendered || null
}

/**
 * 从结构化试算目标或起手底材描述合成合法的 POE1 装备文本与查价约束参数。
 */
export function synthesizeMarketQuoteRequest(dataset, request = {}) {
  const kind = request?.kind === 'base' ? 'base' : 'finished'
  const exactBase = request?.exactBase !== false
  const ignoreTierMin = Boolean(request?.valueMode || request?.ignoreTierMin)
  const explicitMinIlvl = request?.minItemLevel !== null && request?.minItemLevel !== undefined && Number.isFinite(Number(request.minItemLevel)) && Number(request.minItemLevel) > 0
    ? Math.trunc(Number(request.minItemLevel))
    : null
  const explicitMaxIlvl = request?.maxItemLevel !== null && request?.maxItemLevel !== undefined && Number.isFinite(Number(request.maxItemLevel)) && Number(request.maxItemLevel) > 0
    ? Math.trunc(Number(request.maxItemLevel))
    : null

  if (typeof request?.itemText === 'string' && request.itemText.trim()) {
    return {
      ok: true,
      kind,
      exactBase,
      itemText: request.itemText.trim(),
      minItemLevel: explicitMinIlvl ?? (kind === 'base' && Number(request.itemLevel) > 0 ? Math.trunc(Number(request.itemLevel)) : null),
      maxItemLevel: explicitMaxIlvl,
      ignoreStatValueThresholds: ignoreTierMin,
      rarityFilter: request.rarityFilter || 'nonunique',
      stateFilters: request.stateFilters || null,
      statThresholds: request.statThresholds || null
    }
  }

  const base = findDatasetBase(dataset, request)
  if (!base) {
    return { ok: false, message: '未在数据集中找到所选底材，无法构建市集询价' }
  }

  const modifiers = collectDatasetModifiers(dataset)
  const isEn = String(dataset?.manifest?.locale || '').toLowerCase().startsWith('en')
    || (!/[\u3400-\u9fff]/u.test(base.name || '') && /[A-Za-z]/.test(base.name || ''))
  const baseName = base.name || base.displayName
  const itemLevel = Math.max(
    Number(base.requiredLevel) || 1,
    Math.min(100, Math.trunc(Number(request.itemLevel) || 84))
  )
  const variant = request?.variant && typeof request.variant === 'object' ? request.variant : { kind: 'normal', influences: [] }
  const influences = Array.isArray(variant.influences) ? variant.influences.filter(Boolean) : []

  if (kind === 'base') {
    const sections = []
    const isFracturedBase = variant.kind === 'fractured' || Boolean(variant.fracturedTierId || request.fracturedTierId)
    const fracturedTierId = variant.fracturedTierId || request.fracturedTierId || null
    let fracturedLine = ''

    if (isFracturedBase) {
      const hit = findTierByIdAcrossDataset(modifiers, fracturedTierId)
      if (hit?.tier) {
        fracturedLine = normalizeCraftingTradeModText(renderTierThresholdText(hit.tier.text, hit.tier.values), { isEn })
      } else {
        const fallbackTarget = (request.explicitTargets || []).find((t) => t?.isFracturedOnSource || t?.fractured)
        const resolved = resolveExplicitTargetLine(modifiers, fallbackTarget, isEn)
        fracturedLine = resolved?.text || ''
      }
      if (!fracturedLine) {
        return { ok: false, message: '未找到破裂底材的目标词缀阶级，无法询价现成破裂底' }
      }
    }

    const rarity = isFracturedBase
      ? (isEn ? 'Magic' : '魔法')
      : (isEn ? 'Normal' : '普通')

    if (isEn) {
      sections.push([
        `Item Class: ${EN_ITEM_CLASS_HEADERS[base.itemClass] || base.itemClass}`,
        `Rarity: ${rarity}`,
        baseName
      ])
      sections.push([`Item Level: ${itemLevel}`])
    } else {
      sections.push([
        `物品类别: ${CN_ITEM_CLASS_HEADERS[base.itemClass] || '胸甲'}`,
        `稀 有 度: ${rarity}`,
        baseName
      ])
      sections.push([`物品等级: ${itemLevel}`])
    }

    if (variant.kind === 'synthesized' && Array.isArray(variant.implicits) && variant.implicits.length) {
      sections.push(variant.implicits.map((line) => `${String(line).trim()} (implicit)`))
    }

    if (isFracturedBase && fracturedLine) {
      const fracLines = fracturedLine.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      sections.push(fracLines.map((l) => `${l} (fractured)`))
    }

    const footer = []
    if (variant.kind === 'influenced' || influences.length) {
      for (const inf of influences) {
        const line = isEn ? EN_INFLUENCE_FOOTERS[inf] : CN_INFLUENCE_FOOTERS[inf]
        if (line) footer.push(line)
      }
    }
    if (variant.kind === 'synthesized') {
      footer.push(isEn ? 'Synthesised Item' : '忆境物品')
    }
    if (isFracturedBase) {
      footer.push(isEn ? 'Fractured Item' : '分裂之物')
    }
    if (footer.length) sections.push(footer)

    const stateFilters = {
      corrupted: 'false',
      mirrored: 'false',
      ...(isFracturedBase
        ? { fractured: 'true' }
        : { fractured: 'false', ...(variant.kind === 'synthesized' ? { synthesised: 'true' } : { synthesised: 'false' }) })
    }

    return {
      ok: true,
      kind: 'base',
      exactBase,
      itemText: sections.map((lines) => lines.join('\n')).join('\n--------\n'),
      minItemLevel: explicitMinIlvl ?? itemLevel,
      maxItemLevel: explicitMaxIlvl,
      ignoreStatValueThresholds: ignoreTierMin && isFracturedBase,
      rarityFilter: 'nonunique',
      stateFilters,
      statThresholds: request.statThresholds || null
    }
  }

  // kind === 'finished'
  const ignoreCraftedTargets = Boolean(request?.ignoreCraftedTargets)
  const ignoreEldritchTargets = Boolean(request?.ignoreEldritchTargets)
  const rawTargets = (request.explicitTargets || []).filter((t) => t && t.enabled !== false && !t.unmapped)
  const rawPools = Array.isArray(request.targetPools) ? request.targetPools : []
  const hasPoolPayload = rawPools.length > 0

  const effectivePinnedTargets = hasPoolPayload
    ? rawTargets.filter((t) => Boolean(t.pinned))
    : [...rawTargets]
  const orderedPools = []
  if (hasPoolPayload) {
    const pinnedGroupIds = new Set(
      effectivePinnedTargets.map((t) => resolveTargetGroupId(modifiers, t)).filter(Boolean)
    )
    const poolBuckets = new Map()
    for (let i = 0; i < rawPools.length; i += 1) {
      const rp = rawPools[i]
      if (!rp || typeof rp !== 'object') continue
      const side = rp.side === 'suffix' ? 'suffix' : 'prefix'
      const id = String(rp.id || `${side}-pool-${i + 1}`)
      if (poolBuckets.has(id)) continue
      const bucket = {
        id,
        side,
        label: String(rp.label || (side === 'suffix' ? '后缀匹配池' : '前缀匹配池')),
        targetCount: rp.targetCount != null && Number.isFinite(Number(rp.targetCount))
          ? Math.trunc(Number(rp.targetCount))
          : null,
        pinnedCount: 0,
        optionalTargets: []
      }
      poolBuckets.set(id, bucket)
      orderedPools.push(bucket)
    }

    for (const target of rawTargets) {
      const side = target.affixType === 'suffix' ? 'suffix' : 'prefix'
      let bucket = target.poolId ? poolBuckets.get(String(target.poolId)) : null
      if (bucket && bucket.side !== side) bucket = null
      if (target.pinned) {
        // 仅当必选词明确归属某个池（poolId 命中该池）时才计入该池的 pinnedCount，
        // 未指定 poolId 的全局必选词已在 AND 组生效，绝不误扣同侧显式匹配池的 targetCount！
        if (bucket) bucket.pinnedCount += 1
        continue
      }
      if (!bucket) {
        bucket = orderedPools.find((p) => p.side === side) || null
      }
      if (!bucket) continue
      const gid = resolveTargetGroupId(modifiers, target)
      if (gid && pinnedGroupIds.has(gid)) continue
      bucket.optionalTargets.push(target)
    }

    // 满额单选池规范化折叠（与 goalSpec.js 保持 100% 同构）：
    // 若池内唯一 groupId 数 === optionalMinCount 且每组严格仅 1 条候选词（如 3/3、2/2、1/1），
    // 则自动提升进 AND 查询，杜绝常规固定装备误走 COUNT 池并触发复合词去重告警！
    // 严格保护：同 groupId 多选一（optionalTargets.length > optionalMinCount）绝不可误折叠。
    let collapsedAny = true
    while (collapsedAny) {
      collapsedAny = false
      for (const bucket of orderedPools) {
        if (!bucket.optionalTargets.length) continue
        const effectiveTargetCount = bucket.targetCount !== null
          ? bucket.targetCount
          : (bucket.pinnedCount + bucket.optionalTargets.length)
        const optionalMinCount = Math.max(0, effectiveTargetCount - bucket.pinnedCount)
        if (optionalMinCount <= 0) continue

        let fallbackIdx = 0
        const uniqueGroupKeys = new Set(
          bucket.optionalTargets.map((t) => resolveTargetGroupId(modifiers, t) || `__uniq_${bucket.id}_${++fallbackIdx}`)
        )
        if (
          uniqueGroupKeys.size === optionalMinCount
          && bucket.optionalTargets.length === optionalMinCount
        ) {
          for (const promoted of bucket.optionalTargets) {
            effectivePinnedTargets.push(promoted)
            const gid = resolveTargetGroupId(modifiers, promoted)
            if (gid) pinnedGroupIds.add(gid)
          }
          bucket.pinnedCount += bucket.optionalTargets.length
          bucket.optionalTargets = []
          collapsedAny = true
        }
      }
      if (collapsedAny) {
        for (const other of orderedPools) {
          if (!other.optionalTargets.length) continue
          other.optionalTargets = other.optionalTargets.filter((t) => {
            const gid = resolveTargetGroupId(modifiers, t)
            return !gid || !pinnedGroupIds.has(gid)
          })
        }
      }
    }
  }

  const explicitLines = []
  const omittedCraftedLabels = []
  for (const target of effectivePinnedTargets) {
    const resolved = resolveExplicitTargetLine(modifiers, target, isEn)
    if (!resolved) continue
    const isBenchCraftedTarget = Boolean(
      resolved.crafted
      || target.isCraftedOnSource
      || String(target.source || '').toLowerCase() === 'crafted'
    )
    if (ignoreCraftedTargets && isBenchCraftedTarget) {
      omittedCraftedLabels.push(String(target.name || resolved.text || '').trim())
      continue
    }
    for (const line of resolved.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      explicitLines.push(resolved.crafted ? `${line} (crafted)` : line)
    }
  }

  const rawExarchLine = resolveEldritchTargetLine(dataset, 'exarch', request.eldritchTargets?.exarch, { anyTier: ignoreTierMin, isEn })
  const rawEaterLine = resolveEldritchTargetLine(dataset, 'eater', request.eldritchTargets?.eater, { anyTier: ignoreTierMin, isEn })
  const omittedEldritchLabels = []
  const exarchLine = ignoreEldritchTargets ? null : rawExarchLine
  const eaterLine = ignoreEldritchTargets ? null : rawEaterLine
  if (ignoreEldritchTargets && rawExarchLine) {
    omittedEldritchLabels.push(String(request.eldritchTargets?.exarch?.text || rawExarchLine).trim())
  }
  if (ignoreEldritchTargets && rawEaterLine) {
    omittedEldritchLabels.push(String(request.eldritchTargets?.eater?.text || rawEaterLine).trim())
  }

  const headerSections = []
  if (isEn) {
    headerSections.push([
      `Item Class: ${EN_ITEM_CLASS_HEADERS[base.itemClass] || base.itemClass}`,
      'Rarity: Rare',
      'Optimizer Target',
      baseName
    ])
    headerSections.push([`Item Level: ${itemLevel}`])
  } else {
    headerSections.push([
      `物品类别: ${CN_ITEM_CLASS_HEADERS[base.itemClass] || '胸甲'}`,
      '稀 有 度: 稀有',
      '试算目标',
      baseName
    ])
    headerSections.push([`物品等级: ${itemLevel}`])
  }
  const baseItemText = headerSections.map((lines) => lines.join('\n')).join('\n--------\n')
  const sections = headerSections.map((lines) => [...lines])

  const implicitLines = []
  if (exarchLine) {
    implicitLines.push(isEn ? '{ Implicit Modifier — Searing Exarch }' : '{ 基底词缀 — 焚界者 }')
    for (const l of exarchLine.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      implicitLines.push(`${l} (implicit)`)
    }
  }
  if (eaterLine) {
    implicitLines.push(isEn ? '{ Implicit Modifier — Eater of Worlds }' : '{ 基底词缀 — 灭界者 }')
    for (const l of eaterLine.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      implicitLines.push(`${l} (implicit)`)
    }
  }
  if (!exarchLine && !eaterLine && variant.kind === 'synthesized' && Array.isArray(variant.implicits) && variant.implicits.length) {
    for (const line of variant.implicits) {
      if (String(line || '').trim()) implicitLines.push(`${String(line).trim()} (implicit)`)
    }
  }
  if (implicitLines.length) sections.push(implicitLines)
  if (explicitLines.length) sections.push(explicitLines)

  const footer = []
  for (const inf of influences) {
    const line = isEn ? EN_INFLUENCE_FOOTERS[inf] : CN_INFLUENCE_FOOTERS[inf]
    if (line) footer.push(line)
  }
  if (exarchLine) footer.push(isEn ? 'Searing Exarch Item' : '焚界者物品')
  if (eaterLine) footer.push(isEn ? 'Eater of Worlds Item' : '灭界者物品')
  if (variant.kind === 'synthesized') footer.push(isEn ? 'Synthesised Item' : '忆境物品')
  if (footer.length) sections.push(footer)

  // 为每个仍具可选分支（optionalMinCount > 0 且未被满额折叠）的匹配池逐条构造独立解析请求 `statCountGroups`
  const statCountGroups = []
  if (hasPoolPayload) {
    for (const bucket of orderedPools) {
      const effectiveTargetCount = bucket.targetCount !== null
        ? bucket.targetCount
        : (bucket.pinnedCount + bucket.optionalTargets.length)
      const optionalMinCount = Math.max(0, effectiveTargetCount - bucket.pinnedCount)
      if (optionalMinCount <= 0 || !bucket.optionalTargets.length) continue

      const entries = []
      let omittedInBucket = 0
      for (const target of bucket.optionalTargets) {
        const resolved = resolveExplicitTargetLine(modifiers, target, isEn)
        const isBenchCraftedTarget = Boolean(
          resolved?.crafted
          || target.isCraftedOnSource
          || String(target.source || '').toLowerCase() === 'crafted'
        )
        if (ignoreCraftedTargets && isBenchCraftedTarget) {
          omittedCraftedLabels.push(String(target.name || resolved?.text || target.text || '').trim())
          omittedInBucket += 1
          continue
        }
        const text = resolved?.text || String(target.text || '').trim()
        entries.push({
          id: target.id || target.modifierId || target.goalId || '',
          label: target.name || text,
          text,
          crafted: Boolean(resolved?.crafted),
          groupId: resolveTargetGroupId(modifiers, target),
          affixType: bucket.side
        })
      }
      const adjustedMinCount = Math.max(0, Math.min(entries.length, optionalMinCount - omittedInBucket))
      if (entries.length > 0 && adjustedMinCount > 0) {
        statCountGroups.push({
          poolId: bucket.id,
          side: bucket.side,
          label: bucket.label,
          minCount: adjustedMinCount,
          entries
        })
      }
    }
  }

  const specialBaseInfo = !exactBase ? describeSpecialFunctionalBase(base) : null
  const targetBaseMatchKeys = [...new Set([
    base.name,
    base.displayName,
    base.sourceId,
    specialBaseInfo?.baseLabelCn,
    ...(specialBaseInfo?.keys || [])
  ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean))]
  const practicalRelaxation = (ignoreCraftedTargets || ignoreEldritchTargets)
    ? {
        active: omittedCraftedLabels.length > 0 || omittedEldritchLabels.length > 0,
        ignoreCraftedTargets,
        ignoreEldritchTargets,
        omittedCraftedCount: omittedCraftedLabels.length,
        omittedEldritchCount: omittedEldritchLabels.length,
        omittedCraftedLabels,
        omittedEldritchLabels
      }
    : null

  // Finished item quote in valueMode MUST NOT tighten ilvl.min (keep null unless explicitly specified)
  const effectiveFinishedMinIlvl = explicitMinIlvl
  const valueModeQuery = ignoreTierMin
    ? {
        active: true,
        ignoreTierMin: true,
        itemLevel: effectiveFinishedMinIlvl
      }
    : null

  return {
    ok: true,
    kind: 'finished',
    exactBase,
    itemText: sections.map((lines) => lines.join('\n')).join('\n--------\n'),
    baseItemText,
    minItemLevel: effectiveFinishedMinIlvl,
    maxItemLevel: explicitMaxIlvl,
    ignoreStatValueThresholds: ignoreTierMin,
    rarityFilter: request.rarityFilter || 'nonunique',
    stateFilters: request.stateFilters || null,
    statThresholds: request.statThresholds || null,
    targetBaseMatchKeys,
    ...(valueModeQuery ? { valueModeQuery } : {}),
    ...(practicalRelaxation ? { practicalRelaxation } : {}),
    ...(specialBaseInfo ? { specialBaseNotice: specialBaseInfo } : {}),
    ...(statCountGroups.length ? { statCountGroups } : {})
  }
}

export class CraftingMarketQuoteService {
  constructor({
    getDataset = () => null,
    getPriceCheckService = () => null,
    getPriceSnapshot = () => null,
    getLeague = () => '',
    getServer = () => ({ id: 'cn' }),
    minIntervalMs = 1100,
    cacheTtlMs = 5 * 60 * 1000,
    maxCacheEntries = 128,
    now = () => Date.now(),
    waitImpl = defaultWaitWithAbort
  } = {}) {
    this.getDataset = getDataset
    this.getPriceCheckService = getPriceCheckService
    this.getPriceSnapshot = getPriceSnapshot
    this.getLeague = getLeague
    this.getServer = getServer
    this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0)
    this.cacheTtlMs = Math.max(1000, Number(cacheTtlMs) || 5 * 60 * 1000)
    this.maxCacheEntries = Math.max(8, Number(maxCacheEntries) || 128)
    this.now = now
    this.waitImpl = waitImpl
    this.cache = new Map()
    this.inFlight = new Map()
    this.queueTail = Promise.resolve()
    this.lastSearchAt = 0
  }

  clearCache() {
    this.cache.clear()
  }

  _buildCacheKey({ serverId, league, synthesized }) {
    return JSON.stringify({
      serverId,
      league,
      kind: synthesized.kind,
      exactBase: synthesized.exactBase,
      minItemLevel: synthesized.minItemLevel,
      maxItemLevel: synthesized.maxItemLevel ?? null,
      ignoreStatValueThresholds: Boolean(synthesized.ignoreStatValueThresholds),
      rarityFilter: synthesized.rarityFilter,
      stateFilters: synthesized.stateFilters,
      statThresholds: synthesized.statThresholds,
      statCountGroups: synthesized.statCountGroups || null,
      practicalRelaxation: synthesized.practicalRelaxation || null,
      itemText: synthesized.itemText
    })
  }

  _readCache(key) {
    const entry = this.cache.get(key)
    if (!entry) return null
    if (this.now() - entry.cachedAt >= this.cacheTtlMs) {
      this.cache.delete(key)
      return null
    }
    // Refresh LRU order
    this.cache.delete(key)
    this.cache.set(key, entry)
    return {
      ...structuredClone(entry.value),
      fromCache: true
    }
  }

  _writeCache(key, value) {
    if (!value || (value.quoteStatus !== 'ok' && value.quoteStatus !== 'empty')) return
    if (this.cache.has(key)) this.cache.delete(key)
    this.cache.set(key, {
      cachedAt: this.now(),
      value: structuredClone(value)
    })
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey === undefined) break
      this.cache.delete(oldestKey)
    }
  }

  _enqueueThrottled(work, signal) {
    const run = this.queueTail.then(async () => {
      if (signal?.aborted) {
        throw signal.reason || new DOMException('市集询价已取消', 'AbortError')
      }
      if (this.lastSearchAt > 0 && this.minIntervalMs > 0) {
        const elapsed = this.now() - this.lastSearchAt
        const waitMs = this.minIntervalMs - elapsed
        if (waitMs > 0) {
          await this.waitImpl(waitMs, signal)
        }
      }
      this.lastSearchAt = this.now()
      return await work()
    })
    this.queueTail = run.catch(() => {})
    return run
  }

  async quote(request = {}, { signal } = {}) {
    const exactBase = request?.exactBase !== false
    const serverId = this.getServer?.()?.id || 'cn'
    const priceCheck = this.getPriceCheckService?.() || null
    const targetLeague = String(
      request?.league ||
      this.getLeague?.() ||
      priceCheck?.getStatus?.()?.league ||
      ''
    ).trim()

    const snapshotDcRate = Number(this.getPriceSnapshot?.()?.dcRate)
    const fallbackDcRate = Number.isFinite(snapshotDcRate) && snapshotDcRate > 0 ? snapshotDcRate : null

    if (!priceCheck || typeof priceCheck.quoteInstantMarket !== 'function') {
      return {
        ok: false,
        quoteStatus: 'error',
        statusMode: 'instant',
        exactBase,
        league: targetLeague,
        matchedTotal: 0,
        referenceChaos: null,
        referenceDivine: null,
        dcRate: fallbackDcRate,
        sampleCount: 0,
        listings: [],
        tradeUrl: '',
        message: '官方市集查价服务尚未就绪'
      }
    }

    const dataset = this.getDataset?.() || null
    const synthesized = synthesizeMarketQuoteRequest(dataset, request)
    if (!synthesized.ok) {
      return {
        ok: false,
        quoteStatus: 'error',
        statusMode: 'instant',
        exactBase,
        league: targetLeague,
        matchedTotal: 0,
        referenceChaos: null,
        referenceDivine: null,
        dcRate: fallbackDcRate,
        sampleCount: 0,
        listings: [],
        tradeUrl: '',
        message: synthesized.message || '目标参数不完整，无法合成市集查询'
      }
    }

    const cacheKey = this._buildCacheKey({ serverId, league: targetLeague, synthesized })
    if (!request?.force) {
      const hit = this._readCache(cacheKey)
      if (hit) return hit
      if (this.inFlight.has(cacheKey)) {
        return structuredClone(await this.inFlight.get(cacheKey))
      }
    }

    const pending = this._enqueueThrottled(async () => {
      if (!request?.force) {
        const hitAfterWait = this._readCache(cacheKey)
        if (hitAfterWait) return hitAfterWait
      }
      const quoted = await priceCheck.quoteInstantMarket({
        itemText: synthesized.itemText,
        league: targetLeague,
        exactBase: synthesized.exactBase,
        statThresholds: synthesized.statThresholds,
        statCountGroups: synthesized.statCountGroups || null,
        poolBaseItemText: synthesized.baseItemText || null,
        minItemLevel: synthesized.minItemLevel,
        maxItemLevel: synthesized.maxItemLevel ?? null,
        ignoreStatValueThresholds: Boolean(synthesized.ignoreStatValueThresholds),
        rarityFilter: synthesized.rarityFilter,
        stateFilters: synthesized.stateFilters,
        dcRateOverride: fallbackDcRate,
        signal
      })
      // RT-P2-1: Only emit specialBaseNotice when relaxed query actually returned non-target base listings
      // (if all returned listings with known baseType are already the target special base, do NOT false-alarm!)
      let effectiveSpecialBaseNotice = null
      if (synthesized.specialBaseNotice && quoted?.quoteStatus === 'ok') {
        const listings = Array.isArray(quoted.listings) ? quoted.listings : []
        const targetKeys = synthesized.targetBaseMatchKeys || synthesized.specialBaseNotice.keys || []
        const typedChecks = listings
          .map((item) => listingMatchesTargetBase(item, targetKeys))
          .filter((res) => res !== null)
        if (typedChecks.length === 0 || typedChecks.some((matched) => matched === false)) {
          effectiveSpecialBaseNotice = synthesized.specialBaseNotice
        }
      }
      const result = {
        ...quoted,
        ...(synthesized.valueModeQuery ? { valueModeQuery: synthesized.valueModeQuery } : {}),
        ...(synthesized.practicalRelaxation ? { practicalRelaxation: synthesized.practicalRelaxation } : {}),
        ...(effectiveSpecialBaseNotice ? { specialBaseNotice: effectiveSpecialBaseNotice } : {}),
        fromCache: false
      }
      this._writeCache(cacheKey, result)
      return result
    }, signal).catch((error) => ({
      ok: false,
      quoteStatus: 'error',
      statusMode: 'instant',
      exactBase,
      league: targetLeague,
      matchedTotal: 0,
      referenceChaos: null,
      referenceDivine: null,
      dcRate: fallbackDcRate,
      sampleCount: 0,
      listings: [],
      tradeUrl: '',
      ...(error?.name === 'AbortError'
        ? { code: 'ABORTED', cancelled: true }
        : (error?.code ? { code: String(error.code) } : {})),
      message: error?.name === 'AbortError' ? '市集询价已取消' : (error?.message || '市集询价异常')
    })).finally(() => {
      this.inFlight.delete(cacheKey)
    })

    this.inFlight.set(cacheKey, pending)
    return structuredClone(await pending)
  }
}
