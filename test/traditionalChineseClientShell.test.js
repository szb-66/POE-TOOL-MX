import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildRelease } from '../shared/localizationProtocol.js'
import { LocalizationDownloader } from '../electron/modules/localization/downloader.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { formatMissingLocalizationError, LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { PriceCheckService, needsPriceCheckLocalizationDictionary } from '../electron/modules/priceCheck/service.js'
import {
  UNSUPPORTED_POE2_ITEM_CODE,
  assertSupportedPoe1ItemText,
  detectPoe2ItemText
} from '../shared/poe2ItemDetection.js'
import { parseItemInfo as parseFrontendClipboardItem } from '../src/utils/clipboard.js'
import { MAP_PRICE_CHECK_FIXTURES } from './fixtures/mapChartItems.js'
import { pythonPath } from './helpers/python.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')
const SCRIPTS_DIR = path.join(PROJECT_ROOT, 'src', 'assets', 'scripts')
const INTERNATIONAL_CATALOG = JSON.parse(
  fs.readFileSync(path.join(PROJECT_ROOT, 'electron', 'modules', 'priceCheck', 'catalog.international.json'), 'utf8')
)

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const datEntry = (table, id, field, en, cn, tw) => ({
  kind: 'dat',
  table,
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha256(en)
})
const statEntry = (id, field, en, cn, tw, variants = [{ condition: '#', handlers: '', placeholders: ['{0}'] }]) => ({
  kind: 'stat',
  table: 'metadata/statdescriptions/stat_descriptions.csd',
  id,
  field,
  en,
  cn,
  tw,
  sourceHash: sha256(en),
  stats: { ids: [id], variants }
})

function makeTempDir(t, prefix = 'poe-zhtw-shell-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function buildSampleSignedRelease(privateKey, { releaseId = 'rel-tw-3.30.0f', gameVersion = '3.30.0f' } = {}) {
  const entries = [
    datEntry('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指'),
    statEntry('base_fire_damage_resistance_%', 'variant:0', '{0:+d}% to Fire Resistance', '{0:+d}% 火焰抗性', '{0:+d}% 火焰抗性')
  ]
  return buildRelease({ protocolVersion: 1, engineVersion: 1, gameVersion, entries }, privateKey, { releaseId })
}

const ZH_TW_GOLD_RING = [
  '物品種類: 戒指',
  '稀有度: 稀有',
  '測試 之環',
  '金光戒指',
  '--------',
  '物品等級: 85',
  '--------',
  '{ 後綴 "測試" (階層：1) }',
  '+30% 火焰抗性'
].join('\n')

const ENGLISH_GOLD_RING = [
  'Item Class: Rings',
  'Rarity: Rare',
  'Test Band',
  'Gold Ring',
  '--------',
  'Item Level: 85',
  '--------',
  '{ Suffix Modifier "of the Drake" (Tier: 1) }',
  '+30% to Fire Resistance'
].join('\n')

function createStrictReadOnlyLocalizationService({ storageRoot, downloader, now, priceCheckFetchCooldownMs } = {}) {
  const forbiddenCalls = []
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader,
    now,
    priceCheckFetchCooldownMs,
    helper: {
      available: () => false,
      async run(op) {
        forbiddenCalls.push(`helper.run:${op}`)
        throw new Error(`不应调用游戏客户端辅助进程: ${op}`)
      }
    },
    discover: async () => {
      forbiddenCalls.push('discover')
      throw new Error('不应探测游戏客户端安装目录')
    },
    inspect: (dir) => {
      forbiddenCalls.push(`inspect:${dir}`)
      throw new Error('不应检查游戏客户端目录')
    },
    assertWritable: async (dir) => {
      forbiddenCalls.push(`assertWritable:${dir}`)
      throw new Error('不应检测或写入游戏客户端目录')
    },
    verifyInstalled: () => ({ ready: false, installed: false })
  })
  return { service, forbiddenCalls }
}

function createWiredPriceCheckService(locService, { overlay = null, searchRequests = [] } = {}) {
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        searchRequests.push({ league, query })
        return { id: 'tw-q1', total: 0, result: [] }
      },
      async fetch() {
        return { result: [] }
      }
    },
    catalog: INTERNATIONAL_CATALOG,
    catalogStatus: { provider: 'official', gameVersion: '3.30.0f', degraded: false, stale: false },
    overlay,
    localizationProvider: () => locService.getPriceCheckEntries(),
    localizationRevisionProvider: () => locService.getPriceCheckRevision(),
    localizationStatusProvider: () => locService.getStatus(),
    ensurePriceCheckLocalization: (opts) => locService.ensurePriceCheckDictionary(opts)
  })
  service.runtime.enabled = true
  return service
}

test('国际服纯繁中用户无本地词库时查价静默拉取并验签只读词库，绝不触碰游戏客户端且后续命中本地缓存', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-ro-')
  const keys = makeKeyPair()
  const release = buildSampleSignedRelease(keys.privateKey)
  let manifestRequests = 0
  let objectRequests = 0

  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        manifestRequests += 1
        return new Response(JSON.stringify(release.envelope), {
          headers: { etag: release.envelope.manifest.releaseId }
        })
      }
      objectRequests += 1
      const hash = url.split('/').pop()
      return new Response(release.blobs.get(hash))
    }
  })

  const { service: locService, forbiddenCalls } = createStrictReadOnlyLocalizationService({ storageRoot, downloader })
  const searchRequests = []
  const priceCheck = createWiredPriceCheckService(locService, { searchRequests })

  assert.equal(locService.getPriceCheckEntries().length, 0)
  assert.equal(locService.getActiveEntries().length, 0)
  assert.equal(fs.existsSync(path.join(storageRoot, 'ready.json')), false)

  // 1. 纯英文物品不触发只读词库拉取
  assert.equal(needsPriceCheckLocalizationDictionary(ENGLISH_GOLD_RING), false)
  assert.equal(needsPriceCheckLocalizationDictionary(`${ENGLISH_GOLD_RING}\n--------\nNote: ~b/o 10 chaos 中文备注`), false)
  await priceCheck.check({ text: ENGLISH_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(manifestRequests, 0)
  assert.equal(objectRequests, 0)

  // 2. 官方繁中物品触发静默拉取并验签，查价直接成功
  assert.equal(needsPriceCheckLocalizationDictionary(ZH_TW_GOLD_RING), true)
  const firstResult = await priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(manifestRequests, 1)
  assert.equal(objectRequests, release.blobs.size)
  assert.equal(firstResult.model.identity.type, 'Gold Ring')
  assert.ok(firstResult.model.stats.some((stat) => stat.id === 'explicit.stat_3372524247'))
  assert.equal(searchRequests.at(-1).query.query.type, 'Gold Ring')

  // 3. 绝对只读隔离：仅写入 ready.json，绝不写 active.json / settings.json，绝不探测或修改游戏目录，不启用本体汉化
  assert.deepEqual(forbiddenCalls, [])
  assert.equal(fs.existsSync(path.join(storageRoot, 'ready.json')), true)
  assert.equal(fs.existsSync(path.join(storageRoot, 'active.json')), false)
  assert.equal(fs.existsSync(path.join(storageRoot, 'settings.json')), false)
  assert.equal(locService.getActiveEntries().length, 0)
  assert.equal(locService.getActiveRevision(), '')
  assert.equal(locService.getPriceCheckRevision(), release.envelope.manifest.releaseId)
  const status = locService.getStatus()
  assert.equal(status.mode, null)
  assert.equal(status.mappingState, 'none')
  assert.equal(status.readyVersion, release.envelope.manifest.releaseId)
  assert.equal(status.resourceVersion, '')

  // 4. 再次查价零网络请求复用内存/本地缓存
  await priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(manifestRequests, 1)
  assert.equal(objectRequests, release.blobs.size)

  // 5. 重启后新实例直接离线读取 ready.json，无需再次联网
  const offlineDownloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async () => {
      throw new Error('离线重启后不应发起网络请求')
    }
  })
  const { service: restartedService } = createStrictReadOnlyLocalizationService({ storageRoot, downloader: offlineDownloader })
  assert.equal(restartedService.getPriceCheckRevision(), release.envelope.manifest.releaseId)
  assert.equal(restartedService.getPriceCheckEntries().length, 2)
  assert.equal(restartedService.getActiveEntries().length, 0)
})

test('只读查价词库按需拉取支持单飞并发防重（多连按查价共享同一飞行中 Promise）', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-sf-')
  const keys = makeKeyPair()
  const release = buildSampleSignedRelease(keys.privateKey)
  let manifestRequests = 0
  let objectRequests = 0
  let releaseGate
  const gate = new Promise((resolve) => { releaseGate = resolve })

  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        manifestRequests += 1
        await gate
        return new Response(JSON.stringify(release.envelope), {
          headers: { etag: release.envelope.manifest.releaseId }
        })
      }
      objectRequests += 1
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })

  const { service: locService, forbiddenCalls } = createStrictReadOnlyLocalizationService({ storageRoot, downloader })
  const searchRequests = []
  const priceCheck = createWiredPriceCheckService(locService, { searchRequests })

  // 直接并发调用 ensurePriceCheckDictionary 共享同一单飞任务
  const direct1 = locService.ensurePriceCheckDictionary()
  const direct2 = locService.ensurePriceCheckDictionary()
  assert.equal(direct1, direct2, '并发调用必须复用同一飞行中 Promise')

  // 叠加连按两次查价（前者被后者中止，但共享同一底层拉取任务）
  const check1 = priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  const check2 = priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })

  releaseGate()

  const [r1, r2] = await Promise.all([direct1, direct2])
  assert.equal(r1.ready, true)
  assert.equal(r2.ready, true)
  assert.equal(r1.revision, release.envelope.manifest.releaseId)

  await assert.rejects(() => check1, (err) => err?.name === 'AbortError')
  const finalResult = await check2
  assert.equal(finalResult.model.identity.type, 'Gold Ring')
  assert.equal(manifestRequests, 1, '全并发过程仅应请求一次清单')
  assert.equal(objectRequests, release.blobs.size, '全并发过程仅应下载一次对象分块')
  assert.equal(searchRequests.length, 1)
  assert.deepEqual(forbiddenCalls, [])
})

test('只读查价词库拉取失败优雅报错并进入短冷却，冷却过期后可自动恢复，篡改签名绝不落盘', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-cd-')
  const keys = makeKeyPair()
  const release = buildSampleSignedRelease(keys.privateKey)
  let nowTime = 1_700_000_000_000
  let offline = true
  let fetchCount = 0

  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    objectRetries: 0,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      fetchCount += 1
      if (offline) {
        const err = new Error('connect ECONNREFUSED')
        err.code = 'ECONNREFUSED'
        throw err
      }
      if (url.endsWith('/stable.json')) {
        return new Response(JSON.stringify(release.envelope), {
          headers: { etag: release.envelope.manifest.releaseId }
        })
      }
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })

  const { service: locService } = createStrictReadOnlyLocalizationService({
    storageRoot,
    downloader,
    now: () => new Date(nowTime),
    priceCheckFetchCooldownMs: 30_000
  })
  let overlaySnapshot = null
  const priceCheck = createWiredPriceCheckService(locService, {
    overlay: { create(snapshot) { overlaySnapshot = snapshot } }
  })

  // 1. 离线首次失败：返回可恢复中文提示，绝不修改游戏文件
  await assert.rejects(
    () => priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens' }),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
      && /自动拉取只读查价词库失败/.test(err.message)
      && /不会修改游戏文件/.test(err.message)
  )
  assert.equal(fetchCount, 1)
  assert.equal(overlaySnapshot?.status, 'error')
  assert.equal(overlaySnapshot?.error?.code, 'LOCALIZATION_UNAVAILABLE')

  // 2. 冷却期内（+5s）再次触发查价：不重复发起网络请求，明确提示短暂冷却
  nowTime += 5_000
  await assert.rejects(
    () => priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens' }),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
      && err?.cooldownActive === true
      && /短暂冷却/.test(err.message)
      && /不会修改游戏文件/.test(err.message)
  )
  assert.equal(fetchCount, 1, '冷却期内不得重复发起网络请求')

  // 3. 冷却过期后（+31s）恢复网络：自动重试成功
  nowTime += 31_000
  offline = false
  const recovered = await priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(recovered.model.identity.type, 'Gold Ring')
  assert.ok(fetchCount >= 2)

  // 4. 独立验签失败场景：使用错误公钥必须拒绝且不落盘 ready.json
  const badRoot = makeTempDir(t, 'poe-zhtw-badsig-')
  const wrongKeys = makeKeyPair()
  const badDownloader = new LocalizationDownloader({
    storageRoot: badRoot,
    publicKey: wrongKeys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        return new Response(JSON.stringify(release.envelope))
      }
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })
  const { service: badLocService } = createStrictReadOnlyLocalizationService({ storageRoot: badRoot, downloader: badDownloader })
  await assert.rejects(
    () => badLocService.ensurePriceCheckDictionary(),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
  )
  assert.equal(fs.existsSync(path.join(badRoot, 'ready.json')), false)
  assert.equal(badLocService.getPriceCheckEntries().length, 0)
})

test('runtime.js 错误文案精准区分查价与自动洗图/做装，不再向繁中查价用户一刀切拒繁', () => {
  // 1. 查价场景：mode=traditional
  const priceCheckTraditional = formatMissingLocalizationError(
    new Error('unresolved'),
    { mode: 'traditional', mappingState: 'none', mappingWarning: '' },
    { usage: 'priceCheck' }
  )
  assert.equal(priceCheckTraditional.code, 'LOCALIZATION_UNAVAILABLE')
  assert.match(priceCheckTraditional.message, /繁体中文/)
  assert.match(priceCheckTraditional.message, /原生支持繁体中文/)
  assert.doesNotMatch(priceCheckTraditional.message, /暂不支持繁体|切换为简体|自动处理/)

  // 2. 查价场景：官方 zh-TW 未启用内置汉化
  const priceCheckConfigZhTw = formatMissingLocalizationError(
    new Error('unresolved'),
    { mode: null, mappingState: 'none', configLanguage: 'zh-TW', thirdPartyPatchSignals: [] },
    { usage: 'priceCheck' }
  )
  assert.equal(priceCheckConfigZhTw.code, 'LOCALIZATION_UNAVAILABLE')
  assert.match(priceCheckConfigZhTw.message, /官方繁体中文（zh-TW）/)
  assert.match(priceCheckConfigZhTw.message, /原生支持繁体中文/)
  assert.doesNotMatch(priceCheckConfigZhTw.message, /暂不支持繁体|切换为简体|重置为英文原版/)

  // 3. PriceCheckService.parse 在无词库且 mode=traditional 时透出查价友好提示而非拒繁文案
  const priceCheckOnly = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalog: { items: [], stats: [], static: [], currencyLabels: {} },
    catalogStatus: { provider: 'official', gameVersion: 'live', degraded: false, stale: false },
    localizationProvider: () => [],
    localizationRevisionProvider: () => '',
    localizationStatusProvider: () => ({ mode: 'traditional', mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => priceCheckOnly.parse(ZH_TW_GOLD_RING),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
      && /原生支持繁体中文/.test(err.message)
      && !/暂不支持繁体|国际服自动处理/.test(err.message)
  )

  // 4. 非查价自动洗图/自动做装场景（LocalizationRuntime）：明确限定为自动洗图与自动做装，且注明查价不受影响
  const autoRuntime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({ mode: 'traditional', mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => autoRuntime.parseItem(ZH_TW_GOLD_RING, ''),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
      && /自动洗图与自动做装流程暂不支持繁体文本/.test(err.message)
      && /查价功能不受影响/.test(err.message)
      && !/国际服自动处理暂不支持繁体文本/.test(err.message)
  )
})

test('shared/poe2ItemDetection.js 识别 PoE 2 官方繁中带“的”未切割宝石，不误伤 PoE 1 繁中宝石且不触发词库拉取', async () => {
  const poe2Samples = [
    ['未切割的輔助寶石', '物品種類: 未切割的輔助寶石\n稀有度: 寶石\n未切割的輔助寶石\n--------\n等級: 1'],
    ['未切割的技能寶石', '物品種類: 未切割的技能寶石\n稀有度: 寶石\n未切割的技能寶石\n--------\n等級: 5'],
    ['未切割的精魂寶石', '物品種類: 未切割的精魂寶石\n稀有度: 寶石\n未切割的精魂寶石\n--------\n等級: 8'],
    ['未切割輔助寶石', '物品種類: 未切割輔助寶石\n稀有度: 寶石\n未切割輔助寶石\n--------\n等級: 1'],
    ['未切割技能寶石', '物品種類: 未切割技能寶石\n稀有度: 寶石\n未切割技能寶石\n--------\n等級: 5'],
    ['未切割精魂寶石', '物品種類: 未切割精魂寶石\n稀有度: 寶石\n未切割精魂寶石\n--------\n等級: 8']
  ]
  for (const [label, sample] of poe2Samples) {
    const match = detectPoe2ItemText(sample)
    assert.ok(match, `${label} 应命中 PoE 2 识别`)
    assert.equal(match.reason, 'poe2-item-class')
    assert.throws(
      () => assertSupportedPoe1ItemText(sample),
      (err) => err?.code === UNSUPPORTED_POE2_ITEM_CODE
    )
  }

  // PoE 1 繁中宝石零误伤
  const poe1SupportGem = '物品種類: 輔助寶石\n稀有度: 寶石\n近戰物理傷害輔助\n--------\n等級: 20'
  const poe1SkillGem = '物品種類: 技能寶石\n稀有度: 寶石\n旋風斬\n--------\n等級: 20'
  assert.equal(detectPoe2ItemText(poe1SupportGem), null)
  assert.equal(detectPoe2ItemText(poe1SkillGem), null)

  // PriceCheckService.check 对 PoE 2 繁中宝石直接拒绝，不触发词库下载
  let fetchCalled = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: { server: { id: 'international', label: '国际服' }, clearCache() {} },
    catalog: { items: [], stats: [], static: [], currencyLabels: {} },
    catalogStatus: { provider: 'official', gameVersion: 'live', degraded: false, stale: false },
    localizationProvider: () => [],
    localizationRevisionProvider: () => '',
    ensurePriceCheckLocalization: async () => { fetchCalled += 1 }
  })
  service.runtime.enabled = true
  await assert.rejects(
    () => service.check({ text: poe2Samples[0][1], league: 'Covens' }),
    (err) => err?.code === UNSUPPORTED_POE2_ITEM_CODE
  )
  assert.equal(fetchCalled, 0, 'PoE 2 物品不应触发只读词库拉取')
})

test('src/utils/clipboard.js 同步支持繁中装备、地图、海图、保護、地區等級、已汙染与不可調整的，且不破坏简英解析', () => {
  // 1. 繁中远征保護胸甲 + 已汙染 + 不可調整的
  const twWardArmour = [
    '物品種類: 胸甲',
    '稀有度: 稀有',
    '戰神 之甲',
    '符文板甲',
    '--------',
    '品質: +20% (augmented)',
    '保護: 312 (augmented)',
    '--------',
    '需求條件:',
    '等級: 68',
    '力量: 110',
    '--------',
    '插槽: R-R-G-B',
    '--------',
    '物品等級: 85',
    '--------',
    '{ 前綴 "強健的"(階層：1) }',
    '+90 最大生命',
    '--------',
    '已汙染',
    '不可調整的'
  ].join('\n')
  const armour = parseFrontendClipboardItem(twWardArmour)
  assert.equal(armour.category, '胸甲')
  assert.equal(armour.rarity, '稀有')
  assert.equal(armour.name, '戰神 之甲')
  assert.equal(armour.baseName, '符文板甲')
  assert.equal(armour.quality, 20)
  assert.equal(armour.ward, 312)
  assert.equal(armour.level, 85)
  assert.equal(armour.socketsCount, 4)
  assert.equal(armour.links, 4)
  assert.equal(armour.isCorrupted, true)
  assert.equal(armour.isUnmodifiable, true)
  assert.deepEqual(armour.explicitMods, ['+90 最大生命'])

  // 2. 繁中 T16 地图（含 物品階級 / 輿圖掉落物 / 更多綢帶 / 已汙染物品機率，未真正汙染）
  const twMap = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '混沌 之域',
    '地圖（階級 16）',
    '--------',
    '物品階級: 16',
    '物品數量: +95% (augmented)',
    '物品稀有度: +52% (augmented)',
    '怪群大小: +34% (augmented)',
    '輿圖掉落物: +18% (augmented)',
    '更多綢帶: +22% (augmented)',
    '更多地圖: +120% (augmented)',
    '更多聖甲蟲: +45% (augmented)',
    '更多通貨: +30% (augmented)',
    '更多命運卡: +15% (augmented)',
    '已汙染物品機率: +12% (augmented)',
    '--------',
    '物品等級: 83',
    '--------',
    '怪物獲得 100% 額外冰冷傷害',
    '--------',
    '將此物品放於個人的地圖裝置以進入此地圖。'
  ].join('\n')
  const map = parseFrontendClipboardItem(twMap)
  assert.equal(map.rarity, '稀有')
  assert.equal(map.mapTier, 16)
  assert.equal(map.itemTier, 16)
  assert.equal(map.level, 83)
  assert.equal(map.itemQuantity, 95)
  assert.equal(map.itemRarity, 52)
  assert.equal(map.monsterPackSize, 34)
  assert.equal(map.atlasDrops, 18)
  assert.equal(map.moreThreads, 22)
  assert.equal(map.moreMaps, 120)
  assert.equal(map.moreScarabs, 45)
  assert.equal(map.moreCurrency, 30)
  assert.equal(map.moreDivinationCards, 15)
  assert.equal(map.isCorrupted, false, '已汙染物品機率不应误判为已腐化状态')
  assert.deepEqual(map.explicitMods, ['怪物獲得 100% 額外冰冷傷害'])

  // 3. 繁中 3.30 海图（海圖形狀 / 地區等級 / 亡者硫酸 / 輿圖掉落物 / 更多綢帶 / 薇洛里说明行）
  const twChart = [
    '物品種類: 海圖',
    '稀有度: 稀有',
    '風暴 之海',
    '沙質海床海圖',
    '--------',
    '海圖形狀: 終點',
    '深海平原',
    '--------',
    '地區等級: 83',
    '物品數量: +65% (augmented)',
    '物品稀有度: +40% (augmented)',
    '怪物群大小: +25% (augmented)',
    '亡者硫酸: +35% (augmented)',
    '輿圖掉落物: +15% (augmented)',
    '更多綢帶: +20% (augmented)',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物造成 90% 額外火焰傷害',
    '--------',
    '已汙染',
    '不可調整的',
    '--------',
    '將此物品帶給君王號上的薇洛里，以測繪這片區域。'
  ].join('\n')
  const chart = parseFrontendClipboardItem(twChart)
  assert.equal(chart.category, '海圖')
  assert.equal(chart.baseName, '沙質海床海圖')
  assert.equal(chart.chartShape, '終點')
  assert.equal(chart.areaName, '深海平原')
  assert.equal(chart.areaLevel, 83)
  assert.equal(chart.deadmanSulphur, 35)
  assert.equal(chart.atlasDrops, 15)
  assert.equal(chart.moreThreads, 20)
  assert.equal(chart.level, 84)
  assert.equal(chart.isCorrupted, true)
  assert.equal(chart.isUnmodifiable, true)
  assert.deepEqual(chart.explicitMods, ['怪物造成 90% 額外火焰傷害'])

  // 4. 简体与英文基线无回归
  const cnRing = parseFrontendClipboardItem('物品类别: 戒指\n稀 有 度: 传奇\n雄心轮环\n三相戒指\n--------\n物品等级: 93\n--------\n已腐化\n')
  assert.equal(cnRing.rarity, '传奇')
  assert.equal(cnRing.baseName, '三相戒指')
  assert.equal(cnRing.level, 93)
  assert.equal(cnRing.isCorrupted, true)

  const enRing = parseFrontendClipboardItem('Item Class: Rings\nRarity: Unique\nCircle of Ambition\nPrismatic Ring\n--------\nItem Level: 93\n--------\nCorrupted\n')
  assert.equal(enRing.rarity, '传奇')
  assert.equal(enRing.baseName, 'Prismatic Ring')
  assert.equal(enRing.level, 93)
  assert.equal(enRing.isCorrupted, true)
})

test('Python 脚本 AST 语法完整且 bag_auto_stash / crafting / map_rolling 繁中回退分支解析准确', () => {
  const pyCode = `
import ast
import json
import os
import sys

scripts_dir = ${JSON.stringify(SCRIPTS_DIR)}
if scripts_dir not in sys.path:
    sys.path.insert(0, scripts_dir)

# 1. AST 语法验证
for filename in ("bag_auto_stash_template.py", "crafting_template.py", "map_rolling_template.py"):
    full_path = os.path.join(scripts_dir, filename)
    with open(full_path, "r", encoding="utf-8") as fh:
        ast.parse(fh.read(), filename=full_path)

import bag_auto_stash_template as bag
import crafting_template as crafting
import map_rolling_template as map_rolling

bag.localization_snapshot = {}

# 2. bag_auto_stash_template.py 繁中状态/物品头解析实测
tw_relic = "\\n".join([
    "物品種類: 聖物",
    "稀有度: 魔法",
    "增強的照明之香爐聖物",
    "--------",
    "物品階級: 16",
    "物品等級: 83",
    "--------",
    "已汙染",
    "不可調整的",
])
parsed_relic = bag.parse_item_header(tw_relic)

tw_variants = "\\n".join([
    "物品種類: 戒指",
    "稀有度: 傳奇",
    "希望之環",
    "金光戒指",
    "--------",
    "物品等級：86",
    "--------",
    "已污染",
    "已複製",
    "不可改變",
    "未鑑定 (階級 16)",
])
parsed_variants = bag.parse_item_header(tw_variants)

tw_unmod_alt = "\\n".join([
    "物品種類: 戒指",
    "稀有度: 稀有",
    "測試 戒",
    "金光戒指",
    "--------",
    "物品等級: 80",
    "--------",
    "無法改變",
])
parsed_unmod_alt = bag.parse_item_header(tw_unmod_alt)

# 3. crafting_template.py 單手鎚 / 雙手鎚
mace_checks = {
    "oneHandMaceTw": crafting.resolve_batch_category_id("單手鎚"),
    "twoHandMaceTw": crafting.resolve_batch_category_id("雙手鎚"),
}

# 4. map_rolling_template.py 繁中分类与后备属性提取
map_rolling.localization_snapshot = {}
map_rolling.map_config = {"targetKind": "heist"}
heist_match = map_rolling.item_matches_rolling_target({"category": "契約書"})
blueprint_match = map_rolling.item_matches_rolling_target({"category": "藍圖"})
map_rolling.map_config = {"targetKind": "chart"}
chart_match = map_rolling.item_matches_rolling_target({"category": "海圖"})
map_rolling.map_config = {"targetKind": "atlas"}
map_match = map_rolling.item_matches_rolling_target({"category": "異界地圖"})
atlas_val = map_rolling.get_stat_value({"explicitMods": ["輿圖掉落物增加 18%"]}, "atlasDrops")
threads_val = map_rolling.get_stat_value({"explicitMods": ["更多綢帶 22%"]}, "moreThreads")

print(json.dumps({
    "parsed_relic": parsed_relic,
    "parsed_variants": parsed_variants,
    "parsed_unmod_alt": parsed_unmod_alt,
    "mace_checks": mace_checks,
    "map_rolling_checks": {
        "heist_match": heist_match,
        "blueprint_match": blueprint_match,
        "chart_match": chart_match,
        "map_match": map_match,
        "atlas_val": atlas_val,
        "threads_val": threads_val,
    },
}, ensure_ascii=False))
`
  const result = spawnSync(pythonPath, ['-B', '-c', pyCode], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const output = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))

  assert.equal(output.parsed_relic.category, '聖物')
  assert.equal(output.parsed_relic.rarity, '魔法')
  assert.equal(output.parsed_relic.name, '增強的照明之香爐聖物')
  assert.equal(output.parsed_relic.itemTier, 16)
  assert.equal(output.parsed_relic.itemLevel, 83)
  assert.equal(output.parsed_relic.isCorrupted, true)
  assert.equal(output.parsed_relic.isUnmodifiable, true)

  assert.equal(output.parsed_variants.rarity, 'unique')
  assert.equal(output.parsed_variants.itemLevel, 86)
  assert.equal(output.parsed_variants.isCorrupted, true)
  assert.equal(output.parsed_variants.isMirrored, true)
  assert.equal(output.parsed_variants.isUnmodifiable, true)
  assert.equal(output.parsed_variants.isUnidentified, true)

  assert.equal(output.parsed_unmod_alt.isUnmodifiable, true)

  assert.equal(output.mace_checks.oneHandMaceTw, 'oneHandWeapon')
  assert.equal(output.mace_checks.twoHandMaceTw, 'twoHandWeapon')

  assert.deepEqual(output.map_rolling_checks, {
    heist_match: true,
    blueprint_match: true,
    chart_match: true,
    map_match: true,
    atlas_val: 18,
    threads_val: 22
  })
})

test('P1-1 回归：查价只读 getters 与 ensurePriceCheckDictionary 绝不触发 inspect、helper reconcile-standalone、activate 或改写 mappingState', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-p1-1-')
  const gameDir = makeTempDir(t, 'poe-zhtw-p1-1-game-')
  const keys = makeKeyPair()
  const release = buildSampleSignedRelease(keys.privateKey, { releaseId: 'rel-ro-isolated' })

  // 预先落盘一份已签名 ready.json（不写 active.json）
  const seedDownloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        return new Response(JSON.stringify(release.envelope), {
          headers: { etag: release.envelope.manifest.releaseId }
        })
      }
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })
  await seedDownloader.check()
  await seedDownloader.download()
  fs.writeFileSync(path.join(storageRoot, 'settings.json'), JSON.stringify({
    clientKind: 'standalone',
    gameDirectory: gameDir,
    gameDirectories: { standalone: gameDir, steam: '' }
  }))

  let verifyCalls = 0
  let inspectCalls = 0
  let helperCalls = 0
  let activateCalls = 0
  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async () => { throw new Error('命中本地 ready.json 时不应联网') }
  })
  const origActivate = downloader.activate.bind(downloader)
  downloader.activate = (...args) => {
    activateCalls += 1
    return origActivate(...args)
  }

  let verifyArmed = false
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot,
    downloader,
    helper: {
      available: () => true,
      async run(op) {
        helperCalls += 1
        return { adopted: true, scan: { applied: true, mode: 'simplified', resourceVersion: 'rel-ro-isolated', op } }
      }
    },
    inspect: () => {
      inspectCalls += 1
      return { clientKind: 'standalone', gameDirectory: gameDir, ggpkPath: path.join(gameDir, 'Content.ggpk') }
    },
    verifyInstalled: () => {
      if (!verifyArmed) return { ready: false, installed: false }
      verifyCalls += 1
      return {
        ready: false,
        installed: true,
        hasActiveRecord: true,
        needsStandaloneReconcile: true,
        reason: 'standalone index changed'
      }
    }
  })

  // 启动完成后开启 reconcile 触发条件，验证查价只读链路零触达
  verifyArmed = true
  const beforeMappingState = service.state.mappingState
  const beforeMode = service.state.mode

  assert.equal(service.getPriceCheckRevision(), 'rel-ro-isolated')
  assert.equal(service.getPriceCheckEntries().length, 2)
  const ensured = await service.ensurePriceCheckDictionary()
  assert.equal(ensured.ready, true)
  assert.equal(ensured.source, 'cache')
  assert.equal(ensured.revision, 'rel-ro-isolated')

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(verifyCalls, 0, '查价只读读取与按需拉取不得调用 verifyInstalled / refreshActiveValidation')
  assert.equal(inspectCalls, 0, '不得调用 inspect 探测游戏目录')
  assert.equal(helperCalls, 0, '不得调用 helper.run(reconcile-standalone)')
  assert.equal(activateCalls, 0, '不得调用 downloader.activate 写入 active.json')
  assert.equal(fs.existsSync(path.join(storageRoot, 'active.json')), false)
  assert.equal(service.state.mappingState, beforeMappingState)
  assert.equal(service.state.mode, beforeMode)
})

test('P1-2 回归：ensurePriceCheckDictionary 与手动 download 并发走同一串行队列，零 EPERM 且跨版本互不覆盖', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-p1-2-')
  const keys = makeKeyPair()
  // 构造跨桶多对象发布包 v1 与 v2
  const entriesV1 = Array.from({ length: 12 }, (_, idx) => (
    datEntry('baseitemtypes', `Metadata/Items/Rings/Ring${idx}`, 'Name', `Sample Ring ${idx}`, `样本戒指 ${idx}`, `樣本戒指 ${idx}`)
  ))
  const entriesV2 = [
    ...entriesV1,
    datEntry('baseitemtypes', 'Metadata/Items/Rings/Ring99', 'Name', 'Gold Ring', '金光戒指', '金光戒指')
  ]
  const relV1 = buildRelease({ protocolVersion: 1, engineVersion: 1, gameVersion: '3.30.0e', entries: entriesV1 }, keys.privateKey, { releaseId: 'rel-v1' })
  const relV2 = buildRelease({ protocolVersion: 1, engineVersion: 1, gameVersion: '3.30.0f', entries: entriesV2 }, keys.privateKey, { releaseId: 'rel-v2' })

  let activeRelease = relV1
  const objectDownloads = new Map()
  let holdFirstObject = true
  let releaseFirstObject
  let firstObjectStarted
  const firstObjectGate = new Promise((resolve) => { releaseFirstObject = resolve })
  const firstObjectReached = new Promise((resolve) => { firstObjectStarted = resolve })

  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        return new Response(JSON.stringify(activeRelease.envelope), {
          headers: { etag: activeRelease.envelope.manifest.releaseId }
        })
      }
      const hash = url.split('/').pop()
      objectDownloads.set(hash, (objectDownloads.get(hash) || 0) + 1)
      if (holdFirstObject) {
        holdFirstObject = false
        firstObjectStarted()
        await firstObjectGate
      }
      const blob = relV2.blobs.get(hash) || relV1.blobs.get(hash)
      return new Response(blob)
    }
  })

  const { service } = createStrictReadOnlyLocalizationService({ storageRoot, downloader })

  // 场景 A：用户先在“游戏汉化”页手动 check() 拿到 v1，随后查价触发只读拉取（此时远端已发布 v1），
  // 在首块对象下载期间用户点击手动 download() —— 两者必须串行执行，零 EPERM，且对象不重复下载。
  await service.check()
  const roPromise = service.ensurePriceCheckDictionary()
  await firstObjectReached
  const manualPromise = service.download()
  releaseFirstObject()

  const [roResult, manualStatus] = await Promise.all([roPromise, manualPromise])
  assert.equal(roResult.ready, true)
  assert.equal(roResult.revision, 'rel-v1')
  assert.equal(manualStatus.readyVersion, 'rel-v1')
  for (const [hash, count] of objectDownloads.entries()) {
    assert.equal(count, 1, `同版本对象 ${hash} 串行去重后仅应下载 1 次`)
  }

  // 场景 B：跨版本清单绑定隔离：先手动 check v1 记住 downloader.pending=v1，清空内存缓存后远端切到 v2，
  // 查价只读拉取 v2 不得篡改手动 check 保存的 v1 pending，随后手动 download 仍精确落盘 v1。
  activeRelease = relV1
  await service.check()
  service.ready = null
  service.priceCheckHistoryBundle = null
  activeRelease = relV2
  const roV2 = await service.ensurePriceCheckDictionary()
  assert.equal(roV2.revision, 'rel-v2')
  const manualV1 = await service.download()
  assert.equal(manualV1.readyVersion, 'rel-v1', '只读查价拉取 v2 不得覆盖手动 check 绑定的 v1 清单')
})

test('P1-3 回归：繁中冷启动拉库期间并发发起纯英文查价，A 拉库落盘后不误取消或清空英文请求 B', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-p1-3-')
  const keys = makeKeyPair()
  const release = buildSampleSignedRelease(keys.privateKey, { releaseId: 'rel-tw-cold' })

  let releaseManifest
  let manifestEntered
  const manifestGate = new Promise((resolve) => { releaseManifest = resolve })
  const manifestReached = new Promise((resolve) => { manifestEntered = resolve })

  const downloader = new LocalizationDownloader({
    storageRoot,
    publicKey: keys.publicKey,
    fetchImpl: async (url) => {
      if (url.endsWith('/stable.json')) {
        manifestEntered()
        await manifestGate
        return new Response(JSON.stringify(release.envelope), {
          headers: { etag: release.envelope.manifest.releaseId }
        })
      }
      return new Response(release.blobs.get(url.split('/').pop()))
    }
  })

  const { service: locService } = createStrictReadOnlyLocalizationService({ storageRoot, downloader })
  let releaseEnglishSearch
  let englishSearchEntered
  const englishSearchGate = new Promise((resolve) => { releaseEnglishSearch = resolve })
  const englishSearchReached = new Promise((resolve) => { englishSearchEntered = resolve })
  const searchQueries = []

  const priceCheck = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true }) },
    client: {
      server: { id: 'international', label: '国际服' },
      clearCache() {},
      async search(league, query) {
        searchQueries.push({ league, query })
        if (searchQueries.length === 1) {
          englishSearchEntered()
          await englishSearchGate
        }
        return { id: `q-${searchQueries.length}`, total: 0, result: [] }
      },
      async fetch() {
        return { result: [] }
      }
    },
    catalog: INTERNATIONAL_CATALOG,
    catalogStatus: { provider: 'official', gameVersion: '3.30.0f', degraded: false, stale: false },
    localizationProvider: () => locService.getPriceCheckEntries(),
    localizationRevisionProvider: () => locService.getPriceCheckRevision(),
    localizationStatusProvider: () => locService.getStatus(),
    ensurePriceCheckLocalization: (opts) => locService.ensurePriceCheckDictionary(opts)
  })
  priceCheck.runtime.enabled = true

  // 1. 繁中请求 A 冷启动并卡在清单请求
  const reqA = priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  await manifestReached

  // 2. 并发发起纯英文请求 B 并进入 search
  const reqB = priceCheck.check({ text: ENGLISH_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  await englishSearchReached

  // 3. 先放行 A 完成 ready.json 落盘（A 自身因被 B 取代而 AbortError），再放行 B
  releaseManifest()
  await assert.rejects(() => reqA, (err) => err?.name === 'AbortError')
  assert.equal(locService.getPriceCheckRevision(), 'rel-tw-cold')

  releaseEnglishSearch()
  const resB = await reqB
  assert.equal(resB.model.identity.type, 'Gold Ring')
  assert.equal(priceCheck.latest?.model?.identity?.type, 'Gold Ring', '英文请求 B 的结果不得被首次只读补库清空')
  assert.equal(priceCheck.getStatus().localizationRevision, 'rel-tw-cold')

  // 4. 随后再次繁中查价 C 直接复用已就绪词库
  const resC = await priceCheck.check({ text: ZH_TW_GOLD_RING, league: 'Covens', options: { initialSelection: 'all' } })
  assert.equal(resC.model.identity.type, 'Gold Ring')
})

test('P2-1 回归：downloader.check 同步抛出异常时不触发 TDZ 锁死 pending，force 可恢复重试', async (t) => {
  const storageRoot = makeTempDir(t, 'poe-zhtw-p2-1-')
  const sampleBundle = {
    manifest: { releaseId: 'rel-recovered', gameVersion: '3.30.0f' },
    entries: [datEntry('baseitemtypes', 'Metadata/Items/Rings/Ring14', 'Name', 'Gold Ring', '金光戒指', '金光戒指')]
  }
  let shouldThrowSync = true
  const mockDownloader = {
    load: () => null,
    loadCachedHistory: () => null,
    check() {
      if (shouldThrowSync) throw new Error('sync check boom')
      return Promise.resolve({ releaseId: 'rel-recovered' })
    },
    async download() {
      return { releaseId: 'rel-recovered' }
    },
    async loadAsync(file) {
      return file === 'ready.json' ? sampleBundle : null
    }
  }
  const { service } = createStrictReadOnlyLocalizationService({ storageRoot, downloader: mockDownloader })

  await assert.rejects(
    () => service.ensurePriceCheckDictionary(),
    (err) => err?.code === 'LOCALIZATION_UNAVAILABLE'
      && !/Cannot access 'task' before initialization/.test(String(err.message))
      && /sync check boom/.test(String(err.message))
  )
  assert.equal(service.priceCheckFetchPending, null, '同步抛错后 priceCheckFetchPending 必须清空')

  shouldThrowSync = false
  const recovered = await service.ensurePriceCheckDictionary({ force: true })
  assert.equal(recovered.ready, true)
  assert.equal(recovered.revision, 'rel-recovered')
})

test('P2-2 & P2-3 回归：clipboard.js 支持前导 ## 物品等级、普通繁中地图不误取 { 固定詞綴 } 且保留“無法使用的值”与“更多 綢帶”', () => {
  // P2-2: test/fixtures/mapChartItems.js originator-memory-more-maps-105
  const originatorMap = MAP_PRICE_CHECK_FIXTURES.find((item) => item.id === 'originator-memory-more-maps-105').text
  const parsedOriginator = parseFrontendClipboardItem(originatorMap)
  assert.equal(parsedOriginator.level, 84, '应剥离前导 ## 并正确解析物品等级 84')
  assert.equal(parsedOriginator.mapTier, 16)
  assert.equal(parsedOriginator.moreMaps, 105)
  assert.ok(
    parsedOriginator.explicitMods.includes('区域被起源者回忆影响 — 数值不可调整'),
    '不应被“不可调整”状态词误杀词缀正文'
  )
  assert.ok(
    !parsedOriginator.explicitMods.some((line) => /在私人地图装置|出售获得通货|怪物等级/.test(line)),
    '底部提示行与属性行不应混入 explicitMods'
  )

  // P2-3a: 普通 T16 繁中地图（FB-20261227-8264C46C）
  const normalTwMap = [
    '物品種類: 地圖',
    '稀有度: 普通',
    '地圖（階級 16）',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物等級：83',
    '--------',
    '{ 固定詞綴 }',
    '區域受到開創者的記憶影響 — 無法使用的值',
    '--------',
    '透過個人的地圖裝置來使用這張地圖以前往這個階級或更低的該地圖。每張地圖只能被使用一次。'
  ].join('\n')
  const parsedNormal = parseFrontendClipboardItem(normalTwMap)
  assert.equal(parsedNormal.name, '地圖（階級 16）', '普通繁中地图 name 不应误取 { 固定詞綴 }')
  assert.equal(parsedNormal.baseName, '地圖（階級 16）')
  assert.equal(parsedNormal.mapTier, 16)
  assert.equal(parsedNormal.level, 84)
  assert.deepEqual(
    parsedNormal.explicitMods,
    ['區域受到開創者的記憶影響 — 無法使用的值'],
    '“無法使用的值”不应被“無法使用”子串误杀，且 { 固定詞綴 } / 怪物等級：83 / 底部提示应被过滤'
  )

  // P2-3b: 稀有 T16 繁中地图（含带空格的 更多 綢帶）
  const rareTwMap = [
    '物品種類: 地圖',
    '稀有度: 稀有',
    '勝利方位角',
    '地圖（階級 16）',
    '--------',
    '輿圖掉落物: +75% (augmented)',
    '物品稀有度: +66% (augmented)',
    '怪物群大小: +29% (augmented)',
    '更多地圖: +35% (augmented)',
    '更多 綢帶: +36% (augmented)',
    '更多通貨: +47% (augmented)',
    '--------',
    '物品等級: 84',
    '--------',
    '怪物等級：83',
    '--------',
    '{ 固定詞綴 }',
    '區域受到開創者的記憶影響 — 無法使用的值'
  ].join('\n')
  const parsedRare = parseFrontendClipboardItem(rareTwMap)
  assert.equal(parsedRare.name, '勝利方位角')
  assert.equal(parsedRare.baseName, '地圖（階級 16）')
  assert.equal(parsedRare.atlasDrops, 75)
  assert.equal(parsedRare.moreThreads, 36)
  assert.equal(parsedRare.moreCurrency, 47)
  assert.deepEqual(parsedRare.explicitMods, ['區域受到開創者的記憶影響 — 無法使用的值'])
})
