import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { buildPriceCheckFeedbackDraft } from '../domains/priceCheck/priceCheckErrorReport.js'

let draftSequence = 0

export const useFeedbackDraftStore = defineStore('feedbackDraft', () => {
  const draft = ref(null)
  const hasDraft = computed(() => Boolean(draft.value))

  function setDraft(payload) {
    if (!payload || typeof payload !== 'object') {
      draft.value = null
      return null
    }
    draft.value = {
      id: ++draftSequence,
      category: String(payload.category || 'bug'),
      title: String(payload.title || ''),
      description: String(payload.description || ''),
      truncated: Boolean(payload.truncated),
      itemTextAttachment: payload.itemTextAttachment && payload.itemTextAttachment.content
        ? {
            fileName: String(payload.itemTextAttachment.fileName || 'price-check-item.txt'),
            content: String(payload.itemTextAttachment.content),
            mimeType: String(payload.itemTextAttachment.mimeType || 'text/plain')
          }
        : null,
      autoAttachItemText: payload.autoAttachItemText !== false,
      sourceEntryId: String(payload.sourceEntryId || ''),
      createdAt: new Date().toISOString()
    }
    return draft.value
  }

  function setDraftFromPriceCheckError(entry, rulesStatus = null, context = {}) {
    const built = buildPriceCheckFeedbackDraft(entry, rulesStatus, context)
    return setDraft(built)
  }

  function consumeDraft() {
    const current = draft.value
    draft.value = null
    return current
  }

  function clearDraft() {
    draft.value = null
  }

  return {
    draft,
    hasDraft,
    setDraft,
    setDraftFromPriceCheckError,
    consumeDraft,
    clearDraft
  }
})
