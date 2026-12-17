<template>
  <el-dialog
    :model-value="onboardingStore.visible"
    class="onboarding-wizard-dialog"
    width="min(680px, 94vw)"
    :close-on-click-modal="false"
    :show-close="false"
    append-to-body
    @update:model-value="handleDialogToggle"
  >
    <template #header>
      <div class="wizard-header">
        <div class="wizard-title-group">
          <span class="wizard-kicker">新手快速上手</span>
          <h2 class="wizard-title">{{ currentStepMeta.title }}</h2>
          <p class="wizard-subtitle">{{ currentStepMeta.subtitle }}</p>
        </div>
        <el-button text size="small" class="wizard-skip-btn" @click="handleSkip">
          {{ onboardingStore.completed ? '关闭' : '稍后再说' }}
        </el-button>
      </div>
      <ol class="wizard-stepper" aria-label="上手步骤">
        <li
          v-for="(item, index) in STEPS"
          :key="item.key"
          class="wizard-step-item"
          :class="{ 'is-active': onboardingStore.step === index, 'is-done': onboardingStore.step > index }"
        >
          <span class="step-index">{{ index + 1 }}</span>
          <span class="step-label">{{ item.shortLabel }}</span>
        </li>
      </ol>
    </template>

    <div class="wizard-body">
      <!-- 步骤 1：确认游戏区服 -->
      <section v-if="onboardingStore.step === 0" class="wizard-panel" aria-label="确认游戏区服">
        <div class="server-card-grid">
          <button
            v-for="option in SERVER_OPTIONS"
            :key="option.id"
            type="button"
            class="server-card"
            :class="{ 'is-selected': selectedServerId === option.id }"
            @click="selectedServerId = option.id"
          >
            <div class="server-card-head">
              <span class="server-name">{{ option.title }}</span>
              <span v-if="currentServer.id === option.id" class="server-tag is-current">当前区服</span>
              <span v-else-if="selectedServerId === option.id" class="server-tag">将切换</span>
            </div>
            <p class="server-desc">{{ option.description }}</p>
            <ul class="server-highlights">
              <li v-for="highlight in option.highlights" :key="highlight">{{ highlight }}</li>
            </ul>
          </button>
        </div>

        <div v-if="needsServerSwitch" class="server-switch-notice">
          <div class="notice-text">
            已选择<strong>{{ selectedServerLabel }}</strong>，切换区服需要重启流放助手以加载对应数据与配置。
          </div>
          <el-button
            type="primary"
            :loading="switchingServer"
            :disabled="!desktop"
            @click="handleSwitchServer"
          >
            {{ desktop ? `切换至${selectedServerLabel}并重启` : '仅桌面客户端支持切服重启' }}
          </el-button>
        </div>
      </section>

      <!-- 步骤 2：挑选常用玩法包 -->
      <section v-else-if="onboardingStore.step === 1" class="wizard-panel" aria-label="挑选常用玩法">
        <div class="pack-list">
          <button
            v-for="pack in playstylePackCards"
            :key="pack.id"
            type="button"
            class="pack-card"
            :class="{ 'is-selected': draftPackIds.includes(pack.id) }"
            :aria-pressed="draftPackIds.includes(pack.id)"
            @click="togglePack(pack.id)"
          >
            <div class="pack-card-head">
              <div class="pack-title-row">
                <span class="pack-check" :class="{ 'is-checked': draftPackIds.includes(pack.id) }">
                  <el-icon v-if="draftPackIds.includes(pack.id)"><Check /></el-icon>
                </span>
                <span class="pack-title">{{ pack.title }}</span>
                <span class="pack-badge">{{ pack.badge }}</span>
              </div>
              <span class="pack-count">{{ pack.visibleFeatures.length }} 项</span>
            </div>
            <p class="pack-desc">{{ pack.description }}</p>
            <div class="pack-chips">
              <span v-for="feature in pack.visibleFeatures" :key="feature.id" class="pack-chip">
                {{ feature.label }}
              </span>
            </div>
          </button>
        </div>

        <div class="pack-preview-bar">
          <div class="preview-summary">
            侧边栏将展示 <strong>{{ previewNavigationFeatures.length }}</strong> 个核心功能，其余随时可在「更多」中启用
          </div>
          <div v-if="previewNavigationFeatures.length" class="preview-names">
            {{ previewNavigationFeatures.map(item => item.label).join(' · ') }}
          </div>
          <div v-else class="preview-names is-muted">
            未勾选玩法包时仅保留首页与设置，稍后可在侧边栏「更多」中按需添加。
          </div>
        </div>
      </section>

      <!-- 步骤 3：安全急停与游戏画面自检 -->
      <section v-else class="wizard-panel" aria-label="确认安全急停与游戏画面">
        <div class="safety-card">
          <div class="safety-card-content">
            <div class="safety-card-title">全局紧急停止快捷键</div>
            <p class="safety-card-desc">
              任何自动化运行期间，按下此快捷键即可立即安全中止全部操作（默认 <kbd>Alt+3</kbd>，不可清空）。
            </p>
          </div>
          <div class="safety-card-control">
            <KeyCaptureInput
              :model-value="emergencyStopShortcut"
              :allow-empty="false"
              @change="handleEmergencyStopChange"
            />
          </div>
        </div>

        <div class="safety-card" :class="`is-${gameWindowCheck.tone}`">
          <div class="safety-card-content">
            <div class="safety-card-title-row">
              <span class="status-dot" :class="`is-${gameWindowCheck.tone}`" />
              <span class="safety-card-title">游戏窗口与显示模式检测</span>
            </div>
            <p class="safety-card-desc">{{ gameWindowCheck.message }}</p>
            <p v-if="gameWindowCheck.subtext" class="safety-card-subtext">{{ gameWindowCheck.subtext }}</p>
          </div>
          <div class="safety-card-control">
            <el-button size="small" :loading="checkingWindow" @click="refreshGameWindowCheck">
              重新检测
            </el-button>
          </div>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="wizard-footer">
        <div class="wizard-footer-left">
          <el-button v-if="onboardingStore.step > 0" :disabled="submitting" @click="onboardingStore.step -= 1">
            上一步
          </el-button>
          <span v-else class="footer-hint">后续随时可在「设置 → 通用」或 Ctrl+K 中重新打开</span>
        </div>

        <div class="wizard-footer-right">
          <template v-if="onboardingStore.step < 2">
            <el-button
              type="primary"
              :disabled="onboardingStore.step === 0 && needsServerSwitch"
              @click="goNextStep"
            >
              下一步
            </el-button>
          </template>
          <template v-else>
            <el-button :disabled="submitting" @click="finishWizard({ openAccountSettings: true })">
              完成后去登录官网账号
            </el-button>
            <el-button type="primary" :loading="submitting" @click="finishWizard({ openAccountSettings: false })">
              完成并进入首页
            </el-button>
          </template>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check } from '@element-plus/icons-vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import { currentServer } from '@/utils/serverContext.js'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { commitGlobalShortcut } from '@/utils/scriptService'
import { describeGameDisplayMode } from '../../../shared/gameDisplayMode.js'
import {
  DEFAULT_PLAYSTYLE_PACK_IDS,
  PLAYSTYLE_PACKS,
  computeEnabledNavigationPreview
} from './onboardingModel.js'
import { useOnboardingStore } from './onboardingStore.js'

const STEPS = Object.freeze([
  { key: 'server', shortLabel: '确认区服', title: '确认你的游戏区服', subtitle: '不同区服拥有独立的市集、账号与适配能力，请先确认你正在游玩的区服。' },
  { key: 'packs', shortLabel: '挑选玩法', title: '挑选你常用的玩法', subtitle: '按日常习惯精简侧边栏，避免功能过载；未勾选的模块随时可在「更多」中开启。' },
  { key: 'safety', shortLabel: '安全确认', title: '确认急停键与游戏画面', subtitle: '牢记急停快捷键并确保游戏处于无边框/窗口模式，即可安心开刷。' }
])

const SERVER_OPTIONS = Object.freeze([
  {
    id: 'cn',
    title: '国服',
    description: '腾讯 WeGame / 国服简体中文客户端',
    highlights: ['完整支持查价、做装、洗图、极速存仓与混沌配方', '开箱即用简体中文词缀与预设库']
  },
  {
    id: 'international',
    title: '国际服',
    description: '官方 / Steam 国际服客户端',
    highlights: ['Steam 版支持一键汉化与市集翻译（官网客户端暂不支持）', '支持国际服仓库资产 poe.ninja 实时估价']
  }
])

const router = useRouter()
const onboardingStore = useOnboardingStore()
const settingsStore = useSettingsStore()
const serverMismatchStore = useServerMismatchStore()
const featureStore = useFeatureModulesStore()

const desktop = Boolean(window.electronAPI)
const selectedServerId = ref(currentServer.id)
const switchingServer = ref(false)
const draftPackIds = ref([...onboardingStore.selectedPackIds])
const checkingWindow = ref(false)
const submitting = ref(false)

const currentStepMeta = computed(() => STEPS[onboardingStore.step] || STEPS[0])
const needsServerSwitch = computed(() => selectedServerId.value !== currentServer.id)
const selectedServerLabel = computed(() => selectedServerId.value === 'international' ? '国际服' : '国服')
const emergencyStopShortcut = computed(() => settingsStore.globalShortcuts?.end || 'Alt+3')

const playstylePackCards = computed(() => {
  return PLAYSTYLE_PACKS.map(pack => {
    const visibleFeatures = pack.featureIds
      .map(id => featureStore.catalog.find(item => item.id === id))
      .filter(item => item && featureStore.isSupported(item.id))
    return {
      ...pack,
      visibleFeatures
    }
  })
})

const previewNavigationFeatures = computed(() => computeEnabledNavigationPreview(
  draftPackIds.value,
  featureStore.catalog,
  { isSupported: id => featureStore.isSupported(id) }
))

const gameWindowCheck = computed(() => {
  if (checkingWindow.value || settingsStore.dpiDetectionStatus === 'detecting') {
    return { tone: 'idle', message: '正在检测游戏窗口与显示模式…', subtext: '' }
  }
  if (serverMismatchStore.mismatch) {
    return {
      tone: 'warning',
      message: serverMismatchStore.message || '检测到正在运行其他区服游戏客户端，请在顶部切换区服',
      subtext: serverMismatchStore.windowTitle ? `当前检测窗口：${serverMismatchStore.windowTitle}` : ''
    }
  }
  if (settingsStore.poe2Detected || settingsStore.gameDiagnosticReason === 'poe2-unsupported') {
    return {
      tone: 'warning',
      message: settingsStore.gameDiagnosticMessage || '检测到正在运行《流放之路 2 / 降临》，当前流放助手仅支持《流放之路 1》',
      subtext: settingsStore.gameDiagnosticWindowTitle ? `当前检测窗口：${settingsStore.gameDiagnosticWindowTitle}` : ''
    }
  }
  if (['cloud-game-unsupported', 'process-not-whitelisted'].includes(settingsStore.gameDiagnosticReason)) {
    return {
      tone: 'warning',
      message: settingsStore.gameDiagnosticMessage || settingsStore.dpiDetectionError,
      subtext: settingsStore.gameDiagnosticWindowTitle ? `当前检测窗口：${settingsStore.gameDiagnosticWindowTitle}` : ''
    }
  }
  const hasWindow = settingsStore.dpiDetectionStatus === 'success'
    || Boolean(settingsStore.dpiWindowTitle)
    || Boolean(settingsStore.gameForeground)
  const displayDesc = describeGameDisplayMode(settingsStore.gameDisplayMode)
  const windowLabel = settingsStore.dpiWindowTitle || settingsStore.shortcutScopeWindowTitle || 'Path of Exile'
  if (hasWindow && displayDesc?.status === 'attention') {
    return {
      tone: 'warning',
      message: displayDesc.text,
      subtext: windowLabel ? `已识别窗口：${windowLabel}` : ''
    }
  }
  if (hasWindow) {
    return {
      tone: 'success',
      message: displayDesc ? `已连接游戏窗口 · ${displayDesc.text}` : '已检测到游戏窗口，浮窗与快捷键已就绪',
      subtext: `窗口：${windowLabel} · 缩放倍率 ${Math.round((settingsStore.dpiScale || 1) * 100)}%`
    }
  }
  return {
    tone: 'idle',
    message: '暂未检测到运行中的《流放之路 1》客户端（可先完成向导，启动游戏后自动连接）',
    subtext: '建议在游戏图像设置中使用「窗口全屏（无边框）」或「窗口模式」，避免游戏内浮窗被遮挡。'
  }
})

watch(() => onboardingStore.visible, (open) => {
  if (!open) return
  selectedServerId.value = currentServer.id
  draftPackIds.value = onboardingStore.selectedPackIds.length
    ? [...onboardingStore.selectedPackIds]
    : [...DEFAULT_PLAYSTYLE_PACK_IDS]
})

watch(() => onboardingStore.step, (nextStep) => {
  if (nextStep === 2 && onboardingStore.visible && desktop) {
    void refreshGameWindowCheck()
  }
})

function togglePack(packId) {
  if (draftPackIds.value.includes(packId)) {
    draftPackIds.value = draftPackIds.value.filter(id => id !== packId)
  } else {
    draftPackIds.value = [...draftPackIds.value, packId]
  }
}

function goNextStep() {
  if (onboardingStore.step < 2) {
    onboardingStore.step += 1
  }
}

async function handleSwitchServer() {
  if (!desktop || !needsServerSwitch.value) return
  try {
    await ElMessageBox.confirm(
      `确定切换到${selectedServerLabel.value}并立即重启流放助手吗？`,
      '切换游戏区服',
      { type: 'info', confirmButtonText: '切换并重启', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  switchingServer.value = true
  try {
    const result = await window.electronAPI.switchServerMode(selectedServerId.value)
    if (!result?.success) throw new Error(result?.error?.message || result?.error || '切换区服失败')
  } catch (error) {
    ElMessage.error(error?.message || '切换区服失败')
    switchingServer.value = false
  }
}

async function handleEmergencyStopChange(value) {
  if (!value) return
  try {
    await commitGlobalShortcut('end', value)
    ElMessage.success(`全局急停快捷键已更新为 ${value}`)
  } catch (error) {
    ElMessage.error(error?.message || '更新急停快捷键失败')
  }
}

async function refreshGameWindowCheck() {
  if (checkingWindow.value) return
  checkingWindow.value = true
  try {
    const response = settingsStore.dpiMode === 'auto'
      ? await settingsStore.refreshDpiScale({ force: true })
      : await settingsStore.refreshGameDisplayMode({ force: true })
    const raw = response?.result ?? response
    if (raw?.serverMismatch) {
      serverMismatchStore.applyStatus(raw.serverMismatch)
    } else {
      await serverMismatchStore.refresh({ force: true })
    }
  } finally {
    checkingWindow.value = false
  }
}

async function finishWizard({ openAccountSettings = false } = {}) {
  if (submitting.value) return
  submitting.value = true
  try {
    const result = await onboardingStore.completeOnboarding({
      packIds: draftPackIds.value,
      applyPacks: true,
      router
    })
    if (result.warnings?.length) {
      ElMessage.warning(result.warnings.join('；'))
    } else {
      ElMessage.success('新手向导已完成，侧边栏已按你的玩法整理完毕')
    }
    if (openAccountSettings) {
      await router.push({ path: '/settings', query: { tab: 'general', section: 'account' } })
    } else if (router.currentRoute.value.path !== '/') {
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

.wizard-stepper {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  list-style: none;
  margin: 14px 0 0;
  padding: 0;
}

.wizard-step-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 12px;
  transition: border-color .15s ease, background-color .15s ease, color .15s ease;

  &.is-active {
    border-color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 12%, var(--surface-2, var(--bg-secondary)));
    color: var(--text-primary);

    .step-index {
      background: var(--brand-color);
      color: var(--brand-on-color, #15110a);
    }
  }

  &.is-done {
    color: var(--text-regular);
    .step-index {
      background: color-mix(in srgb, var(--success-color) 20%, transparent);
      color: var(--success-color);
    }
  }
}

.step-index {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  background: var(--border-base);
  color: var(--text-secondary);
  flex: 0 0 auto;
}

.wizard-body {
  min-height: 240px;
}

.server-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.server-card {
  text-align: left;
  padding: 16px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color .15s ease, background-color .15s ease, transform .15s ease;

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

.server-tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  color: var(--text-secondary);

  &.is-current {
    border-color: color-mix(in srgb, var(--brand-color) 45%, transparent);
    color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 12%, transparent);
  }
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
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: var(--border-radius-sm);
  border: 1px solid color-mix(in srgb, var(--warning-color) 45%, var(--border-base));
  background: color-mix(in srgb, var(--warning-color) 10%, var(--surface-2, var(--bg-secondary)));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--text-primary);
}

.pack-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pack-card {
  width: 100%;
  text-align: left;
  padding: 13px 14px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color .15s ease, background-color .15s ease;

  &:hover {
    background: var(--surface-hover, var(--bg-secondary));
  }

  &.is-selected {
    border-color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 10%, var(--surface-2, var(--bg-secondary)));
  }
}

.pack-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pack-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pack-check {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--brand-on-color, #15110a);

  &.is-checked {
    border-color: var(--brand-color);
    background: var(--brand-color);
  }
}

.pack-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.pack-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--brand-color) 14%, transparent);
  color: var(--brand-color);
}

.pack-count {
  font-size: 12px;
  color: var(--text-secondary);
}

.pack-desc {
  margin: 6px 0 8px 26px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.pack-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: 26px;
}

.pack-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-regular);
}

.pack-preview-bar {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
}

.preview-summary {
  font-size: 12px;
  color: var(--text-primary);

  strong {
    color: var(--brand-color);
  }
}

.preview-names {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);

  &.is-muted {
    font-style: italic;
  }
}

.safety-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));

  & + & {
    margin-top: 12px;
  }

  &.is-success {
    border-color: color-mix(in srgb, var(--success-color) 45%, var(--border-base));
  }

  &.is-warning {
    border-color: color-mix(in srgb, var(--warning-color) 55%, var(--border-base));
  }
}

.safety-card-content {
  min-width: 0;
  flex: 1 1 auto;
}

.safety-card-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-secondary);
  flex: 0 0 auto;

  &.is-success { background: var(--success-color); }
  &.is-warning { background: var(--warning-color); }
}

.safety-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.safety-card-desc {
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.5;

  kbd {
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--border-base);
    background: var(--surface-1, var(--bg-primary));
    font-family: var(--font-numeric, Consolas, monospace);
    font-size: 11px;
    color: var(--text-primary);
  }
}

.safety-card-subtext {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.safety-card-control {
  flex: 0 0 auto;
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
}

@media (max-width: 600px) {
  .server-card-grid {
    grid-template-columns: 1fr;
  }

  .safety-card,
  .server-switch-notice,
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
    padding-top: 8px;
    padding-bottom: 12px;
  }
}
</style>
