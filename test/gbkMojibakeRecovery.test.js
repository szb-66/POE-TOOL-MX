import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decodeGbkBytesStrict,
  isIrreversibleClipboardMojibake,
  recoverGbkSignedCharMojibake
} from '../shared/gbkMojibake.js'
import { extractQuickItemPreview, PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { evaluateCurrencyIdentity } from '../shared/currencyIdentityRules.js'
import { parseItemInfo, isMercenaryWarrantText } from '../electron/modules/item/parser.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { parseItemInfo as parseFrontendItemInfo } from '../src/utils/clipboard.js'
import { createPriceCheckModel } from '../electron/modules/priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../electron/modules/priceCheck/query/tradeQuery.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const cnCatalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'electron', 'modules', 'priceCheck', 'catalog.json'), 'utf8')
)

// 工单 FB-20261227-792FE155 真实脱敏样本（国服 WeGame 客户端 GBK signed-char -> 0xFF80..0xFFFF 乱码）
const TICKET_792FE155_GARBLED = [
  '\uFFCE\uFFEF\uFFC6\uFFB7\uFFC0\uFFE0\uFFB1\uFFF0: \uFFC4\uFFDA\uFFD4\uFFE0',
  '\uFFCD\uFFB5\uFFC1\uFFD4\uFFD5\uFFDF\uFFD6\uFFAE\uFFCD\uFFC8',
  '--------',
  '\uFFCF\uFFC2\uFFD6\uFFAB',
  '--------',
  '\uFFD0\uFFE8\uFFC7\uFFF3:',
  '\uFFB5\uFFC8\uFFBC\uFFB6: 54',
  '--------',
  '\uFFCE\uFFEF\uFFC6\uFFB7\uFFB5\uFFC8\uFFBC\uFFB6: 83',
  '--------',
  '{ \uFFBB\uFFF9\uFFB5\uFFD7\uFFCA\uFFF4\uFFD0\uFFD4 }',
  '\uFFB1\uFFBB\uFFB6\uFFAF\uFFCE\uFFEF\uFFBB\uFFF7\uFFD6\uFFD0\uFFCA\uFFB1\uFFB3\uFFD0\uFFCA\uFFDC -41(-50--40) \uFFCE\uFFEF\uFFC0\uFFED\uFFC9\uFFCB\uFFBA\uFFA6',
  '--------',
  '\uFFBD\uFFAB\uFFB4\uFFCB\uFFCE\uFFEF\uFFB4\uFFF8\uFFB5\uFFBD\uFFB3\uFFC7\uFFD5\uFFF2\uFFBB\uFFF2\uFFB2\uFFD8\uFFC9\uFFED\uFFB4\uFFA6\uFFB5\uFFC4\uFFC1\uFFF8\uFFCC\uFFF5\uFFC8\uFFCB\uFFB4\uFFA6\uFFBD\uFFF8\uFFD0\uFFD0\uFFB8\uFFBD\uFFD7\uFFC5\uFFA1\uFFA3',
  '--------',
  '\uFFB3\uFFF6\uFFCA\uFFDB\uFFBB\uFFF1\uFFB5\uFFC3\uFFCD\uFFA8\uFFBB\uFFF5:\uFFB7\uFFC7\uFFB0\uFFF3\uFFB6\uFFA8'
].join('\n')

const TICKET_792FE155_EXPECTED = [
  '物品类别: 内脏',
  '偷猎者之腿',
  '--------',
  '下肢',
  '--------',
  '需求:',
  '等级: 54',
  '--------',
  '物品等级: 83',
  '--------',
  '{ 基底属性 }',
  '被动物击中时承受 -41(-50--40) 物理伤害',
  '--------',
  '将此物带到城镇或藏身处的柳条人处进行附着。',
  '--------',
  '出售获得通货:非绑定'
].join('\n')

function encodeGbkSignedCharFromBytes(bytes) {
  let out = ''
  for (const byte of bytes) {
    out += String.fromCharCode(byte >= 0x80 ? (0xFF00 | byte) : byte)
  }
  return out
}

test('FB-20261227-792FE155: 无损还原真实内脏乱码样本并完成查价建模与无头查询解析', () => {
  assert.equal(recoverGbkSignedCharMojibake(TICKET_792FE155_GARBLED), TICKET_792FE155_EXPECTED)

  const parsed = parseItemInfo(TICKET_792FE155_GARBLED)
  assert.ok(parsed)
  assert.equal(parsed.category, '内脏')
  assert.equal(parsed.name, '偷猎者之腿')
  assert.equal(parsed.level, 83)
  assert.equal(parsed.affixFormatUnsupported, false)
  assert.deepEqual(parsed.implicitMods, ['被动物击中时承受 -41 物理伤害'])

  const model = createPriceCheckModel(parsed, cnCatalog)
  assert.equal(model.identity.category, 'viscera')
  assert.equal(model.identity.type, '偷猎者之腿')
  assert.equal(model.unknownStats.length, 0)
  assert.equal(model.stats.length, 1)
  assert.equal(model.stats[0].id, 'implicit.stat_3277537093')

  const query = buildOfficialTradeQuery(model)
  assert.equal(query.query.type, '偷猎者之腿')
  assert.equal(query.query.filters.type_filters.filters.category.option, 'viscera')

  // PriceCheckService.parse 与 _parseHeadless 均不应触发误报 affixPatchHint
  const runtimeHints = []
  const service = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    affixPatchService: {
      analyzeRuntimeClipboard({ itemText, item }) {
        runtimeHints.push({ itemText, unsupported: item?.affixFormatUnsupported })
        return null
      }
    }
  })
  const parsedModel = service.parse(TICKET_792FE155_GARBLED)
  assert.equal(parsedModel.identity.type, '偷猎者之腿')
  assert.equal(runtimeHints.length, 1)
  assert.equal(runtimeHints[0].itemText, TICKET_792FE155_EXPECTED)
  assert.equal(runtimeHints[0].unsupported, false)

  const headlessModel = service._parseHeadless(TICKET_792FE155_GARBLED)
  assert.equal(headlessModel.identity.type, '偷猎者之腿')
})

test('生产全量词缀头乱码样本（含装饰符前缀与怪物属性）均可在双路径精准还原', () => {
  const productionHeaders = [
    ['{ \uFFBB\uFFF9\uFFB5\uFFD7\uFFCA\uFFF4\uFFD0\uFFD4 }', '{ 基底属性 }'],
    ['{ \uFFA1\uFFF8 \uFFC7\uFFB0\uFFD7\uFFBA\uFFB4\uFFCA\uFFD7\uFFBA "" (\uFFB5\uFFC8\uFFBD\uFFD7\uFFA3\uFFBA#) }', '{ ▲ 前缀词缀 "" (等阶：#) }'],
    ['{ \uFFB4\uFFAB\uFFC6\uFFE6\uFFCA\uFFF4\uFFD0\uFFD4 }', '{ 传奇属性 }'],
    ['{ \uFFB9\uFFD6\uFFCE\uFFEF\uFFCA\uFFF4\uFFD0\uFFD4 (\uFFB5\uFFC8\uFFBD\uFFD7\uFFA3\uFFBA#) }', '{ 怪物属性 (等阶：#) }'],
    ['{ \uFFB4\uFFAB\uFFC6\uFFE6\uFFCA\uFFF4\uFFD0\uFFD4 \uFFA1\uFFAA \uFFC9\uFFCB\uFFBA\uFFA6, \uFFD4\uFFAA\uFFCB\uFFD8 }', '{ 传奇属性 — 伤害, 元素 }'],
    ['{ \uFFBB\uFFF9\uFFB5\uFFD7\uFFB4\uFFCA\uFFD7\uFFBA\uFFA1\uFFAA \uFFC9\uFFCB\uFFBA\uFFA6, \uFFD5\uFFD9\uFFBB\uFFBD\uFFC9\uFFFA\uFFCE\uFFEF }', '{ 基底词缀— 伤害, 召唤生物 }']
  ]
  for (const [garbled, expected] of productionHeaders) {
    assert.equal(recoverGbkSignedCharMojibake(garbled), expected)
  }
})

test('纯 JS GBK 解码器与 WHATWG TextDecoder("gbk") 全量 23,940 码位及非法字节边界完全一致', () => {
  const nativeDecoder = new TextDecoder('gbk', { fatal: false })
  const pair = new Uint8Array(2)
  for (let b1 = 0x81; b1 <= 0xFE; b1 += 1) {
    for (let b2 = 0x40; b2 <= 0xFE; b2 += 1) {
      if (b2 === 0x7F) continue
      pair[0] = b1
      pair[1] = b2
      assert.equal(
        decodeGbkBytesStrict(pair),
        nativeDecoder.decode(pair),
        `mismatch at 0x${b1.toString(16)} 0x${b2.toString(16)}`
      )
    }
  }
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0x80])), '€')
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0xFF])), null)
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0xCE])), null) // 截断高字节
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0xCE, 0x20])), null) // 非法低字节 < 0x40
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0xCE, 0x7F])), null) // 非法低字节 0x7F
  assert.equal(decodeGbkBytesStrict(Uint8Array.from([0xCE, 0xFF])), null) // 非法低字节 0xFF
})

test('分析规则 VM 沙箱（无 TextDecoder 环境）热更热路径直接还原 2.9.1 旧客户端传入的乱码', async () => {
  const { code } = await bundleAnalysisEngine()
  const sandboxEngine = loadSandboxedAnalysisEngine({ code })

  const parsed = sandboxEngine.parseItemInfo(TICKET_792FE155_GARBLED)
  assert.ok(parsed)
  assert.equal(parsed.category, '内脏')
  assert.equal(parsed.name, '偷猎者之腿')
  assert.deepEqual(parsed.implicitMods, ['被动物击中时承受 -41 物理伤害'])

  const model = sandboxEngine.createPriceCheckModel(parsed, cnCatalog)
  assert.equal(model.identity.type, '偷猎者之腿')
  assert.equal(model.identity.category, 'viscera')

  // 通货身份校验热更路径也可直接还原乱码
  // 物品类别: 可堆叠通货\n稀 有 度: 通货\n点金石\n--------\n堆叠数量: 10 / 20
  const gbkAlchemy = encodeGbkSignedCharFromBytes([
    0xCE, 0xEF, 0xC6, 0xB7, 0xC0, 0xE0, 0xB1, 0xF0, 0x3A, 0x20, 0xBF, 0xC9, 0xB6, 0xD1, 0xB5, 0xFE, 0xCD, 0xA8, 0xBB, 0xF5, 0x0A,
    0xCF, 0xA1, 0x20, 0xD3, 0xD0, 0x20, 0xB6, 0xC8, 0x3A, 0x20, 0xCD, 0xA8, 0xBB, 0xF5, 0x0A,
    0xB5, 0xE3, 0xBD, 0xF0, 0xCA, 0xAF, 0x0A,
    0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x0A,
    0xB6, 0xD1, 0xB5, 0xFE, 0xCA, 0xFD, 0xC1, 0xBF, 0x3A, 0x20, 0x31, 0x30, 0x20, 0x2F, 0x20, 0x32, 0x30
  ])
  const alch = sandboxEngine.evaluateCurrencyIdentity(gbkAlchemy, { currency: 'alchemy', expectedNames: ['点金石'] })
  assert.equal(alch.matched, true)
  assert.equal(alch.normalizedName, '点金石')
  assert.equal(alch.stackSize, 10)

  // 佣兵凭证判定热更路径
  // 物品类别: 地图碎片\n稀 有 度: 普通\n佣兵凭证\n--------
  const gbkMerc = encodeGbkSignedCharFromBytes([
    0xCE, 0xEF, 0xC6, 0xB7, 0xC0, 0xE0, 0xB1, 0xF0, 0x3A, 0x20, 0xB5, 0xD8, 0xCD, 0xBC, 0xCB, 0xE9, 0xC6, 0xAC, 0x0A,
    0xCF, 0xA1, 0x20, 0xD3, 0xD0, 0x20, 0xB6, 0xC8, 0x3A, 0x20, 0xC6, 0xD5, 0xCD, 0xA8, 0x0A,
    0xD3, 0xB6, 0xB1, 0xF8, 0xC6, 0xBE, 0xD6, 0xA4, 0x0A,
    0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D
  ])
  assert.equal(sandboxEngine.isMercenaryWarrantText(gbkMerc), true)
  assert.equal(isMercenaryWarrantText(gbkMerc), true)
})

test('联动入口（前端 clipboard 解析、evaluateClipboardItem、通货校验）统一自愈乱码', () => {
  const frontendParsed = parseFrontendItemInfo(TICKET_792FE155_GARBLED)
  assert.ok(frontendParsed)
  assert.equal(frontendParsed.category, '内脏')
  assert.equal(frontendParsed.level, 83)

  const evalRes = evaluateClipboardItem({ clipboardText: TICKET_792FE155_GARBLED })
  assert.equal(evalRes.result.error, undefined)
  assert.equal(evalRes.result.category, '内脏')
  assert.equal(evalRes.result.name, '偷猎者之腿')

  const gbkChaos = encodeGbkSignedCharFromBytes([
    0xCE, 0xEF, 0xC6, 0xB7, 0xC0, 0xE0, 0xB1, 0xF0, 0x3A, 0x20, 0xBF, 0xC9, 0xB6, 0xD1, 0xB5, 0xFE, 0xCD, 0xA8, 0xBB, 0xF5, 0x0A,
    0xCF, 0xA1, 0x20, 0xD3, 0xD0, 0x20, 0xB6, 0xC8, 0x3A, 0x20, 0xCD, 0xA8, 0xBB, 0xF5, 0x0A,
    0xBB, 0xEC, 0xE3, 0xE7, 0xCA, 0xAF, 0x0A,
    0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x2D, 0x0A,
    0xB6, 0xD1, 0xB5, 0xFE, 0xCA, 0xFD, 0xC1, 0xBF, 0x3A, 0x20, 0x35, 0x20, 0x2F, 0x20, 0x32, 0x30
  ])
  const chaos = evaluateCurrencyIdentity(gbkChaos, { currency: 'chaos', expectedNames: ['混沌石'] })
  assert.equal(chaos.matched, true)
  assert.equal(chaos.stackSize, 5)
})

test('零误伤守卫：简中、繁中、英文、日文、韩文与边界输入一律原样返回', () => {
  const untouchedSamples = [
    '',
    'abc',
    '\uFFB4\uFFAB\uFFC6\uFFE6', // 仅 4 个高位字符，低于阈值 6
    TICKET_792FE155_EXPECTED, // 正常简中
    '物品種類: 聖物\n稀有度: 魔法\n增強的照明之香爐聖物\n--------\n物品等級: 83', // 正常繁中
    'Item Class: Viscera\nPoacher\'s Leg\n--------\nLower Limb\n--------\nItem Level: 83', // 正常英文
    'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄ', // 日文半角片假名（含 U+FF71..U+FF7F）
    'ﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓ', // 纯 U+FF80..U+FF9F 半角片假名
    '아이템 종류: 반지\n희귀도: 희귀', // 韩文音节
    '\uFFA1\uFFA2\uFFA3\uFFA4\uFFA5\uFFA6\uFFA7\uFFA8', // 韩文半角字母，不含 PoE 中文结构
    '物品类别: \uFFCE\uFFEF\uFFC6\uFFB7\uFFC0\uFFE0\uFFB1\uFFF0', // 含常规汉字混合
    '\uFFCE\uFFEF\uFFC6\uFFB7\uFFC0\uFFE0\uFFB1', // 截断非法 GBK 奇数高字节
    '\uFFCE\uFFEF\uFFC6\uFFB7\uFFC0\uFFE0\uFFFF' // 含非法 0xFF 字节
  ]

  for (const sample of untouchedSamples) {
    assert.equal(recoverGbkSignedCharMojibake(sample), sample)
  }

  // 非字符串边界输入安全透传
  assert.equal(recoverGbkSignedCharMojibake(null), null)
  assert.equal(recoverGbkSignedCharMojibake(undefined), undefined)
  assert.equal(recoverGbkSignedCharMojibake(12345), 12345)
})

test('P2-2: isIrreversibleClipboardMojibake 精准识别不可逆有损乱码且对正常多语言及可还原乱码零误伤', () => {
  const onlineHeaderOnly = '{ ????ﾗ ??, ??, ???? }'
  const onlineFullItem = [
    '????: ??',
    '? ? ?: ??',
    '????',
    '????',
    '--------',
    '????: 84',
    '--------',
    '{ ????ﾗ ??, ??, ???? }',
    '+89 ????'
  ].join('\n')
  const pureQuestionMarkItem = [
    '????: ??',
    '? ? ?: ??',
    '????',
    '--------',
    '????: 85',
    '--------',
    '+50 ????'
  ].join('\n')
  const replacementCharItem = [
    '\uFFFD\uFFFD\uFFFD\uFFFD: \uFFFD\uFFFD',
    '--------',
    '\uFFFD\uFFFD\uFFFD\uFFFD: 84'
  ].join('\n')

  assert.equal(isIrreversibleClipboardMojibake(onlineHeaderOnly), true)
  assert.equal(isIrreversibleClipboardMojibake(onlineFullItem), true)
  assert.equal(isIrreversibleClipboardMojibake(pureQuestionMarkItem), true)
  assert.equal(isIrreversibleClipboardMojibake(replacementCharItem), true)

  // 可无损还原的 0xFF80..0xFFFF 乱码绝不能被判为不可逆乱码
  assert.equal(isIrreversibleClipboardMojibake(TICKET_792FE155_GARBLED), false)

  // 正常简/繁/英/日/韩物品文本、含问号备注以及非 PoE 普通文本零误伤
  const safeSamples = [
    '',
    null,
    undefined,
    12345,
    '????',
    'hello ????',
    'https://example.com?a=1&b=2',
    TICKET_792FE155_EXPECTED,
    `${TICKET_792FE155_EXPECTED}\n--------\nNote: ????????????????????????`,
    '物品種類: 聖物\n稀有度: 魔法\n增強的照明之香爐聖物\n--------\n物品等級: 83',
    'Item Class: Rings\nRarity: Rare\nStorm Circle\nCoral Ring\n--------\nItem Level: 84\n--------\n{ Prefix Modifier "Vivid" (Tier: 1) — Life }\n+89 to maximum Life\n--------\nNote: ????',
    'アイテムクラス: カレンシー\nレアリティ: カレンシー\n混沌のオーブ\n--------\nスタックサイズ: 10 / 20',
    'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄ',
    'ﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓ',
    '아이템 종류: 반지\n희귀도: 희귀\n폭풍 고리\n--------\n아이템 레벨: 84'
  ]
  for (const sample of safeSamples) {
    assert.equal(isIrreversibleClipboardMojibake(sample), false, `不应误判为不可逆乱码: ${String(sample).slice(0, 40)}`)
  }
})

test('P2-2: 不可逆有损乱码跳过 affixPatchHint 归因与补丁样本上报，并返回清晰中性提示', async () => {
  const onlineHeaderOnly = '{ ????ﾗ ??, ??, ???? }'
  const onlineFullItem = [
    '????: ??',
    '? ? ?: ??',
    '????',
    '????',
    '--------',
    '????: 84',
    '--------',
    '{ ????ﾗ ??, ??, ???? }',
    '+89 ????'
  ].join('\n')

  assert.equal(extractQuickItemPreview(onlineFullItem), null)

  let runtimeAffixAnalyzeCalls = 0
  const overlays = []
  const failureEvents = []
  const service = new PriceCheckService({
    catalog: cnCatalog,
    auth: { getStatus: () => ({ authenticated: true, accountName: 'me' }), registerCacheClearer: () => {} },
    client: { server: { id: 'cn', label: '国服' }, clearCache() {} },
    overlay: { create: (snap) => overlays.push(structuredClone(snap)), update() {} },
    onPriceCheckFailure: (evt) => failureEvents.push(evt),
    affixPatchService: {
      analyzeRuntimeClipboard() {
        runtimeAffixAnalyzeCalls += 1
        return {
          message: '检测到未适配的词缀格式修改',
          issueFlags: ['unsupported_header'],
          source: 'runtime_clipboard'
        }
      }
    }
  })
  service.updateRuntime({ enabled: true, league: 'S30' })

  for (const corrupted of [onlineHeaderOnly, onlineFullItem]) {
    assert.equal(service.detectRuntimeAffixPatchHint({ itemText: corrupted }), null)
    assert.throws(
      () => service.parse(corrupted),
      (error) => error?.code === 'INVALID_REQUEST'
        && error?.details?.clipboardMojibake === true
        && /编码已损坏/.test(error?.message)
        && !error?.affixPatchHint
    )
    assert.throws(
      () => service._parseHeadless(corrupted),
      (error) => error?.code === 'INVALID_REQUEST'
        && error?.details?.clipboardMojibake === true
        && /编码已损坏/.test(error?.message)
    )
    await assert.rejects(
      () => service.check({ league: 'S30', text: corrupted }),
      (error) => error?.code === 'INVALID_REQUEST'
        && error?.details?.clipboardMojibake === true
        && /编码已损坏/.test(error?.message)
        && !error?.affixPatchHint
    )
    const lastOverlay = overlays.at(-1)
    assert.equal(lastOverlay?.status, 'error')
    assert.equal(lastOverlay?.affixPatchHint, undefined)
    assert.equal(lastOverlay?.failureReason, 'parse_failed')
    assert.match(lastOverlay?.error?.message || '', /编码已损坏/)
  }

  assert.equal(runtimeAffixAnalyzeCalls, 0, '不可逆剪贴板乱码绝不能触发 affixPatchService.analyzeRuntimeClipboard')
  assert.deepEqual(failureEvents, [
    { serverMode: 'cn', stage: 'parse', reason: 'parse_failed' },
    { serverMode: 'cn', stage: 'parse', reason: 'parse_failed' }
  ])
})
