import { parseItemInfo } from './parser.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { buildCraftingAffixPayload } from './craftingAffixPayload.js'
import { evaluateAlterationPlan, matchAffixes, matchEldritchImplicits, matchSockets, matchMapRequirements } from './matcher.js'
import { evaluateSmartExaltedPlan } from '../crafting/exaltedAdvisor.js'
import { isSmartExaltedEnabled } from '../../../shared/affixConfig.js'
import { attachParseRequestId } from '../watcher/fileWatcher.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'

const ITEM_CATEGORY_LINE_RE = /^(?:物品类别|物品種類|物品种类|物品類別|Item Class)\s*[:：]\s*(.+)$/i

export function extractClipboardItemCategory(clipboardText) {
  const lines = String(clipboardText ?? '').split(/\r?\n/)
  for (let i = 0; i < lines.length && i < 8; i += 1) {
    const match = lines[i].trim().match(ITEM_CATEGORY_LINE_RE)
    if (match && match[1]) return match[1].trim().slice(0, 64)
  }
  return ''
}

export const isMapCategory = (category) => category === '异界地图' || category === '地图'
export const isRollingCategory = (category) => isMapCategory(category) || ['海图', '契约', '蓝图'].includes(category)
export const activeMapConfig = (map = {}) => {
  if (['chart', 'atlas', 'heist'].includes(map.targetKind)) return map
  return map.activeKind === 'chart'
    ? { ...(map.chart || {}), targetKind: 'chart' }
    : { ...map, targetKind: 'atlas' }
}
export const rollingTarget = (config) => activeMapConfig(config?.map || {}).targetKind

export function evaluateClipboardItem({
  clipboardText,
  config = null,
  requestId = null,
  localizationRuntime = null,
  crafting = null,
  mapStats = null,
  analysisRules = null,
  footprintRegistry = itemFootprintRegistry
} = {}) {
  const runRule = (name, builtinFn) => (...args) => (
    analysisRules && typeof analysisRules.call === 'function'
      ? analysisRules.call(name, ...args)
      : builtinFn(...args)
  )
  const parseItem = runRule('parseItemInfo', parseItemInfo)
  const runMatchAffixes = runRule('matchAffixes', matchAffixes)
  const runEvaluateAlterationPlan = runRule('evaluateAlterationPlan', evaluateAlterationPlan)
  const runMatchSockets = runRule('matchSockets', matchSockets)
  const runMatchMapRequirements = runRule('matchMapRequirements', matchMapRequirements)
  const runMatchEldritchImplicits = runRule('matchEldritchImplicits', matchEldritchImplicits)
  const runBuildCraftingAffixPayload = runRule('buildCraftingAffixPayload', buildCraftingAffixPayload)

  try {
    const normalizedClipboardText = recoverGbkSignedCharMojibake(String(clipboardText ?? ''))
    assertSupportedPoe1ItemText(normalizedClipboardText)
    const itemInfo = localizationRuntime
      ? localizationRuntime.parseItem(normalizedClipboardText, config?.localizationRevision)
      : parseItem(normalizedClipboardText)

    if (!itemInfo) {
      return {
        result: attachParseRequestId({ error: '无法解析物品信息' }, requestId),
        notifyOverlay: false
      }
    }

    const isLegendary = itemInfo.rarity === '传奇'
    const isCorrupted = itemInfo.isCorrupted

    // 腐化的传奇物品仍然禁止制作
    if (isLegendary && isCorrupted) {
      return {
        result: attachParseRequestId({
          rarity: itemInfo.rarity,
          isLegendary: true,
          isCorrupted: true,
          error: '腐化的传奇物品无法制作'
        }, requestId),
        notifyOverlay: false
      }
    }

    let affixMatchResult = {
      isMatch: false,
      requiredAllMatched: false,
      matchedSelectedCount: 0,
      matchedModTexts: [],
      matchedGroupId: null,
      matchedGroupName: '',
      groupResults: []
    }
    let alterationPlan = null
    let exaltedPlan = null
    if (config && config.moduleTwo && config.moduleTwo.enabled) {
      affixMatchResult = Array.isArray(config.moduleTwo.affixGroups)
        ? runMatchAffixes(itemInfo, config.moduleTwo.affixGroups)
        : runMatchAffixes(
            itemInfo,
            config.moduleTwo.requiredAffixes || [],
            config.moduleTwo.selectedAffixes || [],
            config.moduleTwo.selectedCount || 1
          )
      const affixMode = config.moduleTwo.mode || 'alteration'
      const resolveAffixType = (condition) => crafting?.resolveCatalogAffixType?.(condition) ?? null
      const effectiveEnableRegal = Boolean(config.moduleTwo.enableRegal || config.moduleTwo.enableAlterationExalted)
      if (affixMode === 'alteration') {
        alterationPlan = Array.isArray(config.moduleTwo.affixGroups)
          ? runEvaluateAlterationPlan(itemInfo, config.moduleTwo.affixGroups, {
              enableAugmentation: Boolean(config.moduleTwo.enableAugmentation),
              enableRegal: effectiveEnableRegal,
              resolveAffixType,
              matchResult: affixMatchResult
            })
          : runEvaluateAlterationPlan(itemInfo, config.moduleTwo.requiredAffixes || [], {
              selectedAffixes: config.moduleTwo.selectedAffixes || [],
              selectedCount: config.moduleTwo.selectedCount || 1,
              enableAugmentation: Boolean(config.moduleTwo.enableAugmentation),
              enableRegal: effectiveEnableRegal,
              resolveAffixType,
              matchResult: affixMatchResult
            })
      }
      if (isSmartExaltedEnabled(config.moduleTwo)) {
        const smartContext = crafting?.getSmartExaltedContext?.() || {}
        const evalOptions = {
          mode: affixMode,
          enableExalted: true,
          enableAugmentation: Boolean(config.moduleTwo.enableAugmentation),
          enableRegal: effectiveEnableRegal,
          resolveAffixType,
          matchResult: affixMatchResult,
          dataset: smartContext.dataset ?? null,
          clipboardText: normalizedClipboardText,
          ...(!Array.isArray(config.moduleTwo.affixGroups) ? {
            selectedAffixes: config.moduleTwo.selectedAffixes || [],
            selectedCount: config.moduleTwo.selectedCount || 1
          } : {})
        }
        const targets = Array.isArray(config.moduleTwo.affixGroups)
          ? config.moduleTwo.affixGroups
          : (config.moduleTwo.requiredAffixes || [])
        exaltedPlan = typeof crafting?.evaluateSmartExaltedPlan === 'function'
          ? crafting.evaluateSmartExaltedPlan(itemInfo, targets, evalOptions)
          : evaluateSmartExaltedPlan(itemInfo, targets, evalOptions)
      }
    }

    let socketMatch = false
    if (config && config.moduleThree && config.moduleThree.enabled) {
      socketMatch = runMatchSockets(
        itemInfo,
        config.moduleThree.socket,
        config.moduleThree.link,
        config.moduleThree.color
      )
    }

    let mapMatchResult = { isMatch: false }
    if (config && config.map && isRollingCategory(itemInfo.category)) {
      mapMatchResult = runMatchMapRequirements(itemInfo, activeMapConfig(config.map))
    }

    const eldritchMatchResult = config?.moduleEldritch?.enabled
      ? runMatchEldritchImplicits(itemInfo, config.moduleEldritch.targets, {
          naturalBaseImplicitTexts: crafting?.naturalBaseImplicitTexts?.(itemInfo.baseName) ?? []
        })
      : { isMatch: false, matchedTargetName: '', matchedText: '' }

    const result = {
      originalText: itemInfo.originalText,
      modTextAliases: itemInfo.modTextAliases,
      itemTextLanguage: itemInfo.itemTextLanguage,
      category: itemInfo.category,
      rarity: itemInfo.rarity,
      name: itemInfo.name,
      baseName: itemInfo.baseName,
      footprint: footprintRegistry.resolve(itemInfo.category, itemInfo.baseName || itemInfo.name, {
        rarity: itemInfo.rarity,
        hasExplicitBase: Boolean(itemInfo.baseName && itemInfo.baseName !== itemInfo.name)
      }),
      level: itemInfo.level,
      ...(Number.isSafeInteger(itemInfo.itemTier) && itemInfo.itemTier > 0 ? { itemTier: itemInfo.itemTier } : {}),
      quality: itemInfo.quality,
      socketsCount: itemInfo.socketsCount,
      links: itemInfo.links,
      socketsColors: itemInfo.socketsColors,
      heistStats: itemInfo.heistStats,
      isQuestItem: itemInfo.isQuestItem,
      isLegendary,
      itemQuantity: itemInfo.itemQuantity,
      itemRarity: itemInfo.itemRarity,
      monsterPackSize: itemInfo.monsterPackSize,
      areaLevel: itemInfo.areaLevel || 0,
      areaName: itemInfo.areaName || '',
      deadmanSulphur: itemInfo.deadmanSulphur || 0,
      mapTier: itemInfo.mapTier,
      moreMaps: itemInfo.moreMaps || 0,
      moreScarabs: itemInfo.moreScarabs || 0,
      moreThreads: itemInfo.moreThreads || 0,
      atlasDrops: itemInfo.atlasDrops || 0,
      moreCurrency: itemInfo.moreCurrency || 0,
      isCorrupted,
      isMirrored: itemInfo.isMirrored,
      isUnmodifiable: itemInfo.isUnmodifiable,
      influences: itemInfo.influences,
      isUnidentified: itemInfo.isUnidentified || false,
      affixFormatUnsupported: itemInfo.affixFormatUnsupported || false,
      affixMatch: affixMatchResult.isMatch,
      requiredAllMatched: affixMatchResult.requiredAllMatched,
      matchedSelectedCount: affixMatchResult.matchedSelectedCount,
      matchedModTexts: affixMatchResult.matchedModTexts,
      matchedGroupId: affixMatchResult.matchedGroupId,
      matchedGroupName: affixMatchResult.matchedGroupName,
      affixGroupResults: affixMatchResult.groupResults,
      ...(alterationPlan ? { alterationPlan } : {}),
      ...(exaltedPlan ? { exaltedPlan } : {}),
      eldritchImplicitMatch: eldritchMatchResult.isMatch,
      matchedEldritchTargetName: eldritchMatchResult.matchedTargetName,
      matchedEldritchText: eldritchMatchResult.matchedText,
      mapMatch: mapMatchResult.isMatch,
      ...runBuildCraftingAffixPayload(itemInfo),
      socketMatch,
      rollingTarget: rollingTarget(config),
      mapStats: isRollingCategory(itemInfo.category) ? {
        processedCount: mapStats?.processedCount ?? 0,
        qualifiedCount: mapStats?.qualifiedCount ?? 0,
        blacklistStats: { ...(mapStats?.blacklistStats || {}) },
        whitelistStats: { ...(mapStats?.whitelistStats || {}) }
      } : null
    }
    return {
      result: attachParseRequestId(result, requestId),
      notifyOverlay: true
    }
  } catch (error) {
    const unresolvedLines = Array.isArray(error?.details?.lines)
      ? error.details.lines.filter(line => typeof line === 'string' && line.trim())
      : []
    const itemCategory = extractClipboardItemCategory(clipboardText)
    return {
      result: attachParseRequestId({
        error: error.message,
        ...(error.code ? { errorCode: error.code } : {}),
        ...(unresolvedLines.length ? { errorDetails: { lines: unresolvedLines } } : {})
      }, requestId),
      notifyOverlay: false,
      ...(error?.code ? { errorCode: error.code } : {}),
      ...(unresolvedLines.length ? { unresolvedLines } : {}),
      ...(itemCategory ? { itemCategory } : {})
    }
  }
}
