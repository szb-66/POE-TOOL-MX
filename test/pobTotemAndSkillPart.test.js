import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { evaluateConstraints } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { evaluateBuildHealthV2 } from '../electron/modules/pobAdvisor/healthModel.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { OnlinePobProvider } from '../electron/modules/pobAdvisor/providers.js'
import { HeadlessPobRuntime, PobAdvisorError, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { buildSanitizedOnlineBuildContext } from '../electron/modules/pobAdvisor/sanitizer.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { formatTotemDpsBreakdown } from '../src/domains/pobAdvisor/swapHealthDisplay.js'

function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (!fs.existsSync(cfgPath)) return ''
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return resolvePobPortableDir(cfg)
  } catch {
    return ''
  }
}

function buildMinimalXml({
  level = 95,
  className = 'Templar',
  ascendClassName = 'Hierophant',
  classId = 5,
  ascendClassId = 2,
  nodes = '',
  itemsXml = '',
  skillsXml = '',
  configXml = ''
} = {}) {
  return [
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="1" bandit="None" pantheonMajorGod="None" pantheonMinorGod="None"/>`,
    '\t<Tree activeSpec="1">',
    `\t\t<Spec title="Default" treeVersion="3_30" classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}"/>`,
    '\t</Tree>',
    '\t<Items activeItemSet="1">',
    itemsXml,
    '\t\t<ItemSet id="1">',
    '\t\t\t<Slot name="Weapon 1" itemId="1"/>',
    '\t\t\t<Slot name="Weapon 2" itemId="2"/>',
    '\t\t\t<Slot name="Amulet" itemId="3"/>',
    '\t\t</ItemSet>',
    '\t</Items>',
    '\t<Skills activeSkillSet="1">',
    '\t\t<SkillSet id="1">',
    skillsXml,
    '\t\t</SkillSet>',
    '\t</Skills>',
    `\t<Config>${configXml}</Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ============================================================================
// 1. Unit Tests: Constraint Guard, Localizer, Sanitizer, Health Model
// ============================================================================

test('constraintGuard: blocks SKILL_DURATION_DROP when skillDurationProtected is true and allows when false', () => {
  const base = {
    life: 3500,
    energyShield: 800,
    mana: 1600,
    manaUnreserved: 600,
    manaUnreservedKnown: true,
    manaCost: 40,
    fireRes: 75,
    coldRes: 75,
    lightningRes: 75,
    chaosRes: 50,
    fireResMax: 75,
    coldResMax: 75,
    lightningResMax: 75,
    chaosResMax: 75,
    str: 120,
    dex: 120,
    int: 300,
    reqStr: 100,
    reqDex: 100,
    reqInt: 155,
    skillDurationProtected: true,
    skillDurationMod: 2.31
  }

  // Dropping duration mod while protected -> hard violation SKILL_DURATION_DROP
  const dropped = evaluateConstraints({
    before: base,
    after: { ...base, skillDurationMod: 2.06 }
  })
  assert.equal(dropped.passed, false)
  assert.ok(dropped.violations.some(v => v.code === 'SKILL_DURATION_DROP'))

  // Preserving or increasing duration mod -> passes
  const kept = evaluateConstraints({
    before: base,
    after: { ...base, skillDurationMod: 2.31 }
  })
  assert.equal(kept.passed, true)
  assert.equal(kept.violations.length, 0)

  // Unprotected skill / Part 2 (PoB prices duration directly) -> no SKILL_DURATION_DROP
  const unprotected = evaluateConstraints({
    before: { ...base, skillDurationProtected: false },
    after: { ...base, skillDurationProtected: false, skillDurationMod: 1.8 }
  })
  assert.equal(unprotected.passed, true)
  assert.ok(!unprotected.violations.some(v => v.code === 'SKILL_DURATION_DROP'))

  // P1-2: Bundle / combo evaluation (isReferenceReplacement: true) MUST NOT bypass SKILL_DURATION_DROP
  const bundleDropped = evaluateConstraints({
    before: base,
    after: { ...base, skillDurationMod: 1.85 },
    isReferenceReplacement: true
  })
  assert.equal(bundleDropped.passed, false)
  assert.ok(bundleDropped.violations.some(v => v.code === 'SKILL_DURATION_DROP'))
})

test('P2-2: formatTotemDpsBreakdown distinguishes pure linear totems from mixed hit+non-stacking DoT totems', () => {
  // Pure linear 4-totem (Storm Burst of Repulsion)
  const linear = formatTotemDpsBreakdown({
    activeDpsField: 'TotemDPS',
    primaryDps: 6_086_568,
    totemDps: 1_521_642,
    totemCount: 4
  })
  assert.equal(linear.isTotemScaled, true)
  assert.equal(linear.isLinear, true)
  assert.equal(linear.shortText, '单图腾 152.2 万 × 4 图腾')

  // Mixed Fireball Totem (Hit x 3 + non-stacking Ignite x 1): 1581.72 != 809.69 * 3
  const mixed = formatTotemDpsBreakdown({
    activeDpsField: 'TotemDPS',
    primaryDps: 1581.72,
    totemDps: 809.69,
    totemCount: 3,
    totemHasNonStackingDot: true,
    totemScalingIsLinear: false
  })
  assert.equal(mixed.isTotemScaled, true)
  assert.equal(mixed.isLinear, false)
  assert.equal(mixed.shortText, '3 图腾总计（单图腾 810，不可叠加持续伤计 1 倍）')
  assert.doesNotMatch(mixed.shortText, /×\s*3\s*图腾/)
  assert.match(mixed.tooltip, /不可叠加持续伤计 1 倍/)

  // P2-4: High-hit + tiny-ignite Fireball Totem (39415.29 * 3 = 118245.87 vs 117398.52 -> 0.72% delta < 1%):
  // Authoritative totemHasNonStackingDot/totemScalingIsLinear MUST still classify it as non-linear!
  const tinyIgniteMixed = formatTotemDpsBreakdown({
    activeDpsField: 'TotemDPS',
    primaryDps: 117398.52,
    totemDps: 39415.29,
    totemCount: 3,
    totemHasNonStackingDot: true,
    totemScalingIsLinear: false
  })
  assert.equal(tinyIgniteMixed.isTotemScaled, true)
  assert.equal(tinyIgniteMixed.isLinear, false)
  assert.match(tinyIgniteMixed.shortText, /不可叠加持续伤计 1 倍/)
  assert.doesNotMatch(tinyIgniteMixed.shortText, /×\s*3\s*图腾/)
})

test('P1-4: OnlinePobProvider omits default mainSkillPart and gracefully falls back when strict legacy server rejects explicit mainSkillPart', async () => {
  const receivedBodies = []
  const fakeClient = {
    async createJob(body) {
      receivedBodies.push(structuredClone(body))
      if (Object.prototype.hasOwnProperty.call(body.buildContext || {}, 'mainSkillPart')) {
        throw new PobAdvisorError('POB_INVALID_PAYLOAD', 'Unknown field: buildContext.mainSkillPart', {
          status: 400,
          field: 'buildContext.mainSkillPart'
        })
      }
      return { jobId: `job_${receivedBodies.length}`, jobToken: 'tok_1', status: 'completed' }
    },
    async getJob(jobId) {
      return { jobId, status: 'completed', completedStages: ['load'], result: { stages: { load: { snapshot: { summary: {}, metrics: {} } } } } }
    },
    async getJobResult(jobId) {
      return { jobId, status: 'completed', completedStages: ['load'], result: { stages: { load: { snapshot: { summary: {}, metrics: {} } } } }, version: { pobVersion: '2.68.1' } }
    }
  }

  const provider = new OnlinePobProvider({ client: fakeClient, userData: '' })
  const xml = '<PathOfBuilding><Build level="95"/></PathOfBuilding>'

  // 1. Default call (mainSkillPart omitted/null): payload has NO mainSkillPart key at all
  const defaultRes = await provider.runFullAnalysis({ xml, mainSocketGroup: 1, mainActiveSkill: 1, mainSkillPart: null })
  assert.equal(receivedBodies.length, 1)
  assert.equal('mainSkillPart' in receivedBodies[0].buildContext, false)
  assert.equal(Boolean(defaultRes.skillPartUnsupportedByServer), false)

  // 2. Explicit mainSkillPart=2 against strict legacy server: retries once without mainSkillPart with fresh idempotencyKey
  const progressMsgs = []
  const fallbackRes = await provider.runFullAnalysis({
    xml,
    mainSocketGroup: 1,
    mainActiveSkill: 1,
    mainSkillPart: 2,
    onProgress: info => { if (info?.message) progressMsgs.push(info.message) }
  })
  assert.equal(receivedBodies.length, 3)
  assert.equal(receivedBodies[1].buildContext.mainSkillPart, 2)
  assert.equal('mainSkillPart' in receivedBodies[2].buildContext, false)
  assert.notEqual(receivedBodies[1].idempotencyKey, receivedBodies[2].idempotencyKey)
  assert.equal(fallbackRes.skillPartUnsupportedByServer, true)
  assert.ok(progressMsgs.some(m => /暂不支持技能形态切换/.test(m)))
})

test('Round-2 Audit Unit Regressions: P1 online skill-switch no part bleed, P2-1 recalculate group+part TDZ, P2-2 legacy 400 fallback reconnect recovery', async () => {
  const makeOnlineXml = (skillsInner, mainSocketGroup = 1) => [
    '<PathOfBuilding>',
    `\t<Build level="95" targetVersion="3_0" className="Templar" ascendClassName="Hierophant" mainSocketGroup="${mainSocketGroup}"/>`,
    '\t<Tree activeSpec="1"><Spec title="Default" treeVersion="3_30" classId="5" ascendClassId="2" nodes=""/></Tree>',
    '\t<Items activeItemSet="1"><ItemSet id="1"/></Items>',
    '\t<Skills activeSkillSet="1"><SkillSet id="1">',
    skillsInner,
    '\t</SkillSet></Skills>',
    '\t<Config/>',
    '</PathOfBuilding>'
  ].join('\n')

  const iceSpearXml = makeOnlineXml(
    '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Ice Spear"/></Skill>',
    1
  )
  const stormBurstXml = makeOnlineXml(
    '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Storm Burst of Repulsion"/><Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/></Skill>',
    1
  )
  const twoGroupXml = makeOnlineXml([
    '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Arc"/></Skill>',
    '<Skill enabled="true" slot="Weapon 1" mainActiveSkill="1"><Gem enabled="true" level="20" quality="20" nameSpec="Storm Burst of Repulsion"/></Skill>'
  ].join('\n'), 1)

  const buildOnlineSnap = ({ skillName, mainSocketGroup = 1, part = 1, parts = [], skills = [] }) => ({
    summary: {
      level: 95,
      className: 'Templar',
      ascendClassName: 'Hierophant',
      mainSocketGroup,
      mainActiveSkill: 1,
      mainSkillName: skillName,
      mainSkillPart: parts.length > 1 ? part : null,
      mainSkillPartName: parts.find(p => p.index === part)?.name || '',
      mainSkillParts: parts
    },
    metrics: {
      activeDpsField: 'CombinedDPS',
      primaryDps: 2_000_000,
      life: 4000,
      energyShield: 1000,
      mana: 1500,
      manaUnreserved: 500,
      manaUnreservedKnown: true,
      fireRes: 75,
      coldRes: 75,
      lightningRes: 75,
      chaosRes: 20,
      fireResMax: 75,
      coldResMax: 75,
      lightningResMax: 75,
      chaosResMax: 75,
      ehp: 60000,
      skillDurationProtected: skillName === 'Storm Burst of Repulsion' && part === 1
    },
    skills,
    slots: [],
    flasks: []
  })

  // --- P1 & P2-1: Online same-char skill switch + simultaneous mainSocketGroup & mainSkillPart ---
  const tmpDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-r2-p1-'))
  try {
    const submittedRequests = []
    const mockOnlineClient = {
      async createJob(body) {
        submittedRequests.push(structuredClone(body))
        return { jobId: `job_${submittedRequests.length}`, jobToken: 'tok_x', status: 'completed' }
      },
      async getJob(jobId) {
        return this.getJobResult(jobId)
      },
      async getJobResult(jobId) {
        const idx = Number(String(jobId).split('_')[1]) - 1
        const req = submittedRequests[idx] || {}
        const bc = req.buildContext || {}
        const xml = String(bc.xml || '')
        const grp = Number(bc.mainSocketGroup) || 1
        const part = Number(bc.mainSkillPart) || 1
        let snap
        if (xml.includes('Arc') && xml.includes('Storm Burst of Repulsion')) {
          const isSb = grp === 2
          snap = buildOnlineSnap({
            skillName: isSb ? 'Storm Burst of Repulsion' : 'Arc',
            mainSocketGroup: grp,
            part: isSb ? part : 1,
            parts: isSb ? [{ index: 1, name: '1 Orb Tick' }, { index: 2, name: 'Max Duration Explode' }] : [],
            skills: [
              { index: 1, enabled: true, activeSkillName: 'Arc', activeSkills: [{ index: 1, name: 'Arc' }], gems: [{ gemIndex: 1, name: 'Arc', enabled: true, isSupport: false }] },
              { index: 2, enabled: true, activeSkillName: 'Storm Burst of Repulsion', activeSkills: [{ index: 1, name: 'Storm Burst of Repulsion' }], gems: [{ gemIndex: 1, name: 'Storm Burst of Repulsion', enabled: true, isSupport: false }] }
            ]
          })
        } else if (xml.includes('Storm Burst of Repulsion')) {
          snap = buildOnlineSnap({
            skillName: 'Storm Burst of Repulsion',
            mainSocketGroup: 1,
            part,
            parts: [{ index: 1, name: '1 Orb Tick' }, { index: 2, name: 'Max Duration Explode' }],
            skills: [
              { index: 1, enabled: true, activeSkillName: 'Storm Burst of Repulsion', activeSkills: [{ index: 1, name: 'Storm Burst of Repulsion' }], gems: [{ gemIndex: 1, name: 'Storm Burst of Repulsion', enabled: true, isSupport: false }] }
            ]
          })
        } else {
          snap = buildOnlineSnap({
            skillName: 'Ice Spear',
            mainSocketGroup: 1,
            part,
            parts: [{ index: 1, name: 'First Form' }, { index: 2, name: 'Second Form' }],
            skills: [
              { index: 1, enabled: true, activeSkillName: 'Ice Spear', activeSkills: [{ index: 1, name: 'Ice Spear' }], gems: [{ gemIndex: 1, name: 'Ice Spear', enabled: true, isSupport: false }] }
            ]
          })
        }
        return {
          jobId,
          status: 'completed',
          completedStages: ['load'],
          result: { stages: { load: { snapshot: snap } } },
          version: { pobVersion: '2.68.1' }
        }
      }
    }

    const onlineProvider = new OnlinePobProvider({ client: mockOnlineClient, userData: tmpDir1 })
    const service = new PobAdvisorService({
      onlineProvider,
      pobLauncher: { snapshot: () => ({}), getState: async () => ({ state: {} }) },
      userData: tmpDir1
    })
    service.settings = { ...service.settings, computeMode: 'online' }
    service.settingsLoaded = true

    // Step 1: Analyze Ice Spear under SameOnlineChar and switch to Part 2
    await service.analyze({ source: 'code', code: iceSpearXml, character: 'SameOnlineChar', league: 'TestLeague' })
    const icePart2 = await service.recalculate({ mainSkillPart: 2 })
    assert.equal(icePart2.snapshot.summary.mainSkillPart, 2)
    assert.equal(service.session.manualMainSkillPart, 2)
    assert.equal(service.session.manualMainSkillPartSkill?.skillName, 'Ice Spear')

    // Step 2 (P1): Re-analyze SAME character with NEW XML (Storm Burst of Repulsion) -> MUST NOT send old Part 2!
    const reqCountBefore = submittedRequests.length
    const sbRes = await service.analyze({ source: 'code', code: stormBurstXml, character: 'SameOnlineChar', league: 'TestLeague' })
    const sbReq = submittedRequests[reqCountBefore]
    assert.equal(
      Object.prototype.hasOwnProperty.call(sbReq.buildContext || {}, 'mainSkillPart'),
      false,
      '同角色换新 XML 更换主技能重析时，绝不可把旧 Ice Spear 的 Part 2 串传给 Storm Burst of Repulsion'
    )
    assert.equal(sbRes.snapshot.summary.mainSkillPart, 1)
    assert.equal(sbRes.snapshot.metrics.skillDurationProtected, true)
    assert.equal(service.session.manualMainSkillPart, null)

    // Step 3 (P2-1): Simultaneously pass valid mainSocketGroup=2 AND mainSkillPart=2 to recalculate -> NO TDZ crash!
    await service.analyze({ source: 'code', code: twoGroupXml, character: 'TwoGroupChar', league: 'TestLeague' })
    const switched = await service.recalculate({ mainSocketGroup: 2, mainSkillPart: 2 })
    assert.equal(switched.snapshot.summary.mainSocketGroup, 2)
    assert.equal(switched.snapshot.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(switched.snapshot.summary.mainSkillPart, 2)
    assert.equal(service.session.manualMainSkillName, 'Storm Burst of Repulsion')
    assert.equal(service.session.manualMainSkillPart, 2)
    assert.equal(service.session.manualMainSkillPartSkill?.skillName, 'Storm Burst of Repulsion')
    assert.equal(service.session.manualMainSkillPartSkill?.mainSocketGroup, 2)
  } finally {
    fs.rmSync(tmpDir1, { recursive: true, force: true })
  }

  // --- P2-2: Strict legacy online server HTTP 400 fallback clears persisted manualMainSkillPart for reconnect recovery ---
  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-r2-p2-2-'))
  try {
    let persistedRecordSeen = null
    const legacyClient = {
      async createJob(body) {
        if (Object.prototype.hasOwnProperty.call(body.buildContext || {}, 'mainSkillPart')) {
          throw new PobAdvisorError('POB_INVALID_PAYLOAD', 'Unknown field: buildContext.mainSkillPart', {
            status: 400,
            field: 'buildContext.mainSkillPart'
          })
        }
        return { jobId: 'job_legacy_recover', jobToken: 'tok_leg', status: 'running' }
      },
      async getJob() {
        // Capture persisted active-job file mid-flight before completion clears it
        const activeFile = legacyProvider.activeJobFilePath()
        if (activeFile && fs.existsSync(activeFile)) {
          persistedRecordSeen = JSON.parse(fs.readFileSync(activeFile, 'utf8'))
        }
        return this.getJobResult()
      },
      async getJobResult() {
        return {
          jobId: 'job_legacy_recover',
          status: 'completed',
          completedStages: ['load'],
          result: {
            stages: {
              load: {
                snapshot: buildOnlineSnap({
                  skillName: 'Storm Burst of Repulsion',
                  mainSocketGroup: 1,
                  part: 1,
                  parts: [{ index: 1, name: '1 Orb Tick' }, { index: 2, name: 'Max Duration Explode' }],
                  skills: []
                })
              }
            }
          },
          version: { pobVersion: '2.68.1' }
        }
      }
    }

    const legacyProvider = new OnlinePobProvider({ client: legacyClient, userData: tmpDir2, pollIntervalMs: 10 })
    const initialCtx = {
      effectiveXml: stormBurstXml,
      sourceLabel: 'LegacyChar',
      profileKey: 'TestLeague:LegacyChar',
      sourceWarnings: [],
      league: 'TestLeague',
      manualMainSkillPart: 2,
      manualMainSkillPartBinding: { skillName: 'Storm Burst of Repulsion', mainSocketGroup: 1, mainActiveSkill: 1 }
    }
    const res = await legacyProvider.runFullAnalysis({
      xml: stormBurstXml,
      mainSocketGroup: 1,
      mainActiveSkill: 1,
      mainSkillPart: 2,
      persistContext: initialCtx
    })
    assert.equal(res.skillPartUnsupportedByServer, true)
    assert.ok(persistedRecordSeen, '应持久化在线重连恢复上下文')
    assert.equal(persistedRecordSeen.context.manualMainSkillPart, null, '400 降级后持久化恢复上下文必须清空 manualMainSkillPart')
    assert.equal(persistedRecordSeen.context.skillPartUnsupportedByServer, true, '400 降级后持久化恢复上下文必须标记 skillPartUnsupportedByServer')

    // Simulate reconnect recovery using the persisted context on a fresh service
    const recoverService = new PobAdvisorService({
      onlineProvider: legacyProvider,
      pobLauncher: { snapshot: () => ({}), getState: async () => ({ state: {} }) },
      userData: tmpDir2
    })
    recoverService.settings = { ...recoverService.settings, computeMode: 'online' }
    recoverService.settingsLoaded = true
    const recoveredReport = await recoverService.finishOnlineFullAnalysisFromAttach({
      attachPromise: Promise.resolve(await legacyClient.getJobResult()),
      ctx: persistedRecordSeen.context,
      taskEpoch: recoverService.operationEpoch,
      taskId: '',
      signal: new AbortController().signal
    })
    assert.equal(recoverService.session.manualMainSkillPart, null, '重连恢复后会话 manualMainSkillPart 必须为 null')
    assert.equal(recoverService.session.manualMainSkillPartSkill, null)
    assert.ok(
      (recoveredReport.sourceWarnings || []).some(w => /暂不支持技能形态切换/.test(w)),
      '重连恢复后应保留旧服降级提示'
    )
  } finally {
    fs.rmSync(tmpDir2, { recursive: true, force: true })
  }
})

test('localizer: translates TotemDPS and common PoB skillPart labels cleanly', () => {
  const localized = pobLocalizer.localizeSnapshot({
    summary: {
      className: 'Templar',
      ascendClassName: 'Hierophant',
      mainSkillName: 'Storm Burst of Repulsion',
      mainSkillPart: 1,
      mainSkillPartName: '1 Orb Tick',
      mainSkillParts: [
        { index: 1, name: '1 Orb Tick' },
        { index: 2, name: 'Max Duration Explode' }
      ]
    },
    metrics: {
      activeDpsField: 'TotemDPS',
      primaryDps: 6086568,
      totemDps: 1521642,
      totemCount: 4
    },
    skills: [],
    slots: [],
    flasks: []
  })
  assert.equal(localized.metrics.activeDpsFieldZh, '图腾总 DPS')
  assert.equal(localized.summary.mainSkillPartNameZh, '单球单跳')
  assert.deepEqual(
    localized.summary.mainSkillParts.map(p => p.nameZh),
    ['单球单跳', '满持续引爆']
  )
})

test('sanitizer: preserves valid positive integer mainSkillPart and omits invalid values', () => {
  const xml = '<PathOfBuilding><Build level="95"/></PathOfBuilding>'
  const withPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainActiveSkill: 1, mainSkillPart: 2 })
  assert.equal(withPart.mainSkillPart, 2)
  const withoutPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainSkillPart: null })
  assert.equal('mainSkillPart' in withoutPart, false)
  const zeroPart = buildSanitizedOnlineBuildContext({ xml, mainSocketGroup: 3, mainSkillPart: 0 })
  assert.equal('mainSkillPart' in zeroPart, false)
})

test('healthModel: treats Spell Totem linked main skill as intermittent cast duty cycle and reflects multi-totem DPS', () => {
  const makeSnap = (dps, isTotem) => ({
    summary: { level: 100, mainSkillName: 'Storm Burst of Repulsion' },
    metrics: {
      activeDpsField: isTotem ? 'TotemDPS' : 'CombinedDPS',
      primaryDps: dps,
      isTotemSkill: isTotem,
      isSpellSkill: true,
      isAttackSkill: false,
      life: 3300,
      energyShield: 900,
      mana: 1600,
      manaUnreserved: 450,
      manaUnreservedKnown: true,
      manaCost: 40,
      speed: 9.0,
      netManaRegen: 204,
      netLifeRegen: 420,
      netLifeRegenKnown: true,
      netEsRegen: 150,
      netEsRegenKnown: true,
      ehp: 86000,
      physMaxHit: 16000,
      fireMaxHit: 45000,
      coldMaxHit: 45000,
      lightningMaxHit: 45000,
      chaosMaxHit: 25000,
      fireRes: 75,
      coldRes: 75,
      lightningRes: 75,
      chaosRes: 75,
      fireResMax: 75,
      coldResMax: 75,
      lightningResMax: 75,
      chaosResMax: 75
    },
    skills: [],
    slots: [],
    flasks: []
  })

  const singleTotemOld = evaluateBuildHealthV2(makeSnap(1_521_642, false), { scenario: 'pinnacle' })
  const multiTotemNew = evaluateBuildHealthV2(makeSnap(6_086_568, true), { scenario: 'pinnacle' })
  assert.ok(multiTotemNew.pillars.offense.score100 > singleTotemOld.pillars.offense.score100 + 25)
  assert.ok(!multiTotemNew.defects.some(d => d.code === 'MANA_SUSTAIN_TIGHT'), '图腾主技能不应按连续高频自施蓝耗误报缺蓝')
  assert.ok(singleTotemOld.defects.some(d => d.code === 'MANA_SUSTAIN_TIGHT'), '非图腾高频自施仍正常检出持续耗蓝偏紧')
})

// ============================================================================
// 2. Live Headless PoB Integration Tests
// ============================================================================

test('Live PoB: multi-totem auto-scaling, exclusions, FullDPS anti-double-count, +1 totem optimizer scoring, skillPart switching', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB 集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    const basicWand = [
      '<Item id="1">',
      'Rarity: RARE',
      'Test Wand',
      'Profane Wand',
      'Implicits: 1',
      '14% increased Cast Speed',
      '40% increased Spell Damage',
      '</Item>'
    ].join('\n')
    const basicShield = [
      '<Item id="2">',
      'Rarity: RARE',
      'Test Shield',
      'Titanium Spirit Shield',
      'Implicits: 0',
      '+50 to maximum Life',
      '</Item>'
    ].join('\n')
    const basicAmulet = [
      '<Item id="3">',
      'Rarity: RARE',
      'Test Amulet',
      'Amber Amulet',
      'Implicits: 0',
      '+30 to maximum Life',
      '</Item>'
    ].join('\n')
    const plusOneTotemShieldRaw = [
      'Rarity: RARE',
      'Totem Shield',
      'Titanium Spirit Shield',
      'Implicits: 0',
      '+50 to maximum Life',
      '+1 to maximum number of Summoned Totems'
    ].join('\n')

    // Case A: Multi-totem Spell Totem (Storm Burst of Repulsion + Spell Totem + Multiple Totems -> 3 totems)
    const sbTotemXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })

    const sbPart1 = await runtime.call('loadBuildXml', { xml: sbTotemXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(sbPart1.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(sbPart1.summary.mainSkillPart, 1)
    assert.equal(sbPart1.summary.mainSkillPartName, '1 Orb Tick')
    assert.equal(sbPart1.summary.mainSkillParts.length, 2)
    assert.equal(sbPart1.metrics.isTotemSkill, true)
    assert.equal(sbPart1.metrics.totemLimit, 3)
    assert.equal(sbPart1.metrics.totemCount, 3)
    assert.equal(sbPart1.metrics.activeDpsField, 'TotemDPS')
    assert.equal(sbPart1.metrics.skillDurationProtected, true)
    assert.ok(
      Math.abs(sbPart1.metrics.primaryDps - sbPart1.metrics.totemDps * 3) <= sbPart1.metrics.totemDps * 0.01,
      `Expected primaryDps (~3x single), got primary=${sbPart1.metrics.primaryDps} single=${sbPart1.metrics.totemDps}`
    )

    // Case B: Switching skillPart to 2 (Max Duration Explode) updates DPS & disables hidden-duration flag
    const sbPart2 = await runtime.call('loadBuildXml', {
      xml: sbTotemXml,
      mainSocketGroup: 1,
      mainActiveSkill: 1,
      mainSkillPart: 2
    })
    assert.equal(sbPart2.summary.mainSkillPart, 2)
    assert.equal(sbPart2.summary.mainSkillPartName, 'Max Duration Explode')
    assert.equal(sbPart2.metrics.activeDpsField, 'TotemDPS')
    assert.equal(sbPart2.metrics.totemCount, 3)
    assert.equal(sbPart2.metrics.skillDurationProtected, false)
    assert.ok(sbPart2.metrics.primaryDps > sbPart1.metrics.primaryDps * 1.5, 'Part 2 explosion DPS should exceed Part 1 tick DPS')

    // Case C: +1 maximum number of Summoned Totems shield in evaluateCandidateItems yields +33.3% DPS (3 -> 4 totems)
    const shieldEval = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Weapon 2',
      candidates: [{ id: 'plus1-totem-shield', slotName: 'Weapon 2', rawText: plusOneTotemShieldRaw }]
    })
    const shieldRes = shieldEval.results[0]
    assert.equal(shieldRes.ok, true)
    assert.equal(shieldRes.before.totemLimit, 3)
    assert.equal(shieldRes.after.totemLimit, 4)
    assert.equal(shieldRes.after.totemCount, 4)
    assert.ok(
      Math.abs(shieldRes.delta.dpsPct - 33.33) < 1.0,
      `Expected +1 totem (3->4) to give ~+33.3% DPS, got ${shieldRes.delta.dpsPct}%`
    )

    // Case D: FullDPS mode with includeInFullDPS="true" and count="3" MUST NOT double-multiply by totemLimit
    const sbFullDpsXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" includeInFullDPS="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" count="3" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const sbFullSnap = await runtime.call('loadBuildXml', { xml: sbFullDpsXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(sbFullSnap.metrics.activeDpsField, 'FullDPS')
    assert.equal(sbFullSnap.metrics.totemCount, 1, 'FullDPS 模式不得二次乘以图腾上限')
    assert.ok(
      Math.abs(sbFullSnap.metrics.primaryDps - sbPart1.metrics.primaryDps) <= sbPart1.metrics.primaryDps * 0.02,
      `FullDPS(count=3)=${sbFullSnap.metrics.primaryDps} should match auto-scaled 3-totem=${sbPart1.metrics.primaryDps}`
    )

    // Case E: Non-stacking totem exclusion (Searing Bond & Decoy Totem)
    const searingXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Searing Bond"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const searingSnap = await runtime.call('loadBuildXml', { xml: searingXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(searingSnap.metrics.isTotemSkill, true)
    assert.ok(searingSnap.metrics.totemLimit >= 3)
    assert.equal(searingSnap.metrics.activeDpsField, 'CombinedDPS', '灼热连接不可叠加，不应乘以图腾上限')
    assert.equal(searingSnap.metrics.totemCount, 1)
    assert.ok(Math.abs(searingSnap.metrics.primaryDps - searingSnap.metrics.combinedDps) < 1)

    const decoyXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Decoy Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const decoySnap = await runtime.call('loadBuildXml', { xml: decoyXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(decoySnap.metrics.activeDpsField, 'CombinedDPS')
    assert.equal(decoySnap.metrics.totemCount, 1)

    // Case F: Ballista Totem (Artillery Ballista, base ActiveBallistaLimit = 3)
    const bowItem = [
      '<Item id="1">',
      'Rarity: RARE',
      'Test Bow',
      'Thicket Bow',
      'Implicits: 0',
      'Adds 40 to 80 Physical Damage',
      '</Item>'
    ].join('\n')
    const ballistaXml = buildMinimalXml({
      className: 'Ranger',
      ascendClassName: 'Deadeye',
      classId: 2,
      ascendClassId: 2,
      itemsXml: [bowItem, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Artillery Ballista"/>',
        '</Skill>'
      ].join('\n')
    })
    const ballistaSnap = await runtime.call('loadBuildXml', { xml: ballistaXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(ballistaSnap.metrics.isTotemSkill, true)
    assert.ok(ballistaSnap.metrics.totemLimit >= 3, `Expected Artillery Ballista totemLimit >= 3, got ${ballistaSnap.metrics.totemLimit}`)
    assert.equal(ballistaSnap.metrics.totemCount, ballistaSnap.metrics.totemLimit)
    assert.equal(ballistaSnap.metrics.activeDpsField, 'TotemDPS')
    // Artillery Ballista deals fire hit + non-stacking ignite: Hit TotalDPS stacks by totemCount while Ignite stays 1x
    const expectedBallistaDps = ballistaSnap.metrics.totalDps * ballistaSnap.metrics.totemCount + ballistaSnap.metrics.totalDotDps
    assert.ok(
      Math.abs(ballistaSnap.metrics.primaryDps - expectedBallistaDps) <= expectedBallistaDps * 0.02,
      `Expected Artillery Ballista primaryDps (~${expectedBallistaDps}), got ${ballistaSnap.metrics.primaryDps}`
    )
    assert.equal(ballistaSnap.summary.mainSkillParts.length, 0, '非多形态技能不应导出多余形态列表')

    // Case G: Explosive Arrow Ballista (Part 2 Max Sustainable Fuses) already factors activeTotems in PoB -> MUST NOT double multiply!
    const eaBallistaXml = buildMinimalXml({
      className: 'Ranger',
      ascendClassName: 'Deadeye',
      classId: 2,
      ascendClassId: 2,
      itemsXml: [bowItem, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" skillPart="2" skillPartCalcs="2" nameSpec="Explosive Arrow"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Ballista Totem"/>',
        '</Skill>'
      ].join('\n')
    })
    const eaSnap = await runtime.call('loadBuildXml', { xml: eaBallistaXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(eaSnap.metrics.isTotemSkill, true)
    assert.equal(eaSnap.metrics.totemLimit, 3)
    assert.equal(eaSnap.metrics.activeDpsField, 'CombinedDPS', 'Explosive Arrow Part 2 已在 PoB 内计入图腾数，严禁二次相乘')
    assert.equal(eaSnap.metrics.totemCount, 1)
    assert.equal(eaSnap.summary.mainSkillParts.length, 3)

    // Case H: Non-totem, non-multi-part self-cast skill (Arc) -> zero regression
    const arcXml = buildMinimalXml({
      itemsXml: [basicWand, basicShield, basicAmulet].join('\n'),
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Arc"/>',
        '</Skill>'
      ].join('\n')
    })
    const arcSnap = await runtime.call('loadBuildXml', { xml: arcXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(arcSnap.metrics.isTotemSkill, false)
    assert.equal(arcSnap.metrics.activeDpsField, 'CombinedDPS')
    assert.equal(arcSnap.metrics.totemCount, 1)
    assert.equal(arcSnap.metrics.skillDurationProtected, false)
    assert.equal(arcSnap.summary.mainSkillParts.length, 0)
  } finally {
    runtime.dispose()
  }
})

test('Live PoB E2E: 1111.txt 4-totem Storm Burst of Repulsion Part 1 & Part 2 + duration passive protection', async (t) => {
  const pobDir = findInstalledPobDir()
  const samplePath = 'C:\\Users\\A\\Downloads\\1111.txt'
  if (!pobDir || !fs.existsSync(samplePath)) {
    t.skip('缺少本地 PoB 或 1111.txt 样本文件，跳过端到端实测')
    return
  }

  const code = fs.readFileSync(samplePath, 'utf8').trim()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-totem-e2e-'))
  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })
  const service = new PobAdvisorService({
    runtime,
    pobLauncher: { getState: async () => ({ state: { directory: path.dirname(pobDir) } }) },
    userData: tmpDir
  })

  try {
    // 1. Default load (Part 1: 1 Orb Tick)
    const rep1 = await service.analyze({ source: 'code', code })
    assert.equal(rep1.snapshot.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(rep1.snapshot.summary.mainSkillPart, 1)
    assert.equal(rep1.snapshot.summary.mainSkillParts.length, 2)
    assert.equal(rep1.snapshot.metrics.activeDpsField, 'TotemDPS')
    assert.equal(rep1.snapshot.metrics.totemLimit, 4)
    assert.equal(rep1.snapshot.metrics.totemCount, 4)
    assert.equal(rep1.snapshot.metrics.skillDurationProtected, true)
    assert.ok(rep1.snapshot.metrics.totemDps > 1_450_000 && rep1.snapshot.metrics.totemDps < 1_600_000)
    assert.ok(rep1.snapshot.metrics.primaryDps > 5_900_000 && rep1.snapshot.metrics.primaryDps < 6_300_000)

    // Verify NO duration passives (Exceptional Performance / Duration Mastery / Potency of Will / Enduring Bond) are recommended for removal
    const protectedIds = new Set([53042, 29993, 1006, 7688])
    const weakIds1 = (rep1.localOptimizations?.passives?.weakNodes || []).map(w => Number(w.nodeId))
    for (const pid of protectedIds) {
      assert.ok(!weakIds1.includes(pid), `Part 1 weakNodes 不得包含核心持续时间节点 ${pid}`)
    }
    for (const item of rep1.localOptimizations?.passives?.items || []) {
      const removed = item?.patch?.removeNodeIds || []
      for (const rid of removed) {
        assert.ok(!protectedIds.has(Number(rid)), `Part 1 天赋推荐不得退掉核心持续时间节点 ${rid} (${item.title})`)
      }
      if (item?.patch?.type === 'setMastery') {
        assert.notEqual(Number(item.patch.nodeId), 29993, 'Part 1 不得把持续时间专精切换为非持续时间效果')
      }
    }

    // 2. Switch to Part 2 (Max Duration Explode)
    const rep2 = await service.recalculate({ mainSkillPart: 2 })
    assert.equal(rep2.snapshot.summary.mainSkillPart, 2)
    assert.equal(rep2.snapshot.summary.mainSkillPartName, 'Max Duration Explode')
    assert.equal(rep2.snapshot.metrics.activeDpsField, 'TotemDPS')
    assert.equal(rep2.snapshot.metrics.totemCount, 4)
    assert.equal(rep2.snapshot.metrics.skillDurationProtected, false)
    assert.ok(rep2.snapshot.metrics.totemDps > 12_000_000 && rep2.snapshot.metrics.totemDps < 13_200_000)
    assert.ok(rep2.snapshot.metrics.primaryDps > 48_000_000 && rep2.snapshot.metrics.primaryDps < 52_000_000)

    for (const item of rep2.localOptimizations?.passives?.items || []) {
      const removed = item?.patch?.removeNodeIds || []
      for (const rid of removed) {
        assert.ok(!protectedIds.has(Number(rid)), `Part 2 天赋推荐不得退掉核心持续时间节点 ${rid} (${item.title})`)
      }
    }

    // 3. P1-2: Switch back to Part 1 and verify bundle/combo simulation ALSO intercepts removing node 53042 (Exceptional Performance)
    await service.recalculate({ mainSkillPart: 1 })
    const bundleRes = await service.simulateBundle({
      patches: [{ type: 'modifyNodes', removeNodeIds: [53042], addNodeIds: [] }]
    })
    assert.equal(bundleRes.before.skillDurationProtected, true)
    assert.ok(bundleRes.after.skillDurationMod < bundleRes.before.skillDurationMod * 0.95)
    assert.equal(bundleRes.constraints.passed, false, '组合试算在 Part 1 下退掉 53042 必须被 SKILL_DURATION_DROP 拦截')
    assert.ok(
      bundleRes.constraints.violations.some(v => v.code === 'SKILL_DURATION_DROP'),
      `Expected SKILL_DURATION_DROP in bundle constraints, got ${JSON.stringify(bundleRes.constraints.violations)}`
    )
  } finally {
    runtime.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Live PoB Audit Regressions: P1-1 Soul Mantle equip/unequip parity, P1-3 Ball Lightning of Orbiting Parts 1-3, P2-1/P2-3 out-of-bounds skillPart & profile identity binding', async (t) => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB 盲审回归测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  const makeBodyXml = ({ bodyItemXml, skillsXml }) => [
    '<PathOfBuilding>',
    '\t<Build level="90" targetVersion="3_0" className="Templar" ascendClassName="Hierophant" mainSocketGroup="1" bandit="None" pantheonMajorGod="None" pantheonMinorGod="None"/>',
    '\t<Tree activeSpec="1"><Spec title="Default" treeVersion="3_30" classId="5" ascendClassId="2" nodes=""/></Tree>',
    '\t<Items activeItemSet="1">',
    bodyItemXml,
    '\t\t<ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>',
    '\t</Items>',
    '\t<Skills activeSkillSet="1"><SkillSet id="1">',
    skillsXml,
    '\t</SkillSet></Skills>',
    '\t<Config/>',
    '</PathOfBuilding>'
  ].join('\n')

  const plainBodyRaw = [
    'Rarity: RARE',
    'Plain Robe',
    'Spidersilk Robe',
    'Implicits: 0',
    '+40 to maximum Life'
  ].join('\n')
  const soulMantleRaw = [
    'Rarity: UNIQUE',
    'Soul Mantle',
    'Spidersilk Robe',
    'Implicits: 0',
    'Socketed Gems are Supported by Level 20 Spell Totem',
    '100% increased Energy Shield',
    '50% increased Totem Life',
    '+1 to maximum number of Summoned Totems',
    'Inflicts a random Hex on you when your Totems die, with 80% more Effect'
  ].join('\n')
  const arcMultiTotemSkills = [
    '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
    '\t<Gem enabled="true" level="20" quality="20" nameSpec="Arc"/>',
    '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
    '</Skill>'
  ].join('\n')

  try {
    // --- P1-1: Soul Mantle equip/unequip candidate eval MUST match direct XML load exactly ---
    const plainXml = makeBodyXml({ bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`, skillsXml: arcMultiTotemSkills })
    const soulXml = makeBodyXml({ bodyItemXml: `<Item id="1">\n${soulMantleRaw}\n</Item>`, skillsXml: arcMultiTotemSkills })

    const directPlain = await runtime.call('loadBuildXml', { xml: plainXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    const directSoul = await runtime.call('loadBuildXml', { xml: soulXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(directPlain.metrics.isTotemSkill, false)
    assert.equal(directPlain.metrics.activeDpsField, 'CombinedDPS')
    assert.equal(directPlain.metrics.totemCount, 1)
    assert.equal(directSoul.metrics.isTotemSkill, true)
    assert.equal(directSoul.metrics.activeDpsField, 'TotemDPS')
    assert.ok(directSoul.metrics.totemCount >= 3)

    // Equip Soul Mantle onto plain Arc + Multiple Totems via evaluateCandidateItems
    await runtime.call('loadBuildXml', { xml: plainXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    const equipEval = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Body Armour',
      candidates: [{ id: 'equip-sm', slotName: 'Body Armour', rawText: soulMantleRaw }]
    })
    const equipAfter = equipEval.results[0].after
    assert.equal(equipAfter.isTotemSkill, true, '穿上 Soul Mantle 后候选 env 必须识别为图腾技能')
    assert.equal(equipAfter.activeDpsField, 'TotemDPS')
    assert.equal(equipAfter.totemCount, directSoul.metrics.totemCount)
    assert.ok(
      Math.abs(equipAfter.primaryDps - directSoul.metrics.primaryDps) / directSoul.metrics.primaryDps < 0.005,
      `穿上 Soul Mantle 试算 DPS (${equipAfter.primaryDps}) 应与直接加载 XML (${directSoul.metrics.primaryDps}) 精确一致`
    )

    // Unequip Soul Mantle (replace with plain robe) via evaluateCandidateItems
    await runtime.call('loadBuildXml', { xml: soulXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    const unequipEval = await runtime.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Body Armour',
      candidates: [{ id: 'unequip-sm', slotName: 'Body Armour', rawText: plainBodyRaw }]
    })
    const unequipAfter = unequipEval.results[0].after
    assert.equal(unequipAfter.isTotemSkill, false, '脱下 Soul Mantle 后候选 env 必须还原为非图腾技能')
    assert.equal(unequipAfter.activeDpsField, 'CombinedDPS')
    assert.equal(unequipAfter.totemCount, 1)
    assert.ok(
      Math.abs(unequipAfter.primaryDps - directPlain.metrics.primaryDps) / directPlain.metrics.primaryDps < 0.005,
      `脱下 Soul Mantle 试算 DPS (${unequipAfter.primaryDps}) 应与直接加载 XML (${directPlain.metrics.primaryDps}) 精确一致`
    )

    // --- P1-3: Ball Lightning of Orbiting Parts 1, 2, AND 3 all protect Skill Effect Duration ---
    const bloSkills = [
      '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
      '\t<Gem enabled="true" level="20" quality="20" nameSpec="Ball Lightning of Orbiting"/>',
      '</Skill>'
    ].join('\n')
    const bloXml = makeBodyXml({ bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`, skillsXml: bloSkills })
    for (const partIdx of [1, 2, 3]) {
      const snap = await runtime.call('loadBuildXml', { xml: bloXml, mainSocketGroup: 1, mainActiveSkill: 1, mainSkillPart: partIdx })
      assert.equal(snap.summary.mainSkillPart, partIdx)
      assert.equal(snap.metrics.skillDurationProtected, true, `Ball Lightning of Orbiting Part ${partIdx} 必须开启持续时间保护`)
    }

    // --- P2-1: Fireball + Spell Totem + Multiple Totems scales hit component while keeping Ignite 1x ---
    const fbTotemXml = makeBodyXml({
      bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`,
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Fireball"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const fbSnap = await runtime.call('loadBuildXml', { xml: fbTotemXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(fbSnap.metrics.activeDpsField, 'TotemDPS')
    assert.equal(fbSnap.metrics.totemCount, 3)
    assert.equal(fbSnap.metrics.totemHasNonStackingDot, true, '火球图腾必须导出权威标志 totemHasNonStackingDot=true')
    assert.equal(fbSnap.metrics.totemScalingIsLinear, false, '火球图腾含不可叠加点燃必须导出 totemScalingIsLinear=false')
    assert.ok(fbSnap.metrics.primaryDps > fbSnap.metrics.totemDps, '火球图腾总伤应高于单图腾')
    assert.ok(fbSnap.metrics.primaryDps < fbSnap.metrics.totemDps * 3, '火球图腾含不可叠加点燃，总伤应严格小于单图腾 × 3')
    const fbUi = formatTotemDpsBreakdown(fbSnap.metrics)
    assert.equal(fbUi.isTotemScaled, true)
    assert.equal(fbUi.isLinear, false)
    assert.match(fbUi.shortText, /不可叠加持续伤计 1 倍/)

    // --- P2-3: Out-of-bounds mainSkillPart (999 / 0 / -1) MUST NOT clamp to Part 2 (both param AND raw XML <Gem skillPart>) ---
    const sbXml = makeBodyXml({
      bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`,
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Multiple Totems"/>',
        '</Skill>'
      ].join('\n')
    })
    const sbCleanSnap = await runtime.call('loadBuildXml', { xml: sbXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(sbCleanSnap.metrics.activeDpsField, 'TotemDPS')
    assert.equal(sbCleanSnap.metrics.totemHasNonStackingDot, false, '纯击中裂风雷球图腾 totemHasNonStackingDot 应为 false')
    assert.equal(sbCleanSnap.metrics.totemScalingIsLinear, true, '纯击中裂风雷球图腾 totemScalingIsLinear 应为 true')

    for (const badPart of [999, 0, -1]) {
      const badSnap = await runtime.call('loadBuildXml', { xml: sbXml, mainSocketGroup: 1, mainActiveSkill: 1, mainSkillPart: badPart })
      assert.equal(badSnap.summary.mainSkillPart, 1, `参数越界 skillPart=${badPart} 必须回退默认 Part 1，绝不可 clamp 到 Part 2`)
      assert.equal(badSnap.metrics.skillDurationProtected, true)
    }

    // Raw XML <Gem skillPart="999|0|-1"> & skillPartCalcs="999|0|-1" MUST NOT crash CalcActiveSkill.lua:289 or clamp 999 to Part 2!
    for (const rawBadPart of ['999', '0', '-1']) {
      const badRawXml = makeBodyXml({
        bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`,
        skillsXml: [
          '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
          `\t<Gem enabled="true" level="20" quality="20" skillPart="${rawBadPart}" skillPartCalcs="${rawBadPart}" nameSpec="Storm Burst of Repulsion"/>`,
          '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
          '</Skill>'
        ].join('\n')
      })
      const rawBadSnap = await runtime.call('loadBuildXml', { xml: badRawXml, mainSocketGroup: 1, mainActiveSkill: 1 })
      assert.equal(rawBadSnap.summary.mainSkillPart, 1, `原始 XML skillPart="${rawBadPart}" 必须安全回退 Part 1，不得崩溃或被 clamp 到 Part 2`)
      assert.equal(rawBadSnap.metrics.skillDurationProtected, true)
    }
    // Valid raw XML <Gem skillPart="2"> MUST still be preserved!
    const validRawPart2Xml = makeBodyXml({
      bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`,
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
        '\t<Gem enabled="true" level="20" quality="20" skillPart="2" skillPartCalcs="2" nameSpec="Storm Burst of Repulsion"/>',
        '\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
        '</Skill>'
      ].join('\n')
    })
    const validRawPart2Snap = await runtime.call('loadBuildXml', { xml: validRawPart2Xml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(validRawPart2Snap.summary.mainSkillPart, 2, '合法原始 XML skillPart="2" 必须正常保留')
    assert.equal(validRawPart2Snap.metrics.skillDurationProtected, false)

    // Round-3 Audit Regression: Self-closing <SkillSet id="1"/> before activeSkillSet="2" with skillPart="999"
    // MUST NOT swallow SkillSet 2 or allow CalcActiveSkill.lua:285 to clamp 999 to Part 2!
    const selfClosingSkillSetXml = [
      '<PathOfBuilding>',
      '\t<Build level="90" targetVersion="3_0" className="Templar" ascendClassName="Hierophant" mainSocketGroup="1" bandit="None" pantheonMajorGod="None" pantheonMinorGod="None"/>',
      '\t<Tree activeSpec="1"><Spec title="Default" treeVersion="3_30" classId="5" ascendClassId="2" nodes=""/></Tree>',
      '\t<Items activeItemSet="1">',
      `<Item id="1">\n${plainBodyRaw}\n</Item>`,
      '\t\t<ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet>',
      '\t</Items>',
      '\t<Skills activeSkillSet="2">',
      '\t\t<SkillSet id="1"/>',
      '\t\t<SkillSet id="2">',
      '\t\t\t<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
      '\t\t\t\t<Gem enabled="true" level="20" quality="20" skillPart="999" skillPartCalcs="999" nameSpec="Storm Burst of Repulsion"/>',
      '\t\t\t\t<Gem enabled="true" level="20" quality="20" nameSpec="Spell Totem"/>',
      '\t\t\t</Skill>',
      '\t\t</SkillSet>',
      '\t</Skills>',
      '\t<Config/>',
      '</PathOfBuilding>'
    ].join('\n')
    const selfClosingSnap = await runtime.call('loadBuildXml', { xml: selfClosingSkillSetXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    assert.equal(selfClosingSnap.summary.mainSkillName, 'Storm Burst of Repulsion')
    assert.equal(selfClosingSnap.summary.mainSkillPart, 1, '活动集 2 前存在自闭合 <SkillSet id="1"/> 时，skillPart="999" 仍必须安全回退 Part 1')
    assert.equal(selfClosingSnap.metrics.skillDurationProtected, true, '活动集 2 越界回退 Part 1 后持续时间保护必须保持开启')
    // Also verify JS parseSkillGroupsFromXml handles self-closing <SkillSet id="1"/> before activeSkillSet="2"
    const jsParsedSelfClose = new PobAdvisorService({ userData: '' }).parseSkillGroupsFromXml(selfClosingSkillSetXml)
    assert.equal(jsParsedSelfClose?.summary?.mainSkillName, 'Storm Burst of Repulsion')

    // --- P2-3: Saved profile manualMainSkillPart is bound to skill identity and does NOT bleed across different skills ---
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pob-part-bind-'))
    const service = new PobAdvisorService({
      runtime,
      pobLauncher: { getState: async () => ({ state: { directory: path.dirname(pobDir) } }) },
      userData: tmpDir
    })
    try {
      const iceSpearXml = makeBodyXml({
        bodyItemXml: `<Item id="1">\n${plainBodyRaw}\n</Item>`,
        skillsXml: [
          '<Skill enabled="true" slot="Body Armour" mainActiveSkill="1">',
          '\t<Gem enabled="true" level="20" quality="20" nameSpec="Ice Spear"/>',
          '</Skill>'
        ].join('\n')
      })
      // Analyze Storm Burst under character "SameChar", switch to Part 2
      await service.analyze({ source: 'code', code: sbXml, character: 'SameChar', league: 'TestLeague' })
      const sbRep2 = await service.recalculate({ mainSkillPart: 2 })
      assert.equal(sbRep2.snapshot.summary.mainSkillPart, 2)
      assert.equal(service.session.manualMainSkillPart, 2)
      assert.equal(service.session.manualMainSkillPartSkill?.skillName, 'Storm Burst of Repulsion')

      // Now analyze a DIFFERENT main skill (Ice Spear) under the SAME character profile -> Part 2 MUST NOT bleed!
      const iceRep = await service.analyze({ source: 'code', code: iceSpearXml, character: 'SameChar', league: 'TestLeague' })
      assert.equal(iceRep.snapshot.summary.mainSkillName, 'Ice Spear')
      assert.equal(iceRep.snapshot.summary.mainSkillPart, 1, '切换主技能后旧技能保存的 Part 2 不得串用到新技能')
      assert.equal(service.session.manualMainSkillPart, null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  } finally {
    runtime.dispose()
  }
})
