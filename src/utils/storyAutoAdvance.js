import {
  inferActNumberFromChapter,
  isKnownStoryAreaId,
  isStoryTownArea,
  normalizeStoryAreaId,
  resolveStepAreaId
} from '../../shared/storyAreaCatalog.js'
import { buildStoryFlow } from './storyGuide.js'

export const DEFAULT_AUTO_ADVANCE_WINDOW = 6
export const DEFAULT_TOWN_AUTO_ADVANCE_WINDOW = 2

/**
 * 顺向有界窗口进图跳步匹配：
 * - 严禁倒退回旧步骤；
 * - 主城 (*_town) 仅允许在 +1 ~ +2 步内命中明确绑定该主城的回城交任务/到达步骤，避免中途回城卖装乱跳；
 * - 普通野外/副本图在当前步骤往后 1 ~ windowSize 步内命中最早匹配步骤。
 */
export function findNextStoryStepForArea({
  chapters = [],
  currentStepId = null,
  areaId = '',
  windowSize = DEFAULT_AUTO_ADVANCE_WINDOW,
  townWindowSize = DEFAULT_TOWN_AUTO_ADVANCE_WINDOW
} = {}) {
  const normalizedAreaId = normalizeStoryAreaId(areaId)
  if (!normalizedAreaId || !isKnownStoryAreaId(normalizedAreaId)) return null

  const flow = buildStoryFlow(chapters)
  if (!flow.length) return null

  const currentIndex = flow.findIndex(item => item.step.id === currentStepId)
  if (currentIndex < 0) return null

  const enteringTown = isStoryTownArea(normalizedAreaId)
  const boundedWindow = enteringTown
    ? Math.max(1, Math.floor(Number(townWindowSize) || DEFAULT_TOWN_AUTO_ADVANCE_WINDOW))
    : Math.max(1, Math.floor(Number(windowSize) || DEFAULT_AUTO_ADVANCE_WINDOW))
  const maxIndex = Math.min(flow.length - 1, currentIndex + boundedWindow)

  for (let index = currentIndex + 1; index <= maxIndex; index += 1) {
    const entry = flow[index]
    const act = inferActNumberFromChapter(entry.chapter?.name, entry.chapterIndex)
    const stepAreaId = resolveStepAreaId(entry.step, { act })
    if (stepAreaId === normalizedAreaId) {
      return {
        entry,
        index,
        matchedAreaId: normalizedAreaId,
        distance: index - currentIndex
      }
    }
  }
  return null
}

/**
 * 消费 clientEvents 快照中的新增 area-entered 事件：
 * - 首次快照仅记录水位线（watermark），绝不消费历史事件；
 * - 忽略 recovered 恢复态事件，只消费新产生的 sequence > lastSequence 事件；
 * - 当客户端事件中心重新初始化导致 sequence 归零时自动对齐水位线。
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
      if (snapshot?.state === 'stopped' || snapshot?.state === 'initializing') {
        lastSequence = 0
      }
      return []
    }
    if (maxSeq < lastSequence) {
      // 日志服务重启后 sequence 重新计数：若新快照仅含非恢复实时事件且从 1 起步，则消费；否则重设水位线
      lastSequence = 0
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
