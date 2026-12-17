import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { CraftingDataRepository } from '../electron/modules/crafting/dataRepository.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { getServer } from '../shared/serverMode.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function makeStatEntry(id, en, cn, tw = cn, table = 'stat_descriptions') {
  return { kind: 'stat', table, id, field: 'text', en, cn, tw }
}

function makeDatEntry(id, en, cn, tw = cn, table = 'Mods') {
  return { kind: 'dat', table, id, field: 'Name', en, cn, tw }
}

function createSampleEntries() {
  return [
    makeStatEntry('life', '+# to maximum Life', '+# 最大生命', '+# 最大生命'),
    makeStatEntry('mana', '+# to maximum Mana', '+# 最大魔力', '+# 最大魔力'),
    makeStatEntry('fire_res', '+#% to Fire Resistance', '+#% 火焰抗性', '+#% 火焰抗性'),
    makeStatEntry('cold_res', '+#% to Cold Resistance', '+#% 冰霜抗性', '+#% 冰霜抗性'),
    makeStatEntry('move_speed', '#% increased Movement Speed', '移动速度提高 #%', '移動速度提高 #%'),
    makeStatEntry('dmg_phys', '#% increased Physical Damage', '物理伤害提高 #%', '物理傷害提高 #%'),
    makeDatEntry('mod_prime', 'Prime', '卓越的', '卓越的'),
    makeDatEntry('mod_vigorous', 'Vigorous', '充沛的', '充沛的'),
    makeDatEntry('mod_furnace', 'of the Furnace', '熔炉之', '熔爐之'),
    makeDatEntry('base_ring', 'Coral Ring', '珊瑚戒指', '珊瑚戒指', 'BaseItemTypes'),
    makeStatEntry('eldritch_life', '#% increased maximum Life', '最大生命提高 #%', '最大生命提高 #%')
  ]
}

function createSyntheticDataset(repeatCount = 20) {
  const modifiers = []
  const profiles = ['Ring', 'Amulet', 'Belt', 'Helmet', 'Gloves', 'Boots', 'BodyArmour', 'Shield']
  for (let i = 0; i < repeatCount; i += 1) {
    const profile = profiles[i % profiles.length]
    modifiers.push(
      {
        id: `mod_life_${i}`,
        name: '+# to maximum Life',
        effectKey: '+# to maximum Life',
        affixType: 'prefix',
        source: 'natural',
        influences: [],
        modifierProfileId: profile,
        itemClasses: [profile],
        displayTags: [{ id: 'life', label: 'Life' }],
        tiers: [
          { tier: 1, name: 'T1 Prime', requiredLevel: 82, weight: 1000, text: '+(70—79) to maximum Life' },
          { tier: 2, name: 'T2 Vigorous', requiredLevel: 64, weight: 1000, text: '+(60—69) to maximum Life' }
        ],
        craftedOptions: []
      },
      {
        id: `mod_fire_${i}`,
        name: '+#% to Fire Resistance',
        effectKey: '+#% to Fire Resistance',
        affixType: 'suffix',
        source: 'natural',
        influences: [],
        modifierProfileId: profile,
        itemClasses: [profile],
        displayTags: [{ id: 'fire', label: 'Fire' }],
        tiers: [
          { tier: 1, name: 'T1 of the Furnace', requiredLevel: 84, weight: 1000, text: '+(46—48)% to Fire Resistance' }
        ],
        craftedOptions: []
      }
    )
  }
  return {
    manifest: {
      schemaVersion: 1,
      server: 'international',
      locale: 'en',
      patch: '3.30.0',
      league: 'Standard',
      checksum: 'test',
      sources: []
    },
    bases: profiles.map((itemClass) => ({
      id: `base_${itemClass}`,
      name: `${itemClass} Base`,
      displayName: `${itemClass} Base`,
      itemClass,
      modifierProfileId: itemClass,
      categoryPath: [itemClass],
      requiredLevel: 1,
      tags: []
    })),
    modifierFamilies: [],
    modifiers,
    crafts: [],
    eldritchImplicitFamilies: [
      {
        id: 'eldritch_life_exarch',
        source: 'exarch',
        name: 'maximum Life',
        effectKey: '#% increased maximum Life',
        itemClasses: ['BodyArmour', 'Helmet'],
        tiers: [
          { tier: 1, text: '(4—5)% increased maximum Life', weights: { BodyArmour: 100, Helmet: 100 } },
          { tier: 2, text: '(6—7)% increased maximum Life', weights: { BodyArmour: 100, Helmet: 100 } }
        ]
      }
    ],
    corruptedImplicitFamilies: [],
    images: {}
  }
}

test('text.js: localizeBatch 与 aliasesForBatch 与单条调用 100% 等价（含 vm 沙箱无 this 绑定场景）', () => {
  const entries = createSampleEntries()
  const dict = createLocalizationDictionary(entries)
  const samples = [
    '+# to maximum Life',
    '+75 to maximum Life',
    '#% increased Movement Speed',
    'Prime',
    'Coral Ring',
    'Unknown Stat Text',
    ''
  ]

  assert.deepEqual(
    dict.localizeBatch(samples, { locale: 'cn' }),
    samples.map((s) => dict.localize(s, { locale: 'cn' }))
  )
  assert.deepEqual(
    dict.localizeBatch(samples, { locale: 'tw' }),
    samples.map((s) => dict.localize(s, { locale: 'tw' }))
  )
  assert.deepEqual(
    dict.localizeBatch(samples),
    samples.map((s) => dict.localize(s))
  )
  assert.deepEqual(
    dict.localizeBatch(samples, { locale: 'cn', tables: ['BaseItemTypes'] }),
    samples.map((s) => dict.localize(s, { locale: 'cn', tables: ['BaseItemTypes'] }))
  )
  assert.deepEqual(
    dict.aliasesForBatch(samples),
    samples.map((s) => dict.aliasesFor(s))
  )
  assert.deepEqual(dict.localizeBatch(null), [])
  assert.deepEqual(dict.aliasesForBatch(undefined), [])

  // Detached invocation (simulating sandbox wrapSandboxedFunction where `this` is undefined)
  const detachedLocalizeBatch = dict.localizeBatch
  const detachedAliasesBatch = dict.aliasesForBatch
  assert.deepEqual(
    detachedLocalizeBatch(samples, { locale: 'cn' }),
    samples.map((s) => dict.localize(s, { locale: 'cn' }))
  )
  assert.deepEqual(
    detachedAliasesBatch(samples),
    samples.map((s) => dict.aliasesFor(s))
  )
})

test('sandbox.js: 新版规则包在 node:vm 沙箱中正常暴露 localizeBatch 与 aliasesForBatch', async () => {
  const { code } = await bundleAnalysisEngine()
  const engine = loadSandboxedAnalysisEngine({
    code,
    timeoutMs: 1500
  })
  const entries = createSampleEntries()
  const sandboxDict = engine.createLocalizationDictionary(entries)
  const builtinDict = createLocalizationDictionary(entries)

  assert.equal(typeof sandboxDict.localizeBatch, 'function')
  assert.equal(typeof sandboxDict.aliasesForBatch, 'function')

  const samples = ['+# to maximum Life', '#% increased Movement Speed', 'Prime', 'Coral Ring']
  assert.deepEqual(
    sandboxDict.localizeBatch(samples, { locale: 'cn' }),
    builtinDict.localizeBatch(samples, { locale: 'cn' })
  )
  assert.deepEqual(
    sandboxDict.aliasesForBatch(samples),
    builtinDict.aliasesForBatch(samples)
  )
})

test('dataRepository: 批量词典与无批量接口的旧沙箱词典结果一致，且跨词典调用按唯一词条收敛', async () => {
  const entries = createSampleEntries()
  const realDict = createLocalizationDictionary(entries)
  const dataset = createSyntheticDataset(24)

  const batchCounts = { localize: 0, localizeBatch: 0, aliasesFor: 0, aliasesForBatch: 0 }
  const batchDict = {
    localize(value, opts) {
      batchCounts.localize += 1
      return realDict.localize(value, opts)
    },
    localizeBatch(values, opts) {
      batchCounts.localizeBatch += 1
      return realDict.localizeBatch(values, opts)
    },
    aliasesFor(value, opts) {
      batchCounts.aliasesFor += 1
      return realDict.aliasesFor(value, opts)
    },
    aliasesForBatch(values, opts) {
      batchCounts.aliasesForBatch += 1
      return realDict.aliasesForBatch(values, opts)
    }
  }

  const legacyCounts = { localize: 0, aliasesFor: 0 }
  const legacySeenLocalize = new Set()
  const legacySeenAliases = new Set()
  const legacyDict = {
    localize(value, opts) {
      legacyCounts.localize += 1
      const key = `${opts?.locale || ''}\0${value}`
      assert.equal(legacySeenLocalize.has(key), false, `不应重复调用 localize: ${key}`)
      legacySeenLocalize.add(key)
      return realDict.localize(value, opts)
    },
    aliasesFor(value, opts) {
      legacyCounts.aliasesFor += 1
      assert.equal(legacySeenAliases.has(value), false, `不应重复调用 aliasesFor: ${value}`)
      legacySeenAliases.add(value)
      return realDict.aliasesFor(value, opts)
    }
  }

  const createRepo = (dictionary) => {
    const repo = new CraftingDataRepository({
      server: getServer('international'),
      localizationRuntime: {
        dictionary,
        current: () => ({ revision: 'rev-1' }),
        statusProvider: () => ({ mode: 'simplified', mappingState: 'active' })
      }
    })
    repo.active = { root: repo.builtinRoot, dataset }
    return repo
  }

  const batchRepo = createRepo(batchDict)
  const legacyRepo = createRepo(legacyDict)

  for (const query of ['最大生命', '火焰抗性', '卓越的', '熔炉', 'maximum Life', '']) {
    const a = await batchRepo.searchAffixSuggestions({ query, limit: 50 })
    const b = await legacyRepo.searchAffixSuggestions({ query, limit: 50 })
    assert.deepEqual(a, b, `查询 ${query} 在新旧词典下结果应完全一致`)
  }

  assert.equal(batchCounts.localize, 0, '批量模式预热后单条 localize 调用应为 0')
  assert.equal(batchCounts.aliasesFor, 0, '批量模式预热后单条 aliasesFor 调用应为 0')
  assert.ok(batchCounts.localizeBatch >= 1 && batchCounts.localizeBatch <= 6)
  assert.ok(batchCounts.aliasesForBatch >= 1 && batchCounts.aliasesForBatch <= 3)

  // 二次查询不再触发任何跨词典调用
  const beforeSecond = { ...batchCounts }
  await batchRepo.searchAffixSuggestions({ query: '生命', limit: 50 })
  assert.deepEqual(batchCounts, beforeSecond)

  // resolveCatalogAffixType 复用宿主记忆化，不触发额外跨词典调用
  assert.equal(
    batchRepo.resolveCatalogAffixType({ kind: 'catalog', effectPattern: '+# 最大生命' }),
    'prefix'
  )
  assert.equal(batchCounts.localize, beforeSecond.localize)
})

test('dataRepository: 并发联想请求单飞复用、分片让出事件循环，且构建失败后可重试', async () => {
  const entries = createSampleEntries()
  const realDict = createLocalizationDictionary(entries)
  // 构造足够多唯一词条以确保超过 DICTIONARY_FALLBACK_CHUNK_SIZE (40) 触发事件循环让出
  const modifiers = []
  const alphaTag = (index) => String.fromCharCode(65 + Math.floor(index / 26)) + String.fromCharCode(65 + (index % 26))
  for (let i = 0; i < 65; i += 1) {
    const tag = alphaTag(i)
    modifiers.push({
      id: `mod_unique_${tag}`,
      name: `+# to unique Stat ${tag}`,
      effectKey: `+# to unique Stat ${tag}`,
      affixType: i % 2 === 0 ? 'prefix' : 'suffix',
      source: 'natural',
      influences: [],
      modifierProfileId: 'Ring',
      itemClasses: ['Ring'],
      displayTags: [],
      tiers: [{ tier: 1, name: `T1 TierName${tag}`, requiredLevel: 1, weight: 100, text: `+10 to unique Stat ${tag}` }],
      craftedOptions: []
    })
  }
  const dataset = { ...createSyntheticDataset(2), modifiers }

  let shouldFail = true
  let buildCalls = 0
  const legacyDict = {
    localize(value, opts) {
      buildCalls += 1
      if (shouldFail) throw new Error('simulated transient error')
      return realDict.localize(value, opts)
    },
    aliasesFor(value, opts) {
      return realDict.aliasesFor(value, opts)
    }
  }

  const repo = new CraftingDataRepository({
    server: getServer('international'),
    localizationRuntime: {
      dictionary: legacyDict,
      current: () => ({ revision: 'rev-sf' }),
      statusProvider: () => ({ mode: 'simplified', mappingState: 'active' })
    }
  })
  repo.active = { root: repo.builtinRoot, dataset }

  // 1) 失败时清理 pending，允许后续重试
  await assert.rejects(() => repo.searchAffixSuggestions({ query: 'Stat AB' }), /simulated transient error/)
  assert.equal(repo.affixSuggestionsPending, null)

  // 2) 恢复后并发多次请求，验证单飞复用 + 分片期间 setImmediate 能穿插执行
  shouldFail = false
  buildCalls = 0
  let interleavedTicks = 0
  let stopTicking = false
  const pump = () => {
    if (stopTicking) return
    interleavedTicks += 1
    setImmediate(pump)
  }
  setImmediate(pump)

  const [r1, r2, r3] = await Promise.all([
    repo.searchAffixSuggestions({ query: 'Stat AB', limit: 20 }),
    repo.searchAffixSuggestions({ query: 'Stat AC', limit: 20 }),
    repo.searchAffixSuggestions({ query: 'Stat AD', limit: 20 })
  ])
  stopTicking = true

  assert.ok(r1.items.some((item) => item.effectPattern === '+# to unique Stat AB'))
  assert.ok(r2.items.some((item) => item.effectPattern === '+# to unique Stat AC'))
  assert.ok(r3.items.some((item) => item.effectPattern === '+# to unique Stat AD'))
  assert.ok(interleavedTicks >= 2, `分片预热期间应让出事件循环，实际 interleavedTicks=${interleavedTicks}`)
  const callsAfterFirstWave = buildCalls
  await repo.searchAffixSuggestions({ query: 'Stat AE', limit: 20 })
  assert.equal(buildCalls, callsAfterFirstWave, '缓存建成后并发与后续查询不得再次跨词典构建')
})

test('dataRepository: searchEldritchImplicitSuggestions 缓存复用且新旧词典一致', async () => {
  const entries = createSampleEntries()
  const realDict = createLocalizationDictionary(entries)
  const dataset = createSyntheticDataset(2)

  let batchCalls = 0
  const batchDict = {
    localize: (v, o) => realDict.localize(v, o),
    localizeBatch: (vs, o) => { batchCalls += 1; return realDict.localizeBatch(vs, o) },
    aliasesFor: (v, o) => realDict.aliasesFor(v, o),
    aliasesForBatch: (vs, o) => { batchCalls += 1; return realDict.aliasesForBatch(vs, o) }
  }
  const legacyDict = {
    localize: (v, o) => realDict.localize(v, o),
    aliasesFor: (v, o) => realDict.aliasesFor(v, o)
  }

  const makeRepo = (dictionary) => {
    const repo = new CraftingDataRepository({
      server: getServer('international'),
      localizationRuntime: {
        dictionary,
        current: () => ({ revision: 'rev-eld' }),
        statusProvider: () => ({ mode: 'simplified', mappingState: 'active' })
      }
    })
    repo.active = { root: repo.builtinRoot, dataset }
    return repo
  }

  const batchRepo = makeRepo(batchDict)
  const legacyRepo = makeRepo(legacyDict)

  const [b1, b2] = await Promise.all([
    batchRepo.searchEldritchImplicitSuggestions({ source: 'exarch', tier: 1, query: '最大生命', limit: 50 }),
    batchRepo.searchEldritchImplicitSuggestions({ source: 'exarch', tier: 1, query: 'maximum Life', limit: 50 })
  ])
  const l1 = await legacyRepo.searchEldritchImplicitSuggestions({ source: 'exarch', tier: 1, query: '最大生命', limit: 50 })
  assert.deepEqual(b1, l1)
  assert.equal(b1.total, 1)
  assert.equal(b2.total, 1)

  const callsAfterWarm = batchCalls
  const b3 = await batchRepo.searchEldritchImplicitSuggestions({ source: 'exarch', tier: 1, query: '最大生命', limit: 50 })
  assert.deepEqual(b3, b1)
  assert.equal(batchCalls, callsAfterWarm, '古灵联想命中缓存后不应再触发跨词典调用')
})

test('前端联想组件均具备请求序号防乱序与卸载守卫', () => {
  const goalEditor = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/items/components/AffixGoalEditor.vue'), 'utf8')
  const moduleEldritch = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/items/components/ModuleEldritch.vue'), 'utf8')
  const itemEditor = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/crafting/components/CraftItemEditorPanel.vue'), 'utf8')

  assert.match(goalEditor, /let suggestionSequence = 0/)
  assert.match(goalEditor, /onBeforeUnmount\(/)
  assert.match(goalEditor, /if \(isUnmounted \|\| request !== suggestionSequence\) return/)

  assert.match(moduleEldritch, /let searchSequence = 0/)
  assert.match(moduleEldritch, /onBeforeUnmount\(/)
  assert.match(moduleEldritch, /if \(isUnmounted \|\| request !== searchSequence\) return/)

  assert.match(itemEditor, /let eldritchSearchSequence = 0/)
  assert.match(itemEditor, /if \(isUnmounted \|\| request !== eldritchSearchSequence\) return/)
})
