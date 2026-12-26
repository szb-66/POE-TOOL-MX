import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_TEST_DIR,
  SLOW_TEST_FILES,
  SLOW_TEST_MANIFEST,
  discoverTestFiles,
  resolveDefaultConcurrency,
  resolveTestTiers,
  selectTestFiles
} from '../scripts/testTiers.js'

test('SLOW_TEST_MANIFEST has unique existing files with non-empty reasons and modules', () => {
  assert.ok(SLOW_TEST_MANIFEST.length > 0, 'SLOW_TEST_MANIFEST must not be empty')
  assert.equal(SLOW_TEST_FILES.length, SLOW_TEST_MANIFEST.length)

  const seen = new Set()
  for (const entry of SLOW_TEST_MANIFEST) {
    assert.equal(typeof entry.file, 'string')
    assert.ok(entry.file.endsWith('.test.js') || entry.file.endsWith('.test.cjs'), `unexpected test filename: ${entry.file}`)
    assert.ok(!seen.has(entry.file), `duplicate slow test entry: ${entry.file}`)
    seen.add(entry.file)

    assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length > 0, `missing reason for ${entry.file}`)
    assert.ok(Array.isArray(entry.modules) && entry.modules.length > 0, `missing module paths for ${entry.file}`)

    const fullPath = path.join(DEFAULT_TEST_DIR, entry.file)
    assert.ok(existsSync(fullPath), `slow test file does not exist on disk: ${entry.file}`)
  }
})

test('fast and slow tiers are strictly disjoint and partition 100% of test/*.test.js', () => {
  const diskFiles = discoverTestFiles(DEFAULT_TEST_DIR)
  const tiers = resolveTestTiers(DEFAULT_TEST_DIR)

  assert.deepEqual(tiers.missingSlowFiles, [], 'SLOW_TEST_FILES contains stale/missing paths')
  assert.deepEqual(tiers.all, diskFiles)
  assert.ok(tiers.fast.length > 0, 'fast tier must not be empty')
  assert.ok(tiers.slow.length > 0, 'slow tier must not be empty')
  assert.equal(tiers.slow.length, SLOW_TEST_FILES.length)

  const fastSet = new Set(tiers.fast)
  const slowSet = new Set(tiers.slow)
  for (const name of fastSet) {
    assert.ok(!slowSet.has(name), `overlap between fast and slow tiers: ${name}`)
  }

  const union = [...tiers.fast, ...tiers.slow].sort()
  assert.deepEqual(union, diskFiles, 'union of fast and slow must equal all discovered test files')
  assert.ok(fastSet.has('testTiering.test.js'), 'testTiering.test.js must run in fast tier')
})

test('selectTestFiles resolves fast, slow, all, and legacy unit alias stably', () => {
  const fastA = selectTestFiles('fast', DEFAULT_TEST_DIR)
  const fastB = selectTestFiles('fast', DEFAULT_TEST_DIR)
  const unit = selectTestFiles('unit', DEFAULT_TEST_DIR)
  const slow = selectTestFiles('slow', DEFAULT_TEST_DIR)
  const all = selectTestFiles('all', DEFAULT_TEST_DIR)

  assert.deepEqual(fastA.files, fastB.files)
  assert.deepEqual(unit.files, fastA.files)
  assert.equal(unit.mode, 'fast')
  assert.ok(fastA.paths.length > 0 && fastA.paths.every((p) => existsSync(p)))
  assert.ok(slow.paths.length > 0 && slow.paths.every((p) => existsSync(p)))
  assert.equal(all.files.length, fastA.files.length + slow.files.length)
  assert.throws(() => selectTestFiles('unknown-mode', DEFAULT_TEST_DIR), /Unsupported test tier mode/)
})

test('newly added test files default into fast tier and stale slow entries are detected', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'poe-test-tiering-'))
  try {
    writeFileSync(path.join(tmpDir, 'alpha.test.js'), '// fast by default\n')
    writeFileSync(path.join(tmpDir, 'heavy.test.js'), '// slow\n')
    writeFileSync(path.join(tmpDir, 'helper.js'), '// ignored helper\n')

    const tiers = resolveTestTiers(tmpDir, ['heavy.test.js', 'ghost.test.js'])
    assert.deepEqual(tiers.all, ['alpha.test.js', 'heavy.test.js'])
    assert.deepEqual(tiers.fast, ['alpha.test.js'])
    assert.deepEqual(tiers.slow, ['heavy.test.js'])
    assert.deepEqual(tiers.missingSlowFiles, ['ghost.test.js'])
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('resolveDefaultConcurrency bounds slow workers on CI and respects env override', () => {
  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 4, isCi: true, envConcurrency: '' }), 2)
  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 16, isCi: false, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('fast', { cpuCount: 4, isCi: true, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('fast', { cpuCount: 12, isCi: false, envConcurrency: '' }), 8)
  assert.equal(resolveDefaultConcurrency('all', { cpuCount: 12, isCi: false, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 4, isCi: true, envConcurrency: '3' }), 3)
})

test('scripts/runTests.js --dry-run --json matches resolveTestTiers for fast and slow', () => {
  const tiers = resolveTestTiers(DEFAULT_TEST_DIR)
  const slowOut = JSON.parse(
    execFileSync(process.execPath, ['scripts/runTests.js', 'slow', '--dry-run', '--json'], { encoding: 'utf8' })
  )
  const fastOut = JSON.parse(
    execFileSync(process.execPath, ['scripts/runTests.js', 'fast', '--dry-run', '--json'], { encoding: 'utf8' })
  )

  assert.equal(slowOut.mode, 'slow')
  assert.deepEqual(slowOut.files, tiers.slow)
  assert.equal(fastOut.mode, 'fast')
  assert.deepEqual(fastOut.files, tiers.fast)
  assert.equal(fastOut.count + slowOut.count, tiers.all.length)
})

test('workflows use fast tier for release/CI and pin actions in slow-tests.yml', () => {
  const root = path.resolve(DEFAULT_TEST_DIR, '..')
  const readUtf8 = (rel) => readFileSync(path.join(root, rel), 'utf8')
  const releaseYml = readUtf8('.github/workflows/release.yml')
  const ciYml = readUtf8('.github/workflows/windows-ci.yml')
  const slowYml = readUtf8('.github/workflows/slow-tests.yml')

  assert.match(releaseYml, /npm run test:fast/)
  assert.match(releaseYml, /npm run release:smoke/)
  assert.match(ciYml, /npm run test:fast/)
  assert.match(ciYml, /npm run release:smoke/)
  assert.match(slowYml, /permissions:\s*\r?\n\s*contents: read/)
  assert.match(slowYml, /npm run test:slow/)
  assert.doesNotMatch(slowYml, /uses:\s+\S+@(v\d+|main|master)\s*$/m)
})
