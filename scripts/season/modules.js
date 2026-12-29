import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { seasonAsset } from '../../electron/modules/season.js'
import { getServer } from '../../shared/serverMode.js'
import { validateTradeCatalog } from '../../electron/modules/priceCheck/catalogCore.js'
import { validateUniqueItemCatalog } from '../../electron/modules/priceCheck/uniqueItemSnapshotCore.js'
import { loadSharedCraftingDataset } from '../../electron/modules/crafting/dataRepository.js'
import { validateItemSourceCatalog } from '../generateItemSourceCatalog.js'

export function registry({ server, patch, leagueId, luaRoot, cross }) {
  const intl = server === 'international'
  const suffix = intl ? '.international' : ''
  const variant = intl ? 'International' : ''
  const version = ['--game-version', patch]
  return {
    trade: {
      file: 'electron/modules/priceCheck/catalog' + suffix + '.json',
      args: ['generateServerTradeCatalog.js', '--server', server, ...version]
    },
    crafting: {
      file: 'electron/assets/crafting-data' + (intl ? '-international' : ''),
      args: ['generateCraftingData.js', '--server', server, '--patch', patch, '--league', leagueId, '--live']
    },
    footprints: {
      file: 'electron/assets/item-footprints' + suffix + '.json',
      needs: [intl ? 'trade' : 'crafting'],
      args: ['generate' + variant + 'ItemFootprints.js', ...version, '--season-staging']
    },
    skills: {
      file: 'src/domains/story/skillCatalog' + suffix + '.json',
      args: ['generateSkillGemData.js', '--server', server, ...version, '--live']
    },
    uniques: { file: 'electron/assets/unique-items', args: ['generateUniqueItemSnapshot.js', '--patch', patch, '--live'] },
    itemSource: {
      file: 'electron/modules/priceCheck/itemSourceCatalog.json',
      args: ['generateItemSourceCatalog.js', '--patch', patch]
    },
    sanctum: { file: 'electron/assets/sanctum/catalog' + suffix + '.json', args: ['generate' + variant + 'SanctumCatalog.js', '--refresh', ...(intl ? [] : version)] },
    maps: {
      file: 'src/data/' + (intl ? 'internationalMap' : 'map') + 'FeasibilityData.json',
      args: ['generate' + variant + 'MapFeasibilityData.js', ...version]
    },
    atlas: { file: 'src/assets/data/atlas-tree-3.30.json', args: ['sync-atlas-tree.mjs'] },
    challenges: {
      file: 'src/assets/data/challenges-3.30.json',
      args: ['generateChallengeCatalog.js', '--patch', patch, '--league', leagueId]
    },
    pob: {
      file: 'electron/assets/pob-export/' + (intl ? 'international' : 'compatibility') + '.json',
      needs: intl ? [] : ['trade', 'skills', 'crafting'],
      args: intl ? ['generateInternationalPobData.py', '--lua-root', luaRoot] : ['generatePobCompatibilityData.py']
    },
    ...(cross ? { crossMap: { file: 'electron/assets/crafting-cross-server-map.json', needs: ['crafting'], args: ['generateCraftingCrossServerMap.js'] } } : {}),
    ...(intl ? { market: { file: 'electron/assets/market-localization/catalog.json', needs: ['trade'], args: ['generateMarketLocalizationCatalog.js'] } } : {})
  }
}

export function runProgram(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd, env: { ...process.env, PYTHONUTF8: '1' }, windowsHide: true, timeout: 1800000, maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    throw new Error((error.stderr || error.stdout || error.message).slice(-1200))
  }
}

// Only repository-owned generators run. No arbitrary manifest commands or target paths.
export function prepareWorkspace(root, work) {
  const files = runProgram('git', ['ls-files', '-z', 'scripts', 'shared', 'electron/modules', 'package.json',
    'test/fixtures/unique-items/placeholder.svg', 'test/fixtures/crafting/placeholder.svg', 'electron/assets/crafting-data/images/placeholder.svg',
    'electron/assets/cluster-notables.json', 'electron/assets/pob-export', 'src/assets/data',
    'electron/assets/crafting-base-names-cn.json', 'electron/assets/unique-items/catalog.json'], root)
  const copied = new Set()
  for (const file of files.split('\0').filter(Boolean)) {
    const target = path.join(work, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const original = path.join(root, file)
    fs.copyFileSync(file === 'electron/modules/priceCheck/catalog.json'
      ? seasonAsset('cn', 'trade', original, path.join(root, 'electron/season')) : original, target)
    copied.add(file)
  }
  for (const extra of ['electron/assets/crafting-base-names-cn.json', 'electron/assets/unique-items/catalog.json']) {
    if (copied.has(extra)) continue
    const original = path.join(root, extra)
    if (!fs.existsSync(original)) continue
    const target = path.join(work, extra)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(original, target)
  }
}

export function generate(work, spec, modules, stage) {
  for (const dependency of spec.needs || []) {
    const target = path.join(work, modules[dependency].file)
    fs.cpSync(path.join(stage, dependency), target, { recursive: true })
  }
  const [script, ...args] = spec.args
  if (args.includes(undefined)) throw new Error('缺少 PoB luaRoot')
  if (script === 'generatePobCompatibilityData.py') {
    const data = 'node_modules/cn-poe-utils'
    fs.cpSync(path.resolve(data), path.join(work, data), { recursive: true })
    const pages = 'electron/assets/unique-items-raw/3.29/pages'
    fs.cpSync(path.resolve(pages), path.join(work, pages), { recursive: true })
  }
  const target = path.join(work, spec.file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const command = script.endsWith('.py') ? 'python' : process.execPath
  runProgram(command, ['scripts/' + script, ...args], work)
  if (command === 'python' || script === 'generateMarketLocalizationCatalog.js') {
    runProgram(command, ['scripts/' + script, ...args, '--check'], work)
  }
  return target
}

function check(ok, message) {
  if (!ok) throw new Error(message)
}

export async function inspect(name, target, m) {
  const nested = { crafting: 'dataset.json', uniques: 'catalog.json' }[name]
  const data = JSON.parse(fs.readFileSync(nested ? path.join(target, nested) : target, 'utf8'))
  const meta = data.manifest || data
  const language = getServer(m.server).language
  const minor = m.patch.split('.').slice(0, 2).join('.')
  const version = meta.patch || meta.gameVersion
  check(version === m.patch || (['maps', 'atlas', 'pob', 'challenges'].includes(name) && version === minor) ||
    (name === 'market' && version === m.gameVersion && version.startsWith(m.patch)), '产物补丁不匹配 ' + version)
  for (const record of [data, meta]) {
    check(!record.server || record.server === m.server, '产物串服')
    check(!record.locale || record.locale === (name === 'uniques' ? 'zh-CN' : language), '产物语言不匹配')
    check(!record.language || record.language === language, '产物语言不匹配')
  }
  if (name === 'crossMap') check(data.modifiers?.enToCn && data.bases?.sourceIdToCn, '缺少双语映射')
  if (name === 'atlas') check(data.startNodeId && data.nodes && Object.keys(data.nodes).length >= 100 && data.sprites, '异界天赋图或贴图索引不完整')
  if (name === 'challenges') {
    check(
      Array.isArray(data.challenges) && data.challenges.length >= 40 &&
      data.challenges.every(ch => ch.index && ch.slug && ch.titleCn && ch.titleEn && Number(ch.requiredCount) > 0) &&
      data.sources?.length >= 2 &&
      data.sources.some(s => s.url?.startsWith('https://poedb.tw/cn/') && /^[\da-f]{64}$/.test(s.sha256)) &&
      data.sources.some(s => s.url?.startsWith('https://poedb.tw/us/') && /^[\da-f]{64}$/.test(s.sha256)),
      '赛季挑战双语目录或 PoEDB 来源校验失败'
    )
  }
  if (name === 'trade') {
    validateTradeCatalog(data)
    check(data.gameVersion === m.patch && meta.server === m.server && meta.sources?.length &&
      ['stats', 'items', 'static'].every(key => meta.sources.some(s => s.url === getServer(m.server).origin + '/api/trade/data/' + key)) &&
      meta.sources.every(s => (new URL(s.url).origin === getServer(m.server).origin ||
        (m.server === 'cn' && ['https://www.pathofexile.com', 'https://raw.githubusercontent.com'].includes(new URL(s.url).origin))) &&
        /^[\da-f]{64}$/.test(s.sha256)), '官方查价来源不匹配')
  }
  if (name === 'crafting') {
    check(meta.league === m.leagueId && meta.locale === language, '做装赛季或语言不符')
    await loadSharedCraftingDataset(target)
  }
  if (name === 'uniques') validateUniqueItemCatalog(data)
  if (name === 'itemSource') validateItemSourceCatalog(data)
  if (nested) {
    for (const file of Object.values(data.images)) {
      check(/^images\/[\w.-]+$/.test(file) && fs.statSync(path.join(target, file)).isFile(), '缺失或非法图片路径')
    }
  }
  if (name === 'skills') {
    check(data.locale === language && data.skills.filter(s => s.kind === 'active').length >= 100 &&
      data.skills.filter(s => s.kind === 'support').length >= 50 &&
      data.sources?.length >= 2 && data.sources.every(s => s.url.startsWith('https://poedb.tw/' + (language === 'en' ? 'us/' : 'cn/')) &&
        /^[\da-f]{64}$/.test(s.sha256)), '技能来源或覆盖不足')
  }
  if (name === 'sanctum') {
    const expected = m.server === 'cn' ? 'cn' : 'us'
    check(data.sources?.some(s => s.url === 'https://poedb.tw/' + expected + '/Sanctum_league' && /^[a-f0-9]{64}$/.test(s.sha256)), '圣所来源不符')
    if (m.server === 'cn') check(data.entries.some(e => e.applicability === 'current' && e.reviewedPatch === version), '须复核本季圣所条目')
  }
  if (name === 'maps') check(data.server === m.server && (data.sourceGameVersion === m.patch || data.sourceGameVersion?.startsWith(m.patch + '.')) && data.pools.every(p => p.mods?.length), '地图来源不匹配')
  if (name === 'footprints') check((data.server || 'cn') === m.server && data.sources?.length >= 2 &&
    data.sources.every(s => /^[\da-f]{64}$/.test(s.sha256)) && (m.server === 'cn' || data.compatibilityMode === 'known-items-only'), '占位来源不匹配')
  if (name === 'market') check(data.executableSha256 === m.executableSha256 && /^[\da-f]{64}$/.test(m.executableSha256), '市集客户端指纹不匹配')
  if (name === 'pob') check(data.commit === m.pobCommit && /^[\da-f]{40}$/.test(m.pobCommit) &&
    (m.server === 'cn' ? data.pob?.classes : data.ruthless?.nodes), 'PoB 提交或树缺失')
  const result = summarize(name, data, m.server)
  check(result.count > 0, '空产物')
  return result
}

export function summarize(name, data, server) {
  const meta = data.manifest || data
  const version = meta.patch || meta.gameVersion
  const keys = { crossMap: 'eldritch', skills: 'skills', trade: 'stats', crafting: 'bases', footprints: 'items', uniques: 'items',
    itemSource: 'items', maps: 'pools', atlas: 'nodes', challenges: 'challenges', sanctum: 'entries', market: 'rules', pob: server === 'cn' ? 'data' : 'bases' }
  const rows = data[keys[name]]
  const count = rows && typeof rows === 'object' ? Object.keys(rows).length : 0
  return { count, version, sources: meta.sources?.length || undefined,
    modifiers: data.modifierFamilies?.length, crafts: data.crafts?.length, items: data.items?.length }
}
