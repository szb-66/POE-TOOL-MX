import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { buildOfficialTradeQuery, createPriceCheckModel } from '../electron/modules/priceCheck/query.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))
const intlCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.international.json', import.meta.url), 'utf8'))
const gemLocalizationEntries = JSON.parse(readFileSync(new URL('./fixtures/price-check-gem-entries.json', import.meta.url), 'utf8')).entries

const USER_CN_VAAL_REAP_CLIPBOARD = `物品类别: 技能宝石
稀 有 度: 宝石
赤炼收割
--------
法术, 物理, 效果区域, 持续时间, 瓦尔
等级: 1
消耗: 25 点生命
施放时间: 0.80 秒
暴击几率: 6.00%
伤害效用: 150%
--------
需求:
等级: 28
力量: 42
智慧: 29
--------
召唤一把赤色镰刀横扫选择的区域，对敌人造成物理伤害，并附加持续物理伤害的减益效果。如果有敌人幸存，你获得 1 个赤炼球，它可以同时提高技能的消耗和伤害。玩家最多可以有 5 个赤炼球。
--------
造成 57 - 86 物理伤害
每秒造成 147.2 点基础物理伤害
基础持续时间为 1.00 秒
法术伤害的词缀效果同样套用于持续伤害
基础范围为 2.5 米
若该技能击中敌人且没有敌人被消灭，则获得一个赤炼球
若有敌人被该技能的减益效果影响时被击败，则失去一个赤炼球
每个赤炼球使生命消耗总增 20%
每个赤炼球使造成的伤害总增 15%

品质额外效果：
每个赤炼球使造成的伤害总增 +0(0-5)%
--------
瓦尔：绝命之镰
--------
每次施放所需灵魂: 25
可储存 2 次
阻灵术: 6 秒
施放时间: 0.80 秒
暴击几率: 6.00%
伤害效用: 300%
--------
召唤一把赤色镰刀横扫选择的区域，对敌人造成物理伤害，之后会留下一片沸血区域，持续造成物理伤害。附加持续时间内还会提高赤炼球的上限。
--------
造成 114 - 171 物理伤害
每秒造成 261.6 点基础物理伤害
基础持续时间为 5.00 秒
基础额外效果持续时间 8.00 秒
法术伤害的词缀效果同样套用于持续伤害
技能效果持续时间的加成也作用于此技能的阻灵术效果
沸血的效果延长 4 秒
（离开此区域，地面的效果也会附加于你、友军或敌人）
赤炼球上限提高 +4
获得最大赤炼球上限

品质额外效果：
每个赤炼球使造成的伤害总增 +0(0-5)%
--------
经验值: 1 / 199,345
--------
放入物品插槽以获得此技能。右键点击可从插槽中移除。
--------
已腐化
--------
出售获得通货:非绑定`

function createCnService() {
  const queries = []
  const service = new PriceCheckService({
    catalog: cnCatalog,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      async search(league, query) {
        queries.push({ league, query })
        return { id: 'cn-vaal-test', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, queries }
}

function createIntlService() {
  const queries = []
  const service = new PriceCheckService({
    catalog: intlCatalog,
    manualInputOnly: true,
    auth: { getStatus: () => ({ authenticated: true }) },
    localizationProvider: () => gemLocalizationEntries,
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        queries.push({ league, query })
        return { id: 'intl-vaal-test', total: 0, result: [] }
      },
      async fetch() { return { result: [] } }
    }
  })
  service.runtime.enabled = true
  return { service, queries }
}

test('用户真实国服剪贴板原文（赤炼收割 / 瓦尔：绝命之镰）完整解析、查价与云端 VM 规则包验真', async () => {
  const parsed = parseItemInfo(USER_CN_VAAL_REAP_CLIPBOARD)
  assert.equal(parsed.category, '技能宝石')
  assert.equal(parsed.rarity, '宝石')
  assert.equal(parsed.name, '瓦尔：绝命之镰')
  assert.equal(parsed.vaalBaseSkillName, '赤炼收割')
  assert.equal(parsed.gemLevel, 1)
  assert.equal(parsed.quality, 0)
  assert.equal(parsed.isCorrupted, true)
  assert.equal(parsed.gemVariant, false)

  const { service, queries } = createCnService()
  const result = await service.check({ text: USER_CN_VAAL_REAP_CLIPBOARD, league: 'S31赛季' })
  assert.equal(result.model.identity.type, '瓦尔：绝命之镰')
  assert.equal(result.model.identity.category, 'gem.activegem')
  assert.equal(result.model.identity.discriminator, undefined)
  assert.equal(result.model.item.gemLevel, 1)
  assert.equal(result.model.facts.corrupted, true)
  assert.deepEqual(result.model.stats, [])
  assert.deepEqual(result.model.unknownStats, [])
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query.query.type, '瓦尔：绝命之镰')
  assert.equal(queries[0].query.query.filters.misc_filters.filters.corrupted.option, 'true')

  // 云端 analysisRules VM 沙箱打包端到端验真
  const { code } = await bundleAnalysisEngine()
  const vmEngine = loadSandboxedAnalysisEngine({ code, timeoutMs: 2500, heavyTimeoutMs: 15000 })
  const vmParsed = vmEngine.parseItemInfo(USER_CN_VAAL_REAP_CLIPBOARD)
  const vmModel = vmEngine.createPriceCheckModel(vmParsed, cnCatalog)
  const vmQuery = vmEngine.buildOfficialTradeQuery(vmModel)
  assert.equal(vmModel.identity.type, '瓦尔：绝命之镰')
  assert.equal(vmQuery.query.type, '瓦尔：绝命之镰')

  // 国际服汉化还原链路同步验真（含 VM 沙箱）
  const { service: intlService, queries: intlQueries } = createIntlService()
  const intlResult = await intlService.check({ text: USER_CN_VAAL_REAP_CLIPBOARD, league: 'Covens' })
  assert.equal(intlResult.model.identity.type, 'Vaal Reap')
  assert.equal(intlResult.model.item.gemLevel, 1)
  assert.equal(intlResult.model.facts.corrupted, true)
  assert.equal(intlResult.model.presentation.language, 'cn')
  assert.equal(intlResult.model.presentation.texts['Vaal Reap'], '瓦尔：绝命之镰')
  assert.equal(intlQueries[0].query.query.type, 'Vaal Reap')

  const vmDict = vmEngine.createLocalizationDictionary(gemLocalizationEntries)
  const vmResolved = vmDict.resolve(USER_CN_VAAL_REAP_CLIPBOARD, {
    normalizeStatSigns: true,
    catalog: intlCatalog,
    allowUnresolvedModifiers: true
  })
  const vmIntlModel = vmEngine.createPriceCheckModel(vmEngine.parseItemInfo(vmResolved.text), intlCatalog)
  assert.equal(vmIntlModel.identity.type, 'Vaal Reap')
  assert.equal(vmEngine.buildOfficialTradeQuery(vmIntlModel).query.type, 'Vaal Reap')
})

test('国服瓦尔宝石全角/半角/中点/空格/无冒号/精简剪贴板与基础名不一致场景均精准识别', () => {
  const { service } = createCnService()
  const cases = [
    ['瓦尔：绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔:绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔 : 绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔·绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔．绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔 绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔绝命之镰', '瓦尔：绝命之镰'],
    ['瓦尔：赤炼收割', '瓦尔：绝命之镰'],
    ['瓦尔赤炼收割', '瓦尔：绝命之镰']
  ]
  for (const [vaalLine, expectedType] of cases) {
    const text = USER_CN_VAAL_REAP_CLIPBOARD.replace('\n瓦尔：绝命之镰\n', `\n${vaalLine}\n`)
    const model = service.parse(text)
    assert.equal(model.identity.type, expectedType, `body vaal line "${vaalLine}"`)
    assert.equal(buildOfficialTradeQuery(model).query.type, expectedType)
  }

  // 精简剪贴板（无灵魂消耗段，仅保留瓦尔标签与独立瓦尔技能名段）
  const minimalVaal = `物品类别: 技能宝石
稀 有 度: 宝石
赤炼收割
--------
法术, 物理, 效果区域, 持续时间, 瓦尔
等级: 20
品质: +20% (augmented)
--------
瓦尔：绝命之镰
--------
已腐化`
  const minimalModel = service.parse(minimalVaal)
  assert.equal(minimalModel.identity.type, '瓦尔：绝命之镰')
  assert.equal(minimalModel.item.gemLevel, 20)
  assert.equal(minimalModel.item.quality, 20)

  // 基础名与瓦尔名不同 / 同名双技能瓦尔宝石均不被误查为普通非瓦尔版本
  const mismatchedPairs = [
    ['冰霜净化', '瓦尔：不净之冰', '瓦尔：不净之冰'],
    ['火焰净化', '瓦尔：不净之火', '瓦尔：不净之火'],
    ['闪电净化', '瓦尔：不净之雷', '瓦尔：不净之雷'],
    ['电弧', '瓦尔：电弧', '瓦尔：电弧'],
    ['电弧', '瓦尔电弧', '瓦尔：电弧'],
    ['霸气之击', '瓦尔：霸气之击', '瓦尔：霸气之击']
  ]
  for (const [headerName, vaalLine, expectedType] of mismatchedPairs) {
    const text = `物品类别: 技能宝石
稀 有 度: 宝石
${headerName}
--------
法术, 瓦尔
等级: 20
--------
${vaalLine}
--------
每次施放所需灵魂: 30
可储存 1 次
阻灵术: 4 秒
--------
已腐化`
    const model = service.parse(text)
    assert.equal(model.identity.type, expectedType, `${headerName} / ${vaalLine}`)
  }

  // 全量 53 个国服主动瓦尔宝石（双技能结构）逐一校验
  const cnActiveVaalGems = cnCatalog.items.filter((entry) => entry.category === 'gem' && !entry.discriminator && entry.baseType.startsWith('瓦尔：') && entry.baseType !== '瓦尔：裂隙')
  assert.ok(cnActiveVaalGems.length >= 50)
  for (const entry of cnActiveVaalGems) {
    const text = `物品类别: 技能宝石
稀 有 度: 宝石
${entry.baseType.replace(/^瓦尔：/, '')}
--------
法术, 瓦尔
等级: 20
--------
${entry.baseType}
--------
每次施放所需灵魂: 25
可储存 1 次
阻灵术: 5 秒
--------
已腐化`
    const model = createPriceCheckModel(parseItemInfo(text), cnCatalog)
    assert.equal(model.identity.type, entry.baseType, entry.baseType)
  }
})

test('改造与特拉特斯双技能瓦尔宝石（真实游戏两段格式）在国服与英文/国际服正确带 discriminator', () => {
  const { service: cnService } = createCnService()
  const { service: intlService } = createIntlService()

  // 国服：瓦尔：绝命之镰 (屠戮之赤炼收割) — 完整含“改造”
  const cnTransVaalReap = `物品类别: 技能宝石
稀 有 度: 宝石
屠戮之赤炼收割
--------
法术, 物理, 效果区域, 持续时间, 瓦尔
等级: 20
品质: +20% (augmented)
--------
瓦尔：绝命之镰
--------
每次施放所需灵魂: 25
可储存 2 次
阻灵术: 6 秒
--------
改造
--------
已腐化`
  const cnTransModel = cnService.parse(cnTransVaalReap)
  assert.equal(cnTransModel.identity.type, '瓦尔：绝命之镰')
  assert.equal(cnTransModel.identity.discriminator, 'alt_x')
  assert.deepEqual(buildOfficialTradeQuery(cnTransModel).query.type, {
    option: '瓦尔：绝命之镰',
    discriminator: 'alt_x'
  })

  // 国服：即使精简剪贴板省略了底部“改造”行，也通过 vaalBaseSkillName 命中 alt_x 而非普通瓦尔版
  const cnTransTruncated = cnTransVaalReap.replace('\n--------\n改造', '')
  const cnTransTruncatedModel = cnService.parse(cnTransTruncated)
  assert.equal(cnTransTruncatedModel.identity.type, '瓦尔：绝命之镰')
  assert.equal(cnTransTruncatedModel.identity.discriminator, 'alt_x')

  // 国服：瓦尔：震地 (增幅之地震)（基础名“地震”与瓦尔名“震地”字面不一致）
  const cnTransVaalEq = cnTransVaalReap
    .replace('屠戮之赤炼收割', '增幅之地震')
    .replace('瓦尔：绝命之镰', '瓦尔：震地')
  const cnEqModel = cnService.parse(cnTransVaalEq)
  assert.equal(cnEqModel.identity.type, '瓦尔：震地')
  assert.equal(cnEqModel.identity.discriminator, 'alt_x')

  // 国服：特拉特斯瓦尔宝石（游戏内不含“改造”标记）
  const cnTrarthusVaal = `物品类别: 技能宝石
稀 有 度: 宝石
特拉特斯之灵体投掷
--------
攻击, 投射物, 瓦尔
等级: 20
--------
瓦尔：灵体投掷
--------
每次施放所需灵魂: 20
可储存 1 次
阻灵术: 4 秒
--------
已腐化`
  const cnTrarthusModel = cnService.parse(cnTrarthusVaal)
  assert.equal(cnTrarthusModel.identity.type, '瓦尔：灵体投掷')
  assert.equal(cnTrarthusModel.identity.discriminator, 'alt_y')

  // 英文客户端：Reap / Purity of Ice / Dominating Blow / Transfigured / Trarthus Vaal gems
  const enCases = [
    { header: 'Reap', vaal: 'Vaal Reap', trans: false, expectedType: 'Vaal Reap', expectedDisc: undefined },
    { header: 'Purity of Ice', vaal: 'Vaal Impurity of Ice', trans: false, expectedType: 'Vaal Impurity of Ice', expectedDisc: undefined },
    { header: 'Dominating Blow', vaal: 'Vaal Domination', trans: false, expectedType: 'Vaal Domination', expectedDisc: undefined },
    { header: 'Reap of Butchery', vaal: 'Vaal Reap', trans: true, expectedType: 'Vaal Reap', expectedDisc: 'alt_x' },
    { header: 'Dominating Blow of Inspiring', vaal: 'Vaal Domination', trans: true, expectedType: 'Vaal Domination', expectedDisc: 'alt_x' },
    { header: 'Spectral Throw of Trarthus', vaal: 'Vaal Spectral Throw', trans: false, expectedType: 'Vaal Spectral Throw', expectedDisc: 'alt_y' }
  ]
  for (const item of enCases) {
    const text = `Item Class: Skill Gems
Rarity: Gem
${item.header}
--------
Spell, Vaal
Level: 20
Quality: +20% (augmented)
--------
${item.vaal}
--------
Souls Per Use: 25
Can Store 2 Uses
Soul Gain Prevention: 6 sec
--------${item.trans ? '\nTransfigured\n--------' : ''}
Corrupted`
    const model = intlService.parse(text)
    assert.equal(model.identity.type, item.expectedType, `${item.header} / ${item.vaal}`)
    assert.equal(model.identity.discriminator, item.expectedDisc, `${item.header} / ${item.vaal}`)
    assert.deepEqual(
      buildOfficialTradeQuery(model).query.type,
      item.expectedDisc ? { option: item.expectedType, discriminator: item.expectedDisc } : item.expectedType
    )
  }

  // 国际服简中/繁中汉化双技能改造瓦尔宝石
  const intlCnTrans = intlService.parse(cnTransVaalReap)
  assert.equal(intlCnTrans.identity.type, 'Vaal Reap')
  assert.equal(intlCnTrans.identity.discriminator, 'alt_x')

  const intlTwVaalReap = `物品種類: 技能寶石
稀有度: 寶石
收割
--------
法術, 物理, 範圍效果, 持續時間, 瓦爾
等級: 20
品質: +20% (augmented)
--------
瓦爾．收割
--------
每次施放靈魂消耗: 25
可儲存 2 次
停止獲得靈魂: 6 秒
--------
已汙染`
  const intlTwModel = intlService.parse(intlTwVaalReap)
  assert.equal(intlTwModel.identity.type, 'Vaal Reap')
  assert.equal(intlTwModel.presentation.language, 'tw')
  assert.equal(intlTwModel.presentation.texts['Vaal Reap'], '瓦爾．收割')
})

test('纯单技能瓦尔宝石、瓦尔辅助宝石、普通非瓦尔赤炼收割别名及未知宝石严格护栏', () => {
  const { service: cnService } = createCnService()
  const { service: intlService } = createIntlService()

  // 纯单技能瓦尔宝石（瓦尔：裂隙 / Vaal Breach）不受双技能规则干扰
  const cnVaalBreach = `物品类别: 技能宝石
稀 有 度: 宝石
瓦尔：裂隙
--------
瓦尔, 法术
等级: 1 (最大)
每次施放所需灵魂: 40
可储存 1 次
阻灵术: 10 秒
--------
打开一道裂隙，令你暴露在其中的怪物面前。
--------
已腐化`
  assert.equal(cnService.parse(cnVaalBreach).identity.type, '瓦尔：裂隙')

  const enVaalBreach = `Item Class: Skill Gems
Rarity: Gem
Vaal Breach
--------
Vaal, Spell
Level: 1 (Max)
Souls Per Use: 40
Can Store 1 Use
Soul Gain Prevention: 10 sec
--------
Corrupted`
  assert.equal(intlService.parse(enVaalBreach).identity.type, 'Vaal Breach')

  // 瓦尔辅助宝石（全角/半角括号）
  for (const [name, expected] of [
    ['瓦尔献祭（辅）', '瓦尔献祭（辅）'],
    ['瓦尔献祭(辅)', '瓦尔献祭（辅）'],
    ['瓦尔诱惑（辅）', '瓦尔诱惑（辅）']
  ]) {
    const text = `物品类别: 辅助宝石\n稀 有 度: 宝石\n${name}\n--------\n辅助\n等级: 1`
    assert.equal(cnService.parse(text).identity.type, expected)
  }

  // 普通非瓦尔国服 ActiveSkills vs BaseItemTypes 译名差异受控别名兜底
  for (const [copied, expected] of [
    ['绝命之镰', '绝命之镰'],
    ['赤炼收割', '绝命之镰'],
    ['开掘', '亵渎之矛'],
    ['电殛长枪', '霹雳长枪'],
    ['缚魔电殛', '缚魔电场'],
    ['炽焰战吼', '炼狱战吼'],
    ['洞穿', '放血'],
    ['遥控地雷', '引爆地雷']
  ]) {
    const text = `物品类别: 技能宝石\n稀 有 度: 宝石\n${copied}\n--------\n法术\n等级: 20`
    assert.equal(cnService.parse(text).identity.type, expected, copied)
  }

  // 未知/魔改宝石名严禁通过 endsWith 降级误查为后缀同名宝石
  const moddedArc = '物品类别: 技能宝石\n稀 有 度: 宝石\n魔改电弧\n--------\n法术\n等级: 20'
  assert.equal(cnService.parse(moddedArc).identity.type, '魔改电弧')

  // 国际服汉化模式下未知瓦尔正文名仍触发严格拦截
  const unknownIntlVaal = USER_CN_VAAL_REAP_CLIPBOARD.replace('\n瓦尔：绝命之镰\n', '\n瓦尔：不存在的技能\n')
  assert.throws(
    () => intlService.parse(unknownIntlVaal),
    (error) => error.code === 'LOCALIZATION_UNRESOLVED'
  )
})
