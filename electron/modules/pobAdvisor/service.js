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
  normalizeComputeMode,
  normalizeObjective,
  normalizeScenario,
  normalizeSortMode,
  parseMercenaryPobXml,
  parseMercenaryWarrantText,
  parsePriceTextToDivine,
  projectTradeResultsForSortMode,
  resolveAnimateGuardianEffects,
  resolveAnimateGuardianRawItems,
  resolveTradeSlotResultForSortMode,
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
import { annotateAsymptoticEhpDelta, applyAdvisorConstraintPatches, attachValueMetrics, evaluateConstraints } from './constraintGuard.js'
import { applyAdvisorBaselinePricePatches, CostEstimator } from './costEstimator.js'
import { applyAdvisorDiagnosticPatches, runDiagnostics } from './diagnostics.js'
import { evaluateSwapHealthImpact } from './healthModel.js'
import { pobLocalizer } from './localizer.js'
import { OnlinePobClient } from './onlineClient.js'
import {
  processAnointsStage,
  processGemsStage,
  processPassivesStage,
  processSlotWeightsStage,
  processWatchersEyeStage,
  runLocalOptimizers
} from './optimizers.js'
import { LocalPobProvider, OnlinePobProvider } from './providers.js'
import { runReferenceDiff } from './referenceDiff.js'
import { HeadlessPobRuntime, PobAdvisorError } from './runtime.js'
import { sanitizeConfigOverrides } from './sanitizer.js'
import { runSelfCraftProbe } from './selfCraftAdvisor.js'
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
    crowdsourcedPriceProvider = null,
    internationalDcRateService = null,
    stashValuationService = null,
    auth,
    userData,
    server = getServer(),
    runtime = null,
    linkFetchImpl = null,
    analysisRules = null,
    onlineClient = null,
    onlineProvider = null,
    feedbackAuth = null,
    feedbackConfig = null,
    fetchImpl = null,
    appVersion = ''
  }) {
    super()
    this.pobExport = pobExport
    this.pobLauncher = pobLauncher
    this.userData = userData
    this.server = server
    this.linkFetchImpl = linkFetchImpl
    this.analysisRules = analysisRules
    this.runtime = runtime || new HeadlessPobRuntime({
      getPobLauncherState: () => this.resolveLauncherState(),
      lutCacheDir: userData ? path.join(userData, 'pob-lut-cache') : '',
      ...(pobLauncher?.layoutOptions ? { layoutOptions: pobLauncher.layoutOptions } : {})
    })
    this.localProvider = new LocalPobProvider({ runtime: this.runtime })
    const resolvedOnlineClient = onlineClient || (feedbackAuth
      ? new OnlinePobClient({
          config: feedbackConfig || undefined,
          auth: feedbackAuth,
          fetchImpl: fetchImpl || globalThis.fetch,
          appVersion
        })
      : null)
    this.onlineClient = resolvedOnlineClient
    this.onlineProvider = onlineProvider || (resolvedOnlineClient
      ? new OnlinePobProvider({
          client: resolvedOnlineClient,
          userData,
          serverId: server?.id || 'cn'
        })
      : null)
    this.crowdsourcedPriceProvider = crowdsourcedPriceProvider || null
    this.costEstimator = new CostEstimator({
      server,
      priceCheckService,
      craftingService,
      cnPriceDbProvider,
      poeNinjaPriceProvider,
      crowdsourcedPriceProvider: this.crowdsourcedPriceProvider,
      internationalDcRateService,
      stashValuationService,
      getLeague: () => this.session?.league || ''
    })
    this.tradeAdvisor = new TradeAdvisor({
      tradeClient,
      priceCheckService,
      auth,
      server,
      costEstimator: this.costEstimator,
      crowdsourcedPriceProvider: this.crowdsourcedPriceProvider
    })
    this.aiExplainer = new AiExplainerService({ userData })
    this.session = null
    this.characterProfiles = {}
    this.profilesLoaded = false
    this.settings = {
      computeMode: null
    }
    this.settingsLoaded = false
    this.operationEpoch = 0
    this.activeTask = null
    this.recoveryPromise = null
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
    const taskId = payload?.taskId || this.activeTask?.id || ''
    if (taskId && this.activeTask && this.activeTask.id !== taskId) return
    const mode = payload?.mode || this.activeTask?.mode || ''
    const event = { timestamp: Date.now(), ...(taskId ? { taskId } : {}), ...(mode ? { mode } : {}), ...payload }
    if (this.activeTask && (!taskId || this.activeTask.id === taskId)) {
      this.activeTask.lastProgress = event
    }
    this.emit('progress', event)
  }

  emitStageResult(payload) {
    const taskId = payload?.taskId || this.activeTask?.id || ''
    if (taskId && this.activeTask && this.activeTask.id !== taskId) return
    const mode = payload?.mode || this.activeTask?.mode || ''
    this.emit('stage-result', { timestamp: Date.now(), ...(taskId ? { taskId } : {}), ...(mode ? { mode } : {}), ...payload })
  }

  emitTaskFinished(payload) {
    this.emit('task-finished', { timestamp: Date.now(), ...payload })
  }

  settingsFilePath() {
    if (!this.userData) return ''
    return path.join(this.userData, 'pob-advisor-settings.json')
  }

  async loadSettingsIfNeeded() {
    if (this.settingsLoaded) return
    const file = this.settingsFilePath()
    if (!file) {
      this.settingsLoaded = true
      return
    }
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'))
      this.settings = {
        computeMode: normalizeComputeMode(raw?.computeMode)
      }
    } catch {
      /* settings file not yet created */
    }
    this.settingsLoaded = true
  }

  async saveSettings() {
    const file = this.settingsFilePath()
    if (!file) return
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      await fs.writeFile(temp, JSON.stringify({
        schemaVersion: 1,
        computeMode: this.settings.computeMode,
        updatedAt: new Date().toISOString()
      }), 'utf8')
      await fs.rename(temp, file)
    } catch { /* ignore settings persistence failure */ }
  }

  async inspectLocalEnvironment() {
    if (typeof this.runtime?.inspectEnvironment === 'function') {
      return await this.runtime.inspectEnvironment()
    }
    return {
      pobInstalled: true,
      pobDir: '',
      pobVersion: this.runtime?.pobVersion || '',
      pythonReady: true,
      ready: true,
      directory: ''
    }
  }

  resolveEffectiveComputeMode() {
    return normalizeComputeMode(this.settings?.computeMode) || 'local'
  }

  assertModeReadyForCompute(mode, localEnv) {
    if (mode === 'local') {
      if (!localEnv?.pobInstalled) {
        throw new PobAdvisorError(
          ADVISOR_ERROR_CODES.POB_NOT_INSTALLED,
          '尚未检测到可用的本地 Path of Building，请先在「角色导出与启动」中安装或关联目录，或手动切换至在线 PoB 模式'
        )
      }
      if (localEnv.pobDir || localEnv.directory || localEnv.charmTranslateDir) {
        pobLocalizer.attachPoeCharmDir(localEnv)
      }
      return
    }
    if (!this.onlineProvider) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.ONLINE_UNAVAILABLE,
        '在线 PoB 计算服务未就绪，请检查网络连接或切换本地模式'
      )
    }
  }

  getPublicActiveTask() {
    if (!this.activeTask) return null
    return {
      id: this.activeTask.id,
      kind: this.activeTask.kind,
      mode: this.activeTask.mode,
      label: this.activeTask.label || '',
      startedAt: this.activeTask.startedAt,
      recovered: Boolean(this.activeTask.recovered),
      lastProgress: this.activeTask.lastProgress || null
    }
  }

  beginActiveTask({ kind, mode, label = '', recovered = false } = {}) {
    if (this.activeTask) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.TASK_ALREADY_RUNNING,
        '当前已有计算任务正在进行中，请等待完成或先取消当前任务后再试'
      )
    }
    const controller = new AbortController()
    const task = {
      id: `task_${Date.now()}_${randomUUID().slice(0, 6)}`,
      kind: kind || 'analyze',
      mode: mode || 'local',
      label: String(label || ''),
      startedAt: Date.now(),
      recovered: Boolean(recovered),
      controller,
      lastProgress: null
    }
    this.activeTask = task
    if (kind === 'analyze' || kind === 'recalculate') {
      this.analyzeController = controller
    } else if (kind === 'tradeSlot' || kind === 'tradeTop' || kind === 'watchersEye') {
      this.tradeController = controller
    }
    return task
  }

  finishActiveTask(task, { success = false, cancelled = false, error = null, resultSummary = null, report = null, bundleResult = null, needsRetry = false } = {}) {
    if (this.activeTask && this.activeTask.id === task?.id) {
      this.activeTask = null
    }
    if (this.analyzeController === task?.controller) {
      this.analyzeController = null
    }
    if (this.tradeController === task?.controller) {
      this.tradeController = null
    }
    this.emitTaskFinished({
      taskId: task?.id || '',
      kind: task?.kind || '',
      mode: task?.mode || 'local',
      label: task?.label || '',
      recovered: Boolean(task?.recovered),
      success: Boolean(success),
      cancelled: Boolean(cancelled),
      needsRetry: Boolean(needsRetry),
      error: error ? { code: error.code || '', message: error.message || String(error) } : null,
      resultSummary,
      ...(report ? { report } : {}),
      ...(bundleResult ? { bundleResult } : {})
    })
  }

  async setComputeMode({ mode, cancelActive = false } = {}) {
    await this.loadSettingsIfNeeded()
    const normalized = normalizeComputeMode(mode)
    if (!normalized) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.XML_INVALID, '无效的计算模式')
    }
    const previousMode = this.resolveEffectiveComputeMode()
    const modeChanged = normalized !== previousMode || this.settings.computeMode !== normalized
    if (this.activeTask) {
      if (!cancelActive) {
        throw new PobAdvisorError(
          ADVISOR_ERROR_CODES.TASK_ALREADY_RUNNING,
          '当前有正在排队或运行中的计算任务，切换模式需先取消当前任务'
        )
      }
      this.operationEpoch += 1
      await this.cancelActiveTask()
    } else if (modeChanged) {
      this.operationEpoch += 1
    }
    this.settings.computeMode = normalized
    await this.saveSettings()
    return await this.getStatus({ checkOnline: normalized === 'online' })
  }

  async clearCurrentSession() {
    await this.loadSettingsIfNeeded()
    this.operationEpoch += 1
    if (this.activeTask) {
      await this.cancelActiveTask()
    } else if (this.onlineProvider) {
      try {
        await this.onlineProvider.clearPersistedActiveJob?.()
      } catch { /* ignore */ }
    }
    if (!this.profilesLoaded) {
      await this.restorePersistedSessionIfNeeded()
    }
    this.session = null
    await this.persistSession({ forceWriteNullSession: true })
    return {
      cleared: true,
      hasActiveSession: false,
      computeMode: this.resolveEffectiveComputeMode()
    }
  }

  async refreshOnlineStatus() {
    await this.loadSettingsIfNeeded()
    if (!this.onlineProvider) {
      return {
        mode: 'online',
        available: false,
        reachable: false,
        state: 'offline',
        reason: '在线 PoB 计算服务未配置',
        pobVersion: '',
        queue: null
      }
    }
    return await this.onlineProvider.inspectStatus()
  }

  async probeBackgroundRecovery() {
    await this.loadSettingsIfNeeded()
    if (this.onlineProvider && !this.activeTask && !this.recoveryPromise) {
      await this.recoverPersistedOnlineJobIfNeeded()
    }
    return this.getPublicActiveTask()
  }

  async recoverPersistedOnlineJobIfNeeded() {
    await this.loadSettingsIfNeeded()
    if (!this.onlineProvider || this.activeTask || this.recoveryPromise) return
    if (this.resolveEffectiveComputeMode() !== 'online') return
    let saved = null
    try {
      saved = await this.onlineProvider.readPersistedActiveJob()
    } catch {
      return
    }
    if (!saved?.jobId || !saved?.jobToken) return
    if (this.activeTask || this.recoveryPromise) return
    if (this.resolveEffectiveComputeMode() !== 'online') return
    const recoveryEpoch = this.operationEpoch
    this.recoveryPromise = (async () => {
      try {
        let probe
        try {
          probe = await this.onlineProvider.client.getJob(saved.jobId, saved.jobToken)
        } catch (err) {
          const st = Number(err?.details?.status || 0)
          if (st === 404 || st === 403 || st === 410) {
            await this.onlineProvider.clearPersistedActiveJob(saved.jobId)
          }
          return
        }
        if (recoveryEpoch !== this.operationEpoch || this.resolveEffectiveComputeMode() !== 'online') return
        if (!probe || ['cancelled', 'expired', 'failed'].includes(probe.status)) {
          await this.onlineProvider.clearPersistedActiveJob(saved.jobId)
          return
        }
        const taskKind = saved.taskKind || (saved.jobType === 'full_analysis' ? 'analyze' : 'online')
        const ctx = saved.context || null

        // Multi-step client-orchestrated jobs (trade/watchersEye/reference) cannot re-enter mid-loop after restart;
        // release server queue slot cleanly instead of triggering deliver-and-delete and discarding the result.
        const isRecoverableFull = saved.jobType === 'full_analysis' && Boolean(ctx?.effectiveXml)
        const isRecoverableBundle = saved.jobType === 'evaluate_patches' && ctx?.kind === 'bundle'
        if (!isRecoverableFull && !isRecoverableBundle) {
          if (['queued', 'running'].includes(probe.status)) {
            try {
              await this.onlineProvider.client.cancelJob(saved.jobId, saved.jobToken, { timeoutMs: 2500 })
            } catch { /* best-effort release */ }
          }
          await this.onlineProvider.clearPersistedActiveJob(saved.jobId)
          if (recoveryEpoch !== this.operationEpoch || this.resolveEffectiveComputeMode() !== 'online') return
          this.emitTaskFinished({
            taskId: `recovered_${saved.jobId}`,
            kind: taskKind,
            mode: 'online',
            label: ctx?.sourceLabel || '上次在线试算',
            recovered: true,
            success: false,
            cancelled: false,
            needsRetry: true,
            error: {
              code: 'INTERRUPTED_BY_RESTART',
              message: '上次在线市集/参考试算因客户端异常重启已中断并释放队列，请重新发起'
            }
          })
          return
        }

        if (recoveryEpoch !== this.operationEpoch || this.activeTask || this.resolveEffectiveComputeMode() !== 'online') {
          return
        }
        const task = this.beginActiveTask({
          kind: taskKind,
          mode: 'online',
          label: ctx?.sourceLabel || (isRecoverableBundle ? '恢复中的组合试算' : '恢复中的在线任务'),
          recovered: true
        })
        try {
          if (isRecoverableFull) {
            const report = await this.finishOnlineFullAnalysisFromAttach({
              attachPromise: this.onlineProvider.attachAndWaitForJob({
                jobId: saved.jobId,
                jobToken: saved.jobToken,
                jobType: saved.jobType,
                taskKind,
                initialJob: probe,
                recovered: true,
                persistContext: ctx,
                onProgress: info => this.emitProgress({ ...info, taskId: task.id }),
                onStageResult: stageEvent => this.handleOnlinePartialStage(stageEvent, ctx, null, {
                  taskId: task.id,
                  taskEpoch: recoveryEpoch,
                  signal: task.controller.signal
                }),
                signal: task.controller.signal
              }),
              ctx,
              taskEpoch: recoveryEpoch,
              taskId: task.id,
              signal: task.controller.signal
            })
            if (recoveryEpoch !== this.operationEpoch || task.controller.signal.aborted) {
              throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '任务已取消')
            }
            this.finishActiveTask(task, {
              success: true,
              resultSummary: ctx.sourceLabel || '在线构筑分析已完成',
              report
            })
          } else {
            await this.restorePersistedSessionIfNeeded()
            const finalPayload = await this.onlineProvider.attachAndWaitForJob({
              jobId: saved.jobId,
              jobToken: saved.jobToken,
              jobType: saved.jobType,
              taskKind: 'bundle',
              initialJob: probe,
              recovered: true,
              persistContext: ctx,
              onProgress: info => this.emitProgress({ ...info, taskId: task.id }),
              signal: task.controller.signal
            })
            if (recoveryEpoch !== this.operationEpoch || task.controller.signal.aborted) {
              throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '任务已取消')
            }
            const ev = finalPayload?.result || {}
            const constraints = evaluateConstraints({
              before: ev.before,
              after: ev.after,
              delta: ev.delta,
              isReferenceReplacement: true,
              options: {
                resistanceProfile: this.session?.diagnostics?.resistanceProfile,
                snapshot: this.session?.snapshot
              },
              preferences: this.session?.preferences || createDefaultAdvisorPreferences()
            })
            const bundleSwapHealthImpact = (this.session?.snapshot && ev.before && ev.after)
              ? evaluateSwapHealthImpact(this.session.snapshot, ev.before, ev.after, ev.delta, {
                  scenario: this.session?.preferences?.scenario || 'pinnacle',
                  mercenaryConfig: this.session?.mercenaryConfig || null
                })
              : null
            const bundleResult = {
              recovered: true,
              itemTitles: Array.isArray(ctx?.itemTitles) ? ctx.itemTitles : [],
              patchCount: Number(ctx?.patchCount) || 0,
              before: ev.before,
              after: ev.after,
              delta: ev.delta,
              constraints,
              ...(bundleSwapHealthImpact ? { swapHealthImpact: bundleSwapHealthImpact } : {}),
              code: ctx?.includeCode && ev.patchedXml ? encodePobCode(ev.patchedXml) : ''
            }
            this.finishActiveTask(task, {
              success: true,
              resultSummary: '已恢复的在线组合试算已完成',
              bundleResult
            })
          }
        } catch (err) {
          const cancelled = err?.code === ADVISOR_ERROR_CODES.CANCELLED || task.controller.signal.aborted || recoveryEpoch !== this.operationEpoch
          this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : err })
        }
      } catch {
        // 防御性捕获：避免后台恢复链路异常冒泡为主进程未捕获 Promise 拒绝
      } finally {
        this.recoveryPromise = null
      }
    })()
  }

  async resolveLauncherState() {
    // Pure read-only: NEVER call pobLauncher.getState() here, as getState() toggles
    // busy=true/false and emits state-changed events that cause PobLauncherPanel to flicker.
    if (typeof this.pobLauncher?.load === 'function' && !this.pobLauncher.loaded) {
      try {
        await this.pobLauncher.load()
      } catch { /* ignore read-only load failure */ }
    }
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

  parseSkillGroupsFromXml(xml) {
    if (typeof xml !== 'string' || !xml.includes('<Skill')) return null
    const skillsBlockMatch = xml.match(/<Skills\b[^>]*>([\s\S]*?)<\/Skills>/i)
    const skillsXml = skillsBlockMatch ? skillsBlockMatch[1] : xml
    const activeSetMatch = xml.match(/<Skills\b[^>]*\bactiveSkillSet="(\d+)"/i)
    let targetBlock = skillsXml
    if (skillsXml.includes('<SkillSet')) {
      const sets = [...skillsXml.matchAll(/<SkillSet\b([^>]*)(?:\/>|>([\s\S]*?)<\/SkillSet>)/gi)]
      if (sets.length > 0) {
        const wantedId = activeSetMatch ? activeSetMatch[1] : '1'
        const matchedSet = sets.find(m => new RegExp(`\\bid=(?:"${wantedId}"|'${wantedId}')`).test(m[1])) || sets[0]
        targetBlock = matchedSet[2] || ''
      }
    }
    const readAttr = (attrs, name) => {
      const m = attrs.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i'))
      return m ? (m[1] ?? m[2] ?? '') : ''
    }
    const groups = []
    let groupIndex = 0
    for (const skillMatch of targetBlock.matchAll(/<Skill\b([^>]*)(?:\/>|>([\s\S]*?)<\/Skill>)/gi)) {
      groupIndex += 1
      const attrs = skillMatch[1] || ''
      const inner = skillMatch[2] || ''
      const enabled = readAttr(attrs, 'enabled').toLowerCase() !== 'false'
      const slot = readAttr(attrs, 'slot')
      const label = readAttr(attrs, 'label')
      const mainActiveSkill = Math.floor(Number(readAttr(attrs, 'mainActiveSkill'))) || 1
      const gems = []
      const activeSkills = []
      let gemIndex = 0
      for (const gemMatch of inner.matchAll(/<Gem\b([^>]*)\/?>/gi)) {
        gemIndex += 1
        const gAttrs = gemMatch[1] || ''
        const name = readAttr(gAttrs, 'nameSpec') || readAttr(gAttrs, 'skillId')
        const gemEnabled = readAttr(gAttrs, 'enabled').toLowerCase() !== 'false'
        const skillId = readAttr(gAttrs, 'skillId')
        const isSupport = /Support$/i.test(name) || /^Support/i.test(skillId)
        gems.push({ gemIndex, name, enabled: gemEnabled, isSupport })
        if (!isSupport && name) {
          activeSkills.push({ index: activeSkills.length + 1, name })
        }
      }
      const primaryActive = activeSkills[mainActiveSkill - 1]?.name || activeSkills[0]?.name || ''
      groups.push({
        index: groupIndex,
        enabled,
        slot,
        label,
        mainActiveSkill,
        activeSkillName: primaryActive,
        displayName: primaryActive || label,
        activeSkills,
        gems
      })
    }
    const buildTagMatch = xml.match(/<Build\b([^>]*)>/i)
    const xmlMainSocketGroup = buildTagMatch ? Math.floor(Number(readAttr(buildTagMatch[1] || '', 'mainSocketGroup'))) : 0
    const mainGroupObj = xmlMainSocketGroup >= 1
      ? groups.find(g => Number(g.index) === xmlMainSocketGroup)
      : null
    const summary = mainGroupObj
      ? {
          mainSocketGroup: mainGroupObj.index,
          mainActiveSkill: mainGroupObj.mainActiveSkill || 1,
          mainSkillName: mainGroupObj.activeSkillName || ''
        }
      : null
    return groups.length ? { skills: groups, ...(summary ? { summary } : {}) } : null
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
    if (Number.isFinite(Number(profile.manualMainSkillPart)) && Number(profile.manualMainSkillPart) >= 1) return true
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
      manualMainSkillPart: session.manualMainSkillPart !== undefined
        ? session.manualMainSkillPart
        : (existing.manualMainSkillPart ?? null),
      manualMainSkillPartSkill: session.manualMainSkillPart !== undefined
        ? (session.manualMainSkillPart ? (session.manualMainSkillPartSkill || null) : null)
        : (existing.manualMainSkillPartSkill ?? null),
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

  async persistSession({ forceWriteNullSession = false } = {}) {
    const file = this.sessionFilePath()
    if (!file || (!forceWriteNullSession && !this.session && !Object.keys(this.characterProfiles).length)) return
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
          // attribute-sufficiency rules, health score, healthModel, and findings are always up to date.
          if (restored.snapshot && typeof restored.snapshot === 'object') {
            restored.diagnostics = runDiagnostics(restored.snapshot, {
              mercenaryConfig: restored.mercenaryConfig || null,
              scenario: restored.preferences?.scenario || 'pinnacle'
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
            const hydrateByModeMap = (mapObj) => {
              if (!mapObj || typeof mapObj !== 'object') return mapObj
              const out = {}
              for (const [mKey, list] of Object.entries(mapObj)) {
                out[mKey] = Array.isArray(list) ? list.map(hydrateCard) : list
              }
              return out
            }
            return {
              ...bucket,
              dcRate: bucketDcRate,
              recommended: Array.isArray(bucket.recommended) ? bucket.recommended.map(hydrateCard) : bucket.recommended,
              intercepted: Array.isArray(bucket.intercepted) ? bucket.intercepted.map(hydrateCard) : bucket.intercepted,
              ...(bucket.recommendedBySortMode ? { recommendedBySortMode: hydrateByModeMap(bucket.recommendedBySortMode) } : {}),
              ...(bucket.interceptedBySortMode ? { interceptedBySortMode: hydrateByModeMap(bucket.interceptedBySortMode) } : {})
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

  async getStatus({ checkOnline = true } = {}) {
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    if (env.pobInstalled && (env.pobDir || env.directory || env.charmTranslateDir)) {
      pobLocalizer.attachPoeCharmDir(env)
    }
    await this.restorePersistedSessionIfNeeded()
    const localBuilds = env.pobInstalled ? await listLocalBuilds(env) : []
    const aiConfig = await this.aiExplainer.getPublicConfig()
    const effectiveMode = this.resolveEffectiveComputeMode()
    const online = checkOnline && this.onlineProvider
      ? await this.onlineProvider.inspectStatus()
      : (this.onlineProvider?.lastServiceStatus || null)

    if (this.onlineProvider && !this.activeTask && !this.recoveryPromise && effectiveMode === 'online') {
      void this.recoverPersistedOnlineJobIfNeeded().catch(() => {})
    }

    return {
      ...env,
      localBuilds,
      aiConfig,
      computeMode: effectiveMode,
      savedComputeMode: this.settings.computeMode,
      recommendedComputeMode: env.pobInstalled ? 'local' : 'online',
      online,
      activeTask: this.getPublicActiveTask(),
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
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, '请粘贴游戏内佣兵凭证文本、佣兵技能清单，或佣兵 PoB 构筑码 / pobb.in 链接')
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
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, '未能识别该佣兵构筑内容，请确认文本或 PoB 链接完整有效')
    }
    return {
      kind: 'pob',
      mercenaryConfig: parsed
    }
  }

  isTaskStale(taskEpoch, signal = null, taskId = '') {
    return Boolean(
      signal?.aborted ||
      (taskEpoch != null && taskEpoch !== this.operationEpoch) ||
      (taskId && this.activeTask?.id !== taskId)
    )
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
    mainSkillPart = null,
    mainSkillPartBinding = null,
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
    taskEpoch = this.operationEpoch,
    taskId = '',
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
    // First load to inspect skills/flasks/mods for Smart Config & Vaal aura check.
    // Do NOT apply a saved-profile mainSkillPart before verifying main skill identity (skill name + socketGroup + parts range).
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
    // Validate mainSkillPart against the resolved main skill identity & valid parts range:
    // - Saved profile part MUST match skillName AND socketGroup (and mainActiveSkill when known) so switching builds/skills never bleeds parts.
    // - Out-of-bounds part (> parts.length or < 1) falls back cleanly to null (PoB default), never clamping to last part.
    const resolvedSkillName = (() => {
      const grp = (initialSnapshotRaw.skills || []).find(g => Number(g?.index) === Number(resolvedMainGroup))
      const sub = grp && resolvedMainActiveSkill
        ? (grp.activeSkills || []).find(s => Number(s?.index) === Number(resolvedMainActiveSkill))
        : null
      return String(sub?.name || grp?.activeSkillName || initialSnapshotRaw.summary?.mainSkillName || '').trim()
    })()
    const isSameGroupAsInitial = Number(resolvedMainGroup) === Number(initialSnapshotRaw.summary?.mainSocketGroup) &&
      Number(resolvedMainActiveSkill || 1) === Number(initialSnapshotRaw.summary?.mainActiveSkill || 1)
    const initialPartsCount = isSameGroupAsInitial && Array.isArray(initialSnapshotRaw.summary?.mainSkillParts)
      ? initialSnapshotRaw.summary.mainSkillParts.length
      : null

    let resolvedMainSkillPart = null
    if (Number.isInteger(Number(mainSkillPart)) && Number(mainSkillPart) >= 1) {
      const candidatePart = Math.floor(Number(mainSkillPart))
      let bindingMatches = true
      if (mainSkillPartBinding && typeof mainSkillPartBinding === 'object') {
        const boundName = String(mainSkillPartBinding.skillName || '').trim().toLowerCase()
        const boundGroup = Number(mainSkillPartBinding.mainSocketGroup)
        const boundActive = Number(mainSkillPartBinding.mainActiveSkill)
        if (!boundName || !resolvedSkillName || boundName !== resolvedSkillName.toLowerCase()) {
          bindingMatches = false
        }
        if (Number.isFinite(boundGroup) && boundGroup >= 1 && Number(resolvedMainGroup) !== boundGroup) {
          bindingMatches = false
        }
        if (Number.isFinite(boundActive) && boundActive >= 1 && Number(resolvedMainActiveSkill || 1) !== boundActive) {
          bindingMatches = false
        }
      }
      const rangeMatches = initialPartsCount === null || (initialPartsCount > 1 && candidatePart <= initialPartsCount)
      if (bindingMatches && rangeMatches) {
        resolvedMainSkillPart = candidatePart
      }
    }
    let snapshotRaw = await this.runtime.call('loadBuildXml', {
      xml: effectiveXml,
      configOverrides: smartConfig.configOverrides,
      activateUtilityFlasks: smartConfig.activateUtilityFlasks,
      mainSocketGroup: resolvedMainGroup,
      mainActiveSkill: resolvedMainActiveSkill,
      ...(resolvedMainSkillPart ? { mainSkillPart: resolvedMainSkillPart } : {}),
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
          ...(resolvedMainSkillPart ? { mainSkillPart: resolvedMainSkillPart } : {}),
          skillOverrides: effectiveSkillOverrides,
          minionConfig: luaMinionConfig,
          mercenaryConfig: luaMercenaryConfig,
          ...(resolvedFullDpsIndices !== null ? { fullDpsGroupIndices: resolvedFullDpsIndices } : {})
        }, { signal })
      }
    }

    // Confirm resolvedMainSkillPart is actually valid for the final loaded main skill (e.g. if mainSocketGroup changed from initial probe)
    const finalPartsCount = Array.isArray(snapshotRaw.summary?.mainSkillParts) ? snapshotRaw.summary.mainSkillParts.length : 0
    const validatedManualMainSkillPart = (resolvedMainSkillPart && finalPartsCount > 1 && resolvedMainSkillPart <= finalPartsCount)
      ? resolvedMainSkillPart
      : null
    const validatedManualMainSkillPartSkill = validatedManualMainSkillPart
      ? {
          skillName: String(snapshotRaw.summary?.mainSkillName || resolvedSkillName || '').trim(),
          mainSocketGroup: Number(snapshotRaw.summary?.mainSocketGroup || resolvedMainGroup) || 1,
          mainActiveSkill: Number(snapshotRaw.summary?.mainActiveSkill || resolvedMainActiveSkill || 1) || 1
        }
      : null

    const snapshot = pobLocalizer.localizeSnapshot(snapshotRaw)
    const toggleableSkills = this.extractToggleableSkills(snapshot)
    const diagnostics = runDiagnostics(snapshot, {
      mercenaryConfig: normalizedMercenaryConfig,
      scenario: preferences?.scenario || 'pinnacle'
    })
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
          ...(validatedManualMainSkillPart ? { mainSkillPart: validatedManualMainSkillPart } : {}),
          skillOverrides: effectiveSkillOverrides,
          fullDpsGroupIndices: resolvedFullDpsIndices,
          minionConfig: luaMinionConfig,
          mercenaryConfig: luaMercenaryConfig,
          preferences,
          resistanceProfile: diagnostics.resistanceProfile,
          server: this.server,
          league,
          costEstimator: this.costEstimator,
          signal,
          onProgress: info => this.emitProgress(info)
        })
      : null

    if (this.isTaskStale(taskEpoch, signal, taskId)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
    }

    this.session = {
      id: `session_${Date.now()}`,
      analyzedAt: new Date().toISOString(),
      computeMode: 'local',
      lockedPobVersion: this.runtime?.pobVersion || '',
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
      manualMainSkillPart: validatedManualMainSkillPart,
      manualMainSkillPartSkill: validatedManualMainSkillPartSkill,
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
    this.emitProgress({ mode: 'local', phase: 'done', percent: 100, message: 'PoB 构筑分析完成' })
    return this.buildPublicSessionPayload()
  }

  createOnlineStageAccumulator(ctx) {
    return {
      snapshot: null,
      smartConfig: null,
      effectiveSkillOverrides: Array.isArray(ctx.skillOverrides) ? ctx.skillOverrides : [],
      resolvedFullDpsIndices: ctx.fullDpsGroupIndices ?? null,
      normalizedMinionConfig: this.sanitizeMinionConfig(ctx.minionConfig),
      xmlHasSpectres: false,
      toggleableSkills: [],
      diagnostics: null,
      guardOptions: {},
      localOptimizations: {
        gems: [],
        anoints: { currentAnoint: null, items: [] },
        passives: {
          items: [],
          weakNodes: [],
          bestNextNodes: [],
          remainingLevelUpPoints: null,
          masterySwaps: [],
          treeMap: null
        },
        selfCrafts: [],
        selfCraftBySlot: {},
        slotWeights: [],
        jewelSlotWeights: [],
        watchersEye: null
      },
      processedStages: new Set()
    }
  }

  async ingestOnlineStages(acc, stagesObj, ctx) {
    if (!stagesObj || typeof stagesObj !== 'object') return false
    let changed = false
    const preferences = ctx.preferences || createDefaultAdvisorPreferences()
    const league = ctx.league || ''

    if (stagesObj.load && !acc.processedStages.has('load')) {
      const loadStage = stagesObj.load
      const snapshotRaw = loadStage.snapshot || loadStage
      const snapshot = pobLocalizer.localizeSnapshot(snapshotRaw)
      const diagnostics = runDiagnostics(snapshot, {
        mercenaryConfig: ctx.mercenaryConfig || null,
        scenario: preferences?.scenario || 'pinnacle'
      })
      acc.snapshot = snapshot
      acc.diagnostics = diagnostics
      acc.guardOptions = {
        ...(diagnostics?.resistanceProfile ? { resistanceProfile: diagnostics.resistanceProfile } : {}),
        ...(snapshot ? { snapshot } : {})
      }
      acc.toggleableSkills = this.extractToggleableSkills(snapshot)
      acc.smartConfig = loadStage.smartConfig || inferSmartConfig(snapshotRaw, {
        scenario: preferences.scenario,
        hasSavedConfig: Boolean(ctx.hasSavedConfig),
        userOverrides: ctx.configOverrides || {}
      })
      if (Array.isArray(loadStage.effectiveSkillOverrides)) {
        acc.effectiveSkillOverrides = loadStage.effectiveSkillOverrides
      }
      acc.xmlHasSpectres = Array.isArray(snapshotRaw?.spectreList) && snapshotRaw.spectreList.length > 0
      if (!ctx.hasCustomMinionConfig && !acc.normalizedMinionConfig.spectres.length && acc.xmlHasSpectres) {
        acc.normalizedMinionConfig.spectres = [...snapshotRaw.spectreList]
      }
      acc.processedStages.add('load')
      changed = true
    }

    if (stagesObj.gems && !acc.processedStages.has('gems')) {
      acc.localOptimizations.gems = processGemsStage(stagesObj.gems, preferences, {
        guardOptions: acc.guardOptions,
        estimator: this.costEstimator,
        league,
        snapshot: acc.snapshot
      })
      acc.processedStages.add('gems')
      changed = true
    }

    if (stagesObj.anoints && !acc.processedStages.has('anoints')) {
      acc.localOptimizations.anoints = processAnointsStage(stagesObj.anoints, preferences, {
        guardOptions: acc.guardOptions,
        estimator: this.costEstimator,
        league,
        snapshot: acc.snapshot
      })
      acc.processedStages.add('anoints')
      changed = true
    }

    if (stagesObj.passives && !acc.processedStages.has('passives')) {
      acc.localOptimizations.passives = processPassivesStage(stagesObj.passives, acc.snapshot, preferences, {
        guardOptions: acc.guardOptions,
        estimator: this.costEstimator,
        league
      })
      acc.processedStages.add('passives')
      changed = true
    }

    if (stagesObj.slot_weights && !acc.processedStages.has('slot_weights')) {
      const slotRes = await processSlotWeightsStage(stagesObj.slot_weights, acc.snapshot, {
        serverId: this.server?.id || ''
      })
      acc.localOptimizations.slotWeights = slotRes.slotWeights
      acc.localOptimizations.jewelSlotWeights = slotRes.jewelSlotWeights
      acc.processedStages.add('slot_weights')
      changed = true
    }

    if (stagesObj.watchers_eye !== undefined && !acc.processedStages.has('watchers_eye')) {
      if (stagesObj.watchers_eye) {
        acc.localOptimizations.watchersEye = await processWatchersEyeStage(stagesObj.watchers_eye, {
          server: this.server,
          serverId: this.server?.id || '',
          league,
          preferences,
          resistanceProfile: acc.diagnostics?.resistanceProfile || null,
          snapshot: acc.snapshot || null
        })
      } else {
        acc.localOptimizations.watchersEye = null
      }
      acc.processedStages.add('watchers_eye')
      changed = true
    }

    return changed
  }

  buildPartialSessionPreview(acc, ctx, { lockedPobVersion = '' } = {}) {
    if (!acc.snapshot || !acc.diagnostics) return null
    const draftSession = {
      id: `partial_${Date.now()}`,
      analyzedAt: new Date().toISOString(),
      computeMode: 'online',
      lockedPobVersion,
      partial: true,
      completedStages: [...acc.processedStages],
      restoredFromCache: false,
      preservedUserConfig: Boolean(ctx.preservedUserConfig),
      sourceLabel: ctx.sourceLabel || '',
      profileKey: ctx.profileKey || '',
      sourceWarnings: ctx.sourceWarnings || [],
      league: ctx.league || '',
      hasSavedConfig: Boolean(ctx.hasSavedConfig),
      referenceXml: ctx.referenceXml || '',
      preferences: ctx.preferences || createDefaultAdvisorPreferences(),
      userConfigOverrides: { ...(ctx.configOverrides || {}) },
      skillOverrides: acc.effectiveSkillOverrides || [],
      fullDpsGroupIndices: acc.resolvedFullDpsIndices ?? null,
      minionConfig: acc.normalizedMinionConfig || this.sanitizeMinionConfig(),
      hasCustomMinionConfig: Boolean(ctx.hasCustomMinionConfig),
      mercenaryConfig: ctx.mercenaryConfig || createEmptyMercenaryConfig(),
      hasCustomMercenaryConfig: Boolean(ctx.hasCustomMercenaryConfig),
      detectedMercenarySource: ctx.detectedMercenarySource || null,
      smartConfig: acc.smartConfig || { configOverrides: {}, activateUtilityFlasks: true, assumptions: [] },
      snapshot: acc.snapshot,
      toggleableSkills: acc.toggleableSkills || [],
      diagnostics: acc.diagnostics,
      localOptimizations: {
        ...acc.localOptimizations,
        anoints: { ...(acc.localOptimizations.anoints || {}) },
        passives: { ...(acc.localOptimizations.passives || {}) }
      },
      referenceDiff: null,
      tradeResultsBySlot: {},
      watchersEyeResultsByCombo: {}
    }
    const profileKey = this.resolveProfileKey(draftSession)
    const overview = this.buildOverviewList(draftSession)
    return {
      sessionId: draftSession.id,
      analyzedAt: draftSession.analyzedAt,
      computeMode: 'online',
      lockedPobVersion,
      partial: true,
      completedStages: [...acc.processedStages],
      restoredFromCache: false,
      preservedUserConfig: draftSession.preservedUserConfig,
      hasCustomCombatConfig: Boolean(profileKey && this.hasSavedCharacterProfile(this.characterProfiles[profileKey])),
      customCombatOverrideCount: 0,
      sourceLabel: draftSession.sourceLabel,
      sourceWarnings: draftSession.sourceWarnings,
      league: draftSession.league,
      hasSavedConfig: draftSession.hasSavedConfig,
      hasReferenceBuild: Boolean(draftSession.referenceXml),
      preferences: draftSession.preferences,
      assumptions: draftSession.smartConfig.assumptions || [],
      toggleableSkills: draftSession.toggleableSkills,
      fullDpsGroupIndices: Array.isArray(draftSession.fullDpsGroupIndices) ? draftSession.fullDpsGroupIndices : null,
      minionConfig: draftSession.minionConfig,
      mercenaryConfig: draftSession.mercenaryConfig,
      detectedMercenarySource: draftSession.detectedMercenarySource,
      snapshot: draftSession.snapshot,
      diagnostics: draftSession.diagnostics,
      overview,
      localOptimizations: draftSession.localOptimizations,
      referenceDiff: null,
      tradeResultsBySlot: {},
      watchersEyeResultsByCombo: {}
    }
  }

  async handleOnlinePartialStage(stageEvent, ctx, acc = null, { taskId = '', taskEpoch = null, signal = null } = {}) {
    if (this.isTaskStale(taskEpoch, signal, taskId)) return
    const targetAcc = acc || (ctx._stageAcc || (ctx._stageAcc = this.createOnlineStageAccumulator(ctx)))
    const changed = await this.ingestOnlineStages(targetAcc, stageEvent?.stages, ctx)
    if (!changed) return
    if (this.isTaskStale(taskEpoch, signal, taskId)) return
    const lockedPobVersion = stageEvent?.version?.pobVersion || ''
    const partialReport = this.buildPartialSessionPreview(targetAcc, ctx, { lockedPobVersion })
    if (partialReport) {
      this.emitStageResult({
        taskId: taskId || this.activeTask?.id || '',
        mode: 'online',
        jobId: stageEvent?.jobId || '',
        completedStages: [...targetAcc.processedStages],
        partialReport
      })
    }
  }

  async finishOnlineFullAnalysisFromAttach({ attachPromise, ctx, acc = null, taskEpoch = null, taskId = '', signal }) {
    const targetAcc = acc || (ctx._stageAcc || (ctx._stageAcc = this.createOnlineStageAccumulator(ctx)))
    const finalPayload = await attachPromise
    if (this.isTaskStale(taskEpoch, signal, taskId)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
    }
    const stagesObj = finalPayload?.result?.stages || finalPayload?.stages || {}
    await this.ingestOnlineStages(targetAcc, stagesObj, ctx)
    if (this.isTaskStale(taskEpoch, signal, taskId)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
    }

    if (!targetAcc.snapshot || !targetAcc.diagnostics) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.ENGINE_UNAVAILABLE, '在线 PoB 未返回有效的构筑解析结果')
    }

    const lockedPobVersion = finalPayload?.version?.pobVersion || ''
    const preferences = ctx.preferences || createDefaultAdvisorPreferences()
    const league = ctx.league || ''
    const luaMercenaryConfig = ctx.mercenaryConfig?.enabled
      ? toLuaMercenaryConfig(ctx.mercenaryConfig)
      : null
    const luaMinionConfig = (ctx.hasCustomMinionConfig || ctx.mercenaryConfig?.enabled)
      ? this.toLuaMinionConfig(targetAcc.normalizedMinionConfig, ctx.mercenaryConfig)
      : null

    const skillPartUnsupported = Boolean(finalPayload?.skillPartUnsupportedByServer || ctx?.skillPartUnsupportedByServer)
    let onlineManualSkillPart = (ctx.manualMainSkillPart && !skillPartUnsupported)
      ? ctx.manualMainSkillPart
      : null
    if (onlineManualSkillPart && targetAcc.snapshot?.summary) {
      const snapSummary = targetAcc.snapshot.summary
      const snapParts = Array.isArray(snapSummary.mainSkillParts) ? snapSummary.mainSkillParts : null
      if (snapParts && (snapParts.length <= 1 || onlineManualSkillPart > snapParts.length)) {
        onlineManualSkillPart = null
      }
      if (onlineManualSkillPart && ctx.manualMainSkillPartBinding && typeof ctx.manualMainSkillPartBinding === 'object') {
        const boundName = String(ctx.manualMainSkillPartBinding.skillName || '').trim().toLowerCase()
        const actualName = String(snapSummary.mainSkillName || '').trim().toLowerCase()
        const boundGroup = Number(ctx.manualMainSkillPartBinding.mainSocketGroup)
        const boundActive = Number(ctx.manualMainSkillPartBinding.mainActiveSkill)
        if (
          !boundName ||
          !actualName ||
          boundName !== actualName ||
          (Number.isFinite(boundGroup) && boundGroup >= 1 && Number(snapSummary.mainSocketGroup) !== boundGroup) ||
          (Number.isFinite(boundActive) && boundActive >= 1 && Number(snapSummary.mainActiveSkill || 1) !== boundActive)
        ) {
          onlineManualSkillPart = null
        }
      }
      if (
        onlineManualSkillPart &&
        Number.isInteger(Number(snapSummary.mainSkillPart)) &&
        Number(snapSummary.mainSkillPart) >= 1 &&
        Number(snapSummary.mainSkillPart) !== onlineManualSkillPart
      ) {
        onlineManualSkillPart = null
      }
    }
    const skillPartFallbackWarning = '当前在线 PoB 服务端暂不支持技能形态切换，已自动回退默认形态完成分析'
    const baseSourceWarnings = Array.isArray(ctx.sourceWarnings) ? ctx.sourceWarnings : []
    const onlineSkillPartWarnings = (skillPartUnsupported && !baseSourceWarnings.includes(skillPartFallbackWarning))
      ? [...baseSourceWarnings, skillPartFallbackWarning]
      : baseSourceWarnings

    const followUpBuildContext = {
      xml: ctx.effectiveXml,
      configOverrides: targetAcc.smartConfig?.configOverrides || {},
      activateUtilityFlasks: targetAcc.smartConfig?.activateUtilityFlasks,
      mainSocketGroup: targetAcc.snapshot?.summary?.mainSocketGroup || null,
      mainActiveSkill: targetAcc.snapshot?.summary?.mainActiveSkill || null,
      ...(onlineManualSkillPart ? { mainSkillPart: onlineManualSkillPart } : {}),
      skillOverrides: targetAcc.effectiveSkillOverrides || [],
      ...(Array.isArray(targetAcc.resolvedFullDpsIndices) ? { fullDpsGroupIndices: targetAcc.resolvedFullDpsIndices } : {}),
      minionConfig: luaMinionConfig,
      mercenaryConfig: luaMercenaryConfig
    }

    // Optional follow-up self-craft probe on equipped non-corrupted rare items
    try {
      this.emitProgress({ mode: 'online', phase: 'selfCraft', percent: 94, message: '正在用在线 PoB 探测当前装备低成本工艺与古灵自改空间…' })
      const selfCraftResult = await runSelfCraftProbe(this.onlineProvider, {
        snapshot: targetAcc.snapshot,
        slotWeights: targetAcc.localOptimizations.slotWeights || [],
        preferences,
        resistanceProfile: targetAcc.diagnostics?.resistanceProfile || null,
        costEstimator: this.costEstimator,
        league,
        buildContext: followUpBuildContext,
        expectedPobVersion: lockedPobVersion,
        onProgress: info => this.emitProgress(info),
        signal
      })
      targetAcc.localOptimizations.selfCrafts = selfCraftResult.items || []
      targetAcc.localOptimizations.selfCraftBySlot = selfCraftResult.bySlot || {}
    } catch (err) {
      if (err?.code === ADVISOR_ERROR_CODES.CANCELLED || err?.code === ADVISOR_ERROR_CODES.ONLINE_VERSION_MISMATCH || err?.name === 'AbortError') {
        throw err
      }
    }

    // Optional reference build diff (follow-up version-locked online jobs)
    let referenceDiff = null
    if (ctx.referenceXml) {
      referenceDiff = await runReferenceDiff(this.onlineProvider, {
        currentXml: ctx.effectiveXml,
        currentSnapshot: targetAcc.snapshot,
        referenceXml: ctx.referenceXml,
        configOverrides: targetAcc.smartConfig?.configOverrides || {},
        activateUtilityFlasks: targetAcc.smartConfig?.activateUtilityFlasks,
        mainSocketGroup: targetAcc.snapshot.summary.mainSocketGroup,
        mainActiveSkill: targetAcc.snapshot.summary.mainActiveSkill,
        ...(onlineManualSkillPart ? { mainSkillPart: onlineManualSkillPart } : {}),
        skillOverrides: targetAcc.effectiveSkillOverrides || [],
        fullDpsGroupIndices: targetAcc.resolvedFullDpsIndices ?? null,
        minionConfig: luaMinionConfig,
        mercenaryConfig: luaMercenaryConfig,
        preferences,
        resistanceProfile: targetAcc.diagnostics?.resistanceProfile || null,
        server: this.server,
        league,
        costEstimator: this.costEstimator,
        expectedPobVersion: lockedPobVersion,
        signal,
        onProgress: info => this.emitProgress(info)
      })
    }

    if (this.isTaskStale(taskEpoch, signal, taskId)) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
    }

    this.session = {
      id: `session_${Date.now()}`,
      analyzedAt: new Date().toISOString(),
      computeMode: 'online',
      lockedPobVersion,
      restoredFromCache: false,
      preservedUserConfig: Boolean(ctx.preservedUserConfig),
      sourceLabel: ctx.sourceLabel || '',
      profileKey: ctx.profileKey || '',
      sourceWarnings: onlineSkillPartWarnings,
      league,
      effectiveXml: ctx.effectiveXml,
      referenceXml: ctx.referenceXml || '',
      hasSavedConfig: Boolean(ctx.hasSavedConfig),
      preferences,
      userConfigOverrides: { ...(ctx.configOverrides || {}) },
      skillOverrides: targetAcc.effectiveSkillOverrides || [],
      fullDpsGroupIndices: targetAcc.resolvedFullDpsIndices ?? null,
      minionConfig: targetAcc.normalizedMinionConfig,
      hasCustomMinionConfig: Boolean(ctx.hasCustomMinionConfig),
      mercenaryConfig: ctx.mercenaryConfig || null,
      hasCustomMercenaryConfig: Boolean(ctx.hasCustomMercenaryConfig),
      detectedMercenarySource: ctx.detectedMercenarySource || null,
      xmlHasSpectres: Boolean(targetAcc.xmlHasSpectres),
      manualMainSkillName: ctx.manualMainSkillName || '',
      manualMainSkillPart: onlineManualSkillPart,
      manualMainSkillPartSkill: onlineManualSkillPart
        ? {
            skillName: String(targetAcc.snapshot?.summary?.mainSkillName || '').trim(),
            mainSocketGroup: Number(targetAcc.snapshot?.summary?.mainSocketGroup) || 1,
            mainActiveSkill: Number(targetAcc.snapshot?.summary?.mainActiveSkill) || 1
          }
        : null,
      smartConfig: targetAcc.smartConfig,
      snapshot: targetAcc.snapshot,
      toggleableSkills: targetAcc.toggleableSkills,
      diagnostics: targetAcc.diagnostics,
      localOptimizations: targetAcc.localOptimizations,
      referenceDiff,
      tradeResultsBySlot: {},
      watchersEyeResultsByCombo: {}
    }

    this.updateCharacterProfileFromSession(this.session)
    await this.persistSession()
    this.emitProgress({ mode: 'online', phase: 'done', percent: 100, message: '在线 PoB 构筑分析完成' })
    return this.buildPublicSessionPayload()
  }

  async runOnlineAnalysisPipeline({
    effectiveXml,
    sourceLabel,
    profileKey = '',
    sourceWarnings = [],
    league = '',
    referenceXml = '',
    hasSavedConfig = false,
    preferences,
    configOverrides = {},
    mainSocketGroup = null,
    mainActiveSkill = null,
    mainSkillPart = null,
    mainSkillPartBinding = null,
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
    taskKind = 'analyze',
    taskEpoch = this.operationEpoch,
    taskId = '',
    signal
  }) {
    this.emitProgress({ mode: 'online', phase: 'queued', percent: 6, message: '正在对构筑执行去标识处理并提交在线 PoB 队列…' })
    void this.costEstimator?.warmCacheIfStale?.(league)

    const normalizedMinionConfig = this.sanitizeMinionConfig(minionConfig)
    const normalizedMercenaryConfig = mercenaryConfig && typeof mercenaryConfig === 'object'
      ? sanitizeMercenaryConfig(mercenaryConfig)
      : null
    const luaMercenaryConfig = normalizedMercenaryConfig?.enabled
      ? toLuaMercenaryConfig(normalizedMercenaryConfig)
      : null
    const luaMinionConfig = (hasCustomMinionConfig || normalizedMercenaryConfig?.enabled)
      ? this.toLuaMinionConfig(normalizedMinionConfig, normalizedMercenaryConfig)
      : null
    const explicitFullDpsIndices = this.sanitizeFullDpsGroupIndices(fullDpsGroupIndices)

    // Only reuse active session snapshot when analyzing the EXACT same XML;
    // when re-analyzing the same character with a new XML (e.g. swapped main skill),
    // always parse the new XML so stale skill names / socket groups never bleed across builds!
    const isSameEffectiveXml = Boolean(
      effectiveXml &&
      this.session?.effectiveXml &&
      effectiveXml === this.session.effectiveXml
    )
    const sameCharSnapshot = isSameEffectiveXml && profileKey && profileKey === this.resolveProfileKey(this.session)
      ? this.session?.snapshot
      : null
    const parsedNewXmlSnapshot = sameCharSnapshot ? null : this.parseSkillGroupsFromXml(effectiveXml)
    const ruleLookupSnapshot = sameCharSnapshot || (
      (manualMainSkillName || Array.isArray(savedFullDpsSkillNames) || (Array.isArray(savedSkillRules) && savedSkillRules.length > 0))
        ? parsedNewXmlSnapshot
        : null
    )

    let resolvedMainGroup = mainSocketGroup || null
    let resolvedMainActiveSkill = mainSocketGroup ? (mainActiveSkill || null) : null
    if (!resolvedMainGroup && manualMainSkillName && ruleLookupSnapshot) {
      const matched = this.resolveMainSkillSelectionByName(manualMainSkillName, ruleLookupSnapshot)
      if (matched) {
        resolvedMainGroup = matched.mainSocketGroup
        resolvedMainActiveSkill = matched.mainActiveSkill
      }
    }

    let resolvedFullDpsIndices = explicitFullDpsIndices
    if (resolvedFullDpsIndices === null && Array.isArray(savedFullDpsSkillNames) && ruleLookupSnapshot) {
      resolvedFullDpsIndices = this.resolveFullDpsGroupIndicesByNames(savedFullDpsSkillNames, ruleLookupSnapshot)
    }

    let effectiveSkillOverrides = Array.isArray(skillOverrides)
      ? this.buildSkillOverrideRules(skillOverrides, ruleLookupSnapshot)
      : []
    if (!Array.isArray(skillOverrides) && Array.isArray(savedSkillRules) && savedSkillRules.length > 0) {
      effectiveSkillOverrides = ruleLookupSnapshot
        ? this.resolveSkillOverridesForSnapshot(savedSkillRules, ruleLookupSnapshot)
        : savedSkillRules.filter(r => r?.groupIndex && r?.gemIndex)
    }

    let resolvedOnlineSkillPart = Number.isInteger(Number(mainSkillPart)) && Number(mainSkillPart) >= 1
      ? Math.floor(Number(mainSkillPart))
      : null
    if (resolvedOnlineSkillPart && mainSkillPartBinding && typeof mainSkillPartBinding === 'object') {
      // Only reuse saved profile mainSkillPart online if we can positively verify the NEW XML's main skill matches the binding!
      const lookupSnap = sameCharSnapshot || parsedNewXmlSnapshot
      const lookupGroup = resolvedMainGroup || lookupSnap?.summary?.mainSocketGroup || null
      const grp = lookupGroup ? lookupSnap?.skills?.find(g => Number(g?.index) === Number(lookupGroup)) : null
      const lookupActive = resolvedMainActiveSkill || grp?.mainActiveSkill || lookupSnap?.summary?.mainActiveSkill || 1
      const sub = grp?.activeSkills?.find(s => Number(s?.index) === Number(lookupActive))
      const candName = String(sub?.name || grp?.activeSkillName || '').trim().toLowerCase()
      const boundName = String(mainSkillPartBinding.skillName || '').trim().toLowerCase()
      const boundGroup = Number(mainSkillPartBinding.mainSocketGroup)
      const boundActive = Number(mainSkillPartBinding.mainActiveSkill)
      if (
        !lookupGroup ||
        !grp ||
        !boundName ||
        !candName ||
        boundName !== candName ||
        (Number.isFinite(boundGroup) && boundGroup >= 1 && Number(lookupGroup) !== boundGroup) ||
        (Number.isFinite(boundActive) && boundActive >= 1 && Number(lookupActive) !== boundActive)
      ) {
        resolvedOnlineSkillPart = null
      }
    }

    const ctx = {
      effectiveXml,
      sourceLabel,
      profileKey,
      sourceWarnings,
      league,
      referenceXml,
      hasSavedConfig,
      preferences,
      configOverrides: { ...configOverrides },
      skillOverrides: effectiveSkillOverrides,
      fullDpsGroupIndices: resolvedFullDpsIndices,
      minionConfig: normalizedMinionConfig,
      hasCustomMinionConfig: Boolean(hasCustomMinionConfig),
      mercenaryConfig: normalizedMercenaryConfig,
      hasCustomMercenaryConfig: Boolean(hasCustomMercenaryConfig),
      detectedMercenarySource: detectedMercenarySource || null,
      manualMainSkillName: manualMainSkillName || '',
      manualMainSkillPart: resolvedOnlineSkillPart,
      manualMainSkillPartBinding: resolvedOnlineSkillPart ? (mainSkillPartBinding || null) : null,
      preservedUserConfig: Boolean(preservedUserConfig)
    }
    const acc = this.createOnlineStageAccumulator(ctx)

    // Local recovery context (never transmitted to server; only stored in local userData for 5-min reconnect recovery)
    const persistContext = {
      effectiveXml,
      sourceLabel,
      profileKey,
      sourceWarnings,
      league,
      referenceXml,
      hasSavedConfig,
      preferences,
      configOverrides: { ...configOverrides },
      skillOverrides: effectiveSkillOverrides,
      fullDpsGroupIndices: resolvedFullDpsIndices,
      minionConfig: normalizedMinionConfig,
      hasCustomMinionConfig: Boolean(hasCustomMinionConfig),
      mercenaryConfig: normalizedMercenaryConfig,
      hasCustomMercenaryConfig: Boolean(hasCustomMercenaryConfig),
      detectedMercenarySource: detectedMercenarySource || null,
      manualMainSkillName: manualMainSkillName || '',
      manualMainSkillPart: resolvedOnlineSkillPart,
      manualMainSkillPartBinding: resolvedOnlineSkillPart ? (mainSkillPartBinding || null) : null,
      preservedUserConfig: Boolean(preservedUserConfig)
    }

    const activeTaskId = taskId || this.activeTask?.id || ''
    const sanitizedUserOverrides = sanitizeConfigOverrides(configOverrides || {})
    const runPromise = this.onlineProvider.runFullAnalysis({
      xml: effectiveXml,
      configOverrides: sanitizedUserOverrides,
      activateUtilityFlasks: null,
      autoSelectMainSkill: !resolvedMainGroup,
      mainSocketGroup: resolvedMainGroup,
      mainActiveSkill: resolvedMainGroup ? resolvedMainActiveSkill : null,
      ...(resolvedOnlineSkillPart ? { mainSkillPart: resolvedOnlineSkillPart } : {}),
      skillOverrides: effectiveSkillOverrides,
      fullDpsGroupIndices: resolvedFullDpsIndices,
      minionConfig: luaMinionConfig,
      mercenaryConfig: luaMercenaryConfig,
      objective: preferences.objective || 'balanced',
      stages: ['load', 'gems', 'anoints', 'passives', 'slot_weights', 'watchers_eye'],
      smartConfig: {
        enabled: true,
        scenario: preferences.scenario || 'pinnacle',
        hasSavedConfig: Boolean(hasSavedConfig),
        userOverrides: sanitizedUserOverrides,
        autoVaalOverflowGuard: true
      },
      limits: { anoints: 12, passives: 8 },
      taskKind,
      persistContext,
      onProgress: info => this.emitProgress({ ...info, taskId: activeTaskId }),
      onStageResult: stageEvent => this.handleOnlinePartialStage(stageEvent, ctx, acc, {
        taskId: activeTaskId,
        taskEpoch,
        signal
      }),
      signal
    })

    return await this.finishOnlineFullAnalysisFromAttach({
      attachPromise: runPromise,
      ctx,
      acc,
      taskEpoch,
      taskId: activeTaskId,
      signal
    })
  }

  buildOverviewList(session = this.session, { sortMode = null } = {}) {
    if (!session) return []
    const effectiveSortMode = normalizeSortMode(sortMode || session.preferences?.sortMode)
    const tradeTopCards = []
    for (const slotResult of Object.values(session.tradeResultsBySlot || {})) {
      const resolved = resolveTradeSlotResultForSortMode(slotResult, effectiveSortMode)
      if (!resolved.valid) continue
      const passedTop = resolved.recommended.filter(i => i && i.passed).slice(0, 2)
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
    const effectiveSortMode = normalizeSortMode(s.preferences?.sortMode)
    const overview = this.buildOverviewList(s, { sortMode: effectiveSortMode })
    const projectedTradeResults = projectTradeResultsForSortMode(s.tradeResultsBySlot || {}, effectiveSortMode)

    const manualSkillOverrideCount = (s.skillOverrides || []).filter(o => !o?.auto).length
    const manualConfigOverrideCount = Object.keys(s.userConfigOverrides || {}).length
    const hasManualFullDps = Array.isArray(s.fullDpsGroupIndices)
    const customCombatOverrideCount = manualConfigOverrideCount + manualSkillOverrideCount + (s.hasCustomMinionConfig ? 1 : 0) + (s.hasCustomMercenaryConfig ? 1 : 0) + (hasManualFullDps ? 1 : 0)

    return {
      sessionId: s.id,
      analyzedAt: s.analyzedAt || '',
      computeMode: s.computeMode || 'local',
      lockedPobVersion: s.lockedPobVersion || '',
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
      tradeResultsBySlot: projectedTradeResults,
      watchersEyeResultsByCombo: s.watchersEyeResultsByCombo || {}
    }
  }

  async analyze(input) {
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

    if (input?.source === 'localBuild' && (!env.pobInstalled || !env.pobDir)) {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.POB_NOT_INSTALLED,
        '未检测到本地 PoB 目录，无法读取本地 PoB 存档，请改用官网角色或粘贴 PoB 码/链接'
      )
    }

    const task = this.beginActiveTask({
      kind: 'analyze',
      mode,
      label: input?.character || input?.localBuildPath || '构筑分析'
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal

    try {
      const isLinkImport = input?.source === 'code' && isBuildUrlInput(input?.code)
      this.emitProgress({
        mode,
        phase: 'export',
        percent: 5,
        message: input?.source === 'self' || input?.source === 'other'
          ? '正在从官网获取角色最新装备、技能与天赋…'
          : (isLinkImport ? '正在从构筑链接获取角色与 PoB 数据…' : '正在解析构筑数据…')
      })
      const primary = await this.resolveSourceXml(input, env, { signal })
      if (signal.aborted) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
      }
      task.label = primary.label || task.label
      const configSourceXml = await this.resolveOptionalXml(input.preserveConfigSource, env, { signal })
      const referenceXml = await this.resolveOptionalXml(input.referenceSource, env, { signal })

      let effectiveXml = primary.xml
      let hasSavedConfig = hasNonEmptyConfig(effectiveXml)
      if (configSourceXml) {
        effectiveXml = mergeBuildWithSavedConfig(primary.xml, configSourceXml)
        hasSavedConfig = hasNonEmptyConfig(effectiveXml)
      }

      const preferences = this.sanitizePreferences(input.preferences)
      await this.restorePersistedSessionIfNeeded()

      // Inherit previously saved combat/aura/spectre/AG/mercenary config when re-analyzing the same character
      const profileKey = primary.profileKey || ''
      const savedProfile = !input.resetCombatConfig && profileKey
        ? (this.characterProfiles[profileKey] || null)
        : null
      const isSameAsActive = Boolean(profileKey && profileKey === this.resolveProfileKey(this.session))
      const mergedConfigOverrides = {
        ...(savedProfile?.userConfigOverrides || {}),
        ...(input.configOverrides || {})
      }

      const scenarioChangedExplicitly = isSameAsActive &&
        input.preferences?.scenario !== undefined &&
        Boolean(this.session?.preferences?.scenario) &&
        preferences.scenario !== this.session.preferences.scenario
      if (scenarioChangedExplicitly && input.configOverrides?.enemyIsBoss === undefined && mergedConfigOverrides.enemyIsBoss !== undefined) {
        mergedConfigOverrides.enemyIsBoss = ADVISOR_SCENARIOS[preferences.scenario].enemyIsBoss
      } else if (mergedConfigOverrides.enemyIsBoss !== undefined && input.configOverrides?.enemyIsBoss === undefined) {
        preferences.scenario = mergedConfigOverrides.enemyIsBoss === 'None' ? 'mapping' : 'pinnacle'
      }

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
      const hasExplicitInputPart = Number.isInteger(Number(input.mainSkillPart)) && Number(input.mainSkillPart) >= 1
      const hasSavedPart = !input.mainSocketGroup &&
        Number.isInteger(Number(savedProfile?.manualMainSkillPart)) &&
        Number(savedProfile.manualMainSkillPart) >= 1 &&
        Boolean(savedProfile?.manualMainSkillPartSkill?.skillName)
      const resolvedInputSkillPart = hasExplicitInputPart
        ? Math.floor(Number(input.mainSkillPart))
        : (hasSavedPart ? Math.floor(Number(savedProfile.manualMainSkillPart)) : null)
      const resolvedInputSkillPartBinding = hasExplicitInputPart
        ? null
        : (hasSavedPart ? savedProfile.manualMainSkillPartSkill : null)
      const preservedUserConfig = this.hasSavedCharacterProfile(savedProfile)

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

      const pipelineArgs = {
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
        mainSkillPart: resolvedInputSkillPart,
        mainSkillPartBinding: resolvedInputSkillPartBinding,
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
        taskKind: 'analyze',
        taskEpoch,
        taskId: task.id,
        signal
      }

      const report = mode === 'online'
        ? await this.runOnlineAnalysisPipeline(pipelineArgs)
        : await this.runAnalysisPipeline(pipelineArgs)

      if (this.isTaskStale(taskEpoch, signal, task.id)) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '分析已取消')
      }

      this.finishActiveTask(task, {
        success: true,
        resultSummary: `${primary.label || '构筑'} 分析完成`,
        report
      })
      return report
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
    }
  }

  async recalculate(patch = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先导入并分析一个构筑')
    }
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

    const task = this.beginActiveTask({
      kind: 'recalculate',
      mode,
      label: this.session.sourceLabel || '配置重算'
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal
    const profileKey = this.resolveProfileKey(this.session)

    try {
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
              manualMainSkillPart: null,
              manualMainSkillPartSkill: null,
              unlockedUniqueSlots,
              retainedModsBySlot,
              updatedAt: new Date().toISOString()
            }
          } else {
            delete this.characterProfiles[profileKey]
          }
        }
        const resetArgs = {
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
          mainSkillPart: null,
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
          taskKind: 'recalculate',
          taskEpoch,
          taskId: task.id,
          signal
        }
        const report = mode === 'online'
          ? await this.runOnlineAnalysisPipeline(resetArgs)
          : await this.runAnalysisPipeline(resetArgs)
        if (this.isTaskStale(taskEpoch, signal, task.id)) {
          throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '重算已取消')
        }
        this.finishActiveTask(task, { success: true, resultSummary: '已重置并重算完成', report })
        return report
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
      const activeChanged = Boolean(
        patch.mainActiveSkill !== undefined &&
        Number(nextMainActiveSkill || 1) !== Number(currentMainActive || 1)
      )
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
      const currentSkillPart = this.session.manualMainSkillPart ?? null
      const nextMainSkillPart = patch.mainSkillPart !== undefined
        ? (Number.isInteger(Number(patch.mainSkillPart)) && Number(patch.mainSkillPart) >= 1
            ? Math.floor(Number(patch.mainSkillPart))
            : null)
        : ((groupChanged || activeChanged) ? null : currentSkillPart)
      const nextMainSkillPartSkill = nextMainSkillPart
        ? {
            skillName: String(
              (groupChanged || activeChanged)
                ? nextManualMainSkillName
                : (this.session.snapshot?.summary?.mainSkillName || nextManualMainSkillName || '')
            ).trim(),
            mainSocketGroup: Number(nextMainGroup) || 1,
            mainActiveSkill: Number(nextMainActiveSkill || 1) || 1
          }
        : null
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
        manualMainSkillName: nextManualMainSkillName,
        manualMainSkillPart: nextMainSkillPart,
        manualMainSkillPartSkill: nextMainSkillPartSkill
      })
      await this.persistSession()

      const recalcArgs = {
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
        mainSkillPart: nextMainSkillPart,
        manualMainSkillName: nextManualMainSkillName,
        skillOverrides: nextSkillOverrides,
        fullDpsGroupIndices: nextFullDpsGroupIndices,
        minionConfig: nextMinionConfig,
        hasCustomMinionConfig: nextHasCustomMinionConfig,
        mercenaryConfig: nextMercenaryConfig,
        hasCustomMercenaryConfig: nextHasCustomMercenaryConfig,
        detectedMercenarySource: this.session.detectedMercenarySource || null,
        preservedUserConfig: false,
        taskKind: 'recalculate',
        taskEpoch,
        taskId: task.id,
        signal
      }
      const report = mode === 'online'
        ? await this.runOnlineAnalysisPipeline(recalcArgs)
        : await this.runAnalysisPipeline(recalcArgs)

      if (this.isTaskStale(taskEpoch, signal, task.id)) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '重算已取消')
      }

      this.finishActiveTask(task, { success: true, resultSummary: '构筑配置重算完成', report })
      return report
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
    }
  }

  async resolveOnlineLockedVersionForSession({ signal } = {}) {
    if (this.session && this.session.computeMode !== 'online') {
      throw new PobAdvisorError(
        ADVISOR_ERROR_CODES.ONLINE_VERSION_REQUIRED,
        '当前构筑报告由本地 PoB 生成，切换至在线计算后请先点击「重新计算」完成一次在线基线分析，再执行市集或组合试算'
      )
    }
    if (this.session?.lockedPobVersion) {
      return this.session.lockedPobVersion
    }
    const version = await this.onlineProvider.resolveLockedPobVersion(null, { signal })
    if (this.session && version) {
      this.session.lockedPobVersion = version
    }
    return version
  }

  async scanTradeSlot({ slotName, league, maxCandidates, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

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

    const task = this.beginActiveTask({
      kind: 'tradeSlot',
      mode,
      label: `市集寻装（${slotName || ''}）`
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal
    try {
      let runtimeOrProvider = this.runtime
      let expectedPobVersion = null
      if (mode === 'online') {
        runtimeOrProvider = this.onlineProvider
        expectedPobVersion = await this.resolveOnlineLockedVersionForSession({ signal })
      } else {
        await this.syncLuaRulePatchesIfNeeded({ signal })
      }
      const result = await this.tradeAdvisor.scanSlot({
        runtime: runtimeOrProvider,
        session: this.session,
        slotName,
        league: league || this.session.league,
        maxCandidates,
        expectedPobVersion,
        signal,
        onProgress: info => this.emitProgress({ mode, ...info })
      })
      if (this.isTaskStale(taskEpoch, signal, task.id) || !this.session) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '市集试算已取消')
      }
      this.session.tradeResultsBySlot[slotName] = result
      await this.persistSession()
      this.finishActiveTask(task, {
        success: true,
        resultSummary: `${result?.slotLabel || slotName} 市集试算完成（通过 ${result?.recommended?.length || 0} 件）`
      })
      return result
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
    }
  }

  async scanTradeTopSlots({ league, count = 3, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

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

    const task = this.beginActiveTask({
      kind: 'tradeTop',
      mode,
      label: `批量市集扫描（Top ${count}）`
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal
    try {
      let runtimeOrProvider = this.runtime
      let expectedPobVersion = null
      if (mode === 'online') {
        runtimeOrProvider = this.onlineProvider
        expectedPobVersion = await this.resolveOnlineLockedVersionForSession({ signal })
      } else {
        await this.syncLuaRulePatchesIfNeeded({ signal })
      }
      const results = await this.tradeAdvisor.scanTopSlots({
        runtime: runtimeOrProvider,
        session: this.session,
        league: league || this.session.league,
        count,
        expectedPobVersion,
        signal,
        onProgress: info => this.emitProgress({ mode, ...info })
      })
      if (this.isTaskStale(taskEpoch, signal, task.id) || !this.session) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '批量市集试算已取消')
      }
      Object.assign(this.session.tradeResultsBySlot, results)
      await this.persistSession()
      this.finishActiveTask(task, {
        success: true,
        resultSummary: `已完成 ${Object.keys(results || {}).length} 个潜力槽位市集试算`
      })
      return results
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
    }
  }

  async scanWatchersEyeCombo({ comboId, statIds = [], label = '', league, maxCandidates = 12, preferences } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

    if (preferences && typeof preferences === 'object') {
      this.session.preferences = this.sanitizePreferences({
        ...this.session.preferences,
        ...preferences
      })
      this.updateCharacterProfileFromSession(this.session)
    }

    const task = this.beginActiveTask({
      kind: 'watchersEye',
      mode,
      label: `守望之眼试算${label ? `（${label}）` : ''}`
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal
    try {
      let runtimeOrProvider = this.runtime
      let expectedPobVersion = null
      if (mode === 'online') {
        runtimeOrProvider = this.onlineProvider
        expectedPobVersion = await this.resolveOnlineLockedVersionForSession({ signal })
      } else {
        await this.syncLuaRulePatchesIfNeeded({ signal })
      }
      const result = await this.tradeAdvisor.scanWatchersEyeListings({
        runtime: runtimeOrProvider,
        session: this.session,
        comboId,
        statIds,
        label,
        league: league || this.session.league,
        maxCandidates,
        expectedPobVersion,
        signal,
        onProgress: info => this.emitProgress({ mode, ...info })
      })
      if (this.isTaskStale(taskEpoch, signal, task.id) || !this.session) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '守望之眼试算已取消')
      }
      if (!this.session.watchersEyeResultsByCombo || typeof this.session.watchersEyeResultsByCombo !== 'object') {
        this.session.watchersEyeResultsByCombo = {}
      }
      if (comboId) {
        this.session.watchersEyeResultsByCombo[comboId] = result
      }
      await this.persistSession()
      this.finishActiveTask(task, {
        success: true,
        resultSummary: `守望之眼在售试算完成（通过 ${result?.recommended?.length || 0} 颗）`
      })
      return result
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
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

  async cancelActiveTask() {
    const current = this.activeTask
    if (current?.controller && !current.controller.signal.aborted) {
      current.controller.abort()
    }
    if (this.analyzeController && !this.analyzeController.signal.aborted) {
      this.analyzeController.abort()
    }
    if (this.tradeController && !this.tradeController.signal.aborted) {
      this.tradeController.abort()
    }
    this.analyzeController = null
    this.tradeController = null
    let onlineCancel = { cancelled: false }
    if (this.onlineProvider) {
      onlineCancel = await this.onlineProvider.cancelActiveJob({ timeoutMs: 2500 })
    }
    if (this.activeTask && this.activeTask.id === current?.id) {
      this.activeTask = null
    }
    return { cancelled: true, onlineCancelled: Boolean(onlineCancel?.cancelled) }
  }

  cancelAnalysis() {
    return this.cancelActiveTask()
  }

  cancelTradeScan() {
    return this.cancelActiveTask()
  }

  async travelToHideout(input = {}) {
    return await this.tradeAdvisor.travelToHideout(input)
  }

  async simulateBundle({ patches = [], itemTitles = [], includeCode = true } = {}) {
    if (!this.session) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.BUILD_NOT_LOADED, '请先分析角色构筑')
    }
    if (!Array.isArray(patches) || patches.length === 0) {
      throw new PobAdvisorError(ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT, '请至少勾选 1 条提升方案进行组合试算')
    }

    await this.loadSettingsIfNeeded()
    const env = await this.inspectLocalEnvironment()
    const mode = this.resolveEffectiveComputeMode(env)
    this.assertModeReadyForCompute(mode, env)

    const task = this.beginActiveTask({
      kind: 'bundle',
      mode,
      label: `组合试算（${patches.length} 项）`
    })
    const taskEpoch = this.operationEpoch
    const signal = task.controller.signal

    try {
      const evalParams = {
        xml: this.session.effectiveXml,
        configOverrides: this.session.smartConfig.configOverrides,
        activateUtilityFlasks: this.session.smartConfig.activateUtilityFlasks,
        mainSocketGroup: this.session.snapshot.summary.mainSocketGroup,
        mainActiveSkill: this.session.snapshot.summary.mainActiveSkill,
        ...(this.session.manualMainSkillPart ? { mainSkillPart: this.session.manualMainSkillPart } : {}),
        skillOverrides: this.session.skillOverrides || [],
        ...(Array.isArray(this.session.fullDpsGroupIndices) ? { fullDpsGroupIndices: this.session.fullDpsGroupIndices } : {}),
        minionConfig: this.toLuaMinionConfig(this.session.minionConfig, this.session.mercenaryConfig),
        mercenaryConfig: this.session.mercenaryConfig?.enabled ? toLuaMercenaryConfig(this.session.mercenaryConfig) : null,
        patches,
        includeXml: Boolean(includeCode)
      }

      let ev
      if (mode === 'online') {
        const expectedPobVersion = await this.resolveOnlineLockedVersionForSession({ signal })
        ev = await this.onlineProvider.evaluatePatches(evalParams, {
          expectedPobVersion,
          persistContext: {
            kind: 'bundle',
            includeCode: Boolean(includeCode),
            itemTitles: Array.isArray(itemTitles)
              ? itemTitles.map(t => String(t || '').trim()).filter(Boolean).slice(0, 32)
              : [],
            patchCount: patches.length,
            sessionId: this.session.id,
            sourceLabel: this.session.sourceLabel || ''
          },
          onProgress: info => this.emitProgress({ ...info, taskId: task.id }),
          signal
        })
      } else {
        await this.syncLuaRulePatchesIfNeeded({ signal })
        ev = await this.runtime.call('evaluatePatches', evalParams, { signal })
      }

      if (this.isTaskStale(taskEpoch, signal, task.id) || !this.session) {
        throw new PobAdvisorError(ADVISOR_ERROR_CODES.CANCELLED, '组合试算已取消')
      }

      const annotatedDelta = annotateAsymptoticEhpDelta(ev.delta, ev.before, ev.after)
      const constraints = evaluateConstraints({
        before: ev.before,
        after: ev.after,
        delta: annotatedDelta,
        isReferenceReplacement: true,
        options: {
          resistanceProfile: this.session.diagnostics?.resistanceProfile,
          snapshot: this.session.snapshot
        },
        preferences: this.session.preferences
      })

      const swapHealthImpact = (this.session?.snapshot && ev.before && ev.after)
        ? evaluateSwapHealthImpact(this.session.snapshot, ev.before, ev.after, annotatedDelta, {
            scenario: this.session.preferences?.scenario || 'pinnacle',
            mercenaryConfig: this.session.mercenaryConfig || null
          })
        : null

      const result = {
        before: ev.before,
        after: ev.after,
        delta: annotatedDelta,
        constraints,
        ...(swapHealthImpact ? { swapHealthImpact } : {}),
        code: includeCode && ev.patchedXml ? encodePobCode(ev.patchedXml) : ''
      }
      this.finishActiveTask(task, { success: true, resultSummary: '组合试算完成' })
      return result
    } catch (error) {
      const cancelled = error?.code === ADVISOR_ERROR_CODES.CANCELLED || this.isTaskStale(taskEpoch, signal)
      this.finishActiveTask(task, { success: false, cancelled, error: cancelled ? null : error })
      throw error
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

  async dispose() {
    if (this.activeTask?.controller && !this.activeTask.controller.signal.aborted) {
      this.activeTask.controller.abort()
    }
    if (this.analyzeController && !this.analyzeController.signal.aborted) {
      this.analyzeController.abort()
    }
    if (this.tradeController && !this.tradeController.signal.aborted) {
      this.tradeController.abort()
    }
    this.activeTask = null
    this.analyzeController = null
    this.tradeController = null
    if (typeof this.analysisRules?.off === 'function' && this._onAnalysisRulesUpdated) {
      this.analysisRules.off('updated', this._onAnalysisRulesUpdated)
    } else if (typeof this.analysisRules?.removeListener === 'function' && this._onAnalysisRulesUpdated) {
      this.analysisRules.removeListener('updated', this._onAnalysisRulesUpdated)
    }
    if (this.onlineProvider) {
      try {
        await this.onlineProvider.dispose()
      } catch { /* ignore online cancel failure on shutdown */ }
    }
    this.runtime.dispose()
  }
}
