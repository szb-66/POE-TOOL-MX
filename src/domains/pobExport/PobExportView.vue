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
      <div v-else-if="advisorStore.status.loaded && advisorStore.status.pobInstalled && !advisorStore.statusError" class="tab-bar-status">
        <span class="engine-pill ready">
          <span class="engine-dot" />
          <span>PoB {{ advisorStore.status.pobVersion }} 后台就绪</span>
        </span>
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
import { nextTick, ref, watch } from 'vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { currentServer } from '../../utils/serverContext.js'
import { usePoeAccountStore } from '@/stores/poeAccount'
import PobAdvisorView from '../pobAdvisor/PobAdvisorView.vue'
import { usePobAdvisorStore } from '../pobAdvisor/advisorStore.js'
import PobExportPanel from './PobExportPanel.vue'
import PobLauncherPanel from './PobLauncherPanel.vue'

const POB_TABS = [
  { name: 'export', label: '角色导出与启动' },
  { name: 'advisor', label: '构筑诊断与优化' }
]
const account = usePoeAccountStore()
const advisorStore = usePobAdvisorStore()
const page = ref(null)
const selfPanel = ref(null)
const otherPanel = ref(null)
const activeTab = ref('export')
const hasVisitedAdvisor = ref(false)

watch(activeTab, tab => {
  nextTick(() => page.value?.setScrollTop())
  if (tab === 'advisor') {
    hasVisitedAdvisor.value = true
  }
}, { immediate: true })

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
  flex-shrink: 0;
}
.engine-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 11.5px;
  white-space: nowrap;
}
.engine-pill.ready {
  border-color: color-mix(in srgb, var(--success-color) 38%, transparent);
  background: color-mix(in srgb, var(--success-color) 13%, transparent);
  color: var(--success-color);
}
.engine-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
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
