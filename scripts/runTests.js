import { spawnSync } from 'node:child_process'
import {
  DEFAULT_TEST_DIR,
  SLOW_TEST_MANIFEST,
  normalizeTierMode,
  resolveDefaultConcurrency,
  resolveTestTiers,
  selectTestFiles
} from './testTiers.js'

const VALID_MODES = new Set(['fast', 'slow', 'all', 'list', 'unit'])

function parseCliArgs(argv) {
  let mode = 'fast'
  let modeSet = false
  let dryRun = false
  let json = false
  let concurrency = null
  const extraNodeArgs = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') {
      extraNodeArgs.push(...argv.slice(i + 1))
      break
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
      const value = Number.parseInt(arg.slice('--concurrency='.length), 10)
      if (!Number.isInteger(value) || value <= 0) {
        console.error(`Invalid --concurrency value: ${arg}`)
        process.exit(2)
      }
      concurrency = value
      continue
    }
    if (arg === '--concurrency') {
      const next = argv[i + 1]
      const value = Number.parseInt(String(next ?? ''), 10)
      if (!Number.isInteger(value) || value <= 0) {
        console.error(`Invalid --concurrency value: ${next}`)
        process.exit(2)
      }
      concurrency = value
      i += 1
      continue
    }
    extraNodeArgs.push(arg)
  }

  return { mode, dryRun, json, concurrency, extraNodeArgs }
}

const { mode, dryRun, json, concurrency: cliConcurrency, extraNodeArgs } = parseCliArgs(process.argv.slice(2))

if (!VALID_MODES.has(mode)) {
  console.error('Usage: node scripts/runTests.js <fast|slow|all|list|unit> [--dry-run] [--json] [--concurrency=<n>] [-- ...nodeTestArgs]')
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

const effectiveConcurrency = cliConcurrency ?? resolveDefaultConcurrency(selection.mode)
const normalizedLabel = normalizeTierMode(mode)

if (dryRun) {
  if (json) {
    console.log(JSON.stringify({
      mode: normalizedLabel,
      requestedMode: mode,
      concurrency: effectiveConcurrency,
      count: selection.files.length,
      total: selection.tiers.all.length,
      files: selection.files
    }, null, 2))
  } else {
    console.log(`[test:${normalizedLabel}] Dry run: ${selection.files.length} / ${selection.tiers.all.length} test files (concurrency=${effectiveConcurrency})`)
    for (const file of selection.files) {
      console.log(`  - test/${file}`)
    }
  }
  process.exit(0)
}

console.log(`[test:${normalizedLabel}] Running ${selection.files.length} / ${selection.tiers.all.length} test files (concurrency=${effectiveConcurrency})...`)

const result = spawnSync(
  process.execPath,
  ['--test', `--test-concurrency=${effectiveConcurrency}`, ...extraNodeArgs, ...selection.paths],
  { stdio: 'inherit' }
)

process.exit(result.status ?? 1)
