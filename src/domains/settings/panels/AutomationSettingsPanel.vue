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
                  :auto-locating="bagGridAutoLocating"
                  show-guide
                  show-auto-locate
                  @pick="handlePickBagGrid"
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
        <el-form label-width="160px" label-position="left">
          <el-form-item class="spaced-field">
            <template #label>
              <span class="label-with-help">
                节奏模式
                <el-tooltip :content="TIMING_MODE_HELP" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" aria-label="节奏模式说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <el-radio-group
              :model-value="settingsStore.timingMode"
              size="small"
              @change="handleTimingModeChange"
            >
              <el-radio-button
                v-for="mode in TIMING_MODES"
                :key="mode"
                :value="mode"
              >
                {{ TIMING_MODE_LABELS[mode] }}
              </el-radio-button>
            </el-radio-group>
          </el-form-item>

          <el-form-item v-if="settingsStore.timingMode === 'auto'" class="spaced-field">
            <template #label>
              <span class="label-with-help">
                本机环境画像
                <el-tooltip :content="SPEED_PROFILE_HELP" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" aria-label="本机环境画像说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <div class="speed-profile-row">
              <span class="speed-profile-summary">{{ speedProfileSummaryText }}</span>
              <el-button
                size="small"
                plain
                :disabled="!settingsStore.speedProfile || resettingSpeedProfile"
                :loading="resettingSpeedProfile"
                @click="handleResetSpeedProfile"
              >
                重置学习画像
              </el-button>
            </div>
          </el-form-item>
        </el-form>

        <el-collapse v-model="advancedTimingPanels" class="timing-advanced-collapse">
          <el-collapse-item name="manual-overrides">
            <template #title>
              <span class="label-with-help">
                高级：手动固定时序参数
                <el-tooltip :content="ADVANCED_TIMING_HELP" placement="top" popper-class="timing-help-tooltip">
                  <el-icon class="help-icon timing-help-trigger" tabindex="0" aria-label="高级手动时序说明" @click.stop><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
            </template>
            <div v-if="settingsStore.timingMode === 'auto'" class="timing-advanced-mode-hint">
              当前为「自动适配」模式，以下数值仅作异常退避上限参考；切换至「自定义固定」后严格按此执行。
            </div>
            <el-form label-width="160px" label-position="left" class="timing-advanced-form">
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
                  style="width: 220px"
                  @change="handleOperationDelayChange"
                >
                  <template #suffix>ms</template>
                </el-input-number>
              </el-form-item>

              <el-form-item
                v-for="field in MANUAL_TIMING_FIELDS"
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
                  :step="5"
                  controls-position="right"
                  style="width: 220px"
                  @change="handleFixedTimingChange(field.key, $event)"
                >
                  <template #suffix>ms</template>
                </el-input-number>
              </el-form-item>

              <el-form-item class="timing-advanced-actions">
                <el-button
                  size="small"
                  plain
                  :loading="resettingManualTiming"
                  @click="handleResetManualTimingDefaults"
                >
                  恢复默认参数
                </el-button>
              </el-form-item>
            </el-form>
          </el-collapse-item>
        </el-collapse>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import InventoryGridConfigurationField from '@/components/configuration/InventoryGridConfigurationField.vue'
import { useSettingsStore } from '../settingsStore'
import { CURRENCY_NAMES } from '../../../utils/constants'
import {
  MANUAL_OVERRIDE_TIMING_KEYS,
  TIMING_MODES,
  TIMING_MODE_LABELS
} from '../../../../shared/operationDelay.js'
import { EMPTY_SLOT_THRESHOLD, validateInventoryGridRegion } from '../../../../shared/inventorySettings.js'
import { captureHudRelativeRegion } from '../../../../shared/poeHudGeometry.js'
import { electronApi } from '@/api/electron'
import { updateBagRuntimeConfig } from '@/utils/bagService'

const settingsStore = useSettingsStore()
const coordinatePickingTarget = ref('')
const bagGridPicking = ref(false)
const bagGridAutoLocating = ref(false)
const resettingSpeedProfile = ref(false)
const resettingManualTiming = ref(false)
const advancedTimingPanels = ref(settingsStore.timingMode === 'manual' ? ['manual-overrides'] : [])

const OPERATION_PROFILE_LABELS = {
  bag: '一键入库',
  pickup: '仓库取件',
  junfeng: '君锋镇',
  'chaos-recipe': '混沌配方',
  crafting: '装备制作',
  map: '自动洗图',
  combat: '战斗辅助',
  mechanic: '玩法洗词'
}

const TIMING_MODE_HELP = '自动适配（推荐）：全部自动操作统一使用事件驱动剪贴板确认、画面变化短步进轮询与 AIMD 悬停调速，自动逼近当前机型与网络的安全速度极限（制作与洗图同时保留独立的通货 RTT 退避保护）。自定义固定：严格按下方高级区填写的固定毫秒数执行。'
const SPEED_PROFILE_HELP = '按当前物理分辨率、DPI 缩放与游戏窗口尺寸隔离保存本机实测悬停与剪贴板响应基线；更换显示器、调整分辨率或感觉节奏偏慢时可一键重置，下次运行自动重新收敛。'
const ADVANCED_TIMING_HELP = '仅在“自定义固定”模式下严格按此处数值执行；在“自动适配”模式下仅作为异常退避上限参考。剪贴板确认、选仓与画面验证已由自动事件/帧变化轮询接管，无需手动配置。'

const TIMING_FIELD_LABELS = {
  modifierSettleMs: '组合键稳定',
  keyHoldMs: '按键保持',
  buttonHoldMs: '鼠标点击保持',
  releaseSettleMs: '释放后稳定',
  stashSettleMs: '存/取仓生效等待'
}

const TIMING_FIELD_HELP = {
  operationDelayMs: '自动操作移动鼠标到目标后，到复制、点击或滚动开始前的悬停稳定时间；自定义固定模式下严格按此值等待，自动适配模式下作为退避天花板参考。',
  modifierSettleMs: 'Ctrl、Shift 等组合键按下后，到配合按键或鼠标点击开始前的稳定等待，用于防止低帧率下组合键退化为普通点击。',
  keyHoldMs: '普通键盘按键按下到释放之间的保持时间，用于复制、技能与药剂输入。',
  buttonHoldMs: '鼠标左/右键按下到释放之间的保持时间，用于制作、存取、旋转和放置等点击。',
  releaseSettleMs: '按键或鼠标释放后，到下一次输入前的稳定等待，用于连续输入链路防粘连。',
  stashSettleMs: '自定义固定模式下，点击存仓或取件后到确认转移结果前的等待时间（高延迟国际服可适当调大）。'
}

const MANUAL_TIMING_FIELDS = MANUAL_OVERRIDE_TIMING_KEYS.map((key) => ({
  key,
  label: TIMING_FIELD_LABELS[key],
  help: TIMING_FIELD_HELP[key]
}))

const speedProfileSummaryText = computed(() => {
  const byOp = settingsStore.speedProfilesByOperation || {}
  const entries = Object.entries(byOp).filter(([, item]) => item && typeof item === 'object')
  if (entries.length > 1) {
    const items = entries
      .slice(0, 3)
      .map(([op, item]) => `${OPERATION_PROFILE_LABELS[op] || op} ${item.stableMoveDelayMs}ms`)
    if (entries.length > 3) items.push(`等 ${entries.length} 项`)
    const totalRuns = settingsStore.speedProfileTotalRuns
      || entries.reduce((sum, [, item]) => sum + Math.max(1, Number(item.sampleRuns) || 1), 0)
    return `${items.join(' · ')} · 累计 ${totalRuns} 轮`
  }
  const profile = entries[0]?.[1] || settingsStore.speedProfile
  if (!profile) return '尚未学习（首次运行自动操作后自动收敛）'
  const opLabel = entries[0]?.[0] ? OPERATION_PROFILE_LABELS[entries[0][0]] : ''
  const parts = [`${opLabel ? `${opLabel} ` : ''}悬停 ${profile.stableMoveDelayMs}ms`]
  if (profile.emaCopyMs != null) parts.push(`复制 ${profile.emaCopyMs}ms`)
  parts.push(`已学习 ${profile.sampleRuns || 1} 轮`)
  return parts.join(' · ')
})

watch(() => settingsStore.timingMode, (mode) => {
  if (mode === 'manual' && !advancedTimingPanels.value.includes('manual-overrides')) {
    advancedTimingPanels.value = ['manual-overrides']
  }
})

onMounted(() => {
  void settingsStore.refreshSpeedProfile()
})

function getCurrencyName(key) {
  return CURRENCY_NAMES[key] || key
}

function updateCurrencyPosition(currency, point) {
  settingsStore.updateCurrencyPosition(currency, point?.relative
    ? { x: point?.x, y: point?.y, relative: point.relative }
    : { x: point?.x, y: point?.y })
}

function updateItemPosition(point) {
  settingsStore.updateItemPosition(point?.relative
    ? { x: point?.x, y: point?.y, relative: point.relative }
    : { x: point?.x, y: point?.y })
}

async function handlePickItemCoordinate() {
  if (coordinatePickingTarget.value) return
  coordinatePickingTarget.value = 'item:primary'
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = result.relative
      ? { x: result.x, y: result.y, relative: result.relative }
      : { x: result.x, y: result.y }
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
    const point = result.relative
      ? { x: result.x, y: result.y, relative: result.relative }
      : { x: result.x, y: result.y }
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
    let regionWithRelative = { ...grid.region }
    try {
      const bounds = await electronApi.window.getGameClientBounds?.()
      if (bounds?.success && bounds.clientRect) {
        const captured = captureHudRelativeRegion(grid.region, bounds.clientRect, 'right')
        if (captured?.relative) regionWithRelative = { ...grid.region, relative: captured.relative }
      }
    } catch { /* 获取客户区失败时保留纯物理区域 */ }
    const candidate = {
      ...settingsStore.inventory,
      startPos: { ...grid.startPos },
      slotSize: { ...grid.slotSize },
      region: regionWithRelative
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

async function handleTimingModeChange(mode) {
  const result = await settingsStore.updateTimingMode(mode)
  if (!result?.success) {
    ElMessage.error(result?.error || '切换节奏模式失败')
    return
  }
  if (mode === 'auto') {
    void settingsStore.refreshSpeedProfile()
  }
}

async function handleResetSpeedProfile() {
  if (resettingSpeedProfile.value) return
  resettingSpeedProfile.value = true
  try {
    const result = await settingsStore.resetSpeedProfile()
    if (!result?.success) {
      ElMessage.error(result?.error || '重置学习画像失败')
      return
    }
    ElMessage.success('已重置本机速度画像，下次自动操作将重新收敛')
  } finally {
    resettingSpeedProfile.value = false
  }
}

async function handleOperationDelayChange(value) {
  const result = await settingsStore.updateOperationDelay(value)
  if (!result.success) ElMessage.error(result.error)
}

async function handleFixedTimingChange(key, value) {
  const result = await settingsStore.updateFixedTiming({ [key]: value })
  if (!result?.success) ElMessage.error(result?.error)
}

async function handleResetManualTimingDefaults() {
  if (resettingManualTiming.value) return
  resettingManualTiming.value = true
  try {
    const result = await settingsStore.resetManualTimingDefaults()
    if (!result?.success) {
      ElMessage.error(result?.error || '恢复默认参数失败')
      return
    }
    ElMessage.success('已恢复全部手动固定时序参数为默认值')
  } finally {
    resettingManualTiming.value = false
  }
}
</script>

<style scoped lang="less">
.spaced-field :deep(.el-form-item__content) {
  column-gap: 10px;
}

.speed-profile-row {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.speed-profile-summary {
  font-size: 13px;
  color: var(--text-secondary);
}

.timing-advanced-collapse {
  margin-top: 8px;
  border-top: 1px solid var(--border-lighter);
  border-bottom: none;

  :deep(.el-collapse-item__header) {
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    border-bottom: none;
    height: 38px;
  }

  :deep(.el-collapse-item__wrap) {
    background: transparent;
    border-bottom: none;
  }

  :deep(.el-collapse-item__content) {
    padding-top: 8px;
    padding-bottom: 4px;
  }
}

.timing-advanced-mode-hint {
  margin: 0 0 10px;
  padding: 6px 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  background: var(--bg-elevated, rgba(255, 255, 255, 0.03));
  border-radius: 6px;
}

.timing-advanced-form :deep(.el-form-item:last-child) {
  margin-bottom: 0;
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
