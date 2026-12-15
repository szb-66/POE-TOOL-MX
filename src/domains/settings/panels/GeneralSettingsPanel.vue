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
              <el-radio-button label="system">跟随系统</el-radio-button>
              <el-radio-button label="light">亮色</el-radio-button>
              <el-radio-button label="dark">暗色</el-radio-button>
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
              <el-form-item :label="field.label">
                <KeyCaptureInput
                  :model-value="settingsStore.globalShortcuts[field.key]"
                  :allow-empty="field.key !== 'end'"
                  @change="handleShortcutsChange(field.key, $event)"
                />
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
  { key: 'priceCheck', label: `${currentServer.label}查价` }
])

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
