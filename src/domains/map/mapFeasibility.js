// Pure, bounded, deterministic solver and stat distribution estimator. No game access or automation dependencies.
import { expandMapAffixTermForMatching } from '../../../shared/crossServerMapAffix.js'
import { expandCnMapAffixAliasesForTerm } from '../../../shared/mapAffixCnAliases.js'

export const STAT_LABELS = Object.freeze({
  quantity: '物品数量',
  rarity: '物品稀有度',
  packSize: '怪物群大小',
  atlasDrops: '异界掉落',
  moreMaps: '更多地图',
  moreScarabs: '更多圣甲虫',
  moreThreads: '更多丝线',
  moreCurrency: '更多通货',
  deadmanSulphur: '亡者硫磺',
  alertLevelReduction: '警报等级衰减',
  timeBeforeLockdown: '封锁前的时间',
  maximumAliveReinforcements: '最大存活援军'
})

const KEYS = {
  atlas: ['quantity', 'atlasDrops', 'rarity', 'packSize', 'moreMaps', 'moreScarabs', 'moreThreads', 'moreCurrency'],
  chart: ['quantity', 'rarity', 'packSize', 'deadmanSulphur'],
  heist: ['quantity', 'rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements']
}

const DISPLAY_STAT_KEYS = {
  atlas: ['atlasDrops', 'rarity', 'packSize', 'moreMaps', 'moreThreads', 'moreCurrency'],
  chart: ['quantity', 'rarity', 'packSize', 'deadmanSulphur'],
  heist: ['rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements'],
  heistLegacy: ['quantity', 'rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements'],
  heistInternational: ['rarity', 'alertLevelReduction', 'timeBeforeLockdown', 'maximumAliveReinforcements']
}

const UBER_ONLY_ATLAS_STATS = new Set(['moreMaps', 'moreThreads', 'moreCurrency', 'moreScarabs'])

function statIdsFor(serverId, catalog, kind = 'atlas') {
  const is330 = serverId === 'international' || String(catalog?.gameVersion || '').startsWith('3.30')
  return {
    // 国服 3.29 快照使用 map_item_drop_quantity_+% / moreScarabs，3.30 统一口径改用 atlasDrops / moreThreads；
    // 在 atlas 类别下对 3.29 快照同时输出兼容键，确保双服与旧测试口径一致。
    'map_item_drop_quantity_+%': kind === 'atlas' && !is330
      ? [['quantity', 1], ['atlasDrops', 1]]
      : [['quantity', 1]],
    'map_drop_scaling_+%': [['atlasDrops', 1]],
    'map_item_drop_rarity_+%': [['rarity', 1]],
    'map_pack_size_+%': [['packSize', 1]],
    'map_currency_drop_chance_+%_final_from_uber_mod': [['moreCurrency', 1]],
    'map_scarab_drop_chance_+%_final_from_uber_mod': kind === 'atlas' && !is330
      ? [['moreScarabs', 1], ['moreThreads', 1]]
      : [[is330 ? 'moreThreads' : 'moreScarabs', 1]],
    'map_map_drop_chance_+%_final_from_uber_mod': [['moreMaps', 1]],
    'map_map_item_drop_chance_+%_final_from_uber_mod': [['moreMaps', 1]],
    'map_deepwater_league_resource_found_+%': [['deadmanSulphur', 1]],
    'heist_contract_alert_level_+%_final': [['alertLevelReduction', -1]],
    'heist_contract_lockdown_timer_+%': [['timeBeforeLockdown', 1]],
    'heist_monster_spawner_alive_limit_+%': [['maximumAliveReinforcements', 1]]
  }
}

const termsRaw = list => [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.length > 0))]
const terms = list => [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim().length > 0))]

function shapeMapLine(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([+-]?\d+(?:\.\d+)?)\([+-]?\d+(?:\.\d+)?\s*[—–-]\s*[+-]?\d+(?:\.\d+)?\)/g, '$1')
    .replace(/\(-(\d+(?:\.\d+)?)\s*[—–-]\s*-(\d+(?:\.\d+)?)\)/g, '-#')
    .replace(/\(\+(\d+(?:\.\d+)?)\s*[—–-]\s*\+(\d+(?:\.\d+)?)\)/g, '+#')
    .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
}

function matchMapLine(line, term) {
  if (!term) return false
  if (!term.includes('#')) return line.includes(term)
  const lineShape = shapeMapLine(line)
  const termShape = shapeMapLine(term)
  if (lineShape === termShape) return true
  if (!/(?<![+-])#/.test(termShape)) return false
  const regexSource = termShape
    .split(/([+-]?#)/g)
    .map((part) => (part === '#' ? '[+-]?#' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(`^${regexSource}$`, 'u').test(lineShape)
}

function expandTermWithAliases(term, kind, termAliases = null) {
  const extra = Array.isArray(termAliases?.[term]) ? termAliases[term] : []
  const seeds = [...new Set([term, ...extra].filter(x => typeof x === 'string' && x.length > 0))]
  if (kind !== 'atlas' && kind !== 'heist') {
    return [...new Set(seeds.flatMap(candidate => [candidate, ...expandCnMapAffixAliasesForTerm(candidate)]))]
  }
  return [...new Set(seeds.flatMap(candidate => expandMapAffixTermForMatching(candidate, kind)))]
}

function expandMatchTerms(list, kind, termAliases = null) {
  return [...new Set(list.flatMap(term => expandTermWithAliases(term, kind, termAliases)))]
}

function expandRequiredGroups(list, kind, termAliases = null) {
  return list.map(term => expandTermWithAliases(term, kind, termAliases))
}

function popcountBigInt(value) {
  let v = value
  let count = 0
  while (v > 0n) {
    v &= (v - 1n)
    count += 1
  }
  return count
}

export function normalizeConditions(kind, match = {}, serverId = 'cn', catalog = null) {
  if (!KEYS[kind]) throw new Error('未知洗图类别')
  const isHeist330 = kind === 'heist' && (
    serverId === 'international'
    || String(catalog?.gameVersion || '').startsWith('3.30')
  )
  const validKeys = isHeist330
    ? KEYS.heist.filter(key => key !== 'quantity')
    : KEYS[kind]
  const mandatory = [], optional = []
  for (const key of validKeys) {
    const m = match.mandatoryStats?.[key], o = match.optionalStats?.[key]
    const value = x => {
      const n = Number(x.value)
      if (!Number.isFinite(n) || n < 0) throw new Error('数值条件无效')
      return n
    }
    if (m?.enabled) mandatory.push({ key, value: Math.max(value(m), o?.enabled ? value(o) : 0) })
    else if (o?.enabled) optional.push({ key, value: value(o) })
  }
  const selectedCount = Number(match.selectedCount ?? 1)
  if (!Number.isInteger(selectedCount) || selectedCount < 1) throw new Error('挑选数量无效')
  const requiredMods = terms(match.requiredMods)
  const requiredMode = match.requiredMode === 'atLeast' ? 'atLeast' : 'all'
  const rawRequiredCount = Number(match.requiredCount ?? 1)
  if (!Number.isInteger(rawRequiredCount) || rawRequiredCount < 1) throw new Error('必出词缀数量无效')
  const requiredCount = requiredMods.length === 0
    ? 0
    : requiredMode === 'atLeast'
      ? Math.min(rawRequiredCount, requiredMods.length)
      : requiredMods.length
  return {
    mandatory,
    optional,
    selectedCount,
    blacklist: termsRaw(match.blacklist),
    requiredMods,
    requiredMode,
    requiredCount,
    // 白名单作为最高优先级快捷放行通道，不屏蔽常规条件可行性检查。
    whitelist: terms(match.whitelist),
    listPriority: match.listPriority === 'blacklist' ? 'blacklist' : 'whitelist'
  }
}

function meets(stats, conditions) {
  return conditions.mandatory.every(c => (stats[c.key] ?? 0) >= c.value) &&
    (!conditions.optional.length || conditions.optional.filter(c => (stats[c.key] ?? 0) >= c.value).length >= conditions.selectedCount)
}

function meetsRequiredMask(mask, conditions, allRequiredMask) {
  if (!conditions.requiredMods?.length) return true
  if (conditions.requiredMode === 'atLeast') return popcountBigInt(mask) >= conditions.requiredCount
  return mask === allRequiredMask
}

function canStillMeetRequired(mask, suffixMask, conditions, allRequiredMask) {
  if (!conditions.requiredMods?.length) return true
  const reachable = mask | suffixMask
  if (conditions.requiredMode === 'atLeast') return popcountBigInt(reachable) >= conditions.requiredCount
  return reachable === allRequiredMask
}

function statsOf(mod, statIds) {
  const stats = {}
  let fixed = true
  for (const s of mod.stats || []) {
    if (!Number.isFinite(s.min) || !Number.isFinite(s.max) || s.min > s.max) throw new Error('词缀数值范围无效')
    const mappings = statIds[s.id]
    if (!mappings) continue
    // A varying target needs explicit correlated outcomes; never combine independent maxima.
    if (s.min !== s.max) fixed = false
    for (const [key, sign] of mappings) {
      stats[key] = (stats[key] ?? 0) + (sign < 0 ? s.min : s.max) * sign
    }
  }
  return { stats, fixed }
}

function avgStatsOf(mod, statIds) {
  const stats = {}
  for (const s of mod.stats || []) {
    if (!Number.isFinite(s.min) || !Number.isFinite(s.max) || s.min > s.max) continue
    const mappings = statIds[s.id]
    if (!mappings) continue
    for (const [key, sign] of mappings) {
      stats[key] = (stats[key] ?? 0) + ((s.min + s.max) / 2) * sign
    }
  }
  return stats
}

/** Only one variable range can be expanded without stat-to-text correlation evidence. */
export function expandDescription(lines, limit = 4096) {
  const text = lines.join('\n')
  const ranges = [...text.matchAll(/\((-?\d+)[—–-](-?\d+)\)/g)]
  if (!ranges.length) return /[—–]/.test(text) ? null : [lines]
  if (ranges.length !== 1) return null
  const r = ranges[0], min = Number(r[1]), max = Number(r[2])
  if (max < min || max - min + 1 > limit) return null
  return Array.from({ length: max - min + 1 }, (_, i) => (text.slice(0, r.index) + (min + i) + text.slice(r.index + r[0].length)).split('\n'))
}

function requiredMaskForLines(lines, requiredGroups) {
  if (!requiredGroups.length) return 0n
  let mask = 0n
  for (let idx = 0; idx < requiredGroups.length; idx++) {
    const group = requiredGroups[idx]
    if (lines.some(line => group.some(term => matchMapLine(line, term)))) {
      mask |= (1n << BigInt(idx))
    }
  }
  return mask
}

function modOptions(mod, blacklist, requiredGroups, statIds) {
  const matches = (lines, list) => lines.some(line => list.some(term => matchMapLine(line, term)))
  const outcomes = mod.outcomes
  if (outcomes) {
    return {
      options: outcomes
        .filter(o => !matches(o.lines, blacklist))
        .map(o => ({ stats: o.stats, reqMask: requiredMaskForLines(o.lines, requiredGroups) })),
      unknown: false
    }
  }
  const { stats, fixed } = statsOf(mod, statIds)
  const allTerms = [...blacklist, ...requiredGroups.flat()]
  const numericTerms = allTerms.some(x => /\d/.test(x))
  // Non-numeric terms must match a literal segment or numeric template (#), never across a concrete value range.
  const lines = numericTerms ? expandDescription(mod.lines) : [mod.lines]
  if (!lines || !fixed) return { options: [], unknown: true }
  const options = []
  for (const rendered of lines) {
    if (!matches(rendered, blacklist)) {
      options.push({ stats, reqMask: requiredMaskForLines(rendered, requiredGroups) })
    }
  }
  return { options, unknown: false }
}

function plus(a, b) {
  const result = { ...a }
  for (const [k, v] of Object.entries(b)) result[k] = (result[k] ?? 0) + v
  return result
}

function validStats(stats) { return stats && Object.values(stats).every(v => Number.isFinite(v)) }

export function searchPool(pool, conditions, budget, forceSix = false, statIds = statIdsFor('cn', null, pool?.kind || 'atlas'), termAliases = null) {
  if (!pool.complete || !Array.isArray(pool.mods) || !pool.mods.length) return { state: 'unknown', reasons: ['词缀池不完整'] }
  let unknown = false
  const candidates = [], seen = new Set()
  const consumedTags = new Set(pool.mods.flatMap(m => [...(m.spawnWeights || []), ...(m.generationWeights || [])].map(w => w.tag)))
  const producedTags = new Set(pool.mods.flatMap(m => m.addsTags || []))
  const requested = [...new Set([...conditions.mandatory, ...conditions.optional].map(c => c.key))]
  const blacklist = expandMatchTerms(conditions.blacklist || [], pool.kind, termAliases)
  const requiredMods = conditions.requiredMods || []
  const requiredGroups = expandRequiredGroups(requiredMods, pool.kind, termAliases)
  const allRequiredMask = requiredGroups.length ? ((1n << BigInt(requiredGroups.length)) - 1n) : 0n
  for (const mod of pool.mods) {
    if (!['prefix', 'suffix'].includes(mod.side) || !mod.id || !mod.groups?.length || !mod.lines?.length || !Number.isFinite(mod.level)) return { state: 'unknown', reasons: ['缺少词缀身份、互斥组或描述'] }
    if (mod.level > pool.maxLevel) continue
    if (mod.generationWeights?.length || mod.addsTags?.some(tag => consumedTags.has(tag)) || mod.spawnWeights?.some(w => producedTags.has(w.tag))) {
      // Dynamic generation dependencies require an ordered generator, not a combination proof.
      unknown = true
      continue
    }
    const result = modOptions(mod, blacklist, requiredGroups, statIds)
    unknown ||= result.unknown
    for (const option of result.options) {
      if (!validStats(option.stats)) return { state: 'unknown', reasons: ['词缀贡献数据无效'] }
      const stats = Object.fromEntries(requested.map(k => [k, option.stats[k] ?? 0]))
      const key = JSON.stringify([mod.side, [...mod.groups].sort(), stats, option.reqMask.toString()])
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ ...mod, stats, reqMask: option.reqMask, reqPop: popcountBigInt(option.reqMask) })
    }
  }
  candidates.sort((a, b) => b.reqPop - a.reqPop || requested.reduce((n, k) => n + b.stats[k] - a.stats[k], 0) || a.id.localeCompare(b.id))
  const suffixMasks = new Array(candidates.length + 1).fill(0n)
  for (let i = candidates.length - 1; i >= 0; i--) {
    suffixMasks[i] = suffixMasks[i + 1] | candidates[i].reqMask
  }
  const limits = { prefix: pool.prefixLimit, suffix: pool.suffixLimit }
  const counts = forceSix ? pool.counts?.filter(n => n === 6) : pool.counts
  if (!counts?.length || Object.values(limits).some(v => !Number.isInteger(v) || v < 0 || v > 3) || counts.some(n => !Number.isInteger(n) || n < 1 || n > 6)) return { state: 'unknown', reasons: ['缺少合法词缀数量规则'] }
  const maxCount = Math.max(...counts)
  const initial = pool.baseStats || {}
  if (!validStats(initial)) return { state: 'unknown', reasons: ['缺少底子属性修正规则'] }
  const upper = (start, used, current) => {
    const result = { ...current }
    for (const k of requested) {
      for (const side of ['prefix', 'suffix']) {
        const values = candidates.slice(start).filter(m => m.side === side).map(m => Math.max(0, m.stats[k])).sort((a, b) => b - a)
        result[k] = (result[k] ?? 0) + values.slice(0, limits[side] - used[side]).reduce((a, b) => a + b, 0)
      }
    }
    return result
  }
  const upperBounds = upper(0, { prefix: 0, suffix: 0 }, initial)
  let witness = null, exhausted = false
  function visit(start, used, groups, ids, stats, reqMask) {
    if (--budget.remaining < 0 || (budget.remaining % 128 === 0 && budget.deadline && performance.now() > budget.deadline)) { exhausted = true; return false }
    if (counts.includes(ids.length) && meetsRequiredMask(reqMask, conditions, allRequiredMask) && meets(stats, conditions)) {
      witness = { poolId: pool.id, mods: ids, stats }
      return true
    }
    if (ids.length >= maxCount || candidates.length - start < Math.min(...counts) - ids.length) return false
    if (!meets(upper(start, used, stats), conditions)) return false
    if (!canStillMeetRequired(reqMask, suffixMasks[start], conditions, allRequiredMask)) return false
    for (let i = start; i < candidates.length; i++) {
      const m = candidates[i]
      if (used[m.side] >= limits[m.side] || m.groups.some(g => groups.has(g)) || ids.includes(m.id)) continue
      if (visit(i + 1, { ...used, [m.side]: used[m.side] + 1 }, new Set([...groups, ...m.groups]), [...ids, m.id], plus(stats, m.stats), reqMask | m.reqMask)) return true
      if (exhausted) return false
    }
    return false
  }
  visit(0, { prefix: 0, suffix: 0 }, new Set(), [], initial, 0n)
  return witness ? { state: 'possible', witness } : {
    state: unknown || exhausted ? 'unknown' : 'impossible',
    upperBounds,
    reasons: [...(unknown ? ['存在尚未解析的数值关联或动态生成规则'] : []), ...(exhausted ? ['组合搜索达到计算上限'] : [])]
  }
}

const REWARD_STAT_ID_RE = /^(?:map_item_drop_quantity_\+%|map_drop_scaling_\+%|map_item_drop_rarity_\+%|map_pack_size_\+%|map_.*_final_from_uber_mod)$/
const UBER_PREFIX_TAG = 'has_uber_map_prefix '
const UBER_SUFFIX_TAG = 'has_uber_map_suffix'
const ZANA_INFLUENCED_TAG = 'zana_influenced_map'

function basePoolTagsFor(pool, referenceTier = null) {
  if (pool?.id === 'Maps_uber_tier') {
    if (referenceTier === 'originator') {
      // T16.5 原始者记忆影响地图（MapZanaInfluenced）同时具备 uber_tier_map 与 zana_influenced_map 标签，
      // 按 RePoE spawn_weights 顺序自然屏蔽 MapUberModSynthMiniboss（weight=0）。
      return new Set([ZANA_INFLUENCED_TAG, 'uber_tier_map', 'default'])
    }
    return new Set(['uber_tier_map', 'default'])
  }
  if (pool?.id === 'Maps_top_tier') return new Set(['top_tier_map', 'default'])
  if (pool?.id === 'Maps_mid_tier') return new Set(['mid_tier_map', 'default'])
  if (pool?.id === 'Maps_low_tier') return new Set(['low_tier_map', 'default'])
  if (pool?.kind === 'chart') return new Set(['chart', 'default'])
  return new Set(['default'])
}

function resolveModWeightForTags(mod, activeTags) {
  const weights = Array.isArray(mod?.spawnWeights) ? mod.spawnWeights : []
  if (!weights.length) return 0
  // PoE 按 spawnWeights 顺序取第一个匹配物品标签的权重（包含 0 权重屏蔽）
  for (const entry of weights) {
    if (activeTags.has(entry.tag)) return Math.max(0, Number(entry.weight) || 0)
  }
  return 0
}

function resolvePoolModWeight(pool, mod, extraTags = null, referenceTier = null) {
  const tags = basePoolTagsFor(pool, referenceTier)
  if (extraTags) {
    for (const tag of extraTags) tags.add(tag)
  }
  return resolveModWeightForTags(mod, tags)
}

function modNonRewardStatSignature(mod) {
  return (mod?.stats || [])
    .map(s => s?.id)
    .filter(id => id && !REWARD_STAT_ID_RE.test(id))
    .sort()
    .join('|')
}

function normalizedMapModStem(id) {
  return String(id || '')
    .replace(/^MapUberWeak/, 'Map')
    .replace(/\d*(?:Map)?Worlds_*$/, '')
    .toLowerCase()
}

function hydrateConditionalUberMods(pool, catalog) {
  if (pool?.id !== 'Maps_uber_tier') return []
  const rawConditional = catalog?.coverage?.atlas?.conditionalAffixes
  if (!Array.isArray(rawConditional) || !rawConditional.length) return []
  const existingIds = new Set((pool.mods || []).map(m => m.id))
  const topPool = (catalog?.pools || []).find(p => p.kind === 'atlas' && p.id === 'Maps_top_tier')
  const topByGroup = new Map()
  for (const m of topPool?.mods || []) {
    if (!m.side || !m.groups?.length || !m.lines?.length) continue
    const key = `${m.side}:${[...m.groups].sort().join(',')}`
    if (!topByGroup.has(key)) topByGroup.set(key, [])
    topByGroup.get(key).push(m)
  }

  const hydrated = []
  for (const mod of rawConditional) {
    if (!mod?.id || existingIds.has(mod.id) || !['prefix', 'suffix'].includes(mod.side) || !mod.groups?.length) continue
    let lines = Array.isArray(mod.lines) && mod.lines.length ? mod.lines : null
    if (!lines) {
      const groupKey = `${mod.side}:${[...mod.groups].sort().join(',')}`
      const sameGroup = topByGroup.get(groupKey) || []
      let matched = sameGroup.length === 1 ? sameGroup[0] : null
      if (!matched && sameGroup.length > 1) {
        const sig = modNonRewardStatSignature(mod)
        const bySig = sameGroup.filter(candidate => modNonRewardStatSignature(candidate) === sig)
        if (bySig.length === 1) {
          matched = bySig[0]
        } else {
          const stem = normalizedMapModStem(mod.id)
          const poolForStem = bySig.length ? bySig : sameGroup
          const byStem = poolForStem.filter(candidate => normalizedMapModStem(candidate.id) === stem)
          if (byStem.length === 1) matched = byStem[0]
        }
      }
      if (matched?.lines?.length) lines = matched.lines
    }
    if (!lines?.length) continue
    hydrated.push({ ...mod, lines })
  }
  return hydrated
}

function resolveDistributionPoolMods(pool, catalog) {
  const baseMods = Array.isArray(pool?.mods) ? pool.mods : []
  const conditionalMods = hydrateConditionalUberMods(pool, catalog)
  return conditionalMods.length ? [...baseMods, ...conditionalMods] : baseMods
}

function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state |= 0
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function sampleRareAffixCount(rand, forceSix) {
  if (forceSix) return 6
  const r = rand()
  // PoE 常规稀有地图 4/5/6 词概率为 8/12 : 3/12 : 1/12
  if (r < 8 / 12) return 4
  if (r < 11 / 12) return 5
  return 6
}

function pickWeightedMod(items, rand, usedGroups, usedIds, prefixUsed, suffixUsed, limits, activeTags = null) {
  let totalWeight = 0
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if ((item.side === 'prefix' ? prefixUsed >= limits.prefix : suffixUsed >= limits.suffix)) continue
    if (item.requiresTag && (!activeTags || !activeTags.has(item.requiresTag))) continue
    if (usedIds.has(item.id)) continue
    let conflict = false
    for (let g = 0; g < item.groups.length; g++) {
      if (usedGroups.has(item.groups[g])) { conflict = true; break }
    }
    if (conflict) continue
    totalWeight += item.weight
  }
  if (totalWeight <= 0) return null
  let threshold = rand() * totalWeight
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if ((item.side === 'prefix' ? prefixUsed >= limits.prefix : suffixUsed >= limits.suffix)) continue
    if (item.requiresTag && (!activeTags || !activeTags.has(item.requiresTag))) continue
    if (usedIds.has(item.id)) continue
    let conflict = false
    for (let g = 0; g < item.groups.length; g++) {
      if (usedGroups.has(item.groups[g])) { conflict = true; break }
    }
    if (conflict) continue
    threshold -= item.weight
    if (threshold <= 0) return item
  }
  return null
}

function computeExactStatMax(pool, statKey, conditions, forceSix, statIds, termAliases = null, resolvedMods = null, requireBasePerSide = false, referenceTier = null) {
  const blacklist = expandMatchTerms(conditions.blacklist || [], pool.kind, termAliases)
  const requiredMods = conditions.requiredMods || []
  const requiredGroups = expandRequiredGroups(requiredMods, pool.kind, termAliases)
  const allRequiredMask = requiredGroups.length ? ((1n << BigInt(requiredGroups.length)) - 1n) : 0n
  const limits = { prefix: pool.prefixLimit ?? 3, suffix: pool.suffixLimit ?? 3 }
  const counts = forceSix ? [6] : (pool.counts?.length ? pool.counts : [4, 5, 6])
  const maxCount = Math.max(...counts)
  const baseValue = Number(pool.baseStats?.[statKey] || 0)
  const extraTags = requireBasePerSide ? [UBER_PREFIX_TAG, UBER_SUFFIX_TAG] : null

  const candidates = []
  const seen = new Set()
  for (const mod of resolvedMods || pool.mods || []) {
    if (!['prefix', 'suffix'].includes(mod.side) || !mod.id || !mod.groups?.length || !mod.lines?.length) continue
    if (Number.isFinite(pool.maxLevel) && mod.level > pool.maxLevel) continue
    const baseWeight = resolvePoolModWeight(pool, mod, null, referenceTier)
    const activeWeight = baseWeight > 0 ? baseWeight : (extraTags ? resolvePoolModWeight(pool, mod, extraTags, referenceTier) : 0)
    if (activeWeight <= 0) continue
    const conditional = baseWeight <= 0
    const matchesBlacklist = mod.lines.some(line => blacklist.some(term => matchMapLine(line, term)))
    if (matchesBlacklist) continue
    const { stats } = statsOf(mod, statIds)
    const val = Math.max(0, Number(stats[statKey] || 0))
    const reqMask = requiredMaskForLines(mod.lines, requiredGroups)
    const dedupKey = JSON.stringify([mod.side, conditional ? 1 : 0, [...mod.groups].sort(), val, reqMask.toString()])
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    candidates.push({ id: mod.id, side: mod.side, conditional, groups: mod.groups, val, reqMask, reqPop: popcountBigInt(reqMask) })
  }

  const byVal = [...candidates].sort((a, b) => b.val - a.val || a.id.localeCompare(b.id))
  const byValPrefix = byVal.filter(c => c.side === 'prefix')
  const byValSuffix = byVal.filter(c => c.side === 'suffix')

  // 检测前后缀之间是否存在共享互斥组（例如 T17 跨侧互斥组 MapMonsterAreaOfEffect / MapMonstersCantBeSlowedOrTaunted）
  const prefixGroupSet = new Set(byValPrefix.flatMap(c => c.groups))
  const hasCrossSideSharedGroup = byValSuffix.some(c => c.groups.some(g => prefixGroupSet.has(g)))

  // 给定已选中的必出词缀占位，在剩余前缀/后缀槽位里快速精确求出能补出的最大单属性值（考虑同侧及跨侧互斥组、合法总词缀数与 T17 首词约束）。
  function fillBestRemaining(baseGroups, pUsed, sUsed, startVal, hasBaseP, hasBaseS) {
    const pickBestForTarget = (list, need, usedGroups, startIdx, acc, state, needBase) => {
      if (need === 0) {
        if (!needBase && acc > state.best) state.best = acc
        return
      }
      let optimistic = acc
      let rem = need
      for (let i = startIdx; i < list.length && rem > 0; i++) {
        optimistic += list[i].val
        rem -= 1
      }
      if (rem > 0 || optimistic <= state.best) return
      for (let i = startIdx; i < list.length; i++) {
        const m = list[i]
        if (need === 1 && needBase && m.conditional) continue
        let conflict = false
        for (let g = 0; g < m.groups.length; g++) {
          if (usedGroups.has(m.groups[g])) { conflict = true; break }
        }
        if (conflict) continue
        for (let g = 0; g < m.groups.length; g++) usedGroups.add(m.groups[g])
        pickBestForTarget(list, need - 1, usedGroups, i + 1, acc + m.val, state, needBase && m.conditional)
        for (let g = 0; g < m.groups.length; g++) usedGroups.delete(m.groups[g])
        if (--state.nodes < 0) return
      }
    }

    const pickJointCrossSide = (addP, addS, needBaseP, needBaseS, suffixUpper) => {
      const jointState = { best: -1, nodes: 4000 }
      const usedGroups = new Set(baseGroups)
      const dfsPrefix = (need, startIdx, acc, needBase) => {
        if (need === 0) {
          if (needBase) return
          if (acc + suffixUpper <= jointState.best) return
          const sState = { best: Math.max(-1, jointState.best - acc), nodes: 2000 }
          pickBestForTarget(byValSuffix, addS, usedGroups, 0, 0, sState, needBaseS)
          if (sState.best >= 0 && acc + sState.best > jointState.best) {
            jointState.best = acc + sState.best
          }
          return
        }
        let optimistic = acc + suffixUpper
        let rem = need
        for (let i = startIdx; i < byValPrefix.length && rem > 0; i++) {
          optimistic += byValPrefix[i].val
          rem -= 1
        }
        if (rem > 0 || optimistic <= jointState.best) return
        for (let i = startIdx; i < byValPrefix.length; i++) {
          const m = byValPrefix[i]
          if (need === 1 && needBase && m.conditional) continue
          let conflict = false
          for (let g = 0; g < m.groups.length; g++) {
            if (usedGroups.has(m.groups[g])) { conflict = true; break }
          }
          if (conflict) continue
          for (let g = 0; g < m.groups.length; g++) usedGroups.add(m.groups[g])
          dfsPrefix(need - 1, i + 1, acc + m.val, needBase && m.conditional)
          for (let g = 0; g < m.groups.length; g++) usedGroups.delete(m.groups[g])
          if (--jointState.nodes < 0) return
        }
      }
      dfsPrefix(addP, 0, 0, needBaseP)
      return jointState.best
    }

    let bestTotal = -1
    const maxP = limits.prefix - pUsed
    const maxS = limits.suffix - sUsed
    // 从最大合法槽位往下尝试（更多词缀单调不减）
    for (let addP = maxP; addP >= 0; addP--) {
      for (let addS = maxS; addS >= 0; addS--) {
        const total = pUsed + sUsed + addP + addS
        if (!counts.includes(total)) continue
        const needBaseP = requireBasePerSide && !hasBaseP
        const needBaseS = requireBasePerSide && !hasBaseS
        if ((needBaseP && addP === 0) || (needBaseS && addS === 0)) continue
        if (hasCrossSideSharedGroup && addP > 0 && addS > 0) {
          const sUpperState = { best: -1, nodes: 2000 }
          pickBestForTarget(byValSuffix, addS, new Set(baseGroups), 0, 0, sUpperState, needBaseS)
          if (sUpperState.best < 0) continue
          const jointBest = pickJointCrossSide(addP, addS, needBaseP, needBaseS, sUpperState.best)
          if (jointBest < 0) continue
          const candidateSum = startVal + jointBest
          if (candidateSum > bestTotal) bestTotal = candidateSum
        } else {
          const pState = { best: -1, nodes: 2000 }
          pickBestForTarget(byValPrefix, addP, new Set(baseGroups), 0, 0, pState, needBaseP)
          if (pState.best < 0) continue
          const sState = { best: -1, nodes: 2000 }
          pickBestForTarget(byValSuffix, addS, new Set(baseGroups), 0, 0, sState, needBaseS)
          if (sState.best < 0) continue
          const candidateSum = startVal + pState.best + sState.best
          if (candidateSum > bestTotal) bestTotal = candidateSum
        }
      }
    }
    return bestTotal
  }

  if (!requiredGroups.length) {
    const total = fillBestRemaining(new Set(), 0, 0, baseValue, false, false)
    return total < 0 ? null : Math.round(total)
  }

  // 有必出词缀时，只对命中至少一条必出规则的候选集合做极小规模枚举（通常仅 1-15 条），
  // 一旦覆盖目标必出掩码，立即用 fillBestRemaining 补齐剩余前后缀最大值，彻底避免组合爆炸。
  const reqCandidates = candidates
    .filter(c => c.reqPop > 0)
    .sort((a, b) => b.reqPop - a.reqPop || b.val - a.val || a.id.localeCompare(b.id))
  const suffixMasks = new Array(reqCandidates.length + 1).fill(0n)
  for (let i = reqCandidates.length - 1; i >= 0; i--) suffixMasks[i] = suffixMasks[i + 1] | reqCandidates[i].reqMask

  let best = -1
  let nodes = 20000
  function dfsRequired(start, pUsed, sUsed, groups, currentVal, reqMask, hasBaseP, hasBaseS) {
    if (--nodes < 0) return
    if (meetsRequiredMask(reqMask, conditions, allRequiredMask)) {
      const filled = fillBestRemaining(groups, pUsed, sUsed, currentVal, hasBaseP, hasBaseS)
      if (filled > best) best = filled
      return
    }
    if (pUsed + sUsed >= maxCount) return
    if (!canStillMeetRequired(reqMask, suffixMasks[start], conditions, allRequiredMask)) return
    for (let i = start; i < reqCandidates.length; i++) {
      const m = reqCandidates[i]
      // 跳过不能贡献新必出规则位的候选，避免冗余枚举
      if ((reqMask | m.reqMask) === reqMask) continue
      if (m.side === 'prefix' ? pUsed >= limits.prefix : sUsed >= limits.suffix) continue
      let conflict = false
      for (let g = 0; g < m.groups.length; g++) {
        if (groups.has(m.groups[g])) { conflict = true; break }
      }
      if (conflict) continue
      for (let g = 0; g < m.groups.length; g++) groups.add(m.groups[g])
      dfsRequired(
        i + 1,
        pUsed + (m.side === 'prefix' ? 1 : 0),
        sUsed + (m.side === 'suffix' ? 1 : 0),
        groups,
        currentVal + m.val,
        reqMask | m.reqMask,
        hasBaseP || (m.side === 'prefix' && !m.conditional),
        hasBaseS || (m.side === 'suffix' && !m.conditional)
      )
      for (let g = 0; g < m.groups.length; g++) groups.delete(m.groups[g])
      if (nodes < 0) return
    }
  }

  dfsRequired(0, 0, 0, new Set(), baseValue, 0n, false, false)
  return best < 0 ? null : Math.round(best)
}

function searchDynamicPool(pool, conditions, budget, forceSix, statIds, termAliases = null, resolvedMods = null, referenceTier = null) {
  const limits = { prefix: pool.prefixLimit ?? 3, suffix: pool.suffixLimit ?? 3 }
  const counts = forceSix ? [6] : (pool.counts?.length ? pool.counts : [4, 5, 6])
  if (!counts.length || Object.values(limits).some(v => !Number.isInteger(v) || v < 0 || v > 3)) {
    return { state: 'unknown', reasons: ['缺少合法词缀数量规则'] }
  }
  const maxCount = Math.max(...counts)
  const minCount = Math.min(...counts)
  const requested = [...new Set([...conditions.mandatory, ...conditions.optional].map(c => c.key))]
  const blacklist = expandMatchTerms(conditions.blacklist || [], pool.kind, termAliases)
  const requiredMods = conditions.requiredMods || []
  const requiredGroups = expandRequiredGroups(requiredMods, pool.kind, termAliases)
  const allRequiredMask = requiredGroups.length ? ((1n << BigInt(requiredGroups.length)) - 1n) : 0n
  const extraTags = [UBER_PREFIX_TAG, UBER_SUFFIX_TAG]

  const candidates = []
  const seen = new Set()
  for (const mod of resolvedMods || pool.mods || []) {
    if (!['prefix', 'suffix'].includes(mod.side) || !mod.id || !mod.groups?.length || !mod.lines?.length) continue
    if (Number.isFinite(pool.maxLevel) && mod.level > pool.maxLevel) continue
    const baseWeight = resolvePoolModWeight(pool, mod, null, referenceTier)
    const activeWeight = baseWeight > 0 ? baseWeight : resolvePoolModWeight(pool, mod, extraTags, referenceTier)
    if (activeWeight <= 0) continue
    const conditional = baseWeight <= 0
    const matchesBlacklist = mod.lines.some(line => blacklist.some(term => matchMapLine(line, term)))
    if (matchesBlacklist) continue
    const { stats: fullStats } = statsOf(mod, statIds)
    const stats = Object.fromEntries(requested.map(k => [k, Math.max(0, Number(fullStats[k] || 0))]))
    const reqMask = requiredMaskForLines(mod.lines, requiredGroups)
    const dedupKey = JSON.stringify([mod.side, conditional ? 1 : 0, [...mod.groups].sort(), stats, reqMask.toString()])
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    candidates.push({
      id: mod.id,
      side: mod.side,
      conditional,
      groups: mod.groups,
      stats,
      reqMask,
      reqPop: popcountBigInt(reqMask)
    })
  }

  candidates.sort((a, b) => (
    b.reqPop - a.reqPop
    || requested.reduce((n, k) => n + b.stats[k] - a.stats[k], 0)
    || Number(a.conditional) - Number(b.conditional)
    || a.id.localeCompare(b.id)
  ))

  const suffixMasks = new Array(candidates.length + 1).fill(0n)
  for (let i = candidates.length - 1; i >= 0; i--) {
    suffixMasks[i] = suffixMasks[i + 1] | candidates[i].reqMask
  }

  const initial = pool.baseStats || {}
  const upper = (start, used, current, hasBaseP, hasBaseS) => {
    const result = { ...current }
    for (const k of requested) {
      for (const side of ['prefix', 'suffix']) {
        const rem = limits[side] - used[side]
        if (rem <= 0) continue
        const needBase = side === 'prefix' ? !hasBaseP : !hasBaseS
        if (needBase) {
          let bestBase = -1
          const rest = []
          for (let i = start; i < candidates.length; i++) {
            const c = candidates[i]
            if (c.side !== side) continue
            const v = Math.max(0, c.stats[k])
            if (!c.conditional && v > bestBase) {
              if (bestBase >= 0) rest.push(bestBase)
              bestBase = v
            } else {
              rest.push(v)
            }
          }
          if (bestBase >= 0) {
            rest.sort((a, b) => b - a)
            result[k] = (result[k] ?? 0) + bestBase + rest.slice(0, rem - 1).reduce((a, b) => a + b, 0)
          }
        } else {
          const values = []
          for (let i = start; i < candidates.length; i++) {
            if (candidates[i].side === side) values.push(Math.max(0, candidates[i].stats[k]))
          }
          values.sort((a, b) => b - a)
          result[k] = (result[k] ?? 0) + values.slice(0, rem).reduce((a, b) => a + b, 0)
        }
      }
    }
    return result
  }

  let witness = null
  let exhausted = false
  function visit(start, used, groups, ids, stats, reqMask, hasBaseP, hasBaseS) {
    if (--budget.remaining < 0 || (budget.remaining % 128 === 0 && budget.deadline && performance.now() > budget.deadline)) {
      exhausted = true
      return false
    }
    const validBaseSides = (used.prefix === 0 || hasBaseP) && (used.suffix === 0 || hasBaseS)
    if (counts.includes(ids.length) && validBaseSides && meetsRequiredMask(reqMask, conditions, allRequiredMask) && meets(stats, conditions)) {
      witness = { poolId: pool.id, mods: ids, stats }
      return true
    }
    if (ids.length >= maxCount || candidates.length - start < minCount - ids.length) return false
    const remSlots = maxCount - ids.length
    const missingBaseCount = (hasBaseP ? 0 : 1) + (hasBaseS ? 0 : 1)
    if (minCount >= 4 && remSlots < missingBaseCount) return false
    if (!meets(upper(start, used, stats, hasBaseP, hasBaseS), conditions)) return false
    if (!canStillMeetRequired(reqMask, suffixMasks[start], conditions, allRequiredMask)) return false

    for (let i = start; i < candidates.length; i++) {
      const m = candidates[i]
      if (used[m.side] >= limits[m.side]) continue
      if (m.side === 'prefix' && !hasBaseP && used.prefix === limits.prefix - 1 && m.conditional) continue
      if (m.side === 'suffix' && !hasBaseS && used.suffix === limits.suffix - 1 && m.conditional) continue
      let conflict = false
      for (let g = 0; g < m.groups.length; g++) {
        if (groups.has(m.groups[g])) { conflict = true; break }
      }
      if (conflict) continue
      for (let g = 0; g < m.groups.length; g++) groups.add(m.groups[g])
      const nextUsed = { ...used, [m.side]: used[m.side] + 1 }
      const nextHasBaseP = hasBaseP || (m.side === 'prefix' && !m.conditional)
      const nextHasBaseS = hasBaseS || (m.side === 'suffix' && !m.conditional)
      if (visit(i + 1, nextUsed, groups, [...ids, m.id], plus(stats, m.stats), reqMask | m.reqMask, nextHasBaseP, nextHasBaseS)) {
        for (let g = 0; g < m.groups.length; g++) groups.delete(m.groups[g])
        return true
      }
      for (let g = 0; g < m.groups.length; g++) groups.delete(m.groups[g])
      if (exhausted) return false
    }
    return false
  }

  visit(0, { prefix: 0, suffix: 0 }, new Set(), [], initial, 0n, false, false)
  if (witness) return { state: 'possible', witness }
  return {
    state: exhausted ? 'unknown' : 'impossible',
    reasons: exhausted ? ['组合搜索达到计算上限'] : []
  }
}

export function defaultReferenceTierFor(kind, profile = {}) {
  if (kind !== 'atlas') return null
  const match = profile?.match || {}
  const hasUberOnly = [...UBER_ONLY_ATLAS_STATS].some(key => (
    match.mandatoryStats?.[key]?.enabled || match.optionalStats?.[key]?.enabled
  ))
  return hasUberOnly ? 'uber' : 'top'
}

export function selectReferencePool(kind, catalog, referenceTier = null, profile = {}) {
  const pools = (catalog?.pools || []).filter(p => p.kind === kind)
  if (!pools.length) return { pool: null, referenceTier: null }
  if (kind === 'atlas') {
    const tier = referenceTier === 'uber' || referenceTier === 'originator' || referenceTier === 'top'
      ? referenceTier
      : defaultReferenceTierFor(kind, profile)
    const preferredId = (tier === 'uber' || tier === 'originator') ? 'Maps_uber_tier' : 'Maps_top_tier'
    const pool = pools.find(p => p.id === preferredId) || pools[0]
    const resolvedTier = pool.id === 'Maps_uber_tier'
      ? (tier === 'originator' ? 'originator' : 'uber')
      : 'top'
    return { pool, referenceTier: resolvedTier }
  }
  return { pool: pools[0], referenceTier: null }
}

function statKeysForDisplay(kind, serverId, catalog = null) {
  if (kind === 'heist') {
    const isLegacy = serverId !== 'international' && catalog?.gameVersion && !String(catalog.gameVersion).startsWith('3.30')
    return isLegacy ? DISPLAY_STAT_KEYS.heistLegacy : DISPLAY_STAT_KEYS.heist
  }
  return DISPLAY_STAT_KEYS[kind] || []
}

function weightedThresholdForAtLeastProbability(weightedDescEntries, totalWeight, probability) {
  if (!weightedDescEntries.length || totalWeight <= 0) return 0
  const targetWeight = totalWeight * probability
  let acc = 0
  for (let i = 0; i < weightedDescEntries.length; i++) {
    acc += weightedDescEntries[i].weight
    if (acc >= targetWeight - 1e-15) return Math.round(weightedDescEntries[i].value)
  }
  return Math.round(weightedDescEntries[weightedDescEntries.length - 1].value)
}

function weightedProbabilityAtLeast(weightedDescEntries, totalWeight, target) {
  if (!weightedDescEntries.length || totalWeight <= 0) return 0
  let acc = 0
  for (let i = 0; i < weightedDescEntries.length; i++) {
    if (weightedDescEntries[i].value >= target) acc += weightedDescEntries[i].weight
    else break
  }
  return Math.min(1, Math.max(0, acc / totalWeight))
}

function sumEligibleWeight(items, usedGroups, usedIds, pUsed, sUsed, limits, activeTags = null, predicate = null) {
  let total = 0
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if ((item.side === 'prefix' ? pUsed >= limits.prefix : sUsed >= limits.suffix)) continue
    if (item.requiresTag && (!activeTags || !activeTags.has(item.requiresTag))) continue
    if (usedIds.has(item.id)) continue
    if (predicate && !predicate(item)) continue
    let conflict = false
    for (let g = 0; g < item.groups.length; g++) {
      if (usedGroups.has(item.groups[g])) { conflict = true; break }
    }
    if (conflict) continue
    total += item.weight
  }
  return total
}

function pickWeightedModFiltered(items, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags = null, predicate = null) {
  const totalWeight = sumEligibleWeight(items, usedGroups, usedIds, pUsed, sUsed, limits, activeTags, predicate)
  if (totalWeight <= 0) return { picked: null, totalWeight: 0 }
  let threshold = rand() * totalWeight
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if ((item.side === 'prefix' ? pUsed >= limits.prefix : sUsed >= limits.suffix)) continue
    if (item.requiresTag && (!activeTags || !activeTags.has(item.requiresTag))) continue
    if (usedIds.has(item.id)) continue
    if (predicate && !predicate(item)) continue
    let conflict = false
    for (let g = 0; g < item.groups.length; g++) {
      if (usedGroups.has(item.groups[g])) { conflict = true; break }
    }
    if (conflict) continue
    threshold -= item.weight
    if (threshold <= 0) return { picked: item, totalWeight }
  }
  return { picked: null, totalWeight }
}

const RARE_COUNT_PRIORS = Object.freeze([
  { count: 4, prob: 8 / 12 },
  { count: 5, prob: 3 / 12 },
  { count: 6, prob: 1 / 12 }
])

function buildWeightIndex(allItems) {
  // 桶编码：0=baseP, 1=baseS, 2=condP, 3=condS
  const bucketIndexOf = item => {
    if (item.side === 'prefix') return item.requiresTag ? 2 : 0
    return item.requiresTag ? 3 : 1
  }
  const bucketTotalAll = [0, 0, 0, 0]
  const bucketTotalSafe = [0, 0, 0, 0]
  const byGroup = new Map()

  for (const item of allItems) {
    const b = bucketIndexOf(item)
    bucketTotalAll[b] += item.weight
    if (!item.isBlack) bucketTotalSafe[b] += item.weight
    for (const g of item.groups) {
      if (!byGroup.has(g)) byGroup.set(g, [])
      byGroup.get(g).push({ item, bucket: b })
    }
  }

  return { bucketIndexOf, bucketTotalAll, bucketTotalSafe, byGroup }
}

function buildSampleConflictTable(picked, weightIndex) {
  const n = picked.length
  const itemConflictMask = new Map()
  for (let k = 0; k < n; k++) {
    const bit = 1 << k
    const a = picked[k]
    itemConflictMask.set(a, (itemConflictMask.get(a) || 0) | bit)
    for (const g of a.groups) {
      const groupEntries = weightIndex.byGroup.get(g)
      if (!groupEntries) continue
      for (let i = 0; i < groupEntries.length; i++) {
        const entry = groupEntries[i].item
        itemConflictMask.set(entry, (itemConflictMask.get(entry) || 0) | bit)
      }
    }
  }
  const conflictsByBucket = [[], [], [], []]
  for (const [item, mask] of itemConflictMask.entries()) {
    const b = weightIndex.bucketIndexOf(item)
    conflictsByBucket[b].push({ weight: item.weight, isBlack: item.isBlack, mask })
  }
  return conflictsByBucket
}

function computeExactSubsetProbability(picked, weightIndex, conflictsByBucket, limits, hasDynamicTags) {
  const n = picked.length
  const fullMask = (1 << n) - 1
  const dp = new Float64Array(1 << n)
  dp[0] = 1

  const pCount = new Uint8Array(1 << n)
  const sCount = new Uint8Array(1 << n)
  const hasBP = new Uint8Array(1 << n)
  const hasBS = new Uint8Array(1 << n)

  for (let mask = 1; mask <= fullMask; mask++) {
    const lsb = mask & -mask
    const k = 31 - Math.clz32(lsb)
    const prev = mask ^ lsb
    const item = picked[k]
    pCount[mask] = pCount[prev] + (item.side === 'prefix' ? 1 : 0)
    sCount[mask] = sCount[prev] + (item.side === 'suffix' ? 1 : 0)
    hasBP[mask] = hasBP[prev] | (item.addsTags.includes(UBER_PREFIX_TAG) ? 1 : 0)
    hasBS[mask] = hasBS[prev] | (item.addsTags.includes(UBER_SUFFIX_TAG) ? 1 : 0)
  }

  for (let mask = 0; mask < fullMask; mask++) {
    const prob = dp[mask]
    if (prob <= 0) continue
    const allowP = pCount[mask] < limits.prefix
    const allowS = sCount[mask] < limits.suffix
    const allowCondP = hasDynamicTags && allowP && hasBP[mask] === 1
    const allowCondS = hasDynamicTags && allowS && hasBS[mask] === 1

    let totalAll = 0
    if (allowP) {
      totalAll += weightIndex.bucketTotalAll[0]
      const list = conflictsByBucket[0]
      for (let i = 0; i < list.length; i++) if ((list[i].mask & mask) !== 0) totalAll -= list[i].weight
    }
    if (allowS) {
      totalAll += weightIndex.bucketTotalAll[1]
      const list = conflictsByBucket[1]
      for (let i = 0; i < list.length; i++) if ((list[i].mask & mask) !== 0) totalAll -= list[i].weight
    }
    if (allowCondP) {
      totalAll += weightIndex.bucketTotalAll[2]
      const list = conflictsByBucket[2]
      for (let i = 0; i < list.length; i++) if ((list[i].mask & mask) !== 0) totalAll -= list[i].weight
    }
    if (allowCondS) {
      totalAll += weightIndex.bucketTotalAll[3]
      const list = conflictsByBucket[3]
      for (let i = 0; i < list.length; i++) if ((list[i].mask & mask) !== 0) totalAll -= list[i].weight
    }
    if (totalAll <= 0) continue

    for (let k = 0; k < n; k++) {
      if ((mask & (1 << k)) !== 0) continue
      const item = picked[k]
      if (item.side === 'prefix') {
        if (!allowP) continue
        if (item.requiresTag && !allowCondP) continue
      } else {
        if (!allowS) continue
        if (item.requiresTag && !allowCondS) continue
      }
      dp[mask | (1 << k)] += prob * (item.weight / totalAll)
    }
  }
  return dp[fullMask]
}

function computeExactProposalProbability(
  picked,
  weightIndex,
  conflictsByBucket,
  buckets,
  reqItems,
  conditions,
  allRequiredMask,
  limits,
  hasDynamicTags
) {
  const n = picked.length
  const fullMask = (1 << n) - 1
  const reqCount = buckets.length
  const dp = new Float64Array(1 << n)
  dp[0] = 1

  const pCount = new Uint8Array(1 << n)
  const sCount = new Uint8Array(1 << n)
  const hasBP = new Uint8Array(1 << n)
  const hasBS = new Uint8Array(1 << n)
  const maskReq = new Array(1 << n).fill(0n)

  for (let mask = 1; mask <= fullMask; mask++) {
    const lsb = mask & -mask
    const k = 31 - Math.clz32(lsb)
    const prev = mask ^ lsb
    const item = picked[k]
    pCount[mask] = pCount[prev] + (item.side === 'prefix' ? 1 : 0)
    sCount[mask] = sCount[prev] + (item.side === 'suffix' ? 1 : 0)
    hasBP[mask] = hasBP[prev] | (item.addsTags.includes(UBER_PREFIX_TAG) ? 1 : 0)
    hasBS[mask] = hasBS[prev] | (item.addsTags.includes(UBER_SUFFIX_TAG) ? 1 : 0)
    maskReq[mask] = maskReq[prev] | item.reqMask
  }

  // 预计算每个必出候选词缀与 picked 中各位的冲突掩码，用于 O(|reqItems|) 精确计算阶段 1 合法总权重
  const buildConflictMaskForItem = item => {
    let cm = 0
    for (let k = 0; k < n; k++) {
      const a = picked[k]
      if (item.id === a.id || item.groups.some(g => a.groups.includes(g))) {
        cm |= (1 << k)
      }
    }
    return cm
  }
  const bucketWithMasks = buckets.map(list => list.map(item => ({ item, cm: buildConflictMaskForItem(item) })))
  const reqItemsWithMasks = reqItems.map(item => ({ item, cm: buildConflictMaskForItem(item) }))

  const isAllMode = conditions.requiredMode !== 'atLeast'

  for (let mask = 0; mask < fullMask; mask++) {
    const prob = dp[mask]
    if (prob <= 0) continue
    const allowP = pCount[mask] < limits.prefix
    const allowS = sCount[mask] < limits.suffix
    const curReqMask = maskReq[mask]

    if (!meetsRequiredMask(curReqMask, conditions, allRequiredMask)) {
      // 阶段 1：凑齐必出词缀（在 hasDynamicTags 下允许使用 allPossibleTags，与前向采样完全一致）
      if (isAllMode) {
        let chosenRule = -1
        let minWeight = Infinity
        for (let r = 0; r < reqCount; r++) {
          const bit = 1n << BigInt(r)
          if ((curReqMask & bit) !== 0n) continue
          const entries = bucketWithMasks[r]
          let w = 0
          for (let i = 0; i < entries.length; i++) {
            const e = entries[i]
            if ((e.cm & mask) !== 0) continue
            if (e.item.side === 'prefix' ? !allowP : !allowS) continue
            w += e.item.weight
          }
          if (w <= 0) { chosenRule = -1; minWeight = 0; break }
          if (w < minWeight) { minWeight = w; chosenRule = r }
        }
        if (chosenRule < 0 || minWeight <= 0) continue
        const targetBit = 1n << BigInt(chosenRule)
        for (let k = 0; k < n; k++) {
          if ((mask & (1 << k)) !== 0) continue
          const item = picked[k]
          if ((item.reqMask & targetBit) === 0n) continue
          if (item.side === 'prefix' ? !allowP : !allowS) continue
          dp[mask | (1 << k)] += prob * (item.weight / minWeight)
        }
      } else {
        // atLeast 模式：按真实权重从所有能贡献新规则位的合法安全词缀中抽取
        let totalReqW = 0
        for (let i = 0; i < reqItemsWithMasks.length; i++) {
          const e = reqItemsWithMasks[i]
          if ((e.cm & mask) !== 0) continue
          if (e.item.side === 'prefix' ? !allowP : !allowS) continue
          if ((curReqMask | e.item.reqMask) === curReqMask) continue
          totalReqW += e.item.weight
        }
        if (totalReqW <= 0) continue
        for (let k = 0; k < n; k++) {
          if ((mask & (1 << k)) !== 0) continue
          const item = picked[k]
          if (item.side === 'prefix' ? !allowP : !allowS) continue
          if ((curReqMask | item.reqMask) === curReqMask) continue
          dp[mask | (1 << k)] += prob * (item.weight / totalReqW)
        }
      }
      continue
    }

    // 阶段 2a：T17/T16.5 动态池补齐至少 1 条 base prefix
    if (hasDynamicTags && hasBP[mask] === 0) {
      if (!allowP) continue
      let wBP = weightIndex.bucketTotalSafe[0]
      const list = conflictsByBucket[0]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) wBP -= list[i].weight
      if (wBP <= 0) continue
      for (let k = 0; k < n; k++) {
        if ((mask & (1 << k)) !== 0) continue
        const item = picked[k]
        if (item.side === 'prefix' && !item.requiresTag) {
          dp[mask | (1 << k)] += prob * (item.weight / wBP)
        }
      }
      continue
    }

    // 阶段 2b：T17/T16.5 动态池补齐至少 1 条 base suffix
    if (hasDynamicTags && hasBS[mask] === 0) {
      if (!allowS) continue
      let wBS = weightIndex.bucketTotalSafe[1]
      const list = conflictsByBucket[1]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) wBS -= list[i].weight
      if (wBS <= 0) continue
      for (let k = 0; k < n; k++) {
        if ((mask & (1 << k)) !== 0) continue
        const item = picked[k]
        if (item.side === 'suffix' && !item.requiresTag) {
          dp[mask | (1 << k)] += prob * (item.weight / wBS)
        }
      }
      continue
    }

    // 阶段 3：在当前 activeTags 下从全部合法安全词缀补满剩余槽位
    const allowCondP = hasDynamicTags && allowP && hasBP[mask] === 1
    const allowCondS = hasDynamicTags && allowS && hasBS[mask] === 1
    let totalSafe = 0
    if (allowP) {
      totalSafe += weightIndex.bucketTotalSafe[0]
      const list = conflictsByBucket[0]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) totalSafe -= list[i].weight
    }
    if (allowS) {
      totalSafe += weightIndex.bucketTotalSafe[1]
      const list = conflictsByBucket[1]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) totalSafe -= list[i].weight
    }
    if (allowCondP) {
      totalSafe += weightIndex.bucketTotalSafe[2]
      const list = conflictsByBucket[2]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) totalSafe -= list[i].weight
    }
    if (allowCondS) {
      totalSafe += weightIndex.bucketTotalSafe[3]
      const list = conflictsByBucket[3]
      for (let i = 0; i < list.length; i++) if (!list[i].isBlack && (list[i].mask & mask) !== 0) totalSafe -= list[i].weight
    }
    if (totalSafe <= 0) continue

    for (let k = 0; k < n; k++) {
      if ((mask & (1 << k)) !== 0) continue
      const item = picked[k]
      if (item.side === 'prefix') {
        if (!allowP) continue
        if (item.requiresTag && !allowCondP) continue
      } else {
        if (!allowS) continue
        if (item.requiresTag && !allowCondS) continue
      }
      dp[mask | (1 << k)] += prob * (item.weight / totalSafe)
    }
  }
  return dp[fullMask]
}

function runImportanceSampling({
  allItems,
  safeItems,
  requiredGroups,
  conditions,
  allRequiredMask,
  limits,
  isForcedSixPool,
  useExaltedBeforeBase,
  poolBaseStats,
  poolBaseTags,
  hasDynamicTags,
  rand,
  totalBudget = 2400
}) {
  const countSpecs = isForcedSixPool
    ? [{ count: 6, prob: 1 }]
    : RARE_COUNT_PRIORS
  const trialsPerCount = Math.max(200, Math.floor(totalBudget / countSpecs.length))
  const hasRequired = requiredGroups.length > 0
  const weightIndex = buildWeightIndex(allItems)
  const records = []

  if (!hasRequired) {
    // 情况 A：仅配置黑名单（无必出词缀），按步进避黑名单重要度采样精确估计分布与 affixPassRate
    for (const { count: n0, prob: p0 } of countSpecs) {
      const baseWeight = p0 / trialsPerCount
      for (let trial = 0; trial < trialsPerCount; trial++) {
        const usedGroups = new Set()
        const usedIds = new Set()
        const activeTags = hasDynamicTags ? new Set(poolBaseTags) : null
        let pUsed = 0, sUsed = 0
        let ratio = 1
        let ok = true
        const totals = { ...(poolBaseStats || {}) }
        const finalTarget = useExaltedBeforeBase ? 6 : n0

        for (let slot = 0; slot < finalTarget; slot++) {
          const wAll = sumEligibleWeight(allItems, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          const { picked, totalWeight: wSafe } = pickWeightedModFiltered(safeItems, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          if (!picked || wAll <= 0 || wSafe <= 0) { ok = false; break }
          ratio *= wSafe / wAll
          usedIds.add(picked.id)
          picked.groups.forEach(g => usedGroups.add(g))
          if (picked.side === 'prefix') pUsed += 1
          else sUsed += 1
          if (activeTags && picked.addsTags.length) {
            for (const tag of picked.addsTags) activeTags.add(tag)
          }
          for (const [k, v] of Object.entries(picked.stats)) {
            totals[k] = (totals[k] ?? 0) + v
          }
        }
        if (ok && ratio > 0) {
          records.push({ totals, weight: baseWeight * ratio })
        }
      }
    }
    return records
  }

  // 情况 B：含必出词缀（all 或 atLeast），结合精确子集 DP 重要度加权修正词缀数后验与规则权重偏差
  const buckets = requiredGroups.map((_, idx) => {
    const bit = 1n << BigInt(idx)
    return safeItems.filter(item => (item.reqMask & bit) !== 0n)
  })
  if (conditions.requiredMode === 'all' && buckets.some(b => !b.length)) return records
  if (conditions.requiredMode === 'atLeast' && buckets.filter(b => b.length > 0).length < conditions.requiredCount) return records

  const reqItems = safeItems.filter(item => item.reqMask !== 0n)
  const allPossibleTags = hasDynamicTags ? new Set([...poolBaseTags, UBER_PREFIX_TAG, UBER_SUFFIX_TAG]) : null
  const safeBasePrefixes = hasDynamicTags ? safeItems.filter(item => item.side === 'prefix' && !item.requiresTag) : []
  const safeBaseSuffixes = hasDynamicTags ? safeItems.filter(item => item.side === 'suffix' && !item.requiresTag) : []
  const isAllMode = conditions.requiredMode !== 'atLeast'

  for (const { count: n0, prob: p0 } of countSpecs) {
    const baseWeight = p0 / trialsPerCount
    for (let trial = 0; trial < trialsPerCount; trial++) {
      const usedGroups = new Set()
      const usedIds = new Set()
      const activeTags = hasDynamicTags ? new Set(poolBaseTags) : null
      let pUsed = 0, sUsed = 0, reqMask = 0n
      const picked = []
      let failed = false

      const applyPicked = item => {
        picked.push(item)
        usedIds.add(item.id)
        item.groups.forEach(g => usedGroups.add(g))
        if (item.side === 'prefix') pUsed += 1
        else sUsed += 1
        reqMask |= item.reqMask
        if (activeTags && item.addsTags.length) {
          for (const tag of item.addsTags) activeTags.add(tag)
        }
      }

      // 阶段 1：按确定性最小权重规则（all）或按真实词缀权重（atLeast）补齐必出条件
      while (!meetsRequiredMask(reqMask, conditions, allRequiredMask) && picked.length < n0) {
        if (isAllMode) {
          let chosenRule = -1
          let minWeight = Infinity
          for (let r = 0; r < buckets.length; r++) {
            const bit = 1n << BigInt(r)
            if ((reqMask & bit) !== 0n) continue
            const w = sumEligibleWeight(buckets[r], usedGroups, usedIds, pUsed, sUsed, limits, allPossibleTags)
            if (w <= 0) { chosenRule = -1; break }
            if (w < minWeight) { minWeight = w; chosenRule = r }
          }
          if (chosenRule < 0) { failed = true; break }
          const { picked: next } = pickWeightedModFiltered(buckets[chosenRule], rand, usedGroups, usedIds, pUsed, sUsed, limits, allPossibleTags)
          if (!next) { failed = true; break }
          applyPicked(next)
        } else {
          const curMask = reqMask
          const { picked: next } = pickWeightedModFiltered(
            reqItems,
            rand,
            usedGroups,
            usedIds,
            pUsed,
            sUsed,
            limits,
            allPossibleTags,
            item => (curMask | item.reqMask) !== curMask
          )
          if (!next) { failed = true; break }
          applyPicked(next)
        }
      }

      if (failed || !meetsRequiredMask(reqMask, conditions, allRequiredMask) || picked.length > n0) continue

      // 阶段 2：T17/T16.5 动态标签池补齐至少 1 条 base prefix 与 1 条 base suffix
      if (hasDynamicTags) {
        if (!activeTags.has(UBER_PREFIX_TAG)) {
          if (picked.length >= n0) continue
          const { picked: basePrefix } = pickWeightedModFiltered(safeBasePrefixes, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          if (!basePrefix) continue
          applyPicked(basePrefix)
        }
        if (!activeTags.has(UBER_SUFFIX_TAG)) {
          if (picked.length >= n0) continue
          const { picked: baseSuffix } = pickWeightedModFiltered(safeBaseSuffixes, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          if (!baseSuffix) continue
          applyPicked(baseSuffix)
        }
      }

      // 阶段 3：在当前 activeTags 下从全部合法安全词缀补满初始 n0 词
      while (picked.length < n0) {
        const { picked: next } = pickWeightedModFiltered(safeItems, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
        if (!next) break
        applyPicked(next)
      }
      if (picked.length !== n0) continue

      // 精确子集 DP 计算真实过程概率 p(A|n0) 与提议过程概率 q(A|n0)
      const conflictsByBucket = buildSampleConflictTable(picked, weightIndex)
      const pA = computeExactSubsetProbability(picked, weightIndex, conflictsByBucket, limits, hasDynamicTags)
      if (pA <= 0) continue
      const qA = computeExactProposalProbability(
        picked,
        weightIndex,
        conflictsByBucket,
        buckets,
        reqItems,
        conditions,
        allRequiredMask,
        limits,
        hasDynamicTags
      )
      if (qA <= 0) continue

      let sampleWeight = baseWeight * (pA / qA)
      const totals = { ...(poolBaseStats || {}) }
      for (const item of picked) {
        for (const [k, v] of Object.entries(item.stats)) {
          totals[k] = (totals[k] ?? 0) + v
        }
      }

      // 崇高石「补满冲基底（beforeBase）」第二阶段：初始 n0 词已通过门控后，安全补满至 6 词并乘安全转移比
      if (useExaltedBeforeBase && n0 < 6) {
        let fillOk = true
        for (let slot = n0; slot < 6; slot++) {
          const wAll = sumEligibleWeight(allItems, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          const { picked: extra, totalWeight: wSafe } = pickWeightedModFiltered(safeItems, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
          if (!extra || wAll <= 0 || wSafe <= 0) { fillOk = false; break }
          sampleWeight *= wSafe / wAll
          usedIds.add(extra.id)
          extra.groups.forEach(g => usedGroups.add(g))
          if (extra.side === 'prefix') pUsed += 1
          else sUsed += 1
          if (activeTags && extra.addsTags.length) {
            for (const tag of extra.addsTags) activeTags.add(tag)
          }
          for (const [k, v] of Object.entries(extra.stats)) {
            totals[k] = (totals[k] ?? 0) + v
          }
        }
        if (!fillOk || sampleWeight <= 0) continue
      }

      if (sampleWeight > 0) {
        records.push({ totals, weight: sampleWeight })
      }
    }
  }

  return records
}

export function analyzeMapStatDistributions({ kind, profile = {}, catalog, serverId = 'cn', referenceTier = null, samples = 8000, termAliases = null }) {
  const { pool, referenceTier: resolvedTier } = selectReferencePool(kind, catalog, referenceTier, profile)
  const displayKeys = statKeysForDisplay(kind, serverId, catalog)
  if (!pool || !displayKeys.length) {
    return { referenceTier: resolvedTier, poolId: null, stats: [], overall: null, unmatchedRequiredMods: [], requiredOnlyInUber: false }
  }

  const conditions = normalizeConditions(kind, profile.match, serverId, catalog)
  const isUberPool = pool.id === 'Maps_uber_tier'
  // T17 灾厄图天生固定 6 词（map_force_6_mods）；T16.5 原始者图（originator）复用 T17 词缀池但按常规 4/5/6 词生成。
  const isForcedSixPool = isUberPool && resolvedTier === 'uber'
  const useExaltedBeforeBase = !isForcedSixPool && kind !== 'heist' && Boolean(profile.exalted?.enabled) && profile.exalted?.timing === 'beforeBase'
  const forceSix = isForcedSixPool || useExaltedBeforeBase
  const statIds = statIdsFor(serverId, catalog, kind)
  const blacklist = expandMatchTerms(conditions.blacklist || [], kind, termAliases)
  const whitelist = expandMatchTerms(conditions.whitelist || [], kind, termAliases)
  const rawRequiredMods = conditions.requiredMods || []
  const rawRequiredGroups = expandRequiredGroups(rawRequiredMods, kind, termAliases)
  const limits = { prefix: pool.prefixLimit ?? 3, suffix: pool.suffixLimit ?? 3 }
  const baseTags = basePoolTagsFor(pool, resolvedTier)
  const uberExtraTags = isUberPool ? [UBER_PREFIX_TAG, UBER_SUFFIX_TAG] : null
  const candidatePoolMods = resolveDistributionPoolMods(pool, catalog)

  const poolMods = candidatePoolMods.filter(mod => {
    if (!['prefix', 'suffix'].includes(mod.side) || !mod.id || !mod.groups?.length || !mod.lines?.length) return false
    if (Number.isFinite(pool.maxLevel) && mod.level > pool.maxLevel) return false
    const baseWeight = resolvePoolModWeight(pool, mod, null, resolvedTier)
    if (baseWeight > 0) return true
    return Boolean(uberExtraTags && resolvePoolModWeight(pool, mod, uberExtraTags, resolvedTier) > 0)
  })
  const hasDynamicTags = isUberPool && poolMods.some(mod => resolvePoolModWeight(pool, mod, null, resolvedTier) <= 0)

  // 检测每条必出词缀是否在当前参考池存在（区分“黑名单冲突”与“离线词缀池未收录 / 仅 T17 可出”）
  const unmatchedRequiredMods = []
  const matchedRequiredMods = []
  const uberPool = kind === 'atlas' && resolvedTier !== 'uber'
    ? (catalog?.pools || []).find(p => p.kind === 'atlas' && p.id === 'Maps_uber_tier')
    : null
  let requiredOnlyInUber = false

  for (let idx = 0; idx < rawRequiredMods.length; idx++) {
    const term = rawRequiredMods[idx]
    const group = rawRequiredGroups[idx]
    const existsInPool = poolMods.some(mod => mod.lines.some(line => group.some(candidate => matchMapLine(line, candidate))))
    if (existsInPool) {
      matchedRequiredMods.push(term)
    } else {
      unmatchedRequiredMods.push(term)
      if (uberPool) {
        const existsInUber = (uberPool.mods || []).some(mod => (
          resolvePoolModWeight(uberPool, mod, null, 'uber') > 0
          && (mod.lines || []).some(line => group.some(candidate => matchMapLine(line, candidate)))
        ))
        if (existsInUber) requiredOnlyInUber = true
      }
    }
  }

  // 若部分或全部必出词缀不在当前参考池中，基底数值参考仍基于当前池已匹配的必出词缀正常计算，
  // 避免所有基底属性进度条坍塌为“当前词缀池无此属性”。
  const effectiveConditions = unmatchedRequiredMods.length === 0
    ? conditions
    : {
        ...conditions,
        requiredMods: matchedRequiredMods,
        requiredCount: matchedRequiredMods.length === 0
          ? 0
          : conditions.requiredMode === 'atLeast'
            ? Math.min(conditions.requiredCount, matchedRequiredMods.length)
            : matchedRequiredMods.length
      }

  const requiredGroups = expandRequiredGroups(effectiveConditions.requiredMods || [], kind, termAliases)
  const allRequiredMask = requiredGroups.length ? ((1n << BigInt(requiredGroups.length)) - 1n) : 0n

  const allItems = []
  const safeItems = []
  for (const mod of poolMods) {
    const isBlack = mod.lines.some(line => blacklist.some(term => matchMapLine(line, term)))
    const isWhite = whitelist.length > 0 && mod.lines.some(line => whitelist.some(term => matchMapLine(line, term)))
    const reqMask = requiredMaskForLines(mod.lines, requiredGroups)
    const stats = avgStatsOf(mod, statIds)
    const baseWeight = resolvePoolModWeight(pool, mod, null, resolvedTier)
    let requiresTag = null
    let weight = baseWeight
    if (baseWeight <= 0 && uberExtraTags) {
      const unlockEntry = (mod.spawnWeights || []).find(entry => uberExtraTags.includes(entry.tag) && Number(entry.weight) > 0)
      requiresTag = unlockEntry?.tag || null
      weight = Math.max(0, Number(unlockEntry?.weight) || 0)
    }
    const addsTags = Array.isArray(mod.addsTags) ? mod.addsTags : []
    const item = { id: mod.id, side: mod.side, groups: mod.groups, weight, requiresTag, addsTags, isBlack, isWhite, reqMask, stats }
    allItems.push(item)
    if (!isBlack) safeItems.push(item)
  }

  const exactMaxByKey = new Map()
  const statKeysToBound = new Set([
    ...displayKeys,
    ...effectiveConditions.mandatory.map(c => c.key),
    ...effectiveConditions.optional.map(c => c.key)
  ])
  for (const key of statKeysToBound) {
    exactMaxByKey.set(key, computeExactStatMax(pool, key, effectiveConditions, forceSix, statIds, termAliases, poolMods, hasDynamicTags, resolvedTier))
  }

  // 在当前参考池下检查常规条件是否联合可达（含 T17/T16.5 动态标签与多属性槽位联合可行性）
  let possibleInPool
  if (hasDynamicTags) {
    const hasValidCombo = [...exactMaxByKey.values()].some(v => v !== null)
    const mandatoryReachable = effectiveConditions.mandatory.every(c => {
      const bound = exactMaxByKey.get(c.key)
      return bound !== null && bound >= c.value
    })
    const optionalReachable = !effectiveConditions.optional.length || (
      effectiveConditions.optional.filter(c => {
        const bound = exactMaxByKey.get(c.key)
        return bound !== null && bound >= c.value
      }).length >= effectiveConditions.selectedCount
    )
    if (!hasValidCombo || !mandatoryReachable || !optionalReachable) {
      possibleInPool = false
    } else if (effectiveConditions.mandatory.length + effectiveConditions.optional.length <= 1 && !effectiveConditions.requiredMods.length) {
      possibleInPool = true
    } else {
      const dynamicBudget = { remaining: 60000, deadline: performance.now() + 800 }
      const dynamicCheck = searchDynamicPool(pool, effectiveConditions, dynamicBudget, forceSix, statIds, termAliases, poolMods, resolvedTier)
      possibleInPool = dynamicCheck.state !== 'impossible'
    }
  } else {
    const poolBudget = { remaining: 50000, deadline: performance.now() + 800 }
    const poolCheck = searchPool(pool, effectiveConditions, poolBudget, forceSix, statIds, termAliases)
    possibleInPool = poolCheck.state !== 'impossible'
  }

  const seedTierTag = resolvedTier === 'uber' ? 2 : (resolvedTier === 'originator' ? 1 : 0)
  const rand = mulberry32(0x9E3779B9 ^ (samples << 3) ^ (forceSix ? 1 : 0) ^ (seedTierTag << 1))
  const validRollStatRecords = []
  let validAffixRollCount = 0
  let fullMatchRollCount = 0

  for (let i = 0; i < samples; i++) {
    const initialCount = sampleRareAffixCount(rand, isForcedSixPool)
    const usedGroups = new Set()
    const usedIds = new Set()
    const activeTags = hasDynamicTags ? new Set(baseTags) : null
    let pUsed = 0, sUsed = 0, hitBlack = false, hitWhite = false, reqMask = 0n
    const totals = { ...(pool.baseStats || {}) }

    const drawOneSlot = () => {
      const picked = pickWeightedMod(allItems, rand, usedGroups, usedIds, pUsed, sUsed, limits, activeTags)
      if (!picked) return false
      usedIds.add(picked.id)
      picked.groups.forEach(g => usedGroups.add(g))
      if (picked.side === 'prefix') pUsed += 1
      else sUsed += 1
      if (picked.isBlack) hitBlack = true
      if (picked.isWhite) hitWhite = true
      reqMask |= picked.reqMask
      if (activeTags && picked.addsTags.length) {
        for (const tag of picked.addsTags) activeTags.add(tag)
      }
      for (const [k, v] of Object.entries(picked.stats)) {
        totals[k] = (totals[k] ?? 0) + v
      }
      return true
    }

    let pickedCount = 0
    for (let slot = 0; slot < initialCount; slot++) {
      if (!drawOneSlot()) break
      pickedCount += 1
    }

    // 崇高石「补满冲基底（beforeBase）」忠实模拟两阶段门控（与 map_rolling_template.py 一致）：
    // 仅在初始 4/5/6 词命中有效白名单或（无黑名单且必出词缀已全部满足）时才用崇高补满至 6 词并复检黑名单。
    if (useExaltedBeforeBase && pickedCount < 6) {
      const initialMeetsRequired = meetsRequiredMask(reqMask, effectiveConditions, allRequiredMask)
      const shouldFill = conditions.listPriority === 'blacklist'
        ? (!hitBlack && (hitWhite || initialMeetsRequired))
        : (hitWhite || (!hitBlack && initialMeetsRequired))
      if (shouldFill) {
        for (let slot = pickedCount; slot < 6; slot++) {
          if (!drawOneSlot()) break
        }
      }
    }

    const meetsRequired = meetsRequiredMask(reqMask, effectiveConditions, allRequiredMask)
    if (!hitBlack && meetsRequired) {
      validAffixRollCount += 1
      validRollStatRecords.push({ totals, weight: 1 / samples })
    }

    const meetsNormal = !hitBlack && meetsRequired && meets(totals, effectiveConditions)
    const passed = conditions.listPriority === 'blacklist'
      ? (!hitBlack && (hitWhite || meetsNormal))
      : (hitWhite || meetsNormal)
    if (passed) fullMatchRollCount += 1
  }

  // 当必出词缀或严苛黑名单导致朴素抽样命中样本偏少（< 400）时，
  // 使用严格无偏重要度采样（Exact Subset-DP IS）同时精确估计单属性分布、词缀合格率与低概率常规达标率。
  const hasAffixFilter = conditions.blacklist.length > 0 || effectiveConditions.requiredMods.length > 0
  let distributionRecords = validRollStatRecords
  let affixPassRate = samples > 0 ? validAffixRollCount / samples : 0
  let overallProbability = samples > 0 ? fullMatchRollCount / samples : 0
  let usedImportanceSampling = false

  if (possibleInPool && hasAffixFilter && validRollStatRecords.length < 400) {
    const isRecords = runImportanceSampling({
      allItems,
      safeItems,
      requiredGroups,
      conditions: effectiveConditions,
      allRequiredMask,
      limits,
      isForcedSixPool,
      useExaltedBeforeBase,
      poolBaseStats: pool.baseStats,
      poolBaseTags: baseTags,
      hasDynamicTags,
      rand: mulberry32(0x51F3A12B ^ (forceSix ? 1 : 0) ^ (seedTierTag << 2)),
      totalBudget: Math.min(2400, samples)
    })
    if (isRecords.length > 0) {
      const isAffixRate = isRecords.reduce((sum, r) => sum + r.weight, 0)
      if (isAffixRate > 0) {
        usedImportanceSampling = true
        distributionRecords = isRecords
        affixPassRate = Math.min(1, isAffixRate)
        const isNormalPassRate = Math.min(1, isRecords.reduce((sum, r) => sum + (meets(r.totals, effectiveConditions) ? r.weight : 0), 0))
        if (whitelist.length === 0) {
          overallProbability = isNormalPassRate
        } else if (fullMatchRollCount === 0 && isNormalPassRate > 0) {
          overallProbability = isNormalPassRate
        }
      }
    }
  }

  const totalDistWeight = distributionRecords.reduce((sum, r) => sum + r.weight, 0)

  const statsSummary = displayKeys.map(key => {
    const exactMax = exactMaxByKey.get(key) ?? null
    const mandatoryCond = conditions.mandatory.find(c => c.key === key)
    const optionalCond = conditions.optional.find(c => c.key === key)
    const currentValue = mandatoryCond
      ? mandatoryCond.value
      : optionalCond
        ? optionalCond.value
        : null

    if (exactMax === null || exactMax <= 0) {
      return {
        key,
        label: STAT_LABELS[key] || key,
        available: false,
        uberOnly: kind === 'atlas' && resolvedTier === 'top' && UBER_ONLY_ATLAS_STATS.has(key),
        min: 0,
        max: 0,
        greenUntil: 0,
        yellowUntil: 0,
        currentValue,
        currentProbability: currentValue === null ? null : (currentValue <= 0 ? affixPassRate : 0),
        conditionalProbability: currentValue === null ? null : (currentValue <= 0 ? 1 : 0),
        affixPassRate,
        exceedsMax: currentValue !== null && currentValue > 0
      }
    }

    const weightedDesc = distributionRecords
      .map(record => ({ value: Math.max(0, Number(record.totals[key] || 0)), weight: record.weight }))
      .sort((a, b) => b.value - a.value)

    const sampleMax = weightedDesc.length ? Math.round(weightedDesc[0].value) : 0
    const max = Math.max(exactMax, sampleMax)
    const rawGreen = totalDistWeight > 0 ? weightedThresholdForAtLeastProbability(weightedDesc, totalDistWeight, 0.5) : 0
    const rawYellow = totalDistWeight > 0 ? weightedThresholdForAtLeastProbability(weightedDesc, totalDistWeight, 0.1) : 0
    const greenUntil = Math.min(max, Math.max(0, rawGreen))
    const yellowUntil = Math.min(max, Math.max(greenUntil, rawYellow))

    const conditionalProbability = currentValue === null
      ? null
      : currentValue > max
        ? 0
        : totalDistWeight > 0
          ? weightedProbabilityAtLeast(weightedDesc, totalDistWeight, currentValue)
          : (currentValue <= 0 ? 1 : 0)

    // 统一口径：单属性右侧展示的概率按「单次洗出（计入黑名单与必出词缀）」计算，
    // 确保单数值条件且无白名单时与顶部「综合单次」严格一致；同时保留 conditionalProbability 供悬停拆解。
    const currentProbability = conditionalProbability === null
      ? null
      : Math.min(1, Math.max(0, affixPassRate * conditionalProbability))

    return {
      key,
      label: STAT_LABELS[key] || key,
      available: true,
      uberOnly: false,
      min: 0,
      max,
      greenUntil,
      yellowUntil,
      currentValue,
      currentProbability,
      conditionalProbability,
      affixPassRate,
      exceedsMax: currentValue !== null && currentValue > max
    }
  })

  const hasAnyCondition = (
    conditions.mandatory.length > 0
    || conditions.optional.length > 0
    || conditions.blacklist.length > 0
    || conditions.whitelist.length > 0
    || effectiveConditions.requiredMods.length > 0
  )

  // 可达但低于采样分辨率（命中 0 次）时，统一标记为 null（UI 展示 < 0.01%（极低）），避免 0 与 <0.1% 倒挂。
  if (overallProbability === 0 && possibleInPool) {
    overallProbability = null
  }

  return {
    referenceTier: resolvedTier,
    poolId: pool.id,
    forceSix,
    sampleCount: samples,
    usedImportanceSampling,
    hasAffixFilter,
    possibleInReferenceTier: possibleInPool,
    unmatchedRequiredMods,
    requiredOnlyInUber,
    stats: statsSummary,
    overall: {
      configured: hasAnyCondition,
      passProbability: overallProbability,
      expectedRolls: overallProbability && overallProbability > 0 ? Math.max(1, Math.round(1 / overallProbability)) : null,
      affixPassRate,
      hasAffixFilter,
      hasWhitelist: whitelist.length > 0
    }
  }
}

export function analyzeMapFeasibility({ kind, profile = {}, catalog, maxNodes = 200000, serverId = 'cn', referenceTier = null, termAliases = null }) {
  const meta = { snapshotDate: catalog?.snapshotDate, gameVersion: catalog?.gameVersion }
  const unknown = reasons => ({ status: 'unknown', reasons, ...meta })
  try {
    if (!Number.isInteger(maxNodes) || maxNodes < 0 || maxNodes > 1000000) return unknown(['计算预算无效'])
    if (serverId === 'international') {
      if (catalog?.server && catalog.server !== 'international') return unknown(['当前词缀快照与国际服不匹配'])
      if (catalog?.gameVersion && !String(catalog.gameVersion).startsWith('3.30')) return unknown(['当前词缀快照版本与国际服不匹配'])
    }
    const conditions = normalizeConditions(kind, profile.match, serverId, catalog)
    const pools = catalog?.pools?.filter(p => p.kind === kind)
    if (!pools?.length) return unknown(['当前类别缺少离线词缀目录'])
    // 默认“达标后补满”不参与可行性与概率计算；仅“补满冲基底（beforeBase）”按 6 词计算。
    const forceSix = kind !== 'heist' && Boolean(profile.exalted?.enabled) && profile.exalted?.timing === 'beforeBase'
    const statIds = statIdsFor(serverId, catalog, kind)
    const distributions = analyzeMapStatDistributions({ kind, profile, catalog, serverId, referenceTier, termAliases })

    const search = c => {
      const budget = { remaining: maxNodes, deadline: performance.now() + 2000 }, results = []
      for (const pool of pools) {
        const result = searchPool(pool, c, budget, forceSix, statIds, termAliases)
        if (result.state === 'possible') return result
        results.push(result)
      }
      const coverage = catalog.coverage?.[kind]
      const reasons = [...new Set(results.flatMap(r => r.reasons || []))]
      if (!coverage?.complete) reasons.push(...(coverage?.reasons || ['当前类别覆盖范围未经核实']))
      if (reasons.length || results.some(r => r.state === 'unknown')) return { state: 'unknown', reasons }
      const requested = [...new Set([...c.mandatory, ...c.optional].map(x => x.key))]
      return { state: 'impossible', upperBounds: Object.fromEntries(requested.map(k => [k, Math.max(...results.map(r => r.upperBounds?.[k] ?? 0))])) }
    }
    const filtered = search(conditions)
    const details = {
      conditions: [
        ...conditions.mandatory.map(c => ({ ...c, mode: 'mandatory' })),
        ...conditions.optional.map(c => ({ ...c, mode: 'optional' }))
      ],
      selectedCount: conditions.selectedCount,
      blacklist: conditions.blacklist,
      requiredMods: conditions.requiredMods,
      requiredMode: conditions.requiredMode,
      requiredCount: conditions.requiredCount,
      distributions,
      ...meta
    }
    if (filtered.state === 'possible') {
      return {
        status: 'possible',
        witness: filtered.witness,
        reasons: ['已找到符合当前条件的普通词缀组合'],
        ...details
      }
    }
    const unfiltered = conditions.blacklist.length ? search({ ...conditions, blacklist: [] }) : filtered
    if (unfiltered.state === 'impossible') {
      const reason = conditions.requiredMods.length
        ? '移除黑名单后，仍没有合法组合能同时满足当前基底与必出词缀条件'
        : '移除黑名单后，仍没有合法组合能同时满足当前条件'
      return { status: 'conditions-impossible', reasons: [reason], upperBounds: unfiltered.upperBounds, ...details }
    }
    if (filtered.state === 'impossible' && unfiltered.state === 'possible') {
      const reason = conditions.requiredMods.length
        ? '黑名单排除后，没有合法组合能同时满足当前基底与必出词缀条件'
        : '黑名单排除后，没有合法组合能同时满足当前条件'
      return { status: 'blacklist-impossible', reasons: [reason], upperBounds: filtered.upperBounds, ...details }
    }
    return { ...unknown([...new Set([...(filtered.reasons || []), ...(unfiltered.reasons || [])])]), ...details }
  } catch (error) {
    return unknown([error.message || '判定数据无效'])
  }
}
