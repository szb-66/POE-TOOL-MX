<template>
  <PrimaryPageShell
    ref="settingsShellRef"
    v-model:active-tab="activeTab"
    class="settings-page"
    :tabs="settingsTabs"
    content-class="settings-content"
    :help-topics="helpTopics"
    @tab-change="handleTabChange"
  >
    <template #tabs-extra>
      <div class="settings-search-box">
        <el-autocomplete
          v-model="searchQuery"
          :fetch-suggestions="querySearchSettings"
          aria-label="搜索设置项"
          :trigger-on-focus="true"
          :debounce="120"
          value-key="title"
          placeholder="搜索设置项…"
          clearable
          size="small"
          :prefix-icon="Search"
          popper-class="settings-search-popper"
          @select="handleSelectSearchItem"
        >
          <template #default="{ item }">
            <div class="settings-search-option">
              <div class="settings-search-option__head">
                <span class="settings-search-option__title">{{ item.title }}</span>
                <span class="settings-search-option__tab">{{ item.sectionId === 'server-mode' ? '左上角' : item.tabLabel }}</span>
              </div>
              <div class="settings-search-option__desc">{{ item.description }}</div>
            </div>
          </template>
        </el-autocomplete>
      </div>
    </template>

    <div ref="settingsContentRef" class="settings-content-inner">
        <GeneralSettingsPanel v-if="visitedTabs.has('general')" v-show="activeTab === 'general'" />

        <div v-if="visitedTabs.has('detection')" v-show="activeTab === 'detection'" class="settings-tab-panel settings-panel settings-panel--detection">
          <div class="settings-section-anchor" data-setting-section="interface-detection">
            <InterfaceDetectionSettings :active="activeTab === 'detection'" />
          </div>
          <div class="settings-section-anchor" data-setting-section="stash-tabs">
            <StashTabSelectionSettings />
          </div>
        </div>

        <AutomationSettingsPanel v-if="visitedTabs.has('automation')" v-show="activeTab === 'automation'" />

        <SystemSettingsPanel v-if="visitedTabs.has('system')" v-show="activeTab === 'system'" @reset-all="handleReset" />

        <OverlaySettingsPanel v-if="visitedTabs.has('overlay')" ref="overlayPanelRef" v-show="activeTab === 'overlay'" />

        <div v-if="visitedTabs.has('feedback')" v-show="activeTab === 'feedback'" class="settings-tab-panel settings-panel settings-panel--feedback settings-section-anchor" data-setting-section="feedback">
          <FeedbackSettings />
        </div>

        <div v-if="visitedTabs.has('about')" v-show="activeTab === 'about'" class="settings-tab-panel settings-panel settings-panel--about settings-section-anchor" data-setting-section="about">
          <div class="section-header">
            <h3 class="section-title">关于流放助手</h3>
          </div>
          <div class="about-version-card">
            <div><small>当前版本</small><strong class="about-version-line">V{{ packageConfig.version }}<span v-if="isPrereleaseBuild" class="beta-pill">Beta</span></strong></div>
            <a :href="PROJECT_URL" target="_blank" rel="noreferrer">查看 GitHub 项目<el-icon><TopRight /></el-icon></a>
          </div>
          <HelpTopicList :topics="aboutTopics" />
        </div>
    </div>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Search, TopRight } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import HelpTopicList from '@/domains/help/HelpTopicList.vue'
import { FAQ_TOPICS, GENERAL_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { useTheme } from '../../theme/useTheme'
import { useSettingsStore } from './settingsStore'
import { useFeedbackRepliesStore } from '@/stores/feedbackReplies'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { DEFAULT_GLOBAL_SHORTCUTS } from '../../utils/shortcutConfig'
import { updateShortcuts } from '../../utils/scriptService'
import { electronApi } from '@/api/electron'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import { SETTINGS_TABS, resolveSettingsTab } from '@/router/settingsNavigation'
import { resetApplicationSettings } from './settingsReset.js'
import { resetInterfaceTemplatesAndReconcile } from '@/utils/interfaceDetectionReconcile.js'
import { SETTINGS_SEARCH_ITEMS, resolveSettingsSectionTarget, searchSettingsItems } from './settingsSearchIndex.js'
import { createResilientAsyncLoader } from '@/utils/resilientAsyncComponent'
import GeneralSettingsPanel from './panels/GeneralSettingsPanel.vue'
import packageConfig from '../../../package.json'
import { isPrereleaseVersion } from '../../../shared/semver.js'

const retrySettingsTab = (tab) => { visitedTabs.delete(tab); void nextTick(() => visitedTabs.add(tab)) }
const InterfaceDetectionSettings = defineAsyncComponent(createResilientAsyncLoader(() => import('./InterfaceDetectionSettings.vue'), { label: '界面识别设置', onRetry: () => retrySettingsTab('detection') }))
const StashTabSelectionSettings = defineAsyncComponent(createResilientAsyncLoader(() => import('./StashTabSelectionSettings.vue'), { label: '仓库页识别设置', onRetry: () => retrySettingsTab('detection') }))
const FeedbackSettings = defineAsyncComponent(createResilientAsyncLoader(() => import('./FeedbackSettings.vue'), { label: '问题反馈', onRetry: () => retrySettingsTab('feedback') }))
const AutomationSettingsPanel = defineAsyncComponent(createResilientAsyncLoader(() => import('./panels/AutomationSettingsPanel.vue'), { label: '自动操作设置', onRetry: () => retrySettingsTab('automation') }))
const SystemSettingsPanel = defineAsyncComponent(createResilientAsyncLoader(() => import('./panels/SystemSettingsPanel.vue'), { label: '系统设置', onRetry: () => retrySettingsTab('system') }))
const OverlaySettingsPanel = defineAsyncComponent(createResilientAsyncLoader(() => import('./panels/OverlaySettingsPanel.vue'), { label: '覆盖层设置', onRetry: () => retrySettingsTab('overlay') }))

const PROJECT_URL = 'https://github.com/szb-66/POE-TOOL-MX'
const isPrereleaseBuild = isPrereleaseVersion(packageConfig.version)
const aboutTopics = GENERAL_TOPICS.filter(topic => topic.category === 'about')
const helpTopics = [...moduleHelpTopicsById('settings'), ...FAQ_TOPICS]

const { setThemePreference } = useTheme()
const route = useRoute()
const router = useRouter()
const settingsStore = useSettingsStore()
const chaosRecipeStore = useChaosRecipeStore()
const priceCheckStore = usePriceCheckStore()
const feedbackRepliesStore = useFeedbackRepliesStore()

const SETTINGS_TAB_STORAGE_KEY = 'settings.activeTab'
const settingsTabs = computed(() => [
  { name: 'general', label: '通用' },
  { name: 'automation', label: '自动操作' },
  { name: 'detection', label: '界面识别' },
  { name: 'overlay', label: '覆盖层' },
  { name: 'system', label: '系统' },
  { name: 'feedback', label: '问题反馈', dot: feedbackRepliesStore.unreadCount > 0, dotTone: 'danger', dotLabel: '反馈有新回复' },
  { name: 'about', label: '关于' }
])
const activeTab = ref(readPersistentTab(SETTINGS_TAB_STORAGE_KEY, SETTINGS_TABS, 'general'))
const visitedTabs = reactive(new Set([activeTab.value]))
const settingsShellRef = ref(null)
const settingsContentRef = ref(null)
const overlayPanelRef = ref(null)
const searchQuery = ref('')
let locateTimer = null
let highlightTimer = null
let highlightedEl = null

function clearSectionTimers() {
  if (locateTimer) { clearTimeout(locateTimer); locateTimer = null }
  if (highlightTimer) { clearTimeout(highlightTimer); highlightTimer = null }
  if (highlightedEl) { highlightedEl.classList.remove('is-section-highlighted'); highlightedEl = null }
}

onBeforeUnmount(clearSectionTimers)

function focusSettingSection(sectionId, attempt = 0) {
  if (!sectionId || typeof document === 'undefined') return
  if (attempt === 0) clearSectionTimers()
  const root = settingsContentRef.value
  const target = root
    ? Array.from(root.querySelectorAll('[data-setting-section]')).find(el => el.dataset.settingSection === sectionId)
    : null
  if (!target) {
    if (attempt < 25) locateTimer = setTimeout(() => focusSettingSection(sectionId, attempt + 1), 60)
    return
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'start' })
  target.classList.remove('is-section-highlighted')
  void target.offsetWidth
  target.classList.add('is-section-highlighted')
  highlightedEl = target
  highlightTimer = setTimeout(() => {
    target.classList.remove('is-section-highlighted')
    if (highlightedEl === target) highlightedEl = null
    highlightTimer = null
  }, 2000)
}

const quickSections = ['account', 'shortcuts', 'updates', 'config-transfer', 'client-logs', 'interface-detection']
const quickSettings = quickSections.map(id => SETTINGS_SEARCH_ITEMS.find(item => item.sectionId === id)).filter(Boolean)

function querySearchSettings(queryString, callback) {
  callback(queryString.trim() ? searchSettingsItems(queryString, { limit: 8 }) : quickSettings)
}

function handleSelectSearchItem(item) {
  if (!item) return
  searchQuery.value = ''
  if (item.sectionId === 'server-mode') {
    window.dispatchEvent(new CustomEvent('exile-open-onboarding'))
    return
  }
  const target = resolveSettingsSectionTarget(item.tab, item.sectionId) || { tab: item.tab, sectionId: item.sectionId }
  const nextTab = writePersistentTab(SETTINGS_TAB_STORAGE_KEY, target.tab, SETTINGS_TABS, 'general')
  visitedTabs.add(nextTab)
  activeTab.value = nextTab
  const nextQuery = { ...route.query, tab: nextTab, section: target.sectionId }
  if (route.query.tab !== nextTab || route.query.section !== target.sectionId) {
    void router.replace({ path: route.path, query: nextQuery, hash: route.hash })
  }
  void nextTick(() => focusSettingSection(target.sectionId))
}

function handleTabChange(tab) {
  const nextTab = writePersistentTab(SETTINGS_TAB_STORAGE_KEY, tab, SETTINGS_TABS, 'general')
  visitedTabs.add(nextTab)
  activeTab.value = nextTab
  const nextQuery = { ...route.query, tab: nextTab }
  delete nextQuery.section
  if (resolveSettingsTab(route.query.tab) !== nextTab || route.query.section) {
    void router.replace({ path: route.path, query: nextQuery, hash: route.hash })
  }
  settingsShellRef.value?.setScrollTop(0)
}

watch(() => [route.query.tab, route.query.section], ([tab, section]) => {
  if (route.path !== '/settings') return
  const rawSection = typeof section === 'string' ? section.trim() : ''
  const resolvedTarget = resolveSettingsSectionTarget(resolveSettingsTab(tab), rawSection)
  if (resolvedTarget?.sectionId === 'server-mode' || rawSection === 'onboarding') {
    window.dispatchEvent(new CustomEvent('exile-open-onboarding'))
    const query = { ...route.query }
    delete query.section
    void router.replace({ path: route.path, query, hash: route.hash })
    return
  }
  const requestedTab = resolvedTarget?.tab || resolveSettingsTab(tab)
  if (requestedTab) {
    visitedTabs.add(requestedTab)
    if (requestedTab !== activeTab.value) {
      activeTab.value = writePersistentTab(SETTINGS_TAB_STORAGE_KEY, requestedTab, SETTINGS_TABS, 'general')
      if (!resolvedTarget) settingsShellRef.value?.setScrollTop(0)
    }
  }
  if (resolvedTarget?.sectionId) {
    void nextTick(() => focusSettingSection(resolvedTarget.sectionId))
  }
}, { immediate: true })

async function handleReset() {
  try {
    await ElMessageBox.confirm(
      '确定要重置所有设置吗？设备相关坐标、区域和普通快捷键将清空，此操作不可恢复。',
      '确认重置',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }
    )
    const resetResult = await resetApplicationSettings({
      stopAutomations: () => electronApi.emergencyStopAll(),
      syncShortcuts: () => updateShortcuts(DEFAULT_GLOBAL_SHORTCUTS),
      resetStoredSettings: () => { settingsStore.resetSettings(); setThemePreference('system') },
      resetInterfaceDetection: () => resetInterfaceTemplatesAndReconcile({ includeCalibrationAndThreshold: true, skipRunningGuard: true }),
      resetControlOverlayOffset: () => chaosRecipeStore.resetControlOverlayOffset(),
      syncPriceCheckShortcut: () => priceCheckStore.syncRuntime({ shortcut: DEFAULT_GLOBAL_SHORTCUTS.priceCheck })
    })
    overlayPanelRef.value?.resetPendingState?.()
    if (resetResult.warnings.length) {
      const warningText = resetResult.warnings.map(item => item.message).filter(Boolean).join('；')
      ElMessage.warning(`设置已重置；${warningText || '部分后台能力恢复失败，可重启应用后重试'}`)
    } else {
      ElMessage.success('设置已重置，设备相关项已清空，紧急停止快捷键已重新注册')
    }
  } catch (error) {
    if (error !== 'cancel') ElMessage.error(error?.message || '重置设置失败')
  }
}
</script>

<style scoped lang="less">
.settings-page {
  .settings-search-box { width: clamp(152px, 19vw, 220px); flex-shrink: 0; }
  .settings-search-box .el-autocomplete { width: 100%; }

  .settings-content-inner {
    width: 100%;

    :deep(.section-header) {
      margin-bottom: var(--spacing-sm);
      padding-left: var(--spacing-xs);
      .section-title { font-size: var(--font-size-md); font-weight: 600; color: var(--text-primary); margin: 0; }
    }
    :deep(.settings-section-anchor) { scroll-margin-top: 12px; }
    :deep(.section-card) { margin-bottom: 14px; }
    :deep(.settings-panel) { min-width: 0; }
    :deep(.label-with-help) { display: inline-flex; align-items: center; gap: 6px; }
    :deep(.help-icon) {
      color: var(--text-secondary);
      cursor: help;
      outline: none;
      &:hover, &:focus-visible { color: var(--primary-color); }
    }
    :global(.timing-help-tooltip) { max-width: 420px; line-height: 1.6; white-space: normal; }
    :deep(.hint-text) { font-size: 12px; color: var(--text-secondary); margin-top: 4px; }
    :deep(.settings-subsection-anchor) { border-radius: 8px; padding: 6px 8px; margin: -6px -8px 6px; transition: box-shadow 0.25s ease, background-color 0.25s ease; }
    :deep(.settings-section-anchor.is-section-highlighted .el-card.section-card),
    :deep(.settings-section-anchor.is-section-highlighted .about-version-card),
    :deep(.settings-section-anchor.settings-subsection-anchor.is-section-highlighted) {
      border-color: var(--brand-color);
      animation: setting-section-pulse 2s ease-out;
    }
  }

  :deep(.el-card.section-card) {
    border-radius: 8px;
    border-color: var(--border-base);
    background: var(--surface-1, var(--bg-primary));
    box-shadow: inset 0 1px rgba(255, 255, 255, .025);
  }
  :deep(.el-form-item) { margin-bottom: 16px; }
  :deep(.el-card__body) { padding: 16px; }
  :deep(.settings-panel--automation .section-card .el-form > .el-form-item:last-child),
  :deep(.settings-panel--system .section-card .el-form > .el-form-item:last-child),
  :deep(.settings-panel--automation .section-card .el-form > .app-grid:last-child .el-form-item) { margin-bottom: 0; }
}

.settings-panel--about .about-version-card {
  display: flex; align-items: center; justify-content: space-between; gap: 18px;
  margin-bottom: 14px; padding: 17px 19px;
  border: 1px solid var(--border-base); border-radius: 11px; background: var(--surface-1, var(--bg-primary));
  div { display: grid; gap: 3px; }
  small { color: var(--text-secondary); }
  strong { font-size: 20px; }
  .about-version-line { display: inline-flex; align-items: center; gap: 8px; }
  .beta-pill { display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 4px; border: 1px solid color-mix(in srgb, var(--el-color-warning) 42%, transparent); background: color-mix(in srgb, var(--el-color-warning) 10%, transparent); color: var(--el-color-warning); font-size: 11px; font-weight: 600; line-height: 1; }
  a { display: flex; align-items: center; gap: 5px; color: var(--el-color-primary); text-decoration: none; }
}

:global(.settings-search-popper.el-popper) { min-width: min(320px, 86vw); }
:global(.settings-search-popper .el-autocomplete-suggestion__wrap) { max-height: min(360px, 58vh); }
:global(.settings-search-popper .settings-search-option) { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; line-height: 1.35; }
:global(.settings-search-popper .settings-search-option__head) { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
:global(.settings-search-popper .settings-search-option__title) { font-size: 13px; font-weight: 600; color: var(--text-primary); }
:global(.settings-search-popper .settings-search-option__tab) { font-size: 11px; color: var(--brand-color); padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--brand-color) 14%, transparent); flex-shrink: 0; }
:global(.settings-search-popper .settings-search-option__desc) { font-size: 12px; color: var(--text-secondary); white-space: normal; }

@keyframes setting-section-pulse {
  0% { box-shadow: 0 0 0 0 rgba(197, 164, 109, 0.55); }
  25% { box-shadow: 0 0 0 4px rgba(197, 164, 109, 0.35), 0 0 18px rgba(197, 164, 109, 0.28); }
  100% { box-shadow: 0 0 0 0 rgba(197, 164, 109, 0); }
}

@media (max-width: 960px) {
  .settings-page :deep(.primary-page__tabs .el-tabs__item.is-top) { padding-inline: 8px; }
}
@media (max-width: 760px) {
  .settings-page {
    .settings-content { padding: 15px 15px 76px; }
    .settings-search-box { width: 160px; }
    :deep(.primary-page__tabs) { padding: 0 12px; gap: 8px; }
    :deep(.el-card__body) { padding: 18px; }
  }
}
</style>
