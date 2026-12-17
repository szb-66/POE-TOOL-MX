import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../chaosRecipe/errors.js'
import { encodeTradeQueryId } from '../priceCheck/queryId.js'
import {
  isCatalogEntryAvailableForProvider,
  isCatalogStatQueryable,
  resolveStatLocalDomain
} from '../priceCheck/catalogCore.js'

const INFLUENCE_FILTER_KEY = Object.freeze({
  shaper: 'shaper_item',
  elder: 'elder_item',
  crusader: 'crusader_item',
  redeemer: 'redeemer_item',
  hunter: 'hunter_item',
  warlord: 'warlord_item'
})

const ARMOUR_LOCAL_CLASSES = new Set([
  'BodyArmour', 'Body Armour', 'Body Armours', 'Helmet', 'Helmets', 'Gloves', 'Boots', 'Shield', 'Shields',
  '胸甲', '头盔', '头部', '手套', '鞋子', '长靴', '盾', '盾牌'
])

const WEAPON_LOCAL_CLASSES = new Set([
  'Claw', 'Claws', 'Dagger', 'Daggers', 'RuneDagger', 'Rune Dagger', 'Rune Daggers',
  'Wand', 'Wands', 'OneHandSword', 'One Hand Sword', 'One Hand Swords', 'One Handed Sword', 'One Handed Swords',
  'ThrustingOneHandSword', 'Thrusting One Hand Sword', 'Thrusting One Hand Swords',
  'OneHandAxe', 'One Hand Axe', 'One Hand Axes', 'One Handed Axe', 'One Handed Axes',
  'OneHandMace', 'One Hand Mace', 'One Hand Maces', 'One Handed Mace', 'One Handed Maces',
  'Sceptre', 'Sceptres', 'Bow', 'Bows', 'Staff', 'Staves', 'Warstaff', 'Warstaves',
  'TwoHandSword', 'Two Hand Sword', 'Two Hand Swords', 'Two Handed Sword', 'Two Handed Swords',
  'TwoHandAxe', 'Two Hand Axe', 'Two Hand Axes', 'Two Handed Axe', 'Two Handed Axes',
  'TwoHandMace', 'Two Hand Mace', 'Two Hand Maces', 'Two Handed Mace', 'Two Handed Maces',
  'FishingRod', 'Fishing Rod', 'Fishing Rods',
  '爪', '匕首', '符文匕首', '法杖', '单手剑', '细剑', '单手斧', '单手锤', '权杖',
  '弓', '长杖', '战杖', '双手剑', '双手斧', '双手锤', '钓鱼竿', '鱼竿'
])

const ARMOUR_LOCAL_GROUPS = new Set([
  'BaseLocalDefences',
  'DefencesPercent',
  'DefencesPercentAndStunRecovery',
  'BaseLocalDefencesAndLife'
])

const WEAPON_LOCAL_GROUPS = new Set([
  'LocalPhysicalDamagePercent',
  'LocalIncreasedPhysicalDamagePercentAndAccuracyRating',
  'LightningDamage',
  'ColdDamage',
  'FireDamage',
  'PhysicalDamage',
  'ChaosDamage',
  'IncreasedAttackSpeed',
  'Accuracy',
  'LifeLeech',
  'ManaLeech',
  'PoisonChance'
])

function resolveItemClassLocalDomain(itemClass = '') {
  const value = String(itemClass || '').trim()
  if (!value) return 'none'
  if (ARMOUR_LOCAL_CLASSES.has(value)) return 'armour'
  if (WEAPON_LOCAL_CLASSES.has(value)) return 'weapon'
  return 'none'
}

const NEGATIVE_LINE_PATTERN = /(?:reduced duration|less duration|reduced effect|生效时间缩短|持续时间总降|效果降低)/i

const catalogIndexCache = new WeakMap()

function normalizeStatPattern(text = '') {
  return String(text || '')
    .replace(/\(?[+\-]?\d+(?:\.\d+)?\s*[—–-]\s*[+\-]?\d+(?:\.\d+)?\)?/g, '#')
    .replace(/[+\-]?\d+(?:\.\d+)?/g, '#')
    .replace(/数值/g, '#')
    .replace(/[+\-]?#+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function getCatalogStatIndex(catalog) {
  if (!catalog || typeof catalog !== 'object') return new Map()
  if (catalogIndexCache.has(catalog)) return catalogIndexCache.get(catalog)
  const index = new Map()
  for (const stat of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, stat)) continue
    const rawExplicit = stat?.ids?.explicit
    const explicitId = Array.isArray(rawExplicit) ? rawExplicit[0] : rawExplicit
    if (!explicitId || !isCatalogStatQueryable(catalog, explicitId)) continue
    const primaryMatcherKey = normalizeStatPattern(stat.matchers?.[0] || '')
    const negatedKeys = new Set(
      (stat.negatedMatchers || []).map(normalizeStatPattern).filter(Boolean)
    )
    const entry = {
      id: explicitId,
      label: String(stat.label || ''),
      local: Boolean(stat.local),
      statDomain: stat.local ? resolveStatLocalDomain(explicitId) : 'global',
      primaryMatcherKey
    }
    const candidates = [stat.label, ...(stat.matchers || []), ...(stat.refs || [])]
    for (const candidate of candidates) {
      const key = normalizeStatPattern(candidate)
      if (!key) continue
      const isNegated = negatedKeys.has(key)
      const candidateItem = {
        ...entry,
        officialPrimary: Boolean(primaryMatcherKey) && key === primaryMatcherKey,
        negated: isNegated
      }
      const bucket = index.get(key)
      if (bucket) {
        const existing = bucket.find((item) => item.id === entry.id)
        if (!existing) bucket.push(candidateItem)
        else {
          if (candidateItem.officialPrimary) existing.officialPrimary = true
          if (isNegated) existing.negated = true
        }
      } else {
        index.set(key, [candidateItem])
      }
    }
  }
  catalogIndexCache.set(catalog, index)
  return index
}

function pickBestStatCandidate(candidates = [], { preferLocal = false, itemDomain = 'none' } = {}) {
  if (!candidates.length) return null
  const primaryMatches = candidates.filter((c) => c.officialPrimary)
  const pool = primaryMatches.length === 1 && candidates.length > 1 && candidates.every((c) => !c.local || c.officialPrimary)
    ? primaryMatches
    : candidates
  const domainMatches = (candidate) => {
    if (!candidate.local) return true
    if (itemDomain === 'none') return false
    if (candidate.statDomain === 'any') return true
    return candidate.statDomain === itemDomain
  }
  if (preferLocal && itemDomain !== 'none') {
    const localMatch = pool.find((c) => c.local && domainMatches(c))
    if (localMatch) return localMatch
  } else {
    const globalMatch = pool.find((c) => !c.local)
    if (globalMatch) return globalMatch
  }
  const compatible = pool.find(domainMatches)
  return compatible || pool[0]
}

function extractLineMinValue(lineText = '') {
  const rangeMatch = String(lineText).match(/\(?([+\-]?\d+(?:\.\d+)?)\s*[—–-]\s*([+\-]?\d+(?:\.\d+)?)\)?/)
  if (rangeMatch) return Number(rangeMatch[1])
  const singleMatch = String(lineText).match(/([+\-]?\d+(?:\.\d+)?)/)
  return singleMatch ? Number(singleMatch[1]) : null
}

/**
 * 将解析后的改造目标词缀转换为官方 Trade stat filter 列表。
 */
export function resolveTargetTradeStatFilters(resolvedTarget, { catalog, itemClass = '' } = {}) {
  const index = getCatalogStatIndex(catalog)
  const itemDomain = resolveItemClassLocalDomain(itemClass)
  const preferLocal = (itemDomain === 'armour' && ARMOUR_LOCAL_GROUPS.has(resolvedTarget.groupId))
    || (itemDomain === 'weapon' && WEAPON_LOCAL_GROUPS.has(resolvedTarget.groupId))

  const tryExact = (pattern) => {
    const hits = index.get(normalizeStatPattern(pattern))
    return hits?.length ? pickBestStatCandidate(hits, { preferLocal, itemDomain }) : null
  }

  const buildStatFilter = (hit, minVal) => {
    if (!Number.isFinite(minVal) || !(minVal > 0)) return { id: hit.id }
    return {
      id: hit.id,
      value: hit.negated ? { max: -minVal } : { min: minVal }
    }
  }

  // 1. 优先尝试整体匹配（单行词缀或官方本身为多行复合 stat）
  const wholeMatch = tryExact(resolvedTarget.effectKey)
    || tryExact(resolvedTarget.cnEffectKey)
    || tryExact(resolvedTarget.enEffectKey)
  if (wholeMatch) {
    const minVal = resolvedTarget.minValues?.[0]
    return [buildStatFilter(wholeMatch, minVal)]
  }

  // 2. 多行词缀拆行解析（跳过纯负面效果行，如药剂「生效时间缩短 #%」）
  const cnLines = String(resolvedTarget.cnEffectKey || resolvedTarget.effectKey || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const enLines = String(resolvedTarget.enEffectKey || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const textLines = String(resolvedTarget.thresholdTierText || resolvedTarget.bestTierText || '').split('\n').map((s) => s.trim()).filter(Boolean)
  const lineCount = Math.max(cnLines.length, enLines.length)
  const filters = []

  for (let i = 0; i < lineCount; i += 1) {
    const cnLine = cnLines[i] || ''
    const enLine = enLines[i] || ''
    if (lineCount > 1 && (NEGATIVE_LINE_PATTERN.test(cnLine) || NEGATIVE_LINE_PATTERN.test(enLine))) {
      continue
    }
    const hit = (cnLine ? tryExact(cnLine) : null) || (enLine ? tryExact(enLine) : null)
    if (!hit) continue
    const minVal = extractLineMinValue(textLines[i] || '') ?? resolvedTarget.minValues?.[i] ?? null
    filters.push(buildStatFilter(hit, minVal))
  }

  return filters
}

/**
 * 构造 Tab 1 裸底材 / 势力底材 / 星团底材的官方 Trade 查询 payload。
 */
export function buildBaseTradeQuery({ entry, serverId = 'cn' } = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少底材查询对象')
  }
  const typeName = serverId === 'cn'
    ? String(entry.baseTypeCn || entry.baseTypeEn || '').trim()
    : String(entry.baseTypeEn || entry.baseTypeCn || '').trim()
  if (!typeName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效底材名称')
  }

  const typeFilters = {
    rarity: { option: 'nonunique' }
  }
  if (Number(entry.itemLevel) > 0) {
    typeFilters.ilvl = { min: Math.trunc(Number(entry.itemLevel)) }
  }

  const miscFilters = {
    corrupted: { option: 'false' }
  }
  const influences = Array.isArray(entry.influences) ? entry.influences : []
  for (const inf of influences) {
    const key = INFLUENCE_FILTER_KEY[String(inf).toLowerCase()]
    if (key) miscFilters[key] = { option: 'true' }
  }

  const statFilters = []
  if (entry.kind === 'clusterJewel') {
    if (entry.enchantOptionId != null && String(entry.enchantOptionId).trim()) {
      statFilters.push({
        id: 'enchant.stat_3948993189',
        value: { option: Number(entry.enchantOptionId) || String(entry.enchantOptionId) }
      })
    }
    if (Number(entry.passiveCount) > 0) {
      const count = Math.trunc(Number(entry.passiveCount))
      statFilters.push({
        id: 'enchant.stat_3086156145',
        value: { min: count, max: count }
      })
    }
  }

  return {
    query: {
      status: { option: 'online' },
      type: typeName,
      stats: [{ type: 'and', filters: statFilters }],
      filters: {
        type_filters: { filters: typeFilters },
        misc_filters: { filters: miscFilters }
      }
    },
    sort: { price: 'asc' }
  }
}

/**
 * 构造 Tab 2 改造词缀组合的官方 Trade 查询 payload。
 */
export function buildAltComboTradeQuery({
  combo,
  resolvedTargets = [],
  catalog = null,
  serverId = 'cn',
  rarityMode = 'magic',
  itemClass = ''
} = {}) {
  const typeName = serverId === 'cn'
    ? String(combo?.baseNameCn || combo?.baseNameEn || '').trim()
    : String(combo?.baseNameEn || combo?.baseNameCn || '').trim()
  if (!typeName) {
    throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效底材名称')
  }

  const statFilters = []
  const unresolvedTargets = []
  for (const target of resolvedTargets) {
    const resolved = resolveTargetTradeStatFilters(target, { catalog, itemClass })
    if (resolved.length) {
      statFilters.push(...resolved)
    } else {
      unresolvedTargets.push(target.labelCn || target.effectKey || target.groupId)
    }
  }

  if (!statFilters.length) {
    throw new ChaosRecipeError(
      CHAOS_ERROR_CODES.API_INCOMPATIBLE,
      `未在当前服词缀目录中匹配到可查询的官方词缀 ID：${unresolvedTargets.join('、') || '未知词缀'}`
    )
  }

  const rarityOption = rarityMode === 'nonunique' ? 'nonunique' : 'magic'
  const typeFilters = {
    rarity: { option: rarityOption }
  }
  if (Number(combo?.minItemLevel) > 0) {
    typeFilters.ilvl = { min: Math.trunc(Number(combo.minItemLevel)) }
  }

  return {
    payload: {
      query: {
        status: { option: 'online' },
        type: typeName,
        stats: [{ type: 'and', filters: statFilters }],
        filters: {
          type_filters: { filters: typeFilters },
          misc_filters: { filters: { corrupted: { option: 'false' } } }
        }
      },
      sort: { price: 'asc' }
    },
    statFilters,
    unresolvedTargets
  }
}

function convertAmountToChaos(amount, currency, chaosPerDivine) {
  const num = Number(amount)
  if (!Number.isFinite(num) || num <= 0) return null
  const key = String(currency || '').toLowerCase()
  if (key === 'chaos') return num
  if (key === 'divine' && chaosPerDivine > 0) return num * chaosPerDivine
  if (key === 'alch' || key === 'alchemy') return num * 0.15
  if (key === 'alt' || key === 'alteration') return num * 0.1
  return null
}

function medianOf(sorted = []) {
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function summarizeMarketListings(entries = [], { accountName = '', chaosPerDivine = 0, total = 0, tradeUrl = '' } = {}) {
  const seenSellers = new Set()
  const samples = []
  const currencyCounts = new Map()

  for (const entry of entries || []) {
    const price = entry?.listing?.price
    const amount = Number(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    const account = entry?.listing?.account || {}
    const seller = String(account.name || account.lastCharacterName || entry?.id || '')
    if (!Number.isFinite(amount) || amount <= 0 || !currency) continue
    if (accountName && account.name === accountName) continue
    if (seller && seenSellers.has(seller)) continue
    if (seller) seenSellers.add(seller)

    const chaosEquiv = convertAmountToChaos(amount, currency, chaosPerDivine)
    samples.push({
      id: String(entry?.id || ''),
      amount,
      currency,
      chaosEquiv: chaosEquiv !== null ? Number(chaosEquiv.toFixed(2)) : null,
      itemLevel: Number(entry?.item?.ilvl) || null,
      seller,
      indexed: String(entry?.listing?.indexed || '')
    })
    currencyCounts.set(currency, (currencyCounts.get(currency) || 0) + 1)
  }

  const chaosValues = samples
    .map((s) => s.chaosEquiv)
    .filter((v) => v !== null)
    .sort((a, b) => a - b)

  const medianChaos = medianOf(chaosValues)
  const minChaos = chaosValues.length ? chaosValues[0] : null
  const maxChaos = chaosValues.length ? chaosValues[chaosValues.length - 1] : null
  const medianDivine = medianChaos !== null && chaosPerDivine > 0
    ? Number((medianChaos / chaosPerDivine).toFixed(2))
    : null

  // 主币种展示（当没有 D/C 汇率折算时也能直观显示原始币种价格）
  let dominantCurrency = ''
  let dominantCount = 0
  for (const [curr, cnt] of currencyCounts.entries()) {
    if (cnt > dominantCount) {
      dominantCurrency = curr
      dominantCount = cnt
    }
  }
  const dominantAmounts = samples
    .filter((s) => s.currency === dominantCurrency)
    .map((s) => s.amount)
    .sort((a, b) => a - b)

  return {
    totalListings: Number(total) || samples.length,
    sampleCount: samples.length,
    medianChaos: medianChaos !== null ? Number(medianChaos.toFixed(1)) : null,
    minChaos: minChaos !== null ? Number(minChaos.toFixed(1)) : null,
    maxChaos: maxChaos !== null ? Number(maxChaos.toFixed(1)) : null,
    medianDivine,
    dominantCurrency,
    dominantMedian: dominantAmounts.length ? Number(medianOf(dominantAmounts).toFixed(2)) : null,
    tradeUrl,
    checkedAt: new Date().toISOString(),
    listings: samples.slice(0, 6)
  }
}

export function waitWithAbort(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('已取消核价', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('已取消核价', 'AbortError'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

export class ValuableBasesMarketPricer {
  constructor({
    client,
    server,
    getAuthStatus = () => ({ authenticated: false, league: '', accountName: '' }),
    getLeague = null,
    getCatalog = () => null,
    waitImpl = waitWithAbort
  }) {
    this.client = client
    this.server = server
    this.getAuthStatus = getAuthStatus
    this.getLeague = getLeague
    this.getCatalog = getCatalog
    this.waitImpl = waitImpl
    this.batchAbortController = null
  }

  resolveLeagueAndAccount(options = {}) {
    const opts = typeof options === 'string' ? { realm: options } : (options || {})
    const targetRealm = String(opts.realm || this.server?.id || 'cn').trim() || 'cn'
    if (this.server?.id && targetRealm !== this.server.id) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        `当前查价器区服为${this.server.label}，无法直接跨服核价`
      )
    }
    const auth = this.getAuthStatus?.(targetRealm) || {}
    const league = String(
      opts.league ||
      (typeof this.getLeague === 'function' ? this.getLeague(targetRealm) : '') ||
      auth.league ||
      ''
    ).trim()
    if (!league) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.INVALID_REQUEST,
        `请先在「设置 → 账号与赛季」中选择${this.server.label}赛季后再进行本服核价`
      )
    }
    if (this.server.id === 'cn' && !auth.authenticated) {
      throw new ChaosRecipeError(
        CHAOS_ERROR_CODES.SESSION_EXPIRED,
        '国服官方市集核价需要先登录国服账号，请前往「设置 → 账号与赛季」完成登录'
      )
    }
    return { league, accountName: String(auth.accountName || '') }
  }

  async executeTradeQuery(queryPayload, { league: explicitLeague = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const { league, accountName } = this.resolveLeagueAndAccount({ league: explicitLeague })

    const searchWait = this.client.getRecommendedDelayMs?.('search') || 0
    if (searchWait > 1200) {
      onRateLimitWait?.(Math.ceil(searchWait / 1000))
      await this.waitImpl(searchWait, signal)
    }

    const searchResult = await this.client.search(league, queryPayload, { signal })
    const queryId = encodeTradeQueryId(searchResult?.id)
    const tradeUrl = `${this.server.origin}/trade/search/${encodeURIComponent(league)}/${queryId}`
    const ids = Array.isArray(searchResult?.result)
      ? searchResult.result.slice(0, 10)
      : (searchResult?.result && typeof searchResult.result === 'object'
          ? Object.keys(searchResult.result).slice(0, 10)
          : [])

    if (!ids.length) {
      return summarizeMarketListings([], { accountName, chaosPerDivine, total: Number(searchResult?.total) || 0, tradeUrl })
    }

    const fetchWait = this.client.getRecommendedDelayMs?.('fetch') || 0
    if (fetchWait > 450) {
      onRateLimitWait?.(Math.ceil(fetchWait / 1000))
      await this.waitImpl(fetchWait, signal)
    }

    const fetched = await this.client.fetch(queryId, ids, { signal })
    return summarizeMarketListings(fetched?.result || [], {
      accountName,
      chaosPerDivine,
      total: Number(searchResult?.total) || ids.length,
      tradeUrl
    })
  }

  async checkBaseEntry({ entry, league = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const payload = buildBaseTradeQuery({ entry, serverId: this.server.id })
    return await this.executeTradeQuery(payload, { league, chaosPerDivine, signal, onRateLimitWait })
  }

  async checkAltCombo({ combo, resolvedTargets = [], itemClass = '', rarityMode = 'magic', league = '', chaosPerDivine = 0, signal, onRateLimitWait } = {}) {
    const catalog = this.getCatalog?.() || null
    const built = buildAltComboTradeQuery({
      combo,
      resolvedTargets,
      catalog,
      serverId: this.server.id,
      rarityMode,
      itemClass
    })
    const summary = await this.executeTradeQuery(built.payload, { league, chaosPerDivine, signal, onRateLimitWait })
    return {
      ...summary,
      rarityMode,
      statFilters: built.statFilters,
      unresolvedTargets: built.unresolvedTargets
    }
  }

  cancelBatch() {
    if (!this.batchAbortController) return false
    this.batchAbortController.abort(new DOMException('用户已取消批量核价', 'AbortError'))
    this.batchAbortController = null
    return true
  }

  async runBatchAltChecks({ items = [], rarityMode = 'magic', league = '', chaosPerDivine = 0, onProgress } = {}) {
    this.cancelBatch()
    const controller = new AbortController()
    this.batchAbortController = controller
    const signal = controller.signal

    const results = {}
    const errors = {}
    const total = items.length
    let completed = 0

    try {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        if (signal.aborted) break

        onProgress?.({
          running: true,
          current: completed,
          total,
          currentId: item.combo.id,
          currentTitle: item.combo.title,
          waitSeconds: 0
        })

        // 串行队列安全间隔（遵循官方限流头）
        if (i > 0) {
          const delayMs = Math.max(950, this.client.getRecommendedDelayMs?.('search') || 950)
          if (delayMs > 1200) {
            onProgress?.({
              running: true,
              current: completed,
              total,
              currentId: item.combo.id,
              currentTitle: item.combo.title,
              waitSeconds: Math.ceil(delayMs / 1000)
            })
          }
          await this.waitImpl(delayMs, signal)
        }

        try {
          const quote = await this.checkAltCombo({
            combo: item.combo,
            resolvedTargets: item.resolvedTargets,
            itemClass: item.itemClass,
            rarityMode,
            league,
            chaosPerDivine,
            signal,
            onRateLimitWait: (waitSeconds) => {
              onProgress?.({
                running: true,
                current: completed,
                total,
                currentId: item.combo.id,
                currentTitle: item.combo.title,
                waitSeconds
              })
            }
          })
          results[item.combo.id] = quote
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) throw error
          errors[item.combo.id] = {
            code: error?.code || 'CHECK_FAILED',
            message: error?.message || '核价失败',
            details: error?.details || {}
          }
          // 遇到登录失效或缺失赛季直接中止批量队列，避免无效重复请求
          if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED || error?.code === CHAOS_ERROR_CODES.INVALID_REQUEST) {
            break
          }
          // 遇到 429 限流时，如等待时间 <= 15s 自动等待后继续，否则停止后续项
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED) {
            const retryAfter = Number(error?.details?.retryAfter) || 0
            if (retryAfter > 0 && retryAfter <= 15) {
              onProgress?.({
                running: true,
                current: completed,
                total,
                currentId: item.combo.id,
                currentTitle: item.combo.title,
                waitSeconds: retryAfter
              })
              await this.waitImpl(retryAfter * 1000 + 300, signal)
            } else {
              break
            }
          }
        } finally {
          completed += 1
          onProgress?.({
            running: true,
            current: completed,
            total,
            currentId: item.combo.id,
            currentTitle: item.combo.title,
            waitSeconds: 0,
            lastResult: results[item.combo.id] ? { id: item.combo.id, quote: results[item.combo.id] } : null,
            lastError: errors[item.combo.id] ? { id: item.combo.id, error: errors[item.combo.id] } : null
          })
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') throw error
    } finally {
      if (this.batchAbortController === controller) {
        this.batchAbortController = null
      }
      onProgress?.({
        running: false,
        cancelled: signal.aborted,
        current: completed,
        total,
        waitSeconds: 0
      })
    }

    return {
      results,
      errors,
      completed,
      total,
      cancelled: signal.aborted
    }
  }
}
