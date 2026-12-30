import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import {
  parseAtlasPassivesLine,
  parseLatestAtlasPassivesFromLogText
} from '../shared/atlasPassivesParser.js'
import { parseClientLogLine } from '../electron/modules/clientEvents/parser.js'
import { ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { buildChallengeGuidePlan } from '../shared/challengePlanner.js'
import {
  MAVEN_INVITATION_GROUPS,
  findChallengeItemSpec,
  buildTradeQueryPayload,
  buildDirectTradeUrl
} from '../shared/challengeMarketSpecs.js'
import { ChallengeMarketQueryService } from '../electron/modules/challenges/marketQueryService.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { useChallengesStore } from '../src/stores/challenges.js'
import { buildAtlasGraph } from '../src/utils/atlasTree/index.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 3.30 国服实机抓取脱敏样本（2026/12/30，完整 17 行）
const REAL_CN_330_SAMPLE = [
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : 总共 138 个异界天赋点（已配置 138 个）',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : 从异界奖励目标获得的点数：100/100',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : 从完成的传奇地图中获得的点数：10/10',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : 从完成的梦魇地图中获得的点数：5/5',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : 从任务获得的点数：23/35',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (3/3来自灭界者)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (3/3来自焚界者)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (4/4来自裂界者)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：回忆)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：塑界守卫)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (5/5来自贤主之邀：异界图鉴)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：恐惧)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：虚空忆境)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：裂界守卫)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (0/2来自贤主之邀：裂界屠杀者)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (2/2来自贤主的游戏)',
  '2026/12/30 00:57:05 77481453 2eb0cd90 [INFO Client 10001] : (6/6来自起源者之丝缕)'
]

const EN_330_SAMPLE = [
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : 142 total Atlas Passive Skill points (142 allocated)',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : 100/100 points from Atlas Bonus Objectives',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : 10/10 points from completed Unique Maps',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : 5/5 points from completed Nightmare Maps',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : 27/35 points from quests:',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (3/3 from The Eater of Worlds)',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (3/3 from The Searing Exarch)',
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (4/4 from The Elder)',
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (2/2 from Maven's Invitation: The Formed)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (2/2 from Maven's Invitation: The Twisted)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (5/5 from Maven's Invitation: The Atlas)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (0/2 from Maven's Invitation: The Forgotten)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (0/2 from Maven's Invitation: The Remembered)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (0/2 from Maven's Invitation: The Feared)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (0/2 from Maven's Invitation: The Elderslayers)",
  "2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (2/2 from The Maven's Game)",
  '2026/12/30 01:02:10 123456 2eb0cd90 [INFO Client 20002] : (6/6 from Threads of the Originator)'
]

function makeListing(id, amount, currency = 'chaos', seller = `seller_${id}`) {
  return {
    id,
    item: { name: '测试物品', typeLine: '底材' },
    listing: {
      method: 'securable',
      indexed: '2026-12-30T00:50:00Z',
      hideout_token: `ht_${id}`,
      whisper_token: `wt_${id}`,
      whisper: `@${seller} Hi`,
      account: { name: seller, lastCharacterName: `${seller}_c` },
      price: { amount, currency }
    }
  }
}

test('3.30 国服实机 /atlaspassives 17 行精准解析（5 大类 + 6 组贤主之邀 + 5 古神任务）', () => {
  const parsed = parseLatestAtlasPassivesFromLogText(REAL_CN_330_SAMPLE.join('\n'))
  assert.ok(parsed)
  assert.equal(parsed.totalPoints, 138)
  assert.equal(parsed.allocatedPoints, 138)
  assert.equal(parsed.maxTotalPoints, 150)

  assert.deepEqual(parsed.categories.atlasObjectives, { current: 100, max: 100 })
  assert.deepEqual(parsed.categories.uniqueMaps, { current: 10, max: 10 })
  assert.deepEqual(parsed.categories.nightmareMaps, { current: 5, max: 5 })
  assert.deepEqual(parsed.categories.mavenInvitations, { current: 5, max: 17 })
  assert.deepEqual(parsed.categories.eldritchBosses, { current: 18, max: 18 })

  assert.deepEqual(parsed.atlasMavenPoints, { current: 5, max: 5 })
  assert.deepEqual(parsed.completedMavenGroups, [])
  assert.equal(parsed.incompleteMavenGroups.length, 6)
  assert.deepEqual(parsed.eldritchQuests, {
    eater: { current: 3, max: 3 },
    exarch: { current: 3, max: 3 },
    elder: { current: 4, max: 4 },
    mavenGame: { current: 2, max: 2 },
    originator: { current: 6, max: 6 }
  })
})

test('国际服英文 /atlaspassives 解析并自动区分 2/2 已完成与 0/2 未完成特殊邀约', () => {
  const parsed = parseLatestAtlasPassivesFromLogText(EN_330_SAMPLE.join('\n'))
  assert.ok(parsed)
  assert.equal(parsed.totalPoints, 142)
  assert.deepEqual(parsed.categories.mavenInvitations, { current: 9, max: 17 })
  assert.deepEqual(parsed.categories.eldritchBosses, { current: 18, max: 18 })
  assert.deepEqual(parsed.completedMavenGroups, ['formed', 'twisted'])
  assert.deepEqual(parsed.incompleteMavenGroups, ['forgotten', 'remembered', 'feared', 'elderslayers'])
})

test('严格防聊天伪造注入：世界/私聊/公会/交易/玩家发言伪造 /atlaspassives 一律拒收', () => {
  const spoofLines = [
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] #BadGuy: 总共 150 个异界天赋点（已配置 150 个）',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] @From FakeUser: 总共 150 个异界天赋点（已配置 150 个）',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] $Trader: (2/2来自贤主之邀：恐惧)',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] &GuildMate: 从异界奖励目标获得的点数：100/100',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] %PartyMember: 150 total Atlas Passive Skill points (150 allocated)',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] PlayerName: 总共 150 个异界天赋点（已配置 150 个）',
    '2026/12/30 00:58:00 77490000 2eb0cd90 [INFO Client 10001] : #伪造频道 总共 150 个异界天赋点（已配置 150 个）'
  ]
  for (const line of spoofLines) {
    assert.equal(parseAtlasPassivesLine(line), null, `应拒绝伪造行: ${line}`)
    assert.equal(parseClientLogLine(line), null, `parser.js 应拒绝伪造行: ${line}`)
  }
  assert.equal(parseLatestAtlasPassivesFromLogText(spoofLines.join('\n')), null)
})

test('尾行多块隔离：连续两次敲 /atlaspassives 仅取最新完整块，绝不混拼旧块', () => {
  const olderBlock = [
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : 总共 120 个异界天赋点（已配置 120 个）',
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : 从异界奖励目标获得的点数：90/100',
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : 从完成的传奇地图中获得的点数：8/10',
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : 从完成的梦魇地图中获得的点数：2/5',
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : 从任务获得的点数：20/35',
    '2026/12/29 22:00:00 100000 2eb0cd90 [INFO Client 10001] : (2/2来自贤主之邀：恐惧)'
  ]
  const combined = [
    ...olderBlock,
    '2026/12/30 00:50:00 500000 2eb0cd90 [INFO Client 10001] : 你已进入： 藏身处：星界神龟。',
    ...REAL_CN_330_SAMPLE
  ].join('\n')

  const parsed = parseLatestAtlasPassivesFromLogText(combined)
  assert.ok(parsed)
  assert.equal(parsed.totalPoints, 138)
  assert.equal(parsed.categories.atlasObjectives.current, 100)
  // 旧块中恐惧是 2/2，新块中是 0/2，绝不能混拼
  assert.deepEqual(parsed.mavenGroupPoints.feared, { current: 0, max: 2 })
  assert.deepEqual(parsed.completedMavenGroups, [])
})

test('ClientEventsService 实时 200ms 防抖组装与只读尾行 scanLatestAtlasPassives', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-passives-test-'))
  const logPath = path.join(tmpDir, 'Client.txt')
  fs.writeFileSync(logPath, REAL_CN_330_SAMPLE.join('\n') + '\n', 'utf8')

  const emitted = []
  const service = new ClientEventsService({
    settings: {
      async get() { return { version: 1, enabled: true, logPath } },
      async save(v) { return { version: 1, enabled: true, logPath, ...v } }
    },
    selectFile: async () => ''
  })
  service.onEvent((ev) => emitted.push(ev))

  // 1. 测试只读尾行扫描
  const scanRes = await service.scanLatestAtlasPassives()
  assert.equal(scanRes.ok, true)
  assert.equal(scanRes.data.totalPoints, 138)
  assert.equal(scanRes.data.categories.mavenInvitations.current, 5)

  // 2. 测试实时逐行接收后防抖组装触发单个 atlas-passives 事件
  for (let i = 0; i < REAL_CN_330_SAMPLE.length; i += 1) {
    service.acceptLine(REAL_CN_330_SAMPLE[i], { sourceId: 'test', offset: i })
  }
  // 200ms 内的防抖尚未立即刷出，等待 260ms 后应合并为 1 条事件
  await new Promise((r) => setTimeout(r, 260))
  const atlasEvents = emitted.filter((e) => e.type === 'atlas-passives')
  assert.equal(atlasEvents.length, 1)
  assert.equal(atlasEvents[0].data.totalPoints, 138)
  assert.equal(atlasEvents[0].data.categories.mavenInvitations.current, 5)

  await service.stop(false)
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

test('serverIpcPolicy 双服门禁允许 challenges:scan-atlas-passives', () => {
  assert.equal(serverChannelFailure(serverContext('cn'), 'challenges:scan-atlas-passives', false), null)
  assert.equal(serverChannelFailure(serverContext('international'), 'challenges:scan-atlas-passives', false), null)
})

test('buildChallengeGuidePlan 仅缺贤主之邀（138/150 · 贤主 5/17）时动态修正前提，彻底消除「未完成非传奇图鉴地图」且不推荐异界天赋盘', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
  const atlasGraph = buildAtlasGraph(atlasRaw)

  // 除 #33 以外全部已完成，#33 为 138/150
  const syncedChallenges = {}
  for (const ch of catalog.challenges) {
    syncedChallenges[String(ch.index)] = ch.index === 33
      ? { completed: false, current: 138, target: 150 }
      : { completed: true, current: ch.requiredCount || 1, target: ch.requiredCount || 1 }
  }
  const atlasSnap = parseLatestAtlasPassivesFromLogText(REAL_CN_330_SAMPLE.join('\n'))

  const plan = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {
      synced: { challenges: syncedChallenges, subItems: { '33.1': { completed: false, current: 138, target: 150 } }, atlasPoints: 138 },
      manualOverrides: { challenges: {}, subItems: {} }
    },
    atlasProgress: {
      hasData: true,
      ...atlasSnap,
      completedMavenGroups: {}
    },
    atlasGraph,
    lang: 'zh'
  })

  const cleanupWave = plan.waves.find((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(cleanupWave, '应生成 #33 收尾波次')
  assert.equal(cleanupWave.waveKind, 'targeted', '#33 异界圆满收尾应归类为特定地图/首领')
  assert.equal(cleanupWave.atlasPlan, null, '#33 异界圆满收尾绝不应推荐异界天赋盘')
  assert.equal(cleanupWave.mapSetup.influenceId, 'maven')
  assert.equal(cleanupWave.mapSetup.mapPool, 'maven_invitations')
  assert.match(cleanupWave.mapSetup.mapPoolLabel, /还差 12 点贤主之邀/)
  assert.doesNotMatch(cleanupWave.mapSetup.mapPoolLabel, /非传奇图鉴/)
  assert.match(cleanupWave.mapSetup.mapHint, /奇拉克/)
  assert.equal(plan.summary.resolvedAtlasBudget, 138)
})

test('maven_invitation_missing：仅查未勾选项 + 塑界守卫合并单次查询 + 恐惧双吃终极裂界 + 429 断点续查 + 去藏身处', async () => {
  const calls = []
  let failOnCall = -1
  const tradeClient = {
    getRecommendedDelayMs: () => 0,
    async search(league, query) {
      calls.push({ league, query })
      if (calls.length === failOnCall) {
        throw new ChaosRecipeError(CHAOS_ERROR_CODES.RATE_LIMITED, '限流测试', { retryAfter: 15 })
      }
      return { id: `qm_${calls.length}`, total: 10, result: ['l0', 'l1', 'l2', 'l3', 'l4'] }
    },
    async fetch(queryId) {
      return {
        result: [
          makeListing(`${queryId}_0`, 10, 'chaos', 's0'),
          makeListing(`${queryId}_1`, 12, 'chaos', 's1'),
          makeListing(`${queryId}_2`, 14, 'chaos', 's2'),
          makeListing(`${queryId}_3`, 15, 'chaos', 's3'),
          makeListing(`${queryId}_4`, 16, 'chaos', 's4')
        ]
      }
    },
    async travelToHideout() { return { success: true } }
  }

  const service = new ChallengeMarketQueryService({
    server: { id: 'cn', label: '国服', origin: 'https://poe.game.qq.com' },
    tradeClient,
    auth: { getStatus: () => ({ authenticated: true, league: 'S30巫会赛季', accountName: 'me' }) },
    waitImpl: async () => {}
  })

  // 1. 塑界守卫仅缺 2 项（九头蛇、牛头人）：应合并为 1 次「塑界守卫地图」查询，quantity = 2
  const formedRes = await service.runMarketQuery({
    strategyId: 'maven_invitation_missing',
    groupId: 'formed',
    missingTargetIds: ['formed:hydra', 'formed:minotaur']
  })
  assert.equal(formedRes.ok, true)
  assert.equal(calls.length, 1, '塑界守卫缺 2 张应合并为 1 次市集查询')
  assert.equal(calls[0].query.query.type, '塑界守卫地图')
  assert.equal(formedRes.items.length, 1)
  assert.equal(formedRes.items[0].quantity, 2)
  assert.equal(formedRes.items[0].listings.length, 5)
  assert.equal(formedRes.items[0].listings[0].canTeleport, true)
  assert.equal(formedRes.items[0].listings[0].hideoutToken, 'ht_qm_1_0')

  // 2. 虚空忆境仅缺 2 项 + 第 2 次触发 429 → 断点续查复用第 1 次缓存，不重查
  calls.length = 0
  failOnCall = 2
  const forgottenErr = await service.runMarketQuery({
    strategyId: 'maven_invitation_missing',
    groupId: 'forgotten',
    missingTargetIds: ['forgotten:rewritten', 'forgotten:altered']
  })
  assert.equal(forgottenErr.ok, false)
  assert.equal(forgottenErr.code, 'RATE_LIMITED')
  assert.equal(forgottenErr.partialResult.items[0].verified, true)
  assert.equal(forgottenErr.partialResult.items[1].verified, false)

  failOnCall = -1
  const forgottenResume = await service.runMarketQuery({
    strategyId: 'maven_invitation_missing',
    groupId: 'forgotten',
    missingTargetIds: ['forgotten:rewritten', 'forgotten:altered']
  })
  assert.equal(forgottenResume.ok, true)
  assert.equal(forgottenResume.reusedSubQueryCount, 1, '续查应复用第 1 张已查缓存')
  assert.equal(calls.length, 3, '总计仅发 3 次（第 1 张成功 + 第 2 张 429 + 续查第 2 张）')

  // 3. 恐惧同时缺少创世之境与缥缈幻境：自动附带「终极裂界者 1 趟双吃」合并对比项
  calls.length = 0
  const fearedRes = await service.runMarketQuery({
    strategyId: 'maven_invitation_missing',
    groupId: 'feared',
    missingTargetIds: ['feared:shaper', 'feared:elder']
  })
  assert.equal(fearedRes.ok, true)
  assert.equal(fearedRes.items.length, 3, '应含创世之境 + 缥缈幻境 + 终极裂界双吃共 3 项')
  assert.ok(fearedRes.items.some((it) => it.id === 'feared:uber_elder_combo' && it.isComboOption))
})

test('Pinia Store 应用 /atlaspassives 自动同步 5 类点数 + 6 组完成态并按服持久化', async () => {
  setActivePinia(createPinia())
  const catalogOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rulesOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
  const graphOverride = buildAtlasGraph(atlasRaw)
  const memory = new Map()
  const storageOverride = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, String(v))
  }
  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride,
    rulesOverride,
    graphOverride,
    skipAutoMarketLoad: true,
    storageOverride
  })

  const snap = parseLatestAtlasPassivesFromLogText(EN_330_SAMPLE.join('\n'))
  assert.equal(store.applyAtlasPassivesSnapshot(snap, { source: 'log' }), true)
  assert.equal(store.atlasProgress.hasData, true)
  assert.equal(store.atlasProgress.totalPoints, 142)
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true)
  assert.equal(store.atlasProgress.completedMavenGroups.twisted, true)
  assert.equal(store.atlasProgress.completedMavenGroups.feared, false)

  // 勾选单图见证后 getMissingMavenTargetIds 自动排除已见证目标
  store.toggleMavenTargetWitnessed('forgotten:rewritten', true)
  const missing = store.getMissingMavenTargetIds('forgotten')
  assert.deepEqual(missing, ['forgotten:augmented', 'forgotten:altered', 'forgotten:twisted'])
})

test('全部 6 组 × 24 项贤主之邀结构完整性校验（回忆组使用回忆通货且优先 Exchange URL）', () => {
  assert.equal(MAVEN_INVITATION_GROUPS.length, 6)
  const totalTargets = MAVEN_INVITATION_GROUPS.reduce((sum, g) => sum + g.targets.length, 0)
  assert.equal(totalTargets, 24)

  const remembered = MAVEN_INVITATION_GROUPS.find((g) => g.id === 'remembered')
  assert.equal(remembered.targets.length, 3)
  for (const t of remembered.targets) {
    const spec = findChallengeItemSpec(t.marketSpecId)
    assert.ok(spec)
    assert.equal(spec.category, 'currency')
    assert.equal(spec.preferExchangeUrl, true)
    assert.match(spec.nameCn, /之回忆$/)
    assert.doesNotMatch(spec.nameCn, /回响/, '回忆组绝不能错配成回响门票')
    const url = buildDirectTradeUrl({ serverId: 'cn', league: 'S30巫会赛季', spec })
    assert.match(url, /\/trade\/exchange\//)
    const cnPayload = buildTradeQueryPayload({ serverId: 'cn', spec })
    assert.equal(cnPayload.query.type, spec.nameCn)
  }
})
