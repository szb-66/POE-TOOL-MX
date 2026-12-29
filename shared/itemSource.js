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
const DISPLAY_QUALIFIER_RE = /[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+)[^）)]*[）)]/gi
const FOULBORN_PREFIX_RE = /^(?:秽生|穢生|Foulborn)\s+/iu

export function stripItemSourceDecorations(value = '') {
  return String(value || '')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/<<[^>]+>>/g, '')
    .trim()
}

export function stripFoulbornPrefix(value = '') {
  return String(value || '')
    .replace(FOULBORN_PREFIX_RE, '')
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

function isDivinationCardCategory(category = '', itemClass = '') {
  const cat = String(category || '').trim().toLowerCase()
  if (cat === 'card' || cat.startsWith('card.')) return true
  const cls = normalizeItemSourceKey(itemClass)
  return (
    cls.includes('命运卡') ||
    cls.includes('命運卡') ||
    cls.includes('divination')
  )
}

function isCurrencyOrFragmentCategory(category = '', itemClass = '') {
  const root = String(category || '').trim().toLowerCase().split('.')[0]
  if (['currency', 'map', 'fragment', 'scarab'].includes(root)) return true
  const cls = normalizeItemSourceKey(itemClass)
  return (
    cls.includes('通货') ||
    cls.includes('通貨') ||
    cls.includes('碎片') ||
    cls.includes('currency') ||
    cls.includes('fragment') ||
    cls.includes('scarab') ||
    cls.includes('圣甲虫') ||
    cls.includes('聖甲蟲')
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
    return gemItem && !uniqueItem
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

  const exactVariants = []
  const fallbackVariants = []
  for (const raw of names) {
    const cleaned = stripItemSourceDecorations(raw)
    if (!cleaned) continue
    exactVariants.push(cleaned, stripDisplayQualifierForIndex(cleaned))
    if (uniqueItem) {
      const stripped = stripFoulbornPrefix(cleaned)
      if (stripped && stripped !== cleaned) {
        fallbackVariants.push(stripped, stripDisplayQualifierForIndex(stripped))
      }
    }
  }

  for (const variantText of [...exactVariants, ...fallbackVariants]) {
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

  return matched
}

export function buildWikiItemSourceIndex(catalog = null) {
  const uniqueByName = new Map()
  const cardByName = new Map()
  const specialBaseByName = new Map()
  const gemByName = new Map()
  const currencyByName = new Map()

  const addMulti = (map, rawName, entry) => {
    const key = normalizeItemSourceKey(rawName)
    if (!key) return
    let list = map.get(key)
    if (!list) {
      list = []
      map.set(key, list)
    }
    if (!list.includes(entry)) list.push(entry)
  }

  const addSingle = (map, rawName, entry) => {
    const key = normalizeItemSourceKey(rawName)
    if (!key || map.has(key)) return
    map.set(key, entry)
  }

  const items = Array.isArray(catalog?.items) ? catalog.items : []
  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || !entry.en) continue
    const names = [entry.en, entry.cn, ...(Array.isArray(entry.aliasesCn) ? entry.aliasesCn : [])]
      .filter(Boolean)
    if (entry.type === 'unique') {
      for (const n of names) addMulti(uniqueByName, n, entry)
    } else if (entry.type === 'card') {
      for (const n of names) addSingle(cardByName, n, entry)
    } else if (entry.type === 'special_base') {
      for (const n of names) addSingle(specialBaseByName, n, entry)
    } else if (entry.type === 'gem') {
      for (const n of names) addSingle(gemByName, n, entry)
    } else if (entry.type === 'currency') {
      for (const n of names) addSingle(currencyByName, n, entry)
    }
  }

  return Object.freeze({
    patch: String(catalog?.patch || catalog?.gameVersion || ''),
    uniqueByName,
    cardByName,
    specialBaseByName,
    gemByName,
    currencyByName
  })
}

function pickUniqueCandidateByBase(candidates = [], baseTypes = []) {
  if (!candidates.length) return null
  if (candidates.length === 1) return candidates[0]
  const normBases = baseTypes.map((b) => normalizeItemSourceKey(b)).filter(Boolean)
  if (normBases.length) {
    const exact = candidates.find((entry) => {
      const bEn = normalizeItemSourceKey(entry.baseEn || '')
      const bCn = normalizeItemSourceKey(entry.baseCn || '')
      return normBases.some((target) => (bEn && target === bEn) || (bCn && target === bCn))
    })
    if (exact) return exact
  }
  return candidates.find((c) => c.dropEnabled !== false) || candidates[0]
}

export function formatWikiItemSource(entry) {
  if (!entry || typeof entry !== 'object') return null
  const entityType = String(entry.type || 'unique')
  const primaryKind = String(entry.kind || ITEM_SOURCE_KINDS.WORLD_DROP)
  const dropEnabled = entry.dropEnabled !== false
  const legacy = !dropEnabled
  const replica = Boolean(entry.replica)
  const dropLevel = Number(entry.dropLevel) > 0 ? Math.round(Number(entry.dropLevel)) : 0
  const mechanics = Array.isArray(entry.mechanics) ? [...entry.mechanics] : []
  const dropBosses = Array.isArray(entry.dropBosses)
    ? entry.dropBosses.map((b) => ({ en: String(b.en || ''), cn: String(b.cn || b.en || '') })).filter((b) => b.cn)
    : []
  const dropAreas = Array.isArray(entry.dropAreas)
    ? entry.dropAreas.map((a) => ({ en: String(a.en || ''), cn: String(a.cn || a.en || '') })).filter((a) => a.cn)
    : []
  const recipes = Array.isArray(entry.recipes)
    ? entry.recipes.map((r) => ({
        ingredients: (r.ingredients || []).map((i) => ({
          en: String(i.en || ''),
          cn: String(i.cn || i.en || ''),
          amount: Number(i.amount) || 1
        })),
        noteCn: String(r.noteCn || '').trim()
      })).filter((r) => r.ingredients.length > 0)
    : []
  const divinationCards = Array.isArray(entry.divinationCards)
    ? entry.divinationCards.map((c) => ({
        en: String(c.en || ''),
        cn: String(c.cn || c.en || ''),
        stack: Number(c.stack) || 1,
        drop: String(c.drop || '')
      })).filter((c) => c.cn)
    : []
  const rewardText = String(entry.rewardText || '').trim()
  const rewardTextCn = String(entry.rewardTextCn || '').trim()
  const noteCn = String(entry.noteCn || '').trim()

  const firstBoss = dropBosses[0]?.cn || ''
  const firstArea = dropAreas[0]?.cn || ''
  const firstMech = mechanics[0] || ''

  let kindLabelCn = '物品来源'
  let badgeLabel = ''
  let summaryCn = ''
  let targetable = false

  if (entityType === 'card') {
    kindLabelCn = '命运卡'
    if (legacy) {
      badgeLabel = '命运卡 · 遗产'
      summaryCn = '遗产（当前版本不再常规掉落）'
      targetable = false
    } else if (dropAreas.length === 1) {
      badgeLabel = `命运卡 · ${firstArea}`
      summaryCn = `掉落于 ${firstArea}`
      targetable = true
    } else if (dropAreas.length > 1) {
      badgeLabel = `命运卡 · ${firstArea}等 ${dropAreas.length} 图`
      summaryCn = `掉落于 ${dropAreas.slice(0, 3).map((a) => a.cn).join('、')}${dropAreas.length > 3 ? ` 等 ${dropAreas.length} 处` : ''}`
      targetable = true
    } else if (firstBoss) {
      badgeLabel = `命运卡 · ${firstBoss}`
      summaryCn = `首领 ${firstBoss} 掉落`
      targetable = true
    } else if (firstMech) {
      badgeLabel = `命运卡 · ${firstMech}`
      summaryCn = `${firstMech} 相关掉落`
      targetable = true
    } else {
      badgeLabel = dropLevel > 0 ? `命运卡 Lv${dropLevel}+` : '命运卡'
      summaryCn = dropLevel > 0 ? `区域等级 ${dropLevel}+ 随机掉落` : '全区随机或特殊渠道掉落'
      targetable = false
    }
  } else if (entityType === 'special_base') {
    kindLabelCn = '特殊底材'
    if (mechanics.includes('仪式底材') || mechanics.includes('仪式')) {
      badgeLabel = '仪式底材'
      summaryCn = '仪式玩法专属底材'
    } else if (mechanics.includes('劫盗底材') || mechanics.includes('劫盗')) {
      badgeLabel = '劫盗底材'
      summaryCn = '大劫案最终展柜专属实验底材'
    } else if (mechanics.includes('异界底材')) {
      badgeLabel = '异界底材'
      summaryCn = '异界特定地图区域底材'
    } else if (firstMech) {
      badgeLabel = `${firstMech}底材`
      summaryCn = `${firstMech}专属底材`
    } else if (firstBoss) {
      badgeLabel = `限定底材 · ${firstBoss}`
      summaryCn = `由 ${firstBoss} 掉落`
    } else {
      badgeLabel = '特殊底材'
      summaryCn = '特定玩法受限底材'
    }
    if (legacy) {
      badgeLabel = `${badgeLabel} · 遗产`
      summaryCn = '遗产（当前版本不再常规掉落）'
      targetable = false
    } else {
      targetable = true
    }
  } else if (primaryKind === ITEM_SOURCE_KINDS.VENDOR_RECIPE) {
    kindLabelCn = '商贩配方'
    badgeLabel = legacy ? '商贩配方 · 遗产' : '商贩配方'
    summaryCn = recipes.length > 0
      ? `由 ${recipes[0].ingredients.map((i) => `${i.cn}${i.amount > 1 ? `×${i.amount}` : ''}`).join(' + ')} 合成`
      : '通过商贩配方合成获取'
    targetable = !legacy || recipes.length > 0
  } else if (primaryKind === ITEM_SOURCE_KINDS.BOSS_DROP || primaryKind === ITEM_SOURCE_KINDS.MECHANIC_DROP) {
    kindLabelCn = replica ? '劫盗仿品' : (dropBosses.length > 0 ? '首领限定' : '限定掉落')
    if (replica) {
      badgeLabel = legacy ? '仿品 · 遗产' : '仿品 · 大劫案'
      summaryCn = legacy ? '遗产（当前版本不再常规掉落）' : '大劫案最终奇珍展柜专属仿品'
      targetable = !legacy
    } else if (legacy) {
      badgeLabel = divinationCards.length > 0 ? '遗产 · 含命运卡' : '遗产 · 停产'
      summaryCn = '遗产（当前版本不再常规掉落）'
      targetable = divinationCards.length > 0
    } else if (firstMech) {
      badgeLabel = `限定掉落 · ${firstMech}`
      summaryCn = firstBoss ? `${firstMech} · ${firstBoss}` : `${firstMech}专属掉落`
      targetable = true
    } else if (firstBoss) {
      badgeLabel = dropBosses.length > 1 ? `限定掉落 · ${firstBoss}等` : `限定掉落 · ${firstBoss}`
      summaryCn = `由 ${dropBosses.slice(0, 3).map((b) => b.cn).join('、')} 掉落`
      targetable = true
    } else if (firstArea) {
      badgeLabel = `限定掉落 · ${firstArea}`
      summaryCn = `掉落于 ${dropAreas.slice(0, 3).map((a) => a.cn).join('、')}`
      targetable = true
    } else {
      badgeLabel = '限定掉落'
      summaryCn = '特定玩法限定获取'
      targetable = true
    }
  } else {
    // world_drop
    kindLabelCn = legacy ? '遗产掉落' : '世界掉落'
    if (legacy) {
      badgeLabel = divinationCards.length > 0 ? '遗产 · 含命运卡' : '遗产 · 停产'
      summaryCn = '遗产（当前版本不再常规掉落）'
      targetable = divinationCards.length > 0
    } else if (divinationCards.length > 0) {
      badgeLabel = '世界掉落 · 含命运卡'
      summaryCn = `${dropLevel > 0 ? `世界通用掉落（Lv${dropLevel}+）` : '世界通用掉落'}，可刷专属命运卡兑换`
      targetable = true
    } else {
      badgeLabel = dropLevel > 0 ? `世界掉落 Lv${dropLevel}+` : '世界掉落'
      summaryCn = dropLevel > 0 ? `区域等级 ${dropLevel}+ 世界通用掉落` : '全区世界通用掉落'
      targetable = false
    }
  }

  const tooltipParts = [summaryCn]
  if (dropLevel > 0 && !summaryCn.includes(`Lv${dropLevel}`) && !summaryCn.includes(`${dropLevel}+`)) {
    tooltipParts.push(`最低掉落等级 Lv${dropLevel}`)
  }
  if (divinationCards.length > 0) {
    tooltipParts.push(`关联命运卡：${divinationCards.slice(0, 3).map((c) => `《${c.cn}》`).join('、')}`)
  }
  tooltipParts.push('点击展开来源详情')

  return {
    en: String(entry.en || ''),
    cn: String(entry.cn || entry.en || ''),
    entityType,
    primaryKind,
    dropEnabled,
    legacy,
    replica,
    dropLevel,
    mechanics,
    dropBosses,
    dropAreas,
    recipes,
    divinationCards,
    rewardText,
    rewardTextCn,
    noteCn,
    kindLabelCn,
    badgeLabel,
    summaryCn,
    tooltip: tooltipParts.filter(Boolean).join('；'),
    targetable
  }
}

export function lookupWikiItemSource({
  names = [],
  baseTypes = [],
  rarity = '',
  category = '',
  itemClass = '',
  wikiIndex = null
} = {}) {
  if (!wikiIndex || typeof wikiIndex !== 'object') return null
  const uniqueItem = isUniqueRarity(rarity)
  const cardItem = isDivinationCardCategory(category, itemClass)
  const gemItem = isGemCategoryOrClass(category, itemClass)
  const currencyItem = isCurrencyOrFragmentCategory(category, itemClass)

  const tryNames = (rawList, map, { multi = false, allowFoulbornFallback = false } = {}) => {
    const seen = new Set()
    const exactCandidates = []
    const fallbackCandidates = []
    for (const raw of rawList) {
      const cleaned = stripItemSourceDecorations(raw)
      if (!cleaned) continue
      exactCandidates.push(cleaned, stripDisplayQualifierForIndex(cleaned))
      if (allowFoulbornFallback) {
        const stripped = stripFoulbornPrefix(cleaned)
        if (stripped && stripped !== cleaned) {
          fallbackCandidates.push(stripped, stripDisplayQualifierForIndex(stripped))
        }
      }
    }
    for (const candidate of [...exactCandidates, ...fallbackCandidates]) {
      const key = normalizeItemSourceKey(candidate)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const hit = map?.get(key)
      if (!hit) continue
      if (multi) {
        const picked = pickUniqueCandidateByBase(hit, baseTypes)
        if (picked) return picked
      } else {
        return hit
      }
    }
    return null
  }

  let matched = null
  if (cardItem) {
    matched = tryNames([...names, ...baseTypes], wikiIndex.cardByName)
  } else if (uniqueItem) {
    // 传奇物品优先精确匹配，再允许剥离 Foulborn / 秽生 / 穢生 前缀作为兜底
    matched = tryNames(names, wikiIndex.uniqueByName, { multi: true, allowFoulbornFallback: true })
  } else if (gemItem) {
    matched = tryNames([...names, ...baseTypes], wikiIndex.gemByName)
  } else if (currencyItem) {
    matched = tryNames([...names, ...baseTypes], wikiIndex.currencyByName)
  } else {
    // 普通/魔法/稀有装备：严格只按底材匹配特殊底材，普通底材静默返回 null
    matched = tryNames(baseTypes, wikiIndex.specialBaseByName)
  }

  return matched ? formatWikiItemSource(matched) : null
}

/**
 * 从查价解析模型同步解析物品来源（O(1) 内存查找，零网络 I/O）。
 * - 未鉴定多候选暗金（`identityResolution.required === true`）返回 null，待玩家选定候选后再自动产出；
 * - 未鉴定单候选自动确定后正常命中；
 * - 同时融合 Boss 利润倒排索引与 PoE Wiki 全量静态来源索引，自动判定 `autoExpandEligible`。
 */
export function resolveItemSourceForModel(
  model,
  {
    index = DEFAULT_BOSS_PROFIT_REVERSE_INDEX,
    wikiIndex = null,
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

  const baseTypeCandidates = [
    model.identity?.queryType,
    model.identity?.type,
    model.item?.baseType
  ].filter(Boolean)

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
        ...baseTypeCandidates
      ]

  const bossProfitMatches = lookupBossProfitMatchesByNames({
    names: candidateNames,
    rarity,
    category,
    itemClass,
    index
  })

  const resolvedWikiSource = wikiSource
    || (wikiIndex
      ? lookupWikiItemSource({
          names: candidateNames,
          baseTypes: baseTypeCandidates,
          rarity,
          category,
          itemClass,
          wikiIndex
        })
      : null)

  if (!bossProfitMatches.length && !resolvedWikiSource) {
    return null
  }

  const primaryKind = bossProfitMatches.length > 0
    ? ITEM_SOURCE_KINDS.BOSS_DROP
    : (resolvedWikiSource?.primaryKind || ITEM_SOURCE_KINDS.WORLD_DROP)

  const badge = buildItemSourceBadge(bossProfitMatches, resolvedWikiSource)
  const firstMatch = bossProfitMatches[0] || null
  const autoExpandEligible = bossProfitMatches.length > 0 || Boolean(resolvedWikiSource?.targetable)

  return {
    schemaVersion: ITEM_SOURCE_SCHEMA_VERSION,
    matched: true,
    primaryKind,
    autoExpandEligible,
    itemNameCn: firstMatch?.dropNameCn || resolvedWikiSource?.cn || String(model.identity?.displayName || model.identity?.name || model.item?.name || '').trim(),
    itemNameEn: firstMatch?.dropNameEn || resolvedWikiSource?.en || String(model.identity?.queryName || model.identity?.name || model.item?.name || '').trim(),
    baseTypeCn: firstMatch?.baseTypeCn || String(model.item?.baseType || '').trim(),
    baseTypeEn: firstMatch?.baseTypeEn || String(model.identity?.queryType || model.identity?.type || '').trim(),
    badgeText: badge.badgeText,
    badgeShortText: badge.badgeShortText,
    badgeTooltip: badge.badgeTooltip,
    bossProfitMatches,
    wikiSource: resolvedWikiSource || null,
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
    const cacheMissing = !anyTicketPriced && !anyDropPriced && !hasAnyCatalogOrTradePrice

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
