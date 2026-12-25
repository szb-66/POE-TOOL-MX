import { normalizeBudget, slotLabel } from '../../../shared/pobAdvisor.js'
import { resolveCatalogStat } from '../priceCheck/catalog.js'
import { isCatalogEntryAvailableForProvider, isCatalogStatQueryable } from '../priceCheck/catalogCore.js'
import { annotateAsymptoticEhpDelta, evaluateConstraints } from './constraintGuard.js'
import { pobLocalizer } from './localizer.js'
import { loadCnTradeCatalog, loadEnglishTradeCatalog } from './slotMods.js'

export const WATCHERS_EYE_AURA_ZH = Object.freeze({
  Hatred: '憎恨',
  Determination: '坚定',
  Grace: '优雅',
  Precision: '精准',
  Wrath: '雷霆',
  Anger: '愤怒',
  Zealotry: '狂热',
  Malevolence: '怨毒',
  Pride: '骄傲',
  Discipline: '纪律',
  Clarity: '清晰',
  Vitality: '活力',
  Haste: '迅捷',
  'Purity of Elements': '元素净化',
  'Purity of Fire': '火焰净化',
  'Purity of Ice': '冰霜净化',
  'Purity of Lightning': '闪电净化'
})

const STATUS_MAP = Object.freeze({
  instant: 'securable',
  online: 'online',
  any: 'any'
})

const catalogIndexCache = new WeakMap()

function getCatalogIndex(catalog) {
  if (!catalog || typeof catalog !== 'object') return null
  let cached = catalogIndexCache.get(catalog)
  if (cached) return cached
  const queryableIds = new Set()
  const matcherById = new Map()
  for (const entry of catalog.stats || []) {
    if (!isCatalogEntryAvailableForProvider(catalog, entry)) continue
    const matcher = entry.matchers?.[0] || ''
    for (const rawIds of Object.values(entry.ids || {})) {
      const ids = Array.isArray(rawIds) ? rawIds : [rawIds]
      for (const id of ids) {
        if (!id) continue
        if (isCatalogStatQueryable(catalog, id)) {
          queryableIds.add(id)
        }
        if (matcher && !matcherById.has(id)) {
          matcherById.set(id, matcher)
        }
      }
    }
  }
  cached = { queryableIds, matcherById }
  catalogIndexCache.set(catalog, cached)
  return cached
}

export function localizeWatchersEyeAura(auraEn) {
  const key = String(auraEn || '').trim()
  if (!key) return ''
  return WATCHERS_EYE_AURA_ZH[key] || pobLocalizer.skill(key) || key
}

function renderTemplateWithNumbers(template, sourceText) {
  if (!template) return ''
  const nums = (String(sourceText || '').match(/[+-]?\d+(?:\.\d+)?/g) || [])
    .map(v => Number(v))
    .filter(Number.isFinite)
  if (!nums.length || !template.includes('#')) return template
  let idx = 0
  return template.replace(/#/g, () => {
    const val = nums[idx++]
    return val !== undefined ? String(Math.abs(val)) : '#'
  })
}

/**
 * Resolve a Watcher's Eye mod's official trade stat ID across CN & International catalogs.
 * Primary path: exact PoB tradeHash -> `explicit.stat_<hash>`.
 * Fallback path: text matching via `resolveCatalogStat` if a hash differs.
 */
export function resolveWatchersEyeModCatalogInfo(mod, { intlCatalog = null, cnCatalog = null, serverId = '' } = {}) {
  const rawHashes = Array.isArray(mod?.tradeHashes) && mod.tradeHashes.length
    ? mod.tradeHashes
    : (mod?.tradeHash ? [mod.tradeHash] : [])
  const candidateIds = rawHashes
    .map(h => String(h || '').trim())
    .filter(Boolean)
    .map(h => (h.startsWith('explicit.') ? h : `explicit.stat_${h}`))

  const intlIndex = getCatalogIndex(intlCatalog)
  const cnIndex = getCatalogIndex(cnCatalog)
  const targetIndex = serverId === 'cn' ? (cnIndex || intlIndex) : (intlIndex || cnIndex)

  let matchedStatId = ''
  let matchedBy = 'none'

  // 1. Direct PoB tradeHash lookup
  for (const statId of candidateIds) {
    if (!targetIndex || targetIndex.queryableIds.has(statId)) {
      matchedStatId = statId
      matchedBy = 'hash'
      break
    }
  }

  // 2. Fallback text matching against English catalog (and verify against target server)
  const sampleText = String(mod?.rolledLine || mod?.template || '').trim()
  if (!matchedStatId && sampleText && intlCatalog) {
    const res = resolveCatalogStat(intlCatalog, sampleText, 'explicit', { category: 'Jewel', localDomain: 'none' })
    const candId = res?.match?.id || ''
    if (candId && (!targetIndex || targetIndex.queryableIds.has(candId))) {
      matchedStatId = candId
      matchedBy = 'text_fallback'
    }
  }

  const cnQueryable = Boolean(matchedStatId && (!cnIndex || cnIndex.queryableIds.has(matchedStatId)))
  const intlQueryable = Boolean(matchedStatId && (!intlIndex || intlIndex.queryableIds.has(matchedStatId)))
  const queryable = serverId === 'cn' ? cnQueryable : (serverId ? intlQueryable : Boolean(matchedStatId))

  const zhTemplate = (matchedStatId && cnIndex?.matcherById.get(matchedStatId)) || ''
  const textZh = zhTemplate
    ? renderTemplateWithNumbers(zhTemplate, mod?.rolledLine || mod?.template || '')
    : pobLocalizer.modLine(mod?.rolledLine || mod?.template || '')

  return {
    statId: matchedStatId || candidateIds[0] || '',
    queryable,
    cnQueryable,
    intlQueryable,
    matchedBy,
    textZh: textZh || String(mod?.rolledLine || mod?.template || '')
  }
}

/**
 * Build official PoE Trade search query payload for Watcher's Eye with 1 or 2 stat filters.
 */
export function buildWatchersEyeTradeQuery({
  statIds = [],
  budgetDivine = null,
  statusOption = 'instant',
  language = 'en'
} = {}) {
  const cleanIds = [...new Set((Array.isArray(statIds) ? statIds : []).map(s => String(s || '').trim()).filter(Boolean))]
  const isZh = language === 'zh-CN'
  const safeBudget = normalizeBudget(budgetDivine)
  const tradeFilters = {
    sale_type: { option: 'priced' }
  }
  if (safeBudget != null) {
    tradeFilters.price = { option: 'divine', max: safeBudget }
  }

  return {
    query: {
      status: { option: STATUS_MAP[statusOption] || 'securable' },
      name: isZh ? '守望之眼' : "Watcher's Eye",
      type: isZh ? '三相珠宝' : 'Prismatic Jewel',
      stats: [
        {
          type: 'and',
          filters: cleanIds.map(id => ({ id }))
        }
      ],
      filters: {
        type_filters: {
          filters: {
            category: { option: 'jewel.base' },
            rarity: { option: 'unique' }
          }
        },
        trade_filters: {
          filters: tradeFilters
        }
      }
    },
    sort: { price: 'asc' }
  }
}

export function buildWatchersEyeDirectSearchUrl({ origin = '', league = '', queryPayload = null } = {}) {
  const safeOrigin = String(origin || '').replace(/\/+$/, '')
  const safeLeague = String(league || '').trim()
  if (!safeOrigin || !safeLeague || !queryPayload) return ''
  const encodedQ = encodeURIComponent(JSON.stringify(queryPayload))
  return `${safeOrigin}/trade/search/${encodeURIComponent(safeLeague)}?q=${encodedQ}`
}

function buildTargetMeta(raw) {
  const mode = raw?.targetMode || 'virtual_socket'
  const slotName = raw?.targetSlotName || ''
  const slotZh = slotName ? slotLabel(slotName) : ''

  if (mode === 'replace_existing_we') {
    const cur = raw?.currentWatchersEye
    const rawImplicits = Array.isArray(raw?.preservedImplicits) && raw.preservedImplicits.length
      ? raw.preservedImplicits
      : (Array.isArray(cur?.implicits) ? cur.implicits : [])
    const displayImplicits = Array.isArray(cur?.implicitsDisplay) && cur.implicitsDisplay.length
      ? cur.implicitsDisplay
      : rawImplicits.map(line => String(line || '').replace(/\{[^}]+\}/g, '').trim()).filter(Boolean)
    const rawEnchants = Array.isArray(cur?.enchants) ? cur.enchants : []
    const nonAuraSet = new Set([
      ...rawImplicits,
      ...displayImplicits,
      ...rawEnchants
    ])
    const fixedModsZh = (cur?.mods || [])
      .filter(line => /^\d+% increased maximum (?:Life|Energy Shield|Mana)$/i.test(line))
      .map(line => pobLocalizer.modLine(line))
    const modsZh = (cur?.mods || [])
      .filter(line => !nonAuraSet.has(line) && !/^\d+% increased maximum (?:Life|Energy Shield|Mana)$/i.test(line))
      .map(line => pobLocalizer.modLine(line))
    const implicitsZh = displayImplicits.map(line => pobLocalizer.modLine(line))
    const preservedImplicits = implicitsZh.length > 0
    return {
      targetMode: mode,
      targetModeLabel: '替换当前守望之眼',
      targetHint: preservedImplicits
        ? `受「全角色限 1 颗」规则约束，已锁定替换当前 ${slotZh || '三相孔'}；本地排行按三相中位值（5% 生命/护盾/魔力 + 词缀中位 Roll）并沿用原三相腐化基底做纯词缀对照，点击「试算在售」按市集真实 Roll 与基底实算`
        : `受「全角色限 1 颗」规则约束，已锁定替换当前 ${slotZh || '三相孔'}；本地排行按三相中位值（5% 生命/护盾/魔力 + 词缀中位 Roll）对比，点击「试算在售」按市集真实 Roll 实算`,
      currentWatchersEye: cur
        ? {
            ...cur,
            slotLabel: slotZh,
            nameZh: pobLocalizer.itemName(cur.name) || '守望之眼',
            fixedModsZh,
            implicits: rawImplicits,
            implicitsDisplay: displayImplicits,
            implicitsZh,
            preservedImplicits,
            modsZh
          }
        : null,
      replacedJewel: null
    }
  }

  if (mode === 'empty_socket') {
    return {
      targetMode: mode,
      targetModeLabel: '使用空置普通珠宝孔',
      targetHint: `优先选用已点亮的空置普通珠宝孔（${slotZh}），绝不占用深渊插槽`,
      currentWatchersEye: null,
      replacedJewel: null
    }
  }

  if (mode === 'replace_rare') {
    const rep = raw?.replacedJewel
    const repNameZh = rep ? (pobLocalizer.itemName(rep.name) || pobLocalizer.itemName(rep.baseName) || rep.name || '稀有珠宝') : '稀有珠宝'
    return {
      targetMode: mode,
      targetModeLabel: `替换最弱稀有珠宝（${slotZh}）`,
      targetHint: `以替换损失最小且不崩抗性/属性的普通珠宝「${repNameZh}」为基准（绝不替换暗金珠宝）`,
      currentWatchersEye: null,
      replacedJewel: rep
        ? {
            ...rep,
            slotLabel: slotZh,
            nameZh: repNameZh,
            modsZh: (rep.mods || []).map(line => pobLocalizer.modLine(line))
          }
        : null
    }
  }

  return {
    targetMode: 'virtual_socket',
    targetModeLabel: '需先点出 1 个普通珠宝插槽',
    targetHint: raw?.constraintSkippedRareCount > 0
      ? '现有普通珠宝均承担关键抗性/属性且无空孔，以下为虚拟新增 1 个普通珠宝孔的理论收益（需先补缺口或再点出 1 个普通珠宝插槽）'
      : '当前已点亮珠宝孔全被核心暗金占满且无空孔，以下为虚拟新增 1 个普通珠宝孔的理论收益（需先点出 1 个普通珠宝插槽）',
    currentWatchersEye: null,
    replacedJewel: null
  }
}

export async function enrichWatchersEyeReport(raw, {
  server = null,
  league = '',
  preferences = {},
  intlCatalog = null,
  cnCatalog = null,
  resistanceProfile = null,
  snapshot = null
} = {}) {
  if (!raw || typeof raw !== 'object') return null

  let resolvedIntl = intlCatalog
  let resolvedCn = cnCatalog
  if (!resolvedIntl || !resolvedCn) {
    const [loadedIntl, loadedCn] = await Promise.all([
      resolvedIntl ? Promise.resolve(resolvedIntl) : loadEnglishTradeCatalog().catch(() => null),
      resolvedCn ? Promise.resolve(resolvedCn) : loadCnTradeCatalog().catch(() => null)
    ])
    resolvedIntl = loadedIntl
    resolvedCn = loadedCn
  }

  const serverId = server?.id || ''
  const language = server?.language || (serverId === 'cn' ? 'zh-CN' : 'en')
  const origin = server?.origin || (serverId === 'cn' ? 'https://poe.game.qq.com' : 'https://www.pathofexile.com')
  const budgetDivine = normalizeBudget(preferences?.budgetDivine)
  const statusOption = preferences?.tradeOnlineStatus || 'instant'
  const guardOptions = {
    ...(resistanceProfile ? { resistanceProfile } : {}),
    ...(snapshot ? { snapshot } : {})
  }
  const targetMeta = buildTargetMeta(raw)
  const canApplyPatch = targetMeta.targetMode !== 'virtual_socket' && Boolean(raw.targetSlotName)

  const activeAuras = (raw.activeAuras || []).map(aura => ({
    nameEn: aura,
    nameZh: localizeWatchersEyeAura(aura)
  }))
  const excludedVaalOnlyAuras = (raw.excludedVaalOnlyAuras || []).map(aura => ({
    nameEn: aura,
    nameZh: localizeWatchersEyeAura(aura)
  }))

  const singleMods = (raw.singleMods || []).map(item => {
    const catInfo = resolveWatchersEyeModCatalogInfo(item, {
      intlCatalog: resolvedIntl,
      cnCatalog: resolvedCn,
      serverId
    })
    const annotatedDelta = annotateAsymptoticEhpDelta(item.delta, item.before, item.after)
    const check = evaluateConstraints({
      before: item.before,
      after: item.after,
      delta: annotatedDelta,
      options: guardOptions,
      preferences
    })
    const statIds = catInfo.queryable && catInfo.statId ? [catInfo.statId] : []
    const tradeQuery = statIds.length
      ? buildWatchersEyeTradeQuery({ statIds, budgetDivine, statusOption, language })
      : null
    const tradeSearchUrl = tradeQuery
      ? buildWatchersEyeDirectSearchUrl({ origin, league, queryPayload: tradeQuery })
      : ''

    return {
      comboId: `we:single:${item.modId}`,
      kind: 'single',
      modId: item.modId,
      group: item.group,
      aura: item.aura,
      auraZh: localizeWatchersEyeAura(item.aura),
      auras: [{ nameEn: item.aura, nameZh: localizeWatchersEyeAura(item.aura) }],
      template: item.template,
      rolledLine: item.rolledLine,
      textZh: catInfo.textZh,
      modLinesZh: [catInfo.textZh],
      tradeHash: item.tradeHash || '',
      statIds,
      tradeQueryable: statIds.length > 0,
      matchedBy: catInfo.matchedBy,
      tradeQuery,
      tradeSearchUrl,
      delta: annotatedDelta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      marginalScore: Number(item.marginalScore) || 0,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: canApplyPatch && item.rawText
        ? {
            type: 'equipJewel',
            slotName: raw.targetSlotName,
            nodeId: raw.targetNodeId ?? null,
            rawText: item.rawText
          }
        : null
    }
  })

  const doubleMods = (raw.doubleMods || []).map(pair => {
    const resolvedPairMods = (pair.mods || []).map(m => {
      const catInfo = resolveWatchersEyeModCatalogInfo(m, {
        intlCatalog: resolvedIntl,
        cnCatalog: resolvedCn,
        serverId
      })
      return {
        modId: m.modId,
        group: m.group,
        aura: m.aura,
        auraZh: localizeWatchersEyeAura(m.aura),
        template: m.template,
        rolledLine: m.rolledLine,
        textZh: catInfo.textZh,
        tradeHash: m.tradeHash || '',
        statId: catInfo.statId,
        queryable: catInfo.queryable,
        matchedBy: catInfo.matchedBy
      }
    })
    const annotatedDelta = annotateAsymptoticEhpDelta(pair.delta, pair.before, pair.after)
    const check = evaluateConstraints({
      before: pair.before,
      after: pair.after,
      delta: annotatedDelta,
      options: guardOptions,
      preferences
    })
    const allQueryable = resolvedPairMods.length === 2 && resolvedPairMods.every(m => m.queryable && m.statId)
    const statIds = allQueryable ? [...new Set(resolvedPairMods.map(m => m.statId))] : []
    const tradeQuery = statIds.length >= 2
      ? buildWatchersEyeTradeQuery({ statIds, budgetDivine, statusOption, language })
      : null
    const tradeSearchUrl = tradeQuery
      ? buildWatchersEyeDirectSearchUrl({ origin, league, queryPayload: tradeQuery })
      : ''

    const uniqueAuraNames = []
    const seenAura = new Set()
    for (const m of resolvedPairMods) {
      if (m.aura && !seenAura.has(m.aura)) {
        seenAura.add(m.aura)
        uniqueAuraNames.push({ nameEn: m.aura, nameZh: m.auraZh })
      }
    }

    return {
      comboId: `we:double:${pair.pairId}`,
      kind: 'double',
      pairId: pair.pairId,
      mods: resolvedPairMods,
      auras: uniqueAuraNames,
      modLinesZh: resolvedPairMods.map(m => m.textZh),
      tradeHashes: pair.tradeHashes || [],
      statIds,
      tradeQueryable: statIds.length >= 2,
      tradeQuery,
      tradeSearchUrl,
      delta: annotatedDelta,
      score: check.score,
      effectiveScore: check.effectiveScore ?? check.score,
      passed: check.passed,
      violations: check.violations,
      warnings: check.warnings,
      patch: canApplyPatch && pair.rawText
        ? {
            type: 'equipJewel',
            slotName: raw.targetSlotName,
            nodeId: raw.targetNodeId ?? null,
            rawText: pair.rawText
          }
        : null
    }
  })

  return {
    activeAuras,
    excludedVaalOnlyAuras,
    ...targetMeta,
    targetSlotName: raw.targetSlotName || '',
    targetSlotLabel: raw.targetSlotName ? slotLabel(raw.targetSlotName) : '',
    targetNodeId: raw.targetNodeId ?? null,
    singleMods,
    doubleMods,
    evaluatedCount: Number(raw.evaluatedCount) || 0,
    elapsedMs: Number(raw.elapsedMs) || 0
  }
}
