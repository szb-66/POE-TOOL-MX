<template>
  <div class="inventory-grid-configuration-field">
    <CalibrationVisualExample v-if="showGuide" guide-key="inventory.grid" />
    <div class="inventory-grid-configuration-field__controls">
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
        {{ configured ? '重新框选背包网格' : '手动框选背包网格' }}
      </el-button>
      <el-button
        v-if="configured"
        plain
        :loading="previewing"
        :disabled="disabled || loading || autoLocating"
        @click="$emit('preview')"
      >
        预览网格
      </el-button>
      <span class="summary" :class="{ 'summary--empty': !configured }">{{ summary }}</span>
    </div>
    <p v-if="!showGuide" class="inventory-grid-configuration-field__hint">
      仅框选右侧原生 12×5（60 格）背包外框，请勿框入国服左侧额外小背包或上方装备栏；窗口化移动游戏窗口后需重新框选。
    </p>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import CalibrationVisualExample from './CalibrationVisualExample.vue'

const props = defineProps({
  inventory: { type: Object, default: () => ({}) },
  loading: { type: Boolean, default: false },
  previewing: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  showGuide: { type: Boolean, default: false },
  showAutoLocate: { type: Boolean, default: false },
  autoLocating: { type: Boolean, default: false }
})

defineEmits(['pick', 'preview', 'auto-locate'])

const configured = computed(() => (
  (Number(props.inventory?.startPos?.x) !== 0 || Number(props.inventory?.startPos?.y) !== 0) &&
  Number(props.inventory?.slotSize?.w) > 0 && Number(props.inventory?.slotSize?.h) > 0
))

const summary = computed(() => configured.value
  ? `首格 (${props.inventory.startPos.x}, ${props.inventory.startPos.y}) · 单格 ${props.inventory.slotSize.w}×${props.inventory.slotSize.h}`
  : '尚未框选')
</script>

<style scoped lang="less">
.inventory-grid-configuration-field {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.inventory-grid-configuration-field__controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.inventory-grid-configuration-field__hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.summary {
  color: var(--text-secondary);
  font-size: 13px;
}

.summary--empty {
  color: var(--warning-color);
}
</style>
