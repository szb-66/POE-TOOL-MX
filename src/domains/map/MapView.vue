<template>
  <div class="map-page primary-page primary-page--column">
    <el-alert v-if="!canUseGameInput('map')" title="当前服务器暂未开放地图制作。" type="info" :closable="false" />
    <div class="primary-page__tabs">
      <el-tabs v-model="activeKind" class="kind-tabs">
        <el-tab-pane label="异界地图" name="atlas" />
        <el-tab-pane label="契约蓝图" name="heist" />
      </el-tabs>
    </div>

    <el-row class="map-content primary-page__scroll primary-page__content app-grid" :gutter="16"><el-col :span="24">
      <MapRollingHeader
        :profile="activeProfile"
        :preset-type="activeKind === 'atlas' ? 'map' : 'heist'"
        :show-currency-options="activeKind !== 'heist'"
        :shortcuts="shortcuts"
        :starting="starting"
        :start-disabled="starting || scriptStore.isRunning || !canUseGameInput('map')"
        :is-current-mode-running="isCurrentModeRunning"
        @start="handleStart"
        @save-shortcut="saveShortcut"
      />

      <MapRollingProfilePanel
        :profile="activeProfile"
        :stat-keys="activeStatKeys"
        :target-kind="activeKind"
        :title="activeKind === 'heist' ? '契约蓝图属性' : '地图基底'"
        :tooltip="activeKind === 'heist' ? '仅筛选可洗出的百分比属性，所有条件使用大于等于' : '设置地图的基本属性要求'"
      />
    </el-col></el-row>

    <PageHelpDrawer :topics="helpTopics" />
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import { moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { useSettingsStore } from '../settings/settingsStore'
import { usePresetStore } from '../../stores/preset'
import {
  HEIST_BASE_STATS,
  INTERNATIONAL_HEIST_BASE_STATS,
  createDefaultHeistConfig,
  MAP_BASE_STATS,
  INTERNATIONAL_MAP_BASE_STATS,
  createDefaultMapConfig
} from '@/utils/mapPresetMigration'
import { currentServer, canUseGameInput } from '@/utils/serverContext.js'
import { useScriptStore } from '@/stores/script'
import { commitGlobalShortcut, startMapRolling } from '@/utils/scriptService'
import MapRollingHeader from './components/MapRollingHeader.vue'
import MapRollingProfilePanel from './components/MapRollingProfilePanel.vue'

const settingsStore = useSettingsStore()
const presetStore = usePresetStore()
const scriptStore = useScriptStore()
const helpTopics = moduleHelpTopicsById('map')
const starting = ref(false)
const isCurrentModeRunning = computed(() => scriptStore.isRunning && scriptStore.mode === 'map')
const shortcuts = computed(() => settingsStore.globalShortcuts)

const mapConfig = computed(() => {
  const preset = presetStore.currentMapPreset
  if (!preset.map) preset.map = createDefaultMapConfig()
  return preset.map
})

const heistConfig = computed(() => {
  const preset = presetStore.currentHeistPreset
  if (!preset.heist) preset.heist = createDefaultHeistConfig()
  return preset.heist
})

const activeKind = computed({
  get: () => presetStore.mapRollingKind === 'heist' ? 'heist' : 'atlas',
  set: value => presetStore.setMapRollingKind(value)
})
const activeProfile = computed(() => activeKind.value === 'heist' ? heistConfig.value : mapConfig.value)
const activeStatKeys = computed(() => (
  activeKind.value === 'heist'
    ? (currentServer.id === 'international' ? INTERNATIONAL_HEIST_BASE_STATS : HEIST_BASE_STATS)
    : (currentServer.id === 'international' ? INTERNATIONAL_MAP_BASE_STATS : MAP_BASE_STATS)
))

async function saveShortcut(key, value) {
  try { await commitGlobalShortcut(key, value) } catch (error) { ElMessage.error(error.message) }
}

async function handleStart() {
  if (starting.value || scriptStore.isRunning) return
  starting.value = true
  try { await startMapRolling({ targetKind: activeKind.value }) } finally { starting.value = false }
}

watch(
  [() => presetStore.currentMapPreset, () => presetStore.currentHeistPreset],
  () => presetStore.savePresets(),
  { deep: true }
)
</script>

<style scoped lang="less">
.kind-tabs { width: 100%; }
</style>
