import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildSignedRulesRelease, createEmptyServerCatalogPatch, ENGINE_API_VERSION } from '../shared/analysisRulesProtocol.js'
import {
  buildAuraCombatSummary
} from '../shared/pobAdvisor.js'
import {
  computePobAdvisorPatchFingerprint,
  createEmptyPobAdvisorPatchSnapshot,
  DEFAULT_DIAGNOSTIC_THRESHOLDS,
  isEmptyPobAdvisorPatch,
  sanitizePobAdvisorPatchSnapshot
} from '../shared/pobAdvisorPatchRules.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { loadSandboxedAnalysisEngine, runEngineSmokeCheck } from '../electron/modules/analysisRules/sandbox.js'
import {
  applyAdvisorConstraintPatches,
  evaluateConstraints,
  resetAdvisorConstraintPatches
} from '../electron/modules/pobAdvisor/constraintGuard.js'
import {
  applyAdvisorDiagnosticPatches,
  resetAdvisorDiagnosticPatches,
  runDiagnostics
} from '../electron/modules/pobAdvisor/diagnostics.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      const resolved = resolvePobPortableDir(cfg)
      if (resolved) return resolved
    }
  } catch { /* fallback below */ }
  const fallback = 'G:\\流放之路相关\\PoeCharm-main\\PathOfBuildingCommunity-Portable'
  return resolvePobPortableDir({ directory: fallback })
}

const CAP_RES = {
  fireRes: 75, fireResMax: 75, fireResOverCap: 30,
  coldRes: 75, coldResMax: 75, coldResOverCap: 30,
  lightningRes: 75, lightningResMax: 75, lightningResOverCap: 30,
  chaosRes: 50, chaosResMax: 75,
  physMaxHit: 18000, fireMaxHit: 40000, coldMaxHit: 40000, lightningMaxHit: 40000, chaosMaxHit: 15000,
  freezeImmune: true, corruptedBloodImmune: true
}

function buildTestXml({
  className = 'Marauder',
  ascendClassName = 'Chieftain',
  classId = 1,
  ascendClassId = 3,
  level = 95,
  nodes = '',
  itemsXml = '',
  slotsXml = '',
  socketsXml = '',
  skillsXml = '',
  configXml = '',
  mainSocketGroup = 1
} = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="${mainSocketGroup}"/>`,
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets>${socketsXml}</Sockets></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function createReleaseFetch(baseUrl, release) {
  return async (url) => {
    if (url === `${baseUrl}/resources/rules/v1/stable.json`) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['etag', `"${release.envelope.manifest.releaseId}"`]]),
        json: async () => release.envelope
      }
    }
    if (url === `${baseUrl}/resources/rules/objects/${release.envelope.manifest.bundle.sha256}`) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => release.gzipBytes
      }
    }
    return { ok: false, status: 404, headers: new Map(), json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }
  }
}

// ===========================================================================
// 1. Patch schema, fingerprint & AnalysisRulesManager hot-update wiring (Unit)
// ===========================================================================
test('Phase1-1: pobAdvisorPatchRules sanitization, fingerprint determinism, and AnalysisRulesManager vm hot-update without loop calls', async () => {
  const empty = createEmptyPobAdvisorPatchSnapshot()
  assert.equal(isEmptyPobAdvisorPatch(empty), true)
  assert.equal(computePobAdvisorPatchFingerprint(empty), 'builtin:empty')

  const dirty = sanitizePobAdvisorPatchSnapshot({
    coreMechanicUniques: { add: { 'Foulborn Tabula Rasa': '测试白袍核心机制', '': 'bad' }, remove: ['Nimis'] },
    protectedUtilitySupports: { add: ['Awakened Swift Affliction Support'], remove: ['Lifetap Support'] },
    blacklistedCandidateSupports: { add: ['Chance to Bleed Support'] },
    disruptiveAddKeystones: { add: { 'Test Keystone': { nameZh: '测试基石', reason: '不可自动顺路新增' } } },
    localizationOverrides: {
      classes: { TestAscend: '测试升华' },
      skills: { 'Test Hotfix Skill': '热更新技能' },
      passives: { 'Test Keystone': '测试基石' }
    },
    diagnosticThresholds: {
      physMaxHitLow: 15000,
      eleMaxHitLow: 99999999, // out of bounds -> dropped
      dotCapRatioNear: 0.80,
      triggerNextBreakpointMaxExtraCdr: 8
    },
    ruleVersion: 'cloud:r1:10'
  })

  assert.equal(isEmptyPobAdvisorPatch(dirty), false)
  assert.equal(dirty.coreMechanicUniques.add['tabula rasa'], '测试白袍核心机制')
  assert.deepEqual(dirty.coreMechanicUniques.remove, ['nimis'])
  assert.deepEqual(dirty.protectedUtilitySupports.add, ['swift affliction'])
  assert.deepEqual(dirty.protectedUtilitySupports.remove, ['lifetap'])
  assert.equal(dirty.diagnosticThresholds.physMaxHitLow, 15000)
  assert.equal(dirty.diagnosticThresholds.eleMaxHitLow, undefined)
  assert.equal(dirty.diagnosticThresholds.triggerNextBreakpointMaxExtraCdr, 8)

  const fpA = computePobAdvisorPatchFingerprint({ ...dirty, ruleVersion: 'cloud:a:1' })
  const fpB = computePobAdvisorPatchFingerprint({ ...dirty, ruleVersion: 'cloud:b:2' })
  assert.equal(fpA, fpB, '指纹应仅追踪规则内容，忽略易变 ruleVersion')

  // Real esbuild bundle + node:vm sandbox + AnalysisRulesManager signed hot update
  const { code: baseCode } = await bundleAnalysisEngine()
  const sandboxedBase = loadSandboxedAnalysisEngine({ code: baseCode, timeoutMs: 1500 })
  assert.equal(sandboxedBase.ENGINE_API_VERSION, ENGINE_API_VERSION)
  assert.equal(runEngineSmokeCheck(sandboxedBase).ok, true)

  const hotCode = `${baseCode}
;(function () {
  var base = globalThis.__ANALYSIS_ENGINE__;
  globalThis.__ANALYSIS_ENGINE__ = Object.assign({}, base, {
    getPobAdvisorPatchSnapshot: function () {
      return {
        schemaVersion: 1,
        coreMechanicUniques: { add: { 'tabula rasa': '云端热更核心暗金测试' }, remove: [] },
        uniqueMechanicPatterns: { add: ['hotfix unique trigger test'], remove: [] },
        protectedUtilitySupports: { add: ['added cold damage'], remove: [] },
        blacklistedCandidateSupports: { add: ['faster casting'], remove: [] },
        disruptiveAddKeystones: {
          add: { 'Cloud Forbidden Keystone': { nameZh: '云端禁增基石', reason: '热更测试禁止自动新增' } },
          remove: []
        },
        localizationOverrides: {
          classes: { CloudAscend: '云端新升华' },
          skills: { 'Cloud Bolt': '云端新技能' },
          passives: { 'Cloud Forbidden Keystone': '云端禁增基石' },
          items: { 'Cloud Unique Ring': '云端传奇戒指' },
          stats: { '+#% to Cloud Power': '+#% 云端威能' }
        },
        diagnosticThresholds: {
          physMaxHitLow: 25000,
          triggerNextBreakpointMaxExtraCdr: 8
        }
      };
    }
  });
})();`

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-pob-phase1-rules-'))
  const { privateKey, publicKey } = createKeyPair()
  const baseUrl = 'https://rules.local.test'
  const release = buildSignedRulesRelease(
    {
      releaseId: '20261219-pob-advisor-test',
      ruleSeq: 999999,
      gameVersion: '3.30.0',
      minAppVersion: '2.0.0',
      notes: 'test pobAdvisorPatches',
      code: hotCode,
      catalogPatches: {
        cn: createEmptyServerCatalogPatch(),
        international: createEmptyServerCatalogPatch()
      }
    },
    privateKey
  )

  const manager = new AnalysisRulesManager({
    userDataDir,
    appVersion: '2.5.0',
    baseUrl,
    publicKeyPem: publicKey,
    fetchImpl: createReleaseFetch(baseUrl, release),
    builtinMeta: { engineApiVersion: 1, releaseId: 'builtin', ruleSeq: 1, gameVersion: '3.30.0' }
  })
  manager.init()

  const fakeRuntime = {
    syncedRulePatchFingerprint: '',
    calls: [],
    async call(method, params) {
      this.calls.push({ method, params })
      return { ok: true, fingerprint: params.fingerprint }
    },
    dispose() {}
  }

  const service = new PobAdvisorService({
    pobExport: null,
    pobLauncher: null,
    tradeClient: null,
    priceCheckService: null,
    auth: null,
    userData: userDataDir,
    runtime: fakeRuntime,
    analysisRules: manager
  })

  try {
    // Initially builtin empty
    assert.equal(pobLocalizer.skill('Cloud Bolt'), 'Cloud Bolt')

    // Trigger cloud hot update -> PobAdvisorService auto-refreshes via 'updated' event
    const updateStatus = await manager.checkForUpdates({ manual: true })
    assert.equal(updateStatus.source, 'cloud')

    // JS localizer immediately reflects cloud localizationOverrides
    assert.equal(pobLocalizer.className('CloudAscend'), '云端新升华')
    assert.equal(pobLocalizer.skill('Cloud Bolt'), '云端新技能')
    assert.equal(pobLocalizer.passive('Cloud Forbidden Keystone'), '云端禁增基石')
    assert.equal(pobLocalizer.itemName('Cloud Unique Ring'), '云端传奇戒指')
    assert.equal(pobLocalizer.modLine('+25% to Cloud Power'), '+25% 云端威能')

    // JS constraintGuard immediately blocks cloud-added disruptive keystone
    const ksCheck = evaluateConstraints({
      before: { ...CAP_RES, allocatedKeystones: [] },
      after: { ...CAP_RES, allocatedKeystones: ['Cloud Forbidden Keystone'] },
      delta: { dpsPct: 10, ehpPct: 5 }
    })
    assert.equal(ksCheck.passed, false)
    assert.ok(ksCheck.violations.some(v => v.code === 'DISRUPTIVE_KEYSTONE_ADDED' && v.keystone === 'Cloud Forbidden Keystone'))

    // JS diagnostics immediately applies cloud threshold override (physMaxHitLow: 25000)
    const diagCloud = runDiagnostics({
      summary: { level: 95 },
      metrics: { ...CAP_RES, physMaxHit: 20000 },
      slots: [], flasks: [], skills: []
    })
    assert.ok(diagCloud.findings.some(f => f.title.includes('物理单次最大承伤偏低')), '热更物理一击线阈值 25000 应对 20000 触发警告')

    // Lua patch sync fires only ONCE per unique fingerprint (zero loop calls)
    assert.equal(await service.syncLuaRulePatchesIfNeeded(), true)
    assert.equal(await service.syncLuaRulePatchesIfNeeded(), false)
    assert.equal(fakeRuntime.calls.length, 1)
    assert.equal(fakeRuntime.calls[0].method, 'applyRulePatches')

    // Reset back to builtin -> JS overrides cleanly restored
    manager.resetToBuiltin()
    assert.equal(pobLocalizer.skill('Cloud Bolt'), 'Cloud Bolt')
    const diagBuiltin = runDiagnostics({
      summary: { level: 95 },
      metrics: { ...CAP_RES, physMaxHit: 20000 },
      slots: [], flasks: [], skills: []
    })
    assert.equal(diagBuiltin.findings.some(f => f.title.includes('物理单次最大承伤偏低')), false)
    assert.equal(DEFAULT_DIAGNOSTIC_THRESHOLDS.physMaxHitLow, 10000)
  } finally {
    service.dispose()
    pobLocalizer.applyPatchOverrides(null, 'builtin:empty')
    resetAdvisorConstraintPatches()
    resetAdvisorDiagnosticPatches()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 2. DoT Cap + Trigger Breakpoints + FullDPS Summary (Unit)
// ===========================================================================
test('Phase1-2: diagnostics DoT cap stop-loss, trigger overspeed/near-breakpoint, zero false positives, and FullDPS summary pill', () => {
  // 2a. DoT capped >= 98% on DoT-primary build
  const dotCapped = runDiagnostics({
    summary: { level: 98 },
    metrics: {
      ...CAP_RES,
      primaryDps: 36500000,
      totalDotDps: 35791394.1,
      effectiveDotDps: 35791394.1,
      uncappedDotDps: 48200000,
      dotDpsCap: 35791394.1,
      dotCapRatio: 1.0,
      isDotCapped: true
    },
    slots: [], flasks: [], skills: []
  })
  const dotCapFinding = dotCapped.findings.find(f => f.title.includes('3,579 万/秒'))
  assert.ok(dotCapFinding, '触及 DoT 上限时必须产出清晰止损提示')
  assert.equal(dotCapFinding.severity, 'info')
  assert.match(dotCapFinding.detail, /游戏引擎上限/)
  assert.match(dotCapFinding.suggestion, /生存一击线|移速|清图范围/)

  // 2b. DoT approaching cap (85% ~ 97%)
  const dotNear = runDiagnostics({
    summary: { level: 96 },
    metrics: {
      ...CAP_RES,
      primaryDps: 32500000,
      totalDotDps: 32000000,
      effectiveDotDps: 32000000,
      dotDpsCap: 35791394.1,
      dotCapRatio: 32000000 / 35791394.1,
      isDotCapped: false
    },
    slots: [], flasks: [], skills: []
  })
  assert.ok(dotNear.findings.some(f => f.severity === 'info' && f.title.includes('逼近引擎上限')))

  // 2c. Trigger build: overspeed warning vs near-breakpoint info vs non-applicable zero false positive
  const cocOverspeed = runDiagnostics({
    summary: { level: 96 },
    metrics: {
      ...CAP_RES,
      triggerProfile: {
        isApplicable: true,
        skillName: 'Ice Nova',
        skillNameZh: '冰霜新星',
        triggerRateCap: 6.06,
        skillTriggerRate: 3.45,
        effectiveSourceRate: 6.80,
        cdrPct: 0,
        actionCooldownTickRounded: 0.165,
        extraCdrNeeded: 14,
        nextTriggerRateCap: 7.58,
        isOverspeed: true,
        targetMaxSourceRate: 6.05,
        overspeedExtraCdrNeeded: 14
      }
    },
    slots: [], flasks: [], skills: []
  })
  const overspeedWarn = cocOverspeed.findings.find(f => f.severity === 'warning' && f.title.includes('超档错帧'))
  assert.ok(overspeedWarn, 'CoC 攻速超档错帧必须产出 warning')
  assert.match(overspeedWarn.detail, /触发源攻速已超出当前冷却档位上限/)
  assert.match(overspeedWarn.suggestion, /6\.05/)
  assert.match(overspeedWarn.suggestion, /\+14%/)

  const cocNear = runDiagnostics({
    summary: { level: 96 },
    metrics: {
      ...CAP_RES,
      triggerProfile: {
        isApplicable: true,
        skillName: 'Ice Nova',
        skillNameZh: '冰霜新星',
        triggerRateCap: 6.06,
        skillTriggerRate: 5.85,
        effectiveSourceRate: 5.90,
        cdrPct: 10,
        actionCooldownTickRounded: 0.165,
        extraCdrNeeded: 4,
        nextTriggerRateCap: 7.58,
        isOverspeed: false
      }
    },
    slots: [], flasks: [], skills: []
  })
  const nearInfo = cocNear.findings.find(f => f.severity === 'info' && f.title.includes('临近下一触发冷却档位'))
  assert.ok(nearInfo, '10% CDR 距 14% 档仅差 4% 应产出温和 info 提示')
  assert.match(nearInfo.title, /\+4%/)

  // Non-trigger / CWDT-only build -> 0 trigger findings
  const nonTrigger = runDiagnostics({
    summary: { level: 95 },
    metrics: { ...CAP_RES, triggerProfile: { isApplicable: false } },
    slots: [], flasks: [], skills: []
  })
  assert.equal(nonTrigger.findings.some(f => f.title.includes('触发')), false)

  // 2d. AuraCombatConfigPanel collapsed summary pill for FullDPS
  const singleSummary = buildAuraCombatSummary({
    snapshot: {
      metrics: { fullDpsGroupCount: 1 },
      skills: [{ index: 1, enabled: true, includeInFullDPS: true, displayNameZh: '正义之火' }]
    }
  })
  assert.equal(singleSummary.fullDpsBadgeText, '')

  const dualSummary = buildAuraCombatSummary({
    snapshot: {
      metrics: {
        fullDpsGroupCount: 2,
        fullDpsSkills: [
          { name: 'Fire Trap', nameZh: '火焰陷阱', dps: 5400000 },
          { name: 'Righteous Fire', nameZh: '正义之火', dps: 1820000 }
        ]
      },
      skills: [
        { index: 1, enabled: true, includeInFullDPS: true, displayNameZh: '正义之火' },
        { index: 2, enabled: true, includeInFullDPS: true, displayNameZh: '火焰陷阱' }
      ]
    }
  })
  assert.equal(dualSummary.fullDpsBadgeText, '联合输出 2 技能')
  assert.match(dualSummary.fullDpsBadgeTitle, /火焰陷阱.*正义之火/)
})

// ===========================================================================
// 3. Live Headless PoB 3.30 End-to-End Integration Tests
// ===========================================================================
test('Phase1-3: Live Headless PoB 3.30 integration - Cloud Rule Patch, Dual-Skill FullDPS (RF + Fire Trap), DoT Cap Stop-Loss, and CoC Breakpoints vs CWDT Zero-False-Positive', { timeout: 240_000 }, async t => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB 阶段一集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    // -----------------------------------------------------------------------
    // A. Live Lua Rule Patch Injection (Core Unique & Protected Support)
    // -----------------------------------------------------------------------
    const patchBuildXml = buildTestXml({
      className: 'Witch',
      ascendClassName: 'Elementalist',
      classId: 3,
      ascendClassId: 2,
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nTabula Rasa\nSimple Robe\nSockets: W-W-W-W-W-W\nImplicits: 0\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Body Armour" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Added Cold Damage" skillId="SupportAddedColdDamage"/>',
        '</Skill>'
      ].join('\n')
    })

    // Baseline: Tabula Rasa is NOT in CORE_MECHANIC_UNIQUES
    await runtime.call('applyRulePatches', { fingerprint: 'builtin:empty', patch: createEmptyPobAdvisorPatchSnapshot(), force: true })
    await runtime.call('loadBuildXml', { xml: patchBuildXml, mainSocketGroup: 1 })
    const weightsBefore = await runtime.call('computeSlotStatWeights', { objective: 'dps' })
    const bodyBefore = (weightsBefore.slots || []).find(s => s.slotName === 'Body Armour')
    assert.equal(bodyBefore?.hasUniqueMechanic, false, '基线白袍默认不应被标为核心机制暗金')

    // Apply cloud patch marking Tabula Rasa as core mechanic unique & protecting Added Cold Damage
    const patchRes = await runtime.call('applyRulePatches', {
      fingerprint: 'hot:tabula-and-cold:v1',
      patch: {
        coreMechanicUniques: { add: { 'tabula rasa': '云端热更测试：白袍六白连锁定' }, remove: [] },
        protectedUtilitySupports: { add: ['added cold damage'], remove: [] }
      }
    })
    assert.equal(patchRes.ok, true)
    assert.equal(patchRes.skipped, false)

    const weightsAfter = await runtime.call('computeSlotStatWeights', { objective: 'dps' })
    const bodyAfter = (weightsAfter.slots || []).find(s => s.slotName === 'Body Armour')
    assert.equal(bodyAfter?.hasUniqueMechanic, true, '热更追加核心暗金后 Lua 侧应即时识别 hasUniqueMechanic=true')
    assert.match(bodyAfter?.uniqueMechanicReason || '', /云端热更测试：白袍六白连锁定/)

    const gemsAfterPatch = await runtime.call('optimizeGems', { groupIndex: 1, objective: 'dps' })
    assert.equal(
      (gemsAfterPatch.replacements || []).some(r => /added cold damage/i.test(r.fromGem || '')),
      false,
      '热更追加受保护辅助后 Lua 侧不应推荐替换 Added Cold Damage'
    )

    // Rollback to builtin:empty -> cleanly restored
    await runtime.call('applyRulePatches', { fingerprint: 'builtin:empty', patch: createEmptyPobAdvisorPatchSnapshot() })
    const weightsRollback = await runtime.call('computeSlotStatWeights', { objective: 'dps' })
    const bodyRollback = (weightsRollback.slots || []).find(s => s.slotName === 'Body Armour')
    assert.equal(bodyRollback?.hasUniqueMechanic, false, '回退 builtin:empty 后白袍不应残留热更状态')

    // -----------------------------------------------------------------------
    // B. Dual-Skill FullDPS (Chieftain Righteous Fire + Fire Trap, 3.30 style)
    // -----------------------------------------------------------------------
    const rfFireTrapXml = buildTestXml({
      className: 'Marauder',
      ascendClassName: 'Chieftain',
      classId: 1,
      ascendClassId: 3,
      level: 95,
      itemsXml: [
        '<Item id="1">\nRarity: RARE\nChieftain Sceptre\nOpal Sceptre\nImplicits: 1\n40% increased Elemental Damage\n+1 to Level of all Fire Skill Gems\n+35% to Fire Damage over Time Multiplier\n60% increased Fire Damage\n</Item>',
        '<Item id="2">\nRarity: RARE\nLife Armour\nGlorious Plate\nImplicits: 0\n+3500 to maximum Life\n120% increased Fire Damage\n+45% to Fire Resistance\n+45% to Cold Resistance\n+45% to Lightning Resistance\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/><Slot name="Body Armour" itemId="2"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Helmet">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Righteous Fire" skillId="RighteousFire"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Elemental Focus" skillId="SupportElementalFocus"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Burning Damage" skillId="SupportBurningDamage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Swift Affliction" skillId="SupportSwiftAffliction"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="19" quality="0" nameSpec="Fire Trap" skillId="FireTrap"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Burning Damage" skillId="SupportBurningDamage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Swift Affliction" skillId="SupportSwiftAffliction"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Trap and Mine Damage" skillId="SupportTrapAndMineDamage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Lifetap" skillId="SupportLifetap"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Gloves">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Purity of Fire" skillId="FireResistAura"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Determination" skillId="Determination"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Boots">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Flammability" skillId="Flammability"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Flame Dash" skillId="FlameDash"/>',
        '<Gem enabled="true" level="1" quality="0" nameSpec="Cast when Damage Taken" skillId="SupportCastOnDamageTaken"/>',
        '<Gem enabled="true" level="10" quality="0" nameSpec="Steelskin" skillId="Steelskin"/>',
        '</Skill>'
      ].join('\n'),
      configXml: '<Input name="enemyIsBoss" string="Pinnacle"/>'
    })

    const rfOnly = await runtime.call('loadBuildXml', { xml: rfFireTrapXml, mainSocketGroup: 1 })
    const ftOnly = await runtime.call('loadBuildXml', { xml: rfFireTrapXml, mainSocketGroup: 2 })
    assert.ok(rfOnly.metrics.primaryDps > 10000, `正火单技能 DPS 应 > 10000，实得 ${rfOnly.metrics.primaryDps}`)
    assert.ok(ftOnly.metrics.primaryDps > 10000, `火焰陷阱单技能 DPS 应 > 10000，实得 ${ftOnly.metrics.primaryDps}`)

    // Verify canIncludeInFullDPS classification
    const skMap = new Map(rfOnly.skills.map(g => [g.index, g]))
    assert.equal(skMap.get(1)?.canIncludeInFullDPS, true, '正义之火必须可计入 FullDPS')
    assert.equal(skMap.get(2)?.canIncludeInFullDPS, true, '火焰陷阱必须可计入 FullDPS')
    assert.equal(skMap.get(3)?.canIncludeInFullDPS, false, '纯光环组绝不可计入 FullDPS')
    assert.equal(skMap.get(4)?.canIncludeInFullDPS, false, '诅咒/位移/CWDT护卫组绝不可计入 FullDPS')

    // Enable FullDPS on groups [1, 2] while mainSocketGroup stays 1 (RF)
    const dualSnap = await runtime.call('loadBuildXml', {
      xml: rfFireTrapXml,
      mainSocketGroup: 1,
      fullDpsGroupIndices: [1, 2]
    })
    assert.equal(dualSnap.metrics.activeDpsField, 'FullDPS')
    assert.equal(dualSnap.metrics.isFullDpsMode, true)
    assert.equal(dualSnap.metrics.fullDpsGroupCount, 2)
    assert.equal(dualSnap.metrics.fullDpsSkills.length, 2, '应拆出正义之火与火焰陷阱 2 项联合输出明细')
    assert.ok(
      dualSnap.metrics.primaryDps > Math.max(rfOnly.metrics.primaryDps, ftOnly.metrics.primaryDps) * 1.05,
      `联合总 DPS (${dualSnap.metrics.primaryDps}) 应明显高于单技能最大值 (${Math.max(rfOnly.metrics.primaryDps, ftOnly.metrics.primaryDps)})`
    )
    const localizedDual = pobLocalizer.localizeSnapshot(dualSnap)
    assert.equal(localizedDual.metrics.activeDpsFieldZh, '联合总 DPS')

    // Optimize gems under FullDPS mode: Fire Trap (group 2, 19/0) upgrade must yield real positive FullDPS gain!
    const dualGems = await runtime.call('optimizeGems', { groupIndex: 1, objective: 'dps' })
    const ftUpgrade = (dualGems.upgrades || []).find(u => u.groupIndex === 2 && /fire trap/i.test(u.fromGem || ''))
    assert.ok(ftUpgrade, 'FullDPS 模式下，主技能为正火时也必须评估副主力火焰陷阱的宝石升级收益')
    assert.ok(ftUpgrade.delta.dpsPct > 0.5, `火焰陷阱 19/0 升级在联合输出下应产生正向总 DPS 提升，实得 ${ftUpgrade.delta.dpsPct}%`)

    // -----------------------------------------------------------------------
    // C. DoT Hard Cap (35,791,394.1 DPS) Detection & No Overflow Score Inflation
    // -----------------------------------------------------------------------
    const cappedDotXml = buildTestXml({
      className: 'Witch',
      ascendClassName: 'Elementalist',
      classId: 3,
      ascendClassId: 2,
      level: 98,
      itemsXml: [
        '<Item id="1">\nRarity: RARE\nDoT Cap Sceptre\nOpal Sceptre\nImplicits: 0\n+10000% to Fire Damage over Time Multiplier\n10000% increased Burning Damage\n10000% increased Fire Damage\n</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Weapon 1" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Fire Trap" skillId="FireTrap"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Burning Damage" skillId="SupportBurningDamage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Swift Affliction" skillId="SupportSwiftAffliction"/>',
        '</Skill>'
      ].join('\n'),
      configXml: '<Input name="enemyIsBoss" string="None"/>'
    })

    const cappedSnap = await runtime.call('loadBuildXml', { xml: cappedDotXml, mainSocketGroup: 1 })
    assert.equal(cappedSnap.metrics.isDotCapped, true, `超高持续伤构筑应检出 isDotCapped=true，实得 totalDotDps=${cappedSnap.metrics.totalDotDps}`)
    assert.ok(cappedSnap.metrics.dotCapRatio >= 0.99, `dotCapRatio 应 >= 0.99，实得 ${cappedSnap.metrics.dotCapRatio}`)
    assert.ok(cappedSnap.metrics.effectiveDotDps <= 35791395, '有效持续伤不得突破 35,791,394.1 引擎封顶')

    const cappedDiag = runDiagnostics(cappedSnap)
    assert.ok(
      cappedDiag.findings.some(f => f.title.includes('3,579 万/秒')),
      '满持续伤构筑体检必须提示持续伤害已触及 3,579 万/秒上限'
    )

    // Verify optimizer/patch evaluation does NOT inflate score for extra overflow DoT damage
    const overflowEv = await runtime.call('evaluatePatches', {
      xml: cappedDotXml,
      mainSocketGroup: 1,
      patches: [{
        type: 'equipItem',
        slotName: 'Ring 1',
        rawText: 'Rarity: RARE\nOverflow DoT Ring\nRuby Ring\nImplicits: 0\n+50% to Fire Damage over Time Multiplier\n80% increased Fire Damage\n'
      }]
    })
    assert.ok(
      Math.abs(overflowEv.delta.dpsPct) < 0.5,
      `已封顶纯 DoT 构筑继续堆纯持续伤增伤不应虚算增伤，实得 dpsPct=${overflowEv.delta.dpsPct}%`
    )

    // -----------------------------------------------------------------------
    // D. CoC Breakpoints (0% / 10% near-14% / 14% / Overspeed) + CWDT Zero False Positive
    // -----------------------------------------------------------------------
    const makeCocXml = ({ extraCdrPct = 0, attackSpeedInc = 0 } = {}) => {
      const beltMods = [
        '+100% to Critical Strike Chance',
        '1000% increased Critical Strike Chance',
        '+5000 to Accuracy Rating'
      ]
      if (extraCdrPct > 0) {
        beltMods.push(`${extraCdrPct}% increased Cooldown Recovery Rate`)
      }
      if (attackSpeedInc > 0) {
        beltMods.push(`${attackSpeedInc}% increased Attack Speed`)
      }
      return buildTestXml({
        className: 'Shadow',
        ascendClassName: 'Assassin',
        classId: 6,
        ascendClassId: 1,
        level: 95,
        itemsXml: [
          '<Item id="1">\nRarity: RARE\nCoC Foil\nJewelled Foil\nImplicits: 0\nHits can\'t be Evaded\n20% increased Critical Strike Chance\n</Item>',
          `<Item id="2">\nRarity: RARE\nCoC Belt\nStygian Vise\nImplicits: 0\n${beltMods.join('\n')}\n</Item>`
        ].join('\n'),
        slotsXml: '<Slot name="Weapon 1" itemId="1"/><Slot name="Belt" itemId="2"/>',
        skillsXml: [
          '<Skill enabled="true" slot="Body Armour">',
          '<Gem enabled="true" level="20" quality="20" nameSpec="Ice Nova" skillId="IceNova"/>',
          '<Gem enabled="true" level="20" quality="20" nameSpec="Cyclone" skillId="Cyclone"/>',
          '<Gem enabled="true" level="20" quality="20" nameSpec="Cast On Critical Strike" skillId="SupportCastOnCrit"/>',
          '</Skill>'
        ].join('\n')
      })
    }

    // D1: 0% CDR, safe attack speed (Cyclone base 1.6 * 3 = 4.8 aps < 6.06 cap)
    const coc0 = await runtime.call('loadBuildXml', { xml: makeCocXml({ extraCdrPct: 0, attackSpeedInc: 0 }), mainSocketGroup: 1 })
    assert.equal(coc0.metrics.triggerProfile?.isApplicable, true, 'CoC 冰霜新星必须激活 triggerProfile')
    assert.equal(coc0.metrics.triggerProfile.cdrPct, 0)
    assert.equal(coc0.metrics.triggerProfile.isOverspeed, false)
    assert.equal(coc0.metrics.triggerProfile.extraCdrNeeded, 14, '0% CDR CoC 距 14% 档位应正好差 14%')
    const diagCoc0 = runDiagnostics(coc0)
    assert.equal(diagCoc0.findings.some(f => f.title.includes('触发')), false, '0% CDR 且未超档、距下一档 14% (>6%) 时不应报提示')

    // D2: 10% CDR (4% away from 14% breakpoint <= 6%) -> gentle info advisory
    const coc10 = await runtime.call('loadBuildXml', { xml: makeCocXml({ extraCdrPct: 10, attackSpeedInc: 0 }), mainSocketGroup: 1 })
    assert.equal(coc10.metrics.triggerProfile?.isApplicable, true)
    assert.equal(coc10.metrics.triggerProfile.cdrPct, 10)
    assert.equal(coc10.metrics.triggerProfile.extraCdrNeeded, 4, '10% CDR 距 14% 档位应正好差 4%')
    assert.equal(coc10.metrics.triggerProfile.isOverspeed, false)
    const diagCoc10 = runDiagnostics(coc10)
    const nearBpFinding = diagCoc10.findings.find(f => f.severity === 'info' && f.title.includes('临近下一触发冷却档位'))
    assert.ok(nearBpFinding, '10% CDR 距 14% 档差 4% 必须产出临近下一冷却档位提示')
    assert.match(nearBpFinding.title, /\+4%/)

    // D3: 14% CDR (just crossed 14% breakpoint, cap ~7.58/s, 38% away from 52%) -> no warning/info
    const coc14 = await runtime.call('loadBuildXml', { xml: makeCocXml({ extraCdrPct: 14, attackSpeedInc: 40 }), mainSocketGroup: 1 })
    assert.equal(coc14.metrics.triggerProfile?.isApplicable, true)
    assert.equal(coc14.metrics.triggerProfile.cdrPct, 14)
    assert.ok(coc14.metrics.triggerProfile.triggerRateCap > 7.4 && coc14.metrics.triggerProfile.triggerRateCap < 7.7)
    assert.equal(coc14.metrics.triggerProfile.isOverspeed, false)
    const diagCoc14 = runDiagnostics(coc14)
    assert.equal(diagCoc14.findings.some(f => f.title.includes('触发')), false, '14% CDR 且攻速在 7.58 以内应无触发警告/提示')

    // D4: 0% CDR with overspeed Cyclone (~6.72/s > 6.06/s cap) -> overspeed frame-skip warning!
    const cocOver = await runtime.call('loadBuildXml', { xml: makeCocXml({ extraCdrPct: 0, attackSpeedInc: 40 }), mainSocketGroup: 1 })
    assert.equal(cocOver.metrics.triggerProfile?.isApplicable, true)
    assert.ok(cocOver.metrics.triggerProfile.effectiveSourceRate > 6.1, `超档测试攻速应 > 6.1，实得 ${cocOver.metrics.triggerProfile.effectiveSourceRate}`)
    assert.equal(cocOver.metrics.triggerProfile.isOverspeed, true, `0% CDR 下攻速 ${cocOver.metrics.triggerProfile.effectiveSourceRate} 超出 ${cocOver.metrics.triggerProfile.triggerRateCap} 必须检出 isOverspeed=true (skillTriggerRate=${cocOver.metrics.triggerProfile.skillTriggerRate})`)
    const diagCocOver = runDiagnostics(cocOver)
    assert.ok(
      diagCocOver.findings.some(f => f.severity === 'warning' && f.title.includes('超档错帧')),
      'CoC 攻速超档错帧必须产出 warning 警告'
    )

    // D5: Regular self-cast build with CWDT + Steelskin & Automation + Molten Shell -> ZERO trigger false positives!
    const regularCwdtXml = buildTestXml({
      className: 'Witch',
      ascendClassName: 'Elementalist',
      classId: 3,
      ascendClassId: 2,
      level: 95,
      itemsXml: '<Item id="1">\nRarity: RARE\nCDR Belt\nLeather Belt\nImplicits: 0\n10% increased Cooldown Recovery Rate\n</Item>',
      slotsXml: '<Slot name="Belt" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Spell Echo" skillId="SupportSpellEcho"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Helmet">',
        '<Gem enabled="true" level="1" quality="0" nameSpec="Cast when Damage Taken" skillId="SupportCastOnDamageTaken"/>',
        '<Gem enabled="true" level="10" quality="0" nameSpec="Steelskin" skillId="Steelskin"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Gloves">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Automation" skillId="SupportAutomation"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Molten Shell" skillId="MoltenShell"/>',
        '</Skill>'
      ].join('\n')
    })
    const regSnap = await runtime.call('loadBuildXml', { xml: regularCwdtXml, mainSocketGroup: 1 })
    assert.equal(regSnap.metrics.triggerProfile?.isApplicable, false, '常规法术带 CWDT+钢铁之肤 绝不可激活 triggerProfile')
    const regDiag = runDiagnostics(regSnap)
    assert.equal(
      regDiag.findings.some(f => f.title.includes('触发') || f.title.includes('冷却档位')),
      false,
      '常规法术带 CWDT + 钢铁之肤 必须 0 条触发档位误报'
    )
  } finally {
    runtime.dispose()
  }
})
