import { readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_TEST_DIR = path.resolve('test')
export const EXCLUDED_TEST_DIRS = Object.freeze(new Set(['fixtures', 'helpers', 'node_modules']))
const STRICT_POSITIVE_INT_RE = /^[1-9]\d*$/

/**
 * Single source of truth for heavy/slow test files.
 * Any test file under `test/` matching `*.test.(js|cjs|mjs)` (recursively, excluding
 * fixtures/helpers/node_modules) that is NOT listed here automatically belongs to the
 * `fast` tier (zero-miss default).
 *
 * Categories:
 * - crafting-mc: heavy Monte Carlo / multi-stage crafting solver benchmarks & holdout suites
 * - vision-e2e: heavy Python OpenCV/OCR screenshot fixtures, Vite SSR/E2E suites & explicit *Slow*.suite files
 * - pob-headless: heavy headless PoB 3.30 LuaJIT live calculation integration suites
 */
export const SLOW_TEST_MANIFEST = Object.freeze([
  // --- Heavy crafting Monte Carlo / multi-stage solver benchmarks ---
  {
    file: 'craftRecombAdvancedTopologies.test.js',
    category: 'crafting-mc',
    reason: '高阶合成器拓扑蒙特卡洛与多路径求解（本地实测 ~178s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftMatchPoolOptimizerMC.test.js',
    category: 'crafting-mc',
    reason: '词缀匹配池蒙特卡洛优化仿真（本地实测 ~156s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftOptimalBenchmark.test.js',
    category: 'crafting-mc',
    reason: '做装最优路径全量基准评测（本地实测 ~148s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftValueMode.test.js',
    category: 'crafting-mc',
    reason: '做装价值模式求解器与 Vite 前端联测（本地实测 ~129s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftGuideBenchmarkFixes.test.js',
    category: 'crafting-mc',
    reason: '做装引导基准回归求解（本地实测 ~107s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftOptimalHoldout.test.js',
    category: 'crafting-mc',
    reason: '做装最优路径留出集评测（本地实测 ~80s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftPartialLockAndHeavyTail.test.js',
    category: 'crafting-mc',
    reason: '半锁词缀与重尾分布蒙特卡洛仿真（本地实测 ~64s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftReviewBatchB.test.js',
    category: 'crafting-mc',
    reason: '做装求解器批量回归基准（本地实测 ~43s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftOptimizerPanel.test.js',
    category: 'crafting-mc',
    reason: '做装优化器面板 Vite 编译与重型求解联测（本地实测 ~38s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftMissingRoutes.test.js',
    category: 'crafting-mc',
    reason: '缺失做装路线全量枚举与求解验证（本地实测 ~20s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },
  {
    file: 'craftingRecombinator.test.js',
    category: 'crafting-mc',
    reason: '合成器概率仿真与多方案路线评估（本地实测 ~15s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftStagedOptimizer.test.js',
    category: 'crafting-mc',
    reason: '分阶段做装优化器仿真与回放（本地实测 ~13s）',
    modules: ['electron/modules/crafting']
  },
  {
    file: 'craftSameSideVeiledRegression.test.js',
    category: 'crafting-mc',
    reason: '单侧隐匿词缀无条件 1500 次蒙特卡洛真值校验（实测 ~7~12.5s）',
    modules: ['electron/modules/crafting', 'src/domains/crafting']
  },

  // --- Heavy Python vision / OCR / Vite E2E suites ---
  {
    file: 'mapMechanicRoller.test.js',
    category: 'vision-e2e',
    reason: '地图机制洗图 Python 视觉识别与全链路测试（本地实测 ~69s）',
    modules: ['electron/modules/combat', 'src/assets/scripts/map_mechanic_vision.py', 'src/assets/scripts/map_mechanic_roller.py', 'shared/mapMechanicRoller.js']
  },
  {
    file: 'mapMechanicRollerBatch1.test.js',
    category: 'vision-e2e',
    reason: '地图机制洗图 Batch1 Python OpenCV/RapidOCR 多分辨率选卡与实景对抗回归（本地实测 ~30s）',
    modules: ['electron/modules/combat', 'src/assets/scripts/map_mechanic_vision.py', 'src/assets/scripts/map_mechanic_roller.py', 'shared/mapMechanicRoller.js']
  },
  {
    file: 'bagVisualOccupancy.test.js',
    category: 'vision-e2e',
    reason: '背包格子视觉占用 Python 实图分类测试（本地实测 ~14s）',
    modules: ['electron/modules/bag', 'src/assets/scripts/bag_auto_stash_template.py', 'src/assets/scripts/slot_highlight_classifier.py']
  },
  {
    file: 'sanctumSlow.1.suite.test.js',
    category: 'vision-e2e',
    reason: '圣所多分辨率 PNG 截图 OCR 识别重型套件 1（本地实测 ~65s）',
    modules: ['electron/modules/sanctum', 'src/assets/scripts/sanctum_ocr.py', 'src/assets/scripts/sanctum_recognition.py']
  },
  {
    file: 'sanctumSlow.2.suite.test.js',
    category: 'vision-e2e',
    reason: '圣所多截图状态识别重型套件 2（本地实测 ~16s）',
    modules: ['electron/modules/sanctum', 'src/assets/scripts/sanctum_recognition.py']
  },
  {
    file: 'sanctumSlow.3.suite.test.js',
    category: 'vision-e2e',
    reason: '圣所实时驱动与多图 OCR 重型套件 3（本地实测 ~36s）',
    modules: ['electron/modules/sanctum', 'src/assets/scripts/sanctum_ocr.py', 'src/assets/scripts/sanctum_tooltip.py']
  },
  {
    file: 'sanctumSlow.4.suite.test.js',
    category: 'vision-e2e',
    reason: '圣所 Python 运行时重型套件 4（显式 Slow 套件）',
    modules: ['electron/modules/sanctum']
  },
  {
    file: 'mapAndChartSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '地图与异界图 Python 探针重型套件（本地实测 ~27s）',
    modules: ['electron/modules/item', 'src/assets/scripts/chart_mods_probe.py', 'src/assets/scripts/map_rolling_template.py']
  },
  {
    file: 'craftingSlow.1.suite.test.js',
    category: 'vision-e2e',
    reason: '做装 Python/Vite 端到端重型套件 1（本地实测 ~26s）',
    modules: ['electron/modules/crafting', 'src/assets/scripts/crafting_template.py']
  },
  {
    file: 'craftingSlow.2.suite.test.js',
    category: 'vision-e2e',
    reason: '做装 Python/Vite 端到端重型套件 2（本地实测 ~13s）',
    modules: ['electron/modules/crafting', 'src/assets/scripts/crafting_template.py']
  },
  {
    file: 'puzzleSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '拼图视觉分析与自动摆放 Python 重型套件（本地实测 ~25s）',
    modules: ['electron/modules/puzzle', 'src/domains/puzzle', 'src/assets/scripts/puzzle_analyzer.py', 'src/assets/scripts/puzzle_auto_place.py']
  },
  {
    file: 'priceCheckSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '查价 Python/Vite 端到端重型套件（本地实测 ~12s）',
    modules: ['electron/modules/priceCheck', 'electron/modules/localization']
  },
  {
    file: 'stashAndTradeSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '仓库取件与浮士德交易 Python 视觉重型套件（本地实测 ~11s）',
    modules: ['electron/modules/faustus', 'electron/modules/stashPickup', 'src/assets/scripts/faustus_market_repricing.py', 'src/assets/scripts/stash_pickup_template.py', 'src/assets/scripts/stash_tab_selector.py']
  },
  {
    file: 'generalFeaturesSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '通用功能 Python/Vite 跨端重型套件（本地实测 ~9s）',
    modules: ['electron/modules/interfaceDetection', 'electron/modules/bag', 'electron/modules/watcher']
  },
  {
    file: 'localizationSlow.suite.test.js',
    category: 'vision-e2e',
    reason: '本地化 Python 跨进程重型套件（显式 Slow 套件，本地实测 ~4s）',
    modules: ['electron/modules/localization', 'electron/modules/item']
  },

  // --- Heavy headless PoB LuaJIT integration tests ---
  {
    file: 'pobAdvisor.test.js',
    category: 'pob-headless',
    reason: 'PoB 顾问全量 Headless LuaJIT 实机计算集成（本地实测 ~56s）',
    modules: ['electron/modules/pobAdvisor', 'electron/modules/pobExport', 'shared/pobAdvisor.js']
  },
  {
    file: 'pobTimelessJewelGaps.test.js',
    category: 'pob-headless',
    reason: '永恒珠宝缺口 Headless LuaJIT 与 Python 重型计算（本地实测 ~25s）',
    modules: ['electron/modules/pobAdvisor', 'electron/modules/pobExport']
  },
  {
    file: 'pobAdvisorPhase3Next.test.js',
    category: 'pob-headless',
    reason: '守望之眼/深渊珠宝 Headless PoB 实机优化（本地实测 ~15s）',
    modules: ['electron/modules/pobAdvisor', 'shared/pobAdvisor.js']
  },
  {
    file: 'pobAdvisorBatch2.test.js',
    category: 'pob-headless',
    reason: '召唤物/光环 Headless PoB 3.30 实机集成（本地实测 ~10s）',
    modules: ['electron/modules/pobAdvisor']
  },
  {
    file: 'pobAdvisorPhase1Next.test.js',
    category: 'pob-headless',
    reason: 'PoB 规则补丁与 Headless PoB 实机集成（本地实测 ~10s）',
    modules: ['electron/modules/pobAdvisor', 'electron/modules/analysisRules', 'shared/pobAdvisorPatchRules.js']
  }
])

export const SLOW_TEST_FILES = Object.freeze(SLOW_TEST_MANIFEST.map((entry) => entry.file))
export const SLOW_TEST_FILE_SET = new Set(SLOW_TEST_FILES)

export function isTestFileName(name) {
  return /\.test\.(?:js|cjs|mjs)$/.test(name)
}

export function normalizeTestRelativePath(relPath) {
  return relPath.split(path.sep).join('/')
}

export function parseStrictPositiveInt(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null
  }
  const str = String(raw ?? '').trim()
  if (!STRICT_POSITIVE_INT_RE.test(str)) return null
  const value = Number(str)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export function discoverTestFiles(testDir = DEFAULT_TEST_DIR) {
  const rootDir = path.resolve(testDir)
  const found = []

  function walk(currentDir, prefix) {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || EXCLUDED_TEST_DIRS.has(entry.name)) continue
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
        walk(path.join(currentDir, entry.name), nextPrefix)
        continue
      }
      if (entry.isFile() && isTestFileName(entry.name)) {
        found.push(prefix ? `${prefix}/${entry.name}` : entry.name)
      }
    }
  }

  walk(rootDir, '')
  return found.sort()
}

export function resolveTestTiers(testDir = DEFAULT_TEST_DIR, slowFiles = SLOW_TEST_FILES) {
  const all = discoverTestFiles(testDir)
  const allSet = new Set(all)
  const slowSet = new Set(slowFiles.map((name) => normalizeTestRelativePath(name)))

  const fast = []
  const slow = []
  for (const name of all) {
    if (slowSet.has(name)) slow.push(name)
    else fast.push(name)
  }

  const missingSlowFiles = [...slowSet].filter((name) => !allSet.has(name)).sort()
  return {
    testDir: path.resolve(testDir),
    all,
    fast,
    slow,
    missingSlowFiles
  }
}

export function normalizeTierMode(rawMode = 'fast') {
  if (rawMode === 'unit') return 'fast'
  return rawMode
}

export function toSpawnTargetPath(fullPath, cwd = process.cwd()) {
  const rel = path.relative(cwd, fullPath)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel
  }
  return fullPath
}

export function selectTestFiles(mode = 'fast', testDir = DEFAULT_TEST_DIR, slowFiles = SLOW_TEST_FILES) {
  const normalized = normalizeTierMode(mode)
  const tiers = resolveTestTiers(testDir, slowFiles)
  let files = null
  if (normalized === 'all') files = tiers.all
  else if (normalized === 'slow') files = tiers.slow
  else if (normalized === 'fast') files = tiers.fast
  else throw new Error(`Unsupported test tier mode: ${mode}`)

  const paths = files.map((name) => path.join(tiers.testDir, name))
  const relativePaths = paths.map((fullPath) => toSpawnTargetPath(fullPath))

  return {
    mode: normalized,
    tiers,
    files,
    paths,
    relativePaths
  }
}

export function resolveDefaultConcurrency(mode, {
  cpuCount = os.cpus().length,
  isCi = Boolean(process.env.CI),
  envConcurrency = process.env.POE_TEST_CONCURRENCY
} = {}) {
  if (envConcurrency !== undefined && envConcurrency !== null && String(envConcurrency).trim() !== '') {
    const parsedEnv = parseStrictPositiveInt(envConcurrency)
    if (parsedEnv === null) {
      throw new Error(`Invalid POE_TEST_CONCURRENCY value: ${envConcurrency} (expected a positive integer)`)
    }
    return parsedEnv
  }
  const normalized = normalizeTierMode(mode)
  const safeCpu = Math.max(1, Number(cpuCount) || 4)
  if (normalized === 'slow') {
    // Cap slow concurrency to avoid CPU/RAM thrashing across Monte Carlo / LuaJIT / OCR workers
    return isCi ? Math.min(2, safeCpu) : Math.min(4, Math.max(2, Math.floor(safeCpu / 2)))
  }
  if (normalized === 'fast') {
    return isCi ? Math.min(4, Math.max(2, safeCpu)) : Math.min(8, Math.max(4, safeCpu - 2))
  }
  // `all` keeps the historical balanced concurrency of 4
  return Math.min(4, Math.max(2, safeCpu))
}
