<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeTab"
    class="map-page"
    :class="{ 'map-page--atlas-tree': isAtlasTreeTab }"
    :tabs="MAP_TABS"
    :scroll="isAtlasTreeTab ? 'locked' : 'auto'"
    help-page-id="map"
  >

    <template v-if="!isAtlasTreeTab" #tabs-extra>
      <el-button text @click="page.setScrollTop()">预设与启动</el-button>
      <el-button text @click="panel.scrollToModifiers()">词缀</el-button>
      <ScriptStopButton mode="map" label="洗图" />
    </template>

    <AtlasTreeWorkspace v-if="isAtlasTreeTab" />

    <template v-else>
      <el-alert v-if="!canUseGameInput('map')" title="当前服务器暂未开放地图制作。" type="info" :closable="false" class="map-server-alert" />
      <el-row class="map-content app-grid" :gutter="16"><el-col :span="24">
        <MapRollingHeader
          :profile="activeProfile"
          :preset-type="activeKind === 'atlas' ? 'map' : 'heist'"
          :show-currency-options="activeKind !== 'heist'"
          :shortcuts="shortcuts"
          :starting="starting"
          :start-disabled="starting || scriptStore.isRunning || !canUseGameInput('map')"
          :is-current-mode-running="isCurrentModeRunning"
          @update:profile="updateActiveProfile"
          @start="handleStart"
          @save-shortcut="saveShortcut"
        />

        <MapRollingProfilePanel
          ref="panel"
          :profile="activeProfile"
          :stat-keys="activeStatKeys"
          :target-kind="activeKind"
          :title="activeKind === 'heist' ? '契约蓝图属性' : '地图基底'"
          :tooltip="activeKind === 'heist' ? '仅筛选可洗出的百分比属性，所有条件使用大于等于' : '设置地图的基本属性要求'"
          @update:profile="updateActiveProfile"
        />
      </el-col></el-row>
    </template>
  </PrimaryPageShell>
</template>

<script setup>
import ScriptStopButton from '@/components/ScriptStopButton.vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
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

// 懒加载异界天赋工作台：531 KB 3.30 快照与 9 张离线雪碧图仅在进入「异界天赋」Tab 时按需加载
const AtlasTreeWorkspace = defineAsyncComponent(() => import('./components/AtlasTreeWorkspace.vue'))

const MAP_TABS = [
  { name: 'atlas', label: '异界地图' },
  { name: 'heist', label: '契约蓝图' },
  { name: 'atlas-tree', label: '异界天赋' }
]
const route = useRoute()
const settingsStore = useSettingsStore()
const presetStore = usePresetStore()
const scriptStore = useScriptStore()
const panel = ref(null)
const starting = ref(false)
const isCurrentModeRunning = computed(() => scriptStore.isRunning && scriptStore.mode === 'map')
const shortcuts = computed(() => settingsStore.globalShortcuts)

function ensureCurrentProfiles() {
  if (presetStore.currentMapPreset && !presetStore.currentMapPreset.map) {
    presetStore.currentMapPreset.map = createDefaultMapConfig()
  }
  if (presetStore.currentHeistPreset && !presetStore.currentHeistPreset.heist) {
    presetStore.currentHeistPreset.heist = createDefaultHeistConfig()
  }
}

watch(
  [() => presetStore.currentMapPresetId, () => presetStore.currentHeistPresetId],
  ensureCurrentProfiles,
  { immediate: true }
)

const mapConfig = computed(() => presetStore.currentMapPreset?.map || createDefaultMapConfig())
const heistConfig = computed(() => presetStore.currentHeistPreset?.heist || createDefaultHeistConfig())

const selectedTab = ref(
  route.query?.tab === 'atlas-tree'
    ? 'atlas-tree'
    : (presetStore.mapRollingKind === 'heist' ? 'heist' : 'atlas')
)

watch(
  () => route.query?.tab,
  (tab) => {
    if (tab === 'atlas-tree') {
      selectedTab.value = 'atlas-tree'
    } else if (tab === 'atlas' || tab === 'heist') {
      selectedTab.value = tab
      presetStore.setMapRollingKind(tab)
    }
  }
)

watch(
  () => presetStore.mapRollingKind,
  (kind) => {
    if (selectedTab.value !== 'atlas-tree') {
      selectedTab.value = kind === 'heist' ? 'heist' : 'atlas'
    }
  }
)

const activeTab = computed({
  get: () => selectedTab.value,
  set: (value) => {
    if (value === 'atlas-tree') {
      selectedTab.value = 'atlas-tree'
      return
    }
    const kind = value === 'heist' ? 'heist' : 'atlas'
    selectedTab.value = kind
    presetStore.setMapRollingKind(kind)
  }
})

const isAtlasTreeTab = computed(() => activeTab.value === 'atlas-tree')
const activeKind = computed(() => presetStore.mapRollingKind === 'heist' ? 'heist' : 'atlas')
const activeProfile = computed(() => activeKind.value === 'heist' ? heistConfig.value : mapConfig.value)
const activeStatKeys = computed(() => (
  activeKind.value === 'heist'
    ? (currentServer.id === 'international' ? INTERNATIONAL_HEIST_BASE_STATS : HEIST_BASE_STATS)
    : (currentServer.id === 'international' ? INTERNATIONAL_MAP_BASE_STATS : MAP_BASE_STATS)
))

const pendingSaveDomains = new Set()
let saveTimer = null

function schedulePresetSave(domain) {
  pendingSaveDomains.add(domain)
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    const domains = [...pendingSaveDomains]
    pendingSaveDomains.clear()
    if (domains.length) presetStore.savePresets(domains)
  }, 300)
}

function flushPresetSave() {
  if (saveTimer != null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (pendingSaveDomains.size) {
    const domains = [...pendingSaveDomains]
    pendingSaveDomains.clear()
    presetStore.savePresets(domains)
  }
}

function updateActiveProfile(nextProfile) {
  if (activeKind.value === 'heist') {
    if (presetStore.currentHeistPreset) {
      presetStore.currentHeistPreset.heist = nextProfile
      schedulePresetSave('heist')
    }
    return
  }
  if (presetStore.currentMapPreset) {
    presetStore.currentMapPreset.map = nextProfile
    schedulePresetSave('map')
  }
}

async function saveShortcut(key, value) {
  try { await commitGlobalShortcut(key, value) } catch (error) { ElMessage.error(error.message) }
}

async function handleStart() {
  if (starting.value || scriptStore.isRunning) return
  flushPresetSave()
  starting.value = true
  try { await startMapRolling({ targetKind: activeKind.value }) } finally { starting.value = false }
}

watch(
  () => presetStore.currentMapPreset,
  () => schedulePresetSave('map'),
  { deep: true }
)

watch(
  () => presetStore.currentHeistPreset,
  () => schedulePresetSave('heist'),
  { deep: true }
)

onDeactivated(flushPresetSave)
onBeforeUnmount(flushPresetSave)
const page = ref(null)
watch(activeTab, () => page.value?.setScrollTop())
</script>

<style scoped lang="less">
.map-server-alert { margin-bottom: 16px; }

.map-page--atlas-tree :deep(.primary-page__body) {
  padding: 0;
}
</style>
