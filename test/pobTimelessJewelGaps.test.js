import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DISRUPTIVE_ADD_KEYSTONES,
  getActiveDisruptiveAddKeystones
} from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runReferenceDiff } from '../electron/modules/pobAdvisor/referenceDiff.js'
import {
  buildReferenceTradeSearchSpec,
  buildReferenceUniqueTradeQuery,
  loadReferenceTradeCatalogs,
  parseTimelessJewelConquerorSeed
} from '../electron/modules/pobAdvisor/referenceTrade.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { translateOfficialItemToPobText } from '../electron/modules/pobExport/converter.js'

const CONNECTED_WITCH_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63447,63976,64210,64583'
// Socket 41263 is in CONNECTED_WITCH_NODES and covers Keystone 31703 (Pain Attunement) + 8 small passives in Large radius.
// Socket 48768 is in CONNECTED_WITCH_NODES and covers 3 allocated notables + 11 small passives + adjacent Keystone 60247 in Large radius.
// Socket 26196 is in CONNECTED_WITCH_NODES and covers 3 allocated notables + 6 small passives in Large radius.
const WITCH_NODES_WITH_PAIN_ATTUNEMENT = `${CONNECTED_WITCH_NODES},31703`

const GLORIOUS_VANITY_XIBAQUA_RAW = [
  'Rarity: UNIQUE',
  'Glorious Vanity',
  'Timeless Jewel',
  'Limited to: 1 Historic',
  'Radius: Large',
  'Implicits: 0',
  'Bathed in the blood of 4321 sacrificed in the name of Xibaqua',
  'Passives in radius are Conquered by the Vaal',
  'Historic'
].join('\n')

const LETHAL_PRIDE_RAKIATA_RAW = [
  'Rarity: UNIQUE',
  'Lethal Pride',
  'Timeless Jewel',
  'Limited to: 1 Historic',
  'Radius: Large',
  'Implicits: 0',
  'Commanded leadership over 14521 warriors under Rakiata',
  'Passives in radius are Conquered by the Karui',
  'Historic'
].join('\n')

const BRUTAL_RESTRAINT_ASENATH_RAW = [
  'Rarity: UNIQUE',
  'Brutal Restraint',
  'Timeless Jewel',
  'Limited to: 1 Historic',
  'Radius: Large',
  'Implicits: 0',
  'Denoted service of 3456 dekhara in the akhara of Asenath',
  'Passives in radius are Conquered by the Maraketh',
  'Historic'
].join('\n')

const MILITANT_FAITH_DOMINUS_RAW = [
  'Rarity: UNIQUE',
  'Militant Faith',
  'Timeless Jewel',
  'Limited to: 1 Historic',
  'Radius: Large',
  'Implicits: 0',
  'Carved to glorify 5123 new faithful converted by High Templar Dominus',
  '4% increased Area Damage per 10 Devotion',
  '+2% to all Elemental Resistances per 10 Devotion',
  'Passives in radius are Conquered by the Templars',
  'Historic'
].join('\n')

const PLAIN_RARE_JEWEL_RAW = [
  'Rarity: RARE',
  'Plain Test Jewel',
  'Crimson Jewel',
  'Item Level: 84',
  'Implicits: 0',
  '+10 to maximum Life'
].join('\n')

const UNIQUE_NON_TIMELESS_JEWEL_RAW = [
  'Rarity: UNIQUE',
  'Fluid Motion',
  'Viridian Jewel',
  'Radius: Large',
  'Implicits: 0',
  '+20 to Dexterity'
].join('\n')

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
  nodes = CONNECTED_WITCH_NODES,
  socketsXml = '<Sockets/>',
  itemsXml = '',
  slotsXml = '',
  skillsXml = '',
  configXml = ''
} = {}) {
  const defaultItems = itemsXml || [
    '<Item id="1">Rarity: RARE\nTest Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n65% increased Spell Damage\nAdds 22 to 45 Cold Damage to Spells\n25% increased Critical Strike Chance for Spells\n</Item>',
    '<Item id="2">Rarity: RARE\nTest Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+90 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
    '<Item id="3">Rarity: RARE\nTest Chest\nVaal Regalia\nQuality: 20\nItem Level: 84\nImplicits: 0\n+110 to maximum Life\n+180 to maximum Energy Shield\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>',
    '<Item id="4">Rarity: RARE\nTest Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+25 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>'
  ].join('')
  const defaultSlots = slotsXml || [
    '<Slot name="Weapon 1" itemId="1"/>',
    '<Slot name="Helmet" itemId="2"/>',
    '<Slot name="Body Armour" itemId="3"/>',
    '<Slot name="Ring 1" itemId="4"/>'
  ].join('')
  const defaultSkills = skillsXml || [
    '<Skill mainActiveSkill="1" enabled="true" slot="Body Armour" label="">',
    '<Gem nameSpec="Ice Nova" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Spell Echo" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Cold Penetration" level="20" quality="20" enabled="true"/>',
    '<Gem nameSpec="Increased Critical Strikes" level="20" quality="20" enabled="true"/>',
    '</Skill>'
  ].join('')

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    '\t<Build level="94" targetVersion="3_0" className="Witch" ascendClassName="Occultist" mainSocketGroup="1"/>',
    `\t<Tree activeSpec="1"><Spec classId="3" ascendClassId="2" nodes="${nodes}" treeVersion="3_30">${socketsXml}</Spec></Tree>`,
    `\t<Items activeItemSet="1">${defaultItems}<ItemSet id="1">${defaultSlots}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${defaultSkills}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

function snapshotDirState(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  return entries
    .map(ent => {
      const full = path.join(dirPath, ent.name)
      const st = fs.lstatSync(full)
      return {
        name: ent.name,
        isDir: ent.isDirectory(),
        size: st.size,
        mtimeMs: Math.trunc(st.mtimeMs)
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

/**
 * Create a lightweight mirror of PoB install dir using junctions/symlinks,
 * omitting Data/TimelessJewelData/*.bin so we can safely test cold LUT inflation
 * and POB_LUT_CACHE_DIR without touching a single byte in the user's PoB directory.
 */
function linkOrCopyFile(src, dst) {
  try {
    fs.linkSync(src, dst)
  } catch (err) {
    if (err?.code === 'EXDEV' || err?.code === 'EPERM') {
      fs.copyFileSync(src, dst)
      const st = fs.statSync(src)
      fs.utimesSync(dst, st.atime, st.mtime)
    } else {
      throw err
    }
  }
}

function createNoBinPobMirror(realPobDir) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-nobin-mirror-'))
  const mirrorDir = path.join(tmpRoot, 'pob')
  fs.mkdirSync(mirrorDir, { recursive: true })

  for (const ent of fs.readdirSync(realPobDir, { withFileTypes: true })) {
    const src = path.join(realPobDir, ent.name)
    const dst = path.join(mirrorDir, ent.name)
    if (ent.name === 'Data') {
      fs.mkdirSync(dst, { recursive: true })
      for (const dEnt of fs.readdirSync(src, { withFileTypes: true })) {
        const dSrc = path.join(src, dEnt.name)
        const dDst = path.join(dst, dEnt.name)
        if (dEnt.name === 'TimelessJewelData') {
          fs.mkdirSync(dDst, { recursive: true })
          for (const tEnt of fs.readdirSync(dSrc, { withFileTypes: true })) {
            if (tEnt.name.toLowerCase().endsWith('.bin')) continue
            if (tEnt.name.startsWith('Abyss') && tEnt.name.includes('.zip.part')) continue
            const tSrc = path.join(dSrc, tEnt.name)
            const tDst = path.join(dDst, tEnt.name)
            if (tEnt.isDirectory()) {
              fs.symlinkSync(tSrc, tDst, 'junction')
            } else {
              linkOrCopyFile(tSrc, tDst)
            }
          }
        } else if (dEnt.isDirectory()) {
          fs.symlinkSync(dSrc, dDst, 'junction')
        } else {
          linkOrCopyFile(dSrc, dDst)
        }
      }
    } else if (ent.isDirectory()) {
      fs.symlinkSync(src, dst, 'junction')
    } else {
      linkOrCopyFile(src, dst)
    }
  }
  return { tmpRoot, mirrorDir }
}

// ===========================================================================
// 1. Unit Tests: Timeless Trade Queries (CN + INTL, all 6 types + Mazcotl alias + Militant Faith Devotion + fallback)
// ===========================================================================
test('Timeless trade query: all 6 classic/kalguur jewels + Mazcotl->ahuana + Militant Faith Devotion on CN & INTL', async () => {
  const { intlCatalog, cnCatalog } = await loadReferenceTradeCatalogs()

  const cases = [
    {
      nameEn: 'Glorious Vanity',
      cnName: '光彩夺目',
      mod: 'Bathed in the blood of 4321 sacrificed in the name of Xibaqua',
      expectedStatId: 'explicit.pseudo_timeless_jewel_xibaqua',
      seed: 4321
    },
    {
      nameEn: 'Glorious Vanity',
      cnName: '光彩夺目',
      mod: 'Bathed in the blood of 2024 sacrificed in the name of Mazcotl',
      expectedStatId: 'explicit.pseudo_timeless_jewel_ahuana',
      seed: 2024
    },
    {
      nameEn: 'Lethal Pride',
      cnName: '致命的骄傲',
      mod: 'Commanded leadership over 14521 warriors under Rakiata',
      expectedStatId: 'explicit.pseudo_timeless_jewel_rakiata',
      seed: 14521
    },
    {
      nameEn: 'Brutal Restraint',
      cnName: '残酷的约束',
      mod: 'Denoted service of 3456 dekhara in the akhara of Asenath',
      expectedStatId: 'explicit.pseudo_timeless_jewel_asenath',
      seed: 3456
    },
    {
      nameEn: 'Militant Faith',
      cnName: '好战的信仰',
      mod: 'Carved to glorify 5123 new faithful converted by High Templar Dominus',
      extraMods: ['4% increased Area Damage per 10 Devotion', '+2% to all Elemental Resistances per 10 Devotion'],
      expectedStatId: 'explicit.pseudo_timeless_jewel_dominus',
      seed: 5123,
      expectDevotionCount: 2
    },
    {
      nameEn: 'Elegant Hubris',
      cnName: '优雅的狂妄',
      mod: 'Commissioned 123620 coins to commemorate Caspiro',
      expectedStatId: 'explicit.pseudo_timeless_jewel_caspiro',
      seed: 123620
    },
    {
      nameEn: 'Heroic Tragedy',
      cnName: '英勇悲剧',
      mod: 'Remembrancing 4888 songworthy deeds by the line of Vorana',
      expectedStatId: 'explicit.pseudo_timeless_jewel_vorana',
      seed: 4888
    }
  ]

  for (const c of cases) {
    const modsEn = [c.mod, ...(c.extraMods || []), 'Passives in radius are Conquered by the Legion', 'Historic']
    for (const serverId of ['cn', 'international']) {
      const payload = buildReferenceUniqueTradeQuery({
        nameEn: c.nameEn,
        baseNameEn: 'Timeless Jewel',
        subType: 'jewel',
        slotName: 'Jewel 41263',
        modsEn,
        serverId,
        intlCatalog,
        cnCatalog
      })
      assert.ok(payload, `${c.nameEn} (${serverId}) should build payload`)
      assert.equal(payload.query.name, serverId === 'cn' ? c.cnName : c.nameEn)
      assert.equal(payload.query.type, serverId === 'cn' ? '永恒珠宝' : 'Timeless Jewel')
      const filters = payload.query.stats?.[0]?.filters || []
      const conquerorFilter = filters.find(f => f.id === c.expectedStatId)
      assert.ok(conquerorFilter, `${c.nameEn} (${serverId}) must contain ${c.expectedStatId}`)
      assert.deepEqual(conquerorFilter.value, { min: c.seed, max: c.seed })
      if (c.expectDevotionCount) {
        assert.equal(filters.length, 1 + c.expectDevotionCount, `Militant Faith (${serverId}) should include conqueror + devotion filters`)
      }

      const spec = buildReferenceTradeSearchSpec({
        isUnique: true,
        subType: 'jewel',
        slotName: 'Jewel 41263',
        nameEn: c.nameEn,
        baseNameEn: 'Timeless Jewel',
        modsEn,
        server: { id: serverId },
        league: 'Standard',
        intlCatalog,
        cnCatalog
      })
      assert.ok(spec?.queryable)
      assert.ok(spec.directUrl.includes(encodeURIComponent(c.expectedStatId)))
      assert.match(spec.summaryZh, new RegExp(`#${c.seed}`))
    }
  }

  // Graceful degradation: unknown conqueror should still return valid unique search without invalid stat filter
  const unknownPayload = buildReferenceUniqueTradeQuery({
    nameEn: 'Glorious Vanity',
    baseNameEn: 'Timeless Jewel',
    subType: 'jewel',
    modsEn: ['Bathed in the blood of 777 sacrificed in the name of UnknownFutureConqueror'],
    serverId: 'international',
    intlCatalog,
    cnCatalog
  })
  assert.ok(unknownPayload)
  assert.deepEqual(unknownPayload.query.stats[0].filters, [])
  assert.equal(parseTimelessJewelConquerorSeed(['Bathed in the blood of 777 sacrificed in the name of Mazcotl']).statId, 'explicit.pseudo_timeless_jewel_ahuana')
})

// ===========================================================================
// 2. Unit Tests: converter.js single-item PoB export includes Radius & Limited to
// ===========================================================================
test('translateOfficialItemToPobText outputs Radius: Large and Limited to: 1 Historic for CN and EN Timeless Jewels', () => {
  const cnItem = {
    frameType: 3,
    name: '光彩夺目',
    typeLine: '永恒珠宝',
    baseType: '永恒珠宝',
    ilvl: 84,
    properties: [
      { name: '仅限', values: [['1 史实', 0]] },
      { name: '范围', values: [['大', 0]] }
    ],
    explicitMods: [
      '以 夏巴夸亚 的名义用 1234 名祭品之血浸染 范围内的天赋被 瓦尔 抑制',
      '史实'
    ]
  }
  const enItem = {
    frameType: 3,
    name: 'Glorious Vanity',
    typeLine: 'Timeless Jewel',
    baseType: 'Timeless Jewel',
    ilvl: 84,
    properties: [
      { name: 'Limited to', values: [['1 Historic', 0]] },
      { name: 'Radius', values: [['Large', 0]] }
    ],
    explicitMods: [
      'Bathed in the blood of 1234 sacrificed in the name of Xibaqua\nPassives in radius are Conquered by the Vaal',
      'Historic'
    ]
  }

  const cnRes = translateOfficialItemToPobText(cnItem, { language: 'zh-CN' })
  assert.equal(cnRes.ok, true, `CN convert failed: ${cnRes.warnings.join('; ')}`)
  assert.match(cnRes.text, /^Radius: Large$/m)
  assert.match(cnRes.text, /^Limited to: 1 Historic$/m)
  assert.match(cnRes.text, /Bathed in the blood of 1234 sacrificed in the name of Xibaqua/)

  const enRes = translateOfficialItemToPobText(enItem, { language: 'en' })
  assert.equal(enRes.ok, true)
  assert.match(enRes.text, /^Radius: Large$/m)
  assert.match(enRes.text, /^Limited to: 1 Historic$/m)
})

// ===========================================================================
// 3. Unit Tests: Disruptive Add Keystones cover ALL Timeless Jewel converted keystones (JS + Lua synced)
// ===========================================================================
test('Disruptive Add Keystones blacklist covers all 27 Timeless Jewel keystones in both constraintGuard.js and advisor_bridge.lua', () => {
  const ALL_TIMELESS_KEYSTONES = [
    // Glorious Vanity (Vaal)
    'Divine Flesh', 'Eternal Youth', 'Immortal Ambition', 'Corrupted Soul',
    // Lethal Pride (Karui)
    'Strength of Blood', 'Tempered by War', 'Glancing Blows', 'Chainbreaker',
    // Brutal Restraint (Maraketh)
    'Wind Dancer', 'The Traitor', 'Dance with Death', 'Second Sight',
    // Militant Faith (Templar)
    'The Agnostic', 'Transcendence', 'Inner Conviction', 'Power of Purpose',
    // Elegant Hubris (Eternal Empire)
    'Supreme Decadence', 'Supreme Grandstanding', 'Supreme Ego', 'Supreme Ostentation',
    // Heroic Tragedy (Kalguur)
    'Black Scythe Training', 'Celestial Mathematics', 'The Unbreaking Circle',
    // Abyss Timeless Jewels
    'Overwhelming Hate', 'Weighted Exchange', 'Reconstructed Essence', 'The Loyal Few'
  ]

  const jsMap = getActiveDisruptiveAddKeystones()
  const bridgeLuaPath = fileURLToPath(new URL('../electron/modules/pobAdvisor/lua/advisor_bridge.lua', import.meta.url))
  const luaSrc = fs.readFileSync(bridgeLuaPath, 'utf8')
  const baseBlockMatch = luaSrc.match(/local BASE_DISRUPTIVE_ADD_KEYSTONES = \{([\s\S]*?)\n\}/)
  assert.ok(baseBlockMatch, 'BASE_DISRUPTIVE_ADD_KEYSTONES block must exist in advisor_bridge.lua')
  const baseBlock = baseBlockMatch[1]

  for (const ks of ALL_TIMELESS_KEYSTONES) {
    const lower = ks.toLowerCase()
    assert.ok(jsMap.has(lower) && DISRUPTIVE_ADD_KEYSTONES[ks], `Missing ${ks} in constraintGuard.js DISRUPTIVE_ADD_KEYSTONES`)
    assert.ok(baseBlock.includes(`["${lower}"] = true`), `Missing ["${lower}"] = true in advisor_bridge.lua BASE_DISRUPTIVE_ADD_KEYSTONES`)
  }
})

// ===========================================================================
// 4. Unit Tests: referenceDiff.js Timeless Jewel exact socket matching & unallocated socket separation
// ===========================================================================
test('referenceDiff: Timeless Jewel matches allocated socket (empty or occupied) and isolates unallocated socket with trade link', async () => {
  const { intlCatalog, cnCatalog } = await loadReferenceTradeCatalogs()
  const batchCalls = []

  const makeSnap = ({ jewels = [], emptySockets = [] }) => ({
    summary: { className: 'Witch', ascendClassName: 'Occultist', level: 94 },
    metrics: { primaryDps: 1000000, ehp: 50000, life: 4000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 75, fireResMax: 75, coldResMax: 75, lightningResMax: 75, chaosResMax: 75 },
    slots: [],
    flasks: [],
    jewels,
    jewelAudit: { emptySockets, redundantClusters: [] },
    skills: [],
    allocatedPassives: []
  })

  const refSnap = makeSnap({
    jewels: [
      // Socket 41263: player HAS allocated (empty socket) -> must pass exact slotName + requireExactSocket: true
      {
        slotName: 'Jewel 41263',
        nodeId: 41263,
        name: 'Glorious Vanity',
        baseName: 'Timeless Jewel',
        rarity: 'UNIQUE',
        isUnique: true,
        isCluster: false,
        isTimeless: true,
        mods: ['Bathed in the blood of 4321 sacrificed in the name of Xibaqua', 'Passives in radius are Conquered by the Vaal', 'Historic'],
        raw: GLORIOUS_VANITY_XIBAQUA_RAW
      },
      // Socket 99999: player has NOT allocated -> must NOT enter jewelDiffs, must produce unallocated guidance card with precise trade link
      {
        slotName: 'Jewel 99999',
        nodeId: 99999,
        name: 'Lethal Pride',
        baseName: 'Timeless Jewel',
        rarity: 'UNIQUE',
        isUnique: true,
        isCluster: false,
        isTimeless: true,
        mods: ['Commanded leadership over 14521 warriors under Rakiata', 'Passives in radius are Conquered by the Karui', 'Historic'],
        raw: LETHAL_PRIDE_RAKIATA_RAW
      }
    ]
  })

  const curSnap = makeSnap({
    jewels: [
      {
        slotName: 'Jewel 48768',
        nodeId: 48768,
        name: 'Plain Test Jewel',
        baseName: 'Crimson Jewel',
        rarity: 'RARE',
        isUnique: false,
        isCluster: false,
        mods: ['+10 to maximum Life'],
        raw: PLAIN_RARE_JEWEL_RAW
      }
    ],
    emptySockets: [
      { kind: 'tree', slotName: 'Jewel 41263', nodeId: 41263, name: 'Jewel Socket' }
    ]
  })

  const mockRuntime = {
    async call(method, params) {
      if (method === 'loadBuildXml') return refSnap
      if (method === 'evaluateReferenceDiffBatch') {
        batchCalls.push(params)
        return {
          before: curSnap.metrics,
          slotResults: [],
          jewelResults: params.jewelDiffs.map(j => ({
            id: j.id,
            slotName: j.slotName,
            ok: true,
            before: curSnap.metrics,
            after: { ...curSnap.metrics, primaryDps: 1120000, ehp: 58000, chaosResMax: 80 },
            delta: { dpsPct: 12, ehpPct: 16 }
          })),
          mainSupportSwapResult: null,
          anointResult: null,
          gemUpgradeResults: []
        }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    }
  }

  const diff = await runReferenceDiff(mockRuntime, {
    currentXml: '<PathOfBuilding/>',
    currentSnapshot: curSnap,
    referenceXml: '<PathOfBuilding/>',
    server: { id: 'cn' },
    league: 'Standard',
    intlCatalog,
    cnCatalog,
    enableCraftRescue: false,
    enableBundleProbe: false
  })

  assert.equal(batchCalls.length, 1)
  assert.equal(batchCalls[0].jewelDiffs.length, 1, 'Unallocated timeless jewel socket 99999 must NEVER be sent to batch simulation')
  assert.equal(batchCalls[0].jewelDiffs[0].slotName, 'Jewel 41263')
  assert.equal(batchCalls[0].jewelDiffs[0].socketNodeId, 41263)
  assert.equal(batchCalls[0].jewelDiffs[0].requireExactSocket, true)

  const simulatedCard = diff.items.find(c => c.slotName === 'Jewel 41263' && c.isTimeless)
  assert.ok(simulatedCard, 'Allocated socket 41263 timeless jewel should produce simulated upgrade card')
  assert.equal(simulatedCard.delta.dpsPct, 12)
  assert.ok(simulatedCard.tradeSearch?.directUrl?.includes('explicit.pseudo_timeless_jewel_xibaqua'))

  const unallocCard = diff.items.find(c => c.requiresSocketAllocation && c.socketNodeId === 99999)
  assert.ok(unallocCard, 'Unallocated socket 99999 timeless jewel should produce guidance card')
  assert.equal(unallocCard.patch, null)
  assert.equal(unallocCard.isTimeless, true)
  assert.equal(unallocCard.roadmapStep, 'bundle_and_system')
  assert.match(unallocCard.subtitle, /#99999/)
  assert.ok(unallocCard.tradeSearch?.queryable)
  assert.ok(unallocCard.tradeSearch.directUrl.includes('explicit.pseudo_timeless_jewel_rakiata'))
})

// ===========================================================================
// 5. LIVE Real PoB End-to-End Test:
//    (A) Timeless Jewel swap IN / OUT / OVERWRITE across evaluateReferenceDiffBatch, evaluateCandidateItems, evaluateMultiPatchBundles
//    (B) b.spec non-pollution proof + unique socket protection in findDefaultJewelSlotName + exact socket enforcement
//    (C) 1-step passive recommendation filters Timeless-converted disruptive keystones (Dance with Death / Inner Conviction)
//    (D) Tempered by War hitShift fallback detection & single-item converted Timeless Jewel text works in PoB
// ===========================================================================
test('Live Headless PoB 3.30 E2E: Timeless Jewel tree rebuild (all 3 eval entries), non-pollution, socket guard & keystone blacklist', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真值 PoB 端到端测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } })
  })

  try {
    // --- 5A. Swap IN Glorious Vanity (Xibaqua) & Lethal Pride (Rakiata) into allocated socket 41263 (covers Pain Attunement 31703 + 8 small passives) ---
    const baseXmlNoTimeless = buildTestXml({
      nodes: WITCH_NODES_WITH_PAIN_ATTUNEMENT,
      socketsXml: '<Sockets><Socket nodeId="41263" itemId="5"/></Sockets>',
      itemsXml: [
        '<Item id="1">Rarity: RARE\nTest Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n65% increased Spell Damage\nAdds 22 to 45 Cold Damage to Spells\n25% increased Critical Strike Chance for Spells\n</Item>',
        '<Item id="2">Rarity: RARE\nTest Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+90 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
        '<Item id="3">Rarity: RARE\nTest Chest\nVaal Regalia\nQuality: 20\nItem Level: 84\nImplicits: 0\n+110 to maximum Life\n+180 to maximum Energy Shield\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>',
        '<Item id="4">Rarity: RARE\nTest Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+25 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>',
        `<Item id="5">${PLAIN_RARE_JEWEL_RAW}</Item>`
      ].join(''),
      slotsXml: [
        '<Slot name="Weapon 1" itemId="1"/>',
        '<Slot name="Helmet" itemId="2"/>',
        '<Slot name="Body Armour" itemId="3"/>',
        '<Slot name="Ring 1" itemId="4"/>',
        '<Slot name="Jewel 41263" itemId="5"/>'
      ].join('')
    })

    const baseSnap = await runtime.call('loadBuildXml', { xml: baseXmlNoTimeless })
    assert.equal(baseSnap.metrics.chaosResMax, 75, 'Baseline max chaos res should be 75%')
    assert.ok(baseSnap.metrics.allocatedKeystones.includes('Pain Attunement'))
    assert.equal(baseSnap.metrics.defenseMechanics.divineFlesh, false)
    assert.equal(baseSnap.metrics.defenseMechanics.temperedByWar, false)

    // Use converter.js single-item translated Glorious Vanity text to also prove Radius: Large works end-to-end in PoB!
    const convertedGv = translateOfficialItemToPobText({
      frameType: 3,
      name: 'Glorious Vanity',
      typeLine: 'Timeless Jewel',
      baseType: 'Timeless Jewel',
      ilvl: 84,
      properties: [
        { name: 'Limited to', values: [['1 Historic', 0]] },
        { name: 'Radius', values: [['Large', 0]] }
      ],
      explicitMods: [
        'Bathed in the blood of 4321 sacrificed in the name of Xibaqua\nPassives in radius are Conquered by the Vaal',
        'Historic'
      ]
    }, { language: 'en' })
    assert.equal(convertedGv.ok, true)

    // (1) evaluateReferenceDiffBatch: swap IN Glorious Vanity (Xibaqua) & Lethal Pride (Rakiata), plus reject unallocated socket 26725
    const batchSwapIn = await runtime.call('evaluateReferenceDiffBatch', {
      xml: baseXmlNoTimeless,
      jewelDiffs: [
        { id: 'gv-in', slotName: 'Jewel 41263', socketNodeId: 41263, requireExactSocket: true, rawText: convertedGv.text },
        { id: 'lp-in', slotName: 'Jewel 41263', socketNodeId: 41263, requireExactSocket: true, rawText: LETHAL_PRIDE_RAKIATA_RAW },
        { id: 'gv-unalloc', slotName: 'Jewel 26725', socketNodeId: 26725, rawText: GLORIOUS_VANITY_XIBAQUA_RAW }
      ]
    })

    const gvInRes = batchSwapIn.jewelResults.find(r => r.id === 'gv-in')
    assert.equal(gvInRes?.ok, true, `gv-in failed: ${gvInRes?.error}`)
    assert.equal(gvInRes.after.chaosResMax, 80, 'Swapping IN Glorious Vanity (Xibaqua) must convert Pain Attunement -> Divine Flesh (+5% max Chaos Res = 80%)')
    assert.ok(gvInRes.after.allocatedKeystones.includes('Divine Flesh'), 'after.allocatedKeystones must include Divine Flesh')
    assert.ok(!gvInRes.after.allocatedKeystones.includes('Pain Attunement'), 'Pain Attunement should be replaced by Divine Flesh')
    assert.equal(gvInRes.after.defenseMechanics?.divineFlesh, true, 'after.defenseMechanics.divineFlesh must be true')
    assert.notEqual(gvInRes.after.primaryDps, gvInRes.before.primaryDps, 'Conquered passives in radius must change real DPS')

    const lpInRes = batchSwapIn.jewelResults.find(r => r.id === 'lp-in')
    assert.equal(lpInRes?.ok, true, `lp-in failed: ${lpInRes?.error}`)
    assert.ok(lpInRes.after.str > lpInRes.before.str + 10, `Lethal Pride must add Strength to conquered passives in radius (before=${lpInRes.before.str}, after=${lpInRes.after.str})`)
    assert.ok(lpInRes.after.allocatedKeystones.includes('Tempered by War'), 'Lethal Pride (Rakiata) must convert Pain Attunement -> Tempered by War')
    assert.ok(lpInRes.after.coldRes < lpInRes.before.coldRes, 'Tempered by War must halve Cold Resistance')

    const unallocRes = batchSwapIn.jewelResults.find(r => r.id === 'gv-unalloc')
    assert.equal(unallocRes?.ok, false, 'Timeless Jewel targeting unallocated socket MUST be rejected')
    assert.equal(unallocRes?.unallocatedSocket, true)

    // (2) evaluateCandidateItems: swap IN Lethal Pride & verify non-pollution of b.spec
    const candSwapIn = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Jewel 41263',
      candidates: [
        { id: 'cand-lp', rawText: LETHAL_PRIDE_RAKIATA_RAW },
        { id: 'cand-plain', rawText: PLAIN_RARE_JEWEL_RAW }
      ]
    })
    const candLp = candSwapIn.results.find(r => r.id === 'cand-lp')
    const candPlain = candSwapIn.results.find(r => r.id === 'cand-plain')
    assert.equal(candLp?.ok, true)
    assert.ok(candLp.after.str > candLp.before.str + 10, 'evaluateCandidateItems must rebuild passive spec for Timeless Jewel')
    assert.ok(candLp.after.allocatedKeystones.includes('Tempered by War'))
    // Non-pollution check: immediately evaluating plain jewel afterwards must match original baseline
    assert.equal(candPlain?.ok, true)
    assert.equal(candPlain.after.str, baseSnap.metrics.str, 'b.spec MUST NOT be polluted after Timeless Jewel evaluation')
    assert.equal(candPlain.after.chaosResMax, 75)
    assert.ok(candPlain.after.allocatedKeystones.includes('Pain Attunement'))

    // (3) evaluateMultiPatchBundles: combine Timeless Jewel + Ring upgrade in one bundle
    const upgradedRingRaw = 'Rarity: RARE\nTest Chaos Ring\nAmethyst Ring\nItem Level: 84\nImplicits: 1\n+23% to Chaos Resistance\n+60 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+35% to Chaos Resistance'
    const bundleRes = await runtime.call('evaluateMultiPatchBundles', {
      useCurrentBuild: true,
      bundles: [
        {
          id: 'bundle-gv-plus-ring',
          patches: [
            { type: 'equipJewel', slotName: 'Jewel 41263', nodeId: 41263, rawText: GLORIOUS_VANITY_XIBAQUA_RAW },
            { type: 'equipItem', slotName: 'Ring 1', rawText: upgradedRingRaw }
          ]
        }
      ]
    })
    const bOutcome = bundleRes.results[0]
    assert.equal(bOutcome?.ok, true, `bundle failed: ${bOutcome?.error}`)
    assert.equal(bOutcome.after.chaosResMax, 80, 'Multi-patch bundle with Glorious Vanity must trigger spec:BuildAllDependsAndPaths()')
    assert.ok(bOutcome.after.allocatedKeystones.includes('Divine Flesh'))
    assert.equal(bOutcome.after.defenseMechanics?.divineFlesh, true)
    // Verify b.spec still completely clean after bundle evaluation
    const afterBundleCheck = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Jewel 41263',
      candidates: [{ id: 'check-clean', rawText: PLAIN_RARE_JEWEL_RAW }]
    })
    assert.equal(afterBundleCheck.results[0].after.chaosResMax, 75, 'b.spec must remain unpolluted after multi-patch bundle')
    assert.equal(afterBundleCheck.results[0].after.str, baseSnap.metrics.str)

    // --- 5B. Swap OUT / OVERWRITE existing Timeless Jewel ---
    const xmlWithGvEquipped = buildTestXml({
      nodes: WITCH_NODES_WITH_PAIN_ATTUNEMENT,
      socketsXml: '<Sockets><Socket nodeId="41263" itemId="5"/><Socket nodeId="48768" itemId="6"/></Sockets>',
      itemsXml: [
        '<Item id="1">Rarity: RARE\nTest Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n65% increased Spell Damage\nAdds 22 to 45 Cold Damage to Spells\n</Item>',
        '<Item id="2">Rarity: RARE\nTest Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+90 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
        '<Item id="3">Rarity: RARE\nTest Chest\nVaal Regalia\nQuality: 20\nItem Level: 84\nImplicits: 0\n+110 to maximum Life\n+180 to maximum Energy Shield\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>',
        '<Item id="4">Rarity: RARE\nTest Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+25 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n+30% to Chaos Resistance\n</Item>',
        `<Item id="5">${GLORIOUS_VANITY_XIBAQUA_RAW}</Item>`,
        `<Item id="6">${UNIQUE_NON_TIMELESS_JEWEL_RAW}</Item>`
      ].join(''),
      slotsXml: [
        '<Slot name="Weapon 1" itemId="1"/>',
        '<Slot name="Helmet" itemId="2"/>',
        '<Slot name="Body Armour" itemId="3"/>',
        '<Slot name="Ring 1" itemId="4"/>',
        '<Slot name="Jewel 41263" itemId="5"/>',
        '<Slot name="Jewel 48768" itemId="6"/>'
      ].join('')
    })

    const gvBaseSnap = await runtime.call('loadBuildXml', { xml: xmlWithGvEquipped })
    assert.equal(gvBaseSnap.metrics.chaosResMax, 80, 'Loaded build with Glorious Vanity (Xibaqua) must have 80% max Chaos Res')
    assert.ok(gvBaseSnap.metrics.allocatedKeystones.includes('Divine Flesh'))
    const gvJewelEntry = gvBaseSnap.jewels.find(j => j.slotName === 'Jewel 41263')
    assert.equal(gvJewelEntry?.isTimeless, true, 'serializeJewels must flag isTimeless = true')

    // Swap OUT Glorious Vanity -> Plain Rare Jewel, AND test default fallback skips unique jewel sockets!
    const swapOutBatch = await runtime.call('evaluateReferenceDiffBatch', {
      xml: xmlWithGvEquipped,
      jewelDiffs: [
        { id: 'gv-out', slotName: 'Jewel 41263', socketNodeId: 41263, rawText: PLAIN_RARE_JEWEL_RAW },
        { id: 'gv-to-lp', slotName: 'Jewel 41263', socketNodeId: 41263, requireExactSocket: true, rawText: LETHAL_PRIDE_RAKIATA_RAW },
        // Empty slotName for a normal rare jewel: sockets 41263 (Timeless) & 48768 (Unique) must be skipped, picking an empty allocated socket (6230/26196/61419)
        { id: 'fallback-rare', slotName: '', rawText: PLAIN_RARE_JEWEL_RAW }
      ]
    })

    const gvOut = swapOutBatch.jewelResults.find(r => r.id === 'gv-out')
    assert.equal(gvOut?.ok, true)
    assert.equal(gvOut.after.chaosResMax, 75, 'Swapping OUT Glorious Vanity must cleanly remove Divine Flesh (+5% max Chaos Res cleared)')
    assert.ok(!gvOut.after.allocatedKeystones.includes('Divine Flesh'))
    assert.ok(gvOut.after.allocatedKeystones.includes('Pain Attunement'))
    assert.ok(!gvOut.after.defenseMechanics?.divineFlesh, 'Divine Flesh defense flag must be cleared on swap out')

    const gvToLp = swapOutBatch.jewelResults.find(r => r.id === 'gv-to-lp')
    assert.equal(gvToLp?.ok, true)
    assert.equal(gvToLp.after.chaosResMax, 75, 'Overwriting Glorious Vanity with Lethal Pride must clear Divine Flesh')
    assert.ok(gvToLp.after.allocatedKeystones.includes('Tempered by War'), 'Overwriting with Lethal Pride (Rakiata) must apply Tempered by War')

    const fbRare = swapOutBatch.jewelResults.find(r => r.id === 'fallback-rare')
    assert.equal(fbRare?.ok, true)
    assert.notEqual(fbRare.slotName, 'Jewel 41263', 'findDefaultJewelSlotName must never pick Timeless/Unique socket')
    assert.notEqual(fbRare.slotName, 'Jewel 48768', 'findDefaultJewelSlotName must never pick Unique jewel socket')

    // --- 5C. 1-step passive recommendation: Timeless-converted disruptive keystones are strictly filtered ---
    // Socket 41263 has Brutal Restraint (Asenath -> Dance with Death) and Militant Faith (Dominus -> Inner Conviction).
    // Node 31703 (originally Pain Attunement, 1 step from allocated node 37671) is UNALLOCATED and inside Socket 41263 Large radius!
    for (const [label, jewelRaw, expectedConvertedKs] of [
      ['Brutal Restraint (Dance with Death)', BRUTAL_RESTRAINT_ASENATH_RAW, 'Dance with Death'],
      ['Militant Faith (Inner Conviction)', MILITANT_FAITH_DOMINUS_RAW, 'Inner Conviction']
    ]) {
      const xmlAdjKs = buildTestXml({
        nodes: CONNECTED_WITCH_NODES, // 31703 is unallocated, 1 step adjacent to 37671!
        socketsXml: '<Sockets><Socket nodeId="41263" itemId="5"/></Sockets>',
        itemsXml: [
          '<Item id="1">Rarity: RARE\nTest Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n65% increased Spell Damage\nAdds 22 to 45 Cold Damage to Spells\n30% increased Critical Strike Chance for Spells\n</Item>',
          '<Item id="2">Rarity: RARE\nTest Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+90 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
          '<Item id="3">Rarity: RARE\nTest Chest\nVaal Regalia\nQuality: 20\nItem Level: 84\nImplicits: 0\n+110 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
          '<Item id="4">Rarity: RARE\nTest Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+25 to maximum Life\n+40% to Fire Resistance\n+40% to Cold Resistance\n+40% to Lightning Resistance\n</Item>',
          `<Item id="5">${jewelRaw}</Item>`
        ].join(''),
        slotsXml: [
          '<Slot name="Weapon 1" itemId="1"/>',
          '<Slot name="Helmet" itemId="2"/>',
          '<Slot name="Body Armour" itemId="3"/>',
          '<Slot name="Ring 1" itemId="4"/>',
          '<Slot name="Jewel 41263" itemId="5"/>'
        ].join(''),
        configXml: '<Input name="usePowerCharges" boolean="true"/>'
      })
      await runtime.call('loadBuildXml', { xml: xmlAdjKs })
      const passiveRes = await runtime.call('analyzePassiveNodes', { objective: 'dps', topN: 15 })
      const allRecommended = [
        ...(passiveRes.addCandidates || []),
        ...(passiveRes.pathCandidates || []),
        ...(passiveRes.swapCandidates || [])
      ]
      const leaked = allRecommended.find(c =>
        Number(c.nodeId) === 31703 ||
        String(c.nodeName || '').toLowerCase() === expectedConvertedKs.toLowerCase()
      )
      assert.equal(leaked, undefined, `${label}: 1-step passive advisor MUST NOT recommend Timeless-converted disruptive keystone ${expectedConvertedKs}`)
    }
  } finally {
    runtime.dispose()
  }
})

// ===========================================================================
// 6. LIVE Real PoB End-to-End Test:
//    NewFileSearch + LUT .bin Cache Redirection + Streaming Inflate + Zero PoB Install Dir Mutation
// ===========================================================================
test('Live Headless PoB 3.30 E2E: LUT .bin cache hit (PoB dir + POB_LUT_CACHE_DIR cold/warm), byte-exact SHA-256 & zero PoB dir mutation', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过 LUT 缓存实测')
    return
  }

  const realTimelessDir = path.join(pobDir, 'Data', 'TimelessJewelData')
  const beforeRealDir = snapshotDirState(realTimelessDir)

  const xmlWithGvAndLp = buildTestXml({
    nodes: WITCH_NODES_WITH_PAIN_ATTUNEMENT,
    socketsXml: '<Sockets><Socket nodeId="41263" itemId="5"/><Socket nodeId="48768" itemId="6"/></Sockets>',
    itemsXml: [
      '<Item id="1">Rarity: RARE\nTest Wand\nImbued Wand\nQuality: 20\nItem Level: 84\nImplicits: 1\n35% increased Spell Damage\n65% increased Spell Damage\n</Item>',
      '<Item id="2">Rarity: RARE\nTest Helm\nHubris Circlet\nQuality: 20\nItem Level: 84\nImplicits: 0\n+90 to maximum Life\n</Item>',
      '<Item id="3">Rarity: RARE\nTest Chest\nVaal Regalia\nQuality: 20\nItem Level: 84\nImplicits: 0\n+110 to maximum Life\n</Item>',
      '<Item id="4">Rarity: RARE\nTest Ring\nCoral Ring\nItem Level: 84\nImplicits: 1\n+25 to maximum Life\n</Item>',
      `<Item id="5">${GLORIOUS_VANITY_XIBAQUA_RAW}</Item>`,
      `<Item id="6">${LETHAL_PRIDE_RAKIATA_RAW}</Item>`
    ].join(''),
    slotsXml: [
      '<Slot name="Weapon 1" itemId="1"/>',
      '<Slot name="Helmet" itemId="2"/>',
      '<Slot name="Body Armour" itemId="3"/>',
      '<Slot name="Ring 1" itemId="4"/>',
      '<Slot name="Jewel 41263" itemId="5"/>',
      '<Slot name="Jewel 48768" itemId="6"/>'
    ].join('')
  })

  // --- Scenario A: Real PoB dir already has GloriousVanity.bin & LethalPride.bin -> read-only hit PoB dir directly ---
  const hasRealGvBin = fs.existsSync(path.join(realTimelessDir, 'GloriousVanity.bin'))
  const hasRealLpBin = fs.existsSync(path.join(realTimelessDir, 'LethalPride.bin'))
  if (hasRealGvBin && hasRealLpBin) {
    const unusedCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-lut-unused-'))
    const rtReal = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: pobDir } }),
      lutCacheDir: unusedCacheDir
    })
    try {
      const snapA = await rtReal.call('loadBuildXml', { xml: xmlWithGvAndLp })
      assert.equal(snapA.metrics.chaosResMax, 80)
      const pingA = await rtReal.call('ping')
      assert.ok(pingA.lutCacheStats.pobDirHits >= 2, `Expected read-only pobDirHits >= 2, got ${JSON.stringify(pingA.lutCacheStats)}`)
      assert.equal(pingA.lutCacheStats.cacheWrites, 0, 'Should not redundantly write to cache when PoB dir already has up-to-date .bin')
      assert.equal(fs.readdirSync(unusedCacheDir).length, 0)
    } finally {
      rtReal.dispose()
      fs.rmSync(unusedCacheDir, { recursive: true, force: true })
    }
  }

  // --- Scenario B: Mirror PoB dir WITHOUT .bin + controlled POB_LUT_CACHE_DIR -> cold inflate + warm cache hit ---
  const { tmpRoot, mirrorDir } = createNoBinPobMirror(pobDir)
  const mirrorTimelessDir = path.join(mirrorDir, 'Data', 'TimelessJewelData')
  const beforeMirrorDir = snapshotDirState(mirrorTimelessDir)
  const controlledCacheDir = path.join(tmpRoot, 'lut-cache')

  try {
    // Cold start (no .bin anywhere -> streaming Inflate from .zip/.zip.part* -> writes atomic .bin to controlledCacheDir)
    const rtCold = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: controlledCacheDir
    })
    let coldMs = 0
    let coldSnap = null
    try {
      await rtCold.call('ping')
      const t0 = Date.now()
      coldSnap = await rtCold.call('loadBuildXml', { xml: xmlWithGvAndLp })
      coldMs = Date.now() - t0
      const pingCold = await rtCold.call('ping')
      assert.equal(coldSnap.metrics.chaosResMax, 80)
      assert.equal(pingCold.lutCacheConfigured, true)
      assert.ok(pingCold.lutCacheStats.cacheWrites >= 2, `Cold start should write GloriousVanity + LethalPride .bin to controlled cache, got ${JSON.stringify(pingCold.lutCacheStats)}`)
      assert.equal(pingCold.lutCacheStats.pobDirHits, 0)
    } finally {
      rtCold.dispose()
    }

    // Verify mirror PoB Data/TimelessJewelData directory had ZERO mutations!
    assert.deepEqual(snapshotDirState(mirrorTimelessDir), beforeMirrorDir, 'PoB install dir MUST have zero file changes after cold LUT load')

    // Verify controlled cache files exist and match PoB's own .bin byte-for-byte via SHA-256
    const cachedFiles = fs.readdirSync(controlledCacheDir).sort()
    const cachedGv = cachedFiles.find(f => /^GloriousVanity\.\d+\.bin$/.test(f))
    const cachedLp = cachedFiles.find(f => /^LethalPride\.\d+\.bin$/.test(f))
    assert.ok(cachedGv, `Expected GloriousVanity.<bytes>.bin in cache, found: ${cachedFiles.join(', ')}`)
    assert.ok(cachedLp, `Expected LethalPride.<bytes>.bin in cache, found: ${cachedFiles.join(', ')}`)
    if (hasRealGvBin) {
      assert.equal(
        sha256File(path.join(controlledCacheDir, cachedGv)),
        sha256File(path.join(realTimelessDir, 'GloriousVanity.bin')),
        'Streaming Inflate output for GloriousVanity.zip.part0..4 must be byte-for-byte identical (SHA-256) to reference .bin'
      )
    }
    if (hasRealLpBin) {
      assert.equal(
        sha256File(path.join(controlledCacheDir, cachedLp)),
        sha256File(path.join(realTimelessDir, 'LethalPride.bin')),
        'Streaming Inflate output for LethalPride.zip must be byte-for-byte identical (SHA-256) to reference .bin'
      )
    }

    // Warm start (brand-new LuaJIT process -> hits controlledCacheDir .bin directly, skipping inflate!)
    const rtWarm = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: controlledCacheDir
    })
    let warmMs = 0
    try {
      await rtWarm.call('ping')
      const t0 = Date.now()
      const warmSnap = await rtWarm.call('loadBuildXml', { xml: xmlWithGvAndLp })
      warmMs = Date.now() - t0
      const pingWarm = await rtWarm.call('ping')
      assert.equal(warmSnap.metrics.chaosResMax, 80)
      assert.equal(warmSnap.metrics.primaryDps, coldSnap.metrics.primaryDps, 'Warm cached LUT must produce identical DPS to cold inflated LUT')
      assert.equal(warmSnap.metrics.str, coldSnap.metrics.str, 'Warm cached LUT must produce identical attributes to cold inflated LUT')
      assert.ok(pingWarm.lutCacheStats.cacheDirHits >= 2, `Warm start must hit controlled cache >= 2 times, got ${JSON.stringify(pingWarm.lutCacheStats)}`)
      assert.equal(pingWarm.lutCacheStats.cacheWrites, 0, 'Warm start must not re-write cache files')
      console.log(`[LUT Cache Benchmark] GloriousVanity+LethalPride cold=${coldMs}ms, warm=${warmMs}ms, cachedFiles=${cachedFiles.join(', ')}`)
    } finally {
      rtWarm.dispose()
    }

    // --- Scenario C: Mirror PoB dir WITHOUT .bin and WITHOUT POB_LUT_CACHE_DIR -> in-memory inflate, ZERO disk writes ---
    const savedEnv = process.env.POB_LUT_CACHE_DIR
    delete process.env.POB_LUT_CACHE_DIR
    const rtMemOnly = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: ''
    })
    try {
      const memSnap = await rtMemOnly.call('loadBuildXml', { xml: xmlWithGvAndLp })
      const pingMem = await rtMemOnly.call('ping')
      assert.equal(memSnap.metrics.chaosResMax, 80)
      assert.equal(pingMem.lutCacheConfigured, false)
      assert.equal(pingMem.lutCacheStats.cacheWrites, 0)
      assert.ok(pingMem.lutCacheStats.memoryOnlyMisses >= 2)
      assert.deepEqual(snapshotDirState(mirrorTimelessDir), beforeMirrorDir, 'Memory-only fallback MUST never write to PoB dir')
    } finally {
      rtMemOnly.dispose()
      if (savedEnv !== undefined) process.env.POB_LUT_CACHE_DIR = savedEnv
    }

    // --- Scenario D: Chinese path lutCacheDir (simulating AppData/Roaming/流放助手/pob-lut-cache) cold write + warm hit ---
    const zhCacheDir = path.join(tmpRoot, 'AppData', 'Roaming', '流放助手', 'pob-lut-cache')
    const rtZhCold = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: zhCacheDir
    })
    try {
      const zhColdSnap = await rtZhCold.call('loadBuildXml', { xml: xmlWithGvAndLp })
      const pingZhCold = await rtZhCold.call('ping')
      assert.equal(zhColdSnap.metrics.chaosResMax, 80)
      assert.ok(pingZhCold.lutCacheStats.cacheWrites >= 2, `Chinese path cacheDir cold writes >= 2, got ${JSON.stringify(pingZhCold.lutCacheStats)}`)
      const zhFiles = fs.readdirSync(zhCacheDir)
      assert.ok(zhFiles.some(f => /^GloriousVanity\.\d+\.bin$/.test(f)))
      assert.equal(zhFiles.some(f => f.includes('.tmp.')), false, 'Chinese path cacheDir must have zero leftover .tmp files')
    } finally {
      rtZhCold.dispose()
    }

    const rtZhWarm = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: zhCacheDir
    })
    try {
      const zhWarmSnap = await rtZhWarm.call('loadBuildXml', { xml: xmlWithGvAndLp })
      const pingZhWarm = await rtZhWarm.call('ping')
      assert.equal(zhWarmSnap.metrics.chaosResMax, 80)
      assert.ok(pingZhWarm.lutCacheStats.cacheDirHits >= 2, `Chinese path cacheDir warm hits >= 2, got ${JSON.stringify(pingZhWarm.lutCacheStats)}`)
      assert.equal(pingZhWarm.lutCacheStats.cacheWrites, 0)
    } finally {
      rtZhWarm.dispose()
    }

    // --- Scenario E: Unwritable / invalid POB_LUT_CACHE_DIR (existing regular file path) -> graceful in-memory fallback ---
    const blockingFilePath = path.join(tmpRoot, 'not-a-directory.lock')
    fs.writeFileSync(blockingFilePath, 'locked', 'utf8')
    const rtInvalidCache = new HeadlessPobRuntime({
      getPobLauncherState: async () => ({ success: true, state: { directory: mirrorDir } }),
      lutCacheDir: blockingFilePath
    })
    try {
      const invalidSnap = await rtInvalidCache.call('loadBuildXml', { xml: xmlWithGvAndLp })
      const pingInvalid = await rtInvalidCache.call('ping')
      assert.equal(invalidSnap.metrics.chaosResMax, 80)
      assert.equal(pingInvalid.lutCacheStats.cacheWrites, 0, 'Unwritable cacheDir must not write .bin')
      assert.ok(pingInvalid.lutCacheStats.memoryOnlyMisses >= 2, `Unwritable cacheDir should degrade to memory-only, got ${JSON.stringify(pingInvalid.lutCacheStats)}`)
      assert.deepEqual(snapshotDirState(mirrorTimelessDir), beforeMirrorDir, 'Unwritable cacheDir fallback MUST never write to PoB dir')
    } finally {
      rtInvalidCache.dispose()
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }

  // Final hard invariant: real user PoB installation directory has ZERO changes!
  assert.deepEqual(snapshotDirState(realTimelessDir), beforeRealDir, 'Real user PoB installation directory MUST have zero file mutations')
})

// ===========================================================================
// 7. Edge-Case Live LuaJIT Test:
//    Corrupted compressed stream -> Inflate returns nil; createAtomicLutWriter
//    handles write(nil) / empty close without uncaught error, leftover .tmp, or .bin;
//    case-insensitive path interception & filename whitelist enforcement.
// ===========================================================================
test('Live PoB LuaJIT edge cases: corrupted Inflate, atomic writer nil/empty cleanup, case-insensitive path & whitelist', (t) => {
  const pobDir = findInstalledPobDir()
  const pythonExe = String(process.env.POE_TEST_PYTHON || '').trim()
  if (!pobDir || !pythonExe || !fs.existsSync(pythonExe)) {
    t.skip('本地未配置 PoB 目录或 POE_TEST_PYTHON，跳过 LuaJIT 边界实测')
    return
  }

  const bridgeLuaPath = fileURLToPath(new URL('../electron/modules/pobAdvisor/lua/advisor_bridge.lua', import.meta.url))
  const bridgeSrc = fs.readFileSync(bridgeLuaPath, 'utf8')
  const dofileIdx = bridgeSrc.indexOf('dofile("Launch.lua")')
  assert.ok(dofileIdx > 0, 'Expected dofile("Launch.lua") marker in advisor_bridge.lua')
  // Extract the exact top-level bootstrap (Inflate, NewFileSearch, io.open LUT cache) without booting full PoB GUI loop
  const preambleSrc = bridgeSrc.slice(0, dofileIdx)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-lut-edge-'))
  const cacheDir = path.join(tmpRoot, '流放助手', 'cache')
  try {
    const testLua = [
      preambleSrc,
      `
-- 1. Corrupted / truncated zlib streams must safely return nil without crashing or infinite loop
local bad1 = Inflate("not-a-zlib-stream-at-all")
assert(bad1 == nil, "garbage stream must return nil")
local truncated = string.char(0x78, 0x9c, 0x03, 0x00)
local bad2 = Inflate(truncated)
assert(bad2 == nil, "truncated zlib stream must return nil")
assert(Inflate("") == "", "empty string returns empty string")
assert(Inflate(nil) == nil, "nil input returns nil")

-- 2. Simulate DataJewelFileLoader.lua:86-90 writing nil after Inflate failure -> must NOT throw, must clean .tmp and leave no .bin
local w1 = io.open(pobDir .. "/Data/TimelessJewelData/GloriousVanity.bin", "wb+")
assert(w1 ~= nil, "writer should open into controlled cacheDir")
local wRes, wErr = w1:write(bad1)
assert(wRes == nil, "write(nil) must return nil instead of throwing")
assert(w1:close() == false, "close after failed write must return false and not rename")

-- 3. Empty write (0 bytes) must refuse atomic rename and clean .tmp
local w2 = io.open(pobDir .. "/data/timelessjeweldata/LethalPride.BIN", "wb+")
assert(w2 ~= nil, "case-insensitive path must be intercepted by atomic writer")
assert(w2:write("") ~= nil, "0-byte string write succeeds")
assert(w2:close() == false, "0-byte close must refuse rename and clean .tmp")

-- 4. Path traversal / invalid filename must NOT match whitelist
assert(_timeless.extractTimelessLutBinName(pobDir .. "/Data/TimelessJewelData/../escape.bin") == nil, "traversal must be rejected")
assert(_timeless.extractTimelessLutBinName(pobDir .. "/Data/TimelessJewelData/bad name.bin") == nil, "space in name must be rejected")
assert(_timeless.extractTimelessLutBinName(pobDir .. "/data/timelessjeweldata/BrutalRestraint.BIN") == "BrutalRestraint", "case-insensitive path preserves jewel name")

-- 5. Valid write via case-insensitive path succeeds and atomically renames to .bin
local w3 = io.open(pobDir .. "/data/timelessjeweldata/BrutalRestraint.BIN", "wb+")
assert(w3 ~= nil)
assert(w3:write("hello-lut-payload") ~= nil)
assert(w3:close() == true, "valid write+close must succeed")

print("EDGE_CASES_OK")
`
    ].join('\n')

    const pyScript = `
import ctypes, os, sys
pob_dir = sys.argv[1]
cache_dir = sys.argv[2]
lua_code = sys.stdin.buffer.read()
os.chdir(pob_dir)
if hasattr(os, "add_dll_directory"):
    os.add_dll_directory(pob_dir)
dll = ctypes.CDLL(os.path.join(pob_dir, "lua51.dll"))
dll.luaL_newstate.restype = ctypes.c_void_p
dll.luaL_openlibs.argtypes = [ctypes.c_void_p]
dll.luaL_loadbuffer.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p]
dll.luaL_loadbuffer.restype = ctypes.c_int
dll.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
dll.lua_pcall.restype = ctypes.c_int
dll.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_size_t)]
dll.lua_tolstring.restype = ctypes.c_void_p
dll.lua_pushlstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
dll.lua_setfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
dll.lua_close.argtypes = [ctypes.c_void_p]
L = dll.luaL_newstate()
dll.luaL_openlibs(L)
for name, val in [(b"__HOST_POB_DIR", pob_dir), (b"__HOST_POB_LUT_CACHE_DIR", cache_dir)]:
    b = val.encode("utf-8")
    dll.lua_pushlstring(L, b, len(b))
    dll.lua_setfield(L, -10002, name)
rc = dll.luaL_loadbuffer(L, lua_code, len(lua_code), b"@edge_test")
if rc == 0:
    rc = dll.lua_pcall(L, 0, 0, 0)
if rc != 0:
    ln = ctypes.c_size_t(0)
    p = dll.lua_tolstring(L, -1, ctypes.byref(ln))
    sys.stderr.write(ctypes.string_at(p, ln.value).decode("utf-8", "replace") + "\\n")
    dll.lua_close(L)
    sys.exit(1)
dll.lua_close(L)
`
    const run = spawnSync(pythonExe, ['-c', pyScript, pobDir, cacheDir], {
      input: Buffer.from(testLua, 'utf8'),
      encoding: 'utf8'
    })
    assert.equal(run.status, 0, `LuaJIT edge test failed: stdout=${run.stdout} stderr=${run.stderr}`)
    assert.match(run.stdout, /EDGE_CASES_OK/)

    // Verify cacheDir contains ONLY the valid BrutalRestraint.*.bin and ZERO .tmp or failed .bin files!
    const files = fs.readdirSync(cacheDir).sort()
    assert.equal(files.some(f => f.includes('.tmp.')), false, `Leftover .tmp files found: ${files.join(', ')}`)
    assert.equal(files.some(f => f.startsWith('GloriousVanity')), false, 'Failed write(nil) must never create GloriousVanity .bin')
    assert.equal(files.some(f => f.startsWith('LethalPride')), false, '0-byte write must never create LethalPride .bin')
    assert.equal(files.length, 1, `Expected exactly 1 valid .bin file, got: ${files.join(', ')}`)
    assert.match(files[0], /^BrutalRestraint\.\d+\.bin$/)
    assert.equal(fs.readFileSync(path.join(cacheDir, files[0]), 'utf8'), 'hello-lut-payload')
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

// ===========================================================================
// 8. Targeted LuaJIT Test:
//    NewFileSearch("*.zip.part*") sorts descending by mtime (plain find fix),
//    so when part3 is newer than part0 the first entry is part3 with latest mtime.
// ===========================================================================
test('Live PoB LuaJIT: NewFileSearch("*.zip.part*") returns newest part3 first with latest mtime', (t) => {
  const pobDir = findInstalledPobDir()
  const pythonExe = String(process.env.POE_TEST_PYTHON || '').trim()
  if (!pobDir || !pythonExe || !fs.existsSync(pythonExe)) {
    t.skip('本地未配置 PoB 目录或 POE_TEST_PYTHON，跳过 NewFileSearch .zip.part* 排序实测')
    return
  }

  const bridgeLuaPath = fileURLToPath(new URL('../electron/modules/pobAdvisor/lua/advisor_bridge.lua', import.meta.url))
  const bridgeSrc = fs.readFileSync(bridgeLuaPath, 'utf8')
  const dofileIdx = bridgeSrc.indexOf('dofile("Launch.lua")')
  assert.ok(dofileIdx > 0, 'Expected dofile("Launch.lua") marker in advisor_bridge.lua')
  const preambleSrc = bridgeSrc.slice(0, dofileIdx)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-part-sort-'))
  const partsDir = path.join(tmpRoot, 'parts')
  fs.mkdirSync(partsDir, { recursive: true })
  try {
    const baseSec = 1735689600 // 2025-01-01T00:00:00Z
    const partSpecs = [
      { name: 'TestJewel.zip.part0', mtimeSec: baseSec },
      { name: 'TestJewel.zip.part1', mtimeSec: baseSec + 10 },
      { name: 'TestJewel.zip.part2', mtimeSec: baseSec + 20 },
      { name: 'TestJewel.zip.part3', mtimeSec: baseSec + 3600 }
    ]
    for (const spec of partSpecs) {
      const fp = path.join(partsDir, spec.name)
      fs.writeFileSync(fp, spec.name, 'utf8')
      fs.utimesSync(fp, spec.mtimeSec, spec.mtimeSec)
    }
    // Also place non-part files to confirm normal wildcard search stays sorted alphabetically
    fs.writeFileSync(path.join(partsDir, 'b_note.txt'), 'b', 'utf8')
    fs.utimesSync(path.join(partsDir, 'b_note.txt'), baseSec + 5000, baseSec + 5000)
    fs.writeFileSync(path.join(partsDir, 'a_note.txt'), 'a', 'utf8')
    fs.utimesSync(path.join(partsDir, 'a_note.txt'), baseSec, baseSec)

    const testLua = [
      `package.path = (${JSON.stringify(pobDir.replace(/\\/g, '/'))}) .. "/?.lua;" .. (${JSON.stringify(pobDir.replace(/\\/g, '/'))}) .. "/lua/?.lua;" .. package.path`,
      preambleSrc,
      `
local expectedLatestMtime = ${baseSec + 3600}
local partsDir = ${JSON.stringify(partsDir.replace(/\\/g, '/'))}

local function assertPartOrder(pattern)
  local h = NewFileSearch(pattern)
  assert(h ~= nil, "NewFileSearch must match files for pattern: " .. pattern)
  assert(h:GetFileName() == "TestJewel.zip.part3", "First match must be part3, got: " .. tostring(h:GetFileName()))
  assert(h:GetFileModifiedTime() == expectedLatestMtime, "First match must return part3 latest mtime, got: " .. tostring(h:GetFileModifiedTime()))
  local ordered = { h:GetFileName() }
  while h:NextFile() do
    ordered[#ordered + 1] = h:GetFileName()
  end
  assert(#ordered == 4, "Expected 4 part files, got: " .. tostring(#ordered))
  assert(ordered[1] == "TestJewel.zip.part3" and ordered[2] == "TestJewel.zip.part2" and ordered[3] == "TestJewel.zip.part1" and ordered[4] == "TestJewel.zip.part0",
    "Expected descending mtime order part3..part0, got: " .. table.concat(ordered, ","))
end

-- Relative wildcard ("*.zip.part*"), case-insensitive ("*.ZIP.PART*"), and absolute path wildcard
assertPartOrder("*.zip.part*")
assertPartOrder("*.ZIP.PART*")
assertPartOrder(partsDir .. "/TestJewel.zip.part*")

-- Non-part wildcard keeps deterministic alphabetical order even when b_note.txt has newer mtime
local hTxt = NewFileSearch("*.txt")
assert(hTxt ~= nil and hTxt:GetFileName() == "a_note.txt", "Non-part search should stay alphabetically sorted")

print("PART_SORT_OK")
`
    ].join('\n')

    const pyScript = `
import ctypes, os, sys
pob_dir, work_dir = sys.argv[1], sys.argv[2]
lua_code = sys.stdin.buffer.read()
os.chdir(work_dir)
if hasattr(os, "add_dll_directory"):
    os.add_dll_directory(pob_dir)
os.environ["PATH"] = pob_dir + os.pathsep + os.environ.get("PATH", "")
dll = ctypes.CDLL(os.path.join(pob_dir, "lua51.dll"))
dll.luaL_newstate.restype = ctypes.c_void_p
dll.luaL_openlibs.argtypes = [ctypes.c_void_p]
dll.luaL_loadbuffer.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p]
dll.luaL_loadbuffer.restype = ctypes.c_int
dll.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
dll.lua_pcall.restype = ctypes.c_int
dll.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_size_t)]
dll.lua_tolstring.restype = ctypes.c_void_p
dll.lua_pushlstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
dll.lua_setfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
dll.lua_close.argtypes = [ctypes.c_void_p]
L = dll.luaL_newstate()
dll.luaL_openlibs(L)
b = pob_dir.encode("utf-8")
dll.lua_pushlstring(L, b, len(b))
dll.lua_setfield(L, -10002, b"__HOST_POB_DIR")
rc = dll.luaL_loadbuffer(L, lua_code, len(lua_code), b"@part_sort_test")
if rc == 0:
    rc = dll.lua_pcall(L, 0, 0, 0)
if rc != 0:
    ln = ctypes.c_size_t(0)
    p = dll.lua_tolstring(L, -1, ctypes.byref(ln))
    sys.stderr.write(ctypes.string_at(p, ln.value).decode("utf-8", "replace") + "\\n")
    dll.lua_close(L)
    sys.exit(1)
dll.lua_close(L)
`
    const run = spawnSync(pythonExe, ['-c', pyScript, pobDir, partsDir], {
      input: Buffer.from(testLua, 'utf8'),
      encoding: 'utf8'
    })
    assert.equal(run.status, 0, `LuaJIT part sort test failed: stdout=${run.stdout} stderr=${run.stderr}`)
    assert.match(run.stdout, /PART_SORT_OK/)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

// ===========================================================================
// 9. Targeted LuaJIT Test:
//    When pobDir/.bin exists (stat succeeds) but cannot be opened for reading,
//    selectBestReadableLutBin skips it and falls back to POB_LUT_CACHE_DIR (or nil),
//    and ensureDirRecursive fast-paths existing directories/files.
// ===========================================================================
test('Live PoB LuaJIT: unreadable pobDir/.bin falls back to POB_LUT_CACHE_DIR without stalling', (t) => {
  const pobDir = findInstalledPobDir()
  const pythonExe = String(process.env.POE_TEST_PYTHON || '').trim()
  if (!pobDir || !pythonExe || !fs.existsSync(pythonExe)) {
    t.skip('本地未配置 PoB 目录或 POE_TEST_PYTHON，跳过不可读 .bin 回退实测')
    return
  }

  const bridgeLuaPath = fileURLToPath(new URL('../electron/modules/pobAdvisor/lua/advisor_bridge.lua', import.meta.url))
  const bridgeSrc = fs.readFileSync(bridgeLuaPath, 'utf8')
  const dofileIdx = bridgeSrc.indexOf('dofile("Launch.lua")')
  assert.ok(dofileIdx > 0, 'Expected dofile("Launch.lua") marker in advisor_bridge.lua')
  const preambleSrc = bridgeSrc.slice(0, dofileIdx)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-unreadable-bin-'))
  const fakePobDir = path.join(tmpRoot, 'fake-pob')
  const timelessDir = path.join(fakePobDir, 'Data', 'TimelessJewelData')
  const cacheDir = path.join(tmpRoot, '流放助手', 'lut-cache')
  fs.mkdirSync(timelessDir, { recursive: true })
  fs.mkdirSync(cacheDir, { recursive: true })

  try {
    const baseSec = 1735689600
    // GloriousVanity: pobDir .bin is NEWER than .zip and cacheDir .bin, but locked/unreadable -> MUST fall back to cacheDir
    const gvZipPath = path.join(timelessDir, 'GloriousVanity.zip')
    const gvPobBinPath = path.join(timelessDir, 'GloriousVanity.bin')
    const gvZipBytes = Buffer.from('0123456789abcdef', 'utf8') // 16 bytes
    fs.writeFileSync(gvZipPath, gvZipBytes)
    fs.utimesSync(gvZipPath, baseSec, baseSec)
    fs.writeFileSync(gvPobBinPath, 'unreadable-pob-bin-payload-longer', 'utf8')
    fs.utimesSync(gvPobBinPath, baseSec + 120, baseSec + 120)

    const gvCacheBinPath = path.join(cacheDir, `GloriousVanity.${gvZipBytes.length}.bin`)
    const expectedCachePayload = 'cached-fallback-lut'
    fs.writeFileSync(gvCacheBinPath, expectedCachePayload, 'utf8')
    fs.utimesSync(gvCacheBinPath, baseSec + 60, baseSec + 60)

    // LethalPride: BOTH pobDir .bin and cacheDir .bin are unreadable -> MUST return nil (no stall)
    const lpZipPath = path.join(timelessDir, 'LethalPride.zip')
    const lpPobBinPath = path.join(timelessDir, 'LethalPride.bin')
    const lpZipBytes = Buffer.from('abcdef012345', 'utf8') // 12 bytes
    fs.writeFileSync(lpZipPath, lpZipBytes)
    fs.utimesSync(lpZipPath, baseSec, baseSec)
    fs.writeFileSync(lpPobBinPath, 'unreadable-lp-pob-bin', 'utf8')
    fs.utimesSync(lpPobBinPath, baseSec + 120, baseSec + 120)

    const lpCacheBinPath = path.join(cacheDir, `LethalPride.${lpZipBytes.length}.bin`)
    fs.writeFileSync(lpCacheBinPath, 'unreadable-lp-cache-bin', 'utf8')
    fs.utimesSync(lpCacheBinPath, baseSec + 60, baseSec + 60)

    const regularFilePath = path.join(tmpRoot, 'regular-file.txt')
    fs.writeFileSync(regularFilePath, 'file', 'utf8')

    const testLua = [
      `package.path = (${JSON.stringify(pobDir.replace(/\\/g, '/'))}) .. "/?.lua;" .. (${JSON.stringify(pobDir.replace(/\\/g, '/'))}) .. "/lua/?.lua;" .. package.path`,
      preambleSrc,
      `
local gvPobBin = ${JSON.stringify(gvPobBinPath.replace(/\\/g, '/'))}
local gvCacheBin = ${JSON.stringify(gvCacheBinPath.replace(/\\/g, '/'))}
local lpPobBin = ${JSON.stringify(lpPobBinPath.replace(/\\/g, '/'))}
local cacheDirPath = ${JSON.stringify(cacheDir.replace(/\\/g, '/'))}
local regularFile = ${JSON.stringify(regularFilePath.replace(/\\/g, '/'))}

-- Precondition: stat/glob sees the locked pobDir/.bin with non-zero size
local rawStat = _timeless.fsListGlob(gvPobBin, false)
assert(#rawStat == 1 and (rawStat[1].size or 0) > 0, "Locked pobDir/.bin must still be visible to fsListGlob")

-- 1. selectBestReadableLutBin skips unreadable pobDir/.bin and falls back to POB_LUT_CACHE_DIR (Chinese path)
local chosen = _timeless.selectBestReadableLutBin(gvPobBin, "GloriousVanity")
assert(chosen ~= nil, "selectBestReadableLutBin must fall back to cacheDir instead of returning nil")
assert(chosen.source == "cacheDir", "Expected fallback source=cacheDir, got: " .. tostring(chosen.source))
assert(chosen.path:gsub("\\\\", "/") == gvCacheBin, "Expected cacheDir path, got: " .. tostring(chosen.path))

-- 2. NewFileSearch and io.open transparently serve the readable cacheDir fallback
local hs = NewFileSearch(gvPobBin)
assert(hs ~= nil and hs:GetFileSize() == ${expectedCachePayload.length}, "NewFileSearch must return readable cacheDir candidate")

local fh = io.open(gvPobBin, "rb")
assert(fh ~= nil, "io.open must succeed via cacheDir fallback")
local content = fh:read("*a")
fh:close()
assert(content == ${JSON.stringify(expectedCachePayload)}, "io.open must read cacheDir payload")
assert(_timeless.lutCacheStats.pobDirHits == 0, "Unreadable pobDir must not count as pobDirHit")
assert(_timeless.lutCacheStats.cacheDirHits == 1, "Fallback must increment cacheDirHits")

-- 3. When both pobDir/.bin and cacheDir/.bin are unreadable, return nil cleanly without stalling
assert(_timeless.selectBestReadableLutBin(lpPobBin, "LethalPride") == nil, "All unreadable candidates must yield nil")
assert(NewFileSearch(lpPobBin) == nil, "NewFileSearch must return nil so PoB can re-inflate")

-- 4. ensureDirRecursive fast-paths existing directory (true) and existing regular file (false)
assert(_timeless.ensureDirRecursive(cacheDirPath) == true, "Existing directory should fast-return true")
assert(_timeless.ensureDirRecursive(regularFile) == false, "Existing regular file should return false")

print("UNREADABLE_FALLBACK_OK")
`
    ].join('\n')

    const pyScript = `
import ctypes, os, sys
pob_dir, fake_pob_dir, cache_dir = sys.argv[1], sys.argv[2], sys.argv[3]
lock_paths = sys.argv[4:]
lua_code = sys.stdin.buffer.read()

handles = []
chmod_restores = []
try:
    if sys.platform == "win32":
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
        k32.CreateFileW.restype = ctypes.c_void_p
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        k32.CloseHandle.restype = ctypes.c_int
        INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
        GENERIC_READ_WRITE = 0x80000000 | 0x40000000
        OPEN_EXISTING = 3
        FILE_ATTRIBUTE_NORMAL = 0x80
        for lp in lock_paths:
            h = k32.CreateFileW(lp, GENERIC_READ_WRITE, 0, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None)
            if not h or h == INVALID_HANDLE_VALUE:
                raise OSError(f"Failed to exclusively lock {lp}: winerr={ctypes.get_last_error()}")
            handles.append((k32, h))
    else:
        for lp in lock_paths:
            os.chmod(lp, 0)
            chmod_restores.append(lp)

    os.chdir(pob_dir)
    if hasattr(os, "add_dll_directory"):
        os.add_dll_directory(pob_dir)
    os.environ["PATH"] = pob_dir + os.pathsep + os.environ.get("PATH", "")
    dll = ctypes.CDLL(os.path.join(pob_dir, "lua51.dll"))
    dll.luaL_newstate.restype = ctypes.c_void_p
    dll.luaL_openlibs.argtypes = [ctypes.c_void_p]
    dll.luaL_loadbuffer.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p]
    dll.luaL_loadbuffer.restype = ctypes.c_int
    dll.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
    dll.lua_pcall.restype = ctypes.c_int
    dll.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_size_t)]
    dll.lua_tolstring.restype = ctypes.c_void_p
    dll.lua_pushlstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    dll.lua_setfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
    dll.lua_close.argtypes = [ctypes.c_void_p]
    L = dll.luaL_newstate()
    dll.luaL_openlibs(L)
    for name, val in [(b"__HOST_POB_DIR", fake_pob_dir), (b"__HOST_POB_LUT_CACHE_DIR", cache_dir)]:
        b = val.encode("utf-8")
        dll.lua_pushlstring(L, b, len(b))
        dll.lua_setfield(L, -10002, name)
    rc = dll.luaL_loadbuffer(L, lua_code, len(lua_code), b"@unreadable_fallback_test")
    if rc == 0:
        rc = dll.lua_pcall(L, 0, 0, 0)
    if rc != 0:
        ln = ctypes.c_size_t(0)
        p = dll.lua_tolstring(L, -1, ctypes.byref(ln))
        sys.stderr.write(ctypes.string_at(p, ln.value).decode("utf-8", "replace") + "\\n")
        dll.lua_close(L)
        sys.exit(1)
    dll.lua_close(L)
finally:
    for k32, h in handles:
        k32.CloseHandle(h)
    for lp in chmod_restores:
        try:
            os.chmod(lp, 0o644)
        except OSError:
            pass
`
    const run = spawnSync(
      pythonExe,
      ['-c', pyScript, pobDir, fakePobDir, cacheDir, gvPobBinPath, lpPobBinPath, lpCacheBinPath],
      {
        input: Buffer.from(testLua, 'utf8'),
        encoding: 'utf8'
      }
    )
    assert.equal(run.status, 0, `LuaJIT unreadable fallback test failed: stdout=${run.stdout} stderr=${run.stderr}`)
    assert.match(run.stdout, /UNREADABLE_FALLBACK_OK/)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
