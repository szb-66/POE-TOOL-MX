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

async function fetchPoedbBilingualPairs() {
  const pairs = new Map()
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
      fetchedSources.push({ url: cnUrl, sha256: sha256Text(cnHtml) })
      console.log(`[itemSourceCatalog] PoEDB ${page}: paired ${matched}`)
      await sleep(150)
    } catch (error) {
      console.warn(`[itemSourceCatalog] PoEDB ${page} 抓取失败（已降级使用本地词库）:`, error.message)
    }
  }
  return { pairs, fetchedSources }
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

function loadTranslationSources(poedbPairs = new Map()) {
  const staticTrans = JSON.parse(fs.readFileSync(TRANSLATIONS_PATH, 'utf8'))

  const itemEnToCn = new Map()
  const itemAliasesByEn = new Map()
  const bossEnToCn = new Map()
  const areaEnToCn = new Map()
  const mechanicEnToCn = new Map()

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

  // 4. 静态译表中的机制 / Boss（已核准国服官译，不覆盖 BOSS_PROFIT_CATALOG）/ 玩家常用别名
  for (const [en, cn] of Object.entries(staticTrans.mechanics || {})) {
    mechanicEnToCn.set(normalizeLookupKey(en), cn)
  }
  for (const [en, cn] of Object.entries(staticTrans.bosses || {})) {
    registerBoss(en, cn)
  }
  for (const [en, aliases] of Object.entries(staticTrans.itemAliases || {})) {
    for (const alias of aliases || []) addAlias(en, alias)
  }

  // 5. PoEDB 实时双语配对补齐（不覆盖高优先级国服官方译名，同时补充别名）
  for (const [key, { en, cn }] of poedbPairs.entries()) {
    registerItem(en, cn)
    registerBoss(en, cn)
    registerArea(en, cn)
    if (en.endsWith(' Map')) {
      registerArea(en.slice(0, -4), cn.replace(/地图$/, ''))
    }
    void key
  }

  // 6. 静态区域译表（最低优先级兜底，补全未在官方目录 / 剧情目录 / PoEDB 出现的特殊区域，绝不覆盖上述国服官方源）
  for (const [en, cn] of Object.entries(staticTrans.areas || {})) {
    registerArea(en, cn)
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
  'abyss item': '深渊物品'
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

  // 六连底材前缀：如 "Six-Link Harbinger Bow"
  const sixLinkMatch = norm.match(/^Six-Link\s+(.+)$/i)
  if (sixLinkMatch) {
    const baseCn = lookupCardRewardItemCn(sixLinkMatch[1], dict)
    if (baseCn) return `六连 ${baseCn}`
  }

  return norm
}

export function localizeCardRewardText(rawRewardText = '', dict = null) {
  const text = String(rawRewardText || '').trim()
  if (!text || !dict) return ''
  const parts = text.split('；').map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return ''
  const translated = parts.map((part, idx) => translateCardRewardClause(part, dict, idx === 0))
  const joined = translated.join(' · ')
  return /[\u3400-\u9fff]/u.test(joined) ? joined : ''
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
  const poedbResult = skipPoedb ? { pairs: new Map(), fetchedSources: [] } : await fetchPoedbBilingualPairs()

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

  // 3. 构建多源中文译名字典
  const dict = loadTranslationSources(poedbResult.pairs)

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
        list.push({
          _sig: sig,
          ingredients,
          ...(rec.desc && !/^Vendor recipe$/i.test(rec.desc) ? { note: rec.desc } : {})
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
    const rewardTextCn = entityType === 'card' && rewardText ? localizeCardRewardText(rewardText, dict) : ''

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
    const rawRecipes = (targetVendorRecipesMap.get(key) || []).map(({ ingredients, note }) => ({
      ingredients,
      ...(note ? { note } : {})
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
      ...(dropText ? { dropText } : {})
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
