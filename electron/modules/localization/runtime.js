import { createHash } from 'node:crypto'
import { createLocalizationDictionary, localizationStructureAliases, visibleText } from './text.js'
import { parseItemInfo } from '../item/parser.js'
import { applyCraftingDisplay } from '../item/craftingDisplay.js'
import { DEFAULT_VISCERA_NAME_TEMPLATES, visceraNameTemplates } from './viscera.js'
import { itemNamePrefixTemplates } from './itemNamePrefixes.js'
import { DEFAULT_ITEM_NAME_PREFIX_TEMPLATES, stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { getPythonRulesSnapshot, sanitizePythonRulesSnapshot } from '../../../shared/currencyIdentityRules.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { resolveCatalogStat } from '../priceCheck/catalog.js'

const validEntry = entry => entry?.en && (!entry.sourceHash || entry.sourceHash === createHash('sha256').update(entry.en).digest('hex'))
const stripRangeAnnotation = value => String(value || '').replace(/(-?\d+(?:\.\d+)?)[（(](-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)[）)]/g, '$1')
const BUILTIN_RULES = {
  createLocalizationDictionary,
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

// Providers must come from LocalizationService: downloaded candidates are never runtime mappings.
export function formatMissingLocalizationError(error, status) {
  let message = '当前为国际服模式且未启用流放助手内置汉化，无法解析中文文本（不支持第三方汉化包）；请先在「游戏汉化」页面应用助手简体汉化，或恢复英文原版客户端后再试'
  if (status?.mappingState === 'unavailable') {
    message = status.mappingWarning
      ? `国际服汉化映射已失效：${status.mappingWarning}`
      : '国际服汉化映射已失效，请先在「游戏汉化」页面重新切简体后再试'
  } else if (status?.mode === 'traditional') {
    message = '当前游戏为繁体中文且未加载简体映射词库，国际服自动处理暂不支持繁体文本；请在「游戏汉化」页面切换为简体或恢复英文原版后再试'
  }
  return Object.assign(new Error(message), { code: 'LOCALIZATION_UNAVAILABLE', cause: error })
}

export class LocalizationRuntime {
  constructor({ serverId = 'cn', entries = () => [], revision = () => '', status = () => null, baseNames = () => [], catalog = () => null, analysisRules = null } = {}) {
    Object.assign(this, { serverId, entriesProvider: entries, revisionProvider: revision, statusProvider: status, baseNames, catalogProvider: catalog, analysisRules })
    this.cachedRevision = null
    this.onAnalysisRulesUpdated = () => {
      this.cachedRevision = null
      this.dictionary = null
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

  current() {
    const revision = this.serverId === 'international' ? String(this.revisionProvider() || '') : ''
    if (this.cachedRevision !== revision) {
      const entries = this.serverId === 'international' && revision ? this.entriesProvider().filter(validEntry) : []
      this.dictionary = this.callRule('createLocalizationDictionary', entries)
      const names = new Map()
      const essenceNames = new Set()
      const essencePattern = /^(?:(?:Whispering|Muttering|Weeping|Wailing|Screaming|Shrieking|Deafening) )?Essence of .+$/i
      const canonicalEssenceNames = new Set(this.baseNames().filter(name => essencePattern.test(String(name))))
      for (const entry of entries) {
        if (entry.kind !== 'dat' || entry.field !== 'Name' || /^\[DO NOT USE\]/i.test(entry.en) ||
            !/(?:^|[/\\])baseitemtypes(?:\.[a-z0-9]+)?$/i.test(entry.table)) continue
        const canonical = this.callRule('visibleText', entry.en)
        if (!canonical) continue
        const isEssence = essencePattern.test(canonical)
        if (isEssence) canonicalEssenceNames.add(canonical)
        // The same localized text can also name a category or an achievement.
        // Only base-item rows can establish an alias for a copied base name.
        for (const alias of [canonical, this.callRule('visibleText', entry.cn), this.callRule('visibleText', entry.tw)].filter(Boolean)) {
          if (!names.has(alias)) names.set(alias, new Set())
          names.get(alias).add(canonical)
          if (isEssence) essenceNames.add(alias)
        }
      }
      this.value = {
        serverId: this.serverId,
        revision,
        structureAliases: this.callRule('localizationStructureAliases', this.dictionary),
        nameAliases: Object.fromEntries([...names].filter(([, candidates]) => candidates.size === 1).map(([alias, candidates]) => [alias, [...candidates][0]])),
        visceraNameTemplates: this.serverId === 'international'
          ? [...DEFAULT_VISCERA_NAME_TEMPLATES.map(({ grade, en }) => ({ grade, en })), ...this.callRule('visceraNameTemplates', entries)]
          : DEFAULT_VISCERA_NAME_TEMPLATES,
        itemNamePrefixTemplates: this.serverId === 'international'
          ? this.callRule('itemNamePrefixTemplates', entries)
          : DEFAULT_ITEM_NAME_PREFIX_TEMPLATES,
        canonicalEssenceNames: [...canonicalEssenceNames],
        // 同一译名对应多个精华时不能作为身份依据，否则预检会放行错误精华。
        essenceNames: [...essenceNames].filter(alias => names.get(alias)?.size === 1),
        pythonRules: this.analysisRules && typeof this.analysisRules.getPythonRulesSnapshot === 'function'
          ? this.analysisRules.getPythonRulesSnapshot()
          : sanitizePythonRulesSnapshot(this.callOptionalRule('getPythonRulesSnapshot'))
      }
      this.cachedRevision = revision
    }
    return this.value
  }

  snapshot() { return structuredClone(this.current()) }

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

  parseItem(source, revision) {
    this.assertRevision(revision)
    const originalText = String(source || '')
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
      try {
        resolved = this.dictionary.resolve(originalText, activeCatalog ? { catalog: activeCatalog, resolveStatAmbiguity } : {})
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
      for (const modifier of item.modifiers || []) {
        modifier.textAliases = aliasesForType(modifier.text, statTypeForModifier(modifier))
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
    return this.callRule('applyCraftingDisplay', item, { source: originalText, lineMappings: resolved.lineMappings, dictionary: this.dictionary })
  }
}
