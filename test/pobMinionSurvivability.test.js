import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  computeEffectiveMinionSurvPct,
  resolveCardRoiDisplay,
  resolveMinionScoreWeights
} from '../shared/pobAdvisor.js'
import { evaluateConstraints, scoreDelta } from '../electron/modules/pobAdvisor/constraintGuard.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { evaluateBuildHealthV2, evaluateSwapHealthImpact } from '../electron/modules/pobAdvisor/healthModel.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { buildSelfCraftCandidates } from '../electron/modules/pobAdvisor/selfCraftAdvisor.js'
import { buildRelaxedFallbackQuery, buildWeightedTradeQuery } from '../electron/modules/pobAdvisor/tradeAdvisor.js'
import { HeadlessPobRuntime } from '../electron/modules/pobAdvisor/runtime.js'
import {
  formatMinionDeltaBadge,
  formatMinionSurvivalBadges
} from '../src/domains/pobAdvisor/swapHealthDisplay.js'

const LOCAL_POB_DIR = 'G:\\流放之路相关\\PoeCharm-main\\PathOfBuildingCommunity-Portable'
const LOCAL_POB_PARENT = 'G:\\流放之路相关\\PoeCharm-main'
const LOCAL_PYTHON_CANDIDATES = [
  process.env.POE_TEST_PYTHON,
  'G:\\gitub\\code.git\\流放助手\\.runtime\\python-runtime\\python.exe'
].filter(Boolean)

function resolveTestPython() {
  for (const p of LOCAL_PYTHON_CANDIDATES) {
    if (p && fs.existsSync(p)) return p
  }
  return ''
}

function makeBasePlayerMetrics(overrides = {}) {
  return {
    primaryDps: 2_800_000,
    totalDps: 2_800_000,
    minionDps: 700_000,
    minionTotalDps: 2_800_000,
    activeDpsField: 'MinionDPS',
    isMinionSkill: true,
    isAttackSkill: false,
    isSpellSkill: true,
    life: 4800,
    lifeUnreserved: 4800,
    energyShield: 1200,
    ehp: 58000,
    physMaxHit: 18000,
    fireMaxHit: 42000,
    coldMaxHit: 42000,
    lightningMaxHit: 42000,
    chaosMaxHit: 14000,
    fireRes: 75,
    fireResMax: 75,
    fireResOverCap: 28,
    coldRes: 75,
    coldResMax: 75,
    coldResOverCap: 25,
    lightningRes: 75,
    lightningResMax: 75,
    lightningResOverCap: 24,
    chaosRes: 35,
    chaosResMax: 75,
    armour: 24000,
    evasion: 1200,
    spellSuppressionChance: 0,
    attackBlockChance: 65,
    spellBlockChance: 65,
    mana: 1000,
    manaUnreserved: 180,
    manaUnreservedKnown: true,
    manaCost: 22,
    effectiveCastPool: 180,
    speed: 2.0,
    str: 160,
    reqStr: 155,
    dex: 115,
    reqDex: 111,
    int: 260,
    reqInt: 155,
    netLifeRegen: 450,
    netLifeRegenKnown: true,
    lifeRegen: 450,
    netEsRegen: 120,
    netEsRegenKnown: true,
    netManaRegen: 48,
    allocatedKeystones: [],
    ...overrides
  }
}

function makeHealthyMainMinionMetrics(overrides = {}) {
  return {
    minionSurvivalKnown: true,
    minionSurvivalTier: 'critical',
    minionSurvivalProtected: true,
    hasMinionInstability: false,
    minionLife: 32000,
    minionEnergyShield: 2500,
    minionEhp: 95000,
    minionPhysMaxHit: 26000,
    minionEleMaxHit: 68000,
    minionFireRes: 75,
    minionFireResMax: 75,
    minionFireResOverCap: 15,
    minionColdRes: 75,
    minionColdResMax: 75,
    minionColdResOverCap: 15,
    minionLightningRes: 75,
    minionLightningResMax: 75,
    minionLightningResOverCap: 15,
    minionChaosRes: 30,
    minionChaosResMax: 75,
    minionLifeRegen: 900,
    minionEsRegen: 80,
    minionLifeLeechRate: 0,
    minionArmour: 4200,
    minionBlockChance: 35,
    minionSpellBlockChance: 25,
    ...overrides
  }
}

test('1. Adaptive ternary scoring matches Lua contract and shifts weight when minion is fragile', () => {
  // Non-minion / legacy delta strictly preserves 60/40, 90/10, 25/75
  const legacyDelta = { dpsPct: 10, ehpPct: 5 }
  assert.equal(scoreDelta(legacyDelta, 'balanced'), 8.0)
  assert.equal(scoreDelta(legacyDelta, 'dps'), 9.5)
  assert.equal(scoreDelta(legacyDelta, 'ehp'), 6.25)

  // Healthy protected minion: balanced = 0.54 / 0.32 / 0.14
  const healthyWeights = resolveMinionScoreWeights('balanced', false)
  assert.deepEqual(healthyWeights, { dpsWeight: 0.54, ehpWeight: 0.32, minionWeight: 0.14 })
  const healthyDelta = {
    dpsPct: 10,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: false,
    minionLifePct: 10,
    minionEhpPct: 10,
    minionEffectiveSurvPct: 10
  }
  assert.equal(scoreDelta(healthyDelta, 'balanced'), 6.8)

  // Fragile protected minion: balanced = 0.45 / 0.25 / 0.30
  // Compare pure tiny DPS upgrade (+4% DPS, 0% minion surv) vs minion survival upgrade (+1% DPS, +18% minion surv)
  const fragileSmallDps = {
    dpsPct: 4,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: true,
    minionLifePct: 0,
    minionEhpPct: 0,
    minionEffectiveSurvPct: 0
  }
  const fragileSurvUpgrade = {
    dpsPct: 1,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionFragile: true,
    minionLifePct: 18,
    minionEhpPct: 20,
    minionPhysMaxHitPct: 15
  }
  const effSurv = computeEffectiveMinionSurvPct(fragileSurvUpgrade)
  assert.ok(effSurv > 15, `expected effective minion surv > 15, got ${effSurv}`)
  assert.ok(
    scoreDelta(fragileSurvUpgrade, 'balanced') > scoreDelta(fragileSmallDps, 'balanced'),
    'when minion is fragile, minion survival gear/passive should outscore tiny pure DPS upgrade'
  )

  // ROI tooltip surfaces minion survival when active
  const roi = resolveCardRoiDisplay({
    score: 5.85,
    priceText: '1 D',
    delta: fragileSurvUpgrade
  }, { objective: 'balanced' })
  assert.ok(roi && roi.tooltip.includes('召唤生存'), `ROI tooltip should mention minion survival: ${roi?.tooltip}`)
})

test('2. Constraint guard intercepts main minion res uncap, chaos drop, life cliff, sustain drop and allows fragile ehp survival swap', () => {
  const before = makeBasePlayerMetrics(makeHealthyMainMinionMetrics())

  // 2a. Elemental res uncap
  const afterUncap = { ...before, minionFireRes: 62 }
  const resUncapCheck = evaluateConstraints({
    before,
    after: afterUncap,
    delta: { dpsPct: 8, ehpPct: 1, minionSurvivalActive: true, minionLifePct: 0, minionEhpPct: -20 }
  })
  assert.equal(resUncapCheck.passed, false)
  assert.ok(resUncapCheck.violations.some(v => v.code === 'MINION_RES_UNCAP'))

  // 2b. Critical minion chaos res dropping negative
  const afterNegChaos = { ...before, minionChaosRes: -10 }
  const chaosCheck = evaluateConstraints({
    before,
    after: afterNegChaos,
    delta: { dpsPct: 6, ehpPct: 0, minionSurvivalActive: true }
  })
  assert.equal(chaosCheck.passed, false)
  assert.ok(chaosCheck.violations.some(v => v.code === 'MINION_CHAOS_RES_DROP'))

  // 2c. Critical minion life drop >= 12%
  const afterLifeCliff = { ...before, minionLife: 26000, minionEhp: 76000 }
  const lifeCheck = evaluateConstraints({
    before,
    after: afterLifeCliff,
    delta: { dpsPct: 10, ehpPct: 2, minionSurvivalActive: true, minionLifePct: -18.8, minionEhpPct: -20 }
  })
  assert.equal(lifeCheck.passed, false)
  assert.ok(lifeCheck.violations.some(v => v.code === 'MINION_SURVIVAL_REGRESSION'))

  // 2d. Minion regen cliff
  const afterRegenDrop = { ...before, minionLifeRegen: 200 }
  const sustainCheck = evaluateConstraints({
    before,
    after: afterRegenDrop,
    delta: { dpsPct: 4, ehpPct: 0, minionSurvivalActive: true }
  })
  assert.equal(sustainCheck.passed, false)
  assert.ok(sustainCheck.violations.some(v => v.code === 'MINION_SUSTAIN_DROP'))

  // 2e. In ehp objective with fragile minion, strong minion survival gear passes even when player EHP is flat (0%)
  const fragileBefore = makeBasePlayerMetrics(makeHealthyMainMinionMetrics({ minionFireRes: 58, minionLife: 10500 }))
  const fragileAfter = { ...fragileBefore, minionFireRes: 75, minionLife: 13500, minionEhp: 58000 }
  const ehpUpgradeCheck = evaluateConstraints({
    before: fragileBefore,
    after: fragileAfter,
    delta: {
      dpsPct: 0.5,
      ehpPct: 0,
      minionSurvivalActive: true,
      minionFragile: true,
      minionLifePct: 28.6,
      minionEhpPct: 35,
      minionPhysMaxHitPct: 25,
      minionEffectiveSurvPct: 28
    },
    isTradeUpgrade: true,
    preferences: { objective: 'ehp' }
  })
  assert.equal(ehpUpgradeCheck.passed, true, `expected minion defensive upgrade to pass ehp mode, violations=${JSON.stringify(ehpUpgradeCheck.violations)}`)
})

test('3. Auxiliary minion Top-K guard intercepts AG/Spectre resistance & survival regression', () => {
  const before = makeBasePlayerMetrics({
    activeDpsField: 'MinionDPS',
    minionSurvivalKnown: true,
    minionSurvivalTier: 'temporary',
    minionSurvivalProtected: false,
    auxMinionSurvival: [
      {
        key: '3:animate guardian',
        skillName: 'Animate Guardian',
        tier: 'critical',
        protected: true,
        known: true,
        life: 52000,
        ehp: 160000,
        physMaxHit: 42000,
        fireRes: 75,
        fireResMax: 75,
        coldRes: 75,
        coldResMax: 75,
        lightningRes: 75,
        lightningResMax: 75,
        chaosRes: 20,
        chaosResMax: 75
      }
    ]
  })
  const afterAgUncap = {
    ...before,
    auxMinionSurvival: [
      {
        ...before.auxMinionSurvival[0],
        fireRes: 55,
        chaosRes: -5,
        life: 39000,
        ehp: 95000,
        physMaxHit: 31000
      }
    ]
  }
  const check = evaluateConstraints({
    before,
    after: afterAgUncap,
    delta: { dpsPct: 9, ehpPct: 1, minionSurvivalActive: false }
  })
  assert.equal(check.passed, false)
  const codes = new Set(check.violations.map(v => v.code))
  assert.ok(codes.has('AUX_MINION_RES_UNCAP'))
  assert.ok(codes.has('AUX_MINION_CHAOS_RES_DROP'))
  assert.ok(codes.has('AUX_MINION_SURVIVAL_REGRESSION'))
})

test('4. Temporary, undamagable, Minion Instability, and legacy online responses are cleanly exempted without false positives', () => {
  // 4a. Minion Instability build: dropping minion res/life must NOT trigger minion survival violations or diagnostics
  const miMetrics = makeBasePlayerMetrics({
    minionSurvivalKnown: true,
    minionSurvivalTier: 'exempt',
    minionSurvivalProtected: false,
    hasMinionInstability: true,
    minionLife: 8000,
    minionFireRes: 20,
    minionColdRes: 20,
    minionLightningRes: 20,
    minionChaosRes: -40
  })
  const miSnap = {
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Summon Raging Spirit' },
    metrics: miMetrics,
    minionSurvivalList: [
      {
        key: '1:summon raging spirit',
        skillName: 'Summon Raging Spirit',
        isMain: true,
        tier: 'exempt',
        protected: false,
        known: true,
        hasMinionInstability: true,
        life: 8000,
        fireRes: 20,
        fireResMax: 75,
        coldRes: 20,
        coldResMax: 75,
        lightningRes: 20,
        lightningResMax: 75,
        chaosRes: -40
      }
    ],
    slots: [],
    flasks: [],
    skills: []
  }
  const miDiag = runDiagnostics(miSnap)
  assert.equal(miDiag.findings.some(f => f.title.includes('召唤物')), false, 'MI build must not get minion survivability warnings')
  assert.equal(miDiag.healthModel.subItemStatuses.minionSurvival, undefined, 'MI build must not include minionSurvival health sub-item')
  assert.deepEqual(formatMinionSurvivalBadges(miSnap), [])

  const miCheck = evaluateConstraints({
    before: miMetrics,
    after: { ...miMetrics, minionFireRes: 0, minionLife: 4000 },
    delta: { dpsPct: 5, ehpPct: 0, minionSurvivalActive: false }
  })
  assert.equal(miCheck.passed, true)

  // 4b. Legacy online PoB response (NO minionSurvivalKnown / minionSurvivalList / auxMinionSurvival)
  const legacyMetrics = makeBasePlayerMetrics()
  const legacySnap = {
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Raise Spectre' },
    metrics: legacyMetrics,
    slots: [],
    flasks: [],
    skills: []
  }
  const legacyDiag = runDiagnostics(legacySnap)
  assert.equal(legacyDiag.findings.some(f => f.title.includes('召唤物')), false)
  assert.equal(legacyDiag.healthModel.subItemStatuses.minionSurvival, undefined)
  assert.deepEqual(formatMinionSurvivalBadges(legacySnap), [])
  const legacyCheck = evaluateConstraints({
    before: legacyMetrics,
    after: { ...legacyMetrics, primaryDps: 3_100_000 },
    delta: { dpsPct: 10.7, ehpPct: 0 }
  })
  assert.equal(legacyCheck.passed, true)
  assert.equal(legacyCheck.score, Number((10.7 * 0.6).toFixed(2)))
})

test('5. Diagnostics, HealthModel v2.4, SelfCraft, TradeAdvisor, and UI formatters reflect protected minions & Elementalist auto_resummon', () => {
  const fragileSnap = pobLocalizer.localizeSnapshot({
    summary: { level: 92, className: 'Witch', ascendClassName: 'Necromancer', mainSkillName: 'Raise Spectre' },
    metrics: makeBasePlayerMetrics(makeHealthyMainMinionMetrics({
      minionLife: 9500,
      minionPhysMaxHit: 11000,
      minionFireRes: 58,
      minionChaosRes: -15,
      minionLifeRegen: 40
    })),
    minionSurvivalList: [
      {
        key: '1:raise spectre',
        skillName: 'Raise Spectre',
        minionName: 'Forged Frostbearer',
        isMain: true,
        tier: 'critical',
        protected: true,
        known: true,
        life: 9500,
        energyShield: 0,
        ehp: 24000,
        physMaxHit: 11000,
        eleMaxHit: 18000,
        fireRes: 58,
        fireResMax: 75,
        coldRes: 75,
        coldResMax: 75,
        lightningRes: 75,
        lightningResMax: 75,
        chaosRes: -15,
        chaosResMax: 75,
        lifeRegen: 40,
        esRegen: 0,
        lifeLeechRate: 0
      },
      {
        key: '4:summon chaos golem',
        skillName: 'Summon Chaos Golem',
        isMain: false,
        tier: 'auto_resummon',
        protected: false,
        known: true,
        life: 16000,
        energyShield: 0,
        ehp: 45000,
        physMaxHit: 19000,
        fireRes: 50,
        fireResMax: 75,
        coldRes: 50,
        coldResMax: 75,
        lightningRes: 50,
        lightningResMax: 75,
        chaosRes: 20,
        chaosResMax: 75,
        lifeRegen: 300
      }
    ],
    slots: [
      {
        slotName: 'Ring 1',
        equipped: true,
        isUnique: false,
        rarity: 'RARE',
        corrupted: false,
        name: 'Bone Ring',
        baseName: 'Bone Ring',
        raw: 'Rarity: RARE\nDoom Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+70 to maximum Life\n+35% to Fire Resistance\n'
      }
    ],
    flasks: [],
    skills: []
  })

  // Diagnostics flags critical ele uncap, negative chaos res, fragile life, weak sustain, AND info-only for auto_resummon golem
  const diag = runDiagnostics(fragileSnap)
  assert.ok(diag.findings.some(f => f.severity === 'critical' && f.title.includes('元素抗性未达上限')))
  assert.ok(diag.findings.some(f => f.severity === 'critical' && f.title.includes('混沌抗性为负')))
  assert.ok(diag.findings.some(f => f.severity === 'warning' && f.title.includes('血量或物理一击线偏低')))
  assert.ok(diag.findings.some(f => f.severity === 'warning' && f.title.includes('缺少持续回复')))
  assert.ok(diag.findings.some(f => f.severity === 'info' && f.title.includes('自动重召豁免')))

  // HealthModel v2.4 adds minionSurvival sub-item & blocker; fixing minion res/life strictly improves healthScore
  const healthFragile = evaluateBuildHealthV2(fragileSnap)
  assert.equal(healthFragile.subItemStatuses.minionSurvival, 'applicable')
  assert.ok(healthFragile.blockers.some(b => b.code === 'MINION_ELE_RES_UNCAP'))

  const fixedMetrics = makeBasePlayerMetrics(makeHealthyMainMinionMetrics())
  const swapImpact = evaluateSwapHealthImpact(fragileSnap, fragileSnap.metrics, fixedMetrics, {
    dpsPct: 0,
    ehpPct: 0,
    minionSurvivalActive: true,
    minionLifePct: 236,
    minionEhpPct: 295
  })
  assert.equal(swapImpact.comparable, true)
  assert.ok(swapImpact.healthDelta > 5, `fixing uncapped fragile minion should noticeably raise healthScore, got ${swapImpact.healthDelta}`)

  // SelfCraft proposes minion elemental res bench craft on open-suffix Ring 1
  const selfCraftCands = buildSelfCraftCandidates({ snapshot: fragileSnap, slotWeights: [], objective: 'balanced' })
  assert.ok(
    selfCraftCands.some(c => c.slotName === 'Ring 1' && c.variantId === 'bench:minion_res_jewellery'),
    'SelfCraft should propose minion all-ele res bench craft when minion has ele res gap and open suffix'
  )

  // TradeAdvisor adds explicit.stat_1423639565 weight when slotGap.minionEleResGap >= 12 or fallback after MINION_RES_UNCAP
  const weightedQuery = buildWeightedTradeQuery({
    slotWeightEntry: {
      slotName: 'Ring 1',
      itemType: 'Ring',
      slotGap: { minionEleResGap: 20 },
      statWeights: [{ id: 'explicit.stat_1589917703', weight: 0.4 }]
    }
  })
  const weightFilters = weightedQuery.query.stats.find(g => g.type === 'weight')?.filters || []
  assert.ok(weightFilters.some(f => f.id === 'explicit.stat_1423639565'))

  const fallbackQuery = buildRelaxedFallbackQuery({
    slotWeightEntry: {
      slotName: 'Ring 1',
      itemType: 'Ring',
      slotGap: { minionEleResGap: 0 },
      statWeights: [{ id: 'explicit.stat_1589917703', weight: 0.4 }]
    },
    violationCounts: { MINION_RES_UNCAP: 3 }
  })
  const fbWeightFilters = fallbackQuery.payload.query.stats.find(g => g.type === 'weight')?.filters || []
  assert.ok(fbWeightFilters.some(f => f.id === 'explicit.stat_1423639565'))

  // UI formatters produce concise badges & tooltips
  const badges = formatMinionSurvivalBadges(fragileSnap)
  assert.equal(badges.length, 2)
  assert.equal(badges[0].statusTone, 'danger')
  assert.equal(badges[1].statusTone, 'info')
  assert.ok(badges[0].tooltip.includes('防暴毙自动守护'))

  const deltaBadge = formatMinionDeltaBadge({
    delta: {
      minionSurvivalActive: true,
      minionEffectiveSurvPct: 16.4,
      minionLifePct: 14.2,
      minionEhpPct: 19.5,
      minionFireResDiff: 12
    }
  })
  assert.ok(deltaBadge)
  assert.equal(deltaBadge.tone, 'up')
  assert.ok(deltaBadge.text.includes('+16.4%'))
  assert.ok(deltaBadge.tooltip.includes('火 +12%'))
})

test('6. Live local PoB 2.69.0 end-to-end verification (Permanent Spectre + AG, Temporary SRS + AG, Minion Instability, performance guard)', async (t) => {
  const pythonExe = resolveTestPython()
  if (!fs.existsSync(LOCAL_POB_DIR) || !pythonExe) {
    t.skip('Local PoB 2.69.0 or Python runtime not present in this environment')
    return
  }

  const buildXml = ({ mainSkillId, mainSkillName, hasMI = false, extraAg = true, ringHasMinionRes = true }) => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" targetVersion="3_0" className="Witch" ascendClassName="Necromancer" mainSocketGroup="1" viewMode="CALCS"/>
  <Tree activeSpec="1">
    <Spec treeVersion="3_28" classId="3" ascendClassId="2" nodes="54447">
      <Sockets/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="${mainSkillName}" skillId="${mainSkillId}" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Elemental Army" skillId="SupportElementalArmy" level="20" quality="20" enabled="true" count="1"/>
      </Skill>
      ${extraAg ? `<Skill enabled="true" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Animate Guardian" skillId="AnimateArmour" level="20" quality="20" enabled="true" count="1"/>
        <Gem nameSpec="Minion Life" skillId="SupportMinionLife" level="20" quality="20" enabled="true" count="1"/>
      </Skill>` : ''}
    </SkillSet>
  </Skills>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">
Rarity: RARE
Guardian Loop
Bone Ring
Item Level: 84
Implicits: 1
Minions have +15% to all Elemental Resistances
+70 to maximum Life
${ringHasMinionRes ? 'Minions have +25% to all Elemental Resistances\nMinions have 20% increased maximum Life' : '+20 to Intelligence'}
${hasMI ? 'Minions explode when reduced to Low Life, dealing 33% of their Life as Fire Damage to surrounding Enemies' : ''}
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Ring 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding>`

  const rt = new HeadlessPobRuntime({
    getPobLauncherState: () => ({
      directory: LOCAL_POB_PARENT,
      pob: { installed: true, dir: LOCAL_POB_DIR }
    }),
    resolvePython: () => pythonExe
  })

  try {
    const pong = await rt.call('ping', {})
    assert.equal(pong.ok, true)
    assert.equal(pong.bridgeVersion, '1.1.0')

    const spectreCfg = { spectres: ['Metadata/Monsters/ParasiticSquid/ParasiticSquidAbyssSpectre'] }

    // Case A: Permanent Raise Spectre + Animate Guardian aux
    const tLoad0 = Date.now()
    const snapA = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'RaiseSpectre', mainSkillName: 'Raise Spectre', hasMI: false, extraAg: true }),
      minionConfig: spectreCfg
    })
    const loadMs = Date.now() - tLoad0
    assert.equal(snapA.metrics.minionSurvivalKnown, true)
    assert.equal(snapA.metrics.minionSurvivalTier, 'critical')
    assert.equal(snapA.metrics.minionSurvivalProtected, true)
    assert.ok(snapA.metrics.minionLife > 5000, `expected spectre life > 5000, got ${snapA.metrics.minionLife}`)
    assert.ok(Array.isArray(snapA.minionSurvivalList) && snapA.minionSurvivalList.length >= 2, 'should detect both main Spectre and aux AG')
    assert.ok(snapA.minionSurvivalList.some(m => !m.isMain && /Animate Guardian/i.test(m.skillName)), 'should include aux Animate Guardian')

    // Candidate item that strips minion res/life for +minion damage should trigger MINION_RES_UNCAP and AUX audit
    const badRingRaw = 'Rarity: RARE\nGlass Cannon Ring\nTwo-Stone Ring\nItem Level: 84\nImplicits: 0\n+60 to maximum Life\nMinions deal 30% increased Damage\n'
    const goodRingRaw = 'Rarity: RARE\nFortress Loop\nBone Ring\nItem Level: 84\nImplicits: 1\nMinions have +15% to all Elemental Resistances\n+75 to maximum Life\nMinions have +25% to all Elemental Resistances\nMinions have 30% increased maximum Life\nMinions have +25% to Chaos Resistance\n'
    const tEval0 = Date.now()
    const evalRes = await rt.call('evaluateCandidateItems', {
      useCurrentBuild: true,
      slotName: 'Ring 1',
      objective: 'balanced',
      candidates: [
        { id: 'bad', rawText: badRingRaw },
        { id: 'good', rawText: goodRingRaw }
      ]
    })
    const evalMs = Date.now() - tEval0
    assert.ok(evalMs < 1500, `evaluateCandidateItems with aux Top-K audit should stay fast, took ${evalMs}ms`)
    const badOut = evalRes.results.find(r => r.id === 'bad')
    const goodOut = evalRes.results.find(r => r.id === 'good')
    assert.ok(badOut?.ok && goodOut?.ok)
    assert.ok(Array.isArray(badOut.after.auxMinionSurvival) && badOut.after.auxMinionSurvival.length >= 1, 'bad candidate should include aux minion audit')
    const badCheck = evaluateConstraints({ before: badOut.before, after: badOut.after, delta: badOut.delta })
    assert.equal(badCheck.passed, false, 'stripping minion res/life ring must be blocked by constraintGuard')
    assert.ok(
      badCheck.violations.some(v => v.code === 'MINION_RES_UNCAP' || v.code === 'MINION_SURVIVAL_REGRESSION' || v.code === 'AUX_MINION_RES_UNCAP'),
      `expected minion violation, got ${JSON.stringify(badCheck.violations)}`
    )
    const goodCheck = evaluateConstraints({ before: goodOut.before, after: goodOut.after, delta: goodOut.delta })
    assert.equal(goodCheck.passed, true, `good minion defensive ring should pass, got ${JSON.stringify(goodCheck.violations)}`)
    assert.ok(goodOut.delta.minionLifePct > 0, 'good ring should boost minion life')

    // Case B: Temporary SRS main + Animate Guardian aux
    const snapB = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'SummonRagingSpirit', mainSkillName: 'Summon Raging Spirit', hasMI: false, extraAg: true })
    })
    assert.equal(snapB.metrics.minionSurvivalTier, 'temporary')
    assert.equal(snapB.metrics.minionSurvivalProtected, false)
    assert.ok(snapB.minionSurvivalList.some(m => !m.isMain && /Animate Guardian/i.test(m.skillName)), 'SRS build still monitors aux AG')

    // Case C: Minion Instability exempts main & aux
    const snapC = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'RaiseSpectre', mainSkillName: 'Raise Spectre', hasMI: true, extraAg: false }),
      minionConfig: spectreCfg
    })
    assert.equal(snapC.metrics.hasMinionInstability, true)
    assert.equal(snapC.metrics.minionSurvivalProtected, false)
    assert.equal(snapC.metrics.minionSurvivalTier, 'exempt')

    // Case D: Undamagable minion (Herald of Agony) is exempt
    const snapD = await rt.call('loadBuildXml', {
      xml: buildXml({ mainSkillId: 'HeraldOfAgony', mainSkillName: 'Herald of Agony', hasMI: false, extraAg: false })
    })
    assert.equal(snapD.metrics.minionSurvivalTier, 'exempt')
    assert.equal(snapD.metrics.minionSurvivalProtected, false)

    console.log(`[PoB 2.69.0 Live] loadMs=${loadMs}ms, eval2Cand+AuxAudit=${evalMs}ms, SpectreLife=${snapA.metrics.minionLife}, AuxCount=${snapA.minionSurvivalList.length - 1}`)
  } finally {
    rt.dispose()
  }
})
