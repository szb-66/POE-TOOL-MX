/**
 * PoE 3.30 异界天赋「刷图配套」纯函数解析器。
 *
 * 严格遵循单向依赖边界（仅引用 shared/atlasTreeVariantPricing.js，绝不反向导入 src/）：
 * 1. 根据当前主策略 mapSetup、盘面已点节点（30266 倍增词缀 / 65225 坚决凝望 / 红蓝王 / 贤主）及 itemPrices，
 *    实时解析出推荐丝线列表、势力、地图要点、额外耗材与单图估算总价；
 * 2. 廉价凑数槽位优先按实时单价升序挑选不重复且不扰图（避开猎魔/背叛者）的最便宜丝线，
 *    无价时按固定不扰图顺序展示名称并静默隐藏价格；
 * 3. 点亮 65225 坚决凝望时自动收束为单丝线模式并标注「坚决凝望：限 1 种 · 额外 +2」；
 * 4. 单图估算总价仅在所有必需丝线/耗材均有有效正价格 (> 0) 时显示，缺价项静默隐藏且绝不显示 0 C。
 */

import {
  ATLAS_CONSUMABLE_BY_ID,
  ATLAS_THREAD_BY_ID,
  ATLAS_THREAD_SPECS,
  formatCompactChaos
} from './atlasTreeVariantPricing.js'

export const MULTIPLYING_MODIFIERS_NODE_ID = '30266'
export const UNWAVERING_VISION_NODE_ID = '65225'

const EXARCH_NODE_IDS = ['48336', '37197', '54499', '55003']
const EATER_NODE_IDS = ['33008', '8182', '28157', '41053']
const MAVEN_NODE_IDS = ['34384', '18900']

/**
 * 自由微调 / 导入链接模式下，根据盘面核心大点推断对应丝线机制（仅当某机制命中 >= 2 个核心大点）。
 */
const MECHANIC_INFERENCE_RULES = Object.freeze([
  { id: 'legion', count: 8, nodeIds: ['10029', '50511', '51572', '60491', '39977'] },
  { id: 'abyss', count: 8, nodeIds: ['29909', '57566', '19675', '36900', '9856'] },
  { id: 'breach', count: 8, nodeIds: ['14287', '21096', '54214', '3204', '40832'] },
  { id: 'expedition', count: 8, nodeIds: ['5384', '21055', '60101', '7788', '60730'] },
  { id: 'ritual', count: 8, nodeIds: ['58081', '13540', '17785', '12483', '36701'] },
  { id: 'blight', count: 6, nodeIds: ['35017', '59522', '4936', '4003', '27085'] },
  { id: 'bestiary', count: 8, nodeIds: ['10574', '49338', '7018', '11040', '48405'] },
  { id: 'betrayal', count: 6, nodeIds: ['27778', '25767', '10163', '6220', '56172'] },
  { id: 'incursion', count: 8, nodeIds: ['50907', '37454', '23538', '44869', '10753'] },
  { id: 'ultimatum', count: 8, nodeIds: ['37131', '11343', '38764', '5138', '42725'] }
])

const INFLUENCE_LABELS = Object.freeze({
  eater: { zh: '蓝王（灭界者）', en: 'Eater of Worlds' },
  exarch: { zh: '红王（焚界者）', en: 'Searing Exarch' },
  maven: { zh: '贤主见证', en: 'Maven Witness' },
  conflict: { zh: '红/蓝王冲突', en: 'Exarch / Eater Conflict' },
  any: { zh: '任意势力', en: 'Any Influence' }
})

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function readItemChaosPrice(itemPrices, itemId) {
  if (!itemPrices || typeof itemPrices !== 'object') return null
  const entry = itemPrices[itemId]
  if (entry && typeof entry === 'object') {
    return positiveFinite(entry.chaosValue ?? entry.chaos)
  }
  return positiveFinite(entry)
}

function formatChaosShort(value) {
  const num = positiveFinite(value)
  return num ? `${formatCompactChaos(num)}C` : ''
}

function buildThreadEntry(spec, {
  count = 1,
  itemPrices = {},
  lang = 'zh',
  autoPicked = false,
  altIds = []
} = {}) {
  const isEn = lang === 'en'
  const unitChaos = readItemChaosPrice(itemPrices, spec.id)
  const safeCount = Math.max(1, Math.round(Number(count) || 1))
  const subtotalChaos = unitChaos !== null ? Number((unitChaos * safeCount).toFixed(4)) : null

  const altNames = (Array.isArray(altIds) ? altIds : [])
    .map((id) => ATLAS_THREAD_BY_ID[id])
    .filter(Boolean)
    .map((alt) => (isEn ? alt.canonicalNameEn : alt.canonicalName))

  let tooltip = isEn ? spec.canonicalNameEn : spec.canonicalName
  if (autoPicked) {
    tooltip = isEn
      ? `${spec.canonicalNameEn} · Auto-picked cheapest non-disruptive thread`
      : `${spec.canonicalName} · 按市价优选（不扰图最便宜）`
  } else if (altNames.length > 0) {
    tooltip = isEn
      ? `${spec.canonicalNameEn} · Alternative: ${altNames.join(' / ')}`
      : `${spec.canonicalName} · 可换 ${altNames.join(' / ')}`
  }

  return {
    id: spec.id,
    name: isEn ? spec.canonicalNameEn : spec.canonicalName,
    shortLabel: isEn ? spec.shortLabelEn : spec.shortLabel,
    count: safeCount,
    unitChaos,
    priceText: unitChaos !== null ? formatChaosShort(unitChaos) : '',
    subtotalChaos,
    autoPicked,
    tooltip
  }
}

function pickCheapestThreads(slots, { count = 1, usedIds, itemPrices, lang = 'zh' }) {
  const need = Math.max(0, Math.round(Number(slots) || 0))
  if (need === 0) return []

  const available = ATLAS_THREAD_SPECS.filter((spec) => !usedIds.has(spec.id))
  const nonDisruptive = available.filter((spec) => !spec.disruptive)
  const disruptive = available.filter((spec) => spec.disruptive)

  const orderPool = (pool) => {
    const priced = []
    const unpriced = []
    for (let i = 0; i < pool.length; i += 1) {
      const spec = pool[i]
      const price = readItemChaosPrice(itemPrices, spec.id)
      if (price !== null) {
        priced.push({ spec, price, idx: i })
      } else {
        unpriced.push({ spec, price: null, idx: i })
      }
    }
    priced.sort((a, b) => {
      if (Math.abs(a.price - b.price) > 1e-9) return a.price - b.price
      return a.idx - b.idx
    })
    return [
      ...priced.map((row) => ({ spec: row.spec, autoPicked: true })),
      ...unpriced.map((row) => ({ spec: row.spec, autoPicked: false }))
    ]
  }

  const ordered = [...orderPool(nonDisruptive), ...orderPool(disruptive)]
  const picked = []
  for (const row of ordered) {
    if (picked.length >= need) break
    usedIds.add(row.spec.id)
    picked.push(buildThreadEntry(row.spec, {
      count,
      itemPrices,
      lang,
      autoPicked: row.autoPicked
    }))
  }
  return picked
}

function inferManualThreadSpecs(nodeSet, hasMultiplying) {
  const fixed = []
  for (const rule of MECHANIC_INFERENCE_RULES) {
    let hits = 0
    for (const id of rule.nodeIds) {
      if (nodeSet.has(id)) hits += 1
    }
    if (hits >= 2) {
      fixed.push({ kind: 'fixed', id: rule.id, count: rule.count })
    }
  }
  const limitedFixed = fixed.slice(0, 3)
  if (hasMultiplying && limitedFixed.length < 3) {
    limitedFixed.push({ kind: 'cheapest', slots: 3 - limitedFixed.length, count: 1 })
  }
  return limitedFixed
}

/**
 * 解析当前异界天赋盘对应的「刷图配套」只读展示模型。
 */
export function resolveAtlasMapSetup({
  strategy = null,
  customMapSetup = null,
  mode = 'guided',
  allocatedNodeIds = [],
  itemPrices = {},
  lang = 'zh'
} = {}) {
  const isEn = lang === 'en'
  const nodeSet = allocatedNodeIds instanceof Set
    ? new Set([...allocatedNodeIds].map(String))
    : new Set((allocatedNodeIds || []).map(String))

  const hasMultiplying = nodeSet.has(MULTIPLYING_MODIFIERS_NODE_ID)
  const hasUnwavering = nodeSet.has(UNWAVERING_VISION_NODE_ID)

  // 1. 势力动态跟随盘面（红王 / 蓝王 / 贤主）
  const hasExarch = EXARCH_NODE_IDS.some((id) => nodeSet.has(id))
  const hasEater = EATER_NODE_IDS.some((id) => nodeSet.has(id))
  const hasMaven = MAVEN_NODE_IDS.some((id) => nodeSet.has(id))

  const hasCustomSetup = Boolean(customMapSetup && typeof customMapSetup === 'object')
  const baseMapSetup = hasCustomSetup
    ? customMapSetup
    : (mode === 'guided' ? strategy?.mapSetup || null : null)

  let influenceId = 'any'
  if (hasExarch && hasEater) {
    influenceId = 'conflict'
  } else if (hasExarch) {
    influenceId = 'exarch'
  } else if (hasEater) {
    influenceId = 'eater'
  } else if (hasMaven) {
    influenceId = 'maven'
  } else if (baseMapSetup?.influence && INFLUENCE_LABELS[baseMapSetup.influence]) {
    influenceId = baseMapSetup.influence
  }

  const influenceLabel = INFLUENCE_LABELS[influenceId]?.[isEn ? 'en' : 'zh'] || INFLUENCE_LABELS.any[isEn ? 'en' : 'zh']

  // 2. 丝线槽位解析
  const rawThreadSpecs = baseMapSetup
    ? (Array.isArray(baseMapSetup.threads) ? baseMapSetup.threads : [])
    : (nodeSet.size > 0 ? inferManualThreadSpecs(nodeSet, hasMultiplying) : [])

  const usedIds = new Set()
  const threads = []
  let hasAutoPickedThreads = false

  if (hasUnwavering) {
    // 65225 坚决凝望：严格收束为至多 1 种丝线（保留首个固定主丝线；否则若原配置含凑数槽则收束为 1 条最便宜不扰图丝线）
    const firstFixed = rawThreadSpecs.find((slot) => slot?.kind === 'fixed' && ATLAS_THREAD_BY_ID[slot.id])
    if (firstFixed) {
      const spec = ATLAS_THREAD_BY_ID[firstFixed.id]
      usedIds.add(spec.id)
      threads.push(buildThreadEntry(spec, {
        count: firstFixed.count,
        itemPrices,
        lang,
        autoPicked: false,
        altIds: firstFixed.altIds
      }))
    } else {
      const hasActiveCheapest = rawThreadSpecs.some(
        (slot) => slot?.kind === 'cheapest' && (!slot.whenMultiplying || hasMultiplying)
      )
      if (hasActiveCheapest) {
        const one = pickCheapestThreads(1, { count: 1, usedIds, itemPrices, lang })
        if (one.length) {
          threads.push(one[0])
          hasAutoPickedThreads = Boolean(one[0].autoPicked)
        }
      }
    }
  } else {
    for (const slot of rawThreadSpecs) {
      if (!slot || slot.kind !== 'fixed') continue
      const spec = ATLAS_THREAD_BY_ID[slot.id]
      if (!spec || usedIds.has(spec.id)) continue
      usedIds.add(spec.id)
      threads.push(buildThreadEntry(spec, {
        count: slot.count,
        itemPrices,
        lang,
        autoPicked: false,
        altIds: slot.altIds
      }))
    }

    for (const slot of rawThreadSpecs) {
      if (!slot || slot.kind !== 'cheapest') continue
      if (slot.whenMultiplying && !hasMultiplying) continue
      const picked = pickCheapestThreads(slot.slots ?? 1, {
        count: slot.count ?? 1,
        usedIds,
        itemPrices,
        lang
      })
      for (const entry of picked) {
        if (entry.autoPicked) hasAutoPickedThreads = true
        threads.push(entry)
      }
    }
  }

  // 3. 额外刷图耗材（仅策略声明时展示）
  const rawExtras = Array.isArray(baseMapSetup?.extras) ? baseMapSetup.extras : []
  const extras = []
  for (const extra of rawExtras) {
    const spec = ATLAS_CONSUMABLE_BY_ID[extra?.id]
    if (!spec) continue
    const unitChaos = readItemChaosPrice(itemPrices, spec.id)
    const safeCount = Math.max(1, Math.round(Number(extra.count) || 1))
    const subtotalChaos = unitChaos !== null ? Number((unitChaos * safeCount).toFixed(4)) : null
    extras.push({
      id: spec.id,
      name: isEn ? spec.canonicalNameEn : spec.canonicalName,
      shortLabel: isEn ? spec.shortLabelEn : spec.shortLabel,
      count: safeCount,
      optional: Boolean(extra.optional),
      unitChaos,
      priceText: unitChaos !== null ? formatChaosShort(unitChaos) : '',
      subtotalChaos
    })
  }

  // 4. 地图要点
  let mapHint = ''
  if (baseMapSetup) {
    mapHint = isEn ? (baseMapSetup.mapHintEn || baseMapSetup.mapHint || '') : (baseMapSetup.mapHint || '')
  } else if (nodeSet.size > 0) {
    mapHint = isEn
      ? 'Custom board · Roll mods to match your build'
      : '自定义盘面 · 按 BD 过滤危险地图词缀'
  } else {
    mapHint = isEn
      ? 'Select a strategy or allocate nodes'
      : '选择策略或点亮节点以查看配套'
  }

  // 5. 单图估算总价：仅当存在必需项且全部必需项均有有效正价格 (> 0) 时展示
  const requiredPricedItems = [
    ...threads,
    ...extras.filter((item) => !item.optional)
  ]
  const canComputeTotal = requiredPricedItems.length > 0
    && requiredPricedItems.every((item) => positiveFinite(item.subtotalChaos) !== null)

  const totalChaos = canComputeTotal
    ? Number(requiredPricedItems.reduce((sum, item) => sum + item.subtotalChaos, 0).toFixed(2))
    : null

  const totalPriceText = totalChaos !== null
    ? (isEn ? `~${formatCompactChaos(totalChaos)} C / map` : `单图约 ${formatCompactChaos(totalChaos)} C`)
    : ''

  const emptyThreadsText = hasUnwavering
    ? (isEn ? 'Optional 1 thread' : '按需 1 种丝线')
    : (isEn ? '0 threads (budget / flexible)' : '0 丝线 · 低投入 / 自由搭配')

  const unwaveringBadge = hasUnwavering
    ? (isEn ? 'Unwavering: 1 type · +2 extra' : '坚决凝望：限 1 种 · 额外 +2')
    : ''

  return {
    mode,
    hasMultiplying,
    hasUnwavering,
    unwaveringBadge,
    hasAutoPickedThreads,
    threads,
    emptyThreadsText,
    extras,
    influenceId,
    influenceLabel,
    mapHint,
    totalChaos,
    totalPriceText
  }
}
