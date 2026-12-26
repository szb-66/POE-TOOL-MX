/**
 * Purpose: 匿名功能使用统计的 27 项标准核心子功能目录与校验工具（前后端严格对齐）。
 */

export const FEATURE_USAGE_GROUPS = Object.freeze(['farming', 'crafting', 'trade', 'utility'])
export const ALLOWED_FEATURE_SERVER_MODES = new Set(['cn', 'international'])
export const MAX_DAILY_FEATURE_COUNT = 100_000

export const FEATURE_USAGE_CATALOG = Object.freeze([
  // farming (8)
  Object.freeze({ featureId: 'bag_auto_stash', label: '背包入库', group: 'farming' }),
  Object.freeze({ featureId: 'stash_pickup', label: '仓库取件', group: 'farming' }),
  Object.freeze({ featureId: 'junfeng_pickup', label: '君锋镇取件', group: 'farming' }),
  Object.freeze({ featureId: 'combat_potion', label: '战斗喝药', group: 'farming' }),
  Object.freeze({ featureId: 'combat_portal', label: '一键回城', group: 'farming' }),
  Object.freeze({ featureId: 'mechanic_roller', label: '玩法洗词', group: 'farming' }),
  Object.freeze({ featureId: 'map_tracker', label: '地图追踪', group: 'farming' }),
  Object.freeze({ featureId: 'price_check', label: '悬停查价', group: 'farming' }),

  // crafting (7)
  Object.freeze({ featureId: 'item_craft_general', label: '通用做装', group: 'crafting' }),
  Object.freeze({ featureId: 'item_craft_essence', label: '精华做装', group: 'crafting' }),
  Object.freeze({ featureId: 'item_craft_harvest', label: '花园做装', group: 'crafting' }),
  Object.freeze({ featureId: 'map_roll_atlas', label: '异界洗图', group: 'crafting' }),
  Object.freeze({ featureId: 'map_roll_heist', label: '契约蓝图洗词', group: 'crafting' }),
  Object.freeze({ featureId: 'craft_planner', label: '做装模拟', group: 'crafting' }),
  Object.freeze({ featureId: 'regex_generator', label: '正则生成', group: 'crafting' }),

  // trade (7)
  Object.freeze({ featureId: 'chaos_recipe', label: '混沌配方', group: 'trade' }),
  Object.freeze({ featureId: 'stash_valuation', label: '仓库资产估价', group: 'trade' }),
  Object.freeze({ featureId: 'valuable_bases', label: '高价底材榜', group: 'trade' }),
  Object.freeze({ featureId: 'faustus_helper', label: '浮士德交易', group: 'trade' }),
  Object.freeze({ featureId: 'sanctum_helper', label: '禁忌圣所', group: 'trade' }),
  Object.freeze({ featureId: 'legacy_league', label: '过期赛季辅助', group: 'trade' }),
  Object.freeze({ featureId: 'market_localization', label: '市集翻译', group: 'trade' }),

  // utility (5)
  Object.freeze({ featureId: 'story_guide', label: '开荒剧情', group: 'utility' }),
  Object.freeze({ featureId: 'pob_export', label: 'PoB 角色导出', group: 'utility' }),
  Object.freeze({ featureId: 'pob_advisor', label: 'PoB 构筑诊断', group: 'utility' }),
  Object.freeze({ featureId: 'community_tools', label: '常用工具站', group: 'utility' }),
  Object.freeze({ featureId: 'game_localization', label: '游戏汉化', group: 'utility' })
])

export const ALLOWED_FEATURE_IDS = new Set(FEATURE_USAGE_CATALOG.map(item => item.featureId))

export const FEATURE_USAGE_BY_ID = Object.freeze(
  Object.fromEntries(FEATURE_USAGE_CATALOG.map(item => [item.featureId, item]))
)

export function isValidFeatureId(featureId) {
  return typeof featureId === 'string' && ALLOWED_FEATURE_IDS.has(featureId)
}

export function normalizeFeatureServerMode(serverMode, fallback = 'cn') {
  const normalized = String(serverMode || '').trim().toLowerCase()
  if (ALLOWED_FEATURE_SERVER_MODES.has(normalized)) return normalized
  const normalizedFallback = String(fallback || '').trim().toLowerCase()
  return ALLOWED_FEATURE_SERVER_MODES.has(normalizedFallback) ? normalizedFallback : 'cn'
}
