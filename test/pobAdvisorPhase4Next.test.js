import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { CostEstimator } from '../electron/modules/pobAdvisor/costEstimator.js'
import {
  computeReferenceSwapDeficit,
  formatDeficitSummary,
  generateReferenceRescueVariants
} from '../electron/modules/pobAdvisor/craftSimulator.js'
import { runReferenceDiff } from '../electron/modules/pobAdvisor/referenceDiff.js'
import {
  buildReferenceRareSubstituteQuery,
  buildReferenceTradeSearchSpec,
  buildReferenceUniqueTradeQuery,
  loadReferenceTradeCatalogs,
  scaleSubstituteMinValue
} from '../electron/modules/pobAdvisor/referenceTrade.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { TradeAdvisor } from '../electron/modules/pobAdvisor/tradeAdvisor.js'

// Connected Witch tree excluding disruptive keystones (12128 Bitter Frost / 19732 The Agnostic / 63425 Zealot's Oath)
const CONNECTED_WITCH_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63447,63976,64210,64583'

function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      const resolved = resolvePobPortableDir(cfg)
      if (resolved) return resolved
    }
  } catch { /* fallback below */ }
  const fallback = 'G:\\流放之路相关\\PoeCharm-main\\PathOfBuildingCommunity-Portable'
  return resolvePobPortableDir({ directory: fallback })
}

function buildTestXml({
  className = 'Witch',
  ascendClassName = 'Occultist',
  classId = 3,
  ascendClassId = 2,
  level = 94,
  nodes = CONNECTED_WITCH_NODES,
  itemsXml = '',
  slotsXml = '',
  skillsXml = '',
  configXml = '',
  mainSocketGroup = 1
} = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="${mainSocketGroup}"/>`,
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets/></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ===========================================================================
// 1. Dual-server Official Trade Search Builders ("搜市集同款" & "搜市集平替")
//    + Craft Rescue Deficit & Variant Generation Unit Tests
// ===========================================================================
test('Phase4-1: Dual-server Reference Unique/Rare trade payloads (82% substitute floor) & URL resolution', async () => {
  const { intlCatalog, cnCatalog } = await loadReferenceTradeCatalogs()
  assert.ok(intlCatalog && cnCatalog, '应成功加载双服官方市集词典')

  // 1a. Scale floor checks (80%~85% range, preserving small discrete breakpoints)
  assert.equal(scaleSubstituteMinValue(100, '+100 to maximum Life'), 82)
  assert.equal(scaleSubstituteMinValue(45, '+45% to Fire Resistance'), 36)
  assert.equal(scaleSubstituteMinValue(1, '+1 to Level of all Spell Skill Gems'), 1)
  assert.equal(scaleSubstituteMinValue(2, '+2 to Level of Socketed Minion Gems'), 2)

  // 1b. Unique Equipment (Heatshiver) & Unique Flask (Taste of Hate) on CN & International
  const cnHeatshiver = buildReferenceUniqueTradeQuery({
    nameEn: 'Heatshiver',
    baseNameEn: 'Leather Hood',
    slotName: 'Helmet',
    subType: 'slot',
    serverId: 'cn',
    statusOption: 'instant',
    intlCatalog,
    cnCatalog
  })
  assert.ok(cnHeatshiver, '国服冰火头同款查询应构造成功')
  assert.match(cnHeatshiver.query.name, /[\u4e00-\u9fff]/, '国服同款查询应使用中文暗金名')
  assert.equal(cnHeatshiver.query.filters.type_filters.filters.rarity.option, 'unique')
  assert.equal(cnHeatshiver.query.status.option, 'securable')

  const intlHeatshiver = buildReferenceUniqueTradeQuery({
    nameEn: 'Heatshiver',
    baseNameEn: 'Leather Hood',
    slotName: 'Helmet',
    subType: 'slot',
    serverId: 'international',
    statusOption: 'online',
    intlCatalog,
    cnCatalog
  })
  assert.ok(intlHeatshiver)
  assert.equal(intlHeatshiver.query.name, 'Heatshiver')
  assert.equal(intlHeatshiver.query.type, 'Leather Hood')
  assert.equal(intlHeatshiver.query.status.option, 'online')

  // 1c. Unique Jewel (Watcher's Eye with aura mod) on CN & International
  const weSpecCn = buildReferenceTradeSearchSpec({
    isUnique: true,
    subType: 'jewel',
    slotName: 'Jewel 6230',
    nameEn: "Watcher's Eye",
    baseNameEn: 'Prismatic Jewel',
    modsEn: [
      '5% increased maximum Energy Shield',
      '1.5% to Critical Strike Chance while affected by Hatred'
    ],
    server: { id: 'cn', language: 'zh-CN', origin: 'https://poe.game.qq.com' },
    league: 'S28',
    intlCatalog,
    cnCatalog
  })
  assert.ok(weSpecCn?.queryable)
  assert.equal(weSpecCn.kind, 'unique')
  assert.equal(weSpecCn.buttonLabel, '搜市集同款')
  assert.equal(weSpecCn.queryPayload.query.name, '守望之眼')
  assert.match(weSpecCn.directUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/search\/S28\?q=/)

  // 1d. Reference Rare Equipment Substitute ("搜市集平替") on CN & International
  const rareBootsRaw = [
    'Rarity: RARE',
    'Storm Stride',
    'Two-Toned Boots',
    'Item Level: 85',
    'Searing Exarch Item',
    'Implicits: 1',
    '{exarch}4% increased Action Speed',
    '+95 to maximum Life',
    '30% increased Movement Speed',
    '+44% to Cold Resistance',
    '+42% to Lightning Resistance',
    '+14% chance to Suppress Spell Damage'
  ].join('\n')

  const cnRareSub = buildReferenceRareSubstituteQuery({
    rawText: rareBootsRaw,
    slotName: 'Boots',
    itemType: 'Boots',
    baseNameEn: 'Two-Toned Boots',
    subType: 'slot',
    serverId: 'cn',
    statusOption: 'instant',
    intlCatalog,
    cnCatalog
  })
  assert.ok(cnRareSub?.queryPayload, '国服参考稀有装应构造合法平替查询')
  assert.ok(cnRareSub.matchedModCount >= 4, `应提取 >= 4 条可查核心词缀，实际 ${cnRareSub.matchedModCount}`)
  assert.equal(cnRareSub.queryPayload.query.filters.type_filters.filters.category.option, 'armour.boots')
  assert.equal(cnRareSub.queryPayload.query.filters.type_filters.filters.rarity.option, 'nonunique')
  const weightGroup = cnRareSub.queryPayload.query.stats.find(g => g.type === 'weight')
  assert.ok(weightGroup && weightGroup.filters.length >= 4, '应包含 weighted 词缀过滤组')
  // Eldritch implicit (Action Speed) must be excluded from rare substitute query
  assert.ok(!cnRareSub.matchedMods.some(m => /Action Speed|行动速度/i.test(m.textZh)), '古灵隐式不应作为平替硬搜词缀')
  // Check 82% scaled lower bound for Life (95 -> 77) and Movement Speed (30 -> 24)
  const lifeMod = cnRareSub.matchedMods.find(m => m.statId === 'pseudo.pseudo_total_life')
  assert.ok(lifeMod && lifeMod.scaledMin >= 76 && lifeMod.scaledMin <= 80, `生命平替下限应按 80~85% 折算，实际 ${lifeMod?.scaledMin}`)
  const msMod = cnRareSub.matchedMods.find(m => m.statId === 'pseudo.pseudo_increased_movement_speed')
  assert.ok(msMod && msMod.scaledMin >= 24 && msMod.scaledMin <= 25, `移速平替下限应按 80~85% 折算，实际 ${msMod?.scaledMin}`)

  const intlRareSpec = buildReferenceTradeSearchSpec({
    isUnique: false,
    subType: 'slot',
    slotName: 'Boots',
    itemType: 'Boots',
    baseNameEn: 'Two-Toned Boots',
    rawText: rareBootsRaw,
    server: { id: 'international', language: 'en', origin: 'https://www.pathofexile.com' },
    league: 'Keepers',
    intlCatalog,
    cnCatalog
  })
  assert.ok(intlRareSpec?.queryable)
  assert.equal(intlRareSpec.kind, 'rare_substitute')
  assert.equal(intlRareSpec.buttonLabel, '搜市集平替')
  assert.match(intlRareSpec.directUrl, /^https:\/\/www\.pathofexile\.com\/trade\/search\/Keepers\?q=/)

  // 1e. TradeAdvisor.resolveReferenceTradeSearchUrl prefers short link when search() succeeds and falls back cleanly on error
  const shortAdvisor = new TradeAdvisor({
    server: { id: 'cn', language: 'zh-CN', origin: 'https://poe.game.qq.com', label: '国服' },
    tradeClient: {
      origin: 'https://poe.game.qq.com',
      async search(league, payload) {
        assert.equal(league, 'S28')
        assert.ok(payload?.query)
        return { id: 'RefShort123' }
      }
    }
  })
  const shortRes = await shortAdvisor.resolveReferenceTradeSearchUrl({
    queryPayload: weSpecCn.queryPayload,
    directUrl: weSpecCn.directUrl,
    league: 'S28'
  })
  assert.equal(shortRes.isShortLink, true)
  assert.equal(shortRes.url, 'https://poe.game.qq.com/trade/search/S28/RefShort123')

  const fallbackAdvisor = new TradeAdvisor({
    server: { id: 'international', language: 'en', origin: 'https://www.pathofexile.com', label: '国际服' },
    tradeClient: {
      origin: 'https://www.pathofexile.com',
      async search() {
        throw new Error('rate limited')
      }
    }
  })
  const fbRes = await fallbackAdvisor.resolveReferenceTradeSearchUrl({
    queryPayload: intlRareSpec.queryPayload,
    directUrl: intlRareSpec.directUrl,
    league: 'Keepers'
  })
  assert.equal(fbRes.isShortLink, false)
  assert.match(fbRes.url, /^https:\/\/www\.pathofexile\.com\/trade\/search\/Keepers\?q=/)

  // 1f. Rescue variant generator produces Harvest + Bench combo when both Cold Res and Strength break
  const beforeM = { fireRes: 75, fireResMax: 75, fireResOverCap: 20, coldRes: 75, coldResMax: 75, coldResOverCap: 5, lightningRes: 75, lightningResMax: 75, lightningResOverCap: 15, str: 100, reqStr: 95, dex: 80, reqDex: 70, int: 180, reqInt: 155 }
  const afterM = { ...beforeM, fireResOverCap: 60, coldRes: 48, coldResOverCap: 0, str: 82 }
  const deficit = computeReferenceSwapDeficit(beforeM, afterM)
  assert.equal(deficit.coldResGap, 27)
  assert.equal(deficit.strGap, 13)
  assert.match(formatDeficitSummary(deficit), /冰霜抗性 27%.*力量 13/)

  const rescueVariants = generateReferenceRescueVariants({
    rawText: 'Rarity: RARE\nRef Gloves\nFingerless Silk Gloves\nItem Level: 84\nImplicits: 1\n16% increased Spell Damage\n+75 to maximum Life\n+42% to Fire Resistance\n16% increased Cast Speed',
    slotName: 'Gloves',
    before: beforeM,
    after: afterM,
    violations: [{ code: 'RES_UNCAP', message: '冰抗跌破上限' }, { code: 'ATTR_DEFICIT', message: '力量不足' }]
  })
  assert.ok(rescueVariants.some(v => v.craftingSteps.some(s => s.type === 'harvest') && v.craftingSteps.some(s => s.type === 'bench')),
    '复合缺口（冰抗 + 力量）应生成「庄园换抗 + 工艺台补属性」联合自救变体')
})

// ===========================================================================
// 2. Live Headless PoB 3.30 End-to-End:
//    (A) Single-swap-blocked Reference Rare -> Harvest Res Swap + Bench Craft Rescue -> Promoted as "工艺微调后可抄"
//    (B) Single-swap-blocked Core Unique (Heatshiver) -> Automatic Complementary Bundle Detection -> Passes Hard Guard
//    (C) Unresolvable blocked item -> Explicit remainingDeficitSummary
//    (D) 3-Step Roadmap classification + Lua Multi-Patch 100% Clean State Restoration + Overhead < 2s
// ===========================================================================
test('Phase4-2: Live Headless PoB 3.30 end-to-end Craft Rescue, Bundle Swap Detection, Clean Restore & 3-Step Roadmap', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 Headless PoB 端到端实算')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  try {
    // Player build:
    // - Base Ele Res tightly capped around 75% (Cold relies heavily on Helmet + Gloves; Lightning relies on Helmet)
    // - Str tightly capped around 95 (requires Str for Determination Lv15 / red gems)
    // - Main Skill: Ice Nova Lv19/0 + Spell Echo + Cold Penetration (reference upgrades gem + adds crit dmg support)
    // - Amulet has weak anoint (reference has stronger low-cost anoint)
    const curItemsXml = [
      '<Item id="1">Rarity: RARE\nPlayer Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n60% increased Spell Damage\nAdds 18 to 35 Cold Damage to Spells\n</Item>',
      // Player Helmet provides +46% Lightning Res and +40% Fire Res (taking it off for Heatshiver breaks Lightning Res!)
      '<Item id="2">Rarity: RARE\nPlayer Res Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+85 to maximum Life\n+40% to Fire Resistance\n+46% to Lightning Resistance\n</Item>',
      // Player Body Armour provides big Fire/Lightning baseline & tight Cold res (so removing Gloves breaks Cold Res!)
      '<Item id="3">Rarity: RARE\nPlayer Chest\nAstral Plate\nQuality: 20\nItem Level: 84\nImplicits: 1\n+12% to all Elemental Resistances\n+100 to maximum Life\n+45% to Fire Resistance\n+12% to Cold Resistance\n+38% to Lightning Resistance\n</Item>',
      // Player Gloves provide +42% Cold Res and +28 Strength (taking them off breaks Cold Res AND Strength!)
      '<Item id="4">Rarity: RARE\nPlayer Cold Str Gloves\nFingerless Silk Gloves\nQuality: 20\nItem Level: 84\nImplicits: 1\n14% increased Spell Damage\n+60 to maximum Life\n+42% to Cold Resistance\n+28 to Strength\n</Item>',
      // Player Ring 1: weak ring with only +20% Fire Res (reference Ring 1 has huge +48% Lightning Res + +45% Fire Res!)
      '<Item id="5">Rarity: RARE\nPlayer Weak Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+28 to maximum Life\n+45 to maximum Life\n+20% to Fire Resistance\n</Item>',
      // Player Ring 2: balanced res ring
      '<Item id="6">Rarity: RARE\nPlayer Res Ring Two\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Fire and Cold Resistances\n+65 to maximum Life\n+38% to Fire Resistance\n+36% to Cold Resistance\n+38% to Lightning Resistance\n</Item>',
      // Player Amulet: carries +68 Strength (so total Str ~182 >= 180 for Astral Plate; removing +28 Str Gloves drops Str to 154 < 180!)
      '<Item id="7">Rarity: RARE\nPlayer Amulet\nCitrine Amulet\nItem Level: 84\nImplicits: 1\n+22 to Strength and Dexterity\nAllocates Beef\n+60 to maximum Life\n+68 to Strength\n</Item>',
      // Player Boots: carries +30% Fire/25% Cold/25% Lightning Res + +50 Dexterity (needed for Dash Lv16)
      '<Item id="8">Rarity: RARE\nPlayer Res Boots\nSorcerer Boots\nItem Level: 84\nImplicits: 0\n+75 to maximum Life\n25% increased Movement Speed\n+30% to Fire Resistance\n+25% to Cold Resistance\n+25% to Lightning Resistance\n+50 to Dexterity\n</Item>'
    ].join('')

    const curSlotsXml = [
      '<Slot name="Weapon 1" itemId="1"/>',
      '<Slot name="Helmet" itemId="2"/>',
      '<Slot name="Body Armour" itemId="3"/>',
      '<Slot name="Gloves" itemId="4"/>',
      '<Slot name="Ring 1" itemId="5"/>',
      '<Slot name="Ring 2" itemId="6"/>',
      '<Slot name="Amulet" itemId="7"/>',
      '<Slot name="Boots" itemId="8"/>'
    ].join('')

    const curSkillsXml = [
      '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
      '<Gem nameSpec="Ice Nova" level="19" quality="0" enabled="true"/>',
      '<Gem nameSpec="Spell Echo" level="20" quality="20" enabled="true"/>',
      '<Gem nameSpec="Cold Penetration" level="20" quality="20" enabled="true"/>',
      '<Gem nameSpec="Added Cold Damage" level="20" quality="20" enabled="true"/>',
      '</Skill>',
      '<Skill enabled="true" slot="Helmet" label="">',
      '<Gem nameSpec="Hatred" level="20" quality="0" enabled="true"/>',
      '<Gem nameSpec="Determination" level="15" quality="0" enabled="true"/>',
      '<Gem nameSpec="Dash" level="14" quality="0" enabled="true"/>',
      '</Skill>'
    ].join('')

    // Reference build:
    // 1. Gloves (Rare): huge spell/crit DPS upgrade, has +44% Fire Resistance (swappable!) & open suffix, NO Cold Res & NO Str ->
    //    Single swap breaks Cold Res & Str -> Craft Rescue swaps Fire->Cold (Harvest) + crafts +30 Strength (Bench) -> PROMOTED!
    // 2. Helmet (Unique Heatshiver): massive Cold->Fire damage gain, has +25% Fire & Cold Res, NO Lightning Res ->
    //    Single swap breaks Lightning Res (cannot be crafted since Unique!) ->
    //    Bundle Swap Detection pairs [Heatshiver + Reference Ring 1 (+48% Lightning Res)] -> PASSES hard constraints!
    // 3. Ring 1 (Rare): massive +48% Lightning Res + +44% Fire Res + Cast Speed + Life -> passes solo & serves as complementary partner!
    // 4. Body Armour (Unique Skin of the Loyal / high-DPS res-less chest): single swap strips +12 all res & +45/40/38 triple res ->
    //    even with Ring 1, Cold/Fire/Lightning deficit stays huge -> stays in Step 3 with clear remainingDeficitSummary!
    // 5. Main Skill: Ice Nova 20/20 + Increased Critical Damage Support -> Step 1 Quick Win!
    // 6. Amulet Anoint: Snowforged (low-cost oil recipe) -> Step 1 Quick Win!
    const refItemsXml = [
      '<Item id="1">Rarity: RARE\nPlayer Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n60% increased Spell Damage\nAdds 18 to 35 Cold Damage to Spells\n</Item>',
      '<Item id="2">Rarity: UNIQUE\nHeatshiver\nLeather Hood\nQuality: 20\nItem Level: 84\nImplicits: 0\n+25% to Fire Resistance\n+25% to Cold Resistance\nGain 1% of Cold Damage as Extra Fire Damage per 1% Chill Effect on Enemy\nGain 30% of Cold Damage as Extra Fire Damage against Frozen Enemies\n</Item>',
      '<Item id="3">Rarity: UNIQUE\nDialla\'s Malefaction\nSage\'s Robe\nQuality: 20\nItem Level: 84\nImplicits: 0\nGems can be Socketed in this Item ignoring Socket Colour\nGems Socketed in Red Sockets have +2 to Level\nGems Socketed in Green Sockets have +30% to Quality\nGems Socketed in Blue Sockets gain 100% increased Experience\nHas no Attribute Requirements\n</Item>',
      '<Item id="4">Rarity: RARE\nRef Damage Gloves\nFingerless Silk Gloves\nQuality: 20\nItem Level: 84\nImplicits: 1\n16% increased Spell Damage\n+85 to maximum Life\n+44% to Fire Resistance\n+28% to Global Critical Strike Multiplier\n{crafted}+14% to Fire and Chaos Resistances\n</Item>',
      '<Item id="5">Rarity: RARE\nRef Res Cap Ring\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Fire and Lightning Resistances\n+75 to maximum Life\n+48% to Lightning Resistance\n+44% to Fire Resistance\n12% increased Cast Speed\n</Item>',
      '<Item id="6">Rarity: RARE\nPlayer Res Ring Two\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Fire and Cold Resistances\n+65 to maximum Life\n+38% to Fire Resistance\n+36% to Cold Resistance\n+38% to Lightning Resistance\n</Item>',
      '<Item id="7">Rarity: RARE\nPlayer Amulet\nCitrine Amulet\nItem Level: 84\nImplicits: 1\n+22 to Strength and Dexterity\nAllocates Heart of Ice\n+60 to maximum Life\n+68 to Strength\n</Item>',
      // Reference Boots: high-DPS unique boots with zero Dexterity -> breaks Dex requirement with NO Dex partner in ref build!
      '<Item id="8">Rarity: UNIQUE\nRalakesh\'s Impatience\nRiveted Boots\nQuality: 20\nItem Level: 84\nImplicits: 0\n+25% to Cold Resistance\n+25% to Chaos Resistance\n20% increased Movement Speed\nCount as having maximum number of Endurance Charges\nCount as having maximum number of Frenzy Charges\nCount as having maximum number of Power Charges\n</Item>'
    ].join('')

    const refSkillsXml = [
      '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
      '<Gem nameSpec="Ice Nova" level="20" quality="20" enabled="true"/>',
      '<Gem nameSpec="Spell Echo" level="20" quality="20" enabled="true"/>',
      '<Gem nameSpec="Cold Penetration" level="20" quality="20" enabled="true"/>',
      '<Gem nameSpec="Hypothermia" level="20" quality="20" enabled="true"/>',
      '</Skill>',
      '<Skill enabled="true" slot="Helmet" label="">',
      '<Gem nameSpec="Hatred" level="20" quality="0" enabled="true"/>',
      '<Gem nameSpec="Determination" level="15" quality="0" enabled="true"/>',
      '</Skill>'
    ].join('')

    const configXml = '<Input name="conditionEnemyChilled" boolean="true"/><Input name="conditionEnemyChilledEffect" number="30"/><Input name="conditionEnemyFrozen" boolean="true"/>'

    const currentXml = buildTestXml({
      itemsXml: curItemsXml,
      slotsXml: curSlotsXml,
      skillsXml: curSkillsXml,
      configXml
    })
    const referenceXml = buildTestXml({
      itemsXml: refItemsXml,
      slotsXml: curSlotsXml,
      skillsXml: refSkillsXml,
      configXml
    })

    // Load current snapshot first
    const currentSnapshot = await runtime.call('loadBuildXml', {
      xml: currentXml,
      configOverrides: { enemyIsBoss: 'Pinnacle', conditionEnemyChilled: true, conditionEnemyChilledEffect: 30, conditionEnemyFrozen: true },
      autoSelectMainSkill: true
    })

    // Sanity check baseline: all 3 elemental resistances are capped & Str requirement is met
    assert.ok(currentSnapshot.metrics.fireRes >= 75, `基线火抗应满抗，实际 ${currentSnapshot.metrics.fireRes}`)
    assert.ok(currentSnapshot.metrics.coldRes >= 75, `基线冰抗应满抗，实际 ${currentSnapshot.metrics.coldRes}`)
    assert.ok(currentSnapshot.metrics.lightningRes >= 75, `基线闪抗应满抗，实际 ${currentSnapshot.metrics.lightningRes}`)
    assert.ok(currentSnapshot.metrics.str >= currentSnapshot.metrics.reqStr,
      `基线力量应达标 (${currentSnapshot.metrics.str}/${currentSnapshot.metrics.reqStr})`)

    const estimator = new CostEstimator({
      server: { id: 'cn', language: 'zh-CN', origin: 'https://poe.game.qq.com' }
    })

    const diffRes = await runReferenceDiff(runtime, {
      currentXml,
      currentSnapshot,
      referenceXml,
      configOverrides: { enemyIsBoss: 'Pinnacle', conditionEnemyChilled: true, conditionEnemyChilledEffect: 30, conditionEnemyFrozen: true },
      activateUtilityFlasks: true,
      mainSocketGroup: currentSnapshot.summary.mainSocketGroup,
      preferences: { objective: 'dps', tradeOnlineStatus: 'instant' },
      server: { id: 'cn', language: 'zh-CN', origin: 'https://poe.game.qq.com' },
      league: 'S28',
      costEstimator: estimator
    })

    assert.ok(diffRes && Array.isArray(diffRes.items) && diffRes.roadmap, '应返回完整 referenceDiff 与 roadmap')

    // Verify (A): Rare Gloves broke Cold Res & Strength -> Rescued by Harvest + Bench -> Promoted to Step 2!
    const glovesCard = diffRes.items.find(c => c.subType === 'slot' && c.slotName === 'Gloves')
    assert.ok(glovesCard, '应生成参考手套卡片')
    assert.equal(glovesCard.craftRescued, true, '单换崩冰抗/力量的参考稀有手套应通过工艺自救实算晋升')
    assert.equal(glovesCard.passed, true, '工艺自救后应通过全部硬约束')
    assert.equal(glovesCard.rescueBadge, '工艺微调后可抄')
    assert.ok(glovesCard.craftingSteps.some(s => s.type === 'harvest'), '微调步骤应包含庄园换抗')
    assert.ok(glovesCard.craftingSteps.some(s => s.type === 'bench'), '微调步骤应包含工艺台补属性')
    assert.ok(glovesCard.costEstimate?.chaos > 0, '工艺自救应包含改造花费估算')
    assert.ok(glovesCard.delta.dpsPct > 0, `微调后手套应保留正 DPS 收益，实际 ${glovesCard.delta.dpsPct}%`)
    assert.equal(glovesCard.roadmapStep, 'solo_upgrades', '工艺自救晋升项应归入第二步：主力单件独立推进')
    assert.equal(glovesCard.tradeSearch?.kind, 'rare_substitute', '参考稀有装应提供「搜市集平替」')
    assert.equal(glovesCard.tradeSearch?.buttonLabel, '搜市集平替')

    // Verify (B): Unique Heatshiver Helmet broke Lightning Res -> Bundle Swap Detection pairs with Reference Ring 1 -> Passes!
    const helmCard = diffRes.items.find(c => c.subType === 'slot' && c.slotName === 'Helmet')
    assert.ok(helmCard, '应生成参考冰火头卡片')
    assert.equal(helmCard.isUnique, true)
    assert.equal(helmCard.passed, false, '冰火头单换崩闪电抗性，单换仍应标记为未通过')
    assert.ok(
      helmCard.bundleSwap?.passed === true,
      `冰火头应自动探测出互补捆绑搭档并通过全部硬约束; actual=${JSON.stringify({ score: helmCard.score, delta: helmCard.delta, violations: helmCard.violations, rem: helmCard.remainingDeficitSummary, bundleSwap: helmCard.bundleSwap, timings: diffRes.timings })}`
    )
    assert.ok(
      helmCard.bundleSwap.partners.some(p => p.slotName === 'Ring 1'),
      `冰火头应与补闪抗的参考左戒指捆绑，实际：${JSON.stringify(helmCard.bundleSwap.partnerLabels)}`
    )
    assert.match(helmCard.bundleSwap.label, /建议与【.*左戒指.*】捆绑更换/)
    assert.ok(helmCard.bundleSwap.delta.dpsPct > 15, `冰火头+戒指捆绑联合 DPS 应显著提升，实际 ${helmCard.bundleSwap.delta.dpsPct}%`)
    assert.ok(Array.isArray(helmCard.bundlePatches) && helmCard.bundlePatches.length >= 2, '捆绑卡片应附带完整多 patch 供一键组合试算')
    assert.equal(helmCard.roadmapStep, 'bundle_and_system', '捆绑联动卡片应归入第三步')
    assert.equal(helmCard.tradeSearch?.kind, 'unique', '参考暗金装应提供「搜市集同款」')
    assert.equal(helmCard.tradeSearch?.buttonLabel, '搜市集同款')

    // Verify unresolvable blocked Boots (Dex deficit with no Dex partner in reference build) explicitly states concrete remaining deficits
    const bootsCard = diffRes.items.find(c => c.subType === 'slot' && c.slotName === 'Boots')
    assert.ok(bootsCard && !bootsCard.passed && !bootsCard.bundleSwap?.passed, `缺少互补搭档的参考暗金鞋应保持未配平阻塞状态; actual=${JSON.stringify({ passed: bootsCard?.passed, bundleSwap: bootsCard?.bundleSwap?.label, rem: bootsCard?.remainingDeficitSummary, viols: bootsCard?.violations })}`)
    assert.match(bootsCard.remainingDeficitSummary, /换上后仍缺.*敏捷.*需在其他部位补足/, `未配平阻塞项应明示具体剩余敏捷缺口，实际：${bootsCard.remainingDeficitSummary}`)
    assert.equal(bootsCard.roadmapStep, 'bundle_and_system')

    // Verify (C): 3-Step Roadmap classification & Quick Wins cost estimates
    const step1 = diffRes.roadmap.steps.find(s => s.stepKey === 'quick_wins')
    const step2 = diffRes.roadmap.steps.find(s => s.stepKey === 'solo_upgrades')
    const step3 = diffRes.roadmap.steps.find(s => s.stepKey === 'bundle_and_system')
    assert.ok(step1 && step2 && step3, 'roadmap 应包含完整三步')
    assert.ok(step1.items.some(c => c.subType === 'gem' || c.subType === 'supportSet'), '第一步应包含宝石/辅助连法立抄项')
    assert.ok(step1.items.every(c => c.passed && c.costEstimate), '第一步立抄项应全部通过约束并附带花费估算')
    assert.ok(step2.items.some(c => c.slotName === 'Gloves' && c.craftRescued), '第二步应包含工艺自救晋升的手套')
    assert.ok(step2.items.some(c => c.slotName === 'Ring 1' && c.passed), '第二步应包含直接达标的参考戒指')
    assert.ok(step3.items.some(c => c.slotName === 'Helmet' && c.bundleSwap?.passed), '第三步应包含已探测配平的冰火头捆绑组合')

    // Verify (D): Overhead budget < 2000ms for added Craft Rescue + Bundle Probe evaluations
    const addedEvalMs = (diffRes.timings?.craftRescueElapsedMs || 0) + (diffRes.timings?.bundleProbeElapsedMs || 0)
    assert.ok(
      addedEvalMs < 2000,
      `新增工艺自救与捆绑联算总耗时应 < 2000ms，实际 ${addedEvalMs}ms (craft=${diffRes.timings?.craftRescueElapsedMs}ms, bundle=${diffRes.timings?.bundleProbeElapsedMs}ms, bundles=${diffRes.timings?.bundleEvaluatedCount})`
    )

    // Verify (E): Lua evaluateMultiPatchBundles leaves ZERO residual pollution on current loaded build!
    const postCheck = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      candidates: [
        {
          id: 'noop-helmet',
          slotName: 'Helmet',
          rawText: 'Rarity: RARE\nPlayer Res Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+85 to maximum Life\n+40% to Fire Resistance\n+46% to Lightning Resistance\n'
        }
      ]
    })
    assert.ok(postCheck?.before, 'evaluateMultiPatchBundles 后当前构筑应保持可用且干净')
    assert.equal(
      Math.round(postCheck.before.primaryDps),
      Math.round(currentSnapshot.metrics.primaryDps),
      '多 patch 捆绑试算后 Lua 内存中的基线 DPS 应 100% 干净还原无残留污染'
    )
    assert.equal(
      Math.round(postCheck.before.lightningRes),
      Math.round(currentSnapshot.metrics.lightningRes),
      '多 patch 捆绑试算后 Lua 内存中的闪电抗性应 100% 干净还原无残留污染'
    )
    assert.equal(
      Math.round(postCheck.before.coldRes),
      Math.round(currentSnapshot.metrics.coldRes),
      '多 patch 捆绑试算后 Lua 内存中的冰霜抗性应 100% 干净还原无残留污染'
    )

    // Verify (F): Bundle patches can also be executed directly via evaluatePatches (same path as UI "执行 PoB 组合试算")
    const simRes = await runtime.call('evaluatePatches', {
      xml: currentXml,
      configOverrides: { enemyIsBoss: 'Pinnacle', conditionEnemyChilled: true, conditionEnemyChilledEffect: 30, conditionEnemyFrozen: true },
      activateUtilityFlasks: true,
      mainSocketGroup: currentSnapshot.summary.mainSocketGroup,
      patches: helmCard.bundlePatches,
      includeXml: true
    })
    assert.ok(simRes.after.lightningRes >= 75, `捆绑组合经 evaluatePatches 实算后闪电抗性应达标，实际 ${simRes.after.lightningRes}`)
    assert.ok(simRes.after.fireRes >= 75 && simRes.after.coldRes >= 75, '捆绑组合后火冰抗性也应满抗')
    assert.ok(Math.abs(simRes.delta.dpsPct - helmCard.bundleSwap.delta.dpsPct) < 0.2,
      `evaluateMultiPatchBundles (${helmCard.bundleSwap.delta.dpsPct}%) 与 evaluatePatches (${simRes.delta.dpsPct}%) 实算结果应高度一致`)
    assert.ok(typeof simRes.patchedXml === 'string' && simRes.patchedXml.includes('<PathOfBuilding>'), '应能导出完整组合试算 XML')
  } finally {
    runtime.dispose()
  }
})
