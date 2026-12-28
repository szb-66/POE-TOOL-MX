import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripItemNameDecorations, unwrapPoeRichTextTags } from '../shared/itemNameDecoration.js'
import {
  evaluateCurrencyIdentity,
  evaluateEssenceIdentity,
  extractCopiedItemHeader,
  extractDetectedItemName
} from '../shared/currencyIdentityRules.js'
import { classifyPriceCheckFailure } from '../shared/priceCheckFailure.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { parseItemInfo } from '../electron/modules/item/parser.js'
import { applyCatalogPatch } from '../electron/modules/priceCheck/catalogCore.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query.js'
import {
  captureFreshClipboardText,
  recoverGbkSignedCharMojibake
} from '../electron/modules/priceCheck/clipboardCapture.js'
import { PriceCheckService, extractQuickItemPreview } from '../electron/modules/priceCheck/service.js'
import { evaluatePatchInspection } from '../electron/modules/affixPatch/evaluator.js'
import catalogPatches from '../electron/modules/analysisRules/catalogPatches.json' with { type: 'json' }

const cnCatalog = JSON.parse(readFileSync(new URL('../electron/modules/priceCheck/catalog.json', import.meta.url), 'utf8'))

function encodeGbkSignedCharMojibakeFromBytes(bytes) {
  let out = ''
  for (const byte of bytes) {
    out += byte >= 0x80 ? String.fromCharCode(0xFF00 | byte) : String.fromCharCode(byte)
  }
  return out
}

// =====================================================================
// A-1: shared/itemNameDecoration.js PoE 富文本价格标签拆壳 + evaluator 零误报
// =====================================================================

test('A-1: stripItemNameDecorations 精准拆解易刷及多层嵌套 PoE 富文本价格标签且零误伤', () => {
  assert.equal(stripItemNameDecorations('<efarmLucky>{[♥]神圣石}', { stripFullwidthBrackets: true }), '神圣石')
  assert.equal(stripItemNameDecorations('<efarmVeryLucky>{[升]悲痛之尖啸精华}', { stripFullwidthBrackets: true }), '悲痛之尖啸精华')
  assert.equal(stripItemNameDecorations('<efarmDangerous>{[瓦]忌惮之破空精华}', { stripFullwidthBrackets: true }), '忌惮之破空精华')
  assert.equal(stripItemNameDecorations('卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}', { stripFullwidthBrackets: true }), '卡兰德的魔镜')
  assert.equal(stripItemNameDecorations('神恩之贤主钉<prophecy>{[112c]}', { stripFullwidthBrackets: true }), '神恩之贤主钉')
  assert.equal(stripItemNameDecorations('丝线之贤主钉<cold>{[9.98c]}', { stripFullwidthBrackets: true }), '丝线之贤主钉')

  // 零误伤防线：普通比较符、非富文本括号、空标签与正常物品名不被破坏
  assert.equal(stripItemNameDecorations('地图<16阶', { stripFullwidthBrackets: false }), '地图<16阶')
  assert.equal(stripItemNameDecorations('>10%', { stripFullwidthBrackets: false }), '>10%')
  assert.equal(stripItemNameDecorations('<5%', { stripFullwidthBrackets: false }), '<5%')
  assert.equal(stripItemNameDecorations('普通{物品名}', { stripFullwidthBrackets: false }), '普通{物品名}')
  assert.equal(stripItemNameDecorations('裂隙碎片(夏乌拉)', { stripFullwidthBrackets: true }), '裂隙碎片(夏乌拉)')
  assert.equal(stripItemNameDecorations('猎首【仿品】', { stripFullwidthBrackets: false }), '猎首【仿品】')
  assert.equal(stripItemNameDecorations('<efarmLucky>{}', { stripFullwidthBrackets: true }), '<efarmLucky>{}')
})

test('A-1: evaluatePatchInspection 对纯 PoE 富文本价格标签补丁不再误报 base_name_rewritten，而真实词缀改字仍精准检出', () => {
  const patchedCatalog = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const priceTagOnlyResult = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0',
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyModValues', en: 'Divine Orb', cn: '<efarmLucky>{[♥]神圣石}', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyDuplicate', en: 'Mirror of Kalandra', cn: '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyMapQualityDivinationCards', en: "Maven's Chisel of Divination", cn: '神恩之贤主钉<prophecy>{[112c]}', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog: patchedCatalog })

  assert.equal(priceTagOnlyResult.status, 'ready')
  assert.equal(priceTagOnlyResult.issueFlags.includes('base_name_rewritten'), false)

  // 真正的第三方词缀改字、未闭合畸形标记与不支持词缀头仍正常检出
  const affixRewriteResult = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0',
    colorTags: [],
    headerSamples: [
      { id: 'ModDescriptionLineImplicit', en: 'Implicit Modifier', cn: '<currencyitem>{<size:35>{基底词缀}' },
      { id: 'ModDescriptionLinePrefix', en: 'Prefix Modifier "{0}"', cn: '上级词条 "{0}"' }
    ],
    csdSuspicious: [
      {
        file: 'stat_descriptions.csd',
        statIds: ['chance_%_to_drop_additional_divine_orb'],
        en: '{0}% chance to drop an additional Divine Orb',
        cn: '<White>{{有 {0}% 几率掉落一个额外的<AT1>{{【【【<unmet>{{★★神圣石}}】】】}}}}'
      }
    ],
    csdSamples: [
      { file: 'stat_descriptions.csd', statIds: ['base_maximum_life'], en: '{0:+d} to maximum Life', cn: '自定义改字词缀甲 {0}%' },
      { file: 'stat_descriptions.csd', statIds: ['base_fire_damage_resistance_%'], en: '{0:+d}% to Fire Resistance', cn: '自定义改字词缀乙 {0}%' },
      { file: 'stat_descriptions.csd', statIds: ['base_cold_damage_resistance_%'], en: '{0:+d}% to Cold Resistance', cn: '自定义改字词缀丙 {0}%' },
      { file: 'stat_descriptions.csd', statIds: ['base_lightning_damage_resistance_%'], en: '{0:+d}% to Lightning Resistance', cn: '自定义改字词缀丁 {0}%' },
      { file: 'map_stat_descriptions.csd', statIds: ['map_monsters_reflect_%_elemental_damage'], en: 'Monsters reflect {0}% of Elemental Damage', cn: '自定义改字词缀戊 {0}%' }
    ],
    baseItemSamples: []
  }, { serverMode: 'cn', catalog: patchedCatalog })

  assert.equal(affixRewriteResult.status, 'attention')
  assert.ok(affixRewriteResult.issueFlags.includes('unsupported_header'))
  assert.ok(affixRewriteResult.issueFlags.includes('unstripped_decoration'))
  assert.ok(affixRewriteResult.issueFlags.includes('csd_text_rewritten'))
  assert.ok(affixRewriteResult.issueFlags.includes('raw_markup_leaked'))
})

// =====================================================================
// A-2: catalogPatches.json 补齐 3.30 缺失的 5 项国服通货
// =====================================================================

test('A-2: applyCatalogPatch 合入 catalogPatches.cn 后补齐 5 项 3.30 国服通货且消除 evaluator 误报', () => {
  const missing330Currencies = [
    '起源者的崇高石',
    '折射之雾',
    '秽生增幅石',
    '秽生富豪石',
    '秽生崇高石'
  ]

  const patchedOnce = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const patchedTwice = applyCatalogPatch(patchedOnce, catalogPatches.cn)
  assert.equal(patchedTwice.items.length, patchedOnce.items.length, '重复 applyCatalogPatch 不得产生重复通货条目')

  for (const name of missing330Currencies) {
    const entry = patchedOnce.items.find(item => item.baseType === name && item.unique === false)
    assert.ok(entry, `补丁目录应包含 3.30 国服通货: ${name}`)
    assert.equal(entry.category, 'currency')

    const item = parseItemInfo(`物品类别: 可堆叠通货\n稀 有 度: 通货\n${name}\n--------\n堆叠数量: 1 / 20`)
    const model = createPriceCheckModel(item, patchedOnce)
    assert.equal(model.identity.type, name)
  }

  // 真实线上签名 30a0fd936cc6 样本不再误报 base_name_rewritten
  const evalResult = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0',
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyAddModToRareOriginator', en: "Originator's Exalted Orb", cn: '起源者的崇高石=19.32C', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyAfflictionRerollClusterEnchant', en: 'Refracting Fog', cn: '折射之雾=6.63D', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyMutatedAddModToMagic', en: 'Foulborn Orb of Augmentation', cn: '秽生增幅石=9.67C', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyMutatedUpgradeMagicToRare', en: 'Foulborn Regal Orb', cn: '秽生富豪石=0.9C', kind: 'currency' },
      { itemId: 'Metadata/Items/Currency/CurrencyMutatedAddModToRare', en: 'Foulborn Exalted Orb', cn: '秽生崇高石=0.24D', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog: patchedOnce })

  assert.equal(evalResult.status, 'ready')
  assert.equal(evalResult.issueFlags.includes('base_name_rewritten'), false)
})

// =====================================================================
// B-1: 国服剪贴板 GBK signed-char 0xFF80..0xFFFF 乱码确定性自愈
// =====================================================================

test('B-1: recoverGbkSignedCharMojibake 精准还原全部 5 条真实生产乱码样本及完整物品文本，对中英日文零误伤', () => {
  // 全部 5 条真实线上 runtime_clipboard 样本
  const productionSamples = [
    ['{ \uffb4\uffab\uffc6\uffe6\uffca\ufff4\uffd0\uffd4 }', '{ 传奇属性 }'],
    [
      '{ \uffbb\ufff9\uffb5\uffd7\uffca\ufff4\uffd0\uffd4 \uffa1\uffaa \uffc9\uffcb\uffba\uffa6, \uffce\uffef\uffc0\uffed, \uffb9\uffa5\uffbb\ufff7 }',
      '{ 基底属性 — 伤害, 物理, 攻击 }'
    ],
    ['{ \uffbb\ufff9\uffb5\uffd7\uffb4\uffca\uffd7\uffba }', '{ 基底词缀 }'],
    ['{ \uffc7\uffb0\uffd7\uffba\uffca\ufff4\uffd0\uffd4 "" (\uffb5\uffc8\uffbd\uffd7\uffa3\uffba#) }', '{ 前缀属性 "" (等阶：#) }'],
    [
      '{ \uffbb\ufff9\uffb5\uffd7\uffca\ufff4\uffd0\uffd4 \uffa1\uffaa \uffd4\uffaa\uffcb\uffd8, \uffc9\uffc1\uffb5\uffe7, \uffbf\uffb9\uffd0\uffd4 }',
      '{ 基底属性 — 元素, 闪电, 抗性 }'
    ]
  ]

  for (const [garbled, expected] of productionSamples) {
    assert.equal(recoverGbkSignedCharMojibake(garbled), expected)
  }

  // 完整国服物品文本经 signed-char 扩展后可 100% 还原并成功 parseItemInfo
  // 物品类别: 戒指 / 稀 有 度: 传奇 / 赌神芬多 / 金光戒指 / -------- / { 传奇属性 } / +10 最大生命
  const gbkRingBytes = Buffer.from([
    // 物品类别: 戒指\n
    0xce, 0xef, 0xc6, 0xb7, 0xc0, 0xe0, 0xb1, 0xf0, 0x3a, 0x20, 0xbd, 0xe4, 0xd6, 0xb8, 0x0a,
    // 稀 有 度: 传奇\n
    0xcf, 0xa1, 0x20, 0xd3, 0xd0, 0x20, 0xb6, 0xc8, 0x3a, 0x20, 0xb4, 0xab, 0xc6, 0xe6, 0x0a,
    // 赌神芬多\n
    0xb6, 0xc4, 0xc9, 0xf1, 0xb7, 0xd2, 0xb6, 0xe0, 0x0a,
    // 金光戒指\n
    0xbd, 0xf0, 0xb9, 0xe2, 0xbd, 0xe4, 0xd6, 0xb8, 0x0a,
    // --------\n
    0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x0a,
    // { 传奇属性 }\n
    0x7b, 0x20, 0xb4, 0xab, 0xc6, 0xe6, 0xca, 0xf4, 0xd0, 0xd4, 0x20, 0x7d, 0x0a,
    // +10 最大生命
    0x2b, 0x31, 0x30, 0x20, 0xd7, 0xee, 0xb4, 0xf3, 0xc9, 0xfa, 0xc3, 0xfc
  ])
  const garbledItem = encodeGbkSignedCharMojibakeFromBytes(gbkRingBytes)
  const recovered = recoverGbkSignedCharMojibake(garbledItem)
  assert.ok(recovered.includes('物品类别: 戒指'))
  assert.ok(recovered.includes('稀 有 度: 传奇'))
  assert.ok(recovered.includes('{ 传奇属性 }'))
  const parsed = parseItemInfo(recovered)
  assert.equal(parsed.name, '赌神芬多')
  assert.equal(parsed.baseName, '金光戒指')
  assert.equal(parsed.affixFormatUnsupported, false)

  // 零误伤守卫：正常中文、英文、日文半角片假名（含非 0xFF80 区间与纯 0xFF80..0xFF9F）、短串均原样返回
  const normalCn = '物品类别: 戒指\n稀 有 度: 传奇\n赌神芬多\n金光戒指'
  const normalEn = 'Item Class: Rings\nRarity: Unique\nVentor\'s Gamble\nGold Ring'
  const jpHalfwidthStandard = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄ'
  const jpHalfwidthHighOnly = 'ﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓ'
  const mixedWithHiragana = 'あいうえお\uffb4\uffab\uffc6\uffe6\uffca\ufff4\uffd0\uffd4'
  const shortHigh = '\uffb4\uffab\uffc6\uffe6'

  assert.equal(recoverGbkSignedCharMojibake(normalCn), normalCn)
  assert.equal(recoverGbkSignedCharMojibake(normalEn), normalEn)
  assert.equal(recoverGbkSignedCharMojibake(jpHalfwidthStandard), jpHalfwidthStandard)
  assert.equal(recoverGbkSignedCharMojibake(jpHalfwidthHighOnly), jpHalfwidthHighOnly)
  assert.equal(recoverGbkSignedCharMojibake(mixedWithHiragana), mixedWithHiragana)
  assert.equal(recoverGbkSignedCharMojibake(shortHigh), shortHigh)
})

test('B-1: captureFreshClipboardText 与 PriceCheckService.parse 端到端自动还原乱码并恢复原剪贴板', async () => {
  const gbkCurrencyBytes = Buffer.from([
    // 物品类别: 可堆叠通货\n
    0xce, 0xef, 0xc6, 0xb7, 0xc0, 0xe0, 0xb1, 0xf0, 0x3a, 0x20, 0xbf, 0xc9, 0xb6, 0xd1, 0xb5, 0xfe, 0xcd, 0xa8, 0xbb, 0xf5, 0x0a,
    // 稀 有 度: 通货\n
    0xcf, 0xa1, 0x20, 0xd3, 0xd0, 0x20, 0xb6, 0xc8, 0x3a, 0x20, 0xcd, 0xa8, 0xbb, 0xf5, 0x0a,
    // 神圣石\n--------
    0xc9, 0xf1, 0xca, 0xa5, 0xca, 0xaf, 0x0a, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x2d
  ])
  const garbledCurrency = encodeGbkSignedCharMojibakeFromBytes(gbkCurrencyBytes)

  let clipboardValue = '用户原剪贴板内容'
  const clipboard = {
    readText: () => clipboardValue,
    writeText: (next) => { clipboardValue = next }
  }

  const captured = await captureFreshClipboardText({
    clipboard,
    pollMs: 2,
    timeoutMs: 100,
    sendCopy: async () => {
      clipboardValue = garbledCurrency
    }
  })

  assert.equal(captured, '物品类别: 可堆叠通货\n稀 有 度: 通货\n神圣石\n--------')
  assert.equal(clipboardValue, '用户原剪贴板内容', '还原乱码时必须仍用原始剪贴板内容比对并恢复用户原剪贴板')

  // 手动文本直入 service.parse 也能自愈
  const service = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} }
  })
  const model = service.parse(garbledCurrency)
  assert.equal(model.identity.type, '神圣石')
})

// =====================================================================
// B-2: 后台静默 refreshCatalog 失败降级不污染 PRICE_CHECK_FAILED
// =====================================================================

test('B-2: refreshCatalog 后台静默失败降级不记入 PRICE_CHECK_FAILED，手动刷新及无兜底目录仍正常上报', async () => {
  const telemetryErrors = []
  const failureEvents = []
  let failError = new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '无法连接交易接口：ECONNRESET')

  const service = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    catalogRefresher: async () => { throw failError },
    onTelemetryError: (code) => telemetryErrors.push(code),
    onPriceCheckFailure: (evt) => failureEvents.push(evt)
  })

  // 1) 后台静默刷新失败，但已有内置目录可降级 -> 不计入遥测失败
  await assert.rejects(() => service.refreshCatalog({ source: 'background' }), { code: CHAOS_ERROR_CODES.NETWORK_ERROR })
  assert.equal(telemetryErrors.length, 0)
  assert.equal(failureEvents.length, 0)
  assert.equal(service.catalogStatus.degraded, true)
  assert.match(service.catalogStatus.warning, /继续使用当前目录/)

  // 2) 用户手动刷新失败（默认 source='manual'） -> 正常计入遥测失败
  await assert.rejects(() => service.refreshCatalog(), { code: CHAOS_ERROR_CODES.NETWORK_ERROR })
  assert.deepEqual(telemetryErrors, ['PRICE_CHECK_FAILED'])
  assert.equal(failureEvents.length, 1)
  assert.deepEqual(failureEvents[0], { serverMode: 'cn', stage: 'catalog', reason: 'network_error' })

  // 3) 并发合并场景：先 background、进行中追加 manual -> 失败时必须记入遥测
  let rejectPending
  const pendingRefresherPromise = new Promise((_, reject) => { rejectPending = reject })
  const pendingService = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalogRefresher: () => pendingRefresherPromise,
    onTelemetryError: (code) => telemetryErrors.push(code),
    onPriceCheckFailure: (evt) => failureEvents.push(evt)
  })
  const bgPromise = pendingService.refreshCatalog({ source: 'background' })
  const manualPromise = pendingService.refreshCatalog({ source: 'manual' })
  rejectPending(new Error('国际服 stats 目录不可用：HTTP 403'))
  await assert.rejects(() => Promise.all([bgPromise, manualPromise]), /HTTP 403/)
  assert.equal(telemetryErrors.length, 2)
  assert.deepEqual(failureEvents[1], { serverMode: 'international', stage: 'catalog', reason: 'trade_api_http_error' })

  // 4) 无兜底目录（items 为空）即使 background 失败也必须上报
  const emptyCatalogService = new PriceCheckService({
    catalog: { items: [], stats: [] },
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    catalogRefresher: async () => { throw failError },
    onTelemetryError: (code) => telemetryErrors.push(code),
    onPriceCheckFailure: (evt) => failureEvents.push(evt)
  })
  await assert.rejects(() => emptyCatalogService.refreshCatalog({ source: 'background' }))
  assert.equal(telemetryErrors.length, 3)
  assert.equal(failureEvents.length, 3)
})

// =====================================================================
// B-3: isUnknownBaseTypeError 保留 HTTP status 并精确归类为 query:parse_failed
// =====================================================================

test('B-3: 官方 HTTP 400 Unknown item base type 经 service.check 保留 status 并归类为 query/parse_failed', async () => {
  const failureEvents = []
  const service = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'cn', label: '国服' },
      clearCache() {},
      async search() {
        throw new ChaosRecipeError(
          CHAOS_ERROR_CODES.API_INCOMPATIBLE,
          '国服交易接口返回 HTTP 400：Unknown item base type',
          { status: 400, officialMessage: 'Unknown item base type' }
        )
      }
    },
    onPriceCheckFailure: (evt) => failureEvents.push(evt)
  })
  service.updateRuntime({ enabled: true, league: 'S31赛季' })

  const ringText = '物品类别: 戒指\n稀 有 度: 魔法\n齿轮戒指\n--------\n物品等级: 85\n--------\n+50 最大生命'
  let caught = null
  try {
    await service.check({ text: ringText, league: 'S31赛季', execute: true, queryImmediately: true })
  } catch (error) {
    caught = error
  }

  assert.ok(caught, '应抛出底材不识别错误')
  assert.equal(caught.code, CHAOS_ERROR_CODES.INVALID_REQUEST)
  assert.equal(caught.failureCode, 'UNKNOWN_ITEM_BASE_TYPE')
  assert.equal(caught.details?.status, 400)
  assert.equal(caught.details?.officialMessage, 'Unknown item base type')
  assert.equal(caught.priceCheckFailureStage, 'query')
  assert.equal(caught.priceCheckFailureReason, 'parse_failed')
  assert.deepEqual(failureEvents, [{ serverMode: 'cn', stage: 'query', reason: 'parse_failed' }])

  // 普通官方 HTTP 400/403/500 与 QUERY_TOO_COMPLEX 仍精确归类，不受影响
  assert.deepEqual(
    classifyPriceCheckFailure(
      new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '国际服交易接口返回 HTTP 400：Invalid query', { status: 400, officialMessage: 'Invalid query' }),
      { stage: 'query' }
    ),
    { stage: 'query', reason: 'trade_api_http_error' }
  )
  assert.deepEqual(
    classifyPriceCheckFailure(
      new ChaosRecipeError('ACCESS_DENIED', '交易网站拒绝访问', { status: 403 }),
      { stage: 'query' }
    ),
    { stage: 'query', reason: 'trade_api_http_error' }
  )
  assert.deepEqual(
    classifyPriceCheckFailure(
      new ChaosRecipeError(CHAOS_ERROR_CODES.API_INCOMPATIBLE, '国服交易接口返回 HTTP 502', { status: 502 }),
      { stage: 'query' }
    ),
    { stage: 'query', reason: 'trade_api_http_error' }
  )
  assert.deepEqual(
    classifyPriceCheckFailure(
      new ChaosRecipeError(CHAOS_ERROR_CODES.QUERY_TOO_COMPLEX, '查询条件过多', { status: 400, officialMessage: 'Query is too complex' }),
      { stage: 'query' }
    ),
    { stage: 'query', reason: 'query_too_complex' }
  )
})

// =====================================================================
// 红队盲审闭环：P1-1 / P2-1 / P2-2
// =====================================================================

test('P1-1: unwrapPoeRichTextTags 保护含冒号富文本价格标签不被通货/精华头部过滤误丢弃', () => {
  assert.equal(unwrapPoeRichTextTags('卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}'), '卡兰德的魔镜[2140d]')

  const altClipboard = '物品类别: 可堆叠通货\n稀 有 度: 通货\n改造石<fire>{<gradient:rare>{[0.05c]}}\n--------\n堆叠数量: 20 / 20'
  const essenceClipboard = '物品类别: 可堆叠通货\n稀 有 度: 通货\n悲痛之尖啸精华<fire>{<gradient:rare>{[5c]}}\n--------\n堆叠数量: 5 / 9'
  const mirrorHeaders = extractCopiedItemHeader('物品类别: 可堆叠通货\n稀 有 度: 通货\n卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}\n--------')

  assert.equal(extractDetectedItemName(mirrorHeaders), '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}')

  const altEval = evaluateCurrencyIdentity(altClipboard, {
    currency: 'alteration',
    expectedNames: ['改造石', 'Orb of Alteration']
  })
  assert.equal(altEval.matched, true)
  assert.equal(altEval.normalizedName, '改造石')
  assert.equal(altEval.stackSize, 20)

  const essenceEval = evaluateEssenceIdentity(essenceClipboard, {
    expectedName: '悲痛之尖啸精华'
  })
  assert.equal(essenceEval.matched, true)
  assert.equal(essenceEval.normalizedName, '悲痛之尖啸精华')
  assert.equal(essenceEval.stackSize, 5)
})

test('P2-1: evaluatePatchInspection 优先委托 analysisRules.call(stripItemNameDecorations) 且异常时安全回退静态实现', () => {
  const patchedCatalog = applyCatalogPatch(cnCatalog, catalogPatches.cn)
  const stripCalls = []
  const customRules = {
    call(name, ...args) {
      if (name === 'stripItemNameDecorations') {
        stripCalls.push(args[0])
        return '神圣石'
      }
      if (name === 'parseItemInfo') return parseItemInfo(...args)
      return { match: null, candidates: [] }
    }
  }

  const delegatedResult = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0',
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyModValues', en: 'Divine Orb', cn: '自定义云端新补丁壳{神圣石}', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog: patchedCatalog, analysisRules: customRules })

  assert.deepEqual(stripCalls, ['自定义云端新补丁壳{神圣石}'])
  assert.equal(delegatedResult.status, 'ready')
  assert.equal(delegatedResult.issueFlags.includes('base_name_rewritten'), false)

  // 若旧版规则对象未导出 stripItemNameDecorations（抛出错误），安全回退静态 stripItemNameDecorations
  const fallbackRules = {
    call(name, ...args) {
      if (name === 'stripItemNameDecorations') throw new Error('missing optional export')
      if (name === 'parseItemInfo') return parseItemInfo(...args)
      return { match: null, candidates: [] }
    }
  }
  const fallbackResult = evaluatePatchInspection({
    clientKind: 'wegame_cn',
    gameVersion: '3.30.0',
    colorTags: [],
    headerSamples: [],
    csdSuspicious: [],
    csdSamples: [],
    baseItemSamples: [
      { itemId: 'Metadata/Items/Currency/CurrencyModValues', en: 'Divine Orb', cn: '<efarmLucky>{[♥]神圣石}', kind: 'currency' }
    ]
  }, { serverMode: 'cn', catalog: patchedCatalog, analysisRules: fallbackRules })
  assert.equal(fallbackResult.status, 'ready')
  assert.equal(fallbackResult.issueFlags.includes('base_name_rewritten'), false)
})

test('P2-2: extractQuickItemPreview 先拆 PoE 富文本壳再判断键值元数据行，不将 <gradient:rare> 误判为元数据', () => {
  const mirrorClipboard = [
    '物品类别: 可堆叠通货',
    '稀 有 度: 通货',
    '卡兰德的魔镜<fire>{<gradient:rare>{[2140d]}}',
    '--------',
    '堆叠数量: 1 / 10'
  ].join('\n')

  const preview = extractQuickItemPreview(mirrorClipboard)
  assert.ok(preview)
  assert.equal(preview.title, '卡兰德的魔镜[2140d]')
  assert.equal(preview.itemClass, '可堆叠通货')
  assert.equal(preview.rarity, '通货')

  // 普通非物品名键值元数据行仍正常跳过
  const normalClipboard = [
    '物品类别: 戒指',
    '稀 有 度: 传奇',
    '赌神芬多',
    '金光戒指',
    '--------',
    '物品等级: 85'
  ].join('\n')
  const normalPreview = extractQuickItemPreview(normalClipboard)
  assert.equal(normalPreview.title, '赌神芬多')
  assert.equal(normalPreview.subtitle, '金光戒指')
})
