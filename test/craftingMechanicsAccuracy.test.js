import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { normalizeCraftingDataset, normalizeCraftState } from '../electron/modules/crafting/model.js'
import {
  BENCH_META_CRAFTS,
  addRandomAffix,
  annulableAffixes,
  createDefaultActionRegistry,
  foulbornTierFilter,
  metaCraftCostForBase,
  rollAffixCount,
  rollTierValues,
  rolledAffix
} from '../electron/modules/crafting/actionProviders.js'
import { resolveProtectedAffixSet } from '../electron/modules/crafting/craftState.js'
import { CRAFTING_SEASON_BASELINE, SEASON_BASELINE, S30_SKILL_SENTINELS, S30_UNIQUE_SENTINELS } from '../shared/seasonBaseline.js'
import { FOULBORN_CURRENCY_CATALOG } from '../shared/craftingCurrencyCatalog.js'
import { exportSessionToItemText, parseClipboardToManualSession } from '../electron/modules/crafting/itemClipboardBridge.js'
import { translateResourceName } from '../electron/modules/crafting/manualLocalization.js'
import {
  findBaseById,
  findBaseByName,
  findEldritchFamilyById,
  findModifierByGoalId,
  findModifierById,
  findTierById,
  getCorruptedFamiliesByItemClass,
  getDatasetIndex,
  getModifiersByProfileId
} from '../electron/modules/crafting/datasetIndex.js'
import {
  BASE_DEFENCE_LABEL_PATTERN,
  SOCKET_MODEL_VERSION,
  createSockets,
  displayedBaseStats,
  isBaseDefenceEntry,
  rerollSocketColorsDifferent,
  rollLinks
} from '../electron/modules/crafting/equipmentPropertyRules.js'
import { inferCatalystDisplayTags } from '../electron/modules/crafting/catalystRules.js'
import {
  TAINTED_COMMUNITY_ESTIMATE_MODEL,
  TAINTED_CURRENCIES
} from '../electron/modules/crafting/taintedRules.js'
import { replaceImplicitWithVaal, rollVaalOutcome } from '../electron/modules/crafting/vaalRules.js'
import { CURRENT_EQUIPMENT_CURRENCIES } from '../electron/modules/crafting/seasonalRules.js'
import { parsePoedbCorruptedImplicits } from '../electron/modules/crafting/poedbParser.js'
import { createManualSession, createSeededRng } from '../electron/modules/crafting/manual/sessionState.js'
import {
  executeManualCurrency,
  inspectManualCurrencies,
  previewManualCurrency,
  switchMirrorSource
} from '../electron/modules/crafting/manual/currency.js'
import { executeManualHarvestCraft, listManualHarvestCrafts } from '../electron/modules/crafting/manual/harvest.js'
import { executeManualEldritchCraft, listManualEldritchCrafts } from '../electron/modules/crafting/manual/eldritch.js'
import { ELDRITCH_CURRENCY_DEFINITIONS, eldritchImplicitCandidates } from '../electron/modules/crafting/eldritchRules.js'
import { executeManualInfluenceCraft, listManualInfluenceCrafts } from '../electron/modules/crafting/manual/influence.js'
import { CONQUEROR_INFLUENCES, INFLUENCE_CURRENCY_DEFINITIONS, dominancePairs } from '../electron/modules/crafting/influenceRules.js'
import {
  executeManualVeiledCraft,
  executeOpenManualVeiledUnveil,
  executeSelectManualVeiledOption,
  listManualVeiledCrafts
} from '../electron/modules/crafting/manual/veiled.js'
import { isSyndicateMemberVeiledEntry, veiledCandidateTiers } from '../electron/modules/crafting/veiledRules.js'
import {
  executeManualBenchCraft,
  executeManualEssence,
  listManualBenchCrafts,
  listManualEssences
} from '../electron/modules/crafting/manual/essenceAndBench.js'
import { executeManualFossils, listManualFossils } from '../electron/modules/crafting/manual/fossil.js'
import {
  executeManualBeastcraft,
  executeSelectManualSplitResult,
  listManualBeastcrafts
} from '../electron/modules/crafting/manual/beastcraft.js'
import { modifierMatchesBase } from '../electron/modules/crafting/variantRules.js'
import { redoManualAction, undoManualAction } from '../electron/modules/crafting/manualCrafting.js'

const cnDataset = normalizeCraftingDataset(
  JSON.parse(await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8'))
)
const enDataset = normalizeCraftingDataset(
  JSON.parse(await readFile(path.resolve('electron/assets/crafting-data-international/dataset.json'), 'utf8'))
)

function decimalPlaces(value) {
  const str = String(value)
  return str.includes('.') ? str.split('.')[1].length : 0
}

describe('Core Engine 机制准确性', () => {
  test('rollTierValues 小数区间离散格点抽样绝不越界（覆盖快照全部小数阶级）', () => {
    const decimalTiers = []
    for (const mod of cnDataset.modifiers) {
      for (const tier of mod.tiers ?? []) {
        if ((tier.values ?? []).some((r) => !Number.isInteger(r.min) || !Number.isInteger(r.max))) {
          decimalTiers.push(tier)
        }
      }
    }
    assert.ok(decimalTiers.length >= 100, `期望快照包含足够多小数阶级，实际 ${decimalTiers.length}`)

    const rng = createSeededRng(20261203)
    const probes = [0, 0.25, 0.5, 0.75, 0.999999]
    for (const tier of decimalTiers) {
      for (const p of probes) {
        const vals = rollTierValues(tier, () => p)
        assert.equal(vals.length, tier.values.length)
        vals.forEach((v, idx) => {
          const low = Math.min(tier.values[idx].min, tier.values[idx].max)
          const high = Math.max(tier.values[idx].min, tier.values[idx].max)
          const dp = Math.max(decimalPlaces(low), decimalPlaces(high))
          assert.ok(v >= low - 1e-9 && v <= high + 1e-9, `阶级 ${tier.id} 抽样值 ${v} 越界 [${low}, ${high}]`)
          assert.ok(decimalPlaces(v) <= dp, `阶级 ${tier.id} 抽样值 ${v} 精度超过 ${dp} 位`)
        })
      }
      const randVals = rollTierValues(tier, rng)
      randVals.forEach((v, idx) => {
        const low = Math.min(tier.values[idx].min, tier.values[idx].max)
        const high = Math.max(tier.values[idx].min, tier.values[idx].max)
        assert.ok(v >= low - 1e-9 && v <= high + 1e-9)
      })
    }

    // 专项回归原 P0 场景: [0.2, 0.4] 只能产出 0.2, 0.3, 0.4，绝不能出 1.2
    const seen = new Set()
    for (let i = 0; i < 100; i += 1) {
      const [v] = rollTierValues({ values: [{ min: 0.2, max: 0.4 }] }, () => i / 100)
      seen.add(v)
      assert.ok(v >= 0.2 && v <= 0.4, `[0.2, 0.4] 越界产出 ${v}`)
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), [0.2, 0.3, 0.4])
  })

  test('rollAffixCount 常规稀有 4/5/6 接近 8/12, 3/12, 1/12，珠宝稀有为 3(65%)/4(35%)', () => {
    const N = 24000
    const rng = createSeededRng(777)
    const rareCounts = { 4: 0, 5: 0, 6: 0 }
    for (let i = 0; i < N; i += 1) {
      const c = rollAffixCount('rare', rng, 6)
      assert.ok(c >= 4 && c <= 6)
      rareCounts[c] += 1
    }
    assert.ok(Math.abs(rareCounts[4] / N - 8 / 12) < 0.015, `4词缀比例偏离: ${rareCounts[4] / N}`)
    assert.ok(Math.abs(rareCounts[5] / N - 3 / 12) < 0.015, `5词缀比例偏离: ${rareCounts[5] / N}`)
    assert.ok(Math.abs(rareCounts[6] / N - 1 / 12) < 0.012, `6词缀比例偏离: ${rareCounts[6] / N}`)

    const jewelCounts = { 3: 0, 4: 0 }
    for (let i = 0; i < N; i += 1) {
      const c = rollAffixCount('rare', rng, 4)
      assert.ok(c === 3 || c === 4, `珠宝稀有词缀数应为 3 或 4，实际 ${c}`)
      jewelCounts[c] += 1
    }
    assert.ok(Math.abs(jewelCounts[3] / N - 0.65) < 0.015, `珠宝3词缀比例偏离: ${jewelCounts[3] / N}`)
    assert.ok(Math.abs(jewelCounts[4] / N - 0.35) < 0.015, `珠宝4词缀比例偏离: ${jewelCounts[4] / N}`)
  })

  test('addRandomAffix 未指定 forcedType 且两侧有空位时直接按合并总权重池抽样（无 50/50 先选侧）', () => {
    // M4: 前缀总权重 10000，后缀总权重 10；合并池直接按 weight/totalWeight 抽样，前缀应约占 10000/10010 ≈ 99.9%
    const miniDataset = {
      bases: [{
        id: 'base:skew', name: 'Skew Base', itemClass: 'Ring', modifierProfileId: 'Skew',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'none', socketLimit: 0, baseStats: [], implicitModifiers: [], tags: ['ring'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [
        {
          id: 'mod:p', goalId: 'goal:p', familyId: 'fam:p', modifierProfileId: 'Skew', groupId: 'gp',
          name: 'HeavyPrefix', affixType: 'prefix', source: 'natural', tags: ['life'], displayTags: [],
          spawnTags: ['ring'], requiredTags: [], itemClasses: ['Ring'], influences: [],
          tiers: [{ id: 'tier:p', tier: 1, name: 'T1', requiredLevel: 1, weight: 10000, text: '+10 生命', values: [] }]
        },
        {
          id: 'mod:s', goalId: 'goal:s', familyId: 'fam:s', modifierProfileId: 'Skew', groupId: 'gs',
          name: 'LightSuffix', affixType: 'suffix', source: 'natural', tags: ['fire'], displayTags: [],
          spawnTags: ['ring'], requiredTags: [], itemClasses: ['Ring'], influences: [],
          tiers: [{ id: 'tier:s', tier: 1, name: 'T1', requiredLevel: 1, weight: 10, text: '+10% 火抗', values: [] }]
        }
      ]
    }
    const rng = createSeededRng(999)
    let prefixCount = 0
    let suffixCount = 0
    const N = 4000
    for (let i = 0; i < N; i += 1) {
      const state = normalizeCraftState({ rarity: 'rare', prefixes: [], suffixes: [] })
      const ok = addRandomAffix({
        state,
        dataset: miniDataset,
        base: miniDataset.bases[0],
        request: { itemLevel: 84, variant: { kind: 'normal', influences: [] } },
        rng
      })
      assert.equal(ok, true)
      if (state.prefixes.length === 1) prefixCount += 1
      else if (state.suffixes.length === 1) suffixCount += 1
    }
    const expectedPrefixRatio = 10000 / 10010
    assert.ok(Math.abs(prefixCount / N - expectedPrefixRatio) < 0.005, `合并池前缀比例应接近 ${expectedPrefixRatio.toFixed(4)}，实际 ${(prefixCount / N).toFixed(4)}`)
    assert.equal(prefixCount + suffixCount, N)
  })

  test('神圣石遵守锁前/锁后并保证多值区间至少变化一处', () => {
    const miniDataset = {
      bases: [{
        id: 'base:div', name: 'Test Wand', itemClass: 'Wand', modifierProfileId: 'Wands',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'weapon', socketLimit: 3, baseStats: [], implicitModifiers: [], tags: ['wand'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: []
    }
    const session = createManualSession(miniDataset, { baseId: 'base:div', itemLevel: 84, variant: { kind: 'normal' }, seed: 11 })
    session.state.rarity = 'rare'
    session.state.prefixes = [
      {
        goalId: 'g:p', modifierId: 'm:p', tierId: 't:p', groupId: 'gp', source: 'natural',
        affixType: 'prefix', name: 'P', tierName: 'T1', text: '+(10—100) 最大生命', rolledText: '+50 最大生命',
        valueRanges: [{ min: 10, max: 100 }], rolledValues: [50], displayTags: [], weight: 100, fractured: false, metaCraft: false
      }
    ]
    session.state.suffixes = [
      {
        goalId: 'g:s', modifierId: 'm:s', tierId: 't:s', groupId: 'gs', source: 'natural',
        affixType: 'suffix', name: 'S', tierName: 'T1', text: '+(10—11)% 火焰抗性', rolledText: '+10% 火焰抗性',
        valueRanges: [{ min: 10, max: 11 }], rolledValues: [10], displayTags: [], weight: 100, fractured: false, metaCraft: false
      },
      {
        goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
        groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
        tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [],
        displayTags: [], weight: 0, fractured: false, metaCraft: true
      }
    ]
    session.state.meta.prefixesLocked = true

    // 连续多次神圣，前缀始终不变，且 2 值区间后缀每次必变（10 -> 11 -> 10）
    let cur = session
    for (let i = 0; i < 6; i += 1) {
      const prevSuffixVal = cur.state.suffixes[0].rolledValues[0]
      cur = executeManualCurrency(miniDataset, cur, 'currency:divine').session
      assert.deepEqual(cur.state.prefixes[0].rolledValues, [50], '锁前时神圣石不得改动前缀数值')
      assert.notEqual(cur.state.suffixes[0].rolledValues[0], prevSuffixVal, '多值区间神圣石应保证至少一处变化')
    }
  })

  test('3.30.0 剥离石与古灵无效石不再受无法攻击/法术保护，但新增生成仍阻断标签，移除元工艺后立即 rebuildMetaState', () => {
    const miniDataset = {
      bases: [{
        id: 'base:annul', name: 'Test Wand', itemClass: 'Wand', modifierProfileId: 'Wands',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'weapon', socketLimit: 3, baseStats: [], implicitModifiers: [], tags: ['wand'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [
        {
          id: 'm:atk', goalId: 'g:atk', familyId: 'f:atk', modifierProfileId: 'Wands', groupId: 'gatk',
          name: 'Atk', affixType: 'prefix', source: 'natural', tags: ['attack'], displayTags: [{ id: 'attack', label: '攻击' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:atk', tier: 1, name: 'T1', requiredLevel: 1, weight: 100, text: '+10 命中', values: [] }]
        },
        {
          id: 'm:cast', goalId: 'g:cast', familyId: 'f:cast', modifierProfileId: 'Wands', groupId: 'gcast',
          name: 'Cast', affixType: 'prefix', source: 'natural', tags: ['caster'], displayTags: [{ id: 'caster', label: '施法' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:cast', tier: 1, name: 'T1', requiredLevel: 1, weight: 100, text: '+10 法伤', values: [] }]
        }
      ]
    }
    const baseSession = createManualSession(miniDataset, { baseId: 'base:annul', itemLevel: 84, variant: { kind: 'normal' }, seed: 12 })
    baseSession.state.rarity = 'rare'
    baseSession.state.prefixes = [
      {
        goalId: 'g:atk', modifierId: 'm:atk', tierId: 't:atk', groupId: 'gatk', source: 'natural',
        affixType: 'prefix', name: 'Atk', tierName: 'T1', text: '+10 命中', rolledText: '+10 命中',
        valueRanges: [], rolledValues: [], displayTags: [{ id: 'attack', label: '攻击' }], weight: 100, fractured: false, metaCraft: false
      },
      {
        goalId: 'g:cast', modifierId: 'm:cast', tierId: 't:cast', groupId: 'gcast', source: 'natural',
        affixType: 'prefix', name: 'Cast', tierName: 'T1', text: '+10 法伤', rolledText: '+10 法伤',
        valueRanges: [], rolledValues: [], displayTags: [{ id: 'caster', label: '施法' }], weight: 100, fractured: false, metaCraft: false
      }
    ]
    baseSession.state.suffixes = [
      {
        goalId: 'bench-meta:cannot-roll-attack', modifierId: 'bench-meta:cannot-roll-attack', tierId: 'bench:cannot-roll-attack',
        groupId: 'bench-meta:cannot-roll-attack', source: 'crafted', affixType: 'suffix', name: '无法骰出攻击词缀',
        tierName: '工艺台', text: '无法骰出攻击词缀', rolledText: '无法骰出攻击词缀', valueRanges: [], rolledValues: [],
        displayTags: [{ id: 'meta', label: '元工艺' }], weight: 0, fractured: false, metaCraft: true
      },
      {
        goalId: 'bench-meta:cannot-roll-caster', modifierId: 'bench-meta:cannot-roll-caster', tierId: 'bench:cannot-roll-caster',
        groupId: 'bench-meta:cannot-roll-caster', source: 'crafted', affixType: 'suffix', name: '无法骰出法术词缀',
        tierName: '工艺台', text: '无法骰出法术词缀', rolledText: '无法骰出法术词缀', valueRanges: [], rolledValues: [],
        displayTags: [{ id: 'meta', label: '元工艺' }], weight: 0, fractured: false, metaCraft: true
      }
    ]
    baseSession.state.meta.cannotRollAttack = true
    baseSession.state.meta.cannotRollCaster = true

    // M3: 3.30.0 下攻击和法术词缀均不再受 cannotRollAttack / cannotRollCaster 剥离保护
    const pool = annulableAffixes(baseSession.state, miniDataset)
    assert.equal(pool.length, 4)

    let removedAtk = false
    let removedCast = false
    let removedMeta = false
    for (let idx = 1; idx <= 60; idx += 1) {
      const s = structuredClone(baseSession)
      s.rngState = (Math.imul(idx, 0x9e3779b1) >>> 0) || 1
      const res = executeManualCurrency(miniDataset, s, 'currency:annulment')
      if (!res.session.state.prefixes.some((a) => a.modifierId === 'm:atk')) removedAtk = true
      if (!res.session.state.prefixes.some((a) => a.modifierId === 'm:cast')) removedCast = true
      if (!res.session.state.suffixes.some((a) => a.modifierId === 'bench-meta:cannot-roll-attack')) {
        removedMeta = true
        assert.equal(res.session.state.meta.cannotRollAttack, false, '剥离元工艺后必须立即 rebuildMetaState')
      }
    }
    assert.equal(removedAtk, true, '3.30.0 剥离石必须能移除带攻击标签的词缀')
    assert.equal(removedCast, true, '3.30.0 剥离石必须能移除带施法标签的词缀')
    assert.equal(removedMeta, true, '剥离石仍可移除元工艺本身')

    // 古灵无效石在焚界者支配前缀时同样可以移除带攻击标签的前缀，不受后缀 cannotRollAttack 阻挡
    const gloves = cnDataset.bases.find((b) => b.itemClass === 'Gloves' && b.allowedVariants.includes('normal'))
    const atkGloveMod = cnDataset.modifiers.find(
      (m) => m.affixType === 'prefix' && m.source === 'natural' && m.tags.includes('attack') && modifierMatchesBase(m, gloves, { kind: 'normal' }) && m.tiers.length > 0
    )
    assert.ok(gloves && atkGloveMod)
    let eldSession = createManualSession(cnDataset, { baseId: gloves.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 91 })
    eldSession = executeManualEldritchCraft(cnDataset, eldSession, 'eldritch:exceptional-eldritch-ember').session
    eldSession.state.rarity = 'rare'
    eldSession.state.prefixes = [rolledAffix(atkGloveMod, atkGloveMod.tiers[0], createSeededRng(1))]
    eldSession.state.suffixes = [{
      goalId: 'bench-meta:cannot-roll-attack', modifierId: 'bench-meta:cannot-roll-attack', tierId: 'bench:cannot-roll-attack',
      groupId: 'bench-meta:cannot-roll-attack', source: 'crafted', affixType: 'suffix', name: '无法骰出攻击词缀',
      tierName: '工艺台', text: '无法骰出攻击词缀', rolledText: '无法骰出攻击词缀', valueRanges: [], rolledValues: [],
      displayTags: [{ id: 'meta', label: '元工艺' }], weight: 0, fractured: false, metaCraft: true
    }]
    eldSession.state.meta.cannotRollAttack = true
    const eldAnnulItem = listManualEldritchCrafts(cnDataset, eldSession).items.find((e) => e.id === 'eldritch:annulment')
    assert.equal(eldAnnulItem.canApply, true, '3.30.0 古灵无效石不再受 cannotRollAttack 阻挡')
    const eldAnnulled = executeManualEldritchCraft(cnDataset, eldSession, 'eldritch:annulment')
    assert.equal(eldAnnulled.session.state.prefixes.length, 0)
  })

  test('重铸石保留单词缀降级为 magic、清空未锁侧后 rebuildMetaState；混沌/改造/点金保留锁侧标签保护', () => {
    const miniDataset = {
      bases: [{
        id: 'base:scour', name: 'Test Wand', itemClass: 'Wand', modifierProfileId: 'Wands',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'weapon', socketLimit: 3, baseStats: [], implicitModifiers: [], tags: ['wand'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [
        {
          id: 'm:atk', goalId: 'g:atk', familyId: 'f:atk', modifierProfileId: 'Wands', groupId: 'gatk',
          name: 'Atk', affixType: 'prefix', source: 'natural', tags: ['attack'], displayTags: [{ id: 'attack', label: '攻击' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:atk', tier: 1, name: 'T1', requiredLevel: 1, weight: 5000, text: '+10 命中', values: [] }]
        },
        {
          id: 'm:life', goalId: 'g:life', familyId: 'f:life', modifierProfileId: 'Wands', groupId: 'glife',
          name: 'Life', affixType: 'prefix', source: 'natural', tags: ['life'], displayTags: [{ id: 'life', label: '生命' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:life', tier: 1, name: 'T1', requiredLevel: 1, weight: 100, text: '+50 生命', values: [] }]
        },
        {
          id: 'm:fire', goalId: 'g:fire', familyId: 'f:fire', modifierProfileId: 'Wands', groupId: 'gfire',
          name: 'Fire', affixType: 'suffix', source: 'natural', tags: ['fire'], displayTags: [{ id: 'fire', label: '火焰' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:fire', tier: 1, name: 'T1', requiredLevel: 1, weight: 100, text: '+30% 火抗', values: [] }]
        }
      ]
    }
    // 1. 锁前 + 1 条前缀重铸 -> 剩 1 条前缀 -> 降级为 magic，且 prefixesLocked 清零
    const s1 = createManualSession(miniDataset, { baseId: 'base:scour', itemLevel: 84, variant: { kind: 'normal' }, seed: 21 })
    s1.state.rarity = 'rare'
    s1.state.prefixes = [{
      goalId: 'g:life', modifierId: 'm:life', tierId: 't:life', groupId: 'glife', source: 'natural',
      affixType: 'prefix', name: 'Life', tierName: 'T1', text: '+50 生命', rolledText: '+50 生命',
      valueRanges: [], rolledValues: [], displayTags: [], weight: 100, fractured: false, metaCraft: false
    }]
    s1.state.suffixes = [{
      goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
      groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
      tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [],
      displayTags: [], weight: 0, fractured: false, metaCraft: true
    }]
    s1.state.meta.prefixesLocked = true

    const scoured = executeManualCurrency(miniDataset, s1, 'currency:scouring')
    assert.equal(scoured.session.state.prefixes.length, 1)
    assert.equal(scoured.session.state.suffixes.length, 0)
    assert.equal(scoured.session.state.rarity, 'magic', '重铸后仅剩 1 条前缀应降为 magic')
    assert.equal(scoured.session.state.meta.prefixesLocked, false)

    // 2. 锁后（前缀上）+ 无法骰出攻击（后缀上），用混沌石：清空前缀后 suffixesLocked 被清，但后缀上的 cannotRollAttack 留存并阻断新 roll 出 attack 词缀
    const s2 = createManualSession(miniDataset, { baseId: 'base:scour', itemLevel: 84, variant: { kind: 'normal' }, seed: 22 })
    s2.state.rarity = 'rare'
    s2.state.prefixes = [{
      goalId: 'bench-meta:lock-suffixes', modifierId: 'bench-meta:lock-suffixes', tierId: 'bench:lock-suffixes',
      groupId: 'bench-meta:lock-suffixes', source: 'crafted', affixType: 'prefix', name: '后缀无法被变更',
      tierName: '工艺台', text: '后缀无法被变更', rolledText: '后缀无法被变更', valueRanges: [], rolledValues: [],
      displayTags: [], weight: 0, fractured: false, metaCraft: true
    }]
    s2.state.suffixes = [{
      goalId: 'bench-meta:cannot-roll-attack', modifierId: 'bench-meta:cannot-roll-attack', tierId: 'bench:cannot-roll-attack',
      groupId: 'bench-meta:cannot-roll-attack', source: 'crafted', affixType: 'suffix', name: '无法骰出攻击词缀',
      tierName: '工艺台', text: '无法骰出攻击词缀', rolledText: '无法骰出攻击词缀', valueRanges: [], rolledValues: [],
      displayTags: [], weight: 0, fractured: false, metaCraft: true
    }]
    s2.state.meta.suffixesLocked = true
    s2.state.meta.cannotRollAttack = true

    const chaosed = executeManualCurrency(miniDataset, s2, 'currency:chaos')
    assert.equal(chaosed.session.state.meta.suffixesLocked, false)
    assert.equal(chaosed.session.state.meta.cannotRollAttack, true)
    assert.equal(chaosed.session.state.prefixes.some((a) => a.modifierId === 'm:atk'), false, '锁后保留的 cannotRollAttack 必须在混沌重铸时阻断 attack 词缀')
  })

  test('瓦尔宝珠稀有重铸为 4–6 词缀随机；replaceImplicitWithVaal 替换全部普通/综合基底，双古灵仅替 1 条', () => {
    // 1. replaceImplicitWithVaal 替换全部普通与综合基底
    const normalAndSynth = {
      baseImplicits: [{ id: 'b1', rolledText: '基础1' }, { id: 'b2', rolledText: '基础2' }],
      implicits: ['综合1', '综合2'],
      eldritchImplicits: { exarch: null, eater: null },
      vaalImplicit: null
    }
    const rep1 = replaceImplicitWithVaal(normalAndSynth, { familyId: 'vaal:new' }, () => 0)
    assert.ok(rep1)
    assert.equal(normalAndSynth.baseImplicits.length, 0)
    assert.equal(normalAndSynth.implicits.length, 0)
    assert.equal(normalAndSynth.vaalImplicit.familyId, 'vaal:new')

    // 2. 双古灵基底仅随机替换其中 1 条
    const dualEldritch = {
      baseImplicits: [],
      implicits: [],
      eldritchImplicits: {
        exarch: { tierId: 'ex:1', rolledText: '焚界1' },
        eater: { tierId: 'ea:1', rolledText: '灭界1' }
      },
      vaalImplicit: null
    }
    const rep2 = replaceImplicitWithVaal(dualEldritch, { familyId: 'vaal:e' }, () => 0)
    assert.equal(rep2.source, 'exarch')
    assert.equal(dualEldritch.eldritchImplicits.exarch, null)
    assert.equal(dualEldritch.eldritchImplicits.eater.tierId, 'ea:1')
    assert.equal(dualEldritch.vaalImplicit.familyId, 'vaal:e')

    // 3. 瓦尔稀有重铸产出 4–6 词缀分布（不再固定 6 条）
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.requiredLevel <= 84)
    const affixTotals = new Set()
    let found = 0
    for (let idx = 1; idx < 2000 && found < 40; idx += 1) {
      const seed = Math.imul(idx, 0x9e3779b1) >>> 0
      if (rollVaalOutcome(createSeededRng(seed)) !== 'rare-reforge') continue
      const s = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed })
      const res = executeManualCurrency(cnDataset, s, 'currency:vaal')
      const count = res.session.state.prefixes.length + res.session.state.suffixes.length
      assert.ok(count >= 4 && count <= 6, `瓦尔稀有重铸词缀数应为 4-6，实际 ${count}`)
      affixTotals.add(count)
      found += 1
    }
    assert.ok(affixTotals.has(4) && affixTotals.size >= 2, `瓦尔稀有重铸不应固定 6 词缀，实际观察到: ${[...affixTotals]}`)
  })

  test('希内科拉之锁（currency:hinekora-lock）支持普通/魔法/稀有开启预见，预览不推进 RNG，全核心通货补齐 cost，占位项移出主列表', () => {
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.requiredLevel <= 84)
    const s = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 303 })
    const list = inspectManualCurrencies(cnDataset, s)

    // 移出 S30 4 占位项、tainted-mythic 及已取消的 binding
    for (const removed of [...CURRENT_EQUIPMENT_CURRENCIES.map((e) => e.id), 'currency:tainted-mythic', 'currency:binding']) {
      assert.equal(list.some((item) => item.id === removed), false, `主通货列表不应包含占位项或已移除项 ${removed}`)
    }

    // 全部 21 种基础核心通货（含 hinekora-lock）均带非空 cost
    const coreIds = [
      'currency:transmutation', 'currency:alteration', 'currency:augmentation', 'currency:regal',
      'currency:alchemy', 'currency:chaos', 'currency:scouring', 'currency:exalted',
      'currency:annulment', 'currency:divine', 'currency:fracturing',
      'currency:blacksmith-whetstone', 'currency:armourers-scrap', 'currency:blessed',
      'currency:sacred', 'currency:jewellers', 'currency:chromatic', 'currency:fusing',
      'currency:vaal', 'currency:hinekora-lock', 'currency:mirror-of-kalandra'
    ]
    for (const id of coreIds) {
      const entry = list.find((item) => item.id === id)
      assert.ok(entry, `缺少通货 ${id}`)
      assert.ok(Array.isArray(entry.cost) && entry.cost.length > 0, `${id} 缺少 cost 字段`)
      assert.equal(entry.cost[0].amount, 1)
    }

    // 希内科拉之锁开启 foreseeing，预览不推进 rngState，且与实际应用一致
    const locked = executeManualCurrency(cnDataset, s, 'currency:hinekora-lock')
    assert.equal(locked.session.foreseeing, true)
    assert.deepEqual(locked.event.costs, [{ resourceId: 'currency:hinekora-lock', resourceName: '希内科拉之锁', amount: 1 }])
    const rngBeforePreview = locked.session.rngState
    const preview = previewManualCurrency(cnDataset, locked.session, 'currency:alchemy')
    assert.equal(locked.session.rngState, rngBeforePreview)
    const applied = executeManualCurrency(cnDataset, locked.session, 'currency:alchemy')
    assert.deepEqual(applied.session.state, preview.state)
    assert.equal(applied.session.foreseeing, false)
  })

  test('污秽通货 5 项启用（护甲片/磨刀石/崇高/混沌/神泪）标注社区估算模型且边界正确', () => {
    const enabledIds = [
      'currency:tainted-armourers-scrap',
      'currency:tainted-blacksmith-whetstone',
      'currency:tainted-exalted',
      'currency:tainted-chaos',
      'currency:tainted-divine-teardrop'
    ]
    for (const id of enabledIds) {
      const def = TAINTED_CURRENCIES.find((e) => e.id === id)
      assert.ok(def, `缺少污秽通货定义 ${id}`)
      assert.equal(def.supportLevel, 'supported')
      assert.equal(def.probabilityModel, TAINTED_COMMUNITY_ESTIMATE_MODEL)
    }

    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.requiredLevel <= 84)
    let rareArmour = createManualSession(cnDataset, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 404 })
    rareArmour = executeManualCurrency(cnDataset, rareArmour, 'currency:alchemy').session
    rareArmour.state.corrupted = true

    // 污秽护甲片避开当前品质 (0-20%)
    const q1 = executeManualCurrency(cnDataset, rareArmour, 'currency:tainted-armourers-scrap')
    assert.notEqual(q1.session.state.quality, rareArmour.state.quality)
    assert.ok(q1.session.state.quality >= 0 && q1.session.state.quality <= 20)
    assert.equal(q1.event.costs[0].resourceId, 'currency:tainted-armourers-scrap')

    // 污秽崇高石在未满时增或删一条词缀
    const beforeCount = rareArmour.state.prefixes.length + rareArmour.state.suffixes.length
    const exRes = executeManualCurrency(cnDataset, rareArmour, 'currency:tainted-exalted')
    const afterCount = exRes.session.state.prefixes.length + exRes.session.state.suffixes.length
    assert.ok(Math.abs(afterCount - beforeCount) === 1, '污秽崇高应增或删 1 条词缀')

    // 污秽混沌石重铸为稀有或清空降级
    const chRes = executeManualCurrency(cnDataset, rareArmour, 'currency:tainted-chaos')
    assert.ok(['normal', 'magic', 'rare'].includes(chRes.session.state.rarity))

    // 污染神泪处理合法多阶词缀（并保留工艺词缀不受影响）
    const tdSession = structuredClone(rareArmour)
    tdSession.state.suffixes = tdSession.state.suffixes.slice(0, 1)
    tdSession.state.suffixes.push({
      goalId: 'crafted:keep', modifierId: 'crafted:keep', tierId: 'crafted:keep', groupId: 'crafted:keep',
      source: 'crafted', affixType: 'suffix', name: '工艺', tierName: '工艺', text: '+10% 火抗', rolledText: '+10% 火抗',
      valueRanges: [], rolledValues: [], displayTags: [], weight: 0, fractured: false, metaCraft: false
    })
    const tdRes = executeManualCurrency(cnDataset, tdSession, 'currency:tainted-divine-teardrop')
    assert.ok(tdRes.session.state.suffixes.some((a) => a.modifierId === 'crafted:keep'), '污染神泪不应影响工艺词缀')

    // 污秽磨刀石仅武器可用
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.requiredLevel <= 84)
    const corWand = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 405 })
    corWand.state.corrupted = true
    const whet = executeManualCurrency(cnDataset, corWand, 'currency:tainted-blacksmith-whetstone')
    assert.notEqual(whet.session.state.quality, corWand.state.quality)
    assert.ok(whet.session.state.quality >= 0 && whet.session.state.quality <= 20)
  })

  test('国际服双语防御缩放、圣玉、催化剂标签识别、多组连接（4+2/3+3）及幻色必变色', () => {
    // 1. 双语基础防御识别与缩放
    for (const label of ['护甲', '闪避值', '能量护盾', '结界', 'Armour', 'Evasion Rating', 'Energy Shield', 'Ward']) {
      assert.equal(BASE_DEFENCE_LABEL_PATTERN.test(label), true, `应匹配防御标签 ${label}`)
      assert.equal(isBaseDefenceEntry({ label }), true)
    }
    const enArmour = enDataset.bases.find((b) => b.qualityType === 'armour' && b.baseStats.some((s) => isBaseDefenceEntry(s) && s.values.some((r) => r.max > r.min)))
    assert.ok(enArmour, '国际服快照应包含可变基础防御护甲')
    let enSession = createManualSession(enDataset, { baseId: enArmour.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 501, quality: 20 })
    assert.equal(enSession.state.quality, 20)
    assert.ok(Number.isInteger(enSession.state.baseDefencePercentile))
    const scaled = displayedBaseStats(enSession.state, enArmour)
    const defStat = scaled.find((s) => isBaseDefenceEntry(s))
    assert.equal(defStat.displayValues[0], Math.floor(defStat.rolledValues[0] * 1.2))

    // 国际服圣玉可用并能重骰
    const sacred = executeManualCurrency(enDataset, enSession, 'currency:sacred')
    assert.ok(sacred.event.baseDefenceChange)

    // 2. 国际服英文催化剂标签识别
    assert.ok(inferCatalystDisplayTags('+30 to maximum Life').some((t) => t.id === 'life'))
    assert.ok(inferCatalystDisplayTags('+40% to Fire Resistance').some((t) => t.id === 'resistance'))
    assert.ok(inferCatalystDisplayTags('12% increased Attack Speed').some((t) => t.id === 'speed'))
    assert.ok(inferCatalystDisplayTags('+25 to Strength').some((t) => t.id === 'attribute'))
    assert.ok(inferCatalystDisplayTags('20% increased Critical Strike Chance').some((t) => t.id === 'critical'))

    // 3. 多组连接（4+2、3+3）及 20%Q 6连模型版本
    assert.match(SOCKET_MODEL_VERSION, /community-v2/)
    const sockets6 = createSockets(6, { strength: 100 }, createSeededRng(1))
    const rng = createSeededRng(2026)
    let saw42 = false
    let saw33 = false
    let sixLinks = 0
    const samples = 20000
    for (let i = 0; i < samples; i += 1) {
      const links = rollLinks(sockets6, 20, rng)
      const sig = links.map((g) => g.length).sort((a, b) => b - a).join('+')
      if (sig === '4+2') saw42 = true
      if (sig === '3+3') saw33 = true
      if (sig === '6') sixLinks += 1
    }
    assert.equal(saw42, true, 'rollLinks 应能自然产出 4+2 多组连接')
    assert.equal(saw33, true, 'rollLinks 应能自然产出 3+3 多组连接')
    assert.ok(sixLinks >= 4 && sixLinks <= 45, `20%Q 20k 次抽样 6L 应接近 ~16.7 次，实际 ${sixLinks}`)

    // 4. 幻色石保证必变色
    const s3 = createSockets(3, { strength: 100 }, () => 0) // R-R-R
    const recolored = rerollSocketColorsDifferent(s3, { strength: 100 }, createSeededRng(7))
    assert.notDeepEqual(recolored.map((s) => s.color), s3.map((s) => s.color))
  })

  test('createManualSession 初始破裂底材写入真实破裂词缀与 0-30% 初始品质；卡兰德之镜切回原件', () => {
    const ring = cnDataset.bases.find((b) => b.name === '珊瑚戒指')
    const ringMod = cnDataset.modifiers.find((m) => m.modifierProfileId === ring.modifierProfileId && m.source === 'natural' && m.tiers.length > 0)
    const tier = ringMod.tiers[0]
    const fracSession = createManualSession(cnDataset, {
      baseId: ring.id,
      itemLevel: 86,
      quality: 28,
      variant: { kind: 'fractured', fracturedTierId: tier.id },
      seed: 601
    })
    // 首饰无普通品质（qualityType === 'none'），应安全归零
    assert.equal(fracSession.state.quality, 0)
    assert.ok(['magic', 'rare'].includes(fracSession.state.rarity))
    const allAffixes = [...fracSession.state.prefixes, ...fracSession.state.suffixes]
    assert.equal(allAffixes.length, 1)
    assert.equal(allAffixes[0].fractured, true)
    assert.equal(allAffixes[0].tierId, tier.id)

    // 护甲/武器支持 0-30% 初始品质
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('normal'))
    const highQArmour = createManualSession(cnDataset, {
      baseId: body.id,
      itemLevel: 86,
      quality: 28,
      variant: { kind: 'normal' },
      seed: 603
    })
    assert.equal(highQArmour.state.quality, 28)

    // 卡兰德之镜记录 mirrorSourceItem 并支持切回原件
    let rare = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 602 })
    rare = executeManualCurrency(cnDataset, rare, 'currency:alchemy').session
    const beforeMirrorState = structuredClone(rare.state)
    const mirrored = executeManualCurrency(cnDataset, rare, 'currency:mirror-of-kalandra')
    assert.equal(mirrored.session.state.mirrored, true)
    assert.ok(mirrored.session.mirrorSourceItem, '镜像后必须记录 mirrorSourceItem')

    const switched = switchMirrorSource(cnDataset, mirrored.session)
    assert.equal(switched.session.state.mirrored, false)
    assert.deepEqual(switched.session.state, beforeMirrorState)
    assert.equal(switched.session.mirrorSourceItem, null)
    // 撤销可回到镜像副本
    const undone = undoManualAction(cnDataset, switched.session)
    assert.equal(undone.session.state.mirrored, true)
    assert.ok(undone.session.mirrorSourceItem)
    const redone = redoManualAction(cnDataset, undone.session)
    assert.equal(redone.session.state.mirrored, false)
  })

  test('DatasetIndex O(1) 索引一致性与 poedbParser 腐化隐式部分类别过滤', () => {
    const idx1 = getDatasetIndex(cnDataset)
    const idx2 = getDatasetIndex(cnDataset)
    assert.equal(idx1, idx2, 'WeakMap 缓存应命中同一索引对象')

    const ring = cnDataset.bases.find((b) => b.name === '珊瑚戒指')
    assert.equal(findBaseById(cnDataset, ring.id).id, ring.id)
    assert.equal(findBaseByName(cnDataset, '珊瑚戒指').id, ring.id)

    const mod = cnDataset.modifiers[0]
    assert.equal(findModifierById(cnDataset, mod.id).id, mod.id)
    assert.equal(findModifierByGoalId(cnDataset, mod.goalId).id, mod.id)
    assert.ok(getModifiersByProfileId(cnDataset, mod.modifierProfileId).length > 0)
    if (mod.tiers.length) {
      assert.equal(findTierById(cnDataset, mod.tiers[0].id).tier.id, mod.tiers[0].id)
    }

    const eld = cnDataset.eldritchImplicitFamilies[0]
    assert.equal(findEldritchFamilyById(cnDataset, eld.id).id, eld.id)
    assert.ok(getCorruptedFamiliesByItemClass(cnDataset, 'Ring').length > 0)

    // poedbParser 腐化隐式：当一条隐式同时含已支持类（戒指）与未支持类（珠宝）时，只过滤未支持类，保留戒指
    const html = `<div id="瓦尔宝珠已腐化固定"><table><tbody><tr>
      <td>1</td>
      <td>+(10—15) 最大生命</td>
      <td><a class="ItemClasses" href="Rings">戒指</a>(1000) <a class="ItemClasses" href="Jewels">珠宝</a>(500)</td>
    </tr></tbody></table></div>`
    const parsed = parsePoedbCorruptedImplicits(html)
    assert.equal(parsed.length, 1, '包含未支持装备类时不应整条丢弃')
    assert.deepEqual(parsed[0].itemClasses, ['Ring'])
    assert.equal(parsed[0].tiers[0].weights.Ring, 1000)
    assert.equal(parsed[0].tiers[0].weights.Jewel, undefined)

    // model.js normalizeCraftState 保留 unmapped & requiredLevel
    const normalized = normalizeCraftState({
      rarity: 'rare',
      prefixes: [{ modifierId: 'm:u', tierId: 't:u', groupId: 'g:u', name: 'u', tierName: 'T1', text: 'x', unmapped: true, requiredLevel: 84 }]
    })
    assert.equal(normalized.prefixes[0].unmapped, true)
    assert.equal(normalized.prefixes[0].requiredLevel, 84)
  })
})

describe('Craft Systems 专项做装机制准确性', () => {
  test('花园 remove_add_tag 必须存在空词缀位且严格先添加后移除；randomize_influence 保持原稀有度', () => {
    const ring = cnDataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('influenced'))
    assert.ok(ring)

    // 1. 满 6 词缀时 remove_add_tag 必须不可用（POE 3.19+ 先加后移必须有空位）
    const fullSession = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 701 })
    fullSession.state.rarity = 'rare'
    const dummy = (id, type) => ({
      goalId: id, modifierId: id, tierId: id, groupId: id, source: 'natural', affixType: type,
      name: id, tierName: 'T1', text: id, rolledText: id, valueRanges: [], rolledValues: [],
      displayTags: [], weight: 100, fractured: false, metaCraft: false
    })
    fullSession.state.prefixes = [dummy('p1', 'prefix'), dummy('p2', 'prefix'), dummy('p3', 'prefix')]
    fullSession.state.suffixes = [dummy('s1', 'suffix'), dummy('s2', 'suffix'), dummy('s3', 'suffix')]
    const lifeAug = listManualHarvestCrafts(cnDataset, fullSession).items.find((c) => c.effectKind === 'remove_add_tag' && c.params?.tag === 'life')
    assert.ok(lifeAug, '快照应包含花园生命 remove_add_tag 工艺')
    assert.equal(lifeAug.canApply, false, '满 6 词缀时花园 Augment 必须不可用')
    assert.match(lifeAug.unavailableReason, /空/)

    // 2. 空词缀位先加后移：锁前缀 + 2 前缀 + 1 后缀（锁前元数据）时，先加生命前缀（受 prefixesLocked 保护），再只能移除后缀（锁前元工艺）
    const openSession = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 702 })
    openSession.state.rarity = 'rare'
    openSession.state.prefixes = [dummy('p1', 'prefix')]
    openSession.state.suffixes = [{
      goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
      groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
      tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [],
      displayTags: [], weight: 0, fractured: false, metaCraft: true
    }]
    openSession.state.meta.prefixesLocked = true
    const augRes = executeManualHarvestCraft(cnDataset, openSession, lifeAug.id)
    assert.ok(augRes.event.addedModifier)
    assert.ok(augRes.event.removedModifier)
    assert.equal(augRes.event.removedModifier.modifierId, 'bench-meta:lock-prefixes', '锁前保护下先加前缀后只能移除未锁后缀')
    assert.equal(augRes.session.state.prefixes.length, 2)

    // 3. 仅 1 条非保护词缀且无锁时，先添加后再等概率二选一移除（多次不同种子中应出现移除刚加词缀的情况）
    let sawRemovedAdded = false
    for (let s = 1; s <= 40; s += 1) {
      const oneMod = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 86, variant: { kind: 'normal' }, seed: s })
      oneMod.state.rarity = 'rare'
      oneMod.state.suffixes = [dummy('s1', 'suffix')]
      const r = executeManualHarvestCraft(cnDataset, oneMod, lifeAug.id)
      if (r.event.removedAddedModifier) { sawRemovedAdded = true; break }
    }
    assert.equal(sawRemovedAdded, true, '先加后移在未保护时应有概率移除刚添加的词缀')

    // 4. randomize_influence 保持原稀有度（normal 仍为 normal，magic 仍为 magic）
    const normalInf = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 86, variant: { kind: 'influenced', influences: ['shaper'] }, seed: 703 })
    assert.equal(normalInf.state.rarity, 'normal')
    const randCraft = listManualHarvestCrafts(cnDataset, normalInf).items.find((c) => c.effectKind === 'randomize_influence')
    assert.ok(randCraft && randCraft.canApply)
    const randNormal = executeManualHarvestCraft(cnDataset, normalInf, randCraft.id)
    assert.equal(randNormal.session.state.rarity, 'normal', 'normal 势力物品随机化势力不应强行升级为 rare')
    assert.notDeepEqual(randNormal.session.state.influences, ['shaper'])

    const magicInf = executeManualCurrency(cnDataset, normalInf, 'currency:transmutation').session
    assert.equal(magicInf.state.rarity, 'magic')
    const randMagic = executeManualHarvestCraft(cnDataset, magicInf, randCraft.id)
    assert.equal(randMagic.session.state.rarity, 'magic', 'magic 势力物品随机化势力应保持 magic')
  })

  test('古灵余烬/溶液清空 baseImplicits、禁用于追忆底材、排除同族连出、古灵混沌元工艺交互及焚界者文案', () => {
    // 1. 全定义无错别字“焊界者”
    for (const def of ELDRITCH_CURRENCY_DEFINITIONS) {
      assert.doesNotMatch(`${def.name} ${def.description || ''}`, /焊界者/)
    }

    // 2. 余烬清空 baseImplicits 与 implicits
    const helmet = cnDataset.bases.find((b) => b.itemClass === 'Helmet' && b.implicitModifiers.length > 0 && b.allowedVariants.includes('normal'))
      ?? cnDataset.bases.find((b) => b.itemClass === 'Gloves' && b.allowedVariants.includes('normal'))
    const s = createManualSession(cnDataset, { baseId: helmet.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 711 })
    s.state.baseImplicits = [{ id: 'base:imp', label: '固有', text: '+10 生命', rolledText: '+10 生命', valueRanges: [], rolledValues: [], displayTags: [] }]
    s.state.implicits = ['临时隐式']
    const ember1 = executeManualEldritchCraft(cnDataset, s, 'eldritch:lesser-eldritch-ember')
    assert.deepEqual(ember1.session.state.baseImplicits, [], '打古灵余烬后必须清空 baseImplicits')
    assert.deepEqual(ember1.session.state.implicits, [], '打古灵余烬后必须清空 implicits')

    // 3. 连续再打同侧余烬时必须排除当前 familyId，不连出同族
    const prevFamily = ember1.session.state.eldritchImplicits.exarch.familyId
    const candidatesExcluding = eldritchImplicitCandidates(cnDataset, helmet, 86, 'exarch', 1, { excludeFamilyId: prevFamily })
    assert.equal(candidatesExcluding.some((c) => c.family.id === prevFamily), false)
    let cur = ember1.session
    for (let i = 0; i < 8; i += 1) {
      const beforeFam = cur.state.eldritchImplicits.exarch.familyId
      cur = executeManualEldritchCraft(cnDataset, cur, 'eldritch:lesser-eldritch-ember').session
      assert.notEqual(cur.state.eldritchImplicits.exarch.familyId, beforeFam, '连续使用古灵余烬不应连出同族隐式')
    }

    // 4. 追忆底材禁止使用古灵余烬/溶液
    const synthBase = cnDataset.bases.find((b) => b.itemClass === 'Gloves' && b.allowedVariants.includes('synthesized'))
    const synthSession = createManualSession(cnDataset, { baseId: synthBase.id, itemLevel: 86, variant: { kind: 'synthesized', implicits: ['+10 最大生命'] }, seed: 712 })
    const synthEmber = listManualEldritchCrafts(cnDataset, synthSession).items.find((e) => e.id === 'eldritch:lesser-eldritch-ember')
    assert.equal(synthEmber.canApply, false)
    assert.match(synthEmber.unavailableReason, /追忆|综合/)

    // 5. 古灵混沌忽略锁前/锁后，但对侧保留的 cannotRollAttack 生效
    let chaosSession = executeManualEldritchCraft(cnDataset, createManualSession(cnDataset, { baseId: synthBase.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 713 }), 'eldritch:exceptional-eldritch-ember').session
    chaosSession.state.rarity = 'rare'
    chaosSession.state.prefixes = [{
      goalId: 'old:p', modifierId: 'old:p', tierId: 'old:p', groupId: 'old:p', source: 'natural', affixType: 'prefix',
      name: 'old', tierName: 'T1', text: 'old', rolledText: 'old', valueRanges: [], rolledValues: [], displayTags: [], weight: 1, fractured: false, metaCraft: false
    }]
    chaosSession.state.suffixes = [
      {
        goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
        groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
        tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [], displayTags: [], weight: 0, fractured: false, metaCraft: true
      },
      {
        goalId: 'bench-meta:cannot-roll-attack', modifierId: 'bench-meta:cannot-roll-attack', tierId: 'bench:cannot-roll-attack',
        groupId: 'bench-meta:cannot-roll-attack', source: 'crafted', affixType: 'suffix', name: '无法骰出攻击词缀',
        tierName: '工艺台', text: '无法骰出攻击词缀', rolledText: '无法骰出攻击词缀', valueRanges: [], rolledValues: [], displayTags: [], weight: 0, fractured: false, metaCraft: true
      }
    ]
    chaosSession.state.meta.prefixesLocked = true
    chaosSession.state.meta.cannotRollAttack = true
    const eldChaos = executeManualEldritchCraft(cnDataset, chaosSession, 'eldritch:chaos')
    assert.equal(eldChaos.session.state.prefixes.some((a) => a.modifierId === 'old:p'), false, '古灵混沌应忽略锁前并重铸支配前缀')
    assert.equal(
      eldChaos.session.state.prefixes.some((a) => findModifierById(cnDataset, a.modifierId)?.tags?.includes('attack')),
      false,
      '古灵混沌重铸支配侧时应遵守对侧保留的 cannotRollAttack'
    )
  })

  test('势力移除塑界/裂界崇高石仅留 4 征服者；统御宝珠支持锁前升阶保护侧势力词缀', () => {
    assert.deepEqual(CONQUEROR_INFLUENCES, ['crusader', 'redeemer', 'hunter', 'warlord'])
    const exaltDefs = INFLUENCE_CURRENCY_DEFINITIONS.filter((d) => d.kind === 'exalted')
    assert.equal(exaltDefs.length, 4)
    assert.equal(exaltDefs.some((d) => d.influence === 'shaper' || d.influence === 'elder'), false)

    // 经典锁前升阶：前缀有可升阶势力词缀 + 后缀有另一条未锁定势力词缀 + 锁前 -> 100% 移除后缀并升阶受锁前缀
    const helmet = cnDataset.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('influenced'))
    const variant = { kind: 'influenced', influences: ['shaper'] }
    const shaperMods = cnDataset.modifiers.filter((m) => m.influences.includes('shaper') && modifierMatchesBase(m, helmet, variant))
    const upgradablePrefix = shaperMods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.tier === 1 && t.weight === 0) && m.tiers.some((t) => t.tier === 2 && t.weight > 0))
    const sacrificialSuffix = shaperMods.find((m) => m.affixType === 'suffix' && m.groupId !== upgradablePrefix.groupId && m.tiers.some((t) => t.weight > 0))
    assert.ok(upgradablePrefix && sacrificialSuffix, '真实头盔快照应同时存在可升阶塑界前缀与塑界后缀')

    const s = createManualSession(cnDataset, { baseId: helmet.id, itemLevel: 100, variant, seed: 721 })
    s.state.rarity = 'rare'
    s.state.prefixes.push(rolledAffix(upgradablePrefix, upgradablePrefix.tiers.find((t) => t.tier === 2), createSeededRng(1), { source: 'shaper' }))
    s.state.suffixes.push(
      rolledAffix(sacrificialSuffix, sacrificialSuffix.tiers.find((t) => t.weight > 0), createSeededRng(2), { source: 'shaper' }),
      {
        goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
        groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
        tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [], displayTags: [], weight: 0, fractured: false, metaCraft: true
      }
    )
    s.state.meta.prefixesLocked = true

    const pairs = dominancePairs(cnDataset, s)
    assert.equal(pairs.length, 1, '锁前时应恰好有 1 对合法 (移后缀, 升前缀) 配对')
    assert.equal(pairs[0].removal.affix.modifierId, sacrificialSuffix.id)
    assert.equal(pairs[0].upgrade.affix.modifierId, upgradablePrefix.id)

    const domRes = executeManualInfluenceCraft(cnDataset, s, 'influence:orb-of-dominance')
    assert.equal(domRes.event.removedModifier.modifierId, sacrificialSuffix.id)
    assert.equal(domRes.event.upgradedTo.modifierId, upgradablePrefix.id)
    assert.match(domRes.event.upgradedTo.tierName, /T1/)
  })

  test('隐匿揭露打开前不剧透、打开后锁定三选一（支持阻断后再开且开后不可刷）、过滤辛迪加成员专属词缀', () => {
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    let s = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 100, variant: { kind: 'normal' }, seed: 731 })
    s = executeManualCurrency(cnDataset, s, 'currency:alchemy').session
    const veiled = executeManualVeiledCraft(cnDataset, s, 'veiled:chaos')

    // 1. 打开揭露前不剧透 options
    const beforeOpen = listManualVeiledCrafts(cnDataset, veiled.session)
    assert.equal(beforeOpen.unveilOpened, false)
    assert.deepEqual(beforeOpen.options, [])
    assert.equal(beforeOpen.canOpenUnveil, true)
    assert.equal(beforeOpen.canUnveil, false)

    // 2. 打开前禁止直接 select
    assert.throws(() => executeSelectManualVeiledOption(cnDataset, veiled.session, 'any', 'any'), /揭露/)

    // 3. 普通加密候选池应已过滤辛迪加成员专属词缀
    const pendingAffix = [...veiled.session.state.prefixes, ...veiled.session.state.suffixes].find((a) => a.veiled)
    const candidates = veiledCandidateTiers(cnDataset, veiled.session, pendingAffix.affixType)
    assert.ok(candidates.length >= 3)
    assert.equal(candidates.some(({ modifier, tier }) => isSyndicateMemberVeiledEntry(modifier, tier)), false, '普通加密池不得包含辛迪加成员专属词缀')

    // 4. 点开揭露界面后锁定 3 个选项到 session.pendingUnveilOptions
    const opened = executeOpenManualVeiledUnveil(cnDataset, veiled.session)
    assert.equal(opened.options.length, 3)
    assert.equal(opened.session.pendingUnveilOptions.length, 3)
    const afterOpen1 = listManualVeiledCrafts(cnDataset, opened.session)
    const afterOpen2 = listManualVeiledCrafts(cnDataset, opened.session)
    assert.equal(afterOpen1.unveilOpened, true)
    assert.deepEqual(afterOpen1.options, afterOpen2.options)

    // 5. 选定其一完成揭露并清空 pendingUnveilOptions，支持撤销重做
    const chosen = afterOpen1.options[0]
    const selected = executeSelectManualVeiledOption(cnDataset, opened.session, chosen.modifierId, chosen.tierId)
    assert.equal(selected.session.pendingUnveilOptions?.length || 0, 0)
    assert.equal([...selected.session.state.prefixes, ...selected.session.state.suffixes].some((a) => a.veiled), false)
    const undone = undoManualAction(cnDataset, selected.session)
    assert.equal(undone.session.pendingUnveilOptions.length, 3)
    assert.equal([...undone.session.state.prefixes, ...undone.session.state.suffixes].some((a) => a.veiled), true)
    const redone = redoManualAction(cnDataset, undone.session)
    assert.equal(redone.session.pendingUnveilOptions?.length || 0, 0)
  })

  test('精华补齐 event.costs 且允许无视元工艺覆写；工艺台不拦截低物等、移除附魔禁腐化、支持未腐化定孔/定连/定色', () => {
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.socketLimit === 6 && b.requiredLevel <= 5)
    assert.ok(body)

    // 1. 精华补齐 event.costs 且允许用于带元工艺装备（覆写元工艺）
    let essSession = createManualSession(cnDataset, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 741 })
    essSession = executeManualCurrency(cnDataset, essSession, 'currency:alchemy').session
    essSession.state.suffixes = essSession.state.suffixes.slice(0, 2)
    essSession.state.suffixes.push({
      goalId: 'bench-meta:lock-prefixes', modifierId: 'bench-meta:lock-prefixes', tierId: 'bench:lock-prefixes',
      groupId: 'bench-meta:lock-prefixes', source: 'crafted', affixType: 'suffix', name: '前缀无法被变更',
      tierName: '工艺台', text: '前缀无法被变更', rolledText: '前缀无法被变更', valueRanges: [], rolledValues: [], displayTags: [], weight: 0, fractured: false, metaCraft: true
    })
    essSession.state.meta.prefixesLocked = true
    const rareEssence = listManualEssences(cnDataset, essSession).items.find((e) => e.canReforgeRare && e.canApply)
    assert.ok(rareEssence, '高阶精华应允许用于带元工艺的稀有装备')
    const essRes = executeManualEssence(cnDataset, essSession, rareEssence.id)
    assert.ok(essRes.event.costs.length === 1 && essRes.event.costs[0].amount === 1)
    assert.equal(essRes.session.state.meta.prefixesLocked, false, '精华应无视并覆写元工艺')

    // 2. 低物等装备允许打高 requiredLevel 的工艺台词缀（用带 requiredLevel=85 工艺选项的数据集验证）
    const benchMiniDataset = {
      bases: [{
        id: 'base:low-wand', name: '低级法杖', displayName: '低级法杖', itemClass: 'Wand', categoryPath: ['单手武器', '法杖'],
        modifierProfileId: 'Wands', requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'weapon', socketLimit: 3, baseStats: [], implicitModifiers: [], tags: ['wand'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [{
        id: 'mod:bench-high-life', goalId: 'goal:bench-high-life', familyId: 'family:bench-high-life', modifierProfileId: 'Wands',
        groupId: 'life', name: '最大生命', affixType: 'prefix', source: 'crafted', tags: ['life'],
        displayTags: [{ id: 'life', label: '生命' }], spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
        tiers: [], craftedOptions: [{
          id: 'crafted:life-85', optionId: 'crafted:life-85', craftId: 'craft:life-85', tier: 2, name: '工艺台',
          requiredLevel: 85, weight: 0, text: '+(50—60) 最大生命', values: [{ min: 50, max: 60 }],
          displayTags: [{ id: 'life', label: '生命' }], itemClasses: ['单手远程'],
          cost: [{ resourceId: 'currency:chaos', resourceName: '混沌石', amount: 2 }], unlock: '终局地图'
        }]
      }]
    }
    const lowIlvl = createManualSession(benchMiniDataset, { baseId: 'base:low-wand', itemLevel: 10, variant: { kind: 'normal' }, seed: 742 })
    const highBench = listManualBenchCrafts(benchMiniDataset, lowIlvl).items.find((c) => c.id === 'craft:life-85')
    assert.ok(highBench)
    assert.equal(highBench.canApply, true, '低物等装备不应拦截高 requiredLevel 的工艺台词缀')
    const craftedHigh = executeManualBenchCraft(benchMiniDataset, lowIlvl, 'craft:life-85')
    assert.equal(craftedHigh.session.state.prefixes.length, 1)

    // 3. 移除附魔禁止用于已腐化装备
    const corEnchanted = createManualSession(cnDataset, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 743 })
    corEnchanted.state.enchanted = true
    corEnchanted.state.qualityEffect = '测试附魔'
    corEnchanted.state.corrupted = true
    const rmEnch = listManualBenchCrafts(cnDataset, corEnchanted).items.find((c) => c.id === 'bench:remove-enchantments')
    assert.equal(rmEnch.canApply, false)
    assert.match(rmEnch.unavailableReason, /腐化/)

    // 4. 未腐化装备使用插槽工艺台（定孔/定连/定色）仅消耗普通通货，不消耗瓦尔宝珠；定色保证至少 1 孔变化
    const uncorrupted = createManualSession(cnDataset, { baseId: body.id, itemLevel: 10, variant: { kind: 'normal' }, seed: 744 })
    const benchCatalog = listManualBenchCrafts(cnDataset, uncorrupted)
    const sixSock = benchCatalog.items.find((c) => c.id === 'corrupted-bench:sockets:6')
    assert.equal(sixSock.canApply, true)
    assert.equal(sixSock.cost.some((c) => c.resourceId === 'currency:vaal'), false, '未腐化定孔不应消耗瓦尔宝珠')
    const afterSock = executeManualBenchCraft(cnDataset, uncorrupted, sixSock.id)
    assert.equal(afterSock.session.state.sockets.length, 6)

    const sixLink = listManualBenchCrafts(cnDataset, afterSock.session).items.find((c) => c.id === 'corrupted-bench:links:6')
    assert.equal(sixLink.canApply, true)
    assert.equal(sixLink.cost.some((c) => c.resourceId === 'currency:vaal'), false, '未腐化定连不应消耗瓦尔宝珠')
    const afterLink = executeManualBenchCraft(cnDataset, afterSock.session, sixLink.id)
    assert.equal(Math.max(...afterLink.session.state.links.map((g) => g.length)), 6)

    const colorBefore = afterLink.session.state.sockets.map((x) => x.color)
    const colorCraft = listManualBenchCrafts(cnDataset, afterLink.session).items.find((c) => c.id === 'corrupted-bench:colours:2b1r')
    assert.equal(colorCraft.cost.some((c) => c.resourceId === 'currency:vaal'), false)
    const afterColor = executeManualBenchCraft(cnDataset, afterLink.session, colorCraft.id)
    assert.deepEqual(afterColor.session.state.sockets.slice(0, 3).map((x) => x.color), ['B', 'B', 'R'])
    assert.notDeepEqual(afterColor.session.state.sockets.map((x) => x.color), colorBefore, '定色应确保至少一孔颜色发生变化')
  })

  test('分裂化石真分裂产出 2 件带 split:true 待选物品、拒绝非法状态且撤销同步恢复 variant', () => {
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    let rare = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 751 })
    rare = executeManualCurrency(cnDataset, rare, 'currency:alchemy').session

    const splitRes = executeManualFossils(cnDataset, rare, { sockets: 1, fossilIds: ['fractured'] })
    assert.equal(splitRes.session.pendingSplitResults.length, 2, '分裂化石应产出 2 件待选物品')
    assert.equal(splitRes.session.pendingSplitResults.every((item) => item.state.split === true), true)
    assert.equal(
      splitRes.session.pendingSplitResults.every((item) => [...item.state.prefixes, ...item.state.suffixes].every((a) => !a.fractured)),
      true,
      '分裂化石不应赋予破裂词缀'
    )
    assert.equal(splitRes.session.variant.kind, 'normal')

    // 选定其中一件后退出待选态且已带 split: true，再次使用分裂化石被拦截
    const picked = executeSelectManualSplitResult(splitRes.session, splitRes.session.pendingSplitResults[0].itemId)
    assert.equal(picked.session.pendingSplitResults.length, 0)
    assert.equal(picked.session.state.split, true)
    assert.throws(() => executeManualFossils(cnDataset, picked.session, { sockets: 1, fossilIds: ['fractured'] }), /已分裂/)

    // 撤销选定与撤销分裂均能正确恢复
    const undoPick = undoManualAction(cnDataset, picked.session)
    assert.equal(undoPick.session.pendingSplitResults.length, 2)
    const undoSplit = undoManualAction(cnDataset, undoPick.session)
    assert.equal(undoSplit.session.state.split, false)
    assert.equal(undoSplit.session.pendingSplitResults.length, 0)
    assert.deepEqual(undoSplit.session.variant, rare.variant)

    // 校验拒绝势力/附魔/破裂/腐化状态使用分裂化石
    for (const [label, mutate] of [
      ['势力', (x) => { x.state.influences = ['shaper']; x.variant = { kind: 'influenced', influences: ['shaper'], fracturedTierId: null, implicits: [] } }],
      ['附魔', (x) => { x.state.enchanted = true }],
      ['破裂', (x) => { x.state.prefixes[0].fractured = true; x.variant = { kind: 'fractured', influences: [], fracturedTierId: x.state.prefixes[0].tierId, implicits: [] } }],
      ['腐化', (x) => { x.state.corrupted = true }]
    ]) {
      const bad = structuredClone(rare)
      mutate(bad)
      const f = listManualFossils(cnDataset, bad).items.find((e) => e.id === 'fractured')
      assert.equal(f.canApply, false, `分裂化石应拒绝${label}物品`)
    }
  })

  test('野兽加前删后/加后删前真实移除另一侧且要求存在可移除词缀；补全野兽成本、拓印禁破裂、势技能/随机元工艺禁普通装', () => {
    const helmet = cnDataset.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('normal'))
    const normal = createManualSession(cnDataset, { baseId: helmet.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 761 })

    // 1. 势技能与随机元工艺禁止用于普通物品
    const normalCatalog = listManualBeastcrafts(cnDataset, normal)
    assert.equal(normalCatalog.items.find((e) => e.id === 'add-random-meta').canApply, false)
    assert.equal(normalCatalog.items.find((e) => e.id === 'aspect-spider-30').canApply, false)

    // 2. 破裂魔法装禁止创建拓印
    const magicFrac = executeManualCurrency(cnDataset, normal, 'currency:transmutation').session
    const firstAffix = [...magicFrac.state.prefixes, ...magicFrac.state.suffixes][0]
    firstAffix.fractured = true
    const imprintEntry = listManualBeastcrafts(cnDataset, magicFrac).items.find((e) => e.id === 'create-imprint')
    assert.equal(imprintEntry.canApply, false)
    assert.match(imprintEntry.unavailableReason, /破裂/)

    // 3. 加前删后：当所有后缀受后缀锁保护时，无合法可移除后缀 -> 必须拦截（禁止 removed=null 白嫖）
    const rareLocked = executeManualCurrency(cnDataset, normal, 'currency:alchemy').session
    rareLocked.state.prefixes = []
    rareLocked.state.suffixes = rareLocked.state.suffixes.slice(0, 1)
    rareLocked.state.meta.suffixesLocked = true
    const addPreLocked = listManualBeastcrafts(cnDataset, rareLocked).items.find((e) => e.id === 'add-prefix-remove-suffix')
    assert.equal(addPreLocked.canApply, false, '后缀全部受锁保护时加前删后必须不可用')

    // 4. 加前删后正常执行：真正移除 1 条后缀、添加 1 条前缀，且 event.costs 非空
    const rareOpen = executeManualCurrency(cnDataset, normal, 'currency:alchemy').session
    rareOpen.state.prefixes = []
    rareOpen.state.suffixes = rareOpen.state.suffixes.slice(0, 2)
    const sufBefore = rareOpen.state.suffixes.length
    const beastRes = executeManualBeastcraft(cnDataset, rareOpen, 'add-prefix-remove-suffix', { beastLevel: 83 })
    assert.equal(beastRes.session.state.prefixes.length, 1, '加前删后应新增 1 条前缀')
    assert.equal(beastRes.session.state.suffixes.length, sufBefore - 1, '加前删后必须真正移除 1 条后缀（修复 P0 removeAffix 参数 Bug）')
    assert.ok(beastRes.event.removedModifier, 'event.removedModifier 不得为空')
    assert.ok(Array.isArray(beastRes.event.costs) && beastRes.event.costs.length > 0, '野兽配方必须记录 event.costs')
  })
})

describe('POE1 3.30.0 (Covens of Umbra / S31) M1-M7 做装机制专项校准', () => {
  test('M1: 全量锁前/锁后按部位多通货计费（武器 4D+1圣玉、防具/盾/箭袋 4D+4祝福、首饰 4D+8崇高）及 4 项部分锁注册互斥', () => {
    assert.equal(BENCH_META_CRAFTS.length, 9)
    const fullLockDef = BENCH_META_CRAFTS.find((d) => d.id === 'lock-prefixes')
    const partial1Def = BENCH_META_CRAFTS.find((d) => d.id === 'lock-1-prefix')
    const partial2Def = BENCH_META_CRAFTS.find((d) => d.id === 'lock-2-prefixes')
    assert.ok(fullLockDef && partial1Def && partial2Def)

    for (const cls of ['Claw', 'Dagger', 'RuneDagger', 'Wand', 'OneHandSword', 'ThrustingOneHandSword', 'OneHandAxe', 'OneHandMace', 'Sceptre', 'Bow', 'Staff', 'Warstaff', 'TwoHandSword', 'TwoHandAxe', 'TwoHandMace']) {
      assert.deepEqual(metaCraftCostForBase(fullLockDef, { itemClass: cls }), [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:sacred', resourceName: '圣玉', amount: 1 }
      ], `武器 ${cls} 全锁成本应为 4D+1圣玉`)
    }
    for (const cls of ['BodyArmour', 'Helmet', 'Gloves', 'Boots', 'Shield', 'Quiver']) {
      assert.deepEqual(metaCraftCostForBase(fullLockDef, { itemClass: cls }), [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:blessed', resourceName: '祝福石', amount: 4 }
      ], `防具/盾/箭袋 ${cls} 全锁成本应为 4D+4祝福`)
    }
    for (const cls of ['Ring', 'Amulet', 'Belt']) {
      assert.deepEqual(metaCraftCostForBase(fullLockDef, { itemClass: cls }), [
        { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
        { resourceId: 'currency:exalted', resourceName: '崇高石', amount: 8 }
      ], `首饰 ${cls} 全锁成本应为 4D+8崇高`)
    }

    // 真实工艺台目录校验 & 同侧部分锁与全量锁在多大师下仍共享互斥 groupId
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.allowedVariants.includes('normal'))
    const ring = cnDataset.bases.find((b) => b.itemClass === 'Ring' && b.allowedVariants.includes('normal'))

    const wandBench = listManualBenchCrafts(cnDataset, createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 1 }))
    assert.deepEqual(wandBench.items.find((c) => c.id === 'bench:lock-prefixes').cost, [
      { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
      { resourceId: 'currency:sacred', resourceName: '圣玉', amount: 1 }
    ])
    assert.deepEqual(wandBench.items.find((c) => c.id === 'bench:lock-1-prefix').cost, [
      { resourceId: 'currency:divine', resourceName: '神圣石', amount: 1 }
    ])
    assert.deepEqual(wandBench.items.find((c) => c.id === 'bench:lock-2-prefixes').cost, [
      { resourceId: 'currency:divine', resourceName: '神圣石', amount: 2 }
    ])

    const bodyBench = listManualBenchCrafts(cnDataset, createManualSession(cnDataset, { baseId: body.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 2 }))
    assert.deepEqual(bodyBench.items.find((c) => c.id === 'bench:lock-suffixes').cost, [
      { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
      { resourceId: 'currency:blessed', resourceName: '祝福石', amount: 4 }
    ])

    const ringBench = listManualBenchCrafts(cnDataset, createManualSession(cnDataset, { baseId: ring.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 3 }))
    assert.deepEqual(ringBench.items.find((c) => c.id === 'bench:lock-prefixes').cost, [
      { resourceId: 'currency:divine', resourceName: '神圣石', amount: 4 },
      { resourceId: 'currency:exalted', resourceName: '崇高石', amount: 8 }
    ])

    // 多大师 + 1 个前缀不能改变后，2 个前缀不能改变与前缀不能改变必须因同 groupId 被拒绝
    let multi = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 4 })
    multi.state.rarity = 'rare'
    multi = executeManualBenchCraft(cnDataset, multi, 'bench:multimod').session
    multi = executeManualBenchCraft(cnDataset, multi, 'bench:lock-1-prefix').session
    assert.equal(multi.state.meta.lockedPrefixCount, 1)
    assert.equal(multi.state.meta.prefixesLocked, false)
    const afterLock1Catalog = listManualBenchCrafts(cnDataset, multi)
    assert.equal(afterLock1Catalog.items.find((c) => c.id === 'bench:lock-2-prefixes').canApply, false)
    assert.equal(afterLock1Catalog.items.find((c) => c.id === 'bench:lock-prefixes').canApply, false)
    // 对侧 1 个后缀不能改变（前缀位）则仍可添加
    assert.equal(afterLock1Catalog.items.find((c) => c.id === 'bench:lock-1-suffix').canApply, true)
  })

  test('M1: resolveProtectedAffixSet 与部分锁在重铸/混沌/剥离/神圣/花园/加密/统御及剪贴板导入导出的完整联动', () => {
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const mkAffix = (id, affixType, extra = {}) => ({
      goalId: id, modifierId: id, tierId: id, groupId: id, source: 'natural',
      affixType, name: id, tierName: 'T1', text: '+(10—50) 测试', rolledText: '+25 测试',
      valueRanges: [{ min: 10, max: 50 }], rolledValues: [25], displayTags: [], weight: 100,
      fractured: false, metaCraft: false, ...extra
    })

    // 1. 3.30.0 真实机制：部分锁从该侧全部词缀（含破裂词！）中均匀随机无放回抽取，抽中破裂词则名额浪费；破裂词本身始终受保护
    const rng = createSeededRng(2026330)
    const pFrac = mkAffix('pf', 'prefix', { fractured: true })
    const p1 = mkAffix('p1', 'prefix')
    const p2 = mkAffix('p2', 'prefix')
    const state1of3WithFrac = normalizeCraftState({
      rarity: 'rare',
      prefixes: [pFrac, p1, p2],
      suffixes: [],
      meta: { lockedPrefixCount: 1 }
    })
    const [normFrac, normP1, normP2] = state1of3WithFrac.prefixes
    const keptCounts = { p1: 0, p2: 0, wastedOnFrac: 0 }
    const trials = 3000
    for (let i = 0; i < trials; i += 1) {
      const set = resolveProtectedAffixSet(state1of3WithFrac, rng)
      assert.equal(set.has(normFrac), true, '破裂词缀必须始终受保护')
      assert.ok(set.size === 1 || set.size === 2, '1 破裂 + 2 非破裂在 1锁前下应保护 1 条（抽中破裂词浪费）或 2 条')
      if (set.size === 1) keptCounts.wastedOnFrac += 1
      if (set.has(normP1)) keptCounts.p1 += 1
      if (set.has(normP2)) keptCounts.p2 += 1
    }
    assert.ok(Math.abs(keptCounts.p1 / trials - 1 / 3) < 0.03, `p1 受保率应接近 1/3，实际 ${keptCounts.p1 / trials}`)
    assert.ok(Math.abs(keptCounts.p2 / trials - 1 / 3) < 0.03, `p2 受保率应接近 1/3，实际 ${keptCounts.p2 / trials}`)
    assert.ok(Math.abs(keptCounts.wastedOnFrac / trials - 1 / 3) < 0.03, `抽中破裂词浪费率应接近 1/3，实际 ${keptCounts.wastedOnFrac / trials}`)

    // 1b. 1 破裂 + 2 非破裂在 2锁前下：仅 1/3 概率同时保住 2 条非破裂词，2/3 概率漏保 1 条
    const state2of3WithFrac = normalizeCraftState({
      rarity: 'rare',
      prefixes: [pFrac, p1, p2],
      suffixes: [],
      meta: { lockedPrefixCount: 2 }
    })
    const [f2, a2, b2] = state2of3WithFrac.prefixes
    let bothKept = 0
    for (let i = 0; i < trials; i += 1) {
      const set = resolveProtectedAffixSet(state2of3WithFrac, rng)
      assert.equal(set.has(f2), true)
      if (set.has(a2) && set.has(b2)) bothKept += 1
    }
    assert.ok(Math.abs(bothKept / trials - 1 / 3) < 0.03, `1破裂+2非破裂在 2锁前下双非破裂同时存活率应接近 1/3，实际 ${bothKept / trials}`)

    // 2. 3 条非破裂前缀 + 2 个前缀不能改变 + 重铸石：等权保留任意 2 条前缀（每条保留率 ≈ 2/3），保持 rare 并清空元工艺
    const baseScourSession = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 10 })
    baseScourSession.state.rarity = 'rare'
    baseScourSession.state.prefixes = [mkAffix('p1', 'prefix'), mkAffix('p2', 'prefix'), mkAffix('p3', 'prefix')]
    baseScourSession.state = executeManualBenchCraft(cnDataset, baseScourSession, 'bench:lock-2-prefixes').session.state
    const survive2of3 = { p1: 0, p2: 0, p3: 0 }
    for (let s = 1; s <= 900; s += 1) {
      const cur = structuredClone(baseScourSession)
      cur.rngState = (Math.imul(s, 0x9e3779b1) >>> 0) || 1
      const scoured = executeManualCurrency(cnDataset, cur, 'currency:scouring').session
      assert.equal(scoured.state.prefixes.length, 2)
      assert.equal(scoured.state.suffixes.length, 0)
      assert.equal(scoured.state.rarity, 'rare')
      assert.equal(scoured.state.meta.lockedPrefixCount, 0)
      for (const p of scoured.state.prefixes) survive2of3[p.modifierId] += 1
    }
    for (const key of ['p1', 'p2', 'p3']) {
      assert.ok(Math.abs(survive2of3[key] / 900 - 2 / 3) < 0.05, `${key} 在 2锁前重铸存活率应接近 2/3，实际 ${survive2of3[key] / 900}`)
    }

    // 3. 神圣石在 2 前缀 + 1 个前缀不能改变下，每次恰好保护 1 条前缀不变、重骰另 1 条前缀
    let divSession = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 33 })
    divSession.state.rarity = 'rare'
    divSession.state.prefixes = [
      mkAffix('dp1', 'prefix', { rolledValues: [20], valueRanges: [{ min: 10, max: 90 }] }),
      mkAffix('dp2', 'prefix', { rolledValues: [30], valueRanges: [{ min: 10, max: 90 }] })
    ]
    divSession = executeManualBenchCraft(cnDataset, divSession, 'bench:lock-1-prefix').session
    const divRes = executeManualCurrency(cnDataset, divSession, 'currency:divine').session
    const p1Unchanged = divRes.state.prefixes[0].rolledValues[0] === 20
    const p2Unchanged = divRes.state.prefixes[1].rolledValues[0] === 30
    assert.equal(p1Unchanged !== p2Unchanged, true, '1锁前 + 2可变前缀用神圣石应恰好保护其中 1 条、改变另 1 条')

    // 4. 仅 1 条非破裂前缀 + 1 个前缀不能改变：混沌石/花园重铸/加密混沌 100% 保住该前缀；剥离石与加密崇高石 100% 只移除后缀锁本身
    const realPrefixMod = cnDataset.modifiers.find((m) => m.affixType === 'prefix' && m.source === 'natural' && modifierMatchesBase(m, wand, { kind: 'normal' }) && m.tiers.length > 0)
    assert.ok(realPrefixMod)
    let oneLocked = createManualSession(cnDataset, { baseId: wand.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 55 })
    oneLocked.state.rarity = 'rare'
    const anchorPrefix = rolledAffix(realPrefixMod, realPrefixMod.tiers[0], createSeededRng(5))
    oneLocked.state.prefixes = [anchorPrefix]
    oneLocked = executeManualBenchCraft(cnDataset, oneLocked, 'bench:lock-1-prefix').session

    const chaosed = executeManualCurrency(cnDataset, oneLocked, 'currency:chaos').session
    assert.equal(chaosed.state.prefixes.some((a) => a.modifierId === anchorPrefix.modifierId && a.tierId === anchorPrefix.tierId), true, '1前缀+1锁前用混沌石必保该前缀')

    const fireHarvest = listManualHarvestCrafts(cnDataset, oneLocked).items.find((c) => c.effectKind === 'reforge_tag' && c.params?.tag === 'fire')
    const harvested = executeManualHarvestCraft(cnDataset, oneLocked, fireHarvest.id).session
    assert.equal(harvested.state.prefixes.some((a) => a.modifierId === anchorPrefix.modifierId && a.tierId === anchorPrefix.tierId), true, '1前缀+1锁前用花园重铸必保该前缀')

    const veiledChaos = executeManualVeiledCraft(cnDataset, oneLocked, 'veiled:chaos').session
    assert.equal(veiledChaos.state.prefixes.some((a) => a.modifierId === anchorPrefix.modifierId && a.tierId === anchorPrefix.tierId), true, '1前缀+1锁前用加密混沌必保该前缀')

    const veiledEx = executeManualVeiledCraft(cnDataset, oneLocked, 'veiled:exalted')
    assert.equal(veiledEx.event.removedModifier.modifierId, 'bench-meta:lock-1-prefix', '1前缀+1锁前用加密崇高只能移除后缀上的锁本身')
    assert.equal(veiledEx.session.state.prefixes.some((a) => a.modifierId === anchorPrefix.modifierId), true)

    const annulled = executeManualCurrency(cnDataset, oneLocked, 'currency:annulment').session
    assert.equal(annulled.state.prefixes.length, 1)
    assert.equal(annulled.state.suffixes.length, 0)

    // 5. 统御宝珠遵守 1 个前缀不能改变（1 条可升阶塑界前缀 + 1锁前 + 1 条塑界后缀 -> 100% 移除后缀并升阶前缀）
    const helmet = cnDataset.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('influenced'))
    const infVariant = { kind: 'influenced', influences: ['shaper'] }
    const shaperMods = cnDataset.modifiers.filter((m) => m.influences.includes('shaper') && modifierMatchesBase(m, helmet, infVariant))
    const upgPre = shaperMods.find((m) => m.affixType === 'prefix' && m.tiers.some((t) => t.tier === 1 && t.weight === 0) && m.tiers.some((t) => t.tier === 2 && t.weight > 0))
    const sacSuf = shaperMods.find((m) => m.affixType === 'suffix' && m.groupId !== upgPre.groupId && m.tiers.some((t) => t.weight > 0))
    let domSession = createManualSession(cnDataset, { baseId: helmet.id, itemLevel: 100, variant: infVariant, seed: 77 })
    domSession.state.rarity = 'rare'
    domSession.state.prefixes = [rolledAffix(upgPre, upgPre.tiers.find((t) => t.tier === 2), createSeededRng(1), { source: 'shaper' })]
    domSession.state.suffixes = [rolledAffix(sacSuf, sacSuf.tiers.find((t) => t.weight > 0), createSeededRng(2), { source: 'shaper' })]
    domSession = executeManualBenchCraft(cnDataset, domSession, 'bench:lock-1-prefix').session
    assert.equal(dominancePairs(cnDataset, domSession).length, 1)
    const domOut = executeManualInfluenceCraft(cnDataset, domSession, 'influence:orb-of-dominance')
    assert.equal(domOut.event.removedModifier.modifierId, sacSuf.id)
    assert.equal(domOut.event.upgradedTo.modifierId, upgPre.id)

    // 6. itemClipboardBridge 双语导入/导出 1/2 个前/后缀不能改变往返
    const exportedCn = exportSessionToItemText(multiSessionForClipboard(cnDataset, wand, 'bench:lock-2-prefixes'), null, { dataset: cnDataset })
    assert.match(exportedCn, /\{crafted\}2 个前缀不能改变/)
    const parsedCn = parseClipboardToManualSession(cnDataset, exportedCn)
    assert.equal(parsedCn.session.state.meta.lockedPrefixCount, 2)
    assert.equal(parsedCn.session.state.meta.prefixesLocked, false)

    const enWand = enDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const exportedEn = exportSessionToItemText(multiSessionForClipboard(enDataset, enWand, 'bench:lock-1-suffix'), null, { dataset: enDataset })
    assert.match(exportedEn, /\{crafted\}1 Suffix Modifier cannot be changed/)
    const parsedEn = parseClipboardToManualSession(enDataset, exportedEn)
    assert.equal(parsedEn.session.state.meta.lockedSuffixCount, 1)
    assert.equal(parsedEn.session.state.meta.suffixesLocked, false)
  })

  test('M2: 3.30.0 荒野鬃毛母兽在满 3 后缀 + 空前缀时等权 1/3 产出 1锁后 / 2锁后 / 全锁后', () => {
    const helmet = cnDataset.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('normal'))
    const sufMods = cnDataset.modifiers.filter((m) => m.affixType === 'suffix' && m.source === 'natural' && modifierMatchesBase(m, helmet, { kind: 'normal' }) && m.tiers.length > 0)
    const distinctSuf = []
    const usedGroups = new Set()
    for (const mod of sufMods) {
      if (!usedGroups.has(mod.groupId)) {
        usedGroups.add(mod.groupId)
        distinctSuf.push(mod)
        if (distinctSuf.length === 3) break
      }
    }
    assert.equal(distinctSuf.length, 3)

    const baseSession = createManualSession(cnDataset, { baseId: helmet.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 100 })
    baseSession.state.rarity = 'rare'
    baseSession.state.prefixes = []
    baseSession.state.suffixes = distinctSuf.map((m, idx) => rolledAffix(m, m.tiers[0], createSeededRng(idx + 1)))

    const counts = {
      'bench-meta:lock-1-suffix': 0,
      'bench-meta:lock-2-suffixes': 0,
      'bench-meta:lock-suffixes': 0
    }
    const N = 900
    for (let s = 1; s <= N; s += 1) {
      const cur = structuredClone(baseSession)
      cur.rngState = (Math.imul(s, 0x9e3779b1) >>> 0) || 1
      const res = executeManualBeastcraft(cnDataset, cur, 'add-random-meta')
      assert.equal(res.session.state.prefixes.length, 1)
      const modId = res.session.state.prefixes[0].modifierId
      assert.ok(Object.hasOwn(counts, modId), `意外的前缀元工艺 ${modId}`)
      counts[modId] += 1
    }
    for (const [id, count] of Object.entries(counts)) {
      assert.ok(Math.abs(count / N - 1 / 3) < 0.05, `${id} 命中比例应接近 1/3，实际 ${(count / N).toFixed(4)}`)
    }
  })

  test('M5: 大地狼首领/大地山猫首领严格先按野兽等级与对侧元工艺添加新词缀，再移除对侧词缀', () => {
    const miniDataset = {
      bases: [{
        id: 'base:wolf', name: 'Caster Wand', itemClass: 'Wand', modifierProfileId: 'WolfWand',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'weapon', socketLimit: 3, baseStats: [], implicitModifiers: [], tags: ['wand'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [
        {
          id: 'm:heavy-attack-p', goalId: 'g:heavy-attack-p', familyId: 'f:heavy-attack-p', modifierProfileId: 'WolfWand', groupId: 'g_atk_p',
          name: 'HeavyAttackPrefix', affixType: 'prefix', source: 'natural', tags: ['attack'], displayTags: [{ id: 'attack', label: '攻击' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [{ id: 't:atk-p', tier: 1, name: 'T1', requiredLevel: 1, weight: 50000, text: '+100 攻击点伤', values: [] }]
        },
        {
          id: 'm:gem-p', goalId: 'g:gem-p', familyId: 'f:gem-p', modifierProfileId: 'WolfWand', groupId: 'g_gem_p',
          name: 'PlusOneGem', affixType: 'prefix', source: 'natural', tags: ['caster', 'gem'], displayTags: [{ id: 'gem', label: '宝石' }],
          spawnTags: ['wand'], requiredTags: [], itemClasses: ['Wand'], influences: [],
          tiers: [
            { id: 't:gem-high', tier: 1, name: 'T1', requiredLevel: 82, weight: 50, text: '+1 所有法术技能石', values: [] },
            { id: 't:gem-low', tier: 2, name: 'T2', requiredLevel: 68, weight: 50, text: '+1 低阶技能石', values: [] }
          ]
        }
      ]
    }
    // 后缀仅有“无法骰出攻击词缀”1 条词缀：若错误地先删后缀再加前缀，则 99.8% 会骰出 HeavyAttackPrefix；
    // M5 先加后删下必须 100% 阻断攻击前缀（且受 beastLevel=70 限制只出 T2），随后移除该唯一后缀并清空 cannotRollAttack
    let baseSession = createManualSession(miniDataset, { baseId: 'base:wolf', itemLevel: 86, variant: { kind: 'normal' }, seed: 1 })
    baseSession.state.rarity = 'rare'
    baseSession = executeManualBenchCraft(miniDataset, baseSession, 'bench:cannot-roll-attack').session
    for (let s = 1; s <= 50; s += 1) {
      const cur = structuredClone(baseSession)
      cur.rngState = (Math.imul(s, 0x9e3779b1) >>> 0) || 1
      const res = executeManualBeastcraft(miniDataset, cur, 'add-prefix-remove-suffix', { beastLevel: 70 })
      assert.equal(res.session.state.prefixes.length, 1)
      assert.equal(res.session.state.prefixes[0].modifierId, 'm:gem-p', '先加后删必须受后缀 cannotRollAttack 阻断攻击前缀')
      assert.equal(res.session.state.prefixes[0].tierId, 't:gem-low', '新增词缀必须遵守 beastLevel=70 上限')
      assert.equal(res.session.state.suffixes.length, 0, '添加后再移除唯一的无法攻击后缀')
      assert.equal(res.session.state.meta.cannotRollAttack, false, '移除后缀后应同步清空 cannotRollAttack')
    }
  })

  test('M6: foulbornTierFilter 精确截断公式（N=1..12）及秽生增幅/富豪/崇高石注册、执行与本地化', () => {
    const expectedTopK = {
      1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3,
      7: 4, 8: 5, 9: 5, 10: 6, 11: 6, 12: 7
    }
    for (let n = 1; n <= 12; n += 1) {
      const entries = Array.from({ length: n }, (_, idx) => ({
        modifier: { id: `mod:${n}` },
        tier: { id: `t:${n}:${idx + 1}`, tier: idx + 1 },
        weight: 100
      })).reverse()
      const filtered = foulbornTierFilter(entries)
      assert.equal(filtered.length, expectedTopK[n], `N=${n} 时秽生应保留最高 ${expectedTopK[n]} 阶`)
      assert.deepEqual(
        filtered.map((e) => e.tier.tier),
        Array.from({ length: expectedTopK[n] }, (_, idx) => idx + 1)
      )
    }

    assert.equal(FOULBORN_CURRENCY_CATALOG.length, 3)
    assert.equal(translateResourceName('Foulborn Orb of Augmentation'), '秽生增幅石')
    assert.equal(translateResourceName('Foulborn Regal Orb'), '秽生富豪石')
    assert.equal(translateResourceName('Foulborn Exalted Orb'), '秽生崇高石')

    // 构造 8 阶词缀（高阶权重低、低阶权重高），验证秽生增幅 -> 秽生富豪 -> 秽生崇高绝不产出被剔除的 T6..T8
    const make8Tiers = (prefix) => Array.from({ length: 8 }, (_, idx) => ({
      id: `${prefix}:t${idx + 1}`, tier: idx + 1, name: `T${idx + 1}`, requiredLevel: 1,
      weight: idx >= 5 ? 10000 : 100, text: `${prefix} tier ${idx + 1}`, values: []
    }))
    const foulDataset = {
      bases: [{
        id: 'base:foul', name: 'Foul Ring', itemClass: 'Ring', modifierProfileId: 'FoulRing',
        requiredLevel: 1, requirements: { level: 1, strength: 0, dexterity: 0, intelligence: 0 },
        qualityType: 'none', socketLimit: 0, baseStats: [], implicitModifiers: [], tags: ['ring'],
        maxAffixes: { prefix: 3, suffix: 3 }, allowedVariants: ['normal']
      }],
      modifiers: [
        {
          id: 'm:fp1', goalId: 'g:fp1', familyId: 'f:fp1', modifierProfileId: 'FoulRing', groupId: 'gfp1',
          name: 'FP1', affixType: 'prefix', source: 'natural', tags: ['life'], displayTags: [],
          spawnTags: ['ring'], requiredTags: [], itemClasses: ['Ring'], influences: [], tiers: make8Tiers('fp1')
        },
        {
          id: 'm:fs1', goalId: 'g:fs1', familyId: 'f:fs1', modifierProfileId: 'FoulRing', groupId: 'gfs1',
          name: 'FS1', affixType: 'suffix', source: 'natural', tags: ['fire'], displayTags: [],
          spawnTags: ['ring'], requiredTags: [], itemClasses: ['Ring'], influences: [], tiers: make8Tiers('fs1')
        },
        {
          id: 'm:fs2', goalId: 'g:fs2', familyId: 'f:fs2', modifierProfileId: 'FoulRing', groupId: 'gfs2',
          name: 'FS2', affixType: 'suffix', source: 'natural', tags: ['cold'], displayTags: [],
          spawnTags: ['ring'], requiredTags: [], itemClasses: ['Ring'], influences: [], tiers: make8Tiers('fs2')
        }
      ]
    }

    for (let s = 1; s <= 60; s += 1) {
      let session = createManualSession(foulDataset, { baseId: 'base:foul', itemLevel: 86, variant: { kind: 'normal' }, seed: s })
      session.state.rarity = 'magic'
      const aug = executeManualCurrency(foulDataset, session, 'currency:foulborn-augmentation')
      assert.deepEqual(aug.event.costs, [{ resourceId: 'currency:foulborn-augmentation', resourceName: '秽生增幅石', amount: 1 }])
      const reg = executeManualCurrency(foulDataset, aug.session, 'currency:foulborn-regal')
      assert.equal(reg.session.state.rarity, 'rare')
      assert.deepEqual(reg.event.costs, [{ resourceId: 'currency:foulborn-regal', resourceName: '秽生富豪石', amount: 1 }])
      const ex = executeManualCurrency(foulDataset, reg.session, 'currency:foulborn-exalted')
      assert.deepEqual(ex.event.costs, [{ resourceId: 'currency:foulborn-exalted', resourceName: '秽生崇高石', amount: 1 }])

      const allRolled = [...ex.session.state.prefixes, ...ex.session.state.suffixes]
      assert.equal(allRolled.length, 3)
      for (const affix of allRolled) {
        const tierNum = Number(affix.tierName.replace('T', ''))
        assert.ok(tierNum >= 1 && tierNum <= 5, `8 阶词缀秽生保留前 5 阶，绝不可出现 ${affix.tierName}`)
      }
    }
  })

  test('M7: 雕刻化石严格限定 4 种腐化精华（排除 3.30 哀恸精华与诡计精华）且做装赛季基线为 3.30.0 / S31', () => {
    assert.equal(CRAFTING_SEASON_BASELINE.patch, '3.30.0')
    assert.equal(CRAFTING_SEASON_BASELINE.season, 'S31')
    assert.equal(CRAFTING_SEASON_BASELINE.league, 'Covens of Umbra')
    // 保留历史导出兼容
    assert.ok(SEASON_BASELINE && S30_SKILL_SENTINELS.length > 0 && S30_UNIQUE_SENTINELS.length > 0)

    const allowedIds = new Set(['Essence_of_Hysteria', 'Essence_of_Insanity', 'Essence_of_Horror', 'Essence_of_Delirium'])
    // 挑选在快照中同时拥有 4 腐化精华及 3.30 哀恸/诡计精华词缀的底材验证
    for (const ds of [cnDataset, enDataset]) {
      const targetBase = ds.bases.find((b) =>
        b.itemClass === 'Helmet'
        && b.allowedVariants.includes('normal')
        && ds.modifiers.some((m) => m.source === 'essence' && modifierMatchesBase(m, b, { kind: 'normal' }) && m.tiers.some((t) => t.sourceItem?.id === 'Essence_of_Desolation' || t.sourceItem?.id === 'Essence_of_Trickery'))
      ) ?? ds.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('normal'))
      assert.ok(targetBase)
      let rare = createManualSession(ds, { baseId: targetBase.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 330 })
      rare = executeManualCurrency(ds, rare, 'currency:alchemy').session
      const seenSources = new Set()
      for (let s = 1; s <= 120; s += 1) {
        const cur = structuredClone(rare)
        cur.rngState = (Math.imul(s, 0x9e3779b1) >>> 0) || 1
        const res = executeManualFossils(ds, cur, { sockets: 1, fossilIds: ['glyphic'] })
        const essAffixes = [...res.session.state.prefixes, ...res.session.state.suffixes].filter((a) => a.source === 'essence')
        assert.equal(essAffixes.length, 1)
        assert.ok(allowedIds.has(essAffixes[0].sourceItemId), `雕刻化石不得产出非四腐化精华: ${essAffixes[0].sourceItemId}`)
        seenSources.add(essAffixes[0].sourceItemId)
      }
      assert.equal(seenSources.size, 4, '多次雕刻化石应覆盖全部 4 种腐化精华')
    }
  })
})

function multiSessionForClipboard(dataset, base, benchId) {
  let s = createManualSession(dataset, { baseId: base.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 88 })
  s.state.rarity = 'rare'
  s = executeManualBenchCraft(dataset, s, benchId).session
  return s
}
