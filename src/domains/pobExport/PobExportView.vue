<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeTab"
    class="pob-page"
    :tabs="POB_TABS"
  >
    <template #tabs-extra>
      <el-button-group v-if="activeTab === 'export'" size="small" aria-label="快速定位">
        <el-button @click="page.setScrollTop()">启动器</el-button>
        <el-button @click="selfPanel.$el.scrollIntoView()">我的角色</el-button>
        <el-button @click="otherPanel.$el.scrollIntoView()">他人角色</el-button>
      </el-button-group>
      <div v-else class="tab-bar-status">
        <el-radio-group
          :model-value="advisorStore.computeMode"
          size="small"
          :disabled="advisorStore.modeSwitching"
          aria-label="BD 优化计算模式切换"
          @change="handleComputeModeChange"
        >
          <el-radio-button value="local">本地 PoB</el-radio-button>
          <el-radio-button value="online">
            在线计算{{ !advisorStore.status.pobInstalled ? '（推荐）' : '' }}
          </el-radio-button>
        </el-radio-group>

        <el-tooltip :content="engineStatusTooltip" placement="bottom-end" :show-after="180">
          <el-tag
            size="small"
            :type="engineStatusTagType"
            effect="plain"
            class="engine-status-tag"
          >
            <span class="engine-dot" />
            <span>{{ engineStatusLabel }}</span>
          </el-tag>
        </el-tooltip>

        <el-button
          v-if="advisorStore.isOnlineMode"
          size="small"
          circle
          text
          :loading="advisorStore.onlineStatusLoading"
          title="刷新在线 PoB 服务状态与版本"
          aria-label="刷新在线 PoB 服务状态"
          @click="advisorStore.refreshOnlineStatus()"
        >
          <el-icon v-if="!advisorStore.onlineStatusLoading"><Refresh /></el-icon>
        </el-button>
      </div>
    </template>

      <div v-show="activeTab === 'export'" class="pob-export-wrap">
        <PobLauncherPanel />
        <PobExportPanel
          ref="selfPanel"
          source="self"
          :authenticated="account.status.authenticated"
          :account-name="account.status.accountName"
          :preferred-league="account.settings.league"
          @diagnose="handleDiagnose"
        />
        <PobExportPanel
          ref="otherPanel"
          source="other"
          :authenticated="account.status.authenticated"
          :account-name="account.status.accountName"
          @diagnose="handleDiagnose"
        />
        <p class="note">角色数据以{{ currentServer.label }}官网为准。刚更换装备时，可切换区域后重新导出。导入后请核对数据，并自行设置战斗配置。</p>
      </div>

      <PobAdvisorView
        v-if="hasVisitedAdvisor"
        v-show="activeTab === 'advisor'"
        :active="activeTab === 'advisor'"
        :authenticated="account.status.authenticated"
        :account-name="account.status.accountName"
        :preferred-league="account.settings.league"
        @go-install-pob="activeTab = 'export'"
      />
  </PrimaryPageShell>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { currentServer } from '../../utils/serverContext.js'
import { formatWaitDuration } from '../../../shared/pobAdvisor.js'
import { usePoeAccountStore } from '@/stores/poeAccount'
import PobAdvisorView from '../pobAdvisor/PobAdvisorView.vue'
import { usePobAdvisorStore } from '../pobAdvisor/advisorStore.js'
import PobExportPanel from './PobExportPanel.vue'
import PobLauncherPanel from './PobLauncherPanel.vue'

const POB_TABS = [
  { name: 'export', label: '角色导出与启动' },
  { name: 'advisor', label: '构筑诊断与优化' }
]
const route = useRoute()
const account = usePoeAccountStore()
const advisorStore = usePobAdvisorStore()
const page = ref(null)
const selfPanel = ref(null)
const otherPanel = ref(null)
const activeTab = ref(route.query?.tab === 'advisor' ? 'advisor' : 'export')
const hasVisitedAdvisor = ref(activeTab.value === 'advisor')

watch(() => route.query?.tab, tab => {
  if (tab === 'advisor' || tab === 'export') {
    activeTab.value = tab
  }
})

watch(activeTab, tab => {
  nextTick(() => page.value?.setScrollTop())
  if (tab === 'advisor') {
    hasVisitedAdvisor.value = true
  }
}, { immediate: true })

const engineStatusTagType = computed(() => {
  if (!advisorStore.status.loaded) return 'info'
  if (advisorStore.isOnlineMode) {
    const online = advisorStore.status.online
    if (!online) return 'info'
    if (online.available) return 'success'
    if (online.state === 'paused' || online.state === 'switching_version') return 'warning'
    return 'danger'
  }
  return advisorStore.status.pobInstalled ? 'success' : 'warning'
})

const engineStatusLabel = computed(() => {
  if (!advisorStore.status.loaded) return '检测引擎中…'
  if (advisorStore.isOnlineMode) {
    const online = advisorStore.status.online
    if (!online) return '在线服务待检测'
    const ver = online.pobVersion ? `PoB v${online.pobVersion}` : '在线 PoB'
    if (online.available) {
      const waiting = Number(online.queue?.totalWaiting || 0)
      const running = Number(online.queue?.runningCount || 0)
      if (waiting > 0) return `${ver} · 排队 ${waiting}`
      if (running > 0) return `${ver} · 运行中`
      return `${ver} · 空闲`
    }
    if (online.state === 'paused') return `${ver} · 维护暂停`
    if (online.state === 'switching_version') return `${ver} · 版本切换中`
    return '在线服务暂不可用'
  }
  if (advisorStore.status.pobInstalled) {
    const ver = advisorStore.status.pobVersion ? `v${advisorStore.status.pobVersion}` : ''
    return `本地 PoB ${ver} 就绪`.replace(/\s+/g, ' ')
  }
  return '本地 PoB 未安装'
})

const engineStatusTooltip = computed(() => {
  if (advisorStore.isOnlineMode) {
    const online = advisorStore.status.online
    if (!online) return '正在获取在线 PoB 计算服务状态与版本信息'
    const parts = [
      `在线 PoB 版本：${online.pobVersion || '未知'}`,
      `服务状态：${online.available ? '正常接单' : (online.reason || online.state || '暂不可用')}`
    ]
    if (online.queue) {
      parts.push(`当前等待：${online.queue.totalWaiting ?? 0} 个，运行中：${online.queue.runningCount ?? 0} 个`)
      if (online.queue.etaReliable && online.queue.estimatedStartWaitSeconds != null) {
        parts.push(`预计排队等待：约 ${formatWaitDuration(online.queue.estimatedStartWaitSeconds)}`)
      }
    }
    if (!advisorStore.status.onlineConsentAccepted) {
      parts.push('首次计算前需确认去标识数据上传范围')
    }
    return parts.join(' · ')
  }
  if (advisorStore.status.pobInstalled) {
    const onlineVer = advisorStore.status.online?.pobVersion
    return onlineVer
      ? `本地 PoB ${advisorStore.status.pobVersion || ''} 就绪（在线服务当前版本 PoB v${onlineVer}）`
      : `本地 PoB ${advisorStore.status.pobVersion || ''} 后台就绪`
  }
  return '未检测到本地 PoB Portable，可点击「在线计算」免装使用，或在「角色导出与启动」安装本地 PoB'
})

async function handleComputeModeChange(nextMode) {
  if (!nextMode || nextMode === advisorStore.computeMode) return
  let cancelActive = false
  if (advisorStore.hasActiveTask) {
    try {
      await ElMessageBox.confirm(
        '当前有正在排队或计算中的任务，切换计算模式将取消当前任务，是否继续？',
        '确认切换计算模式',
        {
          confirmButtonText: '取消当前任务并切换',
          cancelButtonText: '保持当前任务',
          type: 'warning',
          closeOnClickModal: false
        }
      )
      cancelActive = true
    } catch {
      return
    }
  }
  if (nextMode === 'online' && !advisorStore.status.onlineConsentAccepted) {
    if (cancelActive) {
      await advisorStore.cancelActiveTask()
    }
    const accepted = await advisorStore.ensureOnlineConsentIfNeeded({ force: true })
    if (!accepted) {
      return
    }
    ElMessage.success('已切换至在线计算模式并记住选择')
    return
  }
  const ok = await advisorStore.setComputeMode(nextMode, { cancelActive })
  if (ok) {
    ElMessage.success(nextMode === 'online' ? '已切换至在线计算模式' : '已切换至本地 PoB 模式')
  }
}

function handleDiagnose(payload) {
  advisorStore.queueDiagnoseFromExport(payload)
  activeTab.value = 'advisor'
}
</script>

<style scoped lang="less">
.pob-page {
  color: var(--text-primary);
  background: var(--app-bg, var(--bg-secondary));
}
.tab-bar-status {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.engine-status-tag {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  :deep(.el-tag__content) {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
}
.engine-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.pob-export-wrap {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.export-panel { scroll-margin-top: 12px; }
@media (min-width: 1100px) {
  .pob-export-wrap { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .launcher-panel, .note { grid-column: 1 / -1; }
}
.note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.7;
}
</style>
