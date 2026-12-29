import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { runSeason } from '../scripts/season/index.js'
import { digest, read, write, locations, snapshot } from '../scripts/season/state.js'
import { seasonDataPlugin } from '../scripts/season/renderer.js'
import { activeSeason, seasonAsset } from '../electron/modules/season.js'
import { getServer } from '../shared/serverMode.js'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'season-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const directory = path.join(root, 'electron/season')
  const make = (server, patch = '3.31.0', opened = true) => {
    const leagueId = server + '-' + patch
    const manifest = path.join(root, leagueId + '.json')
    const source = manifest + '.skills'
    const capture = manifest + '.official'
    const catalog = read('src/domains/story/skillCatalog' + (server === 'cn' ? '' : '.international') + '.json')
    write(source, { ...catalog, patch })
    write(capture, { server, url: getServer(server).origin + '/api/leagues?type=main&realm=pc',
      observedAt: new Date().toISOString(), fingerprint: 'a'.repeat(64), version: patch + '.1',
      leagues: [{ id: leagueId, startAt: new Date(Date.now() + (opened ? -1 : 1) * 60000).toISOString() }] })
    const m = { schemaVersion: 1, server, leagueId, patch, modules: ['skills'], offline: true,
      discovery: { path: capture, sha256: digest(capture) }, sources: { skills: { path: source, sha256: digest(source) } } }
    const run = (phase, opts) => {
      write(manifest, m)
      return runSeason({ root, manifest, phase, ...opts })
    }
    const approve = report => {
      assert.equal(report.ok, true, report.errors.join(', '))
      m.review = { release: report.release, reviewer: 'fixture', ...report.reviews }
    }
    return { m, run, approve, source, capture }
  }
  return { root, directory, make }
}

test('错峰双服切换、重复执行、后台失败补偿与独立回退', async t => {
  const { root, directory, make } = fixture(t)
  const cnOld = make('cn', '3.30.0')
  cnOld.approve(await cnOld.run())
  assert.ok((await cnOld.run('promote')).ok)
  const old = snapshot(locations(root, 'cn'))
  const intl = make('international')
  intl.approve(await intl.run())
  assert.equal((await intl.run('verify')).modules.skills.reused, true)
  assert.ok((await intl.run('promote')).ok)
  assert.ok((await intl.run('promote')).reused)
  assert.deepEqual(snapshot(locations(root, 'cn')), old)
  assert.equal(activeSeason('international', directory).patch, '3.31.0')
  assert.equal(read(seasonAsset('cn', 'skills', null, directory)).patch, '3.30.0')
  const plugin = seasonDataPlugin(root)
  assert.equal(JSON.parse(plugin.load.call({ addWatchFile() {} }, path.join(root, 'src/domains/story/skillCatalog.international.json'))).locale, 'en')
  const international = snapshot(locations(root, 'international'))
  const cn = make('cn', '3.31.0', false)
  assert.match((await cn.run()).errors.join(), /未开放/)
  const capture = read(cn.capture)
  capture.leagues[0].startAt = new Date(Date.now() - 1000).toISOString()
  write(cn.capture, capture)
  cn.m.discovery.sha256 = digest(cn.capture)
  const calls = []
  const options = { backend: 'mock', invoke: (_, manifest, phase) => {
    assert.ok(path.isAbsolute(manifest))
    calls.push(phase)
    return { ...cn.m, phase, id: 5, active: null }
  } }
  cn.approve(await cn.run(undefined, options))
  assert.deepEqual(calls, ['plan', 'fetch', 'build', 'verify'])
  const failed = await cn.run('promote', { backend: 'mock', invoke() { throw new Error('backend failed') } })
  assert.match(failed.errors.join(), /backend failed/)
  assert.deepEqual(snapshot(locations(root, 'cn')), old)
  assert.ok((await cn.run('promote', options)).ok)
  assert.equal(activeSeason('cn', directory).patch, '3.31.0')
  assert.equal((await cnOld.run('rollback')).ok, false)
  assert.equal((await cnOld.run('verify')).ok, false)
  assert.ok((await cn.run('rollback', options)).ok)
  assert.ok((await cn.run('rollback', options)).ok)
  assert.deepEqual(snapshot(locations(root, 'cn')), old)
  assert.deepEqual(snapshot(locations(root, 'international')), international)
  assert.ok((await intl.run('rollback')).ok)
  assert.equal(activeSeason('international', directory), null)
})

test('同价源只换技能时本地回退不动后台，重跑核实后台且保留原修订的回退权', async t => {
  const { make, directory } = fixture(t)
  const { run, approve, m, source } = make('cn')
  const original = m.sources.skills
  const calls = []
  let active = false
  const backend = { backend: 'mock', invoke(_, manifest, phase) {
    const result = { ...read(manifest), phase }
    if (phase === 'promote') {
      calls.push(phase)
      if (active) return { ...result, unchanged: true }
      active = true
      return { ...result, id: 5 }
    }
    if (phase === 'rollback') {
      calls.push(phase)
      active = false
      return { ...result, active: null }
    }
    return result
  } }
  const first = await run(undefined, backend)
  approve(first)
  assert.equal((await run('promote', backend)).backendChanged, true)
  const replacement = source + '.updated'
  write(replacement, { ...read(source), generatedAt: new Date().toISOString() })
  m.sources.skills = { path: replacement, sha256: digest(replacement) }
  const second = await run(undefined, backend)
  approve(second)
  assert.notEqual(second.release, first.release)
  assert.equal((await run('promote', backend)).backendChanged, false)
  const rollback = await run('rollback', backend)
  assert.equal(rollback.release, first.release)
  assert.equal(activeSeason('cn', directory).release, first.release)
  assert.deepEqual(calls, ['promote', 'promote'])
  m.sources.skills = original
  approve(first)
  const retry = await run('promote', backend)
  assert.equal(retry.release, first.release)
  assert.equal(retry.backend.promote.unchanged, true)
  assert.equal(retry.reused, true)
  active = false // Simulate a previous client having erroneously rolled back the backend.
  const repaired = await run('promote', backend)
  assert.equal(repaired.release, first.release)
  assert.equal(repaired.backendChanged, true)
  assert.equal(active, true)
  assert.equal((await run('rollback', backend)).ok, true)
  assert.deepEqual(calls, ['promote', 'promote', 'promote', 'promote', 'rollback'])
  assert.equal(active, false)
})

test('后台确认后本地事务写入失败，仅补偿确实切过后台指针的调用', async t => {
  for (const changed of [true, false]) {
    const { root, make } = fixture(t)
    const { run, approve, m } = make('cn')
    write(locations(root, 'cn').site, '// existing website')
    const calls = []
    const options = { backend: 'mock', invoke(_, manifest, phase) {
      calls.push(phase)
      const result = { ...m, phase }
      if (phase === 'promote') {
        // Force the final atomic rename to fail after the backend acknowledges.
        const history = path.join(path.dirname(stage.reportFile), 'history')
        fs.mkdirSync(path.join(history, fs.readdirSync(history)[0], 'transaction.json'))
        return changed ? { ...result, id: 5 } : { ...result, unchanged: true }
      }
      return { ...result, active: null }
    } }
    const stage = await run(undefined, options)
    approve(stage)
    const before = snapshot(locations(root, 'cn'))
    const failed = await run('promote', options)
    assert.equal(failed.ok, false)
    assert.deepEqual(calls.slice(4), changed ? ['promote', 'rollback'] : ['promote'])
    assert.deepEqual(snapshot(locations(root, 'cn')), before)
  }
})

test('缺源只补失败模块，拒绝串服、未复核、篡改及变更后的清单', async t => {
  const { make, directory } = fixture(t)
  const { run, m, approve, source } = make('international', '3.30.0')
  m.modules.push('sanctum')
  const incomplete = await run()
  assert.equal(incomplete.ok, false)
  assert.equal(incomplete.modules.skills.status, 'ready')
  const holy = path.resolve('electron/assets/sanctum/catalog.international.json')
  m.sources.sanctum = { path: holy, sha256: digest(holy) }
  const report = await run()
  approve(report)
  assert.equal(report.modules.skills.reused, true)
  const review = m.review
  delete m.review
  assert.match((await run('promote')).errors.join(), /复核/)
  m.review = review
  const target = path.join(path.dirname(report.reportFile), 'candidate/electron/season/international/skills')
  fs.appendFileSync(target, ' ')
  assert.ok(!(await run('promote')).ok)
  assert.ok(!(await run('verify')).ok)
  approve(await run())
  fs.appendFileSync(source, ' ')
  assert.match((await run('promote')).errors.join(), /SHA-256/)
  const cn = path.resolve('src/domains/story/skillCatalog.json')
  m.sources.skills = { path: cn, sha256: digest(cn) }
  assert.match((await run()).modules.skills.error, /语言不匹配/)
  assert.equal(activeSeason('international', directory), null)
  m.schemaVersion = '1'
  await assert.rejects(run(), /清单/)
})

test('同服同季补源后按各自清单逆序回退，不能越过后续修订', async t => {
  const { make, directory } = fixture(t)
  const { run, approve, m } = make('international', '3.30.0')
  const first = await run()
  approve(first)
  assert.ok((await run('promote')).ok)
  m.modules.push('sanctum')
  const source = path.resolve('electron/assets/sanctum/catalog.international.json')
  m.sources.sanctum = { path: source, sha256: digest(source) }
  const second = await run()
  approve(second)
  assert.ok((await run('promote')).ok)
  assert.equal(activeSeason('international', directory).release, second.release)
  assert.ok((await run('rollback')).ok)
  assert.equal(activeSeason('international', directory).release, first.release)
  m.modules.pop()
  delete m.sources.sanctum
  assert.ok((await run('rollback')).ok)
  assert.equal(activeSeason('international', directory), null)
})
