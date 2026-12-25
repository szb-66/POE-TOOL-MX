// 国际服查价汉化“往返覆盖率”审计：不等用户报错，主动枚举官方交易目录中的词缀与传奇身份，
// 用签名汉化资源生成中文（简/繁）剪贴板文本，再走完整的查价解析链，统计会失败的条目。
// 只读：读取已安装的签名资源与目录，不修改、不发布任何内容。
//
// 用法：
//   node scripts/auditPriceCheckRoundTrip.js --storage-root "<…>/servers/international/localization" [--limit 0] [--output .cache/price-check-roundtrip.json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const visible = value => String(value || '').replace(/\\r\\n|\\n|\\r/g, '\n')
  .replace(/\[([^\]|]+)\|([^\]]*)\]/g, '$2').replace(/\[([^\]]+)\]/g, '$1')
  .replace(/<[^<>]+>\{\{([^{}]*)\}\}/g, '$1').replace(/<[^<>]+>\{([^{}]*)\}/g, '$1').trim()
const abstract = value => visible(value).replace(/\{\d*(?::[^}]+)?\}|#/g, '#').replace(/[+-]#/g, '#').replace(/\s+/g, ' ')
const SAMPLE_VALUES = ['10', '1', '100', '25', '2']
const ITEM_CLASS_BY_PATH = [
  [/\/Rings\//, '戒指'], [/\/Amulets?\//, '护身符'], [/\/Belts\//, '腰带'], [/\/Quivers\//, '箭袋'],
  [/\/Armours\/Gloves\//, '手套'], [/\/Armours\/Boots\//, '鞋子'], [/\/Armours\/Helmets\//, '头盔'],
  [/\/Armours\/BodyArmours\//, '胸甲'], [/\/Armours\/Shields\//, '盾牌'],
  [/\/Weapons\/OneHandWeapons\/Claws\//, '爪'], [/\/Weapons\/OneHandWeapons\/Daggers\//, '匕首'],
  [/\/Weapons\/OneHandWeapons\/Wands\//, '法杖'], [/\/Weapons\/TwoHandWeapons\/Bows\//, '弓'],
  [/\/Weapons\/TwoHandWeapons\/Staves\//, '长杖']
]
const itemClassForBase = id => ITEM_CLASS_BY_PATH.find(([pattern]) => pattern.test(String(id || '')))?.[1] || ''
// 与 electron/modules/localization/text.js 的 NON_ITEM_STAT_TABLES 保持一致：
// 怪物、技能、宝石与高级说明表不会出现在玩家装备词缀行上，排除以避免跨表同名译文制造假失败。
export const NON_ITEM_STAT_TABLES = new Set([
  'monster_stat_descriptions',
  'skill_stat_descriptions',
  'active_skill_gem_stat_descriptions',
  'gem_stat_descriptions',
  'minion_skill_stat_descriptions',
  'advanced_mod_stat_descriptions'
])
export const isAuditItemStatEntry = entry => entry?.kind === 'stat' &&
  !NON_ITEM_STAT_TABLES.has(String(entry.table || '').replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '').toLowerCase())

function createService(entries, catalog) {
  return new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {}, async search() { return { id: 'audit', total: 0, result: [] } }, async fetch() { return { result: [] } } }
  })
}

function renderLocalized(templateText, value) {
  return visible(templateText).replace(/\{\d*(?::[^}]+)?\}|#/g, (token) => (/:\+/.test(token) ? `+${value}` : value))
}

const rareText = (line, header = '{ 前缀属性 "测试" (等阶：1) }') => `物品类别: 戒指\n稀 有 度: 稀有\n审计 回环\n金光戒指\n--------\n物品等级: 85\n--------\n${header}\n${line}\n`

function classify(service, text, expectedIds, siblingIds = new Set()) {
  try {
    const model = service.parse(text, { initialSelection: 'none' })
    const ids = new Set((model.stats || []).map(stat => stat.id))
    if (expectedIds.some(id => ids.has(id))) return { status: 'ok' }
    // 同一原文在不同物品类别下映射到本地/全局等兄弟过滤项，属于类别相关而非汉化缺口。
    if ([...ids].some(id => siblingIds.has(id))) return { status: 'ok' }
    if (model.unknownStats?.some(unknown => (unknown.candidates || []).some(candidate => expectedIds.includes(candidate.id) || siblingIds.has(candidate.id)))) {
      return { status: 'needs-choice', detail: model.unknownStats[0].reason }
    }
    if (model.unknownStats?.length) return { status: 'catalog-miss', detail: model.unknownStats[0].reason }
    return { status: 'wrong-stat', detail: [...ids].join(',') }
  } catch (error) {
    return { status: error.code === 'LOCALIZATION_UNRESOLVED' ? 'unresolved' : 'error', detail: `${error.code || ''} ${error.message}`.slice(0, 160) }
  }
}

export function auditStats(service, entries, catalog, { limit = 0, types = ['explicit', 'implicit'], shard = null } = {}) {
  const byAbstract = new Map()
  for (const entry of entries) {
    if (!isAuditItemStatEntry(entry) || !entry.en || visible(entry.en).includes('\n')) continue
    const key = abstract(entry.en)
    if (!byAbstract.has(key)) byAbstract.set(key, [])
    byAbstract.get(key).push(entry)
  }
  const summary = { checked: 0, ok: 0, 'needs-choice': 0, unresolved: 0, 'catalog-miss': 0, 'wrong-stat': 0, error: 0, noTranslation: 0 }
  const failures = []
  let stats = (catalog.stats || []).filter(stat => types.some(type => stat.ids?.[type]))
  const idsByMatcher = new Map()
  for (const stat of catalog.stats || []) for (const matcher of stat.matchers || []) {
    const key = abstract(matcher).replace(/\s*\((?:Local|Global)\)$/i, '')
    if (!idsByMatcher.has(key)) idsByMatcher.set(key, new Set())
    for (const id of Object.values(stat.ids || {})) idsByMatcher.get(key).add(id)
  }
  if (limit > 0) stats = stats.slice(0, limit)
  if (shard) stats = stats.filter((_, index) => index % shard.count === shard.index)
  for (const stat of stats) {
    const records = (stat.matchers || []).flatMap(matcher => byAbstract.get(abstract(matcher)) || [])
    const expectedIds = Object.values(stat.ids || {})
    const siblingIds = new Set((stat.matchers || []).flatMap(matcher => [...(idsByMatcher.get(abstract(matcher).replace(/\s*\((?:Local|Global)\)$/i, '')) || [])]))
    const type = types.find(candidate => stat.ids?.[candidate])
    const header = type === 'implicit' ? '{ 基底属性 }' : '{ 前缀属性 "测试" (等阶：1) }'
    const variants = new Map()
    for (const record of records) for (const locale of ['cn', 'tw']) if (record[locale]) variants.set(`${locale}\0${visible(record[locale])}`, { locale, text: record[locale] })
    if (!variants.size) { summary.noTranslation++; continue }
    for (const { locale, text } of variants.values()) {
      summary.checked++
      let outcome = null
      for (const value of SAMPLE_VALUES) {
        outcome = classify(service, rareText(renderLocalized(text, value), header), expectedIds, siblingIds)
        if (outcome.status === 'ok') break
      }
      summary[outcome.status]++
      if (outcome.status !== 'ok') failures.push({ key: stat.key, locale, line: renderLocalized(text, SAMPLE_VALUES[0]), ...outcome })
    }
  }
  return { summary, failures }
}

export function auditUniqueIdentities(service, entries, catalog, { limit = 0, shard = null } = {}) {
  const words = new Map()
  const bases = new Map()
  for (const entry of entries) {
    if (entry.kind !== 'dat' || !entry.en) continue
    const table = String(entry.table || '').toLowerCase()
    const target = table === 'words' ? words : /baseitemtypes/.test(table) ? bases : null
    if (!target) continue
    const key = visible(entry.en)
    if (!target.has(key)) target.set(key, [])
    target.get(key).push(entry)
  }
  const summary = { checked: 0, ok: 0, failed: 0, noTranslation: 0, unsupportedClass: 0 }
  const failures = []
  let uniques = (catalog.items || []).filter(item => item.unique && item.category !== 'map' && !item.discriminator)
  if (limit > 0) uniques = uniques.slice(0, limit)
  if (shard) uniques = uniques.filter((_, index) => index % shard.count === shard.index)
  for (const item of uniques) {
    const word = (words.get(item.name) || []).find(entry => entry.cn || entry.tw)
    const base = (bases.get(item.baseType) || []).find(entry => entry.cn || entry.tw)
    if (!word || !base) { summary.noTranslation++; continue }
    const itemClass = itemClassForBase(base.id)
    if (!itemClass) { summary.unsupportedClass++; continue }
    for (const locale of ['cn', 'tw']) {
      const name = visible(word[locale] || word.cn || word.tw)
      const baseName = visible(base[locale] || base.cn || base.tw)
      for (const prefix of ['', locale === 'cn' ? '忆境 ' : '追憶之 ']) {
        summary.checked++
        const text = `物品类别: ${itemClass}\n稀 有 度: 传奇\n${name}\n${prefix}${baseName}\n--------\n物品等级: 85\n`
        try {
          const model = service.parse(text, { initialSelection: 'none' })
          if (model.identity.name === item.name && model.identity.type === item.baseType) { summary.ok++; continue }
          summary.failed++
          failures.push({ name: item.name, baseType: item.baseType, locale, prefix, got: model.identity })
        } catch (error) {
          summary.failed++
          failures.push({ name: item.name, baseType: item.baseType, locale, prefix, error: `${error.code || ''} ${error.message}`.slice(0, 160) })
        }
      }
    }
  }
  return { summary, failures }
}

async function main() {
  const args = process.argv.slice(2)
  const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
  const storageRoot = value('--storage-root')
  if (!storageRoot) throw new Error('Pass --storage-root with the existing signed localization directory')
  const limit = Number(value('--limit') || 0)
  const downloader = new LocalizationDownloader({ storageRoot, publicKeyFile: path.join(root, 'electron/assets/localization-public-key.pem') })
  const bundle = downloader.load(value('--index') || 'ready.json')
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))
  const service = createService(bundle.entries, catalog)
  const shardMatch = String(value('--shard') || '').match(/^(\d+)\/(\d+)$/)
  const shard = shardMatch ? { index: Number(shardMatch[1]), count: Number(shardMatch[2]) } : null
  const started = Date.now()
  const stats = auditStats(service, bundle.entries, catalog, { limit, shard })
  const uniques = auditUniqueIdentities(service, bundle.entries, catalog, { limit, shard })
  const report = { releaseId: bundle.manifest.releaseId, catalogGeneratedAt: catalog.generatedAt, elapsedMs: Date.now() - started, stats, uniques }
  const output = path.resolve(value('--output') || path.join(root, '.cache/price-check-roundtrip.json'))
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({ output, elapsedMs: report.elapsedMs, stats: stats.summary, uniques: uniques.summary }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main()
