// 规则发布前的往返覆盖闸门：并行分片运行 auditPriceCheckRoundTrip，失败数超过基线即拒绝发布。
// 用法：
//   node scripts/rules/auditGate.js [--storage-root <dir>] [--shards 6] [--update-baseline]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { LocalizationDownloader } from '../../electron/modules/localization/downloader.js'
import { PriceCheckService } from '../../electron/modules/priceCheck/service.js'
import { buildOfficialTradeQuery } from '../../electron/modules/priceCheck/query/tradeQuery.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const storageRoot = value('--storage-root') || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), '流放助手/servers/international/localization')
const shards = Math.max(1, Number(value('--shards') || Math.min(6, os.cpus().length)))
const baselineFile = path.join(root, 'scripts/rules/roundtrip-baseline.json')
const outDir = path.join(root, '.cache/roundtrip')

if (!fs.existsSync(path.join(storageRoot, 'ready.json'))) {
  console.error(`[audit-gate] 未找到已安装的签名汉化资源：${storageRoot}`)
  console.error('[audit-gate] 请先在客户端安装国际服汉化资源，或通过 --storage-root 指定；也可在发布时显式 -SkipAudit 跳过。')
  process.exit(2)
}
fs.mkdirSync(outDir, { recursive: true })

const run = index => new Promise((resolve, reject) => {
  const output = path.join(outDir, `gate-${index}.json`)
  const child = spawn(process.execPath, ['scripts/auditPriceCheckRoundTrip.js', '--storage-root', storageRoot, '--shard', `${index}/${shards}`, '--output', output],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  child.on('exit', code => code === 0 ? resolve(JSON.parse(fs.readFileSync(output, 'utf8'))) : reject(new Error(`分片 ${index} 退出码 ${code}`)))
})

const started = Date.now()
console.log(`[audit-gate] 正在以 ${shards} 个分片运行往返覆盖审计...`)
const reports = await Promise.all(Array.from({ length: shards }, (_, index) => run(index)))
const sum = key => reports.reduce((total, report) => {
  for (const [name, count] of Object.entries(report[key].summary)) total[name] = (total[name] || 0) + count
  return total
}, {})
const stats = sum('stats')
const uniques = sum('uniques')
const current = {
  // 需要用户在候选中选择的歧义译文不阻止查价，但仍计入失败以便持续压降
  statFailures: stats.checked - stats.ok,
  statBlocking: (stats.unresolved || 0) + (stats.error || 0),
  uniqueFailures: uniques.failed || 0
}
const failures = { stats: reports.flatMap(report => report.stats.failures), uniques: reports.flatMap(report => report.uniques.failures) }
fs.writeFileSync(path.join(outDir, 'gate-failures.json'), `${JSON.stringify(failures, null, 2)}\n`)
console.log(`[audit-gate] 词缀 ${stats.ok}/${stats.checked} 通过，传奇身份 ${uniques.ok}/${uniques.checked} 通过，用时 ${Math.round((Date.now() - started) / 1000)}s`)

if (args.includes('--update-baseline')) {
  const snapshot = {
    updatedAt: new Date().toISOString(),
    statChecked: stats.checked,
    uniqueChecked: uniques.checked,
    ...current
  }
  fs.writeFileSync(baselineFile, `${JSON.stringify(snapshot, null, 2)}\n`)
  console.log(`[audit-gate] 已更新基线：${JSON.stringify(snapshot)}`)
  process.exit(0)
}
const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null
if (!baseline) {
  console.error('[audit-gate] 缺少基线文件，请先运行 --update-baseline。')
  process.exit(1)
}
const regressions = Object.keys(current).filter(key => current[key] > Number(baseline[key] ?? Infinity))
if (regressions.length) {
  console.error(`[audit-gate] 覆盖率回退，已拒绝发布：${regressions.map(key => `${key} ${baseline[key]} → ${current[key]}`).join('，')}`)
  console.error(`[audit-gate] 失败明细：${path.join(outDir, 'gate-failures.json')}`)
  process.exit(1)
}
function verifyTraditionalChineseGoldenSamples() {
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.join(root, 'electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'electron/modules/priceCheck/catalog.international.json'), 'utf8'))
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => bundle.entries,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {}, async search() { return { id: 'audit', total: 0, result: [] } }, async fetch() { return { result: [] } } }
  })
  const cases = [
    {
      name: 'TW 魔法香炉圣物 (FB-20261227-69E420AD)',
      text: '物品種類: 聖物\n稀有度: 魔法\n增強的照明之香爐聖物\n--------\n物品等級: 83\n--------\n{ 前綴 "增強的"(階層：3) }\n聖域開始時，獲得 21(21-25) 啟發\n{ 後綴 "照明之"(階層：2) }\n額外揭露聖域地圖上 1 個房間\n--------\n每次聖域開始時，將此物品放於聖物祭壇\n--------\n不可調整的',
      assert: (model) => model.identity.type === 'Censer Relic' && model.identity.category === 'sanctum.relic' && model.unknownStats.length === 0 && model.stats.length === 2 && model.stats.every(s => s.type === 'sanctum')
    },
    {
      name: "TW 悉妮蔻拉的髮絲 (Hinekora's Lock)",
      text: '物品種類: 可堆疊通貨\n稀有度: 通貨\n悉妮蔻拉的髮絲\n--------\n堆疊數量: 1/10',
      assert: (model) => model.identity.type === "Hinekora's Lock" && model.identity.category === 'currency'
    },
    {
      name: 'TW 盾牌分类 (armour.shield)',
      text: `物品種類: 盾\n稀有度: 稀有\n測試 盾牌\n${bundle.entries.find(e => e.table === 'baseitemtypes' && e.en === 'Titanium Spirit Shield')?.tw || ''}\n--------\n物品等級: 85\n--------\n+70 最大生命`,
      assert: (model) => model.identity.type === 'Titanium Spirit Shield' && model.identity.category === 'armour.shield'
    },
    {
      name: 'TW 3.30 海图 (深海平原 + 終點)',
      text: '物品種類: 海圖\n稀有度: 稀有\n海怪 之圖\n沙質海床海圖\n--------\n深海平原\n海圖形狀： 終點\n區域等級: 83\n亡者硫酸: +35% (augmented)\n--------\n物品等級: 84\n--------\n將此物品帶給君王號上的薇洛里，以測繪這片區域。',
      assert: (model) => model.identity.category === 'chart' && model.identity.type === 'AbyssalPlain' && model.properties.some(p => p.id === 'map.shape' && p.value === '1') && buildOfficialTradeQuery(model).query.type?.discriminator === 'chart'
    },
    {
      name: 'TW 隐匿词缀头 + 保護 (Ward)',
      text: '物品種類: 頭部\n稀有度: 稀有\n測試 皇冠\n符文之冠\n--------\n保護: 145 (augmented)\n物品等級: 85\n--------\n{ 隱匿 前綴 }\n隱匿前綴\n{ 後綴 "抗性之"(階層：2) }\n+42% 火焰抗性',
      assert: (model) => model.facts.veiled === true && model.properties.some(p => p.id === 'armour.ward' && p.value === 145) && model.stats.length >= 1
    }
  ]
  const failed = []
  for (const item of cases) {
    try {
      const model = service.parse(item.text, { initialSelection: 'all' })
      if (!item.assert(model)) failed.push(`${item.name}（断言未通过）`)
    } catch (error) {
      failed.push(`${item.name}（${error.code || 'ERROR'}: ${error.message}）`)
    }
  }
  if (failed.length) {
    console.error(`[audit-gate] 繁体中文黄金样本校验失败：\n - ${failed.join('\n - ')}`)
    process.exit(1)
  }
  console.log(`[audit-gate] 繁体中文黄金样本 ${cases.length}/${cases.length} 通过`)
}

verifyTraditionalChineseGoldenSamples()
console.log(`[audit-gate] 通过（基线 ${JSON.stringify({ statFailures: baseline.statFailures, statBlocking: baseline.statBlocking, uniqueFailures: baseline.uniqueFailures })}，当前 ${JSON.stringify(current)}）`)
