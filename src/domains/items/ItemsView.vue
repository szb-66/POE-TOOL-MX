<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeKind"
    class="items-page"
    :tabs="ITEM_TABS"
    help-page-id="items"
  >

    <template #tabs-extra>
      <el-button text @click="page.setScrollTop()">预设与启动</el-button>
      <el-button v-if="activeKind === 'general'" text @click="goals.scrollIntoView({ block: 'start' })">词缀</el-button>
      <ScriptStopButton mode="items" :label="runningLabel" />
    </template>

    <el-alert v-if="!canUseGameInput('items')" title="当前服务器暂未开放物品制作，可先配置预设与词缀。" type="info" :closable="false" class="items-server-alert" />
    <el-row class="app-grid" :gutter="16"><el-col :span="24">
      <template v-if="activeKind === 'general'">
        <el-alert v-if="showEldritchRuntime" :title="eldritchRuntimeText" :type="scriptStore.itemRuntime.eldritchImplicitMatch ? 'success' : scriptStore.itemRuntime.error ? 'error' : 'info'" :closable="false" class="eldritch-runtime" />
        <div class="module-section"><ModuleOne /></div>
        <div class="module-section"><ModuleBatch /></div>
        <div ref="goals" class="module-section"><ModuleTwo /></div>
        <div class="module-section"><ModuleEldritch /></div>
        <div class="module-section"><ModuleThree /></div>
      </template>
      <SpecializedCraftingPanel v-else :kind="activeKind" />
    </el-col></el-row>
  </PrimaryPageShell>
</template>

<script setup>
import ScriptStopButton from '@/components/ScriptStopButton.vue'
import { computed, ref, watch } from 'vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import ModuleOne from './components/ModuleOne.vue'
import ModuleBatch from './components/ModuleBatch.vue'
import ModuleTwo from './components/ModuleTwo.vue'
import ModuleEldritch from './components/ModuleEldritch.vue'
import ModuleThree from './components/ModuleThree.vue'
import SpecializedCraftingPanel from './components/SpecializedCraftingPanel.vue'
import { usePresetStore } from '@/stores/preset'
import { useScriptStore } from '@/stores/script'
import { canUseGameInput } from '@/utils/serverContext.js'

const ITEM_TABS = [
  { name: 'general', label: '通用' },
  { name: 'essence', label: '精华' },
  { name: 'harvest', label: '花园工艺' }
]
const presetStore = usePresetStore()
const scriptStore = useScriptStore()
const activeKind = computed({ get: () => presetStore.itemCraftingKind, set: value => presetStore.setItemCraftingKind(value) })
const goals = ref(null)
const runningLabel = computed(() => (ITEM_TABS.find(tab => tab.name === scriptStore.craftingKind)?.label || '') + '制作')
const showEldritchRuntime = computed(() => presetStore.currentItemPreset.moduleEldritch?.enabled && (
  (scriptStore.isRunning && scriptStore.craftingKind === 'general') ||
  scriptStore.itemRuntime.eldritchImplicitMatch ||
  scriptStore.itemRuntime.error ||
  (scriptStore.lastMode === 'items' && scriptStore.lastCraftingKind === 'general' && scriptStore.lastError)
))
const eldritchRuntimeText = computed(() => {
  const runtime = scriptStore.itemRuntime
  if (runtime.error || (scriptStore.lastMode === 'items' && scriptStore.lastCraftingKind === 'general' && scriptStore.lastError)) return `古灵隐式制作停止：${runtime.error || scriptStore.lastError}`
  if (runtime.eldritchImplicitMatch) return `古灵隐式命中：${runtime.matchedEldritchTargetName || '目标词缀'}`
  return '古灵隐式制作中'
})
const page = ref(null)
watch(activeKind, () => page.value?.setScrollTop())
</script>

<style scoped lang="less">
.items-server-alert { margin-bottom: var(--spacing-md); }
.eldritch-runtime { margin-bottom: var(--spacing-md); }
.module-section { margin-bottom: var(--spacing-md); padding: 14px 16px; border: 1px solid var(--border-base); border-radius: 8px; background: var(--bg-primary); box-shadow: none; }
.module-section:last-child { margin-bottom: 0; }
</style>
