<template>
  <el-card shadow="never" class="valuation-table-card">
    <div class="table-toolbar">
      <el-input
        v-model="store.search"
        class="toolbar-search"
        clearable
        placeholder="搜索中/英文物品名、分类或仓库页..."
        :prefix-icon="Search"
      />
      <el-select
        v-model="store.selectedCategories"
        class="toolbar-select"
        multiple
        collapse-tags
        collapse-tags-tooltip
        clearable
        placeholder="全部分类"
      >
        <el-option
          v-for="cat in categoryOptions"
          :key="cat.id"
          :label="cat.label"
          :value="cat.id"
        >
          <span class="option-dot" :style="{ backgroundColor: cat.color }" />
          <span>{{ cat.label }}</span>
        </el-option>
      </el-select>
      <el-select
        v-model="store.filterTabIds"
        class="toolbar-select"
        multiple
        collapse-tags
        collapse-tags-tooltip
        clearable
        placeholder="全部仓库页"
      >
        <el-option
          v-for="tab in availableTabs"
          :key="tab.id"
          :label="tab.name"
          :value="String(tab.id)"
        />
      </el-select>
      <el-select v-model="store.confidenceFilter" class="toolbar-compact" placeholder="计价状态">
        <el-option label="全部状态" value="all" />
        <el-option label="高价底材·待核价" value="pendingBase" />
        <el-option label="仅精确价" value="exact" />
        <el-option label="仅粗估参考" value="estimated" />
        <el-option label="未计价" value="unpriced" />
        <el-option label="已手动改价" value="overridden" />
        <el-option label="已剔除" value="excluded" />
        <el-option label="低置信告警" value="lowConfidence" />
      </el-select>
      <el-select
        :model-value="minUnitPreset"
        class="toolbar-compact"
        placeholder="最低单价"
        @change="onMinUnitChange"
      >
        <el-option label="不限单价" :value="0" />
        <el-option label="单价 ≥ 1 C" :value="1" />
        <el-option label="单价 ≥ 5 C" :value="5" />
        <el-option label="单价 ≥ 20 C" :value="20" />
        <el-option label="单价 ≥ 50 C" :value="50" />
        <el-option v-if="store.effectiveChaosPerDivine > 0" :label="`单价 ≥ 1 D (${Math.round(store.effectiveChaosPerDivine)} C)`" :value="Math.round(store.effectiveChaosPerDivine)" />
      </el-select>
      <el-button
        v-if="hasActiveFilters"
        text
        type="primary"
        @click="resetAllFilters"
      >
        重置筛选
      </el-button>
    </div>

    <div class="table-meta-bar">
      <span>共匹配 <strong>{{ store.filteredItems.length }}</strong> 种物品</span>
      <div class="sort-pills">
        <span class="muted">排序：</span>
        <el-button
          v-for="col in sortColumns"
          :key="col.key"
          size="small"
          :type="store.sortBy === col.key ? 'primary' : 'default'"
          :plain="store.sortBy !== col.key"
          @click="toggleSort(col.key)"
        >
          {{ col.label }}
          <el-icon v-if="store.sortBy === col.key" class="sort-arrow">
            <CaretBottom v-if="store.sortOrder === 'desc'" />
            <CaretTop v-else />
          </el-icon>
        </el-button>
      </div>
    </div>

    <el-table
      :data="pagedItems"
      size="small"
      stripe
      class="valuation-table"
      :row-class-name="rowClassName"
      empty-text="暂无符合筛选条件的物品"
    >
      <el-table-column label="物品" min-width="184">
        <template #default="{ row }">
          <div class="item-cell">
            <img
              v-if="row.icon"
              :src="row.icon"
              :alt="row.name"
              class="item-icon"
              loading="lazy"
              @error="onIconError"
            >
            <div v-else class="item-icon item-icon--placeholder" />
            <div class="item-titles">
              <div class="item-primary-line">
                <span
                  class="item-name item-name--copyable"
                  role="button"
                  tabindex="0"
                  title="点击复制名称"
                  @click.stop="onCopyItemName(row)"
                  @keydown.enter.prevent.stop="onCopyItemName(row, true)"
                  @keydown.space.prevent.stop="onCopyItemName(row, true)"
                >{{ row.zhName || row.name }}</span>
                <el-tag size="small" effect="plain" class="cat-tag" :style="{ borderColor: categoryColor(row.category), color: categoryColor(row.category) }">
                  {{ categoryLabel(row.category) }}
                </el-tag>
                <el-tag v-if="row.overridden" size="small" type="success" effect="light">手动价</el-tag>
                <el-tag v-else-if="row.effectivePendingBaseVerification" size="small" type="warning" effect="dark">高价底材·待核价</el-tag>
                <el-tag v-else-if="row.effectiveConfidence === 'estimated'" size="small" type="warning" effect="plain">仅供参考</el-tag>
                <el-tag v-else-if="row.effectiveConfidence === 'unpriced' && row.category !== 'unpriced'" size="small" type="info" effect="plain">未计价</el-tag>
                <el-tooltip v-if="row.lowConfidence && !row.overridden" :content="`${store.priceSourceLabel}样本量较少，报价波动可能较大`" placement="top">
                  <el-tag size="small" type="danger" effect="plain">样本稀少</el-tag>
                </el-tooltip>
                <el-tag v-if="row.excluded" size="small" type="info" effect="dark">已剔除</el-tag>
              </div>
              <div class="item-sub-line muted">
                <span
                  v-if="row.zhName && row.zhName !== row.name"
                  class="item-sub-copyable"
                  role="button"
                  tabindex="0"
                  title="点击复制名称"
                  @click.stop="onCopyItemName(row.name)"
                  @keydown.enter.prevent.stop="onCopyItemName(row.name, true)"
                  @keydown.space.prevent.stop="onCopyItemName(row.name, true)"
                >{{ row.name }}</span>
                <span v-if="row.displayVariant">{{ row.zhName && row.zhName !== row.name ? ' · ' : '' }}{{ row.displayVariant }}</span>
                <span v-if="row.effectivePendingBaseVerification && row.referenceChaos > 0" class="ref-price-inline mono-num">
                  {{ (row.zhName && row.zhName !== row.name) || row.displayVariant ? ' · ' : '' }}参考 ~{{ formatRefChaos(row.referenceChaos) }} C
                </span>
                <span v-else-if="row.effectiveConfidence === 'unpriced' && row.unpricedReason">
                  {{ (row.zhName || row.displayVariant) ? ' · ' : '' }}{{ row.unpricedReason }}
                </span>
              </div>
            </div>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="数量" width="64" align="right">
        <template #default="{ row }">
          <span class="mono-num">{{ row.stackSize.toLocaleString() }}</span>
        </template>
      </el-table-column>

      <el-table-column label="所在仓库页" min-width="110">
        <template #default="{ row }">
          <div class="tab-chips">
            <el-tag
              v-for="part in (row.tabBreakdown || []).slice(0, 2)"
              :key="part.tabId"
              size="small"
              type="info"
              effect="plain"
            >
              {{ part.tabName }} ×{{ part.stackSize }}
            </el-tag>
            <el-tooltip
              v-if="(row.tabBreakdown || []).length > 2"
              placement="top"
              :content="formatFullTabBreakdown(row.tabBreakdown)"
            >
              <el-tag size="small" type="info">+{{ row.tabBreakdown.length - 2 }}</el-tag>
            </el-tooltip>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="单价" width="102" align="right">
        <template #default="{ row }">
          <div class="price-cell">
            <div class="price-main mono-num">
              {{ row.effectiveUnitChaos > 0 ? formatPrimary(row.effectiveUnitChaos) : '—' }}
            </div>
            <div v-if="row.effectiveUnitChaos > 0 && store.effectiveChaosPerDivine > 0" class="price-sub muted mono-num">
              {{ formatSecondary(row.effectiveUnitChaos) }}
            </div>
            <div v-else-if="row.effectivePendingBaseVerification && row.referenceChaos > 0" class="price-sub ref-price-hint mono-num">
              参考 ~{{ formatRefChaos(row.referenceChaos) }} C
            </div>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="总价" width="104" align="right">
        <template #default="{ row }">
          <div class="price-cell">
            <div class="price-total mono-num">
              {{ row.effectiveTotalChaos > 0 ? formatPrimary(row.effectiveTotalChaos) : '—' }}
            </div>
            <div v-if="row.effectiveTotalChaos > 0 && store.effectiveChaosPerDivine > 0" class="price-sub muted mono-num">
              {{ formatSecondary(row.effectiveTotalChaos) }}
            </div>
          </div>
        </template>
      </el-table-column>

      <el-table-column
        v-if="store.supportsSellComparison"
        :label="store.sellComparisonMode === 'cn_orderbook' ? '盘口风险' : '卖法建议'"
        width="124"
        align="right"
      >
        <template #default="{ row }">
          <template v-if="sellAdviceFor(row)?.comparable && !row.excluded">
            <template v-if="store.sellComparisonMode === 'cn_orderbook'">
              <el-tooltip
                v-if="sellAdviceFor(row).isRisk"
                placement="top"
                :content="formatSellAdviceTooltip(sellAdviceFor(row))"
              >
                <div class="sell-advice-cell" @click="store.activeView = 'sell-comparison'">
                  <el-tag
                    size="small"
                    :type="sellAdviceTagType(sellAdviceFor(row).status)"
                    effect="plain"
                  >
                    {{ sellAdviceFor(row).shortLabel }}
                  </el-tag>
                </div>
              </el-tooltip>
              <el-tooltip
                v-else-if="sellAdviceFor(row).status === 'normal'"
                placement="top"
                :content="formatSellAdviceTooltip(sellAdviceFor(row))"
              >
                <span class="muted sell-advice-normal" @click="store.activeView = 'sell-comparison'">正常</span>
              </el-tooltip>
              <span v-else class="muted">—</span>
            </template>
            <template v-else>
              <el-button
                v-if="sellAdviceFor(row).status === 'unfetched'"
                size="small"
                link
                type="primary"
                :loading="Boolean(store.singleFetchingKeys[row.valuationKey])"
                @click="onCheckSingleSell(row)"
              >
                查双价
              </el-button>
              <el-tooltip
                v-else
                placement="top"
                :content="formatSellAdviceTooltip(sellAdviceFor(row))"
              >
                <div class="sell-advice-cell" @click="store.activeView = 'sell-comparison'">
                  <el-tag
                    size="small"
                    :type="sellAdviceTagType(sellAdviceFor(row).status)"
                    :effect="sellAdviceTagEffect(sellAdviceFor(row).status)"
                    :class="sellAdviceTagClass(sellAdviceFor(row).status)"
                  >
                    {{ sellAdviceFor(row).shortLabel }}
                  </el-tag>
                  <span
                    v-if="sellAdviceFor(row).actionableExtraChaos > 0"
                    class="sell-advice-gain mono-num"
                  >
                    +{{ formatPrimary(sellAdviceFor(row).actionableExtraChaos) }}
                  </span>
                </div>
              </el-tooltip>
            </template>
          </template>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>

      <el-table-column width="86" align="right">
        <template #header>
          <span class="header-with-tip">
            <span>7日涨跌</span>
            <el-tooltip
              v-if="!store.isInternational && !store.hasAnyChange7dData"
              placement="top"
              content="国服 7 日涨跌需后端满 7 天完整历史快照后自动展示，未满观察窗期间保持空白不估算"
            >
              <el-icon class="header-tip-icon" aria-label="7日涨跌数据说明"><InfoFilled /></el-icon>
            </el-tooltip>
          </span>
        </template>
        <template #default="{ row }">
          <span
            v-if="hasValidChange7d(row.change7d)"
            class="mono-num"
            :class="changeClass(row.change7d)"
          >
            {{ Number(row.change7d) > 0 ? '+' : '' }}{{ Number(row.change7d).toFixed(1) }}%
          </span>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="152" align="right" fixed="right">
        <template #default="{ row }">
          <div class="row-actions">
            <el-button
              v-if="canLiveQuery(row)"
              size="small"
              link
              type="success"
              :loading="Boolean(store.liveQueryingKeys[row.valuationKey])"
              @click="onQueryLivePrice(row)"
            >
              查实价
            </el-button>
            <el-popover
              trigger="click"
              placement="left"
              :width="268"
              :fallback-placements="['top-end', 'bottom-end', 'right']"
              @show="prepareOverrideDraft(row)"
            >
              <template #reference>
                <el-button size="small" link type="primary">改价</el-button>
              </template>
              <div class="override-popover">
                <div class="override-popover__title">手动覆盖单价</div>
                <div class="override-popover__name">{{ row.zhName || row.name }}</div>
                <div class="override-popover__row">
                  <el-input-number
                    v-model="overrideDraftValue"
                    :min="0.01"
                    :precision="2"
                    :step="1"
                    size="small"
                    controls-position="right"
                    style="width: 132px"
                  />
                  <el-select v-model="overrideDraftUnit" size="small" style="width: 72px">
                    <el-option label="C" value="chaos" />
                    <el-option v-if="store.effectiveChaosPerDivine > 0" label="D" value="divine" />
                  </el-select>
                </div>
                <div class="override-popover__actions">
                  <el-button v-if="row.overridden" size="small" text type="warning" @click="clearOverride(row)">恢复行情价</el-button>
                  <el-button size="small" type="primary" @click="submitOverride(row)">保存</el-button>
                </div>
              </div>
            </el-popover>
            <el-button
              size="small"
              link
              :type="row.excluded ? 'success' : 'info'"
              @click="toggleExclude(row)"
            >
              {{ row.excluded ? '恢复' : '剔除' }}
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="store.filteredItems.length > pageSize" class="table-pagination">
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        :page-sizes="[25, 50, 100, 200]"
        layout="total, sizes, prev, pager, next"
        :total="store.filteredItems.length"
        small
        background
      />
    </div>
  </el-card>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CaretBottom, CaretTop, InfoFilled, Search } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { copyStashItemName } from '../copyItemName.js'
import {
  VALUATION_CATEGORIES,
  categoryColor,
  categoryLabel,
  formatCurrencyAmount,
  isLiveMarketLookupSupportedItem
} from '../../../../shared/stashValuation.js'

const store = useStashValuationStore()

const currentPage = ref(1)
const pageSize = ref(50)
const overrideDraftValue = ref(1)
const overrideDraftUnit = ref('chaos')

const categoryOptions = VALUATION_CATEGORIES
const sortColumns = [
  { key: 'totalChaos', label: '总价' },
  { key: 'unitChaos', label: '单价' },
  { key: 'stackSize', label: '数量' },
  { key: 'change7d', label: '7日涨跌' },
  { key: 'name', label: '名称' }
]

const availableTabs = computed(() => store.latestSnapshot?.selectedTabs || store.tabs || [])
const minUnitPreset = computed(() => Number(store.preferences.minUnitChaos || 0))
const hasActiveFilters = computed(() => (
  Boolean(store.search) ||
  store.selectedCategories.length > 0 ||
  store.filterTabIds.length > 0 ||
  store.confidenceFilter !== 'all' ||
  Number(store.preferences.minUnitChaos || 0) > 0
))

const pagedItems = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return store.filteredItems.slice(start, start + pageSize.value)
})

watch(
  () => [store.filteredItems.length, pageSize.value],
  () => {
    const maxPage = Math.max(1, Math.ceil(store.filteredItems.length / pageSize.value))
    if (currentPage.value > maxPage) currentPage.value = maxPage
  }
)

function toggleSort(key) {
  if (store.sortBy === key) {
    store.sortOrder = store.sortOrder === 'desc' ? 'asc' : 'desc'
  } else {
    store.sortBy = key
    store.sortOrder = key === 'name' ? 'asc' : 'desc'
  }
}

function onMinUnitChange(value) {
  void store.updatePreference({ minUnitChaos: Number(value) || 0 })
}

function resetAllFilters() {
  store.resetFilters()
  void store.updatePreference({ minUnitChaos: 0 })
}

function formatPrimary(chaos) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function formatSecondary(chaos) {
  const altUnit = store.preferences.displayUnit === 'divine' ? 'chaos' : 'divine'
  return formatCurrencyAmount(chaos, {
    unit: altUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function hasValidChange7d(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
}

function changeClass(value) {
  const num = Number(value)
  if (num > 0) return 'change-up'
  if (num < 0) return 'change-down'
  return 'muted'
}

function formatRefChaos(chaos) {
  const num = Number(chaos)
  if (!Number.isFinite(num) || num <= 0) return '0'
  return num >= 100 ? String(Math.round(num)) : Number(num.toFixed(1)).toString()
}

function rowClassName({ row }) {
  if (row.excluded) return 'is-excluded-row'
  if (row.effectivePendingBaseVerification) return 'is-pending-base-row'
  return ''
}

function formatFullTabBreakdown(parts) {
  return (parts || []).map((entry) => `${entry.tabName} ×${entry.stackSize}`).join('，')
}

function onIconError(event) {
  if (event?.target) event.target.style.visibility = 'hidden'
}

function onCopyItemName(target, ignoreSelection = false) {
  return copyStashItemName(target, {
    writeText: (text) => electronApi.clipboard.writeText(text),
    onSuccess: (message) => ElMessage.success(message),
    onError: (message) => ElMessage.error(message),
    ignoreSelection
  })
}

function prepareOverrideDraft(row) {
  const rate = store.effectiveChaosPerDivine
  if (store.preferences.displayUnit === 'divine' && rate > 0 && row.effectiveUnitChaos >= rate) {
    overrideDraftUnit.value = 'divine'
    overrideDraftValue.value = Number((row.effectiveUnitChaos / rate).toFixed(2)) || 1
  } else {
    overrideDraftUnit.value = 'chaos'
    overrideDraftValue.value = Number((row.effectiveUnitChaos || 1).toFixed(2))
  }
}

async function submitOverride(row) {
  const raw = Number(overrideDraftValue.value)
  if (!Number.isFinite(raw) || raw <= 0) {
    ElMessage.warning('请输入大于 0 的单价')
    return
  }
  const chaosValue = overrideDraftUnit.value === 'divine' && store.effectiveChaosPerDivine > 0
    ? raw * store.effectiveChaosPerDivine
    : raw
  try {
    await store.setOverride(row.valuationKey, chaosValue)
    ElMessage.success(`已更新「${row.zhName || row.name}」手动单价`)
  } catch (caught) {
    ElMessage.error(caught?.message || '保存手动单价失败')
  }
}

async function clearOverride(row) {
  try {
    await store.removeOverride(row.valuationKey)
    ElMessage.success(`已恢复「${row.zhName || row.name}」默认行情价`)
  } catch (caught) {
    ElMessage.error(caught?.message || '恢复单价失败')
  }
}

function canLiveQuery(row) {
  if (row.excluded || !isLiveMarketLookupSupportedItem(row)) return false
  if (row.effectiveConfidence === 'unpriced') return true
  return row.marketQuery?.kind === 'base' && row.effectiveConfidence === 'estimated'
}

async function onQueryLivePrice(row) {
  try {
    const res = await store.queryItemMarketPrice(row.valuationKey)
    if (!res) return
    const label = row.zhName || row.name
    if (res.status === 'no_listings' || res.noListings) {
      ElMessage.info(`「${label}」：${res.message || '当前市集暂未查到该物品在线挂单'}`)
      return
    }
    ElMessage.success(`已获取「${label}」本服参考价：${res.chaosValue} C（${res.listingCount} 个独立卖家）`)
  } catch (caught) {
    if (caught?.code === 'MARKET_PRICE_UNAVAILABLE') {
      ElMessage.warning(caught?.message || '未能从市集挂单中换算出有效的混沌石参考价')
      return
    }
    ElMessage.error(caught?.message || '查询本服实价失败')
  }
}

async function toggleExclude(row) {
  try {
    await store.setExcluded(row.valuationKey, !row.excluded)
  } catch (caught) {
    ElMessage.error(caught?.message || '更新剔除状态失败')
  }
}

function sellAdviceFor(row) {
  return store.sellComparisonByKey.get(row.valuationKey) || null
}

function sellAdviceTagType(status) {
  if (status === 'sell_divine') return 'warning'
  if (status === 'sell_chaos') return 'primary'
  if (status === 'even') return 'success'
  if (
    status === 'sell_chaos_safe' ||
    status === 'sell_divine_safe' ||
    status === 'both_low_liquidity' ||
    status === 'inverted' ||
    status === 'bid_depressed'
  ) {
    return 'danger'
  }
  if (
    status === 'ask_inflated' ||
    status === 'thin_depth' ||
    status === 'ask_only'
  ) {
    return 'warning'
  }
  return 'info'
}

function sellAdviceTagEffect(status) {
  if (status === 'sell_divine' || status === 'sell_chaos') return 'light'
  return 'plain'
}

function sellAdviceTagClass(status) {
  if (status === 'sell_chaos') return 'tag-sell-chaos'
  if (status === 'sell_divine') return 'tag-sell-divine'
  return ''
}

function formatSellAdviceTooltip(advice) {
  if (!advice) return ''
  const parts = [advice.badgeLabel]
  if (advice.mode === 'cn_orderbook') {
    if (advice.bidChaos) parts.push(`秒卖(买一)：${advice.bidRatioText}`)
    if (advice.askChaos) parts.push(`挂单(卖一)：${advice.askRatioText}`)
    if (advice.depthScore !== null && advice.depthScore !== undefined) {
      parts.push(`盘口深度：${advice.depthScore}/5`)
    }
    if (advice.reasonText) parts.push(advice.reasonText)
    return parts.join(' ｜ ')
  }
  if (advice.chaosUnitPrice) parts.push(`卖 C：${advice.chaosRatioText}`)
  if (advice.divineUnitPrice) {
    const equiv = advice.divineEquivChaos ? ` (≈${advice.divineEquivChaos.toFixed(1)} C)` : ''
    parts.push(`卖 D：${advice.divineRatioText}${equiv}`)
  }
  if (advice.reasonText) parts.push(advice.reasonText)
  return parts.join(' ｜ ')
}

async function onCheckSingleSell(row) {
  try {
    await store.fetchSingleItemSellComparison(row.valuationKey, { force: true })
    ElMessage.success(`已获取「${row.zhName || row.name}」C/D 双价`)
  } catch (caught) {
    ElMessage.error(caught?.message || '查询双价失败')
  }
}
</script>

<style scoped lang="less">
.valuation-table-card {
  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
}

.table-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.toolbar-search {
  flex: 1 1 220px;
  min-width: 200px;
}

.toolbar-select {
  width: 176px;
}

.toolbar-compact {
  width: 146px;
}

.option-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 8px;
}

.table-meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  color: var(--text-secondary);
}

.sort-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.sort-arrow {
  margin-left: 3px;
  font-size: 12px;
}

.item-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.item-icon {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  object-fit: contain;
  border-radius: 4px;
  background: color-mix(in srgb, var(--surface-2, #1f2329) 85%, transparent);
  padding: 2px;
}

.item-icon--placeholder {
  border: 1px dashed var(--border-base);
}

.item-titles {
  min-width: 0;
  flex: 1 1 auto;
}

.item-primary-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.item-name {
  font-weight: 600;
  color: var(--text-primary);
}

.item-name--copyable {
  cursor: pointer;
  border-radius: 3px;
  transition: color 0.15s ease;
  &:hover {
    color: var(--brand-color);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  &:focus-visible {
    outline: 1px solid var(--brand-color);
    outline-offset: 2px;
  }
}

.item-sub-copyable {
  cursor: pointer;
  border-radius: 3px;
  transition: color 0.15s ease;
  &:hover {
    color: var(--text-primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  &:focus-visible {
    outline: 1px solid var(--brand-color);
    outline-offset: 2px;
  }
}

.cat-tag {
  background: transparent;
}

.item-sub-line {
  font-size: 12px;
  line-height: 1.4;
  margin-top: 2px;
  word-break: break-word;
}

.tab-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.price-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.3;
}

.price-total {
  font-weight: 700;
  color: var(--text-primary);
}

.price-sub {
  font-size: 11px;
}

.sell-advice-cell {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  cursor: pointer;
}

.sell-advice-normal {
  font-size: 12px;
  cursor: pointer;
}

.sell-advice-gain {
  font-size: 11px;
  color: #22c55e;
  font-weight: 600;
}

.tag-sell-divine {
  --el-tag-text-color: var(--brand-color, #e6a23c);
  --el-tag-border-color: color-mix(in srgb, var(--brand-color, #e6a23c) 55%, transparent);
  --el-tag-bg-color: color-mix(in srgb, var(--brand-color, #e6a23c) 14%, transparent);
}

.tag-sell-chaos {
  --el-tag-text-color: var(--el-color-primary, #38bdf8);
  --el-tag-border-color: color-mix(in srgb, var(--el-color-primary, #38bdf8) 55%, transparent);
  --el-tag-bg-color: color-mix(in srgb, var(--el-color-primary, #38bdf8) 14%, transparent);
}

.mono-num {
  font-variant-numeric: tabular-nums;
}

.header-with-tip {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
}

.header-tip-icon {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  cursor: help;
}

.change-up {
  color: #22c55e;
  font-weight: 600;
}

.change-down {
  color: #ef4444;
  font-weight: 600;
}

.muted {
  color: var(--text-secondary);
}

.row-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.override-popover {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.override-popover__title {
  font-size: 13px;
  font-weight: 600;
}

.override-popover__name { overflow-wrap: anywhere; color: var(--text-secondary); font-size: 12px; }

.override-popover__row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.override-popover__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.table-pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}

.ref-price-inline,
.ref-price-hint {
  color: var(--el-color-warning, #e6a23c);
}

:deep(.is-excluded-row) {
  opacity: 0.55;
}

:deep(.is-pending-base-row td.el-table__cell) {
  background-color: color-mix(in srgb, var(--el-color-warning, #e6a23c) 7%, transparent);
}
</style>
