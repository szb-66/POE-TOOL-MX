import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLocalizationDictionary, visibleText } from '../electron/modules/localization/text.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const hash = (text) => createHash('sha256').update(String(text)).digest('hex')
const catalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url)))

const dat = (table, id, field, en, cn, tw = '') => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: hash(en)
})

const stat = (id, en, cn, tw, variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field: 'variant:0',
  en,
  cn,
  tw,
  sourceHash: hash(en),
  stats: { ids: [id], variants }
})

const FLAVOUR_HINT_FIXTURE_ENTRIES = [
  dat('words', 'UniqueNameEshsMirror', 'Text', "Esh's Mirror", '艾许之镜', '艾許之鏡'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Shields/ShieldInt15', 'Name', 'Vaal Spirit Shield', '瓦尔魔盾', '瓦爾魔盾'),
  dat('words', 'UniqueNameVoiceOfTheStorm', 'Text', 'Voice of the Storm', '风暴之声', '風暴之聲'),
  dat('baseitemtypes', 'Metadata/Items/Amulets/Amulet7', 'Name', 'Lapis Amulet', '海玉护身符', '海玉護身符'),
  dat('words', 'UniqueNameStampede', 'Text', 'The Stampede', '惊惧之靴', '驚懼之靴'),
  dat('words', 'UniqueNameReplicaStampede', 'Text', 'Replica Stampede', '惊惧之靴【仿品】', '贗品．驚懼之靴'),
  dat('baseitemtypes', 'Metadata/Items/Armours/Boots/BootsDexInt8', 'Name', "Assassin's Boots", '暗影之靴', '暗影之靴'),
  dat('clientstrings', 'ItemDisplayShieldBlockChance', 'Text', 'Chance to Block', '格挡几率', '格擋率'),
  dat('clientstrings', 'ItemDisplayArmourEnergyShield', 'Text', 'Energy Shield', '能量护盾', '能量護盾'),
  dat('clientstrings', 'LeaguestoneTabLevelTooHighNote', 'Text', '<legacy>{{{0} level is too high to be applied to this area.}}', '<古藏>{{{0} 等级太高，无法使用到该地图}}', '<不朽>  {0} 等級過高，無法使用於此地圖。'),
  dat(
    'flavourtext',
    'UniqueShieldInt8',
    'Text',
    'She looked upon her reflection\r\nand trembled, and shook,\r\nuntil she was not what she saw.',
    '面对自己的倒影\r\n她颤抖、摇曳，\r\n直至眼中的她不再是自己。',
    '面對自己的倒影\r\n她顫抖、搖曳，\r\n直至眼中的她不再是自己。\r\n\r\n<default>{此物品能夠透過艾許的祝福改造}'
  ),
  dat(
    'flavourtext',
    'UniqueAmulet41',
    'Text',
    'When she of many mouths spoke,\r\nwe bowed in awe and were crushed.',
    '当她，那万千之口言说时，\r\n众人躬敬，身躯崩摧。',
    '逢伊開口，\r\n眾人躬敬，\r\n慘遭毀滅。\r\n\r\n<default>{此物品能夠透過艾許的祝福改造}'
  ),
  dat(
    'flavourtext',
    'UniqueAmulet6',
    'Text',
    'Never blinking, always watching.',
    '永不眨眼，凝视不休。',
    '永不眨眼，凝視不休。\r\n\r\n<default>{此物品能夠透過夏烏拉的祝福改造}'
  ),
  dat(
    'flavourtext',
    'UniqueBootsStr6',
    'Text',
    'We move to be closer to her, but the distance yet grows.',
    '我们越是靠近她，她离的愈发遥远。',
    '我們越是靠近她，\r\n她離的距離越遠。\r\n\r\n<default>{此物品能夠透過烏爾尼多的祝福改造}'
  ),
  dat(
    'flavourtext',
    'UniqueBootsDexInt10',
    'Text',
    'Relentlessness. Nothing more, nothing less.\r\n\r\n<default>{This item can be anointed by Cassia}',
    '坚定不移，不偏不倚。\r\n\r\n<default>{卡西娅修女可以为该物品涂膏}',
    '冷酷無情。不多也不少。\r\n\r\n<default> {此物品可被卡西亞抹油}'
  ),
  dat(
    'flavourtext',
    'UniqueBootsDexInt10x',
    'Text',
    '"Suppression troop seven, the \'Glowering Faithful,\' managed to fell the escaping\r\ntest subject by timing their arrows between his explosive dashes."\r\n\r\n<default>{This item can be anointed by Cassia}',
    '“七号镇压部队‘瞪眼忠臣’在逃跑的实验对象射箭的空当，冲锋过去将其击倒。”\r\n\r\n<default>{该物品可以被卡西娅涂膏}',
    '“壓制部隊七，“發光的信徒”通過將\r\n他們的箭頭劃在他的爆炸破折號之間，成功地擊落了逃脫的測試對象。”\r\n\r\n<default> {此物品可被卡西亞抹油}'
  ),
  dat(
    'flavourtext',
    'UniqueRing53a',
    'Text',
    'Fleeing the destruction set upon her home,\r\nthe Clayshaper sought safety in the clouds of ash above.\r\n\r\n<default>{This item can be combined with a Meadow and Valley ring at a Vendor.}',
    '逃离遭到毁灭的家园之后，\r\n塑泥者在灰烬笼罩的天空下寻求庇护。\r\n\r\n<default>{这个物品能够在商贩处用草原和山谷戒指融铸。}',
    '逃離她家的破壞，\r\n塑泥者在上面的灰雲中尋求安全。\r\n\r\n<default>{此物品可以在商人那與草原和峽谷戒指合成。}'
  ),
  dat(
    'flavourtext',
    'UniqueRing53b',
    'Text',
    'When the earth beneath them shattered,\r\nthe survivors climbed the peak to escape the flood.\r\n\r\n<default>{This item can be combined with a Mountain and Valley ring at a Vendor.}',
    '当脚下的大地崩裂，\r\n幸存者攀上山峰以逃离洪水。\r\n\r\n<default>{这个物品能够在商贩处用草原和山谷戒指融铸。}',
    '當腳下的大地崩裂，\r\n倖存者攀上山峰以逃離洪水。\r\n\r\n<default>{此物品可以在商人那與山巒和峽谷戒指合成。}'
  ),
  dat(
    'flavourtext',
    'UniqueHelmetInt21',
    'Text',
    'The young Napuatzi was tossed into the pit,\r\nan unwilling sacrifice, but her blood was rejected.\r\nShe emerged from the pit reborn.\r\nA leader. A conqueror. A viper.',
    '年轻的纳普阿兹被丢入坑中，\r\n成为非自愿的祭品，但她的鲜血被拒绝了。\r\n她从坑中重生。\r\n一位领袖。一位征服者。一条毒蛇。',
    '年輕的納普阿茲被丟入坑中，這是場非自願的獻祭，\r\n但她的鮮血被拒絕。\r\n\r\n她從坑中復活並重生。\r\n一個領袖。一個征服者。一隻毒蛇。'
  ),
  stat('additional_intelligence', '+{0} to Intelligence', '+{0} 智慧', '+{0} 智慧'),
  stat('base_maximum_life', '+{0} to maximum Life', '+{0} 最大生命', '+{0} 最大生命'),
  stat('local_energy_shield_+%', '{0}% increased Energy Shield', '该装备的能量护盾提高 {0}%', '增加 {0}% 能量護盾'),
  stat('base_lightning_damage_resistance_%', '+{0}% to Lightning Resistance', '+{0}% 闪电抗性', '+{0}% 閃電抗性')
]

function createIntlFixture(entries) {
  const requests = []
  const unmatchedReports = []
  const service = new PriceCheckService({
    catalog,
    localizationProvider: () => entries,
    auth: { getStatus: () => ({ authenticated: true }) },
    errorDiagnostics: {
      recordUnmatchedCnLines(payload) {
        unmatchedReports.push(payload)
      }
    },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        requests.push({ league, query })
        return { id: 'flavour-hint-test', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, requests, unmatchedReports }
}

test('线上回归 unmatched_cn_line (UniqueShieldInt8)：繁中盾牌「此物品能夠透過艾許的祝福改造」全布局零误报且查价请求与英文完全一致', async () => {
  const makeTwShield = (flavourBlock, detailed = true) => [
    '物品種類: 盾牌',
    '稀 有 度: 傳奇',
    '艾許之鏡',
    '瓦爾魔盾',
    '--------',
    '格擋率: 25%',
    '能量護盾: 374 (augmented)',
    '--------',
    '物品等級: 84',
    '--------',
    ...(detailed
      ? [
          '{ 傳奇詞綴 — 屬性 }',
          '+23(20-30) 智慧',
          '{ 傳奇詞綴 — 生命 }',
          '+59(40-70) 最大生命',
          '{ 傳奇詞綴 — 防禦, 能量護盾 }',
          '增加 190(170-230)% 能量護盾',
          '{ 傳奇詞綴 — 元素, 閃電, 抗性 }',
          '+40(35-40)% 閃電抗性'
        ]
      : [
          '+23 智慧',
          '+59 最大生命',
          '增加 190% 能量護盾',
          '+40% 閃電抗性'
        ]),
    '--------',
    flavourBlock
  ].join('\n')

  const enShield = [
    'Item Class: Shields',
    'Rarity: Unique',
    "Esh's Mirror",
    'Vaal Spirit Shield',
    '--------',
    'Chance to Block: 25%',
    'Energy Shield: 374 (augmented)',
    '--------',
    'Item Level: 84',
    '--------',
    '{ Unique Modifier — Attribute }',
    '+23(20-30) to Intelligence',
    '{ Unique Modifier — Life }',
    '+59(40-70) to maximum Life',
    '{ Unique Modifier — Defences, Energy Shield }',
    '190(170-230)% increased Energy Shield',
    '{ Unique Modifier — Elemental, Lightning, Resistance }',
    '+40(35-40)% to Lightning Resistance',
    '--------',
    'She looked upon her reflection',
    'and trembled, and shook,',
    'until she was not what she saw.'
  ].join('\n')

  const enFixture = createIntlFixture(FLAVOUR_HINT_FIXTURE_ENTRIES)
  await enFixture.service.check({ text: enShield, league: 'Covens', options: { initialSelection: 'all' } })

  const layouts = [
    // 空行分隔（flavourtext.datc64 原始结构）
    '面對自己的倒影\n她顫抖、搖曳，\n直至眼中的她不再是自己。\n\n此物品能夠透過艾許的祝福改造',
    // 分隔线独立成段
    '面對自己的倒影\n她顫抖、搖曳，\n直至眼中的她不再是自己。\n--------\n此物品能夠透過艾許的祝福改造',
    // 空行被折叠为单换行
    '面對自己的倒影\n她顫抖、搖曳，\n直至眼中的她不再是自己。\n此物品能夠透過艾許的祝福改造',
    // OpenCC 简繁归一化形式自动兼容（透過 -> 透过）
    '面对自己的倒影\n她颤抖、摇曳，\n直至眼中的她不再是自己。\n\n此物品能够透过艾许的祝福改造'
  ]

  for (const layout of layouts) {
    const detailedFixture = createIntlFixture(FLAVOUR_HINT_FIXTURE_ENTRIES)
    const detailedRes = await detailedFixture.service.check({
      text: makeTwShield(layout, true),
      league: 'Covens',
      options: { initialSelection: 'all' }
    })
    assert.equal(detailedRes.model.identity.name, "Esh's Mirror")
    assert.equal(detailedRes.model.identity.type, 'Vaal Spirit Shield')
    assert.deepEqual(detailedRes.model.unknownStats, [])
    assert.deepEqual(detailedFixture.unmatchedReports, [])
    assert.deepEqual(detailedFixture.requests[0].query, enFixture.requests[0].query)

    const plainFixture = createIntlFixture(FLAVOUR_HINT_FIXTURE_ENTRIES)
    const plainRes = await plainFixture.service.check({
      text: makeTwShield(layout, false),
      league: 'Covens',
      options: { initialSelection: 'all' }
    })
    assert.ok(
      plainRes.model.unknownStats.every(statItem => !/祝福改造|Blessing/.test(`${statItem.text} ${statItem.displayText || ''}`)),
      `plain Ctrl+C should not keep Blessing hint in unknownStats: ${JSON.stringify(plainRes.model.unknownStats)}`
    )
    assert.deepEqual(plainFixture.unmatchedReports, [])
  }
})

test('同家族裂隙祝福、凋落涂膏（含 <default> { 空格变体）、商人合成戒指与多段落风味文本全通过且零歧义', () => {
  const dict = createLocalizationDictionary(FLAVOUR_HINT_FIXTURE_ENTRIES)
  const wrap = (body) => [
    'Item Class: Shields',
    'Rarity: Unique',
    "Esh's Mirror",
    'Vaal Spirit Shield',
    '--------',
    'Item Level: 84',
    '--------',
    '+23 to Intelligence',
    '--------',
    body
  ].join('\n')

  // 1) 繁中行数与简/英不同且用词不同的裂隙传奇（UniqueAmulet41 / UniqueBootsStr6 / UniqueAmulet6）
  for (const body of [
    '逢伊開口，\n眾人躬敬，\n慘遭毀滅。\n\n此物品能夠透過艾許的祝福改造',
    '逢伊開口，\n眾人躬敬，\n慘遭毀滅。\n--------\n此物品能夠透過艾許的祝福改造',
    '我們越是靠近她，\n她離的距離越遠。\n\n此物品能夠透過烏爾尼多的祝福改造',
    '永不眨眼，凝視不休。\n\n此物品能夠透過夏烏拉的祝福改造'
  ]) {
    const res = dict.resolve(wrap(body), { allowUnresolvedModifiers: true })
    assert.equal(res.unresolvedModifierLines, undefined, `expected resolved for:\n${body}`)
    assert.equal(res.ambiguousLines, undefined)
  }

  // 2) 凋落涂膏：TW `<default> {此物品可被卡西亞抹油}`（带空格）与 CN `UniqueBootsDexInt10x`（3 行 vs EN 4 行）
  for (const body of [
    '冷酷無情。不多也不少。\n\n此物品可被卡西亞抹油',
    '冷酷無情。不多也不少。\n--------\n此物品可被卡西亞抹油',
    '“七号镇压部队‘瞪眼忠臣’在逃跑的实验对象射箭的空当，冲锋过去将其击倒。”\n\n该物品可以被卡西娅涂膏',
    '“七号镇压部队‘瞪眼忠臣’在逃跑的实验对象射箭的空当，冲锋过去将其击倒。”\n--------\n该物品可以被卡西娅涂膏'
  ]) {
    const res = dict.resolve(wrap(body), { allowUnresolvedModifiers: true })
    assert.equal(res.unresolvedModifierLines, undefined, `expected resolved for:\n${body}`)
    assert.equal(res.ambiguousLines, undefined)
  }

  // 3) 商人合成戒指：CN 复用同一文案于不同英文组合时不得触发歧义
  for (const body of [
    '逃离遭到毁灭的家园之后，\n塑泥者在灰烬笼罩的天空下寻求庇护。\n\n这个物品能够在商贩处用草原和山谷戒指融铸。',
    '逃离遭到毁灭的家园之后，\n塑泥者在灰烬笼罩的天空下寻求庇护。\n--------\n这个物品能够在商贩处用草原和山谷戒指融铸。',
    '逃離她家的破壞，\n塑泥者在上面的灰雲中尋求安全。\n\n此物品可以在商人那與草原和峽谷戒指合成。'
  ]) {
    const res = dict.resolve(wrap(body), { allowUnresolvedModifiers: true })
    assert.equal(res.unresolvedModifierLines, undefined, `expected resolved for:\n${body}`)
    assert.equal(res.ambiguousLines, undefined)
  }

  // 4) 无 <default> 标签但带内部空行的多段落叙事风味文本（UniqueHelmetInt21）
  const multiParaRes = dict.resolve(
    wrap('年輕的納普阿茲被丟入坑中，這是場非自願的獻祭，\n但她的鮮血被拒絕。\n\n她從坑中復活並重生。\n一個領袖。一個征服者。一隻毒蛇。'),
    { allowUnresolvedModifiers: true }
  )
  assert.equal(multiParaRes.unresolvedModifierLines, undefined)
  assert.ok(multiParaRes.text.includes('The young Napuatzi was tossed into the pit,'))
})

test('反向安全护栏：占位符 {0} 不被误剥离、未收录未知行仍上报、普通 Ctrl+C 忽略升级/涂膏/合成提示行但保留真实词缀', async () => {
  // 1) `<tag>  {0}` 数值占位符绝不被 displayText 误拆
  assert.equal(
    visibleText('<不朽>  {0} 等級過高，無法使用於此地圖。'),
    '<不朽> {0} 等級過高，無法使用於此地圖。'
  )
  assert.equal(visibleText('<default> {此物品可被卡西亞抹油}'), '此物品可被卡西亞抹油')

  // 2) 未收录的伪造改造提示或真实未知词缀必须继续进入 unknownStats 与 unmatched_cn_line
  const itemWithUnknowns = [
    '物品種類: 盾牌',
    '稀 有 度: 傳奇',
    '艾許之鏡',
    '瓦爾魔盾',
    '--------',
    '物品等級: 84',
    '--------',
    '{ 傳奇詞綴 — 屬性 }',
    '+23(20-30) 智慧',
    '{ 傳奇詞綴 }',
    '此物品能夠透過未知神明改造並增加 20% 傷害',
    '--------',
    '面對自己的倒影',
    '她顫抖、搖曳，',
    '直至眼中的她不再是自己。',
    '',
    '此物品能夠透過艾許的祝福改造'
  ].join('\n')
  const fixture = createIntlFixture(FLAVOUR_HINT_FIXTURE_ENTRIES)
  const res = await fixture.service.check({ text: itemWithUnknowns, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(res.model.unknownStats.length, 1)
  assert.equal(fixture.unmatchedReports.length, 1)
  assert.deepEqual(fixture.unmatchedReports[0].lines, ['此物品能夠透過未知神明改造並增加 20% 傷害'])

  // 3) parseItemInfo（普通 Ctrl+C）忽略英/简/繁升级/涂膏/商人合成提示行，同时保留真实显式词缀
  const parsedPlainEn = parseItemInfo([
    'Item Class: Shields',
    'Rarity: Unique',
    "Esh's Mirror",
    'Vaal Spirit Shield',
    '--------',
    'Item Level: 84',
    '--------',
    '+23 to Intelligence',
    '--------',
    'This item can be transformed with a Blessing of Esh',
    'This item can be anointed by Cassia',
    'This item can be combined with a Meadow and Valley ring at a Vendor.'
  ].join('\n'))
  assert.deepEqual(parsedPlainEn.explicitMods, ['+23 to Intelligence'])
})

test('analysisRules 云端规则沙箱同步生效：打包后的 VM 引擎零误报还原繁中盾牌与凋落涂膏提示', async () => {
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const dict = vmEngine.createLocalizationDictionary(FLAVOUR_HINT_FIXTURE_ENTRIES)
  const shield = [
    '物品種類: 盾牌',
    '稀 有 度: 傳奇',
    '艾許之鏡',
    '瓦爾魔盾',
    '--------',
    '物品等級: 84',
    '--------',
    '+23 智慧',
    '--------',
    '面對自己的倒影',
    '她顫抖、搖曳，',
    '直至眼中的她不再是自己。',
    '',
    '此物品能夠透過艾許的祝福改造'
  ].join('\n')
  const resolved = dict.resolve(shield, { allowUnresolvedModifiers: true })
  assert.equal(resolved.unresolvedModifierLines, undefined)
  assert.ok(resolved.text.includes('She looked upon her reflection'))
  assert.ok(!resolved.text.includes('祝福改造'))
})

test('真实签名 3.30.0f ready.json 全量回归：34 条 <default> 提示与 45 条多段落 flavourtext 全布局零未匹配', (t) => {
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
  const dict = createLocalizationDictionary(bundle.entries)
  const flavours = bundle.entries.filter(e => e.kind === 'dat' && /flavourtext/i.test(e.table))

  const wrap = (raw) => [
    'Item Class: Shields',
    'Rarity: Unique',
    "Esh's Mirror",
    'Vaal Spirit Shield',
    '--------',
    'Item Level: 84',
    '--------',
    raw
  ].join('\n')

  const defaultEntries = flavours.filter(e => /<default>[ \t]*\{/i.test(`${e.en || ''} ${e.cn || ''} ${e.tw || ''}`))
  assert.ok(defaultEntries.length >= 34)
  for (const entry of defaultEntries) {
    for (const loc of ['tw', 'cn']) {
      const vis = visibleText(entry[loc] || '')
      if (!vis || !/[\u3400-\u9fff]/.test(vis)) continue
      for (const variant of [vis, vis.replace(/\n{2,}/g, '\n--------\n'), vis.replace(/\n{2,}/g, '\n')]) {
        const res = dict.resolve(wrap(variant), { allowUnresolvedModifiers: true })
        assert.equal(res.unresolvedModifierLines, undefined, `${entry.id} (${loc}) unresolved: ${JSON.stringify(res.unresolvedModifierLines)}`)
      }
    }
  }

  const multiParaEntries = flavours.filter(e => /\n\s*\n/.test(visibleText(e.en)) || /\n\s*\n/.test(visibleText(e.cn)) || /\n\s*\n/.test(visibleText(e.tw)))
  assert.ok(multiParaEntries.length >= 45)
  for (const entry of multiParaEntries) {
    for (const loc of ['tw', 'cn']) {
      const vis = visibleText(entry[loc] || '')
      if (!vis || !/[\u3400-\u9fff]/.test(vis)) continue
      const res = dict.resolve(wrap(vis), { allowUnresolvedModifiers: true })
      assert.equal(res.unresolvedModifierLines, undefined, `${entry.id} (${loc}) multi-para unresolved: ${JSON.stringify(res.unresolvedModifierLines)}`)
    }
  }
})

test('LocalizationHelper Program.cs 索引路径表 InvalidDataException 归类为 bundle_format_invalid（避免落入 data_invalid 兜底）', () => {
  const source = readFileSync(path.resolve('electron/native/localization-helper/Program.cs'), 'utf8')
  assert.ok(source.includes('msg.StartsWith("Parsing path failed", StringComparison.Ordinal)'))
  assert.ok(source.includes('msg == "Negative path prefix reference"'))
  assert.ok(source.includes('msg == "Reconstructed directory path exceeds supported limits"'))
  assert.ok(source.includes('new InvalidDataException("Parsing path failed for 12 files")'))
  assert.ok(source.includes('new InvalidDataException("Negative path prefix reference")'))
  assert.ok(source.includes('new InvalidDataException("Reconstructed directory path exceeds supported limits")'))
})
