<template>
  <div class="specialized-panel">
    <div class="module-section control-section">
      <div class="form-row">
        <div class="form-item">
          <label class="form-label">预设</label>
          <PresetSelector :type="kind" />
        </div>
        <div class="form-item">
          <label class="form-label">首次识别</label>
          <el-checkbox v-model="checkInitialItem">开启</el-checkbox>
        </div>
      </div>
      <div class="form-row">
        <div class="form-item coordinate-item">
          <label class="form-label">被制作物品位置</label>
          <div class="coordinate-with-guide">
            <CoordinateConfigurationField :model-value="itemPosition" :loading="picking === 'item'" :disabled="Boolean(picking)" :pick-title="`抓取${title}被制作物品位置`" @update:model-value="updateItemPosition" @pick="pickCoordinate('item')" />
            <CalibrationVisualExample :guide-key="kind === 'harvest' ? 'harvest.item-position' : kind === 'essence' ? 'essence.item-position' : 'item.position'" variant="thumb" />
          </div>
        </div>
        <div v-if="kind === 'harvest'" class="form-item coordinate-item">
          <label class="form-label">工艺按钮位置</label>
          <div class="coordinate-with-guide">
            <CoordinateConfigurationField :model-value="actionPosition" :loading="picking === 'action'" :disabled="Boolean(picking)" pick-title="抓取花园工艺按钮位置" @update:model-value="updateActionPosition" @pick="pickCoordinate('action')" />
            <CalibrationVisualExample guide-key="harvest.craft-button" variant="thumb" />
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">词缀参考</label>
          <a :href="`https://poedb.tw/${currentServer.id === 'international' ? 'us' : 'cn'}/Modifiers`" target="_blank" rel="noopener noreferrer"><el-button type="primary" plain>{{ currentServer.id === 'international' ? '国际服' : '国服' }}编年史</el-button></a>
        </div>
        <div class="form-item">
          <label class="form-label">操作</label>
          <el-button type="primary" :loading="starting" :disabled="starting || scriptStore.isRunning || !canUseGameInput('items')" @click="handleStart">{{ isRunning ? '运行中' : '启动' }}</el-button>
        </div>
        <div class="form-item">
          <label class="form-label">启动快捷键</label>
          <KeyCaptureInput :model-value="settingsStore.globalShortcuts.itemStart" class="shortcut-input" @change="saveShortcut" />
        </div>
      </div>
    </div>
    <div class="module-section">
      <div v-if="kind === 'essence'" class="preset-coordinate-row">
        <div class="form-item coordinate-item compact-coordinate">
          <label class="form-label">目标使用精华位置</label>
          <div class="coordinate-with-guide">
            <CoordinateConfigurationField :model-value="actionPosition" :loading="picking === 'action'" :disabled="Boolean(picking)" pick-title="抓取目标精华位置" @update:model-value="updateActionPosition" @pick="pickCoordinate('action')" />
            <CalibrationVisualExample guide-key="essence.position" variant="thumb" />
          </div>
        </div>
      </div>
      <AffixGoalEditor :model-value="preset.affixGroups" @update:model-value="updateAffixGroups" />
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { electronApi } from '@/api/electron'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import PresetSelector from '@/components/common/PresetSelector.vue'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { usePresetStore } from '@/stores/preset'
import { useScriptStore } from '@/stores/script'
import { commitGlobalShortcut, startCrafting } from '@/utils/scriptService'
import { currentServer, canUseGameInput } from '@/utils/serverContext.js'
import AffixGoalEditor from './AffixGoalEditor.vue'

const props = defineProps({ kind: { type: String, required: true, validator: value => ['essence', 'harvest'].includes(value) } })
const presetStore = usePresetStore()
const settingsStore = useSettingsStore()
const scriptStore = useScriptStore()
const picking = ref('')
const starting = ref(false)
const title = computed(() => props.kind === 'essence' ? '精华' : '花园工艺')
const preset = computed(() => props.kind === 'essence' ? presetStore.currentEssencePreset : presetStore.currentHarvestPreset)
const itemPosition = computed(() => props.kind === 'essence' ? settingsStore.essenceItemPosition : settingsStore.harvestItemPosition)
const actionPosition = computed(() => props.kind === 'essence' ? preset.value.essencePosition : settingsStore.harvestCraftButtonPosition)
const checkInitialItem = computed({
  get: () => presetStore.craftingInitialChecks[props.kind],
  set: value => presetStore.updateCraftingInitialCheck(props.kind, value)
})
const isRunning = computed(() => scriptStore.isRunning && scriptStore.mode === 'items' && scriptStore.craftingKind === props.kind)

function updateItemPosition(point) {
  if (props.kind === 'essence') settingsStore.updateEssenceItemPosition(point)
  else settingsStore.updateHarvestItemPosition(point)
}
function updateActionPosition(point) {
  if (props.kind === 'essence') presetStore.updateCurrentEssencePreset({ essencePosition: point })
  else settingsStore.updateHarvestCraftButtonPosition(point)
}
function updateAffixGroups(affixGroups) {
  if (props.kind === 'essence') presetStore.updateCurrentEssencePreset({ affixGroups })
  else presetStore.updateCurrentHarvestPreset({ affixGroups })
}
async function pickCoordinate(target) {
  if (picking.value) return
  picking.value = target
  try {
    // PoE 1 园艺工艺台整体贴左缘展开，中间装备槽与工艺按钮落在 ~730·s > 680·s，必须显式左锚定；
    // 精华仓底部中央装备槽亦固定在左侧仓库面板内，目标精华保留 auto 以同时兼容精华仓与背包。
    const anchorHint = props.kind === 'harvest' || target === 'item' ? 'left' : 'auto'
    const result = await electronApi.window.pickScreenCoordinate({ anchorHint })
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = result.relative
      ? { x: result.x, y: result.y, relative: result.relative }
      : { x: result.x, y: result.y }
    if (target === 'item') updateItemPosition(point); else updateActionPosition(point)
    ElMessage.success(`已选取坐标 (${point.x}, ${point.y})`)
  } catch (error) { ElMessage.error(error?.message || '坐标选取失败') } finally { picking.value = '' }
}
async function saveShortcut(value) {
  try { await commitGlobalShortcut('itemStart', value) } catch (error) { ElMessage.error(error.message) }
}
async function handleStart() {
  if (starting.value || scriptStore.isRunning) return
  presetStore.setItemCraftingKind(props.kind)
  starting.value = true
  try { await startCrafting({ craftingKind: props.kind }) } finally { starting.value = false }
}
</script>

<style scoped lang="less">
.form-row + .form-row { margin-top: 10px; }
.module-section { margin-bottom: var(--spacing-md); padding: 14px 16px; border: 1px solid var(--border-base); border-radius: 8px; background: var(--bg-primary); }
.form-row { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 10px 12px; }
.form-item { display: flex; flex-direction: column; gap: var(--spacing-xs); }
.form-label { color: var(--text-regular); font-size: var(--font-size-sm); font-weight: 500; }
.preset-coordinate-row { display: flex; align-items: center; margin-bottom: var(--spacing-md); padding-bottom: var(--spacing-md); border-bottom: 1px solid var(--border-lighter); }
.compact-coordinate { flex-direction: row; align-items: center; gap: var(--spacing-sm); }
.compact-coordinate .form-label { flex: 0 0 auto; white-space: nowrap; }
.coordinate-with-guide { display: inline-flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
.compact-coordinate .coordinate-with-guide { align-items: center; }
.shortcut-input { width: 130px; }
a { display: inline-flex; text-decoration: none; }
</style>
