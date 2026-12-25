import { writeFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { load } from 'cheerio'
import { CRAFTING_SEASON_BASELINE } from '../../shared/seasonBaseline.js'

export const REPOE_URL = 'https://repoe-fork.github.io/mods.min.json'
export const REPOE_BASES_URL = 'https://repoe-fork.github.io/base_items.min.json'
export const REPOE_INDEX_URL = 'https://repoe-fork.github.io/Traditional%20Chinese/'

// 从项目最新赛季基线派生主次版本号（如 3.30.0 -> 3.30），供国服与国际服双服共享，避免版本滞后。
export const MAP_FEASIBILITY_PATCH = String(CRAFTING_SEASON_BASELINE.patch || '3.30')
  .split('.')
  .slice(0, 2)
  .join('.')

export const SOURCES = [
  ['atlas', 'Maps_low_tier', 5],
  ['atlas', 'Maps_mid_tier', 5],
  ['atlas', 'Maps_top_tier', 5],
  ['atlas', 'Maps_uber_tier', 5],
  ['heist', 'Contracts', 22],
  ['heist', 'Blueprints', 22]
]

const DOMAIN_NAMES = { 5: 'area', 22: 'heist_area' }

// PoEDB 会在词缀描述后附加单条词缀的奖励贡献行；游戏内复制地图外延词缀不含这些行（汇总在顶部属性区）。
export const REWARD_LINE_EN = /^(?:\+?\(?[\d. —–-]+\)?%\s+)?(?:increased (?:Atlas Drops in this Area|Rarity of Items found in this Area|Pack size)|more (?:Maps|Threads|Currency) found in Area)$/i
export const REWARD_LINE_CN = /^(?:区域内的异界图鉴掉落提高|该区域物品掉落数量提高|该地图的物品稀有度提高|怪物群规模扩大|区域内找到的(?:地图|通货|丝线|丝缕|圣甲虫)(?:数量)?总增)/

// 国服客户端/市集官方译文与 PoEDB CN 网页存在极个别字面差异（如“冻结” vs PoEDB “冰冻”），
// 在生成国服离线匹配行时对齐至国服实机译文，确保 100% 匹配候选目录与玩家复制文本。
const CN_POEDB_LINE_FIXES = Object.freeze({
  '所有怪物的伤害都可以点燃、冰冻和感电': '所有怪物的伤害都可以点燃、冻结和感电'
})

function normalizeCnMatchLine(line) {
  return CN_POEDB_LINE_FIXES[line] || line
}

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

export function chartRows(html) {
  const $ = load(html)
  return $('#MapDeepWaterChartMods tbody tr').toArray().map(row => {
    const cells = $(row).children('td')
    return {
      level: Number(cells.eq(0).text()),
      side: /前缀|Prefix/.test(cells.eq(1).text()) ? 'prefix' : /后缀|Suffix/.test(cells.eq(1).text()) ? 'suffix' : null,
      lines: descriptionLines(cells.eq(2).html())
    }
  }).filter(row => row.side)
}

const textShape = text => text
  .split('\n')
  .map(s => s.toLowerCase().replace(/grasping vines/g, 'grasping vine').replace(/[^a-z]/g, ''))
  .filter(Boolean)
  .sort()
  .join('|')

const isChartRewardLine = s => /in adjacent Areas/i.test(s)
  || /[+\-]%/.test(s)
  || /^\+?\(?[\d. —–-]+\)?%\s+increased (?:Quantity|Rarity|Pack size|Atlas Drops|Dead Man's Sulphur)/i.test(s)

export function joinChartRows(english, chinese, mods) {
  if (!english.length || english.length !== chinese.length) throw new Error('海图中英文表格不一致')
  const entries = Object.entries(mods).filter(([, m]) => m.domain === 'deepwater_chart' && ['prefix', 'suffix'].includes(m.generation_type))
  return english.map((row, i) => {
    const cn = chinese[i]
    if (row.level !== cn.level || row.side !== cn.side) throw new Error('海图行身份不一致')
    const primary = row.lines.filter(s => !isChartRewardLine(s)).join('\n')
    const targetShape = textShape(primary)
    const matches = entries.filter(([, m]) => {
      if (m.required_level !== row.level || m.generation_type !== row.side) return false
      const modPrimary = String(m.text || '').split('\n').filter(s => !isChartRewardLine(s)).join('\n')
      return textShape(modPrimary) === targetShape || textShape(m.text || '') === targetShape
    })
    if (matches.length !== 1) throw new Error(`海图身份无法唯一匹配: ${primary} (${matches.length})`)
    return { id: matches[0][0], lines: cn.lines }
  })
}

function normalizeComparisonText(lines) {
  return lines
    .map(line => String(line || '')
      .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
      .replace(/\[([^\]]+)\]/g, '$1')
      .replace(/-?\(\s*-?(\d+(?:\.\d+)?)\s*[—–-]\s*-?(\d+(?:\.\d+)?)\s*\)/g, (_, a, b) => {
        const na = Number(a), nb = Number(b)
        return na <= nb ? `(${a}-${b})` : `(${b}-${a})`
      })
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .sort()
    .join('|')
}

const PAGE_BASE_TAGS = {
  Maps_low_tier: ['low_tier_map', 'default'],
  Maps_mid_tier: ['mid_tier_map', 'default'],
  Maps_top_tier: ['top_tier_map', 'default'],
  Maps_uber_tier: ['uber_tier_map', 'default'],
  Contracts: ['heist_contract', 'default'],
  Blueprints: ['heist_blueprint', 'default']
}

function resolveCandidatePageWeight(candidate, page) {
  const tags = PAGE_BASE_TAGS[page]
  if (!tags) return null
  const tagSet = new Set(tags)
  for (const entry of candidate.spawn_weights || []) {
    if (tagSet.has(entry.tag)) return Number(entry.weight) || 0
  }
  return 0
}

export function resolveRePoeModId(rawMod, domain, displayLines, mods, page = null) {
  const directId = decodeURIComponent(rawMod.hover || '').split(/[\\/]/).at(-1)
  if (directId && mods[directId]) return directId
  const domainName = DOMAIN_NAMES[domain]
  const side = String(rawMod.ModGenerationTypeID) === '1' ? 'prefix' : 'suffix'
  const level = Number(rawMod.Level)
  const groupsKey = [...(rawMod.ModFamilyList || [])].sort().join()
  const targetText = normalizeComparisonText(displayLines)
  const dropChance = Number(rawMod.DropChance)
  const structuralMatches = Object.entries(mods).filter(([, candidate]) => (
    candidate.domain === domainName &&
    candidate.generation_type === side &&
    candidate.required_level === level &&
    [...(candidate.groups || [])].sort().join() === groupsKey &&
    (!rawMod.Name || candidate.name === rawMod.Name)
  ))
  let matches = structuralMatches.filter(([, candidate]) => (
    normalizeComparisonText(String(candidate.text || '').split('\n')) === targetText
  ))
  if (matches.length === 0 && page) {
    // 极少数词缀存在单复数模板渲染差异（如 "1 random Shrine Buffs" vs "a random Shrine Buff"），
    // 若结构元数据 + 页面 spawn_weights 精确权重已能唯一确定，则安全收敛。
    matches = structuralMatches.filter(([, candidate]) => resolveCandidatePageWeight(candidate, page) === dropChance)
  }
  if (matches.length > 1 && page) {
    const byWeight = matches.filter(([, candidate]) => resolveCandidatePageWeight(candidate, page) === dropChance)
    if (byWeight.length > 0) matches = byWeight
  }
  if (matches.length > 1 && page) {
    const byPositiveWeight = matches.filter(([, candidate]) => (resolveCandidatePageWeight(candidate, page) || 0) > 0)
    if (byPositiveWeight.length > 0) matches = byPositiveWeight
  }
  if (matches.length !== 1) {
    throw new Error(`无法唯一解析 RePoE 词缀身份: ${directId || rawMod.Name} (${matches.length})`)
  }
  return matches[0][0]
}

export function auditAdditionalRules(mods, bases = null) {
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
  const result = {
    conditionalAtlasAffixes: Object.entries(mods)
      .filter(([, m]) => m.domain === 'area' && ['prefix', 'suffix'].includes(m.generation_type) && m.spawn_weights.some(w => w.weight > 0 && w.tag.startsWith('has_uber_map_')))
      .map(compact)
  }
  if (bases) {
    result.chartBases = Object.entries(bases)
      .filter(([, b]) => b.item_class === 'DeepwaterChart')
      .map(([id, b]) => ({ id, name: b.name, tags: b.tags, implicits: b.implicits }))
    result.chartNonAffixes = Object.entries(mods)
      .filter(([, m]) => m.domain === 'deepwater_chart' && !['prefix', 'suffix'].includes(m.generation_type))
      .map(compact)
  }
  return result
}

function buildModRecord(id, lines, mods) {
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

function normalizeNumberSignature(lines) {
  return lines
    .join('\n')
    .match(/[+-]?\d+(?:\.\d+)?/g)
    ?.join(',') || ''
}

function modPairingKey(rawMod) {
  const groups = [...(rawMod.ModFamilyList || [])].sort().join(',')
  return `${groups}|${rawMod.ModGenerationTypeID}|${Number(rawMod.Level)}|${Number(rawMod.DropChance)}`
}

export function pairCnAndUsMods(cnRaw, usRaw) {
  if (!Array.isArray(cnRaw) || !Array.isArray(usRaw) || cnRaw.length !== usRaw.length) {
    throw new Error(`PoEDB 中英文词缀条数不一致: cn=${cnRaw?.length ?? 0}, us=${usRaw?.length ?? 0}`)
  }
  const usByKey = new Map()
  for (let i = 0; i < usRaw.length; i += 1) {
    const key = modPairingKey(usRaw[i])
    if (!usByKey.has(key)) usByKey.set(key, [])
    usByKey.get(key).push({ raw: usRaw[i], index: i, used: false })
  }
  const pairs = []
  for (let i = 0; i < cnRaw.length; i += 1) {
    const cnMod = cnRaw[i]
    const key = modPairingKey(cnMod)
    const bucket = (usByKey.get(key) || []).filter(entry => !entry.used)
    if (!bucket.length) {
      throw new Error(`PoEDB 中文词缀缺少对应英文项: ${key} (${cnMod.Name || ''})`)
    }
    let matched = bucket.length === 1 ? bucket[0] : null
    if (!matched) {
      // 同组同级同权重多条词缀时，先按完全相同行索引校验，再按数值序列校验唯一性
      const sameIndex = bucket.find(entry => entry.index === i)
      const cnNums = normalizeNumberSignature(descriptionLines(cnMod.str))
      if (sameIndex && normalizeNumberSignature(descriptionLines(sameIndex.raw.str)) === cnNums) {
        matched = sameIndex
      } else {
        const byNums = bucket.filter(entry => normalizeNumberSignature(descriptionLines(entry.raw.str)) === cnNums)
        if (byNums.length === 1) matched = byNums[0]
        else if (sameIndex) matched = sameIndex
      }
    }
    if (!matched) {
      throw new Error(`PoEDB 中英文词缀无法唯一配对: ${key} (${cnMod.Name || ''})`)
    }
    matched.used = true
    pairs.push({ cn: cnMod, us: matched.raw })
  }
  return pairs
}

export async function generateMapFeasibilityCatalog({
  server = 'cn',
  patch = MAP_FEASIBILITY_PATCH,
  fetchImpl = fetch,
  now = new Date(),
  sharedRePoe = null,
  usPageCache = null
} = {}) {
  const isInternational = server === 'international'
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

  let mods, version, bases
  if (sharedRePoe) {
    mods = sharedRePoe.mods
    version = sharedRePoe.version
    bases = sharedRePoe.bases
    sources.push(...sharedRePoe.sources)
  } else {
    mods = JSON.parse(await get(REPOE_URL))
    const index = await get(REPOE_INDEX_URL)
    version = index.match(/PoE version\s+(\d+\.\d+(?:\.\d+)*)/i)?.[1]
    if (!version?.startsWith(`${patch}.`)) {
      throw new Error(`RePoE 版本与目标基线 ${patch} 不一致: ${version || 'unknown'}`)
    }
    bases = JSON.parse(await get(REPOE_BASES_URL))
  }

  const additionalRules = auditAdditionalRules(mods, isInternational ? null : bases)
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
    const usUrl = `https://poedb.tw/us/${page}`
    const sourceUrl = isInternational ? usUrl : `https://poedb.tw/cn/${page}`
    let usHtml
    if (usPageCache?.has(page)) {
      usHtml = usPageCache.get(page).html
      if (isInternational) sources.push(usPageCache.get(page).source)
    } else {
      usHtml = await get(usUrl)
      if (usPageCache) usPageCache.set(page, { html: usHtml, source: sources[sources.length - 1] })
    }
    const html = isInternational ? usHtml : await get(sourceUrl)
    const usRaw = parseModsView(usHtml, domain)
    const raw = isInternational ? usRaw : parseModsView(html, domain)
    const rewardRe = isInternational ? REWARD_LINE_EN : REWARD_LINE_CN

    const records = isInternational
      ? raw.map(m => {
          const displayLines = descriptionLines(m.str)
          if (kind === 'atlas') {
            if (displayLines.some(line => /Atlas Drops/i.test(line))) hasAtlasDropsSentinel = true
            if (displayLines.some(line => /more Threads found in Area/i.test(line))) hasThreadsSentinel = true
          }
          const id = resolveRePoeModId(m, domain, displayLines, mods, page)
          const matchLines = kind === 'atlas' ? displayLines.filter(line => !rewardRe.test(line)) : displayLines
          const result = { ...buildModRecord(id, matchLines, mods), displayLines }
          const expectedSide = String(m.ModGenerationTypeID) === '1' ? 'prefix' : 'suffix'
          if (result.side !== expectedSide || result.level !== Number(m.Level) || [...result.groups].sort().join() !== [...m.ModFamilyList].sort().join()) {
            throw new Error(`POEDB/RePoE 不一致: ${id}`)
          }
          return result
        })
      : pairCnAndUsMods(raw, usRaw).map(({ cn: m, us }) => {
          const cnDisplayLines = descriptionLines(m.str)
          if (kind === 'atlas') {
            if (cnDisplayLines.some(line => /异界图鉴掉落|异界掉落/.test(line))) hasAtlasDropsSentinel = true
            if (cnDisplayLines.some(line => /丝线|丝缕/.test(line))) hasThreadsSentinel = true
          }
          const usDisplayLines = descriptionLines(us.str)
          const directId = decodeURIComponent(m.hover || '').split(/[\\/]/).at(-1)
          const id = directId && mods[directId]
            ? directId
            : resolveRePoeModId(us, domain, usDisplayLines, mods, page)
          const matchLines = (kind === 'atlas' ? cnDisplayLines.filter(line => !rewardRe.test(line)) : cnDisplayLines)
            .map(normalizeCnMatchLine)
          const result = { ...buildModRecord(id, matchLines, mods), displayLines: cnDisplayLines }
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
    throw new Error(`${isInternational ? '国际服' : '国服'} ${patch} 地图来源缺少异界掉落或丝线哨兵`)
  }

  // 国服专有差异保留：保留过期赛季航海海图（DeepwaterChart）离线目录供历史海图模式复用。
  if (!isInternational) {
    const chartUrl = 'https://poedb.tw/cn/Sandy_Seabed_Chart'
    const cn = chartRows(await get(chartUrl))
    const en = chartRows(await get('https://poedb.tw/us/Sandy_Seabed_Chart'))
    const chart = joinChartRows(en, cn, mods).map(m => buildModRecord(m.id, m.lines, mods))
    pools.push({
      id: 'DeepwaterChart',
      kind: 'chart',
      sourceUrl: chartUrl,
      maxLevel: 100,
      prefixLimit: 3,
      suffixLimit: 3,
      counts: [4, 5, 6],
      complete: true,
      mods: chart
    })
  }

  return {
    schemaVersion: 1,
    server: isInternational ? 'international' : 'cn',
    language: isInternational ? 'en' : 'zh-CN',
    gameVersion: patch,
    sourceGameVersion: version,
    snapshotDate: now.toISOString().slice(0, 10),
    ...(isInternational ? {} : {
      serverNotes: [
        '国服异界地图（T1–T17 / T16.5 原始者）与契约蓝图已与 3.30 一手 RePoE / PoEDB 数据同步',
        '保留国服专有航海海图（DeepwaterChart，已移入过期赛季）词缀池',
        '对齐 PoEDB CN 繁转简字面差异（MapUberModMonsterAilments：冰冻 → 冻结）至国服客户端官方译文'
      ]
    }),
    sources,
    coverage: {
      atlas: {
        complete: false,
        reasons: [
          isInternational
            ? 'T17 灾厄地图条件生成词缀的生成顺序尚未完整接入'
            : '灾厄地图条件生成词缀的中文描述与生成顺序尚未完整接入',
          '附魔及特殊底子的非品质属性修正尚未完整核实'
        ],
        conditionalAffixes: additionalRules.conditionalAtlasAffixes
      },
      chart: isInternational
        ? { complete: false, reasons: ['国际服 3.30 暂未适配航海海图制作'] }
        : {
            complete: false,
            reasons: ['已收录全部海图底子与非前后缀记录；航行属性与洗练面板数值的对应关系尚未核实'],
            bases: additionalRules.chartBases,
            nonAffixes: additionalRules.chartNonAffixes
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

export async function writeCatalogAtomic(targetUrl, result) {
  const candidate = new URL(`${targetUrl.href}.next`)
  await writeFile(candidate, JSON.stringify(result, null, 2) + '\n')
  await rename(candidate, targetUrl)
}
