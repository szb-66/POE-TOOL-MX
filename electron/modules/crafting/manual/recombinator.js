import { findBaseById, findModifierById, findTierById } from '../datasetIndex.js'
import { rebuildMetaState, rolledAffix } from '../actionProviders.js'
import { parseClipboardToManualSession } from '../itemClipboardBridge.js'
import { normalizeCraftState } from '../model.js'
import {
  RECOMBINATOR_MODEL_LABEL,
  RECOMBINATOR_MODEL_VERSION,
  RECOMBINATOR_RESOURCE_IDS,
  RECOMBINATOR_RESOURCE_NAMES,
  analyzeUnpredictableRecombine,
  buildAffixKey,
  computePredictableSuccessModel,
  executePredictableRecombine,
  executeUnpredictableRecombine,
  getExclusiveInfo,
  validateRecombinatorInputs
} from '../recombinatorEngine.js'
import {
  captureSessionAux,
  createManualSession,
  createSeededRng,
  normalizeSessionAux,
  normalizeVariant,
  pendingSplitReason,
  recombinatorDestroyedReason,
  summarize
} from './sessionState.js'

function compactBase(base) {
  if (!base) return null
  return {
    id: base.id,
    name: base.name,
    displayName: base.displayName || base.name,
    itemClass: base.itemClass,
    categoryPath: base.categoryPath ?? [],
    maxAffixes: structuredClone(base.maxAffixes ?? { prefix: 3, suffix: 3 }),
    requiredLevel: base.requiredLevel ?? 1,
    requirements: structuredClone(base.requirements ?? { level: 1, strength: 0, dexterity: 0, intelligence: 0 }),
    qualityType: base.qualityType ?? 'none',
    socketLimit: base.socketLimit ?? 0
  }
}

function makePartnerFromSession(session) {
  return {
    baseId: session.baseId,
    base: compactBase(session.base),
    itemLevel: session.itemLevel,
    variant: structuredClone(normalizeVariant(session.variant)),
    state: normalizeCraftState(structuredClone(session.state))
  }
}

function decorateAffixList(dataset, item, sideTag) {
  if (!item?.state) return []
  const out = []
  const push = (affix, affixType, index) => {
    const excl = getExclusiveInfo(affix, dataset)
    out.push({
      key: buildAffixKey(sideTag, affixType, index, affix),
      originSide: sideTag,
      affixType,
      index,
      tierId: affix.tierId ?? '',
      modifierId: affix.modifierId ?? '',
      groupId: affix.groupId ?? '',
      name: affix.name ?? '',
      displayName: affix.displayName ?? affix.name ?? '',
      tierName: affix.tierName ?? '',
      displayTierName: affix.displayTierName ?? affix.tierName ?? '',
      text: affix.text ?? '',
      rolledText: affix.rolledText ?? affix.text ?? '',
      displayText: affix.displayText ?? affix.rolledText ?? affix.text ?? '',
      source: affix.source ?? 'natural',
      fractured: Boolean(affix.fractured),
      veiled: Boolean(affix.veiled),
      metaCraft: Boolean(affix.metaCraft),
      unmapped: Boolean(affix.unmapped),
      weight: Number(affix.weight) || 0,
      isExclusive: excl.isExclusive,
      exclusiveKind: excl.kind,
      exclusiveReason: excl.reason
    })
  }
  ;(item.state.prefixes ?? []).forEach((af, i) => push(af, 'prefix', i))
  ;(item.state.suffixes ?? []).forEach((af, i) => push(af, 'suffix', i))
  return out
}

function buildItemSummary(dataset, item, sideTag) {
  if (!item || !item.state) return null
  const base = findBaseById(dataset, item.baseId) || item.base
  return {
    side: sideTag,
    baseId: item.baseId,
    base: compactBase(base),
    itemLevel: Number(item.itemLevel) || 84,
    variant: structuredClone(normalizeVariant(item.variant)),
    rarity: item.state.rarity,
    corrupted: Boolean(item.state.corrupted),
    mirrored: Boolean(item.state.mirrored),
    split: Boolean(item.state.split),
    influences: [...(item.state.influences ?? [])],
    prefixCount: item.state.prefixes?.length || 0,
    suffixCount: item.state.suffixes?.length || 0,
    maxPrefixes: base?.maxAffixes?.prefix ?? 3,
    maxSuffixes: base?.maxAffixes?.suffix ?? 3,
    affixes: decorateAffixList(dataset, item, sideTag)
  }
}

function feeToCosts(fee) {
  if (!fee) return []
  const costs = []
  if (fee.gold > 0) {
    costs.push({
      resourceId: RECOMBINATOR_RESOURCE_IDS.gold,
      resourceName: RECOMBINATOR_RESOURCE_NAMES.gold,
      amount: fee.gold
    })
  }
  if (fee.dust > 0) {
    costs.push({
      resourceId: RECOMBINATOR_RESOURCE_IDS.dust,
      resourceName: RECOMBINATOR_RESOURCE_NAMES.dust,
      amount: fee.dust
    })
  }
  return costs
}

function pushHistoryRecord(session, inputSession, {
  beforeState,
  variantBefore,
  donorBefore,
  baseIdBefore,
  baseBefore,
  itemLevelBefore,
  auxBefore,
  event
}) {
  session.history.push({
    before: beforeState,
    after: structuredClone(session.state),
    rngBefore: inputSession.rngState,
    rngAfter: session.rngState,
    variantBefore,
    variantAfter: structuredClone(session.variant),
    donorBefore,
    donorAfter: structuredClone(session.awakenerDonor ?? null),
    baseIdBefore,
    baseIdAfter: session.baseId,
    baseBefore,
    baseAfter: structuredClone(session.base),
    itemLevelBefore,
    itemLevelAfter: session.itemLevel,
    auxBefore,
    auxAfter: captureSessionAux(session),
    event
  })
  session.future = []
}

/**
 * 构建手动模拟「重铸台」页签完整实时视图：
 * 含胚子 A/B 词缀列表、合法性校验、不可预测模式精确概率预览、可预测模式成功率预览与同 itemClass 底材列表。
 */
export function listManualRecombinatorState(dataset, rawSession, params = {}) {
  const session = normalizeSessionAux(structuredClone(rawSession))
  const mainBase = findBaseById(dataset, session.baseId) || session.base
  const itemA = session.recombinatorDestroyed
    ? null
    : {
        baseId: session.baseId,
        base: mainBase,
        itemLevel: session.itemLevel,
        variant: session.variant,
        state: session.state
      }
  const itemB = session.recombinatorPartner
    ? {
        ...session.recombinatorPartner,
        base: findBaseById(dataset, session.recombinatorPartner.baseId) || session.recombinatorPartner.base
      }
    : null

  const sameClassBases = mainBase
    ? (dataset.bases ?? [])
        .filter((b) => b.itemClass === mainBase.itemClass)
        .map((b) => ({
          id: b.id,
          name: b.name,
          displayName: b.displayName || b.name,
          itemClass: b.itemClass,
          requiredLevel: b.requiredLevel
        }))
    : []

  const summaryA = buildItemSummary(dataset, itemA, 'A')
  const summaryB = buildItemSummary(dataset, itemB, 'B')
  const splitReason = pendingSplitReason(session)
  const destroyedReason = recombinatorDestroyedReason(session)

  const inputValidation = (itemA && itemB && !splitReason && !destroyedReason)
    ? validateRecombinatorInputs(dataset, itemA, itemB)
    : {
        valid: false,
        errors: [destroyedReason || splitReason || (!itemB ? '请先配置或存入重铸供体（胚子 B）' : '当前主装备不可用')].filter(Boolean),
        warnings: []
      }

  const unpredictable = (itemA && itemB)
    ? analyzeUnpredictableRecombine(dataset, itemA, itemB)
    : {
        valid: false,
        errors: inputValidation.errors,
        warnings: [],
        modelVersion: RECOMBINATOR_MODEL_VERSION,
        modelLabel: RECOMBINATOR_MODEL_LABEL,
        baseChoiceProbabilities: { A: 0.5, B: 0.5 },
        exclusiveEntries: [],
        exclusiveConflict: false,
        nnnConflicts: { onBaseA: [], onBaseB: [] },
        affixKeepProbabilities: {},
        sideCountDistributions: { prefix: {}, suffix: {} },
        fee: null
      }

  const selectedKeys = Array.isArray(params?.selectedKeys) ? params.selectedKeys.map(String) : []
  const predictable = (itemA && itemB && selectedKeys.length > 0)
    ? computePredictableSuccessModel(dataset, itemA, itemB, selectedKeys)
    : {
        valid: false,
        errors: selectedKeys.length === 0 ? ['请在上方勾选想要定向保留的词缀'] : inputValidation.errors,
        warnings: inputValidation.warnings ?? [],
        modelVersion: RECOMBINATOR_MODEL_VERSION,
        modelLabel: RECOMBINATOR_MODEL_LABEL,
        successProbability: 0,
        destroyProbability: 0,
        baseChoiceProbabilities: { A: 0, B: 0 },
        selectedEntries: [],
        perAffixFactors: [],
        fee: null
      }

  const serializeConflict = (entry) => ({
    key: entry.key,
    originSide: entry.originSide,
    affixType: entry.affixType,
    text: entry.affix?.displayText || entry.affix?.rolledText || entry.affix?.text || entry.affix?.name || '',
    reason: entry.reason || entry.exclusiveReason || ''
  })

  return {
    modelVersion: RECOMBINATOR_MODEL_VERSION,
    modelLabel: RECOMBINATOR_MODEL_LABEL,
    destroyed: Boolean(session.recombinatorDestroyed),
    destroyedReason,
    itemA: summaryA,
    itemB: summaryB,
    sameClassBases,
    inputValidation: {
      valid: Boolean(inputValidation.valid && !splitReason && !destroyedReason),
      errors: [...new Set([
        ...(destroyedReason ? [destroyedReason] : []),
        ...(splitReason ? [splitReason] : []),
        ...(inputValidation.errors ?? [])
      ])],
      warnings: inputValidation.warnings ?? []
    },
    unpredictable: {
      valid: Boolean(unpredictable.valid && !splitReason && !destroyedReason),
      errors: unpredictable.errors ?? [],
      warnings: unpredictable.warnings ?? [],
      modelLabel: unpredictable.modelLabel || RECOMBINATOR_MODEL_LABEL,
      baseChoiceProbabilities: unpredictable.baseChoiceProbabilities,
      poolSizes: unpredictable.poolSizes ?? null,
      exclusiveConflict: Boolean(unpredictable.exclusiveConflict),
      exclusiveAffixes: (unpredictable.exclusiveEntries ?? []).map(serializeConflict),
      nnnConflicts: {
        onBaseA: (unpredictable.nnnConflicts?.onBaseA ?? []).map(serializeConflict),
        onBaseB: (unpredictable.nnnConflicts?.onBaseB ?? []).map(serializeConflict)
      },
      affixKeepProbabilities: unpredictable.affixKeepProbabilities ?? {},
      sideCountDistributions: unpredictable.sideCountDistributions ?? { prefix: {}, suffix: {} },
      fee: unpredictable.fee ?? null
    },
    predictable: {
      valid: Boolean(predictable.valid && !splitReason && !destroyedReason),
      errors: predictable.errors ?? [],
      warnings: predictable.warnings ?? [],
      modelLabel: predictable.modelLabel || RECOMBINATOR_MODEL_LABEL,
      selectedKeys,
      successProbability: predictable.successProbability ?? 0,
      destroyProbability: predictable.destroyProbability ?? 0,
      baseChoiceProbabilities: predictable.baseChoiceProbabilities,
      perAffixFactors: predictable.perAffixFactors ?? [],
      fee: predictable.fee ?? null
    }
  }
}

function captureSnapshotBefore(session) {
  return {
    beforeState: normalizeCraftState(structuredClone(session.state)),
    variantBefore: structuredClone(session.variant),
    donorBefore: structuredClone(session.awakenerDonor ?? null),
    baseIdBefore: session.baseId,
    baseBefore: structuredClone(session.base),
    itemLevelBefore: session.itemLevel,
    auxBefore: captureSessionAux(session)
  }
}

export function executeManualRecombinatorAction(dataset, inputSession, actionId, payload = {}) {
  const session = normalizeSessionAux(structuredClone(inputSession))
  const snap = captureSnapshotBefore(session)
  const safePayload = payload && typeof payload === 'object' ? payload : {}

  // 1. 从双毁空态一键重新开胚（允许在 destroyed 时调用）
  if (actionId === 'recombinator:recover-destroyed') {
    const baseId = session.initialBaseId || session.baseId
    const itemLevel = session.initialItemLevel || session.itemLevel
    const fresh = createManualSession(dataset, {
      baseId,
      itemLevel,
      variant: session.initialVariant ?? { kind: 'normal' },
      seed: session.rngState || session.seed || 1
    })
    session.baseId = fresh.baseId
    session.base = fresh.base
    session.itemLevel = fresh.itemLevel
    session.variant = structuredClone(fresh.variant)
    session.state = structuredClone(fresh.state)
    session.recombinatorDestroyed = false
    session.rngState = fresh.rngState
    const event = {
      actionId,
      actionName: '重铸损毁后重新开胚',
      operation: 'recombinator-recover',
      costs: [],
      summary: `已重新生成干净底材「${fresh.base.displayName || fresh.base.name}」（iLvl ${fresh.itemLevel}）`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 2. 清空胚子 B（随时允许）
  if (actionId === 'recombinator:clear-partner') {
    session.recombinatorPartner = null
    const event = {
      actionId,
      actionName: '清空重铸供体',
      operation: 'recombinator-clear-partner',
      costs: [],
      summary: '已清空重铸台供体（胚子 B）'
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 3. 将当前主装备存入胚子 B（可选重置主工作台为空白同底材继续做胚子 A）
  if (actionId === 'recombinator:stash-to-partner' || actionId === 'recombinator:copy-main-to-partner') {
    const destroyedReason = recombinatorDestroyedReason(session)
    if (destroyedReason) throw new Error(destroyedReason)
    const splitReason = pendingSplitReason(session)
    if (splitReason) throw new Error(splitReason)
    session.recombinatorPartner = makePartnerFromSession(session)
    const resetMain = actionId === 'recombinator:stash-to-partner' && safePayload.resetMain !== false
    if (resetMain) {
      const fresh = createManualSession(dataset, {
        baseId: session.baseId,
        itemLevel: session.itemLevel,
        variant: { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] },
        seed: (session.rngState ^ 0x51f15e) >>> 0 || 1
      })
      session.variant = structuredClone(fresh.variant)
      session.state = structuredClone(fresh.state)
      session.rngState = fresh.rngState
    }
    const event = {
      actionId,
      actionName: resetMain ? '存入胚子 B 并开新胚子 A' : '复制胚子 A 到胚子 B',
      operation: 'recombinator-stash',
      costs: [],
      summary: resetMain
        ? `已将当前工作台装备存入「胚子 B」，并重置主工作台为同底材白底以便继续打造「胚子 A」`
        : `已将当前工作台装备复制到「胚子 B」`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 4. 互换胚子 A ↔ 胚子 B
  if (actionId === 'recombinator:swap') {
    const destroyedReason = recombinatorDestroyedReason(session)
    if (destroyedReason) throw new Error(destroyedReason)
    const splitReason = pendingSplitReason(session)
    if (splitReason) throw new Error(splitReason)
    if (!session.recombinatorPartner) throw new Error('尚未配置胚子 B，无法互换')
    const oldMain = makePartnerFromSession(session)
    const partner = structuredClone(session.recombinatorPartner)
    session.baseId = partner.baseId
    session.base = partner.base || compactBase(findBaseById(dataset, partner.baseId))
    session.itemLevel = partner.itemLevel
    session.variant = normalizeVariant(partner.variant)
    session.state = normalizeCraftState(partner.state)
    session.recombinatorPartner = oldMain
    const event = {
      actionId,
      actionName: '互换胚子 A 与胚子 B',
      operation: 'recombinator-swap',
      costs: [],
      summary: `已互换主工作台（胚子 A）与重铸供体（胚子 B）`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 5. 剪贴板导入胚子 B
  if (actionId === 'recombinator:import-partner-clipboard') {
    const rawText = String(safePayload.rawText ?? '').trim()
    if (!rawText) throw new Error('请粘贴有效的 PoE 1 装备文本')
    const parsed = parseClipboardToManualSession(dataset, rawText, {
      seed: (session.rngState ^ 0x243f6a88) >>> 0 || 1,
      fallbackItemLevel: session.itemLevel
    })
    const mainBase = findBaseById(dataset, session.baseId) || session.base
    const importedBase = findBaseById(dataset, parsed.session.baseId) || parsed.session.base
    if (mainBase && importedBase && mainBase.itemClass !== importedBase.itemClass) {
      throw new Error(`导入的供体属于「${importedBase.itemClass}」，与当前主装备「${mainBase.itemClass}」类别不一致，无法放入同一重铸台`)
    }
    session.recombinatorPartner = makePartnerFromSession(parsed.session)
    const event = {
      actionId,
      actionName: '粘贴导入胚子 B',
      operation: 'recombinator-import-partner',
      costs: [],
      summary: `已导入胚子 B：${parsed.diagnostics.baseName}（iLvl ${parsed.session.itemLevel}，识别 ${parsed.diagnostics.matchedCount} 条词缀）`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 6. 按同 itemClass 快速构造胚子 B
  if (actionId === 'recombinator:create-partner') {
    const mainBase = findBaseById(dataset, session.baseId) || session.base
    const targetBaseId = safePayload.baseId || session.baseId
    const targetBase = findBaseById(dataset, targetBaseId)
    if (!targetBase) throw new Error('所选供体底材不存在')
    if (mainBase && targetBase.itemClass !== mainBase.itemClass) {
      throw new Error('供体底材必须与主装备属于同一装备类型')
    }
    const itemLevel = Math.max(
      targetBase.requiredLevel || 1,
      Math.min(100, Math.trunc(Number(safePayload.itemLevel) || session.itemLevel || 84))
    )
    const variant = normalizeVariant(safePayload.variant ?? { kind: 'normal' })
    const created = createManualSession(dataset, {
      baseId: targetBase.id,
      itemLevel,
      variant,
      rarity: ['magic', 'rare'].includes(safePayload.rarity) ? safePayload.rarity : 'rare',
      seed: (session.rngState ^ 0x85a308d3) >>> 0 || 1
    })
    const rng = createSeededRng(created.rngState)
    if (Array.isArray(safePayload.affixes)) {
      for (const spec of safePayload.affixes) {
        const located = spec?.tierId ? findTierById(dataset, spec.tierId) : null
        if (!located) continue
        const af = rolledAffix(located.modifier, located.tier, rng, { fractured: Boolean(spec.fractured) })
        const listKey = af.affixType === 'prefix' ? 'prefixes' : 'suffixes'
        const limit = created.state.rarity === 'magic' ? 1 : (targetBase.maxAffixes?.[af.affixType] ?? 3)
        if (created.state[listKey].length < limit && !created.state[listKey].some((e) => e.groupId === af.groupId)) {
          created.state[listKey].push(af)
        }
      }
    }
    rebuildMetaState(created.state)
    created.state = normalizeCraftState(created.state)
    session.recombinatorPartner = makePartnerFromSession(created)
    const event = {
      actionId,
      actionName: '构造重铸供体（胚子 B）',
      operation: 'recombinator-create-partner',
      costs: [],
      summary: `已构造胚子 B：${targetBase.displayName || targetBase.name}（iLvl ${itemLevel}，${created.state.prefixes.length}前/${created.state.suffixes.length}后）`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 7. 快速给胚子 B 增删词缀 / 切换破裂状态
  if (actionId === 'recombinator:partner-add-affix') {
    if (!session.recombinatorPartner) {
      const created = createManualSession(dataset, {
        baseId: session.baseId,
        itemLevel: session.itemLevel,
        rarity: 'rare',
        seed: (session.rngState ^ 0x13198a2e) >>> 0 || 1
      })
      session.recombinatorPartner = makePartnerFromSession(created)
    }
    const partner = session.recombinatorPartner
    const partnerBase = findBaseById(dataset, partner.baseId) || partner.base
    const located = safePayload.tierId
      ? findTierById(dataset, safePayload.tierId)
      : (() => {
          const mod = safePayload.modifierId ? findModifierById(dataset, safePayload.modifierId) : null
          return mod && mod.tiers?.[0] ? { modifier: mod, tier: mod.tiers[0] } : null
        })()
    if (!located) throw new Error('所选词缀阶级不存在')
    const rng = createSeededRng((session.rngState ^ 0x03707344) >>> 0 || 1)
    const af = rolledAffix(located.modifier, located.tier, rng, { fractured: Boolean(safePayload.fractured) })
    const listKey = af.affixType === 'prefix' ? 'prefixes' : 'suffixes'
    if (partner.state.rarity === 'normal') partner.state.rarity = 'rare'
    const limit = partner.state.rarity === 'magic' ? 1 : (partnerBase?.maxAffixes?.[af.affixType] ?? 3)
    if (partner.state[listKey].length >= limit) {
      if (partner.state.rarity === 'magic' && (partnerBase?.maxAffixes?.[af.affixType] ?? 3) > 1) {
        partner.state.rarity = 'rare'
      } else {
        throw new Error(`胚子 B 的${af.affixType === 'prefix' ? '前缀' : '后缀'}槽位已满`)
      }
    }
    const occupied = new Set([...partner.state.prefixes, ...partner.state.suffixes].map((e) => e.groupId))
    if (occupied.has(af.groupId)) throw new Error('胚子 B 已存在同词缀组互斥词缀')
    partner.state[listKey].push(af)
    rebuildMetaState(partner.state)
    partner.state = normalizeCraftState(partner.state)
    session.rngState = rng.state()
    const event = {
      actionId,
      actionName: '为胚子 B 添加词缀',
      operation: 'recombinator-partner-edit',
      costs: [],
      summary: `已为胚子 B 添加词缀：${af.rolledText || af.text}`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  if (actionId === 'recombinator:partner-remove-affix') {
    if (!session.recombinatorPartner) throw new Error('尚未配置胚子 B')
    const listKey = safePayload.affixType === 'suffix' ? 'suffixes' : 'prefixes'
    const idx = Math.trunc(Number(safePayload.index))
    const list = session.recombinatorPartner.state[listKey]
    if (!Array.isArray(list) || idx < 0 || idx >= list.length) throw new Error('目标词缀索引无效')
    const [removed] = list.splice(idx, 1)
    rebuildMetaState(session.recombinatorPartner.state)
    session.recombinatorPartner.state = normalizeCraftState(session.recombinatorPartner.state)
    const event = {
      actionId,
      actionName: '移除胚子 B 词缀',
      operation: 'recombinator-partner-edit',
      costs: [],
      summary: `已从胚子 B 移除词缀：${removed.rolledText || removed.text}`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  if (actionId === 'recombinator:partner-toggle-fractured') {
    if (!session.recombinatorPartner) throw new Error('尚未配置胚子 B')
    const listKey = safePayload.affixType === 'suffix' ? 'suffixes' : 'prefixes'
    const idx = Math.trunc(Number(safePayload.index))
    const list = session.recombinatorPartner.state[listKey]
    if (!Array.isArray(list) || idx < 0 || idx >= list.length) throw new Error('目标词缀索引无效')
    const target = list[idx]
    const nextFrac = !target.fractured
    if (nextFrac) {
      for (const af of [...session.recombinatorPartner.state.prefixes, ...session.recombinatorPartner.state.suffixes]) {
        af.fractured = false
      }
      target.fractured = true
      session.recombinatorPartner.variant = {
        kind: 'fractured',
        influences: [],
        fracturedTierId: target.tierId || null,
        implicits: []
      }
      if (session.recombinatorPartner.state.rarity === 'normal') session.recombinatorPartner.state.rarity = 'rare'
    } else {
      target.fractured = false
      if (session.recombinatorPartner.variant?.kind === 'fractured') {
        session.recombinatorPartner.variant = { kind: 'normal', influences: [], fracturedTierId: null, implicits: [] }
      }
    }
    session.recombinatorPartner.state = normalizeCraftState(session.recombinatorPartner.state)
    const event = {
      actionId,
      actionName: nextFrac ? '设置胚子 B 破裂词缀' : '取消胚子 B 破裂标记',
      operation: 'recombinator-partner-edit',
      costs: [],
      summary: `${nextFrac ? '已将胚子 B 词缀设为破裂' : '已取消胚子 B 词缀破裂状态'}：${target.rolledText || target.text}`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  // 8. 执行重铸台合成（不可预测随机模式 / 可预测指定模式）
  if (actionId === 'recombinator:execute-unpredictable' || actionId === 'recombinator:execute-predictable') {
    const destroyedReason = recombinatorDestroyedReason(session)
    if (destroyedReason) throw new Error(destroyedReason)
    const splitReason = pendingSplitReason(session)
    if (splitReason) throw new Error(splitReason)
    if (!session.recombinatorPartner) throw new Error('请先配置重铸供体（胚子 B）')

    const itemA = {
      baseId: session.baseId,
      base: findBaseById(dataset, session.baseId) || session.base,
      itemLevel: session.itemLevel,
      variant: session.variant,
      state: session.state
    }
    const itemB = {
      ...session.recombinatorPartner,
      base: findBaseById(dataset, session.recombinatorPartner.baseId) || session.recombinatorPartner.base
    }
    const rng = createSeededRng(session.rngState)
    session.foreseeing = false

    if (actionId === 'recombinator:execute-unpredictable') {
      const result = executeUnpredictableRecombine(dataset, itemA, itemB, rng)
      if (!result.ok) throw new Error(result.error || '不可预测重铸失败')

      session.baseId = result.baseId
      session.base = compactBase(result.base)
      session.itemLevel = result.itemLevel
      session.variant = normalizeVariant(result.variant)
      session.state = normalizeCraftState(result.state)
      session.recombinatorPartner = null
      session.recombinatorDestroyed = false
      session.rngState = rng.state()

      const costs = feeToCosts(result.fee)
      const baseLabel = session.base.displayName || session.base.name
      const modCount = session.state.prefixes.length + session.state.suffixes.length
      const action = { id: actionId, name: '重铸台 · 随机合成' }
      const event = {
        ...summarize(snap.beforeState, session.state, action),
        operation: 'recombinator-unpredictable',
        costs,
        recombinatorResult: {
          mode: 'unpredictable',
          succeeded: true,
          destroyed: false,
          chosenSide: result.chosenSide,
          chosenBaseName: baseLabel,
          itemLevel: result.itemLevel,
          fee: result.fee,
          droppedNnnCount: result.diagnostics.droppedNnn.length,
          droppedExclusiveCount: result.diagnostics.droppedExclusive.length
        },
        summary: `重铸台（随机模式）：选中胚子 ${result.chosenSide}「${baseLabel}」（iLvl ${result.itemLevel}），成品保留 ${session.state.prefixes.length}前/${session.state.suffixes.length}后（共 ${modCount} 词），预计消耗 ${result.fee.gold.toLocaleString('zh-CN')} 金币 + ${result.fee.dust.toLocaleString('zh-CN')} 奇术之尘`
      }
      pushHistoryRecord(session, inputSession, { ...snap, event })
      return { session, event }
    }

    // 可预测模式
    const selectedKeys = Array.isArray(safePayload.selectedKeys) ? safePayload.selectedKeys.map(String) : []
    const result = executePredictableRecombine(dataset, itemA, itemB, selectedKeys, rng)
    if (!result.ok) throw new Error(result.error || '可预测重铸参数不合法')

    const costs = feeToCosts(result.fee)
    session.rngState = rng.state()
    session.recombinatorPartner = null

    if (result.succeeded) {
      session.baseId = result.baseId
      session.base = compactBase(result.base)
      session.itemLevel = result.itemLevel
      session.variant = normalizeVariant(result.variant)
      session.state = normalizeCraftState(result.state)
      session.recombinatorDestroyed = false

      const baseLabel = session.base.displayName || session.base.name
      const action = { id: actionId, name: '重铸台 · 可预测合成（成功）' }
      const event = {
        ...summarize(snap.beforeState, session.state, action),
        operation: 'recombinator-predictable-success',
        costs,
        recombinatorResult: {
          mode: 'predictable',
          succeeded: true,
          destroyed: false,
          chosenSide: result.chosenSide,
          chosenBaseName: baseLabel,
          itemLevel: result.itemLevel,
          successProbability: result.model.successProbability,
          fee: result.fee
        },
        summary: `重铸台（可预测模式 · 成功 ${(result.model.successProbability * 100).toFixed(1)}%）：继承胚子 ${result.chosenSide}「${baseLabel}」（iLvl ${result.itemLevel}），精准保留所选 ${session.state.prefixes.length}前/${session.state.suffixes.length}后，消耗 ${result.fee.gold.toLocaleString('zh-CN')} 金币 + ${result.fee.dust.toLocaleString('zh-CN')} 奇术之尘`
      }
      pushHistoryRecord(session, inputSession, { ...snap, event })
      return { session, event }
    }

    // 可预测失败：双胚子同时损毁！同步清理残留势力/拓印/预见/古灵支配状态（Undo 仍可从 snap 完整还原）
    session.recombinatorDestroyed = true
    session.variant = normalizeVariant({ kind: 'normal' })
    session.imprint = null
    session.foreseeing = null
    session.pendingSplitResults = []
    session.state = normalizeCraftState({
      ...session.state,
      rarity: 'normal',
      prefixes: [],
      suffixes: [],
      influences: [],
      eldritchDominance: null
    })
    const event = {
      actionId,
      actionName: '重铸台 · 可预测合成（失败双毁）',
      operation: 'recombinator-predictable-destroyed',
      costs,
      recombinatorResult: {
        mode: 'predictable',
        succeeded: false,
        destroyed: true,
        chosenSide: null,
        successProbability: result.model.successProbability,
        fee: result.fee
      },
      summary: `重铸台（可预测模式 · 失败双毁，成功率 ${(result.model.successProbability * 100).toFixed(1)}%）：胚子 A 与胚子 B 同时损毁！消耗 ${result.fee.gold.toLocaleString('zh-CN')} 金币 + ${result.fee.dust.toLocaleString('zh-CN')} 奇术之尘（可点击「撤销」完整恢复双胚子）`
    }
    pushHistoryRecord(session, inputSession, { ...snap, event })
    return { session, event }
  }

  throw new Error(`未知重铸台操作：${actionId}`)
}
