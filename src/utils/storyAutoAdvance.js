import {
  inferActNumberFromChapter,
  isKnownStoryAreaId,
  isStoryTownArea,
  normalizeStoryAreaId,
  resolveStepAreaId
} from '../../shared/storyAreaCatalog.js'
import { buildStoryFlow } from './storyGuide.js'

const PASSIVE_OR_TRIAL_PATTERN = /\[(?:\+\d+\s*(?:天赋|passive)|(?:普通|残酷|无情)?试炼|(?:normal|cruel|merciless)?\s*trial|迷宫试炼|升华试炼)/i

function resolveEntryAreaId(entry) {
  if (!entry?.step) return ''
  const act = inferActNumberFromChapter(entry.chapter?.name, entry.chapterIndex)
  return resolveStepAreaId(entry.step, { act })
}

function isSkippableIntermediateStep(entry, currentAreaId) {
  if (!entry?.step) return false
  const text = String(entry.step.text || '')
  if (PASSIVE_OR_TRIAL_PATTERN.test(text)) return false
  const areaId = resolveEntryAreaId(entry)
  return !areaId || (Boolean(currentAreaId) && areaId === currentAreaId)
}

/**
 * 紧邻顺向进图跳步匹配：
 * - 严禁倒退回旧步骤；
 * - 主城 (*_town) 严格仅匹配紧邻下一步 (offset === 1)，避免中途回城卖装或跨章回城跳过支线；
 * - 非主城区域优先匹配紧邻下一步 (offset === 1)；仅当中间一步为无独立切图且不含未完成试炼/天赋的纯提醒/同图衔接步时，允许匹配 offset === 2；绝不跨过分支地图跳到 +3~+6。
 */
export function findNextStoryStepForArea({
  chapters = [],
  currentStepId = null,
  areaId = ''
} = {}) {
  const normalizedAreaId = normalizeStoryAreaId(areaId)
  if (!normalizedAreaId || !isKnownStoryAreaId(normalizedAreaId)) return null

  const flow = buildStoryFlow(chapters)
  if (!flow.length) return null

  const currentIndex = flow.findIndex(item => item.step.id === currentStepId)
  if (currentIndex < 0 || currentIndex + 1 >= flow.length) return null

  const currentAreaId = resolveEntryAreaId(flow[currentIndex])
  const nextEntry = flow[currentIndex + 1]
  const nextAreaId = resolveEntryAreaId(nextEntry)

  if (nextAreaId === normalizedAreaId) {
    return {
      entry: nextEntry,
      index: currentIndex + 1,
      matchedAreaId: normalizedAreaId,
      distance: 1
    }
  }

  // 主城严格仅允许 offset === 1
  if (isStoryTownArea(normalizedAreaId)) return null

  // 非主城：仅当中间步为无独立切图且不含试炼/天赋的纯提醒/同图衔接步时，允许匹配 offset === 2
  if (currentIndex + 2 < flow.length && isSkippableIntermediateStep(nextEntry, currentAreaId)) {
    const secondEntry = flow[currentIndex + 2]
    const secondAreaId = resolveEntryAreaId(secondEntry)
    if (secondAreaId === normalizedAreaId) {
      return {
        entry: secondEntry,
        index: currentIndex + 2,
        matchedAreaId: normalizedAreaId,
        distance: 2
      }
    }
  }

  return null
}

/**
 * 消费 clientEvents 快照中的新增 area-entered 事件：
 * - 首次快照仅记录水位线（watermark），绝不消费历史事件；
 * - 当 snapshot.events 为空时无条件将水位线归零，避免 ClientEventsService.initialize() 清空队列后吞掉首图 sequence=1；
 * - 当 maxSeq < lastSequence（日志服务重置产生新序列）时，将水位线对齐到新流且不回放历史缓冲；
 * - 忽略 recovered 恢复态事件，只消费新产生的 sequence > lastSequence 事件；
 * - prime() 仅在尚未初始化时生效，防止异步 getStatus() 返回较旧快照覆盖已收到的实时事件水位线。
 */
export function createClientAreaEventCursor() {
  let initialized = false
  let lastSequence = 0

  function maxEventSequence(events) {
    let maxSeq = 0
    for (const event of events) {
      const seq = Number(event?.sequence)
      if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq
    }
    return maxSeq
  }

  function prime(snapshot) {
    if (initialized) return []
    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    lastSequence = maxEventSequence(events)
    initialized = true
    return []
  }

  function consume(snapshot) {
    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    const maxSeq = maxEventSequence(events)
    if (!initialized) {
      lastSequence = maxSeq
      initialized = true
      return []
    }
    if (!events.length) {
      lastSequence = 0
      return []
    }
    if (maxSeq < lastSequence) {
      lastSequence = maxSeq
      return []
    }
    const fresh = events
      .filter(event => (
        event
        && event.type === 'area-entered'
        && event.recovered !== true
        && Number.isInteger(Number(event.sequence))
        && Number(event.sequence) > lastSequence
      ))
      .sort((a, b) => Number(a.sequence) - Number(b.sequence))
    if (maxSeq > lastSequence) lastSequence = maxSeq
    return fresh
  }

  function reset() {
    initialized = false
    lastSequence = 0
  }

  return {
    prime,
    consume,
    reset,
    get lastSequence() { return lastSequence },
    get initialized() { return initialized }
  }
}
