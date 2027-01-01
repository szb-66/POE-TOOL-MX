import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const catalog = JSON.parse(
  readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8')
)

const sha = (value) => createHash('sha256').update(value).digest('hex')
const dat = (table, id, field, en, tw, cn = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  ...(tw ? { tw } : {}),
  ...(cn ? { cn } : {}),
  sourceHash: sha(en)
})

const FIXTURE_ENTRIES = [
  dat('itemclasses', 'MapFragment', 'Name', 'Map Fragments', '地圖碎片', '地图碎片'),
  dat('itemclasses', 'MiscMapItem', 'Name', 'Misc Map Items', '其它', '其它地图物品'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyAfflictionFragment', 'Name', 'Simulacrum', '幻像異界', '梦魇拟像'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyMavenKey', 'Name', "The Maven's Writ", '釋界之令', '贤主敕令'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyHarvestBossKey', 'Name', 'Sacred Blossom', '神聖之花', '神圣之花'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/RitualBossFragment', 'Name', 'An Audience With The King', '謁見國王', '谒王之约'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyMastermindsLair', 'Name', 'Syndicate Medallion', '密教獎章', '辛迪加徽章'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyBrequelBossKey', 'Name', 'Hivebrain Gland', '巢裔主腦腺體', '虫脑腺体'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyFaridunBossKey', 'Name', 'The Black Barya', '漆黑巨靈之幣', '漆黑巴雅'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyAuguryBossKey', 'Name', 'Cursed Poppet', '詛咒魔偶', '诅咒宝宝'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyShaper', 'Name', 'Cosmic Fragment', '宇宙碎片', '寰宇碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyUberElder', 'Name', 'Decaying Fragment', '腐朽碎片', '枯败碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyMaven', 'Name', 'Reality Fragment', '現實碎片', '现实碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeySirus', 'Name', 'Awakening Fragment', '覺醒碎片', '觉醒碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyEater', 'Name', 'Devouring Fragment', '吞噬碎片', '灭界碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyExarch', 'Name', 'Blazing Fragment', '熾熱碎片', '焚焰碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyCortex', 'Name', 'Synthesising Fragment', '追憶碎片', '追忆碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyAnger', 'Name', 'Traumatic Fragment', '創傷碎片', '创痛碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyBenevolence', 'Name', 'Reverent Fragment', '敬畏碎片', '虔敬碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyUberBossKeyIgnorance', 'Name', 'Lonely Fragment', '孤獨碎片', '孤寂碎片'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/RitualFragment', 'Name', 'Blood-filled Vessel', '浸血碑器', '浸血法器'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyOfferingToTheGoddess', 'Name', 'Offering to the Goddess', '女神祭品', '女神祭品'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyFragmentPantheonFlask', 'Name', 'Divine Vessel', '眾神聖器', '禁灵之瓶'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/BreachFragmentChaos', 'Name', "Chayula's Breachstone", '夏烏拉裂痕石', '夏乌拉裂隙石'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyVaalFragment1_1', 'Name', 'Sacrifice at Midnight', '午夜的奉獻', '午夜的奉献'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/CurrencyShaperFragment1', 'Name', 'Fragment of the Phoenix', '鳳凰斷片', '记忆碎片(不死鸟)'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadAbyss', 'Name', 'Abyss Thread', '深淵綢帶', '深渊丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadBestiary', 'Name', 'Bestiary Thread', '獸獵綢帶', '猎魔丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadBetrayal', 'Name', 'Betrayal Thread', '反叛綢帶', '背叛者丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadBlight', 'Name', 'Blight Thread', '凋落綢帶', '菌潮丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadBreach', 'Name', 'Breach Thread', '裂痕綢帶', '裂隙丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadExpedition', 'Name', 'Expedition Thread', '探險綢帶', '先祖秘藏丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadIncursion', 'Name', 'Incursion Thread', '穿越綢帶', '穿越丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadLegion', 'Name', 'Legion Thread', '戰亂綢帶', '军团丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadRitual', 'Name', 'Ritual Thread', '祭祀綢帶', '仪式丝线'),
  dat('baseitemtypes', 'Metadata/Items/Threads/ThreadUltimatum', 'Name', 'Ultimatum Thread', '通牒綢帶', '致命贪婪丝线'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/IncursionTemple', 'Name', 'Chronicle of Atzoatl', '阿茲瓦特史記', '阿佐亚特编年史'),
  dat('baseitemtypes', 'Metadata/Items/MapFragments/InscribedUltimatum', 'Name', 'Inscribed Ultimatum', '最後通牒雕刻', '铭刻通牒'),
  dat('worldareas', 'AnyAfflictionEndgameArea', 'Name', 'Simulacrum', '幻像異界', '梦魇拟像'),
  dat('flavourtext', 'SimulacrumFlavour', 'Text', 'How do you defeat the demon that lives in your mind?', '你該如何打倒住在你內心的心魔呢？', '如何才能击败深藏你内心的恶魔？'),
  dat(
    'clientstrings',
    'ItemDisplayStackDescription',
    'Text',
    'Shift click to unstack.',
    '按住 Shift 點擊以分開堆疊',
    '按住 Shift 点击以分开堆叠'
  ),
  dat(
    'clientstrings',
    'ItemisedTempleDescriptionText',
    'Text',
    'Right click this item to view the Temple of Atzoatl.\r\nCan be used in a personal Map Device to open portals to the Temple of Atzoatl in the present day.',
    '右鍵點擊此物品來檢視阿茲瓦特神廟。\r\n可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。',
    '右键单击此项可查看阿佐亚特神庙。\r\n可以在私人地图装置中使用，在当天开启一扇通向阿佐亚特神庙的传送门。'
  ),
  dat(
    'clientstrings',
    'UltimatumItemisedTrialDescriptionText',
    'Text',
    "Can be used in a personal map device to open portals to the Trialmaster's Domain and attempt his challenge. Portals will close once the challenge begins. While viewing your Atlas, Right-click this item to pinpoint its location.",
    '可以使用於個人地圖裝置以開啟前往試煉大師地盤的傳送門，並完成他的挑戰。挑戰開始時傳送門就會關閉。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。',
    '可以在私人地图装置中使用，开启一扇通向试炼使者领域的传送门接受挑战。传送门会在挑战开始后关闭。在查看异界图鉴时，右键点击此物品可精确定位其所在。'
  )
]

function createIntlService(entries = FIXTURE_ENTRIES) {
  const unmatchedReports = []
  const searches = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'test-map-fragment-usage-v1',
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      search: async (_league, request) => {
        searches.push(request.query)
        return { id: 'test-search', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    }
  })
  service.runtime.enabled = true
  return { service, unmatchedReports, searches }
}

test('线上回归 unmatched_cn_line:11339edb：国际服繁中幻像異界 Simulacrum 完整还原且零 unmatched_cn_line', () => {
  const { service, unmatchedReports } = createIntlService()
  const twSimulacrum = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '幻像異界',
    '--------',
    '時空之門: 幻像異界',
    '區域等級: 75',
    '--------',
    '你該如何打倒住在你內心的心魔呢？',
    '--------',
    '在個人地圖裝置使用此物品開啟譫妄異域時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const model = service.parse(twSimulacrum, { initialSelection: 'none' })
  assert.equal(model.identity.type, 'Simulacrum')
  assert.equal(
    model.unknownStats.some((s) => /地圖裝置|Map Device|譫妄異域|Delirium|定位其所在/.test(`${s.text} ${s.displayText || ''}`)),
    false
  )
  assert.deepEqual(unmatchedReports, [])

  const twSimulacrumNoFlavour = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '幻像異界',
    '--------',
    '時空之門: 幻像異界',
    '區域等級: 75',
    '--------',
    '在個人地圖裝置使用此物品開啟譫妄異域時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')
  const parsedDirect = parseItemInfo(twSimulacrumNoFlavour)
  assert.equal(parsedDirect.areaLevel, 75)
  assert.deepEqual(parsedDirect.explicitMods, [])
  assert.deepEqual(parsedDirect.implicitMods, [])
})

test('同家族官方地图碎片使用说明（EN/官繁/国服简中，含 Atlas 定位后缀变体与 Shift 分堆行）全覆盖过滤', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const cases = [
    {
      label: 'Simulacrum (CN)',
      twOrCn: 'cn',
      name: '梦魇拟像',
      desc: '在私人地图装置中使用，开启一个惊悸迷雾时空之门。只能使用一次。在查看异界图鉴时，右键点击该物品可精确定位其所在。'
    },
    {
      label: "The Maven's Writ (TW)",
      twOrCn: 'tw',
      name: '釋界之令',
      desc: '在個人地圖裝置使用此物品開啟前往無悲憫與同情之地的時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'Sacred Blossom (TW)',
      twOrCn: 'tw',
      name: '神聖之花',
      desc: '透過個人的地圖裝置來使用此道具前往聖殿密園。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'An Audience With The King (TW)',
      twOrCn: 'tw',
      name: '謁見國王',
      desc: '透過個人的地圖裝置來使用此道具前往無量困境。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'Syndicate Medallion (TW)',
      twOrCn: 'tw',
      name: '密教獎章',
      desc: '在個人地圖裝置使用此物品可開啟策劃者藏身處的傳送門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'Hivebrain Gland (TW)',
      twOrCn: 'tw',
      name: '巢裔主腦腺體',
      desc: '在個人地圖裝置使用此物品以開啟前往巢裔群集的時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'The Black Barya (TW)',
      twOrCn: 'tw',
      name: '漆黑巨靈之幣',
      desc: '在個人地圖裝置使用此物品以開啟前往漆黑巨靈的時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
    },
    {
      label: 'Cursed Poppet (TW with 即可定位其位置 suffix)',
      twOrCn: 'tw',
      name: '詛咒魔偶',
      desc: '在個人地圖裝置使用此物品以開啟通往特內布里亞的傳送門。只能使用一次。查看輿圖時，右鍵點擊此物品即可定位其位置。'
    },
    {
      label: 'Cosmic Fragment (TW)',
      twOrCn: 'tw',
      name: '宇宙碎片',
      desc: '透過個人地圖裝置來使用四個此道具以開啟通往塑者之界的傳送門。僅可被使用一次。'
    },
    {
      label: 'Cosmic Fragment (CN)',
      twOrCn: 'cn',
      name: '寰宇碎片',
      desc: '在地图装置中使用 4 个碎片，可以打开通往创世之境的时空之门。仅能使用一次。'
    },
    {
      label: 'Traumatic Fragment (TW)',
      twOrCn: 'tw',
      name: '創傷碎片',
      desc: '透過個人地圖裝置來使用四個此道具以開啟通往創傷時刻的時空之門。僅可使用一次。'
    },
    {
      label: 'Traumatic Fragment (CN)',
      twOrCn: 'cn',
      name: '创痛碎片',
      desc: '在个人地图装置中使用 4 个碎片，可以打开通往创伤之时的时空之门。仅能使用一次。'
    },
    {
      label: 'Expedition Thread (TW + Shift unstack)',
      twOrCn: 'tw',
      name: '探險綢帶',
      desc: '可在個人的地圖裝置中使用，為地圖增加內容。\n按住 Shift 點擊以分開堆疊'
    },
    {
      label: 'Expedition Thread (CN + Shift unstack)',
      twOrCn: 'cn',
      name: '先祖秘藏丝线',
      desc: '可在私人地图装置中使用，为地图添加内容。\n按住 Shift 点击以分开堆叠'
    },
    {
      label: 'Fragment of the Phoenix (CN + Shift unstack)',
      twOrCn: 'cn',
      name: '记忆碎片(不死鸟)',
      desc: '可在私人地图装置中使用。\n按住 Shift 点击以分开堆叠'
    },
    {
      label: 'Blood-filled Vessel (TW)',
      twOrCn: 'tw',
      name: '浸血碑器',
      desc: '可於個人地圖裝置中與已套用祭祀綢帶的地圖一同使用，將你之前祭祀神壇保存的怪物加入至該地圖的祭祀神壇中。'
    },
    {
      label: 'Offering to the Goddess (TW)',
      twOrCn: 'tw',
      name: '女神祭品',
      desc: '前往試練者廣場使用此物品進入帝王迷宮。'
    },
    {
      label: "Chayula's Breachstone 3.30 (TW)",
      twOrCn: 'tw',
      name: '夏烏拉裂痕石',
      desc: '可以被商人交易來獲得巢裔主腦腺體。'
    },
    {
      label: 'Sacrifice at Midnight legacy (TW + Shift unstack)',
      twOrCn: 'tw',
      name: '午夜的奉獻',
      desc: '此物品不再能夠使用。\n按住 Shift 點擊以分開堆疊'
    },
    {
      label: 'Divine Vessel 3.30 (TW multiline + Shift unstack)',
      twOrCn: 'tw',
      name: '眾神聖器',
      desc: '右鍵點擊此物品，再左鍵點擊\n一件非傳奇的地圖物品來使用。\n按住 Shift 點擊以分開堆疊'
    }
  ]

  for (const item of cases) {
    const text = [
      item.twOrCn === 'tw' ? '物品種類: 地圖碎片' : '物品类别: 地图碎片',
      '稀 有 度: 普通',
      item.name,
      '--------',
      item.desc
    ].join('\n')
    const resolved = dict.resolve(text, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
    assert.equal(resolved.unresolvedModifierLines, undefined, `${item.label} 不应产生 unresolvedModifierLines`)
    const parsedAfter = parseItemInfo(resolved.text)
    assert.deepEqual(parsedAfter.explicitMods, [], `${item.label} 还原后不应有残留 explicitMods`)
    if (!item.label.includes('Divine Vessel')) {
      const parsedDirect = parseItemInfo(text)
      assert.deepEqual(parsedDirect.explicitMods, [], `${item.label} 直接 parseItemInfo 不应泄露为 explicitMods`)
    }
  }
})

const THREAD_FIXTURES = [
  {
    enName: 'Abyss Thread',
    twName: '深淵綢帶',
    cnName: '深渊丝线',
    enLine: 'Threads Abysses into an Area',
    twLine: '綢帶將深淵編入區域內',
    cnLine: '将深渊编织进一个区域'
  },
  {
    enName: 'Bestiary Thread',
    twName: '獸獵綢帶',
    cnName: '猎魔丝线',
    enLine: 'Threads capturable Beasts into an Area',
    twLine: '綢帶將可捕捉的野獸編入區域內',
    cnLine: '将可捕获的魔物编织进一个区域'
  },
  {
    enName: 'Betrayal Thread',
    twName: '反叛綢帶',
    cnName: '背叛者丝线',
    enLine: 'Threads the Immortal Syndicate into an Area',
    twLine: '綢帶將永生密教編入區域內',
    cnLine: '将不朽辛迪加编织进一个区域'
  },
  {
    enName: 'Blight Thread',
    twName: '凋落綢帶',
    cnName: '菌潮丝线',
    enLine: 'Threads a Blight Encounter into an Area',
    twLine: '綢帶將一支凋落遭遇編入區域內',
    cnLine: '将一场菌潮遭遇战编织进一个区域'
  },
  {
    enName: 'Breach Thread',
    twName: '裂痕綢帶',
    cnName: '裂隙丝线',
    enLine: 'Threads Breaches into an Area',
    twLine: '綢帶將裂痕編入區域內',
    cnLine: '将裂隙编织进一个区域'
  },
  {
    enName: 'Expedition Thread',
    twName: '探險綢帶',
    cnName: '先祖秘藏丝线',
    enLine: 'Threads an Expedition Encounter into an Area',
    twLine: '綢帶將一支探險遭遇編入區域內',
    cnLine: '将一场先祖秘藏遭遇战编织进一个区域'
  },
  {
    enName: 'Incursion Thread',
    twName: '穿越綢帶',
    cnName: '穿越丝线',
    enLine: 'Threads Temporal Incursions into an Area',
    twLine: '綢帶將短暫的穿越編入區域內',
    cnLine: '将时空穿越编织进一个区域'
  },
  {
    enName: 'Legion Thread',
    twName: '戰亂綢帶',
    cnName: '军团丝线',
    enLine: 'Threads Legion Encounters into an Area',
    twLine: '綢帶將戰亂遭遇編入區域內',
    cnLine: '将军团遭遇战编织进一个区域'
  },
  {
    enName: 'Ritual Thread',
    twName: '祭祀綢帶',
    cnName: '仪式丝线',
    enLine: 'Threads Ritual Altars into an Area',
    twLine: '綢帶將祭祀神壇編入區域內',
    cnLine: '将驱灵祭坛编织进一个区域'
  },
  {
    enName: 'Ultimatum Thread',
    twName: '通牒綢帶',
    cnName: '致命贪婪丝线',
    enLine: 'Threads an Ultimatum Encounter into an Area',
    twLine: '綢帶將一支通牒遭遇編入區域內',
    cnLine: '将一场致命贪婪遭遇战编织进一个区域'
  }
]

test('线上回归 Item 803：3.30 全部 10 种丝线/綢帶说明行（EN/官繁/繁转简/国服简中）全覆盖且零 unmatched_cn_line', () => {
  const { service, unmatchedReports } = createIntlService()
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  for (const item of THREAD_FIXTURES) {
    const twClip = [
      '物品種類: 地圖碎片',
      '稀 有 度: 普通',
      item.twName,
      '--------',
      '堆疊數量: 1/100',
      '--------',
      item.twLine,
      '--------',
      '可在個人的地圖裝置中使用，為地圖增加內容。',
      '按住 Shift 點擊以分開堆疊'
    ].join('\n')
    const twModel = service.parse(twClip, { initialSelection: 'none' })
    assert.equal(twModel.identity.type, item.enName, `${item.twName} 应精确还原底材`)
    assert.deepEqual(twModel.unknownStats, [], `${item.twName} 不应残留 unknownStats`)
    assert.deepEqual(parseItemInfo(twClip).explicitMods, [], `${item.twName} 直接解析不应泄露 explicitMods`)

    const cnClip = [
      '物品类别: 地图碎片',
      '稀 有 度: 普通',
      item.cnName,
      '--------',
      '堆叠数量: 1/100',
      '--------',
      item.cnLine,
      '--------',
      '可在私人地图装置中使用，为地图添加内容。',
      '按住 Shift 点击以分开堆叠'
    ].join('\n')
    const cnModel = service.parse(cnClip, { initialSelection: 'none' })
    assert.equal(cnModel.identity.type, item.enName, `${item.cnName} 应精确还原底材`)
    assert.deepEqual(cnModel.unknownStats, [], `${item.cnName} 不应残留 unknownStats`)
    assert.deepEqual(parseItemInfo(cnClip).explicitMods, [], `${item.cnName} 直接解析不应泄露 explicitMods`)

    const enClip = [
      'Item Class: Map Fragments',
      'Rarity: Normal',
      item.enName,
      '--------',
      'Stack Size: 1/100',
      '--------',
      item.enLine,
      '--------',
      'Can be used in a personal Map Device to add content to a Map.',
      'Shift click to unstack.'
    ].join('\n')
    const enModel = service.parse(enClip, { initialSelection: 'none' })
    assert.equal(enModel.identity.type, item.enName)
    assert.deepEqual(enModel.unknownStats, [], `${item.enName} 英文原版不应残留 unknownStats`)
    assert.deepEqual(parseItemInfo(enClip).explicitMods, [], `${item.enName} 英文直接解析不应泄露 explicitMods`)
  }

  // 繁转简形态同样通过 dict.resolve(usageDescriptions) 自动过滤
  const simplifiedTwClip = [
    '物品种类: 地图碎片',
    '稀 有 度: 普通',
    '深渊绸带',
    '--------',
    '堆叠数量: 1/100',
    '--------',
    '绸带将深渊编入区域内',
    '--------',
    '可在个人的地图装置中使用，为地图增加内容。',
    '按住 Shift 点击以分开堆叠'
  ].join('\n')
  const simplifiedRes = dict.resolve(simplifiedTwClip, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(simplifiedRes.unresolvedModifierLines, undefined)
  assert.doesNotMatch(simplifiedRes.text, /编入区域内/)

  assert.deepEqual(unmatchedReports, [])
})

test('clientstrings 扩展非 ItemDescription/ItemFunction 官方说明条目（阿兹瓦特史记与最后通牒雕刻）可正确过滤', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)
  const chronicle = [
    '物品種類: 其它',
    '稀 有 度: 普通',
    '阿茲瓦特史記',
    '--------',
    '右鍵點擊此物品來檢視阿茲瓦特神廟。',
    '可以使用於個人地圖裝置以開啟前往現今阿茲瓦特神廟的傳送門。'
  ].join('\n')
  const chronicleRes = dict.resolve(chronicle, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(chronicleRes.unresolvedModifierLines, undefined)

  const ultimatum = [
    '物品種類: 其它',
    '稀 有 度: 普通',
    '最後通牒雕刻',
    '--------',
    '可以使用於個人地圖裝置以開啟前往試煉大師地盤的傳送門，並完成他的挑戰。挑戰開始時傳送門就會關閉。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')
  const ultimatumRes = dict.resolve(ultimatum, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(ultimatumRes.unresolvedModifierLines, undefined)
})

test('严格护栏：含“地图装置/Map Device”的真实词缀不被误吞，伪造非官方说明行不放行', () => {
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  for (const [cls, mod] of [
    ['Item Class: Map Fragments', 'Map Device has 20% chance not to consume Scarabs'],
    ['物品種類: 地圖碎片', '地圖裝置有 20% 機率不消耗聖甲蟲'],
    ['物品类别: 地图碎片', '地图装置有 20% 几率不消耗丝线']
  ]) {
    const parsed = parseItemInfo(`${cls}\nRarity: Normal\nSimulacrum\n--------\n${mod}`)
    assert.ok(parsed.explicitMods.includes(mod), `真实词缀不应被 parser 误滤：${mod}`)
  }

  const forged = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '幻像異界',
    '--------',
    '在個人地圖裝置使用此物品開啟魔改秘境時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')
  const res = dict.resolve(forged, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.deepEqual(res.unresolvedModifierLines, [
    '在個人地圖裝置使用此物品開啟魔改秘境時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ])

  const forgedThread = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '深淵綢帶',
    '--------',
    '綢帶將魔改秘境編入區域內'
  ].join('\n')
  const forgedThreadRes = dict.resolve(forgedThread, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.deepEqual(forgedThreadRes.unresolvedModifierLines, ['綢帶將魔改秘境編入區域內'])
})

test('云端 analysisRules VM 沙箱打包后与内置引擎一致过滤幻像異界及同家族地图碎片说明行', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const dict = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)
  const twSimulacrum = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '幻像異界',
    '--------',
    '時空之門: 幻像異界',
    '區域等級: 75',
    '--------',
    '在個人地圖裝置使用此物品開啟譫妄異域時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const resolved = dict.resolve(twSimulacrum, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.match(resolved.text, /Simulacrum/)
  assert.doesNotMatch(resolved.text, /譫妄異域/)

  const parsed = sandbox.parseItemInfo(twSimulacrum)
  assert.deepEqual(parsed.explicitMods, [])

  const twAbyssThread = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '深淵綢帶',
    '--------',
    '堆疊數量: 1/100',
    '--------',
    '綢帶將深淵編入區域內',
    '--------',
    '可在個人的地圖裝置中使用，為地圖增加內容。',
    '按住 Shift 點擊以分開堆疊'
  ].join('\n')
  const resolvedThread = dict.resolve(twAbyssThread, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(resolvedThread.unresolvedModifierLines, undefined)
  assert.match(resolvedThread.text, /Abyss Thread/)
  assert.doesNotMatch(resolvedThread.text, /編入區域內/)
  assert.deepEqual(sandbox.parseItemInfo(twAbyssThread).explicitMods, [])
})

test('真实 ready.json 回归：幻像異界与同家族碎片在真实签名国际服词库下零未匹配', (t) => {
  const storageRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'),
    '流放助手/servers/international/localization'
  )
  if (!existsSync(path.join(storageRoot, 'ready.json'))) {
    t.skip(`本机未安装签名 ready.json（${storageRoot}），跳过真实现场校验`)
    return
  }
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  const { service, unmatchedReports } = createIntlService(bundle.entries)

  const twSimulacrum = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '幻像異界',
    '--------',
    '時空之門: 幻像異界',
    '區域等級: 75',
    '--------',
    '你該如何打倒住在你內心的心魔呢？',
    '--------',
    '在個人地圖裝置使用此物品開啟譫妄異域時空之門。僅可被使用一次。在檢視你的輿圖時，右鍵點擊此物品以定位其所在。'
  ].join('\n')

  const m1 = service.parse(twSimulacrum, { initialSelection: 'none' })
  assert.equal(m1.identity.type, 'Simulacrum')
  assert.equal(
    m1.unknownStats.some((s) => /地圖裝置|Map Device|譫妄異域|Delirium|定位其所在/.test(`${s.text} ${s.displayText || ''}`)),
    false
  )

  const twCursedPoppet = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '詛咒魔偶',
    '--------',
    '在個人地圖裝置使用此物品以開啟通往特內布里亞的傳送門。只能使用一次。查看輿圖時，右鍵點擊此物品即可定位其位置。'
  ].join('\n')
  const m2 = service.parse(twCursedPoppet, { initialSelection: 'none' })
  assert.equal(m2.identity.type, 'Cursed Poppet')
  assert.deepEqual(m2.unknownStats, [])

  for (const item of THREAD_FIXTURES) {
    const twClip = [
      '物品種類: 地圖碎片',
      '稀 有 度: 普通',
      item.twName,
      '--------',
      '堆疊數量: 1/100',
      '--------',
      item.twLine,
      '--------',
      '可在個人的地圖裝置中使用，為地圖增加內容。',
      '按住 Shift 點擊以分開堆疊'
    ].join('\n')
    const twModel = service.parse(twClip, { initialSelection: 'none' })
    assert.equal(twModel.identity.type, item.enName)
    assert.deepEqual(twModel.unknownStats, [])

    const cnClip = [
      '物品类别: 地图碎片',
      '稀 有 度: 普通',
      item.cnName,
      '--------',
      '堆叠数量: 1/100',
      '--------',
      item.cnLine,
      '--------',
      '可在私人地图装置中使用，为地图添加内容。',
      '按住 Shift 点击以分开堆叠'
    ].join('\n')
    const cnModel = service.parse(cnClip, { initialSelection: 'none' })
    assert.equal(cnModel.identity.type, item.enName)
    assert.deepEqual(cnModel.unknownStats, [])
  }

  assert.deepEqual(unmatchedReports, [])
})

const UBER_BOSS_FRAGMENT_FIXTURES = [
  {
    enName: 'Cosmic Fragment',
    twName: '宇宙碎片',
    cnName: '寰宇碎片',
    enLines: ["The Shaper's Realm is level 85", "The Shaper's full power is unleashed in The Shaper's Realm"],
    twLines: ['塑者之界等級為 85', '塑界者的全力在塑者之域爆發'],
    cnLines: ['创世之境为 85 级', '塑界者会在创世之境中释放全部实力'],
    enUsage: "Use four of these in a personal Map Device to open Portals to The Shaper's Realm. Can only be used once.",
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往塑者之界的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往创世之境的时空之门。仅能使用一次。'
  },
  {
    enName: 'Decaying Fragment',
    twName: '腐朽碎片',
    cnName: '枯败碎片',
    enLines: ["The Shaper's Realm is level 85", "The Shaper's and The Elder's full power are unleashed in The Shaper's Realm"],
    twLines: ['塑者之界等級為 85', '塑界者和異界尊師的全力在塑者之域爆發'],
    cnLines: ['创世之境为 85 级', '塑界者和裂界者会在创世之境中释放全部实力'],
    enUsage: "Use four of these in a personal Map Device to open Portals to The Shaper's Realm. Can only be used once.",
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往塑者之界的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往创世之境的时空之门。仅能使用一次。'
  },
  {
    enName: 'Reality Fragment',
    twName: '現實碎片',
    cnName: '现实碎片',
    enLines: ['The Absence of Mercy and Empathy is level 85', "The Maven's full power is unleashed in The Absence of Mercy and Empathy"],
    twLines: ['無悲憫與同情之地等級為 85', '釋界的全力在無悲憫與同情之地爆發'],
    cnLines: ['断情绝境为 85 级', '贤主会在断情绝境中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Absence of Mercy and Empathy. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往無悲憫與同情之地的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往断情绝境的时空之门。仅能使用一次。'
  },
  {
    enName: 'Awakening Fragment',
    twName: '覺醒碎片',
    cnName: '觉醒碎片',
    enLines: ['The Eye of the Storm is level 85', "Sirus' full power is unleashed in The Eye of the Storm"],
    twLines: ['暴風之眼等級為 85', '賽勒斯的全力在暴風之眼爆發'],
    cnLines: ['风暴之眼为 85 级', '希鲁斯会在风暴之眼中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Eye of the Storm. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往暴風之眼的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往风暴之眼的时空之门。仅能使用一次。'
  },
  {
    enName: 'Devouring Fragment',
    twName: '吞噬碎片',
    cnName: '灭界碎片',
    enLines: ['The Absence of Symmetry and Harmony is level 85', "The Eater of Worlds' full power is unleashed in The Absence of Symmetry and Harmony"],
    twLines: ['扭曲不諧之地等級為 85', '吞噬天地的全力在扭曲不諧之地爆發'],
    cnLines: ['无和亦无谐为 85 级', '灭界者会在无和亦无谐中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Absence of Symmetry and Harmony. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往扭曲不諧之地的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往无和亦无谐的时空之门。仅能使用一次。'
  },
  {
    enName: 'Blazing Fragment',
    twName: '熾熱碎片',
    cnName: '焚焰碎片',
    enLines: ['The Absence of Patience and Wisdom is level 85', "The Searing Exarch's full power is unleashed in The Absence of Patience and Wisdom"],
    twLines: ['躁動失智之地等級為 85', '灼烙總督的全力在躁動失智之地之地爆發'],
    cnLines: ['无耐亦无智为 85 级', '焚界者会在无耐亦无智中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Absence of Patience and Wisdom. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往躁動失智之地的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往无耐亦无智的时空之门。仅能使用一次。'
  },
  {
    enName: 'Synthesising Fragment',
    twName: '追憶碎片',
    cnName: '追忆碎片',
    enLines: ['The Cortex is level 85', "Venarius' full power is unleashed in the Cortex"],
    twLines: ['深沉記憶等級為 85', '維那利斯的全力在深沉記憶爆發'],
    cnLines: ['脑层为 85 级', '维纳留斯会在脑层中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Cortex. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往深沉記憶的傳送門。僅可被使用一次。',
    cnUsage: '在地图装置中使用 4 个碎片，可以打开通往脑层的时空之门。仅能使用一次。'
  },
  {
    enName: 'Traumatic Fragment',
    twName: '創傷碎片',
    cnName: '创痛碎片',
    enLines: ['The Moment of Trauma is level 85', "The Incarnation of Fear's full power is unleashed in The Moment of Trauma"],
    twLines: ['創傷時刻的地圖等級為 85', '恐懼化身在此創傷時刻中解放其完整力量'],
    cnLines: ['创伤之时为等级 85 区域', '畏惧化形会在创伤之时中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Moment of Trauma. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往創傷時刻的時空之門。僅可使用一次。',
    cnUsage: '在个人地图装置中使用 4 个碎片，可以打开通往创伤之时的时空之门。仅能使用一次。'
  },
  {
    enName: 'Reverent Fragment',
    twName: '敬畏碎片',
    cnName: '虔敬碎片',
    enLines: ['The Moment of Reverence is level 85', "The Incarnation of Dread's full power is unleashed in The Moment of Reverence"],
    twLines: ['敬畏時刻的地圖等級為 85', '恐慌化身在此敬畏時刻中解放其完整力量'],
    cnLines: ['敬仰之时为等级 85 区域', '惊怖化形会在敬仰之时中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Moment of Reverence. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往敬畏時刻的時空之門。僅可使用一次。',
    cnUsage: '在个人地图装置中使用 4 个碎片，可以打开通往敬仰之时的时空之门。仅能使用一次。'
  },
  {
    enName: 'Lonely Fragment',
    twName: '孤獨碎片',
    cnName: '孤寂碎片',
    enLines: ['The Moment of Loneliness is level 85', "The Incarnation of Neglect's full power is unleashed in The Moment of Loneliness"],
    twLines: ['孤獨時刻的地圖等級為 85', '漠視化身在此敬畏時刻中解放其完整力量'],
    cnLines: ['孤寂之时为等级 85 区域', '漠视化形会在孤寂之时中释放全部实力'],
    enUsage: 'Use four of these in a personal Map Device to open Portals to The Moment of Loneliness. Can only be used once.',
    twUsage: '透過個人地圖裝置來使用四個此道具以開啟通往孤獨時刻的時空之門。僅可使用一次。',
    cnUsage: '在个人地图装置中使用 4 个碎片，可以打开通往孤寂之时的时空之门。仅能使用一次。'
  }
]

test('线上回归 Item 819：全部 10 个官方终极首领碎片（EN/官繁/简中）两行区域等级与全力解放说明均准确过滤', async () => {
  const { service, unmatchedReports } = createIntlService()
  const dict = createLocalizationDictionary(FIXTURE_ENTRIES)

  for (const item of UBER_BOSS_FRAGMENT_FIXTURES) {
    const twClip = [
      '物品種類: 地圖碎片',
      '稀 有 度: 普通',
      item.twName,
      '--------',
      ...item.twLines,
      '--------',
      item.twUsage
    ].join('\n')
    const twModel = service.parse(twClip, { initialSelection: 'none' })
    assert.equal(twModel.identity.type, item.enName, `${item.enName} 官繁识别异常`)
    assert.deepEqual(twModel.unknownStats, [], `${item.enName} 官繁不应产生 unknownStats`)

    const cnClip = [
      '物品类别: 地图碎片',
      '稀 有 度: 普通',
      item.cnName,
      '--------',
      ...item.cnLines,
      '--------',
      item.cnUsage
    ].join('\n')
    const cnModel = service.parse(cnClip, { initialSelection: 'none' })
    assert.equal(cnModel.identity.type, item.enName, `${item.enName} 国服简中识别异常`)
    assert.deepEqual(cnModel.unknownStats, [], `${item.enName} 国服简中不应产生 unknownStats`)

    const enClip = [
      'Item Class: Map Fragments',
      'Rarity: Normal',
      item.enName,
      '--------',
      ...item.enLines,
      '--------',
      item.enUsage
    ].join('\n')
    const enModel = service.parse(enClip, { initialSelection: 'none' })
    assert.equal(enModel.identity.type, item.enName, `${item.enName} 英文识别异常`)
    assert.deepEqual(enModel.unknownStats, [], `${item.enName} 英文不应产生 unknownStats`)
    assert.deepEqual(parseItemInfo(enClip).explicitMods, [], `${item.enName} 英文直接解析不应泄露 explicitMods`)
  }

  // 严格护栏：同区块混入未知/魔改文本时绝不整块误吞
  const mixedForged = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '孤獨碎片',
    '--------',
    '孤獨時刻的地圖等級為 85',
    '魔改頭目掉落額外神聖石'
  ].join('\n')
  const mixedRes = dict.resolve(mixedForged, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.ok(
    Array.isArray(mixedRes.unresolvedModifierLines) && mixedRes.unresolvedModifierLines.includes('魔改頭目掉落額外神聖石'),
    '混入未知行时不应整块误吞'
  )

  // 沙箱规则引擎回归
  const { code } = await bundleAnalysisEngine()
  const sandbox = loadSandboxedAnalysisEngine({ code })
  const sandboxDict = sandbox.createLocalizationDictionary(FIXTURE_ENTRIES)
  const twLonely = [
    '物品種類: 地圖碎片',
    '稀 有 度: 普通',
    '孤獨碎片',
    '--------',
    '孤獨時刻的地圖等級為 85',
    '漠視化身在此敬畏時刻中解放其完整力量',
    '--------',
    '透過個人地圖裝置來使用四個此道具以開啟通往孤獨時刻的時空之門。僅可使用一次。'
  ].join('\n')
  const sandboxRes = sandboxDict.resolve(twLonely, { normalizeStatSigns: true, catalog, allowUnresolvedModifiers: true })
  assert.equal(sandboxRes.unresolvedModifierLines, undefined)
  assert.match(sandboxRes.text, /Lonely Fragment/)
  assert.deepEqual(sandbox.parseItemInfo(twLonely).explicitMods, [])

  assert.deepEqual(unmatchedReports, [])
})

test('真实 ready.json 回归 Item 819：全部 10 个官方终极首领碎片（EN/官繁/简中）零未匹配且零 unknownStats', async (t) => {
  const storageRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'),
    '流放助手/servers/international/localization'
  )
  if (!existsSync(path.join(storageRoot, 'ready.json'))) {
    t.skip(`本机未安装签名 ready.json（${storageRoot}），跳过真实现场校验`)
    return
  }
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKeyFile: path.resolve('electron/assets/localization-public-key.pem')
  })
  const bundle = downloader.load('ready.json')
  const { service, unmatchedReports, searches } = createIntlService(bundle.entries)

  for (const item of UBER_BOSS_FRAGMENT_FIXTURES) {
    for (const [lang, clip] of [
      ['TW', ['物品種類: 地圖碎片', '稀 有 度: 普通', item.twName, '--------', ...item.twLines, '--------', item.twUsage].join('\n')],
      ['CN', ['物品类别: 地图碎片', '稀 有 度: 普通', item.cnName, '--------', ...item.cnLines, '--------', item.cnUsage].join('\n')],
      ['EN', ['Item Class: Map Fragments', 'Rarity: Normal', item.enName, '--------', ...item.enLines, '--------', item.enUsage].join('\n')]
    ]) {
      const { model } = await service.check({ text: clip, league: 'Covens', options: { initialSelection: 'all' } })
      assert.equal(searches.at(-1).type, item.enName)
      assert.deepEqual(searches.at(-1).stats.flatMap(group => group.filters), [])
      assert.equal(model.identity.type, item.enName, `${item.enName} (${lang}) 识别异常`)
      assert.deepEqual(model.unknownStats, [], `${item.enName} (${lang}) 不应产生 unknownStats`)
    }
  }
  assert.equal(searches.length, 30)
  assert.deepEqual(unmatchedReports, [])
})
