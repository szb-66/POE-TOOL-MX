import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOSS_PROFIT_CATALOG, flattenBossVariants } from '../shared/bossProfitCatalog.js'
import { STORY_AREA_CATALOG } from '../shared/storyAreaCatalog.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const DEFAULT_OUTPUT_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'itemSourceCatalog.json')
const TRANSLATIONS_PATH = path.join(ROOT_DIR, 'scripts', 'data', 'itemSourceTranslations.json')
const CN_CATALOG_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'catalog.json')
const EN_CATALOG_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'catalog.international.json')
const UNIQUE_DUST_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'uniqueDustCatalog.json')
const UNIQUE_ITEMS_CATALOG_PATH = path.join(ROOT_DIR, 'electron', 'assets', 'unique-items', 'catalog.json')
const CRAFTING_BASE_CN_PATH = path.join(ROOT_DIR, 'electron', 'assets', 'crafting-base-names-cn.json')
const CN_POE_UTILS_DATA_PATH = path.join(ROOT_DIR, 'node_modules', 'cn-poe-utils', 'dist', 'data', 'poe', 'data.json')
const MAP_TRACKER_CATALOG_PATH = path.join(ROOT_DIR, 'shared', 'mapTrackerAreaCatalog.js')

const WIKI_API_BASE = 'https://www.poewiki.net/w/api.php'
const POEDB_PAGES = [
  'Divination_Cards',
  'Atlas_of_Worlds',
  'Unique_item',
  'Map_Fragments',
  'Heist',
  'Delve',
  'Sanctum_league',
  'Ritual',
  'Expedition_league',
  'Blight',
  'Settlers_of_Kalguur',
  'Currency',
  'Delirium',
  'Scarab',
  'Essence',
  'Fossil',
  'Oil',
  'Catalyst'
]

const NORMAL_BASE_CLASS_IDS = new Set([
  'Amulet', 'Ring', 'Belt', 'Helmet', 'Body Armour', 'Gloves', 'Boots', 'Shield', 'Quiver',
  'Bow', 'Claw', 'Dagger', 'Rune Dagger', 'One Hand Axe', 'One Hand Mace', 'One Hand Sword',
  'Thrusting One Hand Sword', 'Sceptre', 'Staff', 'Warstaff', 'Two Hand Axe', 'Two Hand Mace',
  'Two Hand Sword', 'Wand', 'FishingRod', 'Jewel', 'AbyssJewel', 'UtilityFlask', 'LifeFlask',
  'ManaFlask', 'HybridFlask', 'Tincture'
])

const SPECIAL_BASE_TAG_HINTS = [
  'ritual base type',
  'experimented base type',
  'atlas base type',
  'abyss',
  'heist',
  'ritual',
  'delve',
  'blight',
  'sanctum',
  'expedition',
  'breach',
  'legion',
  'harvest',
  'settlers',
  'kalguur'
]

const MECHANIC_TEXT_PATTERNS = [
  [/Forbidden Sanctum|Sanctum|Lycia/i, '禁忌圣域'],
  [/Grand Heist|Curio Display|Blueprint|Heist/i, '劫盗'],
  [/Ritual/i, '仪式'],
  [/Azurite Mine|Delve|Aul|Kurgal|Ahuatotli/i, '掘矿'],
  [/Blighted|Blight-ravaged|Blight/i, '菌潮'],
  [/Expedition|Logbook|Olroth|Vorana|Medved|Uhtred|Gwennen|Rog|Tujen|Dannig/i, '先祖秘藏'],
  [/Breachlord|Breachstone|Breach/i, '裂隙'],
  [/Domain of Timeless Conflict|Legion/i, '军团'],
  [/Sacred Grove|Oshabi|Harvest/i, '庄园'],
  [/Immortal Syndicate|Safehouse|Mastermind|Catarina|Betrayal/i, '反叛'],
  [/Temple of Atzoatl|Vaal Omnitect|Incursion/i, '穿越'],
  [/Abyssal|Amanamu|Ulaman|Abyss/i, '深渊'],
  [/Menagerie|Farrul|Fenumus|Saqawal|Craiceann|Bestiary/i, '魔物猎人'],
  [/Simulacrum/i, '幻像异界'],
  [/Delirium|Kosis|Omniphobia/i, '惊悸迷雾'],
  [/Ultimatum|Trialmaster/i, '致命贪婪'],
  [/Kingsmarch|Kalguur|Black Knight|Admiral Valerius|Sasan|Settlers|Verisium|Starfall Crater/i, '君锋镇'],
  [/King in the Mists|Viridian Wildwood|Affliction/i, '迷雾之林'],
  [/Labyrinth|Izaro/i, '升华迷宫'],
  [/Harbinger|Beachhead/i, '先驱'],
  [/Synthesis|Venarius|Cortex|Distant Memory/i, '虚空忆境'],
  [/Apex of Sacrifice|Alluring Abyss|Atziri/i, '瓦尔女王'],
  [/Vaal Side Area/i, '瓦尔附属区域'],
  [/Vendor recipe/i, '商贩配方']
]

const CRITICAL_VALIDATION_SAMPLES = [
  'Mageblood',
  'Headhunter',
  'Original Sin',
  'Svalinn',
  'The Apothecary',
  'The Doctor',
  'Blizzard Crown',
  'Simplex Amulet',
  'Arborix',
  'Ashes of the Stars'
]

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

export function decodeWikiHtmlEntities(text = '') {
  let result = String(text || '')
  // 某些 Cargo 字段会被双重编码（例如 &amp;#039;），最多解两轮
  for (let round = 0; round < 2; round += 1) {
    const next = result
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) ? String.fromCodePoint(code) : _m
      })
      .replace(/&#0*(\d+);/g, (_m, dec) => {
        const code = Number.parseInt(dec, 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : _m
      })
      .replace(/&apos;/gi, "'")
      .replace(/&quot;/gi, '"')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&')
    if (next === result) break
    result = next
  }
  return result
}

/**
 * 精准剥离 MediaWiki hoverbox 里的 `.hoverbox__display` 隐藏弹窗，
 * 通过嵌套 <span> 深度计数避免正则误伤内层 span。
 */
export function stripWikiHoverboxDisplays(html = '') {
  const input = String(html || '')
  if (!input.includes('hoverbox__display')) return input

  let out = ''
  let pos = 0
  const startRe = /<span\b[^>]*class=(["'])[^"']*\bhoverbox__display\b[^"']*\1[^>]*>/gi

  while (pos < input.length) {
    startRe.lastIndex = pos
    const match = startRe.exec(input)
    if (!match) {
      out += input.slice(pos)
      break
    }
    out += input.slice(pos, match.index)

    let depth = 1
    let cursor = match.index + match[0].length
    const tagRe = /<\/?span\b[^>]*>/gi
    tagRe.lastIndex = cursor

    while (depth > 0) {
      const tagMatch = tagRe.exec(input)
      if (!tagMatch) {
        cursor = input.length
        break
      }
      if (tagMatch[0].startsWith('</')) {
        depth -= 1
      } else if (!tagMatch[0].endsWith('/>')) {
        depth += 1
      }
      cursor = tagMatch.index + tagMatch[0].length
    }
    pos = cursor
  }

  return out
}

export function cleanWikiMarkup(raw = '') {
  if (!raw) return ''
  let text = decodeWikiHtmlEntities(raw)
  text = stripWikiHoverboxDisplays(text)
  // 移除文件/图片链接 [[File:...]] / [[Image:...]]
  text = text.replace(/\[\[\s*(?:File|Image):[^\]]*\]\]/gi, '')
  // 清洗 [[Target|Label]] -> Label，[[Target]] -> Target（支持多次/嵌套残留）
  text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_m, _target, label) => label.trim())
  text = text.replace(/\[\[([^\]]+)\]\]/g, (_m, target) => target.replace(/^(?:Map|Category|Item):/i, '').trim())
  // 换行标签转为分隔符，再剥离全部剩余 HTML 标签
  text = text.replace(/<br\s*\/?>/gi, '；')
  text = text.replace(/<\/(?:p|div|li|tr)>/gi, '；')
  text = text.replace(/<[^>]+>/g, '')
  // 规范空白与标点
  text = text
    .replace(/\r?\n+/g, '；')
    .replace(/\s+/g, ' ')
    .replace(/\s*([.,;:!?])\s*/g, '$1 ')
    .replace(/\s*([；。])\s*/g, '$1')
    .replace(/\.\s*；/g, '。')
    .replace(/(?:；){2,}/g, '；')
    .replace(/^[；;,\s]+|[；;\s]+$/g, '')
    .trim()
  return text
}

export function parseCargoList(raw = '') {
  if (!raw) return []
  const decoded = decodeWikiHtmlEntities(raw)
  return [...new Set(
    decoded
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  )]
}

function normalizeLookupKey(value = '') {
  return String(value || '')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function uniqueStrings(list = []) {
  const out = []
  const seen = new Set()
  for (const item of list) {
    const val = String(item || '').trim()
    if (!val) continue
    const key = val.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(val)
  }
  return out
}

async function fetchTextWithRetry(url, { retries = 6, baseDelayMs = 450, timeoutMs = 25000, userAgent = 'PoEHelperItemSourceSync/1.0 (MediaWiki Cargo API client)' } = {}) {
  let lastError = null
  for (let attempt = 0; attempt < retries; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/json, text/html;q=0.9'
        }
      })
      if (response.status === 429 || response.status >= 500) {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url}`)
      }
      return await response.text()
    } catch (error) {
      lastError = error
      if (attempt < retries - 1) {
        const delay = baseDelayMs * Math.pow(1.7, attempt) + Math.floor(Math.random() * 220)
        await sleep(delay)
      }
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError || new Error(`Failed to fetch ${url}`)
}

async function cargoQuery(params, { throttleMs = 240, retries = 6 } = {}) {
  const url = `${WIKI_API_BASE}?${new URLSearchParams({
    action: 'cargoquery',
    format: 'json',
    ...params
  })}`
  let lastError = null
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const text = await fetchTextWithRetry(url, { retries: 3, baseDelayMs: 600, timeoutMs: 30000 })
      const trimmed = text.trim()
      if (trimmed.startsWith('<')) {
        throw new Error(`Wiki returned HTML instead of JSON (${trimmed.slice(0, 80)})`)
      }
      const json = JSON.parse(trimmed)
      if (json?.error) {
        throw new Error(`Cargo API error: ${JSON.stringify(json.error)}`)
      }
      if (throttleMs > 0) await sleep(throttleMs)
      return (json?.cargoquery || []).map((entry) => entry.title || {})
    } catch (error) {
      lastError = error
      if (attempt < retries - 1) {
        const delay = 800 * Math.pow(1.8, attempt) + Math.floor(Math.random() * 350)
        await sleep(delay)
      }
    }
  }
  throw lastError || new Error('Cargo query failed')
}

async function cargoQueryAll(params, { pageSize = 500, maxPages = 60, label = 'cargo' } = {}) {
  const rows = []
  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize
    const batch = await cargoQuery({
      ...params,
      limit: String(pageSize),
      offset: String(offset)
    })
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  console.log(`[itemSourceCatalog] Cargo ${label}: ${rows.length} rows`)
  return rows
}

function sqlQuote(value) {
  return `'${String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

async function cargoQueryByInValues({ tables, fields, column, values, batchSize = 50, label = 'batch' }) {
  const list = uniqueStrings(values)
  const rows = []
  for (let i = 0; i < list.length; i += batchSize) {
    const chunk = list.slice(i, i + batchSize)
    const where = `${column} IN (${chunk.map(sqlQuote).join(',')})`
    const batch = await cargoQuery({
      tables,
      fields,
      where,
      limit: '500'
    })
    rows.push(...batch)
  }
  console.log(`[itemSourceCatalog] Cargo ${label}: ${rows.length} rows (${list.length} keys)`)
  return rows
}

function extractPoedbRelativeLinks(html = '') {
  const map = new Map()
  const re = /<a\b[^>]*href="([^"#?:\/]+)"[^>]*>(?:<[^>]+>)*([^<]+)<\/a>/g
  let match
  while ((match = re.exec(html)) !== null) {
    const slug = match[1].trim()
    const text = decodeWikiHtmlEntities(match[2]).trim()
    if (!slug || !text || text.length > 100) continue
    if (!map.has(slug)) map.set(slug, text)
  }
  return map
}

function normalizePoedbCardRewardCn(text = '') {
  return String(text || '')
    .replace(/：\s*·\s*/g, '：')
    .replace(/:\s*·\s*/g, '：')
    .replace(/(\S):\s*(\d)/g, '$1：$2')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractPoedbDivCardRewards(html = '') {
  const map = new Map()
  const re = /href="([^"#?:\/]+)">([^<]+)<\/a><div><div class="property">[\s\S]*?<div class="explicitMod">([\s\S]*?)<\/div><\/div><\/div>/g
  let match
  while ((match = re.exec(html)) !== null) {
    const slug = match[1].trim()
    const name = decodeWikiHtmlEntities(match[2]).trim()
    const reward = decodeWikiHtmlEntities(
      match[3]
        .replace(/<br\s*\/?>/gi, ' · ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    if (slug && name && reward) {
      map.set(slug, { slug, name, reward })
    }
  }
  return map
}

function extractPoedbDirectCnName(html = '') {
  const itemNameMatch = html.match(/class="itemName[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
  if (itemNameMatch) {
    const txt = decodeWikiHtmlEntities(itemNameMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    if (/[\u3400-\u9fff]/u.test(txt) && txt.length <= 60) return txt
  }
  const ogMatch = html.match(/property="og:title"\s+content="([^"]+)"/i)
  if (ogMatch) {
    const txt = decodeWikiHtmlEntities(ogMatch[1]).trim()
    if (/[\u3400-\u9fff]/u.test(txt) && txt.length <= 60) return txt
  }
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i)
  if (titleMatch) {
    const txt = decodeWikiHtmlEntities(titleMatch[1]).split(' - ')[0].trim()
    if (/[\u3400-\u9fff]/u.test(txt) && txt.length <= 60) return txt
  }
  return ''
}

async function fetchPoedbDirectEntityNames(enNames = [], { concurrency = 4, delayMs = 150 } = {}) {
  const list = uniqueStrings(enNames)
  const resolved = new Map()
  if (!list.length) return resolved
  let cursor = 0
  async function worker() {
    while (cursor < list.length) {
      const en = list[cursor++]
      const slugs = [...new Set([
        en.replace(/ /g, '_'),
        en.replace(/['’]/g, '').replace(/ /g, '_'),
        en.replace(/[,'’"]/g, '').replace(/ /g, '_')
      ].filter(Boolean))]
      for (const slug of slugs) {
        try {
          const html = await fetchTextWithRetry(
            `https://poedb.tw/cn/${encodeURIComponent(slug)}`,
            { retries: 3, baseDelayMs: 450, timeoutMs: 15000, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PoeHelperSync/1.0' }
          )
          const cn = extractPoedbDirectCnName(html)
          if (cn) {
            resolved.set(normalizeLookupKey(en), { en, cn, source: `poedb:direct:${slug}` })
            break
          }
        } catch {
          // 404 或超时尝试下一个候选 slug
        }
        await sleep(100)
      }
      if (delayMs > 0) await sleep(delayMs)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()))
  return resolved
}

async function fetchPoedbBilingualPairs() {
  const pairs = new Map()
  const cardRewards = new Map()
  const fetchedSources = []
  for (const page of POEDB_PAGES) {
    const cnUrl = `https://poedb.tw/cn/${page}`
    const usUrl = `https://poedb.tw/us/${page}`
    try {
      const [cnHtml, usHtml] = await Promise.all([
        fetchTextWithRetry(cnUrl, { retries: 3, baseDelayMs: 400, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PoeHelperSync/1.0' }),
        fetchTextWithRetry(usUrl, { retries: 3, baseDelayMs: 400, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PoeHelperSync/1.0' })
      ])
      const cnLinks = extractPoedbRelativeLinks(cnHtml)
      const usLinks = extractPoedbRelativeLinks(usHtml)
      let matched = 0
      for (const [slug, enName] of usLinks.entries()) {
        const cnName = cnLinks.get(slug)
        if (!cnName || !/[\u3400-\u9fff]/u.test(cnName)) continue
        const key = normalizeLookupKey(enName)
        if (!key) continue
        if (!pairs.has(key)) {
          pairs.set(key, { cn: cnName, en: enName, source: `poedb:${page}` })
        }
        matched += 1
      }
      if (page === 'Divination_Cards') {
        const cnCards = extractPoedbDivCardRewards(cnHtml)
        const usCards = extractPoedbDivCardRewards(usHtml)
        for (const [slug, usInfo] of usCards.entries()) {
          const cnInfo = cnCards.get(slug)
          const rewardCn = normalizePoedbCardRewardCn(cnInfo?.reward || '')
          if (rewardCn && /[\u3400-\u9fff]/u.test(rewardCn)) {
            cardRewards.set(normalizeLookupKey(usInfo.name), rewardCn)
          }
        }
        console.log(`[itemSourceCatalog] PoEDB Divination_Cards 官译奖励: ${cardRewards.size}`)
      }
      fetchedSources.push({ url: cnUrl, sha256: sha256Text(cnHtml) })
      console.log(`[itemSourceCatalog] PoEDB ${page}: paired ${matched}`)
      await sleep(150)
    } catch (error) {
      console.warn(`[itemSourceCatalog] PoEDB ${page} 抓取失败（已降级使用本地词库）:`, error.message)
    }
  }
  return { pairs, cardRewards, fetchedSources }
}

function loadMapTrackerMapNames() {
  const map = new Map()
  if (!fs.existsSync(MAP_TRACKER_CATALOG_PATH)) return map
  const src = fs.readFileSync(MAP_TRACKER_CATALOG_PATH, 'utf8')
  const mapNamesMatch = src.match(/const MAP_NAMES = Object\.freeze\(\{([\s\S]*?)\}\)/)
  if (mapNamesMatch) {
    const pairRe = /"([^"]+)"\s*:\s*"([^"]+)"/g
    let m
    while ((m = pairRe.exec(mapNamesMatch[1])) !== null) {
      const camel = m[1].replace(/_+$/, '')
      const cn = m[2]
      const spaced = camel.replace(/([a-z])([A-Z])/g, '$1 $2')
      map.set(normalizeLookupKey(camel), cn)
      map.set(normalizeLookupKey(spaced), cn)
      map.set(normalizeLookupKey(`${spaced} Map`), cn)
    }
  }
  return map
}

function extractTrailingParenName(text = '') {
  const match = String(text || '').match(/[（(]([^）)]+)[）)]\s*$/)
  return match ? match[1].trim() : ''
}

/**
 * 从国服与国际服官方交易目录（catalog.json ↔ catalog.international.json）自动提取
 * 100% 官方权威国服简体地图/区域与通货/命运卡名称映射：
 * 1. 按数字地图 ID 精确对齐的 145 张异界地图（blighted / uberblighted / scrying_orb）；
 * 2. 按索引精确对齐的 31 张传奇地图（category='map' && unique && discriminator='map'）；
 * 3. currencyLabels 中按官方 ID 对齐的特殊地图/区域（如 Vaal Temple Map -> 瓦尔密殿、Simulacrum -> 梦魇拟像）。
 */
export function loadOfficialCatalogAreaNames({
  cnCatalogPath = CN_CATALOG_PATH,
  enCatalogPath = EN_CATALOG_PATH
} = {}) {
  const map = new Map()
  if (!fs.existsSync(cnCatalogPath) || !fs.existsSync(enCatalogPath)) return map

  const cnCatalog = JSON.parse(fs.readFileSync(cnCatalogPath, 'utf8'))
  const enCatalog = JSON.parse(fs.readFileSync(enCatalogPath, 'utf8'))

  const register = (en, cn, source) => {
    const enVal = String(en || '').trim()
    const cnVal = String(cn || '').trim()
    if (!enVal || !cnVal || !/[\u3400-\u9fff]/u.test(cnVal)) return
    const key = normalizeLookupKey(enVal)
    if (!key || map.has(key)) return
    map.set(key, { en: enVal, cn: cnVal, source })
  }

  // 1. 按官方数字 ID 精确对齐异界地图（菌潮地图 / 菌潮灭绝地图 / 占卜球）
  const cnByNumericId = new Map()
  const enByNumericId = new Map()
  const MAP_ID_DISCRIMINATORS = new Set(['blighted', 'uberblighted', 'scrying_orb'])
  for (const item of cnCatalog.items || []) {
    if (!MAP_ID_DISCRIMINATORS.has(item.discriminator) || !/^\d+$/.test(String(item.name || ''))) continue
    const cnName = extractTrailingParenName(item.text)
    if (cnName && !cnByNumericId.has(item.name)) cnByNumericId.set(item.name, cnName)
  }
  for (const item of enCatalog.items || []) {
    if (!MAP_ID_DISCRIMINATORS.has(item.discriminator) || !/^\d+$/.test(String(item.name || ''))) continue
    const enName = extractTrailingParenName(item.text)
    if (enName && !enByNumericId.has(item.name)) enByNumericId.set(item.name, enName)
  }
  for (const [id, enName] of enByNumericId.entries()) {
    const cnName = cnByNumericId.get(id)
    if (cnName) register(enName, cnName, `catalog.json#${id}`)
  }

  // 2. 按官方顺序对齐传奇地图（category='map' && unique && discriminator='map'）
  const cnUniqueMaps = (cnCatalog.items || []).filter((i) => i.category === 'map' && i.unique && i.discriminator === 'map')
  const enUniqueMaps = (enCatalog.items || []).filter((i) => i.category === 'map' && i.unique && i.discriminator === 'map')
  if (cnUniqueMaps.length > 0 && cnUniqueMaps.length === enUniqueMaps.length) {
    for (let i = 0; i < cnUniqueMaps.length; i += 1) {
      const enName = String(enUniqueMaps[i].name || '').trim()
      const cnName = String(cnUniqueMaps[i].name || '').trim()
      if (enName && cnName) register(enName, cnName, 'catalog.json#unique-map')
    }
  }

  // 3. 官方 currencyLabels 中的特定地图/特殊区域（如 Vaal Temple Map / Simulacrum）
  const cnCur = cnCatalog.currencyLabels || {}
  const enCur = enCatalog.currencyLabels || {}
  if (enCur['vaal-temple-map'] && cnCur['vaal-temple-map']) {
    register('Vaal Temple', String(cnCur['vaal-temple-map']).replace(/地图$/, '').trim(), 'catalog.json#currencyLabels:vaal-temple-map')
  }
  if (enCur.simulacrum && cnCur.simulacrum) {
    register('Simulacrum', String(cnCur.simulacrum).trim(), 'catalog.json#currencyLabels:simulacrum')
  }

  return map
}

function loadOfficialCatalogBilingualItems({
  cnCatalogPath = CN_CATALOG_PATH,
  enCatalogPath = EN_CATALOG_PATH
} = {}) {
  const pairs = []
  if (!fs.existsSync(cnCatalogPath) || !fs.existsSync(enCatalogPath)) return pairs
  const cnCatalog = JSON.parse(fs.readFileSync(cnCatalogPath, 'utf8'))
  const enCatalog = JSON.parse(fs.readFileSync(enCatalogPath, 'utf8'))

  // 1. currencyLabels（通货 / 命运卡 / 圣甲虫 / 裂隙石 / 邀请 / 精华 / 化石 / 圣油等 1251 项官方 ID 对齐）
  const cnCur = cnCatalog.currencyLabels || {}
  const enCur = enCatalog.currencyLabels || {}
  for (const [id, enVal] of Object.entries(enCur)) {
    const cnVal = cnCur[id]
    if (!enVal || !cnVal || !/[\u3400-\u9fff]/u.test(cnVal)) continue
    pairs.push({ en: String(enVal).trim(), cn: String(cnVal).trim() })
  }

  // 2. 传奇地图官方名（31 项）
  const cnUniqueMaps = (cnCatalog.items || []).filter((i) => i.category === 'map' && i.unique && i.discriminator === 'map')
  const enUniqueMaps = (enCatalog.items || []).filter((i) => i.category === 'map' && i.unique && i.discriminator === 'map')
  if (cnUniqueMaps.length > 0 && cnUniqueMaps.length === enUniqueMaps.length) {
    for (let i = 0; i < cnUniqueMaps.length; i += 1) {
      const enVal = String(enUniqueMaps[i].name || '').trim()
      const cnVal = String(cnUniqueMaps[i].name || '').trim()
      if (enVal && cnVal && /[\u3400-\u9fff]/u.test(cnVal)) {
        pairs.push({ en: enVal, cn: cnVal })
      }
    }
  }

  return pairs
}

function loadTranslationSources(poedbPairs = new Map(), poedbCardRewards = new Map()) {
  const staticTrans = JSON.parse(fs.readFileSync(TRANSLATIONS_PATH, 'utf8'))

  const itemEnToCn = new Map()
  const itemAliasesByEn = new Map()
  const bossEnToCn = new Map()
  const areaEnToCn = new Map()
  const mechanicEnToCn = new Map()
  const cardRewardsByEn = new Map()
  const recipeNotesByEn = new Map()

  const addAlias = (en, cn) => {
    const key = normalizeLookupKey(en)
    const val = String(cn || '').trim()
    if (!key || !val || !/[\u3400-\u9fff]/u.test(val)) return
    let set = itemAliasesByEn.get(key)
    if (!set) {
      set = new Set()
      itemAliasesByEn.set(key, set)
    }
    set.add(val)
  }

  const registerItem = (en, cn, { priority = false } = {}) => {
    const key = normalizeLookupKey(en)
    const val = String(cn || '').trim()
    if (!key || !val || !/[\u3400-\u9fff]/u.test(val)) return
    if (priority || !itemEnToCn.has(key)) {
      itemEnToCn.set(key, val)
    }
    addAlias(en, val)
  }

  const registerBoss = (en, cn, { priority = false } = {}) => {
    const key = normalizeLookupKey(en)
    const val = String(cn || '').trim()
    if (!key || !val || !/[\u3400-\u9fff]/u.test(val)) return
    if (priority || !bossEnToCn.has(key)) bossEnToCn.set(key, val)
  }

  const registerArea = (en, cn, { priority = false } = {}) => {
    const key = normalizeLookupKey(en)
    const val = String(cn || '').trim()
    if (!key || !val || !/[\u3400-\u9fff]/u.test(val)) return
    if (priority || !areaEnToCn.has(key)) areaEnToCn.set(key, val)
  }

  // 1. 最高优先级：Boss 利润目录 + 官方交易目录（currencyLabels / 传奇地图）+ uniqueDustCatalog + crafting-base-names-cn
  for (const variant of flattenBossVariants(BOSS_PROFIT_CATALOG)) {
    registerBoss(variant.bossNameEn, variant.bossNameCn, { priority: true })
    for (const item of [...(variant.tickets || []), ...(variant.drops || [])]) {
      registerItem(item.nameEn, item.nameCn, { priority: true })
      if (item.baseTypeEn && item.baseTypeCn) {
        registerItem(item.baseTypeEn, item.baseTypeCn)
      }
    }
  }

  for (const { en, cn } of loadOfficialCatalogBilingualItems()) {
    registerItem(en, cn, { priority: true })
  }

  if (fs.existsSync(UNIQUE_DUST_PATH)) {
    const dust = JSON.parse(fs.readFileSync(UNIQUE_DUST_PATH, 'utf8'))
    for (const entry of dust.items || []) {
      registerItem(entry.en, entry.cn, { priority: true })
    }
  }

  if (fs.existsSync(CRAFTING_BASE_CN_PATH)) {
    const bases = JSON.parse(fs.readFileSync(CRAFTING_BASE_CN_PATH, 'utf8'))
    for (const [en, cn] of Object.entries(bases.byEnName || {})) {
      registerItem(en, cn, { priority: true })
    }
  }

  if (fs.existsSync(UNIQUE_ITEMS_CATALOG_PATH)) {
    const uniq = JSON.parse(fs.readFileSync(UNIQUE_ITEMS_CATALOG_PATH, 'utf8'))
    for (const entry of uniq.items || []) {
      if (entry.englishSlug && entry.name) {
        registerItem(entry.englishSlug.replace(/_/g, ' '), entry.name)
      }
    }
  }

  // 2. cn-poe-utils 双语数据
  if (fs.existsSync(CN_POE_UTILS_DATA_PATH)) {
    const poeData = JSON.parse(fs.readFileSync(CN_POE_UTILS_DATA_PATH, 'utf8'))
    const baseSections = [
      'amulets', 'belts', 'bodyArmours', 'boots', 'flasks', 'gloves', 'helmets',
      'jewels', 'quivers', 'rings', 'shields', 'tattoos', 'tinctures', 'weapons',
      'gemSkills', 'transfiguredSkills', 'hybridSkills', 'indexableSupports', 'ascendant'
    ]
    for (const sec of baseSections) {
      for (const row of poeData[sec] || []) {
        if (row?.en && row?.zh) registerItem(row.en, row.zh)
        for (const u of row?.uniques || []) {
          if (u?.en && u?.zh) registerItem(u.en, u.zh)
        }
      }
    }
  }

  // 3. 区域译名严格按国服官方权威优先级注册（高优先级绝不被后续来源覆盖）：
  //    3.1 最高优先级：国服官方交易目录（catalog.json ↔ catalog.international.json）自动提取的异界/传奇地图
  for (const { en, cn } of loadOfficialCatalogAreaNames().values()) {
    registerArea(en, cn, { priority: true })
    registerArea(`${en} Map`, cn, { priority: true })
    if (/^The\s+/i.test(en)) {
      registerArea(en.replace(/^The\s+/i, ''), cn, { priority: true })
    }
  }

  //    3.2 次高优先级：已核准国服剧情区域目录（STORY_AREA_CATALOG，不覆盖官方异界/传奇地图）
  for (const area of STORY_AREA_CATALOG) {
    registerArea(area.id, area.name)
    registerArea(area.enName, area.name)
    for (const alias of area.aliases || []) {
      if (!/[\u3400-\u9fff]/u.test(alias)) registerArea(alias, area.name)
    }
  }

  //    3.3 已核准国服地图追踪目录（T17 梦魇地图与塑界守卫图等，绝不覆盖 catalog.json / STORY_AREA_CATALOG）
  for (const [enKey, cn] of loadMapTrackerMapNames().entries()) {
    if (!areaEnToCn.has(enKey)) {
      areaEnToCn.set(enKey, cn)
    }
  }

  // 4. PoEDB 实时双语配对（优先级高于静态兜底译表，但绝不覆盖 BOSS_PROFIT_CATALOG 与仓库国服官方词库）
  for (const [key, { en, cn }] of poedbPairs.entries()) {
    registerItem(en, cn)
    registerBoss(en, cn)
    registerArea(en, cn)
    if (en.endsWith(' Map')) {
      registerArea(en.slice(0, -4), cn.replace(/地图$/, ''))
    }
    void key
  }
  for (const [key, rewardCn] of poedbCardRewards.entries()) {
    if (key && rewardCn && /[\u3400-\u9fff]/u.test(rewardCn)) {
      cardRewardsByEn.set(key, rewardCn)
    }
  }

  // 5. 静态译表兜底（机制 / Boss / 物品 / 区域 / 命运卡官译奖励 / 配方说明 / 常用别名，绝不覆盖上述国服官方源与 PoEDB）
  for (const [en, cn] of Object.entries(staticTrans.mechanics || {})) {
    mechanicEnToCn.set(normalizeLookupKey(en), cn)
  }
  for (const [en, cn] of Object.entries(staticTrans.bosses || {})) {
    registerBoss(en, cn)
  }
  for (const [en, cn] of Object.entries(staticTrans.items || {})) {
    registerItem(en, cn)
  }
  for (const [en, cn] of Object.entries(staticTrans.areas || {})) {
    registerArea(en, cn)
  }
  for (const [en, rewardCn] of Object.entries(staticTrans.cardRewards || {})) {
    const key = normalizeLookupKey(en)
    const val = normalizePoedbCardRewardCn(rewardCn)
    if (key && val && /[\u3400-\u9fff]/u.test(val) && !cardRewardsByEn.has(key)) {
      cardRewardsByEn.set(key, val)
    }
  }
  for (const [en, cn] of Object.entries(staticTrans.recipeNotes || {})) {
    const key = normalizeLookupKey(en)
    const val = String(cn || '').trim()
    if (key && val && /[\u3400-\u9fff]/u.test(val)) {
      recipeNotesByEn.set(key, val)
    }
  }
  for (const [en, aliases] of Object.entries(staticTrans.itemAliases || {})) {
    for (const alias of aliases || []) addAlias(en, alias)
  }

  // 6. 校验国服官方交易目录（若存在多个别名，优先选出现在国服官方目录里的名称为主中文名）
  const cnOfficialNames = new Set()
  if (fs.existsSync(CN_CATALOG_PATH)) {
    const cnCatalog = JSON.parse(fs.readFileSync(CN_CATALOG_PATH, 'utf8'))
    for (const item of cnCatalog.items || []) {
      if (item.name) cnOfficialNames.add(String(item.name).trim())
      if (item.baseType) cnOfficialNames.add(String(item.baseType).trim())
    }
    for (const cnLabel of Object.values(cnCatalog.currencyLabels || {})) {
      if (cnLabel) cnOfficialNames.add(String(cnLabel).trim())
    }
  }

  return {
    itemEnToCn,
    itemAliasesByEn,
    bossEnToCn,
    areaEnToCn,
    mechanicEnToCn,
    cardRewardsByEn,
    recipeNotesByEn,
    cnOfficialNames
  }
}

const CARD_REWARD_GENERIC_NOUNS = Object.freeze({
  item: '物品',
  weapon: '武器',
  'body armour': '胸甲',
  armour: '护甲',
  helmet: '头盔',
  gloves: '手套',
  boots: '长靴',
  shield: '盾牌',
  quiver: '箭袋',
  bow: '弓',
  claw: '爪',
  dagger: '匕首',
  wand: '法杖',
  staff: '长杖',
  sceptre: '短杖',
  ring: '戒指',
  amulet: '护身符',
  belt: '腰带',
  jewellery: '饰品',
  jewel: '珠宝',
  'cluster jewel': '星团珠宝',
  'abyss jewel': '深渊珠宝',
  'timeless jewel': '永恒珠宝',
  flask: '药剂',
  'utility flask': '功能药剂',
  'unique flask': '传奇药剂',
  map: '地图',
  'unique map': '传奇地图',
  'blighted map': '菌潮地图',
  'shaper guardian map': '塑界守卫地图',
  'elder guardian map': '裂界守卫地图',
  'talisman': '魔符',
  'delirium orb': '惊悸迷雾宝珠',
  'support gem': '辅助宝石',
  'skill gem': '技能宝石',
  'awakened support gem': '觉醒辅助宝石',
  'exceptional support gem': '卓越辅助宝石',
  'transfigured gem': '改造宝石',
  'vaal skill gem': '瓦尔技能宝石',
  'trap gem': '陷阱宝石',
  'mine gem': '地雷宝石',
  'aura gem': '光环宝石',
  'curse gem': '诅咒宝石',
  'guard gem': '护卫宝石',
  'movement gem': '位移宝石',
  'minion gem': '召唤生物宝石',
  'golem gem': '魔像宝石',
  'divination card': '命运卡',
  'scarab': '圣甲虫',
  'essence': '精华',
  'fossil': '化石',
  'currency': '通货',
  'fragment': '碎片',
  'prophecy': '预言',
  'disabled': '已停用',
  'delve item': '掘矿物品',
  'bestiary item': '魔物猎人物品',
  'synthesis item': '虚空忆境物品',
  'experimented item': '劫盗实验底材',
  'fishing item': '钓鱼物品',
  'farrul item': '法瑞尔物品',
  'doedre item': '德瑞物品',
  'shavronne item': '薛朗物品',
  'maligaro item': '马雷葛萝物品',
  'atziri item': '阿兹里物品',
  'breach item': '裂隙物品',
  'incursion item': '穿越物品',
  'legion item': '军团物品',
  'heist item': '劫盗物品',
  'harbinger item': '先驱物品',
  'perandus item': '普兰德斯物品',
  'beyond item': '超越物品',
  'abyss item': '深渊物品',
  'nemesis item': '复仇物品',
  'metamorph item': '灾变物品',
  'chayula item': '夏乌拉物品',
  'maven item': '贤主物品',
  'lioneye item': '狮眼物品',
  'rigwald item': '瑞佛物品',
  'replica item': '仿品传奇',
  'league-specific item': '赛季限定物品',
  'originator incarnation item': '起源化形物品',
  'gem': '技能宝石',
  'vaal gem': '瓦尔技能宝石',
  'spell gem': '法术宝石',
  'chaos gem': '混沌宝石',
  'transfigured golem gem': '改造魔像宝石',
  'awakened exceptional gem': '觉醒卓越辅助宝石',
  'empower': '赋予',
  'enhance': '增幅',
  'enlighten': '启蒙',
  'axe': '斧',
  'sword': '剑',
  'one-hand weapon': '单手武器',
  'two-hand weapon': '双手武器',
  'oil': '圣油',
  'blueprint': '蓝图',
  'relic': '圣物',
  'astrolabe': '星盘',
  'synthesis map': '虚空忆境地图',
  'uber elder fragment': '终极裂界者碎片',
  'uber pinnacle fragment': '至高巅峰碎片',
  'shrieking essence': '尖啸精华',
  'deafening essence': '破空精华',
  'quality currency': '品质通货',
  'vendor refresh currency': '商贩刷新通货',
  'journey tattoo': '旅程纹身',
  'vaal aspect': '瓦尔之相',
  'incarnation echo': '化形回响'
})

const CARD_REWARD_MODIFIERS = Object.freeze({
  corrupted: '已腐化',
  'twice corrupted': '双重腐化',
  'unidentified corrupted': '未鉴定已腐化',
  fractured: '分裂',
  synthesised: '忆境基底',
  'shaper item': '塑界之物',
  'elder item': '裂界之物',
  'hunter item': '狩猎者之物',
  'warlord item': '督军之物',
  'crusader item': '圣战者之物',
  'redeemer item': '救赎者之物',
  'shaper + elder item': '塑界 + 裂界物品',
  'shaper + hunter item': '塑界 + 狩猎者物品',
  'double-influenced item': '双势力物品',
  'influenced item': '势力物品',
  'elevated item': '尊崇物品',
  'double-veiled item': '双加密物品',
  foulborn: '秽生',
  'fully revealed': '完全揭示',
  primordial: '起源',
  'three-implicit': '三基底词缀',
  'corrupted blood cannot be inflicted on you': '免疫腐化之血'
})

function lookupCardRewardItemCn(rawName, dict) {
  const name = String(rawName || '').trim()
  if (!name) return ''
  const direct = translateItemName(name, dict).cn
  if (direct) return direct
  // 兼容 Wiki 描述省略冠词 "The " 的情况（如 Torrent's Reclamation -> The Torrent's Reclamation）
  if (!/^the\s+/i.test(name)) {
    const withThe = translateItemName(`The ${name}`, dict).cn
    if (withThe) return withThe
  }
  // 兼容去掉末尾复数 s（如 Delirium Orbs / Fossils）
  const generic = CARD_REWARD_GENERIC_NOUNS[normalizeLookupKey(name)]
  if (generic) return generic
  return ''
}

function translateCardRewardClause(clause, dict, isPrimary) {
  const raw = String(clause || '').trim()
  if (!raw) return ''
  // 规范 Wiki cleanWikiMarkup 在逗号后补的空格（如 "1, 500x" -> "1,500x"）
  const norm = raw.replace(/(\d),\s+(?=\d)/g, '$1,')

  if (!isPrimary) {
    const exactMod = CARD_REWARD_MODIFIERS[normalizeLookupKey(norm)]
    if (exactMod) return exactMod
    const ilvl = norm.match(/^Item Level:\s*(\d+)$/i)
    if (ilvl) return `物品等级 ${ilvl[1]}`
    const qual = norm.match(/^Quality:\s*(\+\d+(?:-\d+)?%)$/i)
    if (qual) return `品质 ${qual[1]}`
    const tier = norm.match(/^Map Tier:\s*(\d+)$/i)
    if (tier) return `T${tier[1]} 地图`
    const areaLvl = norm.match(/^Area Level:\s*(\d+)$/i)
    if (areaLvl) return `区域等级 ${areaLvl[1]}`
    const delir = norm.match(/^Delirium:\s*(\d+%)$/i)
    if (delir) return `惊悸迷雾 ${delir[1]}`
    const mods = norm.match(/^Modifiers:\s*(\d+)$/i)
    if (mods) return `${mods[1]} 条词缀`
    const impl = norm.match(/^(\d+(?:-\d+)?)\s+Implicit$/i)
    if (impl) return `${impl[1]} 条基底词缀`
    return norm
  }

  // 主奖励条：优先完整精确匹配
  const direct = lookupCardRewardItemCn(norm, dict)
  if (direct) return direct

  // 数量前缀：如 "3x Exalted Orb" / "1,500x Vivid Crystallised Lifeforce"
  const qtyMatch = norm.match(/^([\d,]+)x\s+(.+)$/i)
  if (qtyMatch) {
    const itemCn = lookupCardRewardItemCn(qtyMatch[2], dict)
    if (itemCn) return `${qtyMatch[1]}× ${itemCn}`
  }

  // 宝石等级前缀：如 "Level 21 Vaal Cold Snap" / "Level 4 Exceptional Support Gem"
  const lvlMatch = norm.match(/^Level\s+(\d+)\s+(.+)$/i)
  if (lvlMatch) {
    const gemCn = lookupCardRewardItemCn(lvlMatch[2], dict)
    if (gemCn) return `${lvlMatch[1]}级 ${gemCn}`
  }

  // 五连/六连底材前缀：如 "Six-Link Harbinger Bow" / "Six-Linked Body Armour" / "Five-Link Staff"
  const linkMatch = norm.match(/^(Five|Six)-Link(?:ed)?\s+(.+)$/i)
  if (linkMatch) {
    const baseCn = lookupCardRewardItemCn(linkMatch[2], dict)
    if (baseCn) return `${linkMatch[1].toLowerCase() === 'five' ? '五连' : '六连'} ${baseCn}`
  }

  return norm
}

export function localizeCardRewardText(rawRewardText = '', dict = null, cardEnName = '') {
  if (cardEnName && dict?.cardRewardsByEn) {
    const official = dict.cardRewardsByEn.get(normalizeLookupKey(cardEnName))
    if (official) return official
  }
  const text = String(rawRewardText || '').trim()
  if (!text || !dict) return ''
  const parts = text.split('；').map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return ''
  const translated = parts.map((part, idx) => translateCardRewardClause(part, dict, idx === 0))
  const joined = translated.join(' · ')
  return /[\u3400-\u9fff]/u.test(joined) ? joined : ''
}

export function translateRecipeNote(rawNote = '', dict = null) {
  const text = String(rawNote || '').trim()
  if (!text) return ''
  if (/[\u3400-\u9fff]/u.test(text) && !/[A-Za-z]{3,}/.test(text)) return text
  const key = normalizeLookupKey(text)
  const exact = dict?.recipeNotesByEn?.get(key)
  if (exact) return exact
  const itemCn = dict ? translateItemName(text, dict).cn : ''
  if (itemCn) return itemCn
  if (/corruption transformation/i.test(text)) return '腐化转化'
  if (/only available in permanent leagues/i.test(text)) return '仅在永久区可获取'
  if (/corrupted items can not be used|corrupted items cannot be used/i.test(text)) return '不可使用已腐化物品'
  if (/place the pieces.*correct order/i.test(text)) return '在背包或仓库中按正确顺序摆放碎片自动合成'
  return ''
}

const DELVE_BIOME_CN = Object.freeze({
  'fungal caverns': '真菌洞窟',
  'abyssal depths': '深渊深处',
  mines: '矿井',
  'sulphur vents': '硫磺蚀岸',
  'petrified forest': '石化森林',
  'magma fissure': '岩浆裂隙',
  'frozen hollow': '寒冰洞穴'
})

const TEMPLE_ROOM_CN = Object.freeze({
  'toxic grove': '剧毒林地',
  'defense research lab': '防御研究室',
  'hybridisation chamber': '杂交室',
  'conduit of lightning': '引雷管道',
  'crucible of flame': '烈焰熔炉',
  'sanctum of immortality': '不朽圣所',
  'glittering halls': '闪耀大厅',
  'museum of artefacts': '古器博物馆',
  'locus of corruption': '腐化大厅'
})

const STRONGBOX_CN = Object.freeze({
  "armourer's": '护甲匠保险箱',
  "cartographer's": '制图师保险箱',
  "jeweller's": '珠宝匠保险箱',
  "gemcutter's": '宝石匠保险箱',
  "arcanist's": '奥术师保险箱',
  "artisan's": '工匠保险箱',
  "diviner's": '占卜师保险箱'
})

const SAFEHOUSE_BRANCH_CN = Object.freeze({
  transportation: '运输',
  fortification: '防卫',
  research: '研究',
  intervention: '调停'
})

const SANCTUM_RELIC_CN = Object.freeze({
  'the original scripture': '原初经书',
  'the power and the promise': '力量与誓言',
  'the chains of castigation': '苦刑之链',
  'the second sacrament': '第二圣誓',
  'the blood of innocence': '纯净之血'
})

const LEGION_FACTION_CN = Object.freeze({
  eternal: '永恒帝国',
  karui: '卡鲁',
  maraketh: '马拉克斯',
  templar: '圣堂武僧',
  vaal: '瓦尔'
})

const UBER_BOSS_CN = Object.freeze({
  'uber atziri': '终极瓦尔女王',
  'uber exarch': '终极焚界者',
  'uber searing exarch': '终极焚界者',
  'uber eater': '终极灭界者',
  'uber eater of worlds': '终极灭界者',
  'uber maven': '终极贤主',
  'uber shaper': '终极塑界者',
  'uber elder': '终极裂界者',
  'uber uber elder': '终极裂界者（85级）',
  'uber sirus': '终极希鲁斯',
  'uber venarius': '终极维纳留斯',
  'uber cortex': '终极脑层',
  'uber incarnation of dread': '终极惊怖化形',
  'uber dread': '终极惊怖化形',
  'uber incarnation of fear': '终极畏惧化形',
  'uber fear': '终极畏惧化形',
  'uber incarnation of neglect': '终极漠视化形',
  'uber neglect': '终极漠视化形'
})

function extractDelveBiomesCn(text = '') {
  const hits = []
  const low = String(text || '').toLowerCase()
  for (const [en, cn] of Object.entries(DELVE_BIOME_CN)) {
    if (low.includes(en) && !hits.includes(cn)) hits.push(cn)
  }
  return hits
}

/**
 * 将 PoE Wiki 英文 `drop_text` 规范提取为简明中文限制条件说明（`noteCn`）。
 * - 高价值限制条件（圣域圣物/区域等级、无法机会石点出、T16+ 仪式、大劫案陈列柜、终极难度限定、腐化/双腐化限定等）转为中文；
 * - 已被结构化 Boss/区域/配方/仿品/遗产完整覆盖的重复废话直接省略返回空字符串；
 * - 绝不直接透传未翻译英文段落。
 */
export function extractDropNoteCn(rawDropText = '', ctx = {}) {
  const text = String(rawDropText || '').trim()
  if (!text) return ''
  const low = text.toLowerCase()
  const hasStructuredBoss = (ctx.dropBosses?.length || 0) > 0
  const hasStructuredArea = (ctx.dropAreas?.length || 0) > 0
  const isLegacy = ctx.dropEnabled === false || ctx.legacy === true
  const isReplica = Boolean(ctx.replica)
  const entityType = ctx.entityType || ctx.type || ''

  // 1. 纯冗余遗产/停产说明直接省略（界面已有遗产标签与横幅）
  if (isLegacy && /is drop disabled\.?\s*it can be acquired from existing owners|only be obtained in permanent leagues through trading/i.test(text)) {
    return ''
  }
  if (/is drop disabled in the core game, but can drop in ruthless mode/i.test(text)) {
    return '常规模式已停产，仅无情模式掉落'
  }
  if (/guaranteed drop from hillock in ruthless mode/i.test(text)) {
    return '仅无情模式西拉克必掉（常规模式已停产）'
  }
  if (/only in ruthless mode/i.test(text)) {
    return '仅无情模式高阶惊悸迷雾掉落'
  }
  if (/only be acquired in permanent leagues by combining pieces/i.test(text)) {
    return '仅可在永久区通过先驱者碎片拼合获得'
  }
  if (/existing map item are non-functional in permanent leagues/i.test(text)) {
    return '仅可作为异界异常区域遭遇（永久区旧地图物品已失效）'
  }

  // 2. 纯冗余仿品/大劫案实验底材/星团珠宝/商贩配方说明省略
  if (isReplica && /^replicas? can be obtained from (?:the )?curio displays? in the final reward rooms of any grand heist\.?$/i.test(text)) {
    return ''
  }
  if (entityType === 'special_base' && /^experimented base types can be obtained from curio displays in the final reward rooms of any grand heists?\.?/i.test(text)) {
    return ''
  }
  if (/^(?:large|medium|small) cluster jewel drops from a delirium encounter\.?$/i.test(text)) {
    return ''
  }
  if (/^(?:this item can only be acquired from a vendor recipe|can only be obtained (?:from|via) a? ?vendor recipe|item can only be acquired through vendor recipes|.+ is a vendor recipe item|.+ can only be obtained with the following vendor recipe)\.?$/i.test(text)) {
    return (ctx.recipes?.length || 0) > 0 ? '' : '仅可通过商贩配方合成获取'
  }

  // 3. 禁忌圣域（原初经书等圣物/区域等级条件）
  for (const [relicEn, relicCn] of Object.entries(SANCTUM_RELIC_CN)) {
    if (low.includes(relicEn)) {
      const lv = text.match(/level\s+(\d+\+?)\s+forbidden tome/i)?.[1]
      if (lv) {
        const lvText = lv.endsWith('+') ? lv : `${lv}+`
        return `仅在区域等级 ${lvText} 禁忌圣域携带「${relicCn}」击杀掉落`
      }
      return `需在禁忌圣域携带「${relicCn}」击杀掉落`
    }
  }
  const sanctumLv = text.match(/in a sanctum of area level (\d+\+?)/i)
  if (sanctumLv) {
    return `需区域等级 ${sanctumLv[1]} 禁忌圣域击杀掉落`
  }
  if (/offered as a reward in the forbidden sanctum/i.test(text)) {
    return '禁忌圣域通关奖励池随机提供'
  }

  // 4. 机会石限制 / 腐化变黄与双腐化限制
  if (/^cannot be chanced\.?$/i.test(text) || /technically cannot be chanced/i.test(text)) {
    return '无法使用机会石点出'
  }
  if (/cannot be obtained outside of its unique form/i.test(text)) {
    return '无法通过腐化变黄获得非传奇形态'
  }
  if (/double corrupting sacrificial garb/i.test(text)) {
    return '仅在阿佐亚特神庙「腐化大厅」祭坛双腐化祭礼束衣获得'
  }
  if (/vendoring 5 bricked rare/i.test(text)) {
    return '需将 5 件腐化变黄的对应传奇出售给商贩换取'
  }
  if (/by bricking (?:a|an) .+ through corruption/i.test(text)) {
    return '需将对应传奇装备腐化变黄（瓦坏）获得'
  }
  if (/corrupted normal item as a corruption outcome/i.test(text)) {
    return '仅通过腐化对应物品转化获得（已腐化普通物品）'
  }
  if (/corrupt at least five unique prismatic jewels/i.test(text)) {
    return '需将 5 颗腐化变黄的传奇三相珠宝出售给商贩换取未腐化稀有底材'
  }

  // 5. 仪式条件
  if (/rituals in maps with area level 83 or higher/i.test(text)) {
    return /king in the mists/i.test(text)
      ? '仅在 T16+（区域等级 83+）仪式获取，也可由迷雾之王掉落'
      : '仅在 T16+（区域等级 83+）仪式获取'
  }
  if (/rituals in campaign areas\. cannot be obtained in maps/i.test(text)) {
    return '仅在剧情区域仪式获取（异界地图不产出）'
  }
  if (/nameless rituals/i.test(text)) {
    return '无名仪式保底奖励之一，其他仪式极低概率出现'
  }
  if (/exclusive as a reward from rituals/i.test(text) || /^available as a reward from rituals\.?$/i.test(text) || /^can (?:be obtained from|appear as a reward in) rituals?\.?$/i.test(text)) {
    return '仪式玩法奖励池产出'
  }
  if (/can be obtained from rituals\.\s*can also drop from the king in the mists/i.test(text)) {
    return '仪式奖励池产出，也可由迷雾之王掉落'
  }
  if (/created from using a ritual vessel on a completed ritual altar/i.test(text)) {
    return '对已完成的仪式祭坛使用仪式器皿生成'
  }
  if (/combining 100 ritual splinters/i.test(text)) {
    return '由 100 个仪式裂片自动合成'
  }

  // 6. 大劫案陈列柜 / 劫盗任务契约 / 传奇契约
  if (/curio displays? in the final reward rooms of any grand heist/i.test(text)) {
    return '大劫案最终奇珍展柜产出'
  }
  if (/quest contracts have been completed/i.test(text)) {
    return '完成对应劫盗伙伴全部任务契约后，可在走私者秘藏或劫盗奖励箱掉落'
  }
  if (/contract: the twins/i.test(text)) {
    return '传奇劫盗契约「双子」首领掉落'
  }
  if (/contract: the slaver king/i.test(text)) {
    return '传奇劫盗契约「奴隶之王」首领掉落'
  }
  if (/contract: death to darnaw/i.test(text)) {
    return '传奇劫盗契约「达纳之死」首领掉落'
  }
  if (/contract: heart of glory/i.test(text)) {
    return '传奇劫盗契约「荣耀之心」首领掉落'
  }
  if (/map reward chests in heist contracts and blueprints/i.test(text)) {
    return '劫盗契约与蓝图的地图奖励箱掉落'
  }
  if (/opening smuggler's caches/i.test(text)) {
    return '开启走私者秘藏或劫盗玩法产出'
  }

  // 7. 宝石（改造宝石 / 特拉图斯宝石 / 瓦尔技能宝石）
  if (/cannot be obtained through the use of the divine font.*message in a bottle/i.test(text)) {
    return '特殊改造宝石：无法由迷宫神圣之泉获得，仅由「漂流瓶」随机产出'
  }
  if (/this item is a transfigured gem\./i.test(text)) {
    return '改造宝石：通过帝王试炼迷宫神圣之泉转化获得'
  }
  if (/this item is a trarthan gem\./i.test(text)) {
    return '特拉图斯宝石：击败对应雇佣兵决斗后作为奖励获取'
  }
  if (/^vaal .+ can drop from the vaal vessels found in vaal side areas/i.test(text)) {
    if (/eternal labyrinth of potential/i.test(text)) {
      return '瓦尔附属区域瓦尔容器掉落或腐化原宝石转化；改造瓦尔版需在潜力永恒迷宫神圣之泉获取'
    }
    return '瓦尔附属区域瓦尔容器掉落，或通过腐化原版技能宝石转化'
  }
  if (/elemental penetration support is a recipe-only gem/i.test(text)) {
    return '仅商贩配方获取（需大劫案专属材料）'
  }

  // 8. 终极难度 / 多词缀变体 / 特定 Boss 限制
  if (/hidden ascendancy variant only drops from uber/i.test(text)) {
    return '隐藏升华变体仅终极难度掉落'
  }
  if (/3-mod version drop from regular atziri, and the 4-mod version drop from uber atziri/i.test(text)) {
    return '普通瓦尔女王掉落 3 词缀版，终极瓦尔女王掉落 4 词缀版'
  }
  if (/regular elder if the shaper remains alive \(2 mod variant\)/i.test(text)) {
    return '普通裂界者（塑界者存活）掉 2 词缀版，终极裂界者掉 3 词缀版，贤主之邀：恐惧固定掉 2 词缀版'
  }
  if (/^(?:only )?(?:can )?drops? from (?:the )?(uber [a-z ]+?)(?:\s+in\s+[^.]+)?\.?$/i.test(text)) {
    const m = text.match(/(uber (?:uber elder|atziri|exarch|searing exarch|eater of worlds|eater|maven|shaper|elder|sirus|venarius|cortex|incarnation of dread|incarnation of fear|incarnation of neglect|dread|fear|neglect))/i)
    if (m) {
      const cn = UBER_BOSS_CN[m[1].toLowerCase()] || '终极首领'
      return `仅终极难度（${cn}）掉落`
    }
    return '仅终极难度掉落'
  }
  if (/drops from uber shaper and uber uber elder boss fights/i.test(text)) {
    return '仅终极塑界者与终极裂界者（85级）掉落'
  }
  if (/drops from the regular and uber versions of/i.test(text)) {
    return '贤主、焚界者、灭界者与终极裂界者（普通及终极难度）掉落'
  }
  if (/drops from regular elder and uber elder/i.test(text)) {
    return '裂界者与终极裂界者（普通及终极难度）掉落'
  }
  if (/^drops from .+ and uber /i.test(text)) {
    return '普通与终极难度均可掉落'
  }
  if (/can only drop from the uber elder in the shaper's realm/i.test(text)) {
    return '仅创世之境的终极裂界者掉落'
  }
  if (/guaranteed to drop from pinnacle bosses and uber bosses empowered by a grim fate/i.test(text)) {
    return '击败受「严酷命运」强化的巅峰/终极首领必定掉落'
  }
  if (/empowered by a fate that rewards this item in covens league/i.test(text)) {
    return '由携带对应命运词缀的首领掉落'
  }

  // 9. 穿越神庙（房间 + 创世摇篮）
  if (/present day temple of atzoatl/i.test(text)) {
    let roomCn = ''
    for (const [en, cn] of Object.entries(TEMPLE_ROOM_CN)) {
      if (low.includes(en)) { roomCn = cn; break }
    }
    const cradle = /cradle of creation/i.test(text)
    if (roomCn) {
      return cradle
        ? `阿佐亚特神庙「${roomCn}」房间宝箱掉落（需含创世摇篮）`
        : `阿佐亚特神庙「${roomCn}」房间宝箱掉落`
    }
    return cradle ? '阿佐亚特神庙特定房间宝箱掉落（需含创世摇篮）' : '阿佐亚特神庙特定房间宝箱掉落'
  }
  if (/soul cores/i.test(text) && /temple of atzoatl/i.test(text)) {
    if (/cradle of creation/i.test(text)) {
      return '阿佐亚特神庙终极瓦尔女王掉落（需含创世摇篮房间）'
    }
    return '区域等级 80+ 阿佐亚特神庙瓦尔女王（普通或终极）掉落'
  }
  if (/vial of sacrifice can only be obtained from the vaal omnitect/i.test(text)) {
    return '仅瓦尔妖塔掉落（神庙内含高阶腐化房可提升掉率）'
  }
  if (/temporal incursion encounter after killing an architect/i.test(text)) {
    return '完成穿越事件并击杀建筑师后掉落'
  }
  if (/drops from architects in the temple of atzoatl or in incursions/i.test(text)) {
    return '穿越事件或阿佐亚特神庙内的建筑师掉落'
  }
  if (/drops from (?:regular )?atziri in the temple of atzoatl/i.test(text)) {
    return '阿佐亚特神庙内的瓦尔女王阿兹里掉落'
  }

  // 10. 蓝晶矿坑（掘矿生态区 / 节点 / 深度 / 亚硫酸）
  if (/voltaxic sulphite/i.test(text)) {
    return '采集亚硫酸矿脉时掉落'
  }
  if (/azurite mine/i.test(text) || /\bdelve\b/i.test(text)) {
    const biomes = extractDelveBiomesCn(text)
    if (/completing a .+ node in .+ biomes/i.test(text)) {
      return biomes.length ? `蓝晶矿坑「${biomes.join(' / ')}」生态专属节点掉落` : '蓝晶矿坑特定生态专属节点掉落'
    }
    if (/^found in .+ biomes in the azurite mine\.?$/i.test(text)) {
      return biomes.length ? `蓝晶矿坑「${biomes.join('、')}」生态区产出` : '蓝晶矿坑特定生态区产出'
    }
    if (/200\+ depths/i.test(text)) {
      return '蓝晶矿坑深层（常见 200 层以上）水晶之王奥尔掉落'
    }
    if (/area level 80 or higher/i.test(text)) {
      return '需区域等级 80+ 蓝晶矿坑击杀掉落'
    }
    if (/hidden chests in the azurite mine/i.test(text)) {
      return '也可在蓝晶矿坑隐藏宝箱中掉落'
    }
    if (/gem chests in the azurite mine/i.test(text)) {
      return '蓝晶矿坑宝石宝箱掉落'
    }
    if (/light jewellery/i.test(text)) {
      return '蓝晶矿坑远古遗迹、深渊之城与瓦尔前哨节点的饰品宝箱掉落'
    }
    if (/prehistoric jewels/i.test(text)) {
      return '蓝晶矿坑远古密室节点珠宝宝箱掉落'
    }
    if (/deterministically from certain chests in delve/i.test(text)) {
      return '掘矿特定生态宝箱也可定向掉落'
    }
    if (/behind fractured walls in the azurite mine/i.test(text)) {
      return 'T11+ 异界地图、阿佐亚特神庙石箱或蓝晶矿坑碎裂墙后掉落'
    }
    if (/cerberus limb drops from ahuatotli/i.test(text)) {
      return '蓝晶矿坑瓦尔前哨生态「大建筑师神庙」首领掉落'
    }
    if (/warband/i.test(text)) {
      return '对应战团首领、传奇保险箱、蓝晶矿坑战团节点或对应异界地图掉落'
    }
  }

  // 11. 反叛（辛迪加藏身处 / 工艺台）
  if (/immortal syndicate|safehouse|syndicate hideout/i.test(text)) {
    if (/only available to use from an immortal syndicate crafting bench/i.test(text)) {
      return '仅限反叛研究藏身处工艺台直接使用，无法物品化掉落'
    }
    if (/executed safehouse leaders/i.test(text)) {
      let branch = ''
      for (const [en, cn] of Object.entries(SAFEHOUSE_BRANCH_CN)) {
        if (low.includes(`${en} safehouse`)) { branch = cn; break }
      }
      const lv = text.match(/area level (\d+)/i)?.[1]
      const branchText = branch ? `${branch}藏身处` : '藏身处'
      return lv ? `需区域等级 ${lv}+ 反叛${branchText}处决首领掉落` : `反叛${branchText}处决首领掉落`
    }
    if (/riker's rank 3/i.test(text)) {
      return '反叛运输藏身处 3 星莱克奖励箱随机产出'
    }
    if (/leaders of syndicate safehouses/i.test(text)) {
      return '反叛藏身处首领概率掉落'
    }
    if (/reward from a specific immortal syndicate safehouse/i.test(text)) {
      return '特定反叛藏身处奖励产出'
    }
    if (/members of the immortal syndicate/i.test(text)) {
      return '不朽辛迪加成员掉落'
    }
  }

  // 12. 君锋镇远航贸易
  if (/kingsmarch|shipments?/i.test(text)) {
    const rare = /extremely rarely/i.test(text) ? '（极低概率）' : ''
    if (/gilded fossil/i.test(text)) {
      return '出售含镀金化石基底的物品给商贩，或君锋镇远航贸易概率产出'
    }
    if (/expedition monsters/i.test(text)) {
      return '先祖秘藏怪物与日志掉落，或君锋镇运送铋矿至卡古尔港产出'
    }
    if (/port quotas/i.test(text)) {
      return '完成君锋镇远航贸易港口配额随机奖励'
    }
    return `君锋镇远航贸易发货随机奖励${rare}`
  }

  // 13. 菌潮圣油 / 菌潮地图
  if (/oil chests in any/i.test(text) || /blighted map|blight-ravaged/i.test(text)) {
    const noUpgrade = /cannot be upgraded into/i.test(text) ? '，无法由低阶圣油合成升级' : ''
    const tier = text.match(/t(\d+\+?)/i)?.[1]
    if (/corrupted blighted map/i.test(text)) {
      return `仅已腐化菌潮图/菌潮灭绝图掉落${noUpgrade}`
    }
    if (/oil chests/i.test(text)) {
      return tier
        ? `仅 T${tier} 菌潮图或菌潮灭绝图圣油宝箱掉落${noUpgrade}`
        : `菌潮图或菌潮灭绝图圣油宝箱掉落${noUpgrade}`
    }
    if (/blight-ravaged map/i.test(text)) {
      return '完成菌潮灭绝地图后掉落'
    }
    if (/blighted map/i.test(text)) {
      return '完成菌潮地图后掉落'
    }
  }
  if (/mycotic blight/i.test(text)) {
    return '真菌菌潮事件首领掉落'
  }
  if (/blight reward lane chests.*mirage/i.test(text)) {
    return '幻境中刷新阿法鲁德怪物的菌潮路线奖励箱掉落'
  }

  // 14. 迷宫（永恒迷宫 / 无情迷宫 / 试炼）
  if (/labyrinth|izaro|darkshrine/i.test(text)) {
    if (/grand spectrum/i.test(text)) {
      return '无情/永恒迷宫迷宫宝箱与帝王金库掉落（终点伊泽洛宝箱不产）'
    }
    if (/darkshrines/i.test(text)) {
      return '无情、永恒或强化永恒迷宫互动黑暗圣坛后掉落'
    }
    if (/diviner's strongbox/i.test(text)) {
      return '占卜师保险箱或终局迷宫伊泽洛宝箱掉落'
    }
    if (/labyrinth troves, or silver key caches/i.test(text)) {
      return '无情/永恒/强化永恒迷宫的伊泽洛宝箱、迷宫宝箱或白银钥匙箱掉落'
    }
    if (/improved labyrinth trials/i.test(text)) {
      return '永恒/强化永恒迷宫终点宝箱及强化迷宫试炼产出'
    }
    if (/trial of glory/i.test(text)) {
      return '永恒/强化永恒迷宫终点宝箱，或点出荣耀试炼天赋的迷宫试炼产出'
    }
    if (/completing labyrinth trials in maps/i.test(text)) {
      return '完成异界地图迷宫试炼获得，也可由仪式或掘矿宝箱产出'
    }
    if (/labyrinth trial areas of area level 80\+/i.test(text)) {
      return '区域等级 80+ 迷宫试炼区域掉落'
    }
    if (/izaro's treasure chests in the eternal labyrinth/i.test(text)) {
      return '永恒迷宫与强化永恒迷宫终点伊泽洛宝箱掉落'
    }
    if (/treasure chests at the end of the eternal/i.test(text)) {
      return '永恒迷宫与强化永恒迷宫终点宝箱掉落'
    }
    if (/eternal labyrinth/i.test(text)) {
      return '仅永恒迷宫掉落'
    }
    if (/lord's labyrinth/i.test(text)) {
      return '仅帝王试炼迷宫掉落'
    }
  }

  // 15. 保险箱
  for (const [enBox, cnBox] of Object.entries(STRONGBOX_CN)) {
    if (low.includes(enBox)) {
      return `${cnBox}掉落`
    }
  }

  // 16. 军团
  if (/domain of timeless conflict/i.test(text) && /extremely rarely drops from/i.test(text)) {
    return '永战之域对应军团掉落，普通区域对应军团首领极低概率掉落'
  }
  if (/domain of timeless conflict.*vestigial unique/i.test(text)) {
    return '永战之域极低概率以残迹传奇形态产出'
  }
  if (/legion encounters outside of the domain of timeless conflict/i.test(text)) {
    return '异界地图军团事件对应军团首领掉落（永战之域外）'
  }
  for (const [facEn, facCn] of Object.entries(LEGION_FACTION_CN)) {
    if (new RegExp(`from the ${facEn} legion`, 'i').test(text)) {
      return `${facCn}军团掉落`
    }
  }
  if (/forgotten afarud commander in legion/i.test(text)) {
    return '受幻境影响的军团事件首领掉落'
  }

  // 17. 惊悸迷雾 / 梦魇拟像
  if (/simulacrum after completing a wave that spawns kosis or omniphobia/i.test(text)) {
    return '仅梦魇拟像击败卡西斯或昂尼弗比亚所在波次后掉落'
  }
  if (/currency rewards from delirium layers/i.test(text)) {
    return '异界惊悸迷雾（迷雾之镜/迷雾宝珠）及梦魇拟像通货奖励产出'
  }
  if (/delirium encounters in tier 14\+ maps/i.test(text)) {
    return 'T14+ 地图惊悸迷雾中由卡西斯或昂尼弗比亚掉落'
  }
  if (/high-level delirium encounters/i.test(text)) {
    return '高阶惊悸迷雾事件掉落'
  }
  if (/delirium encounters in maps from unique delirium bosses/i.test(text)) {
    return '异界地图惊悸迷雾传奇首领掉落'
  }
  if (/^drops from delirium encounters\.?$/i.test(text)) {
    return '惊悸迷雾事件掉落'
  }

  // 18. 魔物猎人（区域等级 80+ 等）
  if (/requires area level 80\+/i.test(text)) {
    return '需区域等级 80+ 击杀对应魔物首领掉落'
  }
  if (/created by itemising a beast/i.test(text)) {
    return '在魔物猎人界面将捕获的魔物装球生成'
  }
  if (/beastcrafting recipe requiring the black mórrigan/i.test(text)) {
    return '魔物首领掉落，或通过黑羽之莫丽根献祭配方随机制作'
  }
  if (/can drop from spirit beasts/i.test(text)) {
    return '魔物猎人四大魂兽首领掉落'
  }

  // 19. 贤主之邀 / 势力地图 / 记忆裂隙 / 异界天赋 / 镜面迷雾
  if (/maven's invitation: the feared/i.test(text)) {
    return /excluding/i.test(text)
      ? '完成任意贤主之邀（不含「恐惧」）后掉落'
      : '贤主之邀：恐惧掉落'
  }
  if (/maven's invitation: the forgotten/i.test(text)) {
    return '虚空忆境地图首领及贤主之邀：遗忘掉落'
  }
  if (/maven-witnessed map bosses/i.test(text)) {
    return '贤主见证的地图首领或贤主之邀掉落'
  }
  if (/in place of a stack of 10x crescent splinters/i.test(text)) {
    return '贤主之邀掉落（替代 10 个新月裂片）'
  }
  if (/drops from (?:the )?maven(?:'s invitations| and her invitations)/i.test(text)) {
    return '贤主及贤主之邀掉落'
  }
  if (/redeemer-influenced maps/i.test(text)) {
    return '救赎者势力影响地图掉落'
  }
  if (/null portals that spawn in elder-influenced maps/i.test(text)) {
    return '裂界者势力影响地图生成的虚无传送门掉落'
  }
  if (/eldritch monsters found in maps influenced by/i.test(text) || /monsters spawned by searing exarch or eater of worlds/i.test(text)) {
    return '焚界者或灭界者势力影响地图内的古灵怪物掉落'
  }
  if (/exarch-influenced monsters or from the black star/i.test(text)) {
    return '焚界者势力怪物或漆黑之星掉落'
  }
  if (/eater-influenced monsters or from the infinite hunger/i.test(text)) {
    return '灭界者势力怪物或无限饥饿掉落'
  }
  if (/memory tears, which spawns in t16\+ maps/i.test(text)) {
    return 'T16+ 地图内生成的记忆裂隙掉落'
  }
  if (/reflecting mist encounter in tier 16\+ maps/i.test(text)) {
    return '仅 T16+ 地图镜面迷雾事件产出'
  }
  if (/reflecting mist encounter/i.test(text)) {
    return '异界异常区域镜面迷雾事件产出'
  }
  if (/requires allocating the .+ atlas passive skill notable/i.test(text)) {
    return '需在异界天赋树点出对应核心天赋后掉落'
  }
  if (/altered prophecy atlas passive notable/i.test(text)) {
    return '点出异界核心天赋「异变预言」后，完成 T14+ 地图有 4% 概率掉落'
  }
  if (/socketing an originator voidstone/i.test(text)) {
    return '在异界图鉴镶嵌起源虚空石后由异界首领掉落'
  }
  if (/arkhon's vault.*southeast atlas quadrant/i.test(text)) {
    return '完成异界东南象限塑界区域后的执政官宝库产出'
  }
  if (/zealot's vault.*northeast atlas quadrant/i.test(text)) {
    return '完成异界东北象限塑界区域后的狂热者宝库产出'
  }
  if (/forgotten shrine atlas anomaly/i.test(text)) {
    return '异界异常区域「遗忘圣坛」概率提供'
  }
  if (/overgrown grove atlas anomaly/i.test(text)) {
    return '异界异常区域「繁茂林地」庄园首领掉落'
  }
  if (/drops from t14\+ map bosses/i.test(text)) {
    return 'T14+ 地图首领掉落，奇拉克或图金偶尔出售'
  }
  if (/drops randomly in t14\+ maps/i.test(text)) {
    return 'T14+ 异界地图随机掉落'
  }
  if (/exclusive to tier 12\+ the vinktar square maps/i.test(text)) {
    return '仅限 T12+ 维克塔广场产出此变体'
  }
  if (/drop from vaal temple map area/i.test(text)) {
    return hasStructuredArea ? '' : '瓦尔密殿地图掉落'
  }
  if (/ivory temple map or villa map or from dominus/i.test(text)) {
    return hasStructuredArea && hasStructuredBoss ? '' : '白玉神庙、魅影别墅或神权之塔顶层神主（升天形态）掉落'
  }

  // 20. 裂隙 / 创生之树 / 超越 / 深渊 / 先祖秘藏 / 庄园 / 致命贪婪 / 迷雾之林 / 雇佣兵 / 幻境 / 无尽深渊
  if (/genesis tree/i.test(text) || /wombgift/i.test(text)) {
    if (/lavish wombgift/i.test(text)) {
      return '极低概率常规掉落，或通过创生之树孕育产出'
    }
    if (/ancient wombgift/i.test(text)) {
      return '创生之树孕育、裂隙巢穴宝箱，或由秽生艾许/秽生托沃掉落'
    }
    return '裂隙巢穴堡垒首领/事件或创生之树孕育产出'
  }
  if (/beyond demons|beyond monsters/i.test(text)) {
    if (/tainted currency/i.test(text)) {
      return '超越怪物概率掉落，超越首领必掉多个污秽通货'
    }
    return '超越恶魔或裂隙巢穴怪物掉落'
  }
  if (/hiveborn monsters/i.test(text)) {
    return /grasping coffers/i.test(text)
      ? '裂隙巢穴怪物或巢穴堡垒/群落宝箱掉落'
      : '裂隙巢穴怪物掉落'
  }
  if (/abyssal trove/i.test(text) || /abyssal depths bosses/i.test(text) || /abyssal liches/i.test(text)) {
    if (/stygian spire/i.test(text)) return '深渊宝库或冥河尖塔掉落'
    if (/abyssal depths bosses|abyssal liches/i.test(text)) return '深渊巫妖首领掉落'
    return '深渊宝库及其他深渊渠道掉落'
  }
  if (/lightless hollow/i.test(text)) {
    return '在暗光深坑合成 4 颗历史深渊珠宝获得'
  }
  if (/runic monsters/i.test(text)) {
    if (/cannot drop from expedition bosses/i.test(text)) {
      return '先祖秘藏与日志中的符文怪物掉落（先祖秘藏首领不产）'
    }
    return /dannig/i.test(text) ? '先祖秘藏符文怪物/宝箱掉落，或向丹尼格购买' : '先祖秘藏符文怪物或宝箱掉落'
  }
  if (/expedition monsters in zones and logbooks/i.test(text)) {
    return '先祖秘藏事件与探险日志怪物掉落'
  }
  if (/tier 4 harvest boss monsters/i.test(text)) {
    return '庄园 4 阶首领怪物概率掉落（受区域物品数量加成影响）'
  }
  if (/ultimatum/i.test(text)) {
    if (/oversoul rounds/i.test(text)) return '致命贪婪高阶波次或幻境致命贪婪奖励产出'
    return '致命贪婪玩法奖励产出'
  }
  if (/viridian wildwood/i.test(text)) {
    if (/wisp trails/i.test(text)) return '翠绿荒林妖精光迹或对应妖精强化怪物/首领掉落'
    return '翠绿荒林原生怪物或仪式事件掉落'
  }
  if (/mercenary/i.test(text)) {
    if (/rematch/i.test(text)) return '选择复仇再战并击败雇佣兵决斗后获得'
    if (/rucksack/i.test(text)) return '深渊附近雇佣兵事件或试炼场特定雇佣兵行囊掉落'
    return '击败携带此装备的雇佣兵决斗后获取'
  }
  if (/fathomless depths/i.test(text) || /pelagic abyss/i.test(text)) {
    return '无尽深渊海图航行特定事件产出'
  }
  if (/message in a bottle/i.test(text)) {
    return '开启「漂流瓶」随机获得'
  }
  if (/essence encounter.*mirage/i.test(text)) {
    return /corrupting/i.test(text) ? '腐化幻境中的荒芜精华事件获得' : '幻境中的精华事件产出'
  }
  if (/in mirage/i.test(text) || /in a mirage/i.test(text)) {
    return '幻境事件对应怪物/首领掉落'
  }
  if (/harbinger/i.test(text)) {
    if (/vendoring a harbinger unique/i.test(text)) return '出售先驱传奇装备给商贩获得'
    return '先驱怪物及相关奖励产出'
  }
  if (/warband/i.test(text)) {
    return '对应战团怪物、传奇保险箱、掘矿战团节点或对应异界地图掉落'
  }

  // 21. 特殊彩蛋 / 装备条件 / 商贩特例 / 拼图 / NPC 商店
  if (/fairgraves' tricorne is equipped/i.test(text)) {
    return '仅装备「费尔之帽」时击杀传奇怪物有概率掉落'
  }
  if (/corrupted slitherpinch equipped/i.test(text)) {
    return '仅装备已腐化的「苍蟒之鳞」时击杀稀有怪物极低概率掉落'
  }
  if (/oni-goroshi/i.test(text)) {
    return '仅终极西拉克必掉，或集齐 27 张《重生》命运卡兑换'
  }
  if (/vendoring 60x unique rings/i.test(text)) {
    return '商贩配方：出售 60 枚传奇戒指获得'
  }
  if (/5 different unique breach rings/i.test(text)) {
    return '商贩配方：出售 5 枚不同传奇裂隙戒指获得'
  }
  if (/combining vaal aspect pieces in a 3 by 3 grid/i.test(text)) {
    return '按 3×3 网格拼合瓦尔之相碎片获得'
  }
  if (/four primordial fragments/i.test(text)) {
    return '按正确顺序摆放 4 枚原初碎片合成'
  }
  if (/precursor's emblem version/i.test(text)) {
    return '通过商贩配方出售对应传奇黄玉戒指，或特定命运卡兑换获得'
  }
  if (/sold by kirac/i.test(text)) {
    return /regret/i.test(text) ? '可在奇拉克处用 2 个后悔石购买' : '可在奇拉克处用 1 个机会石购买'
  }
  if (/imprint cannot drop naturally/i.test(text)) {
    return '无法自然掉落，需使用永恒宝珠或魔物猎人配方制作'
  }
  if (/facetor's lens/i.test(text)) {
    return '通过迷宫神圣之泉/庄园工艺吸收宝石经验生成，也可在反叛运输藏身处托拉宝箱获得'
  }
  if (/female rogue exiles/i.test(text)) {
    return '女性盗贼流亡者掉落'
  }
  if (/rogue exiles/i.test(text)) {
    return '盗贼流亡者掉落'
  }
  if (/vaal vessels in vaal side areas/i.test(text)) {
    return '瓦尔附属区域瓦尔容器掉落'
  }
  if (/prize item/i.test(text)) {
    return '赛季竞速/活动专属奖品（非常规掉落）'
  }
  if (/legacy of phrecia/i.test(text)) {
    return '世界核心掉落池随机掉落（弗雷西亚遗产活动中地图最终首领 50% 掉落）'
  }
  if (/prismatic ring can only be acquired through vendor recipes and divination cards/i.test(text)) {
    return '非传奇形态仅能通过商贩配方与命运卡获得'
  }
  if (/turning in a set of cursed words/i.test(text)) {
    return '兑换命运卡《恶言诅咒》获得'
  }
  if (/primarily obtained from sources of divination card rewards/i.test(text)) {
    return '主要通过命运卡奖励渠道产出'
  }
  if (/automatic conversion of removed/i.test(text)) {
    return /eagon/i.test(text)
      ? '击败惊怖化形后由伊贡提供（或由旧星盘自动转化）'
      : '仅由已移除旧道具自动转化获得'
  }
  if (/may also drop from other act 6 areas/i.test(text)) {
    return '也可在第六章其他剧情区域掉落'
  }
  if (/otherworldly_story_area/i.test(text)) {
    return '可在剧情章节多数对应等级区域掉落'
  }
  if (/haku, warmaster/i.test(text)) {
    return '由不朽辛迪加成员哈库（任意分部）掉落'
  }
  if (/vaal flesh merchant/i.test(text)) {
    return '地图施加穿越丝线后，穿越事件中出现的瓦尔血肉商人掉落'
  }
  if (/a'alai, q'ura, and y'ara'az/i.test(text)) {
    return '生贽之尖瓦尔三重奏首领掉率较高'
  }
  if (/synthesis boss/i.test(text)) {
    return '仅虚空忆境首领掉落'
  }
  if (/guardians of the void/i.test(text)) {
    return '塑界守卫（虚空守卫）掉落'
  }
  if (/incarnation of neglect, or in scholar's vault/i.test(text)) {
    return '漠视化形或学者宝库掉落'
  }
  if (/beyond bosses/i.test(text) && /lycia/i.test(text)) {
    return '禁忌圣域天灾先驱利西亚、没落圣所利西亚的梦魇或超越首领掉落'
  }

  // 22. 纯重复性 “Drops from X” / “X drops from Y” 等：已有结构化 dropBosses / dropAreas 时直接省略
  if (hasStructuredBoss || hasStructuredArea) {
    if (/^(?:this \w+ |[\w' -]+ )?(?:can )?(?:only )?(?:also )?drops? (?:from|in) /i.test(text) || /^drop from /i.test(text)) {
      return ''
    }
  }

  // 23. 少量无结构化 Boss 的特殊首领说明
  if (/the coven queen/i.test(text)) return '由巫后掉落'
  if (/zorath, vile assembled/i.test(text)) return '由佐拉斯，恶孽合体掉落'
  if (/albino rhoa/i.test(text)) return '由白毛恐喙鸟掉落'
  if (/the eater of worlds/i.test(text)) return '由灭界者掉落'
  if (/the elder/i.test(text)) return '由裂界者掉落'
  if (/sirus, awakener of worlds/i.test(text)) return '由诸界觉者希鲁斯掉落'
  if (/the king in the mists/i.test(text)) return '由迷雾之王掉落'
  if (/the trialmaster/i.test(text)) return '由试炼使者掉落'
  if (/atziri, queen of the vaal/i.test(text)) return '由瓦尔女王阿兹里掉落'
  if (/catarina, master of undeath/i.test(text)) return '由亡灵大师卡塔莉娜掉落'
  if (/olroth, origin of the fall/i.test(text)) return '由堕落之源欧罗什掉落'
  if (/oshabi, avatar of the grove/i.test(text)) return '由庄园化身欧莱娜掉落'
  if (/kosis, the revelation/i.test(text)) return '由梦魇拟像天启勇士卡西斯掉落'
  if (/vruun, marshal of xesht/i.test(text)) return '由薛斯的元帅弗伦掉落'
  if (/it that was tul/i.test(text)) return '由秽生托沃与秽生艾许掉落'
  if (/nightmare of /i.test(text)) return '由 T17 梦魇地图首领掉落'
  if (/beidat|k'tash|ghorr/i.test(text)) return '由超越首领掉落'
  if (/velka, the tide witch/i.test(text)) return '由潮汐女巫维尔卡掉落'
  if (/saresh, of the weeping black/i.test(text)) return '由萨瑞斯，漆黑鸣泣掉落'
  if (/hive colony/i.test(text)) return '裂隙巢穴群落掉落'

  // 绝不透传未翻译的英文原文句子
  return ''
}

function translateItemName(enName, dict) {
  const key = normalizeLookupKey(enName)
  if (!key) return { cn: '', aliasesCn: [] }
  let primary = dict.itemEnToCn.get(key) || ''
  // 处理仿品：Replica X -> X【仿品】
  if (!primary && /^replica\s+/i.test(enName)) {
    const baseEn = enName.replace(/^replica\s+/i, '').trim()
    const baseCn = dict.itemEnToCn.get(normalizeLookupKey(baseEn))
    if (baseCn) primary = `${baseCn}【仿品】`
  }
  const aliasSet = new Set(dict.itemAliasesByEn.get(key) || [])
  if (primary) aliasSet.add(primary)
  // 若有别名命中了国服官方交易目录且主译名未命中，优先使用国服官方名作为主显示名
  if (primary && !dict.cnOfficialNames.has(primary)) {
    for (const candidate of aliasSet) {
      if (dict.cnOfficialNames.has(candidate)) {
        primary = candidate
        break
      }
    }
  }
  const aliasesCn = [...aliasSet].filter((a) => a && a !== primary)
  return { cn: primary, aliasesCn }
}

function translateBossName(enName, dict) {
  const raw = String(enName || '').trim()
  if (!raw) return ''
  const key = normalizeLookupKey(raw)
  if (dict.bossEnToCn.has(key)) return dict.bossEnToCn.get(key)
  // 去掉副标题再试（例如 "Lycia, Herald of the Scourge" -> "Lycia"）
  const short = raw.split(',')[0].trim()
  if (short && dict.bossEnToCn.has(normalizeLookupKey(short))) {
    return dict.bossEnToCn.get(normalizeLookupKey(short))
  }
  return ''
}

function translateAreaName(areaRowOrName, dict) {
  const areaId = typeof areaRowOrName === 'object' ? String(areaRowOrName.id || '') : ''
  const areaName = typeof areaRowOrName === 'object' ? String(areaRowOrName.name || '') : String(areaRowOrName || '')
  const candidates = [
    areaId,
    areaName,
    areaName.replace(/\s+Map$/i, ''),
    areaName.replace(/^The\s+/i, ''),
    areaId.replace(/^MapWorlds/i, '').replace(/([a-z])([A-Z])/g, '$1 $2'),
    areaId.replace(/^MapWorlds/i, '')
  ].filter(Boolean)

  for (const c of candidates) {
    const hit = dict.areaEnToCn.get(normalizeLookupKey(c))
    if (hit) return hit
  }
  return ''
}

function translateMechanicTag(tag, dict) {
  const key = normalizeLookupKey(tag)
  if (!key) return ''
  if (dict.mechanicEnToCn.has(key)) return dict.mechanicEnToCn.get(key)
  for (const [re, cn] of MECHANIC_TEXT_PATTERNS) {
    if (re.test(tag)) return cn
  }
  return ''
}

function inferMechanicsFromTextAndTags({ acquisitionTags = [], dropText = '', isReplica = false, monsterIds = [], areaIds = [] }, dict) {
  const mechs = []
  const add = (cn) => {
    if (cn && !mechs.includes(cn)) mechs.push(cn)
  }
  if (isReplica) add('劫盗仿品')
  for (const tag of acquisitionTags) {
    const cn = translateMechanicTag(tag, dict)
    if (cn) add(cn)
  }
  for (const id of [...monsterIds, ...areaIds]) {
    if (/LeagueSanctum/i.test(id)) add('禁忌圣域')
    else if (/LeagueKalguur/i.test(id)) add('君锋镇')
    else if (/LeagueHeist|Heist/i.test(id)) add('劫盗')
    else if (/LeagueAzmeri|VoodooKing/i.test(id)) add('迷雾之林')
    else if (/LeagueExpedition/i.test(id)) add('先祖秘藏')
    else if (/LeagueRitual/i.test(id)) add('仪式')
    else if (/LeagueDelve|Delve/i.test(id)) add('掘矿')
    else if (/LeagueBlight|Blight/i.test(id)) add('菌潮')
    else if (/LeagueUltimatum/i.test(id)) add('致命贪婪')
    else if (/LeagueHarvest|Harvest/i.test(id)) add('庄园')
    else if (/LeagueBetrayal|Betrayal/i.test(id)) add('反叛')
    else if (/LeagueIncursion|Incursion/i.test(id)) add('穿越')
    else if (/LeagueAbyss|AbyssLich/i.test(id)) add('深渊')
    else if (/LeagueBestiary|Bestiary/i.test(id)) add('魔物猎人')
    else if (/LeagueDelirium|AfflictionDemon/i.test(id)) add('惊悸迷雾')
    else if (/LeagueLegion/i.test(id)) add('军团')
    else if (/LeagueBreach/i.test(id)) add('裂隙')
    else if (/Labyrinth/i.test(id)) add('升华迷宫')
  }
  if (dropText) {
    for (const [re, cn] of MECHANIC_TEXT_PATTERNS) {
      if (re.test(dropText)) add(cn)
    }
  }
  return mechs
}

function isPureCoreItemTierNormalBase(rawRow, cleanedDropText, tags, monsters, areas) {
  if (monsters.length > 0 || areas.length > 0) return false
  if (tags.some((t) => SPECIAL_BASE_TAG_HINTS.some((h) => t.toLowerCase().includes(h)))) return false
  if (String(rawRow['is drop restricted'] || rawRow.is_drop_restricted) === '1') return false
  if (!cleanedDropText) return true
  // 像 Two-Toned Boots 这种纯 core drop pool Item Tier 说明不算限定特殊底材
  return /^Can (?:also )?(?:rarely )?drop as a magic or rare Tier \d+\+? Item Tier core drop pool item\.?$/i.test(cleanedDropText)
}

export function classifyWikiItemSource({
  entityType,
  isReplica = false,
  isDropRestricted = false,
  dropEnabled = true,
  bosses = [],
  areas = [],
  mechanics = [],
  recipes = [],
  dropText = ''
}) {
  if (entityType === 'card') return 'divination_card'
  if (entityType === 'special_base') return 'special_base'
  if (recipes.length > 0 && bosses.length === 0 && areas.length === 0 && !isReplica) {
    return 'vendor_recipe'
  }
  if (bosses.length > 0) {
    return mechanics.length > 0 ? 'mechanic_drop' : 'boss_drop'
  }
  if (isReplica || areas.length > 0) {
    return 'mechanic_drop'
  }
  // 重要：像 Headhunter 这类早已进入世界核心池的老赛季暗金在 Wiki 上仍带历史 acquisition_tags（如 Nemesis），
  // 但 is_drop_restricted=0 且无 dropBosses/dropAreas/dropText，必须归为世界通用掉落（world_drop）。
  if (entityType === 'unique' && !isDropRestricted && !dropText) {
    return 'world_drop'
  }
  if (mechanics.length > 0) {
    return 'mechanic_drop'
  }
  if (isDropRestricted || (dropText && /drop|obtain|reward|vendor|corrupt|upgrade|quest|labyrinth|heist|sanctum|ritual|delve|blight|breach|legion|harvest|abyss|incursion|betrayal|expedition|ultimatum|simulacrum|delirium|bestiary|kalguur|kingsmarch/i.test(dropText))) {
    return recipes.length > 0 ? 'vendor_recipe' : 'mechanic_drop'
  }
  if (!dropEnabled) return 'world_drop'
  return 'world_drop'
}

export function validateItemSourceCatalog(catalog) {
  if (!catalog || typeof catalog !== 'object') {
    throw new Error('itemSourceCatalog 必须是 JSON 对象')
  }
  if (catalog.schemaVersion !== 1) {
    throw new Error(`itemSourceCatalog schemaVersion 无效: ${catalog.schemaVersion}`)
  }
  if (!Array.isArray(catalog.items) || catalog.items.length < 1500) {
    throw new Error(`itemSourceCatalog 条目数过低: ${catalog.items?.length || 0}`)
  }
  if (!Array.isArray(catalog.sources) || catalog.sources.length === 0) {
    throw new Error('itemSourceCatalog 缺少 sources 审计信息')
  }
  for (const source of catalog.sources) {
    if (!source?.url || !/^[\da-f]{64}$/.test(String(source.sha256 || ''))) {
      throw new Error(`itemSourceCatalog 来源指纹无效: ${JSON.stringify(source)}`)
    }
  }
  const byEn = new Set(catalog.items.map((item) => normalizeLookupKey(item.en)))
  const missing = CRITICAL_VALIDATION_SAMPLES.filter((name) => !byEn.has(normalizeLookupKey(name)))
  if (missing.length > 0) {
    throw new Error(`itemSourceCatalog 缺失关键样本: ${missing.join(', ')}`)
  }
  return true
}

function parseCliArgs(argv = []) {
  const args = {
    patch: '',
    out: DEFAULT_OUTPUT_PATH,
    check: false,
    skipPoedb: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if ((token === '--patch' || token === '--game-version') && argv[i + 1]) {
      args.patch = String(argv[++i]).trim()
    } else if (token === '--out' && argv[i + 1]) {
      args.out = path.resolve(argv[++i])
    } else if (token === '--check') {
      args.check = true
    } else if (token === '--skip-poedb') {
      args.skipPoedb = true
    }
  }
  return args
}

function resolveDefaultPatch() {
  for (const candidate of [CN_CATALOG_PATH, EN_CATALOG_PATH]) {
    if (!fs.existsSync(candidate)) continue
    try {
      const json = JSON.parse(fs.readFileSync(candidate, 'utf8'))
      const version = String(json.gameVersion || json.patch || '').trim()
      if (version) return version
    } catch { /* ignore */ }
  }
  return '3.30.0'
}

function dedupeItemsByKey(rows, keyFn) {
  const map = new Map()
  for (const row of rows) {
    const key = keyFn(row)
    if (!key) continue
    const prev = map.get(key)
    if (!prev) {
      map.set(key, row)
      continue
    }
    // 优先保留 drop_enabled=1 且信息更完整的条目
    const prevScore = (prev['drop enabled'] === '1' ? 10 : 0) + (prev['drop text'] ? 3 : 0) + (prev['drop monsters'] ? 3 : 0) + (prev['drop areas'] ? 2 : 0)
    const nextScore = (row['drop enabled'] === '1' ? 10 : 0) + (row['drop text'] ? 3 : 0) + (row['drop monsters'] ? 3 : 0) + (row['drop areas'] ? 2 : 0)
    if (nextScore > prevScore) map.set(key, row)
  }
  return [...map.values()]
}

function buildCompactCardDropSummary(cardItem) {
  const areas = (cardItem.dropAreas || []).map((a) => a.cn || a.en).filter(Boolean)
  const bosses = (cardItem.dropBosses || []).map((b) => b.cn || b.en).filter(Boolean)
  const parts = []
  if (areas.length) parts.push(areas.slice(0, 3).join('、') + (areas.length > 3 ? `等${areas.length}图` : ''))
  if (bosses.length) parts.push(bosses.slice(0, 2).join('、'))
  if (!parts.length && cardItem.mechanics?.length) parts.push(cardItem.mechanics.slice(0, 2).join(' / '))
  return parts.join(' · ')
}

export async function generateItemSourceCatalog({
  patch = '',
  outPath = DEFAULT_OUTPUT_PATH,
  skipPoedb = false
} = {}) {
  const resolvedPatch = String(patch || resolveDefaultPatch()).trim()
  console.log(`[itemSourceCatalog] 开始生成 PoE Wiki 物品来源静态索引 (patch=${resolvedPatch})...`)

  // 1. 顺序节流拉取 PoE Wiki Cargo 核心数据（避免高并发触发 Wiki 网关限流 HTML 页）
  const itemFields = '_pageName=page,name,base_item,class,class_id,rarity,is_in_game,is_replica,is_drop_restricted,drop_enabled,drop_level,drop_text,drop_areas,drop_monsters,acquisition_tags,description'

  const uniqueRowsRaw = await cargoQueryAll({
    tables: 'items',
    fields: itemFields,
    where: "rarity='Unique' AND is_in_game='1'"
  }, { label: 'items(Unique)' })
  const divCardRowsRaw = await cargoQueryAll({
    tables: 'items',
    fields: itemFields,
    where: "class_id='DivinationCard' AND is_in_game='1'"
  }, { label: 'items(DivinationCard)' })
  const normalRowsRaw = await cargoQueryAll({
    tables: 'items',
    fields: itemFields,
    where: "rarity='Normal' AND is_in_game='1' AND (is_drop_restricted='1' OR drop_text IS NOT NULL)"
  }, { label: 'items(NormalRestricted)' })
  const gemRowsRaw = await cargoQueryAll({
    tables: 'items',
    fields: itemFields,
    where: "class_id IN ('Active Skill Gem','Support Skill Gem') AND is_in_game='1'"
  }, { label: 'items(Gems)' })
  const currencyRowsRaw = await cargoQueryAll({
    tables: 'items',
    fields: itemFields,
    where: "class_id IN ('StackableCurrency','MapFragment') AND is_in_game='1'"
  }, { label: 'items(Currency/Fragment)' })
  const recipeRowsRaw = await cargoQueryAll({
    tables: 'acquisition_recipes,acquisition_recipe_parts',
    join_on: 'acquisition_recipes._pageName=acquisition_recipe_parts._pageName,acquisition_recipes.recipe_id=acquisition_recipe_parts.recipe_id',
    fields: 'acquisition_recipes._pageName=page,acquisition_recipes.recipe_id=rid,acquisition_recipes.description=desc,acquisition_recipe_parts.item_name=part_name,acquisition_recipe_parts.amount=amt',
    where: "acquisition_recipes.automatic='0'"
  }, { label: 'acquisition_recipes(manual)' })

  // 过滤各分类候选
  const uniqueRows = dedupeItemsByKey(
    uniqueRowsRaw.filter((r) => r.name && !/\(Legacy\)/i.test(r.page || '')),
    (r) => `${normalizeLookupKey(decodeWikiHtmlEntities(r.name))}::${normalizeLookupKey(decodeWikiHtmlEntities(r['base item'] || ''))}`
  )
  const divCardRows = dedupeItemsByKey(
    divCardRowsRaw.filter((r) => r.name),
    (r) => normalizeLookupKey(decodeWikiHtmlEntities(r.name))
  )
  const normalSpecialRows = dedupeItemsByKey(
    normalRowsRaw.filter((r) => {
      if (!r.name || !NORMAL_BASE_CLASS_IDS.has(r['class id'])) return false
      const tags = parseCargoList(r['acquisition tags'])
      const monsters = parseCargoList(r['drop monsters'])
      const areas = parseCargoList(r['drop areas'])
      const cleaned = cleanWikiMarkup(r['drop text'])
      return !isPureCoreItemTierNormalBase(r, cleaned, tags, monsters, areas)
    }),
    (r) => normalizeLookupKey(decodeWikiHtmlEntities(r.name))
  )
  const restrictedGemRows = dedupeItemsByKey(
    gemRowsRaw.filter((r) => {
      if (!r.name) return false
      const name = decodeWikiHtmlEntities(r.name)
      const tags = parseCargoList(r['acquisition tags'])
      const monsters = parseCargoList(r['drop monsters'])
      const areas = parseCargoList(r['drop areas'])
      const restricted = r['is drop restricted'] === '1'
      const awakened = /^Awakened\s+/i.test(name)
      const exceptional = /^(Enlighten|Empower|Enhance)\s+Support$/i.test(name)
      return awakened || exceptional || restricted || monsters.length > 0 || areas.length > 0 || tags.length > 0
    }),
    (r) => normalizeLookupKey(decodeWikiHtmlEntities(r.name))
  )
  const restrictedCurrencyRows = dedupeItemsByKey(
    currencyRowsRaw.filter((r) => {
      if (!r.name) return false
      const tags = parseCargoList(r['acquisition tags'])
      const monsters = parseCargoList(r['drop monsters'])
      const areas = parseCargoList(r['drop areas'])
      const cleaned = cleanWikiMarkup(r['drop text'])
      const restricted = r['is drop restricted'] === '1'
      return restricted || monsters.length > 0 || areas.length > 0 || tags.length > 0 || Boolean(cleaned)
    }),
    (r) => normalizeLookupKey(decodeWikiHtmlEntities(r.name))
  )

  // 2. 收集出现过的怪物 metadata_id 和区域 id，分批解析
  const allRowsForLookup = [
    ...uniqueRows,
    ...divCardRows,
    ...normalSpecialRows,
    ...restrictedGemRows,
    ...restrictedCurrencyRows
  ]
  const monsterIds = new Set()
  const areaIds = new Set()
  for (const row of allRowsForLookup) {
    for (const m of parseCargoList(row['drop monsters'])) monsterIds.add(m)
    for (const a of parseCargoList(row['drop areas'])) areaIds.add(a)
  }

  const monsterRows = await cargoQueryByInValues({
    tables: 'monsters',
    fields: 'metadata_id,name,is_boss',
    column: 'metadata_id',
    values: [...monsterIds],
    batchSize: 45,
    label: 'monsters'
  })
  const areaRows = await cargoQueryByInValues({
    tables: 'areas',
    fields: 'id,name,act,is_map_area,is_unique_map_area,is_legacy_map_area',
    column: 'id',
    values: [...areaIds],
    batchSize: 60,
    label: 'areas'
  })
  const poedbResult = skipPoedb ? { pairs: new Map(), cardRewards: new Map(), fetchedSources: [] } : await fetchPoedbBilingualPairs()

  const monsterById = new Map()
  for (const m of monsterRows) {
    const id = decodeWikiHtmlEntities(m['metadata id'] || m.metadata_id || '')
    const name = decodeWikiHtmlEntities(m.name || '')
    if (id && name) monsterById.set(id, { id, name, isBoss: m['is boss'] === '1' })
  }

  const areaById = new Map()
  for (const a of areaRows) {
    const id = decodeWikiHtmlEntities(a.id || '')
    const name = decodeWikiHtmlEntities(a.name || '')
    if (id && name) {
      areaById.set(id, {
        id,
        name,
        act: Number(a.act) || 0,
        isMap: a['is map area'] === '1',
        isUniqueMap: a['is unique map area'] === '1',
        isLegacyMap: a['is legacy map area'] === '1'
      })
    }
  }

  // 3. 构建多源中文译名字典（BOSS_PROFIT_CATALOG > 仓库官译 > poedb.tw/cn > 静态译表兜底）
  const dict = loadTranslationSources(poedbResult.pairs, poedbResult.cardRewards)

  // 若启用 PoEDB，动态补查尚未在词库命中的首领/怪物名（节流退避，确保新赛季零漏译）
  if (!skipPoedb) {
    const missingMonsters = []
    for (const m of monsterById.values()) {
      if (m.name && !translateBossName(m.name, dict)) missingMonsters.push(m.name)
    }
    if (missingMonsters.length > 0) {
      console.log(`[itemSourceCatalog] PoEDB 补查 ${missingMonsters.length} 个未译首领/怪物...`)
      const directBosses = await fetchPoedbDirectEntityNames(missingMonsters)
      for (const [k, v] of directBosses.entries()) {
        if (!dict.bossEnToCn.has(k)) dict.bossEnToCn.set(k, v.cn)
      }
      console.log(`[itemSourceCatalog] PoEDB 补查命中 ${directBosses.size}/${missingMonsters.length}`)
    }
  }

  // 4. 聚合 manual acquisition_recipes（拆分为「专属命运卡兑换」与「商贩/碎片合成配方」）
  const divCardNameSet = new Set(divCardRows.map((r) => normalizeLookupKey(decodeWikiHtmlEntities(r.name))))
  const groupedRecipes = new Map()
  for (const r of recipeRowsRaw) {
    const page = decodeWikiHtmlEntities(r.page || '')
    const rid = String(r.rid || '')
    const partName = decodeWikiHtmlEntities(r.part_name || '')
    const amt = Number(r.amt) || 1
    const desc = cleanWikiMarkup(r.desc || '')
    if (!page || !partName) continue
    const groupKey = `${normalizeLookupKey(page)}::${rid}`
    let rec = groupedRecipes.get(groupKey)
    if (!rec) {
      rec = { page, rid, desc, parts: [] }
      groupedRecipes.set(groupKey, rec)
    }
    if (!rec.parts.some((p) => p.nameEn === partName && p.amount === amt)) {
      rec.parts.push({ nameEn: partName, amount: amt })
    }
  }

  const targetDivCardsMap = new Map() // targetEnKey -> [{ cardEn, stackSize, note }]
  const targetVendorRecipesMap = new Map() // targetEnKey -> [{ ingredients: [{ en, cn, amount }], note }]

  for (const rec of groupedRecipes.values()) {
    const targetKey = normalizeLookupKey(rec.page)
    const isSingleDivCard = rec.parts.length === 1 && divCardNameSet.has(normalizeLookupKey(rec.parts[0].nameEn))
    if (isSingleDivCard) {
      // 过滤纯泛随机抽卡（desc 以 "Random " 开头且未指向本具体物品）
      if (/^Random\s+/i.test(rec.desc)) continue
      let list = targetDivCardsMap.get(targetKey)
      if (!list) {
        list = []
        targetDivCardsMap.set(targetKey, list)
      }
      const cardEn = rec.parts[0].nameEn
      if (!list.some((x) => normalizeLookupKey(x.cardEn) === normalizeLookupKey(cardEn))) {
        list.push({
          cardEn,
          stackSize: rec.parts[0].amount,
          note: rec.desc
        })
      }
      continue
    }

    // 商贩配方 / 碎片合成（排除单卡、排除含神秘宝箱等非游戏配方）
    if (rec.parts.length >= 2 || /Vendor recipe|piece|combine|Harbinger/i.test(rec.desc)) {
      if (rec.parts.some((p) => /Mystery Box/i.test(p.nameEn))) continue
      let list = targetVendorRecipesMap.get(targetKey)
      if (!list) {
        list = []
        targetVendorRecipesMap.set(targetKey, list)
      }
      const ingredients = rec.parts.slice(0, 8).map((p) => {
        const translated = translateItemName(p.nameEn, dict)
        return {
          en: p.nameEn,
          ...(translated.cn ? { cn: translated.cn } : {}),
          amount: p.amount
        }
      })
      const sig = ingredients.map((i) => `${i.en}:${i.amount}`).sort().join('|')
      if (!list.some((x) => x._sig === sig)) {
        const noteCn = rec.desc && !/^Vendor recipe$/i.test(rec.desc)
          ? translateRecipeNote(rec.desc, dict)
          : ''
        list.push({
          _sig: sig,
          ingredients,
          ...(noteCn ? { noteCn } : {})
        })
      }
    }
  }

  // 统计译名覆盖率
  const seenBossEn = new Set()
  const translatedBossEn = new Set()
  const seenAreaEn = new Set()
  const translatedAreaEn = new Set()
  const untranslatedBosses = new Set()
  const untranslatedAreas = new Set()

  function resolveBossesForRow(row) {
    const ids = parseCargoList(row['drop monsters'])
    const out = []
    const seen = new Set()
    for (const id of ids) {
      const m = monsterById.get(id)
      const en = m?.name || ''
      if (!en) continue
      const dedupe = normalizeLookupKey(en)
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      seenBossEn.add(en)
      const cn = translateBossName(en, dict)
      if (cn) translatedBossEn.add(en)
      else untranslatedBosses.add(en)
      out.push(cn ? { en, cn } : { en })
    }
    return { ids, list: out }
  }

  function resolveAreasForRow(row) {
    const ids = parseCargoList(row['drop areas'])
    const out = []
    const seen = new Set()
    for (const id of ids) {
      const a = areaById.get(id)
      if (a?.isLegacyMap) continue
      const en = a?.name || ''
      if (!en) continue
      const dedupe = normalizeLookupKey(en)
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      seenAreaEn.add(en)
      const cn = translateAreaName(a || en, dict)
      if (cn) translatedAreaEn.add(en)
      else untranslatedAreas.add(en)
      out.push(cn ? { en, cn } : { en })
    }
    return { ids, list: out }
  }

  // 5. 先构建命运卡条目（方便给暗金/通货关联命运卡时附带掉落地图摘要）
  const cardByEnKey = new Map()
  const items = []

  function buildItemEntry(row, entityType) {
    const en = decodeWikiHtmlEntities(row.name || '').trim()
    if (!en) return null
    const baseEn = decodeWikiHtmlEntities(row['base item'] || '').trim()
    const itemClass = decodeWikiHtmlEntities(row.class || '').trim()
    const isReplica = row['is replica'] === '1' || /^Replica\s+/i.test(en)
    const isDropRestricted = row['is drop restricted'] === '1'
    const dropEnabled = row['drop enabled'] !== '0'
    const dropLevelNum = Number(row['drop level'])
    const dropLevel = Number.isFinite(dropLevelNum) && dropLevelNum > 0 ? Math.round(dropLevelNum) : 0
    const acquisitionTags = parseCargoList(row['acquisition tags'])
    const dropText = cleanWikiMarkup(row['drop text'] || '')
    const rewardText = entityType === 'card' ? cleanWikiMarkup(row.description || '') : ''
    const rewardTextCn = entityType === 'card' ? localizeCardRewardText(rewardText, dict, en) : ''

    const { ids: monsterIdList, list: dropBosses } = resolveBossesForRow(row)
    const { ids: areaIdList, list: dropAreas } = resolveAreasForRow(row)
    const mechanics = inferMechanicsFromTextAndTags({
      acquisitionTags,
      dropText,
      isReplica,
      monsterIds: monsterIdList,
      areaIds: areaIdList
    }, dict)

    const key = normalizeLookupKey(en)
    const rawRecipes = (targetVendorRecipesMap.get(key) || []).map(({ ingredients, noteCn }) => ({
      ingredients,
      ...(noteCn ? { noteCn } : {})
    }))

    const translated = translateItemName(en, dict)
    const baseTranslated = baseEn ? translateItemName(baseEn, dict) : { cn: '', aliasesCn: [] }

    const kind = classifyWikiItemSource({
      entityType,
      isReplica,
      isDropRestricted,
      dropEnabled,
      bosses: dropBosses,
      areas: dropAreas,
      mechanics,
      recipes: rawRecipes,
      dropText
    })

    const noteCn = extractDropNoteCn(dropText, {
      entityType,
      kind,
      dropEnabled,
      replica: isReplica,
      dropBosses,
      dropAreas,
      mechanics,
      recipes: rawRecipes
    })

    const entry = {
      en,
      ...(translated.cn ? { cn: translated.cn } : {}),
      ...(translated.aliasesCn.length ? { aliasesCn: translated.aliasesCn } : {}),
      type: entityType,
      kind,
      ...(baseEn && entityType === 'unique' ? { baseEn } : {}),
      ...(baseTranslated.cn && entityType === 'unique' ? { baseCn: baseTranslated.cn } : {}),
      ...(itemClass ? { itemClass } : {}),
      ...(isReplica ? { replica: true } : {}),
      ...(isDropRestricted ? { restricted: true } : {}),
      ...(!dropEnabled ? { dropEnabled: false } : {}),
      ...(dropLevel > 0 ? { dropLevel } : {}),
      ...(mechanics.length && !(entityType === 'unique' && kind === 'world_drop') ? { mechanics } : {}),
      ...(dropBosses.length ? { dropBosses } : {}),
      ...(dropAreas.length ? { dropAreas } : {}),
      ...(rawRecipes.length ? { recipes: rawRecipes } : {}),
      ...(rewardText ? { rewardText } : {}),
      ...(rewardTextCn ? { rewardTextCn } : {}),
      ...(noteCn ? { noteCn } : {})
    }
    return entry
  }

  for (const row of divCardRows) {
    const entry = buildItemEntry(row, 'card')
    if (!entry) continue
    cardByEnKey.set(normalizeLookupKey(entry.en), entry)
    items.push(entry)
  }

  for (const [rows, entityType] of [
    [uniqueRows, 'unique'],
    [normalSpecialRows, 'special_base'],
    [restrictedGemRows, 'gem'],
    [restrictedCurrencyRows, 'currency']
  ]) {
    for (const row of rows) {
      const entry = buildItemEntry(row, entityType)
      if (!entry) continue
      // 挂载结构化关联命运卡（含掉落地图/Boss摘要）
      const linkedCards = targetDivCardsMap.get(normalizeLookupKey(entry.en)) || []
      if (linkedCards.length > 0) {
        const cardsOut = []
        for (const link of linkedCards) {
          const cardObj = cardByEnKey.get(normalizeLookupKey(link.cardEn))
          if (cardObj && cardObj.dropEnabled === false) continue
          const cardTrans = cardObj?.cn || translateItemName(link.cardEn, dict).cn
          const dropSummary = cardObj ? buildCompactCardDropSummary(cardObj) : ''
          cardsOut.push({
            en: link.cardEn,
            ...(cardTrans ? { cn: cardTrans } : {}),
            stack: link.stackSize,
            ...(dropSummary ? { drop: dropSummary } : {})
          })
        }
        if (cardsOut.length > 0) {
          entry.divinationCards = cardsOut
        }
      }
      items.push(entry)
    }
  }

  // 稳定排序（便于 diff 审阅）
  items.sort((a, b) => {
    if (a.type !== b.type) return a.type.localeCompare(b.type)
    const nameCmp = a.en.localeCompare(b.en)
    if (nameCmp !== 0) return nameCmp
    return (a.baseEn || '').localeCompare(b.baseEn || '')
  })

  const counts = {
    total: items.length,
    unique: items.filter((i) => i.type === 'unique').length,
    uniqueRestricted: items.filter((i) => i.type === 'unique' && i.kind !== 'world_drop').length,
    uniqueWorld: items.filter((i) => i.type === 'unique' && i.kind === 'world_drop').length,
    uniqueWithDivCards: items.filter((i) => i.type === 'unique' && i.divinationCards?.length > 0).length,
    divinationCards: items.filter((i) => i.type === 'card').length,
    specialBases: items.filter((i) => i.type === 'special_base').length,
    gems: items.filter((i) => i.type === 'gem').length,
    currency: items.filter((i) => i.type === 'currency').length,
    vendorRecipes: items.filter((i) => i.recipes?.length > 0).length,
    legacyDisabled: items.filter((i) => i.dropEnabled === false).length
  }

  const itemCnHit = items.filter((i) => Boolean(i.cn)).length
  const coverage = {
    itemsCnPct: items.length ? Number(((itemCnHit / items.length) * 100).toFixed(1)) : 0,
    itemsCnCount: itemCnHit,
    bossesTotal: seenBossEn.size,
    bossesCnCount: translatedBossEn.size,
    bossesCnPct: seenBossEn.size ? Number(((translatedBossEn.size / seenBossEn.size) * 100).toFixed(1)) : 100,
    areasTotal: seenAreaEn.size,
    areasCnCount: translatedAreaEn.size,
    areasCnPct: seenAreaEn.size ? Number(((translatedAreaEn.size / seenAreaEn.size) * 100).toFixed(1)) : 100
  }

  const itemsDigest = sha256Text(JSON.stringify(items))
  const sources = [
    { url: `${WIKI_API_BASE}?action=cargoquery&tables=items,monsters,areas,acquisition_recipes`, sha256: itemsDigest },
    ...poedbResult.fetchedSources
  ]

  const output = {
    schemaVersion: 1,
    patch: resolvedPatch,
    gameVersion: resolvedPatch,
    generatedAt: new Date().toISOString(),
    sources,
    counts,
    coverage,
    items
  }

  validateItemSourceCatalog(output)

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  const jsonText = JSON.stringify(output)
  fs.writeFileSync(outPath, `${jsonText}\n`, 'utf8')
  const sizeKb = (Buffer.byteLength(jsonText, 'utf8') / 1024).toFixed(1)

  console.log(`[itemSourceCatalog] 已写入 ${outPath} (${sizeKb} KB)`)
  console.log('[itemSourceCatalog] 条目统计:', JSON.stringify(counts))
  console.log('[itemSourceCatalog] 中文覆盖率:', JSON.stringify(coverage))
  if (untranslatedBosses.size > 0) {
    console.log(`[itemSourceCatalog] 未译 Boss (${untranslatedBosses.size}):`, [...untranslatedBosses].slice(0, 30).join(', '))
  }
  if (untranslatedAreas.size > 0) {
    console.log(`[itemSourceCatalog] 未译区域 (${untranslatedAreas.size}):`, [...untranslatedAreas].slice(0, 30).join(', '))
  }

  return { output, sizeKb, untranslatedBosses: [...untranslatedBosses], untranslatedAreas: [...untranslatedAreas] }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.check) {
    const data = JSON.parse(fs.readFileSync(args.out, 'utf8'))
    validateItemSourceCatalog(data)
    console.log(`[itemSourceCatalog] --check 通过: ${data.counts?.total} items (patch=${data.patch})`)
  } else {
    generateItemSourceCatalog({
      patch: args.patch,
      outPath: args.out,
      skipPoedb: args.skipPoedb
    }).catch((error) => {
      console.error('[itemSourceCatalog] 生成失败:', error)
      process.exitCode = 1
    })
  }
}
