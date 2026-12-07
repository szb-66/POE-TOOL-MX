import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { sha256Hex, setSha256Provider } from '../shared/pureSha256.js'
import { applyCatalogPatch, resolveCatalogStat } from '../electron/modules/priceCheck/catalogCore.js'
import * as builtinEngine from '../electron/modules/analysisRules/engineEntry.js'
import {
  REQUIRED_ENGINE_EXPORTS,
  loadSandboxedAnalysisEngine,
  runEngineSmokeCheck
} from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

test('pureSha256: 默认实现与自定义 provider 行为准确', () => {
  const expected = createHash('sha256').update('Path of Exile 流放之路').digest('hex')
  assert.equal(sha256Hex('Path of Exile 流放之路'), expected)

  let called = 0
  setSha256Provider((val) => {
    called += 1
    return `mock-${String(val).length}`
  })
  try {
    assert.equal(sha256Hex('abc'), 'mock-3')
    assert.equal(called, 1)
  } finally {
    setSha256Provider(null)
  }
  assert.equal(sha256Hex('Path of Exile 流放之路'), expected)
})

test('applyCatalogPatch: 非破坏性合并双服底材/词缀/别名/不可查词缀/通货/海图区域', () => {
  const baseCatalog = {
    schemaVersion: 5,
    game: 'poe1',
    locale: 'zh-CN',
    provider: 'poe-cn',
    gameVersion: '3.30.0',
    generatedAt: '2026-12-02T00:00:00.000Z',
    pseudoRuleVersion: 'test',
    pseudoRuleSource: { commit: 'test', file: 'test' },
    sources: ['test'],
    items: [
      { key: 'base-1', name: '紫晶戒指', baseType: '紫晶戒指', text: '紫晶戒指', discriminator: '', category: 'accessory', unique: false }
    ],
    stats: [
      { key: 'stat-life', label: '+数值 最大生命', matchers: ['+# 最大生命'], ids: { explicit: 'explicit.stat_3299347043' } },
      { key: 'stat-bad', label: '测试不可查', matchers: ['测试不可查词缀 #'], ids: { implicit: 'implicit.stat_1111111111' } }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: [],
    currencyLabels: { chaos: '混沌石' }
  }
  const snapshotBefore = JSON.stringify(baseCatalog)

  const patched = applyCatalogPatch(baseCatalog, {
    addItems: [
      { type: '新赛季灵戒', name: '', category: 'accessory', unique: false },
      { name: '紫晶戒指', baseType: '紫晶戒指', queryType: '紫晶戒指 ', category: 'accessory', unique: false }
    ],
    addStats: [{ matchers: ['新赛季词缀 # 点'], negatedMatchers: [], ids: { explicit: ['explicit.stat_8888888888'] } }],
    patchStats: [{ id: 'explicit.stat_3299347043', appendMatchers: ['+# 生命最大值别名'] }],
    addUnqueryableStats: [{ provider: 'poe-cn', gameVersion: '3.30.0', id: 'implicit.stat_1111111111', reason: '官方无结果' }],
    addCurrencyLabels: { divine: '神圣石' },
    addChartRegions: { 'Atlas Region New': { displayName: '新海图区', aliases: ['新海图别名'] } }
  })

  // 原目录未被破坏
  assert.equal(JSON.stringify(baseCatalog), snapshotBefore)
  // 新增底材与海图区域生效，已有条目补齐 queryType 时保留原 key 与原始尾随空格
  assert.ok(patched.items.some((i) => i.baseType === '新赛季灵戒'))
  const existingRing = patched.items.find((i) => i.baseType === '紫晶戒指')
  assert.equal(existingRing?.key, 'base-1')
  assert.equal(existingRing?.queryType, '紫晶戒指 ')
  assert.ok(patched.items.some((i) => i.discriminator === 'chart' && i.displayName === '新海图区'))
  // 新增词缀与补丁别名可解析
  assert.equal(resolveCatalogStat(patched, '新赛季词缀 15 点', 'explicit').match?.id, 'explicit.stat_8888888888')
  assert.equal(resolveCatalogStat(patched, '+88 生命最大值别名', 'explicit').match?.id, 'explicit.stat_3299347043')
  // 新增不可查词缀生效，且原目录仍可查
  assert.equal(resolveCatalogStat(patched, '测试不可查词缀 5', 'implicit').match, null)
  assert.equal(resolveCatalogStat(baseCatalog, '测试不可查词缀 5', 'implicit').match?.id, 'implicit.stat_1111111111')
  // 通货标签合并
  assert.equal(patched.currencyLabels.divine, '神圣石')
  assert.equal(baseCatalog.currencyLabels.divine, undefined)
})

test('sandbox: 隔离禁止访问 process/require/fs/fetch/setTimeout/eval 且 __ANALYSIS_HOST__ 冻结只读', () => {
  const stubs = REQUIRED_ENGINE_EXPORTS.map((name) => `${name}: () => null`).join(',\n')
  const probeCode = `
    const leaked = {
      hasProcess: typeof process !== 'undefined',
      hasRequire: typeof require !== 'undefined',
      hasFs: typeof fs !== 'undefined',
      hasFetch: typeof fetch !== 'undefined',
      hasSetTimeout: typeof setTimeout !== 'undefined',
      hasBuffer: typeof Buffer !== 'undefined',
      hostFrozen: Object.isFrozen(globalThis.__ANALYSIS_HOST__),
      evalBlocked: (() => { try { eval('1+1'); return false; } catch { return true; } })(),
      functionCtorBlocked: (() => { try { new Function('return 1')(); return false; } catch { return true; } })(),
      sha256Works: globalThis.__ANALYSIS_HOST__.sha256('poe')
    };
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      visibleText: () => JSON.stringify(leaked)
    };
  `
  const engine = loadSandboxedAnalysisEngine({ code: probeCode, timeoutMs: 500 })
  const leaked = JSON.parse(engine.visibleText())
  assert.equal(leaked.hasProcess, false)
  assert.equal(leaked.hasRequire, false)
  assert.equal(leaked.hasFs, false)
  assert.equal(leaked.hasFetch, false)
  assert.equal(leaked.hasSetTimeout, false)
  assert.equal(leaked.hasBuffer, false)
  assert.equal(leaked.hostFrozen, true)
  assert.equal(leaked.evalBlocked, true)
  assert.equal(leaked.functionCtorBlocked, true)
  assert.equal(leaked.sha256Works, createHash('sha256').update('poe').digest('hex'))
})

test('sandbox: 死循环与灾难性回溯触发 timeout 超时中断，黄金样本自检拦截坏包', () => {
  const stubs = REQUIRED_ENGINE_EXPORTS.map((name) => `${name}: () => ({})`).join(',\n')
  const loopCode = `
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      parseItemInfo: () => { while (true) {} }
    };
  `
  const engine = loadSandboxedAnalysisEngine({ code: loopCode, timeoutMs: 120 })
  assert.throws(
    () => engine.parseItemInfo('test'),
    (error) => error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
  )

  // 黄金样本拦截坏包
  const brokenCode = `
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs}
    };
  `
  const brokenEngine = loadSandboxedAnalysisEngine({ code: brokenCode, timeoutMs: 500 })
  assert.throws(() => runEngineSmokeCheck(brokenEngine), /ANALYSIS_RULES_SMOKE_FAILED|自检失败/)
})

test('sandbox: 真实 esbuild 打包产物在 vm 沙箱中与内置引擎跨 Realm 行为 100% 一致', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })
  const smoke = runEngineSmokeCheck(sandboxed)
  assert.equal(smoke.ok, true)
  assert.equal(smoke.checkedSamples, 4)

  const sampleItems = [
    [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      '风暴 之环',
      '紫晶戒指',
      '--------',
      '物品等级: 85',
      '--------',
      '+23% 混沌抗性 (implicit)',
      '--------',
      '+79 最大生命',
      '+44% 火焰抗性'
    ].join('\n'),
    [
      'Item Class: Belts',
      'Rarity: Unique',
      'Headhunter',
      'Leather Belt',
      '--------',
      'Item Level: 85',
      '--------',
      '+40 to maximum Life (implicit)',
      '--------',
      '+55 to Strength'
    ].join('\n'),
    [
      '物品类别: 异界地图',
      '稀 有 度: 稀有',
      '灾厄 海岸',
      '海滨',
      '--------',
      '地图阶级: 16',
      '物品数量: +102% (augmented)',
      '物品稀有度: +60% (augmented)',
      '怪物群大小: +32% (augmented)',
      '--------',
      '怪物反射 18% 的元素伤害'
    ].join('\n')
  ]

  for (const text of sampleItems) {
    assert.deepEqual(sandboxed.parseItemInfo(text), builtinEngine.parseItemInfo(text))
  }

  // 汉化词典跨 Realm 行为一致性（含 sha256 校验）
  const enBase = 'Amethyst Ring'
  const enStat = '+# to maximum Life'
  const dictEntries = [
    {
      table: 'baseitemtypes',
      id: 'Metadata/Items/Rings/Ring12',
      field: 'Name',
      kind: 'dat',
      en: enBase,
      cn: '紫晶戒指',
      sourceHash: createHash('sha256').update(enBase).digest('hex')
    },
    {
      table: 'metadata/statdescriptions/stat_descriptions.txt',
      id: 'base_maximum_life',
      field: 'variant:0',
      kind: 'stat',
      en: enStat,
      cn: '+# 最大生命',
      sourceHash: createHash('sha256').update(enStat).digest('hex'),
      stats: {
        ids: ['base_maximum_life'],
        variants: [{ condition: '#', handlers: '', placeholders: ['#'] }]
      }
    }
  ]

  const builtinDict = builtinEngine.createLocalizationDictionary(dictEntries)
  const sandboxDict = sandboxed.createLocalizationDictionary(dictEntries)
  assert.equal(sandboxDict.toEnglish('紫晶戒指'), builtinDict.toEnglish('紫晶戒指'))
  assert.equal(sandboxDict.toEnglish('+85 最大生命'), builtinDict.toEnglish('+85 最大生命'))
  assert.deepEqual(
    sandboxed.stripItemNameBasePrefixes('精良的 紫晶戒指'),
    builtinEngine.stripItemNameBasePrefixes('精良的 紫晶戒指')
  )
})

test('sandbox: 重型全量构建方法享有独立批处理超时，返回词典成员方法仍保持常规超时保护', () => {
  const stubs = REQUIRED_ENGINE_EXPORTS.map((name) => `${name}: () => ({})`).join(',\n')
  const code = `
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      createLocalizationDictionary: () => {
        const end = Date.now() + 90;
        while (Date.now() < end) {}
        return {
          resolve: () => { while (true) {} }
        };
      }
    };
  `
  const engine = loadSandboxedAnalysisEngine({ code, timeoutMs: 40, heavyTimeoutMs: 500 })
  const dict = engine.createLocalizationDictionary([])
  assert.equal(typeof dict.resolve, 'function')
  assert.throws(
    () => dict.resolve('test'),
    (error) => error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
  )
})
