import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BUILTIN_BEAST_HIGH_VALUE_IDS,
  BUILTIN_MAP_BLACKLIST_COMFORT_IDS,
  BUILTIN_MAP_BLACKLIST_JUICE_IDS,
  createBuiltinBeastRegexPresets,
  createBuiltinItemPresets,
  createBuiltinMapPresets,
  createBuiltinMapRegexPresets,
  createBuiltinVendorRegexPresets,
  mergeMissingBuiltinPresets
} from '../src/utils/builtinCommunityPresets.js'
import { ATLAS_MAP_AFFIX_SUGGESTIONS } from '../src/data/mapAffixSuggestionsData.js'
import internationalMapData from '../src/data/internationalMapData.js'
import { generateVendorRegex } from '../src/domains/regex/vendorRegex.js'
import { generateMapRegex } from '../src/domains/regex/mapRegex.js'
import { generateBeastRegex } from '../src/domains/regex/beastRegex.js'
import { matchMapRequirements } from '../electron/modules/item/matcher.js'
import { createDefaultCombatAssist } from '../shared/combatAssist.js'
import {
  UNIVERSAL_MECHANIC_PRESET_ID,
  createDefaultMechanicRollerPresets,
  resolveCatalogEntriesForMechanicKeyword,
  validateMechanicPreset
} from '../shared/mapMechanicRoller.js'
import mechanicAffixCatalog from '../shared/mapMechanicAffixCatalog.json' with { type: 'json' }
import {
  CONFIGURATION_ACTIONS,
  collectMechanicRollerConfigurationIssues,
  collectPriceCheckConfigurationIssues
} from '../src/domains/configurationGuide/configurationIssues.js'
import { resolveCalibrationGuideMeta } from '../src/components/configuration/calibrationGuideMeta.js'

const CN_DATASET = JSON.parse(readFileSync(new URL('../electron/assets/crafting-data/dataset.json', import.meta.url), 'utf8'))
const EN_DATASET = JSON.parse(readFileSync(new URL('../electron/assets/crafting-data-international/dataset.json', import.meta.url), 'utf8'))

function collectDatasetEffectKeys(dataset) {
  const keys = new Set()
  for (const fam of dataset.modifierFamilies || []) {
    for (const entry of fam.entries || []) {
      if (entry.effectKey) keys.add(entry.effectKey)
    }
  }
  return keys
}

test('3.30 地图洗词内置预设：全部黑名单 ID 100% 命中双服词库，无高阶点金石/强辅且能准确排雷', () => {
  const cnIds = new Set(ATLAS_MAP_AFFIX_SUGGESTIONS.map(item => item.canonicalId || item.value))
  const enIds = new Set((internationalMapData.atlas || []).map(item => item.id))

  for (const id of [...BUILTIN_MAP_BLACKLIST_COMFORT_IDS, ...BUILTIN_MAP_BLACKLIST_JUICE_IDS]) {
    assert.equal(cnIds.has(id), true, `国服词库应包含 ${id}`)
    assert.equal(enIds.has(id), true, `国际服词库应包含 ${id}`)
  }

  for (const lang of ['zh-CN', 'en']) {
    const presets = createBuiltinMapPresets(lang)
    assert.equal(presets.length, 2)
    assert.equal(presets[0].name, 'T16 常规安逸速刷')
    assert.equal(presets[0].map.method, 'alchemy')
    assert.equal(presets[0].map.match.blacklist.length, 4)
    assert.equal(presets[0].map.match.mandatoryStats.packSize.enabled, true)
    assert.equal(presets[0].map.match.mandatoryStats.packSize.value, 20)

    assert.equal(presets[1].name, 'T16 高收益群大小/掉落')
    assert.equal(presets[1].map.method, 'chaos')
    assert.equal(presets[1].map.match.blacklist.length, 7)
    assert.equal(presets[1].map.match.mandatoryStats.packSize.value, 25)
    assert.equal(presets[1].map.match.optionalStats.atlasDrops.value, 45)
    assert.equal(presets[1].map.match.optionalStats.rarity.value, 50)

    // 确认不包含已移除的 3.30 废弃通货/强辅字样
    const serialized = JSON.stringify(presets)
    assert.doesNotMatch(serialized, /高阶点金|强辅|Awakened/)

    // 验证排雷匹配实际拦截物理荆棘，放行达标安全图
    const dangerousMap = {
      category: '异界地图',
      monsterPackSize: 28,
      explicitMods: [
        lang === 'en'
          ? 'Rare Monsters have Physical Thorns reflecting 1500 Physical Damage'
          : '稀有怪物带有物理荆棘，反射 1500 点物理伤害'
      ]
    }
    assert.equal(matchMapRequirements(dangerousMap, presets[0].map).isMatch, false)
    assert.equal(matchMapRequirements(dangerousMap, presets[0].map).reason, 'blacklist')

    const safeMap = {
      category: '异界地图',
      monsterPackSize: 26,
      atlasDrops: 50,
      itemRarity: 40,
      explicitMods: [lang === 'en' ? '25% increased Monster Attack Speed' : '怪物攻击速度提高 25%']
    }
    assert.equal(matchMapRequirements(safeMap, presets[0].map).isMatch, true)
    assert.equal(matchMapRequirements(safeMap, presets[1].map).isMatch, true)
  }
})

test('3.30 物品制作内置预设：国服与国际服词条 100% 存在于真实离线词库', () => {
  const cnKeys = collectDatasetEffectKeys(CN_DATASET)
  const enKeys = collectDatasetEffectKeys(EN_DATASET)

  for (const [lang, expectedKeys] of [['zh-CN', cnKeys], ['en', enKeys]]) {
    const presets = createBuiltinItemPresets(lang)
    assert.equal(presets.length, 2)
    assert.equal(presets[0].name, '功能药剂：受击充能 + 实用后缀')
    assert.equal(presets[1].name, '防具开荒：生命 + 元素抗性')

    for (const preset of presets) {
      assert.equal(preset.moduleTwo.mode, 'alteration')
      assert.equal(preset.moduleTwo.enableAugmentation, true)
      const group = preset.moduleTwo.affixGroups[0]
      for (const cond of [...group.requiredAffixes, ...group.selectedAffixes]) {
        assert.equal(cond.kind, 'catalog')
        assert.equal(expectedKeys.has(cond.effectPattern), true, `[${lang}] 词库缺少词条: ${cond.effectPattern}`)
        assert.equal(enKeys.has(cond.canonicalPattern), true, `国际服词库缺少 canonicalPattern: ${cond.canonicalPattern}`)
      }
    }
  }
})

test('3.30 正则内置预设：商城/地图/野兽正则在国服与国际服均有效且长度 < 250', () => {
  const vendorPresets = createBuiltinVendorRegexPresets()
  assert.equal(vendorPresets.length, 1)
  assert.deepEqual(vendorPresets[0].vendor.movement.selectedIds, ['movement_10', 'movement_15'])
  assert.deepEqual(vendorPresets[0].vendor.common.selectedIds, ['plus_any'])
  for (const lang of ['zh-CN', 'en']) {
    const res = generateVendorRegex(vendorPresets[0].vendor, lang)
    assert.ok(res.regex.length > 0 && res.regex.length < 250, `商城正则[${lang}] 长度应 < 250，实际 ${res.regex.length}`)
  }

  const mapRegexPresets = createBuiltinMapRegexPresets()
  assert.equal(mapRegexPresets.length, 1)
  assert.deepEqual(mapRegexPresets[0].mapRegex.excludeAffixIds, [...BUILTIN_MAP_BLACKLIST_COMFORT_IDS])
  for (const lang of ['zh-CN', 'en']) {
    const res = generateMapRegex(mapRegexPresets[0].mapRegex, lang)
    assert.ok(res.regex.length > 0 && res.regex.length < 250, `地图正则[${lang}] 长度应 < 250，实际 ${res.regex.length}`)
  }

  const beastPresets = createBuiltinBeastRegexPresets()
  assert.equal(beastPresets.length, 1)
  assert.equal(beastPresets[0].beastRegex.includeIds.length, BUILTIN_BEAST_HIGH_VALUE_IDS.length)
  for (const lang of ['zh-CN', 'en']) {
    const res = generateBeastRegex(beastPresets[0].beastRegex, lang)
    assert.ok(res.regex.length > 0 && res.regex.length < 250, `野兽正则[${lang}] 长度应 < 250，实际 ${res.regex.length}`)
  }
})

test('喝药默认预填生命药按键 1（保持关闭）、玩法洗词唯一通用预设三语合法且阈值无满值超限、mergeMissingBuiltinPresets 去重不覆盖老用户预设', () => {
  const combat = createDefaultCombatAssist()
  assert.equal(combat.potion.health.enabled, false)
  assert.deepEqual(combat.potion.health.keys, ['1'])

  const rangeBoundsByEntryId = new Map()
  for (const entry of mechanicAffixCatalog.entries) {
    const m = String(entry.exampleEn || '').match(/\(\s*(\d+(?:\.\d+)?)\s*[—–-]\s*(\d+(?:\.\d+)?)\s*\)/)
    if (m) rangeBoundsByEntryId.set(entry.id, { min: Number(m[1]), max: Number(m[2]) })
  }

  // 校对词库原满值 defaultValue 已修正
  const chestLevelEntry = mechanicAffixCatalog.entries.find(item => item.id === 'sb-chest-level')
  const extraSocketsEntry = mechanicAffixCatalog.entries.find(item => item.id === 'sb-extra-sockets')
  assert.equal(chestLevelEntry?.defaultValue, 1)
  assert.equal(extraSocketsEntry?.defaultValue, 1)

  for (const [lang, expectedName] of [
    ['zh-CN', '庄园根须 + 保险箱（通用）'],
    ['zh-TW', '莊園根鬚 + 保險箱（通用）'],
    ['en', 'Sacred Flora + Strongbox (Universal)']
  ]) {
    const mechPresets = createDefaultMechanicRollerPresets(lang)
    assert.equal(mechPresets.length, 1)
    const universal = mechPresets[0]
    assert.equal(universal.id, UNIVERSAL_MECHANIC_PRESET_ID)
    assert.equal(universal.name, expectedName)
    assert.equal(universal.strategy, 'chaos')
    assert.deepEqual(universal.blacklist, [])
    assert.equal(universal.targetGroups.length, 4)
    assert.equal(validateMechanicPreset(universal).isValid, true, `${lang} 预设 ${universal.name} 应有效`)

    // 校验所有规则 100% 命中真实离线词库，且带数值阈值严格低于游戏基础最大值（不设满值、不超上限）
    for (const group of universal.targetGroups) {
      for (const rule of group.rules) {
        const records = resolveCatalogEntriesForMechanicKeyword(rule.keyword)
        assert.equal(records.length, 1, `${lang} 规则应唯一命中词库: ${rule.keyword}`)
        const bounds = rangeBoundsByEntryId.get(records[0].id)
        if (rule.operator !== 'none' && bounds) {
          assert.ok(
            rule.value >= bounds.min && rule.value < bounds.max,
            `${lang} ${records[0].id} 阈值 ${rule.value} 应在基础范围 [${bounds.min}, ${bounds.max}) 内`
          )
        }
      }
    }
  }

  const existing = [
    { id: 'default', name: '默认预设' },
    { id: 'builtin_map_t16_comfort', name: '用户改名后的舒适刷图' },
    { id: 'custom-1', name: 'T16 高收益群大小/掉落' }
  ]
  const merged = mergeMissingBuiltinPresets(existing, createBuiltinMapPresets('zh-CN'))
  assert.equal(merged.addedCount, 0, '按 ID 与名称均应去重，绝不覆盖或重复导入')
  assert.equal(merged.presets[1].name, '用户改名后的舒适刷图')

  const mergedIntoFresh = mergeMissingBuiltinPresets([{ id: 'default', name: '默认预设' }], createBuiltinMapPresets('zh-CN'))
  assert.equal(mergedIntoFresh.addedCount, 2)
  assert.equal(mergedIntoFresh.presets.length, 3)
})

test('按需弹窗热键漏检补齐（查价与玩法洗词）及校准示意图元数据完整', () => {
  // 开启查价时快捷键为空必须报 shortcut.price-check
  const pcEnableMissing = collectPriceCheckConfigurationIssues({
    actionId: CONFIGURATION_ACTIONS.enable,
    authenticated: true,
    league: 'S31',
    shortcut: ''
  })
  assert.equal(pcEnableMissing.ok, false)
  assert.deepEqual(pcEnableMissing.issues.map(i => i.id), ['shortcut.price-check'])

  // 录入快捷键后通过
  const pcEnableOk = collectPriceCheckConfigurationIssues({
    actionId: CONFIGURATION_ACTIONS.enable,
    authenticated: true,
    league: 'S31',
    shortcut: 'Ctrl+D'
  })
  assert.equal(pcEnableOk.ok, true)

  // 玩法洗词热键为空必须报 shortcut.mechanic-roll-start
  const mechMissing = collectMechanicRollerConfigurationIssues({
    actionId: CONFIGURATION_ACTIONS.enable,
    shortcut: ''
  })
  assert.equal(mechMissing.ok, false)
  assert.deepEqual(mechMissing.issues.map(i => i.id), ['shortcut.mechanic-roll-start'])
  assert.equal(collectMechanicRollerConfigurationIssues({ shortcut: 'Alt+R' }).ok, true)

  // 所有校准项均具备示意图、一句话说明与正反图例
  for (const key of [
    'inventory.grid',
    'template.stash-title',
    'template.inventory-title',
    'template.junfeng-reward-title',
    'template.allflame-receiver-title',
    'stash-grid.root',
    'stash-grid.folder',
    'junfeng.grid',
    'stash-tab.currency',
    'faustus.grid',
    'sanctum.map-group',
    'sanctum.embedded-hud',
    'sanctum.standalone-hud',
    'puzzle.inventory',
    'puzzle.atlas',
    'combat.potion.health',
    'combat.potion.mana',
    'combat.portal.position',
    'currency.chaos',
    'item.position',
    'essence.item-position',
    'essence.position',
    'essence.action-position',
    'harvest.item-position',
    'harvest.craft-button',
    'harvest.action-position'
  ]) {
    const meta = resolveCalibrationGuideMeta(key)
    assert.ok(meta, `缺少校准示意图元数据: ${key}`)
    assert.ok(meta.why.length > 10, `${key} 应有一句话原理解释`)
    assert.ok(meta.doLabel && meta.dontLabel, `${key} 应有正反图例`)
  }
})
