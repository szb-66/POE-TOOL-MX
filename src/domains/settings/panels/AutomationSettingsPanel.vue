<template>
  <div class="settings-tab-panel settings-panel settings-panel--automation">
    <!-- 背包设置 -->
    <div class="settings-section-anchor" data-setting-section="inventory-grid">
      <div class="section-header">
        <h3 class="section-title">背包设置</h3>
      </div>
      <el-card class="section-card">
        <el-form :model="settingsStore.inventory" label-width="120px" label-position="left">
          <el-row class="app-grid" :gutter="16">
            <el-col :span="24">
              <el-form-item class="spaced-field">
                <template #label>
                  <span class="label-with-help">
                    背包网格
                    <el-tooltip content="仅框选右侧原生 12×5（60 格）背包外框，请勿包含国服左侧额外小背包或上方装备栏；自动换算首格中心、单格宽高与精确区域" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="背包网格说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </span>
                </template>
                <InventoryGridConfigurationField
                  :inventory="settingsStore.inventory"
                  :loading="bagGridPicking"
                  :previewing="bagGridPreviewing"
                  :auto-locating="bagGridAutoLocating"
                  show-guide
                  show-auto-locate
                  @pick="handlePickBagGrid"
                  @preview="handlePreviewBagGrid"
                  @commit-auto-locate="handleAutoLocateBagGrid"
                />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row class="app-grid" :gutter="16">
            <el-col :span="12">
              <el-form-item class="spaced-field">
                <template #label>
                  <span class="label-with-help">
                    连续空格判空
                    <el-tooltip content="扫描连续达到该数量的空格后，认为后续没有内容" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="连续空格判空说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </span>
                </template>
                <el-input-number
                  :model-value="settingsStore.inventory.emptySlotThreshold"
                  :min="EMPTY_SLOT_THRESHOLD.min"
                  :max="EMPTY_SLOT_THRESHOLD.max"
                  :step="1"
                  step-strictly
                  controls-position="right"
                  style="width: 180px"
                  @change="handleEmptySlotThresholdChange"
                />
              </el-form-item>
            </el-col>
          </el-row>
        </el-form>
      </el-card>
    </div>

    <!-- 物品坐标 -->
    <div class="settings-section-anchor" data-setting-section="item-positions">
      <div class="section-header">
        <h3 class="section-title">物品坐标</h3>
      </div>
      <el-card class="section-card">
        <div class="item-position-row">
          <el-form :model="settingsStore.itemPosition" label-width="120px" label-position="left" class="item-position-form">
            <el-form-item label="待制作装备">
              <div class="item-position-control">
                <CoordinateConfigurationField
                  :model-value="settingsStore.itemPosition"
                  :loading="coordinatePickingTarget === 'item:primary'"
                  :disabled="Boolean(coordinatePickingTarget) && coordinatePickingTarget !== 'item:primary'"
                  @update:model-value="updateItemPosition($event)"
                  @pick="handlePickItemCoordinate"
                />
                <span class="hint-text">单件做装时装备在通货页或背包里的位置；也可在做装页或引导弹窗中直接抓取。</span>
              </div>
            </el-form-item>
          </el-form>
          <CalibrationVisualExample guide-key="item.position" variant="thumb" />
        </div>
      </el-card>
    </div>

    <!-- 通货坐标 -->
    <div class="settings-section-anchor" data-setting-section="currency-positions">
      <div class="section-header">
        <h3 class="section-title">通货坐标</h3>
      </div>
      <el-card class="section-card">
        <el-form :model="settingsStore.currencyPositions" label-width="120px" label-position="left">
          <div class="currency-position-grid">
            <div v-for="(pos, key) in settingsStore.currencyPositions" :key="key" class="currency-position-item">
              <el-form-item :label="getCurrencyName(key)">
                <CoordinateConfigurationField
                  :model-value="pos"
                  :loading="coordinatePickingTarget === `currency:${key}`"
                  :disabled="Boolean(coordinatePickingTarget) && coordinatePickingTarget !== `currency:${key}`"
                  @update:model-value="updateCurrencyPosition(key, $event)"
                  @pick="handlePickCurrencyCoordinate(key)"
                />
              </el-form-item>
            </div>
          </div>
        </el-form>
        <CalibrationVisualExample guide-key="currency.alteration" variant="strip" class="section-guide section-guide--footer" />
      </el-card>
    </div>

    <!-- 操作延迟 -->
    <div class="settings-section-anchor" data-setting-section="timing">
      <div class="section-header">
        <h3 class="section-title">操作延迟</h3>
      </div>
      <el-card class="section-card">
        <el-form label-width="180px" label-position="left">
          <el-form-item class="spaced-field">
            <template #label>
              <span class="label-with-help">
                自动操作等待
                <el-tooltip :content="TIMING_FIELD_HELP.operationDelayMs" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" aria-label="自动操作等待说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <el-input-number
              :model-value="settingsStore.operationDelayMs"
              :step="10"
              controls-position="right"
              style="width: 240px"
              @change="handleOperationDelayChange"
            >
              <template #suffix>ms</template>
            </el-input-number>
            <div class="hint-text">所有游戏自动化移动鼠标后的真实悬停稳定时间</div>
          </el-form-item>
          <el-divider />
          <h4 class="section-title">物理输入时序</h4>
          <el-form-item
            v-for="field in PHYSICAL_TIMING_FIELDS"
            :key="field.key"
          >
            <template #label>
              <span class="label-with-help">
                {{ field.label }}
                <el-tooltip :content="field.help" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" :aria-label="`${field.label}说明`"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <el-input-number
              :model-value="settingsStore.fixedTiming[field.key]"
              :step="10"
              controls-position="right"
              style="width: 240px"
              @change="handleFixedTimingChange(field.key, $event)"
            >
              <template #suffix>ms</template>
            </el-input-number>
          </el-form-item>
          <div class="hint-text">组合键、按键、鼠标按钮和释放时序始终生效</div>
          <el-divider />
          <h4 class="section-title">固定结果等待</h4>
          <el-form-item
            v-for="field in RESULT_TIMING_FIELDS"
            :key="field.key"
          >
            <template #label>
              <span class="label-with-help">
                {{ field.label }}
                <el-tooltip :content="field.help" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" :aria-label="`${field.label}说明`"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <el-input-number
              :model-value="settingsStore.fixedTiming[field.key]"
              :step="10"
              controls-position="right"
              style="width: 240px"
              @change="handleFixedTimingChange(field.key, $event)"
            >
              <template #suffix>ms</template>
            </el-input-number>
          </el-form-item>
          <div class="hint-text">剪贴板、页签、存仓和画面验证始终使用这里的固定值</div>
        </el-form>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { onUnmounted, ref } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import InventoryGridConfigurationField from '@/components/configuration/InventoryGridConfigurationField.vue'
import { useSettingsStore } from '../settingsStore'
import { CURRENCY_NAMES } from '../../../utils/constants'
import { FIXED_TIMING } from '../../../../shared/operationDelay.js'
import { EMPTY_SLOT_THRESHOLD, validateInventoryGridRegion } from '../../../../shared/inventorySettings.js'
import { electronApi } from '@/api/electron'
import { updateBagRuntimeConfig } from '@/utils/bagService'

const settingsStore = useSettingsStore()
const coordinatePickingTarget = ref('')
const bagGridPicking = ref(false)
const bagGridPreviewing = ref(false)
const bagGridAutoLocating = ref(false)

const TIMING_FIELD_LABELS = {
  modifierSettleMs: '组合键稳定',
  keyHoldMs: '按键保持',
  buttonHoldMs: '鼠标点击保持',
  releaseSettleMs: '释放后稳定',
  clipboardConfirmMs: '剪贴板/空格确认',
  stashTabSettleMs: '选仓后生效等待',
  stashSettleMs: '存仓后生效等待',
  patchVerifyMs: '画面变化验证等待'
}

const TIMING_FIELD_HELP = {
  operationDelayMs: '所有游戏自动化把鼠标移动到目标后，到复制、点击或滚动等依赖悬停动作开始前的稳定等待。',
  modifierSettleMs: 'Ctrl、Shift、Alt 等组合键按下后，到配合的普通键或鼠标动作开始前的等待，用于复制、批量存取等组合输入。',
  keyHoldMs: '普通键按下到释放之间的保持时间，用于复制、旋转及其他键盘输入。',
  buttonHoldMs: '鼠标按钮按下到释放之间的保持时间，用于制作、存取、旋转和放置等左右键点击。',
  releaseSettleMs: '键盘键或鼠标按钮释放后，到下一次输入或结果处理前的稳定等待，用于全部连续输入链路。',
  clipboardConfirmMs: '发送复制或触发目标格状态变化后，到读取剪贴板或确认空格状态前的等待，用于物品读取、来源复核和格位确认。',
  stashTabSettleMs: '选择或切换仓库页签后，到读取页签内容或继续点击前的等待，用于仓库取件、商城配方和页签选择。',
  stashSettleMs: '点击存仓后，到确认物品已转移或处理下一格前的等待，用于背包入库及相关存仓流程。',
  patchVerifyMs: '执行会改变画面的动作后，到截图、OCR、验证变化或继续下一步前的等待，用于制作、地图、海图和自动放置验证。'
}

const PHYSICAL_TIMING_KEYS = new Set(['modifierSettleMs', 'keyHoldMs', 'buttonHoldMs', 'releaseSettleMs'])
const TIMING_FIELDS = Object.keys(FIXED_TIMING.fields).map((key) => ({
  key,
  label: TIMING_FIELD_LABELS[key],
  help: TIMING_FIELD_HELP[key]
}))
const PHYSICAL_TIMING_FIELDS = TIMING_FIELDS.filter(field => PHYSICAL_TIMING_KEYS.has(field.key))
const RESULT_TIMING_FIELDS = TIMING_FIELDS.filter(field => !PHYSICAL_TIMING_KEYS.has(field.key))

function getCurrencyName(key) {
  return CURRENCY_NAMES[key] || key
}

function updateCurrencyPosition(currency, point) {
  settingsStore.updateCurrencyPosition(currency, {
    x: point?.x,
    y: point?.y
  })
}

function updateItemPosition(point) {
  settingsStore.updateItemPosition({
    x: point?.x,
    y: point?.y
  })
}

async function handlePickItemCoordinate() {
  if (coordinatePickingTarget.value) return
  coordinatePickingTarget.value = 'item:primary'
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = { x: result.x, y: result.y }
    updateItemPosition(point)
    ElMessage.success(`已标记物品位置 (${point.x}, ${point.y})`)
  } catch (error) {
    ElMessage.error(error?.message || '选取坐标失败')
  } finally {
    coordinatePickingTarget.value = ''
  }
}

async function handleEmptySlotThresholdChange(value) {
  const result = await updateBagRuntimeConfig({
    inventory: { ...settingsStore.inventory, emptySlotThreshold: value }
  })
  if (!result.success) ElMessage.error(result.error)
}

async function handlePickCurrencyCoordinate(currency) {
  if (coordinatePickingTarget.value) return
  coordinatePickingTarget.value = `currency:${currency}`
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = { x: result.x, y: result.y }
    updateCurrencyPosition(currency, point)
    ElMessage.success(`已选取坐标 (${point.x}, ${point.y})`)
  } catch (error) {
    ElMessage.error(error?.message || '选取坐标失败')
  } finally {
    coordinatePickingTarget.value = ''
  }
}

async function handlePickBagGrid() {
  if (bagGridPicking.value) return
  bagGridPicking.value = true
  try {
    void electronApi.window.closeInventoryGridPreview?.()
    const result = await electronApi.window.pickScreenRegion({
      purpose: 'bag-inventory',
      minimumSize: { width: 240, height: 100 },
      captureImage: false
    })
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '框选背包网格失败')
    const validation = validateInventoryGridRegion(result.selectedRegion)
    if (!validation.valid || !validation.grid) {
      ElMessage.error(validation.error || '选区无法换算背包网格，请重新框选')
      return
    }
    const { grid } = validation
    const candidate = {
      ...settingsStore.inventory,
      startPos: { ...grid.startPos },
      slotSize: { ...grid.slotSize },
      region: { ...grid.region }
    }
    const commitResult = await updateBagRuntimeConfig({ inventory: candidate })
    if (!commitResult.success) {
      ElMessage.error(commitResult.error)
      return
    }
    ElMessage.success(`已框选背包网格：首格 (${grid.startPos.x}, ${grid.startPos.y})，单格 ${grid.slotSize.w}×${grid.slotSize.h}`)
  } catch (error) {
    ElMessage.error(error?.message || '框选背包网格失败')
  } finally {
    bagGridPicking.value = false
  }
}

async function handleAutoLocateBagGrid(grid) {
  if (bagGridAutoLocating.value || !grid) return
  bagGridAutoLocating.value = true
  try {
    const candidate = {
      ...settingsStore.inventory,
      startPos: { ...grid.startPos },
      slotSize: { ...grid.slotSize },
      region: { ...grid.region }
    }
    const commitResult = await updateBagRuntimeConfig({ inventory: candidate })
    if (!commitResult.success) {
      ElMessage.error(commitResult.error)
      return
    }
    ElMessage.success(`已保存原生 12×5 背包网格：首格 (${grid.startPos.x}, ${grid.startPos.y})，单格 ${grid.slotSize.w}×${grid.slotSize.h}`)
  } catch (error) {
    ElMessage.error(error?.message || '保存背包网格失败')
  } finally {
    bagGridAutoLocating.value = false
  }
}

async function handlePreviewBagGrid() {
  if (bagGridPreviewing.value) return
  bagGridPreviewing.value = true
  try {
    const result = await electronApi.window.previewInventoryGrid({
      inventory: settingsStore.inventory,
      durationMs: 2800
    })
    if (!result?.success) {
      const errorMessage = typeof result?.error === 'string' ? result.error : result?.error?.message
      ElMessage.warning(errorMessage || '无法预览背包网格，请先完成框选')
    }
  } catch (error) {
    ElMessage.error(error?.message || '预览背包网格失败')
  } finally {
    bagGridPreviewing.value = false
  }
}

onUnmounted(() => {
  void electronApi.window.closeInventoryGridPreview?.()
})

async function handleOperationDelayChange(value) {
  const result = await settingsStore.updateOperationDelay(value)
  if (!result.success) ElMessage.error(result.error)
}

async function handleFixedTimingChange(key, value) {
  const result = await settingsStore.updateFixedTiming({ [key]: value })
  if (!result?.success) ElMessage.error(result?.error)
}
</script>

<style scoped lang="less">
.spaced-field :deep(.el-form-item__content) {
  column-gap: 10px;
}

.section-guide {
  margin-top: 14px;
}

.item-position-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.item-position-form {
  flex: 1 1 auto;
  min-width: 0;
}

@media (max-width: 680px) {
  .item-position-row {
    flex-direction: column;
    align-items: flex-start;
  }
}

.item-position-control {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.currency-position-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px 28px;
}

.currency-position-item {
  min-width: 0;
}

.currency-position-item :deep(.el-form-item) {
  margin-bottom: 0;
}

.currency-position-item .coordinate-configuration-field {
  --coordinate-number-input-width: 68px;
}

@media (max-width: 1100px) {
  .currency-position-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .currency-position-grid {
    grid-template-columns: 1fr;
  }
}
</style>
