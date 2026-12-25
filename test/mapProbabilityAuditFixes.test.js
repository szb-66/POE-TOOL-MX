import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { analyzeMapStatDistributions, analyzeMapFeasibility, selectReferencePool } from '../src/domains/map/mapFeasibility.js'
import { ATLAS_MAP_AFFIX_SUGGESTIONS } from '../src/data/mapAffixSuggestionsData.js'
import { HEIST_AFFIX_SUGGESTIONS } from '../src/data/heistAffixSuggestionsData.js'
import internationalMapData from '../src/data/internationalMapData.js'
import { expandMapAffixTermForMatching } from '../shared/crossServerMapAffix.js'

const cnCatalog = JSON.parse(readFileSync(new URL('../src/data/mapFeasibilityData.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../src/data/internationalMapFeasibilityData.json', import.meta.url), 'utf8'))

function shapeLine(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\(-([\d.]+)[—–-]-([\d.]+)\)/g, '-($1—$2)')
    .replace(/(\d+(?:\.\d+)?)\(\d+(?:\.\d+)?\s*[—–-]\s*\d+(?:\.\d+)?\)/g, '$1')
    .replace(/\(?\d+(?:\.\d+)?(?:\s*[—–-]\s*\d+(?:\.\d+)?)?\)?/g, '#')
}

function matchLine(line, term) {
  if (!term) return false
  if (!term.includes('#')) return line.includes(term)
  return shapeLine(line) === shapeLine(term)
}

test('P0-1: 国服 3.30 离线快照与国际服共有词缀池 0 差异，保留国服海图池且双服下拉候选项 100% 命中', () => {
  assert.equal(cnCatalog.gameVersion, '3.30')
  assert.ok(String(cnCatalog.sourceGameVersion).startsWith('3.30.'))
  assert.equal(intlCatalog.gameVersion, '3.30')
  assert.equal(cnCatalog.coverage.atlas.conditionalAffixes.length, 61)
  assert.equal(intlCatalog.coverage.atlas.conditionalAffixes.length, 61)

  // 国服与国际服 6 个共有池的词缀 ID / 侧 / 互斥组 / 等级 / stats / 权重 / 标签 0 差异
  for (const intlPool of intlCatalog.pools) {
    const cnPool = cnCatalog.pools.find(p => p.id === intlPool.id)
    assert.ok(cnPool, `缺少池 ${intlPool.id}`)
    assert.equal(cnPool.mods.length, intlPool.mods.length, `${intlPool.id} 条数不一致`)
    const cnById = new Map(cnPool.mods.map(m => [m.id, m]))
    for (const im of intlPool.mods) {
      const cm = cnById.get(im.id)
      assert.ok(cm, `国服 ${intlPool.id} 缺失词缀 ${im.id}`)
      for (const field of ['side', 'groups', 'level', 'stats', 'spawnWeights', 'generationWeights', 'addsTags']) {
        assert.deepEqual(cm[field], im[field], `${intlPool.id}/${im.id}.${field} 不一致`)
      }
    }
  }

  // 国服专有保留：航海海图池（81 条）与说明
  const chartPool = cnCatalog.pools.find(p => p.id === 'DeepwaterChart')
  assert.ok(chartPool && chartPool.mods.length === 81)
  assert.ok(Array.isArray(cnCatalog.serverNotes) && cnCatalog.serverNotes.length >= 2)

  // 双服全部下拉候选项 100% 命中对应服离线目录（含 3.30 新增 9 条后缀与“冻结”词缀）
  for (const [label, suggestions, catalog, kind] of [
    ['CN atlas', ATLAS_MAP_AFFIX_SUGGESTIONS, cnCatalog, 'atlas'],
    ['CN heist', HEIST_AFFIX_SUGGESTIONS, cnCatalog, 'heist'],
    ['INTL atlas', internationalMapData.atlas, intlCatalog, 'atlas'],
    ['INTL heist', internationalMapData.heist, intlCatalog, 'heist']
  ]) {
    const lines = catalog.pools.filter(p => p.kind === kind).flatMap(p => p.mods.flatMap(m => m.lines))
    const unmatched = suggestions.filter(entry => {
      const expanded = expandMapAffixTermForMatching(entry.value, kind)
      return !lines.some(line => expanded.some(term => matchLine(line, term)))
    }).map(e => e.value)
    assert.deepEqual(unmatched, [], `${label} 存在失配候选词缀`)
  }

  // 国服 3.30 T17 物品稀有度与契约蓝图数值校正（对比 3.30 20 万次独立 MC 真值）
  const cnT17 = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'cn',
    catalog: cnCatalog,
    referenceTier: 'uber',
    profile: { match: { mandatoryStats: { rarity: { enabled: true, value: 140 } } } }
  })
  const t17Rarity = cnT17.stats.find(s => s.key === 'rarity')
  assert.equal(t17Rarity.max, 309)
  assert.ok(t17Rarity.greenUntil >= 88 && t17Rarity.greenUntil <= 94, `greenUntil=${t17Rarity.greenUntil}`)
  assert.ok(t17Rarity.yellowUntil >= 136 && t17Rarity.yellowUntil <= 144, `yellowUntil=${t17Rarity.yellowUntil}`)
  assert.ok(t17Rarity.currentProbability >= 0.085 && t17Rarity.currentProbability <= 0.12, `P(rarity>=140)=${t17Rarity.currentProbability}`)

  const cnHeist = analyzeMapStatDistributions({
    kind: 'heist',
    serverId: 'cn',
    catalog: cnCatalog,
    profile: { match: {} }
  })
  assert.equal(cnHeist.stats.some(s => s.key === 'quantity'), false)
  const heistRarity = cnHeist.stats.find(s => s.key === 'rarity')
  assert.equal(heistRarity.max, 124)
  assert.ok(heistRarity.greenUntil >= 68 && heistRarity.greenUntil <= 72)
  assert.ok(heistRarity.yellowUntil >= 88 && heistRarity.yellowUntil <= 92)
})

test('P0-2: 配置黑名单后单属性与综合单次概率口径严格统一，极端黑名单触发重要度采样不坍塌', () => {
  const tenBlacklist = [
    'Monsters reflect #% of Elemental Damage',
    'Monsters reflect #% of Physical Damage',
    'Players cannot Regenerate Life, Mana or Energy Shield',
    'Players have #% less Recovery Rate of Life and Energy Shield',
    'Monsters cannot be Leeched from',
    'Players have (-12—-9)% to all maximum Resistances',
    'Players are Cursed with Temporal Chains',
    'Players are Cursed with Vulnerability',
    'Players are Cursed with Elemental Weakness',
    'Players are Cursed with Enfeeblement'
  ]
  const res = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'top',
    profile: {
      match: {
        blacklist: tenBlacklist,
        mandatoryStats: { atlasDrops: { enabled: true, value: 65 } }
      }
    }
  })
  const drops = res.stats.find(s => s.key === 'atlasDrops')
  assert.equal(res.hasAffixFilter, true)
  // 仅设 1 条数值条件且无白名单时，单属性右侧单次洗出概率必须与顶部综合单次严格相等
  assert.ok(Math.abs(drops.currentProbability - res.overall.passProbability) < 1e-12)
  assert.ok(Math.abs(drops.currentProbability - drops.affixPassRate * drops.conditionalProbability) < 1e-12)
  assert.ok(drops.conditionalProbability > drops.currentProbability)

  // 极端黑名单（无必出词缀）触发重要度采样，保持分布平滑不坍塌
  const heavyBlacklist = intlCatalog.pools.find(p => p.id === 'Maps_top_tier').mods.slice(0, 45).map(m => m.lines[0])
  const heavy = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'top',
    profile: {
      match: {
        blacklist: heavyBlacklist,
        mandatoryStats: { atlasDrops: { enabled: true, value: 50 } }
      }
    }
  })
  const heavyDrops = heavy.stats.find(s => s.key === 'atlasDrops')
  assert.equal(heavy.usedImportanceSampling, true)
  assert.ok(heavy.overall.affixPassRate > 0.01 && heavy.overall.affixPassRate < 0.08)
  assert.ok(heavyDrops.greenUntil >= 45 && heavyDrops.yellowUntil >= heavyDrops.greenUntil)
  assert.ok(Math.abs(heavyDrops.currentProbability - heavy.overall.passProbability) < 1e-12)
})

test('P0-3 (闭式解析校验): 重要度采样精确还原 4/5/6 词贝叶斯后验与 atLeast 非对称词缀权重', () => {
  // 构造最小可解析合成池：
  // 4 条前缀（每条 +10 atlasDrops，各 w=100）+ 4 条后缀：
  //   - S_high: 必出规则 A，w=40，+50 rarity，+10 atlasDrops
  //   - S_low:  必出规则 B，w=10，+0 rarity，+10 atlasDrops
  //   - S_fill1..S_fill4: 填充后缀，各 w=200，+0 rarity，+10 atlasDrops
  // 强制 samples=500 令朴素命中数远低于 400，从而触发精确子集 DP 重要度采样。
  const mkMod = (id, side, weight, rarity = 0, atlasDrops = 10) => ({
    id,
    side,
    groups: [id],
    level: 1,
    lines: [id],
    stats: [
      { id: 'map_drop_scaling_+%', min: atlasDrops, max: atlasDrops },
      ...(rarity ? [{ id: 'map_item_drop_rarity_+%', min: rarity, max: rarity }] : [])
    ],
    spawnWeights: [{ tag: 'top_tier_map', weight }, { tag: 'default', weight }],
    generationWeights: [],
    addsTags: []
  })
  const mods = [
    mkMod('P1', 'prefix', 200),
    mkMod('P2', 'prefix', 200),
    mkMod('P3', 'prefix', 200),
    mkMod('P4', 'prefix', 200),
    mkMod('S_HIGH', 'suffix', 40, 50),
    mkMod('S_LOW', 'suffix', 10, 0),
    mkMod('SF1', 'suffix', 200),
    mkMod('SF2', 'suffix', 200),
    mkMod('SF3', 'suffix', 200),
    mkMod('SF4', 'suffix', 200)
  ]
  const syntheticCatalog = {
    gameVersion: '3.30',
    pools: [{ id: 'Maps_top_tier', kind: 'atlas', maxLevel: 100, prefixLimit: 3, suffixLimit: 3, counts: [4, 5, 6], complete: true, mods }],
    coverage: { atlas: { complete: true } }
  }

  // 用精确枚举（所有合法无序子集概率求和）计算闭式真值：
  const p0 = { 4: 8 / 12, 5: 3 / 12, 6: 1 / 12 }
  function exactSolve(checkSet) {
    let totalValid = 0
    let totalHighRarity = 0
    let totalSixtyDrops = 0
    for (const n of [4, 5, 6]) {
      const subsets = []
      const choose = (start, cur, p, s) => {
        if (cur.length === n) { subsets.push([...cur]); return }
        for (let i = start; i < mods.length; i++) {
          const m = mods[i]
          if (m.side === 'prefix' && p >= 3) continue
          if (m.side === 'suffix' && s >= 3) continue
          cur.push(m)
          choose(i + 1, cur, p + (m.side === 'prefix' ? 1 : 0), s + (m.side === 'suffix' ? 1 : 0))
          cur.pop()
        }
      }
      choose(0, [], 0, 0)
      for (const set of subsets) {
        // 精确排列 DP 求 p(set | n)
        const dp = new Float64Array(1 << n)
        dp[0] = 1
        for (let mask = 0; mask < (1 << n) - 1; mask++) {
          if (!dp[mask]) continue
          let pUsed = 0, sUsed = 0
          const used = new Set()
          for (let k = 0; k < n; k++) if (mask & (1 << k)) {
            used.add(set[k].id)
            if (set[k].side === 'prefix') pUsed++; else sUsed++
          }
          let totalW = 0
          for (const m of mods) {
            if (used.has(m.id)) continue
            if (m.side === 'prefix' && pUsed >= 3) continue
            if (m.side === 'suffix' && sUsed >= 3) continue
            totalW += m.spawnWeights[0].weight
          }
          for (let k = 0; k < n; k++) if (!(mask & (1 << k))) {
            const m = set[k]
            if (m.side === 'prefix' && pUsed >= 3) continue
            if (m.side === 'suffix' && sUsed >= 3) continue
            dp[mask | (1 << k)] += dp[mask] * (m.spawnWeights[0].weight / totalW)
          }
        }
        const prob = p0[n] * dp[(1 << n) - 1]
        if (checkSet(set)) {
          totalValid += prob
          if (set.some(m => m.id === 'S_HIGH')) totalHighRarity += prob
          if (n === 6) totalSixtyDrops += prob
        }
      }
    }
    return {
      affixPassRate: totalValid,
      condHighRarity: totalHighRarity / totalValid,
      condSixtyDrops: totalSixtyDrops / totalValid
    }
  }

  const exactAtLeast = exactSolve(set => set.some(m => m.id === 'S_HIGH' || m.id === 'S_LOW'))
  const estAtLeast = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: syntheticCatalog,
    referenceTier: 'top',
    samples: 1500,
    profile: {
      match: {
        requiredMods: ['S_HIGH', 'S_LOW'],
        requiredMode: 'atLeast',
        requiredCount: 1,
        mandatoryStats: { rarity: { enabled: true, value: 50 }, atlasDrops: { enabled: true, value: 60 } }
      }
    }
  })
  assert.equal(estAtLeast.usedImportanceSampling, true)
  const rarityStat = estAtLeast.stats.find(s => s.key === 'rarity')
  const dropsStat = estAtLeast.stats.find(s => s.key === 'atlasDrops')
  assert.ok(Math.abs(estAtLeast.overall.affixPassRate - exactAtLeast.affixPassRate) < 0.008, `affixPass est=${estAtLeast.overall.affixPassRate} exact=${exactAtLeast.affixPassRate}`)
  // S_HIGH 权重为 S_LOW 的 4 倍，真实条件概率约 80%+（旧等权洗牌会错误偏向 ~50%）
  assert.ok(Math.abs(rarityStat.conditionalProbability - exactAtLeast.condHighRarity) < 0.03, `condHighRarity est=${rarityStat.conditionalProbability} exact=${exactAtLeast.condHighRarity}`)
  // 6 词后验概率显著高于无条件先验 1/12=8.33%
  assert.ok(exactAtLeast.condSixtyDrops > 0.10)
  assert.ok(Math.abs(dropsStat.conditionalProbability - exactAtLeast.condSixtyDrops) < 0.025, `condSixtyDrops est=${dropsStat.conditionalProbability} exact=${exactAtLeast.condSixtyDrops}`)
})

test('P0-3 (3.30 实池大样本 MC 对照): 沙海幻境、双必出及 T17 非对称权重 atLeast 精度回归', () => {
  // 场景 1: 必出沙海幻境 + 异界掉落 >= 70（60万次 MC 真值: affixPass=1.6565%, cond=21.76%, 绿58/黄77）
  const mirage = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'top',
    profile: {
      match: {
        requiredMods: ['Area contains a Mirage'],
        mandatoryStats: { atlasDrops: { enabled: true, value: 70 } }
      }
    }
  })
  assert.equal(mirage.usedImportanceSampling, true)
  const mirageDrops = mirage.stats.find(s => s.key === 'atlasDrops')
  assert.ok(Math.abs(mirage.overall.affixPassRate - 0.016565) < 0.0025, `mirage affixPass=${mirage.overall.affixPassRate}`)
  assert.ok(Math.abs(mirageDrops.conditionalProbability - 0.2176) < 0.025, `mirage cond=${mirageDrops.conditionalProbability}`)
  assert.ok(mirageDrops.greenUntil >= 57 && mirageDrops.greenUntil <= 59)
  assert.ok(mirageDrops.yellowUntil >= 76 && mirageDrops.yellowUntil <= 79)

  // 场景 2: 必出沙海幻境 + 谵妄之镜 + 异界掉落 >= 70（200万次 MC 真值: affixPass=0.0278%, cond=25.90%）
  const both = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'top',
    profile: {
      match: {
        requiredMods: ['Area contains a Mirage', 'Area contains a Mirror of Delirium'],
        mandatoryStats: { atlasDrops: { enabled: true, value: 70 } }
      }
    }
  })
  assert.equal(both.usedImportanceSampling, true)
  const bothDrops = both.stats.find(s => s.key === 'atlasDrops')
  assert.ok(both.overall.affixPassRate > 0.0002 && both.overall.affixPassRate < 0.00036, `both affixPass=${both.overall.affixPassRate}`)
  assert.ok(Math.abs(bothDrops.conditionalProbability - 0.259) < 0.035, `both cond=${bothDrops.conditionalProbability}`)
  assert.ok(both.overall.passProbability > 0.00004 && both.overall.passProbability < 0.00011, `both overall=${both.overall.passProbability}`)

  // 场景 3: T17 + 4 黑名单 + atLeast 1（w=40 vs w=15）强制走重要度采样（30万次 MC 真值: cond=87.45%）
  const t17AtLeast = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'uber',
    samples: 3000,
    profile: {
      match: {
        blacklist: [
          'Players cannot Regenerate Life, Mana or Energy Shield',
          'Players have #% less Recovery Rate of Life and Energy Shield',
          'Monsters cannot be Leeched from',
          'Players have -20% to all maximum Resistances'
        ],
        requiredMods: ['Debuffs on Monsters expire 100% faster', 'Area contains the Viridian Wildwood'],
        requiredMode: 'atLeast',
        requiredCount: 1,
        mandatoryStats: { moreCurrency: { enabled: true, value: 60 } }
      }
    }
  })
  assert.equal(t17AtLeast.usedImportanceSampling, true)
  const curr = t17AtLeast.stats.find(s => s.key === 'moreCurrency')
  assert.ok(Math.abs(curr.conditionalProbability - 0.8745) < 0.03, `T17 atLeast cond=${curr.conditionalProbability}`)
})

test('P1-1: 崇高石补满冲基底（beforeBase）忠实模拟两阶段门控，不再高估含必出词缀概率', () => {
  // 40 万次真实两阶段 MC 真值: overall ≈ 1.51%（旧 forceSix 错估 2.07%–2.19%）
  const res = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'top',
    profile: {
      exalted: { enabled: true, timing: 'beforeBase' },
      match: {
        requiredMods: ['Area contains a Mirror of Delirium'],
        mandatoryStats: { atlasDrops: { enabled: true, value: 80 } }
      }
    }
  })
  assert.equal(res.forceSix, true)
  assert.ok(res.overall.passProbability >= 0.012 && res.overall.passProbability <= 0.0175, `beforeBase overall=${res.overall.passProbability}`)
  const drops = res.stats.find(s => s.key === 'atlasDrops')
  assert.ok(Math.abs(drops.currentProbability - res.overall.passProbability) < 1e-12)
})

test('P1-2: T17 多属性联合无解准确判不可达；极低概率统一返回 null 且格式化单调为 <0.01%', () => {
  const impossibleCombos = [
    { moreCurrency: { enabled: true, value: 150 }, moreThreads: { enabled: true, value: 150 } },
    { moreCurrency: { enabled: true, value: 200 }, moreMaps: { enabled: true, value: 150 } },
    { rarity: { enabled: true, value: 250 }, moreCurrency: { enabled: true, value: 150 } },
    { packSize: { enabled: true, value: 100 }, moreCurrency: { enabled: true, value: 100 } }
  ]
  for (const mandatoryStats of impossibleCombos) {
    const res = analyzeMapStatDistributions({
      kind: 'atlas',
      serverId: 'international',
      catalog: intlCatalog,
      referenceTier: 'uber',
      profile: { match: { mandatoryStats } }
    })
    assert.equal(res.possibleInReferenceTier, false, JSON.stringify(mandatoryStats))
  }

  // 可达但极稀有组合（审计报告实测例：8000 次朴素命中 0 次）：possibleInReferenceTier=true 且 overall.passProbability=null
  const ultraRare = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'uber',
    profile: {
      match: {
        mandatoryStats: {
          moreCurrency: { enabled: true, value: 180 },
          packSize: { enabled: true, value: 40 }
        }
      }
    }
  })
  assert.equal(ultraRare.possibleInReferenceTier, true)
  assert.equal(ultraRare.overall.passProbability, null)

  // UI 格式化不再将 0 渲染为 <0.1%
  const panelSource = readFileSync(new URL('../src/domains/map/components/MapStatProbabilityPanel.vue', import.meta.url), 'utf8')
  assert.equal(panelSource.includes("'<0.1%'"), false)
  assert.match(panelSource, /pct < 0\.01\) return '<0\.01%'/)
})

test('P1-3: T16.5 原始者地图参考复用 T17 词缀池、按 4/5/6 词抽样并屏蔽虚空忆境首领词缀', () => {
  const picked = selectReferencePool('atlas', intlCatalog, 'originator', {})
  assert.equal(picked.pool.id, 'Maps_uber_tier')
  assert.equal(picked.referenceTier, 'originator')

  // MapUberModSynthMiniboss 在 zana_influenced_map 下权重为 0，T16.5 中被屏蔽并提示仅 T17 可出
  const synthCheck = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'cn',
    catalog: cnCatalog,
    referenceTier: 'originator',
    profile: { match: { requiredMods: ['地图首领伴随着一个虚空忆境首领'] } }
  })
  assert.deepEqual(synthCheck.unmatchedRequiredMods, ['地图首领伴随着一个虚空忆境首领'])
  assert.equal(synthCheck.requiredOnlyInUber, true)

  // T16.5 4/5/6 词分布与 20 万次独立 MC 真值吻合，且显著低于 T17 固定 6 词
  const t165 = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'originator',
    profile: { match: { mandatoryStats: { moreCurrency: { enabled: true, value: 100 } } } }
  })
  const t17 = analyzeMapStatDistributions({
    kind: 'atlas',
    serverId: 'international',
    catalog: intlCatalog,
    referenceTier: 'uber',
    profile: { match: { mandatoryStats: { moreCurrency: { enabled: true, value: 100 } } } }
  })
  assert.equal(t165.forceSix, false)
  assert.equal(t17.forceSix, true)
  const drops165 = t165.stats.find(s => s.key === 'atlasDrops')
  const rarity165 = t165.stats.find(s => s.key === 'rarity')
  const pack165 = t165.stats.find(s => s.key === 'packSize')
  const drops17 = t17.stats.find(s => s.key === 'atlasDrops')
  assert.ok(drops165.greenUntil >= 58 && drops165.greenUntil <= 64 && drops165.greenUntil < drops17.greenUntil - 15)
  assert.ok(rarity165.greenUntil >= 64 && rarity165.greenUntil <= 71)
  assert.ok(pack165.greenUntil >= 23 && pack165.greenUntil <= 27)
  assert.ok(t165.overall.passProbability >= 0.011 && t165.overall.passProbability <= 0.019)
  assert.ok(t165.overall.passProbability < t17.overall.passProbability)

  // 端到端 analyzeMapFeasibility 透传 originator 参考阶
  const full = analyzeMapFeasibility({
    kind: 'atlas',
    serverId: 'cn',
    catalog: cnCatalog,
    referenceTier: 'originator',
    profile: { match: { mandatoryStats: { moreThreads: { enabled: true, value: 70 } } } }
  })
  assert.equal(full.distributions.referenceTier, 'originator')
  assert.ok(full.distributions.overall.passProbability >= 0.025 && full.distributions.overall.passProbability <= 0.04)
})
