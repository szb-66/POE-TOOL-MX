import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
import {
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

    // 超出范围应报错
    assert.throws(() => executeManualEdit(cnDataset, session, {
      type: 'updateAffixValues',
      affixType: 'prefix',
      index: 0,
      rolledValues: [t1.values[0].max + 999]
    }), /超出合法区间/)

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
})
