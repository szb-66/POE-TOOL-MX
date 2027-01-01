import { createHash } from 'node:crypto'
import { createLocalizationDictionary, createLocalizationDictionaryBuilder, localizationStructureAliases, visibleText } from './text.js'
import { toSimplifiedChinese } from './opencc.js'
import { parseItemInfo } from '../item/parser.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { applyCraftingDisplay } from '../item/craftingDisplay.js'
import { DEFAULT_VISCERA_NAME_TEMPLATES, visceraNameTemplates } from './viscera.js'
import { itemNamePrefixTemplates } from './itemNamePrefixes.js'
import { DEFAULT_ITEM_NAME_PREFIX_TEMPLATES, stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { getPythonRulesSnapshot, sanitizePythonRulesSnapshot } from '../../../shared/currencyIdentityRules.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { resolveEffectiveGameLanguage } from '../../../shared/gameLanguage.js'
import { stripDetailedNumericAnnotation } from '../../../shared/itemModifierText.js'
import { resolveCatalogStat } from '../priceCheck/catalog.js'

const validEntry = entry => entry?.en && (!entry.sourceHash || entry.sourceHash === createHash('sha256').update(entry.en).digest('hex'))
const stripRangeAnnotation = value => stripDetailedNumericAnnotation(value)
const SPECIAL_VISIBLE_TEXT_RE = /[\\\[<\r\n\t\v\f\u00a0\u3000\u200b-\u200d\ufeff]|^\s|\s$| {2,}/u
const BASE_ITEM_TYPES_TABLE_RE = /(?:^|[/\\])baseitemtypes(?:\.[a-z0-9]+)?$/i
const CLIENT_STRINGS_TABLE_RE = /^clientstrings(?:\.datc?64)?$/i
const CJK_RE = /[\u3400-\u9fff]/u
const ESSENCE_NAME_RE = /^(?:(?:Whispering|Muttering|Weeping|Wailing|Screaming|Shrieking|Deafening) )?Essence of .+$/i
const SNAPSHOT_STRUCTURE_FILTER_THRESHOLD = 2000
const STRUCTURE_CLIENT_STRING_IDS = new Set([
  'ItemDisplayHeistContractLevel',
  'ItemDisplayHeistLockdownTimeIncrease',
  'ItemDisplayHeistBlueprintWings',
  'ItemDisplayHeistBlueprintRewardRooms',
  'ItemDisplayHeistBlueprintEscapeRooms',
  'ItemDisplayHeistMaxReinforcements',
  'ItemDisplayHeistAlertLevelReduction',
  'ItemDisplayHeistClient',
  'ZanaInfluencedItem',
  'ItemDisplayHeistContractObjective',
  'ItemDisplayHeistContractObjectiveWithValue',
  'ItemDisplayHeistContractJob',
  'ItemDisplayHeistJobRequirement',
  'ItemDisplayHeistContractNPC',
  'ItemPopupUnmodifiable',
  'ItemPopupUnmodifiableExceptChaosOrbs',
  'ItemPopupCannotTradeOrModify',
  'ItemPopupLockedToAccount',
  'ItemPopupStolen',
  'ItemPopupDredged',
  'ItemPopupHellscaped',
  'ItemPopupHinekorasLockItem',
  'ItemPopupImbued',
  'ItemPopupSplit',
  'ItemPopupCorrupted',
  'ItemPopupDoubleCorrupted',
  'ItemPopupMirrored',
  'ItemPopupUnidentified',
  'ItemPopupFoilUnique',
  'ItemPopupAlternateGemItem',
  'ItemPopupFracturedItem',
  'ItemPopupSynthesisedItem',
  'ItemPopupShaperItem',
  'ItemPopupElderItem',
  'ItemPopupCrusaderItem',
  'ItemPopupRedeemerItem',
  'ItemPopupHunterItem',
  'ItemPopupWarlordItem',
  'ItemPopupSearingExarchItem',
  'ItemPopupEaterofWorldsItem'
])
const BUILTIN_RULES = {
  createLocalizationDictionary,
  createLocalizationDictionaryBuilder,
  localizationStructureAliases,
  visibleText,
  visceraNameTemplates,
  itemNamePrefixTemplates,
  stripItemNameBasePrefixes,
  parseItemInfo,
  resolveCatalogStat,
  applyCraftingDisplay,
  getPythonRulesSnapshot
}
const statTypeForModifier = modifier => {
  const kind = String(modifier?.type || modifier?.kind || '').toLowerCase()
  if (kind.includes('fractured')) return 'fractured'
  if (kind.includes('crafted')) return 'crafted'
  if (kind.includes('enchant')) return 'enchant'
  if (kind.includes('implicit')) return 'implicit'
  return 'explicit'
}
const MAX_MULTILINE_ALIAS_COMBINATIONS = 16
const MAX_MULTILINE_CHUNK_LINES = 6

function combineMultilineAliases(segments, maxResults = MAX_MULTILINE_ALIAS_COMBINATIONS) {
  let total = 1
  for (const options of segments) {
    total *= options.length
    if (total > maxResults) break
  }
  if (total <= maxResults) {
    let combined = ['']
    for (const options of segments) {
      const next = []
      for (const prefix of combined) {
        for (const option of options) {
          next.push(prefix ? `${prefix}\n${option}` : option)
        }
      }
      combined = next
    }
    return [...new Set(combined)]
  }
  const maxLen = Math.max(...segments.map(options => options.length))
  const combined = []
  for (let index = 0; index < maxLen && combined.length < maxResults; index += 1) {
    combined.push(segments.map(options => options[Math.min(index, options.length - 1)]).join('\n'))
  }
  return [...new Set(combined)]
}

// Providers must come from LocalizationService: downloaded candidates are never runtime mappings.
function resolveStatusThirdPartySignals(status) {
  const raw = Array.isArray(status?.thirdPartyPatchSignals) && status.thirdPartyPatchSignals.length
    ? status.thirdPartyPatchSignals
    : (Array.isArray(status?.scan?.thirdPartyPatchSignals) ? status.scan.thirdPartyPatchSignals : [])
  return raw.filter(item => typeof item === 'string' && item.trim())
}

function resolveStatusConfigLanguage(status) {
  const raw = typeof status?.configLanguage === 'string' && status.configLanguage.trim()
    ? status.configLanguage.trim()
    : (typeof status?.scan?.configLanguage === 'string' && status.scan.configLanguage.trim()
      ? status.scan.configLanguage.trim()
      : '')
  return raw
}

function formatThirdPartyRepairGuidance(status) {
  const kind = status?.clientKind || status?.scan?.clientKind || ''
  if (kind === 'standalone') {
    return '请先退出游戏并运行游戏目录内的 PackCheck.exe 修复游戏本体，再回到「游戏汉化」页面重置为英文原版或切简体'
  }
  if (kind === 'steam') {
    return '请先退出游戏并在 Steam 中验证游戏文件完整性，再回到「游戏汉化」页面重置为英文原版或切简体'
  }
  return '请先在 Steam 验证游戏文件完整性（或官网版运行游戏目录内的 PackCheck.exe），再回到「游戏汉化」页面重置为英文原版或切简体'
}

export function formatMissingLocalizationError(error, status, { usage = 'automation' } = {}) {
  const isPriceCheck = usage === 'priceCheck'
  const featureHint = isPriceCheck ? '查价' : '解析中文物品'
  let message = `当前为国际服中文物品，但本地尚未缓存只读解析词库（国际服现已直接兼容官方繁体与第三方汉化，无需修改游戏文件）；请保持网络畅通后重试以自动拉取只读词库`
  const configLanguage = resolveStatusConfigLanguage(status)
  const signals = resolveStatusThirdPartySignals(status)
  if (status?.mode === 'traditional') {
    message = `当前国际服游戏为繁体中文，尚未加载本地只读解析词库（助手原生支持繁体中文${featureHint}，无需修改游戏文件）；请保持网络畅通后重试以自动拉取只读词库`
  } else if (configLanguage === 'zh-TW' && !signals.length) {
    message = `当前国际服游戏为官方繁体中文（zh-TW），尚未加载本地只读解析词库（助手原生支持繁体中文${featureHint}，无需修改游戏文件）；请保持网络畅通后重试以自动拉取只读词库`
  } else if (signals.length > 0) {
    message = `当前国际服客户端检测到第三方汉化，且本地尚未缓存只读解析词库（助手可直接配合第三方汉化使用，无需修改游戏文件）；请保持网络畅通后重试以自动拉取只读词库`
  } else if (configLanguage === 'fr') {
    message = `当前本地尚未缓存国际服只读解析词库，请保持网络畅通后重试以自动拉取只读词库；若游戏配置语言仍停留在法语汉化槽位（fr）且需恢复英文，也可前往「游戏汉化」点击「重置为英文原版」`
  } else if (configLanguage === 'duplicate') {
    message = `当前本地尚未缓存国际服只读解析词库，请保持网络畅通后重试以自动拉取只读词库；同时检测到游戏配置文件存在重复的语言项，必要时可前往「游戏汉化」点击「重置为英文原版」`
  } else if (status?.mappingState === 'unavailable') {
    const detail = status.mappingWarning ? `（${status.mappingWarning}）` : ''
    message = `当前国际服受管汉化映射已停用且本地尚无只读解析词库缓存${detail}；请保持网络畅通后重试以自动拉取只读词库，或在「游戏汉化」页面重新同步`
  } else if (configLanguage && configLanguage !== 'en' && configLanguage !== 'missing') {
    message = `当前国际服游戏语言为 ${configLanguage}，本地尚未缓存只读解析词库（助手支持通过只读词库直接配合多语言与第三方汉化，无需修改游戏文件）；请保持网络畅通后重试以自动拉取只读词库`
  }
  return Object.assign(new Error(message), { code: 'LOCALIZATION_UNAVAILABLE', cause: error })
}

export class LocalizationRuntime {
  constructor({ serverId = 'cn', entries = () => [], revision = () => '', status = () => null, baseNames = () => [], catalog = () => null, analysisRules = null, ensureDictionary = null } = {}) {
    Object.assign(this, { serverId, entriesProvider: entries, revisionProvider: revision, statusProvider: status, baseNames, catalogProvider: catalog, analysisRules, ensureDictionaryProvider: ensureDictionary })
    this.cachedRevision = null
    this.snapshotRevision = null
    this.snapshotValue = null
    this.value = null
    this.dictionary = null
    this._readyPromise = null
    this._readyPromiseRevision = null
    this._rulesEpoch = 0
    this.onAnalysisRulesUpdated = () => {
      this._rulesEpoch += 1
      this.cachedRevision = null
      this.snapshotRevision = null
      this.snapshotValue = null
      this.value = null
      this.dictionary = null
      this._readyPromise = null
      this._readyPromiseRevision = null
    }
    if (this.analysisRules && typeof this.analysisRules.on === 'function') {
      this.analysisRules.on('updated', this.onAnalysisRulesUpdated)
    }
  }

  dispose() {
    if (this.analysisRules && typeof this.analysisRules.off === 'function' && this.onAnalysisRulesUpdated) {
      this.analysisRules.off('updated', this.onAnalysisRulesUpdated)
    } else if (this.analysisRules && typeof this.analysisRules.removeListener === 'function' && this.onAnalysisRulesUpdated) {
      this.analysisRules.removeListener('updated', this.onAnalysisRulesUpdated)
    }
  }

  callRule(methodName, ...args) {
    if (this.analysisRules && typeof this.analysisRules.call === 'function') {
      return this.analysisRules.call(methodName, ...args)
    }
    return BUILTIN_RULES[methodName](...args)
  }

  callOptionalRule(methodName, ...args) {
    if (this.analysisRules && typeof this.analysisRules.callOptional === 'function') {
      return this.analysisRules.callOptional(methodName, ...args)
    }
    if (
      this.analysisRules &&
      typeof this.analysisRules.call === 'function' &&
      typeof this.analysisRules.getEngine?.()?.[methodName] === 'function'
    ) {
      return this.analysisRules.call(methodName, ...args)
    }
    return BUILTIN_RULES[methodName](...args)
  }

  shouldAutoEnsureDictionary() {
    if (this.serverId !== 'international') return false
    const status = typeof this.statusProvider === 'function' ? this.statusProvider() : this.statusProvider
    if (!status || typeof status !== 'object') return false
    return resolveEffectiveGameLanguage({
      serverId: this.serverId,
      localizationStatus: status
    }) !== 'en'
  }

  async ensureDictionary(options = {}) {
    if (this.serverId !== 'international') return { ready: false, skipped: true }
    if (this.revisionProvider?.()) return { ready: true, source: 'cache', revision: String(this.revisionProvider() || '') }
    if (typeof this.ensureDictionaryProvider !== 'function') return { ready: false, skipped: true }
    const result = await this.ensureDictionaryProvider(options)
    if (result?.ready) this.snapshotCurrent()
    return result
  }

  async ensureDictionaryIfNeeded(options = {}) {
    if (!this.shouldAutoEnsureDictionary()) {
      return { ready: false, skipped: true, reason: 'english_client' }
    }
    return this.ensureDictionary(options)
  }

  _buildBaseNameMappings(entries, { validateEntries = false } = {}) {
    const names = new Map()
    const clientNames = new Map()
    const essenceNames = new Set()
    const canonicalEssenceNames = new Set(this.baseNames().filter(name => ESSENCE_NAME_RE.test(String(name))))
    const simplifyCache = new Map()
    const fastSimplify = (value) => {
      if (!value || !CJK_RE.test(value)) return ''
      let cached = simplifyCache.get(value)
      if (cached === undefined) {
        cached = toSimplifiedChinese(value, { from: 'tw', to: 'cn' })
        simplifyCache.set(value, cached)
      }
      return cached
    }
    // 针对纯文本底材名做首条探针：若规则引擎 visibleText 对纯文本保持恒等，避免数万次跨 VM 上下文调用；
    // 若规则引擎改写了纯文本或条目含特殊格式符，仍严格走 callRule('visibleText')。
    let plainVisibleTextIdentity = null
    const resolveVisibleText = (raw) => {
      if (raw === null || raw === undefined || raw === '') return ''
      const text = String(raw)
      if (!text) return ''
      if (SPECIAL_VISIBLE_TEXT_RE.test(text)) {
        return this.callRule('visibleText', text)
      }
      if (plainVisibleTextIdentity === null) {
        const probed = this.callRule('visibleText', text)
        plainVisibleTextIdentity = probed === text
        return probed
      }
      return plainVisibleTextIdentity ? text : this.callRule('visibleText', text)
    }

    for (const entry of entries) {
      if (entry?.kind !== 'dat' || entry.field !== 'Name' || /^\[DO NOT USE\]/i.test(entry.en) ||
          !BASE_ITEM_TYPES_TABLE_RE.test(entry.table)) continue
      if (validateEntries && !validEntry(entry)) continue
      const canonical = resolveVisibleText(entry.en)
      if (!canonical) continue
      const isEssence = ESSENCE_NAME_RE.test(canonical)
      if (isEssence) canonicalEssenceNames.add(canonical)
      // The same localized text can also name a category or an achievement.
      // Only base-item rows can establish an alias for a copied base name.
      const resolvedClient = resolveVisibleText(entry.client)
      const simplifiedClient = resolvedClient && resolvedClient !== entry.cn ? fastSimplify(resolvedClient) : ''
      const resolvedCn = resolveVisibleText(entry.cn)
      const resolvedTw = resolveVisibleText(entry.tw)
      const simplifiedTw = resolvedTw && resolvedTw !== resolvedCn ? fastSimplify(resolvedTw) : ''
      if (resolvedClient) {
        if (!clientNames.has(resolvedClient)) clientNames.set(resolvedClient, new Set())
        clientNames.get(resolvedClient).add(canonical)
      }
      const aliasSet = new Set([canonical, resolvedClient, simplifiedClient, resolvedCn, resolvedTw, simplifiedTw].filter(Boolean))
      for (const alias of aliasSet) {
        if (!names.has(alias)) names.set(alias, new Set())
        names.get(alias).add(canonical)
        if (isEssence) essenceNames.add(alias)
      }
    }

    const resolveAliasCanonical = (alias, candidates) => {
      if (candidates.size === 1) return [...candidates][0]
      const clientCandidates = clientNames.get(alias)
      if (clientCandidates && clientCandidates.size === 1) return [...clientCandidates][0]
      return null
    }

    const nameAliases = {}
    for (const [alias, candidates] of names) {
      const winner = resolveAliasCanonical(alias, candidates)
      if (winner) nameAliases[alias] = winner
    }

    return {
      nameAliases,
      canonicalEssenceNames: [...canonicalEssenceNames],
      // 同一译名对应多个精华时不能作为身份依据，否则预检会放行错误精华。
      essenceNames: [...essenceNames].filter(alias => {
        const winner = resolveAliasCanonical(alias, names.get(alias) || new Set())
        return Boolean(winner && ESSENCE_NAME_RE.test(winner))
      })
    }
  }

  _collectStructureSubset(rawEntries) {
    let baseAliases
    try {
      const probed = this.callRule('localizationStructureAliases', null)
      baseAliases = probed && typeof probed === 'object' ? probed : BUILTIN_RULES.localizationStructureAliases(null)
    } catch {
      baseAliases = BUILTIN_RULES.localizationStructureAliases(null)
    }
    const canonicalTargets = new Set(Object.values(baseAliases || {}))
    const directSet = new Set()
    const candidateValues = new Set()

    const fastVisible = (raw) => {
      if (raw === null || raw === undefined || raw === '') return ''
      const text = String(raw)
      if (!text) return ''
      return SPECIAL_VISIBLE_TEXT_RE.test(text) ? visibleText(text) : text
    }
    const recordCandidate = (raw) => {
      const value = fastVisible(raw)
      if (!value) return
      candidateValues.add(value)
      if (value.includes('\n')) {
        for (const line of value.split('\n')) {
          if (line) candidateValues.add(line)
        }
      }
    }

    const simplifyCache = new Map()
    const fastSimplify = (value) => {
      if (!value || !CJK_RE.test(value)) return ''
      let cached = simplifyCache.get(value)
      if (cached === undefined) {
        cached = toSimplifiedChinese(value, { from: 'tw', to: 'cn' })
        simplifyCache.set(value, cached)
      }
      return cached
    }

    // 第一遍：收集所有能直接命中结构规范词与 ClientStrings 结构项的条目，并记录其所有译名候选。
    for (const entry of rawEntries) {
      if (!entry?.table || !entry.id || !entry.field) continue
      if (entry.kind !== 'dat' && entry.kind !== 'stat') continue
      let hit = false
      if (entry.kind === 'dat' && CLIENT_STRINGS_TABLE_RE.test(entry.table) && STRUCTURE_CLIENT_STRING_IDS.has(entry.id)) {
        hit = true
      } else {
        const en = fastVisible(entry.en)
        if (!en) continue
        if (canonicalTargets.has(en) || (en.includes('\n') && en.split('\n').some(line => canonicalTargets.has(line)))) {
          hit = true
        }
      }
      if (!hit || !validEntry(entry)) continue
      directSet.add(entry)
      recordCandidate(entry.client)
      if (entry.client && entry.client !== entry.cn && CJK_RE.test(entry.client)) {
        recordCandidate(fastSimplify(entry.client))
      }
      recordCandidate(entry.cn)
      recordCandidate(entry.tw)
      if (entry.tw && entry.tw !== entry.cn && CJK_RE.test(entry.tw)) {
        recordCandidate(fastSimplify(entry.tw))
      }
    }

    // 第二遍：把任何译名与上述候选发生冲突的其他条目一并保留，确保多义过滤结果与全量词典零差异。
    const matchesCandidate = (raw) => {
      if (!raw) return false
      if (candidateValues.has(raw)) return true
      if (!SPECIAL_VISIBLE_TEXT_RE.test(raw)) return false
      const value = visibleText(raw)
      if (!value) return false
      if (candidateValues.has(value)) return true
      return value.includes('\n') && value.split('\n').some(line => candidateValues.has(line))
    }

    const subset = []
    for (const entry of rawEntries) {
      if (directSet.has(entry)) {
        subset.push(entry)
        continue
      }
      if (!entry?.table || !entry.id || !entry.field) continue
      if (entry.kind !== 'dat' && entry.kind !== 'stat') continue
      let collide = matchesCandidate(entry.client) || matchesCandidate(entry.cn) || matchesCandidate(entry.tw)
      if (!collide && entry.client && entry.client !== entry.cn && CJK_RE.test(entry.client)) {
        collide = matchesCandidate(fastSimplify(entry.client))
      }
      if (!collide && entry.tw && entry.tw !== entry.cn && CJK_RE.test(entry.tw)) {
        collide = matchesCandidate(fastSimplify(entry.tw))
      }
      if (collide && validEntry(entry)) subset.push(entry)
    }
    return subset
  }

  _buildPythonRulesSnapshot() {
    return this.analysisRules && typeof this.analysisRules.getPythonRulesSnapshot === 'function'
      ? this.analysisRules.getPythonRulesSnapshot()
      : sanitizePythonRulesSnapshot(this.callOptionalRule('getPythonRulesSnapshot'))
  }

  _buildSnapshotValue(revision, rawEntries, { dictionary = null, alreadyValidated = false } = {}) {
    const isIntl = this.serverId === 'international'
    let structureAliases
    let templateEntries = rawEntries
    if (dictionary) {
      structureAliases = this.callRule('localizationStructureAliases', dictionary)
    } else if (isIntl && revision && rawEntries.length > SNAPSHOT_STRUCTURE_FILTER_THRESHOLD) {
      const structureSubset = this._collectStructureSubset(rawEntries)
      const miniDictionary = this.callRule('createLocalizationDictionary', structureSubset)
      structureAliases = this.callRule('localizationStructureAliases', miniDictionary)
      templateEntries = rawEntries.filter(entry =>
        entry?.kind === 'dat' && entry.field === 'Text' && CLIENT_STRINGS_TABLE_RE.test(entry.table) &&
        (alreadyValidated || validEntry(entry))
      )
    } else {
      const validated = alreadyValidated ? rawEntries : rawEntries.filter(validEntry)
      const miniDictionary = this.callRule('createLocalizationDictionary', validated)
      structureAliases = this.callRule('localizationStructureAliases', miniDictionary)
      templateEntries = validated
    }

    const baseMappings = this._buildBaseNameMappings(rawEntries, { validateEntries: !alreadyValidated })
    return {
      serverId: this.serverId,
      revision,
      structureAliases,
      ...baseMappings,
      visceraNameTemplates: isIntl
        ? [...DEFAULT_VISCERA_NAME_TEMPLATES.map(({ grade, en }) => ({ grade, en })), ...this.callRule('visceraNameTemplates', templateEntries)]
        : DEFAULT_VISCERA_NAME_TEMPLATES,
      itemNamePrefixTemplates: isIntl
        ? this.callRule('itemNamePrefixTemplates', templateEntries)
        : DEFAULT_ITEM_NAME_PREFIX_TEMPLATES,
      pythonRules: this._buildPythonRulesSnapshot()
    }
  }

  snapshotCurrent() {
    const revision = this.serverId === 'international' ? String(this.revisionProvider() || '') : ''
    if (this.snapshotRevision === revision && this.snapshotValue) return this.snapshotValue
    if (this.cachedRevision === revision && this.value) {
      this.snapshotRevision = revision
      this.snapshotValue = this.value
      return this.snapshotValue
    }
    const rawEntries = this.serverId === 'international' && revision ? (this.entriesProvider() || []) : []
    this.snapshotValue = this._buildSnapshotValue(revision, rawEntries, { dictionary: null, alreadyValidated: false })
    this.snapshotRevision = revision
    return this.snapshotValue
  }

  warmSnapshot() {
    this.snapshotCurrent()
    return true
  }

  async _buildDictionaryAsync(rawEntries, revision, { sliceItems = 800 } = {}) {
    if (this.analysisRules && typeof this.analysisRules.ensureLocalizationDictionaryAsync === 'function') {
      return this.analysisRules.ensureLocalizationDictionaryAsync(rawEntries, { revision, sliceItems })
    }
    if (!this.analysisRules && Array.isArray(rawEntries) && rawEntries.length >= 200) {
      const builder = createLocalizationDictionaryBuilder(rawEntries)
      let res = { done: false }
      while (!res.done) {
        res = builder.step(sliceItems)
        if (!res.done) await new Promise((resolve) => setImmediate(resolve))
      }
      return res.dictionary
    }
    return this.callRule('createLocalizationDictionary', rawEntries)
  }

  async ensureReadyAsync(options = {}) {
    const revision = this.serverId === 'international' ? String(this.revisionProvider() || '') : ''
    if (this.cachedRevision === revision && this.value && this.dictionary) {
      return this.value
    }
    if (this.serverId !== 'international' || !revision) {
      return this.current()
    }
    if (this._readyPromise && this._readyPromiseRevision === revision) {
      return this._readyPromise
    }
    const epochAtStart = this._rulesEpoch
    const task = (async () => {
      const rawEntries = this.entriesProvider() || []
      const dictionary = await this._buildDictionaryAsync(rawEntries, revision, options)
      const latestRevision = String(this.revisionProvider() || '')
      if (epochAtStart !== this._rulesEpoch || latestRevision !== revision) {
        return this.ensureReadyAsync(options)
      }
      if (this.cachedRevision === revision && this.value && this.dictionary) {
        return this.value
      }
      this.dictionary = dictionary
      if (this.snapshotRevision === revision && this.snapshotValue) {
        this.value = {
          ...this.snapshotValue,
          structureAliases: this.callRule('localizationStructureAliases', this.dictionary),
          pythonRules: this._buildPythonRulesSnapshot()
        }
      } else {
        this.value = this._buildSnapshotValue(revision, rawEntries, { dictionary: this.dictionary, alreadyValidated: false })
      }
      this.cachedRevision = revision
      this.snapshotRevision = revision
      this.snapshotValue = this.value
      return this.value
    })().finally(() => {
      if (this._readyPromise === task) {
        this._readyPromise = null
        this._readyPromiseRevision = null
      }
    })
    this._readyPromise = task
    this._readyPromiseRevision = revision
    return task
  }

  current() {
    const revision = this.serverId === 'international' ? String(this.revisionProvider() || '') : ''
    if (this.cachedRevision !== revision) {
      const rawEntries = this.serverId === 'international' && revision ? (this.entriesProvider() || []) : []
      this.dictionary = (this.analysisRules && typeof this.analysisRules.getLocalizationDictionary === 'function')
        ? this.analysisRules.getLocalizationDictionary(rawEntries, { revision })
        : this.callRule('createLocalizationDictionary', rawEntries)
      if (this.snapshotRevision === revision && this.snapshotValue) {
        this.value = {
          ...this.snapshotValue,
          structureAliases: this.callRule('localizationStructureAliases', this.dictionary),
          pythonRules: this._buildPythonRulesSnapshot()
        }
      } else {
        this.value = this._buildSnapshotValue(revision, rawEntries, { dictionary: this.dictionary, alreadyValidated: false })
      }
      this.cachedRevision = revision
      this.snapshotRevision = revision
      this.snapshotValue = this.value
    }
    return this.value
  }

  snapshot() { return structuredClone(this.snapshotCurrent()) }

  assertRevision(revision) {
    const current = this.current()
    if (revision !== undefined && current.revision !== revision) {
      throw Object.assign(new Error('汉化资源已更改，请重新启动任务'), { code: 'LOCALIZATION_CHANGED' })
    }
  }

  formatMissingLocalizationError(error, resolvedStatus) {
    const status = resolvedStatus !== undefined
      ? resolvedStatus
      : (typeof this.statusProvider === 'function' ? this.statusProvider() : this.statusProvider)
    return formatMissingLocalizationError(error, status)
  }

  parseItem(source, revision, options = {}) {
    this.assertRevision(revision)
    const allowUnresolvedModifiers = Boolean(options?.allowUnresolvedModifiers)
    const originalText = recoverGbkSignedCharMojibake(String(source || ''))
    assertSupportedPoe1ItemText(originalText)
    const activeCatalog = typeof this.catalogProvider === 'function' ? this.catalogProvider() : this.catalogProvider
    const resolveStatAmbiguity = activeCatalog
      ? (candidates, { type = 'explicit' } = {}) => {
          const matched = []
          for (const candidate of candidates) {
            const resolved = this.callRule('resolveCatalogStat', activeCatalog, stripRangeAnnotation(candidate), type)
            if (resolved.candidates.length > 0) matched.push({ candidate, ids: resolved.candidates.map(item => item.id) })
          }
          if (matched.length === 1) return matched[0].candidate
          if (matched.length > 1) {
            const uniqueIds = new Set(matched.flatMap(item => item.ids))
            if (uniqueIds.size === 1) return matched[0].candidate
          }
          return null
        }
      : null
    let resolved
    if (this.serverId === 'international') {
      const resolveOptions = {
        ...(activeCatalog ? { catalog: activeCatalog, resolveStatAmbiguity } : {}),
        ...(allowUnresolvedModifiers ? { allowUnresolvedModifiers: true } : {})
      }
      try {
        resolved = this.dictionary.resolve(originalText, resolveOptions)
      } catch (error) {
        if (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED') {
          if (!this.current().revision) {
            const status = typeof this.statusProvider === 'function' ? this.statusProvider() : this.statusProvider
            if (status && typeof status === 'object') {
              throw this.formatMissingLocalizationError(error, status)
            }
          }
          if (error.code === 'LOCALIZATION_UNRESOLVED' && typeof error.message === 'string' && error.message.includes('，已阻止省略条件查询：')) {
            throw Object.assign(
              new Error(error.message.replace('，已阻止省略条件查询：', '：')),
              { code: error.code, details: error.details, cause: error }
            )
          }
        }
        throw error
      }
    } else {
      resolved = { text: originalText }
    }
    const canonicalText = resolved.text
    const item = this.callRule('parseItemInfo', canonicalText)
    if (!item) return item
    if (this.serverId === 'international' && ['异界地图', '地图'].includes(item.category) && item.baseName === '地图') {
      const lines = canonicalText.split(/\r?\n/)
      const header = lines.slice(0, Math.max(0, lines.findIndex(line => /^-{3,}$/.test(line.trim()))))
      const mapHeader = header.filter(line => line.trim() && !/[:：]/.test(line)).at(-1)?.trim()
      item.baseName = (mapHeader && (this.callRule('stripItemNameBasePrefixes', mapHeader, { isMap: true }) || mapHeader)) || item.baseName
    }
    if (this.serverId === 'international' && item.rarity === '魔法') {
      const lines = canonicalText.split(/\r?\n/)
      const separator = lines.findIndex(line => /^-{3,}$/.test(line.trim()))
      const names = lines.slice(0, separator).filter(line => line.trim() && !/[:：]/.test(line))
      // 独立底材行已由身份解析确认，不能再次把底材自身的词剥成词缀。
      item.baseName = resolved.magicBaseName || this.dictionary.resolveMagicBaseName(
        item.baseName || item.name, names.length > 1 ? [] : lines, this.baseNames())
    }
    item.originalText = originalText
    item.canonicalText = canonicalText
    item.modTextAliases = {}
    if (this.serverId === 'international') {
      const aliasesForType = (text, type) => this.dictionary.aliasesFor(
        text,
        resolveStatAmbiguity ? { resolveStatAmbiguity: candidates => resolveStatAmbiguity(candidates, { type }) } : {}
      )
      const aliasesForModifier = (text, type) => {
        const baseAliases = aliasesForType(text, type)
        if (!String(text || '').includes('\n') || baseAliases.some(value => value !== text && CJK_RE.test(value))) {
          return baseAliases
        }
        const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        if (lines.length < 2) return baseAliases
        const segments = []
        let anyLocalized = false
        let start = 0
        while (start < lines.length) {
          let matched = null
          const maxEnd = Math.min(lines.length, start + MAX_MULTILINE_CHUNK_LINES)
          for (let end = maxEnd; end > start; end -= 1) {
            if (start === 0 && end === lines.length) continue
            const chunk = lines.slice(start, end).join('\n')
            const cjkAliases = aliasesForType(chunk, type).filter(value => value !== chunk && CJK_RE.test(value))
            if (cjkAliases.length) {
              matched = { end, options: [...new Set(cjkAliases)] }
              break
            }
          }
          if (matched) {
            segments.push(matched.options)
            anyLocalized = true
            start = matched.end
          } else {
            segments.push([lines[start]])
            start += 1
          }
        }
        if (!anyLocalized) return baseAliases
        return [...new Set([...baseAliases, ...combineMultilineAliases(segments)])]
      }
      for (const modifier of item.modifiers || []) {
        modifier.textAliases = aliasesForModifier(modifier.text, statTypeForModifier(modifier))
        const originalName = modifier.name
        try {
          modifier.name = this.dictionary.toEnglish(modifier.name)
        } catch (error) {
          // 名称不是效果身份；同名翻译保留原文，不能任取候选影响匹配。
          if (error.code !== 'LOCALIZATION_AMBIGUOUS') throw error
        }
        modifier.nameAliases = [...new Set([originalName, ...this.dictionary.aliasesFor(modifier.name)])]
      }
      for (const [list, type] of [[item.explicitMods, 'explicit'], [item.implicitMods, 'implicit'], [item.craftedMods, 'crafted']]) {
        for (const text of list || []) {
          item.modTextAliases[text] = aliasesForType(text, type)
        }
      }
    }
    if (Array.isArray(resolved.unresolvedModifierLines) && resolved.unresolvedModifierLines.length) {
      item.unresolvedModifierLines = [...resolved.unresolvedModifierLines]
    }
    return this.callRule('applyCraftingDisplay', item, { source: originalText, lineMappings: resolved.lineMappings, dictionary: this.dictionary })
  }
}
