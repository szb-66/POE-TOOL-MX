<template>
  <PresetBar
    v-model="currentId"
    class="regex-preset-selector"
    :presets="presets"
    select-width="180px"
    :show-delete="currentId !== 'default'"
    @create="addPreset"
    @rename="renamePreset"
    @delete="deletePreset"
  >
    <template #extra>
      <el-button plain @click="importBuiltinPresets">
        导入推荐预设
      </el-button>
    </template>
  </PresetBar>
</template>

<script setup>
import { computed } from 'vue'
import PresetBar from '@/components/common/PresetBar.vue'
import { useRegexPresetStore } from './regexPresetStore.js'
import { recordFeatureUsage } from '../../utils/featureUsage.js'

const props = defineProps({ kind: { type: String, required: true, validator: value => ['vendor', 'map', 'beast'].includes(value) } })
const store = useRegexPresetStore()
const isMap = computed(() => props.kind === 'map')
const presets = computed(() => props.kind === 'beast' ? store.beastRegexPresets : isMap.value ? store.mapRegexPresets : store.vendorPresets)
const current = computed(() => props.kind === 'beast' ? store.currentBeastRegexPreset : isMap.value ? store.currentMapRegexPreset : store.currentVendorPreset)
const currentId = computed({
  get: () => props.kind === 'beast' ? store.currentBeastRegexPresetId : isMap.value ? store.currentMapRegexPresetId : store.currentVendorPresetId,
  set: value => store.switchTo(props.kind, value)
})

function addPreset() {
  ElMessageBox.prompt('请输入预设名称', '新建正则预设', { confirmButtonText: '确定', cancelButtonText: '取消', inputPattern: /\S+/, inputErrorMessage: '预设名称不能为空' })
    .then(({ value }) => {
      store.add(props.kind, value.trim())
      recordFeatureUsage('regex_generator', { throttleMs: 10_000 })
    }).catch(() => {})
}

function renamePreset() {
  ElMessageBox.prompt('请输入新的预设名称', '重命名正则预设', { confirmButtonText: '确定', cancelButtonText: '取消', inputValue: current.value.name, inputPattern: /\S+/, inputErrorMessage: '预设名称不能为空' })
    .then(({ value }) => {
      store.update(props.kind, { name: value.trim() })
      recordFeatureUsage('regex_generator', { throttleMs: 10_000 })
    }).catch(() => {})
}

function deletePreset() {
  ElMessageBox.confirm(`确定删除预设“${current.value.name}”吗？`, '删除正则预设', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' })
    .then(() => store.remove(props.kind, currentId.value)).catch(() => {})
}

function importBuiltinPresets() {
  const result = store.importBuiltinPresets(props.kind)
  if (result.addedCount > 0) {
    ElMessage.success(`已导入 ${result.addedCount} 套 3.30 推荐正则预设：${result.added.map(p => p.name).join('、')}`)
  } else {
    ElMessage.info('当前已包含全部内置推荐预设')
  }
}
</script>
