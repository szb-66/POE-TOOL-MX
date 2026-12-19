<template>
  <div class="stash-grid-field-wrap">
    <CalibrationVisualExample v-if="showGuide && guideKey" :guide-key="guideKey" />
    <div class="stash-grid-field">
      <el-button
        v-if="showAutoLocate"
        type="primary"
        :loading="autoLocating"
        :disabled="disabled || loading"
        @click="$emit('auto-locate')"
      >
        按游戏窗口自动定位并预览
      </el-button>
      <el-button
        :type="showAutoLocate ? 'default' : 'primary'"
        :plain="showAutoLocate"
        :loading="loading"
        :disabled="disabled || autoLocating"
        @click="$emit('pick')"
      >
        {{ configured ? '重新框选' : '手动框选' }}{{ label }}
      </el-button>
      <el-button
        v-if="configured && showAutoLocate"
        plain
        :loading="previewing"
        :disabled="disabled || loading || autoLocating"
        @click="$emit('preview')"
      >
        预览网格
      </el-button>
      <el-tag :type="configured ? 'success' : 'info'">{{ configured ? '已校准' : '未校准' }}</el-tag>
      <span v-if="configured" class="stash-grid-field__summary">{{ summary }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import CalibrationVisualExample from './CalibrationVisualExample.vue'

const props = defineProps({
  label: { type: String, required: true },
  calibration: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  kind: { type: String, default: 'root' },
  showGuide: { type: Boolean, default: false },
  showAutoLocate: { type: Boolean, default: false },
  autoLocating: { type: Boolean, default: false },
  previewing: { type: Boolean, default: false }
})

defineEmits(['pick', 'auto-locate', 'preview'])
const guideKey = computed(() => props.kind === 'folder' ? 'stash-grid.folder' : 'stash-grid.root')
const configured = computed(() => Boolean(props.calibration))
const summary = computed(() => {
  const value = props.calibration || {}
  const width = value.width ?? (Number(value.right) - Number(value.left))
  const height = value.height ?? (Number(value.bottom) - Number(value.top))
  if (!(Number(width) > 0 && Number(height) > 0)) return '已保存校准区域'
  return `${Math.round(Number(width))} × ${Math.round(Number(height))}`
})
</script>

<style scoped>
.stash-grid-field-wrap { display: grid; gap: 10px; }
.stash-grid-field { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.stash-grid-field__summary { color: var(--text-secondary); font-size: 13px; }
</style>
