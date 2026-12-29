/**
 * Boss 利润物品图标解析器（渲染进程）。
 *
 * 优先级：
 * 1. 价格库 / 本服市集核价 / 本地传奇快照注入的 `item.icon`（含 poe.ninja、trade icon、price-check-image://）
 * 2. 主进程提供的本地离线备份 `item.fallbackIcon`（当远程 icon 加载失败时无缝切换）
 * 3. 仓库已有的通货 / 古灵 / 势力 / 命能本地 PNG（复用 `priceCurrencyIcons.js`，零重复复制）
 * 4. Boss 利润专属本地 PNG（碎片 / 邀请 / 回响 / 守卫冠 / 裂隙石 / T17 地图 / 强辅）
 * 5. 全部缺失或加载失败时返回空字符串，由界面展示统一占位框，不出现破图。
 */

import { resolvePriceCurrencyIcon } from '../priceCheck/priceCurrencyIcons.js'

function stripDisplayQualifier(name = '') {
  return String(name || '')
    .replace(/[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+)[^）)]*[）)]/gi, '')
    .trim()
}

function normalizeIconLookupKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\s+/g, ' ')
}

// 全部采用静态 new URL(..., import.meta.url).href，兼顾 Vite file:// 打包与 Node ESM 单测直接导入。
export const BOSS_PROFIT_LOCAL_ICON_MAP = Object.freeze({
  // 塑界 / 裂界 / 终极裂界 / 终极 Pinnacle 碎片
  'exact:fragment-of-the-phoenix': new URL('../../assets/images/boss-profit/fragment-of-the-phoenix.png', import.meta.url).href,
  'exact:fragment-of-the-hydra': new URL('../../assets/images/boss-profit/fragment-of-the-hydra.png', import.meta.url).href,
  'exact:fragment-of-the-minotaur': new URL('../../assets/images/boss-profit/fragment-of-the-minotaur.png', import.meta.url).href,
  'exact:fragment-of-the-chimera': new URL('../../assets/images/boss-profit/fragment-of-the-chimera.png', import.meta.url).href,
  'exact:fragment-of-knowledge': new URL('../../assets/images/boss-profit/fragment-of-knowledge.png', import.meta.url).href,
  'exact:fragment-of-shape': new URL('../../assets/images/boss-profit/fragment-of-shape.png', import.meta.url).href,
  'exact:cosmic-fragment': new URL('../../assets/images/boss-profit/cosmic-fragment.png', import.meta.url).href,
  'exact:fragment-of-constriction': new URL('../../assets/images/boss-profit/fragment-of-constriction.png', import.meta.url).href,
  'exact:fragment-of-enslavement': new URL('../../assets/images/boss-profit/fragment-of-enslavement.png', import.meta.url).href,
  'exact:fragment-of-eradication': new URL('../../assets/images/boss-profit/fragment-of-eradication.png', import.meta.url).href,
  'exact:fragment-of-purification': new URL('../../assets/images/boss-profit/fragment-of-purification.png', import.meta.url).href,
  'exact:fragment-of-terror': new URL('../../assets/images/boss-profit/fragment-of-terror.png', import.meta.url).href,
  'exact:fragment-of-emptiness': new URL('../../assets/images/boss-profit/fragment-of-emptiness.png', import.meta.url).href,
  'exact:decaying-fragment': new URL('../../assets/images/boss-profit/decaying-fragment.png', import.meta.url).href,
  'exact:reality-fragment': new URL('../../assets/images/boss-profit/reality-fragment.png', import.meta.url).href,
  'exact:awakening-fragment': new URL('../../assets/images/boss-profit/awakening-fragment.png', import.meta.url).href,
  'exact:devouring-fragment': new URL('../../assets/images/boss-profit/devouring-fragment.png', import.meta.url).href,
  'exact:blazing-fragment': new URL('../../assets/images/boss-profit/blazing-fragment.png', import.meta.url).href,
  'exact:synthesising-fragment': new URL('../../assets/images/boss-profit/synthesising-fragment.png', import.meta.url).href,
  'exact:lonely-fragment': new URL('../../assets/images/boss-profit/lonely-fragment.png', import.meta.url).href,
  'exact:traumatic-fragment': new URL('../../assets/images/boss-profit/traumatic-fragment.png', import.meta.url).href,
  'exact:reverent-fragment': new URL('../../assets/images/boss-profit/reverent-fragment.png', import.meta.url).href,

  // 邀请 / 敕令 / 征服者之冠 / 回响 / 赛季首领门票
  'exact:the-mavens-writ': new URL('../../assets/images/boss-profit/the-mavens-writ.png', import.meta.url).href,
  'exact:al-hezmins-crest': new URL('../../assets/images/boss-profit/al-hezmins-crest.png', import.meta.url).href,
  'exact:barans-crest': new URL('../../assets/images/boss-profit/barans-crest.png', import.meta.url).href,
  'exact:droxs-crest': new URL('../../assets/images/boss-profit/droxs-crest.png', import.meta.url).href,
  'exact:veritanias-crest': new URL('../../assets/images/boss-profit/veritanias-crest.png', import.meta.url).href,
  'exact:screaming-invitation': new URL('../../assets/images/boss-profit/screaming-invitation.png', import.meta.url).href,
  'exact:incandescent-invitation': new URL('../../assets/images/boss-profit/incandescent-invitation.png', import.meta.url).href,
  'exact:polaric-invitation': new URL('../../assets/images/boss-profit/polaric-invitation.png', import.meta.url).href,
  'exact:writhing-invitation': new URL('../../assets/images/boss-profit/writhing-invitation.png', import.meta.url).href,
  'exact:echo-of-reverence': new URL('../../assets/images/boss-profit/echo-of-reverence.png', import.meta.url).href,
  'exact:echo-of-loneliness': new URL('../../assets/images/boss-profit/echo-of-loneliness.png', import.meta.url).href,
  'exact:echo-of-trauma': new URL('../../assets/images/boss-profit/echo-of-trauma.png', import.meta.url).href,
  'exact:eye-of-zorath-inevitable': new URL('../../assets/images/boss-profit/eye-of-zorath-inevitable.png', import.meta.url).href,
  'exact:eye-of-zorath-ominous': new URL('../../assets/images/boss-profit/eye-of-zorath-ominous.png', import.meta.url).href,
  'exact:eye-of-zorath-grasping': new URL('../../assets/images/boss-profit/eye-of-zorath-grasping.png', import.meta.url).href,
  'exact:eye-of-zorath-endless': new URL('../../assets/images/boss-profit/eye-of-zorath-endless.png', import.meta.url).href,
  'exact:hivebrain-gland': new URL('../../assets/images/boss-profit/hivebrain-gland.png', import.meta.url).href,
  'exact:sacred-blossom': new URL('../../assets/images/boss-profit/sacred-blossom.png', import.meta.url).href,
  'exact:an-audience-with-the-king': new URL('../../assets/images/boss-profit/an-audience-with-the-king.png', import.meta.url).href,

  // 阿兹里与夏乌拉碎片 / 裂隙石 / 祝福
  'exact:sacrifice-at-dusk': new URL('../../assets/images/boss-profit/sacrifice-at-dusk.png', import.meta.url).href,
  'exact:sacrifice-at-midnight': new URL('../../assets/images/boss-profit/sacrifice-at-midnight.png', import.meta.url).href,
  'exact:sacrifice-at-dawn': new URL('../../assets/images/boss-profit/sacrifice-at-dawn.png', import.meta.url).href,
  'exact:sacrifice-at-noon': new URL('../../assets/images/boss-profit/sacrifice-at-noon.png', import.meta.url).href,
  'exact:mortal-grief': new URL('../../assets/images/boss-profit/mortal-grief.png', import.meta.url).href,
  'exact:mortal-rage': new URL('../../assets/images/boss-profit/mortal-rage.png', import.meta.url).href,
  'exact:mortal-hope': new URL('../../assets/images/boss-profit/mortal-hope.png', import.meta.url).href,
  'exact:mortal-ignorance': new URL('../../assets/images/boss-profit/mortal-ignorance.png', import.meta.url).href,
  'exact:chayulas-breachstone': new URL('../../assets/images/boss-profit/chayulas-breachstone.png', import.meta.url).href,
  'exact:blessing-of-chayula': new URL('../../assets/images/boss-profit/blessing-of-chayula.png', import.meta.url).href,
  'exact:chayulas-flawless-breachstone': new URL('../../assets/images/boss-profit/chayulas-flawless-breachstone.png', import.meta.url).href,

  // T17 梦魇地图（5 张独立官方图腾图标）
  'map:ziggurat': new URL('../../assets/images/boss-profit/ziggurat.png', import.meta.url).href,
  'map:abomination': new URL('../../assets/images/boss-profit/abomination.png', import.meta.url).href,
  'map:citadel': new URL('../../assets/images/boss-profit/citadel.png', import.meta.url).href,
  'map:sanctuary': new URL('../../assets/images/boss-profit/sanctuary.png', import.meta.url).href,
  'map:fortress': new URL('../../assets/images/boss-profit/fortress.png', import.meta.url).href,

  // 强辅技能石（Lv1 Boss 专属掉落）
  'gem1:awakened-enlighten-support': new URL('../../assets/images/boss-profit/awakened-enlighten-support.png', import.meta.url).href,
  'gem1:awakened-empower-support': new URL('../../assets/images/boss-profit/awakened-empower-support.png', import.meta.url).href,
  'gem1:awakened-enhance-support': new URL('../../assets/images/boss-profit/awakened-enhance-support.png', import.meta.url).href,
  'gem1:awakened-multistrike-support': new URL('../../assets/images/boss-profit/awakened-multistrike-support.png', import.meta.url).href,
  'gem1:awakened-spell-echo-support': new URL('../../assets/images/boss-profit/awakened-spell-echo-support.png', import.meta.url).href,
  'gem1:awakened-gmp-support': new URL('../../assets/images/boss-profit/awakened-gmp-support.png', import.meta.url).href
})

export const BOSS_PROFIT_LOCAL_ICON_URLS = Object.freeze(Object.values(BOSS_PROFIT_LOCAL_ICON_MAP))

/**
 * 解析单件 Boss 门票/掉落物品的本地静态兜底图标（复用通货图标 + Boss 专属图标）。
 */
export function resolveBossProfitLocalIcon(item) {
  if (!item || typeof item !== 'object') return ''
  const itemKey = String(item.itemKey || '').trim()
  if (itemKey && Object.hasOwn(BOSS_PROFIT_LOCAL_ICON_MAP, itemKey)) {
    return BOSS_PROFIT_LOCAL_ICON_MAP[itemKey]
  }

  const cleanEn = stripDisplayQualifier(item.nameEn || '')
  const cleanCn = stripDisplayQualifier(item.nameCn || '')
  const currencyIcon = resolvePriceCurrencyIcon(cleanEn, cleanCn)
  if (currencyIcon) return currencyIcon

  for (const alias of item.aliasesEn || []) {
    const hit = resolvePriceCurrencyIcon(stripDisplayQualifier(alias), '')
    if (hit) return hit
  }
  for (const alias of item.aliasesCn || []) {
    const hit = resolvePriceCurrencyIcon('', stripDisplayQualifier(alias))
    if (hit) return hit
  }

  const normKey = normalizeIconLookupKey(itemKey)
  if (normKey && Object.hasOwn(BOSS_PROFIT_LOCAL_ICON_MAP, normKey)) {
    return BOSS_PROFIT_LOCAL_ICON_MAP[normKey]
  }
  return ''
}

/**
 * 返回按优先级排序、去重后的可用图标候选 URL 列表：
 * 1. 价格库 / 市集核价 / 本地传奇快照下发的 `item.icon`
 * 2. 主进程本地传奇快照备用 `item.fallbackIcon`
 * 3. 渲染侧本地通货 / Boss 碎片地图强辅静态 PNG
 */
export function resolveBossItemIconCandidates(item) {
  if (!item || typeof item !== 'object') return []
  const candidates = []
  const push = (url) => {
    const clean = String(url || '').trim()
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean)
    }
  }
  push(item.icon)
  push(item.fallbackIcon)
  push(resolveBossProfitLocalIcon(item))
  return candidates
}

/**
 * 选取首个未触发加载失败的图标 URL；若全部缺失或失败则返回空字符串（用于展示统一占位框）。
 */
export function resolveBossItemIcon(item, failedUrls = null) {
  const candidates = resolveBossItemIconCandidates(item)
  if (!candidates.length) return ''
  if (!failedUrls || typeof failedUrls.has !== 'function') {
    return candidates[0]
  }
  for (const url of candidates) {
    if (!failedUrls.has(url)) return url
  }
  return ''
}

/**
 * 解析 Boss 变体的主门票物品图标候选列表（多张碎片组成时取首张主门票）。
 */
export function resolveBossPrimaryTicketIconCandidates(bossRow) {
  if (!bossRow || typeof bossRow !== 'object') return []
  const primaryTicket = Array.isArray(bossRow.tickets) && bossRow.tickets.length > 0
    ? bossRow.tickets[0]
    : {
        icon: bossRow.primaryTicketIcon || '',
        fallbackIcon: bossRow.primaryTicketFallbackIcon || '',
        nameCn: bossRow.primaryTicketNameCn || '',
        nameEn: bossRow.primaryTicketNameEn || ''
      }
  return resolveBossItemIconCandidates(primaryTicket)
}

/**
 * 解析 Boss 变体当前应展示的主门票图标 URL；缺失或加载失败时返回空字符串用于统一占位框。
 */
export function resolveBossPrimaryTicketIcon(bossRow, failedUrls = null) {
  const candidates = resolveBossPrimaryTicketIconCandidates(bossRow)
  if (!candidates.length) return ''
  if (!failedUrls || typeof failedUrls.has !== 'function') {
    return candidates[0]
  }
  for (const url of candidates) {
    if (!failedUrls.has(url)) return url
  }
  return ''
}
