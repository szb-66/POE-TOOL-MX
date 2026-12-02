<template>
  <div class="pob-page primary-page primary-page__scroll primary-page__content">
    <header class="page-heading">
      <h1>POB</h1>
      <p>管理本地中文 PoB、导出{{ currentServer.label }}角色构筑码，并基于本地 PoB 真实引擎进行构筑短板诊断与性价比提升推荐。</p>
    </header>

    <el-tabs v-model="activeTab" class="pob-tabs">
      <el-tab-pane label="角色导出与启动" name="export">
        <PobLauncherPanel />
        <PobExportPanel
          source="self"
          :authenticated="account.status.authenticated"
          :account-name="account.status.accountName"
          :preferred-league="account.settings.league"
          @diagnose="handleDiagnose"
        />
        <PobExportPanel
          source="other"
          :authenticated="account.status.authenticated"
          :account-name="account.status.accountName"
          @diagnose="handleDiagnose"
        />
        <p class="note">角色数据以官网为准。刚更换装备时，可切换区域后重新导出。导入后请核对数据，并自行设置战斗配置。</p>
      </el-tab-pane>

      <el-tab-pane label="构筑提升推荐" name="advisor">
        <PobAdvisorView
          :active="activeTab === 'advisor'"
          :authenticated="account.status.authenticated"
          :account-name="account.status.accountName"
          :preferred-league="account.settings.league"
          @go-install-pob="activeTab = 'export'"
        />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { currentServer } from '../../utils/serverContext.js'
import { usePoeAccountStore } from '@/stores/poeAccount'
import PobAdvisorView from '../pobAdvisor/PobAdvisorView.vue'
import { usePobAdvisorStore } from '../pobAdvisor/advisorStore.js'
import PobExportPanel from './PobExportPanel.vue'
import PobLauncherPanel from './PobLauncherPanel.vue'

const account = usePoeAccountStore()
const advisorStore = usePobAdvisorStore()
const activeTab = ref('export')

function handleDiagnose(payload) {
  advisorStore.queueDiagnoseFromExport(payload)
  activeTab.value = 'advisor'
}
</script>

<style scoped lang="less">
.pob-page { color: var(--text-primary); background: var(--bg-secondary); }
.page-heading { margin-bottom: 16px; }
h1 { margin: 0 0 8px; font-size: 25px; }
p { margin: 0; color: var(--text-secondary); font-size: 13px; line-height: 1.7; }
.pob-tabs { margin-top: 6px; }
.export-panel + .export-panel { margin-top: 20px; }
.note { margin-top: 20px; }
</style>
