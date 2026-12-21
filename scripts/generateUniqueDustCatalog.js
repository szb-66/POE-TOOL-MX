import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const CN_CATALOG_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'catalog.json')
const EN_CATALOG_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'catalog.international.json')
const OUTPUT_PATH = path.join(ROOT_DIR, 'electron', 'modules', 'priceCheck', 'uniqueDustCatalog.json')

const POEDB_CN_URL = 'https://poedb.tw/cn/Kingsmarch'
const POEDB_US_URL = 'https://poedb.tw/us/Kingsmarch'

const DISENCHANTABLE_CATEGORIES = new Set(['weapon', 'armour', 'accessory'])
const NON_DISENCHANTABLE_NAMES = new Set([
  'Curio of Consumption',
  'Curio of Absorption',
  'Curio of Potential',
  'Curio of Decay',
  'First Piece of Focus',
  'Second Piece of Focus',
  'Third Piece of Focus',
  'Fourth Piece of Focus',
  'First Piece of Directions',
  'Second Piece of Directions',
  'Third Piece of Directions',
  'First Piece of Brutality',
  'Second Piece of Brutality',
  'Third Piece of Brutality',
  'First Piece of Storms',
  'Second Piece of Storms',
  'Third Piece of Storms',
  'First Piece of the Arcane',
  'Second Piece of the Arcane',
  'Third Piece of the Arcane',
  'First Piece of Time',
  'Second Piece of Time',
  'The Megalomaniac'
])

// 已知国服与国际服存在极少数底材译名或 PoEDB 译名细节差异时的兜底映射（由官方目录核实）
const MANUAL_BASE_CN_OVERRIDES = {
  Warped_Timepiece: '青玉护身符',
  Timetwist: '月光石戒指'
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

export function extractPoedbDisenchantRows(html) {
  const start = html.indexOf('id="Disenchant"')
  if (start < 0) throw new Error('PoEDB 页面未找到 Disenchant 数据区')
  const end = html.indexOf('</table>', start)
  if (end < 0) throw new Error('PoEDB Disenchant 表格结构异常')
  const tableHtml = html.slice(start, end)
  const rowPattern = /<tr><td><a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a><\/td><td>([0-9.]+)<\/td><td>([0-9]+)<\/td><td>([0-9]+)<\/td><\/tr>/g
  const rows = []
  let match
  while ((match = rowPattern.exec(tableHtml)) !== null) {
    const val = Number(match[3])
    if (!Number.isFinite(val) || val <= 0) continue
    rows.push({
      href: decodeHtmlEntities(match[1]),
      name: decodeHtmlEntities(match[2]),
      val,
      ilvl84: Number(match[4]) || 0,
      ilvl84q20: Number(match[5]) || 0
    })
  }
  return rows
}

function normalizeRootCategory(category) {
  const raw = String(category || '').trim().toLowerCase()
  if (!raw) return ''
  return raw.split('.')[0]
}

function indexCatalogUniques(catalog) {
  const byName = new Map()
  for (const item of catalog?.items || []) {
    if (!item?.unique || !item.name) continue
    const list = byName.get(item.name) || []
    list.push({
      name: String(item.name).trim(),
      baseType: String(item.baseType || '').trim(),
      category: normalizeRootCategory(item.category)
    })
    byName.set(item.name, list)
  }
  return byName
}

function uniqueNonEmpty(values) {
  return [...new Set(values.map((v) => String(v || '').trim()).filter(Boolean))]
}

async function fetchHtml(url) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PoeToolDustSync/1.0',
      Accept: 'text/html,application/xhtml+xml'
    }
  })
  if (!response.ok) {
    throw new Error(`抓取 ${url} 失败：HTTP ${response.status}`)
  }
  return await response.text()
}

async function main() {
  console.log('[uniqueDustCatalog] 正在同步 PoEDB 中/英文 Kingsmarch Disenchant 数据…')
  const [cnHtml, usHtml] = await Promise.all([fetchHtml(POEDB_CN_URL), fetchHtml(POEDB_US_URL)])
  const cnRows = extractPoedbDisenchantRows(cnHtml)
  const usRows = extractPoedbDisenchantRows(usHtml)

  if (!cnRows.length || !usRows.length) {
    throw new Error(`PoEDB 提取结果为空（cn=${cnRows.length}, us=${usRows.length}）`)
  }

  const cnCatalog = JSON.parse(fs.readFileSync(CN_CATALOG_PATH, 'utf8'))
  const enCatalog = JSON.parse(fs.readFileSync(EN_CATALOG_PATH, 'utf8'))
  const cnByName = indexCatalogUniques(cnCatalog)
  const enByName = indexCatalogUniques(enCatalog)

  const cnByHref = new Map(cnRows.map((row) => [row.href, row]))
  const usByHref = new Map(usRows.map((row) => [row.href, row]))
  const allHrefs = uniqueNonEmpty([...usRows.map((r) => r.href), ...cnRows.map((r) => r.href)])

  // 检测中文重名条目（例如：时空扭曲、妄想症）
  const cnNameCount = new Map()
  for (const row of cnRows) {
    cnNameCount.set(row.name, (cnNameCount.get(row.name) || 0) + 1)
  }

  const items = []
  let disenchantableCount = 0
  let nonDisenchantableCount = 0

  for (const href of allHrefs) {
    const us = usByHref.get(href)
    const cn = cnByHref.get(href)
    const enName = us?.name || ''
    const cnName = cn?.name || ''
    const val = us?.val ?? cn?.val
    if (!Number.isFinite(val) || val <= 0 || (!enName && !cnName)) continue

    const enMatches = enName ? (enByName.get(enName) || []) : []
    const cnMatches = cnName ? (cnByName.get(cnName) || []) : []

    const categories = uniqueNonEmpty([
      ...enMatches.map((m) => m.category),
      ...(cnNameCount.get(cnName) === 1 ? cnMatches.map((m) => m.category) : [])
    ])
    const category = categories[0] || ''

    const baseEnList = uniqueNonEmpty(enMatches.map((m) => m.baseType))
    let baseCnList = cnNameCount.get(cnName) === 1
      ? uniqueNonEmpty(cnMatches.map((m) => m.baseType))
      : []

    if (MANUAL_BASE_CN_OVERRIDES[href]) {
      baseCnList = [MANUAL_BASE_CN_OVERRIDES[href]]
    }

    const isBlockedName = NON_DISENCHANTABLE_NAMES.has(enName)
    // 若官方目录命中了明确非装备大类（如 jewel/flask/map/gem/currency/card），标记为不可分解；
    // 若命中 weapon/armour/accessory 则标记为可分解；未在目录中收录的冷门/遗产条目保留 null，由运行时装备大类白名单兜底判定。
    let disenchantable = null
    if (isBlockedName) {
      disenchantable = false
    } else if (category) {
      disenchantable = DISENCHANTABLE_CATEGORIES.has(category)
    }

    if (disenchantable === true) disenchantableCount += 1
    else if (disenchantable === false) nonDisenchantableCount += 1

    const entry = {
      id: href,
      en: enName,
      cn: cnName,
      val
    }
    if (category) entry.category = category
    if (baseEnList.length) entry.baseEn = baseEnList.length === 1 ? baseEnList[0] : baseEnList
    if (baseCnList.length) entry.baseCn = baseCnList.length === 1 ? baseCnList[0] : baseCnList
    if (disenchantable !== null) entry.disenchantable = disenchantable

    items.push(entry)
  }

  const output = {
    schemaVersion: 1,
    gameVersion: cnCatalog?.gameVersion || enCatalog?.gameVersion || '3.30.0',
    generatedAt: new Date().toISOString(),
    sources: [POEDB_CN_URL, POEDB_US_URL],
    formula: '5 * Math.floor(25 * val * clamp(ilvl - 64, 1, 20) * (1 + 0.5 * (influences + corruptedImplicits) + 2 * quality / 100) + 0.01)',
    counts: {
      total: items.length,
      disenchantable: disenchantableCount,
      nonDisenchantable: nonDisenchantableCount,
      unknownCategory: items.length - disenchantableCount - nonDisenchantableCount
    },
    items
  }

  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8')
  console.log(`[uniqueDustCatalog] 已写入 ${OUTPUT_PATH}`)
  console.log('[uniqueDustCatalog] 统计:', JSON.stringify(output.counts))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('[uniqueDustCatalog] 生成失败:', error)
    process.exitCode = 1
  })
}
