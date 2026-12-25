import { FEATURE_GROUPS } from './featureCatalog.js'

const GROUP_ORDER = new Map(FEATURE_GROUPS.map((group, index) => [group.id, index]))

/**
 * 计算侧边栏与「更多功能」的默认平铺展示顺序：
 * 保持原本高频分组优先的习惯顺序（刷图伴随 → 装备打造 → 市集与玩法 → 工具与攻略），
 * 仅用于默认排序，不产生侧边栏视觉分区隔断，也不改动 FEATURE_CATALOG 原始定义。
 */
export function computeDefaultFeatureOrder(catalog = []) {
  const list = Array.isArray(catalog) ? catalog : []
  return list
    .map((item, index) => ({
      id: item.id,
      groupRank: GROUP_ORDER.has(item.group) ? GROUP_ORDER.get(item.group) : Number.MAX_SAFE_INTEGER,
      index
    }))
    .sort((a, b) => (a.groupRank !== b.groupRank ? a.groupRank - b.groupRank : a.index - b.index))
    .map(entry => entry.id)
}

export function sanitizeFeatureOrder(order, validIds) {
  if (!Array.isArray(order)) return []
  const allowed = validIds instanceof Set ? validIds : new Set(validIds || [])
  return [...new Set(
    order
      .filter(id => typeof id === 'string')
      .map(id => id.trim())
      .filter(id => allowed.has(id))
  )]
}

/**
 * 将自定义顺序与目录默认顺序合并，返回完整有序的功能对象列表：
 * - 自定义顺序中有效的功能排在前面；
 * - 未来新增或尚未记录的功能按默认顺序追加到末尾；
 * - 已下线或未知 ID 自动忽略。
 */
export function resolveOrderedFeatureCatalog(catalog = [], customOrder = []) {
  const list = Array.isArray(catalog) ? catalog : []
  if (!list.length) return []
  const byId = new Map(list.map(item => [item.id, item]))
  const validIds = new Set(byId.keys())
  const preferred = sanitizeFeatureOrder(customOrder, validIds)
  const seen = new Set()
  const ordered = []

  for (const id of preferred) {
    const item = byId.get(id)
    if (!item || seen.has(id)) continue
    seen.add(id)
    ordered.push(item)
  }

  for (const id of computeDefaultFeatureOrder(list)) {
    if (seen.has(id)) continue
    const item = byId.get(id)
    if (!item) continue
    seen.add(id)
    ordered.push(item)
  }

  return ordered
}

/**
 * 不可变地将数组中的 sourceId 移动到 targetId 所在索引位置。
 */
export function moveFeatureId(ids = [], sourceId, targetId) {
  const list = Array.isArray(ids) ? [...ids] : []
  if (!sourceId || !targetId || sourceId === targetId) return list
  const fromIndex = list.indexOf(sourceId)
  const toIndex = list.indexOf(targetId)
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return list
  const [moved] = list.splice(fromIndex, 1)
  list.splice(toIndex, 0, moved)
  return list
}

/**
 * 校验并合入「已添加功能」的完整新顺序，拒绝残缺子集（例如搜索筛选态）污染完整排序。
 * 跨服不支持的功能会保留在自定义序列末尾，避免切服后顺序丢失。
 */
export function mergeReorderedEnabledIds({
  catalog = [],
  currentOrder = [],
  currentEnabledIds = [],
  nextEnabledIds = [],
  disabledIds = []
} = {}) {
  const validIds = new Set(catalog.map(item => item.id))
  const expectedEnabled = sanitizeFeatureOrder(currentEnabledIds, validIds)
  const nextEnabled = sanitizeFeatureOrder(nextEnabledIds, validIds)

  if (nextEnabled.length !== expectedEnabled.length) return null
  const expectedSet = new Set(expectedEnabled)
  if (nextEnabled.some(id => !expectedSet.has(id))) return null

  const disabledSet = new Set(sanitizeFeatureOrder(disabledIds, validIds))
  const placed = new Set(nextEnabled)
  const preserved = sanitizeFeatureOrder(currentOrder, validIds)
    .filter(id => !placed.has(id) && !disabledSet.has(id))

  return [...nextEnabled, ...preserved]
}

/**
 * 将新添加的功能追加到当前已添加功能末尾，同时保留其他自定义排序与跨服不支持项。
 */
export function appendEnabledFeatureToOrder({
  catalog = [],
  currentOrder = [],
  currentEnabledIds = [],
  addedId,
  disabledIds = []
} = {}) {
  const validIds = new Set(catalog.map(item => item.id))
  if (typeof addedId !== 'string' || !validIds.has(addedId)) return sanitizeFeatureOrder(currentOrder, validIds)

  const baseEnabled = sanitizeFeatureOrder(currentEnabledIds, validIds).filter(id => id !== addedId)
  const nextEnabled = [...baseEnabled, addedId]
  const disabledSet = new Set(sanitizeFeatureOrder(disabledIds, validIds))
  disabledSet.delete(addedId)

  const placed = new Set(nextEnabled)
  const preserved = sanitizeFeatureOrder(currentOrder, validIds)
    .filter(id => !placed.has(id) && !disabledSet.has(id))

  return [...nextEnabled, ...preserved]
}
