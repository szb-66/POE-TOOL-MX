/**
 * Purpose: 注册文件操作和物品解析相关的 IPC 处理器
 * Inputs: fileWatcher (object) - 文件监听模块，itemParser (object) - 物品解析模块，itemMatcher (object) - 物品匹配模块，window (object) - 窗口管理模块
 * Outputs: 注册 IPC 处理器和事件监听器，无返回值
 * Preconditions: 文件监听器已初始化
 * Edge cases: 文件不存在时返回错误；解析失败时返回错误信息
 * Errors: 文件操作失败时返回错误对象，不抛出异常
 */

import { ipcMain } from 'electron'
import fs from 'fs'
import { parseItemInfo } from '../item/parser.js'
import { recoverGbkSignedCharMojibake } from '../../../shared/gbkMojibake.js'
import { assertSupportedPoe1ItemText } from '../../../shared/poe2ItemDetection.js'
import { buildCraftingAffixPayload } from '../item/craftingAffixPayload.js'
import { evaluateAlterationPlan, matchAffixes, matchEldritchImplicits, matchSockets, matchMapRequirements } from '../item/matcher.js'
import { evaluateSmartExaltedPlan } from '../crafting/exaltedAdvisor.js'
import { isSmartExaltedEnabled } from '../../../shared/affixConfig.js'
import { attachParseRequestId } from '../watcher/fileWatcher.js'
import { extractClipboardItemCategory, isKeywordOnlyCraftingRules } from '../item/evaluateClipboardItem.js'
import { itemFootprintRegistry } from '../items/footprintRegistry.js'

export function registerFileHandlers(fileWatcher, itemParser, itemMatcher, window, crafting = null, localizationRuntime = null, analysisRules = null, onboardingTelemetry = null, errorDiagnostics = null) {
  const { getMainWindow, getOverlayWindow } = window
  const runRule = (name, builtinFn) => (...args) => (
    analysisRules && typeof analysisRules.call === 'function'
      ? analysisRules.call(name, ...args)
      : builtinFn(...args)
  )
  const isMapCategory = (category) => category === '异界地图' || category === '地图'
  const isRollingCategory = (category) => isMapCategory(category) || ['契约', '蓝图'].includes(category)
  const activeMapConfig = (map = {}) => {
    if (['atlas', 'heist'].includes(map.targetKind)) return map
    return { ...map, targetKind: 'atlas' }
  }
  const rollingTarget = (config) => activeMapConfig(config?.map || {}).targetKind
  const sendItemResult = (result, config) => {
    const overlayWindow = getOverlayWindow()
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.webContents.send('update-overlay', result)
    if (!config?.moduleEldritch?.enabled) return
    const mainWindow = getMainWindow?.()
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('update-overlay', result)
    }
  }

  // IPC: 启动文件监听
  ipcMain.handle('start-file-watcher', async (event, config) => {
    fileWatcher.startFileWatcher(config)
    return { success: true }
  })

  // IPC: 停止文件监听
  ipcMain.handle('stop-file-watcher', async () => {
    fileWatcher.stopFileWatcher()
    return { success: true }
  })

  // IPC: 获取文件通信路径
  ipcMain.handle('get-file-paths', async () => {
    return fileWatcher.getFilePaths()
  })

  // 监听文件变化事件，处理业务逻辑
  fileWatcher.on('fileChanged', (clipboardText, config, requestId) => {
    const writeCurrentParseResult = (result) => writeParseResult(attachParseRequestId(result, requestId))
    try {
      const normalizedClipboardText = recoverGbkSignedCharMojibake(String(clipboardText ?? ''))
      assertSupportedPoe1ItemText(normalizedClipboardText)
      // 解析物品信息
      const allowUnresolvedModifiers = isKeywordOnlyCraftingRules(config)
      const itemInfo = localizationRuntime
        ? (allowUnresolvedModifiers
            ? localizationRuntime.parseItem(normalizedClipboardText, config?.localizationRevision, { allowUnresolvedModifiers: true })
            : localizationRuntime.parseItem(normalizedClipboardText, config?.localizationRevision))
        : runRule('parseItemInfo', parseItemInfo)(normalizedClipboardText)
      
      if (!itemInfo) {
        writeCurrentParseResult({
          error: '无法解析物品信息'
        })
        return
      }

      const isLegendary = itemInfo.rarity === '传奇'
      const isCorrupted = itemInfo.isCorrupted

      // 腐化的传奇物品仍然禁止制作
      if (isLegendary && isCorrupted) {
        writeCurrentParseResult({
          rarity: itemInfo.rarity,
          isLegendary: true,
          isCorrupted: true,
          error: '腐化的传奇物品无法制作'
        })
        return
      }

      // 匹配词缀（物品制作）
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
        const runMatchAffixes = runRule('matchAffixes', matchAffixes)
        const runEvaluateAlterationPlan = runRule('evaluateAlterationPlan', evaluateAlterationPlan)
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
          if (typeof crafting?.evaluateSmartExaltedPlan === 'function') {
            exaltedPlan = crafting.evaluateSmartExaltedPlan(itemInfo, targets, evalOptions)
          } else if (typeof evaluateSmartExaltedPlan === 'function') {
            exaltedPlan = evaluateSmartExaltedPlan(itemInfo, targets, evalOptions)
          }
        }
      }

      // 匹配插槽
      let socketMatch = false
      if (config && config.moduleThree && config.moduleThree.enabled) {
        socketMatch = runRule('matchSockets', matchSockets)(
          itemInfo,
          config.moduleThree.socket,
          config.moduleThree.link,
          config.moduleThree.color
        )
      }

      // 匹配地图（地图制作）- 仅用于判断，统计完全由脚本负责
      let mapMatchResult = { isMatch: false }
      if (config && config.map && isRollingCategory(itemInfo.category)) {
        mapMatchResult = runRule('matchMapRequirements', matchMapRequirements)(itemInfo, activeMapConfig(config.map))
      }

      const eldritchMatchResult = config?.moduleEldritch?.enabled
        ? runRule('matchEldritchImplicits', matchEldritchImplicits)(itemInfo, config.moduleEldritch.targets, {
            naturalBaseImplicitTexts: crafting?.naturalBaseImplicitTexts?.(itemInfo.baseName) ?? []
          })
        : { isMatch: false, matchedTargetName: '', matchedText: '' }

      // 读取脚本写入的地图处理数量、符合条件数量和词缀统计（如果文件中有）
      const filePaths = fileWatcher.getFilePaths()
      let scriptProcessedCount = null
      let scriptQualifiedCount = null
      let scriptBlacklistStats = null
      let scriptWhitelistStats = null
      try {
        if (fs.existsSync(filePaths.itemInfoResultFile)) {
          const oldContent = fs.readFileSync(filePaths.itemInfoResultFile, 'utf8')
          if (oldContent) {
            const oldResult = JSON.parse(oldContent)
            if (oldResult.processed_count !== undefined && oldResult.processed_count !== null) {
              scriptProcessedCount = oldResult.processed_count
            }
            if (oldResult.qualified_count !== undefined && oldResult.qualified_count !== null) {
              scriptQualifiedCount = oldResult.qualified_count
            }
            if (oldResult.blacklist_stats !== undefined && oldResult.blacklist_stats !== null) {
              scriptBlacklistStats = oldResult.blacklist_stats
            }
            if (oldResult.whitelist_stats !== undefined && oldResult.whitelist_stats !== null) {
              scriptWhitelistStats = oldResult.whitelist_stats
            }
          }
        }
      } catch (e) {
        // 忽略读取错误
      }

      const unresolvedModifierLines = Array.isArray(itemInfo.unresolvedModifierLines)
        ? itemInfo.unresolvedModifierLines.filter(line => typeof line === 'string' && line.trim())
        : []
      const result = {
        originalText: itemInfo.originalText,
        modTextAliases: itemInfo.modTextAliases,
        itemTextLanguage: itemInfo.itemTextLanguage,
        category: itemInfo.category,
        rarity: itemInfo.rarity,
        name: itemInfo.name,
        baseName: itemInfo.baseName,
        footprint: itemFootprintRegistry.resolve(itemInfo.category, itemInfo.baseName || itemInfo.name, {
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
        isCorrupted: isCorrupted,
        isMirrored: itemInfo.isMirrored,
        isUnmodifiable: itemInfo.isUnmodifiable,
        influences: itemInfo.influences,
        isUnidentified: itemInfo.isUnidentified || false,
        affixFormatUnsupported: itemInfo.affixFormatUnsupported || false,
        ...(unresolvedModifierLines.length ? { unresolvedModifierLines } : {}),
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
        ...runRule('buildCraftingAffixPayload', buildCraftingAffixPayload)(itemInfo),
        socketMatch,
        rollingTarget: rollingTarget(config),
        mapStats: isRollingCategory(itemInfo.category) ? {
          processedCount: scriptProcessedCount !== null && scriptProcessedCount !== undefined 
            ? scriptProcessedCount 
            : 0,
          qualifiedCount: scriptQualifiedCount !== null && scriptQualifiedCount !== undefined 
            ? scriptQualifiedCount 
            : 0,
          blacklistStats: scriptBlacklistStats !== null && scriptBlacklistStats !== undefined 
            ? { ...scriptBlacklistStats } 
            : {},
          whitelistStats: scriptWhitelistStats !== null && scriptWhitelistStats !== undefined 
            ? { ...scriptWhitelistStats } 
            : {}
        } : null
      }
      if (unresolvedModifierLines.length && typeof errorDiagnostics?.recordUnmatchedCnLines === 'function') {
        const featureKey = config?.map ? 'map_roll' : 'item_craft'
        try {
          void errorDiagnostics.recordUnmatchedCnLines({
            lines: unresolvedModifierLines,
            featureKey,
            itemCategory: itemInfo.category || extractClipboardItemCategory(clipboardText),
            errorCode: 'LOCALIZATION_STATS_PARTIAL'
          })
        } catch { /* ignore telemetry failure */ }
      }
      const currentResult = attachParseRequestId(result, requestId)
      writeParseResult(currentResult)
      
      sendItemResult(currentResult, config)
    } catch (error) {
      if (error?.code === 'LOCALIZATION_UNAVAILABLE') {
        try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNAVAILABLE') } catch { /* ignore telemetry failure */ }
      } else if (error?.code === 'LOCALIZATION_UNRESOLVED' || error?.code === 'LOCALIZATION_HEADER_UNRESOLVED') {
        try { onboardingTelemetry?.recordError?.('LOCALIZATION_UNRESOLVED') } catch { /* ignore telemetry failure */ }
        const lines = Array.isArray(error?.details?.lines) ? error.details.lines : []
        if (lines.length && typeof errorDiagnostics?.recordUnmatchedCnLines === 'function') {
          const featureKey = config?.map ? 'map_roll' : 'item_craft'
          try {
            void errorDiagnostics.recordUnmatchedCnLines({
              lines,
              featureKey,
              itemCategory: extractClipboardItemCategory(clipboardText),
              errorCode: error.code
            })
          } catch { /* ignore telemetry failure */ }
        }
      }
      writeCurrentParseResult({
        error: error.message,
        ...(error.code ? { errorCode: error.code } : {})
      })
    }
  })

  // 监听结果文件变化事件
  fileWatcher.on('resultFileChanged', (result, config) => {
    // 如果脚本写入了 processed_count、qualified_count 或词缀统计，需要包装成 mapStats 格式
    // 检查是否有地图统计信息需要更新（不依赖 config?.map，因为统计信息可能独立更新）
    const hasMapStats = (result.processed_count !== undefined && result.processed_count !== null) || 
                       (result.qualified_count !== undefined && result.qualified_count !== null) ||
                       (result.blacklist_stats !== undefined && result.blacklist_stats !== null) ||
                       (result.whitelist_stats !== undefined && result.whitelist_stats !== null)
    
    if (hasMapStats) {
      // 如果 result 中没有 category，但 config 中有地图配置，则认为是地图模式
      // 或者如果 result 中已经有 category 为异界地图，也认为是地图模式
      const isMapMode = isRollingCategory(result.category) || config?.map
      
      if (isMapMode) {
        result.mapStats = {
          processedCount: result.processed_count !== undefined && result.processed_count !== null 
            ? result.processed_count 
            : (result.mapStats?.processedCount || 0),
          qualifiedCount: result.qualified_count !== undefined && result.qualified_count !== null 
            ? result.qualified_count 
            : (result.mapStats?.qualifiedCount || 0),
          blacklistStats: result.blacklist_stats !== undefined && result.blacklist_stats !== null 
            ? { ...result.blacklist_stats } 
            : (result.mapStats?.blacklistStats || {}),
          whitelistStats: result.whitelist_stats !== undefined && result.whitelist_stats !== null 
            ? { ...result.whitelist_stats } 
            : (result.mapStats?.whitelistStats || {})
        }
        // 确保 category 存在，以便前端正确识别为地图模式
        if (!result.category) {
          result.category = rollingTarget(config) === 'heist' ? '契约' : '地图'
        }
        result.rollingTarget = rollingTarget(config)
      }
    }
    
    // 地图统计继续发送浮层；古灵结果额外同步主页面。
    sendItemResult(result, config)
  })

  // 写入解析结果
  function writeParseResult(result) {
    try {
      const filePaths = fileWatcher.getFilePaths()
      // 读取现有文件，保留脚本写入的地图统计
      let existingData = {}
      if (fs.existsSync(filePaths.itemInfoResultFile)) {
        try {
          const existingContent = fs.readFileSync(filePaths.itemInfoResultFile, 'utf8')
          if (existingContent) {
            existingData = JSON.parse(existingContent)
          }
        } catch (e) {
          // 忽略读取错误
        }
      }
      
      // 合并数据：保留脚本写入的值，使用主进程解析的结果
      const mergedResult = {
        ...result,
        processed_count: existingData.processed_count !== undefined && existingData.processed_count !== null 
          ? existingData.processed_count 
          : result.processed_count,
        qualified_count: existingData.qualified_count !== undefined && existingData.qualified_count !== null 
          ? existingData.qualified_count 
          : result.qualified_count,
        blacklist_stats: existingData.blacklist_stats !== undefined && existingData.blacklist_stats !== null 
          ? existingData.blacklist_stats 
          : result.blacklist_stats,
        whitelist_stats: existingData.whitelist_stats !== undefined && existingData.whitelist_stats !== null
          ? existingData.whitelist_stats 
          : result.whitelist_stats
      }
      
      fileWatcher.ensureDirectory?.()
      fs.writeFileSync(filePaths.itemInfoResultFile, JSON.stringify(mergedResult), 'utf8')
    } catch (error) {
      console.error('[file-ipc] 写入解析结果失败:', error)
    }
  }
}

