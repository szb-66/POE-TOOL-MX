<template>
  <aside class="sidebar-shell" aria-label="主导航">
    <el-menu :default-active="activeMenu" class="sidebar-menu sidebar-menu--top" router>
      <el-menu-item index="/" title="首页 · 快捷启动台与状态总览" @pointerenter="warmRoute('/')" @focusin="warmRoute('/')">
        <el-icon><House /></el-icon><span>首页</span>
      </el-menu-item>
    </el-menu>
    <div class="sidebar-features-wrap">
      <span
        class="sidebar-scroll-chevron sidebar-scroll-chevron--top"
        :class="{ 'is-visible': canScrollUp }"
        aria-hidden="true"
      >
        <svg viewBox="0 0 12 8" width="12" height="8" fill="none" aria-hidden="true">
          <path
            d="M2 5.5L6 2L10 5.5"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      <el-menu
        ref="featuresMenuRef"
        :default-active="activeMenu"
        class="sidebar-menu sidebar-menu--features"
        :class="{ 'can-scroll-up': canScrollUp, 'can-scroll-down': canScrollDown }"
        router
      >
        <el-menu-item
          v-for="feature in navigationFeatures"
          :key="feature.id"
          :index="feature.route"
          :title="featureTooltip(feature)"
          @pointerenter="warmRoute(feature.route)"
          @focusin="warmRoute(feature.route)"
        >
          <el-icon><component :is="featureIcons[feature.icon]" /></el-icon><span>{{ feature.label }}</span>
        </el-menu-item>
      </el-menu>
      <span
        class="sidebar-scroll-chevron sidebar-scroll-chevron--bottom"
        :class="{ 'is-visible': canScrollDown }"
        aria-hidden="true"
      >
        <svg viewBox="0 0 12 8" width="12" height="8" fill="none" aria-hidden="true">
          <path
            d="M2 2.5L6 6L10 2.5"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
    </div>
    <el-menu :default-active="activeMenu" class="sidebar-menu sidebar-menu--footer">
      <el-menu-item
        v-if="currentServer.id === 'international'"
        index="/localization"
        title="游戏汉化 · 国际服 Steam / 官网独立版本体汉化，游戏内市集翻译仅支持 Steam 国际服"
        @click="router.push('/localization')"
        @pointerenter="warmRoute('/localization')"
        @focusin="warmRoute('/localization')"
      >
        <el-icon><Switch /></el-icon><span>游戏汉化</span>
      </el-menu-item>
      <el-menu-item index="more-features" class="more-features-entry" title="更多功能 · 管理侧边栏模块" @click="moreDialogVisible = true">
        <el-icon><Grid /></el-icon><span>更多</span>
      </el-menu-item>
      <el-menu-item index="/settings" title="设置 · 区服、快捷键与系统配置" @click="router.push('/settings')" @pointerenter="warmRoute('/settings')" @focusin="warmRoute('/settings')">
        <el-icon><Setting /></el-icon><span>设置</span>
        <span v-if="feedbackRepliesStore.unreadCount > 0" class="feedback-reply-dot" role="img" aria-label="反馈有新回复" />
      </el-menu-item>
    </el-menu>
    <MoreFeaturesDialog v-model="moreDialogVisible" />
  </aside>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Grid, Guide, House, MapLocation, Notebook, Operation, PriceTag, SetUp, Setting, SuitcaseLine, Switch, Trophy } from '@element-plus/icons-vue'
import { currentServer } from '@/utils/serverContext.js'
import { preloadPage } from '@/router/pageLoaders'
import { useFeedbackRepliesStore } from '@/stores/feedbackReplies'
import { useFeatureModulesStore } from '@/stores/featureModules'
import MoreFeaturesDialog from './MoreFeaturesDialog.vue'

const SCROLL_EDGE_THRESHOLD = 2

const route = useRoute()
const router = useRouter()
const feedbackRepliesStore = useFeedbackRepliesStore()
const featureStore = useFeatureModulesStore()
const moreDialogVisible = ref(false)
const featuresMenuRef = ref(null)
const canScrollUp = ref(false)
const canScrollDown = ref(false)
const activeMenu = computed(() => route.path)
const featureIcons = { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Guide, MapLocation, Notebook, Operation, PriceTag, SetUp, SuitcaseLine, Trophy }

const navigationFeatures = computed(() => featureStore.enabledNavigationFeatures)

let featuresScrollEl = null
let featuresResizeObserver = null
let scrollFadeRafId = 0

function featureTooltip(feature) {
  const title = feature.fullLabel || feature.label
  return feature.tagline ? `${title} · ${feature.tagline}` : title
}

function warmRoute(path) { void preloadPage(path) }

function handleOpenMoreFeatures() {
  moreDialogVisible.value = true
}

function resolveFeaturesScrollEl() {
  const target = featuresMenuRef.value
  if (!target) return null
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) return target
  const el = target.$el
  return typeof HTMLElement !== 'undefined' && el instanceof HTMLElement ? el : null
}

function updateScrollFade() {
  const el = featuresScrollEl || resolveFeaturesScrollEl()
  if (!el) {
    canScrollUp.value = false
    canScrollDown.value = false
    return
  }
  canScrollUp.value = el.scrollTop > SCROLL_EDGE_THRESHOLD
  canScrollDown.value = el.scrollTop + el.clientHeight < el.scrollHeight - SCROLL_EDGE_THRESHOLD
}

function scheduleScrollFadeUpdate() {
  void nextTick(() => {
    updateScrollFade()
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      if (scrollFadeRafId) window.cancelAnimationFrame(scrollFadeRafId)
      scrollFadeRafId = window.requestAnimationFrame(() => {
        scrollFadeRafId = 0
        updateScrollFade()
      })
    }
  })
}

watch(
  () => [navigationFeatures.value.map(item => item.id).join(','), currentServer.value?.id || ''],
  () => {
    scheduleScrollFadeUpdate()
  }
)

onMounted(() => {
  window.addEventListener('exile-open-more-features', handleOpenMoreFeatures)
  featuresScrollEl = resolveFeaturesScrollEl()
  if (featuresScrollEl) {
    featuresScrollEl.addEventListener('scroll', updateScrollFade, { passive: true })
    if (typeof ResizeObserver === 'function') {
      featuresResizeObserver = new ResizeObserver(() => {
        updateScrollFade()
      })
      featuresResizeObserver.observe(featuresScrollEl)
    }
  }
  scheduleScrollFadeUpdate()
})

onUnmounted(() => {
  window.removeEventListener('exile-open-more-features', handleOpenMoreFeatures)
  if (scrollFadeRafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(scrollFadeRafId)
    scrollFadeRafId = 0
  }
  if (featuresScrollEl) {
    featuresScrollEl.removeEventListener('scroll', updateScrollFade)
    featuresScrollEl = null
  }
  if (featuresResizeObserver) {
    featuresResizeObserver.disconnect()
    featuresResizeObserver = null
  }
})
</script>

<style scoped lang="less">
.sidebar-shell {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  background-color: var(--nav-bg, transparent);
}
.sidebar-features-wrap {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  flex-direction: column;
}
.sidebar-scroll-chevron {
  position: absolute;
  left: 50%;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 8px;
  color: var(--text-secondary);
  opacity: 0;
  pointer-events: none;
  user-select: none;
  transform: translateX(-50%);
  transition: opacity .18s ease;

  &--top { top: 1px; }
  &--bottom { bottom: 1px; }
  &.is-visible { opacity: 0.62; }
}
.sidebar-menu {
  width: 100%;
  border-right: none;
  padding: 6px var(--spacing-xs);
  background-color: var(--nav-bg, transparent);
  &:not(.sidebar-menu--features) { flex: 0 0 auto; }
  &--top { padding-bottom: 2px; }
  &--features {
    --sidebar-fade-size: 28px;
    --sidebar-fade-clear: 8px;
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    padding-top: 2px;
    padding-bottom: 2px;
    background-color: transparent;
    scrollbar-width: none;
    -ms-overflow-style: none;
    -webkit-mask-image: none;
    mask-image: none;

    &::-webkit-scrollbar {
      display: none;
      width: 0;
      height: 0;
    }

    &.can-scroll-down:not(.can-scroll-up) {
      -webkit-mask-image: linear-gradient(
        to bottom,
        #000 0,
        #000 calc(100% - var(--sidebar-fade-size)),
        transparent calc(100% - var(--sidebar-fade-clear)),
        transparent 100%
      );
      mask-image: linear-gradient(
        to bottom,
        #000 0,
        #000 calc(100% - var(--sidebar-fade-size)),
        transparent calc(100% - var(--sidebar-fade-clear)),
        transparent 100%
      );
    }

    &.can-scroll-up:not(.can-scroll-down) {
      -webkit-mask-image: linear-gradient(
        to bottom,
        transparent 0,
        transparent var(--sidebar-fade-clear),
        #000 var(--sidebar-fade-size),
        #000 100%
      );
      mask-image: linear-gradient(
        to bottom,
        transparent 0,
        transparent var(--sidebar-fade-clear),
        #000 var(--sidebar-fade-size),
        #000 100%
      );
    }

    &.can-scroll-up.can-scroll-down {
      -webkit-mask-image: linear-gradient(
        to bottom,
        transparent 0,
        transparent var(--sidebar-fade-clear),
        #000 var(--sidebar-fade-size),
        #000 calc(100% - var(--sidebar-fade-size)),
        transparent calc(100% - var(--sidebar-fade-clear)),
        transparent 100%
      );
      mask-image: linear-gradient(
        to bottom,
        transparent 0,
        transparent var(--sidebar-fade-clear),
        #000 var(--sidebar-fade-size),
        #000 calc(100% - var(--sidebar-fade-size)),
        transparent calc(100% - var(--sidebar-fade-clear)),
        transparent 100%
      );
    }
  }
  &--footer { border-top: 1px solid var(--border-base); }
  :deep(.el-menu-item) {
    position: relative;
    display: flex;
    width: 100%;
    height: auto;
    min-height: 44px;
    padding: 9px 0 !important;
    margin: 0 0 2px;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    border-radius: var(--border-radius-sm);
    color: var(--text-secondary);
    transition: color .15s ease, background-color .15s ease;
    &:hover { background: var(--surface-hover); color: var(--text-primary); }
    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: -2px; }
    > span:not(.feedback-reply-dot) {
      margin-top: 1px;
      font-size: var(--font-size-xs);
      line-height: 1.2;
      text-align: center;
    }
    .el-icon { margin: 0; font-size: 20px; }
    &.is-active:not(.more-features-entry) {
      color: var(--text-primary);
      background: color-mix(in srgb, var(--brand-color) 13%, var(--nav-bg));
      &::after {
        content: '';
        position: absolute;
        left: 0;
        top: 9px;
        bottom: 9px;
        width: 2px;
        border-radius: 0 2px 2px 0;
        background: var(--brand-color);
      }
      .el-icon { color: var(--brand-color); }
    }
    .feedback-reply-dot {
      position: absolute;
      top: 6px;
      right: calc(50% - 16px);
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--el-color-danger);
    }
  }
}
.sidebar-menu--top :deep(.el-menu-item),
.sidebar-menu--features :deep(.el-menu-item:last-child),
.sidebar-menu--footer :deep(.el-menu-item:last-child) {
  margin-bottom: 0;
}
</style>
