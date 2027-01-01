<template>
  <div class="boss-profit-panel" :class="{ 'boss-profit-panel--split': viewMode === 'detail' }">
    <!-- 顶部状态与筛选工具栏 -->
    <el-card shadow="never" class="bp-toolbar-card">
      <div class="bp-status-row">
        <div class="bp-status-row__left">
          <span class="bp-label">
            {{ isInternational ? '国际服价格库' : '国服价格库' }}
            <template v-if="effectiveLeague"> · {{ effectiveLeague }}</template>
          </span>
          <span v-if="snapshotMeta.updatedAt" class="bp-muted">
            更新：{{ formatTime(snapshotMeta.updatedAt) }}
            <template v-if="snapshotCacheBadge">（{{ snapshotCacheBadge }}）</template>
          </span>
          <div class="bp-rate-editor" title="支持临时覆盖本页 D:C 汇率，按区服本地保存">
            <span class="bp-label">1 D =</span>
            <el-input
              v-model="dcRateInput"
              size="small"
              class="bp-rate-input"
              :class="{ 'is-overridden': hasDcRateOverride }"
              :placeholder="catalogChaosPerDivine > 0 ? String(Math.round(catalogChaosPerDivine)) : '汇率'"
              @blur="commitDcRateInput"
              @keydown.enter.prevent="commitDcRateInput"
            />
            <span class="bp-label">C</span>
            <el-button
              v-if="hasDcRateOverride"
              link
              type="primary"
              size="small"
              @click="clearDcRateOverride"
            >
              恢复
            </el-button>
          </div>
          <el-tag size="small" effect="plain" type="info" class="mono-num">
            共 {{ filteredRows.length }} / {{ allRows.length }} 个 Boss
          </el-tag>
        </div>
        <div class="bp-status-row__right">
          <el-radio-group v-model="viewMode" size="small">
            <el-radio-button value="detail">详情排行</el-radio-button>
            <el-radio-button value="compare">全 Boss D/h 对比</el-radio-button>
          </el-radio-group>
          <el-button
            size="small"
            type="primary"
            plain
            :loading="loadingSnapshot"
            :disabled="loadingSnapshot || refreshCooldown > 0"
            @click="loadSnapshot({ forceRefresh: true })"
          >
            {{ refreshButtonLabel }}
          </el-button>
        </div>
      </div>

      <el-alert
        v-if="snapshotError"
        type="error"
        :title="snapshotError"
        show-icon
        closable
        class="bp-compact-alert"
        @close="snapshotError = ''"
      />
      <el-alert
        v-else-if="snapshotMeta.warnings.length"
        type="warning"
        :title="snapshotMeta.warnings.join('；')"
        :closable="false"
        show-icon
        class="bp-compact-alert"
      />

      <div class="bp-filter-row">
        <el-radio-group v-model="difficultyFilter" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="normal">普通</el-radio-button>
          <el-radio-button value="uber">终极</el-radio-button>
        </el-radio-group>

        <el-select v-model="categoryFilter" size="small" class="bp-cat-select">
          <el-option value="all" label="全部分类" />
          <el-option
            v-for="cat in BOSS_CATEGORIES"
            :key="cat.id"
            :value="cat.id"
            :label="cat.label"
          />
        </el-select>

        <el-input
          v-model="searchQuery"
          size="small"
          clearable
          placeholder="搜索中/英文 Boss、门票或掉落…"
          class="bp-search-input"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>

        <div class="bp-filter-group">
          <span class="bp-label">剔除低价</span>
          <el-radio-group v-model="minDropChaos" size="small" @change="persistOverrides">
            <el-radio-button :value="0">不过滤</el-radio-button>
            <el-radio-button :value="5">≥5C</el-radio-button>
            <el-radio-button :value="10">≥10C</el-radio-button>
            <el-radio-button :value="20">≥20C</el-radio-button>
          </el-radio-group>
        </div>
      </div>
    </el-card>

    <!-- 视图一：主从双栏 详情排行 -->
    <div v-if="viewMode === 'detail'" class="bp-split-layout">
      <!-- 左侧排行表 -->
      <el-card shadow="never" class="bp-list-card">
        <el-table
          ref="rankTableRef"
          v-loading="loadingSnapshot"
          :data="sortedRows"
          row-key="id"
          size="small"
          highlight-current-row
          :current-row-key="selectedId"
          :height="isWideViewport ? '100%' : undefined"
          class="bp-table bp-rank-table"
          empty-text="当前筛选条件下无匹配 Boss"
          @row-click="selectBoss"
          @sort-change="onRankSortChange"
        >
          <el-table-column label="Boss" min-width="148">
            <template #default="{ row }">
              <div class="bp-boss-cell">
                <div
                  class="bp-boss-icon-box"
                  :class="{ 'is-placeholder': !activeBossTicketIcon(row) }"
                  :title="bossTicketIconTitle(row)"
                >
                  <img
                    v-if="activeBossTicketIcon(row)"
                    :key="activeBossTicketIcon(row)"
                    :src="activeBossTicketIcon(row)"
                    :alt="row.primaryTicketNameCn || row.bossNameCn"
                    class="bp-item-icon-img"
                    loading="lazy"
                    decoding="async"
                    @error="onItemIconError($event, activeBossTicketIcon(row))"
                  >
                  <span
                    v-else
                    class="bp-item-icon-placeholder bp-item-icon-placeholder--sm"
                    aria-hidden="true"
                  />
                </div>
                <div class="bp-boss-cell__content">
                  <div class="bp-boss-cell__top">
                    <span class="bp-boss-cell__name">{{ row.bossNameCn }}</span>
                    <el-tag
                      size="small"
                      effect="plain"
                      :type="row.difficulty === 'uber' ? 'warning' : 'info'"
                      class="bp-diff-tag"
                    >
                      {{ row.variantLabelCn }}
                    </el-tag>
                    <el-tooltip
                      v-if="row.unpricedHighValueCount > 0 || row.noListingHighValueCount > 0"
                      :content="bossHighValueTooltip(row)"
                      placement="top"
                    >
                      <span
                        :class="row.unpricedHighValueCount > 0 ? 'bp-unpriced-dot' : 'bp-nolisting-dot'"
                        :aria-label="row.unpricedHighValueCount > 0 ? '含未核价高价值掉落' : '含近期无挂单高价值掉落'"
                      />
                    </el-tooltip>
                  </div>
                  <span class="bp-boss-cell__sub">{{ row.bossNameEn }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column
            prop="ticketCostChaos"
            label="门票"
            width="74"
            align="right"
            sortable="custom"
            :sort-orders="['descending', 'ascending', null]"
          >
            <template #default="{ row }">
              <span class="mono-num">{{ formatPriceCell(row.ticketCostChaos) }}</span>
            </template>
          </el-table-column>

          <el-table-column
            prop="expectedValueChaos"
            label="期望产出"
            width="78"
            align="right"
            sortable="custom"
            :sort-orders="['descending', 'ascending', null]"
          >
            <template #default="{ row }">
              <span class="mono-num">{{ formatPriceCell(row.expectedValueChaos) }}</span>
            </template>
          </el-table-column>

          <el-table-column
            prop="profitChaos"
            label="净利润"
            width="82"
            align="right"
            sortable="custom"
            :sort-orders="['descending', 'ascending', null]"
          >
            <template #default="{ row }">
              <strong class="mono-num" :class="profitClass(row.profitChaos)">
                {{ formatSignedPriceDiff(row.profitChaos, activeChaosPerDivine, priceUnit) }}
              </strong>
            </template>
          </el-table-column>

          <el-table-column
            prop="roiPct"
            label="ROI"
            width="72"
            align="right"
            sortable="custom"
            :sort-orders="['descending', 'ascending', null]"
          >
            <template #default="{ row }">
              <span class="mono-num bp-nowrap" :class="profitClass(row.roiPct)">
                {{ formatRoi(row.roiPct) }}
              </span>
            </template>
          </el-table-column>
        </el-table>
      </el-card>

      <!-- 右侧详情面板 -->
      <el-card v-if="selectedBoss" shadow="never" class="bp-detail-card">
        <div class="bp-detail-head">
          <div class="bp-detail-head__title">
            <div
              class="bp-boss-icon-box bp-boss-icon-box--detail"
              :class="{ 'is-placeholder': !activeBossTicketIcon(selectedBoss) }"
              :title="bossTicketIconTitle(selectedBoss)"
            >
              <img
                v-if="activeBossTicketIcon(selectedBoss)"
                :key="activeBossTicketIcon(selectedBoss)"
                :src="activeBossTicketIcon(selectedBoss)"
                :alt="selectedBoss.primaryTicketNameCn || selectedBoss.bossNameCn"
                class="bp-item-icon-img"
                decoding="async"
                @error="onItemIconError($event, activeBossTicketIcon(selectedBoss))"
              >
              <span
                v-else
                class="bp-item-icon-placeholder bp-item-icon-placeholder--sm"
                aria-hidden="true"
              />
            </div>
            <div class="bp-detail-head__meta">
              <div class="bp-detail-head__name-row">
                <strong class="bp-detail-name">{{ selectedBoss.bossNameCn }}</strong>
                <el-tag
                  size="small"
                  effect="plain"
                  :type="selectedBoss.difficulty === 'uber' ? 'warning' : 'info'"
                >
                  {{ selectedBoss.variantLabelCn }}
                </el-tag>
                <span class="bp-detail-en">{{ selectedBoss.bossNameEn }}</span>
              </div>
              <div v-if="selectedBoss.note" class="bp-detail-note">{{ selectedBoss.note }}</div>
            </div>
          </div>

          <div class="bp-detail-head__actions">
            <el-button
              v-if="selectedBoss.hasManualOverrides"
              size="small"
              plain
              @click="resetBossOverrides(selectedBoss)"
            >
              重置修改
            </el-button>
            <el-button
              size="small"
              type="primary"
              :loading="checkingVariantId === selectedBoss.id"
              :disabled="isMarketCheckDisabled(selectedBoss)"
              @click="checkBossMarketPrices(selectedBoss)"
            >
              {{ marketCheckButtonLabel(selectedBoss) }}
            </el-button>
            <el-button
              v-if="Boolean(checkingVariantId)"
              size="small"
              plain
              @click="cancelBossMarketCheck"
            >
              {{ checkingVariantId === selectedBoss.id ? '取消' : '取消核查' }}
            </el-button>
          </div>
        </div>

        <!-- 右侧详情内部滚动区 -->
        <div ref="detailScrollRef" class="bp-detail-scroll">
        <!-- 汇总指标条 -->
        <div class="bp-metrics-grid">
          <div class="bp-metric-box">
            <span class="bp-metric-box__label">门票成本</span>
            <strong class="bp-metric-box__val mono-num">{{ formatPriceCell(selectedBoss.ticketCostChaos) }}</strong>
            <span class="bp-metric-box__sub mono-num">
              <template v-if="selectedBoss.unpricedTicketCount > 0 && selectedBoss.noListingTicketCount > 0">
                含 {{ selectedBoss.unpricedTicketCount }} 项待核价 · {{ selectedBoss.noListingTicketCount }} 项无挂单
              </template>
              <template v-else-if="selectedBoss.unpricedTicketCount > 0">
                含 {{ selectedBoss.unpricedTicketCount }} 项待核价
              </template>
              <template v-else-if="selectedBoss.noListingTicketCount > 0">
                含 {{ selectedBoss.noListingTicketCount }} 项无挂单
              </template>
              <template v-else>
                {{ formatSubPrice(selectedBoss.ticketCostChaos) || `${selectedBoss.tickets.length} 项门票` }}
              </template>
            </span>
          </div>

          <div class="bp-metric-box">
            <span class="bp-metric-box__label">期望产出</span>
            <strong class="bp-metric-box__val mono-num">{{ formatPriceCell(selectedBoss.expectedValueChaos) }}</strong>
            <span class="bp-metric-box__sub mono-num">
              <template v-if="selectedBoss.ignoredDropCount > 0">
                已忽略 {{ selectedBoss.ignoredDropCount }} 项低价
              </template>
              <template v-else>
                {{ formatSubPrice(selectedBoss.expectedValueChaos) || `${selectedBoss.drops.length} 项掉落` }}
              </template>
            </span>
          </div>

          <div class="bp-metric-box">
            <span class="bp-metric-box__label">单次净利润</span>
            <strong class="bp-metric-box__val mono-num" :class="profitClass(selectedBoss.profitChaos)">
              {{ formatSignedPriceDiff(selectedBoss.profitChaos, activeChaosPerDivine, priceUnit) }}
            </strong>
            <span class="bp-metric-box__sub mono-num">
              {{ formatSubSignedPrice(selectedBoss.profitChaos) || '期望 - 门票' }}
            </span>
          </div>

          <div class="bp-metric-box">
            <span class="bp-metric-box__label">投资回报 ROI</span>
            <strong class="bp-metric-box__val mono-num" :class="profitClass(selectedBoss.roiPct)">
              {{ formatRoi(selectedBoss.roiPct) }}
            </strong>
            <span class="bp-metric-box__sub">单次利润 / 门票</span>
          </div>

          <div class="bp-metric-box bp-metric-box--duration">
            <span class="bp-metric-box__label">耗时 &amp; 小时收益</span>
            <div class="bp-duration-inline">
              <el-input
                :model-value="durationDrafts[selectedBoss.id] ?? formatDurationCompact(selectedBoss.durationSeconds)"
                size="small"
                class="bp-duration-input"
                :class="{ 'is-overridden': selectedBoss.isManualDuration }"
                placeholder="90s"
                @update:model-value="(val) => { durationDrafts[selectedBoss.id] = val }"
                @blur="commitDuration(selectedBoss.id)"
                @keydown.enter.prevent="commitDuration(selectedBoss.id)"
              />
              <strong class="bp-dph-val mono-num" :class="profitClass(selectedBoss.divinesPerHour)">
                {{ formatDph(selectedBoss) }}
              </strong>
            </div>
            <span class="bp-metric-box__sub">支持 90s / 1.5m / 1m30s</span>
          </div>
        </div>

        <!-- 未核价 / 无挂单高价值盲盒提示条 -->
        <div
          v-if="selectedBoss.unpricedHighValueCount > 0 || selectedBoss.noListingHighValueCount > 0"
          class="bp-unpriced-banner"
          :class="{ 'bp-unpriced-banner--neutral': selectedBoss.unpricedHighValueCount === 0 }"
        >
          <span>
            <template v-if="selectedBoss.unpricedHighValueCount > 0 && selectedBoss.noListingHighValueCount > 0">
              含 <strong>{{ selectedBoss.unpricedHighValueCount }}</strong> 项未核价、<strong>{{ selectedBoss.noListingHighValueCount }}</strong> 项暂无挂单高价值/盲盒掉落（已按 0 计入，不套用已鉴定地板价）
            </template>
            <template v-else-if="selectedBoss.unpricedHighValueCount > 0">
              含 <strong>{{ selectedBoss.unpricedHighValueCount }}</strong> 项未核价高价值/盲盒掉落（已按 0 计入，不套用已鉴定地板价）
            </template>
            <template v-else>
              含 <strong>{{ selectedBoss.noListingHighValueCount }}</strong> 项高价值/盲盒掉落近期核查暂无在售挂单（已按 0 计入，可随时点击核价重查或手动填价）
            </template>
          </span>
          <el-button
            v-if="!canMarketCheck"
            link
            type="primary"
            size="small"
            @click="emit('go-account-settings')"
          >
            前往账号设置 →
          </el-button>
        </div>

        <!-- 核价状态/错误反馈 -->
        <el-alert
          v-if="visibleCheckMessage"
          :type="visibleCheckMessage.type"
          :title="visibleCheckMessage.text"
          show-icon
          closable
          class="bp-compact-alert"
          @close="dismissCheckMessage"
        />

        <!-- 掉落明细 / 门票明细 切换 -->
        <div class="bp-detail-tabs-bar">
          <el-radio-group v-model="detailSubTab" size="small">
            <el-radio-button value="drops">掉落明细 ({{ selectedBoss.drops.length }})</el-radio-button>
            <el-radio-button value="tickets">门票明细 ({{ selectedBoss.tickets.length }})</el-radio-button>
          </el-radio-group>
          <span class="bp-muted">单价支持输入如 300 或 2.5d，失焦生效并按区服自动保存</span>
        </div>

        <!-- 掉落明细表 -->
        <el-table
          v-if="detailSubTab === 'drops'"
          :data="selectedBoss.drops"
          row-key="itemKey"
          size="small"
          stripe
          class="bp-table bp-items-table"
        >
          <el-table-column label="掉落物品" min-width="148">
            <template #default="{ row }">
              <div class="bp-item-cell" :class="{ 'is-ignored': row.ignoredByThreshold }">
                <div
                  class="bp-item-icon-box"
                  :class="{ 'is-placeholder': !activeItemIcon(row) }"
                >
                  <img
                    v-if="activeItemIcon(row)"
                    :key="activeItemIcon(row)"
                    :src="activeItemIcon(row)"
                    :alt="row.nameCn || row.nameEn"
                    class="bp-item-icon-img"
                    loading="lazy"
                    decoding="async"
                    @error="onItemIconError($event, activeItemIcon(row))"
                  >
                  <span
                    v-else
                    class="bp-item-icon-placeholder"
                    aria-hidden="true"
                  />
                </div>
                <div class="bp-item-cell__content">
                  <div class="bp-item-cell__head">
                    <span class="bp-item-cell__name">{{ row.nameCn }}</span>
                    <el-tooltip v-if="row.priceNote" :content="row.priceNote" placement="top">
                      <el-icon class="bp-note-icon"><InfoFilled /></el-icon>
                    </el-tooltip>
                    <el-tag v-if="row.ignoredByThreshold" size="small" effect="plain" type="info" class="bp-mini-tag">
                      已忽略
                    </el-tag>
                  </div>
                  <span class="bp-item-cell__sub">{{ row.nameEn }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="掉率" width="78" align="right" class-name="bp-action-col">
            <template #default="{ row }">
              <div class="bp-inline-edit">
                <el-input
                  :model-value="dropRateDraft(selectedBoss.id, row)"
                  size="small"
                  class="bp-num-input bp-rate-pct-input"
                  :class="{ 'is-overridden': row.isManualRate }"
                  @update:model-value="(val) => { dropRateDrafts[overrideEntryKey(selectedBoss.id, row.itemKey)] = val }"
                  @blur="commitDropRate(selectedBoss.id, row)"
                  @keydown.enter.prevent="commitDropRate(selectedBoss.id, row)"
                />
                <span class="bp-unit-suffix">%</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="单价 (C/D)" width="94" align="right">
            <template #default="{ row }">
              <el-input
                :model-value="priceDraft(row)"
                size="small"
                class="bp-num-input bp-price-input"
                :class="{
                  'is-overridden': row.isManualPrice,
                  'is-unpriced': !row.isPriced && !row.isNoListings,
                  'is-no-listings': row.isNoListings
                }"
                :placeholder="row.priceSource === 'no_listings' ? '无挂单' : '待核价'"
                @update:model-value="(val) => { priceDrafts[row.itemKey] = val }"
                @blur="commitItemPrice(row)"
                @keydown.enter.prevent="commitItemPrice(row)"
              />
            </template>
          </el-table-column>

          <el-table-column label="单次期望" width="74" align="right">
            <template #default="{ row }">
              <span class="mono-num" :class="{ 'bp-muted': row.ignoredByThreshold || !row.isPriced }">
                {{ row.ignoredByThreshold ? '0 C' : (row.isPriced ? formatPriceCell(row.expectedChaos) : '--') }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="来源 / 核价" width="106" align="right" class-name="bp-action-col">
            <template #default="{ row }">
              <div class="bp-source-actions">
                <el-tooltip
                  :disabled="!priceSourceTooltip(row)"
                  :content="priceSourceTooltip(row)"
                  placement="top"
                >
                  <el-tag
                    size="small"
                    effect="plain"
                    :type="priceSourceTagType(row.priceSource)"
                    class="bp-source-tag"
                  >
                    {{ priceSourceLabel(row.priceSource) }}
                  </el-tag>
                </el-tooltip>
                <el-button
                  link
                  type="primary"
                  size="small"
                  :loading="checkingItemKeys.has(row.itemKey)"
                  :disabled="Boolean(checkingVariantId)"
                  @click="checkSingleItem(row)"
                >
                  核价
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <!-- 门票明细表 -->
        <el-table
          v-else
          :data="selectedBoss.tickets"
          row-key="itemKey"
          size="small"
          stripe
          class="bp-table bp-items-table"
        >
          <el-table-column label="门票物品" min-width="148">
            <template #default="{ row }">
              <div class="bp-item-cell">
                <div
                  class="bp-item-icon-box"
                  :class="{ 'is-placeholder': !activeItemIcon(row) }"
                >
                  <img
                    v-if="activeItemIcon(row)"
                    :key="activeItemIcon(row)"
                    :src="activeItemIcon(row)"
                    :alt="row.nameCn || row.nameEn"
                    class="bp-item-icon-img"
                    loading="lazy"
                    decoding="async"
                    @error="onItemIconError($event, activeItemIcon(row))"
                  >
                  <span
                    v-else
                    class="bp-item-icon-placeholder"
                    aria-hidden="true"
                  />
                </div>
                <div class="bp-item-cell__content">
                  <div class="bp-item-cell__head">
                    <span class="bp-item-cell__name">{{ row.nameCn }}</span>
                  </div>
                  <span class="bp-item-cell__sub">{{ row.nameEn }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="数量" width="64" align="right">
            <template #default="{ row }">
              <el-input
                :model-value="ticketAmountDraft(selectedBoss.id, row)"
                size="small"
                class="bp-num-input bp-amt-input"
                :class="{ 'is-overridden': row.isManualAmount }"
                @update:model-value="(val) => { ticketAmountDrafts[overrideEntryKey(selectedBoss.id, row.itemKey)] = val }"
                @blur="commitTicketAmount(selectedBoss.id, row)"
                @keydown.enter.prevent="commitTicketAmount(selectedBoss.id, row)"
              />
            </template>
          </el-table-column>

          <el-table-column label="单价 (C/D)" width="94" align="right">
            <template #default="{ row }">
              <el-input
                :model-value="priceDraft(row)"
                size="small"
                class="bp-num-input bp-price-input"
                :class="{
                  'is-overridden': row.isManualPrice,
                  'is-unpriced': !row.isPriced && !row.isNoListings,
                  'is-no-listings': row.isNoListings
                }"
                :placeholder="row.priceSource === 'no_listings' ? '无挂单' : '待核价'"
                @update:model-value="(val) => { priceDrafts[row.itemKey] = val }"
                @blur="commitItemPrice(row)"
                @keydown.enter.prevent="commitItemPrice(row)"
              />
            </template>
          </el-table-column>

          <el-table-column label="小计" width="74" align="right">
            <template #default="{ row }">
              <span class="mono-num">{{ row.isPriced ? formatPriceCell(row.totalChaos) : '--' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="来源 / 核价" width="106" align="right" class-name="bp-action-col">
            <template #default="{ row }">
              <div class="bp-source-actions">
                <el-tooltip
                  :disabled="!priceSourceTooltip(row)"
                  :content="priceSourceTooltip(row)"
                  placement="top"
                >
                  <el-tag
                    size="small"
                    effect="plain"
                    :type="priceSourceTagType(row.priceSource)"
                    class="bp-source-tag"
                  >
                    {{ priceSourceLabel(row.priceSource) }}
                  </el-tag>
                </el-tooltip>
                <el-button
                  link
                  type="primary"
                  size="small"
                  :loading="checkingItemKeys.has(row.itemKey)"
                  :disabled="Boolean(checkingVariantId)"
                  @click="checkSingleItem(row)"
                >
                  核价
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
        </div>
      </el-card>
    </div>

    <!-- 视图二：全 Boss D/h 横向对比表 -->
    <el-card v-else shadow="never" class="bp-compare-card">
      <el-table
        v-loading="loadingSnapshot"
        :data="sortedCompareRows"
        row-key="id"
        size="small"
        stripe
        class="bp-table bp-compare-table"
        empty-text="当前筛选条件下无匹配 Boss"
        @sort-change="onCompareSortChange"
      >
        <el-table-column label="Boss" min-width="186">
          <template #default="{ row }">
            <div class="bp-boss-cell">
              <div
                class="bp-boss-icon-box"
                :class="{ 'is-placeholder': !activeBossTicketIcon(row) }"
                :title="bossTicketIconTitle(row)"
              >
                <img
                  v-if="activeBossTicketIcon(row)"
                  :key="activeBossTicketIcon(row)"
                  :src="activeBossTicketIcon(row)"
                  :alt="row.primaryTicketNameCn || row.bossNameCn"
                  class="bp-item-icon-img"
                  loading="lazy"
                  decoding="async"
                  @error="onItemIconError($event, activeBossTicketIcon(row))"
                >
                <span
                  v-else
                  class="bp-item-icon-placeholder bp-item-icon-placeholder--sm"
                  aria-hidden="true"
                />
              </div>
              <div class="bp-boss-cell__content">
                <div class="bp-boss-cell__top">
                  <span class="bp-boss-cell__name">{{ row.bossNameCn }}</span>
                  <el-tag
                    size="small"
                    effect="plain"
                    :type="row.difficulty === 'uber' ? 'warning' : 'info'"
                    class="bp-diff-tag"
                  >
                    {{ row.variantLabelCn }}
                  </el-tag>
                  <el-tooltip
                    v-if="row.unpricedHighValueCount > 0 || row.noListingHighValueCount > 0"
                    :content="bossHighValueTooltip(row)"
                    placement="top"
                  >
                    <span :class="row.unpricedHighValueCount > 0 ? 'bp-unpriced-dot' : 'bp-nolisting-dot'" />
                  </el-tooltip>
                </div>
                <span class="bp-boss-cell__sub">{{ row.bossNameEn }}</span>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="分类" width="94">
          <template #default="{ row }">
            <span class="bp-muted">{{ categoryLabel(row.category) }}</span>
          </template>
        </el-table-column>

        <el-table-column
          prop="ticketCostChaos"
          label="门票成本"
          width="90"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <span class="mono-num">{{ formatPriceCell(row.ticketCostChaos) }}</span>
          </template>
        </el-table-column>

        <el-table-column
          prop="expectedValueChaos"
          label="期望产出"
          width="90"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <span class="mono-num">{{ formatPriceCell(row.expectedValueChaos) }}</span>
          </template>
        </el-table-column>

        <el-table-column
          prop="profitChaos"
          label="单次净利润"
          width="96"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <strong class="mono-num" :class="profitClass(row.profitChaos)">
              {{ formatSignedPriceDiff(row.profitChaos, activeChaosPerDivine, priceUnit) }}
            </strong>
          </template>
        </el-table-column>

        <el-table-column
          prop="roiPct"
          label="ROI"
          width="74"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <span class="mono-num" :class="profitClass(row.roiPct)">
              {{ formatRoi(row.roiPct) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="单次耗时" width="108" align="center">
          <template #default="{ row }">
            <el-input
              :model-value="durationDrafts[row.id] ?? formatDurationCompact(row.durationSeconds)"
              size="small"
              class="bp-duration-input"
              :class="{ 'is-overridden': row.isManualDuration }"
              placeholder="90s"
              @update:model-value="(val) => { durationDrafts[row.id] = val }"
              @blur="commitDuration(row.id)"
              @keydown.enter.prevent="commitDuration(row.id)"
            />
          </template>
        </el-table-column>

        <el-table-column
          prop="divinesPerHour"
          label="小时收益 (D/h)"
          width="112"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <strong class="mono-num" :class="profitClass(row.divinesPerHour)">
              {{ formatDph(row) }}
            </strong>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="84" align="right" class-name="bp-action-col">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="inspectBossFromCompare(row)">
              查看明细
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { InfoFilled, Search } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { reportRuntimeError } from '@/utils/runtimeErrorReporter.js'
import { serverStorage } from '../../../shared/serverStorage.js'
import { BOSS_CATEGORIES, BOSS_PROFIT_CATALOG, findBossVariantById } from '../../../shared/bossProfitCatalog.js'
import {
  calculateAllBossProfits,
  evaluateBossSnapshotUpdate,
  formatDurationCompact,
  hasPricedBossEntries,
  isPricedBossQuoteEntry,
  overrideEntryKey,
  parseDurationToSeconds,
  parsePriceInputToChaos
} from '../../../shared/bossProfitCalculator.js'
import {
  buildMarketRefreshFeedback,
  classifyMarketQuoteError,
  ensureMinLoadingDuration,
  formatMarketCacheBadge,
  formatMarketRefreshButtonLabel,
  formatPrimaryPrice,
  formatSecondaryPrice,
  formatSignedPriceDiff
} from './formatting.js'
import { resolveBossItemIcon, resolveBossPrimaryTicketIcon } from './bossProfitIcons.js'

const STORAGE_KEY = 'bossProfitOverrides:v1'

const props = defineProps({
  serverId: { type: String, default: 'cn' },
  serverLabel: { type: String, default: '国服' },
  authLeague: { type: String, default: '' },
  canMarketCheck: { type: Boolean, default: false },
  priceUnit: { type: String, default: 'auto' },
  focusedBossId: { type: String, default: '' },
  focusToken: { type: String, default: '' }
})

const emit = defineEmits(['rate-change', 'go-account-settings', 'view-mode-change'])

const WIDE_SPLIT_MEDIA_QUERY = '(min-width: 1161px)'
const isWideViewport = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(WIDE_SPLIT_MEDIA_QUERY).matches
    : true
)
const detailScrollRef = ref(null)
let wideViewportMediaQuery = null

function handleWideViewportChange(event) {
  isWideViewport.value = Boolean(event?.matches)
}

const loadingSnapshot = ref(false)
const snapshotError = ref('')
const refreshCooldown = ref(0)
let cooldownTimer = null
let rateLimitTimer = null
let unsubPricesUpdated = null
let unsubCheckProgress = null
let isUnmounted = false

const snapshotMeta = reactive({
  league: '',
  provider: '',
  chaosPerDivine: 0,
  dcRateSource: '',
  updatedAt: '',
  fromCache: false,
  stale: false,
  warnings: []
})
const priceMap = reactive({})
const iconMap = reactive({})

// 筛选与视图状态
const viewMode = ref('detail')
const difficultyFilter = ref('all')
const categoryFilter = ref('all')
const searchQuery = ref('')
const minDropChaos = ref(0)
const selectedId = ref('')
const userSelectedBoss = ref(false)
const detailSubTab = ref('drops')
const rankTableRef = ref(null)

const rankSort = reactive({ prop: 'profitChaos', order: 'descending' })
const compareSort = reactive({ prop: 'divinesPerHour', order: 'descending' })

// 按区服持久化的手动覆盖项
const overrides = reactive({
  itemPrices: {},
  dropRates: {},
  ticketAmounts: {},
  durations: {},
  chaosPerDivine: null
})

// 输入框草稿态（失焦或回车提交，避免输入中途跳动）
const dcRateInput = ref('')
const priceDrafts = reactive({})
const dropRateDrafts = reactive({})
const ticketAmountDrafts = reactive({})
const durationDrafts = reactive({})

// 按需本服核价状态
const checkingVariantId = ref('')
const checkingItemKeys = ref(new Set())
const lastCheckMessage = ref(null)
const checkProgress = reactive({
  running: false,
  variantId: '',
  completed: 0,
  total: 0,
  waitSeconds: 0,
  currentItemName: ''
})
const rateLimitState = reactive({
  active: false,
  variantId: '',
  retryAtMs: 0,
  countdownSec: 0,
  remainingCount: 0,
  checkedCount: 0
})
const failedIconUrls = ref(new Set())

function resetCheckProgress() {
  checkProgress.running = false
  checkProgress.variantId = ''
  checkProgress.completed = 0
  checkProgress.total = 0
  checkProgress.waitSeconds = 0
  checkProgress.currentItemName = ''
}

function clearRateLimitCooldown() {
  if (rateLimitTimer) {
    clearInterval(rateLimitTimer)
    rateLimitTimer = null
  }
  rateLimitState.active = false
  rateLimitState.variantId = ''
  rateLimitState.retryAtMs = 0
  rateLimitState.countdownSec = 0
  rateLimitState.remainingCount = 0
  rateLimitState.checkedCount = 0
}

function startRateLimitCooldown({ variantId = '', retryAfterSec = 0, retryAtMs = 0, remainingCount = 0, checkedCount = 0 } = {}) {
  if (rateLimitTimer) {
    clearInterval(rateLimitTimer)
    rateLimitTimer = null
  }
  const now = Date.now()
  const sec = Math.max(1, Math.ceil(Number(retryAfterSec) || 10))
  const targetAt = Number(retryAtMs) > now ? Number(retryAtMs) : (now + sec * 1000)

  rateLimitState.active = true
  rateLimitState.variantId = String(variantId || '')
  rateLimitState.retryAtMs = targetAt
  rateLimitState.countdownSec = Math.max(0, Math.ceil((targetAt - now) / 1000))
  rateLimitState.remainingCount = Math.max(0, Number(remainingCount) || 0)
  rateLimitState.checkedCount = Math.max(0, Number(checkedCount) || 0)

  rateLimitTimer = setInterval(() => {
    const remain = Math.max(0, Math.ceil((rateLimitState.retryAtMs - Date.now()) / 1000))
    rateLimitState.countdownSec = remain
    if (remain <= 0) {
      clearInterval(rateLimitTimer)
      rateLimitTimer = null
    }
  }, 500)
}

function isMarketCheckDisabled(boss) {
  if (!boss?.id) return true
  if (Boolean(checkingVariantId.value) || checkingItemKeys.value.size > 0) return true
  if (rateLimitState.active && rateLimitState.variantId === boss.id && rateLimitState.countdownSec > 0) return true
  return false
}

function marketCheckButtonLabel(boss) {
  if (!boss?.id) return '核查本服实价'
  if (checkingVariantId.value === boss.id) {
    if (checkProgress.total > 0) {
      const done = Math.min(checkProgress.completed, checkProgress.total)
      if (checkProgress.waitSeconds > 0) {
        return `核查中 ${done}/${checkProgress.total} · 等${checkProgress.waitSeconds}s`
      }
      return `核查中 ${done}/${checkProgress.total}`
    }
    return '核查中…'
  }
  if (checkingVariantId.value) {
    return '核查中…'
  }
  if (rateLimitState.active && rateLimitState.variantId === boss.id) {
    return rateLimitState.countdownSec > 0
      ? `继续核查 (${rateLimitState.countdownSec}s)`
      : '继续核查'
  }
  return '核查本服实价'
}

const visibleCheckMessage = computed(() => {
  const activeId = selectedBoss.value?.id || ''
  if (rateLimitState.active && (!rateLimitState.variantId || rateLimitState.variantId === activeId)) {
    const keptText = rateLimitState.checkedCount > 0 ? `，已保留本次查到的 ${rateLimitState.checkedCount} 项实价` : ''
    const remText = rateLimitState.remainingCount > 0 ? `补查剩余 ${rateLimitState.remainingCount} 项` : '重新核查'
    if (rateLimitState.countdownSec > 0) {
      return {
        type: 'warning',
        text: `市集请求限流${keptText}；请等待 ${rateLimitState.countdownSec}s 后点击「继续核查」${remText}`
      }
    }
    return {
      type: 'info',
      text: `限流冷却已结束${keptText}，可点击「继续核查」${remText}`
    }
  }
  if (lastCheckMessage.value && (!lastCheckMessage.value.variantId || lastCheckMessage.value.variantId === activeId)) {
    return lastCheckMessage.value
  }
  return null
})

function dismissCheckMessage() {
  if (rateLimitState.active && (!rateLimitState.variantId || rateLimitState.variantId === selectedBoss.value?.id)) {
    clearRateLimitCooldown()
  }
  lastCheckMessage.value = null
}

function activeItemIcon(row) {
  return resolveBossItemIcon(row, failedIconUrls.value)
}

function activeBossTicketIcon(bossRow) {
  return resolveBossPrimaryTicketIcon(bossRow, failedIconUrls.value)
}

function bossTicketIconTitle(bossRow) {
  const first = bossRow?.tickets?.[0]
  const name = first?.nameCn || bossRow?.primaryTicketNameCn || first?.nameEn || bossRow?.primaryTicketNameEn || ''
  if (!name) return ''
  const count = Array.isArray(bossRow?.tickets) ? bossRow.tickets.length : 1
  return count > 1 ? `主门票：${name} 等 ${count} 项` : `门票：${name}`
}

function onItemIconError(eventOrUrl, fallbackUrl = '') {
  const rawUrl = typeof eventOrUrl === 'string'
    ? eventOrUrl
    : (eventOrUrl?.target?.getAttribute?.('src') || fallbackUrl)
  const clean = String(rawUrl || '').trim()
  if (!clean || failedIconUrls.value.has(clean)) return
  const next = new Set(failedIconUrls.value)
  next.add(clean)
  failedIconUrls.value = next
}

function resetFailedIcons({ localOnly = false } = {}) {
  if (!failedIconUrls.value.size) return
  if (!localOnly) {
    failedIconUrls.value = new Set()
    return
  }
  let changed = false
  const next = new Set()
  for (const url of failedIconUrls.value) {
    if (url.startsWith('price-check-image://')) {
      changed = true
      continue
    }
    next.add(url)
  }
  if (changed) failedIconUrls.value = next
}

function syncIconMapEntry(itemKey, entry) {
  if (!itemKey || !entry || typeof entry !== 'object') return
  const icon = String(entry.icon || '').trim()
  const fallbackIcon = String(entry.fallbackIcon || '').trim()
  if (!icon && !fallbackIcon) return
  const prev = iconMap[itemKey] || {}
  iconMap[itemKey] = {
    icon: icon || String(prev.icon || ''),
    fallbackIcon: fallbackIcon || String(prev.fallbackIcon || '')
  }
}

const isInternational = computed(() => props.serverId === 'international')
const effectiveLeague = computed(() => props.authLeague || snapshotMeta.league || '')
const catalogChaosPerDivine = computed(() => Number(snapshotMeta.chaosPerDivine) || 0)
const hasDcRateOverride = computed(() => Number(overrides.chaosPerDivine) > 0)
const activeChaosPerDivine = computed(() =>
  hasDcRateOverride.value ? Number(overrides.chaosPerDivine) : catalogChaosPerDivine.value
)
const snapshotCacheBadge = computed(() => formatMarketCacheBadge({
  updatedAt: snapshotMeta.updatedAt,
  fromCache: snapshotMeta.fromCache,
  stale: snapshotMeta.stale
}))
const refreshButtonLabel = computed(() => formatMarketRefreshButtonLabel({
  loading: loadingSnapshot.value,
  cooldown: refreshCooldown.value,
  idleLabel: '刷新行情',
  loadingLabel: '刷新中...',
  cooldownPrefix: '冷却'
}))

const categoryLabelMap = Object.fromEntries(BOSS_CATEGORIES.map((c) => [c.id, c.label]))
function categoryLabel(id) {
  return categoryLabelMap[id] || id
}

function loadStoredOverrides() {
  try {
    const raw = serverStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return
    if (parsed.itemPrices && typeof parsed.itemPrices === 'object') {
      Object.assign(overrides.itemPrices, parsed.itemPrices)
    }
    if (parsed.dropRates && typeof parsed.dropRates === 'object') {
      Object.assign(overrides.dropRates, parsed.dropRates)
    }
    if (parsed.ticketAmounts && typeof parsed.ticketAmounts === 'object') {
      Object.assign(overrides.ticketAmounts, parsed.ticketAmounts)
    }
    if (parsed.durations && typeof parsed.durations === 'object') {
      Object.assign(overrides.durations, parsed.durations)
    }
    if (Number(parsed.chaosPerDivine) > 0) {
      overrides.chaosPerDivine = Number(parsed.chaosPerDivine)
      dcRateInput.value = String(overrides.chaosPerDivine)
    }
    if ([0, 5, 10, 20].includes(Number(parsed.minDropChaos))) {
      minDropChaos.value = Number(parsed.minDropChaos)
    }
  } catch {
    // 忽略损坏的本地覆盖数据
  }
}

function persistOverrides() {
  try {
    serverStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1,
      itemPrices: { ...overrides.itemPrices },
      dropRates: { ...overrides.dropRates },
      ticketAmounts: { ...overrides.ticketAmounts },
      durations: { ...overrides.durations },
      chaosPerDivine: overrides.chaosPerDivine,
      minDropChaos: minDropChaos.value
    }))
  } catch {
    // 忽略存储配额异常
  }
}

const allRows = computed(() => calculateAllBossProfits(BOSS_PROFIT_CATALOG, {
  priceMap,
  iconMap,
  overrides,
  chaosPerDivine: activeChaosPerDivine.value,
  minDropChaos: minDropChaos.value
}))

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return allRows.value.filter((row) => {
    if (difficultyFilter.value !== 'all' && row.difficulty !== difficultyFilter.value) return false
    if (categoryFilter.value !== 'all' && row.category !== categoryFilter.value) return false
    if (!q) return true
    const hay = [
      row.bossNameCn,
      row.bossNameEn,
      row.variantLabelCn,
      row.variantLabelEn,
      ...row.tickets.flatMap((t) => [t.nameCn, t.nameEn]),
      ...row.drops.flatMap((d) => [d.nameCn, d.nameEn])
    ].filter(Boolean).join(' ').toLowerCase()
    return q.split(/\s+/).filter(Boolean).every((tok) => hay.includes(tok))
  })
})

function sortBossRows(rows, prop, order) {
  const list = [...rows]
  if (!prop || (order !== 'ascending' && order !== 'descending')) return list
  list.sort((a, b) => {
    const av = a[prop]
    const bv = b[prop]
    const aNull = av === null || av === undefined || !Number.isFinite(Number(av))
    const bNull = bv === null || bv === undefined || !Number.isFinite(Number(bv))
    if (aNull && bNull) return 0
    if (aNull) return 1
    if (bNull) return -1
    return order === 'ascending' ? Number(av) - Number(bv) : Number(bv) - Number(av)
  })
  return list
}

const sortedRows = computed(() => sortBossRows(filteredRows.value, rankSort.prop, rankSort.order))
const sortedCompareRows = computed(() => sortBossRows(filteredRows.value, compareSort.prop, compareSort.order))

const selectedBoss = computed(() => {
  if (!sortedRows.value.length) return null
  return sortedRows.value.find((r) => r.id === selectedId.value) || sortedRows.value[0]
})

function scrollSelectedBossRowIntoView() {
  void nextTick(() => {
    const tableEl = rankTableRef.value?.$el
    if (!tableEl || typeof tableEl.querySelector !== 'function') return
    const currentRow = tableEl.querySelector('.el-table__body-wrapper tr.current-row')
    currentRow?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  })
}

function focusBossVariant(variantId) {
  const target = String(variantId || '').trim()
  if (!target || !findBossVariantById(target, BOSS_PROFIT_CATALOG)) return false
  viewMode.value = 'detail'
  const visibleInCurrentFilter = filteredRows.value.some((r) => r.id === target)
  if (!visibleInCurrentFilter) {
    difficultyFilter.value = 'all'
    categoryFilter.value = 'all'
    searchQuery.value = ''
  }
  selectedId.value = target
  userSelectedBoss.value = true
  lastCheckMessage.value = null
  scrollSelectedBossRowIntoView()
  return true
}

watch(sortedRows, (rows) => {
  if (!rows.length) {
    selectedId.value = ''
    return
  }
  const focused = String(props.focusedBossId || '').trim()
  if (focused && !userSelectedBoss.value && rows.some((r) => r.id === focused)) {
    selectedId.value = focused
    scrollSelectedBossRowIntoView()
    return
  }
  if (!selectedId.value || !rows.some((r) => r.id === selectedId.value)) {
    selectedId.value = rows[0].id
  }
}, { immediate: true })

watch(viewMode, (mode) => {
  emit('view-mode-change', mode)
}, { immediate: true })

watch(selectedId, () => {
  if (detailScrollRef.value) {
    detailScrollRef.value.scrollTop = 0
  }
})

watch(() => [props.focusedBossId, props.focusToken], ([bossId]) => {
  if (bossId) {
    focusBossVariant(bossId)
  }
}, { immediate: true })
watch([activeChaosPerDivine, effectiveLeague], ([rate, league]) => {
  emit('rate-change', { chaosPerDivine: rate, league })
}, { immediate: true })

watch(() => props.authLeague, (next, prev) => {
  if (next && next !== prev) {
    clearRateLimitCooldown()
    resetFailedIcons()
    void loadSnapshot({ forceRefresh: false })
  }
})

watch(() => props.serverId, (next, prev) => {
  if (next && next !== prev) {
    resetFailedIcons()
  }
})

function onRankSortChange({ prop, order } = {}) {
  rankSort.prop = order ? String(prop || 'profitChaos') : 'profitChaos'
  rankSort.order = order || 'descending'
}

function onCompareSortChange({ prop, order } = {}) {
  compareSort.prop = order ? String(prop || 'divinesPerHour') : 'divinesPerHour'
  compareSort.order = order || 'descending'
}

function selectBoss(row) {
  if (!row?.id) return
  selectedId.value = row.id
  userSelectedBoss.value = true
  lastCheckMessage.value = null
}

function inspectBossFromCompare(row) {
  selectedId.value = row.id
  userSelectedBoss.value = true
  viewMode.value = 'detail'
  lastCheckMessage.value = null
}

function formatTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatPriceCell(chaos) {
  const num = Number(chaos)
  if (!Number.isFinite(num)) return '--'
  if (num === 0) return '0 C'
  return formatPrimaryPrice(num, activeChaosPerDivine.value, props.priceUnit)
}

function formatSubPrice(chaos) {
  return formatSecondaryPrice(chaos, activeChaosPerDivine.value, props.priceUnit)
}

function formatSubSignedPrice(diffChaos) {
  const num = Number(diffChaos)
  if (!Number.isFinite(num) || num === 0) return ''
  const sub = formatSecondaryPrice(Math.abs(num), activeChaosPerDivine.value, props.priceUnit)
  return sub ? `${num > 0 ? '+' : '-'}${sub}` : ''
}

function formatRoi(roiPct) {
  const num = Number(roiPct)
  if (roiPct === null || roiPct === undefined || !Number.isFinite(num)) return '--'
  return `${num > 0 ? '+' : ''}${num.toFixed(1)}%`
}

function formatDph(row) {
  if (row.divinesPerHour !== null && row.divinesPerHour !== undefined && Number.isFinite(row.divinesPerHour)) {
    const val = row.divinesPerHour
    return `${val > 0 ? '+' : ''}${val.toFixed(1)} D/h`
  }
  if (row.chaosPerHour !== null && row.chaosPerHour !== undefined && Number.isFinite(row.chaosPerHour)) {
    const val = row.chaosPerHour
    return `${val > 0 ? '+' : ''}${Math.round(val)} C/h`
  }
  return '--'
}

function profitClass(value) {
  const num = Number(value)
  if (value === null || value === undefined || !Number.isFinite(num) || num === 0) return 'bp-muted'
  return num > 0 ? 'bp-profit' : 'bp-loss'
}

function priceSourceLabel(source) {
  if (source === 'manual') return '已手改'
  if (source === 'trade') return '本服实价'
  if (source === 'crowdsourced') return '众包实价'
  if (source === 'catalog') return '价格库'
  if (source === 'no_listings') return '无挂单'
  return '待核价'
}

function priceSourceTagType(source) {
  if (source === 'manual') return 'primary'
  if (source === 'trade') return 'success'
  if (source === 'crowdsourced') return 'success'
  if (source === 'catalog') return 'info'
  if (source === 'no_listings') return 'info'
  return 'warning'
}

function noListingsTooltip(row) {
  const checkedText = row?.checkedAt ? `于 ${formatTime(row.checkedAt)} ` : '近期'
  const extra = row?.likelyCurrencyExchange ? '（主要在游戏内通货市集交易）' : ''
  return `价格库${checkedText}核查暂无在售挂单${extra}，可点击「核价」重查或直接手动填价`
}

function formatToastPrice(chaos) {
  const num = Number(chaos)
  if (!Number.isFinite(num) || num <= 0) return '--'
  const rate = activeChaosPerDivine.value
  if (props.priceUnit === 'divine' && rate > 0) {
    return `${Number((num / rate).toFixed(2))} D`
  }
  if (props.priceUnit === 'chaos') {
    return num >= 100 ? `${Math.round(num)} C` : `${Number(num.toFixed(2))} C`
  }
  if (rate > 0 && num >= rate * 2) {
    return `${Number((num / rate).toFixed(2))} D`
  }
  return formatPriceCell(num)
}

function priceSourceTooltip(row) {
  if (!row) return ''
  if (row.priceSource === 'no_listings') {
    return noListingsTooltip(row)
  }
  if (row.priceSource === 'trade') {
    const parts = [isInternational.value ? '本服市集核价' : '本服直购核价']
    const sampleCount = Number(row.listingCount)
    const totalCount = Number(row.totalListings)
    if (Number.isFinite(sampleCount) && sampleCount > 0) {
      parts.push(
        Number.isFinite(totalCount) && totalCount >= sampleCount
          ? `样本 ${sampleCount}/${totalCount} 单`
          : `样本 ${sampleCount} 单`
      )
    }
    const minChaos = Number(row.minChaos)
    const unitChaos = Number(row.unitChaos)
    if (Number.isFinite(minChaos) && minChaos > 0 && Number.isFinite(unitChaos) && unitChaos > 0) {
      const minLabel = formatToastPrice(minChaos)
      const valLabel = formatToastPrice(unitChaos)
      parts.push(minLabel === valLabel ? `最低即核价 ${valLabel}` : `最低 ${minLabel} / 核价 ${valLabel}`)
    }
    return parts.join(' · ')
  }
  if (row.priceSource === 'crowdsourced') {
    const sampleCount = Number(row.listingCount)
    return Number.isFinite(sampleCount) && sampleCount > 0
      ? `本服众包实价 · ${sampleCount} 卖家样本`
      : '本服众包实价'
  }
  return ''
}

function applyNoListingEntry(key, entry) {
  if (!key || !entry || typeof entry !== 'object') return false
  if (isPricedBossQuoteEntry(priceMap[key])) return false
  priceMap[key] = entry
  syncIconMapEntry(key, entry)
  delete priceDrafts[key]
  return true
}

function bossHighValueTooltip(row) {
  const unpriced = Number(row?.unpricedHighValueCount) || 0
  const noListings = Number(row?.noListingHighValueCount) || 0
  if (unpriced > 0 && noListings > 0) {
    return `含 ${unpriced} 项未核价、${noListings} 项暂无挂单高价值/盲盒掉落（当前按 0 计入）`
  }
  if (unpriced > 0) {
    return `含 ${unpriced} 项未核价高价值/盲盒掉落（当前按 0 计入）`
  }
  return `含 ${noListings} 项高价值/盲盒掉落近期暂无挂单（当前按 0 计入）`
}

// ---------- 原地编辑逻辑 ----------
function commitDcRateInput() {
  const raw = dcRateInput.value.trim()
  if (!raw) {
    clearDcRateOverride()
    return
  }
  const num = Number(raw)
  if (Number.isFinite(num) && num > 0) {
    overrides.chaosPerDivine = Number(num.toFixed(2))
    dcRateInput.value = String(overrides.chaosPerDivine)
    persistOverrides()
  } else {
    dcRateInput.value = hasDcRateOverride.value ? String(overrides.chaosPerDivine) : ''
  }
}

function clearDcRateOverride() {
  overrides.chaosPerDivine = null
  dcRateInput.value = ''
  persistOverrides()
}

function formatEditablePrice(chaos) {
  if (chaos === null || chaos === undefined || !Number.isFinite(Number(chaos))) return ''
  const num = Number(chaos)
  if (num === 0) return '0'
  if (props.priceUnit === 'divine' && activeChaosPerDivine.value > 0) {
    return `${Number((num / activeChaosPerDivine.value).toFixed(2))}d`
  }
  if (props.priceUnit === 'auto' && activeChaosPerDivine.value > 0 && num >= activeChaosPerDivine.value * 2) {
    return `${Number((num / activeChaosPerDivine.value).toFixed(2))}d`
  }
  return num >= 100 ? String(Math.round(num)) : String(Number(num.toFixed(2)))
}

function priceDraft(row) {
  if (Object.hasOwn(priceDrafts, row.itemKey)) return priceDrafts[row.itemKey]
  return row.isPriced ? formatEditablePrice(row.unitChaos) : ''
}

function commitItemPrice(row) {
  if (!Object.hasOwn(priceDrafts, row.itemKey)) return
  const raw = String(priceDrafts[row.itemKey] || '').trim()
  delete priceDrafts[row.itemKey]
  if (!raw) {
    if (Object.hasOwn(overrides.itemPrices, row.itemKey)) {
      delete overrides.itemPrices[row.itemKey]
      persistOverrides()
    }
    return
  }
  const parsed = parsePriceInputToChaos(raw, activeChaosPerDivine.value)
  if (parsed === null) {
    ElMessage.warning('价格格式无效，请输入数字如 300 或 2.5d（需先有有效 D:C 汇率）')
    return
  }
  overrides.itemPrices[row.itemKey] = parsed
  persistOverrides()
}

function dropRateDraft(variantId, row) {
  const key = overrideEntryKey(variantId, row.itemKey)
  if (Object.hasOwn(dropRateDrafts, key)) return dropRateDrafts[key]
  return String(row.effectiveDropRatePct)
}

function commitDropRate(variantId, row) {
  const key = overrideEntryKey(variantId, row.itemKey)
  if (!Object.hasOwn(dropRateDrafts, key)) return
  const raw = String(dropRateDrafts[key] || '').trim().replace(/%$/, '')
  delete dropRateDrafts[key]
  if (!raw) {
    delete overrides.dropRates[key]
    persistOverrides()
    return
  }
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0 || num > 1000) {
    ElMessage.warning('掉率请输入 0 ~ 1000 之间的数字')
    return
  }
  if (Math.abs(num - row.defaultDropRatePct) < 1e-6) {
    delete overrides.dropRates[key]
  } else {
    overrides.dropRates[key] = Number(num.toFixed(3))
  }
  persistOverrides()
}

function ticketAmountDraft(variantId, row) {
  const key = overrideEntryKey(variantId, row.itemKey)
  if (Object.hasOwn(ticketAmountDrafts, key)) return ticketAmountDrafts[key]
  return String(row.amount)
}

function commitTicketAmount(variantId, row) {
  const key = overrideEntryKey(variantId, row.itemKey)
  if (!Object.hasOwn(ticketAmountDrafts, key)) return
  const raw = String(ticketAmountDrafts[key] || '').trim()
  delete ticketAmountDrafts[key]
  if (!raw) {
    delete overrides.ticketAmounts[key]
    persistOverrides()
    return
  }
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0 || num > 999) {
    ElMessage.warning('门票数量请输入有效非负数字')
    return
  }
  if (Math.abs(num - row.defaultAmount) < 1e-6) {
    delete overrides.ticketAmounts[key]
  } else {
    overrides.ticketAmounts[key] = Number(num.toFixed(2))
  }
  persistOverrides()
}

function commitDuration(variantId) {
  if (!Object.hasOwn(durationDrafts, variantId)) return
  const raw = String(durationDrafts[variantId] || '').trim()
  delete durationDrafts[variantId]
  if (!raw) {
    delete overrides.durations[variantId]
    persistOverrides()
    return
  }
  const sec = parseDurationToSeconds(raw)
  if (!sec) {
    ElMessage.warning('耗时格式无效，请输入如 90s、1.5m 或 1m30s')
    return
  }
  overrides.durations[variantId] = sec
  persistOverrides()
}

function resetBossOverrides(boss) {
  if (!boss) return
  for (const t of boss.tickets || []) {
    delete overrides.itemPrices[t.itemKey]
    delete overrides.ticketAmounts[overrideEntryKey(boss.id, t.itemKey)]
    delete priceDrafts[t.itemKey]
    delete ticketAmountDrafts[overrideEntryKey(boss.id, t.itemKey)]
  }
  for (const d of boss.drops || []) {
    delete overrides.itemPrices[d.itemKey]
    delete overrides.dropRates[overrideEntryKey(boss.id, d.itemKey)]
    delete priceDrafts[d.itemKey]
    delete dropRateDrafts[overrideEntryKey(boss.id, d.itemKey)]
  }
  delete overrides.durations[boss.id]
  delete durationDrafts[boss.id]
  persistOverrides()
  ElMessage.success(`已重置「${boss.bossNameCn}」的本地修改`)
}

// ---------- 行情快照 & 本服市集按需核价 ----------
function startCooldown(seconds) {
  refreshCooldown.value = Math.max(0, Math.trunc(seconds))
  if (cooldownTimer) clearInterval(cooldownTimer)
  if (refreshCooldown.value <= 0) return
  cooldownTimer = setInterval(() => {
    refreshCooldown.value -= 1
    if (refreshCooldown.value <= 0) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }, 1000)
}

async function loadSnapshot({ forceRefresh = false } = {}) {
  if (forceRefresh && loadingSnapshot.value) return
  const startedAt = Date.now()
  const hadExistingPrices = hasPricedBossEntries(priceMap)
  loadingSnapshot.value = true
  snapshotError.value = ''
  try {
    const res = await electronApi.bossProfit.getSnapshot({
      league: props.authLeague || '',
      forceRefresh,
      selectedVariantId: selectedBoss.value?.id || '',
      autoBackfill: forceRefresh
    })
    if (forceRefresh) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    if (!res?.success) {
      const msg = String(res?.error?.message || '获取 Boss 行情快照失败')
      snapshotError.value = msg
      if (forceRefresh) {
        const feedback = buildMarketRefreshFeedback({}, {
          ok: false,
          hasCachedData: hadExistingPrices,
          errorMessage: msg
        })
        ElMessage[feedback.type](feedback.message)
      }
      return
    }
    const data = res.data || {}
    const incomingEntries = Object.entries(data.priceMap || {})
    const incomingIcons = Object.entries(data.iconMap || {})
    const { keepPreviousOnHardFail, hasCachedData } = evaluateBossSnapshotUpdate({
      existingPriceMap: priceMap,
      incomingData: data
    })

    if (forceRefresh) {
      resetFailedIcons()
    } else {
      resetFailedIcons({ localOnly: true })
    }

    for (const [k, v] of incomingIcons) {
      syncIconMapEntry(k, v)
    }

    if (!keepPreviousOnHardFail) {
      snapshotMeta.league = String(data.league || '')
      snapshotMeta.provider = String(data.provider || '')
      snapshotMeta.chaosPerDivine = Number(data.chaosPerDivine) || 0
      snapshotMeta.dcRateSource = String(data.dcRateSource || '')
      snapshotMeta.updatedAt = String(data.updatedAt || '')
      snapshotMeta.fromCache = Boolean(data.fromCache)
      snapshotMeta.stale = Boolean(data.stale)

      for (const k of Object.keys(priceMap)) delete priceMap[k]
      for (const [k, v] of incomingEntries) {
        priceMap[k] = v
      }
    } else {
      snapshotMeta.fromCache = true
      snapshotMeta.stale = true
    }
    snapshotMeta.warnings = Array.isArray(data.warnings) ? data.warnings : []

    if (!userSelectedBoss.value && sortedRows.value.length) {
      selectedId.value = sortedRows.value[0].id
    }

    if (forceRefresh) {
      const feedback = buildMarketRefreshFeedback(data, {
        ok: true,
        hasCachedData,
        sourceLabel: isInternational.value ? 'poe.ninja' : '国服价格库',
        timeText: formatTime(snapshotMeta.updatedAt)
      })
      ElMessage[feedback.type](feedback.message)
      if (feedback.cooldownSeconds > 0) {
        startCooldown(feedback.cooldownSeconds)
      }
    }
  } catch (error) {
    if (forceRefresh) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    const msg = String(error?.message || '获取 Boss 行情快照失败')
    reportRuntimeError({ moduleKey: 'boss_profit', error, message: msg, stage: 'load_snapshot' })
    snapshotError.value = msg
    if (forceRefresh) {
      const feedback = buildMarketRefreshFeedback({}, {
        ok: false,
        hasCachedData: hadExistingPrices,
        errorMessage: msg
      })
      ElMessage[feedback.type](feedback.message)
    }
  } finally {
    loadingSnapshot.value = false
  }
}

async function cancelBossMarketCheck() {
  if (!checkingVariantId.value) return
  try {
    await electronApi.bossProfit.cancelMarketCheck?.()
  } catch {
    // ignore cancel error
  }
}

async function checkBossMarketPrices(boss) {
  if (!boss?.id || checkingVariantId.value) return
  if (rateLimitState.active && rateLimitState.variantId === boss.id && rateLimitState.countdownSec > 0) return
  checkingVariantId.value = boss.id
  clearRateLimitCooldown()
  resetCheckProgress()
  checkProgress.running = true
  checkProgress.variantId = boss.id
  lastCheckMessage.value = null
  try {
    const res = await electronApi.bossProfit.checkMarketPrices({
      variantId: boss.id,
      league: effectiveLeague.value,
      chaosPerDivine: activeChaosPerDivine.value
    })
    if (isUnmounted) return
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '核查本服实价失败')
      if (classified.kind === 'rate-limit') {
        const retryAfterSec = Number(res?.error?.details?.retryAfter) || 15
        startRateLimitCooldown({
          variantId: boss.id,
          retryAfterSec,
          retryAtMs: Number(res?.error?.details?.retryAt) || 0,
          remainingCount: 0,
          checkedCount: 0
        })
      } else {
        lastCheckMessage.value = { variantId: boss.id, type: 'error', text: classified.message }
      }
      return
    }
    const data = res.data || {}
    const updatedPrices = data.prices || {}
    const updatedNoListings = data.noListings || {}
    for (const [key, entry] of Object.entries(updatedPrices)) {
      priceMap[key] = entry
      syncIconMapEntry(key, entry)
      delete priceDrafts[key]
    }
    for (const [key, entry] of Object.entries(updatedNoListings)) {
      if (!Object.hasOwn(updatedPrices, key)) {
        applyNoListingEntry(key, entry)
      }
    }
    const bossItemKeys = new Set([...(boss.tickets || []), ...(boss.drops || [])].map((i) => i.itemKey))
    const okCount = Object.keys(updatedPrices).filter((key) => bossItemKeys.has(key)).length
    const errorList = Object.values(data.errors || {})
    const failCount = errorList.length
    const firstErr = errorList[0]
    const currencyExchangeFailCount = errorList.filter((err) => err?.details?.likelyCurrencyExchange).length

    if (data.rateLimited) {
      startRateLimitCooldown({
        variantId: boss.id,
        retryAfterSec: data.retryAfterSec || Number(firstErr?.details?.retryAfter) || 15,
        retryAtMs: data.retryAtMs || Number(firstErr?.details?.retryAt) || 0,
        remainingCount: data.remainingCount || 0,
        checkedCount: okCount
      })
      return
    }

    if (data.cancelled) {
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'info',
        text: okCount > 0
          ? `已取消核查，已保留已查到的 ${okCount} 项实价`
          : '已取消本服市集核查'
      }
      return
    }

    if (data.timedOut) {
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'warning',
        text: okCount > 0
          ? `部分核查超时，已保留 ${okCount} 项实价，可再次点击续查剩余项`
          : '本服市集核查超时，请稍后重试'
      }
      return
    }

    if (okCount > 0 && failCount === 0) {
      const notes = []
      if (data.cachedCount) notes.push(`${data.cachedCount} 项命中缓存`)
      if (data.skippedCatalogCount) notes.push(`${data.skippedCatalogCount} 项复用通货快照`)
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'success',
        text: `已更新 ${okCount} 项本服实价${notes.length ? `（${notes.join('，')}）` : ''}`
      }
    } else if (okCount > 0 && failCount > 0) {
      const failHint = currencyExchangeFailCount === failCount
        ? `另有 ${failCount} 项主要在游戏内通货市集交易（网页市集暂无挂单，可手动填价）`
        : `另有 ${failCount} 项未查到有效挂单（${firstErr?.message || '可手动填价'}）`
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'warning',
        text: `已更新 ${okCount} 项实价，${failHint}`
      }
    } else if (failCount > 0 && currencyExchangeFailCount === failCount) {
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'warning',
        text: `这 ${failCount} 项碎片/通货主要在游戏内通货市集交易，网页市集暂无挂单，可直接在单价列手动填价`
      }
    } else if (data.skippedCatalogCount > 0 && failCount === 0) {
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'info',
        text: `已复用 ${data.skippedCatalogCount} 项本服通货快照价，无需重复查询网页市集`
      }
    } else {
      lastCheckMessage.value = {
        variantId: boss.id,
        type: 'warning',
        text: firstErr?.message || '本服市集暂未查到有效挂单，可直接在单价列手动填价'
      }
    }
  } catch (error) {
    if (isUnmounted) return
    const classified = classifyMarketQuoteError(error, '核查本服实价失败')
    if (classified.kind !== 'rate-limit' && classified.kind !== 'auth') {
      reportRuntimeError({ moduleKey: 'boss_profit', error, message: classified.message, stage: 'check_market_prices' })
    }
    lastCheckMessage.value = { variantId: boss.id, type: 'error', text: classified.message }
  } finally {
    checkingVariantId.value = ''
    resetCheckProgress()
  }
}

async function checkSingleItem(item) {
  if (!item?.itemKey || checkingItemKeys.value.has(item.itemKey)) return
  const activeVariantId = selectedBoss.value?.id || ''
  const next = new Set(checkingItemKeys.value)
  next.add(item.itemKey)
  checkingItemKeys.value = next
  lastCheckMessage.value = null
  try {
    const res = await electronApi.bossProfit.checkMarketPrices({
      itemKeys: [item.itemKey],
      league: effectiveLeague.value,
      force: true,
      chaosPerDivine: activeChaosPerDivine.value
    })
    if (isUnmounted) return
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '单行核价失败')
      lastCheckMessage.value = { variantId: activeVariantId, type: classified.kind === 'rate-limit' ? 'warning' : 'error', text: classified.message }
      return
    }
    const data = res.data || {}
    const updatedPrices = data.prices || {}
    const updatedNoListings = data.noListings || {}
    for (const [key, entry] of Object.entries(updatedPrices)) {
      priceMap[key] = entry
      syncIconMapEntry(key, entry)
      delete priceDrafts[key]
    }
    for (const [key, entry] of Object.entries(updatedNoListings)) {
      if (!Object.hasOwn(updatedPrices, key)) {
        applyNoListingEntry(key, entry)
      }
    }
    const entry = updatedPrices[item.itemKey]
    if (entry) {
      if (Object.hasOwn(overrides.itemPrices, item.itemKey)) {
        delete overrides.itemPrices[item.itemKey]
        persistOverrides()
      }
      const priceLabel = formatToastPrice(entry.chaosValue)
      const sourceLabel = entry.refreshedFromCatalog || entry.source === 'catalog'
        ? '价格库最新价'
        : '本服实价'
      ElMessage.success(`${item.nameCn} ${sourceLabel}：${priceLabel}`)
    } else if (data.rateLimited) {
      lastCheckMessage.value = {
        variantId: activeVariantId,
        type: 'warning',
        text: `市集请求限流，请在 ${data.retryAfterSec || 10} 秒后重试`
      }
    } else {
      const err = data.errors?.[item.itemKey]
      lastCheckMessage.value = {
        variantId: activeVariantId,
        type: 'warning',
        text: `${item.nameCn}：${err?.message || '暂未查到有效挂单'}`
      }
    }
  } catch (error) {
    if (isUnmounted) return
    const classified = classifyMarketQuoteError(error, '单行核价失败')
    if (classified.kind !== 'rate-limit' && classified.kind !== 'auth') {
      reportRuntimeError({ moduleKey: 'boss_profit', error, message: classified.message, stage: 'check_single_item' })
    }
    lastCheckMessage.value = { variantId: activeVariantId, type: 'error', text: classified.message }
  } finally {
    const after = new Set(checkingItemKeys.value)
    after.delete(item.itemKey)
    checkingItemKeys.value = after
  }
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    wideViewportMediaQuery = window.matchMedia(WIDE_SPLIT_MEDIA_QUERY)
    isWideViewport.value = wideViewportMediaQuery.matches
    if (typeof wideViewportMediaQuery.addEventListener === 'function') {
      wideViewportMediaQuery.addEventListener('change', handleWideViewportChange)
    } else if (typeof wideViewportMediaQuery.addListener === 'function') {
      wideViewportMediaQuery.addListener(handleWideViewportChange)
    }
  }
  loadStoredOverrides()
  if (typeof electronApi.bossProfit?.onPricesUpdated === 'function') {
    unsubPricesUpdated = electronApi.bossProfit.onPricesUpdated((payload) => {
      if (isUnmounted || !payload || typeof payload !== 'object') return
      if (payload.serverId && payload.serverId !== props.serverId) return
      const targetLeague = String(payload.league || '').trim()
      if (targetLeague && effectiveLeague.value && targetLeague !== effectiveLeague.value) return
      const updated = payload.prices && typeof payload.prices === 'object' ? payload.prices : {}
      for (const [key, entry] of Object.entries(updated)) {
        if (!entry || typeof entry !== 'object') continue
        if (entry.source === 'no_listings') {
          applyNoListingEntry(key, entry)
          continue
        }
        priceMap[key] = entry
        syncIconMapEntry(key, entry)
        delete priceDrafts[key]
      }
    })
  }
  if (typeof electronApi.bossProfit?.onCheckProgress === 'function') {
    unsubCheckProgress = electronApi.bossProfit.onCheckProgress((payload) => {
      if (isUnmounted || !payload || typeof payload !== 'object') return
      if (payload.serverId && payload.serverId !== props.serverId) return
      if (payload.lastNoListing?.itemKey && payload.lastNoListing?.entry) {
        applyNoListingEntry(payload.lastNoListing.itemKey, payload.lastNoListing.entry)
      }
      if (!payload.running) {
        if (!checkingVariantId.value || payload.variantId === checkingVariantId.value) {
          resetCheckProgress()
        }
        return
      }
      checkProgress.running = true
      checkProgress.variantId = String(payload.variantId || checkingVariantId.value || '')
      checkProgress.completed = Math.max(0, Number(payload.completed) || 0)
      checkProgress.total = Math.max(0, Number(payload.total) || 0)
      checkProgress.waitSeconds = Math.max(0, Number(payload.waitSeconds) || 0)
      checkProgress.currentItemName = String(payload.currentItemName || '')
    })
  }
  void loadSnapshot({ forceRefresh: false })
})

onUnmounted(() => {
  isUnmounted = true
  if (typeof unsubPricesUpdated === 'function') {
    unsubPricesUpdated()
    unsubPricesUpdated = null
  }
  if (typeof unsubCheckProgress === 'function') {
    unsubCheckProgress()
    unsubCheckProgress = null
  }
  if (wideViewportMediaQuery) {
    if (typeof wideViewportMediaQuery.removeEventListener === 'function') {
      wideViewportMediaQuery.removeEventListener('change', handleWideViewportChange)
    } else if (typeof wideViewportMediaQuery.removeListener === 'function') {
      wideViewportMediaQuery.removeListener(handleWideViewportChange)
    }
    wideViewportMediaQuery = null
  }
  if (cooldownTimer) clearInterval(cooldownTimer)
  if (rateLimitTimer) clearInterval(rateLimitTimer)
})
</script>

<style scoped lang="less">
.boss-profit-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bp-toolbar-card,
.bp-list-card,
.bp-detail-card,
.bp-compare-card {
  border-color: var(--border-base);
  background: var(--bg-primary);
}

.bp-toolbar-card {
  flex: 0 0 auto;

  :deep(.el-card__body) {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
}

.bp-status-row,
.bp-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.bp-filter-row {
  justify-content: flex-start;
  padding-top: 8px;
  border-top: 1px solid var(--border-lighter, var(--border-base));
}

.bp-status-row__left,
.bp-status-row__right,
.bp-filter-group,
.bp-rate-editor {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bp-label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.bp-muted {
  font-size: 12px;
  color: var(--text-secondary);
}

.bp-rate-input {
  width: 68px;

  :deep(.el-input__inner) {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
}

.bp-cat-select {
  width: 118px;
}

.bp-search-input {
  width: 210px;
}

.bp-compact-alert {
  padding: 6px 10px;
}

.bp-split-layout {
  display: grid;
  grid-template-columns: minmax(464px, 1fr) minmax(540px, 1.18fr);
  gap: 12px;
  align-items: start;
}

@media (max-width: 1160px) {
  .bp-split-layout {
    grid-template-columns: 1fr;
  }
}

.bp-list-card,
.bp-compare-card {
  :deep(.el-card__body) {
    padding: 0;
  }
}

.bp-detail-card {
  :deep(.el-card__body) {
    padding: 0;
    display: flex;
    flex-direction: column;
  }
}

.bp-detail-scroll {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;

  > * {
    flex: 0 0 auto;
  }
}

@media (min-width: 1161px) {
  .boss-profit-panel--split {
    flex: 1;
    min-height: 0;
    overflow: hidden;

    .bp-split-layout {
      flex: 1;
      min-height: 0;
      align-items: stretch;
      grid-template-rows: minmax(0, 1fr);
      overflow: hidden;
    }

    .bp-list-card,
    .bp-detail-card {
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .bp-list-card {
      :deep(.el-card__body) {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        padding: 0;
      }
    }

    .bp-rank-table {
      flex: 1;
      min-height: 0;
      --el-scrollbar-bg-color: var(--theme-scrollbar, var(--el-text-color-secondary));
      --el-scrollbar-hover-bg-color: var(--theme-scrollbar-hover, var(--el-text-color-regular));
      --el-scrollbar-opacity: 0.72;
      --el-scrollbar-hover-opacity: 0.95;

      :deep(.el-table__inner-wrapper::before) {
        display: none;
      }

      :deep(.el-table__body-wrapper .el-scrollbar__wrap) {
        overscroll-behavior: contain;
      }
    }

    .bp-detail-card {
      :deep(.el-card__body) {
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }
    }

    .bp-detail-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: var(--theme-scrollbar, rgba(144, 147, 153, 0.45)) transparent;

      &::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }

      &::-webkit-scrollbar-thumb {
        background: var(--theme-scrollbar, rgba(144, 147, 153, 0.45));
        border-radius: 3px;

        &:hover {
          background: var(--theme-scrollbar-hover, rgba(144, 147, 153, 0.7));
        }
      }

      &::-webkit-scrollbar-track {
        background: transparent;
      }
    }
  }
}

.bp-table {
  width: 100%;

  :deep(.el-table__cell) {
    padding: 7px 0;
  }

  :deep(.cell) {
    padding-left: 6px;
    padding-right: 6px;
  }

  :deep(.bp-action-col .cell) {
    overflow: visible;
    text-overflow: clip;
  }

  :deep(th.is-sortable .cell) {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    white-space: nowrap;
  }

  :deep(th.is-sortable.is-right .cell) {
    justify-content: flex-end;
    width: 100%;
  }
}

.bp-rank-table {
  :deep(.el-table__row) {
    cursor: pointer;
  }

  :deep(.el-table__row.current-row > td.el-table__cell) {
    background: color-mix(in srgb, var(--brand-color) 11%, var(--bg-primary));
  }
}

.bp-boss-cell {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.bp-boss-icon-box {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--border-base) 78%, transparent);
  background: color-mix(in srgb, var(--bg-secondary, #0E1013) 72%, var(--surface-2, #1C2129));
  box-sizing: border-box;
  overflow: hidden;

  &.is-placeholder {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--border-base) 68%, transparent);
    background: color-mix(in srgb, var(--surface-2, #1C2129) 62%, transparent);
  }
}

.bp-boss-icon-box--detail {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  padding: 3px;
}

.bp-boss-cell__content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.bp-boss-cell__top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.bp-boss-cell__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bp-boss-cell__sub {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bp-diff-tag {
  flex: 0 0 auto;
  height: 18px;
  padding: 0 5px;
  line-height: 16px;
}

.bp-unpriced-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--warning-color);
}

.bp-nolisting-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--text-secondary);
  opacity: 0.72;
}

.bp-detail-head {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-lighter, var(--border-base));
}

.bp-detail-head__title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.bp-detail-head__meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.bp-detail-head__name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bp-detail-name {
  font-size: 15px;
  color: var(--text-primary);
}

.bp-detail-en {
  font-size: 12px;
  color: var(--text-secondary);
}

.bp-detail-note {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
}

.bp-detail-head__actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.bp-metrics-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(154px, 1.55fr);
  gap: 8px;
}

@media (max-width: 1280px) {
  .bp-metrics-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.bp-metric-box {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-lighter, var(--border-base));
  background: var(--surface-2, var(--bg-secondary));
  min-width: 0;
}

.bp-metric-box--duration {
  grid-column: span 1;
}

.bp-metric-box__label {
  font-size: 11px;
  color: var(--text-secondary);
}

.bp-metric-box__val {
  font-size: 14px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bp-metric-box__sub {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bp-duration-inline {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bp-duration-input {
  width: 68px;
  flex: 0 0 auto;

  :deep(.el-input__wrapper) {
    padding: 0 6px;
  }

  :deep(.el-input__inner) {
    padding: 0 2px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
}

.bp-nowrap {
  white-space: nowrap;
}

.bp-dph-val {
  font-size: 13px;
  white-space: nowrap;
}

.bp-unpriced-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--border-radius-sm);
  border: 1px solid color-mix(in srgb, var(--warning-color) 36%, var(--border-base));
  background: color-mix(in srgb, var(--warning-color) 10%, var(--bg-primary));
  font-size: 12px;
  color: var(--text-regular);
}

.bp-unpriced-banner--neutral {
  border-color: var(--border-base);
  background: var(--bg-secondary);
  color: var(--text-secondary);
}

.bp-detail-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.bp-items-table {
  border: 1px solid var(--border-lighter, var(--border-base));
  border-radius: var(--border-radius-sm);
  overflow: hidden;
}

.bp-item-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;

  &.is-ignored {
    opacity: 0.56;
  }
}

.bp-item-icon-box {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 3px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--border-base) 78%, transparent);
  background: color-mix(in srgb, var(--bg-secondary, #0E1013) 72%, var(--surface-2, #1C2129));
  box-sizing: border-box;
  overflow: hidden;

  &.is-placeholder {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--border-base) 68%, transparent);
    background: color-mix(in srgb, var(--surface-2, #1C2129) 62%, transparent);
  }
}

.bp-item-icon-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  user-select: none;
  pointer-events: none;
}

.bp-item-icon-placeholder {
  width: 11px;
  height: 11px;
  border-radius: 2px;
  border: 1.5px solid color-mix(in srgb, var(--text-secondary) 45%, transparent);
  transform: rotate(45deg);
  opacity: 0.72;

  &--sm {
    width: 9px;
    height: 9px;
  }
}

.bp-item-cell__content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.bp-item-cell__head {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}

.bp-item-cell__name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.3;
}

.bp-item-cell__sub {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bp-note-icon {
  font-size: 13px;
  color: var(--text-secondary);
  cursor: help;
}

.bp-mini-tag {
  height: 17px;
  padding: 0 4px;
  line-height: 15px;
}

.bp-inline-edit {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.bp-unit-suffix {
  font-size: 11px;
  color: var(--text-secondary);
}

.bp-num-input {
  :deep(.el-input__wrapper) {
    padding: 0 6px;
  }

  :deep(.el-input__inner) {
    text-align: right;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
}

.bp-rate-pct-input {
  width: 46px;
}

.bp-amt-input {
  width: 46px;
}

.bp-price-input {
  width: 78px;
}

.is-overridden {
  :deep(.el-input__wrapper) {
    box-shadow: 0 0 0 1px var(--brand-color) inset;
    background: color-mix(in srgb, var(--brand-color) 9%, var(--bg-primary));
  }
}

.is-unpriced {
  :deep(.el-input__wrapper) {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--warning-color) 55%, var(--border-base)) inset;
  }
}

.is-no-listings {
  :deep(.el-input__wrapper) {
    box-shadow: 0 0 0 1px var(--border-base) inset;
  }

  :deep(.el-input__inner::placeholder) {
    color: var(--text-secondary);
  }
}

.bp-source-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
}

.bp-source-tag {
  height: 20px;
  padding: 0 5px;
}

.bp-profit {
  color: var(--success-color);
}

.bp-loss {
  color: var(--danger-color);
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
