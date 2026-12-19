<template>
  <PrimaryPageShell class="recipe-page" help-page-id="recipe">
    <template #toolbar>
      <div class="recipe-actions">
        <strong>游戏内商店配方控制</strong>
        <el-switch
          :model-value="store.settings.enabled"
          :disabled="readOnly"
          aria-label="游戏内商店配方控制"
          active-text="开启"
          inactive-text="关闭"
          @change="toggleEnabled"
        />
      </div>
      <div v-if="['running', 'paused'].includes(store.automation.status)" class="recipe-actions">
        <el-button v-if="store.automation.status === 'running'" @click="store.pauseAutomation">暂停</el-button>
        <el-button v-if="store.automation.status === 'paused'" type="primary" :title="store.automation.tabName" @click="store.resumeAutomation">
          <span class="resume-label">{{ store.automation.code === 'INVENTORY_FULL'
            ? '清空背包后继续'
            : `继续取件 · ${store.automation.tabName}` }}</span>
        </el-button>
        <el-button type="danger" @click="store.stopAutomation">紧急停止</el-button>
      </div>
      <el-button
        v-else-if="store.auth.authenticated"
        type="primary"
        :loading="store.busy"
        :disabled="!store.league || !store.settings.selectedTabIds.length"
        @click="store.refresh"
      >
        刷新仓库并计算
      </el-button>
    </template>
    <ChaosRecipePanel />
  </PrimaryPageShell>
</template>

<script setup>
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import ChaosRecipePanel from './ChaosRecipePanel.vue'
import { useChaosRecipeStore } from '../../stores/chaosRecipe.js'
import { canUseGameInput } from '../../utils/serverContext.js'

const store = useChaosRecipeStore()
const readOnly = !canUseGameInput('recipe')

async function toggleEnabled(enabled) {
  try {
    const result = await store.setEnabled(enabled)
    if (result?.configurationRequired) return
    ElMessage.success(enabled ? '商店配方游戏内控制已开启' : '商店配方游戏内控制已关闭')
  } catch (error) {
    ElMessage.error(error.message)
  }
}
</script>

<style scoped>
.recipe-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.recipe-actions .el-button { margin-left: 0; }
.resume-label { max-width: 205px; overflow: hidden; text-overflow: ellipsis; }
</style>
