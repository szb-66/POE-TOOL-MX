import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { isJewelSlotName, slotLabel } from '../shared/pobAdvisor.js'
import { CostEstimator } from '../electron/modules/pobAdvisor/costEstimator.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { loadCnTradeCatalog, loadEnglishTradeCatalog } from '../electron/modules/pobAdvisor/slotMods.js'
import {
  buildWeightedTradeQuery,
  resolveTradeCategoryForSlot,
  TradeAdvisor
} from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import {
  buildWatchersEyeDirectSearchUrl,
  buildWatchersEyeTradeQuery,
  enrichWatchersEyeReport,
  resolveWatchersEyeModCatalogInfo
} from '../electron/modules/pobAdvisor/watchersEye.js'

// Connected Witch tree reaching multiple regular jewel sockets (6230, 7960, 21984, 26196, 41263, 48768, 61419)
const CONNECTED_WITCH_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12128,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,19732,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63425,63447,63976,64210,64583'
// Connected Witch tree keeping ONLY sockets 6230 and 7960 allocated
const CONNECTED_WITCH_TWO_SOCKETS = CONNECTED_WITCH_NODES
  .split(',')
  .filter(id => !['21984', '26196', '41263', '48768', '61419'].includes(id))
  .join(',')
// Connected Witch tree keeping ONLY socket 6230 allocated
const CONNECTED_WITCH_SINGLE_SOCKET = CONNECTED_WITCH_NODES
  .split(',')
  .filter(id => !['7960', '21984', '26196', '41263', '48768', '61419'].includes(id))
  .join(',')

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
  socketsXml = '',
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
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets>${socketsXml}</Sockets></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

function createCoreSpellGearXml({ beltXml, extraItemsXml = '', extraSlotsXml = '' } = {}) {
  const baseItems = [
    '<Item id="1">Rarity: RARE\nDoom Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n70% increased Spell Damage\nAdds 20 to 40 Cold Damage to Spells\n15% increased Cast Speed\n</Item>',
    '<Item id="2">Rarity: RARE\nAstral Guard\nAstral Plate\nQuality: 20\nItem Level: 84\nImplicits: 1\n+12% to all Elemental Resistances\n+100 to maximum Life\n+48% to Fire Resistance\n+48% to Cold Resistance\n+48% to Lightning Resistance\n</Item>',
    '<Item id="3">Rarity: RARE\nRes Ring One\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Fire and Cold Resistances\n+70 to maximum Life\n+45% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>',
    '<Item id="4">Rarity: RARE\nRes Ring Two\nTwo-Stone Ring\nItem Level: 84\nImplicits: 1\n+16% to Cold and Lightning Resistances\n+70 to maximum Life\n+45% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>',
    beltXml || '<Item id="5">Rarity: UNIQUE\nDarkness Enthroned\nStygian Vise\nItem Level: 84\nImplicits: 1\nHas 1 Abyssal Socket\nHas 1 Abyssal Socket\n100% increased effect of Socketed Abyss Jewels\n</Item>',
    extraItemsXml
  ].join('')

  const baseSlots = [
    '<Slot name="Weapon 1" itemId="1"/>',
    '<Slot name="Body Armour" itemId="2"/>',
    '<Slot name="Ring 1" itemId="3"/>',
    '<Slot name="Ring 2" itemId="4"/>',
    '<Slot name="Belt" itemId="5"/>',
    extraSlotsXml
  ].join('')

  return { itemsXml: baseItems, slotsXml: baseSlots }
}

function createSpellSkillsXml({ includeVaalHasteNormal = false } = {}) {
  return [
    '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
    '<Gem nameSpec="Ice Nova" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Spell Echo" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Increased Critical Damage" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Cold Penetration" level="20" quality="20" enabled="true"/>',
    '</Skill>',
    '<Skill enabled="true" slot="Helmet" label="">',
    '<Gem nameSpec="Hatred" level="20" quality="0" enabled="true"/>',
    '<Gem nameSpec="Zealotry" level="20" quality="0" enabled="true"/>',
    '<Gem nameSpec="Determination" level="20" quality="0" enabled="true"/>',
    `<Gem nameSpec="Vaal Haste" level="20" quality="0" enabled="true" enableGlobal1="true" enableGlobal2="${includeVaalHasteNormal ? 'true' : 'false'}"/>`,
    '</Skill>'
  ].join('')
}

// ===========================================================================
// 1. PoB 3.30 WatchersEye tradeHashes dual-server catalog mapping (>= 95%)
//    + CN / INTL official trade query & jewel category mapping
// ===========================================================================
test('Phase3-1: PoB 3.30 WatchersEye tradeHashes achieve >=95% dual-server hit rate & build exact CN/INTL trade queries', async (t) => {
  const [intlCatalog, cnCatalog] = await Promise.all([
    loadEnglishTradeCatalog(),
    loadCnTradeCatalog()
  ])

  // Verify jewel slot labeling & trade category mapping
  assert.equal(isJewelSlotName('Jewel 6230'), true)
  assert.equal(isJewelSlotName('Belt Abyssal Socket 1'), true)
  assert.equal(isJewelSlotName('Belt'), false)
  assert.equal(slotLabel('Belt Abyssal Socket 1'), '腰带 · 深渊孔 1')
  assert.equal(slotLabel('Jewel 6230'), '天赋珠宝孔 #6230')
  assert.equal(resolveTradeCategoryForSlot('Jewel 6230', 'BaseJewel'), 'jewel.base')
  assert.equal(resolveTradeCategoryForSlot('Belt Abyssal Socket 1', 'AbyssJewel'), 'jewel.abyss')

  // Verify weighted trade query emits exact jewel.base / jewel.abyss category
  const qBase = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Jewel 6230',
      itemType: 'BaseJewel',
      jewelCategory: 'base',
      statWeights: [{ id: 'explicit.stat_983749596', weight: 0.45 }]
    },
    preferences: { budgetDivine: 5 }
  })
  assert.equal(qBase.query.filters.type_filters.filters.category.option, 'jewel.base')
  assert.equal(qBase.query.filters.type_filters.filters.rarity.option, 'nonunique')

  const qAbyss = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Belt Abyssal Socket 1',
      itemType: 'AbyssJewel',
      jewelCategory: 'abyss',
      statWeights: [{ id: 'explicit.stat_3299347043', weight: 0.12 }]
    },
    preferences: { budgetDivine: 5 }
  })
  assert.equal(qAbyss.query.filters.type_filters.filters.category.option, 'jewel.abyss')

  // Verify CN & INTL WatchersEye official trade query builders
  const cnQuery = buildWatchersEyeTradeQuery({
    statIds: ['explicit.stat_1222888897', 'explicit.stat_2753985507'],
    budgetDivine: 15,
    statusOption: 'instant',
    language: 'zh-CN'
  })
  assert.equal(cnQuery.query.name, '守望之眼')
  assert.equal(cnQuery.query.type, '三相珠宝')
  assert.equal(cnQuery.query.filters.type_filters.filters.rarity.option, 'unique')
  assert.equal(cnQuery.query.filters.type_filters.filters.category.option, 'jewel.base')
  assert.equal(cnQuery.query.filters.trade_filters.filters.price.max, 15)
  assert.deepEqual(
    cnQuery.query.stats[0].filters.map(f => f.id),
    ['explicit.stat_1222888897', 'explicit.stat_2753985507']
  )
  const cnDirectUrl = buildWatchersEyeDirectSearchUrl({
    origin: 'https://poe.game.qq.com',
    league: 'S28',
    queryPayload: cnQuery
  })
  assert.match(cnDirectUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/search\/S28\?q=/)

  const intlQuery = buildWatchersEyeTradeQuery({
    statIds: ['explicit.stat_1222888897'],
    budgetDivine: 10,
    statusOption: 'online',
    language: 'en'
  })
  assert.equal(intlQuery.query.name, "Watcher's Eye")
  assert.equal(intlQuery.query.type, 'Prismatic Jewel')
  assert.equal(intlQuery.query.status.option, 'online')

  // Verify full PoB 3.30 WatchersEye.lua tradeHash hit rate against BOTH CN and INTL catalogs
  const pobDir = findInstalledPobDir()
  const weLuaPath = pobDir ? path.join(pobDir, 'Data', 'Uniques', 'Special', 'WatchersEye.lua') : ''
  if (!weLuaPath || !fs.existsSync(weLuaPath)) {
    t.skip('本地未找到 PoB 3.30 WatchersEye.lua，跳过全量 hash 覆盖率核验')
    return
  }

  const rawLua = fs.readFileSync(weLuaPath, 'utf8')
  const entries = []
  for (const line of rawLua.split(/\r?\n/)) {
    const m = line.match(/^\s*\["([^"]+)"\]\s*=\s*\{(.*)\}\s*,?\s*$/)
    if (!m) continue
    const modId = m[1]
    if (modId.startsWith('SublimeVision') || modId.startsWith('SummonArbalist')) continue
    const body = m[2]
    const hashes = [...body.matchAll(/\[(\d+)\]\s*=/g)].map(x => x[1])
    const textMatch = body.match(/affix\s*=\s*"",\s*(.*),\s*statOrder/)
    const parts = [...(textMatch?.[1] || '').matchAll(/"([^"]+)"/g)].map(x => x[1])
    entries.push({
      modId,
      template: parts.join(' '),
      rolledLine: parts.join(' ').replace(/\(([\d.]+)-([\d.]+)\)/g, (_, a) => a),
      tradeHash: hashes[0] || '',
      tradeHashes: hashes
    })
  }

  assert.ok(entries.length >= 100, `期望解析到 >= 100 条 WatchersEye 词缀，实际 ${entries.length}`)
  let cnHits = 0
  let intlHits = 0
  for (const mod of entries) {
    const cnInfo = resolveWatchersEyeModCatalogInfo(mod, { intlCatalog, cnCatalog, serverId: 'cn' })
    const intlInfo = resolveWatchersEyeModCatalogInfo(mod, { intlCatalog, cnCatalog, serverId: 'international' })
    if (cnInfo.cnQueryable) cnHits++
    if (intlInfo.intlQueryable) intlHits++
  }

  const cnRate = cnHits / entries.length
  const intlRate = intlHits / entries.length
  assert.ok(cnRate >= 0.95, `国服 WatchersEye tradeHashes 命中率应 >= 95%，实际 ${(cnRate * 100).toFixed(2)}% (${cnHits}/${entries.length})`)
  assert.ok(intlRate >= 0.95, `国际服 WatchersEye tradeHashes 命中率应 >= 95%，实际 ${(intlRate * 100).toFixed(2)}% (${intlHits}/${entries.length})`)
})

// ===========================================================================
// 2. Live Headless PoB 3.30 optimizeWatchersEye:
//    - Permanent active auras only (Vaal-only excluded)
//    - Empty socket / Existing WE replacement / Weakest safe rare / Virtual socket (never Abyssal, never Unique)
//    - Single Top 10 & Double Top 8 accuracy + speed < 1.5s
//    - On-demand live listing real Roll + 3rd mod evaluation + valuePerDivine dual sort
// ===========================================================================
test('Phase3-2: Headless PoB 3.30 optimizeWatchersEye & on-demand live listing real-Roll evaluation', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 Headless PoB 实算')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  try {
    // --- Scenario A: Empty allocated regular socket (6230) + Darkness Enthroned Abyssal sockets + Vaal Haste (Vaal-only) ---
    const gearA = createCoreSpellGearXml()
    const xmlA = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      itemsXml: gearA.itemsXml,
      slotsXml: gearA.slotsXml,
      skillsXml: createSpellSkillsXml({ includeVaalHasteNormal: false })
    })

    const snapA = await runtime.call('loadBuildXml', { xml: xmlA, mainSocketGroup: 1 })
    const weA = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })

    assert.ok(weA.activeAuras.includes('Hatred'), '应识别常驻开启的 Hatred')
    assert.ok(weA.activeAuras.includes('Zealotry'), '应识别常驻开启的 Zealotry')
    assert.ok(weA.activeAuras.includes('Determination'), '应识别常驻开启的 Determination')
    assert.equal(weA.activeAuras.includes('Haste'), false, '仅用瓦尔的 Vaal Haste (enableGlobal2=false) 绝不得计入常驻三相光环池')
    assert.ok(weA.excludedVaalOnlyAuras.includes('Haste'), '应透出被排除的仅瓦尔光环 Haste')

    assert.equal(weA.targetMode, 'empty_socket', '有空置普通天赋珠宝孔时应优先选用空孔')
    assert.match(weA.targetSlotName, /^Jewel \d+$/, '三相目标孔必须是普通天赋珠宝孔，绝不可塞入深渊插槽')
    assert.equal(/Abyssal/i.test(weA.targetSlotName), false)

    assert.ok(weA.elapsedMs < 1500, `三相单/双词缀本地秒算耗时应 < 1500ms，实际 ${weA.elapsedMs}ms`)
    assert.ok(weA.singleMods.length >= 5 && weA.singleMods.length <= 10, `单词缀排行应为 Top 10，实际 ${weA.singleMods.length}`)
    assert.ok(weA.doubleMods.length >= 4 && weA.doubleMods.length <= 8, `双词缀排行应为 Top 8，实际 ${weA.doubleMods.length}`)
    assert.ok(weA.singleMods[0].score > 2, `单条最强三相词缀应带来明显正收益，实际 ${weA.singleMods[0].score}`)
    assert.ok(weA.doubleMods[0].score > weA.singleMods[0].score, '双词缀黄金组合收益应高于单条词缀')

    // Ensure no duplicate modId or duplicate group inside any double-mod pair
    for (const pair of weA.doubleMods) {
      assert.equal(pair.mods.length, 2)
      assert.notEqual(pair.mods[0].modId, pair.mods[1].modId)
      assert.notEqual(pair.mods[0].group, pair.mods[1].group)
    }

    // Verify JS enrichment & catalog resolution
    const enrichedA = await enrichWatchersEyeReport(weA, {
      server: { id: 'cn', language: 'zh-CN', origin: 'https://poe.game.qq.com' },
      league: 'S28',
      preferences: { objective: 'balanced', budgetDivine: 20 }
    })
    assert.ok(enrichedA.singleMods[0].tradeQueryable, 'Top 1 单条三相词缀应可直接查国服市集')
    assert.ok(enrichedA.doubleMods[0].tradeQueryable, 'Top 1 双条三相词缀应可直接查国服市集')
    assert.match(enrichedA.doubleMods[0].tradeSearchUrl, /^https:\/\/poe\.game\.qq\.com\/trade\/search\/S28\?q=/)
    assert.ok(enrichedA.doubleMods[0].patch && enrichedA.doubleMods[0].patch.type === 'equipJewel')

    // --- Scenario B: Already wearing a Watcher's Eye (Limited to: 1) even though another empty socket exists ---
    const existingWeXml = '<Item id="10">Rarity: UNIQUE\nWatcher\'s Eye\nPrismatic Jewel\nItem Level: 86\nLimited to: 1\nImplicits: 0\n5% increased maximum Energy Shield\n5% increased maximum Life\n5% increased maximum Mana\n+600 to Armour while affected by Determination\n</Item>'
    const gearB = createCoreSpellGearXml({
      extraItemsXml: existingWeXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="10"/>'
    })
    const xmlB = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="10"/>',
      itemsXml: gearB.itemsXml,
      slotsXml: gearB.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlB, mainSocketGroup: 1 })
    const weB = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weB.targetMode, 'replace_existing_we', '已穿戴守望之眼时必须按替换当前三相计算')
    assert.equal(weB.targetSlotName, 'Jewel 6230', '必须锁定原三相所在槽位 Jewel 6230（即使有其他空孔）')
    assert.ok(weB.currentWatchersEye && weB.currentWatchersEye.slotName === 'Jewel 6230')
    assert.ok(weB.doubleMods[0].score > 3, `双词缀升级相对弱单条三相应产出显著正净提升，实际 ${weB.doubleMods[0].score}`)

    // --- Scenario C1: No empty sockets -> 1 Unique Jewel (6230) + 1 Weak Rare Jewel (7960) -> MUST replace Rare, NEVER Unique ---
    const uniqueJewelXml = '<Item id="11">Rarity: UNIQUE\nIntuitive Leap\nViridian Jewel\nItem Level: 84\nLimited to: 1\nImplicits: 0\nPassives in Radius can be Allocated without being connected to your tree\n</Item>'
    const weakRareJewelXml = '<Item id="12">Rarity: RARE\nWeak Gem\nCobalt Jewel\nItem Level: 84\nImplicits: 0\n8% increased Spell Damage\n</Item>'
    const gearC1 = createCoreSpellGearXml({
      extraItemsXml: uniqueJewelXml + weakRareJewelXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="11"/><Slot name="Jewel 7960" itemId="12"/>'
    })
    const xmlC1 = buildTestXml({
      nodes: CONNECTED_WITCH_TWO_SOCKETS,
      socketsXml: '<Socket nodeId="6230" itemId="11"/><Socket nodeId="7960" itemId="12"/>',
      itemsXml: gearC1.itemsXml,
      slotsXml: gearC1.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    const snapC1 = await runtime.call('loadBuildXml', { xml: xmlC1, mainSocketGroup: 1 })
    const extraEmptyC1 = (snapC1.jewelAudit?.emptySockets || []).filter(s => s.kind !== 'abyssal')
    assert.equal(extraEmptyC1.length, 0, '场景 C1 不应有多余空普通珠宝孔')
    const weC1 = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weC1.targetMode, 'replace_rare', '无空孔且有普通稀有珠宝时应选择替换最弱稀有珠宝')
    assert.equal(weC1.targetSlotName, 'Jewel 7960', '绝不可替换暗金珠宝 6230，必须选择普通稀有珠宝 7960')

    // --- Scenario C2: Single allocated socket occupied by Unique Jewel + Darkness Enthroned Abyssal sockets -> virtual_socket ---
    const gearC2 = createCoreSpellGearXml({
      extraItemsXml: uniqueJewelXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="11"/>'
    })
    const xmlC2 = buildTestXml({
      nodes: CONNECTED_WITCH_SINGLE_SOCKET,
      socketsXml: '<Socket nodeId="6230" itemId="11"/>',
      itemsXml: gearC2.itemsXml,
      slotsXml: gearC2.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlC2, mainSocketGroup: 1 })
    const weC2 = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weC2.targetMode, 'virtual_socket', '所有已点亮普通珠宝孔均被暗金占满时，应切至虚拟新增普通珠宝孔模式')
    assert.notEqual(weC2.targetSlotName, 'Jewel 6230', '严禁替换暗金珠宝孔 6230')
    assert.equal(/Abyssal/i.test(weC2.targetSlotName), false, '严禁塞入深渊插槽')
    assert.ok(weC2.doubleMods[0].score > 3, '虚拟新增普通珠宝孔模式仍应算出真实正向收益')

    // --- Scenario D: On-demand live Watcher's Eye market listings (real Roll + 3rd aura mod + valuePerDivine dual sort) ---
    const mockListings = [
      {
        id: 'we-listing-high-end',
        listing: {
          method: 'psapi',
          hideout_token: 'tok-high',
          price: { amount: 12, currency: 'divine' },
          account: { name: 'SellerHigh' }
        },
        item: {
          frameType: 3,
          name: "Watcher's Eye",
          typeLine: 'Prismatic Jewel',
          baseType: 'Prismatic Jewel',
          ilvl: 86,
          explicitMods: [
            '6% increased maximum Energy Shield',
            '6% increased maximum Life',
            '6% increased maximum Mana',
            'Damage Penetrates 15% Cold Resistance while affected by Hatred',
            '+1.8% to Critical Strike Chance while affected by Hatred',
            '15% increased Cast Speed while affected by Zealotry' // Bonus 3rd active aura mod!
          ]
        }
      },
      {
        id: 'we-listing-budget-roi',
        listing: {
          method: 'psapi',
          hideout_token: 'tok-roi',
          price: { amount: 2, currency: 'divine' },
          account: { name: 'SellerBudget' }
        },
        item: {
          frameType: 3,
          name: "Watcher's Eye",
          typeLine: 'Prismatic Jewel',
          baseType: 'Prismatic Jewel',
          ilvl: 86,
          explicitMods: [
            '5% increased maximum Energy Shield',
            '5% increased maximum Life',
            '5% increased maximum Mana',
            'Damage Penetrates 14% Cold Resistance while affected by Hatred',
            '+1.5% to Critical Strike Chance while affected by Hatred'
          ]
        }
      }
    ]

    let capturedSearchPayload = null
    const mockTradeClient = {
      origin: 'https://www.pathofexile.com',
      getRecommendedDelayMs: () => 0,
      search: async (_league, payload) => {
        capturedSearchPayload = payload
        return { id: 'q-we-1', total: 2, result: mockListings.map(x => x.id) }
      },
      fetch: async () => ({ result: mockListings })
    }
    const advisor = new TradeAdvisor({
      tradeClient: mockTradeClient,
      priceCheckService: { getStatus: () => ({ league: 'Mirage', dcRate: { value: 150 } }) },
      auth: { getStatus: () => ({ league: 'Mirage' }) },
      server: { id: 'international', label: '国际服', language: 'en', origin: 'https://www.pathofexile.com' },
      costEstimator: new CostEstimator({ server: { id: 'international' } })
    })

    const sessionForWe = {
      effectiveXml: xmlA,
      league: 'Mirage',
      smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
      snapshot: snapA,
      diagnostics: {},
      preferences: { objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 20, tradeOnlineStatus: 'instant' },
      localOptimizations: { watchersEye: enrichedA }
    }

    const liveResMax = await advisor.scanWatchersEyeListings({
      runtime,
      session: sessionForWe,
      comboId: enrichedA.doubleMods[0].comboId,
      statIds: ['explicit.stat_1222888897', 'explicit.stat_2753985507'],
      label: '憎恨冰穿 + 憎恨基础暴',
      league: 'Mirage'
    })

    assert.ok(capturedSearchPayload?.query?.name === "Watcher's Eye", '国际服在售检索应锁定 Watcher\'s Eye')
    assert.equal(liveResMax.recommended.length, 2)
    assert.equal(liveResMax.recommended[0].listingId, 'we-listing-high-end', '极限提升排序下含第 3 条狂热施速词缀的高配三相必须排第一')
    assert.ok(
      liveResMax.recommended[0].effectiveScore > liveResMax.recommended[1].effectiveScore,
      '附带第 3 条激活光环词缀 + 更高 Roll 的在售三相在 PoB 实算中必须得分更高'
    )
    assert.ok(liveResMax.recommended[0].valuePerDivine > 0 && liveResMax.recommended[1].valuePerDivine > 0)
    assert.ok(
      liveResMax.recommended[1].valuePerDivine > liveResMax.recommended[0].valuePerDivine,
      '2D 挂单的每 D 性价比应高于 12D 挂单'
    )

    // Switch to value_per_divine sort mode -> 2D high-ROI Watcher's Eye ranks #1
    sessionForWe.preferences.sortMode = 'value_per_divine'
    const liveResRoi = await advisor.scanWatchersEyeListings({
      runtime,
      session: sessionForWe,
      comboId: enrichedA.doubleMods[0].comboId,
      statIds: ['explicit.stat_1222888897', 'explicit.stat_2753985507'],
      league: 'Mirage'
    })
    assert.equal(liveResRoi.recommended[0].listingId, 'we-listing-budget-roi', '每 D 性价比排序下 2D 高性价比三相必须排第一')
  } finally {
    runtime.dispose()
  }
})

// ===========================================================================
// 3. Live Headless PoB 3.30 Regular Jewel sockets (empty & rare) + Darkness Enthroned
//    Abyssal sockets stat weights, Unique Jewel lock protection, and trade evaluation
// ===========================================================================
test('Phase3-3: Headless PoB 3.30 Regular & Darkness Enthroned Abyssal jewel weights, Unique lock, and trade scan', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 Headless PoB 实算')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  try {
    const uniqueJewelXml = '<Item id="11">Rarity: UNIQUE\nIntuitive Leap\nViridian Jewel\nItem Level: 84\nLimited to: 1\nImplicits: 0\nPassives in Radius can be Allocated without being connected to your tree\n</Item>'
    const rareJewelXml = '<Item id="12">Rarity: RARE\nBasic Cobalt\nCobalt Jewel\nItem Level: 84\nImplicits: 0\n+10 to Intelligence\n</Item>'
    const weakAbyssXml = '<Item id="13">Rarity: RARE\nBasic Eye\nHypnotic Eye Jewel\nItem Level: 84\nImplicits: 0\n+15 to maximum Life\n</Item>'

    const gearDE = createCoreSpellGearXml({
      extraItemsXml: uniqueJewelXml + rareJewelXml + weakAbyssXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="11"/><Slot name="Jewel 7960" itemId="12"/><Slot name="Belt Abyssal Socket 1" itemId="13"/>'
    })
    const xmlDE = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="11"/><Socket nodeId="7960" itemId="12"/>',
      itemsXml: gearDE.itemsXml,
      slotsXml: gearDE.slotsXml,
      skillsXml: createSpellSkillsXml()
    })

    const snapDE = await runtime.call('loadBuildXml', { xml: xmlDE, mainSocketGroup: 1 })
    const weightsDE = await runtime.call('computeSlotStatWeights', { objective: 'balanced' })

    // Regular 10 equipment slots remain intact for full backward compatibility
    assert.equal(weightsDE.slots.length, 10, '常规装备槽位 slots 应保持 10 个不变')
    assert.ok(Array.isArray(weightsDE.jewelSlots) && weightsDE.jewelSlots.length >= 4, `应返回常规珠宝孔 + 黑暗宝座双深渊孔，实际 ${weightsDE.jewelSlots?.length}`)

    const lockedUnique = weightsDE.jewelSlots.find(s => s.slotName === 'Jewel 6230')
    const rareRegular = weightsDE.jewelSlots.find(s => s.slotName === 'Jewel 7960')
    const abyss1 = weightsDE.jewelSlots.find(s => s.slotName === 'Belt Abyssal Socket 1')
    const abyss2 = weightsDE.jewelSlots.find(s => s.slotName === 'Belt Abyssal Socket 2')

    assert.ok(lockedUnique, '应检出暗金珠宝槽位 Jewel 6230')
    assert.equal(lockedUnique.jewelLocked, true, '暗金珠宝孔必须自动标记 jewelLocked=true')
    assert.equal(lockedUnique.isUnique, true)
    assert.equal(lockedUnique.statWeights.length, 0, '锁定暗金珠宝孔不应生成黄珠宝替换权重')

    assert.ok(rareRegular, '应检出普通稀有珠宝孔 Jewel 7960')
    assert.equal(rareRegular.jewelLocked, false)
    assert.equal(rareRegular.jewelCategory, 'base')
    assert.ok(rareRegular.statWeights.length >= 3, '普通稀有珠宝孔应生成常规珠宝专用边际词缀权重')

    assert.ok(abyss1 && abyss2, '应同时检出黑暗宝座的 2 个深渊插槽')
    assert.equal(abyss1.jewelCategory, 'abyss')
    assert.equal(abyss1.socketEffectPct, 200, '100% 增效的黑暗宝座应识别出 200% 深渊珠宝效果')
    assert.equal(abyss2.isEmptySocket, true, '第 2 个深渊插槽应识别为空孔')
    assert.ok(abyss1.statWeights.some(w => w.id === 'explicit.stat_2469416729' || w.id === 'explicit.stat_3299347043'), '黑暗宝座深渊孔应检出法术冰霜点伤/固定最大生命等深渊专用词缀权重')

    // Compare same Abyss Jewel gain inside Darkness Enthroned (100% inc effect) vs plain Stygian Vise (0% inc effect)
    const testAbyssRaw = [
      'Rarity: RARE',
      'Gloom Gaze',
      'Hypnotic Eye Jewel',
      'Item Level: 84',
      'Implicits: 0',
      '+40 to maximum Life',
      'Adds 20 to 36 Cold Damage to Spells',
      '+12% to Global Critical Strike Multiplier'
    ].join('\n')

    const evalDE = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Belt Abyssal Socket 2',
      candidates: [{ id: 'abyss-test', rawText: testAbyssRaw }]
    })
    const dpsGainDE = evalDE.results[0]?.delta?.dpsPct || 0
    assert.ok(dpsGainDE > 3, `黑暗宝座 100% 增效深渊孔放入法术点伤深渊珠宝应有显著 DPS 提升，实际 ${dpsGainDE}%`)

    const plainStygianXml = '<Item id="5">Rarity: RARE\nPlain Vise\nStygian Vise\nItem Level: 84\nImplicits: 1\nHas 1 Abyssal Socket\n+70 to maximum Life\n</Item>'
    const gearPlain = createCoreSpellGearXml({
      beltXml: plainStygianXml,
      extraItemsXml: uniqueJewelXml + rareJewelXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="11"/><Slot name="Jewel 7960" itemId="12"/>'
    })
    const xmlPlain = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="11"/><Socket nodeId="7960" itemId="12"/>',
      itemsXml: gearPlain.itemsXml,
      slotsXml: gearPlain.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlPlain, mainSocketGroup: 1 })
    const evalPlain = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Belt Abyssal Socket 1',
      candidates: [{ id: 'abyss-plain', rawText: testAbyssRaw }]
    })
    const dpsGainPlain = evalPlain.results[0]?.delta?.dpsPct || 0
    assert.ok(
      dpsGainDE > dpsGainPlain * 1.7,
      `黑暗宝座 100% 增效下的深渊珠宝 DPS 增幅 (${dpsGainDE.toFixed(2)}%) 应显著高于普通冥河腰带 (${dpsGainPlain.toFixed(2)}%)`
    )

    // End-to-end TradeAdvisor.scanSlot on Darkness Enthroned Abyssal Socket 2 & locked Unique jewel guard
    const capturedCategories = []
    const mockAbyssListings = [
      {
        id: 'abyss-list-1',
        listing: { method: 'psapi', hideout_token: 'tok-ab1', price: { amount: 2, currency: 'divine' }, account: { name: 'AbyssSeller' } },
        item: {
          frameType: 2,
          name: 'Gloom Gaze',
          typeLine: 'Hypnotic Eye Jewel',
          baseType: 'Hypnotic Eye Jewel',
          ilvl: 84,
          explicitMods: [
            '+40 to maximum Life',
            'Adds 20 to 36 Cold Damage to Spells',
            '+12% to Global Critical Strike Multiplier'
          ]
        }
      }
    ]
    const tradeAdvisor = new TradeAdvisor({
      tradeClient: {
        origin: 'https://www.pathofexile.com',
        getRecommendedDelayMs: () => 0,
        search: async (_league, payload) => {
          capturedCategories.push(payload?.query?.filters?.type_filters?.filters?.category?.option)
          return { id: 'q-ab-1', total: 1, result: ['abyss-list-1'] }
        },
        fetch: async () => ({ result: mockAbyssListings })
      },
      priceCheckService: { getStatus: () => ({ league: 'Mirage', dcRate: { value: 150 } }) },
      auth: { getStatus: () => ({ league: 'Mirage' }) },
      server: { id: 'international', label: '国际服', language: 'en', origin: 'https://www.pathofexile.com' },
      costEstimator: new CostEstimator({ server: { id: 'international' } })
    })

    const sessionDE = {
      effectiveXml: xmlDE,
      league: 'Mirage',
      smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
      snapshot: snapDE,
      diagnostics: {},
      preferences: { objective: 'balanced', sortMode: 'value_per_divine', budgetDivine: 10, tradeOnlineStatus: 'instant' },
      localOptimizations: {
        slotWeights: weightsDE.slots,
        jewelSlotWeights: weightsDE.jewelSlots
      }
    }

    // 1. Locked unique jewel slot MUST reject rare-jewel trade scan
    await assert.rejects(
      () => tradeAdvisor.scanSlot({ runtime, session: sessionDE, slotName: 'Jewel 6230', league: 'Mirage' }),
      /锁槽|保护/,
      '暗金珠宝锁槽必须拦截普通黄珠宝扫货'
    )

    // 2. Darkness Enthroned Abyssal Socket 2 scan succeeds with jewel.abyss category & equipJewel patch
    const abyssScanRes = await tradeAdvisor.scanSlot({
      runtime,
      session: sessionDE,
      slotName: 'Belt Abyssal Socket 2',
      league: 'Mirage'
    })
    assert.ok(capturedCategories.includes('jewel.abyss'), '深渊插槽扫货必须使用 jewel.abyss 分类')
    assert.equal(abyssScanRes.recommended.length, 1)
    assert.equal(abyssScanRes.recommended[0].patch.type, 'equipJewel')
    assert.equal(abyssScanRes.recommended[0].patch.slotName, 'Belt Abyssal Socket 2')
    assert.ok(abyssScanRes.recommended[0].valuePerDivine > 0, '深渊珠宝换装应产出 +X.X% / D 性价比')
  } finally {
    runtime.dispose()
  }
})

// ===========================================================================
// 4. Item 501 Regression:
//    - Equipped WE (5% Life / 4% ES / 5% Mana + 8% Determ PDR + 753 Determ Armour + PoI Frostbite)
//      vs midpoint candidate (7% PDR + 800 Armour): preserves 3 fixed mods, anchors asymptotic EHP,
//      and excludes 0-marginal dead mods (capped block) from doubleMods.
//    - Corrupted implicit preservation in replace_existing_we mode.
//    - Sublime Vision / Bound by Destiny (Prismatic Jewel) MUST NOT be misclassified as Watcher's Eye.
// ===========================================================================
test('Phase3-4: Item 501 Watcher\'s Eye fixed mods, corrupted implicit preservation, dead-mod filtering & Prismatic Jewel guard', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 Headless PoB 实算')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  // Witch tree without The Agnostic (19732) so Energy Shield is active
  const witchNodesWithEs = CONNECTED_WITCH_NODES.split(',').filter(id => id !== '19732').join(',')

  try {
    // --- Case 1: User's exact Watcher's Eye + Aegis Aurora high-block asymptotic EHP build ---
    const userWeXml = [
      '<Item id="10">Rarity: UNIQUE',
      "Watcher's Eye",
      'Prismatic Jewel',
      'Item Level: 87',
      'Limited to: 1',
      'Implicits: 0',
      '4% increased maximum Energy Shield',
      '5% increased maximum Life',
      '5% increased maximum Mana',
      '8% additional Physical Damage Reduction while affected by Determination',
      '+753 to Armour while affected by Determination',
      'Unaffected by Frostbite while affected by Purity of Ice',
      '</Item>'
    ].join('\n')

    const aegisGearXml = [
      '<Item id="1">Rarity: RARE\nSaintly Guard\nSaintly Chainmail\nQuality: 20\nItem Level: 86\nImplicits: 0\n+2200 to Armour\n+600 to maximum Energy Shield\n+1500 to maximum Life\n+150% to Fire Resistance\n+150% to Cold Resistance\n+150% to Lightning Resistance\n+140% to Chaos Resistance\n+5% to all maximum Elemental Resistances\n+10% additional Physical Damage Reduction\n+75% Chance to Block Attack Damage\n+75% Chance to Block Spell Damage\n180% increased Global Armour\n</Item>',
      '<Item id="2">Rarity: UNIQUE\nAegis Aurora\nChampion Kite Shield\nQuality: 20\nItem Level: 84\nImplicits: 0\n+6% Chance to Block\n100% increased Armour and Energy Shield\n+10% to all Elemental Resistances\n+5% to maximum Cold Resistance\nReplenishes Energy Shield by 2% of Armour when you Block\n</Item>',
      userWeXml
    ].join('')
    const aegisSlotsXml = '<Slot name="Body Armour" itemId="1"/><Slot name="Weapon 2" itemId="2"/><Slot name="Jewel 6230" itemId="10"/>'
    const auraSkillsXml = [
      '<Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Determination" level="21" quality="20" enabled="true"/></Skill>',
      '<Skill enabled="true"><Gem nameSpec="Vitality" level="20" quality="0" enabled="true"/></Skill>',
      '<Skill enabled="true"><Gem nameSpec="Haste" level="20" quality="0" enabled="true"/></Skill>'
    ].join('')

    const xmlUserCase = buildTestXml({
      ascendClassName: 'Necromancer',
      ascendClassId: 3,
      level: 98,
      nodes: witchNodesWithEs,
      socketsXml: '<Socket nodeId="6230" itemId="10"/>',
      itemsXml: aegisGearXml,
      slotsXml: aegisSlotsXml,
      skillsXml: auraSkillsXml,
      configXml: '<Input name="enemyIsBoss" string="Pinnacle"/>'
    })

    await runtime.call('loadBuildXml', { xml: xmlUserCase, mainSocketGroup: 1 })
    const weUser = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weUser.targetMode, 'replace_existing_we')
    assert.equal(weUser.targetSlotName, 'Jewel 6230')

    // Verify candidate with Determination PDR + Determination Armour includes all 3 fixed mods & matches Life/ES/Armour
    const samePair = weUser.doubleMods.find(p =>
      p.mods.some(m => /additional Physical Damage Reduction while affected by Determination/i.test(m.rolledLine)) &&
      p.mods.some(m => /\+800 to Armour while affected by Determination/i.test(m.rolledLine))
    )
    assert.ok(samePair, '应包含「坚定 7% 物减 + 坚定 +800 护甲」双词缀组合')
    assert.match(samePair.rawText, /5% increased maximum Energy Shield/)
    assert.match(samePair.rawText, /5% increased maximum Life/)
    assert.match(samePair.rawText, /5% increased maximum Mana/)
    assert.equal(samePair.delta.lifeDiff, 0, '5% 生命固定词缀生效，相对原 5% 生命应无损失')
    assert.ok(samePair.delta.esDiff > 0, `5% ES 固定词缀生效，相对原 4% ES 应为正增量，实际 ${samePair.delta.esDiff}`)
    assert.ok(samePair.after.armour > samePair.before.armour, '800 护甲应高于原 753 护甲')
    assert.equal(samePair.delta.ehpAsymptotic, true, 'Aegis 高格挡回盾近无穷 EHP 构筑应识别为 ehpAsymptotic=true')
    assert.ok(Math.abs(samePair.delta.effectiveEhpPct) < 5, `同词缀组合锚定后 EHP 应在 ±5% 内，实际 ${samePair.delta.effectiveEhpPct}%`)

    // Zero-marginal capped Attack Block mod MUST NOT be forced into doubleMods
    const cappedBlockSingle = weUser.singleMods.find(s => /Chance to Block Attack Damage while affected by Determination/i.test(s.rolledLine))
    if (cappedBlockSingle && cappedBlockSingle.marginalScore <= 0.05) {
      const hasDeadBlockPair = weUser.doubleMods.some(p =>
        p.mods.some(m => /Chance to Block Attack Damage while affected by Determination/i.test(m.rolledLine))
      )
      assert.equal(hasDeadBlockPair, false, '零边际收益（格挡已满上限）词缀不得被硬凑入双词缀组合')
    }

    // Verify enriched fixedModsZh avoids Golem mistranslation
    const enrichedUser = await enrichWatchersEyeReport(weUser, {
      server: { id: 'international', language: 'en', origin: 'https://www.pathofexile.com' },
      league: 'Mirage',
      preferences: { objective: 'balanced' }
    })
    assert.deepEqual(
      enrichedUser.currentWatchersEye.fixedModsZh,
      ['能量护盾上限提高 4%', '生命上限提高 5%', '魔力上限提高 5%'],
      '三相固定词缀中文展示应准确，不得出现「魔像」误译'
    )

    // --- Case 2: Corrupted implicit preservation when replacing existing Watcher's Eye ---
    const corruptedWeXml = [
      '<Item id="10">Rarity: UNIQUE',
      "Watcher's Eye",
      'Prismatic Jewel',
      'Item Level: 87',
      'Limited to: 1',
      'Implicits: 1',
      'Corrupted Blood cannot be inflicted on you',
      '5% increased maximum Energy Shield',
      '5% increased maximum Life',
      '5% increased maximum Mana',
      '+600 to Armour while affected by Determination',
      'Corrupted',
      '</Item>'
    ].join('\n')
    const gearCorrupted = createCoreSpellGearXml({
      extraItemsXml: corruptedWeXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="10"/>'
    })
    const xmlCorrupted = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="10"/>',
      itemsXml: gearCorrupted.itemsXml,
      slotsXml: gearCorrupted.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlCorrupted, mainSocketGroup: 1 })
    const weCorrupted = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weCorrupted.targetMode, 'replace_existing_we')
    assert.deepEqual(weCorrupted.preservedImplicits, ['Corrupted Blood cannot be inflicted on you'])
    assert.match(weCorrupted.doubleMods[0].rawText, /Implicits: 1\nCorrupted Blood cannot be inflicted on you\n/)
    assert.equal(weCorrupted.doubleMods[0].after.corruptedBloodImmune, true, '本地词缀对照沿用腐化之血基底后不应误丢免疫')

    // --- Case 3: Sublime Vision (Prismatic Jewel) MUST NOT be misclassified as Watcher's Eye ---
    const sublimeVisionXml = [
      '<Item id="15">Rarity: UNIQUE',
      'Sublime Vision',
      'Prismatic Jewel',
      'Item Level: 86',
      'Limited to: 1',
      'Implicits: 0',
      'Aura Skills other than Determination are Disabled',
      '+25% to Chaos Resistance while affected by Determination',
      '</Item>'
    ].join('\n')
    const gearSublime = createCoreSpellGearXml({
      extraItemsXml: sublimeVisionXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="15"/>'
    })
    const xmlSublime = buildTestXml({
      nodes: CONNECTED_WITCH_TWO_SOCKETS,
      socketsXml: '<Socket nodeId="6230" itemId="15"/>',
      itemsXml: gearSublime.itemsXml,
      slotsXml: gearSublime.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlSublime, mainSocketGroup: 1 })
    const weSublime = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weSublime.targetMode, 'empty_socket', '佩戴崇高愿景（Prismatic Jewel）但未佩戴守望之眼时，绝不可误判为替换守望之眼')
    assert.equal(weSublime.targetSlotName, 'Jewel 7960', '应选用空置普通珠宝孔 7960，保护崇高愿景所在槽位 6230')
    assert.equal(weSublime.currentWatchersEye ?? null, null)

    // --- Case 4 (P1-2): Corrupted implicit {range:1} roll preservation (+12% Cold/Lightning Res, NOT degraded to +11%) + full Chinese tooltip ---
    const rangedCorruptedWeXml = [
      '<Item id="10">Rarity: UNIQUE',
      "Watcher's Eye",
      'Prismatic Jewel',
      'Item Level: 87',
      'Limited to: 1',
      'Implicits: 2',
      '{tags:resource,life}Corrupted Blood cannot be inflicted on you',
      '{tags:elemental,cold,lightning,resistance}{range:1}+(10-12)% to Cold and Lightning Resistances',
      '5% increased maximum Energy Shield',
      '5% increased maximum Life',
      '5% increased maximum Mana',
      '+600 to Armour while affected by Determination',
      'Corrupted',
      '</Item>'
    ].join('\n')
    const gearRangedCorrupted = createCoreSpellGearXml({
      extraItemsXml: rangedCorruptedWeXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="10"/>'
    })
    const xmlRangedCorrupted = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="10"/>',
      itemsXml: gearRangedCorrupted.itemsXml,
      slotsXml: gearRangedCorrupted.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlRangedCorrupted, mainSocketGroup: 1 })
    const weRanged = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.equal(weRanged.targetMode, 'replace_existing_we')
    assert.ok(weRanged.preservedImplicits.some(l => l.includes('{range:1}')), `应保留 {range:1} 精确 Roll，实际: ${JSON.stringify(weRanged.preservedImplicits)}`)
    assert.equal(
      weRanged.doubleMods[0].after.coldResOverCap,
      weRanged.doubleMods[0].before.coldResOverCap,
      '保留 {range:1} 后冰抗溢出值必须完全持平（不得从 +12% 退化为 +11%）'
    )
    assert.equal(
      weRanged.doubleMods[0].after.lightningResOverCap,
      weRanged.doubleMods[0].before.lightningResOverCap,
      '保留 {range:1} 后电抗溢出值必须完全持平'
    )
    const enrichedRanged = await enrichWatchersEyeReport(weRanged, {
      server: { id: 'international', language: 'en', origin: 'https://www.pathofexile.com' },
      league: 'Mirage',
      preferences: { objective: 'balanced' }
    })
    assert.ok(
      enrichedRanged.currentWatchersEye.implicitsZh.every(s => !/[A-Za-z]{4,}/.test(s)),
      `腐化基底 Tooltip 必须全中文不露英文原文，实际: ${JSON.stringify(enrichedRanged.currentWatchersEye.implicitsZh)}`
    )
    assert.ok(
      enrichedRanged.currentWatchersEye.implicitsZh.some(s => s.includes('12%')),
      `应展平并汉化具体 Roll +12%，实际: ${JSON.stringify(enrichedRanged.currentWatchersEye.implicitsZh)}`
    )

    // --- Case 5 (P1-2): {disabled} implicit MUST NOT be re-enabled in virtual candidates ---
    const disabledImpWeXml = [
      '<Item id="10">Rarity: UNIQUE',
      "Watcher's Eye",
      'Prismatic Jewel',
      'Item Level: 87',
      'Limited to: 1',
      'Implicits: 1',
      '{disabled}Corrupted Blood cannot be inflicted on you',
      '5% increased maximum Energy Shield',
      '5% increased maximum Life',
      '5% increased maximum Mana',
      '+600 to Armour while affected by Determination',
      'Corrupted',
      '</Item>'
    ].join('\n')
    const gearDisabledImp = createCoreSpellGearXml({
      extraItemsXml: disabledImpWeXml,
      extraSlotsXml: '<Slot name="Jewel 6230" itemId="10"/>'
    })
    const xmlDisabledImp = buildTestXml({
      nodes: CONNECTED_WITCH_NODES,
      socketsXml: '<Socket nodeId="6230" itemId="10"/>',
      itemsXml: gearDisabledImp.itemsXml,
      slotsXml: gearDisabledImp.slotsXml,
      skillsXml: createSpellSkillsXml()
    })
    await runtime.call('loadBuildXml', { xml: xmlDisabledImp, mainSocketGroup: 1 })
    const weDisabledImp = await runtime.call('optimizeWatchersEye', { objective: 'balanced' })
    assert.deepEqual(weDisabledImp.preservedImplicits, [], '{disabled} 禁用基底不得被继承写入虚拟候选')
    assert.equal(weDisabledImp.doubleMods[0].before.corruptedBloodImmune, false)
    assert.equal(weDisabledImp.doubleMods[0].after.corruptedBloodImmune, false, '{disabled} 基底绝不可在候选试算中被重新启用')

    // --- Case 6 (P1-1): localizer.js root fix (no compatibility.json overwrite) + live Watcher's Eye listing mods translation ---
    assert.equal(pobLocalizer.modLine('5% increased maximum Mana'), '魔力上限提高 5%')
    assert.equal(pobLocalizer.modLine('5% increased maximum Life'), '生命上限提高 5%')
    assert.equal(pobLocalizer.modLine('4% increased maximum Energy Shield'), '能量护盾上限提高 4%')
    assert.equal(pobLocalizer.modLine('10% increased Area of Effect'), '效果区域扩大 10%')
    assert.equal(pobLocalizer.modLine('5% increased maximum Mana').includes('魔像'), false)

    // --- Case 7 (P1-3): evaluateListingBatch propagates annotatedDelta even when online old backend omits ehpAsymptotic ---
    const oldOnlineRuntime = {
      mode: 'online',
      evaluateCandidateItems: async (evalParams) => ({
        results: (evalParams.candidates || []).map(c => ({
          id: c.id,
          ok: true,
          before: {
            life: 4778,
            energyShield: 921,
            ehp: 6842840,
            physMaxHit: 18887,
            fireMaxHit: 54313,
            coldMaxHit: 51952,
            lightningMaxHit: 54313,
            attackBlockChance: 78,
            spellBlockChance: 80,
            spellSuppressionChance: 27
          },
          after: {
            life: 4778,
            energyShield: 926,
            ehp: 5275100,
            physMaxHit: 18692,
            fireMaxHit: 54471,
            coldMaxHit: 52103,
            lightningMaxHit: 54471,
            attackBlockChance: 78,
            spellBlockChance: 80,
            spellSuppressionChance: 27
          },
          // Simulating old online backend: NO ehpAsymptotic / effectiveEhpPct fields
          delta: { dpsPct: 4.5, ehpPct: -22.91, physMaxHitPct: -1.03, eleMaxHitPct: 0.29, suppressionDiff: 0 }
        }))
      })
    }
    const batchAdvisor = new TradeAdvisor({
      tradeClient: { origin: 'https://www.pathofexile.com', getRecommendedDelayMs: () => 0 },
      priceCheckService: { getStatus: () => ({ league: 'Mirage', dcRate: { value: 150 } }) },
      auth: { getStatus: () => ({ league: 'Mirage' }) },
      server: { id: 'international', label: '国际服', language: 'en', origin: 'https://www.pathofexile.com' },
      costEstimator: new CostEstimator({ server: { id: 'international' } })
    })
    const batchRes = await batchAdvisor.evaluateListingBatch({
      runtime: oldOnlineRuntime,
      session: {
        effectiveXml: xmlUserCase,
        league: 'Mirage',
        smartConfig: { configOverrides: {}, activateUtilityFlasks: false },
        snapshot: { summary: { mainSocketGroup: 1 }, slots: [], metrics: {} },
        diagnostics: {},
        preferences: { objective: 'balanced', sortMode: 'max_upgrade', budgetDivine: 20, tradeOnlineStatus: 'instant' }
      },
      slotName: 'Jewel 6230',
      slotInfo: null,
      slotWeightEntry: { slotName: 'Jewel 6230', slotKind: 'jewel', jewelCategory: 'base', nodeId: 6230 },
      listingRecords: [
        {
          sourceKind: 'unique',
          routeKey: 'test',
          queryId: 'q-asym-1',
          entry: {
            id: 'slot-list-asym-1',
            listing: { method: 'psapi', hideout_token: 'tok-1', price: { amount: 2, currency: 'divine' }, account: { name: 'Seller' } },
            item: {
              frameType: 3,
              name: "Watcher's Eye",
              typeLine: 'Prismatic Jewel',
              baseType: 'Prismatic Jewel',
              ilvl: 86,
              explicitMods: [
                '5% increased maximum Energy Shield',
                '5% increased maximum Life',
                '5% increased maximum Mana',
                '7% additional Physical Damage Reduction while affected by Determination',
                '+800 to Armour while affected by Determination'
              ]
            }
          }
        }
      ],
      dcRate: 150
    })
    assert.equal(batchRes.recommended.length, 1, '旧在线后端普通槽位批算奇点轻损应放行且透传 annotatedDelta')
    assert.equal(batchRes.recommended[0].delta.ehpAsymptotic, true, 'evaluateListingBatch 必须将 ehpAsymptotic 透传至卡片 delta')
    assert.ok(batchRes.recommended[0].delta.effectiveEhpPct > -5 && batchRes.recommended[0].delta.effectiveEhpPct < 0)
    assert.ok(
      batchRes.recommended[0].mods.some(m => m.includes('魔力上限提高 5%')) &&
      batchRes.recommended[0].mods.every(m => !m.includes('魔像')),
      `在售三相卡片 5% 魔力词缀必须正确译为「魔力上限提高 5%」，实际: ${JSON.stringify(batchRes.recommended[0].mods)}`
    )
  } finally {
    runtime.dispose()
  }
})
