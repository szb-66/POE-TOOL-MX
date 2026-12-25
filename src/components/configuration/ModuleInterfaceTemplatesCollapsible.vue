<template>
  <div class="module-template-collapsible" :class="{ 'is-bordered': bordered }">
    <el-collapse v-model="activePanels" class="module-template-collapsible__collapse">
      <el-collapse-item name="templates">
        <template #title>
          <div class="module-template-collapsible__header">
            <span class="module-template-collapsible__title">{{ title }}</span>
            <div class="module-template-collapsible__badges">
              <el-tag
                v-for="item in statusItems"
                :key="item.type"
                size="small"
                :type="item.configured ? 'success' : 'warning'"
                effect="plain"
              >
                {{ item.shortLabel }} {{ item.configured ? '已校准' : '未校准' }}
              </el-tag>
            </div>
          </div>
        </template>

        <div class="module-template-collapsible__body">
          <p v-if="description" class="module-template-collapsible__desc">{{ description }}</p>
          <div
            class="module-template-collapsible__grid"
            :class="{ 'is-two-columns': columns === 2 && definitions.length > 1 }"
          >
            <TemplateCaptureConfigurationField
              v-for="definition in definitions"
              :key="definition.type"
              :type="definition.type"
              :region-key="definition.regionKey"
              :label="definition.label"
              show-guide
              :show-reset="showReset"
              @configured="$emit('configured', definition.type)"
              @cleared="$emit('cleared', definition.type)"
            />
          </div>
        </div>
      </el-collapse-item>
    </el-collapse>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import TemplateCaptureConfigurationField from './TemplateCaptureConfigurationField.vue'
import {
  INTERFACE_TEMPLATE_BY_TYPE,
  isInterfaceTemplateConfigured
} from '../../../shared/interfaceDetectionCatalog.js'

const props = defineProps({
  templateTypes: {
    type: Array,
    required: true
  },
  title: {
    type: String,
    default: '界面识别模板'
  },
  description: {
    type: String,
    default: ''
  },
  columns: {
    type: Number,
    default: 2
  },
  bordered: {
    type: Boolean,
    default: true
  },
  showReset: {
    type: Boolean,
    default: true
  }
})

defineEmits(['configured', 'cleared'])

const interfaceStore = useInterfaceDetectionStore()

const definitions = computed(() =>
  props.templateTypes
    .map(type => INTERFACE_TEMPLATE_BY_TYPE[type])
    .filter(Boolean)
)

const statusItems = computed(() =>
  definitions.value.map(def => ({
    type: def.type,
    shortLabel: def.shortLabel || def.label,
    configured: isInterfaceTemplateConfigured(interfaceStore.templates, def.type)
  }))
)

const allConfigured = computed(() =>
  statusItems.value.length > 0 && statusItems.value.every(item => item.configured)
)

const activePanels = ref(allConfigured.value ? [] : ['templates'])

watch(allConfigured, (ready) => {
  if (!ready && !activePanels.value.includes('templates')) {
    activePanels.value = ['templates']
  }
})
</script>

<style scoped lang="less">
.module-template-collapsible {
  min-width: 0;

  &.is-bordered {
    margin-bottom: var(--spacing-lg);
    border: 1px solid var(--border-base);
    border-radius: 8px;
    background: var(--surface-1, var(--bg-primary));
    overflow: hidden;
  }

  &:not(.is-bordered) {
    border: 1px solid var(--border-base);
    border-radius: 8px;
    background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 38%, var(--surface-1, var(--bg-primary)));
    overflow: hidden;
  }
}

.module-template-collapsible__collapse {
  border: 0;

  :deep(.el-collapse-item__header) {
    height: auto;
    min-height: 44px;
    padding: 8px 14px;
    background: transparent;
    border-bottom: 0;
    line-height: 1.4;
  }

  :deep(.el-collapse-item__wrap) {
    background: transparent;
    border-bottom: 0;
  }

  :deep(.el-collapse-item__content) {
    padding: 0 14px 14px;
  }
}

.module-template-collapsible__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  flex: 1 1 auto;
  min-width: 0;
  padding-right: 8px;
}

.module-template-collapsible__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.module-template-collapsible__badges {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.module-template-collapsible__body {
  display: grid;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-base);
}

.module-template-collapsible__desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.module-template-collapsible__grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;

  &.is-two-columns {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .module-template-collapsible__grid.is-two-columns {
    grid-template-columns: 1fr;
  }
}
</style>
