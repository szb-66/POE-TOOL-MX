<template>
  <div
    class="primary-page primary-page--column"
    :class="{ 'primary-page--locked': scroll === 'locked' }"
  >
    <div v-if="hasTabs" class="primary-page__tabs" :class="tabsClass">
      <slot name="tabs" />
      <div v-if="$slots['tabs-extra']" class="primary-page__tabs-extra">
        <slot name="tabs-extra" />
      </div>
    </div>

    <div
      v-if="scroll === 'auto'"
      ref="scrollEl"
      class="primary-page__scroll"
    >
      <div ref="contentEl" class="primary-page__content" :class="contentClass">
        <div v-if="$slots.toolbar" class="primary-page__toolbar">
          <slot name="toolbar" />
        </div>
        <slot />
      </div>
    </div>

    <div
      v-else
      ref="contentEl"
      class="primary-page__body primary-page__content"
      :class="contentClass"
    >
      <div v-if="$slots.toolbar" class="primary-page__toolbar">
        <slot name="toolbar" />
      </div>
      <slot />
    </div>

    <PageHelpDrawer
      v-if="resolvedHelpTopics && resolvedHelpTopics.length"
      ref="helpDrawerRef"
      :topics="resolvedHelpTopics"
      :title="helpTitle"
    />
  </div>
</template>

<script setup>
import { computed, ref, useSlots } from 'vue'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import { moduleHelpTopicsById } from '@/domains/help/helpContent.js'

const props = defineProps({
  scroll: {
    type: String,
    default: 'auto',
    validator: value => ['auto', 'locked'].includes(value)
  },
  helpPageId: {
    type: String,
    default: ''
  },
  helpTopics: {
    type: Array,
    default: null
  },
  helpTitle: {
    type: String,
    default: ''
  },
  contentClass: {
    type: [String, Array, Object],
    default: ''
  },
  tabsClass: {
    type: [String, Array, Object],
    default: ''
  }
})

const slots = useSlots()
const scrollEl = ref(null)
const contentEl = ref(null)
const helpDrawerRef = ref(null)

const hasTabs = computed(() => Boolean(slots.tabs || slots['tabs-extra']))
const resolvedHelpTopics = computed(() => {
  if (Array.isArray(props.helpTopics) && props.helpTopics.length) return props.helpTopics
  if (props.helpPageId) return moduleHelpTopicsById(props.helpPageId)
  return null
})

function setScrollTop(top = 0) {
  if (scrollEl.value) scrollEl.value.scrollTop = top
}

function openHelp(topicId = '') {
  helpDrawerRef.value?.open(topicId)
}

defineExpose({
  scrollEl,
  contentEl,
  setScrollTop,
  openHelp
})
</script>
