<template>
  <div class="preset-bar" :class="{ 'preset-bar--compact': compact }">
    <slot name="prefix" />
    <el-select
      :model-value="modelValue"
      :size="size"
      :disabled="disabled"
      :placeholder="placeholder"
      class="preset-bar__select"
      :style="selectStyle"
      @update:model-value="handleSelect"
    >
      <el-option
        v-for="preset in presets"
        :key="preset.id"
        :label="preset.name"
        :value="preset.id"
      />
    </el-select>

    <el-button
      :size="size"
      :type="compact ? 'default' : 'primary'"
      :plain="!compact"
      :circle="compact"
      :icon="Plus"
      :disabled="disabled"
      :title="createTitle || createLabel"
      :aria-label="createTitle || createLabel"
      @click="emit('create')"
    >
      <template v-if="!compact">{{ createLabel }}</template>
    </el-button>

    <el-button
      v-if="showDuplicate"
      :size="size"
      :circle="compact"
      :icon="CopyDocument"
      :disabled="disabled || !canDuplicate"
      :title="duplicateTitle"
      :aria-label="duplicateTitle"
      @click="emit('duplicate')"
    >
      <template v-if="!compact">复制</template>
    </el-button>

    <el-button
      :size="size"
      :circle="compact"
      :icon="Edit"
      :disabled="disabled || !canRename"
      :title="renameTitle"
      :aria-label="renameTitle"
      @click="emit('rename')"
    >
      <template v-if="!compact">重命名</template>
    </el-button>

    <el-button
      v-if="showDelete"
      :size="size"
      type="danger"
      :plain="!compact"
      :circle="compact"
      :icon="Delete"
      :disabled="disabled || !canDelete"
      :title="deleteTitle"
      :aria-label="deleteTitle"
      @click="emit('delete')"
    >
      <template v-if="!compact">删除</template>
    </el-button>

    <slot name="extra" />
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { CopyDocument, Delete, Edit, Plus } from '@element-plus/icons-vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  presets: { type: Array, default: () => [] },
  size: { type: String, default: 'default' },
  compact: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  placeholder: { type: String, default: '选择预设' },
  selectWidth: { type: String, default: '' },
  createLabel: { type: String, default: '新建' },
  createTitle: { type: String, default: '' },
  duplicateTitle: { type: String, default: '复制预设' },
  renameTitle: { type: String, default: '重命名预设' },
  deleteTitle: { type: String, default: '删除预设' },
  showDuplicate: { type: Boolean, default: false },
  showDelete: { type: Boolean, default: true },
  canDuplicate: { type: Boolean, default: true },
  canRename: { type: Boolean, default: true },
  canDelete: { type: Boolean, default: true }
})

const emit = defineEmits(['update:modelValue', 'change', 'create', 'duplicate', 'rename', 'delete'])

const selectStyle = computed(() => (props.selectWidth ? { width: props.selectWidth } : undefined))

function handleSelect(value) {
  emit('update:modelValue', value)
  emit('change', value)
}
</script>

<style scoped lang="less">
.preset-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;

  &__select {
    width: 190px;
    min-width: 0;
  }

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.preset-bar--compact {
  flex-wrap: nowrap;
  gap: 6px;

  .preset-bar__select {
    width: auto;
    flex: 1;
  }
}
</style>
