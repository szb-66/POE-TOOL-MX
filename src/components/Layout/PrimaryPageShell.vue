<template>
  <div
    class="primary-page primary-page--column"
    :class="{
      'primary-page--locked': scroll === 'locked',
      'primary-page--has-help': Boolean(resolvedHelpTopics && resolvedHelpTopics.length)
    }"
  >
    <div v-if="hasTabs" class="primary-page__tabs" :class="tabsClass">
      <el-tabs
        v-if="hasDeclaredTabs"
        :model-value="activeTab"
        class="primary-page__el-tabs"
        @update:model-value="handleActiveTabUpdate"
        @tab-change="handleTabChange"
      >
        <el-tab-pane
          v-for="item in tabs"
          :key="item.name"
          :name="item.name"
          :label="item.label"
        >
          <template v-if="item.dot" #label>
            <span class="primary-page__tab-label">
              <span>{{ item.label }}</span>
              <span
                class="primary-page__tab-dot"
                :class="`is-${item.dotTone || 'primary'}`"
                :role="item.dotLabel ? 'img' : undefined"
                :aria-label="item.dotLabel || undefined"
              />
            </span>
          </template>
        </el-tab-pane>
      </el-tabs>
      <slot v-else name="tabs" />
      <div v-if="$slots['tabs-extra']" class="primary-page__tabs-extra">
        <slot name="tabs-extra" />
      </div>
    </div>

    <div v-else-if="$slots.toolbar" class="primary-page__toolbar-bar">
      <slot name="toolbar" />
    </div>

    <div
      v-if="scroll === 'auto'"
      ref="scrollEl"
      class="primary-page__scroll"
    >
      <div ref="contentEl" class="primary-page__content" :class="contentClass">
        <div v-if="hasTabs && $slots.toolbar" class="primary-page__toolbar">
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
      <div v-if="hasTabs && $slots.toolbar" class="primary-page__toolbar">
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
  tabs: {
    type: Array,
    default: () => []
  },
  activeTab: {
    type: String,
    default: ''
  },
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

const emit = defineEmits(['update:activeTab', 'tab-change'])

const slots = useSlots()
const scrollEl = ref(null)
const contentEl = ref(null)
const helpDrawerRef = ref(null)

const hasDeclaredTabs = computed(() => Array.isArray(props.tabs) && props.tabs.length > 0)
const hasTabs = computed(() => Boolean(hasDeclaredTabs.value || slots.tabs || slots['tabs-extra']))
const resolvedHelpTopics = computed(() => {
  if (Array.isArray(props.helpTopics) && props.helpTopics.length) return props.helpTopics
  if (props.helpPageId) return moduleHelpTopicsById(props.helpPageId)
  return null
})

function handleActiveTabUpdate(name) {
  emit('update:activeTab', name)
}

function handleTabChange(name) {
  emit('tab-change', name)
}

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
