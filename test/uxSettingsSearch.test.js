import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_SECTION_ANCHORS,
  SETTINGS_TAB_LABELS,
  resolveSettingsSectionTarget,
  searchSettingsItems
} from '../src/domains/settings/settingsSearchIndex.js'
import {
  CONFIGURATION_ACTIONS,
  collectBagConfigurationIssues,
  collectCombatConfigurationIssues,
  collectCraftingConfigurationIssues,
  collectMapConfigurationIssues,
  collectShopConfigurationIssues,
  suspectedCurrencyIssue
} from '../src/domains/configurationGuide/configurationIssues.js'

const source = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function extractAnchors(fileText) {
  return [...fileText.matchAll(/data-setting-section="([a-z0-9-]+)"/g)].map(match => match[1])
}

test('设置搜索索引结构完整、唯一且覆盖全部契约锚点', () => {
  assert.ok(SETTINGS_SEARCH_ITEMS.length >= 18)
  const seenIds = new Set()
  const indexedPairs = new Set()

  for (const item of SETTINGS_SEARCH_ITEMS) {
    assert.ok(item.id && !seenIds.has(item.id), `重复或空 id: ${item.id}`)
    seenIds.add(item.id)
    assert.ok(item.title.trim().length > 0)
    assert.ok(item.description.trim().length > 0)
    assert.equal(item.tabLabel, SETTINGS_TAB_LABELS[item.tab])
    assert.ok(SETTINGS_SECTION_ANCHORS[item.tab]?.includes(item.sectionId), `未知锚点: ${item.tab}/${item.sectionId}`)
    assert.ok(Array.isArray(item.keywords) && item.keywords.length > 0)
    indexedPairs.add(`${item.tab}:${item.sectionId}`)
  }

  for (const [tab, sections] of Object.entries(SETTINGS_SECTION_ANCHORS)) {
    for (const sectionId of sections) {
      assert.ok(indexedPairs.has(`${tab}:${sectionId}`), `搜索索引缺少 ${tab}:${sectionId}`)
    }
  }
})

test('设置搜索支持中文、英文、拼音简写与多词过滤并按相关度排序', () => {
  assert.deepEqual(searchSettingsItems(''), [])
  assert.deepEqual(searchSettingsItems('   '), [])

  const shortcutMatches = searchSettingsItems('快捷键')
  assert.equal(shortcutMatches[0]?.tab, 'general')
  assert.equal(shortcutMatches[0]?.sectionId, 'shortcuts')

  const pinyinMatches = searchSettingsItems('kjj')
  assert.equal(pinyinMatches[0]?.sectionId, 'shortcuts')

  const resetMatches = searchSettingsItems('重置')
  assert.equal(resetMatches[0]?.tab, 'system')
  assert.equal(resetMatches[0]?.sectionId, 'danger-zone')

  const logMatches = searchSettingsItems('Client.txt')
  assert.equal(logMatches[0]?.tab, 'system')
  assert.equal(logMatches[0]?.sectionId, 'client-logs')

  const onboardingMatches = searchSettingsItems('新手')
  assert.equal(onboardingMatches[0]?.tab, 'general')
  assert.equal(onboardingMatches[0]?.sectionId, 'server-mode')

  const currencyMatches = searchSettingsItems('改造石')
  assert.equal(currencyMatches[0]?.tab, 'automation')
  assert.equal(currencyMatches[0]?.sectionId, 'currency-positions')

  const multiTokenMatches = searchSettingsItems('系统 托盘')
  assert.equal(multiTokenMatches.length, 1)
  assert.equal(multiTokenMatches[0]?.sectionId, 'window-behavior')

  const limited = searchSettingsItems('设置', { limit: 3 })
  assert.ok(limited.length <= 3)

  assert.deepEqual(resolveSettingsSectionTarget('system', 'danger-zone'), { tab: 'system', sectionId: 'danger-zone' })
  assert.deepEqual(resolveSettingsSectionTarget('', 'onboarding'), null)
  assert.equal(resolveSettingsSectionTarget('general', 'not-exists'), null)
})

test('各设置面板与 SettingsView 完整声明所有约定 data-setting-section 锚点', () => {
  const expectedByFile = {
    '../src/domains/settings/panels/GeneralSettingsPanel.vue': [
      'appearance', 'account', 'shortcuts'
    ],
    '../src/domains/settings/panels/AutomationSettingsPanel.vue': [
      'item-positions', 'currency-positions', 'inventory-grid', 'timing'
    ],
    '../src/domains/settings/SettingsView.vue': [
      'interface-detection', 'stash-tabs', 'feedback', 'about'
    ],
    '../src/domains/settings/panels/OverlaySettingsPanel.vue': [
      'overlay-appearance'
    ],
    '../src/domains/settings/panels/SystemSettingsPanel.vue': [
      'updates', 'client-logs', 'window-behavior', 'dpi', 'config-transfer', 'danger-zone'
    ]
  }

  for (const [rel, expectedAnchors] of Object.entries(expectedByFile)) {
    const found = new Set(extractAnchors(source(rel)))
    for (const anchor of expectedAnchors) {
      assert.ok(found.has(anchor), `${rel} 缺少 data-setting-section="${anchor}"`)
    }
  }
})

test('SettingsView 移除顶栏红色重置按钮并接入设置搜索与 query 锚点定位高亮', () => {
  const settingsView = source('../src/domains/settings/SettingsView.vue')
  const lineCount = settingsView.split('\n').length
  assert.ok(lineCount <= 350, `SettingsView.vue 应保持 <= 350 行，当前 ${lineCount} 行`)

  assert.doesNotMatch(settingsView, /class="action-buttons"/)
  assert.doesNotMatch(settingsView, /<el-button[^>]*type="danger"[^>]*>[\s\S]*?重置所有设置/)
  assert.match(settingsView, /class="settings-search-box"/)
  assert.match(settingsView, /searchSettingsItems/)
  assert.match(settingsView, /route\.query\.section/)
  assert.match(settingsView, /focusSettingSection/)
  assert.match(settingsView, /is-section-highlighted/)
  assert.match(settingsView, /setting-section-pulse 2s/)
  assert.match(settingsView, /<SystemSettingsPanel[\s\S]*?@reset-all="handleReset"/)
  assert.match(settingsView, /resetApplicationSettings\(\{/)
})

test('区服选择由标题栏和设置搜索直接打开，通用面板无重复入口', () => {
  assert.doesNotMatch(source('../src/domains/settings/panels/GeneralSettingsPanel.vue'), /ServerModeSettings|新手引导/)
  assert.equal(searchSettingsItems('切服')[0]?.sectionId, 'server-mode')
  for (const file of ['../src/components/Layout/TitleBar.vue', '../src/domains/settings/SettingsView.vue']) {
    assert.match(source(file), /exile-open-onboarding/)
  }
})

test('SystemSettingsPanel 完成游戏日志联动玩家化、事件表默认折叠与底部危险操作隔离', () => {
  const system = source('../src/domains/settings/panels/SystemSettingsPanel.vue')
  assert.doesNotMatch(system, /Client\.txt 事件中心/)
  assert.match(system, /游戏日志联动（地图追踪与安全区自动暂停）/)
  assert.ok(searchSettingsItems('地图追踪').some(item => item.sectionId === 'client-logs'))
  assert.ok(searchSettingsItems('刷图计时').some(item => item.sectionId === 'client-logs'))
  assert.match(system, /<el-collapse\s+v-model="clientLogAdvancedPanels"/)
  assert.match(system, /const clientLogAdvancedPanels = ref\(\[\]\)/)
  assert.match(system, /高级：查看最近日志事件/)
  assert.match(system, /data-setting-section="danger-zone"/)
  assert.match(system, /危险操作/)
  assert.match(system, /emit\('reset-all'\)/)
  assert.ok(system.indexOf('data-setting-section="config-transfer"') < system.indexOf('data-setting-section="danger-zone"'))
})

test('configurationIssues 文案玩家化且保持所有结构化标识与既有测试断言兼容', () => {
  const crafting = collectCraftingConfigurationIssues({
    itemPosition: { x: 0, y: 0 },
    currencyPositions: {},
    stashTabSelection: { enabled: false },
    preset: {
      moduleTwo: {
        enabled: true,
        mode: 'alteration',
        affixGroups: [{ enabled: true, selectedAffixes: ['生命'] }]
      },
      moduleThree: { enabled: false },
      moduleEldritch: { enabled: false }
    }
  })
  const altIssue = crafting.issues.find(item => item.id === 'currency.alteration')
  assert.ok(altIssue)
  assert.equal(altIssue.moduleId, 'items')
  assert.equal(altIssue.actionId, 'start')
  assert.equal(altIssue.kind, 'coordinate')
  assert.equal(altIssue.editorId, 'currency.alteration')
  assert.equal(altIssue.message, '还未标记「改造石」在仓库中的位置')
  assert.doesNotMatch(altIssue.message, /\(alteration\)/)

  const itemPosIssue = crafting.issues.find(item => item.id === 'item.position')
  assert.match(itemPosIssue.message, /物品位置未配置/)

  const suspect = suspectedCurrencyIssue('items', 'start', 'wisdom')
  assert.equal(suspect.message, '请重新抓取知识卷轴坐标后再重试')

  const map = collectMapConfigurationIssues({
    mapConfig: { method: 'alchemy' },
    inventory: { startPos: { x: 0, y: 0 }, slotSize: { w: 0, h: 0 } },
    currencyPositions: {},
    stashTabSelection: { enabled: false }
  })
  const gridIssue = map.issues.find(item => item.id === 'inventory.grid')
  assert.match(gridIssue.message, /背包首格坐标未配置/)
  assert.match(gridIssue.message, /背包单格宽高未配置/)

  const bag = collectBagConfigurationIssues({ templates: {}, inventory: {} })
  assert.deepEqual(bag.issues.map(item => item.id), ['template.stash-title', 'template.inventory-title', 'inventory.grid'])

  const combat = collectCombatConfigurationIssues({
    actionId: CONFIGURATION_ACTIONS.portal,
    config: { portal: { openKey: '', clickPoint: { x: 0, y: 0 } } }
  })
  assert.deepEqual(combat.issues.map(item => item.id), ['combat.portal.key', 'combat.portal.position'])

  const shop = collectShopConfigurationIssues({ authenticated: false, league: '', selectedTabs: [], templates: {} })
  assert.deepEqual(shop.issues.map(item => item.id), [
    'account.poe-cn', 'account.league', 'template.stash-title', 'template.inventory-title', 'shop.stash-tabs'
  ])

  assert.ok(searchSettingsItems('君锋镇').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('军锋镇').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('收获面板').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('魔物园').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('猎魔笔记').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('浮士德').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('商人面板').some(item => item.id === 'detection.interface-detection'))
  assert.ok(searchSettingsItems('圣所').some(item => item.id === 'detection.interface-detection'))
})
