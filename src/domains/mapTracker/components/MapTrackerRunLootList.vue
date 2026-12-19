<template>
  <div class="run-loot-detail">
    <div class="detail-toolbar">
      <div class="cost-editor">
        <span class="field-label">本局成本</span>
        <el-input-number
          v-model="costInput"
          :min="0"
          :max="100000"
          :precision="1"
          :step="5"
          size="small"
          controls-position="right"
        />
        <span class="unit-tag">C</span>
        <el-button size="small" :loading="savingCost" :disabled="!costDirty" @click="saveCost">
          保存成本
        </el-button>
      </div>

      <div class="manual-editor">
        <span class="field-label">补记收益</span>
        <el-input
          v-model="manualLabel"
          size="small"
          placeholder="如：神圣石 / 稀有掉落"
          class="manual-label-input"
          @keyup.enter="submitManual"
        />
        <el-input-number
          v-model="manualAmount"
          :min="0"
          :max="1000000"
          :precision="2"
          :step="1"
          size="small"
          controls-position="right"
          class="manual-amount-input"
        />
        <el-select v-model="manualUnit" size="small" class="manual-unit-select">
          <el-option value="chaos" label="C" />
          <el-option value="divine" label="D" :disabled="chaosPerDivine <= 0" />
        </el-select>
        <el-button size="small" type="primary" plain :loading="savingManual" @click="submitManual">
          添加
        </el-button>
      </div>
    </div>

    <div v-if="run.manualAdjustments?.length" class="manual-list">
      <span class="section-caption">手动补记</span>
      <div class="manual-chips">
        <el-tag
          v-for="entry in run.manualAdjustments"
          :key="entry.id"
          size="small"
          type="warning"
          effect="plain"
          closable
          @close="removeManual(entry)"
        >
          {{ entry.label }}
          <strong class="mono-num">
            +{{ formatMoney(entry.chaosValue, { unit: displayUnit, chaosPerDivine, autoSmallChaos: true }) }}
          </strong>
        </el-tag>
      </div>
    </div>

    <div v-if="run.items?.length" class="loot-table-wrap">
      <el-table :data="run.items" size="small" stripe>
        <el-table-column label="物品" min-width="200">
          <template #default="{ row }">
            <div class="item-cell" :class="{ 'is-excluded': row.excluded, 'is-dust': row.filteredDust }">
              <img v-if="row.icon" :src="row.icon" class="item-icon" alt="" loading="lazy" />
              <div class="item-text">
                <span class="item-name">{{ itemDisplayName(row) }}</span>
                <span v-if="itemSubLabel(row)" class="item-sub">{{ itemSubLabel(row) }}</span>
              </div>
              <el-tag v-if="row.overridden" size="small" type="warning" effect="plain">改价</el-tag>
              <el-tag v-else-if="row.excluded" size="small" type="info" effect="plain">已排除</el-tag>
              <el-tag v-else-if="row.filteredDust" size="small" type="info" effect="plain">低价过滤</el-tag>
              <el-tag v-else-if="row.confidence === 'estimated'" size="small" type="warning" effect="plain">粗估</el-tag>
              <el-tag v-else-if="row.confidence === 'unpriced'" size="small" type="info" effect="plain">未计价</el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="quantity" label="数量" width="76" align="right">
          <template #default="{ row }">
            <span class="mono-num">×{{ row.quantity }}</span>
          </template>
        </el-table-column>
        <el-table-column label="单价" width="110" align="right">
          <template #default="{ row }">
            <span class="mono-num muted">
              {{ row.unitChaos > 0 ? formatMoney(row.unitChaos, { unit: displayUnit, chaosPerDivine, autoSmallChaos: true }) : '—' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="小计" width="115" align="right">
          <template #default="{ row }">
            <strong class="mono-num" :class="{ 'is-muted': row.excluded || row.filteredDust || row.totalChaos <= 0 }">
              {{ row.totalChaos > 0 ? formatMoney(row.totalChaos, { unit: displayUnit, chaosPerDivine, autoSmallChaos: true }) : '—' }}
            </strong>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="128" align="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="editItemPrice(row)">改价</el-button>
            <el-button link size="small" @click="toggleExcluded(row)">
              {{ row.excluded ? '恢复' : '排除' }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <p v-else-if="!run.manualAdjustments?.length" class="empty-loot">
      本局暂无归属入库记录。刷完回藏身处执行一键自动入库会自动归属到本局，也可在上方手动补记。
    </p>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import { formatMoney, itemDisplayName, itemSubLabel } from '../formatters.js'

const props = defineProps({
  run: { type: Object, required: true }
})

const emit = defineEmits(['mutated'])

const store = useMapTrackerStore()
const displayUnit = computed(() => store.displayUnit)
const chaosPerDivine = computed(() => store.chaosPerDivine)

const costInput = ref(Number(props.run?.costChaos) || 0)
const savingCost = ref(false)
const manualLabel = ref('')
const manualAmount = ref(0)
const manualUnit = ref(chaosPerDivine.value > 0 && displayUnit.value === 'divine' ? 'divine' : 'chaos')
const savingManual = ref(false)

watch(() => props.run?.costChaos, (value) => {
  costInput.value = Number(value) || 0
})

watch(chaosPerDivine, (rate) => {
  if (rate <= 0 && manualUnit.value === 'divine') manualUnit.value = 'chaos'
})

const costDirty = computed(() => Math.abs((Number(costInput.value) || 0) - (Number(props.run?.costChaos) || 0)) > 0.001)

async function saveCost() {
  savingCost.value = true
  try {
    await store.updateRunCost(props.run.id, Number(costInput.value) || 0)
    ElMessage.success('已更新本局成本')
    emit('mutated')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    savingCost.value = false
  }
}

async function submitManual() {
  const amount = Number(manualAmount.value) || 0
  if (amount <= 0) {
    ElMessage.warning('请输入大于 0 的补记价值')
    return
  }
  const chaosValue = manualUnit.value === 'divine'
    ? amount * chaosPerDivine.value
    : amount
  if (!(chaosValue > 0)) {
    ElMessage.warning('当前无有效自动 D:C 汇率，请切换为 C 或先刷新行情')
    return
  }
  savingManual.value = true
  try {
    await store.addManualLoot(props.run.id, {
      label: manualLabel.value.trim() || (manualUnit.value === 'divine' ? '神圣石' : '手动补记'),
      chaosValue,
      quantity: 1
    })
    manualLabel.value = ''
    manualAmount.value = 0
    ElMessage.success('已添加本局补记收益')
    emit('mutated')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    savingManual.value = false
  }
}

async function removeManual(entry) {
  try {
    await store.removeManualLoot(props.run.id, entry.id)
    ElMessage.success('已删除补记条目')
    emit('mutated')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function editItemPrice(row) {
  try {
    const { value } = await ElMessageBox.prompt(
      `为「${itemDisplayName(row)}」设置自定义单价（单位：C，留空或填 0 恢复默认行情）`,
      '设置物品单价',
      {
        inputValue: row.overrideChaos ? String(row.overrideChaos) : (row.unitChaos > 0 ? String(row.unitChaos) : ''),
        inputPlaceholder: '输入单价（混沌石 C）',
        confirmButtonText: '保存',
        cancelButtonText: '取消'
      }
    )
    const parsed = String(value || '').trim() === '' ? 0 : Number(value)
    if (!Number.isFinite(parsed) || parsed < 0) {
      ElMessage.warning('请输入有效的非负数字')
      return
    }
    await store.setOverride(row.valuationKey, parsed)
    ElMessage.success(parsed > 0 ? '已更新单价' : '已恢复默认行情')
    emit('mutated')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '改价失败')
  }
}

async function toggleExcluded(row) {
  try {
    await store.setExcluded(row.valuationKey, !row.excluded)
    ElMessage.success(row.excluded ? '已恢复计价' : '已排除该物品计价')
    emit('mutated')
  } catch (error) {
    ElMessage.error(error.message)
  }
}
</script>

<style scoped lang="less">
.run-loot-detail {
  padding: 12px 16px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
  background: var(--surface-2, var(--el-fill-color-lighter));
  border-radius: 8px;
}

.loot-table-wrap {
  min-width: 0;
  width: 100%;

  :deep(.el-table) {
    width: 100%;
  }
}

.detail-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.cost-editor,
.manual-editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.field-label,
.section-caption {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.unit-tag {
  font-size: 12px;
  color: var(--text-secondary);
}

.manual-label-input {
  width: 150px;
}

.manual-amount-input {
  width: 100px;
}

.manual-unit-select {
  width: 64px;
}

.manual-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.manual-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.item-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;

  &.is-excluded,
  &.is-dust {
    opacity: 0.58;
  }
}

.item-icon {
  width: 22px;
  height: 22px;
  object-fit: contain;
  flex-shrink: 0;
}

.item-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.item-name {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-sub {
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.muted,
.is-muted {
  color: var(--text-secondary);
  font-weight: 400;
}

.empty-loot {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}
</style>
