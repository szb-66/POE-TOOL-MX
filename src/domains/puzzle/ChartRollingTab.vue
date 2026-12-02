<template>
  <div class="chart-rolling-tab">
    <el-alert
      type="info"
      :closable="false"
      show-icon
      class="legacy-season-note"
      title="S30“航海海图”制作归档"
      :description="currentServer.id === 'international'
        ? '国际服本赛季不适配航海海图制作，已有海图预设保留，无法启动。'
        : '航海海图制作已统一收纳至“过期赛季”中，原有海图预设与词缀配置完整保留，与“地图制作”页的异界地图/契约蓝图互不影响。'"
    />

    <MapRollingHeader
      :profile="chartConfig"
      preset-type="chart"
      :show-currency-options="true"
      :shortcuts="shortcuts"
      :starting="starting"
      :start-disabled="starting || scriptStore.isRunning || !canUseGameInput('map') || currentServer.id === 'international'"
      :is-current-mode-running="isCurrentModeRunning"
      @update:profile="updateChartProfile"
      @start="handleStart"
      @save-shortcut="saveShortcut"
    />

    <MapRollingProfilePanel
      :profile="chartConfig"
      :stat-keys="chartStatKeys"
      target-kind="chart"
      title="航海海图奖励"
      tooltip="区域等级不会被普通通货改变，因此不参与筛选"
      @update:profile="updateChartProfile"
    />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { usePresetStore } from '@/stores/preset'
import { useScriptStore } from '@/stores/script'
import {
  CHART_BASE_STATS,
  INTERNATIONAL_CHART_BASE_STATS,
  createDefaultChartConfig
} from '@/utils/mapPresetMigration'
import { currentServer, canUseGameInput } from '@/utils/serverContext.js'
import { commitGlobalShortcut, startMapRolling } from '@/utils/scriptService'
import MapRollingHeader from '@/domains/map/components/MapRollingHeader.vue'
import MapRollingProfilePanel from '@/domains/map/components/MapRollingProfilePanel.vue'

const settingsStore = useSettingsStore()
const presetStore = usePresetStore()
const scriptStore = useScriptStore()
const starting = ref(false)
let saveTimer = null

const shortcuts = computed(() => settingsStore.globalShortcuts)
const isCurrentModeRunning = computed(() => scriptStore.isRunning && scriptStore.mode === 'map')

watch(() => presetStore.currentChartPresetId, () => {
  if (presetStore.currentChartPreset && !presetStore.currentChartPreset.chart) {
    presetStore.currentChartPreset.chart = createDefaultChartConfig()
  }
}, { immediate: true })

const chartConfig = computed(() => presetStore.currentChartPreset?.chart || createDefaultChartConfig())

const chartStatKeys = computed(() => (
  currentServer.id === 'international' ? INTERNATIONAL_CHART_BASE_STATS : CHART_BASE_STATS
))

function scheduleChartSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    presetStore.savePresets('chart')
  }, 300)
}

function flushChartSave() {
  if (saveTimer != null) {
    clearTimeout(saveTimer)
    saveTimer = null
    presetStore.savePresets('chart')
  }
}

function updateChartProfile(nextProfile) {
  if (!presetStore.currentChartPreset) return
  presetStore.currentChartPreset.chart = nextProfile
  scheduleChartSave()
}

async function saveShortcut(key, value) {
  try { await commitGlobalShortcut(key, value) } catch (error) { ElMessage.error(error.message) }
}

async function handleStart() {
  if (starting.value || scriptStore.isRunning) return
  flushChartSave()
  starting.value = true
  try { await startMapRolling({ targetKind: 'chart' }) } finally { starting.value = false }
}

watch(
  () => presetStore.currentChartPreset,
  scheduleChartSave,
  { deep: true }
)

onDeactivated(flushChartSave)
onBeforeUnmount(flushChartSave)
</script>

<style scoped lang="less">
.chart-rolling-tab {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.legacy-season-note {
  margin-bottom: 0;
}
</style>
