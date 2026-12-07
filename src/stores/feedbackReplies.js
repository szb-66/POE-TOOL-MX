import { serverStorage as localStorage } from '../../shared/serverStorage.js'
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { electronApi } from '../api/electron.js'

const SEEN_KEY = 'feedback.aliyun-v1.seen'
const ACTIVE_KEY = 'feedback.aliyun-v1.active'

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* ponytail: 存储不可用时放弃持久化，功能退化为每次启动按当前内存态运行 */ }
}

function replyCount(value) {
  const count = Number(value)
  return Number.isFinite(count) && count > 0 ? count : 0
}

export const useFeedbackRepliesStore = defineStore('feedbackReplies', () => {
  // 新服务从空库开始；旧会话标记不能用于认领新服务身份。
  try {
    localStorage.removeItem('feedback.seen')
    localStorage.removeItem('feedback.active')
  } catch { /* 存储不可用时仍使用独立的新命名空间。 */ }
  const unread = ref([])
  const lastRealtimeEvent = ref(null)
  const activeConversationId = ref('')
  let startupCheckPromise = null
  let realtimeUnsubscribe = null
  let realtimeSeq = 0

  const unreadCount = computed(() => unread.value.length)

  function matchesFeedbackTarget(item, targetId) {
    const needle = String(targetId || '')
    if (!needle || !item) return false
    return String(item.id || '') === needle || String(item.feedbackId || '') === needle
  }

  function setActiveConversation(feedbackId) {
    activeConversationId.value = String(feedbackId || '')
  }

  function loadSeen() {
    const value = readJson(SEEN_KEY, {})
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  }

  function loadActive() {
    const value = readJson(ACTIVE_KEY, [])
    return Array.isArray(value) ? value.map(String) : []
  }

  function persistActive(ids) { writeJson(ACTIVE_KEY, [...ids]) }

  function markSeen(feedbackId, adminReplyCount, lastMessageAuthor = '') {
    const id = String(feedbackId || '')
    if (!id) return
    const seen = loadSeen()
    seen[id] = replyCount(adminReplyCount)
    writeJson(SEEN_KEY, seen)
    unread.value = unread.value.filter(item => item.id !== id)
    // 仅当管理员最后发言（已无等待中的答复）才移出活跃集合；信息不足时保守保留。
    if (lastMessageAuthor === 'admin') {
      persistActive(loadActive().filter(activeId => activeId !== id))
    }
  }

  function reactivate(feedbackId) {
    const id = String(feedbackId || '')
    if (!id) return
    const active = loadActive()
    if (!active.includes(id)) {
      active.push(id)
      persistActive(active)
    }
  }

  function registerSubmitted(feedbackId) {
    const id = String(feedbackId || '')
    if (!id) return
    const seen = loadSeen()
    seen[id] = 0
    writeJson(SEEN_KEY, seen)
    reactivate(id)
  }

  async function runStartupCheck({ notify } = {}) {
    const active = loadActive()
    if (!active.length) return
    let result
    try {
      result = await electronApi.feedback.list()
    } catch {
      return
    }
    if (!result?.success) return
    const activeSet = new Set(active)
    const seen = loadSeen()
    const items = Array.isArray(result.items) ? result.items : []
    const found = []
    const nextActive = []
    for (const item of items) {
      const id = String(item?.id ?? '')
      if (!id || !activeSet.has(id)) continue
      const count = replyCount(item.adminReplyCount)
      const seenCount = replyCount(seen[id])
      if (count > seenCount) found.push({ id, feedbackId: item.feedbackId, title: item.title })
      // 等待答复（用户最后发言）或存在未读时保持活跃；管理员最后发言且已读则沉寂移出。
      if (item.lastMessageAuthor === 'admin' && count <= seenCount) continue
      nextActive.push(id)
    }
    persistActive(nextActive)
    unread.value = found
    if (found.length && typeof notify === 'function') notify(found)
  }

  function startupCheck({ notify } = {}) {
    if (startupCheckPromise) return startupCheckPromise
    startupCheckPromise = runStartupCheck({ notify }).catch(() => {}).finally(() => { startupCheckPromise = null })
    return startupCheckPromise
  }

  async function handleRealtimeEvent(event, { notify } = {}) {
    if (!event || typeof event !== 'object') return
    const type = String(event.type || '')
    const targetId = String(event.feedbackId || event.id || '')
    if (!type) return

    const stampedEvent = {
      ...event,
      type,
      feedbackId: targetId,
      seq: ++realtimeSeq,
      receivedAt: Date.now()
    }
    lastRealtimeEvent.value = stampedEvent

    if (type !== 'feedback_reply' && type !== 'feedback_status') return

    let items = []
    let listed = false
    try {
      const result = await electronApi.feedback.list()
      if (result?.success && Array.isArray(result.items)) {
        items = result.items
        listed = true
      }
    } catch {
      listed = false
    }

    const matched = listed ? items.find(item => matchesFeedbackTarget(item, targetId)) : null
    const resolvedId = String(matched?.id || targetId)
    const isViewingTarget = Boolean(
      activeConversationId.value && (
        activeConversationId.value === resolvedId
        || (matched && matchesFeedbackTarget(matched, activeConversationId.value))
      )
    )

    if (listed) {
      const seen = loadSeen()
      const activeSet = new Set(loadActive())
      if (resolvedId && type === 'feedback_reply') activeSet.add(resolvedId)

      const nextUnread = []
      const nextActive = []
      for (const item of items) {
        const id = String(item?.id ?? '')
        if (!id) continue
        const count = replyCount(item.adminReplyCount)
        const seenCount = replyCount(seen[id])
        const isCurrentTarget = Boolean(matched && id === String(matched.id))
        if (count > seenCount && !(isCurrentTarget && isViewingTarget)) {
          nextUnread.push({ id, feedbackId: item.feedbackId, title: item.title })
        }
        if (activeSet.has(id)) {
          if (item.lastMessageAuthor === 'admin' && count <= seenCount && item.status !== 'new' && item.status !== 'in_progress') {
            continue
          }
          nextActive.push(id)
        }
      }
      persistActive(nextActive)
      unread.value = nextUnread
    } else if (type === 'feedback_reply' && resolvedId && !isViewingTarget) {
      if (!unread.value.some(item => item.id === resolvedId)) {
        unread.value = [...unread.value, { id: resolvedId, feedbackId: targetId, title: '你的反馈' }]
      }
    }

    if (type === 'feedback_reply' && !isViewingTarget && typeof notify === 'function') {
      const notifyItem = matched
        ? { id: String(matched.id), feedbackId: matched.feedbackId, title: matched.title || '你的反馈' }
        : (resolvedId ? { id: resolvedId, feedbackId: targetId, title: '你的反馈' } : null)
      if (notifyItem) notify([notifyItem])
    }
  }

  function listenRealtime({ notify } = {}) {
    if (realtimeUnsubscribe) {
      try { realtimeUnsubscribe() } catch {}
      realtimeUnsubscribe = null
    }
    const subscribe = electronApi.feedback?.onRealtimeEvent || electronApi.onFeedbackRealtimeEvent
    if (typeof subscribe !== 'function') return () => {}
    const dispose = subscribe(event => {
      void handleRealtimeEvent(event, { notify })
    })
    realtimeUnsubscribe = typeof dispose === 'function' ? dispose : null
    return () => {
      if (realtimeUnsubscribe) {
        try { realtimeUnsubscribe() } catch {}
        realtimeUnsubscribe = null
      }
    }
  }

  return {
    unread,
    unreadCount,
    lastRealtimeEvent,
    activeConversationId,
    setActiveConversation,
    startupCheck,
    listenRealtime,
    handleRealtimeEvent,
    markSeen,
    reactivate,
    registerSubmitted
  }
})
