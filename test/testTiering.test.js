import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_TEST_DIR,
  SLOW_TEST_FILES,
  SLOW_TEST_MANIFEST,
  discoverTestFiles,
  parseStrictPositiveInt,
  resolveDefaultConcurrency,
  resolveTestTiers,
  selectTestFiles,
  toSpawnTargetPath
} from '../scripts/testTiers.js'

const REPO_ROOT = path.resolve(DEFAULT_TEST_DIR, '..')

function extractWorkflowEventPaths(yamlText, eventName) {
  const lines = yamlText.split(/\r?\n/)
  let inEvent = false
  let inPaths = false
  const results = []

  for (const line of lines) {
    if (!inEvent) {
      if (new RegExp(`^  ${eventName}:\\s*$`).test(line)) {
        inEvent = true
      }
      continue
    }
    if (/^  \S/.test(line) || /^\S/.test(line)) {
      break
    }
    if (!inPaths) {
      if (/^    paths:\s*$/.test(line)) {
        inPaths = true
      }
      continue
    }
    if (/^    \S/.test(line)) {
      break
    }
    const itemMatch = line.match(/^      -\s+["']?([^"']+?)["']?\s*$/)
    if (itemMatch) {
      results.push(itemMatch[1])
    }
  }

  return results
}

function globToRegExp(pattern) {
  let out = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  out += '$'
  return new RegExp(out)
}

function matchesAnyWorkflowPath(relPath, patterns) {
  const normalized = relPath.replace(/\\/g, '/')
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized))
}

test('SLOW_TEST_MANIFEST has unique existing files, valid modules on disk, and includes craftSameSideVeiledRegression', () => {
  assert.ok(SLOW_TEST_MANIFEST.length > 0, 'SLOW_TEST_MANIFEST must not be empty')
  assert.equal(SLOW_TEST_FILES.length, SLOW_TEST_MANIFEST.length)
  assert.ok(
    SLOW_TEST_FILES.includes('craftSameSideVeiledRegression.test.js'),
    'craftSameSideVeiledRegression.test.js (1500x MC) must belong to SLOW_TEST_MANIFEST'
  )

  const seen = new Set()
  for (const entry of SLOW_TEST_MANIFEST) {
    assert.equal(typeof entry.file, 'string')
    assert.match(entry.file, /\.test\.(?:js|cjs|mjs)$/, `unexpected test filename: ${entry.file}`)
    assert.ok(!seen.has(entry.file), `duplicate slow test entry: ${entry.file}`)
    seen.add(entry.file)

    assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length > 0, `missing reason for ${entry.file}`)
    assert.ok(Array.isArray(entry.modules) && entry.modules.length > 0, `missing module paths for ${entry.file}`)

    const fullPath = path.join(DEFAULT_TEST_DIR, entry.file)
    assert.ok(existsSync(fullPath), `slow test file does not exist on disk: ${entry.file}`)

    for (const modPath of entry.modules) {
      const fullModPath = path.join(REPO_ROOT, modPath)
      assert.ok(existsSync(fullModPath), `manifest module path does not exist on disk: ${entry.file} -> ${modPath}`)
    }
  }
})

test('fast and slow tiers are strictly disjoint and partition 100% of discovered test files', () => {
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

test('selectTestFiles resolves fast, slow, all, and legacy unit alias stably with relative spawn paths', () => {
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

  // Relative spawn paths prevent hitting Win32 32,767 CreateProcessW command-line limit
  assert.ok(all.relativePaths.every((p) => !path.isAbsolute(p)), 'relativePaths must stay relative to repo cwd')
  const joinedLength = all.relativePaths.join(' ').length
  assert.ok(joinedLength < 12000, `all-mode relative CLI length unexpectedly large: ${joinedLength}`)
  assert.equal(toSpawnTargetPath(path.join(REPO_ROOT, 'test', 'testTiering.test.js'), REPO_ROOT), path.join('test', 'testTiering.test.js'))
})

test('discoverTestFiles recursively finds *.test.(js|cjs|mjs) in subdirectories while excluding fixtures/helpers/node_modules', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'poe-test-tiering-'))
  try {
    writeFileSync(path.join(tmpDir, 'alpha.test.js'), '// fast js\n')
    writeFileSync(path.join(tmpDir, 'beta.test.mjs'), '// fast mjs\n')
    mkdirSync(path.join(tmpDir, 'nested', 'deep'), { recursive: true })
    writeFileSync(path.join(tmpDir, 'nested', 'gamma.test.cjs'), '// fast nested cjs\n')
    writeFileSync(path.join(tmpDir, 'nested', 'deep', 'heavy.test.js'), '// slow nested\n')
    writeFileSync(path.join(tmpDir, 'helper.js'), '// ignored helper\n')

    for (const ignoredDir of ['fixtures', 'helpers', 'node_modules']) {
      mkdirSync(path.join(tmpDir, ignoredDir), { recursive: true })
      writeFileSync(path.join(tmpDir, ignoredDir, 'ignored.test.js'), '// must not be scanned\n')
    }

    const tiers = resolveTestTiers(tmpDir, ['nested/deep/heavy.test.js', 'ghost.test.js'])
    assert.deepEqual(tiers.all, ['alpha.test.js', 'beta.test.mjs', 'nested/deep/heavy.test.js', 'nested/gamma.test.cjs'])
    assert.deepEqual(tiers.fast, ['alpha.test.js', 'beta.test.mjs', 'nested/gamma.test.cjs'])
    assert.deepEqual(tiers.slow, ['nested/deep/heavy.test.js'])
    assert.deepEqual(tiers.missingSlowFiles, ['ghost.test.js'])
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('resolveDefaultConcurrency and parseStrictPositiveInt enforce strict positive integers', () => {
  assert.equal(parseStrictPositiveInt('4'), 4)
  assert.equal(parseStrictPositiveInt(8), 8)
  for (const invalid of ['0', '-1', '2abc', '2.5', 'abc', '', null, undefined, 0, -2, 2.5]) {
    assert.equal(parseStrictPositiveInt(invalid), null, `expected invalid concurrency: ${String(invalid)}`)
  }

  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 4, isCi: true, envConcurrency: '' }), 2)
  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 16, isCi: false, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('fast', { cpuCount: 4, isCi: true, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('fast', { cpuCount: 12, isCi: false, envConcurrency: '' }), 8)
  assert.equal(resolveDefaultConcurrency('all', { cpuCount: 12, isCi: false, envConcurrency: '' }), 4)
  assert.equal(resolveDefaultConcurrency('slow', { cpuCount: 4, isCi: true, envConcurrency: '3' }), 3)

  for (const badEnv of ['2abc', '2.5', '0', '-1', 'abc']) {
    assert.throws(
      () => resolveDefaultConcurrency('fast', { cpuCount: 4, isCi: true, envConcurrency: badEnv }),
      /Invalid POE_TEST_CONCURRENCY/
    )
  }
})

test('scripts/runTests.js handles tier dry-runs, explicit file targets, flag values, and strict concurrency validation', () => {
  const tiers = resolveTestTiers(DEFAULT_TEST_DIR)

  const slowOut = JSON.parse(
    execFileSync(process.execPath, ['scripts/runTests.js', 'slow', '--dry-run', '--json'], { encoding: 'utf8' })
  )
  const fastOut = JSON.parse(
    execFileSync(process.execPath, ['scripts/runTests.js', 'fast', '--dry-run', '--json'], { encoding: 'utf8' })
  )
  assert.equal(slowOut.mode, 'slow')
  assert.deepEqual(slowOut.files, tiers.slow)
  assert.deepEqual(slowOut.explicitTargets, [])
  assert.equal(fastOut.mode, 'fast')
  assert.deepEqual(fastOut.files, tiers.fast)
  assert.equal(fastOut.count + slowOut.count, tiers.all.length)

  // Explicit single test target must NOT append all tier files
  const singleOut = JSON.parse(
    execFileSync(
      process.execPath,
      ['scripts/runTests.js', 'all', 'test/testTiering.test.js', '--dry-run', '--json'],
      { encoding: 'utf8' }
    )
  )
  assert.equal(singleOut.count, 1)
  assert.deepEqual(singleOut.explicitTargets, ['test/testTiering.test.js'])
  assert.deepEqual(singleOut.files, ['test/testTiering.test.js'])

  // Flag value after --test-name-pattern must NOT be misclassified as an explicit file target
  const patternOut = JSON.parse(
    execFileSync(
      process.execPath,
      ['scripts/runTests.js', 'fast', '--test-name-pattern', 'resolveDefaultConcurrency', '--dry-run', '--json'],
      { encoding: 'utf8' }
    )
  )
  assert.deepEqual(patternOut.explicitTargets, [])
  assert.equal(patternOut.count, tiers.fast.length)
  assert.deepEqual(patternOut.extraNodeArgs, ['--test-name-pattern', 'resolveDefaultConcurrency'])

  // Mixed flag value + explicit target
  const mixedOut = JSON.parse(
    execFileSync(
      process.execPath,
      ['scripts/runTests.js', 'all', '--test-name-pattern', 'strict', 'test/testTiering.test.js', '--dry-run', '--json'],
      { encoding: 'utf8' }
    )
  )
  assert.equal(mixedOut.count, 1)
  assert.deepEqual(mixedOut.explicitTargets, ['test/testTiering.test.js'])
  assert.deepEqual(mixedOut.extraNodeArgs, ['--test-name-pattern', 'strict'])

  // Invalid CLI --concurrency values must fail with exit code 2
  for (const badArg of ['--concurrency=2abc', '--concurrency=2.5', '--concurrency=0', '--concurrency=-1', '--concurrency=abc']) {
    const res = spawnSync(process.execPath, ['scripts/runTests.js', 'fast', badArg, '--dry-run'], { encoding: 'utf8' })
    assert.equal(res.status, 2, `expected exit 2 for ${badArg}, got ${res.status}`)
  }

  // Invalid POE_TEST_CONCURRENCY must fail with exit code 2
  for (const badEnv of ['2abc', '2.5', '0', '-1']) {
    const res = spawnSync(process.execPath, ['scripts/runTests.js', 'fast', '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, POE_TEST_CONCURRENCY: badEnv }
    })
    assert.equal(res.status, 2, `expected exit 2 for POE_TEST_CONCURRENCY=${badEnv}, got ${res.status}`)
  }
})

test('slow-tests.yml pull_request.paths and push.paths stay identical and cover 100% of slow files and manifest modules', () => {
  const slowYml = readFileSync(path.join(REPO_ROOT, '.github/workflows/slow-tests.yml'), 'utf8')
  const prPaths = extractWorkflowEventPaths(slowYml, 'pull_request')
  const pushPaths = extractWorkflowEventPaths(slowYml, 'push')

  assert.ok(prPaths.length > 0, 'pull_request.paths must not be empty')
  assert.deepEqual(prPaths, pushPaths, 'pull_request.paths and push.paths must stay strictly identical')

  for (const entry of SLOW_TEST_MANIFEST) {
    const testRel = `test/${entry.file}`
    assert.ok(
      matchesAnyWorkflowPath(testRel, prPaths),
      `slow-tests.yml paths does not match slow test file: ${testRel}`
    )

    for (const modPath of entry.modules) {
      const fullModPath = path.join(REPO_ROOT, modPath)
      const probePath = statSync(fullModPath).isDirectory() ? `${modPath.replace(/\/+$/, '')}/probe.js` : modPath
      assert.ok(
        matchesAnyWorkflowPath(probePath, prPaths),
        `slow-tests.yml paths does not match manifest module: ${entry.file} -> ${modPath} (probe: ${probePath})`
      )
    }
  }
})

test('all GitHub workflows pin external actions to 40-char SHAs and preserve tiering/concurrency guards', () => {
  const workflowDir = path.join(REPO_ROOT, '.github/workflows')
  const workflowFiles = readdirSync(workflowDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  assert.ok(workflowFiles.length >= 3)

  for (const file of workflowFiles) {
    const content = readFileSync(path.join(workflowDir, file), 'utf8')
    const usesMatches = [...content.matchAll(/^\s*-?\s*uses:\s*([^\r\n]+)$/gm)]
    for (const match of usesMatches) {
      const ref = match[1].trim()
      if (ref.startsWith('./')) continue
      assert.match(
        ref,
        /^[^@\s]+@[0-9a-f]{40}(?:\s+#.*)?$/,
        `${file} has unpinned action reference: ${ref}`
      )
    }
  }

  const releaseYml = readFileSync(path.join(workflowDir, 'release.yml'), 'utf8')
  const ciYml = readFileSync(path.join(workflowDir, 'windows-ci.yml'), 'utf8')
  const slowYml = readFileSync(path.join(workflowDir, 'slow-tests.yml'), 'utf8')

  assert.match(releaseYml, /npm run test:fast/)
  assert.match(releaseYml, /npm run release:smoke/)
  assert.match(ciYml, /npm run test:fast/)
  assert.match(ciYml, /npm run release:smoke/)
  assert.match(slowYml, /permissions:\s*\r?\n\s*contents: read/)
  assert.match(slowYml, /npm run test:slow/)
  assert.match(slowYml, /cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/)
})
