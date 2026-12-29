/**
 * 挑战页三处 UI 入口共享的按需市集动作映射辅助函数（纯函数，绝不自动发请求）。
 */

import {
  findChallengeItemSpec,
  getMarketSpecForSubItem,
  getMarketSpecForThread,
  getMarketSpecForConsumable
} from '../../../shared/challengeMarketSpecs.js'

const SUB_STRATEGY_ACTIONS = Object.freeze({
  '19.2': {
    strategyId: 'ch19_25_corrupted_card',
    labelCn: '查腐化命运卡',
    labelEn: 'Cheapest Cards'
  },
  '20.2': {
    strategyId: 'ch20_unique',
    labelCn: '查最便宜配方',
    labelEn: 'Cheapest Recipe'
  },
  '20.3': {
    strategyId: 'ch20_influence',
    labelCn: '查最便宜势力',
    labelEn: 'Cheapest Influence'
  },
  '20.4': {
    strategyId: 'ch20_influenced_set',
    labelCn: '查最便宜套装',
    labelEn: 'Cheapest Rare Set'
  },
  '25.3': {
    strategyId: 'ch25_tainted_currency',
    labelCn: '查污秽通货',
    labelEn: 'Cheapest Tainted'
  },
  '25.5': {
    strategyId: 'ch19_25_corrupted_card',
    labelCn: '查腐化命运卡',
    labelEn: 'Cheapest Cards'
  }
})

const CHALLENGE_HEADER_ACTIONS = Object.freeze({
  15: { kind: 'strategy', strategyId: 'ch15_currency', labelCn: '最便宜通货清单', labelEn: 'Cheapest 12', hasDirectUrl: false },
  21: { kind: 'single_item', specId: 'challenge:21', labelCn: '查沙海幻境图', labelEn: 'Mirage Maps', hasDirectUrl: true },
  22: { kind: 'strategy', strategyId: 'ch22_viscera', labelCn: '比价便宜内脏', labelEn: 'Cheapest 8 Viscera', hasDirectUrl: false },
  23: { kind: 'strategy', strategyId: 'ch23_unique_maps', labelCn: '比价 15 张传奇图', labelEn: 'Cheapest 15 Maps', hasDirectUrl: false },
  28: { kind: 'strategy', strategyId: 'ch28_league_boss', labelCn: '比价首领门票', labelEn: 'Boss Tickets', hasDirectUrl: false },
  34: { kind: 'strategy', strategyId: 'ch34_pinnacle_boss', labelCn: '比价巅峰门票', labelEn: 'Pinnacle Tickets', hasDirectUrl: false },
  35: { kind: 'single_item', specId: 'challenge:35', labelCn: '查起源者 8 词图', labelEn: '8-Mod Maps', hasDirectUrl: true },
  38: { kind: 'single_item', specId: 'challenge:38', labelCn: '查诅咒宝宝', labelEn: 'Cursed Poppet', hasDirectUrl: true },
  39: { kind: 'strategy', strategyId: 'ch39_uber_boss', labelCn: '比价 85 级门票', labelEn: 'Lv85 Tickets', hasDirectUrl: false }
})

export function getChallengeHeaderMarketAction(challengeIndex, { scope = 'global', isEn = false } = {}) {
  const def = CHALLENGE_HEADER_ACTIONS[Number(challengeIndex)]
  if (!def) return null
  const baseKey = def.kind === 'strategy' ? def.strategyId : `item:${def.specId}`
  return {
    kind: def.kind,
    strategyId: def.strategyId || '',
    specId: def.specId || '',
    queryKey: `${scope}:${baseKey}`,
    label: isEn ? def.labelEn : def.labelCn,
    hasDirectUrl: Boolean(def.hasDirectUrl)
  }
}

export function getSubItemMarketAction(subId, { scope = 'global', isEn = false } = {}) {
  const key = String(subId || '').trim()
  if (!key) return null

  const strategyDef = SUB_STRATEGY_ACTIONS[key]
  if (strategyDef) {
    return {
      kind: 'strategy',
      strategyId: strategyDef.strategyId,
      specId: '',
      queryKey: `${scope}:sub:${key}:${strategyDef.strategyId}`,
      label: isEn ? strategyDef.labelEn : strategyDef.labelCn,
      hasDirectUrl: false
    }
  }

  const spec = getMarketSpecForSubItem(key)
  if (!spec) return null

  // #15 通货单品默认轻量化仅提供「市集 ↗」，由挑战头部提供最便宜清单
  const directOnly = spec.challengeIndex === 15
  return {
    kind: 'single_item',
    strategyId: '',
    specId: spec.id,
    queryKey: `${scope}:item:${spec.id}`,
    label: isEn ? 'Price' : '查价',
    hasDirectUrl: true,
    directOnly
  }
}

export function getThreadMarketAction(threadId, { scope = 'wave', isEn = false } = {}) {
  const spec = getMarketSpecForThread(threadId)
  if (!spec) return null
  return {
    kind: 'single_item',
    strategyId: '',
    specId: spec.id,
    queryKey: `${scope}:item:${spec.id}`,
    title: isEn ? spec.nameEn : spec.nameCn,
    hasDirectUrl: true
  }
}

export function getConsumableMarketAction(consumableId, { scope = 'wave', isEn = false } = {}) {
  const spec = getMarketSpecForConsumable(consumableId) || findChallengeItemSpec(`consumable:${consumableId}`)
  if (!spec) return null
  return {
    kind: 'single_item',
    strategyId: '',
    specId: spec.id,
    queryKey: `${scope}:item:${spec.id}`,
    title: isEn ? spec.nameEn : spec.nameCn,
    hasDirectUrl: true
  }
}
