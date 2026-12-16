<template>
  <div class="dashboard-page primary-page primary-page__scroll primary-page__content">
    <header class="page-heading">
      <div>
        <h1>流放主页</h1>
        <p>一键启动日常刷图伴随，随时查看刷图节奏、收益与各模块状态。</p>
      </div>
    </header>

    <QuickSessionBar />

    <MapTrackerDashboard
      @configure="mapTrackerSettingsVisible = true; mapTrackerDetailsVisible = false"
      @history="mapTrackerDetailsVisible = true; mapTrackerSettingsVisible = false"
    />

    <section class="health-panel" :class="{ warning: healthHasIssues, compact: !healthHasIssues }">
      <header>
        <div class="health-heading">
          <span class="health-indicator" :class="healthHasIssues ? 'is-warning' : 'is-ready'" />
          <el-icon><Monitor /></el-icon>
          <strong>{{ healthHasIssues ? '运行与系统环境' : '运行环境正常' }}</strong>
          <el-tag v-if="healthHasIssues" size="small" type="warning" effect="plain">
            {{ attentionHealthItems.length }} 项待关注
          </el-tag>
          <el-tag v-else size="small" type="success" effect="plain">全部就绪</el-tag>
        </div>

        <div v-if="!healthHasIssues" class="summary-band summary-band--compact" aria-label="模块状态汇总">
          <button
            v-for="item in summaryItems"
            :key="item.state"
            type="button"
            class="summary-chip"
            :class="`summary-${item.state}`"
            aria-haspopup="dialog"
            @click="selectedState = item.state"
          >
            <span class="summary-chip-label">{{ item.label }}</span>
            <strong>{{ item.state === 'environment' ? '正常' : summary[item.state] }}</strong>
          </button>
        </div>

        <el-button size="small" :icon="Refresh" :loading="refreshing" @click="refresh">刷新状态</el-button>
      </header>

      <template v-if="healthHasIssues">
        <div v-if="attentionHealthItems.length" class="health-issue-strip">
          <div v-for="item in attentionHealthItems" :key="item.id" class="health-issue-row">
            <div class="health-issue-copy">
              <strong>{{ item.label }}</strong>
              <span>{{ item.text }}</span>
            </div>
            <el-button
              v-if="item.action"
              size="small"
              type="warning"
              plain
              @click="openHealthAction(item.action)"
            >
              {{ item.action.label }}
            </el-button>
          </div>
        </div>

        <div class="summary-band" aria-label="模块状态汇总">
          <button
            v-for="item in summaryItems"
            :key="item.state"
            type="button"
            :class="`summary-${item.state}`"
            aria-haspopup="dialog"
            @click="selectedState = item.state"
          >
            <span class="summary-icon"><component :is="item.icon" /></span>
            <span class="summary-copy">
              <strong>{{ item.state === 'environment' ? '需要关注' : summary[item.state] }}</strong>
              <span>{{ item.label }}</span>
            </span>
            <el-icon class="summary-arrow"><ArrowRight /></el-icon>
          </button>
        </div>
      </template>
    </section>

    <section class="business-sections" aria-label="业务模块">
      <section
        v-for="group in moduleGroups"
        :key="group.id"
        class="module-section"
        :aria-labelledby="`module-group-${group.id}`"
      >
        <div class="section-title">
          <div>
            <h2 :id="`module-group-${group.id}`">{{ group.displayTitle || group.title }}</h2>
            <span class="section-count">{{ group.modules.length }} 个模块</span>
            <small v-if="group.subtitle" class="section-subtitle">{{ group.subtitle }}</small>
          </div>
        </div>

        <el-row class="module-grid app-grid" :gutter="16">
          <el-col v-for="module in group.modules" :key="module.id" :xs="24" :sm="12" :md="8">
            <ModuleStatusCard
              :module="module"
              :icon="moduleIcons[module.id]"
              @action="runAction"
              @open="openDashboardModule"
              @control="changeModuleControl"
            />
          </el-col>
        </el-row>
      </section>
    </section>

    <section v-if="disabledModules.length" class="disabled-modules-bar" aria-label="未开启模块">
      <button
        type="button"
        class="disabled-modules-toggle"
        :aria-expanded="showDisabledModules"
        @click="showDisabledModules = !showDisabledModules"
      >
        <div class="disabled-modules-summary">
          <el-icon><Grid /></el-icon>
          <span>还有 {{ disabledModules.length }} 个未添加到侧边栏的模块</span>
          <small>{{ disabledModulePreview }}</small>
        </div>
        <span class="disabled-modules-action">
          {{ showDisabledModules ? '收起' : '展开管理' }}
          <el-icon :class="{ rotated: showDisabledModules }"><ArrowDown /></el-icon>
        </span>
      </button>

      <el-collapse-transition>
        <div v-if="showDisabledModules" class="disabled-modules-list">
          <div v-for="module in disabledModules" :key="module.id" class="disabled-module-chip">
            <span class="disabled-chip-icon"><component :is="moduleIcons[module.id]" /></span>
            <div class="disabled-chip-copy">
              <strong>{{ module.title }}</strong>
              <span>{{ module.description }}</span>
            </div>
            <el-button
              size="small"
              type="primary"
              plain
              :loading="module.pending"
              @click="enableDisabledModule(module)"
            >
              添加
            </el-button>
          </div>
        </div>
      </el-collapse-transition>
    </section>

    <DashboardStatusDialog
      v-for="item in summaryItems"
      :key="item.state"
      :model-value="selectedState === item.state"
      :kind="item.state"
      :modules="modules.filter(module => module.state === item.state)"
      :health-items="healthItems"
      :module-icons="moduleIcons"
      @update:model-value="value => { if (!value) selectedState = '' }"
      @open-module="module => openAfterDetailsClose(() => openDashboardModule(module))"
      @open-health="action => openAfterDetailsClose(() => openHealthAction(action))"
      @closed="finishDetailsClose"
    />
    <MapTrackerDrawer v-model="mapTrackerDetailsVisible" />
    <MapTrackerSettingsDrawer v-model="mapTrackerSettingsVisible" />
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import {
  ArrowDown,
  ArrowRight,
  Box,
  Briefcase,
  Coin,
  FirstAidKit,
  Grid,
  MagicStick,
  MapLocation,
  LocationInformation,
  Monitor,
  Refresh,
  ShoppingBag,
  VideoPlay,
  WarningFilled
} from '@element-plus/icons-vue'
import DashboardStatusDialog from './components/DashboardStatusDialog.vue'
import ModuleStatusCard from './components/ModuleStatusCard.vue'
import QuickSessionBar from './components/QuickSessionBar.vue'
import MapTrackerSettingsDrawer from '@/domains/mapTracker/MapTrackerSettingsDrawer.vue'
import MapTrackerDrawer from '@/domains/mapTracker/MapTrackerDrawer.vue'
import MapTrackerDashboard from '@/domains/mapTracker/MapTrackerDashboard.vue'
import { groupDashboardModules } from './dashboardGroups'
import { useDashboard } from './useDashboard'
import { reportStartupEvent } from '../../utils/startupReporter'

const emit = defineEmits(['open-health-help'])
const selectedState = ref('')
const showDisabledModules = ref(false)
const mapTrackerDetailsVisible = ref(false)
const mapTrackerSettingsVisible = ref(false)
const moduleIcons = {
  items: Box,
  bag: Briefcase,
  map: MapLocation,
  mapTracker: LocationInformation,
  combat: FirstAidKit,
  mechanicRoller: MagicStick,
  shop: ShoppingBag,
  priceCheck: Coin
}
const summaryItems = [
  { state: 'running', label: '运行中', icon: VideoPlay },
  { state: 'error', label: '异常', icon: WarningFilled },
  { state: 'environment', label: '系统环境', icon: Monitor }
]

const {
  modules,
  enabledModules,
  disabledModules,
  summary,
  healthItems,
  healthHasIssues,
  refreshing,
  refresh,
  runAction,
  changeModuleControl,
  openModule,
  enableDisabledModule,
  openHealthAction
} = useDashboard({ openHelp: topicId => emit('open-health-help', topicId) })

let pendingDetailsAction = null
const openAfterDetailsClose = action => {
  pendingDetailsAction = action
  selectedState.value = ''
}
const finishDetailsClose = () => {
  const action = pendingDetailsAction
  pendingDetailsAction = null
  action?.()
}

const moduleGroups = computed(() => (
  groupDashboardModules(enabledModules.value).filter(group => group.modules.length > 0)
))
const attentionHealthItems = computed(() => (
  healthItems.value.filter(item => item.status !== 'ready')
))
const disabledModulePreview = computed(() => (
  disabledModules.value.map(module => module.title).join(' · ')
))

const openDashboardModule = module => {
  if (module.id === 'mapTracker' && !module.featureDisabled) { mapTrackerSettingsVisible.value = true; return }
  return openModule(module)
}

onMounted(() => reportStartupEvent('dashboard-ready'))
</script>

<style scoped lang="less">
.dashboard-page {
  height: 100%;
  min-width: 0;
  overflow-y: auto;
  box-sizing: border-box;
  padding: 20px;
  color: var(--text-primary);
  background: var(--app-bg, var(--bg-secondary));
}
.page-heading,
.health-panel header,
.health-heading,
.section-title,
.section-title > div {
  display: flex;
  align-items: center;
}
.page-heading { justify-content: space-between; gap: 20px; margin-bottom: 16px; }
h1 { margin: 0 0 4px; font-size: 24px; letter-spacing: .02em; }
.page-heading p { margin: 0; color: var(--text-secondary); font-size: 13px; }

.health-panel {
  margin-bottom: 20px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
  box-shadow: inset 0 1px rgba(255,255,255,.025);
  overflow: hidden;

  &.compact {
    border-color: color-mix(in srgb, var(--el-color-success) 32%, var(--border-base));
    background: color-mix(in srgb, var(--el-color-success) 5%, var(--surface-1, var(--bg-primary)));

    header {
      min-height: 44px;
      padding: 6px 14px;
    }
  }

  &.warning {
    border-color: color-mix(in srgb, var(--el-color-warning) 55%, var(--border-base));
  }
}

.health-panel header { justify-content: space-between; gap: 12px; min-height: 50px; padding: 0 16px; flex-wrap: wrap; }
.health-heading { gap: 8px; flex-wrap: wrap; }
.health-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  &.is-ready { background: var(--el-color-success); }
  &.is-warning { background: var(--el-color-warning); }
}

.summary-band--compact {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 auto 0 6px;
  border: 0;
  background: transparent;
  overflow: visible;
}
.summary-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid var(--border-base);
  border-radius: 999px;
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-regular);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color .15s ease, color .15s ease;

  &:hover {
    border-color: var(--brand-color);
    color: var(--text-primary);
  }

  strong {
    font-family: var(--font-numeric);
    font-size: 12px;
    color: var(--text-primary);
  }
}
.summary-chip.summary-running strong { color: var(--el-color-success); }
.summary-chip.summary-error strong { color: var(--el-color-danger); }
.summary-chip.summary-environment strong { font-family: inherit; color: var(--el-color-success); }

.health-issue-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  margin: 0 16px 12px;
}
.health-issue-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 35%, var(--border-base));
  background: color-mix(in srgb, var(--el-color-warning) 7%, var(--surface-2, var(--el-fill-color-light)));
}
.health-issue-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;

  strong { font-size: 13px; color: var(--text-primary); }
  span { font-size: 12px; color: var(--text-secondary); }
}

.summary-band:not(.summary-band--compact) {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 0 16px 16px;
  overflow: hidden;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--surface-1, var(--bg-primary));
}
.summary-band:not(.summary-band--compact) > button {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 70px;
  padding: 12px 16px;
  border: 0;
  border-right: 1px solid var(--border-base);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background .15s ease;
}
.summary-band:not(.summary-band--compact) > button:last-child { border-right: 0; }
.summary-band:not(.summary-band--compact) > button:hover { background: var(--surface-2, var(--el-fill-color-light)); }
.summary-band:not(.summary-band--compact) > button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -3px; }
.summary-icon { display: grid; flex: 0 0 34px; width: 34px; height: 34px; place-items: center; }
.summary-icon svg { width: 26px; height: 26px; }
.summary-copy { min-width: 0; }
.summary-copy strong { display: block; font-family: var(--font-numeric); font-size: 20px; line-height: 1.3; }
.summary-copy > span { display: block; margin-top: 3px; color: var(--text-secondary); font-size: 12px; }
.summary-arrow { margin-left: auto; color: var(--text-secondary); }
.summary-running .summary-icon { color: var(--el-color-success); }
.summary-error .summary-icon { color: var(--el-color-danger); }
.summary-environment .summary-icon { color: var(--el-color-primary); }
.summary-environment .summary-copy strong { font-family: inherit; font-size: 15px; }

.business-sections { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; padding-bottom: 4px; }
.module-section { min-width: 0; }
.section-title { justify-content: space-between; gap: 12px; margin: 0 1px 11px; }
.section-title > div { gap: 10px; flex-wrap: wrap; }
.section-title h2 { margin: 0; font-size: 17px; }
.section-count { color: var(--text-secondary); font-size: 12px; }
.section-subtitle { color: var(--text-secondary); font-size: 12px; opacity: .88; }
.module-grid { margin-bottom: 0; }
.module-grid > .el-col { display: flex; }
.module-grid :deep(.module-card) { width: 100%; }

.disabled-modules-bar {
  margin-top: 18px;
  border: 1px dashed var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
  overflow: hidden;
}
.disabled-modules-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 11px 16px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: color .15s ease, background-color .15s ease;

  &:hover {
    color: var(--text-primary);
    background: var(--surface-2, var(--el-fill-color-light));
  }
}
.disabled-modules-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;

  small {
    color: var(--text-secondary);
    opacity: .78;
    font-size: 12px;
  }
}
.disabled-modules-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--brand-color);

  .el-icon { transition: transform .18s ease; }
  .rotated { transform: rotate(180deg); }
}
.disabled-modules-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
  padding: 0 14px 14px;
}
.disabled-module-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
}
.disabled-chip-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-secondary);
  font-size: 16px;
}
.disabled-chip-copy {
  min-width: 0;
  flex: 1;

  strong {
    display: block;
    font-size: 13px;
    color: var(--text-primary);
  }

  span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    color: var(--text-secondary);
  }
}

@media (max-width: 780px) {
  .dashboard-page { padding: 15px; }
  .page-heading { align-items: flex-start; }
  .summary-band--compact { margin-left: 0; width: 100%; flex-wrap: wrap; }
  .summary-band:not(.summary-band--compact) { grid-template-columns: 1fr; }
  .summary-band:not(.summary-band--compact) > button { border-right: 0; border-bottom: 1px solid var(--border-base); }
  .summary-band:not(.summary-band--compact) > button:last-child { border-bottom: 0; }
}
@media (max-width: 500px) {
  .health-panel header { align-items: flex-start; padding-top: 10px; padding-bottom: 10px; }
}
</style>
