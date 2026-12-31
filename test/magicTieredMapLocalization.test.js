import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { handlePipeParseRequest, PARSE_REQ_PREFIX, PARSE_RES_PREFIX } from '../electron/modules/python/parsePipe.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { parseItemInfo as parseFrontendItemInfo } from '../src/utils/clipboard.js'

const sha = (value) => createHash('sha256').update(value).digest('hex')
const row = (table, id, field, en, cn, tw, extra = {}) => ({
  kind: extra.kind || 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha(en),
  ...extra
})

const fixtureEntries = [
  row('baseitemtypes', 'Metadata/Items/Maps/MapKeyTier16', 'Name', 'Map', '地图', '地圖'),
  row('baseitemtypes', 'Metadata/Items/Maps/MapKeyNightmareBoss', 'Name', 'Nightmare Map', '梦魇地图', '夢魘地圖'),
  row('baseitemtypes', 'Metadata/Items/Maps/MapKeyValdo', 'Name', 'Valdo Map', '瓦尔多地图', '瓦爾多地圖'),
  row('baseitemtypes', 'Metadata/Items/Maps/MapKeyShaperGuardian', 'Name', 'Shaper Guardian Map', '塑界守卫地图', '塑者守衛地圖'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemElementalWeakness', 'Name', 'Elemental Weakness', '元素要害', '元素要害'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemVulnerability', 'Name', 'Vulnerability', '脆弱', '脆弱'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemTemporalChains', 'Name', 'Temporal Chains', '时空锁链', '時空鎖鏈'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemEnfeeble', 'Name', 'Enfeeble', '衰弱', '衰弱'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemFrenzy', 'Name', 'Frenzy', '狂怒', '狂怒'),
  row('baseitemtypes', 'Metadata/Items/Gems/SkillGemFrostbite', 'Name', 'Frostbite', '冻伤', '凍傷'),
  row('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/Daggers/Dagger7', 'Name', 'Skean', '双刃匕', '雙刃匕'),
  row('clientstrings', 'QualityItem', 'Text', 'Superior {0}', '精良的 {0}', '精良的 {0}'),
  row('mods', 'MapEnthralled', 'Name', 'Enthralled', '着魔的', '著魔的'),
  row('mods', 'MapElementalWeakness', 'Name', 'of Elemental Weakness', '元素要害之', '元素要害之'),
  row('mods', 'MapVulnerability', 'Name', 'of Vulnerability', '脆弱之', '脆弱之'),
  row('mods', 'MapTemporalChains', 'Name', 'of Temporal Chains', '时空锁链之', '時空鎖鏈之'),
  row('mods', 'MapEnfeeble', 'Name', 'of Enfeeble', '衰弱之', '衰弱之'),
  row('mods', 'MapFrenzy', 'Name', 'of Frenzy', '狂怒之', '狂怒之'),
  row('stat_descriptions', 'map_player_elemental_weakness', 'text', 'Players are Cursed with Elemental Weakness', '玩家被元素要害诅咒', '玩家被元素要害詛咒', { kind: 'stat' }),
  row('stat_descriptions', 'map_monsters_extra', 'text', 'Area contains additional Monsters', '区域内有额外怪物', '區域內含有額外怪物', { kind: 'stat' })
]

const intlCatalog = JSON.parse(fs.readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
const intlFootprints = JSON.parse(fs.readFileSync(new URL('../electron/assets/item-footprints.international.json', import.meta.url), 'utf8'))
const footprintBaseNames = [...new Set(Object.values(intlFootprints.items || {}).map(entry => entry?.name).filter(Boolean))]

const ENTHRALLED_MAP_T16_DETAILED = [
  'Item Class: Maps',
  'Rarity: Magic',
  'Enthralled Map of Elemental Weakness (Tier 16)',
  '--------',
  'Atlas Drops: +38% (augmented)',
  'Item Rarity: +23% (augmented)',
  'Monster Pack Size: +15% (augmented)',
  '--------',
  'Item Level: 83',
  '--------',
  'Monster Level: 83',
  '--------',
  '{ Prefix Modifier "Enthralled" (Tier: 1) }',
  'Area contains additional Monsters',
  '{ Suffix Modifier "of Elemental Weakness" (Tier: 1) — Caster, Curse }',
  'Players are Cursed with Elemental Weakness',
  '--------',
  'Travel to a Map of this tier or lower by using this in a personal Map Device. Maps can only be used once.'
].join('\n')

const ENTHRALLED_MAP_T16_PLAIN = [
  'Item Class: Maps',
  'Rarity: Magic',
  'Enthralled Map of Elemental Weakness (Tier 16)',
  '--------',
  'Atlas Drops: +38% (augmented)',
  '--------',
  'Item Level: 83',
  '--------',
  'Area contains additional Monsters',
  'Players are Cursed with Elemental Weakness'
].join('\n')

test('Item 757: 国际服英文魔法地图 Enthralled Map of Elemental Weakness (Tier 16) 在详/简复制、无词库与混合汉化下均精准解析且不报 LOCALIZATION_AMBIGUOUS', () => {
  const fullRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => fixtureEntries,
    revision: () => 'rev-757',
    catalog: () => intlCatalog,
    baseNames: () => footprintBaseNames
  })
  const emptyDictRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    catalog: () => intlCatalog,
    baseNames: () => footprintBaseNames
  })

  const mixedPatchMap = [
    '物品类别: 异界地图',
    '稀 有 度: 魔法',
    'Enthralled Map of Elemental Weakness (Tier 16)',
    '--------',
    '异界掉落: +38% (augmented)',
    '--------',
    '物品等级: 83',
    '--------',
    '{ 前缀属性 "着魔的" (等阶：1) }',
    '区域内有额外怪物',
    '{ 后缀属性 "元素要害之" (等阶：1) }',
    '玩家被元素要害诅咒'
  ].join('\n')

  for (const [label, runtime, clipboardText] of [
    ['en-detailed-with-dict', fullRuntime, ENTHRALLED_MAP_T16_DETAILED],
    ['en-plain-with-dict', fullRuntime, ENTHRALLED_MAP_T16_PLAIN],
    ['en-detailed-empty-dict', emptyDictRuntime, ENTHRALLED_MAP_T16_DETAILED],
    ['en-plain-empty-dict', emptyDictRuntime, ENTHRALLED_MAP_T16_PLAIN],
    ['mixed-cn-en-name', fullRuntime, mixedPatchMap]
  ]) {
    const evaluated = evaluateClipboardItem({
      clipboardText,
      config: { map: { targetKind: 'atlas', method: 'alchemy', match: {} } },
      requestId: 757,
      localizationRuntime: runtime
    })
    assert.equal(evaluated.result.error, undefined, label)
    assert.equal(evaluated.result.errorCode, undefined, label)
    assert.equal(evaluated.result.rarity, '魔法', label)
    assert.equal(evaluated.result.baseName, 'Map', label)
    assert.equal(evaluated.result.mapTier, 16, label)

    const parsed = runtime.parseItem(clipboardText)
    const model = createPriceCheckModel(parsed, intlCatalog)
    assert.equal(model.item.baseType, 'Map', label)
    assert.equal(model.item.mapTier, 16, label)
  }

  // 通过 parsePipe 路由时：正常返回解析结果且不产生任何 unmatched_cn_line 上报
  const pipeResponses = []
  const unmatchedReports = []
  const handled = handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ clipboard: ENTHRALLED_MAP_T16_DETAILED, requestId: 758 })}`,
    config: { map: { targetKind: 'atlas', method: 'alchemy', match: {} } },
    mode: 'map',
    localizationRuntime: fullRuntime,
    errorDiagnostics: { recordUnmatchedCnLines: (payload) => unmatchedReports.push(payload) },
    writeResponse: (payload) => pipeResponses.push(payload)
  })
  assert.equal(handled, true)
  const pipeResult = JSON.parse(pipeResponses[0].slice(PARSE_RES_PREFIX.length))
  assert.equal(pipeResult.error, undefined)
  assert.equal(pipeResult.baseName, 'Map')
  assert.equal(pipeResult.mapTier, 16)
  assert.deepEqual(unmatchedReports, [])

  // 前端 clipboard.js 与后端 parser.js 均正确提取带后缀魔法地图的 mapTier
  assert.equal(parseItemInfo(ENTHRALLED_MAP_T16_DETAILED).mapTier, 16)
  assert.equal(parseFrontendItemInfo(ENTHRALLED_MAP_T16_DETAILED).mapTier, 16)
})

test('全阶 Tier 1~16 3.30 统一地图（普通/魔法/稀有、英/简/繁、菌潮/菌潮灭绝/精良与多诅咒同名后缀）均无歧义且准确提取阶级', () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => fixtureEntries,
    revision: () => 'rev-tiers',
    catalog: () => intlCatalog,
    baseNames: () => footprintBaseNames
  })

  const collidingSuffixes = [
    ['of Elemental Weakness', '元素要害之'],
    ['of Vulnerability', '脆弱之'],
    ['of Temporal Chains', '时空锁链之'],
    ['of Enfeeble', '衰弱之'],
    ['of Frenzy', '狂怒之']
  ]

  for (let tier = 1; tier <= 16; tier += 1) {
    const [enSuffix, cnSuffix] = collidingSuffixes[(tier - 1) % collidingSuffixes.length]

    const normalEn = runtime.parseItem(`Item Class: Maps\nRarity: Normal\nMap (Tier ${tier})\n--------\nItem Level: 83`, 'rev-tiers')
    assert.equal(normalEn.mapTier, tier, `EN Normal T${tier}`)
    assert.equal(normalEn.baseName, `Map (Tier ${tier})`, `EN Normal T${tier} baseName`)

    const magicEn = runtime.parseItem(
      `Item Class: Maps\nRarity: Magic\nEnthralled Map ${enSuffix} (Tier ${tier})\n--------\nItem Level: 83\n--------\nPlayers are Cursed with Elemental Weakness`,
      'rev-tiers'
    )
    assert.equal(magicEn.mapTier, tier, `EN Magic T${tier}`)
    assert.equal(magicEn.baseName, 'Map', `EN Magic T${tier} baseName`)

    const rareEn = runtime.parseItem(
      `Item Class: Maps\nRarity: Rare\nAtrocity Maze\nMap (Tier ${tier})\n--------\nItem Level: 83\n--------\nPlayers are Cursed with Elemental Weakness`,
      'rev-tiers'
    )
    assert.equal(rareEn.mapTier, tier, `EN Rare T${tier}`)
    assert.equal(rareEn.baseName, `Map (Tier ${tier})`, `EN Rare T${tier} baseName`)

    const magicTw = runtime.parseItem(
      `物品種類: 地圖\n稀 有 度: 魔法\n著魔的 ${cnSuffix} 地圖（階級 ${tier}）\n--------\n物品等級: 83\n--------\n玩家被元素要害詛咒`,
      'rev-tiers'
    )
    assert.equal(magicTw.mapTier, tier, `TW Magic T${tier}`)
    assert.equal(magicTw.baseName, 'Map', `TW Magic T${tier} baseName`)

    const magicCn = runtime.parseItem(
      `物品类别: 异界地图\n稀 有 度: 魔法\n着魔的 ${cnSuffix} 地图（${tier} 阶）\n--------\n物品等级: 83\n--------\n玩家被元素要害诅咒`,
      'rev-tiers'
    )
    assert.equal(magicCn.mapTier, tier, `CN Magic T${tier}`)
    assert.equal(magicCn.baseName, 'Map', `CN Magic T${tier} baseName`)
  }

  // 精良 / 菌潮 / 菌潮灭绝 / 未鉴定魔法地图 & 塑界守卫魔法地图
  const blightedMagicEn = runtime.parseItem(
    'Item Class: Maps\nRarity: Magic\nEnthralled Blighted Map of Elemental Weakness (Tier 14)\n--------\nItem Level: 81\n--------\nPlayers are Cursed with Elemental Weakness',
    'rev-tiers'
  )
  assert.equal(blightedMagicEn.baseName, 'Map')
  assert.equal(blightedMagicEn.mapTier, 14)
  assert.equal(blightedMagicEn.blightType, 'blighted')

  const uberBlightedMagicTw = runtime.parseItem(
    '物品種類: 地圖\n稀 有 度: 魔法\n著魔的 凋落蔓延的 元素要害之 地圖（階級 16）\n--------\n物品等級: 85\n--------\n玩家被元素要害詛咒',
    'rev-tiers'
  )
  assert.equal(uberBlightedMagicTw.baseName, 'Map')
  assert.equal(uberBlightedMagicTw.mapTier, 16)
  assert.equal(uberBlightedMagicTw.blightType, 'uberblighted')

  const superiorMagicEn = runtime.parseItem(
    'Item Class: Maps\nRarity: Magic\nSuperior Enthralled Map of Elemental Weakness (Tier 16)\n--------\nItem Level: 83\n--------\nPlayers are Cursed with Elemental Weakness',
    'rev-tiers'
  )
  assert.equal(superiorMagicEn.baseName, 'Map')
  assert.equal(superiorMagicEn.mapTier, 16)

  const unidentifiedMagicTw = runtime.parseItem(
    '物品種類: 地圖\n稀 有 度: 魔法\n地圖（階級 16）\n--------\n物品等級: 83\n--------\n未鑑定',
    'rev-tiers'
  )
  assert.equal(unidentifiedMagicTw.baseName, 'Map')
  assert.equal(unidentifiedMagicTw.mapTier, 16)
  assert.equal(unidentifiedMagicTw.isUnidentified, true)

  const shaperGuardianMagic = runtime.parseItem(
    'Item Class: Maps\nRarity: Magic\nEnthralled Shaper Guardian Map of Elemental Weakness\n--------\nItem Level: 83\n--------\nPlayers are Cursed with Elemental Weakness',
    'rev-tiers'
  )
  assert.equal(shaperGuardianMagic.baseName, 'Shaper Guardian Map')
})

test('安全护栏保留：双地图真歧义与无词缀头非地图碰撞仍抛 LOCALIZATION_AMBIGUOUS，且 parsePipe 不误报为 LOCALIZATION_STATS_PARTIAL', () => {
  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => fixtureEntries,
    revision: () => 'rev-guard',
    baseNames: () => footprintBaseNames
  })

  // 1. 两个真实地图底材并存仍严格拒绝
  assert.throws(
    () => runtime.parseItem('Item Class: Maps\nRarity: Magic\nNightmare Map and Valdo Map\n--------\nItem Level: 83', 'rev-guard'),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )

  // 2. 非地图无词缀头跨类碰撞仍严格拒绝
  const ambiguousDagger = 'Item Class: Daggers\nRarity: Magic\nSkean of Frostbite\n--------\nItem Level: 84\n--------\n+10 to maximum Life'
  assert.throws(
    () => runtime.parseItem(ambiguousDagger, 'rev-guard'),
    (error) => error?.code === 'LOCALIZATION_AMBIGUOUS'
  )

  // 3. parsePipe 遇到 LOCALIZATION_AMBIGUOUS 时严禁落入 else 分支误报为 LOCALIZATION_STATS_PARTIAL
  const pipeResponses = []
  const unmatchedReports = []
  handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ clipboard: ambiguousDagger, requestId: 759 })}`,
    config: { moduleTwo: { enabled: true } },
    mode: 'items',
    localizationRuntime: runtime,
    errorDiagnostics: { recordUnmatchedCnLines: (payload) => unmatchedReports.push(payload) },
    writeResponse: (payload) => pipeResponses.push(payload)
  })
  const pipeResult = JSON.parse(pipeResponses[0].slice(PARSE_RES_PREFIX.length))
  assert.equal(pipeResult.errorCode, 'LOCALIZATION_AMBIGUOUS')
  assert.deepEqual(unmatchedReports, [], 'LOCALIZATION_AMBIGUOUS 不得误记入 unmatched_cn_line (LOCALIZATION_STATS_PARTIAL)')
})

test('云端 analysisRules 沙箱打包校验：v2.13.1 客户端经热更规则包即可零升级修复 Enthralled Map (Tier 16)', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxed = loadSandboxedAnalysisEngine({ code, timeoutMs: 1500 })
  const analysisRules = {
    call: (method, ...args) => sandboxed[method](...args),
    getEngine: () => sandboxed
  }

  const sandboxRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => fixtureEntries,
    revision: () => 'rev-sandbox',
    catalog: () => intlCatalog,
    analysisRules,
    baseNames: () => footprintBaseNames
  })

  const parsedDetailed = sandboxRuntime.parseItem(ENTHRALLED_MAP_T16_DETAILED, 'rev-sandbox')
  assert.equal(parsedDetailed.baseName, 'Map')
  assert.equal(parsedDetailed.mapTier, 16)

  const parsedPlain = sandboxRuntime.parseItem(ENTHRALLED_MAP_T16_PLAIN, 'rev-sandbox')
  assert.equal(parsedPlain.baseName, 'Map')
  assert.equal(parsedPlain.mapTier, 16)

  const parsedTw = sandboxRuntime.parseItem(
    '物品種類: 地圖\n稀 有 度: 魔法\n著魔的 元素要害之 地圖（階級 16）\n--------\n物品等級: 83\n--------\n玩家被元素要害詛咒',
    'rev-sandbox'
  )
  assert.equal(parsedTw.baseName, 'Map')
  assert.equal(parsedTw.mapTier, 16)

  // 回归校验线上诊断 e0791035：Fleet Map of Temporal Chains (Tier 16)
  const fleetMap = [
    'Item Class: Maps',
    'Rarity: Magic',
    'Fleet Map of Temporal Chains (Tier 16)',
    '--------',
    'Item Level: 83',
    '--------',
    'Players are Cursed with Temporal Chains'
  ].join('\n')
  const parsedFleet = sandboxRuntime.parseItem(fleetMap, 'rev-sandbox')
  assert.equal(parsedFleet.baseName, 'Map')
  assert.equal(parsedFleet.mapTier, 16)

  const fleetPipeResponses = []
  const fleetUnmatched = []
  handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ clipboard: fleetMap, requestId: 760 })}`,
    config: { map: { targetKind: 'atlas', method: 'alchemy', match: {} } },
    mode: 'map',
    localizationRuntime: sandboxRuntime,
    errorDiagnostics: { recordUnmatchedCnLines: (payload) => fleetUnmatched.push(payload) },
    writeResponse: (payload) => fleetPipeResponses.push(payload)
  })
  const fleetPipeResult = JSON.parse(fleetPipeResponses[0].slice(PARSE_RES_PREFIX.length))
  assert.equal(fleetPipeResult.errorCode, undefined)
  assert.equal(fleetPipeResult.baseName, 'Map')
  assert.equal(fleetPipeResult.mapTier, 16)
  assert.deepEqual(fleetUnmatched, [])
})
