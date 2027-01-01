import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { getServer } from '../shared/serverMode.js'
import { normalizeCraftingDataset } from '../electron/modules/crafting/model.js'
import { createManualSession } from '../electron/modules/crafting/manual/sessionState.js'
import {
  applyManualCurrency,
  redoManualAction,
  undoManualAction
} from '../electron/modules/crafting/manualCrafting.js'
import {
  computeCatalystDisplay,
  computeItemDisplayStats,
  parseLocalStatModifiers
} from '../electron/modules/crafting/localStatCalculator.js'
import {
  exportSessionToItemText,
  parseClipboardToManualSession
} from '../electron/modules/crafting/itemClipboardBridge.js'
import { parseFinishedItemTarget } from '../electron/modules/crafting/planner/targetParser.js'
import { optimizeFinishedEquipment } from '../electron/modules/crafting/planner/stagedOptimizer.js'
import { CraftingService } from '../electron/modules/crafting/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import {
  CRAFTING_VALIDATION_ERROR_CODE,
  MANUAL_EDIT_TYPES,
  executeManualEdit
} from '../electron/modules/crafting/manual/itemEditor.js'
import { ManualSessionManager } from '../electron/modules/crafting/manualSessionManager.js'
import {
  CURRENCY_ICON_MAP,
  CURRENCY_LAYOUT_GROUPS,
  getCurrencyIcon,
  materialIconSrc
} from '../src/domains/crafting/currencyIcons.js'

const cnDataset = normalizeCraftingDataset(
  JSON.parse(await readFile(path.resolve('electron/assets/crafting-data/dataset.json'), 'utf8'))
)
const enDataset = normalizeCraftingDataset(
  JSON.parse(await readFile(path.resolve('electron/assets/crafting-data-international/dataset.json'), 'utf8'))
)

describe('localStatCalculator 局部面板与需求计算', () => {
  test('护甲/闪避/能量护盾/结界按局部固定值 + 局部百分比 + 品质计算并标记 augmented（含品质附魔覆写）', () => {
    const base = {
      name: '瓦尔法衣',
      displayName: '瓦尔法衣',
      itemClass: 'BodyArmour',
      qualityType: 'armour',
      requiredLevel: 68,
      requirements: { level: 68, strength: 0, dexterity: 0, intelligence: 194 },
      baseStats: [
        { id: 'es', label: '能量护盾', text: '能量护盾: 162', values: [{ min: 162, max: 162 }], rolledValues: [162], rolledText: '能量护盾: 162' }
      ]
    }
    const state = {
      rarity: 'rare',
      quality: 20,
      qualityEffect: '',
      baseStats: structuredClone(base.baseStats),
      baseImplicits: [],
      implicits: [],
      eldritchImplicits: { exarch: null, eater: null },
      vaalImplicit: null,
      prefixes: [
        { rolledText: '+48 最大能量护盾', requiredLevel: 86 },
        { rolledText: '该装备的能量护盾提高 100%', requiredLevel: 86 }
      ],
      suffixes: [
        { rolledText: '偷取的每秒最大能量护盾总恢复量提高 15%', requiredLevel: 70 }
      ]
    }
    const result = computeItemDisplayStats(state, base)
    // (162 + 48) * (1 + (20 + 100) / 100) = 210 * 2.2 = 462
    assert.equal(result.defences.energyShield.base, 162)
    assert.equal(result.defences.energyShield.flat, 48)
    assert.equal(result.defences.energyShield.increasedPct, 100)
    assert.equal(result.defences.energyShield.value, 462)
    assert.equal(result.defences.energyShield.augmented, true)
    assert.equal(result.effectiveQuality, 20)
    assert.equal(result.qualityOverridden, false)
    assert.equal(result.stats.find((s) => s.id === 'energyShield').augmented, true)

    // 品质附魔覆写时跳过默认品质加成: (162 + 48) * (1 + 100/100) = 420
    const overridden = computeItemDisplayStats({ ...state, qualityEffect: '品质每 2% 使最大生命提高 1' }, base)
    assert.equal(overridden.qualityOverridden, true)
    assert.equal(overridden.effectiveQuality, 0)
    assert.equal(overridden.defences.energyShield.value, 420)

    // 混合双防御（护甲与闪避 + 结界）
    const hybridBase = {
      name: 'Test Hybrid',
      itemClass: 'BodyArmour',
      qualityType: 'armour',
      requiredLevel: 50,
      requirements: { level: 50, strength: 100, dexterity: 100, intelligence: 0 },
      baseStats: [
        { id: 'ar', label: 'Armour', rolledValues: [300] },
        { id: 'ev', label: 'Evasion Rating', rolledValues: [200] },
        { id: 'wd', label: 'Ward', rolledValues: [100] }
      ]
    }
    const hybridState = {
      quality: 20,
      baseStats: structuredClone(hybridBase.baseStats),
      prefixes: [
        { rolledText: '+100 to Armour' },
        { rolledText: '+50 to Evasion Rating' },
        { rolledText: '80% increased Armour and Evasion' }
      ],
      suffixes: [
        { rolledText: '30% increased Ward' },
        { rolledText: '20% reduced Attribute Requirements' }
      ]
    }
    const hybrid = computeItemDisplayStats(hybridState, hybridBase, { locale: 'en' })
    assert.equal(hybrid.defences.armour.value, Math.round((300 + 100) * (1 + (20 + 80) / 100)))
    assert.equal(hybrid.defences.evasion.value, Math.round((200 + 50) * (1 + (20 + 80) / 100)))
    assert.equal(hybrid.defences.ward.value, Math.round(100 * (1 + (20 + 30) / 100)))
    assert.equal(hybrid.requirements.strength, 80)
    assert.equal(hybrid.requirements.dexterity, 80)
  })

  test('武器计算物理伤害、火/冰/闪元素点伤、混沌点伤、暴击率、每秒攻击次数及 pDPS/eDPS/totalDPS', () => {
    const bowBase = {
      name: '脊弓',
      displayName: '脊弓',
      itemClass: 'Bow',
      qualityType: 'weapon',
      requiredLevel: 64,
      requirements: { level: 64, strength: 0, dexterity: 212, intelligence: 0 },
      baseStats: [
        { id: 'phys', label: '物理伤害', rolledValues: [38, 115] },
        { id: 'crit', label: '暴击率', rolledValues: [6.5] },
        { id: 'aps', label: '每秒攻击次数', rolledValues: [1.4] }
      ]
    }
    const bowState = {
      rarity: 'rare',
      quality: 20,
      baseStats: structuredClone(bowBase.baseStats),
      prefixes: [
        { rolledText: '物理伤害提高 170%', requiredLevel: 83 },
        { rolledText: '该装备附加 30 - 60 基础物理伤害', requiredLevel: 77 },
        { rolledText: '该装备附加 100 - 200 基础火焰伤害', requiredLevel: 82 }
      ],
      suffixes: [
        { rolledText: '攻击速度加快 20%', requiredLevel: 77 },
        { rolledText: '该装备的攻击暴击率提高 30%', requiredLevel: 73 },
        { rolledText: '该装备附加 50 - 90 基础混沌伤害', requiredLevel: 80 },
        { rolledText: '若你近期内有击败敌人，则攻击速度加快 20%', requiredLevel: 80 } // 非局部，必须忽略
      ]
    }
    const res = computeItemDisplayStats(bowState, bowBase)
    // Phys: (38+30)*(1+1.9) = 68*2.9 = 197.2 -> 197; (115+60)*2.9 = 175*2.9 = 507.5 -> 508
    assert.equal(res.weapon.physicalDamage.min, Math.round((38 + 30) * 2.9))
    assert.equal(res.weapon.physicalDamage.max, Math.round((115 + 60) * 2.9))
    assert.equal(res.weapon.physicalDamage.augmented, true)
    assert.deepEqual(res.weapon.elementalDamage.fire, { min: 100, max: 200, color: 'fire' })
    assert.equal(res.weapon.elementalDamage.segments.length, 1)
    assert.deepEqual(res.weapon.chaosDamage, { min: 50, max: 90, color: 'chaos' })
    // Crit: 6.5 * 1.3 = 8.45
    assert.equal(res.weapon.criticalStrikeChance.value, 8.45)
    assert.equal(res.weapon.criticalStrikeChance.formatted, '8.45%')
    // APS: 1.4 * 1.2 = 1.68 (conditional 20% ignored)
    assert.equal(res.weapon.attacksPerSecond.value, 1.68)
    assert.equal(res.weapon.attacksPerSecond.formatted, '1.68')
    const expectedPDps = Math.round(((res.weapon.physicalDamage.min + res.weapon.physicalDamage.max) / 2) * 1.68 * 100) / 100
    const expectedEDps = Math.round(((100 + 200) / 2) * 1.68 * 100) / 100
    const expectedCDps = Math.round(((50 + 90) / 2) * 1.68 * 100) / 100
    assert.equal(res.weapon.dps.physical, expectedPDps)
    assert.equal(res.weapon.dps.elemental, expectedEDps)
    assert.equal(res.weapon.dps.chaos, expectedCDps)
    assert.equal(res.weapon.dps.total, Math.round((expectedPDps + expectedEDps + expectedCDps) * 100) / 100)

    // 英文三元素武器 + 催化剂展示导出校验
    const enMod = parseLocalStatModifiers([
      { rolledText: 'Adds 100 to 200 Fire Damage' },
      { rolledText: 'Adds 80 to 160 Cold Damage' },
      { rolledText: 'Adds 20 to 300 Lightning Damage' },
      { rolledText: '15% increased Attack Speed' },
      { rolledText: '25% increased Critical Strike Chance' },
      { rolledText: '30% increased Global Critical Strike Chance' } // 全局，必须忽略
    ], 'weapon')
    assert.equal(enMod.fire.flatMin, 100)
    assert.equal(enMod.cold.flatMax, 160)
    assert.equal(enMod.lightning.flatMax, 300)
    assert.equal(enMod.attackSpeed.increasedPct, 15)
    assert.equal(enMod.crit.increasedPct, 25)
  })

  test('中英文双语词缀文本解析与动态需求等级 max(baseReq, floor(maxAffixReq * 0.8))', () => {
    const lowBase = {
      name: 'Iron Hat',
      itemClass: 'Helmet',
      qualityType: 'armour',
      requiredLevel: 1,
      requirements: { level: 1, strength: 9, dexterity: 0, intelligence: 0 },
      baseStats: [{ id: 'ar', label: 'Armour', rolledValues: [10] }]
    }
    const res = computeItemDisplayStats({
      quality: 0,
      baseStats: lowBase.baseStats,
      prefixes: [{ rolledText: '+100 to maximum Life', requiredLevel: 86 }],
      suffixes: [{ rolledText: '+48% to Fire Resistance', requiredLevel: 84 }]
    }, lowBase)
    // floor(86 * 0.8) = 68 > baseLevel 1
    assert.equal(res.requirements.baseLevel, 1)
    assert.equal(res.requirements.maxAffixRequiredLevel, 86)
    assert.equal(res.requirements.level, 68)
    assert.equal(res.requirements.levelAugmented, true)

    // 催化剂预计算展示不修改原词缀
    const coralRing = cnDataset.bases.find((b) => b.name === '珊瑚戒指')
    const ringSession = createManualSession(cnDataset, { baseId: coralRing.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 1 })
    ringSession.state.catalystQuality = { type: 'life-mana', amount: 20 }
    const cat = computeCatalystDisplay(ringSession.state)
    assert.equal(cat.type, 'life-mana')
    assert.equal(cat.amount, 20)
    assert.equal(cat.baseImplicits[0].displayValues[0], Math.floor(ringSession.state.baseImplicits[0].rolledValues[0] * 1.2))
  })
})

describe('itemClipboardBridge 剪贴板导入与导出', () => {
  test('国服/国际服 Ctrl+C 文本导入支持普通/魔法/稀有、底材、物等、品质、催化、孔连、势力、破裂、腐化、古灵与工艺词缀', () => {
    const coralRing = cnDataset.bases.find((b) => b.name === '珊瑚戒指')
    assert.ok(coralRing)
    const cnRingText = [
      '物品类别: 戒指',
      '稀有度: 稀有',
      '测试之戒',
      '珊瑚戒指',
      '--------',
      '品质（生命和魔力词缀）: +20% (augmented)',
      '--------',
      '物品等级: 86',
      '--------',
      '+25 最大生命 (implicit)',
      '--------',
      '+75 最大生命 (fractured)',
      '+42% 火焰抗性',
      '+35% 冰霜抗性 (crafted)',
      '--------',
      '破裂物品',
      '已分裂'
    ].join('\n')

    const importedCn = parseClipboardToManualSession(cnDataset, cnRingText, { seed: 101 })
    assert.equal(importedCn.session.baseId, coralRing.id)
    assert.equal(importedCn.session.itemLevel, 86)
    assert.equal(importedCn.session.state.rarity, 'rare')
    assert.equal(importedCn.session.state.split, true)
    assert.deepEqual(importedCn.session.state.catalystQuality, { type: 'life-mana', amount: 20 })
    const allCn = [...importedCn.session.state.prefixes, ...importedCn.session.state.suffixes]
    assert.equal(allCn.length, 3)
    assert.equal(allCn.filter((a) => a.fractured).length, 1)
    assert.equal(allCn.filter((a) => a.source === 'crafted').length, 1)
    assert.equal(importedCn.session.variant.kind, 'fractured')
    assert.ok(importedCn.diagnostics.matchedCount >= 2)

    // 国际服英文稀有头盔 + 孔色连接 + 双势力 + 品质
    const enHelmet = enDataset.bases.find((b) => b.itemClass === 'Helmet' && b.allowedVariants.includes('influenced') && b.socketLimit === 4)
    assert.ok(enHelmet)
    const enHelmText = [
      'Item Class: Helmets',
      'Rarity: Rare',
      'Doom Crown',
      enHelmet.name,
      '--------',
      'Quality: +20% (augmented)',
      '--------',
      'Sockets: R-R-G B',
      '--------',
      'Item Level: 86',
      '--------',
      '+90 to maximum Life',
      '+40% to Fire Resistance',
      '--------',
      'Shaper Item',
      'Elder Item'
    ].join('\n')
    const importedEn = parseClipboardToManualSession(enDataset, enHelmText, { seed: 202 })
    assert.equal(importedEn.session.baseId, enHelmet.id)
    assert.equal(importedEn.session.state.quality, 20)
    assert.deepEqual(importedEn.session.state.sockets.map((s) => s.color), ['R', 'R', 'G', 'B'])
    assert.deepEqual(importedEn.session.state.links.map((g) => g.length), [3, 1])
    assert.deepEqual(importedEn.session.state.influences, ['shaper', 'elder'])
    assert.equal(importedEn.session.variant.kind, 'influenced')
  })

  test('无法精确映射的特殊词缀保留为 unmapped: true（占槽位保留原文）并返回 diagnostics 摘要，且跨通货规范化不丢弃', () => {
    const coralRing = cnDataset.bases.find((b) => b.name === '珊瑚戒指')
    const textWithUnmapped = [
      '物品类别: 戒指',
      '稀有度: 稀有',
      '特殊赛季戒',
      '珊瑚戒指',
      '--------',
      '物品等级: 85',
      '--------',
      '+24 最大生命 (implicit)',
      '--------',
      '+75 最大生命',
      '测试专属赛季无法识别词缀 +999 幸运值'
    ].join('\n')
    const imported = parseClipboardToManualSession(cnDataset, textWithUnmapped, { seed: 303 })
    assert.equal(imported.diagnostics.unmappedCount, 1)
    assert.equal(imported.diagnostics.unmappedLines.length, 1)
    assert.match(imported.diagnostics.unmappedLines[0].text, /测试专属赛季无法识别词缀/)
    const allAffixes = [...imported.session.state.prefixes, ...imported.session.state.suffixes]
    const unmapped = allAffixes.find((a) => a.unmapped)
    assert.ok(unmapped, 'unmapped 词缀必须保留在真实前后缀槽位中')
    assert.equal(unmapped.unmapped, true)
    assert.equal(unmapped.source, 'unmapped')
    assert.match(unmapped.rolledText, /测试专属赛季无法识别词缀/)

    // 验证后续使用普通通货（如崇高石添加词缀）经 normalizeCraftState 后 unmapped 仍严格保留
    const afterExalt = applyManualCurrency(cnDataset, imported.session, 'currency:exalted')
    const allAfter = [...afterExalt.session.state.prefixes, ...afterExalt.session.state.suffixes]
    const preserved = allAfter.find((a) => a.unmapped === true)
    assert.ok(preserved, 'normalizeCraftState 必须保留 unmapped: true')
    assert.equal(preserved.rolledText, unmapped.rolledText)
  })

  test('exportSessionToItemText 导出标准 POE/PoB 文本且支持与导入往返一致', () => {
    const gloves = cnDataset.bases.find((b) => b.itemClass === 'Gloves' && b.socketLimit === 4 && b.allowedVariants.includes('normal'))
    assert.ok(gloves)
    let session = createManualSession(cnDataset, { baseId: gloves.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 404 })
    session = executeManualEdit(cnDataset, session, { type: 'setQuality', quality: 20 }).session
    session = executeManualEdit(cnDataset, session, { type: 'setSocketsAndLinks', sockets: 'R-G-B-W' }).session
    const exarchFamily = cnDataset.eldritchImplicitFamilies.find((f) => f.source === 'exarch' && f.itemClasses.includes('Gloves'))
    session = executeManualEdit(cnDataset, session, { type: 'setEldritchImplicit', source: 'exarch', familyId: exarchFamily.id, tier: 4 }).session
    session = applyManualCurrency(cnDataset, session, 'currency:alchemy').session
    session = executeManualEdit(cnDataset, session, { type: 'setFlags', split: true, corrupted: true }).session

    const exported = exportSessionToItemText(session, null, { dataset: cnDataset })
    assert.match(exported, /Item Class: Gloves/)
    assert.match(exported, /Rarity: Rare/)
    assert.match(exported, /Quality: \+20%/)
    assert.match(exported, /Sockets: R-G-B-W/)
    assert.match(exported, /Item Level: 86/)
    assert.match(exported, /Implicits: 1/)
    assert.match(exported, /\{exarch\}/)
    assert.match(exported, /Searing Exarch Item/)
    assert.match(exported, /Split/)
    assert.match(exported, /Corrupted/)

    // 往返解析验证
    const roundtrip = parseClipboardToManualSession(cnDataset, exported, { seed: 405 })
    assert.equal(roundtrip.session.baseId, gloves.id)
    assert.equal(roundtrip.session.itemLevel, 86)
    assert.equal(roundtrip.session.state.quality, 20)
    assert.equal(roundtrip.session.state.split, true)
    assert.equal(roundtrip.session.state.corrupted, true)
    assert.deepEqual(roundtrip.session.state.sockets.map((s) => s.color), ['R', 'G', 'B', 'W'])
    assert.equal(roundtrip.session.state.eldritchImplicits.exarch?.familyId, exarchFamily.id)
  })

  test('国服 79 级召集法杖原样剪贴板文本端到端解析（手动模拟 + 目标解析 + 做装推理 + 国际服简体模式无繁体泄露）', async (t) => {
    const convokingWandCnText = [
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '忧伤 魔针',
      '召集法杖',
      '--------',
      '法杖',
      '品质: +20% (augmented)',
      '物理伤害: 34-62 (augmented)',
      '攻击暴击率: 8.00%',
      '每秒攻击次数: 1.50',
      '--------',
      '需求:',
      '等级: 72',
      '智慧: 242',
      '--------',
      '插槽: G-B-B ',
      '--------',
      '物品等级: 79',
      '--------',
      '召唤生物的伤害提高 30%',
      '--------',
      '召唤生物的伤害提高 93%',
      '+25% 全域暴击伤害加成',
      '所有法术主动技能石等级 +1',
      '所有召唤生物主动技能石等级 +1',
      '每击败一名敌人获得7点魔力',
      '召唤生物的攻击和施法速度加快 21%',
      '--------',
      '分裂之物',
      '--------',
      '出售获得通货:非绑定'
    ].join('\n')

    const expectedConvokingCn = cnDataset.bases.find((b) => b.sourceId === 'Convoking_Wand')
    const expectedConvokingEn = enDataset.bases.find((b) => b.sourceId === 'Convoking_Wand')
    assert.ok(expectedConvokingCn && expectedConvokingEn)

    // 1. 国服手动模拟导入：精准识别 Convoking_Wand (需求等级 72)，剥离无 (implicit) 基底并还原 30%，6 词全认无丢词
    const manualCn = parseClipboardToManualSession(cnDataset, convokingWandCnText, { seed: 1 })
    assert.equal(manualCn.session.baseId, expectedConvokingCn.id, '必须消歧为需求等级 72 的 Convoking_Wand，不能错选 50 级 Convening_Wand')
    assert.equal(manualCn.session.itemLevel, 79)
    assert.equal(manualCn.session.state.baseImplicits.length, 1)
    assert.equal(manualCn.session.state.baseImplicits[0].rolledText, '召唤生物的伤害提高 30%')
    assert.deepEqual(manualCn.session.state.baseImplicits[0].rolledValues, [30])
    assert.equal(manualCn.session.state.prefixes.length, 3)
    assert.equal(manualCn.session.state.suffixes.length, 3)
    assert.equal(manualCn.diagnostics.matchedCount, 6)
    assert.equal(manualCn.diagnostics.unmappedCount, 0)
    assert.deepEqual(manualCn.diagnostics.warnings, [])
    assert.ok(manualCn.session.state.prefixes.some((a) => a.rolledText === '召唤生物的伤害提高 93%'))
    assert.ok(manualCn.session.state.prefixes.some((a) => a.rolledText === '所有法术主动技能石等级 +1'))
    assert.ok(manualCn.session.state.prefixes.some((a) => a.rolledText === '所有召唤生物主动技能石等级 +1'))
    assert.ok(manualCn.session.state.suffixes.some((a) => a.rolledText === '+25% 全域暴击伤害加成'))
    assert.ok(manualCn.session.state.suffixes.some((a) => a.rolledText === '每击败一名敌人获得7点魔力'))
    assert.ok(manualCn.session.state.suffixes.some((a) => a.rolledText === '召唤生物的攻击和施法速度加快 21%'))

    // 2. 国服装备方案推理目标解析 + stagedOptimizer 合法路径求解
    const targetCn = parseFinishedItemTarget(cnDataset, convokingWandCnText)
    assert.equal(targetCn.baseId, expectedConvokingCn.id)
    assert.equal(targetCn.itemLevel, 79)
    assert.equal(targetCn.unmappedLines.length, 0)
    assert.equal(targetCn.explicitTargets.length, 6)
    assert.equal(targetCn.explicitTargets.filter((item) => item.affixType === 'prefix').length, 3)
    assert.equal(targetCn.explicitTargets.filter((item) => item.affixType === 'suffix').length, 3)
    assert.ok(targetCn.explicitTargets.every((item) => item.providerChannels.includes('自然')), '6 条自然池词缀均应带「自然」来源通道')

    const optRes = await optimizeFinishedEquipment({
      baseId: targetCn.baseId,
      itemLevel: targetCn.itemLevel,
      variantMode: 'auto',
      variant: targetCn.variant,
      explicitTargets: targetCn.explicitTargets,
      eldritchTargets: targetCn.eldritchTargets
    }, cnDataset, {
      'currency:chaos': 1,
      'currency:divine': 200,
      'currency:exalted': 15,
      'currency:annul': 10,
      'currency:alteration': 0.1,
      'currency:augmentation': 0.05,
      'currency:transmutation': 0.02,
      'currency:regal': 0.5,
      'currency:scouring': 0.4,
      'currency:alchemy': 0.1,
      'currency:fracturing-orb': 1200,
      'currency:wild-lifeforce': 0.03,
      'currency:vivid-lifeforce': 0.04,
      'currency:primal-lifeforce': 0.03
    }, { dcRate: 200, quickSamples: 500 })
    assert.equal(optRes.valid, true)
    assert.ok(Array.isArray(optRes.plans) && optRes.plans.length > 0, '完整 6 词召集法杖应能正常产出合法做装路径')

    // 3. 国际服无汉化词典时直接粘贴国服文本仍可跨服识别 Convoking Wand 与全部 6 词缀
    const targetEnNoLoc = parseFinishedItemTarget(enDataset, convokingWandCnText)
    assert.equal(targetEnNoLoc.baseId, expectedConvokingEn.id)
    assert.equal(targetEnNoLoc.baseName, 'Convoking Wand')
    assert.equal(targetEnNoLoc.explicitTargets.length, 6)
    assert.equal(targetEnNoLoc.unmappedLines.length, 0)

    // 4. 国际服简体中文汉化模式（含多条目歧义与台服繁体别名）：手动作装与最优路径试算均输出规范简体中文，绝不泄露台服繁体
    const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'craft-convoking-loc-'))
    t.after(async () => {
      await rm(storageRoot, { recursive: true, force: true })
    })
    const hash = (value) => createHash('sha256').update(value).digest('hex')
    const locEntry = (table, id, field, en, cn, tw, extra = {}) => ({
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
    const runtime = new LocalizationRuntime({
      serverId: 'international',
      entries: () => [
        locEntry('baseitemtypes', 'Metadata/Items/Weapons/OneHandWeapons/Wands/WandAtlas1', 'Name', 'Convoking Wand', '召集法杖', '召集法杖'),
        locEntry('item_stat_descriptions', 'stat:minion_dmg_a', 'Text', 'Minions deal {0}% increased Damage', '召唤生物的伤害提高 {0}%', '增加 {0}% 召喚物所造成的傷害', {
          stats: { ids: ['minion_damage_+%'], variants: [{ condition: '1|#', handlers: '' }] }
        }),
        locEntry('item_stat_descriptions', 'stat:minion_dmg_b', 'Text', 'Minions deal {0}% increased Damage', '召唤生物伤害提高 {0}%', '增加 {0}% 召喚物所造成的傷害', {
          stats: { ids: ['minion_damage_+%_alt'], variants: [{ condition: '1|#', handlers: '' }] }
        }),
        locEntry('item_stat_descriptions', 'stat:spell_gem', 'Text', '+{0} to Level of all Spell Skill Gems', '所有法术主动技能石等级 +{0}', '所有法術技能寶石等級 +{0}', {
          stats: { ids: ['all_spell_skill_gem_level_+'], variants: [{ condition: '1|#', handlers: '' }] }
        }),
        locEntry('item_stat_descriptions', 'stat:minion_gem', 'Text', '+{0} to Level of all Minion Skill Gems', '所有召唤生物主动技能石等级 +{0}', '所有召喚物技能寶石等級 +{0}', {
          stats: { ids: ['all_minion_skill_gem_level_+'], variants: [{ condition: '1|#', handlers: '' }] }
        })
      ],
      revision: () => 'r-convoking-cn-sim',
      statusProvider: () => ({ mode: 'simplified', mappingState: 'ready' })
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

    const intlTarget = await service.parseOptimizerTarget(convokingWandCnText)
    assert.equal(intlTarget.baseName, 'Convoking Wand')
    assert.equal(intlTarget.displayBaseName, '召集法杖')
    assert.equal(intlTarget.explicitTargets.length, 6)
    assert.equal(intlTarget.unmappedLines.length, 0)
    assert.ok(intlTarget.explicitTargets.some((item) => item.text === '召唤生物的伤害提高 93%'), '简体模式必须回显规范简体「召唤生物的伤害提高 93%」')
    assert.equal(intlTarget.explicitTargets.some((item) => /[召喚傷害]/.test(item.text) && item.text.includes('召喚')), false, '简体模式绝不能泄露台服繁体文案')
    assert.ok(intlTarget.explicitTargets.every((item) => item.providerChannels.includes('自然')))

    const intlManual = service.importClipboardSession(convokingWandCnText, { seed: 2 })
    assert.equal(intlManual.base.name, 'Convoking Wand')
    assert.equal(intlManual.state.baseImplicits[0].displayText, '召唤生物的伤害提高 30%')
    assert.equal(intlManual.state.prefixes.length, 3)
    assert.equal(intlManual.state.suffixes.length, 3)
    assert.equal(intlManual.diagnostics.unmappedCount, 0)
    assert.ok(intlManual.state.prefixes.some((a) => a.displayText === '召唤生物的伤害提高 93%'))
  })

  test('国服同名底材精准消歧（召集法杖 / 龙骨细剑 / 丝绒手套 / 丝绸手套）与无基底装备不误剥离显式词缀', () => {
    // 1. 召集法杖 50 级（Convening_Wand）vs 72 级（Convoking_Wand）
    const conveningText = [
      '物品类别: 法杖', '稀 有 度: 稀有', '测试 魔杖', '召集法杖',
      '--------', '物理伤害: 25-47', '--------', '需求:', '等级: 50', '智慧: 183',
      '--------', '物品等级: 62', '--------', '召唤生物的伤害提高 22%',
      '--------', '所有法术主动技能石等级 +1'
    ].join('\n')
    const conveningRes = parseClipboardToManualSession(cnDataset, conveningText, { seed: 11 })
    assert.equal(cnDataset.bases.find((b) => b.id === conveningRes.session.baseId)?.sourceId, 'Convening_Wand')
    assert.equal(conveningRes.session.state.baseImplicits[0].rolledValues[0], 22)
    assert.equal(conveningRes.session.state.prefixes.length, 1)

    // 2. 龙骨细剑 37 级（Wyrmbone_Rapier）vs 58 级（Dragonbone_Rapier）
    const dragonboneText = [
      '物品类别: 细剑', '稀 有 度: 稀有', '测试 细剑', '龙骨细剑',
      '--------', '物理伤害: 19-75', '--------', '需求:', '等级: 58', '敏捷: 185',
      '--------', '物品等级: 80', '--------', '+25% 全域暴击伤害加成',
      '--------', '+30% 全域暴击伤害加成'
    ].join('\n')
    const dragonboneRes = parseClipboardToManualSession(cnDataset, dragonboneText, { seed: 12 })
    assert.equal(cnDataset.bases.find((b) => b.id === dragonboneRes.session.baseId)?.sourceId, 'Dragonbone_Rapier')

    // 3. 丝绒手套（无基底）：84 级闪避 Velour_Gloves vs 12 级护盾 Velvet_Gloves，且唯一显式段落绝不误剥离
    const velourText = [
      '物品类别: 手套', '稀 有 度: 稀有', '测试 护手', '丝绒手套',
      '--------', '闪避值: 380', '--------', '需求:', '等级: 84', '敏捷: 144',
      '--------', '物品等级: 85', '--------', '+75 最大生命', '+40% 火焰抗性',
      '--------', '出售获得通货:绑定'
    ].join('\n')
    const velourRes = parseClipboardToManualSession(cnDataset, velourText, { seed: 13 })
    assert.equal(cnDataset.bases.find((b) => b.id === velourRes.session.baseId)?.sourceId, 'Velour_Gloves')
    assert.equal(velourRes.session.state.prefixes.length, 1)
    assert.equal(velourRes.session.state.suffixes.length, 1)
    assert.equal(velourRes.diagnostics.unmappedCount, 0)

    const velvetText = [
      '物品类别: 手套', '稀 有 度: 稀有', '测试 布手', '丝绒手套',
      '--------', '能量护盾: 20', '--------', '需求:', '等级: 12', '智慧: 21',
      '--------', '物品等级: 50', '--------', '+30 最大生命'
    ].join('\n')
    const velvetRes = parseClipboardToManualSession(cnDataset, velvetText, { seed: 14 })
    assert.equal(cnDataset.bases.find((b) => b.id === velvetRes.session.baseId)?.sourceId, 'Velvet_Gloves')

    // 4. 丝绸手套：25 级无基底 Silk_Gloves vs 70 级带法术伤基底 Fingerless_Silk_Gloves
    const fingerlessText = [
      '物品类别: 手套', '稀 有 度: 稀有', '测试 丝手', '丝绸手套',
      '--------', '能量护盾: 55', '--------', '需求:', '等级: 70', '智慧: 95',
      '--------', '物品等级: 84', '--------', '法术伤害提高 24%',
      '--------', '+70 最大生命', '+42% 闪电抗性'
    ].join('\n')
    const fingerlessRes = parseClipboardToManualSession(cnDataset, fingerlessText, { seed: 15 })
    assert.equal(cnDataset.bases.find((b) => b.id === fingerlessRes.session.baseId)?.sourceId, 'Fingerless_Silk_Gloves')
    assert.equal(fingerlessRes.session.state.baseImplicits[0].rolledValues[0], 24)
    assert.equal(fingerlessRes.session.state.prefixes.length + fingerlessRes.session.state.suffixes.length, 2)

    // 5. 白装带无后缀基底不误转为显式词缀
    const normalWandText = [
      '物品类别: 法杖', '稀 有 度: 普通', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 84', '--------', '召唤生物的伤害提高 29%'
    ].join('\n')
    const normalWand = parseClipboardToManualSession(cnDataset, normalWandText, { seed: 16 })
    assert.equal(normalWand.session.state.rarity, 'normal')
    assert.equal(normalWand.session.state.prefixes.length, 0)
    assert.equal(normalWand.session.state.suffixes.length, 0)
    assert.equal(normalWand.session.state.baseImplicits[0].rolledValues[0], 29)
  })

  test('系统性国服官中/台服词缀归一化（主动技能石变体、无空格/多空格数字、同义词、辅助技能石防误伤、Ctrl+Alt+C 与低物等精华高档位）', () => {
    // 1. 各类所有[类型]技能石（省略「主动」/词序差异）+ 带空格数字 + 同义词 + 繁体 + 备注与绑定行过滤
    const cnVariantWand = [
      '物品类别: 法杖', '稀 有 度: 稀有', '变体 魔杖', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 82',
      '--------', '召唤生物的伤害提高 28%',
      '--------',
      '所有法术技能石等级 +1',
      '所有物理法术主动技能石等级 +1',
      '增加 90% 召喚物所造成的傷害',
      '+28% 全域暴击加成',
      '每击败一名敌人获得 8 点魔力',
      '召唤生物的攻击和施法速度加快 20%',
      '--------',
      '分裂之物',
      '--------',
      '出售获得通货:绑定',
      'Note: ~b/o 15 divine'
    ].join('\n')
    const varRes = parseClipboardToManualSession(cnDataset, cnVariantWand, { seed: 21 })
    assert.equal(varRes.diagnostics.matchedCount, 6)
    assert.equal(varRes.diagnostics.unmappedCount, 0)
    assert.equal(varRes.session.state.prefixes.length, 3)
    assert.equal(varRes.session.state.suffixes.length, 3)

    // 2. 火焰/冰霜/闪电/混沌法术技能石省略「主动」均可跨服解析到国际服数据集，且防具/饰品同义词（冰冷抗性/每秒再生生命）双服均识别
    const elemGemWand = [
      '物品类别: 法杖', '稀 有 度: 稀有', '元素 魔杖', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 82',
      '--------', '召唤生物的伤害提高 26%',
      '--------',
      '所有火焰法术技能石等级 +1',
      '+28% 全域暴击加成',
      '每击败一名敌人获得 8 点魔力'
    ].join('\n')
    const elemCn = parseClipboardToManualSession(cnDataset, elemGemWand, { seed: 22 })
    assert.equal(elemCn.diagnostics.matchedCount, 3)
    assert.equal(elemCn.diagnostics.unmappedCount, 0)
    const elemEn = parseClipboardToManualSession(enDataset, elemGemWand, { seed: 23 })
    assert.equal(elemEn.diagnostics.matchedCount, 3)
    assert.equal(elemEn.diagnostics.unmappedCount, 0)

    const synRingText = [
      '物品类别: 戒指', '稀 有 度: 稀有', '同义 戒指', '珊瑚戒指',
      '--------', '物品等级: 84',
      '--------', '+28 最大生命',
      '--------',
      '+35% 冰冷抗性',
      '每秒再生 50 生命'
    ].join('\n')
    const synRingCn = parseClipboardToManualSession(cnDataset, synRingText, { seed: 231 })
    assert.equal(synRingCn.diagnostics.matchedCount, 2)
    assert.equal(synRingCn.diagnostics.unmappedCount, 0)
    assert.equal(synRingCn.session.state.baseImplicits[0].rolledValues[0], 28)
    const synRingEn = parseClipboardToManualSession(enDataset, synRingText, { seed: 232 })
    assert.equal(synRingEn.diagnostics.matchedCount, 2)
    assert.equal(synRingEn.diagnostics.unmappedCount, 0)

    // 2b. 星团珠宝（无基底 + 附魔 + 说明段落）不误剥离显式词缀
    const clusterText = [
      '物品类别: 珠宝', '稀 有 度: 稀有', '测试 星团', '大型星团珠宝',
      '--------', '物品等级: 84',
      '--------', '增加 8 个天赋技能 (enchant)',
      '--------',
      '增加的小天赋还获得：+9 最大生命',
      '增加的小天赋还获得：+7 力量',
      '--------',
      '放入天赋树上配置好的大型珠宝槽。增加的天赋跟珠宝范围无关。可以右键点击从插槽中移除。'
    ].join('\n')
    const clusterRes = parseClipboardToManualSession(cnDataset, clusterText, { seed: 233 })
    assert.equal(clusterRes.session.state.prefixes.length, 1)
    assert.equal(clusterRes.session.state.suffixes.length, 1)
    assert.equal(clusterRes.diagnostics.unmappedCount, 0)

    // 3. 防误伤：含「辅助技能石」词缀绝不被错配成主动技能石
    const supportGemWand = [
      '物品类别: 法杖', '稀 有 度: 稀有', '辅助 魔杖', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 84',
      '--------', '召唤生物的伤害提高 28%',
      '--------', '此物品上装备的辅助技能石等级 +2 (crafted)'
    ].join('\n')
    const supRes = parseClipboardToManualSession(cnDataset, supportGemWand, { seed: 24 })
    assert.equal(supRes.diagnostics.matchedCount, 1)
    assert.match(supRes.session.state.prefixes[0].text, /辅助技能石等级/)

    // 4. 低物等（ilvl 75）跨来源破空精华高档位：施法速度 31%（自然 T1 需 ilvl 83，破空精华 minIlvl 65）与法术暴击 115%（超自然 T1 109%）
    const essenceWand = [
      '物品类别: 法杖', '稀 有 度: 稀有', '精华 魔杖', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 75',
      '--------', '召唤生物的伤害提高 30%',
      '--------',
      '施法速度加快 31%',
      '法术暴击几率提高 115%'
    ].join('\n')
    const essenceTarget = parseFinishedItemTarget(cnDataset, essenceWand)
    assert.equal(essenceTarget.unmappedLines.length, 0)
    assert.equal(essenceTarget.explicitTargets.length, 2)
    const castTarget = essenceTarget.explicitTargets.find((item) => /施法速度/.test(item.name))
    const critTarget = essenceTarget.explicitTargets.find((item) => /法术暴击几率/.test(item.name))
    assert.ok(castTarget && castTarget.providerChannels.includes('精华'), 'ilvl 75 下 31% 施速超出自然池上限，必须识别为合法精华档')
    assert.ok(critTarget && critTarget.providerChannels.includes('精华'), 'ilvl 75 下 115% 法爆超自然 T1，必须识别为合法精华档并保留自然降档选项')
    assert.ok(critTarget.availableTiers.length >= 2, '精华高档位下方应保留合法自然档供玩家降档')

    // 5. Ctrl+Alt+C 详细词缀格式回归
    const detailedWand = [
      '物品类别: 法杖', '稀 有 度: 稀有', '详细 魔针', '召集法杖',
      '--------', '需求:', '等级: 72', '智慧: 242',
      '--------', '物品等级: 79',
      '--------',
      '{ 基底属性 — 伤害, 召唤生物 }',
      '召唤生物的伤害提高 30(26-30)%',
      '--------',
      '{ 破碎的 前缀属性 "女王的" (等阶：2) — 伤害, 召唤生物 }',
      '召唤生物的伤害提高 93(85-99)%',
      '{ 前缀属性 "导师的" (等阶：1) — 施法, 宝石 }',
      '所有法术主动技能石等级 +1',
      '{ 前缀属性 "严格的" (等阶：1) — 召唤生物, 宝石 }',
      '所有召唤生物主动技能石等级 +1',
      '{ 后缀属性 "挑衅之" (等阶：2) — 攻击, 施法, 速度, 召唤生物 }',
      '召唤生物的攻击和施法速度加快 21(20-22)%',
      '--------',
      '分裂之物',
      '--------',
      '出售获得通货:非绑定'
    ].join('\n')
    const detailedRes = parseFinishedItemTarget(cnDataset, detailedWand)
    assert.equal(detailedRes.unmappedLines.length, 0)
    assert.equal(detailedRes.explicitTargets.length, 4)
    assert.equal(detailedRes.variant.kind, 'fractured')
    assert.equal(detailedRes.explicitTargets.filter((item) => item.isFracturedOnSource).length, 1)
  })

  test('红队分段边界回归：无 (enchant) 庄园双行/劫盗附魔、未知尾部提示段、0 显式词缀稀有基底胚子与 crafted/fractured 标签保护', () => {
    // [P1-1a] 无 (enchant) 后缀的庄园双行品质附魔 + 6 词瓦尔法衣（含双行复合 ES），绝不挤丢真前缀
    const harvestEnchantRegalia = [
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '星辉 圣袍',
      '瓦尔法衣',
      '--------',
      '品质: +20% (augmented)',
      '能量护盾: 680 (augmented)',
      '--------',
      '需求:',
      '等级: 68',
      '智慧: 194',
      '--------',
      '物品等级: 86',
      '--------',
      '品质不会增加防御属性',
      '每 2% 品质增加 +1 最大生命',
      '--------',
      '+95 最大能量护盾',
      '该装备的能量护盾提高 105%',
      '该装备的能量护盾提高 40%',
      '晕眩回复和格挡回复提高 16%',
      '+42% 火焰抗性',
      '+44% 冰霜抗性',
      '+41% 闪电抗性'
    ].join('\n')
    const harvestManual = parseClipboardToManualSession(cnDataset, harvestEnchantRegalia, { seed: 31 })
    assert.equal(harvestManual.session.state.enchanted, true)
    assert.match(harvestManual.session.state.qualityEffect, /品质不会增加防御属性/)
    assert.match(harvestManual.session.state.qualityEffect, /每 2% 品质增加 \+1 最大生命/)
    assert.equal(harvestManual.session.state.prefixes.length, 3)
    assert.equal(harvestManual.session.state.suffixes.length, 3)
    assert.equal(harvestManual.diagnostics.matchedCount, 6)
    assert.equal(harvestManual.diagnostics.unmappedCount, 0)
    assert.deepEqual(harvestManual.diagnostics.warnings, [])
    const harvestTarget = parseFinishedItemTarget(cnDataset, harvestEnchantRegalia)
    assert.equal(harvestTarget.explicitTargets.length, 6)
    assert.equal(harvestTarget.unmappedLines.length, 0)

    // [P1-1b] 无 (enchant) 后缀的劫盗裁剪石附魔（词缀数值幅度提高）归入附魔，不占前缀槽位
    const heistEnchantRegalia = [
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '劫盗 圣袍',
      '瓦尔法衣',
      '--------',
      '物品等级: 86',
      '--------',
      '防御词缀的数值幅度提高 8%',
      '--------',
      '+95 最大能量护盾',
      '该装备的能量护盾提高 105%',
      '+42% 火焰抗性'
    ].join('\n')
    const heistManual = parseClipboardToManualSession(cnDataset, heistEnchantRegalia, { seed: 32 })
    assert.equal(heistManual.session.state.enchanted, true)
    assert.match(heistManual.session.state.qualityEffect, /防御词缀的数值幅度提高 8%/)
    assert.equal(heistManual.session.state.prefixes.length, 2)
    assert.equal(heistManual.session.state.suffixes.length, 1)
    assert.equal(heistManual.diagnostics.matchedCount, 3)
    assert.equal(heistManual.diagnostics.unmappedCount, 0)

    // [P1-2] 原生基底装备遇到未收录尾部提示段时，绝不把真显式词缀吞进 implicitEntries
    const unknownTailWand = [
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '尾部测试 魔杖',
      '召集法杖',
      '--------',
      '需求:',
      '等级: 72',
      '智慧: 242',
      '--------',
      '物品等级: 84',
      '--------',
      '召唤生物的伤害提高 30%',
      '--------',
      '所有法术主动技能石等级 +1',
      '所有召唤生物主动技能石等级 +1',
      '--------',
      '某些未收录的新赛季提示文本'
    ].join('\n')
    const tailManual = parseClipboardToManualSession(cnDataset, unknownTailWand, { seed: 33 })
    assert.equal(tailManual.session.state.baseImplicits[0].rolledValues[0], 30)
    assert.equal(tailManual.session.state.prefixes.length, 2)
    assert.equal(tailManual.diagnostics.matchedCount, 2)
    assert.equal(tailManual.diagnostics.unmappedCount, 0)
    assert.ok(tailManual.session.state.prefixes.some((a) => a.rolledText === '所有法术主动技能石等级 +1'))
    assert.ok(tailManual.session.state.prefixes.some((a) => a.rolledText === '所有召唤生物主动技能石等级 +1'))

    // [P1-2b] 原生基底 + 同名显式前缀（93%）+ 未知尾部提示段，同样绝不误吞显式前缀
    const sameTemplateTailWand = [
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '同名尾部 魔杖',
      '召集法杖',
      '--------',
      '需求:',
      '等级: 72',
      '智慧: 242',
      '--------',
      '物品等级: 84',
      '--------',
      '召唤生物的伤害提高 30%',
      '--------',
      '召唤生物的伤害提高 93%',
      '--------',
      '某些未收录的新赛季提示文本'
    ].join('\n')
    const sameTailManual = parseClipboardToManualSession(cnDataset, sameTemplateTailWand, { seed: 34 })
    assert.equal(sameTailManual.session.state.baseImplicits[0].rolledValues[0], 30)
    assert.equal(sameTailManual.session.state.prefixes.length, 1)
    assert.equal(sameTailManual.session.state.prefixes[0].rolledText, '召唤生物的伤害提高 93%')
    assert.equal(sameTailManual.diagnostics.unmappedCount, 0)

    // [P2-1] 剥离成 0 显式词缀的稀有/魔法基底胚子，唯一基底段正确识别为 baseImplicits 而非 T6 显式前缀
    for (const [rarityLabel, expectedRarity] of [['稀有', 'rare'], ['魔法', 'magic']]) {
      const zeroExplicitWand = [
        '物品类别: 法杖',
        `稀 有 度: ${rarityLabel}`,
        ...(expectedRarity === 'rare' ? ['剥空 魔杖', '召集法杖'] : ['召集法杖']),
        '--------',
        '需求:',
        '等级: 72',
        '智慧: 242',
        '--------',
        '物品等级: 86',
        '--------',
        '召唤生物的伤害提高 30%'
      ].join('\n')
      const zeroRes = parseClipboardToManualSession(cnDataset, zeroExplicitWand, { seed: 35 })
      assert.equal(zeroRes.session.state.rarity, expectedRarity)
      assert.equal(zeroRes.session.state.baseImplicits[0].rolledValues[0], 30)
      assert.equal(zeroRes.session.state.prefixes.length, 0)
      assert.equal(zeroRes.session.state.suffixes.length, 0)
    }

    // [P2-2] 带 (crafted)/(fractured) 标签且文案与基底同名的词缀绝不会被误判为基底
    const craftedSameNameWand = [
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '工艺同名 魔杖',
      '召集法杖',
      '--------',
      '需求:',
      '等级: 72',
      '智慧: 242',
      '--------',
      '物品等级: 84',
      '--------',
      '召唤生物的伤害提高 30% (crafted)'
    ].join('\n')
    const craftedSameRes = parseClipboardToManualSession(cnDataset, craftedSameNameWand, { seed: 36 })
    assert.equal(craftedSameRes.session.state.prefixes.length, 1)
    assert.equal(craftedSameRes.session.state.prefixes[0].source, 'crafted')
  })

  test('二轮红队回归：腐化/古灵/催化/3段带野兽势绝不误删、忆境未知尾段不吞显式词缀、20%催化0显式紫晶戒正确识别基底', () => {
    // [P1-A.1] 腐化瓦尔法衣：腐化基底 + 显式「赋予 20 级猫之势技能」+ 已腐化
    const vaalCatRegalia = [
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '腐化 圣袍',
      '瓦尔法衣',
      '--------',
      '物品等级: 86',
      '--------',
      '+19% 混沌抗性',
      '--------',
      '赋予 20 级猫之势技能',
      '--------',
      '已腐化'
    ].join('\n')
    const vaalCatManual = parseClipboardToManualSession(cnDataset, vaalCatRegalia, { seed: 41 })
    assert.ok(vaalCatManual.session.state.vaalImplicit, '腐化基底必须正确识别为 vaalImplicit')
    assert.equal(vaalCatManual.session.state.vaalImplicit.rolledValues[0], 19)
    assert.equal(vaalCatManual.diagnostics.unmappedCount, 1)
    assert.match(vaalCatManual.diagnostics.unmappedLines[0].text, /猫之势/)
    const vaalCatTarget = parseFinishedItemTarget(cnDataset, vaalCatRegalia)
    assert.equal(vaalCatTarget.unmappedLines.length, 0)
    assert.equal(vaalCatTarget.explicitTargets.length, 1)
    assert.equal(vaalCatTarget.explicitTargets[0].goalId, 'beast-aspect:cat:20')

    // [P1-A.2] 古灵瓦尔法衣：焚界基底 + 显式「赋予 20 级猫之势技能」+ 焚界者物品
    const eldritchCatRegalia = [
      '物品类别: 胸甲',
      '稀 有 度: 稀有',
      '焚界 圣袍',
      '瓦尔法衣',
      '--------',
      '物品等级: 86',
      '--------',
      '+1% 冰霜抗性上限',
      '--------',
      '赋予 20 级猫之势技能',
      '--------',
      '焚界者物品'
    ].join('\n')
    const eldritchCatManual = parseClipboardToManualSession(cnDataset, eldritchCatRegalia, { seed: 42 })
    assert.ok(eldritchCatManual.session.state.eldritchImplicits.exarch, '焚界基底必须正确识别，绝不反转为显式词缀')
    assert.equal(eldritchCatManual.diagnostics.unmappedCount, 1)
    const eldritchCatTarget = parseFinishedItemTarget(cnDataset, eldritchCatRegalia)
    assert.ok(eldritchCatTarget.eldritchTargets.exarch)
    assert.equal(eldritchCatTarget.explicitTargets.length, 1)
    assert.equal(eldritchCatTarget.explicitTargets[0].goalId, 'beast-aspect:cat:20')

    // [P1-A.3] 20% 抗性催化紫晶戒指：催化放大基底 +22% 混沌抗性（3.30 基底 13-19% 经 20% 催化最高 22%）+ 显式「赋予 20 级猫之势技能」
    const catRingWithAspect = [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      '催化 猫戒',
      '紫晶戒指',
      '--------',
      '品质（抗性词缀）: +20% (augmented)',
      '--------',
      '物品等级: 84',
      '--------',
      '+22% 混沌抗性',
      '--------',
      '赋予 20 级猫之势技能'
    ].join('\n')
    const catRingManual = parseClipboardToManualSession(cnDataset, catRingWithAspect, { seed: 43 })
    assert.equal(catRingManual.session.state.baseImplicits[0].rolledValues[0], 22)
    assert.equal(catRingManual.diagnostics.unmappedCount, 1)
    const catRingTarget = parseFinishedItemTarget(cnDataset, catRingWithAspect)
    assert.equal(catRingTarget.explicitTargets.length, 1)
    assert.equal(catRingTarget.explicitTargets[0].goalId, 'beast-aspect:cat:20')

    // [P1-A.4] 3 段召集法杖（未识别附魔 + 原生基底 30% + 显式「赋予 20 级猫之势技能」）：原生基底与猫之势均完整保留
    const threeSecAspectWand = [
      '物品类别: 法杖',
      '稀 有 度: 稀有',
      '三段 猫杖',
      '召集法杖',
      '--------',
      '需求:',
      '等级: 72',
      '智慧: 242',
      '--------',
      '物品等级: 84',
      '--------',
      '冰霜技能的冷却回复速度加快 12%',
      '--------',
      '召唤生物的伤害提高 30%',
      '--------',
      '赋予 20 级猫之势技能'
    ].join('\n')
    const threeSecManual = parseClipboardToManualSession(cnDataset, threeSecAspectWand, { seed: 44 })
    assert.equal(threeSecManual.session.state.baseImplicits[0].rolledValues[0], 30)
    const threeSecTarget = parseFinishedItemTarget(cnDataset, threeSecAspectWand)
    assert.ok(threeSecTarget.explicitTargets.some((item) => item.goalId === 'beast-aspect:cat:20'), '猫之势绝不能被静默删除')

    // [P1-B] 忆境装备遇到未知尾部提示段：保留忆境基底与全部真显式词缀，不吞显式段
    const synthUnknownTailRing = [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      '忆境 尾戒',
      '忆境 紫晶戒指',
      '--------',
      '物品等级: 84',
      '--------',
      '+10% 火焰抗性',
      '--------',
      '+70 最大生命',
      '+42% 闪电抗性',
      '--------',
      '某些未收录的新赛季提示文本',
      '--------',
      '忆境物品'
    ].join('\n')
    const synthManual = parseClipboardToManualSession(cnDataset, synthUnknownTailRing, { seed: 45 })
    assert.equal(synthManual.session.variant.kind, 'synthesized')
    assert.deepEqual(synthManual.session.state.implicits, ['+10% 火焰抗性'])
    assert.equal(synthManual.session.state.prefixes.length, 1)
    assert.equal(synthManual.session.state.suffixes.length, 1)
    assert.equal(synthManual.diagnostics.matchedCount, 2)
    assert.equal(synthManual.diagnostics.unmappedCount, 0)
    assert.ok(synthManual.session.state.prefixes.some((a) => a.rolledText === '+70 最大生命'))
    assert.ok(synthManual.session.state.suffixes.some((a) => a.rolledText === '+42% 闪电抗性'))

    // [P2-A] 20% 抗性催化 0 显式稀有紫晶戒指（3.30 基底 13-19% 催化后 15-22%）：+22% 混沌抗性正确归入 baseImplicits 而非显式后缀
    const catalysedZeroExplicitRing = [
      '物品类别: 戒指',
      '稀 有 度: 稀有',
      '催化 剥空戒',
      '紫晶戒指',
      '--------',
      '品质（抗性词缀）: +20% (augmented)',
      '--------',
      '物品等级: 84',
      '--------',
      '+22% 混沌抗性'
    ].join('\n')
    const catZeroRes = parseClipboardToManualSession(cnDataset, catalysedZeroExplicitRing, { seed: 46 })
    assert.equal(catZeroRes.session.state.rarity, 'rare')
    assert.deepEqual(catZeroRes.session.state.catalystQuality, { type: 'resistance', amount: 20 })
    assert.equal(catZeroRes.session.state.baseImplicits[0].rolledValues[0], 22)
    assert.equal(catZeroRes.session.state.prefixes.length, 0)
    assert.equal(catZeroRes.session.state.suffixes.length, 0)
  })
})

describe('manual/itemEditor 自由捏胚子', () => {
  test('支持修改物等/稀有度/品质/催化/基础防御/状态标志/势力/插槽及增删改词缀与破裂切换', () => {
    assert.equal(MANUAL_EDIT_TYPES.length, 14)
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.socketLimit === 6 && b.allowedVariants.includes('influenced'))
    assert.ok(body)
    let session = createManualSession(cnDataset, { baseId: body.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 505 })

    session = executeManualEdit(cnDataset, session, { type: 'setItemLevel', itemLevel: 86 }).session
    assert.equal(session.itemLevel, 86)

    session = executeManualEdit(cnDataset, session, { type: 'setQuality', quality: 28 }).session
    assert.equal(session.state.quality, 28)

    session = executeManualEdit(cnDataset, session, { type: 'setSocketsAndLinks', sockets: ['R', 'R', 'G', 'G', 'B', 'B'], links: [4, 2] }).session
    assert.equal(session.state.sockets.length, 6)
    assert.deepEqual(session.state.links.map((g) => g.length), [4, 2])

    if (session.state.baseDefencePercentile !== null) {
      session = executeManualEdit(cnDataset, session, { type: 'setBaseDefencePercentile', percentile: 100 }).session
      assert.equal(session.state.baseDefencePercentile, 100)
    }

    session = executeManualEdit(cnDataset, session, { type: 'setFlags', split: true, corrupted: false }).session
    assert.equal(session.state.split, true)

    // 添加指定词缀、修改数值、切换破裂、删除词缀
    const lifeMod = cnDataset.modifiers.find((m) => m.modifierProfileId === body.modifierProfileId && m.source === 'natural' && m.affixType === 'prefix' && m.tiers.some((t) => t.values?.length === 1 && t.values[0].max > t.values[0].min))
    assert.ok(lifeMod)
    const t1 = lifeMod.tiers.find((t) => t.values?.length === 1 && t.values[0].max > t.values[0].min)
    session = executeManualEdit(cnDataset, session, {
      type: 'addAffix',
      modifierId: lifeMod.id,
      tierId: t1.id,
      rolledValues: [t1.values[0].max]
    }).session
    assert.equal(session.state.prefixes.length, 1)
    assert.deepEqual(session.state.prefixes[0].rolledValues, [t1.values[0].max])

    session = executeManualEdit(cnDataset, session, {
      type: 'updateAffixValues',
      affixType: 'prefix',
      index: 0,
      rolledValues: [t1.values[0].min]
    }).session
    assert.deepEqual(session.state.prefixes[0].rolledValues, [t1.values[0].min])

    // 超出范围应报错且携带结构化校验码
    assert.throws(() => executeManualEdit(cnDataset, session, {
      type: 'updateAffixValues',
      affixType: 'prefix',
      index: 0,
      rolledValues: [t1.values[0].max + 999]
    }), (err) => /超出合法区间/.test(err?.message) && err?.code === CRAFTING_VALIDATION_ERROR_CODE)

    session = executeManualEdit(cnDataset, session, { type: 'toggleAffixFractured', affixType: 'prefix', index: 0, fractured: true }).session
    assert.equal(session.state.prefixes[0].fractured, true)
    assert.equal(session.variant.kind, 'fractured')

    session = executeManualEdit(cnDataset, session, { type: 'removeAffix', affixType: 'prefix', index: 0 }).session
    assert.equal(session.state.prefixes.length, 0)
    assert.equal(session.variant.kind, 'normal')

    // 势力 / 古灵 / 追忆
    session = executeManualEdit(cnDataset, session, { type: 'setInfluences', influences: ['shaper', 'elder'] }).session
    assert.deepEqual(session.state.influences, ['shaper', 'elder'])
    session = executeManualEdit(cnDataset, session, { type: 'setInfluences', influences: [] }).session
    assert.deepEqual(session.state.influences, [])

    const eaterFamily = cnDataset.eldritchImplicitFamilies.find((f) => f.source === 'eater' && f.itemClasses.includes('BodyArmour'))
    session = executeManualEdit(cnDataset, session, { type: 'setEldritchImplicit', source: 'eater', familyId: eaterFamily.id, tier: 3 }).session
    assert.equal(session.state.eldritchImplicits.eater.tier, 3)

    session = executeManualEdit(cnDataset, session, { type: 'setSynthesizedImplicits', implicits: ['+1 级所有技能石等级'] }).session
    assert.deepEqual(session.state.implicits, ['+1 级所有技能石等级'])
    assert.equal(session.variant.kind, 'synthesized')

    // 首饰催化品质
    const ring = cnDataset.bases.find((b) => b.itemClass === 'Ring')
    let ringSession = createManualSession(cnDataset, { baseId: ring.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 506 })
    ringSession = executeManualEdit(cnDataset, ringSession, { type: 'setCatalystQuality', catalystType: 'fertile' ? 'life-mana' : null, amount: 20 }).session
    assert.deepEqual(ringSession.state.catalystQuality, { type: 'life-mana', amount: 20 })
  })

  test('每步编辑写入 history（operation: manual-edit, costs: []）并完整支持撤销与重做', () => {
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.socketLimit === 6)
    const initial = createManualSession(cnDataset, { baseId: body.id, itemLevel: 84, variant: { kind: 'normal' }, seed: 606 })
    const step1 = executeManualEdit(cnDataset, initial, { type: 'setQuality', quality: 30 })
    assert.equal(step1.event.operation, 'manual-edit')
    assert.deepEqual(step1.event.costs, [])
    assert.equal(step1.session.history.length, 1)

    const step2 = executeManualEdit(cnDataset, step1.session, { type: 'setItemLevel', itemLevel: 90 })
    assert.equal(step2.session.itemLevel, 90)
    assert.equal(step2.session.history.length, 2)
    assert.equal(step2.session.history[1].itemLevelBefore, 84)
    assert.equal(step2.session.history[1].itemLevelAfter, 90)

    const undone1 = undoManualAction(cnDataset, step2.session)
    assert.equal(undone1.session.state.quality, 30)
    assert.equal(undone1.session.itemLevel, 84, 'undoManualAction 必须恢复 itemLevelBefore')

    const undone2 = undoManualAction(cnDataset, undone1.session)
    assert.equal(undone2.session.state.quality, 0)

    const redone1 = redoManualAction(cnDataset, undone2.session)
    assert.equal(redone1.session.state.quality, 30)
    const redone2 = redoManualAction(cnDataset, redone1.session)
    assert.equal(redone2.session.itemLevel, 90, 'redoManualAction 必须恢复 itemLevelAfter')
    assert.equal(redone2.session.history.length, 2)
  })

  test('手动编辑预期业务校验（前缀/后缀上限、互斥词缀组等）携带 CRAFTING_VALIDATION_ERROR，内部契约异常保持普通 Error', () => {
    const body = cnDataset.bases.find((b) => b.itemClass === 'BodyArmour' && b.socketLimit === 6)
    assert.ok(body)
    let session = createManualSession(cnDataset, { baseId: body.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 607 })

    const pickDistinctByGroup = (affixType, count) => {
      const seen = new Set()
      const picked = []
      for (const mod of cnDataset.modifiers) {
        if (mod.modifierProfileId !== body.modifierProfileId || mod.source !== 'natural' || mod.affixType !== affixType) continue
        if (!mod.tiers?.length || seen.has(mod.groupId)) continue
        seen.add(mod.groupId)
        picked.push(mod)
        if (picked.length >= count) break
      }
      return picked
    }

    const prefixes = pickDistinctByGroup('prefix', 4)
    const suffixes = pickDistinctByGroup('suffix', 4)
    assert.equal(prefixes.length, 4)
    assert.equal(suffixes.length, 4)

    for (let i = 0; i < 3; i += 1) {
      session = executeManualEdit(cnDataset, session, {
        type: 'addAffix',
        modifierId: prefixes[i].id,
        tierId: prefixes[i].tiers[0].id
      }).session
    }

    assert.throws(
      () => executeManualEdit(cnDataset, session, {
        type: 'addAffix',
        modifierId: prefixes[3].id,
        tierId: prefixes[3].tiers[0].id
      }),
      (err) => err?.message === '前缀已达上限 3 条' && err?.code === CRAFTING_VALIDATION_ERROR_CODE
    )

    // 同组互斥词缀冲突（腾出一个前缀槽后重复添加相同 groupId）
    const removedOne = executeManualEdit(cnDataset, session, {
      type: 'removeAffix',
      affixType: 'prefix',
      index: 2
    }).session
    assert.throws(
      () => executeManualEdit(cnDataset, removedOne, {
        type: 'addAffix',
        modifierId: prefixes[0].id,
        tierId: prefixes[0].tiers[0].id
      }),
      (err) => /互斥词缀组/.test(err?.message) && err?.code === CRAFTING_VALIDATION_ERROR_CODE
    )

    for (let i = 0; i < 3; i += 1) {
      session = executeManualEdit(cnDataset, session, {
        type: 'addAffix',
        modifierId: suffixes[i].id,
        tierId: suffixes[i].tiers[0].id
      }).session
    }
    assert.throws(
      () => executeManualEdit(cnDataset, session, {
        type: 'addAffix',
        modifierId: suffixes[3].id,
        tierId: suffixes[3].tiers[0].id
      }),
      (err) => err?.message === '后缀已达上限 3 条' && err?.code === CRAFTING_VALIDATION_ERROR_CODE
    )

    // 内部契约/数据异常不携带 CRAFTING_VALIDATION_ERROR，以便遥测捕获真实 Bug
    assert.throws(
      () => executeManualEdit(cnDataset, session, { type: 'unknownOp' }),
      (err) => /不支持的自由编辑操作类型/.test(err?.message) && err?.code === undefined
    )
    assert.throws(
      () => executeManualEdit(cnDataset, session, { type: 'addAffix', modifierId: 'mod:does-not-exist' }),
      (err) => /未在数据集中找到指定词缀/.test(err?.message) && err?.code === undefined
    )
  })
})

describe('currencyIcons 图标与固定槽位映射', () => {
  test('双服精华、化石、共振器、通货与工艺消耗均解析到独立的本地 PNG', async () => {
    const materialIds = new Set(Object.keys(CURRENCY_ICON_MAP))
    for (const dataset of [cnDataset, enDataset]) {
      for (const modifier of dataset.modifiers.filter(entry => entry.source === 'essence')) {
        for (const tier of modifier.tiers) {
          if (tier.sourceItem) materialIds.add(`essence:${tier.sourceItem.id}`)
        }
      }
      for (const craft of dataset.crafts) {
        for (const cost of craft.cost || []) {
          assert.ok(materialIconSrc(cost.resourceId), `未映射 ${cost.resourceName} (${cost.resourceId})`)
          if (/^(fossil|resonator):/.test(cost.resourceId)) materialIds.add(cost.resourceId)
        }
      }
    }
    for (const [prefix, count] of [['essence:', 106], ['fossil:', 25], ['resonator:', 4]]) {
      assert.equal([...materialIds].filter(id => id.startsWith(prefix)).length, count)
    }
    const urls = new Set()
    for (const id of materialIds) {
      const iconEntry = CURRENCY_ICON_MAP[id]
      if (iconEntry && !iconEntry.src && iconEntry.svg) {
        assert.match(iconEntry.svg, /^<svg /, id)
        assert.match(iconEntry.fallbackSrc, /^data:image\/svg\+xml/, id)
        continue
      }
      const src = materialIconSrc(id)
      assert.match(src, /\.png$/, id)
      const bytes = await readFile(fileURLToPath(src))
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', id)
      assert.ok(!urls.has(src), `不同材料误用相同图片: ${id}`)
      urls.add(src)
    }
    assert.equal(materialIconSrc('essence:unknown'), '')
  })

  test('所有 PNG 映射指向真实存在文件，无 PNG 项提供合法 SVG 兜底且布局组包含全部通货', () => {
    assert.equal(CURRENCY_LAYOUT_GROUPS.length, 5)
    for (const [id, icon] of Object.entries(CURRENCY_ICON_MAP)) {
      assert.ok(icon.shortLabel && icon.badgeText, `${id} 缺少简称或徽章文案`)
      if (icon.src) {
        const filePath = fileURLToPath(icon.src)
        assert.equal(existsSync(filePath), true, `${id} PNG 资产缺失: ${filePath}`)
      } else {
        assert.match(icon.svg, /^<svg /, `${id} 缺少内联 SVG 兜底`)
        assert.match(icon.fallbackSrc, /^data:image\/svg\+xml/, `${id} 缺少 SVG Data URI`)
      }
    }
    // 别名解析与未知兜底
    assert.equal(getCurrencyIcon('currency:divine-orb').id, 'currency:divine')
    assert.equal(getCurrencyIcon('currency:hinekora-lock').id, 'currency:hinekora-lock')
    assert.ok(getCurrencyIcon('currency:unknown-test').fallbackSrc.startsWith('data:image/svg+xml'))
  })
})

describe('ManualSessionManager 会话托管与按需目录', () => {
  test('按 sessionId 托管会话、轻量视图载荷、按需加载并按 stateVersion 缓存 Tab 目录', () => {
    const manager = new ManualSessionManager({ dataset: cnDataset })
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    assert.ok(wand)

    // 未传 seed 自动生成真随机正整数种子
    const created = manager.createSession({ baseId: wand.id, itemLevel: 86, variant: { kind: 'normal' }, activeTab: 'currency' })
    assert.ok(created.sessionId)
    assert.ok(Number.isInteger(created.seed) && created.seed > 0)
    const initialVersion = created.stateVersion
    assert.ok(Number.isInteger(initialVersion) && initialVersion >= 0)
    assert.equal(created.activeTab, 'currency')
    assert.ok(Array.isArray(created.tabCatalog))
    assert.ok(created.computedStats)

    // 同 stateVersion 按需拉取 Tab 目录命中缓存
    const benchFirst = manager.getTabCatalog(created.sessionId, 'bench')
    assert.equal(benchFirst.cached, false)
    assert.ok(Array.isArray(benchFirst.tabCatalog.items))
    const benchSecond = manager.getTabCatalog(created.sessionId, 'bench')
    assert.equal(benchSecond.cached, true)

    // 执行动作推进 stateVersion、失效旧缓存、返回轻量 historySummary（绝不含 before/after）并统计 costTotals
    const afterAlch = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:alchemy', activeTab: 'currency' })
    assert.equal(afterAlch.stateVersion, initialVersion + 1)
    assert.equal(afterAlch.state.rarity, 'rare')
    assert.equal(afterAlch.historySummary.length, 1)
    assert.equal('before' in afterAlch.historySummary[0], false)
    assert.equal('after' in afterAlch.historySummary[0], false)
    assert.equal('auxBefore' in afterAlch.historySummary[0], false)
    assert.ok(afterAlch.costTotals.some((c) => c.resourceId === 'currency:alchemy' && c.amount === 1))

    const benchAfter = manager.getTabCatalog(created.sessionId, 'bench')
    assert.equal(benchAfter.cached, false)
    assert.equal(benchAfter.stateVersion, initialVersion + 1)

    // 导出与导入剪贴板会话往返 + 释放会话
    const exported = manager.exportSessionText(created.sessionId)
    assert.match(exported.text, /Item Level: 86/)
    const imported = manager.importClipboardSession(exported.text, { activeTab: 'currency' })
    assert.equal(imported.baseId, wand.id)
    assert.ok(imported.diagnostics)
    const disposed = manager.disposeSession(imported.sessionId)
    assert.equal(disposed.disposed, true)
    assert.throws(() => manager.getTabCatalog(imported.sessionId, 'currency'), /不存在|失效/)
  })

  test('快照书签保存/恢复/删除与历史滚动容量保护及全品类希内科拉按需预览', () => {
    const manager = new ManualSessionManager({ dataset: cnDataset, maxHistory: 5 })
    const wand = cnDataset.bases.find((b) => b.itemClass === 'Wand' && b.allowedVariants.includes('normal'))
    const created = manager.createSession({ baseId: wand.id, itemLevel: 86, variant: { kind: 'normal' }, seed: 808 })

    // 1. 快照保存、修改、恢复（可撤销）与删除
    let view = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:alchemy' })
    const savedState = structuredClone(view.state)
    const snapRes = manager.saveSnapshot(created.sessionId, '胚子A')
    assert.equal(snapRes.snapshots.length, 1)
    assert.equal(snapRes.snapshot.name, '胚子A')

    view = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    const chaosState = structuredClone(view.state)
    const restored = manager.restoreSnapshot(created.sessionId, snapRes.snapshot.id)
    assert.deepEqual(restored.state, savedState)
    assert.equal(restored.event.operation, 'restore-snapshot')

    const undoneRestore = manager.undo(created.sessionId)
    assert.deepEqual(undoneRestore.state, chaosState)
    const deleted = manager.deleteSnapshot(created.sessionId, snapRes.snapshot.id)
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.snapshots.length, 0)

    // 2. 希内科拉之锁全品类按需预览（currency / veiled / harvest）不推进真实 RNG 且与应用一致
    view = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:hinekora-lock' })
    assert.equal(view.foreseeing, true)
    const preview1 = manager.previewAction(created.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    const preview2 = manager.previewAction(created.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    assert.equal(preview1.ok, true)
    assert.deepEqual(preview1.preview.state, preview2.preview.state, '重复预览必须稳定且不推进 RNG')
    const previewVeiled = manager.previewAction(created.sessionId, { domain: 'veiled', actionId: 'veiled:chaos' })
    assert.equal(previewVeiled.ok, true)
    assert.ok([...previewVeiled.preview.state.prefixes, ...previewVeiled.preview.state.suffixes].some((a) => a.veiled))
    const appliedChaos = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    assert.deepEqual(appliedChaos.state, preview1.preview.state)
    assert.equal(appliedChaos.foreseeing, false)

    // 3. 历史滚动容量保护（maxHistory = 5），historyCount 不超 5 且累计消耗不丢失
    for (let i = 0; i < 6; i += 1) {
      view = manager.applyAction(created.sessionId, { domain: 'currency', actionId: 'currency:chaos' })
    }
    assert.ok(view.historyCount <= 5, `historyCount 应受 maxHistory=5 限制，实际 ${view.historyCount}`)
    const chaosCost = view.costTotals.find((c) => c.resourceId === 'currency:chaos')
    assert.ok(chaosCost && chaosCost.amount >= 8, `裁剪历史后累计混沌消耗不应丢失，实际 ${chaosCost?.amount}`)
  })

  test('剪贴板导入魔法双后缀齿轮戒指时优先最长底材且保持魔法稀有度（不再误判通用戒指或 rare）', () => {
    const cogworkMagicText = [
      '物品类别: 戒指',
      '稀 有 度: 魔法',
      '齿轮戒指 哈斯特之 岩浆之',
      '--------',
      '需求:',
      '等级: 67',
      '--------',
      '物品等级: 85',
      '--------',
      '{ 基底属性 }',
      '允许的前缀 -1',
      '允许的后缀 +1',
      '基底词缀不能改变 — 数值不可调整',
      '后缀幅度提高 25% — 数值不可调整',
      '--------',
      '{ 后缀属性 "哈斯特之" (等阶：1) — 元素, 冰霜, 抗性 ——提高 25% }',
      '+48(46-48)% 冰霜抗性',
      '{ 后缀属性 "岩浆之" (等阶：2) — 元素, 火焰, 抗性 ——提高 25% }',
      '+45(42-45)% 火焰抗性',
      '--------',
      '出售获得通货:非绑定'
    ].join('\n')

    const imported = parseClipboardToManualSession(cnDataset, cogworkMagicText)
    assert.equal(imported.session.base.name, '齿轮戒指')
    assert.equal(imported.session.state.rarity, 'magic')
    assert.equal(imported.session.state.prefixes.length, 0)
    assert.equal(imported.session.state.suffixes.length, 2)

    // 双前缀实验底材地线戒指同样识别为最长底材并保持魔法稀有度
    const geodesicMagicText = [
      '物品类别: 戒指',
      '稀 有 度: 魔法',
      '闪耀的 坚毅的 地线戒指',
      '--------',
      '物品等级: 85',
      '--------',
      '{ 基底属性 }',
      '允许的前缀 +1',
      '允许的后缀 -1',
      '基底词缀不能改变 — 数值不可调整',
      '前缀幅度提高 25% — 数值不可调整',
      '--------',
      '{ 前缀属性 "坚毅的" (等阶：1) — 生命 ——提高 25% }',
      '+95 最大生命',
      '{ 前缀属性 "闪耀的" (等阶：1) — 防御, 能量护盾 ——提高 25% }',
      '+55 最大能量护盾'
    ].join('\n')

    const importedGeodesic = parseClipboardToManualSession(cnDataset, geodesicMagicText)
    assert.equal(importedGeodesic.session.base.name, '地线戒指')
    assert.equal(importedGeodesic.session.state.rarity, 'magic')
    assert.equal(importedGeodesic.session.state.prefixes.length, 2)
    assert.equal(importedGeodesic.session.state.suffixes.length, 0)

    // [P1-2] 繁体（TW）魔法双后缀/双前缀/常规戒指导入简体数据集时跨候选取全局最长底材，不被 2 字“戒指”截胡
    const twCogwork = parseClipboardToManualSession(cnDataset, [
      '物品種類: 戒指',
      '稀 有 度: 魔法',
      '齒輪戒指 哈斯特之 岩漿之',
      '--------',
      '物品等級: 85',
      '--------',
      '{ 基底屬性 }',
      '允許的前綴 -1',
      '允許的後綴 +1',
      '基底詞綴不能改變',
      '後綴幅度提高 25%',
      '--------',
      '{ 後綴 "哈斯特之" (階級：1) }',
      '+48% 冰冷抗性',
      '{ 後綴 "岩漿之" (階級：2) }',
      '+45% 火焰抗性'
    ].join('\n'))
    assert.equal(twCogwork.session.base.name, '齿轮戒指')
    assert.equal(twCogwork.session.state.rarity, 'magic')
    assert.equal(twCogwork.session.state.prefixes.length, 0)
    assert.equal(twCogwork.session.state.suffixes.length, 2)

    const twHelical = parseClipboardToManualSession(cnDataset, [
      '物品種類: 戒指',
      '稀 有 度: 魔法',
      '螺紋戒指 哈斯特之 岩漿之',
      '--------',
      '物品等級: 85',
      '--------',
      '{ 基底屬性 }',
      '允許的前綴 -2',
      '允許的後綴 +1',
      '基底詞綴不能改變',
      '後綴幅度提高 50%',
      '--------',
      '{ 後綴 "哈斯特之" (階級：1) }',
      '+48% 冰冷抗性',
      '{ 後綴 "岩漿之" (階級：2) }',
      '+45% 火焰抗性'
    ].join('\n'))
    assert.equal(twHelical.session.base.name, '螺纹戒指')
    assert.equal(twHelical.session.state.rarity, 'magic')
    assert.equal(twHelical.session.state.suffixes.length, 2)

    const twGeodesic = parseClipboardToManualSession(cnDataset, [
      '物品種類: 戒指',
      '稀 有 度: 魔法',
      '閃耀的 堅毅的 地線戒指',
      '--------',
      '物品等級: 85',
      '--------',
      '{ 基底屬性 }',
      '允許的前綴 +1',
      '允許的後綴 -1',
      '基底詞綴不能改變',
      '前綴幅度提高 25%',
      '--------',
      '{ 前綴 "堅毅的" (階級：1) }',
      '+95 最大生命',
      '{ 前綴 "閃耀的" (階級：1) }',
      '+55 最大能量護盾'
    ].join('\n'))
    assert.equal(twGeodesic.session.base.name, '地线戒指')
    assert.equal(twGeodesic.session.state.rarity, 'magic')
    assert.equal(twGeodesic.session.state.prefixes.length, 2)

    const twSapphire = parseClipboardToManualSession(cnDataset, [
      '物品種類: 戒指',
      '稀 有 度: 魔法',
      '精良的 堅毅的 藍玉戒指',
      '--------',
      '物品等級: 85',
      '--------',
      '{ 前綴 "堅毅的" (階級：1) }',
      '+70 最大生命'
    ].join('\n'))
    assert.equal(twSapphire.session.base.name, '蓝玉戒指')
    assert.equal(twSapphire.session.state.rarity, 'magic')
  })

  test('Item 814：跨服中英繁魔法装前后缀底材提取、239 个台服异名底材全量对齐、CN/TW 同名消歧与非装备/未知底材业务错误码', async () => {
    const { CRAFTING_VALIDATION_ERROR_CODE } = await import('../electron/modules/crafting/manual/itemEditor.js')
    const sourceIdOf = (ds, session) => ds.bases.find((b) => b.id === session.baseId)?.sourceId

    // 1) 国际服英文数据集（无汉化词典兜底路径）直接导入中文魔法头盔「巫妖之冠 北极熊之」及带前缀/显示前缀变体
    const cnMagicLichVariants = [
      '巫妖之冠 北极熊之',
      '精良的 闪耀的 巫妖之冠 北极熊之',
      '闪耀的巫妖之冠 北极熊之'
    ]
    for (const magicLine of cnMagicLichVariants) {
      const res = parseClipboardToManualSession(enDataset, [
        '物品类别: 头部',
        '稀 有 度: 魔法',
        magicLine,
        '--------',
        '能量护盾: 158',
        '--------',
        '需求:',
        '等级: 84',
        '智慧: 224',
        '--------',
        '物品等级: 86',
        '--------',
        '+41% 冰霜抗性'
      ].join('\n'), { seed: 8141 })
      assert.equal(sourceIdOf(enDataset, res.session), 'Lichs_Circlet', `国际服应准确解析中文魔法装: ${magicLine}`)
      assert.equal(res.session.state.rarity, 'magic')
      assert.equal(res.session.state.suffixes.length, 1)
      assert.equal(res.diagnostics.unmappedCount, 0)
    }

    // 2) 国服中文数据集直接导入英文魔法装（含撇号底材 Lich's Circlet）
    const enMagicOnCn = parseClipboardToManualSession(cnDataset, [
      'Item Class: Helmets',
      'Rarity: Magic',
      "Superior Lich's Circlet of the Polar Bear",
      '--------',
      'Energy Shield: 158',
      '--------',
      'Requirements:',
      'Level: 84',
      'Int: 224',
      '--------',
      'Item Level: 86',
      '--------',
      '+41% to Cold Resistance'
    ].join('\n'), { seed: 8142 })
    assert.equal(sourceIdOf(cnDataset, enMagicOnCn.session), 'Lichs_Circlet')
    assert.equal(enMagicOnCn.session.state.rarity, 'magic')
    assert.equal(enMagicOnCn.session.state.suffixes.length, 1)
    assert.equal(enMagicOnCn.diagnostics.unmappedCount, 0)

    // 3) 台服官繁异名底材（OpenCC 无法映射的词汇差异）在双服数据集中均支持稀有与魔法装导入
    const twCases = [
      { category: '戒指', rarity: '魔法', name: '精良的 鋼鑄戒指 北極熊之', expectedSourceId: 'Steel_Ring' },
      { category: '護身符', rarity: '普通', name: '簡純護身符', expectedSourceId: 'Simplex_Amulet' },
      { category: '胸甲', rarity: '普通', name: '亡者護甲', expectedSourceId: 'Necrotic_Armour' },
      { category: '頭部', rarity: '普通', name: '鬧鬼戰盔', expectedSourceId: 'Haunted_Bascinet' }
    ]
    for (const tc of twCases) {
      const text = [
        `物品種類: ${tc.category}`,
        `稀有度: ${tc.rarity}`,
        tc.name,
        '--------',
        '物品等級: 85'
      ].join('\n')
      const onIntl = parseClipboardToManualSession(enDataset, text, { seed: 8143 })
      const onCn = parseClipboardToManualSession(cnDataset, text, { seed: 8143 })
      assert.equal(sourceIdOf(enDataset, onIntl.session), tc.expectedSourceId, `国际服应识别台服底材 ${tc.name}`)
      assert.equal(sourceIdOf(cnDataset, onCn.session), tc.expectedSourceId, `国服应识别台服底材 ${tc.name}`)
    }

    // 4) CN/TW 跨服同形异义底材精准消歧：TW 術士長靴 (Warlock Boots, lv84/Int177) vs CN 术士长靴 (Sorcerer Boots, lv67/Int123)
    const twWarlockBoots = [
      '物品種類: 鞋子',
      '稀有度: 稀有',
      '測試 戰靴',
      '術士長靴',
      '--------',
      '能量護盾: 90',
      '--------',
      '需求:',
      '等級: 84',
      '智慧: 177',
      '--------',
      '物品等級: 86'
    ].join('\n')
    assert.equal(sourceIdOf(enDataset, parseClipboardToManualSession(enDataset, twWarlockBoots).session), 'Warlock_Boots')
    assert.equal(sourceIdOf(cnDataset, parseClipboardToManualSession(cnDataset, twWarlockBoots).session), 'Warlock_Boots')

    const cnSorcererBoots = [
      '物品类别: 鞋子',
      '稀有度: 稀有',
      '测试 战靴',
      '术士长靴',
      '--------',
      '能量护盾: 55',
      '--------',
      '需求:',
      '等级: 67',
      '智慧: 123',
      '--------',
      '物品等级: 86'
    ].join('\n')
    assert.equal(sourceIdOf(cnDataset, parseClipboardToManualSession(cnDataset, cnSorcererBoots).session), 'Sorcerer_Boots')
    assert.equal(sourceIdOf(enDataset, parseClipboardToManualSession(enDataset, cnSorcererBoots).session), 'Sorcerer_Boots')

    // 无需求行的国服简约「术士长靴」仍归属国服本义 Sorcerer_Boots
    const cnMinimalSorcererBoots = ['物品类别: 鞋子', '稀有度: 普通', '术士长靴', '--------', '能量护盾: 55', '--------', '物品等级: 86'].join('\n')
    assert.equal(sourceIdOf(cnDataset, parseClipboardToManualSession(cnDataset, cnMinimalSorcererBoots).session), 'Sorcerer_Boots')

    // 5) 非魔法未知底材不得误命中短底材子串（如「未知皮帽」不得误判为「皮帽」），且抛出 CRAFTING_VALIDATION_ERROR
    assert.throws(
      () => parseClipboardToManualSession(enDataset, ['物品类别: 头部', '稀有度: 稀有', '测试盔', '未知皮帽', '--------', '物品等级: 84'].join('\n')),
      (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /未在当前数据集中找到底材/.test(err?.message)
    )

    // 6) 非可做装物品类别（传奇 / 地图 / 药剂 / 非法剪贴板）全部返回 CRAFTING_VALIDATION_ERROR 清晰业务错误
    assert.throws(
      () => parseClipboardToManualSession(cnDataset, ['物品类别: 异界地图', '稀有度: 稀有', '污染之地', '海滩地图', '--------', '物品等级: 83'].join('\n')),
      (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /不支持.*异界地图/.test(err?.message)
    )
    assert.throws(
      () => parseClipboardToManualSession(cnDataset, ['物品类别: 生命药剂', '稀有度: 魔法', '永恒生命药剂', '--------', '物品等级: 84'].join('\n')),
      (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /不支持.*药剂/.test(err?.message)
    )
    assert.throws(
      () => parseClipboardToManualSession(enDataset, ['Item Class: Helmets', 'Rarity: Unique', 'Crown of Eyes', 'Hubris Circlet', '--------', 'Item Level: 84'].join('\n')),
      (err) => err?.code === CRAFTING_VALIDATION_ERROR_CODE && /暂不支持导入.*稀有度/.test(err?.message)
    )
  })
})
