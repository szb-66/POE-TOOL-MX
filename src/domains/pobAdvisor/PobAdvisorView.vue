<template>
  <div class="advisor-container">
    <section v-if="store.status.loaded && !store.status.pobInstalled" class="onboarding-card">
      <h2>{{ store.statusError ? 'PoB 引擎状态检测受限' : '尚未检测到本地 Path of Building（Portable）' }}</h2>
      <p v-if="store.statusError">{{ store.statusError }}</p>
      <p v-else>
        为确保伤害（DPS）、有效生命（EHP）、抗性、属性与触发档位 100% 与 PoB 引擎一致，构筑诊断会在后台静默调用本地 PoB 计算引擎（无需手动启动 PoB 窗口），不做近似估算。
      </p>
      <div class="onboarding-actions">
        <el-button v-if="!store.statusError" type="primary" @click="$emit('go-install-pob')">前往「角色导出与启动」一键安装 / 关联 PoB</el-button>
        <el-button @click="store.refreshStatus()">重新检测</el-button>
      </div>
    </section>

    <template v-else>
      <BuildSourceBar
        :authenticated="authenticated"
        :account-name="accountName"
        :preferred-league="preferredLeague"
      />
      <section v-if="isComputing" class="compute-status-bar" aria-live="polite">
        <div class="compute-status-top">
          <div class="compute-status-main">
            <el-icon class="is-loading compute-spinner"><Loading /></el-icon>
            <el-tag size="small" type="primary" effect="dark">
              {{ store.analyzing ? '后台诊断中' : '后台重算中' }}
            </el-tag>
            <span class="compute-message">{{ store.progressText || '正在运行本地 PoB 引擎…' }}</span>
          </div>
          <div class="compute-status-right">
            <span class="compute-meta">
              {{ store.progressPercent }}% · 已用时 {{ elapsedSeconds }}s
            </span>
            <el-button size="small" type="danger" plain @click="store.cancelAnalyze()">
              取消计算
            </el-button>
          </div>
        </div>
        <el-progress
          :percentage="Math.max(4, store.progressPercent)"
          :stroke-width="4"
          :show-text="false"
          class="compute-progress"
        />
        <div class="compute-hint">
          PoB 正在后台静默计算，界面不会卡顿，下方结果仍可自由滚动与浏览。
        </div>
      </section>
      <DiagnosticsSummary />
      <AuraCombatConfigPanel />
      <UpgradeRecommendations />
      <BundlePreviewBar />
      <AiExplainerDrawer />
    </template>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Loading } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { usePobAdvisorStore } from './advisorStore.js'
import AiExplainerDrawer from './AiExplainerDrawer.vue'
import AuraCombatConfigPanel from './AuraCombatConfigPanel.vue'
import BuildSourceBar from './BuildSourceBar.vue'
import BundlePreviewBar from './BundlePreviewBar.vue'
import DiagnosticsSummary from './DiagnosticsSummary.vue'
import UpgradeRecommendations from './UpgradeRecommendations.vue'

const props = defineProps({
  active: Boolean,
  authenticated: Boolean,
  accountName: { type: String, default: '' },
  preferredLeague: { type: String, default: '' }
})
defineEmits(['go-install-pob'])

const store = usePobAdvisorStore()
const isComputing = computed(() => store.analyzing || store.recalculating)
const elapsedSeconds = ref(0)
let elapsedTimer = null
let stopProgress = null
let stopLauncherState = null
let lastLauncherSignature = null

function clearElapsedTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer)
    elapsedTimer = null
  }
}

watch(isComputing, running => {
  clearElapsedTimer()
  if (running) {
    const startAt = store.progressStartedAt || Date.now()
    elapsedSeconds.value = Math.max(0, Math.floor((Date.now() - startAt) / 1000))
    elapsedTimer = setInterval(() => {
      const origin = store.progressStartedAt || startAt
      elapsedSeconds.value = Math.max(0, Math.floor((Date.now() - origin) / 1000))
    }, 1000)
  } else {
    elapsedSeconds.value = 0
  }
}, { immediate: true })

watch(() => props.active, isActive => {
  if (isActive && (!store.status.loaded || !store.status.pobInstalled)) {
    store.refreshStatus()
  }
})

onMounted(() => {
  store.refreshStatus()
  stopProgress = electronApi.pobAdvisor.onProgress(progress => {
    store.setProgress(progress)
  })
  stopLauncherState = electronApi.pobLauncher.onState(launcherState => {
    if (!launcherState || launcherState.busy) return
    const signature = `${launcherState.directory || ''}|${Boolean(launcherState.pob?.installed)}`
    if (lastLauncherSignature === null) {
      lastLauncherSignature = signature
      if (!store.status.pobInstalled && launcherState.pob?.installed) {
        store.refreshStatus()
      }
      return
    }
    if (signature !== lastLauncherSignature) {
      lastLauncherSignature = signature
      store.refreshStatus()
    }
  })
})

onBeforeUnmount(() => {
  clearElapsedTimer()
  if (typeof stopProgress === 'function') stopProgress()
  if (typeof stopLauncherState === 'function') stopLauncherState()
})
</script>

<style scoped lang="less">
.advisor-container {
  max-width: 1180px;
  width: 100%;
  margin: 0 auto;
  padding-bottom: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.compute-status-bar {
  position: sticky;
  top: 8px;
  z-index: 20;
  padding: 12px 16px;
  border-radius: 10px;
  border: 1px solid var(--el-color-primary-light-5);
  background: var(--surface-1, var(--bg-primary));
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.16);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.compute-status-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.compute-status-main,
.compute-status-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.compute-spinner {
  font-size: 15px;
  color: var(--el-color-primary);
}
.compute-message {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}
.compute-meta {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.compute-progress {
  width: 100%;
}
.compute-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.onboarding-card {
  padding: 26px 24px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
  h2 { margin: 0 0 8px; font-size: 17px; }
  p { margin: 0 0 16px; color: var(--text-secondary); font-size: 13px; line-height: 1.7; }
}
.onboarding-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
