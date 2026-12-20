import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  ADVISOR_ERROR_CODES,
  ADVISOR_SCENARIOS,
  compareCardsBySortMode,
  createDefaultAdvisorPreferences,
  createEmptyMercenaryConfig,
  extractEmbeddedMercenaryFromXml,
  filterAwakenedGemCards,
  filterPassiveCardsForLevel,
  getRemainingLevelUpPoints,
  normalizeBudget,
  normalizeObjective,
  normalizeScenario,
  normalizeSortMode,
  parseMercenaryPobXml,
  parseMercenaryWarrantText,
  parsePriceTextToDivine,
  resolveAnimateGuardianEffects,
  resolveAnimateGuardianRawItems,
  sanitizeMercenaryConfig,
  sanitizeRetainedModsBySlot,
  toLuaMercenaryConfig
} from '../../../shared/pobAdvisor.js'
import { getServer } from '../../../shared/serverMode.js'
import {
  computePobAdvisorPatchFingerprint,
  createEmptyPobAdvisorPatchSnapshot,
  sanitizePobAdvisorPatchSnapshot
} from '../../../shared/pobAdvisorPatchRules.js'
import { AiExplainerService } from './aiExplainer.js'
import { isBuildUrlInput, resolveBuildCodeOrLink } from './buildLinkImport.js'
import { applyAdvisorConstraintPatches, attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { applyAdvisorBaselinePricePatches, CostEstimator } from './costEstimator.js'
import { applyAdvisorDiagnosticPatches, runDiagnostics } from './diagnostics.js'
import { pobLocalizer } from './localizer.js'
import { runLocalOptimizers } from './optimizers.js'
import { runReferenceDiff } from './referenceDiff.js'
import { HeadlessPobRuntime, PobAdvisorError } from './runtime.js'
import { enrichSlotWeightsWithCurrentMods } from './slotMods.js'
import { inferSmartConfig } from './smartConfig.js'
import { TradeAdvisor } from './tradeAdvisor.js'
import {
  decodePobCode,
  encodePobCode,
  hasNonEmptyConfig,
  listLocalBuilds,
  mergeBuildWithSavedConfig,
  readLocalBuild
} from './xmlCodec.js'

export class PobAdvisorService extends EventEmitter {
  constructor({
    pobExport,
    pobLauncher,
    tradeClient,
    priceCheckService,
    craftingService = null,
    cnPriceDbProvider = null,
    poeNinjaPriceProvider = null,
    internationalDcRateService = null,
    stashValuationService = null,
    auth,
    userData,
    server = getServer(),
    runtime = null,
    linkFetchImpl = null,
    analysisRules = null
  }) {
    super()
    this.pobExport = pobExport
    this.pobLauncher = pobLauncher
    this.userData = userData
    this.server = server
    this.linkFetchImpl = linkFetchImpl
    this.analysisRules = analysisRules
    this.runtime = runtime || new HeadlessPobRuntime({
      getPobLauncherState: () => this.resolveLauncherState()
    })
    this.costEstimator = new CostEstimator({
      server,
      priceCheckService,
      craftingService,
      cnPriceDbProvider,
      poeNinjaPriceProvider,
      internationalDcRateService,
      stashValuationService,
      getLeague: () => this.session?.league || ''
    })
    this.tradeAdvisor = new TradeAdvisor({
      tradeClient,
      priceCheckService,
      auth,
      server,
      costEstimator: this.costEstimator
    })
    this.aiExplainer = new AiExplainerService({ userData })
    this.session = null
    this.characterProfiles = {}
    this.profilesLoaded = false
    this.tradeController = null
    this.analyzeController = null

    this.advisorPatchSnapshot = createEmptyPobAdvisorPatchSnapshot()
    this.advisorPatchFingerprint = 'builtin:empty'
    this._onAnalysisRulesUpdated = () => {
      this.refreshAdvisorPatchesFromRules()
    }
    this.refreshAdvisorPatchesFromRules()
    if (typeof this.analysisRules?.on === 'function') {
      this.analysisRules.on('updated', this._onAnalysisRulesUpdated)
    }
  }

  refreshAdvisorPatchesFromRules() {
    let rawPatch = null
    if (typeof this.analysisRules?.getPobAdvisorPatchSnapshot === 'function') {
      try {
        rawPatch = this.analysisRules.getPobAdvisorPatchSnapshot()
      } catch {
        rawPatch = null
      }
    }
    const sanitized = sanitizePobAdvisorPatchSnapshot(rawPatch)
    const nextFingerprint = computePobAdvisorPatchFingerprint(sanitized)
    if (nextFingerprint === this.advisorPatchFingerprint) {
      this.advisorPatchSnapshot = sanitized
      return false
    }
    this.advisorPatchSnapshot = sanitized
    this.advisorPatchFingerprint = nextFingerprint
    pobLocalizer.applyPatchOverrides(sanitized.localizationOverrides, nextFingerprint)
    applyAdvisorConstraintPatches(sanitized.disruptiveAddKeystones, nextFingerprint)
    applyAdvisorDiagnosticPatches(sanitized.diagnosticThresholds, nextFingerprint)
    applyAdvisorBaselinePricePatches(sanitized.baselinePrices, nextFingerprint)
    return true
  }

  async syncLuaRulePatchesIfNeeded({ signal } = {}) {
    this.refreshAdvisorPatchesFromRules()
    const targetFp = this.advisorPatchFingerprint || 'builtin:empty'
    const syncedFp = this.runtime?.syncedRulePatchFingerprint || ''
    if (syncedFp === targetFp) return false
    if (!syncedFp && targetFp === 'builtin:empty') {
      if (this.runtime) this.runtime.syncedRulePatchFingerprint = 'builtin:empty'
      return false
    }
    if (typeof this.runtime?.call !== 'function') return false
    await this.runtime.call('applyRulePatches', {
      fingerprint: targetFp,
      patch: this.advisorPatchSnapshot
    }, { signal })
    if (this.runtime) {
      this.runtime.syncedRulePatchFingerprint = targetFp
    }
    return true
  }

  sanitizeFullDpsGroupIndices(input) {
    if (!Array.isArray(input)) return null
    const seen = new Set()
    const out = []
    for (const raw of input) {
      const n = Math.floor(Number(raw))
      if (Number.isFinite(n) && n >= 1 && !seen.has(n)) {
        seen.add(n)
        out.push(n)
      }
    }
    out.sort((a, b) => a - b)
    return out
  }

  extractFullDpsSkillNames(indices, snapshot) {
    if (!Array.isArray(indices) || !Array.isArray(snapshot?.skills)) return null
    const idxSet = new Set(indices)
    const names = []
    for (const g of snapshot.skills) {
      if (idxSet.has(g.index)) {
        const name = String(g.displayName || g.activeSkillName || g.label || '').trim()
        if (name) names.push(name)
      }
    }
    return names
  }

  resolveFullDpsGroupIndicesByNames(savedNames, snapshot) {
    if (!Array.isArray(savedNames) || !Array.isArray(snapshot?.skills)) return null
    const targets = new Set(savedNames.map(n => String(n || '').trim().toLowerCase()).filter(Boolean))
    const matched = []
    for (const g of snapshot.skills) {
      if (!g.enabled) continue
      const candidates = [g.displayName, g.activeSkillName, g.label]
        .map(s => String(s || '').trim().toLowerCase())
        .filter(Boolean)
      if (candidates.some(c => targets.has(c))) {
        matched.push(g.index)
      }
    }
    return matched
  }

  emitProgress(payload) {
    this.emit('progress', { timestamp: Date.now(), ...payload })
  }

  async resolveLauncherState() {
    // Pure read-only: NEVER call pobLauncher.getState() here, as getState() toggles
    // busy=true/false and emits state-changed events that cause PobLauncherPanel to flicker.
    const snap = typeof this.pobLauncher?.snapshot === 'function'
      ? this.pobLauncher.snapshot()
      : (this.pobLauncher?.state || {})
    const state = { ...snap }
    if (!state.directory) {
      const configPath = this.pobLauncher?.configFile || (this.userData ? path.join(this.userData, 'pob-launcher.json') : '')
      if (configPath) {
        try {
          const cfg = JSON.parse(await fs.readFile(configPath, 'utf8'))
          if (typeof cfg?.directory === 'string' && cfg.directory.trim()) {
            state.directory = cfg.directory.trim()
          }
        } catch { /* config file not yet created */ }
      }
    }
    return { success: true, state }
  }

  sessionFilePath() {
    if (!this.userData) return ''
    const serverId = String(this.server?.id || 'cn').replace(/[^a-z0-9_-]/gi, '')
    return path.join(this.userData, `pob-advisor-session.${serverId}.json`)
  }

  buildSkillOverrideRules(skillOverrides = [], snapshot = null) {
    if (!Array.isArray(skillOverrides) || !skillOverrides.length) return []
    const gemLookup = new Map()
    for (const group of snapshot?.skills || []) {
      for (const gem of group.gems || []) {
        gemLookup.set(`${group.index}:${gem.gemIndex}`, {
          gemName: gem.name || '',
          slot: group.slot || ''
        })
      }
    }
    const rules = []
    for (const ov of skillOverrides) {
      if (ov?.auto) continue
      const meta = gemLookup.get(`${ov.groupIndex}:${ov.gemIndex}`)
      rules.push({
        groupIndex: ov.groupIndex,
        gemIndex: ov.gemIndex,
        gemName: ov.gemName || meta?.gemName || '',
        slot: ov.slot || meta?.slot || '',
        enabled: Boolean(ov.enabled),
        enableGlobal1: Boolean(ov.enableGlobal1),
        enableGlobal2: Boolean(ov.enableGlobal2)
      })
    }
    return rules
  }

  resolveSkillOverridesForSnapshot(rules = [], snapshot = null) {
    if (!Array.isArray(rules) || !rules.length || !Array.isArray(snapshot?.skills)) return []
    const allGems = []
    for (const group of snapshot.skills) {
      if (!group.enabled) continue
      for (const gem of group.gems || []) {
        if (gem.isSupport || !gem.name) continue
        allGems.push({
          groupIndex: group.index,
          gemIndex: gem.gemIndex,
          gemName: gem.name,
          slot: group.slot || ''
        })
      }
    }
    const used = new Set()
    const resolved = []
    for (const rule of rules) {
      let match = null
      const ruleName = String(rule.gemName || '').toLowerCase()
      const ruleSlot = String(rule.slot || '').toLowerCase()
      if (ruleName) {
        if (ruleSlot) {
          match = allGems.find(g =>
            !used.has(`${g.groupIndex}:${g.gemIndex}`) &&
            g.gemName.toLowerCase() === ruleName &&
            g.slot.toLowerCase() === ruleSlot
          )
        }
        if (!match) {
          match = allGems.find(g =>
            !used.has(`${g.groupIndex}:${g.gemIndex}`) &&
            g.gemName.toLowerCase() === ruleName
          )
        }
      } else if (rule.groupIndex && rule.gemIndex) {
        match = allGems.find(g =>
          !used.has(`${g.groupIndex}:${g.gemIndex}`) &&
          g.groupIndex === rule.groupIndex &&
          g.gemIndex === rule.gemIndex
        )
      }
      if (match) {
        used.add(`${match.groupIndex}:${match.gemIndex}`)
        resolved.push({
          groupIndex: match.groupIndex,
          gemIndex: match.gemIndex,
          gemName: match.gemName,
          slot: match.slot,
          enabled: Boolean(rule.enabled),
          enableGlobal1: Boolean(rule.enableGlobal1),
          enableGlobal2: Boolean(rule.enableGlobal2)
        })
      }
    }
    return resolved
  }

  resolveMainSkillSelectionByName(skillName, snapshot = null) {
    const target = String(skillName || '').trim().toLowerCase()
    if (!target || !Array.isArray(snapshot?.skills)) return null
    for (const g of snapshot.skills) {
      if (!g.enabled) continue
      const matchedSub = (g.activeSkills || []).find(sub =>
        String(sub?.name || '').trim().toLowerCase() === target
      )
      if (matchedSub) {
        return { mainSocketGroup: g.index, mainActiveSkill: matchedSub.index || 1 }
      }
    }
    const found = snapshot.skills.find(g =>
      g.enabled && (
        String(g.activeSkillName || '').trim().toLowerCase() === target ||
        String(g.label || '').trim().toLowerCase() === target ||
        (g.gems || []).some(gem => !gem.isSupport && gem.enabled && String(gem.name || '').trim().toLowerCase() === target)
      )
    )
    return found ? { mainSocketGroup: found.index, mainActiveSkill: found.mainActiveSkill || null } : null
  }

  resolveMainSocketGroupByName(skillName, snapshot = null) {
    const matched = this.resolveMainSkillSelectionByName(skillName, snapshot)
    return matched ? matched.mainSocketGroup : null
  }

  resolveProfileKey(session) {
    if (!session) return ''
    if (typeof session.profileKey === 'string') return session.profileKey
    const label = String(session.sourceLabel || '').trim()
    if (!label || label === '导入的 PoB 构筑') return ''
    return label
  }

  hasSavedCharacterProfile(profile) {
    if (!profile || typeof profile !== 'object') return false
    if (profile.userConfigOverrides && Object.keys(profile.userConfigOverrides).length > 0) return true
    if (Array.isArray(profile.skillOverridesByGem) && profile.skillOverridesByGem.length > 0) return true
    if (profile.manualMainSkillName) return true
    if (profile.hasCustomMinionConfig) return true
    if (Array.isArray(profile.minionConfig?.spectres) && profile.minionConfig.spectres.length > 0) return true
    if (profile.minionConfig?.animateGuardian?.enabled) return true
    if (profile.hasCustomMercenaryConfig) return true
    if (profile.mercenaryConfig?.enabled) return true
    if (Array.isArray(profile.fullDpsSkillNames)) return true
    return false
  }

  hasAnySavedProfileData(profile) {
    if (this.hasSavedCharacterProfile(profile)) return true
    if (Array.isArray(profile?.unlockedUniqueSlots) && profile.unlockedUniqueSlots.length > 0) return true
    return Boolean(profile?.retainedModsBySlot && Object.keys(profile.retainedModsBySlot).length > 0)
  }

  mergeUnmatchedSkillRules(existingRules = [], currentRules = [], snapshot = null) {
    const merged = [...currentRules]
    if (!Array.isArray(existingRules) || !existingRules.length) return merged
    const snapshotGemNames = new Set()
    for (const group of snapshot?.skills || []) {
      if (!group.enabled) continue
      for (const gem of group.gems || []) {
        if (!gem.isSupport && gem.name) {
          snapshotGemNames.add(String(gem.name).toLowerCase())
        }
      }
    }
    const existingKeys = new Set(
      merged.map(r => `${String(r.gemName || '').toLowerCase()}|${String(r.slot || '').toLowerCase()}`)
    )
    for (const oldRule of existingRules) {
      const nameLower = String(oldRule?.gemName || '').toLowerCase()
      if (!nameLower) continue
      // Only preserve historical rules for gems temporarily unequipped in the current snapshot
      if (snapshotGemNames.has(nameLower)) continue
      const ruleKey = `${nameLower}|${String(oldRule.slot || '').toLowerCase()}`
      if (existingKeys.has(ruleKey)) continue
      existingKeys.add(ruleKey)
      merged.push({
        groupIndex: oldRule.groupIndex,
        gemIndex: oldRule.gemIndex,
        gemName: oldRule.gemName,
        slot: oldRule.slot || '',
        enabled: Boolean(oldRule.enabled),
        enableGlobal1: Boolean(oldRule.enableGlobal1),
        enableGlobal2: Boolean(oldRule.enableGlobal2)
      })
    }
    return merged
  }

  updateCharacterProfileFromSession(session) {
    const key = this.resolveProfileKey(session)
    if (!key) return
    const existing = this.characterProfiles[key] || {}
    const currentExplicitRules = this.buildSkillOverrideRules(session.skillOverrides || [], session.snapshot)
    const skillOverridesByGem = this.mergeUnmatchedSkillRules(
      existing.skillOverridesByGem || [],
      currentExplicitRules,
      session.snapshot
    )
    const sanitizedMinion = this.sanitizeMinionConfig(session.minionConfig)
    const hasMinionData = (Array.isArray(sanitizedMinion.spectres) && sanitizedMinion.spectres.length > 0) ||
      Boolean(sanitizedMinion.animateGuardian?.enabled)
    const isCustomMinion = session.hasCustomMinionConfig !== undefined
      ? Boolean(session.hasCustomMinionConfig)
      : hasMinionData
    const persistMinion = isCustomMinion && (hasMinionData || Boolean(session.xmlHasSpectres))
    const sanitizedMerc = sanitizeMercenaryConfig(session.mercenaryConfig)
    const isCustomMerc = session.hasCustomMercenaryConfig !== undefined
      ? Boolean(session.hasCustomMercenaryConfig)
      : Boolean(sanitizedMerc.enabled)
    const persistMerc = isCustomMerc
    const unlockedUniqueSlots = Array.isArray(session.preferences?.unlockedUniqueSlots)
      ? [...new Set(session.preferences.unlockedUniqueSlots.map(String))]
      : []
    const retainedModsBySlot = sanitizeRetainedModsBySlot(
      session.preferences?.retainedModsBySlot !== undefined
        ? session.preferences.retainedModsBySlot
        : existing.retainedModsBySlot
    )

    const fullDpsSkillNames = session.fullDpsGroupIndices !== undefined
      ? (Array.isArray(session.fullDpsGroupIndices)
          ? this.extractFullDpsSkillNames(session.fullDpsGroupIndices, session.snapshot)
          : null)
      : (Array.isArray(existing.fullDpsSkillNames) ? existing.fullDpsSkillNames : null)

    const nextProfile = {
      userConfigOverrides: { ...(session.userConfigOverrides || {}) },
      skillOverridesByGem,
      hasCustomMinionConfig: persistMinion,
      minionConfig: persistMinion ? sanitizedMinion : null,
      hasCustomMercenaryConfig: persistMerc,
      mercenaryConfig: persistMerc ? sanitizedMerc : null,
      manualMainSkillName: session.manualMainSkillName !== undefined
        ? session.manualMainSkillName
        : (existing.manualMainSkillName || ''),
      fullDpsSkillNames,
      unlockedUniqueSlots,
      retainedModsBySlot,
      updatedAt: new Date().toISOString()
    }
    if (this.hasAnySavedProfileData(nextProfile)) {
      this.characterProfiles[key] = nextProfile
    } else {
      delete this.characterProfiles[key]
    }
  }

  async persistSession() {
    const file = this.sessionFilePath()
    if (!file || (!this.session && !Object.keys(this.characterProfiles).length)) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      const payload = {
        schemaVersion: 2,
        savedAt: new Date().toISOString(),
        session: this.session,
        characterProfiles: this.characterProfiles
      }
      await fs.writeFile(temp, JSON.stringify(payload), 'utf8')
      await fs.rename(temp, file)
    } catch { /* persistence failure must never break main analysis flow */ }
  }

  async restorePersistedSessionIfNeeded() {
    if (this.profilesLoaded && this.session) return
    const file = this.sessionFilePath()
    if (!file) {
      this.profilesLoaded = true
      return
    }
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!this.profilesLoaded) {
        if (raw?.characterProfiles && typeof raw.characterProfiles === 'object') {
          this.characterProfiles = { ...raw.characterProfiles }
        }
        this.profilesLoaded = true
      }
      const saved = raw?.session
      if (saved && saved.effectiveXml && saved.snapshot && saved.diagnostics && saved.localOptimizations) {
        if (!this.session) {
          const migratedPrefs = saved.preferences && typeof saved.preferences === 'object'
            ? { ...saved.preferences }
            : {}
          // Migrate legacy cached default 'online' (whisper mode) to 'instant' (securable instant buyout)
          if (!migratedPrefs.tradeOnlineStatus || migratedPrefs.tradeOnlineStatus === 'online') {
            migratedPrefs.tradeOnlineStatus = 'instant'
          }
          const restored = {
            ...saved,
            preferences: this.sanitizePreferences(migratedPrefs),
            watchersEyeResultsByCombo: saved.watchersEyeResultsByCombo && typeof saved.watchersEyeResultsByCombo === 'object'
              ? saved.watchersEyeResultsByCombo
              : {},
            restoredFromCache: true,
            analyzedAt: saved.analyzedAt || raw.savedAt || ''
          }
          // Backfill or re-resolve retainable currentMods when missing or cached under another server
          const rawWeights = restored.localOptimizations?.slotWeights
          const activeServerId = this.server?.id || ''
          if (Array.isArray(rawWeights) && rawWeights.some(s => (
            !Array.isArray(s.currentMods) || (activeServerId && s.currentModsServerId !== activeServerId)
          ))) {
            restored.localOptimizations = {
              ...restored.localOptimizations,
              slotWeights: await enrichSlotWeightsWithCurrentMods(
                rawWeights,
                restored.snapshot?.slots || [],
                { serverId: activeServerId }
              )
            }
          }
          // Re-run latest diagnostics on cached snapshot so special-mechanic exemptions,
          // attribute-sufficiency rules, health score, and findings are always up to date.
          if (restored.snapshot && typeof restored.snapshot === 'object') {
            restored.diagnostics = runDiagnostics(restored.snapshot, {
              mercenaryConfig: restored.mercenaryConfig || null
            })
          }
          const restoredLevel = restored.snapshot?.summary?.level
          const restoredRemPoints = getRemainingLevelUpPoints(restoredLevel)
          if (restoredRemPoints !== null && restored.localOptimizations?.passives) {
            const p = restored.localOptimizations.passives
            const nextItems = filterPassiveCardsForLevel(p.items || [], restoredLevel)
            const nextBest = restoredRemPoints <= 0
              ? []
              : (Array.isArray(p.bestNextNodes)
                  ? p.bestNextNodes.filter(n => (Number(n?.pointCost) || n?.pathNodeIds?.length || 1) <= restoredRemPoints)
                  : [])
            restored.localOptimizations = {
              ...restored.localOptimizations,
              passives: {
                ...p,
                items: nextItems,
                bestNextNodes: nextBest,
                remainingLevelUpPoints: restoredRemPoints
              }
            }
          }
          // Strip any legacy cached Awakened support gem recommendations
          if (Array.isArray(restored.localOptimizations?.gems)) {
            restored.localOptimizations = {
              ...restored.localOptimizations,
              gems: filterAwakenedGemCards(restored.localOptimizations.gems)
            }
          }
          if (Array.isArray(restored.referenceDiff?.items)) {
            restored.referenceDiff = {
              ...restored.referenceDiff,
              items: filterAwakenedGemCards(restored.referenceDiff.items)
            }
          }
          // Backfill totalCostDivine / costDisplayText / valuePerDivine for legacy cached trade listings
          const hydrateTradeBucket = (bucket, league = '') => {
            if (!bucket || typeof bucket !== 'object') return bucket
            const bucketDcRate = Number(bucket.dcRate) > 0
              ? Number(bucket.dcRate)
              : this.costEstimator.resolveDcRate(league)
            const hydrateCard = (card) => {
              if (!card || typeof card !== 'object') return card
              const hasRoi = Number(card.valuePerDivine) > 0
              const hasTotalCost = Number(card.totalCostDivine) > 0
              const hasCraftSteps = Array.isArray(card.craftingSteps) && card.craftingSteps.length > 0
              const needsCraftCost = hasCraftSteps && !(Number(card.craftCostChaos) > 0)
              if (hasRoi && hasTotalCost && !needsCraftCost) {
                return card.dcRate ? card : { ...card, dcRate: bucketDcRate }
              }
              const listingDivine = Number(card.listingPriceDivine ?? card.priceDivine) > 0
                ? Number(card.listingPriceDivine ?? card.priceDivine)
                : parsePriceTextToDivine(card.priceText || card.costDisplayText, bucketDcRate)
              const totalCost = this.costEstimator.estimateListingTotalCost({
                priceDivine: listingDivine,
                listingPriceText: card.priceText || card.costDisplayText || '',
                craftingSteps: hasCraftSteps ? card.craftingSteps : [],
                league
              })
              return attachValueMetrics({
                ...card,
                costDisplayText: card.costDisplayText && !needsCraftCost
                  ? card.costDisplayText
                  : (totalCost.costDisplayText || card.priceText || ''),
                craftCostChaos: totalCost.craftCostChaos,
                craftCost: totalCost.craftCost,
                dcRate: totalCost.dcRate || bucketDcRate
              }, listingDivine, {
                craftCostDivine: totalCost.craftCostDivine,
                totalCostDivine: totalCost.totalCostDivine
              })
            }
            return {
              ...bucket,
              dcRate: bucketDcRate,
              recommended: Array.isArray(bucket.recommended) ? bucket.recommended.map(hydrateCard) : bucket.recommended,
              intercepted: Array.isArray(bucket.intercepted) ? bucket.intercepted.map(hydrateCard) : bucket.intercepted
            }
          }
          if (restored.tradeResultsBySlot && typeof restored.tradeResultsBySlot === 'object') {
            const hydratedSlots = {}
            for (const [k, v] of Object.entries(restored.tradeResultsBySlot)) {
              hydratedSlots[k] = hydrateTradeBucket(v, restored.league || '')
            }
            restored.tradeResultsBySlot = hydratedSlots
          }
          if (restored.watchersEyeResultsByCombo && typeof restored.watchersEyeResultsByCombo === 'object') {
            const hydratedWe = {}
            for (const [k, v] of Object.entries(restored.watchersEyeResultsByCombo)) {
              hydratedWe[k] = hydrateTradeBucket(v, restored.league || '')
            }
            restored.watchersEyeResultsByCombo = hydratedWe
          }
          this.session = restored
        }
        // Backfill character profile for older schemaVersion=1 cache files
        const savedProfileKey = this.resolveProfileKey(saved)
        if (savedProfileKey && !this.characterProfiles[savedProfileKey]) {
          this.updateCharacterProfileFromSession(saved)
        }
      }
    } catch {
      this.profilesLoaded = true
    }
  }

  async getStatus() {
    const env = await this.runtime.inspectEnvironment()
    if (env.pobInstalled && env.pobDir) {
      pobLocalizer.attachPoeCharmDir(env.pobDir)
    }
    await this.restorePersistedSessionIfNeeded()
    const localBuilds = env.pobInstalled ? await listLocalBuilds(env.pobDir) : []
    const aiConfig = await this.aiExplainer.getPublicConfig()
    return {
      ...env,
      localBuilds,
      aiConfig,
      hasActiveSession: Boolean(this.session),
      lastReport: this.session ? this.buildPublicSessionPayload() : null
    }
  }

  async resolveSourceXml(input, pobDir, { signal } = {}) {
    const mode = input?.source || 'self'
    if (mode === 'localBuild') {
      const xml = await readLocalBuild(pobDir, input.localBuildPath)
      const label = input.localBuildPath.replace(/\.xml$/i, '')
      return { xml, label, profileKey: label, warnings: [], league: input.league || '' }
    }
    if (mode === 'code') {
      const pobExportPatch = typeof this.pobExport?.analysisRules?.getPobExportPatchSnapshot === 'function'
        ? this.pobExport.analysisRules.getPobExportPatchSnapshot()
        : null
      const resolved = await resolveBuildCodeOrLink(input.code, {
        signal,
        pobExportPatch,
        ...(typeof this.linkFetchImpl === 'function' ? { fetchImpl: this.linkFetchImpl } : {})
      })
      const charName = String(input.character || '').trim()
      const league = String(resolved.league || input.league || '').trim()
      if (charName) {
        const label = league ? `${charName} (${league})` : charName
        return {
          xml: resolved.xml,
          label,
          profileKey: label,
          warnings: resolved.warnings || [],
          league,
          ...(resolved.character ? { character: resolved.character } : {})
        }
      }
      const label = resolved.label || '导入的 PoB 构筑'
      return {
        xml: resolved.xml,
        label,
        profileKey: resolved.profileKey || '',
        warnings: resolved.warnings || [],
        league,
        ...(resolved.character ? { character: resolved.character } : {})
      }
    }
    // self or other: fetch live character via existing pobExport
    const exported = await this.pobExport.exportBuild({
      source: mode,
      forumId: input.forumId,
      character: input.character,
      league: input.league
    })
    const xml = decodePobCode(exported.code)
    const label = `${exported.character.name} (${exported.character.league})`
    return {
      xml,
      label,
      profileKey: label,
      warnings: exported.warnings || [],
      league: exported.character.league || input.league || '',
      character: exported.character
    }
  }

  async resolveOptionalXml(source, pobDir, { signal } = {}) {
    if (!source) return ''
    if (source.type === 'localBuild' && source.localBuildPath) {
      return await readLocalBuild(pobDir, source.localBuildPath)
    }
    if (source.type === 'code' && source.code && String(source.code).trim()) {
      const pobExportPatch = typeof this.pobExport?.analysisRules?.getPobExportPatchSnapshot === 'function'
        ? this.pobExport.analysisRules.getPobExportPatchSnapshot()
        : null
      const resolved = await resolveBuildCodeOrLink(source.code, {
        signal,
        pobExportPatch,
        ...(typeof this.linkFetchImpl === 'function' ? { fetchImpl: this.linkFetchImpl } : {})
      })
      return resolved.xml
    }
    return ''
  }

  sanitizePreferences(input = {}) {
    const defaults = createDefaultAdvisorPreferences()
    return {
      objective: normalizeObjective(input.objective || defaults.objective),
      scenario: normalizeScenario(input.scenario || defaults.scenario),
      sortMode: normalizeSortMode(input.sortMode || defaults.sortMode),
      budgetDivine: normalizeBudget(input.budgetDivine !== undefined ? input.budgetDivine : defaults.budgetDivine),
      tradeOnlineStatus: ['instant', 'online', 'any'].includes(input.tradeOnlineStatus) ? input.tradeOnlineStatus : 'instant',
      includeIntercepted: Boolean(input.includeIntercepted),
      unlockedUniqueSlots: Array.isArray(input.unlockedUniqueSlots) ? [...new Set(input.unlockedUniqueSlots.map(String))] : [],
      retainedModsBySlot: sanitizeRetainedModsBySlot(input.retainedModsBySlot)
    }
  }

  extractToggleableSkills(snapshot) {
    const list = []
    for (const group of snapshot?.skills || []) {
      if (!group.enabled) continue
      for (const gem of group.gems || []) {
        if (gem.isSupport || !gem.name) continue
        if (!gem.isReservation && !gem.isVaal && !gem.isGuard && !gem.isOffering) continue
        let mode = 'off'
        if (gem.enabled) {
          if (gem.isVaal) {
            // In PoB Data/Gems.lua: enableGlobal1 = Vaal skill (no reservation), enableGlobal2 = regular aura/skill
            if (gem.enableGlobal1 && gem.enableGlobal2) mode = 'both'
            else if (gem.enableGlobal1 && !gem.enableGlobal2) mode = 'vaalOnly'
            else if (!gem.enableGlobal1 && gem.enableGlobal2) mode = 'normalOnly'
            else mode = 'off'
          } else {
            mode = 'on'
          }
        }
        list.push({
          key: `${group.index}:${gem.gemIndex}`,
          groupIndex: group.index,
          gemIndex: gem.gemIndex,
          slotZh: group.slotZh || group.slot || '',
          name: gem.name,
          nameZh: gem.nameZh || pobLocalizer.skill(gem.name),
          level: gem.level,
          quality: gem.quality,
          isVaal: Boolean(gem.isVaal),
          isReservation: Boolean(gem.isReservation),
          isGuard: Boolean(gem.isGuard),
          isOffering: Boolean(gem.isOffering),
          enabled: Boolean(gem.enabled),
          enableGlobal1: Boolean(gem.enableGlobal1),
          enableGlobal2: Boolean(gem.enableGlobal2),
          mode
        })
      }
    }
    return list
  }

  sanitizeMinionConfig(input = null) {
    const spectres = Array.isArray(input?.spectres)
      ? [...new Set(input.spectres.map(s => String(s || '').trim()).filter(Boolean))].slice(0, 8)
      : []
    const agItems = input?.animateGuardian?.items && typeof input.animateGuardian.items === 'object'
      ? { ...input.animateGuardian.items }
      : {}
    const gloveVaalCurse = String(input?.animateGuardian?.gloveVaalCurse || '').trim()
    const agRawItems = resolveAnimateGuardianRawItems(agItems, { gloveVaalCurse })
    const agEnabled = Boolean(input?.animateGuardian?.enabled) && Object.keys(agRawItems).length > 0
    return {
      spectres,
      animateGuardian: {
        enabled: agEnabled,
        items: agItems,
        gloveVaalCurse
      }
    }
  }

  toLuaMinionConfig(minionConfig, mercenaryConfig = null) {
    const luaMerc = mercenaryConfig?.enabled ? toLuaMercenaryConfig(mercenaryConfig) : null
    if (!minionConfig && !luaMerc) return null
    const agEffects = resolveAnimateGuardianEffects(minionConfig?.animateGuardian?.items || {}, {
      gloveVaalCurse: minionConfig?.animateGuardian?.gloveVaalCurse || ''
    })
    return {
      spectres: minionConfig?.spectres || [],
      animateGuardian: {
        enabled: Boolean(minionConfig?.animateGuardian?.enabled) && Object.keys(agEffects.rawItems).length > 0,
        rawItems: agEffects.rawItems,
        allyModLines: agEffects.allyModLines,
        curseSkills: agEffects.curseSkills,
        configInputs: agEffects.configInputs
      },
      ...(luaMerc ? { mercenary: luaMerc } : {})
    }
  }

  async parseMercenaryInput({ text = '', preferredRole = null } = {}) {
    const raw = String(text || '').trim()
    if (!raw) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '请粘贴游戏内佣兵凭证文本、佣兵技能清单，或佣兵 PoB 构筑码 / pobb.in 链接')
    }
    // 1. Try in-game Mercenary Warrant or Notes "Merc Skills" text first
    if (!isBuildUrlInput(raw) && !raw.startsWith('<')) {
      const warrantParsed = parseMercenaryWarrantText(raw, { preferredRole })
      if (warrantParsed) {
        return {
          kind: 'warrant',
          mercenaryConfig: warrantParsed
        }
      }
    }
    // 2. Otherwise try PoB code / XML / pobb.in / poe.ninja link
    const pobExportPatch = typeof this.pobExport?.analysisRules?.getPobExportPatchSnapshot === 'function'
      ? this.pobExport.analysisRules.getPobExportPatchSnapshot()
      : null
    const resolved = await resolveBuildCodeOrLink(raw, {
      pobExportPatch,
      ...(typeof this.linkFetchImpl === 'function' ? { fetchImpl: this.linkFetchImpl } : {})
    })
    const parsed = parseMercenaryPobXml(resolved.xml, {
      sourceLabel: resolved.label || '导入的佣兵 PoB',
      preferredRole: preferredRole || 'carry'
    })
    if (!parsed) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '未能识别该佣兵构筑内容，请确认文本或 PoB 链接完整有效')
    }
    return {
      kind: 'pob',
      mercenaryConfig: parsed
    }
  }

  async runAnalysisPipeline({
    effectiveXml,
    sourceLabel,
    profileKey = '',
    sourceWarnings,
    league,
    referenceXml,
    hasSavedConfig,
    preferences,
    configOverrides = {},
    mainSocketGroup = null,
    mainActiveSkill = null,
    manualMainSkillName = '',
    skillOverrides = null,
    savedSkillRules = null,
    fullDpsGroupIndices = null,
    savedFullDpsSkillNames = null,
    minionConfig = null,
    hasCustomMinionConfig = false,
    mercenaryConfig = null,
    hasCustomMercenaryConfig = false,
    detectedMercenarySource = null,
    preservedUserConfig = false,
    signal
  }) {
    this.emitProgress({ phase: 'loading', percent: 12, message: '正在启动本地 Headless PoB 并加载角色数据…' })

    // Zero-blocking background cache check (only refreshes silently if missing or >24h stale)
    void this.costEstimator?.warmCacheIfStale?.(league)

    await this.syncLuaRulePatchesIfNeeded({ signal })

    const normalizedMinionConfig = this.sanitizeMinionConfig(minionConfig)
    const normalizedMercenaryConfig = sanitizeMercenaryConfig(mercenaryConfig)
    const luaMercenaryConfig = normalizedMercenaryConfig.enabled
      ? toLuaMercenaryConfig(normalizedMercenaryConfig)
      : null
    const luaMinionConfig = (hasCustomMinionConfig || luaMercenaryConfig)
      ? this.toLuaMinionConfig(hasCustomMinionConfig ? normalizedMinionConfig : null, normalizedMercenaryConfig)
      : null
    const explicitFullDpsIndices = this.sanitizeFullDpsGroupIndices(fullDpsGroupIndices)

    // First load to inspect skills/flasks/mods for Smart Config & Vaal aura check
    const initialSnapshotRaw = await this.runtime.call('loadBuildXml', {
      xml: effectiveXml,
      autoSelectMainSkill: !mainSocketGroup,
      mainSocketGroup,
      mainActiveSkill: mainSocketGroup ? mainActiveSkill : null,
      skillOverrides: Array.isArray(skillOverrides) ? skillOverrides : [],
      minionConfig: luaMinionConfig,
      mercenaryConfig: luaMercenaryConfig,
      ...(explicitFullDpsIndices !== null ? { fullDpsGroupIndices: explicitFullDpsIndices } : {})
    }, { signal })

    const resolvedFullDpsIndices = explicitFullDpsIndices !== null
      ? explicitFullDpsIndices
      : (Array.isArray(savedFullDpsSkillNames)
          ? this.resolveFullDpsGroupIndicesByNames(savedFullDpsSkillNames, initialSnapshotRaw)
          : null)

    const xmlHasSpectres = Array.isArray(initialSnapshotRaw.spectreList) && initialSnapshotRaw.spectreList.length > 0
    // If XML already contained spectres and user hasn't configured custom spectres yet, reflect them for display only
    if (!hasCustomMinionConfig && !normalizedMinionConfig.spectres.length && xmlHasSpectres) {
      normalizedMinionConfig.spectres = [...initialSnapshotRaw.spectreList]
    }

    // Resolve mainSocketGroup + mainActiveSkill by explicit request or saved manualMainSkillName when refreshing
    let resolvedMainGroup = mainSocketGroup || initialSnapshotRaw.summary.mainSocketGroup
    let resolvedMainActiveSkill = mainSocketGroup
      ? (mainActiveSkill || initialSnapshotRaw.summary?.mainActiveSkill || null)
      : (initialSnapshotRaw.summary?.mainActiveSkill || null)
    if (!mainSocketGroup && manualMainSkillName) {
      const matched = this.resolveMainSkillSelectionByName(manualMainSkillName, initialSnapshotRaw)
      if (matched) {
        resolvedMainGroup = matched.mainSocketGroup
        resolvedMainActiveSkill = matched.mainActiveSkill
      }
    }

    // Resolve explicit user skillOverrides: explicit overrides > saved per-character gem rules
    let effectiveSkillOverrides = Array.isArray(skillOverrides)
      ? this.buildSkillOverrideRules(skillOverrides, initialSnapshotRaw)
      : []
    if (!Array.isArray(skillOverrides) && Array.isArray(savedSkillRules) && savedSkillRules.length > 0) {
      effectiveSkillOverrides = this.resolveSkillOverridesForSnapshot(savedSkillRules, initialSnapshotRaw)
    }
    const explicitSkillKeys = new Set(effectiveSkillOverrides.map(o => `${o.groupIndex}:${o.gemIndex}`))

    const smartConfig = inferSmartConfig(initialSnapshotRaw, {
      scenario: preferences.scenario,
      hasSavedConfig,
      userOverrides: configOverrides
    })

    // Re-load with resolved smartConfig & skillOverrides & minionConfig & mercenaryConfig so baseline metrics reflect all active assumptions
    this.emitProgress({
      phase: 'applying-config',
      percent: 24,
      message: luaMercenaryConfig?.role === 'carry'
        ? '正在用 PoB 联动计算佣兵主力输出、光环与连接传导…'
        : '正在应用战斗配置、光环与灵体/守卫/佣兵加成…'
    })
    let snapshotRaw = await this.runtime.call('loadBuildXml', {
      xml: effectiveXml,
      configOverrides: smartConfig.configOverrides,
      activateUtilityFlasks: smartConfig.activateUtilityFlasks,
      mainSocketGroup: resolvedMainGroup,
      mainActiveSkill: resolvedMainActiveSkill,
      skillOverrides: effectiveSkillOverrides,
      minionConfig: luaMinionConfig,
      mercenaryConfig: luaMercenaryConfig,
      ...(resolvedFullDpsIndices !== null ? { fullDpsGroupIndices: resolvedFullDpsIndices } : {})
    }, { signal })

    // Smart default: if a non-saved-config build still overflows mana because an untouched Vaal reservation gem
    // (e.g. Vaal Haste / Vaal Grace / Vaal Discipline) has its regular aura ON (enableGlobal2 == true in PoB),
    // automatically switch only those unconfigured Vaal gems to "Vaal-only" without overriding manual user toggles.
    if (!hasSavedConfig && !snapshotRaw.metrics?.bloodMagic && (snapshotRaw.metrics?.manaUnreserved ?? 0) < 0) {
      const autoVaalOverrides = []
      for (const group of snapshotRaw.skills || []) {
        if (!group.enabled) continue
        for (const gem of group.gems || []) {
          const key = `${group.index}:${gem.gemIndex}`
          if (explicitSkillKeys.has(key)) continue
          if (gem.enabled && gem.isVaal && gem.isReservation && gem.enableGlobal2) {
            autoVaalOverrides.push({
              groupIndex: group.index,
              gemIndex: gem.gemIndex,
              gemName: gem.name || '',
              slot: group.slot || '',
              enabled: true,
              enableGlobal1: true,
              enableGlobal2: false,
              auto: true
            })
          }
        }
      }
      if (autoVaalOverrides.length) {
        effectiveSkillOverrides = [...effectiveSkillOverrides, ...autoVaalOverrides]
        snapshotRaw = await this.runtime.call('loadBuildXml', {
          xml: effectiveXml,
          configOverrides: smartConfig.configOverrides,
          activateUtilityFlasks: smartConfig.activateUtilityFlasks,
          mainSocketGroup: resolvedMainGroup,
          mainActiveSkill: resolvedMainActiveSkill,
          skillOverrides: effectiveSkillOverrides,
          minionConfig: luaMinionConfig,
          mercenaryConfig: luaMercenaryConfig,
          ...(resolvedFullDpsIndices !== null ? { fullDpsGroupIndices: resolvedFullDpsIndices } : {})
        }, { signal })
      }
    }

    const snapshot = pobLocalizer.localizeSnapshot(snapshotRaw)
    const toggleableSkills = this.extractToggleableSkills(snapshot)
    const diagnostics = runDiagnostics(snapshot, { mercenaryConfig: normalizedMercenaryConfig })
    const localOptimizations = await runLocalOptimizers(this.runtime, snapshot, preferences, {
      signal,
      onProgress: info => this.emitProgress(info),
      resistanceProfile: diagnostics.resistanceProfile,
      serverId: this.server?.id || '',
      server: this.server,
      costEstimator: this.costEstimator,
      league
    })

    const referenceDiff = referenceXml
      ? await runReferenceDiff(this.runtime, {
          currentXml: effectiveXml,
          currentSnapshot: snapshot,
          referenceXml,
          configOverrides: smartConfig.configOverrides,
          activateUtilityFlasks: smartConfig.activateUtilityFlasks,
          mainSocketGroup: snapshot.summary.mainSocketGroup,
          mainActiveSkill: snapshot.summary.mainActiveSkill,
          skillOverrides: effectiveSkillOverrides,
          fullDpsGroupIndices: resolvedFullDpsIndices,
          minionConfig: luaMinionConfig,
          preferences,
          resistanceProfile: diagnostics.resistanceProfile,
          server: this.server,
          league,
          costEstimator: this.costEstimator,
          signal,
          onProgress: info => this.emitProgress(info)
        })
      : null

    this.session = {
      id: `session_${Date.now()}`,
      analyzedAt: new Date().toISOString(),
      restoredFromCache: false,
      preservedUserConfig: Boolean(preservedUserConfig),
      sourceLabel,
      profileKey,
      sourceWarnings,
      league,
      effectiveXml,
      referenceXml,
      hasSavedConfig,
      preferences,
      userConfigOverrides: { ...configOverrides },
      skillOverrides: effectiveSkillOverrides,
      fullDpsGroupIndices: resolvedFullDpsIndices,
      minionConfig: normalizedMinionConfig,
      hasCustomMinionConfig: Boolean(hasCustomMinionConfig),
      mercenaryConfig: normalizedMercenaryConfig,
      hasCustomMercenaryConfig: Boolean(hasCustomMercenaryConfig),
      detectedMercenarySource: detectedMercenarySource || null,
      xmlHasSpectres,
      manualMainSkillName: manualMainSkillName || '',
      smartConfig,
      snapshot,
      toggleableSkills,
      diagnostics,
      localOptimizations,
      referenceDiff,
      tradeResultsBySlot: {},
      watchersEyeResultsByCombo: {}
    }

    this.updateCharacterProfileFromSession(this.session)
    await this.persistSession()
    this.emitProgress({ phase: 'done', percent: 100, message: 'PoB 构筑分析完成' })
    return this.buildPublicSessionPayload()
  }

  buildOverviewList(session = this.session, { sortMode = null } = {}) {
    if (!session) return []
    const effectiveSortMode = normalizeSortMode(sortMode || session.preferences?.sortMode)
    const tradeTopCards = []
    for (const slotResult of Object.values(session.tradeResultsBySlot || {})) {
      const recs = Array.isArray(slotResult?.recommended) ? slotResult.recommended : []
      const passedTop = recs.filter(i => i && i.passed).slice(0, 2)
      tradeTopCards.push(...passedTop)
    }
    // Pass all constraint-passed candidates across categories (including self-crafts & scanned trade Top 2 per slot)
    // so the UI can group by optimization point and rank uniformly by real score or value-per-divine.
    const level = session.snapshot?.summary?.level
    const eligiblePassives = filterPassiveCardsForLevel(
      (session.localOptimizations?.passives?.items || []).filter(i => i.passed),
      level
    )
    return filterAwakenedGemCards([
      ...(session.referenceDiff?.items || []).filter(i => i.passed),
      ...(session.localOptimizations?.selfCrafts || []).filter(i => i.passed),
      ...tradeTopCards,
      ...(session.localOptimizations?.gems || []).filter(i => i.passed),
      ...(session.localOptimizations?.anoints?.items || []).filter(i => i.passed),
      ...eligiblePassives
    ]).sort((a, b) => compareCardsBySortMode(a, b, effectiveSortMode))
  }

  buildPublicSessionPayload() {
    if (!this.session) return null
    const s = this.session
    const profileKey = this.resolveProfileKey(s)
    const overview = this.buildOverviewList(s)

    const manualSkillOverrideCount = (s.skillOverrides || []).filter(o => !o?.auto).length
    const manualConfigOverrideCount = Object.keys(s.userConfigOverrides || {}).length
    const hasManualFullDps = Array.isArray(s.fullDpsGroupIndices)
    const customCombatOverrideCount = manualConfigOverrideCount + manualSkillOverrideCount + (s.hasCustomMinionConfig ? 1 : 0) + (s.hasCustomMercenaryConfig ? 1 : 0) + (hasManualFullDps ? 1 : 0)

    return {
      sessionId: s.id,
      analyzedAt: s.analyzedAt || '',
      restoredFromCache: Boolean(s.restoredFromCache),
      preservedUserConfig: Boolean(s.preservedUserConfig),
      hasCustomCombatConfig: Boolean(profileKey && this.hasSavedCharacterProfile(this.characterProfiles[profileKey])),
      customCombatOverrideCount,
      sourceLabel: s.sourceLabel,
      sourceWarnings: s.sourceWarnings,
      league: s.league,
      hasSavedConfig: s.hasSavedConfig,
      hasReferenceBuild: Boolean(s.referenceXml),
      preferences: s.preferences,
      assumptions: s.smartConfig.assumptions,
      toggleableSkills: s.toggleableSkills || [],
      fullDpsGroupIndices: Array.isArray(s.fullDpsGroupIndices) ? s.fullDpsGroupIndices : null,
      minionConfig: s.minionConfig || this.sanitizeMinionConfig(),
      mercenaryConfig: s.mercenaryConfig || createEmptyMercenaryConfig(),
      detectedMercenarySource: s.detectedMercenarySource || null,
      snapshot: s.snapshot,
      diagnostics: s.diagnostics,
      overview,
      localOptimizations: s.localOptimizations,
      referenceDiff: s.referenceDiff,
      tradeResultsBySlot: s.tradeResultsBySlot,
      watchersEyeResultsByCombo: s.watchersEyeResultsByCombo || {}
    }
  }

  async analyze(input) {
    if (this.analyzeController) this.analyzeController.abort()
    this.analyzeController = new AbortController()
    const signal = this.analyzeController.signal

    const env = await this.runtime.inspectEnvironment()
    if (!env.pobInstalled) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.POB_NOT_INSTALLED,
        '尚未安装本地 Path of Building（Portable），请先在「角色导出与启动」中一键安装或关联目录'
      )
    }
    pobLocalizer.attachPoeCharmDir(env.pobDir)

    const isLinkImport = input?.source === 'code' && isBuildUrlInput(input?.code)
    this.emitProgress({
      phase: 'export',
      percent: 5,
      message: input?.source === 'self' || input?.source === 'other'
        ? '正在从官网获取角色最新装备、技能与天赋…'
        : (isLinkImport ? '正在从构筑链接获取角色与 PoB 数据…' : '正在解析构筑数据…')
    })
    const primary = await this.resolveSourceXml(input, env.pobDir, { signal })
    if (signal.aborted) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
    }
    const configSourceXml = await this.resolveOptionalXml(input.preserveConfigSource, env.pobDir, { signal })
    const referenceXml = await this.resolveOptionalXml(input.referenceSource, env.pobDir, { signal })

    let effectiveXml = primary.xml
    let hasSavedConfig = hasNonEmptyConfig(effectiveXml)
    if (configSourceXml) {
      effectiveXml = mergeBuildWithSavedConfig(primary.xml, configSourceXml)
      hasSavedConfig = hasNonEmptyConfig(effectiveXml)
    }

    const preferences = this.sanitizePreferences(input.preferences)
    await this.restorePersistedSessionIfNeeded()

    // Inherit previously saved combat/aura/spectre/AG config when re-analyzing the same character
    const profileKey = primary.profileKey || ''
    const savedProfile = !input.resetCombatConfig && profileKey
      ? (this.characterProfiles[profileKey] || null)
      : null
    const isSameAsActive = Boolean(profileKey && profileKey === this.resolveProfileKey(this.session))
    const mergedConfigOverrides = {
      ...(savedProfile?.userConfigOverrides || {}),
      ...(input.configOverrides || {})
    }

    // Reconcile scenario preference (from BuildSourceBar) with saved enemyIsBoss override:
    // if user explicitly switched scenario in BuildSourceBar for the same character, respect the new choice;
    // otherwise keep the saved enemyIsBoss override and sync preferences.scenario to match.
    const scenarioChangedExplicitly = isSameAsActive &&
      input.preferences?.scenario !== undefined &&
      Boolean(this.session?.preferences?.scenario) &&
      preferences.scenario !== this.session.preferences.scenario
    if (scenarioChangedExplicitly && input.configOverrides?.enemyIsBoss === undefined && mergedConfigOverrides.enemyIsBoss !== undefined) {
      mergedConfigOverrides.enemyIsBoss = ADVISOR_SCENARIOS[preferences.scenario].enemyIsBoss
    } else if (mergedConfigOverrides.enemyIsBoss !== undefined && input.configOverrides?.enemyIsBoss === undefined) {
      preferences.scenario = mergedConfigOverrides.enemyIsBoss === 'None' ? 'mapping' : 'pinnacle'
    }

    // Scope unlockedUniqueSlots & retainedModsBySlot per character so switching characters does not leak locks
    if (!isSameAsActive) {
      preferences.unlockedUniqueSlots = Array.isArray(savedProfile?.unlockedUniqueSlots)
        ? [...savedProfile.unlockedUniqueSlots]
        : []
      preferences.retainedModsBySlot = sanitizeRetainedModsBySlot(savedProfile?.retainedModsBySlot)
    } else {
      if (input.preferences?.unlockedUniqueSlots === undefined && Array.isArray(savedProfile?.unlockedUniqueSlots)) {
        preferences.unlockedUniqueSlots = [...savedProfile.unlockedUniqueSlots]
      }
      if (input.preferences?.retainedModsBySlot === undefined) {
        preferences.retainedModsBySlot = sanitizeRetainedModsBySlot(
          this.session?.preferences?.retainedModsBySlot ?? savedProfile?.retainedModsBySlot
        )
      }
    }

    const savedHasCustomMinion = Boolean(
      savedProfile?.hasCustomMinionConfig ||
      (Array.isArray(savedProfile?.minionConfig?.spectres) && savedProfile.minionConfig.spectres.length > 0) ||
      savedProfile?.minionConfig?.animateGuardian?.enabled
    )
    const hasCustomMinionConfig = input.minionConfig !== undefined ? true : savedHasCustomMinion
    const preservedMinionConfig = input.minionConfig !== undefined
      ? input.minionConfig
      : (savedHasCustomMinion ? (savedProfile?.minionConfig || null) : null)

    const embeddedMerc = extractEmbeddedMercenaryFromXml(effectiveXml)
    const detectedMercenarySource = embeddedMerc
      ? {
          mercBuildUrl: embeddedMerc.mercBuildUrl || '',
          hasEmbeddedGear: Boolean(embeddedMerc.hasEmbeddedGear),
          hasNotesSkills: Boolean(embeddedMerc.hasNotesSkills),
          itemSetTitle: embeddedMerc.itemSetTitle || ''
        }
      : null
    const savedHasCustomMerc = Boolean(savedProfile?.hasCustomMercenaryConfig || savedProfile?.mercenaryConfig?.enabled)
    const hasCustomMercenaryConfig = input.mercenaryConfig !== undefined ? true : savedHasCustomMerc
    let preservedMercenaryConfig = null
    if (input.mercenaryConfig !== undefined) {
      preservedMercenaryConfig = input.mercenaryConfig
    } else if (savedHasCustomMerc) {
      preservedMercenaryConfig = savedProfile?.mercenaryConfig || null
    } else if (embeddedMerc?.config?.enabled) {
      preservedMercenaryConfig = embeddedMerc.config
    }
    const savedSkillRules = !Array.isArray(input.skillOverrides) && savedProfile?.skillOverridesByGem?.length
      ? savedProfile.skillOverridesByGem
      : null
    const explicitInputFullDps = this.sanitizeFullDpsGroupIndices(input.fullDpsGroupIndices)
    const savedFullDpsSkillNames = explicitInputFullDps === null && Array.isArray(savedProfile?.fullDpsSkillNames)
      ? savedProfile.fullDpsSkillNames
      : null
    const manualMainSkillName = input.mainSocketGroup
      ? ''
      : (savedProfile?.manualMainSkillName || '')
    const preservedUserConfig = this.hasSavedCharacterProfile(savedProfile)

    // Eagerly save explicit combat config changes passed into analyze() before long-running PoB optimization
    if (profileKey && (input.minionConfig !== undefined || input.mercenaryConfig !== undefined || input.configOverrides !== undefined)) {
      this.updateCharacterProfileFromSession({
        ...(isSameAsActive ? (this.session || {}) : {}),
        sourceLabel: primary.label,
        profileKey,
        preferences,
        userConfigOverrides: mergedConfigOverrides,
        skillOverrides: Array.isArray(input.skillOverrides)
          ? input.skillOverrides
          : (isSameAsActive ? (this.session?.skillOverrides || []) : []),
        snapshot: isSameAsActive ? this.session?.snapshot : null,
        minionConfig: preservedMinionConfig,
        hasCustomMinionConfig,
        mercenaryConfig: preservedMercenaryConfig,
        hasCustomMercenaryConfig,
        manualMainSkillName
      })
      await this.persistSession()
    }

    return await this.runAnalysisPipeline({
      effectiveXml,
      sourceLabel: primary.label,
      profileKey,
      sourceWarnings: primary.warnings,
      league: primary.league || input.league || '',
      referenceXml,
      hasSavedConfig,
      preferences,
      configOverrides: mergedConfigOverrides,
      mainSocketGroup: input.mainSocketGroup || null,
      mainActiveSkill: input.mainActiveSkill || null,
      manualMainSkillName,
      skillOverrides: Array.isArray(input.skillOverrides) ? input.skillOverrides : null,
      savedSkillRules,
      fullDpsGroupIndices: explicitInputFullDps,
      savedFullDpsSkillNames,
      minionConfig: preservedMinionConfig,
      hasCustomMinionConfig,
      mercenaryConfig: preservedMercenaryConfig,
      hasCustomMercenaryConfig,
      detectedMercenarySource,
      preservedUserConfig,
      signal
    })
  }

  async recalculate(patch = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先导入并分析一个构筑')
    }
    if (this.analyzeController) this.analyzeController.abort()
    this.analyzeController = new AbortController()
    const signal = this.analyzeController.signal
    const profileKey = this.resolveProfileKey(this.session)

    if (patch.resetCombatConfig) {
      if (profileKey) {
        const unlockedUniqueSlots = this.characterProfiles[profileKey]?.unlockedUniqueSlots || []
        const retainedModsBySlot = sanitizeRetainedModsBySlot(this.characterProfiles[profileKey]?.retainedModsBySlot)
        if (unlockedUniqueSlots.length || Object.keys(retainedModsBySlot).length) {
          this.characterProfiles[profileKey] = {
            userConfigOverrides: {},
            skillOverridesByGem: [],
            hasCustomMinionConfig: false,
            minionConfig: null,
            hasCustomMercenaryConfig: false,
            mercenaryConfig: null,
            manualMainSkillName: '',
            unlockedUniqueSlots,
            retainedModsBySlot,
            updatedAt: new Date().toISOString()
          }
        } else {
          delete this.characterProfiles[profileKey]
        }
      }
      return await this.runAnalysisPipeline({
        effectiveXml: this.session.effectiveXml,
        sourceLabel: this.session.sourceLabel,
        profileKey,
        sourceWarnings: this.session.sourceWarnings,
        league: this.session.league,
        referenceXml: this.session.referenceXml,
        hasSavedConfig: this.session.hasSavedConfig,
        preferences: this.session.preferences,
        configOverrides: {},
        mainSocketGroup: null,
        manualMainSkillName: '',
        skillOverrides: null,
        savedSkillRules: null,
        fullDpsGroupIndices: null,
        savedFullDpsSkillNames: null,
        minionConfig: null,
        hasCustomMinionConfig: false,
        mercenaryConfig: null,
        hasCustomMercenaryConfig: false,
        detectedMercenarySource: this.session.detectedMercenarySource || null,
        preservedUserConfig: false,
        signal
      })
    }

    const nextPrefs = this.sanitizePreferences({ ...this.session.preferences, ...(patch.preferences || {}) })
    const nextOverrides = { ...this.session.userConfigOverrides, ...(patch.configOverrides || {}) }
    const currentMainGroup = this.session.snapshot.summary.mainSocketGroup
    const currentMainActive = this.session.snapshot.summary.mainActiveSkill || null
    const nextMainGroup = patch.mainSocketGroup || currentMainGroup
    const groupChanged = Boolean(patch.mainSocketGroup && Number(patch.mainSocketGroup) !== Number(currentMainGroup))
    const nextMainActiveSkill = patch.mainActiveSkill !== undefined
      ? (Number(patch.mainActiveSkill) >= 1 ? Math.floor(Number(patch.mainActiveSkill)) : null)
      : (groupChanged ? null : currentMainActive)
    let nextManualMainSkillName = this.session.manualMainSkillName || ''
    if (patch.mainSocketGroup || patch.mainActiveSkill !== undefined) {
      const pickedGroup = (this.session.snapshot?.skills || []).find(g => g.index === nextMainGroup)
      const pickedSub = pickedGroup && nextMainActiveSkill
        ? (pickedGroup.activeSkills || []).find(sub => sub.index === nextMainActiveSkill)
        : null
      if (pickedSub?.name) nextManualMainSkillName = pickedSub.name
      else if (pickedGroup?.activeSkillName) nextManualMainSkillName = pickedGroup.activeSkillName
      else if (pickedGroup?.label) nextManualMainSkillName = pickedGroup.label
    }
    let nextSkillOverrides = [...(this.session.skillOverrides || [])]
    if (Array.isArray(patch.skillOverrides)) {
      const merged = new Map(nextSkillOverrides.map(o => [`${o.groupIndex}:${o.gemIndex}`, o]))
      for (const ov of patch.skillOverrides) {
        merged.set(`${ov.groupIndex}:${ov.gemIndex}`, ov)
      }
      nextSkillOverrides = [...merged.values()]
    }

    const nextHasCustomMinionConfig = patch.minionConfig !== undefined
      ? true
      : Boolean(this.session.hasCustomMinionConfig)
    const nextMinionConfig = patch.minionConfig !== undefined
      ? patch.minionConfig
      : (this.session.minionConfig || null)
    const nextHasCustomMercenaryConfig = patch.mercenaryConfig !== undefined
      ? true
      : Boolean(this.session.hasCustomMercenaryConfig)
    const nextMercenaryConfig = patch.mercenaryConfig !== undefined
      ? patch.mercenaryConfig
      : (this.session.mercenaryConfig || null)
    const nextFullDpsGroupIndices = patch.fullDpsGroupIndices !== undefined
      ? this.sanitizeFullDpsGroupIndices(patch.fullDpsGroupIndices)
      : (Array.isArray(this.session.fullDpsGroupIndices) ? this.session.fullDpsGroupIndices : null)

    // Persist user's updated combat profile immediately so an abort/restart during heavy PoB optimization never loses edits
    this.updateCharacterProfileFromSession({
      ...this.session,
      profileKey,
      preferences: nextPrefs,
      userConfigOverrides: nextOverrides,
      skillOverrides: nextSkillOverrides,
      fullDpsGroupIndices: nextFullDpsGroupIndices,
      minionConfig: nextMinionConfig,
      hasCustomMinionConfig: nextHasCustomMinionConfig,
      mercenaryConfig: nextMercenaryConfig,
      hasCustomMercenaryConfig: nextHasCustomMercenaryConfig,
      manualMainSkillName: nextManualMainSkillName
    })
    await this.persistSession()

    return await this.runAnalysisPipeline({
      effectiveXml: this.session.effectiveXml,
      sourceLabel: this.session.sourceLabel,
      profileKey,
      sourceWarnings: this.session.sourceWarnings,
      league: this.session.league,
      referenceXml: this.session.referenceXml,
      hasSavedConfig: this.session.hasSavedConfig,
      preferences: nextPrefs,
      configOverrides: nextOverrides,
      mainSocketGroup: nextMainGroup,
      mainActiveSkill: nextMainActiveSkill,
      manualMainSkillName: nextManualMainSkillName,
      skillOverrides: nextSkillOverrides,
      fullDpsGroupIndices: nextFullDpsGroupIndices,
      minionConfig: nextMinionConfig,
      hasCustomMinionConfig: nextHasCustomMinionConfig,
      mercenaryConfig: nextMercenaryConfig,
      hasCustomMercenaryConfig: nextHasCustomMercenaryConfig,
      detectedMercenarySource: this.session.detectedMercenarySource || null,
      preservedUserConfig: false,
      signal
    })
  }

  async scanTradeSlot({ slotName, league, maxCandidates, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    if (preferences && typeof preferences === 'object') {
      const mergedRetained = preferences.retainedModsBySlot !== undefined
        ? {
            ...(this.session.preferences?.retainedModsBySlot || {}),
            ...sanitizeRetainedModsBySlot(preferences.retainedModsBySlot)
          }
        : (this.session.preferences?.retainedModsBySlot || {})
      this.session.preferences = this.sanitizePreferences({
        ...this.session.preferences,
        ...preferences,
        retainedModsBySlot: mergedRetained
      })
      this.updateCharacterProfileFromSession(this.session)
    }
    this.cancelTradeScan()
    this.tradeController = new AbortController()
    try {
      await this.syncLuaRulePatchesIfNeeded({ signal: this.tradeController.signal })
      const result = await this.tradeAdvisor.scanSlot({
        runtime: this.runtime,
        session: this.session,
        slotName,
        league: league || this.session.league,
        maxCandidates,
        signal: this.tradeController.signal,
        onProgress: info => this.emitProgress(info)
      })
      this.session.tradeResultsBySlot[slotName] = result
      await this.persistSession()
      return result
    } finally {
      this.tradeController = null
    }
  }

  async scanTradeTopSlots({ league, count = 3, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    if (preferences && typeof preferences === 'object') {
      const mergedRetained = preferences.retainedModsBySlot !== undefined
        ? {
            ...(this.session.preferences?.retainedModsBySlot || {}),
            ...sanitizeRetainedModsBySlot(preferences.retainedModsBySlot)
          }
        : (this.session.preferences?.retainedModsBySlot || {})
      this.session.preferences = this.sanitizePreferences({
        ...this.session.preferences,
        ...preferences,
        retainedModsBySlot: mergedRetained
      })
      this.updateCharacterProfileFromSession(this.session)
    }
    this.cancelTradeScan()
    this.tradeController = new AbortController()
    try {
      await this.syncLuaRulePatchesIfNeeded({ signal: this.tradeController.signal })
      const results = await this.tradeAdvisor.scanTopSlots({
        runtime: this.runtime,
        session: this.session,
        league: league || this.session.league,
        count,
        signal: this.tradeController.signal,
        onProgress: info => this.emitProgress(info)
      })
      Object.assign(this.session.tradeResultsBySlot, results)
      await this.persistSession()
      return results
    } finally {
      this.tradeController = null
    }
  }

  async scanWatchersEyeCombo({ comboId, statIds = [], label = '', league, maxCandidates = 12, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    if (preferences && typeof preferences === 'object') {
      this.session.preferences = this.sanitizePreferences({
        ...this.session.preferences,
        ...preferences
      })
      this.updateCharacterProfileFromSession(this.session)
    }
    this.cancelTradeScan()
    this.tradeController = new AbortController()
    try {
      await this.syncLuaRulePatchesIfNeeded({ signal: this.tradeController.signal })
      const result = await this.tradeAdvisor.scanWatchersEyeListings({
        runtime: this.runtime,
        session: this.session,
        comboId,
        statIds,
        label,
        league: league || this.session.league,
        maxCandidates,
        signal: this.tradeController.signal,
        onProgress: info => this.emitProgress(info)
      })
      if (!this.session.watchersEyeResultsByCombo || typeof this.session.watchersEyeResultsByCombo !== 'object') {
        this.session.watchersEyeResultsByCombo = {}
      }
      if (comboId) {
        this.session.watchersEyeResultsByCombo[comboId] = result
      }
      await this.persistSession()
      return result
    } finally {
      this.tradeController = null
    }
  }

  async resolveWatchersEyeTradeUrl({ statIds = [], league = '', preferences = null } = {}) {
    const mergedPrefs = preferences && typeof preferences === 'object'
      ? this.sanitizePreferences({ ...(this.session?.preferences || {}), ...preferences })
      : (this.session?.preferences || createDefaultAdvisorPreferences())
    return await this.tradeAdvisor.resolveWatchersEyeSearchUrl({
      statIds,
      league: league || this.session?.league || '',
      preferences: mergedPrefs
    })
  }

  async resolveReferenceTradeUrl({ queryPayload = null, directUrl = '', league = '' } = {}) {
    return await this.tradeAdvisor.resolveReferenceTradeSearchUrl({
      queryPayload,
      directUrl,
      league: league || this.session?.league || ''
    })
  }

  cancelAnalysis() {
    if (this.analyzeController) {
      this.analyzeController.abort()
      this.analyzeController = null
    }
  }

  cancelTradeScan() {
    if (this.tradeController) {
      this.tradeController.abort()
      this.tradeController = null
    }
  }

  async travelToHideout(input = {}) {
    return await this.tradeAdvisor.travelToHideout(input)
  }

  async simulateBundle({ patches = [], includeCode = true } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    if (!Array.isArray(patches) || patches.length === 0) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '请至少勾选 1 条提升方案进行组合试算')
    }

    await this.syncLuaRulePatchesIfNeeded()
    const ev = await this.runtime.call('evaluatePatches', {
      xml: this.session.effectiveXml,
      configOverrides: this.session.smartConfig.configOverrides,
      activateUtilityFlasks: this.session.smartConfig.activateUtilityFlasks,
      mainSocketGroup: this.session.snapshot.summary.mainSocketGroup,
      mainActiveSkill: this.session.snapshot.summary.mainActiveSkill,
      skillOverrides: this.session.skillOverrides || [],
      ...(Array.isArray(this.session.fullDpsGroupIndices) ? { fullDpsGroupIndices: this.session.fullDpsGroupIndices } : {}),
      minionConfig: this.toLuaMinionConfig(this.session.minionConfig, this.session.mercenaryConfig),
      mercenaryConfig: this.session.mercenaryConfig?.enabled ? toLuaMercenaryConfig(this.session.mercenaryConfig) : null,
      patches,
      includeXml: Boolean(includeCode)
    })

    const constraints = evaluateConstraints({
      before: ev.before,
      after: ev.after,
      delta: ev.delta,
      isReferenceReplacement: true,
      options: { resistanceProfile: this.session.diagnostics?.resistanceProfile },
      preferences: this.session.preferences
    })

    return {
      before: ev.before,
      after: ev.after,
      delta: ev.delta,
      constraints,
      code: includeCode && ev.patchedXml ? encodePobCode(ev.patchedXml) : ''
    }
  }

  getAiConfig() {
    return this.aiExplainer.getPublicConfig()
  }

  saveAiConfig(config) {
    return this.aiExplainer.saveConfig(config)
  }

  async askAi({ messages = [], mode = 'summary' } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑后再使用 AI 解读')
    }
    return await this.aiExplainer.ask({ session: this.session, messages, mode })
  }

  dispose() {
    this.cancelTradeScan()
    if (this.analyzeController) {
      this.analyzeController.abort()
      this.analyzeController = null
    }
    if (typeof this.analysisRules?.off === 'function' && this._onAnalysisRulesUpdated) {
      this.analysisRules.off('updated', this._onAnalysisRulesUpdated)
    } else if (typeof this.analysisRules?.removeListener === 'function' && this._onAnalysisRulesUpdated) {
      this.analysisRules.removeListener('updated', this._onAnalysisRulesUpdated)
    }
    this.runtime.dispose()
  }
}
