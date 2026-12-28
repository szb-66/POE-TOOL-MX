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
        {{ store.statusError ? '本地 PoB 状态检测受限' : '当前为本地 PoB 模式，但尚未检测到可用的本地 Path of Building' }}
      </template>
      <div class="mode-notice-body">
        <p v-if="store.statusError">{{ store.statusError }}</p>
        <p v-else>
          系统不会自动切换或上传构筑数据。你可以手动切换至「在线 PoB」免装即用，或前往「角色导出与启动」安装或关联本地 PoB。
        </p>
        <div class="mode-notice-actions">
          <el-button type="primary" size="small" @click="switchToOnlineDirectly">
            切换至在线 PoB（推荐）
          </el-button>
          <el-button v-if="!store.statusError" size="small" @click="$emit('go-install-pob')">
            安装或关联本地 PoB
          </el-button>
          <el-button size="small" text @click="store.refreshStatus()">重新检测</el-button>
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

async function switchToOnlineDirectly() {
  await store.setComputeMode('online', { cancelActive: store.hasActiveTask })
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
    const pobReady = Boolean(launcherState.pob?.headlessReady ?? launcherState.pob?.installed)
    const signature = [
      launcherState.directory || '',
      Boolean(launcherState.pob?.installed),
      pobReady,
      launcherState.pob?.installKind || '',
      launcherState.pob?.version || '',
      Boolean(launcherState.charm?.installed)
    ].join('|')
    if (lastLauncherSignature === null) {
      lastLauncherSignature = signature
      if (store.status.directory !== (launcherState.directory || '') || Boolean(store.status.pobInstalled) !== pobReady) {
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
