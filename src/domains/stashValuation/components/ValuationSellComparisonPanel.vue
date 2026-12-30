<template>
  <div class="sell-comparison-panel">
    <!-- 顶部控制与基准汇率区 -->
    <el-card shadow="never" class="sell-control-card">
      <div class="sell-control-bar">
        <div class="sell-control-bar__left">
          <div class="control-group">
            <span class="control-label">{{ isCnOrderbook ? '价值门槛' : '拉取门槛' }}</span>
            <el-select
              :model-value="minTotalChaos"
              size="small"
              class="threshold-select"
              :disabled="store.comparingSell"
              @change="onMinTotalChange"
            >
              <el-option label="不限总价" :value="0" />
              <el-option label="总价 ≥ 10 C" :value="10" />
              <el-option label="总价 ≥ 20 C" :value="20" />
              <el-option label="总价 ≥ 50 C" :value="50" />
              <el-option label="总价 ≥ 100 C" :value="100" />
            </el-select>
            <span class="muted control-hint">
              命中 <strong>{{ store.sellComparisonEligibleCount }}</strong> 种交易所物品
            </span>
          </div>

          <div class="control-divider" />

          <div class="control-group">
            <span class="control-label">参考汇率 1 D =</span>
            <el-input-number
              :model-value="displayRateInput"
              :min="1"
              :max="100000"
              :precision="1"
              :step="1"
              size="small"
              controls-position="right"
              class="rate-input"
              @change="onCustomRateChange"
            />
            <span class="control-label">C</span>
            <template v-if="isCustomRateActive">
              <el-tag size="small" type="warning" effect="plain">已微调</el-tag>
              <el-button size="small" text type="primary" @click="onResetCustomRate">
                恢复行情 ({{ formatRate(store.effectiveChaosPerDivine) }})
              </el-button>
            </template>
            <span v-else class="muted control-hint">
              {{ isCnOrderbook ? '用于 D 折算' : '来源 poe.ninja，微调后实时重算' }}
            </span>
          </div>
        </div>

        <div class="sell-control-bar__actions">
          <template v-if="isCnOrderbook">
            <el-button
              type="primary"
              :loading="store.refreshingPrices"
              :disabled="store.scanning || store.isCnIsolatedCurrencyLeague"
              @click="onRefreshCnOrderbook"
            >
              刷新盘口
            </el-button>
          </template>
          <template v-else>
            <el-button
              v-if="store.comparingSell"
              type="danger"
              plain
              @click="store.cancelSellComparison"
            >
              取消分析
            </el-button>
            <el-button
              v-else-if="store.sellComparisonSummary.fetchedCount > 0"
              :disabled="!canAnalyze"
              @click="onRunComparison(true)"
            >
              强制刷新双价
            </el-button>
            <el-button
              type="primary"
              :loading="store.comparingSell"
              :disabled="!canAnalyze"
              @click="onRunComparison(false)"
            >
              {{ store.sellComparisonSummary.fetchedCount > 0 ? '补全并分析差价' : '分析出售差价' }}
            </el-button>
          </template>
        </div>
      </div>

      <el-alert
        v-if="isCnOrderbook && store.isCnIsolatedCurrencyLeague"
        class="compare-warning"
        type="info"
        :closable="false"
        show-icon
        :title="`当前赛季「${store.league}」不套用挑战赛季浮士德通货盘口，暂无法检测盘口风险`"
      />

      <div v-if="store.comparingSell && store.compareProgress" class="compare-progress">
        <div class="compare-progress__text">
          <span>
            正在拉取 poe.ninja C/D 双交易对 ({{ store.compareProgress.current || 0 }}/{{ store.compareProgress.total || 1 }})：
            {{ store.compareProgress.detail || '' }}
          </span>
          <span class="mono-num">{{ compareProgressPct }}%</span>
        </div>
        <el-progress :percentage="compareProgressPct" :stroke-width="6" :show-text="false" />
      </div>

      <el-alert
        v-if="store.sellCompareWarnings.length"
        class="compare-warning"
        type="warning"
        :closable="true"
        show-icon
        :title="`部分物品双价拉取失败（不影响已完成项）：${store.sellCompareWarnings.slice(0, 3).join('；')}`"
        @close="store.sellCompareWarnings = []"
      />
    </el-card>

    <!-- 国服：极紧凑一行异常盘口摘要条 -->
    <div
      v-if="isCnOrderbook && !store.isCnIsolatedCurrencyLeague && store.sellComparisonSummary.fetchedCount > 0"
      class="cn-risk-strip"
    >
      <template v-if="store.sellComparisonSummary.riskCount > 0">
        <div class="cn-risk-strip__main">
          <span class="cn-risk-dot" aria-hidden="true" />
          <span class="cn-risk-strip__headline">
            发现 <strong class="mono-num cn-risk-count">{{ store.sellComparisonSummary.riskCount }}</strong> 项异常盘口
          </span>
          <span v-if="store.sellComparisonSummary.riskTotalChaos > 0" class="muted mono-num cn-risk-strip__total">
            涉及约 {{ formatPrimary(store.sellComparisonSummary.riskTotalChaos) }}
          </span>
          <span class="cn-risk-strip__sep" aria-hidden="true">·</span>
          <div class="cn-risk-strip__chips">
            <button
              v-for="item in cnRiskBreakdownChips"
              :key="item.status"
              type="button"
              class="cn-risk-chip"
              :class="[
                `cn-risk-chip--${item.tone}`,
                { 'is-active': store.sellCompareStatusFilter === item.status }
              ]"
              @click="toggleQuickStatus(item.status)"
            >
              <span>{{ item.label }}</span>
              <strong class="mono-num">{{ item.count }}</strong>
            </button>
          </div>
        </div>
        <el-button
          size="small"
          :type="store.sellCompareStatusFilter === 'risk_only' ? 'primary' : 'default'"
          :plain="store.sellCompareStatusFilter !== 'risk_only'"
          @click="toggleQuickStatus('risk_only')"
        >
          {{ store.sellCompareStatusFilter === 'risk_only' ? '显示全部' : `仅看异常 (${store.sellComparisonSummary.riskCount})` }}
        </el-button>
      </template>
      <div v-else class="cn-risk-strip__ok muted">
        已扫描 <strong class="mono-num">{{ store.sellComparisonSummary.fetchedCount }}</strong> 种交易所物品，当前未发现异常盘口
      </div>
    </div>

    <!-- 国际服：4 列收益概览 KPI 卡 -->
    <el-row v-if="!isCnOrderbook" class="app-grid sell-kpi-grid" :gutter="16">
      <el-col :xs="24" :sm="12" :lg="6">
        <el-card shadow="never" class="kpi-card kpi-card--primary">
          <div class="kpi-card__label">
            <span>立即可多赚差价</span>
            <el-tag size="small" type="success" effect="plain">
              {{ store.sellComparisonSummary.actionableCount }} 种
            </el-tag>
          </div>
          <div class="kpi-card__value mono-num extra-gain">
            +{{ formatPrimary(store.sellComparisonSummary.actionableExtraChaos) }}
          </div>
          <div class="kpi-card__sub muted mono-num">
            +{{ formatSecondary(store.sellComparisonSummary.actionableExtraChaos) }} · 仅计已达 1 D 且高流动项
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6">
        <el-card shadow="never" class="kpi-card kpi-card--clickable" @click="toggleQuickStatus('sell_divine')">
          <div class="kpi-card__label">
            <span>推荐卖神圣石 (D)</span>
            <el-tag size="small" type="warning" effect="plain" class="tag-sell-divine">卖 D 更赚</el-tag>
          </div>
          <div class="kpi-card__value mono-num">
            {{ store.sellComparisonSummary.sellDivineCount }} 种
          </div>
          <div class="kpi-card__sub muted mono-num">
            预计到手约 {{ store.sellComparisonSummary.recommendedDivineTotal.toFixed(2) }} D
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6">
        <el-card shadow="never" class="kpi-card kpi-card--clickable" @click="toggleQuickStatus('sell_chaos')">
          <div class="kpi-card__label">
            <span>推荐卖混沌石 (C)</span>
            <el-tag size="small" effect="plain" class="tag-sell-chaos">卖 C 更赚</el-tag>
          </div>
          <div class="kpi-card__value mono-num">
            {{ store.sellComparisonSummary.sellChaosCount }} 种
          </div>
          <div class="kpi-card__sub muted mono-num">
            预计到手约 {{ Math.round(store.sellComparisonSummary.recommendedChaosTotal).toLocaleString() }} C
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6">
        <el-card shadow="never" class="kpi-card kpi-card--clickable" @click="toggleQuickStatus('hold_for_divine')">
          <div class="kpi-card__label">
            <span>待攒 1 D / 风控拦截</span>
            <el-tag size="small" type="info" effect="plain">
              已查 {{ store.sellComparisonSummary.fetchedCount }}/{{ store.sellComparisonSummary.comparableCount }}
            </el-tag>
          </div>
          <div class="kpi-card__value mono-num">
            {{ store.sellComparisonSummary.holdForDivineCount }} / {{ store.sellComparisonSummary.guardedCount }}
          </div>
          <div class="kpi-card__sub muted mono-num">
            待攒项潜在差价 +{{ formatPrimary(store.sellComparisonSummary.potentialHoldExtraChaos) }}
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 国际服：待售清单汇总条 -->
    <el-card
      v-if="!isCnOrderbook && store.sellComparisonSummary.fetchedCount > 0"
      shadow="never"
      class="sell-list-bar"
      :class="{ 'is-active': store.sellComparisonSummary.selected.count > 0 }"
    >
      <div class="sell-list-bar__inner">
        <div v-if="store.sellComparisonSummary.selected.count > 0" class="sell-list-bar__metrics">
          <el-tag type="primary" effect="dark" size="small">
            待售清单 · {{ store.sellComparisonSummary.selected.count }} 种
          </el-tag>
          <span class="sell-list-metric">
            预计到手：
            <strong class="mono-num divine-text">{{ store.sellComparisonSummary.selected.receiveDivine.toFixed(2) }} D</strong>
            <span class="muted"> + </span>
            <strong class="mono-num chaos-text">{{ Math.round(store.sellComparisonSummary.selected.receiveChaos).toLocaleString() }} C</strong>
            <span class="muted mono-num">
              (合 {{ formatPrimary(store.sellComparisonSummary.selected.totalEquivChaos) }})
            </span>
          </span>
          <span class="sell-list-metric">
            相比选错通货多赚：
            <strong class="mono-num extra-gain">
              +{{ formatPrimary(store.sellComparisonSummary.selected.extraChaos) }}
            </strong>
            <span class="muted mono-num">
              (+{{ formatSecondary(store.sellComparisonSummary.selected.extraChaos) }})
            </span>
          </span>
          <span v-if="store.sellComparisonSummary.selected.holdCount > 0" class="muted sell-list-note">
            注：含 {{ store.sellComparisonSummary.selected.holdCount }} 种不足 1 D 项（按立即卖 C 计入）
          </span>
        </div>
        <div v-else class="sell-list-bar__empty muted">
          勾选下方任意待出售物品，可实时统计本次变现预计到手 D + C 以及相对盲卖多赚的总差价。
        </div>
        <div class="sell-list-bar__actions">
          <el-button
            size="small"
            plain
            type="primary"
            :disabled="store.sellComparisonSummary.actionableCount === 0"
            @click="store.selectAllActionableSellItems()"
          >
            勾选全部有差价项 ({{ store.sellComparisonSummary.actionableCount }})
          </el-button>
          <el-button
            v-if="store.sellComparisonSummary.selected.count > 0"
            size="small"
            text
            @click="store.clearSellSelection()"
          >
            清空勾选
          </el-button>
        </div>
      </div>
    </el-card>

    <!-- 比价主表格 -->
    <el-card shadow="never" class="sell-table-card">
      <div class="table-toolbar">
        <el-input
          v-model="store.sellCompareSearch"
          class="toolbar-search"
          clearable
          placeholder="搜索中/英文物品名或仓库页..."
          :prefix-icon="Search"
        />
        <el-select
          v-model="store.sellCompareStatusFilter"
          class="toolbar-status"
          :placeholder="isCnOrderbook ? '筛选盘口状态' : '筛选推荐状态'"
        >
          <el-option label="全部状态" value="all" />
          <template v-if="isCnOrderbook">
            <el-option label="仅异常盘口" value="risk_only" />
            <el-option label="买单压价" value="bid_depressed" />
            <el-option label="卖单虚高" value="ask_inflated" />
            <el-option label="盘口倒挂" value="inverted" />
            <el-option label="盘口偏薄" value="thin_depth" />
            <el-option label="无买单（仅可挂单）" value="ask_only" />
            <el-option label="盘口正常" value="normal" />
            <el-option label="暂无盘口" value="no_data" />
          </template>
          <template v-else>
            <el-option label="立即可多赚（卖 D / 卖 C）" value="actionable" />
            <el-option label="推荐卖神圣石 (D)" value="sell_divine" />
            <el-option label="推荐卖混沌石 (C)" value="sell_chaos" />
            <el-option label="需攒够 1 D" value="hold_for_divine" />
            <el-option label="差不多 / 均可" value="even" />
            <el-option label="低流动风控项" value="guarded" />
            <el-option label="尚未拉取双价" value="unfetched" />
          </template>
        </el-select>
        <div class="sort-pills">
          <span class="muted">排序：</span>
          <el-button
            v-for="col in sortColumns"
            :key="col.key"
            size="small"
            :type="store.sellCompareSortBy === col.key ? 'primary' : 'default'"
            :plain="store.sellCompareSortBy !== col.key"
            @click="toggleSort(col.key)"
          >
            {{ col.label }}
            <el-icon v-if="store.sellCompareSortBy === col.key" class="sort-arrow">
              <CaretBottom v-if="store.sellCompareSortOrder === 'desc'" />
              <CaretTop v-else />
            </el-icon>
          </el-button>
        </div>
      </div>

      <el-empty
        v-if="!store.latestSnapshot?.items?.length"
        :description="isCnOrderbook ? '请先盘点仓库资产，再查看浮士德盘口风险。' : '请先盘点仓库资产，再进行 C/D 出售差价分析。'"
      />
      <el-table
        v-else
        :data="pagedRows"
        size="small"
        stripe
        class="sell-table"
        :empty-text="isCnOrderbook ? '当前筛选条件下暂无交易所物品' : '当前筛选条件下暂无可比价的交易所资产'"
      >
        <!-- 国际服：自定义跨页稳定勾选列 -->
        <el-table-column v-if="!isCnOrderbook" width="36" align="center">
          <template #header>
            <el-checkbox
              :model-value="allCurrentPageSelected"
              :indeterminate="someCurrentPageSelected"
              aria-label="全选当前页待售物品"
              @change="onToggleCurrentPageSelection"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedSet.has(row.valuationKey)"
              :disabled="row.status === 'unfetched' || row.status === 'no_data'"
              aria-label="勾选加入待售清单"
              @change="() => store.toggleSellSelection(row.valuationKey)"
            />
          </template>
        </el-table-column>

        <el-table-column label="物品" min-width="168">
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
                  <el-tooltip :content="`点击复制${isCnOrderbook ? '物品名' : '英文名'}：${row.name}`" placement="top">
                    <button
                      type="button"
                      class="item-name item-name--copyable"
                      @click.stop="onCopyItemName(row)"
                    >
                      {{ row.zhName || row.name }}
                    </button>
                  </el-tooltip>
                  <el-tag
                    size="small"
                    effect="plain"
                    class="cat-tag"
                    :style="{ borderColor: categoryColor(row.category), color: categoryColor(row.category) }"
                  >
                    {{ categoryLabel(row.category) }}
                  </el-tag>
                </div>
                <div class="item-sub-line muted">
                  <span
                    v-if="(row.zhName && row.zhName !== row.name) || (isCnOrderbook && row.engname && row.engname !== row.name)"
                    class="item-sub-copyable"
                    :title="`点击复制物品名：${row.name}`"
                    @click.stop="onCopyItemName(row)"
                  >
                    {{ isCnOrderbook ? row.engname : row.name }}
                  </span>
                  <span v-if="row.tabBreakdown?.length" class="item-tabs-inline">
                    {{ ((row.zhName && row.zhName !== row.name) || (isCnOrderbook && row.engname && row.engname !== row.name)) ? ' · ' : '' }}
                    {{ row.tabBreakdown.slice(0, 2).map((t) => `${t.tabName}×${t.stackSize}`).join(' / ') }}
                  </span>
                </div>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="数量" width="50" align="right">
          <template #default="{ row }">
            <span class="mono-num">{{ row.stackSize.toLocaleString() }}</span>
          </template>
        </el-table-column>

        <el-table-column label="总价" width="88" align="right">
          <template #default="{ row }">
            <div class="price-cell">
              <div class="price-total mono-num">
                {{ row.effectiveTotalChaos > 0 ? formatValuationPrimary(row.effectiveTotalChaos) : '—' }}
              </div>
              <div v-if="row.effectiveTotalChaos > 0 && store.effectiveChaosPerDivine > 0" class="price-sub muted mono-num">
                {{ formatValuationSecondary(row.effectiveTotalChaos) }}
              </div>
            </div>
          </template>
        </el-table-column>

        <template v-if="isCnOrderbook">
          <el-table-column label="秒卖价（买一）" min-width="136" align="right">
            <template #default="{ row }">
              <div v-if="row.bidChaos" class="pair-cell">
                <div class="pair-ratio mono-num">{{ row.bidRatioText }}</div>
                <div class="pair-sub mono-num">
                  <span>合 {{ formatChaosVal(row.totalChaosIfInstantSell) }}</span>
                  <span
                    v-if="row.depthScore !== null && row.depthScore !== undefined"
                    class="pair-vol"
                    :class="row.depthScore >= 2 ? 'muted' : 'vol-warn'"
                  >
                    · 深度{{ row.depthScore }}/5
                  </span>
                </div>
              </div>
              <span v-else class="muted">无买单</span>
            </template>
          </el-table-column>

          <el-table-column label="挂单价（卖一）" min-width="142" align="right">
            <template #default="{ row }">
              <div v-if="row.askChaos" class="pair-cell">
                <div class="pair-ratio mono-num">{{ row.askRatioText }}</div>
                <div class="pair-sub mono-num">
                  <span>合 {{ formatChaosVal(row.totalChaosIfListSell) }}</span>
                  <span v-if="row.totalDivineIfListSell > 0" class="muted">
                    · {{ row.totalDivineIfListSell.toFixed(2) }} D
                  </span>
                </div>
              </div>
              <span v-else class="muted">无卖单</span>
            </template>
          </el-table-column>
        </template>

        <template v-else>
          <el-table-column label="卖 C 行情" min-width="126" align="right">
            <template #default="{ row }">
              <div v-if="row.chaosUnitPrice" class="pair-cell">
                <div class="pair-ratio mono-num">{{ row.chaosRatioText }}</div>
                <div class="pair-sub mono-num">
                  <span>合 {{ formatChaosVal(row.totalChaosIfSoldForChaos) }}</span>
                  <span class="pair-vol" :class="row.chaosLiquid ? 'muted' : 'vol-warn'">
                    · 量{{ formatVolume(row.chaosVolume) }}{{ row.chaosLiquid ? '' : '(低)' }}
                  </span>
                </div>
              </div>
              <span v-else class="muted">{{ row.status === 'unfetched' ? '未查询' : '无 C 交易对' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="卖 D 行情" min-width="140" align="right">
            <template #default="{ row }">
              <div v-if="row.divineUnitPrice" class="pair-cell">
                <div class="pair-ratio mono-num">
                  {{ row.divineRatioText }}
                  <span v-if="row.divineEquivChaos" class="muted pair-equiv">
                    (≈{{ formatCompactNumber(row.divineEquivChaos) }}C)
                  </span>
                </div>
                <div class="pair-sub mono-num">
                  <span>合 {{ row.totalDivineIfSoldForDivine.toFixed(2) }} D</span>
                  <span class="pair-vol" :class="row.divineLiquid ? 'muted' : 'vol-warn'">
                    · 量{{ formatVolume(row.divineVolume) }}{{ row.divineLiquid ? '' : '(低)' }}
                  </span>
                </div>
              </div>
              <span v-else class="muted">{{ row.status === 'unfetched' ? '未查询' : '无 D 交易对' }}</span>
            </template>
          </el-table-column>
        </template>

        <el-table-column :label="isCnOrderbook ? '盘口风险' : '推荐与差价'" :min-width="isCnOrderbook ? 196 : 156" align="right">
          <template #default="{ row }">
            <div v-if="isCnOrderbook" class="recommend-cell">
              <template v-if="row.isRisk">
                <el-tooltip :content="row.reasonText" placement="top">
                  <el-tag
                    size="small"
                    :type="statusTagType(row.status)"
                    effect="plain"
                  >
                    {{ row.badgeLabel }}
                  </el-tag>
                </el-tooltip>
                <div class="recommend-diff mono-num" :class="cnRiskHintClass(row.status)">
                  <span>{{ row.riskHint }}</span>
                  <span v-if="showCnSpreadInHint(row)" class="cn-hint-spread">
                    ({{ formatSignedSpread(row.rawSpreadPct) }})
                  </span>
                </div>
              </template>
              <template v-else-if="row.status === 'normal'">
                <el-tooltip :content="row.reasonText" placement="top">
                  <div class="cn-normal-cell">
                    <span class="muted">正常</span>
                    <span v-if="row.hasSpread" class="cn-normal-spread muted mono-num">
                      {{ formatSignedSpread(row.rawSpreadPct) }}
                    </span>
                  </div>
                </el-tooltip>
              </template>
              <span v-else class="muted">暂无盘口</span>
            </div>

            <div v-else class="recommend-cell">
              <el-tooltip :content="row.reasonText || '点击右侧「查双价」获取该物品 C/D 实时交易对'" placement="top">
                <el-tag
                  size="small"
                  :type="statusTagType(row.status)"
                  :effect="statusTagEffect(row.status)"
                  :class="statusTagClass(row.status)"
                >
                  {{ row.badgeLabel }}
                </el-tag>
              </el-tooltip>
              <div v-if="row.actionableExtraChaos > 0" class="recommend-diff mono-num extra-gain">
                多赚 +{{ formatPrimary(row.actionableExtraChaos) }}
              </div>
              <div v-else-if="row.status === 'hold_for_divine'" class="recommend-diff muted mono-num">
                差 {{ row.shortfallForOneDivine }} 个 · 潜在 +{{ formatPrimary(row.potentialExtraChaos) }}
              </div>
              <div v-else-if="row.liquidityGuarded" class="recommend-diff vol-warn mono-num">
                已防低流动虚高 ({{ row.rawSpreadPct.toFixed(0) }}%)
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="76" align="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button
                v-if="isCnOrderbook"
                size="small"
                link
                type="primary"
                class="fetch-pair-btn"
                @click.stop="onCopyItemName(row, true)"
              >
                复制名
              </el-button>
              <el-button
                v-else
                size="small"
                link
                type="primary"
                class="fetch-pair-btn"
                :loading="Boolean(store.singleFetchingKeys[row.valuationKey])"
                @click="onFetchSingle(row)"
              >
                {{ row.status === 'unfetched' ? '查双价' : '刷新' }}
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="store.sellComparisonRows.length > pageSize" class="table-pagination">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="[25, 50, 100]"
          layout="total, sizes, prev, pager, next"
          :total="store.sellComparisonRows.length"
          small
          background
        />
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CaretBottom, CaretTop, Search } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { copyStashItemName } from '../copyItemName.js'
import {
  categoryColor,
  categoryLabel,
  formatCurrencyAmount
} from '../../../../shared/stashValuation.js'
import {
  SELL_COMPARISON_DEFAULTS,
  formatCompactNumber
} from '../../../../shared/stashSellComparison.js'

const store = useStashValuationStore()
const isCnOrderbook = computed(() => store.sellComparisonMode === 'cn_orderbook')

const currentPage = ref(1)
const pageSize = ref(50)

const sortColumns = computed(() => (
  isCnOrderbook.value
    ? [
        { key: 'riskPriority', label: '风险优先' },
        { key: 'totalChaos', label: '总价' },
        { key: 'spreadPct', label: '价差比例' },
        { key: 'name', label: '名称' }
      ]
    : [
        { key: 'totalChaos', label: '总价' },
        { key: 'extraChaos', label: '立即可多赚' },
        { key: 'spreadPct', label: '价差比例' },
        { key: 'name', label: '名称' }
      ]
))

const cnRiskBreakdownChips = computed(() => {
  const s = store.sellComparisonSummary
  if (!isCnOrderbook.value || !s) return []
  return [
    { status: 'bid_depressed', label: '买单压价', count: s.bidDepressedCount || 0, tone: 'danger' },
    { status: 'ask_inflated', label: '卖单虚高', count: s.askInflatedCount || 0, tone: 'warning' },
    { status: 'inverted', label: '盘口倒挂', count: s.invertedCount || 0, tone: 'danger' },
    { status: 'thin_depth', label: '盘口偏薄', count: s.thinDepthCount || 0, tone: 'warning' },
    { status: 'ask_only', label: '无买单', count: s.askOnlyCount || 0, tone: 'warning' }
  ].filter((item) => item.count > 0)
})

const minTotalChaos = computed(() =>
  Number(store.preferences.sellCompareMinTotalChaos ?? SELL_COMPARISON_DEFAULTS.defaultMinTotalChaos)
)

const isCustomRateActive = computed(() => {
  const custom = Number(store.preferences.sellCompareCustomRate)
  return Number.isFinite(custom) && custom > 0
})

const displayRateInput = computed(() => {
  const val = Number(store.effectiveSellChaosPerDivine || 0)
  return val > 0 ? Number(val.toFixed(1)) : 1
})

const canAnalyze = computed(() =>
  Boolean(store.latestSnapshot?.items?.length) && store.sellComparisonEligibleCount > 0 && !store.scanning
)

const compareProgressPct = computed(() => {
  const p = store.compareProgress
  if (!p) return 0
  if (p.phase === 'sell-comparison-done') return 100
  const total = Math.max(1, Number(p.total) || 1)
  const current = Math.min(total, Math.max(0, Number(p.current) || 0))
  return Math.round((current / total) * 100)
})

const selectedSet = computed(() => new Set(store.selectedSellKeys || []))

const pagedRows = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return store.sellComparisonRows.slice(start, start + pageSize.value)
})

const selectablePageKeys = computed(() =>
  pagedRows.value
    .filter((row) => row.status !== 'unfetched' && row.status !== 'no_data')
    .map((row) => row.valuationKey)
)

const allCurrentPageSelected = computed(() => (
  selectablePageKeys.value.length > 0 &&
  selectablePageKeys.value.every((key) => selectedSet.value.has(key))
))

const someCurrentPageSelected = computed(() => {
  if (!selectablePageKeys.value.length) return false
  const hit = selectablePageKeys.value.filter((key) => selectedSet.value.has(key)).length
  return hit > 0 && hit < selectablePageKeys.value.length
})

watch(
  () => [store.sellComparisonRows.length, pageSize.value],
  () => {
    const maxPage = Math.max(1, Math.ceil(store.sellComparisonRows.length / pageSize.value))
    if (currentPage.value > maxPage) currentPage.value = maxPage
  }
)

function toggleSort(key) {
  if (store.sellCompareSortBy === key) {
    store.sellCompareSortOrder = store.sellCompareSortOrder === 'desc' ? 'asc' : 'desc'
  } else {
    store.sellCompareSortBy = key
    store.sellCompareSortOrder = key === 'name' ? 'asc' : 'desc'
  }
}

function toggleQuickStatus(status) {
  store.sellCompareStatusFilter = store.sellCompareStatusFilter === status ? 'all' : status
}

function onToggleCurrentPageSelection(checked) {
  const next = new Set(store.selectedSellKeys || [])
  for (const key of selectablePageKeys.value) {
    if (checked) next.add(key)
    else next.delete(key)
  }
  store.setSellSelection([...next])
}

function onMinTotalChange(value) {
  void store.updateSellCompareMinTotalChaos(Number(value) || 0)
}

function onCustomRateChange(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return
  if (store.effectiveChaosPerDivine > 0 && Math.abs(num - store.effectiveChaosPerDivine) < 0.05) {
    void store.resetSellCompareCustomRate()
    return
  }
  void store.updateSellCompareCustomRate(num)
}

function onResetCustomRate() {
  void store.resetSellCompareCustomRate()
}

async function onRefreshCnOrderbook() {
  try {
    const data = await store.refreshPrices()
    if (data?.priceStatus?.fromCache) {
      ElMessage.info('国服盘口快照仍在缓存有效期内（30 秒冷却），未重新拉取')
      return
    }
    ElMessage.success(data?.latestSnapshot ? '已刷新国服浮士德最新盘口' : '已刷新国服行情缓存（尚未盘点仓库）')
  } catch (caught) {
    ElMessage.error(caught?.message || '刷新国服盘口失败')
  }
}

async function onRunComparison(force = false) {
  try {
    const data = await store.fetchSellComparison({ force })
    const stats = data?.stats
    if (stats) {
      ElMessage.success(
        `分析完成：共 ${stats.requested} 种（新拉取 ${stats.fetchedCount}，缓存命中 ${stats.cachedCount}）`
      )
    }
  } catch (caught) {
    if (caught?.code === 'SCAN_CANCELLED') {
      ElMessage.info('已取消本次出售差价分析')
      return
    }
    ElMessage.error(caught?.message || '拉取 C/D 双交易对报价失败')
  }
}

async function onFetchSingle(row) {
  try {
    await store.fetchSingleItemSellComparison(row.valuationKey, { force: true })
    ElMessage.success(`已更新「${row.zhName || row.name}」C/D 双价`)
  } catch (caught) {
    ElMessage.error(caught?.message || '单行查询双价失败')
  }
}

async function onCopyItemName(row, ignoreSelection = false) {
  const text = String(row?.name || row?.zhName || '').trim()
  return copyStashItemName(text, {
    writeText: (value) => electronApi.clipboard.writeText(value),
    onSuccess: (message) => ElMessage.success(message),
    onError: (message) => ElMessage.error(message),
    ignoreSelection
  })
}

function formatPrimary(chaos) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: store.effectiveSellChaosPerDivine
  })
}

function formatSecondary(chaos) {
  const altUnit = store.preferences.displayUnit === 'divine' ? 'chaos' : 'divine'
  return formatCurrencyAmount(chaos, {
    unit: altUnit,
    chaosPerDivine: store.effectiveSellChaosPerDivine
  })
}

function formatValuationPrimary(chaos) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function formatValuationSecondary(chaos) {
  const altUnit = store.preferences.displayUnit === 'divine' ? 'chaos' : 'divine'
  return formatCurrencyAmount(chaos, {
    unit: altUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function formatRate(rate) {
  const num = Number(rate || 0)
  return num > 0 ? `${Math.round(num)} C` : '—'
}

function formatChaosVal(val) {
  const num = Number(val || 0)
  return num >= 100 ? `${Math.round(num).toLocaleString()} C` : `${num.toFixed(1)} C`
}

function formatVolume(volChaos) {
  const num = Number(volChaos || 0)
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k C`
  if (num >= 1000) return `${(num / 1000).toFixed(2)}k C`
  return `${Math.round(num)} C`
}

function statusTagType(status) {
  if (status === 'sell_divine') return 'warning'
  if (status === 'sell_chaos') return 'primary'
  if (status === 'hold_for_divine') return 'info'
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

function statusTagEffect(status) {
  if (status === 'sell_divine' || status === 'sell_chaos') return 'light'
  return 'plain'
}

function statusTagClass(status) {
  if (status === 'sell_divine') return 'tag-sell-divine'
  if (status === 'sell_chaos') return 'tag-sell-chaos'
  return ''
}

function cnRiskHintClass(status) {
  if (status === 'inverted' || status === 'bid_depressed') return 'risk-danger'
  return 'vol-warn'
}

function showCnSpreadInHint(row) {
  return Boolean(
    row?.hasSpread &&
    (row.status === 'bid_depressed' || row.status === 'ask_inflated' || row.status === 'inverted')
  )
}

function formatSignedSpread(pct) {
  const num = Number(pct)
  if (!Number.isFinite(num)) return ''
  if (Math.abs(num) < 0.05) return '0%'
  const rounded = Math.abs(num) >= 10 ? num.toFixed(0) : num.toFixed(1)
  return num > 0 ? `+${rounded}%` : `${rounded}%`
}

function onIconError(event) {
  if (event?.target) event.target.style.visibility = 'hidden'
}
</script>

<style scoped lang="less">
.sell-comparison-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sell-control-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.sell-control-bar__left,
.sell-control-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.control-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.control-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.control-hint {
  font-size: 12px;
}

.control-divider {
  width: 1px;
  height: 18px;
  background: var(--border-base);
}

.threshold-select {
  width: 132px;
}

.rate-input {
  width: 108px;
}

.compare-progress {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.compare-progress__text {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.compare-warning {
  margin-top: 12px;
}

.kpi-card {
  height: 100%;
  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  &--primary {
    border-color: color-mix(in srgb, #22c55e 45%, var(--border-base));
  }
  &--clickable {
    cursor: pointer;
    transition: border-color 0.15s ease;
    &:hover {
      border-color: var(--brand-color);
    }
  }
}

.kpi-card__label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.kpi-card__value {
  font-size: 22px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
}

.kpi-card__sub {
  font-size: 12px;
}

.sell-list-bar {
  transition: border-color 0.15s ease;
  &.is-active {
    border-color: color-mix(in srgb, var(--brand-color) 60%, var(--border-base));
    background: color-mix(in srgb, var(--brand-color) 6%, var(--surface-1, transparent));
  }
  :deep(.el-card__body) {
    padding: 12px 16px;
  }
}

.sell-list-bar__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.sell-list-bar__metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 13px;
}

.sell-list-bar__empty {
  font-size: 13px;
}

.sell-list-bar__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sell-list-note {
  font-size: 12px;
}

.sell-table-card {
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
  min-width: 190px;
}

.toolbar-status {
  width: 185px;
}

.sort-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: 13px;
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
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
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
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: color 0.15s ease;
  &:hover {
    color: var(--brand-color);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}

.item-sub-copyable {
  cursor: pointer;
  &:hover {
    color: var(--text-primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}

.cat-tag {
  background: transparent;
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

.item-sub-line {
  font-size: 12px;
  line-height: 1.4;
  margin-top: 2px;
  word-break: break-word;
}

.pair-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.35;
}

.pair-ratio {
  font-weight: 600;
  color: var(--text-primary);
}

.pair-equiv {
  font-weight: 400;
  font-size: 11px;
}

.pair-sub {
  font-size: 11px;
  color: var(--text-secondary);
}

.cn-risk-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--border-base);
  border-radius: 6px;
  background: var(--surface-1, var(--el-bg-color-overlay));
  font-size: 13px;
}

.cn-risk-strip__main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.cn-risk-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
  flex: 0 0 7px;
}

.cn-risk-strip__headline {
  color: var(--text-primary);
}

.cn-risk-count {
  color: #f59e0b;
}

.cn-risk-strip__total,
.cn-risk-strip__sep {
  font-size: 12px;
  color: var(--text-secondary);
}

.cn-risk-strip__chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.cn-risk-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
  &:hover {
    color: var(--text-primary);
    border-color: var(--text-secondary);
  }
  &--danger strong {
    color: #ef4444;
  }
  &--warning strong {
    color: #f59e0b;
  }
  &.is-active {
    color: var(--text-primary);
    border-color: var(--brand-color, #e6a23c);
    background: color-mix(in srgb, var(--brand-color, #e6a23c) 12%, transparent);
  }
}

.cn-risk-strip__ok {
  font-size: 13px;
}

.risk-danger {
  color: #ef4444;
  font-weight: 600;
}

.cn-hint-spread {
  margin-left: 3px;
  font-weight: 500;
  opacity: 0.9;
}

.cn-normal-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  font-size: 12px;
}

.cn-normal-spread {
  font-size: 11px;
  opacity: 0.78;
}

.vol-warn {
  color: #f59e0b;
  font-weight: 600;
}

.recommend-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.recommend-diff {
  font-size: 12px;
}

.extra-gain {
  color: #22c55e;
  font-weight: 700;
}

.divine-text {
  color: #e6a23c;
}

.chaos-text {
  color: #38bdf8;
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

.row-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}

.fetch-pair-btn {
  white-space: nowrap;
}

.table-pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}

.muted {
  color: var(--text-secondary);
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
