import { CATALYST_LABELS, displayedCatalystEntry } from './catalystRules.js'

const ARMOUR_LABEL_RE = /^(?:护甲|Armour)$/i
const EVASION_LABEL_RE = /^(?:闪避值?|Evasion(?: Rating)?)$/i
const ES_LABEL_RE = /^(?:能量护盾|Energy Shield)$/i
const WARD_LABEL_RE = /^(?:结界|Ward)$/i
const PHYS_LABEL_RE = /^(?:物理伤害|Physical Damage)$/i
const CRIT_LABEL_RE = /^(?:(?:攻击)?暴击率|Critical Strike Chance)$/i
const APS_LABEL_RE = /^(?:每秒攻击次数|Attacks per Second)$/i
const BLOCK_LABEL_RE = /^(?:格挡几率|Chance to Block)$/i

const NON_LOCAL_CN_RE = /若你|期间|近期|击杀|暴击时|敌人|敌方|怪物|召唤生物|图腾|陷阱|地雷|光环|辅助|插槽|全局|盾牌|每\s*\d|法术|持续|额外|转换|转化|充能|复原|恢复|回复|再生|偷取|减免|视为|视作|伤害的|无视|照亮|致盲|中毒|流血|点燃|冰冻|感电|攻击技能|武器击中|双持|持盾/
const NON_LOCAL_EN_RE = /\b(?:if you|while|when|recently|on kill|on hit|against|enemies|enemy|minions?|totems?|traps?|mines?|auras?|socketed|global|from equipped shield|per \d|to spells|spell |over time|as extra|converted to|recharge|restoration|recovery|regenerate|leech|reduction|ignore|light radius|during|trigger|chance to|dual wielding|while holding a shield|with attacks)\b/i

const ELEMENT_META = Object.freeze({
  fire: { zh: '火焰', en: 'Fire', color: 'fire' },
  cold: { zh: '冰霜', en: 'Cold', color: 'cold' },
  lightning: { zh: '闪电', en: 'Lightning', color: 'lightning' },
  chaos: { zh: '混沌', en: 'Chaos', color: 'chaos' }
})

function finite(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function roundTo2(value) {
  return Math.round(value * 100) / 100
}

function detectLocale(base, state, explicitLocale) {
  if (explicitLocale === 'en' || explicitLocale === 'zh-CN') return explicitLocale
  const probe = [
    ...(state?.baseStats ?? []).map((entry) => entry?.label || entry?.text || ''),
    ...(base?.baseStats ?? []).map((entry) => entry?.label || entry?.text || ''),
    base?.displayName || base?.name || ''
  ].join(' ')
  return /[\u4e00-\u9fff]/.test(probe) ? 'zh-CN' : 'en'
}

function parseCnDefenceSubjects(subjectText) {
  const cleaned = String(subjectText || '').replace(/\s+/g, '')
  const parts = cleaned.split(/[与和、，,]+/).filter(Boolean)
  if (!parts.length) return []
  const keys = new Set()
  for (const part of parts) {
    if (/^护甲值?$/.test(part)) keys.add('armour')
    else if (/^闪避值?$/.test(part)) keys.add('evasion')
    else if (/^(?:最大)?能量护盾$/.test(part)) keys.add('energyShield')
    else if (/^结界$/.test(part)) keys.add('ward')
    else return []
  }
  return [...keys]
}

function parseEnDefenceSubjects(subjectText) {
  const cleaned = String(subjectText || '').trim().replace(/\s+/g, ' ')
  const parts = cleaned.split(/\s*(?:,|and)\s*/i).map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return []
  const keys = new Set()
  for (const part of parts) {
    if (/^Armour$/i.test(part)) keys.add('armour')
    else if (/^Evasion(?: Rating)?$/i.test(part)) keys.add('evasion')
    else if (/^(?:maximum )?Energy Shield$/i.test(part)) keys.add('energyShield')
    else if (/^Ward$/i.test(part)) keys.add('ward')
    else return []
  }
  return [...keys]
}

function isNonLocalLine(line) {
  return NON_LOCAL_CN_RE.test(line) || NON_LOCAL_EN_RE.test(line)
}

function extractLinesFromEntries(entries = []) {
  const lines = []
  for (const entry of entries) {
    if (!entry) continue
    const raw = typeof entry === 'string'
      ? entry
      : (entry.rolledText || entry.displayText || entry.text || '')
    for (const part of String(raw).split(/\r?\n/)) {
      const trimmed = part.trim()
      if (trimmed) lines.push(trimmed)
    }
  }
  return lines
}

function createEmptyLocalModifiers() {
  return {
    armour: { flat: 0, increasedPct: 0 },
    evasion: { flat: 0, increasedPct: 0 },
    energyShield: { flat: 0, increasedPct: 0 },
    ward: { flat: 0, increasedPct: 0 },
    physical: { flatMin: 0, flatMax: 0, increasedPct: 0 },
    fire: { flatMin: 0, flatMax: 0 },
    cold: { flatMin: 0, flatMax: 0 },
    lightning: { flatMin: 0, flatMax: 0 },
    chaos: { flatMin: 0, flatMax: 0 },
    crit: { flat: 0, increasedPct: 0 },
    attackSpeed: { increasedPct: 0 },
    block: { flat: 0 },
    reducedAttributeRequirementsPct: 0
  }
}

export function parseLocalStatModifiers(entries = [], qualityType = 'none') {
  const totals = createEmptyLocalModifiers()
  const lines = extractLinesFromEntries(entries)

  for (const line of lines) {
    // Attribute requirement reduction applies on all item types
    let reqMatch = line.match(/^(?:该装备的)?属性需求降低\s*(\d+(?:\.\d+)?)%$/)
      || line.match(/^(\d+(?:\.\d+)?)%\s+reduced\s+Attribute\s+Requirements$/i)
    if (reqMatch) {
      totals.reducedAttributeRequirementsPct += finite(reqMatch[1])
      continue
    }

    if (qualityType !== 'armour' && qualityType !== 'weapon') continue
    if (isNonLocalLine(line)) continue

    if (qualityType === 'armour') {
      let match = line.match(/^\+?(\d+(?:\.\d+)?)\s*(?:点)?\s*护甲(?:值)?$/)
        || line.match(/^护甲(?:值)?\s*\+(\d+(?:\.\d+)?)$/)
        || line.match(/^\+?(\d+(?:\.\d+)?)\s+to\s+Armour$/i)
      if (match) { totals.armour.flat += finite(match[1]); continue }

      match = line.match(/^\+?(\d+(?:\.\d+)?)\s*(?:点)?\s*闪避值?$/)
        || line.match(/^闪避值?\s*\+(\d+(?:\.\d+)?)$/)
        || line.match(/^\+?(\d+(?:\.\d+)?)\s+to\s+Evasion Rating$/i)
      if (match) { totals.evasion.flat += finite(match[1]); continue }

      match = line.match(/^\+?(\d+(?:\.\d+)?)\s*(?:点)?\s*(?:最大)?能量护盾$/)
        || line.match(/^(?:最大)?能量护盾\s*\+(\d+(?:\.\d+)?)$/)
        || line.match(/^\+?(\d+(?:\.\d+)?)\s+to\s+maximum\s+Energy Shield$/i)
      if (match) { totals.energyShield.flat += finite(match[1]); continue }

      match = line.match(/^\+?(\d+(?:\.\d+)?)\s*(?:点)?\s*结界$/)
        || line.match(/^结界\s*\+(\d+(?:\.\d+)?)$/)
        || line.match(/^\+?(\d+(?:\.\d+)?)\s+to\s+Ward$/i)
      if (match) { totals.ward.flat += finite(match[1]); continue }

      match = line.match(/^(?:该装备的)?(.+?)(?:提高|增加)\s*(\d+(?:\.\d+)?)%$/)
      if (match) {
        const subjects = parseCnDefenceSubjects(match[1])
        if (subjects.length) {
          const pct = finite(match[2])
          subjects.forEach((key) => { totals[key].increasedPct += pct })
          continue
        }
      }

      match = line.match(/^(\d+(?:\.\d+)?)%\s+increased\s+(.+)$/i)
      if (match) {
        const subjects = parseEnDefenceSubjects(match[2])
        if (subjects.length) {
          const pct = finite(match[1])
          subjects.forEach((key) => { totals[key].increasedPct += pct })
          continue
        }
      }

      match = line.match(/^\+?(\d+(?:\.\d+)?)%\s*(?:攻击)?格挡(?:几率|率)$/)
        || line.match(/^(?:攻击)?格挡(?:几率|率)\s*\+(\d+(?:\.\d+)?)%$/)
        || line.match(/^\+(\d+(?:\.\d+)?)%\s+Chance\s+to\s+Block$/i)
      if (match) {
        totals.block.flat += finite(match[1])
        continue
      }
    }

    if (qualityType === 'weapon') {
      let match = line.match(/^(?:该装备的|该武器的)?物理伤害(?:提高|增加)\s*(\d+(?:\.\d+)?)%$/)
        || line.match(/^(\d+(?:\.\d+)?)%\s+increased\s+Physical Damage$/i)
      if (match) { totals.physical.increasedPct += finite(match[1]); continue }

      match = line.match(/^(?:该装备|该武器)?附加\s*(\d+(?:\.\d+)?)\s*(?:[-–—~]|到|至)\s*(\d+(?:\.\d+)?)\s*(?:点)?(?:基础)?(物理|火焰|冰霜|闪电|混沌)伤害$/)
      if (match) {
        const min = finite(match[1])
        const max = finite(match[2])
        const kindMap = { 物理: 'physical', 火焰: 'fire', 冰霜: 'cold', 闪电: 'lightning', 混沌: 'chaos' }
        const target = totals[kindMap[match[3]]]
        if (target) { target.flatMin += min; target.flatMax += max }
        continue
      }

      match = line.match(/^Adds\s+(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)\s+(Physical|Fire|Cold|Lightning|Chaos)\s+Damage$/i)
      if (match) {
        const min = finite(match[1])
        const max = finite(match[2])
        const target = totals[match[3].toLowerCase()]
        if (target) { target.flatMin += min; target.flatMax += max }
        continue
      }

      match = line.match(/^(?:该装备的|该武器的)?攻击速度(?:加快|提高|增加)\s*(\d+(?:\.\d+)?)%$/)
        || line.match(/^(\d+(?:\.\d+)?)%\s+increased\s+Attack Speed$/i)
      if (match) { totals.attackSpeed.increasedPct += finite(match[1]); continue }

      match = line.match(/^(?:该装备的|该武器的)?(?:攻击)?暴击率(?:提高|增加)\s*(\d+(?:\.\d+)?)%$/)
        || line.match(/^(\d+(?:\.\d+)?)%\s+increased\s+Critical Strike Chance$/i)
      if (match) { totals.crit.increasedPct += finite(match[1]); continue }

      match = line.match(/^(?:该装备的|该武器的)?(?:基础)?(?:攻击)?暴击率\s*\+(\d+(?:\.\d+)?)%$/)
        || line.match(/^\+(\d+(?:\.\d+)?)%\s*(?:该装备的|该武器的)?(?:基础)?(?:攻击)?暴击率$/)
        || line.match(/^\+(\d+(?:\.\d+)?)%\s+to\s+Critical Strike Chance$/i)
      if (match) { totals.crit.flat += finite(match[1]); continue }
    }
  }

  return totals
}

function lookupAffixRequiredLevel(affix, dataset) {
  if (Number.isFinite(Number(affix?.requiredLevel)) && Number(affix.requiredLevel) > 0) {
    return Number(affix.requiredLevel)
  }
  if (!dataset || !affix) return 0
  const modifiers = dataset.modifiers ?? []
  const modifier = modifiers.find((entry) => entry.id === affix.modifierId || entry.goalId === affix.goalId)
  if (!modifier) return 0
  if (affix.source === 'crafted') {
    const option = (modifier.craftedOptions ?? []).find((entry) => entry.optionId === affix.optionId || entry.id === affix.tierId)
    if (option && Number.isFinite(Number(option.requiredLevel))) return Number(option.requiredLevel)
  }
  const tier = (modifier.tiers ?? []).find((entry) => entry.id === affix.tierId)
  return tier && Number.isFinite(Number(tier.requiredLevel)) ? Number(tier.requiredLevel) : 0
}

export function computeCatalystEntry(entry, catalystQuality) {
  if (!entry) return null
  return displayedCatalystEntry(entry, catalystQuality)
}

export function computeCatalystDisplay(state) {
  const quality = state?.catalystQuality ?? { type: null, amount: 0 }
  const type = quality.type || null
  const amount = Math.max(0, finite(quality.amount))
  const mapEntry = (entry) => displayedCatalystEntry(entry, quality)
  return {
    type,
    label: type ? (CATALYST_LABELS[type] || type) : '',
    amount,
    baseImplicits: (state?.baseImplicits ?? []).map(mapEntry),
    prefixes: (state?.prefixes ?? []).map(mapEntry),
    suffixes: (state?.suffixes ?? []).map(mapEntry),
    eldritchImplicits: {
      exarch: state?.eldritchImplicits?.exarch ? mapEntry(state.eldritchImplicits.exarch) : null,
      eater: state?.eldritchImplicits?.eater ? mapEntry(state.eldritchImplicits.eater) : null
    },
    vaalImplicit: state?.vaalImplicit ? mapEntry(state.vaalImplicit) : null
  }
}

function classifyBaseStat(entry) {
  const label = String(entry?.label || '')
  if (ARMOUR_LABEL_RE.test(label)) return 'armour'
  if (EVASION_LABEL_RE.test(label)) return 'evasion'
  if (ES_LABEL_RE.test(label)) return 'energyShield'
  if (WARD_LABEL_RE.test(label)) return 'ward'
  if (PHYS_LABEL_RE.test(label)) return 'physicalDamage'
  if (CRIT_LABEL_RE.test(label)) return 'criticalStrikeChance'
  if (APS_LABEL_RE.test(label)) return 'attacksPerSecond'
  if (BLOCK_LABEL_RE.test(label)) return 'block'
  return 'other'
}

function baseStatNumbers(entry) {
  if (Array.isArray(entry?.rolledValues) && entry.rolledValues.length) {
    return entry.rolledValues.map((value) => finite(value))
  }
  if (Array.isArray(entry?.values) && entry.values.length) {
    return entry.values.map((range) => finite(range?.min))
  }
  return [...String(entry?.rolledText || entry?.text || '').matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => finite(m[0]))
}

function localizedLabel(locale, zh, en) {
  return locale === 'en' ? en : zh
}

export function computeItemDisplayStats(state, base = {}, options = {}) {
  const locale = detectLocale(base, state, options.locale)
  const qualityType = base?.qualityType || 'none'
  const quality = Math.max(0, finite(state?.quality))
  const qualityOverridden = Boolean(String(state?.qualityEffect || '').trim())
  const effectiveQuality = qualityOverridden ? 0 : quality

  const localSources = [
    ...(state?.baseImplicits ?? []),
    ...(state?.implicits ?? []),
    state?.eldritchImplicits?.exarch,
    state?.eldritchImplicits?.eater,
    state?.vaalImplicit,
    ...(state?.prefixes ?? []),
    ...(state?.suffixes ?? [])
  ].filter(Boolean)

  const local = parseLocalStatModifiers(localSources, qualityType)
  const rawBaseStats = (state?.baseStats?.length ? state.baseStats : base?.baseStats) ?? []

  const stats = []
  const defences = { armour: null, evasion: null, energyShield: null, ward: null }
  const seenDefenceKeys = new Set()

  let weaponSummary = qualityType === 'weapon' ? {
    physicalDamage: null,
    elementalDamage: { fire: null, cold: null, lightning: null, segments: [] },
    chaosDamage: null,
    criticalStrikeChance: null,
    attacksPerSecond: null,
    dps: { physical: 0, elemental: 0, chaos: 0, total: 0 }
  } : null

  const computeDefence = (key, baseValue, label) => {
    const mod = local[key]
    const totalPct = effectiveQuality + mod.increasedPct
    const value = Math.round((baseValue + mod.flat) * (1 + totalPct / 100))
    const augmented = mod.flat !== 0 || mod.increasedPct !== 0 || (effectiveQuality > 0 && value !== baseValue)
    const detail = { base: baseValue, flat: mod.flat, increasedPct: mod.increasedPct, value, augmented }
    defences[key] = detail
    seenDefenceKeys.add(key)
    stats.push({
      id: key,
      kind: 'defence',
      label,
      values: [value],
      displayValues: [value],
      displayText: String(value),
      augmented,
      color: augmented ? 'augmented' : null
    })
  }

  let elemInserted = false
  const appendElementalAndChaos = () => {
    if (!weaponSummary || elemInserted) return
    elemInserted = true
    const segments = []
    for (const element of ['fire', 'cold', 'lightning']) {
      const { flatMin, flatMax } = local[element]
      if (flatMin > 0 || flatMax > 0) {
        const min = Math.round(flatMin)
        const max = Math.round(flatMax)
        const meta = ELEMENT_META[element]
        weaponSummary.elementalDamage[element] = { min, max, color: meta.color }
        segments.push({
          element,
          label: locale === 'en' ? meta.en : meta.zh,
          min,
          max,
          text: `${min}—${max}`,
          color: meta.color
        })
      }
    }
    weaponSummary.elementalDamage.segments = segments
    if (segments.length) {
      stats.push({
        id: 'elementalDamage',
        kind: 'weapon-elemental',
        label: localizedLabel(locale, '元素伤害', 'Elemental Damage'),
        values: segments.flatMap((segment) => [segment.min, segment.max]),
        displayValues: segments.map((segment) => segment.text),
        displayText: segments.map((segment) => segment.text).join(', '),
        augmented: true,
        color: segments.length === 1 ? segments[0].color : 'elemental',
        segments
      })
    }
    if (local.chaos.flatMin > 0 || local.chaos.flatMax > 0) {
      const min = Math.round(local.chaos.flatMin)
      const max = Math.round(local.chaos.flatMax)
      weaponSummary.chaosDamage = { min, max, color: 'chaos' }
      stats.push({
        id: 'chaosDamage',
        kind: 'weapon-chaos',
        label: localizedLabel(locale, '混沌伤害', 'Chaos Damage'),
        values: [min, max],
        displayValues: [min, max],
        displayText: `${min}—${max}`,
        augmented: true,
        color: 'chaos'
      })
    }
  }

  for (const entry of rawBaseStats) {
    const kind = classifyBaseStat(entry)
    const nums = baseStatNumbers(entry)

    if (qualityType === 'armour' && ['armour', 'evasion', 'energyShield', 'ward'].includes(kind)) {
      computeDefence(kind, finite(nums[0]), entry.label)
      continue
    }

    if (qualityType === 'armour' && kind === 'block') {
      const baseVal = finite(nums[0])
      const value = Math.round(baseVal + local.block.flat)
      const augmented = local.block.flat !== 0
      stats.push({
        id: entry.id || 'block',
        kind: 'other',
        label: entry.label,
        values: [value],
        displayValues: [value],
        displayText: `${value}%`,
        augmented,
        color: augmented ? 'augmented' : null
      })
      continue
    }

    if (qualityType === 'weapon' && kind === 'physicalDamage') {
      const baseMin = finite(nums[0])
      const baseMax = finite(nums[1], baseMin)
      const totalPct = effectiveQuality + local.physical.increasedPct
      const min = Math.round((baseMin + local.physical.flatMin) * (1 + totalPct / 100))
      const max = Math.round((baseMax + local.physical.flatMax) * (1 + totalPct / 100))
      const augmented = local.physical.flatMin !== 0 || local.physical.flatMax !== 0 || local.physical.increasedPct !== 0 || (effectiveQuality > 0 && (min !== baseMin || max !== baseMax))
      weaponSummary.physicalDamage = {
        baseMin,
        baseMax,
        flatMin: local.physical.flatMin,
        flatMax: local.physical.flatMax,
        increasedPct: local.physical.increasedPct,
        min,
        max,
        augmented
      }
      stats.push({
        id: 'physicalDamage',
        kind: 'weapon-physical',
        label: entry.label,
        values: [min, max],
        displayValues: [min, max],
        displayText: `${min}—${max}`,
        augmented,
        color: augmented ? 'augmented' : null
      })
      appendElementalAndChaos()
      continue
    }

    if (qualityType === 'weapon' && kind === 'criticalStrikeChance') {
      appendElementalAndChaos()
      const baseVal = finite(nums[0])
      const value = roundTo2((baseVal + local.crit.flat) * (1 + local.crit.increasedPct / 100))
      const augmented = local.crit.flat !== 0 || local.crit.increasedPct !== 0
      const formatted = `${value.toFixed(2)}%`
      weaponSummary.criticalStrikeChance = {
        base: baseVal,
        flat: local.crit.flat,
        increasedPct: local.crit.increasedPct,
        value,
        formatted,
        augmented
      }
      stats.push({
        id: 'criticalStrikeChance',
        kind: 'weapon-crit',
        label: entry.label,
        values: [value],
        displayValues: [formatted],
        displayText: formatted,
        augmented,
        color: augmented ? 'augmented' : null
      })
      continue
    }

    if (qualityType === 'weapon' && kind === 'attacksPerSecond') {
      appendElementalAndChaos()
      const baseVal = finite(nums[0])
      const value = roundTo2(baseVal * (1 + local.attackSpeed.increasedPct / 100))
      const augmented = local.attackSpeed.increasedPct !== 0
      const formatted = value.toFixed(2)
      weaponSummary.attacksPerSecond = {
        base: baseVal,
        increasedPct: local.attackSpeed.increasedPct,
        value,
        formatted,
        augmented
      }
      stats.push({
        id: 'attacksPerSecond',
        kind: 'weapon-aps',
        label: entry.label,
        values: [value],
        displayValues: [formatted],
        displayText: formatted,
        augmented,
        color: augmented ? 'augmented' : null
      })
      continue
    }

    const displayText = nums.length === 2
      ? `${nums[0]}—${nums[1]}`
      : (entry.rolledText && entry.rolledText !== entry.label
        ? entry.rolledText.replace(/^[^:：]+[:：]\s*/, '')
        : nums.join('—'))
    stats.push({
      id: entry.id || kind,
      kind: 'other',
      label: entry.label,
      values: nums,
      displayValues: nums.length ? nums : [displayText],
      displayText: displayText || String(entry.text || ''),
      augmented: false,
      color: null
    })
  }

  // Added local flat defences on armour that did not originally have that defence type
  if (qualityType === 'armour') {
    const extraDefenceDefs = [
      ['armour', localizedLabel(locale, '护甲', 'Armour')],
      ['evasion', localizedLabel(locale, '闪避值', 'Evasion Rating')],
      ['energyShield', localizedLabel(locale, '能量护盾', 'Energy Shield')],
      ['ward', localizedLabel(locale, '结界', 'Ward')]
    ]
    for (const [key, label] of extraDefenceDefs) {
      if (!seenDefenceKeys.has(key) && local[key].flat > 0) {
        computeDefence(key, 0, label)
      }
    }
  }

  // If weapon had no base Physical Damage line (e.g. Energy Blade) but has added elemental/chaos or flat phys
  if (qualityType === 'weapon') {
    if (!weaponSummary.physicalDamage && (local.physical.flatMin > 0 || local.physical.flatMax > 0)) {
      const totalPct = effectiveQuality + local.physical.increasedPct
      const min = Math.round(local.physical.flatMin * (1 + totalPct / 100))
      const max = Math.round(local.physical.flatMax * (1 + totalPct / 100))
      weaponSummary.physicalDamage = {
        baseMin: 0, baseMax: 0,
        flatMin: local.physical.flatMin, flatMax: local.physical.flatMax,
        increasedPct: local.physical.increasedPct, min, max, augmented: true
      }
      stats.unshift({
        id: 'physicalDamage',
        kind: 'weapon-physical',
        label: localizedLabel(locale, '物理伤害', 'Physical Damage'),
        values: [min, max],
        displayValues: [min, max],
        displayText: `${min}—${max}`,
        augmented: true,
        color: 'augmented'
      })
    }
    appendElementalAndChaos()

    const aps = weaponSummary.attacksPerSecond?.value || 0
    const physAvg = weaponSummary.physicalDamage
      ? (weaponSummary.physicalDamage.min + weaponSummary.physicalDamage.max) / 2
      : 0
    const elemAvg = weaponSummary.elementalDamage.segments
      .reduce((sum, segment) => sum + (segment.min + segment.max) / 2, 0)
    const chaosAvg = weaponSummary.chaosDamage
      ? (weaponSummary.chaosDamage.min + weaponSummary.chaosDamage.max) / 2
      : 0

    const pDPS = roundTo2(physAvg * aps)
    const eDPS = roundTo2(elemAvg * aps)
    const cDPS = roundTo2(chaosAvg * aps)
    const totalDPS = roundTo2(pDPS + eDPS + cDPS)
    weaponSummary.dps = { physical: pDPS, elemental: eDPS, chaos: cDPS, total: totalDPS }
  }

  // Dynamic required level & attribute requirements
  const baseReqs = base?.requirements ?? { level: base?.requiredLevel ?? 1, strength: 0, dexterity: 0, intelligence: 0 }
  const baseLevel = Math.max(1, Math.trunc(finite(baseReqs.level ?? base?.requiredLevel, 1)))
  const allAffixes = [...(state?.prefixes ?? []), ...(state?.suffixes ?? [])]
  let maxAffixRequiredLevel = 0
  for (const affix of allAffixes) {
    const reqLvl = lookupAffixRequiredLevel(affix, options.dataset)
    if (reqLvl > maxAffixRequiredLevel) maxAffixRequiredLevel = reqLvl
  }
  const affixDerivedLevel = Math.floor(maxAffixRequiredLevel * 0.8)
  const requiredLevel = Math.max(baseLevel, affixDerivedLevel)

  const attrScale = Math.max(0, 1 - local.reducedAttributeRequirementsPct / 100)
  const strength = Math.max(0, Math.round(finite(baseReqs.strength) * attrScale))
  const dexterity = Math.max(0, Math.round(finite(baseReqs.dexterity) * attrScale))
  const intelligence = Math.max(0, Math.round(finite(baseReqs.intelligence) * attrScale))

  return {
    locale,
    quality,
    effectiveQuality,
    qualityOverridden,
    qualityType,
    baseDefencePercentile: state?.baseDefencePercentile ?? null,
    stats,
    defences,
    weapon: weaponSummary,
    requirements: {
      level: requiredLevel,
      baseLevel,
      levelAugmented: requiredLevel > baseLevel,
      maxAffixRequiredLevel,
      strength,
      dexterity,
      intelligence
    },
    catalyst: computeCatalystDisplay(state)
  }
}
