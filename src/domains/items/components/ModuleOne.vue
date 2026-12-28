<template>
  <div class="module-one">
    <div class="module-content">
      <div class="form-row">
        <div class="form-item">
          <label class="form-label">预设</label>
          <PresetSelector type="item" />
        </div>
        <div class="form-item initial-check-item">
          <label class="form-label">首次识别</label>
          <el-checkbox v-model="checkInitialItem">开启</el-checkbox>
        </div>
      </div>
      <div class="form-row">
        <div class="form-item item-position-item">
          <label class="form-label">被制作物品位置</label>
          <div class="coordinate-with-guide">
            <CoordinateConfigurationField
              :model-value="itemPosition"
              :loading="itemPositionPicking"
              :disabled="itemPositionPicking || batchEnabled"
              pick-title="抓取被制作物品位置"
              @update:model-value="updateItemPosition"
              @pick="pickItemPosition"
            />
            <CalibrationVisualExample guide-key="item.position" variant="thumb" />
          </div>
        </div>
        <div class="form-item">
          <label class="form-label">词缀参考</label>
          <a :href="`https://poedb.tw/${currentServer.id === 'international' ? 'us' : 'cn'}/Modifiers`" target="_blank" rel="noopener noreferrer" class="poedb-link">
            <el-button type="primary" plain>{{ currentServer.id === 'international' ? '国际服' : '国服' }}编年史</el-button>
          </a>
        </div>
        <div class="form-item">
          <label class="form-label">操作</label>
          <el-button
            type="primary"
            :loading="starting"
            :disabled="starting || scriptStore.isRunning || !canUseGameInput('items')"
            @click="handleStart"
          >
            {{ isCurrentModeRunning ? '运行中' : '启动' }}
          </el-button>
        </div>
        <div class="form-item">
          <label class="form-label">启动快捷键</label>
          <KeyCaptureInput :model-value="form.itemStart" class="form-input" @change="handleSave" />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { usePresetStore } from '../../../stores/preset'
import { useSettingsStore } from '../../settings/settingsStore'
import { useScriptStore } from '../../../stores/script'
import PresetSelector from '../../../components/common/PresetSelector.vue'
import KeyCaptureInput from '../../../components/common/KeyCaptureInput.vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import { electronApi } from '@/api/electron'
import { commitGlobalShortcut, startCrafting } from '../../../utils/scriptService'
import { currentServer, canUseGameInput } from '@/utils/serverContext.js'

const presetStore = usePresetStore()
const settingsStore = useSettingsStore()
const scriptStore = useScriptStore()
const starting = ref(false)
const itemPosition = ref({ ...settingsStore.itemPosition })
const itemPositionPicking = ref(false)
const isCurrentModeRunning = computed(() => scriptStore.isRunning && scriptStore.mode === 'items')
const batchEnabled = computed(() => Boolean(presetStore.currentItemPreset.batchCrafting?.enabled))
const checkInitialItem = computed({
  get: () => presetStore.craftingInitialChecks.general,
  set: value => presetStore.updateCraftingInitialCheck('general', value)
})

const form = ref({
  itemStart: settingsStore.globalShortcuts.itemStart
})

// 监听设置变化，同步到form
watch(() => settingsStore.globalShortcuts.itemStart, (val) => {
  form.value.itemStart = val
})

watch(() => settingsStore.itemPosition, (value) => {
  itemPosition.value = { ...value }
}, { deep: true })

function updateItemPosition(point) {
  const next = point?.relative
    ? { x: point.x, y: point.y, relative: point.relative }
    : { x: point.x, y: point.y }
  itemPosition.value = next
  settingsStore.updateItemPosition(next)
}

async function pickItemPosition() {
  if (itemPositionPicking.value) return

  itemPositionPicking.value = true
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')

    const point = result.relative
      ? { x: result.x, y: result.y, relative: result.relative }
      : { x: result.x, y: result.y }
    updateItemPosition(point)
    ElMessage.success(`已选取坐标 (${point.x}, ${point.y})`)
  } catch (error) {
    ElMessage.error(error?.message || '坐标选取失败')
  } finally {
    itemPositionPicking.value = false
  }
}

async function handleSave(value) {
  try {
    await commitGlobalShortcut('itemStart', value)
  } catch (error) {
    form.value.itemStart = settingsStore.globalShortcuts.itemStart
    ElMessage.error(error.message)
  }
}

async function handleStart() {
  if (starting.value || scriptStore.isRunning) return
  starting.value = true
  try {
    presetStore.setItemCraftingKind('general')
    await startCrafting({ craftingKind: 'general' })
  } finally {
    starting.value = false
  }
}
</script>

<style scoped lang="less">
.form-row + .form-row { margin-top: 10px; }
.module-one {
  width: 100%;

  .module-content {
    // padding-top: var(--spacing-sm);

    .form-row {
      display: flex;
      gap: 10px 12px;
      align-items: flex-start;
      flex-wrap: wrap;

      .form-item {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);

        .form-label {
          font-size: var(--font-size-sm);
          color: var(--text-regular);
          font-weight: 500;
        }

        .form-input {
          width: 130px;
        }

        .poedb-link {
          display: inline-flex;
          text-decoration: none;
        }

        .coordinate-with-guide {
          display: inline-flex;
          align-items: flex-start;
          gap: 10px;
          flex-wrap: wrap;
        }

      }
    }
  }
}
</style>

