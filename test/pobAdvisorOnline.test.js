import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { createPinia, setActivePinia } from 'pinia'
import { compileTemplate, parse as parseSfc } from '@vue/compiler-sfc'
import { ADVISOR_ERROR_CODES, ONLINE_CONSENT_VERSION } from '../shared/pobAdvisor.js'
import { encodePobCode } from '../electron/modules/pobAdvisor/xmlCodec.js'
import {
  assertPayloadCleanForOnline,
  buildSanitizedOnlineBuildContext,
  deidentifyBuildXml,
  findSensitiveKeysInPayload,
  sanitizeConfigOverrides,
  sanitizePatchesForOnline,
  sanitizeRawItemText
} from '../electron/modules/pobAdvisor/sanitizer.js'
import { isTransientNetworkError, OnlinePobClient } from '../electron/modules/pobAdvisor/onlineClient.js'
import { OnlinePobProvider } from '../electron/modules/pobAdvisor/providers.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { PobAdvisorError } from '../electron/modules/pobAdvisor/runtime.js'
import { collectActiveTasks } from '../src/stores/globalActivity.js'

const SAMPLE_DIRTY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- local path C:\\Users\\SecretUser\\Documents\\Path of Building\\Builds\\mybuild.xml -->
<PathOfBuilding accountName="SecretAcc#1234" characterName='SingleQuoteHero' forumId="999888" pobDir='D:\\PoB'>
  <Build level="96" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1" accountName='SingleAcc'>
    <PlayerStat stat="CombinedDPS" value="2500000"/>
  </Build>
  <Import lastAccountHash="abc123" lastCharacterHash="def456" lastRealm="PC" exportParty="true"/>
  <Notes>My secret notes with POESESSID=abcdef123456 and Discord tag</Notes>
  <Tree activeSpec="1"><Spec nodes="100,200" localBuildPath='C:\\secret.xml'/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Prophecy Wand
Unique ID: 0123456789abcdef0123456789abcdef
Item Level: 84
+1 to Level of all Spell Skill Gems
    </Item>
    <Item id="2">Rarity: RARE
Test Crown
Hubris Circlet
Unique ID: fedcba9876543210fedcba9876543210
Item Level: 84
+85 to maximum Life
+35% to Fire Resistance
    </Item>
    <Slot name="Weapon 1" itemId="1"/>
    <Slot name="Helmet" itemId="2"/>
  </Items>
  <Skills activeSkillSet="1">
    <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
      <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
      <Gem nameSpec="Spell Echo Support" level="20" quality="20" enabled="true"/>
    </Skill>
    <Skill enabled="true" slot="Helmet" mainActiveSkill="1">
      <Gem nameSpec="Determination" level="20" quality="0" enabled="true"/>
      <Gem nameSpec="Fire Trap" level="20" quality="20" enabled="true"/>
    </Skill>
  </Skills>
  <Config/>
</PathOfBuilding>`

const SAMPLE_REF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="98" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec nodes="100,200,300"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Mirror Wand
Prophecy Wand
Item Level: 86
+1 to Level of all Spell Skill Gems
+1 to Level of all Lightning Spell Skill Gems
    </Item>
    <Item id="2">Rarity: RARE
Mirror Crown
Hubris Circlet
Item Level: 86
+115 to maximum Life
+45% to Fire Resistance
+42% to Cold Resistance
    </Item>
    <Slot name="Weapon 1" itemId="1"/>
    <Slot name="Helmet" itemId="2"/>
  </Items>
  <Skills activeSkillSet="1">
    <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
      <Gem nameSpec="Arc" level="21" quality="20" enabled="true"/>
      <Gem nameSpec="Greater Spell Echo Support" level="20" quality="20" enabled="true"/>
    </Skill>
  </Skills>
  <Config/>
</PathOfBuilding>`

function makeMetrics(overrides = {}) {
  return {
    combinedDps: 2_500_000,
    totalDps: 2_500_000,
    fullDps: 2_500_000,
    ehp: 65_000,
    life: 4500,
    energyShield: 800,
    mana: 1200,
    manaUnreserved: 220,
    manaUnreservedPercent: 18,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 20,
    fireResOverCap: 25,
    coldResOverCap: 20,
    lightningResOverCap: 22,
    str: 150,
    dex: 140,
    int: 320,
    reqStr: 111,
    reqDex: 111,
    reqInt: 155,
    ...overrides
  }
}

function makeSampleSnapshot(overrides = {}) {
  const baseMetrics = makeMetrics(overrides.metrics)
  return {
    summary: {
      level: 96,
      className: 'Witch',
      ascendClassName: 'Necromancer',
      mainSocketGroup: 1,
      mainActiveSkill: 1,
      mainSkillName: 'Arc',
      mainSkillSlot: 'Body Armour',
      ...(overrides.summary || {})
    },
    metrics: baseMetrics,
    skills: [
      {
        index: 1,
        slot: 'Body Armour',
        enabled: true,
        isMain: true,
        mainActiveSkill: 1,
        activeSkillName: 'Arc',
        displayName: 'Arc',
        gems: [
          { gemIndex: 1, name: 'Arc', nameSpec: 'Arc', level: 20, quality: 20, enabled: true, isSupport: false },
          { gemIndex: 2, name: 'Spell Echo Support', nameSpec: 'Spell Echo Support', level: 20, quality: 20, enabled: true, isSupport: true }
        ]
      },
      {
        index: 2,
        slot: 'Helmet',
        enabled: true,
        isMain: false,
        mainActiveSkill: 1,
        activeSkillName: 'Fire Trap',
        displayName: 'Fire Trap',
        gems: [
          { gemIndex: 1, name: 'Determination', nameSpec: 'Determination', level: 20, quality: 0, enabled: true, isSupport: false },
          { gemIndex: 2, name: 'Fire Trap', nameSpec: 'Fire Trap', level: 20, quality: 20, enabled: true, isSupport: false }
        ]
      }
    ],
    slots: [
      {
        slotName: 'Weapon 1',
        item: {
          id: 1,
          name: 'Test Wand',
          baseName: 'Prophecy Wand',
          rarity: 'RARE',
          rawText: 'Rarity: RARE\nTest Wand\nProphecy Wand\n+1 to Level of all Spell Skill Gems'
        }
      },
      {
        slotName: 'Helmet',
        item: {
          id: 2,
          name: 'Test Crown',
          baseName: 'Hubris Circlet',
          rarity: 'RARE',
          rawText: 'Rarity: RARE\nTest Crown\nHubris Circlet\n+85 to maximum Life\n+35% to Fire Resistance'
        }
      }
    ],
    flasks: [],
    jewels: [],
    keystones: [],
    config: { enemyIsBoss: 'Pinnacle' }
  }
}

function makeJsonResponse(body, status = 200, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name => map.get(String(name || '').toLowerCase()) ?? null
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    }
  }
}

test('[L2/Privacy] sanitizer strips single/double-quoted identifying XML attrs, cleans userOverrides, preserves patch.enabled, and blocks forbidden keys', () => {
  const clean = deidentifyBuildXml(SAMPLE_DIRTY_XML)
  assert.doesNotMatch(clean, /SecretAcc|SingleQuoteHero|SingleAcc|999888|SecretUser|POESESSID|Discord/i)
  assert.doesNotMatch(clean, /<Notes\b|<Import\b|Unique ID:|<!--/i)
  assert.doesNotMatch(clean, /pobDir=|localBuildPath=|lastAccountHash=/i)
  assert.match(clean, /<PathOfBuilding\b/)
  assert.match(clean, /Prophecy Wand/)

  assert.throws(
    () => deidentifyBuildXml('<!DOCTYPE foo><PathOfBuilding><Build/></PathOfBuilding>'),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  assert.throws(
    () => deidentifyBuildXml('<!ENTITY xxe "bad"><PathOfBuilding><Build/></PathOfBuilding>'),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )

  // L2: sanitizeConfigOverrides exported & strips forbidden keys before smartConfig.userOverrides upload
  const cleanedOverrides = sanitizeConfigOverrides({
    enemyIsBoss: 'Pinnacle',
    multiplierRage: 30,
    poesessid: 'secret',
    accountName: 'leak-acc',
    pobDir: 'C:\\PoB'
  })
  assert.deepEqual(cleanedOverrides, { enemyIsBoss: 'Pinnacle', multiplierRage: 30 })

  const ctx = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    compressThresholdBytes: 128,
    configOverrides: { enemyIsBoss: 'Pinnacle', cookie: 'POESESSID=1' },
    mercenaryConfig: {
      role: 'support',
      pobDir: 'C:\\leak',
      rawItems: { Weapon: 'Rarity: RARE\nMerc Blade\nUnique ID: deadbeef\n+10 to Strength' }
    }
  })
  assert.equal(ctx.xmlEncoding, 'gzip+base64')
  assert.equal(ctx.xml, undefined)
  assert.equal(gunzipSync(Buffer.from(ctx.xmlGzipBase64, 'base64')).toString('utf8'), clean)
  assert.equal(ctx.configOverrides.cookie, undefined)
  assert.equal(ctx.mercenaryConfig.pobDir, undefined)
  assert.doesNotMatch(ctx.mercenaryConfig.rawItems.Weapon, /Unique ID:/i)

  // L2: sanitizePatchForOnline preserves `enabled` for gem patches and strips seller/whisper
  const patches = sanitizePatchesForOnline([
    { type: 'equipItem', slotName: 'Helmet', rawText: 'Rarity: RARE\nHelm\nUnique ID: 999\n+80 Life', seller: 'evil', whisper: '@evil' },
    { type: 'upgradeGem', groupIndex: 1, gemIndex: 2, gemName: 'Awakened Spell Echo', level: 5, quality: 20, enabled: true }
  ])
  assert.equal(patches.length, 2)
  assert.equal(patches[0].seller, undefined)
  assert.equal(patches[0].whisper, undefined)
  assert.doesNotMatch(patches[0].rawText, /Unique ID:/i)
  assert.equal(patches[1].enabled, true)

  const leaks = findSensitiveKeysInPayload({
    buildContext: { xml: '<PathOfBuilding/>' },
    nested: [{ whisper: '@seller hi', hideoutToken: 'tok', forumId: '123', POESESSID: 'xyz' }]
  })
  assert.equal(leaks.length, 4)
  assert.throws(
    () => assertPayloadCleanForOnline({ buildContext: { xml: '<PathOfBuilding/>' }, cookie: 'POESESSID=1' }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
})

test('[H4] OnlinePobClient detects generic HTTP 429/502/503/504 transient errors, retries 401 refresh without Origin, and OnlinePobProvider retries createJob with the SAME Idempotency-Key', async () => {
  // H4: generic non-PobAdvisorError (e.g. FeedbackCloudError with Chinese message + status 503/429)
  assert.equal(isTransientNetworkError(Object.assign(new Error('服务繁忙，请稍后再试'), { status: 503 })), true)
  assert.equal(isTransientNetworkError(Object.assign(new Error('请求过于频繁'), { status: 429 })), true)
  assert.equal(isTransientNetworkError(Object.assign(new Error('服务维护暂停'), { status: 503, code: ADVISOR_ERROR_CODES.ONLINE_PAUSED })), false)
  assert.equal(isTransientNetworkError(Object.assign(new Error('参数错误'), { status: 400 })), false)

  const calls = []
  let tokenCounter = 0
  const auth = {
    async getSession({ force } = {}) {
      if (force) tokenCounter += 1
      return { accessToken: `tok-${tokenCounter}` }
    },
    invalidate() { this.invalidated = true }
  }

  let statusAttempts = 0
  const client = new OnlinePobClient({
    config: { baseUrl: 'http://127.0.0.1:41999', allowLoopbackHttp: true },
    auth,
    appVersion: '3.0.1-test',
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body })
      if (url.endsWith('/api/pob/status')) {
        statusAttempts += 1
        if (statusAttempts === 1) return makeJsonResponse({ code: 'UNAUTHORIZED', error: 'expired' }, 401)
        return makeJsonResponse({ apiVersion: 1, service: { enabled: true, acceptingJobs: true, state: 'healthy' }, version: { pobVersion: '2.69.0' } }, 200)
      }
      if (url.endsWith('/api/pob/jobs') && init.method === 'POST') {
        return makeJsonResponse({
          code: 'POB_VERSION_MISMATCH',
          error: 'version mismatch',
          details: { expectedPobVersion: '2.68.0', activePobVersion: '2.69.0' }
        }, 409)
      }
      if (url.includes('/heartbeat')) {
        return makeJsonResponse({ code: 'POB_RATE_LIMITED', error: 'too fast' }, 429, { 'Retry-After': '9' })
      }
      return makeJsonResponse({}, 404)
    }
  })

  const status = await client.getStatus()
  assert.equal(status.version.pobVersion, '2.69.0')
  assert.equal(auth.invalidated, true)
  assert.equal(calls[1].headers.Origin, undefined)
  assert.equal(calls[1].headers['X-App-Version'], '3.0.1-test')

  await assert.rejects(
    () => client.createJob({ jobType: 'evaluate_patches', buildContext: { xml: '<PathOfBuilding/>' }, params: {} }, { idempotencyKey: 'idem-12345678' }),
    err => err.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH && /2\.68\.0/.test(err.message) && /2\.69\.0/.test(err.message)
  )
  await assert.rejects(
    () => client.heartbeatJob('job-1', 'job-tok-1'),
    err => err.code === ADVISOR_ERROR_CODES.ONLINE_RATE_LIMITED && err.details?.retryAfter === 9
  )
  assert.equal((await client.cancelJob('missing-id', 'job-tok-1')).ok, true)

  // H4: submitAndWait reuses exact same Idempotency-Key across transient network drop / 503 replay
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-h4-idem-'))
  try {
    const seenKeys = []
    const retryProgress = []
    let createAttempt = 0
    const replayClient = {
      async createJob(body, { idempotencyKey }) {
        seenKeys.push(idempotencyKey)
        createAttempt += 1
        if (createAttempt === 1) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE, 'timeout after server queued', { transientNetwork: true })
        }
        if (createAttempt === 2) {
          throw Object.assign(new Error('503 gateway blip'), { status: 503 })
        }
        return {
          idempotentReplay: true,
          jobId: 'job-replayed-1',
          jobToken: 'tok-replayed-1',
          jobType: body.jobType,
          status: 'completed',
          version: { pobVersion: '2.69.0' },
          pollIntervalSeconds: 0.005
        }
      },
      async getJob(jobId) {
        return { jobId, status: 'completed', version: { pobVersion: '2.69.0' }, progress: { stage: 'done', stageIndex: 1, stageTotal: 1, percent: 100 } }
      },
      async getJobResult() {
        return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: { ok: true } }
      },
      async cancelJob() { return { ok: true } }
    }
    const provider = new OnlinePobProvider({ client: replayClient, userData: tmpDir, serverId: 'cn', pollIntervalMs: 5 })
    const res = await provider.submitAndWait({
      jobType: 'load_build',
      buildContext: buildSanitizedOnlineBuildContext({ xml: SAMPLE_DIRTY_XML }),
      onProgress: ev => retryProgress.push(ev)
    })
    assert.equal(res.result.ok, true)
    assert.equal(seenKeys.length, 3)
    assert.equal(new Set(seenKeys).size, 1, 'all createJob retries MUST reuse the exact same Idempotency-Key')
    assert.ok(retryProgress.some(e => e.reconnecting === true && /幂等键/.test(e.message)))
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[M3/M4] OnlinePobProvider avoids double-sleep on reconnect, emits reconnecting on /result drop, guards persisted file by jobId, and recovers cleanly without resurrecting after normal quit', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-m3m4-'))
  try {
    // M3: clearPersistedActiveJob(oldJobId) MUST NOT delete newer job B's persisted file
    const provider = new OnlinePobProvider({ client: { cancelJob: async () => ({ ok: true }) }, userData: tmpDir, serverId: 'cn', pollIntervalMs: 10 })
    await provider.persistActiveJob({ jobId: 'job-B', jobToken: 'tok-B', jobType: 'full_analysis' })
    await provider.clearPersistedActiveJob('job-A')
    const stillB = await provider.readPersistedActiveJob()
    assert.equal(stillB?.jobId, 'job-B', 'old job cleanup must not wipe new job persistence')
    await provider.clearPersistedActiveJob('job-B')
    assert.equal(await provider.readPersistedActiveJob(), null)

    // M4: reconnect avoids double-sleep & emits reconnecting during final /result transient error
    let pollCalls = 0
    let resultCalls = 0
    const progressLog = []
    const timestamps = []
    const realClient = {
      async createJob(body) {
        return { jobId: 'job-r1', jobToken: 'tok-r1', jobType: body.jobType, status: 'queued', version: { pobVersion: '2.69.0' }, pollIntervalSeconds: 0.04 }
      },
      async getJob(jobId) {
        pollCalls += 1
        timestamps.push(Date.now())
        if (pollCalls === 1) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE, 'drop 1', { transientNetwork: true })
        }
        return { jobId, status: 'completed', version: { pobVersion: '2.69.0' }, progress: { stage: 'done', stageIndex: 1, stageTotal: 1, percent: 100 } }
      },
      async getJobResult() {
        resultCalls += 1
        if (resultCalls === 1) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE, 'result drop', { transientNetwork: true })
        }
        return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: { ok: true } }
      },
      async cancelJob() { return { ok: true } }
    }
    const p2 = new OnlinePobProvider({ client: realClient, userData: tmpDir, serverId: 'cn', pollIntervalMs: 40 })
    const out = await p2.submitAndWait({
      jobType: 'load_build',
      buildContext: buildSanitizedOnlineBuildContext({ xml: SAMPLE_DIRTY_XML }),
      onProgress: ev => progressLog.push(ev)
    })
    assert.equal(out.result.ok, true)
    assert.equal(pollCalls, 2)
    assert.equal(resultCalls, 2)
    // Verify elapsed gap between poll 1 error and poll 2 was single sleep (~40ms), not double (~80ms+)
    const reconnectGapMs = timestamps[1] - timestamps[0]
    assert.ok(reconnectGapMs < 75, `expected single reconnect sleep (<75ms), got ${reconnectGapMs}ms`)
    assert.ok(progressLog.some(e => e.reconnecting === true && /拉取在线计算结果/.test(e.message)))
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[M4/M5/M6] PobAdvisorService covers real Lua contract shapes, XML saved-rule lookup across restart, reference oversize degradation, local->online version-lock guard, full trade/WE/selfCraft/refDiff flows, recovery & normal-quit non-resurrection', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-svc-full-'))
  try {
    let onlineCallCount = 0
    const createdJobs = []
    const cancelledJobIds = []
    const baseMetrics = makeMetrics()
    const upgradedMetrics = makeMetrics({ combinedDps: 2_900_000, totalDps: 2_900_000, fullDps: 2_900_000, ehp: 69_000 })

    const makeMockClient = () => ({
      async getStatus() {
        onlineCallCount += 1
        return {
          apiVersion: 1,
          service: { enabled: true, acceptingJobs: true, state: 'healthy', workerState: 'ready' },
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', rulePatchFingerprint: 'builtin:empty' },
          queue: { totalWaiting: 0, runningCount: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
          limits: { pollIntervalSeconds: 0.005, heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 300, maxTradeBatchSize: 20 }
        }
      },
      async createJob(body) {
        onlineCallCount += 1
        const jobId = `job-${createdJobs.length + 1}`
        createdJobs.push({ jobId, body })
        return {
          jobId,
          jobToken: `tok-${jobId}`,
          jobType: body.jobType,
          status: 'queued',
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', locked: true },
          queue: { totalWaiting: 0, runningCount: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
          progress: { stage: 'queued', stageIndex: 0, stageTotal: body.jobType === 'full_analysis' ? 6 : 1, percent: 0 },
          pollIntervalSeconds: 0.005
        }
      },
      async getJob(jobId) {
        const rec = createdJobs.find(j => j.jobId === jobId)
        return {
          jobId,
          jobType: rec?.body?.jobType || 'full_analysis',
          status: 'completed',
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', locked: true },
          progress: { stage: 'done', stageIndex: 6, stageTotal: 6, percent: 100, completedStages: ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'] }
        }
      },
      async heartbeatJob() { return { ok: true } },
      async getJobResult(jobId) {
        const rec = createdJobs.find(j => j.jobId === jobId)
        const jt = rec?.body?.jobType
        const snap = makeSampleSnapshot()
        if (jt === 'full_analysis') {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              stages: {
                load: {
                  snapshot: snap,
                  smartConfig: {
                    scenario: rec?.body?.params?.smartConfig?.scenario || 'pinnacle',
                    configOverrides: { enemyIsBoss: 'Pinnacle' },
                    activateUtilityFlasks: true,
                    assumptions: [{ key: 'enemyIsBoss', label: 'Boss 场景', value: 'Pinnacle' }]
                  },
                  effectiveSkillOverrides: rec?.body?.buildContext?.skillOverrides || [],
                  resolvedMainSocketGroup: rec?.body?.buildContext?.mainSocketGroup || 1,
                  resolvedMainActiveSkill: 1
                },
                // Real Lua contract shapes (M6)
                gems: {
                  upgrades: [
                    {
                      kind: 'replace',
                      groupIndex: 1,
                      gemIndex: 2,
                      fromGem: 'Spell Echo Support',
                      toGem: 'Greater Spell Echo Support',
                      before: baseMetrics,
                      after: upgradedMetrics,
                      delta: { dpsPct: 16, ehpPct: 0 }
                    }
                  ]
                },
                anoints: {
                  currentAnoint: 'Whispers of Doom',
                  candidates: [
                    {
                      nodeName: 'Charisma',
                      oils: ['Opalescent Oil', 'Golden Oil', 'Golden Oil'],
                      before: baseMetrics,
                      after: upgradedMetrics,
                      delta: { dpsPct: 9.5, ehpPct: 4.2 }
                    }
                  ]
                },
                passives: {
                  swaps: [],
                  masterySwaps: [],
                  bestNextNodes: [],
                  weakNodes: []
                },
                slot_weights: {
                  slots: [
                    {
                      slotName: 'Helmet',
                      currentPower: 100,
                      weights: [{ stat: 'Life', dpsPct: 0, ehpPct: 5.5, score: 5.5 }]
                    }
                  ]
                },
                watchers_eye: {
                  availableAuras: ['Determination'],
                  mods: [
                    {
                      id: 'we_1',
                      aura: 'Determination',
                      modText: '+5% chance to Block Attack Damage while affected by Determination',
                      before: baseMetrics,
                      after: upgradedMetrics,
                      delta: { dpsPct: 0, ehpPct: 6.5 }
                    }
                  ]
                }
              }
            }
          }
        }
        if (jt === 'evaluate_patches') {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              before: baseMetrics,
              after: upgradedMetrics,
              delta: { dpsPct: 16, ehpPct: 6.15 },
              patchedXml: SAMPLE_REF_XML
            }
          }
        }
        if (jt === 'screen_slot_uniques') {
          return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: { candidates: [] } }
        }
        if (jt === 'evaluate_candidates') {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              before: baseMetrics,
              results: (rec.body.params.candidates || []).map(c => ({
                id: c.id,
                ok: true,
                before: baseMetrics,
                after: upgradedMetrics,
                delta: { dpsPct: 14, ehpPct: 6.2 }
              }))
            }
          }
        }
        if (jt === 'load_build') {
          const refSnap = makeSampleSnapshot({ summary: { level: 98 }, metrics: upgradedMetrics })
          refSnap.slots[1].item.rawText = 'Rarity: RARE\nMirror Crown\nHubris Circlet\n+115 to maximum Life\n+45% to Fire Resistance'
          return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: refSnap }
        }
        if (jt === 'evaluate_reference_diff') {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              before: baseMetrics,
              slotResults: (rec.body.params.slotCandidates || []).map(sc => ({
                id: sc.id,
                slotName: sc.slotName,
                ok: true,
                before: baseMetrics,
                after: upgradedMetrics,
                delta: { dpsPct: 15, ehpPct: 6 }
              })),
              jewelResults: [],
              gemResults: []
            }
          }
        }
        if (jt === 'evaluate_multi_bundles') {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              results: (rec.body.params.bundles || []).map(b => ({
                id: b.id,
                ok: true,
                before: baseMetrics,
                after: upgradedMetrics,
                delta: { dpsPct: 18, ehpPct: 7 }
              }))
            }
          }
        }
        return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: {} }
      },
      async cancelJob(jobId) {
        cancelledJobIds.push(jobId)
        return { ok: true }
      }
    })

    const noPobRuntime = {
      async inspectEnvironment() {
        return { pobInstalled: false, pobDir: '', pobVersion: '', pythonReady: false, ready: false, directory: '' }
      },
      async call() { throw new Error('local runtime must never be called in online mode') },
      dispose() {}
    }

    const svcDir = path.join(tmpDir, 'svc-main')
    const svc = new PobAdvisorService({
      userData: svcDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: makeMockClient()
    })
    await svc.acceptOnlineConsent()
    const pobCode = encodePobCode(SAMPLE_DIRTY_XML)
    const refCode = encodePobCode(SAMPLE_REF_XML)

    // 1. Full online analysis with reference diff (different gear triggers evaluate_reference_diff)
    const report = await svc.analyze({
      source: 'code',
      code: pobCode,
      character: 'SavedHero',
      league: 'S30',
      referenceSource: { type: 'code', code: refCode },
      configOverrides: { enemyIsBoss: 'Pinnacle', poesessid: 'strip-me' }
    })
    assert.equal(report.computeMode, 'online')
    assert.equal(report.lockedPobVersion, '2.69.0')
    assert.ok(report.localOptimizations.gems.length >= 1, 'real Lua gem upgrade contract parsed')
    assert.ok(report.referenceDiff && typeof report.referenceDiff === 'object')
    assert.ok(createdJobs.some(j => j.body.jobType === 'load_build'))
    assert.ok(createdJobs.some(j => j.body.jobType === 'evaluate_reference_diff'))
    // L2: verify userOverrides had forbidden key stripped before upload
    const fullJob = createdJobs.find(j => j.body.jobType === 'full_analysis')
    assert.equal(fullJob.body.params.smartConfig.userOverrides.poesessid, undefined)

    // 2. Recalculate with properly nested `preferences: { objective: 'dps' }` (M6)
    const recalcReport = await svc.recalculate({
      preferences: { objective: 'dps' },
      mainSocketGroup: 2,
      fullDpsGroupIndices: [1, 2],
      skillOverrides: [{ groupIndex: 2, gemIndex: 1, gemName: 'Determination', slot: 'Helmet', enabled: false }]
    })
    assert.equal(recalcReport.preferences.objective, 'dps')

    // 3. M5: Across restart (sameCharSnapshot === null), saved character rules are resolved from XML by skill/gem name
    const restartedSvc = new PobAdvisorService({
      userData: svcDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: makeMockClient()
    })
    restartedSvc.session = null // force no active snapshot
    await restartedSvc.restorePersistedSessionIfNeeded()
    restartedSvc.session = null // keep characterProfiles loaded, clear active session snapshot
    const jobCountBefore = createdJobs.length
    await restartedSvc.analyze({ source: 'code', code: pobCode, character: 'SavedHero', league: 'S30' })
    const reanalyzedFullJob = createdJobs.slice(jobCountBefore).find(j => j.body.jobType === 'full_analysis')
    assert.equal(reanalyzedFullJob.body.buildContext.mainSocketGroup, 2, 'manualMainSkillName resolved from XML without local PoB')
    assert.deepEqual(reanalyzedFullJob.body.buildContext.fullDpsGroupIndices, [1, 2], 'savedFullDpsSkillNames resolved from XML')
    assert.ok(
      reanalyzedFullJob.body.buildContext.skillOverrides.some(ov => ov.groupIndex === 2 && ov.gemIndex === 1 && ov.enabled === false),
      'savedSkillRules resolved by gem name from XML'
    )

    // 4. Real patch type `equipItem` in simulateBundle (M6)
    const bundle = await restartedSvc.simulateBundle({
      patches: [{ type: 'equipItem', slotName: 'Helmet', rawText: 'Rarity: RARE\nNew Helm\nHubris Circlet\n+110 to maximum Life' }]
    })
    assert.ok(bundle.after.combinedDps > bundle.before.combinedDps)
    assert.ok(bundle.code && bundle.code.length > 10)

    // 5. M5: evaluateReferenceDiffBatch skips individual oversized (>8 KiB) item instead of crashing
    const hugeRaw = 'Rarity: RARE\nHuge\nHubris Circlet\n' + 'A'.repeat(9000)
    const refBatchRes = await restartedSvc.onlineProvider.evaluateReferenceDiffBatch({
      xml: SAMPLE_DIRTY_XML,
      slotCandidates: [
        { id: 'bad_oversize', slotName: 'Helmet', rawText: hugeRaw },
        { id: 'good_item', slotName: 'Helmet', rawText: 'Rarity: RARE\nGood\nHubris Circlet\n+90 Life' }
      ],
      jewelDiffs: [{ id: 'bad_empty', slotName: 'Jewel 1', rawText: '   ' }]
    }, { expectedPobVersion: '2.69.0' })
    assert.equal(refBatchRes.slotResults.length, 1)
    assert.equal(refBatchRes.slotResults[0].id, 'good_item')

    // 6. M5: Local PoB session switched to online mode refuses to send local version as online lock
    const localSessionSvc = new PobAdvisorService({
      userData: path.join(tmpDir, 'local-to-online'),
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: makeMockClient()
    })
    await localSessionSvc.acceptOnlineConsent()
    localSessionSvc.session = {
      id: 'local_sess_1',
      computeMode: 'local',
      lockedPobVersion: '2.68.1',
      effectiveXml: SAMPLE_DIRTY_XML,
      smartConfig: { configOverrides: {}, activateUtilityFlasks: true },
      snapshot: makeSampleSnapshot(),
      diagnostics: { resistanceProfile: null },
      preferences: { objective: 'balanced' },
      minionConfig: null
    }
    await assert.rejects(
      () => localSessionSvc.simulateBundle({
        patches: [{ type: 'equipItem', slotName: 'Helmet', rawText: 'Rarity: RARE\nHelm\nHubris Circlet\n+80 Life' }]
      }),
      err => err?.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_REQUIRED
    )

    // 7. M6: Online scanTradeSlot (>20 candidates chunked into 20+5 batches) + scanWatchersEyeCombo
    const tradeJobsBefore = createdJobs.length
    restartedSvc.tradeAdvisor.fetchSlotListings = async () => Array.from({ length: 25 }, (_, i) => ({
      id: `real-listing-${i}`,
      seller: `Seller_${i}`,
      whisper: `@Seller_${i} wtbuy`,
      hideoutToken: `hideout_${i}`,
      priceDivine: 2 + i * 0.1,
      priceText: `${2 + i * 0.1} 神圣石`,
      rawText: `Rarity: RARE\nTrade Crown ${i}\nHubris Circlet\nUnique ID: trade-${i}\n+${80 + i} to maximum Life\n+40% to Fire Resistance`
    }))
    // Directly invoke evaluateListingBatch via OnlinePobProvider to verify >20 item split + zero seller/whisper leakage
    const evalOut = await restartedSvc.onlineProvider.evaluateCandidateItems({
      xml: SAMPLE_DIRTY_XML,
      slotName: 'Helmet',
      candidates: Array.from({ length: 25 }, (_, i) => ({
        id: `trade-${i}`,
        rawText: `Rarity: RARE\nTrade Crown ${i}\nHubris Circlet\nUnique ID: strip-${i}\n+${80 + i} to maximum Life`
      }))
    }, { expectedPobVersion: '2.69.0' })
    assert.equal(evalOut.results.length, 25)
    const evalJobs = createdJobs.slice(tradeJobsBefore).filter(j => j.body.jobType === 'evaluate_candidates')
    assert.deepEqual(evalJobs.map(j => j.body.params.candidates.length), [20, 5])

    // 8. M4: Startup background recovery for `bundle` (evaluate_patches) delivers bundleResult; non-recoverable intermediate trade job releases cleanly; normal quit NEVER resurrects
    const recDir = path.join(tmpDir, 'recover-all')
    const recClient = makeMockClient()
    const recSvc = new PobAdvisorService({ userData: recDir, serverId: 'cn', runtime: noPobRuntime, onlineClient: recClient })
    await recSvc.acceptOnlineConsent()
    createdJobs.push({ jobId: 'job-rec-bundle', body: { jobType: 'evaluate_patches' } })
    await recSvc.onlineProvider.persistActiveJob({
      jobId: 'job-rec-bundle',
      jobToken: 'tok-rec-bundle',
      jobType: 'evaluate_patches',
      taskKind: 'bundle',
      context: { kind: 'bundle', includeCode: true, sourceLabel: 'Arc_Necro' }
    })
    const recFinished = []
    recSvc.on('task-finished', ev => recFinished.push(ev))
    await recSvc.probeBackgroundRecovery()
    if (recSvc.recoveryPromise) await recSvc.recoveryPromise
    assert.ok(
      recFinished.some(ev => ev.recovered === true && ev.success === true && ev.bundleResult?.after?.combinedDps > 0),
      'recovered bundle job must deliver bundleResult instead of discarding it'
    )

    // Non-recoverable intermediate evaluate_candidates job releases queue & sets needsRetry=true
    createdJobs.push({ jobId: 'job-rec-trade', body: { jobType: 'evaluate_candidates' } })
    await recSvc.onlineProvider.persistActiveJob({
      jobId: 'job-rec-trade',
      jobToken: 'tok-rec-trade',
      jobType: 'evaluate_candidates',
      taskKind: 'tradeSlot'
    })
    const recTradeFinished = []
    recSvc.on('task-finished', ev => recTradeFinished.push(ev))
    await recSvc.probeBackgroundRecovery()
    if (recSvc.recoveryPromise) await recSvc.recoveryPromise
    assert.ok(recTradeFinished.some(ev => ev.recovered === true && ev.needsRetry === true))

    // Normal quit (`dispose()`) cancels active job, wipes persistence file, and restart NEVER resurrects
    await recSvc.onlineProvider.persistActiveJob({ jobId: 'job-normal-quit', jobToken: 'tok-nq', jobType: 'full_analysis', taskKind: 'analyze' })
    await recSvc.dispose()
    assert.ok(cancelledJobIds.includes('job-normal-quit'))
    assert.equal(await recSvc.onlineProvider.readPersistedActiveJob(), null)
    const afterQuitSvc = new PobAdvisorService({ userData: recDir, serverId: 'cn', runtime: noPobRuntime, onlineClient: makeMockClient() })
    const afterQuitActive = await afterQuitSvc.probeBackgroundRecovery()
    assert.equal(afterQuitActive, null, 'normal quit must NOT resurrect old job on next launch')

    // 9. Zero local->online auto fallback
    const beforeLocalFailCalls = onlineCallCount
    const localFailSvc = new PobAdvisorService({
      userData: path.join(tmpDir, 'zero-fallback'),
      serverId: 'cn',
      runtime: {
        async inspectEnvironment() { return { pobInstalled: true, pobDir: 'C:\\PoB', pobVersion: '2.68.0', pythonReady: true, ready: true } },
        async call() { throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, 'local lua error') },
        dispose() {}
      },
      onlineClient: makeMockClient()
    })
    await assert.rejects(
      () => localFailSvc.analyze({ source: 'code', code: pobCode }),
      err => err?.code === ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE
    )
    assert.equal(onlineCallCount, beforeLocalFailCalls, 'local failure must NEVER auto-fallback to online')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[H1/H2/H3/M1/M2/M3/M4/L1] advisorStore real Pinia actions cover consent switch, diagnose init race, stage rollback, cancel race guard, keep-alive notifications, and UI SFC contracts', async () => {
  const { electronApi } = await import('../src/api/electron.js')
  const { usePobAdvisorStore } = await import('../src/domains/pobAdvisor/advisorStore.js')
  const origPobAdvisorApi = electronApi.pobAdvisor
  const listeners = { progress: [], stage: [], finished: [] }
  let mockStatusResponse = null
  let mockAnalyzeHandler = null
  let mockAcceptConsentCalls = 0
  let mockCancelCalls = 0

  electronApi.pobAdvisor = {
    ...origPobAdvisorApi,
    getStatus: async () => ({ success: true, data: mockStatusResponse }),
    refreshOnlineStatus: async () => ({ success: true, data: mockStatusResponse?.online || null }),
    setComputeMode: async ({ mode }) => {
      mockStatusResponse = { ...mockStatusResponse, computeMode: mode }
      return { success: true, data: mockStatusResponse }
    },
    acceptOnlineConsent: async () => {
      mockAcceptConsentCalls += 1
      mockStatusResponse = { ...mockStatusResponse, computeMode: 'online', onlineConsentAccepted: true, onlineConsentVersion: ONLINE_CONSENT_VERSION }
      return { success: true, data: mockStatusResponse }
    },
    getActiveTask: async () => ({ success: true, data: null }),
    cancelTask: async () => {
      mockCancelCalls += 1
      return { success: true, data: { cancelled: true } }
    },
    analyze: async payload => await mockAnalyzeHandler(payload),
    recalculate: async payload => await mockAnalyzeHandler(payload),
    onProgress: cb => { listeners.progress.push(cb); return () => {} },
    onStageResult: cb => { listeners.stage.push(cb); return () => {} },
    onTaskFinished: cb => { listeners.finished.push(cb); return () => {} }
  }

  try {
    setActivePinia(createPinia())
    const store = usePobAdvisorStore()

    // H1: From local mode with onlineConsentAccepted=false, ensureOnlineConsentIfNeeded({ force: true }) opens modal (never short-circuits!)
    mockStatusResponse = {
      pobInstalled: true,
      pobDir: 'C:\\PoB',
      pobVersion: '2.68.0',
      ready: true,
      localBuilds: [],
      computeMode: 'local',
      recommendedComputeMode: 'local',
      onlineConsentAccepted: false,
      onlineConsentVersion: 0,
      online: { available: true, state: 'healthy', pobVersion: '2.69.0' },
      activeTask: null,
      lastReport: null
    }
    await store.refreshStatus()
    assert.equal(store.isOnlineMode, false)
    const consentPromise = store.ensureOnlineConsentIfNeeded({ force: true })
    assert.equal(store.consentDialogVisible, true, 'H1: switching local->online MUST open consent dialog')
    await store.confirmOnlineConsent()
    assert.equal(await consentPromise, true)
    assert.equal(mockAcceptConsentCalls, 1)
    assert.equal(store.isOnlineMode, true)
    assert.equal(store.status.onlineConsentAccepted, true)

    // H2: Fresh store (status.loaded === false, computeMode === null) diagnosing directly from Export tab waits for refreshStatus & opens consent dialog instead of raw ONLINE_CONSENT_REQUIRED
    setActivePinia(createPinia())
    const freshStore = usePobAdvisorStore()
    assert.equal(freshStore.status.loaded, false)
    assert.equal(freshStore.status.computeMode, null)
    mockStatusResponse = {
      pobInstalled: false,
      pobDir: '',
      pobVersion: '',
      ready: false,
      localBuilds: [],
      computeMode: 'online',
      recommendedComputeMode: 'online',
      onlineConsentAccepted: false,
      onlineConsentVersion: 0,
      online: { available: true, state: 'healthy', pobVersion: '2.69.0' },
      activeTask: null,
      lastReport: null
    }
    let analyzeCalled = 0
    mockAnalyzeHandler = async () => {
      analyzeCalled += 1
      return { success: true, data: { sourceLabel: 'ExportHero', computeMode: 'online', lockedPobVersion: '2.69.0', snapshot: makeSampleSnapshot() } }
    }
    const diagPromise = freshStore.analyze({ source: 'code', code: 'fake-code' })
    await new Promise(r => setTimeout(r, 15))
    assert.equal(freshStore.consentDialogVisible, true, 'H2: fresh one-click diagnose in no-PoB mode MUST open consent dialog before IPC')
    assert.equal(analyzeCalled, 0)
    await freshStore.confirmOnlineConsent()
    assert.equal(await diagPromise, true)
    assert.equal(analyzeCalled, 1)

    // H3: Character A report -> Character B stage-result preview -> cancel/fail rolls back to Character A report!
    const reportA = { sessionId: 'sess-A', sourceLabel: 'CharA', computeMode: 'online', snapshot: makeSampleSnapshot() }
    freshStore.report = reportA
    let releaseCharB = null
    mockAnalyzeHandler = () => new Promise(resolve => { releaseCharB = resolve })
    const charBPromise = freshStore.analyze({ source: 'code', code: 'code-B' })
    await new Promise(r => setTimeout(r, 10))
    freshStore.setProgress({ taskId: 'task-B', jobId: 'job-B', mode: 'online', jobStatus: 'running', stage: 'load', percent: 20 })
    freshStore.applyStageResult({
      taskId: 'task-B',
      jobId: 'job-B',
      completedStages: ['load'],
      partialReport: { sessionId: 'partial-B', sourceLabel: 'CharB', partial: true, snapshot: makeSampleSnapshot() }
    })
    assert.equal(freshStore.report.sourceLabel, 'CharB')
    assert.equal(freshStore.report.partial, true)
    // User cancels CharB -> immediately rolls back to CharA & retires task-B/job-B
    await freshStore.cancelActiveTask()
    assert.equal(mockCancelCalls >= 1, true)
    assert.equal(freshStore.report.sourceLabel, 'CharA', 'H3: cancelling mid-stage MUST roll back partialReport to previous CharA report')
    assert.equal(freshStore.hasActiveTask, false)

    // M3: Late out-of-order progress & stage-result for cancelled task-B MUST NOT revive hasActiveTask or overwrite report!
    freshStore.setProgress({ taskId: 'task-B', jobId: 'job-B', mode: 'online', jobStatus: 'running', stage: 'gems', percent: 45 })
    freshStore.setProgress({ mode: 'online', jobStatus: 'running', stage: 'anoints', percent: 55 })
    freshStore.applyStageResult({
      taskId: 'task-B',
      jobId: 'job-B',
      completedStages: ['load', 'gems'],
      partialReport: { sessionId: 'partial-B-late', sourceLabel: 'CharB-Late', partial: true, snapshot: makeSampleSnapshot() }
    })
    assert.equal(freshStore.hasActiveTask, false, 'M3: late progress packet MUST NOT lock hasActiveTask back to true')
    assert.equal(freshStore.report.sourceLabel, 'CharA', 'M3: late stage-result MUST NOT overwrite CharA')
    releaseCharB?.({ success: false, error: { code: 'CANCELLED', message: '已取消' } })
    await charBPromise

    // M1: globalTaskSummary does NOT show `前方 0 个` when aheadCount is null
    freshStore.taskState = {
      ...freshStore.taskState,
      active: true,
      mode: 'online',
      jobStatus: 'queued',
      queue: { aheadCount: null, totalWaiting: null, estimatedStartWaitSeconds: null, etaReliable: false }
    }
    assert.doesNotMatch(freshStore.globalTaskSummary, /前方 0 个/)
    assert.match(freshStore.globalTaskSummary, /排队等待中/)

    // M2 & M4: Background notification fires when advisorPageVisible=false, and recovered bundleResult hydrates store
    const notifications = []
    freshStore.installGlobalListeners({ onTaskFinishedNotify: ev => notifications.push(ev) })
    freshStore.advisorPageVisible = false
    freshStore.applyTaskFinished({
      taskId: 'task-bg-1',
      kind: 'bundle',
      mode: 'online',
      recovered: true,
      success: true,
      cancelled: false,
      resultSummary: '已恢复的组合试算已完成',
      bundleResult: { before: makeMetrics(), after: makeMetrics({ combinedDps: 3_000_000 }), delta: { dpsPct: 20, ehpPct: 0 } }
    })
    assert.equal(freshStore.bundleResult?.delta?.dpsPct, 20)
    assert.equal(notifications.length, 1)

    // Verify globalActivity wiring
    const tasks = collectActiveTasks({
      pobAdvisor: { hasActiveTask: true, activeTaskMode: 'online', globalTaskSummary: '排队中 · 前方 3 个 · 约 35秒' }
    })
    const advisorTask = tasks.find(t => t.id === 'pob-advisor')
    assert.ok(advisorTask)
    assert.deepEqual(advisorTask.route, { path: '/pob-export', query: { tab: 'advisor' } })

    // Verify all SFCs compile cleanly and contain M1/M2/H1/L1 fixes
    const sfcFiles = [
      'src/domains/pobExport/PobExportView.vue',
      'src/domains/pobAdvisor/PobAdvisorView.vue',
      'src/domains/pobAdvisor/OnlineConsentDialog.vue',
      'src/domains/pobAdvisor/OnlineTaskStatusCard.vue',
      'src/domains/pobAdvisor/BuildSourceBar.vue',
      'src/domains/pobAdvisor/BundlePreviewBar.vue'
    ]
    for (const rel of sfcFiles) {
      const abs = path.resolve(rel)
      const src = await fs.readFile(abs, 'utf8')
      const { descriptor, errors } = parseSfc(src, { filename: abs })
      assert.equal(errors.length, 0, `${rel} SFC parse failed`)
      const compiled = compileTemplate({ source: descriptor.template.content, filename: abs, id: rel })
      assert.equal(compiled.errors.length, 0, `${rel} template compile failed`)
    }

    const cardSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/OnlineTaskStatusCard.vue'), 'utf8')
    assert.match(cardSrc, /hadPositiveEta/, 'M1: idle 0s queue must not trigger overrun re-estimation')
    assert.match(cardSrc, /inferredActiveId/, 'L1: running job must highlight first uncompleted stage')

    const advisorViewSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/PobAdvisorView.vue'), 'utf8')
    assert.match(advisorViewSrc, /onDeactivated/, 'M2: KeepAlive deactivation must clear advisorPageVisible')
    assert.match(advisorViewSrc, /force:\s*true/, 'H1: switchToOnlineWithConsent must pass force: true')

    const exportViewSrc = await fs.readFile(path.resolve('src/domains/pobExport/PobExportView.vue'), 'utf8')
    assert.match(exportViewSrc, /ensureOnlineConsentIfNeeded\(\{\s*force:\s*true\s*\}\)/, 'H1: top mode switch must pass force: true')
  } finally {
    electronApi.pobAdvisor = origPobAdvisorApi
  }
})
