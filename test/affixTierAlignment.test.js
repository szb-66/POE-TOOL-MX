import test from 'node:test'
import assert from 'node:assert/strict'
import { CraftingDataRepository } from '../electron/modules/crafting/dataRepository.js'
import { matchAffixes } from '../electron/modules/item/matcher.js'
import {
  affixConditionItemLevelRequirement,
  affixGroupItemLevelRequirement,
  affixTierItemLevelLabel,
  applyAffixTierVariant,
  detectAffixGroupProfileMismatches,
  extractAffixTierValuePreview,
  formatAffixScopeLabel,
  inferAffixGroupPreferredProfiles,
  normalizeAffixCondition,
  normalizeAffixGroup,
  remapAffixMinTierForTiers
} from '../shared/affixConfig.js'
import { getServer } from '../shared/serverMode.js'

test('星团珠宝每秒生命再生（国服与国际服）按大/中型（3阶）与小型（5阶）精确对齐编年史且保留完整 profileIds', async () => {
  const cnRepo = new CraftingDataRepository()
  await cnRepo.initialize()
  const cnResult = await cnRepo.searchAffixSuggestions({ query: '增加的小天赋还获得：每秒再生', limit: 20 })
  assert.equal(cnResult.items.length, 2)

  const largeMed = cnResult.items.find((item) => item.profileIds?.includes('Medium_Cluster_Jewel'))
  const small = cnResult.items.find((item) => item.profileIds?.includes('Small_Cluster_Jewel'))
  assert.ok(largeMed, '应包含大型/中型星团变体')
  assert.ok(small, '应包含小型星团变体')
  assert.deepEqual(largeMed.profileIds, ['Large_Cluster_Jewel', 'Medium_Cluster_Jewel'])
  assert.deepEqual(small.profileIds, ['Small_Cluster_Jewel'])
  assert.equal(largeMed.variantCount, 2)
  assert.equal(small.variantCount, 2)

  assert.deepEqual(
    largeMed.tiers.map((t) => [t.tier, t.requiredLevel, extractAffixTierValuePreview(t.text)]),
    [
      [1, 84, '0.2%'],
      [2, 68, '0.15%'],
      [3, 1, '0.1%']
    ]
  )
  assert.deepEqual(
    small.tiers.map((t) => [t.tier, t.requiredLevel, extractAffixTierValuePreview(t.text)]),
    [
      [1, 84, '0.3%'],
      [2, 78, '0.25%'],
      [3, 73, '0.2%'],
      [4, 68, '0.15%'],
      [5, 1, '0.1%']
    ]
  )

  const intlRepo = new CraftingDataRepository({ server: getServer('international') })
  await intlRepo.initialize()
  const intlResult = await intlRepo.searchAffixSuggestions({
    query: 'Added Small Passive Skills also grant: Regenerate',
    limit: 20
  })
  const intlMed = intlResult.items.find((item) => item.profileIds?.includes('Medium_Cluster_Jewel'))
  const intlSmall = intlResult.items.find((item) => item.profileIds?.includes('Small_Cluster_Jewel'))
  assert.ok(intlMed && intlSmall)
  assert.deepEqual(intlMed.tiers.map((t) => [t.tier, t.requiredLevel]), [[1, 84], [2, 68], [3, 1]])
  assert.deepEqual(intlSmall.tiers.map((t) => [t.tier, t.requiredLevel]), [[1, 84], [2, 78], [3, 73], [4, 68], [5, 1]])
})

test('preferredProfileIds 上下文感知：中型星团组搜「每秒再生」置顶大/中型 3 阶，跨装备同模板词缀亦按部位优先排序', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()

  const medRes = await repo.searchAffixSuggestions({
    query: '每秒再生',
    limit: 10,
    preferredProfileIds: ['Medium_Cluster_Jewel']
  })
  assert.ok(medRes.items.length > 0)
  const medLifeRegenIdx = medRes.items.findIndex(
    (item) => item.displayName === '增加的小天赋还获得：每秒再生 #% 生命' && item.profileIds.includes('Medium_Cluster_Jewel')
  )
  assert.ok(medLifeRegenIdx >= 0 && medLifeRegenIdx < 4, '大/中型星团每秒再生应排在前列')
  assert.equal(medRes.items[medLifeRegenIdx].matchesContext, true)
  assert.deepEqual(medRes.items[medLifeRegenIdx].tiers.map((t) => t.requiredLevel), [84, 68, 1])

  const medExact = await repo.searchAffixSuggestions({
    query: '增加的小天赋还获得：每秒再生',
    limit: 10,
    preferredProfileIds: ['Medium_Cluster_Jewel']
  })
  assert.equal(medExact.items[0].matchesContext, true)
  assert.deepEqual(medExact.items[0].profileIds, ['Large_Cluster_Jewel', 'Medium_Cluster_Jewel'])
  assert.equal(medExact.items[1].matchesContext, false)

  const smallExact = await repo.searchAffixSuggestions({
    query: '增加的小天赋还获得：每秒再生',
    limit: 10,
    preferredProfileIds: ['Small_Cluster_Jewel']
  })
  assert.equal(smallExact.items[0].matchesContext, true)
  assert.deepEqual(smallExact.items[0].profileIds, ['Small_Cluster_Jewel'])
  assert.deepEqual(smallExact.items[0].tiers.map((t) => t.requiredLevel), [84, 78, 73, 68, 1])

  // 代表性跨装备同模板词缀：手套敏捷（T1 85, 10阶）vs 戒指敏捷（T1 82, 9阶）
  const glovesDex = await repo.searchAffixSuggestions({
    query: '+# 敏捷',
    limit: 10,
    preferredProfileIds: ['Gloves_dex']
  })
  const firstGloves = glovesDex.items.find((item) => item.effectPattern === '+# 敏捷' && item.source === 'natural')
  assert.ok(firstGloves?.matchesContext)
  assert.equal(firstGloves.tiers[0].requiredLevel, 85)
  assert.equal(firstGloves.tiers.length, 10)

  const ringDex = await repo.searchAffixSuggestions({
    query: '+# 敏捷',
    limit: 10,
    preferredProfileIds: ['Rings']
  })
  const firstRing = ringDex.items.find((item) => item.effectPattern === '+# 敏捷' && item.source === 'natural')
  assert.ok(firstRing?.matchesContext)
  assert.equal(firstRing.tiers[0].requiredLevel, 82)
  assert.equal(firstRing.tiers.length, 9)
})

test('全量目录剔除与可洗阶混排的 weight=0 尊崇/旧版阶，且所有非精华词缀均从 T1 连续编号', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()
  const { rows } = await repo._getAffixSuggestionsRows()

  // 1. 裂界手套快速攻击：剔除 weight=0 尊崇 92 后，可洗阶为 T1(82)/T2(75)/T3(68)
  const fasterAttacks = rows.find(
    (row) => row.source === 'elder'
      && row.profileIds.includes('Gloves_str')
      && row.effectPattern.includes('快速攻击（辅）')
  )
  assert.ok(fasterAttacks, '应包含裂界手套快速攻击词缀')
  assert.deepEqual(
    fasterAttacks.tiers.map((t) => [t.tier, t.requiredLevel]),
    [[1, 82], [2, 75], [3, 68]]
  )

  // 2. 地心胸甲承受物理伤害：剔除 weight=0 旧版 T3 后为 T1(60)/T2(30)/T3(1)
  const delvePhys = rows.find(
    (row) => row.source === 'delve'
      && row.profileIds.includes('Body_Armours_str')
      && row.effectPattern.includes('被击中时承受')
  )
  assert.ok(delvePhys, '应包含地心胸甲承受物理伤害词缀')
  assert.deepEqual(
    delvePhys.tiers.map((t) => [t.tier, t.requiredLevel]),
    [[1, 60], [2, 30], [3, 1]]
  )

  // 3. 全量所有非精华行均从 T1 起步且连续 1..N
  const broken = rows.filter((row) => {
    if (row.source === 'essence' || !row.tiers.length) return false
    return row.tiers.some((tier, idx) => tier.tier !== idx + 1)
  })
  assert.deepEqual(broken, [], '不应存在非 T1 起始或断档的非精华阶表')
})

test('复现实机中型星团组混入小型星团 5 阶表：自动检测错配、一键对齐并保证洗词匹配与物等校验完全一致', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()

  const regenSmall = (await repo.searchAffixSuggestions({ query: '增加的小天赋还获得：每秒再生', limit: 10 })).items
    .find((item) => item.profileIds.includes('Small_Cluster_Jewel'))
  const disciple = (await repo.searchAffixSuggestions({ query: '门徒', limit: 10 })).items[0]
  const heraldMinion = (await repo.searchAffixSuggestions({ query: '你受捷影响时，召唤生物', limit: 10 })).items[0]
  assert.ok(regenSmall && disciple && heraldMinion)

  // 模拟旧版已保存预设（未存 profileIds，且用户按编年史 68 物等在小型 5 阶表里选了 T4(68)）
  const group = normalizeAffixGroup({
    id: 'group_med_cluster',
    name: '中型星团洗词',
    selectedAffixes: [
      {
        id: 'cond_regen',
        kind: 'catalog',
        keyword: regenSmall.displayName,
        displayName: regenSmall.displayName,
        effectPattern: regenSmall.effectPattern,
        affixType: regenSmall.affixType,
        source: regenSmall.source,
        sourceLabel: regenSmall.sourceLabel,
        profileId: 'Small_Cluster_Jewel',
        applicableLabel: regenSmall.applicableLabel,
        minTier: 4, // 0.15% (ilvl 68) on Small Cluster
        tiers: regenSmall.tiers
      },
      {
        id: 'cond_disciple',
        kind: 'catalog',
        keyword: disciple.displayName,
        displayName: disciple.displayName,
        effectPattern: disciple.effectPattern,
        affixType: disciple.affixType,
        source: disciple.source,
        sourceLabel: disciple.sourceLabel,
        profileId: disciple.profileId,
        applicableLabel: disciple.applicableLabel,
        minTier: null,
        tiers: disciple.tiers
      },
      {
        id: 'cond_herald',
        kind: 'catalog',
        keyword: heraldMinion.displayName,
        displayName: heraldMinion.displayName,
        effectPattern: heraldMinion.effectPattern,
        affixType: heraldMinion.affixType,
        source: heraldMinion.source,
        sourceLabel: heraldMinion.sourceLabel,
        profileId: heraldMinion.profileId,
        applicableLabel: heraldMinion.applicableLabel,
        minTier: 2,
        tiers: heraldMinion.tiers
      }
    ],
    selectedCount: 2
  })

  // 通过 resolveCrossServerConditionsWithVariants 水合 profileIds 与多底材阶表变体
  const resolved = await repo.resolveCrossServerConditionsWithVariants({
    affixConditions: group.selectedAffixes
  })
  const hydratedGroup = normalizeAffixGroup({
    ...group,
    selectedAffixes: resolved.affixConditions
  })
  const variantsMap = Object.fromEntries(
    hydratedGroup.selectedAffixes.map((cond, idx) => [cond.id, resolved.affixTierVariants[idx] || []])
  )

  assert.equal(variantsMap.cond_regen.length, 2)
  assert.deepEqual(inferAffixGroupPreferredProfiles(hydratedGroup, variantsMap), ['Medium_Cluster_Jewel'])

  // 应精确检测出 cond_regen 为跨底材阶表错配
  const mismatches = detectAffixGroupProfileMismatches(hydratedGroup, variantsMap)
  assert.equal(mismatches.length, 1)
  assert.equal(mismatches[0].conditionId, 'cond_regen')
  assert.equal(mismatches[0].currentLabel, '小型星团')
  assert.equal(mismatches[0].anchorLabel, '中型星团')
  assert.equal(mismatches[0].targetLabel, '大型星团 / 中型星团')
  assert.equal(mismatches[0].targetTierCount, 3)

  // 一键对齐：Small T4(68 · 0.15%) 按精确文案映射为 Medium T2(68 · 0.15%)
  const alignedRegen = applyAffixTierVariant(hydratedGroup.selectedAffixes[0], mismatches[0].targetVariant)
  assert.equal(alignedRegen.minTier, 2)
  assert.equal(affixTierItemLevelLabel(alignedRegen, alignedRegen.minTier), '最低 T2 (68)')
  assert.deepEqual(affixConditionItemLevelRequirement(alignedRegen), { level: 68, hasUnknown: false, effective: true })
  assert.deepEqual(alignedRegen.profileIds, ['Large_Cluster_Jewel', 'Medium_Cluster_Jewel'])

  // 若原先选的是 Small T2(78 · 0.25%)，对齐到 Medium 应保持最低 T2(68 · 0.15%) 且物等从 78 降回 68
  const fromSmallT2 = applyAffixTierVariant(
    { ...hydratedGroup.selectedAffixes[0], minTier: 2 },
    mismatches[0].targetVariant
  )
  assert.equal(fromSmallT2.minTier, 2)
  assert.equal(affixTierItemLevelLabel(fromSmallT2, fromSmallT2.minTier), '最低 T2 (68)')

  // 对齐后再次检测无错配
  const alignedGroup = normalizeAffixGroup({
    ...hydratedGroup,
    selectedAffixes: [alignedRegen, hydratedGroup.selectedAffixes[1], hydratedGroup.selectedAffixes[2]]
  })
  assert.deepEqual(detectAffixGroupProfileMismatches(alignedGroup, variantsMap), [])
  assert.equal(affixGroupItemLevelRequirement(alignedGroup).level, 68)

  // 实机洗词判定验证：中型星团上 0.1% 是 T3（不应命中），0.15% 是 T2（应命中），0.2% 是 T1（应命中）
  const singleGroup = [{ requiredAffixes: [alignedRegen], selectedAffixes: [], selectedCount: 1 }]
  assert.equal(
    matchAffixes({ modifiers: [{ text: '增加的小天赋还获得：每秒再生 0.1% 生命', tier: 3 }] }, singleGroup).isMatch,
    false
  )
  assert.equal(
    matchAffixes({ modifiers: [{ text: '增加的小天赋还获得：每秒再生 0.15% 生命', tier: 2 }] }, singleGroup).isMatch,
    true
  )
  assert.equal(
    matchAffixes({ modifiers: [{ text: '增加的小天赋还获得：每秒再生 0.2% 生命', tier: 1 }] }, singleGroup).isMatch,
    true
  )
})

test('旧预设含尊崇 weight=0 错位阶表时，resolveCrossServerConditionsWithVariants 自动修正阶表并重映射 minTier', async () => {
  const repo = new CraftingDataRepository()
  await repo.initialize()

  const staleElderCondition = normalizeAffixCondition({
    id: 'stale_elder_fa',
    kind: 'catalog',
    keyword: '攻击速度加快 #%\n镶嵌的宝石被 # 级 快速攻击（辅） 辅助',
    displayName: '攻击速度加快 #%\n镶嵌的宝石被 # 级 快速攻击（辅） 辅助',
    effectPattern: '攻击速度加快 #%\n镶嵌的宝石被 # 级 快速攻击（辅） 辅助',
    affixType: 'suffix',
    source: 'elder',
    sourceLabel: '裂界者',
    profileId: 'Gloves_str',
    applicableLabel: '护甲 / 手套 / 力量',
    minTier: 2, // 旧错位表里的 T2(82 · 20级)
    tiers: [
      { tier: 1, name: 'T1 尊崇裂界者之', requiredLevel: 92, text: '攻击速度加快 (13—14)%\n镶嵌的宝石被 25 级 快速攻击（辅） 辅助' },
      { tier: 2, name: 'T2 裂界之', requiredLevel: 82, text: '攻击速度加快 (13—14)%\n镶嵌的宝石被 20 级 快速攻击（辅） 辅助' },
      { tier: 3, name: 'T3 裂界之', requiredLevel: 75, text: '攻击速度加快 (10—12)%\n镶嵌的宝石被 18 级 快速攻击（辅） 辅助' },
      { tier: 4, name: 'T4 裂界之', requiredLevel: 68, text: '攻击速度加快 (7—9)%\n镶嵌的宝石被 16 级 快速攻击（辅） 辅助' }
    ]
  })

  const resolved = await repo.resolveCrossServerConditionsWithVariants({
    affixConditions: [staleElderCondition]
  })
  const fixed = resolved.affixConditions[0]
  assert.deepEqual(fixed.tiers.map((t) => [t.tier, t.requiredLevel]), [[1, 82], [2, 75], [3, 68]])
  assert.equal(fixed.minTier, 1, '原 20 级快速攻击(ilvl 82) 应自动映射为修正后的 T1')
})

test('辅助函数：数值预览提取、适用范围压缩标签与阶级重映射边界', () => {
  assert.equal(extractAffixTierValuePreview('增加的小天赋还获得：每秒再生 0.15% 生命'), '0.15%')
  assert.equal(extractAffixTierValuePreview('+(70—79) 最大生命'), '+(70—79)')
  assert.equal(extractAffixTierValuePreview('该装备附加 (22—29) - (45—52) 基础物理伤害'), '(22—29) / (45—52)')
  assert.equal(formatAffixScopeLabel({ profileIds: ['Large_Cluster_Jewel', 'Medium_Cluster_Jewel'] }), '大型星团 / 中型星团')
  assert.equal(formatAffixScopeLabel({ profileIds: ['Small_Cluster_Jewel'] }), '小型星团')
  assert.equal(formatAffixScopeLabel({ profileIds: ['Gloves_str', 'Gloves_dex', 'Gloves_int'] }), '手套')
  assert.equal(remapAffixMinTierForTiers([{ tier: 5, text: 'a' }], 5, [{ tier: 1, text: 'x' }, { tier: 2, text: 'y' }]), 2)
})
