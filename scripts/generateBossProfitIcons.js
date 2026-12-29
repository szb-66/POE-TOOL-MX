import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOSS_PROFIT_CATALOG, collectCatalogPricingItems } from '../shared/bossProfitCatalog.js'
import { resolvePriceCurrencyIcon } from '../src/domains/priceCheck/priceCurrencyIcons.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const outputRoot = path.resolve(dirname, '..', 'src', 'assets', 'images', 'boss-profit')
const uniqueCatalogPath = path.resolve(dirname, '..', 'electron', 'assets', 'unique-items', 'catalog.json')

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const HEADERS = { 'user-agent': 'PoE-CN-Helper/2.10 boss-profit-icon-sync' }

function stripDisplayQualifier(name = '') {
  return String(name || '')
    .replace(/[（(][^）)]*(?:词|圈|普通|巨大|Massive|Lv\d+)[^）)]*[）)]/gi, '')
    .trim()
}

function toUniqueSlug(name = '') {
  return String(name || '').trim().replace(/['’]/g, '').replaceAll(' ', '_').toLowerCase()
}

function fileNameForItemKey(itemKey) {
  const slug = String(itemKey || '')
    .replace(/^[a-z0-9_]+:/i, '')
    .replace(/[^a-z0-9-]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
  return `${slug}.png`
}

async function fetchChecked(url, label) {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`${label} 请求失败：HTTP ${response.status} (${url})`)
  return response
}

async function fetchPngBuffer(url, label) {
  const response = await fetchChecked(url, label)
  const buf = Buffer.from(await response.arrayBuffer())
  if (buf.length < 64 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`${label} 返回内容不是有效 PNG (${url})`)
  }
  return buf
}

async function resolveWikiIconUrls(itemNames) {
  if (!itemNames.length) return new Map()
  const where = itemNames.map((n) => `items.name="${n.replace(/"/g, '\\"')}"`).join(' OR ')
  const cargoUrl = `https://www.poewiki.net/w/api.php?action=cargoquery&tables=items&fields=items.name,items.inventory_icon&where=${encodeURIComponent(where)}&limit=100&format=json`
  const cargo = await (await fetchChecked(cargoUrl, 'poewiki cargoquery')).json()
  const nameToFile = new Map()
  for (const row of cargo?.cargoquery || []) {
    const rawName = String(row?.title?.name || '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').trim()
    const rawFile = String(row?.title?.['inventory icon'] || '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').trim()
    if (rawName && rawFile && !nameToFile.has(rawName.toLowerCase())) {
      nameToFile.set(rawName.toLowerCase(), rawFile)
    }
  }
  const files = [...new Set(nameToFile.values())]
  if (!files.length) return new Map()

  const infoUrl = `https://www.poewiki.net/w/api.php?action=query&titles=${encodeURIComponent(files.join('|'))}&prop=imageinfo&iiprop=url&format=json`
  const info = await (await fetchChecked(infoUrl, 'poewiki imageinfo')).json()
  const fileToUrl = new Map()
  for (const page of Object.values(info?.query?.pages || {})) {
    const url = page?.imageinfo?.[0]?.url
    if (page?.title && url) fileToUrl.set(page.title.toLowerCase(), url)
  }

  const out = new Map()
  for (const [nameKey, fileTitle] of nameToFile.entries()) {
    const url = fileToUrl.get(fileTitle.toLowerCase())
    if (url) out.set(nameKey, url)
  }
  return out
}

const { readFileSync } = await import('node:fs')
const uniqueCatalog = JSON.parse(readFileSync(uniqueCatalogPath, 'utf8'))
const uniqueByCn = new Set(uniqueCatalog.items.map((u) => String(u.name || '').trim()).filter(Boolean))
const uniqueBySlug = new Set(uniqueCatalog.items.map((u) => String(u.englishSlug || '').trim().toLowerCase()).filter(Boolean))

const allItems = collectCatalogPricingItems(BOSS_PROFIT_CATALOG)
const targets = allItems.filter((item) => {
  const cleanCn = stripDisplayQualifier(item.nameCn)
  const cleanEn = stripDisplayQualifier(item.nameEn)
  const inUnique = uniqueByCn.has(cleanCn)
    || uniqueBySlug.has(toUniqueSlug(cleanEn))
    || (item.aliasesEn || []).some((a) => uniqueBySlug.has(toUniqueSlug(a)))
  const inCurrency = Boolean(resolvePriceCurrencyIcon(cleanEn, cleanCn))
  return !inUnique && !inCurrency
})

console.log(`待同步 Boss 专属非传奇/非基础通货图标数量: ${targets.length}`)

const cnStatic = await (await fetchChecked('https://poe.game.qq.com/api/trade/data/static', '国服官方静态目录')).json()
const cnStaticByText = new Map()
for (const group of cnStatic?.result || []) {
  for (const entry of group?.entries || []) {
    if (entry?.text && entry?.image) {
      const key = String(entry.text).trim().toLowerCase()
      if (!cnStaticByText.has(key)) cnStaticByText.set(key, `https://poe.game.qq.com${entry.image}`)
    }
  }
}

const ninjaGems = await (await fetchChecked('https://poe.ninja/poe1/api/economy/stash/current/item/overview?league=Standard&type=SkillGem', 'poe.ninja 技能石目录')).json()
const ninjaGemByName = new Map()
for (const line of ninjaGems?.lines || []) {
  if (line?.name && line?.icon) {
    const key = String(line.name).trim().toLowerCase()
    if (!ninjaGemByName.has(key)) ninjaGemByName.set(key, line.icon)
  }
}

const wikiNamesNeeded = targets
  .filter((item) => !cnStaticByText.has(stripDisplayQualifier(item.nameCn).toLowerCase()) && !ninjaGemByName.has(stripDisplayQualifier(item.nameEn).toLowerCase()))
  .map((item) => stripDisplayQualifier(item.nameEn))

const wikiIconByName = await resolveWikiIconUrls(wikiNamesNeeded)

await mkdir(outputRoot, { recursive: true })
let totalBytes = 0
const manifest = []

for (const item of targets) {
  const cleanCn = stripDisplayQualifier(item.nameCn)
  const cleanEn = stripDisplayQualifier(item.nameEn)
  const url = cnStaticByText.get(cleanCn.toLowerCase())
    || ninjaGemByName.get(cleanEn.toLowerCase())
    || wikiIconByName.get(cleanEn.toLowerCase())
    || ''
  if (!url) {
    throw new Error(`无法定位图标源: ${item.itemKey} (${item.nameCn} / ${item.nameEn})`)
  }
  const fileName = fileNameForItemKey(item.itemKey)
  const buf = await fetchPngBuffer(url, `${item.itemKey} (${item.nameEn})`)
  await writeFile(path.join(outputRoot, fileName), buf)
  totalBytes += buf.length
  manifest.push({ itemKey: item.itemKey, fileName, bytes: buf.length })
  console.log(`  OK ${fileName} (${buf.length} bytes) <- ${item.nameEn}`)
}

console.log(`同步完成: ${manifest.length} 个图标，总计 ${(totalBytes / 1024).toFixed(1)} KB`)
