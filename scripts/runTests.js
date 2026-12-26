import os from 'node:os'
import { spawnSync } from 'node:child_process'
import {
  DEFAULT_TEST_DIR,
  SLOW_TEST_MANIFEST,
  normalizeTierMode,
  parseStrictPositiveInt,
  resolveDefaultConcurrency,
  resolveTestTiers,
  selectTestFiles
} from './testTiers.js'

const VALID_MODES = new Set(['fast', 'slow', 'all', 'list', 'unit'])

// Node / `node --test` flags that consume the immediately following argv token when not using `--flag=value`.
const NODE_FLAGS_WITH_VALUE = new Set([
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-shard',
  '--test-timeout',
  '--test-concurrency',
  '--test-isolation',
  '--test-coverage-branches',
  '--test-coverage-functions',
  '--test-coverage-lines',
  '--test-coverage-include',
  '--test-coverage-exclude',
  '--test-rerun-failures',
  '--import',
  '--require',
  '-r',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '-C',
  '--env-file',
  '--env-file-if-exists',
  '--max-old-space-size',
  '--inspect',
  '--inspect-brk'
])

function hasExplicitConcurrencyFlag(extraNodeArgs) {
  return extraNodeArgs.some(
    (arg) => arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')
  )
}

function parseCliArgs(argv) {
  let mode = 'fast'
  let modeSet = false
  let dryRun = false
  let json = false
  let concurrency = null
  let passthroughOnly = false
  const extraNodeArgs = []
  const explicitTargets = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]

    if (!passthroughOnly) {
      if (arg === '--') {
        passthroughOnly = true
        continue
      }
      if (!modeSet && !arg.startsWith('-')) {
        mode = arg
        modeSet = true
        continue
      }
      if (arg === '--dry-run') {
        dryRun = true
        continue
      }
      if (arg === '--json') {
        json = true
        continue
      }
      if (arg.startsWith('--concurrency=')) {
        const rawValue = arg.slice('--concurrency='.length)
        const value = parseStrictPositiveInt(rawValue)
        if (value === null) {
          console.error(`Invalid --concurrency value: ${arg} (expected a positive integer)`)
          process.exit(2)
        }
        concurrency = value
        continue
      }
      if (arg === '--concurrency') {
        const next = argv[i + 1]
        const value = parseStrictPositiveInt(next)
        if (value === null) {
          console.error(`Invalid --concurrency value: ${next ?? '<missing>'} (expected a positive integer)`)
          process.exit(2)
        }
        concurrency = value
        i += 1
        continue
      }
    }

    if (arg.startsWith('-')) {
      extraNodeArgs.push(arg)
      if (!arg.includes('=') && NODE_FLAGS_WITH_VALUE.has(arg) && i + 1 < argv.length) {
        extraNodeArgs.push(argv[i + 1])
        i += 1
      }
      continue
    }

    explicitTargets.push(arg)
  }

  return { mode, dryRun, json, concurrency, extraNodeArgs, explicitTargets }
}

const {
  mode,
  dryRun,
  json,
  concurrency: cliConcurrency,
  extraNodeArgs,
  explicitTargets
} = parseCliArgs(process.argv.slice(2))

if (!VALID_MODES.has(mode)) {
  console.error('Usage: node scripts/runTests.js <fast|slow|all|list|unit> [--dry-run] [--json] [--concurrency=<n>] [targets...] [-- ...nodeTestArgs]')
  process.exit(2)
}

if (mode === 'list') {
  const tiers = resolveTestTiers(DEFAULT_TEST_DIR)
  console.log(JSON.stringify({
    total: tiers.all.length,
    fast: tiers.fast.length,
    slow: tiers.slow.length,
    missingSlowFiles: tiers.missingSlowFiles,
    slowManifest: SLOW_TEST_MANIFEST,
    slowFiles: tiers.slow,
    fastFiles: tiers.fast
  }, null, 2))
  process.exit(tiers.missingSlowFiles.length > 0 ? 1 : 0)
}

const selection = selectTestFiles(mode, DEFAULT_TEST_DIR)
if (selection.tiers.missingSlowFiles.length > 0) {
  console.error(`[test:${selection.mode}] Stale entries in SLOW_TEST_FILES: ${selection.tiers.missingSlowFiles.join(', ')}`)
  process.exit(1)
}

let effectiveConcurrency
try {
  effectiveConcurrency = cliConcurrency ?? resolveDefaultConcurrency(selection.mode)
} catch (error) {
  console.error(`[test:${selection.mode}] ${error.message}`)
  process.exit(2)
}

const normalizedLabel = normalizeTierMode(mode)
const usingExplicitTargets = explicitTargets.length > 0
const spawnTargets = usingExplicitTargets ? explicitTargets : selection.relativePaths
const reportedFiles = usingExplicitTargets ? explicitTargets : selection.files

if (dryRun) {
  if (json) {
    console.log(JSON.stringify({
      mode: normalizedLabel,
      requestedMode: mode,
      concurrency: effectiveConcurrency,
      count: reportedFiles.length,
      total: selection.tiers.all.length,
      explicitTargets,
      extraNodeArgs,
      files: reportedFiles
    }, null, 2))
  } else {
    const scope = usingExplicitTargets
      ? `${reportedFiles.length} explicit target(s)`
      : `${reportedFiles.length} / ${selection.tiers.all.length} test files`
    console.log(`[test:${normalizedLabel}] Dry run: ${scope} (concurrency=${effectiveConcurrency})`)
    for (const file of reportedFiles) {
      console.log(`  - ${usingExplicitTargets ? file : `test/${file}`}`)
    }
  }
  process.exit(0)
}

const scopeSummary = usingExplicitTargets
  ? `${reportedFiles.length} explicit target(s)`
  : `${reportedFiles.length} / ${selection.tiers.all.length} test files`
console.log(`[test:${normalizedLabel}] Running ${scopeSummary} (concurrency=${effectiveConcurrency})...`)

const nodeArgs = ['--test']
if (!hasExplicitConcurrencyFlag(extraNodeArgs)) {
  nodeArgs.push(`--test-concurrency=${effectiveConcurrency}`)
}
nodeArgs.push(...extraNodeArgs, ...spawnTargets)

const result = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit' })

if (result.error) {
  console.error(`[test:${normalizedLabel}] Failed to launch node --test: ${result.error.message}`)
  process.exit(1)
}

if (result.signal) {
  const signalCode = os.constants.signals[result.signal]
  console.error(`[test:${normalizedLabel}] Test runner terminated by signal ${result.signal}`)
  process.exit(typeof signalCode === 'number' ? 128 + signalCode : 1)
}

process.exit(result.status ?? 1)
