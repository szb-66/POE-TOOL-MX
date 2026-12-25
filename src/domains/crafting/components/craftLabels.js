export const CATALYST_LABELS = Object.freeze({
  attack: '攻击',
  speed: '速度',
  'life-mana': '生命与魔力',
  caster: '施法',
  attribute: '属性',
  'physical-chaos-damage': '物理与混沌伤害',
  resistance: '抗性',
  defences: '防御',
  'elemental-damage': '元素伤害',
  critical: '暴击',
  prefix: '前缀',
  suffix: '后缀'
})

export const CATALYST_OPTIONS = Object.freeze(
  Object.entries(CATALYST_LABELS).map(([value, label]) => Object.freeze({ value, label }))
)

export const VAAL_OUTCOME_LABELS = Object.freeze({
  implicit: '腐化隐式',
  'white-sockets': '白色插槽',
  'rare-reforge': '稀有重铸',
  'no-change': '仅腐化'
})

export const INFLUENCE_LABELS = Object.freeze({
  shaper: '塑界者',
  elder: '裂界者',
  crusader: '圣战者',
  redeemer: '救赎者',
  hunter: '狩猎者',
  warlord: '督军'
})

export const INFLUENCE_OPTIONS = Object.freeze(
  Object.entries(INFLUENCE_LABELS).map(([value, label]) => Object.freeze({ value, label }))
)

export const JEWELLERY_ITEM_CLASSES = Object.freeze(['Ring', 'Amulet', 'Belt'])
export const ELDRITCH_ITEM_CLASSES = Object.freeze(['Helmet', 'BodyArmour', 'Gloves', 'Boots'])
export const ELDRITCH_TIER_LABELS = Object.freeze({
  1: '次级',
  2: '高级',
  3: '上级',
  4: '卓越',
  5: '精美',
  6: '完美'
})

export function rarityLabel(rarity) {
  return ({
    normal: '普通',
    magic: '魔法',
    rare: '稀有',
    unique: '传奇'
  })[rarity] || '普通'
}

export function catalystLabel(type) {
  return CATALYST_LABELS[type] || type || '催化剂'
}

export function vaalOutcomeLabel(outcome) {
  return VAAL_OUTCOME_LABELS[outcome] || outcome || '未知结果'
}

export function catalogSourceLabel(source) {
  return ({
    base: '基础',
    shaper: '塑界者',
    elder: '裂界者',
    crusader: '圣战者',
    redeemer: '救赎者',
    hunter: '狩猎者',
    warlord: '督军',
    delve: '地心探险',
    incursion: '穿越',
    veiled: '隐匿',
    crafted: '工艺台',
    essence: '精华'
  })[source] || source
}

export function sourceLabel(affix) {
  if (!affix) return '基础'
  if (affix.unmapped || affix.source === 'unmapped') return '导入 · 未映射'
  if (affix.source === 'beast') return `野兽 · ${affix.displaySourceItemName || affix.sourceItemName || '势技能'}`
  if (affix.sourceItemName) return `精华 · ${affix.displaySourceItemName || affix.sourceItemName}`
  return ({
    natural: '基础',
    crafted: '工艺台',
    essence: '精华',
    delve: '地心探险',
    incursion: '穿越',
    veiled: '隐匿',
    'veiled-pending': '加密 · 未揭露',
    shaper: '塑界者',
    elder: '裂界者',
    crusader: '圣战者',
    redeemer: '救赎者',
    hunter: '狩猎者',
    warlord: '督军'
  })[affix.source] || affix.source || '基础'
}

export function beastCategoryLabel(category) {
  return ({
    affix: '增删词缀',
    influence: '势力词缀',
    meta: '随机元工艺',
    aspect: '势技能',
    split: '分裂',
    state: '状态',
    socket: '插槽与连接',
    unsupported: '说明'
  })[category] || category
}

export function benchKindLabel(craft) {
  const isCorrupted = Boolean(craft?.requiresVaal)
  return ({
    remove: '移除',
    'remove-enchantment': '移除附魔',
    meta: '元工艺',
    'corrupted-sockets': isCorrupted ? '腐化定孔' : '定孔',
    'corrupted-links': isCorrupted ? '腐化定连' : '定连',
    'corrupted-colours': isCorrupted ? '腐化定色' : '定色'
  })[craft?.kind] || (craft?.affixType === 'prefix' ? '前缀' : '后缀')
}

export function harvestTagLabel(tag) {
  return ({
    fire: '火焰',
    cold: '冰霜',
    lightning: '闪电',
    physical: '物理',
    life: '生命',
    defences: '防御',
    chaos: '混沌',
    attack: '攻击',
    caster: '施法',
    speed: '速度',
    critical: '暴击',
    minion: '召唤生物',
    elemental: '元素',
    attribute: '属性',
    mana: '魔力',
    drop: '掉落'
  })[tag] || tag
}

export function formatInfluences(values = []) {
  return values.map((entry) => INFLUENCE_LABELS[entry] || sourceLabel({ source: entry })).join(' + ') || '无'
}

export function affixText(affix) {
  return affix?.displayText || affix?.rolledText || affix?.text || affix?.displayName || affix?.name || '未知词缀'
}

export function affixKey(affix, index = '') {
  const values = Array.isArray(affix?.rolledValues) ? affix.rolledValues.join(',') : ''
  const id = affix?.tierId || affix?.optionId || affix?.modifierId || affix?.text || 'affix'
  return `${id}:${values}:${affix?.fractured ? 'f' : ''}:${affix?.veiled ? 'v' : ''}:${index}`
}

export function formatCosts(costs = []) {
  return costs.length ? costs.map((entry) => `${entry.amount}×${entry.resourceName}`).join(' + ') : '无'
}

export function formatBaseDefences(entries = []) {
  return entries.map((entry) => `${entry.label} ${(entry.values || []).join('—')}`).join(' / ') || '无'
}

export function eldritchSourceLabel(source) {
  return source === 'exarch' ? '焚界者' : source === 'eater' ? '灭界者' : '无'
}

export function formatPercent(value) {
  return `${(Number(value || 0) * 100).toFixed(0)}%`
}

export function formatDate(value) {
  return value ? new Date(value).toLocaleString('zh-CN') : '暂无更新时间'
}

export function formatShortTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function resourceCategoryKey(resourceId = '') {
  const id = String(resourceId || '')
  if (id.startsWith('base:')) return 'base'
  if (id.startsWith('resource:recombinator:')) return 'recombinator'
  if (id.startsWith('essence:')) return 'essence'
  if (id.startsWith('fossil:') || id.startsWith('resonator:')) return 'fossil'
  if (id.startsWith('harvest:') || id.startsWith('lifeforce:') || id.includes('lifeforce') || id.includes('blossom') || id.includes('crystallised')) return 'harvest'
  if (id.startsWith('eldritch:') || id.includes('eldritch-') || id.includes('orb-of-conflict')) return 'eldritch'
  if (id.startsWith('influence:') || id.startsWith('veiled:') || id.includes('crusader-') || id.includes('redeemer-') || id.includes('hunter-') || id.includes('warlord-') || id.includes('dominance') || id.includes('awakeners') || id.includes('veiled-')) return 'influence-veiled'
  if (id.startsWith('beast:')) return 'beast'
  if (id.includes('catalyst-')) return 'catalyst'
  if (id.includes('tainted-')) return 'tainted'
  if (id.startsWith('currency:')) return 'currency'
  return 'other'
}

export const RESOURCE_CATEGORY_META = Object.freeze([
  { id: 'currency', label: '基础通货' },
  { id: 'catalyst', label: '催化剂' },
  { id: 'tainted', label: '污秽通货' },
  { id: 'essence', label: '精华' },
  { id: 'fossil', label: '化石与共振器' },
  { id: 'harvest', label: '花园命能' },
  { id: 'eldritch', label: '古灵通货' },
  { id: 'influence-veiled', label: '势力与加密' },
  { id: 'beast', label: '野兽配方' },
  { id: 'recombinator', label: '君锋镇重铸台' },
  { id: 'base', label: '起手底材' },
  { id: 'other', label: '其他消耗' }
])

export const ITEM_CLASS_LABELS_CN = Object.freeze({
  Claw: '爪',
  Dagger: '匕首',
  RuneDagger: '符文匕首',
  Wand: '法杖',
  OneHandSword: '单手剑',
  ThrustingOneHandSword: '细剑',
  OneHandAxe: '单手斧',
  OneHandMace: '单手锤',
  Sceptre: '短杖',
  Bow: '弓',
  Staff: '长杖',
  Warstaff: '征战长杖',
  TwoHandSword: '双手剑',
  TwoHandAxe: '双手斧',
  TwoHandMace: '双手锤',
  BodyArmour: '胸甲',
  Helmet: '头盔',
  Gloves: '手套',
  Boots: '鞋子',
  Shield: '盾牌',
  Quiver: '箭袋',
  Amulet: '项链',
  Ring: '戒指',
  Belt: '腰带',
  Jewel: '珠宝',
  AbyssJewel: '深渊珠宝',
  UtilityFlask: '功能药剂',
  LifeFlask: '生命药剂',
  ManaFlask: '魔力药剂',
  HybridFlask: '复合药剂'
})

export function itemClassLabel(itemClass) {
  return ITEM_CLASS_LABELS_CN[itemClass] || itemClass || '装备'
}

export function formatChaosAmount(chaosValue) {
  const num = Number(chaosValue)
  if (!Number.isFinite(num)) return '—'
  if (num === 0) return '0 C'
  if (Math.abs(num) >= 1000) return `${Math.round(num).toLocaleString('zh-CN')} C`
  if (Math.abs(num) >= 10) return `${num.toFixed(1).replace(/\.0$/, '')} C`
  if (Math.abs(num) >= 1) return `${num.toFixed(2).replace(/\.?0+$/, '')} C`
  return `${num.toFixed(3).replace(/\.?0+$/, '')} C`
}

export function formatDivineAmount(divineValue) {
  const num = Number(divineValue)
  if (!Number.isFinite(num)) return '—'
  if (num === 0) return '0 D'
  if (Math.abs(num) >= 100) return `${num.toFixed(1).replace(/\.0$/, '')} D`
  if (Math.abs(num) >= 1) return `${num.toFixed(2).replace(/\.?0+$/, '')} D`
  return `${num.toFixed(2).replace(/\.?0+$/, '')} D`
}

export function formatCurrencyDual(chaosValue, dcRate = 180, { preferDivineThreshold = 0.5 } = {}) {
  const chaos = Number(chaosValue)
  if (!Number.isFinite(chaos)) return '—'
  if (chaos === 0) return '0 C'
  const rate = Number(dcRate) > 0 ? Number(dcRate) : 0
  if (!(rate > 0)) return formatChaosAmount(chaos)
  const div = chaos / rate
  if (Math.abs(div) >= preferDivineThreshold) {
    return `${formatDivineAmount(div)}（≈ ${formatChaosAmount(chaos)}）`
  }
  return `${formatChaosAmount(chaos)}（≈ ${div.toFixed(2)} D）`
}

export function formatPrimaryPrice(chaosValue, dcRate = 180) {
  const chaos = Number(chaosValue)
  if (!Number.isFinite(chaos)) return '—'
  if (chaos === 0) return '0 C'
  const rate = Number(dcRate) > 0 ? Number(dcRate) : 0
  if (rate > 0 && Math.abs(chaos / rate) >= 0.8) {
    return formatDivineAmount(chaos / rate)
  }
  return formatChaosAmount(chaos)
}

export function formatStageHitRate(probability) {
  const p = Number(probability)
  if (!Number.isFinite(p) || p <= 0) return '—'
  const pct = p * 100
  if (pct >= 99.95) return '100%'
  if (pct >= 10) return `${pct.toFixed(1).replace(/\.0$/, '')}%`
  if (pct >= 1) return `${pct.toFixed(2).replace(/\.?0+$/, '')}%`
  if (pct >= 0.05) return `${pct.toFixed(3).replace(/\.?0+$/, '')}%`
  return `${pct.toExponential(2)}%`
}

export function formatExpectedTries(attempts) {
  const n = Number(attempts)
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (Math.abs(n - 1) < 1e-3) return '1 次'
  if (n >= 100) return `${Math.round(n).toLocaleString('zh-CN')} 次`
  if (n >= 10) return `${n.toFixed(1).replace(/\.0$/, '')} 次`
  return `${n.toFixed(2).replace(/\.?0+$/, '')} 次`
}

export function formatExpectedQuantity(amount) {
  const n = Number(amount)
  if (!Number.isFinite(n)) return '—'
  if (Math.abs(n - Math.round(n)) < 1e-3) return Math.round(n).toLocaleString('zh-CN')
  if (n >= 100) return Math.round(n).toLocaleString('zh-CN')
  if (n >= 10) return n.toFixed(1).replace(/\.0$/, '')
  return n.toFixed(2).replace(/\.?0+$/, '')
}

const CJK_CLAUSE_END_RE = /(?:提高|扩大|加快|降低|缩短|减少|加成|上限|回复|穿透|吸取|再生|保留|效果|几率|速度|伤害|抗性|护甲|闪避|护盾|魔力|生命|等级|暴击率|暴击伤害|压制率)\s+[+-]?#(?!\d)%?\s+(?=[\u4e00-\u9fff])/g

export function cleanCraftDisplayText(rawText = '') {
  const input = String(rawText ?? '').trim()
  if (!input || !input.includes('#')) return input

  return input
    // Remove numeric range placeholders such as (#—#), # - #, # to # (never touching #1, #2 rank tags)
    .replace(/(?:\(\s*)?[+-]?#(?!\d)\s*(?:[—–~-]|to)\s*[+-]?#(?!\d)(?:\s*\))?%?/gi, ' ')
    // Separate adjacent CJK stat clauses joined by a raw # placeholder
    .replace(CJK_CLAUSE_END_RE, (match) => {
      const head = match.replace(/\s+[+-]?#(?!\d)%?\s+$/, '')
      return `${head} · `
    })
    // Strip remaining standalone +#%, -#%, #%, +# or # placeholders (preserving #1, #2...)
    .replace(/[+-]?#(?!\d)%?/g, '')
    // Clean up redundant spaces inside brackets and between words
    .replace(/([【（[(])\s+/g, '$1')
    .replace(/\s+([】）\])])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const CIRCLED_STEP_MARKER_RE = /[①②③④⑤⑥⑦⑧⑨⑩]/

/**
 * 将包含 ①②③… 分步编号或显式换行符的阶段说明拆分为结构化分行列表，
 * 避免多步操作说明堆成一整段难以阅读。
 */
export function splitStageStepLines(rawText = '') {
  const raw = String(rawText ?? '').trim()
  if (!raw) return { lead: '', steps: [], plain: '' }

  // Preserve explicit newlines while cleaning each line separately
  if (CIRCLED_STEP_MARKER_RE.test(raw)) {
    const cleaned = cleanCraftDisplayText(raw.replace(/\r?\n/g, ' '))
    const segments = cleaned.split(/(?=[①②③④⑤⑥⑦⑧⑨⑩])/)
    let lead = ''
    const steps = []
    for (const seg of segments) {
      const trimmed = seg.trim()
      if (!trimmed) continue
      if (CIRCLED_STEP_MARKER_RE.test(trimmed[0])) {
        const marker = trimmed[0]
        const text = trimmed
          .slice(1)
          .trim()
          .replace(/[；;]+$/, '')
          .trim()
        if (text) steps.push({ marker, text })
      } else {
        lead = trimmed.replace(/[；;]+$/, '').trim()
      }
    }
    if (steps.length >= 2 || (steps.length === 1 && lead)) {
      return { lead, steps, plain: cleaned }
    }
    return { lead: '', steps: [], plain: cleaned }
  }

  if (raw.includes('\n')) {
    const lines = raw
      .split(/\r?\n/)
      .map((line) => cleanCraftDisplayText(line))
      .filter(Boolean)
    if (lines.length >= 2) {
      return {
        lead: '',
        steps: lines.map((text) => ({ marker: '', text })),
        plain: lines.join('\n')
      }
    }
  }

  const plain = cleanCraftDisplayText(raw)
  return { lead: '', steps: [], plain }
}

export function derivePlanStepSummaryRows(plan = {}) {
  const stages = Array.isArray(plan?.stages) ? plan.stages : []
  if (stages.length > 0) {
    return stages.map((stage, idx) => {
      const stepNumber = Number(stage?.stageIndex) > 0 ? Number(stage.stageIndex) : (idx + 1)
      const rawTitle = cleanCraftDisplayText(stage?.title || '')
        .replace(/^阶段\s*\d+\s*[：:]\s*/, '')
        .trim()
      const rawMethod = cleanCraftDisplayText(stage?.methodLabel || '')
      const rawSummary = cleanCraftDisplayText(stage?.actionSummary || '')
      const actionLabel = rawMethod || rawTitle || rawSummary || `步骤 ${stepNumber}`
      const phaseLabel = rawMethod && rawTitle && rawTitle !== rawMethod ? rawTitle : ''
      const hitProb = Number(stage?.hitProbability)
      const attempts = Number(stage?.expectedAttempts)
      const isDeterministic = !(hitProb > 0 && hitProb < 0.9995) && !(attempts > 1.005)
      return {
        key: String(stage?.stageId || `step-${stepNumber}-${idx}`),
        stepNumber,
        phaseLabel,
        actionLabel,
        expectedChaos: Number.isFinite(Number(stage?.expectedChaos)) ? Number(stage.expectedChaos) : null,
        hitProbability: Number.isFinite(hitProb) && hitProb > 0 ? hitProb : null,
        expectedAttempts: Number.isFinite(attempts) && attempts > 0 ? attempts : null,
        isDeterministic
      }
    })
  }

  const rawName = String(plan?.name || '').trim()
  if (!rawName) return []
  return rawName
    .split(/\s*(?:→|->)\s*/)
    .map((part) => cleanCraftDisplayText(part))
    .filter(Boolean)
    .map((segment, idx) => ({
      key: `name-step-${idx + 1}`,
      stepNumber: idx + 1,
      phaseLabel: '',
      actionLabel: segment,
      expectedChaos: null,
      hitProbability: null,
      expectedAttempts: null,
      isDeterministic: true
    }))
}

export function formatStartingVariantLabel(variant) {
  if (!variant) return '普通白底'
  if (typeof variant === 'string') {
    if (variant === 'normal' || variant === 'clean') return '普通白底'
    return cleanCraftDisplayText(variant)
  }
  const label = variant.label || variant.summary || variant.displayName
  if (label) return cleanCraftDisplayText(label)
  if (variant.kind === 'fractured') {
    return variant.fracturedAffixName
      ? `现成破裂底（${cleanCraftDisplayText(variant.fracturedAffixName)}）`
      : '破裂起手底材'
  }
  if (variant.kind === 'self-fracture' || variant.selfFracture) {
    return '白底 + 1/4 破溃宝珠自敲破裂'
  }
  if (variant.kind === 'influenced') {
    const inf = formatInfluences(variant.influences || [])
    return inf !== '无' ? `势力底（${inf}）` : '势力起手底材'
  }
  if (variant.kind === 'synthesized') return '追忆隐式底材'
  return '普通白底'
}

export function formatValueModeBracketLabel(bracket, fallbackIlvl = null) {
  if (!bracket && !(Number(fallbackIlvl) > 0)) return ''
  const min = Math.trunc(Number(bracket?.min ?? bracket?.itemLevel ?? fallbackIlvl) || 0)
  const max = Math.trunc(Number(bracket?.max ?? bracket?.itemLevel ?? fallbackIlvl) || 0)
  if (bracket?.isOriginal) {
    return `iLvl ${max || min}（原物等）`
  }
  if (min > 0 && max > min) {
    return `iLvl ${min}~${max}`
  }
  return `iLvl ${max || min}`
}

export function priceSourceLabel(source = '') {
  const key = String(source || '').toLowerCase()
  if (key === 'override' || key === 'base-override' || key === 'manual') return '手动覆盖'
  if (key === 'fixed-chaos' || key === 'fixed') return '基准混沌'
  if (key === 'snapshot') return '行情快照'
  if (key.includes('ninja')) return 'poe.ninja'
  if (key.includes('official-trade')) return '官方市集实时行情'
  if (key.includes('cn-price-db:crowdsourced')) return '国服众包行情'
  if (key.includes('cn-price-db:beast')) return '价格库野兽行情'
  if (key.includes('cn-price-db') || key.includes('faustus')) return '浮士德行情'
  if (key === 'market-empty') return '市集无挂单(估)'
  if (key === 'market-rate-limited') return '市集限流(估)'
  if (key === 'market-unavailable') return '底材暂缺(估)'
  if (key.includes('market') || key.includes('instant')) return '市集一口价'
  if (key === 'vendor-fallback') return '参考回退价'
  if (key.includes('fallback') || key.includes('default')) return '估算兜底'
  if (key.includes('remote')) return '实时行情'
  return source || '行情'
}
