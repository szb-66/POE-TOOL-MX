import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { ENGINE_API_VERSION, normalizeCatalogPatches } from '../../../shared/analysisRulesProtocol.js'
import { toSimplifiedChinese } from '../localization/opencc.js'
import {
  expandAffixPatternsForMatching,
  expandEldritchPatternsForMatching
} from '../crafting/crossServerMap.js'

export const REQUIRED_ENGINE_EXPORTS = Object.freeze([
  'parseItemInfo',
  'isMercenaryWarrantText',
  'matchAffixes',
  'matchSockets',
  'matchMapRequirements',
  'matchEldritchImplicits',
  'evaluateAlterationPlan',
  'buildCraftingAffixPayload',
  'applyCraftingDisplay',
  'createPriceCheckModel',
  'buildOfficialTradeQuery',
  'sanitizePriceCheckModel',
  'sanitizePriceCheckOptions',
  'mergeStatIntoList',
  'refreshPseudoStats',
  'resolveCatalogStat',
  'warmTradeCatalogIndexes',
  'applyCatalogPatch',
  'syncModelHabitMetadata',
  'applyGameTextPresentation',
  'applyOriginalModifierText',
  'createMercenaryWarrantResolver',
  'createLocalizationDictionary',
  'localizationStructureAliases',
  'visibleText',
  'visceraNameTemplates',
  'itemNamePrefixTemplates',
  'stripItemNameBasePrefixes'
])

export const OPTIONAL_ENGINE_EXPORTS = Object.freeze([
  'stripItemNameDecorations',
  'expandMapAffixTermForMatching',
  'evaluateCurrencyIdentity',
  'evaluateEssenceIdentity',
  'getPythonRulesSnapshot',
  'getPobExportPatchSnapshot',
  'getPobAdvisorPatchSnapshot',
  'createLocalizationDictionaryBuilder'
])

// 全量词库/目录构建方法接收数万条条目，给予独立的批处理超时上限；
// 单物品解析及词典返回对象上的逐次方法仍使用常规 DEFAULT_CALL_TIMEOUT_MS 保护。
export const HEAVY_ENGINE_EXPORTS = Object.freeze(new Set([
  'createLocalizationDictionary',
  'warmTradeCatalogIndexes',
  'applyCatalogPatch',
  'visceraNameTemplates',
  'itemNamePrefixTemplates',
  'localizationStructureAliases'
]))

const SANDBOX_INIT_TIMEOUT_MS = 2000
const DEFAULT_CALL_TIMEOUT_MS = 1500
const DEFAULT_HEAVY_CALL_TIMEOUT_MS = 15000
const INVOKE_SCRIPT = new vm.Script('__ANALYSIS_INVOKE_FRAME__.fn(...__ANALYSIS_INVOKE_FRAME__.args)', {
  filename: 'analysis-rules-invoke.js'
})

function sandboxError(code, message) {
  return Object.assign(new Error(message), { code })
}

function createHostBridge() {
  const sha256 = (input) => {
    if (typeof input === 'string') {
      return createHash('sha256').update(input).digest('hex')
    }
    if (input instanceof Uint8Array || ArrayBuffer.isView(input)) {
      return createHash('sha256').update(Buffer.from(input.buffer, input.byteOffset, input.byteLength)).digest('hex')
    }
    return createHash('sha256').update(String(input ?? '')).digest('hex')
  }

  const safeToSimplifiedChinese = (value, options) => {
    const from = typeof options?.from === 'string' ? options.from : 'tw'
    const to = typeof options?.to === 'string' ? options.to : 'cn'
    return String(toSimplifiedChinese(String(value ?? ''), { from, to }))
  }

  const safeExpandAffix = (condition) => {
    if (!condition || typeof condition !== 'object') return []
    return expandAffixPatternsForMatching({
      effectPattern: typeof condition.effectPattern === 'string' ? condition.effectPattern : '',
      canonicalPattern: typeof condition.canonicalPattern === 'string' ? condition.canonicalPattern : ''
    }).map(String)
  }

  const safeExpandEldritch = (target) => {
    if (!target || typeof target !== 'object') return []
    return expandEldritchPatternsForMatching({
      canonicalKey: typeof target.canonicalKey === 'string' ? target.canonicalKey : '',
      familyId: typeof target.familyId === 'string' ? target.familyId : '',
      source: typeof target.source === 'string' ? target.source : '',
      effectPattern: typeof target.effectPattern === 'string' ? target.effectPattern : '',
      canonicalPattern: typeof target.canonicalPattern === 'string' ? target.canonicalPattern : ''
    }).map(String)
  }

  return Object.freeze({
    sha256,
    toSimplifiedChinese: safeToSimplifiedChinese,
    expandAffixPatternsForMatching: safeExpandAffix,
    expandEldritchPatternsForMatching: safeExpandEldritch
  })
}

function isHostRealmPlainObject(value) {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function unwrapSandboxArgument(value, hostToSandbox, depth = 0) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value
  const raw = hostToSandbox.get(value)
  if (raw !== undefined) return raw
  if (depth >= 2) return value

  if (Array.isArray(value)) {
    if (value.length > 16) return value
    let changed = false
    const mapped = new Array(value.length)
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i]
      const next = unwrapSandboxArgument(item, hostToSandbox, depth + 1)
      if (next !== item) changed = true
      mapped[i] = next
    }
    return changed ? mapped : value
  }

  if (typeof value === 'object' && isHostRealmPlainObject(value)) {
    const keys = Object.keys(value)
    if (keys.length > 32) return value
    let changed = false
    let copy = null
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]
      const member = value[key]
      const next = unwrapSandboxArgument(member, hostToSandbox, depth + 1)
      if (next !== member) {
        if (!changed) {
          changed = true
          copy = { ...value }
        }
        copy[key] = next
      }
    }
    return changed ? copy : value
  }

  return value
}

function normalizeCrossRealmValue(value, context, timeoutMs, seen, hostToSandbox, memberTimeouts = null) {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)

  if (Array.isArray(value)) {
    // 宿主数组直接递归检查内部是否存在跨 Realm 元素（零多余拷贝）
    if (value instanceof Array) {
      seen.set(value, value)
      let changed = false
      const mapped = new Array(value.length)
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i]
        const next = (item && typeof item === 'object')
          ? normalizeCrossRealmValue(item, context, timeoutMs, seen, hostToSandbox)
          : item
        if (next !== item) changed = true
        mapped[i] = next
      }
      return changed ? mapped : value
    }
    const out = new Array(value.length)
    seen.set(value, out)
    for (let i = 0; i < value.length; i += 1) {
      out[i] = normalizeCrossRealmValue(value[i], context, timeoutMs, seen, hostToSandbox)
    }
    return out
  }

  const tag = Object.prototype.toString.call(value)
  if (tag === '[object Date]') return value instanceof Date ? value : new Date(value.getTime())
  if (tag === '[object RegExp]') return value instanceof RegExp ? value : new RegExp(value.source, value.flags)
  if (tag === '[object Map]') {
    if (value instanceof Map) return value
    const out = new Map()
    seen.set(value, out)
    for (const [k, v] of value.entries()) {
      out.set(
        normalizeCrossRealmValue(k, context, timeoutMs, seen, hostToSandbox),
        normalizeCrossRealmValue(v, context, timeoutMs, seen, hostToSandbox)
      )
    }
    return out
  }
  if (tag === '[object Set]') {
    if (value instanceof Set) return value
    const out = new Set()
    seen.set(value, out)
    for (const item of value.values()) {
      out.add(normalizeCrossRealmValue(item, context, timeoutMs, seen, hostToSandbox))
    }
    return out
  }

  const keys = Object.keys(value)
  const hasFn = keys.some((key) => typeof value[key] === 'function')
  if (!hasFn && isHostRealmPlainObject(value)) {
    // 宿主普通对象同样需要递归检查其属性是否被沙箱原地写入了跨 Realm 对象/数组（零多余拷贝）
    seen.set(value, value)
    let changed = false
    const copy = {}
    for (const key of keys) {
      const member = value[key]
      const next = (member && typeof member === 'object')
        ? normalizeCrossRealmValue(member, context, timeoutMs, seen, hostToSandbox)
        : member
      if (next !== member) changed = true
      copy[key] = next
    }
    return changed ? copy : value
  }

  const out = {}
  seen.set(value, out)
  for (const key of keys) {
    const member = value[key]
    const keyTimeout = memberTimeouts && typeof memberTimeouts[key] === 'number'
      ? memberTimeouts[key]
      : timeoutMs
    out[key] = typeof member === 'function'
      ? wrapSandboxedFunction(member, context, keyTimeout, timeoutMs, hostToSandbox)
      : normalizeCrossRealmValue(member, context, timeoutMs, seen, hostToSandbox)
  }
  if (hasFn && hostToSandbox) {
    hostToSandbox.set(out, value)
  }
  return out
}

function wrapSandboxedFunction(fn, context, timeoutMs, memberTimeoutMs = timeoutMs, hostToSandbox = null, memberTimeouts = null) {
  if (typeof fn !== 'function') return fn
  const invoke = (...args) => {
    const prevFrame = context.__ANALYSIS_INVOKE_FRAME__
    const unwrappedArgs = hostToSandbox && args.length > 0
      ? args.map((arg) => unwrapSandboxArgument(arg, hostToSandbox, 0))
      : args
    context.__ANALYSIS_INVOKE_FRAME__ = { fn, args: unwrappedArgs }
    try {
      const result = INVOKE_SCRIPT.runInContext(context, { timeout: timeoutMs })
      return normalizeCrossRealmValue(result, context, memberTimeoutMs, new WeakMap(), hostToSandbox, memberTimeouts)
    } finally {
      context.__ANALYSIS_INVOKE_FRAME__ = prevFrame
    }
  }
  if (hostToSandbox) {
    hostToSandbox.set(invoke, fn)
  }
  return invoke
}

export function loadSandboxedAnalysisEngine({
  code,
  catalogPatches = null,
  timeoutMs = DEFAULT_CALL_TIMEOUT_MS,
  heavyTimeoutMs = null
} = {}) {
  if (typeof code !== 'string' || !code.trim()) {
    throw sandboxError('ANALYSIS_RULES_SANDBOX_EMPTY_CODE', '分析引擎代码不能为空')
  }
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : DEFAULT_CALL_TIMEOUT_MS
  const effectiveHeavyTimeout = Number.isFinite(heavyTimeoutMs) && heavyTimeoutMs > 0
    ? Math.trunc(heavyTimeoutMs)
    : Math.max(effectiveTimeout, DEFAULT_HEAVY_CALL_TIMEOUT_MS)

  const globals = Object.create(null)
  globals.globalThis = globals
  globals.__ANALYSIS_INVOKE_FRAME__ = null

  const context = vm.createContext(globals, {
    name: 'poe-analysis-rules-sandbox',
    codeGeneration: {
      strings: false,
      wasm: false
    }
  })

  Object.defineProperty(context, '__ANALYSIS_HOST__', {
    value: createHostBridge(),
    writable: false,
    enumerable: false,
    configurable: false
  })

  // Ensure standard global APIs unavailable in minimal context are not accidentally leaked.
  // Intentionally keep minimal ECMAScript globals (no structuredClone / Web / Node host globals)
  // so rule bundles stay compatible with existing clients and avoid host-realm prototype leaks.
  for (const forbidden of ['process', 'require', 'module', 'exports', 'fs', 'fetch', 'setTimeout', 'setInterval', 'setImmediate', 'Buffer', 'structuredClone']) {
    if (forbidden in context) {
      delete context[forbidden]
    }
  }

  const initTimeout = Math.max(SANDBOX_INIT_TIMEOUT_MS, effectiveTimeout)
  const script = new vm.Script(code, { filename: 'analysis-rules-bundle.js' })
  const evaluated = script.runInContext(context, { timeout: initTimeout })

  const rawExports = (context.__ANALYSIS_ENGINE__ && typeof context.__ANALYSIS_ENGINE__ === 'object')
    ? context.__ANALYSIS_ENGINE__
    : (evaluated && typeof evaluated === 'object' ? evaluated : null)

  if (!rawExports) {
    throw sandboxError('ANALYSIS_RULES_SANDBOX_NO_EXPORTS', '规则包未导出有效分析引擎对象')
  }

  const apiVersion = rawExports.ENGINE_API_VERSION
  if (apiVersion !== ENGINE_API_VERSION) {
    throw sandboxError(
      'ANALYSIS_RULES_SANDBOX_API_MISMATCH',
      `规则包引擎契约版本不匹配：期望 ${ENGINE_API_VERSION}，实际 ${apiVersion}`
    )
  }

  const missingExports = REQUIRED_ENGINE_EXPORTS.filter((name) => typeof rawExports[name] !== 'function')
  if (missingExports.length) {
    throw sandboxError(
      'ANALYSIS_RULES_SANDBOX_MISSING_EXPORTS',
      `规则包缺少必需导出函数：${missingExports.join(', ')}`
    )
  }

  const patches = catalogPatches != null
    ? normalizeCatalogPatches(structuredClone(catalogPatches))
    : (rawExports.DEFAULT_CATALOG_PATCHES
        ? normalizeCatalogPatches(JSON.parse(JSON.stringify(rawExports.DEFAULT_CATALOG_PATCHES)))
        : {
            cn: { addItems: [], addStats: [], patchStats: [], addUnqueryableStats: [], addCurrencyLabels: {}, addChartRegions: {} },
            international: { addItems: [], addStats: [], patchStats: [], addUnqueryableStats: [], addCurrencyLabels: {}, addChartRegions: {} }
          })

  const engine = {
    ENGINE_API_VERSION: apiVersion,
    DEFAULT_CATALOG_PATCHES: Object.freeze(structuredClone(patches))
  }
  const hostToSandbox = new WeakMap()

  for (const name of REQUIRED_ENGINE_EXPORTS) {
    const callTimeout = HEAVY_ENGINE_EXPORTS.has(name) ? effectiveHeavyTimeout : effectiveTimeout
    engine[name] = wrapSandboxedFunction(rawExports[name], context, callTimeout, effectiveTimeout, hostToSandbox)
  }

  for (const name of OPTIONAL_ENGINE_EXPORTS) {
    if (typeof rawExports[name] === 'function') {
      const callTimeout = HEAVY_ENGINE_EXPORTS.has(name) ? effectiveHeavyTimeout : effectiveTimeout
      const memberTimeouts = name === 'createLocalizationDictionaryBuilder'
        ? { finish: effectiveHeavyTimeout }
        : null
      engine[name] = wrapSandboxedFunction(rawExports[name], context, callTimeout, effectiveTimeout, hostToSandbox, memberTimeouts)
    }
  }

  return Object.freeze(engine)
}

function createSmokeCnCatalog() {
  return {
    schemaVersion: 5,
    game: 'poe1',
    locale: 'zh-CN',
    provider: 'poe-cn',
    gameVersion: '3.30.0',
    generatedAt: '2026-12-02T00:00:00.000Z',
    pseudoRuleVersion: 'smoke',
    pseudoRuleSource: { commit: 'smoke', file: 'smoke' },
    sources: ['smoke'],
    items: [
      { key: 'cn-ring', name: '紫晶戒指', baseType: '紫晶戒指', text: '紫晶戒指', discriminator: '', category: 'accessory', unique: false },
      { key: 'cn-map', name: '海滨', baseType: '海滨', text: '海滨', discriminator: 'map', category: 'map', unique: false }
    ],
    stats: [
      { key: 'cn-life', label: '+数值 最大生命', matchers: ['+# 最大生命'], ids: { explicit: 'explicit.stat_3299347043' }, refs: ['+# to maximum Life'] },
      { key: 'cn-chaos-res', label: '+数值% 混沌抗性', matchers: ['+#% 混沌抗性'], ids: { implicit: 'implicit.stat_2923486259', explicit: 'explicit.stat_2923486259' }, refs: ['+#% to Chaos Resistance'] },
      { key: 'cn-fire-res', label: '+数值% 火焰抗性', matchers: ['+#% 火焰抗性'], ids: { explicit: 'explicit.stat_3372524247' }, refs: ['+#% to Fire Resistance'] },
      { key: 'cn-map-reflect', label: '怪物反射 数值% 的元素伤害', matchers: ['怪物反射 #% 的元素伤害'], ids: { explicit: 'explicit.stat_2764017512' } }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: [],
    currencyLabels: { chaos: '混沌石', divine: '神圣石' }
  }
}

function createSmokeEnCatalog() {
  return {
    schemaVersion: 5,
    game: 'poe1',
    locale: 'en',
    provider: 'poe-international',
    gameVersion: '3.30.0',
    generatedAt: '2026-12-02T00:00:00.000Z',
    pseudoRuleVersion: 'smoke',
    pseudoRuleSource: { commit: 'smoke', file: 'smoke' },
    sources: ['smoke'],
    items: [
      { key: 'en-belt', name: 'Headhunter', baseType: 'Leather Belt', text: 'Headhunter Leather Belt', discriminator: '', category: 'accessory', unique: true },
      { key: 'en-ring', name: 'Amethyst Ring', baseType: 'Amethyst Ring', text: 'Amethyst Ring', discriminator: '', category: 'accessory', unique: false }
    ],
    stats: [
      { key: 'en-life', label: '+# to maximum Life', matchers: ['+# to maximum Life'], ids: { implicit: 'implicit.stat_3299347043', explicit: 'explicit.stat_3299347043' }, refs: ['+# to maximum Life'] },
      { key: 'en-str', label: '+# to Strength', matchers: ['+# to Strength'], ids: { explicit: 'explicit.stat_4080418644' }, refs: ['+# to Strength'] }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: [],
    currencyLabels: { chaos: 'Chaos Orb', divine: 'Divine Orb' }
  }
}

const SMOKE_SAMPLES = Object.freeze({
  cnRareRing: [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '魔灵 缠绕',
    '紫晶戒指',
    '--------',
    '需求:',
    '等级: 64',
    '--------',
    '物品等级: 84',
    '--------',
    '+23% 混沌抗性 (implicit)',
    '--------',
    '+78 最大生命',
    '+42% 火焰抗性'
  ].join('\n'),
  cnMap: [
    '物品类别: 异界地图',
    '稀 有 度: 稀有',
    '灾厄 海岸',
    '海滨',
    '--------',
    '地图阶级: 16',
    '物品数量: +95% (augmented)',
    '物品稀有度: +52% (augmented)',
    '怪物群大小: +28% (augmented)',
    '--------',
    '物品等级: 83',
    '--------',
    '怪物反射 18% 的元素伤害'
  ].join('\n'),
  enUniqueBelt: [
    'Item Class: Belts',
    'Rarity: Unique',
    'Headhunter',
    'Leather Belt',
    '--------',
    'Requirements:',
    'Level: 40',
    '--------',
    'Item Level: 85',
    '--------',
    '+36 to maximum Life (implicit)',
    '--------',
    '+52 to Strength',
    '+55 to maximum Life'
  ].join('\n'),
  cnMagicRing: [
    '物品类别: 戒指',
    '稀 有 度: 魔法',
    '生机之 紫晶戒指',
    '--------',
    '物品等级: 82',
    '--------',
    '+21% 混沌抗性 (implicit)',
    '--------',
    '+66 最大生命'
  ].join('\n')
})

function assertSmoke(condition, message) {
  if (!condition) throw sandboxError('ANALYSIS_RULES_SMOKE_FAILED', `规则引擎黄金样本自检失败：${message}`)
}

export function runEngineSmokeCheck(engine) {
  assertSmoke(engine && typeof engine === 'object', '引擎对象无效')
  for (const name of REQUIRED_ENGINE_EXPORTS) {
    assertSmoke(typeof engine[name] === 'function', `缺少导出函数 ${name}`)
  }

  const cnCatalog = createSmokeCnCatalog()
  const enCatalog = createSmokeEnCatalog()

  // 1. 国服稀有装备
  const cnRare = engine.parseItemInfo(SMOKE_SAMPLES.cnRareRing)
  assertSmoke(cnRare && cnRare.rarity === '稀有' && cnRare.baseName === '紫晶戒指', '国服稀有戒指解析失败')
  const rareAffixMatch = engine.matchAffixes(cnRare, [
    { id: 'smoke-rare', requiredAffixes: [{ keyword: '最大生命' }] }
  ])
  assertSmoke(Boolean(rareAffixMatch?.isMatch), '国服稀有戒指词缀匹配失败')
  const rareModel = engine.createPriceCheckModel(cnRare, cnCatalog)
  assertSmoke(
    rareModel && Array.isArray(rareModel.stats) && rareModel.stats.some((s) => s.id === 'explicit.stat_3299347043'),
    '国服稀有戒指查价建模失败'
  )
  const trustedVariantModel = {
    ...rareModel,
    stats: rareModel.stats.map((stat, idx) => (idx === 0
      ? {
          ...stat,
          queryVariants: [
            { id: stat.id, type: stat.type },
            { id: 'implicit.stat_2923486259', type: 'implicit' }
          ]
        }
      : stat)),
    mercenarySkillGroups: [
      {
        key: 'smoke-merc-group',
        enabled: true,
        skill: { key: 'smoke-merc-skill', id: 'mercenary.skill_1', type: 'mercenary', text: '测试技能', name: '测试技能' },
        supports: [
          { key: 'smoke-merc-support', id: 'mercenary.support_1', type: 'mercenary', text: '测试辅助', name: '测试辅助', tier: 1, enabled: true }
        ]
      }
    ]
  }
  const sanitizedRareModel = engine.sanitizePriceCheckModel(
    trustedVariantModel,
    cnCatalog,
    trustedVariantModel.facts,
    trustedVariantModel.item?.category,
    trustedVariantModel
  )
  assertSmoke(
    sanitizedRareModel &&
      Array.isArray(sanitizedRareModel.stats) &&
      sanitizedRareModel.stats.some((s) => s.queryVariants?.length > 1) &&
      sanitizedRareModel.mercenarySkillGroups?.length === 1,
    '国服稀有戒指查价模型清洗（含多变体词缀/佣兵技能组）失败'
  )
  const rareTradeQuery = engine.buildOfficialTradeQuery(sanitizedRareModel)
  assertSmoke(rareTradeQuery && typeof rareTradeQuery === 'object' && rareTradeQuery.query, '国服稀有戒指查价查询构建失败')

  // 2. 国服地图
  const cnMap = engine.parseItemInfo(SMOKE_SAMPLES.cnMap)
  assertSmoke(cnMap && cnMap.rarity === '稀有' && cnMap.category === '异界地图', '国服地图解析失败')
  const mapModel = engine.createPriceCheckModel(cnMap, cnCatalog)
  assertSmoke(mapModel && mapModel.item && typeof mapModel.item === 'object', '国服地图查价建模失败')

  // 3. 国际服英文物品
  const enUnique = engine.parseItemInfo(SMOKE_SAMPLES.enUniqueBelt)
  assertSmoke(enUnique && enUnique.rarity === '传奇' && enUnique.name === 'Headhunter' && enUnique.baseName === 'Leather Belt', '国际服英文传奇解析失败')
  const enModel = engine.createPriceCheckModel(enUnique, enCatalog)
  assertSmoke(
    enModel && Array.isArray(enModel.stats) && enModel.stats.some((s) => s.id === 'explicit.stat_4080418644'),
    '国际服英文物品查价建模失败'
  )

  // 4. 魔法物品
  const cnMagic = engine.parseItemInfo(SMOKE_SAMPLES.cnMagicRing)
  assertSmoke(cnMagic && cnMagic.rarity === '魔法', '魔法物品解析失败')
  const magicAffixMatch = engine.matchAffixes(cnMagic, [
    { id: 'smoke-magic', requiredAffixes: [{ keyword: '最大生命' }] }
  ])
  assertSmoke(Boolean(magicAffixMatch?.isMatch), '魔法物品词缀匹配失败')
  const magicModel = engine.createPriceCheckModel(cnMagic, cnCatalog)
  assertSmoke(
    magicModel && Array.isArray(magicModel.stats) && magicModel.stats.some((s) => s.id === 'explicit.stat_3299347043'),
    '魔法物品查价建模失败'
  )

  // 5. 可选通货/装饰符与 Python 规则快照自检（仅当规则包导出新接口时执行，兼容旧包）
  if (typeof engine.evaluateCurrencyIdentity === 'function') {
    const alchOk = engine.evaluateCurrencyIdentity(
      '物品类别: 可堆叠通货\n稀 有 度: 通货\n✿点金石\n--------\n堆叠数量: 10 / 20',
      { currency: 'alchemy', expectedNames: ['点金石', 'Orb of Alchemy'] }
    )
    assertSmoke(
      Boolean(alchOk?.matched) && alchOk?.normalizedName === '点金石' && alchOk?.stackSize === 10,
      '通货身份校验黄金样本（✿点金石）失败'
    )
    const shardReject = engine.evaluateCurrencyIdentity(
      '物品类别: 可堆叠通货\n稀 有 度: 通货\n✿点金石碎片\n--------\n堆叠数量: 10 / 20',
      { currency: 'alchemy', expectedNames: ['点金石', 'Orb of Alchemy'] }
    )
    assertSmoke(shardReject && shardReject.matched === false, '通货身份防误匹配自检（✿点金石碎片）失败')
  }

  if (typeof engine.getPythonRulesSnapshot === 'function') {
    const pyRules = engine.getPythonRulesSnapshot()
    assertSmoke(
      Boolean(pyRules && typeof pyRules === 'object' && pyRules.schemaVersion === 1 && pyRules.decoration && typeof pyRules.decoration === 'object'),
      'Python 声明式规则快照结构无效'
    )
  }

  if (typeof engine.getPobExportPatchSnapshot === 'function') {
    const pobPatch = engine.getPobExportPatchSnapshot()
    assertSmoke(
      Boolean(
        pobPatch &&
        typeof pobPatch === 'object' &&
        pobPatch.schemaVersion === 1 &&
        pobPatch.addOrReplaceData &&
        typeof pobPatch.addOrReplaceData === 'object' &&
        Array.isArray(pobPatch.stats) &&
        Array.isArray(pobPatch.textReplacements)
      ),
      'PoB 导出增量补丁快照结构无效'
    )
  }

  if (typeof engine.getPobAdvisorPatchSnapshot === 'function') {
    const advisorPatch = engine.getPobAdvisorPatchSnapshot()
    assertSmoke(
      Boolean(
        advisorPatch &&
        typeof advisorPatch === 'object' &&
        advisorPatch.schemaVersion === 1 &&
        advisorPatch.coreMechanicUniques &&
        typeof advisorPatch.coreMechanicUniques === 'object' &&
        Array.isArray(advisorPatch.coreMechanicUniques.remove) &&
        advisorPatch.protectedUtilitySupports &&
        Array.isArray(advisorPatch.protectedUtilitySupports.add) &&
        advisorPatch.blacklistedCandidateSupports &&
        Array.isArray(advisorPatch.blacklistedCandidateSupports.add) &&
        advisorPatch.disruptiveAddKeystones &&
        typeof advisorPatch.disruptiveAddKeystones === 'object' &&
        advisorPatch.localizationOverrides &&
        typeof advisorPatch.localizationOverrides === 'object' &&
        advisorPatch.diagnosticThresholds &&
        typeof advisorPatch.diagnosticThresholds === 'object'
      ),
      'PoB 顾问规则字典补丁快照结构无效'
    )
  }

  return { ok: true, checkedSamples: 4 }
}
