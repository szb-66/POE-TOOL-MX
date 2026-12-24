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

const RANGE_TOKEN_RE = /\(\s*([+-]?\d+(?:\.\d+)?)\s*[—–-]\s*([+-]?\d+(?:\.\d+)?)\s*\)/g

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
  let isCraftedOnly = target.source === 'crafted'

  if (modifier) {
    if (target.minTierId) {
      tierObj = (modifier.tiers || []).find((t) => t.id === target.minTierId) || null
      if (tierObj) isCraftedOnly = false
      if (!tierObj) {
        const craftedOpt = (modifier.craftedOptions || []).find((o) =>
          o.id === target.minTierId || o.optionId === target.minTierId || o.craftId === target.minTierId
        )
        if (craftedOpt) {
          tierObj = craftedOpt
          isCraftedOnly = !(modifier.tiers && modifier.tiers.length > 0) || Boolean(target.isCraftedOnSource)
        }
      }
    }
    if (!tierObj && Number(target.tierNumber) > 0) {
      tierObj = (modifier.tiers || []).find((t) => Number(t.tier) === Number(target.tierNumber)) || null
      if (tierObj) isCraftedOnly = false
    }
    if (!tierObj && Array.isArray(modifier.tiers) && modifier.tiers.length > 0) {
      tierObj = modifier.tiers[0]
      isCraftedOnly = false
    }
    if (!tierObj && Array.isArray(modifier.craftedOptions) && modifier.craftedOptions.length > 0) {
      tierObj = modifier.craftedOptions[0]
      isCraftedOnly = true
    }
  } else if (target.minTierId) {
    const found = findTierByIdAcrossDataset(modifiers, target.minTierId)
    if (found) {
      tierObj = found.tier
      isCraftedOnly = found.kind === 'crafted' && !(found.modifier?.tiers?.length > 0)
    }
  }

  const rawText = tierObj?.text || target.text || ''
  const rendered = renderTierThresholdText(rawText, tierObj?.values || target.values || [])
  if (!rendered) return null
  return {
    text: rendered,
    crafted: Boolean(isCraftedOnly)
  }
}

function resolveEldritchTargetLine(dataset, source, spec) {
  if (!spec || spec.enabled === false) return null
  const families = Array.isArray(dataset?.eldritchImplicitFamilies) ? dataset.eldritchImplicitFamilies : []
  const family = spec.familyId
    ? families.find((f) => f.id === spec.familyId)
    : families.find((f) => f.source === source && (f.tiers || []).some((t) => t.id === spec.tierId))
  const desiredTier = Number(spec.minTier ?? spec.tier) || 1
  const tierObj = family?.tiers?.find((t) => (spec.tierId && t.id === spec.tierId) || Number(t.tier) === desiredTier)
    || family?.tiers?.find((t) => Number(t.tier) === desiredTier)
    || family?.tiers?.[0]
    || null
  const rawText = tierObj?.text || spec.text || ''
  const rendered = renderTierThresholdText(rawText, tierObj?.values || [])
  return rendered || null
}

/**
 * 从结构化试算目标或起手底材描述合成合法的 POE1 装备文本与查价约束参数。
 */
export function synthesizeMarketQuoteRequest(dataset, request = {}) {
  const kind = request?.kind === 'base' ? 'base' : 'finished'
  const exactBase = request?.exactBase !== false

  if (typeof request?.itemText === 'string' && request.itemText.trim()) {
    return {
      ok: true,
      kind,
      exactBase,
      itemText: request.itemText.trim(),
      minItemLevel: kind === 'base' && Number(request.itemLevel) > 0 ? Math.trunc(Number(request.itemLevel)) : null,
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
        fracturedLine = renderTierThresholdText(hit.tier.text, hit.tier.values)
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
      minItemLevel: itemLevel,
      rarityFilter: 'nonunique',
      stateFilters,
      statThresholds: request.statThresholds || null
    }
  }

  // kind === 'finished'
  const rawTargets = (request.explicitTargets || []).filter((t) => t && t.enabled !== false && !t.unmapped)
  const rawPools = Array.isArray(request.targetPools) ? request.targetPools : []
  const hasPoolPayload = rawPools.length > 0

  const pinnedTargets = hasPoolPayload
    ? rawTargets.filter((t) => Boolean(t.pinned))
    : rawTargets

  const explicitLines = []
  for (const target of pinnedTargets) {
    const resolved = resolveExplicitTargetLine(modifiers, target, isEn)
    if (!resolved) continue
    for (const line of resolved.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      explicitLines.push(resolved.crafted ? `${line} (crafted)` : line)
    }
  }

  const exarchLine = resolveEldritchTargetLine(dataset, 'exarch', request.eldritchTargets?.exarch)
  const eaterLine = resolveEldritchTargetLine(dataset, 'eater', request.eldritchTargets?.eater)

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

  // 为每个 optionalMinCount > 0 的匹配池逐条构造独立解析请求 `statCountGroups`（杜绝合并进 itemText 引发 mergeStatIntoList 叠加污染！）
  const statCountGroups = []
  if (hasPoolPayload) {
    const pinnedGroupIds = new Set(pinnedTargets.map((t) => t.groupId).filter(Boolean))
    const poolBuckets = new Map()
    const orderedPools = []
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
      if (target.groupId && pinnedGroupIds.has(target.groupId)) continue
      bucket.optionalTargets.push(target)
    }

    for (const bucket of orderedPools) {
      const effectiveTargetCount = bucket.targetCount !== null
        ? bucket.targetCount
        : (bucket.pinnedCount + bucket.optionalTargets.length)
      const optionalMinCount = Math.max(0, effectiveTargetCount - bucket.pinnedCount)
      if (optionalMinCount <= 0 || !bucket.optionalTargets.length) continue

      const entries = []
      for (const target of bucket.optionalTargets) {
        const resolved = resolveExplicitTargetLine(modifiers, target, isEn)
        const text = resolved?.text || String(target.text || '').trim()
        entries.push({
          id: target.id || target.modifierId || target.goalId || '',
          label: target.name || text,
          text,
          crafted: Boolean(resolved?.crafted),
          groupId: target.groupId || '',
          affixType: bucket.side
        })
      }
      if (entries.length > 0) {
        statCountGroups.push({
          poolId: bucket.id,
          side: bucket.side,
          label: bucket.label,
          minCount: optionalMinCount,
          entries
        })
      }
    }
  }

  return {
    ok: true,
    kind: 'finished',
    exactBase,
    itemText: sections.map((lines) => lines.join('\n')).join('\n--------\n'),
    baseItemText,
    minItemLevel: null,
    rarityFilter: request.rarityFilter || 'nonunique',
    stateFilters: request.stateFilters || null,
    statThresholds: request.statThresholds || null,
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
      rarityFilter: synthesized.rarityFilter,
      stateFilters: synthesized.stateFilters,
      statThresholds: synthesized.statThresholds,
      statCountGroups: synthesized.statCountGroups || null,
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
        rarityFilter: synthesized.rarityFilter,
        stateFilters: synthesized.stateFilters,
        dcRateOverride: fallbackDcRate,
        signal
      })
      const result = {
        ...quoted,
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
      message: error?.name === 'AbortError' ? '市集询价已取消' : (error?.message || '市集询价异常')
    })).finally(() => {
      this.inFlight.delete(cacheKey)
    })

    this.inFlight.set(cacheKey, pending)
    return structuredClone(await pending)
  }
}
