<template>
  <div>
    <el-dialog class="page-form-dialog" v-model="borderModDialogVisible" :title="borderModDialogTitle" width="min(620px, 94vw)" destroy-on-close>
      <el-form label-position="top">
        <el-form-item label="边缘词缀">
          <el-select
            v-model="selectedBorderModIndex"
            class="border-mod-select"
            filterable
            placeholder="输入关键词联想边缘词缀"
            popper-class="border-mod-select-popper"
          >
            <el-option
              v-for="option in borderModOptions"
              :key="option.index"
              :label="option.label"
              :value="option.index"
            >
              <div class="border-mod-option">
                <span v-for="line in option.mod.lines" :key="line">{{ line }}</span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>
      </el-form>
      <p class="border-mod-dialog-help">只能选择边缘词缀目录中的完整词缀；重新识别边缘词缀后，本次手工修改会被最新识别结果覆盖。</p>
      <template #footer>
        <el-button type="danger" plain :disabled="savingBorderMod || !activeBorderEdgeHasContent" @click="clearBorderMod">清空词缀</el-button>
        <el-button :disabled="savingBorderMod" @click="borderModDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingBorderMod" :disabled="selectedBorderModIndex === null" @click="saveBorderMod">确认</el-button>
      </template>
    </el-dialog>

    <PuzzleCalibrationWizard v-model="guidedVisibleModel" />

    <el-dialog class="page-form-dialog" v-model="calibrationDialogModel" title="海图本机校准素材管理" width="min(680px, 94vw)">
      <el-empty v-if="!calibrationSamples.length" description="尚未保存校准素材" :image-size="72" />
      <el-table v-else :data="calibrationSamples" max-height="420">
        <el-table-column label="图块" width="76">
          <template #default="scope"><img class="calibration-thumbnail" :src="scope.row.tileDataUrl" alt="海图校准图块"></template>
        </el-table-column>
        <el-table-column label="标签" width="130">
          <template #default="scope">{{ calibrationLabel(scope.row.labelMask) }}</template>
        </el-table-column>
        <el-table-column label="来源">
          <template #default="scope">第 {{ scope.row.page }} 页 · {{ scope.row.row + 1 }} 行 {{ scope.row.column + 1 }} 列</template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="scope"><el-button text type="danger" @click="removeCalibration(scope.row)">删除</el-button></template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button type="danger" plain :disabled="!calibrationSamples.length" @click="resetCalibration">重置全部</el-button>
        <el-button @click="calibrationDialogModel = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage, ElMessageBox } from 'element-plus'
import PuzzleCalibrationWizard from '../PuzzleCalibrationWizard.vue'
import { BORDER_CHART_MODS } from '../../../../shared/chartModsData.js'
import { usePuzzleStore } from '../../../stores/puzzle.js'
import { typeForMask } from '../solver.js'

const props = defineProps({
  typeOptions: { type: Array, required: true },
  guidedCalibrationVisible: { type: Boolean, default: false },
  calibrationDialogVisible: { type: Boolean, default: false }
})

const emit = defineEmits(['update:guidedCalibrationVisible', 'update:calibrationDialogVisible'])

const store = usePuzzleStore()
const {
  calibrationSamples,
  edges,
  probingBorder,
  analyzing,
  executing,
  resumeIndex
} = storeToRefs(store)

const guidedVisibleModel = computed({
  get: () => props.guidedCalibrationVisible,
  set: value => emit('update:guidedCalibrationVisible', value)
})

const calibrationDialogModel = computed({
  get: () => props.calibrationDialogVisible,
  set: value => emit('update:calibrationDialogVisible', value)
})

const borderModOptions = BORDER_CHART_MODS
  .map((mod, index) => ({ index, mod, label: Array.isArray(mod.lines) ? mod.lines.join('；') : '' }))
  .filter(option => option.label)

const borderModDialogVisible = ref(false)
const activeBorderExitId = ref('')
const selectedBorderModIndex = ref(null)
const savingBorderMod = ref(false)

const borderModEditingDisabled = computed(() => executing.value || analyzing.value || probingBorder.value || resumeIndex.value > 0)
const borderModDialogTitle = computed(() => activeBorderExitId.value ? `修改边缘词缀（${activeBorderExitId.value}）` : '修改边缘词缀')
const activeBorderEdgeHasContent = computed(() => {
  const edge = edges.value[activeBorderExitId.value]
  return Boolean(edge?.status === 'matched' || edge?.rawTexts?.some(line => String(line).trim()))
})

function openBorderModDialog(id) {
  if (borderModEditingDisabled.value) return
  activeBorderExitId.value = id
  const lines = edges.value[id]?.mod?.lines
  const selected = Array.isArray(lines)
    ? borderModOptions.find(option => JSON.stringify(option.mod.lines) === JSON.stringify(lines))
    : null
  selectedBorderModIndex.value = selected?.index ?? null
  borderModDialogVisible.value = true
}

async function saveBorderMod() {
  const option = borderModOptions.find(item => item.index === selectedBorderModIndex.value)
  if (!option) {
    ElMessage.error('请选择词缀目录中的有效边缘词缀')
    return
  }
  savingBorderMod.value = true
  try {
    const response = await store.updateBorderMod(activeBorderExitId.value, option.mod)
    if (!response?.success) return ElMessage.error(response?.error?.message || '边缘词缀修改失败')
    borderModDialogVisible.value = false
    ElMessage.success(`${activeBorderExitId.value} 边缘词缀已更新`)
  } finally {
    savingBorderMod.value = false
  }
}

async function clearBorderMod() {
  savingBorderMod.value = true
  try {
    const response = await store.updateBorderMod(activeBorderExitId.value, null)
    if (!response?.success) return ElMessage.error(response?.error?.message || '边缘词缀清空失败')
    borderModDialogVisible.value = false
    ElMessage.success(`${activeBorderExitId.value} 边缘词缀已清空`)
  } finally {
    savingBorderMod.value = false
  }
}

function calibrationLabel(mask) {
  const value = Number(mask) & 15
  if (!value) return '空格'
  const type = typeForMask(value)
  return `${props.typeOptions.find(option => option.value === type)?.label || type} · 掩码 ${value}`
}

async function removeCalibration(sample) {
  try {
    await store.removeCalibration(sample.id)
    ElMessage.success('校准素材已删除')
  } catch (caught) {
    ElMessage.error(caught?.message || '删除校准素材失败')
  }
}

async function resetCalibration() {
  try {
    await ElMessageBox.confirm('确定重置全部海图本机校准素材吗？', '重置确认', { type: 'warning' })
    await store.resetCalibration()
    ElMessage.success('海图本机校准素材已重置')
  } catch (caught) {
    if (caught !== 'cancel' && caught !== 'close') ElMessage.error(caught?.message || '重置校准素材失败')
  }
}

defineExpose({ openBorderModDialog })
</script>

<style scoped lang="less">
.calibration-thumbnail { display: block; width: 48px; height: 48px; object-fit: fill; border-radius: 4px; }
.border-mod-select { width: 100%; }
.border-mod-dialog-help { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
:global(.border-mod-select-popper .el-select-dropdown__item) { height: auto; min-height: 34px; padding-top: 6px; padding-bottom: 6px; line-height: 1.45; }
.border-mod-option { display: grid; white-space: normal; }
</style>
