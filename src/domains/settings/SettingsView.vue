<template>
  <div class="settings-page primary-page primary-page--column">
    <div class="primary-page__tabs settings-tab-bar">
      <!-- 操作按钮保持在 Tab 组件之外 -->
      <div v-show="activeTab !== 'feedback'" class="action-buttons">
        <el-button type="danger" :icon="Refresh" @click="handleReset">
          重置所有设置
        </el-button>
      </div>
      <el-tabs v-model="activeTab" class="settings-tabs" @tab-change="handleTabChange">
        <el-tab-pane label="通用" name="general" />
        <el-tab-pane label="自动操作" name="automation" />
        <el-tab-pane label="界面识别" name="detection" />
        <el-tab-pane label="覆盖层" name="overlay" />
        <el-tab-pane label="系统" name="system" />
        <el-tab-pane name="feedback">
          <template #label>
            <span class="feedback-tab-label">
              问题反馈
              <span
                v-if="feedbackRepliesStore.unreadCount > 0"
                class="feedback-unread-dot"
                role="img"
                aria-label="反馈有新回复"
              />
            </span>
          </template>
        </el-tab-pane>
        <el-tab-pane label="关于" name="about" />
      </el-tabs>
    </div>

    <el-scrollbar ref="settingsScrollbar" class="primary-page__scroll">
      <div class="settings-content primary-page__content">
        <GeneralSettingsPanel v-if="visitedTabs.has('general')" v-show="activeTab === 'general'" />

        <div v-if="visitedTabs.has('detection')" v-show="activeTab === 'detection'" class="settings-tab-panel settings-panel settings-panel--detection">
          <InterfaceDetectionSettings />
          <StashTabSelectionSettings />
        </div>

        <AutomationSettingsPanel v-if="visitedTabs.has('automation')" v-show="activeTab === 'automation'" />

        <SystemSettingsPanel v-if="visitedTabs.has('system')" v-show="activeTab === 'system'" />

        <OverlaySettingsPanel v-if="visitedTabs.has('overlay')" ref="overlayPanelRef" v-show="activeTab === 'overlay'" />

        <div v-if="visitedTabs.has('feedback')" v-show="activeTab === 'feedback'" class="settings-tab-panel settings-panel settings-panel--feedback">
          <FeedbackSettings />
        </div>

        <div v-if="visitedTabs.has('about')" v-show="activeTab === 'about'" class="settings-tab-panel settings-panel settings-panel--about">
          <div class="section-header">
            <h3 class="section-title">关于流放助手</h3>
          </div>
          <div class="about-version-card">
            <div><small>当前版本</small><strong>V{{ packageConfig.version }}</strong></div>
            <a :href="PROJECT_URL" target="_blank" rel="noreferrer">查看 GitHub 项目<el-icon><TopRight /></el-icon></a>
          </div>
          <HelpTopicList :topics="aboutTopics" />
        </div>
      </div>
    </el-scrollbar>

    <PageHelpDrawer :topics="helpTopics" />
  </div>
</template>

<script setup>
import { defineAsyncComponent, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Refresh, TopRight } from '@element-plus/icons-vue'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import HelpTopicList from '@/domains/help/HelpTopicList.vue'
import { FAQ_TOPICS, GENERAL_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { useTheme } from '../../theme/useTheme'
import { useSettingsStore } from './settingsStore'
import { useFeedbackRepliesStore } from '@/stores/feedbackReplies'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { DEFAULT_GLOBAL_SHORTCUTS } from '../../utils/shortcutConfig'
import { updateShortcuts } from '../../utils/scriptService'
import { electronApi } from '@/api/electron'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import { SETTINGS_TABS, resolveSettingsTab } from '@/router/settingsNavigation'
import { resetApplicationSettings } from './settingsReset.js'
import GeneralSettingsPanel from './panels/GeneralSettingsPanel.vue'
const InterfaceDetectionSettings = defineAsyncComponent(() => import('./InterfaceDetectionSettings.vue'))
const StashTabSelectionSettings = defineAsyncComponent(() => import('./StashTabSelectionSettings.vue'))
const FeedbackSettings = defineAsyncComponent(() => import('./FeedbackSettings.vue'))
const AutomationSettingsPanel = defineAsyncComponent(() => import('./panels/AutomationSettingsPanel.vue'))
const SystemSettingsPanel = defineAsyncComponent(() => import('./panels/SystemSettingsPanel.vue'))
const OverlaySettingsPanel = defineAsyncComponent(() => import('./panels/OverlaySettingsPanel.vue'))
import packageConfig from '../../../package.json'

const PROJECT_URL = 'https://github.com/szb-66/POE-TOOL-MX'
const aboutTopics = GENERAL_TOPICS.filter(topic => topic.category === 'about')
const helpTopics = [...moduleHelpTopicsById('settings'), ...FAQ_TOPICS]

const { setThemePreference } = useTheme()
const route = useRoute()
const router = useRouter()
const settingsStore = useSettingsStore()
const interfaceDetectionStore = useInterfaceDetectionStore()
const chaosRecipeStore = useChaosRecipeStore()
const priceCheckStore = usePriceCheckStore()
const feedbackRepliesStore = useFeedbackRepliesStore()

const SETTINGS_TAB_STORAGE_KEY = 'settings.activeTab'
const activeTab = ref(readPersistentTab(SETTINGS_TAB_STORAGE_KEY, SETTINGS_TABS, 'general'))
const visitedTabs = reactive(new Set([activeTab.value]))
const settingsScrollbar = ref(null)
const overlayPanelRef = ref(null)

function handleTabChange(tab) {
  const nextTab = writePersistentTab(SETTINGS_TAB_STORAGE_KEY, tab, SETTINGS_TABS, 'general')
  visitedTabs.add(nextTab)
  activeTab.value = nextTab
  if (resolveSettingsTab(route.query.tab) !== nextTab) {
    void router.replace({ path: route.path, query: { ...route.query, tab: nextTab }, hash: route.hash })
  }
  settingsScrollbar.value?.setScrollTop(0)
}

watch(() => route.query.tab, (tab) => {
  if (route.path !== '/settings') return
  const requestedTab = resolveSettingsTab(tab)
  if (!requestedTab) return
  visitedTabs.add(requestedTab)
  if (requestedTab === activeTab.value) return
  activeTab.value = writePersistentTab(
    SETTINGS_TAB_STORAGE_KEY,
    requestedTab,
    SETTINGS_TABS,
    'general'
  )
  settingsScrollbar.value?.setScrollTop(0)
}, { immediate: true })

async function handleReset() {
  try {
    await ElMessageBox.confirm(
      '确定要重置所有设置吗？设备相关坐标、区域和普通快捷键将清空，此操作不可恢复。',
      '确认重置',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )

    const resetResult = await resetApplicationSettings({
      stopAutomations: () => electronApi.emergencyStopAll(),
      syncShortcuts: () => updateShortcuts(DEFAULT_GLOBAL_SHORTCUTS),
      resetStoredSettings: () => { settingsStore.resetSettings(); setThemePreference('system') },
      resetInterfaceDetection: () => interfaceDetectionStore.reset(),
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
    if (error !== 'cancel') {
      ElMessage.error(error?.message || '重置设置失败')
    }
  }
}
</script>

<style scoped lang="less">
.settings-page {
  .settings-tab-bar {
    .action-buttons {
      order: 2;
      margin-left: auto;
    }

    .settings-tabs {
      order: 1;
    }

    .feedback-tab-label {
      display: inline-flex;
      align-items: center;
    }

    .feedback-unread-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      margin-left: 6px;
      border-radius: 50%;
      background: var(--el-color-danger);
    }
  }

  .settings-content {
    box-sizing: border-box;
    width: 100%;
    padding: 20px;

    :deep(.section-header) {
      margin-bottom: var(--spacing-sm);
      padding-left: var(--spacing-xs);

      .section-title {
        font-size: var(--font-size-md);
        font-weight: 600;
        color: var(--text-primary);
        margin: 0;
      }
    }

    :deep(.section-card) {
      margin-bottom: var(--spacing-lg);
    }

    :deep(.settings-panel) {
      min-width: 0;
    }

    :deep(.label-with-help) {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    :deep(.help-icon) {
      color: var(--text-secondary);
      cursor: help;
      outline: none;

      &:hover,
      &:focus-visible {
        color: var(--primary-color);
      }
    }

    :global(.timing-help-tooltip) {
      max-width: 420px;
      line-height: 1.6;
      white-space: normal;
    }

    :deep(.hint-text) {
      font-size: 12px;
      color: var(--text-secondary);
      margin-top: 4px;
    }
  }

  :deep(.section-card) {
    box-shadow: none !important;
    border-radius: 8px !important;
    border: 1px solid var(--border-base) !important;
    background: var(--surface-1, var(--bg-primary));
    box-shadow: inset 0 1px rgba(255, 255, 255, .025) !important;
  }

  :deep(.el-form-item) {
    margin-bottom: 24px;
  }

  :deep(.el-card__body) {
    padding: 24px;
  }

  :deep(.settings-panel--automation .section-card .el-form > .el-form-item:last-child),
  :deep(.settings-panel--system .section-card .el-form > .el-form-item:last-child),
  :deep(.settings-panel--automation .section-card .el-form > .app-grid:last-child .el-form-item) {
    margin-bottom: 0;
  }
}

.settings-panel--about {
  .about-version-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    margin-bottom: 14px;
    padding: 17px 19px;
    border: 1px solid var(--border-base);
    border-radius: 11px;
    background: var(--surface-1, var(--bg-primary));

    div { display: grid; gap: 3px; }
    small { color: var(--text-secondary); }
    strong { font-size: 20px; }
    a { display: flex; align-items: center; gap: 5px; color: var(--el-color-primary); text-decoration: none; }
  }
}

@media (max-width: 760px) {
  .settings-page {
    .settings-content { padding: 15px; }
    .settings-tab-bar { padding: 0 12px; gap: 8px; }
    :deep(.el-card__body) { padding: 18px; }
  }
}
</style>
