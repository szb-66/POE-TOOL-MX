import { findBaseById, findModifierById, getDatasetIndex } from './datasetIndex.js'
import { rebuildMetaState } from './craftState.js'
import { craftedOptionMatchesBase, modifierMatchesBase } from './variantRules.js'

export const RECOMBINATOR_MODEL_VERSION = 'poe1-3.30.0-community'
export const RECOMBINATOR_MODEL_LABEL = '3.30 社区实测模型'
export const RECOMBINATOR_EXCLUSIVE_MODEL_NOTE = '3.26~3.30 重铸台实机规则：掷槽位数之前每侧（前缀/后缀）最多仅允许 1 条独占词入池，且整装全局最多保留 1 条独占词（3.25 多大师叠加多独占膨胀词池已废除）；普通工艺（属性/抗性/低阶生命/1~2局部锁词等）在 3.30 均非独占，仅辛迪加/琼大师工艺与全量元工艺等明确独占词归入独占池。官方未公开服务端精确代码，期望成本仅供参考。'

export const RECOMBINATOR_RESOURCE_IDS = Object.freeze({
  gold: 'resource:recombinator:gold',
  dust: 'resource:recombinator:dust'
})

export const RECOMBINATOR_RESOURCE_NAMES = Object.freeze({
  gold: '君锋镇金币',
  dust: '奇术之尘'
})

/**
 * PoE 1 3.26~3.30.0 跨词缀来源重铸台专属/独占池分类表。
 * 数据来源：poewiki.net/wiki/Recombinator (3.26~3.30 实机规则)：
 * - 3.26.0 起每侧（前缀/后缀）在掷槽位数之前最多仅允许 1 条独占词缀进入词池，整装全局最多保留 1 条独占词；
 * - 3.30.0 已知非独占工艺（全部属性、全部抗性、无法增助战吼、最低阶生命 +15~25、1/2 局部锁词）以及未证实独占的普通工艺均不归入独占垫词池。
 */
export const EXCLUSIVE_POOL_CATEGORIES = Object.freeze({
  'crafted-meta': Object.freeze({
    id: 'crafted-meta',
    kind: 'crafted',
    label: '全量元工艺独占（多大师/全量锁词/无法骰出）',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '3.26~3.30 规则：多大师、全量前缀/后缀不能改变、无法骰出攻击/法术属于独占池（1/2 局部锁词在 3.30 非独占）；因 3.26 起每侧最多 1 条独占入池，多大师叠加垫词已废除'
  }),
  'crafted-veiled': Object.freeze({
    id: 'crafted-veiled',
    kind: 'crafted',
    label: '辛迪加解锁工艺独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: true,
    sourceNote: '琼大师/辛迪加解锁工艺词缀（JunMaster / Veiled），在 3.30 实机属于独占池，每侧最多 1 条入池'
  }),
  'crafted-bench': Object.freeze({
    id: 'crafted-bench',
    kind: 'crafted',
    label: '普通工艺台词缀（3.30 非独占/未证实）',
    poolScope: 'non-exclusive',
    usableForPadding: false,
    isExclusive: false,
    sourceNote: '3.30 实机普通工艺（属性/抗性/低阶生命/无法增助战吼等）均非独占且官方未公开完整清单，严禁作为独占垫词'
  }),
  essence: Object.freeze({
    id: 'essence',
    kind: 'essence',
    label: '精华专属独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '非自然词池的精华专属词缀归入独占池'
  }),
  delve: Object.freeze({
    id: 'delve',
    kind: 'delve',
    label: '地心化石独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '地下/化石专属词缀（underground）归入独占池'
  }),
  incursion: Object.freeze({
    id: 'incursion',
    kind: 'incursion',
    label: '穿越神庙独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '阿兹瓦特神庙专属词缀归入独占池'
  }),
  veiled: Object.freeze({
    id: 'veiled',
    kind: 'veiled',
    label: '隐匿/解密独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '辛迪加隐匿及解密词缀归入独占池'
  }),
  'veiled-pending': Object.freeze({
    id: 'veiled-pending',
    kind: 'veiled-pending',
    label: '未揭露加密独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '未揭露加密前/后缀归入独占池'
  }),
  beast: Object.freeze({
    id: 'beast',
    kind: 'beast',
    label: '野兽之势独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '猫/鸟/蟹/蛛之势属于独占池'
  }),
  elevated: Object.freeze({
    id: 'elevated',
    kind: 'elevated',
    label: '尊崇势力独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '统御宝珠升阶的尊崇 T0 势力词缀归入独占池'
  }),
  'drop-only': Object.freeze({
    id: 'drop-only',
    kind: 'drop-only',
    label: '掉落专属独占',
    poolScope: 'per-side-1-global-1',
    usableForPadding: false,
    sourceNote: '非自然权重 0 掉落专属词缀（如裂隙/特殊机制限定词）归入独占池'
  })
})

/**
 * PoE 1 3.30.0 不可预测（随机）重铸台单侧词池抽槽概率表（3.30 社区实测模型）。
 * key = 单侧输入词池总数（>=6 按 6 查表）
 * value = [[产出槽位数, 概率], ...]
 */
export const UNPREDICTABLE_COUNT_TABLE = Object.freeze({
  0: Object.freeze([[0, 1.0]]),
  1: Object.freeze([[1, 0.59], [0, 0.41]]),
  2: Object.freeze([[2, 0.042], [1, 0.814], [0, 0.144]]),
  3: Object.freeze([[3, 0.06], [2, 0.427], [1, 0.513], [0, 0.0]]),
  4: Object.freeze([[3, 0.30], [2, 0.60], [1, 0.10]]),
  5: Object.freeze([[3, 0.57], [2, 0.43]]),
  6: Object.freeze([[3, 0.70], [2, 0.30]])
})

const EXCLUSIVE_SOURCES = new Set([
  'essence',
  'delve',
  'incursion',
  'veiled',
  'veiled-pending',
  'crafted',
  'beast',
  'drop-only'
])

const EXCLUSIVE_REASON_LABELS = Object.freeze({
  essence: '精华独占',
  delve: '地心独占',
  incursion: '穿越神庙独占',
  veiled: '隐匿/解密独占',
  'veiled-pending': '未揭露加密独占',
  crafted: '工艺台独占（3.30.0e）',
  'crafted-meta': '元工艺独占（3.30.0e）',
  'crafted-veiled': '辛迪加工艺独占（3.30.0e）',
  'crafted-bench': '工艺台独占（3.30.0e）',
  beast: '野兽之势独占',
  elevated: '尊崇势力独占',
  'drop-only': '掉落专属独占'
})

const ASPECT_PATTERNS = [
  /aspect\s+of\s+the/i,
  /之势/u,
  /赐予等级\s*\d+\s*的.*之势/u,
  /grants\s+level\s+\d+\s+aspect/i
]

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value))
}

export function getUnpredictableCountDistribution(poolSize, maxSlots = 3) {
  const n = Math.max(0, Math.trunc(Number(poolSize) || 0))
  const cap = Math.max(0, Math.trunc(Number(maxSlots) || 3))
  const raw = UNPREDICTABLE_COUNT_TABLE[Math.min(6, n)] || UNPREDICTABLE_COUNT_TABLE[0]
  const acc = new Map()
  for (const [cnt, prob] of raw) {
    if (!(prob > 0)) continue
    const clamped = Math.min(cap, cnt)
    acc.set(clamped, (acc.get(clamped) || 0) + prob)
  }
  return [...acc.entries()].sort((a, b) => b[0] - a[0])
}

export function resolveAffixModifierAndTier(affix, dataset) {
  if (!affix || typeof affix !== 'object') return { modifier: null, tier: null }
  if (affix._modifier && affix._tier) {
    return { modifier: affix._modifier, tier: affix._tier }
  }
  if (!dataset) return { modifier: affix._modifier || null, tier: affix._tier || null }
  const { modifiersById, tiersById, craftedOptionsById } = getDatasetIndex(dataset)
  if (affix.tierId && tiersById.has(affix.tierId)) {
    const loc = tiersById.get(affix.tierId)
    return { modifier: loc.modifier, tier: loc.tier }
  }
  if (affix.optionId && craftedOptionsById.has(affix.optionId)) {
    const loc = craftedOptionsById.get(affix.optionId)
    return { modifier: loc.modifier, tier: loc.option }
  }
  if (affix.tierId && craftedOptionsById.has(affix.tierId)) {
    const loc = craftedOptionsById.get(affix.tierId)
    return { modifier: loc.modifier, tier: loc.option }
  }
  const modifier = affix.modifierId ? (modifiersById.get(affix.modifierId) || findModifierById(dataset, affix.modifierId)) : null
  const tier = modifier?.tiers?.find((t) => t.id === affix.tierId)
    ?? modifier?.craftedOptions?.find((o) => o.id === affix.tierId || o.optionId === affix.optionId)
    ?? null
  return { modifier, tier }
}

function buildExclusiveResult(poolCategory, sourceType = '') {
  const meta = EXCLUSIVE_POOL_CATEGORIES[poolCategory] || null
  const isExcl = Boolean(poolCategory) && meta?.isExclusive !== false
  const kind = meta?.kind || poolCategory || ''
  return {
    isExclusive: isExcl,
    poolCategory: poolCategory || '',
    poolLabel: meta?.label || '',
    kind,
    reason: isExcl ? (EXCLUSIVE_REASON_LABELS[poolCategory] || EXCLUSIVE_REASON_LABELS[kind] || '独占词缀') : '',
    usableForPadding: isExcl && Boolean(meta?.usableForPadding),
    sourceType: sourceType || kind || ''
  }
}

const PARTIAL_META_LOCK_RE = /lock-[12]-(prefix|prefixes|suffix|suffixes)|[12]\s*个(前缀|后缀)不能改变|[12]\s*(prefix|suffix)\s*modifier(s)?\s*cannot\s*be\s*changed/i

function isPartialMetaLockAffix(affix, tier) {
  const fields = [
    affix?.goalId,
    affix?.modifierId,
    affix?.tierId,
    affix?.optionId,
    affix?.name,
    affix?.text,
    affix?.rolledText,
    tier?.text,
    tier?.hover,
    affix?.hover
  ]
  return fields.some((v) => v && PARTIAL_META_LOCK_RE.test(String(v)))
}

function classifyCraftedExclusiveCategory(affix, tier) {
  if (isPartialMetaLockAffix(affix, tier)) return 'crafted-bench'
  if (affix?.metaCraft) return 'crafted-meta'
  const hover = String(tier?.hover || affix?.hover || '')
  if (/MultipleCraftedMods|CannotRoll|CannotBeChanged/i.test(hover)) return 'crafted-meta'
  if (/JunMaster|Veiled/i.test(hover)) return 'crafted-veiled'
  // 3.30 实机普通工艺台词缀（含属性/抗性/低阶生命/战吼无法增助等）不归入独占垫词池
  return 'crafted-bench'
}

/**
 * 跨词缀来源的 3.30 重铸台专属/独占词缀分类器。
 * 区分全量元工艺、辛迪加解锁工艺、非独占普通工艺、精华专属、地心化石、穿越神庙、隐匿、野兽之势、尊崇势力与掉落专属。
 */
export function classifyExclusiveModifier(affix, dataset = null) {
  if (!affix || typeof affix !== 'object') {
    return buildExclusiveResult('', '')
  }
  const { modifier, tier } = resolveAffixModifierAndTier(affix, dataset)
  if (affix.metaCraft) {
    return buildExclusiveResult(isPartialMetaLockAffix(affix, tier) ? 'crafted-bench' : 'crafted-meta', 'crafted')
  }
  if (affix.veiled) {
    return buildExclusiveResult('veiled', 'veiled')
  }

  const rawSource = String(affix.source || '').toLowerCase()
  if (rawSource === 'crafted') {
    return buildExclusiveResult(classifyCraftedExclusiveCategory(affix, tier), 'crafted')
  }
  if (EXCLUSIVE_SOURCES.has(rawSource)) {
    return buildExclusiveResult(rawSource, rawSource)
  }

  const checkStrings = [affix.groupId, affix.modifierId, affix.name, affix.text, affix.rolledText]
  if (checkStrings.some((s) => s && ASPECT_PATTERNS.some((re) => re.test(String(s))))) {
    return buildExclusiveResult('beast', 'beast')
  }

  const modSource = String(modifier?.source || '').toLowerCase()
  if (modSource === 'crafted') {
    return buildExclusiveResult(classifyCraftedExclusiveCategory(affix, tier), 'crafted')
  }
  if (EXCLUSIVE_SOURCES.has(modSource)) {
    return buildExclusiveResult(modSource, modSource)
  }

  // 尊崇势力词缀（Elevated）：自然池中 weight === 0 且带势力，或 hover 含 Maven / Elevated
  const hasInfluence = Boolean(modifier?.influences?.length)
  const tierWeight = tier ? Number(tier.weight) : Number(affix.weight)
  const hover = String(tier?.hover || affix.hover || '')
  const tierName = String(affix.tierName || tier?.name || '')
  if (
    (hasInfluence && tier && tierWeight === 0)
    || /maven|elevated/i.test(hover)
    || /尊崇|T0\b/i.test(tierName)
  ) {
    return buildExclusiveResult('elevated', 'elevated')
  }

  // 非势力非自然权重 0 掉落专属词缀（如裂隙/特殊机制限定词）
  if (
    !hasInfluence
    && modSource === 'natural'
    && tier
    && Number.isFinite(tierWeight)
    && tierWeight === 0
    && /breach|drop|grasping|bestiary|synthesis/i.test(hover)
  ) {
    return buildExclusiveResult('drop-only', 'drop-only')
  }

  return buildExclusiveResult('', rawSource || modSource || 'natural')
}

/**
 * 判定词缀是否为 PoE 1 3.30.0 重铸台独占词缀（整装最多保留 1 条）。
 */
export function getExclusiveInfo(affix, dataset = null) {
  return classifyExclusiveModifier(affix, dataset)
}

export function isExclusiveAffix(affix, dataset = null) {
  return getExclusiveInfo(affix, dataset).isExclusive
}

/**
 * 构建带稳定标识的候选词缀条目，便于前端选择、预览与精确概率归并。
 */
export function buildAffixKey(sideTag, affixType, index, affix) {
  const tid = affix?.tierId || affix?.optionId || affix?.modifierId || affix?.groupId || 'mod'
  return `${sideTag}:${affixType}:${index}:${tid}`
}

function resolveItemBase(dataset, item) {
  if (!item) return null
  if (item.base && Array.isArray(item.base.tags) && item.base.maxAffixes) return item.base
  const baseId = item.baseId || item.base?.id
  if (baseId && dataset) {
    const found = findBaseById(dataset, baseId)
    if (found) return found
  }
  return item.base || null
}

function resolveItemVariant(item) {
  const variant = item?.variant || {}
  const influences = [...new Set([
    ...(Array.isArray(variant.influences) ? variant.influences : []),
    ...(Array.isArray(item?.state?.influences) ? item.state.influences : [])
  ].filter(Boolean))]
  const kind = variant.kind
    || (influences.length ? 'influenced'
      : ([...(item?.state?.prefixes ?? []), ...(item?.state?.suffixes ?? [])].some((a) => a.fractured) ? 'fractured' : 'normal'))
  return {
    kind,
    influences: kind === 'influenced' ? influences : [],
    fracturedTierId: variant.fracturedTierId || null,
    implicits: Array.isArray(variant.implicits) ? [...variant.implicits] : []
  }
}

/**
 * 判定单条词缀是否兼容被选中的成品底材（NNN 过滤与破裂绑定约束）。
 */
export function checkAffixCompatibilityWithBase(affix, {
  originSide,
  chosenSide,
  chosenBase,
  chosenVariant,
  chosenItemLevel,
  originBase,
  dataset
}) {
  if (!affix || !chosenBase) {
    return { compatible: false, reason: '缺少词缀或底材信息', nnn: true }
  }

  // 1. 破裂词缀强绑定所属底材，无法迁移到另一件底材
  if (affix.fractured && originSide && chosenSide && originSide !== chosenSide) {
    return { compatible: false, reason: '破裂词缀绑定原底材，选中另一底材时无法保留', nnn: false, fracturedBound: true }
  }

  // 未映射词缀：同底材默认允许，跨底材按同 itemClass 保守允许
  if (affix.unmapped || affix.source === 'unmapped') {
    return { compatible: true, reason: '', nnn: false }
  }

  const { modifier, tier } = resolveAffixModifierAndTier(affix, dataset)
  if (!modifier) {
    // 工艺台元工艺、野兽之势等无 modifierFamilies 条目的特殊词缀
    if (affix.metaCraft || affix.source === 'beast') {
      return { compatible: true, reason: '', nnn: false }
    }
    return { compatible: true, reason: '', nnn: false }
  }

  // 2. 势力约束（异势力词缀在无对应势力的底材上为 NNN，直接剔除）
  if (Array.isArray(modifier.influences) && modifier.influences.length > 0) {
    const chosenInfs = chosenVariant?.kind === 'influenced' ? (chosenVariant.influences ?? []) : []
    const matched = modifier.influences.some((inf) => chosenInfs.includes(inf))
    if (!matched) {
      return { compatible: false, reason: '目标底材不具备该词缀所需的势力（NNN 剔除）', nnn: true }
    }
  }

  // 3. 工艺台词缀检查底材类别匹配
  if (affix.source === 'crafted' || modifier.source === 'crafted') {
    if (tier && !craftedOptionMatchesBase(tier, chosenBase)) {
      return { compatible: false, reason: '目标底材不兼容该工艺词缀（NNN 剔除）', nnn: true }
    }
    return { compatible: true, reason: '', nnn: false }
  }

  // 4. 底材专属标签与 modifierProfileId 校验（如召集法杖 minion_damage_weapon、护甲防御属性标签等）
  if (!modifierMatchesBase(modifier, chosenBase, chosenVariant)) {
    // 对于 essence/delve/incursion/veiled 等特殊来源，如果仅因为 modifier.source === 'fractured' 以外的底材标签不匹配，同样视为不兼容
    if (originBase && chosenBase.id === originBase.id) {
      // 同底材但可能因势力缺失导致的已在步骤 2 拦截；其他来源（如精华）同底材默认合法
      if (['essence', 'delve', 'incursion', 'veiled'].includes(String(modifier.source || '').toLowerCase())) {
        return { compatible: true, reason: '', nnn: false }
      }
    }
    return { compatible: false, reason: '目标底材缺少该词缀所需的基底标签或配置（NNN 剔除）', nnn: true }
  }

  // 5. 3.30 无物等平摊：不额外强删低于 ilvl 的词缀（PoE 1 重铸台保留已有高阶词缀不因底材 ilvl 删除，除非非自然/异基底），
  // 但物等本身严格等于 chosenItemLevel
  void chosenItemLevel

  return { compatible: true, reason: '', nnn: false }
}

/**
 * 校验两件输入装备是否满足 PoE 1 3.30.0 重铸台准入规则。
 */
export function validateRecombinatorInputs(dataset, itemA, itemB) {
  const errors = []
  const warnings = []
  const baseA = resolveItemBase(dataset, itemA)
  const baseB = resolveItemBase(dataset, itemB)

  if (!itemA || !itemA.state || !baseA) {
    errors.push('缺少主装备（胚子 A）')
  }
  if (!itemB || !itemB.state || !baseB) {
    errors.push('请先配置或导入重铸供体（胚子 B）')
  }
  if (errors.length) {
    return { valid: false, errors, warnings, baseA, baseB }
  }

  if (baseA.itemClass !== baseB.itemClass) {
    errors.push(`两件装备类型不一致（${baseA.itemClass} 与 ${baseB.itemClass}），无法放入重铸台`)
  }

  const checkOne = (label, item) => {
    const st = item.state
    if (st.corrupted) {
      errors.push(`${label}已腐化，3.30.0 重铸台严格禁止放入任何已腐化物品`)
    }
    if (st.mirrored) {
      errors.push(`${label}已镜像，无法放入重铸台`)
    }
    if (st.rarity === 'normal') {
      errors.push(`${label}为普通（白装）物品，3.30.0 重铸台仅允许魔法或稀有物品`)
    } else if (st.rarity === 'unique') {
      errors.push(`${label}为传奇物品，无法放入重铸台`)
    } else if (!['magic', 'rare'].includes(st.rarity)) {
      errors.push(`${label}稀有度（${st.rarity}）不受重铸台支持`)
    }
    const totalMods = (st.prefixes?.length || 0) + (st.suffixes?.length || 0)
    if (totalMods === 0) {
      warnings.push(`${label}当前没有任何显式词缀`)
    }
    if (st.split) {
      warnings.push(`${label}带有「已分裂」标记：若成品选中该底材，将继承已分裂状态`)
    }
  }

  checkOne('胚子 A', itemA)
  checkOne('胚子 B', itemB)

  const fracA = [...(itemA.state.prefixes ?? []), ...(itemA.state.suffixes ?? [])].filter((a) => a.fractured)
  const fracB = [...(itemB.state.prefixes ?? []), ...(itemB.state.suffixes ?? [])].filter((a) => a.fractured)
  if (fracA.length > 0 && fracB.length > 0) {
    warnings.push('双胚子均含破裂词缀：重铸台无法将双破裂合并至同一底材，仅保留被选中底材上的破裂词缀')
  }

  const varA = resolveItemVariant(itemA)
  const varB = resolveItemVariant(itemB)
  const infSetA = new Set(varA.influences)
  const infSetB = new Set(varB.influences)
  if (infSetA.size > 0 && infSetB.size > 0) {
    const sameInf = infSetA.size === infSetB.size && [...infSetA].every((x) => infSetB.has(x))
    if (!sameInf) {
      warnings.push('两件装备势力不同：3.30 重铸台无法合成双势力，未选中底材的异势力词缀将被 NNN 规则剔除')
    }
  }

  if (Number(itemA.itemLevel) !== Number(itemB.itemLevel)) {
    warnings.push(`3.30.0 已移除物等平摊：选中胚子 A 成品为 iLvl ${itemA.itemLevel}，选中胚子 B 成品为 iLvl ${itemB.itemLevel}`)
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    baseA,
    baseB
  }
}

function affixPoolWeight(affix, dataset) {
  const { tier } = resolveAffixModifierAndTier(affix, dataset)
  const w = Number(tier?.weight ?? affix?.weight ?? 0)
  if (Number.isFinite(w) && w > 0) return w
  // 精华 / 尊崇 / 工艺 / 隐匿等 0 自然权重词缀在随机词池中给予中性默认权重
  return 1000
}

function affixRarityScore(affix, dataset) {
  const { modifier, tier } = resolveAffixModifierAndTier(affix, dataset)
  const excl = getExclusiveInfo(affix, dataset)
  let score = 1.0
  const tierNum = Number(tier?.tier)
  if (Number.isFinite(tierNum) && tierNum > 0) {
    if (tierNum === 1) score += 2.2
    else if (tierNum === 2) score += 1.4
    else if (tierNum === 3) score += 0.8
    else score += 0.35
  }
  const w = Number(tier?.weight ?? affix?.weight ?? 0)
  if (w > 0 && w <= 150) score += 2.0
  else if (w > 0 && w <= 400) score += 1.1
  else if (w > 0 && w <= 800) score += 0.5
  if (modifier?.influences?.length) score += 1.2
  if (excl.isExclusive) score += 1.5
  if (affix.fractured) score += 0.8
  return score
}

/**
 * 估算君锋镇重铸台单次操作的预计金币（Gold）与奇术之尘（Thaumaturgic Dust）消耗。
 * （3.30 社区实测近似量级，正整数）
 */
export function estimateRecombinatorFee(dataset, itemA, itemB, { mode = 'unpredictable', selectedAffixes = null } = {}) {
  const ilvlA = Math.max(1, Math.min(100, Number(itemA?.itemLevel) || 84))
  const ilvlB = Math.max(1, Math.min(100, Number(itemB?.itemLevel) || 84))
  const avgIlvl = (ilvlA + ilvlB) / 2
  const ilvlFactor = 0.55 + 0.0095 * avgIlvl

  const affixesA = [...(itemA?.state?.prefixes ?? []), ...(itemA?.state?.suffixes ?? [])]
  const affixesB = [...(itemB?.state?.prefixes ?? []), ...(itemB?.state?.suffixes ?? [])]
  const allAffixes = [...affixesA, ...affixesB]
  const totalModCount = allAffixes.length

  let totalRarityScore = 0
  for (const af of allAffixes) totalRarityScore += affixRarityScore(af, dataset)

  if (mode === 'predictable') {
    const kept = Array.isArray(selectedAffixes) && selectedAffixes.length ? selectedAffixes : allAffixes.slice(0, 2)
    let keptScore = 0
    for (const entry of kept) {
      keptScore += affixRarityScore(entry?.affix || entry, dataset)
    }
    const gold = Math.max(500, Math.round((2200 + kept.length * 950 + keptScore * 680 + totalModCount * 280) * ilvlFactor))
    const dust = Math.max(800, Math.round((3400 + kept.length * 1600 + keptScore * 1450 + totalModCount * 420) * ilvlFactor))
    return {
      gold,
      dust,
      mode: 'predictable',
      modelLabel: RECOMBINATOR_MODEL_LABEL
    }
  }

  const gold = Math.max(400, Math.round((1650 + totalModCount * 620 + totalRarityScore * 410) * ilvlFactor))
  const dust = Math.max(600, Math.round((2300 + totalModCount * 960 + totalRarityScore * 790) * ilvlFactor))
  return {
    gold,
    dust,
    mode: 'unpredictable',
    modelLabel: RECOMBINATOR_MODEL_LABEL
  }
}

function buildInputAffixEntries(dataset, itemA, itemB) {
  const makeList = (item, sideTag) => {
    const list = []
    ;(item?.state?.prefixes ?? []).forEach((affix, idx) => {
      const excl = getExclusiveInfo(affix, dataset)
      list.push({
        key: buildAffixKey(sideTag, 'prefix', idx, affix),
        originSide: sideTag,
        affixType: 'prefix',
        index: idx,
        affix,
        groupId: affix.groupId,
        fractured: Boolean(affix.fractured),
        isExclusive: excl.isExclusive,
        exclusiveKind: excl.kind,
        exclusiveReason: excl.reason,
        poolWeight: affixPoolWeight(affix, dataset)
      })
    })
    ;(item?.state?.suffixes ?? []).forEach((affix, idx) => {
      const excl = getExclusiveInfo(affix, dataset)
      list.push({
        key: buildAffixKey(sideTag, 'suffix', idx, affix),
        originSide: sideTag,
        affixType: 'suffix',
        index: idx,
        affix,
        groupId: affix.groupId,
        fractured: Boolean(affix.fractured),
        isExclusive: excl.isExclusive,
        exclusiveKind: excl.kind,
        exclusiveReason: excl.reason,
        poolWeight: affixPoolWeight(affix, dataset)
      })
    })
    return list
  }
  return [...makeList(itemA, 'A'), ...makeList(itemB, 'B')]
}

function buildBranchPoolsForChosenBase(dataset, itemA, itemB, chosenSide, baseA, baseB) {
  const chosenItem = chosenSide === 'A' ? itemA : itemB
  const chosenBase = chosenSide === 'A' ? baseA : baseB
  const chosenVariant = resolveItemVariant(chosenItem)
  const chosenItemLevel = Math.max(1, Math.min(100, Math.trunc(Number(chosenItem.itemLevel) || 84)))

  const allEntries = buildInputAffixEntries(dataset, itemA, itemB)
  const droppedNnn = []
  const droppedOtherFractured = []
  const fracturedBySide = { prefix: [], suffix: [] }
  const poolBySide = { prefix: [], suffix: [] }

  for (const entry of allEntries) {
    const originBase = entry.originSide === 'A' ? baseA : baseB
    const compat = checkAffixCompatibilityWithBase(entry.affix, {
      originSide: entry.originSide,
      chosenSide,
      chosenBase,
      chosenVariant,
      chosenItemLevel,
      originBase,
      dataset
    })
    if (!compat.compatible) {
      if (compat.fracturedBound) droppedOtherFractured.push({ ...entry, reason: compat.reason })
      else droppedNnn.push({ ...entry, reason: compat.reason })
      continue
    }
    if (entry.fractured && entry.originSide === chosenSide) {
      fracturedBySide[entry.affixType].push(entry)
    } else {
      poolBySide[entry.affixType].push(entry)
    }
  }

  // 防权重作弊放大：工艺台/元工艺词缀本身无自然掉落权重，若硬编码 1000 会在面对权重 50~250 的稀缺自然词时
  // 造成 4x~20x 虚假优先抽中偏差；将其校准为同侧非独占自然词的平均权重，与实机公平抽池对齐且零影响纯自然合成。
  for (const side of ['prefix', 'suffix']) {
    const sidePool = poolBySide[side]
    const natWeights = sidePool
      .filter((e) => !e.isExclusive && String(e.affix?.source || '').toLowerCase() !== 'crafted' && !e.affix?.metaCraft)
      .map((e) => Math.max(1, Number(e.poolWeight) || 1))
    if (natWeights.length > 0) {
      const avgNatW = natWeights.reduce((s, w) => s + w, 0) / natWeights.length
      for (const e of sidePool) {
        if (String(e.affix?.source || '').toLowerCase() === 'crafted' || e.affix?.metaCraft) {
          e.poolWeight = avgNatW
        }
      }
    }
  }

  return {
    chosenSide,
    chosenItem,
    chosenBase,
    chosenVariant,
    chosenItemLevel,
    fracturedBySide,
    poolBySide,
    droppedNnn,
    droppedOtherFractured
  }
}

function pickOneWeighted(entries, rng) {
  let total = 0
  for (let i = 0; i < entries.length; i += 1) {
    total += Math.max(1, Number(entries[i].poolWeight) || 1)
  }
  if (!(total > 0)) return null
  let r = rng() * total
  for (let i = 0; i < entries.length; i += 1) {
    r -= Math.max(1, Number(entries[i].poolWeight) || 1)
    if (r <= 0) return entries[i]
  }
  return entries[entries.length - 1]
}

function drawSlotCount(poolSize, maxSlots, rng) {
  const dist = getUnpredictableCountDistribution(poolSize, maxSlots)
  let r = rng()
  for (const [count, prob] of dist) {
    r -= prob
    if (r <= 0) return count
  }
  return dist[dist.length - 1]?.[0] ?? 0
}

function cloneAffixShallow(af) {
  if (!af || typeof af !== 'object') return af
  return {
    ...af,
    ...(Array.isArray(af.valueRanges) ? { valueRanges: af.valueRanges.slice() } : {}),
    ...(Array.isArray(af.rolledValues) ? { rolledValues: af.rolledValues.slice() } : {})
  }
}

function cloneChosenItemShell(chosenItem, chosenVariant, prefixes, suffixes, itemA, itemB) {
  const bothMagic = itemA?.state?.rarity === 'magic' && itemB?.state?.rarity === 'magic'
  const hasFractured = [...prefixes, ...suffixes].some((a) => a.fractured)
  const rarity = (bothMagic && !hasFractured && prefixes.length <= 1 && suffixes.length <= 1)
    ? 'magic'
    : 'rare'

  const baseState = chosenItem.state
  const nextState = {
    ...baseState,
    ...(Array.isArray(baseState.implicits) ? { implicits: baseState.implicits.slice() } : {}),
    ...(baseState.eldritchImplicits ? { eldritchImplicits: { ...baseState.eldritchImplicits } } : {}),
    meta: { ...(baseState.meta || {}) },
    rarity,
    corrupted: false,
    mirrored: false,
    split: Boolean(baseState.split),
    influences: [...(chosenVariant.influences ?? [])],
    prefixes: prefixes.map(cloneAffixShallow),
    suffixes: suffixes.map(cloneAffixShallow)
  }
  rebuildMetaState(nextState)
  return nextState
}

/**
 * 执行单次 PoE 1 3.30.0 不可预测（随机）重铸合成。
 * 手动模拟与 groundTruthEvaluator.js 蒙特卡洛真值共用此函数！
 */
export function executeUnpredictableRecombine(dataset, itemA, itemB, rng = Math.random) {
  const validation = validateRecombinatorInputs(dataset, itemA, itemB)
  if (!validation.valid) {
    return {
      ok: false,
      mode: 'unpredictable',
      error: validation.errors.join('；'),
      errors: validation.errors
    }
  }

  const { baseA, baseB } = validation
  const chosenSide = rng() < 0.5 ? 'A' : 'B'
  const branch = buildBranchPoolsForChosenBase(dataset, itemA, itemB, chosenSide, baseA, baseB)
  const order = rng() < 0.5 ? ['prefix', 'suffix'] : ['suffix', 'prefix']

  const maxSlots = {
    prefix: branch.chosenBase.maxAffixes?.prefix ?? 3,
    suffix: branch.chosenBase.maxAffixes?.suffix ?? 3
  }

  const picked = { prefix: [], suffix: [] }
  const droppedExclusive = []
  let exclusivePicked = false

  // 被选中底材的破裂词缀固定保留
  for (const side of ['prefix', 'suffix']) {
    for (const fracEntry of branch.fracturedBySide[side]) {
      picked[side].push(fracEntry)
      if (fracEntry.isExclusive) exclusivePicked = true
    }
  }

  for (const side of order) {
    const fixedEntries = branch.fracturedBySide[side]
    const fixedGroups = new Set(fixedEntries.map((e) => e.groupId))
    // 剔除与已保留破裂词同 groupId 的非破裂词
    let candidates = branch.poolBySide[side].filter((e) => !fixedGroups.has(e.groupId))

    // PoE 1 3.26~3.30.0 实机核心规则：
    // 在计算 poolSize 与掷槽位数之前，每侧（prefix / suffix）最多仅允许 1 条独占词缀进入词池；
    // 若本侧已有破裂独占词，或同侧输入多条独占词，多余独占词在掷槽前即被裁除，严禁计入 poolSize 膨胀槽位！
    const fixedHasExcl = fixedEntries.some((e) => e.isExclusive)
    const exclCands = candidates.filter((e) => e.isExclusive)
    if (fixedHasExcl && exclCands.length > 0) {
      for (const ex of exclCands) droppedExclusive.push(ex)
      candidates = candidates.filter((e) => !e.isExclusive)
    } else if (exclCands.length > 1) {
      const admitted = pickOneWeighted(exclCands, rng)
      for (const ex of exclCands) {
        if (ex !== admitted) droppedExclusive.push(ex)
      }
      candidates = candidates.filter((e) => !e.isExclusive || e === admitted)
    }

    const poolSize = fixedEntries.length + candidates.length
    const targetCount = drawSlotCount(poolSize, maxSlots[side], rng)
    const needDraw = Math.max(0, targetCount - fixedEntries.length)

    for (let step = 0; step < needDraw; step += 1) {
      if (exclusivePicked) {
        const filtered = []
        for (const cand of candidates) {
          if (cand.isExclusive) droppedExclusive.push(cand)
          else filtered.push(cand)
        }
        candidates = filtered
      }
      if (!candidates.length) break
      const chosen = pickOneWeighted(candidates, rng)
      if (!chosen) break
      picked[side].push(chosen)
      if (chosen.isExclusive) exclusivePicked = true
      candidates = candidates.filter((c) => c !== chosen && c.groupId !== chosen.groupId)
    }
  }

  const nextState = cloneChosenItemShell(
    branch.chosenItem,
    branch.chosenVariant,
    picked.prefix.map((e) => e.affix),
    picked.suffix.map((e) => e.affix),
    itemA,
    itemB
  )
  const fee = estimateRecombinatorFee(dataset, itemA, itemB, { mode: 'unpredictable' })

  return {
    ok: true,
    mode: 'unpredictable',
    succeeded: true,
    destroyed: false,
    chosenSide,
    baseId: branch.chosenBase.id,
    base: branch.chosenBase,
    itemLevel: branch.chosenItemLevel,
    variant: branch.chosenVariant,
    state: nextState,
    fee,
    diagnostics: {
      order,
      droppedNnn: branch.droppedNnn,
      droppedOtherFractured: branch.droppedOtherFractured,
      droppedExclusive,
      pickedKeys: [...picked.prefix, ...picked.suffix].map((e) => e.key)
    }
  }
}

/**
 * 精确枚举单侧无放回加权抽词分布（严格遵守 PoE 1 3.26~3.30 实机规则：掷槽位数之前每侧最多 1 条独占词入池）。
 * 返回 Array<{ pickedEntries: Entry[], prob: number, hasExclusive: boolean }>
 */
function enumerateSingleSideDraws(fixedEntries, rawPool, maxSlots, initialExclusivePicked) {
  const fixedGroups = new Set(fixedEntries.map((e) => e.groupId))
  const rawCands = rawPool.filter((e) => !fixedGroups.has(e.groupId))

  // 3.26~3.30 掷槽前每侧独占准入分支（与 executeUnpredictableRecombine 100% 同构）
  const fixedHasExcl = fixedEntries.some((e) => e.isExclusive)
  const nonExclCands = rawCands.filter((e) => !e.isExclusive)
  const exclCands = rawCands.filter((e) => e.isExclusive)

  const admissionBranches = []
  if (fixedHasExcl || exclCands.length === 0) {
    admissionBranches.push({ pool: nonExclCands, prob: 1 })
  } else if (exclCands.length === 1) {
    admissionBranches.push({ pool: rawCands, prob: 1 })
  } else {
    let totalExclW = 0
    for (const ex of exclCands) totalExclW += Math.max(1, Number(ex.poolWeight) || 1)
    for (const ex of exclCands) {
      const pAdmit = Math.max(1, Number(ex.poolWeight) || 1) / totalExclW
      admissionBranches.push({ pool: [...nonExclCands, ex], prob: pAdmit })
    }
  }

  // Map by sorted picked key signature + exclusive flag
  const outcomeMap = new Map()
  const addOutcome = (pickedList, prob, hasExcl) => {
    if (!(prob > 1e-12)) return
    const sig = `${hasExcl ? 1 : 0}|${pickedList.map((e) => e.key).sort().join(',')}`
    const prev = outcomeMap.get(sig)
    if (prev) prev.prob += prob
    else outcomeMap.set(sig, { pickedEntries: pickedList, prob, hasExclusive: hasExcl })
  }

  const recurse = (chosenList, remaining, drawsLeft, prob, exclUsed) => {
    if (drawsLeft <= 0) {
      addOutcome(chosenList, prob, exclUsed)
      return
    }
    const eligible = exclUsed ? remaining.filter((e) => !e.isExclusive) : remaining
    if (!eligible.length) {
      addOutcome(chosenList, prob, exclUsed)
      return
    }
    let totalW = 0
    for (let i = 0; i < eligible.length; i += 1) {
      totalW += Math.max(1, Number(eligible[i].poolWeight) || 1)
    }
    for (let i = 0; i < eligible.length; i += 1) {
      const pick = eligible[i]
      const p = Math.max(1, Number(pick.poolWeight) || 1) / totalW
      const nextRemaining = eligible.filter((e) => e !== pick && e.groupId !== pick.groupId)
      recurse([...chosenList, pick], nextRemaining, drawsLeft - 1, prob * p, exclUsed || pick.isExclusive)
    }
  }

  for (const branch of admissionBranches) {
    const poolSize = fixedEntries.length + branch.pool.length
    const countDist = getUnpredictableCountDistribution(poolSize, maxSlots)
    for (const [targetCount, countProb] of countDist) {
      const needDraw = Math.max(0, targetCount - fixedEntries.length)
      recurse([...fixedEntries], branch.pool, needDraw, branch.prob * countProb, initialExclusivePicked)
    }
  }

  return [...outcomeMap.values()]
}

/**
 * 精确解析分析不可预测（随机）重铸台结果分布：
 * 枚举 2 条选底分支 × 2 种前后缀结算顺序 × 全部精确加权抽词子集。
 */
export function analyzeUnpredictableRecombine(dataset, itemA, itemB, { outcomeClassifier = null } = {}) {
  const validation = validateRecombinatorInputs(dataset, itemA, itemB)
  const allEntries = (itemA?.state && itemB?.state) ? buildInputAffixEntries(dataset, itemA, itemB) : []
  const exclusiveEntries = allEntries.filter((e) => e.isExclusive)

  if (!validation.valid) {
    return {
      valid: false,
      errors: validation.errors,
      warnings: validation.warnings,
      modelVersion: RECOMBINATOR_MODEL_VERSION,
      modelLabel: RECOMBINATOR_MODEL_LABEL,
      baseChoiceProbabilities: { A: 0.5, B: 0.5 },
      exclusiveEntries,
      exclusiveConflict: exclusiveEntries.length > 1,
      nnnConflicts: { onBaseA: [], onBaseB: [] },
      affixKeepProbabilities: {},
      sideCountDistributions: { prefix: {}, suffix: {} },
      classifiedProbabilities: {},
      fee: null
    }
  }

  const { baseA, baseB } = validation
  const branchA = buildBranchPoolsForChosenBase(dataset, itemA, itemB, 'A', baseA, baseB)
  const branchB = buildBranchPoolsForChosenBase(dataset, itemA, itemB, 'B', baseA, baseB)

  const affixKeepProb = new Map()
  for (const e of allEntries) affixKeepProb.set(e.key, 0)
  const prefixCountDist = new Map()
  const suffixCountDist = new Map()
  const classified = new Map()

  const symmetricBases = baseA.id === baseB.id
    && Number(itemA.itemLevel) === Number(itemB.itemLevel)
    && branchA.fracturedBySide.prefix.length === 0
    && branchA.fracturedBySide.suffix.length === 0
    && branchB.fracturedBySide.prefix.length === 0
    && branchB.fracturedBySide.suffix.length === 0
    && branchA.droppedNnn.length === 0
    && branchB.droppedNnn.length === 0
    && branchA.droppedOtherFractured.length === 0
    && branchB.droppedOtherFractured.length === 0

  const branchesToRun = symmetricBases ? [[branchA, 1.0]] : [[branchA, 0.5], [branchB, 0.5]]
  const ordersSymmetric = exclusiveEntries.length <= 1

  for (const [branch, branchProb] of branchesToRun) {
    const maxP = branch.chosenBase.maxAffixes?.prefix ?? 3
    const maxS = branch.chosenBase.maxAffixes?.suffix ?? 3
    const initExcl = [...branch.fracturedBySide.prefix, ...branch.fracturedBySide.suffix].some((e) => e.isExclusive)
    const ordersToRun = ordersSymmetric
      ? [[['prefix', 'suffix'], 1.0]]
      : [[['prefix', 'suffix'], 0.5], [['suffix', 'prefix'], 0.5]]

    for (const [order, orderWeight] of ordersToRun) {
      const orderProb = branchProb * orderWeight
      const [first, second] = order
      const firstMax = first === 'prefix' ? maxP : maxS
      const secondMax = second === 'prefix' ? maxP : maxS
      const firstOutcomes = enumerateSingleSideDraws(
        branch.fracturedBySide[first],
        branch.poolBySide[first],
        firstMax,
        initExcl
      )

      const secondCache = new Map()
      const getSecond = (exclUsed) => {
        if (!secondCache.has(exclUsed)) {
          secondCache.set(
            exclUsed,
            enumerateSingleSideDraws(branch.fracturedBySide[second], branch.poolBySide[second], secondMax, exclUsed)
          )
        }
        return secondCache.get(exclUsed)
      }

      for (const fOut of firstOutcomes) {
        const sOuts = getSecond(fOut.hasExclusive)
        for (const sOut of sOuts) {
          const prob = orderProb * fOut.prob * sOut.prob
          if (!(prob > 1e-12)) continue
          const pList = first === 'prefix' ? fOut.pickedEntries : sOut.pickedEntries
          const sList = first === 'suffix' ? fOut.pickedEntries : sOut.pickedEntries

          prefixCountDist.set(pList.length, (prefixCountDist.get(pList.length) || 0) + prob)
          suffixCountDist.set(sList.length, (suffixCountDist.get(sList.length) || 0) + prob)

          for (const e of pList) affixKeepProb.set(e.key, (affixKeepProb.get(e.key) || 0) + prob)
          for (const e of sList) affixKeepProb.set(e.key, (affixKeepProb.get(e.key) || 0) + prob)

          if (typeof outcomeClassifier === 'function') {
            const label = outcomeClassifier({
              chosenSide: branch.chosenSide,
              chosenBase: branch.chosenBase,
              chosenItemLevel: branch.chosenItemLevel,
              prefixes: pList,
              suffixes: sList
            })
            if (label) {
              classified.set(label, (classified.get(label) || 0) + prob)
            }
          }
        }
      }
    }
  }

  const fee = estimateRecombinatorFee(dataset, itemA, itemB, { mode: 'unpredictable' })
  const affixKeepProbabilities = {}
  for (const [k, v] of affixKeepProb.entries()) {
    affixKeepProbabilities[k] = Number(clamp(v, 0, 1).toFixed(6))
  }
  const mapToObj = (m) => {
    const out = {}
    for (const [k, v] of [...m.entries()].sort((a, b) => a[0] - b[0])) {
      out[k] = Number(clamp(v, 0, 1).toFixed(6))
    }
    return out
  }

  return {
    valid: true,
    errors: [],
    warnings: validation.warnings,
    modelVersion: RECOMBINATOR_MODEL_VERSION,
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    baseChoiceProbabilities: {
      A: 0.5,
      B: 0.5,
      baseAName: baseA.displayName || baseA.name,
      baseBName: baseB.displayName || baseB.name,
      itemLevelA: Number(itemA.itemLevel),
      itemLevelB: Number(itemB.itemLevel)
    },
    poolSizes: {
      onBaseA: {
        prefix: branchA.fracturedBySide.prefix.length + branchA.poolBySide.prefix.length,
        suffix: branchA.fracturedBySide.suffix.length + branchA.poolBySide.suffix.length
      },
      onBaseB: {
        prefix: branchB.fracturedBySide.prefix.length + branchB.poolBySide.prefix.length,
        suffix: branchB.fracturedBySide.suffix.length + branchB.poolBySide.suffix.length
      }
    },
    exclusiveEntries,
    exclusiveConflict: exclusiveEntries.length > 1,
    nnnConflicts: {
      onBaseA: [...branchA.droppedNnn, ...branchA.droppedOtherFractured],
      onBaseB: [...branchB.droppedNnn, ...branchB.droppedOtherFractured]
    },
    affixKeepProbabilities,
    sideCountDistributions: {
      prefix: mapToObj(prefixCountDist),
      suffix: mapToObj(suffixCountDist)
    },
    classifiedProbabilities: Object.fromEntries(classified.entries()),
    fee
  }
}

/**
 * 校验可预测模式勾选词缀组合的合法性，并判定兼容成品底材集合。
 */
export function validatePredictableSelection(dataset, itemA, itemB, selectedKeys = []) {
  const inputVal = validateRecombinatorInputs(dataset, itemA, itemB)
  if (!inputVal.valid) {
    return {
      valid: false,
      errors: inputVal.errors,
      warnings: inputVal.warnings,
      compatibleSides: [],
      selectedEntries: []
    }
  }

  const { baseA, baseB } = inputVal
  const allEntries = buildInputAffixEntries(dataset, itemA, itemB)
  const byKey = new Map(allEntries.map((e) => [e.key, e]))
  const uniqKeys = [...new Set((Array.isArray(selectedKeys) ? selectedKeys : []).map(String))]
  const selectedEntries = uniqKeys.map((k) => byKey.get(k)).filter(Boolean)

  const errors = []
  const warnings = [...inputVal.warnings]

  if (selectedEntries.length === 0) {
    errors.push('请至少勾选 1 条目标保留词缀')
    return { valid: false, errors, warnings, compatibleSides: [], selectedEntries: [] }
  }

  const prefixSelected = selectedEntries.filter((e) => e.affixType === 'prefix')
  const suffixSelected = selectedEntries.filter((e) => e.affixType === 'suffix')

  // 重复 groupId 互斥校验
  const seenGroups = new Map()
  for (const entry of selectedEntries) {
    if (seenGroups.has(entry.groupId)) {
      errors.push(`勾选词缀中存在互斥词缀组冲突（同组词缀不可共存）`)
      break
    }
    seenGroups.set(entry.groupId, entry)
  }

  // 独占词缀整装唯一校验
  const exclSelected = selectedEntries.filter((e) => e.isExclusive)
  if (exclSelected.length > 1) {
    errors.push(`3.30.0 规则限制整件成品最多保留 1 条独占词缀（当前已勾选 ${exclSelected.length} 条）`)
  }

  // 破裂词缀跨底冲突
  const fracSides = new Set(selectedEntries.filter((e) => e.fractured).map((e) => e.originSide))
  if (fracSides.size > 1) {
    errors.push('无法同时保留分别位于胚子 A 与胚子 B 上的两条破裂词缀')
  }

  // 检查哪一侧底材兼容所选全部词缀与槽位上限
  const compatibleSides = []
  const varA = resolveItemVariant(itemA)
  const varB = resolveItemVariant(itemB)
  for (const [side, item, base, variant] of [['A', itemA, baseA, varA], ['B', itemB, baseB, varB]]) {
    const maxP = base.maxAffixes?.prefix ?? 3
    const maxS = base.maxAffixes?.suffix ?? 3
    if (prefixSelected.length > maxP || suffixSelected.length > maxS) continue
    const allOk = selectedEntries.every((entry) => {
      const originBase = entry.originSide === 'A' ? baseA : baseB
      return checkAffixCompatibilityWithBase(entry.affix, {
        originSide: entry.originSide,
        chosenSide: side,
        chosenBase: base,
        chosenVariant: variant,
        chosenItemLevel: Number(item.itemLevel) || 84,
        originBase,
        dataset
      }).compatible
    })
    if (allOk) compatibleSides.push(side)
  }

  if (!compatibleSides.length) {
    errors.push('胚子 A 与胚子 B 均无法同时兼容当前所选的全部词缀（请检查前后缀上限、势力/基底标签或破裂约束）')
  }

  if (exclSelected.length === 1) {
    warnings.push('勾选包含独占词缀：可预测模式下独占词缀会显著拉低合成成功率')
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    compatibleSides,
    selectedEntries,
    baseA,
    baseB
  }
}

const REF_WEIGHT_CACHE = new WeakMap()

/**
 * 计算底材该侧的平均词缀参考权重（用于可预测模式 sqrt(weight) 相对稀有度缩放）。
 */
function referenceWeightForSide(dataset, base, itemLevel, variant, affixType) {
  if (!dataset || !base) return 800
  let dsCache = REF_WEIGHT_CACHE.get(dataset)
  if (!dsCache) {
    dsCache = new Map()
    REF_WEIGHT_CACHE.set(dataset, dsCache)
  }
  const cacheKey = `${base.id}:${itemLevel}:${variant?.kind || 'normal'}:${(variant?.influences || []).join(',')}:${affixType}`
  if (dsCache.has(cacheKey)) return dsCache.get(cacheKey)

  const { modifiersByProfileId } = getDatasetIndex(dataset)
  const scoped = base.modifierProfileId ? (modifiersByProfileId.get(base.modifierProfileId) || []) : []
  const pool = scoped.length ? scoped : (dataset.modifiers || [])
  let sumW = 0
  let count = 0
  for (let i = 0; i < pool.length; i += 1) {
    const mod = pool[i]
    if (mod.source !== 'natural' || mod.affixType !== affixType) continue
    if (!modifierMatchesBase(mod, base, variant)) continue
    for (const tier of mod.tiers ?? []) {
      if (tier.requiredLevel <= itemLevel && tier.weight > 0) {
        sumW += tier.weight
        count += 1
      }
    }
  }
  const res = !(count > 0) ? 800 : clamp(sumW / count, 450, 1400)
  dsCache.set(cacheKey, res)
  return res
}

/**
 * PoE 1 3.26~3.30 可预测（指定词缀）合成成功率模型（3.30 社区实测 sqrt(weight) 近似模型）。
 * 手动模拟预览、最优路径解析求解与蒙特卡洛真值严格共用此函数！
 */
export function computePredictableSuccessModel(dataset, itemA, itemB, selectedKeys = []) {
  const val = validatePredictableSelection(dataset, itemA, itemB, selectedKeys)
  if (!val.valid) {
    return {
      valid: false,
      errors: val.errors,
      warnings: val.warnings,
      modelVersion: RECOMBINATOR_MODEL_VERSION,
      modelLabel: RECOMBINATOR_MODEL_LABEL,
      successProbability: 0,
      destroyProbability: 0,
      baseChoiceProbabilities: { A: 0, B: 0 },
      selectedEntries: val.selectedEntries,
      fee: null
    }
  }

  const { baseA, baseB, compatibleSides, selectedEntries } = val
  const varA = resolveItemVariant(itemA)
  const varB = resolveItemVariant(itemB)
  const refPrefix = referenceWeightForSide(dataset, baseA, Number(itemA.itemLevel) || 84, varA, 'prefix')
  const refSuffix = referenceWeightForSide(dataset, baseA, Number(itemA.itemLevel) || 84, varA, 'suffix')

  let productProb = 1.0
  let rarityWeightA = 0
  let rarityWeightB = 0
  const perAffixFactors = []

  for (const entry of selectedEntries) {
    const { tier } = resolveAffixModifierAndTier(entry.affix, dataset)
    const refW = entry.affixType === 'prefix' ? refPrefix : refSuffix
    const rawW = Number(tier?.weight ?? entry.affix?.weight ?? 0)
    const effectiveW = entry.isExclusive
      ? Math.max(40, Math.min(140, rawW > 0 ? rawW * 0.25 : 80))
      : Math.max(25, rawW > 0 ? rawW : 160)

    // sqrt(weight) 相对留存率
    const sqrtShare = Math.sqrt(effectiveW / (effectiveW + refW))
    let factor = clamp(0.14 + 0.80 * sqrtShare, 0.12, 0.92)

    // 独占词缀在可预测模式下额外大幅惩罚
    if (entry.isExclusive) {
      factor *= 0.42
    }

    // 稀有高阶 T1 惩罚（低权重 T1 实测比低阶同组词更难保留）
    const tierNum = Number(tier?.tier)
    if (tierNum === 1 && effectiveW <= 350) {
      factor *= 0.88
    } else if (tierNum === 1 && effectiveW <= 600) {
      factor *= 0.94
    }

    productProb *= factor
    const invRarity = 1 / Math.sqrt(effectiveW)
    if (entry.originSide === 'A') rarityWeightA += invRarity
    else rarityWeightB += invRarity

    perAffixFactors.push({
      key: entry.key,
      effectiveWeight: Math.round(effectiveW),
      singleFactor: Number(factor.toFixed(4)),
      isExclusive: entry.isExclusive
    })
  }

  // 多词组合陡降惩罚：同时指定 2/3/4 条时按实机规律快速衰减
  const k = selectedEntries.length
  const multiPenalty = Math.pow(0.75, Math.max(0, k - 1))

  // 若单选 1 条非独占词且对面存在高权重自然杂词，给予孤立转移微幅补偿
  const allEntries = buildInputAffixEntries(dataset, itemA, itemB)
  const selectedKeySet = new Set(selectedEntries.map((e) => e.key))
  const oppositeUnselectedHighWeight = k === 1 && !selectedEntries[0].isExclusive
    ? allEntries.some((e) => !selectedKeySet.has(e.key) && e.originSide !== selectedEntries[0].originSide && !e.isExclusive && e.poolWeight >= 800)
    : false
  const isolateBonus = oppositeUnselectedHighWeight ? 1.08 : 1.0

  // 两侧都各有勾选词缀 vs 仅单侧勾选：同边孤立无跨边风险略高
  const sidesSelected = new Set(selectedEntries.map((e) => e.originSide))
  const crossSideFactor = sidesSelected.size === 2 && k >= 2 ? 0.96 : 1.0

  const successProbability = Number(clamp(productProb * multiPenalty * isolateBonus * crossSideFactor, 0.001, 0.99).toFixed(6))
  const destroyProbability = Number((1 - successProbability).toFixed(6))

  // 成功时选底倾向：兼容单底则 100% 落该底；双底均兼容时按选中词稀有度权重分配
  let pBaseA = 0.5
  let pBaseB = 0.5
  if (compatibleSides.length === 1) {
    pBaseA = compatibleSides[0] === 'A' ? 1 : 0
    pBaseB = compatibleSides[0] === 'B' ? 1 : 0
  } else {
    const sumR = rarityWeightA + rarityWeightB
    if (sumR > 0) {
      pBaseA = clamp(0.15 + 0.7 * (rarityWeightA / sumR), 0.15, 0.85)
      pBaseB = 1 - pBaseA
    }
  }

  const fee = estimateRecombinatorFee(dataset, itemA, itemB, {
    mode: 'predictable',
    selectedAffixes: selectedEntries
  })

  return {
    valid: true,
    errors: [],
    warnings: val.warnings,
    modelVersion: RECOMBINATOR_MODEL_VERSION,
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    successProbability,
    destroyProbability,
    baseChoiceProbabilities: {
      A: Number(pBaseA.toFixed(4)),
      B: Number(pBaseB.toFixed(4)),
      baseAName: baseA.displayName || baseA.name,
      baseBName: baseB.displayName || baseB.name,
      itemLevelA: Number(itemA.itemLevel),
      itemLevelB: Number(itemB.itemLevel)
    },
    selectedEntries,
    perAffixFactors,
    fee
  }
}

/**
 * 执行单次 PoE 1 3.30.0 可预测（指定词缀）重铸合成。
 * 成功：产出精确携带所选词缀的成品；
 * 失败：双胚子同时损毁（destroyed: true），不产出任何成品！
 */
export function executePredictableRecombine(dataset, itemA, itemB, selectedKeys = [], rng = Math.random) {
  const model = computePredictableSuccessModel(dataset, itemA, itemB, selectedKeys)
  if (!model.valid) {
    return {
      ok: false,
      mode: 'predictable',
      error: model.errors.join('；'),
      errors: model.errors
    }
  }

  const roll = rng()
  if (roll >= model.successProbability) {
    return {
      ok: true,
      mode: 'predictable',
      succeeded: false,
      destroyed: true,
      chosenSide: null,
      baseId: null,
      base: null,
      itemLevel: null,
      variant: null,
      state: null,
      fee: model.fee,
      model
    }
  }

  const chosenSide = rng() < model.baseChoiceProbabilities.A ? 'A' : 'B'
  const chosenItem = chosenSide === 'A' ? itemA : itemB
  const chosenBase = resolveItemBase(dataset, chosenItem)
  const chosenVariant = resolveItemVariant(chosenItem)
  const chosenItemLevel = Math.max(1, Math.min(100, Math.trunc(Number(chosenItem.itemLevel) || 84)))

  const prefixes = model.selectedEntries.filter((e) => e.affixType === 'prefix').map((e) => e.affix)
  const suffixes = model.selectedEntries.filter((e) => e.affixType === 'suffix').map((e) => e.affix)
  const nextState = cloneChosenItemShell(chosenItem, chosenVariant, prefixes, suffixes, itemA, itemB)

  return {
    ok: true,
    mode: 'predictable',
    succeeded: true,
    destroyed: false,
    chosenSide,
    baseId: chosenBase.id,
    base: chosenBase,
    itemLevel: chosenItemLevel,
    variant: chosenVariant,
    state: nextState,
    fee: model.fee,
    model
  }
}
