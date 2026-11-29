import { writeFile, rename } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { load } from 'cheerio'

export const REPOE_URL = 'https://repoe-fork.github.io/mods.min.json'
export const REPOE_BASES_URL = 'https://repoe-fork.github.io/base_items.min.json'
export const REPOE_INDEX_URL = 'https://repoe-fork.github.io/Traditional%20Chinese/'
export const INTERNATIONAL_PATCH = '3.30'

export const SOURCES = [
  ['atlas', 'Maps_low_tier', 5],
  ['atlas', 'Maps_mid_tier', 5],
  ['atlas', 'Maps_top_tier', 5],
  ['atlas', 'Maps_uber_tier', 5],
  ['heist', 'Contracts', 22],
  ['heist', 'Blueprints', 22]
]

const DOMAIN_NAMES = { 5: 'area', 22: 'heist_area' }
const REWARD_EN = /^(?:\+?\(?[\d. —–-]+\)?%\s+)?(?:increased (?:Atlas Drops in this Area|Rarity of Items found in this Area|Pack size)|more (?:Maps|Threads|Currency) found in Area)$/i

export function descriptionLines(html) {
  const $ = load(html || '')
  $('.secondary, .badge').remove()
  $('br').replaceWith('\n')
  return $.root().text().split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

export function parseModsView(html, domain) {
  const raw = html.match(/new ModsView\((\{[^\n]+\})\)/)?.[1]
  if (!raw) throw new Error('缺少 ModsView 数据')
  const data = JSON.parse(raw)
  if (data.opt?.ModDomainsID !== domain || !Array.isArray(data.normal)) throw new Error('词缀域不匹配')
  return data.normal.filter(m => Number(m.DropChance) > 0 && ['1', '2'].includes(String(m.ModGenerationTypeID)))
}

function normalizeComparisonText(lines) {
  return lines
    .map(line => String(line || '')
      .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
      .replace(/\[([^\]]+)\]/g, '$1')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .sort()
    .join('|')
}

export function resolveRePoeModId(rawMod, domain, displayLines, mods) {
  const directId = decodeURIComponent(rawMod.hover || '').split(/[\\/]/).at(-1)
  if (directId && mods[directId]) return directId
  const domainName = DOMAIN_NAMES[domain]
  const side = String(rawMod.ModGenerationTypeID) === '1' ? 'prefix' : 'suffix'
  const level = Number(rawMod.Level)
  const groupsKey = [...(rawMod.ModFamilyList || [])].sort().join()
  const targetText = normalizeComparisonText(displayLines)
  const matches = Object.entries(mods).filter(([, candidate]) => (
    candidate.domain === domainName &&
    candidate.generation_type === side &&
    candidate.required_level === level &&
    [...(candidate.groups || [])].sort().join() === groupsKey &&
    (!rawMod.Name || candidate.name === rawMod.Name) &&
    normalizeComparisonText(String(candidate.text || '').split('\n')) === targetText
  ))
  if (matches.length !== 1) {
    throw new Error(`无法唯一解析 RePoE 词缀身份: ${directId || rawMod.Name} (${matches.length})`)
  }
  return matches[0][0]
}

export function auditAdditionalRules(mods) {
  const compact = ([id, m]) => ({
    id,
    side: m.generation_type,
    groups: m.groups,
    level: m.required_level,
    stats: m.stats,
    spawnWeights: m.spawn_weights,
    generationWeights: m.generation_weights,
    addsTags: m.adds_tags
  })
  return {
    conditionalAtlasAffixes: Object.entries(mods)
      .filter(([, m]) => m.domain === 'area' && ['prefix', 'suffix'].includes(m.generation_type) && m.spawn_weights.some(w => w.weight > 0 && w.tag.startsWith('has_uber_map_')))
      .map(compact)
  }
}

function record(id, lines, mods) {
  const m = mods[id]
  if (!m || !m.groups?.length || !Array.isArray(m.stats) || !lines.length) throw new Error(`不完整词缀: ${id}`)
  return {
    id,
    side: m.generation_type,
    groups: m.groups,
    level: m.required_level,
    lines,
    stats: m.stats,
    spawnWeights: m.spawn_weights,
    generationWeights: m.generation_weights,
    addsTags: m.adds_tags
  }
}

export async function generateInternationalMapFeasibilityData({ fetchImpl = fetch, now = new Date() } = {}) {
  const sources = []
  async function get(url) {
    let response
    try { response = await fetchImpl(url, { signal: AbortSignal.timeout(30000) }) }
    catch (error) { throw new Error(`获取来源失败 ${url}: ${error.message}`, { cause: error }) }
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    const text = await response.text()
    sources.push({ url, sha256: createHash('sha256').update(text).digest('hex') })
    return text
  }

  const mods = JSON.parse(await get(REPOE_URL))
  const index = await get(REPOE_INDEX_URL)
  const version = index.match(/PoE version\s+(\d+\.\d+(?:\.\d+)*)/i)?.[1]
  if (!version?.startsWith(`${INTERNATIONAL_PATCH}.`)) {
    throw new Error(`RePoE 版本与国际服 ${INTERNATIONAL_PATCH} 不一致: ${version || 'unknown'}`)
  }
  const bases = JSON.parse(await get(REPOE_BASES_URL))
  const additionalRules = auditAdditionalRules(mods)
  const heistBases = Object.entries(bases).filter(([, b]) => ['HeistContract', 'HeistBlueprint'].includes(b.item_class))
  const heistExtras = Object.values(mods).filter(m => (
    (m.domain === 'heist_area' && !['prefix', 'suffix'].includes(m.generation_type)) ||
    (m.domain !== 'heist_area' && m.spawn_weights.some(w => ['heist_contract', 'heist_blueprint'].includes(w.tag) && w.weight > 0))
  ))
  const heistComplete = heistBases.length > 0 && heistBases.every(([, b]) => !b.implicits.length) && heistExtras.length === 0

  const pools = []
  let hasAtlasDropsSentinel = false
  let hasThreadsSentinel = false
  for (const [kind, page, domain] of SOURCES) {
    const sourceUrl = `https://poedb.tw/us/${page}`
    const html = await get(sourceUrl)
    if (kind === 'atlas' && html.includes('Atlas Drops')) hasAtlasDropsSentinel = true
    if (kind === 'atlas' && (html.includes('more Threads found in Area') || html.includes('Threads</a> found in Area'))) hasThreadsSentinel = true
    const raw = parseModsView(html, domain)
    const records = raw.map(m => {
      const displayLines = descriptionLines(m.str)
      const id = resolveRePoeModId(m, domain, displayLines, mods)
      // PoEDB appends per-affix map reward contributions; copied map explicit modifiers do not include these.
      const matchLines = kind === 'atlas' ? displayLines.filter(line => !REWARD_EN.test(line)) : displayLines
      const result = { ...record(id, matchLines, mods), displayLines }
      const expectedSide = String(m.ModGenerationTypeID) === '1' ? 'prefix' : 'suffix'
      if (result.side !== expectedSide || result.level !== Number(m.Level) || [...result.groups].sort().join() !== [...m.ModFamilyList].sort().join()) {
        throw new Error(`POEDB/RePoE 不一致: ${id}`)
      }
      return result
    })
    pools.push({
      id: page,
      kind,
      sourceUrl,
      maxLevel: 100,
      prefixLimit: 3,
      suffixLimit: 3,
      counts: [4, 5, 6],
      complete: true,
      mods: records
    })
  }
  if (!hasAtlasDropsSentinel || !hasThreadsSentinel) {
    throw new Error('国际服 3.30 地图来源缺少 Atlas Drops 或 Threads 哨兵')
  }

  return {
    schemaVersion: 1,
    server: 'international',
    language: 'en',
    gameVersion: INTERNATIONAL_PATCH,
    sourceGameVersion: version,
    snapshotDate: now.toISOString().slice(0, 10),
    sources,
    coverage: {
      atlas: {
        complete: false,
        reasons: ['T17 灾厄地图条件生成词缀的生成顺序尚未完整接入', '附魔及特殊底子的非品质属性修正尚未完整核实'],
        conditionalAffixes: additionalRules.conditionalAtlasAffixes
      },
      chart: {
        complete: false,
        reasons: ['国际服 3.30 暂未适配航海海图制作']
      },
      heist: {
        complete: heistComplete,
        reasons: heistComplete ? [] : ['契约蓝图出现尚未核实的隐式或额外生成规则'],
        bases: heistBases.map(([id, b]) => ({ id, tags: b.tags, implicits: b.implicits })),
        quality: { maximum: 0, reason: 'HeistContract / HeistBlueprint 不属于地图品质通货适用的 Map 类别' }
      }
    },
    pools
  }
}

async function main() {
  const result = await generateInternationalMapFeasibilityData()
  const target = new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url)
  const candidate = new URL(`${target.href}.next`)
  await writeFile(candidate, JSON.stringify(result, null, 2) + '\n')
  await rename(candidate, target)
  console.log(`Generated international ${result.sourceGameVersion} (${result.snapshotDate})`)
  console.log(result.pools.map(p => `${p.id}: ${p.mods.length}`).join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
