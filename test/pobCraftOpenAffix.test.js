import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyBenchCraft,
  BENCH_CRAFTS,
  canUseAffix,
  generateCraftedVariants,
  inspectCraftability
} from '../electron/modules/pobAdvisor/craftSimulator.js'
import { TradeAdvisor } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { translateOfficialItemToPobText } from '../electron/modules/pobExport/converter.js'

function buildMindMittsOfficialItem({ withHashes = true } = {}) {
  const item = {
    id: 'mind-mitts-30d',
    frameType: 2,
    identified: true,
    name: 'Mind Mitts',
    baseType: 'Precursor Gauntlets',
    typeLine: 'Precursor Gauntlets',
    ilvl: 85,
    explicitMods: [
      {
        description: '+54 to Strength',
        domain: 'explicit',
        hash: 'stat.explicit.stat_4080418644',
        mods: [{ name: 'of the Gods', tier: 'S1', level: 82, magnitudes: [{ min: '51', max: '55' }] }]
      },
      {
        description: '+148 to Armour',
        domain: 'explicit',
        hash: 'stat.explicit.stat_3484657501',
        mods: [
          { name: 'Armoured', tier: 'P2', level: 35, magnitudes: [{ min: '102', max: '120' }] },
          { name: "Oyster's", tier: 'P2', level: 32, magnitudes: [{ min: '20', max: '32' }] }
        ]
      },
      {
        description: '+147 to maximum Life',
        domain: 'explicit',
        hash: 'stat.explicit.stat_3299347043',
        mods: [
          { name: "Athlete's", tier: 'P1', level: 54, magnitudes: [{ min: '115', max: '129' }] },
          { name: "Oyster's", tier: 'P2', level: 32, magnitudes: [{ min: '18', max: '23' }] }
        ]
      },
      {
        description: '+45% to Fire Resistance',
        domain: 'explicit',
        hash: 'stat.explicit.stat_3372524247',
        mods: [{ name: 'of the Magma', tier: 'S2', level: 72, magnitudes: [{ min: '42', max: '45' }] }]
      },
      {
        description: '+29% to Chaos Resistance',
        domain: 'explicit',
        hash: 'stat.explicit.stat_2923486259',
        mods: [{ name: 'of the Exile', tier: 'S2', level: 72, magnitudes: [{ min: '26', max: '30' }] }]
      }
    ]
  }
  if (withHashes) {
    item.extended = {
      hashes: {
        explicit: [
          ['explicit.stat_4080418644', [0]],
          ['explicit.stat_3484657501', [1, 2]],
          ['explicit.stat_3299347043', [3, 2]],
          ['explicit.stat_3372524247', [4]],
          ['explicit.stat_2923486259', [5]]
        ]
      }
    }
  }
  return item
}

test('Mind Mitts (3 prefixes with hybrid Armour+Life + 3 suffixes) reports 0 open affixes and never generates bench craft', () => {
  for (const withHashes of [true, false]) {
    const officialItem = buildMindMittsOfficialItem({ withHashes })
    const translated = translateOfficialItemToPobText(officialItem, { language: 'en', slotName: 'Gloves' })
    assert.equal(translated.ok, true)

    const craftability = inspectCraftability(officialItem, translated, 'Gloves')
    assert.equal(craftability.usedPrefixes, 3, `withHashes=${withHashes}: 3 条前缀含复合词缀应全部计入`)
    assert.equal(craftability.usedSuffixes, 3, `withHashes=${withHashes}: 3 条后缀应全部计入`)
    assert.equal(craftability.openPrefixes, 0, `withHashes=${withHashes}: 不应误判空前缀`)
    assert.equal(craftability.openSuffixes, 0, `withHashes=${withHashes}: 不应误判空后缀`)
    assert.equal(craftability.hasExistingCraft, false)
    assert.equal(craftability.canBenchCraft, false)
    assert.equal(craftability.canEldritch, true)
    assert.equal(craftability.canHarvestSwap, true)
    assert.equal(canUseAffix(craftability, 'prefix'), false)
    assert.equal(canUseAffix(craftability, 'suffix'), false)

    // Direct applyBenchCraft must also reject full-affix item
    const minionCraft = BENCH_CRAFTS.find(c => c.id === 'minion_dmg_gloves')
    assert.equal(applyBenchCraft(translated.text, minionCraft, craftability), null)

    const variants = generateCraftedVariants({
      officialItem,
      translated,
      slotName: 'Gloves',
      slotInfo: {
        slotName: 'Gloves',
        eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
      },
      slotGap: {
        fireResGap: 0,
        coldResGap: 0,
        lightningResGap: 36,
        totalEleResGap: 36,
        eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
      },
      statWeights: [
        { id: 'explicit.stat_1589917703', label: 'Minion Damage', labelZh: '召唤生物伤害', gainScore: 6.5, weight: 0.4 }
      ],
      objective: 'balanced'
    })

    assert.equal(variants.length, 2, '仅应产出 base 与 古灵重洗+庄园换抗 变体')
    assert.ok(variants.every(v => !v.craftingSteps.some(s => s.type === 'bench')), '满 6 词装备绝不可附加工艺台步骤')
    const crafted = variants.find(v => v.variantId !== 'base')
    assert.ok(crafted.craftingSteps.some(s => s.type === 'eldritch'))
    assert.ok(crafted.craftingSteps.some(s => s.type === 'harvest' && s.from === 'fire' && s.to === 'lightning'))
  }
})

test('real PoE 1 objectified trade items: hybrid 3P+1S, crafted prefix P0, fractured hybrid + crafted suffix R1, and veiled prefix', () => {
  // 1. 3 prefixes (Carapaced + hybrid Urchin's + Athlete's) + 1 suffix -> 0 open prefix, 2 open suffixes
  const vortexTouch = {
    frameType: 2,
    name: 'Vortex Touch',
    baseType: 'Titan Gauntlets',
    typeLine: 'Titan Gauntlets',
    ilvl: 76,
    extended: {
      hashes: {
        explicit: [
          ['explicit.stat_803737631', [2]],
          ['explicit.stat_3484657501', [0, 3]],
          ['explicit.stat_3299347043', [1, 3]]
        ]
      }
    },
    explicitMods: [
      { description: '+198 to Accuracy Rating', domain: 'explicit', hash: 'stat.explicit.stat_803737631', mods: [{ name: 'of the Sniper', tier: 'S4', level: 40 }] },
      {
        description: '+157 to Armour',
        domain: 'explicit',
        hash: 'stat.explicit.stat_3484657501',
        mods: [
          { name: 'Carapaced', tier: 'P2', level: 35 },
          { name: "Urchin's", tier: 'P1', level: 46 }
        ]
      },
      {
        description: '+142 to maximum Life',
        domain: 'explicit',
        hash: 'stat.explicit.stat_3299347043',
        mods: [
          { name: "Athlete's", tier: 'P1', level: 54 },
          { name: "Urchin's", tier: 'P1', level: 46 }
        ]
      }
    ]
  }
  const vtTrans = translateOfficialItemToPobText(vortexTouch, { language: 'en', slotName: 'Gloves' })
  const vtCraft = inspectCraftability(vortexTouch, vtTrans, 'Gloves')
  assert.equal(vtCraft.openPrefixes, 0)
  assert.equal(vtCraft.openSuffixes, 2)
  assert.equal(vtCraft.canBenchCraft, true)
  assert.equal(canUseAffix(vtCraft, 'prefix'), false)
  assert.equal(canUseAffix(vtCraft, 'suffix'), true)

  // 2. Torment Hand: 2 natural prefixes (1 fractured + 1 explicit) + 3 natural suffixes + 1 crafted prefix (tier P0)
  const tormentHand = {
    frameType: 2,
    fractured: true,
    name: 'Torment Hand',
    baseType: 'Wyvernscale Gauntlets',
    typeLine: 'Wyvernscale Gauntlets',
    ilvl: 85,
    extended: {
      hashes: {
        explicit: [
          ['explicit.stat_3372524247', [1]],
          ['explicit.stat_4220027924', [2]],
          ['explicit.stat_1671376347', [3]],
          ['explicit.stat_2727256287', [0]]
        ],
        fractured: [['fractured.stat_2451402625', [0]]],
        crafted: [['crafted.stat_1589917703', [0]]]
      }
    },
    explicitMods: [
      { description: '97% increased Armour and Evasion', flags: { fractured: true }, domain: 'fractured', hash: 'stat.fractured.stat_2451402625', mods: [{ name: "Legend's", tier: 'P1', level: 84 }] },
      { description: '+37% to Fire Resistance', domain: 'explicit', hash: 'stat.explicit.stat_3372524247', mods: [{ name: 'of the Volcano', tier: 'S3', level: 60 }] },
      { description: '+35% to Cold Resistance', domain: 'explicit', hash: 'stat.explicit.stat_4220027924', mods: [{ name: 'of the Walrus', tier: 'S4', level: 50 }] },
      { description: '+31% to Lightning Resistance', domain: 'explicit', hash: 'stat.explicit.stat_1671376347', mods: [{ name: 'of the Tempest', tier: 'S4', level: 49 }] },
      { description: 'Minions convert 100% of Fire Damage to Chaos Damage', domain: 'explicit', hash: 'stat.explicit.stat_2727256287', mods: [{ name: 'Infamous', tier: 'P1', level: 68 }] },
      { description: 'Minions deal 19% increased Damage', flags: { crafted: true }, domain: 'crafted', hash: 'stat.crafted.stat_1589917703', mods: [{ name: 'Upgraded', tier: 'P0', level: 40 }] }
    ]
  }
  const thTrans = translateOfficialItemToPobText(tormentHand, { language: 'en', slotName: 'Gloves' })
  const thCraft = inspectCraftability(tormentHand, thTrans, 'Gloves')
  assert.equal(thCraft.usedPrefixes, 2)
  assert.equal(thCraft.usedSuffixes, 3)
  assert.equal(thCraft.openPrefixes, 1, '已有工艺前缀可被替换')
  assert.equal(thCraft.openSuffixes, 0, '3 自然后缀已满，禁止附魔后缀')
  assert.equal(thCraft.hasExistingCraft, true)
  assert.equal(thCraft.existingCraftAffix, 'prefix')
  assert.equal(canUseAffix(thCraft, 'prefix'), true)
  assert.equal(canUseAffix(thCraft, 'suffix'), false)
  const lifeBench = BENCH_CRAFTS.find(c => c.id === 'life_general')
  const replaced = applyBenchCraft(thTrans.text, lifeBench, thCraft)
  assert.ok(replaced && replaced.step.replacedExisting === true)
  assert.doesNotMatch(replaced.rawText, /Minions deal 19% increased Damage/)
  assert.match(replaced.rawText, /\{crafted\}\+70 to maximum Life/)

  // 3. Eagle Talons: 1 fractured hybrid prefix across 2 lines (Chosen P1) + 1 normal prefix + 2 suffixes + 1 crafted suffix (R1)
  //    Should count ONLY 2 natural prefixes (1 open prefix!) and 2 natural suffixes (1 open suffix via replacing crafted suffix)
  const eagleTalons = {
    frameType: 2,
    fractured: true,
    name: 'Eagle Talons',
    baseType: 'Zealot Gloves',
    typeLine: 'Zealot Gloves',
    ilvl: 85,
    implicitMods: [
      { description: '+5% chance to Suppress Spell Damage', domain: 'implicit', mods: [{ level: 70 }] },
      { description: '6% increased Attack Speed', domain: 'implicit', mods: [{ level: 70 }] }
    ],
    enchantMods: [
      { description: 'Trigger Word of Fury on Hit', domain: 'enchant' }
    ],
    extended: {
      hashes: {
        explicit: [
          ['explicit.stat_681332047', [0]],
          ['explicit.stat_3321629045', [1]],
          ['explicit.stat_2923486259', [2]]
        ],
        fractured: [
          ['fractured.stat_3759663284', [0]],
          ['fractured.stat_1839076647', [0]]
        ],
        crafted: [['crafted.stat_4277795662', [0]]]
      }
    },
    explicitMods: [
      { description: '25% increased Projectile Speed', flags: { fractured: true }, domain: 'fractured', hash: 'stat.fractured.stat_3759663284', mods: [{ name: 'Chosen', tier: 'P1', level: 60 }] },
      { description: '18% increased Projectile Damage', flags: { fractured: true }, domain: 'fractured', hash: 'stat.fractured.stat_1839076647', mods: [{ name: 'Chosen', tier: 'P1', level: 60 }] },
      { description: '7% increased Attack Speed', domain: 'explicit', hash: 'stat.explicit.stat_681332047', mods: [{ name: 'of Skill', tier: 'S4' }] },
      { description: '87% increased Armour and Energy Shield', domain: 'explicit', hash: 'stat.explicit.stat_3321629045', mods: [{ name: 'Interpolated', tier: 'P2', level: 72 }] },
      { description: '+35% to Chaos Resistance', domain: 'explicit', hash: 'stat.explicit.stat_2923486259', mods: [{ name: 'of Bameth', tier: 'S1', level: 81 }] },
      { description: '+11% to Cold and Lightning Resistances', flags: { crafted: true }, domain: 'crafted', hash: 'stat.crafted.stat_4277795662', mods: [{ name: 'of Craft', tier: 'R1', level: 30 }] }
    ]
  }
  const etTrans = translateOfficialItemToPobText(eagleTalons, { language: 'en', slotName: 'Gloves' })
  const etCraft = inspectCraftability(eagleTalons, etTrans, 'Gloves')
  assert.equal(etCraft.usedPrefixes, 2, '跨两行分裂复合前缀只能算 1 条，连同普通前缀共 2 条，且基底隐式/附魔不计入')
  assert.equal(etCraft.usedSuffixes, 2)
  assert.equal(etCraft.openPrefixes, 1)
  assert.equal(etCraft.openSuffixes, 1)
  assert.equal(etCraft.hasExistingCraft, true)
  assert.equal(etCraft.existingCraftAffix, 'suffix')

  // 4. Veiled Prefix occupies a real prefix slot
  const veiledRing = {
    frameType: 2,
    veiled: true,
    name: 'Maelstrom Knot',
    baseType: 'Two-Stone Ring',
    typeLine: 'Two-Stone Ring',
    ilvl: 82,
    extended: {
      hashes: {
        explicit: [
          ['explicit.stat_2144192055', [2]],
          ['explicit.stat_1368271171', [1]],
          ['explicit.stat_387439868', [0]]
        ],
        veiled: [['veiled.mod_65000', [0]]]
      }
    },
    explicitMods: [
      { description: '+42 to Evasion Rating', domain: 'explicit', hash: 'stat.explicit.stat_2144192055', mods: [{ name: "Acrobat's", tier: 'P5', level: 29 }] },
      { description: 'Gain 23 Mana per Enemy Killed', domain: 'explicit', hash: 'stat.explicit.stat_1368271171', mods: [{ name: 'of Diffusion', tier: 'S3', level: 52 }] },
      { description: '30% increased Elemental Damage with Attack Skills', domain: 'explicit', hash: 'stat.explicit.stat_387439868', mods: [{ name: 'Empowering', tier: 'P3', level: 30 }] }
    ],
    veiledMods: [
      { description: 'Veiled Prefix', image: 'Prefix02', flags: { veiled: true }, domain: 'veiled', hash: 'stat.veiled.mod_65000', mods: [{ name: 'Veiled', tier: 'P14', magnitudes: null }] }
    ]
  }
  const vrTrans = translateOfficialItemToPobText(veiledRing, { language: 'en', slotName: 'Ring 1' })
  const vrCraft = inspectCraftability(veiledRing, vrTrans, 'Ring 1')
  assert.equal(vrCraft.usedPrefixes, 3, '未揭秘 Veiled Prefix 应计入前缀占用')
  assert.equal(vrCraft.openPrefixes, 0)
  assert.equal(vrCraft.openSuffixes, 2)
})

test('2 prefixes (including 1 hybrid) + 3 suffixes detects 1 open prefix and gates minion bench craft on minion weights', () => {
  const twoPrefixGloves = {
    frameType: 2,
    name: 'Open Grip',
    baseType: 'Precursor Gauntlets',
    typeLine: 'Precursor Gauntlets',
    ilvl: 85,
    explicitMods: [
      { description: '+50 to Strength', domain: 'explicit', mods: [{ name: 'of the Titan', tier: 'S2', level: 74 }] },
      { description: '+31 to Armour', domain: 'explicit', mods: [{ name: "Oyster's", tier: 'P2', level: 32 }] },
      {
        description: '+140 to maximum Life',
        domain: 'explicit',
        mods: [
          { name: "Athlete's", tier: 'P1', level: 54 },
          { name: "Oyster's", tier: 'P2', level: 32 }
        ]
      },
      { description: '+45% to Fire Resistance', domain: 'explicit', mods: [{ name: 'of the Magma', tier: 'S2', level: 72 }] },
      { description: '+28% to Chaos Resistance', domain: 'explicit', mods: [{ name: 'of the Exile', tier: 'S2', level: 72 }] }
    ]
  }
  const trans = translateOfficialItemToPobText(twoPrefixGloves, { language: 'en', slotName: 'Gloves' })
  const info = inspectCraftability(twoPrefixGloves, trans, 'Gloves')
  assert.equal(info.usedPrefixes, 2)
  assert.equal(info.usedSuffixes, 3)
  assert.equal(info.openPrefixes, 1)
  assert.equal(info.openSuffixes, 0)
  assert.equal(info.canBenchCraft, true)

  // Non-minion build should NOT receive Minions deal 22% increased Damage
  const nonMinionVariants = generateCraftedVariants({
    officialItem: twoPrefixGloves,
    translated: trans,
    slotName: 'Gloves',
    statWeights: [{ id: 'explicit.stat_3299347043', label: 'Life', gainScore: 4, weight: 0.3 }],
    objective: 'dps'
  })
  const nonMinionBench = nonMinionVariants.find(v => v.craftingSteps.some(s => s.type === 'bench'))
  assert.ok(nonMinionBench, '真有空前缀时应生成合法前缀工艺变体')
  assert.doesNotMatch(nonMinionBench.rawText, /Minions deal/i, '非召唤流派不应盲选召唤生物伤害工艺')

  // Minion build with minion statWeights DOES receive Minions deal 22% increased Damage
  const minionVariants = generateCraftedVariants({
    officialItem: twoPrefixGloves,
    translated: trans,
    slotName: 'Gloves',
    statWeights: [{ id: 'explicit.stat_1589917703', label: 'Minion Damage', gainScore: 6, weight: 0.4 }],
    objective: 'dps'
  })
  const minionBench = minionVariants.find(v => v.craftingSteps.some(s => s.type === 'bench'))
  assert.ok(minionBench && /Minions deal 22% increased Damage/i.test(minionBench.rawText))
})

test('distinct mods sharing the same name/tier are separated by extended.hashes, and invalid/legacy states are strictly guarded', () => {
  // 1. Two distinct "Chosen" P1 mods separated by extended.hashes indices [0] and [1]
  const dualChosen = {
    frameType: 2,
    name: 'Veiled Grasp',
    baseType: 'Titan Gauntlets',
    typeLine: 'Titan Gauntlets',
    extended: {
      hashes: {
        explicit: [
          ['explicit.stat_3759663284', [0]],
          ['explicit.stat_1839076647', [0]],
          ['explicit.stat_2843100721', [1]],
          ['explicit.stat_3299347043', [2]]
        ]
      }
    },
    explicitMods: [
      { description: '25% increased Projectile Speed', domain: 'explicit', hash: 'stat.explicit.stat_3759663284', mods: [{ name: 'Chosen', tier: 'P1', level: 60 }] },
      { description: '18% increased Projectile Damage', domain: 'explicit', hash: 'stat.explicit.stat_1839076647', mods: [{ name: 'Chosen', tier: 'P1', level: 60 }] },
      { description: '+1 to Level of Socketed AoE Gems', domain: 'explicit', hash: 'stat.explicit.stat_2843100721', mods: [{ name: 'Chosen', tier: 'P1', level: 60 }] },
      { description: '+100 to maximum Life', domain: 'explicit', hash: 'stat.explicit.stat_3299347043', mods: [{ name: "Athlete's", tier: 'P1', level: 54 }] }
    ]
  }
  const dcTrans = translateOfficialItemToPobText(dualChosen, { language: 'en', slotName: 'Gloves' })
  const dcCraft = inspectCraftability(dualChosen, dcTrans, 'Gloves')
  assert.equal(dcCraft.usedPrefixes, 3, '两条不同 Chosen P1 词缀应由 extended.hashes 精准区分为 2 条，加生命共 3 前缀')
  assert.equal(dcCraft.openPrefixes, 0)

  // 2. Corrupted / Duplicated (Mirrored) / Unidentified / Relic Unique / Legacy shaper/elder / Multicraft guards
  const baseRaw = 'Rarity: RARE\nTest Grip\nTitan Gauntlets\nImplicits: 0\n+90 to maximum Life\n+42% to Fire Resistance'
  assert.equal(inspectCraftability({ frameType: 2, corrupted: true }, { text: baseRaw }, 'Gloves').canModify, false)
  assert.equal(inspectCraftability({ frameType: 2, duplicated: true }, { text: baseRaw }, 'Gloves').canModify, false)
  assert.equal(inspectCraftability({ frameType: 2, identified: false }, { text: baseRaw }, 'Gloves').canModify, false)
  assert.equal(inspectCraftability({ frameType: 9 }, { text: baseRaw }, 'Gloves').canModify, false)

  const legacyShaper = inspectCraftability({ frameType: 2, shaper: true }, { text: baseRaw }, 'Gloves')
  assert.equal(legacyShaper.canModify, true)
  assert.equal(legacyShaper.canEldritch, false, '旧顶层 shaper 标志也必须禁止古灵隐式')

  const multicraftRaw = [
    'Rarity: RARE',
    'Multi Grip',
    'Titan Gauntlets',
    'Implicits: 0',
    '+90 to maximum Life',
    '{crafted}Can have up to 3 Crafted Modifiers',
    '{crafted}+35% to Fire Resistance',
    '{crafted}10% increased Attack Speed'
  ].join('\n')
  const multicraftInfo = inspectCraftability({ frameType: 2 }, { text: multicraftRaw }, 'Gloves')
  assert.equal(multicraftInfo.hasMulticraft, true)
  assert.equal(multicraftInfo.canBenchCraft, false, '多大师装备禁止单条工艺台替换洗掉多大师')

  // 3. Backward compatibility with legacy extended.mods structure
  const legacyFull = {
    frameType: 2,
    extended: {
      mods: {
        explicit: [
          { tier: 'P1' },
          { tier: 'P2' },
          { tier: 'P3' },
          { tier: 'S1' },
          { tier: 'S2' },
          { tier: 'S3' }
        ]
      }
    }
  }
  const legacyInfo = inspectCraftability(legacyFull, { text: baseRaw }, 'Gloves')
  assert.equal(legacyInfo.openPrefixes, 0)
  assert.equal(legacyInfo.openSuffixes, 0)
  assert.equal(legacyInfo.canBenchCraft, false)
})

test('TradeAdvisor.evaluateListingBatch never recommends bench craft on full-affix Mind Mitts', async () => {
  const evaluatedCandidateIds = []
  const runtimeStub = {
    async call(method, payload) {
      assert.equal(method, 'evaluateCandidateItems')
      const results = payload.candidates.map(cand => {
        evaluatedCandidateIds.push(cand.id)
        const isCrafted = cand.id.includes('::craft::')
        return {
          id: cand.id,
          ok: true,
          before: { primaryDps: 1000000, ehp: 50000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 40, str: 160, reqStr: 150, dex: 120, reqDex: 100, int: 120, reqInt: 100, hitChance: 100, spellSuppressionChance: 100, manaUnreserved: 100, manaCost: 20 },
          after: {
            primaryDps: isCrafted ? 1002000 : 990000,
            ehp: isCrafted ? 68400 : 65000,
            fireRes: 75,
            coldRes: 75,
            lightningRes: isCrafted ? 75 : 40,
            chaosRes: 69,
            str: 214,
            reqStr: 150,
            dex: 120,
            reqDex: 100,
            int: 120,
            reqInt: 100,
            hitChance: 100,
            spellSuppressionChance: isCrafted ? 100 : 95,
            manaUnreserved: 100,
            manaCost: 20
          },
          delta: { dpsPct: isCrafted ? 0.2 : -1.0, ehpPct: isCrafted ? 36.8 : 30.0 }
        }
      })
      return { results }
    }
  }

  const advisor = new TradeAdvisor({
    tradeClient: { origin: 'https://www.pathofexile.com' },
    server: { id: 'intl', label: '国际服', language: 'en' }
  })

  const batchResult = await advisor.evaluateListingBatch({
    runtime: runtimeStub,
    session: {
      effectiveXml: '<PathOfBuilding/>',
      smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
      snapshot: { summary: { mainSocketGroup: 1, mainActiveSkill: 1 } },
      preferences: { objective: 'balanced' },
      diagnostics: {}
    },
    slotName: 'Gloves',
    slotInfo: {
      slotName: 'Gloves',
      eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
    },
    slotWeightEntry: {
      slotName: 'Gloves',
      slotGap: {
        fireResGap: 0,
        coldResGap: 0,
        lightningResGap: 36,
        totalEleResGap: 36,
        eldritchImplicits: ['+5% chance to Suppress Spell Damage', 'Minions deal 17% increased Damage']
      },
      statWeights: [
        { id: 'explicit.stat_1589917703', label: 'Minion Damage', labelZh: '召唤生物伤害', gainScore: 7.0, weight: 0.5 }
      ]
    },
    listingRecords: [
      {
        entry: {
          id: 'listing-mind-mitts',
          listing: {
            price: { amount: 30, currency: 'divine' },
            account: { name: 'seller_x' },
            whisper: '@seller_x hi'
          },
          item: buildMindMittsOfficialItem({ withHashes: true })
        },
        sourceKind: 'rare',
        routeKey: 'pathA',
        queryId: 'q-mind-mitts'
      }
    ],
    dcRate: 150
  })

  assert.equal(batchResult.recommended.length, 1)
  const card = batchResult.recommended[0]
  assert.ok(!evaluatedCandidateIds.some(id => /bench|crafted_gap|crafted_value/.test(id)), '不应向 PoB 发送任何工艺台变体')
  assert.ok(card.craftingSteps.some(s => s.type === 'eldritch'))
  assert.ok(card.craftingSteps.some(s => s.type === 'harvest'))
  assert.ok(!card.craftingSteps.some(s => s.type === 'bench'), '最终推荐卡片绝不可含工艺台附魔步骤')
})
