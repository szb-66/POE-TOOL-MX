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
    </template>

    <PobAdvisorView
      v-if="hasVisitedAdvisor"
      v-show="activeTab === 'advisor'"
      :active="activeTab === 'advisor'"
      :authenticated="account.status.authenticated"
      :account-name="account.status.accountName"
      :preferred-league="account.settings.league"
      @go-install-pob="activeTab = 'export'"
    />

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
  </PrimaryPageShell>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { currentServer } from '../../utils/serverContext.js'
import { usePoeAccountStore } from '@/stores/poeAccount'
import PobAdvisorView from '../pobAdvisor/PobAdvisorView.vue'
import { usePobAdvisorStore } from '../pobAdvisor/advisorStore.js'
import PobExportPanel from './PobExportPanel.vue'
import PobLauncherPanel from './PobLauncherPanel.vue'

const POB_TABS = [
  { name: 'advisor', label: '构筑诊断与优化' },
  { name: 'export', label: '角色导出与启动' }
]
const route = useRoute()
const account = usePoeAccountStore()
const advisorStore = usePobAdvisorStore()
const page = ref(null)
const selfPanel = ref(null)
const otherPanel = ref(null)
const activeTab = ref(route.query?.tab === 'export' ? 'export' : 'advisor')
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
