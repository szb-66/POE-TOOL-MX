import { createDefaultActionRegistry } from '../actionProviders.js'
import { normalizeCraftState } from '../model.js'
import {
  actionContext,
  captureSessionAux,
  consumeForeseeing,
  createSeededRng,
  normalizeSessionAux,
  pendingSplitReason,
  summarize
} from './sessionState.js'

function performManualCurrency(dataset, inputSession, actionId, registry) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const pendingReason = pendingSplitReason(session)
  if (pendingReason) throw new Error(pendingReason)
  const rng = createSeededRng(session.rngState)
  const context = actionContext(dataset, session, rng)
  const action = registry.get(actionId)
  if (!action || action.category !== 'currency') throw new Error('未知通货动作')
  const mirrorSourceItem = actionId === 'currency:mirror-of-kalandra' ? {
    itemId: session.activeItemId, baseId: session.baseId, itemLevel: session.itemLevel,
    state: normalizeCraftState(session.state), variant: structuredClone(session.variant)
  } : null
  registry.apply(actionId, context)
  session.state = normalizeCraftState(context.state)
  let mirrorCreatedItem = null
  if (mirrorSourceItem) {
    const itemId = `${session.activeItemId}:mirror:${session.history.length + 1}`
    session.activeItemId = itemId
    mirrorCreatedItem = {
      itemId, baseId: session.baseId, itemLevel: session.itemLevel,
      state: structuredClone(session.state), variant: structuredClone(session.variant)
    }
  }
  let fracturedModifier = null
  if (actionId === 'currency:fracturing') {
    fracturedModifier = [...session.state.prefixes, ...session.state.suffixes].find((affix) => affix.fractured)
    session.variant = {
      kind: 'fractured', influences: [], fracturedTierId: fracturedModifier.tierId, implicits: []
    }
  }
  session.rngState = rng.state()
  consumeForeseeing(session)
  return { session, action, fracturedModifier, mirrorSourceItem, mirrorCreatedItem }
}

export function inspectManualCurrencies(dataset, session, registry = createDefaultActionRegistry()) {
  normalizeSessionAux(session)
  const context = actionContext(dataset, session, () => 0.5)
  const pendingReason = pendingSplitReason(session)
  return registry.list().filter((entry) => entry.category === 'currency').map((entry) => {
    const inspected = registry.inspect(entry.id, context)
    if (session.state.mirrored) return {
      ...inspected, canApply: false,
      unavailableReason: entry.id === 'currency:mirror-of-kalandra' ? '镜像副本不能再次复制' : '镜像物品不能被修改',
      preview: null
    }
    if (pendingReason) return { ...inspected, canApply: false, unavailableReason: pendingReason, preview: null }
    if (!session.foreseeing || !inspected.canApply) return { ...inspected, preview: null }
    try {
      const simulated = performManualCurrency(dataset, session, entry.id, registry)
      return { ...inspected, preview: { state: structuredClone(simulated.session.state), variant: structuredClone(simulated.session.variant) } }
    } catch {
      /* 预见模拟不可用时降级隐藏预览，不影响通货可用性检查 */
      return { ...inspected, preview: null }
    }
  })
}

export function previewManualCurrency(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  if (!session.foreseeing) throw new Error('当前物品没有希内科拉预见状态')
  const result = performManualCurrency(dataset, session, actionId, registry)
  return { actionId, state: structuredClone(result.session.state), variant: structuredClone(result.session.variant) }
}

export function executeManualCurrency(dataset, inputSession, actionId, registry = createDefaultActionRegistry()) {
  const sourceSession = normalizeSessionAux(structuredClone(inputSession))
  const before = normalizeCraftState(sourceSession.state)
  const variantBefore = structuredClone(sourceSession.variant)
  const auxBefore = captureSessionAux(sourceSession)
  const { session, action, fracturedModifier, mirrorSourceItem, mirrorCreatedItem } = performManualCurrency(dataset, sourceSession, actionId, registry)
  const event = mirrorCreatedItem ? {
    actionId: action.id, actionName: action.name,
    summary: '卡兰德之镜：原件未改变，已生成镜像副本并切换为当前装备',
    costs: structuredClone(action.cost ?? []), operation: 'mirror-copy',
    sourceItem: mirrorSourceItem, createdMirrorItem: mirrorCreatedItem
  } : { ...summarize(before, session.state, action), costs: structuredClone(action.cost ?? []), ...(fracturedModifier ? { fracturedModifier: structuredClone(fracturedModifier) } : {}) }
  session.history.push({
    before, after: structuredClone(session.state), rngBefore: inputSession.rngState, rngAfter: session.rngState,
    variantBefore, variantAfter: structuredClone(session.variant), auxBefore, auxAfter: captureSessionAux(session), event
  })
  session.future = []
  return { session, event }
}
