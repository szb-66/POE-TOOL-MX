import fs from 'node:fs'
import path from 'node:path'
import { sanitizeUnmatchedCnLine } from '../telemetry/errorDiagnosticsReporter.js'
import { isMercenaryWarrantText, parseItemInfo } from '../item/parser.js'
import {
  CHAOS_ERROR_CODES,
  ChaosRecipeError,
  HIDEOUT_EXPECTED_ERROR_CODES,
  isRecoverableHideoutTokenError,
  serializeChaosError,
  toHideoutTravelChaosError
} from '../chaosRecipe/errors.js'
import { PRICE_CHECK_OVERLAY_CLOSE_REASONS } from './overlayFocus.js'
import { createLocalizationTextResolver, createLocalizationDictionaryBuilder } from './localizationText.js'
import { formatMissingLocalizationError } from '../localization/runtime.js'
import {
  UNSUPPORTED_POE2_ITEM_CODE,
  UNSUPPORTED_POE2_ITEM_MESSAGE,
  detectPoe2ItemText
} from '../../../shared/poe2ItemDetection.js'
import { isPermanentLeagueName, PRICE_CHECK_CLASSIC_INFLUENCES, resolvePriceCheckCategory } from '../../../shared/priceCheckMetadata.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import { applyOriginalModifierText } from './displayText.js'
import { applyGameTextPresentation } from './gameText.js'
import { encodeTradeQueryId } from './queryId.js'
import { POE_CN_TRADE_ORIGIN } from './client.js'
import { resolveCatalogStat, warmTradeCatalogIndexes } from './catalog.js'
import { createMercenaryWarrantResolver } from './mercenary.js'
import { createPriceCheckErrorLog } from './errorLog.js'
import { isClipboardCaptureSentinel, recoverGbkSignedCharMojibake } from './clipboardCapture.js'
import { isIrreversibleClipboardMojibake } from '../../../shared/gbkMojibake.js'
import { createRuntimeErrorFeedbackCounter } from '../../../shared/errorFeedbackPolicy.js'
import { classifyPriceCheckFailure } from '../../../shared/priceCheckFailure.js'
import { isOwnBuiltinLocalizationApplied } from '../../../shared/localizationCompatibilityHint.js'
import { unwrapPoeRichTextTags } from '../../../shared/itemNameDecoration.js'
import { stripDetailedNumericAnnotation } from '../../../shared/itemModifierText.js'
import { sanitizeForegroundDiagnostic } from '../../../shared/foregroundDiagnostic.js'
import { syncModelHabitMetadata } from './autoSelect.js'
import { PriceCheckSelectionHabitStore } from './selectionHabits.js'
import { computeUniqueDustForModel } from './disenchantDust.js'
import { resolveItemSourceForModel } from '../../../shared/itemSource.js'
import { loadWikiItemSourceIndex } from './itemSourceCatalog.js'
import { resolveLocalPriceQuote } from './localPriceQuote.js'
import { createListingLocalizer } from './listingLocalizer.js'
import { buildListingItemPreview, cleanTradeDisplayText } from './listingPreview.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import { translateAffixFallback, translateResourceName } from '../crafting/manualLocalization.js'
import {
  DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
  openExternalUrl,
  validateSafeExternalUrl
} from '../window/externalLinks.js'
import {
  buildOfficialTradeQuery,
  createPriceCheckModel,
  mergeStatIntoList,
  refreshPseudoStats,
  sanitizePriceCheckModel,
  sanitizePriceCheckOptions
} from './query.js'
import { appendStatCountGroupsToTradeQuery, statToQuery } from './awakenedTrade.js'

const DISTRIBUTION_REQUEST_INTERVAL_MS = 1000
const DISTRIBUTION_HIGH_WATERMARK_DELAY_MS = 3000
const IRREVERSIBLE_CLIPBOARD_MOJIBAKE_MESSAGE = '游戏复制出的物品文本编码已损坏，请重试复制；如反复出现可切换输入法或重启游戏客户端'
const HOTKEY_CAPTURE_TTL_MS = 3000
const HOTKEY_CAPTURE_DEBOUNCE_MS = 150
const DC_RATE_SUCCESS_TTL_MS = 15 * 60 * 1000
const DC_RATE_FAILURE_COOLDOWN_MS = 60 * 1000
const DC_RATE_TRADE_SAMPLE_FAILURE_COOLDOWN_MS = 10 * 60 * 1000
const DC_RATE_MAX_PACE_WAIT_MS = 12_000
const SLOW_QUERY_THRESHOLD_MS = 5000
const SLOW_QUERY_HINT_GENERIC = '官方市集当前响应较慢，可能处于高峰拥堵或受网络代理 / 加速器节点影响'

function formatSlowSearchHint(searchDurationMs) {
  if (Number.isFinite(searchDurationMs) && searchDurationMs >= 100) {
    return `官方市集响应较慢（搜索耗时 ${(searchDurationMs / 1000).toFixed(1)} 秒），也可尝试切换网络代理 / 加速器节点`
  }
  return SLOW_QUERY_HINT_GENERIC
}

function createSentinelCaptureError() {
  const error = new ChaosRecipeError(
    CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY,
    '没有从游戏捕获到物品，请确认鼠标正悬停在物品上',
    { clipboardState: 'sentinel' }
  )
  error.priceCheckErrorLogged = true
  return error
}

function createIrreversibleMojibakeError() {
  return new ChaosRecipeError(
    CHAOS_ERROR_CODES.INVALID_REQUEST,
    IRREVERSIBLE_CLIPBOARD_MOJIBAKE_MESSAGE,
    { clipboardMojibake: true }
  )
}

const QUICK_PREVIEW_CLASS_RE = /^(?:物品类别|物品種類|物品种类|物品類別|Item Class)\s*[:：]\s*(.+)$/i
const QUICK_PREVIEW_RARITY_RE = /^(?:稀\s*有\s*度|Rarity)\s*[:：]\s*(.+)$/i
const QUICK_PREVIEW_FIELD_RE = /^[^:：]{1,24}[:：]/
const ITEM_NOTE_LINE_RE = /^(?:Note|备注|備註|说明|說明)\s*[:：]/i
const CJK_TEXT_RE = /[\u3400-\u9fff]/u

export function needsPriceCheckLocalizationDictionary(rawText) {
  const text = String(rawText || '').trim()
  if (!text || !CJK_TEXT_RE.test(text)) return false
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return lines.some(line => !ITEM_NOTE_LINE_RE.test(line) && CJK_TEXT_RE.test(line))
}

export function extractQuickItemPreview(rawText) {
  const text = String(rawText || '').trim()
  if (!text || isClipboardCaptureSentinel(text) || isIrreversibleClipboardMojibake(text)) return null
  const lines = text.split(/\r?\n/)
  const headerLines = []
  let hasSeparator = false
  for (let i = 0; i < lines.length && i < 12; i += 1) {
    const trimmed = lines[i].trim()
    if (/^-{3,}$/.test(trimmed)) {
      hasSeparator = true
      break
    }
    if (trimmed) headerLines.push(trimmed)
  }
  if (!headerLines.length) return null
  let itemClass = ''
  let rarity = ''
  const nameLines = []
  for (const line of headerLines) {
    const classMatch = line.match(QUICK_PREVIEW_CLASS_RE)
    if (classMatch) {
      itemClass = classMatch[1].trim()
      continue
    }
    const rarityMatch = line.match(QUICK_PREVIEW_RARITY_RE)
    if (rarityMatch) {
      rarity = rarityMatch[1].trim()
      continue
    }
    const unwrappedLine = unwrapPoeRichTextTags(line)
    if (!QUICK_PREVIEW_FIELD_RE.test(unwrappedLine)) {
      nameLines.push(unwrappedLine.trim() || line)
    }
  }
  if (!itemClass && !rarity && !hasSeparator) return null
  const title = nameLines[0] || itemClass || ''
  if (!title) return null
  const subtitle = nameLines.length > 1
    ? nameLines.slice(1).join(' · ')
    : [rarity, itemClass].filter(Boolean).join(' · ')
  return {
    title: title.slice(0, 120),
    subtitle: subtitle.slice(0, 160),
    rarity: rarity.slice(0, 40),
    itemClass: itemClass.slice(0, 80)
  }
}

const BUILTIN_ANALYSIS_RULES = Object.freeze({
  parseItemInfo,
  isMercenaryWarrantText,
  createPriceCheckModel,
  buildOfficialTradeQuery,
  sanitizePriceCheckModel,
  sanitizePriceCheckOptions,
  mergeStatIntoList,
  refreshPseudoStats,
  resolveCatalogStat,
  warmTradeCatalogIndexes,
  syncModelHabitMetadata,
  applyGameTextPresentation,
  applyOriginalModifierText,
  createMercenaryWarrantResolver,
  createLocalizationDictionary: createLocalizationTextResolver,
  applyCatalogPatch: (baseCatalog) => baseCatalog
})

function waitForDistributionBatch(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('查询已取消', 'AbortError'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function resultIds(search) {
  if (Array.isArray(search?.result)) return search.result
  if (search?.result && typeof search.result === 'object') return Object.keys(search.result)
  return []
}

function isUnknownBaseTypeError(error) {
  return error?.details?.status === 400 &&
    /unknown item base type/i.test(String(error?.details?.officialMessage || ''))
}

function isQueryTooComplexError(error) {
  return error?.details?.status === 400 &&
    /(?:query.{0,16}too complex|too complex|查询.{0,12}复杂)/i.test(String(error?.details?.officialMessage || error?.message || ''))
}

function withoutBaseType(query) {
  const fallback = structuredClone(query)
  delete fallback.query?.type
  return fallback
}

function medianSorted(values) {
  if (!values.length) return null
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function extractEntryChaosPerDivine(entry) {
  const offers = Array.isArray(entry?.listing?.offers) ? entry.listing.offers : []
  if (offers.length > 0) {
    let best = null
    for (const offer of offers) {
      const exchangeCurrency = String(offer?.exchange?.currency || '').trim().toLowerCase()
      const itemCurrency = String(offer?.item?.currency || '').trim().toLowerCase()
      const exchangeAmount = Number(offer?.exchange?.amount)
      const itemAmount = Number(offer?.item?.amount)
      if (exchangeCurrency !== 'chaos' || itemCurrency !== 'divine') continue
      if (!Number.isFinite(exchangeAmount) || exchangeAmount <= 0) continue
      if (!Number.isFinite(itemAmount) || itemAmount <= 0) continue
      const unitChaos = exchangeAmount / itemAmount
      if (Number.isFinite(unitChaos) && unitChaos > 0 && (best === null || unitChaos < best)) {
        best = unitChaos
      }
    }
    if (best !== null) return best
  }
  const price = entry?.listing?.price
  const amount = Number(price?.amount)
  const currency = String(price?.currency || '').trim().toLowerCase()
  if (Number.isFinite(amount) && amount > 0 && currency === 'chaos') {
    return amount
  }
  return null
}

/**
 * 从官方市集神圣石（混沌标价或通货交易所挂单）样本中稳健计算代表 D:C 汇率：
 * 1. 同时兼容 /api/trade/exchange（listing.offers）与 /api/trade/search（listing.price）；
 * 2. 按卖家去重并排除自身挂单；
 * 3. 跳过底部明显钓鱼/摆设低价，并按中位锚点剔除极端离群值；
 * 4. 取核心区间中位数作为代表值。
 */
export function computeRobustDcSampleRate(entries = [], accountName = '') {
  const unique = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const amount = extractEntryChaosPerDivine(entry)
    const account = entry?.listing?.account || {}
    const seller = String(account.name || account.lastCharacterName || entry?.id || '')
    if (!Number.isFinite(amount) || amount <= 0) continue
    if (accountName && account.name === accountName) continue
    if (seller && unique.has(seller)) continue
    if (seller) unique.set(seller, amount)
  }
  const sorted = [...unique.values()].sort((a, b) => a - b)
  const rawSampleCount = sorted.length
  if (!rawSampleCount) return null

  // 升序排在最前的几条极易包含摆设/钓鱼低价，按样本量动态跳过底部异常
  const dropLowCount = rawSampleCount >= 8
    ? Math.min(3, Math.floor(rawSampleCount * 0.25))
    : (rawSampleCount >= 4 ? 1 : 0)
  const afterLowTrim = sorted.slice(dropLowCount)
  const anchorPool = afterLowTrim.length >= 4
    ? afterLowTrim.slice(Math.floor(afterLowTrim.length * 0.2))
    : afterLowTrim
  const anchor = medianSorted(anchorPool) ?? medianSorted(afterLowTrim)
  const core = anchor > 0
    ? afterLowTrim.filter((v) => v >= anchor * 0.65 && v <= anchor * 1.8)
    : afterLowTrim
  const finalPool = core.length >= 2 ? core : afterLowTrim
  const median = medianSorted(finalPool)
  if (!(median > 0)) return null
  const value = median >= 10 ? Math.round(median) : Math.round(median * 10) / 10
  return {
    value,
    sampleCount: finalPool.length,
    rawSampleCount,
    trimmedCount: rawSampleCount - finalPool.length
  }
}

function extractQueryStatIds(query) {
  const groups = Array.isArray(query?.query?.stats) ? query.query.stats : []
  const ids = []
  const seen = new Set()
  for (const group of groups) {
    for (const filter of group?.filters || []) {
      const id = String(filter?.id || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return ids.slice(0, 48)
}

function errorSnapshot(error, fallbackCode = 'NETWORK_ERROR') {
  return {
    code: error?.code || fallbackCode,
    message: error?.message || '查价失败',
    details: structuredClone(error?.details || {})
  }
}

function normalizeListing(entry, currencyLabels = {}, previewOptions = null) {
  const price = entry?.listing?.price
  const account = entry?.listing?.account || {}
  const amount = Number(price?.amount)
  const hasHideoutToken = Boolean(String(entry?.listing?.hideout_token || '').trim())
  const itemPreview = previewOptions ? buildListingItemPreview(entry, previewOptions) : null
  return {
    id: String(entry?.id || ''),
    indexed: String(entry?.listing?.indexed || ''),
    accountName: String(account.name || ''),
    characterName: String(account.lastCharacterName || ''),
    online: Boolean(account.online),
    afk: account.online?.status === 'afk',
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    currency: String(price?.currency || ''),
    currencyLabel: String(currencyLabels?.[price?.currency] || ''),
    priceType: String(price?.type || ''),
    whisper: String(entry?.listing?.whisper || ''),
    itemLevel: Number(entry?.item?.ilvl) || null,
    seller: String(account.name || account.lastCharacterName || ''),
    instantBuyout: hasHideoutToken || ['psapi', 'securable'].includes(String(entry?.listing?.method || '')),
    hasHideoutToken,
    ...(itemPreview ? { itemPreview } : {})
  }
}

export function summarizeListings(entries, accountName = '', currencyLabels = {}, previewOptions = null) {
  const listings = entries.map((entry, index) => (
    normalizeListing(entry, currencyLabels, index < 50 ? previewOptions : null)
  )).filter((entry) => entry.id)
  const unique = new Map()
  for (const listing of listings) {
    if (!listing.amount || !listing.currency || listing.accountName === accountName) continue
    const sellerKey = listing.accountName || listing.characterName || listing.id
    if (!unique.has(sellerKey)) unique.set(sellerKey, listing)
  }
  const usable = [...unique.values()]
  const groups = Object.groupBy
    ? Object.groupBy(usable, (entry) => entry.currency)
    : usable.reduce((all, entry) => ((all[entry.currency] ||= []).push(entry), all), {})
  const samples = Object.entries(groups).map(([currency, values]) => {
    const sorted = values.map((entry) => entry.amount).sort((a, b) => a - b)
    if (sorted.length < 3) return { currency, count: sorted.length, median: null }
    const middle = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    return { currency, count: sorted.length, median }
  })
  return { listings, samples, disclaimer: '挂单参考，不代表成交价' }
}

export function buildPriceDistribution(entries, accountName = '', dcRate = null, target = 100, currencyLabels = {}) {
  const unique = new Map()
  for (const listing of entries.map((entry) => normalizeListing(entry, currencyLabels))) {
    if (!listing.id || !listing.amount || !listing.currency || listing.accountName === accountName) continue
    const sellerKey = listing.accountName || listing.characterName || listing.id
    if (!unique.has(sellerKey)) unique.set(sellerKey, listing)
  }
  const rate = Number(dcRate?.value)
  const canConvert = Number.isFinite(rate) && rate > 0
  const groups = new Map()
  for (const listing of unique.values()) {
    let key
    let chaosEquivalent = null
    if (listing.currency === 'chaos') {
      chaosEquivalent = Math.round(listing.amount * 10) / 10
      key = `chaos:${chaosEquivalent}`
    } else if (listing.currency === 'divine' && canConvert) {
      chaosEquivalent = Math.round(listing.amount * rate * 10) / 10
      key = `chaos:${chaosEquivalent}`
    } else {
      key = `${listing.currency}:${listing.amount}`
    }
    const group = groups.get(key) || {
      key,
      amount: chaosEquivalent ?? listing.amount,
      currency: chaosEquivalent != null ? 'chaos' : listing.currency,
      currencyLabel: chaosEquivalent != null ? (currencyLabels.chaos || '混沌石') : listing.currencyLabel,
      chaosEquivalent,
      count: 0,
      chaosCount: 0,
      divineCount: 0
    }
    group.count += 1
    if (listing.currency === 'chaos') group.chaosCount += 1
    if (listing.currency === 'divine') group.divineCount += 1
    groups.set(key, group)
  }
  const usable = unique.size
  const points = [...groups.values()]
    .map((group) => ({ ...group, percent: usable ? Math.round((group.count / usable) * 1000) / 10 : 0 }))
    .sort((a, b) => {
      if (a.currency === b.currency) return a.amount - b.amount
      return a.currency.localeCompare(b.currency)
    })
  const highest = points.reduce((max, group) => Math.max(max, group.count), 0)
  for (const group of points) group.highest = highest > 0 && group.count === highest
  return {
    target,
    fetched: Math.min(entries.length, target),
    usable,
    complete: entries.length >= target,
    converted: canConvert,
    groups: points,
    disclaimer: '已抓取挂单样本分布，不代表全部挂单或实际成交价'
  }
}

function convertQuoteCurrencyToChaos(amount, currency, dcRateValue) {
  const num = Number(amount)
  if (!(Number.isFinite(num) && num > 0)) return null
  const key = String(currency || '').trim().toLowerCase()
  if (key === 'chaos' || key === 'c') return num
  if (key === 'divine' || key === 'div') return dcRateValue > 0 ? num * dcRateValue : null
  if (key === 'alch' || key === 'alchemy') return num * 0.15
  if (key === 'alt' || key === 'alteration') return num * 0.1
  if (key === 'regal' || key === 'scour' || key === 'scouring' || key === 'blessed') return num * 0.5
  if (key === 'exalted' || key === 'exalt' || key === 'ex') {
    return dcRateValue > 0 ? num * Math.min(25, Math.max(5, dcRateValue * 0.08)) : null
  }
  return null
}

function computeNonInstantAnchorPrice(sortedValues = []) {
  const rawCount = sortedValues.length
  if (!rawCount) return { value: null, sampleCount: 0 }
  if (rawCount === 1) return { value: sortedValues[0], sampleCount: 1 }

  // 仅在最低挂单与次低单存在明显断崖式低价钓鱼（< 次低价 60%）时剔除孤立极低异常单，最多剔除 2 单
  let startIdx = 0
  const maxDrop = Math.min(2, rawCount - 2)
  while (startIdx < maxDrop && sortedValues[startIdx] < sortedValues[startIdx + 1] * 0.6) {
    startIdx += 1
  }
  const trimmed = sortedValues.slice(startIdx)
  // 严禁被尾部高价/镜子离群单拉爆：仅以前排合理报价窗口（不超过首单 2 倍且最多取前 4 单）作为锚点池
  const baseLow = trimmed[0]
  const frontWindow = trimmed.filter((v) => v <= baseLow * 2.0).slice(0, 4)
  const pool = frontWindow.length >= 2 ? frontWindow : trimmed.slice(0, Math.min(3, trimmed.length))
  const med = medianSorted(pool)
  return {
    value: med > 0 ? med : baseLow,
    sampleCount: pool.length
  }
}

function normalizeCnTradeTerm(text = '') {
  const str = String(text || '').trim()
  if (!str) return ''
  const simplified = /[\u3400-\u9fff]/u.test(str)
    ? toSimplifiedChinese(str, { from: 'tw', to: 'cn' })
    : str
  return simplified.replace(/召唤物/g, '召唤生物')
}

function extractRawQuoteModText(mod) {
  if (typeof mod === 'string') return cleanTradeDisplayText(mod)
  if (!mod || typeof mod !== 'object') return ''
  for (const field of ['displayText', 'text', 'inlineText', 'description', 'rawText']) {
    if (typeof mod[field] === 'string' && mod[field].trim()) {
      return cleanTradeDisplayText(mod[field])
    }
  }
  return ''
}

function resolveQuoteModCategory(mod, defaultType) {
  if (!mod || typeof mod !== 'object') return defaultType
  const flags = mod.flags && typeof mod.flags === 'object' ? mod.flags : mod
  const domain = String(mod.domain || '').toLowerCase()
  if (defaultType === 'explicit') {
    if (flags.fractured === true || domain === 'fractured') return 'fractured'
    if (flags.crafted === true || domain === 'crafted') return 'crafted'
    if (flags.enchant === true || domain === 'enchant') return 'enchant'
  }
  return defaultType
}

export function extractQuoteListingSummaryLines(entry, localizerOrOptions = null) {
  const item = entry?.item
  if (!item || typeof item !== 'object') return []

  const isLocalizerDirect = Boolean(
    localizerOrOptions
    && (typeof localizerOrOptions.localizeMod === 'function' || typeof localizerOrOptions.translateLine === 'function')
  )
  const listingLocalizer = isLocalizerDirect ? localizerOrOptions : (localizerOrOptions?.listingLocalizer || null)
  const localizationResolver = isLocalizerDirect ? null : (localizerOrOptions?.localizationResolver || null)
  const catalog = isLocalizerDirect ? null : (localizerOrOptions?.catalog || null)
  const shouldLocalize = isLocalizerDirect
    ? true
    : (localizerOrOptions?.shouldLocalize ?? Boolean(listingLocalizer || localizationResolver))

  const normalizeLocalizedParts = (text) => String(text || '')
    .split(/\r?\n/)
    .map((part) => normalizeCnTradeTerm(cleanTradeDisplayText(part)))
    .filter(Boolean)

  const localizeSingleSegment = (rawSegment) => {
    const raw = cleanTradeDisplayText(rawSegment).replace(/\r?\n/g, ' ').replace(/\s{2,}/g, ' ').trim()
    if (!raw) return ''
    if (/[\u3400-\u9fff]/u.test(raw)) {
      return normalizeCnTradeTerm(raw)
    }
    if (!shouldLocalize) return raw

    if (listingLocalizer) {
      try {
        if (typeof listingLocalizer.localizeMod === 'function') {
          const hit = listingLocalizer.localizeMod(raw, { locale: 'cn' })
          if (hit && hit !== raw && /[\u3400-\u9fff]/u.test(hit)) {
            return normalizeCnTradeTerm(hit)
          }
        }
        if (typeof listingLocalizer.translateLine === 'function') {
          const hit = listingLocalizer.translateLine(raw)
          if (hit && hit !== raw) {
            return normalizeCnTradeTerm(hit)
          }
        }
      } catch {
        // 回退下一级汉化管道
      }
    }

    if (localizationResolver && typeof localizationResolver.localize === 'function') {
      try {
        const hit = localizationResolver.localize(raw, { locale: 'cn' })
        if (hit && hit !== raw && /[\u3400-\u9fff]/u.test(hit)) {
          return normalizeCnTradeTerm(hit)
        }
      } catch {
        // 回退内置词缀表
      }
    }

    try {
      const fallback = translateAffixFallback(raw, { catalog, allowLineSplit: false })
      if (fallback && fallback !== raw && /[\u3400-\u9fff]/u.test(fallback)) {
        return normalizeCnTradeTerm(fallback)
      }
    } catch {
      // 安全回退原文
    }

    return raw
  }

  const localizeLine = (rawText) => {
    const raw = cleanTradeDisplayText(rawText)
    if (!raw) return ''
    if (!/\r?\n/.test(raw)) {
      const single = localizeSingleSegment(raw)
      return normalizeLocalizedParts(single).join(' · ')
    }

    const rawLines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (!rawLines.length) return ''

    const localizedParts = []
    let translatedCount = 0
    for (const subLine of rawLines) {
      const localized = localizeSingleSegment(subLine)
      if (localized && (localized !== subLine || /[\u3400-\u9fff]/u.test(localized))) {
        translatedCount += 1
      }
      localizedParts.push(...normalizeLocalizedParts(localized || subLine))
    }

    // 若逐行均未命中，兜底尝试整体多行词缀查表后再拆行规整，确保无原始换行黏连
    if (translatedCount === 0 && shouldLocalize) {
      let wholeHit = ''
      if (listingLocalizer) {
        try {
          if (typeof listingLocalizer.localizeMod === 'function') {
            const hit = listingLocalizer.localizeMod(raw, { locale: 'cn' })
            if (hit && hit !== raw && /[\u3400-\u9fff]/u.test(hit)) wholeHit = hit
          }
          if (!wholeHit && typeof listingLocalizer.translateLine === 'function') {
            const hit = listingLocalizer.translateLine(raw)
            if (hit && hit !== raw) wholeHit = hit
          }
        } catch {
          // 回退下一级汉化管道
        }
      }
      if (!wholeHit && localizationResolver && typeof localizationResolver.localize === 'function') {
        try {
          const hit = localizationResolver.localize(raw, { locale: 'cn' })
          if (hit && hit !== raw && /[\u3400-\u9fff]/u.test(hit)) wholeHit = hit
        } catch {
          // 回退内置词缀表
        }
      }
      if (!wholeHit) {
        try {
          const fallback = translateAffixFallback(raw, { catalog, allowLineSplit: false })
          if (fallback && fallback !== raw && /[\u3400-\u9fff]/u.test(fallback)) wholeHit = fallback
        } catch {
          // 安全回退原文
        }
      }
      if (wholeHit) {
        return normalizeLocalizedParts(wholeHit).join(' · ')
      }
    }

    return localizedParts.join(' · ')
  }

  const buckets = {
    enchant: [],
    fractured: [],
    implicit: [],
    explicit: [],
    crafted: []
  }

  const collect = (list, defaultType) => {
    for (const mod of Array.isArray(list) ? list : []) {
      const raw = extractRawQuoteModText(mod)
      if (!raw) continue
      const category = resolveQuoteModCategory(mod, defaultType)
      const localized = localizeLine(raw)
      if (!localized) continue
      const bucket = buckets[category] || buckets.explicit
      bucket.push(localized)
    }
  }

  collect(item.fracturedMods, 'fractured')
  collect(item.enchantMods, 'enchant')
  collect(item.implicitMods, 'implicit')
  collect(item.explicitMods, 'explicit')
  collect(item.craftedMods, 'crafted')

  const lines = []
  for (const t of buckets.fractured) lines.push(`[破裂] ${t}`)
  for (const t of buckets.enchant) lines.push(`[附魔] ${t}`)
  for (const t of buckets.implicit) lines.push(`[基底] ${t}`)
  for (const t of buckets.explicit) lines.push(t)
  for (const t of buckets.crafted) lines.push(`[工艺] ${t}`)

  return lines.slice(0, 8)
}

const CN_QUOTE_CURRENCY_LABELS = Object.freeze({
  divine: '神圣石',
  div: '神圣石',
  chaos: '混沌石',
  c: '混沌石',
  exalt: '崇高石',
  exalted: '崇高石',
  ex: '崇高石',
  mirror: '卡兰德的魔镜',
  mir: '卡兰德的魔镜',
  alch: '点金石',
  alchemy: '点金石',
  alt: '改造石',
  alteration: '改造石',
  annul: '剥离石',
  aug: '增幅石',
  augment: '增幅石',
  transmute: '蜕变石',
  regal: '富豪石',
  regret: '后悔石',
  scour: '重铸石',
  scouring: '重铸石',
  vaal: '瓦尔宝珠',
  fuse: '链接石',
  fusing: '链接石',
  jewellers: '工匠石',
  chrome: '幻色石',
  gcp: '宝石匠的棱镜',
  chisel: '制图钉',
  blessed: '祝福石',
  chance: '机会石',
  ancient: '远古石',
  sacred: '崇神石',
  horizon: '地平石',
  harbinger: '先驱石',
  binding: '束缚石',
  instilling: '灌注石',
  enkindling: '启明石',
  bauble: '玻璃弹珠',
  scrap: '护甲片',
  whetstone: '磨刀石',
  'fracturing-orb': '破溃宝珠',
  'veiled-chaos-orb': '加密混沌石',
  'veiled-exalted-orb': '加密崇高石',
  'hinekoras-lock': '希内科拉之锁'
})

function resolveLocalizedQuoteCurrencyLabel(currency, currencyLabels = {}, shouldLocalize = false) {
  const key = String(currency || '').trim().toLowerCase()
  const rawLabel = String(currencyLabels?.[key] || '').trim()
  if (rawLabel && /[\u3400-\u9fff]/u.test(rawLabel)) {
    return normalizeCnTradeTerm(rawLabel)
  }
  if (CN_QUOTE_CURRENCY_LABELS[key]) {
    return CN_QUOTE_CURRENCY_LABELS[key]
  }
  if (rawLabel && shouldLocalize) {
    const translated = translateResourceName(rawLabel)
    if (translated && /[\u3400-\u9fff]/u.test(translated)) {
      return normalizeCnTradeTerm(translated)
    }
  }
  return rawLabel || key
}

export function computeInstantMarketQuoteSummary(entries = [], {
  accountName = '',
  dcRate = null,
  currencyLabels = {},
  listingLocalizer = null,
  localizationResolver = null,
  catalog = null,
  serverMode = null,
  statusMode = 'instant'
} = {}) {
  const dcRateValue = Number(dcRate) > 0 ? Number(dcRate) : 0
  const isInstantMode = statusMode === 'instant' || statusMode === 'securable' || statusMode === 'instant_buyout'
  const shouldLocalize = serverMode === 'international' || Boolean(listingLocalizer || localizationResolver)
  const seenSellers = new Set()
  const usableListings = []

  for (const entry of Array.isArray(entries) ? entries : []) {
    const price = entry?.listing?.price
    const amount = Number(price?.amount)
    const currency = String(price?.currency || '').trim().toLowerCase()
    if (!(Number.isFinite(amount) && amount > 0 && currency)) continue

    const account = entry?.listing?.account || {}
    const sellerAccount = String(account.name || '')
    if (accountName && sellerAccount === accountName) continue

    const chaosEquiv = convertQuoteCurrencyToChaos(amount, currency, dcRateValue)
    const isFallbackDivine = dcRateValue <= 0 && currency === 'divine'
    if (chaosEquiv === null && !isFallbackDivine) continue

    const sellerKey = String(account.name || account.lastCharacterName || entry?.id || '')
    if (sellerKey && seenSellers.has(sellerKey)) continue
    if (sellerKey) seenSellers.add(sellerKey)

    const indexedAt = String(entry?.listing?.indexed || '')
    const currencyLabel = resolveLocalizedQuoteCurrencyLabel(currency, currencyLabels, shouldLocalize)
    const baseType = String(entry?.item?.baseType || entry?.item?.typeLine || '').trim()

    usableListings.push({
      id: String(entry?.id || ''),
      chaosValue: chaosEquiv !== null ? Number(chaosEquiv.toFixed(1)) : null,
      priceAmount: amount,
      priceCurrency: currency,
      amount,
      currency,
      currencyLabel,
      baseType,
      accountName: sellerAccount,
      characterName: String(account.lastCharacterName || ''),
      seller: sellerKey,
      indexedAt,
      indexed: indexedAt,
      itemLevel: Number(entry?.item?.ilvl) || null,
      instantBuyout: isInstantMode,
      summaryLines: extractQuoteListingSummaryLines(entry, {
        listingLocalizer,
        localizationResolver,
        catalog,
        shouldLocalize
      })
    })
  }

  const chaosListings = usableListings
    .filter((item) => item.chaosValue !== null && item.chaosValue > 0)
    .sort((a, b) => a.chaosValue - b.chaosValue)

  if (chaosListings.length > 0) {
    const sortedChaos = chaosListings.map((item) => item.chaosValue)
    // 异步金币立即一口价（securable）：每一单均可直接进藏身处秒买，不存在私聊摆拍钓鱼，直接取有效直购最低价
    const anchor = isInstantMode
      ? { value: sortedChaos[0], sampleCount: sortedChaos.length }
      : computeNonInstantAnchorPrice(sortedChaos)
    const referenceChaos = anchor.value !== null ? Number(anchor.value.toFixed(1)) : null
    const referenceDivine = referenceChaos !== null && dcRateValue > 0
      ? Number((referenceChaos / dcRateValue).toFixed(2))
      : null
    return {
      referenceChaos,
      referenceDivine,
      sampleCount: anchor.sampleCount,
      listings: chaosListings.slice(0, 5)
    }
  }

  // 当 D:C 汇率暂未就绪但挂单以神圣石标价时，仍可返回神圣石一口价参考
  const divineListings = usableListings
    .filter((item) => item.priceCurrency === 'divine' && item.priceAmount > 0)
    .sort((a, b) => a.priceAmount - b.priceAmount)

  if (divineListings.length > 0) {
    const sortedDivine = divineListings.map((item) => item.priceAmount)
    const anchorDiv = isInstantMode
      ? { value: sortedDivine[0], sampleCount: sortedDivine.length }
      : computeNonInstantAnchorPrice(sortedDivine)
    return {
      referenceChaos: null,
      referenceDivine: anchorDiv.value !== null ? Number(anchorDiv.value.toFixed(2)) : null,
      sampleCount: anchorDiv.sampleCount,
      listings: divineListings.slice(0, 5)
    }
  }

  return {
    referenceChaos: null,
    referenceDivine: null,
    sampleCount: 0,
    listings: []
  }
}

const INSTANT_FALLBACK_CATALOG_CACHE = new WeakMap()
const INSTANT_SHIELD_BLOCK_STAT = 'stat_4253454700'
const INSTANT_STAFF_BLOCK_STAT = 'stat_1001829678'
const INSTANT_SHIELD_CAT_RE = /^(?:盾|盾牌|Shields?|armour\.shield)$/i
const INSTANT_STAFF_CAT_RE = /^(?:长杖|战杖|Staves|Staff|Warstaves|Warstaff|weapon\.(?:staff|warstaff))$/i

function compactStatText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function normalizeInstantFallbackKey(value) {
  return compactStatText(value)
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/[+-]#/g, '#')
    .toLowerCase()
}

function escapeRegExpLiteral(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function instantRefTemplateToRegExp(template) {
  const escaped = escapeRegExpLiteral(compactStatText(template))
    .replace(/\\#/, '([+-]?\\d+(?:\\.\\d+)?)')
    .replace(/#/g, '([+-]?\\d+(?:\\.\\d+)?)')
    .replace(/\s+/g, '\\s+')
  return new RegExp(`^${escaped}$`, 'i')
}

function getInstantFallbackCatalogIndex(catalog) {
  if (!catalog || typeof catalog !== 'object') return null
  const cached = INSTANT_FALLBACK_CATALOG_CACHE.get(catalog)
  if (cached) return cached
  const refIndex = new Map()
  const entryById = new Map()
  for (const entry of catalog.stats || []) {
    if (!entry || typeof entry !== 'object') continue
    for (const [type, rawIds] of Object.entries(entry.ids || {})) {
      const list = Array.isArray(rawIds) ? rawIds : [rawIds]
      for (const id of list) {
        if (id) entryById.set(String(id), entry)
      }
      if (!Array.isArray(entry.refs) || !entry.refs.length) continue
      for (const ref of entry.refs) {
        const cleanRef = compactStatText(ref)
        if (!cleanRef) continue
        const key = normalizeInstantFallbackKey(cleanRef)
        const bucket = refIndex.get(key) || []
        bucket.push({ entry, ref: cleanRef, type, ids: list.filter(Boolean) })
        refIndex.set(key, bucket)
      }
    }
  }
  const built = { refIndex, entryById }
  INSTANT_FALLBACK_CATALOG_CACHE.set(catalog, built)
  return built
}

function pickCanonicalInstantCandidate(candidates, rawText, catalogIndex) {
  if (!Array.isArray(candidates) || candidates.length < 2) return null
  const text = compactStatText(rawText)
  const hasDigits = /\d/.test(text)

  // Rule 1: Prefer parameterized '#' stat over fixed-literal unique stat
  // (e.g. "Projectiles Pierce # additional Targets" vs literal "Projectiles Pierce 2 additional Targets")
  if (hasDigits) {
    const parameterized = candidates.filter((c) => /#/.test(String(c?.matcher || '')))
    const fixedLiteral = candidates.filter((c) => !/#/.test(String(c?.matcher || '')))
    if (parameterized.length === 1 && fixedLiteral.length > 0) {
      return parameterized[0]
    }
  }

  // Rule 2: Prefer candidate whose official primary matcher (entry.matchers[0]) matches verbatim
  // (e.g. "不会中毒" vs "#% 几率避免中毒", "击中时对敌人附加脆弱诅咒。" vs "有 #% 几率...")
  if (catalogIndex?.entryById) {
    const textLower = text.toLowerCase()
    const exactPrimary = candidates.filter((c) => {
      const entry = catalogIndex.entryById.get(String(c?.id || ''))
      const primary = compactStatText(entry?.matchers?.[0] || '')
      if (!primary) return false
      if (primary.toLowerCase() === textLower) return true
      if (!/#/.test(primary) && normalizeInstantFallbackKey(primary) === normalizeInstantFallbackKey(text)) {
        return true
      }
      return false
    })
    if (exactPrimary.length === 1) return exactPrimary[0]
  }

  return null
}

const INSTANT_FOOTER_OR_STATE_LINE_RE = /^(?:塑界者物品|裂界者物品|圣战者物品|救赎者物品|狩猎者物品|督军物品|焚界者物品|灭界者物品|忆境物品|分裂之物|已腐化|已复制|未鉴定|已分裂|Shaper Item|Elder Item|Crusader Item|Redeemer Item|Hunter Item|Warlord Item|Searing Exarch Item|Eater of Worlds Item|Synthesised Item|Fractured Item|Corrupted|Mirrored|Unidentified|Split)$/i
const INSTANT_HEADER_SECTION_RE = /^(?:物品类别|稀\s*有\s*度|物品等级|需求|插槽|品质|护甲|闪避值|能量护盾|物理伤害|元素伤害|攻击暴击率|每秒攻击次数|Item Class|Rarity|Item Level|Requirements|Sockets|Quality|Armour|Evasion Rating|Energy Shield|Physical Damage|Elemental Damage|Critical Strike Chance|Attacks per Second)\s*[:：]/i

function buildInstantModelStat(match, text, type, { negate = false, valueless = false } = {}) {
  const baseValues = valueless
    ? []
    : (Array.isArray(match.values) ? match.values.map(Number).filter(Number.isFinite) : [])
  // Follow query/sanitizer.js + awakenedTrade.js statToQuery contract:
  // - `values` MUST carry signed numbers (e.g. [-30] when negate: true) so
  //   multiplierForMergedValues(values, -1) preserves valueMultiplier === -1 in sanitizePriceCheckModel.
  // - `min` carries the positive display boundary (e.g. 30) and `max` stays undefined so
  //   statToQuery converts it once into { max: -30 } in BOTH AND (sanitized) and COUNT paths.
  const values = negate ? baseValues.map((v) => -Math.abs(v)) : baseValues
  const valueMultiplier = negate ? -1 : (Number(match.valueMultiplier) || 1)
  const numericValue = values.length
    ? (values.length === 1 ? values[0] : values.reduce((a, b) => a + b, 0) / values.length)
    : undefined
  const thresholdPatch = numericValue === undefined
    ? {}
    : (valueMultiplier === -1
        ? { min: Math.abs(numericValue) }
        : (numericValue < 0 ? { max: numericValue } : { min: numericValue }))
  return {
    key: `${match.id}:fallback:${text}`,
    id: match.id,
    label: match.label || text,
    text,
    matcher: match.matcher || text,
    type,
    refs: [...(match.refs || [])],
    ref: match.ref || (match.refs?.length === 1 ? match.refs[0] : null),
    tier: null,
    tags: [],
    values,
    valueMultiplier,
    merge: match.merge || null,
    sources: [{
      key: `${match.id}:fallback:0`,
      id: match.id,
      type,
      text,
      name: '',
      values,
      valueMultiplier,
      refs: [...(match.refs || [])],
      ref: match.ref || null
    }],
    enabled: true,
    ...thresholdPatch
  }
}

function resolveInstantFallbackForText(catalog, resolveStatFn, rawText, type, context = {}) {
  const text = compactStatText(rawText)
  if (!text || !catalog) return null
  const catalogIndex = getInstantFallbackCatalogIndex(catalog)

  const tryResolveDirect = (candidateText, opts = {}) => {
    const res = resolveStatFn(catalog, candidateText, type, context)
    if (res?.match) {
      return buildInstantModelStat(res.match, text, type, opts)
    }
    if (Array.isArray(res?.candidates) && res.candidates.length >= 2) {
      const picked = pickCanonicalInstantCandidate(res.candidates, candidateText, catalogIndex)
      if (picked) return buildInstantModelStat(picked, text, type, opts)
    }
    return null
  }

  // 1) Direct resolve + canonical ambiguity disambiguation (also handles short lines like CN "终结")
  const direct = tryResolveDirect(text)
  if (direct) return direct

  // 2) Match against catalog entry.refs (e.g. INTL "Trigger a Socketed Spell when you Use a Skill, with a 8 second Cooldown ...")
  if (catalogIndex?.refIndex) {
    const key = normalizeInstantFallbackKey(text)
    const bucket = catalogIndex.refIndex.get(key) || []
    const category = compactStatText(context.category || '')
    const isShield = INSTANT_SHIELD_CAT_RE.test(category)
    const isStaff = INSTANT_STAFF_CAT_RE.test(category)
    const refHits = new Map()
    for (const item of bucket) {
      if (item.type !== type) continue
      const m = text.match(instantRefTemplateToRegExp(item.ref))
      if (!m) continue
      const extracted = m.slice(1).map(Number).filter(Number.isFinite)
      for (const id of item.ids) {
        const suffix = String(id).split('.').at(-1)
        if (suffix === INSTANT_SHIELD_BLOCK_STAT && category && !isShield) continue
        if (suffix === INSTANT_STAFF_BLOCK_STAT && category && !isStaff) continue
        if (!refHits.has(id)) {
          refHits.set(id, {
            id,
            label: item.entry.label || item.ref,
            matcher: item.ref,
            values: extracted,
            valueMultiplier: 1,
            refs: [...(item.entry.refs || [])],
            ref: item.entry.refs?.length === 1 ? item.entry.refs[0] : null,
            merge: item.entry.merge || null
          })
        }
      }
    }
    if (refHits.size === 1) {
      const only = [...refHits.values()][0]
      return buildInstantModelStat(only, text, type)
    }
  }

  // 3) English phrasing alignment: "when you Use a Skill" -> "on Using a Skill"
  if (/when you Use a Skill/i.test(text)) {
    const hit = tryResolveDirect(text.replace(/when you Use a Skill/i, 'on Using a Skill'))
    if (hit) return hit
  }

  // 4) 100%-chance English form -> "#% chance to ..." with min: 100 so probability-tiered stats
  // (e.g. Unnerve / Intimidate / Alchemist's Genius) never mix 10% low-tier listings into 100% targets.
  if (!/^\d+(?:\.\d+)?%\s+chance\b/i.test(text) && /^(?:Trigger|Gain|Unnerve|Intimidate|Cast)\b/i.test(text)) {
    const lowerLead = text.charAt(0).toLowerCase() + text.slice(1)
    for (const candidate of [
      `100% chance to ${text}`,
      `100% chance to ${lowerLead}`,
      `100% chance to ${text.replace(/when you Use a Skill/i, 'on Using a Skill')}`
    ]) {
      const hit = tryResolveDirect(candidate)
      if (hit) return hit
    }
  }

  // 5) Negated polarity variants (e.g. Eldritch "Withered you Inflict expires #% slower", CN "你受到的中毒/流血持续时间缩短 #%")
  if (/expires\s+\d+(?:\.\d+)?%\s+slower$/i.test(text)) {
    const hit = tryResolveDirect(text.replace(/slower$/i, 'faster'), { negate: true })
    if (hit) return hit
  }
  const cnNegDuration = text.match(/^(你受到的(?:中毒|流血)持续时间)缩短\s*(\d+(?:\.\d+)?)%$/)
  if (cnNegDuration) {
    const hit = tryResolveDirect(`${cnNegDuration[1]}延长 ${cnNegDuration[2]}%`, { negate: true })
    if (hit) return hit
  }

  return null
}

function collectAccountedStatLines(model) {
  const seen = new Set()
  const addText = (val) => {
    for (const part of String(val || '').split(/\r?\n/)) {
      const clean = compactStatText(part.replace(/\s*\((?:crafted|implicit|fractured|enchant)\)\s*$/i, ''))
      if (clean) seen.add(clean.toLowerCase())
    }
  }
  for (const stat of model?.stats || []) {
    addText(stat?.text)
    for (const src of stat?.sources || []) addText(src?.text)
  }
  for (const unk of model?.unknownStats || []) {
    addText(unk?.text)
  }
  addText(model?.identity?.name)
  addText(model?.identity?.type)
  addText(model?.item?.name)
  addText(model?.item?.baseName)
  return seen
}

function applyInstantMarketFallbackStats(model, catalog, resolveStatFn, { rawItemText = '', fallbackType = 'explicit' } = {}) {
  if (!model || !catalog) return
  model.stats = Array.isArray(model.stats) ? model.stats : []
  model.unknownStats = Array.isArray(model.unknownStats) ? model.unknownStats : []
  const catalogIndex = getInstantFallbackCatalogIndex(catalog)
  const context = {
    category: model.identity?.category || model.item?.category || ''
  }

  const remainingUnknown = []
  const unknowns = model.unknownStats
  let idx = 0
  while (idx < unknowns.length) {
    const cur = unknowns[idx]
    if (!cur || !cur.text) {
      idx += 1
      continue
    }
    const statType = cur.type || fallbackType

    // A) Try canonical disambiguation when candidates >= 2
    if (Array.isArray(cur.candidates) && cur.candidates.length >= 2) {
      const picked = pickCanonicalInstantCandidate(cur.candidates, cur.text, catalogIndex)
      if (picked) {
        mergeStatIntoList(model.stats, buildInstantModelStat(picked, cur.text, statType))
        idx += 1
        continue
      }
    }

    // B) Try multi-line span across consecutive unknownStats of the same type (e.g. 2-line crafted trigger mod)
    let spanMatched = false
    const maxStop = Math.min(unknowns.length, idx + 4)
    for (let stop = maxStop; stop > idx + 1; stop -= 1) {
      const slice = unknowns.slice(idx, stop)
      if (slice.some((u) => !u?.text || (u.type || fallbackType) !== statType)) continue
      const joined = slice.map((u) => u.text).join('\n')
      const resolved = resolveInstantFallbackForText(catalog, resolveStatFn, joined, statType, context)
      if (resolved) {
        mergeStatIntoList(model.stats, resolved)
        idx = stop
        spanMatched = true
        break
      }
    }
    if (spanMatched) continue

    // C) Try single-line fallback
    const single = resolveInstantFallbackForText(catalog, resolveStatFn, cur.text, statType, context)
    if (single) {
      mergeStatIntoList(model.stats, single)
      idx += 1
      continue
    }

    remainingUnknown.push(cur)
    idx += 1
  }
  model.unknownStats = remainingUnknown

  // D) Scan all modifier sections of rawItemText line-by-line to recover short explicit lines
  // silently skipped by parseItemInfo (e.g. CN "终结") even in multi-affix items or items with
  // trailing influence/corrupted footer sections.
  if (rawItemText) {
    const accounted = collectAccountedStatLines(model)
    const sections = String(rawItemText).split(/\r?\n-{3,}\r?\n/)
    // Skip section 0 (Item Class / Rarity / Name / BaseType)
    for (let sIdx = 1; sIdx < sections.length; sIdx += 1) {
      const rawLines = sections[sIdx].split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      if (!rawLines.length) continue
      // Skip property/requirement/socket/implicit/enchant/footer-only sections
      if (rawLines.some((l) => INSTANT_HEADER_SECTION_RE.test(l))) continue
      if (rawLines.every((l) => INSTANT_FOOTER_OR_STATE_LINE_RE.test(l))) continue
      if (rawLines.some((l) => /\((?:implicit|enchant)\)\s*$/i.test(l) || /^\{\s*(?:基底|Implicit)/i.test(l))) continue

      for (const line of rawLines) {
        if (INSTANT_FOOTER_OR_STATE_LINE_RE.test(line)) continue
        if (/^\{.*\}$/.test(line) || /[:：]/.test(line)) continue
        if (/\((?:implicit|enchant)\)\s*$/i.test(line)) continue
        const isCraftedLine = /\(crafted\)\s*$/i.test(line)
        const isFracturedLine = /\(fractured\)\s*$/i.test(line)
        const cleanLine = compactStatText(line.replace(/\s*\((?:crafted|fractured)\)\s*$/i, ''))
        if (!cleanLine) continue
        if (accounted.has(cleanLine.toLowerCase())) continue
        const lineType = isCraftedLine ? 'crafted' : (isFracturedLine ? 'fractured' : fallbackType)
        const recovered = resolveInstantFallbackForText(catalog, resolveStatFn, cleanLine, lineType, context)
        if (recovered) {
          mergeStatIntoList(model.stats, recovered)
          accounted.add(cleanLine.toLowerCase())
        }
      }
    }
  }
}

export class PriceCheckService {
  constructor({
    auth,
    client,
    catalog,
    catalogStatus,
    overlay = null,
    shell = null,
    openTradeWindow = null,
    captureClipboard = null,
    warmClipboardCapture = null,
    disposeClipboardCapture = null,
    dcRateProvider = null,
    cachedDcRateReader = null,
    localPriceCatalogReader = null,
    warmLocalPriceCache = null,
    catalogRefresher = null,
    localizationProvider = () => [],
    localizationRevisionProvider = () => '',
    localizationStatusProvider = null,
    ensurePriceCheckLocalization = null,
    mercenaryReferenceCatalog = null,
    appVersion = '',
    errorLog = null,
    selectionHabits = null,
    sampledDcRateFile = '',
    analysisRules = null,
    observationReporter = null,
    affixPatchService = null,
    errorDiagnostics = null,
    now = () => Date.now(),
    distributionWait = waitForDistributionBatch,
    slowQueryThresholdMs = SLOW_QUERY_THRESHOLD_MS,
    onTelemetryError = null,
    onPriceCheckFailure = null,
    detectServerMismatch = null,
    isHeavyWarmUpDeferred = null,
    localizationWarmUpDelayMs = 1500,
    localizationWarmUpRetryMs = 500
  }) {
    this.auth = auth
    this.client = client
    this.analysisRules = analysisRules
    this.observationReporter = observationReporter
    this.affixPatchService = affixPatchService
    this.errorDiagnostics = errorDiagnostics
    this.onTelemetryError = typeof onTelemetryError === 'function' ? onTelemetryError : null
    this.onPriceCheckFailure = typeof onPriceCheckFailure === 'function' ? onPriceCheckFailure : null
    this.detectServerMismatch = typeof detectServerMismatch === 'function' ? detectServerMismatch : null
    this.baseCatalog = catalog
    this.catalog = this.buildEffectiveCatalog(catalog)
    this.catalogStatus = catalogStatus
    this.overlay = overlay
    this.shell = shell
    this.openTradeWindow = typeof openTradeWindow === 'function' ? openTradeWindow : null
    this.captureClipboard = captureClipboard
    this.warmClipboardCapture = warmClipboardCapture
    this.disposeClipboardCapture = disposeClipboardCapture
    this.dcRateProvider = dcRateProvider
    this.cachedDcRateReader = typeof cachedDcRateReader === 'function' ? cachedDcRateReader : null
    this.localPriceCatalogReader = typeof localPriceCatalogReader === 'function' ? localPriceCatalogReader : null
    this.warmLocalPriceCache = typeof warmLocalPriceCache === 'function' ? warmLocalPriceCache : null
    this.bossProfitService = null
    this.catalogRefresher = catalogRefresher
    this.localizationProvider = localizationProvider
    this.localizationRevisionProvider = localizationRevisionProvider
    this.localizationStatusProvider = localizationStatusProvider
    this.ensurePriceCheckLocalization = typeof ensurePriceCheckLocalization === 'function' ? ensurePriceCheckLocalization : null
    this.mercenaryReferenceCatalog = mercenaryReferenceCatalog
    this.appVersion = String(appVersion || '')
    this.errorLog = errorLog || createPriceCheckErrorLog()
    this.selectionHabits = selectionHabits || new PriceCheckSelectionHabitStore({ now })
    this.sampledDcRateFile = String(sampledDcRateFile || '').trim()
    this.habitsListeners = new Set()
    this.dcRateListeners = new Set()
    this.hotkeyResultListeners = new Set()
    this.localizationRevision = String(localizationRevisionProvider() || '')
    this.localizationResolver = null
    this.localizationResolverPromise = null
    this.localizationResolverEpoch = 0
    this.listingLocalizer = null
    this.lastParseUsedLocalization = false
    this.localizedCurrencyCache = new Map()
    this.now = now
    this.distributionWait = distributionWait
    this.slowQueryThresholdMs = Number.isFinite(Number(slowQueryThresholdMs)) && Number(slowQueryThresholdMs) > 0
      ? Number(slowQueryThresholdMs)
      : SLOW_QUERY_THRESHOLD_MS
    this.loadingSlowTimer = null
    this.catalogRefreshPending = null
    this.controller = null
    this.requestSequence = 0
    this.captureSequence = 0
    this.captureSessionSequence = 0
    this.activeCaptureSessionId = null
    this.hotkeyCaptureSequence = 0
    this.pendingHotkeyAt = null
    this.pendingHotkeyCapture = null
    this.activeHotkeyCapture = null
    this.lastHotkeyCaptureAt = 0
    this.suppressedHotkeyCaptures = 0
    this.lastSuppressedHotkeyAt = 0
    this.warmUpScheduled = false
    this.dictWarmUpTimer = null
    this.dictWarmUpDeferrals = 0
    this.isHeavyWarmUpDeferred = typeof isHeavyWarmUpDeferred === 'function' ? isHeavyWarmUpDeferred : null
    this.localizationWarmUpDelayMs = Math.max(0, Number(localizationWarmUpDelayMs) || 0)
    this.localizationWarmUpRetryMs = Math.max(20, Number(localizationWarmUpRetryMs) || 500)
    this.rerunTrustedModels = new WeakMap()
    this.latest = null
    this.lastItemText = ''
    this.settingsRevision = 0
    this.dcRate = null
    this.dcRateAttemptedAt = 0
    this.dcRatePending = null
    this.dcRateInFlight = new Map()
    this.dcRateFetchState = new Map()
    this.dcRateTradeSampleFailedAt = new Map()
    this.autoDcRatesByLeague = new Map()
    this.sampledDcRates = new Map()
    this.loadSampledDcRates()
    this.dcSamplePending = new Map()
    this.lastRecordedErrorId = ''
    this.reportedErrorFeedbackIds = new Map()
    this.errorFeedbackCounter = createRuntimeErrorFeedbackCounter()
    this.lastForegroundFailure = null
    this.consecutiveClipboardCaptureEmptyCount = 0
    this.distributionPending = null
    this.runtime = { enabled: false, league: '', shortcut: '', queryImmediately: true, options: this.sanitizeOptions() }
    this.onAnalysisRulesUpdated = () => this.applyAnalysisRulesUpdate()
    if (this.analysisRules && typeof this.analysisRules.on === 'function') {
      this.analysisRules.on('updated', this.onAnalysisRulesUpdated)
    }
    this.overlay?.setOnClose?.(() => this.cancelActiveRequest())
    this.auth.registerCacheClearer?.(() => this.clear())
    this.lastAuthAuthenticated = Boolean(this.auth?.getStatus?.()?.authenticated)
    this.unsubscribeAuth = typeof this.auth?.subscribe === 'function'
      ? this.auth.subscribe((status) => {
          const nextAuthenticated = Boolean(status?.authenticated)
          const wasAuthenticated = this.lastAuthAuthenticated
          this.lastAuthAuthenticated = nextAuthenticated
          if (!wasAuthenticated && nextAuthenticated && this.runtime.league) {
            this.maybeTriggerBackgroundDcRefresh(this.runtime.league)
          }
        })
      : null
  }

  setLocalPriceProvider({ catalogReader = null, warmCache = null } = {}) {
    if (typeof catalogReader === 'function') this.localPriceCatalogReader = catalogReader
    if (typeof warmCache === 'function') this.warmLocalPriceCache = warmCache
  }

  setBossProfitService(service = null) {
    this.bossProfitService = service || null
  }

  resolveItemSource(model, { league = '' } = {}) {
    if (!model) return null
    try {
      const serverId = this.server?.id || 'cn'
      const wikiIndex = loadWikiItemSourceIndex(serverId)
      const baseSource = resolveItemSourceForModel(model, { wikiIndex })
      if (!baseSource) return null
      if (baseSource.bossProfitMatches?.length > 0 && typeof this.bossProfitService?.getCachedSnapshotSync === 'function') {
        const variantIds = baseSource.bossProfitMatches.map((m) => m.variantId)
        const targetLeague = String(league || this.latest?.league || this.runtime.league || '').trim()
        const bossProfitContext = this.bossProfitService.getCachedSnapshotSync({
          league: targetLeague,
          variantIds
        })
        return {
          ...baseSource,
          bossProfitContext
        }
      }
      return baseSource
    } catch {
      return null
    }
  }

  resolveLocalPrice(model, { rawItemText = '', league = '', dcRate = null } = {}) {
    if (!model || typeof this.localPriceCatalogReader !== 'function') return null
    const targetLeague = String(league || this.runtime.league || '').trim()
    try {
      const catalog = this.localPriceCatalogReader(targetLeague)
      if (!catalog || typeof catalog !== 'object') return null
      return resolveLocalPriceQuote({
        model,
        rawItemText,
        catalog,
        serverMode: this.serverMode(),
        dcRate: dcRate || this.currentDcRate(targetLeague),
        now: this.now()
      })
    } catch {
      return null
    }
  }

  async ensureLocalPriceCacheLoaded(league = '') {
    if (typeof this.warmLocalPriceCache !== 'function') return null
    const targetLeague = String(league || this.runtime.league || '').trim()
    try {
      return await this.warmLocalPriceCache(targetLeague)
    } catch {
      return null
    }
  }

  /**
   * 0ms 同步通过物品剪贴板文本查本地价格库（绝不发起网络请求、不改动查价浮窗状态）。
   */
  resolveLocalQuoteForText({ text = '', item = null, league = '', dcRate = null } = {}) {
    const rawItemText = typeof text === 'string' ? recoverGbkSignedCharMojibake(text) : ''
    const targetLeague = String(league || this.runtime.league || '').trim()
    let model = null
    if (rawItemText) {
      try {
        this.syncLocalizationRevision({ resetActiveSession: false })
        model = this.parse(rawItemText, this.runtime.options || {}, { extraTexts: targetLeague ? [targetLeague] : [] })
      } catch {
        model = null
      }
    }
    if (!model && item && typeof item === 'object') {
      model = {
        item: {
          rarity: String(item.rarity || ''),
          category: String(item.categoryRaw || item.category || ''),
          name: String(item.name || item.displayName || ''),
          baseType: String(item.baseType || item.baseName || item.name || ''),
          stackSize: Math.max(1, Number(item.stackSize) || 1),
          corrupted: Boolean(item.isCorrupted || item.corrupted),
          unidentified: Boolean(item.isUnidentified || item.unidentified)
        },
        identity: {
          name: String(item.name || item.displayName || ''),
          type: String(item.baseType || item.baseName || item.name || ''),
          displayName: String(item.displayName || item.name || '')
        },
        facts: {
          corrupted: Boolean(item.isCorrupted || item.corrupted),
          identified: !(item.isUnidentified || item.unidentified)
        }
      }
    }
    if (!model) return null
    return this.resolveLocalPrice(model, { rawItemText, league: targetLeague, dcRate })
  }

  /**
   * 无界面单件查本服官网市集实价：复用完整查价解析与查询链路，绝不触碰查价浮窗或 this.latest。
   */
  async quoteSingleItemHeadless({ text = '', league = '', options = {}, dcRate = null } = {}) {
    const rawItemText = typeof text === 'string' ? recoverGbkSignedCharMojibake(text) : ''
    if (!rawItemText.trim()) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少物品文本，无法查价')
    }
    const targetLeague = String(league || this.runtime.league || '').trim()
    if (!targetLeague) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先选择${this.client.server?.label || '当前服'}赛季`)
    }
    if (!this.auth.getStatus().authenticated) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先登录${this.client.server?.label || '当前服'}账号后再单件查价`)
    }
    this.syncLocalizationRevision({ resetActiveSession: false })
    if (
      this.client.server?.id === 'international'
      && typeof this.ensurePriceCheckLocalization === 'function'
      && needsPriceCheckLocalizationDictionary(rawItemText)
      && !this.localizationRevision
      && !(this.localizationProvider?.()?.length)
    ) {
      await this.ensurePriceCheckLocalization()
      this.syncLocalizationRevision({ resetActiveSession: false })
    }
    const effectiveOptions = this.sanitizeOptions({ ...(this.runtime.options || {}), ...(options || {}) })
    const currentModel = this.parse(rawItemText, effectiveOptions, { extraTexts: [targetLeague] })
    const query = this.callRule('buildOfficialTradeQuery', currentModel, effectiveOptions)
    let effectiveQuery = query
    let search
    try {
      search = await this.client.search(targetLeague, effectiveQuery)
    } catch (error) {
      if (isUnknownBaseTypeError(error) && this.client.server?.id !== 'international' && effectiveQuery.query?.name && effectiveQuery.query?.type) {
        effectiveQuery = withoutBaseType(effectiveQuery)
        search = await this.client.search(targetLeague, effectiveQuery)
      } else {
        throw error
      }
    }
    const allIds = resultIds(search).slice(0, 20)
    const ids = allIds.slice(0, 10)
    const fetched = ids.length ? await this.client.fetch(search.id, ids, { league: targetLeague }) : { result: [] }
    const rawEntries = (fetched?.result || []).filter(Boolean)
    const result = this.createResult(search.id, Number(search.total) || allIds.length, rawEntries, targetLeague, currentModel)

    const resolveEffectiveDcRateValue = () => {
      const cached = Number(this.currentDcRate(targetLeague)?.value)
      if (Number.isFinite(cached) && cached > 0) return cached
      const fallback = Number(dcRate?.value ?? dcRate)
      if (Number.isFinite(fallback) && fallback > 0) return fallback
      return 0
    }

    let dcRateValue = resolveEffectiveDcRateValue()
    if (!(dcRateValue > 0) && typeof this.refreshDcRate === 'function' && !this.isIsolatedDcLeague?.(targetLeague)) {
      await this.refreshDcRate(targetLeague, { allowTradeSampleFallback: false }).catch(() => null)
      dcRateValue = resolveEffectiveDcRateValue()
    }

    const accountName = this.auth.getStatus().accountName
    const seenSellers = new Set()
    const chaosSamples = []
    let skippedDivineBecauseNoRate = 0
    for (const listing of result.listings || []) {
      if (!listing?.amount || !listing?.currency || listing.accountName === accountName) continue
      const sellerKey = listing.accountName || listing.characterName || listing.id
      if (seenSellers.has(sellerKey)) continue
      seenSellers.add(sellerKey)
      const currencyKey = String(listing.currency || '').trim().toLowerCase()
      if ((currencyKey === 'divine' || currencyKey === 'div') && !(dcRateValue > 0)) {
        skippedDivineBecauseNoRate += 1
        continue
      }
      const chaosVal = convertQuoteCurrencyToChaos(listing.amount, listing.currency, dcRateValue)
      if (Number.isFinite(chaosVal) && chaosVal > 0) {
        chaosSamples.push(chaosVal)
      }
    }

    // 严格防污染守卫：挂单中存在神圣石标价且仍无有效 D:C 汇率时，
    // 绝不丢弃神圣石挂单后拿残余低价混沌石挂单算中位数回填。
    const missingDcRate = skippedDivineBecauseNoRate > 0 && !(dcRateValue > 0)
    let unitChaos = null
    if (!missingDcRate && chaosSamples.length > 0) {
      chaosSamples.sort((a, b) => a - b)
      const trimmed = chaosSamples.length >= 4 ? chaosSamples.slice(1) : chaosSamples
      const mid = Math.floor(trimmed.length / 2)
      const median = trimmed.length % 2 ? trimmed[mid] : (trimmed[mid - 1] + trimmed[mid]) / 2
      unitChaos = Number(median.toFixed(2))
    }

    return {
      league: targetLeague,
      queryId: result.queryId,
      totalListings: Number(result.total) || 0,
      sampleCount: missingDcRate ? 0 : chaosSamples.length,
      unitChaos,
      dcRate: dcRateValue > 0 ? dcRateValue : null,
      skippedDivineBecauseNoRate,
      missingDcRate,
      listings: (result.listings || []).slice(0, 5).map(item => ({
        amount: item.amount,
        currency: item.currency,
        currencyLabel: item.currencyLabel
      })),
      source: 'live_trade',
      sourceLabel: '官方实价'
    }
  }

  sanitizeOptions(value = {}) {
    const base = this.callRule('sanitizePriceCheckOptions', value)
    const raw = value && typeof value === 'object' ? value : {}
    const sanitized = {
      ...base,
      autoLoadDistribution: raw.autoLoadDistribution !== false
    }
    delete sanitized.manualDcRate
    delete sanitized.manualDcRateOverride
    return sanitized
  }

  onDcRateChanged(listener) {
    if (typeof listener !== 'function') return () => {}
    this.dcRateListeners.add(listener)
    return () => this.dcRateListeners.delete(listener)
  }

  notifyDcRateChanged(snapshot) {
    for (const listener of this.dcRateListeners) {
      try { listener(snapshot) } catch { /* 广播回调异常不影响主流程 */ }
    }
  }

  onHotkeyResult(listener) {
    if (typeof listener !== 'function') return () => {}
    this.hotkeyResultListeners.add(listener)
    return () => this.hotkeyResultListeners.delete(listener)
  }

  emitHotkeyResult(payload) {
    for (const listener of this.hotkeyResultListeners) {
      try { listener(payload) } catch { /* 广播回调异常不影响主流程 */ }
    }
  }

  loadSampledDcRates() {
    if (!this.sampledDcRateFile) return
    try {
      if (!fs.existsSync(this.sampledDcRateFile)) return
      const parsed = JSON.parse(fs.readFileSync(this.sampledDcRateFile, 'utf8'))
      const entries = parsed?.leagues && typeof parsed.leagues === 'object' ? parsed.leagues : {}
      for (const [league, record] of Object.entries(entries)) {
        const key = String(league || '').trim()
        const value = Number(record?.value)
        if (!key || !Number.isFinite(value) || value <= 0) continue
        this.sampledDcRates.set(key, {
          value,
          source: 'trade-sample',
          league: key,
          permanentLeague: isPermanentLeagueName(key),
          isolatedLeague: this.serverMode() === 'cn' && isChallengeCurrencyIsolatedLeague(key),
          updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
          sampleCount: Number.isFinite(Number(record.sampleCount)) ? Number(record.sampleCount) : undefined,
          rawSampleCount: Number.isFinite(Number(record.rawSampleCount)) ? Number(record.rawSampleCount) : undefined,
          trimmedCount: Number.isFinite(Number(record.trimmedCount)) ? Number(record.trimmedCount) : undefined,
          usedOfflineFallback: Boolean(record.usedOfflineFallback),
          stale: false
        })
      }
      const autoEntries = parsed?.autoLeagues && typeof parsed.autoLeagues === 'object' ? parsed.autoLeagues : {}
      for (const [league, record] of Object.entries(autoEntries)) {
        const key = String(league || '').trim()
        const value = Number(record?.value)
        const source = String(record?.source || '').trim()
        if (!key || !Number.isFinite(value) || value <= 0 || !source || source === 'manual') continue
        this.autoDcRatesByLeague.set(key, {
          value,
          source,
          league: key,
          permanentLeague: isPermanentLeagueName(key),
          isolatedLeague: this.serverMode() === 'cn' && isChallengeCurrencyIsolatedLeague(key),
          updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
          stale: true
        })
      }
    } catch { /* 持久化文件损坏时降级为空缓存 */ }
  }

  persistSampledDcRates() {
    if (!this.sampledDcRateFile) return
    try {
      fs.mkdirSync(path.dirname(this.sampledDcRateFile), { recursive: true })
      const leagues = {}
      for (const [league, record] of this.sampledDcRates.entries()) {
        if (league && Number(record?.value) > 0) leagues[league] = record
      }
      const autoLeagues = {}
      for (const [league, record] of this.autoDcRatesByLeague.entries()) {
        if (league && Number(record?.value) > 0 && record?.source && record.source !== 'manual') {
          autoLeagues[league] = {
            value: record.value,
            source: record.source,
            league,
            updatedAt: record.updatedAt || null
          }
        }
      }
      const payload = JSON.stringify({
        version: 2,
        server: this.serverMode(),
        updatedAt: new Date(this.now()).toISOString(),
        leagues,
        autoLeagues
      }, null, 2)
      const tmpPath = `${this.sampledDcRateFile}.tmp`
      fs.writeFileSync(tmpPath, `${payload}\n`, 'utf8')
      fs.renameSync(tmpPath, this.sampledDcRateFile)
    } catch { /* 落盘失败不阻断自动汇率主流程 */ }
  }

  clearSampledDcRates() {
    this.sampledDcRates.clear()
    this.persistSampledDcRates()
  }

  serverMode() {
    return this.client?.server?.id === 'international' ? 'international' : 'cn'
  }

  callRule(methodName, ...args) {
    if (this.analysisRules && typeof this.analysisRules.call === 'function') {
      return this.analysisRules.call(methodName, ...args)
    }
    const fallback = BUILTIN_ANALYSIS_RULES[methodName]
    if (typeof fallback !== 'function') {
      throw new Error(`未知分析规则方法: ${methodName}`)
    }
    return fallback(...args)
  }

  buildEffectiveCatalog(baseCatalog) {
    if (!baseCatalog || !this.analysisRules) return baseCatalog
    const patch = this.analysisRules.getCatalogPatch?.(this.serverMode())
    if (!patch) return baseCatalog
    return this.callRule('applyCatalogPatch', baseCatalog, patch)
  }

  applyAnalysisRulesUpdate() {
    this.localizationResolverEpoch += 1
    this.localizationResolver = null
    this.localizationResolverPromise = null
    this.listingLocalizer = null
    this.mercenaryResolver = null
    this.localizedCurrencyCache.clear()
    if (this.baseCatalog) {
      this.catalog = this.buildEffectiveCatalog(this.baseCatalog)
      try {
        if (this.catalog) this.callRule('warmTradeCatalogIndexes', this.catalog)
      } catch { /* 目录未就绪时不阻断预热 */ }
    }
    if (this.overlay?.getState?.()) {
      this.updateOverlay({ rules: this.analysisRules?.getVersionSummary?.() || null })
    }
  }

  resetHotkeyCaptureState() {
    this.pendingHotkeyAt = null
    this.pendingHotkeyCapture = null
    this.activeHotkeyCapture = null
    this.lastHotkeyCaptureAt = 0
    this.suppressedHotkeyCaptures = 0
    this.lastSuppressedHotkeyAt = 0
  }

  hasActiveOverlaySession() {
    if (!this.overlay) return false
    if (typeof this.overlay.isActiveSession === 'function') {
      return Boolean(this.overlay.isActiveSession())
    }
    const state = this.overlay.getState?.()
    return Boolean(state && state.status && state.status !== 'idle')
  }

  clearLoadingSlowTimer(targetTimer = null) {
    if (targetTimer) {
      clearTimeout(targetTimer)
      if (this.loadingSlowTimer === targetTimer) this.loadingSlowTimer = null
      return
    }
    if (this.loadingSlowTimer) {
      clearTimeout(this.loadingSlowTimer)
      this.loadingSlowTimer = null
    }
  }

  clearDictWarmUpTimer() {
    if (this.dictWarmUpTimer) {
      clearTimeout(this.dictWarmUpTimer)
      this.dictWarmUpTimer = null
    }
    this.dictWarmUpDeferrals = 0
  }

  clear() {
    this.requestSequence += 1
    this.captureSequence += 1
    this.resetHotkeyCaptureState()
    this.clearLoadingSlowTimer()
    this.clearDictWarmUpTimer()
    this.controller?.abort()
    this.controller = null
    this.client.clearCache()
    this.latest = null
    this.lastItemText = ''
    this.consecutiveClipboardCaptureEmptyCount = 0
    if (this.hasActiveOverlaySession()) {
      if (typeof this.overlay?.close === 'function') {
        this.overlay.close(PRICE_CHECK_OVERLAY_CLOSE_REASONS.SYSTEM)
      } else {
        this.updateOverlay({ status: 'idle', model: null, query: null, result: null })
      }
    }
  }

  assertEnabled() {
    if (!this.runtime.enabled) {
      throw new ChaosRecipeError('PRICE_CHECK_DISABLED', '查价器尚未启用')
    }
  }

  recordErrorFeedbackTrigger(error) {
    if (!error || error?.name === 'AbortError') return 0
    const code = String(error?.code || error?.error?.code || '').trim().toUpperCase()
    if (!code || code === 'CANCELED') return 0
    if (error && typeof error === 'object' && error.priceCheckFeedbackCounted) {
      const existing = Number(error.priceCheckFeedbackCount)
      return Number.isFinite(existing) && existing > 0
        ? Math.floor(existing)
        : this.errorFeedbackCounter.getCount('priceCheck', code)
    }
    const count = this.errorFeedbackCounter.recordTrigger('priceCheck', code)
    try {
      if (error && typeof error === 'object') {
        error.priceCheckFeedbackCounted = true
        error.priceCheckFeedbackCount = count
        if (error.details && typeof error.details === 'object') {
          error.details = { ...error.details, feedbackOccurrenceCount: count }
        } else {
          error.details = { feedbackOccurrenceCount: count }
        }
      }
    } catch { /* 冻结的错误对象不影响独立触发计数 */ }
    return count
  }

  recordFailure(stage, error, context = {}) {
    if (!error || error?.name === 'AbortError') return null
    this.recordErrorFeedbackTrigger(error)
    const entry = this.errorLog?.record?.({
      stage,
      error,
      league: context.league ?? this.runtime.league,
      options: context.options ?? this.runtime.options,
      itemText: context.itemText ?? (context.model ? this.lastItemText : ''),
      item: context.item ?? context.model?.item ?? null,
      model: context.model ?? null,
      query: context.query ?? null,
      source: context.source,
      catalog: this.catalogStatus,
      rules: context.rules ?? this.analysisRules?.getVersionSummary?.() ?? null
    })
    if (String(error?.code || '').trim().toUpperCase() === CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND) {
      this.lastForegroundFailure = {
        ...sanitizeForegroundDiagnostic(error?.details),
        timestamp: entry?.timestamp || new Date(this.now()).toISOString()
      }
    }
    if (entry?.id) this.lastRecordedErrorId = entry.id
    const classified = classifyPriceCheckFailure(error, {
      stage,
      itemText: context.itemText ?? (context.model ? this.lastItemText : '')
    })
    this.lastFailureClassification = classified
    try {
      if (error && typeof error === 'object') {
        error.priceCheckErrorLogged = true
        error.priceCheckFailureReason = classified.reason
        error.priceCheckFailureStage = classified.stage
        if (entry?.id) error.priceCheckErrorEntryId = entry.id
      }
    } catch { /* 冻结的错误对象不影响记录 */ }
    this.reportFailureTelemetry(stage, error, classified)
    return entry
  }

  reportFailureTelemetry(stage, error, classified = null) {
    if ((!this.onTelemetryError && !this.onPriceCheckFailure && !this.errorDiagnostics) || !error || error?.name === 'AbortError') return
    if (stage === 'stat-match' || stage === 'localization-partial') return
    const code = String(error?.code || '')
    if (code === 'PRICE_CHECK_DISABLED' || code === 'CANCELED') return
    if (HIDEOUT_EXPECTED_ERROR_CODES.has(code)) return
    // 已由窗口激活或提权代理记入 GAME_NOT_DETECTED / ELEVATION_BLOCKED，避免重复计入查价失败
    if (code === 'game-not-found' || code === 'elevation-blocked' || code === 'ELEVATION_BLOCKED_BY_AV') return
    try {
      if (code === 'LOCALIZATION_UNAVAILABLE') {
        this.onTelemetryError?.('LOCALIZATION_UNAVAILABLE')
      } else if (code === 'LOCALIZATION_UNRESOLVED' || code === 'LOCALIZATION_HEADER_UNRESOLVED') {
        this.onTelemetryError?.('LOCALIZATION_UNRESOLVED')
      } else if (code === CHAOS_ERROR_CODES.RATE_LIMITED) {
        if (!error?.details?.localCooldown) {
          this.onTelemetryError?.('RATE_LIMITED')
        }
      } else {
        this.onTelemetryError?.('PRICE_CHECK_FAILED')
        const resolved = classified || classifyPriceCheckFailure(error, { stage })
        if (this.onPriceCheckFailure) {
          this.onPriceCheckFailure({
            serverMode: this.client?.server?.id || 'cn',
            stage: resolved.stage,
            reason: resolved.reason
          })
        }
        if (typeof this.errorDiagnostics?.recordRuntimeError === 'function' && error?.telemetryReported !== true) {
          void this.errorDiagnostics.recordRuntimeError({
            moduleKey: 'price_check',
            errorCode: code || 'PRICE_CHECK_FAILED',
            error,
            stage: resolved.stage || stage
          })
          try {
            if (error && typeof error === 'object') {
              error.telemetryReported = true
            }
          } catch { /* 冻结的错误对象不影响主流程 */ }
        }
      }
    } catch { /* 匿名错误统计不影响查价主流程 */ }
  }

  getErrorLog() {
    return {
      ...this.errorLog.snapshot({
        appVersion: this.appVersion,
        server: this.client?.server?.label || '',
        rules: this.analysisRules?.getVersionSummary?.() || null
      }),
      errorFeedbackCounts: this.errorFeedbackCounter.snapshotForFeature('priceCheck')
    }
  }

  getErrorLogEntry(id = '') {
    const entry = this.errorLog?.get?.(id || this.lastRecordedErrorId || '') || null
    if (!entry) return null
    return {
      entry,
      appVersion: this.appVersion,
      server: this.client?.server?.label || '',
      rules: this.analysisRules?.getVersionSummary?.() || null
    }
  }

  getReportedFeedbackId(entryId = '') {
    const id = String(entryId || '')
    return id ? (this.reportedErrorFeedbackIds.get(id) || '') : ''
  }

  markErrorReported(entryId, feedbackId) {
    const id = String(entryId || '')
    const normalizedFeedbackId = String(feedbackId || '')
    if (!id || !normalizedFeedbackId) return
    this.reportedErrorFeedbackIds.set(id, normalizedFeedbackId)
    const currentOverlay = this.overlay?.getState?.()
    if (currentOverlay?.status === 'error' && currentOverlay.errorEntryId === id) {
      this.updateOverlay({ reportedFeedbackId: normalizedFeedbackId })
    }
  }

  deleteErrorLogEntry(id) {
    this.errorLog.remove(id)
    this.reportedErrorFeedbackIds.delete(String(id || ''))
    if (this.lastRecordedErrorId === String(id || '')) this.lastRecordedErrorId = ''
    return this.getErrorLog()
  }

  onHabitsChanged(listener) {
    if (typeof listener !== 'function') return () => {}
    this.habitsListeners.add(listener)
    return () => this.habitsListeners.delete(listener)
  }

  emitHabitsChanged(snapshot) {
    if (!snapshot) return snapshot
    for (const listener of this.habitsListeners) {
      try { listener(snapshot) } catch { /* 监听异常不阻断主流程 */ }
    }
    return snapshot
  }

  syncActiveModelHabits(target = null) {
    const profile = this.selectionHabits.getProfile()
    const initialSelection = this.latest?.options?.initialSelection || this.runtime.options?.initialSelection || 'auto'
    if (this.latest?.model) {
      this.callRule('syncModelHabitMetadata', this.latest.model, profile, { initialSelection, target })
      this.updateOverlay({ model: this.latest.model })
      return
    }
    const overlayState = this.overlay?.getState?.()
    if (overlayState?.model) {
      const updated = structuredClone(overlayState.model)
      this.callRule('syncModelHabitMetadata', updated, profile, { initialSelection, target })
      this.updateOverlay({ model: updated })
    }
  }

  getSelectionHabits() {
    return this.selectionHabits.getSnapshot()
  }

  setSelectionHabitLearningEnabled(enabled) {
    const snapshot = this.selectionHabits.setLearningEnabled(Boolean(enabled))
    this.syncActiveModelHabits()
    return this.emitHabitsChanged(snapshot)
  }

  setSelectionHabitPin(payload = {}) {
    const snapshot = this.selectionHabits.setPin(payload || {})
    this.syncActiveModelHabits(
      payload?.kind && payload?.key ? { kind: payload.kind, key: payload.key } : null
    )
    return this.emitHabitsChanged(snapshot)
  }

  removeSelectionHabit(payload = {}) {
    const snapshot = this.selectionHabits.removeEntry(payload || {})
    this.syncActiveModelHabits(
      payload?.kind && payload?.key ? { kind: payload.kind, key: payload.key } : null
    )
    return this.emitHabitsChanged(snapshot)
  }

  resetSelectionHabits(payload = {}) {
    const snapshot = this.selectionHabits.reset(payload || {})
    this.syncActiveModelHabits()
    return this.emitHabitsChanged(snapshot)
  }

  isOwnLocalizationApplied() {
    if (this.client?.server?.id !== 'international') return false
    try {
      const status = typeof this.localizationStatusProvider === 'function'
        ? this.localizationStatusProvider()
        : this.localizationStatusProvider
      return isOwnBuiltinLocalizationApplied(status)
    } catch {
      return false
    }
  }

  overlaySnapshot(snapshot = {}) {
    const { rawEntries: _ignoredRawEntries, ...rest } = snapshot || {}
    const rules = this.analysisRules?.getVersionSummary?.()
    const errorMeta = {}
    if (rest.status === 'error') {
      const errorEntryId = rest.errorEntryId !== undefined
        ? String(rest.errorEntryId || '')
        : String(this.lastRecordedErrorId || '')
      errorMeta.errorEntryId = errorEntryId
      errorMeta.reportedFeedbackId = rest.reportedFeedbackId || this.getReportedFeedbackId(errorEntryId) || ''
      const errorCode = String(rest.error?.code || '').trim().toUpperCase()
      const explicitFeedbackCount = Number(rest.errorFeedbackCount ?? rest.error?.details?.feedbackOccurrenceCount)
      const trackedFeedbackCount = errorCode ? this.errorFeedbackCounter.getCount('priceCheck', errorCode) : 0
      errorMeta.errorFeedbackCount = Number.isFinite(explicitFeedbackCount) && explicitFeedbackCount > 0
        ? Math.floor(explicitFeedbackCount)
        : (trackedFeedbackCount > 0 ? trackedFeedbackCount : 0)
      if (rest.error?.code === CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY) {
        const streak = Number(rest.consecutiveCaptureEmptyCount ?? rest.error?.details?.consecutiveCount ?? this.consecutiveClipboardCaptureEmptyCount)
        errorMeta.consecutiveCaptureEmptyCount = Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0
      } else {
        errorMeta.consecutiveCaptureEmptyCount = 0
      }
      const classified = rest.failureReason
        ? { reason: rest.failureReason, stage: rest.failureStage || 'unknown' }
        : (this.lastFailureClassification && rest.error?.priceCheckFailureReason
            ? { reason: rest.error.priceCheckFailureReason, stage: rest.error.priceCheckFailureStage || 'unknown' }
            : classifyPriceCheckFailure(rest.error, { stage: rest.failureStage }))
      errorMeta.failureReason = classified.reason
      errorMeta.failureStage = classified.stage
      errorMeta.hasLastItemText = Boolean(String(this.lastItemText || '').trim())
    } else if (rest.status !== undefined) {
      errorMeta.errorEntryId = ''
      errorMeta.reportedFeedbackId = ''
      errorMeta.errorFeedbackCount = 0
      errorMeta.consecutiveCaptureEmptyCount = 0
      errorMeta.failureReason = ''
      errorMeta.failureStage = ''
      errorMeta.hasLastItemText = false
    }
    const dustMeta = Object.prototype.hasOwnProperty.call(rest, 'model')
      ? { itemDust: rest.model ? computeUniqueDustForModel(rest.model) : null }
      : {}
    const sourceMeta = Object.prototype.hasOwnProperty.call(rest, 'model')
      ? {
          itemSource: rest.model
            ? this.resolveItemSource(rest.model, { league: rest.league || this.latest?.league || this.runtime.league })
            : null
        }
      : {}
    const progressMeta = rest.status !== undefined
      && rest.status !== 'loading'
      && !Object.prototype.hasOwnProperty.call(rest, 'loadingProgress')
      ? { loadingProgress: null }
      : {}
    return {
      ...rest,
      ...dustMeta,
      ...sourceMeta,
      ...errorMeta,
      ...progressMeta,
      ownLocalizationApplied: this.isOwnLocalizationApplied(),
      shortcut: this.runtime.shortcut,
      ...(rules ? { rules } : {})
    }
  }

  createOverlay(snapshot, options) {
    this.overlay?.create?.(this.overlaySnapshot(snapshot), options)
  }

  updateOverlay(snapshot) {
    this.overlay?.update?.(this.overlaySnapshot(snapshot))
  }

  _getLocalizationResolverSync(entriesOverride = null) {
    if (this.localizationResolver) return this.localizationResolver
    const entries = entriesOverride !== null ? entriesOverride : (this.localizationProvider?.() || [])
    const resolver = (this.analysisRules && typeof this.analysisRules.getLocalizationDictionary === 'function')
      ? this.analysisRules.getLocalizationDictionary(entries, { revision: this.localizationRevision })
      : this.callRule('createLocalizationDictionary', entries)
    this.localizationResolver = resolver
    return resolver
  }

  async ensureLocalizationResolverAsync(entriesOverride = null, { sliceItems = 800 } = {}) {
    if (this.client?.server?.id !== 'international') return null
    if (this.localizationResolver) return this.localizationResolver
    if (this.localizationResolverPromise) return this.localizationResolverPromise
    const epochAtStart = this.localizationResolverEpoch
    const revisionAtStart = this.localizationRevision
    const entries = entriesOverride !== null ? entriesOverride : (this.localizationProvider?.() || [])
    const task = (async () => {
      let resolver
      if (this.analysisRules && typeof this.analysisRules.ensureLocalizationDictionaryAsync === 'function') {
        resolver = await this.analysisRules.ensureLocalizationDictionaryAsync(entries, {
          revision: revisionAtStart,
          sliceItems
        })
      } else if (!this.analysisRules && Array.isArray(entries) && entries.length >= 200) {
        const builder = createLocalizationDictionaryBuilder(entries)
        let res = { done: false }
        while (!res.done) {
          res = builder.step(sliceItems)
          if (!res.done) await new Promise((resolve) => setImmediate(resolve))
        }
        resolver = res.dictionary
      } else {
        resolver = this.callRule('createLocalizationDictionary', entries)
      }
      if (epochAtStart === this.localizationResolverEpoch && revisionAtStart === this.localizationRevision) {
        this.localizationResolver = resolver
      }
      return this.localizationResolver || resolver
    })().finally(() => {
      if (this.localizationResolverPromise === task) {
        this.localizationResolverPromise = null
      }
    })
    this.localizationResolverPromise = task
    return task
  }

  scheduleLocalizationWarmUp(delayMs = this.localizationWarmUpDelayMs) {
    if (!this.runtime.enabled || this.client?.server?.id !== 'international') return
    if (this.localizationResolver && this.listingLocalizer) return
    if (this.dictWarmUpTimer) return
    const waitMs = Math.max(0, Number(delayMs) || 0)
    const timer = setTimeout(() => {
      if (this.dictWarmUpTimer === timer) this.dictWarmUpTimer = null
      if (!this.runtime.enabled || this.client?.server?.id !== 'international') return
      if (this.localizationResolver && this.listingLocalizer) return
      // 避免在界面检测等关键启动窗口期内同步构建 177k 词库阻塞主进程事件循环（最多避让 20 轮）。
      if (this.isHeavyWarmUpDeferred?.() && this.dictWarmUpDeferrals < 20) {
        this.dictWarmUpDeferrals += 1
        this.scheduleLocalizationWarmUp(this.localizationWarmUpRetryMs)
        return
      }
      this.dictWarmUpDeferrals = 0
      try {
        this.syncLocalizationRevision()
        const entries = this.localizationProvider?.() || []
        if (!entries.length) return
        if (!this.listingLocalizer) {
          this.listingLocalizer = createListingLocalizer(entries)
          if (!this.localizationResolver && !this.localizationResolverPromise) {
            // 将 listingLocalizer 与重型 createLocalizationDictionary 拆分到相邻事件循环，避免单次连续长阻塞。
            this.scheduleLocalizationWarmUp(50)
            return
          }
        }
        if (!this.localizationResolver && !this.localizationResolverPromise) {
          void this.ensureLocalizationResolverAsync(entries).catch(() => {
            /* 汉化索引预热失败不影响后续按需构建 */
          })
        }
      } catch { /* 汉化索引预热失败不影响后续按需构建 */ }
    }, waitMs)
    timer.unref?.()
    this.dictWarmUpTimer = timer
  }

  scheduleWarmUp() {
    if (!this.runtime.enabled || this.warmUpScheduled) return
    this.warmUpScheduled = true
    const timer = setImmediate(() => {
      this.warmUpScheduled = false
      if (!this.runtime.enabled) return
      try {
        this.warmClipboardCapture?.()
      } catch { /* 复制助手预热失败时在查价阶段自动回退 */ }
      try {
        this.callRule('warmTradeCatalogIndexes', this.catalog)
      } catch { /* 目录未就绪时不阻断预热 */ }
      if (this.warmLocalPriceCache) {
        void Promise.resolve(this.warmLocalPriceCache(this.runtime.league)).catch(() => {})
      }
      if (this.client?.server?.id === 'international' && (!this.localizationResolver || !this.listingLocalizer)) {
        this.scheduleLocalizationWarmUp(this.localizationWarmUpDelayMs)
      }
    })
    timer.unref?.()
  }

  canHandleHotkeyDirectly() {
    return Boolean(
      this.runtime.enabled
      && String(this.runtime.league || '').trim()
      && this.auth?.getStatus?.()?.authenticated
      && this.captureClipboard
    )
  }

  triggerHotkeyCapture({ onSuccess = null } = {}) {
    if (!this.canHandleHotkeyDirectly()) {
      return { handled: false }
    }
    const now = this.now()
    const hasInFlight = Boolean(
      this.activeHotkeyCapture
      && !this.activeHotkeyCapture.settled
      && now - this.activeHotkeyCapture.createdAt >= 0
      && now - this.activeHotkeyCapture.createdAt <= HOTKEY_CAPTURE_TTL_MS
    )
    const inDebounceWindow = this.lastHotkeyCaptureAt > 0
      && now - this.lastHotkeyCaptureAt >= 0
      && now - this.lastHotkeyCaptureAt < HOTKEY_CAPTURE_DEBOUNCE_MS
    if (hasInFlight || inDebounceWindow) {
      return { handled: true, promise: Promise.resolve({ canceled: true }) }
    }
    this.overlay?.captureHotkeyCursor?.()
    const id = ++this.hotkeyCaptureSequence
    const request = {
      league: this.runtime.league,
      queryImmediately: this.runtime.queryImmediately === true,
      options: structuredClone(this.runtime.options)
    }
    const capture = { id, promise: null, createdAt: now, settled: false }
    this.activeHotkeyCapture = capture
    this.pendingHotkeyCapture = null
    this.lastHotkeyCaptureAt = now
    this.suppressedHotkeyCaptures = 0
    this.lastSuppressedHotkeyAt = 0

    const run = this.captureAndCheck(request, {
      onCaptureSettled: () => {
        capture.settled = true
      }
    }).then(
      (data) => {
        capture.settled = true
        try { onSuccess?.(data) } catch { /* 埋点异常不影响查价结果 */ }
        this.emitHotkeyResult({ ok: true, data })
        return data
      },
      (error) => {
        capture.settled = true
        if (error?.name === 'AbortError' || error?.code === 'CANCELED') {
          this.emitHotkeyResult({ ok: false, canceled: true })
          return { canceled: true }
        }
        this.emitHotkeyResult({ ok: false, error: serializeChaosError(error) })
        return { failed: true }
      }
    )
    capture.promise = run
    return { handled: true, promise: run }
  }

  beginHotkeyCapture() {
    // 启动恢复期间可能还未同步开关，允许本次快捷键在同步完成后再捕获。
    this.pendingHotkeyAt = this.now()
    if (!this.runtime.enabled || !this.captureClipboard) return false
    if (!String(this.runtime.league || '').trim() || !this.auth.getStatus().authenticated) return false
    const now = this.now()
    const hasInFlight = Boolean(
      this.activeHotkeyCapture
      && !this.activeHotkeyCapture.settled
      && now - this.activeHotkeyCapture.createdAt >= 0
      && now - this.activeHotkeyCapture.createdAt <= HOTKEY_CAPTURE_TTL_MS
    )
    const inDebounceWindow = this.lastHotkeyCaptureAt > 0
      && now - this.lastHotkeyCaptureAt >= 0
      && now - this.lastHotkeyCaptureAt < HOTKEY_CAPTURE_DEBOUNCE_MS
    if (hasInFlight || inDebounceWindow) {
      this.suppressedHotkeyCaptures += 1
      this.lastSuppressedHotkeyAt = now
      return true
    }
    this.overlay?.captureHotkeyCursor?.()
    const id = ++this.hotkeyCaptureSequence
    let promise
    try {
      if (this.overlay?.needsFocusRestoreBeforeCapture?.()) {
        promise = Promise.resolve(this.overlay.ensureGameFocusBeforeCapture())
          .catch(() => false)
          .then((restored) => {
            if (!restored) {
              throw new ChaosRecipeError(
                CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND,
                '游戏窗口当前不在前台，请切回游戏后重试',
                {
                  exitCode: 23,
                  foregroundStage: 'focus_restore',
                  foregroundBranch: 'overlay_focus_restore_failed'
                }
              )
            }
            return this.captureClipboard()
          })
      } else {
        this.overlay?.prepareForRecapture?.()
        promise = Promise.resolve(this.captureClipboard())
      }
    } catch (error) {
      promise = Promise.reject(error)
    }
    const capture = { id, promise, createdAt: now, settled: false }
    promise.then(
      () => { capture.settled = true },
      () => { capture.settled = true }
    )
    this.activeHotkeyCapture = capture
    this.pendingHotkeyCapture = capture
    this.lastHotkeyCaptureAt = now
    this.suppressedHotkeyCaptures = 0
    this.lastSuppressedHotkeyAt = 0
    return true
  }

  consumePendingHotkeyCapture() {
    const pending = this.pendingHotkeyCapture
    this.pendingHotkeyCapture = null
    if (!pending) return null
    if (this.now() - pending.createdAt > HOTKEY_CAPTURE_TTL_MS) return null
    return pending
  }

  updateRuntime(runtime = {}) {
    const previousLeague = this.runtime.league
    const enabled = Boolean(runtime.enabled)
    const hasOptions = runtime.options && typeof runtime.options === 'object'
    const hasShortcut = Object.prototype.hasOwnProperty.call(runtime, 'shortcut')
    const hasQueryImmediately = Object.prototype.hasOwnProperty.call(runtime, 'queryImmediately')
    this.runtime = {
      enabled,
      league: String(runtime.league || '').slice(0, 120),
      shortcut: hasShortcut ? String(runtime.shortcut || '').trim().slice(0, 120) : this.runtime.shortcut,
      queryImmediately: hasQueryImmediately ? Boolean(runtime.queryImmediately) : this.runtime.queryImmediately,
      options: hasOptions ? this.sanitizeOptions(runtime.options) : this.runtime.options
    }
    if (hasOptions) this.settingsRevision += 1
    if (enabled) {
      this.overlay?.prepare?.()
      this.scheduleWarmUp()
      const overlayLeague = this.latest?.league || this.runtime.league
      this.updateOverlay({ shortcut: this.runtime.shortcut, dcRate: this.currentDcRate(overlayLeague) })
    } else {
      this.clear()
      this.destroyOverlay()
    }
    const nextLeague = this.runtime.league
    if (nextLeague) {
      if (nextLeague !== previousLeague || !this.dcRateFetchState.has(this.dcRateKey(nextLeague))) {
        this.maybeTriggerBackgroundDcRefresh(nextLeague)
      }
      if (this.warmLocalPriceCache) {
        void Promise.resolve(this.warmLocalPriceCache(nextLeague)).catch(() => {})
      }
    }
    return this.getStatus()
  }

  async captureFromHotkey(request) {
    const triggeredAt = this.pendingHotkeyAt
    this.pendingHotkeyAt = null
    const age = this.now() - triggeredAt
    if (triggeredAt === null || age < 0 || age > HOTKEY_CAPTURE_TTL_MS) {
      throw new DOMException('请在游戏内按查价快捷键', 'AbortError')
    }
    return this.captureAndCheck(request)
  }

  async captureAndCheck(request, { onCaptureSettled = null } = {}) {
    let captureSettled = false
    const markCaptureSettled = () => {
      if (captureSettled) return
      captureSettled = true
      try { onCaptureSettled?.() } catch { /* 忽略捕获占锁释放回调异常 */ }
    }
    if (!this.runtime.enabled) {
      markCaptureSettled()
      throw new ChaosRecipeError('PRICE_CHECK_DISABLED', '查价器尚未启用')
    }
    const preCapture = this.consumePendingHotkeyCapture()
    if (!preCapture && this.suppressedHotkeyCaptures > 0) {
      const now = this.now()
      if (now - this.lastSuppressedHotkeyAt >= 0 && now - this.lastSuppressedHotkeyAt <= HOTKEY_CAPTURE_TTL_MS) {
        this.suppressedHotkeyCaptures -= 1
        markCaptureSettled()
        throw new DOMException('查询已取消', 'AbortError')
      }
      this.suppressedHotkeyCaptures = 0
      this.lastSuppressedHotkeyAt = 0
    }
    const captureSequence = ++this.captureSequence
    if (!this.captureClipboard && !preCapture) {
      markCaptureSettled()
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境不支持从游戏捕获物品')
    }
    this.requestSequence += 1
    this.clearLoadingSlowTimer()
    this.controller?.abort()
    this.controller = null
    this.latest = null
    this.lastItemText = ''
    let capturedText = ''
    try {
      try {
        if (!preCapture) {
          if (this.overlay?.needsFocusRestoreBeforeCapture?.()) {
            const restored = await this.overlay.ensureGameFocusBeforeCapture()
            if (!restored) {
              throw new ChaosRecipeError(
                CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND,
                '游戏窗口当前不在前台，请切回游戏后重试',
                {
                  exitCode: 23,
                  foregroundStage: 'focus_restore',
                  foregroundBranch: 'overlay_focus_restore_failed'
                }
              )
            }
          } else {
            this.overlay?.prepareForRecapture?.()
          }
        }
        capturedText = await (preCapture ? preCapture.promise : this.captureClipboard())
      } finally {
        // 仅在剪贴板捕获阶段占锁，进入解析与网络查询后立即释放，允许玩家随时切查新物品并中止旧请求
        markCaptureSettled()
      }
      if (captureSequence !== this.captureSequence) throw new DOMException('查询已取消', 'AbortError')
      if (isClipboardCaptureSentinel(capturedText)) throw createSentinelCaptureError()
      this.consecutiveClipboardCaptureEmptyCount = 0
      const queryImmediately = request?.queryImmediately === true
      let skeletonShown = false
      const preview = extractQuickItemPreview(capturedText)
      const effectiveLeague = String(request?.league || this.runtime.league || '').trim()
      if (preview && effectiveLeague && this.auth?.getStatus?.()?.authenticated && !detectPoe2ItemText(capturedText)) {
        const sanitizedOptions = this.sanitizeOptions(request?.options || this.runtime.options)
        this.createOverlay({
          status: 'parsing',
          league: effectiveLeague,
          preview,
          options: sanitizedOptions,
          settingsRevision: this.settingsRevision,
          dcRate: this.currentDcRate(effectiveLeague),
          catalog: this.catalogStatus,
          auth: this.auth.getStatus(),
          dictionaryWarming: this.client?.server?.id === 'international' && !this.localizationResolver
        }, { reposition: true, immediateReveal: true })
        skeletonShown = true
        // 让出一个事件循环 tick，确保主进程立刻完成窗口呈现后再进入解析与查价。
        await new Promise((resolve) => setImmediate(resolve))
        if (captureSequence !== this.captureSequence) throw new DOMException('查询已取消', 'AbortError')
      }
      return await this.check({
        ...request,
        text: capturedText,
        model: undefined,
        reposition: !skeletonShown,
        execute: queryImmediately,
        queryImmediately,
        source: 'capture'
      })
    } catch (error) {
      if (
        captureSequence === this.captureSequence
        && error?.name !== 'AbortError'
        && (error?.code === CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND || Number(error?.details?.exitCode) === 23)
        && this.detectServerMismatch
      ) {
        try {
          const mismatch = await this.detectServerMismatch()
          if (mismatch?.mismatch && mismatch?.detectedServerId) {
            const detectedServerId = String(mismatch.detectedServerId).trim().toLowerCase()
            const detectedServerLabel = String(
              mismatch.detectedServerLabel || (detectedServerId === 'international' ? '国际服' : '国服')
            ).trim()
            const { exitCode: _ignoredExitCode, ...restDetails } = (error.details && typeof error.details === 'object') ? error.details : {}
            error = new ChaosRecipeError(
              'server-mismatch',
              mismatch.message || `检测到正在运行${detectedServerLabel}客户端`,
              {
                ...restDetails,
                currentServerId: mismatch.currentServerId || this.serverMode(),
                detectedServerId,
                detectedServerLabel,
                ...(mismatch.windowTitle ? { windowTitle: mismatch.windowTitle } : {}),
                ...(mismatch.processName ? { processName: mismatch.processName } : {})
              }
            )
          }
        } catch { /* 区服探测失败不影响原 GAME_NOT_FOREGROUND 错误处理 */ }
      }
      let consecutiveCaptureEmptyCount = 0
      let errorFeedbackCount = 0
      if (captureSequence === this.captureSequence && error?.name !== 'AbortError') {
        errorFeedbackCount = this.recordErrorFeedbackTrigger(error)
        if (error?.code === CHAOS_ERROR_CODES.CLIPBOARD_CAPTURE_EMPTY) {
          this.consecutiveClipboardCaptureEmptyCount += 1
          consecutiveCaptureEmptyCount = this.consecutiveClipboardCaptureEmptyCount
          if (error.details && typeof error.details === 'object') {
            error.details = { ...error.details, consecutiveCount: consecutiveCaptureEmptyCount }
          } else {
            error.details = { consecutiveCount: consecutiveCaptureEmptyCount }
          }
        } else {
          this.consecutiveClipboardCaptureEmptyCount = 0
        }
      }
      if (!error?.priceCheckErrorLogged && captureSequence === this.captureSequence) {
        this.recordFailure('capture', error, {
          league: request?.league,
          options: request?.options,
          itemText: capturedText,
          source: 'capture'
        })
      }
      if (captureSequence === this.captureSequence && error?.name !== 'AbortError') {
        const errorOverlayState = {
          ...this.latest,
          status: 'error',
          loadingProgress: null,
          error: errorSnapshot(error, CHAOS_ERROR_CODES.INVALID_REQUEST),
          errorEntryId: error?.priceCheckErrorEntryId || '',
          failureReason: error?.priceCheckFailureReason || '',
          failureStage: error?.priceCheckFailureStage || '',
          errorFeedbackCount,
          consecutiveCaptureEmptyCount,
          catalog: this.catalogStatus,
          auth: this.auth.getStatus(),
          league: request?.league
        }
        if (error?.priceCheckOverlayShown) {
          this.updateOverlay(errorOverlayState)
        } else {
          this.createOverlay(errorOverlayState, { reposition: true })
        }
      }
      throw error
    }
  }

  getStatus() {
    this.syncLocalizationRevision()
    return {
      enabled: this.runtime.enabled,
      league: this.runtime.league,
      shortcut: this.runtime.shortcut,
      queryImmediately: this.runtime.queryImmediately,
      options: structuredClone(this.runtime.options),
      settingsRevision: this.settingsRevision,
      dcRate: this.currentDcRate(),
      auth: this.auth.getStatus(),
      catalog: this.catalogStatus,
      localizationRevision: this.localizationRevision,
      errorCount: this.errorLog.count(),
      ...(this.lastForegroundFailure ? { lastForegroundFailure: structuredClone(this.lastForegroundFailure) } : {}),
      latest: this.latest ? { league: this.latest.league, updatedAt: this.latest.updatedAt } : null
    }
  }

  async refreshCatalog({ source = 'manual' } = {}) {
    if (!this.catalogRefresher) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前环境不支持刷新交易目录')
    const isBackgroundRefresh = source === 'background'
    if (this.catalogRefreshPending) {
      if (!isBackgroundRefresh) this.catalogRefreshRecordFailure = true
      return this.catalogRefreshPending
    }
    this.catalogRefreshRecordFailure = !isBackgroundRefresh
    this.catalogStatus = {
      ...this.catalogStatus,
      loading: true,
      warning: `正在刷新${this.client.server?.id === 'international' ? '国际服' : '腾讯'}官方物品与词缀目录…`
    }
    this.updateOverlay({ catalog: this.catalogStatus })
    this.catalogRefreshPending = Promise.resolve()
      .then(() => this.catalogRefresher())
      .then((bundle) => {
        if (this.client.server?.id === 'international') {
          if (this.hasActiveOverlaySession()) {
            // 启动后台目录刷新恰好在用户首次查价期间完成时，不得中止或清空正在展示的浮窗，
            // 仅清缓存并平滑切换底层目录，避免浮窗加载完成后突然变空。
            this.client.clearCache()
          } else {
            this.clear()
          }
        }
        this.baseCatalog = bundle.catalog
        this.catalog = this.buildEffectiveCatalog(this.baseCatalog)
        this.catalogStatus = { ...bundle.status, loading: false, warning: '' }
        this.scheduleWarmUp()
        this.updateOverlay({ catalog: this.catalogStatus })
        return this.catalogStatus
      })
      .catch((error) => {
        const hasFallbackCatalog = Boolean(
          this.catalog && Array.isArray(this.catalog.items) && this.catalog.items.length > 0
        )
        if (this.catalogRefreshRecordFailure || !hasFallbackCatalog) {
          this.recordFailure('catalog', error)
        }
        this.catalogStatus = {
          ...this.catalogStatus,
          provider: this.catalogStatus.provider || 'bundled',
          degraded: true,
          loading: false,
          warning: `${this.client.server?.id === 'international' ? '国际服' : '腾讯'}官方交易目录不可用，继续使用当前目录：${error.message}`
        }
        this.updateOverlay({ catalog: this.catalogStatus })
        throw error
      })
      .finally(() => {
        this.catalogRefreshPending = null
        this.catalogRefreshRecordFailure = false
      })
    return this.catalogRefreshPending
  }

  updateSettings(patch = {}) {
    if (patch && typeof patch === 'object' && Object.prototype.hasOwnProperty.call(patch, 'queryImmediately')) {
      this.runtime.queryImmediately = Boolean(patch.queryImmediately)
    }
    this.runtime.options = this.sanitizeOptions({ ...this.runtime.options, ...patch })
    this.settingsRevision += 1
    if (this.latest) this.refreshLatestResult()
    const dcRate = this.currentDcRate()
    const overlayLeague = this.latest?.league || this.runtime.league
    this.updateOverlay({
      options: structuredClone(this.runtime.options),
      settingsRevision: this.settingsRevision,
      dcRate: this.currentDcRate(overlayLeague),
      ...(this.latest ? { result: this.latest.result } : {})
    })
    return {
      options: structuredClone(this.runtime.options),
      queryImmediately: this.runtime.queryImmediately,
      settingsRevision: this.settingsRevision,
      dcRate
    }
  }

  isIsolatedDcLeague(league = this.runtime.league) {
    if (this.serverMode() === 'international') return false
    return isChallengeCurrencyIsolatedLeague(league)
  }

  dcRateKey(league = this.runtime.league) {
    const targetLeague = String(league || this.runtime.league || '').trim()
    return `${this.serverMode()}:${targetLeague || '__default__'}`
  }

  canSampleOfficialTradeDc() {
    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) return false
    return typeof this.client?.exchange === 'function'
      || (typeof this.client?.search === 'function' && typeof this.client?.fetch === 'function')
  }

  maybeTriggerBackgroundDcRefresh(league = this.runtime.league) {
    const targetLeague = String(league || this.runtime.league || '').trim()
    if (!targetLeague || typeof this.dcRateProvider !== 'function') return
    if (this.isIsolatedDcLeague(targetLeague)) return
    const state = this.dcRateFetchState.get(this.dcRateKey(targetLeague))
    const now = this.now()
    if (state?.fetchedAt && now - state.fetchedAt < DC_RATE_SUCCESS_TTL_MS) return
    if (state?.failedAt && now - state.failedAt < DC_RATE_FAILURE_COOLDOWN_MS) return
    // 后台自动刷新关闭官方市集兜底采样，彻底杜绝 poe.ninja 不可达时静默消耗官方市集限流配额
    void this.refreshDcRate(targetLeague, { allowTradeSampleFallback: false })
  }

  currentDcRate(league = this.runtime.league) {
    const targetLeague = String(league || this.runtime.league || '').trim()
    const permanentLeague = isPermanentLeagueName(targetLeague)
    const isolatedLeague = this.isIsolatedDcLeague(targetLeague)
    const isInternational = this.serverMode() === 'international'

    if (isolatedLeague) {
      const sampled = targetLeague ? this.sampledDcRates.get(targetLeague) : null
      if (sampled?.value > 0) {
        return {
          ...structuredClone(sampled),
          league: targetLeague,
          permanentLeague,
          isolatedLeague: true
        }
      }
      return {
        value: null,
        source: 'unavailable',
        league: targetLeague,
        permanentLeague,
        isolatedLeague: true,
        updatedAt: null,
        stale: false
      }
    }

    // 1. 优先当前赛季自动行情（国服价格库 / poe.ninja）
    const leagueAuto = targetLeague ? this.autoDcRatesByLeague.get(targetLeague) : null
    if (leagueAuto?.value > 0 && !leagueAuto.stale) {
      return {
        ...structuredClone(leagueAuto),
        league: targetLeague,
        permanentLeague,
        isolatedLeague: false
      }
    }
    if (this.dcRate?.value > 0 && (!this.dcRate.league || !targetLeague || this.dcRate.league === targetLeague)) {
      return {
        ...structuredClone(this.dcRate),
        league: targetLeague || this.dcRate.league || '',
        permanentLeague,
        isolatedLeague: false
      }
    }
    if (this.cachedDcRateReader) {
      try {
        const cached = this.cachedDcRateReader(targetLeague)
        const cachedValue = Number(cached?.chaosValue ?? cached?.value)
        if (cached && cached.valid !== false && Number.isFinite(cachedValue) && cachedValue > 0) {
          return {
            value: cachedValue,
            source: String(cached.source || (isInternational ? 'poe.ninja' : 'cn-price-db')),
            league: targetLeague,
            permanentLeague,
            isolatedLeague: false,
            updatedAt: cached.observedAt || cached.updatedAt || null,
            stale: Boolean(cached.stale)
          }
        }
      } catch { /* 同步预读失败忽略 */ }
    }

    // 2. 自动行情未就绪时，回退本赛季官方市集自动采样
    const sampled = targetLeague ? this.sampledDcRates.get(targetLeague) : null
    if (sampled?.value > 0) {
      return {
        ...structuredClone(sampled),
        league: targetLeague,
        permanentLeague,
        isolatedLeague: false
      }
    }

    // 3. 兜底最近一次有效持久化自动汇率（标记 stale）
    if (leagueAuto?.value > 0) {
      return {
        ...structuredClone(leagueAuto),
        league: targetLeague,
        permanentLeague,
        isolatedLeague: false,
        stale: true
      }
    }

    return {
      value: null,
      source: 'unavailable',
      league: targetLeague,
      permanentLeague,
      isolatedLeague: false,
      updatedAt: null,
      stale: false
    }
  }

  async refreshDcRate(league = this.runtime.league, { force = false, allowTradeSampleFallback = true } = {}) {
    const targetLeague = String(league || this.runtime.league || '').trim()
    const key = this.dcRateKey(targetLeague)
    const isolatedLeague = this.isIsolatedDcLeague(targetLeague)
    const hasAutoProvider = typeof this.dcRateProvider === 'function'
    const canFallbackSample = allowTradeSampleFallback && hasAutoProvider && Boolean(targetLeague) && this.canSampleOfficialTradeDc()
    const isTradeSampleFallbackAllowedNow = () => {
      if (!canFallbackSample) return false
      if (this.client?.isRateLimited?.('search') || this.client?.isRateLimited?.('fetch')) return false
      if (this.client?.isForegroundBusy?.()) return false
      if (!force) {
        const lastSampleFailedAt = this.dcRateTradeSampleFailedAt.get(key) || 0
        if (lastSampleFailedAt > 0 && this.now() - lastSampleFailedAt < DC_RATE_TRADE_SAMPLE_FAILURE_COOLDOWN_MS) {
          return false
        }
      }
      return true
    }

    if (this.dcRateInFlight.has(key)) {
      return this.dcRateInFlight.get(key)
    }

    const now = this.now()
    const state = this.dcRateFetchState.get(key)
    if (!force && state) {
      if (state.fetchedAt > 0 && now - state.fetchedAt < DC_RATE_SUCCESS_TTL_MS) {
        return this.currentDcRate(targetLeague)
      }
      if (state.failedAt > 0 && now - state.failedAt < DC_RATE_FAILURE_COOLDOWN_MS) {
        return this.currentDcRate(targetLeague)
      }
    }

    // 国服隔离赛季（永久 / 专家 / 无情 / 独狼）：严禁调用挑战赛季价格库，也不污染挑战赛季冷却；
    // 仅在显式允许兜底采样、未限流且前台空闲时轻采样。
    if (isolatedLeague) {
      if (!isTradeSampleFallbackAllowedNow()) {
        return this.currentDcRate(targetLeague)
      }
      const task = (async () => {
        try {
          const sampled = await this.sampleLeagueDcRate({ league: targetLeague, silent: true })
          const completedAt = this.now()
          if (sampled?.dcRate?.value > 0) {
            this.dcRateTradeSampleFailedAt.delete(key)
            this.dcRateFetchState.set(key, { fetchedAt: completedAt, failedAt: 0 })
          } else {
            this.dcRateTradeSampleFailedAt.set(key, completedAt)
            this.dcRateFetchState.set(key, { fetchedAt: 0, failedAt: completedAt })
          }
        } catch {
          const failedAt = this.now()
          this.dcRateTradeSampleFailedAt.set(key, failedAt)
          this.dcRateFetchState.set(key, { fetchedAt: 0, failedAt })
        }
        return this.currentDcRate(targetLeague)
      })().finally(() => {
        this.dcRateInFlight.delete(key)
        if (this.dcRatePending === task) this.dcRatePending = null
      })
      this.dcRateInFlight.set(key, task)
      this.dcRatePending = task
      return task
    }

    if (!hasAutoProvider) {
      return this.currentDcRate(targetLeague)
    }

    const task = (async () => {
      let resolved = false
      const startedAt = this.now()
      try {
        const record = await this.dcRateProvider(targetLeague, { force })
        const value = Number(record?.chaosValue ?? record?.value)
        if (record?.valid !== false && Number.isFinite(value) && value > 0) {
          const source = String(record.source || (this.serverMode() === 'international' ? 'poe.ninja' : 'cn-price-db'))
          const updatedAt = record.observedAt || record.updatedAt || new Date(this.now()).toISOString()
          const entry = {
            value,
            source,
            league: targetLeague,
            permanentLeague: isPermanentLeagueName(targetLeague),
            isolatedLeague: false,
            updatedAt,
            stale: false
          }
          this.dcRate = entry
          if (targetLeague) {
            this.autoDcRatesByLeague.set(targetLeague, entry)
            this.persistSampledDcRates()
          }
          this.dcRateAttemptedAt = startedAt
          this.dcRateTradeSampleFailedAt.delete(key)
          this.dcRateFetchState.set(key, { fetchedAt: this.now(), failedAt: 0 })
          resolved = true
        }
      } catch {
        // 静默容错：自动行情源异常时自动进入市集采样兜底或沿用缓存
      }

      if (!resolved && isTradeSampleFallbackAllowedNow()) {
        try {
          const sampled = await this.sampleLeagueDcRate({ league: targetLeague, silent: true })
          if (sampled?.dcRate?.value > 0) {
            this.dcRateTradeSampleFailedAt.delete(key)
            this.dcRateFetchState.set(key, { fetchedAt: this.now(), failedAt: 0 })
            resolved = true
          } else {
            this.dcRateTradeSampleFailedAt.set(key, this.now())
          }
        } catch {
          this.dcRateTradeSampleFailedAt.set(key, this.now())
          // 静默容错
        }
      }

      if (!resolved) {
        this.dcRateFetchState.set(key, { fetchedAt: 0, failedAt: this.now() })
      }

      const snapshot = this.currentDcRate(targetLeague)
      if (this.latest) this.refreshLatestResult()
      const overlayLeague = this.latest?.league || targetLeague
      this.updateOverlay({ dcRate: this.currentDcRate(overlayLeague), ...(this.latest ? { result: this.latest.result } : {}) })
      this.notifyDcRateChanged(this.currentDcRate(this.runtime.league || targetLeague))
      return snapshot
    })().finally(() => {
      this.dcRateInFlight.delete(key)
      if (this.dcRatePending === task) this.dcRatePending = null
    })

    this.dcRateInFlight.set(key, task)
    this.dcRatePending = task
    return task
  }

  async sampleLeagueDcRate({ league = '', silent = false } = {}) {
    const targetLeague = String(league || this.runtime.league || '').trim()
    const serverLabel = this.client?.server?.label || '国服'
    if (!targetLeague) {
      if (silent) return null
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请先在「设置 → 账号与赛季」选择目标${serverLabel}赛季后再获取 D:C 比`)
    }
    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) {
      if (silent) return null
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先登录${serverLabel}账号后再获取当前赛季 D:C 比`)
    }
    const supportsExchange = typeof this.client?.exchange === 'function'
    const supportsSearch = typeof this.client?.search === 'function' && typeof this.client?.fetch === 'function'
    if (!supportsExchange && !supportsSearch) {
      if (silent) return null
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前查价客户端不支持市集汇率采样')
    }

    const sampleKey = this.dcRateKey(targetLeague)
    const existingTask = this.dcSamplePending.get(sampleKey)
    if (existingTask) {
      if (silent) return existingTask.catch(() => null)
      return existingTask
    }

    const divineType = this.serverMode() === 'international' ? 'Divine Orb' : '神圣石'
    const buildExchangeQuery = (statusOption) => ({
      query: {
        status: { option: statusOption },
        have: ['chaos'],
        want: ['divine']
      },
      sort: { have: 'asc' },
      engine: 'new'
    })
    const buildSearchQuery = (statusOption) => ({
      query: {
        status: { option: statusOption },
        type: divineType,
        stats: [{ type: 'and', filters: [] }],
        filters: {
          trade_filters: {
            filters: {
              collapse: { option: 'true' },
              price: { option: 'chaos' }
            }
          }
        }
      },
      sort: { price: 'asc' }
    })

    const waitForSamplePace = async (group, waitMs, minThresholdMs = 0) => {
      const numericWait = Number(waitMs) || 0
      const isLimited = Boolean(this.client?.isRateLimited?.(group))
      const exceedsLimit = numericWait > DC_RATE_MAX_PACE_WAIT_MS
      if (isLimited || exceedsLimit) {
        if (silent) return false
        const cooldownInfo = isLimited ? (this.client?.getRateLimitCooldownInfo?.(group) || null) : null
        const retryAfter = cooldownInfo?.retryAfter || Math.max(1, Math.ceil(Math.max(1000, numericWait) / 1000))
        const retryAt = cooldownInfo?.retryAt || (this.now() + retryAfter * 1000)
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.RATE_LIMITED,
          `${serverLabel}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`,
          {
            retryAfter,
            retryAt,
            localCooldown: true,
            ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {})
          }
        )
      }
      if (numericWait > minThresholdMs) {
        await this.distributionWait(numericWait)
      }
      return true
    }

    const fetchExchangeEntries = async (statusOption) => {
      if (!supportsExchange) return []
      const searchWait = Number(this.client.getRecommendedDelayMs?.('search')) || 0
      if (!(await waitForSamplePace('search', searchWait, 1200))) return []
      const reqOpts = silent ? { background: true } : undefined
      const res = reqOpts
        ? await this.client.exchange(targetLeague, buildExchangeQuery(statusOption), reqOpts)
        : await this.client.exchange(targetLeague, buildExchangeQuery(statusOption))
      if (res?.result && !Array.isArray(res.result) && typeof res.result === 'object') {
        const values = Object.values(res.result).filter((entry) => entry && typeof entry === 'object')
        if (values.length > 0 && values.some((entry) => entry.listing)) {
          return values.slice(0, 20)
        }
      }
      if (silent) return []
      const ids = resultIds(res).slice(0, 20)
      if (!ids.length || typeof this.client?.fetch !== 'function') return []
      const entries = []
      const firstBatch = ids.slice(0, 10)
      const firstWait = Number(this.client.getRecommendedDelayMs?.('fetch')) || 0
      if (!(await waitForSamplePace('fetch', firstWait, 450))) return entries
      const firstFetched = await this.client.fetch(res.id, firstBatch)
      entries.push(...(firstFetched?.result || []).filter(Boolean))
      const secondBatch = ids.slice(10, 20)
      if (secondBatch.length) {
        const secondWait = Math.max(450, Number(this.client.getRecommendedDelayMs?.('fetch')) || 0)
        if (!(await waitForSamplePace('fetch', secondWait, 0))) return entries
        const secondFetched = await this.client.fetch(res.id, secondBatch)
        entries.push(...(secondFetched?.result || []).filter(Boolean))
      }
      return entries
    }

    const fetchSamplesForStatus = async (statusOption) => {
      if (!supportsSearch) return []
      const searchWait = Number(this.client.getRecommendedDelayMs?.('search')) || 0
      if (!(await waitForSamplePace('search', searchWait, 1200))) return []
      const reqOpts = silent ? { background: true } : undefined
      const search = reqOpts
        ? await this.client.search(targetLeague, buildSearchQuery(statusOption), reqOpts)
        : await this.client.search(targetLeague, buildSearchQuery(statusOption))
      const ids = resultIds(search).slice(0, silent ? 10 : 20)
      if (!ids.length) return []
      const entries = []
      const firstBatch = ids.slice(0, 10)
      const firstWait = Number(this.client.getRecommendedDelayMs?.('fetch')) || 0
      if (!(await waitForSamplePace('fetch', firstWait, 450))) return entries
      const firstFetched = reqOpts
        ? await this.client.fetch(search.id, firstBatch, reqOpts)
        : await this.client.fetch(search.id, firstBatch)
      entries.push(...(firstFetched?.result || []).filter(Boolean))

      const secondBatch = ids.slice(10, 20)
      if (secondBatch.length) {
        const secondWait = Math.max(450, Number(this.client.getRecommendedDelayMs?.('fetch')) || 0)
        if (!(await waitForSamplePace('fetch', secondWait, 0))) return entries
        const secondFetched = await this.client.fetch(search.id, secondBatch)
        entries.push(...(secondFetched?.result || []).filter(Boolean))
      }
      return entries
    }

    const task = (async () => {
      if (silent && (this.client?.isRateLimited?.('search') || this.client?.isRateLimited?.('fetch') || this.client?.isForegroundBusy?.())) {
        return null
      }
      const accountName = String(authStatus.accountName || '')
      let usedOfflineFallback = false
      let computed = null
      let lastFatalError = null

      // 1. 优先使用官方通货交易所接口 /api/trade/exchange/{league}（POE 3.25+ 主流通货挂单入口）
      if (supportsExchange) {
        try {
          const exchangeEntries = await fetchExchangeEntries('online')
          computed = computeRobustDcSampleRate(exchangeEntries, accountName)
          if (!silent && (!computed || computed.rawSampleCount < 3)) {
            usedOfflineFallback = true
            const offlineExchangeEntries = await fetchExchangeEntries('any')
            const offlineComputed = computeRobustDcSampleRate(offlineExchangeEntries, accountName)
            if (offlineComputed && (!computed || offlineComputed.rawSampleCount > computed.rawSampleCount)) {
              computed = offlineComputed
            }
          }
        } catch (error) {
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED || error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
            lastFatalError = error
          }
        }
      }

      // 2. 兜底普通市集搜索 /api/trade/search/{league}（静默模式仅在不支持 exchange 时轻查 1 次，避免连发 12 请求风暴）
      if (!lastFatalError && supportsSearch && (!silent || !supportsExchange) && (!computed || computed.rawSampleCount < 3)) {
        try {
          const searchEntries = await fetchSamplesForStatus('available')
          const searchComputed = computeRobustDcSampleRate(searchEntries, accountName)
          if (searchComputed && (!computed || searchComputed.rawSampleCount > computed.rawSampleCount)) {
            computed = searchComputed
            usedOfflineFallback = false
          }
          if (!silent && (!computed || computed.rawSampleCount < 3)) {
            usedOfflineFallback = true
            const fallbackEntries = await fetchSamplesForStatus('any')
            const fallbackComputed = computeRobustDcSampleRate(fallbackEntries, accountName)
            if (fallbackComputed && (!computed || fallbackComputed.rawSampleCount > computed.rawSampleCount)) {
              computed = fallbackComputed
            }
          }
        } catch (error) {
          if (error?.code === CHAOS_ERROR_CODES.RATE_LIMITED || error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
            lastFatalError = error
          }
        }
      }

      if (lastFatalError) {
        if (silent) return null
        throw lastFatalError
      }
      if (!computed || !(computed.value > 0)) {
        if (silent) return null
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.INVALID_REQUEST,
          `未在「${targetLeague}」官方市集查到足够的神圣石混沌价挂单，请稍后重试`
        )
      }
      const sampledEntry = {
        value: computed.value,
        source: 'trade-sample',
        league: targetLeague,
        permanentLeague: isPermanentLeagueName(targetLeague),
        isolatedLeague: this.isIsolatedDcLeague(targetLeague),
        updatedAt: new Date(this.now()).toISOString(),
        sampleCount: computed.sampleCount,
        rawSampleCount: computed.rawSampleCount,
        trimmedCount: computed.trimmedCount,
        usedOfflineFallback,
        stale: false
      }
      this.sampledDcRates.set(targetLeague, sampledEntry)
      this.persistSampledDcRates()
      if (this.latest) this.refreshLatestResult()
      const activeDcRate = this.currentDcRate(targetLeague)
      const overlayLeague = this.latest?.league || targetLeague
      this.updateOverlay({
        options: structuredClone(this.runtime.options),
        settingsRevision: this.settingsRevision,
        dcRate: this.currentDcRate(overlayLeague),
        ...(this.latest ? { result: this.latest.result } : {})
      })
      this.notifyDcRateChanged(this.currentDcRate(this.runtime.league || targetLeague))
      return {
        dcRate: activeDcRate,
        sampled: structuredClone(sampledEntry),
        options: structuredClone(this.runtime.options),
        settingsRevision: this.settingsRevision
      }
    })().finally(() => {
      this.dcSamplePending.delete(sampleKey)
    })

    this.dcSamplePending.set(sampleKey, task)
    if (silent) return task.catch(() => null)
    return task
  }

  parse(text, options = {}, { extraTexts = [] } = {}) {
    this.syncLocalizationRevision()
    this.lastUnresolvedLines = []
    this.lastParseUsedLocalization = false
    const recoveredInput = recoverGbkSignedCharMojibake(String(text || ''))
    let input = recoveredInput
    if (isClipboardCaptureSentinel(input)) {
      throw createSentinelCaptureError()
    }
    if (isIrreversibleClipboardMojibake(input)) {
      throw createIrreversibleMojibakeError()
    }
    const poe2Match = detectPoe2ItemText(input)
    if (poe2Match) {
      throw new ChaosRecipeError(UNSUPPORTED_POE2_ITEM_CODE, UNSUPPORTED_POE2_ITEM_MESSAGE, {
        reason: poe2Match.reason,
        line: poe2Match.line
      })
    }
    let localized = false
    let lineMappings = []
    let ambiguousLines = []
    if (this.client.server?.id === 'international') {
      this._getLocalizationResolverSync()
      if (!this.callRule('isMercenaryWarrantText', input)) {
        let resolved
        try {
          resolved = this.localizationResolver.resolve(input, {
            normalizeStatSigns: true,
            catalog: this.catalog,
            allowUnresolvedModifiers: true,
            resolveStatAmbiguity: (candidates, ctx) => this._resolveStatAmbiguity(candidates, ctx)
          })
        } catch (error) {
          if (
            (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED')
            && !this.localizationRevision
            && !(this.localizationProvider?.()?.length)
          ) {
            const status = typeof this.localizationStatusProvider === 'function'
              ? this.localizationStatusProvider()
              : this.localizationStatusProvider
            if (status && typeof status === 'object') {
              throw formatMissingLocalizationError(error, status, { usage: 'priceCheck' })
            }
          }
          if (
            (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED')
            && Array.isArray(error?.details?.lines)
            && error.details.lines.length
          ) {
            try {
              void this.errorDiagnostics?.recordUnmatchedCnLines?.({
                lines: error.details.lines,
                featureKey: 'price_check',
                itemCategory: extractQuickItemPreview(recoveredInput)?.itemClass || '',
                errorCode: error.code
              })
            } catch { /* ignore telemetry failure */ }
          }
          throw error
        }
        input = resolved.text
        localized = resolved.localized
        this.lastParseUsedLocalization = Boolean(localized)
        lineMappings = resolved.lineMappings || []
        this.lastUnresolvedLines = resolved.unresolvedModifierLines || []
        ambiguousLines = resolved.ambiguousLines || []
      }
    }
    const item = this.callRule('parseItemInfo', input)
    if (!item) throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '剪贴板中没有可识别的物品')
    try {
      const model = this.modelFromItem(item, options)
      // 英文魔法装备名包含前后缀，校验解析出的交易底材。中文仍需防止未知译名被后缀匹配降级。
      if (!localized && this.client.server?.id === 'international' && !model.identityResolution?.required &&
          /^(?:weapon|armour|accessory|jewel|flask)(?:\.|$)/.test(model.identity.category)) {
        const { type, name, category } = model.identity
        const family = category.split('.')[0]
        if (!(this.catalog.items || []).some(entry => (entry.baseType || entry.type) === type &&
          (!entry.category || entry.category === family || entry.category === category) &&
          (!name || entry.name === name))) {
          throw new Error('英文物品底材未匹配国际服交易目录，已阻止查询')
        }
      }
      if (localized && model.identity.category !== 'viscera') {
        const identity = model.identity
        // Do not let the generic model's suffix fallback reduce an unknown translated base to "Ring".
        const copiedBase = String(item.baseName || item.name || '')
        const expectedType = identity.type
        const mapIdentity = identity.discriminator === 'map' && copiedBase === '地图' && expectedType === 'Map'
        const blightMapIdentity = ['blighted', 'uberblighted'].includes(identity.discriminator) && copiedBase === '地图'
        const candidates = (this.catalog.items || []).filter(entry => (
          ((String(entry.baseType || entry.type || '') === copiedBase && copiedBase === expectedType) ||
            // 传奇名 + 目录底材组合已在官方目录中精确存在时，身份已被目录验证（复制底材可能带显示前缀或译名漂移）。
            (entry.unique === true && identity.name && String(entry.name || '') === identity.name &&
              String(entry.baseType || entry.type || '') === expectedType) ||
            (entry.discriminator === identity.discriminator && entry.baseType === expectedType &&
              (entry.text === copiedBase || (blightMapIdentity && entry.text === identity.displayName))) ||
            (mapIdentity && entry.baseType === 'Map' && entry.discriminator === 'map')) &&
          (!identity.name || String(entry.name || '') === identity.name)
        ))
        if (!candidates.length && !model.identityResolution?.required) {
          throw new Error('中文物品身份未匹配国际服交易目录，已阻止查询；请更新目录与汉化资源')
        }
      }
      this.callRule('applyOriginalModifierText', model, lineMappings)
      const matchedAmbiguousKeys = ambiguousLines.length
        ? this.attachAmbiguousCandidates(model, ambiguousLines)
        : new Set()
      if (this.client.server?.id === 'international' && typeof this.errorDiagnostics?.recordUnmatchedCnLines === 'function') {
        // 只采集剪贴板解析时的未知行，手动调整筛选不重复上报。英文仅保留脱敏模板。
        // 繁简译文对应多条官方词缀且已挂载官方候选的行属于合法歧义（非规则漏配），不误报 unmatched_cn_line。
        const normalizeAmbiguousKey = value => stripDetailedNumericAnnotation(value).replace(/\s+/g, '')
        const lines = new Set(
          (this.lastUnresolvedLines || []).filter(line => !matchedAmbiguousKeys.has(normalizeAmbiguousKey(line)))
        )
        const englishUnknowns = localized ? [] : (model.unknownStats || [])
        for (const { text, type, candidates } of englishUnknowns) {
          if (type === 'unresolved' || candidates?.length || !/[a-z]/i.test(text) || /[\u3400-\u9fff]/u.test(text)) continue
          const sample = sanitizeUnmatchedCnLine(text)
          if (sample) lines.add(sample.normalizedLine)
        }
        if (lines.size) {
          try {
            void Promise.resolve(this.errorDiagnostics.recordUnmatchedCnLines({
              lines: [...lines].slice(0, 24), featureKey: 'price_check',
              itemCategory: item.category || extractQuickItemPreview(recoveredInput)?.itemClass || '',
              errorCode: 'LOCALIZATION_STATS_PARTIAL'
            })).catch(() => {})
          } catch { /* ignore telemetry failure */ }
        }
      }
      const runtimePatchHint = this.detectRuntimeAffixPatchHint({ itemText: recoveredInput, item, model })
      if (runtimePatchHint) {
        model.affixPatchHint = runtimePatchHint
      }
      return this.client.server?.id === 'international'
        ? this.callRule('applyGameTextPresentation', model, {
            source: recoveredInput,
            lineMappings,
            resolver: this.localizationResolver,
            catalog: this.catalog,
            texts: extraTexts,
            includeAllCurrencies: false
          })
        : model
    } catch (error) {
      const wrapped = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, error.message || '剪贴板物品无法用于查价')
      const runtimePatchHint = this.detectRuntimeAffixPatchHint({ itemText: recoveredInput, item, error: wrapped })
      if (runtimePatchHint) wrapped.affixPatchHint = runtimePatchHint
      throw wrapped
    }
  }

  detectRuntimeAffixPatchHint({ itemText = '', item = null, model = null, error = null } = {}) {
    try {
      if (error?.details?.clipboardMojibake === true || isIrreversibleClipboardMojibake(itemText)) {
        return null
      }
      if (this.affixPatchService && typeof this.affixPatchService.analyzeRuntimeClipboard === 'function') {
        const detected = this.affixPatchService.analyzeRuntimeClipboard({ itemText, item, model, error })
        if (detected?.message) {
          return {
            message: detected.message,
            issueFlags: detected.issueFlags || [],
            source: detected.source || 'runtime_clipboard'
          }
        }
        return null
      }
      // 无外部服务注入时的内置轻量归因兜底（便于单测与降级运行）
      const rawText = String(itemText || '')
      const hasRawMarkup = /<(?:rgba?\(|size:|#[0-9a-f]{3,8})/i.test(rawText)
      if (item?.affixFormatUnsupported === true) {
        return {
          message: '检测到未适配的词缀格式修改（详细词缀头无法解析），可能导致部分词缀无法参与查价匹配。',
          issueFlags: ['unsupported_header'],
          source: 'runtime_clipboard'
        }
      }
      const unknownStats = Array.isArray(model?.unknownStats) ? model.unknownStats : []
      const decoratedUnknowns = unknownStats.filter(entry => /[【】★☆✿◆●■▲▽※\uE000-\uF8FF]|<(?:rgba?\(|size:|#[0-9a-f]{3,8})|\[[^\[\]|]+\]/iu.test(String(entry?.text || '')))
      if (decoratedUnknowns.length >= 2 || (decoratedUnknowns.length >= 1 && hasRawMarkup)) {
        return {
          message: '检测到词缀存在未适配标记或格式修改，可能导致部分词缀无法参与查价匹配。',
          issueFlags: hasRawMarkup ? ['raw_markup_leaked', 'unstripped_decoration'] : ['unstripped_decoration'],
          source: 'runtime_clipboard'
        }
      }
      const errCode = String(error?.code || '')
      const errMsg = String(error?.message || '')
      if ((errCode === 'INVALID_REQUEST' || /Unknown item|未匹配.*交易目录|无法用于查价/i.test(errMsg)) && rawText) {
        const lines = rawText.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        const sep = lines.indexOf('--------')
        const headerBlock = sep > 0 ? lines.slice(0, sep) : lines.slice(0, 5)
        const hasPoeHeaderStructure = sep > 0 || headerBlock.some(line => /^(?:物品类别|物品种类|物品種類|物品類別|Item\s+Class|稀\s*有\s*度|Rarity)\s*[:：]/i.test(line))
        if (hasPoeHeaderStructure && headerBlock.some(line => !/[:：]/.test(line) && /[【】★☆✿◆●■▲▽※\uE000-\uF8FF]|<(?:rgba?\(|size:|#[0-9a-f]{3,8})/iu.test(line))) {
          return {
            message: '检测到物品或底材名称存在未适配修改，可能导致市集目录无法识别。',
            issueFlags: ['base_name_rewritten'],
            source: 'runtime_clipboard'
          }
        }
      }
    } catch {
      /* 补丁归因绝不阻断查价流程 */
    }
    return null
  }

  _resolveStatAmbiguity(candidates, { type } = {}) {
    const matched = []
    for (const candidate of candidates || []) {
      const text = stripDetailedNumericAnnotation(candidate)
      const resolved = this.callRule('resolveCatalogStat', this.catalog, text, type)
      if (resolved.candidates.length > 0) matched.push({ candidate, ids: resolved.candidates.map(item => item.id) })
    }
    if (matched.length === 1) return matched[0].candidate
    if (matched.length > 1) {
      const uniqueIds = new Set(matched.flatMap(item => item.ids))
      if (uniqueIds.size === 1) return matched[0].candidate
    }
    return null
  }

  // 繁体/简体译文一句对应多条英文时，把各英文候选映射到官方过滤项，交给界面“使用 …”按钮由用户选择。
  attachAmbiguousCandidates(model, ambiguousLines) {
    const normalize = value => stripDetailedNumericAnnotation(value).replace(/\s+/g, '')
    const matchedKeys = new Set()
    for (const unknown of model.unknownStats || []) {
      const unknownKey = normalize(unknown.text)
      if (unknown.candidates?.length) {
        if (ambiguousLines.some(item => normalize(item.text) === unknownKey)) {
          matchedKeys.add(unknownKey)
        }
        continue
      }
      const line = ambiguousLines.find(item => normalize(item.text) === unknownKey)
      if (!line) continue
      const seen = new Set()
      const candidates = []
      for (const english of line.candidates) {
        const cleanEnglish = stripDetailedNumericAnnotation(english)
        const match = this.callRule('resolveCatalogStat', this.catalog, cleanEnglish, unknown.type).match
        if (!match?.id || seen.has(match.id)) continue
        seen.add(match.id)
        candidates.push({
          id: match.id, label: match.label, matcher: match.matcher, type: match.type,
          refs: [...(match.refs || [])], ref: match.ref, categories: match.categories,
          values: match.values, valueMultiplier: match.valueMultiplier, merge: match.merge,
          ...(Array.isArray(match.values) && match.values.length ? { min: match.values[0] } : {})
        })
      }
      if (candidates.length) {
        unknown.candidates = candidates
        unknown.reason = '该译文对应多条官方词缀，请选择正确词缀'
        matchedKeys.add(unknownKey)
      }
    }
    return matchedKeys
  }

  syncLocalizationRevision({ resetActiveSession = true } = {}) {
    if (this.client.server?.id !== 'international') return
    const revision = String(this.localizationRevisionProvider() || '')
    if (revision === this.localizationRevision) return
    const previousRevision = this.localizationRevision
    this.localizationRevision = revision
    this.localizationResolverEpoch += 1
    this.localizationResolver = null
    this.localizationResolverPromise = null
    this.listingLocalizer = null
    this.mercenaryResolver = null
    this.localizedCurrencyCache.clear()
    // 仅在替换或作废已在使用的旧词库时清空会话；从空首次补齐只读词库不取消并发的纯英文查询。
    if (resetActiveSession && previousRevision) {
      this.clear()
    }
  }

  getListingLocalizer() {
    if (this.serverMode() !== 'international') return null
    if (this.listingLocalizer) return this.listingLocalizer
    try {
      const entries = this.localizationProvider?.() || []
      if (!entries.length) return null
      this.listingLocalizer = createListingLocalizer(entries)
      return this.listingLocalizer
    } catch {
      return null
    }
  }

  assertLocalizationRevision(revision, { usedLocalization = true } = {}) {
    this.syncLocalizationRevision()
    if (revision !== this.localizationRevision) {
      if (!revision && this.localizationRevision && !usedLocalization) return
      throw new DOMException('汉化资源已更改，请重新查询', 'AbortError')
    }
  }

  modelFromItem(item, options = {}) {
    this.syncLocalizationRevision()
    try {
      let mercenaryResolver = null
      if (item?.mercenary && this.client.server?.id === 'international') {
        this.mercenaryResolver ||= this.callRule('createMercenaryWarrantResolver', this.localizationProvider(), this.mercenaryReferenceCatalog)
        mercenaryResolver = this.mercenaryResolver
      }
      return this.callRule(
        'createPriceCheckModel',
        structuredClone(item),
        this.catalog,
        options,
        mercenaryResolver,
        this.selectionHabits?.getProfile?.() || null
      )
    } catch (error) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, error.message || '物品无法用于查价')
    }
  }

  async checkCapturedItem({ item, ...request }) {
    return this.check({ ...request, model: this.modelFromItem(item, request.options) })
  }

  async check({ text, league, model, options = {}, reposition = true, execute = true, queryImmediately = true, source = 'capture' }) {
    this.assertEnabled()
    this.syncLocalizationRevision()
    let localizationRevision = this.localizationRevision
    options = this.sanitizeOptions(options)
    queryImmediately = queryImmediately === true
    const rawItemText = typeof text === 'string' ? recoverGbkSignedCharMojibake(text) : ''
    if (rawItemText && !isClipboardCaptureSentinel(rawItemText)) {
      this.consecutiveClipboardCaptureEmptyCount = 0
    } else if (model) {
      this.consecutiveClipboardCaptureEmptyCount = 0
    }
    if (rawItemText) this.lastItemText = rawItemText
    if (!model || source !== 'rerun') {
      this.activeCaptureSessionId = `session-${++this.captureSessionSequence}`
    } else if (!this.activeCaptureSessionId) {
      this.activeCaptureSessionId = `session-${++this.captureSessionSequence}`
    }
    const itemText = rawItemText || (model ? this.lastItemText : '')
    this.clearLoadingSlowTimer()
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    const requestSequence = ++this.requestSequence
    if (!String(league || '').trim()) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.NO_LEAGUE, `请选择${this.client.server?.label || '国服'}赛季`)
      this.recordFailure('precondition', error, { league, options, itemText, model, source })
      throw error
    }
    if (!this.auth.getStatus().authenticated) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先登录${this.client.server?.label || '国服'}账号`)
      this.recordFailure('precondition', error, { league, options, itemText, model, source })
      this.createOverlay({
        status: 'error',
        error: error.toJSON(),
        errorEntryId: error?.priceCheckErrorEntryId || '',
        failureReason: error?.priceCheckFailureReason || '',
        failureStage: error?.priceCheckFailureStage || '',
        catalog: this.catalogStatus,
        auth: this.auth.getStatus(),
        league
      }, { reposition })
      try { error.priceCheckOverlayShown = true } catch { /* 冻结错误对象不影响抛出 */ }
      throw error
    }
    let currentModel
    const trustedModel = model ? this.rerunTrustedModels.get(model) || null : null
    if (trustedModel) this.rerunTrustedModels.delete(model)
    let requestUsedLocalization = Boolean(model ? (trustedModel?.usedLocalization ?? this.latest?.usedLocalization ?? false) : false)
    if (
      !model
      && this.client.server?.id === 'international'
      && typeof this.ensurePriceCheckLocalization === 'function'
      && rawItemText
      && !isClipboardCaptureSentinel(rawItemText)
      && !isIrreversibleClipboardMojibake(rawItemText)
      && !detectPoe2ItemText(rawItemText)
      && needsPriceCheckLocalizationDictionary(rawItemText)
      && !this.localizationRevision
      && !(this.localizationProvider?.()?.length)
    ) {
      try {
        await this.ensurePriceCheckLocalization()
      } catch (error) {
        if (controller.signal.aborted || requestSequence !== this.requestSequence) {
          throw new DOMException('查询已取消', 'AbortError')
        }
        if (!error?.priceCheckErrorLogged) {
          this.recordFailure('parse', error, { league, options, itemText, model, source })
        }
        this.createOverlay({
          status: 'error',
          error: {
            code: error?.code || 'LOCALIZATION_UNAVAILABLE',
            message: error?.message || '自动拉取国际服只读查价词库失败，请检查网络连接后重试'
          },
          errorEntryId: error?.priceCheckErrorEntryId || '',
          failureReason: error?.priceCheckFailureReason || '',
          failureStage: error?.priceCheckFailureStage || '',
          catalog: this.catalogStatus,
          auth: this.auth.getStatus(),
          league
        }, { reposition })
        try { error.priceCheckOverlayShown = true } catch { /* 冻结错误对象不影响抛出 */ }
        throw error
      }
      if (controller.signal.aborted || requestSequence !== this.requestSequence) {
        throw new DOMException('查询已取消', 'AbortError')
      }
      this.syncLocalizationRevision({ resetActiveSession: false })
      localizationRevision = this.localizationRevision
    }
    const shouldBuildResolverAsync = Boolean(
      this.client.server?.id === 'international'
      && !this.localizationResolver
      && (
        model
        || (
          rawItemText
          && !isClipboardCaptureSentinel(rawItemText)
          && !isIrreversibleClipboardMojibake(rawItemText)
          && !detectPoe2ItemText(rawItemText)
        )
      )
      && (
        this.localizationResolverPromise
        || (this.localizationProvider?.()?.length || 0) >= 200
      )
    )
    if (shouldBuildResolverAsync) {
      try {
        await this.ensureLocalizationResolverAsync()
      } catch {
        // 交由下方 parse / applyGameTextPresentation 走统一错误上报与浮窗提示链路
      }
      if (controller.signal.aborted || requestSequence !== this.requestSequence) {
        throw new DOMException('查询已取消', 'AbortError')
      }
    }
    try {
      currentModel = model
        ? this.callRule(
            'sanitizePriceCheckModel',
            model,
            this.catalog,
            trustedModel?.facts,
            trustedModel?.item?.category,
            trustedModel
          )
        : this.parse(text, options, { extraTexts: league ? [league] : [] })
      if (!model) {
        requestUsedLocalization = Boolean(this.lastParseUsedLocalization)
      }
      if (model && this.client.server?.id === 'international') {
        this._getLocalizationResolverSync()
        this.callRule('applyGameTextPresentation', currentModel, {
          resolver: this.localizationResolver,
          catalog: this.catalog,
          texts: league ? [league] : [],
          includeAllCurrencies: false
        })
      }
    } catch (error) {
      if (!error?.priceCheckErrorLogged) {
        this.recordFailure(model ? 'model' : 'parse', error, { league, options, itemText, model, source })
      }
      const parseAffixPatchHint = error?.affixPatchHint
        || this.detectRuntimeAffixPatchHint({ itemText, model, error })
      this.createOverlay({
        status: 'error',
        error: { code: error.code || CHAOS_ERROR_CODES.INVALID_REQUEST, message: error.message },
        errorEntryId: error?.priceCheckErrorEntryId || '',
        failureReason: error?.priceCheckFailureReason || '',
        failureStage: error?.priceCheckFailureStage || '',
        ...(parseAffixPatchHint ? { affixPatchHint: parseAffixPatchHint } : {}),
        catalog: this.catalogStatus,
        auth: this.auth.getStatus(),
        league
      }, { reposition })
      try { error.priceCheckOverlayShown = true } catch { /* 冻结错误对象不影响抛出 */ }
      throw error
    }
    if (currentModel.unknownStats?.length) {
      // 未识别词缀只影响对应筛选条件：保留在界面“未识别词缀”区供手动选择候选，查询继续按已识别条件进行；
      // 双服均写入错误记录，便于导出或反馈后补齐目录/规则，而不是让整件物品无法查价。
      const unknown = currentModel.unknownStats
      const isIntl = this.client.server?.id === 'international'
      const warning = new ChaosRecipeError(
        isIntl ? 'LOCALIZATION_STATS_PARTIAL' : 'CN_STATS_PARTIAL',
        `有 ${unknown.length} 条词缀未能匹配${isIntl ? '国际服' : '国服'}交易目录，已跳过这些条件继续查询：${unknown[0].text.slice(0, 120)}`,
        {
          stats: unknown.map(({ text, reason, type, candidates }) => ({
            text,
            reason,
            type,
            candidateCount: Array.isArray(candidates) ? candidates.length : 0
          })).slice(0, 24)
        }
      )
      this.recordFailure('stat-match', warning, { league, options, itemText, model: currentModel, source })
    }
    const unknownTexts = new Set((currentModel.unknownStats || []).map(({ text }) => String(text || '')))
    const ignoredLines = model ? [] : (this.lastUnresolvedLines || []).filter(line => ![...unknownTexts].some(text => text.includes(line)))
    if (this.client.server?.id === 'international' && ignoredLines.length) {
      // 属性区等非词缀行未收录：不影响交易条件，仅记录以便补齐汉化资源。
      this.recordFailure('localization-partial', new ChaosRecipeError('LOCALIZATION_LINES_IGNORED',
        `有 ${ignoredLines.length} 行中文未收录于当前汉化资源，已忽略并继续查询：${ignoredLines[0].slice(0, 120)}`, { lines: ignoredLines.slice(0, 24) }),
      { league, options, itemText, model: currentModel, source })
    }
    if (currentModel.identityResolution?.required) {
      this.latest = {
        league,
        model: currentModel,
        queryImmediately,
        options: structuredClone(options),
        result: null,
        rawEntries: [],
        remainingResultIds: [],
        updatedAt: new Date().toISOString()
      }
      const status = currentModel.identityResolution.candidates?.length ? 'identity-required' : 'error'
      let identityError = null
      if (status === 'error') {
        identityError = new ChaosRecipeError('IDENTITY_UNRESOLVED', currentModel.identityResolution.message || '无法确定物品身份')
        this.recordFailure(
          'identity',
          identityError,
          { league, options, itemText, model: currentModel, source }
        )
      }
      const state = {
        status,
        ...this.latest,
        settingsRevision: this.settingsRevision,
        dcRate: this.currentDcRate(league),
        catalog: this.catalogStatus,
        auth: this.auth.getStatus(),
        error: status === 'error'
          ? { code: 'IDENTITY_UNRESOLVED', message: currentModel.identityResolution.message }
          : undefined,
        ...(status === 'error'
          ? {
              errorEntryId: identityError?.priceCheckErrorEntryId || '',
              failureReason: identityError?.priceCheckFailureReason || '',
              failureStage: identityError?.priceCheckFailureStage || ''
            }
          : {})
      }
      this.createOverlay(state, { reposition })
      void this.refreshDcRate(league, { allowTradeSampleFallback: false })
      return structuredClone(this.latest)
    }
    const rawLocalPrice = this.resolveLocalPrice(currentModel, {
      rawItemText: itemText,
      league,
      dcRate: this.currentDcRate(league)
    })
    const localPrice = rawLocalPrice
      ? (source === 'rerun' ? { ...rawLocalPrice, autoSkippedOfficialQuery: false } : rawLocalPrice)
      : null
    if (execute === false || (currentModel.identityPrecision?.requiresConsent && !currentModel.identityPrecision.allowNameOnly)) {
      this.latest = {
        league,
        model: currentModel,
        usedLocalization: requestUsedLocalization,
        queryImmediately,
        localPrice,
        options: structuredClone(options),
        result: null,
        rawEntries: [],
        remainingResultIds: [],
        updatedAt: new Date().toISOString()
      }
      this.createOverlay({
        status: 'ready-to-query',
        ...this.latest,
        settingsRevision: this.settingsRevision,
        dcRate: this.currentDcRate(league),
        catalog: this.catalogStatus,
        auth: this.auth.getStatus()
      }, { reposition })
      void this.refreshDcRate(league, { allowTradeSampleFallback: false })
      return structuredClone(this.latest)
    }
    if (source !== 'rerun' && localPrice?.autoSkippedOfficialQuery === true) {
      this.latest = {
        league,
        model: currentModel,
        usedLocalization: requestUsedLocalization,
        queryImmediately,
        localPrice,
        options: structuredClone(options),
        result: null,
        rawEntries: [],
        remainingResultIds: [],
        updatedAt: new Date().toISOString()
      }
      this.createOverlay({
        status: 'ready-to-query',
        ...this.latest,
        settingsRevision: this.settingsRevision,
        dcRate: this.currentDcRate(league),
        catalog: this.catalogStatus,
        auth: this.auth.getStatus()
      }, { reposition })
      void this.refreshDcRate(league, { allowTradeSampleFallback: false })
      return structuredClone(this.latest)
    }
    const activeLocalPrice = localPrice ? { ...localPrice, autoSkippedOfficialQuery: false } : null
    let query
    try {
      query = this.callRule('buildOfficialTradeQuery', currentModel, options)
    } catch (error) {
      this.recordFailure('model', error, { league, options, itemText, model: currentModel, source })
      throw error
    }
    let effectiveQuery = query
    let degradedWithoutBaseType = false
    this.latest = null
    let sessionSlowTimer = null
    const clearSessionSlowTimer = () => {
      if (!sessionSlowTimer) return
      this.clearLoadingSlowTimer(sessionSlowTimer)
      sessionSlowTimer = null
    }
    const armSessionSlowTimer = (onSlow) => {
      clearSessionSlowTimer()
      const timer = setTimeout(() => {
        if (sessionSlowTimer === timer) sessionSlowTimer = null
        if (this.loadingSlowTimer === timer) this.loadingSlowTimer = null
        if (requestSequence !== this.requestSequence || controller.signal.aborted) return
        onSlow()
      }, this.slowQueryThresholdMs)
      timer.unref?.()
      sessionSlowTimer = timer
      this.loadingSlowTimer = timer
    }
    const stage1Progress = {
      stage: 'searching',
      message: '正在搜索官方市集挂单…',
      matchedTotal: null,
      fetchingCount: 0,
      searchDurationMs: null,
      slow: false,
      slowHint: ''
    }
    this.createOverlay({
      status: 'loading', league, model: currentModel, options,
      localPrice: activeLocalPrice,
      settingsRevision: this.settingsRevision, dcRate: this.currentDcRate(league),
      catalog: this.catalogStatus, auth: this.auth.getStatus(), query,
      loadingProgress: stage1Progress
    }, { reposition })
    try {
      const searchStartedAt = this.now()
      let stage1SlowTriggered = false
      armSessionSlowTimer(() => {
        stage1SlowTriggered = true
        this.updateOverlay({
          status: 'loading',
          loadingProgress: {
            ...stage1Progress,
            slow: true,
            slowHint: SLOW_QUERY_HINT_GENERIC
          }
        })
      })
      let search
      try {
        search = await this.client.search(league, effectiveQuery, { signal: controller.signal })
      } catch (error) {
        if (isQueryTooComplexError(error)) {
          const hasMercenaryGroups = effectiveQuery.query?.stats?.some((group) => (
            group?.type === 'mercenary' ||
            group?.filters?.some(({ id }) => String(id || '').startsWith('mercenary.'))
          ))
          throw new ChaosRecipeError(
            CHAOS_ERROR_CODES.QUERY_TOO_COMPLEX,
            hasMercenaryGroups
              ? '所选佣兵技能组过多，官方交易接口认为查询过于复杂；请减少启用的技能组后重试'
              : '所选查询条件过多，官方交易接口认为查询过于复杂；请减少启用的筛选条件后重试',
            { officialMessage: error.details?.officialMessage }
          )
        } else if (isUnknownBaseTypeError(error) && this.client.server?.id !== 'international' && effectiveQuery.query?.name && effectiveQuery.query?.type) {
          effectiveQuery = withoutBaseType(effectiveQuery)
          degradedWithoutBaseType = true
          search = await this.client.search(league, effectiveQuery, { signal: controller.signal })
        } else if (isUnknownBaseTypeError(error)) {
          const baseType = String(
            effectiveQuery.query?.type?.option || effectiveQuery.query?.type || currentModel.identity?.type || ''
          ).trim()
          const parsedStatus = Number(error?.details?.status ?? error?.status)
          const status = Number.isInteger(parsedStatus) && parsedStatus > 0 ? parsedStatus : undefined
          const wrapped = new ChaosRecipeError(
            CHAOS_ERROR_CODES.INVALID_REQUEST,
            `${this.client.server?.label || '国服'}交易接口不认识物品底材“${baseType || '未知'}”，请重新复制物品；如果这是通货，请使用游戏内货币兑换`,
            {
              baseType,
              officialMessage: error.details?.officialMessage,
              ...(status !== undefined ? { status } : {})
            }
          )
          wrapped.failureCode = 'UNKNOWN_ITEM_BASE_TYPE'
          throw wrapped
        } else {
          throw error
        }
      }
      clearSessionSlowTimer()
      const searchDurationMs = Math.max(0, this.now() - searchStartedAt)
      const allIds = resultIds(search).slice(0, 100)
      const ids = allIds.slice(0, 10)
      let fetched = { result: [] }
      if (ids.length) {
        if (requestSequence !== this.requestSequence || controller.signal.aborted) {
          throw new DOMException('查询已取消', 'AbortError')
        }
        const matchedTotal = Number(search.total) || resultIds(search).length
        const searchWasSlow = stage1SlowTriggered || searchDurationMs >= this.slowQueryThresholdMs
        const stage2Progress = {
          stage: 'fetching',
          message: `已找到 ${matchedTotal} 个挂单，正在拉取前 ${ids.length} 条详情…`,
          matchedTotal,
          fetchingCount: ids.length,
          searchDurationMs,
          slow: searchWasSlow,
          slowHint: searchWasSlow ? formatSlowSearchHint(searchDurationMs) : ''
        }
        this.updateOverlay({
          status: 'loading',
          loadingProgress: stage2Progress
        })
        if (!searchWasSlow) {
          armSessionSlowTimer(() => {
            this.updateOverlay({
              status: 'loading',
              loadingProgress: {
                ...stage2Progress,
                slow: true,
                slowHint: SLOW_QUERY_HINT_GENERIC
              }
            })
          })
        }
        fetched = await this.client.fetch(search.id, ids, { signal: controller.signal, league })
        clearSessionSlowTimer()
      }
      this.assertLocalizationRevision(localizationRevision, { usedLocalization: requestUsedLocalization })
      if (requestSequence !== this.requestSequence) throw new DOMException('查询已取消', 'AbortError')
      const rawEntries = fetched.result.filter(Boolean)
      const remainingResultIds = allIds.slice(10)
      const result = this.createResult(search.id, Number(search.total) || resultIds(search).length, rawEntries, league, currentModel)
      result.distribution.complete = remainingResultIds.length === 0
      this.latest = {
        league,
        model: currentModel,
        usedLocalization: requestUsedLocalization,
        queryImmediately,
        localPrice: activeLocalPrice,
        query: effectiveQuery,
        degradedWithoutBaseType,
        options: structuredClone(options),
        result,
        rawEntries,
        remainingResultIds,
        updatedAt: new Date().toISOString()
      }
      this.reportStandardObservation(this.latest)
      this.updateOverlay({
        status: 'ready',
        ...this.latest,
        loadingProgress: null,
        dcRate: this.currentDcRate(league),
        catalog: this.catalogStatus,
        auth: this.auth.getStatus()
      })
      void this.refreshDcRate(league, { allowTradeSampleFallback: false })
      return structuredClone(this.latest)
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      if (requestSequence !== this.requestSequence || controller.signal.aborted) throw error
      if (error?.details?.status === 400) {
        const queriedStatIds = extractQueryStatIds(effectiveQuery)
        if (queriedStatIds.length) {
          try {
            error.details = { ...(error.details || {}), queriedStatIds }
          } catch { /* 冻结错误对象不影响后续记录 */ }
        }
      }
      this.recordFailure('query', error, {
        league, options, itemText, model: currentModel, query: effectiveQuery, source
      })
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) await this.auth.expire?.()
      this.syncLocalizationRevision()
      if (requestSequence === this.requestSequence && !controller.signal.aborted && this.auth.getStatus().authenticated) {
        // Keep the current model for retrying a failed search or identity choice.
        this.latest = {
          league, model: currentModel, queryImmediately, localPrice: activeLocalPrice, options: structuredClone(options),
          result: null, rawEntries: [], remainingResultIds: [], updatedAt: new Date().toISOString()
        }
      }
      const searchAffixPatchHint = currentModel?.affixPatchHint
        || this.detectRuntimeAffixPatchHint({ itemText, model: currentModel, error })
      this.updateOverlay({
        ...this.latest,
        status: 'error',
        loadingProgress: null,
        error: errorSnapshot(error),
        errorEntryId: error?.priceCheckErrorEntryId || '',
        failureReason: error?.priceCheckFailureReason || '',
        failureStage: error?.priceCheckFailureStage || '',
        ...(searchAffixPatchHint ? { affixPatchHint: searchAffixPatchHint } : {}),
        auth: this.auth.getStatus()
      })
      try { error.priceCheckOverlayShown = true } catch { /* 冻结错误对象不影响抛出 */ }
      throw error
    } finally {
      clearSessionSlowTimer()
    }
  }

  reportStandardObservation(snapshot) {
    if (!this.observationReporter || !snapshot?.result?.queryId) return
    try {
      this.observationReporter.recordPriceCheck({
        serverMode: this.serverMode(),
        league: snapshot.league,
        queryId: snapshot.result.queryId,
        model: snapshot.model,
        effectiveQuery: snapshot.query,
        options: snapshot.options,
        rawEntries: snapshot.rawEntries,
        total: snapshot.result.total,
        accountName: this.auth?.getStatus?.()?.accountName || '',
        dcRate: this.currentDcRate(snapshot.league),
        degradedWithoutBaseType: Boolean(snapshot.degradedWithoutBaseType)
      })
    } catch {
      // 匿名查价观测上报失败绝不影响主查价流程
    }
  }

  localizeCurrencyLabel(rawLabel, language) {
    const label = String(rawLabel || '').trim()
    if (!label || !language || language === 'en' || !this.localizationResolver) return label
    const cacheKey = `${this.localizationRevision}:${language}`
    let byLabel = this.localizedCurrencyCache.get(cacheKey)
    if (!byLabel) {
      byLabel = new Map()
      this.localizedCurrencyCache.set(cacheKey, byLabel)
    }
    if (byLabel.has(label)) return byLabel.get(label)
    let localized = label
    try {
      localized = this.localizationResolver.localize(label, { locale: language, tables: ['baseitemtypes', 'words'] }) || label
    } catch {
      localized = label
    }
    byLabel.set(label, localized)
    return localized
  }

  ensureResultCurrenciesLocalized(model, listings = [], distributionGroups = [], language = 'en') {
    if (this.serverMode() !== 'international' || !this.localizationResolver || !language) return
    const texts = model?.presentation?.texts
    const rawLabels = new Set()
    for (const listing of listings) {
      if (listing?.currencyLabel) rawLabels.add(listing.currencyLabel)
    }
    for (const group of distributionGroups) {
      if (group?.currencyLabel) rawLabels.add(group.currencyLabel)
    }
    if (!rawLabels.size) return
    for (const label of rawLabels) {
      const localized = this.localizeCurrencyLabel(label, language)
      if (texts && !Object.hasOwn(texts, label)) {
        texts[label] = localized
      }
    }
  }

  createResult(queryId, total, entries, league = this.latest?.league || this.runtime.league, model = this.latest?.model || null) {
    const accountName = this.auth.getStatus().accountName
    const dcRate = this.currentDcRate(league)
    const serverMode = this.serverMode()
    const language = model?.presentation?.language || (serverMode === 'international' ? 'en' : 'cn')
    const previewOptions = {
      serverMode,
      language,
      localizationResolver: serverMode === 'international' ? this.localizationResolver : null,
      listingLocalizer: serverMode === 'international' && language !== 'en' ? this.getListingLocalizer() : null,
      catalog: this.catalog,
      dcRate,
      fallbackCategory: model?.identity?.category || ''
    }
    const summary = summarizeListings(entries, accountName, this.catalog.currencyLabels, previewOptions)
    const distribution = buildPriceDistribution(entries, accountName, dcRate, 100, this.catalog.currencyLabels)
    const listings = summary.listings.slice(0, 50)
    this.ensureResultCurrenciesLocalized(model, listings, distribution.groups, language)
    return {
      queryId,
      total,
      ...summary,
      listings,
      distribution
    }
  }

  refreshLatestResult(latest = this.latest) {
    if (!latest?.result?.queryId) return
    latest.result = this.createResult(
      latest.result.queryId,
      latest.result.total,
      latest.rawEntries,
      latest.league,
      latest.model
    )
    latest.result.distribution.complete = latest.remainingResultIds.length === 0
  }

  getOverlayState() { return this.overlay?.getState?.() || null }
  getOverlayPresentation() { return this.overlay?.getPresentation?.() || null }
  markOverlayLoadingReady(contents) { return this.overlay?.markLoadingReady?.(contents) || false }
  markOverlayRendered(contents, generation) { return this.overlay?.markRendered?.(contents, generation) || false }
  cancelActiveRequest() {
    this.requestSequence += 1
    this.captureSequence += 1
    this.resetHotkeyCaptureState()
    this.clearLoadingSlowTimer()
    this.controller?.abort()
    this.controller = null
  }

  closeOverlay(reason = PRICE_CHECK_OVERLAY_CLOSE_REASONS.SYSTEM) {
    this.cancelActiveRequest()
    this.overlay?.close?.(reason)
    return { closed: true }
  }

  setOverlaySideWing(payload = {}) {
    if (typeof this.overlay?.setSideWingExpanded !== 'function') {
      return { expanded: false, side: null, extraWidth: 0, mainWidth: 0 }
    }
    const hasSessionId = payload?.sessionId !== undefined && payload?.sessionId !== null && payload?.sessionId !== ''
    return this.overlay.setSideWingExpanded(Boolean(payload?.expanded), {
      wingExtraWidth: Number(payload?.wingExtraWidth) || undefined,
      preferredSide: String(payload?.preferredSide || ''),
      ...(typeof payload?.autoExpand === 'boolean' ? { autoExpand: payload.autoExpand } : {}),
      ...(hasSessionId ? { sessionId: Number(payload.sessionId) } : {})
    })
  }

  getOverlaySideWingState() {
    if (typeof this.overlay?.getSideWingState !== 'function') {
      return { expanded: false, side: 'right', itemSource: null, autoExpand: false, maxHeight: 1040, sessionId: 0, requestId: 0 }
    }
    return this.overlay.getSideWingState()
  }

  reportOverlaySideWingMetrics(sender, payload = {}) {
    return Boolean(this.overlay?.reportSideWingMetrics?.(sender, payload))
  }

  setOverlaySideWingAutoExpand(enabled) {
    if (typeof this.overlay?.setSideWingAutoExpand !== 'function') {
      return { autoExpand: Boolean(enabled) }
    }
    return this.overlay.setSideWingAutoExpand(Boolean(enabled))
  }

  destroyOverlay() {
    this.cancelActiveRequest()
    this.overlay?.destroy?.()
    this.disposeClipboardCapture?.()
    return { destroyed: true }
  }

  invalidateParkedOverlay() {
    return Boolean(this.overlay?.invalidateParkedWindow?.())
  }

  currentQuerySource() {
    this.assertEnabled()
    this.syncLocalizationRevision()
    return this.latest || this.overlay?.getState?.()
  }

  async rerun(request = {}) {
    const source = this.currentQuerySource()
    if (!source?.model) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '没有可重新查询的物品')
      this.recordFailure('precondition', error, { source: 'rerun' })
      throw error
    }
    const model = this.callRule(
      'sanitizePriceCheckModel',
      request.model || source.model,
      this.catalog,
      source.model.facts,
      source.model.item?.category,
      source.model
    )
    const effectiveOptions = this.sanitizeOptions(request.options || source.options || this.runtime.options)
    const habitRecord = this.selectionHabits.recordSearch({
      sessionId: this.activeCaptureSessionId,
      model,
      options: effectiveOptions
    })
    if (habitRecord.recorded) {
      this.callRule('syncModelHabitMetadata', model, this.selectionHabits.getProfile(), {
        initialSelection: effectiveOptions.initialSelection,
        target: null
      })
      this.emitHabitsChanged(habitRecord.snapshot)
    }
    this.rerunTrustedModels.set(model, source.model)
    return this.check({
      league: String(request.league || source.league || ''),
      model,
      options: request.options || {},
      execute: true,
      queryImmediately: source.queryImmediately === true,
      reposition: false,
      source: 'rerun'
    })
  }

  async retryLastCapture(request = {}) {
    this.assertEnabled()
    const source = this.latest || this.overlay?.getState?.()
    if (source?.model) {
      return this.rerun(request)
    }
    const lastText = String(this.lastItemText || '').trim()
    if (lastText) {
      return this.check({
        league: String(request.league || source?.league || this.runtime.league || ''),
        text: lastText,
        model: undefined,
        options: request.options || source?.options || this.runtime.options || {},
        execute: true,
        queryImmediately: this.runtime.queryImmediately === true,
        reposition: false,
        source: 'rerun'
      })
    }
    this.closeOverlay(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
    return { closed: true, returnedToGame: true }
  }

  async resolveIdentity(candidateKey) {
    const source = this.currentQuerySource()
    const candidates = source?.model?.identityResolution?.candidates || []
    const candidate = candidates.find((entry) => entry.key === String(candidateKey || ''))
    if (!candidate) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '未鉴定传奇候选无效')
      this.recordFailure('resolve', error, {
        league: source?.league, options: source?.options, model: source?.model, source: 'rerun'
      })
      throw error
    }
    const model = structuredClone(source.model)
    model.identity = {
      ...model.identity,
      name: candidate.name,
      type: candidate.baseType,
      nameEnabled: true
    }
    model.identityResolution = { ...model.identityResolution, required: false, selectedKey: candidate.key }
    const queryImmediately = source.queryImmediately === true
    this.rerunTrustedModels.set(model, model)
    return this.check({
      league: source.league,
      model,
      options: source.options || this.runtime.options,
      execute: queryImmediately,
      queryImmediately,
      reposition: false,
      source: 'rerun'
    })
  }

  async resolveStatCandidate(unknownKey, candidateId) {
    const source = this.currentQuerySource()
    const model = structuredClone(source?.model || null)
    const unknownIndex = model?.unknownStats?.findIndex((entry) => entry.key === String(unknownKey || '')) ?? -1
    const unknown = unknownIndex >= 0 ? model.unknownStats[unknownIndex] : null
    const candidate = unknown?.candidates?.find((entry) => entry.id === String(candidateId || ''))
    if (!candidate) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '词缀候选无效或已过期')
      this.recordFailure('resolve', error, {
        league: source?.league, options: source?.options, model: source?.model, source: 'rerun'
      })
      throw error
    }

    const options = this.sanitizeOptions(source.options || this.runtime.options)
    this.callRule('mergeStatIntoList', model.stats, {
      id: candidate.id,
      label: candidate.label,
      text: unknown.text,
      ...(unknown.displayText ? { displayText: unknown.displayText } : {}),
      type: candidate.type,
      refs: candidate.refs || [],
      ref: candidate.ref,
      tier: unknown.tier,
      tags: unknown.tags || [],
      values: candidate.values || [],
      valueMultiplier: candidate.valueMultiplier,
      merge: candidate.merge,
      sources: [{
        key: `${candidate.type}:${candidate.id}`,
        id: candidate.id,
        type: candidate.type,
        text: unknown.text,
        ...(unknown.displayText ? { displayText: unknown.displayText } : {}),
        name: candidate.label,
        values: candidate.values || [],
        valueMultiplier: candidate.valueMultiplier,
        refs: candidate.refs || [],
        ref: candidate.ref
      }],
      enabled: true,
      min: candidate.min,
      max: candidate.max
    })
    model.unknownStats.splice(unknownIndex, 1)
    this.callRule('refreshPseudoStats', model, this.catalog, options)
    const queryImmediately = source.queryImmediately === true
    this.rerunTrustedModels.set(model, model)
    return this.check({
      league: source.league,
      model,
      options: source.options || this.runtime.options,
      execute: queryImmediately,
      queryImmediately,
      reposition: false,
      source: 'rerun'
    })
  }

  async loadMore() {
    this.assertEnabled()
    this.syncLocalizationRevision()
    const localizationRevision = this.localizationRevision
    if (!this.latest?.result?.queryId) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '没有可加载的查价结果')
      this.recordFailure('load-more', error, {
        league: this.latest?.league, options: this.latest?.options, model: this.latest?.model, source: 'rerun'
      })
      throw error
    }
    const latest = this.latest
    const requestSequence = this.requestSequence
    const signal = this.controller?.signal
    const assertCurrent = () => {
      this.assertLocalizationRevision(localizationRevision, { usedLocalization: latest.usedLocalization !== false })
      if (signal?.aborted || requestSequence !== this.requestSequence || latest !== this.latest) {
        throw new DOMException('查询已取消', 'AbortError')
      }
    }
    if (latest.rawEntries.length >= 50) return structuredClone(latest)
    const ids = latest.remainingResultIds.splice(
      0,
      Math.min(10, 50 - latest.rawEntries.length)
    )
    if (!ids.length) return structuredClone(latest)
    let fetched
    try { fetched = await this.client.fetch(latest.result.queryId, ids, { signal, league: latest.league }) }
    catch (error) {
      latest.remainingResultIds.unshift(...ids)
      assertCurrent()
      this.recordFailure('load-more', error, {
        league: latest.league, options: latest.options, model: latest.model, query: latest.query, source: 'rerun'
      })
      throw error
    }
    assertCurrent()
    latest.rawEntries.push(...fetched.result.filter(Boolean))
    this.refreshLatestResult(latest)
    latest.updatedAt = new Date().toISOString()
    this.updateOverlay({ status: 'ready', ...latest })
    return structuredClone(latest)
  }

  async loadDistribution() {
    this.assertEnabled()
    this.syncLocalizationRevision()
    const localizationRevision = this.localizationRevision
    if (!this.latest?.result?.queryId) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '没有可分析的查价结果')
      this.recordFailure('distribution', error, {
        league: this.latest?.league, options: this.latest?.options, model: this.latest?.model, source: 'rerun'
      })
      throw error
    }
    const latest = this.latest
    const requestSequence = this.requestSequence
    if (
      this.distributionPending &&
      this.distributionPending.latest === latest &&
      this.distributionPending.requestSequence === requestSequence
    ) {
      return this.distributionPending.promise
    }
    const signal = this.controller?.signal
    let previousRequestStartedAt = null
    const assertCurrent = () => {
      this.assertLocalizationRevision(localizationRevision, { usedLocalization: latest.usedLocalization !== false })
      if (signal?.aborted || requestSequence !== this.requestSequence || latest !== this.latest) {
        throw new DOMException('查询已取消', 'AbortError')
      }
    }
    const stopForFetchRateLimit = (recommendedDelay, fetchRateLimited) => {
      const retryAfter = recommendedDelay > 0 ? Math.max(1, Math.ceil(recommendedDelay / 1000)) : null
      const serverLabel = this.client.server?.label || '国服'
      const cooldownInfo = fetchRateLimited ? this.client.getRateLimitCooldownInfo?.('fetch') : null
      const rateLimitError = new ChaosRecipeError(
        CHAOS_ERROR_CODES.RATE_LIMITED,
        retryAfter != null
          ? `${serverLabel}交易接口已限制请求频率，请在 ${retryAfter} 秒后重试`
          : `${serverLabel}交易接口已限制请求频率，请稍后重试`,
        {
          ...(retryAfter != null ? { retryAfter, retryAt: this.now() + recommendedDelay } : {}),
          localCooldown: true,
          ...(cooldownInfo ? { rateLimitRules: cooldownInfo.rateLimitRules, rateLimitScope: cooldownInfo.rateLimitScope } : {}),
          ...(fetchRateLimited ? {} : { highWatermark: true })
        }
      )
      this.refreshLatestResult(latest)
      latest.rateLimit = errorSnapshot(rateLimitError, CHAOS_ERROR_CODES.RATE_LIMITED)
      latest.updatedAt = new Date().toISOString()
      this.updateOverlay({ status: 'ready', ...latest, dcRate: this.currentDcRate(latest.league) })
      return structuredClone(latest)
    }
    const task = (async () => {
      while (latest.remainingResultIds.length && latest.rawEntries.length < 100) {
        const recommendedDelay = Number(this.client.getRecommendedDelayMs?.('fetch') || 0)
        const fetchRateLimited = Boolean(this.client.isRateLimited?.('fetch'))
        if (fetchRateLimited || recommendedDelay > DISTRIBUTION_HIGH_WATERMARK_DELAY_MS) {
          return stopForFetchRateLimit(recommendedDelay, fetchRateLimited)
        }
        const batchIntervalMs = Math.max(DISTRIBUTION_REQUEST_INTERVAL_MS, recommendedDelay)
        if (previousRequestStartedAt != null) {
          const wait = Math.max(0, previousRequestStartedAt + batchIntervalMs - this.now())
          if (wait > 0) await this.distributionWait(wait, signal)
          assertCurrent()
        } else if (recommendedDelay > DISTRIBUTION_REQUEST_INTERVAL_MS) {
          await this.distributionWait(recommendedDelay, signal)
          assertCurrent()
        }
        const postWaitDelay = Number(this.client.getRecommendedDelayMs?.('fetch') || 0)
        const postWaitRateLimited = Boolean(this.client.isRateLimited?.('fetch'))
        if (postWaitRateLimited || postWaitDelay > DISTRIBUTION_HIGH_WATERMARK_DELAY_MS) {
          return stopForFetchRateLimit(postWaitDelay, postWaitRateLimited)
        }
        previousRequestStartedAt = this.now()
        const ids = latest.remainingResultIds.splice(0, 10)
        let fetched
        try {
          fetched = await this.client.fetch(latest.result.queryId, ids, { signal, league: latest.league })
        } catch (error) {
          latest.remainingResultIds.unshift(...ids)
          assertCurrent()
          if (error?.code !== CHAOS_ERROR_CODES.RATE_LIMITED) {
            this.recordFailure('distribution', error, {
              league: latest.league, options: latest.options, model: latest.model, query: latest.query, source: 'rerun'
            })
            throw error
          }
          if (!error?.details?.localCooldown) {
            try { this.onTelemetryError?.('RATE_LIMITED') } catch { /* ignore telemetry failure */ }
          }
          this.refreshLatestResult(latest)
          latest.rateLimit = errorSnapshot(error, CHAOS_ERROR_CODES.RATE_LIMITED)
          latest.updatedAt = new Date().toISOString()
          this.updateOverlay({ status: 'ready', ...latest, dcRate: this.currentDcRate(latest.league) })
          return structuredClone(latest)
        }
        assertCurrent()
        latest.rawEntries.push(...fetched.result.filter(Boolean))
        latest.rateLimit = null
        this.refreshLatestResult(latest)
        latest.updatedAt = new Date().toISOString()
        this.updateOverlay({ status: 'ready', ...latest, dcRate: this.currentDcRate(latest.league) })
      }
      assertCurrent()
      this.refreshLatestResult(latest)
      latest.rateLimit = null
      latest.result.distribution.complete = true
      this.reportStandardObservation(latest)
      this.updateOverlay({ status: 'ready', ...latest, dcRate: this.currentDcRate(latest.league) })
      return structuredClone(latest)
    })()
    const pending = { latest, requestSequence, promise: task }
    this.distributionPending = pending
    try {
      return await task
    } finally {
      if (this.distributionPending === pending) this.distributionPending = null
    }
  }

  async fetchLatestHideoutToken(queryId, listingId) {
    const qId = String(queryId || '').trim()
    const lId = String(listingId || '').trim()
    if (!qId || !lId || typeof this.client?.fetch !== 'function') return ''
    try {
      const fetched = await this.client.fetch(qId, [lId])
      const entry = Array.isArray(fetched?.result) ? fetched.result[0] : null
      const freshToken = String(entry?.listing?.hideout_token || '').trim()
      if (freshToken && this.latest?.rawEntries) {
        const existing = this.latest.rawEntries.find((item) => String(item?.id || '') === lId)
        if (existing?.listing) existing.listing.hideout_token = freshToken
      }
      return freshToken
    } catch (error) {
      if (
        error?.code === CHAOS_ERROR_CODES.RATE_LIMITED ||
        error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
        error?.code === 'ACCESS_DENIED'
      ) {
        throw error
      }
      return ''
    }
  }

  async travelToHideout({ listingId = '', queryId = '' } = {}) {
    this.assertEnabled()
    this.syncLocalizationRevision()
    const serverLabel = this.client?.server?.label || '国服'
    if (!this.auth.getStatus().authenticated) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.UNAUTHENTICATED, `请先登录${serverLabel}账号后再前往藏身处`)
    }
    if (typeof this.client?.travelToHideout !== 'function') {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '当前查价客户端不支持前往藏身处')
    }

    const targetListingId = String(listingId || '').trim()
    const targetQueryId = String(queryId || this.latest?.result?.queryId || '').trim()
    if (!targetListingId) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少有效的挂单编号')
    }

    const cachedEntry = Array.isArray(this.latest?.rawEntries)
      ? this.latest.rawEntries.find((entry) => String(entry?.id || '') === targetListingId)
      : null
    let token = String(cachedEntry?.listing?.hideout_token || '').trim()
    let refreshedToken = false

    if (!token && targetQueryId) {
      token = await this.fetchLatestHideoutToken(targetQueryId, targetListingId)
      if (token) refreshedToken = true
    }
    if (!token) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.LISTING_UNAVAILABLE, '该挂单已售出或暂不支持直接前往藏身处')
    }

    const executeTravel = async (activeToken) => {
      try {
        await this.client.travelToHideout(activeToken)
        return true
      } catch (error) {
        if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
          await this.auth.expire?.()
        }
        const classified = toHideoutTravelChaosError(error)
        if (classified) throw classified
        throw error
      }
    }

    try {
      await executeTravel(token)
    } catch (error) {
      if (
        error?.code === CHAOS_ERROR_CODES.RATE_LIMITED ||
        error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
        error?.code === 'ACCESS_DENIED' ||
        HIDEOUT_EXPECTED_ERROR_CODES.has(error?.code)
      ) {
        throw error
      }
      const isTokenRecoverable = isRecoverableHideoutTokenError(error)
      if (!refreshedToken && isTokenRecoverable && targetQueryId) {
        const freshToken = await this.fetchLatestHideoutToken(targetQueryId, targetListingId)
        if (!freshToken) {
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.LISTING_UNAVAILABLE, '该挂单已售出或令牌已失效，请重新搜索')
        }
        refreshedToken = true
        await executeTravel(freshToken)
      } else {
        throw error
      }
    }

    // 传送指令发出成功后自动关闭查价浮窗并把焦点交回游戏窗口，便于直接进入卖家藏身处交易
    this.closeOverlay(PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS)
    return { travelled: true, refreshedToken }
  }

  async openOfficial() {
    this.assertEnabled()
    this.syncLocalizationRevision()
    if (!this.latest) {
      const error = new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '没有可打开的查价查询')
      this.recordFailure?.('official', error, { source: 'rerun' })
      throw error
    }
    const queryId = encodeTradeQueryId(this.latest.result?.queryId)
    const url = validateSafeExternalUrl(`${this.client?.origin || POE_CN_TRADE_ORIGIN}/trade/search/${encodeURIComponent(this.latest.league)}/${queryId}`)
    this.overlay?.preserveForExternalAction?.()
    try {
      if (this.openTradeWindow) {
        await this.openTradeWindow(url)
      } else {
        await openExternalUrl(
          (target) => this.shell.openExternal(target),
          url,
          {
            createError: (cause) => new ChaosRecipeError(
              CHAOS_ERROR_CODES.DEFAULT_BROWSER_NOT_FOUND,
              DEFAULT_BROWSER_NOT_FOUND_MESSAGE,
              {},
              { cause }
            )
          }
        )
      }
    } catch (error) {
      this.recordFailure?.('official', error, {
        league: this.latest.league, options: this.latest.options, model: this.latest.model, source: 'rerun'
      })
      throw error
    }
    this.closeOverlay(PRICE_CHECK_OVERLAY_CLOSE_REASONS.EXTERNAL_ACTION)
    return { opened: true }
  }

  async _ensureHeadlessLocalization(rawTexts = []) {
    if (this.client?.server?.id !== 'international') return false
    this.syncLocalizationRevision({ resetActiveSession: false })
    if (this.localizationRevision || (this.localizationProvider?.()?.length > 0)) {
      if (!this.localizationResolver) {
        await this.ensureLocalizationResolverAsync()
      }
      return true
    }
    if (typeof this.ensurePriceCheckLocalization !== 'function') return false
    const texts = Array.isArray(rawTexts) ? rawTexts : [rawTexts]
    const needsDict = texts.some(raw => {
      const text = typeof raw === 'string' ? recoverGbkSignedCharMojibake(raw).trim() : ''
      return Boolean(
        text
        && !isClipboardCaptureSentinel(text)
        && !isIrreversibleClipboardMojibake(text)
        && !detectPoe2ItemText(text)
        && needsPriceCheckLocalizationDictionary(text)
      )
    })
    if (!needsDict) return false
    await this.ensurePriceCheckLocalization()
    this.syncLocalizationRevision({ resetActiveSession: false })
    const ready = Boolean(this.localizationRevision || (this.localizationProvider?.()?.length > 0))
    if (ready && !this.localizationResolver) {
      await this.ensureLocalizationResolverAsync()
    }
    return ready
  }

  _parseHeadless(rawText, options = {}) {
    const inputRaw = recoverGbkSignedCharMojibake(String(rawText || '')).trim()
    if (!inputRaw || isClipboardCaptureSentinel(inputRaw)) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '缺少可识别的装备文本')
    }
    if (isIrreversibleClipboardMojibake(inputRaw)) {
      throw createIrreversibleMojibakeError()
    }
    const poe2Match = detectPoe2ItemText(inputRaw)
    if (poe2Match) {
      throw new ChaosRecipeError(UNSUPPORTED_POE2_ITEM_CODE, UNSUPPORTED_POE2_ITEM_MESSAGE, {
        reason: poe2Match.reason,
        line: poe2Match.line
      })
    }

    let input = inputRaw
    let lineMappings = []
    let resolvedUnresolvedLines = []
    let resolvedAmbiguousLines = []
    if (this.client?.server?.id === 'international') {
      const revision = String(this.localizationRevisionProvider?.() || '')
      if (revision !== this.localizationRevision) {
        this.localizationRevision = revision
        this.localizationResolverEpoch += 1
        this.localizationResolver = null
        this.localizationResolverPromise = null
        this.listingLocalizer = null
        this.mercenaryResolver = null
        this.localizedCurrencyCache.clear()
      }
      if (/[\u3400-\u9fff]/u.test(input)) {
        const entries = this.localizationProvider?.() || []
        if (!entries.length && typeof this.ensurePriceCheckLocalization === 'function') {
          void this.ensurePriceCheckLocalization().catch(() => {})
        }
        this._getLocalizationResolverSync(entries)
        if (!this.callRule('isMercenaryWarrantText', input)) {
          let resolved
          try {
            resolved = this.localizationResolver.resolve(input, {
              normalizeStatSigns: true,
              catalog: this.catalog,
              allowUnresolvedModifiers: true,
              resolveStatAmbiguity: (candidates, ctx) => this._resolveStatAmbiguity(candidates, ctx)
            })
          } catch (error) {
            if (
              (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED')
              && !this.localizationRevision
              && !entries.length
            ) {
              const status = typeof this.localizationStatusProvider === 'function'
                ? this.localizationStatusProvider()
                : this.localizationStatusProvider
              if (status && typeof status === 'object') {
                throw formatMissingLocalizationError(error, status, { usage: 'priceCheck' })
              }
            }
            if (
              (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED')
              && Array.isArray(error?.details?.lines)
              && error.details.lines.length
            ) {
              try {
                void this.errorDiagnostics?.recordUnmatchedCnLines?.({
                  lines: error.details.lines,
                  featureKey: 'price_check',
                  itemCategory: extractQuickItemPreview(input)?.itemClass || '',
                  errorCode: error.code
                })
              } catch { /* ignore telemetry failure */ }
            }
            throw error
          }
          if (resolved?.text) {
            input = resolved.text
            lineMappings = resolved.lineMappings || []
          }
          resolvedUnresolvedLines = Array.isArray(resolved?.unresolvedModifierLines) ? resolved.unresolvedModifierLines : []
          resolvedAmbiguousLines = Array.isArray(resolved?.ambiguousLines) ? resolved.ambiguousLines : []
        }
      }
    }

    const item = this.callRule('parseItemInfo', input)
    if (!item) {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.INVALID_REQUEST, '无法解析询价物品文本')
    }
    if (item.category === '盾牌') {
      item.category = '盾'
    }

    const model = this.callRule(
      'createPriceCheckModel',
      structuredClone(item),
      this.catalog,
      options,
      null,
      null
    )
    if (lineMappings.length) {
      this.callRule('applyOriginalModifierText', model, lineMappings)
    }
    const matchedAmbiguousKeys = resolvedAmbiguousLines.length
      ? this.attachAmbiguousCandidates(model, resolvedAmbiguousLines)
      : new Set()
    if (resolvedUnresolvedLines.length && typeof this.errorDiagnostics?.recordUnmatchedCnLines === 'function') {
      const normalizeAmbiguousKey = value => stripDetailedNumericAnnotation(value).replace(/\s+/g, '')
      const filteredLines = resolvedUnresolvedLines.filter(line => !matchedAmbiguousKeys.has(normalizeAmbiguousKey(line)))
      if (filteredLines.length) {
        try {
          void this.errorDiagnostics.recordUnmatchedCnLines({
            lines: filteredLines,
            featureKey: 'price_check',
            itemCategory: item.category || extractQuickItemPreview(inputRaw)?.itemClass || '',
            errorCode: 'LOCALIZATION_STATS_PARTIAL'
          })
        } catch { /* ignore telemetry failure */ }
      }
    }
    if (!model.identity?.category && item.category) {
      const resolvedCat = resolvePriceCheckCategory(item.category)
      if (resolvedCat) {
        model.identity = {
          ...model.identity,
          category: resolvedCat.category,
          categoryLabel: resolvedCat.categoryLabel
        }
      }
    }
    return model
  }

  /**
   * 无头查询官方市集「仅可立即购买（异步商人一口价）」挂单：
   * - 绝不打开、关闭或修改查价悬浮窗与 this.latest；
   * - 硬性固定 status: 'instant'（query.query.status.option === 'securable'）；
   * - 支持 exactBase: false 去除具体底材限制、保留同装备大类过滤。
   */
  async quoteInstantMarket({
    itemText,
    league = '',
    exactBase = true,
    statThresholds = null,
    statCountGroups = null,
    poolBaseItemText = null,
    minItemLevel = null,
    maxItemLevel = null,
    ignoreStatValueThresholds = false,
    rarityFilter = null,
    stateFilters = null,
    dcRateOverride = null,
    signal
  } = {}) {
    const useExactBase = exactBase !== false
    const targetLeague = String(
      league ||
      this.runtime.league ||
      this.auth?.getStatus?.()?.league ||
      ''
    ).trim()

    const resolveDcValue = () => {
      const overrideNum = Number(dcRateOverride)
      if (Number.isFinite(overrideNum) && overrideNum > 0) return overrideNum
      const current = this.currentDcRate(targetLeague)
      const val = Number(current?.value)
      return Number.isFinite(val) && val > 0 ? val : null
    }

    let dcRateValue = resolveDcValue()
    const makeEmptyResponse = (quoteStatus, message = '', extra = {}) => ({
      ok: quoteStatus === 'ok' || quoteStatus === 'empty',
      quoteStatus,
      statusMode: 'instant',
      exactBase: useExactBase,
      league: targetLeague,
      matchedTotal: 0,
      referenceChaos: null,
      referenceDivine: null,
      dcRate: dcRateValue,
      sampleCount: 0,
      listings: [],
      tradeUrl: '',
      ...(message ? { message } : {}),
      ...extra
    })

    const authStatus = this.auth?.getStatus?.() || {}
    if (!authStatus.authenticated) {
      return makeEmptyResponse(
        'auth_required',
        `请先在「设置 → 账号与赛季」中登录${this.client?.server?.label || '官方'}市集账号`,
        { code: CHAOS_ERROR_CODES.UNAUTHENTICATED }
      )
    }
    if (!targetLeague) {
      return makeEmptyResponse(
        'auth_required',
        `请先选择${this.client?.server?.label || '当前'}赛季后再查询市集一口价`,
        { code: 'CONFIGURATION_REQUIRED' }
      )
    }

    if (!(dcRateValue > 0) && !this.isIsolatedDcLeague(targetLeague)) {
      await this.refreshDcRate(targetLeague, { allowTradeSampleFallback: false }).catch(() => null)
      dcRateValue = resolveDcValue()
    }

    // 硬性约束：强制 status: 'instant'（仅可立即购买 securable）
    const options = this.callRule('sanitizePriceCheckOptions', {
      status: 'instant',
      collapseListings: true,
      initialSelection: 'all'
    })

    const headlessTexts = [itemText, poolBaseItemText]
    if (Array.isArray(statCountGroups)) {
      for (const group of statCountGroups) {
        for (const entry of group?.entries || []) {
          if (typeof entry?.text === 'string') headlessTexts.push(entry.text)
        }
      }
    }
    try {
      await this._ensureHeadlessLocalization(headlessTexts)
    } catch (error) {
      return makeEmptyResponse('error', error?.message || '自动拉取国际服只读解析词库失败，请检查网络连接后重试')
    }

    let model
    try {
      model = this._parseHeadless(itemText, options)
    } catch (error) {
      return makeEmptyResponse('error', error?.message || '目标物品无法构建市集查询')
    }

    const resolveStatFn = (cat, text, type, ctx) => this.callRule('resolveCatalogStat', cat, text, type, ctx)
    applyInstantMarketFallbackStats(model, this.catalog, resolveStatFn, {
      rawItemText: itemText,
      fallbackType: 'explicit'
    })

    const classicInfluenceIds = new Set(PRICE_CHECK_CLASSIC_INFLUENCES.map((inf) => inf.statId))
    const hasNonPseudoStats = (model.stats || []).some((stat) => stat.type !== 'pseudo' && stat.enabled)
    if (hasNonPseudoStats) {
      for (const stat of model.stats || []) {
        if (stat.type === 'pseudo' && !classicInfluenceIds.has(stat.id)) {
          stat.enabled = false
        }
      }
    }

    if (ignoreStatValueThresholds) {
      for (const stat of model.stats || []) {
        if (!stat || classicInfluenceIds.has(stat.id)) continue
        stat.min = undefined
        stat.max = undefined
      }
    }

    if (Array.isArray(statThresholds)) {
      for (const threshold of statThresholds) {
        if (!threshold || typeof threshold !== 'object') continue
        const targetStat = (model.stats || []).find((s) =>
          (threshold.id && s.id === threshold.id) ||
          (threshold.key && s.key === threshold.key) ||
          (threshold.text && s.text === threshold.text)
        )
        if (!targetStat) continue
        if (typeof threshold.enabled === 'boolean') targetStat.enabled = threshold.enabled
        if (threshold.min === null) targetStat.min = undefined
        else if (Number.isFinite(Number(threshold.min))) targetStat.min = Number(threshold.min)
        if (threshold.max === null) targetStat.max = undefined
        else if (Number.isFinite(Number(threshold.max))) targetStat.max = Number(threshold.max)
      }
    } else if (statThresholds && typeof statThresholds === 'object') {
      for (const [statKey, spec] of Object.entries(statThresholds)) {
        const targetStat = (model.stats || []).find((s) => s.id === statKey || s.key === statKey)
        if (!targetStat) continue
        if (typeof spec === 'number' && Number.isFinite(spec)) {
          targetStat.min = spec
        } else if (spec && typeof spec === 'object') {
          if (typeof spec.enabled === 'boolean') targetStat.enabled = spec.enabled
          if (spec.min === null) targetStat.min = undefined
          else if (Number.isFinite(Number(spec.min))) targetStat.min = Number(spec.min)
          if (spec.max === null) targetStat.max = undefined
          else if (Number.isFinite(Number(spec.max))) targetStat.max = Number(spec.max)
        }
      }
    }

    const hasMinIlvl = minItemLevel !== null && minItemLevel !== undefined && Number.isFinite(Number(minItemLevel)) && Number(minItemLevel) > 0
    const hasMaxIlvl = maxItemLevel !== null && maxItemLevel !== undefined && Number.isFinite(Number(maxItemLevel)) && Number(maxItemLevel) > 0
    if (hasMinIlvl || hasMaxIlvl) {
      const targetMin = hasMinIlvl ? Math.trunc(Number(minItemLevel)) : undefined
      const targetMax = hasMaxIlvl ? Math.trunc(Number(maxItemLevel)) : undefined
      model.properties = Array.isArray(model.properties) ? model.properties : []
      const ilvlProp = model.properties.find((prop) => prop.id === 'misc.itemLevel')
      if (ilvlProp) {
        ilvlProp.enabled = true
        ilvlProp.min = targetMin
        ilvlProp.max = targetMax
      } else {
        model.properties.push({
          id: 'misc.itemLevel',
          label: '物品等级',
          value: targetMin ?? targetMax,
          enabled: true,
          min: targetMin,
          max: targetMax
        })
      }
    }

    if (rarityFilter) {
      model.rarityFilter = rarityFilter
    }
    if (stateFilters && typeof stateFilters === 'object') {
      model.stateFilters = { ...(model.stateFilters || {}), ...stateFilters }
    }

    if (!useExactBase) {
      if (!model.identity?.category) {
        return makeEmptyResponse('error', '无法识别该装备的物品大类，暂不支持放宽至同类别查询')
      }
      model.identity = {
        ...model.identity,
        name: '',
        type: '',
        nameEnabled: false
      }
      delete model.identity.queryName
      delete model.identity.queryType
    } else if (model.identity) {
      model.identity = {
        ...model.identity,
        nameEnabled: true
      }
    }

    let effectiveQuery
    try {
      effectiveQuery = this.callRule('buildOfficialTradeQuery', model, options)
    } catch (error) {
      return makeEmptyResponse('error', error?.message || '构建官方市集查询失败')
    }

    // 兜底不变量：确保任何分支下均固定为仅可立即购买（securable）
    effectiveQuery.query ||= {}
    effectiveQuery.query.status = { option: 'securable' }
    if (!useExactBase) {
      delete effectiveQuery.query.type
      delete effectiveQuery.query.name
    }

    // 匹配池 COUNT(min: K) 联动：逐条独立解析池内词缀并严格执行单条防重复计数去重，杜绝 mergeStatIntoList 数值叠加污染！
    const poolFilterWarnings = []
    if (Array.isArray(statCountGroups) && statCountGroups.length > 0) {
      const baseHeader = String(poolBaseItemText || '').trim() || (() => {
        const secs = String(itemText || '').split(/\r?\n--------\r?\n/)
        return secs.slice(0, Math.min(2, secs.length)).join('\n--------\n')
      })()
      const resolvedCountGroups = []

      for (const group of statCountGroups) {
        if (!group || !Array.isArray(group.entries) || !group.entries.length) continue
        const poolId = String(group.poolId || '')
        const poolLabel = String(group.label || (group.side === 'suffix' ? '后缀匹配池' : '前缀匹配池'))
        const requestedMin = Math.max(1, Math.trunc(Number(group.minCount) || 1))
        const filterById = new Map()
        const parsedEntries = []

        for (let entryIdx = 0; entryIdx < group.entries.length; entryIdx += 1) {
          const entry = group.entries[entryIdx]
          const rawLineText = String(entry?.text || '').trim()
          const entryLabel = String(entry?.label || rawLineText || '未知词缀').replace(/\r?\n/g, ' / ')
          if (!rawLineText) {
            poolFilterWarnings.push({
              code: 'unmapped_pool_mod',
              poolId,
              entryLabel,
              message: `匹配池「${poolLabel}」词缀「${entryLabel}」缺少可解析文本，已自动忽略`
            })
            continue
          }
          const modLines = rawLineText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => (entry.crafted && !/\(crafted\)$/i.test(l) ? `${l} (crafted)` : l))
          const isolatedItemText = `${baseHeader}\n--------\n${modLines.join('\n')}`

          let entryModel = null
          try {
            entryModel = this._parseHeadless(isolatedItemText, options)
            applyInstantMarketFallbackStats(entryModel, this.catalog, resolveStatFn, {
              rawItemText: isolatedItemText,
              fallbackType: entry.crafted ? 'crafted' : 'explicit'
            })
          } catch {
            entryModel = null
          }

          const rawStats = Array.isArray(entryModel?.stats) ? entryModel.stats.filter((s) => s && s.id) : []
          const nonPseudo = rawStats.filter((s) => s.type !== 'pseudo' && !classicInfluenceIds.has(s.id))
          const chosenList = nonPseudo.length > 0
            ? nonPseudo
            : rawStats.filter((s) => !classicInfluenceIds.has(s.id))

          if (!chosenList.length) {
            poolFilterWarnings.push({
              code: 'unmapped_pool_mod',
              poolId,
              entryLabel,
              message: `匹配池「${poolLabel}」词缀「${entryLabel}」无法映射至官方市集词条，已自动忽略`
            })
            continue
          }

          parsedEntries.push({ entry, entryLabel, chosenList, entryIdx })
        }

        // Order-invariant deduplication: process single-line pure mods BEFORE multi-line
        // composite mods so pure mods claim their exact statId first and composite mods
        // pick an unclaimed differentiating line regardless of user insertion order!
        parsedEntries.sort((a, b) => (a.chosenList.length - b.chosenList.length) || (a.entryIdx - b.entryIdx))

        for (const { entry, entryLabel, chosenList } of parsedEntries) {
          // 单条防重复计数去重：
          // 1) 若双行复合词缀拆出 >= 2 条独立 statId，仅取 1 条最具辨识度主行并记录非阻断近似提示，绝不占 2 分！
          let primaryStat = chosenList[0]
          if (chosenList.length > 1) {
            const unseen = chosenList.find((s) => !filterById.has(s.id))
            primaryStat = unseen || chosenList[0]
            poolFilterWarnings.push({
              code: 'composite_mod_approximated',
              poolId,
              entryLabel,
              keptStatId: primaryStat.id,
              droppedCount: chosenList.length - 1,
              message: `匹配池「${poolLabel}」复合词缀「${entryLabel}」已去重仅保留主词条参与 COUNT 筛选，避免单条词缀重复计数`
            })
          }

          // 2) 若单条词缀展开出 explicit + crafted 多个 queryVariants，仅保留单个代表 stat.id（避免单词占 2 分！）
          let effectiveStat = primaryStat
          const variants = Array.isArray(primaryStat.queryVariants) ? primaryStat.queryVariants : []
          if (variants.length > 1) {
            const preferredPrefix = entry.crafted ? 'crafted.' : 'explicit.'
            const pickedVar = variants.find((v) => String(v?.id || '').startsWith(preferredPrefix))
              || variants.find((v) => String(v?.id || '').startsWith('explicit.'))
              || variants[0]
            if (pickedVar?.id) {
              effectiveStat = {
                ...primaryStat,
                id: pickedVar.id,
                valueMultiplier: pickedVar.valueMultiplier
              }
            }
          }

          const queryFilter = statToQuery(effectiveStat)
          if (ignoreStatValueThresholds && queryFilter?.value && typeof queryFilter.value === 'object') {
            delete queryFilter.value.min
            delete queryFilter.value.max
          }
          const existing = filterById.get(queryFilter.id)
          if (existing) {
            // 同 statId 合并去重时取更宽松（更低）的下限，避免误排除满足低门槛候选的挂单
            if (typeof queryFilter.value?.min === 'number') {
              existing.value.min = typeof existing.value?.min === 'number'
                ? Math.min(existing.value.min, queryFilter.value.min)
                : queryFilter.value.min
            }
          } else {
            filterById.set(queryFilter.id, queryFilter)
          }
        }

        const poolFilters = [...filterById.values()]
        if (!poolFilters.length) {
          poolFilterWarnings.push({
            code: 'pool_group_unmapped',
            poolId,
            message: `匹配池「${poolLabel}」内无有效可映射词缀，已跳过该 COUNT 过滤组`
          })
          continue
        }

        resolvedCountGroups.push({
          poolId,
          label: poolLabel,
          minCount: requestedMin,
          filters: poolFilters
        })
      }

      if (resolvedCountGroups.length > 0) {
        const appended = appendStatCountGroupsToTradeQuery(effectiveQuery, resolvedCountGroups, { maxTotalFilters: 30 })
        if (appended.warnings.length) {
          poolFilterWarnings.push(...appended.warnings)
        }
      }
    }

    try {
      let search
      try {
        search = await this.client.search(targetLeague, effectiveQuery, { signal })
      } catch (error) {
        if (useExactBase && isUnknownBaseTypeError(error) && effectiveQuery.query?.type && effectiveQuery.query?.filters?.type_filters?.filters?.category?.option) {
          effectiveQuery = withoutBaseType(effectiveQuery)
          delete effectiveQuery.query.name
          search = await this.client.search(targetLeague, effectiveQuery, { signal })
        } else {
          throw error
        }
      }

      const queryId = search?.id ? encodeTradeQueryId(search.id) : ''
      const origin = this.client?.origin || this.client?.server?.origin || POE_CN_TRADE_ORIGIN
      const tradeUrl = queryId
        ? `${origin}/trade/search/${encodeURIComponent(targetLeague)}/${queryId}`
        : ''
      const allIds = resultIds(search)
      const matchedTotal = Number.isFinite(Number(search?.total))
        ? Number(search.total)
        : allIds.length
      const ids = allIds.slice(0, 10)

      if (!ids.length || matchedTotal <= 0) {
        return {
          ok: true,
          quoteStatus: 'empty',
          statusMode: 'instant',
          exactBase: useExactBase,
          league: targetLeague,
          matchedTotal: 0,
          referenceChaos: null,
          referenceDivine: null,
          dcRate: dcRateValue,
          sampleCount: 0,
          listings: [],
          tradeUrl,
          ...(poolFilterWarnings.length ? { poolFilterWarnings } : {}),
          message: useExactBase
            ? '严格同底材暂无可立即购买一口价挂单，可放宽至同装备类别重查'
            : '同装备类别下暂无符合条件的可立即购买一口价挂单'
        }
      }

      const fetched = await this.client.fetch(search.id, ids, { signal, league: targetLeague })
      const rawEntries = Array.isArray(fetched?.result) ? fetched.result.filter(Boolean) : []
      const isInternational = this.serverMode() === 'international'
      const summary = computeInstantMarketQuoteSummary(rawEntries, {
        accountName: String(authStatus.accountName || ''),
        dcRate: dcRateValue,
        currencyLabels: this.catalog?.currencyLabels || {},
        listingLocalizer: isInternational ? this.getListingLocalizer() : null,
        localizationResolver: isInternational ? this.localizationResolver : null,
        catalog: this.catalog,
        serverMode: this.serverMode(),
        statusMode: 'instant'
      })

      const hasValidReference = summary.referenceChaos !== null || summary.referenceDivine !== null
      return {
        ok: true,
        quoteStatus: hasValidReference ? 'ok' : 'empty',
        statusMode: 'instant',
        exactBase: useExactBase,
        league: targetLeague,
        matchedTotal,
        referenceChaos: summary.referenceChaos,
        referenceDivine: summary.referenceDivine,
        dcRate: dcRateValue,
        sampleCount: summary.sampleCount,
        listings: summary.listings,
        tradeUrl,
        ...(poolFilterWarnings.length ? { poolFilterWarnings } : {}),
        message: hasValidReference ? '' : '匹配挂单均缺少可折算的一口价标价'
      }
    } catch (error) {
      if (error?.code === CHAOS_ERROR_CODES.SESSION_EXPIRED) {
        await this.auth?.expire?.()
      }
      const code = String(error?.code || '').toUpperCase()
      const httpStatus = Number(error?.details?.status ?? error?.status)
      if (
        code === CHAOS_ERROR_CODES.RATE_LIMITED ||
        code === 'RATE_LIMITED' ||
        httpStatus === 429
      ) {
        return makeEmptyResponse(
          'rate_limited',
          error?.message || '官方市集请求触发限流，已跳过实时询价并继续展示自制路径',
          {
            code: CHAOS_ERROR_CODES.RATE_LIMITED,
            retryAfter: Number(error?.details?.retryAfter) || null
          }
        )
      }
      if (
        code === CHAOS_ERROR_CODES.UNAUTHENTICATED ||
        code === CHAOS_ERROR_CODES.SESSION_EXPIRED ||
        code === 'ACCESS_DENIED' ||
        httpStatus === 401 ||
        httpStatus === 403
      ) {
        const authErrorCode = (code === 'ACCESS_DENIED' || httpStatus === 403)
          ? 'ACCESS_DENIED'
          : (code === CHAOS_ERROR_CODES.SESSION_EXPIRED || httpStatus === 401
              ? CHAOS_ERROR_CODES.SESSION_EXPIRED
              : CHAOS_ERROR_CODES.UNAUTHENTICATED)
        return makeEmptyResponse(
          'auth_required',
          error?.message || '官方市集登录会话已失效，请重新登录后再查一口价',
          { code: authErrorCode }
        )
      }
      if (error?.name === 'AbortError') {
        return makeEmptyResponse('error', '市集询价已取消', {
          code: 'ABORTED',
          cancelled: true
        })
      }
      return makeEmptyResponse(
        'error',
        error?.message || '官方市集询价失败',
        error?.code ? { code: String(error.code) } : {}
      )
    }
  }
}
