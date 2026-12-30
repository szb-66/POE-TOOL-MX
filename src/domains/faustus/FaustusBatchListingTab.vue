<template>
  <div class="batch-listing">
    <!-- 顶部紧凑控制条 -->
    <div class="batch-controls">
      <div class="batch-controls__group">
        <el-radio-group
          :model-value="store.batchListingConfig.pricingMode"
          size="small"
          :disabled="store.batchListingRunning"
          @change="mode => store.updateBatchListingConfig({ pricingMode: mode })"
        >
          <el-radio-button value="auto">自动估价</el-radio-button>
          <el-radio-button value="fixed">统一固定价</el-radio-button>
        </el-radio-group>

        <template v-if="store.batchListingConfig.pricingMode === 'auto'">
          <div class="batch-param">
            <span class="batch-param__label">倍率</span>
            <el-input-number
              :model-value="store.batchListingConfig.priceMultiplierPercent"
              size="small"
              :min="50"
              :max="150"
              :step="5"
              controls-position="right"
              class="batch-param__num"
              :disabled="store.batchListingRunning"
              @change="val => store.updateBatchListingConfig({ priceMultiplierPercent: val })"
            />
            <span class="batch-param__unit">%</span>
          </div>

          <div class="batch-param">
            <span class="batch-param__label">起勾阈值</span>
            <el-input-number
              :model-value="store.batchListingConfig.minListChaos"
              size="small"
              :min="0"
              :max="10000"
              :step="1"
              controls-position="right"
              class="batch-param__num"
              :disabled="store.batchListingRunning"
              @change="val => store.updateBatchListingConfig({ minListChaos: val })"
            />
            <span class="batch-param__unit">C</span>
          </div>

          <div class="batch-param">
            <span class="batch-param__label">切 D 阈值</span>
            <el-input-number
              :model-value="store.batchListingConfig.divineSwitchThreshold"
              size="small"
              :min="0.1"
              :max="100"
              :step="0.5"
              :precision="1"
              controls-position="right"
              class="batch-param__num"
              :disabled="store.batchListingRunning"
              @change="val => store.updateBatchListingConfig({ divineSwitchThreshold: val })"
            />
            <span class="batch-param__unit">D</span>
          </div>

          <el-tooltip
            placement="bottom"
            content="扫描仅走本地价格库秒出，不批查官网。高价值重宝（≥ 警戒线或重宝名单）与高方差已鉴定暗金默认不勾选；保护格、C/D、知识与传送卷轴自动排除；商人商店价格严格向下取正整数。"
          >
            <el-icon class="batch-help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </template>

        <template v-else>
          <div class="batch-param">
            <span class="batch-param__label">统一标价</span>
            <el-input-number
              :model-value="store.batchListingConfig.fixedPriceAmount"
              size="small"
              :min="1"
              :max="999999"
              :step="1"
              controls-position="right"
              class="batch-param__num"
              :disabled="store.batchListingRunning"
              @change="val => store.updateBatchListingConfig({ fixedPriceAmount: val })"
            />
            <el-select
              :model-value="store.batchListingConfig.fixedPriceCurrency"
              size="small"
              class="batch-param__currency"
              :disabled="store.batchListingRunning"
              @change="val => store.updateBatchListingConfig({ fixedPriceCurrency: val })"
            >
              <el-option value="chaos" label="混沌石" />
              <el-option value="divine" label="神圣石" />
            </el-select>
          </div>
          <el-tooltip
            placement="bottom"
            content="统一固定价将自动填入所有非保护、非排除背包物品；命中高价值防误卖警戒的物品仍默认不勾选，可手动确认上架。"
          >
            <el-icon class="batch-help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </template>
      </div>

      <div class="batch-controls__actions">
        <el-button
          size="small"
          :loading="isScanning"
          :disabled="store.anyTaskRunning && !isScanning"
          @click="onScanBackpack"
        >
          {{ isScanning ? `扫描中 (${store.batchScanProgress.scanned}/${store.batchScanProgress.total})` : '扫描背包' }}
        </el-button>

        <el-button
          v-if="!store.batchListingRunning"
          type="primary"
          size="small"
          :loading="store.batchListingBusy"
          :disabled="store.running || store.batchListingStats.selected === 0"
          @click="onStartBatchListing"
        >
          开始上架 (已选 {{ store.batchListingStats.selected }} 件)
        </el-button>

        <el-button
          v-else
          type="danger"
          size="small"
          @click="onStopBatchListing"
        >
          停止
        </el-button>
      </div>
    </div>

    <!-- 满页停机 / 运行异常提示 -->
    <el-alert
      v-if="store.batchListingState.status === 'shop_full'"
      class="batch-alert"
      type="warning"
      show-icon
      :closable="false"
      :title="`当前商人商店页已满，已安全停机（已上架 ${store.batchListingState.listedCount || 0} 件）。剩余 ${store.batchListingStats.remaining || store.batchListingStats.selected} 件已保留勾选，换到新空页后可直接点击「开始上架」继续。`"
    />
    <el-alert
      v-else-if="batchFailureNotice"
      class="batch-alert"
      type="error"
      show-icon
      :closable="false"
      :title="batchFailureNotice"
    />

    <!-- 快捷操作与汇总小条 -->
    <div v-if="store.batchListingItems.length > 0" class="batch-subbar">
      <div class="batch-subbar__stats">
        <span>共 <strong>{{ store.batchListingStats.total }}</strong> 件</span>
        <span>已选 <strong>{{ store.batchListingStats.selected }}</strong></span>
        <span v-if="store.batchListingStats.pending > 0">待定价 <strong>{{ store.batchListingStats.pending }}</strong></span>
        <span v-if="store.batchListingStats.listed > 0" class="stat-success">已上架 <strong>{{ store.batchListingStats.listed }}</strong></span>
        <span v-if="store.effectiveChaosPerDivine > 0" class="stat-muted">1 D ≈ {{ store.effectiveChaosPerDivine }} C</span>
      </div>
      <div class="batch-subbar__ops">
        <el-button link size="small" :disabled="store.batchListingRunning" @click="store.selectPricedOnly()">仅勾选已定价</el-button>
        <el-button link size="small" :disabled="store.batchListingRunning" @click="store.applyFixedPriceToAll()">
          一键全部套用 {{ store.batchListingConfig.fixedPriceAmount }} {{ store.batchListingConfig.fixedPriceCurrency === 'divine' ? 'D' : 'C' }}
        </el-button>
        <el-button link size="small" :disabled="store.batchListingRunning" @click="store.clearBatchSelection()">全不选</el-button>
      </div>
    </div>

    <!-- 预览与编辑表格 -->
    <el-card shadow="never" class="batch-table-card">
      <el-empty
        v-if="store.batchListingItems.length === 0"
        :image-size="48"
        description="打开游戏内浮士德商人商店与背包后，点击「扫描背包」或游戏内悬浮条「批量上架」即可生成清单"
      />
      <el-table
        v-else
        :data="store.batchListingItems"
        row-key="id"
        size="small"
        class="batch-table"
      >
        <el-table-column width="42" align="center">
          <template #default="{ row }">
            <el-checkbox
              :model-value="Boolean(row.selected)"
              :disabled="store.batchListingRunning || row.status === 'listed'"
              :aria-label="`勾选 ${row.itemName}`"
              @change="val => store.toggleBatchItemSelected(row.id, val)"
            />
          </template>
        </el-table-column>

        <el-table-column label="物品" min-width="200">
          <template #default="{ row }">
            <div class="item-cell">
              <div class="item-cell__head">
                <span class="item-cell__name" :title="row.itemName">{{ row.itemName }}</span>
                <span v-if="row.stackSize > 1" class="item-cell__stack">×{{ row.stackSize }}</span>
                <el-tag v-if="rarityTag(row.rarity)" size="small" :type="rarityTag(row.rarity).type" effect="plain">
                  {{ rarityTag(row.rarity).label }}
                </el-tag>
                <el-tooltip v-if="row.isHighValueWarning" :content="row.highValueWarningReason || '高价值物品，请确认后再勾选'" placement="top">
                  <el-tag size="small" type="warning" effect="light">高价值警示</el-tag>
                </el-tooltip>
              </div>
              <div class="item-cell__meta">
                <span>{{ row.slot.column + 1 }}列{{ row.slot.row + 1 }}行</span>
                <span v-if="row.pricingNote" class="item-cell__note">{{ row.pricingNote }}</span>
                <span v-if="row.priceCheckError" class="item-cell__err">{{ row.priceCheckError }}</span>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="估价参考" width="160">
          <template #default="{ row }">
            <div class="quote-cell">
              <template v-if="row.totalChaos">
                <span class="quote-cell__total">{{ formatChaosRef(row.totalChaos, row.totalDivine) }}</span>
                <span class="quote-cell__sub">
                  {{ row.stackSize > 1 && row.unitChaos ? `单价 ${row.unitChaos} C · ` : '' }}{{ row.priceSourceLabel }}
                </span>
              </template>
              <span v-else class="quote-cell__pending">{{ row.priceSourceLabel || '待定价' }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="上架定价" width="196">
          <template #default="{ row }">
            <div class="price-editor">
              <el-input
                :model-value="row.price ?? ''"
                size="small"
                class="price-editor__input"
                placeholder="填整数"
                :disabled="store.batchListingRunning || row.status === 'listed'"
                @update:model-value="val => onEditPrice(row.id, val)"
              />
              <el-select
                :model-value="row.currency"
                size="small"
                class="price-editor__unit"
                :disabled="store.batchListingRunning || row.status === 'listed'"
                @change="val => store.updateBatchItemCurrency(row.id, val)"
              >
                <el-option value="chaos" label="C" />
                <el-option value="divine" label="D" />
              </el-select>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="查价" width="76" align="center">
          <template #default="{ row }">
            <el-button
              size="small"
              link
              type="primary"
              :loading="Boolean(row.checkingPrice)"
              :disabled="store.batchListingRunning || row.status === 'listed' || !row.rawText"
              @click="onPriceCheckRow(row)"
            >
              查价
            </el-button>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="112" align="center">
          <template #default="{ row }">
            <el-tooltip
              :content="rowReasonText(row)"
              :disabled="!rowReasonText(row)"
              placement="top"
            >
              <el-tag size="small" :type="statusBadge(row.status).type" effect="plain">
                {{ statusBadge(row.status).label }}
              </el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useFaustusStore } from './faustusStore.js'
import { formatFaustusBatchReasonCode } from '../../../shared/faustusBatchListing.js'
import { reportRuntimeError } from '@/utils/runtimeErrorReporter.js'

const store = useFaustusStore()

const isScanning = computed(() => store.batchListingState.status === 'scanning' || (store.batchListingBusy && !store.batchListingRunning))

const batchFailureNotice = computed(() => {
  if (store.batchListingRunning) return ''
  const { status, reasonCode, errorMessage } = store.batchListingState || {}
  if (!['failed', 'stopped'].includes(status) || (!reasonCode && !errorMessage)) return ''
  if (['user', 'shortcut', 'completed', 'application_exit'].includes(reasonCode)) return ''
  const detail = String(errorMessage || '').trim() || formatFaustusBatchReasonCode(reasonCode)
  return `${status === 'failed' ? '批量上架未完成' : '批量上架已中止'}：${detail}`
})

function rarityTag(rarity) {
  const key = String(rarity || '').replace(/\s+/g, '').toLowerCase()
  if (key === '传奇' || key === '傳奇' || key === 'unique') return { label: '传奇', type: 'warning' }
  if (key === '稀有' || key === 'rare') return { label: '稀有', type: 'info' }
  if (key === '魔法' || key === 'magic') return { label: '魔法', type: 'info' }
  if (key === '技能宝石' || key === '技能寶石' || key === 'gem') return { label: '宝石', type: 'success' }
  return null
}

function statusBadge(status) {
  switch (status) {
    case 'listing': return { label: '上架中', type: 'warning' }
    case 'listed': return { label: '已上架', type: 'success' }
    case 'skipped': return { label: '已跳过', type: 'info' }
    case 'remaining': return { label: '满页剩余', type: 'warning' }
    case 'failed': return { label: '失败', type: 'danger' }
    default: return { label: '待上架', type: 'info' }
  }
}

function rowReasonText(row) {
  return row?.reasonCode ? formatFaustusBatchReasonCode(row.reasonCode) : ''
}

function formatChaosRef(totalChaos, totalDivine) {
  if (totalDivine && totalDivine >= 1) {
    return `${totalDivine} D (${totalChaos} C)`
  }
  return `${totalChaos} C`
}

function onEditPrice(itemId, raw) {
  const digits = String(raw ?? '').replace(/[^\d]/g, '')
  store.updateBatchItemPrice(itemId, digits)
}

async function onScanBackpack() {
  try {
    const result = await store.scanBackpackForListing()
    const count = result?.items?.length || 0
    if (count === 0) {
      ElMessage.info('未扫描到可上架的背包物品')
    } else {
      ElMessage.success(`扫描完成：共发现 ${count} 件物品`)
    }
  } catch (error) {
    if (error?.code !== 'USER_STOPPED') {
      reportRuntimeError({ moduleKey: 'faustus', error, stage: 'batch_scan' })
      ElMessage.error(error?.message || '扫描背包失败')
    }
  }
}

async function onPriceCheckRow(row) {
  try {
    const res = await store.priceCheckBatchItem(row.id)
    if (res?.suggestedPrice) {
      ElMessage.success(`${row.itemName}：参考 ${res.suggestedPrice} ${res.suggestedCurrency === 'divine' ? '神圣石' : '混沌石'}`)
    }
  } catch (error) {
    reportRuntimeError({ moduleKey: 'faustus', error, stage: 'batch_price_check' })
    ElMessage.warning(error?.message || '单件查价失败')
  }
}

async function onStartBatchListing() {
  try {
    await store.startBatchListing()
  } catch (error) {
    reportRuntimeError({ moduleKey: 'faustus', error, stage: 'batch_start' })
    ElMessage.error(error?.message || '启动批量上架失败')
  }
}

async function onStopBatchListing() {
  try {
    if (store.batchListingState.status === 'scanning') {
      await store.stopBatchListingScan()
    } else {
      await store.stopBatchListing()
    }
  } catch (error) {
    reportRuntimeError({ moduleKey: 'faustus', error, stage: 'batch_stop' })
    ElMessage.error(error?.message || '停止失败')
  }
}
</script>

<style scoped lang="less">
.batch-listing {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.batch-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 10px 14px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
}

.batch-controls__group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  min-width: 0;
}

.batch-controls__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.batch-param {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}

.batch-param__label {
  white-space: nowrap;
}

.batch-param__num {
  width: 82px;
}

.batch-param__currency {
  width: 86px;
}

.batch-param__unit {
  color: var(--text-secondary);
}

.batch-help-icon {
  color: var(--text-secondary);
  cursor: help;
  font-size: 15px;
}

.batch-alert {
  margin: 0;
}

.batch-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 0 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.batch-subbar__stats {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.batch-subbar__stats strong {
  color: var(--text-primary);
}

.batch-subbar__stats .stat-success strong {
  color: var(--el-color-success);
}

.batch-subbar__stats .stat-muted {
  opacity: 0.85;
}

.batch-subbar__ops {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.batch-table-card :deep(.el-card__body) {
  padding: 0;
}

.batch-table {
  width: 100%;
}

.item-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.item-cell__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.item-cell__name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}

.item-cell__stack {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--border-base) 50%, transparent);
}

.item-cell__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: var(--text-secondary);
}

.item-cell__note {
  color: var(--text-secondary);
}

.item-cell__err {
  color: var(--el-color-danger);
}

.quote-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.quote-cell__total {
  color: var(--text-primary);
  font-weight: 500;
}

.quote-cell__sub {
  font-size: 11px;
  color: var(--text-secondary);
}

.quote-cell__pending {
  font-size: 12px;
  color: var(--text-secondary);
}

.price-editor {
  display: flex;
  align-items: center;
  gap: 6px;
}

.price-editor__input {
  width: 94px;
}

.price-editor__unit {
  width: 66px;
}
</style>
