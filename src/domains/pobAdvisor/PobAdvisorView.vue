<template>
  <div class="advisor-container">
    <!-- 未安装本地 PoB 且用户处于本地模式时：非阻断式引导（不自动上传回退） -->
    <el-alert
      v-if="showLocalMissingBanner"
      type="warning"
      :closable="false"
      show-icon
      class="mode-notice-banner"
    >
      <template #title>
        {{ store.statusError ? '本地 PoB 状态检测受限' : '当前为本地 PoB 模式，但尚未检测到本地 Path of Building（Portable）' }}
      </template>
      <div class="mode-notice-body">
        <p v-if="store.statusError">{{ store.statusError }}</p>
        <p v-else>
          系统不会自动上传构筑数据。你可以手动切换至「在线计算」免装即用（仅上传去标识构筑数据，不含凭据/身份/路径），或前往「角色导出与启动」安装本地 PoB。
        </p>
        <div class="mode-notice-actions">
          <el-button type="primary" size="small" @click="switchToOnlineWithConsent">
            切换至在线计算（推荐）
          </el-button>
          <el-button v-if="!store.statusError" size="small" @click="$emit('go-install-pob')">
            安装或关联本地 PoB
          </el-button>
          <el-button size="small" text @click="store.refreshStatus()">重新检测</el-button>
        </div>
      </div>
    </el-alert>

    <!-- 首次使用在线模式（未确认数据范围）时的柔和提示 -->
    <el-alert
      v-else-if="showOnlineConsentBanner"
      type="info"
      :closable="false"
      show-icon
      class="mode-notice-banner"
    >
      <template #title>
        {{ store.status.pobInstalled ? '在线 PoB 计算模式已选中（待确认数据范围）' : '未安装本地 PoB，已为你推荐「在线计算」免装模式' }}
      </template>
      <div class="mode-notice-body">
        <p>
          首次发起在线计算前会展示去标识数据上传范围供你确认并记住选择；官网取数、市集登录与 AI 解读均保留在本地客户端，严禁上传凭据、身份与本地路径。
        </p>
        <div class="mode-notice-actions">
          <el-button type="primary" size="small" plain @click="openConsentPrompt">
            查看数据范围并确认开启
          </el-button>
          <el-button v-if="!store.status.pobInstalled" size="small" text @click="$emit('go-install-pob')">
            改去安装本地 PoB
          </el-button>
        </div>
      </div>
    </el-alert>

    <BuildSourceBar
      :authenticated="authenticated"
      :account-name="accountName"
      :preferred-league="preferredLeague"
    />

    <OnlineTaskStatusCard />

    <DiagnosticsSummary />
    <AuraCombatConfigPanel />
    <UpgradeRecommendations />
    <BundlePreviewBar />
    <AiExplainerDrawer />
    <OnlineConsentDialog />
  </div>
</template>

<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { electronApi } from '@/api/electron.js'
import { usePobAdvisorStore } from './advisorStore.js'
import AiExplainerDrawer from './AiExplainerDrawer.vue'
import AuraCombatConfigPanel from './AuraCombatConfigPanel.vue'
import BuildSourceBar from './BuildSourceBar.vue'
import BundlePreviewBar from './BundlePreviewBar.vue'
import DiagnosticsSummary from './DiagnosticsSummary.vue'
import OnlineConsentDialog from './OnlineConsentDialog.vue'
import OnlineTaskStatusCard from './OnlineTaskStatusCard.vue'
import UpgradeRecommendations from './UpgradeRecommendations.vue'

const props = defineProps({
  active: Boolean,
  authenticated: Boolean,
  accountName: { type: String, default: '' },
  preferredLeague: { type: String, default: '' }
})
defineEmits(['go-install-pob'])

const store = usePobAdvisorStore()
const route = useRoute()
const keepAliveActive = ref(true)
let stopLauncherState = null
let lastLauncherSignature = null

const isActuallyVisible = computed(() =>
  Boolean(props.active && keepAliveActive.value && route.path === '/pob-export')
)

const showLocalMissingBanner = computed(() =>
  store.status.loaded && !store.isOnlineMode && !store.status.pobInstalled
)

const showOnlineConsentBanner = computed(() =>
  store.status.loaded && store.isOnlineMode && !store.status.onlineConsentAccepted
)

async function openConsentPrompt() {
  await store.ensureOnlineConsentIfNeeded({ force: true })
}

async function switchToOnlineWithConsent() {
  if (!store.status.onlineConsentAccepted) {
    await store.ensureOnlineConsentIfNeeded({ force: true })
    return
  }
  await store.setComputeMode('online')
}

watch(isActuallyVisible, visible => {
  store.advisorPageVisible = visible
  if (visible && !store.status.loaded) {
    store.refreshStatus()
  } else if (visible && store.isOnlineMode && !store.hasActiveTask) {
    store.refreshOnlineStatus()
  }
}, { immediate: true })

onActivated(() => {
  keepAliveActive.value = true
  store.advisorPageVisible = isActuallyVisible.value
  if (isActuallyVisible.value && store.status.loaded && store.isOnlineMode && !store.hasActiveTask) {
    store.refreshOnlineStatus()
  }
})

onDeactivated(() => {
  keepAliveActive.value = false
  store.advisorPageVisible = false
})

onMounted(() => {
  keepAliveActive.value = true
  store.advisorPageVisible = isActuallyVisible.value
  store.installGlobalListeners()
  store.refreshStatus()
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
  store.advisorPageVisible = false
  if (typeof stopLauncherState === 'function') stopLauncherState()
})
</script>

<style scoped lang="less">
.advisor-container {
  width: 100%;
  padding-bottom: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.mode-notice-banner {
  border-radius: 10px;
}

.mode-notice-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;

  p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.6;
  }
}

.mode-notice-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
