import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createPinia, setActivePinia } from 'pinia'
import {
  parseAtlasPassivesLine,
  parseLatestAtlasPassivesFromLogText
} from '../shared/atlasPassivesParser.js'
import { parseClientLogLine } from '../electron/modules/clientEvents/parser.js'
import { ClientEventsService } from '../electron/modules/clientEvents/service.js'
import { ChallengeStateRepository } from '../electron/modules/challenges/stateRepository.js'
import {
  ATLAS_PASSIVES_CHAT_COMMAND,
  AtlasPassivesRefreshService,
  runLocalChatPaste
} from '../electron/modules/challenges/atlasPassivesRefreshService.js'
import { ELEVATED_OPERATION_IDS } from '../electron/modules/elevatedAutomation/broker.js'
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
import { CHALLENGES_STORAGE_KEY, useChallengesStore } from '../src/stores/challenges.js'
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
  const applied = store.applyAtlasPassivesSnapshot(snap, { source: 'log' })
  assert.equal(applied.applied, true)
  assert.equal(store.atlasProgress.hasData, true)
  assert.equal(store.atlasProgress.totalPoints, 142)
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true)
  assert.equal(store.atlasProgress.completedMavenGroups.twisted, true)
  assert.equal(store.atlasProgress.completedMavenGroups.feared, false)

  // 勾选单图见证后 getMissingMavenTargetIds 自动排除已见证目标，且补写 updatedAt 并持久化
  const beforeWitnessUpdatedAt = store.atlasProgress.updatedAt
  await new Promise((r) => setTimeout(r, 10))
  store.toggleMavenTargetWitnessed('forgotten:rewritten', true)
  assert.ok(store.atlasProgress.updatedAt)
  assert.notEqual(store.atlasProgress.updatedAt, beforeWitnessUpdatedAt)
  const savedAfterWitness = JSON.parse(memory.get(CHALLENGES_STORAGE_KEY))
  assert.equal(savedAfterWitness.atlasProgress.witnessedMavenTargets['forgotten:rewritten'], true)
  assert.equal(savedAfterWitness.atlasProgress.updatedAt, store.atlasProgress.updatedAt)
  const missing = store.getMissingMavenTargetIds('forgotten')
  assert.deepEqual(missing, ['forgotten:augmented', 'forgotten:altered', 'forgotten:twisted'])
})

test('中英文获得异界天赋点日志解析、防聊天伪造与 ClientEventsService 常驻缓存及刷新清零', async () => {
  const cnAward = parseClientLogLine(
    '2026/12/30 01:10:00 77500000 2eb0cd90 [INFO Client 10001] : 你获得了 2 点异界天赋点。'
  )
  assert.deepEqual(cnAward, {
    type: 'atlas-passives-awarded',
    logTime: '2026/12/30 01:10:00',
    points: 2
  })

  const enAwardPlural = parseClientLogLine(
    '2026/12/30 01:11:00 77500100 2eb0cd90 [INFO Client 20002] : You have been awarded 2 Atlas Passive Skill points.'
  )
  assert.deepEqual(enAwardPlural, {
    type: 'atlas-passives-awarded',
    logTime: '2026/12/30 01:11:00',
    points: 2
  })

  const enAwardSingular = parseClientLogLine(
    '2026/12/30 01:12:00 77500200 2eb0cd90 [INFO Client 20002] : You have been awarded 1 Atlas Passive Skill point.'
  )
  assert.deepEqual(enAwardSingular, {
    type: 'atlas-passives-awarded',
    logTime: '2026/12/30 01:12:00',
    points: 1
  })

  const spoofAwards = [
    '2026/12/30 01:12:00 77500200 2eb0cd90 [INFO Client 10001] #GlobalGuy: 你获得了 2 点异界天赋点',
    '2026/12/30 01:12:00 77500200 2eb0cd90 [INFO Client 10001] @From Fake: You have been awarded 2 Atlas Passive Skill points.',
    '2026/12/30 01:12:00 77500200 2eb0cd90 [INFO Client 10001] SomePlayer: 你获得了 2 点异界天赋点。',
    '2026/12/30 01:12:00 77500200 2eb0cd90 [INFO Client 10001] : #Global 你获得了 2 点异界天赋点'
  ]
  for (const line of spoofAwards) {
    assert.equal(parseClientLogLine(line), null, `应拒绝伪造获得点数行: ${line}`)
  }

  const emitted = []
  const service = new ClientEventsService({
    settings: {
      async get() { return { version: 1, enabled: false, logPath: '' } },
      async save(v) { return { version: 1, enabled: false, logPath: '', ...v } }
    },
    selectFile: async () => ''
  })
  service.onEvent((ev) => emitted.push(ev))

  // 先捕获旧快照（00:57:05）
  for (let i = 0; i < REAL_CN_330_SAMPLE.length; i += 1) {
    service.acceptLine(REAL_CN_330_SAMPLE[i], { sourceId: 'live', offset: i })
  }
  await new Promise((r) => setTimeout(r, 250))
  assert.equal(service.getAtlasPassivesRevision(), 1)
  assert.equal(service.getAtlasPassivesCache().latestSnapshot.data.totalPoints, 138)
  assert.equal(service.getAtlasPassivesCache().pendingAwardPoints, 0)

  // 随后获得 2 点异界天赋点（01:01:00）
  service.acceptLine(
    '2026/12/30 01:01:00 77510000 2eb0cd90 [INFO Client 10001] : 你获得了 2 点异界天赋点。',
    { sourceId: 'live', offset: 100 }
  )
  const cacheAfterAward = service.getAtlasPassivesCache()
  assert.equal(cacheAfterAward.pendingAwardPoints, 2)
  assert.equal(cacheAfterAward.lastAwardLogTime, '2026/12/30 01:01:00')
  assert.ok(cacheAfterAward.lastAwardAt)
  assert.ok(emitted.some((e) => e.type === 'atlas-passives-awarded' && e.points === 2 && e.pendingAwardPoints === 2))

  // 再输入更新的 /atlaspassives（01:02:10）后，缓存更新且待刷新点数自动清零
  for (let i = 0; i < EN_330_SAMPLE.length; i += 1) {
    service.acceptLine(EN_330_SAMPLE[i], { sourceId: 'live', offset: 200 + i })
  }
  await new Promise((r) => setTimeout(r, 250))
  const cacheAfterRefresh = service.getAtlasPassivesCache()
  assert.equal(cacheAfterRefresh.revision, 2)
  assert.equal(cacheAfterRefresh.latestSnapshot.data.totalPoints, 142)
  assert.equal(cacheAfterRefresh.pendingAwardPoints, 0)
  await service.stop(false)
})

test('Store 防旧日志/点数倒退覆写 + 手动勾选保护 + 官网领先与获点过期徽标 + 切页不丢常驻监听', async () => {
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

  // 1. 首次载入 00:57:05（138 点）
  const snap138 = parseLatestAtlasPassivesFromLogText(REAL_CN_330_SAMPLE.join('\n'))
  assert.equal(store.applyAtlasPassivesSnapshot(snap138, { source: 'log' }).applied, true)
  assert.equal(store.atlasProgress.totalPoints, 138)
  assert.equal(store.atlasProgress.logTime, '2026/12/30 00:57:05')

  // 2. 用户手动勾选「塑界守卫」完成 → totalPoints 增至 140，记录 manualCompletedMavenGroups
  store.toggleMavenGroupCompleted('formed', true)
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true)
  assert.equal(store.atlasProgress.manualCompletedMavenGroups.formed.completed, true)
  assert.ok(store.atlasProgress.manualUpdatedAt)
  assert.equal(store.atlasProgress.totalPoints, 140)

  // 3. 再次扫到相同时间（00:57:05）旧日志 → 拒绝覆写手动勾选，返回陈旧结果含 logTime
  const sameRes = store.applyAtlasPassivesSnapshot(snap138, { source: 'log' })
  assert.equal(sameRes.applied, false)
  assert.equal(sameRes.stale, true)
  assert.equal(sameRes.reason, 'same_log_time')
  assert.equal(sameRes.logTime, '2026/12/30 00:57:05')
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true, '相同旧日志绝不可清掉手动勾选')

  // 4. 更早时间（00:50:00）旧日志 → 同样拒绝
  const olderSnap = { ...structuredClone(snap138), logTime: '2026/12/30 00:50:00' }
  const olderRes = store.applyAtlasPassivesSnapshot(olderSnap, { source: 'log' })
  assert.equal(olderRes.applied, false)
  assert.equal(olderRes.stale, true)
  assert.equal(olderRes.reason, 'older_log_time')

  // 5. 官网 #33 已同步 142 点 > 日志 140 点 → 显示待刷新提示；若扫到时间更新但点数仅 138 的倒退日志 → 拒绝倒退覆写
  store.syncedData = { ...store.syncedData, atlasPoints: 142 }
  assert.equal(store.hasSyncedPointsAhead, true)
  assert.equal(store.atlasProgressNeedsRefresh, true)
  const regressedSnap = { ...structuredClone(snap138), logTime: '2026/12/30 01:00:00', totalPoints: 138 }
  const regressedRes = store.applyAtlasPassivesSnapshot(regressedSnap, { source: 'log' })
  assert.equal(regressedRes.applied, false)
  assert.equal(regressedRes.stale, true)
  assert.equal(regressedRes.reason, 'points_regressed')
  assert.equal(store.atlasProgress.totalPoints, 140, '点数倒退日志绝不可覆盖现有进度')

  // 6. 新日志（01:02:10，142 点，formed=0/2 但 twisted+forgotten=2/2）早于用户的手动修改时间（当前机器时间远晚于 01:02:10 或显式构造晚于日志的 manualUpdatedAt）：
  //    日志中的 true 单调合并进来，同时用户的手动勾选 formed=true 被保护不清回 false！
  const manualAfterLogIso = new Date(new Date(2026, 11, 30, 1, 5, 0).getTime()).toISOString()
  store.atlasProgress = {
    ...store.atlasProgress,
    manualUpdatedAt: manualAfterLogIso,
    manualCompletedMavenGroups: {
      formed: { completed: true, updatedAt: manualAfterLogIso }
    }
  }
  const snap142WithoutFormed = structuredClone(parseLatestAtlasPassivesFromLogText(EN_330_SAMPLE.join('\n')))
  snap142WithoutFormed.mavenGroupPoints.formed = { current: 0, max: 2 }
  snap142WithoutFormed.mavenGroupPoints.forgotten = { current: 2, max: 2 }
  snap142WithoutFormed.completedMavenGroups = ['twisted', 'forgotten']
  const mergeProtectedRes = store.applyAtlasPassivesSnapshot(snap142WithoutFormed, { source: 'log' })
  assert.equal(mergeProtectedRes.applied, true)
  assert.equal(store.atlasProgress.completedMavenGroups.twisted, true, '日志已完成组应单调合并')
  assert.equal(store.atlasProgress.completedMavenGroups.forgotten, true, '日志已完成组应单调合并')
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true, '晚于日志时间的手动勾选绝不能被误清回 false')
  assert.deepEqual(mergeProtectedRes.preservedManualGroups, ['formed'])

  // 7. 只有当新日志时间戳明确晚于手动修改时间（01:20:00 > 01:05:00）时，才以日志的 false 为准
  const snapLater144 = structuredClone(snap142WithoutFormed)
  snapLater144.logTime = '2026/12/30 01:20:00'
  snapLater144.totalPoints = 144
  snapLater144.mavenGroupPoints.elderslayers = { current: 2, max: 2 }
  snapLater144.completedMavenGroups = ['twisted', 'forgotten', 'elderslayers']
  const laterRes = store.applyAtlasPassivesSnapshot(snapLater144, { source: 'log' })
  assert.equal(laterRes.applied, true)
  assert.equal(store.atlasProgress.completedMavenGroups.formed, false, '晚于手动修改时间的真实日志应生效')
  assert.equal(store.atlasProgress.completedMavenGroups.elderslayers, true)
  assert.equal(store.atlasProgressNeedsRefresh, false, '日志已追平官网且无新获点时清除待刷新提示')

  // 8. 切页（disposeMarketListeners）后全局常驻监听仍存活：收到获点事件与新快照仍能实时生效
  let emitAtlas = null
  let emitAward = null
  store.initGlobalAtlasPassivesListener({
    onAtlasPassivesSubscribe: (cb) => { emitAtlas = cb; return () => { emitAtlas = null } },
    onAtlasPassivesAwardedSubscribe: (cb) => { emitAward = cb; return () => { emitAward = null } },
    onClientSnapshotSubscribe: () => () => {},
    cacheImpl: async () => ({ ok: false }),
    storageOverride
  })
  store.disposeMarketListeners()
  assert.equal(typeof emitAward, 'function', '离开挑战页后全局监听不得被卸载')
  assert.equal(typeof emitAtlas, 'function', '离开挑战页后全局监听不得被卸载')

  emitAward({ points: 2, logTime: '2026/12/30 01:25:00', pendingAwardPoints: 2 })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.hasPendingAtlasAward, true)
  assert.equal(store.atlasProgressNeedsRefresh, true)

  const snap146 = structuredClone(snapLater144)
  snap146.logTime = '2026/12/30 01:26:00'
  snap146.totalPoints = 146
  snap146.mavenGroupPoints.remembered = { current: 2, max: 2 }
  snap146.completedMavenGroups = ['twisted', 'forgotten', 'elderslayers', 'remembered']
  emitAtlas({ data: snap146, revision: 99 })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.atlasProgress.totalPoints, 146)
  assert.equal(store.atlasProgressNeedsRefresh, false)
  store.disposeGlobalAtlasPassivesListener()
})

test('主进程 ChallengeStateRepository 原子落盘与 localStorage 一次性迁移（跨 origin 不丢勾选）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'challenges-state-repo-'))
  try {
    const cnFile = path.join(tmpDir, 'challenges-state.json')
    const intlFile = path.join(tmpDir, 'servers', 'international', 'challenges-state.json')
    const cnRepo = new ChallengeStateRepository(cnFile)
    const intlRepo = new ChallengeStateRepository(intlFile)

    // 1. 初始无文件
    const emptyLoad = await cnRepo.load()
    assert.equal(emptyLoad.ok, true)
    assert.equal(emptyLoad.exists, false)
    assert.equal(emptyLoad.state, null)

    // 2. 前端尚无主进程文件、但 localStorage 有旧数据 → 自动一次性迁移落盘
    setActivePinia(createPinia())
    const catalogOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
    const rulesOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
    const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
    const graphOverride = buildAtlasGraph(atlasRaw)

    const legacyStorage = new Map()
    legacyStorage.set(CHALLENGES_STORAGE_KEY, JSON.stringify({
      schemaVersion: 1,
      manualOverrides: { challenges: { '1': true }, subItems: {} },
      atlasProgress: {
        hasData: true,
        logTime: '2026/12/30 00:57:05',
        totalPoints: 140,
        completedMavenGroups: { formed: true },
        witnessedMavenTargets: { 'feared:cortex': true }
      }
    }))
    let localWriteCount = 0
    const storageOverride = {
      getItem: (k) => legacyStorage.get(k) ?? null,
      setItem: (k, v) => { localWriteCount += 1; legacyStorage.set(k, String(v)) }
    }
    const stateApiOverride = {
      loadState: () => cnRepo.load(),
      saveState: (s) => cnRepo.save(s)
    }

    const store1 = useChallengesStore()
    await store1.ensureLoaded({
      catalogOverride,
      rulesOverride,
      graphOverride,
      skipAutoMarketLoad: true,
      storageOverride,
      stateApiOverride
    })
    assert.equal(store1.manualOverrides.challenges['1'], true)
    assert.equal(store1.atlasProgress.completedMavenGroups.formed, true)
    assert.equal(fs.existsSync(cnFile), true, '旧 localStorage 应已一次性自动迁移到主进程 challenges-state.json')

    // 后续修改统一写主进程文件，不再回写 localStorage
    store1.toggleMavenGroupCompleted('twisted', true)
    await store1.flushPendingPersist()
    assert.equal(localWriteCount, 0, '启用主进程持久化后不应继续依赖 localStorage')

    // 3. 模拟打包版 file:// 空白 localStorage 新开实例：仍可从主进程完整恢复全部勾选，且国际服完全隔离
    setActivePinia(createPinia())
    const store2 = useChallengesStore()
    await store2.ensureLoaded({
      catalogOverride,
      rulesOverride,
      graphOverride,
      skipAutoMarketLoad: true,
      storageOverride: { getItem: () => null, setItem: () => {} },
      stateApiOverride
    })
    assert.equal(store2.manualOverrides.challenges['1'], true)
    assert.equal(store2.atlasProgress.completedMavenGroups.formed, true)
    assert.equal(store2.atlasProgress.completedMavenGroups.twisted, true)
    assert.equal(store2.atlasProgress.witnessedMavenTargets['feared:cortex'], true)

    const intlLoad = await intlRepo.load()
    assert.equal(intlLoad.exists, false, '国际服应按区服独立隔离')
    // 确认无残留 .tmp 临时文件
    const leftoverTmp = fs.readdirSync(tmpDir).filter((name) => name.endsWith('.tmp'))
    assert.deepEqual(leftoverTmp, [])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('AtlasPassivesRefreshService 严格按「聚焦→回车粘贴回车→恢复剪贴板→等待新日志→切回主窗」执行，含超时与未连接降级', async () => {
  const trace = []
  let clipText = 'existing-user-clipboard'
  const clipboard = {
    readText: () => clipText,
    writeText: (val) => {
      trace.push(`clipboard.write:${val}`)
      clipText = val
    }
  }

  const eventListeners = new Set()
  let rev = 3
  const fakeClientEvents = {
    async ensureStarted() { trace.push('clientEvents.ensureStarted'); return { state: 'started', logPath: 'C:\\Client.txt' } },
    async getStatus() { return { state: 'started', logPath: 'C:\\Client.txt' } },
    getAtlasPassivesRevision: () => rev,
    onEvent(cb) { eventListeners.add(cb); return () => eventListeners.delete(cb) }
  }

  const freshSnap = parseLatestAtlasPassivesFromLogText(EN_330_SAMPLE.join('\n'))
  const service = new AtlasPassivesRefreshService({
    platform: 'win32',
    clipboard,
    clientEvents: fakeClientEvents,
    pythonPathProvider: () => 'C:\\python.exe',
    waitImpl: async () => {},
    postActivateDelayMs: 0,
    postPasteRestoreDelayMs: 0,
    responseTimeoutMs: 500,
    windowActivation: {
      async activateGame() { trace.push('activateGame'); return { success: true, code: 'game-activated' } },
      async activateMain() { trace.push('activateMain'); return { success: true, code: 'main-activated' } },
      gameFailureMessage: (r) => r?.message || 'failed'
    },
    execChatPaste: async () => {
      trace.push(`execChatPaste:${clipText}`)
      assert.equal(clipText, ATLAS_PASSIVES_CHAT_COMMAND)
      // 模拟游戏输出新的 /atlaspassives 块
      setTimeout(() => {
        rev += 1
        for (const cb of eventListeners) {
          cb({ type: 'atlas-passives', revision: rev, data: freshSnap, receivedAt: '2026-12-30T01:02:11.000Z' })
        }
      }, 15)
      return { ok: true, channel: 'elevated' }
    }
  })

  const okRes = await service.refreshAtlasPassives()
  assert.equal(okRes.ok, true)
  assert.equal(okRes.data.totalPoints, 142)
  assert.equal(okRes.revision, 4)
  assert.equal(clipText, 'existing-user-clipboard', '发送完成后必须恢复用户原有剪贴板')
  assert.deepEqual(trace, [
    'clientEvents.ensureStarted',
    'activateGame',
    'clipboard.write:/atlaspassives',
    'execChatPaste:/atlaspassives',
    'clipboard.write:existing-user-clipboard',
    'activateMain'
  ])

  // 超时兜底：发送后无日志返回，不破坏已有进度且仍恢复剪贴板与主窗口
  let mainRestoredOnTimeout = false
  const timeoutService = new AtlasPassivesRefreshService({
    platform: 'win32',
    clipboard,
    clientEvents: fakeClientEvents,
    pythonPathProvider: () => 'C:\\python.exe',
    waitImpl: async () => {},
    postActivateDelayMs: 0,
    postPasteRestoreDelayMs: 0,
    responseTimeoutMs: 200,
    windowActivation: {
      async activateGame() { return { success: true, code: 'game-activated' } },
      async activateMain() { mainRestoredOnTimeout = true; return { success: true } },
      gameFailureMessage: () => 'err'
    },
    execChatPaste: async () => ({ ok: true })
  })
  const timeoutRes = await timeoutService.refreshAtlasPassives()
  assert.equal(timeoutRes.ok, false)
  assert.equal(timeoutRes.code, 'TIMEOUT')
  assert.equal(timeoutRes.sent, true)
  assert.equal(clipText, 'existing-user-clipboard')
  assert.equal(mainRestoredOnTimeout, true)

  // 未运行游戏：返回 GAME_NOT_FOUND + fallbackCopy，Store 自动降级复制到剪贴板
  const notRunningService = new AtlasPassivesRefreshService({
    platform: 'win32',
    clipboard,
    clientEvents: fakeClientEvents,
    pythonPathProvider: () => 'C:\\python.exe',
    windowActivation: {
      async activateGame() { return { success: false, code: 'game-not-found' } },
      async activateMain() { return { success: true } },
      gameFailureMessage: () => '未检测到运行中的游戏'
    }
  })
  const notRunningRes = await notRunningService.refreshAtlasPassives()
  assert.equal(notRunningRes.ok, false)
  assert.equal(notRunningRes.code, 'GAME_NOT_FOUND')
  assert.equal(notRunningRes.fallbackCopy, true)

  setActivePinia(createPinia())
  const store = useChallengesStore()
  let copiedCmd = ''
  const storeFallbackRes = await store.refreshAtlasPassives({
    refreshImpl: () => Promise.resolve(notRunningRes),
    copyImpl: async (cmd) => { copiedCmd = cmd; return true }
  })
  assert.equal(storeFallbackRes.ok, false)
  assert.equal(storeFallbackRes.copied, true)
  assert.equal(copiedCmd, '/atlaspassives')
})

test('Python price_copy_helper.py send_chat_paste_keys 严格按回车→Ctrl+V→回车顺序且高权限 operationId 全部在白名单中', () => {
  // 校验所有使用的 operationId 均在 broker.js 与 host.py 白名单中
  assert.equal(ELEVATED_OPERATION_IDS.includes('window.activate-game'), true)
  assert.equal(ELEVATED_OPERATION_IDS.includes('price.copy-item'), true)
  const hostSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/assets/elevated-automation-host/host.py'), 'utf8')
  assert.match(hostSrc, /"window\.activate-game":\s*OperationSpec\("activate_game_window\.py"\)/)
  assert.match(hostSrc, /"price\.copy-item":\s*OperationSpec\("price_copy_helper\.py",\s*releases_modifiers_on_stop=True\)/)

  // 用 Python 验证 send_chat_paste_keys 的按键序列严格为 Enter down/up -> Ctrl down -> V down/up -> Ctrl up -> Enter down/up
  const pythonScript = `
import sys
sys.path.insert(0, r"${path.join(ROOT_DIR, 'src/assets/scripts').replaceAll('\\', '\\\\')}")
import price_copy_helper as helper

class FakeUser32:
    def __init__(self):
        self.events = []
    def GetAsyncKeyState(self, vk):
        return 0
    def MapVirtualKeyW(self, vk, mode):
        return {0x0D: 0x1C, 0x11: 0x1D, 0x56: 0x2F}.get(vk, 0)
    def keybd_event(self, vk, scan, flags, extra):
        self.events.append((vk, scan, flags))

sleeps = []
u32 = FakeUser32()
ok = helper.send_chat_paste_keys(u32, sleep_fn=sleeps.append)
assert ok is True
expected = [
    (0x0D, 0x1C, 0),
    (0x0D, 0x1C, 2),
    (0x11, 0x1D, 0),
    (0x56, 0x2F, 0),
    (0x56, 0x2F, 2),
    (0x11, 0x1D, 2),
    (0x0D, 0x1C, 0),
    (0x0D, 0x1C, 2),
]
assert u32.events == expected, f"unexpected events: {u32.events}"
assert len(sleeps) >= 6, f"missing frame waits: {sleeps}"
print("OK")
`
  const out = execFileSync('python', ['-c', pythonScript], { encoding: 'utf8' }).trim()
  assert.equal(out, 'OK')
})

test('IPC / Preload / Renderer API / ServerIpcPolicy 与全局启动接线对称校验', () => {
  const newChannels = [
    'challenges:load-state',
    'challenges:save-state',
    'challenges:get-atlas-passives-cache',
    'challenges:refresh-atlas-passives',
    'challenges:scan-atlas-passives'
  ]
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  for (const ch of newChannels) {
    assert.equal(serverChannelFailure(cnCtx, ch, false), null, `国服应放行 ${ch}`)
    assert.equal(serverChannelFailure(intlCtx, ch, false), null, `国际服应放行 ${ch}`)
    assert.equal(serverChannelFailure(cnCtx, ch, true)?.code, 'SERVER_SWITCHING', `切服中应拦截 ${ch}`)
  }

  const ipcSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/modules/ipc/challenges.js'), 'utf8')
  const preloadSrc = fs.readFileSync(path.join(ROOT_DIR, 'electron/preload.cjs'), 'utf8')
  const electronApiSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/api/electron.js'), 'utf8')
  const mainRuntimeSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/startup/mainRuntime.js'), 'utf8')

  for (const ch of newChannels) {
    assert.ok(ipcSrc.includes(`'${ch}'`), `ipc/challenges.js 缺少 ${ch}`)
    assert.ok(preloadSrc.includes(`'${ch}'`), `preload.cjs 缺少 ${ch}`)
  }
  assert.ok(ipcSrc.includes("'challenges:atlas-passives-awarded'"))
  assert.ok(preloadSrc.includes("'challenges:atlas-passives-awarded'"))
  for (const method of ['loadState', 'saveState', 'getAtlasPassivesCache', 'refreshAtlasPassives', 'onAtlasPassivesAwarded']) {
    assert.ok(preloadSrc.includes(`${method}:`), `preload.cjs 缺少 challenges.${method}`)
    assert.ok(electronApiSrc.includes(`${method}:`), `src/api/electron.js 缺少 challenges.${method}`)
  }
  assert.match(mainRuntimeSrc, /initGlobalAtlasPassivesListener/)
})

test('P1-1 回归：hydratePersistedState 异步未完成前触发修改与 syncFromOfficial 不销毁老用户 localStorage 也不覆盖已有主进程快照', async () => {
  const catalogOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rulesOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
  const graphOverride = buildAtlasGraph(atlasRaw)

  // 场景 A：老用户首次迁移（主进程无文件 exists: false，历史数据在 localStorage）
  setActivePinia(createPinia())
  const legacyRaw = JSON.stringify({
    schemaVersion: 1,
    manualOverrides: { challenges: { '1': true }, subItems: {} },
    atlasProgress: {
      hasData: true,
      logTime: '2026/12/30 00:57:05',
      totalPoints: 140,
      categories: {
        atlasObjectives: { current: 100, max: 100 },
        uniqueMaps: { current: 10, max: 10 },
        nightmareMaps: { current: 5, max: 5 },
        mavenInvitations: { current: 7, max: 17 },
        eldritchBosses: { current: 18, max: 18 }
      },
      atlasMavenPoints: { current: 5, max: 5 },
      completedMavenGroups: { formed: true },
      witnessedMavenTargets: { 'feared:cortex': true }
    }
  })
  const legacyMap = new Map([[CHALLENGES_STORAGE_KEY, legacyRaw]])
  let legacyOverwriteCount = 0
  const storageA = {
    getItem: (k) => legacyMap.get(k) ?? null,
    setItem: (k, v) => { legacyOverwriteCount += 1; legacyMap.set(k, String(v)) }
  }
  let resolveLoadA = null
  const savedToMainA = []
  const stateApiA = {
    loadState: () => new Promise((resolve) => { resolveLoadA = resolve }),
    saveState: async (state) => { savedToMainA.push(structuredClone(state)); return { ok: true } }
  }

  const storeA = useChallengesStore()
  const loadPromiseA = storeA.ensureLoaded({
    catalogOverride,
    rulesOverride,
    graphOverride,
    skipAutoMarketLoad: true,
    storageOverride: storageA,
    stateApiOverride: stateApiA
  })

  // 在 loadState() 尚未返回前，用户触发手动勾选、改预算和官网同步
  storeA.toggleMavenGroupCompleted('twisted', true)
  storeA.setAtlasBudget(135)
  const syncPromiseA = storeA.syncFromOfficial({
    interactive: false,
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-30T02:00:00.000Z',
      accountName: 'Tester',
      atlasPoints: 142,
      synced: { challenges: { '2': { completed: true, current: 1, target: 1 } }, subItems: {} }
    })
  })

  assert.equal(legacyOverwriteCount, 0, '水合完成前绝不可回写覆写老用户 localStorage')
  assert.equal(legacyMap.get(CHALLENGES_STORAGE_KEY), legacyRaw)

  resolveLoadA({ ok: true, exists: false, state: null })
  await Promise.all([loadPromiseA, syncPromiseA])
  await storeA.flushPendingPersist()

  assert.equal(legacyOverwriteCount, 0, '迁移落盘至主进程后仍不回写破坏 localStorage')
  assert.equal(storeA.manualOverrides.challenges['1'], true, '老用户 localStorage 历史勾选必须保留')
  assert.equal(storeA.atlasProgress.completedMavenGroups.formed, true, '老用户历史贤主组勾选必须保留')
  assert.equal(storeA.atlasProgress.completedMavenGroups.twisted, true, '水合前新勾选贤主组必须保留')
  assert.equal(storeA.atlasProgress.witnessedMavenTargets['feared:cortex'], true, '老用户见证记录必须保留')
  assert.equal(storeA.atlasProgress.totalPoints, 142, '合并后总点数应正确重算')
  assert.equal(storeA.atlasBudgetOverride, 135, '水合前修改的预算必须保留')
  assert.equal(storeA.syncedData.atlasPoints, 142, 'syncFromOfficial 结果必须保留')
  assert.ok(savedToMainA.length >= 1)
  const finalSavedA = savedToMainA[savedToMainA.length - 1]
  assert.equal(finalSavedA.manualOverrides.challenges['1'], true)
  assert.equal(finalSavedA.atlasProgress.completedMavenGroups.formed, true)
  assert.equal(finalSavedA.atlasProgress.completedMavenGroups.twisted, true)
  assert.equal(finalSavedA.syncedData.atlasPoints, 142)

  // 场景 B：已有主进程文件 exists: true，水合前并发触发手动勾选与 syncFromOfficial
  setActivePinia(createPinia())
  let resolveLoadB = null
  const savedToMainB = []
  const stateApiB = {
    loadState: () => new Promise((resolve) => { resolveLoadB = resolve }),
    saveState: async (state) => { savedToMainB.push(structuredClone(state)); return { ok: true } }
  }
  const storeB = useChallengesStore()
  const loadPromiseB = storeB.ensureLoaded({
    catalogOverride,
    rulesOverride,
    graphOverride,
    skipAutoMarketLoad: true,
    storageOverride: { getItem: () => null, setItem: () => { throw new Error('不应写 localStorage') } },
    stateApiOverride: stateApiB
  })

  storeB.toggleMavenTargetWitnessed('forgotten:rewritten', true)
  const syncPromiseB = storeB.syncFromOfficial({
    interactive: false,
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-30T03:00:00.000Z',
      accountName: 'TesterB',
      atlasPoints: 144,
      synced: { challenges: { '3': { completed: true, current: 1, target: 1 } }, subItems: {} }
    })
  })

  resolveLoadB({
    ok: true,
    exists: true,
    state: {
      schemaVersion: 1,
      manualOverrides: { challenges: { '7': true }, subItems: {} },
      atlasProgress: {
        hasData: true,
        logTime: '2026/12/30 00:57:05',
        totalPoints: 138,
        completedMavenGroups: {},
        witnessedMavenTargets: { 'feared:elder': true }
      }
    }
  })
  await Promise.all([loadPromiseB, syncPromiseB])
  await storeB.flushPendingPersist()

  assert.equal(storeB.manualOverrides.challenges['7'], true)
  assert.equal(storeB.atlasProgress.witnessedMavenTargets['feared:elder'], true)
  assert.equal(storeB.atlasProgress.witnessedMavenTargets['forgotten:rewritten'], true)
  assert.equal(storeB.syncedData.atlasPoints, 144)
  const finalSavedB = savedToMainB[savedToMainB.length - 1]
  assert.equal(finalSavedB.atlasProgress.witnessedMavenTargets['forgotten:rewritten'], true)
  assert.equal(finalSavedB.syncedData.atlasPoints, 144)
})

test('P1-2 回归：persistState 在 saveState resolve 微任务间隙连续写入绝不丢最后一次修改', async () => {
  setActivePinia(createPinia())
  const catalogOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rulesOverride = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
  const graphOverride = buildAtlasGraph(atlasRaw)

  const writtenBudgets = []
  let firstResolve = null
  const stateApi = {
    loadState: async () => ({ ok: true, exists: false, state: null }),
    saveState: (payload) => {
      writtenBudgets.push(payload.atlasBudgetOverride)
      if (payload.atlasBudgetOverride === 110 && !firstResolve) {
        return new Promise((resolve) => { firstResolve = () => resolve({ ok: true }) })
      }
      return Promise.resolve({ ok: true })
    }
  }

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride,
    rulesOverride,
    graphOverride,
    skipAutoMarketLoad: true,
    storageOverride: { getItem: () => null, setItem: () => {} },
    stateApiOverride: stateApi
  })
  // 先等待首次冷启动锁定快照落盘完成，再测试连续修改预算的微任务队列无丢写
  await store.flushPendingPersist()
  writtenBudgets.length = 0

  // P1 开始落盘
  store.setAtlasBudget(110)
  await Promise.resolve()
  assert.deepEqual(writtenBudgets, [110])

  // 在 P1 resolve 后的同一微任务链间隙立即触发 P2（复现原 .finally() 漏写窗口）
  firstResolve()
  await Promise.resolve()
  store.setAtlasBudget(125)
  await store.flushPendingPersist()

  assert.equal(writtenBudgets[writtenBudgets.length - 1], 125, '最后一次修改 125 必须成功落盘，绝不可滞留内存')
})

test('P1-3 回归：主动一键刷新 refreshAtlasPassives 拿到游戏实时快照应纠偏高估误勾，而非被 points_regressed 拦截；历史扫描仍保持防倒退', async () => {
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

  // 1. 先有昨晚 00:57 的 138 点旧日志，玩家今天误勾了 3 组导致本地偏高为 144 点
  const snap138 = parseLatestAtlasPassivesFromLogText(REAL_CN_330_SAMPLE.join('\n'))
  assert.equal(store.applyAtlasPassivesSnapshot(snap138, { source: 'log' }).applied, true)
  store.toggleMavenGroupCompleted('formed', true)
  store.toggleMavenGroupCompleted('twisted', true)
  store.toggleMavenGroupCompleted('feared', true)
  assert.equal(store.atlasProgress.totalPoints, 144)

  // 2. 历史尾行扫描/缓存回放（非 force）依然拦截 142 < 144 倒退，不误清手动勾选
  const liveSnap142 = parseLatestAtlasPassivesFromLogText(EN_330_SAMPLE.join('\n'))
  const scanRes = await store.scanAtlasPassivesFromLog({
    scanImpl: async () => ({ ok: true, data: liveSnap142 })
  })
  assert.equal(scanRes.applied, false)
  assert.equal(scanRes.stale, true)
  assert.equal(scanRes.applyReason, 'points_regressed')
  assert.equal(store.atlasProgress.completedMavenGroups.feared, true)

  // 3. 主动一键刷新 refreshAtlasPassives（期间 live 通道并发推送同一 revision）→ 必须以游戏实时权威结果纠偏为 142 点、仅 2 组完成
  let emitLiveAtlas = null
  store.initGlobalAtlasPassivesListener({
    onAtlasPassivesSubscribe: (cb) => { emitLiveAtlas = cb; return () => { emitLiveAtlas = null } },
    onAtlasPassivesAwardedSubscribe: () => () => {},
    onClientSnapshotSubscribe: () => () => {},
    cacheImpl: async () => ({ ok: false }),
    storageOverride
  })

  const refreshRes = await store.refreshAtlasPassives({
    refreshImpl: async () => {
      // 模拟主进程在刷新返回前先广播了 atlas-passives-updated
      emitLiveAtlas?.({ data: liveSnap142, revision: 12 })
      await new Promise((r) => setTimeout(r, 10))
      return { ok: true, data: liveSnap142, revision: 12, refreshedAt: '2026-12-30T01:02:11.000Z' }
    }
  })

  assert.equal(refreshRes.ok, true)
  assert.equal(refreshRes.applied, true)
  assert.equal(refreshRes.stale, false)
  assert.equal(store.atlasProgress.totalPoints, 142, '主动刷新必须以游戏实时输出纠偏高估手勾')
  assert.equal(store.atlasProgress.completedMavenGroups.formed, true)
  assert.equal(store.atlasProgress.completedMavenGroups.twisted, true)
  assert.equal(store.atlasProgress.completedMavenGroups.feared, false, '误勾的恐惧组应被实时日志纠偏清回 false')
  assert.deepEqual(store.atlasProgress.manualCompletedMavenGroups, {})
  store.disposeGlobalAtlasPassivesListener()
})

test('边界兜底回归：Client.txt 处于 waiting/stopped 状态不盲发指令，且 execFile 异常 code=null 不误判为退出码 0', async () => {
  let pasteCalled = false
  const waitingService = new AtlasPassivesRefreshService({
    platform: 'win32',
    clipboard: { readText: () => '', writeText: () => {} },
    clientEvents: {
      async ensureStarted() { return { state: 'waiting', logPath: 'C:\\Old\\Client.txt' } },
      async getStatus() { return { state: 'waiting', logPath: 'C:\\Old\\Client.txt' } },
      getAtlasPassivesRevision: () => 0,
      onEvent: () => () => {}
    },
    windowActivation: {
      async activateGame() { return { success: true, code: 'game-activated' } },
      async activateMain() { return { success: true } },
      gameFailureMessage: () => 'err'
    },
    execChatPaste: async () => { pasteCalled = true; return { ok: true } },
    postActivateDelayMs: 0,
    responseTimeoutMs: 200
  })
  const waitingRes = await waitingService.refreshAtlasPassives()
  assert.equal(waitingRes.ok, false)
  assert.equal(waitingRes.code, 'LOG_NOT_READY')
  assert.equal(pasteCalled, false, '日志未处于 started/resyncing 时不得盲发聊天按键')

  // 行为验证 runLocalChatPaste 在 execFile 超时/被杀（error.code === null）时绝不误判为 exitCode=0
  const killedRes = await runLocalChatPaste({
    pythonPath: 'C:\\python.exe',
    scriptPath: 'C:\\price_copy_helper.py',
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('Command timed out'), { code: null, killed: true, signal: 'SIGTERM' }), '', '')
    }
  })
  assert.equal(killedRes.exitCode, 1)
  const adminRes = await runLocalChatPaste({
    pythonPath: 'C:\\python.exe',
    scriptPath: 'C:\\price_copy_helper.py',
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('Elevation required'), { code: 24 }), '', '')
    }
  })
  assert.equal(adminRes.exitCode, 24)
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

test('#33 异界天赋与贤主之邀重叠规划：0/40、17/40 全吸收移除兜底卡、39/40 净残余估算与部分残余不插队', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))
  const atlasRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8'))
  const atlasGraph = buildAtlasGraph(atlasRaw)

  // 1. 0/40 场景：#33 重叠映射到开图/守卫/起源者/传奇/梦魇/巅峰 6 个在途波次，无重复算图、无 wave_cleanup_atlas_33
  const plan0 = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {},
    atlasGraph,
    lang: 'zh'
  })
  assert.equal(plan0.waves.some((w) => w.id === 'wave_cleanup_atlas_33'), false, '0/40 不应生成独立 #33 兜底卡')
  assert.deepEqual(plan0.waves.find((w) => w.id === 'wave_atlas_progression')?.atlasOverlap?.categories, ['atlasObjectives'])
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.mavenGroupIds,
    ['formed', 'twisted', 'elderslayers', 'forgotten']
  )
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.categories,
    ['atlasMavenPoints']
  )
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_originator_mirage')?.atlasOverlap?.mavenGroupIds,
    ['remembered']
  )
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_originator_mirage')?.atlasOverlap?.categories,
    ['eldritchOriginator']
  )
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_unique_and_league_bosses')?.atlasOverlap?.categories,
    ['uniqueMaps']
  )
  const nmWave0 = plan0.waves.find((w) => w.id === 'wave_nightmare_t17')
  assert.deepEqual(nmWave0?.atlasOverlap?.categories, ['nightmareMaps'])
  assert.match(nmWave0?.atlasOverlap?.summaryText || '', /另 2 种/)
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_pinnacle_finale')?.atlasOverlap?.mavenGroupIds,
    ['feared']
  )
  assert.deepEqual(
    plan0.waves.find((w) => w.id === 'wave_pinnacle_finale')?.atlasOverlap?.categories,
    ['eldritchPinnacle']
  )
  assert.ok(plan0.summary.savedMaps >= 0)

  // 2. 17/40 典型实机场景（138/150 仅差 12 点贤主之邀）：wave_cleanup_atlas_33 被完全吸收移除，无波次 2 插队
  const done17 = [1, 2, 3, 4, 5, 6, 7, 10, 11, 14, 15, 16, 17, 19, 20, 22, 25]
  const synced17 = {
    challenges: Object.fromEntries(done17.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: { '33.1': { completed: false, current: 138, target: 150 } },
    atlasPoints: 138
  }
  const atlasMavenOnly = {
    hasData: true,
    ...parseLatestAtlasPassivesFromLogText(REAL_CN_330_SAMPLE.join('\n')),
    completedMavenGroups: {},
    witnessedMavenTargets: {}
  }
  const plan17 = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: { synced: synced17 },
    atlasProgress: atlasMavenOnly,
    atlasGraph,
    lang: 'zh'
  })
  assert.equal(plan17.waves.some((w) => w.id === 'wave_cleanup_atlas_33'), false, '17/40 全被吸收时应移除 wave_cleanup_atlas_33')
  const g17 = plan17.waves.find((w) => w.id === 'wave_guardian_maven')
  const o17 = plan17.waves.find((w) => w.id === 'wave_originator_mirage')
  const p17 = plan17.waves.find((w) => w.id === 'wave_pinnacle_finale')
  assert.deepEqual(g17?.atlasOverlap?.mavenGroupIds, ['formed', 'twisted', 'elderslayers', 'forgotten'])
  assert.equal(g17?.atlasOverlap?.kiracReminder, true)
  assert.deepEqual(o17?.atlasOverlap?.mavenGroupIds, ['remembered'])
  assert.match(o17?.mapSetup?.mapHint || '', /3 张回忆终点图开贤主见证/)
  const rememberedAct = o17?.executionGuide?.actions?.find((a) => a.key === 'atlas_overlap_remembered_maven')
  assert.ok(rememberedAct, 'o17.executionGuide.actions 应包含 atlas_overlap_remembered_maven')
  assert.match(rememberedAct.note || '', /回响/)
  assert.ok(
    (rememberedAct.details || []).some((d) => /回响/.test(d.note || '')),
    'atlas_overlap_remembered_maven 的悬停 details 应保留勿错买回响提醒'
  )
  assert.deepEqual(p17?.atlasOverlap?.mavenGroupIds, ['feared'])
  assert.match(p17?.mapSetup?.mapHint || '', /贤主见证/)
  assert.match(p17?.mapSetup?.mapHint || '', /终极裂界者/)
  // 传奇与梦魇已满，不应误挂 atlasOverlap
  assert.equal(plan17.waves.find((w) => w.id === 'wave_unique_and_league_bosses')?.atlasOverlap, null)
  assert.equal(plan17.waves.find((w) => w.id === 'wave_nightmare_t17')?.atlasOverlap, null)
  assert.ok(plan17.summary.estimatedTotalMaps < 210, `消除重复 24 图后总图数应显著下降，实际 ${plan17.summary.estimatedTotalMaps}`)

  // 3. 39/40 仅剩 #33：wave_cleanup_atlas_33 正常生成（targeted, atlasPlan===null），且按未见证目标精确估算
  const done39 = Object.fromEntries(
    catalog.challenges
      .filter((c) => c.index !== 33)
      .map((c) => [String(c.index), { completed: true, current: c.requiredCount || 1, target: c.requiredCount || 1 }])
  )
  const plan39Full = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: { synced: { challenges: done39, subItems: { '33.1': { completed: false, current: 138, target: 150 } }, atlasPoints: 138 } },
    atlasProgress: atlasMavenOnly,
    atlasGraph,
    lang: 'zh'
  })
  const w39 = plan39Full.waves.find((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(w39)
  assert.equal(w39.waveKind, 'targeted')
  assert.equal(w39.atlasPlan, null)
  assert.equal(w39.atlasOverlap?.mavenGroupIds?.length, 6)
  assert.equal(w39.estimatedMaps, 23, '全未见证 6 组（恐惧终极裂界双吃减 1）应精确估 23 场')

  const plan39Witnessed = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: { synced: { challenges: done39, subItems: { '33.1': { completed: false, current: 138, target: 150 } }, atlasPoints: 138 } },
    atlasProgress: {
      ...atlasMavenOnly,
      witnessedMavenTargets: {
        'formed:hydra': true,
        'formed:minotaur': true,
        'forgotten:rewritten': true
      }
    },
    atlasGraph,
    lang: 'zh'
  })
  assert.equal(
    plan39Witnessed.waves.find((w) => w.id === 'wave_cleanup_atlas_33')?.estimatedMaps,
    20,
    '勾选 3 个见证目标后估图数应精确减 3'
  )

  // 4. 部分重叠波次已完成但留有净残余（A：守卫波次已完成，仅剩 forgotten 残余，remembered/feared 仍被吸收）
  const doneWithGuardianCleared = [...done17, 30, 32, 40]
  const syncedGuardianDone = {
    challenges: Object.fromEntries(doneWithGuardianCleared.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: { '33.1': { completed: false, current: 144, target: 150 } },
    atlasPoints: 144
  }
  const atlasOnlyForgottenAndOthers = {
    hasData: true,
    totalPoints: 144,
    categories: {
      atlasObjectives: { current: 100, max: 100 },
      uniqueMaps: { current: 10, max: 10 },
      nightmareMaps: { current: 5, max: 5 },
      mavenInvitations: { current: 11, max: 17 },
      eldritchBosses: { current: 18, max: 18 }
    },
    atlasMavenPoints: { current: 5, max: 5 },
    completedMavenGroups: { formed: true, twisted: true, elderslayers: true },
    witnessedMavenTargets: {}
  }
  const planResidualForgotten = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: { synced: syncedGuardianDone },
    atlasProgress: atlasOnlyForgottenAndOthers,
    atlasGraph,
    lang: 'zh'
  })
  const wResForgotten = planResidualForgotten.waves.find((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(wResForgotten, '守卫波次完成后剩余 forgotten 应生成瘦身兜底卡')
  assert.equal(wResForgotten.waveKind, 'targeted')
  assert.equal(wResForgotten.atlasPlan, null)
  assert.deepEqual(wResForgotten.atlasOverlap?.mavenGroupIds, ['forgotten'], '兜底卡只应包含未被吸收的 forgotten')
  assert.equal(wResForgotten.estimatedMaps, 4, '仅剩 forgotten 4 图应估 4 图')
  assert.ok(wResForgotten.difficulty >= 3, '中后期贤主残余 difficulty 必须 >= 3')
  const firstThreadWaveIdx = planResidualForgotten.waves.findIndex((w) => w.stageType === 'thread_combo')
  const cleanupIdx = planResidualForgotten.waves.findIndex((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(firstThreadWaveIdx >= 0 && cleanupIdx > firstThreadWaveIdx, '中后期残余兜底卡绝不可插队到 8 丝线波次之前')

  // 4B. #37 梦魇波次已完成但仍差 2 张梦魇图（nightmareMaps = 3/5），其余已吸收或满点
  const doneWithNightmareCleared = [...done17, 37]
  const syncedNmDone = {
    challenges: Object.fromEntries(doneWithNightmareCleared.map((idx) => [String(idx), { completed: true, current: 1, target: 1 }])),
    subItems: { '33.1': { completed: false, current: 136, target: 150 } },
    atlasPoints: 136
  }
  const atlasNmResidual = {
    ...atlasMavenOnly,
    totalPoints: 136,
    categories: {
      ...atlasMavenOnly.categories,
      nightmareMaps: { current: 3, max: 5 }
    }
  }
  const planResidualNm = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: { synced: syncedNmDone },
    atlasProgress: atlasNmResidual,
    atlasGraph,
    lang: 'zh'
  })
  const wResNm = planResidualNm.waves.find((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(wResNm, '#37 已完成但梦魇图 3/5 时应生成梦魇净残余兜底卡')
  assert.deepEqual(wResNm.atlasOverlap?.mavenGroupIds, [], '6 组贤主已被在途波次吸收，兜底卡不应重复包含贤主组')
  assert.deepEqual(wResNm.atlasOverlap?.categories, ['nightmareMaps'])
  assert.equal(wResNm.estimatedMaps, 2, '仅差 2 张梦魇图应估 2 图')
  assert.equal(wResNm.mapSetup.mapPool, 'nightmare')
  assert.ok(wResNm.difficulty >= 3, '梦魇净残余不得插队到前期')
  const firstThreadIdxNm = planResidualNm.waves.findIndex((w) => w.stageType === 'thread_combo')
  const cleanupIdxNm = planResidualNm.waves.findIndex((w) => w.id === 'wave_cleanup_atlas_33')
  assert.ok(cleanupIdxNm > firstThreadIdxNm, '梦魇净残余应排在 8 丝线刷图波次之后')
})

test('#34/#39 多选在恐惧(feared)未完成时适度正向加权且不硬锁（兼顾已见证与已有进度）', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8'))
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8'))

  // 1. 默认 #33 未完成且恐惧未完成：#39 选 3 位难度 4 恐惧首领(裂界/维纳留斯/塑界)，#34 补齐希鲁斯与惊怖实现一战双吃/三吃
  const planFearedPending = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {},
    atlasProgress: { hasData: false, completedMavenGroups: {}, witnessedMavenTargets: {} }
  })
  assert.deepEqual(planFearedPending.selectedChoices[39], ['39.2', '39.6', '39.7'])
  assert.deepEqual(new Set(planFearedPending.selectedChoices[34]), new Set(['34.1', '34.2', '34.6', '34.7', '34.8']))

  // 2. 不硬锁校验 A：当恐惧已完成（completedMavenGroups.feared = true）时，恢复默认低难优先（不再强推希鲁斯/惊怖）
  const planFearedDone = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {},
    atlasProgress: { hasData: false, completedMavenGroups: { feared: true }, witnessedMavenTargets: {} }
  })
  assert.equal(planFearedDone.selectedChoices[34].includes('34.1'), false, '恐惧已完成后不应再推难度 4 希鲁斯')
  assert.equal(planFearedDone.selectedChoices[34].includes('34.8'), false, '恐惧已完成后不应再推难度 4 惊怖化形')
  assert.ok(planFearedDone.selectedChoices[34].includes('34.4') && planFearedDone.selectedChoices[34].includes('34.5'))

  // 3. 不硬锁校验 B：单独勾选 feared:sirus 已见证后，#34 立即释放希鲁斯名额给更简单的焚界者(34.4)
  const planSirusWitnessed = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {},
    atlasProgress: { hasData: false, completedMavenGroups: {}, witnessedMavenTargets: { 'feared:sirus': true } }
  })
  assert.equal(planSirusWitnessed.selectedChoices[34].includes('34.1'), false, '希鲁斯已见证后应自动退让给更简单首领')
  assert.ok(planSirusWitnessed.selectedChoices[34].includes('34.8'), '未见证的惊怖化形仍享正向加权')

  // 4. 不硬锁校验 C：当用户已手动/同步完成非恐惧首领（如 39.5 灭界者完成、34.4 焚界者完成），绝不破坏已完成进度
  const planWithDoneBosses = buildChallengeGuidePlan({
    catalog,
    rules,
    progressState: {
      synced: {
        challenges: {},
        subItems: {
          '39.5': { completed: true, current: 1, target: 1 },
          '34.4': { completed: true, current: 1, target: 1 },
          '34.5': { completed: true, current: 1, target: 1 }
        }
      }
    },
    atlasProgress: { hasData: false, completedMavenGroups: {}, witnessedMavenTargets: {} }
  })
  assert.equal(planWithDoneBosses.selectedChoices[39].length, 2, '已有 1 个 85 巅峰完成时只再选 2 个')
  assert.equal(planWithDoneBosses.selectedChoices[34].length, 3, '已有 2 个普通巅峰完成时只再选 3 个')
})

test('Pinia Store 边界修复：hasData=false 时手动勾选邀约组/见证目标仍实时传入规划器并重算波次', async () => {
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

  assert.equal(store.atlasProgress.hasData, false)
  assert.deepEqual(
    store.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.mavenGroupIds,
    ['formed', 'twisted', 'elderslayers', 'forgotten']
  )

  // 未读 /atlaspassives（hasData 仍为 false）时手动勾选塑界守卫完成 -> 守卫波次立即剔除 formed
  store.toggleMavenGroupCompleted('formed', true)
  assert.equal(store.atlasProgress.hasData, false)
  assert.deepEqual(
    store.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.mavenGroupIds,
    ['twisted', 'elderslayers', 'forgotten']
  )

  // 手动勾选恐惧组完成 -> 巅峰波次原地隐藏 feared 邀约提示，但不私自改写已锁定的 #34 多选波次内容；
  // 仅当用户显式确认重排顺序（replanWaveOrder）后才按最新贤主进度重算 #34 多选
  store.toggleMavenGroupCompleted('feared', true)
  assert.deepEqual(store.waves.find((w) => w.id === 'wave_pinnacle_finale')?.atlasOverlap?.mavenGroupIds, [])
  assert.equal(store.plan?.selectedChoices?.[34]?.includes('34.1'), true, '勾选贤主组不得私自改写已锁定的 #34 内容')
  store.replanWaveOrder()
  assert.equal(store.plan?.selectedChoices?.[34]?.includes('34.1'), false, '显式重排后应按已完成恐惧取消 34.1 加权')

  // 取消恐惧组完成并仅勾选 feared:sirus 已见证 -> 显式重排后实时生效
  store.toggleMavenGroupCompleted('feared', false)
  store.replanWaveOrder()
  assert.equal(store.plan?.selectedChoices?.[34]?.includes('34.1'), true)
  store.toggleMavenTargetWitnessed('feared:sirus', true)
  assert.equal(store.plan?.selectedChoices?.[34]?.includes('34.1'), true, '勾选见证不得私自改写已锁定波次内容')
  store.replanWaveOrder()
  assert.equal(store.plan?.selectedChoices?.[34]?.includes('34.1'), false)
})

test('国际服三语 /atlaspassives 完整回归：官方英文 Map Completion、官方繁体中文（zh-TW）与第三方繁转简汉化（舆图/释界）', async () => {
  // 1) 国际服官方英文真实 ClientStrings（Unique Map Completion / Nightmare Map Completion）
  const officialEnSample = [
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : 144 total Atlas Passive Skill points (144 allocated)',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : 100/100 points from Atlas Bonus Objectives',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : 10/10 points from Unique Map Completion',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : 5/5 points from Nightmare Map Completion',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : 29/35 points from quests:',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (3/3 from The Eater of Worlds)',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (3/3 from The Searing Exarch)',
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (4/4 from The Elder)',
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (5/5 from Maven's Invitation: The Atlas)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (2/2 from Maven's Invitation: The Formed)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (2/2 from Maven's Invitation: The Twisted)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (2/2 from Maven's Invitation: The Forgotten)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (0/2 from Maven's Invitation: The Remembered)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (0/2 from Maven's Invitation: The Feared)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (0/2 from Maven's Invitation: The Elderslayers)",
    "2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (2/2 from The Maven's Game)",
    '2026/12/31 10:55:50 123456 2eb0cd90 [INFO Client 30001] : (6/6 from Threads of the Originator)'
  ]
  const parsedEn = parseLatestAtlasPassivesFromLogText(officialEnSample.join('\n'))
  assert.ok(parsedEn)
  assert.equal(parsedEn.totalPoints, 144)
  assert.deepEqual(parsedEn.categories.atlasObjectives, { current: 100, max: 100 })
  assert.deepEqual(parsedEn.categories.uniqueMaps, { current: 10, max: 10 })
  assert.deepEqual(parsedEn.categories.nightmareMaps, { current: 5, max: 5 })
  assert.deepEqual(parsedEn.categories.mavenInvitations, { current: 11, max: 17 })
  assert.deepEqual(parsedEn.categories.eldritchBosses, { current: 18, max: 18 })
  assert.deepEqual(parsedEn.completedMavenGroups, ['formed', 'twisted', 'forgotten'])

  // 2) 国际服官方繁体中文（zh-TW）真实 ClientStrings 17 行
  const officialTwSample = [
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : 140 總輿圖天賦點（139 點已分配）',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : 100/100 點來自輿圖特殊目標',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : 10/10 來自完成傳奇地圖的點數',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : 5/5 來自完成夢魘地圖的點數',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : 25/35 點來自任務：',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (3/3 來自 吞噬天地)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (3/3 來自 灼烙總督)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (4/4 來自 異界尊師)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (5/5 來自 釋界之邀：輿圖)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (2/2 來自 釋界之邀：塑型)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (0/2 來自 釋界之邀：扭曲)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (0/2 來自 釋界之邀：遺忘)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (0/2 來自 釋界之邀：返憶)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (0/2 來自 釋界之邀：恐懼)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (0/2 來自 釋界之邀：尊師殺手)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (2/2 來自 釋界的遊戲)',
    '2026/12/31 10:55:51 123456 2eb0cd90 [INFO Client 30002] : (6/6 來自 開創者綢帶)'
  ]
  const parsedTw = parseLatestAtlasPassivesFromLogText(officialTwSample.join('\n'))
  assert.ok(parsedTw)
  assert.equal(parsedTw.totalPoints, 140)
  assert.equal(parsedTw.allocatedPoints, 139)
  assert.deepEqual(parsedTw.categories.atlasObjectives, { current: 100, max: 100 })
  assert.deepEqual(parsedTw.categories.uniqueMaps, { current: 10, max: 10 })
  assert.deepEqual(parsedTw.categories.nightmareMaps, { current: 5, max: 5 })
  assert.deepEqual(parsedTw.categories.mavenInvitations, { current: 7, max: 17 })
  assert.deepEqual(parsedTw.categories.eldritchBosses, { current: 18, max: 18 })
  assert.deepEqual(parsedTw.completedMavenGroups, ['formed'])
  assert.deepEqual(parsedTw.incompleteMavenGroups, ['twisted', 'forgotten', 'remembered', 'feared', 'elderslayers'])
  assert.deepEqual(parsedTw.eldritchQuests, {
    eater: { current: 3, max: 3 },
    exarch: { current: 3, max: 3 },
    elder: { current: 4, max: 4 },
    mavenGame: { current: 2, max: 2 },
    originator: { current: 6, max: 6 }
  })

  // 3) 国际服第三方繁转简汉化（zh-CN 编年史简转：舆图天赋点 / 释界之邀 / 吞噬天地 / 灼烙总督 / 异界尊师 / 开创者绸带）
  const intlSimplifiedPatchSample = [
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : 146 总舆图天赋点（146 点已分配）',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : 100/100 点来自舆图特殊目标',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : 10/10 来自完成传奇地图的点数',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : 5/5 来自完成梦魇地图的点数',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : 31/35 点来自任务：',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (3/3 来自 吞噬天地)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (3/3 来自 灼烙总督)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (4/4 来自 异界尊师)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (5/5 来自 释界之邀：舆图)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (2/2 来自 释界之邀：塑型)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (2/2 来自 释界之邀：扭曲)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (2/2 来自 释界之邀：遗忘)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (2/2 来自 释界之邀：返忆)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (0/2 来自 释界之邀：恐惧)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (0/2 来自 释界之邀：尊师杀手)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (2/2 来自 释界的游戏)',
    '2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] : (6/6 来自 开创者绸带)'
  ]
  const parsedIntlZh = parseLatestAtlasPassivesFromLogText(intlSimplifiedPatchSample.join('\n'))
  assert.ok(parsedIntlZh)
  assert.equal(parsedIntlZh.totalPoints, 146)
  assert.deepEqual(parsedIntlZh.categories.mavenInvitations, { current: 13, max: 17 })
  assert.deepEqual(parsedIntlZh.categories.eldritchBosses, { current: 18, max: 18 })
  assert.deepEqual(parsedIntlZh.completedMavenGroups, ['formed', 'twisted', 'forgotten', 'remembered'])
  assert.deepEqual(parsedIntlZh.incompleteMavenGroups, ['feared', 'elderslayers'])

  // 4) 繁体/简转伪造聊天一律拒收
  assert.equal(
    parseAtlasPassivesLine('2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] #BadGuy: 150 總輿圖天賦點（150 點已分配）'),
    null
  )
  assert.equal(
    parseAtlasPassivesLine('2026/12/31 10:55:52 123456 2eb0cd90 [INFO Client 30003] @From Fake: 150 总舆图天赋点（150 点已分配）'),
    null
  )

  // 5) 真实 Client.txt 追加写入 -> ClientLogTailer 轮询 -> ClientEventsService 组装 -> AtlasPassivesRefreshService 实时返回成功
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-passives-intl-test-'))
  const logPath = path.join(tmpDir, 'Client.txt')
  fs.writeFileSync(logPath, '', 'utf8')
  const eventsService = new ClientEventsService({
    settings: {
      async get() { return { version: 1, enabled: true, logPath } },
      async save(v) { return { version: 1, enabled: true, logPath, ...v } }
    },
    selectFile: async () => ''
  })
  try {
    const refreshService = new AtlasPassivesRefreshService({
      platform: 'win32',
      clipboard: { readText: () => '', writeText: () => {} },
      clientEvents: eventsService,
      pythonPathProvider: () => 'C:\\python.exe',
      waitImpl: async () => {},
      postActivateDelayMs: 0,
      postPasteRestoreDelayMs: 0,
      responseTimeoutMs: 2500,
      windowActivation: {
        async activateGame() { return { success: true, code: 'game-activated' } },
        async activateMain() { return { success: true, code: 'main-activated' } },
        gameFailureMessage: () => 'err'
      },
      execChatPaste: async () => {
        setTimeout(() => {
          fs.appendFileSync(logPath, intlSimplifiedPatchSample.join('\n') + '\n', 'utf8')
        }, 30)
        return { ok: true, channel: 'local' }
      }
    })
    const refreshRes = await refreshService.refreshAtlasPassives()
    assert.equal(refreshRes.ok, true, `国际服繁转简汉化输出应被实时解析并返回成功，不再报 TIMEOUT: ${JSON.stringify(refreshRes)}`)
    assert.equal(refreshRes.data.totalPoints, 146)
    assert.deepEqual(refreshRes.data.completedMavenGroups, ['formed', 'twisted', 'forgotten', 'remembered'])
  } finally {
    await eventsService.stop(false)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 6) 获得异界/舆图天赋点三语官方通知解析与伪造拒收
  assert.deepEqual(
    parseClientLogLine('2026/12/31 10:56:00 123456 2eb0cd90 [INFO Client 30001] : You have received an Atlas Skill Point.'),
    { type: 'atlas-passives-awarded', logTime: '2026/12/31 10:56:00', points: 1 }
  )
  assert.deepEqual(
    parseClientLogLine('2026/12/31 10:56:01 123456 2eb0cd90 [INFO Client 30001] : You have received 2 Atlas Skill Points.'),
    { type: 'atlas-passives-awarded', logTime: '2026/12/31 10:56:01', points: 2 }
  )
  assert.deepEqual(
    parseClientLogLine('2026/12/31 10:56:02 123456 2eb0cd90 [INFO Client 30002] : 你收到 1 點輿圖天賦點。'),
    { type: 'atlas-passives-awarded', logTime: '2026/12/31 10:56:02', points: 1 }
  )
  assert.deepEqual(
    parseClientLogLine('2026/12/31 10:56:03 123456 2eb0cd90 [INFO Client 30003] : 你收到 2 点舆图天赋点。'),
    { type: 'atlas-passives-awarded', logTime: '2026/12/31 10:56:03', points: 2 }
  )
  assert.equal(
    parseClientLogLine('2026/12/31 10:56:04 123456 2eb0cd90 [INFO Client 30003] #Troll: 你收到 2 點輿圖天賦點。'),
    null
  )
})
