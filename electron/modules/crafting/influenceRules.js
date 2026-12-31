import { rolledAffix } from './actionProviders.js'
import { effectiveLockedCount, eligibleModifierTiers, resolveProtectedAffixSet } from './craftState.js'
import { findBaseById, findModifierById } from './datasetIndex.js'
import { modifierMatchesBase } from './variantRules.js'

export const INFLUENCE_LABELS = Object.freeze({
  shaper: '塑界者', elder: '裂界者', crusader: '圣战者', redeemer: '救赎者', hunter: '狩猎者', warlord: '督军'
})

export const CONQUEROR_INFLUENCES = Object.freeze(['crusader', 'redeemer', 'hunter', 'warlord'])

const EXALTED_NAMES = Object.freeze({
  crusader: '圣战者的崇高石', redeemer: '救赎者的崇高石', hunter: '狩猎者的崇高石', warlord: '督军的崇高石'
})

export const INFLUENCE_CURRENCY_DEFINITIONS = Object.freeze([
  ...CONQUEROR_INFLUENCES.map((influence) => ({
    id: `influence:${influence}-exalted`, name: EXALTED_NAMES[influence], kind: 'exalted', influence,
    description: `为未受势力影响的稀有装备添加${INFLUENCE_LABELS[influence]}势力及一条${INFLUENCE_LABELS[influence]}词缀。`,
    requirements: '未腐化、未分裂、非破裂/综合/异界底材的无势力稀有装备，且有词缀位与合法候选',
    consequences: `保留现有词缀，装备变为${INFLUENCE_LABELS[influence]}势力并随机增加一条对应势力词缀。`,
    destructive: false,
    cost: [{ resourceId: `currency:${influence}-exalted`, resourceName: EXALTED_NAMES[influence], amount: 1 }]
  })),
  {
    id: 'influence:orb-of-dominance', name: '统御宝珠', kind: 'dominance',
    description: '随机移除一条未受保护的势力词缀，并将另一条势力词缀升一阶；最高普通阶可升为尊崇词缀。',
    requirements: '魔法或稀有头盔、胸甲、手套、鞋子，且至少有一条可移除势力词缀和另一条可升阶势力词缀（锁定侧势力词缀不会被移除，但仍可被升阶）',
    consequences: '一条未受保护的势力词缀被永久移除；另一条势力词缀升阶并重骰数值。尊崇 T1 再次被选中时仅重骰数值。',
    destructive: true,
    cost: [{ resourceId: 'currency:orb-of-dominance', resourceName: '统御宝珠', amount: 1 }]
  },
  {
    id: 'influence:awakeners-orb', name: '觉醒者之石', kind: 'awakener',
    description: '销毁一件单势力供体，把供体与受体各一条随机势力词缀合并到受体底材。',
    requirements: '同装备类型、各恰有一种且势力不同的未腐化装备；双方各至少一条所属势力词缀',
    consequences: '供体被销毁；受体保留底材和物品等级，变为双势力稀有装备，继承词缀数值及其他词缀全部重骰。',
    destructive: true,
    cost: [{ resourceId: 'currency:awakeners-orb', resourceName: '觉醒者之石', amount: 1 }]
  }
])

export const DOMINANCE_ITEM_CLASSES = Object.freeze(['Helmet', 'BodyArmour', 'Gloves', 'Boots'])

export function itemInfluences(session) {
  return [...new Set([...(session?.state?.influences ?? []), ...(session?.variant?.influences ?? [])])]
}

export function influenceAffixes(dataset, session, influence = null) {
  return [...session.state.prefixes, ...session.state.suffixes].flatMap((affix) => {
    const modifier = findModifierById(dataset, affix.modifierId)
    const matches = modifier?.influences?.filter((entry) => !influence || entry === influence) ?? []
    return matches.length ? [{ affix, modifier, influence: matches[0] }] : []
  })
}

function filteredByRollMeta(entries, state) {
  return entries.filter(({ modifier }) => {
    if (state.meta?.cannotRollAttack && (modifier.tags.includes('attack') || modifier.tags.includes('攻击'))) return false
    if (state.meta?.cannotRollCaster && (modifier.tags.includes('caster') || modifier.tags.includes('法术'))) return false
    return true
  })
}

export function influenceExaltedCandidates(dataset, session, influence) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) return []
  const variant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
  const entries = eligibleModifierTiers(dataset, base, session.itemLevel, variant, session.state, { sources: ['natural'] })
    .filter(({ modifier }) => modifier.influences?.includes(influence))
  return filteredByRollMeta(entries, session.state)
}

export function influenceExaltedUnavailableReason(dataset, session, influence) {
  if (!INFLUENCE_LABELS[influence]) return '未知势力'
  if (!CONQUEROR_INFLUENCES.includes(influence)) return '塑界者与裂界者没有对应的势力崇高石，仅四种征服者拥有势力崇高石'
  if (session.state.corrupted) return '已腐化物品不能使用势力崇高石'
  if (session.state.split) return '已分裂物品不能添加势力'
  if (session.state.rarity !== 'rare') return '势力崇高石只能用于稀有物品'
  if (itemInfluences(session).length || session.variant.kind === 'influenced') return '已有势力的物品不能再次使用势力崇高石'
  const hasFracturedAffix = [...(session.state.prefixes ?? []), ...(session.state.suffixes ?? [])].some((entry) => entry.fractured)
  if (session.variant.kind === 'fractured' || hasFracturedAffix) return '破裂物品不能添加势力'
  if (session.variant.kind === 'synthesized') return '综合物品不能添加势力'
  if (session.variant.kind === 'eldritch' || session.state.eldritchImplicits?.exarch || session.state.eldritchImplicits?.eater) return '带异界固定词缀的物品不能添加势力'
  const base = findBaseById(dataset, session.baseId)
  if (!base) return '所选底材不存在'
  const hasPrefix = session.state.prefixes.length < base.maxAffixes.prefix
  const hasSuffix = session.state.suffixes.length < base.maxAffixes.suffix
  if (!hasPrefix && !hasSuffix) return '该稀有物品没有可添加的词缀位'
  const candidates = influenceExaltedCandidates(dataset, session, influence).filter(({ modifier }) => modifier.affixType === 'prefix' ? hasPrefix : hasSuffix)
  if (!candidates.length) return `当前底材、物品等级和元属性下没有可生成的${INFLUENCE_LABELS[influence]}词缀`
  return ''
}

const DOMINANCE_DOMAIN_EQUIV = Object.freeze([
  ['点燃', '燃烧', 'ignite', 'burning'],
  ['中毒', '腐化', 'poison', 'caustic', 'desecrated'],
  ['冰缓', 'chill'],
  ['感电', 'shock'],
  ['流血', 'bleed'],
  ['冰霜', 'cold'],
  ['火焰', 'fire'],
  ['闪电', 'lightning'],
  ['混沌', 'chaos'],
  ['物理', 'physical'],
  ['提速尾流', 'tailwind'],
  ['冰缓汇流', 'chilling conflux'],
  ['火焰汇流', 'igniting conflux'],
  ['感电汇流', 'shocking conflux'],
  ['魔力再生速度', 'mana regeneration rate'],
  ['每秒再生', 'regenerate # mana per second'],
  ['攻击与施法速度', 'attack and cast speed']
])

function normalizeModTextForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)/g, '#')
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
}

function dominancePairSimilarity(textA, textB) {
  const normA = normalizeModTextForMatch(textA)
  const normB = normalizeModTextForMatch(textB)
  if (!normA || !normB) return 0
  let score = 0
  const linesA = String(textA || '').split(/\r?\n/).map(normalizeModTextForMatch).filter(Boolean)
  const linesB = String(textB || '').split(/\r?\n/).map(normalizeModTextForMatch).filter(Boolean)
  const setB = new Set(linesB)
  for (const line of linesA) {
    if (setB.has(line)) score += 100
  }
  for (const group of DOMINANCE_DOMAIN_EQUIV) {
    const inA = group.some((tok) => normA.includes(tok))
    const inB = group.some((tok) => normB.includes(tok))
    if (inA && inB) score += 45
  }
  const bigrams = (s) => {
    const clean = s.replace(/[\s#%+().,:/—–-]/g, '')
    const out = new Set()
    for (let i = 0; i + 1 < clean.length; i += 1) out.add(clean.slice(i, i + 2))
    return out
  }
  const bgA = bigrams(normA)
  const bgB = bigrams(normB)
  if (bgA.size && bgB.size) {
    let inter = 0
    for (const bg of bgA) if (bgB.has(bg)) inter += 1
    score += 30 * (inter / (bgA.size + bgB.size - inter))
  }
  return score
}

function isStandaloneElevatedModifier(modifier) {
  return Boolean(
    modifier?.tiers?.length === 1
    && modifier.tiers[0].tier === 1
    && Number(modifier.tiers[0].weight) === 0
  )
}

function topRollableTier(modifier) {
  const rollable = (modifier?.tiers ?? [])
    .filter((t) => Number(t.weight) > 0)
    .sort((a, b) => a.tier - b.tier)
  return rollable[0] || null
}

/**
 * 解析尊崇 T0 词缀在统御宝珠升阶前的「前置最高普通阶词缀」。
 * 支持：
 * 1) 常规同 modifier 多阶词缀（直接取 tier === 2）；
 * 2) 数据集中拆分为独立单阶 modifier 的尊崇词缀（如尊崇提速尾流、尊崇免疫异常等），
 *    在同 groupId / 同前后缀 / 同势力 / 匹配底材中定位对应的前置普通词缀（其最高可骰阶 T1）。
 */
export function resolveDominancePreElevation(dataset, base, variant, targetModifier) {
  if (!targetModifier?.tiers?.length) return null
  if (base && !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) return null
  const tier2 = targetModifier.tiers.find((t) => t.tier === 2 && Number(t.weight) > 0)
    || targetModifier.tiers.find((t) => t.tier === 2)
  if (tier2) {
    return { modifier: targetModifier, tier: tier2, isStandaloneSplit: false }
  }
  if (!isStandaloneElevatedModifier(targetModifier) || !dataset?.modifiers?.length) return null
  const targetInfs = targetModifier.influences ?? []
  const effVariant = variant || { kind: 'influenced', influences: targetInfs.slice(0, 2), fracturedTierId: null, implicits: [] }
  const candidates = dataset.modifiers.filter((cand) => {
    if (!cand || cand.id === targetModifier.id) return false
    if (cand.groupId !== targetModifier.groupId) return false
    if (cand.affixType !== targetModifier.affixType) return false
    if (!cand.influences?.some((inf) => targetInfs.includes(inf))) return false
    if (base && !modifierMatchesBase(cand, base, effVariant)) return false
    if (!cand.tiers?.some((t) => Number(t.weight) > 0)) return false
    // 排除自身已内嵌 T1(weight=0) 尊崇阶的同组词缀
    if (cand.tiers.some((t) => t.tier === 1 && Number(t.weight) === 0)) return false
    return true
  })
  if (!candidates.length) return null
  let best = candidates[0]
  if (candidates.length > 1) {
    const targetText = targetModifier.tiers[0]?.text || targetModifier.name || ''
    let bestScore = -1
    for (const cand of candidates) {
      const topT = topRollableTier(cand)
      const sc = dominancePairSimilarity(targetText, topT?.text || cand.name || '')
      if (sc > bestScore) {
        bestScore = sc
        best = cand
      }
    }
  }
  const bestTier = topRollableTier(best)
  if (!bestTier) return null
  return { modifier: best, tier: bestTier, isStandaloneSplit: true }
}

/**
 * 解析一条防具势力词缀被统御宝珠选中升阶后的目标 (modifier, tier)。
 * 按 PoE 1 规则：防具（头/胸/手/鞋）上所有非破裂势力词缀均可被统御宝珠选中升阶（保证 2 条未锁势力词严格 50/50）：
 * - 已是尊崇 T0（tier=1, weight=0）→ 原阶重骰数值；
 * - 同 modifier 存在 tier-1 → 升至 tier-1；
 * - 数据集单阶/顶阶拆分词缀（如普通提速尾流、不受感电地面影响等）→ 查找对应独立尊崇 modifier 升级；
 *   若数据快照未拆出独立尊崇项，仍允许作为合法可升阶项（原阶重骰），避免误判为不可升级导致 MC 胜率虚高。
 */
export function resolveDominanceUpgradeTarget(dataset, base, variant, curModifier, curTier) {
  if (!curModifier || !curTier) return null
  if (base && !DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) return null
  if (curTier.tier === 1 && Number(curTier.weight) === 0) {
    return { modifier: curModifier, tier: curTier, rerollOnly: true }
  }
  const sameModNext = curModifier.tiers?.find((entry) => entry.tier === curTier.tier - 1)
  if (sameModNext) {
    return { modifier: curModifier, tier: sameModNext, rerollOnly: false }
  }
  // 顶阶可骰势力词缀（如单阶词缀 T1 w>0）尝试匹配同组独立尊崇 modifier
  if (curTier.tier === 1 && dataset?.modifiers?.length) {
    const curInfs = curModifier.influences ?? []
    const effVariant = variant || { kind: 'influenced', influences: curInfs.slice(0, 2), fracturedTierId: null, implicits: [] }
    const elevCands = dataset.modifiers.filter((cand) => {
      if (!cand || cand.id === curModifier.id) return false
      if (!isStandaloneElevatedModifier(cand)) return false
      if (cand.groupId !== curModifier.groupId) return false
      if (cand.affixType !== curModifier.affixType) return false
      if (!cand.influences?.some((inf) => curInfs.includes(inf))) return false
      if (base && !modifierMatchesBase(cand, base, effVariant)) return false
      return true
    })
    if (elevCands.length) {
      let best = elevCands[0]
      if (elevCands.length > 1) {
        const curText = curTier.text || curModifier.name || ''
        let bestScore = -1
        for (const cand of elevCands) {
          const sc = dominancePairSimilarity(curText, cand.tiers[0]?.text || cand.name || '')
          if (sc > bestScore) {
            bestScore = sc
            best = cand
          }
        }
      }
      return { modifier: best, tier: best.tiers[0], rerollOnly: false }
    }
  }
  // 防具上任何常规势力词缀均允许被统御宝珠选中（未录入独立尊崇形态时按重骰兜底，保持 50/50 规则）
  return { modifier: curModifier, tier: curTier, rerollOnly: true }
}

function dominanceUpgrade(dataset, affix, modifier, base = null, variant = null) {
  const current = modifier.tiers.find((tier) => tier.id === affix.tierId)
  if (!current) return null
  return resolveDominanceUpgradeTarget(dataset, base, variant, modifier, current)
}

export function dominanceRemovableCandidates(dataset, session, rng = null) {
  if (rng) {
    const protectedSet = resolveProtectedAffixSet(session.state, rng)
    return influenceAffixes(dataset, session).filter(({ affix }) => !protectedSet.has(affix))
  }
  return influenceAffixes(dataset, session).filter(({ affix }) => {
    if (affix.fractured) return false
    const key = affix.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    const sideCount = (session.state[key] ?? []).length
    return sideCount > effectiveLockedCount(session.state, affix.affixType)
  })
}

export function dominanceUpgradableCandidates(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  return influenceAffixes(dataset, session).flatMap(({ affix, modifier, influence }) => {
    if (affix.fractured) return []
    const upgrade = dominanceUpgrade(dataset, affix, modifier, base, session.variant)
    return upgrade ? [{ affix, modifier, influence, upgrade }] : []
  })
}

export function dominancePairs(dataset, session, rng = null) {
  const removables = dominanceRemovableCandidates(dataset, session, rng)
  const upgradables = dominanceUpgradableCandidates(dataset, session)
  const pairs = []
  for (const removal of removables) {
    for (const upgrade of upgradables) {
      if (removal.affix !== upgrade.affix) pairs.push({ removal, upgrade })
    }
  }
  return pairs
}

export function dominanceCandidates(dataset, session, rng = null) {
  return dominancePairs(dataset, session, rng)
}

export function dominanceUnavailableReason(dataset, session) {
  const base = findBaseById(dataset, session.baseId)
  if (!base) return '所选底材不存在'
  if (session.state.corrupted) return '已腐化物品不能使用统御宝珠'
  if (!DOMINANCE_ITEM_CLASSES.includes(base.itemClass)) return '统御宝珠只能用于头盔、胸甲、手套或鞋子'
  if (!['magic', 'rare'].includes(session.state.rarity)) return '统御宝珠只能用于魔法或稀有物品'
  if (!dominanceRemovableCandidates(dataset, session).length) return '没有未受前后缀锁或破裂保护的可移除势力词缀'
  if (!dominanceUpgradableCandidates(dataset, session).length) return '没有可升阶或可重骰尊崇阶的势力词缀'
  if (!dominancePairs(dataset, session).length) return '至少需要一条可移除势力词缀和另一条不同的可升阶势力词缀'
  return ''
}

export function donorTierCandidates(dataset, receiverSession, { baseId, itemLevel = 100, influence } = {}) {
  const receiverBase = findBaseById(dataset, receiverSession.baseId)
  const base = findBaseById(dataset, baseId)
  if (!receiverBase || !base || receiverBase.itemClass !== base.itemClass || !INFLUENCE_LABELS[influence]) return []
  const level = Math.max(base.requiredLevel, Math.min(100, Math.trunc(Number(itemLevel) || 1)))
  const variant = { kind: 'influenced', influences: [influence], fracturedTierId: null, implicits: [] }
  return dataset.modifiers.flatMap((modifier) => {
    if (!modifier.influences?.includes(influence) || !modifierMatchesBase(modifier, base, variant)) return []
    return modifier.tiers.filter((tier) => tier.requiredLevel <= level && (tier.weight > 0 || (tier.tier === 1 && tier.weight === 0))).map((tier) => ({
      modifier, tier, modifierId: modifier.id, tierId: tier.id, affixType: modifier.affixType,
      name: modifier.name, tierName: tier.name, text: tier.text, displayTags: tier.displayTags, weight: tier.weight
    }))
  })
}

export function awakenersOrbUnavailableReason(dataset, receiver, donor) {
  if (!donor) return '请先配置觉醒者之石供体'
  const receiverBase = findBaseById(dataset, receiver.baseId)
  const donorBase = findBaseById(dataset, donor.baseId)
  if (!receiverBase || !donorBase) return '供体或受体底材不存在'
  if (receiverBase.itemClass !== donorBase.itemClass) return '供体与受体必须属于相同装备类型'
  if (receiver.state.corrupted || donor.state.corrupted) return '已腐化装备不能使用觉醒者之石'
  if (receiver.state.split || donor.state.split) return '已分裂装备不能使用觉醒者之石'
  const receiverHasFractured = [...(receiver.state.prefixes ?? []), ...(receiver.state.suffixes ?? [])].some((entry) => entry.fractured)
  const donorHasFractured = [...(donor.state.prefixes ?? []), ...(donor.state.suffixes ?? [])].some((entry) => entry.fractured)
  if (
    ['fractured', 'synthesized', 'eldritch'].includes(receiver.variant.kind)
    || ['fractured', 'synthesized', 'eldritch'].includes(donor.variant.kind)
    || receiverHasFractured
    || donorHasFractured
  ) return '破裂、综合或异界底材不能用于觉醒者之石'
  const receiverInfluences = itemInfluences(receiver)
  const donorInfluences = itemInfluences(donor)
  if (receiverInfluences.length !== 1 || donorInfluences.length !== 1) return '供体与受体必须各自恰好具有一种势力'
  if (receiverInfluences[0] === donorInfluences[0]) return '供体与受体的势力必须不同'
  if (!influenceAffixes(dataset, receiver, receiverInfluences[0]).length) return '受体没有可继承的所属势力词缀'
  if (!influenceAffixes(dataset, donor, donorInfluences[0]).length) return '供体没有可继承的所属势力词缀'
  return ''
}

export function createDonorAffix(modifier, tier, rng) {
  return rolledAffix(modifier, tier, rng, { source: modifier.influences?.[0] ?? 'natural' })
}
