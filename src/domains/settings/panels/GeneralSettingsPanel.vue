<template>
  <div class="settings-tab-panel settings-panel settings-panel--general">
    <div class="settings-section-anchor" data-setting-section="server-mode">
      <ServerModeSettings />
    </div>

    <div class="settings-section-anchor" data-setting-section="appearance">
      <div class="section-header">
        <h3 class="section-title">外观</h3>
      </div>
      <el-card class="section-card">
        <el-form label-width="120px" label-position="left">
          <el-form-item label="应用主题">
            <el-radio-group :model-value="themePreference" aria-label="应用主题" @update:model-value="setThemePreference">
              <el-radio-button value="system">跟随系统</el-radio-button>
              <el-radio-button value="light">亮色</el-radio-button>
              <el-radio-button value="dark">暗色</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <div class="hint-text">仅影响主窗口，游戏内浮窗保持深色。标题栏切换会改为手动模式。</div>
        </el-form>
      </el-card>
    </div>

    <div class="settings-section-anchor" data-setting-section="account">
      <div class="section-header">
        <h3 class="section-title">{{ currentServer.label }}账号</h3>
      </div>
      <el-card class="section-card">
        <AccountLeagueConfigurationField show-token />
      </el-card>
    </div>

    <!-- 快捷键设置 -->
    <div class="settings-section-anchor" data-setting-section="shortcuts">
      <div class="section-header">
        <h3 class="section-title">快捷键设置</h3>
      </div>
      <el-card class="section-card">
        <div
          v-if="shortcutConflicts.length"
          class="shortcut-conflict-banner"
          role="alert"
          data-testid="shortcut-conflict-banner"
        >
          <div class="shortcut-conflict-banner__head">
            <span class="shortcut-conflict-banner__dot" aria-hidden="true" />
            <strong class="shortcut-conflict-banner__title">
              检测到 {{ shortcutConflicts.length }} 项快捷键注册冲突（其余快捷键正常生效）
            </strong>
          </div>
          <div class="shortcut-conflict-banner__body">
            冲突项：{{ conflictSummaryText }}。请在下方高亮项重新录入未被占用的快捷键，或点击「清空」停用不常用的功能热键。
          </div>
        </div>
        <el-form :model="settingsStore.globalShortcuts" label-width="120px" label-position="left">
          <el-form-item label="生效范围">
            <div class="shortcut-scope-control">
              <el-switch
                :model-value="settingsStore.shortcutScopeEnabled"
                @change="handleShortcutScopeToggle"
              />
              <span class="scope-label">仅在游戏窗口前台时生效</span>
              <div class="hint-text">开启后，游戏未启动或切到其他窗口时快捷键自动暂停，避免拦截普通按键（如 B）；可随时关闭恢复全局生效。</div>
            </div>
          </el-form-item>
          <el-row class="independent-short-fields app-grid" :gutter="16">
            <el-col v-for="field in shortcutFields" :key="field.key" :xs="24" :sm="12" :md="8">
              <el-form-item :label="field.label" :class="{ 'is-shortcut-conflict': Boolean(conflictFor(field.key)) }">
                <div class="shortcut-field-control">
                  <KeyCaptureInput
                    :model-value="settingsStore.globalShortcuts[field.key]"
                    :allow-empty="field.key !== 'end'"
                    :invalid="Boolean(conflictFor(field.key))"
                    @change="handleShortcutsChange(field.key, $event)"
                  />
                  <div
                    v-if="conflictFor(field.key)"
                    class="shortcut-conflict-note"
                    :data-shortcut-conflict-key="field.key"
                  >
                    <span class="shortcut-conflict-note__text">{{ conflictFor(field.key).message }}</span>
                    <el-button
                      v-if="field.key !== 'end'"
                      link
                      type="danger"
                      size="small"
                      class="shortcut-conflict-clear"
                      @click="handleShortcutsChange(field.key, '')"
                    >一键清空</el-button>
                  </div>
                </div>
              </el-form-item>
            </el-col>
          </el-row>
        </el-form>
      </el-card>
    </div>

    <!-- 新手引导 -->
    <div class="settings-section-anchor" data-setting-section="onboarding">
      <div class="section-header">
        <h3 class="section-title">新手引导</h3>
      </div>
      <el-card class="section-card">
        <div class="onboarding-entry-row">
          <div class="onboarding-entry-copy">
            <strong class="onboarding-entry-title">新手上手向导</strong>
            <span class="hint-text">随时重新选择游戏区服、常用玩法包，并快速核对全局急停键与游戏显示模式。</span>
          </div>
          <el-button @click="handleOpenOnboarding">重新打开新手上手向导</el-button>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import ServerModeSettings from '../ServerModeSettings.vue'
import AccountLeagueConfigurationField from '@/components/configuration/AccountLeagueConfigurationField.vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import { currentServer } from '../../../utils/serverContext.js'
import { useTheme } from '../../../theme/useTheme'
import { useSettingsStore } from '../settingsStore'
import { commitGlobalShortcut } from '../../../utils/scriptService'

const { themePreference, setThemePreference } = useTheme()
const settingsStore = useSettingsStore()

const shortcutFields = Object.freeze([
  { key: 'itemStart', label: '制作开始' },
  { key: 'mapStart', label: '地图开始' },
  { key: 'end', label: '全局紧急停止' },
  { key: 'portal', label: '一键回城' },
  { key: 'mechanicRollStart', label: '玩法洗词启停' },
  { key: 'mechanicRollProbe', label: '玩法单次识别' },
  { key: 'storyPrevious', label: '剧情上一步' },
  { key: 'storyNext', label: '剧情下一步' },
  { key: 'storyTimerToggle', label: '剧情计时启停' },
  { key: 'priceCheck', label: `${currentServer.label}查价` }
])

const shortcutConflicts = computed(() => settingsStore.shortcutConflicts || [])
const conflictSummaryText = computed(() => (
  shortcutConflicts.value
    .map(item => (item.key ? `${item.label}（${item.accelerator}）` : item.accelerator))
    .join('、')
))

function conflictFor(key) {
  return settingsStore.shortcutConflictMap?.[key] || null
}

async function handleShortcutsChange(key, value) {
  try {
    const saved = await commitGlobalShortcut(key, value)
    ElMessage.success(saved ? '快捷键已保存并注册' : '快捷键已清空')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function handleShortcutScopeToggle(enabled) {
  const result = await settingsStore.setShortcutScopeEnabled(enabled)
  if (result?.success === false) {
    ElMessage.error(result.error || '更新快捷键生效范围失败')
    return
  }
  ElMessage.success(enabled ? '快捷键已限制为游戏窗口前台生效' : '快捷键已改为全局生效')
}

function handleOpenOnboarding() {
  window.dispatchEvent(new CustomEvent('exile-open-onboarding'))
}
</script>

<style scoped lang="less">
.independent-short-fields {
  margin-bottom: 0;
}

.shortcut-conflict-banner {
  margin-bottom: 16px;
  padding: 12px 14px;
  border-radius: var(--el-border-radius-base);
  border: 1px solid var(--el-color-danger-light-5);
  background: var(--el-color-danger-light-9);
  color: var(--text-primary);
}

.shortcut-conflict-banner__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.shortcut-conflict-banner__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-color-danger);
  flex: 0 0 auto;
}

.shortcut-conflict-banner__title {
  color: var(--el-color-danger);
  font-size: var(--font-size-base);
}

.shortcut-conflict-banner__body {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.shortcut-field-control {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.shortcut-conflict-note {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  line-height: 1.35;
  color: var(--el-color-danger);
}

.shortcut-conflict-note__text {
  min-width: 0;
}

.shortcut-conflict-clear {
  flex: 0 0 auto;
  padding: 1px 6px;
  border: 1px solid var(--el-color-danger-light-5);
  border-radius: 4px;
  background: transparent;
  color: var(--el-color-danger);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}

.shortcut-conflict-clear:hover,
.shortcut-conflict-clear:focus-visible {
  background: var(--el-color-danger);
  color: #fff;
  outline: none;
}

.shortcut-scope-control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  width: 100%;

  .hint-text {
    flex-basis: 100%;
  }
}

.onboarding-entry-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.onboarding-entry-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.onboarding-entry-title {
  color: var(--text-primary);
  font-size: var(--font-size-base);
}
</style>
