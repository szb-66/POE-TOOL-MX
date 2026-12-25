<template>
  <div class="interface-detection-settings">
    <div class="section-header section-header--between">
      <h3 class="section-title">游戏界面检测</h3>
      <el-button
        size="small"
        plain
        type="danger"
        title="仅重置通用界面识别模板，保留仓库网格校准、匹配阈值与禁忌圣所标题"
        :loading="resettingAll"
        :disabled="configuredTemplateCount === 0"
        @click="handleResetAllTemplates"
      >
        重置通用模板
      </el-button>
    </div>

    <el-card class="section-card">
      <p class="unified-summary">
        统一管理全应用所有界面识别模板；此处与各功能模块内设置共用同一份配置并实时双向同步。
      </p>

      <el-form label-width="112px" label-position="left" class="detection-form">
        <el-form-item label="显示检测区域">
          <el-switch v-model="showDebugOverlay" active-text="显示" inactive-text="隐藏" />
        </el-form-item>
        <el-form-item label="匹配阈值">
          <el-slider
            :model-value="store.matchThreshold"
            :min="0.1"
            :max="1"
            :step="0.05"
            show-input
            @change="store.setMatchThreshold"
          />
        </el-form-item>
      </el-form>

      <div class="detection-groups">
        <section
          v-for="group in activeGroups"
          :key="group.id"
          class="detection-group"
          :data-detection-group="group.id"
        >
          <div class="detection-group__header">
            <div class="detection-group__heading">
              <div class="detection-group__title-row">
                <strong class="detection-group__title">{{ group.title }}</strong>
                <el-tag size="small" :type="groupStatus(group).type" effect="plain">
                  {{ groupStatus(group).text }}
                </el-tag>
              </div>
              <p class="detection-group__desc">{{ group.description }}</p>
            </div>
            <el-button
              v-if="group.route"
              size="small"
              text
              type="primary"
              @click="goToRoute(group.route)"
            >
              {{ group.routeLabel || '前往模块' }}
            </el-button>
          </div>

          <!-- 模式切换型模块：魔物园 / 浮士德 -->
          <template v-if="group.modeStore">
            <div class="mode-switch-row">
              <span class="mode-switch-row__label">识别方式</span>
              <el-radio-group
                :model-value="modeForGroup(group.modeStore)"
                size="small"
                :disabled="isModeSwitchDisabled(group.modeStore)"
                @change="value => handleModeChange(group.modeStore, value)"
              >
                <el-radio-button value="default">
                  {{ primaryTemplateForGroup(group)?.builtinModeLabel || '默认推荐（免框选）' }}
                </el-radio-button>
                <el-radio-button value="custom">自定义框选</el-radio-button>
              </el-radio-group>
            </div>

            <div
              v-if="modeForGroup(group.modeStore) === 'default'"
              class="builtin-mode-box"
            >
              <div class="builtin-mode-box__body">
                <span class="builtin-mode-box__badge">已启用内置默认识别</span>
                <p class="builtin-mode-box__text">
                  {{ primaryTemplateForGroup(group)?.builtinDescription }}
                </p>
              </div>
              <CalibrationVisualExample
                v-if="primaryTemplateForGroup(group)?.guideKey"
                :guide-key="primaryTemplateForGroup(group).guideKey"
                variant="thumb"
              />
            </div>

            <div v-else class="template-grid template-grid--single">
              <TemplateCaptureConfigurationField
                v-for="definition in templatesForGroup(group)"
                :key="definition.type"
                :type="definition.type"
                :region-key="definition.regionKey"
                :label="definition.label"
                show-guide
                show-reset
                @configured="handleTemplateConfigured(group.modeStore)"
              />
            </div>
          </template>

          <!-- 禁忌圣所公共标题（InterfaceTitleRegistry） -->
          <template v-else-if="group.id === 'sanctum'">
            <div v-if="!sanctumEnabled" class="sanctum-disabled-hint">
              <span>圣所模块当前未启用，可查看已保存状态；如需重新框选或重置，请先前往圣所开启模块。</span>
              <el-button size="small" plain @click="goToRoute('/sanctum?tab=calibration')">打开圣所</el-button>
            </div>
            <div class="template-grid">
              <div
                v-for="item in sanctumTitles"
                :key="item.key"
                class="sanctum-title-field"
                :class="{ 'is-unconfigured': !sanctumCapture(item.key) }"
              >
                <div class="sanctum-title-field__top">
                  <div class="sanctum-title-field__main">
                    <div class="sanctum-title-field__header">
                      <div class="sanctum-title-field__title-group">
                        <strong>{{ item.label }}</strong>
                        <el-tag :type="sanctumCapture(item.key) ? 'success' : 'warning'" size="small">
                          {{ sanctumCapture(item.key) ? '已校准' : '未校准' }}
                        </el-tag>
                      </div>
                      <div class="sanctum-title-field__actions">
                        <el-button
                          type="primary"
                          size="small"
                          :loading="sanctumPendingKey === item.key"
                          :disabled="!sanctumEditable || Boolean(sanctumPendingKey)"
                          @click="handleSanctumCapture(item.key)"
                        >
                          {{ sanctumCapture(item.key) ? '手动重新框选' : '手动框选' }}
                        </el-button>
                        <el-button
                          v-if="sanctumCapture(item.key)"
                          text
                          type="danger"
                          size="small"
                          :disabled="!sanctumEditable || Boolean(sanctumPendingKey)"
                          @click="handleSanctumClear(item.key)"
                        >
                          重置
                        </el-button>
                      </div>
                    </div>
                    <p class="sanctum-title-field__hint">{{ item.hint }}</p>
                    <p v-if="sanctumIssue(item.key)" class="sanctum-title-field__issue" role="alert">
                      {{ sanctumIssue(item.key) }}
                    </p>
                  </div>
                  <CalibrationVisualExample :guide-key="item.guideKey" variant="thumb" />
                </div>

                <div v-if="sanctumCapture(item.key)" class="sanctum-title-field__preview">
                  <img
                    :src="`data:image/png;base64,${sanctumCapture(item.key).png}`"
                    :alt="`${item.label}预览`"
                  />
                  <small>
                    {{ sanctumCapture(item.key).environment?.width }} × {{ sanctumCapture(item.key).environment?.height }}
                    · DPI {{ sanctumCapture(item.key).environment?.dpi }}
                  </small>
                </div>
                <div v-else class="sanctum-title-field__empty">
                  <span>尚未配置模板，点击上方框选或在「圣所 → 识别校准」中配置</span>
                </div>
              </div>
            </div>
          </template>

          <!-- 常规共享模板组：存取与配方 / 君锋镇 -->
          <div
            v-else
            class="template-grid"
            :class="{ 'template-grid--single': templatesForGroup(group).length === 1 }"
          >
            <TemplateCaptureConfigurationField
              v-for="definition in templatesForGroup(group)"
              :key="definition.type"
              :type="definition.type"
              :region-key="definition.regionKey"
              :label="definition.label"
              show-guide
              show-reset
            />
          </div>
        </section>

        <!-- 过期赛季归档模板（默认折叠，不干扰当前赛季常用配置） -->
        <el-collapse
          v-if="archivedGroups.length"
          v-model="archivedPanels"
          class="archived-groups-collapse"
        >
          <el-collapse-item
            v-for="group in archivedGroups"
            :key="group.id"
            :name="group.id"
            :data-detection-group="group.id"
          >
            <template #title>
              <div class="archived-groups-collapse__title">
                <strong>{{ group.title }}</strong>
                <el-tag size="small" :type="groupStatus(group).type" effect="plain">
                  {{ groupStatus(group).text }}
                </el-tag>
              </div>
            </template>
            <div class="archived-group-body">
              <div class="archived-group-body__head">
                <p class="detection-group__desc">{{ group.description }}</p>
                <el-button
                  v-if="group.route"
                  size="small"
                  text
                  type="primary"
                  @click="goToRoute(group.route)"
                >
                  {{ group.routeLabel || '前往模块' }}
                </el-button>
              </div>
              <div class="template-grid template-grid--single">
                <TemplateCaptureConfigurationField
                  v-for="definition in templatesForGroup(group)"
                  :key="definition.type"
                  :type="definition.type"
                  :region-key="definition.regionKey"
                  :label="definition.label"
                  show-guide
                  show-reset
                />
              </div>
            </div>
          </el-collapse-item>
        </el-collapse>
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { useBestiaryStore } from '@/stores/bestiary'
import { useFaustusStore } from '@/domains/faustus/faustusStore'
import { useSanctumStore } from '@/domains/sanctum/sanctumStore'
import {
  collectRunningModulesForModeSwitch,
  collectRunningModulesForTemplates,
  formatRunningModulesBlockMessage,
  resetInterfaceTemplatesAndReconcile
} from '@/utils/interfaceDetectionReconcile.js'
import TemplateCaptureConfigurationField from '@/components/configuration/TemplateCaptureConfigurationField.vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import {
  INTERFACE_DETECTION_SETTINGS_GROUPS,
  INTERFACE_TEMPLATE_BY_TYPE,
  INTERFACE_TEMPLATE_DEFINITIONS,
  INTERFACE_TEMPLATE_TYPES,
  SANCTUM_PUBLIC_TITLE_DEFINITIONS,
  isInterfaceTemplateConfigured
} from '../../../shared/interfaceDetectionCatalog.js'

const props = defineProps({
  active: { type: Boolean, default: true }
})

const router = useRouter()
const store = useInterfaceDetectionStore()
const bestiaryStore = useBestiaryStore()
const faustusStore = useFaustusStore()
const sanctumStore = useSanctumStore()

const showDebugOverlay = ref(false)
const resettingAll = ref(false)
const archivedPanels = ref([])
const sanctumPendingKey = ref('')

const puzzleAvailable = computed(() => currentServer.capabilities?.puzzle?.available !== false)
const activeGroups = computed(() =>
  INTERFACE_DETECTION_SETTINGS_GROUPS.filter(group => !group.archived)
)
const archivedGroups = computed(() =>
  INTERFACE_DETECTION_SETTINGS_GROUPS.filter(group => {
    if (!group.archived) return false
    if (group.id === 'legacy-season' && !puzzleAvailable.value) return false
    return true
  })
)
const visibleTemplateDefinitions = computed(() =>
  INTERFACE_TEMPLATE_DEFINITIONS.filter(def => !def.archived || puzzleAvailable.value)
)
const sanctumTitles = SANCTUM_PUBLIC_TITLE_DEFINITIONS
const sanctumEnabled = computed(() => Boolean(sanctumStore.state?.enabled))
const sanctumEditable = computed(() => sanctumEnabled.value && !sanctumStore.busy && !sanctumStore.readOnly)

const configuredTemplateCount = computed(() =>
  visibleTemplateDefinitions.value.filter(def => isInterfaceTemplateConfigured(store.templates, def.type)).length
)

function isModeSwitchDisabled(modeStore) {
  return collectRunningModulesForModeSwitch(modeStore).length > 0
}

function templatesForGroup(group) {
  return (group.templateTypes || [])
    .map(type => INTERFACE_TEMPLATE_BY_TYPE[type])
    .filter(Boolean)
}

function primaryTemplateForGroup(group) {
  return templatesForGroup(group)[0] || null
}

function modeForGroup(modeStore) {
  if (modeStore === 'bestiary') return bestiaryStore.settings.detectionMode
  if (modeStore === 'faustus') return faustusStore.overlaySettings.detectionMode
  return 'default'
}

function sanctumCapture(key) {
  return sanctumStore.state?.publicTitles?.templates?.[key] || null
}

function sanctumIssue(key) {
  return sanctumStore.state?.publicTitles?.issues?.[key] || ''
}

function groupStatus(group) {
  if (group.modeStore) {
    const mode = modeForGroup(group.modeStore)
    if (mode !== 'custom') return { type: 'success', text: '默认推荐就绪' }
    const def = primaryTemplateForGroup(group)
    const configured = def ? isInterfaceTemplateConfigured(store.templates, def.type) : false
    return configured
      ? { type: 'success', text: '自定义已校准' }
      : { type: 'warning', text: '自定义待框选' }
  }
  if (group.id === 'sanctum') {
    const total = sanctumTitles.length
    const ready = sanctumTitles.filter(item => Boolean(sanctumCapture(item.key))).length
    return {
      type: ready === total ? 'success' : ready > 0 ? 'warning' : 'info',
      text: `${ready} / ${total} 已校准`
    }
  }
  const defs = templatesForGroup(group)
  const ready = defs.filter(def => isInterfaceTemplateConfigured(store.templates, def.type)).length
  if (defs.length === 1) {
    return ready === 1
      ? { type: 'success', text: '已校准' }
      : { type: group.archived ? 'info' : 'warning', text: '未校准' }
  }
  return {
    type: ready === defs.length ? 'success' : 'warning',
    text: `${ready} / ${defs.length} 已校准`
  }
}

async function handleModeChange(modeStore, mode) {
  const runningModules = collectRunningModulesForModeSwitch(modeStore)
  if (runningModules.length) {
    ElMessage.warning(formatRunningModulesBlockMessage(runningModules, '切换界面识别方式'))
    return
  }
  try {
    if (modeStore === 'bestiary') {
      const result = await bestiaryStore.setDetectionMode(mode)
      if (result?.disabledForConfiguration) {
        ElMessage.warning(`${result.reason}（已自动暂停启用，完成配置后重新开启）`)
      }
      return
    }
    if (modeStore === 'faustus') {
      const result = await faustusStore.setOverlayDetectionMode(mode)
      if (result?.disabledForConfiguration) {
        ElMessage.warning(result.reason || '自定义识别模式尚未框选商人面板模板，已暂停悬浮按钮')
      }
    }
  } catch (error) {
    ElMessage.warning(error?.message || '切换识别模式失败')
  }
}

async function handleTemplateConfigured(modeStore) {
  try {
    if (modeStore === 'bestiary' && bestiaryStore.settings.enabled) {
      await bestiaryStore.sync()
    } else if (modeStore === 'faustus' && faustusStore.overlaySettings.enabled) {
      await faustusStore.syncRuntime()
    }
  } catch (error) {
    ElMessage.warning(error?.message || '同步界面识别模板失败')
  }
}

async function handleSanctumCapture(key) {
  if (sanctumStore.busy) {
    ElMessage.warning('圣所正在采集中，请先停止后再修改或重置标题模板')
    return
  }
  if (!sanctumEditable.value || sanctumPendingKey.value) return
  sanctumPendingKey.value = key
  try {
    await sanctumStore.action('captureCalibration', key)
  } catch (error) {
    ElMessage.error(error?.message || '框选圣所标题失败')
  } finally {
    sanctumPendingKey.value = ''
  }
}

async function handleSanctumClear(key) {
  if (sanctumStore.busy) {
    ElMessage.warning('圣所正在采集中，请先停止后再修改或重置标题模板')
    return
  }
  if (!sanctumEditable.value || sanctumPendingKey.value) return
  sanctumPendingKey.value = key
  try {
    await sanctumStore.action('clearLiveCalibration', key)
    ElMessage.success('已重置圣所标题模板')
  } catch (error) {
    ElMessage.error(error?.message || '重置圣所标题失败')
  } finally {
    sanctumPendingKey.value = ''
  }
}

async function handleResetAllTemplates() {
  if (resettingAll.value || configuredTemplateCount.value === 0) return
  const runningModules = collectRunningModulesForTemplates(INTERFACE_TEMPLATE_TYPES)
  if (runningModules.length) {
    ElMessage.warning(formatRunningModulesBlockMessage(runningModules, '重置全部通用模板'))
    return
  }
  try {
    await ElMessageBox.confirm(
      '确定要重置全部已框选的通用界面识别模板吗？仅清空模板图像与识别区域，会保留共享仓库网格校准、匹配阈值以及禁忌圣所公共标题；依赖这些模板且正在启用的模块将同步暂停。',
      '重置通用模板',
      { confirmButtonText: '确定重置', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  resettingAll.value = true
  try {
    const result = await resetInterfaceTemplatesAndReconcile()
    if (result?.blocked) {
      ElMessage.warning(result.reason || '当前有自动化任务正在运行，请先停止后再重置模板')
      return
    }
    if (result.disabledModules?.length) {
      ElMessage.warning(`已重置通用界面识别模板，并自动暂停依赖模块：${result.disabledModules.join('、')}`)
    } else {
      ElMessage.success('已重置通用界面识别模板（已保留仓库网格校准与匹配阈值）')
    }
  } catch (error) {
    ElMessage.error(error?.message || '重置模板失败')
  } finally {
    resettingAll.value = false
  }
}

function goToRoute(path) {
  void router.push(path)
}

function updateDebugOverlay() {
  if (!showDebugOverlay.value) return
  const rectangles = visibleTemplateDefinitions.value
    .filter(def => {
      const region = store.templates[def.regionKey]
      return Number(region?.right) > Number(region?.left) && Number(region?.bottom) > Number(region?.top)
    })
    .map(def => ({
      ...store.templates[def.regionKey],
      label: def.debugLabel,
      color: def.debugColor
    }))
  electronApi.window.updateDebugOverlay({ rectangles })
}

function syncSanctumState() {
  if (!globalThis.window?.electronAPI?.sanctum?.getState) return
  sanctumStore.ensureSubscribed()
  void sanctumStore.refresh().catch(() => {})
}

watch(showDebugOverlay, async (visible) => {
  if (visible) {
    await electronApi.window.openDebugOverlay()
    updateDebugOverlay()
  } else {
    await electronApi.window.closeDebugOverlay()
  }
})
watch(() => store.templates, updateDebugOverlay, { deep: true })
watch(() => props.active, (isActive) => {
  if (isActive) syncSanctumState()
})

onMounted(syncSanctumState)
onActivated(syncSanctumState)
onDeactivated(() => { if (showDebugOverlay.value) showDebugOverlay.value = false })
onUnmounted(() => { if (showDebugOverlay.value) electronApi.window.closeDebugOverlay() })
</script>

<style scoped lang="less">
.section-header {
  margin: 0 0 var(--spacing-sm) var(--spacing-xs);
}
.section-header--between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.section-title {
  margin: 0;
  font-size: var(--font-size-md);
  font-weight: 600;
}
.section-card {
  margin-bottom: var(--spacing-lg);
  box-shadow: none;
  border: 1px solid var(--border-base);
}
.unified-summary {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.detection-form {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 24px;
  align-items: center;
  padding-bottom: 12px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--border-base);

  :deep(.el-form-item) {
    margin-bottom: 0;
  }
}
.detection-groups {
  display: grid;
  gap: 14px;
}
.detection-group {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 28%, var(--surface-1, var(--bg-primary)));
}
.detection-group__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.detection-group__heading {
  min-width: 0;
  display: grid;
  gap: 4px;
}
.detection-group__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.detection-group__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.detection-group__desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.mode-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.mode-switch-row__label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}
.builtin-mode-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 82%, transparent);
}
.builtin-mode-box__body {
  min-width: 0;
  display: grid;
  gap: 4px;
}
.builtin-mode-box__badge {
  display: inline-block;
  width: fit-content;
  font-size: 11px;
  font-weight: 600;
  color: var(--success-color);
}
.builtin-mode-box__text {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;

  &.template-grid--single {
    grid-template-columns: 1fr;
  }
}
.sanctum-disabled-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 75%, transparent);
}
.sanctum-title-field {
  min-width: 0;
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 68%, var(--surface-1, var(--bg-primary)));

  &.is-unconfigured {
    border-left: 3px solid var(--warning-color, #e6a23c);
    background: color-mix(in srgb, var(--warning-color, #e6a23c) 6%, var(--surface-2, var(--bg-secondary)));
  }
}
.sanctum-title-field__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sanctum-title-field__main {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 6px;
}
.sanctum-title-field__header,
.sanctum-title-field__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}
.sanctum-title-field__actions .el-button + .el-button {
  margin-left: 0;
}
.sanctum-title-field__title-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
  color: var(--text-primary);
}
.sanctum-title-field__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.sanctum-title-field__issue {
  margin: 0;
  font-size: 12px;
  color: var(--danger-color);
}
.sanctum-title-field__preview {
  display: grid;
  justify-items: center;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 82%, transparent);

  img {
    display: block;
    max-width: 100%;
    height: 52px;
    object-fit: contain;
  }

  small {
    font-size: 11px;
    color: var(--text-secondary);
  }
}
.sanctum-title-field__empty {
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-1, var(--bg-primary)) 65%, transparent);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
.archived-groups-collapse {
  border: 1px solid var(--border-base);
  border-radius: 10px;
  overflow: hidden;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 20%, var(--surface-1, var(--bg-primary)));

  :deep(.el-collapse-item__header) {
    height: auto;
    min-height: 44px;
    padding: 8px 14px;
    background: transparent;
    border-bottom: 0;
  }

  :deep(.el-collapse-item__wrap) {
    background: transparent;
    border-bottom: 0;
  }

  :deep(.el-collapse-item__content) {
    padding: 0 14px 14px;
  }
}
.archived-groups-collapse__title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  color: var(--text-primary);
}
.archived-group-body {
  display: grid;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-base);
}
.archived-group-body__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

@media (max-width: 900px) {
  .detection-form,
  .template-grid {
    grid-template-columns: 1fr;
  }
}
</style>
