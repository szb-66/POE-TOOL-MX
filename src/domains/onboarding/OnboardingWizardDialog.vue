<template>
  <el-dialog
    :model-value="onboardingStore.visible"
    class="onboarding-wizard-dialog"
    width="min(640px, 94vw)"
    :close-on-click-modal="false"
    :show-close="false"
    :close-on-press-escape="!switchingServer && !submitting"
    append-to-body
    @update:model-value="handleDialogToggle"
  >
    <template #header>
      <div class="wizard-header">
        <div class="wizard-title-group">
          <span class="wizard-kicker">{{ onboardingStore.manualOpen ? '游戏区服' : '首次启动' }}</span>
          <h2 class="wizard-title">{{ onboardingStore.manualOpen ? '切换游戏区服' : '确认你的游戏区服' }}</h2>
          <p class="wizard-subtitle">不同区服拥有独立的市集、账号与适配能力，全部常规功能默认开放。</p>
        </div>
        <el-button text size="small" :disabled="switchingServer || submitting" class="wizard-skip-btn" @click="handleSkip">
          {{ onboardingStore.completed ? '关闭' : '稍后再说' }}
        </el-button>
      </div>
    </template>

    <div class="wizard-body">
      <section class="wizard-panel" aria-label="确认游戏区服">
        <div class="server-card-grid">
          <button
            v-for="option in SERVER_OPTIONS"
            :key="option.id"
            type="button"
            class="server-card"
            :disabled="switchingServer || submitting"
            :class="{ 'is-selected': selectedServerId === option.id }"
            @click="selectServerOption(option.id)"
          >
            <div class="server-card-head">
              <span class="server-name">{{ option.title }}</span>
              <span class="server-tags">
                <span v-if="detectedRunningServerId === option.id" class="server-tag is-running">
                  <span class="server-tag-dot" aria-hidden="true" />检测到正在运行
                </span>
                <span v-if="currentServer.id === option.id" class="server-tag is-current">当前区服</span>
                <span v-else-if="selectedServerId === option.id" class="server-tag is-switch">将切换</span>
              </span>
            </div>
            <p class="server-desc">{{ option.description }}</p>
            <ul class="server-highlights">
              <li v-for="highlight in option.highlights" :key="highlight">{{ highlight }}</li>
            </ul>
          </button>
        </div>

        <div v-if="needsServerSwitch" class="server-switch-notice" role="status">
          已选择 <strong>{{ selectedServerLabel }}</strong>，确认后将停止当前任务并重启助手，加载该区服的数据与配置。
        </div>
      </section>
    </div>

    <template #footer>
      <div class="wizard-footer">
        <span class="footer-hint">点击左上角区服标签可随时切换</span>

        <div class="wizard-footer-right">
          <el-button
            v-if="needsServerSwitch"
            type="primary"
            :loading="switchingServer"
            :disabled="!desktop || submitting"
            @click="handleSwitchServer"
          >
            {{ desktop ? `切换至${selectedServerLabel}并重启` : '仅桌面客户端支持切服重启' }}
          </el-button>
          <el-button
            v-else
            type="primary"
            :loading="submitting"
            :disabled="switchingServer"
            @click="finishWizard"
          >
            {{ onboardingStore.manualOpen ? '保持当前区服' : '确认并进入' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { currentServer } from '@/utils/serverContext.js'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useOnboardingStore } from './onboardingStore.js'

const SERVER_OPTIONS = Object.freeze([
  {
    id: 'cn',
    title: '国服',
    description: '腾讯 WeGame / 国服简体中文客户端',
    highlights: [
      '完整支持查价、做装、洗图、极速存仓、刷图计时与混沌配方',
      '内置 3.30 简体中文词库与主流社区通用预设'
    ]
  },
  {
    id: 'international',
    title: '国际服',
    description: 'Steam / 官网国际服独立客户端',
    highlights: [
      '支持 Steam 与官网版一键汉化（市集翻译目前仅支持 Steam 版）',
      '支持国际服仓库资产 poe.ninja 实时估价与跨语言词缀预设'
    ]
  }
])

const router = useRouter()
const onboardingStore = useOnboardingStore()
const serverMismatchStore = useServerMismatchStore()

const desktop = Boolean(window.electronAPI)
const selectedServerId = ref(currentServer.id)
const userPickedServer = ref(false)
const switchingServer = ref(false)
const submitting = ref(false)

const detectedRunningServerId = computed(() => {
  if (serverMismatchStore.mismatch && (serverMismatchStore.detectedServerId === 'international' || serverMismatchStore.detectedServerId === 'cn')) {
    return serverMismatchStore.detectedServerId
  }
  return ''
})

const needsServerSwitch = computed(() => selectedServerId.value !== currentServer.id)
const selectedServerLabel = computed(() => selectedServerId.value === 'international' ? '国际服' : '国服')

function selectServerOption(id) {
  userPickedServer.value = true
  selectedServerId.value = id
}

function applyInitialServerSelection() {
  if (detectedRunningServerId.value) {
    selectedServerId.value = detectedRunningServerId.value
    return
  }
  selectedServerId.value = currentServer.id
}

watch(() => onboardingStore.visible, (open) => {
  if (!open) return
  userPickedServer.value = false
  applyInitialServerSelection()
  if (desktop && !detectedRunningServerId.value) {
    void serverMismatchStore.refresh()
  }
})

watch(detectedRunningServerId, (detectedId) => {
  if (!onboardingStore.visible || userPickedServer.value || !detectedId) return
  selectedServerId.value = detectedId
})

async function handleSwitchServer() {
  if (!desktop || !needsServerSwitch.value || switchingServer.value || submitting.value) return
  switchingServer.value = true
  try {
    await onboardingStore.prepareServerSwitch({
      targetServerId: selectedServerId.value,
      router
    })
    const result = await window.electronAPI.switchServerMode(selectedServerId.value)
    if (!result?.success) {
      throw new Error(result?.error?.message || result?.error || '切换区服失败')
    }
  } catch (error) {
    ElMessage.error(error?.message || '切换区服失败')
    switchingServer.value = false
  }
}

async function finishWizard() {
  if (submitting.value || switchingServer.value) return
  if (onboardingStore.manualOpen) return handleSkip()
  submitting.value = true
  try {
    const result = await onboardingStore.completeOnboarding({ router })
    if (result.warnings?.length) {
      ElMessage.warning(result.warnings.join('；'))
    }
    if (router.currentRoute.value.path !== '/') {
      await router.push('/')
    }
  } finally {
    submitting.value = false
  }
}

function handleSkip() {
  onboardingStore.skipOnboarding()
}

function handleDialogToggle(nextVisible) {
  if (!nextVisible) onboardingStore.skipOnboarding()
}

function handleOpenOnboardingEvent(event) {
  const startStep = event?.detail?.step ?? 0
  onboardingStore.openManual({ startStep })
}

onMounted(() => {
  window.addEventListener('exile-open-onboarding', handleOpenOnboardingEvent)
})

onUnmounted(() => {
  window.removeEventListener('exile-open-onboarding', handleOpenOnboardingEvent)
})
</script>

<style scoped lang="less">
.wizard-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.wizard-title-group {
  min-width: 0;
}

.wizard-kicker {
  display: inline-block;
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--brand-color);
}

.wizard-title {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.wizard-subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.wizard-skip-btn {
  flex: 0 0 auto;
  color: var(--text-secondary);
}

.server-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.server-card {
  display: flex;
  flex-direction: column;
  text-align: left;
  padding: 16px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color .15s ease, background-color .15s ease;

  &:hover {
    border-color: var(--control-hover-border, var(--brand-color));
    background: var(--surface-hover, var(--bg-secondary));
  }

  &.is-selected {
    border-color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 11%, var(--surface-2, var(--bg-secondary)));
  }
}

.server-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.server-name {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.server-tags {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}

.server-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-secondary);

  &.is-running {
    color: var(--text-primary);
    border-color: var(--border-base);
  }

  &.is-current {
    border-color: color-mix(in srgb, var(--brand-color) 45%, transparent);
    color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 12%, transparent);
  }

  &.is-switch {
    border-color: var(--border-base);
    color: var(--warning-color);
  }
}

.server-tag-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-success);
  flex-shrink: 0;
}

.server-desc {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.server-highlights {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-regular);
}

.server-switch-notice {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-regular);
}

.wizard-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.footer-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.wizard-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

@media (max-width: 600px) {
  .server-card-grid {
    grid-template-columns: 1fr;
  }

  .wizard-footer {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>

<style lang="less">
.onboarding-wizard-dialog {
  .el-dialog__header {
    padding-bottom: 12px;
    margin-right: 0;
  }
  .el-dialog__body {
    padding-top: 4px;
    padding-bottom: 14px;
  }
}
</style>
