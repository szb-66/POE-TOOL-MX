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
  })

  test('CraftPlannerView 在国际服模式下隐藏国服 POEDB 在线更新按钮', async () => {
    const viewSource = await readFile(new URL('../src/domains/crafting/CraftPlannerView.vue', import.meta.url), 'utf8')
    assert.match(viewSource, /currentServer\.id === 'international'/)
    assert.match(viewSource, /v-if="isInternational"[^>]*>内置离线快照/)
    assert.match(viewSource, /<template v-else>[\s\S]*更新 POEDB 数据/)
  })
})
