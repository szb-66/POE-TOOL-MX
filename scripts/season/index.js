import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SERVER_IDS } from '../../shared/serverMode.js'
import { CRAFTING_SEASON_BASELINE } from '../../shared/seasonBaseline.js'
import { activeSeason, seasonAsset } from '../../electron/modules/season.js'
import { registry, inspect, summarize, prepareWorkspace, generate, runProgram } from './modules.js'
import { hash, digest, pinned, read, write, detect, locations, snapshot, assertSnapshot, switchFiles } from './state.js'

const project = fileURLToPath(new URL('../../', import.meta.url))
const steps = ['plan', 'fetch', 'build', 'verify', 'promote', 'rollback']
const reviews = {
  mechanics: '新增、移除、赛季专属机制和物品，底材、词缀权重、工艺及特殊通货实样',
  maps: '地图、海图、契约、天赋节点及精灵图、行情、普通与无情树',
  localization: '双服同版才生成跨服映射，汉化与市集按客户端指纹分别验收',
  rules: '规则 sandbox、manager、黄金样本、兼容客户端、递增 ruleSeq 和回退重签',
  website: '复核双语说明、下载版本和双服状态，保留历史日志',
  samples: '两服分别核验实样及未更新模块的兼容性'
}
const keyOf = value => hash(JSON.stringify(value))
const notEmpty = value => typeof value === 'string' && value.trim() && value.trim() === value
function validate(m) {
  if (m.schemaVersion !== 1 || !SERVER_IDS.includes(m.server) || !notEmpty(m.leagueId) ||
      !notEmpty(m.patch) || !/^3\.\d+(?:\.\d+)?$/.test(m.patch) || /[\x00-\x1f]/.test(m.leagueId)) {
    throw new Error('清单必须包含 schemaVersion 1、server、leagueId 和数字补丁 patch')
  }
  const names = Object.keys(registry(m))
  if (m.leagueId.startsWith('--')) throw new Error('非法赛季 ID')
  const selected = m.modules ?? names
  if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
    [...selected, ...Object.keys(m.sources || {})].some(name => !names.includes(name))) throw new Error('模块清单无效')
  return names.filter(name => selected.includes(name))
}

function backendCommand(backend, manifest, phase) {
  if (!backend) return
  if (!process.env.npm_execpath) throw new Error('请从 npm run season 启动')
  const output = runProgram(process.execPath, [process.env.npm_execpath, '--silent', 'run', 'season', '--', '--manifest', manifest, '--phase', phase], backend)
  return JSON.parse(output.trim())
}

function backendChanged(result, phase) {
  if (result.unchanged === true) return false
  if (result.unchanged !== undefined && result.unchanged !== false) throw new Error('后台返回的变更标记无效')
  if (phase === 'promote' ? !result.id : !Object.hasOwn(result, 'active')) throw new Error('后台未确认活动版本变更')
  return true
}

function website(m) {
  const text = (m.server === 'cn' ? '国服' : '国际服') + ' ' + m.leagueId + ' · ' + m.patch
  return `{ const el = document.getElementById('season-status'); if (el) { el.hidden = false; el.append((el.textContent ? ' ｜ ' : '') + ${JSON.stringify(text)}) } }\n`
}

async function verifyIntegrations({ root, stage, candidate, dir, m, report }) {
  if (m.localization) {
    if (m.server !== 'international' || !report.modules.trade) throw new Error('汉化审核依赖国际服查价快照')
    const storage = pinned(m.localization, dir)
    const output = path.join(stage, 'localization.json')
    runProgram(process.execPath, ['scripts/auditPriceCheckLocalization.js', '--storage-root', storage,
      '--catalog', path.join(candidate.active, 'trade'), '--patch', m.patch, '--output', output], root)
    report.localization = { output, sha256: digest(output) }
  }
  if (m.rules) {
    const builtin = read(path.join(root, 'electron/modules/analysisRules/builtinMeta.json'))
    if (!Number.isSafeInteger(m.rules.ruleSeq) || !Number.isSafeInteger(m.rules.previousSeq) ||
        m.rules.ruleSeq <= Math.max(m.rules.previousSeq, builtin.ruleSeq)) throw new Error('规则序号须高于已发布和内置版本')
    const output = path.join(stage, 'ephemeral-rules.json')
    try {
      report.rules = JSON.parse(runProgram(process.execPath, ['scripts/rules/packAndSign.js', '--dry-run-key',
        '--json', '--rule-seq', String(m.rules.ruleSeq), '--game-version', m.patch, '--out', output], root))
    } finally { fs.rmSync(output, { force: true }) }
  }
}

function crossInputs(root, m, dir) {
  const server = m.server === 'cn' ? 'international' : 'cn'
  const file = registry({ ...m, server }).crafting.file
  const other = seasonAsset(server, 'crafting', path.join(root, file), path.join(root, 'electron/season'))
  if (read(path.join(other, 'dataset.json')).manifest.patch !== m.patch) throw new Error('等待另一服同版做装数据')
  return [
    [other, file],
    [pinned(m.cross.cnRaw, dir), 'electron/assets/crafting-raw/' + m.patch],
    [pinned(m.cross.enHtml, dir), '.cache/international-crafting/' + m.patch + '/Eldritch_implicit.html']
  ]
}

async function modulesPhase(ctx, phase) {
  const { root, m, dir, selected, stage, report, specs } = ctx
  const cachePath = path.join(stage, 'cache.json')
  const cache = fs.existsSync(cachePath) ? read(cachePath) : {}
  const folder = path.join(stage, 'candidate/electron/season', m.server)
  const inputs = path.join(stage, 'inputs')
  fs.mkdirSync(folder, { recursive: true })
  const failures = []
  for (const name of selected) {
    const spec = specs[name]
    const source = m.sources?.[name]
    const target = path.join(folder, name)
    const input = path.join(inputs, name)
    const item = report.modules[name] = { script: spec.args, status: 'pending' }
    try {
      if (phase === 'fetch') {
        if (source) {
          const file = pinned(source, dir)
          if (digest(input) !== source.sha256) {
            fs.rmSync(input, { recursive: true, force: true })
            fs.cpSync(file, input, { recursive: true })
            if (digest(input) !== source.sha256) throw new Error('暂存时来源变更')
          }
          item.status = 'fetched'
        } else {
          if (m.offline) throw new Error('离线模式缺少来源')
          item.status = 'fetch-during-generation'
        }
        continue
      }
      if (source && (!source.sha256 || digest(input) !== source.sha256)) throw new Error('缺少已核验来源，请补跑 fetch')
      if (!source && m.offline) throw new Error('离线模式缺少来源')
      if (!source) for (const dependency of spec.needs || []) {
        if (report.modules[dependency]?.status !== 'ready') throw new Error('等待同版 ' + dependency)
      }
      const cross = name === 'crossMap' ? crossInputs(root, m, dir) : []
      if (name === 'crossMap' && source) throw new Error('跨服映射必须从同版双语原料生成')
      const key = keyOf([source, spec.args, report.discovery?.fingerprint, m.raw?.[name],
        name === 'pob' && m.pobCommit, name === 'market' && m.executableSha256, cross.map(([file]) => digest(file)),
        spec.needs?.map(key => report.modules[key]?.sha256), digest(path.join(root, 'scripts', spec.args[0]))])
      const previous = cache[name]
      const hit = previous?.key === key && previous.sha256 && digest(target) === previous.sha256
      if (!hit) {
        if (phase !== 'build') throw new Error('缺失或指纹变化，请补跑 build')
        let file = input
        let work
        try {
          if (!source) {
            work = fs.mkdtempSync(path.join(stage, 'generator-'))
            prepareWorkspace(root, work)
            for (const [from, to] of cross) fs.cpSync(from, path.join(work, to), { recursive: true })
            if (m.raw?.[name]) fs.cpSync(pinned(m.raw[name], dir), path.join(work, '.cache'), { recursive: true })
            file = generate(work, spec, specs, folder)
          }
          fs.rmSync(target, { recursive: true, force: true })
          fs.cpSync(file, target, { recursive: true })
        } finally {
          if (work) fs.rmSync(work, { recursive: true, force: true })
        }
      }
      const sha256 = digest(target)
      if (source && sha256 !== source.sha256) throw new Error('产物指纹不匹配')
      const summary = await inspect(name, target, m)
      if (name === 'market') {
        const exe = pinned(m.executable, dir)
        if (m.executable.sha256 !== m.executableSha256) throw new Error('游戏指纹与市集不符')
        runProgram(process.execPath, ['scripts/verifyMarketCompatibility.js', exe], root)
      }
      cache[name] = { key, sha256, ...summary }
      let old = report.current?.modules[name]
      if (!old) {
        const fallback = path.join(root, spec.file)
        if (fs.existsSync(fallback)) {
          const filename = { crafting: 'dataset.json', uniques: 'catalog.json' }[name]
          const file = filename ? path.join(fallback, filename) : fallback
          old = { ...summarize(name, read(file), m.server), sha256: digest(fallback), builtin: true }
        }
      }
      Object.assign(item, { status: 'ready', reused: !!hit, sha256, ...summary,
        before: old || null, delta: old ? summary.count - old.count : null })
    } catch (e) {
      item.status = 'blocked'
      item.error = e.message
      failures.push(name)
    }
  }
  write(cachePath, cache)
  if (phase !== 'fetch') {
    const expected = new Set([...selected, 'active.json'])
    for (const file of fs.readdirSync(folder)) if (!expected.has(file)) fs.rmSync(path.join(folder, file), { recursive: true, force: true })
  }
  if (failures.length) throw new Error('待补跑 ' + failures.join(', '))
  return Object.fromEntries(selected.map(name => [name, cache[name]]))
}

export async function runSeason({ root = project, manifest, phase, backend, invoke = backendCommand }) {
  if (!path.isAbsolute(manifest) || (phase && !steps.includes(phase))) throw new Error('需要绝对路径清单和有效阶段')
  const m = read(manifest)
  const selected = validate(m)
  const specs = registry(m)
  const dir = path.dirname(manifest)
  const server = m.server
  const identity = { schemaVersion: 1, server, leagueId: m.leagueId, patch: m.patch }
  const base = path.join(root, '.cache/season')
  const stage = path.join(base, server, keyOf(identity).slice(0, 20))
  const paths = locations(root, server)
  const other = locations(root, SERVER_IDS.find(s => s !== server))
  const candidate = locations(path.join(stage, 'candidate'), server)
  const config = keyOf([{ ...m, review: undefined }, backend || null])
  const history = path.join(stage, 'history', config.slice(0, 20))
  const backup = locations(path.join(history, 'previous'), server)
  const record = path.join(history, 'transaction.json')
  const verified = path.join(stage, 'verified.json')
  const reportFile = path.join(stage, 'report.json')
  const lock = path.join(base, 'lock')
  const report = { ...identity, integrations: { rules: m.rules ? 'local-only' : 'manual', localization: m.localization ? 'audit' : 'manual' }, reportFile, selected, excluded: Object.keys(specs).filter(k => !selected.includes(k)),
    reviews, modules: {}, backend: {}, errors: [] }
  fs.mkdirSync(stage, { recursive: true })
  fs.mkdirSync(lock)
  try {
    report.phase = phase || 'run'
    const before = snapshot(paths)
    const untouched = snapshot(other)
    report.current = activeSeason(server, path.join(root, 'electron/season'))
    report.other = untouched
    report.plan = Object.fromEntries(selected.map(name => [name, specs[name]]))
    if (!phase || ['build', 'verify', 'fetch'].includes(phase)) fs.rmSync(verified, { force: true })
    const call = step => {
      if (keyOf(read(manifest)) !== keyOf(m)) throw new Error('执行中清单发生变化')
      if (!backend) return
      const result = invoke(backend, manifest, step)
      if (result?.phase !== step || Object.keys(identity).some(k => result[k] !== identity[k])) throw new Error('后台阶段或赛季身份不符')
      report.backend[step] = result
      return result
    }
    // Compensation belongs to this invocation only. Rollback ownership survives
    // idempotent retries of the original promotion, never a sibling revision.
    const commit = (step, entry, reuse = false) => {
      const promoting = step === 'promote'
      const linked = backend && (promoting || entry.backendChanged)
      const result = linked && call(step)
      const changed = Boolean(linked && backendChanged(result, step))
      report.backendChanged = changed
      try {
        assertSnapshot(other, untouched)
        const next = promoting
          ? { ...entry, backend: backend || null, backendChanged: changed || (reuse && entry.backendChanged), rolledBack: false }
          : { ...entry, rolledBack: true }
        if (!reuse || changed) write(record, next)
      } catch (error) {
        if (changed) {
          try { call(promoting ? 'rollback' : 'promote') }
          catch (compensation) { throw new Error(error.message + '，后台补偿失败 ' + compensation.message) }
        }
        throw error
      }
    }
    const transaction = fs.existsSync(record) && read(record)
    if (phase === 'rollback') {
      if (!transaction || transaction.config !== config || transaction.backend !== (backend || null)) throw new Error('没有对应的单服回退记录')
      if (backend && typeof transaction.backendChanged !== 'boolean') throw new Error('旧记录缺少后台切换证据，无法安全回退')
      if (transaction.rolledBack) {
        assertSnapshot(paths, transaction.before)
        report.backendChanged = false
        report.reused = true
      }
      else {
        assertSnapshot(paths, transaction.after)
        assertSnapshot(backup, transaction.before)
        switchFiles(paths, backup, () => commit('rollback', transaction))
      }
    } else if (phase === 'promote' && transaction && !transaction.rolledBack && transaction.config === config &&
      report.current?.release === transaction.release) {
      assertSnapshot(paths, transaction.after)
      commit('promote', transaction, true)
      report.reused = true
    } else {
      const existingPatch = report.current?.patch || CRAFTING_SEASON_BASELINE.patch
      const numericPatch = value => value.split('.').length === 2 ? value + '.0' : value
      if (numericPatch(existingPatch).localeCompare(numericPatch(m.patch), 'en', { numeric: true }) > 0) throw new Error('禁止使用旧版本覆盖，请用 rollback')
      if (phase !== 'plan') {
        try { report.discovery = await detect(m, dir) } catch (e) { report.errors.push(e.message) }
      }
      for (const step of phase ? [phase] : steps.slice(0, 4)) {
        report.phase = step
        try {
          if (step === 'promote') {
            for (const source of Object.values(m.sources || {})) pinned(source, dir)
            for (const source of Object.values(m.raw || {})) pinned(source, dir)
            if (m.cnPrices && server === 'cn') pinned(m.cnPrices, dir)
            if (m.executable) pinned(m.executable, dir)
            if (m.localization) pinned(m.localization, dir)
            if (report.errors.length) throw new Error('缺少开服证据')
            const proof = read(verified)
            if (proof.config !== config || proof.fingerprint !== report.discovery.fingerprint) throw new Error('清单或来源变化，请重新 verify')
            if (selected.includes('crossMap')) {
              crossInputs(root, m, dir)
              assertSnapshot(other, proof.other)
            }
            assertSnapshot(paths, proof.before)
            assertSnapshot(candidate, proof.after)
            if (m.review?.release !== proof.release || !notEmpty(m.review?.reviewer) ||
              Object.keys(reviews).some(k => !notEmpty(m.review?.[k]))) throw new Error('缺少针对本次摘要的人工复核记录')
            if (transaction && !transaction.rolledBack) throw new Error('当前配置已切换过，须先回退后续版本')
            fs.rmSync(path.join(history, 'previous'), { recursive: true, force: true })
            for (const [key, file] of Object.entries(paths)) if (fs.existsSync(file)) fs.cpSync(file, backup[key], { recursive: true })
            assertSnapshot(backup, before)
            switchFiles(paths, candidate, () => commit(step, proof))
          } else {
            if (step !== 'plan') {
              if (!report.discovery && !m.offline) throw new Error('无法确认目标版本或开服状态，未执行联网生成')
              const modules = await modulesPhase({ root, m, dir, selected, stage, report, specs }, step)
              if (step === 'verify' && !report.errors.length) {
                await verifyIntegrations({ root, stage, candidate, dir, m, report })
                const release = keyOf([identity, modules, report.discovery.fingerprint, config])
                report.release = release
                write(path.join(candidate.active, 'active.json'), { ...identity, release, modules })
                write(candidate.site, website(m))
                assertSnapshot(paths, before)
                assertSnapshot(other, untouched)
                call(step)
                write(verified, { config, release, fingerprint: report.discovery.fingerprint, before, other: untouched, after: snapshot(candidate) })
                continue
              }
            }
            if (!report.errors.length) call(step)
          }
        } catch (e) { report.errors.push(step + ' ' + e.message) }
        if (step === 'build' && report.errors.length) break
      }
    }
    assertSnapshot(other, untouched)
    report.after = snapshot(paths)
    if (phase === 'promote' || phase === 'rollback') {
      report.current = activeSeason(server, path.join(root, 'electron/season'))
      report.release = report.current?.release ?? null
    }
  } catch (e) { report.errors.push(e.message) }
  finally {
    report.ok = !report.errors.length
    try {
      write(reportFile, report)
      write(path.join(stage, (phase || 'run') + '.json'), report)
    } finally { fs.rmdirSync(lock) }
  }
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { manifest: { type: 'string' }, phase: { type: 'string' }, 'backend-dir': { type: 'string' } } })
    const backend = values['backend-dir'] && fs.realpathSync(values['backend-dir'])
    if (backend === fs.realpathSync(project)) throw new Error('后台目录不能是客户端')
    const report = await runSeason({ ...values, backend })
    console.log(JSON.stringify({ report: report.reportFile, ok: report.ok, release: report.release, errors: report.errors }))
    if (!report.ok) process.exitCode = 1
  } catch (e) { console.error(e.message); process.exitCode = 1 }
}
