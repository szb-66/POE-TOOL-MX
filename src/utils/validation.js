/**
 * Purpose: 自动化启动配置兼容校验。
 * Inputs: 制作或地图运行配置。
 * Outputs: { isValid, ok, errors, issues }，旧调用可继续读取 isValid/errors。
 * Safety: 所有问题均在脚本生成和键鼠输入前返回。
 */
import {
  collectCraftingConfigurationIssues,
  collectMapConfigurationIssues,
  collectSpecializedCraftingConfigurationIssues
} from '../domains/configurationGuide/configurationIssues.js'
import { getActiveMapRollingConfig } from './mapPresetMigration.js'
import { getActiveServerContext } from './serverContext.js'

export const validateCraftingConfig = (config = {}) => collectCraftingConfigurationIssues({
  itemPosition: config.itemPosition,
  inventory: config.inventory,
  currencyPositions: config.currencyPositions,
  preset: config.preset,
  stashTabSelection: config.stashTabSelection,
  batchSnapshot: config.batchSnapshot,
  batchSnapshotConsumed: config.batchSnapshotConsumed,
  batchCandidateCount: config.batchCandidateCount
})

export const validateSpecializedCraftingConfig = (config = {}) => collectSpecializedCraftingConfigurationIssues(config)

export const validateMapRollingConfig = (config = {}) => collectMapConfigurationIssues({
  inventory: config.inventory,
  currencyPositions: config.currencyPositions,
  mapConfig: config.mapConfig ? getActiveMapRollingConfig(config.mapConfig, null, undefined, getActiveServerContext().id) : null,
  stashTabSelection: config.stashTabSelection
})
