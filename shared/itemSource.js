/**
 * 物品掉落来源统一协议与 Boss 利润反查索引（纯 JS，主进程与渲染进程共享，无 DOM / Electron 依赖）。
 *
 * 阶段 1：基于 `BOSS_PROFIT_CATALOG` 建立 O(1) 中英文/别名内存倒排索引，并联动 `BossProfitService` 只读缓存与 `bossProfitCalculator`。
 * 阶段 2 扩展位：保留 `wikiSource`（全量暗金/命运卡/特殊底材离线静态索引）与 `primaryKind` 枚举，避免后续接入推翻数据结构。
 */

import {
  BOSS_PROFIT_CATALOG,
  findBossVariantById,
  flattenBossVariants
} from './bossProfitCatalog.js'
import { calculateBossVariantProfit } from './bossProfitCalculator.js'

export const ITEM_SOURCE_SCHEMA_VERSION = 1

export const ITEM_SOURCE_KINDS = Object.freeze({
  BOSS_DROP: 'boss_drop',
  MECHANIC_DROP: 'mechanic_drop',
  DIVINATION_CARD: 'divination_card',
  SPECIAL_BASE: 'special_base',
  VENDOR_RECIPE: 'vendor_recipe',
  WORLD_DROP: 'world_drop'
})

export const BOSS_PROFIT_OVERRIDES_STORAGE_KEY = 'bossProfitOverrides:v1'
export const SOURCE_WING_AUTO_EXPAND_STORAGE_KEY = 'priceCheckSourceWingAutoExpand:v1'

const UNIQUE_ONLY_POLICIES = new Set(['catalog_unique', 'trade_unidentified', 'trade_special'])
const DISPLAY_QUALIFIER_RE = /[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+|强辅|強輔)[^）)]*[）)]/gi

export function stripItemSourceDecorations(value = '') {
  return String(value || '')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/<<[^>]+>>/g, '')
    .replace(/^(?:秽生|穢生|Foulborn)\s+/iu, '')
    .trim()
}

export function normalizeItemSourceKey(value = '') {
  return stripItemSourceDecorations(value)
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function stripDisplayQualifierForIndex(value = '') {
  return String(value || '')
    .replace(DISPLAY_QUALIFIER_RE, '')
    .trim()
}

function isUniqueRarity(rarity = '') {
  const key = normalizeItemSourceKey(rarity).replace(/\s+/g, '')
  return (
    key === '传奇' ||
    key === '傳奇' ||
    key === 'unique' ||
    key === 'unique(foil)' ||
    key === '闪耀传奇' ||
    key === '閃耀傳奇'
  )
}

function isGemCategoryOrClass(category = '', itemClass = '') {
  const cat = String(category || '').trim().toLowerCase()
  if (cat === 'gem' || cat.startsWith('gem.')) return true
  const cls = normalizeItemSourceKey(itemClass)
  return (
    cls.includes('宝石') ||
    cls.includes('寶石') ||
    cls.includes('gem')
  )
}

function isEquipmentOrJewelOrFlaskCategory(category = '', itemClass = '') {
  const root = String(category || '').trim().toLowerCase().split('.')[0]
  if (['weapon', 'armour', 'accessory', 'jewel', 'flask'].includes(root)) return true
  const cls = normalizeItemSourceKey(itemClass)
  return (
    cls.includes('珠宝') ||
    cls.includes('珠寶') ||
    cls.includes('药剂') ||
    cls.includes('藥劑') ||
    cls.includes('戒指') ||
    cls.includes('护身符') ||
    cls.includes('腰带') ||
    cls.includes('手套') ||
    cls.includes('长靴') ||
    cls.includes('头盔') ||
    cls.includes('胸甲') ||
    cls.includes('法杖') ||
    cls.includes('jewel') ||
    cls.includes('flask')
  )
}

function formatDropRateNumber(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return ''
  if (num >= 10) return String(Number(num.toFixed(1)))
  return String(Number(num.toFixed(2)))
}

export function formatBossDropRateText(dropRatePct, rateApprox = '') {
  const numText = formatDropRateNumber(dropRatePct)
  if (!numText) return ''
  const approx = String(rateApprox || '').trim()
  const prefix = approx === '~' ? '≈' : approx
  return `${prefix}${numText}%`
}

export function formatBossVariantShortName(match) {
  const bossNameCn = String(match?.bossNameCn || match?.bossNameEn || '').trim()
  if (!bossNameCn) return ''
  const difficulty = String(match?.difficulty || 'normal')
  const variantLabelCn = String(match?.variantLabelCn || '').trim()
  if (difficulty === 'uber') {
    if (variantLabelCn && variantLabelCn !== '终极') {
      return `${bossNameCn}（${variantLabelCn}）`
    }
    if (bossNameCn.startsWith('终极')) {
      return `${bossNameCn}（终极）`
    }
    return `终极${bossNameCn}`
  }
  return bossNameCn
}

function addIndexEntry(map, rawName, record) {
  const key = normalizeItemSourceKey(rawName)
  if (!key) return
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  if (!list.some((item) => item.variantId === record.variantId && item.itemKey === record.itemKey)) {
    list.push(record)
  }
}

export function buildBossProfitReverseIndex(catalog = BOSS_PROFIT_CATALOG) {
  const byName = new Map()
  const variants = flattenBossVariants(catalog)

  for (const variant of variants) {
    const tickets = (variant.tickets || []).map((t) => Object.freeze({
      itemKey: t.itemKey,
      nameCn: t.nameCn,
      nameEn: t.nameEn,
      amount: Number(t.amount) || 1
    }))

    for (const drop of variant.drops || []) {
      const record = Object.freeze({
        variantId: variant.id,
        bossKey: variant.bossKey,
        bossNameCn: variant.bossNameCn,
        bossNameEn: variant.bossNameEn,
        variantLabelCn: variant.variantLabelCn,
        variantLabelEn: variant.variantLabelEn,
        difficulty: variant.difficulty,
        category: variant.category,
        defaultDurationSec: Number(variant.defaultDurationSec) || 90,
        note: variant.note || '',
        itemKey: drop.itemKey,
        dropNameCn: drop.nameCn,
        dropNameEn: drop.nameEn,
        baseTypeCn: drop.baseTypeCn || '',
        baseTypeEn: drop.baseTypeEn || '',
        dropRatePct: Number(drop.dropRatePct) || 0,
        rateApprox: drop.rateApprox || '',
        pricingPolicy: drop.pricingPolicy || 'catalog_unique',
        highValue: Boolean(drop.highValue),
        priceNote: drop.priceNote || '',
        tickets: Object.freeze(tickets)
      })

      const candidates = [
        drop.nameEn,
        drop.nameCn,
        stripDisplayQualifierForIndex(drop.nameEn),
        stripDisplayQualifierForIndex(drop.nameCn),
        ...(drop.aliasesEn || []),
        ...(drop.aliasesCn || [])
      ]
      for (const candidate of candidates) {
        addIndexEntry(byName, candidate, record)
      }
    }
  }

  return Object.freeze({ byName })
}

const DEFAULT_BOSS_PROFIT_REVERSE_INDEX = buildBossProfitReverseIndex(BOSS_PROFIT_CATALOG)

export function getDefaultBossProfitReverseIndex() {
  return DEFAULT_BOSS_PROFIT_REVERSE_INDEX
}

function recordMatchesItemSemantics(record, { uniqueItem, gemItem, equipLike }) {
  const policy = String(record?.pricingPolicy || 'catalog_unique')
  if (UNIQUE_ONLY_POLICIES.has(policy)) {
    return uniqueItem
  }
  if (policy === 'catalog_gem_lv1') {
    return gemItem || !equipLike
  }
  // catalog_exact：碎片 / 通货 / 邀请 / 命能等标准掉落，不误配普通传奇装备
  if (uniqueItem && equipLike) return false
  return true
}

export function buildItemSourceBadge(bossProfitMatches = [], wikiSource = null) {
  const matches = Array.isArray(bossProfitMatches) ? bossProfitMatches : []
  if (matches.length > 0) {
    const distinctBosses = []
    const seenBoss = new Set()
    for (const m of matches) {
      if (!seenBoss.has(m.bossKey)) {
        seenBoss.add(m.bossKey)
        distinctBosses.push(m)
      }
    }

    if (matches.length === 1) {
      const m = matches[0]
      const bossLabel = formatBossVariantShortName(m)
      const rateText = formatBossDropRateText(m.dropRatePct, m.rateApprox)
      const short = rateText ? `${bossLabel} ${rateText}` : bossLabel
      return {
        badgeText: `Boss 掉落 · ${short}`,
        badgeShortText: short,
        badgeTooltip: `来自 ${m.bossNameCn}（${m.variantLabelCn}），参考掉率 ${rateText || '未知'}，点击展开来源与 Boss 利润联动`
      }
    }

    if (distinctBosses.length === 1) {
      const first = matches[0]
      const rates = matches.map((m) => Number(m.dropRatePct)).filter((n) => Number.isFinite(n) && n > 0)
      const minRate = rates.length ? Math.min(...rates) : 0
      const maxRate = rates.length ? Math.max(...rates) : 0
      const rateSummary = minRate > 0
        ? (minRate === maxRate
            ? formatBossDropRateText(minRate, first.rateApprox)
            : `${formatDropRateNumber(minRate)}~${formatDropRateNumber(maxRate)}%`)
        : ''
      const short = rateSummary ? `${first.bossNameCn} ${rateSummary}` : `${first.bossNameCn}（${matches.length} 难度）`
      return {
        badgeText: `Boss 掉落 · ${short}`,
        badgeShortText: short,
        badgeTooltip: `${first.bossNameCn}（${matches.map((m) => `${m.variantLabelCn} ${formatBossDropRateText(m.dropRatePct, m.rateApprox)}`).join(' / ')}），点击展开来源与 Boss 利润联动`
      }
    }

    const first = distinctBosses[0]
    const short = `${first.bossNameCn}等 ${distinctBosses.length} 处`
    return {
      badgeText: `Boss 掉落 · ${short}`,
      badgeShortText: short,
      badgeTooltip: `共 ${distinctBosses.length} 位 Boss（${matches.length} 个难度变体）掉落：${distinctBosses.slice(0, 4).map((m) => m.bossNameCn).join('、')}${distinctBosses.length > 4 ? '等' : ''}，点击展开详情`
    }
  }

  if (wikiSource && typeof wikiSource === 'object') {
    const label = String(wikiSource.badgeLabel || wikiSource.summaryCn || '').trim()
    if (label) {
      return {
        badgeText: label,
        badgeShortText: label,
        badgeTooltip: String(wikiSource.tooltip || label)
      }
    }
  }

  return {
    badgeText: '',
    badgeShortText: '',
    badgeTooltip: ''
  }
}

export function lookupBossProfitMatchesByNames({
  names = [],
  rarity = '',
  category = '',
  itemClass = '',
  index = DEFAULT_BOSS_PROFIT_REVERSE_INDEX
} = {}) {
  const uniqueItem = isUniqueRarity(rarity)
  const gemItem = isGemCategoryOrClass(category, itemClass)
  const equipLike = isEquipmentOrJewelOrFlaskCategory(category, itemClass)
  const seenKey = new Set()
  const matched = []
  const seenVariantDrop = new Set()

  for (const raw of names) {
    const cleaned = stripItemSourceDecorations(raw)
    for (const variantText of [cleaned, stripDisplayQualifierForIndex(cleaned)]) {
      const key = normalizeItemSourceKey(variantText)
      if (!key || seenKey.has(key)) continue
      seenKey.add(key)
      const hits = index?.byName?.get(key)
      if (!Array.isArray(hits) || !hits.length) continue
      for (const rec of hits) {
        if (!recordMatchesItemSemantics(rec, { uniqueItem, gemItem, equipLike })) continue
        const dedupeId = `${rec.variantId}::${rec.itemKey}`
        if (seenVariantDrop.has(dedupeId)) continue
        seenVariantDrop.add(dedupeId)
        matched.push({
          ...rec,
          tickets: rec.tickets.map((t) => ({ ...t }))
        })
      }
    }
  }

  return matched
}

/**
 * 从查价解析模型同步解析物品来源（O(1) 内存查找，零网络 I/O）。
 * - 未鉴定多候选暗金（`identityResolution.required === true`）返回 null，待玩家选定候选后再自动产出；
 * - 未鉴定单候选自动确定后正常命中；
 * - 命中 Boss 利润表时返回包含 `bossProfitMatches` 与可选 `bossProfitContext` 的统一结构。
 */
export function resolveItemSourceForModel(
  model,
  {
    index = DEFAULT_BOSS_PROFIT_REVERSE_INDEX,
    bossProfitContext = null,
    wikiSource = null
  } = {}
) {
  if (!model || typeof model !== 'object' || !model.item) return null
  if (model.identityResolution?.required === true) return null

  const rarity = String(model.item.rarity || '')
  const category = String(model.identity?.category || '')
  const itemClass = String(model.item.category || model.identity?.categoryLabel || '')
  const uniqueItem = isUniqueRarity(rarity)

  // 对传奇物品优先匹配名称，绝不拿装备底材名去碰通货/碎片表；非传奇通货/碎片/宝石则同时包含 type/baseType
  const candidateNames = uniqueItem
    ? [
        model.identity?.queryName,
        model.identity?.name,
        model.item?.name,
        model.identity?.displayName
      ]
    : [
        model.identity?.queryName,
        model.identity?.name,
        model.identity?.displayName,
        model.item?.name,
        model.identity?.queryType,
        model.identity?.type,
        model.item?.baseType
      ]

  const bossProfitMatches = lookupBossProfitMatchesByNames({
    names: candidateNames,
    rarity,
    category,
    itemClass,
    index
  })

  if (!bossProfitMatches.length && !wikiSource) {
    return null
  }

  const primaryKind = bossProfitMatches.length > 0
    ? ITEM_SOURCE_KINDS.BOSS_DROP
    : (wikiSource?.primaryKind || ITEM_SOURCE_KINDS.WORLD_DROP)

  const badge = buildItemSourceBadge(bossProfitMatches, wikiSource)
  const firstMatch = bossProfitMatches[0] || null

  return {
    schemaVersion: ITEM_SOURCE_SCHEMA_VERSION,
    matched: true,
    primaryKind,
    itemNameCn: firstMatch?.dropNameCn || String(model.identity?.displayName || model.identity?.name || model.item?.name || '').trim(),
    itemNameEn: firstMatch?.dropNameEn || String(model.identity?.queryName || model.identity?.name || model.item?.name || '').trim(),
    baseTypeCn: firstMatch?.baseTypeCn || String(model.item?.baseType || '').trim(),
    baseTypeEn: firstMatch?.baseTypeEn || String(model.identity?.queryType || model.identity?.type || '').trim(),
    badgeText: badge.badgeText,
    badgeShortText: badge.badgeShortText,
    badgeTooltip: badge.badgeTooltip,
    bossProfitMatches,
    wikiSource: wikiSource || null,
    bossProfitContext: bossProfitMatches.length > 0 ? (bossProfitContext || null) : null
  }
}

/**
 * 读取与行情页 `BossProfitPanel.vue` 同源的本地覆盖配置（`bossProfitOverrides:v1`）。
 */
export function parseBossProfitStoredOverrides(raw) {
  const empty = {
    itemPrices: {},
    dropRates: {},
    ticketAmounts: {},
    durations: {},
    chaosPerDivine: null,
    minDropChaos: 0
  }
  if (!raw) return empty
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') return empty
    const out = { ...empty }
    if (parsed.itemPrices && typeof parsed.itemPrices === 'object') out.itemPrices = { ...parsed.itemPrices }
    if (parsed.dropRates && typeof parsed.dropRates === 'object') out.dropRates = { ...parsed.dropRates }
    if (parsed.ticketAmounts && typeof parsed.ticketAmounts === 'object') out.ticketAmounts = { ...parsed.ticketAmounts }
    if (parsed.durations && typeof parsed.durations === 'object') out.durations = { ...parsed.durations }
    if (Number(parsed.chaosPerDivine) > 0) out.chaosPerDivine = Number(parsed.chaosPerDivine)
    if ([0, 5, 10, 20].includes(Number(parsed.minDropChaos))) out.minDropChaos = Number(parsed.minDropChaos)
    return out
  } catch {
    return empty
  }
}

/**
 * 用 `shared/bossProfitCalculator.js` 按与行情页完全一致的口径，计算每条命中 Boss 变体的成本与期望收益。
 */
export function evaluateBossMatchesWithProfit(
  bossProfitMatches = [],
  {
    bossProfitContext = null,
    overrides = null,
    minDropChaos = null,
    catalog = BOSS_PROFIT_CATALOG
  } = {}
) {
  const matches = Array.isArray(bossProfitMatches) ? bossProfitMatches : []
  if (!matches.length) return []

  const normalizedOverrides = parseBossProfitStoredOverrides(overrides)
  const effectiveMinDropChaos = minDropChaos !== null && minDropChaos !== undefined
    ? Number(minDropChaos) || 0
    : normalizedOverrides.minDropChaos
  const priceMap = bossProfitContext?.priceMap && typeof bossProfitContext.priceMap === 'object'
    ? bossProfitContext.priceMap
    : {}
  const baseChaosPerDivine = Number(bossProfitContext?.chaosPerDivine) || 0
  const hasAnyCatalogOrTradePrice = Object.values(priceMap).some((entry) => Number(entry?.chaosValue) > 0)
  const hasAnyManualPrice = Object.values(normalizedOverrides.itemPrices || {}).some((val) => Number(val) >= 0)

  return matches.map((match) => {
    const variant = findBossVariantById(match.variantId, catalog)
    if (!variant) {
      return {
        ...match,
        dropRateText: formatBossDropRateText(match.dropRatePct, match.rateApprox),
        profitReady: false,
        cacheMissing: true,
        profit: null
      }
    }

    const profit = calculateBossVariantProfit(variant, {
      priceMap,
      overrides: normalizedOverrides,
      chaosPerDivine: baseChaosPerDivine,
      minDropChaos: effectiveMinDropChaos
    })
    const matchedDropRow = profit.drops.find((d) => d.itemKey === match.itemKey) || null
    const effectiveDropRatePct = matchedDropRow ? matchedDropRow.effectiveDropRatePct : match.dropRatePct
    const isManualRate = Boolean(matchedDropRow?.isManualRate)
    const dropRateText = formatBossDropRateText(
      effectiveDropRatePct,
      isManualRate ? '' : match.rateApprox
    )
    const anyTicketPriced = profit.tickets.some((t) => t.isPriced)
    const anyDropPriced = profit.drops.some((d) => d.isPriced)
    const cacheMissing = !anyTicketPriced && !anyDropPriced && !hasAnyCatalogOrTradePrice && !hasAnyManualPrice

    return {
      ...match,
      effectiveDropRatePct,
      isManualRate,
      dropRateText,
      matchedDropUnitChaos: matchedDropRow?.unitChaos ?? null,
      matchedDropPriceSource: matchedDropRow?.priceSource || 'unpriced',
      profitReady: !cacheMissing,
      cacheMissing,
      profit
    }
  })
}
