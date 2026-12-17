// 规则发布前的往返覆盖闸门：并行分片运行 auditPriceCheckRoundTrip，失败数超过基线即拒绝发布。
// 用法：
//   node scripts/rules/auditGate.js [--storage-root <dir>] [--shards 6] [--update-baseline]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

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
console.log(`[audit-gate] 通过（基线 ${JSON.stringify({ statFailures: baseline.statFailures, statBlocking: baseline.statBlocking, uniqueFailures: baseline.uniqueFailures })}，当前 ${JSON.stringify(current)}）`)
