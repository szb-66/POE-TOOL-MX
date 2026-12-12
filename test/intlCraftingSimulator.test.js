import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { getServer, serverContext } from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { buildQuickCommandIndex } from '../src/components/Layout/quickCommandIndex.js'
import { availableFeatureCatalog } from '../src/features/featureCatalog.js'
import { CraftingService } from '../electron/modules/crafting/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { translateTemplateWithValues } from '../electron/modules/crafting/manualLocalization.js'
import { affixCompactMeta, effectLines, rolledTextWithRanges } from '../src/domains/crafting/displayFormat.js'
import { affixText, sourceLabel } from '../src/domains/crafting/components/craftLabels.js'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const locEntry = (table, id, field, en, cn, tw = cn, extra = {}) => ({
  kind: table.includes('stat') ? 'stat' : 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en),
  ...extra
})

describe('国际服做装模拟能力开放与端到端适配', () => {
  test('serverMode 与快捷命令面板开放国际服做装模拟且 IPC 门禁放行手动作装通道', () => {
    const intl = serverContext('international')
    assert.equal(intl.capabilities['craft-planner'].available, true)
    assert.equal(intl.capabilities['craft-planner'].gameInputAvailable, false)
    assert.equal(intl.capabilities['craft-planner'].state, 'ready')

    const commands = buildQuickCommandIndex({
      catalog: availableFeatureCatalog(),
      capabilities: intl.capabilities,
      serverId: 'international'
    })
    assert.ok(commands.some((item) => item.id === 'feature:craft-planner' && item.route === '/craft-planner'))

    const allowedChannels = [
      'crafting-get-status',
      'crafting-list-categories',
      'crafting-search-bases',
      'crafting-search-modifier-catalog',
      'crafting-create-manual-session-v2',
      'crafting-import-clipboard-session',
      'crafting-export-manual-session-text',
      'crafting-dispose-manual-session',
      'crafting-get-manual-tab-catalog',
      'crafting-apply-manual-action',
      'crafting-preview-manual-action',
      'crafting-apply-manual-edit',
      'crafting-undo-manual-action-v2',
      'crafting-redo-manual-action-v2',
      'crafting-reset-manual-session-v2',
      'crafting-save-manual-snapshot',
      'crafting-restore-manual-snapshot',
      'crafting-delete-manual-snapshot',
      'crafting-list-awakener-donor-candidates-v2'
    ]
    for (const channel of allowedChannels) {
      assert.equal(serverChannelFailure(intl, channel), null, `${channel} 应在国际服放行`)
    }
    assert.equal(serverChannelFailure(intl, 'puzzle-analyze').code, 'SERVER_FEATURE_UNAVAILABLE')
    assert.equal(serverChannelFailure(intl, 'execute-python').code, 'SERVER_FEATURE_UNAVAILABLE')
  })

  test('国际服底材目录过滤药剂，词缀速查支持中英别名搜索，全工艺链路可正常执行与导出', async (t) => {
    const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'intl-crafting-service-'))
    t.after(async () => {
      await rm(storageRoot, { recursive: true, force: true })
    })

    const service = new CraftingService({
      storageRoot,
      server: getServer('international'),
      protocol: { handle() {} },
      net: {}
    })
    t.after(() => service.cleanup())

    const status = await service.initialize()
    assert.equal(status.server, 'international')
    assert.equal(status.locale, 'en')
    assert.equal(status.patch, '3.30.0')
    assert.equal(status.counts.bases, 996, '做装底材数量应排除不可模拟的药剂底材')
    assert.ok(service.repository.getDataset().bases.some((b) => b.name === 'Divine Life Flask'), '底层快照仍应保留药剂名称供汉化识别使用')

    const categories = service.repository.listCategories()
    assert.equal(categories.some((c) => c.name === '药剂'), false)
    const searchedBases = service.repository.searchBases({ query: 'Flask', pageSize: 50 })
    assert.equal(searchedBases.items.some((b) => /Flask$/i.test(b.itemClass)), false)

    const bodySearch = service.repository.searchBases({ query: 'Simple Robe', pageSize: 20 })
    const simpleRobe = bodySearch.items.find((b) => b.name === 'Simple Robe')
    assert.ok(simpleRobe)

    // 即使未开启受管汉化，词缀速查表也支持通过跨服别名用中文关键词搜索
    const catalogByZh = service.repository.searchModifierCatalog({
      baseId: simpleRobe.id,
      itemLevel: 86,
      query: '最大生命'
    })
    assert.ok(catalogByZh.totalFamilies > 0, '国际服未汉化模式下词缀速查应支持中文关键词匹配')

    // 完整手动作装流转：创建 -> 点金 -> 工艺台 -> 化石 -> 花园 -> 古灵 -> 加密 -> 导出 -> 导入往返
    let view = service.createManualSessionV2({ baseId: simpleRobe.id, itemLevel: 86, seed: 2026, activeTab: 'currency' })
    assert.ok(view.sessionId)
    assert.equal(view.base.name, 'Simple Robe')

    view = service.applyManualAction(view.sessionId, { domain: 'currency', actionId: 'currency:alchemy', activeTab: 'bench' })
    assert.equal(view.state.rarity, 'rare')
    assert.ok(view.tabCatalog.items.length > 0)

    const fossilRes = service.applyManualAction(view.sessionId, {
      domain: 'fossil',
      actionId: 'fossil:apply',
      payload: { sockets: 1, fossilIds: ['pristine'] },
      activeTab: 'harvest'
    })
    assert.equal(fossilRes.state.rarity, 'rare')
    const fireHarvest = fossilRes.tabCatalog.items.find((entry) => entry.effectKind === 'reforge_tag' && entry.params?.tag === 'fire' && entry.canApply)
    assert.ok(fireHarvest)

    view = service.applyManualAction(view.sessionId, { domain: 'harvest', actionId: fireHarvest.id, activeTab: 'eldritch' })
    const lesserEmber = view.tabCatalog.items.find((entry) => entry.id === 'eldritch:lesser-eldritch-ember' && entry.canApply)
    assert.ok(lesserEmber)
    view = service.applyManualAction(view.sessionId, { domain: 'eldritch', actionId: lesserEmber.id, activeTab: 'currency' })
    assert.ok(view.state.eldritchImplicits.exarch)

    const exported = service.exportManualSessionText(view.sessionId)
    assert.match(exported.text, /Item Class: Body Armours/)
    assert.match(exported.text, /Simple Robe/)
    const reimported = service.importClipboardSession(exported.text)
    assert.equal(reimported.baseId, simpleRobe.id)
    assert.equal(reimported.diagnostics.unmappedCount, 0)
    assert.ok(reimported.diagnostics.matchedCount >= 1)

    // 药剂 Ctrl+C 导入应给出清晰提示而非生成残缺 6 词缀底材
    const flaskText = [
      'Item Class: Life Flasks',
      'Rarity: Magic',
      'Divine Life Flask',
      '--------',
      'Item Level: 84'
    ].join('\n')
    assert.throws(() => service.importClipboardSession(flaskText), /不支持.*药剂/)
  })

  test('国际服受管汉化启用时支持中文底材/词缀速查、汉化装备 Ctrl+C 导入并保持英文导出', async (t) => {
    const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'intl-crafting-loc-'))
    t.after(async () => {
      await rm(storageRoot, { recursive: true, force: true })
    })

    const entries = [
      locEntry('baseitemtypes', 'Metadata/Items/Armours/BodyArmours/BodyInt1', 'Name', 'Simple Robe', '简易之袍', '簡易之袍'),
      locEntry('item_stat_descriptions', 'stat:life', 'Text', '+{0} to maximum Life', '+{0} 最大生命', '+{0} 最大生命', { stats: { ids: ['base_maximum_life'] } }),
      locEntry('item_stat_descriptions', 'stat:fire_res', 'Text', '+{0}% to Fire Resistance', '+{0}% 火焰抗性', '+{0}% 火焰抗性', { stats: { ids: ['base_fire_damage_resistance_%'] } })
    ]
    const runtime = new LocalizationRuntime({
      serverId: 'international',
      entries: () => entries,
      revision: () => 'r-intl-craft'
    })

    const service = new CraftingService({
      storageRoot,
      server: getServer('international'),
      localizationRuntime: runtime,
      protocol: { handle() {} },
      net: {}
    })
    t.after(() => service.cleanup())
    await service.initialize()

    const bases = service.repository.searchBases({ query: '简易之袍', pageSize: 10 })
    assert.equal(bases.items.length, 1)
    assert.equal(bases.items[0].name, 'Simple Robe')
    assert.equal(bases.items[0].displayName, '简易之袍')

    const simpleRobe = bases.items[0]
    const catalog = service.repository.searchModifierCatalog({
      baseId: simpleRobe.id,
      itemLevel: 86,
      query: '最大生命'
    })
    const lifeFamily = catalog.groups.find((g) => g.id === 'base')?.prefix?.find((f) => f.tiers.some((tier) => /to maximum Life/i.test(tier.text)))
    assert.ok(lifeFamily, '汉化模式下词缀速查应返回匹配的中文显示词缀')
    assert.ok(lifeFamily.tiers.some((tier) => /^\+\(\d+—\d+\) 最大生命$/.test(tier.displayText)))

    const localizedClipboardText = [
      '物品类别: 胸甲',
      '稀有度: 稀有',
      '幻影之甲',
      '简易之袍',
      '--------',
      '能量护盾: 36',
      '--------',
      '物品等级: 86',
      '--------',
      '+95 最大生命',
      '+42% 火焰抗性'
    ].join('\n')

    const imported = service.importClipboardSession(localizedClipboardText, { seed: 777 })
    assert.equal(imported.baseId, simpleRobe.id)
    assert.equal(imported.base.name, 'Simple Robe')
    assert.equal(imported.base.displayName, '简易之袍')
    assert.equal(imported.diagnostics.matchedCount, 2)
    assert.equal(imported.diagnostics.unmappedCount, 0)

    const exported = service.exportManualSessionText(imported.sessionId)
    assert.match(exported.text, /^Item Class: Body Armours/m)
    assert.match(exported.text, /^Simple Robe$/m)
    assert.match(exported.text, /\+95 to maximum Life/)
    assert.match(exported.text, /\+42% to Fire Resistance/)

    // 导入后当前装备视图（state 与 computedStats.catalyst）词缀与基础属性应全部展示中文
    const importedAffixes = [...imported.state.prefixes, ...imported.state.suffixes]
    assert.equal(importedAffixes.length, 2)
    assert.ok(importedAffixes.some((a) => a.displayText === '+95 最大生命'))
    assert.ok(importedAffixes.some((a) => a.displayText === '+42% 火焰抗性'))
    assert.ok(importedAffixes.every((a) => /[\u3400-\u9fff]/u.test(a.displayText)))
    const catalystAffixes = [...imported.computedStats.catalyst.prefixes, ...imported.computedStats.catalyst.suffixes]
    assert.ok(catalystAffixes.some((a) => a.displayText === '+95 最大生命'))
    assert.ok(catalystAffixes.some((a) => a.displayText === '+42% 火焰抗性'))
    assert.equal(imported.diagnostics.baseDisplayName, '简易之袍')
    assert.match(imported.event.summary, /简易之袍/)
  })

  test('国际服已启用汉化时模拟做装全链路（底材隐式/显式/古灵/工艺台/精华/花园/加密/预见/历史/词缀池）均展示中文，未启用时保持英文', async (t) => {
    const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'intl-crafting-cn-display-'))
    t.after(async () => {
      await rm(storageRoot, { recursive: true, force: true })
    })

    const hasZh = (value) => /[\u3400-\u9fff]/u.test(String(value || ''))
    const entries = [
      locEntry('baseitemtypes', 'Metadata/Items/Armours/BodyArmours/BodyInt1', 'Name', 'Simple Robe', '简易之袍', '簡易之袍'),
      locEntry('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/Claws/Claw1', 'Name', 'Nailed Fist', '拳钉', '拳釘'),
      locEntry('mods', 'ModVigorous', 'Name', 'Vigorous', '活力的', '活力的'),
      locEntry('item_stat_descriptions', 'stat:life', 'Text', '+{0} to maximum Life', '+{0} 最大生命', '+{0} 最大生命', {
        stats: { ids: ['base_maximum_life'], variants: [{ condition: '1|#', handlers: '' }] }
      }),
      locEntry('item_stat_descriptions', 'stat:avoid_freeze', 'variant:0', '{0}% chance to Avoid being Frozen', '{0}% 几率避免冰冻', '{0}% 機率避免冰凍', {
        stats: {
          ids: ['base_avoid_freeze_%'],
          variants: [
            { condition: '1|99', handlers: '' },
            { condition: '100|#', handlers: '' }
          ]
        }
      })
    ]

    let activeRevision = 'r-intl-full-cn'
    let activeStatus = { mode: 'simplified', mappingState: 'active' }
    const runtime = new LocalizationRuntime({
      serverId: 'international',
      entries: () => (activeRevision ? entries : []),
      revision: () => activeRevision,
      status: () => activeStatus
    })

    const service = new CraftingService({
      storageRoot,
      server: getServer('international'),
      localizationRuntime: runtime,
      protocol: { handle() {} },
      net: {}
    })
    t.after(() => service.cleanup())
    await service.initialize()

    const simpleRobe = service.repository.searchBases({ query: '简易之袍', pageSize: 10 }).items[0]
    assert.ok(simpleRobe)

    // 1. 词缀速查表：family.displayName、tier.displayText、tier.displayName、displayTags 均为中文
    const catalog = service.repository.searchModifierCatalog({ baseId: simpleRobe.id, itemLevel: 86 })
    const baseGroup = catalog.groups.find((g) => g.id === 'base')
    assert.ok(baseGroup.prefix.length > 0 && baseGroup.suffix.length > 0)
    const zhPrefixFamilies = baseGroup.prefix.filter((f) => hasZh(f.displayName))
    assert.ok(zhPrefixFamilies.length / baseGroup.prefix.length >= 0.95, `前缀家族中文覆盖率应 >= 95%，实际 ${zhPrefixFamilies.length}/${baseGroup.prefix.length}`)
    const lifeFamily = baseGroup.prefix.find((f) => f.tiers.some((tier) => /\+\(\d+—\d+\) to maximum Life/i.test(tier.text)))
    assert.ok(lifeFamily)
    assert.ok(hasZh(lifeFamily.displayName), `家族名应为中文，实际：${lifeFamily.displayName}`)
    assert.ok(lifeFamily.displayTags.every((tag) => hasZh(tag.label)), '词缀标签应为中文')
    assert.ok(lifeFamily.tiers.every((tier) => hasZh(tier.displayText)), '词缀阶级文本应为中文')
    // 验证 in-range 探测不会因 987600 超出 1|99 条件上限而丢失翻译
    assert.equal(service.repository.displayText('(20—25)% chance to Avoid being Frozen'), '(20—25)% 几率避免冰冻')
    // 验证 T 级前缀拆解翻译（T1 Vigorous -> T1 活力的）
    assert.equal(service.repository.displayTierName('T1 Vigorous'), 'T1 活力的')

    // 2. 底材固有词缀与面板属性标签中文展示
    const nailedFist = service.repository.searchBases({ query: '拳钉', pageSize: 10 }).items[0]
    assert.ok(nailedFist)
    const clawView = service.createManualSessionV2({ baseId: nailedFist.id, itemLevel: 86, seed: 101, activeTab: 'currency' })
    assert.equal(clawView.base.displayName, '拳钉')
    assert.ok(hasZh(clawView.state.baseImplicits[0].displayText), `基底隐式应为中文，实际：${clawView.state.baseImplicits[0].displayText}`)
    assert.ok(hasZh(clawView.computedStats.catalyst.baseImplicits[0].displayText))
    assert.ok(clawView.computedStats.stats.some((s) => s.label === '物理伤害'))
    assert.ok(clawView.computedStats.stats.some((s) => s.label === '攻击暴击率'))

    // 3. 点金、工艺台、精华、花园、古灵、加密揭露、希内科拉预见预览与历史账单全链路中文展示
    let view = service.createManualSessionV2({ baseId: simpleRobe.id, itemLevel: 86, seed: 2026, activeTab: 'currency' })
    assert.match(view.event.summary, /简易之袍/)

    view = service.applyManualAction(view.sessionId, { domain: 'currency', actionId: 'currency:alchemy', activeTab: 'bench' })
    const allAffixes = [...view.state.prefixes, ...view.state.suffixes]
    assert.ok(allAffixes.length >= 4)
    assert.ok(allAffixes.every((a) => hasZh(a.displayText)), `点金显式词缀应为中文：${JSON.stringify(allAffixes.map((a) => a.displayText))}`)
    assert.ok([...view.computedStats.catalyst.prefixes, ...view.computedStats.catalyst.suffixes].every((a) => hasZh(a.displayText)))
    assert.ok(allAffixes.every((a) => !a.displayTags?.length || a.displayTags.every((tag) => hasZh(tag.label))))
    // 原始英文 rolledText 仍保留，确保导出兼容
    assert.ok(allAffixes.every((a) => /[A-Za-z]/.test(a.rolledText)))

    // 工艺台目录（通过 activeTab 返回）
    const benchModifier = view.tabCatalog.items.find((item) => item.kind === 'modifier' && item.canApply)
    assert.ok(benchModifier)
    assert.ok(hasZh(benchModifier.displayEffect), `工艺台效果应为中文：${benchModifier.displayEffect}`)
    assert.ok(hasZh(benchModifier.displayName), `工艺台名称应为中文：${benchModifier.displayName}`)
    assert.ok(benchModifier.cost.every((c) => hasZh(c.resourceName)), `工艺台消耗通货应为中文：${JSON.stringify(benchModifier.cost)}`)

    // 精华目录（通过 getManualTabCatalog 按需拉取）
    const essenceTab = service.getManualTabCatalog(view.sessionId, 'essence')
    const greedEssence = essenceTab.tabCatalog.items.find((item) => item.id === 'Deafening_Essence_of_Greed')
    assert.ok(greedEssence)
    assert.equal(greedEssence.displayName, '贪婪之破空精华')
    assert.ok(hasZh(greedEssence.guaranteedModifier.displayText), `精华保证词缀应为中文：${greedEssence.guaranteedModifier.displayText}`)
    assert.match(greedEssence.description, /最大生命/)
    assert.equal(greedEssence.cost[0].resourceName, '贪婪之破空精华')

    // 应用精华后历史与账单中文化
    view = service.applyManualAction(view.sessionId, { domain: 'essence', actionId: 'Deafening_Essence_of_Greed', activeTab: 'harvest' })
    const essenceAffix = [...view.state.prefixes, ...view.state.suffixes].find((a) => a.source === 'essence')
    assert.ok(essenceAffix)
    assert.ok(hasZh(essenceAffix.displayText))
    assert.equal(essenceAffix.displaySourceItemName, '贪婪之破空精华')
    assert.equal(sourceLabel(essenceAffix), '精华 · 贪婪之破空精华')
    assert.ok(view.costTotals.some((c) => c.resourceName === '贪婪之破空精华'))

    // 花园目录中文展示
    const fireHarvest = view.tabCatalog.items.find((entry) => entry.effectKind === 'reforge_tag' && entry.params?.tag === 'fire' && entry.canApply)
    assert.ok(fireHarvest)
    assert.ok(hasZh(fireHarvest.displayName), `花园配方名应为中文：${fireHarvest.displayName}`)
    assert.ok(fireHarvest.cost.every((c) => hasZh(c.resourceName)), `花园命能名应为中文：${JSON.stringify(fireHarvest.cost)}`)

    // 古灵隐式中文展示
    view = service.applyManualAction(view.sessionId, { domain: 'eldritch', actionId: 'eldritch:lesser-eldritch-ember', activeTab: 'veiled' })
    assert.ok(view.state.eldritchImplicits.exarch)
    assert.ok(hasZh(view.state.eldritchImplicits.exarch.displayText), `古灵隐式应为中文：${view.state.eldritchImplicits.exarch.displayText}`)
    assert.ok(hasZh(view.computedStats.catalyst.eldritchImplicits.exarch.displayText))

    // 加密三选一揭露选项中文展示
    view = service.applyManualAction(view.sessionId, { domain: 'veiled', actionId: 'veiled:chaos', activeTab: 'veiled' })
    view = service.applyManualAction(view.sessionId, { domain: 'veiled', actionId: 'veiled:open-unveil', activeTab: 'veiled' })
    assert.equal(view.tabCatalog.options.length, 3)
    assert.ok(view.tabCatalog.options.every((opt) => hasZh(opt.displayText)), `揭露选项应为中文：${JSON.stringify(view.tabCatalog.options.map((o) => o.displayText))}`)
    view = service.applyManualAction(view.sessionId, {
      domain: 'veiled',
      actionId: 'veiled:select-option',
      payload: { modifierId: view.tabCatalog.options[0].modifierId, tierId: view.tabCatalog.options[0].tierId },
      activeTab: 'currency'
    })
    assert.ok(hasZh(view.historySummary.at(-1).selectedModifier.displayText))

    // 希内科拉之锁预见预览中文展示
    view = service.applyManualAction(view.sessionId, { domain: 'currency', actionId: 'currency:hinekora-lock', activeTab: 'currency' })
    const previewRes = service.previewManualAction(view.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    assert.equal(previewRes.ok, true)
    const previewAffixes = [...previewRes.preview.state.prefixes, ...previewRes.preview.state.suffixes]
    assert.ok(previewAffixes.length > 0 && previewAffixes.every((a) => hasZh(a.displayText)))
    assert.ok([...previewRes.preview.computedStats.catalyst.prefixes, ...previewRes.preview.computedStats.catalyst.suffixes].every((a) => hasZh(a.displayText)))

    // 导出仍保持标准英文 PoB/游戏格式
    const exported = service.exportManualSessionText(view.sessionId)
    assert.match(exported.text, /^Item Class: Body Armours/m)
    assert.match(exported.text, /^Simple Robe$/m)
    assert.equal(/[\u3400-\u9fff]/u.test(exported.text), false, '国际服导出文本应保持规范英文以兼容 PoB')

    // 4. 关闭国际服汉化后应回退为英文展示（不得错误显示中文）
    activeRevision = ''
    activeStatus = { mode: null, mappingState: 'none' }
    const unlocView = service.createManualSessionV2({ baseId: simpleRobe.id, itemLevel: 86, seed: 303, activeTab: 'bench' })
    const unlocAlch = service.applyManualAction(unlocView.sessionId, { domain: 'currency', actionId: 'currency:alchemy', activeTab: 'bench' })
    assert.equal(unlocAlch.base.displayName, 'Simple Robe')
    assert.ok([...unlocAlch.state.prefixes, ...unlocAlch.state.suffixes].every((a) => !hasZh(a.displayText || a.rolledText)))
    assert.ok([...unlocAlch.computedStats.catalyst.prefixes, ...unlocAlch.computedStats.catalyst.suffixes].every((a) => !hasZh(a.displayText)))
    const unlocBenchMod = unlocAlch.tabCatalog.items.find((item) => item.kind === 'modifier')
    assert.ok(unlocBenchMod && !unlocBenchMod.displayEffect && !hasZh(unlocBenchMod.effect))

    // 5. 繁体模式无本地简体词库时也应启用中文词缀展示回退
    activeStatus = { mode: 'traditional', mappingState: 'none' }
    const twView = service.applyManualAction(unlocView.sessionId, { domain: 'currency', actionId: 'currency:chaos', activeTab: 'essence' })
    assert.ok([...twView.state.prefixes, ...twView.state.suffixes].every((a) => hasZh(a.displayText)))
  })

  test('跨服模板数值安全替换与前端展示辅助函数正确优先读取中文化字段', () => {
    assert.equal(translateTemplateWithValues('+95 to maximum Life', '+# 最大生命'), '+95 最大生命')
    assert.equal(translateTemplateWithValues('+(106—115) to maximum Life', '+# 最大生命'), '+(106—115) 最大生命')
    assert.equal(translateTemplateWithValues('-2 to Total Mana Cost of Skills', '非引导技能的总魔力消耗 +#'), '非引导技能的总魔力消耗 -2')
    assert.equal(translateTemplateWithValues('Adds (1—2) to (3—4) Cold Damage', '附加 # - # 基础冰霜伤害'), '附加 (1—2) - (3—4) 基础冰霜伤害')
    assert.equal(translateTemplateWithValues('+# to maximum Life', '+# 最大生命'), '+# 最大生命')
    // 占位符数量不匹配时安全拒绝替换，避免数值错位
    assert.equal(translateTemplateWithValues('10% chance to gain a Frenzy Charge when Hit', '被击中时有 #% 的几率获得 # 个狂怒球'), null)

    const localizedAffix = {
      text: '+(90—99) to maximum Life',
      rolledText: '+95 to maximum Life',
      displayText: '+95 最大生命',
      tierName: 'T1 Vigorous',
      displayTierName: 'T1 活力的',
      name: 'Vigorous',
      displayName: '活力的',
      rolledValues: [95],
      valueRanges: [{ min: 90, max: 99 }]
    }
    assert.equal(affixText(localizedAffix), '+95 最大生命')
    assert.deepEqual(effectLines(localizedAffix), ['+95 最大生命'])
    assert.equal(rolledTextWithRanges(localizedAffix), '+95(90-99) 最大生命')
    assert.equal(affixCompactMeta(localizedAffix), 'T1 活力的 · [90-99]')
  })

  test('CraftPlannerView 在国际服模式下隐藏国服 POEDB 在线更新按钮', async () => {
    const viewSource = await readFile(new URL('../src/domains/crafting/CraftPlannerView.vue', import.meta.url), 'utf8')
    assert.match(viewSource, /currentServer\.id === 'international'/)
    assert.match(viewSource, /v-if="isInternational"[^>]*>内置离线快照/)
    assert.match(viewSource, /<template v-else>[\s\S]*更新 POEDB 数据/)
  })
})
