import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { createPinia, setActivePinia } from 'pinia'
import { compileTemplate, parse as parseSfc } from '@vue/compiler-sfc'
import { ADVISOR_ERROR_CODES, getMercenaryPresetById, toLuaMercenaryConfig } from '../shared/pobAdvisor.js'
import { encodePobCode } from '../electron/modules/pobAdvisor/xmlCodec.js'
import {
  assertPayloadCleanForOnline,
  buildSanitizedOnlineBuildContext,
  deidentifyBuildXml,
  findSensitiveKeysInPayload,
  MAX_ONLINE_COMBINED_XML_BYTES,
  MAX_ONLINE_XML_BYTES,
  sanitizeConfigOverrides,
  sanitizeMercenaryConfigForOnline,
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

  const supportLuaMerc = toLuaMercenaryConfig({
    ...getMercenaryPresetById('support_ele_wrath'),
    enabled: true,
    name: 'SecretMercFreeTextName',
    level: 84
  })
  const ctx = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    compressThresholdBytes: 128,
    configOverrides: { enemyIsBoss: 'Pinnacle', cookie: 'POESESSID=1' },
    mercenaryConfig: {
      ...supportLuaMerc,
      pobDir: 'C:\\leak'
    }
  })
  assert.equal(ctx.xmlEncoding, 'gzip+base64')
  assert.equal(ctx.xml, undefined)
  assert.equal(gunzipSync(Buffer.from(ctx.xmlGzipBase64, 'base64')).toString('utf8'), clean)
  assert.equal(ctx.configOverrides.cookie, undefined)
  assert.equal(ctx.mercenaryConfig?.enabled, true)
  assert.equal(ctx.mercenaryConfig?.role, 'support')
  assert.equal(ctx.mercenaryConfig?.pobDir, undefined)
  assert.equal(ctx.mercenaryConfig?.name, undefined, 'NEW-C1: free-text mercenary name must be stripped')
  assert.equal(ctx.mercenaryConfig?.support?.enabled, true, 'NEW-C1: support object must be preserved')
  assert.ok(ctx.mercenaryConfig?.support?.auraSkills?.includes('Wrath'))
  assert.ok(ctx.mercenaryConfig?.support?.curseSkills?.includes('Elemental Weakness'))
  assert.ok((ctx.mercenaryConfig?.support?.allyModLines || []).length > 0)
  assert.equal(ctx.mercenaryConfig?.support?.configInputs?.buffFortification, true)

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
    // Verify default is 'local' even when local PoB is not installed, and explicit switch writes no fabricated consent record
    const initialStatus = await svc.getStatus({ checkOnline: false })
    assert.equal(initialStatus.computeMode, 'local', 'default computeMode must remain local even when PoB is not installed')
    assert.equal('onlineConsentAccepted' in initialStatus, false, 'must not expose or fabricate consent status')
    await svc.setComputeMode({ mode: 'online' })
    const savedSettings = JSON.parse(await fs.readFile(path.join(svcDir, 'pob-advisor-settings.json'), 'utf8'))
    assert.equal(savedSettings.computeMode, 'online')
    assert.equal('onlineConsentAccepted' in savedSettings, false, 'must never fabricate onlineConsentAccepted in settings file')
    assert.equal('onlineConsentAcceptedAt' in savedSettings, false)
    assert.equal('onlineConsentVersion' in savedSettings, false)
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

    // 6. M5/NEW-M1: Local PoB session switched to online mode refuses to send local version as online lock with real error code
    assert.equal(ADVISOR_ERROR_CODES.ONLINE_VERSION_REQUIRED, 'POB_VERSION_REQUIRED')
    const localSessionSvc = new PobAdvisorService({
      userData: path.join(tmpDir, 'local-to-online'),
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: makeMockClient()
    })
    await localSessionSvc.setComputeMode({ mode: 'online' })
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
      err => err?.code === 'POB_VERSION_REQUIRED' && err?.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_REQUIRED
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
    await recSvc.setComputeMode({ mode: 'online' })
    createdJobs.push({ jobId: 'job-rec-bundle', body: { jobType: 'evaluate_patches' } })
    await recSvc.onlineProvider.persistActiveJob({
      jobId: 'job-rec-bundle',
      jobToken: 'tok-rec-bundle',
      jobType: 'evaluate_patches',
      taskKind: 'bundle',
      context: { kind: 'bundle', includeCode: true, sourceLabel: 'Arc_Necro', itemTitles: ['升级电弧至 21/20', '更换头部装备'], patchCount: 2 }
    })
    const recFinished = []
    recSvc.on('task-finished', ev => recFinished.push(ev))
    await recSvc.probeBackgroundRecovery()
    if (recSvc.recoveryPromise) await recSvc.recoveryPromise
    const recBundleEvent = recFinished.find(ev => ev.recovered === true && ev.success === true && ev.bundleResult?.after?.combinedDps > 0)
    assert.ok(recBundleEvent, 'recovered bundle job must deliver bundleResult instead of discarding it')
    assert.equal(recBundleEvent.bundleResult.recovered, true)
    assert.deepEqual(recBundleEvent.bundleResult.itemTitles, ['升级电弧至 21/20', '更换头部装备'])
    assert.equal(recBundleEvent.bundleResult.patchCount, 2)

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

test('[Direct Switch / Isolation / Clear] advisorStore direct mode switch, async cross-mode guard, tab order, page isolation, stage rollback, cancel race guard, keep-alive notifications, and UI SFC contracts', async () => {
  const { electronApi } = await import('../src/api/electron.js')
  const { usePobAdvisorStore } = await import('../src/domains/pobAdvisor/advisorStore.js')
  const origPobAdvisorApi = electronApi.pobAdvisor
  const listeners = { progress: [], stage: [], finished: [] }
  let mockStatusResponse = null
  let mockAnalyzeHandler = null
  let mockSetModeCalls = []
  let mockCancelCalls = 0
  let mockClearCalls = 0

  electronApi.pobAdvisor = {
    ...origPobAdvisorApi,
    getStatus: async () => ({ success: true, data: mockStatusResponse }),
    refreshOnlineStatus: async () => ({ success: true, data: mockStatusResponse?.online || null }),
    setComputeMode: async (input) => {
      mockSetModeCalls.push(input)
      mockStatusResponse = { ...mockStatusResponse, computeMode: input.mode, savedComputeMode: input.mode }
      return { success: true, data: mockStatusResponse }
    },
    clearSession: async () => {
      mockClearCalls += 1
      mockStatusResponse = { ...mockStatusResponse, hasActiveSession: false, lastReport: null }
      return { success: true, data: { cleared: true, hasActiveSession: false, computeMode: mockStatusResponse?.computeMode || 'local' } }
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

    // 1. Default mode before and after status load is local (even when pobInstalled=false); first & subsequent active switch takes effect directly without consent modal
    assert.equal(store.computeMode, 'local', 'unloaded store must default to local mode')
    mockStatusResponse = {
      pobInstalled: true,
      pobDir: 'C:\\PoB',
      pobVersion: 'v2.69.0',
      ready: true,
      localBuilds: [{ name: 'MyBuild', relativePath: 'MyBuild.xml' }],
      computeMode: 'local',
      savedComputeMode: null,
      recommendedComputeMode: 'local',
      online: { available: true, state: 'healthy', pobVersion: '2.69.0' },
      activeTask: null,
      lastReport: null
    }
    await store.refreshStatus()
    assert.equal(store.isOnlineMode, false)
    assert.equal('consentDialogVisible' in store.$state, false, 'consent dialog state must be completely removed')

    // First active switch: local -> online directly without dialog or fabricated consent flag
    const switchedOnline = await store.setComputeMode('online')
    assert.equal(switchedOnline, true)
    assert.equal(store.computeMode, 'online')
    assert.equal(store.isOnlineMode, true)
    assert.equal(mockSetModeCalls.at(-1)?.mode, 'online')
    assert.equal('acceptConsent' in (mockSetModeCalls.at(-1) || {}), false, 'must not pass fabricated acceptConsent')

    // Subsequent switch back: online -> local directly
    const switchedLocal = await store.setComputeMode('local')
    assert.equal(switchedLocal, true)
    assert.equal(store.computeMode, 'local')

    // Stale refreshStatus overlapping a newer setComputeMode MUST NOT revert mode
    let releaseStaleStatus = null
    const origGetStatus = electronApi.pobAdvisor.getStatus
    electronApi.pobAdvisor.getStatus = () => new Promise(resolve => { releaseStaleStatus = resolve })
    const staleStatusPromise = store.refreshStatus()
    const switchOnlineAgain = await store.setComputeMode('online')
    assert.equal(switchOnlineAgain, true)
    assert.equal(store.computeMode, 'online')
    releaseStaleStatus?.({ success: true, data: { ...mockStatusResponse, computeMode: 'local', savedComputeMode: 'local' } })
    await staleStatusPromise
    assert.equal(store.computeMode, 'online', 'stale refreshStatus must NEVER overwrite newer computeMode switch')
    electronApi.pobAdvisor.getStatus = origGetStatus

    // 2. Fresh store with no local PoB still defaults to local; switching to online lets analyze run directly without any modal
    setActivePinia(createPinia())
    const freshStore = usePobAdvisorStore()
    assert.equal(freshStore.status.loaded, false)
    assert.equal(freshStore.computeMode, 'local')
    mockStatusResponse = {
      pobInstalled: false,
      pobDir: '',
      pobVersion: '',
      ready: false,
      localBuilds: [],
      computeMode: 'online',
      savedComputeMode: 'online',
      recommendedComputeMode: 'online',
      online: { available: true, state: 'healthy', pobVersion: '2.69.0' },
      activeTask: null,
      lastReport: null
    }
    let analyzeCalled = 0
    mockAnalyzeHandler = async () => {
      analyzeCalled += 1
      return { success: true, data: { sourceLabel: 'ExportHero', computeMode: 'online', lockedPobVersion: '2.69.0', snapshot: makeSampleSnapshot() } }
    }
    const diagOk = await freshStore.analyze({ source: 'code', code: 'fake-code' })
    assert.equal(diagOk, true)
    assert.equal(analyzeCalled, 1)

    // 3. Cross-mode async isolation: switching online -> local while CharB online analyze is running cancels/retires online task so late online results NEVER bleed into local mode!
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
      mode: 'online',
      completedStages: ['load'],
      partialReport: { sessionId: 'partial-B', sourceLabel: 'CharB', partial: true, snapshot: makeSampleSnapshot() }
    })
    assert.equal(freshStore.report.sourceLabel, 'CharB')
    assert.equal(freshStore.report.partial, true)

    // Switch mode directly while task is active -> cancels task, rolls back partialReport, switches to local
    const switchedMidTask = await freshStore.setComputeMode('local', { cancelActive: true })
    assert.equal(switchedMidTask, true)
    assert.equal(freshStore.computeMode, 'local')
    assert.equal(freshStore.report.sourceLabel, 'CharA', 'switching mid-stage MUST roll back partialReport to previous CharA report')
    assert.equal(freshStore.hasActiveTask, false)

    // Late out-of-order progress, stage-result, task-finished, and IPC resolve from retired online task-B MUST NOT revive or overwrite!
    freshStore.setProgress({ taskId: 'task-B', jobId: 'job-B', mode: 'online', jobStatus: 'running', stage: 'gems', percent: 45 })
    freshStore.setProgress({ mode: 'online', jobStatus: 'running', stage: 'anoints', percent: 55 })
    freshStore.applyStageResult({
      taskId: 'task-B',
      jobId: 'job-B',
      mode: 'online',
      completedStages: ['load', 'gems'],
      partialReport: { sessionId: 'partial-B-late', sourceLabel: 'CharB-Late', partial: true, snapshot: makeSampleSnapshot() }
    })
    freshStore.applyTaskFinished({
      taskId: 'task-B',
      jobId: 'job-B',
      mode: 'online',
      success: true,
      cancelled: false,
      report: { sessionId: 'late-B', sourceLabel: 'CharB-Finished-Late', computeMode: 'online', snapshot: makeSampleSnapshot() }
    })
    releaseCharB?.({
      success: true,
      data: { sessionId: 'late-B-ipc', sourceLabel: 'CharB-Late-IPC', computeMode: 'online', snapshot: makeSampleSnapshot() }
    })
    assert.equal(await charBPromise, false)
    assert.equal(freshStore.hasActiveTask, false, 'late progress/result MUST NOT lock hasActiveTask back to true')
    assert.equal(freshStore.report.sourceLabel, 'CharA', 'late online result MUST NOT bleed into local mode')

    // 4. Switch back to online & verify M1 queue summary + M2/M4 background recovery notification
    await freshStore.setComputeMode('online')
    freshStore.taskState = {
      ...freshStore.taskState,
      active: true,
      mode: 'online',
      jobStatus: 'queued',
      queue: { aheadCount: null, totalWaiting: null, estimatedStartWaitSeconds: null, etaReliable: false }
    }
    assert.doesNotMatch(freshStore.globalTaskSummary, /前方 0 个/)
    assert.match(freshStore.globalTaskSummary, /排队等待中/)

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

    // Verify all SFCs compile cleanly and OnlineConsentDialog.vue is removed
    const consentDialogExists = await fs.access(path.resolve('src/domains/pobAdvisor/OnlineConsentDialog.vue')).then(() => true, () => false)
    assert.equal(consentDialogExists, false, 'OnlineConsentDialog.vue must be removed')

    const sfcFiles = [
      'src/domains/pobExport/PobExportView.vue',
      'src/domains/pobAdvisor/PobAdvisorView.vue',
      'src/domains/pobAdvisor/ComputeModeSwitch.vue',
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
    assert.doesNotMatch(advisorViewSrc, /OnlineConsentDialog|showOnlineConsentBanner|ensureOnlineConsentIfNeeded/, 'consent modal & banner must be removed from PobAdvisorView')

    const exportViewSrc = await fs.readFile(path.resolve('src/domains/pobExport/PobExportView.vue'), 'utf8')
    assert.match(exportViewSrc, /POB_TABS\s*=\s*\[\s*\{\s*name:\s*'advisor',\s*label:\s*'构筑诊断与优化'\s*\},\s*\{\s*name:\s*'export',\s*label:\s*'角色导出与启动'\s*\}\s*\]/, 'advisor tab must be first and export tab second')
    assert.match(exportViewSrc, /activeTab\s*=\s*ref\(route\.query\?\.tab\s*===\s*'export'\s*\?\s*'export'\s*:\s*'advisor'\)/, 'default tab without query must enter advisor')
    assert.match(exportViewSrc, /@go-install-pob="activeTab = 'export'"/, 'explicit jump to export tab must be preserved')
    assert.doesNotMatch(exportViewSrc, /el-radio-group|engine-status-tag|ComputeModeSwitch|ElMessageBox/, 'compute mode switcher & status tag must NOT appear in Tab bar / PobExportView')

    const sourceBarSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/BuildSourceBar.vue'), 'utf8')
    assert.match(sourceBarSrc, /<ComputeModeSwitch\s*\/>/, 'compute mode switcher must be inside BuildSourceBar (构筑诊断与优化 top)')
    assert.match(sourceBarSrc, /handleClearCurrent/, 'BuildSourceBar must provide one-click clear entry')

    const computeSwitchSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/ComputeModeSwitch.vue'), 'utf8')
    assert.match(computeSwitchSrc, /本地 PoB/, 'segmented control must show 本地 PoB')
    assert.match(computeSwitchSrc, /在线 PoB/, 'segmented control must show 在线 PoB')
    assert.doesNotMatch(computeSwitchSrc, /ElMessageBox|Consent|严禁上传|数据范围说明/, 'direct mode switch must have zero confirmation dialogs or consent notice')

    const bundleBarSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/BundlePreviewBar.vue'), 'utf8')
    assert.match(bundleBarSrc, /store\.selectedItems\.length \|\| store\.bundleResult/, 'NEW-M2: BundlePreviewBar must remain visible for recovered bundleResult even when selectedItems is empty')
  } finally {
    electronApi.pobAdvisor = origPobAdvisorApi
  }
})

test('[Clear Flow] clearCurrentSession wipes current report & blocks late local/online results while preserving saved profiles, compute mode, and re-diagnose capability', async () => {
  const { electronApi } = await import('../src/api/electron.js')
  const { usePobAdvisorStore } = await import('../src/domains/pobAdvisor/advisorStore.js')
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-clear-flow-'))
  const origPobAdvisorApi = electronApi.pobAdvisor

  try {
    // 1. Backend service clearCurrentSession: preserves characterProfiles & computeMode, wipes session on disk, blocks late local/online commits
    let releaseSlowLocal = null
    let localCallCount = 0
    const mockLocalRuntime = {
      pobVersion: 'v2.69.0',
      async inspectEnvironment() {
        return { pobInstalled: true, pobDir: 'C:\\PoB', pobVersion: 'v2.69.0', pythonReady: true, ready: true, directory: 'C:\\PoB' }
      },
      async call(method) {
        localCallCount += 1
        if (method === 'loadBuildXml' && releaseSlowLocal === 'WAIT') {
          await new Promise(resolve => { releaseSlowLocal = resolve })
        }
        if (method === 'loadBuildXml') return makeSampleSnapshot()
        if (method === 'evaluateGemUpgrades') return { upgrades: [] }
        if (method === 'evaluateAnoints') return { currentAnoint: '', candidates: [] }
        if (method === 'evaluatePassives') return { swaps: [], masterySwaps: [], bestNextNodes: [], weakNodes: [] }
        if (method === 'computeSlotWeights') return { slots: [] }
        if (method === 'evaluateWatchersEye') return { availableAuras: [], mods: [] }
        return {}
      },
      dispose() {}
    }

    const svc = new PobAdvisorService({
      userData: tmpDir,
      serverId: 'cn',
      runtime: mockLocalRuntime
    })
    const pobCode = encodePobCode(SAMPLE_DIRTY_XML)

    // Initial local analysis with custom config override (creates session + characterProfile)
    const firstReport = await svc.analyze({
      source: 'code',
      code: pobCode,
      character: 'ClearHero',
      league: 'S31',
      configOverrides: { multiplierRage: 25 }
    })
    assert.equal(firstReport.sourceLabel, 'ClearHero (S31)')
    assert.ok(svc.characterProfiles['ClearHero (S31)'], 'character profile must be saved')

    // Remember explicit computeMode='local' to verify computeMode preservation
    await svc.setComputeMode({ mode: 'local' })

    // Start a slow local analysis, then clearCurrentSession mid-flight!
    releaseSlowLocal = 'WAIT'
    const lateAnalyzePromise = svc.analyze({
      source: 'code',
      code: pobCode,
      character: 'LateLocalHero',
      league: 'S31'
    })
    await new Promise(r => setTimeout(r, 15))
    const clearRes = await svc.clearCurrentSession()
    assert.equal(clearRes.cleared, true)
    assert.equal(clearRes.hasActiveSession, false)
    assert.equal(clearRes.computeMode, 'local', 'computeMode must be preserved after clear')
    assert.equal(svc.session, null)
    assert.ok(svc.characterProfiles['ClearHero (S31)'], 'saved characterProfiles must be preserved after clear')

    // Release slow local runtime call -> MUST reject with CANCELLED and NEVER backfill svc.session
    if (typeof releaseSlowLocal === 'function') releaseSlowLocal()
    await assert.rejects(() => lateAnalyzePromise, err => err?.code === ADVISOR_ERROR_CODES.CANCELLED)
    assert.equal(svc.session, null, 'late local task MUST NOT backfill cleared session')

    // Re-open / fresh PobAdvisorService from same userData: cleared session stays null, characterProfiles & computeMode remain intact!
    const reopenedSvc = new PobAdvisorService({
      userData: tmpDir,
      serverId: 'cn',
      runtime: mockLocalRuntime
    })
    const statusAfterClear = await reopenedSvc.getStatus({ checkOnline: false })
    assert.equal(statusAfterClear.hasActiveSession, false)
    assert.equal(statusAfterClear.lastReport, null, 're-entering after clear must NOT restore cleared report')
    assert.equal(statusAfterClear.savedComputeMode, 'local', 'saved computeMode must remain preserved')
    assert.ok(reopenedSvc.characterProfiles['ClearHero (S31)'], 'persisted characterProfiles must survive clear & reopen')

    // Re-diagnosing after clear works cleanly
    releaseSlowLocal = null
    const freshReport = await reopenedSvc.analyze({
      source: 'code',
      code: pobCode,
      character: 'FreshHero',
      league: 'S31'
    })
    assert.equal(freshReport.sourceLabel, 'FreshHero (S31)')
    assert.ok(localCallCount > 0)

    // 2. Frontend Pinia store clearCurrentSession: blocks late online/local results, late events, and stale refreshStatus; preserves computeMode & localBuilds
    let releaseLateOnline = null
    let clearSessionIpcCalled = 0
    electronApi.pobAdvisor = {
      ...origPobAdvisorApi,
      getStatus: async () => ({
        success: true,
        data: {
          pobInstalled: true,
          pobVersion: 'v2.69.0',
          localBuilds: [{ name: 'SavedBuild', relativePath: 'SavedBuild.xml' }],
          computeMode: 'online',
          savedComputeMode: 'online',
          online: { available: true, state: 'healthy', pobVersion: '2.69.0' },
          activeTask: null,
          lastReport: { sessionId: 'stale-disk-report', sourceLabel: 'OldHero', snapshot: makeSampleSnapshot() }
        }
      }),
      clearSession: async () => {
        clearSessionIpcCalled += 1
        return { success: true, data: { cleared: true } }
      },
      analyze: () => new Promise(resolve => { releaseLateOnline = resolve }),
      cancelTask: async () => ({ success: true })
    }

    setActivePinia(createPinia())
    const store = usePobAdvisorStore()
    await store.refreshStatus()
    assert.equal(store.computeMode, 'online')
    assert.equal(store.report?.sourceLabel, 'OldHero')
    assert.equal(store.status.localBuilds.length, 1)

    // Kick off an in-flight online analyze, then click clear!
    const inFlightOnline = store.analyze({ source: 'code', code: 'online-code' })
    await new Promise(r => setTimeout(r, 10))
    store.setProgress({ taskId: 'task-online-clear', jobId: 'job-online-clear', mode: 'online', jobStatus: 'running', stage: 'load', percent: 35 })
    store.applyStageResult({
      taskId: 'task-online-clear',
      jobId: 'job-online-clear',
      mode: 'online',
      completedStages: ['load'],
      partialReport: { sessionId: 'partial-online', sourceLabel: 'OnlinePartialHero', partial: true, snapshot: makeSampleSnapshot() }
    })
    store.selectedItems = [{ id: 'card-1', title: 'Test', patch: { type: 'setAnoint', anoint: 'Charisma' } }]
    store.aiMessages = [{ role: 'user', content: 'hi' }]
    store.bundleResult = { delta: { dpsPct: 10, ehpPct: 2 } }

    await store.clearCurrentSession()
    assert.equal(clearSessionIpcCalled, 1)
    assert.equal(store.report, null)
    assert.equal(store.hasActiveTask, false)
    assert.equal(store.selectedItems.length, 0)
    assert.equal(store.bundleResult, null)
    assert.equal(store.aiMessages.length, 0)
    assert.equal(store.computeMode, 'online', 'clear must preserve computeMode')
    assert.equal(store.status.localBuilds.length, 1, 'clear must preserve saved localBuilds list')

    // Late online events & late IPC resolve MUST NOT backfill!
    store.setProgress({ taskId: 'task-online-clear', jobId: 'job-online-clear', mode: 'online', jobStatus: 'running', stage: 'gems', percent: 70 })
    store.applyStageResult({
      taskId: 'task-online-clear',
      jobId: 'job-online-clear',
      mode: 'online',
      completedStages: ['load', 'gems'],
      partialReport: { sessionId: 'partial-late', sourceLabel: 'LatePartial', partial: true, snapshot: makeSampleSnapshot() }
    })
    store.applyTaskFinished({
      taskId: 'task-online-clear',
      jobId: 'job-online-clear',
      mode: 'online',
      success: true,
      cancelled: false,
      report: { sessionId: 'late-finished', sourceLabel: 'LateFinished', computeMode: 'online', snapshot: makeSampleSnapshot() }
    })
    releaseLateOnline?.({
      success: true,
      data: { sessionId: 'late-ipc', sourceLabel: 'LateIpcHero', computeMode: 'online', snapshot: makeSampleSnapshot() }
    })
    assert.equal(await inFlightOnline, false)
    assert.equal(store.report, null, 'late online result MUST NOT backfill after clear')
    assert.equal(store.hasActiveTask, false)

    // Re-diagnose after clear succeeds cleanly
    electronApi.pobAdvisor.analyze = async () => ({
      success: true,
      data: { sessionId: 'reimport-1', sourceLabel: 'ReimportedHero', computeMode: 'online', snapshot: makeSampleSnapshot() }
    })
    const reimportOk = await store.analyze({ source: 'code', code: 'new-code' })
    assert.equal(reimportOk, true)
    assert.equal(store.report?.sourceLabel, 'ReimportedHero')
  } finally {
    electronApi.pobAdvisor = origPobAdvisorApi
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[NEW-C1/NEW-H1/NEW-H2/NEW-M1/NEW-M2] online mercenary support & >12KB carry full pipeline preserves context, de-identifies nested XML without truncation, rejects oversize/DTD, preserves diagnostics & drafts, and verifies actual request bodies', async () => {
  const { electronApi } = await import('../src/api/electron.js')
  const { usePobAdvisorStore } = await import('../src/domains/pobAdvisor/advisorStore.js')

  // Build realistic >16KB (plain) and >42KB (gzip+base64) dirty carry companion XMLs with PII
  const makeDirtyCarryXml = repeatCount => {
    const extraItems = Array.from({ length: repeatCount }, (_, i) => `
    <Item id="${i + 10}">Rarity: RARE
Merc Extra Item ${i}
Hubris Circlet
Unique ID: merc-leak-uid-${i}
Item Level: 84
+85 to maximum Life
+42% to Fire Resistance
+42% to Cold Resistance
+42% to Lightning Resistance
    </Item>`).join('')
    return `<?xml version="1.0" encoding="UTF-8"?>
<!-- C:\\Users\\MercOwner\\Documents\\Path of Building\\Builds\\merc-carry.xml -->
<PathOfBuilding accountName="MercSecretAcc#777" characterName='MercSecretHero' forumId="555111" pobDir='E:\\MercPoB'>
  <Build level="84" targetVersion="3_0" className="Scion" ascendClassName="None" mainSocketGroup="1" accountName='NestedMercAcc'/>
  <Import lastAccountHash="mercHashA" lastCharacterHash="mercHashB" lastRealm="PC"/>
  <Notes>Merc secret POESESSID=merctoken999 private note</Notes>
  <Tree activeSpec="1"><Spec treeVersion="3_30" classId="0" ascendClassId="0" nodes="58833" localBuildPath='D:\\merc.xml'/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Merc Wand
Prophecy Wand
Unique ID: merc-wand-uid-0001
Item Level: 84
Adds 60 to 120 Lightning Damage
    </Item>${extraItems}
    <ItemSet id="1" title="Mercenary" sourceLabel="SecretSet"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" includeInFullDPS="true" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Kinetic Blast"/></Skill></SkillSet></Skills>
  <Party ShowAdvanceTools="false" accountName="PartyLeak"/>
</PathOfBuilding>`
  }

  const carryXml16KB = makeDirtyCarryXml(65) // > 12,000 chars, < 32 KiB -> plain companionXml without truncation
  assert.ok(Buffer.byteLength(carryXml16KB, 'utf8') > 14000 && Buffer.byteLength(carryXml16KB, 'utf8') < 30000)
  const carryXml45KB = makeDirtyCarryXml(210) // > 32 KiB -> companionXmlGzipBase64 without truncation
  assert.ok(Buffer.byteLength(carryXml45KB, 'utf8') > 40000)

  // 1. NEW-C1: plain >12KB carry companionXml is de-identified completely and NEVER truncated
  const carryLua16 = toLuaMercenaryConfig({
    enabled: true,
    role: 'carry',
    name: 'MyPrivateCarryMerc',
    archetypeId: 'kineticist',
    level: 84,
    primarySkill: 'Kinetic Blast',
    gearIds: ['kingmaker'],
    customXml: carryXml16KB
  })
  const carryCtx16 = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    mercenaryConfig: carryLua16
  })
  assert.equal(carryCtx16.mercenaryConfig.role, 'carry')
  assert.equal(carryCtx16.mercenaryConfig.name, undefined)
  assert.equal(carryCtx16.mercenaryConfig.customXml, undefined)
  assert.equal(carryCtx16.mercenaryConfig.companionXmlGzipBase64, undefined)
  assert.ok(carryCtx16.mercenaryConfig.companionXml.length > 13000, 'NEW-C1: >12KB companionXml must NEVER be truncated')
  assert.match(carryCtx16.mercenaryConfig.companionXml, /<\/PathOfBuilding>$/)
  assert.doesNotMatch(
    carryCtx16.mercenaryConfig.companionXml,
    /MercSecretAcc|MercSecretHero|NestedMercAcc|mercHashA|merctoken999|MercOwner|merc-leak-uid|merc-wand-uid|PartyLeak|<Notes|<Import|Unique ID:|<!--/i
  )

  // 2. NEW-C1: >32KB carry companionXml compresses cleanly via companionXmlGzipBase64 and decompresses losslessly
  const carryLua45 = toLuaMercenaryConfig({
    enabled: true,
    role: 'carry',
    name: 'HugeCarryMerc',
    archetypeId: 'kineticist',
    level: 84,
    customXml: carryXml45KB
  })
  const carryCtx45 = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    mercenaryConfig: carryLua45
  })
  assert.equal(carryCtx45.mercenaryConfig.companionXml, undefined)
  assert.ok(typeof carryCtx45.mercenaryConfig.companionXmlGzipBase64 === 'string' && carryCtx45.mercenaryConfig.companionXmlGzipBase64.length > 200)
  const inflatedCompanion = gunzipSync(Buffer.from(carryCtx45.mercenaryConfig.companionXmlGzipBase64, 'base64')).toString('utf8')
  assert.equal(inflatedCompanion, deidentifyBuildXml(carryXml45KB))
  assert.ok(inflatedCompanion.length > 36000)
  assert.doesNotMatch(inflatedCompanion, /MercSecretAcc|merctoken999|Unique ID:|<Notes|<Import|<!--/i)

  // 3. NEW-C1: Explicit fail-closed rejection on DTD/ENTITY, single companionXml > maxXmlBytes, and combined XML > maxCombinedXmlBytes
  assert.throws(
    () => sanitizeMercenaryConfigForOnline({
      enabled: true,
      role: 'carry',
      companionXml: '<!DOCTYPE evil><PathOfBuilding><Build/></PathOfBuilding>'
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  assert.throws(
    () => sanitizeMercenaryConfigForOnline({
      enabled: true,
      role: 'carry',
      companionXml: '<!ENTITY xxe "bad"><PathOfBuilding><Build/></PathOfBuilding>'
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  const oversizeCompanionXml = `<PathOfBuilding><Build/><Items>${'A'.repeat(MAX_ONLINE_XML_BYTES + 2048)}</Items></PathOfBuilding>`
  assert.throws(
    () => buildSanitizedOnlineBuildContext({
      xml: SAMPLE_DIRTY_XML,
      mercenaryConfig: { enabled: true, role: 'carry', companionXml: oversizeCompanionXml }
    }),
    err => err?.code === ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE
  )
  const halfPlusXml = `<PathOfBuilding><Build/><Items>${'B'.repeat(400 * 1024)}</Items></PathOfBuilding>`
  assert.throws(
    () => buildSanitizedOnlineBuildContext({
      xml: halfPlusXml,
      mercenaryConfig: { enabled: true, role: 'carry', companionXml: halfPlusXml },
      maxXmlBytes: MAX_ONLINE_XML_BYTES,
      maxCombinedXmlBytes: 700 * 1024
    }),
    err => err?.code === ADVISOR_ERROR_CODES.ONLINE_PAYLOAD_TOO_LARGE
  )
  assert.equal(MAX_ONLINE_COMBINED_XML_BYTES, 1024 * 1024)
  assert.equal(sanitizeMercenaryConfigForOnline({ enabled: false, role: 'carry' }), null)

  // 4. NEW-H1: Lifting minionConfig.mercenary automatically populates buildContext.mercenaryConfig without duplicating raw mercenary inside minionConfig
  const lifted = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    minionConfig: {
      spectres: ['Raised Spectre'],
      animateGuardian: { enabled: false, rawItems: {} },
      mercenary: carryLua16
    }
  })
  assert.equal(lifted.minionConfig?.mercenary, undefined)
  assert.equal(lifted.mercenaryConfig?.enabled, true)
  assert.equal(lifted.mercenaryConfig?.role, 'carry')
  assert.ok(lifted.mercenaryConfig?.companionXml?.length > 13000)

  // 5. NEW-H1 + NEW-H2: Full real PobAdvisorService online flow + follow-ups (selfCraft, referenceDiff, trade, screenSlotUniques, watchersEye, simulateBundle)
  //    Inspect ACTUAL serialized HTTP request bodies sent by OnlinePobClient to prove zero PII & intact mercenaryConfig everywhere!
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'poe-pob-online-merc-'))
  try {
    const capturedHttpRequests = []
    let jobSeq = 0
    const mockFetch = async (url, init = {}) => {
      const u = new URL(url)
      const method = String(init.method || 'GET').toUpperCase()
      const rawBody = typeof init.body === 'string' ? init.body : ''
      const parsedBody = rawBody ? JSON.parse(rawBody) : null
      capturedHttpRequests.push({ method, pathname: u.pathname, rawBody, parsedBody })

      if (method === 'GET' && u.pathname === '/api/pob/status') {
        return new Response(JSON.stringify({
          apiVersion: 1,
          state: 'healthy',
          acceptingJobs: true,
          pobVersion: '2.69.0',
          queue: { totalWaiting: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true }
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (method === 'POST' && u.pathname === '/api/pob/jobs') {
        const jobId = `merc-job-${++jobSeq}`
        const jobType = parsedBody.jobType
        const res = {
          jobId,
          jobToken: `tok-${jobId}`,
          jobType,
          status: 'completed',
          stage: 'done',
          percent: 100,
          completedStages: jobType === 'full_analysis' ? ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'] : [],
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0' },
          queue: { totalWaiting: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true }
        }
        // Attach jobType on a side map for GET /result
        mockFetch.jobs.set(jobId, jobType)
        return new Response(JSON.stringify(res), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      const mStatus = u.pathname.match(/^\/api\/pob\/jobs\/([^/]+)$/)
      if (method === 'GET' && mStatus) {
        const jobId = mStatus[1]
        const jobType = mockFetch.jobs.get(jobId) || 'full_analysis'
        return new Response(JSON.stringify({
          jobId,
          jobType,
          status: 'completed',
          stage: 'done',
          percent: 100,
          completedStages: jobType === 'full_analysis' ? ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'] : [],
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0' },
          queue: { totalWaiting: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true }
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const mRes = u.pathname.match(/^\/api\/pob\/jobs\/([^/]+)\/result$/)
      if (method === 'GET' && mRes) {
        const jobId = mRes[1]
        const jobType = mockFetch.jobs.get(jobId) || 'full_analysis'
        const isPartial = u.searchParams.get('partial') === '1'
        const luminarySnapshot = makeSampleSnapshot({
          summary: {
            level: 96,
            className: 'Templar',
            ascendClassName: 'Luminary',
            mainSocketGroup: 1,
            mainActiveSkill: 1,
            mainSkillName: 'Smite'
          },
          metrics: makeMetrics({
            combinedDps: 8_000_000,
            fullDps: 8_000_000,
            playerOwnDps: 50_000,
            mercenaryDps: 7_950_000,
            mercenaryHitChance: 99,
            hitChance: 65,
            primaryDpsLabel: 'MercenaryDPS'
          })
        })
        if (jobType === 'full_analysis') {
          const stages = {
            load: { snapshot: luminarySnapshot, smartConfig: { configOverrides: { enemyIsBoss: 'Pinnacle' }, activateUtilityFlasks: true, assumptions: [] }, effectiveSkillOverrides: [] },
            gems: { upgrades: [] },
            anoints: { currentAnoint: '', items: [] },
            passives: { swaps: [], masterySwaps: [], nextNodes: [], multiNextNodes: [], refundPointsAvailable: 2 },
            slot_weights: { slots: [{ slotName: 'Helmet', slotKind: 'equipment', potentialScore: 5, statWeights: [{ stat: 'Life', dpsPctPerUnit: 0, ehpPctPerUnit: 0.05 }] }], jewels: [] },
            watchers_eye: { activeAuras: ['Wrath'], targetSlotName: 'Jewel 1', targetMode: 'occupied', targetNodeId: 100, combos: [] }
          }
          return new Response(JSON.stringify({
            jobId,
            jobType,
            status: isPartial ? 'running' : 'completed',
            partial: isPartial,
            completedStages: ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'],
            version: { pobVersion: '2.69.0' },
            result: { stages }
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (jobType === 'load_build') {
          const refSnapshot = makeSampleSnapshot({
            slots: [
              {
                slotName: 'Helmet',
                isEmpty: false,
                isUnique: false,
                name: 'Reference God Crown',
                baseName: 'Hubris Circlet',
                rawText: 'Rarity: RARE\nReference God Crown\nHubris Circlet\nItem Level: 86\n+120 to maximum Life\n+45% to Fire Resistance\n+45% to Cold Resistance'
              }
            ]
          })
          return new Response(JSON.stringify({ jobId, jobType, status: 'completed', version: { pobVersion: '2.69.0' }, result: refSnapshot }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (jobType === 'screen_slot_uniques') {
          return new Response(JSON.stringify({ jobId, jobType, status: 'completed', version: { pobVersion: '2.69.0' }, result: { candidates: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (jobType === 'evaluate_candidates') {
          return new Response(JSON.stringify({ jobId, jobType, status: 'completed', version: { pobVersion: '2.69.0' }, result: { before: makeMetrics(), results: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (jobType === 'evaluate_reference_diff') {
          return new Response(JSON.stringify({ jobId, jobType, status: 'completed', version: { pobVersion: '2.69.0' }, result: { before: makeMetrics(), slotResults: [], jewelResults: [], gemResults: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (jobType === 'evaluate_patches') {
          return new Response(JSON.stringify({
            jobId,
            jobType,
            status: 'completed',
            version: { pobVersion: '2.69.0' },
            result: { before: makeMetrics(), after: makeMetrics({ combinedDps: 9_000_000 }), delta: { dpsPct: 12.5, ehpPct: 1 }, patchedXml: SAMPLE_DIRTY_XML }
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({ jobId, jobType, status: 'completed', version: { pobVersion: '2.69.0' }, result: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    mockFetch.jobs = new Map()

    const realOnlineClient = new OnlinePobClient({
      baseUrl: 'http://127.0.0.1:49999',
      auth: {
        async getSession() { return { accessToken: 'anon_test_tok' } },
        async invalidateToken() {}
      },
      fetchImpl: mockFetch,
      appVersion: '2.6.4'
    })
    const noPobRuntime = {
      async inspectEnvironment() { return { pobInstalled: false, pobDir: '', pobVersion: '', pythonReady: false, ready: false } },
      dispose() {}
    }
    const mockTradeClient = {
      origin: 'https://poe.game.qq.com',
      async search() { return { id: 'q1', result: ['list-1'], total: 1 } },
      async fetch() {
        return {
          result: [{
            id: 'list-1',
            listing: { price: { amount: 2, currency: 'divine' }, account: { name: 'SecretSeller' }, whisper: '@SecretSeller hi' },
            item: {
              verified: true,
              frameType: 2,
              name: 'Merc Helm',
              typeLine: 'Hubris Circlet',
              baseType: 'Hubris Circlet',
              ilvl: 84,
              explicitMods: ['+90 to maximum Life', '+40% to Fire Resistance']
            }
          }]
        }
      }
    }

    const svc = new PobAdvisorService({
      userData: tmpDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: realOnlineClient,
      tradeClient: mockTradeClient
    })
    await svc.setComputeMode({ mode: 'online' })
    svc.onlineProvider.pollIntervalMs = 5
    svc.onlineProvider.heartbeatIntervalMs = 5000

    const stageEvents = []
    svc.on('stage-result', ev => stageEvents.push(ev))

    const pobCode = encodePobCode(SAMPLE_DIRTY_XML)
    const refCode = encodePobCode(SAMPLE_DIRTY_XML)
    const report = await svc.analyze({
      source: 'code',
      code: pobCode,
      referenceSource: { type: 'code', code: refCode },
      league: 'S30',
      mercenaryConfig: {
        enabled: true,
        role: 'carry',
        name: 'PrivateMercLabel',
        archetypeId: 'kineticist',
        level: 84,
        primarySkill: 'Kinetic Blast',
        gearIds: ['kingmaker'],
        customXml: carryXml45KB
      }
    })

    // NEW-H2: Online diagnostics received { mercenaryConfig } -> Luminary carry build must NOT emit false low-player-hit-chance warning
    assert.equal(report.mercenaryConfig?.enabled, true)
    assert.equal(report.mercenaryConfig?.role, 'carry')
    assert.ok(
      !report.diagnostics.findings.some(f => f.id === 'low-hit-chance'),
      'NEW-H2: online load diagnostics must receive mercenaryConfig so Luminary carry does not trigger player hit-chance false positive'
    )

    // Verify partial preview helper carries mercenaryConfig & detectedMercenarySource
    const acc = svc.createOnlineStageAccumulator({
      mercenaryConfig: report.mercenaryConfig,
      detectedMercenarySource: { kind: 'customXml', label: 'Imported' }
    })
    await svc.ingestOnlineStages(acc, { load: { snapshot: report.snapshot } }, {
      mercenaryConfig: report.mercenaryConfig,
      preferences: report.preferences,
      league: 'S30'
    })
    const preview = svc.buildPartialSessionPreview(acc, {
      mercenaryConfig: report.mercenaryConfig,
      hasCustomMercenaryConfig: true,
      detectedMercenarySource: { kind: 'customXml', label: 'Imported' },
      preferences: report.preferences,
      league: 'S30'
    }, { lockedPobVersion: '2.69.0' })
    assert.equal(preview.mercenaryConfig?.enabled, true)
    assert.equal(preview.mercenaryConfig?.role, 'carry')
    assert.equal(preview.detectedMercenarySource?.kind, 'customXml')

    // Execute follow-up online operations: trade scan, Watcher's Eye scan, and bundle simulation
    await svc.scanTradeSlot({ slotName: 'Helmet', league: 'S30' })
    await svc.scanWatchersEyeCombo({ comboId: 'we-1', statIds: ['explicit.stat_1'], label: 'Wrath', league: 'S30' })
    await svc.simulateBundle({
      patches: [{ type: 'equipItem', slotName: 'Helmet', rawText: 'Rarity: RARE\nHelm\nHubris Circlet\n+90 to maximum Life' }],
      itemTitles: ['更换头盔']
    })

    // Inspect EVERY POST /api/pob/jobs serialized HTTP body (excluding reference load_build which loads referenceXml itself)
    const jobPosts = capturedHttpRequests.filter(r => r.method === 'POST' && r.pathname === '/api/pob/jobs')
    const jobTypesSeen = new Set(jobPosts.map(r => r.parsedBody.jobType))
    for (const expectedType of ['full_analysis', 'evaluate_reference_diff', 'screen_slot_uniques', 'evaluate_candidates', 'evaluate_patches']) {
      assert.ok(jobTypesSeen.has(expectedType), `expected online jobType ${expectedType} to be executed`)
    }
    for (const post of jobPosts) {
      // Strictly verify ZERO PII leaked in the actual serialized HTTP request text!
      assert.doesNotMatch(
        post.rawBody,
        /PrivateMercLabel|MercSecretAcc|MercSecretHero|merctoken999|MercOwner|SecretAcc|SingleQuoteHero|SecretUser|POESESSID|SecretSeller|Unique ID:|<Notes|<Import|<!--/i,
        `PII leaked in outgoing ${post.parsedBody.jobType} HTTP body`
      )
      if (post.parsedBody.jobType === 'load_build') continue // reference XML load itself
      const sentMerc = post.parsedBody.buildContext?.mercenaryConfig
      assert.equal(sentMerc?.enabled, true, `NEW-H1: ${post.parsedBody.jobType} must carry mercenaryConfig.enabled=true`)
      assert.equal(sentMerc?.role, 'carry', `NEW-H1: ${post.parsedBody.jobType} must carry mercenaryConfig.role=carry`)
      assert.equal(sentMerc?.name, undefined, `NEW-C1: ${post.parsedBody.jobType} must strip mercenary name`)
      assert.ok(
        typeof sentMerc?.companionXmlGzipBase64 === 'string' && sentMerc.companionXmlGzipBase64.length > 200,
        `NEW-C1/H1: ${post.parsedBody.jobType} must carry full compressed >32KB companionXmlGzipBase64`
      )
    }

    // NEW-H2: Pinia advisorStore.applyStageResult must NOT overwrite user's dirty mercenaryDraft!
    const origPobAdvisorApi = electronApi.pobAdvisor
    try {
      setActivePinia(createPinia())
      const store = usePobAdvisorStore()
      store.report = {
        sessionId: 'sess-merc-1',
        sourceLabel: 'LuminaryHero',
        mercenaryConfig: { enabled: true, role: 'support', archetypeId: 'kineticist', level: 83, auras: ['wrath'], curses: [], gearIds: [] }
      }
      store.syncMinionDraftFromReport(store.report)
      assert.equal(store.isMercenaryDraftDirty, false)
      // User edits draft to add a gear item (draft becomes dirty)
      store.mercenaryDraft.gearIds = ['kingmaker']
      assert.equal(store.isMercenaryDraftDirty, true)
      store.analyzing = true
      store.taskState.taskId = 'task-merc-stage'
      store.applyStageResult({
        taskId: 'task-merc-stage',
        completedStages: ['load'],
        partialReport: {
          sessionId: 'partial-merc',
          sourceLabel: 'LuminaryHero',
          partial: true,
          mercenaryConfig: { enabled: false, role: 'support', archetypeId: 'kineticist', level: 83, auras: [], curses: [], gearIds: [] },
          snapshot: makeSampleSnapshot()
        }
      })
      assert.deepEqual(store.mercenaryDraft.gearIds, ['kingmaker'], 'NEW-H2: dirty mercenaryDraft must NOT be clobbered by streaming stage preview')
    } finally {
      electronApi.pobAdvisor = origPobAdvisorApi
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('[Spec-P0-2 / Spec-P1-5 / Standards-P1-3] background online recovery before status load never misjudges modeMismatch or freezes UI, mode switch & concurrent task guard recovery cleanly, and AuraCombatConfigPanel mercenary controls use hasActiveTask', async () => {
  const { electronApi } = await import('../src/api/electron.js')
  const { usePobAdvisorStore } = await import('../src/domains/pobAdvisor/advisorStore.js')

  // 1. [Spec-P0-2] Fresh store (status.loaded === false, status.computeMode === null) on Home page
  const origPobAdvisorApi = electronApi.pobAdvisor
  try {
    setActivePinia(createPinia())
    const store = usePobAdvisorStore()
    assert.equal(store.status.loaded, false)
    assert.equal(store.status.computeMode, null)

    const notifications = []
    store.installGlobalListeners({ onTaskFinishedNotify: ev => notifications.push(ev) })
    store.advisorPageVisible = false

    // Background recovery emits online progress before refreshStatus() was ever called
    store.setProgress({
      taskId: 'task-bg-rec-1',
      jobId: 'job-bg-rec-1',
      mode: 'online',
      recovered: true,
      jobStatus: 'running',
      stage: 'load',
      percent: 40,
      message: '恢复中的在线任务'
    })
    assert.equal(store.hasActiveTask, true)
    assert.equal(store.taskState.recovered, true)

    // Task finishes while still on Home page (status.loaded is STILL false!)
    store.applyTaskFinished({
      taskId: 'task-bg-rec-1',
      jobId: 'job-bg-rec-1',
      kind: 'analyze',
      mode: 'online',
      recovered: true,
      success: true,
      cancelled: false,
      resultSummary: '在线构筑分析已完成',
      report: {
        sessionId: 'sess-bg-recovered-1',
        sourceLabel: 'HomePageRecoveredHero',
        computeMode: 'online',
        snapshot: makeSampleSnapshot()
      }
    })
    assert.equal(store.report?.sessionId, 'sess-bg-recovered-1', 'recovered online report must NOT be dropped due to unloaded status defaulting to local')
    assert.equal(store.hasActiveTask, false, 'taskState.active must cleanly reset after recovered finish')
    assert.equal(notifications.length, 1, 'recovered online finish must still fire notification')

    // Even if modeMismatch is true (status loaded as local) for an active recovered task, resetActiveTaskFlags MUST still close out
    store.status.loaded = true
    store.status.computeMode = 'local'
    store.taskState = {
      ...store.taskState,
      active: true,
      taskId: 'task-bg-rec-2',
      mode: 'online',
      recovered: true
    }
    store.applyTaskFinished({
      taskId: 'task-bg-rec-2',
      jobId: 'job-bg-rec-2',
      kind: 'analyze',
      mode: 'online',
      recovered: true,
      success: true,
      cancelled: false,
      report: {
        sessionId: 'sess-bg-should-ignore',
        sourceLabel: 'ShouldIgnore',
        computeMode: 'online',
        snapshot: makeSampleSnapshot()
      }
    })
    assert.equal(store.report?.sessionId, 'sess-bg-recovered-1', 'explicit local mode must reject mismatched online report')
    assert.equal(store.hasActiveTask, false, 'mismatched recovered finish must STILL reset active task flags so UI never freezes')
  } finally {
    electronApi.pobAdvisor = origPobAdvisorApi
  }

  // 2. [Spec-P1-5] setComputeMode bumps operationEpoch even when activeTask === null, and recovery aborts cleanly on mode switch or concurrent task without unhandled rejection
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-p1-5-'))
  try {
    let releaseGetJob = null
    const probeClient = {
      async getStatus() { return { available: true, reachable: true, state: 'online', pobVersion: '2.68.0' } },
      async getJob() {
        return await new Promise(resolve => { releaseGetJob = resolve })
      },
      async cancelJob() { return { cancelled: true } }
    }
    const svc = new PobAdvisorService({
      userData: tmpDir,
      serverId: 'cn',
      runtime: {
        async inspectEnvironment() { return { pobInstalled: true, pobDir: tmpDir, pobVersion: '2.68.0', pythonReady: true, ready: true } },
        dispose() {}
      },
      onlineClient: probeClient
    })
    await svc.setComputeMode({ mode: 'online' })
    await svc.onlineProvider.persistActiveJob({
      jobId: 'job-race-switch',
      jobToken: 'tok-race-switch',
      jobType: 'evaluate_patches',
      taskKind: 'bundle',
      context: { kind: 'bundle', sourceLabel: 'RaceHero', itemTitles: ['A'], patchCount: 1 }
    })

    const epochBefore = svc.operationEpoch
    const recoveryKickoff = svc.recoverPersistedOnlineJobIfNeeded()
    await recoveryKickoff
    assert.ok(svc.recoveryPromise, 'recovery should be awaiting getJob')

    // Switch online -> local while activeTask is null and getJob is still in-flight
    await svc.setComputeMode({ mode: 'local' })
    assert.ok(svc.operationEpoch > epochBefore, 'setComputeMode must bump operationEpoch even when activeTask is null')

    // Resolve getJob after mode switched to local -> must NOT start an online active task
    releaseGetJob({ status: 'running' })
    if (svc.recoveryPromise) await svc.recoveryPromise
    assert.equal(svc.activeTask, null, 'recovery must abort cleanly after online->local switch during getJob')
    assert.equal(svc.resolveEffectiveComputeMode(), 'local')

    // Also verify starting another activeTask during await getJob does NOT throw UnhandledPromiseRejection
    await svc.setComputeMode({ mode: 'online' })
    let releaseGetJob2 = null
    probeClient.getJob = async () => await new Promise(resolve => { releaseGetJob2 = resolve })
    await svc.recoverPersistedOnlineJobIfNeeded()
    const competingTask = svc.beginActiveTask({ kind: 'analyze', mode: 'online', label: 'NewTask' })
    releaseGetJob2({ status: 'running' })
    if (svc.recoveryPromise) await svc.recoveryPromise
    assert.equal(svc.activeTask?.id, competingTask.id, 'recovery must yield cleanly to newer activeTask without throwing')
    svc.finishActiveTask(competingTask, { success: false, cancelled: true })
    await svc.dispose()
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }

  // 3. [Standards-P1-3] AuraCombatConfigPanel mercenary controls and submit/remove guards must all use store.hasActiveTask
  const panelSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/AuraCombatConfigPanel.vue'), 'utf8')
  assert.doesNotMatch(panelSrc, /store\.recalculating\s*\|\|\s*store\.analyzing/, 'AuraCombatConfigPanel must not use legacy recalculating||analyzing guard')
  assert.match(panelSrc, /function applyMercenaryConfig\(\)\s*\{\s*if \(store\.hasActiveTask\) return/)
  assert.match(panelSrc, /function removeMercenary\(\)\s*\{\s*if \(store\.hasActiveTask\) return/)
})
