<template>
  <aside class="sidebar-shell" aria-label="主导航">
    <el-menu :default-active="activeMenu" class="sidebar-menu sidebar-menu--top" router>
      <el-menu-item index="/" title="首页 · 快捷启动台与状态总览" @pointerenter="warmRoute('/')" @focusin="warmRoute('/')">
        <el-icon><House /></el-icon><span>首页</span>
      </el-menu-item>
    </el-menu>
    <div class="sidebar-quick-search-wrap">
      <el-tooltip content="快速跳转 (Ctrl+K)" placement="right" :show-after="260">
        <button
          type="button"
          class="sidebar-quick-search"
          aria-label="快速跳转 (Ctrl+K)"
          @click="openCommandPalette"
        >
          <el-icon><Search /></el-icon>
          <span>速搜</span>
        </button>
      </el-tooltip>
    </div>
    <el-menu :default-active="activeMenu" class="sidebar-menu sidebar-menu--features" router>
      <el-menu-item
        v-for="feature in groupedNavigationFeatures"
        :key="feature.id"
        :index="feature.route"
        :class="{ 'nav-group-start': feature.isGroupStart }"
        :title="featureTooltip(feature)"
        @pointerenter="warmRoute(feature.route)"
        @focusin="warmRoute(feature.route)"
      >
        <el-icon><component :is="featureIcons[feature.icon]" /></el-icon><span>{{ feature.label }}</span>
      </el-menu-item>
    </el-menu>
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
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Grid, Guide, House, MapLocation, Notebook, Operation, PriceTag, Search, SetUp, ShoppingBag, Setting, SuitcaseLine, Switch } from '@element-plus/icons-vue'
import { currentServer } from '@/utils/serverContext.js'
import { preloadPage } from '@/router/pageLoaders'
import { FEATURE_GROUPS } from '@/features/featureCatalog.js'
import { useFeedbackRepliesStore } from '@/stores/feedbackReplies'
import { useFeatureModulesStore } from '@/stores/featureModules'
import MoreFeaturesDialog from './MoreFeaturesDialog.vue'

const route = useRoute()
const router = useRouter()
const feedbackRepliesStore = useFeedbackRepliesStore()
const featureStore = useFeatureModulesStore()
const moreDialogVisible = ref(false)
const activeMenu = computed(() => route.path)
const featureIcons = { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Guide, MapLocation, Notebook, Operation, PriceTag, SetUp, ShoppingBag, SuitcaseLine }

const GROUP_ORDER = new Map(FEATURE_GROUPS.map((group, index) => [group.id, index]))

const groupedNavigationFeatures = computed(() => {
  const source = featureStore.enabledNavigationFeatures
  const ordered = [...source].sort((a, b) => {
    const orderA = GROUP_ORDER.has(a.group) ? GROUP_ORDER.get(a.group) : 99
    const orderB = GROUP_ORDER.has(b.group) ? GROUP_ORDER.get(b.group) : 99
    if (orderA !== orderB) return orderA - orderB
    return source.indexOf(a) - source.indexOf(b)
  })
  return ordered.map((feature, index) => ({
    ...feature,
    isGroupStart: index > 0 && feature.group !== ordered[index - 1].group
  }))
})

function featureTooltip(feature) {
  return feature.tagline ? `${feature.label} · ${feature.tagline}` : feature.label
}

function warmRoute(path) { void preloadPage(path) }

function openCommandPalette() {
  window.dispatchEvent(new CustomEvent('exile-open-command-palette'))
}

function handleOpenMoreFeatures() {
  moreDialogVisible.value = true
}

onMounted(() => {
  window.addEventListener('exile-open-more-features', handleOpenMoreFeatures)
})

onUnmounted(() => {
  window.removeEventListener('exile-open-more-features', handleOpenMoreFeatures)
})
</script>

<style scoped lang="less">
.sidebar-shell { display: flex; height: 100%; min-height: 0; flex-direction: column; }
.sidebar-quick-search-wrap {
  flex: 0 0 auto;
  padding: 0 var(--spacing-xs) 6px;
}
.sidebar-quick-search {
  width: 100%;
  min-height: 34px;
  padding: 5px 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: color .15s ease, border-color .15s ease, background-color .15s ease;

  .el-icon { font-size: 13px; }
  &:hover {
    color: var(--text-primary);
    border-color: var(--control-hover-border, var(--brand-color));
    background: var(--surface-hover);
  }
  &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: -2px; }
}
.sidebar-menu {
  border-right: none;
  padding: var(--spacing-xs);
  background-color: var(--nav-bg, transparent);
  &:not(.sidebar-menu--features) { flex: 0 0 auto; }
  &--features { flex: 1 1 auto; min-height: 0; overflow-x: hidden; overflow-y: auto; padding-top: 2px; padding-bottom: 0; }
  &--footer { border-top: 1px solid var(--border-base); }
  :deep(.el-menu-item) {
    display: flex; height: auto; min-height: 48px; padding: var(--spacing-sm) 0 !important; margin-bottom: 4px;
    flex-direction: column; align-items: center; justify-content: center; gap: 4px; border-radius: var(--border-radius-sm);
    color: var(--text-secondary); transition: color .15s ease, background-color .15s ease;
    &.nav-group-start { margin-top: 12px; }
    &.nav-group-start::before { content: ''; position: absolute; top: -7px; left: 8px; right: 8px; height: 1px; background: var(--border-base); }
    &:hover { background: var(--surface-hover); color: var(--text-primary); }
    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: -2px; }
    > span:not(.feedback-reply-dot) { margin-top: 2px; font-size: var(--font-size-xs); line-height: 1.2; }
    .el-icon { margin-right: 0; margin-bottom: 0; font-size: 20px; }
    &.is-active:not(.more-features-entry) {
      color: var(--text-primary); background: color-mix(in srgb, var(--brand-color) 13%, var(--nav-bg));
      &::after { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 2px; border-radius: 0 2px 2px 0; background: var(--brand-color); }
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
.sidebar-menu--top :deep(.el-menu-item), .sidebar-menu--footer :deep(.el-menu-item:last-child) { margin-bottom: 0; }
</style>
