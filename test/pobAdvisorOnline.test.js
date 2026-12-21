import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { compileTemplate, parse as parseSfc } from '@vue/compiler-sfc'
import { ADVISOR_ERROR_CODES, ONLINE_CONSENT_VERSION } from '../shared/pobAdvisor.js'
import { encodePobCode } from '../electron/modules/pobAdvisor/xmlCodec.js'
import {
  assertPayloadCleanForOnline,
  buildSanitizedOnlineBuildContext,
  deidentifyBuildXml,
  findSensitiveKeysInPayload,
  sanitizePatchesForOnline,
  sanitizeRawItemText
} from '../electron/modules/pobAdvisor/sanitizer.js'
import { OnlinePobClient } from '../electron/modules/pobAdvisor/onlineClient.js'
import { OnlinePobProvider } from '../electron/modules/pobAdvisor/providers.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { PobAdvisorError } from '../electron/modules/pobAdvisor/runtime.js'
import { collectActiveTasks } from '../src/stores/globalActivity.js'

const SAMPLE_DIRTY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- local path C:\\Users\\SecretUser\\Documents\\Path of Building\\Builds\\mybuild.xml -->
<PathOfBuilding accountName="SecretAcc#1234" characterName="SecretHero" forumId="999888" pobDir="D:\\PoB">
  <Build level="96" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1" accountName="SecretAcc">
    <PlayerStat stat="CombinedDPS" value="2500000"/>
  </Build>
  <Import lastAccountHash="abc123" lastCharacterHash="def456" lastRealm="PC" exportParty="true"/>
  <Notes>My secret notes with POESESSID=abcdef123456 and Discord tag</Notes>
  <Tree activeSpec="1"><Spec nodes="100,200" localBuildPath="C:\\secret.xml"/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Prophecy Wand
Unique ID: 0123456789abcdef0123456789abcdef
Item Level: 84
+1 to Level of all Spell Skill Gems
    </Item>
    <Slot name="Weapon 1" itemId="1"/>
  </Items>
  <Skills activeSkillSet="1">
    <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
      <Gem nameSpec="Arc" level="20" quality="20" enabled="true"/>
    </Skill>
  </Skills>
  <Config/>
</PathOfBuilding>`

function makeSampleSnapshot(overrides = {}) {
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
    metrics: {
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
      ...(overrides.metrics || {})
    },
    skills: [
      {
        index: 1,
        slot: 'Body Armour',
        enabled: true,
        isMain: true,
        mainActiveSkill: 1,
        gems: [
          { index: 1, nameSpec: 'Arc', level: 20, quality: 20, enabled: true, isSupport: false },
          { index: 2, nameSpec: 'Spell Echo Support', level: 20, quality: 20, enabled: true, isSupport: true }
        ]
      }
    ],
    items: {
      'Weapon 1': {
        id: 1,
        name: 'Test Wand',
        baseName: 'Prophecy Wand',
        rarity: 'RARE',
        rawText: 'Rarity: RARE\nTest Wand\nProphecy Wand\n+1 to Level of all Spell Skill Gems'
      },
      Helmet: {
        id: 2,
        name: 'Test Crown',
        baseName: 'Hubris Circlet',
        rarity: 'RARE',
        rawText: 'Rarity: RARE\nTest Crown\nHubris Circlet\n+85 to maximum Life\n+35% to Fire Resistance'
      }
    },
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
      get: (name) => map.get(String(name || '').toLowerCase()) ?? null
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    }
  }
}

test('sanitizer de-identifies XML, compresses large payloads, and blocks forbidden credential/identity/path keys', () => {
  const clean = deidentifyBuildXml(SAMPLE_DIRTY_XML)
  assert.doesNotMatch(clean, /SecretAcc|SecretHero|999888|SecretUser|POESESSID|Discord/i)
  assert.doesNotMatch(clean, /<Notes\b|<Import\b|Unique ID:|<!--/i)
  assert.doesNotMatch(clean, /pobDir=|localBuildPath=|lastAccountHash=/i)
  assert.match(clean, /<PathOfBuilding\b/)
  assert.match(clean, /Prophecy Wand/)

  // Reject DTD / ENTITY
  assert.throws(
    () => deidentifyBuildXml('<!DOCTYPE foo><PathOfBuilding><Build/></PathOfBuilding>'),
    (err) => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  assert.throws(
    () => deidentifyBuildXml('<!ENTITY xxe "bad"><PathOfBuilding><Build/></PathOfBuilding>'),
    (err) => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )

  // Gzip compression above threshold & lossless gunzip roundtrip
  const ctx = buildSanitizedOnlineBuildContext({
    xml: SAMPLE_DIRTY_XML,
    compressThresholdBytes: 128,
    configOverrides: {
      enemyIsBoss: 'Pinnacle',
      poesessid: 'leak-attempt',
      accountName: 'leak-acc'
    },
    mercenaryConfig: {
      role: 'support',
      pobDir: 'C:\\leak',
      rawItems: {
        Weapon: 'Rarity: RARE\nMerc Blade\nUnique ID: deadbeef\n+10 to Strength'
      }
    }
  })
  assert.equal(ctx.xmlEncoding, 'gzip+base64')
  assert.equal(ctx.xml, undefined)
  assert.ok(typeof ctx.xmlGzipBase64 === 'string' && ctx.xmlGzipBase64.length > 0)
  const decompressed = gunzipSync(Buffer.from(ctx.xmlGzipBase64, 'base64')).toString('utf8')
  assert.equal(decompressed, clean)
  assert.equal(ctx.configOverrides.enemyIsBoss, 'Pinnacle')
  assert.equal(ctx.configOverrides.poesessid, undefined)
  assert.equal(ctx.configOverrides.accountName, undefined)
  assert.equal(ctx.mercenaryConfig.pobDir, undefined)
  assert.doesNotMatch(ctx.mercenaryConfig.rawItems.Weapon, /Unique ID:/i)

  // Raw item text strips Unique ID
  const cleanItem = sanitizeRawItemText('Rarity: UNIQUE\nHeadhunter\nUnique ID: abcdef\n+55 to Dexterity')
  assert.doesNotMatch(cleanItem, /Unique ID:/i)

  // Forbidden payload key scanner
  const leaks = findSensitiveKeysInPayload({
    buildContext: { xml: '<PathOfBuilding/>' },
    nested: [{ whisper: '@seller hi', hideoutToken: 'tok', forumId: '123', POESESSID: 'xyz' }]
  })
  assert.equal(leaks.length, 4)
  assert.throws(
    () => assertPayloadCleanForOnline({ buildContext: { xml: '<PathOfBuilding/>' }, cookie: 'POESESSID=1' }),
    (err) => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )

  // Patch sanitizer keeps only whitelisted fields
  const patches = sanitizePatchesForOnline([
    { type: 'equip_item', slotName: 'Helmet', rawText: 'Rarity: RARE\nHelm\nUnique ID: 999\n+80 Life', seller: 'evil', whisper: '@evil' }
  ])
  assert.equal(patches.length, 1)
  assert.equal(patches[0].seller, undefined)
  assert.equal(patches[0].whisper, undefined)
  assert.doesNotMatch(patches[0].rawText, /Unique ID:/i)
})

test('OnlinePobClient sends dual credentials without Origin, retries 401 refresh, and maps contract error codes', async () => {
  const calls = []
  let tokenCounter = 0
  const auth = {
    async getSession({ force } = {}) {
      if (force) tokenCounter += 1
      return { accessToken: `tok-${tokenCounter}` }
    },
    invalidate() {
      this.invalidated = true
    }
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
        if (statusAttempts === 1) {
          return makeJsonResponse({ code: 'UNAUTHORIZED', error: 'expired' }, 401)
        }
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
  assert.equal(calls.length, 2)
  assert.equal(calls[0].headers.Authorization, 'Bearer tok-0')
  assert.equal(calls[1].headers.Authorization, 'Bearer tok-1')
  assert.equal(calls[1].headers['X-App-Version'], '3.0.1-test')
  assert.equal(calls[1].headers.Origin, undefined)
  assert.equal(calls[1].headers.origin, undefined)

  // Version mismatch maps clearly with version details
  await assert.rejects(
    () => client.createJob({ jobType: 'evaluate_patches', buildContext: { xml: '<PathOfBuilding/>' }, params: {} }, { idempotencyKey: 'idem-12345678' }),
    (err) => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH)
      assert.match(err.message, /2\.68\.0/)
      assert.match(err.message, /2\.69\.0/)
      return true
    }
  )
  assert.equal(calls[2].headers['Idempotency-Key'], 'idem-12345678')

  // Rate limit preserves Retry-After
  await assert.rejects(
    () => client.heartbeatJob('job-1', 'job-tok-1'),
    (err) => err.code === ADVISOR_ERROR_CODES.ONLINE_RATE_LIMITED && err.details?.retryAfter === 9
  )
  assert.equal(calls[3].headers['X-Pob-Job-Token'], 'job-tok-1')

  // Cancel 404 treated as idempotent success
  const cancelRes = await client.cancelJob('missing-id', 'job-tok-1')
  assert.equal(cancelRes.ok, true)
})

test('OnlinePobProvider streams full_analysis partial stages, chunks trade batches by 20, recovers transient disconnect, and cancels on abort/dispose', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-online-provider-'))
  try {
    let pollStep = 0
    let heartbeatCount = 0
    const stageEvents = []
    const progressEvents = []
    const cancelledCalls = []

    const fakeClient = {
      async getStatus() {
        return {
          apiVersion: 1,
          service: { enabled: true, acceptingJobs: true, state: 'healthy', workerState: 'ready' },
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0' },
          queue: { totalWaiting: 1, runningCount: 1, aheadCount: 2, estimatedStartWaitSeconds: 18, etaReliable: true },
          limits: { pollIntervalSeconds: 3, heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 300, maxTradeBatchSize: 20 }
        }
      },
      async createJob(body) {
        if (body.jobType === 'full_analysis') {
          return {
            jobId: 'job-full-1',
            jobToken: 'tok-full-1',
            jobType: 'full_analysis',
            status: 'queued',
            version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', locked: true },
            queue: { totalWaiting: 2, runningCount: 1, aheadCount: 2, estimatedStartWaitSeconds: 16, etaReliable: true },
            progress: { stage: 'queued', stageIndex: 0, stageTotal: 6, percent: 0, completedStages: [], stageResultsAvailable: false },
            pollIntervalSeconds: 0.01
          }
        }
        return {
          jobId: `job-batch-${body.params.batchIndex}`,
          jobToken: `tok-batch-${body.params.batchIndex}`,
          jobType: body.jobType,
          status: 'completed',
          version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', locked: true },
          queue: { totalWaiting: 0, runningCount: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
          progress: { stage: 'done', stageIndex: 1, stageTotal: 1, percent: 100, completedStages: ['execute'], stageResultsAvailable: false },
          pollIntervalSeconds: 0.01,
          _candidates: body.params.candidates,
          _expectedPobVersion: body.expectedPobVersion
        }
      },
      async getJob(jobId) {
        if (jobId.startsWith('job-batch-')) {
          return {
            jobId,
            status: 'completed',
            version: { pobVersion: '2.69.0' },
            progress: { stage: 'done', stageIndex: 1, stageTotal: 1, percent: 100 }
          }
        }
        pollStep += 1
        if (pollStep === 1) {
          // Simulate transient network drop inside 5-minute grace window
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE, 'network blip', { transientNetwork: true })
        }
        if (pollStep === 2) {
          return {
            jobId,
            status: 'running',
            version: { pobVersion: '2.69.0' },
            queue: { totalWaiting: 1, runningCount: 1, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
            progress: { stage: 'gems', stageIndex: 2, stageTotal: 6, percent: 35, completedStages: ['load', 'gems'], stageResultsAvailable: true }
          }
        }
        return {
          jobId,
          status: 'completed',
          version: { pobVersion: '2.69.0' },
          queue: { totalWaiting: 0, runningCount: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
          progress: { stage: 'done', stageIndex: 6, stageTotal: 6, percent: 100, completedStages: ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'], stageResultsAvailable: true }
        }
      },
      async heartbeatJob() {
        heartbeatCount += 1
        return { ok: true }
      },
      async getJobResult(jobId, _token, { mode, afterStage }) {
        if (jobId.startsWith('job-batch-')) {
          return {
            pending: false,
            delivered: true,
            version: { pobVersion: '2.69.0' },
            result: {
              before: { combinedDps: 2_500_000, ehp: 65_000 },
              results: [
                { id: 'c_0', ok: true, metrics: { combinedDps: 2_800_000, ehp: 66_000 } }
              ]
            }
          }
        }
        if (mode === 'partial') {
          assert.equal(afterStage, '')
          return {
            pending: false,
            partial: true,
            delivered: false,
            completedStages: ['load', 'gems'],
            version: { pobVersion: '2.69.0' },
            result: {
              stages: {
                load: { snapshot: makeSampleSnapshot() },
                gems: { upgrades: [] }
              }
            }
          }
        }
        return {
          pending: false,
          partial: false,
          delivered: true,
          version: { pobVersion: '2.69.0' },
          result: {
            stages: {
              load: { snapshot: makeSampleSnapshot() },
              gems: { upgrades: [] },
              anoints: { results: [] },
              passives: { results: [] },
              slot_weights: { slots: {} },
              watchers_eye: { mods: [] }
            }
          }
        }
      },
      async cancelJob(jobId, jobToken) {
        cancelledCalls.push({ jobId, jobToken })
        return { ok: true }
      }
    }

    let nowMs = 1_700_000_000_000
    const provider = new OnlinePobProvider({
      client: fakeClient,
      userData: tmpDir,
      serverId: 'cn',
      pollIntervalMs: 5,
      heartbeatIntervalMs: 1,
      disconnectGraceMs: 300_000,
      now: () => {
        nowMs += 10
        return nowMs
      }
    })

    const fullRes = await provider.runFullAnalysis({
      xml: SAMPLE_DIRTY_XML,
      objective: 'balanced',
      onProgress: (ev) => progressEvents.push(ev),
      onStageResult: (st) => stageEvents.push(st)
    })
    assert.equal(fullRes.version.pobVersion, '2.69.0')
    assert.ok(fullRes.stages.load?.snapshot)
    assert.equal(stageEvents.length, 1)
    assert.deepEqual(Object.keys(stageEvents[0].stages).sort(), ['gems', 'load'])
    assert.ok(progressEvents.some(e => e.reconnecting === true), 'should emit reconnecting progress on transient blip')
    assert.ok(heartbeatCount >= 1, 'should send heartbeat while polling active job')
    assert.equal(await provider.readPersistedActiveJob(), null, 'persisted active job should be cleared after delivery')

    // 45 candidates -> 3 batches of 20 + 20 + 5, anonymized IDs mapped back, expectedPobVersion locked
    const submittedBatches = []
    const batchProgress = []
    fakeClient.createJob = async (body) => {
      submittedBatches.push(body)
      return {
        jobId: `job-b-${body.params.batchIndex}`,
        jobToken: `tok-b-${body.params.batchIndex}`,
        jobType: body.jobType,
        status: 'queued',
        version: { pobVersion: '2.69.0' },
        pollIntervalSeconds: 0.005
      }
    }
    fakeClient.getJob = async (jobId) => ({
      jobId,
      status: 'completed',
      version: { pobVersion: '2.69.0' },
      progress: { stage: 'done', stageIndex: 1, stageTotal: 1, percent: 100 }
    })
    fakeClient.getJobResult = async (jobId) => {
      const idx = Number(jobId.split('-').pop()) - 1
      const cands = submittedBatches[idx].params.candidates
      return {
        pending: false,
        delivered: true,
        version: { pobVersion: '2.69.0' },
        result: {
          before: { combinedDps: 2_500_000, ehp: 65_000 },
          results: cands.map(c => ({ id: c.id, ok: true, metrics: { combinedDps: 2_600_000, ehp: 65_500 } }))
        }
      }
    }

    const candidates = Array.from({ length: 45 }, (_, i) => ({
      id: `listing-secret-id-${i}`,
      rawText: `Rarity: RARE\nItem ${i}\nHubris Circlet\nUnique ID: secret-${i}\n+${60 + i} to maximum Life`
    }))
    const batchRes = await provider.evaluateCandidateItems({
      xml: SAMPLE_DIRTY_XML,
      slotName: 'Helmet',
      candidates
    }, {
      expectedPobVersion: '2.69.0',
      onProgress: (ev) => batchProgress.push(ev)
    })

    assert.equal(submittedBatches.length, 3)
    assert.deepEqual(submittedBatches.map(b => b.params.candidates.length), [20, 20, 5])
    for (const batchBody of submittedBatches) {
      assert.equal(batchBody.expectedPobVersion, '2.69.0')
      for (const c of batchBody.params.candidates) {
        assert.match(c.id, /^c_\d+$/, 'candidate IDs must be anonymized before upload')
        assert.doesNotMatch(c.rawText, /Unique ID:/i)
      }
    }
    assert.equal(batchRes.results.length, 45)
    assert.equal(batchRes.results[0].id, 'listing-secret-id-0')
    assert.equal(batchRes.results[44].id, 'listing-secret-id-44')
    assert.ok(batchProgress.some(e => e.batch?.current === 2 && e.batch?.total === 3 && e.batch?.waitingNextBatch === true))

    // Dispose cancels active persisted job
    await provider.persistActiveJob({ jobId: 'job-orphan-1', jobToken: 'tok-orphan-1', jobType: 'full_analysis' })
    await provider.dispose()
    assert.ok(cancelledCalls.some(c => c.jobId === 'job-orphan-1' && c.jobToken === 'tok-orphan-1'))
    assert.equal(await provider.readPersistedActiveJob(), null)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('PobAdvisorService enforces consent gate, zero local->online auto fallback, no-PoB full flow, and active task dedup', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pob-advisor-svc-online-'))
  try {
    let onlineRequests = 0
    const createdJobs = []
    const cancelledJobIds = []

    const createMockOnlineClient = ({ holdFirstFullAnalysis = false } = {}) => {
      let releaseHeld = null
      let heldOnce = false
      const client = {
        releaseHeld: () => releaseHeld?.(),
        async getStatus() {
          onlineRequests += 1
          return {
            apiVersion: 1,
            service: { enabled: true, acceptingJobs: true, state: 'healthy', workerState: 'ready' },
            version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', rulePatchFingerprint: 'builtin:empty' },
            queue: { totalWaiting: 0, runningCount: 0, aheadCount: 0, estimatedStartWaitSeconds: 0, etaReliable: true },
            limits: { pollIntervalSeconds: 0.01, heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 300, maxTradeBatchSize: 20 }
          }
        },
        async createJob(body) {
          onlineRequests += 1
          const jobId = `job-${createdJobs.length + 1}`
          createdJobs.push({ jobId, body })
          return {
            jobId,
            jobToken: `tok-${jobId}`,
            jobType: body.jobType,
            status: 'queued',
            version: { pobVersion: '2.69.0', bridgeVersion: '1.0.0', locked: true },
            queue: { totalWaiting: 1, runningCount: 0, aheadCount: 1, estimatedStartWaitSeconds: 5, etaReliable: true },
            progress: { stage: 'queued', stageIndex: 0, stageTotal: body.jobType === 'full_analysis' ? 6 : 1, percent: 0 },
            pollIntervalSeconds: 0.01
          }
        },
        async getJob(jobId) {
          if (holdFirstFullAnalysis && !heldOnce) {
            heldOnce = true
            await new Promise((resolve) => { releaseHeld = resolve })
          }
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
                      scenario: 'pinnacle',
                      configOverrides: { enemyIsBoss: 'Pinnacle' },
                      activateUtilityFlasks: true,
                      assumptions: [{ label: 'Boss 场景', value: 'Pinnacle' }]
                    },
                    effectiveSkillOverrides: [],
                    resolvedMainSocketGroup: 1,
                    resolvedMainActiveSkill: 1
                  },
                  gems: {
                    upgrades: [
                      {
                        groupIndex: 1,
                        gemIndex: 2,
                        currentGem: 'Spell Echo Support',
                        candidateGem: 'Greater Spell Echo Support',
                        metrics: { ...snap.metrics, combinedDps: 2_900_000, fullDps: 2_900_000 },
                        delta: { dpsPct: 16, ehpPct: 0 }
                      }
                    ]
                  },
                  anoints: { results: [] },
                  passives: { results: [] },
                  slot_weights: { slots: [{ slotName: 'Helmet', currentPower: 100, weights: [] }] },
                  watchers_eye: { mods: [], availableAuras: [] }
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
                before: snap.metrics,
                after: { ...snap.metrics, combinedDps: 2_950_000, fullDps: 2_950_000, ehp: 66_000 },
                delta: { dpsPct: 18, ehpPct: 1.5 }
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
                before: snap.metrics,
                results: (rec.body.params.candidates || []).map(c => ({
                  id: c.id,
                  ok: true,
                  metrics: { ...snap.metrics, combinedDps: 2_850_000, fullDps: 2_850_000, ehp: 69_000 }
                }))
              }
            }
          }
          if (jt === 'load_build') {
            return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: snap }
          }
          if (jt === 'evaluate_reference_diff') {
            return {
              pending: false,
              delivered: true,
              version: { pobVersion: '2.69.0' },
              result: { before: snap.metrics, slotResults: [], jewelResults: [], gemResults: [] }
            }
          }
          return { pending: false, delivered: true, version: { pobVersion: '2.69.0' }, result: {} }
        },
        async cancelJob(jobId) {
          cancelledJobIds.push(jobId)
          return { ok: true }
        }
      }
      return client
    }

    // 1. Installed PoB defaults to local & local failure NEVER auto-falls back to online
    const failingLocalRuntime = {
      async inspectEnvironment() {
        return { pobInstalled: true, pobDir: 'C:\\PoB', pobVersion: '2.68.0', pythonReady: true, ready: true, directory: 'C:\\PoB' }
      },
      async call() {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, 'local lua crashed')
      },
      dispose() {}
    }
    const localSvc = new PobAdvisorService({
      userData: path.join(tmpDir, 'local-case'),
      serverId: 'cn',
      runtime: failingLocalRuntime,
      onlineClient: createMockOnlineClient()
    })
    const localEnv = await localSvc.getStatus({ checkOnline: false })
    assert.equal(localEnv.computeMode, 'local')
    assert.equal(localEnv.pobInstalled, true)
    assert.equal(localEnv.recommendedComputeMode, 'local')

    const pobCode = encodePobCode(SAMPLE_DIRTY_XML)
    const beforeOnlineCalls = onlineRequests
    await assert.rejects(
      () => localSvc.analyze({ source: 'code', code: pobCode, objective: 'balanced' }),
      (err) => err?.code === ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE
    )
    assert.equal(onlineRequests, beforeOnlineCalls, 'local failure must NEVER auto-fallback to online upload')

    // 2. Uninstalled PoB recommends online, enforces consent gate, remembers consent, and runs full online flow
    const noPobRuntime = {
      async inspectEnvironment() {
        return { pobInstalled: false, pobDir: '', pobVersion: '', pythonReady: false, ready: false, directory: '' }
      },
      async call() {
        throw new Error('local runtime must not be called in online mode')
      },
      dispose() {}
    }
    const noPobDataDir = path.join(tmpDir, 'nopob-case')
    const noPobSvc = new PobAdvisorService({
      userData: noPobDataDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: createMockOnlineClient()
    })

    const envBeforeConsent = await noPobSvc.getStatus({ checkOnline: true })
    assert.equal(envBeforeConsent.pobInstalled, false)
    assert.equal(envBeforeConsent.computeMode, 'online')
    assert.equal(envBeforeConsent.recommendedComputeMode, 'online')
    assert.deepEqual(envBeforeConsent.localBuilds, [])
    assert.equal(envBeforeConsent.onlineConsentAccepted, false)
    assert.equal(envBeforeConsent.online.pobVersion, '2.69.0')

    // Calling analyze before consent is rejected at service layer
    await assert.rejects(
      () => noPobSvc.analyze({ source: 'code', code: pobCode }),
      (err) => err?.code === ADVISOR_ERROR_CODES.ONLINE_CONSENT_REQUIRED
    )

    // Local builds rejected cleanly when PoB not installed
    await noPobSvc.acceptOnlineConsent()
    await assert.rejects(
      () => noPobSvc.analyze({ source: 'localBuild', localBuildPath: 'missing.xml' }),
      (err) => err?.code === ADVISOR_ERROR_CODES.POB_NOT_INSTALLED
    )

    // Restart remembers consent & computeMode
    const restartedSvc = new PobAdvisorService({
      userData: noPobDataDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: createMockOnlineClient()
    })
    const envAfterRestart = await restartedSvc.getStatus({ checkOnline: true })
    assert.equal(envAfterRestart.onlineConsentAccepted, true)
    assert.equal(envAfterRestart.onlineConsentVersion, ONLINE_CONSENT_VERSION)
    assert.equal(envAfterRestart.computeMode, 'online')

    // Full online analysis without PoB installed
    const session = await restartedSvc.analyze({ source: 'code', code: pobCode, objective: 'balanced' })
    assert.equal(session.computeMode, 'online')
    assert.equal(session.lockedPobVersion, '2.69.0')
    assert.equal(session.snapshot.summary.mainSkillName, 'Arc')

    // Recalculate in online mode
    const recalc = await restartedSvc.recalculate({ objective: 'dps' })
    assert.equal(recalc.computeMode, 'online')
    assert.equal(recalc.lockedPobVersion, '2.69.0')

    // Bundle simulation in online mode (locked version)
    const bundle = await restartedSvc.simulateBundle({
      patches: [{ type: 'equip_item', slotName: 'Helmet', rawText: 'Rarity: RARE\nNew Helm\nHubris Circlet\n+110 to maximum Life' }]
    })
    assert.ok(bundle.after.combinedDps > bundle.before.combinedDps)
    const patchJob = createdJobs.find(j => j.body.jobType === 'evaluate_patches')
    assert.equal(patchJob.body.expectedPobVersion, '2.69.0')

    // Reference build diff in online mode (via referenceSource on analyze)
    const refSession = await restartedSvc.analyze({
      source: 'code',
      code: pobCode,
      referenceSource: { type: 'code', code: pobCode },
      objective: 'balanced'
    })
    assert.ok(refSession.referenceDiff && typeof refSession.referenceDiff === 'object')
    assert.ok(createdJobs.some(j => j.body.jobType === 'load_build'), 'reference diff should load reference XML online')

    // Persisted online job recovery after restart
    const recoveryDir = path.join(tmpDir, 'recovery-case')
    const recoveryClient = createMockOnlineClient()
    const recoverySvc = new PobAdvisorService({
      userData: recoveryDir,
      serverId: 'cn',
      runtime: noPobRuntime,
      onlineClient: recoveryClient
    })
    await recoverySvc.acceptOnlineConsent()
    createdJobs.push({ jobId: 'job-recover-1', body: { jobType: 'full_analysis' } })
    await recoverySvc.onlineProvider.persistActiveJob({
      jobId: 'job-recover-1',
      jobToken: 'tok-recover-1',
      jobType: 'full_analysis',
      taskKind: 'analyze',
      context: {
        effectiveXml: deidentifyBuildXml(SAMPLE_DIRTY_XML),
        sourceLabel: '断线恢复测试构筑',
        profileKey: 'recover-test',
        preferences: { objective: 'balanced' }
      }
    })
    const finishedEvents = []
    recoverySvc.on('task-finished', ev => finishedEvents.push(ev))
    await recoverySvc.recoverPersistedOnlineJobIfNeeded()
    await recoverySvc.recoveryPromise
    assert.ok(finishedEvents.some(ev => ev.recovered === true && ev.success === true && ev.report?.computeMode === 'online'))

    // 3. Active task deduplication & mode switch confirmation/cancellation
    const holdingClient = createMockOnlineClient({ holdFirstFullAnalysis: true })
    const dedupDir = path.join(tmpDir, 'dedup-case')
    const dedupSvc = new PobAdvisorService({
      userData: dedupDir,
      serverId: 'cn',
      runtime: failingLocalRuntime,
      onlineClient: holdingClient
    })
    await dedupSvc.acceptOnlineConsent()
    await dedupSvc.setComputeMode({ mode: 'online' })

    const inFlightPromise = dedupSvc.analyze({ source: 'code', code: pobCode })
    const inFlightErrorPromise = inFlightPromise.then(() => null, err => err)
    // Wait briefly until activeTask is registered
    await new Promise(r => setTimeout(r, 30))
    assert.ok(dedupSvc.getPublicActiveTask(), 'activeTask should be visible while running')

    // Concurrent analyze is rejected with TASK_ALREADY_RUNNING
    await assert.rejects(
      () => dedupSvc.analyze({ source: 'code', code: pobCode }),
      (err) => err?.code === ADVISOR_ERROR_CODES.TASK_ALREADY_RUNNING
    )

    // Switching mode without cancelActive is rejected
    await assert.rejects(
      () => dedupSvc.setComputeMode({ mode: 'local', cancelActive: false }),
      (err) => err?.code === ADVISOR_ERROR_CODES.TASK_ALREADY_RUNNING
    )

    // Switching mode with cancelActive cancels active task & releases job
    const switchPromise = dedupSvc.setComputeMode({ mode: 'local', cancelActive: true })
    holdingClient.releaseHeld()
    const switched = await switchPromise
    assert.equal(switched.computeMode, 'local')
    const inFlightErr = await inFlightErrorPromise
    assert.equal(inFlightErr?.code, ADVISOR_ERROR_CODES.CANCELLED)
    assert.ok(cancelledJobIds.length >= 1, 'cancelling active online task should call DELETE /api/pob/jobs/:id')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('globalActivity includes active pob-advisor online queue/compute tasks and UI SFCs compile cleanly', async () => {
  const tasks = collectActiveTasks({
    pobAdvisor: {
      hasActiveTask: true,
      activeTaskMode: 'online',
      globalTaskSummary: '排队中 · 前方 3 个任务 · 约 35秒'
    }
  })
  const advisorTask = tasks.find(t => t.id === 'pob-advisor')
  assert.ok(advisorTask, 'globalActivity should surface active pob-advisor task')
  assert.deepEqual(advisorTask.route, { path: '/pob-export', query: { tab: 'advisor' } })
  assert.match(advisorTask.detail, /前方 3 个任务/)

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
    assert.equal(errors.length, 0, `${rel} SFC parse failed: ${errors.map(e => e.message).join('; ')}`)
    const compiled = compileTemplate({ source: descriptor.template.content, filename: abs, id: rel })
    assert.equal(compiled.errors.length, 0, `${rel} template compile failed: ${compiled.errors.join('; ')}`)
  }

  // Verify key UX elements exist in SFC templates
  const exportViewSrc = await fs.readFile(path.resolve('src/domains/pobExport/PobExportView.vue'), 'utf8')
  assert.match(exportViewSrc, /el-radio-group/, 'PobExportView should use Element Plus mode switcher')
  assert.match(exportViewSrc, /在线计算/, 'PobExportView should show online mode option')

  const taskCardSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/OnlineTaskStatusCard.vue'), 'utf8')
  assert.match(taskCardSrc, /队列总数/)
  assert.match(taskCardSrc, /前方任务（含运行中）/)
  assert.match(taskCardSrc, /重新估算/)
  assert.match(taskCardSrc, /下一批/)
  assert.match(taskCardSrc, /取消任务/)

  const consentSrc = await fs.readFile(path.resolve('src/domains/pobAdvisor/OnlineConsentDialog.vue'), 'utf8')
  assert.match(consentSrc, /ONLINE_DATA_SCOPE_NOTICE/)
  assert.match(consentSrc, /严禁上传/)
})
