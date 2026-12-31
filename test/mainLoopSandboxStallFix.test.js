import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import * as builtinEngine from '../electron/modules/analysisRules/engineEntry.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { evaluatePatchInspection, evaluatePatchInspectionAsync } from '../electron/modules/affixPatch/evaluator.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

function alphaTag(index) {
  let out = ''
  let n = index + 1
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function buildLargeEntries(count = 2400) {
  const entries = [
    {
      table: 'baseitemtypes',
      id: 'Metadata/Items/Rings/Ring12',
      field: 'Name',
      kind: 'dat',
      en: 'Amethyst Ring',
      cn: '紫晶戒指',
      tw: '紫晶戒指',
      sourceHash: sha256('Amethyst Ring')
    },
    {
      table: 'metadata/statdescriptions/stat_descriptions.txt',
      id: 'base_maximum_life',
      field: 'variant:0',
      kind: 'stat',
      en: '+# to maximum Life',
      cn: '+# 最大生命',
      tw: '+# 最大生命',
      sourceHash: sha256('+# to maximum Life'),
      stats: {
        ids: ['base_maximum_life'],
        variants: [{ condition: '#', handlers: '', placeholders: ['#'] }]
      }
    }
  ]
  for (let i = 0; i < count; i += 1) {
    const tag = alphaTag(i)
    const isStat = i % 3 !== 0
    const en = isStat ? `+#% to Synthetic Resistance ${tag}` : `Synthetic Base ${tag}`
    entries.push({
      kind: isStat ? 'stat' : 'dat',
      table: isStat ? 'metadata/statdescriptions/stat_descriptions.txt' : (i % 15 === 0 ? 'BaseItemTypes.datc64' : 'Mods.datc64'),
      id: `syn_${i}`,
      field: isStat ? 'variant:0' : 'Name',
      en,
      cn: isStat ? `+#% 合成抗性 ${tag}` : `合成底材 ${tag}`,
      tw: isStat ? `+#% 合成抗性 ${tag} 繁` : `合成底材 ${tag} 繁`,
      sourceHash: sha256(en)
    })
  }
  return entries
}

test('localization/text + sandbox: 增量构建器与同步构建语义完全一致，分片让出事件循环且保留词典成员超时保护', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500, heavyTimeoutMs: 15000 })
  const entries = buildLargeEntries(1600)

  const syncBuiltin = builtinEngine.createLocalizationDictionary(entries)
  const syncSandbox = sandboxed.createLocalizationDictionary(entries)

  const builder = sandboxed.createLocalizationDictionaryBuilder(entries)
  let stepCalls = 0
  let timerFiredDuringBuild = 0
  const timer = setInterval(() => {
    timerFiredDuringBuild += 1
  }, 1)

  let res = { done: false }
  try {
    while (!res.done) {
      res = builder.step(200)
      stepCalls += 1
      if (!res.done) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
  } finally {
    clearInterval(timer)
  }

  const asyncSandbox = res.dictionary
  assert.ok(stepCalls >= 5, `期望分片执行至少 5 步，实际 ${stepCalls}`)
  assert.equal(typeof asyncSandbox?.toEnglish, 'function')
  assert.equal(asyncSandbox.toEnglish('紫晶戒指'), syncBuiltin.toEnglish('紫晶戒指'))
  assert.equal(asyncSandbox.toEnglish('+85 最大生命'), syncBuiltin.toEnglish('+85 最大生命'))
  assert.equal(asyncSandbox.toEnglish('+33% 合成抗性 K'), syncSandbox.toEnglish('+33% 合成抗性 K'))
  assert.deepEqual(asyncSandbox.aliasesFor('Amethyst Ring'), syncBuiltin.aliasesFor('Amethyst Ring'))
  assert.equal(asyncSandbox.localize('Amethyst Ring', { locale: 'cn' }), syncBuiltin.localize('Amethyst Ring', { locale: 'cn' }))
  // 返回词典回传至沙箱方法（hostToSandbox 解包）同样正常
  const aliasesFromAsync = sandboxed.localizationStructureAliases(asyncSandbox)
  const aliasesFromSync = sandboxed.localizationStructureAliases(syncSandbox)
  assert.deepEqual(aliasesFromAsync, aliasesFromSync)

  // 验证 builder.finish 享有 heavyTimeoutMs，同时产出词典成员方法仍受常规 timeoutMs 保护
  const stubs = builtinEngine
    ? Object.keys(sandboxed)
        .filter((k) => typeof sandboxed[k] === 'function' && k !== 'createLocalizationDictionaryBuilder')
        .map((k) => `${k}: () => ({})`)
        .join(',\n')
    : ''
  const timeoutProbeCode = `
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      createLocalizationDictionaryBuilder: () => ({
        step: () => ({ done: true, dictionary: { resolve: () => { while (true) {} } } }),
        finish: () => {
          const end = Date.now() + 80;
          while (Date.now() < end) {}
          return { resolve: () => { while (true) {} } };
        }
      })
    };
  `
  const probeEngine = loadSandboxedAnalysisEngine({ code: timeoutProbeCode, timeoutMs: 40, heavyTimeoutMs: 400 })
  const finishedDict = probeEngine.createLocalizationDictionaryBuilder([]).finish()
  assert.throws(
    () => finishedDict.resolve('test'),
    (error) => error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
  )
})

test('AnalysisRulesManager: 并发异步构建共享单次在途任务、同步接管无缝衔接、切引擎自动失效且跨服务零重复构建', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500, heavyTimeoutMs: 15000 })
  const entries = buildLargeEntries(1200)

  let builderCreateCount = 0
  let syncCreateCount = 0
  const instrumentedEngine = {
    ...sandboxed,
    createLocalizationDictionary: (list) => {
      syncCreateCount += 1
      return sandboxed.createLocalizationDictionary(list)
    },
    createLocalizationDictionaryBuilder: (list) => {
      builderCreateCount += 1
      return sandboxed.createLocalizationDictionaryBuilder(list)
    }
  }

  const manager = new AnalysisRulesManager({ builtinEngine: instrumentedEngine })

  // 1) LocalizationRuntime 与 PriceCheckService 并发请求同一 entries 时只创建 1 个增量构建器并共享同一词典对象
  let yieldCount = 0
  const p1 = manager.ensureLocalizationDictionaryAsync(entries, {
    revision: 'rev-shared',
    sliceItems: 250,
    yieldFn: () => new Promise((resolve) => {
      yieldCount += 1
      setImmediate(resolve)
    })
  })
  const p2 = manager.ensureLocalizationDictionaryAsync(entries, {
    revision: 'rev-shared',
    sliceItems: 250
  })

  const [dict1, dict2] = await Promise.all([p1, p2])
  assert.equal(dict1, dict2)
  assert.equal(builderCreateCount, 1)
  assert.equal(syncCreateCount, 0)
  assert.ok(yieldCount >= 4, `期望至少让出 4 次事件循环，实际 ${yieldCount}`)

  // 2) LocalizationRuntime 与 PriceCheckService 复用已缓存词典（零重复构建）
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => entries,
    revision: () => 'rev-shared',
    analysisRules: manager
  })
  await runtime.ensureReadyAsync()
  assert.equal(runtime.dictionary, dict1)

  const priceCheck = new PriceCheckService({
    client: { server: { id: 'international' } },
    auth: { registerCacheClearer() {}, getStatus: () => ({ authenticated: true }) },
    analysisRules: manager,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'rev-shared'
  })
  const pcDict = await priceCheck.ensureLocalizationResolverAsync()
  assert.equal(pcDict, dict1)
  assert.equal(builderCreateCount, 1)
  assert.equal(syncCreateCount, 0)

  // 3) 同步接管：在途异步构建尚未完成时，同步 getLocalizationDictionary 直接接管完成，双方拿到同一实例且零重复创建
  const entries2 = buildLargeEntries(1000)
  let releaseFirstYield
  const firstYieldEntered = new Promise((resolve) => { releaseFirstYield = resolve })
  let resumeAsync
  const blockedYield = () => new Promise((resolve) => {
    releaseFirstYield()
    resumeAsync = resolve
  })

  const asyncPromise = manager.ensureLocalizationDictionaryAsync(entries2, {
    revision: 'rev-takeover',
    sliceItems: 100,
    yieldFn: blockedYield
  })
  await firstYieldEntered
  const syncTakenOver = manager.getLocalizationDictionary(entries2, { revision: 'rev-takeover' })
  resumeAsync()
  const asyncResolved = await asyncPromise
  assert.equal(syncTakenOver, asyncResolved)
  assert.equal(builderCreateCount, 2)
  assert.equal(syncCreateCount, 0)

  // 4) 切换规则引擎（如 resetToBuiltin）立即清空缓存，下次构建使用新引擎
  manager.resetToBuiltin()
  const rebuilt = await manager.ensureLocalizationDictionaryAsync(entries, { revision: 'rev-shared', sliceItems: 400 })
  assert.notEqual(rebuilt, dict1)
  assert.equal(builderCreateCount, 3)
})

test('AnalysisRulesManager: 首步云端熔断回退 builtin 时保留新在途态（并发合流与同步接管零重复构建）', async () => {
  const entries = buildLargeEntries(600)
  let builtinBuilderCalls = 0
  let builtinSyncCalls = 0
  const builtinDict = builtinEngine.createLocalizationDictionary(entries)

  let releaseFirstBuiltinYield
  const firstBuiltinYieldEntered = new Promise((resolve) => { releaseFirstBuiltinYield = resolve })
  let resumeBuiltinYield
  const controlledYield = () => new Promise((resolve) => {
    if (releaseFirstBuiltinYield) {
      const done = releaseFirstBuiltinYield
      releaseFirstBuiltinYield = null
      done()
    }
    resumeBuiltinYield = resolve
  })

  const customBuiltinEngine = {
    ...builtinEngine,
    createLocalizationDictionary: (list) => {
      builtinSyncCalls += 1
      return builtinEngine.createLocalizationDictionary(list)
    },
    createLocalizationDictionaryBuilder: () => {
      builtinBuilderCalls += 1
      let stepped = false
      return {
        step: () => {
          if (!stepped) {
            stepped = true
            return { done: false, phase: 'validate', processed: 100, total: entries.length }
          }
          return { done: true, dictionary: builtinDict }
        },
        finish: () => builtinDict
      }
    }
  }

  const failingCloudEngine = {
    ...builtinEngine,
    createLocalizationDictionaryBuilder: () => ({
      step: () => {
        const timeoutErr = new Error('Script execution timed out after 1500ms')
        timeoutErr.code = 'ERR_SCRIPT_EXECUTION_TIMEOUT'
        throw timeoutErr
      },
      finish: () => {
        throw new Error('should not finish tripped cloud builder')
      }
    })
  }

  const manager = new AnalysisRulesManager({
    builtinEngine: customBuiltinEngine,
    logger: { info() {}, warn() {}, error() {} }
  })
  manager._activateCloudEngine(
    { releaseId: 'cloud-bad-first-step', ruleSeq: 9999999999 },
    failingCloudEngine,
    builtinEngine.DEFAULT_CATALOG_PATCHES
  )

  // 1) 首步即触发云端熔断并同步递归启动 builtin 构建，此时在途表必须指向新的 builtin state 而非已取消的旧云端 state
  const p1 = manager.ensureLocalizationDictionaryAsync(entries, {
    revision: 'rev-fallback',
    sliceItems: 100,
    yieldFn: controlledYield
  })
  await firstBuiltinYieldEntered
  assert.equal(manager.activeSource, 'builtin')
  assert.equal(builtinBuilderCalls, 1)

  const inFlightEntry = manager._localizationDictInFlight.get(entries)
  assert.ok(inFlightEntry, 'builtin 在途构建态必须保留在 _localizationDictInFlight 中')
  assert.equal(inFlightEntry.cancelled, false)
  assert.equal(inFlightEntry.engine, customBuiltinEngine)

  // 2) 并发到达的异步调用必须合流到同一个 builtin 在途构建，零重复创建
  const p2 = manager.ensureLocalizationDictionaryAsync(entries, {
    revision: 'rev-fallback',
    sliceItems: 100
  })
  assert.equal(builtinBuilderCalls, 1)

  // 3) 同步接管必须命中同一 builtin 在途构建（不触发全量同步重建），且三方拿到同一词典实例
  const syncResult = manager.getLocalizationDictionary(entries, { revision: 'rev-fallback' })
  resumeBuiltinYield()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(syncResult, builtinDict)
  assert.equal(r1, builtinDict)
  assert.equal(r2, builtinDict)
  assert.equal(builtinBuilderCalls, 1)
  assert.equal(builtinSyncCalls, 0)
})

test('AnalysisRulesManager: 首步非熔断异常与首步即完成均绝不毒化或滞留 _localizationDictInFlight', async () => {
  const entries = buildLargeEntries(600)
  const expectedDict = builtinEngine.createLocalizationDictionary(entries)
  let stepAttempts = 0
  let finishAttempts = 0

  const transientErrorEngine = {
    ...builtinEngine,
    createLocalizationDictionaryBuilder: () => ({
      step: () => {
        stepAttempts += 1
        if (stepAttempts === 1) {
          throw new Error('transient non-circuit-breaker error')
        }
        return { done: true, dictionary: expectedDict }
      },
      finish: () => {
        finishAttempts += 1
        return expectedDict
      }
    })
  }

  const manager = new AnalysisRulesManager({
    builtinEngine: transientErrorEngine,
    logger: { info() {}, warn() {}, error() {} }
  })

  // 1) 首步抛出非熔断异常后，_localizationDictInFlight 必须保持干净，绝不滞留 rejected state
  await assert.rejects(
    () => manager.ensureLocalizationDictionaryAsync(entries, { revision: 'rev-err', sliceItems: 100 }),
    /transient non-circuit-breaker error/
  )
  assert.equal(stepAttempts, 1)
  assert.equal(manager._localizationDictInFlight.has(entries), false)

  // 2) 后续重试可正常重新执行并成功返回（且首步即 done 时同样不滞留在途表）
  const recovered = await manager.ensureLocalizationDictionaryAsync(entries, { revision: 'rev-err', sliceItems: 100 })
  assert.equal(recovered, expectedDict)
  assert.equal(stepAttempts, 2)
  assert.equal(finishAttempts, 0)
  assert.equal(manager._localizationDictInFlight.has(entries), false)
  assert.equal(manager.getLocalizationDictionary(entries, { revision: 'rev-err' }), expectedDict)
})

test('affixPatch/evaluator: not-found 短路避免 5x 冗余跨 VM 调用，type-mismatch 保留探测，异步评估协作让出且结果完全一致', async () => {
  const { code } = await bundleAnalysisEngine()
  const patches = JSON.parse(fs.readFileSync(path.join(repoRoot, 'electron/modules/analysisRules/catalogPatches.json'), 'utf8'))
  const cnCatalog = JSON.parse(fs.readFileSync(path.join(repoRoot, 'electron/modules/priceCheck/catalog.json'), 'utf8'))
  const mechanicCatalog = JSON.parse(fs.readFileSync(path.join(repoRoot, 'shared/mapMechanicAffixCatalog.json'), 'utf8'))
  const sandboxed = loadSandboxedAnalysisEngine({ code, catalogPatches: patches, timeoutMs: 1500 })
  const patchedCatalog = sandboxed.applyCatalogPatch(cnCatalog, patches.cn)
  sandboxed.warmTradeCatalogIndexes(patchedCatalog)

  // 1) type-mismatch 仍继续探测 implicit 等后续命名空间（绝不误杀有效词缀）
  const typeMismatchCalls = []
  const fakeImplicitOnlyRules = {
    call: (method, ...args) => {
      if (method === 'resolveCatalogStat') {
        const [, text, statType] = args
        typeMismatchCalls.push({ text, statType })
        if (statType === 'implicit') {
          return { match: { id: 'implicit.stat_test' }, candidates: [{ id: 'implicit.stat_test' }], reason: null }
        }
        return { match: null, candidates: [], reason: 'type-mismatch' }
      }
      return sandboxed[method](...args)
    }
  }
  const implicitOnlyRes = evaluatePatchInspection({
    managed: {},
    csdSamples: [{ file: 'stat_descriptions.csd', statIds: ['s1'], en: 'Implicit Only Stat', cn: '仅基底生效的词缀 +10%' }]
  }, {
    serverMode: 'cn',
    catalog: patchedCatalog,
    mapMechanicCatalog: mechanicCatalog,
    analysisRules: fakeImplicitOnlyRules
  })
  assert.equal(implicitOnlyRes.status, 'ready')
  assert.deepEqual(
    typeMismatchCalls.map((c) => c.statType),
    ['explicit', 'implicit']
  )

  // 2) 真实沙箱 + 120 条未命中样本：not-found 短路 + 缓存大幅削减跨 VM 调用，异步评估分片让出且与同步结果 100% 一致
  const csdSamples = []
  for (let i = 0; i < 120; i += 1) {
    csdSamples.push({
      file: 'stat_descriptions.csd',
      statIds: [`dummy_stat_${i}`],
      en: `Unmatched English Stat Description ${i} +{0}%`,
      cn: `未匹配的中文词缀描述 ${i} +{0}%`
    })
  }
  const raw = {
    managed: {},
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples,
    baseItemSamples: [],
    graphicsMods: [],
    csdSummary: {}
  }

  let resolveCount = 0
  const countingRules = {
    call: (method, ...args) => {
      if (method === 'resolveCatalogStat') resolveCount += 1
      return sandboxed[method](...args)
    }
  }

  const syncResult = evaluatePatchInspection(raw, {
    serverMode: 'cn',
    catalog: patchedCatalog,
    mapMechanicCatalog: mechanicCatalog,
    analysisRules: countingRules
  })
  // 修复前 120 * 3 * 5 * 2 = 3600 次；修复后每样本 2 候选 × 1 次 not-found 短路 × 2(cn+en) = 480 次
  assert.ok(resolveCount <= 600, `not-found 短路后 resolveCatalogStat 应 <= 600 次，实际 ${resolveCount}`)

  let yieldCount = 0
  let maxSliceMs = 0
  let sliceStart = performance.now()
  const asyncResult = await evaluatePatchInspectionAsync(raw, {
    serverMode: 'cn',
    catalog: patchedCatalog,
    mapMechanicCatalog: mechanicCatalog,
    analysisRules: { call: (m, ...a) => sandboxed[m](...a) },
    yieldBudgetMs: 10,
    yieldFn: () => new Promise((resolve) => {
      const dt = performance.now() - sliceStart
      if (dt > maxSliceMs) maxSliceMs = dt
      yieldCount += 1
      setImmediate(() => {
        sliceStart = performance.now()
        resolve()
      })
    })
  })
  const tailDt = performance.now() - sliceStart
  if (tailDt > maxSliceMs) maxSliceMs = tailDt

  assert.deepEqual(asyncResult, syncResult)
  assert.ok(yieldCount >= 2, `期望异步评估多次让出事件循环，实际 ${yieldCount}`)
  assert.ok(maxSliceMs < 200, `单次时间片不应长阻塞主线程，实际 ${maxSliceMs.toFixed(1)}ms`)
})
